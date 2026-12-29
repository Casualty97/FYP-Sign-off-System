# Owner: Role 3, Jun Kai.
# Shared by the command line installer (Install-Kiosk.ps1), the uninstaller, the administrator helper and the
# start script. Windows PowerShell 5.1 is all a fresh PC has, so: ASCII only, no && or ?? or ternaries here.
# Hibernate and wake timers belong to Role 4 (Ryan), so nothing here touches the power plan.
# <Jun Kai start>
$ErrorActionPreference = 'Continue'
# Windows PowerShell started from a PowerShell 7 window inherits PowerShell 7's module folders and then misses its
# own cmdlets (Get-FileHash, Get-NetTCPConnection...): it uses only its own folders here
if ($PSVersionTable.PSEdition -ne 'Core') {
    $env:PSModulePath = (Join-Path $env:ProgramFiles 'WindowsPowerShell\Modules') + ';' + (Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\Modules')
}

# Windows' own tar (bsdtar, opens zip files). A PATH with Git's usr\bin would find GNU tar first, which cannot.
$Tar = Join-Path $env:SystemRoot 'System32\tar.exe'
$KioskTitle = 'RP Xperience Centre Kiosk'
$DefaultRoot = 'C:\RPXperienceKiosk'
$ServiceName = 'RPXKioskMySQL'
$ServiceDisplay = 'RP Xperience Centre Kiosk database'
$ServiceAccount = "NT SERVICE\$ServiceName"
$FirewallGroup = 'RP Xperience Centre Kiosk'
$FirewallName = 'RP Xperience Centre Kiosk - tablets to the kiosk server'
$KioskServerPort = 3003
$DbName = 'dp_kiosk_db'
$DbUser = 'kiosk_user'
$StartupLink = Join-Path ([Environment]::GetFolderPath('Startup')) 'RP Xperience Centre Kiosk.lnk'
$DesktopLink = Join-Path ([Environment]::GetFolderPath('Desktop')) 'RP Xperience Centre Kiosk Admin.url'
# What the app writes inside its own folder. An update moves these into the new version, uninstall keeps them.
$DataItems = @('backend\.env', 'backend\data', 'backend\certs', 'backend\cache', 'uploads', 'logs')
# The AI model the app downloads on first use: carried over too, unless the new version already brings one
$ModelCache = 'node_modules\@xenova\transformers\.cache'
$ExitOk = 0
$ExitFailed = 1
$ExitNeedsAdmin = 2
$ExitRefused = 3
$SidSystem = 'S-1-5-18'
$SidAdmins = 'S-1-5-32-544'
$SidCreatorOwner = 'S-1-3-0'

# ---- output and the log file ----
$script:LogFile = $null
function Start-KioskLog([string]$Name) {
    $dir = Join-Path $env:TEMP 'rp-xperience-kiosk'
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $script:LogFile = Join-Path $dir ($Name + '-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + "-$PID.log")
    Write-Log 'START' "$Name, PowerShell $($PSVersionTable.PSVersion), Windows $([Environment]::OSVersion.Version), user $env:USERNAME"
    return $script:LogFile
}
function Use-KioskLog([string]$Path) { $script:LogFile = $Path }
# Copies the log into the install's own logs folder once that folder exists, and keeps writing there
function Move-KioskLog([string]$Root) {
    if (-not $script:LogFile -or -not (Test-Path -LiteralPath $script:LogFile)) { return }
    $dir = Join-Path $Root 'data\logs'
    try {
        if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        $target = Join-Path $dir (Split-Path $script:LogFile -Leaf)
        if ($target -ne $script:LogFile) {
            Copy-Item -LiteralPath $script:LogFile -Destination $target -Force
            $script:LogFile = $target
        }
    } catch { }
}
function Write-Log([string]$Level, [string]$Text) {
    if (-not $script:LogFile) { return }
    $line = '{0} {1,-5} {2}' -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $Level, $Text
    try { [IO.File]::AppendAllText($script:LogFile, $line + "`r`n") } catch { }
}
function Write-Step([string]$Text) { Write-Host ''; Write-Host "== $Text" -ForegroundColor Cyan; Write-Log 'STEP' $Text }
function Write-Ok([string]$Text) { Write-Host "   ok    $Text" -ForegroundColor Green; Write-Log 'OK' $Text }
function Write-Info([string]$Text) { Write-Host "         $Text"; Write-Log 'INFO' $Text }
function Write-Note([string]$Text) { Write-Host "   note  $Text" -ForegroundColor Yellow; Write-Log 'NOTE' $Text }
function Write-Bad([string]$Text) { Write-Host "   error $Text" -ForegroundColor Red; Write-Log 'ERROR' $Text }
function Write-Would([string]$Text) { Write-Host "   would $Text" -ForegroundColor DarkGray; Write-Log 'WOULD' $Text }

# Runs a program, shows and logs every line it prints, returns its exit code
function Invoke-Native([string]$Exe, [string[]]$Arguments, [switch]$Quiet) {
    Write-Log 'RUN' ((Split-Path $Exe -Leaf) + ' ' + ($Arguments -join ' '))
    & $Exe @Arguments 2>&1 | ForEach-Object {
        $text = "$_"
        if ($text.Trim()) {
            if ($Quiet) { Write-Log 'OUT' $text } else { Write-Info $text }
        }
    }
    return $LASTEXITCODE
}

# One argument for Start-Process, which joins its list with spaces and quotes nothing itself
function ConvertTo-Arg([string]$Value) {
    if ($Value -eq '') { return '""' }
    if ($Value -notmatch '[\s"]') { return $Value }
    return '"' + ($Value -replace '"', '\"') + '"'
}

function Test-Admin {
    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    return $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
}
function Get-UserSid { return [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }

# A yes/no question; without anyone to answer (-NonInteractive) the default is taken, so a risky one defaults to no
function Confirm-Choice([string]$Question, [bool]$Default) {
    if ($script:NonInteractive) { return $Default }
    $hint = '[y/N]'
    if ($Default) { $hint = '[Y/n]' }
    $answer = Read-Host "         $Question $hint"
    Write-Log 'ASK' "$Question -> $answer"
    if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
    return $answer.Trim().ToLower().StartsWith('y')
}
function Read-Answer([string]$Question, [string]$Default) {
    if ($script:NonInteractive) { return $Default }
    $answer = Read-Host "         $Question [$Default]"
    Write-Log 'ASK' "$Question -> $answer"
    if ([string]::IsNullOrWhiteSpace($answer)) { return $Default }
    return $answer.Trim()
}
# Typed hidden, never written to the log
function Read-Secret([string]$Question) {
    $secure = Read-Host "         $Question" -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
    try { return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
}

function Get-Sha256([string]$Path) {
    $sha = [Security.Cryptography.SHA256]::Create()
    $stream = [IO.File]::OpenRead($Path)
    try { return (($sha.ComputeHash($stream) | ForEach-Object { $_.ToString('x2') }) -join '') } finally { $stream.Dispose(); $sha.Dispose() }
}

function New-Secret([int]$Bytes = 32) {
    $buffer = New-Object byte[] $Bytes
    $rng = New-Object Security.Cryptography.RNGCryptoServiceProvider
    $rng.GetBytes($buffer)
    $rng.Dispose()
    return (($buffer | ForEach-Object { $_.ToString('x2') }) -join '')
}

# Text files without the byte order mark PowerShell 5.1 adds (dotenv and MySQL would read it as part of the text)
function Write-TextFile([string]$Path, [string]$Text) {
    [IO.File]::WriteAllText($Path, $Text, (New-Object Text.UTF8Encoding $false))
}
function Read-JsonFile([string]$Path) {
    for ($try = 1; $true; $try++) {
        if (-not (Test-Path -LiteralPath $Path)) { return $null }
        # another program can hold the file for a moment, and that must not look like a damaged file
        try { $text = [IO.File]::ReadAllText($Path); break } catch { if ($try -ge 6) { return $null } }
        Start-Sleep -Milliseconds 500
    }
    try { return ($text | ConvertFrom-Json) } catch { return $null }
}
function Write-JsonFile([string]$Path, $Value) {
    Write-TextFile $Path ($Value | ConvertTo-Json -Depth 8)
}

# Antivirus can hold a file for a moment, so a step with one file is tried a few times
function Invoke-Patiently([string]$What, [scriptblock]$Step) {
    for ($try = 1; $true; $try++) {
        try { & $Step; return } catch { if ($try -ge 6) { throw "could not ${What}: $($_.Exception.Message)" } }
        Start-Sleep -Milliseconds 500
    }
}
function Save-ToDisk([string]$Path) {
    Invoke-Patiently "save $Path" { $s = [IO.File]::Open($Path, 'Open', 'ReadWrite', 'Read'); try { $s.Flush($true) } finally { $s.Dispose() } }
}
# Takes the place of $To in one step when it is there, so there is never a moment without that file
function Move-File([string]$From, [string]$To) {
    Invoke-Patiently "move $From to $To" { if ([IO.File]::Exists($To)) { [IO.File]::Replace($From, $To, [NullString]::Value) } else { [IO.File]::Move($From, $To) } }
}
function Remove-File([string]$Path) { Invoke-Patiently "delete $Path" { [IO.File]::Delete($Path) } }
# Written beside its place, pushed to the disk and then renamed: a power cut leaves the old file or the new one, never half
function Copy-WholeFile([string]$From, [string]$To) {
    Invoke-Patiently "copy $From" { [IO.File]::Copy($From, "$To.part", $true) }
    Save-ToDisk "$To.part"
    Move-File "$To.part" $To
    Save-ToDisk $To # now the new name is on the disk too
}
function Save-WholeJson([string]$Path, $Value) {
    Write-JsonFile "$Path.part" $Value
    Save-ToDisk "$Path.part"
    Move-File "$Path.part" $Path
    Save-ToDisk $Path
}
# A new folder under data\backups with the time in its name, never one that is there already (two in the same second, or
# a clock that was set back)
function Get-StampedFolder([string]$Root, [string]$End) {
    while ($true) {
        $path = Join-Path $Root "data\backups\$(Get-Date -Format 'yyyyMMdd-HHmmss')-$End"
        if (-not (Test-Path -LiteralPath $path)) { return $path }
        Start-Sleep -Milliseconds 300
    }
}

# ---- where an update stands ----
# Two facts on the disk say it, and every script reads only these two:
#   1. The app is closed: its real start file is put away and a stop sign (app-closed.js) stands in its place. The
#      installer closes the app before the backup, so from then on no visitor can save anything, in any version.
#   2. The note data\update-unfinished.json: the database is being changed, so this update has to be taken back. It is
#      written just before the first change and deleted just before the new version takes its place. An update without a
#      database change never has one.
# What the next run does with them (Repair-Leftovers):
#   no note, app is there      app is the right version: leftovers are cleared and it is opened. The database stays.
#   no note, app is missing    only the last rename of the update was cut off: it is finished.
#   a note                     the version before the update and its database go back, then the note is deleted.
$StartFile = 'startAll.js'
$PutAwayFile = 'startAll.put-away.js'
function Test-AppClosed([string]$App) { return (Test-Path -LiteralPath (Join-Path $App $PutAwayFile)) }
function Test-AppOpen([string]$App) { return ((Test-Path -LiteralPath (Join-Path $App $StartFile)) -and -not (Test-AppClosed $App)) }
function Close-App([string]$App) {
    $start = Join-Path $App $StartFile
    if (-not (Test-AppClosed $App)) {
        if (-not (Test-Path -LiteralPath $start)) { return } # a damaged version: nothing can start it
        Copy-WholeFile $start (Join-Path $App $PutAwayFile)
    }
    Copy-WholeFile (Join-Path $PSScriptRoot 'app-closed.js') $start
}
function Open-App([string]$App) { if (Test-AppClosed $App) { Move-File (Join-Path $App $PutAwayFile) (Join-Path $App $StartFile) } }

function Get-UnfinishedFile([string]$Root) { return (Join-Path $Root 'data\update-unfinished.json') }
# $null when it cannot be read. Then nobody knows what to do with the database, so nothing goes on
function Read-UnfinishedNote([string]$Root) { return (Read-JsonFile (Get-UnfinishedFile $Root)) }
# Why the update has to be taken back first, or $null
function Get-UnfinishedUpdate([string]$Root) {
    $file = Get-UnfinishedFile $Root
    if (-not (Test-Path -LiteralPath $file)) { return $null }
    $note = Read-UnfinishedNote $Root
    if (-not $note) { return "an update did not finish, and its note $file cannot be read" }
    $half = "the update to build $($note.to) stopped half way (was the PC turned off?)"
    # next to the note the kiosk is closed. Only something that does not know the note opens it, like an older package
    if (Test-AppOpen (Join-Path $Root 'app')) { return "$half, and then the kiosk was opened again, as an older package does it. A developer has to decide which database counts: the one of now or the backup $($note.backup)" }
    return "$half, and the version and database from before it still have to be put back: run $(if (Test-Path -LiteralPath (Join-Path $Root 'app\update.cmd')) { 'update.cmd, or ' })install.cmd of a package of build $($note.to) or newer"
}

# A file that only the running installer can open. Windows lets go of it when the installer ends, also after a crash,
# so the stop sign can tell a running update from one that was cut off.
$script:UpdateLock = $null
function Get-UpdateLockFile([string]$Root) { return (Join-Path $Root 'data\update-running.lock') }
function Enter-UpdateLock([string]$Root) {
    if ($script:UpdateLock -or -not (Test-Path -LiteralPath (Join-Path $Root 'data'))) { return }
    # the stop sign looks into this file every few seconds, so it can be busy for a moment
    for ($try = 1; -not $script:UpdateLock; $try++) {
        try { $script:UpdateLock = New-Object IO.FileStream ((Get-UpdateLockFile $Root), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None, 8, [IO.FileOptions]::DeleteOnClose) }
        catch { if ($try -ge 20) { throw }; Start-Sleep -Milliseconds 100 }
    }
}
function Exit-UpdateLock { if ($script:UpdateLock) { $script:UpdateLock.Dispose(); $script:UpdateLock = $null } }
function Test-UpdateRunning([string]$Root) {
    $file = Get-UpdateLockFile $Root
    if (-not (Test-Path -LiteralPath $file)) { return $false }
    try { [IO.File]::Open($file, 'Open', 'Read', 'ReadWrite').Dispose(); return $false } catch { return $true }
}

# KEY=value lines of a .env file, the raw text after the = (quotes and all)
function Read-EnvLines([string]$Path) {
    $values = @{}
    if (-not (Test-Path -LiteralPath $Path)) { return $values }
    foreach ($line in [IO.File]::ReadAllLines($Path)) {
        if ($line -match '^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$') { $values[$Matches[1]] = $Matches[2].Trim() }
    }
    return $values
}
function Get-EnvValue($Values, [string]$Key, [string]$Default) {
    if ($Values.ContainsKey($Key)) {
        $raw = $Values[$Key]
        if ($raw -match '^([''"])(.*)\1') { $raw = $Matches[2] } else { $raw = ($raw -split '#')[0].Trim() }
        if ($raw) { return $raw }
    }
    return $Default
}

# ---- the install record (data\install.json): settings and the list of everything the installer made ----
function Get-InstallFile([string]$Root) { return (Join-Path $Root 'data\install.json') }
function Get-InstallInfo([string]$Root) { return (Read-JsonFile (Get-InstallFile $Root)) }
function Save-InstallInfo([string]$Root, $Info) {
    $dir = Join-Path $Root 'data'
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    Save-WholeJson (Get-InstallFile $Root) $Info
}
# One entry per thing made: type folder | service | firewall | shortcut, with what identifies it
function New-Item-Record([string]$Type, [string]$Id, [string]$Text) {
    return [pscustomobject]@{ type = $Type; id = $Id; text = $Text; created = (Get-Date).ToString('s') }
}
function Add-Record($Info, [string]$Type, [string]$Id, [string]$Text) {
    $items = @($Info.items | Where-Object { -not ($_.type -eq $Type -and $_.id -eq $Id) })
    $Info.items = @($items) + @(New-Item-Record $Type $Id $Text)
}
function Remove-Record($Info, [string]$Type, [string]$Id) {
    $Info.items = @($Info.items | Where-Object { -not ($_.type -eq $Type -and $_.id -eq $Id) })
}

# A path counts as the kiosk's only when it is the root itself or inside it
function Test-InsideRoot([string]$Root, [string]$Path) {
    if (-not $Root -or -not $Path) { return $false }
    $r = [IO.Path]::GetFullPath($Root).TrimEnd('\') + '\'
    $p = [IO.Path]::GetFullPath($Path).TrimEnd('\') + '\'
    return $p.StartsWith($r, [StringComparison]::OrdinalIgnoreCase)
}

# ---- folders ----
function Get-LongPath([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    if ($full.StartsWith('\\?\')) { return $full }
    return '\\?\' + $full
}
# Deletes a folder tree. rd removes a link without following it, and \\?\ copes with paths over 260 characters.
function Remove-Tree([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return $true }
    for ($try = 1; $try -le 5; $try++) {
        if ((Get-Item -LiteralPath $Path -Force).PSIsContainer) {
            & cmd.exe /d /c "rd /s /q `"$(Get-LongPath $Path)`"" 2>&1 | Out-Null
        } else {
            Remove-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue
        }
        if (-not (Test-Path -LiteralPath $Path)) { return $true }
        Start-Sleep -Seconds 2
    }
    return (-not (Test-Path -LiteralPath $Path))
}
# Deletes the whole kiosk folder. The record (data\install.json) goes last, so after a cut a second try still finds the rest
function Remove-KioskRoot([string]$Root) {
    foreach ($in in @($Root, (Join-Path $Root 'data'))) {
        foreach ($d in @(Get-ChildItem -LiteralPath $in -Directory -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -ne 'data' })) { [void](Remove-Tree $d.FullName) }
    }
    return (Remove-Tree $Root)
}
# The opened data file of an old PC, when loading it was cut off: visitor data that nobody should find in the temp folder
function Remove-OpenedImport {
    foreach ($d in @(Get-ChildItem -Path (Join-Path $env:TEMP 'rpk-import-*') -Directory)) { [void](Remove-Tree $d.FullName) }
    Remove-LeftExport
}
# What an export left that was stopped hard: visitor data, the encryption key and the database login, not locked. An export keeps
# the file "running" in its folder open as long as it runs, and Windows closes it however the export ends. So a folder whose file
# opens belongs to nobody. An older export made no such file: then nobody knows, and the folder is only named
function Open-ExportMark([string]$Dir) { return [IO.File]::Open((Join-Path $Dir 'running'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None) }
function Remove-LeftExport {
    foreach ($d in @(Get-ChildItem -LiteralPath $env:TEMP -Filter 'rpk-export-*' -Directory)) {
        if (Test-Path -LiteralPath (Join-Path $d.FullName 'running')) {
            try { (Open-ExportMark $d.FullName).Dispose() } catch { continue } # that export still runs
            if (Remove-Tree $d.FullName) { Write-Ok "$($d.FullName) was left from an export that was stopped, with visitor data that is not locked. It is deleted now"; continue }
        } elseif ($d.CreationTime -gt [datetime]::Now.AddHours(-1)) { continue } # it can be one that starts at this moment
        Write-Note "$($d.FullName) is left from an earlier export. It holds visitor data that is not locked. Delete it by hand when no export runs"
    }
}
# ---- a folder that a program has open ----
# Windows does not rename a folder while a program has a file or a folder in it open or stands in it. It keeps a list of these
# programs for every file and folder. One question takes some milliseconds, so it is only asked where an opening for this
# program alone is refused. No contents are read, so a virus scanner has nothing new to look at
$HolderCode = @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class KioskHolders
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    static extern SafeFileHandle CreateFileW(string name, uint access, uint share, IntPtr security, uint how, uint flags, IntPtr template);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationFile(SafeFileHandle file, [Out] IntPtr[] status, [Out] IntPtr[] answer, int bytes, int question);
    static SafeFileHandle Open(string path, uint access, uint share) { return CreateFileW(path, access, share, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero); }
    static void Look(string path, Dictionary<int, string> found)
    {
        using (SafeFileHandle alone = Open(path, 0x10000, 0)) { if (!alone.IsInvalid || Marshal.GetLastWin32Error() != 32) return; }
        IntPtr[] answer = new IntPtr[512];
        using (SafeFileHandle any = Open(path, 0x80, 7))
        {
            if (any.IsInvalid || NtQueryInformationFile(any, new IntPtr[2], answer, answer.Length * IntPtr.Size, 47) != 0) return;
        }
        int count = (int)(answer[0].ToInt64() & 0xFFFF);
        for (int i = 1; i <= count && i < answer.Length; i++) if (!found.ContainsKey((int)answer[i].ToInt64())) found.Add((int)answer[i].ToInt64(), path);
    }
    public static Dictionary<int, string> Find(string folder, int seconds)
    {
        Dictionary<int, string> found = new Dictionary<int, string>();
        Stack<string> todo = new Stack<string>();
        Stopwatch clock = Stopwatch.StartNew();
        todo.Push(folder);
        while (todo.Count > 0 && clock.Elapsed.TotalSeconds < seconds)
        {
            string dir = todo.Pop();
            Look(dir, found);
            try
            {
                foreach (string file in Directory.GetFiles(dir)) Look(file, found);
                foreach (string sub in Directory.GetDirectories(dir)) if ((File.GetAttributes(sub) & FileAttributes.ReparsePoint) == 0) todo.Push(sub);
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }
        return found;
    }
}
'@
$KnownPrograms = @{ MsMpEng = 'the virus scanner of Windows'; SearchIndexer = 'the search of Windows'; SearchProtocolHost = 'the search of Windows'; explorer = 'a window of File Explorer'; cmd = 'a command window'; powershell = 'a command window'; pwsh = 'a command window'; System = 'Windows itself' }
# This program and the command windows it was started from. One of them that stands in the folder never leaves it, and a
# person who closes it ends this run in the middle
function Get-OwnWindows {
    $ids = @($PID)
    $at = Get-CimInstance Win32_Process -Filter "ProcessId = $PID" -ErrorAction SilentlyContinue
    while ($at -and $ids.Count -lt 12) {
        $up = Get-CimInstance Win32_Process -Filter "ProcessId = $($at.ParentProcessId)" -ErrorAction SilentlyContinue
        # Windows gives a number again once its program has ended, so a younger one is not the parent
        if (-not $up -or $up.CreationDate -gt $at.CreationDate -or $up.Name -notmatch '^(cmd|powershell|pwsh)\.exe$') { break }
        $ids += [int]$up.ProcessId
        $at = $up
    }
    return $ids
}
# In words who has something in the folder open, and what a person can do. Who is '' when Windows does not tell, and that
# never means "nobody". Own: it is a window of this run itself, so waiting does not help
function Get-FolderHolders([string]$Folder) {
    $who = @(); $names = @(); $own = $false
    try {
        if (-not ('KioskHolders' -as [type])) { Add-Type -TypeDefinition $HolderCode -ErrorAction Stop }
        $found = [KioskHolders]::Find($Folder, 15)
        $mine = @(if ($found.Count) { Get-OwnWindows })
        foreach ($id in $found.Keys) {
            $p = Get-Process -Id $id -ErrorAction SilentlyContinue
            if (-not $p) { continue }
            $say = $KnownPrograms[$p.ProcessName]
            if (-not $say) { $say = "$($p.Description)" }
            if (-not $say) { $say = 'the program' }
            $names += $p.ProcessName
            if ($mine -contains $id -and [IO.Directory]::Exists($found[$id])) { $own = $true }
            $who += "$say ($($p.ProcessName), process $id) has $($found[$id]) open"
        }
    } catch { Write-Log 'INFO' "it could not be asked who has $Folder open: $($_.Exception.Message)" }
    $do = 'Close it and run this again. If you cannot close it, restart the PC first'
    if (-not $who.Count) { $do = 'Windows does not say which program it is. It can be a virus scanner that still reads the new files, or this Windows account has no right to rename the folder. Wait a few minutes and run this again. If that does not help, restart the PC first' }
    elseif ($own) { $do = 'That is the window this run was started from, so do not close it now. When this run has ended, start it again from a window that stands in another folder' }
    elseif (-not @($names | Where-Object { $_ -notmatch '^(MsMpEng|Search\w+)$' }).Count) { $do = 'It stops by itself: wait a few minutes and run this again' }
    return [pscustomobject]@{ Who = (@($who | Select-Object -First 3) -join ', and '); Do = $do; Own = $own }
}
# A rename on the same drive: instant for any size. When a program has something in the folder open, it is tried again for
# $FolderWait seconds. No file of the kiosk changes in that time, so a power cut leaves what was there before the rename.
# $Between is done after every try that failed, and gets the number of the try. -Used: for a folder with programs that the
# installer or the kiosk starts. Windows renames it under a running program without a word, and then that program misses its
# files, so the end of the program is waited for first
$FolderWait = 120
$HeldErrors = @(-2147024891, -2147024864) # "access is denied" and "it is used by another process"
function Move-Folder([string]$From, [string]$To, [scriptblock]$Between, [switch]$Used) {
    $clock = [Diagnostics.Stopwatch]::StartNew(); $told = $false
    for ($try = 1; $true; $try++) {
        $own = @(if ($Used) { Get-KioskProcesses $From })
        $why = ''
        if (-not $own.Count) {
            try { [IO.Directory]::Move($From, $To); break } catch { $e = $_.Exception.GetBaseException() }
            if ($HeldErrors -notcontains $e.HResult) { throw "could not move $From to ${To}: $($e.Message)" }
            $why = $e.Message
        }
        # the number of tries counts too, for a clock that is changed in between
        $over = $clock.Elapsed.TotalSeconds -ge $FolderWait -or $try -gt $FolderWait / 2
        if ($over -or (-not $told -and ($try -ge 3 -or $clock.Elapsed.TotalSeconds -ge 5))) {
            $held = $(if ($own.Count) { [pscustomobject]@{ Who = "$($own[0].Name) of the kiosk still runs in it (process $($own[0].ProcessId))"; Do = 'Restart the PC and run this again'; Own = $false } } else { Get-FolderHolders $From })
            if ($over -or $held.Own) { throw "could not move $From to $To, also after $([Math]::Round($clock.Elapsed.TotalSeconds)) seconds. $why$(if ($held.Who) { " In the way: $($held.Who)." }) $($held.Do)" }
            Write-Info "waiting until $From can be moved, for up to $FolderWait seconds$(if ($held.Who) { ": $($held.Who)" })"
            $told = $true
        }
        if ($Between) { & $Between $try }
        Start-Sleep -Seconds 2
    }
    if ($told) { Write-Info "it could be moved after $([Math]::Round($clock.Elapsed.TotalSeconds)) seconds" }
}
function Move-PathItem([string]$From, [string]$To) {
    $parent = Split-Path $To -Parent
    if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
    if ((Get-Item -LiteralPath $From -Force).PSIsContainer) { Move-Folder $From $To }
    else { Move-Item -LiteralPath $From -Destination $To -Force -ErrorAction Stop }
}
function Test-EmptyFolder([string]$Path) {
    return ((Test-Path -LiteralPath $Path) -and @(Get-ChildItem -LiteralPath $Path -Force -Recurse -File -ErrorAction SilentlyContinue).Count -eq 0)
}

# Moves the app's own data (DataItems, the AI model cache) from one app folder to another, e.g. into a new version.
# The settings file goes last: the folder that has it is the one the kiosk used, also when this move is done again after a
# power cut. When a folder (the photos) is on both sides, because a kiosk was started in between, the files of both end up
# together. Only of two files with the same name one can stay: the one next to the settings file, and the other one goes to
# a folder of its own under data\backups. During an update both versions have their own settings file, and both keep it.
function Move-AppData([string]$FromApp, [string]$ToApp, [string]$Root) {
    $settings = 'backend\.env'
    $fromCounts = -not (Test-Path -LiteralPath (Join-Path $ToApp $settings))
    $aside = $null
    foreach ($rel in @($DataItems | Where-Object { $_ -ne $settings }) + @($ModelCache, $settings)) {
        $src = Join-Path $FromApp $rel
        $dst = Join-Path $ToApp $rel
        if (-not (Test-Path -LiteralPath $src)) { continue }
        if (Test-Path -LiteralPath $dst) {
            if ($rel -eq $ModelCache -or $rel -eq $settings -or (Test-EmptyFolder $src)) { continue }
            if (-not $aside) { $aside = Get-StampedFolder $Root 'set-aside' }
            if (-not $fromCounts) { Merge-Folder $src $dst (Join-Path $aside $rel); continue }
            Merge-Folder $dst $src (Join-Path $aside $rel)
            if (-not (Remove-Tree $dst)) { throw "$dst could not be deleted" }
        }
        Move-PathItem $src $dst
    }
}
function Merge-Folder([string]$From, [string]$Into, [string]$Aside) {
    $moved = 0; $same = 0
    foreach ($f in @(Get-ChildItem -LiteralPath $From -Recurse -File -Force)) {
        $rel = $f.FullName.Substring((Get-Item -LiteralPath $From -Force).FullName.Length + 1)
        if (Test-Path -LiteralPath (Join-Path $Into $rel)) { $same++; Move-PathItem $f.FullName (Join-Path $Aside $rel) }
        else { $moved++; Move-PathItem $f.FullName (Join-Path $Into $rel) }
    }
    Write-Note "$From and $Into both had files: $moved of them were put together$(if ($same) { ", and $same with a name that was taken are in $Aside. An update deletes that folder after 90 days" })"
}
# Deletes an app folder that is not needed any more. Own data that is still in it goes to $KeepIn first, so no path
# through the installer can delete the photos, the key or an uploaded picture together with the program files.
function Remove-AppFolder([string]$Path, [string]$KeepIn, [string]$Root) {
    if (-not (Test-Path -LiteralPath $Path)) { return $true }
    # without that list a deletion was cut off in here, so its own pictures are in the other folder already
    if (Test-Path -LiteralPath (Join-Path $Path '.shipped-assets.txt')) { [void](Copy-UserAssets $Path $KeepIn $Root) }
    Move-AppData $Path $KeepIn $Root
    return (Remove-Tree $Path)
}
# Files an admin uploaded into assets\ (overlays, backgrounds, tree leaves): every file the package did not ship.
# $Whole: a folder that cannot be opened is an error and not an empty one
function Get-UserAssets([string]$App, [string]$ListFile, [switch]$Whole) {
    $assets = Join-Path $App 'assets'
    if (-not (Test-Path -LiteralPath $assets)) { return @() }
    $shipped = @{}
    $list = Join-Path $App '.shipped-assets.txt'
    if ($ListFile) { $list = $ListFile }
    if (Test-Path -LiteralPath $list) { foreach ($l in [IO.File]::ReadAllLines($list)) { if ($l) { $shipped[$l.ToLowerInvariant()] = $true } } }
    $out = @()
    # the long form of the folder: a short name (RUNNER~1) in the path would make the cut below land wrong
    $assets = (Get-Item -LiteralPath $assets).FullName
    $files = @(Get-ChildItem -LiteralPath $assets -Recurse -File -Force -ErrorAction SilentlyContinue -ErrorVariable closed)
    if ($Whole -and $closed) { throw "could not look into every folder of $assets`: $($closed[0].Exception.Message)" }
    foreach ($f in $files) {
        $rel = $f.FullName.Substring($assets.Length).TrimStart('\').Replace('\', '/')
        if (-not $shipped.ContainsKey($rel.ToLowerInvariant()) -and $rel -notlike '*.part') { $out += $rel }
    }
    return $out
}
# $Root is given when $FromApp is deleted afterwards. Then a picture whose name the other version also has is kept aside
function Copy-UserAssets([string]$FromApp, [string]$ToApp, [string]$Root) {
    $count = 0
    $aside = $null
    foreach ($rel in @(Get-UserAssets $FromApp)) {
        $dst = Join-Path (Join-Path $ToApp 'assets') $rel
        if (Test-Path -LiteralPath $dst) {
            if (-not $Root -or (Get-Sha256 $dst) -eq (Get-Sha256 (Join-Path (Join-Path $FromApp 'assets') $rel))) { continue }
            if (-not $aside) { $aside = Get-StampedFolder $Root 'set-aside'; Write-Note "the installed version has its own picture under the name of an uploaded one. The uploaded one is kept in $aside, and an update deletes that folder after 90 days" }
            $dst = Join-Path $aside "assets\$rel"
        }
        $parent = Split-Path $dst -Parent
        if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
        Copy-Item -LiteralPath (Join-Path (Join-Path $FromApp 'assets') $rel) -Destination "$dst.part" -Force -ErrorAction Stop
        Move-File "$dst.part" $dst # a power cut in the copy must not leave half a picture under its name
        $count++
    }
    return $count
}

# ---- folder rights ----
# Laptop mode: the folder is the installing user's own (plus SYSTEM and administrators); other users get nothing
function Set-PrivateAcl([string]$Path, [string]$UserSid) {
    $code = Invoke-Native 'icacls.exe' @($Path, '/inheritance:r', '/grant:r', "*${SidSystem}:(OI)(CI)F", "*${SidAdmins}:(OI)(CI)F", "*${UserSid}:(OI)(CI)F", '/Q') -Quiet
    if ($code -ne 0) { throw "icacls could not set the rights on $Path (exit code $code)" }
}
# Service mode: administrators own the root. The user may make folders in it and owns what they make (app, data),
# but cannot rename or delete mysql and mysql-data, which the MySQL service runs from. Same idea as C:\ itself.
function Set-ServiceRootAcl([string]$Root, [string]$UserSid) {
    $codes = @()
    $codes += Invoke-Native 'icacls.exe' @($Root, '/setowner', "*$SidAdmins", '/Q') -Quiet
    $codes += Invoke-Native 'icacls.exe' @($Root, '/inheritance:r', '/grant:r', "*${SidSystem}:(OI)(CI)F", "*${SidAdmins}:(OI)(CI)F", "*${SidCreatorOwner}:(OI)(CI)(IO)F", "*${UserSid}:(RD,RA,REA,X,RC,S,AD)", '/Q') -Quiet
    foreach ($sub in @('app', 'data', 'app.new', 'app.old')) {
        $p = Join-Path $Root $sub
        if (Test-Path -LiteralPath $p) { $codes += Invoke-Native 'icacls.exe' @($p, '/grant', "*${UserSid}:(OI)(CI)F", '/Q') -Quiet }
    }
    if (@($codes | Where-Object { $_ -ne 0 }).Count) { throw "icacls could not set the rights on $Root" }
}

# ---- processes and ports ----
# node.exe, mysqld.exe and python.exe (the Bluetooth scanner) that run from this folder (their program or command line
# is inside it). Never every node.exe.
function Get-KioskProcesses([string]$Root, [string[]]$Names = @('node.exe', 'mysqld.exe', 'python.exe')) {
    $needle = ([IO.Path]::GetFullPath($Root).TrimEnd('\') + '\').ToLowerInvariant()
    $found = @()
    foreach ($name in $Names) {
        foreach ($p in @(Get-CimInstance Win32_Process -Filter "Name = '$name'" -ErrorAction SilentlyContinue)) {
            $text = ("$($p.ExecutablePath) $($p.CommandLine)").ToLowerInvariant()
            if ($text.Contains($needle)) { $found += $p }
        }
    }
    return $found
}
function Stop-KioskServers([string]$Root) {
    $nodes = @(Get-KioskProcesses $Root @('node.exe'))
    if ($nodes.Count) {
        # the console windows they run in (start-kiosk.cmd, or the "cmd /k" window that restart-app.bat opens) have the
        # app folder as their current folder and would block moving or deleting it: only a cmd.exe that is the direct
        # parent of one of these node processes is closed, never any other window
        $parents = @($nodes | ForEach-Object { $_.ParentProcessId })
        $windows = @(Get-CimInstance Win32_Process -Filter "Name = 'cmd.exe'" -ErrorAction SilentlyContinue | Where-Object { $parents -contains $_.ProcessId })
        # startAll.js first: it starts the admin server again when that ends by itself, and it must not see the
        # servers stopped here as such an end
        $starters = @($nodes | Where-Object { "$($_.CommandLine)" -match 'startAll\.js' })
        $servers = @($nodes | Where-Object { "$($_.CommandLine)" -notmatch 'startAll\.js' })
        foreach ($p in ($starters + $servers)) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
        foreach ($w in $windows) { Stop-Process -Id $w.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Seconds 2
    }
    # the Bluetooth scanner (python.exe of this folder) ends by itself once its server is gone. One that is still
    # there would keep the app folder in use, so it is stopped and waited for
    for ($i = 0; $i -lt 20; $i++) {
        $scanners = @(Get-KioskProcesses $Root @('python.exe'))
        if ($scanners.Count -eq 0) { break }
        foreach ($p in $scanners) { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue }
        Start-Sleep -Milliseconds 500
    }
    return $nodes.Count
}

# ---- the Bluetooth asset scanner ----
# What backend\.env should say about the Bluetooth asset scanner (BLUETOOTH_SCANNER and BLUETOOTH_PYTHON), decided
# from what it says now. $Current: its keys (Read-EnvLines). $Packed: python.exe of the Python inside this install.
# $Role: the role being installed. $PreviousRole: the role installed before ('' on a new install). $Wanted: the
# -Bluetooth option ('on', 'off' or '').
#   the first time (BLUETOOTH_PYTHON is empty)   it is set to the packed Python, and a Wall PC gets the scanner on
#   the role changed                             the scanner follows the new role: on for a Wall PC, off for a laptop
#   every later run                              the scanner stays as the admin has it
#   BLUETOOTH_PYTHON names another Python        both keys are left alone
#   -Bluetooth on|off                            always decides the scanner
# Returns Scanner ('on' or 'off' after the change), Python (the one that will be used) and Lines (KEY=value to write).
function Get-BluetoothPlan($Current, [string]$Packed, [string]$Role, [string]$PreviousRole, [string]$Wanted) {
    $same = { param($a, $b) ("$a" -replace '/', '\').TrimEnd('\') -ieq ("$b" -replace '/', '\').TrimEnd('\') }
    $python = Get-EnvValue $Current 'BLUETOOTH_PYTHON' ''
    $scanner = 'off'
    if ((Get-EnvValue $Current 'BLUETOOTH_SCANNER' 'off') -ceq 'on') { $scanner = 'on' }
    $next = $scanner
    $lines = @()
    $uses = $python
    if (-not $python -or (& $same $python $Packed)) {
        $uses = $Packed
        if ($python -cne $Packed) { $lines += "BLUETOOTH_PYTHON=$Packed" }
        if (-not $python) { if ($Role -eq 'WallPC') { $next = 'on' } }
        elseif ($PreviousRole -and $PreviousRole -ne $Role) { if ($Role -eq 'WallPC') { $next = 'on' } else { $next = 'off' } }
    }
    if ($Wanted) { $next = $Wanted.ToLowerInvariant() }
    if ($next -ne $scanner) { $lines += "BLUETOOTH_SCANNER=$next" }
    return [pscustomobject]@{ Scanner = $next; Python = $uses; Lines = $lines }
}
# Who listens on a TCP port: $null when nobody, else the process id and its program
function Get-PortOwner([int]$Port) {
    $listen = @(Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue)
    if ($listen.Count -eq 0) { return $null }
    $procId = $listen[0].OwningProcess
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId = $procId" -ErrorAction SilentlyContinue
    $path = ''
    if ($proc) { $path = "$($proc.ExecutablePath) $($proc.CommandLine)" }
    return [pscustomobject]@{ Port = $Port; ProcessId = $procId; Name = $(if ($proc) { $proc.Name } else { 'process ' + $procId }); Text = $path }
}
function Test-TcpOpen([int]$Port, [string]$Address = '127.0.0.1') {
    $client = New-Object Net.Sockets.TcpClient
    try {
        $wait = $client.BeginConnect($Address, $Port, $null, $null)
        if (-not $wait.AsyncWaitHandle.WaitOne(1500)) { return $false }
        $client.EndConnect($wait)
        return $true
    } catch { return $false } finally { $client.Close() }
}
function Wait-TcpOpen([int]$Port, [int]$Seconds) {
    $until = (Get-Date).AddSeconds($Seconds)
    while ((Get-Date) -lt $until) {
        if (Test-TcpOpen $Port) { return $true }
        Start-Sleep -Milliseconds 700
    }
    return $false
}

# ---- the kiosk's own MySQL ----
function Get-MySqlPaths([string]$Root) {
    $bin = Join-Path $Root 'mysql\bin'
    return [pscustomobject]@{
        Base = Join-Path $Root 'mysql'
        Bin = $bin
        Mysqld = Join-Path $bin 'mysqld.exe'
        Client = Join-Path $bin 'mysql.exe'
        Dump = Join-Path $bin 'mysqldump.exe'
        Admin = Join-Path $bin 'mysqladmin.exe'
        Ini = Join-Path $Root 'mysql\my.ini'
        Data = Join-Path $Root 'mysql-data'
        RootPassword = Join-Path $Root 'mysql-data\kiosk-root-password.txt'
    }
}
function Get-MySqlVersion([string]$Root) {
    $m = Get-MySqlPaths $Root
    if (-not (Test-Path -LiteralPath $m.Mysqld)) { return $null }
    $text = (& $m.Mysqld --version 2>&1 | Out-String)
    if ($text -match 'Ver\s+(\d+\.\d+\.\d+)') { return $Matches[1] }
    return $null
}
function Write-MySqlIni([string]$Root, [int]$Port) {
    $m = Get-MySqlPaths $Root
    $base = $m.Base.Replace('\', '/')
    $data = $m.Data.Replace('\', '/')
    $text = @(
        '# Written by the RP Xperience Centre Kiosk installer. Running install.cmd again writes it again.',
        '[mysqld]',
        "basedir=`"$base`"",
        "datadir=`"$data`"",
        "port=$Port",
        'bind-address=127.0.0.1',
        '# the X protocol port (33060) would clash with a MySQL that is already on the PC',
        'mysqlx=OFF',
        'event_scheduler=ON',
        'character-set-server=utf8mb4',
        'collation-server=utf8mb4_unicode_ci',
        'max_connections=60',
        "log-error=`"$data/mysqld.err`"",
        '',
        '[client]',
        'host=127.0.0.1',
        "port=$Port"
    ) -join "`r`n"
    [IO.File]::WriteAllText($m.Ini, $text + "`r`n", [Text.Encoding]::ASCII)
}
# A new, empty data folder: the database, its app user and the root password are made in one go (--init-file),
# so no password is ever typed, shown or put on a command line
function Initialize-MySqlData([string]$Root, [string]$AppPassword) {
    $m = Get-MySqlPaths $Root
    if (Test-Path -LiteralPath (Join-Path $m.Data 'mysql.ibd')) { return 'kept' }
    if ((Test-Path -LiteralPath $m.Data) -and @(Get-ChildItem -LiteralPath $m.Data -Force).Count -gt 0) {
        throw "$($m.Data) is not empty but holds no MySQL data, so it was left alone"
    }
    if (-not (Test-Path -LiteralPath $m.Data)) { New-Item -ItemType Directory -Path $m.Data -Force | Out-Null }
    $rootPassword = New-Secret 24
    $init = Join-Path $m.Base ('init-' + [guid]::NewGuid().ToString('N') + '.sql')
    $sql = @(
        "ALTER USER 'root'@'localhost' IDENTIFIED BY '$rootPassword';",
        "CREATE DATABASE IF NOT EXISTS ``$DbName`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;"
    )
    foreach ($h in @('localhost', '127.0.0.1', '::1')) {
        $sql += "CREATE USER IF NOT EXISTS '$DbUser'@'$h' IDENTIFIED BY '$AppPassword';"
        $sql += "GRANT ALL PRIVILEGES ON ``$DbName``.* TO '$DbUser'@'$h';"
    }
    [IO.File]::WriteAllText($init, (($sql -join "`n") + "`n"), [Text.Encoding]::ASCII)
    try {
        $code = Invoke-Native $m.Mysqld @("--defaults-file=$($m.Ini)", '--initialize-insecure', "--init-file=$init", '--console') -Quiet
    } finally {
        Remove-Item -LiteralPath $init -Force -ErrorAction SilentlyContinue
    }
    if ($code -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $m.Data 'mysql.ibd'))) {
        throw "MySQL could not set up its data folder (exit code $code); see $($m.Data)\mysqld.err"
    }
    [IO.File]::WriteAllText($m.RootPassword, $rootPassword, [Text.Encoding]::ASCII)
    return 'new'
}
function Get-ModeText([string]$Mode) {
    if ($Mode -eq 'service') { return "the Windows service $ServiceName" }
    return 'a program of this user'
}
function Get-ServiceState {
    $svc = Get-Service -Name $ServiceName -ErrorAction SilentlyContinue
    if (-not $svc) { return $null }
    return "$($svc.Status)"
}
# Starts the database: the service when there is one (the user was given the right to start it), else mysqld as a
# hidden program of this user that keeps running when the window closes
function Start-KioskMySql([string]$Root, [int]$Port, [string]$Mode) {
    if (Test-TcpOpen $Port) { return $true }
    $m = Get-MySqlPaths $Root
    if ($Mode -eq 'service') {
        & sc.exe start $ServiceName 2>&1 | Out-Null
    } else {
        # in its own folder: start-kiosk.cmd stands in app, and a program that stands there blocks every update
        Start-Process -FilePath $m.Mysqld -ArgumentList @((ConvertTo-Arg "--defaults-file=$($m.Ini)")) -WorkingDirectory $m.Base -WindowStyle Hidden | Out-Null
    }
    return (Wait-TcpOpen $Port 90)
}
function Stop-KioskMySql([string]$Root, [int]$Port, [string]$Mode) {
    $m = Get-MySqlPaths $Root
    if ($Mode -eq 'service') {
        if ((Get-ServiceState) -eq 'Running') { & sc.exe stop $ServiceName 2>&1 | Out-Null }
        for ($i = 0; $i -lt 60; $i++) { if ((Get-ServiceState) -ne 'Running' -and -not (Test-TcpOpen $Port)) { break }; Start-Sleep -Seconds 1 }
    } elseif (Test-TcpOpen $Port) {
        $cnf = $null
        if (Test-Path -LiteralPath $m.RootPassword) {
            $cnf = New-ClientCnf 'root' ([IO.File]::ReadAllText($m.RootPassword).Trim()) $Port
            try { Invoke-Native $m.Admin @("--defaults-extra-file=$cnf", 'shutdown') -Quiet | Out-Null } finally { Remove-Item -LiteralPath $cnf -Force -ErrorAction SilentlyContinue }
        }
        for ($i = 0; $i -lt 60; $i++) { if (@(Get-KioskProcesses $Root @('mysqld.exe')).Count -eq 0) { break }; Start-Sleep -Seconds 1 }
    }
    # a mysqld of this folder still running (it ignored the shutdown) is ended, so its files can be moved or deleted
    foreach ($p in @(Get-KioskProcesses $Root @('mysqld.exe'))) { if ($Mode -ne 'service') { Stop-Process -Id $p.ProcessId -Force -ErrorAction SilentlyContinue } }
}
# Login details for the MySQL client tools in a file only this user can read, so the password is never an argument
function New-ClientCnf([string]$User, [string]$Password, [int]$Port, [string]$HostName = '127.0.0.1') {
    $path = Join-Path $(if ($script:CnfDir) { $script:CnfDir } else { $env:TEMP }) ('rpk-' + [guid]::NewGuid().ToString('N') + '.cnf') # CnfDir: the folder of an export
    $text = "[client]`r`nuser=$User`r`npassword=`"$Password`"`r`nhost=$HostName`r`nport=$Port`r`n"
    [IO.File]::WriteAllText($path, $text, [Text.Encoding]::ASCII)
    return $path
}
function Get-AppDbLogin([string]$App) {
    $envValues = Read-EnvLines (Join-Path $App 'backend\.env')
    return [pscustomobject]@{
        User = Get-EnvValue $envValues 'DB_USER' $DbUser
        Password = Get-EnvValue $envValues 'DB_PASSWORD' ''
        Database = Get-EnvValue $envValues 'DB_NAME' $DbName
        Port = [int](Get-EnvValue $envValues 'DB_PORT' '3307')
    }
}
# A full copy of the database as SQL, made with the app's own login (it may read and recreate its own database)
function Backup-KioskDatabase([string]$Root, [string]$App, [string]$OutFile) {
    $m = Get-MySqlPaths $Root
    $login = Get-AppDbLogin $App
    $cnf = New-ClientCnf $login.User $login.Password $login.Port
    try {
        $code = Invoke-Native $m.Dump @("--defaults-extra-file=$cnf", '--single-transaction', '--routines', '--events', '--triggers', '--no-tablespaces', '--set-gtid-purged=OFF', '--default-character-set=utf8mb4', "--result-file=$OutFile", $login.Database) -Quiet
    } finally { Remove-Item -LiteralPath $cnf -Force -ErrorAction SilentlyContinue }
    if ($code -ne 0 -or -not (Test-Path -LiteralPath $OutFile)) { throw "mysqldump could not copy the database (exit code $code)" }
}
# Puts a copy made by Backup-KioskDatabase (or an export from an old PC) back: the database is emptied first
function Restore-KioskDatabase([string]$Root, [string]$App, [string]$SqlFile) {
    $m = Get-MySqlPaths $Root
    $login = Get-AppDbLogin $App
    $cnf = New-ClientCnf $login.User $login.Password $login.Port
    $db = $login.Database
    try {
        $code = Invoke-Native $m.Client @("--defaults-extra-file=$cnf", '-e', "DROP DATABASE IF EXISTS ``$db``; CREATE DATABASE ``$db`` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;") -Quiet
        if ($code -eq 0) {
            $code = Invoke-Native $m.Client @("--defaults-extra-file=$cnf", '--default-character-set=utf8mb4', $db, '-e', ('source ' + $SqlFile.Replace('\', '/'))) -Quiet
        }
    } finally { Remove-Item -LiteralPath $cnf -Force -ErrorAction SilentlyContinue }
    if ($code -ne 0) { throw "the database copy could not be loaded back (exit code $code)" }
}
# Asks the database with the app's own login and gives the lines back. A question it cannot answer gives no line, and the
# next one is still asked (--force)
function Invoke-KioskQuery([string]$Root, [string]$App, [string]$Sql) {
    $m = Get-MySqlPaths $Root
    $login = Get-AppDbLogin $App
    $cnf = New-ClientCnf $login.User $login.Password $login.Port
    try {
        $out = & $m.Client "--defaults-extra-file=$cnf" '--force' '-N' '-B' '-e' $Sql $login.Database 2>$null
    } finally { Remove-Item -LiteralPath $cnf -Force -ErrorAction SilentlyContinue }
    return @($out | Where-Object { $_ } | ForEach-Object { "$_".Trim() })
}
function Get-AppliedMigrations([string]$Root, [string]$App) { return @(Invoke-KioskQuery $Root $App 'SELECT name FROM schema_migrations ORDER BY name') }

# The tables that visitors write into, and their names in a sentence
$VisitorTables = [ordered]@{ feedback = 'sign off(s)'; lost_found_reports = 'lost and found report(s)'; pledge_likes = 'like(s)' }
# The number and the time of the last row in each of them, for the note: "feedback 12 1766700000;pledge_likes 0 0"
function Get-LastRows([string]$Root, [string]$App) {
    $sql = foreach ($t in $VisitorTables.Keys) { "SELECT '$t', COALESCE(MAX(id), 0), COALESCE(UNIX_TIMESTAMP(MAX(created_at)), 0) FROM $t;" }
    return (@(Invoke-KioskQuery $Root $App ($sql -join ' ')) -join ';') -replace "`t", ' '
}
# What visitors saved after that, in words. '' when it is nothing, and $null when it cannot be read: that is never "nothing".
# The time counts as well, because a database that was made new in between starts again with number 1
function Get-NewerRows([string]$Root, [string]$App, [string]$LastRows) {
    $after = @{}
    foreach ($line in @($LastRows -split ';' | Where-Object { $_ })) { $t, $id, $time = $line -split ' '; $after[$t] = "id > $id OR created_at > FROM_UNIXTIME($time)" }
    $sql = foreach ($t in $VisitorTables.Keys) { "SELECT '$t', COUNT(*), MIN(created_at) FROM $t WHERE $(if ($after[$t]) { $after[$t] } else { 'TRUE' });" }
    $found = @{}
    foreach ($line in @(Invoke-KioskQuery $Root $App ($sql -join ' '))) { $t, $count, $first = $line -split "`t"; $found[$t] = [pscustomobject]@{ Count = [int]$count; First = $first } }
    if (-not $after['feedback']) { return $null }
    $some = @($VisitorTables.Keys | Where-Object { $found[$_] -and $found[$_].Count })
    if (-not $some.Count) { if (@($after.Keys | Where-Object { -not $found[$_] }).Count) { return $null }; return '' }
    return "$(@($some | ForEach-Object { "$($found[$_].Count) $($VisitorTables[$_])" }) -join ', '), the first on $(@($some | ForEach-Object { $found[$_].First } | Sort-Object)[0])"
}

# Unpacks MySQL beside its place and gives that folder back. The caller renames it, so the folder mysql is always whole or
# missing, never half unpacked, also when the PC goes off
function Expand-MySql([string]$Root, [string]$Zip) {
    $next = Join-Path $Root 'mysql.new'
    if (-not (Remove-Tree $next)) { throw "$next could not be deleted" }
    New-Item -ItemType Directory -Path $next -Force | Out-Null
    $code = Invoke-Native $Tar @('-xf', $Zip, '-C', $next) -Quiet
    if ($code -ne 0 -or -not (Test-Path -LiteralPath (Join-Path $next 'bin\mysqld.exe'))) { throw "tar could not unpack the MySQL program files (exit code $code)" }
    # my.ini lies with the program files. A power cut between the renames must not leave a MySQL without it
    $ini = (Get-MySqlPaths $Root).Ini
    if (Test-Path -LiteralPath $ini) { Copy-Item -LiteralPath $ini -Destination (Join-Path $next 'my.ini') -Force -ErrorAction Stop }
    return $next
}


# ---- Windows items: firewall rule, shortcuts, service ----
function Get-OwnFirewallRules {
    return @(Get-NetFirewallRule -Group $FirewallGroup -ErrorAction SilentlyContinue)
}
function Get-RulePorts($Rule) {
    $filter = $Rule | Get-NetFirewallPortFilter -ErrorAction SilentlyContinue
    if ($filter) { return @($filter.LocalPort | ForEach-Object { "$_" }) }
    return @()
}
# A shortcut belongs to this install when it starts something inside the install folder
function Test-OwnShortcut([string]$LinkPath, [string]$Root) {
    if (-not (Test-Path -LiteralPath $LinkPath)) { return $false }
    if ($LinkPath -like '*.url') {
        return ((Get-Content -LiteralPath $LinkPath -ErrorAction SilentlyContinue | Out-String) -match 'localhost')
    }
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut($LinkPath)
    return ((Test-InsideRoot $Root $link.TargetPath) -or (Test-InsideRoot $Root $link.WorkingDirectory))
}

# ---- versions ----
function Get-PackageInfo([string]$PackageDir) { return (Read-JsonFile (Join-Path $PackageDir 'version.json')) }
# Same build: repair. Higher: update. Lower: refused unless asked, and never past a database change the package
# does not know.
function Compare-Build($Package, $Installed) {
    if (-not $Installed) { return 'fresh' }
    $a = [int]$Package.build
    $b = [int]$Installed.build
    if ($a -gt $b) { return 'update' }
    if ($a -eq $b) { return 'repair' }
    return 'older'
}
function Compare-MySqlVersion([string]$A, [string]$B) {
    if (-not $A -or -not $B) { return 0 }
    return ([version]$A).CompareTo([version]$B)
}

# Stable task name per install folder so updates and removal address the same task.
function Get-KioskAutoUpdateTaskName([string]$Root) {
    $path = [IO.Path]::GetFullPath($Root).TrimEnd('\').ToUpperInvariant()
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $hash = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($path))).Replace('-', '') }
    finally { $sha.Dispose() }
    return 'RPXperienceKioskUpdate-' + $hash.Substring(0, 24)
}

function Remove-KioskAutoUpdateTask([string]$Root) {
    $name = Get-KioskAutoUpdateTaskName $Root
    if (Get-ScheduledTask -TaskPath '\' -TaskName $name -ErrorAction SilentlyContinue) {
        Unregister-ScheduledTask -TaskPath '\' -TaskName $name -Confirm:$false -ErrorAction Stop
    }
}

# ---- one install at a time ----
$script:InstallMutex = $null
function Enter-InstallLock {
    $script:InstallMutex = New-Object Threading.Mutex($false, 'Global\RPXperienceCentreKioskInstaller')
    try { return $script:InstallMutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { return $true }
}
function Exit-InstallLock {
    if ($script:InstallMutex) { try { $script:InstallMutex.ReleaseMutex() } catch { }; $script:InstallMutex.Dispose(); $script:InstallMutex = $null }
}

# The PC's IPv4 addresses, for the line that tells where tablets connect
function Get-LanAddresses {
    return @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -ne 'WellKnown' } | ForEach-Object { $_.IPAddress })
}
# <Jun Kai end>
