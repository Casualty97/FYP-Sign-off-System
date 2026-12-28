# Owner: Role 3, Jun Kai.
# The passphrase lock of the file that moves the kiosk's data to another PC (export-data.cmd makes it, install.cmd
# -ImportData reads it). Plain .NET Framework, so it works on any Windows 10 or 11 without Node.js:
# PBKDF2-SHA256 makes two keys from the passphrase, AES-256-CBC locks the file and an HMAC-SHA256 over everything
# proves that the passphrase is right and that nothing was changed, before anything is unlocked.
# File layout: "RPXKDATA1" | salt (16) | iv (16) | rounds (4) | locked data | HMAC (32)
# Below that: what is in this file and what is not (sign offs that came or were deleted meanwhile, archive runs, archive files).
# <Jun Kai start>
$KioskDataMagic = [Text.Encoding]::ASCII.GetBytes('RPXKDATA1')
$KioskDataRounds = 310000

function Get-KioskDataKeys([string]$Passphrase, [byte[]]$Salt, [int]$Rounds) {
    $kdf = New-Object Security.Cryptography.Rfc2898DeriveBytes($Passphrase, $Salt, $Rounds, [Security.Cryptography.HashAlgorithmName]::SHA256)
    try { $bytes = $kdf.GetBytes(64) } finally { $kdf.Dispose() }
    return @(, $bytes)
}

function Protect-KioskFile([string]$InFile, [string]$OutFile, [string]$Passphrase) {
    $salt = New-Object byte[] 16
    $iv = New-Object byte[] 16
    $rng = New-Object Security.Cryptography.RNGCryptoServiceProvider
    $rng.GetBytes($salt); $rng.GetBytes($iv); $rng.Dispose()
    $keys = Get-KioskDataKeys $Passphrase $salt $KioskDataRounds
    $encKey = $keys[0..31]
    $macKey = $keys[32..63]
    $header = New-Object IO.MemoryStream
    $header.Write($KioskDataMagic, 0, $KioskDataMagic.Length)
    $header.Write($salt, 0, 16)
    $header.Write($iv, 0, 16)
    $header.Write([BitConverter]::GetBytes([int]$KioskDataRounds), 0, 4)
    $headBytes = $header.ToArray()
    $hmac = New-Object Security.Cryptography.HMACSHA256(, [byte[]]$macKey)
    $aes = [Security.Cryptography.Aes]::Create()
    $aes.KeySize = 256; $aes.Mode = 'CBC'; $aes.Padding = 'PKCS7'
    $aes.Key = [byte[]]$encKey; $aes.IV = $iv
    $out = [IO.File]::Create($OutFile)
    $in = [IO.File]::OpenRead($InFile)
    try {
        $out.Write($headBytes, 0, $headBytes.Length)
        [void]$hmac.TransformBlock($headBytes, 0, $headBytes.Length, $null, 0)
        $enc = $aes.CreateEncryptor()
        $buffer = New-Object byte[] 1048576
        $outBuf = New-Object byte[] (1048576 + 32)
        while (($n = $in.Read($buffer, 0, $buffer.Length)) -gt 0) {
            $whole = $n - ($n % 16)
            if ($whole -gt 0) {
                $m = $enc.TransformBlock($buffer, 0, $whole, $outBuf, 0)
                if ($m -gt 0) { $out.Write($outBuf, 0, $m); [void]$hmac.TransformBlock($outBuf, 0, $m, $null, 0) }
            }
            $rest = $n % 16
            if ($rest -gt 0) {
                # a short read happens only at the end of the file: the padding goes on there
                $last = $enc.TransformFinalBlock($buffer, $n - $rest, $rest)
                $out.Write($last, 0, $last.Length); [void]$hmac.TransformBlock($last, 0, $last.Length, $null, 0)
                $enc = $null
                break
            }
        }
        if ($enc) {
            $last = $enc.TransformFinalBlock($buffer, 0, 0)
            $out.Write($last, 0, $last.Length); [void]$hmac.TransformBlock($last, 0, $last.Length, $null, 0)
        }
        [void]$hmac.TransformFinalBlock((New-Object byte[] 0), 0, 0)
        $out.Write($hmac.Hash, 0, 32)
    } finally { $in.Dispose(); $out.Dispose(); $aes.Dispose(); $hmac.Dispose() }
}

function Unprotect-KioskFile([string]$InFile, [string]$OutFile, [string]$Passphrase) {
    $in = [IO.File]::OpenRead($InFile)
    try {
        if ($in.Length -lt 9 + 16 + 16 + 4 + 16 + 32) { throw 'this is not a kiosk data file (too short)' }
        $head = New-Object byte[] 45
        [void]$in.Read($head, 0, 45)
        if ([Text.Encoding]::ASCII.GetString($head, 0, 9) -ne 'RPXKDATA1') { throw 'this is not a kiosk data file (made by export-data.cmd)' }
        $salt = $head[9..24]
        $iv = $head[25..40]
        $rounds = [BitConverter]::ToInt32($head, 41)
        $keys = Get-KioskDataKeys $Passphrase ([byte[]]$salt) $rounds
        $hmac = New-Object Security.Cryptography.HMACSHA256(, [byte[]]$keys[32..63])
        $bodyLength = $in.Length - 45 - 32
        # pass 1: the HMAC over header and locked data must match before anything is unlocked
        [void]$hmac.TransformBlock($head, 0, 45, $null, 0)
        $buffer = New-Object byte[] 1048576
        $left = $bodyLength
        while ($left -gt 0) {
            $n = $in.Read($buffer, 0, [int][Math]::Min($buffer.Length, $left))
            if ($n -le 0) { throw 'the kiosk data file is cut short' }
            [void]$hmac.TransformBlock($buffer, 0, $n, $null, 0)
            $left -= $n
        }
        [void]$hmac.TransformFinalBlock((New-Object byte[] 0), 0, 0)
        $stored = New-Object byte[] 32
        [void]$in.Read($stored, 0, 32)
        $diff = 0
        for ($i = 0; $i -lt 32; $i++) { $diff = $diff -bor ($stored[$i] -bxor $hmac.Hash[$i]) }
        $hmac.Dispose()
        if ($diff -ne 0) { throw 'wrong passphrase, or the file was changed or damaged' }
        # pass 2: unlock
        [void]$in.Seek(45, 'Begin')
        $aes = [Security.Cryptography.Aes]::Create()
        $aes.KeySize = 256; $aes.Mode = 'CBC'; $aes.Padding = 'PKCS7'
        $aes.Key = [byte[]]$keys[0..31]; $aes.IV = [byte[]]$iv
        $out = [IO.File]::Create($OutFile)
        try {
            $dec = $aes.CreateDecryptor()
            $outBuf = New-Object byte[] (1048576 + 32)
            $left = $bodyLength
            while ($left -gt 0) {
                $n = $in.Read($buffer, 0, [int][Math]::Min($buffer.Length, $left))
                $left -= $n
                if ($left -gt 0) {
                    $m = $dec.TransformBlock($buffer, 0, $n, $outBuf, 0)
                    $out.Write($outBuf, 0, $m)
                } else {
                    $last = $dec.TransformFinalBlock($buffer, 0, $n)
                    $out.Write($last, 0, $last.Length)
                }
            }
        } finally { $out.Dispose(); $aes.Dispose() }
    } finally { $in.Dispose() }
}

# An export that was cut off leaves a file with such a name, and so does one that could not get its name. That one is whole and
# can be the only one, so nothing deletes it. After an hour no export works on it any more
function Show-HalfFiles([string]$Dir) {
    foreach ($f in @(Get-ChildItem -LiteralPath $Dir -File -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '\.[0-9a-f]{32}\.part$' -and $_.LastWriteTime -lt [datetime]::Now.AddHours(-1) })) {
        Write-Note "$($f.Name) is left from an earlier export. It holds visitor data, locked with the passphrase of that export. Delete it by hand when nobody needs it"
    }
}

# ---- what is in the file, and what is not ----
# One question to the database of a kiosk, answered in lines. It throws when there is no whole answer, so "nobody can say"
# never looks like "nothing". It ends after a time, also when another program locks the table. $Db: Client (mysql.exe), User, Password, Port, HostName, Database
function Read-KioskRows($Db, [string]$Sql) {
    $ErrorActionPreference = 'Continue' # a warning of mysql.exe must not end this function
    if (-not $Db.Client -or -not (Test-Path -LiteralPath $Db.Client)) { throw 'there is no mysql.exe next to mysqldump.exe' }
    $cnf = New-ClientCnf $Db.User $Db.Password $Db.Port $Db.HostName
    try { $out = @(& $Db.Client "--defaults-extra-file=$cnf" '--connect-timeout=10' '-N' '-B' '-e' "SET SESSION lock_wait_timeout = 10; $Sql" $Db.Database 2>&1); $code = $LASTEXITCODE }
    finally { Remove-Item -LiteralPath $cnf -Force -ErrorAction SilentlyContinue }
    $said, $lines = @($out).Where({ $_ -is [Management.Automation.ErrorRecord] }, 'Split')
    foreach ($s in $said) { Write-Log 'OUT' "$s" }
    if ($code -ne 0) { throw "the database gave no answer (mysql.exe ended with exit code $code)" }
    return @($lines | ForEach-Object { "$_" })
}

# The rows that a copy made with mysqldump --complete-insert really holds: for each table a set of "number<tab>time", and for
# the list of archives "number<tab>time<tab>status<tab>file".
# Only the copy can say this. A number is given out before the sign off is saved, so a lower number can arrive after a
# higher one, and an emptied table starts again with number 1. A table that is not in the copy is not in the answer
function Get-CopiedRows([string]$SqlFile, [string[]]$Tables) {
    $value = "(?>(?:_binary )?'(?>[^'\\]+|\\.)*'|[^',()]+)"
    $rows = @{}
    # Latin1: one byte is one letter, so no letter of a visitor can swallow the quote after it
    $reader = New-Object IO.StreamReader($SqlFile, [Text.Encoding]::GetEncoding(28591))
    try {
        while ($null -ne ($line = $reader.ReadLine())) {
            if ($line -cnotmatch '^(CREATE TABLE|INSERT INTO) `(\w+)` ' -or $Tables -notcontains $Matches[2]) { continue }
            $table = $Matches[2]
            if ($Matches[1] -ceq 'CREATE TABLE') { $rows[$table] = New-Object 'Collections.Generic.HashSet[string]'; continue }
            $at = $line.IndexOf(') VALUES ', [StringComparison]::Ordinal)
            $columns = @($line.Substring(0, [Math]::Max($at, 0)) -replace '^[^(]*\(' -split ',' | ForEach-Object { $_.Trim(' ', '`') })
            $list = $table -eq 'visitor_archives'
            $parts = foreach ($c in $columns) { if ($c -eq 'id') { '(?<id>\d+)' } elseif ($c -eq $(if ($list) { 'started_at' } else { 'created_at' })) { "(?<at>NULL|'[^']*')" } elseif ($list -and $c -eq 'status') { "'(?<status>\w+)'" } elseif ($list -and $c -eq 'file_state') { "'(?<file>\w+)'" } else { $value } }
            $row = [regex]::new('\G[ ,]\(' + ($parts -join ',') + '\)', 'Singleline')
            $at += 8
            for ($m = $row.Match($line, $at); $m.Success; $m = $m.NextMatch()) {
                [void]$rows[$table].Add($m.Groups['id'].Value + "`t" + $m.Groups['at'].Value.Trim("'") + $(if ($list) { "`t" + $m.Groups['status'].Value + "`t" + $m.Groups['file'].Value }))
                $at = $m.Index + $m.Length
            }
            if ($line.Substring($at) -ne ';') { throw "the rows of the table $table in the copy could not be read" }
        }
    } finally { $reader.Dispose() }
    if (-not $rows.ContainsKey('feedback')) { throw 'the copy has no table with sign offs' }
    return $rows
}

# What is different by now, in words. Later: visitors saved it, and it is not in the copy. Gone: it is in the copy, and somebody
# has deleted it. '' when it is nothing. A like does not count as gone, because a visitor can take it back. Why: a table gave no
# answer. Then Later is not known, but what is known to be gone still counts
function Get-NotCopied($Copied, $Db) {
    $later = @(); $gone = @(); $why = ''
    foreach ($t in @($VisitorTables.Keys | Where-Object { $Copied.ContainsKey($_) })) {
        $now = New-Object 'Collections.Generic.HashSet[string]'
        try { foreach ($row in @(Read-KioskRows $Db "SET time_zone = '+00:00'; SELECT id, created_at FROM $t")) { [void]$now.Add($row) } } catch { $why = "$($_.Exception.Message)"; continue }
        $new = @($now | Where-Object { -not $Copied[$t].Contains($_) }).Count
        $old = @($Copied[$t] | Where-Object { -not $now.Contains($_) }).Count
        if ($new) { $later += "$new $($VisitorTables[$t])" }
        if ($old -and $t -ne 'pledge_likes') { $gone += "$old $($VisitorTables[$t])" }
    }
    if ($Copied.ContainsKey('visitor_archives')) { try { # an archive file that was deleted would open again on the new PC too
        $had = @($Copied['visitor_archives'] -replace '\t\w+(\t\w+)$', '$1') # without the status
        $now = @(Read-ArchiveList $Db 'id, started_at, file_state FROM visitor_archives')
        $new = @($now | Where-Object { ($had -replace '\t\w+$') -notcontains ($_ -replace '\t\w+$') }).Count
        $old = @($had | Where-Object { $_ -like "*`tpresent" -and $now -notcontains $_ }).Count
        if ($new) { $later += "$new archive(s)" }
        if ($old) { $gone += "$old archive file(s)" }
    } catch { $why = "$($_.Exception.Message)" } }
    return [pscustomobject]@{ Later = $later -join ', '; Gone = $gone -join ', '; Why = $why }
}

# The list of the Visitor Data Archive. An older database does not have it
function Read-ArchiveList($Db, [string]$Select) {
    if (@(Read-KioskRows $Db "SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'visitor_archives'")[0] -ne '1') { return }
    Read-KioskRows $Db "SELECT $Select"
}
# While a server works on an archive run it holds this name in MySQL, and ? is the number of the run (runLock.js)
$ArchiveRunName = "CONCAT(LEFT(DATABASE(), 40), ' archive ', ?)"
# One line for each archive run: number, start, status, then "ended", "works" or "cut off" (nobody holds its name), and its file
# as hex digits. $Named: this kiosk uses such names. Without them nobody can say "cut off", so it is "works". A run writes its
# line before it writes a file or deletes anything, so a line that is not in the copy shows every run
function Get-ArchiveRuns($Db, [bool]$Named) {
    $free = $(if ($Named) { "IS_FREE_LOCK($($ArchiveRunName.Replace('?', 'id')))" } else { 'NULL' })
    for ($look = 1; $true; $look++) {
        $runs = @(Read-ArchiveList $Db "id, started_at, status, IF(status NOT IN ('running', 'deleting', 'cleaning'), 'ended', IF($free = 1, 'cut off', 'works')), HEX(CONVERT(IF(file_state = 'present', CONCAT_WS(' in ', file_name, folder), '') USING utf8mb4)) FROM visitor_archives")
        if ($look -eq 2 -or -not @($runs -like "*`tcut off`t*").Count) { return $runs }
        Start-Sleep -Seconds 5 # when MySQL was away, the name is free for a moment
    }
}

# The archive files that should be there: Id, Folder, Name and Size (-1 when it is not known). The names travel as hex
# digits, so no code page and no quote can change them
function ConvertTo-Hex([string]$Text) { return [BitConverter]::ToString([Text.Encoding]::UTF8.GetBytes($Text)).Replace('-', '') }
function ConvertFrom-Hex([string]$Hex) {
    $bytes = New-Object byte[] ($Hex.Length / 2)
    for ($i = 0; $i -lt $bytes.Length; $i++) { $bytes[$i] = [Convert]::ToByte($Hex.Substring($i * 2, 2), 16) }
    return [Text.Encoding]::UTF8.GetString($bytes)
}
function Get-ArchiveFiles($Db) {
    foreach ($line in @(Read-ArchiveList $Db "id, HEX(CONVERT(COALESCE(folder, '') USING utf8mb4)), HEX(CONVERT(COALESCE(file_name, '') USING utf8mb4)), COALESCE(file_size, -1) FROM visitor_archives WHERE file_state = 'present' ORDER BY id")) {
        $id, $folder, $name, $size = $line -split "`t"
        [pscustomobject]@{ Id = [int]$id; Folder = ConvertFrom-Hex $folder; Name = ConvertFrom-Hex $name; Size = [long]$size; State = 'missing'; In = '' }
    }
}
# Looks for these files in $Data (a folder backend\data): the same name, and the same size when it is known. $Own is the name
# that $Data has in the list, so a file that lies exactly where the list says is found first.
# State: here (In is the folder below $Data), missing, or unsure when a file could belong to two of them or a name is there
# twice. A name from the database is only compared with the names that lie there, so it never leads to another folder
function Find-ArchiveFiles($Files, [string]$Data, [string]$Own) {
    $there = New-Object 'Collections.Generic.Dictionary[string,object]' ([StringComparer]::OrdinalIgnoreCase)
    if (Test-Path -LiteralPath $Data) {
        $base = (Get-Item -LiteralPath $Data -Force).FullName
        foreach ($f in @(Get-ChildItem -LiteralPath $base -Recurse -File -Force)) {
            if (-not $there.ContainsKey($f.Name)) { $there[$f.Name] = New-Object Collections.ArrayList }
            [void]$there[$f.Name].Add([pscustomobject]@{ Size = $f.Length; In = $f.DirectoryName.Substring($base.Length).Replace('/', '\'); Wanted = 0; Taken = $false })
        }
    }
    $hits = @{}
    foreach ($a in $Files) {
        $hits[$a.Id] = @(if ($there.ContainsKey($a.Name)) { $there[$a.Name] | Where-Object { $a.Size -lt 0 -or $_.Size -eq $a.Size } })
        $exact = @($hits[$a.Id] | Where-Object { $Own -and (Get-PathKey ($Own + $_.In)) -eq (Get-PathKey $a.Folder) })
        if ($exact.Count) { $a.State = 'here'; $a.In = $exact[0].In; $exact[0].Taken = $true }
    }
    foreach ($a in @($Files | Where-Object { $_.State -ne 'here' })) {
        $hits[$a.Id] = @($hits[$a.Id] | Where-Object { -not $_.Taken })
        foreach ($h in $hits[$a.Id]) { $h.Wanted++ }
    }
    foreach ($a in $Files) {
        if ($a.State -eq 'here') { $a; continue }
        $h = $hits[$a.Id]
        if ($h.Count) { $a.State = 'unsure' }
        if ($h.Count -eq 1 -and $h[0].Wanted -eq 1) { $a.State = 'here'; $a.In = $h[0].In }
        $a
    }
}
# Windows takes no notice of capitals, of the kind of slash and of one at the end
function Get-PathKey([string]$Path) { return $Path.Trim().Replace('/', '\').TrimEnd('\').ToUpperInvariant() }
# "2 in D:\Visitor archives" for each folder. $OwnData: the folder backend\data of this kiosk, everything in it was looked at
function Get-ArchivePlaces($Files, [string]$OwnData) {
    foreach ($g in @($Files | Group-Object { Get-PathKey $_.Folder })) {
        $folder = $g.Group[0].Folder -replace '[\x00-\x1f]', '?'
        if (-not $folder) { "$($g.Count) in a folder that is not known" }
        elseif ($OwnData -and ($g.Name + '\').StartsWith((Get-PathKey $OwnData) + '\', [StringComparison]::Ordinal)) { "$($g.Count) in $folder, but no file with this name and size is there" }
        else { "$($g.Count) in $folder" }
    }
}

# The list names the full folder of every archive file. After a move that is a folder of the old PC: the page would say
# "File missing" and no archive file would ever expire. So on the new PC every file that came along gets the folder where it
# is now. $Data: where the files are at this moment, $Final: the name of that folder after the install, $Own: on the old PC
function Update-ArchiveFolders($Db, [string]$Data, [string]$Final, [string]$Own) {
    $files = @(Find-ArchiveFiles @(Get-ArchiveFiles $Db) $Data $Own)
    $here = @($files | Where-Object { $_.State -eq 'here' })
    foreach ($g in @($here | Where-Object { (Get-PathKey $_.Folder) -ne (Get-PathKey ($Final + $_.In)) } | Group-Object In)) {
        $ids = @($g.Group | ForEach-Object { $_.Id })
        for ($i = 0; $i -lt $ids.Count; $i += 1000) { # a command line has room for about 4000 of them
            [void](Read-KioskRows $Db "UPDATE visitor_archives SET folder = CONVERT(0x$(ConvertTo-Hex ($Final + $g.Name)) USING utf8mb4) WHERE id IN ($($ids[$i..($i + 999)] -join ','))")
        }
    }
    if ($here.Count) { Write-Ok "$($here.Count) archive file(s) came along, and the page Visitor Data Archive finds them" }
    $unsure = @($files | Where-Object { $_.State -eq 'unsure' }).Count
    if ($unsure) { Write-Note "$unsure archive file(s) of the list fit more than one file here, so their folder was not changed. The page can show them as missing" }
    $missing = @($files | Where-Object { $_.State -eq 'missing' })
    if ($missing.Count) {
        Write-Note "$($missing.Count) archive file(s) did not come along, or not whole. The page finds them when they lie in the same folder on this PC:"
        foreach ($p in @(Get-ArchivePlaces $missing)) { Write-Info "  $p" }
    }
}
# <Jun Kai end>
