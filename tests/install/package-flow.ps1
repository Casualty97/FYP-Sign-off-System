# Owner: Role 3, Jun Kai.
# The whole life of an install, run by CI on Windows runners (it adds a service, a firewall rule and shortcuts, so
# never on a PC in use). It has three parts, and CI gives each one its own runner (parts.ps1 says how that works):
#   1  a one command install from a download, the service stopped and started, a repair, an update, a full uninstall, and
#      a failed fresh install that must leave nothing
#   2  three failed updates that must put everything back (the third fails the check of the visitor path), a nightly
#      update that does not try that build again, a refused older package, an update from another source, an uninstall
#   3  exports while a visitor signs off and while an archive runs, an uninstall that keeps the data, a reinstall that is
#      cut off and then finds it again, an uninstall that deletes everything, and a laptop install that loads the exported data
# Parts 2 and 3 first install a kiosk with a visitor and update it once. After every uninstall it checks that nothing of
# the kiosk is left.
#   powershell -File tests\install\package-flow.ps1 -Dist C:\rpkb\dist [-Part 2/3]      without -Part: all three, one after another
# Needs KIOSK_ADMIN_PASSWORD in the environment (a test value).
# <Jun Kai start>
param(
    [Parameter(Mandatory = $true)][string]$Dist,
    [string]$Root = 'C:\RPXK',
    [ValidatePattern('^[1-9]/[1-9]$')][string]$Part = '1/1'
)
# 'Continue' (set by KioskCommon): under 5.1 'Stop' would end the test at the first stderr line of a child program;
# every step checks its own result instead
. (Join-Path $PSScriptRoot '..\..\scripts\install\package\KioskCommon.ps1')
. (Join-Path $PSScriptRoot 'parts.ps1')
$zipName = 'rp-xperience-kiosk-windows-x64.zip'
$work = Join-Path $env:TEMP ('rpk-flow-' + [guid]::NewGuid().ToString('N'))
$fails = 0
$checks = 0
$env:KIOSK_DATA_PASSPHRASE = 'ci-only-export-passphrase'
if (-not $env:KIOSK_ADMIN_PASSWORD) { throw 'set KIOSK_ADMIN_PASSWORD' }

function Test-That([string]$Name, [bool]$Ok, $Detail) {
    if ($Ok) { Write-Host "ok   $Name" -ForegroundColor Green; $script:checks++ }
    else { Write-Host "FAIL $Name  -> $Detail" -ForegroundColor Red; $script:fails++ }
}
function Write-Part([string]$Text) { Write-Host ''; Write-Host "==== $Text" -ForegroundColor Cyan }
function Invoke-Ps([string]$Script, [string[]]$ScriptArgs) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File $Script @ScriptArgs 2>&1 | ForEach-Object { Write-Host "     | $_" }
    return $LASTEXITCODE
}
function Get-Node([string]$R) { return (Join-Path $R 'app\runtime\node\node.exe') }
function Get-Login([string]$R, [int]$Port, [string]$User, [string]$EnvName) {
    return ("$(& (Get-Node $R) (Join-Path $PSScriptRoot 'kiosk-check.js') login $Port $User $EnvName)").Trim()
}
function Test-Marker([string]$R) {
    & (Get-Node $R) (Join-Path $PSScriptRoot 'kiosk-check.js') marker has (Join-Path $R 'app') | Out-Null
    return ($LASTEXITCODE -eq 0)
}
# One line for each table (rows and a hash of their contents), its structure and the photos. The lines are printed, so a
# pass shows what was compared; $null when it could not be read or when a table that must hold rows is empty
function Get-Contents([string]$R) {
    $lines = @(& (Get-Node $R) (Join-Path $PSScriptRoot 'kiosk-check.js') contents (Join-Path $R 'app'))
    $good = $LASTEXITCODE -eq 0
    $lines | ForEach-Object { Write-Host "     = $_" }
    if (-not $good) { return $null }
    return ($lines -join "`n")
}
function Test-Check([string]$R, [string]$What, [string]$Action, [string]$Folder = 'none') {
    & (Get-Node $R) (Join-Path $PSScriptRoot 'kiosk-check.js') $What $Action (Join-Path $R 'app') $Folder | Out-Null
    return ($LASTEXITCODE -eq 0)
}
function Get-Info([string]$R) { return (Get-InstallInfo $R) }
# The window "Restart application" on the admin page leaves: restart-app.bat runs "cmd /k node startAll.js" in the
# app folder, so that window keeps the folder as its current folder. An update or uninstall must still get through.
function Open-RestartWindow([string]$R) {
    Stop-KioskServers $R | Out-Null
    $before = $env:PATH
    $env:PATH = (Join-Path $R 'app\runtime\node') + ';' + $env:PATH
    Start-Process -FilePath 'cmd.exe' -ArgumentList '/k', 'title Kiosk App & node startAll.js' -WorkingDirectory (Join-Path $R 'app') -WindowStyle Minimized | Out-Null
    $env:PATH = $before
    & (Get-Node $R) (Join-Path $R 'app\scripts\install\wait-ready.js') 3000 120 | Out-Null
    return ($LASTEXITCODE -eq 0)
}
# Another program that has a file of a folder open, from the moment that $Since is there until the installer has said that it
# waits for that folder, and three seconds more. The log of a new install lies in the kiosk's folder, the one of an update in TEMP
function Start-FileHolder([string]$File, [string]$Since) {
    $code = @"
while (-not [IO.File]::Exists('$Since')) { Start-Sleep -Milliseconds 100 }
`$open = [IO.File]::Open('$File', 'Open', 'Read', 'ReadWrite, Delete')
for (`$i = 0; `$i -lt 600; `$i++) {
    if (@(Get-ChildItem '$Root\data\logs', '$env:TEMP\rp-xperience-kiosk' -Filter *.log -ErrorAction SilentlyContinue | Select-String -SimpleMatch 'waiting until $(Split-Path $File -Parent) can').Count) { break }
    Start-Sleep -Seconds 1
}
Start-Sleep -Seconds 3
`$open.Dispose()
"@
    return (Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))) -PassThru -WindowStyle Hidden)
}
function Test-Held([string]$What, $Holder, [string]$File) {
    if (-not $Holder.HasExited) { Stop-Process -Id $Holder.Id -Force -ErrorAction SilentlyContinue }
    $log = @(Get-ChildItem (Join-Path $Root 'data\logs'), (Join-Path $env:TEMP 'rp-xperience-kiosk') -Filter *.log -ErrorAction SilentlyContinue | Where-Object { Select-String -LiteralPath $_.FullName -SimpleMatch "process $($Holder.Id)) has $File open" -Quiet })
    $lines = @($log | Get-Content | Where-Object { $_ -like "*waiting until $(Split-Path $File -Parent) can*" -or $_ -like '*it could be moved after*' })
    $lines | ForEach-Object { Write-Host "     = $_" }
    Test-That "${What}: the installer waited for the program that had $File open, and named it" ($log.Count -eq 1 -and $lines.Count -eq 2) "$($log.Count) log(s) name it, lines: $lines"
}
# A .cmd of the package or the install, run the way a person runs it (PowerShell passes it to cmd.exe)
function Invoke-Cmd([string]$File, [string[]]$CmdArgs) {
    & $File @CmdArgs 2>&1 | ForEach-Object { Write-Host "     | $_" }
    return $LASTEXITCODE
}
# A copy of the package with another build number (version.json and its checksum), as a newer or older release
function New-PackageCopy([string]$From, [string]$To, [int]$Build) {
    Copy-Item -LiteralPath $From -Destination $To -Recurse
    $v = Get-Content -LiteralPath (Join-Path $To 'version.json') -Raw | ConvertFrom-Json
    $v.build = $Build
    Write-TextFile (Join-Path $To 'version.json') ($v | ConvertTo-Json -Depth 4)
    $lines = foreach ($l in [IO.File]::ReadAllLines((Join-Path $To 'checksums.sha256'))) {
        if ($l -match '^[0-9a-f]{64}  version\.json$') { "$(Get-Sha256 (Join-Path $To 'version.json'))  version.json" } else { $l }
    }
    [IO.File]::WriteAllText((Join-Path $To 'checksums.sha256'), (($lines -join "`r`n") + "`r`n"))
}
# What a kiosk in use holds: a photo, an uploaded picture and a visitor row
function Add-OwnData {
    New-Item -ItemType Directory -Path (Join-Path $Root 'app\uploads\photos') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $Root 'app\uploads\photos\ci-marker.txt') -Value 'visitor photo stand in'
    New-Item -ItemType Directory -Path (Join-Path $Root 'app\assets\backgrounds') -Force | Out-Null
    Set-Content -LiteralPath (Join-Path $Root 'app\assets\backgrounds\ci-uploaded.png') -Value 'uploaded on the admin page'
    & (Get-Node $Root) (Join-Path $PSScriptRoot 'kiosk-check.js') marker add (Join-Path $Root 'app')
}
function Test-OwnData {
    return ((Test-Path (Join-Path $Root 'app\uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $Root 'app\assets\backgrounds\ci-uploaded.png')) -and (Test-Marker $Root))
}
# Nothing of an install may be left: folder, service, firewall rules of the kiosk's group, shortcuts, tasks, programs
function Test-NothingLeft([string]$R, [string]$When, [bool]$DataKept) {
    if ($DataKept) {
        $extra = @(Get-ChildItem -LiteralPath $R -Force | Where-Object { @('data', 'mysql-data') -notcontains $_.Name } | ForEach-Object { $_.Name })
        Test-That "$When`: only data and mysql-data are left in the folder" ($extra.Count -eq 0) ($extra -join ', ')
    } else {
        Test-That "$When`: the folder is gone" (-not (Test-Path -LiteralPath $R)) $R
    }
    Test-That "$When`: no service $ServiceName" (-not (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue)) 'service still there'
    $rules = @(Get-NetFirewallRule -Group $FirewallGroup -ErrorAction SilentlyContinue)
    Test-That "$When`: no firewall rule of the kiosk" ($rules.Count -eq 0) (($rules | ForEach-Object { $_.DisplayName }) -join ', ')
    Test-That "$When`: no Startup shortcut or desktop link" (-not (Test-Path -LiteralPath $StartupLink) -and -not (Test-Path -LiteralPath $DesktopLink)) 'shortcut still there'
    $tasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { @($_.Actions | Where-Object { $_.Execute -and $_.Execute -like "$R*" }).Count })
    Test-That "$When`: no scheduled task runs anything from the folder" ($tasks.Count -eq 0) (($tasks | ForEach-Object { $_.TaskName }) -join ', ')
    $procs = @(Get-KioskProcesses $R)
    Test-That "$When`: no program of the folder still runs" ($procs.Count -eq 0) (($procs | ForEach-Object { "$($_.Name) $($_.ProcessId)" }) -join ', ')
    foreach ($p in @(3000, 3003, 3307)) { Test-That "$When`: port $p is free again" (-not (Get-PortOwner $p)) (Get-PortOwner $p) }
}
# Where parts 2 and 3 begin: a Wall PC with a visitor that was updated once, so the newer build runs
# A kiosk that has been in use has older backups, and an update keeps its own and the four newest before it
function Add-OldBackups {
    foreach ($days in 1..5) {
        $old = Join-Path $Root ('data\backups\' + (Get-Date).AddDays(-$days).ToString('yyyyMMdd-HHmmss') + '-build1')
        [void][IO.Directory]::CreateDirectory($old)
        [IO.File]::WriteAllText((Join-Path $old 'database.sql'), "-- $days")
    }
    return $old
}
function Install-UpdatedKiosk([int]$No) {
    Write-Part "Start of part $No (a Wall PC with a visitor, updated once)"
    $code = Invoke-Cmd (Join-Path $pkg 'install.cmd') @('-InstallDir', $Root, '-Role', 'WallPC', '-NonInteractive')
    Test-That "start of part ${No}: the install finishes (exit 0)" ($code -eq 0) "exit $code"
    Add-OwnData
    Test-That "start of part ${No}: a whole visitor is written, and the email opens" ((Test-OwnData) -and (Test-Check $Root 'visitor' 'add') -and (Test-Check $Root 'visitor' 'opens')) 'not written'
    $oldest = Add-OldBackups
    $code = Invoke-Cmd (Join-Path $newer 'update.cmd') @('-InstallDir', $Root, '-NonInteractive')
    Test-That "start of part ${No}: the update finishes (exit 0), the record says the newer build and everything is kept" ($code -eq 0 -and [int](Get-Info $Root).build -eq $build + 1 -and (Test-OwnData) -and (Test-Check $Root 'visitor' 'opens')) "exit $code, build $((Get-Info $Root).build)"
    $left = @(Get-ChildItem -LiteralPath (Join-Path $Root 'data\backups') -Directory | ForEach-Object { $_.Name })
    Test-That "start of part ${No}: the update keeps its own backup and the four newest of the five older ones" ($left.Count -eq 5 -and -not (Test-Path -LiteralPath $oldest)) "$left"
}
function Remove-Everything([int]$No) {
    $code = Invoke-Ps (Join-Path $pkg 'installer\Uninstall-Kiosk.ps1') @('-InstallDir', $Root, '-RemoveData', '-ConfirmDelete', 'DELETE', '-NonInteractive')
    Test-That "end of part ${No}: the full uninstall finishes (exit 0)" ($code -eq 0) "exit $code"
    Test-NothingLeft $Root "end of part $No" $false
}

New-Item -ItemType Directory -Path $work -Force | Out-Null
$server = $null
try {
    & $Tar -xf (Join-Path $Dist $zipName) -C $work
    $pkg = Join-Path $work 'rp-xperience-kiosk'
    $pkgInfo = Get-PackageInfo $pkg
    $build = [int]$pkgInfo.build
    $newer = Join-Path $work 'newer'
    New-PackageCopy $pkg $newer ($build + 1)

    if (Enter-Section 1 'The package itself') {
        $listing = @(& $Tar -tf (Join-Path $Dist $zipName))
        $pkgTop = 'rp-xperience-kiosk/'
        Test-That 'the zip holds one folder with install.cmd, README.txt and the checksums' (($listing -contains "${pkgTop}install.cmd") -and ($listing -contains "${pkgTop}README.txt") -and ($listing -contains "${pkgTop}checksums.sha256")) ($listing | Select-Object -First 20)
        $appList = @(& $Tar -tf (Join-Path $pkg 'payload\app.zip') | ForEach-Object { $_ -replace '^\./', '' })
        $private = @($appList | Where-Object { $_ -match '^(backend/\.env$|backend/(certs|data|cache)/.|uploads/.|backend/config/defaults/emailConfig\.json$|\.git/)' -or $_ -match '\.(pem|key|log)$' })
        Test-That 'app.zip holds no .env, certificates, runtime data, photos, email settings or git history' ($private.Count -eq 0) ($private | Select-Object -First 10)
        Test-That 'app.zip holds no tests or docs' (@($appList | Where-Object { $_ -match '^(tests|docs|legacy|Team_Documentation)/' }).Count -eq 0) 'tests or docs packed'
        Test-That 'app.zip has the certificate commands (kiosk-cert.cmd and scripts/cert.js)' (($appList -contains 'kiosk-cert.cmd') -and ($appList -contains 'scripts/cert.js')) 'missing'
        Test-That 'app.zip brings its own Node.js and the Windows packages (bcrypt, sharp)' (($appList -contains 'runtime/node/node.exe') -and @($appList | Where-Object { $_ -like 'node_modules/bcrypt/*' }).Count -and @($appList | Where-Object { $_ -like 'node_modules/@img/sharp-win32-x64/*' }).Count) 'missing'
        # Python with bleak for the Bluetooth asset scanner (backend/features/assets/scanner.py)
        $winrt = @($appList | Where-Object { $_ -like 'runtime/python/Lib/site-packages/winrt/*.pyd' })
        Test-That 'app.zip brings Python with bleak and its Windows Bluetooth parts' (($appList -contains 'runtime/python/python.exe') -and ($appList -contains 'runtime/python/Lib/site-packages/bleak/__init__.py') -and $winrt.Count -ge 9) "$($winrt.Count) winrt libraries"
        Test-That 'the package says which Python and bleak it carries' ("$($pkgInfo.python)" -match '^3\.\d+\.\d+$' -and "$($pkgInfo.bleak)" -match '^\d') "python $($pkgInfo.python), bleak $($pkgInfo.bleak)"
        # one package with the offline AI model inside (no separate -ai zip any more)
        $model = @($appList | Where-Object { $_ -match '^node_modules/@xenova/transformers/\.cache/Xenova/bert-base-multilingual-uncased-sentiment/.*\.onnx$' })
        Test-That 'the zip holds the offline sentiment model and says so' ($model.Count -ge 1 -and $pkgInfo.aiModel -eq $true) "$($model.Count) model file(s), aiModel $($pkgInfo.aiModel)"
        Test-That 'there is no separate -ai zip' (-not (Test-Path (Join-Path $Dist 'rp-xperience-kiosk-windows-x64-ai.zip'))) 'an -ai zip was built'
    }

    if (Enter-Section 1 'One command install from a download (Wall PC, MySQL service, firewall rule)') {
        $server = Start-Process -FilePath 'node' -ArgumentList @((ConvertTo-Arg (Join-Path $PSScriptRoot 'serve-dir.js')), (ConvertTo-Arg $Dist), '8099') -PassThru -WindowStyle Hidden
        Start-Sleep -Seconds 2
        $getKiosk = Join-Path $PSScriptRoot '..\..\scripts\install\get-kiosk.ps1'
        $code = Invoke-Ps $getKiosk @('-From', "http://127.0.0.1:8099/$zipName", '-Role', 'WallPC', '-InstallDir', $Root, '-NonInteractive')
        Test-That 'a plain http:// download without -Sha256 is refused (exit 1) before anything is installed' ($code -eq 1 -and -not (Test-Path $Root)) "exit $code"
        $zipSha = ((Get-Content -LiteralPath (Join-Path $Dist "$zipName.sha256") -Raw) -split '\s+')[0]
        $holder = Start-FileHolder (Join-Path $Root 'app.new\package.json') (Join-Path $Root 'app.new\backend\.env')
        $code = Invoke-Ps $getKiosk @('-From', "http://127.0.0.1:8099/$zipName", '-Sha256', $zipSha, '-Role', 'WallPC', '-InstallDir', $Root, '-NonInteractive')
        Test-That 'the one command install finishes (exit 0)' ($code -eq 0) "exit $code"
        Test-Held 'the one command install' $holder (Join-Path $Root 'app.new\package.json')
        $info = Get-Info $Root
        Test-That 'the install record lists the folder, MySQL, its data, the service, the firewall rule, the app and two shortcuts' (@($info.items).Count -ge 8 -and @($info.items | Where-Object { $_.type -eq 'service' }).Count -eq 1 -and @($info.items | Where-Object { $_.type -eq 'firewall' }).Count -eq 1 -and @($info.items | Where-Object { $_.type -eq 'shortcut' }).Count -eq 2) ($info.items | ForEach-Object { $_.text })
        Test-That 'the record keeps where the package came from (for update.cmd)' ($info.source -eq "http://127.0.0.1:8099/$zipName") $info.source
        $svc = Get-CimInstance Win32_Service -Filter "Name = '$ServiceName'"
        Test-That 'the MySQL service runs under its own account' ($svc -and $svc.State -eq 'Running' -and $svc.StartName -eq $ServiceAccount -and $svc.StartMode -eq 'Auto') "$($svc.State) $($svc.StartName) $($svc.StartMode)"
        $rule = @(Get-NetFirewallRule -Group $FirewallGroup -ErrorAction SilentlyContinue)
        Test-That 'one firewall rule, TCP 3000, Private and Domain only' ($rule.Count -eq 1 -and (@(Get-RulePorts $rule[0]) -join ',') -eq '3000' -and "$($rule[0].Profile)" -match 'Private' -and "$($rule[0].Profile)" -notmatch 'Public') "$($rule.Count) $($rule[0].Profile)"
        Test-That 'the Startup shortcut starts this install' (Test-OwnShortcut $StartupLink $Root) $StartupLink
        foreach ($sub in @('mysql', 'mysql-data')) {
            $acl = Get-Acl -LiteralPath (Join-Path $Root $sub)
            $writers = @()
            foreach ($ace in @($acl.Access | Where-Object { $_.AccessControlType -eq 'Allow' -and ($_.FileSystemRights -band [Security.AccessControl.FileSystemRights]'Write, Delete, ChangePermissions, TakeOwnership') })) {
                $id = $ace.IdentityReference
                try { $writers += $id.Translate([Security.Principal.SecurityIdentifier]).Value } catch { $writers += "$id" }
            }
            $writers = @($writers | Sort-Object -Unique)
            # CREATOR OWNER only covers what someone who may already write there creates later
            $allowed = @($SidSystem, $SidAdmins, $SidCreatorOwner)
            if ($sub -eq 'mysql-data') { try { $allowed += (New-Object Security.Principal.NTAccount($ServiceAccount)).Translate([Security.Principal.SecurityIdentifier]).Value } catch { } }
            $others = @($writers | Where-Object { $allowed -notcontains $_ })
            Test-That "only administrators (and for the data the service) may change $sub" ($others.Count -eq 0) ($others -join ', ')
        }
        $envText = Get-Content -LiteralPath (Join-Path $Root 'app\backend\.env') -Raw
        $envValues = Read-EnvLines (Join-Path $Root 'app\backend\.env')
        Test-That 'backend\.env has new secrets, not the defaults' ((Get-EnvValue $envValues 'ENCRYPTION_KEY' '') -match '^[0-9a-f]{64}$' -and (Get-EnvValue $envValues 'ENCRYPTION_KEY' '') -notmatch '^0+$' -and (Get-EnvValue $envValues 'SESSION_SECRET' '') -and (Get-EnvValue $envValues 'DB_PASSWORD' 'kiosk123') -ne 'kiosk123' -and (Get-EnvValue $envValues 'DB_PORT' '') -eq '3307') 'a default value is left'
        Test-That 'the Wall PC runs the kiosk automation' ((Get-EnvValue $envValues 'KIOSK_AUTOMATION' 'on') -eq 'on') 'off'
        # the Bluetooth asset scanner: on for a Wall PC, with the Python inside the install
        $scannerPython = Get-EnvValue $envValues 'BLUETOOTH_PYTHON' ''
        Test-That 'the Wall PC has the Bluetooth scanner on, with the Python inside the install' ((Get-EnvValue $envValues 'BLUETOOTH_SCANNER' 'off') -ceq 'on' -and $scannerPython -ieq (Join-Path $Root 'app\runtime\python\python.exe') -and (Test-Path -LiteralPath $scannerPython)) "BLUETOOTH_PYTHON=$scannerPython"
        & $scannerPython -B -c 'import bleak.backends.winrt.scanner, bleak.backends.winrt.client; from bleak import BleakScanner' 2>&1 | ForEach-Object { Write-Host "     | $_" }
        Test-That 'the installed Python loads bleak and its Windows Bluetooth parts' ($LASTEXITCODE -eq 0) "exit $LASTEXITCODE"
        $env:CI_WRONG = 'SystemAdmin123!'
        Test-That 'the public default password is refused' ((Get-Login $Root 3000 'systemadmin' 'CI_WRONG') -eq '401') (Get-Login $Root 3000 'systemadmin' 'CI_WRONG')
        Test-That 'the password chosen at install signs in' ((Get-Login $Root 3000 'systemadmin' 'KIOSK_ADMIN_PASSWORD') -eq '200') 'not 200'
        # a runner has no Bluetooth, so the scan itself may fail: what counts is that the server found and started the Python
        $scanner = ("$(& (Get-Node $Root) (Join-Path $PSScriptRoot 'kiosk-check.js') scanner 3000 'systemadmin' 'KIOSK_ADMIN_PASSWORD')").Trim()
        Test-That 'the server starts the scanner with that Python (not disabled, not "Python was not found")' ($scanner -match '^(starting|running|error) ' -and $scanner -notmatch 'disabled|not found|Could not launch') $scanner
        Add-OwnData
        Test-That 'a visitor row can be written and read back' (Test-Marker $Root) 'no marker'
        Test-That 'a whole visitor with answers, a report and a locked email can be written, and the email opens' ((Test-Check $Root 'visitor' 'add') -and (Test-Check $Root 'visitor' 'opens')) 'not written'
    }

    if (Enter-Section 1 'The MySQL service stops and starts again (as after a restart of the PC)') {
        Stop-Service -Name $ServiceName -ErrorAction SilentlyContinue
        $stopped = (Get-ServiceState) -eq 'Stopped' -and -not (Test-TcpOpen 3307)
        Start-Service -Name $ServiceName -ErrorAction SilentlyContinue
        $back = Wait-TcpOpen 3307 120
        if (-not $back) {
            $err = Join-Path $Root 'mysql-data\mysqld.err'
            if (Test-Path $err) { Get-Content $err -Tail 30 | ForEach-Object { Write-Host "     | $_" } }
        }
        Test-That 'the service stops, starts again and still has the data' ($stopped -and $back -and (Test-Marker $Root)) "stopped $stopped, back $back"
    }

    if (Enter-Section 1 'The same package again (its install.cmd): a repair keeps everything') {
        $code = Invoke-Cmd (Join-Path $pkg 'install.cmd') @('-InstallDir', $Root, '-NonInteractive')
        Test-That 'the repair finishes (exit 0)' ($code -eq 0) "exit $code"
        Test-That 'after the repair: photo, uploaded picture, visitor row and password are kept' ((Test-Path (Join-Path $Root 'app\uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $Root 'app\assets\backgrounds\ci-uploaded.png')) -and (Test-Marker $Root) -and (Get-Login $Root 3000 'systemadmin' 'KIOSK_ADMIN_PASSWORD') -eq '200') 'something is gone'
    }

    if (Enter-Section 1 'A newer build (its update.cmd), with a "Restart application" window open: the update keeps everything') {
        # a made up backup of 91 days ago, next to the real ones
        $younger = @(Get-ChildItem -LiteralPath (Join-Path $Root 'data\backups') -Directory -ErrorAction SilentlyContinue | ForEach-Object { $_.Name })
        $oldBackup = Join-Path $Root ('data\backups\' + (Get-Date).AddDays(-91).ToString('yyyyMMdd-HHmmss') + '-build1')
        New-Item -ItemType Directory -Path $oldBackup -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $oldBackup 'database.sql') -Value 'the visitors of that day'
        Test-That 'the kiosk runs in a window like the one "Restart application" opens' (Open-RestartWindow $Root) 'did not start'
        $holder = Start-FileHolder (Join-Path $Root 'app\package.json') (Join-Path $Root 'app\package.json')
        $code = Invoke-Cmd (Join-Path $newer 'update.cmd') @('-InstallDir', $Root, '-NonInteractive')
        Test-That 'the update finishes (exit 0)' ($code -eq 0) "exit $code"
        Test-Held 'the update' $holder (Join-Path $Root 'app\package.json')
        Test-That 'the record says the newer build' ([int](Get-Info $Root).build -eq $build + 1) (Get-Info $Root).build
        Test-That 'after the update: photo, uploaded picture, visitor row and password are kept' ((Test-Path (Join-Path $Root 'app\uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $Root 'app\assets\backgrounds\ci-uploaded.png')) -and (Test-Marker $Root) -and (Get-Login $Root 3000 'systemadmin' 'KIOSK_ADMIN_PASSWORD') -eq '200') 'something is gone'
        $backups = @(Get-ChildItem -LiteralPath (Join-Path $Root 'data\backups') -Directory -ErrorAction SilentlyContinue)
        Test-That 'a database backup was made before the update' ($backups.Count -ge 1 -and (Test-Path (Join-Path $backups[0].FullName 'database.sql'))) ($backups | ForEach-Object { $_.Name })
        $names = @($backups | ForEach-Object { $_.Name })
        Test-That 'the update deleted the backup of 91 days ago and kept the younger ones' (-not (Test-Path -LiteralPath $oldBackup) -and $names.Count -eq $younger.Count + 1 -and @($younger | Where-Object { $names -notcontains $_ }).Count -eq 0) "before: $($younger -join ', '); after: $($names -join ', ')"
    }

    if (Test-MyPart 1) {
        Write-Part 'End of part 1 (an uninstall of the kiosk that was repaired and updated)'
        Remove-Everything 1
    }

    if (Enter-Section 1 'A fresh install that fails half way leaves nothing') {
        $env:KIOSK_INSTALL_TEST_FAIL = 'after-files'
        $code = Invoke-Ps (Join-Path $pkg 'installer\Install-Kiosk.ps1') @('-InstallDir', 'C:\RPXK3', '-Role', 'WallPC', '-NonInteractive')
        Remove-Item Env:\KIOSK_INSTALL_TEST_FAIL
        Test-That 'the failed install says so (exit 1)' ($code -eq 1) "exit $code"
        Test-NothingLeft 'C:\RPXK3' 'after the failed install' $false
    }

    if (Test-MyPart 2) { Install-UpdatedKiosk 2 }

    # check: the new version runs, but its start screen fails the visitor path check that the old version passed
    foreach ($point in @('after-migrations', 'after-start', 'check')) {
        if (Enter-Section 2 "An update that fails ($point): everything must come back") {
            $bad = Join-Path $work "bad-$point"
            New-PackageCopy $pkg $bad ($build + 2)
            $env:KIOSK_INSTALL_TEST_FAIL = $point
            # -Bluetooth off changes backend\.env before the update fails: that change must be undone too
            $code = Invoke-Ps (Join-Path $bad 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive', '-Bluetooth', 'off')
            Remove-Item Env:\KIOSK_INSTALL_TEST_FAIL
            Test-That "the failed update says so (exit 1, $point)" ($code -eq 1) "exit $code"
            Test-That 'the Bluetooth scanner is on again, as before the failed update' ((Get-EnvValue (Read-EnvLines (Join-Path $Root 'app\backend\.env')) 'BLUETOOTH_SCANNER' 'off') -ceq 'on') 'still off'
            Test-That 'the record still says the build before' ([int](Get-Info $Root).build -eq $build + 1) (Get-Info $Root).build
            Test-That 'no half made folders are left' (-not (Test-Path (Join-Path $Root 'app.new')) -and -not (Test-Path (Join-Path $Root 'app.old')) -and (Test-Path (Join-Path $Root 'app\runtime\node\node.exe'))) 'leftovers'
            Test-That 'the previous version runs again with all its data' ((Test-Path (Join-Path $Root 'app\uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $Root 'app\assets\backgrounds\ci-uploaded.png')) -and (Test-Marker $Root) -and (Get-Login $Root 3000 'systemadmin' 'KIOSK_ADMIN_PASSWORD') -eq '200') 'not back'
            # the history the installer keeps for Maintenance and Diagnostics (the record of the put back itself may be
            # filed as an incident by the running version at any moment, so only the history is checked here)
            $saved = Read-JsonFile (Join-Path $Root 'app\backend\data\update-checks.json')
            $last = $null
            if ($saved) { $last = @($saved.entries) | Select-Object -Last 1 }
            $wanted = 'not-run'
            if ($point -eq 'check') { $wanted = 'regression' }
            Test-That "the update history says this build was put back (check: $wanted)" ($last -and "$($last.outcome)" -eq 'put-back' -and "$($last.check)" -eq $wanted -and "$($last.to)" -eq "$($build + 2)" -and $last.tried -eq $true) ($last | ConvertTo-Json -Compress)
        }
    }

    if (Enter-Section 2 'The nightly update (-OnlyNewer -NonInteractive) and the build that was just put back') {
        $code = Invoke-Ps (Join-Path $bad 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive', '-OnlyNewer')
        Test-That 'the nightly update does not try that build again (exit 0) and the record still says the build before' ($code -eq 0 -and [int](Get-Info $Root).build -eq $build + 1) "exit $code, build $((Get-Info $Root).build)"
    }

    if (Enter-Section 2 'An older build is refused') {
        $code = Invoke-Ps (Join-Path $pkg 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-NonInteractive')
        Test-That 'the older package is refused (exit 3) and nothing changes' ($code -eq 3 -and [int](Get-Info $Root).build -eq $build + 1) "exit $code"
    }

    if (Enter-Section 2 'update.cmd of the installed copy, with another source') {
        $code = Invoke-Cmd (Join-Path $Root 'app\update.cmd') @('-From', $newer, '-NonInteractive')
        Test-That 'app\update.cmd runs the package it is given (exit 0) and everything is kept' ($code -eq 0 -and (Test-Path (Join-Path $Root 'app\uploads\photos\ci-marker.txt')) -and (Test-Marker $Root)) "exit $code"
        Test-That 'the Bluetooth scanner is still on after the updates' ((Get-EnvValue (Read-EnvLines (Join-Path $Root 'app\backend\.env')) 'BLUETOOTH_SCANNER' 'off') -ceq 'on') 'off'
    }

    # this kiosk went through every kind of update, so its uninstall is tried in both ways
    if (Test-MyPart 2) {
        Write-Part 'End of part 2 (an uninstall after all of these updates)'
        $code = Invoke-Cmd (Join-Path $Root 'app\uninstall.cmd') @('-NonInteractive')
        Test-That 'end of part 2: uninstall.cmd finishes (exit 0)' ($code -eq 0) "exit $code"
        Test-NothingLeft $Root 'end of part 2, data kept' $true
        Test-That 'end of part 2: the photo and the uploaded picture are kept in data\kept' ((Test-Path (Join-Path $Root 'data\kept\app\uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $Root 'data\kept\app\assets\backgrounds\ci-uploaded.png'))) 'not kept'
        Remove-Everything 2
    }

    if (Test-MyPart 3) { Install-UpdatedKiosk 3 }

    if (Enter-Section 3 'Status and export') {
        $code = Invoke-Ps (Join-Path $Root 'app\scripts\install\package\Show-KioskStatus.ps1') @()
        Test-That 'kiosk-status runs' ($code -eq 0) "exit $code"
        & (Join-Path $Root 'app\kiosk-cert.cmd') show 2>&1 | ForEach-Object { Write-Host "     | $_" }
        Test-That 'kiosk-cert.cmd show reads the certificate the kiosk made on this PC' ($LASTEXITCODE -eq 0) "exit $LASTEXITCODE"
        $export = Join-Path $work 'moved.rpxkdata'
        Test-That 'the page Visitor Data Archive has two archive files, one of them in another folder' (Test-Check $Root 'archives' 'add' (Join-Path $work 'USB stick')) 'not made'
        $exported = Get-Contents $Root
        # PowerShell runs a .cmd through cmd.exe and quotes it right (cmd /c "..." with several quoted paths loses quotes)
        $text = (& (Join-Path $Root 'app\export-data.cmd') -OutFile $export -NonInteractive 2>&1 | ForEach-Object { Write-Host "     | $_"; "$_" }) -join "`n"
        Test-That 'export-data.cmd makes the locked data file' ($LASTEXITCODE -eq 0 -and (Test-Path $export)) "exit $LASTEXITCODE"
        Test-That 'it says that the kiosk is open, that nobody signed off later and which archive file is not in the file' ($text -match 'the kiosk is open' -and $text -match 'every sign off, .* is in the file' -and $text -match '1 archive file\(s\)' -and $text -match '1 in .*USB stick') 'not said'

        # the same script in PowerShell 7, with a closed kiosk and a visitor whose sign off is still being saved during the copy
        [void](Stop-KioskServers $Root)
        $exportScript = Join-Path $Root 'app\scripts\install\package\Export-KioskData.ps1'
        $second = Join-Path $work 'second.rpxkdata'
        $ready = Join-Path $work 'late.txt'
        # somebody who does this at the same time as the export
        function Start-Helper([string[]]$What) {
            Remove-Item -LiteralPath $ready -Force -ErrorAction SilentlyContinue
            $p = Start-Process -FilePath (Get-Node $Root) -ArgumentList @(@(Join-Path $PSScriptRoot 'kiosk-check.js') + $What + @((Join-Path $Root 'app'), $ready) | ForEach-Object { ConvertTo-Arg $_ }) -NoNewWindow -PassThru
            [void]$p.Handle # without this Windows PowerShell gives no exit code later
            for ($i = 0; $i -lt 100 -and -not (Test-Path -LiteralPath $ready); $i++) { Start-Sleep -Milliseconds 200 }
            return $p
        }
        $visitor = Start-Helper @('late')
        $text = (& pwsh.exe -NoProfile -ExecutionPolicy Bypass -File $exportScript -InstallDir $Root -OutFile $second -NonInteractive 2>&1 | ForEach-Object { Write-Host "     | $_"; "$_" }) -join "`n"
        $code = $LASTEXITCODE
        [void]$visitor.WaitForExit(60000)
        Test-That 'PowerShell 7: the export of a closed kiosk counts the one sign off that was still being saved, although a higher number is in the copy' ($code -eq 0 -and $visitor.ExitCode -eq 0 -and $text -match 'kiosk on this PC is closed' -and $text -match '\s1 sign off\(s\) came after') "exit $code, visitor $($visitor.ExitCode)"
        Remove-Item -LiteralPath $second -Force
        $server = Start-Helper @('archives', 'work')
        foreach ($shell in @('powershell.exe', 'pwsh.exe')) {
            $text = (& $shell -NoProfile -ExecutionPolicy Bypass -File $exportScript -InstallDir $Root -OutFile $second -NonInteractive 2>&1 | ForEach-Object { Write-Host "     | $_"; "$_" }) -join "`n"
            Test-That "$shell`: no export while an archive of visitor data runs (exit 3), and no file" ($LASTEXITCODE -eq 3 -and $text -match 'archive of visitor data is running' -and @(Get-ChildItem -LiteralPath $work -Filter 'second*').Count -eq 0) "exit $LASTEXITCODE"
        }
        Remove-Item -LiteralPath $ready -Force
        [void]$server.WaitForExit(60000)
        $text = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $exportScript -InstallDir $Root -OutFile $second -NonInteractive 2>&1 | ForEach-Object { Write-Host "     | $_"; "$_" }) -join "`n"
        Test-That 'the same archive, when nobody works on it any more: it is exported, and the text names the archive that was cut off' ($LASTEXITCODE -eq 0 -and $server.ExitCode -eq 0 -and $text -match 'was cut off' -and $text -match 'may be deleted already' -and (Test-Path -LiteralPath $second)) "exit $LASTEXITCODE, server $($server.ExitCode)"
        Test-That 'the archive run is taken away again' (Test-Check $Root 'archives' 'end') 'still there'
        $older = (Get-FileHash -LiteralPath $second).Hash
        $admin = Start-Helper @('gone')
        $text = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $exportScript -InstallDir $Root -OutFile $second -NonInteractive 2>&1 | ForEach-Object { Write-Host "     | $_"; "$_" }) -join "`n"
        $code = $LASTEXITCODE
        [void]$admin.WaitForExit(60000)
        Test-That 'a sign off that is deleted during the export: no new file (exit 3), the reason, and the older file stays' ($code -eq 3 -and $admin.ExitCode -eq 0 -and $text -match '\s1 sign off\(s\) of the copy were deleted' -and (Get-FileHash -LiteralPath $second).Hash -eq $older -and @(Get-ChildItem -LiteralPath $work -Filter 'second*').Count -eq 1) "exit $code, admin $($admin.ExitCode)"
        $both = foreach ($shell in @('powershell.exe', 'pwsh.exe')) { $p = Start-Process -FilePath $shell -ArgumentList @(@('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $exportScript, '-InstallDir', $Root, '-OutFile', $second, '-NonInteractive') | ForEach-Object { ConvertTo-Arg $_ }) -NoNewWindow -PassThru; [void]$p.Handle; $p }
        $both | ForEach-Object { [void]$_.WaitForExit(180000) }
        Test-That 'two exports at once into one name: both end well (exit 0), and there is one new file' (@($both | Where-Object { $_.ExitCode -eq 0 }).Count -eq 2 -and (Get-FileHash -LiteralPath $second).Hash -ne $older -and @(Get-ChildItem -LiteralPath $work -Filter 'second*').Count -eq 1) "exit $(@($both | ForEach-Object { $_.ExitCode }) -join ' and ')"
        Remove-Item -LiteralPath $second -Force
        $run = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $exportScript, '-InstallDir', $Root, '-OutFile', (Join-Path $work 'cut.rpxkdata')) | ForEach-Object { ConvertTo-Arg $_ }
        $hidden = Start-Process -FilePath 'powershell.exe' -ArgumentList $run -WindowStyle Hidden -PassThru; [void]$hidden.Handle
        $ended = $hidden.WaitForExit(60000); if (-not $ended) { Stop-Process -Id $hidden.Id -Force }
        Test-That 'a hidden window, the passphrase in the variable and no -NonInteractive: it ends (exit 3) and waits for nobody' ($ended -and $hidden.ExitCode -eq 3) "ended $ended, exit $($hidden.ExitCode)"
        # stopped hard when the visitor data lies in the temp folder
        function Get-Opened { return @(Get-ChildItem -LiteralPath $env:TEMP -Filter 'rpk-export-*' -Directory | Where-Object { Test-Path -LiteralPath (Join-Path $_.FullName 'content\env.txt') }) }
        $cut = Start-Process -FilePath 'powershell.exe' -ArgumentList ($run + '-NonInteractive') -NoNewWindow -PassThru
        for ($i = 0; $i -lt 1200 -and -not @(Get-Opened).Count; $i++) { Start-Sleep -Milliseconds 50 }
        & taskkill.exe /F /PID $cut.Id 2>&1 | Out-Null; [void]$cut.WaitForExit(10000)
        $stays = @(Get-Opened).Count
        $text = (& powershell.exe -NoProfile -ExecutionPolicy Bypass -File $exportScript -InstallDir $Root -OutFile $second -NonInteractive 2>&1 | ForEach-Object { Write-Host "     | $_"; "$_" }) -join "`n"
        Test-That 'an export that was stopped hard leaves its temp folder, and the next export deletes it and says so' ($LASTEXITCODE -eq 0 -and $stays -eq 1 -and $text -match 'left from an export that was stopped' -and -not @(Get-Opened).Count) "exit $LASTEXITCODE, before $stays, after $(@(Get-Opened).Count)"
        Get-ChildItem -LiteralPath $work -File | Where-Object { $_.Name -like 'cut.rpxkdata*' -or $_.Name -eq 'second.rpxkdata' } | Remove-Item -Force
    }

    if (Enter-Section 3 'Uninstall, keeping the visitor data (with a "Restart application" window open)') {
        Test-That 'the kiosk runs in a "Restart application" window again' (Open-RestartWindow $Root) 'did not start'
        $code = Invoke-Cmd (Join-Path $Root 'app\uninstall.cmd') @('-NonInteractive')
        Test-That 'uninstall.cmd finishes (exit 0)' ($code -eq 0) "exit $code"
        Test-NothingLeft $Root 'after uninstall' $true
        Test-That 'the photo and the uploaded picture are kept in data\kept' ((Test-Path (Join-Path $Root 'data\kept\app\uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $Root 'data\kept\app\assets\backgrounds\ci-uploaded.png'))) 'not kept'
    }

    if (Enter-Section 3 'Install again, and the PC is turned off half way (after the kept data moved into the new version)') {
        $env:KIOSK_INSTALL_TEST_FAIL = 'kill-after-kept'
        $code = Invoke-Ps (Join-Path $newer 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-Role', 'WallPC', '-NonInteractive')
        Remove-Item Env:\KIOSK_INSTALL_TEST_FAIL
        Test-That 'the install was cut off right after moving the kept data (exit 9)' ($code -eq 9 -and (Test-Path (Join-Path $Root 'app.new\uploads\photos\ci-marker.txt'))) "exit $code"
    }

    if (Enter-Section 3 'Install again: the stopped install is finished and the kept data is used') {
        $code = Invoke-Ps (Join-Path $newer 'installer\Install-Kiosk.ps1') @('-InstallDir', $Root, '-Role', 'WallPC', '-NonInteractive', '-Bluetooth', 'off')
        Test-That 'the install over kept data finishes (exit 0)' ($code -eq 0) "exit $code"
        $keptEnv = Read-EnvLines (Join-Path $Root 'app\backend\.env')
        Test-That '-Bluetooth off turns the scanner off and keeps the Python of the install' ((Get-EnvValue $keptEnv 'BLUETOOTH_SCANNER' 'on') -ceq 'off' -and (Get-EnvValue $keptEnv 'BLUETOOTH_PYTHON' '') -ieq (Join-Path $Root 'app\runtime\python\python.exe')) "BLUETOOTH_SCANNER=$(Get-EnvValue $keptEnv 'BLUETOOTH_SCANNER' '')"
        Test-That 'nothing half made is left' (-not (Test-Path (Join-Path $Root 'app.new')) -and -not (Test-Path (Join-Path $Root 'data\install-state.json')) -and -not (Test-Path (Join-Path $Root 'data\kept'))) 'leftovers'
        Test-That 'photo, uploaded picture, visitor row and the earlier password are back' ((Test-Path (Join-Path $Root 'app\uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $Root 'app\assets\backgrounds\ci-uploaded.png')) -and (Test-Marker $Root) -and (Get-Login $Root 3000 'systemadmin' 'KIOSK_ADMIN_PASSWORD') -eq '200') 'not back'
    }

    if (Enter-Section 3 'Uninstall with -RemoveData: nothing may be left') {
        $code = Invoke-Ps (Join-Path $pkg 'installer\Uninstall-Kiosk.ps1') @('-InstallDir', $Root, '-RemoveData', '-NonInteractive')
        Test-That '-RemoveData without the typed confirmation is refused (exit 3)' ($code -eq 3 -and (Test-Path (Join-Path $Root 'app'))) "exit $code"
        $code = Invoke-Ps (Join-Path $pkg 'installer\Uninstall-Kiosk.ps1') @('-InstallDir', $Root, '-RemoveData', '-ConfirmDelete', 'DELETE', '-NonInteractive')
        Test-That 'the full uninstall finishes (exit 0)' ($code -eq 0) "exit $code"
        Test-NothingLeft $Root 'after the full uninstall' $false
    }

    if (Enter-Section 3 'A laptop install without a service, with the data moved from the first install') {
        $laptop = 'C:\RPXK2'
        $code = Invoke-Ps (Join-Path $pkg 'installer\Install-Kiosk.ps1') @('-InstallDir', $laptop, '-Role', 'Laptop', '-NoService', '-ImportData', $export, '-NonInteractive')
        Test-That 'the laptop install with the moved data finishes (exit 0)' ($code -eq 0) "exit $code"
        $moved = Get-Contents $laptop
        Test-That 'every compared table, the structure and the photos of the export are on the laptop' ($exported -and $moved -ceq $exported) 'the lines marked = differ from the ones before the export, or could not be read'
        Test-That 'the list of archive files names the folder of the laptop for the file that came along, and the old folder for the other one' (Test-Check $laptop 'archives' 'moved' (Join-Path $work 'USB stick')) 'another folder'
        Test-That 'the moved email opens with the key that came with it' (Test-Check $laptop 'visitor' 'opens') 'it does not open'
        $info2 = Get-Info $laptop
        Test-That 'MySQL runs as a program, no service was made' ($info2.mode -eq 'process' -and -not (Get-Service -Name $ServiceName -ErrorAction SilentlyContinue) -and @(Get-KioskProcesses $laptop @('mysqld.exe')).Count -ge 1) "$($info2.mode)"
        Test-That 'a laptop gets no firewall rule and no shortcuts' (@(Get-NetFirewallRule -Group $FirewallGroup -ErrorAction SilentlyContinue).Count -eq 0 -and -not (Test-Path $StartupLink)) 'made'
        Test-That 'the moved data is there: photo, uploaded picture, visitor row, admin password' ((Test-Path (Join-Path $laptop 'app\uploads\photos\ci-marker.txt')) -and (Test-Path (Join-Path $laptop 'app\assets\backgrounds\ci-uploaded.png')) -and (Test-Marker $laptop) -and (Get-Login $laptop 3000 'systemadmin' 'KIOSK_ADMIN_PASSWORD') -eq '200') 'missing'
        Test-That 'the laptop runs with the kiosk automation off' ((Get-EnvValue (Read-EnvLines (Join-Path $laptop 'app\backend\.env')) 'KIOSK_AUTOMATION' 'on') -eq 'off') 'on'
        # the Wall PC's data had the scanner on with a Python under its own folder: neither key moves with the data
        $laptopEnv = Read-EnvLines (Join-Path $laptop 'app\backend\.env')
        Test-That 'the laptop has the Bluetooth scanner off and its own Python filled in' ((Get-EnvValue $laptopEnv 'BLUETOOTH_SCANNER' 'off') -cne 'on' -and (Get-EnvValue $laptopEnv 'BLUETOOTH_PYTHON' '') -ieq (Join-Path $laptop 'app\runtime\python\python.exe')) "BLUETOOTH_SCANNER=$(Get-EnvValue $laptopEnv 'BLUETOOTH_SCANNER' ''), BLUETOOTH_PYTHON=$(Get-EnvValue $laptopEnv 'BLUETOOTH_PYTHON' '')"
        $code = Invoke-Ps (Join-Path $pkg 'installer\Uninstall-Kiosk.ps1') @('-InstallDir', $laptop, '-RemoveData', '-ConfirmDelete', 'DELETE', '-NonInteractive')
        Test-That 'the laptop uninstall finishes (exit 0)' ($code -eq 0) "exit $code"
        Test-NothingLeft $laptop 'after the laptop uninstall' $false
    }

    if ($mine.Count -eq 0) { throw "part $Part has no section" }
} catch {
    Write-Host "FAIL the test itself stopped: $($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)" -ForegroundColor Red
    $fails++
} finally {
    if ($server) { Stop-Process -Id $server.Id -Force -ErrorAction SilentlyContinue }
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
Write-Host ''
Write-Host "$fails failure(s)"
if ($fails -eq 0) { Write-PartRecord $checks }
exit $fails
# <Jun Kai end>
