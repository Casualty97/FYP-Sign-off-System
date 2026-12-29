# Only a try, never merged. As hunt.ps1 in the mode slow, but nothing looks at the folder while it is renamed: Windows is only asked
# after a refusal, first about the programs and libraries that Node.js had loaded (some milliseconds), then about every file.
# It also says how long each rename call took. Nothing is deleted, so it stops when the disk gets full.
param([Parameter(Mandatory = $true)][string]$Package, [int]$Minutes = 18, [int]$Busy = 6)
$ErrorActionPreference = 'Continue'
Add-Type -TypeDefinition ([IO.File]::ReadAllText((Join-Path $PSScriptRoot 'who-holds.cs')))
$tar = Join-Path $env:SystemRoot 'System32\tar.exe'
function Get-Name([int]$Id) { $p = Get-Process -Id $Id -ErrorAction SilentlyContinue; if ($p) { return "$($p.ProcessName) ($Id)" }; return "ended ($Id)" }
$load = foreach ($i in 1..8) {
    if ($i -gt $Busy) { continue }
    $to = "C:\busy$i"
    [void][IO.Directory]::CreateDirectory($to)
    $script = "while (`$true) { & '$tar' -xf '$Package\payload\app.zip' -C '$to' }"
    Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))) -WindowStyle Hidden -PassThru
}
$all = [Diagnostics.Stopwatch]::StartNew(); $round = 0; $held = 0; $names = @{}
while ($all.Elapsed.TotalMinutes -lt $Minutes -and (Get-PSDrive C).Free -gt 5GB) {
    $round++
    $new = "C:\RPXK\$round\app.new"; $app = "C:\RPXK\$round\app"
    [void][IO.Directory]::CreateDirectory($new)
    $clock = [Diagnostics.Stopwatch]::StartNew()
    & $tar -xf (Join-Path $Package 'payload\app.zip') -C $new
    $unpacked = [Math]::Round($clock.Elapsed.TotalSeconds, 1)
    $loadable = @([IO.Directory]::GetFiles($new, '*', 'AllDirectories') | Where-Object { $_ -match '\.(exe|dll|node)$' -and $_ -notmatch '\\python\\' })
    $clock.Restart()
    Push-Location $new
    & (Join-Path $new 'runtime\node\node.exe') -e "for (const n of ['mysql2/promise','bcrypt','sharp','express','nodemailer','dotenv','@xenova/transformers']) { try { require(n); } catch (e) { console.log(n, e.code || e.message); } }"
    Pop-Location
    $loaded = [Math]::Round($clock.Elapsed.TotalSeconds, 1)
    $clock.Restart()
    $tries = 0
    while ($clock.Elapsed.TotalSeconds -lt 120) {
        $tries++
        $call = [Diagnostics.Stopwatch]::StartNew()
        try { [IO.Directory]::Move($new, $app); $took = $call.ElapsedMilliseconds; break } catch { $text = $_.Exception.GetBaseException().Message; $took = $call.ElapsedMilliseconds }
        $at = [DateTime]::UtcNow.ToString('HH:mm:ss.fff')
        $first = @(foreach ($f in $loadable) { foreach ($id in [WhoHolds]::Of($f)) { "$(Get-Name $id) has $f" } })
        $ms = $call.ElapsedMilliseconds - $took
        $rest = @([WhoHolds]::Quick($new) | ForEach-Object { $id, $path = $_ -split '\|', 2; "$(Get-Name $id) has $path" })
        "  round $round try $tries at $at`: the call took $took ms, $text"
        "    $($loadable.Count) programs and libraries asked in $ms ms: $(@($first | Select-Object -First 6) -join '; ')"
        "    every file: $(@($rest | Select-Object -First 6) -join '; ') (asked $([WhoHolds]::Asked), refused $([WhoHolds]::Refused) $([WhoHolds]::LastError))"
        foreach ($n in @(@($first) + @($rest) | ForEach-Object { ($_ -split ' has ')[0] } | Sort-Object -Unique)) { $names[$n] = 1 + $names[$n] }
        Start-Sleep -Milliseconds 100
    }
    if ($tries -gt 1) { $held++ }
    "round $round`: unpacked in $unpacked s, packages loaded in $loaded s, renamed after $([Math]::Round($clock.Elapsed.TotalSeconds, 2)) s and $tries tries, the last call took $took ms"
}
"RESULT clean: the first try was refused in $held of $round rounds"
$names.GetEnumerator() | ForEach-Object { "RESULT   seen $($_.Value) times after a refusal: $($_.Key)" }
Get-CimInstance Win32_Process -Filter "Name LIKE 'provj%'" | ForEach-Object { "WHO $($_.Name) $($_.ProcessId), started by $($_.ParentProcessId), path $($_.ExecutablePath)" }
$load | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
exit 0
