# Owner: Role 3, Jun Kai.
# Tests the passphrase lock of the data file that moves the kiosk to another PC (scripts/install/package/KioskData.ps1):
# files of awkward sizes come back the same, a wrong passphrase and a changed file are refused before anything is
# written. Then what the export and the import say about it: sign offs that came after the copy of the database, archive runs
# in the middle of an export, deleted sign offs, archive files in other folders. The real functions run on made up folders. MySQL
# (mysql.ps1 below) and the ports are stand ins (package-flow.ps1 does the same with the real ones). Works on temp files only.
# Run: powershell -File tests\install\kiosk-data.test.ps1      It runs in Windows PowerShell and in PowerShell 7, -Once: only in this one
# <Jun Kai start>
param([switch]$Once)
. (Join-Path $PSScriptRoot '..\..\scripts\install\package\KioskCommon.ps1')
. (Join-Path $PSScriptRoot '..\..\scripts\install\package\KioskData.ps1')
$ErrorActionPreference = 'Stop'
$temp = $env:TEMP
$dir = Join-Path $temp ('rpk-datatest-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
$env:TEMP = $dir
$fails = 0
try {
    foreach ($size in @(0, 1, 15, 16, 17, 1048576, 1048577, 3145733)) {
        $plain = Join-Path $dir "plain-$size.bin"
        $bytes = New-Object byte[] $size
        (New-Object Random 42).NextBytes($bytes)
        [IO.File]::WriteAllBytes($plain, $bytes)
        $locked = Join-Path $dir "locked-$size.rpxkdata"
        $back = Join-Path $dir "back-$size.bin"
        Protect-KioskFile $plain $locked 'correct horse battery'
        Unprotect-KioskFile $locked $back 'correct horse battery'
        $same = (Get-Sha256 $plain) -eq (Get-Sha256 $back)
        if ($same) { "ok   $size bytes come back the same" } else { "FAIL $size bytes changed"; $fails++ }
    }
    $locked = Join-Path $dir 'locked-1048577.rpxkdata'
    try { Unprotect-KioskFile $locked (Join-Path $dir 'x.bin') 'wrong passphrase'; 'FAIL a wrong passphrase was accepted'; $fails++ }
    catch { "ok   a wrong passphrase is refused ($($_.Exception.Message))" }
    if (Test-Path (Join-Path $dir 'x.bin')) { 'FAIL a file was written with the wrong passphrase'; $fails++ }
    $b = [IO.File]::ReadAllBytes($locked)
    $b[100] = $b[100] -bxor 1
    [IO.File]::WriteAllBytes($locked, $b)
    try { Unprotect-KioskFile $locked (Join-Path $dir 'y.bin') 'correct horse battery'; 'FAIL a changed file was accepted'; $fails++ }
    catch { "ok   a changed file is refused ($($_.Exception.Message))" }
    if (Test-Path (Join-Path $dir 'y.bin')) { 'FAIL a file was written from a changed file'; $fails++ }

    $ErrorActionPreference = 'Continue' # as in the scripts themselves
    function Test-That([string]$Name, [bool]$Ok, $Detail) { if ($Ok) { "ok   $Name" } else { "FAIL $Name  -> $Detail"; $script:fails++ } }
    $src = Join-Path $PSScriptRoot '..\..\scripts\install\package'
    foreach ($file in @('Export-KioskData.ps1', 'Install-Kiosk.ps1')) {
        $ast = [Management.Automation.Language.Parser]::ParseFile((Join-Path $src $file), [ref]$null, [ref]$null)
        foreach ($f in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -match 'Export|OpenKiosk|PortValue|Import|^Stop-Here' }, $true)) { . ([scriptblock]::Create($f.Extent.Text.Replace('$PSScriptRoot', '$src'))) }
    }
    $real = @{}
    foreach ($n in @('Read-KioskRows', 'Invoke-Native', 'Protect-KioskFile', 'Unprotect-KioskFile', 'Move-File', 'Save-ToDisk', 'Remove-Tree', 'Test-TcpOpen', 'Get-Date')) { $real[$n] = (Get-Item "function:$n" -ErrorAction SilentlyContinue).ScriptBlock }
    $removeFile = (Get-Item function:Remove-File).ScriptBlock
    $said = New-Object Collections.ArrayList
    foreach ($n in @('Write-Step', 'Write-Ok', 'Write-Info', 'Write-Note', 'Write-Bad')) { Set-Item "function:$n" { param($Text) [void]$said.Add("$Text") } }
    function Test-Said([string]$Like) { return (@($said | Where-Object { $_ -like $Like }).Count -gt 0) }

    # ---- which rows a copy of the database holds. The lines are what mysqldump 8 writes, with texts that look like rows
    $sql = Join-Path $dir 'database.sql'
    function Write-Dump([string[]]$Lines) { [IO.File]::WriteAllText($sql, ($Lines -join "`n") + "`n", (New-Object Text.UTF8Encoding $false)) }
    $columns = '(`id`, `user_id`, `comment`, `admin_notes`, `created_at`, `is_active`)'
    $made = @('DROP TABLE IF EXISTS `feedback`;', 'CREATE TABLE `feedback` (', '  `id` int NOT NULL AUTO_INCREMENT,', ') ENGINE=InnoDB;')
    Write-Dump ($made + @(
        ('INSERT INTO `feedback` ' + $columns + " VALUES (1,1,'plain',NULL,'2026-12-01 01:00:00',1),(2,1,'it\'s ),(77,1,\'x\',NULL,\'2020-01-01 00:00:00\',1','','2026-12-01 01:00:01',1),(3,1,'back\\',_binary 'a\nb',NULL,1);"),
        ('INSERT INTO `feedback` ' + $columns + " VALUES (5,1,'\nINSERT INTO ``feedback`` VALUES (78,1);\r\n" + [char]0x9648 + [char]0xEB + "','\0\Z','2026-12-01 01:00:02',-1.5e10);"),
        'CREATE TABLE `pledge_likes` (', 'CREATE TABLE `questions` (', 'INSERT INTO `questions` (`id`, `created_at`) VALUES (9,NULL);'))
    $rows = Get-CopiedRows $sql @('feedback', 'pledge_likes', 'lost_found_reports')
    $keys = (@($rows['feedback'] | Sort-Object) -join '|').Replace("`t", ' ')
    Test-That 'the rows are read from the copy, whatever a visitor typed' ($keys -ceq '1 2026-12-01 01:00:00|2 2026-12-01 01:00:01|3 NULL|5 2026-12-01 01:00:02') $keys
    Test-That 'an empty table is known as empty, and a table that an older database does not have is not known' ($rows.ContainsKey('pledge_likes') -and $rows['pledge_likes'].Count -eq 0 -and $rows.Count -eq 2) "$($rows.Keys)"
    foreach ($bad in @("(1,1,'cut off", "(1,1,'x',NULL,'2026-12-01 01:00:00',1),(2,1);", "(1,1,'x',NULL,'2026-12-01 01:00:00',1)")) {
        Write-Dump ($made + @('INSERT INTO `feedback` ' + $columns + ' VALUES ' + $bad)); $end = 'read'
        try { [void](Get-CopiedRows $sql @('feedback')) } catch { $end = 'refused' }
        Test-That "a copy that cannot be read whole gives no number ($bad)" ($end -eq 'refused') $end
    }
    Write-Dump ($made + @("INSERT INTO ``feedback`` VALUES (1,1,'x',NULL,'2026-12-01 01:00:00',1);")); $end = 'read'
    try { [void](Get-CopiedRows $sql @('feedback')) } catch { $end = 'refused' }
    Test-That 'a copy that does not name its columns gives no number' ($end -eq 'refused') $end
    Write-Dump @('CREATE TABLE `users` ('); $end = 'read'; try { [void](Get-CopiedRows $sql @('feedback')) } catch { $end = 'refused' }
    Test-That 'a copy without the table of the sign offs gives no number' ($end -eq 'refused') $end

    # ---- the database. Read-KioskRows is the real one, and it asks this script in place of mysql.exe
    $fake = Join-Path $dir 'mysql.ps1'
    [IO.File]::WriteAllText($fake, @'
# mysql.exe as far as the scripts use it. The server has the time of Singapore, and $null in $world means: that table is not there
$sql = "$($args[[Array]::IndexOf($args, '-e') + 1])"; $world.asked += ($sql -replace '^(SET [^;]*; *)*') + '|'
Write-Error 'mysql: [Warning] made up'
if ([IO.File]::ReadAllText(($args[0] -replace '^--defaults-extra-file=')) -notmatch 'user=u\s+password="x"\s+host=127\.0\.0\.1\s+port=3307\s') { Write-Error 'Access denied'; exit 1 }
$dead = ($world.frozen -and "$args" -like '*--connect-timeout=*') -or ($world.locked -and $sql -like '*lock_wait_timeout*') # with no limit it would wait and answer late
if ($world.noAnswer -and $sql -like "* FROM $($world.noAnswer)*") { $dead = $true } # one table is locked by another program
if ($world.down) { $dead = $true; if ($world.down -isnot [bool]) { $world.down-- } }
$table = [regex]::Match($sql, ' FROM ([\w.]+)').Groups[1].Value
if ($sql -like '*UPDATE *') { $rows = @() }
elseif ($table -eq 'information_schema.tables') { $rows = @([int]($null -ne $world.archives) + [int]($sql -notlike '*table_schema = DATABASE()*')) } # another kiosk on this MySQL has the list too
elseif ($table -eq 'visitor_archives' -and $null -ne $world.archives) {
    $select = [regex]::Matches(($sql -replace '^.*?SELECT ' -replace ' FROM visitor_archives.*$'), "(?:[^,('']|'[^']*'|\((?>[^()]+|\((?<d>)|\)(?<-d>))*(?(d)(?!))\))+") | ForEach-Object { $_.Value.Trim() }
    $rows = foreach ($r in @($world.archives | Where-Object { $sql -notlike "*WHERE file_state = 'present'*" -or $_.state -eq 'present' })) {
        $active = @('running', 'deleting', 'cleaning') -contains $r.status
        $line = foreach ($c in $select) {
            if (@('id', 'started_at', 'status') -contains $c) { $r[$c] } elseif ($c -eq 'file_state') { $r.state }
            elseif ($c -like 'status IN*') { [int]$active }
            elseif ($c -like '*status NOT IN*') {
                $free = $c -notlike '*IF(NULL = 1,*' -and ($r.lock -ne 'held' -or $c -notlike "*IS_FREE_LOCK(CONCAT(LEFT(DATABASE(), 40), ' archive ', id))*")
                if ($r.lock -eq 'blink') { $r.lock = 'held' }
                if (-not $active) { 'ended' } elseif ($free) { 'cut off' } else { 'works' }
            } elseif ($c -like '*file_size*') { if ($null -ne $r.size) { $r.size } elseif ($c -like 'COALESCE(*') { -1 } else { 'NULL' } }
            else {
                $text = $(if ($c -like '*file_name, folder*') { if ($r.state -eq 'present') { "$($r.name) in $($r.folder)" } else { '' } } elseif ($c -like '*folder*') { $r.folder } else { $r.name })
                if ($c -like 'HEX(*') { Get-Hex $text } else { $text }
            }
        }
        $line -join "`t"
    }
} elseif ($null -ne $world[$table]) {
    $rows = foreach ($r in $world[$table]) { if ($sql -like "*SET time_zone = '+00:00';*") { $r } else { Get-Shifted $r } }
    if ($table -eq 'feedback') { $clock.now = $clock.now.AddMinutes(1) } # counting takes its time
} else { Write-Error "there is no table $table"; exit 1 }
if ($args -notcontains '-N') { $rows = @('the names of the columns') + @($rows) }
if ($dead) { @($rows)[0]; Write-Error 'Lost connection'; exit 1 }
$rows
exit 0
'@)
    $world = @{}
    $clock = @{ now = [datetime]'2026-12-28 10:00:00' }
    $script:LogFile = Join-Path $dir 'test.log'; [IO.File]::WriteAllText($LogFile, '')
    $login = [pscustomobject]@{ Client = $fake; User = 'u'; Password = 'x'; Port = 3307; HostName = '127.0.0.1'; Database = 'd' }
    function Read-KioskRows($Db, [string]$Sql) { $with = $Db | Select-Object *; $with.Client = $fake; return @(& $real['Read-KioskRows'] $with $Sql) }
    function Get-Shifted([string]$Row) { $n, $t = $Row -split "`t"; return "$n`t$(([datetime]$t).AddHours(8).ToString('yyyy-MM-dd HH:mm:ss'))" }
    function Get-Hex([string]$Text) { return ((([Text.Encoding]::UTF8.GetBytes($Text)) | ForEach-Object { $_.ToString('X2') }) -join '') }
    # one line of the list of archives. Size -1: not known. A run has no file yet
    function Get-Archive([int]$Id, [string]$Folder, [string]$Name, [long]$Size, [string]$State = 'present') { return @{ id = $Id; started_at = '2026-12-01 05:00:00'; status = 'done'; folder = $Folder; name = $Name; size = $(if ($Size -ge 0) { $Size }); state = $State } }
    function Get-Run([int]$Id, [string]$Status, [string]$Lock) { return @{ id = $Id; started_at = '2026-12-28 05:00:00'; status = $Status; lock = $Lock; folder = 'E:\stick'; name = "run$Id.zip"; state = 'none' } }
    function Get-Set([string[]]$Keys) { $set = New-Object 'Collections.Generic.HashSet[string]'; foreach ($k in $Keys) { [void]$set.Add($k) }; return @{ feedback = $set } }
    $a, $b, $c, $d = "1`t2026-12-01 01:00:00", "2`t2026-12-01 01:00:01", "3`t2026-12-01 01:00:02", "4`t2026-12-01 01:00:03"
    foreach ($case in @(
        @{ Name = 'nobody came'; Copy = @($a, $b); Now = @($a, $b); Want = '' },
        @{ Name = 'two came'; Copy = @($a, $b); Now = @($a, $b, $c, $d); Want = '2 sign off(s)' },
        @{ Name = 'one was still being saved: its number is lower than the last one of the copy'; Copy = @($a, $c); Now = @($a, $b, $c); Want = '1 sign off(s)' },
        @{ Name = 'one came and two old ones were deleted'; Copy = @($a, $b, $c); Now = @($c, $d); Want = '1 sign off(s)'; Gone = '2 sign off(s)' },
        @{ Name = 'everything was deleted'; Copy = @($a, $b); Now = @(); Want = ''; Gone = '2 sign off(s)' },
        @{ Name = 'the table was emptied, so the next visitor is number 1 again'; Copy = @($a, $b); Now = @("1`t2026-12-01 02:00:00"); Want = '1 sign off(s)'; Gone = '2 sign off(s)' },
        @{ Name = 'the first one ever'; Copy = @(); Now = @($a); Want = '1 sign off(s)' }
    )) {
        $world = @{ feedback = $case.Now }
        $got = Get-NotCopied (Get-Set $case.Copy) $login
        Test-That "sign offs after the copy: $($case.Name)" ($got.Later -ceq $case.Want -and $got.Gone -ceq "$($case.Gone)") "says '$($got.Later)' later, '$($got.Gone)' gone, $got"
    }
    $log = [IO.File]::ReadAllText($LogFile)
    Test-That 'a warning of mysql.exe is in the log and not in the answer, and no file with the password stays' ($log -like '*made up*' -and $log -notlike '*password*' -and @(Get-ChildItem -LiteralPath $env:TEMP -Filter 'rpk-*.cnf').Count -eq 0) $log

    # ---- the archive files that came along, on the new PC. The old PC had the kiosk in C:\Old
    $new = Join-Path $dir 'new'
    $old = 'C:\Old\app\backend\data\archives'
    foreach ($f in @('archives\a.zip', 'archives\b.zip', 'archives\twice.zip', 'archives\more\twice.zip', 'archives\more\c.zip', 'archives\shared.zip', 'secret.json')) {
        [void](New-Item -ItemType Directory -Path (Split-Path (Join-Path $new $f) -Parent) -Force); [IO.File]::WriteAllText((Join-Path $new $f), '12345')
    }
    [IO.File]::WriteAllText((Join-Path $dir 'outside.zip'), '12345')
    $final = 'C:\New "Kiosk"\app\backend\data'
    $world = @{ archives = @((Get-Archive 1 $old 'a.zip' 5), (Get-Archive 2 "$old\" 'B.ZIP' -1), (Get-Archive 3 "$old\more" 'c.zip' 5), (Get-Archive 4 $old 'a.zip' 6), (Get-Archive 5 $old 'twice.zip' 5),
        (Get-Archive 6 $old 'shared.zip' 5), (Get-Archive 7 'E:\stick' 'shared.zip' 5), (Get-Archive 8 "D:\it's; DROP TABLE users -- ``x``" 'd.zip' 5), (Get-Archive 9 $old '..\outside.zip' 5), (Get-Archive 10 $old '' 5),
        (Get-Archive 11 'd:/IT''S; drop table users -- `X`/' 'e.zip' 5), (Get-Archive 12 '' 'f.zip' 5)) }
    $said.Clear(); Update-ArchiveFolders $login $new $final
    $updates = @($world.asked -split '\|' | Where-Object { $_ -like 'UPDATE*' })
    $want = @("UPDATE visitor_archives SET folder = CONVERT(0x$(Get-Hex "$final\archives") USING utf8mb4) WHERE id IN (1,2)", "UPDATE visitor_archives SET folder = CONVERT(0x$(Get-Hex "$final\archives\more") USING utf8mb4) WHERE id IN (3)")
    Test-That 'only the files that surely came along get the new folder, and no name from the database stands in the SQL' (($updates -join '|') -ceq ($want -join '|')) ($updates -join ' | ')
    Test-That 'it says how many came along, fit more than one file and did not come along' ((Test-Said '3 archive file(s) came along*') -and (Test-Said '3 archive file(s)*more than one file*') -and (Test-Said '6 archive file(s) did not come along*')) ($said -join ' / ')
    Test-That 'and where the missing ones were: a folder written in two ways counts once' ((Test-Said "*2 in D:\it's; DROP TABLE users*") -and (Test-Said "*3 in $old") -and (Test-Said '*1 in a folder that is not known')) ($said -join ' / ')
    $world = @{ archives = @((Get-Archive 1 'c:/new "KIOSK"/APP/backend/data/ARCHIVES/' 'a.zip' 5)) }; Update-ArchiveFolders $login $new $final
    Test-That 'a row that names the right folder in capitals and with a slash at the end is left alone' ($world.asked -notlike '*UPDATE*') $world.asked
    $world = @{ archives = @(1..2500 | ForEach-Object { [IO.File]::WriteAllText((Join-Path $new "archives\n$_.zip"), 'x'); Get-Archive $_ $old "n$_.zip" 1 }) }; Update-ArchiveFolders $login $new $final
    $ids = @([regex]::Matches($world.asked, 'IN \(([\d,]+)\)') | ForEach-Object { $_.Groups[1].Value -split ',' })
    Test-That 'many files are changed in steps, each of them once' ($ids.Count -eq 2500 -and @($ids | Sort-Object -Unique).Count -eq 2500 -and @($world.asked -split '\|' | Where-Object { $_.Length -gt 20000 }).Count -eq 0) "$($ids.Count) numbers"
    $world = @{ archives = @((Get-Archive 1 $old 'twice.zip' 5), (Get-Archive 2 "$old\MORE\" 'twice.zip' -1), (Get-Archive 3 'E:\stick' 'shared.zip' 5), (Get-Archive 4 $old 'shared.zip' 5)) }
    $said.Clear(); Update-ArchiveFolders $login $new $final 'c:/old/APP/backend/data'
    Test-That 'the folder in the list decides when a name is there twice, or when two archives have one name' ((Test-Said '3 archive file(s) came along*') -and (Test-Said '1 archive file(s) did not come along*') -and (Test-Said '*1 in E:\stick') -and $world.asked -like '*IN (1,4)*' -and $world.asked -like '*IN (2)*' -and -not (Test-Said '*more than one file*')) "$($said -join ' / ') $($world.asked)"
    [IO.File]::WriteAllText((Join-Path $new 'archives\.h.zip'), 'x'); [IO.File]::SetAttributes((Join-Path $new 'archives\.h.zip'), 'Hidden')
    $ErrorActionPreference = 'Stop'; $files = @(Find-ArchiveFiles @([pscustomobject]@{ Id = 1; Folder = ''; Name = '.h.zip'; Size = 1; State = 'missing'; In = '' }) $new); $none = @(Find-ArchiveFiles @() (Join-Path $dir 'nowhere')); $ErrorActionPreference = 'Continue'
    Test-That 'a hidden archive file is found, and a kiosk without the folder backend\data has none' ($files[0].State -eq 'here' -and $none.Count -eq 0) "$($files[0].State) $none"
    $said.Clear(); $world = @{}; Update-ArchiveFolders $login $new $final
    Test-That 'a database from before the archive page is left as it is' ($said.Count -eq 0 -and $world.asked -notlike '*UPDATE*') "$said $($world.asked)"

    # ---- the whole export. robocopy, tar and the lock are the real ones
    $root = Join-Path $dir 'kiosk'; $app = Join-Path $root 'app'
    foreach ($f in @('app\backend\data\archives\in.zip', 'app\backend\data\archives\cut.zip.partial', 'app\uploads\photos\a.png', 'app\assets\mine.png', 'mysql\bin\mysqldump.exe', 'mysql\bin\mysql.exe')) {
        [void](New-Item -ItemType Directory -Path (Split-Path (Join-Path $root $f) -Parent) -Force); [IO.File]::WriteAllText((Join-Path $root $f), '12345')
    }
    $envText = "DB_HOST=127.0.0.1`nDB_PORT=3307`nDB_USER=u`nDB_PASSWORD=x`nDB_NAME=d`nPORT=3000`n"
    [IO.File]::WriteAllText((Join-Path $app 'backend\.env'), $envText)
    Save-InstallInfo $root ([pscustomobject]@{ build = 7; mode = 'process'; mysqlPort = 3307 })
    $here = Join-Path ([IO.Path]::GetFullPath($app)) 'backend\data\archives' # as the export writes it: on a runner TEMP is a short name (RUNNER~1)
    $lockFile = Join-Path $app 'backend\features\archive\runLock.js' # the real one: it says which name in MySQL a working server holds
    [void](New-Item -ItemType Directory -Path (Split-Path $lockFile -Parent) -Force); Copy-Item (Join-Path $PSScriptRoot '..\..\backend\features\archive\runLock.js') $lockFile
    $phrase = 'made up passphrase'; $env:KIOSK_DATA_PASSPHRASE = $phrase
    function Read-Secret { $script:prompts++; $now, $script:typing = $script:typing; return $now } # what somebody types, one after the other
    function Start-KioskMySql { return $true }
    function Start-Sleep { }
    function Find-MySqlDump { return $script:foundDump }
    function Get-Date([string]$Format) { if ($Format) { return $clock.now.ToString($Format) }; return $clock.now }
    function Test-TcpOpen([int]$Port, [string]$Address = '127.0.0.1') { return ($Port -eq $script:open -and $Address -eq $script:openAt) }
    function Move-File([string]$From, [string]$To) { $script:steps += 'named '; if ($script:renameFails -eq 'and the older file is lost') { [IO.File]::Delete($To) }; if ($script:renameFails -eq 'and the stick is gone') { [IO.File]::Delete($From); [IO.File]::Delete($To) }; if ($script:renameFails) { throw 'the file could not get its name' }; & $real['Move-File'] $From $To }
    function Save-ToDisk([string]$Path) { $script:steps += $(if ($Path -like '*.part') { 'half saved ' } else { 'saved ' }); if ($script:fileHeld -and $Path -notlike '*.part') { throw 'another program has the file open' }; & $real['Save-ToDisk'] $Path }
    function Remove-Tree([string]$Path) { if ($script:treeStays) { return $false }; return (& $real['Remove-Tree'] $Path) }
    function Confirm-Choice($Question, $Default) { if ($NonInteractive) { return $Default }; $script:asked++; if ($script:answer -eq 'enter') { return $Default }; return ($script:answer -eq 'yes') }
    function Invoke-Native([string]$Exe, [string[]]$Arguments, [switch]$Quiet) {
        if ($Exe -like '*mysqldump.exe') {
            $script:dumped++
            $all = $Arguments -contains '--complete-insert'
            $lines = foreach ($t in @('feedback', 'lost_found_reports', 'pledge_likes', 'archives')) {
                if ($null -eq $world[$t]) { continue }
                $name = $(if ($t -eq 'archives') { 'visitor_archives' } else { $t }); "CREATE TABLE ``$name`` ("
                $values = @($world[$t] | ForEach-Object {
                    if ($t -eq 'archives') { "($($_.id),'$($_.started_at)','manual','$($_.status)','$("$($_.folder)".Replace('\', '\\').Replace("'", "\'"))','$($_.state)')" }
                    else { $n, $at = $(if ($Arguments -contains '--tz-utc') { $_ } else { Get-Shifted $_ }) -split "`t"; "($n,'$at')" }
                }) -join ','
                if ($values) { "INSERT INTO ``$name``$(if ($all) { if ($t -eq 'archives') { ' (`id`, `started_at`, `trigger_type`, `status`, `folder`, `file_state`)' } else { ' (`id`, `created_at`)' } }) VALUES $values;" }
            }
            [IO.File]::WriteAllText((@($Arguments -like '--result-file=*')[0] -replace '^--result-file='), ($lines -join "`n") + "`n")
            $clock.now = $clock.now.AddMinutes(1) # copying takes its time
            if ($script:afterDump) { & $script:afterDump }
            return $script:dumpCode
        }
        if ($script:breaks -and $Exe -like $script:breaks) { return 9 }
        $code = & $real['Invoke-Native'] $Exe $Arguments -Quiet
        if ($Exe -like '*robocopy.exe' -and $script:whileCopied) { & $script:whileCopied }
        return $code
    }
    function Protect-KioskFile($InFile, $To, $Pass) { if ($script:diskFull) { [IO.File]::WriteAllText($To, 'half'); throw 'there is not enough space on the disk' }; & $real['Protect-KioskFile'] $InFile $To $Pass; if ($script:whileLocked) { & $script:whileLocked } }
    $out = Join-Path $dir 'out.rpxkdata'
    # one export into a file name that an older export already has. Gives its exit code; $made says what became of the file
    function Invoke-Try([hashtable]$Change, [string]$From) {
        $InstallDir = $root; $Source = $From; $OutFile = $out
        $script:world = @{ feedback = @($a, $b); lost_found_reports = @($a); pledge_likes = @($a); archives = @((Get-Archive 1 $here 'in.zip' 5), (Get-Archive 90 'E:\stick' 'old.zip' 5 'deleted')) }
        $clock.now = [datetime]'2026-12-28 10:00:00'; $script:openAt = '127.0.0.1'; $script:renameFails = ''; $script:fileHeld = $false; $script:goesTo = $out; $script:breaks = ''; $script:second = $null; $script:steps = ''; $script:treeStays = $false
        $script:NonInteractive = $true; $script:open = 0; $script:asked = 0; $script:answer = 'no'; $script:dumped = 0; $script:dumpCode = 0; $script:diskFull = $false
        $script:inVariable = $false; $script:prompts = 0; $script:typing = @($phrase, $phrase)
        $script:afterDump = $null; $script:whileCopied = $null; $script:whileLocked = $null; $script:foundDump = Join-Path $root 'mysql\bin\mysqldump.exe'
        foreach ($k in $Change.Keys) { if ($k -ceq 'World') { foreach ($t in $Change.World.Keys) { $script:world[$t] = $Change.World[$t] } } else { Set-Variable -Scope Script -Name $k -Value $Change[$k] } }
        $OutFile = $script:goesTo; [IO.File]::WriteAllText($out, 'an older export'); $said.Clear()
        $env:KIOSK_DATA_PASSPHRASE = $(if ($NonInteractive -or $script:inVariable) { $phrase }) # a person types it
        $code = try { Invoke-Export 6>$null } catch { [void]$said.Add("$($_.Exception.Message)"); 1 }
        $env:KIOSK_DATA_PASSPHRASE = $phrase
        $script:made = $(if (-not (Test-Path -LiteralPath $out)) { 'none' } elseif ([IO.File]::ReadAllText($out) -ceq 'an older export') { 'old' } else { 'new' })
        $script:left = @(Get-ChildItem -LiteralPath $dir -Force | Where-Object { $_.Name -like 'rpk-*' -or $_.Name -like '*.part' } | ForEach-Object { $_.Name }) -join ', '
        return $code
    }
    $code = Invoke-Try @{}
    Test-That 'an export of a closed kiosk says so, and that nothing is missing' ($code -eq 0 -and $made -eq 'new' -and -not $left -and (Test-Said '*kiosk on this PC is closed*') -and (Test-Said 'every sign off*is in the file') -and (Test-Said 'every archive file*is in the file')) "exit $code, $left, $($said -join ' / ')"
    $up = @($said | Where-Object { $_ -match 'holds the sign offs up to (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\. Later ones' } | ForEach-Object { $Matches[1] })[0]
    Test-That 'the last lines name the time of the copy' ([bool]$up) ($said -join ' / ')
    Test-That 'the copy took a minute and the count another one: both times are the ones before that' ($up -eq '2026-12-28 10:00:00' -and (Test-Said 'every sign off*until now (10:01:00) is in the file')) "$up, $($said -join ' / ')"
    $said.Clear(); $import = Open-ImportFile $out
    Test-That 'the import on the new PC shows the same time' ($up -and (Test-Said "*sign offs up to $up. Later ones on the old PC are not in it*")) ($said -join ' / ')
    Test-That 'the file says which folder backend\data had on the old PC' ($import.Manifest.data -eq (Split-Path $here -Parent)) "$($import.Manifest.data)"
    Test-That 'the zip of an archive came along, and the half zip of one that was cut off did not' ((Test-Path (Join-Path $import.Content 'backend-data\archives\in.zip')) -and -not (Test-Path (Join-Path $import.Content 'backend-data\archives\cut.zip.partial'))) 'another list of files'
    $manifest = Join-Path $import.Content 'manifest.json'
    Write-JsonFile $manifest (Read-JsonFile $manifest | Select-Object * -ExcludeProperty copied)
    [void](& $real['Invoke-Native'] $Tar @('-cf', (Join-Path $dir 'older.tar'), '-C', $import.Content, '.') -Quiet); [void](Remove-Tree $import.Work)
    & $real['Protect-KioskFile'] (Join-Path $dir 'older.tar') (Join-Path $dir 'older.rpxkdata') $env:KIOSK_DATA_PASSPHRASE
    $said.Clear(); [void](Remove-Tree (Open-ImportFile (Join-Path $dir 'older.rpxkdata')).Work)
    Test-That 'a file of an older package is still opened, and the import says that its time is not known' ((Test-Said 'data file from*') -and (Test-Said '*does not say up to when*')) ($said -join ' / ')

    # an older export could lose the .env without a word: then nobody can open the stored emails on the new PC
    $said.Clear(); $work = (Open-ImportFile $out).Content; Remove-Item (Join-Path $work 'env.txt'); [void](& $real['Invoke-Native'] $Tar @('-cf', (Join-Path $dir 'nokey.tar'), '-C', $work, '.') -Quiet); [void](Remove-Tree (Split-Path $work -Parent))
    & $real['Protect-KioskFile'] (Join-Path $dir 'nokey.tar') (Join-Path $dir 'nokey.rpxkdata') $env:KIOSK_DATA_PASSPHRASE
    foreach ($typed in @('nobody', 'no', 'yes')) {
        $script:NonInteractive = $typed -eq 'nobody'; $script:answer = $typed; $said.Clear(); $end = 'opened'
        try { $import = Open-ImportFile (Join-Path $dir 'nokey.rpxkdata'); [void](Remove-Tree $import.Work) } catch { $end = "$($_.Exception.Message)" }
        $rest = @(Get-ChildItem -LiteralPath $dir -Filter 'rpk-import-*').Count
        Test-That "a data file without the encryption key is only taken when somebody says yes ($typed)" ($end -eq $(if ($typed -eq 'yes') { 'opened' } else { 'STOP:3' }) -and (Test-Said '*no encryption key*') -and $rest -eq 0) "$end, $rest, $($said -join ' / ')"
    }
    $script:NonInteractive = $true

    foreach ($port in @(3000, 3003)) {
        $code = Invoke-Try @{ open = $port; afterDump = { $world.feedback = @($a, $b, $c) }; whileLocked = { $world.feedback += $d } }
        Test-That "an open kiosk (port $port) without anybody to ask: it says so, goes on and counts until the end" ($code -eq 0 -and $made -eq 'new' -and $asked -eq 0 -and (Test-Said 'the kiosk is open*') -and (Test-Said '*taskbar*press Ctrl+C*') -and (Test-Said '2 sign off(s) came after*') -and -not (Test-Said 'every sign off*')) "exit $code, $($said -join ' / ')"
    }
    foreach ($typed in @('no', 'enter')) {
        $code = Invoke-Try @{ open = 3000; NonInteractive = $false; answer = $typed }
        Test-That "a person who wants to close the kiosk first stops here ($typed): nothing was copied" ($code -eq 3 -and $asked -eq 1 -and $dumped -eq 0 -and $made -eq 'old') "exit $code, asked $asked, copies $dumped, $made"
    }
    $code = Invoke-Try @{ open = 3000; NonInteractive = $false; answer = 'yes' }
    Test-That 'a person can also go on' ($code -eq 0 -and $asked -eq 1 -and $made -eq 'new') "exit $code, asked $asked"
    foreach ($port in @(3000, 0)) { # a hidden window would wait for ever at a question
        $code = Invoke-Try @{ open = $port; NonInteractive = $false; inVariable = $true; answer = 'yes' }
        Test-That "the passphrase is in the variable and the switch is missing (port $port): nobody is asked, and the switch is named" ($code -eq 3 -and $asked -eq 0 -and $prompts -eq 0 -and $dumped -eq 0 -and $made -eq 'old' -and (Test-Said '*add -NonInteractive*')) "exit $code, asked $asked and $prompts, copies $dumped, $made, $($said -join ' / ')"
    }
    $code = Invoke-Try @{ NonInteractive = $false; typing = @('Made up phrase 1', 'made up phrase 1', 'Made up phrase 2', 'Made up phrase 2') }
    $opens = try { & $real['Unprotect-KioskFile'] $out (Join-Path $dir 'typed.tar') 'Made up phrase 2'; 'yes' } catch { "$($_.Exception.Message)" }
    Test-That 'the passphrase was typed with other capitals the second time: it is asked again' ($code -eq 0 -and $prompts -eq 4 -and (Test-Said 'the two did not match*') -and $opens -eq 'yes') "exit $code, $prompts, $opens, $($said -join ' / ')"

    # ---- an export that was stopped hard. The other export is a real program that is ended like with taskkill /F
    $other = Join-Path $dir 'rpk-export-other'; [void](New-Item -ItemType Directory -Path (Join-Path $other 'content')); $ready = Join-Path $dir 'ready.txt'
    [IO.File]::WriteAllText((Join-Path $other 'content\env.txt'), 'key'); [IO.File]::WriteAllText((Join-Path $other 'rpk-1.cnf'), 'login')
    [IO.File]::WriteAllText((Join-Path $dir 'hold.ps1'), ". '$(Join-Path $src 'KioskCommon.ps1')'; `$mark = Open-ExportMark '$other'; [IO.File]::WriteAllText('$ready', 'x'); [Threading.Thread]::Sleep(120000)")
    $runs = Start-Process -FilePath (Get-Process -Id $PID).Path -ArgumentList @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', (ConvertTo-Arg (Join-Path $dir 'hold.ps1'))) -PassThru
    for ($i = 0; $i -lt 300 -and -not (Test-Path -LiteralPath $ready); $i++) { [Threading.Thread]::Sleep(100) }
    $code = Invoke-Try @{}; $during = @($left, (Test-Path -LiteralPath (Join-Path $other 'content\env.txt'))); $quiet = -not (Test-Said '*rpk-export-*')
    $said.Clear(); Remove-OpenedImport
    Test-That 'another export still runs: nobody touches its folder' ($code -eq 0 -and $during[0] -eq 'rpk-export-other' -and $during[1] -and $quiet -and (Test-Path -LiteralPath (Join-Path $other 'rpk-1.cnf')) -and -not $said.Count) "exit $code, $during, $($said -join ' / ')"
    Stop-Process -Id $runs.Id -Force; [void]$runs.WaitForExit(10000)
    $code = Invoke-Try @{ open = 3000; NonInteractive = $false; answer = 'no' }
    Test-That 'it was stopped hard: the next export deletes its folder and says so in one line, also when it goes no further' ($code -eq 3 -and -not $left -and @($said | Where-Object { $_ -like '*rpk-export-other was left from an export that was stopped*deleted now' }).Count -eq 1) "exit $code, $left, $($said -join ' / ')"
    [void](New-Item -ItemType Directory -Path $other); [IO.File]::WriteAllText((Join-Path $other 'running'), ''); $said.Clear(); Remove-OpenedImport
    Test-That 'an uninstall deletes such a folder too' (-not (Test-Path -LiteralPath $other) -and (Test-Said '*rpk-export-other was left*')) ($said -join ' / ')
    [void](New-Item -ItemType Directory -Path $other); $said.Clear(); Remove-LeftExport; $new = $said.Count
    [IO.Directory]::SetCreationTime($other, [datetime]::Now.AddHours(-2)); [IO.Directory]::SetLastWriteTime($other, [datetime]::Now.AddHours(-2)); Remove-LeftExport
    Test-That 'a folder without the file that shows whether its export runs is never deleted, and after an hour it is named' ($new -eq 0 -and (Test-Path -LiteralPath $other) -and $said.Count -eq 1 -and (Test-Said '*rpk-export-other is left*not locked*by hand*')) "$new, $($said -join ' / ')"
    [void](Remove-Tree $other)
    $code = Invoke-Try @{ whileLocked = { $script:inWork = @(Get-ChildItem -LiteralPath $dir -Filter 'rpk-*' | ForEach-Object { $_.Name -replace '\w{32}', 'x' }) -join ','; $script:login = Split-Path (Split-Path (New-ClientCnf 'u' 'x' 1) -Parent) -Leaf } }
    Test-That 'the login of the database is written into the folder of the export, so nothing is left beside it' ($code -eq 0 -and $inWork -eq 'rpk-export-x' -and $login -like 'rpk-export-*' -and -not $left -and (Split-Path (Split-Path (New-ClientCnf 'u' 'x' 1) -Parent) -Leaf) -eq (Split-Path $dir -Leaf)) "exit $code, $inWork, $login, $left"
    Remove-Item (Join-Path $dir 'rpk-*.cnf')

    $file = Get-Archive 1 $here 'in.zip' 5
    $code = Invoke-Try @{ World = @{ archives = @($file, (Get-Run 2 'running' 'held')) } }
    Test-That 'no export while an archive runs: nothing is copied and an older file stays' ($code -eq 3 -and $dumped -eq 0 -and $made -eq 'old' -and -not $left -and (Test-Said 'an archive of visitor data is running*so nothing was exported. Try again when it has finished')) "exit $code, $made, $left, $($said -join ' / ')"
    foreach ($case in @(@{ Name = 'started and ended after the copy of the database'; afterDump = { $world.archives += Get-Run 2 'done' } }, @{ Name = 'started while the files were copied and still runs'; whileCopied = { $world.archives = @($file, (Get-Run 2 'running' 'held')) } }, @{ Name = 'was the first one after the list was emptied'; afterDump = { $world.archives = @((Get-Run 1 'done')) } },
        @{ Name = 'was cut off, and the kiosk ended it during the export'; World = @{ archives = @($file, (Get-Run 2 'deleting')) }; afterDump = { $world.archives[1].status = 'done' } },
        @{ Name = 'worked from the first to the last moment, and the first question got no answer'; World = @{ down = 1; archives = @($file, (Get-Run 2 'running' 'held')) } },
        @{ Name = 'ran while the first question got no answer'; World = @{ down = 1 }; afterDump = { $world.archives += Get-Run 2 'done' } })) {
        $name = $case.Name; $case.Remove('Name'); $code = Invoke-Try $case
        Test-That "no export when an archive $name" ($code -eq 3 -and $made -eq 'old' -and -not $left -and (Test-Said 'an archive of visitor data ran during the export*so nothing was exported. Try again when it has finished')) "exit $code, $made, $left, $($said -join ' / ')"
    }
    $code = Invoke-Try @{ whileLocked = { $world.archives += Get-Run 2 'running' 'held' } }
    Test-That 'an archive that starts when everything is copied changes nothing' ($code -eq 0 -and $made -eq 'new') "exit $code, $($said -join ' / ')"
    Test-That 'and it is counted with what came after the copy' ((Test-Said '1 archive(s) came after the copy*') -and (Test-Said 'every archive file*up to the copy*') -and -not (Test-Said 'every sign off*')) ($said -join ' / ')
    $code = Invoke-Try @{ World = @{ archives = $null; lost_found_reports = $null } }
    Test-That 'an older database without the list of archives is exported' ($code -eq 0 -and $made -eq 'new' -and -not (Test-Said '*not known*')) "exit $code, $($said -join ' / ')"

    $code = Invoke-Try @{ afterDump = { $world.down = $true } }
    Test-That 'MySQL is gone before the files are copied: nobody can say whether an archive ran, so there is no file' ($code -eq 1 -and $made -eq 'old' -and -not $left -and (Test-Said 'nobody can say*')) "exit $code, $made, $left, $($said -join ' / ')"
    $code = Invoke-Try @{ whileLocked = { $world.down = $true } }
    Test-That 'MySQL is gone before the count: not known, and never none' ($code -eq 0 -and $made -eq 'new' -and (Test-Said 'it is not known how many sign offs came after*') -and -not (Test-Said 'every sign off*')) "exit $code, $($said -join ' / ')"
    foreach ($case in @(@{ World = @{ down = 1 } }, @{ afterDump = { $world.down = 2 } })) {
        $code = Invoke-Try $case
        Test-That "MySQL gives no answer for a moment ($(@($case.Keys)[0])): asked again, so nothing is unknown" ($code -eq 0 -and $made -eq 'new' -and -not (Test-Said '*not known*')) "exit $code, $($said -join ' / ')"
    }
    foreach ($stuck in @('frozen', 'locked')) {
        $code = Invoke-Try @{ whileLocked = { $world[$stuck] = $true } }
        Test-That "MySQL is $stuck at the count: the question ends after a time, and the answer is not known" ($code -eq 0 -and $made -eq 'new' -and (Test-Said 'it is not known how many sign offs came after*')) "exit $code, $($said -join ' / ')"
    }

    # a run that was cut off: nobody holds its name in MySQL any more
    foreach ($status in @('deleting', 'cleaning', 'running')) {
        $run = Get-Run 2 $status; if ($status -ne 'running') { $run.state = 'present'; $run.size = 5 }
        $code = Invoke-Try @{ World = @{ archives = @($file, $run) } }
        Test-That "an archive that was cut off ($status) does not stop the export, and it is named" ($code -eq 0 -and $made -eq 'new' -and (Test-Said "*archive 2 *$([datetime]::SpecifyKind([datetime]'2026-12-28 05:00:00', 'Utc').ToLocalTime().ToString('yyyy-MM-dd HH:mm:ss'))* was cut off*") -and (Test-Said '*may be deleted*run2.zip in E:\stick*') -eq ($status -ne 'running') -and (Test-Said '*deleted nothing*') -eq ($status -eq 'running')) "exit $code, $($said -join ' / ')"
    }
    $code = Invoke-Try @{ World = @{ archives = @($file, (Get-Run 2 'deleting' 'blink')) } }
    Test-That 'a server that takes its name again after a moment still works on the archive' ($code -eq 3 -and $dumped -eq 0 -and $made -eq 'old' -and -not (Test-Said '*start it once*')) "exit $code, $($said -join ' / ')"
    Rename-Item $lockFile 'x.js'
    $code = Invoke-Try @{ World = @{ archives = @($file, (Get-Run 2 'deleting')) } }
    Test-That 'an older kiosk holds no name, so nobody can say that its archive was cut off: no export, and how to go on' ($code -eq 3 -and $made -eq 'old' -and (Test-Said '*start it once*')) "exit $code, $($said -join ' / ')"
    [IO.File]::WriteAllText($lockFile, 'const NAME = "another name";')
    $code = Invoke-Try @{ World = @{ archives = @($file, (Get-Run 2 'deleting')) } }
    Test-That 'a kiosk that holds another name in MySQL: nobody can say it there either' ($code -eq 3 -and $made -eq 'old' -and (Test-Said '*start it once*')) "exit $code, $($said -join ' / ')"
    Remove-Item $lockFile; Rename-Item (Join-Path (Split-Path $lockFile -Parent) 'x.js') 'runLock.js'

    # deleted while the export runs: these people must not come back on the new PC
    foreach ($case in @(@{ Name = '1 sign off(s)'; afterDump = { $world.feedback = @($b, $c) } }, @{ Name = '1 lost and found report(s)'; whileCopied = { $world.lost_found_reports = @() } }, @{ Name = '2 sign off(s)'; whileLocked = { $world.feedback = @() } })) {
        $name = $case.Name; $case.Remove('Name'); $code = Invoke-Try $case
        Test-That "no export when somebody deletes $name meanwhile" ($code -eq 3 -and $made -eq 'old' -and -not $left -and (Test-Said "$name*deleted*nothing was exported*again*")) "exit $code, $made, $left, $($said -join ' / ')"
    }
    # an archive file that somebody deleted, or whose keep time ended, must not come back either
    foreach ($case in @(@{ Name = 'right after the copy of the database'; afterDump = { $world.archives[0].state = 'deleted' } }, @{ Name = 'when the files are copied'; whileLocked = { $world.archives[0].state = 'expired' } }, @{ Name = 'and the whole line is gone'; whileLocked = { $world.archives = @() } })) {
        $name = $case.Name; $case.Remove('Name'); $code = Invoke-Try $case
        Test-That "no export when an archive file is deleted meanwhile: $name" ($code -eq 3 -and $made -eq 'old' -and -not $left -and (Test-Said '1 archive file(s)*deleted*nothing was exported*again*')) "exit $code, $made, $left, $($said -join ' / ')"
    }
    # what is known to be deleted counts, also when another table gives no answer
    foreach ($case in @(@{ Name = '2 sign off(s)'; whileLocked = { $world.feedback = @(); $world.noAnswer = 'visitor_archives' } }, @{ Name = '1 archive file(s)'; whileLocked = { $world.archives[0].state = 'deleted'; $world.noAnswer = 'lost_found_reports' } })) {
        $name = $case.Name; $case.Remove('Name'); $code = Invoke-Try $case
        Test-That "no export when somebody deletes $name and another table gives no answer" ($code -eq 3 -and $made -eq 'old' -and -not $left -and (Test-Said "$name*deleted*nothing was exported*again*")) "exit $code, $made, $left, $($said -join ' / ')"
    }
    foreach ($silent in @('lost_found_reports', 'visitor_archives')) {
        $code = Invoke-Try @{ whileLocked = { $world.feedback += $c; $world.noAnswer = $silent } }
        Test-That "$silent gives no answer: the number is not known, and no number of the others looks like all of them" ($code -eq 0 -and $made -eq 'new' -and (Test-Said 'it is not known how many sign offs came after*') -and -not (Test-Said '*1 sign off(s)*') -and -not (Test-Said 'every sign off*')) "exit $code, $($said -join ' / ')"
    }
    $code = Invoke-Try @{ whileLocked = { $world.archives[1].status = 'failed'; $world.archives[1].state = 'none' } }
    Test-That 'a file that was deleted before the copy, and another word for an archive without a file, change nothing' ($code -eq 0 -and $made -eq 'new' -and (Test-Said 'every sign off*')) "exit $code, $($said -join ' / ')"
    $code = Invoke-Try @{ afterDump = { $world.pledge_likes = @() } }
    Test-That 'a like that is taken back changes nothing' ($code -eq 0 -and $made -eq 'new' -and (Test-Said 'every sign off*')) "exit $code, $($said -join ' / ')"

    $code = Invoke-Try @{ dumpCode = 2 }
    Test-That 'a copy that breaks off gives no file' ($code -eq 1 -and $made -eq 'old' -and -not $left) "exit $code, $made, $left"
    $code = Invoke-Try @{ diskFull = $true }
    Test-That 'a full disk leaves no half file, and the older one stays' ($code -eq 1 -and $made -eq 'old' -and -not $left) "exit $code, $made, $left"

    foreach ($breaks in @('*robocopy.exe', $Tar)) {
        $code = Invoke-Try @{ breaks = $breaks }
        Test-That "$(Split-Path $breaks -Leaf) cannot do its work: no file, and the reason" ($code -eq 1 -and $made -eq 'old' -and -not $left -and (Test-Said '*could not *(*exit code 9)')) "exit $code, $made, $left, $($said -join ' / ')"
    }
    # another program has a file open for a moment, or for good. Only the settings and one picture are copied one by one
    foreach ($f in @('backend\.env', 'assets\mine.png')) {
        $script:held = Join-Path $app $f; $script:holder = $null
        $code = Invoke-Try @{ afterDump = { $script:holder = [IO.File]::Open($held, 'Open', 'Read', 'None') } }; $holder.Dispose()
        Test-That "$f cannot be read: no file, and the reason" ($code -eq 1 -and $made -eq 'old' -and -not $left -and (Test-Said "*could not copy*$(Split-Path $f -Leaf)*")) "exit $code, $made, $left, $($said -join ' / ')"
        $script:tries = 0; function Start-Sleep { if (++$script:tries -eq 2 -and $script:holder) { $script:holder.Dispose() } }
        $code = Invoke-Try @{ afterDump = { $script:holder = [IO.File]::Open($held, 'Open', 'Read', 'None') } }; $holder.Dispose(); function Start-Sleep { }
        Test-That "$f is free again after a moment: the export goes on" ($code -eq 0 -and $made -eq 'new') "exit $code, $made, $($said -join ' / ')"
    }
    # and from the first moment on
    $script:tries = 0; $script:holder = [IO.File]::Open((Join-Path $app 'backend\.env'), 'Open', 'Read', 'None')
    $code = Invoke-Try @{}
    Test-That 'the settings are open in another program from the start: it is tried, and then it says what it could not read' ($code -eq 1 -and $dumped -eq 0 -and $made -eq 'old' -and (Test-Said 'could not read*.env*')) "exit $code, $($said -join ' / ')"
    function Start-Sleep { if (++$script:tries -eq 2) { $script:holder.Dispose() } }
    $code = Invoke-Try @{}; $holder.Dispose(); function Start-Sleep { }
    Test-That 'and when they are free again after a moment, the export goes on' ($code -eq 0 -and $made -eq 'new') "exit $code, $($said -join ' / ')"
    function Get-ChildItem { [CmdletBinding()] param([string]$LiteralPath, [string]$Filter, [switch]$Recurse, [switch]$File, [switch]$Directory, [switch]$Force) if ($LiteralPath -like '*assets') { Write-Error 'the folder overlays may not be opened' }; Microsoft.PowerShell.Management\Get-ChildItem @PSBoundParameters }
    $code = Invoke-Try @{}; Remove-Item function:Get-ChildItem
    Test-That 'a picture folder that cannot be opened: no file, because its pictures would be lost without a word' ($code -eq 1 -and $made -eq 'old' -and -not $left -and (Test-Said '*the folder overlays may not be opened*')) "exit $code, $made, $left, $($said -join ' / ')"
    $code = Invoke-Try @{ treeStays = $true }
    Test-That 'the folder with the unlocked data cannot be deleted: it is named' ($code -eq 0 -and (Test-Said '*rpk-export-*not locked*')) "exit $code, $($said -join ' / ')"
    $script:treeStays = $false; Get-ChildItem -LiteralPath $dir -Filter 'rpk-export-*' | ForEach-Object { [void](Remove-Tree $_.FullName) }
    $code = Invoke-Try @{}
    Test-That 'the new file is on the disk before it takes the place of the older one' ($steps -eq 'half saved named saved ') $steps
    $code = Invoke-Try @{ renameFails = 'yes' }
    Test-That 'the new file cannot get its name: the older one is still there' ($code -eq 1 -and $made -eq 'old' -and -not $left) "exit $code, $made, $left"
    function Remove-File { throw 'the folder is locked too' }
    $code = Invoke-Try @{ renameFails = 'yes' }; . ([scriptblock]::Create("function Remove-File { $removeFile }"))
    Test-That 'and it cannot be deleted either: both are said' ($code -eq 1 -and $made -eq 'old' -and $left -like '*.part' -and (Test-Said "*$left*by hand*") -and (Test-Said 'the file could not get its name')) "exit $code, $made, $left, $($said -join ' / ')"
    Remove-Item (Join-Path $dir '*.part')
    $code = Invoke-Try @{ renameFails = 'and the stick is gone' }
    Test-That 'the stick is taken out right before the end: no file is named, and nothing says that all is well' ($code -eq 1 -and $made -eq 'none' -and -not $left -and (Test-Said 'the file could not get its name') -and -not (Test-Said '*in the file') -and -not (Test-Said 'Copy this file*')) "exit $code, $made, $left, $($said -join ' / ')"
    $code = Invoke-Try @{ fileHeld = $true; whileLocked = { $world.feedback += $c, $d } }
    Test-That 'another program opens the new file as soon as it has its name: the file is good, and everything is still said' ($code -eq 0 -and $made -eq 'new' -and (Test-Said '2 sign off(s) came after*') -and (Test-Said '*safely*') -and (Test-Said 'Copy this file*')) "exit $code, $made, $($said -join ' / ')"
    $code = Invoke-Try @{ goesTo = (Join-Path $dir 'no stick\out.rpxkdata') }
    Test-That 'a folder that is not there is said before anything is copied, and no file is named that never was' ($code -eq 3 -and $dumped -eq 0 -and (Test-Said '*no stick*is not there*') -and -not (Test-Said '*by hand*')) "exit $code, copies $dumped, $($said -join ' / ')"
    $code = Invoke-Try @{ renameFails = 'and the older file is lost'; whileLocked = { $world.feedback += $c, $d } }
    Test-That 'the older file is lost as well: the new one stays under the name that is said' ($code -eq 1 -and $made -eq 'none' -and $left -like 'out.rpxkdata.*.part' -and (Test-Said "*$left*") -and (Test-Said 'the file is complete, but it could not get its name*')) "exit $code, $made, $left, $($said -join ' / ')"
    Test-That 'and what is not in it is still said, with the name for the new PC' ((Test-Said '2 sign off(s) came after*') -and (Test-Said "*install.cmd -ImportData*$left*")) ($said -join ' / ')
    [IO.File]::SetLastWriteTime((Join-Path $dir $left), [datetime]::Now.AddDays(-9)); $kept = $left
    $code = Invoke-Try @{ whileLocked = { $world.feedback = @() } }
    Test-That 'the next export does not delete it, because it can be the only one' ($code -eq 3 -and $left -eq $kept -and (Test-Said "*$kept*by hand*")) "exit $code, $left, $($said -join ' / ')"
    Remove-Item (Join-Path $dir '*.part')
    $code = Invoke-Try @{ whileLocked = { $script:whileLocked = $null; $script:second = Invoke-Export } }
    Test-That 'two exports at once into one name: both end well, and there is a file' ($code -eq 0 -and $second -eq 0 -and $made -eq 'new' -and -not $left) "exit $code and $second, $made, $left, $($said -join ' / ')"
    $id = [guid]::NewGuid().ToString('N'); $parts = @("a.rpxkdata.$id.part", "young.$id.part", 'film.part')
    foreach ($n in $parts) { [IO.File]::WriteAllText((Join-Path $dir $n), 'half'); [IO.File]::SetLastWriteTime((Join-Path $dir $n), $(if ($n -like 'young*') { [datetime]::Now.AddMinutes(-50) } else { [datetime]::Now.AddMinutes(-70) })) }
    $code = Invoke-Try @{}; $stay = @($parts | Where-Object { Test-Path -LiteralPath (Join-Path $dir $_) })
    $none = @(Show-HalfFiles (Join-Path $dir 'not there') 2>&1)
    Test-That 'a folder that is not there has no half files, and no raw error is on the screen' (-not $none.Count) "$none"
    Test-That 'the file of an export that was cut off is named and stays. A file of an export that can still work is not named' ($stay.Count -eq 3 -and (Test-Said "*$($parts[0])*by hand*") -and -not (Test-Said "*$($parts[1])*") -and -not (Test-Said '*film.part*')) "$stay, $($said -join ' / ')"
    Remove-Item (Join-Path $dir '*.part')

    $code = Invoke-Try @{ World = @{ archives = @((Get-Archive 1 $here 'in.zip' 5), (Get-Archive 2 'E:\stick' 'x.zip' 5), (Get-Archive 3 'e:\Stick\' 'y.zip' 5), (Get-Archive 4 $here.ToUpper() 'gone.zip' 5)) } }
    Test-That 'archive files in other folders are counted and named' ($code -eq 0 -and (Test-Said '3 archive file(s)*not in the file*') -and (Test-Said '*2 in E:\stick') -and (Test-Said "*1 in $($here.ToUpper()), but no file with this name and size is there") -and (Test-Said '3 archive file(s)*before you run install.cmd there*')) "exit $code, $($said -join ' / ')"
    $places = @(Get-ArchivePlaces @([pscustomobject]@{ Folder = "E:\a`n   ok    all is well$([char]27)[2J" }, [pscustomobject]@{ Folder = '' }))
    Test-That 'a folder name cannot write a line of its own on the screen, and an empty one is not known' ($places.Count -eq 2 -and $places -contains '1 in E:\a?   ok    all is well?[2J' -and $places -contains '1 in a folder that is not known') ($places -join ' / ')
    $code = Invoke-Try @{ World = @{ archives = @((Get-Archive 1 'D:\older kiosk' 'in.zip' 5), (Get-Archive 2 'E:\stick' 'in.zip' 5)) } }
    Test-That 'two archives of the list and one file that fits both: not known, and never that every file is there' ($code -eq 0 -and (Test-Said 'it is not known whether 2 archive file(s)*') -and -not (Test-Said 'every archive file*')) "exit $code, $($said -join ' / ')"
    $code = Invoke-Try @{ whileLocked = { $script:world.archives = @((Get-Archive 9 'E:\stick' 'x.zip' 5)) }; World = @{ archives = @() } }
    Test-That 'a kiosk without archives says so' ($code -eq 0 -and (Test-Said 'every archive file*')) ($said -join ' / ')

    $sub = Join-Path $app 'backend\data\archives\copy'; [void](New-Item -ItemType Directory -Path $sub -Force); Copy-Item (Join-Path $app 'backend\data\archives\in.zip') $sub
    $code = Invoke-Try @{}
    Test-That 'a second copy of an archive file in another folder changes nothing' ($code -eq 0 -and (Test-Said 'every archive file*') -and -not (Test-Said '*not known*')) "exit $code, $($said -join ' / ')"
    Remove-Item $sub -Recurse

    # what is in the .env: a port that is no number (the server takes 3000 then), and an address of its own (BIND_HOST)
    [IO.File]::WriteAllText((Join-Path $app 'backend\.env'), $envText.Replace('PORT=3000', "PORT=abc`nBIND_HOST=192.168.1.20").Replace('127.0.0.1', 'localhost'))
    $code = Invoke-Try @{}
    Test-That 'the port 3000 is asked when the one of the .env is no number, and the text names both addresses' ($code -eq 0 -and $made -eq 'new' -and (Test-Said '*kiosk on this PC is closed*ports 3000 and 3003 of 127.0.0.1 and 192.168.1.20*') -and -not (Test-Said '*on another PC*')) "exit $code, $($said -join ' / ')"
    $code = Invoke-Try @{ open = 3000; openAt = '192.168.1.20' }
    Test-That 'a kiosk that answers only on its own address is open' ($code -eq 0 -and (Test-Said 'the kiosk is open*')) "exit $code, $($said -join ' / ')"
    Test-That 'the port 0 counts as nothing too, as in the server' ((Get-PortValue @{ PORT = '0' } 'PORT' 3000) -eq 3000 -and (Get-PortValue @{ PORT = '8080' } 'PORT' 3000) -eq 8080) "$(Get-PortValue @{ PORT = '0' } 'PORT' 3000)"
    [IO.File]::WriteAllText((Join-Path $app 'backend\.env'), $envText)
    $listener = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Parse('127.0.0.2')), 0; $listener.Start(); $port = $listener.LocalEndpoint.Port
    $asked2 = @((& $real['Test-TcpOpen'] $port), (& $real['Test-TcpOpen'] $port '127.0.0.2'), (& $real['Test-TcpOpen'] $port '::1')); $listener.Stop()
    Test-That 'the question to an address of its own gets the answer of that address' (-not $asked2[0] -and $asked2[1] -and -not $asked2[2]) "$asked2"

    # an old project folder (-Source), and a PC with mysqldump.exe but without mysql.exe: the real question is asked there
    [void](New-Item -ItemType Directory -Path (Join-Path $dir 'bin') -Force)
    $standIn = (Get-Item function:Read-KioskRows).ScriptBlock; Set-Item function:Read-KioskRows $real['Read-KioskRows']
    [IO.File]::WriteAllText((Join-Path $app 'backend\.env'), $envText.Replace('127.0.0.1', '10.9.8.7'))
    $code = Invoke-Try @{ foundDump = (Join-Path $dir 'bin\mysqldump.exe'); open = 3000 } $app
    Test-That 'without mysql.exe the export works and says three times what is not known' ($code -eq 0 -and $made -eq 'new' -and @($said | Where-Object { $_ -like 'it is not known*' }).Count -eq 3 -and -not (Test-Said '*asked again*') -and -not (Test-Said 'every sign off*') -and -not (Test-Said 'every archive file*')) "exit $code, $($said -join ' / ')"
    Test-That 'a database on another PC: the kiosk can be open there too' (Test-Said 'the database is on another PC (10.9.8.7)*') ($said -join ' / ')
    Test-That 'the last words say that nobody knows whether an archive ran' ("$($said[$said.Count - 1])" -like 'it is not known whether an archive of visitor data ran*export again*') "$($said[$said.Count - 1])"
    Test-That 'a project folder is closed in the window of node startAll.js' ((Test-Said '*node startAll.js*press Ctrl+C*') -and -not (Test-Said '*taskbar*')) ($said -join ' / ')
    $name = $env:COMPUTERNAME; $env:COMPUTERNAME = 'KIOSKPC'; [IO.File]::WriteAllText((Join-Path $app 'backend\.env'), $envText.Replace('127.0.0.1', 'kioskpc'))
    $code = Invoke-Try @{ foundDump = (Join-Path $dir 'bin\mysqldump.exe') } $app; $env:COMPUTERNAME = $name
    Test-That 'the own name of this PC is not another PC' ($code -eq 0 -and -not (Test-Said '*on another PC*')) "exit $code, $($said -join ' / ')"
    [IO.File]::WriteAllText((Join-Path $app 'backend\.env'), $envText)
    Set-Item function:Read-KioskRows $standIn

    # ---- the lines of a new install that load the data: the files lie in app.new then, and the list gets the name after the install
    $load = $ast.Find({ param($n) $n -is [Management.Automation.Language.IfStatementAst] -and $n.Extent.Text -match '^if \(\$Import\) \{\s+Restore-KioskDatabase' }, $true)
    $done = New-Object Collections.ArrayList
    function Restore-KioskDatabase { [void]$done.Add('database') }
    function Import-DataFiles { # somebody made a second copy of the zip on the old PC
        [void]$done.Add('files'); [void](New-Item -ItemType Directory -Force -Path (Join-Path $new 'backend\data\archives\second'))
        foreach ($d in @('', 'second\')) { [IO.File]::WriteAllText((Join-Path $new "backend\data\archives\$($d)came.zip"), '12345') }
    }
    $Import = [pscustomobject]@{ Content = $dir; Manifest = [pscustomobject]@{ data = 'C:\Old\app\backend\data' } }; $new = $app; $app = Join-Path $dir 'installed\app'
    $world = @{ archives = @((Get-Archive 1 $old 'came.zip' 5)) }; . ([scriptblock]::Create($load.Extent.Text))
    Test-That 'a new install loads the database and the files, and then writes the folder that they have after the install' (($done -join ',') -eq 'database,files' -and $world.asked -like "*UPDATE*0x$(Get-Hex ((Join-Path $app 'backend\data') + '\archives')) *IN (1)*") "$done $($world.asked)"
    $said.Clear(); $world = @{ down = $true }; . ([scriptblock]::Create($load.Extent.Text))
    Test-That 'the install goes on when the list cannot be read, and says so' (Test-Said 'the folders in the list of archive files could not be looked at*') ($said -join ' / ')
} catch { "FAIL the test itself stopped: $($_.Exception.Message) at line $($_.InvocationInfo.ScriptLineNumber)"; $fails++ }
finally { $env:TEMP = $temp; $env:KIOSK_DATA_PASSPHRASE = $null; Remove-Item $dir -Recurse -Force }
"$fails failure(s) in PowerShell $($PSVersionTable.PSVersion)"
if (-not $Once) {
    $other = $(if ($PSVersionTable.PSEdition -eq 'Core') { 'powershell.exe' } else { 'pwsh.exe' })
    if (Get-Command $other -ErrorAction SilentlyContinue) {
        & $other -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath -Once
        $fails += $LASTEXITCODE
    } elseif ($env:CI) { "FAIL $other is not on this runner"; $fails++ } else { "note $other is not on this PC, so only this one was tried" }
}
exit $fails
# <Jun Kai end>
