# Owner: Role 3, Jun Kai.
# Tests what the installer does when a program holds a folder that it has to rename (Move-Folder in KioskCommon.ps1), with real
# programs on made up folders in the temp folder. Nothing is installed. Run: powershell -File tests\install\held-folder.test.ps1
# <Jun Kai start>
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '..\..\scripts\install\package\KioskCommon.ps1')
$work = Join-Path ([IO.Path]::GetTempPath()) ('rpk-held-' + [guid]::NewGuid().ToString('N'))
$fails = 0
$started = @()
$said = New-Object Collections.ArrayList
foreach ($n in @('Write-Info', 'Write-Note')) { Set-Item "function:$n" { param($Text) [void]$said.Add("$Text") } }
function Test-That([string]$Name, [bool]$Ok, [string]$Detail) {
    if ($Ok) { Write-Host "ok   $Name  ($Detail)" } else { Write-Host "FAIL $Name  -> $Detail"; $script:fails++ }
}
function New-Folder {
    $script:from = Join-Path $work ([guid]::NewGuid().ToString('N'))
    $script:to = "$from.moved"
    foreach ($sub in 'backend\data', 'empty') { [void][IO.Directory]::CreateDirectory((Join-Path $from $sub)) }
    foreach ($file in 'package.json', 'backend\data\one.txt') { [IO.File]::WriteAllText((Join-Path $from $file), 'x') }
    $said.Clear()
}
function Start-Program([string]$File, [string]$Arguments, [string]$Folder = $work) {
    $p = Start-Process -FilePath $File -ArgumentList $Arguments -WorkingDirectory $Folder -WindowStyle Hidden -PassThru
    $script:started += $p
    return $p
}
# another program that has the file open for some seconds. It says so with a file, because its start takes a moment
function Start-Holder([string]$File, [int]$Seconds) {
    $ready = Join-Path $work ([guid]::NewGuid().ToString('N'))
    $p = Start-Program 'powershell.exe' "-NoProfile -Command `"`$f = [IO.File]::Open('$File', 'Open', 'Read', 'ReadWrite, Delete'); [IO.File]::WriteAllText('$ready', 'x'); Start-Sleep -Seconds $Seconds`""
    for ($i = 0; $i -lt 300 -and -not [IO.File]::Exists($ready); $i++) { Start-Sleep -Milliseconds 100 }
    return $p
}
function Invoke-Move([scriptblock]$Between, [switch]$Used) {
    $script:clock = [Diagnostics.Stopwatch]::StartNew()
    try { Move-Folder $from $to $Between -Used:$Used; $end = 'moved' } catch { $end = $_.Exception.Message }
    $script:seconds = [Math]::Round($clock.Elapsed.TotalSeconds, 1)
    return $end
}
function Test-Moved { return ([IO.File]::Exists((Join-Path $to 'backend\data\one.txt')) -and -not [IO.Directory]::Exists($from)) }
function Test-Stayed { return ([IO.File]::Exists((Join-Path $from 'backend\data\one.txt')) -and -not [IO.Directory]::Exists($to)) }

try {
    [void][IO.Directory]::CreateDirectory($work)
    New-Folder; $end = Invoke-Move
    Test-That 'a free folder is renamed at once, without a word' ($end -eq 'moved' -and (Test-Moved) -and -not $said.Count -and $seconds -lt 10) "$end after $seconds s, lines: $($said.Count)"

    # first, because the code that asks Windows is only made once
    New-Folder; $good = $HolderCode; $HolderCode = 'this is no code'; $FolderWait = 6
    $p = Start-Holder "$from\package.json" 60; $end = Invoke-Move
    Test-That 'when Windows cannot be asked, the text of Windows is still there, and nobody is blamed' ((Test-Stayed) -and $end -like '*denied*' -and $end -like '*Windows does not say which program it is*' -and $end -notlike '*powershell*') $end
    $HolderCode = $good; $p.Kill()

    New-Folder; $FolderWait = 120
    $p = Start-Holder "$from\backend\data\one.txt" 14; $end = Invoke-Move
    Test-That 'a file that another program has open for some seconds: it waits, and renames the folder when it is free' ($end -eq 'moved' -and (Test-Moved) -and $seconds -gt 6) "$end after $seconds s"
    Test-That '   one line says why nothing happens, with the program and the file' (@($said | Where-Object { $_ -like 'waiting until*' }).Count -eq 1 -and "$said" -like "*process $($p.Id)*one.txt open*" -and "$said" -like '*it could be moved after*') "$said"

    New-Folder; $FolderWait = 6
    $p = Start-Holder "$from\package.json" 60; $end = Invoke-Move; $p.Kill()
    Test-That 'a file that stays open: the error names the program and the file, and says what to do' ((Test-Stayed) -and $end -like "*(powershell, process $($p.Id)) has $from\package.json open*" -and $end -notlike "*process $PID)*" -and $end -like '*Close it and run this again*' -and $seconds -ge 6) "$end ($seconds s)"

    foreach ($sub in '', '\empty') {
        New-Folder
        $p = Start-Program "$env:SystemRoot\System32\cmd.exe" '/d /c ping -n 60 127.0.0.1' "$from$sub"; Start-Sleep -Seconds 1
        $end = Invoke-Move
        Test-That "a command window that stands in the folder$sub is named" ((Test-Stayed) -and $end -like "*a command window (cmd, process $($p.Id)) has $from$sub open*") $end
        Get-CimInstance Win32_Process -Filter "ParentProcessId = $($p.Id)" | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
        if (-not $p.HasExited) { $p.Kill() }
    }

    # the installer started from a window that stands in the folder, and only the window does: it never leaves it
    New-Folder; $FolderWait = 120
    $script = Join-Path $work 'inside.ps1'; $out = Join-Path $work 'inside.txt'
    [IO.File]::WriteAllText($script, ". '$PSScriptRoot\..\..\scripts\install\package\KioskCommon.ps1'; try { Move-Folder '$from' '$to' } catch { `$_.Exception.Message }")
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $p = Start-Process -FilePath 'powershell.exe' -ArgumentList '-NoProfile', '-Command', "`"Set-Location '$work'; & powershell.exe -NoProfile -ExecutionPolicy Bypass -File '$script'`"" -WorkingDirectory $from -WindowStyle Hidden -PassThru -RedirectStandardOutput $out
    $started += $p; $ended = $p.WaitForExit(100000); $seconds = [Math]::Round($clock.Elapsed.TotalSeconds, 1)
    $end = $(if ($ended) { [IO.File]::ReadAllText($out) -replace '\s+', ' ' } else { 'it still waits' })
    Test-That 'a window that this run was started from: no wait, and nobody is told to close it' ($ended -and (Test-Stayed) -and $end -like "*process $($p.Id)) has*" -and $end -like '*do not close it now*' -and $end -notlike '*Close it and run*') "$end ($seconds s)"

    New-Folder; $FolderWait = 120
    Copy-Item -LiteralPath "$env:SystemRoot\System32\ping.exe" -Destination "$from\node.exe"
    $p = Start-Program "$from\node.exe" '-n 20 127.0.0.1'
    $running = $null
    $end = Invoke-Move -Used { if ($null -eq $running) { $script:running = -not $p.HasExited } }
    Test-That 'a program of the kiosk that still runs in the folder: Windows would allow the rename, but it waits for the end' ($end -eq 'moved' -and $running -and $p.HasExited -and $p.ExitTime -le (Get-Date) -and $seconds -gt 4 -and "$said" -like "*node.exe of the kiosk still runs in it (process $($p.Id))*") "$end after $seconds s, $said"

    New-Folder; $FolderWait = 4
    Copy-Item -LiteralPath "$env:SystemRoot\System32\ping.exe" -Destination "$from\python.exe"
    $p = Start-Program "$from\python.exe" '-n 60 127.0.0.1'; $end = Invoke-Move -Used; $alive = -not $p.HasExited; $p.Kill()
    Test-That '   when it never ends, the folder stays, and the error names it' ($alive -and (Test-Stayed) -and $end -like "*python.exe of the kiosk still runs in it (process $($p.Id))*") $end

    $FolderWait = 120
    New-Folder; [IO.Directory]::Delete($from, $true); $end = Invoke-Move
    Test-That 'a folder that is not there is an error at once, not a wait' ($end -like 'could not move*' -and $seconds -lt 10 -and -not $said.Count) "$end after $seconds s"
    New-Folder; [void][IO.Directory]::CreateDirectory($to); $end = Invoke-Move
    Test-That 'a target that exists already is an error at once, not a wait' ($end -like 'could not move*' -and $seconds -lt 10 -and -not $said.Count) "$end after $seconds s"

    New-Folder; $FolderWait = 10; $rounds = New-Object Collections.ArrayList
    $open = [IO.File]::Open("$from\package.json", 'Open', 'Read', 'None')
    $end = Invoke-Move { param($Try) [void]$rounds.Add($Try); if ($Try -eq 2) { $open.Dispose() } }
    Test-That 'what the caller wants done between two tries is done after each one that failed' ($end -eq 'moved' -and "$rounds" -eq '1 2') "$end, after the tries $rounds"
    $open.Dispose()

    New-Folder; $FolderWait = 10; $rounds.Clear()
    $open = [IO.File]::Open("$from\package.json", 'Open', 'Read', 'None')
    $end = Invoke-Move { param($Try) [void]$rounds.Add($Try); Start-Sleep -Seconds 4 }; $open.Dispose()
    Test-That 'a slow step between two tries does not make the whole wait longer, and the line is still said' ($end -like 'could not move*' -and $rounds.Count -ge 1 -and $rounds.Count -le 3 -and "$said" -like 'waiting until*') "$seconds s, after the tries $rounds, $said"

    New-Folder; $FolderWait = 120; $sleeps = 0
    $p = Start-Holder "$from\package.json" 60
    & { function Start-Sleep { $script:sleeps++ }; function Get-FolderHolders { return [pscustomobject]@{ Who = ''; Do = 'x' } }; $script:end = Invoke-Move }
    Test-That 'the number of tries ends the wait too' ($end -like 'could not move*' -and $sleeps -eq 60) "$sleeps waits, $end"
    & { function Get-Process { return [pscustomobject]@{ ProcessName = 'MsMpEng'; Description = '' } }; $script:held = Get-FolderHolders $from }
    Test-That 'the virus scanner of Windows is called by its name, with the advice to wait' ($held.Who -like 'the virus scanner of Windows (MsMpEng*' -and $held.Do -like 'It stops by itself*') "$($held.Who). $($held.Do)"
    $p.Kill()
} catch { Write-Host "FAIL the test stopped: $($_.Exception.Message) $($_.ScriptStackTrace)"; $fails++ } finally {
    foreach ($p in $started) { if (-not $p.HasExited) { try { $p.Kill() } catch { } } }
    Start-Sleep -Seconds 1
    Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
if ($fails) { Write-Host "$fails check(s) failed"; exit 1 }
Write-Host 'all checks passed'
exit 0
# <Jun Kai end>
