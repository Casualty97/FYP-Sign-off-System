# Owner: Role 3, Jun Kai.
# The way back of an update that failed or that a power cut stopped, on made up folders in the temp folder. MySQL, the
# setup program and the servers are stand ins (the "database" is one text file), so nothing is installed or started.
# put-back.ps1 does the same with the real package on a runner. Run: powershell -File tests\install\power-cut.test.ps1
# <Jun Kai start>
$src = (Resolve-Path (Join-Path $PSScriptRoot '..\..\scripts\install\package')).Path
$work = Join-Path $env:TEMP ('rpk-cut-' + [guid]::NewGuid().ToString('N'))
$fails = 0
. (Join-Path $src 'KioskCommon.ps1')
$ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $src 'Install-Kiosk.ps1'), [ref]$null, [ref]$null)
foreach ($f in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) {
    if (@('Stop-Here', 'Test-Fail', 'Repair-Leftovers', 'Restore-UnfinishedDatabase', 'Get-OldBackups', 'Install-Update') -contains $f.Name) { . ([scriptblock]::Create($f.Extent.Text)) }
}
function Test-That([string]$Name, [bool]$Ok, $Detail) {
    if ($Ok) { Write-Host "ok   $Name  ($Detail)" } else { Write-Host "FAIL $Name  -> $Detail"; $script:fails++ }
}

# ---- stand ins. $cutAt names the step after which the PC goes off: from then on nothing may write any more, so the rest
# of the run, its catch block included, works on a copy that is thrown away
$said = New-Object Collections.ArrayList
foreach ($n in @('Write-Step', 'Write-Ok', 'Write-Info', 'Write-Note', 'Write-Bad')) { Set-Item "function:$n" { param($Text) [void]$said.Add("$Text") } }
function Read-Db { return [IO.File]::ReadAllText((Join-Path $root 'mysql-data\db.txt')) }
function Write-Db([string]$Text) { [IO.File]::WriteAllText((Join-Path $root 'mysql-data\db.txt'), $Text) }
function Step-Done([string]$Name) {
    if ($cutAt -ne $Name) { return }
    Remove-Item -LiteralPath $frozen -Recurse -Force -ErrorAction SilentlyContinue
    Copy-Item -LiteralPath $root -Destination $frozen -Recurse -Force
    $script:cutAt = ''
    throw 'the PC went off'
}
function Stop-KioskServers($Root) { 0 }
function Start-Kiosk($App) { Step-Done 'start' }
function Wait-KioskReady { $true }
function Test-TcpOpen { $true }
function Start-KioskMySql { $mysqlAnswers }
function Invoke-UpdateCheck { 0 }
function Save-UpdateNote { }
function Set-BluetoothEnv { $null }
function Backup-KioskDatabase($Root, $App, $OutFile) { [IO.File]::WriteAllText($OutFile, (Read-Db)); Step-Done 'dump' }
function Restore-KioskDatabase($Root, $App, $SqlFile) {
    Write-Db 'being loaded'; $script:loads++
    if ($loadFails) { throw 'the database copy could not be loaded back (exit code 1)' }
    Step-Done 'load'
    Write-Db ([IO.File]::ReadAllText($SqlFile))
}
function Get-AppliedMigrations { @(((Read-Db) -split '\|')[0] -split ',') }
function Invoke-Native($Exe, $Arguments, [switch]$Quiet) {
    if ("$Exe" -like '*tar*') { $to = $Arguments[-1]; New-Item -ItemType Directory -Path (Join-Path $to 'runtime\node') -Force | Out-Null; Set-Content -LiteralPath (Join-Path $to 'runtime\node\node.exe') -Value 'x'; Set-Content -LiteralPath (Join-Path $to 'version.txt') -Value 'new'; return 0 }
    Copy-Item -LiteralPath $Arguments[0] -Destination $Arguments[1] -Recurse; return 1
}
function Invoke-Setup($App, $SetupArgs, $StdIn) {
    if ($SetupArgs[0] -ne 'install') { Step-Done 'data moved'; return 0 }
    if ($migration -eq 'none') { return 0 }
    Write-Db '001|Ann changed, column added' # the first half of the change: MySQL keeps it, and the list does not have it yet
    Step-Done 'half a change'
    if ($migration -eq 'fails half way') { return 1 }
    Write-Db '001,002|Ann changed, column added, Ben changed'
    Step-Done 'changes'
    return 0
}
$moveFolder = ${function:Move-Folder}
$saveState = ${function:Save-UpdateState}
function Save-UpdateState($Root, $Set) { & $saveState $Root $Set; Step-Done "note $($Set.database)" }
function Move-Folder($From, $To) { & $moveFolder $From $To; Step-Done "$(Split-Path $From -Leaf) to $(Split-Path $To -Leaf)" }

$old1 = '001|Ann, Ben'
$NoStart = $false; $PackageDir = $work; $TestFail = ''; $CheckRegressionExit = 4; $ExitFailed = 1; $ExitRefused = 3
function New-Root {
    $script:root = Join-Path $work ([guid]::NewGuid().ToString('N').Substring(0, 8))
    $script:frozen = "$root-off"
    foreach ($p in @('app\backend\data', 'app\uploads', 'mysql-data', 'data\backups\20200101-000000-build1')) { New-Item -ItemType Directory -Path (Join-Path $root $p) -Force | Out-Null }
    Set-Content -LiteralPath (Join-Path $root 'app\version.txt') -Value 'old'
    foreach ($p in @('app\backend\.env', 'app\backend\data\settings.json', 'app\uploads\photo.jpg')) { Set-Content -LiteralPath (Join-Path $root $p) -Value 'own' }
    Write-Db $old1
    $script:info = [pscustomobject]@{ build = 7; mode = 'process'; port = 3000; mysqlPort = 3307; mysqlVersion = '8.4.11'; role = 'Laptop'; items = @(); commit = ''; updatedAt = '' }
    Save-InstallInfo $root $info
    $script:loads = 0; $script:loadFails = $false; $script:mysqlAnswers = $true; $script:cutAt = ''; $script:TestFail = ''; $said.Clear()
}
function Invoke-Update {
    $plan = [pscustomobject]@{ Root = $root; Action = 'update'; Role = 'Laptop'; Port = 3000; MySqlPort = 3307; Mode = 'process' }
    $pkg = [pscustomobject]@{ build = 8; commit = 'c'; mysql = '8.4.11'; migrations = $(if ($migration -eq 'none') { @('001') } else { @('001', '002') }) }
    try { [void](Install-Update $plan $pkg $info); return 'done' } catch { return "$($_.Exception.Message)" }
}
# the PC is on again: the folder as it was at the cut takes the place of what the rest of that run made of it
function Use-Frozen { if (-not (Test-Path -LiteralPath $frozen)) { throw 'the run was never cut' }; Remove-Item -LiteralPath $root -Recurse -Force; [IO.Directory]::Move($frozen, $root); $script:loads = 0; $said.Clear() }
function Invoke-Repair { try { Repair-Leftovers $root; return 'done' } catch { return "$($_.Exception.Message)" } }
function Get-Version { return "$(Get-Content -LiteralPath (Join-Path $root 'app\version.txt') -ErrorAction SilentlyContinue)" }
function Test-OwnData { return ((Test-Path -LiteralPath (Join-Path $root 'app\backend\.env')) -and (Test-Path -LiteralPath (Join-Path $root 'app\uploads\photo.jpg')) -and (Test-Path -LiteralPath (Join-Path $root 'app\backend\data\settings.json'))) }
function Get-Backups { return (@(Get-ChildItem -LiteralPath (Join-Path $root 'data\backups') -Directory -ErrorAction SilentlyContinue | Where-Object { $_.Name -notlike '2020*' } | ForEach-Object { $_.Name })) }
$note = { Test-Path -LiteralPath (Join-Path $root 'data\install-state.json') }

try {
    New-Item -ItemType Directory -Path $work -Force | Out-Null

    # ---- an update that fails by itself
    foreach ($migration in @('none', 'fails half way', 'works')) {
        New-Root
        if ($migration -ne 'fails half way') { $TestFail = 'after-start' }
        $end = Invoke-Update
        $restored = @($said | Where-Object { $_ -like 'the database is back*' }).Count
        $claims = @($said | Where-Object { $_ -eq 'the database was not changed' }).Count
        Test-That "a failed update (database changes: $migration): the old version, its data and its database are back" ($end -eq 'STOP:1' -and (Get-Version) -eq 'old' -and (Test-OwnData) -and (Read-Db) -eq $old1 -and -not (& $note)) "$end, $(Get-Version), $(Read-Db)"
        Test-That "and it only says the database was not changed when no change was tried ($migration)" (($migration -eq 'none' -and $claims -eq 1 -and $loads -eq 0) -or ($migration -ne 'none' -and $claims -eq 0 -and $restored -eq 1 -and $loads -eq 1)) "said not changed $claims, loaded $loads"
    }
    New-Root; $migration = 'works'
    $end = Invoke-Update
    Test-That 'an update that works keeps its changes and leaves no note' ($end -eq 'done' -and (Get-Version) -eq 'new' -and (Test-OwnData) -and (Read-Db) -like '001,002|*' -and -not (& $note) -and $loads -eq 0) "$end, $(Get-Version), $(Read-Db)"
    New-Root; $migration = 'fails half way'; $loadFails = $true
    $end = Invoke-Update
    $why = Get-UnfinishedUpdate $root
    $loadFails = $false; $again = Invoke-Repair
    Test-That 'a backup that could not be loaded is loaded by the next run, and the kiosk does not start before that' ($why -like '*still has to be put back*' -and $again -eq 'done' -and (Read-Db) -eq $old1 -and -not (& $note)) "$end, then: $why, then $again, $(Read-Db)"

    # ---- the PC goes off. Before: the database that has to be there after the next start of the installer
    $cuts = @(
        @{ At = 'dump'; Db = $old1; Version = 'old'; Loads = 0; Starts = $true },
        @{ At = 'data moved'; Db = $old1; Version = 'old'; Loads = 0; Starts = $false },
        @{ At = 'note changing'; Db = $old1; Version = 'old'; Loads = 1; Starts = $false },
        @{ At = 'half a change'; Db = $old1; Version = 'old'; Loads = 1; Starts = $false },
        @{ At = 'changes'; Db = $old1; Version = 'old'; Loads = 1; Starts = $false },
        @{ At = 'app to app.old'; Db = $old1; Version = 'old'; Loads = 1; Starts = $false },
        @{ At = 'app.new to app'; Db = '001,002|Ann changed, column added, Ben changed'; Version = 'new'; Loads = 0; Starts = $false },
        @{ At = 'note changed'; Db = '001,002|Ann changed, column added, Ben changed'; Version = 'new'; Loads = 0; Starts = $true },
        @{ At = 'start'; Db = '001,002|Ann changed, column added, Ben changed'; Version = 'new'; Loads = 0; Starts = $true }
    )
    foreach ($c in $cuts) {
        New-Root; $migration = 'works'; $cutAt = $c.At
        [void](Invoke-Update)
        Use-Frozen
        $first = Get-Backups
        $why = Get-UnfinishedUpdate $root
        Test-That "PC off after '$($c.At)': the kiosk $(if ($c.Starts) { 'may start' } else { 'does not start and says why' })" ([bool]$why -ne $c.Starts) "$(if ($why) { $why } else { 'starts' })"
        $end = Invoke-Repair
        Test-That "PC off after '$($c.At)': the next run leaves one whole version with its data and the right database" ($end -eq 'done' -and (Get-Version) -eq $c.Version -and (Test-OwnData) -and (Read-Db) -eq $c.Db -and $loads -eq $c.Loads -and -not (& $note) -and -not (Test-Path (Join-Path $root 'app.new')) -and -not (Test-Path (Join-Path $root 'app.old'))) "$end, $(Get-Version), loaded $loads, $(Read-Db)"
        if ($c.At -eq 'dump') { Test-That 'half a backup is gone afterwards' ($first.Count -eq 1 -and @(Get-Backups).Count -eq 0) "before $($first -join ','), after $(@(Get-Backups) -join ',')" }
        else { Test-That "PC off after '$($c.At)': the backup of the first try is still there" (@(Get-Backups) -contains @($first)[0]) (@(Get-Backups) -join ',') }
        $said.Clear(); $end = Invoke-Update
        Test-That "PC off after '$($c.At)': the update then works" ($end -eq 'done' -and (Get-Version) -eq 'new' -and (Read-Db) -like '001,002|*') "$end, $(Read-Db)"
    }

    # ---- off again during the way back
    foreach ($at in @('note restore', 'app to app.new', 'app.old to app', 'load')) {
        New-Root; $migration = 'works'; $TestFail = 'after-start'; $cutAt = $at
        [void](Invoke-Update); $TestFail = ''
        Use-Frozen
        $why = Get-UnfinishedUpdate $root
        $end = Invoke-Repair
        Test-That "PC off on the way back, after '$at': the next run finishes the way back" ($why -and $end -eq 'done' -and (Get-Version) -eq 'old' -and (Test-OwnData) -and (Read-Db) -eq $old1 -and -not (& $note)) "$end, $(Get-Version), $(Read-Db)"
    }
    New-Root; $migration = 'works'; $cutAt = 'half a change'; [void](Invoke-Update); Use-Frozen
    $cutAt = 'load'; [void](Invoke-Repair); Use-Frozen
    Test-That 'the state for the next check is there: the backup was half loaded' ((Read-Db) -eq 'being loaded') (Read-Db)
    # an app.old nobody could delete must not be taken for the version to go back to
    New-Item -ItemType Directory -Path (Join-Path $root 'app.old') | Out-Null
    $end = Invoke-Repair
    Test-That 'PC off again while the next run loads the backup: the run after that finishes it' ($end -eq 'done' -and (Get-Version) -eq 'old' -and (Test-OwnData) -and (Read-Db) -eq $old1) "$end, $(Get-Version), $(Read-Db)"

    # ---- the backup cannot be used: stop, change nothing, keep everything
    foreach ($harm in @('missing', 'changed', 'MySQL does not answer')) {
        New-Root; $migration = 'works'; $cutAt = 'half a change'; [void](Invoke-Update); Use-Frozen
        $sql = Join-Path $root "data\backups\$(@(Get-Backups)[0])\database.sql"
        $good = [IO.File]::ReadAllText($sql)
        if ($harm -eq 'missing') { [IO.File]::Delete($sql) } elseif ($harm -eq 'changed') { [IO.File]::WriteAllText($sql, '001|Ann') } else { $mysqlAnswers = $false }
        $half = Read-Db
        $end = Invoke-Repair
        $why = @($said)[-1]
        Test-That "the backup ($harm): the run stops, the database is left as it is and the note stays" ($end -like 'STOP:*' -and $loads -eq 0 -and (Read-Db) -eq $half -and (& $note) -and (Test-OwnData)) "$end, $why"
        $end = Invoke-Repair
        Test-That "the backup ($harm): a second run stops the same way" ($end -like 'STOP:*' -and (& $note)) $end
        [IO.File]::WriteAllText($sql, $good); $mysqlAnswers = $true
        $end = Invoke-Repair
        Test-That "the backup ($harm): it works once that is repaired" ($end -eq 'done' -and (Read-Db) -eq $old1 -and -not (& $note)) "$end, $(Read-Db)"
    }

    # ---- notes that cannot be trusted
    New-Root
    [IO.File]::WriteAllText((Join-Path $root 'data\install-state.json'), '{"action":"upd')
    $why = Get-UnfinishedUpdate $root
    $end = Invoke-Repair
    Test-That 'a damaged note is told, never read as "nothing happened"' ($why -like '*cannot be read*' -and $end -eq 'done' -and @($said | Where-Object { $_ -like '*may be half done*' }).Count -eq 1) "$why"
    New-Root
    Test-That 'without a note the kiosk starts' ($null -eq (Get-UnfinishedUpdate $root)) 'no note'
    Save-UpdateState $root @{ action = 'update'; to = 8; database = 'same' }
    Save-UpdateState $root @{ backup = 'b' }
    $s = Read-JsonFile (Get-InstallStateFile $root)
    Test-That 'a second line in the note keeps the first ones, and no half file is left' ($s.to -eq 8 -and $s.backup -eq 'b' -and -not (Test-Path "$(Get-InstallStateFile $root).part")) "to $($s.to), backup $($s.backup)"
} catch {
    Write-Host "FAIL the test itself stopped: $($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)"
    $fails++
} finally {
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host "$fails failure(s)"
exit $fails
# <Jun Kai end>
