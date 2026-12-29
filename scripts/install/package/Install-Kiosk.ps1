# Owner: Role 3, Jun Kai.
# Command line installer of the RP Xperience Centre Kiosk (task sheet point 5). It runs from the unzipped offline
# package (install.cmd there starts it) and needs nothing on the PC: Node.js and MySQL come inside the package and
# go into the install folder, MySQL on its own port, so a Node.js or MySQL already on the PC is never used or touched.
#   install.cmd                         asks the questions, then installs (or updates an installed copy)
#   install.cmd -Role WallPC -NonInteractive -AdminPasswordFile pw.txt     unattended
#   install.cmd -Check                  only the checks before installing, changes nothing
#   install.cmd -DryRun                 prints every step it would take, changes nothing
# Options: -Role Laptop|WallPC, -InstallDir, -Port (kiosk server, 3000), -MySqlPort (3307), -AdminUser,
# -AdminPasswordFile (or KIOSK_ADMIN_PASSWORD), -ImportData <file from export-data.cmd> (passphrase typed, or
# KIOSK_DATA_PASSPHRASE), -NoService, -NoFirewall, -NoStart, -Update, -AllowDowngrade, -NonInteractive,
# -Bluetooth on|off (the Bluetooth asset scanner: on by itself on a Wall PC, off on a laptop).
# Exit codes: 0 done, 1 failed, 2 an administrator step is missing, 3 refused, or a developer has to decide. The last
# lines on the screen say what is there now.
# <Jun Kai start>
[CmdletBinding()]
param(
    [ValidateSet('Laptop', 'WallPC')][string]$Role,
    [string]$InstallDir,
    [int]$Port = 0,
    [int]$MySqlPort = 0,
    [string]$AdminUser,
    [string]$AdminPasswordFile,
    [string]$ImportData,
    [ValidateSet('on', 'off')][string]$Bluetooth,
    [switch]$NoService,
    [switch]$NoFirewall,
    [switch]$NoStart,
    [switch]$Update,
    [switch]$OnlyNewer,
    [switch]$AllowDowngrade,
    [switch]$Check,
    [switch]$DryRun,
    [switch]$NonInteractive
)
$PackageDir = Split-Path $PSScriptRoot -Parent
. (Join-Path $PSScriptRoot 'KioskCommon.ps1')
. (Join-Path $PSScriptRoot 'KioskData.ps1')
$script:NonInteractive = $NonInteractive
$script:DryRun = $DryRun
$OutputEncoding = New-Object Text.UTF8Encoding $false
$TestFail = "$env:KIOSK_INSTALL_TEST_FAIL"

function Stop-Here([string]$Message, [int]$Code) {
    Write-Bad $Message
    throw [Management.Automation.RuntimeException]::new("STOP:$Code")
}
function Test-Fail([string]$Point) {
    if ($TestFail -eq $Point) { throw "test failure at $Point (KIOSK_INSTALL_TEST_FAIL)" }
}
# What a new install has done so far, for a run after a power cut: the database login it made and whether data kept
# by an earlier uninstall was moved into the new version. The data folder is private to the user, like backend\.env.
function Write-InstallState([string]$Root, [string]$Password, [bool]$KeptMoved, [bool]$Import) {
    $dir = Join-Path $Root 'data'
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    Write-JsonFile (Join-Path $dir 'install-state.json') ([pscustomobject]@{ action = 'fresh'; started = (Get-Date).ToString('s'); dbPassword = $Password; keptMoved = $KeptMoved; import = $Import })
}

# ---------------------------------------------------------------- the package
function Test-Package {
    $pkg = Get-PackageInfo $PackageDir
    if (-not $pkg) { Stop-Here "no version.json next to install.cmd: unzip the whole package first, then run install.cmd from its folder" $ExitRefused }
    foreach ($f in @('payload\app.zip', 'payload\mysql.zip', 'checksums.sha256')) {
        if (-not (Test-Path -LiteralPath (Join-Path $PackageDir $f))) { Stop-Here "the package is incomplete: $f is missing (unzip the whole package again)" $ExitRefused }
    }
    $bad = @()
    foreach ($line in [IO.File]::ReadAllLines((Join-Path $PackageDir 'checksums.sha256'))) {
        if ($line -notmatch '^([0-9a-fA-F]{64})\s+\*?(.+)$') { continue }
        $file = Join-Path $PackageDir ($Matches[2].Trim().Replace('/', '\'))
        if (-not (Test-Path -LiteralPath $file)) { $bad += "$($Matches[2]) is missing"; continue }
        if ((Get-Sha256 $file) -ne $Matches[1].ToLower()) { $bad += "$($Matches[2]) is damaged (checksum)" }
    }
    if ($bad.Count) { Stop-Here ("the package is damaged: " + ($bad -join ', ') + '. Copy or download it again.') $ExitRefused }
    $model = ''
    if ($pkg.aiModel) { $model = ', with the offline AI model' }
    Write-Ok "package build $($pkg.build) (commit $($pkg.commit.Substring(0, 7)), $($pkg.date)), Node.js $($pkg.node), MySQL $($pkg.mysql)$model, checksums correct"
    return $pkg
}

# ---------------------------------------------------------------- taking an update back
# The same functions take back an update that failed by itself and one that a power cut stopped.

# The app folder that has the login of the database, whichever step the update is at
function Get-LoginApp([string]$Root) {
    foreach ($name in @('app', 'app.old', 'app.new')) { if (Test-Path -LiteralPath (Join-Path $Root "$name\backend\.env")) { return (Join-Path $Root $name) } }
    Stop-Here "no app folder in $Root has its settings, so the database cannot be read" $ExitFailed
}
function Stop-Undecided([string]$Root, [string]$Why = (Get-UnfinishedUpdate $Root)) {
    $copy = Join-Path $Root "data\backups\$((Read-UnfinishedNote $Root).backup)\before-put-back.sql"
    $half = $(if (Test-Path -LiteralPath $copy) { " An earlier run saved $copy before it loaded the backup. When that was cut off, rows are missing in the present database, so compare the two." })
    Stop-Here "$Why. The database is left as it is, and the backups are in $Root\data\backups.$half Only to go on with the database as it is, delete $(Get-UnfinishedFile $Root) and run install.cmd again." $ExitRefused
}
# The database is only replaced by the backup of the note when that loses nobody: the backup is the right file, no visitor
# saved anything after it, and the present database is copied next to it. Otherwise the run stops here, before it changes
# anything. $WasOpen: the new version ran for its check, so a database that cannot be read may hold a visitor.
function Confirm-PutBack([string]$Root, $Note, [bool]$WasOpen) {
    $folder = Join-Path $Root "data\backups\$($Note.backup)"
    $sql = Join-Path $folder 'database.sql'
    $copy = Join-Path $folder 'before-put-back.sql'
    $begun = Test-Path -LiteralPath $copy # an earlier run was cut off while it loaded the backup
    $noteFile = Get-UnfinishedFile $Root
    $sum = ''
    if ($Note.backup -and (Test-Path -LiteralPath $sql)) { $sum = Get-Sha256 $sql }
    if (-not $sum -or $sum -ne "$($Note.backupSha256)") {
        $so = "It can hold half of the changes of build $($Note.to). Put the right file back and run install.cmd again. Only to go on with the database as it is, delete $noteFile first."
        if ($begun) { $so = "It can be empty, because an earlier run was loading that backup. A developer has to compare it with $copy, the whole database from before that, and load that file when rows are missing. Then delete $noteFile and run install.cmd again." }
        Stop-Here "the backup $sql is missing or is not the file that update made, so the database was left as it is. $so" $ExitRefused
    }
    $login = Get-LoginApp $Root
    if (-not (Start-KioskMySql $Root (Get-AppDbLogin $login).Port "$((Get-InstallInfo $Root).mode)")) { Stop-Here "the kiosk's MySQL does not answer, so the database could not be put back yet. Its backup is safe in $folder. Run install.cmd again." $ExitFailed }
    $newer = Get-NewerRows $Root $login "$($Note.lastRows)"
    if ($newer -or ($WasOpen -and $null -eq $newer)) {
        $found = $(if ($newer) { "visitors saved something after the backup $($Note.backup) was made: $newer" } else { "it cannot be read whether visitors saved something after the backup $($Note.backup) was made" })
        if ($WasOpen) { Stop-Here "$found. That backup is not loaded, so nobody is lost" $ExitRefused }
        Stop-Undecided $Root "$found. A developer has to decide which database counts: the one of now or that backup"
    }
    if ($begun) { $copy = Join-Path $folder 'before-put-back-2.sql' }
    try {
        Backup-KioskDatabase $Root $login "$copy.part"
        Save-ToDisk "$copy.part"
        Move-File "$copy.part" $copy
        Write-Ok "the present database is saved as $copy"
        if ($null -eq $newer) { Write-Note "it cannot be read whether visitors saved something after the backup. The kiosk was closed, so nobody should have. If somebody did, it is in that file" }
    } catch {
        Remove-Item -LiteralPath "$copy.part" -Force -ErrorAction SilentlyContinue
        # without that copy it is only loaded when nothing can be lost: the kiosk was closed and nobody saved anything
        if ($WasOpen -or $null -eq $newer) { Stop-Here "the present database could not be copied ($($_.Exception.Message)), so it was left as it is and the backup was not loaded. The backup is safe in $folder. When the disk is full, make room and run install.cmd again" $ExitRefused }
        Write-Note "the present database could not be saved ($($_.Exception.Message)). Nobody saved anything after the backup, so that one is loaded anyway"
    }
}
# An older package deletes app.old without a question. The list of its pictures is one of the first files that go then
function Test-OldApp([string]$Old) { return ((Test-Path -LiteralPath (Join-Path $Old '.shipped-assets.txt')) -and (Test-Path -LiteralPath (Join-Path $Old 'backend\.env'))) }
# Puts the version from before the update back, with a note its database too, and opens the kiosk. A run that is cut off
# anywhere in here is done again by the next one, because the note is only deleted once the folders and the database are right.
function Undo-Update([string]$Root, $Note) {
    $app = Join-Path $Root 'app'
    $new = Join-Path $Root 'app.new'
    $old = Join-Path $Root 'app.old'
    [void](Stop-KioskServers $Root)
    if (Test-OldApp $old) {
        if (Test-Path -LiteralPath $app) { Move-App $Root $app $new }
        if (Test-Path -LiteralPath $new) { Move-AppData $new $old $Root }
        Move-App $Root $old $app
    }
    if ($Note) {
        $folder = Join-Path $Root "data\backups\$($Note.backup)"
        try { Restore-KioskDatabase $Root (Get-LoginApp $Root) (Join-Path $folder 'database.sql') } catch { Stop-Here "$($_.Exception.Message). The backup is safe in $folder. Run install.cmd again." $ExitFailed }
        Write-Ok "the database is back as it was before the update (from the backup in $folder)"
        Remove-File (Get-UnfinishedFile $Root)
    } else { Write-Ok 'the database was not changed' }
    # an older package that was cut off between its renames leaves no app: Repair-Leftovers goes on with what is there
    if (-not (Test-Path -LiteralPath $app)) { return }
    Write-Ok "build $((Read-JsonFile (Join-Path $app 'version.json')).build) is in $app, with its data"
    if (-not (Remove-AppFolder $new $app $Root)) { Write-Note "$new could not be deleted, the next run tries again" }
    Open-App $app
}
# A blocked start can come in between and hold the folder, so the servers of this folder are stopped before every try
function Move-App([string]$Root, [string]$From, [string]$To) {
    [void](Stop-KioskServers $Root)
    Move-Folder $From $To -Used {
        param($Try)
        # start-kiosk.cmd may have been opened a moment ago: its program only shows up some seconds later, and then holds the folder
        [void](Stop-KioskServers $Root)
        # a MySQL that start-kiosk.cmd of an older version started stands in the app folder and holds it for as long as it runs
        $info = Get-InstallInfo $Root
        if ($Try -eq 2 -and $info -and "$($info.mode)" -ne 'service' -and @(Get-KioskProcesses $Root @('mysqld.exe')).Count) {
            Stop-KioskMySql $Root ([int]$info.mysqlPort) 'process'
            [void](Start-KioskMySql $Root ([int]$info.mysqlPort) 'process')
        }
    }
}

# ---------------------------------------------------------------- leftovers of a run that did not finish
# The PC went off while MySQL was being replaced: its folder is only ever renamed, so it is whole or missing
function Repair-MySqlFiles([string]$Root) {
    $info = Get-InstallInfo $Root
    $m = Get-MySqlPaths $Root
    $old = Join-Path $Root 'mysql.old'
    if (-not $info -or $info.kept) { return }
    if ("$($info.mode)" -eq 'service') {
        # mysql.old is there until the new MySQL has its rights and answers, and only administrators see into the folders
        if (Test-Path -LiteralPath $old) {
            Write-Note 'MySQL was being replaced when an update stopped: that is finished first'
            $r = Invoke-Machine @('-Action', 'Prepare', '-Root', $Root, '-UserSid', (Get-UserSid), '-MySqlZip', (Join-Path $PackageDir 'payload\mysql.zip'), '-MySqlPort', "$($info.mysqlPort)", '-ServerPort', "$($info.port)", '-Service')
            if (-not $r.ok) { Stop-Here "MySQL can only be finished with administrator rights: $($r.error). Run install.cmd again and allow it." $ExitFailed }
            $info.mysqlVersion = $r.mysqlVersion
            Save-InstallInfo $Root $info
        }
    } elseif (-not (Test-Path -LiteralPath $m.Mysqld) -and (Test-Path -LiteralPath (Join-Path $old 'bin\mysqld.exe'))) {
        Write-Note 'MySQL was being replaced when an update stopped: its program files are put back'
        if (Test-Path -LiteralPath $m.Base) { [void](Remove-Tree $m.Base) }
        Move-Folder $old $m.Base
    }
    # the new files were in place, but the record did not say so yet
    $over = @(@((Join-Path $Root 'mysql.new'), $old) | Where-Object { Test-Path -LiteralPath $_ })
    if ("$($info.mode)" -ne 'service' -and $over.Count -and (Test-Path -LiteralPath $m.Mysqld)) {
        $have = Get-MySqlVersion $Root
        if ($have -and $have -ne "$($info.mysqlVersion)") { $info.mysqlVersion = $have; Save-InstallInfo $Root $info }
        foreach ($p in $over) { [void](Remove-Tree $p) }
    }
    # a new port is in my.ini first: MySQL listens there, so the record and the settings follow it
    $ini = "$(Get-Content -LiteralPath $m.Ini -ErrorAction SilentlyContinue | Where-Object { $_ -match '^port=\d+$' } | Select-Object -First 1)"
    if ($ini -and $ini -ne "port=$($info.mysqlPort)" -and (Test-Path -LiteralPath (Join-Path $Root 'app\backend\.env'))) {
        if ((Invoke-Setup (Join-Path $Root 'app') @('set-env') "DB_$($ini.ToUpper())") -ne 0) { Stop-Here "backend\.env could not be given the port of MySQL ($ini)" $ExitFailed }
        $info.mysqlPort = [int]$ini.Substring(5)
        Save-InstallInfo $Root $info
        Write-Ok "the settings follow the port that MySQL uses ($ini)"
    }
}
function Repair-Leftovers([string]$Root) {
    $app = Join-Path $Root 'app'
    $new = Join-Path $Root 'app.new'
    $old = Join-Path $Root 'app.old'
    $kept = Join-Path $Root 'data\kept\app'
    $stateFile = Join-Path $Root 'data\install-state.json'
    $state = Read-JsonFile $stateFile
    # a new install that stopped half way (the PC was turned off): data kept by an earlier uninstall goes back to
    # data\kept, and this run finishes the install with the same database login (the state file keeps it)
    if ($state -and $state.action -eq 'fresh' -and -not (Test-Path -LiteralPath $app)) {
        Write-Note 'an install stopped half way (was the PC turned off?): it is finished now'
        [void](Stop-KioskServers $Root)
        if (Test-Path -LiteralPath $new) {
            if ($state.keptMoved) {
                Move-AppData $new $kept $Root
                Write-Ok 'the data kept by the earlier uninstall is back in data\kept'
            }
            [void](Remove-Tree $new)
        }
        if ($state.import) { Remove-OpenedImport }
        $script:Resume = $state
        return
    }
    # kept data next to an app folder: an uninstall, or a new install over kept data, was cut off. An app with its settings
    # file gets everything. Otherwise data\kept does, also from app.new and app.old, and the kiosk is installed again
    if ((Test-Path -LiteralPath $kept) -and @(@($app, $new, $old) | Where-Object { Test-Path -LiteralPath $_ }).Count) {
        Write-Note 'an uninstall or install stopped half way: the visitor data is put together again'
        [void](Stop-KioskServers $Root)
        if (Test-Path -LiteralPath (Join-Path $app 'backend\.env')) { [void](Remove-AppFolder $kept $app $Root); $script:StartAfter = $true }
        else { foreach ($folder in @($app, $new, $old)) { if (-not (Remove-AppFolder $folder $kept $Root)) { Stop-Here "$folder could not be deleted. Close every window that shows it, or restart the PC, and run install.cmd again" $ExitFailed } } }
    }
    # empty by now, also when the PC went off before it was deleted
    if (-not (Test-Path -LiteralPath $kept) -and (Test-Path -LiteralPath (Join-Path $app 'backend\.env'))) { [void](Remove-Tree (Join-Path $Root 'data\kept')) }
    if (-not (Remove-Tree (Join-Path $Root 'data\backups\unfinished'))) { Write-Note "an unfinished backup could not be deleted. Do not use it: $Root\data\backups\unfinished" }
    $left = (Test-Path -LiteralPath $new) -or (Test-Path -LiteralPath $old) -or (Test-AppClosed $app)
    if ($left) { [void](Stop-KioskServers $Root); $script:StartAfter = $true }
    Repair-MySqlFiles $Root

    $noteFile = Get-UnfinishedFile $Root
    if ((Test-Path -LiteralPath $noteFile) -and ((Test-Path -LiteralPath $app) -or (Test-Path -LiteralPath $old))) {
        $note = Read-UnfinishedNote $Root
        if (-not $note -or (Test-AppOpen $app)) { Stop-Undecided $Root }
        # an older package that was started in between deletes app.old, or a part of it, and stops. The new version is still in
        # app, so its database was not replaced yet, and the two fit
        if ("$((Read-JsonFile (Join-Path $app 'version.json')).build)" -eq "$($note.to)" -and $note.from -ne $note.to -and -not (Test-OldApp $old)) {
            Write-Note "build $($note.to) stays, because the version from before the update is not there any more"
            Remove-File $noteFile
        } else {
            Write-Step "The update to build $($note.to) stopped half way (was the PC turned off?): the version and database from before it are put back"
            Confirm-PutBack $Root $note $false
            Undo-Update $Root $note
            # for Maintenance and Diagnostics. Not "tried", so the nightly update may try this build again: it did not fail
            Save-UpdateNote $Root $app 'put-back' $note.from $note.to ([long]$note.startedMs) 'the update was cut off (was the PC turned off?)' $false $true
        }
    }

    if (-not (Test-Path -LiteralPath $app)) {
        if ((Test-Path -LiteralPath $new) -and -not (Test-Path -LiteralPath $noteFile)) {
            Write-Note 'an update stopped at its last step: it is finished now'
            if (Test-Path -LiteralPath $old) { Move-AppData $old $new $Root } # first, so it never runs without its photos
            Move-App $Root $new $app
        } elseif (Test-Path -LiteralPath $old) {
            Write-Note 'an update stopped half way: the previous version is put back first'
            Move-App $Root $old $app
        } elseif (-not (Remove-AppFolder $new $kept $Root)) { Write-Note "$new could not be deleted" }
    }
    if (Test-Path -LiteralPath $app) {
        # after a cut the record follows the version that is in place now. Before the leftovers go: without them nobody would
        # look at the record again
        $info = Get-InstallInfo $Root
        $version = Read-JsonFile (Join-Path $app 'version.json')
        $again = $false
        if ($left -and $info -and $version -and "$($info.build)" -ne "$($version.build)") {
            $text = "build $($version.build) stays, although its check was not finished or not passed"
            Write-Note $text
            Save-UpdateNote $Root $app 'kept' $info.build $version.build ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()) $text $true $false
            $info.build = $version.build
            $info.commit = $version.commit
            $info.port = [int](Get-EnvValue (Read-EnvLines (Join-Path $app 'backend\.env')) 'PORT' "$($info.port)")
            try { Save-InstallInfo $Root $info } catch { $again = $true } # a full disk: once more after the folders are gone
        }
        # own data that is still in one of them goes into app first (Remove-AppFolder)
        foreach ($folder in @($new, $old)) {
            if (-not (Remove-AppFolder $folder $app $Root)) { Write-Note "$folder could not be deleted, the next run tries again" }
        }
        Open-App $app
        if ($again) { Save-InstallInfo $Root $info }
    }
    if (Test-Path -LiteralPath $stateFile) {
        # written by an installer from before the note above, so it cannot say where the database stands
        if ($state -and $state.action -eq 'update') { Write-Note "an update by an older installer stopped half way. Its database changes may be half done: the backup of that day is in $Root\data\backups" }
        Remove-File $stateFile
    }
    if ($left) { Write-Ok 'the leftovers of the unfinished run are cleared' }
}
# ---------------------------------------------------------------- checks before installing
function Test-Before($Plan, $Pkg) {
    $problems = 0
    $os = [Environment]::OSVersion.Version
    if (-not [Environment]::Is64BitOperatingSystem) { Write-Bad 'this Windows is 32 bit; the kiosk needs 64 bit Windows 10 or 11'; $problems++ }
    elseif ($os.Major -lt 10 -or $os.Build -lt 17763) { Write-Bad "Windows $os is too old; Windows 10 version 1809 or newer, or Windows 11, is needed"; $problems++ }
    else { Write-Ok "Windows $($os.Major) build $($os.Build), 64 bit" }
    if ($PSVersionTable.PSVersion.Major -lt 5) { Write-Bad "PowerShell $($PSVersionTable.PSVersion) is too old (5.1 is part of Windows 10)"; $problems++ }
    if (-not (Test-Path -LiteralPath $Tar)) { Write-Bad "$Tar (part of Windows 10 1803 and newer) is missing"; $problems++ }

    $root = $Plan.Root
    $drive = [IO.Path]::GetPathRoot($root)
    if (-not (Test-Path -LiteralPath $drive)) { Write-Bad "the drive $drive does not exist"; $problems++ }
    else {
        $free = [Math]::Floor((New-Object IO.DriveInfo($drive)).AvailableFreeSpace / 1MB)
        $need = [int]$Pkg.unpackedMB + 1024
        if ($Plan.Action -ne 'fresh') { $need += [int]$Pkg.unpackedMB }
        if ($free -lt $need) { Write-Bad "drive $drive has $free MB free; about $need MB are needed"; $problems++ }
        else { Write-Ok "drive $drive has $free MB free ($need MB needed)" }
    }
    $longest = $root.TrimEnd('\').Length + '\app.new\'.Length + [int]$Pkg.longestPath
    if ($longest -gt 259) { Write-Bad "the folder name is too long: the deepest file would have a $longest character path (Windows allows 259). Choose a shorter -InstallDir, like $DefaultRoot."; $problems++ }
    $full = $root.TrimEnd('\')
    if ($full.Length -le 3) { Write-Bad 'the kiosk cannot be installed in the root of a drive'; $problems++ }
    foreach ($bad in @($env:SystemRoot, $env:ProgramFiles, ${env:ProgramFiles(x86)})) {
        if ($bad -and (Test-InsideRoot $bad $full)) { Write-Bad "$full is inside $bad; the kiosk writes in its own folder, so it goes in a folder like $DefaultRoot"; $problems++ }
    }
    if (Test-InsideRoot $PackageDir $full) { Write-Bad 'the install folder cannot be inside the package folder'; $problems++ }
    if ($Plan.Action -eq 'fresh' -and (Test-Path -LiteralPath $full)) {
        # with the record of this kiosk in it the folder is ours. An install or uninstall that stopped half way also leaves the
        # program files of MySQL: they are used again. With -Check a cut update was not repaired before this
        $allowed = @('data', 'mysql-data')
        if ($script:Resume -or (Get-InstallInfo $full)) { $allowed += @('mysql', 'mysql.new', 'mysql.old', 'app.new', 'app.old') }
        $other = @(Get-ChildItem -LiteralPath $full -Force -ErrorAction SilentlyContinue | Where-Object { $allowed -notcontains $_.Name })
        $settings = @(@('app', 'app.old', 'app.new') | Where-Object { Test-Path -LiteralPath (Join-Path $full "$_\backend\.env") })
        if ($settings.Count -and -not $script:Resume -and -not (Get-InstallInfo $full)) { Write-Bad "$full holds a kiosk with its data, but its record $(Get-InstallFile $full) is missing or cannot be read. A developer has to write that file again. Until then nothing in the folder is changed"; $problems++ }
        elseif ($other.Count) { Write-Bad "$full already exists and holds other files; choose an empty or new folder"; $problems++ }
        elseif ($script:Resume) { Write-Ok "$full holds the install that stopped half way: it is finished now" }
        elseif (Test-Path -LiteralPath (Join-Path $full 'data\kept')) { Write-Ok "$full holds the data kept by an earlier uninstall: it is used again" }
    }

    $ports = @(@{ p = $Plan.Port; what = 'kiosk server (tablets)' }, @{ p = $KioskServerPort; what = 'kiosk screen server (fixed)' }, @{ p = $Plan.MySqlPort; what = "the kiosk's MySQL" })
    if (@($ports | ForEach-Object { $_.p } | Sort-Object -Unique).Count -ne 3) { Write-Bad "the ports must differ: $($Plan.Port), $KioskServerPort, $($Plan.MySqlPort)"; $problems++ }
    foreach ($entry in $ports) {
        $owner = Get-PortOwner $entry.p
        if (-not $owner) { Write-Ok "port $($entry.p) is free ($($entry.what))"; continue }
        $ours = ($owner.Text -and $owner.Text.ToLowerInvariant().Contains($root.ToLowerInvariant() + '\'))
        # the MySQL service runs under its own account, so a normal user cannot read its program path: ask the service
        if (-not $ours -and $entry.p -eq $Plan.MySqlPort -and (Get-ServiceState) -eq 'Running') {
            $svc = Get-CimInstance Win32_Service -Filter "Name = '$ServiceName'" -ErrorAction SilentlyContinue
            $ours = ($svc -and (Test-InsideRoot $root ($svc.PathName -replace '^"([^"]+)".*$', '$1')))
        }
        if ($ours) { Write-Ok "port $($entry.p) is used by this install ($($owner.Name))"; continue }
        if ($entry.p -eq $KioskServerPort) { Write-Bad "port $KioskServerPort ($($entry.what)) is already used by $($owner.Name) (process $($owner.ProcessId)). The kiosk screen server always uses it: close that program first (another copy of the kiosk?)." }
        else { Write-Bad "port $($entry.p) ($($entry.what)) is already used by $($owner.Name) (process $($owner.ProcessId)). Close it, or choose another port with -Port or -MySqlPort." }
        $problems++
    }
    foreach ($svc in @(Get-Service -Name 'MySQL*' -ErrorAction SilentlyContinue)) { Write-Info "MySQL service `"$($svc.Name)`" found on this PC: left alone (the kiosk has its own MySQL)" }
    if (Get-Command node -ErrorAction SilentlyContinue) { Write-Info 'Node.js found on this PC: left alone (the kiosk has its own Node.js)' }
    if ((Test-Path -LiteralPath $StartupLink) -and -not (Test-OwnShortcut $StartupLink $root)) {
        Write-Note 'another copy of the kiosk starts at Windows sign-in (an older install). A Wall PC install replaces that shortcut.'
    }
    if ($Plan.NeedsAdmin -and -not (Test-Admin)) { Write-Info 'Windows will ask once for administrator rights (MySQL service and firewall rule).' }
    return $problems
}

# ---------------------------------------------------------------- the administrator helper
function Invoke-Machine([string[]]$HelperArgs) {
    $resultFile = Join-Path $env:TEMP ('rpk-result-' + [guid]::NewGuid().ToString('N') + '.json')
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (ConvertTo-Arg (Join-Path $PSScriptRoot 'KioskMachine.ps1')))
    foreach ($a in $HelperArgs) { $argList += (ConvertTo-Arg $a) }
    $argList += @('-ResultFile', (ConvertTo-Arg $resultFile), '-LogFile', (ConvertTo-Arg $script:LogFile))
    $before = 0
    if ($script:LogFile -and (Test-Path -LiteralPath $script:LogFile)) { $before = (Get-Item -LiteralPath $script:LogFile).Length }
    try {
        if (Test-Admin) {
            $p = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Wait -PassThru -NoNewWindow
        } else {
            Write-Info 'Windows now asks for administrator rights for this step.'
            $p = Start-Process -FilePath 'powershell.exe' -ArgumentList $argList -Verb RunAs -Wait -PassThru -WindowStyle Minimized
            # the helper wrote into the same log; show its lines here too
            $fs = [IO.File]::Open($script:LogFile, 'Open', 'Read', 'ReadWrite')
            try {
                [void]$fs.Seek($before, 'Begin')
                $reader = New-Object IO.StreamReader($fs)
                while ($null -ne ($line = $reader.ReadLine())) { if ($line -match '^\S+ \S+ (OK|NOTE|ERROR|INFO)\s+(.*)$') { Write-Host "         [admin] $($Matches[2])" } }
            } finally { $fs.Dispose() }
        }
    } catch {
        return [pscustomobject]@{ ok = $false; refused = $true; error = 'administrator rights were not given'; items = @(); mysql = $null; mysqlVersion = $null }
    }
    $r = Read-JsonFile $resultFile
    Remove-Item -LiteralPath $resultFile -Force -ErrorAction SilentlyContinue
    if (-not $r) { return [pscustomobject]@{ ok = $false; refused = $false; error = "the administrator step ended (exit code $($p.ExitCode)) without a result"; items = @(); mysql = $null; mysqlVersion = $null } }
    $r | Add-Member -NotePropertyName refused -NotePropertyValue $false -Force
    return $r
}

# ---------------------------------------------------------------- Node.js helpers of the new version
function Invoke-Setup([string]$App, [string[]]$SetupArgs, [string]$StdIn) {
    $node = Join-Path $App 'runtime\node\node.exe'
    $setup = Join-Path $App 'scripts\install\setup.js'
    Push-Location $App
    try {
        if ($StdIn) { $out = $StdIn | & $node $setup @SetupArgs 2>&1 }
        else { $out = & $node $setup @SetupArgs 2>&1 }
        $code = $LASTEXITCODE
    } finally { Pop-Location }
    foreach ($line in @($out)) {
        $t = "$line"
        if (-not $t.Trim()) { continue }
        if ($t -match '^\s*(ok|note|error|would)\s+(.*)$') {
            switch ($Matches[1]) { 'ok' { Write-Ok $Matches[2] } 'note' { Write-Note $Matches[2] } 'error' { Write-Bad $Matches[2] } default { Write-Would $Matches[2] } }
        } else { Write-Info $t.Trim() }
    }
    return $code
}
function Wait-KioskReady([string]$App, [int]$ServerPort) {
    $node = Join-Path $App 'runtime\node\node.exe'
    # the kiosk screen server too: startAll.js keeps the admin server running when that one stops
    $code = Invoke-Native $node @((Join-Path $App 'scripts\install\wait-ready.js'), "$ServerPort", '180', "$KioskServerPort")
    return ($code -eq 0)
}
# The Safe Update check (update-check.js beside this script) with the given app's Node.js. Returns its exit code, or -1
# when it could not start. Nothing here throws: only the regression code, confirmed by the work file, stops an update.
$CheckRegressionExit = 21
function Invoke-UpdateCheck([string]$App, [string[]]$CheckArgs) {
    try {
        $node = Join-Path $App 'runtime\node\node.exe'
        $checkJs = Join-Path $PSScriptRoot 'update-check.js'
        if (-not (Test-Path -LiteralPath $node) -or -not (Test-Path -LiteralPath $checkJs)) { Write-Note "the update check was skipped (update-check.js or the app's Node.js is missing)"; return -1 }
        Push-Location $App
        try {
            $out = & $node $checkJs @CheckArgs 2>&1
            $code = $LASTEXITCODE
        } finally { Pop-Location }
        foreach ($line in @($out)) {
            $t = "$line"
            if (-not $t.Trim()) { continue }
            if ($t -match '^\s*(ok|note|error)\s+(.*)$') {
                switch ($Matches[1]) { 'ok' { Write-Ok $Matches[2] } 'note' { Write-Note $Matches[2] } default { Write-Bad $Matches[2] } }
            } else { Write-Info $t.Trim() }
        }
        return [int]$code
    } catch { Write-Note "the update check could not run: $($_.Exception.Message)"; return -1 }
}
# True only when the work file says regression for this same update (the same from and to builds)
function Test-CheckRegression([string]$Work, $From, $To) {
    try {
        $saved = Read-JsonFile $Work
        if (-not $saved -or -not $saved.decision) { return $false }
        return ("$($saved.decision.result)" -eq 'regression' -and "$($saved.from)" -eq "$From" -and "$($saved.to)" -eq "$To")
    } catch { return $false }
}
# The note of this update in the app's backend\data (the last updates, and a record of a put back for Maintenance and
# Diagnostics). A note that cannot be saved only says so: it must never hide what happened to the update itself.
function Save-UpdateNote([string]$Root, [string]$App, [string]$Outcome, $From, $To, [long]$StartedMs, $Reason, [bool]$Tried, [bool]$Restored) {
    try {
        $noteFile = Join-Path $Root 'data\update-note.json'
        Write-JsonFile $noteFile ([pscustomobject]@{ outcome = $Outcome; from = "$From"; to = "$To"; startedMs = $StartedMs; reason = $Reason; tried = $Tried; restored = $Restored })
        [void](Invoke-UpdateCheck $App @('note', '--app', $App, '--work', (Join-Path $Root 'data\update-check.json'), '--input', $noteFile))
    } catch { Write-Note "the note of this update could not be saved: $($_.Exception.Message)" }
}
# The time of the newest update note when it says this build was put back after its database changes had started
function Get-LastPutBack([string]$Root, $Build) {
    try {
        $saved = Read-JsonFile (Join-Path $Root 'app\backend\data\update-checks.json')
        if (-not $saved) { return $null }
        $last = @($saved.entries) | Select-Object -Last 1
        if ($last -and "$($last.outcome)" -eq 'put-back' -and $last.tried -eq $true -and "$($last.to)" -eq "$Build") { return "$($last.at)" }
    } catch { }
    return $null
}
function Start-Kiosk([string]$App) {
    Start-Process -FilePath (Join-Path $App 'start-kiosk.cmd') -WorkingDirectory $App -WindowStyle Minimized | Out-Null
}

# ---------------------------------------------------------------- questions
function Read-AdminAccount {
    $user = $AdminUser
    if (-not $user) { $user = Read-Answer 'First admin account, user name' 'systemadmin' }
    $pw = "$env:KIOSK_ADMIN_PASSWORD"
    if (-not $pw -and $AdminPasswordFile) {
        if (-not (Test-Path -LiteralPath $AdminPasswordFile)) { Stop-Here "the file $AdminPasswordFile (-AdminPasswordFile) does not exist" $ExitRefused }
        $pw = ([IO.File]::ReadAllText($AdminPasswordFile)).Trim()
    }
    if (-not $pw) {
        if ($NonInteractive) { Stop-Here 'no admin password: give -AdminPasswordFile or KIOSK_ADMIN_PASSWORD (the default password is never used)' $ExitRefused }
        for ($i = 0; $i -lt 3 -and -not $pw; $i++) {
            $a = Read-Secret "Password for $user (at least 8 characters, typing is hidden)"
            $b = Read-Secret 'Type it again'
            if ($a -ne $b) { Write-Note 'the two did not match, try again' }
            elseif ($a.Length -lt 8) { Write-Note 'at least 8 characters, try again' }
            elseif ($a -eq 'SystemAdmin123!') { Write-Note 'that is the public default password, choose another' }
            else { $pw = $a }
        }
        if (-not $pw) { Stop-Here 'no admin password was set' $ExitRefused }
    }
    return [pscustomobject]@{ User = $user; Password = $pw }
}

# ---------------------------------------------------------------- moving data from an old PC
function Open-ImportFile([string]$File) {
    if (-not (Test-Path -LiteralPath $File)) { Stop-Here "the data file $File does not exist" $ExitRefused }
    $pass = "$env:KIOSK_DATA_PASSPHRASE"
    if (-not $pass) {
        if ($NonInteractive) { Stop-Here 'the data file needs its passphrase: set KIOSK_DATA_PASSPHRASE' $ExitRefused }
        $pass = Read-Secret 'Passphrase of the data file (typed when it was exported)'
    }
    $work = Join-Path $env:TEMP ('rpk-import-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $work -Force | Out-Null
    $tarFile = Join-Path $work 'data.tar'
    try { Unprotect-KioskFile $File $tarFile $pass } catch { [void](Remove-Tree $work); Stop-Here "the data file could not be opened: $($_.Exception.Message)" $ExitRefused }
    $content = Join-Path $work 'content'
    New-Item -ItemType Directory -Path $content -Force | Out-Null
    $code = Invoke-Native $Tar @('-xf', $tarFile, '-C', $content) -Quiet
    Remove-Item -LiteralPath $tarFile -Force
    $manifest = Read-JsonFile (Join-Path $content 'manifest.json')
    if ($code -ne 0 -or -not $manifest -or -not (Test-Path -LiteralPath (Join-Path $content 'database.sql'))) { [void](Remove-Tree $work); Stop-Here 'the data file is not a complete kiosk export' $ExitRefused }
    if (-not (Test-Path -LiteralPath (Join-Path $content 'env.txt'))) {
        Write-Bad 'the data file has no encryption key of the old PC, so nobody can open the stored emails and the locked parts of the archives here. This kiosk then gets no key of its own either: it locks new emails with the key of the public program. Export again on the old PC'
        if (-not (Confirm-Choice 'Go on without the key? Only when the old PC is gone' $false)) { [void](Remove-Tree $work); Stop-Here 'nothing was installed' $ExitRefused }
    }
    Write-Ok "data file from $($manifest.computer), exported $($manifest.exported) ($($manifest.photos) photo file(s))"
    if ($manifest.copied) { Write-Note "it holds the sign offs up to $($manifest.copied). Later ones on the old PC are not in it" }
    else { Write-Note 'the file does not say up to when it holds sign offs, because an older package made it. Those that came during or after that export are not in it' }
    return [pscustomobject]@{ Work = $work; Content = $content; Manifest = $manifest }
}
function Import-DataFiles($Import, [string]$App) {
    $c = $Import.Content
    foreach ($pair in @(@('uploads', 'uploads'), @('backend-data', 'backend\data'))) {
        $src = Join-Path $c $pair[0]
        if (-not (Test-Path -LiteralPath $src)) { continue }
        $dst = Join-Path $App $pair[1]
        if (-not (Test-Path -LiteralPath $dst)) { New-Item -ItemType Directory -Path $dst -Force | Out-Null }
        $code = Invoke-Native 'robocopy.exe' @($src, $dst, '/E', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:2') -Quiet
        if ($code -ge 8) { throw "the $($pair[0]) files could not be copied (robocopy exit code $code)" }
    }
    $assets = Join-Path $c 'assets'
    if (Test-Path -LiteralPath $assets) {
        $code = Invoke-Native 'robocopy.exe' @($assets, (Join-Path $App 'assets'), '/E', '/XC', '/XN', '/XO', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:2') -Quiet
        if ($code -ge 8) { throw "the uploaded pictures could not be copied (robocopy exit code $code)" }
    }
    Write-Ok 'visitor photos, settings, archives and uploaded pictures copied from the data file'
}

# ---------------------------------------------------------------- the steps
function New-EnvText([string]$AppPassword, $Plan, $Import) {
    $lines = @('DB_HOST=127.0.0.1', "DB_PORT=$($Plan.MySqlPort)", "DB_USER=$DbUser", "DB_PASSWORD=$AppPassword", "DB_NAME=$DbName", "PORT=$($Plan.Port)")
    if ($Import) {
        $envFile = Join-Path $Import.Content 'env.txt'
        # the Bluetooth scanner keys belong to the PC (its role and the folder of its own Python), not to the data
        $skip = @('DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME', 'PORT', 'SESSION_SECRET', 'KIOSK_AUTOMATION', 'BLUETOOTH_SCANNER', 'BLUETOOTH_PYTHON')
        $old = Read-EnvLines $envFile
        foreach ($key in $old.Keys) { if ($skip -notcontains $key) { $lines += "$key=$($old[$key])" } }
    }
    return ($lines -join "`n")
}
# The Bluetooth asset scanner (backend\features\assets): backend\.env is pointed at the Python inside this install,
# and on a Wall PC the scanner is turned on (Get-BluetoothPlan has the rules). $Dir is where the new files are now,
# $App the folder they end up in.
function Set-BluetoothEnv([string]$Dir, [string]$App, [string]$RoleNow, [string]$RoleBefore) {
    if (-not (Test-Path -LiteralPath (Join-Path $Dir 'runtime\python\python.exe'))) {
        if ($Bluetooth -eq 'on') { Write-Note 'this package has no Python for the Bluetooth scanner, so -Bluetooth on is skipped' }
        return
    }
    $current = Read-EnvLines (Join-Path $Dir 'backend\.env')
    $plan = Get-BluetoothPlan $current (Join-Path $App 'runtime\python\python.exe') $RoleNow $RoleBefore $Bluetooth
    if ($plan.Lines.Count -and (Invoke-Setup $Dir @('set-env') ($plan.Lines -join "`n")) -ne 0) { throw 'backend\.env could not be updated (Bluetooth scanner)' }
    if ($plan.Scanner -eq 'on') { Write-Ok "Bluetooth asset scanner: on, with $($plan.Python)" }
    else { Write-Info 'Bluetooth asset scanner: off (install.cmd -Bluetooth on turns it on)' }
}

function Install-Fresh($Plan, $Pkg, $Admin, $Import) {
    $root = $Plan.Root
    $app = Join-Path $root 'app'
    $new = Join-Path $root 'app.new'
    $kept = Join-Path $root 'data\kept\app'
    $userSid = Get-UserSid
    $info = [pscustomobject]@{ build = $Pkg.build; commit = $Pkg.commit; role = $Plan.Role; mode = $Plan.Mode; port = $Plan.Port; mysqlPort = $Plan.MySqlPort; mysqlVersion = $Pkg.mysql; root = $root; installedAt = (Get-Date).ToString('s'); updatedAt = (Get-Date).ToString('s'); source = "$env:KIOSK_PACKAGE_SOURCE"; items = @() }
    $rootExisted = Test-Path -LiteralPath $root
    $keptBuild = "$((Get-InstallInfo $root).build)"
    $pwFile = $null
    if ($script:Resume) {
        # the database can be loaded already, and the photos and the key are only in that file
        if ($script:Resume.import -and -not $Import) { Stop-Here "the install that stopped half way was loading the data file of the old PC. $(if (-not (Test-Path -LiteralPath (Join-Path $root 'data\kept\app'))) { 'Run install.cmd again and give that file (-ImportData), or start' } else { 'Start' }) over: uninstall.cmd -RemoveData, then install.cmd" $ExitRefused }
        # what the install that stopped half way had already made stays on its list
        $earlier = Get-InstallInfo $root
        if ($earlier) { $info.items = @($earlier.items) }
    }
    try {
        # the database user's password: the one of an install that stopped half way, the one of the data kept by an
        # earlier uninstall, or a new one
        $appPassword = New-Secret 24
        $keptEnv = Join-Path $kept 'backend\.env'
        if ($script:Resume -and $script:Resume.dbPassword) { $appPassword = $script:Resume.dbPassword }
        elseif (Test-Path -LiteralPath $keptEnv) {
            $keptPw = Get-EnvValue (Read-EnvLines $keptEnv) 'DB_PASSWORD' ''
            if ($keptPw) { $appPassword = $keptPw }
        }
        $pwFile = Join-Path $env:TEMP ('rpk-' + [guid]::NewGuid().ToString('N') + '.txt')
        [IO.File]::WriteAllText($pwFile, $appPassword, [Text.Encoding]::ASCII)

        Write-Step "Folder, MySQL and Windows parts (MySQL as $(Get-ModeText $Plan.Mode))"
        $firewallWanted = ($Plan.Role -eq 'WallPC' -and -not $NoFirewall)
        if ($Plan.Mode -eq 'service') {
            $helper = @('-Action', 'Prepare', '-Root', $root, '-UserSid', $userSid, '-MySqlZip', (Join-Path $PackageDir 'payload\mysql.zip'), '-MySqlVersion', $Pkg.mysql, '-AppPasswordFile', $pwFile, '-MySqlPort', "$($Plan.MySqlPort)", '-ServerPort', "$($Plan.Port)", '-Service')
            if ($firewallWanted) { $helper += '-Firewall' }
            $r = Invoke-Machine $helper
            if ($r.refused) {
                if ("$((Get-InstallInfo $root).mode)" -eq 'service' -and (Get-ServiceState)) { Stop-Here 'the MySQL service of the earlier install is still there, and only an administrator can change it. Run install.cmd again and allow it' $ExitNeedsAdmin }
                Write-Note 'administrator rights were not given: MySQL runs as a normal program of this user instead of a service'
                if ($firewallWanted) { Write-Note 'the firewall rule is skipped too, so tablets cannot reach this PC until install.cmd runs again with administrator rights' }
                $Plan.Mode = 'process'
                $info.mode = 'process'
                $script:AdminMissing = $firewallWanted
            } elseif (-not $r.ok) {
                Stop-Here "the administrator step failed: $($r.error)" $ExitFailed
            } else {
                foreach ($it in @($r.items)) { Add-Record $info $it.type $it.id $it.text }
                if ($r.mysqlVersion) { $info.mysqlVersion = $r.mysqlVersion }
                Save-InstallInfo $root $info
                Write-InstallState $root $appPassword $false ([bool]$Import)
            }
        }
        if ($Plan.Mode -eq 'process') {
            if (-not (Test-Path -LiteralPath $root)) {
                New-Item -ItemType Directory -Path $root -Force | Out-Null
                Add-Record $info 'folder' 'root' "folder $root"
            }
            Set-PrivateAcl $root $userSid
            Write-Ok "folder $root, readable only by $env:USERNAME, SYSTEM and administrators"
            Save-InstallInfo $root $info
            Write-InstallState $root $appPassword $false ([bool]$Import)
            $m = Get-MySqlPaths $root
            if (-not (Get-MySqlVersion $root)) { # missing, or an uninstall stopped while it deleted them
                $next = Expand-MySql $root (Join-Path $PackageDir 'payload\mysql.zip')
                [void](Remove-Tree $m.Base)
                Move-Folder $next $m.Base
            }
            $info.mysqlVersion = Get-MySqlVersion $root # an uninstall that stopped half way can have left another one
            Add-Record $info 'folder' 'mysql' "MySQL $($info.mysqlVersion) program files in $($m.Base)"
            Write-Ok "MySQL $($info.mysqlVersion) program files in $($m.Base)"
            Write-MySqlIni $root $Plan.MySqlPort
            $state = Initialize-MySqlData $root $appPassword
            if ($state -eq 'new') { Add-Record $info 'folder' 'mysql-data' "MySQL data folder $($m.Data)"; Write-Ok "MySQL data folder $($m.Data) with the database $DbName and its user" }
            else { Write-Ok "the MySQL data folder $($m.Data) is kept" }
            Save-InstallInfo $root $info
            if (-not (Start-KioskMySql $root $Plan.MySqlPort 'process')) { throw "MySQL did not start on port $($Plan.MySqlPort); see $($m.Data)\mysqld.err" }
            Write-Ok "MySQL answers on 127.0.0.1:$($Plan.MySqlPort) (this PC only), as a program of $env:USERNAME"
            if ($firewallWanted -and (Test-Admin)) {
                $r = Invoke-Machine @('-Action', 'Prepare', '-Root', $root, '-ServerPort', "$($Plan.Port)", '-Firewall')
                if ($r.ok) { foreach ($it in @($r.items)) { Add-Record $info $it.type $it.id $it.text } } else { $script:AdminMissing = $true; Write-Bad "firewall rule: $($r.error)" }
            } elseif ($firewallWanted -and -not $script:AdminMissing) {
                $r = Invoke-Machine @('-Action', 'Prepare', '-Root', $root, '-ServerPort', "$($Plan.Port)", '-Firewall')
                if ($r.ok) { foreach ($it in @($r.items)) { Add-Record $info $it.type $it.id $it.text } } else { $script:AdminMissing = $true; Write-Note 'the firewall rule is skipped (no administrator rights)' }
            }
        }
        if (-not (Test-Path -LiteralPath (Join-Path $root 'data\install-state.json'))) { Write-InstallState $root $appPassword $false ([bool]$Import) }
        Move-KioskLog $root
        Save-InstallInfo $root $info

        Write-Step 'Kiosk program files'
        if (Test-Path -LiteralPath $new) { [void](Remove-Tree $new) }
        New-Item -ItemType Directory -Path $new -Force | Out-Null
        $code = Invoke-Native $Tar @('-xf', (Join-Path $PackageDir 'payload\app.zip'), '-C', $new) -Quiet
        if ($code -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $new 'runtime\node\node.exe'))) { throw "tar could not unpack the kiosk files (exit code $code)" }
        Add-Record $info 'folder' 'app' "kiosk program files in $app (with Node.js $($Pkg.node))"
        Write-Ok "kiosk build $($Pkg.build) unpacked, with its own Node.js $($Pkg.node)"
        if (Test-Path -LiteralPath $kept) {
            # moved, not copied; an undo moves it back to data\kept, which is only deleted once the install worked.
            # The state file says so first, so a run after a power cut can move it back too.
            $script:KeptIn = $new
            Write-InstallState $root $appPassword $true
            Move-AppData $kept $new $root
            if ($TestFail -eq 'kill-after-kept') { [Environment]::Exit(9) }
            $n = Copy-UserAssets $kept $new $root
            Write-Ok "the data kept by the earlier uninstall is back (settings, keys, visitor photos, $n uploaded picture(s))"
        }

        Write-Step 'Settings (backend\.env) and the database'
        if (-not (Test-Path -LiteralPath (Join-Path $new 'backend\.env'))) {
            if ((Invoke-Setup $new @('set-env') (New-EnvText $appPassword $Plan $Import)) -ne 0) { throw 'backend\.env could not be written' }
        } else {
            if ((Invoke-Setup $new @('set-env') "DB_HOST=127.0.0.1`nDB_PORT=$($Plan.MySqlPort)`nPORT=$($Plan.Port)") -ne 0) { throw 'backend\.env could not be updated' }
        }
        Set-BluetoothEnv $new $app $Plan.Role ''
        if ($Import) {
            Restore-KioskDatabase $root $new (Join-Path $Import.Content 'database.sql')
            Write-Ok 'the database of the old PC is loaded'
            Import-DataFiles $Import $new
            $login = Get-AppDbLogin $new
            $db = [pscustomobject]@{ Client = (Get-MySqlPaths $root).Client; User = $login.User; Password = $login.Password; Port = $login.Port; HostName = '127.0.0.1'; Database = $login.Database }
            try { Update-ArchiveFolders $db (Join-Path $new 'backend\data') (Join-Path $app 'backend\data') "$($Import.Manifest.data)" }
            catch { Write-Note "the folders in the list of archive files could not be looked at, so the page Visitor Data Archive can show files as missing: $($_.Exception.Message)" }
        }
        # the kept database can still wait for its backup: this install was cut off in its database changes, or an update was, and
        # an older uninstall.cmd did not know the note of it
        $noteFile = Get-UnfinishedFile $root
        if (Test-Path -LiteralPath $noteFile) {
            $note = Read-UnfinishedNote $root
            if (-not $note) { Stop-Undecided $root }
            Write-Step "The database changes of build $($note.to) stopped half way: the backup from before them is loaded first"
            Confirm-PutBack $root $note $false
            Undo-Update $root $note
        }
        if ($Import -or $script:KeptIn) {
            $have = @(Get-AppliedMigrations $root $new)
            $unknown = @($have | Where-Object { @($Pkg.migrations) -notcontains $_ })
            if ($unknown.Count) { Stop-Here "the data comes from a newer kiosk than this package: its database has changes this package does not know ($($unknown -join ', ')). Use a newer package" $ExitRefused }
            # the kept data is changed the way an update does it: with a backup and the note next to it
            if ($script:KeptIn) { [void](Save-ChangeNote $root (Save-Backup $root $new $keptBuild) $keptBuild $Pkg $have ([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())) }
        }
        $setupArgs = @('install', '--role', $Plan.Role.ToLower(), '--non-interactive', '--admin-later')
        if ((Invoke-Setup $new $setupArgs) -ne 0) { throw 'the database setup did not finish (see above)' }
        if ($Admin) {
            $env:KIOSK_ADMIN_USER = $Admin.User
            $env:KIOSK_ADMIN_PASSWORD = $Admin.Password
            try { $code = Invoke-Setup $new @('set-admin') } finally { Remove-Item Env:\KIOSK_ADMIN_PASSWORD -ErrorAction SilentlyContinue; Remove-Item Env:\KIOSK_ADMIN_USER -ErrorAction SilentlyContinue }
            if ($code -ne 0) { throw 'the admin account could not be set' }
        }
        Test-Fail 'after-files'
        if (Test-Path -LiteralPath $noteFile) { Remove-File $noteFile }
        Move-Folder $new $app -Used
        if ($script:KeptIn) { $script:KeptIn = $app }

        if ($Plan.Role -eq 'WallPC') {
            Write-Step 'Wall PC: start at sign-in and a desktop link'
            Install-Shortcuts $info $app
        }
        Save-InstallInfo $root $info # when this fails, the photos still go back to data\kept
        $script:KeptIn = $null
        if (Test-Path -LiteralPath (Join-Path $root 'data\kept')) { [void](Remove-Tree (Join-Path $root 'data\kept')) }
        Remove-Item -LiteralPath (Join-Path $root 'data\install-state.json') -Force -ErrorAction SilentlyContinue
        return $info
    } catch {
        $err = $_
        if ("$($err.Exception.Message)" -notmatch '^STOP:') { Write-Bad $err.Exception.Message }
        Write-Step 'The install failed: undoing what it made'
        Undo-Fresh $Plan $info $rootExisted
        if ("$($err.Exception.Message)" -match '^STOP:') { throw $err }; throw [Management.Automation.RuntimeException]::new("STOP:$ExitFailed")
    } finally {
        if ($pwFile) { Remove-Item -LiteralPath $pwFile -Force -ErrorAction SilentlyContinue }
    }
}

function Install-Shortcuts($Info, [string]$App) {
    $root = $Info.root
    $shell = New-Object -ComObject WScript.Shell
    if ((Test-Path -LiteralPath $StartupLink) -and -not (Test-OwnShortcut $StartupLink $root)) { Write-Info "the shortcut of the older copy is replaced: $StartupLink" }
    $link = $shell.CreateShortcut($StartupLink)
    $link.TargetPath = Join-Path $App 'start-kiosk.cmd'
    $link.Arguments = '--logon'
    $link.WorkingDirectory = $App
    $link.WindowStyle = 7
    $link.Description = 'Starts the RP Xperience Centre Kiosk (added by install.cmd, removed by uninstall.cmd)'
    $link.Save()
    Add-Record $Info 'shortcut' $StartupLink 'starts at Windows sign-in (Startup folder shortcut)'
    Write-Ok "starts at Windows sign-in ($StartupLink)"
    Write-TextFile $DesktopLink ("[InternetShortcut]`r`nURL=https://localhost:$($Info.port)/admin`r`n")
    Add-Record $Info 'shortcut' $DesktopLink "desktop link to the admin page (https://localhost:$($Info.port)/admin)"
    Write-Ok "desktop link `"RP Xperience Centre Kiosk Admin`""
}

function Undo-Fresh($Plan, $Info, [bool]$RootExisted) {
    $root = $Plan.Root
    # the log moves back to the temp folder first: the undo may delete the install folder it was copied into
    if ($script:LogFile -and (Test-InsideRoot $root $script:LogFile)) {
        $tmpLog = Join-Path (Join-Path $env:TEMP 'rp-xperience-kiosk') (Split-Path $script:LogFile -Leaf)
        Copy-Item -LiteralPath $script:LogFile -Destination $tmpLog -Force -ErrorAction SilentlyContinue
        $script:LogFile = $tmpLog
    }
    try {
        Stop-KioskServers $root | Out-Null
        foreach ($it in @($Info.items | Where-Object { $_.type -eq 'shortcut' })) {
            if (Test-OwnShortcut $it.id $root) { Remove-Item -LiteralPath $it.id -Force -ErrorAction SilentlyContinue }
        }
        if ($Plan.Mode -eq 'process' -and (Test-Path -LiteralPath $root)) { Stop-KioskMySql $root $Plan.MySqlPort 'process' }
        # data kept by an earlier uninstall goes back where it was before anything is deleted
        if ($script:KeptIn -and (Test-Path -LiteralPath $script:KeptIn)) {
            Move-AppData $script:KeptIn (Join-Path $root 'data\kept\app') $root
            Write-Ok 'the data kept by the earlier uninstall is back in data\kept'
        }
        $script:KeptIn = $null
        $machine = @($Info.items | Where-Object { $_.type -eq 'service' -or $_.type -eq 'firewall' })
        $kept = Test-Path -LiteralPath (Join-Path $root 'data\kept')
        if ($kept) { $RootExisted = $true }
        if ($machine.Count -gt 0) {
            $rules = (@($Info.items | Where-Object { $_.type -eq 'firewall' } | ForEach-Object { $_.id }) -join ',')
            $args2 = @('-Action', 'Remove', '-Root', $root, '-RuleNames', $rules)
            if (-not $RootExisted) { $args2 += '-RemoveData' }
            $r = Invoke-Machine $args2
            if (-not $r.ok) {
                Write-Bad "the administrator's part of the undo did not finish: $($r.error)"
                if ($r.refused -or (Get-ServiceState)) { Write-Bad "the service or the firewall rule is still there. Run uninstall.cmd -InstallDir `"$root`" as administrator" }
            }
        }
        foreach ($sub in @('app.new', 'app')) { $p = Join-Path $root $sub; if (Test-Path -LiteralPath $p) { [void](Remove-Tree $p) } }
        if (-not $RootExisted -and (Test-Path -LiteralPath $root)) { [void](Remove-Tree $root) }
        elseif ($RootExisted -and -not $kept) {
            foreach ($sub in @('mysql', 'mysql-data')) {
                $p = Join-Path $root $sub
                if ((Test-Path -LiteralPath $p) -and @($Info.items | Where-Object { $_.id -eq $sub }).Count) { [void](Remove-Tree $p) }
            }
            Remove-Item -LiteralPath (Join-Path $root 'data\install-state.json') -Force -ErrorAction SilentlyContinue
            Remove-Item -LiteralPath (Get-InstallFile $root) -Force -ErrorAction SilentlyContinue
        }
        $left = @(@('app.new', 'app') + @(@('mysql', 'mysql-data') | Where-Object { $id = $_; @($Info.items | Where-Object { $_.id -eq $id }).Count }) | Where-Object { Test-Path -LiteralPath (Join-Path $root $_) })
        if ($left.Count -and -not $kept) {
            # the next run would take the rest for the files of somebody else, and refuse the folder
            $who = @($left | ForEach-Object { (Get-FolderHolders (Join-Path $root $_)).Who } | Where-Object { $_ })
            Write-Note "not everything of this install could be deleted$(if ($who.Count) { ". In the way: $($who -join ', and ')" })"
            foreach ($d in $left) { Write-Note "before you run install.cmd again, delete this folder by hand$(if ($d -like 'mysql*') { ', as an administrator' }): $(Join-Path $root $d)" }
        } elseif (Test-Path -LiteralPath $root) { Write-Note "kept in $root : the data of the earlier install (data\kept and mysql-data)$(if (Test-Path -LiteralPath (Get-UnfinishedFile $root)) { '. Its database can be half changed: the next run of install.cmd looks at that first' })" }
        else { Write-Ok "nothing of the install is left ($root is gone)" }
    } catch { Write-Bad "undo: $($_.Exception.Message)" }
}

# The backup folders that an update deletes. Each one holds the whole database of its day, so also visitors who were
# deleted since. The folder of this update always stays, and with it the four newest others that are not older than 90
# days. The age is read from the name, because a copied folder has new file dates. Other folders are left alone, also
# one that a person made from a backup ("... - Copy").
function Get-OldBackups([string]$Folder, [string]$OfThisUpdate) {
    $limit = (Get-Date).AddDays(-90)
    $kept = 1
    foreach ($d in @(Get-ChildItem -LiteralPath $Folder -Directory | Sort-Object Name -Descending)) {
        if ($d.Name -eq $OfThisUpdate -or $d.Name -notmatch '^(\d{8}-\d{6})-(build\d+|set-aside)$') { continue }
        $made = [datetime]::MinValue
        if (-not [datetime]::TryParseExact($Matches[1], 'yyyyMMdd-HHmmss', [Globalization.CultureInfo]::CurrentCulture, [Globalization.DateTimeStyles]::None, [ref]$made)) { continue }
        if ($d.Name -like '*-set-aside') { if ($made -lt $limit) { $d.FullName }; continue }
        if ($kept -lt 5 -and $made -ge $limit) { $kept++ } else { $d.FullName }
    }
}
# The database and the settings as they are now. The folder gets its name with the date once everything is in it, so half
# a backup never looks like a whole one.
function Save-Backup([string]$Root, [string]$App, $Build) {
    $backups = Join-Path $Root 'data\backups'
    $part = Join-Path $backups 'unfinished'
    [void](Remove-Tree $part)
    New-Item -ItemType Directory -Path $part -Force | Out-Null
    $sql = Join-Path $part 'database.sql'
    $last = Get-LastRows $Root $App # before the copy: a row that is saved between the two then counts as newer, and is never lost
    Backup-KioskDatabase $Root $App $sql
    Copy-Item -LiteralPath (Join-Path $App 'backend\.env') -Destination (Join-Path $part 'env.txt') -Force -ErrorAction Stop
    $settings = Join-Path $App 'backend\data'
    if (Test-Path -LiteralPath $settings) {
        $code = Invoke-Native 'robocopy.exe' @($settings, (Join-Path $part 'backend-data'), '/E', '/XD', 'archives', '/NFL', '/NDL', '/NJH', '/NJS', '/NP', '/R:2', '/W:2') -Quiet
        if ($code -ge 8) { throw "the settings could not be copied into the backup (robocopy exit code $code)" }
    }
    foreach ($name in @('database.sql', 'env.txt')) { Save-ToDisk (Join-Path $part $name) }
    $sum = Get-Sha256 $sql
    $folder = Get-StampedFolder $Root "build$Build"
    Move-Folder $part $folder
    return [pscustomobject]@{ Name = (Split-Path $folder -Leaf); Folder = $folder; Sha256 = $sum; LastRows = $last }
}

# The note "the database is being changed", just before the change. No note and $null when the database already has every
# change of the package. A change that stops half way is not in that list, so this cannot be asked afterwards
function Save-ChangeNote([string]$Root, $Backup, $From, $Pkg, $Have, [long]$StartedMs) {
    if (@($Pkg.migrations | Where-Object { $Have -notcontains $_ }).Count -eq 0) { return $null }
    $note = [pscustomobject]@{ from = $From; to = $Pkg.build; startedMs = $StartedMs; backup = $Backup.Name; backupSha256 = $Backup.Sha256; lastRows = $Backup.LastRows }
    Save-WholeJson (Get-UnfinishedFile $Root) $note
    return $note
}

# The order matters more than anything else here. The kiosk is closed before the backup, so nothing can be saved after
# it. The new version gets a copy of the settings file and leaves the old one alone, and the photos, keys and settings
# only move between the last two renames. So until then going back means: delete app.new and load the backup.
function Install-Update($Plan, $Pkg, $Info) {
    $root = $Plan.Root
    $app = Join-Path $root 'app'
    $new = Join-Path $root 'app.new'
    $old = Join-Path $root 'app.old'
    $closed = $false     # the kiosk is stopped and nothing can start it
    $migrated = $false   # the database changes of the new version have begun
    $inPlace = $false    # the new version is in app
    $note = $null        # those changes are in the database, and what is needed to take them back
    $checkFrom = $Info.build
    $checkStarted = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $checkWork = Join-Path $root 'data\update-check.json'
    try {
        foreach ($p in @($new, $old)) { if (Test-Path -LiteralPath $p) { throw "$p is left from an earlier update and could not be deleted. Close every window that shows it, or restart the PC, and try again" } }
        # Safe Update: the running version is checked first, so the new version can be compared with it after the switch
        Remove-Item -LiteralPath $checkWork -Force -ErrorAction SilentlyContinue
        if (-not $NoStart) {
            Write-Step 'Check the running version (start screen, database, feedback questions)'
            # a repair has just stopped it, and a version that does not run cannot be compared with
            if ($script:StartAfter) { $script:StartAfter = $false; Start-Kiosk $app; [void](Wait-KioskReady $app ([int]$Info.port)) }
            if (Test-TcpOpen ([int]$Info.port)) { [void](Invoke-UpdateCheck $app @('before', '--app', $app, '--port', "$($Info.port)", '--work', $checkWork, '--from', "$checkFrom", '--to', "$($Pkg.build)")) }
            else { Write-Note "the running version does not answer on port $($Info.port), so the new version will not be compared with it" }
        }
        Write-Step "Kiosk build $($Info.build) to $($Pkg.build)"
        New-Item -ItemType Directory -Path $new -Force | Out-Null
        $code = Invoke-Native $Tar @('-xf', (Join-Path $PackageDir 'payload\app.zip'), '-C', $new) -Quiet
        if ($code -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $new 'runtime\node\node.exe'))) { throw "tar could not unpack the kiosk files (exit code $code)" }
        Write-Ok "build $($Pkg.build) unpacked next to the running one"

        Write-Step 'Close the kiosk and back up'
        $script:StartAfter = $false
        $closed = $true
        Close-App $app
        $n = Stop-KioskServers $root
        if ($n) { Write-Ok "kiosk servers stopped ($n node process(es) of this folder)" } else { Write-Ok 'the kiosk servers were not running' }
        if (-not (Start-KioskMySql $root ([int]$Info.mysqlPort) $Info.mode)) { throw "the kiosk's MySQL does not answer on port $($Info.mysqlPort)" }
        $backup = Save-Backup $root $app $Info.build
        $before = @(Get-AppliedMigrations $root $app)
        Write-Ok "backup of the database and settings in $($backup.Folder)"
        # only now: this backup is whole, and it can be the only one that is left
        foreach ($d in @(Get-OldBackups (Join-Path $root 'data\backups') $backup.Name)) {
            if (Remove-Tree $d) { Write-Info "an old backup was deleted: $d" }
            else { Write-Note "an old backup could not be deleted, the next update tries again: $d" }
        }

        if ((Compare-MySqlVersion $Pkg.mysql $Info.mysqlVersion) -ne 0 -or [int]$Plan.MySqlPort -ne [int]$Info.mysqlPort) {
            Write-Step "MySQL $($Info.mysqlVersion) to $($Pkg.mysql)"
            Update-MySql $Plan $Pkg $Info
        }

        Write-Step 'Settings and database changes of the new version'
        Copy-Item -LiteralPath (Join-Path $app 'backend\.env') -Destination (Join-Path $new 'backend\.env') -Force -ErrorAction Stop
        if ((Invoke-Setup $new @('set-env') "DB_PORT=$($Plan.MySqlPort)`nPORT=$($Plan.Port)") -ne 0) { throw 'backend\.env could not be updated' }
        Set-BluetoothEnv $new $app $Plan.Role $Info.role
        $count = Copy-UserAssets $app $new
        $note = Save-ChangeNote $root $backup $Info.build $Pkg $before $checkStarted
        $migrated = $true
        if ((Invoke-Setup $new @('install', '--role', $Plan.Role.ToLower(), '--non-interactive', '--admin-later')) -ne 0) { throw 'the database update did not finish (see above)' }
        Test-Fail 'after-migrations'

        Write-Step 'Switch to the new version'
        # what the setup made here itself (empty folders) must not stand in the way of the real photos and settings
        foreach ($rel in @($DataItems | Where-Object { $_ -ne 'backend\.env' })) { if (-not (Remove-Tree (Join-Path $new $rel))) { throw "$new\$rel could not be deleted" } }
        Save-ToDisk (Join-Path $new 'backend\.env')
        Move-App $root $app $old
        Move-AppData $old $new $root
        # from here the database belongs to the new version. A power cut before the next line is finished by the next run
        if ($note) { Remove-File (Get-UnfinishedFile $root) }
        Move-App $root $new $app
        $inPlace = $true
        $next = $Info.PSObject.Copy()
        $next.build = $Pkg.build
        $next.commit = $Pkg.commit
        $next.role = $Plan.Role
        $next.port = $Plan.Port
        $next.updatedAt = (Get-Date).ToString('s')
        if ("$env:KIOSK_PACKAGE_SOURCE") { $next.source = "$env:KIOSK_PACKAGE_SOURCE" }
        if (@($next.items | Where-Object { $_.id -eq 'app' }).Count -eq 0) { Add-Record $next 'folder' 'app' "kiosk program files in $app" }
        Write-Ok "build $($Pkg.build) is now in $app, with the settings, keys, visitor photos and logs ($count uploaded picture(s) copied)"
        if ($Plan.Role -eq 'WallPC') { Install-Shortcuts $next $app }
        if (-not $NoStart) {
            Start-Kiosk $app
            if (-not (Wait-KioskReady $app $Plan.Port)) { throw 'the new version did not start both servers (the line above says which one did not answer)' }
            Test-Fail 'after-start'
            # the old version is only deleted once the new one passes every step that worked before the update
            Write-Step 'Check the new version (start screen, database, feedback questions)'
            $checkCode = Invoke-UpdateCheck $app @('after', '--app', $app, '--port', "$($Plan.Port)", '--work', $checkWork, '--from', "$checkFrom", '--to', "$($Pkg.build)")
            if ($checkCode -eq $CheckRegressionExit) {
                if (Test-CheckRegression $checkWork $checkFrom $Pkg.build) { throw 'the new version failed a visitor path step that worked before the update (see above)' }
                Write-Note 'the result file of the update check does not match this update, so the new version stays'
            }
        }
        # only now: until then the next run sees that the check was not passed, and says so
        Save-InstallInfo $root $next
        [void](Remove-AppFolder $old $app $root)
        Save-UpdateNote $root $app 'kept' $checkFrom $Pkg.build $checkStarted $null $migrated $false
        return $next
    } catch {
        $err = $_
        $code = $ExitFailed
        $reason = "$($err.Exception.Message)"
        if ($reason -match '^STOP:(\d+)$') { $code = [int]$Matches[1]; $reason = 'the update was stopped (the install log has the reason)' } else { Write-Bad $reason }
        if (-not $closed) {
            if (-not (Remove-AppFolder $new $app $root)) { Write-Note "$new could not be deleted, the next run tries again" }
            Write-Ok "nothing was changed: build $($Info.build) is still in $app"
            throw [Management.Automation.RuntimeException]::new("STOP:$code")
        }
        Write-Step 'The update failed: putting the previous version back'
        try {
            # without database changes a full disk must not stop the way back: the folders are only renamed
            if ($inPlace) { try { Close-App $app } catch { if ($note) { throw } } }
            [void](Stop-KioskServers $root)
            if ($inPlace -and -not (Test-OldApp $old)) { throw "the version from before is not whole any more in $old" }
            if ($note) {
                Confirm-PutBack $root $note $inPlace
                # the swap deleted it: for a power cut from here on
                if (-not (Test-Path -LiteralPath (Get-UnfinishedFile $root))) { Save-WholeJson (Get-UnfinishedFile $root) $note }
            }
            Undo-Update $root $note
            Save-UpdateNote $root $app 'put-back' $checkFrom $Pkg.build $checkStarted $reason $migrated ([bool]$note)
        } catch {
            if ("$($_.Exception.Message)" -match '^STOP:(\d+)$') { $code = [int]$Matches[1] } else { Write-Bad "putting the previous version back failed: $($_.Exception.Message). Run install.cmd again: it goes on from here" }
            if (-not (Test-Path -LiteralPath (Get-UnfinishedFile $root))) {
                # nothing has to be put back any more, so the kiosk is not left closed: this is what the next run would do
                try { Repair-Leftovers $root } catch { if ("$($_.Exception.Message)" -notmatch '^STOP:') { Write-Bad "$($_.Exception.Message). Run install.cmd again" } }
            }
        }
        $script:StartAfter = $true
        throw [Management.Automation.RuntimeException]::new("STOP:$code")
    }
}
function Update-MySql($Plan, $Pkg, $Info) {
    $root = $Plan.Root
    if ((Compare-MySqlVersion $Pkg.mysql $Info.mysqlVersion) -lt 0) { Stop-Here "the package brings MySQL $($Pkg.mysql), older than the installed $($Info.mysqlVersion); a database is never opened by an older MySQL" $ExitRefused }
    if ($Info.mode -eq 'service') {
        $r = Invoke-Machine @('-Action', 'Prepare', '-Root', $root, '-UserSid', (Get-UserSid), '-MySqlZip', (Join-Path $PackageDir 'payload\mysql.zip'), '-MySqlVersion', $Pkg.mysql, '-MySqlPort', "$($Plan.MySqlPort)", '-ServerPort', "$($Plan.Port)", '-Service')
        if (-not $r.ok) { throw "the MySQL update needs administrator rights: $($r.error)" }
    } else {
        $m = Get-MySqlPaths $root
        # both folders are only renamed, so after a power cut mysql is whole or missing (Repair-MySqlFiles)
        $next = Join-Path $root 'mysql.new'
        $oldDir = Join-Path $root 'mysql.old'
        if (-not (Remove-Tree $oldDir)) { throw "$oldDir could not be deleted" }
        $replace = (Compare-MySqlVersion $Pkg.mysql $Info.mysqlVersion) -ne 0
        if ($replace) { [void](Expand-MySql $root (Join-Path $PackageDir 'payload\mysql.zip')) }
        Stop-KioskMySql $root ([int]$Info.mysqlPort) 'process'
        if ($replace) {
            Move-Folder $m.Base $oldDir -Used
            # without its program files there is no database for the version that runs again after this
            try { Move-Folder $next $m.Base } catch { Move-Folder $oldDir $m.Base; throw }
        }
        Write-MySqlIni $root $Plan.MySqlPort
        if (-not (Start-KioskMySql $root $Plan.MySqlPort 'process')) {
            # the previous program files and my.ini (old version, old port) come back, and that MySQL runs again
            Stop-KioskMySql $root $Plan.MySqlPort 'process'
            if ($replace) { Move-Folder $m.Base $next; Move-Folder $oldDir $m.Base; [void](Remove-Tree $next) }
            else { Write-MySqlIni $root ([int]$Info.mysqlPort) }
            [void](Start-KioskMySql $root ([int]$Info.mysqlPort) 'process')
            throw "MySQL $($Pkg.mysql) did not start (see $($m.Data)\mysqld.err); the previous MySQL is back"
        }
        [void](Remove-Tree $oldDir)
    }
    # from here the record and the running app use the new MySQL, whatever happens to the rest of the update
    if ([int]$Plan.MySqlPort -ne [int]$Info.mysqlPort) {
        if ((Invoke-Setup (Join-Path $root 'app') @('set-env') "DB_PORT=$($Plan.MySqlPort)") -ne 0) { throw 'backend\.env could not be given the new MySQL port' }
    }
    $Info.mysqlVersion = $Pkg.mysql
    $Info.mysqlPort = $Plan.MySqlPort
    Save-InstallInfo $root $Info
    Write-Ok "MySQL $($Pkg.mysql) runs on port $($Plan.MySqlPort) (the data is kept)"
}
function Show-Done($Info, [bool]$Started) {
    $root = $Info.root
    $app = Join-Path $root 'app'
    Write-Step 'Done'
    Write-Ok "RP Xperience Centre Kiosk build $($Info.build) is installed in $root ($($Info.role), MySQL as $(Get-ModeText $Info.mode))"
    Write-Info "Admin page    https://localhost:$($Info.port)/admin  (the browser warns once about the kiosk's own certificate)"
    foreach ($ip in @(Get-LanAddresses)) { Write-Info "Tablets       https://${ip}:$($Info.port)" }
    if ($Started) { Write-Info 'Running now   the kiosk window is minimised on the taskbar' }
    if ($Info.role -eq 'WallPC') { Write-Info 'Starts        by itself at Windows sign-in' } else { Write-Info "Start         $app\start-kiosk.cmd" }
    Write-Info "Status        $app\kiosk-status.cmd"
    Write-Info "Certificate   $app\kiosk-cert.cmd trust  (this PC's browser stops warning about the kiosk's certificate)"
    if ((Get-EnvValue (Read-EnvLines (Join-Path $app 'backend\.env')) 'BLUETOOTH_SCANNER' 'off') -ceq 'on') { Write-Info 'Bluetooth     the asset scanner is on (Assets page); install.cmd -Bluetooth off turns it off' }
    else { Write-Info 'Bluetooth     the asset scanner is off; install.cmd -Bluetooth on turns it on' }
    Write-Info "Update       $app\update.cmd (downloads the newest package), or install.cmd of a newer package"
    Write-Info "Uninstall     $app\uninstall.cmd  (visitor data is kept unless -RemoveData is added)"
    Write-Info "Move to a PC  $app\export-data.cmd, then install.cmd -ImportData <file> on the new PC"
    Write-Info "Log file      $script:LogFile"
}

# ---------------------------------------------------------------- main
function Invoke-Install {
    Write-Host ''
    Write-Host 'RP Xperience Centre Kiosk installer' -ForegroundColor White
    if ($DryRun) { Write-Host 'Dry run: nothing is changed.' -ForegroundColor DarkGray }
    if ($Check) { Write-Host 'Check only: nothing is changed.' -ForegroundColor DarkGray }

    Write-Step 'Package'
    $pkg = Test-Package

    $root = $InstallDir
    if (-not $root) { $root = $DefaultRoot }
    $root = [IO.Path]::GetFullPath($root).TrimEnd('\')
    Write-Info "Install folder: $root"

    # without a record of this installer the folder belongs to somebody else, or nobody knows what is in it
    $ours = (Get-InstallInfo $root) -or (Test-Path -LiteralPath (Join-Path $root 'data\install-state.json'))
    if ($ours -and -not $Check -and -not $DryRun) { Enter-UpdateLock $root; $script:RepairedRoot = $root; Repair-Leftovers $root }
    elseif ($ours -and (Get-UnfinishedUpdate $root)) { Write-Note "$(Get-UnfinishedUpdate $root), without -Check and -DryRun" }
    $info = Get-InstallInfo $root
    if ($info -and -not (Test-Path -LiteralPath (Join-Path $root 'app'))) {
        Write-Note "an install record is in $root, but its program files are not: it is installed again (the data is kept)"
        $info = $null
    }
    $action = Compare-Build $pkg $info
    if ($OnlyNewer) {
        if ($action -eq 'fresh') { Stop-Here 'no existing kiosk installation to update' $ExitRefused }
        if ($action -in @('repair', 'older')) {
            Write-Ok "build $($info.build) is already current or newer than build $($pkg.build)"
            return $ExitOk
        }
    }
    # the nightly update does not try again a build that was put back after its database changes had started: it would
    # most likely fail the same way every night. A newer build is tried as usual, and update.cmd still tries this one.
    if ($OnlyNewer -and $NonInteractive -and $action -eq 'update') {
        $putBackAt = Get-LastPutBack $root $pkg.build
        if ($putBackAt) {
            Write-Note "build $($pkg.build) was put back after a failed update ($putBackAt), so the nightly update does not try it again; run update.cmd to try it by hand"
            return $ExitOk
        }
    }
    if ($Update -and $action -eq 'fresh') { Stop-Here "nothing is installed in $root yet: run install.cmd (without -Update)" $ExitRefused }
    if ($ImportData -and $action -ne 'fresh') { Stop-Here "the kiosk is already installed in $root. Data from an old PC is only loaded into a new install: uninstall with -RemoveData first, or choose another -InstallDir." $ExitRefused }
    if ($action -eq 'older') {
        if (-not $AllowDowngrade) { Stop-Here "build $($info.build) is installed and this package is the older build $($pkg.build): it was not installed. Add -AllowDowngrade to go back anyway." $ExitRefused }
        $action = 'update'
        Write-Note "going back from build $($info.build) to $($pkg.build) (-AllowDowngrade)"
    }
    if ($info) {
        $have = @()
        # the database is asked which changes it has, so MySQL is started for that (not on a check or a dry run)
        if (-not $Check -and -not $DryRun) { [void](Start-KioskMySql $root ([int]$info.mysqlPort) $info.mode) }
        if (Test-TcpOpen ([int]$info.mysqlPort)) { $have = @(Get-AppliedMigrations $root (Join-Path $root 'app')) }
        $unknown = @($have | Where-Object { @($pkg.migrations) -notcontains $_ })
        if ($unknown.Count) { Stop-Here "the database already has changes this package does not know ($($unknown -join ', ')): it is older than the data, so it was not installed" $ExitRefused }
    }
    switch ($action) {
        'fresh' { Write-Ok 'nothing installed yet: a new install' }
        'update' { Write-Ok "build $($info.build) is installed: it is updated to build $($pkg.build), keeping all data" }
        'repair' { Write-Ok "build $($pkg.build) is already installed: it is repaired (files put back, settings and data kept)" }
    }

    # what to do: options, the earlier install's settings, or the answers
    $plan = [pscustomobject]@{ Root = $root; Action = $action; Role = $Role; Port = $Port; MySqlPort = $MySqlPort; Mode = 'process'; NeedsAdmin = $false }
    $admin = $null
    if ($info) {
        if (-not $plan.Role) { $plan.Role = $info.role }
        if (-not $plan.Port) { $plan.Port = [int]$info.port }
        if (-not $plan.MySqlPort) { $plan.MySqlPort = [int]$info.mysqlPort }
        $plan.Mode = $info.mode
        $plan.NeedsAdmin = ($plan.Mode -eq 'service' -and ((Compare-MySqlVersion $pkg.mysql $info.mysqlVersion) -ne 0 -or $plan.MySqlPort -ne [int]$info.mysqlPort))
    } else {
        if (-not $plan.Role) {
            if ($NonInteractive) { $plan.Role = 'Laptop' }
            else {
                Write-Host ''
                Write-Host '         Where will this copy run?'
                Write-Host '           1  Laptop   for testing and development (nothing starts by itself)'
                Write-Host '           2  Wall PC  the kiosk server at the centre (starts at sign-in, desktop link, firewall rule for tablets)'
                if ((Read-Answer 'Type 1 or 2' '1') -eq '2') { $plan.Role = 'WallPC' } else { $plan.Role = 'Laptop' }
            }
        }
        if (-not $plan.Port) { $plan.Port = [int](Read-Answer 'Port of the kiosk server (tablets connect to it)' '3000') }
        if (-not $plan.MySqlPort) { $plan.MySqlPort = [int](Read-Answer "Port of the kiosk's own MySQL (this PC only)" '3307') }
        if (-not $ImportData -and -not $NonInteractive -and -not (Test-Path -LiteralPath (Join-Path $root 'data\kept\app'))) {
            $ImportData = Read-Answer 'Moving from an old PC? Path of its data file from export-data.cmd (Enter to skip)' ''
        }
        $wantService = -not $NoService
        if ($wantService -and $plan.Role -eq 'Laptop' -and -not (Test-Admin) -and -not $NonInteractive) {
            $wantService = Confirm-Choice 'Run MySQL as a Windows service? It starts with Windows and needs administrator rights once' $true
        }
        if ($wantService -and $plan.Role -eq 'Laptop' -and -not (Test-Admin) -and $NonInteractive) { $wantService = $false }
        if ($wantService) { $plan.Mode = 'service' }
        $plan.NeedsAdmin = ($plan.Mode -eq 'service' -or ($plan.Role -eq 'WallPC' -and -not $NoFirewall))
    }
    Write-Info "Role: $($plan.Role), kiosk server port $($plan.Port), MySQL port $($plan.MySqlPort), MySQL as $(Get-ModeText $plan.Mode)"

    Write-Step 'Checks before installing'
    $problems = Test-Before $plan $pkg
    if ($Check) {
        Write-Host ''
        if ($problems) { Write-Bad "$problems check(s) failed"; return $ExitRefused }
        Write-Ok 'every check passed: install.cmd can install here'
        return $ExitOk
    }
    if ($problems) { Stop-Here "$problems check(s) failed (see above): nothing was $(if ($action -eq 'fresh') { 'installed' } else { 'updated' })" $ExitRefused }

    if ($DryRun) {
        Write-Step 'What the install would do'
        if ($action -eq 'fresh') {
            if ($plan.Mode -eq 'service') { Write-Would "ask for administrator rights once, then: make $root (administrators own it; $env:USERNAME owns app and data), unpack MySQL $($pkg.mysql), set up its data folder and the service $ServiceName (own account $ServiceAccount, port $($plan.MySqlPort), this PC only)" }
            else { Write-Would "make $root (only $env:USERNAME, SYSTEM and administrators), unpack MySQL $($pkg.mysql), set up its data folder and run it as a program of $env:USERNAME on port $($plan.MySqlPort)" }
            if ($plan.Role -eq 'WallPC' -and -not $NoFirewall) { Write-Would "add the firewall rule `"$FirewallName`" (TCP $($plan.Port), Private and Domain networks)" }
            Write-Would "unpack kiosk build $($pkg.build) with Node.js $($pkg.node) into $root\app"
            Write-Would 'write backend\.env with new random keys and passwords, load the database tables, apply every database change'
            if ($ImportData) { Write-Would "load the database, keys, photos and settings from $ImportData" } else { Write-Would 'set the first admin account (asked, never the default password)' }
            if ($plan.Role -eq 'WallPC') { Write-Would 'add the Startup shortcut and the desktop link' }
            $scannerOn = ($Bluetooth -eq 'on' -or (-not $Bluetooth -and $plan.Role -eq 'WallPC'))
            Write-Would "point backend\.env at the Python inside the install; the Bluetooth asset scanner is $(if ($scannerOn) { 'on' } else { 'off' })"
        } else {
            Write-Would "unpack build $($pkg.build) next to the running one, then close the kiosk and back up the database and settings into data\backups"
            if ((Compare-MySqlVersion $pkg.mysql $info.mysqlVersion) -ne 0) { Write-Would "replace MySQL $($info.mysqlVersion) with $($pkg.mysql), keeping its data" }
            Write-Would 'apply the new database changes, and move settings, keys, photos and logs into the new version'
            if ($Bluetooth) { Write-Would "turn the Bluetooth asset scanner $Bluetooth in backend\.env" }
            Write-Would 'switch to it; if anything fails, put the previous version and the database back'
        }
        if (-not $NoStart) { Write-Would 'start the kiosk and wait until the admin page and the kiosk screen server answer' }
        Write-Host ''
        Write-Host '   Dry run finished: nothing was changed.'
        return $ExitOk
    }

    if ($action -eq 'fresh') {
        $import = $null
        if ($ImportData) {
            if (Test-Path -LiteralPath (Join-Path $root 'data\kept\app')) { Stop-Here "$root holds data kept by an earlier uninstall; load an old PC's data into a new folder instead (-InstallDir)" $ExitRefused }
            $import = Open-ImportFile $ImportData
        } elseif (-not (Test-Path -LiteralPath (Join-Path $root 'data\kept\app'))) {
            $admin = Read-AdminAccount
        }
        try { $info = Install-Fresh $plan $pkg $admin $import } finally { if ($import) { [void](Remove-Tree $import.Work) } }
        $started = $false
        if (-not $NoStart) {
            Write-Step 'Start and check'
            Start-Kiosk (Join-Path $root 'app')
            if (Wait-KioskReady (Join-Path $root 'app') $plan.Port) { $started = $true; Write-Ok 'the kiosk runs: the admin page and the kiosk screen server answer' }
            else { Write-Bad "the kiosk was installed, but its servers did not both answer (https://localhost:$($plan.Port)/admin and port $KioskServerPort); run kiosk-status.cmd"; Show-Done $info $false; return $ExitFailed }
        }
        Show-Done $info $started
    } else {
        $info = Install-Update $plan $pkg $info
        Show-Done $info (-not $NoStart)
    }
    if ($script:AdminMissing) { Write-Note 'an administrator step is missing (see above): run install.cmd again and allow it'; return $ExitNeedsAdmin }
    return $ExitOk
}

$null = Start-KioskLog 'install'
if (-not (Enter-InstallLock)) { Write-Bad 'another install or uninstall of the kiosk is running; wait for it to finish'; exit $ExitRefused }
$exitCode = $ExitFailed
$script:StartAfter = $false   # a repair stopped the servers, and no update has started them again
$script:RepairedRoot = $null
try {
    $exitCode = Invoke-Install
} catch {
    $msg = "$($_.Exception.Message)"
    if ($msg -match '^STOP:(\d+)$') { $exitCode = [int]$Matches[1] }
    else { Write-Bad $msg; $exitCode = $ExitFailed }
    Write-Host ''
    Write-Info "Log file: $script:LogFile"
} finally {
    Exit-UpdateLock
    Exit-InstallLock
}
# the kiosk was stopped for a repair and this run did not get to an update that starts it again
if ($script:StartAfter -and -not $NoStart) {
    $app = Join-Path $script:RepairedRoot 'app'
    if ((Test-Path -LiteralPath (Join-Path $app 'start-kiosk.cmd')) -and -not (Test-AppClosed $app)) {
        Write-Step 'Start the kiosk again after the repair'
        Start-Kiosk $app
        if (Wait-KioskReady $app ([int](Get-InstallInfo $script:RepairedRoot).port)) { Write-Ok 'the kiosk runs again' } else { Write-Note 'the kiosk did not answer yet; run kiosk-status.cmd' }
    }
}
Write-Log 'END' "exit code $exitCode"
exit $exitCode
# <Jun Kai end>
