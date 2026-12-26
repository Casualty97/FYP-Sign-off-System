# Owner: Role 3, Jun Kai.
# An update that fails, or that a power cut stops after any of its file operations, also a second time during the repair.
# After every cut the kiosk is started the way Windows does it at sign in (the real stop sign, run by node), and if it
# starts, one visitor signs off. Then the next run of the installer has to leave one whole version with its photos and
# keys, the database that belongs to it, and every visitor. The uninstall is tried in every one of these states too, and an
# uninstall that stopped is itself a state to start from. The next run is always the real Invoke-Install or Invoke-Uninstall,
# the functions that install.cmd, update.cmd and uninstall.cmd call, so a check on their way that refuses is seen here too.
# The folders are made up ones in the temp folder. MySQL, the setup program and the servers are stand ins (the "database"
# is one text file), so nothing is installed or started. put-back.ps1 does the same with the real package on a runner.
#   powershell -File tests\install\power-cut.test.ps1 [-Twice]      -Twice: a second cut in every repair, takes much longer
#   ... -Part 1/3      every third cut, the way CI runs them on three runners at the same time. The cases without a cut run in every part
# <Jun Kai start>
param([switch]$Twice, [ValidatePattern('^[1-9]/[1-9]$')][string]$Part = '1/1')
$partNo, $partCount = @($Part -split '/' | ForEach-Object { [int]$_ })
if ($partNo -gt $partCount) { throw "there is no part $Part" }
$src = (Resolve-Path (Join-Path $PSScriptRoot '..\..\scripts\install\package')).Path
$work = Join-Path $env:TEMP ('rpk-cut-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
$fails = 0
$sw = [Diagnostics.Stopwatch]::StartNew()
. (Join-Path $src 'KioskCommon.ps1')
$StartupLink = Join-Path $work 'startup.lnk'; $DesktopLink = Join-Path $work 'desktop.url' # never the ones of this PC
foreach ($file in @('Install-Kiosk.ps1', 'Uninstall-Kiosk.ps1')) {
    $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $src $file), [ref]$null, [ref]$null)
    foreach ($f in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) { . ([scriptblock]::Create($f.Extent.Text)) }
}
function Test-That([string]$Name, [bool]$Ok, $Detail) {
    if ($Ok) { Write-Host "ok   $Name  ($Detail)" } else { Write-Host "FAIL $Name  -> $Detail"; $script:fails++ }
}

# ---- the power goes off after operation number $cut: from then on the rest of the run, its catch block included, works on
# a copy that is thrown away
$said = New-Object Collections.ArrayList
foreach ($n in @('Write-Step', 'Write-Ok', 'Write-Info', 'Write-Note', 'Write-Bad', 'Write-Would')) { Set-Item "function:$n" { param($Text) [void]$said.Add("$Text") } }
$n = 0; $cut = -1; $at = ''
function Tick([string]$What) {
    if ($script:cut -lt 0) { return }
    $script:n++
    if ($script:n -ne $script:cut) { return }
    $script:cut = -1
    $script:at = $What
    Copy-Folder $root $frozen
    throw 'the PC went off'
}
function Copy-Folder([string]$From, [string]$To) {
    if ([IO.Directory]::Exists($To)) { [IO.Directory]::Delete($To, $true) }
    [void][IO.Directory]::CreateDirectory($To)
    foreach ($d in [IO.Directory]::GetDirectories($From, '*', 'AllDirectories')) { [void][IO.Directory]::CreateDirectory($To + $d.Substring($From.Length)) }
    foreach ($f in [IO.Directory]::GetFiles($From, '*', 'AllDirectories')) { [IO.File]::Copy($f, $To + $f.Substring($From.Length)) }
}
# every function and command that changes files ends with a tick
$real = @{}
foreach ($name in @('Move-Folder', 'Move-File', 'Remove-File', 'Write-TextFile', 'Save-ToDisk', 'Save-WholeJson', 'Enter-UpdateLock', 'Compare-Build')) { $real[$name] = (Get-Item "function:$name").ScriptBlock }
# $hold: a folder that another program has open, so Windows neither renames nor deletes it
function Move-Folder($From, $To) { if ($hold -and "$From" -like $hold) { throw "could not move $From to ${To}: it is held" }; & $real['Move-Folder'] $From $To; Tick "$(Split-Path $From -Leaf) to $(Split-Path $To -Leaf)" }
function Move-File($From, $To) { & $real['Move-File'] $From $To; Tick "$(Split-Path $From -Leaf) to $(Split-Path $To -Leaf)" }
function Remove-File($Path) { & $real['Remove-File'] $Path; Tick "deleted $(Split-Path $Path -Leaf)" }
function Remove-Tree($Path) {
    if ($hold -and "$Path" -like $hold -and [IO.Directory]::Exists($Path)) { return $false }
    if ([IO.Directory]::Exists($Path)) {
        foreach ($f in @([IO.Directory]::GetFiles($Path, '*', 'AllDirectories') | Select-Object -First 2)) { [IO.File]::Delete($f) }
        Tick "half deleted $(Split-Path $Path -Leaf)"
    }
    if ([IO.Directory]::Exists($Path)) { [IO.Directory]::Delete($Path, $true); Tick "deleted folder $(Split-Path $Path -Leaf)" }
    return $true
}
function Write-TextFile($Path, $Text) { & $real['Write-TextFile'] $Path $Text; Tick "wrote $(Split-Path $Path -Leaf)" }
function Save-ToDisk($Path) { & $real['Save-ToDisk'] $Path; Tick "on the disk: $(Split-Path $Path -Leaf)" }
foreach ($name in @('Remove-Item', 'New-Item', 'Copy-Item', 'Move-Item')) { Set-Item "function:$name" ([scriptblock]::Create("Microsoft.PowerShell.Management\$name @args; Tick '$name'")) }

# ---- stand ins. The database: applied changes | number:name of each sign off | marks of a changed structure
function Read-Db { return [IO.File]::ReadAllText((Join-Path $root 'mysql-data\db.txt')) }
function Write-Db([string]$Text) { [IO.File]::WriteAllText((Join-Path $root 'mysql-data\db.txt'), $Text) }
function Get-People([string]$Db) { return @(("$Db" -split '\|')[1] -split ',' | Where-Object { $_ }) }
function Get-Highest([string]$Db) { return [int](@(Get-People $Db | ForEach-Object { [int]($_ -split ':')[0] }) + 0 | Measure-Object -Maximum).Maximum }
function Add-Person([string]$Name) { $p = (Read-Db) -split '\|'; $p[1] = (@(Get-People (Read-Db)) + "$((Get-Highest (Read-Db)) + 1):$Name") -join ','; Write-Db ($p -join '|') }
function Backup-KioskDatabase($Root, $App, $OutFile) {
    if ($diskFull) { throw 'there is not enough space on the disk' }
    [IO.File]::WriteAllText($OutFile, 'half'); Tick 'half a dump'; [IO.File]::WriteAllText($OutFile, (Read-Db)); Tick 'dump'
}
function Restore-KioskDatabase($Root, $App, $SqlFile) {
    $script:loads++
    Write-Db 'EMPTY'; Tick 'database emptied'
    if ($loadFails) { throw 'the database copy could not be loaded back (exit code 1)' }
    Write-Db ([IO.File]::ReadAllText($SqlFile)); Tick 'database loaded'
}
function Invoke-SignOffs($App, $Arguments) {
    $o = @{}; for ($i = 1; $i -lt $Arguments.Count; $i += 2) { $o[$Arguments[$i]] = $Arguments[$i + 1] }
    if ($Arguments[0] -eq 'last') { [IO.File]::WriteAllText($o['--out'], "$(Get-Highest (Read-Db))"); Tick 'last number'; return 0 }
    if ($Arguments[0] -eq 'newer') {
        if ((Read-Db) -eq 'EMPTY' -or $cannotCount) { return 1 }
        $last = [int][IO.File]::ReadAllText($o['--since'])
        $rows = @(Get-People (Read-Db) | Where-Object { [int]($_ -split ':')[0] -gt $last })
        if ($rows.Count) { [IO.File]::WriteAllText($o['--out'], ($rows -join ',')); Tick 'newer rows' }
        [IO.File]::WriteAllText($o['--summary'], "{`"rowCount`":$($rows.Count),`"text`":`"$($rows.Count) sign off(s) saved after the backup was made`"}"); Tick 'counted'
        if ($rows.Count) { return 10 } else { return 0 }
    }
    if ($addFails) { return 1 }
    $p = (Read-Db) -split '\|'; $p[1] = (@(Get-People (Read-Db)) + @([IO.File]::ReadAllText($o['--from']) -split ',')) -join ','
    Write-Db ($p -join '|'); Tick 'newer rows added'; return 0
}
function Get-AppliedMigrations { return @(((Read-Db) -split '\|')[0] -split ',') }
function Invoke-Native($Exe, $Arguments, [switch]$Quiet) {
    $to = $Arguments[-1]
    if ("$($Arguments[1])" -like '*mysql.zip') { Add-MySql $to $(if ($mysqlInPackage -eq '8.4.12') { 'new' } else { 'old' }) -Halfway; return 0 }
    if ("$Exe" -like '*tar*') { New-Version $to 8 -Halfway; return 0 }
    Copy-Folder $Arguments[0] $Arguments[1]; Tick 'settings copied'; return 1
}
function Invoke-Setup($App, $SetupArgs, $StdIn) {
    if ($SetupArgs[0] -ne 'install') { [IO.File]::AppendAllText((Join-Path $App 'backend\.env'), "`r`n$StdIn"); Tick 'set-env'; return 0 }
    # the real program makes these empty folders in the version it sets up
    foreach ($d in @('uploads\photos', 'logs', 'backend\data')) { [void][IO.Directory]::CreateDirectory((Join-Path $App $d)) }; Tick 'empty folders'
    if ($migration -eq 'none') { return 0 }
    $p = (Read-Db) -split '\|'
    Write-Db "$($p[0])|$($p[1])|half"; if ($signOffUnseen) { Add-Person 'Unseen' }; Tick 'half a change' # MySQL keeps the first half, and the list does not have the change yet
    if ($migration -eq 'fails half way') { return 1 }
    Write-Db "001,002|$($p[1])|changed"; Tick 'changes'
    return 0
}
function Start-Kiosk { $script:starts++; Tick 'start'; if ($signOffInCheck) { $script:signOffInCheck = $false; Add-Person 'InCheck' } }
function Stop-KioskServers { return 0 }
function Wait-KioskReady { return $true }
function Test-TcpOpen { return $true }
function Start-KioskMySql { return $mysqlAnswers }
function Stop-KioskMySql { }
function Get-MySqlVersion($Root) { if (-not (Test-Path "$Root\mysql\bin\mysqld.exe")) { return $null }; if ([IO.File]::ReadAllText((Join-Path $Root 'mysql\bin\mysqld.exe')) -eq 'new') { return '8.4.12' }; return '8.4.11' }
function Invoke-UpdateCheck { return 0 }
function Save-UpdateNote { $script:noted = "$($args[2]) $($args[3]) to $($args[4]), tried $($args[7]), restored $($args[8])" }
function Start-Sleep { } # the retries of a held file are not what is tested here
function Set-BluetoothEnv { }
function Enter-UpdateLock { }
function Remove-KioskAutoUpdateTask { }
function Set-PrivateAcl { }
function Set-RootAcl { }
function Get-UserSid { return 'S-1-5-21-1' }
function Initialize-MySqlData { return 'kept' }
function Get-Leftovers($Root, $Info, $DataKept) { return @(Get-ChildItem -LiteralPath $Root -Force -ErrorAction SilentlyContinue | Where-Object { -not $DataKept -or @('data', 'mysql-data') -notcontains $_.Name } | ForEach-Object { "folder $($_.FullName)" }) }
# what Invoke-Install asks Windows before it starts. $service: MySQL runs as a service, so it goes on after an uninstall that
# was not allowed to stop it, and its program path cannot be read without administrator rights
function Test-Package { return (Get-Package) }
function Test-Admin { return $false }
function Get-Service { }
function Get-ServiceState { if ($service -and (Test-Path "$root\mysql\bin\mysqld.exe")) { return 'Running' } }
function Get-PortOwner($Port) { if ($Port -eq 3307 -and (Get-ServiceState)) { return [pscustomobject]@{ Port = $Port; ProcessId = 4; Name = 'mysqld.exe'; Text = '' } } }
function Get-CimInstance { return [pscustomobject]@{ PathName = "`"$root\mysql\bin\mysqld.exe`"" } }
function Read-Answer($Question, $Default) { return $Default }
function Read-AdminAccount { }
function Open-ImportFile { return $fromOldPc }
function Show-Done { }
# the administrator's part. $admin = 'no': the person answers No to the question of Windows
function Invoke-MachineRemove($Root, $Rules, $All) {
    if ($admin -eq 'no') { return [pscustomobject]@{ ok = $false; refused = $true; error = 'administrator rights were not given' } }
    foreach ($d in @('mysql', 'mysql.new', 'mysql.old')) { if (-not (Remove-Tree (Join-Path $Root $d))) { return [pscustomobject]@{ ok = $false; refused = $false; error = "$d could not be deleted" } } }
    if ($All) { [void](Remove-KioskRoot $Root) }
    return [pscustomobject]@{ ok = $true; refused = $false }
}
function Invoke-Machine($What) {
    if ("$What" -like '*Remove*') { return (Invoke-MachineRemove $root '' $false) }
    if ($admin -eq 'no') { return [pscustomobject]@{ ok = $false; refused = $true; error = 'administrator rights were not given' } }
    if (-not (Test-Path "$root\mysql\bin\mysqld.exe")) { Add-MySql "$root\mysql" 'old' -Halfway; Write-MySqlIni $root 3307 }
    [void](Remove-Tree "$root\mysql.old")
    return [pscustomobject]@{ ok = $true; refused = $false; mysql = 'kept'; mysqlVersion = (Get-MySqlVersion $root); items = @([pscustomobject]@{ type = 'service'; id = $ServiceName; text = 'the MySQL service' }) }
}
function Move-KioskLog { }
function Confirm-Choice($Question, $Default) { if ($NonInteractive) { return $Default }; $script:asked++; if ($answer -eq 'default') { return $Default }; return ($answer -eq 'yes') }
$NoStart = $false; $PackageDir = Join-Path $work 'package'; $CheckRegressionExit = 4; $NonInteractive = $false; $DryRun = $false
$Check = $false; $Update = $false; $AllowDowngrade = $false; $NoFirewall = $true; $Role = ''; $Port = 0; $MySqlPort = 0; $Bluetooth = ''

# one app folder of the package. Its start file is a stand in for the kiosk: when it runs, a visitor signs off
$startJs = @'
const fs = require('fs'); const path = require('path');
const db = path.join(__dirname, '..', 'mysql-data', 'db.txt');
if (!fs.existsSync(path.join(__dirname, 'backend', '.env'))) { console.log('started without its settings'); process.exit(0); }
const p = fs.readFileSync(db, 'utf8').split('|');
if (p.length < 3) { console.log('started on a broken database'); process.exit(0); }
const next = Math.max(0, ...p[1].split(',').filter(Boolean).map((r) => Number(r.split(':')[0]))) + 1;
p[1] = [...p[1].split(',').filter(Boolean), `${next}:Visitor${next}`].join(',');
fs.writeFileSync(db, p.join('|'));
// like the real kiosk: where its settings are missing, it starts with the ones it brings
const settings = path.join(__dirname, 'backend', 'data', 'settings.json');
if (!fs.existsSync(settings)) { fs.mkdirSync(path.dirname(settings), { recursive: true }); fs.writeFileSync(settings, 'built in'); }
fs.mkdirSync(path.join(__dirname, 'uploads'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'uploads', `Visitor${next}.jpg`), 'x');
console.log(`started ${JSON.parse(fs.readFileSync(path.join(__dirname, 'version.json'))).build} on ${p[0]}/${p[2]}`);
'@
# starts what lies in app\startAll.js. The stop sign waits for ever when the kiosk is closed: here that ends the program
$driver = Join-Path $work 'start.js'
$driverJs = @'
const file = require('path').join(process.argv[2], 'startAll.js');
if (!require('fs').existsSync(file)) { console.log('no start file'); process.exit(0); }
const sign = require(file);
if (sign.run) sign.run(process.argv[2], { box: () => {}, wait: () => { console.log('blocked'); process.exit(0); } });
'@
function New-Version([string]$App, [int]$Build, [switch]$Halfway) {
    foreach ($d in @('runtime\node', 'backend', 'assets')) { [void][IO.Directory]::CreateDirectory((Join-Path $App $d)) }
    [IO.File]::WriteAllText((Join-Path $App '.shipped-assets.txt'), "logo.png`n"); [IO.File]::WriteAllText((Join-Path $App 'assets\logo.png'), "of build $Build")
    [IO.File]::WriteAllText((Join-Path $App 'runtime\node\node.exe'), 'x')
    if ($Halfway) { Tick 'half unpacked' }
    [IO.File]::WriteAllText((Join-Path $App 'startAll.js'), $startJs)
    [IO.File]::WriteAllText((Join-Path $App 'version.json'), "{`"build`":$Build,`"commit`":`"c$Build`"}")
    if ($Halfway) { Tick 'unpacked' }
}
function Add-MySql([string]$To, [string]$What, [switch]$Halfway) {
    [void][IO.Directory]::CreateDirectory((Join-Path $To 'bin'))
    [IO.File]::WriteAllText((Join-Path $To 'bin\mysqld.exe'), $What); if ($Halfway) { Tick 'half of MySQL unpacked' }
    [IO.File]::WriteAllText((Join-Path $To 'bin\mysqldump.exe'), $What); if ($Halfway) { Tick 'MySQL unpacked' }
}
function New-Root {
    $script:cut = -1
    $script:root = Join-Path $work ([guid]::NewGuid().ToString('N').Substring(0, 8))
    $script:frozen = "$root-off"
    foreach ($p in @('app\backend\data', 'app\uploads', 'app\logs', 'mysql-data', 'data\backups\20200101-000000-build1')) { [void][IO.Directory]::CreateDirectory((Join-Path $root $p)) }
    New-Version (Join-Path $root 'app') 7
    foreach ($p in @('app\backend\.env', 'app\backend\data\settings.json', 'app\uploads\photo.jpg', 'app\logs\kiosk.log', 'app\assets\mine.png', 'data\backups\20200101-000000-build1\database.sql')) { [IO.File]::WriteAllText((Join-Path $root $p), 'own') }
    Add-MySql (Join-Path $root 'mysql') 'old'; Write-MySqlIni $root 3307
    Write-Db '001|1:Ann,2:Ben|plain'
    $script:info = [pscustomobject]@{ build = 7; mode = $(if ($service) { 'service' } else { 'process' }); port = 3000; mysqlPort = 3307; mysqlVersion = '8.4.11'; role = 'Laptop'; items = @(); commit = 'c7'; updatedAt = '' }
    Save-InstallInfo $root $info
    $script:loads = 0; $script:starts = 0; $script:asked = 0; $script:loadFails = $false; $script:addFails = $false; $script:cannotCount = $false; $script:diskFull = $false; $script:signOffInCheck = $false; $script:signOffUnseen = $false; $script:StartAfter = $false; $script:noted = ''; $script:overKept = $false; $script:mysqlInPackage = '8.4.11'; $script:hold = ''; $script:admin = 'yes'
    $script:mysqlAnswers = $true; $script:NonInteractive = $false; $script:answer = 'default'; $script:TestFail = ''; $said.Clear(); $script:n = 0
}
function Get-Package { return [pscustomobject]@{ build = $(if ($OnlyNewer) { 1 } else { 8 }); commit = 'c8'; mysql = $mysqlInPackage; node = '22'; unpackedMB = 1; longestPath = 40; migrations = $(if ($migration -eq 'none') { @('001') } else { @('001', '002') }) } }
# One run of install.cmd with the package of build 8. It repairs what a run before left, and then installs or updates.
# -RepairOnly: with a package that is not newer, as every night, so it ends after the repair
function Invoke-Update([switch]$RepairOnly) {
    $InstallDir = $root; $OnlyNewer = [bool]$RepairOnly; $NoService = -not $service; $ImportData = $(if ($fromOldPc) { 'the file of the old PC' })
    $script:Resume = $null; $script:KeptIn = $null; $script:AdminMissing = $false; $script:mid = ''
    try { $code = @(Invoke-Install 6>$null)[-1]; if ($code -eq 0) { return 'done' }; return "exit $code" } catch { return "$($_.Exception.Message)" }
}
# $overKept: the kiosk was uninstalled with its data kept, so this run installs it again
function Invoke-Repair { return (Invoke-Update -RepairOnly:(-not $overKept)) }
# Invoke-Install asks this right after its repair: here is what the repair alone left. $repairing: only the repair is looked at
function Compare-Build($Package, $Installed) {
    if ($watch -and (Test-Path "$root\app")) { $script:mid = Get-Fault 'done' $watch }
    if ($repairing -and (Test-Path "$root\app")) { throw 'repaired' }
    & $real['Compare-Build'] $Package $Installed
}
function Invoke-Remove([switch]$All) {
    $InstallDir = $root; $RemoveData = [bool]$All; $ConfirmDelete = 'DELETE'; $NonInteractive = $true
    try { return @(Invoke-Uninstall 6>$null)[-1] } catch { return "$($_.Exception.Message)" }
}
# an update that is cut off right after the operation with this name
function Stop-UpdateAfter([string]$Changes, [string]$After) {
    for ($c = 1; $c -le 200; $c++) {
        New-Root; $script:migration = $Changes; $script:TestFail = ''; $script:cut = $c; [void](Invoke-Update)
        if ($cut -ge 0) { throw "no operation '$After' in this update" }
        if ($at -eq $After) { Use-Copy $frozen; return }
    }
}
function Use-Copy([string]$Folder) { [IO.Directory]::Delete($root, $true); Copy-Folder $Folder $root; $said.Clear() }
function Start-AtSignIn {
    if (-not (Test-Path -LiteralPath (Join-Path $root 'app'))) { return 'no app' }
    return "$(@(& node $driver (Join-Path $root 'app') 2>&1)[-1])"
}
function Get-Build { $v = Read-JsonFile (Join-Path $root 'app\version.json'); if ($v) { return [int]$v.build }; return 0 }
function Test-Own([string]$App) { return (@(@('backend\.env', 'backend\data\settings.json', 'uploads\photo.jpg', 'logs\kiosk.log', 'assets\mine.png') | Where-Object { -not (Test-Path -LiteralPath (Join-Path $App $_)) -or -not [IO.File]::ReadAllText((Join-Path $App $_)).StartsWith('own') }).Count -eq 0) }
function Test-Has([string]$Text) { return (@($said | Where-Object { $_.Contains($Text) }).Count -gt 0) }
# what is wrong with the state after a run that ended well: '' when it is one whole kiosk with everybody in it
function Get-Fault([string]$End, [string[]]$People) {
    $db = Read-Db; $build = Get-Build; $p = @()
    if ($End -ne 'done') { $p += "the run ends with $End after '$(@($said | Select-Object -Last 6) -join ' / ')'" }
    if (-not (Test-Own (Join-Path $root 'app'))) { $p += 'photos, keys or settings are not back' }
    $fits = if ($build -eq 7) { $db -like '001|*|plain' } elseif ($build -eq 8) { ($migration -eq 'none' -and $db -like '001|*|plain') -or $db -like '001,002|*|changed' } else { $false }
    if (-not $fits) { $p += "build $build with the database $db" }
    if ((Test-AppClosed (Join-Path $root 'app')) -or (Get-UnfinishedUpdate $root) -or (Test-Path "$root\app.new") -or (Test-Path "$root\app.old") -or (Test-Path "$root\data\backups\unfinished") -or (Test-Path "$root\data\kept") -or (Test-Path "$root\mysql.new") -or (Test-Path "$root\mysql.old") -or (Test-Path "$root\data\install-state.json")) { $p += 'something is left' }
    if (-not (Test-Path "$root\mysql\bin\mysqld.exe") -or -not (Test-Path "$root\mysql\bin\mysqldump.exe") -or -not (Test-Path "$root\mysql\my.ini")) { $p += 'MySQL is not whole' }
    elseif ((Get-MySqlVersion $root) -ne "$((Get-InstallInfo $root).mysqlVersion)") { $p += 'the record names another MySQL' }
    if ([int](Get-InstallInfo $root).build -ne $build) { $p += "the record says build $((Get-InstallInfo $root).build)" }
    foreach ($who in $People) { if (@(Get-People $db | Where-Object { $_ -like "*:$who" }).Count -ne 1) { if (-not $watch) { $script:lost++ }; $p += "$who IS LOST" } elseif ($who -like 'Visitor*' -and -not (Test-Path "$root\app\uploads\$who.jpg")) { $p += "the photo of $who is lost" } }
    return ($p -join '; ')
}
# two states with the same files are one state: what counts is every file with its contents, without dates
function Get-Print {
    $t = foreach ($f in @([IO.Directory]::GetFileSystemEntries($root, '*', 'AllDirectories') | Sort-Object)) {
        $c = ''; if ([IO.File]::Exists($f)) { $c = [IO.File]::ReadAllText($f) }
        "$($f.Substring($root.Length))=$c"
    }
    return (("$($migration -eq 'none')|" + ($t -join "`n")) -replace '\d{8}-\d{6}', 'T' -replace '\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[^"]*', 'T' -replace '"backupSha256":\s*"\w*"', '')
}
# the start at sign in must fit the state: never without settings, never on half a database
# An uninstall deletes the app once its data is in data\kept, so there nothing may be left to start
function Get-StartFault([string]$Boot) { if ($Boot -eq 'no start file' -and (Test-Own "$root\data\kept\app")) { return '' }; if ($Boot -eq 'blocked' -or $Boot -eq 'no app' -or $Boot -match '^started (7 on 001/plain|8 on 001,002/changed)$' -or ($migration -eq 'none' -and $Boot -eq 'started 8 on 001/plain')) { return '' }; return "at sign in: $Boot" }

$seen = @{}; $states = 0; $bad = 0; $lost = 0; $refused = 0; $started = 0; $uninstalls = 0; $service = $false; $watch = $null; $repairing = $false; $OnlyNewer = $false; $deepest = $(if ($Twice) { 2 } else { 1 })
function Add-Bad([string]$Text) { $script:bad++; if ($bad -le 25) { Write-Host "BAD  $Text" } }
function Test-Uninstall([string]$Where, [string]$State, [string[]]$People) {
    foreach ($all in @($false, $true)) {
        Use-Copy $State
        $before = @([IO.Directory]::GetFiles($root, '*', 'AllDirectories')).Count
        $code = Invoke-Remove -All:$all
        $script:uninstalls++
        if ($all) { if ($code -ne 0 -or (Test-Path -LiteralPath $root)) { Add-Bad "$Where | an uninstall with -RemoveData ends with $code"; continue } }
        elseif ($code -eq 3) { if (@([IO.Directory]::GetFiles($root, '*', 'AllDirectories')).Count -ne $before) { Add-Bad "$Where | a refused uninstall deleted something" } }
        elseif ($code -ne 0 -or -not (Test-Own "$root\data\kept\app") -or @($People | Where-Object { $_ -like 'Visitor*' -and -not (Test-Path "$root\data\kept\app\uploads\$_.jpg") }).Count) { Add-Bad "$Where | an uninstall that keeps the data ends with $code and lost photos or keys" }
        elseif (Test-Path "$root\mysql") { Add-Bad "$Where | an uninstall that keeps the data leaves MySQL" }
    }
    [void][IO.Directory]::CreateDirectory($root)
}
# Every cut has a name, and each one belongs to one part. .github/scripts/ci-summary.js proves that the parts together did all
$cuts = New-Object 'Collections.Generic.List[string]'; $mine = New-Object 'Collections.Generic.List[string]'
function Test-Mine([string]$Name) {
    $cuts.Add($Name)
    if (($cuts.Count - 1) % $partCount -ne $partNo - 1) { return $false }
    $mine.Add($Name)
    return $true
}

# one state after a cut: sign in, uninstalls, and the next run, with -Twice itself cut after every operation
function Test-Cut([string]$Where, [string[]]$People, [int]$Level) {
    $boot = Start-AtSignIn
    $fault = Get-StartFault $boot
    if (-not $fault -and @(Get-ChildItem -Path (Join-Path $root 'data\backups\*-build*\database.sql')).Count -eq 0) { $fault = 'there is no whole backup' }
    if ($fault) { Add-Bad "$Where | $fault" }
    if ($boot -eq 'blocked' -and $migration -eq 'none' -and -not $TestFail -and (Test-Path "$root\mysql\bin\mysqld.exe")) { Add-Bad "$Where | an update without database changes keeps the kiosk closed" }
    if ($boot -like 'started*') { $script:started++; $People += "Visitor$(Get-Highest (Read-Db))" }
    $print = (Get-Print) + ($People -join ',')
    if ($seen[$print] -and $seen[$print] -le $Level) { return }
    $new = -not $seen[$print]
    $seen[$print] = $Level
    $here = "$root-$Level"; Copy-Folder $root $here
    if ($Level -lt $deepest) {
        for ($d = 1; $d -le 200; $d++) {
            $script:n = 0; $script:cut = $d; $repairing = $true
            [void](Invoke-Update)
            $repairing = $false
            if ($cut -ge 0) { $script:cut = -1; break }
            $second = $at
            Use-Copy $frozen
            Test-Cut "$Where, then after '$second'" $People ($Level + 1)
            Use-Copy $here
        }
        Use-Copy $here
    }
    if (-not $new) { return }
    $script:states++
    Test-Uninstall $Where $here $People; Use-Copy $here
    # the next run: what its repair left, and what is there at its end. An update that has to fail puts everything back
    $fails = $TestFail -or $migration -eq 'fails half way'
    for ($try = 1; $try -le 3; $try++) {
        $watch = $People; $end = Invoke-Update; $watch = $null; $was = $lost
        $fault = Get-Fault $(if ($fails -and $end -eq 'STOP:1') { 'done' } else { $end }) $People
        if ($try -gt 1) { $script:lost = $was }
        if (-not $fault -and -not $mid) { break }
        if ($try -eq 1) { Add-Bad "$Where | at sign in: $boot | the next run, after its repair: $mid | at its end: $fault" }
        if ($try -eq 3 -and $end -ne 'done') { $script:refused++; Write-Host "     refused for ever: $end" }
    }
}

try {
    [void][IO.Directory]::CreateDirectory($work)
    [IO.File]::WriteAllText($driver, $driverJs)

    # ---- an update that fails by itself, and one that works
    foreach ($case in @(@('none', ''), @('none', 'after-start'), @('fails half way', ''), @('works', 'after-migrations'), @('works', 'after-start'), @('works', ''))) {
        New-Root; $migration = $case[0]; $TestFail = $case[1]
        $good = -not $TestFail -and $migration -ne 'fails half way'
        $end = Invoke-Update
        $fault = Get-Fault $(if ($good) { $end } elseif ($end -eq 'STOP:1') { 'done' } else { $end }) @('Ann', 'Ben')
        $wanted = if ($good) { 8 } else { 7 }
        $name = "an update, database changes: $migration, $(if ($TestFail) { "fails $TestFail" } elseif ($good) { 'works' } else { 'fails there' })"
        Test-That "${name}: build $wanted is there with everything, without a word about two folders" (-not $fault -and (Get-Build) -eq $wanted -and -not (Test-Has 'both had files')) "$end, build $(Get-Build), $(Read-Db), backup loaded $loads time(s) $fault"
        Test-That '   the backup is loaded once when the database was changed, and never otherwise' ($loads -eq $(if ($good -or $migration -eq 'none') { 0 } else { 1 })) "$loads"
        if (-not $good) { Test-That '   it only says the database was not changed when no change was tried' ((Test-Has 'the database was not changed') -eq ($migration -eq 'none') -and (Test-Has 'the database is back') -eq ($migration -ne 'none')) ($said | Where-Object { $_ -like 'the database*' }) }
    }

    # ---- somebody signed off after the backup. It is never replaced silently: counted, told, and copied back
    foreach ($case in @(
            @{ Name = 'at night'; Night = $true; Ends = 'STOP:3'; Build = 8 },
            @{ Name = 'a person presses Enter'; Ends = 'STOP:1'; Build = 7; Says = 'copied into it: 1 sign off(s)' },
            @{ Name = 'a person says no'; Answer = 'no'; Ends = 'STOP:3'; Build = 8 },
            @{ Name = 'they cannot be copied back'; AddFails = $true; Ends = 'STOP:1'; Build = 7; Says = 'Not in the database: 1 sign off(s)'; Missing = $true },
            @{ Name = 'they cannot be counted, at night'; NoCount = $true; Night = $true; Ends = 'STOP:3'; Build = 8 },
            @{ Name = 'they cannot be counted, and a person presses Enter'; NoCount = $true; Ends = 'STOP:3'; Build = 8 },
            @{ Name = 'they cannot be counted, and a person says yes'; NoCount = $true; Answer = 'yes'; Ends = 'STOP:1'; Build = 7; Says = 'It is not known whether visitors signed off'; Missing = $true }
        )) {
        New-Root; $migration = 'works'; $TestFail = 'after-start'; $signOffInCheck = $true
        $NonInteractive = [bool]$case.Night; $cannotCount = [bool]$case.NoCount; $addFails = [bool]$case.AddFails
        if ($case.Answer) { $answer = $case.Answer }
        $end = Invoke-Update
        $told = @(Get-MissingSignOffs $root)
        $copy = @(Get-ChildItem -Path "$root\data\backups\*\before-put-back.sql" | ForEach-Object { [IO.File]::ReadAllText($_.FullName) }) -join ''
        $here = @(Get-People (Read-Db) | Where-Object { $_ -like '*:InCheck' }).Count
        $fine = $end -eq $case.Ends -and (Get-Build) -eq $case.Build -and [int](Get-InstallInfo $root).build -eq $case.Build -and -not (Get-UnfinishedUpdate $root) -and -not (Test-AppClosed "$root\app") -and (-not $case.Says -or (Test-Has $case.Says))
        if ($case.Missing) { $fine = $fine -and $here -eq 0 -and $told.Count -eq 1 -and $copy.Contains('InCheck') -and @(Get-OldBackups "$root\data\backups" '').Count -eq 0 } else { $fine = $fine -and $here -eq 1 -and $told.Count -eq 0 }
        Test-That "a sign off after the backup, $($case.Name): $(if ($case.Missing) { 'told on every run, and kept in a file' } else { 'it is in the database' })" ($fine -and (Get-StartFault (Start-AtSignIn)) -eq '') "$end, build $(Get-Build), $(Read-Db), asked $asked time(s), $($told -join ' ')"
    }

    # ---- a next run that cannot put the database back stops, changes nothing and keeps the kiosk closed
    foreach ($case in @(
            @{ Name = 'the backup is gone'; Do = { Remove-Item "$root\data\backups\*-build7\database.sql" }; Ends = 'STOP:3' },
            @{ Name = 'the backup is another file'; Do = { Set-Content "$root\data\backups\*-build7\database.sql" 'x' }; Ends = 'STOP:3' },
            @{ Name = 'MySQL does not answer'; Do = { $script:mysqlAnswers = $false }; Ends = 'STOP:1' },
            @{ Name = 'at night, with a sign off in the half changed database'; Do = { Add-Person 'Late'; $script:NonInteractive = $true }; Ends = 'STOP:3' },
            @{ Name = 'the present database cannot be counted and not saved'; Do = { $script:cannotCount = $true; $script:answer = 'yes'; $script:diskFull = $true }; Ends = 'STOP:3' },
            @{ Name = 'the note is empty'; Note = ''; Ends = 'STOP:3' },
            @{ Name = 'the note is damaged'; Note = '{"to":8,"data'; Ends = 'STOP:3' },
            @{ Name = 'the note is null'; Note = 'null'; Ends = 'STOP:3' },
            @{ Name = 'the note is a number'; Note = '5'; Ends = 'STOP:3' },
            @{ Name = 'the note names no build'; Note = '{"database":true}'; Ends = 'STOP:3' },
            @{ Name = 'the note names a file outside the backups'; Note = '{"to":8,"database":true,"backup":"..\\..\\mysql-data","backupSha256":""}'; Ends = 'STOP:3' }
        )) {
        New-Root; $migration = 'fails half way'; $cut = 0; [void](Invoke-Update); $steps = $n; $at = ''
        for ($c = $steps; $c -ge 1 -and $at -ne 'half a change'; $c--) { New-Root; $cut = $c; [void](Invoke-Update) }
        Use-Copy $frozen
        $good = "$root-good"; Copy-Folder $root $good
        if ($case.Do) { & $case.Do } else { [IO.File]::WriteAllText((Get-UnfinishedFile $root), $case.Note) }
        $was = Read-Db
        $end = Invoke-Repair
        $boot = Start-AtSignIn
        $kept = $end -eq $case.Ends -and (Read-Db) -ceq $was -and $was -like '*half' -and (Test-Path (Get-UnfinishedFile $root)) -and $boot -eq 'blocked' -and (Test-Own "$root\app")
        Test-That "$($case.Name): the next run stops, and the kiosk stays closed" $kept "$end, $(Read-Db), at sign in: $boot, $($said[-1])"
        if ($case.Do -and $case.Name -notlike '*backup*') {
            $mysqlAnswers = $true; $cannotCount = $false; $diskFull = $false; $NonInteractive = $false; $answer = 'default'; $said.Clear()
            $who = @('Ann', 'Ben') + @($(if ($was -like '*Late*') { 'Late' }))
            $fault = Get-Fault (Invoke-Repair) @($who | Where-Object { $_ })
            Test-That '   and the run after that puts everything right' (-not $fault) "$(Read-Db) $fault"
        }
    }
    New-Root; $migration = 'works'; $TestFail = 'after-start'
    & { function Undo-Update { throw 'off' }; [void](Invoke-Update) }
    Open-App "$root\app"; Add-Person 'Late'; $was = Read-Db; $said.Clear()
    $end = Invoke-Repair
    Test-That 'an older package opened the kiosk in the meantime: nothing is replaced, and the text says so' ($end -eq 'STOP:3' -and (Read-Db) -ceq $was -and $asked -eq 0 -and (Test-Has 'an older package opened the kiosk again')) "$end, $(Read-Db)"
    # what the text tells the person to do
    [IO.File]::Delete((Get-UnfinishedFile $root)); $end = Invoke-Repair; $fault = Get-Fault $end @('Ann', 'Ben', 'Late')
    Test-That '   and with the note deleted the next run goes on with the database as it is' (-not $fault -and $loads -eq 0) "$end, $(Read-Db), loaded $loads time(s) $fault"

    # without a database change there is nothing to decide: the released installer puts build 7 back next to the note
    New-Root; $migration = 'none'; $TestFail = 'after-start'
    & { function Undo-Update { throw 'off' }; [void](Invoke-Update) }
    [IO.Directory]::Delete("$root\app.old", $true); [IO.File]::WriteAllText("$root\app\version.json", '{"build":7,"commit":"c7"}')
    Open-App "$root\app"; Add-Person 'Late'; $says = "$(Get-UnfinishedUpdate $root)"
    $end = Invoke-Repair; $fault = Get-Fault $end @('Ann', 'Ben', 'Late')
    Test-That 'the same without a database change: the next run clears the note, and nobody has to decide' ($says -like '*run update.cmd*' -and -not $fault -and $loads -eq 0) "$end, $(Read-Db) $fault, before it: $says"

    New-Root; $migration = 'fails half way'; $diskFull = $false
    & { function Backup-KioskDatabase($Root, $App, $OutFile) { if ($OutFile -like '*before-put-back*') { throw 'there is not enough space on the disk' }; [IO.File]::WriteAllText($OutFile, (Read-Db)) }; $script:end = Invoke-Update }
    $fault = Get-Fault $(if ($end -eq 'STOP:1') { 'done' } else { $end }) @('Ann', 'Ben')
    Test-That 'a full disk does not stop the way back when nobody signed off since the backup' (-not $fault -and (Test-Has 'could not be saved')) "$end, $(Read-Db) $fault"

    # ---- other things that go wrong without a power cut
    New-Root; $migration = 'works'; $TestFail = 'after-start'; $loadFails = $true
    $end = Invoke-Update; $db = Read-Db; $boot = Start-AtSignIn; $loadFails = $false
    $fault = Get-Fault (Invoke-Repair) @('Ann', 'Ben')
    Test-That 'the backup is not loaded to its end: the kiosk stays closed on the empty database, and the next run loads it again' ($end -eq 'STOP:1' -and $db -eq 'EMPTY' -and $boot -eq 'blocked' -and -not $fault -and (Get-Build) -eq 7) "$end, database $db, at sign in: $boot, then $(Read-Db) $fault"

    New-Root; $migration = 'works'; $TestFail = 'after-start'
    & { function Save-WholeJson($Path, $Value) { if ($Path -like '*update-unfinished*' -and $starts) { throw 'there is not enough space on the disk' }; & $real['Save-WholeJson'] $Path $Value }; $script:end = Invoke-Update }
    Test-That 'a note that cannot be written stops the way back before the database is touched: the new version stays and runs' ($end -eq 'STOP:1' -and $loads -eq 0 -and (Get-Build) -eq 8 -and (Read-Db) -like '001,002|*|changed' -and $StartAfter -and (Start-AtSignIn) -like 'started 8*') "$end, build $(Get-Build), $(Read-Db)"

    New-Root; $TestFail = 'after-start'
    & { function Start-Kiosk { $script:open = [IO.File]::Open("$root\app\uploads\photo.jpg", 'Open', 'Read', 'None') }; $script:end = Invoke-Update }
    $boot = Start-AtSignIn
    $InstallDir = $root; $RemoveData = $false; $NonInteractive = $true
    $code = Invoke-Uninstall 6>$null
    $open.Dispose()
    $fine = $end -eq 'STOP:1' -and $boot -eq 'blocked' -and $code -eq 3
    $fault = Get-Fault (Invoke-Repair) @('Ann', 'Ben')
    Test-That 'a photo that another program holds open stops the way back: the kiosk stays closed, no uninstall, and the next run finishes it' ($fine -and -not $fault -and (Get-Build) -eq 7) "$end, at sign in: $boot, uninstall $code, then build $(Get-Build) $fault"
    Test-That '   the repair is in the update history, and the nightly update may try that build again' ($noted -eq 'put-back 7 to 8, tried False, restored True') $noted

    New-Root; $migration = 'none'; $stops = 0
    $open = [IO.File]::Open("$root\app\uploads\photo.jpg", 'Open', 'Read', 'None')
    & { function Stop-KioskServers { $script:stops++; if ($stops -eq 4) { $open.Dispose() }; return 0 }; $script:end = Invoke-Update }
    Test-That 'a start in the middle of the update holds the folder: the servers are stopped again before every try to rename it' ($end -eq 'done' -and (Get-Build) -eq 8) "$end, stopped $stops times"
    $open.Dispose()

    New-Root; $migration = 'works'
    $open = [IO.File]::Open("$root\app\uploads\photo.jpg", 'Open', 'Read', 'None')
    & { function Get-KioskProcesses { return @('mysqld') }; function Stop-KioskMySql { $open.Dispose(); $script:mysqlAnswers = $false }; function Start-KioskMySql { $script:mysqlAnswers = $true; return $true }; $script:end = Invoke-Update }
    $open.Dispose()
    Test-That 'a MySQL that start-kiosk.cmd started from inside the app folder is started again, so the folder can be renamed' ($end -eq 'done' -and (Get-Build) -eq 8 -and $mysqlAnswers) "$end, build $(Get-Build), MySQL answers $mysqlAnswers"

    New-Root; $migration = 'none'; $TestFail = 'after-start'
    & { function Remove-File($Path) { if ($Path -like '*update-unfinished*') { throw 'held' }; & $real['Remove-File'] $Path }; $script:end = Invoke-Update }
    $fault = Get-Fault (Invoke-Repair) @('Ann', 'Ben')
    Test-That 'a note that cannot be deleted, without database changes: the next run opens the kiosk and loads no backup' ($end -eq 'STOP:1' -and $loads -eq 0 -and -not $fault -and (Get-Build) -eq 7) "$end, loaded $loads time(s) $fault"

    New-Root; $migration = 'none'; [void](Invoke-Update)
    $held = [IO.File]::Open((Get-InstallFile $root), 'Open', 'Read', 'None')
    $tries = 0
    & { function Start-Sleep { $script:tries++; if ($tries -eq 3) { $held.Dispose() } }; $script:info = Get-InstallInfo $root }
    Test-That 'a record or note that another program holds for a moment is read again, never taken for a damaged one' ([int]$info.build -eq 8 -and $tries -eq 3) "build $($info.build) after $tries tries"
    foreach ($do in @('Move-File', 'Remove-File', 'Save-ToDisk')) {
        $file = "$root\data\held.json"
        [IO.File]::WriteAllText($file, 'old'); [IO.File]::WriteAllText("$file.part", 'new')
        $held = [IO.File]::Open($file, 'Open', 'Read', 'None')
        $tries = 0
        & { function Start-Sleep { $script:tries++; if ($tries -eq 3) { $held.Dispose() } }; if ($do -eq 'Move-File') { Move-File "$file.part" $file } else { & $do $file } }
        $now = $(if ([IO.File]::Exists($file)) { [IO.File]::ReadAllText($file) } else { 'gone' })
        Test-That "   and $do gets through as well" ($tries -eq 3 -and $now -eq @{ 'Move-File' = 'new'; 'Remove-File' = 'gone'; 'Save-ToDisk' = 'old' }[$do]) "$now after $tries tries"
    }
    $held = [IO.File]::Open((Get-UpdateLockFile $root), 'OpenOrCreate', 'Read', 'ReadWrite'); $tries = 0
    & { function Start-Sleep { $script:tries++; if ($tries -eq 3) { $held.Dispose() } }; & $real['Enter-UpdateLock'] $root }
    Test-That '   and the lock of the installer, into which a waiting stop sign looks' ($tries -eq 3 -and (Test-UpdateRunning $root)) "after $tries tries"
    Exit-UpdateLock
    New-Root; Close-App "$root\app"; Close-App "$root\app"; Open-App "$root\app"
    Test-That 'an app that is closed twice still opens with its own start file' ([IO.File]::ReadAllText("$root\app\startAll.js") -ceq $startJs) (Start-AtSignIn)

    foreach ($night in @($false, $true)) {
        New-Root; $migration = 'fails half way'; $signOffUnseen = $true; $NonInteractive = $night
        $end = Invoke-Update; $db = Read-Db; $boot = Start-AtSignIn; $NonInteractive = $false
        $fault = Get-Fault $(if ($night) { Invoke-Repair } else { 'done' }) @('Ann', 'Ben', 'Unseen')
        $fine = if ($night) { $end -eq 'STOP:3' -and $db -like '*:Unseen|half' -and $boot -eq 'blocked' } else { $end -eq 'STOP:1' }
        Test-That "a server that the installer did not find saves somebody during the change, $(if ($night) { 'at night: it stops, and a person decides' } else { 'with a person: copied back' })" ($fine -and -not $fault) "$end, database $db, at sign in: $boot, then $(Read-Db) $fault"
    }
    New-Root; $migration = 'fails half way'; $cannotCount = $true; $NonInteractive = $true
    $end = Invoke-Update
    $fault = Get-Fault $(if ($end -eq 'STOP:1') { 'done' } else { $end }) @('Ann', 'Ben')
    Test-That 'a change that stops half way is taken back at night, although nobody can count in that database: the kiosk was closed' (-not $fault -and $loads -eq 1 -and @(Get-MissingSignOffs $root).Count -eq 0) "$end, loaded $loads time(s) $fault"

    foreach ($late in @($true, $false)) {
        New-Root; $migration = 'works'; $TestFail = 'after-start'; $signOffInCheck = $late
        & { function Move-File($From, $To) { if ($To -like '*put-back.json') { throw 'there is not enough space on the disk' }; & $real['Move-File'] $From $To }; $script:end = Invoke-Update }
        $boot = Start-AtSignIn
        if ($late) { Test-That 'newer sign offs that cannot be written down stop the way back before the database is touched' ($end -eq 'STOP:1' -and $loads -eq 0 -and (Read-Db) -like '*:InCheck*' -and $boot -like 'started 8*') "$end, $(Read-Db), at sign in: $boot" }
        else { Test-That '   without any it goes on, and says nothing about missing ones' ($end -eq 'STOP:1' -and $loads -eq 1 -and $boot -like 'started 7*' -and @(Get-MissingSignOffs $root).Count -eq 0) "$end, $(Read-Db), at sign in: $boot" }
    }
    foreach ($changes in @('works', 'none')) {
        New-Root; $migration = $changes; $TestFail = 'after-start'
        & { function Save-WholeJson($Path, $Value) { if ($Path -like '*update-unfinished*') { throw 'there is not enough space on the disk' }; & $real['Save-WholeJson'] $Path $Value }; $script:end = Invoke-Update }
        $fault = Get-Fault $(if ($end -eq 'STOP:1') { 'done' } else { $end }) @('Ann', 'Ben')
        Test-That "no space for the note, database changes: $changes. The version before comes back and no backup is loaded" (-not $fault -and (Get-Build) -eq 7 -and $loads -eq 0) "$end, build $(Get-Build), started $starts time(s) $fault"
    }

    New-Root; $migration = 'none'; $TestFail = 'after-start'
    & { function Copy-WholeFile { if ($starts) { throw 'there is not enough space on the disk' } }; function Save-WholeJson { if ($starts) { throw 'there is not enough space on the disk' } }; $script:end = Invoke-Update }
    Test-That 'a full disk, no database changes: the version before still comes back' ($end -eq 'STOP:1' -and (Get-Build) -eq 7 -and (Test-Own "$root\app") -and (Start-AtSignIn) -eq 'started 7 on 001/plain') "$end, build $(Get-Build)"
    New-Root; $migration = 'works'; $TestFail = 'after-start'
    & { function Start-KioskMySql { return ($starts -eq 0) }; $script:end = Invoke-Update }
    Test-That 'MySQL does not answer on the way back: the text says that the new version stays, and where the one before is' ($end -eq 'STOP:1' -and (Get-Build) -eq 8 -and (Test-Has 'Build 8 stays, although it failed') -and (Test-Path "$root\app.old") -and (Start-AtSignIn) -like 'started 8*') "$end, build $(Get-Build), $($said[-1])"

    New-Root; $migration = 'works'; $TestFail = 'after-start'
    & { function Undo-Update { throw 'off' }; $script:end = Invoke-Update }
    $noted = "$([IO.File]::Exists((Get-UnfinishedFile $root)))"; [IO.Directory]::Delete("$root\app.old", $true)
    $fault = Get-Fault (Invoke-Repair) @('Ann', 'Ben')
    Test-That 'an older package deleted the version from before the update: the new one stays, with the database that fits it' ($noted -eq 'True' -and -not $fault -and (Get-Build) -eq 8 -and $loads -eq 0) "note: $noted, build $(Get-Build), $(Read-Db) $fault"

    # what counts as installed is the number in the record. The one inside the app folder is only asked about leftovers
    foreach ($point in @('after-migrations', 'after-start', 'check', 'no update at all')) {
        New-Root; $migration = 'works'; if ($point -like 'after-*') { $TestFail = $point }
        [IO.File]::WriteAllText("$root\app\version.json", '{"build":6,"commit":"c6"}')
        [void](Invoke-Repair)
        if ($point -ne 'no update at all') { & { function Invoke-UpdateCheck { if ($point -eq 'check' -and $starts) { return $CheckRegressionExit }; return 0 }; function Test-CheckRegression { return $true }; $script:end = Invoke-Update }; [void](Invoke-Repair) }
        $build = [int](Get-InstallInfo $root).build
        Test-That "the record still says the build before (test failure: $point), so the same older package is refused" ($build -eq 7 -and (Compare-Build ([pscustomobject]@{ build = 6 }) (Get-InstallInfo $root)) -eq 'older') "the record says build $build"
    }

    New-Root; [void][IO.Directory]::CreateDirectory("$root\app.old"); $end = Invoke-Update
    Test-That 'a folder of an earlier update that could not be deleted stops the next one while the kiosk is still open' ($end -eq 'STOP:1' -and (Get-Build) -eq 7 -and (Test-Has 'nothing was changed') -and (Start-AtSignIn) -like 'started 7*') "$end, build $(Get-Build)"

    foreach ($left in @($true, $false)) {
        New-Root; $stops = 0
        if ($left) { [void][IO.Directory]::CreateDirectory("$root\app.old"); [IO.File]::WriteAllText("$root\data\install-state.json", '{"action":"update"}') }
        & { function Stop-KioskServers { $script:stops++; return 0 }; [void](Invoke-Repair) }
        if ($left) { Test-That 'leftovers are cleared with the kiosk stopped, it is started afterwards, and an update that an older installer began is told' ($stops -gt 0 -and $StartAfter -and (Test-Has 'by an older installer stopped half way')) "stopped $stops times" }
        else { Test-That '   without leftovers a running kiosk is left alone' ($stops -eq 0 -and -not $StartAfter -and $said.Count -eq 0) "stopped $stops times" }
    }

    New-Root; New-Version "$root\app.new" 8; [IO.Directory]::Move("$root\app\uploads", "$root\app.new\uploads"); [IO.File]::Move("$root\app\backend\.env", "$root\app.new\backend\.env")
    [void][IO.Directory]::CreateDirectory("$root\app\uploads"); foreach ($p in @('photo.jpg', 'second.jpg')) { [IO.File]::WriteAllText("$root\app\uploads\$p", 'other') }
    $both = "$root-both"; Copy-Folder $root $both; $n = 0; $cut = 200; $fault = Get-Fault (Invoke-Repair) @('Ann', 'Ben'); $count = $n; $cut = -1; $wrong = @()
    for ($c = 0; $c -le $count; $c++) {
        if ($c) { Use-Copy $both; $n = 0; $cut = $c; [void](Invoke-Repair); $first = "cut after '$at': "; Use-Copy $frozen; $fault = Get-Fault (Invoke-Repair) @('Ann', 'Ben') } else { $first = '' }
        $aside = @(Get-ChildItem -Path "$root\data\backups\*-set-aside\uploads\*" | ForEach-Object { "$($_.Name)=$([IO.File]::ReadAllText($_.FullName))" }) -join ' '
        if ($fault -or $aside -ne 'photo.jpg=other' -or -not [IO.File]::Exists("$root\app\uploads\second.jpg")) { $wrong += "${first}aside $aside $fault" }
    }
    Test-That 'photos in two folders are put together: the one next to the settings file counts, the other one is kept aside, also after a cut' ($count -gt 5 -and $wrong.Count -eq 0) "$count cuts, $($wrong -join ' / ')"

    # ---- the small files that start the scripts
    New-Root; [IO.File]::Delete("$root\app\startAll.js"); $end = Invoke-Update
    Test-That 'a version without its start file can be repaired by an update' (-not (Get-Fault $end @('Ann', 'Ben')) -and (Get-Build) -eq 8) $end
    # the repair of these two is cut off as well: the last leftover must not go before everything that hangs on it is done
    $migration = 'none'; $state = Join-Path $work 'state'
    foreach ($what in @('the new version is in app, but not in the record', 'an uninstall had only made its folder')) {
        New-Root
        if ($what -like 'the new*') { [IO.File]::WriteAllText("$root\app\version.json", '{"build":8,"commit":"c8"}'); New-Version "$root\app.old" 7 } else { [void][IO.Directory]::CreateDirectory("$root\data\kept\app") }
        Copy-Folder $root $state
        $cut = 0; $n = 0; [void](Invoke-Repair); $count = $n; $wrong = @()
        for ($c = 1; $c -le $count; $c++) {
            Use-Copy $state; $n = 0; $cut = $c; [void](Invoke-Repair); $first = $at
            Use-Copy $frozen; $fault = Get-Fault (Invoke-Repair) @('Ann', 'Ben')
            if ($fault) { $wrong += "after '$first': $fault" }
        }
        Test-That "$what, and the repair is cut off anywhere: the next run finishes it" ($count -gt 2 -and -not $wrong.Count) "$count cuts, $($wrong -join ' / ')"
    }
    $migration = 'works'
    New-Root; New-Version "$root\app.new" 8; [IO.File]::Delete("$root\app.new\runtime\node\node.exe"); [void](Remove-AppFolder "$root\app" "$root\data\kept\app" $root)
    $overKept = $true; $end = Invoke-Repair; $overKept = $false
    Test-That 'an uninstall was cut off while it deleted app.new: that half version is never taken for the kiosk' ($end -eq 'done' -and (Get-Build) -eq 8 -and (Test-Path "$root\app\runtime\node\node.exe") -and (Test-Own "$root\app")) $end
    New-Root; [IO.File]::Delete("$root\app\startAll.js"); $migration = 'fails half way'
    & { function Undo-Update { throw 'off' }; [void](Invoke-Update) }; $noted = [IO.File]::Exists((Get-UnfinishedFile $root))
    $end = Invoke-Repair
    Test-That '   and when that update is cut off, it is not taken for a kiosk that somebody opened' ($noted -and $end -eq 'done' -and (Read-Db) -eq '001|1:Ann,2:Ben|plain') "note: $noted, $end, $(Read-Db)"
    $migration = 'works'

    # ---- a cut on the way back, and then an older package, an uninstall or another run before the repair
    function Stop-OnTheWayBack([string]$Changes) { New-Root; $script:migration = $Changes; $script:TestFail = 'after-start'; & { function Undo-Update { throw 'off' }; [void](Invoke-Update) }; $script:TestFail = ''; $script:loads = 0 }

    Stop-OnTheWayBack 'works'; $end = Invoke-Repair; $up = $false; $asks = @()
    & { function Test-TcpOpen { return $up }; function Start-Kiosk { $script:up = $true }; function Invoke-UpdateCheck { $script:asks += "$($args[1][0]) $StartAfter"; return 0 }; [void](Invoke-Update) }
    Test-That 'the update that follows a repair starts the kiosk first and only once, so the new version is compared with it' ($end -eq 'done' -and "$asks" -eq 'before False after False') "$end, checks and whether it is started again later: $asks"

    foreach ($rest in @('nothing', 'the version that failed')) {
        Stop-OnTheWayBack 'none'; [IO.Directory]::Delete("$root\app.old", $true); [IO.File]::WriteAllText("$root\app\version.json", '{"build":7,"commit":"c7"}')
        if ($rest -ne 'nothing') { New-Version "$root\app.old" 8; [IO.File]::WriteAllText("$root\app.old\backend\.env", 'own') }
        Open-App "$root\app"; Add-Person 'Late'; $stops = 0
        & { function Stop-KioskServers { $script:stops++; return 0 }; $script:end = Invoke-Repair }; $fault = Get-Fault $end @('Ann', 'Ben', 'Late')
        Test-That "an older package put its own version in after an update without a database change, and left $($rest): its version stays" (-not $fault -and (Get-Build) -eq 7 -and ($rest -ne 'nothing' -or $stops -eq 0)) "$end, build $(Get-Build), stopped $stops times $fault"
    }

    Stop-OnTheWayBack 'none'; Open-App "$root\app"; $fault = Get-Fault (Invoke-Repair) @('Ann', 'Ben')
    Test-That 'the version that failed could not be closed (a full disk): the next run still puts the one before it back' (-not $fault -and (Get-Build) -eq 7) "build $(Get-Build) $fault"

    foreach ($changes in @('works', 'none', 'none, the same build')) {
        Stop-OnTheWayBack ($changes -split ',')[0]; [IO.Directory]::Delete("$root\app.old\backend", $true)
        if ($changes -like '*same*') { $note = Read-UnfinishedNote $root; $note.from = 8; Save-WholeJson (Get-UnfinishedFile $root) $note }
        $fault = Get-Fault (Invoke-Repair) @('Ann', 'Ben')
        Test-That "an older package deleted half of the version from before, database changes: $($changes). The whole one stays" (-not $fault -and (Get-Build) -eq 8 -and $loads -eq 0) "build $(Get-Build), $(Read-Db) $fault"
    }

    foreach ($night in @($false, $true)) {
        foreach ($late in @($true, $false)) {
            Stop-OnTheWayBack 'works'; $ready = @(Get-ChildItem "$root\data\backups\*\put-back.json").Count
            if ($late) { Open-App "$root\app"; Add-Person 'Late' }
            [void](Remove-AppFolder "$root\app" "$root\data\kept\app" $root); [IO.Directory]::Delete("$root\app.old", $true)
            $was = Read-Db; $overKept = $true; $NonInteractive = $night; $end = Invoke-Repair; $overKept = $false
            $fine = if ($late) { $end -eq 'STOP:3' -and (Read-Db) -ceq $was -and $loads -eq 0 -and (Test-Own "$root\data\kept\app") -and (Test-Path (Get-UnfinishedFile $root)) } else { -not (Get-Fault $end @('Ann', 'Ben')) }
            Test-That "the way back had begun, an older uninstall.cmd removed the kiosk, night: $night, signed off in between: $late" ($ready -eq 1 -and $fine) "$end, $(Read-Db), loaded $loads time(s), begun $ready"
            if ($late) {
                [IO.File]::Delete((Get-UnfinishedFile $root)); $overKept = $true; $end = Invoke-Repair; $overKept = $false; $fault = Get-Fault $end @('Ann', 'Ben', 'Late')
                Test-That '   and with the note deleted the kiosk is installed again with the database as it is' (-not $fault -and $loads -eq 0) "$end, $(Read-Db), loaded $loads time(s) $fault"
            }
        }
    }

    New-Root; $migration = 'works'; $TestFail = 'after-start'; $signOffInCheck = $true
    & { function Undo-Update { throw 'off' }; [void](Invoke-Update) }; $ready = @(Get-ChildItem "$root\data\backups\*\put-back.json").Count
    $end = Invoke-Repair; $fault = Get-Fault $end @('Ann', 'Ben', 'InCheck')
    Test-That 'the way back had begun with a newer sign off, and nobody came after it: the next run finishes it' ($ready -eq 1 -and -not $fault -and $loads -eq 1) "$end, $(Read-Db), loaded $loads time(s), begun $ready $fault"

    foreach ($folder in @('app.old', 'app.new')) {
        foreach ($emptied in @($true, $false)) {
            New-Root; $migration = 'none'
            Move-AppData "$root\app" "$root\data\kept\app" $root; New-Version "$root\$folder" 7; [IO.File]::WriteAllText("$root\$folder\backend\.env", 'own')
            if (-not $emptied) { [IO.Directory]::Delete("$root\app", $true) }
            $overKept = $true; $end = Invoke-Repair; $overKept = $false
            Test-That "an uninstall after a cut update was stopped, $folder is left, app is there: $($emptied). The kept photos and settings are in the kiosk again" ($end -eq 'done' -and (Test-Own "$root\app") -and -not (Test-Path "$root\data\kept") -and -not (Test-Path "$root\$folder") -and -not $StartAfter) "$end, own data in app: $(Test-Own "$root\app"), started twice: $StartAfter"
        }
    }

    New-Root; $migration = 'none'; [IO.Directory]::Move("$root\app", "$root\app.old"); New-Version "$root\app.new" 8; [IO.File]::WriteAllText("$root\app.new\backend\.env", 'own')
    Copy-Folder $root $state; $cut = 200; $n = 0; [void](Invoke-Repair); $count = $n; $wrong = @()
    for ($c = 1; $c -le $count; $c++) {
        Use-Copy $state; $n = 0; $cut = $c; [void](Invoke-Repair); $first = $at; Use-Copy $frozen
        if ((Test-Path "$root\app") -and -not (Test-Own "$root\app")) { $wrong += $first }
    }
    Test-That 'a swap that is finished by the next run: the new version is never in place without its photos' ($count -gt 3 -and -not $wrong.Count) "$count cuts, without them after: $($wrong -join ' / ')"

    New-Root; [IO.File]::WriteAllText("$root\app\version.json", '{"build":8,"commit":"c8"}'); New-Version "$root\app.old" 7
    $save = (Get-Item 'function:Save-InstallInfo').ScriptBlock
    & { function Save-InstallInfo { if (Test-Path "$root\app.old") { throw 'there is not enough space on the disk' }; & $save @args }; $script:end = Invoke-Repair }
    $fault = Get-Fault $end @('Ann', 'Ben')
    Test-That 'a full disk does not keep the leftovers that fill it, and the record follows after them' (-not $fault) "$end $fault"

    New-Root; $flags = @(); [IO.Directory]::Delete("$root\app", $true); $Resume = [pscustomobject]@{ import = $true; dbPassword = 'x' }
    & { function Write-InstallState { $script:flags += [bool]$args[3] }; try { [void](Install-Fresh ([pscustomobject]@{ Root = $root; Action = 'fresh'; Role = 'Laptop'; Port = 3000; MySqlPort = 3307; Mode = 'process' }) (Get-Package) $null ([pscustomobject]@{ Content = $root })) } catch { } }
    Test-That 'an import that is tried again never forgets that it is one' ($flags.Count -and $flags -notcontains $false) "written down as an import: $flags"
    $Resume = $null; $migration = 'works'

    New-Root; $during = 0
    & { function Invoke-UpdateCheck { $script:during = [int](Get-InstallInfo $root).build; return 0 }; [void](Invoke-Update) }
    Test-That 'install.json names the new build only once it passed its check, so after a cut in the check the nightly update comes back' ($during -eq 7 -and [int](Get-InstallInfo $root).build -eq 8) "during the check: build $during"

    New-Root; $InstallDir = $root; $RemoveData = $false; $NonInteractive = $true; $boot = ''
    & { function Enter-UpdateLock($Root) { & $real['Enter-UpdateLock'] $Root }; function Copy-UserAssets { $script:boot = Start-AtSignIn; return 0 }; $script:code = Invoke-Uninstall 6>$null }
    Exit-UpdateLock
    Test-That 'a start while an uninstall moves the data waits' ($boot -eq 'blocked' -and $code -eq 0 -and (Test-Own "$root\data\kept\app")) "exit $code, at sign in: $boot"

    New-Root; $InstallDir = $root; $RemoveData = $false; $NonInteractive = $true
    & { function Get-Leftovers { return @('a folder that a window shows') }; $script:code = Invoke-Uninstall 6>$null }
    New-Version "$root\app" 7; $second = Invoke-Uninstall 6>$null
    Test-That 'an uninstall that could not delete app is not finished: the second try deletes it, and the data stays' ($code -eq 1 -and $second -eq 0 -and -not (Test-Path "$root\app") -and (Test-Own "$root\data\kept\app")) "exit $code, then $second"

    New-Root; $InstallDir = $root; $RemoveData = $true; $ConfirmDelete = 'DELETE'; $NonInteractive = $true
    & { function Get-Leftovers { return @('a file that somebody has open') }; function Remove-Tree($Path) { if ($Path -eq $root) { [IO.File]::Delete((Get-InstallFile $root)); return $false }; return $true }; $script:code = Invoke-Uninstall 6>$null }
    Test-That 'an uninstall that could not delete everything keeps its record, and the second try finishes it' ($code -eq 1 -and (Invoke-Uninstall 6>$null) -eq 0 -and -not (Test-Path $root)) "first try: exit $code"

    New-Root; $own = "$root\app\scripts\install\package"; [void][IO.Directory]::CreateDirectory($own)
    foreach ($f in @([IO.Directory]::GetFiles($src))) { [IO.File]::Copy($f, (Join-Path $own (Split-Path $f -Leaf))) }
    [IO.File]::Copy("$src\app\uninstall.cmd", "$root\app\uninstall.cmd")
    [IO.File]::WriteAllText("$own\Uninstall-Kiosk.ps1", "[IO.File]::WriteAllLines('$root\copied.txt', [string[]]@(Get-ChildItem -LiteralPath `$PSScriptRoot -Name))")
    & cmd.exe /d /c "$root\app\uninstall.cmd" -DryRun | Out-Null
    $copied = @(Get-Content "$root\copied.txt")
    $wanted = @(foreach ($f in @('Uninstall-Kiosk.ps1', 'KioskCommon.ps1')) { [regex]::Matches([IO.File]::ReadAllText("$src\$f"), '\$PSScriptRoot ''([\w.-]+)''') | ForEach-Object { $_.Groups[1].Value } }) | Sort-Object -Unique
    Test-That 'uninstall.cmd works from a copy in the temp folder, with every file its scripts take from their own folder' ($wanted.Count -ge 3 -and @($wanted | Where-Object { $copied -notcontains $_ }).Count -eq 0) "it needs $($wanted -join ', ')"

    Remove-Item "$root\mysql\bin\mysqld.exe"; Close-App "$root\app"
    $info = Get-InstallInfo $root; $info.mysqlPort = 1; Save-InstallInfo $root $info
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$own\Start-KioskDatabase.ps1" | Out-Null
    Test-That 'start-kiosk.cmd reaches the stop sign when the program files of MySQL are missing' ($LASTEXITCODE -eq 0 -and (Start-AtSignIn) -eq 'blocked') "exit $LASTEXITCODE"
    [IO.File]::WriteAllText((Get-UnfinishedFile $root), '{"to":8,"database":true}')
    $told = @(& powershell.exe -NoProfile -ExecutionPolicy Bypass -File "$own\Export-KioskData.ps1" -InstallDir $root -NonInteractive) -join ' '
    Test-That '   and a database that can be half changed is not exported' ($LASTEXITCODE -eq 3 -and $told -like '*Nothing was exported*') "exit $LASTEXITCODE"

    New-Root; $info.mode = 'service'; Save-InstallInfo $root $info; Add-MySql "$root\mysql.old" 'old'
    & { function Invoke-Machine($What) { $script:asked = $What -join ' '; return [pscustomobject]@{ ok = $true; mysqlVersion = '8.4.12' } }; [void](Invoke-Repair) }
    Test-That 'a MySQL service that was cut off before it had its rights is finished by an administrator, without naming a version' ("$asked" -like '*Prepare*-Service' -and "$asked" -notlike '*-MySqlVersion*' -and (Get-InstallInfo $root).mysqlVersion -eq '8.4.12') "$asked"

    New-Root; [IO.File]::WriteAllText("$root\mysql\my.ini", "[mysqld]`r`nport=3308`r`n")
    [void](Invoke-Repair)
    Test-That 'MySQL got a new port and the PC went off: the record and the settings follow it' ([int](Get-InstallInfo $root).mysqlPort -eq 3308 -and [IO.File]::ReadAllText("$root\app\backend\.env").Contains('DB_PORT=3308')) "port $((Get-InstallInfo $root).mysqlPort)"

    # ---- off after every operation, and off again after every operation of the repair
    foreach ($case in @(@('works', ''), @('fails half way', ''), @('works', 'after-start'), @('none', ''), @('none', 'after-start'), @('none', '', '8.4.12'))) {
        New-Root; $migration = $case[0]; $TestFail = $case[1]; if ($case[2]) { $mysqlInPackage = $case[2] }; $cut = 0; [void](Invoke-Update); $count = $n
        $before = $states
        for ($c = 1; $c -le $count; $c++) {
            if (-not (Test-Mine "$($case -join '/') $c")) { continue }
            New-Root; $TestFail = $case[1]; if ($case[2]) { $mysqlInPackage = $case[2] }; $cut = $c
            [void](Invoke-Update)
            if (-not [IO.Directory]::Exists($frozen)) { Add-Bad "no cut at $c of $count"; continue }
            $first = $at
            # with a new MySQL only the states in which its folders are being replaced are new
            if ($case[2] -and -not (Test-Path "$frozen\mysql.new") -and -not (Test-Path "$frozen\mysql.old")) { continue }
            Use-Copy $frozen
            Test-Cut "$migration $($case[1]) $($case[2]), off after $c '$first'" @('Ann', 'Ben') 1
        }
        Write-Host "     changes: $migration, $(if ($case[1]) { $case[1] } elseif ($case[2]) { 'with a new MySQL' } else { 'no other fault' }): $count operations, $($states - $before) different states"
    }
    # ---- the uninstall that keeps the data does not come to its end: the PC goes off after every operation, or without that
    # the person says No to Windows, or a folder is held by another program. Also after an update that was cut off before it.
    # An uninstaller from before the note did not know that such an update has to be taken back first
    foreach ($service in @($false, $true)) {
        foreach ($cutAt in @('', 'half a change', 'app to app.old', 'deleted update-unfinished.json')) {
            if ($cutAt) { Stop-UpdateAfter 'works' $cutAt } else { New-Root }
            $older = Test-Path (Get-UnfinishedFile $root)
            $from = "$root-from"; Copy-Folder $root $from
            function Stop-Uninstall { if ($older) { function Get-UnfinishedUpdate { return $null } }; [void](Invoke-Remove) }
            $cut = 0; $n = 0; Stop-Uninstall; $count = $n; $cut = -1; $before = $states
            $ends = @(1..$count) + @('*\uploads', '*\app', '*\app.old', '*\mysql') + @(if ($service) { 'No to Windows' })
            foreach ($stop in $ends) {
                $name = "an uninstall, $(if ($service) { 'MySQL as a service' } else { 'MySQL as a program' })$(if ($cutAt) { ", an update was cut off after '$cutAt' before it" }), stopped by $stop"
                if (-not (Test-Mine $name)) { continue }
                Use-Copy $from; $at = 'it'; $hold = ''; $admin = 'yes'
                if ($stop -is [int]) { $n = 0; $cut = $stop } elseif ($stop -like 'No*') { $admin = 'no' } else { $hold = $stop }
                Stop-Uninstall
                $hold = ''; $admin = 'yes'
                if ($stop -is [int]) { Use-Copy $frozen } 
                Test-Cut "$name ($at)" @('Ann', 'Ben') 1
            }
            Write-Host "     $($name -replace ', stopped.*'): $($ends.Count) ways to stop, $($states - $before) different states"
        }
    }
    $service = $false
    # ---- the uninstall that removes everything is cut off: the second try finds what is left
    New-Root; $InstallDir = $root; $RemoveData = $true; $ConfirmDelete = 'DELETE'; $NonInteractive = $true
    $cut = 0; [void](Invoke-Uninstall 6>$null); $count = $n; $wrong = @()
    for ($c = 1; $c -lt $count; $c++) {
        if (-not (Test-Mine "uninstall of everything $c")) { continue }
        New-Root; $InstallDir = $root; $NonInteractive = $true; $cut = $c
        try { [void](Invoke-Uninstall 6>$null) } catch { }
        $first = $at; Use-Copy $frozen; $code = Invoke-Uninstall 6>$null
        $people = @([IO.Directory]::GetFiles($work, '*', 'AllDirectories') | Where-Object { $_.StartsWith("$root\") -and $_ -match '\\(db\.txt|photo\.jpg|\.env|database\.sql|settings\.json)$' })
        if ($people.Count) { $wrong += "after '$first': exit $code, still there: $($people -join ', ')" }
        [void][IO.Directory]::CreateDirectory($root)
    }
    Test-That 'an uninstall that removes everything is cut off anywhere: the second try leaves nothing of a visitor' ($count -gt 5 -and $wrong.Count -eq 0) "$count cuts, $($wrong -join ' / ')"
    # ---- a new install over the data that an uninstall kept, also when that uninstaller was an older one that did not know
    # the note of a stopped update: the database it kept is half changed then
    foreach ($note in @($false, $true)) {
        $kept = Join-Path $work "kept-$note"
        New-Root; $migration = 'works'
        if ($note) { $script:migration = 'fails half way'; $cut = 0; [void](Invoke-Update); $steps = $n; for ($c = 1; $c -le $steps -and $at -ne 'half a change'; $c++) { New-Root; $cut = $c; [void](Invoke-Update) }; Use-Copy $frozen; $migration = 'works' }
        & { function Get-UnfinishedUpdate { return $null }; $InstallDir = $root; $RemoveData = $false; $NonInteractive = $true; [void](Invoke-Uninstall 6>$null) }
        Copy-Folder $root $kept
        Test-That "an uninstall kept the data$(if ($note) { ', and a database that is half changed' })" ((Test-Own "$root\data\kept\app") -and -not (Test-Path "$root\app") -and (Test-Path (Get-UnfinishedFile $root)) -eq $note -and (Read-Db).EndsWith('half') -eq $note) (Read-Db)
        $overKept = $true; $cut = 0; $n = 0; $loads = 0; $end = Invoke-Repair; $count = $n; $before = $states
        $fault = Get-Fault $end @('Ann', 'Ben')
        Test-That '   a new install uses it again, with everybody in it' (-not $fault -and (Get-Build) -eq 8 -and $loads -eq [int]$note) "$end, $(Read-Db), backup loaded $loads time(s) $fault"
        if (-not $note) {
            Use-Copy $kept
            & { function Save-InstallInfo($Root, $Info) { if (Test-Path "$root\app") { throw 'there is not enough space on the disk' } }; $script:end = Invoke-Repair }
            Test-That '   the record cannot be saved at the very end: the photos and the key are back in data\kept' ($end -eq 'STOP:1' -and (Test-Own "$root\data\kept\app")) $end
            Use-Copy $kept; Write-Db '001,002,003|1:Ann,2:Ben|newer'; $end = Invoke-Repair
            Test-That '   data from a newer kiosk than the package: nothing is installed, and the data stays' ($end -eq 'STOP:3' -and (Test-Has 'changes this package does not know (003)') -and (Test-Own "$root\data\kept\app") -and (Read-Db) -like '*newer' -and -not (Test-Path "$root\app")) $end
            Use-Copy $kept; Write-InstallState $root 'x' $false $true; $temp = $env:TEMP; $env:TEMP = $root; [void][IO.Directory]::CreateDirectory("$root\rpk-import-1"); $end = Invoke-Repair; $env:TEMP = $temp
            Test-That '   an install that was loading the data file of an old PC is not finished without that file' ($end -eq 'STOP:3' -and (Test-Has '-ImportData') -and -not (Test-Path "$root\app") -and -not (Test-Path "$root\rpk-import-1")) $end
            # with the data file again it is finished, with the same database login. The data of a newer kiosk is refused here too
            $oldPc = Join-Path $work 'old-pc'
            foreach ($d in @('uploads', 'backend-data')) { [void][IO.Directory]::CreateDirectory("$oldPc\$d") }
            [IO.File]::WriteAllText("$oldPc\uploads\photo.jpg", 'own'); [IO.File]::WriteAllText("$oldPc\env.txt", 'OLD_PC=yes')
            foreach ($db in @('001|1:Old|plain', '001,002,003|1:Old|newer')) {
                [IO.File]::WriteAllText("$oldPc\database.sql", $db)
                Use-Copy $kept; [IO.Directory]::Delete("$root\data\kept", $true); Write-InstallState $root 'same' $false $true
                $env:TEMP = $root; $fromOldPc = [pscustomobject]@{ Content = $oldPc }; $end = Invoke-Repair; $fromOldPc = $null; $env:TEMP = $temp
                if ($db -like '*newer') { Test-That '   the data file of a newer kiosk than the package is refused' ($end -eq 'STOP:3' -and (Test-Has 'changes this package does not know (003)') -and -not (Test-Path "$root\app")) $end; continue }
                $settings = [IO.File]::ReadAllText("$root\app\backend\.env")
                Test-That '   and with that file it is finished: the same login, the old settings, photos and visitors' ($end -eq 'done' -and $settings.Contains('=same') -and $settings.Contains('OLD_PC=yes') -and (Test-Path "$root\app\uploads\photo.jpg") -and (Read-Db) -eq '001,002|1:Old|changed') "$end, $(Read-Db)"
            }
            $end = 'done'
        }
        for ($c = 1; $c -le $count; $c++) {
            if (-not (Test-Mine "install over kept data $note $c")) { continue }
            Use-Copy $kept; $n = 0; $cut = $c
            [void](Invoke-Repair)
            $first = $at
            Use-Copy $frozen
            Test-Cut "new install over kept data, note $note, off after $c '$first'" @('Ann', 'Ben') 1
        }
        Write-Host "     new install over kept data$(if ($note) { ' with a note' }): $count operations, $($states - $before) different states"
    }
    Test-That "the PC goes off after every operation$(if ($Twice) { ', and again after every operation of the repair' }): every next run leaves one whole kiosk with everybody in it" ($bad -eq 0 -and $states -gt 60) "part ${Part}: $($mine.Count) of $($cuts.Count) cuts, $states states, $bad bad, $lost visitors lost, $refused refused for ever, the kiosk started after $started cuts, $uninstalls uninstalls tried, $([int]$sw.Elapsed.TotalSeconds) s, PowerShell $($PSVersionTable.PSVersion)"
} catch {
    Write-Host "FAIL the test itself stopped: $($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)"
    $fails++
} finally {
    [IO.Directory]::Delete($work, $true)
}
if ($fails -eq 0 -and $env:GITHUB_OUTPUT) {
    $all = $cuts.ToArray(); [Array]::Sort($all, [StringComparer]::Ordinal)
    $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($all -join "`n"))).Replace('-', '').ToLower()
    $record = @{ system = 'win32'; part = $partNo; of = $partCount; found = $all.Count; all = $hash; files = $mine; tests = $states; passed = $states; skipped = 0 } | ConvertTo-Json -Compress
    [IO.File]::AppendAllText($env:GITHUB_OUTPUT, "part$partNo=$record`n")
}
Write-Host "$fails failure(s)"
exit $fails
# <Jun Kai end>
