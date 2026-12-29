# Only a try, never merged. Takes one rule out of Install-Kiosk.ps1 and runs the part of the power cut test that knows it.
# The try is good when that test fails.
param([Parameter(Mandatory = $true)][string]$Rule)
$file = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..\scripts\install\package\Install-Kiosk.ps1')).Path
$text = [IO.File]::ReadAllText($file).Replace("`r`n", "`n")
$from, $to = switch ($Rule) {
    'fresh-used' { 'Move-Folder $new $app -Used', 'Move-Folder $new $app' }
    'update-used' { 'Move-Folder $From $To -Used {', 'Move-Folder $From $To {' }
    'mysql-back' { 'try { Move-Folder $next $m.Base } catch { Move-Folder $oldDir $m.Base; throw }', 'Move-Folder $next $m.Base' }
    'mysql-used' { 'Move-Folder $m.Base $oldDir -Used', 'Move-Folder $m.Base $oldDir' }
    'says-left' { 'if ($left.Count -and -not $kept) {', 'if ($false) {' }
    'servers-again' { "it holds the folder`n        [void](Stop-KioskServers `$Root)", '' }
    'mysql-again' { 'if ($Try -eq 2 -and', 'if ($false -and' }
    'none' { '', '' }
}
if ($Rule -eq 'servers-again') {
    $from = "        [void](Stop-KioskServers `$Root)`n        # a MySQL that"
    $to = '        # a MySQL that'
}
if ($from) {
    $parts = $text.Split(@($from), [StringSplitOptions]::None).Count
    if ($parts -ne 2) { "the rule $Rule was found $($parts - 1) times"; exit 1 }
    [IO.File]::WriteAllText($file, $text.Replace($from, $to).Replace("`n", "`r`n"))
}
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $PSScriptRoot '..\power-cut.test.ps1') -Part 1/6 2>&1 | ForEach-Object { "$_" } | Where-Object { $_ -match '^FAIL|holds the folder|still runs in app.new|a folder of|whose folder a program|inside the app folder|new MySQL stays held|end of the old MySQL|failed|passed' }
"RESULT $Rule`: exit $LASTEXITCODE"
if (($Rule -eq 'none') -eq ($LASTEXITCODE -eq 0)) { exit 0 }
exit 1
