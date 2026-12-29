# Only a try, never merged. Who holds a folder that was just unpacked and used? The real app.zip is unpacked, its own
# Node.js loads the packages with the folder as its current folder, and then the folder is renamed at once.
#   -Mode asis      the runner as it is
#         realtime  the virus scanner of Windows looks at every new file
#         scan      a scan of the folder runs while it is renamed
#         slow      other programs keep the disk busy
#         slowscan  both, with the scanner on
param([Parameter(Mandatory = $true)][string]$Package, [string]$Mode = 'asis', [int]$Rounds = 6)
$ErrorActionPreference = 'Continue'
Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'who-holds.cs')))
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$root = 'C:\RPXK'
$new = Join-Path $root 'app.new'
$app = Join-Path $root 'app'
function Get-Name([int]$Id) { $p = Get-Process -Id $Id -ErrorAction SilentlyContinue; if ($p) { return "$($p.ProcessName) ($Id, $($p.Description))" }; return "ended ($Id)" }

"PowerShell $($PSVersionTable.PSVersion), mode $Mode"
if ($Mode -in 'realtime', 'slowscan', 'scan') {
    'Defender is switched on for this try'
    $p = Get-MpPreference
    if ($p.ExclusionPath) { Remove-MpPreference -ExclusionPath $p.ExclusionPath }
    if ($p.ExclusionProcess) { Remove-MpPreference -ExclusionProcess $p.ExclusionProcess }
    if ($p.ExclusionExtension) { Remove-MpPreference -ExclusionExtension $p.ExclusionExtension }
    Set-MpPreference -DisableRealtimeMonitoring $(if ($Mode -eq 'scan') { $true } else { $false }) -DisableIOAVProtection $false -DisableArchiveScanning $false -DisableBehaviorMonitoring $false
    Start-Sleep -Seconds 10
}
Get-MpComputerStatus -ErrorAction SilentlyContinue | Format-List AMRunningMode, AMServiceEnabled, AntivirusEnabled, RealTimeProtectionEnabled, OnAccessProtectionEnabled, IoavProtectionEnabled, BehaviorMonitorEnabled, AntivirusSignatureLastUpdated | Out-String -Width 200
Get-MpPreference -ErrorAction SilentlyContinue | Format-List DisableRealtimeMonitoring, ExclusionPath, ExclusionProcess, ScanAvgCPULoadFactor | Out-String -Width 200
'file filters of Windows:'; fltmc.exe filters
Get-Service WSearch, WinDefend, Sense, SysMain, PcaSvc -ErrorAction SilentlyContinue | ForEach-Object { "service $($_.Name) $($_.Status) $($_.StartType)" }

$load = @()
if ($Mode -like 'slow*') {
    foreach ($i in 1..6) {
        $to = "C:\busy$i"
        $script = "while (`$true) { [void][IO.Directory]::CreateDirectory('$to'); & '$tar' -xf '$Package\payload\app.zip' -C '$to'; [IO.Directory]::Delete('$to', `$true) }"
        $load += Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))) -WindowStyle Hidden -PassThru
    }
    Start-Sleep -Seconds 5
}
$held = 0
foreach ($round in 1..$Rounds) {
    if (Test-Path $root) { & cmd.exe /d /c "rd /s /q $root" }
    [void][IO.Directory]::CreateDirectory($new)
    $clock = [Diagnostics.Stopwatch]::StartNew()
    & $tar -xf (Join-Path $Package 'payload\app.zip') -C $new
    $unpacked = $clock.Elapsed.TotalSeconds
    $scan = $null
    if ($Mode -eq 'scan') {
        $scanClock = [Diagnostics.Stopwatch]::StartNew()
        $scan = Start-Process -FilePath (Join-Path $env:ProgramFiles 'Windows Defender\MpCmdRun.exe') -ArgumentList '-Scan', '-ScanType', '3', '-File', $new, '-DisableRemediation' -WindowStyle Hidden -PassThru
        [void]$scan.Handle
        Start-Sleep -Milliseconds (700 * $round)
    }
    $clock.Restart()
    Push-Location $new
    & (Join-Path $new 'runtime\node\node.exe') -e "for (const n of ['mysql2/promise','bcrypt','sharp','express','nodemailer','dotenv','@xenova/transformers']) { try { require(n); } catch (e) { console.log(n, e.code || e.message); } }"
    Pop-Location
    $loaded = $clock.Elapsed.TotalSeconds
    $clock.Restart()
    $tries = 0; $first = ''
    while ($true) {
        $tries++
        try { [IO.Directory]::Move($new, $app); break } catch { $text = $_.Exception.InnerException.Message }
        if ($tries -eq 1) { $held++; $first = $text }
        if ($tries -le 3 -or $tries % 20 -eq 0) {
            $look = [Diagnostics.Stopwatch]::StartNew()
            $who = @([WhoHolds]::In($new, 60000))
            "  try $tries after $([Math]::Round($clock.Elapsed.TotalSeconds, 2)) s refused: $text"
            "    looked at $([WhoHolds]::Asked) in $($look.ElapsedMilliseconds) ms, $([WhoHolds]::Refused) could not be asked $([WhoHolds]::LastError), open: $($who.Count)"
            foreach ($w in @($who | Select-Object -First 6)) { $id, $path = $w -split '\|', 2; "    $(Get-Name $id) has $path" }
        }
        if ($clock.Elapsed.TotalSeconds -gt 240) { '  still refused after 240 s'; break }
        Start-Sleep -Milliseconds 250
    }
    "round $round of $Mode`: unpacked in $([Math]::Round($unpacked, 1)) s, packages loaded in $([Math]::Round($loaded, 1)) s, renamed after $([Math]::Round($clock.Elapsed.TotalSeconds, 2)) s and $tries tries"
    if ($scan) { [void]$scan.WaitForExit(600000); "  the scan took $([Math]::Round($scanClock.Elapsed.TotalSeconds, 1)) s in all, exit $($scan.ExitCode)" }
}
$load | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
"RESULT $Mode`: the first try was refused in $held of $Rounds rounds"

# how long does each way of asking take, and does it find a file and a current folder that are really held?
$here = $(if (Test-Path $app) { $app } else { $new })
$all = @([IO.Directory]::GetFiles($here, '*', 'AllDirectories'))
$open = [IO.File]::Open($all[[int]($all.Count / 2)], 'Open', 'Read', 'ReadWrite, Delete')
$stand = Start-Process -FilePath "$env:SystemRoot\System32\ping.exe" -ArgumentList '-n 300 127.0.0.1' -WorkingDirectory (Join-Path $here 'backend') -WindowStyle Hidden -PassThru
Start-Sleep -Seconds 1
$look = [Diagnostics.Stopwatch]::StartNew()
$who = @([WhoHolds]::In($here, 60000))
"list of Windows: $($all.Count) files, $([WhoHolds]::Asked) asked in $($look.ElapsedMilliseconds) ms, whole $([WhoHolds]::Whole), $([WhoHolds]::Refused) refused; I am $PID, the other one is $($stand.Id): $($who -join '  ')"
$look.Restart()
$who = @([WhoHolds]::ByRestartManager($all))
"Restart Manager: $($all.Count) files in $($look.ElapsedMilliseconds) ms: $($who -join '  ')"
$open.Dispose(); Stop-Process -Id $stand.Id -Force
exit 0
