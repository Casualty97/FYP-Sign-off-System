# Owner: Role 3, Jun Kai.
# kiosk-status.cmd: what is installed, whether MySQL and the servers run, and what install.cmd added to Windows.
# Changes nothing.
# <Jun Kai start>
. (Join-Path $PSScriptRoot 'KioskCommon.ps1')
$app = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$root = Split-Path $app -Parent
$info = Get-InstallInfo $root
Write-Host ''
Write-Host 'RP Xperience Centre Kiosk status' -ForegroundColor White
if (-not $info) { Write-Bad "no install record in $root\data"; exit 1 }
$version = Read-JsonFile (Join-Path $app 'version.json')
Write-Ok "build $(if ($version) { $version.build } else { $info.build }) in $root ($($info.role)), installed $($info.installedAt), updated $($info.updatedAt)"
if ($version) { Write-Info "Node.js $($version.node), MySQL $($info.mysqlVersion), commit $($version.commit)" }
$unfinished = Get-UnfinishedUpdate $root
if ($unfinished) { Write-Bad "$unfinished.$(if (Test-AppClosed (Join-Path $root 'app')) { ' The kiosk does not start until then' })" }
elseif (Test-AppClosed $app) { Write-Bad 'an update or uninstall is running or stopped half way, and the kiosk is closed: start-kiosk.cmd says what to do' }
if ($info.mode -eq 'service') {
    $state = Get-ServiceState
    if ($state -eq 'Running') { Write-Ok "MySQL service $ServiceName is running (port $($info.mysqlPort))" }
    elseif ($state) { Write-Bad "MySQL service $ServiceName is $state; start-kiosk.cmd starts it" }
    else { Write-Bad "MySQL service $ServiceName is missing: run install.cmd again to repair" }
} elseif (Test-TcpOpen ([int]$info.mysqlPort)) { Write-Ok "MySQL answers on port $($info.mysqlPort) (a program of this user)" }
elseif (-not (Test-Path -LiteralPath (Get-MySqlPaths $root).Mysqld)) { Write-Bad 'the program files of MySQL are missing: run install.cmd again to repair' }
else { Write-Note "MySQL is not running; start-kiosk.cmd starts it" }
$nodes = @(Get-KioskProcesses $root @('node.exe'))
if ($nodes.Count -and (Test-TcpOpen ([int]$info.port))) { Write-Ok "the kiosk servers run ($($nodes.Count) node process(es)); admin page https://localhost:$($info.port)/admin" }
elseif (-not (Test-AppClosed $app)) { Write-Note "the kiosk servers are not running; start them with $app\start-kiosk.cmd" }
# the Bluetooth asset scanner: what backend\.env says, and whether its Python is there
$envValues = Read-EnvLines (Join-Path $app 'backend\.env')
$scannerPython = Get-EnvValue $envValues 'BLUETOOTH_PYTHON' ''
if ((Get-EnvValue $envValues 'BLUETOOTH_SCANNER' 'off') -cne 'on') { Write-Info 'Bluetooth asset scanner: off (install.cmd -Bluetooth on turns it on)' }
elseif ($scannerPython -and (Test-Path -LiteralPath $scannerPython)) {
    $running = @(Get-KioskProcesses $root @('python.exe')).Count
    if ($running) { Write-Ok "Bluetooth asset scanner: on and running, with $scannerPython" }
    else { Write-Note "Bluetooth asset scanner: on, but not running (the servers are stopped, or Bluetooth is off on this PC; the Assets page says which)" }
} else { Write-Bad "Bluetooth asset scanner: on, but its Python was not found ($(if ($scannerPython) { $scannerPython } else { 'BLUETOOTH_PYTHON is empty' })): run install.cmd again to repair" }
foreach ($it in @($info.items)) {
    $there = $true
    switch ($it.type) {
        'firewall' { $there = [bool](Get-NetFirewallRule -Name $it.id -ErrorAction SilentlyContinue) }
        'shortcut' { $there = Test-Path -LiteralPath $it.id }
        'service' { $there = [bool](Get-Service -Name $it.id -ErrorAction SilentlyContinue) }
    }
    if ($there) { Write-Ok $it.text } else { Write-Bad "missing: $($it.text) (install.cmd repairs it)" }
}
$public = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | Where-Object { "$($_.NetworkCategory)" -eq 'Public' })
if ($public.Count -and $info.role -eq 'WallPC') { Write-Note "Windows treats the network `"$($public[0].Name)`" as Public: the firewall rule does not apply there, so tablets cannot connect until it is set to Private" }
$logs = Join-Path $root 'data\logs'
if (Test-Path -LiteralPath $logs) {
    $last = Get-ChildItem -LiteralPath $logs -File | Sort-Object LastWriteTime -Descending | Select-Object -First 1
    if ($last) { Write-Info "Last install log: $($last.FullName)" }
}
exit 0
# <Jun Kai end>
