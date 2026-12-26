# Owner: Role 3, Jun Kai.
# Run by start-kiosk.cmd before the servers: makes sure this install's own MySQL answers (the service, or mysqld as
# a hidden program of this user). Exit code 0 when it answers, 1 when it cannot be started, 2 when it does not answer yet: the
# servers wait for it themselves, so after a power cut the kiosk opens without a person, however long MySQL repairs its files.
# While an update works, or has to be taken back, it leaves MySQL alone: the kiosk does not start then, and the stop sign in
# the place of startAll.js says why.
# <Jun Kai start>
. (Join-Path $PSScriptRoot 'KioskCommon.ps1')
$app = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$root = Split-Path $app -Parent
$info = Get-InstallInfo $root
if (-not $info) { Write-Host "No install record in $root\data: start the kiosk from a folder made by install.cmd."; exit 1 }
if ((Test-AppClosed $app) -and ((Test-UpdateRunning $root) -or (Get-UnfinishedUpdate $root) -or -not (Test-Path -LiteralPath (Get-MySqlPaths $root).Mysqld))) { exit 0 }
$port = [int]$info.mysqlPort
if (Test-TcpOpen $port) { exit 0 }
Write-Host "Starting the kiosk's MySQL (port $port)..."
if (Start-KioskMySql $root $port $info.mode) { exit 0 }
Write-Host "MySQL does not answer yet. The kiosk starts now and opens by itself as soon as MySQL answers. When that takes longer than"
if ($info.mode -eq 'service') { Write-Host "10 minutes, look into $root\mysql-data\mysqld.err (administrators), or Services (services.msc, $ServiceName)." }
else { Write-Host "10 minutes, look into $root\mysql-data\mysqld.err." }
exit 2
# <Jun Kai end>
