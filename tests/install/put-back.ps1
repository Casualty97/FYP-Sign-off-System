# Owner: Role 3, Jun Kai.
# Updates that go wrong while they change the database, run by CI on Windows runners with the real package (never on a
# PC in use). The version they start from is installed by the installer that was released before this one, because every
# first real update starts there: it has no stop sign and no note of its own. It has three parts, and CI gives each one
# its own runner (parts.ps1 says how that works). Each part installs that version again, with one whole visitor:
#   1  a change that fails half way, and a change that works in a version that then fails
#   2  an update that is killed in the middle of the change, as a power cut does it, the next tries after it, and the older
#      uninstaller in between
#   3  after the first real update: an uninstall that cannot finish, a visitor who is only in the half changed database, and
#      an uninstall that removes everything in the middle of an update
# After each one the contents of the database, its structure and the visitor photos must be the same as before, compared
# with hashes and not only counted (kiosk-check.js contents), and nobody who signed off may be missing.
# power-cut.test.ps1 covers every other moment of a power cut with stand ins.
#   powershell -File tests\install\put-back.ps1 -Dist C:\rpkb\dist [-Part 2/3]      (needs the git history: checkout with fetch-depth 0)
# <Jun Kai start>
param(
    [Parameter(Mandatory = $true)][string]$Dist,
    [string]$Root = 'C:\RPXK4',
    # the last commit whose installer has no stop sign (build 575)
    [string]$Released = '34e298fb92c673e720d41b675d08bb1aebc07ff0',
    [ValidatePattern('^[1-9]/[1-9]$')][string]$Part = '1/1'
)
. (Join-Path $PSScriptRoot '..\..\scripts\install\package\KioskCommon.ps1')
. (Join-Path $PSScriptRoot 'parts.ps1')
$work = Join-Path $env:TEMP ('rpk-back-' + [guid]::NewGuid().ToString('N'))
$fails = 0
$checks = 0
$app = Join-Path $Root 'app'
$new = Join-Path $Root 'app.new'
$check = Join-Path $PSScriptRoot 'kiosk-check.js'
# a login that only lives on this runner
$env:KIOSK_ADMIN_PASSWORD = 'Aa1!' + [guid]::NewGuid().ToString('N')

function Test-That([string]$Name, [bool]$Ok, $Detail) {
    if ($Ok) { Write-Host "ok   $Name" -ForegroundColor Green; $script:checks++ }
    else { Write-Host "FAIL $Name  -> $Detail" -ForegroundColor Red; $script:fails++ }
}
function Write-Part([string]$Text) { Write-Host ''; Write-Host "==== $Text" -ForegroundColor Cyan }
$lastRun = @()
function Invoke-Ps([string]$Script, [string[]]$ScriptArgs) {
    $script:lastRun = @()
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Script @ScriptArgs 2>&1 | ForEach-Object { Write-Host "     | $_"; $script:lastRun += "$_" }
    return $LASTEXITCODE
}
function Test-Said([string]$Text) { return (@($script:lastRun | Where-Object { $_.Contains($Text) }).Count -gt 0) }
function Invoke-Check([string[]]$CheckArgs) {
    & (Join-Path $CheckArgs[-1] 'runtime\node\node.exe') $check @CheckArgs | Out-Null
    return ($LASTEXITCODE -eq 0)
}
# one line for each table: its rows and a hash of their contents. Printed, so a pass shows what was compared
function Get-Contents([string]$AppDir) {
    $lines = @(& (Join-Path $AppDir 'runtime\node\node.exe') $check contents $AppDir)
    $script:shown = $lines
    $good = $LASTEXITCODE -eq 0
    $lines | ForEach-Object { Write-Host "     = $_" }
    if (-not $good) { return $null }
    return ($lines -join "`n")
}
# The package as a newer build, with one more database change when $Sql has one: the file goes into app.zip, its name into
# the list in version.json (beside the package and inside the app), and the checksums are made again
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
function Set-PackageChange([string]$Package, [int]$Build, [string]$Sql) {
    $v = Read-JsonFile (Join-Path $Package 'version.json')
    $v.build = $Build
    $v.migrations = @($v.migrations | Where-Object { $_ -ne $change })
    if ($Sql) { $v.migrations += $change }
    Write-JsonFile (Join-Path $Package 'version.json') $v
    $zipFile = Join-Path $Package 'payload\app.zip'
    $zip = [IO.Compression.ZipFile]::Open($zipFile, 'Update')
    try {
        $inside = @($zip.Entries | Where-Object { $_.FullName -match '^(\./)?version\.json$' })[0].FullName
        $zip.GetEntry($inside).Delete()
        [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $Package 'version.json'), $inside)
        # a zip made by tar can start its names with "./"
        $known = @($zip.Entries | Where-Object { $_.FullName -match '(^|/)database/migrations/001_[^/]*\.sql$' })[0].FullName
        $name = $known.Substring(0, $known.LastIndexOf('/') + 1) + $change
        $old = $zip.GetEntry($name)
        if ($old) { $old.Delete() }
        if ($Sql) {
            $writer = New-Object IO.StreamWriter ($zip.CreateEntry($name).Open()), (New-Object Text.UTF8Encoding $false)
            try { $writer.Write($Sql) } finally { $writer.Dispose() }
        }
    } finally { $zip.Dispose() }
    $lines = foreach ($l in [IO.File]::ReadAllLines((Join-Path $Package 'checksums.sha256'))) {
        if ($l -match '^[0-9a-fA-F]{64}\s+\*?(version\.json|payload/app\.zip)$') { "$(Get-Sha256 (Join-Path $Package $Matches[1].Replace('/', '\')))  $($Matches[1])" } else { $l }
    }
    [IO.File]::WriteAllText((Join-Path $Package 'checksums.sha256'), (($lines -join "`r`n") + "`r`n"))
}
# The package as a newer build in a folder of its own. In a run of all parts the folder is there from the part before
function New-ChangedPackage([string]$Folder, [int]$Build, [string]$Sql) {
    if (-not (Test-Path -LiteralPath $Folder)) { Copy-Item -LiteralPath $pkg -Destination $Folder -Recurse }
    Set-PackageChange $Folder $Build $Sql
}
# The same package with the installer scripts of an earlier commit, in the package and in the app it installs
function Set-PackageScripts([string]$Package, [string]$Commit) {
    $zipFile = Join-Path $work 'released.zip'
    $folder = Join-Path $work 'released'
    & git -C (Join-Path $PSScriptRoot '..\..') archive --format=zip -o $zipFile $Commit scripts/install/package
    if ($LASTEXITCODE -ne 0) { throw "the installer of commit $Commit could not be read (is the whole git history here?)" }
    [IO.Compression.ZipFile]::ExtractToDirectory($zipFile, $folder)
    $scripts = Join-Path $folder 'scripts\install\package'
    Remove-Item -LiteralPath (Join-Path $Package 'installer\app-closed.js') -Force -ErrorAction Stop
    Copy-Item -Path (Join-Path $scripts '*.ps1'), (Join-Path $scripts 'update-check.js') -Destination (Join-Path $Package 'installer') -Force -ErrorAction Stop
    $zip = [IO.Compression.ZipFile]::Open((Join-Path $Package 'payload\app.zip'), 'Update')
    try {
        foreach ($entry in @($zip.Entries | Where-Object { $_.FullName -match '(^|/)scripts/install/package/[^/]+$' })) {
            $name = $entry.FullName
            $entry.Delete()
            $file = Join-Path $scripts (Split-Path $name -Leaf)
            if (Test-Path -LiteralPath $file) { [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, $file, $name) }
        }
    } finally { $zip.Dispose() }
    # every file of the package gets its checksum again, and the ones that are gone lose their line
    $lines = foreach ($l in [IO.File]::ReadAllLines((Join-Path $Package 'checksums.sha256'))) {
        if ($l -notmatch '^[0-9a-fA-F]{64}\s+\*?(.+)$') { continue }
        $rel = $Matches[1]
        $file = Join-Path $Package $rel.Replace('/', '\')
        if (-not (Test-Path -LiteralPath $file)) { continue }
        if ($rel -match '^(installer/|payload/app\.zip$)') { "$(Get-Sha256 $file)  $rel" } else { $l }
    }
    [IO.File]::WriteAllText((Join-Path $Package 'checksums.sha256'), (($lines -join "`r`n") + "`r`n"))
}
# An update that is killed in the middle of its database change: the installer first, so it cannot put anything back,
# then its programs and MySQL without a shutdown
function Stop-UpdateHalfway([string]$Package) {
    $login = Get-AppDbLogin $app
    $log = Join-Path $work "killed-$([guid]::NewGuid().ToString('N').Substring(0, 6)).log"
    $run = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (ConvertTo-Arg (Join-Path $Package 'installer\Install-Kiosk.ps1')), '-InstallDir', (ConvertTo-Arg $Root), '-NonInteractive') -RedirectStandardOutput $log -PassThru -WindowStyle Hidden
    $there = $false
    for ($i = 0; $i -lt 300 -and -not $there -and -not $run.HasExited; $i++) {
        Start-Sleep -Seconds 1
        if (-not (Test-Path -LiteralPath (Get-UnfinishedFile $Root))) { continue }
        $cnf = New-ClientCnf $login.User $login.Password $login.Port
        try { $there = "$(& (Get-MySqlPaths $Root).Client "--defaults-extra-file=$cnf" '-N' '-B' '-e' "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '$($login.Database)' AND TABLE_NAME = 'ci_half_made'" 2>$null)".Trim() -eq '1' }
        finally { Remove-Item -LiteralPath $cnf -Force -ErrorAction SilentlyContinue }
    }
    Test-That 'the update is in the middle of the change' ($there -and -not $run.HasExited) "after $i s, ended $($run.HasExited)"
    Stop-Process -Id $run.Id -Force -ErrorAction SilentlyContinue
    foreach ($p in @(Get-KioskProcesses $Root)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 3
    Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "     | $_" }
    Test-That 'nothing of the kiosk runs any more, MySQL included' (@(Get-KioskProcesses $Root).Count -eq 0) (@(Get-KioskProcesses $Root) | ForEach-Object { $_.Name })
}
function Test-HalfChanged {
    [void](Start-KioskMySql $Root ([int](Get-InstallInfo $Root).mysqlPort) 'process')
    [void](Get-Contents $app)
    $gone = @($shown | Where-Object { $_ -like 'feedback_answers 0 *' }).Count
    Test-That 'the database really is half changed: every answer is gone (read again after the kill)' ($gone -eq 1) 'the change is not there, so the next checks would prove nothing'
}
# Starts the kiosk the way Windows does it at sign in, and gives back what its window says
function Get-StartText([string]$WaitFor) {
    $log = Join-Path $work "start-$([guid]::NewGuid().ToString('N').Substring(0, 6)).log"
    $env:KIOSK_NO_BOX = '1'
    $run = Start-Process -FilePath 'cmd.exe' -ArgumentList '/c', (ConvertTo-Arg (Join-Path $app 'start-kiosk.cmd')) -WorkingDirectory $app -RedirectStandardOutput $log -PassThru -WindowStyle Hidden
    Remove-Item Env:\KIOSK_NO_BOX
    $text = ''
    for ($i = 0; $i -lt 90 -and -not $text.Contains($WaitFor); $i++) { Start-Sleep -Seconds 1; $text = (@(Get-Content -LiteralPath $log -ErrorAction SilentlyContinue) -join ' ') }
    $script:startEnded = $run.HasExited
    $script:startPort = Test-TcpOpen 3000
    & taskkill.exe /PID $run.Id /T /F 2>&1 | Out-Null
    Write-Host "     | $text"
    return $text
}
# Where every part begins. What the database holds then is kept in $before, and every later look is compared with it
function Install-Released([int]$No) {
    $say = $(if ($No -eq 1) { '' } else { "start of part ${No}: " })
    if ($No -gt 1) { Write-Part "Start of part $No (the same install by the installer released before this one, with one whole visitor)" }
    $code = Invoke-Ps (Join-Path $older 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-Role', 'Laptop', '-NoService', '-NonInteractive')
    Test-That "${say}the install finishes (exit 0)" ($code -eq 0) "exit $code"
    $text = [IO.File]::ReadAllText((Join-Path $app 'scripts\install\package\KioskCommon.ps1'))
    Test-That "${say}the installed version really has no stop sign" (-not $text.Contains('app-closed.js') -and -not (Test-Path -LiteralPath (Join-Path $app 'scripts\install\package\app-closed.js'))) 'it has one'
    New-Item -ItemType Directory -Path (Join-Path $app 'uploads\photos') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $app 'uploads\photos\ci-marker.txt') -Value 'visitor photo stand in'
    Test-That "${say}a visitor with answers, a report and a locked email can be written, and the email opens" ((Invoke-Check @('visitor', 'add', $app)) -and (Invoke-Check @('visitor', 'opens', $app))) 'not written'
    $script:before = Get-Contents $app
    Test-That "${say}the database can be read, and no compared table that must hold rows is empty" ([bool]$before) 'see the lines above'
}
# Every part ends with it, so the next one finds a PC without a kiosk. The uninstall deletes the logs, so CI gets a copy of
# them first: the folder is the one where every run without an install folder logs, so CI collects one folder
function Remove-TestKiosk([string]$Name) {
    $logs = Join-Path $env:TEMP 'rp-xperience-kiosk'
    New-Item -ItemType Directory -Path $logs -Force | Out-Null
    Copy-Item -Path (Join-Path $Root 'data\logs\*'), (Join-Path $Root 'mysql-data\mysqld.err'), (Join-Path $work '*.log') -Destination $logs -Force -ErrorAction SilentlyContinue
    if (Test-Path -LiteralPath $Root) {
        $code = Invoke-Ps (Join-Path $work 'rp-xperience-kiosk\installer\Uninstall-Kiosk.ps1') @('-InstallDir', $Root, '-RemoveData', '-ConfirmDelete', 'DELETE', '-NonInteractive')
        Test-That $Name ($code -eq 0 -and -not (Test-Path -LiteralPath $Root)) "exit $code"
    }
}
$change = '999_ci_put_back.sql'
# rows changed, rows gone, a new column and a new table: MySQL keeps each of them at once, also when a later line fails
$half = @"
ALTER TABLE users ADD COLUMN ci_half INT NULL;
UPDATE users SET name = CONCAT(name, ' changed');
DELETE FROM feedback_answers;
CREATE TABLE ci_half_made (id INT PRIMARY KEY);
"@

New-Item -ItemType Directory -Path $work -Force | Out-Null
try {
    & $Tar -xf (Join-Path $Dist 'rp-xperience-kiosk-windows-x64.zip') -C $work
    $pkg = Join-Path $work 'rp-xperience-kiosk'
    $build = [int](Get-PackageInfo $pkg).build
    $older = Join-Path $work 'older'
    Copy-Item -LiteralPath $pkg -Destination $older -Recurse
    Set-PackageScripts $older $Released
    $bad = Join-Path $work 'bad'
    $good = Join-Path $work 'good'

    if (Enter-Section 1 'A laptop install by the installer released before this one, with one whole visitor') {
        Install-Released 1
    }

    foreach ($case in @(
            @{ Name = 'a database change that fails half way'; Sql = $half + "`nSELECT * FROM ci_no_such_table;"; Point = '' },
            @{ Name = 'a database change that works, in a version that then fails'; Sql = $half; Point = 'after-start' }
        )) {
        if (Enter-Section 1 "An update with $($case.Name)") {
            New-ChangedPackage $bad ($build + 2) $case.Sql
            if ($case.Point) { $env:KIOSK_INSTALL_TEST_FAIL = $case.Point }
            $code = Invoke-Ps (Join-Path $bad 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
            Remove-Item Env:\KIOSK_INSTALL_TEST_FAIL -ErrorAction SilentlyContinue
            Test-That 'the update fails (exit 1) after it tried the change' ($code -eq 1 -and (Test-Said $change)) "exit $code"
            Test-That 'it says the database is back from the backup, and never that nothing was changed' ((Test-Said 'the database is back as it was before the update (from the backup') -and -not (Test-Said 'the database was not changed')) 'not said'
            $after = Get-Contents $app
            Test-That "after $($case.Name): every compared table, the structure and the photos are the same" ($before -and $after -ceq $before) 'the lines marked = differ, or could not be read'
            Test-That 'the locked email opens, and the build before runs' ((Invoke-Check @('visitor', 'opens', $app)) -and [int](Get-InstallInfo $Root).build -eq $build -and (Test-TcpOpen 3000)) "build $((Get-InstallInfo $Root).build)"
        }
    }
    if (Test-MyPart 1) { Remove-TestKiosk 'end of part 1: the uninstall finishes and the folder is gone' }

    if (Test-MyPart 2) { Install-Released 2 }

    if (Enter-Section 2 'An update that is killed in the middle of a database change') {
        # the change waits after its first half, so the kill always lands there
        New-ChangedPackage $bad ($build + 2) ($half + "`nDO SLEEP(900);")
        Stop-UpdateHalfway $bad
        $backup = @(Get-ChildItem -LiteralPath (Join-Path $Root 'data\backups') -Directory | Sort-Object Name | ForEach-Object { $_.FullName })[-1]
        $sql = Join-Path $backup 'database.sql'
        $sum = Get-Sha256 $sql
        # two whole older backups beside it: the installer must never take one of them instead
        foreach ($minutes in 10, 20) { Copy-Item -LiteralPath $backup -Destination (Join-Path $Root ('data\backups\' + (Get-Date).AddMinutes(-$minutes).ToString('yyyyMMdd-HHmmss') + "-build$build")) -Recurse }
        $text = Get-StartText 'stopped half way'
        Test-That 'start-kiosk.cmd of the version without a stop sign does not start the kiosk, says why and stays open' ($text.Contains("the update to build $($build + 2) stopped half way") -and -not $startPort -and -not $startEnded) "port 3000 open $startPort, ended $startEnded"
        $code = Invoke-Ps (Join-Path $pkg 'installer\Uninstall-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
        Test-That 'an uninstall that keeps the data is refused (exit 3), and the photos and the key are still in the app' ($code -eq 3 -and (Test-Path (Join-Path $app 'uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $app 'backend\.env'))) "exit $code"
        Test-HalfChanged
    }

    if (Enter-Section 2 'The next try while the backup is missing: stop, and leave everything') {
        Rename-Item -LiteralPath $sql -NewName 'away.sql'
        $whole = @(Get-ChildItem -LiteralPath (Join-Path $Root 'data\backups') -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'database.sql') }).Count
        Test-That 'start of part 2: at least two older backups are whole while this one is missing' ($whole -ge 2) "$whole"
        $code = Invoke-Ps (Join-Path $pkg 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
        $now = @(Get-ChildItem -LiteralPath (Join-Path $Root 'data\backups') -Directory | Sort-Object Name | ForEach-Object { $_.FullName })[-1]
        Test-That 'the installer stops (exit 3), names the backup and makes no new one' ($code -eq 3 -and (Test-Said 'the database was left as it is') -and $now -eq $backup) "exit $code, newest backup $now"
        Rename-Item -LiteralPath (Join-Path $backup 'away.sql') -NewName 'database.sql'
    }

    if (Enter-Section 2 'The next try with the backup, by a build that is good: put back first, then the first real update') {
        New-ChangedPackage $good ($build + 1) ''
        $code = Invoke-Ps (Join-Path $good 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
        Test-That 'the installer puts the database back first and then updates (exit 0)' ($code -eq 0 -and (Test-Said 'the database is back as it was before the update (from the backup') -and [int](Get-InstallInfo $Root).build -eq ($build + 1)) "exit $code, build $((Get-InstallInfo $Root).build)"
        $after = Get-Contents $app
        Test-That 'after the kill and the update: every compared table, the structure and the photos are the same as before' ($before -and $after -ceq $before) 'the lines marked = differ, or could not be read'
        Test-That 'the locked email opens, the kiosk runs, and nothing can take it for closed' ((Invoke-Check @('visitor', 'opens', $app)) -and (Test-TcpOpen 3000) -and -not (Test-AppClosed $app)) "closed $(Test-AppClosed $app)"
        Test-That 'the backup of the killed update is still there, unchanged' ((Test-Path -LiteralPath $sql) -and (Get-Sha256 $sql) -eq $sum) $sql
        Test-That 'nothing half made is left' (-not (Test-Path -LiteralPath $new) -and -not (Test-Path -LiteralPath (Join-Path $Root 'app.old')) -and -not (Test-Path -LiteralPath (Get-UnfinishedFile $Root))) 'leftovers'
    }

    if (Enter-Section 2 'The uninstaller released before this one comes in between') {
        Stop-UpdateHalfway $bad
        $code = Invoke-Ps (Join-Path $older 'installer\Uninstall-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
        Test-That 'it keeps the data (exit 0), and the note is still there' ($code -eq 0 -and (Test-Path -LiteralPath (Get-UnfinishedFile $Root)) -and -not (Test-Path -LiteralPath $app)) "exit $code"
        $code = Invoke-Ps (Join-Path $good 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-Role', 'Laptop', '-NoService', '-NonInteractive')
        Test-That 'a new install loads the backup before it uses the kept database (exit 0)' ($code -eq 0 -and (Test-Said 'the backup from before them is loaded first')) "exit $code"
        Test-That 'every compared table, the structure and the photos are the same, and the locked emails open' ((Get-Contents $app) -ceq $before -and (Invoke-Check @('visitor', 'opens', $app))) 'the lines marked = differ, or could not be read'
    }
    if (Test-MyPart 2) { Remove-TestKiosk 'end of part 2: the uninstall finishes and the folder is gone' }

    if (Test-MyPart 3) {
        Install-Released 3
        New-ChangedPackage $good ($build + 1) ''
        $code = Invoke-Ps (Join-Path $good 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
        Test-That 'start of part 3: the first real update works (exit 0), and every compared table, the structure and the photos are the same as before' ($code -eq 0 -and [int](Get-InstallInfo $Root).build -eq ($build + 1) -and $before -and (Get-Contents $app) -ceq $before) "exit $code, build $((Get-InstallInfo $Root).build)"
        New-ChangedPackage $bad ($build + 2) ($half + "`nDO SLEEP(900);")
    }

    if (Enter-Section 3 'An uninstall that cannot finish, and then install.cmd') {
        $open = [IO.File]::Open((Join-Path $Root 'mysql\my.ini'), 'Open', 'Read', 'None')
        try { $code = Invoke-Ps (Join-Path $good 'installer\Uninstall-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive') } finally { $open.Dispose() }
        Test-That 'it says what is still there (exit 1), and the app is gone' ($code -eq 1 -and (Test-Said 'still there: folder') -and -not (Test-Path -LiteralPath $app)) "exit $code"
        $code = Invoke-Ps (Join-Path $good 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-Role', 'Laptop', '-NoService', '-NonInteractive')
        Test-That 'the kiosk is installed again with its data (exit 0)' ($code -eq 0 -and (Get-Contents $app) -ceq $before -and (Invoke-Check @('visitor', 'opens', $app))) "exit $code"
    }

    if (Enter-Section 3 'A visitor who is only in the half changed database') {
        Stop-UpdateHalfway $bad
        Test-HalfChanged
        Test-That 'a second visitor is written into it' (Invoke-Check @('visitor', 'add', $app)) 'not written'
        $changed = Get-Contents $app
        # as after a power cut: the first login after a start of MySQL is the one of the installer, and it needs more than later ones
        Stop-KioskMySql $Root ([int](Get-InstallInfo $Root).mysqlPort) 'process'
        $code = Invoke-Ps (Join-Path $good 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive', '-OnlyNewer')
        Test-That 'the installer stops (exit 3) and says what was saved after the backup' ($code -eq 3 -and (Test-Said 'was made: 1 sign off(s), 1 lost and found report(s), the first on 20')) "exit $code"
        [void](Start-KioskMySql $Root ([int](Get-InstallInfo $Root).mysqlPort) 'process')
        Test-That 'and it left that database as it was' ($changed -and (Get-Contents $app) -ceq $changed) 'the lines marked = differ'
        Remove-Item -LiteralPath (Get-UnfinishedFile $Root)
        $code = Invoke-Ps (Join-Path $good 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
        Test-That 'with the note deleted, as the text says, the kiosk goes on with that database (exit 0)' ($code -eq 0 -and (Get-Contents $app) -ceq $changed -and (Test-TcpOpen 3000)) "exit $code"
    }

    if (Enter-Section 3 'An uninstall that removes everything, in the middle of an update') {
        Set-PackageChange $bad ($build + 2) 'DO SLEEP(900);'
        Stop-UpdateHalfway $bad
    }

    if ($mine.Count -eq 0) { throw "part $Part has no section" }
} catch {
    Write-Host "FAIL the test itself stopped: $($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)" -ForegroundColor Red
    $fails++
} finally {
    # the last section leaves its uninstall to this line, and so does a part that stopped in the middle
    Remove-TestKiosk 'the uninstall finishes and the folder is gone'
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host ''
Write-Host "$fails failure(s)"
if ($fails -eq 0) { Write-PartRecord $checks }
exit $fails
# <Jun Kai end>
