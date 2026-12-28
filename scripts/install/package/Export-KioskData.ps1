# Owner: Role 3, Jun Kai.
# export-data.cmd: packs the kiosk's data into one file locked with a passphrase, for install.cmd -ImportData on a
# new PC. Works on an install made by install.cmd, and on an older copy of the project folder (started with
# node startAll.js and a MySQL of the PC): give that folder with -Source.
#   export-data.cmd                                   the install this script belongs to
#   export-data.cmd -Source C:\path\to\old\project    an older project folder (run from a package)
#   -OutFile <file>, -NonInteractive (no questions, passphrase from KIOSK_DATA_PASSPHRASE; the variable needs this switch)
# Inside: the database (mysqldump), backend\.env (the encryption key that stored emails and archives need),
# backend\data (settings and archive zips), uploads (visitor photos), pictures uploaded on the admin page.
# The kiosk may stay open, and this script never closes it. It says how many sign offs came after the copy, and it makes
# no file when an archive of visitor data ran or somebody deleted a sign off or an archive file meanwhile.
# <Jun Kai start>
[CmdletBinding()]
param(
    [string]$InstallDir,
    [string]$Source,
    [string]$OutFile,
    [switch]$NonInteractive
)
. (Join-Path $PSScriptRoot 'KioskCommon.ps1')
. (Join-Path $PSScriptRoot 'KioskData.ps1')
$script:NonInteractive = $NonInteractive
$null = Start-KioskLog 'export'

function Find-MySqlDump {
    $cmd = Get-Command mysqldump.exe -ErrorAction SilentlyContinue
    if ($cmd) { return $cmd.Source }
    foreach ($svc in @(Get-CimInstance Win32_Service -Filter "Name like 'MySQL%'" -ErrorAction SilentlyContinue)) {
        $exe = $svc.PathName -replace '^"([^"]+)".*$', '$1'
        $dump = Join-Path (Split-Path $exe -Parent) 'mysqldump.exe'
        if (Test-Path -LiteralPath $dump) { return $dump }
    }
    foreach ($dir in @(Get-ChildItem -Path (Join-Path $env:ProgramFiles 'MySQL') -Directory -ErrorAction SilentlyContinue | Sort-Object Name -Descending)) {
        $dump = Join-Path $dir.FullName 'bin\mysqldump.exe'
        if (Test-Path -LiteralPath $dump) { return $dump }
    }
    return $null
}

# A port as the server reads it: a text that is no number counts as nothing
function Get-PortValue($EnvValues, [string]$Key, [int]$Default) {
    $raw = Get-EnvValue $EnvValues $Key ''
    if ($raw -match '^\d{1,5}$' -and [int]$raw) { return [int]$raw }
    return $Default
}
# Says before the copy whether somebody can still sign off. $false: the person wants to close the kiosk first
function Confirm-OpenKiosk([string]$Kind, $EnvValues, [string]$DbHost) {
    $port = Get-PortValue $EnvValues 'PORT' 3000
    $bind = Get-EnvValue $EnvValues 'BIND_HOST' '' # the server answers only there then
    if (@('localhost', '127.0.0.1', '::1', "$env:COMPUTERNAME") -notcontains $DbHost) { Write-Note "the database is on another PC ($DbHost). Close the kiosk on every PC that uses it, because only this PC is looked at here" }
    $answers = @(@($Port, $KioskServerPort) | Where-Object { (Test-TcpOpen $_) -or ($bind -and (Test-TcpOpen $_ $bind)) })
    if (-not $answers.Count) { Write-Ok "the kiosk on this PC is closed (nothing answers on the ports $port and $KioskServerPort$(if ($bind) { " of 127.0.0.1 and $bind" }))"; return $true }
    Write-Note "the kiosk is open (port $($answers -join ' and ') answers), so visitors can sign off during the export. A sign off after the copy of the database is not in the file"
    if ($Kind -eq 'install') { Write-Info 'To close it: click into the window "RP Xperience Centre Kiosk server" on the taskbar ("Kiosk App" after a restart from the admin page) and press Ctrl+C' }
    else { Write-Info 'To close it: click into the window where "node startAll.js" runs and press Ctrl+C' }
    if ($NonInteractive) { Write-Note 'nobody is asked (-NonInteractive), so the export goes on while the kiosk is open'; return $true }
    if (Confirm-Choice 'Export while the kiosk is open? With No you can close it first' $false) { return $true }
    Write-Info 'Nothing was exported. Close the kiosk and run export-data.cmd again.'
    return $false
}

function Invoke-Export {
    $mixed = 'The file would have records without their photos, or a list without its zip files, so nothing was exported'
    Write-Host ''
    Write-Host 'RP Xperience Centre Kiosk: export the data for another PC' -ForegroundColor White
    # who sets the variable runs this from a script, maybe in a hidden window: a question there waits for ever
    if ("$env:KIOSK_DATA_PASSPHRASE" -and -not $NonInteractive) { Write-Bad 'the passphrase comes from KIOSK_DATA_PASSPHRASE, so maybe nobody sits here to answer a question. Nothing was exported: add -NonInteractive, or remove the variable to be asked'; return $ExitRefused }
    Remove-LeftExport
    $build = $null
    if ($Source) {
        $app = [IO.Path]::GetFullPath($Source).TrimEnd('\')
        if (-not (Test-Path -LiteralPath (Join-Path $app 'backend\.env'))) { Write-Bad "$app has no backend\.env: give the kiosk's project folder"; return $ExitRefused }
        $dump = Find-MySqlDump
        if (-not $dump) { Write-Bad 'mysqldump.exe was not found (it comes with MySQL Server); add its folder to PATH and try again'; return $ExitRefused }
        $kind = 'project'
        $list = Join-Path $PSScriptRoot 'shipped-assets.txt'
    } else {
        $root = $InstallDir
        if (-not $root) { $root = "$env:KIOSK_ROOT" }
        if (-not $root) { $root = $DefaultRoot }
        $root = [IO.Path]::GetFullPath($root).TrimEnd('\')
        $info = Get-InstallInfo $root
        if (-not $info -or $info.kept) { Write-Bad "no installed kiosk in $root (give -InstallDir, or -Source for an older project folder)"; return $ExitRefused }
        if (Get-UnfinishedUpdate $root) { Write-Bad "$(Get-UnfinishedUpdate $root). Nothing was exported: do that first"; return $ExitRefused }
        if (Test-Path -LiteralPath (Join-Path $root 'data\kept\app')) { Write-Bad "an uninstall stopped half way, so the settings and photos are in two folders. Nothing was exported: run install.cmd of a kiosk package first, it puts them together again"; return $ExitRefused }
        $app = Join-Path $root 'app'
        $dump = (Get-MySqlPaths $root).Dump
        $kind = 'install'
        $build = $info.build
        $list = $null
        if (-not (Start-KioskMySql $root ([int]$info.mysqlPort) $info.mode)) { Write-Bad "the kiosk's MySQL does not answer on port $($info.mysqlPort)"; return $ExitFailed }
    }
    Write-Info "From: $app"
    $envValues = Invoke-Patiently 'read backend\.env' { Read-EnvLines (Join-Path $app 'backend\.env') }
    $dbHost = Get-EnvValue $envValues 'DB_HOST' 'localhost'
    if (-not (Confirm-OpenKiosk $kind $envValues $dbHost)) { return $ExitRefused }

    $pass = "$env:KIOSK_DATA_PASSPHRASE"
    if (-not $pass) {
        if ($NonInteractive) { Write-Bad 'no passphrase: set KIOSK_DATA_PASSPHRASE'; return $ExitRefused }
        Write-Info 'Choose a passphrase. It is needed on the new PC; without it the file cannot be opened.'
        for ($i = 0; $i -lt 3 -and -not $pass; $i++) {
            $a = Read-Secret 'Passphrase (at least 10 characters, typing is hidden)'
            $b = Read-Secret 'Type it again'
            if ($a -cne $b) { Write-Note 'the two did not match, try again' } elseif ($a.Length -lt 10) { Write-Note 'at least 10 characters, try again' } else { $pass = $a }
        }
        if (-not $pass) { Write-Bad 'no passphrase was set'; return $ExitRefused }
    }
    if (-not $OutFile) { $OutFile = Join-Path ([Environment]::GetFolderPath('Desktop')) ("kiosk-data-$env:COMPUTERNAME-" + (Get-Date -Format 'yyyyMMdd-HHmm') + '.rpxkdata') }
    $OutFile = [IO.Path]::GetFullPath($OutFile)
    if (-not (Test-Path -LiteralPath (Split-Path $OutFile -Parent))) { Write-Bad "the folder $(Split-Path $OutFile -Parent) for the file is not there. Nothing was exported"; return $ExitRefused }

    $work = Join-Path $env:TEMP ('rpk-export-' + [guid]::NewGuid().ToString('N'))
    $content = Join-Path $work 'content'
    New-Item -ItemType Directory -Path $content -Force | Out-Null
    $half = $null; $end = $ExitOk # half: the file of this export while it has not got its name
    $mark = $null
    try {
        $mark = Open-ExportMark $work; $script:CnfDir = $work # what is left when this export is stopped hard is in one folder, and the next one deletes it
        Write-Step 'Database'
        if ($dbHost -eq 'localhost') { $dbHost = '127.0.0.1' }
        $db = [pscustomobject]@{ Client = (Join-Path (Split-Path $dump -Parent) 'mysql.exe'); User = (Get-EnvValue $envValues 'DB_USER' $DbUser); Password = (Get-EnvValue $envValues 'DB_PASSWORD' 'kiosk123'); Port = (Get-PortValue $envValues 'DB_PORT' 3306); HostName = $dbHost; Database = (Get-EnvValue $envValues 'DB_NAME' $DbName) }
        $lockFile = Join-Path $app 'backend\features\archive\runLock.js'
        $named = (Test-Path -LiteralPath $lockFile) -and [IO.File]::ReadAllText($lockFile).Contains($ArchiveRunName)
        $runs = $null
        try { $runs = @(Get-ArchiveRuns $db $named) } catch { Write-Note "nobody can say yet whether an archive of visitor data runs: $($_.Exception.Message)$(if (Test-Path -LiteralPath $db.Client) { '. It is asked again when all files are copied' })" }
        if (@(@($runs) -like "*`tworks`t*").Count) {
            Write-Bad "an archive of visitor data is running. $mixed. Try again when it has finished"
            if (-not $named) { Write-Info 'If the kiosk is closed, start it once: it ends an archive that was cut off by itself.' }
            return $ExitRefused
        }
        $copied = Get-Date -Format 'yyyy-MM-dd HH:mm:ss' # before the copy, so every sign off up to this time is in it
        $cnf = New-ClientCnf $db.User $db.Password $db.Port $db.HostName
        try {
            # Get-CopiedRows reads the names of the columns and the times in UTC
            $code = Invoke-Native $dump @("--defaults-extra-file=$cnf", '--single-transaction', '--routines', '--events', '--triggers', '--no-tablespaces', '--set-gtid-purged=OFF', '--default-character-set=utf8mb4', '--complete-insert', '--tz-utc', "--result-file=$(Join-Path $content 'database.sql')", $db.Database) -Quiet
        } finally { Remove-Item -LiteralPath $cnf -Force -ErrorAction SilentlyContinue }
        if ($code -ne 0) { Write-Bad "mysqldump could not copy the database $($db.Database) (exit code $code); see the log"; return $ExitFailed }
        Write-Ok "database $($db.Database) copied"

        Write-Step 'Files'
        # a file that cannot be read ends the export: without this one nobody can open the stored emails on the new PC
        Invoke-Patiently 'copy backend\.env' { [IO.File]::Copy((Join-Path $app 'backend\.env'), (Join-Path $content 'env.txt'), $true) }
        foreach ($pair in @(@('backend\data', 'backend-data'), @('uploads', 'uploads'))) {
            $src = Join-Path $app $pair[0]
            if (Test-Path -LiteralPath $src) {
                # copies of old settings files, unfinished saves and the half zip of a cut off archive stay on this PC: one can hold an old mail login
                $skip = @()
                if ($pair[0] -eq 'backend\data') { $skip = @('/XF', '*.damaged-*', '*.good-*', '*.tmp', '*.partial') }
                $code = Invoke-Native 'robocopy.exe' (@($src, (Join-Path $content $pair[1]), '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:2') + $skip) -Quiet
                if ($code -ge 8) { Write-Bad "$($pair[0]) could not be copied (robocopy exit code $code)"; return $ExitFailed }
            }
        }
        $assets = @(Get-UserAssets $app $list -Whole)
        foreach ($rel in $assets) {
            $dst = Join-Path (Join-Path $content 'assets') $rel
            New-Item -ItemType Directory -Path (Split-Path $dst -Parent) -Force | Out-Null
            Invoke-Patiently "copy assets\$rel" { [IO.File]::Copy((Join-Path (Join-Path $app 'assets') $rel), $dst, $true) }
        }
        $photos = @(Get-ChildItem -LiteralPath (Join-Path $content 'uploads') -Recurse -File -ErrorAction SilentlyContinue).Count
        $copy = $null; $why = ''
        try { $copy = Get-CopiedRows (Join-Path $content 'database.sql') (@($VisitorTables.Keys) + 'visitor_archives') } catch { $why = "$($_.Exception.Message)" }
        $now = $null
        for ($try = 1; $null -eq $now -and (Test-Path -LiteralPath $db.Client); $try++) {
            try { $now = @(Get-ArchiveRuns $db $named) } catch {
                if ($try -ge 3) { Write-Bad "nobody can say whether an archive of visitor data ran during the export: $($_.Exception.Message). Nothing was exported. Try again when MySQL runs"; return $ExitFailed }
                Start-Sleep -Seconds 2
            }
        }
        # the copy itself holds the list as it was then, so this also finds a run when the question before the copy got no answer
        $before = $(if ($copy) { @($copy['visitor_archives'] -replace '\t\w*$') } elseif ($null -ne $runs) { @($runs -replace '\t[^\t]*\t[^\t]*$') })
        $archivesKnown = $null -ne $now -and ($copy -or $null -ne $runs)
        if ($archivesKnown -and @($now | Where-Object { $_ -like "*`tworks`t*" -or $before -notcontains ($_ -replace '\t[^\t]*\t[^\t]*$') }).Count) { Write-Bad "an archive of visitor data ran during the export. $mixed. Try again when it has finished"; return $ExitRefused }
        Write-Ok "settings, archives, $photos photo file(s) and $($assets.Count) uploaded picture(s)"
        $listed = $null
        try { $listed = @(Find-ArchiveFiles @(Get-ArchiveFiles $db) (Join-Path $content 'backend-data') (Join-Path $app 'backend\data')) } catch { Write-Log 'NOTE' "$($_.Exception.Message)" }
        Write-JsonFile (Join-Path $content 'manifest.json') ([pscustomobject]@{ format = 1; computer = $env:COMPUTERNAME; exported = (Get-Date).ToString('yyyy-MM-dd HH:mm'); copied = $copied; from = $kind; build = $build; database = $db.Database; data = (Join-Path $app 'backend\data'); photos = $photos })

        Write-Step 'Lock with the passphrase'
        $tarFile = Join-Path $work 'data.tar'
        $code = Invoke-Native $Tar @('-cf', $tarFile, '-C', $content, '.') -Quiet
        if ($code -ne 0) { Write-Bad "tar could not pack the files (exit code $code)"; return $ExitFailed }
        # written whole beside its place, under a name that no other export has, and an older file stays until the new one takes its place
        Show-HalfFiles (Split-Path $OutFile -Parent)
        $half = "$OutFile.$([guid]::NewGuid().ToString('N')).part"
        Protect-KioskFile $tarFile $half $pass
        Save-ToDisk $half
        # asked before the file gets its name: deleted people must not come back on the new PC
        $until = Get-Date -Format 'HH:mm:ss'
        $changed = $null
        if ($copy) { $changed = Get-NotCopied $copy $db }
        if ($changed.Gone) { Write-Bad "$($changed.Gone) of the copy were deleted on this kiosk during the export. The new PC would have them again, so nothing was exported. Run export-data.cmd again"; return $ExitRefused }
        if ($changed.Why) { $why = $changed.Why; $changed = $null }
        try { Move-File $half $OutFile } catch {
            if ((Test-Path -LiteralPath $OutFile) -or -not (Test-Path -LiteralPath $half)) { throw } # the older file stays, or the stick was taken out
            Write-Bad "the file is complete, but it could not get its name: $($_.Exception.Message)"
            $OutFile = $half; $end = $ExitFailed
        }
        $half = $null
        # it was saved before it got its name, so it is whole: another program that looks at it now takes nothing away
        if ($end -eq $ExitOk) { try { Save-ToDisk $OutFile } catch { Write-Note "$($_.Exception.Message). When the file is on a USB stick, remove the stick safely in Windows before you take it out" } }
        $mb = [Math]::Round((Get-Item -LiteralPath $OutFile).Length / 1MB, 1)
        Write-Ok "$OutFile ($mb MB)"

        Write-Step 'What is not in the file'
        if ($null -eq $changed) { Write-Note "it is not known how many sign offs came after the copy of the database ($copied) or were deleted since then, and it is the same for archives: $why" }
        elseif ($changed.Later) { Write-Note "$($changed.Later) came after the copy of the database ($copied). To take them along, close the kiosk and run export-data.cmd again" }
        else { Write-Ok "every sign off, lost and found report and like until now ($until) is in the file" }
        foreach ($run in @(@($now) -like "*`tcut off`t*")) {
            $id, $start, $status, $null, $file = $run -split "`t"
            $file = $(if ($file) { "Its file is $((ConvertFrom-Hex $file) -replace '[\x00-\x1f]', '?')" } else { 'It has no finished file' })
            Write-Note "the archive $id (started $(([datetime]$start).ToLocalTime().ToString('yyyy-MM-dd HH:mm:ss'))) was cut off, and nobody works on it any more. $(if ($status -eq 'running') { 'It deleted nothing' } else { 'Some of its records may be deleted already' }). $file"
        }
        $outside = @($listed | Where-Object { $_.State -eq 'missing' })
        $unsure = @($listed | Where-Object { $_.State -eq 'unsure' }).Count
        if ($null -eq $listed) { Write-Note 'it is not known whether there are archive files in other folders, for example on a USB stick. Look at the page Visitor Data Archive' }
        elseif ($outside.Count) {
            Write-Note "$($outside.Count) archive file(s) of the page Visitor Data Archive are not in the file. Copy them by hand, into the same folder on the new PC, before you run install.cmd there (a folder inside the kiosk itself: after it):"
            foreach ($p in @(Get-ArchivePlaces $outside (Join-Path $app 'backend\data'))) { Write-Info "  $p" }
        } elseif (-not $unsure) { Write-Ok 'every archive file of the page Visitor Data Archive up to the copy of the database is in the file' }
        if ($unsure) { Write-Note "it is not known whether $unsure archive file(s) of the page Visitor Data Archive are in the file, because their names are there more than once. Keep the files on this PC until you have looked at that page on the new PC" }
    } finally {
        $script:CnfDir = $null; if ($mark) { $mark.Dispose() }
        if (-not (Remove-Tree $work)) { Write-Bad "$work could not be deleted. It holds visitor data that is not locked, so delete it by hand" }
        # not thrown on, because then nobody would read what went wrong first
        if ($half) { try { Remove-File $half } catch { Write-Bad "$half is the file of this export and could not be deleted. When it is there, delete it by hand" } }
    }
    Write-Host ''
    Write-Note "The file holds the sign offs up to $copied. Later ones on this PC are not in it, so keep the kiosk closed from now on, or export again before you move."
    Write-Info 'Copy this file to the new PC (USB stick or a private share), then run there:'
    Write-Info "  install.cmd -ImportData `"$(Split-Path $OutFile -Leaf)`""
    Write-Info 'Keep the file private: it holds the visitor data. Delete it once the new PC works.'
    Write-Info "Log file: $script:LogFile"
    if (-not $archivesKnown) { Write-Note 'it is not known whether an archive of visitor data ran during this export. Look at the page Visitor Data Archive: when one ran, export again' }
    return $end
}

$exitCode = $ExitFailed
try { $exitCode = Invoke-Export } catch { Write-Bad "$($_.Exception.Message)" }
exit $exitCode
# <Jun Kai end>
