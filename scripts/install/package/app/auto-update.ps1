# Opt-in scheduled updates for installed RP Xperience Centre Windows PCs.
[CmdletBinding(DefaultParameterSetName = 'Enable')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Enable')]
    [ValidatePattern('^(?:[01][0-9]|2[0-3]):[0-5][0-9]$')]
    [string]$At,
    [Parameter(Mandatory, ParameterSetName = 'Disable')][switch]$Disable,
    [Parameter(Mandatory, ParameterSetName = 'Run')][switch]$Run
)

. (Join-Path $PSScriptRoot 'scripts\install\package\KioskCommon.ps1')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$powerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$repo = 'Casualty97/FYP-Sign-off-System'
$source = "https://github.com/$repo/releases/latest/download/rp-xperience-kiosk-windows-x64.zip"

if (-not (Test-Admin)) { throw 'Run this script from Windows PowerShell as administrator.' }
$installed = Get-InstallInfo $root
if (-not $installed -or $installed.kept -or [int]$installed.build -le 0) {
    throw 'This script must be run from the app folder of an installed kiosk.'
}

if ($Disable) {
    Remove-KioskAutoUpdateTask $root
    Write-Host 'Automatic kiosk updates disabled.'
    exit 0
}

if ($installed.source -and $installed.source -cne $source) {
    throw 'Automatic updates require an installation from the official GitHub release or its offline ZIP.'
}

if (-not $Run) {
    $time = [DateTime]::ParseExact($At, 'HH:mm', [Globalization.CultureInfo]::InvariantCulture)
    $action = New-ScheduledTaskAction -Execute $powerShell -Argument ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -Run')
    $trigger = New-ScheduledTaskTrigger -Daily -At $time
    # The app starts in the logged-in kiosk session after a successful update.
    $principal = New-ScheduledTaskPrincipal -UserId (Get-UserSid) -LogonType Interactive -RunLevel Highest
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
    Register-ScheduledTask -TaskName (Get-KioskAutoUpdateTaskName $root) -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Check for a newer RP Xperience Centre Kiosk release after hours.' -Force | Out-Null
    Write-Host "Automatic updates enabled daily at $At (local time) while this Windows account is signed in."
    exit 0
}

# Compare the small GitHub release record before downloading the Windows package.
$release = Invoke-RestMethod -Uri "https://api.github.com/repos/$repo/releases/latest" -TimeoutSec 30
if ($release.tag_name -notmatch '^build-([1-9][0-9]*)-[0-9a-f]{7,}$') {
    throw 'The latest release does not have a recognised kiosk build tag.'
}
if ([long]$Matches[1] -le [long]$installed.build) {
    Write-Host 'The installed kiosk is already up to date.'
    exit 0
}

# The installer replaces app, so run the downloader from a temporary copy.
$work = Join-Path $env:TEMP ('rpk-auto-update-' + [Guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $work | Out-Null
try {
    $downloader = Join-Path $work 'get-kiosk.ps1'
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'scripts\install\get-kiosk.ps1') -Destination $downloader
    Push-Location -LiteralPath $work
    try {
        & $powerShell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $downloader -From $source -InstallDir $root -Update -OnlyNewer -NonInteractive
        $code = $LASTEXITCODE
    } finally { Pop-Location }
} finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
exit $code
