# Owner: Role 3, Jun Kai.
# Tests the command line installer's checks without installing anything: a small fake package in the temp folder,
# then -Check, -DryRun and the refusals (damaged or incomplete package, -Update with nothing installed, a folder
# that holds other files). Nothing outside the temp folder is touched. Run: powershell -File tests\install\installer-checks.test.ps1
# Ports 3120 and 3121 are used for the checks; when port 3003 is busy on this PC the checks report it (exit 3).
# <Jun Kai start>
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
$src = Join-Path $repo 'scripts\install\package'
$work = Join-Path $env:TEMP ('rpk-checks-' + [guid]::NewGuid().ToString('N'))
$pkg = Join-Path $work 'rp-xperience-kiosk'
$fails = 0
function Test-That([string]$Name, [bool]$Ok, [string]$Detail) {
    if ($Ok) { Write-Host "ok   $Name" } else { Write-Host "FAIL $Name  -> $Detail"; $script:fails++ }
}
function Invoke-Installer([string[]]$InstallerArgs) {
    $out = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $pkg 'installer\Install-Kiosk.ps1') @InstallerArgs 2>&1 | Out-String
    return [pscustomobject]@{ Code = $LASTEXITCODE; Text = $out }
}
function Write-Checksums {
    $lines = @()
    # the long form of the folder: on a runner TEMP is a short name (RUNNER~1) but file listings give the long one
    $base = (Get-Item -LiteralPath $pkg).FullName
    foreach ($f in @(Get-ChildItem -LiteralPath $base -Recurse -File | Where-Object { $_.Name -ne 'checksums.sha256' })) {
        $rel = $f.FullName.Substring($base.Length + 1).Replace('\', '/')
        $sha = [Security.Cryptography.SHA256]::Create()
        $s = [IO.File]::OpenRead($f.FullName)
        try { $hash = (($sha.ComputeHash($s) | ForEach-Object { $_.ToString('x2') }) -join '') } finally { $s.Dispose(); $sha.Dispose() }
        $lines += "$hash  $rel"
    }
    [IO.File]::WriteAllText((Join-Path $pkg 'checksums.sha256'), ($lines -join "`r`n") + "`r`n")
}

try {
    # every command the package scripts call is a function of theirs or a real cmdlet (a missing helper only shows up
    # when its line runs, often in a failure path)
    $scripts = @(Get-ChildItem $src -Filter '*.ps1') + @(Get-ChildItem (Join-Path $src 'app') -Filter '*.ps1') + @(Get-Item (Join-Path $repo 'scripts\install\get-kiosk.ps1'))
    $defined = @{}
    $calls = @()
    foreach ($s in $scripts) {
        $parseErrors = $null
        $ast = [Management.Automation.Language.Parser]::ParseFile($s.FullName, [ref]$null, [ref]$parseErrors)
        Test-That "$($s.Name) parses" ($parseErrors.Count -eq 0) ($parseErrors -join ', ')
        foreach ($f in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) { $defined[$f.Name] = $true }
        foreach ($c in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.CommandAst] }, $true)) {
            $name = $c.GetCommandName()
            if ($name -and $name -match '^[A-Za-z]+-[A-Za-z0-9]+$') { $calls += [pscustomobject]@{ Name = $name; File = $s.Name; Line = $c.Extent.StartLineNumber } }
        }
    }
    $unknown = @($calls | Where-Object { -not $defined.ContainsKey($_.Name) -and -not (Get-Command $_.Name -CommandType Cmdlet, Function -ErrorAction SilentlyContinue) } | ForEach-Object { "$($_.Name) ($($_.File):$($_.Line))" } | Sort-Object -Unique)
    Test-That 'every command the install scripts call exists' ($unknown.Count -eq 0) ($unknown -join ', ')

    New-Item -ItemType Directory -Path (Join-Path $pkg 'installer'), (Join-Path $pkg 'payload'), (Join-Path $work 'content') -Force | Out-Null
    Copy-Item (Join-Path $src '*.ps1') (Join-Path $pkg 'installer')
    Copy-Item (Join-Path $src 'root\*') $pkg
    Set-Content -LiteralPath (Join-Path $work 'content\a.txt') -Value 'fake'
    $tar = Join-Path $env:SystemRoot 'System32\tar.exe'
    & $tar -a -cf (Join-Path $pkg 'payload\app.zip') -C (Join-Path $work 'content') .
    & $tar -a -cf (Join-Path $pkg 'payload\mysql.zip') -C (Join-Path $work 'content') .
    $migrations = @(Get-ChildItem (Join-Path $repo 'database\migrations') -Filter '*.sql' | ForEach-Object { $_.Name })
    $version = [pscustomobject]@{ name = 'rp-xperience-kiosk'; build = 5; commit = ('0' * 40); date = '2026-11-26'; node = '22.23.5'; mysql = '8.4.11'; aiModel = $false; migrations = $migrations; longestPath = 150; unpackedMB = 50 }
    [IO.File]::WriteAllText((Join-Path $pkg 'version.json'), ($version | ConvertTo-Json -Depth 4))
    Write-Checksums
    $root = Join-Path $work 'KioskRoot'
    $common = @('-InstallDir', $root, '-Role', 'Laptop', '-NoService', '-NonInteractive', '-Port', '3120', '-MySqlPort', '3121')

    $r = Invoke-Installer (@('-Check') + $common)
    $busy = $r.Text -match 'port 3003 .* is already used'
    Test-That 'the check reads the package and its checksums' ($r.Text -match 'checksums correct') $r.Text
    Test-That 'the check passes, or names the busy port 3003' (($r.Code -eq 0 -and $r.Text -match 'every check passed') -or ($busy -and $r.Code -eq 3)) $r.Text
    Test-That 'the check made no folder' (-not (Test-Path $root)) 'folder made'

    if (-not $busy) {
        $r = Invoke-Installer (@('-DryRun') + $common)
        Test-That 'the dry run lists the steps and changes nothing' ($r.Code -eq 0 -and $r.Text -match 'would make' -and $r.Text -match 'Dry run finished' -and -not (Test-Path $root)) $r.Text
        Test-That 'the dry run says a laptop gets the Bluetooth asset scanner off' ($r.Text -match 'Bluetooth asset scanner is off') $r.Text
        Test-That 'the dry run says it waits for the admin page and the kiosk screen server' ($r.Text -match 'the admin page and the kiosk screen server answer') $r.Text
        $r = Invoke-Installer (@('-DryRun', '-Bluetooth', 'on') + $common)
        Test-That 'the dry run with -Bluetooth on says the scanner is on' ($r.Code -eq 0 -and $r.Text -match 'Bluetooth asset scanner is on') $r.Text
    }

    # the rules for the two Bluetooth scanner keys of backend\.env (Get-BluetoothPlan), on made up .env values.
    # In a block of its own: KioskCommon sets ErrorActionPreference, which must not change for the rest of this test
    & {
        . (Join-Path $src 'KioskCommon.ps1')
        $packed = 'C:\RPXK\app\runtime\python\python.exe'
        $plan = Get-BluetoothPlan @{ BLUETOOTH_SCANNER = 'off'; BLUETOOTH_PYTHON = '' } $packed 'WallPC' '' ''
        Test-That 'a new Wall PC: the scanner is on, with the packed Python' ($plan.Scanner -eq 'on' -and $plan.Python -eq $packed -and ($plan.Lines -join '|') -eq "BLUETOOTH_PYTHON=$packed|BLUETOOTH_SCANNER=on") ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{ BLUETOOTH_SCANNER = 'off'; BLUETOOTH_PYTHON = '' } $packed 'Laptop' '' ''
        Test-That 'a new laptop: the scanner stays off, the packed Python is filled in' ($plan.Scanner -eq 'off' -and ($plan.Lines -join '|') -eq "BLUETOOTH_PYTHON=$packed") ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{} $packed 'WallPC' 'WallPC' ''
        Test-That 'a Wall PC installed before the scanner existed (no keys): on at its next update' ($plan.Scanner -eq 'on' -and $plan.Lines.Count -eq 2) ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{ BLUETOOTH_SCANNER = 'off'; BLUETOOTH_PYTHON = $packed } $packed 'WallPC' 'WallPC' ''
        Test-That 'a later update keeps a scanner the admin turned off' ($plan.Scanner -eq 'off' -and $plan.Lines.Count -eq 0) ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{ BLUETOOTH_SCANNER = 'on'; BLUETOOTH_PYTHON = $packed.ToUpper().Replace('\', '/') } $packed 'Laptop' 'Laptop' ''
        Test-That 'a later update keeps a scanner the admin turned on (the same Python, written another way)' ($plan.Scanner -eq 'on' -and ($plan.Lines -join '|') -eq "BLUETOOTH_PYTHON=$packed") ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{ BLUETOOTH_SCANNER = 'off'; BLUETOOTH_PYTHON = 'D:\venv\Scripts\python.exe' } $packed 'WallPC' '' ''
        Test-That 'another Python named by the admin: both keys are left alone' ($plan.Scanner -eq 'off' -and $plan.Python -eq 'D:\venv\Scripts\python.exe' -and $plan.Lines.Count -eq 0) ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{ BLUETOOTH_SCANNER = 'off'; BLUETOOTH_PYTHON = 'D:\venv\Scripts\python.exe' } $packed 'Laptop' 'Laptop' 'on'
        Test-That '-Bluetooth on with another Python: only the scanner changes' ($plan.Scanner -eq 'on' -and $plan.Python -eq 'D:\venv\Scripts\python.exe' -and ($plan.Lines -join '|') -eq 'BLUETOOTH_SCANNER=on') ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{ BLUETOOTH_SCANNER = 'off'; BLUETOOTH_PYTHON = $packed } $packed 'WallPC' 'Laptop' ''
        Test-That 'a laptop that becomes a Wall PC: the scanner goes on' ($plan.Scanner -eq 'on' -and ($plan.Lines -join '|') -eq 'BLUETOOTH_SCANNER=on') ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{ BLUETOOTH_SCANNER = 'on'; BLUETOOTH_PYTHON = $packed } $packed 'Laptop' 'WallPC' ''
        Test-That 'a Wall PC that becomes a laptop: the scanner goes off' ($plan.Scanner -eq 'off' -and ($plan.Lines -join '|') -eq 'BLUETOOTH_SCANNER=off') ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{} $packed 'WallPC' '' 'off'
        Test-That '-Bluetooth off on a new Wall PC: the scanner stays off' ($plan.Scanner -eq 'off' -and ($plan.Lines -join '|') -eq "BLUETOOTH_PYTHON=$packed") ($plan.Lines -join '|')
        $plan = Get-BluetoothPlan @{ BLUETOOTH_SCANNER = 'ON'; BLUETOOTH_PYTHON = $packed } $packed 'WallPC' 'WallPC' ''
        Test-That 'only the exact value "on" counts as on, as in the server' ($plan.Scanner -eq 'off') $plan.Scanner
    }

    # a stop ends startAll.js before its servers, because startAll.js starts the admin server again when that ends by
    # itself. Made up processes: Get-CimInstance, Stop-Process and Start-Sleep are stand-ins inside these blocks only
    & {
        . (Join-Path $src 'KioskCommon.ps1')
        $node = 'C:\RPXK\app\runtime\node\node.exe'
        $fake = @(
            [pscustomobject]@{ ProcessId = 11; ParentProcessId = 10; ExecutablePath = $node; CommandLine = "$node backend/server.js" },
            [pscustomobject]@{ ProcessId = 12; ParentProcessId = 10; ExecutablePath = $node; CommandLine = "$node backend/kioskServer.js" },
            [pscustomobject]@{ ProcessId = 10; ParentProcessId = 9; ExecutablePath = $node; CommandLine = "$node startAll.js" },
            [pscustomobject]@{ ProcessId = 20; ParentProcessId = 1; ExecutablePath = 'C:\Program Files\nodejs\node.exe'; CommandLine = 'node other.js' }
        )
        $window = [pscustomobject]@{ ProcessId = 9; ParentProcessId = 1; ExecutablePath = 'C:\Windows\System32\cmd.exe'; CommandLine = 'cmd /k node startAll.js' }
        $stopped = [Collections.Generic.List[int]]::new()
        function Get-CimInstance($ClassName, $Filter, $ErrorAction) { if ($Filter -match 'node\.exe') { $fake } elseif ($Filter -match 'cmd\.exe') { $window } }
        function Stop-Process($Id, [switch]$Force, $ErrorAction) { $stopped.Add($Id) }
        function Start-Sleep($Seconds, $Milliseconds) { }
        $count = Stop-KioskServers 'C:\RPXK\app'
        Test-That 'a stop ends startAll.js first, then its two servers and their window, and no other node.exe' (($stopped -join ',') -eq '10,11,12,9' -and $count -eq 3) "stopped $($stopped -join ','), count $count"
    }
    & {
        . (Join-Path $repo 'scripts\install\common.ps1')
        $Root = 'C:\RPXK\app'
        $fake = @(
            [pscustomobject]@{ ProcessId = 11; ParentProcessId = 10; CommandLine = 'node C:\RPXK\app\backend\server.js' },
            [pscustomobject]@{ ProcessId = 12; ParentProcessId = 10; CommandLine = 'node C:\RPXK\app\backend\kioskServer.js' },
            [pscustomobject]@{ ProcessId = 10; ParentProcessId = 9; CommandLine = 'node startAll.js' },
            [pscustomobject]@{ ProcessId = 20; ParentProcessId = 1; CommandLine = 'node startAll.js' }
        )
        function Get-CimInstance($ClassName, $Filter, $ErrorAction) { $fake }
        $ids = (@(Get-KioskProcesses) | ForEach-Object { $_.ProcessId }) -join ','
        Test-That 'the developer install lists startAll.js before its servers, and no startAll.js of another folder' ($ids -eq '10,11,12') $ids
    }
    # an update is put back only when the work file of the update check says regression for this same update
    & {
        . (Join-Path $src 'KioskCommon.ps1')
        $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $src 'Install-Kiosk.ps1'), [ref]$null, [ref]$null)
        . ([scriptblock]::Create($ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Test-CheckRegression' }, $true).Extent.Text))
        $file = Join-Path $work 'update-check.json'
        [IO.File]::WriteAllText($file, '{"from":"7","to":"8","decision":{"result":"regression"}}')
        $same = Test-CheckRegression $file 7 8
        $other = Test-CheckRegression $file 7 9
        [IO.File]::WriteAllText($file, '{"from":"7","to":"8","decision":{"result":"kept-failing"}}')
        $kept = Test-CheckRegression $file 7 8
        [IO.File]::WriteAllText($file, 'not json')
        $bad = Test-CheckRegression $file 7 8
        $missing = Test-CheckRegression (Join-Path $work 'none.json') 7 8
        Test-That 'only a regression of this same update puts the previous version back' ($same -and -not $other -and -not $kept -and -not $bad -and -not $missing) "same $same, other $other, kept $kept, bad $bad, missing $missing"
    }
    # which backup folders an update deletes. Days: how old the made up backups are, 0 is the one of this update
    & {
        $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $src 'Install-Kiosk.ps1'), [ref]$null, [ref]$null)
        . ([scriptblock]::Create($ast.Find({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Get-OldBackups' }, $true).Extent.Text))
        $cases = @(
            @{ Name = 'the ones older than 90 days'; Days = 0, 1, 89.9, 90.1, 400; Gone = 90.1, 400 },
            @{ Name = 'the ones after the five newest'; Days = 0, 1, 2, 3, 4, 5, 6; Gone = 5, 6 },
            @{ Name = 'every older one after a long time without an update'; Days = 0, 100, 200; Gone = 100, 200 },
            @{ Name = 'never the one of this update, also when the clock was ahead before'; Days = 0, -10, -20, -30, -40, -50; Gone = @(-10) }
        )
        foreach ($case in $cases) {
            $folder = Join-Path $work ([guid]::NewGuid().ToString('N'))
            $names = @{}
            foreach ($d in $case.Days) { $names["$d"] = (Get-Date).AddDays(-$d).ToString('yyyyMMdd-HHmmss') + '-build1' }
            # names the installer does not give are left alone
            foreach ($n in @($names.Values) + @('copy for the visit', '20200101-120000-mine', '20200101-120000-build1 - Copy', '20260230-120000-build1', '20200101-build1')) { New-Item -ItemType Directory -Path (Join-Path $folder $n) -Force | Out-Null }
            $gone = @(Get-OldBackups $folder $names['0'] | ForEach-Object { Split-Path $_ -Leaf } | Sort-Object) -join ', '
            $expected = @($case.Gone | ForEach-Object { $names["$_"] } | Sort-Object) -join ', '
            Test-That "backups an update deletes: $($case.Name)" ($gone -eq $expected) "deletes $gone, expected $expected"
        }
    }
    # the backup step of an update itself, on made up folders and without MySQL: the older backup only goes after everything
    # is in the new one
    & {
        . (Join-Path $src 'KioskCommon.ps1')
        function Backup-KioskDatabase($Root, $App, $OutFile) { if ($held -eq 'the database') { throw 'no copy' }; Set-Content -LiteralPath $OutFile -Value 'made up' }
        function Get-AppliedMigrations { }
        $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $src 'Install-Kiosk.ps1'), [ref]$null, [ref]$null)
        $functions = @{}
        foreach ($f in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] }, $true)) { $functions[$f.Name] = $f }
        . ([scriptblock]::Create($functions['Get-OldBackups'].Extent.Text))
        $try = $functions['Install-Update'].Find({ param($n) $n -is [Management.Automation.Language.TryStatementAst] }, $true)
        $lines = @($try.Body.Statements | ForEach-Object { $_.Extent.Text })
        $from = 0..($lines.Count - 1) | Where-Object { $lines[$_].StartsWith('$stamp = ') }
        $to = 0..($lines.Count - 1) | Where-Object { $lines[$_].StartsWith('if ((Compare-MySqlVersion') }
        $step = [scriptblock]::Create($lines[$from..($to - 1)] -join "`r`n")
        $undo = [scriptblock]::Create((@($try.CatchClauses[0].Body.Statements | ForEach-Object { $_.Extent.Text } | Where-Object { $_.StartsWith('if ($backup ') }) -join "`r`n"))
        $Info = [pscustomobject]@{ build = 7 }
        foreach ($held in @('', 'the database', 'backend\.env', 'backend\data\settings.json')) {
            $root = Join-Path $work ([guid]::NewGuid().ToString('N'))
            $app = Join-Path $root 'app'
            $older = Join-Path $root 'data\backups\20200101-000000-build1'
            foreach ($p in @($older, (Join-Path $app 'backend\data'))) { New-Item -ItemType Directory -Path $p -Force | Out-Null }
            foreach ($p in @('backend\.env', 'backend\data\settings.json')) { Set-Content -LiteralPath (Join-Path $app $p) -Value 'made up' }
            $lock = $null
            if ($held -eq 'backend\.env') { [IO.File]::Delete((Join-Path $app $held)) }
            if ($held -like 'backend\data*') { $lock = [IO.File]::Open((Join-Path $app $held), 'Open', 'ReadWrite', 'None') }
            $stopped = $false
            $backup = $null
            $backupWhole = $false
            try { . $step } catch { $stopped = $true } finally { if ($lock) { $lock.Dispose() } }
            $stays = Test-Path -LiteralPath $older
            $whole = (Test-Path -LiteralPath (Join-Path $backup 'database.sql')) -and (Test-Path -LiteralPath (Join-Path $backup 'env.txt')) -and (Test-Path -LiteralPath (Join-Path $backup 'backend-data\settings.json'))
            . $undo # also after a whole backup: a later step of the update can fail
            $left = @(Get-ChildItem -LiteralPath (Join-Path $root 'data\backups') -Directory | ForEach-Object { $_.Name }) -join ', '
            if ($held) {
                Test-That "an update stops when $held cannot be copied into the backup, and the older backup stays" ($stopped -and $stays -and -not $whole) "stopped $stopped, the older one stays $stays, whole $whole"
                Test-That "half a backup is deleted again ($held was missing in it)" ($left -eq (Split-Path $older -Leaf)) "left: $left"
            }
            else {
                Test-That 'an update deletes a backup of years ago once the new one is whole' (-not $stopped -and -not $stays -and $whole) "stopped $stopped, the older one stays $stays, whole $whole"
                Test-That 'a whole backup stays when a later step of the update fails' ($left -eq (Split-Path $backup -Leaf)) "left: $left"
            }
        }
        # half a backup that cannot be deleted is told, or somebody could count on it
        $notes = New-Object Collections.ArrayList
        function Remove-Tree { $false }
        function Write-Note([string]$Text) { [void]$notes.Add($Text) }
        $backupWhole = $false
        . $undo
        Test-That 'half a backup that cannot be deleted is told with its folder' ($notes.Count -eq 1 -and "$($notes[0])".EndsWith($backup)) "told: $($notes -join ' | ')"
    }

    $r = Invoke-Installer (@('-Update') + $common)
    Test-That '-Update with nothing installed is refused (exit 3)' ($r.Code -eq 3 -and $r.Text -match 'nothing is installed') $r.Text

    $r = Invoke-Installer (@('-OnlyNewer', '-DryRun') + $common)
    Test-That 'automatic updates cannot create a fresh install' ($r.Code -eq 3 -and -not (Test-Path $root)) $r.Text

    New-Item -ItemType Directory -Path (Join-Path $root 'app'), (Join-Path $root 'data') -Force | Out-Null
    foreach ($installedBuild in @(5, 6)) {
        @{ build = $installedBuild } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'data\install.json')
        $r = Invoke-Installer (@('-OnlyNewer', '-DryRun') + $common)
        Test-That "build $installedBuild skips a same or older package" ($r.Code -eq 0 -and $r.Text -match 'already current or newer') $r.Text
    }
    Remove-Item -LiteralPath $root -Recurse -Force

    # the nightly update does not try again a build that was put back after its database changes had started (the
    # history update-check.js keeps), and still tries one that failed before them
    $history = Join-Path $root 'app\backend\data'
    New-Item -ItemType Directory -Path $history, (Join-Path $root 'data') -Force | Out-Null
    @{ build = 4 } | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'data\install.json')
    foreach ($tried in @($true, $false)) {
        $entries = @(
            [pscustomobject]@{ at = '2026-12-01T01:00:00.000Z'; outcome = 'kept'; from = '3'; to = '4'; tried = $true },
            [pscustomobject]@{ at = '2026-12-08T03:00:00.000Z'; outcome = 'put-back'; from = '4'; to = '5'; tried = $tried }
        )
        [IO.File]::WriteAllText((Join-Path $history 'update-checks.json'), ([pscustomobject]@{ entries = $entries } | ConvertTo-Json -Depth 4))
        $r = Invoke-Installer (@('-OnlyNewer', '-DryRun') + $common)
        if ($tried) { Test-That 'the nightly update skips a build that was put back (exit 0)' ($r.Code -eq 0 -and $r.Text -match 'does not try it again') $r.Text }
        else { Test-That 'a build put back before its database changes is tried again' ($r.Text -match 'it is updated to build 5' -and $r.Text -notmatch 'does not try it again') $r.Text }
    }
    Remove-Item -LiteralPath $root -Recurse -Force

    New-Item -ItemType Directory -Path $root -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $root 'someone-else.txt') -Value 'x'
    $r = Invoke-Installer (@('-Check') + $common)
    Test-That 'a folder that holds other files is refused' ($r.Code -eq 3 -and $r.Text -match 'holds other files') $r.Text
    Remove-Item $root -Recurse -Force

    $r = Invoke-Installer (@('-Check', '-InstallDir', 'C:\', '-Role', 'Laptop', '-NoService', '-NonInteractive', '-Port', '3120', '-MySqlPort', '3121'))
    Test-That 'the root of a drive is refused' ($r.Code -eq 3 -and $r.Text -match 'root of a drive') $r.Text

    $r = Invoke-Installer (@('-Check', '-InstallDir', ('C:\' + ('x' * 120)), '-Role', 'Laptop', '-NoService', '-NonInteractive', '-Port', '3120', '-MySqlPort', '3121'))
    Test-That 'a folder name too long for the deepest file is refused' ($r.Code -eq 3 -and $r.Text -match 'too long') $r.Text

    Add-Content -LiteralPath (Join-Path $pkg 'payload\app.zip') -Value 'changed'
    $r = Invoke-Installer (@('-Check') + $common)
    Test-That 'a damaged package is refused before anything changes' ($r.Code -eq 3 -and $r.Text -match 'damaged') $r.Text

    Remove-Item (Join-Path $pkg 'payload\mysql.zip')
    $r = Invoke-Installer (@('-Check') + $common)
    Test-That 'an incomplete package is refused' ($r.Code -eq 3 -and $r.Text -match 'incomplete') $r.Text

    # the log of every run, without the admin password even when one is given
    $env:KIOSK_ADMIN_PASSWORD = 'NotInAnyLog-12345'
    $r = Invoke-Installer (@('-DryRun') + $common)
    Remove-Item Env:\KIOSK_ADMIN_PASSWORD
    $logs = Join-Path $env:TEMP 'rp-xperience-kiosk'
    $leak = @(Get-ChildItem $logs -Filter 'install-*.log' | Where-Object { (Get-Content $_.FullName -Raw) -match 'NotInAnyLog' })
    Test-That 'no log file holds the admin password' ($leak.Count -eq 0) ($leak | ForEach-Object { $_.Name })
} finally {
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host "$fails failure(s)"
exit $fails
# <Jun Kai end>
