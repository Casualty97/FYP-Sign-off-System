# Only a try, never merged. The real installer with the new scripts, in two cases that the normal checks do not have.
#   forever: a program never lets go of app.new. The install gives up, names it and says what is left. After that a run finishes
#   kill:    an update waits for app.new between its two renames, and the PC goes off then. The next run finishes the update
param([Parameter(Mandatory = $true)][string]$Package, [ValidateSet('forever', 'kill')][string]$Case)
$ErrorActionPreference = 'Continue'
$root = 'C:\RPXK'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
function Hash([string]$File) { return (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLower() }
function Seal([string]$To) {
    $lines = foreach ($l in [IO.File]::ReadAllLines((Join-Path $To 'checksums.sha256'))) {
        if ($l -match '^[0-9a-f]{64}\s+\*?((installer/.*\.ps1)|version\.json)$') { "$(Hash (Join-Path $To $Matches[1]))  $($Matches[1])" } else { $l }
    }
    [IO.File]::WriteAllText((Join-Path $To 'checksums.sha256'), (($lines -join "`r`n") + "`r`n"))
}
foreach ($f in Get-ChildItem (Join-Path $Package 'installer') -Filter *.ps1) { $new = Join-Path $repo "scripts\install\package\$($f.Name)"; if (Test-Path $new) { Copy-Item $new $f.FullName -Force } }
Seal $Package
$env:KIOSK_ADMIN_PASSWORD = 'Aa1!' + [guid]::NewGuid().ToString('N') # only for this run, never printed
function Hold([string]$File, [string]$Since) {
    $code = "while (-not [IO.File]::Exists('$Since')) { Start-Sleep -Milliseconds 50 }; `$s = [IO.File]::Open('$File', 'Open', 'Read', 'ReadWrite, Delete'); Start-Sleep -Seconds 3000"
    return (Start-Process powershell.exe -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($code))) -WindowStyle Hidden -PassThru)
}
function Say([string]$Line) { if ($Line -match 'passw|secret|token|[a-z_-]key|user') { $Line = '[withheld]' }; "$([DateTime]::UtcNow.ToString('HH:mm:ss')) | $Line" }
function Install([string]$From, [string[]]$More) {
    & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $From 'installer\Install-Kiosk.ps1') -InstallDir $root -NonInteractive @More 2>&1 | ForEach-Object { Say "$_" } | Out-Host
    return $LASTEXITCODE
}
if ($Case -eq 'forever') {
    $h = Hold "$root\app.new\package.json" "$root\app.new\backend\.env"
    $code = Install $Package @('-Role', 'WallPC')
    "RESULT 1: exit $code; the holder is $($h.Id); left: $(@(Get-ChildItem $root -Recurse -File -ErrorAction SilentlyContinue | Select-Object -First 5 | ForEach-Object { $_.FullName.Substring($root.Length) }) -join ', ')"
    Stop-Process -Id $h.Id -Force; Start-Sleep -Seconds 2
    Get-ChildItem $root -Recurse -ErrorAction SilentlyContinue | Select-Object -First 8 | ForEach-Object { "left: $($_.FullName)" }
    Move-Item "$root\app.new" 'C:\put-away' # what the message asks for
    $code = Install $Package @('-Role', 'WallPC')
    "RESULT 2: exit $code; app there: $(Test-Path "$root\app\version.json"), app.new there: $(Test-Path "$root\app.new")"
} else {
    $code = Install $Package @('-Role', 'WallPC')
    [IO.File]::WriteAllText("$root\app\uploads\mine.txt", 'own'); $before = Hash "$root\app\backend\.env"
    "RESULT 1: exit $code, build $((Get-Content "$root\app\version.json" -Raw | ConvertFrom-Json).build)"
    $newer = "$Package-newer"; Copy-Item $Package $newer -Recurse
    $v = Get-Content "$newer\version.json" -Raw | ConvertFrom-Json; $v.build = [int]$v.build + 1
    [IO.File]::WriteAllText("$newer\version.json", ($v | ConvertTo-Json -Depth 4)); Seal $newer
    $h = Hold "$root\app.new\package.json" "$root\app.new\backend\.env"
    $p = Start-Process powershell.exe -ArgumentList '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', "$newer\installer\Install-Kiosk.ps1", '-InstallDir', $root, '-NonInteractive' -WindowStyle Hidden -PassThru
    $clock = [Diagnostics.Stopwatch]::StartNew(); $line = $null
    while (-not $line -and $clock.Elapsed.TotalMinutes -lt 12 -and -not $p.HasExited) { Start-Sleep -Milliseconds 500; $line = Get-ChildItem "$root\data\logs", "$env:TEMP\rp-xperience-kiosk" -Filter *.log -ErrorAction SilentlyContinue | Select-String -SimpleMatch 'waiting until' | Select-Object -First 1 }
    Start-Sleep -Seconds 5
    & taskkill.exe /f /t /pid $p.Id | Out-Null; Get-Process mysqld, node -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Say "$($line.Line)"
    "killed in the wait. Folders: $((Get-ChildItem $root -Directory | ForEach-Object { $_.Name }) -join ', '); the settings are in: $(@('app', 'app.old', 'app.new') | Where-Object { Test-Path "$root\$_\backend\.env" })"
    Stop-Process -Id $h.Id -Force; Start-Sleep -Seconds 2
    $code = Install $newer @()
    "RESULT 2: exit $code, build $((Get-Content "$root\app\version.json" -Raw | ConvertFrom-Json).build) of $($v.build), own file there: $(Test-Path "$root\app\uploads\mine.txt"), same settings file: $((Hash "$root\app\backend\.env") -eq $before), folders: $((Get-ChildItem $root -Directory | ForEach-Object { $_.Name }) -join ', ')"
}
exit 0
