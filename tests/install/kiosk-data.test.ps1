# Owner: Role 3, Jun Kai.
# Tests the passphrase lock of the data file that moves the kiosk to another PC (scripts/install/package/KioskData.ps1):
# files of awkward sizes come back the same, a wrong passphrase and a changed file are refused before anything is
# written. Then what the export and the import say about it: sign offs that came after the copy of the database, archive runs
# in the middle of an export, archive files in other folders. The real functions run on made up folders, and MySQL and the
# ports are stand ins (package-flow.ps1 does the same with the real ones). Works on temp files only.
# Run: powershell -File tests\install\kiosk-data.test.ps1      It runs in Windows PowerShell and in PowerShell 7, -Once: only in this one
# <Jun Kai start>
param([switch]$Once)
. (Join-Path $PSScriptRoot '..\..\scripts\install\package\KioskCommon.ps1')
. (Join-Path $PSScriptRoot '..\..\scripts\install\package\KioskData.ps1')
$ErrorActionPreference = 'Stop'
$temp = $env:TEMP
$dir = Join-Path $temp ('rpk-datatest-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir | Out-Null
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
        foreach ($f in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -match 'Export|OpenKiosk|Import|^Stop-Here' }, $true)) { . ([scriptblock]::Create($f.Extent.Text.Replace('$PSScriptRoot', '$src'))) }
    }
    $real = @{}
    foreach ($n in @('Read-KioskRows', 'Invoke-Native', 'Protect-KioskFile')) { $real[$n] = (Get-Item "function:$n" -ErrorAction SilentlyContinue).ScriptBlock }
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
    Test-That 'an empty table is known as empty, and a table that an older database does not have is not known' ($rows.ContainsKey('pledge_likes') -and $rows['pledge_likes'].Count -eq 0 -and -not $rows.ContainsKey('lost_found_reports')) "$($rows.Keys)"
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

    # ---- the database, as Read-KioskRows would answer. $null in $world: that table is not there
    $world = @{}
    function Read-KioskRows($Db, [string]$Sql) {
        if ($script:world.down) { throw 'the database gave no answer' }
        $script:world.asked += "$Sql|"
        if ($Sql -like '*information_schema*') { return $(if ($null -eq $script:world.archives) { '0' } else { '1' }) }
        if ($Sql -like 'UPDATE*') { return }
        if ($Sql -like '*status IN*') { return $script:world.runs }
        if ($Sql -like '*HEX(*') { return $script:world.archives }
        if ($Sql -match 'FROM (\w+)$') { return $script:world[$Matches[1]] }
        throw "no answer for $Sql"
    }
    function Get-Hex([string]$Text) { return ((([Text.Encoding]::UTF8.GetBytes($Text)) | ForEach-Object { $_.ToString('X2') }) -join '') }
    function Get-Archive([int]$Id, [string]$Folder, [string]$Name, [long]$Size) { return "$Id`t$(Get-Hex $Folder)`t$(Get-Hex $Name)`t$Size" }
    function Get-Set([string[]]$Keys) { $set = New-Object 'Collections.Generic.HashSet[string]'; foreach ($k in $Keys) { [void]$set.Add($k) }; return @{ feedback = $set } }
    $a, $b, $c, $d = "1`t2026-12-01 01:00:00", "2`t2026-12-01 01:00:01", "3`t2026-12-01 01:00:02", "4`t2026-12-01 01:00:03"
    foreach ($case in @(
        @{ Name = 'nobody came'; Copy = @($a, $b); Now = @($a, $b); Want = '' },
        @{ Name = 'two came'; Copy = @($a, $b); Now = @($a, $b, $c, $d); Want = '2 sign off(s)' },
        @{ Name = 'one was still being saved: its number is lower than the last one of the copy'; Copy = @($a, $c); Now = @($a, $b, $c); Want = '1 sign off(s)' },
        @{ Name = 'one came and two old ones were deleted'; Copy = @($a, $b, $c); Now = @($c, $d); Want = '1 sign off(s)' },
        @{ Name = 'everything was deleted'; Copy = @($a, $b); Now = @(); Want = '' },
        @{ Name = 'the table was emptied, so the next visitor is number 1 again'; Copy = @($a, $b); Now = @("1`t2026-12-01 02:00:00"); Want = '1 sign off(s)' },
        @{ Name = 'the first one ever'; Copy = @(); Now = @($a); Want = '1 sign off(s)' }
    )) {
        $world = @{ feedback = $case.Now }
        $got = Get-NotCopied (Get-Set $case.Copy) $null
        Test-That "sign offs after the copy: $($case.Name)" ($got -ceq $case.Want) "says '$got'"
    }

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
    $said.Clear(); Update-ArchiveFolders $null $new $final
    $updates = @($world.asked -split '\|' | Where-Object { $_ -like 'UPDATE*' })
    $want = @("UPDATE visitor_archives SET folder = CONVERT(0x$(Get-Hex "$final\archives") USING utf8mb4) WHERE id IN (1,2)", "UPDATE visitor_archives SET folder = CONVERT(0x$(Get-Hex "$final\archives\more") USING utf8mb4) WHERE id IN (3)")
    Test-That 'only the files that surely came along get the new folder, and no name from the database stands in the SQL' (($updates -join '|') -ceq ($want -join '|')) ($updates -join ' | ')
    Test-That 'it says how many came along, fit more than one file and did not come along' ((Test-Said '3 archive file(s) came along*') -and (Test-Said '3 archive file(s)*more than one file*') -and (Test-Said '6 archive file(s) did not come along*')) ($said -join ' / ')
    Test-That 'and where the missing ones were: a folder written in two ways counts once' ((Test-Said "*2 in D:\it's; DROP TABLE users*") -and (Test-Said "*3 in $old") -and (Test-Said '*1 in a folder that is not known')) ($said -join ' / ')
    $world = @{ archives = @((Get-Archive 1 'c:/new "KIOSK"/APP/backend/data/ARCHIVES/' 'a.zip' 5)) }; Update-ArchiveFolders $null $new $final
    Test-That 'a row that names the right folder in capitals and with a slash at the end is left alone' ($world.asked -notlike '*UPDATE*') $world.asked
    $world = @{ archives = @(1..2500 | ForEach-Object { [IO.File]::WriteAllText((Join-Path $new "archives\n$_.zip"), 'x'); Get-Archive $_ $old "n$_.zip" 1 }) }; Update-ArchiveFolders $null $new $final
    $ids = @([regex]::Matches($world.asked, 'IN \(([\d,]+)\)') | ForEach-Object { $_.Groups[1].Value -split ',' })
    Test-That 'many files are changed in steps, each of them once' ($ids.Count -eq 2500 -and @($ids | Sort-Object -Unique).Count -eq 2500 -and @($world.asked -split '\|' | Where-Object { $_.Length -gt 20000 }).Count -eq 0) "$($ids.Count) numbers"
    $said.Clear(); $world = @{}; Update-ArchiveFolders $null $new $final
    Test-That 'a database from before the archive page is left as it is' ($said.Count -eq 0 -and $world.asked -notlike '*UPDATE*') "$said $($world.asked)"

    # ---- the whole export. robocopy, tar and the lock are the real ones
    $root = Join-Path $dir 'kiosk'; $app = Join-Path $root 'app'
    foreach ($f in @('app\backend\data\archives\in.zip', 'app\uploads\photos\a.png', 'app\assets\mine.png', 'mysql\bin\mysqldump.exe', 'mysql\bin\mysql.exe')) {
        [void](New-Item -ItemType Directory -Path (Split-Path (Join-Path $root $f) -Parent) -Force); [IO.File]::WriteAllText((Join-Path $root $f), '12345')
    }
    $envText = "DB_HOST=127.0.0.1`nDB_PORT=3307`nDB_USER=u`nDB_PASSWORD=x`nDB_NAME=d`nPORT=3000`n"
    [IO.File]::WriteAllText((Join-Path $app 'backend\.env'), $envText)
    Save-InstallInfo $root ([pscustomobject]@{ build = 7; mode = 'process'; mysqlPort = 3307 })
    $here = Join-Path ([IO.Path]::GetFullPath($app)) 'backend\data\archives' # as the export writes it: on a runner TEMP is a short name (RUNNER~1)
    $env:KIOSK_DATA_PASSPHRASE = 'made up passphrase'
    $env:TEMP = $dir
    function Start-KioskMySql { return $true }
    function Start-Sleep { }
    function Find-MySqlDump { return $script:foundDump }
    function Test-TcpOpen([int]$Port) { return ($Port -eq $script:open) }
    function Confirm-Choice($Question, $Default) { if ($NonInteractive) { return $Default }; $script:asked++; if ($script:answer -eq 'enter') { return $Default }; return ($script:answer -eq 'yes') }
    function Invoke-Native([string]$Exe, [string[]]$Arguments, [switch]$Quiet) {
        if ($Exe -like '*mysqldump.exe') {
            $script:dumped++
            $values = @($world.feedback | ForEach-Object { $n, $t = $_ -split "`t"; "($n,'$t')" }) -join ','
            $columns = $(if ($Arguments -contains '--complete-insert') { ' (`id`, `created_at`)' })
            [IO.File]::WriteAllText((@($Arguments -like '--result-file=*')[0] -replace '^--result-file='), "CREATE TABLE ``feedback`` (`nINSERT INTO ``feedback``$columns VALUES $values;`n")
            if ($script:afterDump) { & $script:afterDump }
            return $script:dumpCode
        }
        $code = & $real['Invoke-Native'] $Exe $Arguments -Quiet
        if ($Exe -like '*robocopy.exe' -and $script:whileCopied) { & $script:whileCopied }
        return $code
    }
    function Protect-KioskFile($InFile, $To, $Pass) { if ($script:diskFull) { [IO.File]::WriteAllText($To, 'half'); throw 'there is not enough space on the disk' }; & $real['Protect-KioskFile'] $InFile $To $Pass; if ($script:whileLocked) { & $script:whileLocked } }
    $out = Join-Path $dir 'out.rpxkdata'
    # one export into a file name that an older export already has. Gives its exit code; $made says what became of the file
    function Invoke-Try([hashtable]$Change, [string]$From) {
        $InstallDir = $root; $Source = $From; $OutFile = $out
        $script:world = @{ feedback = @($a, $b); archives = @((Get-Archive 1 $here 'in.zip' 5)); runs = @("1`t2026-12-01 05:00:00`t0") }
        $script:NonInteractive = $true; $script:open = 0; $script:asked = 0; $script:answer = 'no'; $script:dumped = 0; $script:dumpCode = 0; $script:diskFull = $false
        $script:afterDump = $null; $script:whileCopied = $null; $script:whileLocked = $null; $script:foundDump = Join-Path $root 'mysql\bin\mysqldump.exe'
        foreach ($k in $Change.Keys) { if ($k -ceq 'World') { foreach ($t in $Change.World.Keys) { $script:world[$t] = $Change.World[$t] } } else { Set-Variable -Scope Script -Name $k -Value $Change[$k] } }
        [IO.File]::WriteAllText($out, 'an older export'); $said.Clear()
        $code = try { Invoke-Export 6>$null } catch { [void]$said.Add("$($_.Exception.Message)"); 1 }
        $script:made = $(if ([IO.File]::ReadAllText($out) -ceq 'an older export') { 'old' } else { 'new' })
        $script:left = @(Get-ChildItem -LiteralPath $dir -Force | Where-Object { $_.Name -like 'rpk-*' -or $_.Name -like '*.part' } | ForEach-Object { $_.Name }) -join ', '
        return $code
    }
    $code = Invoke-Try @{}
    Test-That 'an export of a closed kiosk says so, and that nothing is missing' ($code -eq 0 -and $made -eq 'new' -and -not $left -and (Test-Said '*kiosk on this PC is closed*') -and (Test-Said 'every sign off*is in the file') -and (Test-Said 'every archive file*is in the file')) "exit $code, $left, $($said -join ' / ')"
    $up = @($said | Where-Object { $_ -match 'holds the sign offs up to (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)\. Later ones' } | ForEach-Object { $Matches[1] })[0]
    Test-That 'the last lines name the time of the copy' ([bool]$up) ($said -join ' / ')
    $said.Clear(); $import = Open-ImportFile $out
    Test-That 'the import on the new PC shows the same time' ($up -and (Test-Said "*sign offs up to $up. Later ones on the old PC are not in it*")) ($said -join ' / ')
    $manifest = Join-Path $import.Content 'manifest.json'
    Write-JsonFile $manifest (Read-JsonFile $manifest | Select-Object * -ExcludeProperty copied)
    [void](& $real['Invoke-Native'] $Tar @('-cf', (Join-Path $dir 'older.tar'), '-C', $import.Content, '.') -Quiet); [void](Remove-Tree $import.Work)
    & $real['Protect-KioskFile'] (Join-Path $dir 'older.tar') (Join-Path $dir 'older.rpxkdata') $env:KIOSK_DATA_PASSPHRASE
    $said.Clear(); [void](Remove-Tree (Open-ImportFile (Join-Path $dir 'older.rpxkdata')).Work)
    Test-That 'a file of an older package is still opened, and the import says that its time is not known' ((Test-Said 'data file from*') -and (Test-Said '*does not say up to when*')) ($said -join ' / ')

    foreach ($port in @(3000, 3003)) {
        $code = Invoke-Try @{ open = $port; afterDump = { $world.feedback = @($a, $b, $c) }; whileLocked = { $world.feedback += $d } }
        Test-That "an open kiosk (port $port) without anybody to ask: it says so, goes on and counts until the end" ($code -eq 0 -and $made -eq 'new' -and $asked -eq 0 -and (Test-Said 'the kiosk is open*') -and (Test-Said '*press Ctrl+C*') -and (Test-Said '2 sign off(s) came after*') -and -not (Test-Said 'every sign off*')) "exit $code, $($said -join ' / ')"
    }
    foreach ($typed in @('no', 'enter')) {
        $code = Invoke-Try @{ open = 3000; NonInteractive = $false; answer = $typed }
        Test-That "a person who wants to close the kiosk first stops here ($typed): nothing was copied" ($code -eq 3 -and $asked -eq 1 -and $dumped -eq 0 -and $made -eq 'old') "exit $code, asked $asked, copies $dumped, $made"
    }
    $code = Invoke-Try @{ open = 3000; NonInteractive = $false; answer = 'yes' }
    Test-That 'a person can also go on' ($code -eq 0 -and $asked -eq 1 -and $made -eq 'new') "exit $code, asked $asked"

    $working = "2`t2026-12-28 05:00:00`t1"; $ended = "2`t2026-12-28 05:00:00`t0"
    $code = Invoke-Try @{ World = @{ runs = @("1`t2026-12-01 05:00:00`t0", $working) } }
    Test-That 'no export while an archive runs: nothing is copied and an older file stays' ($code -eq 3 -and $dumped -eq 0 -and $made -eq 'old' -and -not $left -and (Test-Said 'an archive of visitor data is running*so nothing was exported. Try again when it has finished')) "exit $code, $made, $left, $($said -join ' / ')"
    foreach ($case in @(@{ Name = 'started and ended after the copy of the database'; afterDump = { $world.runs += $ended } }, @{ Name = 'started while the files were copied and still runs'; whileCopied = { $world.runs = @("1`t2026-12-01 05:00:00`t0", $working) } }, @{ Name = 'was the first one after the list was emptied'; afterDump = { $world.runs = @("1`t2026-12-28 05:00:00`t0") } })) {
        $name = $case.Name; $case.Remove('Name'); $code = Invoke-Try $case
        Test-That "no export when an archive $name" ($code -eq 3 -and $made -eq 'old' -and -not $left -and (Test-Said 'an archive of visitor data ran during the export*so nothing was exported. Try again when it has finished')) "exit $code, $made, $left, $($said -join ' / ')"
    }
    $code = Invoke-Try @{ whileLocked = { $world.runs += $working } }
    Test-That 'an archive that starts when everything is copied changes nothing' ($code -eq 0 -and $made -eq 'new') "exit $code, $($said -join ' / ')"
    $code = Invoke-Try @{ World = @{ archives = $null; runs = $null } }
    Test-That 'an older database without the list of archives is exported' ($code -eq 0 -and $made -eq 'new' -and -not (Test-Said '*not known*')) "exit $code, $($said -join ' / ')"

    $code = Invoke-Try @{ afterDump = { $world.down = $true } }
    Test-That 'MySQL is gone before the files are copied: nobody can say whether an archive ran, so there is no file' ($code -eq 1 -and $made -eq 'old' -and -not $left -and (Test-Said 'nobody can say*')) "exit $code, $made, $left, $($said -join ' / ')"
    $code = Invoke-Try @{ whileLocked = { $world.down = $true } }
    Test-That 'MySQL is gone before the count: not known, and never none' ($code -eq 0 -and $made -eq 'new' -and (Test-Said 'it is not known how many sign offs came after*') -and -not (Test-Said 'every sign off*')) "exit $code, $($said -join ' / ')"
    $code = Invoke-Try @{ dumpCode = 2 }
    Test-That 'a copy that breaks off gives no file' ($code -eq 1 -and $made -eq 'old' -and -not $left) "exit $code, $made, $left"
    $code = Invoke-Try @{ diskFull = $true }
    Test-That 'a full disk leaves no half file, and the older one stays' ($code -eq 1 -and $made -eq 'old' -and -not $left) "exit $code, $made, $left"

    $code = Invoke-Try @{ World = @{ archives = @((Get-Archive 1 $here 'in.zip' 5), (Get-Archive 2 'E:\stick' 'x.zip' 5), (Get-Archive 3 'e:\Stick\' 'y.zip' 5), (Get-Archive 4 $here.ToUpper() 'gone.zip' 5)) } }
    Test-That 'archive files in other folders are counted and named' ($code -eq 0 -and (Test-Said '3 archive file(s)*not in the file*') -and (Test-Said '*2 in E:\stick') -and (Test-Said "*1 in $($here.ToUpper()), but not found there")) "exit $code, $($said -join ' / ')"
    $places = @(Get-ArchivePlaces @([pscustomobject]@{ Folder = "E:\a`n   ok    all is well$([char]27)[2J" }, [pscustomobject]@{ Folder = '' }))
    Test-That 'a folder name cannot write a line of its own on the screen, and an empty one is not known' ($places.Count -eq 2 -and $places -contains '1 in E:\a?   ok    all is well?[2J' -and $places -contains '1 in a folder that is not known') ($places -join ' / ')
    $code = Invoke-Try @{ World = @{ archives = @((Get-Archive 1 $here 'in.zip' 5), (Get-Archive 2 'E:\stick' 'in.zip' 5)) } }
    Test-That 'two archives of the list and one file that fits both: not known, and never that every file is there' ($code -eq 0 -and (Test-Said 'it is not known whether 2 archive file(s)*') -and -not (Test-Said 'every archive file*')) "exit $code, $($said -join ' / ')"
    $code = Invoke-Try @{ whileLocked = { $script:world.archives = @((Get-Archive 9 'E:\stick' 'x.zip' 5)) }; World = @{ archives = @() } }
    Test-That 'a kiosk without archives says so' ($code -eq 0 -and (Test-Said 'every archive file*')) ($said -join ' / ')

    # an old project folder (-Source), and a PC with mysqldump.exe but without mysql.exe: the real question is asked there
    [void](New-Item -ItemType Directory -Path (Join-Path $dir 'bin') -Force)
    $standIn = (Get-Item function:Read-KioskRows).ScriptBlock; Set-Item function:Read-KioskRows $real['Read-KioskRows']
    [IO.File]::WriteAllText((Join-Path $app 'backend\.env'), $envText.Replace('127.0.0.1', '10.9.8.7'))
    $code = Invoke-Try @{ foundDump = (Join-Path $dir 'bin\mysqldump.exe') } $app
    Test-That 'without mysql.exe the export works and says three times what is not known' ($code -eq 0 -and $made -eq 'new' -and @($said | Where-Object { $_ -like 'it is not known*' }).Count -eq 3 -and -not (Test-Said 'every sign off*') -and -not (Test-Said 'every archive file*')) "exit $code, $($said -join ' / ')"
    Test-That 'a database on another PC: the kiosk can be open there too' (Test-Said 'the database is on another PC (10.9.8.7)*') ($said -join ' / ')
    Set-Item function:Read-KioskRows $standIn

    # ---- the lines of a new install that load the data: the files lie in app.new then, and the list gets the name after the install
    $load = $ast.Find({ param($n) $n -is [Management.Automation.Language.IfStatementAst] -and $n.Extent.Text -match '^if \(\$Import\) \{\s+Restore-KioskDatabase' }, $true)
    $done = New-Object Collections.ArrayList
    function Restore-KioskDatabase { [void]$done.Add('database') }
    function Import-DataFiles { [void]$done.Add('files') }
    $Import = [pscustomobject]@{ Content = $dir }; $new = $app; $app = Join-Path $dir 'installed\app'
    $world = @{ archives = @((Get-Archive 1 $old 'in.zip' 5)) }; . ([scriptblock]::Create($load.Extent.Text))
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
