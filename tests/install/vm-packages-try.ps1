# Owner: Role 3, Jun Kai.
# Only for the test VM, never merged. Installs the older package, saves a photo and one made up visitor, updates with the newer
# package, and says how long the database changes took. For a throwaway runner only: it installs for real.
# <Jun Kai start>
param([Parameter(Mandatory = $true)][string]$Old, [Parameter(Mandatory = $true)][string]$New, [int]$OldBuild = 381, [string]$Root = 'C:\RPXK')
. (Join-Path $PSScriptRoot '..\..\scripts\install\package\KioskCommon.ps1')
$app = Join-Path $Root 'app'
$check = Join-Path $PSScriptRoot 'kiosk-check.js'
$fails = 0
# a login that only lives on this runner, never printed
$env:KIOSK_ADMIN_PASSWORD = 'Aa1!' + [guid]::NewGuid().ToString('N')
function Test-That([string]$Name, [bool]$Ok, $Detail) {
    if ($Ok) { Write-Host "ok   $Name  ($Detail)" } else { Write-Host "FAIL $Name  -> $Detail"; $script:fails++ }
}
function Invoke-Cmd([string]$File, [string[]]$CmdArgs) {
    & $File @CmdArgs 2>&1 | ForEach-Object { Write-Host "     | $_" }
    return $LASTEXITCODE
}
function Invoke-Check([string[]]$CheckArgs) {
    & (Join-Path $app 'runtime\node\node.exe') $check @CheckArgs $app | ForEach-Object { Write-Host "     = $_" }
    return ($LASTEXITCODE -eq 0)
}
function Get-Contents { return @(& (Join-Path $app 'runtime\node\node.exe') $check contents $app) }

$code = Invoke-Cmd (Join-Path $Old 'install.cmd') @('-InstallDir', $Root, '-Role', 'WallPC', '-NonInteractive')
$build = [int](Get-InstallInfo $Root).build
Test-That 'the older package installs' ($code -eq 0 -and $build -eq $OldBuild) "exit $code, build $build"
if ($code -ne 0) { exit 1 }
New-Item -ItemType Directory -Path (Join-Path $app 'uploads\photos') -Force | Out-Null
Set-Content -LiteralPath (Join-Path $app 'uploads\photos\ci-marker.txt') -Value 'visitor photo stand in'
$added = (Invoke-Check @('visitor', 'add')) -and (Invoke-Check @('visitor', 'opens'))
Test-That 'one made up visitor is saved, and the email opens' $added $added
$before = Get-Contents

$clock = [Diagnostics.Stopwatch]::StartNew()
$code = Invoke-Cmd (Join-Path $New 'install.cmd') @('-InstallDir', $Root, '-NonInteractive')
$whole = [Math]::Round($clock.Elapsed.TotalSeconds)
$want = [int](Get-PackageInfo $New).build
$build = [int](Get-InstallInfo $Root).build
Test-That 'the update with the newer package finishes' ($code -eq 0 -and $build -eq $want -and $build -gt $OldBuild) "exit $code, build $build of $want, $whole s in all"

$photo = Test-Path -LiteralPath (Join-Path $app 'uploads\photos\ci-marker.txt')
$opens = Invoke-Check @('visitor', 'opens')
Test-That 'the visitor and the photo are still there, and the email opens' ($photo -and $opens) "photo $photo, email $opens"
$after = Get-Contents
$names = @(@($before) + @($after) | ForEach-Object { ($_ -split ' ')[0] } | Sort-Object -Unique)
$other = @($names | Where-Object { $n = $_; "$($before | Where-Object { ($_ -split ' ')[0] -eq $n })" -cne "$($after | Where-Object { ($_ -split ' ')[0] -eq $n })" })
Write-Host 'before:'; $before | ForEach-Object { Write-Host "     = $_" }
Write-Host 'after:'; $after | ForEach-Object { Write-Host "     = $_" }
Test-That 'only the list of the changes and the structure are different' ($before.Count -gt 5 -and "$other" -eq 'schema_migrations structure') "different: $other"

# the log of an update can lie in the folder of the kiosk or in TEMP
$log = Get-ChildItem (Join-Path $Root 'data\logs'), (Join-Path $env:TEMP 'rp-xperience-kiosk') -Filter 'install-*.log' -ErrorAction SilentlyContinue |
    Where-Object { Select-String -LiteralPath $_.FullName -SimpleMatch 'Switch to the new version' -Quiet } | Sort-Object LastWriteTime | Select-Object -Last 1
Write-Host "the log of the update: $($log.FullName)"
function Get-LineTime([string]$Text) {
    $line = Select-String -LiteralPath $log.FullName -SimpleMatch $Text | Select-Object -Last 1
    return [DateTime]::ParseExact($line.Line.Substring(0, 19), 'yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
}
$from = Get-LineTime 'Settings and database changes of the new version'
$to = Get-LineTime 'Switch to the new version'
$seconds = ($to - $from).TotalSeconds
Test-That 'the database changes take between 180 seconds and 5 minutes' ($seconds -ge 180 -and $seconds -le 300) "$seconds s, from $($from.ToString('HH:mm:ss')) to $($to.ToString('HH:mm:ss'))"

$login = Get-AppDbLogin $app
$cnf = New-ClientCnf $login.User $login.Password $login.Port
try { $row = "$(& (Get-MySqlPaths $Root).Client "--defaults-extra-file=$cnf" '-N' '-B' '-e' "SELECT COUNT(*), DATE_FORMAT(MIN(written_at), '%Y-%m-%d %H:%i:%s'), DATE_FORMAT(MAX(written_at), '%Y-%m-%d %H:%i:%s') FROM $($login.Database).vm_power_test" 2>$null)" -split "`t" } finally { Remove-Item -LiteralPath $cnf -Force -ErrorAction SilentlyContinue }
Test-That '180 rows of the extra change' ($row[0] -eq '180') "$($row -join ' | ')"
$first = [DateTime]::ParseExact($row[1], 'yyyy-MM-dd HH:mm:ss', [Globalization.CultureInfo]::InvariantCulture)
$real = ($first - $from).TotalSeconds
Test-That 'the real changes are done some seconds after the first line' ($real -ge 0 -and $real -lt 120) "$real s"
if ($fails) { Write-Host "$fails check(s) failed"; exit 1 }
Write-Host 'all checks passed'
exit 0
# <Jun Kai end>
