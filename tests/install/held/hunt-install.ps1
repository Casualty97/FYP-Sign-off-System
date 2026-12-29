# Only a try, never merged. The real new install, again and again. Each time Windows refuses a rename, the programs that have
# something open in the folder are listed. Beside it another process looks all the time at who opens the programs of app.new.
param([Parameter(Mandatory = $true)][string]$Package, [int]$Busy = 0, [int]$Minutes = 14)
$ErrorActionPreference = 'Continue'
$cs = Join-Path $PSScriptRoot 'who-holds.cs'
$common = Join-Path $Package 'installer\KioskCommon.ps1'
$text = [IO.File]::ReadAllText($common)
$from = 'try { [IO.Directory]::Move($From, $To); return } catch { $last = $_.Exception.Message }'
if (-not $text.Contains($from)) { throw 'the line of the rename is not there' }
$to = 'try { [IO.Directory]::Move($From, $To); if ($try -gt 1) { Write-Host "HELD free after $try tries: $From" }; return } catch { $last = $_.Exception.Message }' + "`r`n" +
    "        try { Add-Type -TypeDefinition ([IO.File]::ReadAllText('$cs')) } catch { }`r`n" +
    '        Write-Host "HELD try $try of $From at $([DateTime]::UtcNow.ToString(''HH:mm:ss.fff'')): $last"; foreach ($w in @([WhoHolds]::Quick($From))) { $id, $path = $w -split ''\|'', 2; $p = Get-Process -Id $id -ErrorAction SilentlyContinue; Write-Host "HELD     $($p.ProcessName) ($id) $path" }; Write-Host "HELD     asked $([WhoHolds]::Asked), refused $([WhoHolds]::Refused) $([WhoHolds]::LastError)"'
[IO.File]::WriteAllText($common, $text.Replace($from, $to))
$sums = Join-Path $Package 'checksums.sha256'
$hash = (Get-FileHash -LiteralPath $common -Algorithm SHA256).Hash.ToLower()
$lines = foreach ($l in [IO.File]::ReadAllLines($sums)) { if ($l -match '^[0-9a-f]{64}\s+\*?installer/KioskCommon\.ps1$') { "$hash  installer/KioskCommon.ps1" } else { $l } }
[IO.File]::WriteAllText($sums, ($lines -join "`r`n") + "`r`n")

# who opens the programs of the new folder, also when no rename is refused
$watch = @"
Add-Type -TypeDefinition ([IO.File]::ReadAllText('$cs'))
`$seen = @{}
while (-not [IO.File]::Exists('C:\watch-stop.txt')) {
    foreach (`$f in 'C:\RPXK\app.new\runtime\node\node.exe', 'C:\RPXK\app.new\runtime\python\python.exe', 'C:\RPXK\app.new\node_modules\bcrypt\prebuilds\win32-x64\bcrypt.node', 'C:\RPXK\app.new', 'C:\RPXK\app.new\package.json') {
        if (-not [IO.File]::Exists(`$f) -and -not [IO.Directory]::Exists(`$f)) { continue }
        foreach (`$id in [WhoHolds]::Of(`$f)) {
            if (`$id -eq `$PID) { continue }
            `$n = (Get-Process -Id `$id -ErrorAction SilentlyContinue).ProcessName
            `$k = "`$n `$id `$f"
            if (-not `$seen[`$k]) { `$seen[`$k] = @(0, [DateTime]::UtcNow, 0) }
            `$seen[`$k][0]++; `$seen[`$k][2] = [DateTime]::UtcNow
        }
    }
    Start-Sleep -Milliseconds 15
}
[IO.File]::WriteAllLines('C:\watch.txt', @(`$seen.GetEnumerator() | Sort-Object { `$_.Value[1] } | ForEach-Object { "`$(`$_.Value[1].ToString('HH:mm:ss.fff')) for `$([Math]::Round((`$_.Value[2] - `$_.Value[1]).TotalSeconds, 2)) s, seen `$(`$_.Value[0]) times: `$(`$_.Key)" }))
"@
$watcher = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($watch))) -WindowStyle Hidden -PassThru
$load = foreach ($i in 1..6) {
    if ($i -gt $Busy) { continue }
    $dir = "C:\busy$i"
    $script = "while (`$true) { [void][IO.Directory]::CreateDirectory('$dir'); & '$env:SystemRoot\System32\tar.exe' -xf '$Package\payload\app.zip' -C '$dir'; [IO.Directory]::Delete('$dir', `$true) }"
    Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))) -WindowStyle Hidden -PassThru
}
$env:KIOSK_ADMIN_PASSWORD = 'Aa1!' + [guid]::NewGuid().ToString('N') # only for this run, never printed
$clock = [Diagnostics.Stopwatch]::StartNew()
$rounds = 0; $refused = 0; $failed = 0
while ($clock.Elapsed.TotalMinutes -lt $Minutes) {
    $rounds++
    $start = $clock.Elapsed.TotalSeconds
    $said = @(& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Package 'installer\Install-Kiosk.ps1') -InstallDir 'C:\RPXK' -Role WallPC -NonInteractive -NoStart 2>&1 | ForEach-Object { "$_" })
    $code = $LASTEXITCODE
    $held = @($said | Where-Object { $_ -like 'HELD*' })
    if ($held.Count) { $refused++ }
    if ($code -ne 0) { $failed++ }
    "round $rounds`: exit $code after $([Math]::Round($clock.Elapsed.TotalSeconds - $start)) s, lines about a held folder: $($held.Count)"
    $held | ForEach-Object { "  $_" }
    if ($code -ne 0) { $said | Select-Object -Last 12 | Where-Object { $_ -notmatch 'passw|secret|token|[a-z_-]key|user' } | ForEach-Object { "    | $_" } }
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Package 'installer\Uninstall-Kiosk.ps1') -InstallDir 'C:\RPXK' -RemoveData -ConfirmDelete DELETE -NonInteractive 2>&1 | Out-Null
    if (Test-Path 'C:\RPXK') { '  the uninstall left the folder'; & cmd.exe /d /c 'rd /s /q C:\RPXK' }
}
$load | ForEach-Object { Stop-Process -Id $_.Id -Force -ErrorAction SilentlyContinue }
[IO.File]::WriteAllText('C:\watch-stop.txt', 'x')
[void]$watcher.WaitForExit(60000)
"RESULT busy $Busy`: $rounds installs, a rename was refused in $refused of them, $failed failed"
'who had the programs of the new folder open:'
if (Test-Path C:\watch.txt) { $w = @(Get-Content C:\watch.txt); $w | Where-Object { $_ -notmatch ': (tar|node) ' } | Select-Object -First 80; "and $(@($w | Where-Object { $_ -match ': (tar|node) ' }).Count) lines about tar and node" }
exit 0
