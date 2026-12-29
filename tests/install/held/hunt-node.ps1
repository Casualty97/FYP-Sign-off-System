# Only a try, never merged. A folder with a new node.exe (other bytes each time), the program is started once and ends, and then
# the folder is renamed as the installer does. Only after a refusal Windows is asked who has node.exe open. One process does it
# all, so the question can never be the reason of a refusal. Nothing is deleted, so the number of rounds has a limit.
param([Parameter(Mandatory = $true)][string]$Package, [int]$Busy = 0, [int]$Minutes = 7, [int]$Rounds = 70, [string]$Start = 'yes')
$ErrorActionPreference = 'Continue'
Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'who-holds.cs')))
$tar = "$env:SystemRoot\System32\tar.exe"
[void][IO.Directory]::CreateDirectory('C:\node0')
& $tar -xf "$Package\payload\app.zip" -C C:\node0
$node = 'C:\node0\runtime\node\node.exe'
"node.exe: $((Get-Item $node).Length) bytes"
# a busy disk: the same package unpacked over itself, again and again
$load = foreach ($i in 1..8) {
    if ($i -gt $Busy) { continue }
    $dir = "C:\busy$i"
    [void][IO.Directory]::CreateDirectory($dir)
    $script = "while (`$true) { & '$tar' -xf '$Package\payload\app.zip' -C '$dir' }"
    Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))) -WindowStyle Hidden -PassThru
}
$clock = [Diagnostics.Stopwatch]::StartNew(); $done = 0; $refused = 0; $sum = @{}
while ($clock.Elapsed.TotalMinutes -lt $Minutes -and $done -lt $Rounds) {
    $done++
    $f = "C:\try\$done"; [void][IO.Directory]::CreateDirectory("$f\runtime")
    [IO.File]::Copy($node, "$f\runtime\node.exe")
    $s = [IO.File]::Open("$f\runtime\node.exe", 'Append'); $b = [Text.Encoding]::ASCII.GetBytes([guid]::NewGuid().ToString()); $s.Write($b, 0, $b.Length); $s.Dispose()
    [IO.File]::WriteAllText("$f\package.json", '{}')
    $t = [Diagnostics.Stopwatch]::StartNew()
    if ($Start -eq 'yes') { & "$f\runtime\node.exe" -e '0' }
    $ran = [Math]::Round($t.Elapsed.TotalSeconds, 2)
    $t.Restart(); $tries = 0; $seen = @{}; $nobody = 0; $why = ''
    while ($t.Elapsed.TotalSeconds -lt 60) {
        $tries++
        try { [IO.Directory]::Move($f, "$f.moved"); break } catch { $why = $_.Exception.GetBaseException().Message }
        $ids = @([WhoHolds]::Of("$f\runtime\node.exe") | Where-Object { $_ -ne $PID })
        if (-not $ids.Count) { $nobody++ }
        foreach ($id in $ids) { $n = "$((Get-Process -Id $id -ErrorAction SilentlyContinue).ProcessName) ($id)"; $seen[$n] = 1 + $seen[$n] }
        Start-Sleep -Milliseconds 50
    }
    if ($tries -gt 1) {
        $refused++
        foreach ($n in $seen.Keys) { $sum[$n] = 1 + $sum[$n] }
        "round $done`: the program ran $ran s, refused $($tries - 1) times until $([Math]::Round($t.Elapsed.TotalSeconds, 2)) s ($why); node.exe open in: $(($seen.GetEnumerator() | ForEach-Object { "$($_.Key) $($_.Value) times" }) -join ', '); nobody seen $nobody times"
    }
}
"RESULT busy $Busy, started $Start`: $done rounds, refused in $refused"
$sum.GetEnumerator() | ForEach-Object { "RESULT   $($_.Key) had node.exe open in $($_.Value) of them" }
$ids = @($sum.Keys | ForEach-Object { if ($_ -match '\((\d+)\)$') { $Matches[1] } })
foreach ($id in $ids) { Get-CimInstance Win32_Process -Filter "ProcessId = $id" | ForEach-Object { "WHO $($_.Name) $($_.ProcessId), started by $($_.ParentProcessId), path $($_.ExecutablePath)" } }
$load | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
exit 0
