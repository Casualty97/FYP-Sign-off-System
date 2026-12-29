# Only a try, never merged. The real installer, while another program has a file of the new folder open.
#   -Seconds   how long the file stays open, counted from the moment the settings file is there
param([Parameter(Mandatory = $true)][string]$Package, [int]$Seconds = 60, [string]$Role = 'Laptop')
$ErrorActionPreference = 'Continue'
$root = 'C:\RPXK'
$script = @"
`$f = '$root\app.new\package.json'
while (-not [IO.File]::Exists('$root\app.new\backend\.env')) { Start-Sleep -Milliseconds 100 }
`$s = [IO.File]::Open(`$f, 'Open', 'Read', 'ReadWrite, Delete')
[IO.File]::WriteAllText('C:\held-from.txt', [DateTime]::UtcNow.ToString('HH:mm:ss'))
Start-Sleep -Seconds $Seconds
`$s.Dispose()
[IO.File]::WriteAllText('C:\held-to.txt', [DateTime]::UtcNow.ToString('HH:mm:ss'))
"@
$holder = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile', '-EncodedCommand', ([Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($script))) -WindowStyle Hidden -PassThru
"the other program is $($holder.Id)"
$env:KIOSK_ADMIN_PASSWORD = "Aa1!" + [guid]::NewGuid().ToString("N") # only for this run, never printed
$options = @('-InstallDir', $root, '-Role', $Role, '-NonInteractive')
if ($Role -eq 'Laptop') { $options += '-NoService' }
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $Package 'installer\Install-Kiosk.ps1') @options 2>&1 | ForEach-Object {
    $line = "$_"
    if ($line -match 'passw|secret|token|[a-z_-]key|user') { $line = '[withheld]' }
    "$([DateTime]::UtcNow.ToString('HH:mm:ss')) | $line"
}
$code = $LASTEXITCODE
"held from $(Get-Content C:\held-from.txt -ErrorAction SilentlyContinue) to $(Get-Content C:\held-to.txt -ErrorAction SilentlyContinue)"
"RESULT exit $code, app is there: $(Test-Path "$root\app\version.json"), the folder is there: $(Test-Path $root)"
Stop-Process -Id $holder.Id -Force -ErrorAction SilentlyContinue
exit 0
