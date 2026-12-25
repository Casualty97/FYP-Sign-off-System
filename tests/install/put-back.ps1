# Owner: Role 3, Jun Kai.
# Updates whose database change goes wrong, run by CI on a Windows runner with the real package (never on a PC in use):
# a change that fails half way, a change that works in a version that then fails, and an update that is killed in the
# middle of the change, as a power cut does it. After each one the contents of the database, its structure and the
# visitor photos must be the same as before, compared with hashes and not only counted (kiosk-check.js contents).
# power-cut.test.ps1 covers the other moments of a power cut with stand ins.
#   powershell -File tests\install\put-back.ps1 -Dist C:\rpkb\dist
# <Jun Kai start>
param(
    [Parameter(Mandatory = $true)][string]$Dist,
    [string]$Root = 'C:\RPXK4'
)
. (Join-Path $PSScriptRoot '..\..\scripts\install\package\KioskCommon.ps1')
$work = Join-Path $env:TEMP ('rpk-back-' + [guid]::NewGuid().ToString('N'))
$fails = 0
$app = Join-Path $Root 'app'
$new = Join-Path $Root 'app.new'
$check = Join-Path $PSScriptRoot 'kiosk-check.js'
# a login that only lives on this runner
$env:KIOSK_ADMIN_PASSWORD = 'Aa1!' + [guid]::NewGuid().ToString('N')

function Test-That([string]$Name, [bool]$Ok, $Detail) {
    if ($Ok) { Write-Host "ok   $Name" -ForegroundColor Green }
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
# The package as a newer build that brings one more database change: the file goes into app.zip, its name into the list
# in version.json, and the checksums are made again
Add-Type -AssemblyName System.IO.Compression, System.IO.Compression.FileSystem
function Set-PackageChange([string]$Package, [int]$Build, [string]$Sql) {
    $zipFile = Join-Path $Package 'payload\app.zip'
    $zip = [IO.Compression.ZipFile]::Open($zipFile, 'Update')
    try {
        # a zip made by tar can start its names with "./"
        $known = @($zip.Entries | Where-Object { $_.FullName -match '(^|/)database/migrations/001_[^/]*\.sql$' })[0].FullName
        $name = $known.Substring(0, $known.LastIndexOf('/') + 1) + $change
        $old = $zip.GetEntry($name)
        if ($old) { $old.Delete() }
        $writer = New-Object IO.StreamWriter ($zip.CreateEntry($name).Open()), (New-Object Text.UTF8Encoding $false)
        try { $writer.Write($Sql) } finally { $writer.Dispose() }
    } finally { $zip.Dispose() }
    $v = Read-JsonFile (Join-Path $Package 'version.json')
    $v.build = $Build
    $v.migrations = @($v.migrations | Where-Object { $_ -ne $change }) + $change
    Write-JsonFile (Join-Path $Package 'version.json') $v
    $lines = foreach ($l in [IO.File]::ReadAllLines((Join-Path $Package 'checksums.sha256'))) {
        if ($l -match '^[0-9a-fA-F]{64}\s+\*?(version\.json|payload/app\.zip)$') { "$(Get-Sha256 (Join-Path $Package $Matches[1].Replace('/', '\')))  $($Matches[1])" } else { $l }
    }
    [IO.File]::WriteAllText((Join-Path $Package 'checksums.sha256'), (($lines -join "`r`n") + "`r`n"))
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
    Write-Part 'A laptop install with one whole visitor'
    & $Tar -xf (Join-Path $Dist 'rp-xperience-kiosk-windows-x64.zip') -C $work
    $pkg = Join-Path $work 'rp-xperience-kiosk'
    $build = [int](Get-PackageInfo $pkg).build
    $code = Invoke-Ps (Join-Path $pkg 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-Role', 'Laptop', '-NoService', '-NonInteractive')
    Test-That 'the install finishes (exit 0)' ($code -eq 0) "exit $code"
    New-Item -ItemType Directory -Path (Join-Path $app 'uploads\photos') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $app 'uploads\photos\ci-marker.txt') -Value 'visitor photo stand in'
    Test-That 'a visitor with answers, a report and a locked email can be written, and the email opens' ((Invoke-Check @('visitor', 'add', $app)) -and (Invoke-Check @('visitor', 'opens', $app))) 'not written'
    $before = Get-Contents $app
    Test-That 'the database can be read, and no compared table that must hold rows is empty' ([bool]$before) 'see the lines above'

    $newer = Join-Path $work 'newer'
    Copy-Item -LiteralPath $pkg -Destination $newer -Recurse
    foreach ($case in @(
            @{ Name = 'a database change that fails half way'; Sql = $half + "`nSELECT * FROM ci_no_such_table;"; Point = '' },
            @{ Name = 'a database change that works, in a version that then fails'; Sql = $half; Point = 'after-start' }
        )) {
        Write-Part "An update with $($case.Name)"
        Set-PackageChange $newer ($build + 1) $case.Sql
        if ($case.Point) { $env:KIOSK_INSTALL_TEST_FAIL = $case.Point }
        $code = Invoke-Ps (Join-Path $newer 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
        Remove-Item Env:\KIOSK_INSTALL_TEST_FAIL -ErrorAction SilentlyContinue
        Test-That 'the update fails (exit 1) after it tried the change' ($code -eq 1 -and (Test-Said $change)) "exit $code"
        Test-That 'it says the database is back from the backup, and never that nothing was changed' ((Test-Said 'the database is back as it was before the update (from the backup)') -and -not (Test-Said 'the database was not changed')) 'not said'
        $after = Get-Contents $app
        Test-That "after $($case.Name): every compared table, the structure and the photos are the same" ($before -and $after -ceq $before) 'the lines marked = differ, or could not be read'
        Test-That 'the locked email opens, and the build before runs' ((Invoke-Check @('visitor', 'opens', $app)) -and [int](Get-InstallInfo $Root).build -eq $build -and (Test-TcpOpen 3000)) "build $((Get-InstallInfo $Root).build)"
    }

    Write-Part 'An update that is killed in the middle of a database change'
    # the change waits after its first half, so the kill always lands there
    Set-PackageChange $newer ($build + 1) ($half + "`nDO SLEEP(900);")
    $login = Get-AppDbLogin $app
    $log = Join-Path $work 'killed.log'
    $run = Start-Process -FilePath 'powershell.exe' -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (ConvertTo-Arg (Join-Path $newer 'installer\Install-Kiosk.ps1')), '-InstallDir', (ConvertTo-Arg $Root), '-NonInteractive') -RedirectStandardOutput $log -PassThru -WindowStyle Hidden
    $there = $false
    for ($i = 0; $i -lt 240 -and -not $there -and -not $run.HasExited; $i++) {
        Start-Sleep -Seconds 1
        if (-not (Test-Path -LiteralPath (Join-Path $new 'backend\.env'))) { continue }
        $cnf = New-ClientCnf $login.User $login.Password $login.Port
        try { $there = "$(& (Get-MySqlPaths $Root).Client "--defaults-extra-file=$cnf" '-N' '-B' '-e' "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '$($login.Database)' AND TABLE_NAME = 'ci_half_made'" 2>$null)".Trim() -eq '1' }
        finally { Remove-Item -LiteralPath $cnf -Force -ErrorAction SilentlyContinue }
    }
    Test-That 'the update is in the middle of the change' ($there -and -not $run.HasExited) "after $i s, ended $($run.HasExited)"
    # the installer first, so it cannot put anything back, then its programs and MySQL without a shutdown
    Stop-Process -Id $run.Id -Force -ErrorAction SilentlyContinue
    foreach ($p in @(Get-KioskProcesses $Root)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
    Start-Sleep -Seconds 3
    Get-Content -LiteralPath $log -ErrorAction SilentlyContinue | ForEach-Object { Write-Host "     | $_" }
    Test-That 'nothing of the kiosk runs any more, MySQL included' (@(Get-KioskProcesses $Root).Count -eq 0) (@(Get-KioskProcesses $Root) | ForEach-Object { $_.Name })
    $backup = @(Get-ChildItem -LiteralPath (Join-Path $Root 'data\backups') -Directory | Sort-Object Name | ForEach-Object { $_.FullName })[-1]
    $sql = Join-Path $backup 'database.sql'
    $sum = Get-Sha256 $sql

    $code = Invoke-Ps (Join-Path $app 'scripts\install\package\Start-KioskDatabase.ps1') @()
    Test-That 'the kiosk does not start and says why (exit 1)' ($code -eq 1 -and (Test-Said 'stopped half way')) "exit $code"
    $code = Invoke-Ps (Join-Path $pkg 'installer\Uninstall-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
    Test-That 'an uninstall that keeps the data is refused (exit 3), so the photos and the key in app.new stay' ($code -eq 3 -and (Test-Path (Join-Path $new 'uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $new 'backend\.env'))) "exit $code"
    [void](Start-KioskMySql $Root ([int](Get-InstallInfo $Root).mysqlPort) 'process')
    [void](Get-Contents $new)
    $gone = @($shown | Where-Object { $_ -like 'feedback_answers 0 *' }).Count
    Test-That 'the database really is half changed: every answer is gone (read again after the kill)' ($gone -eq 1) 'the change is not there, so the next checks would prove nothing'

    Write-Part 'The next try while the backup is missing: stop, and leave everything'
    Rename-Item -LiteralPath $sql -NewName 'away.sql'
    $code = Invoke-Ps (Join-Path $pkg 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
    $now = @(Get-ChildItem -LiteralPath (Join-Path $Root 'data\backups') -Directory | Sort-Object Name | ForEach-Object { $_.FullName })[-1]
    Test-That 'the installer stops (exit 3), names the backup and makes no new one' ($code -eq 3 -and (Test-Said 'the database was left as it is') -and $now -eq $backup) "exit $code, newest backup $now"
    Rename-Item -LiteralPath (Join-Path $backup 'away.sql') -NewName 'database.sql'

    Write-Part 'The next try with the backup'
    $code = Invoke-Ps (Join-Path $pkg 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
    Test-That 'the installer puts the database back first and then finishes (exit 0)' ($code -eq 0 -and (Test-Said 'the database is back as it was before the unfinished update')) "exit $code"
    $after = Get-Contents $app
    Test-That 'after the kill: every compared table, the structure and the photos are the same as before the update' ($before -and $after -ceq $before) 'the lines marked = differ, or could not be read'
    Test-That 'the locked email opens, and the kiosk runs' ((Invoke-Check @('visitor', 'opens', $app)) -and (Test-TcpOpen 3000)) 'no'
    Test-That 'the backup of the killed update is still there, unchanged' ((Test-Path -LiteralPath $sql) -and (Get-Sha256 $sql) -eq $sum) $sql
    Test-That 'nothing half made is left' (-not (Test-Path -LiteralPath $new) -and -not (Test-Path -LiteralPath (Join-Path $Root 'app.old')) -and -not (Test-Path -LiteralPath (Get-InstallStateFile $Root))) 'leftovers'
} catch {
    Write-Host "FAIL the test itself stopped: $($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)" -ForegroundColor Red
    $fails++
} finally {
    if (Get-InstallInfo $Root) {
        $code = Invoke-Ps (Join-Path $work 'rp-xperience-kiosk\installer\Uninstall-Kiosk.ps1') @('-InstallDir', $Root, '-RemoveData', '-ConfirmDelete', 'DELETE', '-NonInteractive')
        Test-That 'the uninstall finishes and the folder is gone' ($code -eq 0 -and -not (Test-Path -LiteralPath $Root)) "exit $code"
    }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host ''
Write-Host "$fails failure(s)"
exit $fails
# <Jun Kai end>
