# Owner: Role 3, Jun Kai.
# The long install tests (package-flow.ps1, put-back.ps1, power-cut.test.ps1) run in parts: in CI every part has a runner of
# its own and they all run at the same time. So a part needs nothing of the others. It begins on a PC without a kiosk, makes
# what it needs itself and leaves nothing behind, and without -Part one PC does all of them one after another.
# Every part goes through the names of all the pieces of its test and writes down which ones it did itself.
# .github/scripts/ci-summary.js proves with these records that the parts together did every piece exactly once.
# The script that loads this file has a parameter $Part: "2/3", or "1/1" for everything.
# <Jun Kai start>
$partNo, $partCount = @($Part -split '/' | ForEach-Object { [int]$_ })
if ($partNo -gt $partCount) { throw "there is no part $Part" }
$pieces = New-Object 'Collections.Generic.List[string]' # the names of all pieces
$mine = New-Object 'Collections.Generic.List[string]' # the ones of this part

function Test-MyPart([int]$No) { return ($partCount -eq 1 -or $partNo -eq $No) }
# A section of the test. It belongs to one part, and only that part goes into it
function Enter-Section([int]$No, [string]$Name) {
    $pieces.Add($Name)
    if (-not (Test-MyPart $No)) { return $false }
    $mine.Add($Name)
    Write-Host ''
    Write-Host "==== $Name" -ForegroundColor Cyan
    return $true
}
# The record for ci-summary.js. Only a part that passed leaves one
function Write-PartRecord([int]$Checks) {
    if (-not $env:GITHUB_OUTPUT) { return }
    $all = $pieces.ToArray(); [Array]::Sort($all, [StringComparer]::Ordinal)
    $hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash([Text.Encoding]::UTF8.GetBytes($all -join "`n"))).Replace('-', '').ToLower()
    $record = @{ system = $(if ($env:OS -eq 'Windows_NT') { 'win32' } else { 'another system' }); part = $partNo; of = $partCount; found = $all.Count; all = $hash; files = $mine; tests = $Checks; passed = $Checks; skipped = 0 } | ConvertTo-Json -Compress
    [IO.File]::AppendAllText($env:GITHUB_OUTPUT, "part$partNo=$record`n")
}
# <Jun Kai end>
