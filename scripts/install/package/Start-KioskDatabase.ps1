# Owner: Role 3, Jun Kai.
# Run by start-kiosk.cmd before the servers: makes sure this install's own MySQL answers (the service, or mysqld as
# a hidden program of this user). Exit code 0 when it answers. After an update that a power cut stopped half way it says
# so and ends with 1, because the servers would start without their settings or on a half changed database.
# <Jun Kai start>
. (Join-Path $PSScriptRoot 'KioskCommon.ps1')
$app = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$root = Split-Path $app -Parent
$info = Get-InstallInfo $root
if (-not $info) { Write-Host "No install record in $root\data: start the kiosk from a folder made by install.cmd."; exit 1 }
$unfinished = Get-UnfinishedUpdate $root
if ($unfinished) {
    Write-Host "The kiosk was not started: $unfinished."
    Write-Host "Run $app\update.cmd, or install.cmd of a kiosk package: it repairs this first. Nothing is lost, and no visitor can sign off until then."
    exit 1
}
$port = [int]$info.mysqlPort
if (Test-TcpOpen $port) { exit 0 }
Write-Host "Starting the kiosk's MySQL (port $port)..."
if (Start-KioskMySql $root $port $info.mode) { exit 0 }
if ($info.mode -eq 'service') { Write-Host "The service $ServiceName did not start. See $root\mysql-data\mysqld.err (administrators), or Services (services.msc)." }
else { Write-Host "MySQL did not start. See $root\mysql-data\mysqld.err." }
exit 1
# <Jun Kai end>
