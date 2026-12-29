# Validation procedures

**Owner:** Role 3, Jun Kai

This page holds five checks that cannot be proven on a development PC. Each one needs something a development PC
does not have: the owner's own sign ins, the team's test VM, the real devices at the centre, or a spare PC.

Read these four points before you use the page:

- Checks 2 to 5 have not been run the way this page describes them. The table below says "not run yet" for them.
  Change a status only after the check was done and its record was written.
- Whether check 1 was done is not written on this page, because this repository is public. The owner keeps that
  record outside the repository.
- The commands were written from the code. No command on this page was run on a kiosk or on the test VM before it
  was written down, so try every command on the team's test VM before you rely on it. Only these blocks were tried,
  on scratch copies with made up values, in Windows PowerShell 5.1 and in PowerShell 7: step D of check 1, the copy
  and compare lines of steps B and E of check 1, part C of check 2 with its undo, and the cleanup of check 2. In
  those runs every MySQL command went to a small stand in program that only writes down what it was asked. No real
  MySQL answered them, so what MySQL itself does with those commands is still to confirm on the VM. Where a
  behaviour could not be read from the code, the text says "to confirm on the VM".
- Every fact about the kiosk names the file it was read from, so you can open that file and check it.

## The five checks

| # | Check | Who must do it | What it needs | Status |
|---|---|---|---|---|
| 1 | [Credential rotation](#1-credential-rotation) | The owner, with the owner's own sign ins. Nobody else. | The mail provider account, the MySQL root login, a closed centre, a backup made the same day | kept by the owner, outside this repository |
| 2 | [Backup restore drill](#2-backup-restore-drill) | The owner, or a teammate the owner signs in, on the team's test VM | An installed kiosk on the test VM that has been updated once, PowerShell 7 as administrator | not run yet |
| 3 | [Installer checks](#3-installer-checks-on-the-test-vm) | The same person, on the team's test VM | Two builds of the offline package, a way to cut the VM's power from outside | not run yet |
| 4 | [Device recovery drills](#4-device-recovery-drills) | A teammate at the centre with a System Admin account. The database drill is done on the test VM only. | The wall PC, one kiosk tablet, a clock that shows seconds | not run yet |
| 5 | [Load benchmark](#5-load-benchmark) | A teammate, on a spare PC that does not run the real kiosk | A development copy of this repository, MySQL on port 3306 with a test database | not run yet |

Two more lists are at the end: [Needs a teammate](#needs-a-teammate) and
[Findings and open points](#findings-and-open-points).

## Rules for every check

1. Never show a secret. No password, key or token goes on a shared screen, into a screenshot, a chat or the record.
   The commands on this page print counts, names and fingerprints only. If a command prints a value, stop and tell
   the owner, because that value now needs to be changed again.
2. Never open `backend\.env`, the `env.txt` file of a backup or anything in `backend\data` to "have a look". Where a
   step changes one line of the settings file, the step says exactly how. Only two steps open the settings file in
   an editor: step B and step E of check 1, where the owner types a new value in. The owner does both alone at the
   screen. Every other step reads or changes one line with a command that shows no value.
3. Know which PC you are on. Only check 1 and the centre drills of check 4 touch the real kiosk. Checks 2 and 3 and
   the database drill of check 4 are for the team's test VM. Check 5 is for a spare PC.
4. All commands are for PowerShell 7 on Windows. Every command block says where to run it.
5. `C:\RPXperienceKiosk` is the installer's default folder (`scripts/install/package/KioskCommon.ps1`). If the kiosk
   was installed in another folder, use that folder instead.
6. When a result is not what the step says, stop. Write down what you saw and tell the owner. Do not try a fix of
   your own and do not change a setting to make the expected result appear.
7. A missing record never counts as a pass. If a baseline or a time was not written down, the result is
   "not proven".

What to record for every check: the date, the start and end time, who did it, which PC by its role (test VM, wall
PC, kiosk tablet, spare PC), the build that `kiosk-status.cmd` prints, what each step showed in the words on the
screen, and the result (pass, fail or not proven). Never record a password, a key, an email address of a visitor or
a name of a visitor.

## How to stop, start and look at the kiosk

Several checks say "stop the kiosk" or "start the kiosk". The kiosk is two server programs that start together
(`startAll.js`): the admin server on port 3000 and the kiosk server on port 3003.

On a PC where the kiosk was installed with `install.cmd`:

- The kiosk runs in a window with the title "RP Xperience Centre Kiosk server"
  (`scripts/install/package/app/start-kiosk.cmd`).
- Stop: click into that window and press Ctrl+C. The same file says that Ctrl+C stops the servers. The kiosk's own
  MySQL is a separate program and is not stopped by Ctrl+C.
- Start: run `C:\RPXperienceKiosk\app\start-kiosk.cmd`. It starts the kiosk's own MySQL first when that is not
  running yet, then both servers.
- Look: run `C:\RPXperienceKiosk\app\kiosk-status.cmd`. It changes nothing
  (`scripts/install/package/Show-KioskStatus.ps1`). It prints the build, how MySQL runs and on which port, and
  either "the kiosk servers run" with the address of the admin page, or "the kiosk servers are not running".
- The kiosk's own MySQL runs in one of two ways, and the status says which. Normally it is the Windows service
  `RPXKioskMySQL`, and the status prints "MySQL service RPXKioskMySQL is running". When the install was done with
  no administrator rights, it is a hidden program of the Windows user, and the status prints "MySQL answers on
  port N (a program of this user)" (`scripts/install/package/KioskCommon.ps1`, `Start-KioskMySql`). Write down
  which one the PC has. Drill D of check 4 needs the service.
- `kiosk-status.cmd` and `uninstall.cmd` wait for a key press at the end when they are started with no option.
  Press a key to get the prompt back. The exit code is kept.

On a development copy of the repository: stop with Ctrl+C in the terminal that runs `node startAll.js`, and start
with `node startAll.js` in the repository folder.

## 1. Credential rotation

### Why this is needed

The settings file `backend/.env` was tracked in this public repository in the past. It was removed from the tree
later, but every clone and the history still hold it. Every login and key that the old file held counts as known to
anyone, until that login or key is changed where it is issued.

- The history is not rewritten. The repository is public and was already cloned, so a rewrite would not take the
  values back, and it would break every teammate's clone. Changing each value is the real fix.
- This page does not say whether a value has been changed. The repository is public, so the owner keeps that record
  outside it. Treat every value as known to anyone until the owner's record says it was changed.
- Every step in this check needs the owner's explicit approval and is done by the owner, with the owner's own sign
  ins. A teammate may read the steps out loud, but does not type them.

Two more places hold logins that anyone can read. They are not part of the old settings file, but the owner should
decide about them in the same session:

- `backend/config/defaults/emailConfig.json` is still tracked. `docs/features/email.md` says that it holds the mail
  login of the previous team and that the login must be changed. Step A covers it if the kiosk uses that account.
- `docs/START_HERE.md` shows the database login and the first admin login that a development laptop is set up
  with. A PC that holds real visitor data must not use either of them.

### What is rotated, in this order

| Step | Secret | Changed at its source | Where the kiosk reads it |
|---|---|---|---|
| A | Mail account app password | The mail provider's account page | `backend/data/emailConfig.json`, written by the admin page "Mail Account" (`backend/features/email/configStore.js`) |
| B | Database login of the kiosk | MySQL itself, as the MySQL root user | `DB_USER` and `DB_PASSWORD` in `backend/.env` (`backend/core/db.js`) |
| C | Encryption key for stored contact details | The tool `database/rotate-encryption-key.js`, which makes a new random key | `ENCRYPTION_KEY` in `backend/.env` |
| D | Session secret | A new random value, made on the kiosk PC | `SESSION_SECRET` in `backend/.env`, or the file `backend/data/session-secret` when the settings file has none (`backend/core/sessionSecret.js`) |
| E | Every other key the old file held | The service that issued the key | The setting of the same name in `backend/.env` |

Why this order:

- A does not depend on the others, so it goes first while everything else still works.
- B goes before C, because the key tool reads the database login from `backend/.env`. The new login must work
  before the key is touched.
- C is only done with the tool. Never type a new `ENCRYPTION_KEY` into the settings file by hand: every stored
  visitor email was encrypted with the old key and could not be opened any more.
- D goes last. Changing the session secret signs every admin out, and steps A to C need a signed in admin for their
  checks. Done last, everybody signs in again once.

### Before you start

1. Pick a time when the centre is closed. The kiosk is stopped for part of steps B, C and D.
2. Tell the other admins that they will be signed out.
3. Use the PC that runs the kiosk. Open PowerShell 7 in the kiosk's app folder: `C:\RPXperienceKiosk\app` for an
   installed kiosk, or the repository folder for a development copy. All commands of this check run there unless the
   step says something else.
4. List which settings the old file held, by name only. Run this in any clone of the repository. It prints commit
   ids and dates, no values:

   ```powershell
   git log --all --format="%h %ad" --date=short --name-status -- backend/.env
   ```

   For each commit that shows `A` or `M`, print the names of its settings and whether each one had a value. Put the
   commit id in place of `COMMIT`. The filter prints `set` or `empty`, never the value. Do not run `git show` on
   this file without the filter.

   ```powershell
   git show "COMMIT:backend/.env" | Where-Object { $_ -match '^[A-Za-z_][A-Za-z0-9_]*=' } | ForEach-Object { $name, $value = $_ -split '=', 2; if ($value.Trim()) { "$name  set" } else { "$name  empty" } }
   ```

5. Write the names marked `set` into the record. Each one is a row to rotate. The names the code knows are listed in
   `backend/.env.example`. Names that belong to step E are the keys of online services, for example
   `GROQ_API_KEY`, `OPENAI_API_KEY` and `AI_SENTIMENT_API_KEY`.

How steps A to E are written: who and where is the owner on the PC that runs the kiosk, unless the step names
another place. What you should see is written inside the numbered steps, in sentences such as "This prints",
"The status must read" or "It must ask". Each of the steps A to E ends with pass, fail, undo and when to stop.

### Step A: the mail account app password

Who and where: the owner, first on the mail provider's website, then on the admin page of the kiosk.

1. On the mail provider's account page, open the security settings and the list of app passwords. Delete the old
   app password of the kiosk. Deleting it is what makes the exposed one useless.
2. Create a new app password there.
3. On the admin page open "Mail Account" (System Admins only). Type the new app password and press "Save". The
   password goes in through this page only. Never put it into `backend/config/defaults/emailConfig.json`, because
   that file is tracked.
4. Press "Check again". The status must not read "Cannot log in to the mail server" any more.
5. Press "Send test" and check that the test email arrives.
6. Stop the kiosk and start it again, to see that it also starts with the new login. The change itself needs no
   restart: both servers use the new login from the next email on (`docs/features/email.md`).
7. Open "Mail Account" again and check that the status still reads "Ready to send".

Check without showing the value: the status text, the test email, and the time of the save. This prints a time and
no content:

```powershell
(Get-Item backend\data\emailConfig.json).LastWriteTime
```

- Pass: the status reads "Ready to send" after the restart, the test email arrived, and the old app password is gone
  from the provider's list.
- Fail: the status reads "Cannot log in to the mail server".
- Undo: there is no way back to the old app password and none is wanted. If the new one does not work, create
  another one and save it again.
- Stop when the status still reads "Cannot log in to the mail server" after a second new app password.

### Step B: the database login of the kiosk

First decide whether this step is needed on this PC:

- A kiosk installed with `install.cmd` got its own random database password and its own random MySQL root password
  on that PC (`Initialize-MySqlData` in `scripts/install/package/KioskCommon.ps1`). Those two were never in the
  repository. Rotate them only if the owner decides to.
- A kiosk that runs from a copy of the repository with a MySQL of the PC uses the login in its own `backend/.env`.
  If that login is the one from the old tracked file, or the one shown in `docs/START_HERE.md`, it is public and
  must be changed. The start of the kiosk also warns when no password is set at all: "DB_PASSWORD is not set in
  backend/.env, so the database password is the built in one from backend/core/db.js, which anyone with the code can
  read." (`backend/core/keyCheck.js`).

Steps, for a kiosk that runs from a copy of the repository:

1. Stop the kiosk. Check that nothing listens on its ports. This must print nothing:

   ```powershell
   Get-NetTCPConnection -LocalPort 3000, 3003 -State Listen -ErrorAction SilentlyContinue
   ```

2. Make a new password in the owner's password manager: at least 24 characters, letters and digits only. Letters
   and digits need no quoting in SQL or in the settings file.
3. Open the MySQL client as the root user. The client asks for the root password, so it is not part of the command:

   ```powershell
   mysql -u root -p
   ```

4. Inside the client, list the accounts of the kiosk's database user. Put the name that `DB_USER` has in place of
   `KIOSK_USER`:

   ```sql
   SELECT user, host FROM mysql.user WHERE user = 'KIOSK_USER';
   ```

5. For each row, set the new password. Type it inside the client, not as a command argument, so that it does not
   land in the PowerShell history:

   ```sql
   ALTER USER 'KIOSK_USER'@'HOST_OF_THE_ROW' IDENTIFIED BY 'THE_NEW_PASSWORD';
   ```

6. Type `exit` to leave the client.
7. Keep a copy of the settings file first, so that a slip in Notepad can be found and put right. The copy is never
   opened. This prints `copied`:

   ```powershell
   if (Test-Path -LiteralPath backend\.env.before-edit) { 'STOP: a copy is already there' } else { Copy-Item -LiteralPath backend\.env -Destination backend\.env.before-edit; 'copied' }
   ```

   If it prints `STOP`, an earlier try left its copy behind, and that copy may hold older values. Remove it with the
   two lines at the end of step 8 and run this line again.

   Then open `backend\.env` in Notepad, replace the value after `DB_PASSWORD=` with the new password, save and
   close. Nobody else may see the screen while the file is open. Check that no other line was changed. This prints
   `True` and then `0`, and it shows no value:

   ```powershell
   $a = @(Get-Content backend\.env); $b = @(Get-Content backend\.env.before-edit)
   $a.Count -eq $b.Count
   @(Compare-Object $a $b -CaseSensitive | Where-Object { $_.InputObject -cnotmatch '^DB_PASSWORD=' }).Count
   Remove-Variable a, b
   ```

   If it prints anything else, another line was changed by mistake. Put the copy back with
   `Move-Item -LiteralPath backend\.env.before-edit -Destination backend\.env -Force`, make the copy again and type
   the new password again. The copy holds the old password, so putting it back is not an undo of this step.
8. Check the login without showing it. Both commands print no value:

   ```powershell
   (Select-String -Path backend\.env -Pattern '^DB_PASSWORD=.{24,}$').Count
   npm run doctor
   ```

   The first prints `1`. The second (`scripts/install/setup.js`, the part named `check`) prints a line of the form
   `database <name>: N tables, N admin account(s)`. That line only appears when the new login works. When both are
   right, remove the copy of step 7, because it holds the old password. The second line must print `False`:

   ```powershell
   Remove-Item -LiteralPath backend\.env.before-edit
   Test-Path -LiteralPath backend\.env.before-edit
   ```
9. Start the kiosk. The start must not print the "DB_PASSWORD is not set" warning. Sign in on the admin page.
10. Prove that the old login is dead. Run `mysql -u KIOSK_USER -p` and type the old password. MySQL must answer
    "Access denied".

- Pass: steps 8 to 10 all show what they say.
- Fail: the kiosk cannot reach its database, or the old password still works.
- Undo: the root user sets the password once more (step 5) and the same value goes into `backend\.env` (step 7).
  The old value is not needed for that, and it must not be used again.
- Stop when the root login itself does not work. Do not reset MySQL.

On an installed kiosk the same statements work, but there is no `mysql` command on the path and no `npm`. Use the
client file from check 2 (step 3 of part B there) to sign in as root, and replace `npm run doctor` with
`.\runtime\node\node.exe scripts\install\setup.js check`. To confirm on the VM before it is done on a centre PC.

### Step C: the encryption key

From the code (`database/rotate-encryption-key.js`, npm script `db:rotate-key`):

- The tool moves every encrypted value to a new random key and then writes that key into `backend/.env`. The values
  are `users.email_encrypted` and `lost_found_reports.contact_info_encrypted`.
- Without options it is a dry run: it counts and writes nothing.
- `--apply --database <name>` does the work. The name must be the database the tool connects to.
- For the real database `dp_kiosk_db` it also needs `--real --backup <file or folder>`. The backup must exist, must
  not be empty and must not be more than 24 hours old. The tool accepts a file made by `export-data.cmd`, a mysqldump
  file, or an update backup folder from `data\backups`. The tool makes no backup itself, and it only checks that the
  backup is there and recent, not what is inside it.
- It refuses to run while anything answers on port 3000 or 3003, or on the `PORT` and `KIOSK_PORT` of the settings
  file. The option `--server-ports` exists to name other ports. Do not use it to get around a running kiosk.
- It refuses when `ENCRYPTION_KEY` is set in the shell ("ENCRYPTION_KEY is set in this shell. Open a new window
  without it and run again.") and when `DB_HOST`, `DB_PORT`, `DB_USER`, `DB_PASSWORD` or `DB_NAME` is set in the
  shell. It only trusts the settings file.
- Safe order inside the tool: first the new key is saved in `backend/data/key-rotation/pending.key` and the old key
  in `old-key-<fingerprint>.txt` in the same folder. Then one database transaction moves every value, and each new
  value is opened again and compared before it is written. Only after that does `backend/.env` get the new key, and
  `pending.key` is removed.
- If the tool stops anywhere, the same command is run again. It takes the key from `pending.key` and skips the
  values that were already moved. While `pending.key` exists, the kiosk shows "A key rotation did not finish. Stop
  the kiosk and run `npm run db:rotate-key` again to finish it." (`backend/core/keyRotation.js`).
- The tool never prints a key. It prints fingerprints of 16 characters.
- Visitor archives that were written before the rotation keep the old key. The old key file must be kept with them.

Before you start: step B is done and the kiosk was started once with the new login. The kiosk is stopped now. MySQL
is running. No update is running and none is due in the next hour (see "Automatic updates on centre PCs" in
[the installer document](features/command-line-install.md#automatic-updates-on-centre-pcs)).

The commands below are for a development copy. On an installed kiosk, replace `npm run db:rotate-key --` with
`.\runtime\node\node.exe database\rotate-encryption-key.js` (the package holds the `database` folder and its own
`node.exe`, but no npm: `scripts/install/build-package.js`). To confirm on the VM.

1. Open a new PowerShell 7 window in the app folder. Check that the shell has none of the six names. This must print
   nothing:

   ```powershell
   'ENCRYPTION_KEY', 'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME' | Where-Object { Test-Path "Env:$_" }
   ```

2. Make the backup, today. On an installed kiosk close the kiosk first: click into its window on the taskbar and press
   Ctrl+C. Sign offs after the copy are not in the backup. Then run `C:\RPXperienceKiosk\app\export-data.cmd`. It asks
   for a passphrase and writes one file to the Desktop (`scripts/install/package/Export-KioskData.ps1`). At the end it
   must say that every sign off is in the file. On a development
   copy make a dump with the same options the installer uses (`Backup-KioskDatabase` in `KioskCommon.ps1`). Put a
   folder that only the owner can read in place of `BACKUP_FOLDER`. The client asks for the root password:

   ```powershell
   mysqldump -u root -p --single-transaction --routines --events --triggers --no-tablespaces --set-gtid-purged=OFF --default-character-set=utf8mb4 --result-file="BACKUP_FOLDER\before-key-rotation.sql" dp_kiosk_db
   ```

3. Dry run:

   ```powershell
   npm run db:rotate-key
   ```

   It prints `Database: <name> on <host>:<port>  (dry run, nothing is written)`, then `Key now: fingerprint` with 16
   characters, then one line for each column of the form `N value(s), N open with the key now, N open with
   neither`. Write the fingerprint and the three numbers of each column into the record.
4. Stop here if any column shows more than 0 for "open with neither". Those values cannot be opened with today's
   key, and the tool says that they stay unreadable after a rotation. The option `--leave-unreadable` lets the tool
   go on without them. Only the owner decides that, after finding out why they do not open.
5. Do the rotation. Put the backup of step 2 in place of `BACKUP`:

   ```powershell
   npm run db:rotate-key -- --apply --database dp_kiosk_db --real --backup "BACKUP"
   ```

   It prints `Backup named: ...`, then `Moved N value(s) to the new key (fingerprint ...)`, then a line that says
   the settings file now has the new key and names the old key file, then `Start the kiosk again.`
6. Run the dry run of step 3 again. `Key now: fingerprint` must show the new fingerprint. Every value must be
   "open with the key now" and "open with neither" must be 0.
7. Start the kiosk. The start must not print "ENCRYPTION_KEY is not set in backend/.env" and must not print the
   "A key rotation did not finish" message. About 15 seconds after the start, each server tries the key once on the
   20 newest stored emails (`backend/core/keyCheck.js`). It must not print a line that starts with "None of the" or
   that says some of the newest stored visitor emails do not open. The terminal check does not run again after
   that. The database card on the System Health page shows the same check, and it takes a new sample at most every
   10 minutes. Open that page and check that the database card shows no line about the key or the stored emails.
8. Run `npm run doctor`. Its settings line must say `ENCRYPTION_KEY set`.

- Pass: step 6 shows the new fingerprint with 0 values that open with neither key, and step 7 shows no key warning
  in the terminal during the first minute after the start and none on the database card.
- Fail: a line that starts with `Stopped:` and comes back when the same command is run again, or a key warning in
  step 7.
- Undo while it is not finished: run the same command again. Never delete `pending.key` and never edit
  `ENCRYPTION_KEY` by hand.
- Undo after it finished: the only way back is the backup of step 2, loaded back together with the old key. That
  restores service, not safety, because the old key is the exposed one. The rotation then has to be done again.
- Keep `backend\data\key-rotation\old-key-<fingerprint>.txt`. It is the only key that opens the visitor archives
  written before today. It also opens every database backup made before today, the update backups of check 2
  included.
- Delete the dump of step 2 once the rotation has been confirmed for a week, and write the deletion into the
  record. The dump is a full copy of the visitor data.
- Stop when: "open with neither" is above 0, the tool says the kiosk is still answering, the tool says a name is set
  in the shell, or a `Stopped:` line repeats.

### Step D: the session secret

From the code (`backend/core/sessionSecret.js`): both servers sign their session cookies with `SESSION_SECRET`. If
`backend/.env` has a value, that value is used, and the start warns when it is shorter than 32 characters. If it has
none, the servers use the file `backend/data/session-secret`, which is made with a random value at the first start
and is shared by both servers. Changing the secret signs every admin out. The password reset emails use the same
value for their 6 digit code and their link (`backend/features/passwordReset/tokens.js`), so a code or a link that
was sent before the change stops working.

1. Stop the kiosk.
2. Find out where the secret comes from. This prints `1` when the settings file has a value and `0` when it has
   none:

   ```powershell
   (Select-String -Path backend\.env -Pattern '^SESSION_SECRET=.').Count
   ```

3. If it printed `1`, put a new random value into the settings file. A copy of the settings file is kept for this
   step only, in case the write goes wrong. The copy is never opened. First check that no copy is there. This must
   print `False`:

   ```powershell
   Test-Path -LiteralPath backend\.env.before-secret
   ```

   If it prints `True`, an earlier try of this step left its copy behind. If no other step of this check was done
   since that try, do the undo of this step. If another step was done since then, the copy holds the old values of
   that step: remove it with the commands of step 8 and never put it back.

   Then make the copy and write the new value. The new value is 64 random characters, the same form the installer
   uses (`scripts/install/setup.js`). The block works in Windows PowerShell 5.1 and in PowerShell 7. The settings
   file is only written when this paste made the copy, the new value has that form and exactly one
   `SESSION_SECRET` line was read from the file. So a block pasted twice never writes over the copy. The block
   prints `written` and then `True`, and it shows no value. `True` means that the settings file still has as many
   lines as the copy:

   ```powershell
   $fresh = -not (Test-Path -LiteralPath backend\.env.before-secret); if ($fresh) { Copy-Item -LiteralPath backend\.env -Destination backend\.env.before-secret }
   $bytes = New-Object byte[] 32; $rng = [Security.Cryptography.RandomNumberGenerator]::Create(); $rng.GetBytes($bytes); $rng.Dispose()
   $new = -join ($bytes | ForEach-Object { $_.ToString('x2') })
   $lines = @(Get-Content backend\.env)
   if ($fresh -and $new -cmatch '^[0-9a-f]{64}$' -and @($lines -match '^SESSION_SECRET=').Count -eq 1) { $lines -replace '^SESSION_SECRET=.*$', "SESSION_SECRET=$new" | Set-Content backend\.env; 'written' } else { 'NOT written: the settings file was not read as expected' }
   Remove-Variable fresh, bytes, rng, new, lines
   @(Get-Content backend\.env).Count -eq @(Get-Content backend\.env.before-secret).Count
   ```

   If it prints `NOT written` or `False`, do the undo of this step and stop.
4. In both cases remove the saved file, so an old value cannot come back:

   ```powershell
   Remove-Item backend\data\session-secret -ErrorAction SilentlyContinue
   ```

5. Start the kiosk. The start must not print "SESSION_SECRET is shorter than 32 characters" and must not print
   "Could not save a session secret".
6. Check without showing the value. If step 2 printed `1`, this prints `1` again:

   ```powershell
   (Select-String -Path backend\.env -Pattern '^SESSION_SECRET=[0-9a-f]{64}$').Count
   ```

   If step 2 printed `0`, the file was made again at the start. This prints its time and its size, and the size is
   65 bytes:

   ```powershell
   Get-Item backend\data\session-secret | Select-Object LastWriteTime, Length
   ```

7. Open an admin page that was signed in before step 1 and reload it. It must ask for a sign in again. That is the
   proof that cookies signed with the old secret are refused.
8. Remove the copy of step 3. The second line must print `False`:

   ```powershell
   Remove-Item -LiteralPath backend\.env.before-secret -ErrorAction SilentlyContinue
   Test-Path -LiteralPath backend\.env.before-secret
   ```

   The copy holds the old secret and every other setting, so it must not stay on the PC. It is only good inside
   this step. Never put it back after another step of this check was done, because that would bring the old value
   of that step back too.

- Pass: step 6 and step 7 show what they say, and step 8 printed `False`.
- Fail: an admin page from before the change still works without a new sign in.
- Undo, only before step 8: stop the kiosk and put the copy of step 3 back with
  `Move-Item -LiteralPath backend\.env.before-secret -Destination backend\.env -Force`. The settings file is then
  the one from before step 3, with the old secret. Start this step again at step 1. If step 2 printed `0`, there
  is no copy and no undo is needed, because a new secret only ends sign ins.
- Stop when the start prints "Could not save a session secret".

### Step E: every other key of the old file

For each name of the list from "Before you start" that is not covered by steps A to D:

1. Sign in to the service that issued the key and delete or revoke the old key there.
2. Create a new key only if the kiosk uses that feature. The AI features start switched off
   (`backend/features/aiSettings/store.js`), so a key of an online AI service can stay empty until someone needs it.
3. If a new key is needed, the owner types it into `backend\.env` in Notepad. First keep a copy of the settings
   file, so that a slip in Notepad can be found and put right. The copy is never opened. This prints `copied`:

   ```powershell
   if (Test-Path -LiteralPath backend\.env.before-edit) { 'STOP: a copy is already there' } else { Copy-Item -LiteralPath backend\.env -Destination backend\.env.before-edit; 'copied' }
   ```

   If it prints `STOP`, an earlier try left its copy behind, and that copy may hold older values. Remove it with the
   two lines at the end of this step and run this line again. After saving in Notepad, check that no other line was
   changed. Put the name in place of `NAME`. This prints `True` and then `0`, and it shows no value. When the
   setting had no line in the file before and the owner added one, the first line prints `False` and the second
   still `0`, and that is right too:

   ```powershell
   $a = @(Get-Content backend\.env); $b = @(Get-Content backend\.env.before-edit)
   $a.Count -eq $b.Count
   @(Compare-Object $a $b -CaseSensitive | Where-Object { $_.InputObject -cnotmatch '^NAME=' }).Count
   Remove-Variable a, b
   ```

   If it prints anything else, another line was changed by mistake. Put the copy back with
   `Move-Item -LiteralPath backend\.env.before-edit -Destination backend\.env -Force`, make the copy again and type
   the key again. When the check is right, remove the copy and restart the kiosk. The second line must print
   `False`:

   ```powershell
   Remove-Item -LiteralPath backend\.env.before-edit
   Test-Path -LiteralPath backend\.env.before-edit
   ```
4. Check without showing the value. Put the name in place of `NAME`. It prints `1` when a value is set and `0` when
   the setting is empty:

   ```powershell
   (Select-String -Path backend\.env -Pattern '^NAME=.').Count
   ```

- Pass: the service shows the old key as deleted or revoked.
- Fail: the service still lists the old key as active.
- Undo: none. A revoked key cannot come back.
- Stop when the owner cannot sign in to the service. Leave that row open in the record, with the name of the
  setting only, so that it is not counted as rotated.

### What to record for check 1

For each step: the date and time, who did it, the status text or the printed counts, and the fingerprints from step
C. For step E, the name of each setting and "revoked". Never the values.

The record of check 1 stays with the owner, outside this repository. It never goes into a commit, a pull request,
an issue or this page, because the repository is public and the record shows which values are still the old ones.

## 2. Backup restore drill

### What the update backs up

From the code (`scripts/install/package/Install-Kiosk.ps1` and `KioskCommon.ps1`):

- Every update first stops the kiosk and makes a folder `data\backups\<yyyyMMdd-HHmmss>-build<N>`. `N` is the build
  that was installed before the update. The newest five folders are kept, but none that is older than 90 days. The
  folder of the update that is running always stays.
- The folder holds three things: `database.sql` (a mysqldump of the kiosk's database, made by
  `Backup-KioskDatabase`), `env.txt` (a copy of `backend\.env`) and `backend-data` (a copy of `backend\data` without
  its `archives` folder). When one of them cannot be copied, the update stops there: the old build starts again and
  no older folder is deleted.
- When a later step of the update fails, the update puts the previous build back. It loads `database.sql` back only
  when the database changes of the new build had started and the list of applied migrations is different. It then
  says "the database is back as it was before the update (from the backup)". Otherwise it says "the database was
  not changed".
- Loading back (`Restore-KioskDatabase`) drops the kiosk's database, creates it again and runs `database.sql`.

So a backup folder holds secrets: `env.txt` and `backend-data` hold the keys and the mail login. Never open them,
never copy a backup folder to another PC and never upload one.

A backup folder also holds visitors who were deleted since. Deleting a visitor on the admin page, the retention clean
up and the visitor archive never touch these folders, so every folder from before that day still has the visitor: the
name, the comment and the email address, which the key in `env.txt` can open. That is why old folders are deleted.
Only an update deletes them, so a kiosk that gets no update keeps them for longer than 90 days. When a visitor has to
be gone everywhere at once, delete every folder that is older than the deletion by hand. After that there is no copy
to go back to until the next update makes one. Loading an old copy back also brings back every visitor who was
deleted after it was made. MySQL keeps one more trace: its own log of every change (the `binlog` files in its data
folder) holds the rows as they were for 30 days, the default of MySQL 8. After that MySQL deletes them itself.

The update itself restores over the live database. This drill never does that. It loads `database.sql` into a
second database with another name, counts, and removes that second database again.

### Who, where and before you start

- Who: the owner, or a teammate the owner has signed in. Use a Windows account that is an administrator. When MySQL
  was installed as a Windows service, the MySQL root password file (`mysql-data\kiosk-root-password.txt`) can only
  be read by administrators, by SYSTEM and by the account the MySQL service runs as (`Set-MySqlRights` in
  `KioskMachine.ps1`), so of the people only administrators. Without the service, the account that ran the install
  can read it too (`Set-PrivateAcl` in `KioskCommon.ps1`).
- Where: the team's test VM only. Never a centre PC and never a PC that runs the real kiosk.
- The kiosk on the VM was installed with `install.cmd` and is about to be updated (part A is done just before the
  update of check 3).
- Free disk space of at least twice the size of `database.sql`.
- The drill database is named `dp_kiosk_db_restoredrill`. The kiosk's own database is named `dp_kiosk_db`
  (`KioskCommon.ps1`). Never type the kiosk's own name into a `CREATE DATABASE` or `DROP DATABASE` statement.
- The schema has no triggers, events or stored routines (`database/schema.sql`), so loading the dump starts nothing
  by itself.

### Part A: write down the baseline, just before the update

Do this on the test VM right before you run the update of check 3. Close every kiosk page and every tablet page
that is connected to the VM first, so nobody signs off while you count.

1. Open PowerShell 7 with "Run as administrator" and set the names. Keep this window open for the whole part:

   ```powershell
   $root  = 'C:\RPXperienceKiosk'
   $mysql = Join-Path $root 'mysql\bin\mysql.exe'
   $port  = 3307
   ```

   3307 is the installer's default port. `kiosk-status.cmd` prints the port that is really used.
2. Make a temporary client file with the root login. The password is read from its file into the client file and is
   never shown. The installer signs in the same way (`New-ClientCnf` in `KioskCommon.ps1`):

   ```powershell
   $cnf = Join-Path $env:TEMP ('drill-' + [guid]::NewGuid().ToString('N') + '.cnf')
   $pw  = [IO.File]::ReadAllText((Join-Path $root 'mysql-data\kiosk-root-password.txt')).Trim()
   [IO.File]::WriteAllText($cnf, "[client]`r`nuser=root`r`npassword=`"$pw`"`r`nhost=127.0.0.1`r`nport=$port`r`n", [Text.Encoding]::ASCII)
   Remove-Variable pw
   ```

3. Define the count. It prints one number for each table and nothing else:

   ```powershell
   function Show-Counts([string]$Database) {
       foreach ($t in 'users', 'feedback', 'feedback_answers', 'lost_found_reports', 'questions', 'admin_users', 'schema_migrations') {
           '{0,-22} {1}' -f $t, (& $mysql "--defaults-extra-file=$cnf" -N -B -e "SELECT COUNT(*) FROM $Database.$t")
       }
       'tables                 ' + (& $mysql "--defaults-extra-file=$cnf" -N -B -e "SELECT COUNT(*) FROM information_schema.TABLES WHERE TABLE_SCHEMA = '$Database'")
   }
   ```

4. Count the kiosk's database and write the eight numbers into the record, with the time:

   ```powershell
   Show-Counts 'dp_kiosk_db'
   ```

5. Remove the client file. The second line must print `False`:

   ```powershell
   Remove-Item -LiteralPath $cnf -Force
   Test-Path $cnf
   ```

6. Run the update of check 3 now.

Only these tables are compared, because they change only when a visitor signs off, an admin changes something or an
update runs. The tables with health readings and logs keep growing by themselves, so their counts would differ
without anything being wrong.

### Part B: load the backup into the drill database and compare

1. Open PowerShell 7 with "Run as administrator" and set the names. Keep this window open until the cleanup at the
   end of check 2 is done, because part C, its undo and the cleanup use these names:

   ```powershell
   $root   = 'C:\RPXperienceKiosk'
   $mysql  = Join-Path $root 'mysql\bin\mysql.exe'
   $port   = 3307
   $drill  = 'dp_kiosk_db_restoredrill'
   $backup = Get-ChildItem (Join-Path $root 'data\backups') -Directory | Sort-Object Name | Select-Object -Last 1
   $sql    = Join-Path $backup.FullName 'database.sql'
   $backup.Name
   (Get-Item $sql).Length
   ```

   You should see the name of the newest backup folder, which ends in `-build` and the build that was installed
   before the update, and a size above 0. Stop if there is no folder or the size is 0.
2. Check that the dump names no database. This must print `0`:

   ```powershell
   (Select-String -Path $sql -Pattern '^(USE |CREATE DATABASE)' -CaseSensitive).Count
   ```

   The installer dumps one database by its name, and mysqldump then writes no `USE` and no `CREATE DATABASE` line,
   so the file loads into whatever database is named on the command line. This is how mysqldump behaves, not
   something this repository's code decides: to confirm on the VM. Stop if the count is not `0`, because loading the
   file could then write into the kiosk's own database.
3. Make the client file and the count function again: run steps 2 and 3 of part A in this window.
4. Check that the drill name is free. This must print `0`. If it prints `1`, an earlier drill was not cleaned up:
   do the cleanup at the end of this part first.

   ```powershell
   & $mysql "--defaults-extra-file=$cnf" -N -B -e "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = '$drill'"
   ```

5. Count the kiosk's own database and write the numbers down. They are compared again at the end, to show that the
   drill did not change it:

   ```powershell
   Show-Counts 'dp_kiosk_db'
   ```

6. Create the drill database, with the same character set the installer uses:

   ```powershell
   & $mysql "--defaults-extra-file=$cnf" -e "CREATE DATABASE dp_kiosk_db_restoredrill CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci"
   ```

7. Load the backup into it. The last line must print `0`:

   ```powershell
   & $mysql "--defaults-extra-file=$cnf" --default-character-set=utf8mb4 $drill -e ('source ' + $sql.Replace('\', '/'))
   $LASTEXITCODE
   ```

8. Count the drill database:

   ```powershell
   Show-Counts $drill
   ```

9. Compare the eight numbers of step 8 with the baseline of part A.

- Pass: step 7 printed `0` and all eight numbers of step 8 equal the baseline of part A.
- Fail: the load printed an error, or a number differs.
- Not proven: no baseline was written down in part A. Then the drill only shows that the file loads.

### Part C: can the admin page read it

This part points the kiosk of the test VM at the drill database for a few minutes. Do it only when the build at the
end of the backup folder's name is the build that `kiosk-status.cmd` prints. The servers do not change the database
at their start, so a newer build on an older database layout proves nothing. The two builds are the same right
after an update that failed and was put back. If they differ, write "page check not done: builds differ" into the
record and go to the cleanup.

All of part C is to confirm on the VM.

1. Stop the kiosk. Then check that this is still the window of part B, with its names and its client file. This
   must print `True`:

   ```powershell
   [bool]($mysql -and $cnf -and $drill -and (Test-Path -LiteralPath $cnf))
   ```

   If it prints `False`, the window was closed in between. Run step 1 of part B and steps 2 and 3 of part A again
   in the new window before you go on. With an empty name the commands below would not do what this page says.
2. Check the starting state of the settings file, then let the kiosk's own database user use the drill database.
   First the check. It changes nothing. It must print `1`, then `0`, then `False`:

   ```powershell
   $envFile = Join-Path $root 'app\backend\.env'
   (Select-String -Path $envFile -Pattern '^DB_NAME=dp_kiosk_db$').Count
   (Select-String -Path $envFile -Pattern '^DB_NAME=dp_kiosk_db_restoredrill$').Count
   Test-Path -LiteralPath "$envFile.before-drill"
   ```

   If the second number is `1`, an earlier try left the drill database's name in the settings file: do the undo
   below first, then start part C again.

   If it prints `1`, `0` and `True`, the settings file already names the kiosk's own database, so the copy that an
   earlier try left behind is not needed. That copy may hold older values, so never put it back. Remove it, then run
   the check again:

   ```powershell
   Remove-Item -LiteralPath "$envFile.before-drill"
   ```

   If it prints `0`, `0` and `False`, this kiosk does not use the installer's database name and part C does not
   fit it: write "page check not done" into the record and go to the cleanup. Nothing was changed so far. If it
   prints `0`, `0` and `True`, stop, change nothing and tell the owner.

   Then give the right. The name of the user is read from the settings file into a variable and is not shown:

   ```powershell
   $dbUser  = ((Get-Content $envFile) -match '^DB_USER=')[0] -replace '^DB_USER=', ''
   if (-not $dbUser) { throw 'DB_USER was not found. Stop here and do the cleanup.' }
   $hosts   = & $mysql "--defaults-extra-file=$cnf" -N -B -e "SELECT host FROM mysql.user WHERE user = '$dbUser'"
   foreach ($h in $hosts) { & $mysql "--defaults-extra-file=$cnf" -e "GRANT ALL PRIVILEGES ON $drill.* TO '$dbUser'@'$h'" }
   ```

   Then check that MySQL found the user and the right was given. This must print `True`:

   ```powershell
   [bool]$hosts
   ```

   If it prints `False`, MySQL gave no answer or has no user of that name, so no right was given. One reason is a
   name written in quotes in the settings file (`DB_USER="..."`). Nothing was changed so far: write "page check not
   done" into the record and go to the cleanup.

3. Keep a copy of the settings file and change only the database name. The last line must print `1`. If it prints
   `0`, do the undo below and stop. The first line refuses to write over a copy that is already there, so the copy
   always stays the file from before the drill:

   ```powershell
   [IO.File]::Copy($envFile, "$envFile.before-drill")
   (Get-Content $envFile) -replace '^DB_NAME=.*$', 'DB_NAME=dp_kiosk_db_restoredrill' | Set-Content $envFile
   (Select-String -Path $envFile -Pattern '^DB_NAME=dp_kiosk_db_restoredrill$').Count
   ```

4. Ask the kiosk's own check which database it reads. Run it in `C:\RPXperienceKiosk\app`:

   ```powershell
   .\runtime\node\node.exe scripts\install\setup.js check
   ```

   It must print a line of the form `database dp_kiosk_db_restoredrill: N tables, N admin account(s)`
   (`scripts/install/setup.js`). `N tables` must be the "tables" number of step 8 in part B.
5. Start the kiosk and open the admin page at the address that `kiosk-status.cmd` prints. Sign in with a System
   Admin account. Open the dashboard and Audit Logs. Both must load without an error message. Change nothing.
6. Watch the kiosk window for one minute. It must not print a line that says the newest stored visitor emails do
   not open with the current `ENCRYPTION_KEY` (`backend/core/keyCheck.js`). If it does, the backup is from before a
   key rotation and only opens with the old key file (check 1, step C).
7. Keep this part under 10 minutes. The kiosk still writes its settings files in `backend\data` while it reads the
   drill database.

Undo of part C, always, also after a stop. Stop the kiosk first, with Ctrl+C in its window. The undo has two
halves: first the settings file goes back, then the right is taken away.

First the settings file. This half needs only the name of the settings file, so it also works when MySQL gives no
answer. If the window was closed in between, set the name again with
`$envFile = Join-Path 'C:\RPXperienceKiosk' 'app\backend\.env'` before the block. The count must print `1`:

```powershell
if (Test-Path -LiteralPath "$envFile.before-drill") { Move-Item -LiteralPath "$envFile.before-drill" -Destination $envFile -Force }
(Select-String -Path $envFile -Pattern '^DB_NAME=dp_kiosk_db$').Count
```

If it prints `0`, no copy was there and the settings file still names the drill database. Set the name back and
count again. This changes the line only when it names the drill database:

```powershell
(Get-Content $envFile) -replace '^DB_NAME=dp_kiosk_db_restoredrill$', 'DB_NAME=dp_kiosk_db' | Set-Content $envFile
(Select-String -Path $envFile -Pattern '^DB_NAME=dp_kiosk_db$').Count
```

If it still prints `0`, stop and tell the owner. Do not start the kiosk.

Then the right. If part C stopped before the `[bool]$hosts` check of its step 2 printed `True`, no right was given:
skip this half and go to the cleanup. Otherwise check the names. This must print `True`:

```powershell
[bool]($mysql -and $cnf -and (Test-Path -LiteralPath $cnf) -and $drill -and $dbUser -and $hosts)
```

If it prints `False`, the window was closed in between. Run step 1 of part B and steps 2 and 3 of part A again. Then
run two blocks of step 2 of part C again: the check, whatever it prints this time, and the block that gives the
right. They set the same names again. The block gives the same right a second time, which changes nothing, and the
undo takes it away. If the
check still prints `False`, stop and tell the owner, because the right may still be there. When it prints `True`,
take the right away:

```powershell
foreach ($h in $hosts) { & $mysql "--defaults-extra-file=$cnf" -e "REVOKE ALL PRIVILEGES ON $drill.* FROM '$dbUser'@'$h'" }
```

- Pass: step 4 names the drill database with the right number of tables, the two pages load, and no key warning
  appears.
- Fail: the check cannot read the database, a page shows an error, or the key warning appears.

### Cleanup, always

Do this after part B, after part C and after every stop. First check that the names, the client file and the count
are there. This must print `True`:

```powershell
[bool]($mysql -and $cnf -and (Test-Path -LiteralPath $cnf) -and (Get-Command Show-Counts -ErrorAction SilentlyContinue))
```

If it prints `False`, the window was closed in between. Run step 1 of part B and steps 2 and 3 of part A again in
the new window, then go on here.

```powershell
& $mysql "--defaults-extra-file=$cnf" -e "DROP DATABASE dp_kiosk_db_restoredrill"
& $mysql "--defaults-extra-file=$cnf" -N -B -e "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = 'dp_kiosk_db_restoredrill'"
Show-Counts 'dp_kiosk_db'
Remove-Item -LiteralPath $cnf -Force
Get-ChildItem $env:TEMP -Filter 'drill-*.cnf' | Remove-Item -Force
@(Get-ChildItem $env:TEMP -Filter 'drill-*.cnf').Count
```

You should see `0` for the drill database, the same eight numbers for the kiosk's database as in step 5 of part B,
and `0` for the client files. The last two lines also remove a client file that a closed window left behind,
because each client file holds the root login. Then start the kiosk and run `kiosk-status.cmd`. It must say that the kiosk
servers run.

### Stop conditions and record for check 2

Stop, do the cleanup and tell the owner when:

- the dump check of part B step 2 does not print `0`;
- the drill name is not free and the cleanup does not free it;
- any command names `dp_kiosk_db` where this page names the drill database;
- the kiosk's own counts at the cleanup differ from step 5 of part B.

Record: the name of the backup folder, the size of `database.sql`, the eight baseline numbers and their time, the
eight drill numbers, the result of part C or the reason it was not done, and the result of the cleanup.

## 3. Installer checks on the test VM

The installer has its own page: [the installer document](features/command-line-install.md). This check does not
repeat that page. It says which runs must be done by a person on the test VM, in which order, and what to write
down. The installer's own tests already run in CI on a Windows runner (`tests/install/package-flow.ps1`): install,
repair, update, three failed updates that are put back, a refused older package, export, uninstall and reinstall.
The VM checks are the things CI cannot do, plus two things this project wants seen by a person: that AI is off after
a fresh install, and what a real power cut leaves behind.

### Who, where and before you start

- Who: the owner, or a teammate the owner has signed in. Some steps need a second Windows account that is an
  administrator and a first one that is not.
- Where: the team's test VM only.
- Two packages: an older build and a newer build. See
  [Building the package](features/command-line-install.md#building-the-package). The update and the power cut need
  the newer one.
- A way to power the VM off from outside, in the program that hosts the VM. A shut down inside Windows is not a
  power cut.
- If the VM host offers snapshots: take one before part A and one after part A. The power cut in part D is done
  twice, and each time the VM must be back on the older build.
- No real visitor data on the VM, and no `-ImportData` in part A. Imported data brings its own settings, so the AI
  check of part B would not show what a fresh install does.

Every run of `install.cmd`, `update.cmd` and `uninstall.cmd` ends with an exit code. Print it right after the run
with `$LASTEXITCODE`. The installer document lists them under
[Safety features](features/command-line-install.md#safety-features): 0 done, 1 failed, 2 an
administrator step is missing, 3 refused or a developer has to decide. After a failed `install.cmd` or `update.cmd` the
last lines on the screen say what was put back. For
`uninstall.cmd`, exit code 1 means that the uninstall failed or that something of the kiosk is still there, and
nothing is put back. It prints the error, or one line "still there: ..." for each thing that is left
(`scripts/install/package/Uninstall-Kiosk.ps1`).

### Part A: fresh install

Steps and their order are in [Install, in order](features/command-line-install.md#install-in-order). Use the older
build.

1. In the unpacked package folder, run the check first. It installs nothing:

   ```powershell
   .\install.cmd -Check
   $LASTEXITCODE
   ```

2. Run the install the way a centre would, by double clicking `install.cmd`, and answer its questions. Write down
   each question and what you answered.
3. Run `C:\RPXperienceKiosk\app\kiosk-status.cmd`.
4. Open the admin page at the address that the status prints and sign in with the admin account made during the
   install.

What you should see: the status says that MySQL runs and that the kiosk servers run, and the admin page opens.
After an install where the Windows prompt for an administrator was answered, the MySQL line reads "MySQL service
RPXKioskMySQL is running". Write down the MySQL line as it is printed.

The installer document lists what CI cannot cover, at the end of its
[Tests](features/command-line-install.md#tests) section. Do each one once and write down what happened. This page
gives no expected result for them, because none could be read from the code: all five are to confirm on the VM.

- The Windows prompt for an administrator, answered by a different administrator account while a standard user
  runs the install.
- The questions that appear when `install.cmd` is double clicked.
- A PC that never had Visual Studio or the Visual C++ runtime.
- A network that Windows calls Public.
- A real restart of the VM after an install with `-Role WallPC`. The package's `start-kiosk.cmd` says that the
  Startup shortcut of a Wall PC runs it at sign in, so the kiosk window should open by itself after the Windows
  user signs in.

- Pass: exit code 0, the status shows both parts running, and the sign in works.
- Fail: any other exit code, or a status that says a part is not running.
- Undo: part E (uninstall), or the snapshot from before part A.

### Part B: AI is off after a fresh install, and switching AI on allows no fix

Do this right after part A, before anyone changes a setting.

What the code says:

- The AI settings fail closed (`backend/features/aiSettings/store.js`). A PC with no AI settings file gets one with
  everything off: the master switch and the three features "Feedback Reports AI modes", "Pledge check at
  submission" and "Translate to English".
- The incident advisor is a fourth feature. Its switch is part of the incident settings, and the copy that a fresh
  install starts with has it off (`backend/config/defaults/aiops-settings.json`).
- A model is only asked when the advisor's own switch is on and "All AI features" is on
  (`backend/features/aiops/advisor.js`). The incident settings file also holds a field `localAi` that is `true`.
  It is an older switch that is kept for old settings files. It switches nothing on by itself, because the advisor
  still needs the two switches above.
- The kiosk has one fix: "Start the kiosk server" (`backend/features/aiops/fixes.js`). Each fix has a mode: "Ask
  first", "Ask, then automatic" or "Automatic". The mode is "Ask first" unless a System Admin chose another one in
  Detection settings. The fix code never reads the AI settings. Saving the AI settings writes the AI settings file,
  and in the incident settings it changes only the advisor's switch (`save` in
  `backend/features/aiSettings/store.js`). So switching AI on cannot change a fix mode.
- When the AI settings file could not be saved while AI was switched off, a third file, `ai-settings-off.json` in the
  same folder, keeps AI off. The first file can then still say `True`. The AI Settings page shows a yellow note while
  that is so.
- A change of a fix mode is written to Audit Logs with an action that starts with `AIOPS_FIX_MODE_`
  (`backend/features/aiops/routes.js`).

Steps, signed in as a System Admin:

1. Open "AI Settings". Write down what "All AI features" shows, and the pill of each of the four features.
2. Open "Maintenance and Diagnostics", then "Detection settings". Write down the mode shown for "Start the kiosk
   server", and whether "Offer fixes on incidents" and "Email every admin about faults" are on.
3. Print the stored values. Run this in `C:\RPXperienceKiosk\app`. The two files hold switches and no secrets, and
   the commands print only the named fields:

   ```powershell
   Get-Content backend\data\ai-settings.json | ConvertFrom-Json | Format-List
   $s = Get-Content backend\data\aiops-settings.json | ConvertFrom-Json
   "advisor on: $($s.advisor.enabled)   fix mode: $($s.fixes.'start-kiosk')   fault emails: $($s.faultEmails)"
   ```

4. On "AI Settings", switch "All AI features" on and then "Incident advisor" on.
5. Repeat steps 2 and 3.
6. Open "Audit Logs" and look at the entries since step 4.
7. Switch "Incident advisor" and "All AI features" off again, unless the owner wants AI on for a later check.

What you should see:

- Step 1: "All AI features" is off and no feature shows "On".
- Steps 2 and 3, before AI is switched on: the mode reads "Ask first", `fix mode: ask`, `advisor on: False`,
  `fault emails: False`, and the first command lists `all`, `reportModels`, `pledgeCheck` and `translate` as
  `False`.
- Step 5, after AI is switched on: `advisor on: True`, and the mode still reads "Ask first" with `fix mode: ask`.
  `fault emails` is still `False`.
- Step 6: no entry whose action starts with `AIOPS_FIX_MODE_`.

- Pass: all four points above.
- Fail: anything is on after a fresh install, or the fix mode is different after step 4.
- Not proven: step 3 was skipped. The page alone shows a label, not the stored value.
- Undo: step 7, which switches the two AI switches off again.
- Stop when a fix mode other than "Ask first" shows on a fresh install. Change nothing and tell the owner.

The names and the place of the two files are to confirm on the VM. The AI settings file is only made the first time
the kiosk reads the AI settings, so do step 1 before step 3. If a file is not there, write that down. Do not search
the folder for it.

Two more values depend on how the PC was installed, and they decide what check 4 will show. Write both down:

- The value of `KIOSK_AUTOMATION`. The installer sets it to off for the Laptop role and to on for the WallPC role
  (`AUTOMATION` in `scripts/install/setup.js`). Read it with the command in point 2 of
  [Before you start: write down the state](#before-you-start-write-down-the-state) in check 4. The line it prints
  starts with `backend/.env:` and ends with `KIOSK_AUTOMATION=` and the value.
- The "Automatic mode" switch on the "Operating Hours" page. A fresh install starts in Manual mode
  (`backend/config/defaults/server-control-mode.json`).

### Part C: update, and an update that is put back

Steps and their order are in [Update, in order](features/command-line-install.md#update-in-order).

1. Do part A of check 2 (the baseline counts).
2. Rehearse a put back first. The installer document says how: set `KIOSK_INSTALL_TEST_FAIL` to `check` before the
   update, and the check of the new version then finds the new start screen down. This is for a test PC only. Never
   set it on a centre PC. Run this in the folder of the newer package:

   ```powershell
   $env:KIOSK_INSTALL_TEST_FAIL = 'check'
   .\install.cmd
   $LASTEXITCODE
   Remove-Item Env:KIOSK_INSTALL_TEST_FAIL
   ```

3. Run `kiosk-status.cmd` and write down the build. Write down which of these two lines the update printed: "the
   database is back as it was before the update (from the backup)" or "the database was not changed".
4. Do parts B and C of check 2 now. Right after a put back, the newest backup folder and the installed build match,
   so the page check of part C is valid.
5. Check that the variable is gone. This must print `False`:

   ```powershell
   Test-Path Env:KIOSK_INSTALL_TEST_FAIL
   ```

6. Do part A of check 2 again, then run the real update with `.\install.cmd` in the folder of the newer package.
7. Run `kiosk-status.cmd`, sign in on the admin page, and do part B of check 2 with the newest backup folder.

What you should see:

- Step 2: exit code 1, and the lines before it say that the older build is back. Step 3: the older build.
- Step 6: the update prints its steps, among them "Close the kiosk and back up", a line of the form "Kiosk build X to
  Y", "Settings and database changes of the new version", "Switch to the new version" and the check of the new version
  (`scripts/install/package/Install-Kiosk.ps1`). Exit code 0.
- Step 7: the newer build, and one more folder in `data\backups`.

- Pass: the put back left the older build running with the baseline counts, and the real update ended with exit
  code 0, the newer build and counts that match its baseline.
- Fail: a put back that leaves the kiosk stopped, or counts that differ.
- Undo: the snapshot from after part A.

A put back also leaves a record that Maintenance and Diagnostics shows as a warning that is already over. An update
that is kept leaves no such record. The installer document says that the warning is only filed while Anomaly
detection and its Services down or slow detector are on. See the end of
[Update, in order](features/command-line-install.md#update-in-order). After step 3, look for that warning and write
down what it says, or that it is not there and whether Anomaly detection was on.

### Part D: a power cut half way through an update

The installer document says: "After a power cut the next `install.cmd` or `update.cmd` repairs first and then goes on."
This part cuts the power on purpose, by hand, and writes down what the next run does.

Do it twice, each time starting from the older build (the snapshot from after part A):

- Once during the step "Kiosk build X to Y". In this step the new build is unpacked into a folder `app.new` next to
  the running one. The kiosk is still open and nothing else is changed yet.
- Once during the step "Settings and database changes of the new version". Use a newer package that brings a database
  change (its `version.json` lists one that the older build does not have), or this part cannot show the important case.

The folders are only switched in the later step "Switch to the new version", which renames `app` to `app.old` and
`app.new` to `app` (`Install-Update` in `scripts/install/package/Install-Kiosk.ps1`) and moves the settings, keys,
visitor photos and logs in between. That step is only renames and is normally over in a moment, so it is hard to hit by hand (it waits up to 2 minutes when a program holds the folder). If the folder list of step 4 shows `app.old` and no `app`,
the cut landed inside it. Write that down as a third case.

A cut can also land after the switch, while the step "Check the new version" runs or while the folder `app.old` is
removed. The folder list of step 4 then shows `app` and `app.old` and no `app.new`. Write that down as a fourth
case. In this case `app` is already the newer build and the database changes were already made.

1. Do part A of check 2 (the baseline counts).
2. Start the update with `.\install.cmd` in the folder of the newer package and watch the step lines.
3. The moment the chosen step line appears, power the VM off in the program that hosts the VM. Do not use Shut down
   inside Windows, because Windows would end the installer in an orderly way.
4. Power the VM on and sign in. Before anything else, run `C:\RPXperienceKiosk\app\kiosk-status.cmd` and write down
   everything it prints. If the file is not there, write that down. List the names in the install folder, names
   only:

   ```powershell
   Get-ChildItem C:\RPXperienceKiosk -Name
   Get-ChildItem C:\RPXperienceKiosk\data\backups -Name
   ```

   On a Wall PC, also write down what the kiosk's own window says after the sign in. After a cut during "Settings and
   database changes of the new version" the kiosk must not start when the package brings a database change: a window
   and a message box say "The kiosk was not started: the update to build Y stopped half way". After a cut before that
   step the older build must start by itself.

5. Run `.\install.cmd` in the folder of the newer package again. Write down the first lines it prints and its exit
   code.
6. Run `kiosk-status.cmd`, sign in on the admin page, and count the tables with part A of check 2.

What you should see in step 4: after a cut in either of the two chosen steps, the install folder holds both `app`
and `app.new`. After a cut during the database changes `data` also holds the note `update-unfinished.json`.

What you should see in step 5, from `Repair-Leftovers` in `scripts/install/package/Install-Kiosk.ps1`, before the
update goes on:

- After a cut while the note was there: "The update to build Y stopped half way (was the PC turned off?): the version
  and database from before it are put back", then "the present database is saved as ..." and "the database is back as
  it was before the update". Only then the update starts again and makes a new backup.
- After a cut in the last moment of "Switch to the new version", when neither the note nor `app` is there: "an update
  stopped at its last step: it is finished now". The newer build is in `app`.
- When the newer build is in `app` by then: "build Y stays, although its check was not finished or not passed".
- Then, in every case: "the leftovers of the unfinished run are cleared". This line shows alone after a cut before the
  database changes.

The table "When an update fails or is cut off" in `docs/features/command-line-install.md` lists every state.

The main reason for this part: after a cut during the database changes the database can hold some of the new changes
while the older build is put back, so the backup has to be loaded back. `tests/install/put-back.ps1` does this in CI by
ending the installer, its programs and MySQL. A real power cut is still needed here, because only that shows whether
the note and the backup had really reached the disk.

When that backup is missing or was changed, the run of step 5 stops with exit code 3 and changes nothing. Write down
the sentence and keep the whole `data` folder. Also write down the `schema_migrations` count of step 6 and whether the
run of step 5 finished the update by itself.

Keep the name of the backup folder that the first run made (the newest name in `data\backups` in step 4). It must
still be there after step 5, next to the new one.

If nobody can power the VM off from outside, the closest thing by hand is to end the installer's own PowerShell
process in Task Manager at the same moment. That shows what a stopped run leaves, but MySQL and Windows keep
running, so it is not a power cut. Record it as "installer process ended", never as "power cut".

- Pass: after step 5 the kiosk runs on one complete build, the status shows no error, and the visitor tables have
  the baseline counts.
- Fail: the kiosk does not start, the second run stops with exit code 1 again, or visitor rows are missing.
- Undo: the snapshot. Without a snapshot, part E with `-RemoveData` and a fresh install.
- Stop when the second run does not finish. Do not delete or rename folders by hand. Write down the names of the
  files in `C:\RPXperienceKiosk\data\logs` (the installer document says that the log never holds a password or a
  key) and tell the owner.

### Part E: uninstall

Described in [Uninstall](features/command-line-install.md#uninstall).

1. Dry run first. It changes nothing:

   ```powershell
   C:\RPXperienceKiosk\app\uninstall.cmd -DryRun
   ```

2. Uninstall and keep the data:

   ```powershell
   C:\RPXperienceKiosk\app\uninstall.cmd
   $LASTEXITCODE
   ```

3. Install again from the package and check that the earlier data is found: sign in with the same admin account
   and compare the counts with part A of check 2.
4. Uninstall and delete everything. It asks you to type `DELETE`. This cannot be undone, which is why it is only
   done on the VM:

   ```powershell
   C:\RPXperienceKiosk\app\uninstall.cmd -RemoveData
   $LASTEXITCODE
   ```

5. Check what is left. The first two commands must print nothing. The second one looks for a MySQL or Node.js
   program that still runs from the install folder, which also covers an install where MySQL was not a service:

   ```powershell
   Get-Service RPXKioskMySQL -ErrorAction SilentlyContinue
   Get-Process mysqld, node -ErrorAction SilentlyContinue | Where-Object { $_.Path -like 'C:\RPXperienceKiosk\*' }
   Test-Path C:\RPXperienceKiosk
   ```

What you should see (`scripts/install/package/Uninstall-Kiosk.ps1`): step 1 prints "Dry run: nothing is changed.".
Step 2 prints a line that starts with "Kept: the database" and says that the visitor photos, settings and keys were
moved to `data\kept`. Step 4 prints a line that starts with "ALSO DELETED:". Both uninstalls end with the step
"Check that nothing is left".

- Pass: exit code 0 for both, the data is back after step 3, and no service and no program of the kiosk is left
  after step 4.
- Fail: a service or a running `node.exe` or `mysqld.exe` of the kiosk is left, or the data is not found in step 3.
- To confirm on the VM: whether the install folder itself is gone after step 4. Write down what `Test-Path` prints.

### Stop conditions and record for check 3

Stop and tell the owner when: a run ends with an exit code that its part does not expect, the installer prints an
error that the part does not name, or `kiosk-status.cmd` shows a build that the part does not expect. Do not delete,
move or rename a folder by hand to get past it. The folders are the evidence.

What to record, for each part: the two build numbers, each exit code, the step lines and messages in the
installer's own words, the time each run took, and for part D the exact step at which the power was cut.

## 4. Device recovery drills

In these drills a person breaks one real thing by hand, watches what the kiosk shows, and writes down what it
showed and after how long. There is no fault button and no fault script in the kiosk, and none is to be made for
this. The "Send test incident" button on the admin page is not a drill. It opens a test incident that closes by
itself in 10 minutes and breaks nothing (`frontend/admin/js/incidents.js`), so it shows nothing about how the kiosk
recovers.

### Rules for these drills

- Who: a teammate with a System Admin account, and a second person who watches the admin page on another device
  and writes down the times.
- Where: drills A, B, C and F are done on the centre's devices (the wall PC that runs the kiosk, and one kiosk
  tablet). Drills D and E stop the database and are done on the team's test VM or a spare PC only, never at the centre.
- When: while the centre is closed to visitors, but inside the operating hours of the kiosk. Drill A takes the wall
  screen down for several minutes.
- Rehearse every drill on the test VM first. Go to the centre only after the rehearsal showed what this page says.
- One drill at a time. Finish the undo and wait until the admin page shows everything as normal before the next
  one.
- Never change a setting to make an expected result appear. The settings below decide what should happen. Write
  them down and leave them as they are.

### Before you start: write down the state

What the kiosk does by itself depends on six things. Write all six down before each visit.

1. "Operating Hours" page: is "Automatic mode" on (Automatic) or off (Manual), and is a policy in force right now?
2. The value of `KIOSK_AUTOMATION` (`on`, `off` or `dry-run`). On an installed kiosk, run this in
   `C:\RPXperienceKiosk\app` and read the end of the line that starts with `backend/.env:`. The line shows secrets
   only as "set" or "EMPTY":

   ```powershell
   .\runtime\node\node.exe scripts\install\setup.js check
   ```

3. "Maintenance and Diagnostics", "Detection settings": the values of "Run the health checks every", "Check the
   visitor path every", "Check every", "Close an incident once it has been normal for", and the sensitivity of
   "Services down or slow", "Named tablets offline" and "Visitor path check".
4. The same drawer: "Offer fixes on incidents", the mode of "Start the kiosk server", and the wait of ""Ask, then
   automatic" waits for an approval for".
5. The same drawer: "Email every admin about faults". If it is on, drill A sends a real email to every active
   admin who has an email address, a reminder 30 minutes later if it is still open, and one more once its incident
   has stayed closed for at least 10 minutes (`backend/features/aiops/faultMail.js`). A second drill within an hour
   of that last email sends a new Fault email at once, and its last email comes after an hour. Tell every admin
   before the drill, or ask the owner whether the drill should be done at all. Do not switch the setting off for the
   drill.
6. "System Health": the value of "Offline after" for the tablets.

### The timings

"Setting" means a value an admin can change, with its name on the admin page. "Fixed" means the value is written
in the code and the admin page cannot change it.

| What | Value | Setting or fixed | Read from |
|---|---|---|---|
| Health checks run | every 300 seconds, first run 20 seconds after the server starts | Setting "Run the health checks every" (60 to 3600 seconds). The 20 seconds are fixed. | `backend/features/aiops/settings.js`, `healthRecorder.js` |
| A service counts as down | after its last 2 health checks both failed | Fixed | `backend/features/aiops/detectors.js` |
| Anomaly detection looks at the results | every 60 seconds, first time 90 seconds after the server starts | Setting "Check every" (30 to 600 seconds). The 90 seconds are fixed. | `backend/features/aiops/settings.js`, `engine.js` |
| Visitor path check runs | every 300 seconds, first run 60 seconds after the server starts, 5 seconds for each step | Setting "Check the visitor path every" (60 to 3600 seconds). The other two are fixed. | `backend/features/aiops/settings.js`, `backend/features/maintenance/runner.js`, `probes.js` |
| A visitor path step counts as a fault | Normal: 2 failed checks in a row that are at least 60 seconds apart. Very high: the first failed check. | Setting: the sensitivity of "Visitor path check" (default Normal) | `backend/features/maintenance/detector.js` |
| The schedule starts a stopped kiosk server | looks once a minute, and not within 5 minutes of the last start attempt, and not in the first 90 seconds after the admin server started | Fixed. Only in Automatic mode, while a policy is in force, with `KIOSK_AUTOMATION` on. | `backend/features/serverControl/scheduler.js`, `control.js` |
| A start waits for the kiosk server to answer | up to 30 seconds | Fixed | `backend/features/serverControl/control.js` |
| The fix waits for an approval in the mode "Ask, then automatic" | 5 minutes | Setting ""Ask, then automatic" waits for an approval for" (1 to 60 minutes) | `backend/features/aiops/settings.js` |
| The fix runs by itself | at most 2 times for one incident, 10 minutes apart, and never within 5 minutes of a kiosk start | Fixed | `backend/features/aiops/fixes.js` |
| A fix is checked afterwards | 3 looks, 20 seconds apart | Fixed | `backend/features/aiops/verifyFix.js` |
| An incident closes by itself | after 10 minutes of normal results | Setting "Close an incident once it has been normal for" (1 to 120 minutes) | `backend/features/aiops/settings.js` |
| The tablet page shows "The kiosk is offline" | after 30 seconds without an answer. It asks every 10 seconds, and every 3 seconds while it waits. | Fixed | `frontend/feedback/js/heartbeat.js` |
| A tablet reports that it is alive | every 60 seconds | Fixed | `frontend/feedback/js/heartbeat.js` |
| System Health shows a tablet as Offline | after 3 minutes without a report | Setting "Offline after" (2 to 30 minutes) | `backend/features/health/settings.js` |
| A named tablet opens an incident | after 10 quiet minutes at Normal. Very low 30, Low 20, High 5, Very high 3. | Setting: the sensitivity of "Named tablets offline" (default Normal) | `backend/features/aiops/detectors.js` |
| The live twin shows "No screen since" for a wall | 3 minutes after the wall screen last asked. A wall screen asks at least every 2 minutes. | Fixed | `frontend/admin/js/maintenanceTwinPlan.js`, `backend/features/trace/wallWatch.js` |
| A database outage counts | at least 2 failed checks, and still down 5 minutes after the server started | Fixed | `backend/features/aiops/outage.js` |

The defaults in this table are the code defaults. A fresh install starts with the same values
(`backend/config/defaults/aiops-settings.json`).

### Drill A: stop the kiosk server process

The kiosk is two server programs. The kiosk server (port 3003) serves the wall screen. The admin server (port 3000)
serves the admin page and the tablets. This drill stops only the kiosk server.

Before you start: the state is written down, nobody is using the wall screen, and the admin page is open on
"Maintenance and Diagnostics" on another device.

Steps, on the wall PC, in PowerShell 7 as the Windows user that runs the kiosk:

1. Find the process that listens on the kiosk server's port. Check that the name is `node`:

   ```powershell
   $kiosk = (Get-NetTCPConnection -LocalPort 3003 -State Listen).OwningProcess | Select-Object -First 1
   Get-Process -Id $kiosk | Select-Object Id, ProcessName, StartTime
   ```

2. Note the time with seconds and end that one process:

   ```powershell
   Get-Date -Format 'HH:mm:ss'
   Stop-Process -Id $kiosk -Force
   ```

3. Watch three places and write down the time of every change: "Maintenance and Diagnostics", the "Kiosk server
   (:3003)" card on "System Health", and the History drawer on "Operating Hours".

What should show, by the state you wrote down:

- Automatic mode, a policy in force, `KIOSK_AUTOMATION` on. The schedule finds the kiosk server not reachable at
  its next look, which comes once a minute, and starts it. The start waits up to 30 seconds for an answer. So the
  kiosk server should be back about 1 to 2 minutes after step 2. If the kiosk was started less than 5 minutes
  before step 2, it takes up to about 6 minutes. An incident "Kiosk server down" will most likely not open, because
  that needs 2 failed health checks in a row and the checks are 5 minutes apart.
- Manual mode, or `KIOSK_AUTOMATION` set to `off` or `dry-run`. Nothing starts the kiosk server on a schedule.
  With `dry-run` in Automatic mode and a policy in force, the schedule still writes down a start and the server
  terminal prints "Automation [dry run] start: ...", but it starts nothing
  (`backend/features/serverControl/scheduler.js`). Do not read that line as a start.
  "System Health" shows the kiosk server card as "Not reachable" the next time it checks. After 2 failed health
  checks the incident "Kiosk server down" opens, marked critical. With the default 300 seconds, that is between
  about 5 and 11 minutes after step 2. The incident says "The wall screen on the server PC cannot load its pages."
  (`frontend/admin/js/maintenanceIncidents.js`).
- `startAll.js` does not start the kiosk server again by itself in either state. It only does that for the admin
  server, and for a kiosk server that ended before it ever answered (`startAll.js`, `backend/core/starter.js`).

What the History drawer on "Operating Hours" should show, in both states: the admin server asks the kiosk server
once a minute and writes down a change (`KIOSK_WATCH_MS` in `backend/features/serverControl/runLog.js`). So within
about a minute of step 2 a line "Kiosk server not answering" appears, and a line "Kiosk server answers again" once
it is back (`frontend/admin/js/historyLines.js`). In the first state the schedule adds a line "Starting the kiosk"
that names the policy and says the kiosk server is not reachable, and then "Kiosk started" or "Kiosk start failed"
(`backend/features/serverControl/scheduler.js`). In Manual mode the schedule writes no line. A start with the "Start
kiosk" button writes its own line with the name of the admin who pressed it (`docs/features/serverControl.md`).

Which recovery the kiosk may do by itself today:

- The start by the schedule, in the first state above.
- The fix "Start the kiosk server" on the incident. In the mode "Ask first", which is the default, nothing runs
  until a System Admin presses "Approve and start" on the incident. In the modes "Ask, then automatic" and
  "Automatic" the fix may run by itself, but only while "Offer fixes on incidents" is on, `KIOSK_AUTOMATION` is on,
  the incident is open and not acknowledged, and no policy keeps the kiosk closed
  (`backend/features/aiops/fixes.js`, `engine.js`). With `KIOSK_AUTOMATION` set to `dry-run` the fix is only recorded.
  An approval by hand always runs.
- Nothing else. Do not change a mode to see more.

Undo by hand, in this order of preference:

1. If the incident is open: "Approve and start" on the incident. This also tests the fix.
2. In Manual mode: the "Start kiosk" button on "Operating Hours".
3. If neither brings it back: stop the kiosk with Ctrl+C in its window and start it with
   `C:\RPXperienceKiosk\app\start-kiosk.cmd`.

After the undo, check that the kiosk server listens again and that the wall screen shows the tree:

```powershell
(Get-NetTCPConnection -LocalPort 3003 -State Listen).OwningProcess
```

What to write down: the time of step 2, the time and the words of each change in the three places, who or what
started the kiosk server again, the lines of the incident's timeline, the time the incident closed, and whether an
email arrived.

- Pass: what showed matches the state you wrote down, the kiosk server came back by the allowed way, and the
  incident (if one opened) closed by itself after the kiosk server had been normal for the time of the setting.
- Fail: the kiosk server was started by something the state does not allow, or it did not come back after the
  undo.
- To confirm on the VM first: that the History drawer shows the lines named above for a kiosk server that was
  ended by hand, and in which order (`docs/features/serverControl.md` lists every line).

### Drill B: close the kiosk browser

There are two browsers. Do them as two drills.

B1, the wall screen browser on the wall PC:

1. Note the time and close the browser window that shows the tree.
2. Watch the live twin on "Maintenance and Diagnostics".

What should show: the wall's label reads "Screen open" at first and changes to "No screen since" with a time, 3
minutes after the wall screen last asked the kiosk server. While the kiosk is open, 10 to 12 minutes after the last load
the page says that the wall screen has not loaded its leaves, and the incident "Wall screen stopped loading its leaves"
opens (`backend/features/maintenance/wallPresence.js`). The wall must have been watched for those 10 minutes, so do not
restart a server meanwhile. Nothing opens the browser again. No code does that.

Undo: open the wall page again the way the centre opens it every morning. The label should read "Screen open"
again after the page has loaded, and the incident closes by itself about 10 minutes later.

B2, the browser on one kiosk tablet:

1. Note the time and close the browser on the tablet.
2. Watch the tablets card on "System Health" and the incidents on "Maintenance and Diagnostics".

What should show: the tablet stops reporting. "System Health" shows it as Offline after the time of "Offline after"
(default 3 minutes). If the tablet has a name, a warning incident with the tablet's name and "offline for" opens
after the quiet minutes of the sensitivity (default 10). A tablet without a name never opens an incident. If every
named tablet is quiet and there are at least 2 of them, one critical incident "All N named tablets offline" opens
instead. A quiet tablet sends no fault email, because only three kinds of fault do: the kiosk server down, a
visitor path step that is down, and the database not answering (`backend/features/aiops/faultMail.js`). A visitor
path step that is down is a critical incident at every sensitivity, and the kiosk calls that severity "Very high".

Undo: open the kiosk page on the tablet again. It reports within 60 seconds.

Which recovery the kiosk may do by itself today, for B1 and B2: none. A person has to open the browser.

What to write down: the two times, the words on the admin page, and how long each change took.

- Pass: the labels and the incident appear at the times of the table, within one checking round.
- Fail: the admin page still shows the screen or the tablet as present 15 minutes after it was closed.

### Drill C: take the tablet off the network

1. Note the time and switch the wireless network off on one kiosk tablet. Leave the kiosk page open.
2. Watch the tablet, and the same two places on the admin page as in drill B2.

What should show on the tablet (`frontend/feedback/js/heartbeat.js`): after 30 seconds without an answer the page
shows "The kiosk is offline" and "This screen comes back by itself when the kiosk is on again." The admin page shows
the same as in drill B2, because the server only sees that the tablet stopped reporting.

Which recovery the kiosk may do by itself today: the tablet page comes back by itself. While it shows the offline
screen it asks every 3 seconds and waits for 2 answers in a row. Then it takes the offline screen away and a
visitor's answers stay, because only the network was away. If the servers were started again in between, it loads
the page again instead.

Undo: switch the wireless network on again.

What to write down: the seconds until the offline screen appeared, the seconds until it went away after the
wireless network was back, and what the admin page showed in between.

- Pass: the offline screen appears after about 30 seconds and goes away by itself, and the tablet shows as online
  on "System Health" again within about a minute after that.
- Fail: the page stays on the offline screen with the wireless network back, or it has to be reloaded by hand.
- Stop and undo at once when a visitor wants to use the tablet.

### Drill D: stop the MySQL service (test VM only)

Never do this at the centre. While the database is stopped, no sign off can be saved.

Before you start:

- The kiosk on the VM has been running for more than 5 minutes, and you are signed in on the admin page, because a
  sign in needs the database.
- `kiosk-status.cmd` prints "MySQL service RPXKioskMySQL is running". If it prints "MySQL answers on port N (a
  program of this user)" instead, there is no service to stop. Do not do this drill on that install. Install the
  kiosk again with administrator rights first.

Steps:

1. Open PowerShell 7 with "Run as administrator". Note the time and stop the kiosk's own MySQL:

   ```powershell
   Get-Date -Format 'HH:mm:ss'
   sc.exe stop RPXKioskMySQL
   ```

2. Watch "System Health" and "Maintenance and Diagnostics" for 6 minutes and write down what each shows. Six
   minutes are needed so that one visitor path check falls inside the time (it runs every 300 seconds by default).
   Once a minute, also look at the service in the same PowerShell window and write down its status. It is expected
   to stay `Stopped` until step 3:

   ```powershell
   (Get-Service RPXKioskMySQL).Status
   ```

3. Note the time and start it again:

   ```powershell
   Get-Date -Format 'HH:mm:ss'
   sc.exe start RPXKioskMySQL
   ```

4. Watch for 5 more minutes.

What should show:

- While it is stopped: the "MySQL database" card on "System Health" reads "Not reachable"
  (`backend/features/health/checks.js`). After the next visitor path check, the "Database" part of the map on
  "Maintenance and Diagnostics" should read "No answer" (`frontend/admin/js/maintenanceVerdict.js`). No incident
  appears yet, because an incident is saved in the database. The failed checks are counted in memory and in a small
  file instead (`backend/features/aiops/outage.js`).
- After it is back: at the next check that reaches the database, one incident is written that is already over. Its
  title has the form "Database down for N minutes", or "Database down (last failed check <time>)" when the end of
  the outage is not known, and it is marked critical and resolved (`backend/features/aiops/incidents.js`). It is only written when at least 2 checks failed.
- With "Email every admin about faults" on: one email with the subject "Fault: Database not answering" once the
  outage counts. That is after 2 failed checks, about 1 to 2 minutes after step 1 with the default "Check every" of
  60 seconds. It goes to the list of admin addresses that the kiosk saved while the database still answered. A
  second email with a subject that starts with "Database answering again" follows about 10 minutes after the
  database answered again (`outageDown` and `outageBack` in `backend/features/aiops/faultMail.js`). Wait for that
  email before you repeat this test, or the second try may send no Fault email of its own. When you repeat it within
  an hour of that email, the last email of the second try comes an hour after the database answered again.
- To confirm on the VM: whether the two admin pages can still show these words while the database is stopped,
  because the pages themselves read from the database.

Which recovery the kiosk may do by itself today: none. No fix starts MySQL. `start-kiosk.cmd` starts MySQL only when
the kiosk itself is started.

The installer also tells Windows to start the kiosk's MySQL service again after a failure, after 5, 10 and 60
seconds (`Install-MySqlService` in `scripts/install/package/KioskMachine.ps1`). A stop with `sc.exe stop` is a
normal stop, so Windows is expected to leave the service stopped in this drill. That is how Windows handles
services and is not written in this repository's code: to confirm on the VM with the status of step 2. If the
status turns to `Running` before step 3, write down the time and treat that time as the end of the outage. This
drill does not test the new start after a real failure.

Undo: step 3. Then run `kiosk-status.cmd`. It must print "MySQL service RPXKioskMySQL is running" again.

What to write down: the two times, the status of the service at each minute of step 2, the words of both pages
while the database was stopped, whether the open admin page stayed usable (to confirm on the VM), the title and
the times of the incident, and whether N matches the minutes you measured.

- Pass: the incident appears after the database is back, and its times match your two times to within one check.
- Fail: no incident appears within 10 minutes after the database is back, or the kiosk needs a restart to reach
  the database again.

### Drill E: start the kiosk while MySQL is stopped (test VM or spare PC only)

This is what happens after a power cut when Windows is ready long before MySQL and the servers are started with
`startAll.js`. Both servers have to wait for MySQL however long it takes (`backend/core/db.js`), and everything has to
work once it is there.

The drill does not cover `start-kiosk.cmd`, the start file of an installed kiosk. That file starts MySQL itself and
waits for it for 90 seconds. When MySQL does not answer by then, it says so and starts the two servers, which go on
waiting. Only when MySQL cannot be started at all, for example because its program file is missing, does it say "The
kiosk's database did not start" and wait for a key.

Steps, in PowerShell opened with "Run as administrator":

1. Stop the kiosk with Ctrl+C. Then stop MySQL, note the time and start the two servers:

   ```powershell
   sc.exe stop RPXKioskMySQL
   Get-Date -Format 'HH:mm:ss'
   Set-Location C:\RPXperienceKiosk\app
   .\runtime\node\node.exe startAll.js
   ```

2. Wait at least 10 minutes. Load the tablet page once in that time, and try to sign in on the admin page. For a
   second try of the drill, let the PC sleep for 10 minutes instead (Start menu, Sleep) and wake it up.
3. In a second PowerShell window that was opened with "Run as administrator", note the time and start MySQL:

   ```powershell
   Get-Date -Format 'HH:mm:ss'
   sc.exe start RPXKioskMySQL
   ```

4. Touch nothing for 2 minutes. Then save one sign off on the tablet and look at the tree and at "System Health".

What should show:

- Before step 3: the window of the servers prints 3 lines "Error connecting to MySQL database" for each server and
  then "Still waiting for MySQL" about once a minute. It never prints "Process ended". The tablet says "The kiosk is
  offline" after 30 seconds, and the sign in says that the database is not answering.
- After step 3: "Connected to MySQL database" once for each server, within about 10 seconds after MySQL takes
  connections (MySQL needs some seconds for its own start, and longer after a power cut). The tablet loads its page
  again by itself and shows the questions. The sign off is saved and its leaf shows on the tree. "System Health"
  shows the MySQL card and the kiosk server card as working at the next check.

Undo: step 3. Then stop the servers with Ctrl+C and start the kiosk with `start-kiosk.cmd` as usual.

- Pass: both servers still run after step 2, and all of step 4 works without a restart of anything.
- Fail: "Process ended" for one of the two servers, a tablet page without questions 2 minutes after step 3, or
  anything that only works after a restart of the kiosk.

### Drill F: nine short tries for the card of a silent tablet

Why: when a named tablet stops reporting, the incident shows one card. It lists what the screen of the tablet can
show and what to do then (`backend/features/aiops/tabletCard.js`). The lines were played through a model of the
tablet, the Wi-Fi and the server PC, not on a real tablet. These nine tries show whether the card fits the real one.

Before the tries: give the tablet a name on "System Health", "Tablets" and wait until it shows as Online. Write down
the tablet, its browser with the version, and the address of the kiosk page. A named tablet opens an incident after
10 quiet minutes, so open "Maintenance and Diagnostics" then and use the card of that incident. "Send test incident" with
a test tablet shows the same card at once, but it says that it is a test.

For each try: do what the second column says, look at the tablet without touching it, write down what it shows, and
then do only what the card says. Try 5, 6, 8 and 9 stop every tablet of the room, and 5, 8 and 9 change the network or the
server PC. Do those only after the owner has said yes, and never while the kiosk is open to visitors.

| Try | What to do | What the card expects | How to undo it | What was seen |
|---|---|---|---|---|
| 1. The tablet is asleep | Press its power button once and wait 10 minutes. | Dark. After "switch it on" it reports again by itself. | Switch it on. | |
| 2. The tablet has no power | Switch it off completely. | Dark. After it started, its browser is not on the kiosk page, so the page has to be opened again. | Switch it on and open the kiosk page. | |
| 3. Another app is in front | Open another app and leave it open for 10 minutes. | "An error page, or anything else". Opening the kiosk page again ends it. Also write down whether the tablet stops reporting at all. | Open the kiosk page. | |
| 4. The Wi-Fi of the tablet is off | Switch it off with the kiosk page open. Then do it once more and load the page again while it is off. | First "The kiosk is offline", and it comes back by itself after joining the Wi-Fi. The second time an error page of the browser, and the page has to be opened again. | Switch the Wi-Fi on. | |
| 5. The router has no power (owner) | Take the power of the Wi-Fi router away for 10 minutes. | "The kiosk is offline", and the Wi-Fi of the kiosk is not in the list of the tablet. | Give it power again. | |
| 6. The server PC is off the network | Pull the network cable of the server PC, or switch its Wi-Fi off. | "The kiosk is offline". On the server PC itself the card sends you to the server PC first and shows no address and no code. When only the adapter of a virtual machine has an address, it says that the address is not known. | Put the cable back in. | |
| 7. The browser data is gone | Clear the data of the browser for the kiosk page, then open the page again. Do it once more with the page open on a phone too. | The page works, but the tablet counts as a new one: an entry that begins with dev- is Online and the named one goes Offline. Clearing the old name and giving it to the new entry ends it. With the phone in the list, closing the page on the tablet shows which entry is the tablet. | Give the name to the new entry. | |
| 8. The server PC has a new address (owner) | Let the router give the server PC another address. | The open page shows "The kiosk is offline" and never comes back. The page at the new address asks about the connection again, and the tablet counts as a new one. | Give the PC its old address, open the kiosk page with it on the tablet, and give the name back to the entry that is Online then. | |
| 9. The certificate is new (owner) | Run `kiosk-cert.cmd renew` on the server PC (docs/features/command-line-install.md) and restart the kiosk. | A warning of the browser. Write down its exact words, what has to be pressed to go on, and whether the open page shows "The kiosk is offline" first. | There is no way back to the old one. Go past the warning on every other tablet too. | |

What to write down for each try: what the tablet showed word for word, which line of the card you took, whether that
line ended it, and the minutes until "System Health" showed the tablet as Online.

- Pass: the line that fits the screen ends the fault, or the card leads on to "Not solved yet?" and that ends it.
- Fail: the tablet shows something that no line fits, a line cannot be done on this tablet, or the card goes round in
  circles. Write down the words on the tablet, so the line can be changed.
- Not proven: the try was not done. An empty column means that nobody has seen it.

The limit of the line about the warning: the kiosk makes its own certificate, so a browser warns about it. The card lets
staff go past the warning only after they compared the address in the bar with the address on the card. That keeps them
from a wrong page. It does not keep them from somebody on the same Wi-Fi who pretends to be the server PC at the same
address. The line stays because without it a new certificate and a new address have no way out for staff. Once the
tablets trust the certificate of the kiosk, no warning comes any more and the line can go.

### Stop conditions and record for check 4

Stop the drill and do its undo when: a visitor arrives, the admin page itself stops answering, a second incident
opens that the drill does not explain, or the undo does not bring the part back within 5 minutes. In the last case
stop the kiosk with Ctrl+C, start it with `start-kiosk.cmd` and tell the owner.

Record for every drill: the six values of the state, the time of the break and of the undo, each thing the admin
page showed with its time, what started the part again, and pass, fail or not proven. A drill with no times written
down is not proven.

## 5. Load benchmark

### What the load lab is

`npm run load:lab` (`scripts/load-lab.js`, with `lab.js`, `steady.js`, `guard.js` and `report.js` in `scripts/load-lab`) answers one
question: how many tablets can sign visitors off at the same time before the kiosk slows down or fails, and which
part slows down first.

- It starts its own copy of the two server programs from a throwaway copy of the backend in the temp folder, on
  its own ports (3190 and 3193 unless `--port` says something else).
- It then acts as a number of tablets. Each visitor is four requests: the questions, the photo, the processed
  photo and the sign off.
- Without options it runs 1, 2 and 4 tablets at once, with 10 visitors on each. `--full` goes up to 40 tablets.
  `--steps`, `--per-tablet`, `--repeat`, `--warm-up` and `--no-recovery` are explained at the top of
  `scripts/load-lab.js`.
- A tablet of the lab signs off one visitor after another without a pause. The kiosk stops a real device after 120
  saved photos and sign offs in 10 minutes, so a tablet of the lab goes on from a new address after 30 visitors
  (`addressOf` in `scripts/load-lab/lab.js`). A result says how many sign offs at the same time the kiosk can do. It does
  not say that one device may send that many.
- At the end it compares the answers the tablets got with the rows in the database: accepted sign offs without a row,
  saved twice, incomplete, or saved although the tablet was not told so. The lab ends with an error when one is lost,
  double or incomplete.
- A longer step (`--per-tablet=400`) also gives the slowest 1% (from 500 sign offs on), the first third of the step next
  to the last one, and how busy the whole PC was.
- For each step it reports how many sign offs worked and failed, the typical time of a sign off (p50), the slowest
  5% (p95), and readings of the lab's server taken every 250 milliseconds: the CPU of the server process, its
  memory, how long the server was blocked, and how many database connections were in use or waiting.
- It stops early when more than 5% of the sign offs of a step fail or the slowest 5% take longer than 30 seconds.
- A typical time needs at least 10 sign offs in a step and a slowest 5% needs at least 100. Below that no time is
  given. The terminal shows how many sign offs there were instead (`n=` and the number), and the report page says
  "too few samples" with the number (`scripts/load-lab.js`, `scripts/load-lab/report.js`).

### The same lab on GitHub

The workflow Capacity (`.github/workflows/capacity.yml`, on GitHub under Actions, "Run workflow") runs the lab on a Windows
computer of GitHub with its own MySQL and an empty test database, so no PC with a real kiosk is put under load. First it
climbs from 1 to 8 tablets and goes back to 1, then 5 tablets sign off 400 visitors each. The report stands on the summary
page of the run. It is started by hand only and never stops a merge. Its numbers describe that computer and not the kiosk PC
at the centre.

Two runs of 26 December 2026 on Windows computers of GitHub. The second one had 4 cores (AMD EPYC 7763), 16 GB of memory,
Node 22.24 and MySQL 8.4.13; the log of the first one does not name its computer. One sign off is everything a visitor sends:
the questions are loaded, a photo of 1280 by 720 is saved, then the framed photo, then the form.

| Step | Sign offs | Lost, double or incomplete | Per minute | Typical sign off | Slowest 5% took at least |
| --- | --- | --- | --- | --- | --- |
| Climb, 8 tablets | 104 of 104, twice | 0 | 675 and 673 | 0.7 s and 0.6 s | 1.0 s and 1.2 s |
| Steady, 5 tablets | 2,000 of 2,000, twice | 0 | 607 and 611 | 0.4 s in both runs | 0.8 s in both runs |

In the second steady run a typical sign off took 0.4 s in the first third and 0.4 s in the last third, so it did not get
slower over about 3 minutes. The run is too short to say anything about a whole day. The server was held up for up to 0.6 s
at a time with 5 tablets.

### The long run

The same workflow has a second kind of run for the question whether the servers or the pages grow while they stay open for
hours (`scripts/long-run.js`). It is started by filling in "long_legs", runs only on a computer of GitHub and refuses to start
anywhere else. How it works, what it measured and what it cannot tell stands in [the long run](benchmarks/long-run.md).

Its guards are those of the next section, with four differences that hold only on such a computer, where no kiosk can run:

- It uses the ports 3000 and 3003, as a kiosk does.
- The lab's servers may start the three programs they need to read the state of the PC (PowerShell, `nvidia-smi` and
  `typeperf`). Every other program is still refused, the ones that shut down the PC or plan a task among them.
- `KIOSK_AUTOMATION` is on, so the timers that run on a kiosk run there too.
- The search for faults (the incidents) is on, with the settings of a new kiosk.

### What its guards refuse

Before it starts (`refusals` in `scripts/load-lab/lab.js`), it refuses to run when:

- the port is 3000 or 3003 (the real kiosk), or outside 1024 to 65532;
- the port plus 3 is 3000 or 3003, because the lab's own kiosk server runs on the lab port plus 3. Port 2997 is
  refused for this reason;
- `DB_NAME` is missing, is `dp_kiosk_db`, or does not end in `_citest` or `_loadlab`;
- `DB_USER` is missing or the database password is empty;
- `DB_HOST` is not this PC;
- `DB_PORT` is set to anything other than 3306.

The database login is taken only from the five `DB_` values in the shell. The file `backend/.env` is not read.

While it runs, `scripts/load-lab/guard.js` is loaded into the lab's servers before any other code:

- Mail is never sent. The mail library's sender is replaced by a recorder that writes one line for each message,
  with the number of recipients and the subject, and gives back the id `load-lab-not-sent`.
- Network connections to any PC other than this one are refused, and so are connections to ports 3000 and 3003 on
  this PC.
- Starting another program from the lab's servers is refused.

The lab's servers also run with `KIOSK_AUTOMATION` off, with the Bluetooth scanner off, with the incident settings
of the copy switched off, with their own random keys, and bound to this PC only.

### How the test records are kept apart from real visitors

- They are in another database. The name rule above makes sure it is not the kiosk's own.
- Every lab visitor has a name that starts with "Load Lab" and the id of the run, and an email address at a domain
  that ends in `.invalid`. Such a domain can never receive mail.
- A sign off queues a thank you email like a real one (`backend/features/feedback/routes.js`). The recorder
  catches it, and the end of the run prints how many were recorded: "Mail recorded, not sent: N. Connections
  blocked: N".
- Photos go into the `uploads` folder of the throwaway copy, which is removed at the end
  (`backend/core/paths.js`).
- At the end, every visitor of the run is deleted again from the tables `submission_traces`, `feedback_answers`,
  `feedback` and `users`. The run prints "Clean up: N sign offs and N visitors deleted, N left." and ends with exit
  code 1 when rows are left. A run that was stopped hard is cleaned up at the start of the next run.

Three gaps were found while reading the code. They are listed again under
[Findings and open points](#findings-and-open-points):

- Nothing in the code refuses to run on the PC that runs the real kiosk. `guard.js` even expects the real kiosk on
  the same PC and only blocks its two ports. "Use a spare PC" is a rule of this page, not a guard.
- The cleanup covers the four tables above. Whether a sign off leaves rows in any other table of the test database
  was not traced: to confirm on the spare PC by counting every table before and after a run.
- The network guard checks connections that have a host and a port. A connection by a path (a named pipe on
  Windows) is not checked.

### Why it must not run on a PC that runs the real kiosk

- The real kiosk watches its own PC. Its detectors look at the CPU, the memory and the GPU of the PC
  (`backend/features/aiops/detectors.js`, floors of 60% for CPU and GPU and 80% for memory). A load test keeps the
  CPU busy, so the real kiosk can open a real incident about a busy PC. That incident would be true for the PC and
  false for the centre.
- A warning about a busy CPU sends no email (`backend/features/aiops/faultMail.js`). But if the load makes the real
  kiosk server stop answering for 2 health checks, makes a visitor path step go down (a critical incident at every
  sensitivity), or makes the database stop answering, and "Email every admin about faults" is on, every admin gets
  a real fault email.
- Real visitors would get a slow kiosk while the test runs.
- The lab only accepts MySQL on port 3306. On a PC where the real kiosk uses a MySQL on that port, the test
  database would sit in the same MySQL as the real one, apart only by its name.

### Who, where and before you start

- Who: a teammate.
- Where: a spare PC or laptop. It must not run the real kiosk and must not hold the real kiosk database.
- A development copy of this repository with its packages installed, the Node.js version named in `.nvmrc`, and
  MySQL 8.4 listening on port 3306.
- Nothing else heavy running on the PC, and the PC on mains power.

### Steps

All commands run in PowerShell 7 in the repository folder on the spare PC.

1. Create the test database once. Open the MySQL client as root (`mysql -u root -p`) and run these statements. Pick
   your own user name and a new password for `LAB_USER` and `LAB_PASSWORD`. Never use a login of the real kiosk:

   ```sql
   CREATE DATABASE kiosk_loadlab CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
   CREATE USER 'LAB_USER'@'localhost' IDENTIFIED BY 'LAB_PASSWORD';
   GRANT ALL PRIVILEGES ON kiosk_loadlab.* TO 'LAB_USER'@'localhost';
   ```

2. Put the login into the shell. The password is typed hidden. The block works in Windows PowerShell 5.1 and in
   PowerShell 7:

   ```powershell
   $env:DB_HOST = 'localhost'
   $env:DB_PORT = '3306'
   $env:DB_NAME = 'kiosk_loadlab'
   $env:DB_USER = Read-Host 'Test database user'
   $s = Read-Host -AsSecureString 'Test database password'
   $env:DB_PASSWORD = (New-Object pscredential 'x', $s).GetNetworkCredential().Password; Remove-Variable s
   ```

3. Check the name before every command that follows. This must print `kiosk_loadlab`:

   ```powershell
   $env:DB_NAME
   ```

4. Load the tables and the starting questions, then the database changes. The client asks for the password of the
   test user:

   ```powershell
   mysql -u $env:DB_USER -p kiosk_loadlab -e "source database/schema.sql"
   node database/migrate.js up
   ```

5. Run the lab three times over, so that the spread between runs can be seen:

   ```powershell
   npm run load:lab -- --repeat=3
   $LASTEXITCODE
   ```

6. Make the report from the saved results:

   ```powershell
   npm run load:lab:report
   ```

Steps 1 to 4 are to confirm on the spare PC. They follow what the CI job does (`schema.sql`, then
`node database/migrate.js up`), but were not run for this page.

Two warnings for step 4:

- `database/migrate.js` also reads the file `backend/.env` of the repository copy. A value that is set in the shell
  wins over the file, so all five values of step 2 must be set in the same PowerShell window before step 4. When
  `DB_NAME` is set nowhere, the tool falls back to the kiosk's own database name. This is why step 3 comes first.
- Do not use `tests/ci-db-setup.js` for step 4. It falls back to the kiosk's own database name in the same way.

What you should see:

- Step 5 prints one line for each step with the numbers above. It ends with three lines that start with "Clean up:",
  "Mail recorded, not sent:" and "Lab copy: removed. Result:". The last one names the result file in
  `backend/data/load-lab`. The exit code is 0.
- Step 6 writes `docs/benchmarks/load-lab.md`. It contains the sentence "These numbers describe this PC and this
  test database. They are not a capacity promise for the real kiosk."

- Pass, for the run itself: exit code 0, "0 left" in the "Clean up:" line, "Lab copy: removed", and a result file.
- Fail: exit code 1, rows left, a refusal, a line "Clean up failed:", or a "Lab copy:" line that says the copy was
  kept or not removed.
- There is no pass or fail for the numbers. The lab measures. It does not judge.

Undo and cleanup: the lab removes its own copy and its own visitors. If a run was stopped hard, run it once more:
the next run cleans up the earlier one. When the benchmark is finished, remove the test database as root with
`DROP DATABASE kiosk_loadlab;` and `DROP USER 'LAB_USER'@'localhost';`, and close the PowerShell window so the login
leaves the shell.

Stop when:

- the lab prints a refusal. Read it. Do not point the lab at another database or another port to get past it;
- "Connections blocked" is above 0. Write the number down and tell the owner, because it means the lab's servers
  tried to reach something outside the lab;
- step 3 prints anything other than `kiosk_loadlab`.

### How to report the result honestly

Write down with every result: the CPU model, the number of cores and the memory of the PC (not its name), the
MySQL version, the commit of the repository, the exact command, and how many times it was repeated. The result file
already holds the commit, whether the copy had uncommitted changes, the Node.js version, the CPU model, the number
of cores, the memory and the MySQL version (`runHeader` in `scripts/load-lab/lab.js`). Run the benchmark from a
copy with no uncommitted changes, so the commit really names the code that was measured.

- One PC and one run is one observation. It is not a capacity figure for the kiosk. Do not write "the kiosk
  supports N tablets".
- Write what was measured: "On this PC, in this run, with N tablets at once, a typical sign off took X and the
  slowest 5% took Y, from n sign offs."
- Give n with every time. Where the report says "too few samples", report no time at all.
- When the runs of `--repeat=3` differ, give all three numbers, not the best one.
- Say what the lab is not. The tablets are requests from the same PC, so the lab's servers and its tablets share
  one CPU. The result file says so itself. There is no wireless network, no real browser and no camera. The test
  database is almost empty, while the real one holds every visitor so far.
- A step that stopped early is a result too. Report at which number of tablets it stopped and which rule stopped
  it.
- Read the report file before you share it or commit it. It must hold no computer name and no user name. Whether
  it is committed is the owner's decision.

## Needs a teammate

Two things on this page depend on code that belongs to a teammate. Only the owner of a file changes it. Each entry
says what the code already has, what is still missing, and why it matters for the checks.

### Sleep and wake of the wall PC in off hours (Ryan, Role 4)

- What the main branch has today. Only the main branch was read for this entry, so work that is not merged yet is
  not counted. In off hours the kiosk page shows its closed screen and both servers keep running. The
  header of `backend/features/serverControl/scheduler.js` says that putting the PC to sleep and waking it again is
  the system level hibernation scheduling of Role 4. The times for it are already worked out: `wakeTimes` in
  `backend/features/serverControl/policies.js` returns when Windows should wake the PC, a few minutes before each
  switch to on hours, and `status` in the same file gives the current state and the next switches.
  `onSchedulesChanged` in `backend/features/serverControl/control.js` can tell other code that the policies were
  saved. `hibernateNow` in the same file hibernates the PC with `hibernate.bat`, and it only runs when an admin
  presses the button that stops the kiosk and hibernates the PC.
- What is missing on the main branch. Nothing calls `wakeTimes` and nothing listens to `onSchedulesChanged`. The
  Operating Hours policies do not hibernate the PC when off hours begin, and no code sets a Windows wake timer for
  the next on hours. The installer leaves the power settings alone on purpose (see "Hibernate and wake timers" in
  [the installer document](features/command-line-install.md)).
- The one scheduled task that the package can make is the automatic update, and only when someone switches it on
  (`scripts/install/package/app/auto-update.ps1`). It runs once a day at the time that was given when it was
  switched on, and the installer document says to pick a time after the centre closes. Its settings do not wake
  the PC, and the installer document says that a missed run is skipped. So a PC that hibernates in off hours would
  not run the automatic update, unless the system level part wakes it for that time.
- Why it matters here. No check on this page can prove that the wall PC sleeps in off hours and is awake again
  before the centre opens, because that part is not on the main branch. The drills of check 4 are written for a PC
  that stays awake. When the system level part is built, it needs its own drill on the real wall PC, and part A of
  check 3 needs a step that checks what the installer sets up for it.
- What to ask Ryan: nothing about the times, because the two functions above already give them. Only when the
  system level part is planned and how it treats the time of the automatic update, so that the new drill can be
  written with it.

### The tree preview on the admin page (Ryan and Wei Jie)

- What the code does. The admin page loads `frontend/admin/js/wall-editor.js` on every page load. As soon as the
  page is ready, it reads the saved wall layout and mounts every item of it, whichever section of the admin page is
  open. A tree item is mounted by `mount` in `frontend/tree/composition.js` as a frame that loads the whole tree
  page (`/tree/?tile=tree`). When no layout was saved, one tree item that fills the wall is mounted.
- The tree page (`frontend/tree/tree.js`) gives each new leaf a place by trying up to 900 random spots
  (`findRandomPositionInLeavesMask`), and up to 500 more when none of them fits (`findRandomPositionInOval`). Each
  try compares the spot with every leaf that is already placed (`leafOverlapAt`). So the work for one leaf grows with
  the number of leaves on the tree.
- How many leaves it draws. The tree keeps as many leaves as its leaf setting says (`leafFallThreshold`, 15 unless
  the tree settings say otherwise), and the older leaves fall away. The tree page remembers in the browser's own
  storage how many old leaves have already fallen (`getClearedLeafOverflow` and `setClearedLeafOverflow`). A browser
  with no stored count starts with the kept leaves only. A browser with a stored count first draws every visitor of
  the tree's data that came after that count, and then lets the extra leaves fall (`getLeafCycleState`). The new
  count is saved only when the fall has finished. So an admin browser that last showed the tree a long time ago can
  draw far more leaves than the leaf setting on the next load of the admin page.
- Why it matters here. Every check on this page reads its result from the admin page. A tree preview that takes
  long to draw makes the admin page slow to load, and a time that is written down in check 4 would then be later
  than the event.
- What is still open. How long the preview takes was not measured for this page, and whether the stored count is
  what makes it slow is not proven. It can only be measured where two things are true: the database holds far more
  visitors of this year than the leaf setting, and the browser last loaded the admin page before many of those
  visitors signed off. The test VM does not have that: check 3 ends with the uninstall, and a kiosk that was just
  installed has not had weeks of visitors. The admin PC at the centre can have it, on the first load of the admin
  page after days in which many visitors signed off.
- How to measure it there. The owner does it, outside visitor hours. It only needs a normal sign in and a page
  load. On that first load, write down how long it takes until the page can be used. This can be measured once
  only, because the load saves a new count when the leaves have fallen. Then open a private window, which starts
  with no stored count, sign in and write down the same time. Record with the two times how many visitors signed
  off since the admin page was last open. A much longer time in the normal window points to the stored count. If
  the browser was used the day before, or few visitors came since, both loads draw about the same leaves: write
  "not proven", not "no difference". Give the record to Ryan and Wei Jie. Do not change any of the three files.
- What to ask the two owners, and only if a measured time is long: Ryan, whether the preview can be mounted when
  its own section is opened and not on every page load. Wei Jie, whether a browser with an old stored count has to
  draw every leaf it missed, or can start from the current tree the way a browser with no stored count does.

## Findings and open points

These points were found while reading the code for this page. None of them was fixed here. Each one names the file
it was read from.

Secrets:

- Two tracked files show logins to anyone who reads the repository. See the end of
  [Why this is needed](#why-this-is-needed).
- Every backup folder that an update makes in `data\backups` holds a copy of the settings file (`env.txt`) and of
  `backend\data`, so it holds the kiosk's keys and its mail login (`Install-Update` in
  `scripts/install/package/Install-Kiosk.ps1`). After check 1, the older backup folders still hold the old values.
  An update deletes such a folder when it is older than 90 days or when five newer ones exist. The owner can delete
  it earlier by hand.
- A fresh install that was stopped half way keeps its database login in `data\install-state.json` until the next
  run of `install.cmd` finishes it (`Repair-Leftovers` in `scripts/install/package/Install-Kiosk.ps1`).

Installer:

- After a hard stop during the database changes of an update, the next run puts the older build back and loads the
  database backup of that update again (`Repair-Leftovers` and `Undo-Update` in
  `scripts/install/package/Install-Kiosk.ps1`, part D of check 3). It saves the present database first. When visitors
  saved something after the backup was made, it does not load the backup and stops, because a person has to decide
  which of the two counts. An older installer did not write the note `data\update-unfinished.json`. An update that it
  began is not undone: the next run only says that its database changes may be half done and where the backup is.
- The backup of an update is made before the database changes. The newer build is therefore not a valid reader of
  it, which is why part C of check 2 is only done right after a put back.
- The offline package has its own Node.js but no npm. Every instruction that starts with `npm run` cannot be
  followed on an installed kiosk. That includes the message the kiosk prints when a key rotation did not finish
  (step C of check 1 gives the command that works there).
- When the database does not answer, "System Health" names the MySQL service of this kiosk only when a read only lookup
  has proven it: the service whose `mysqld.exe` listens on the port the kiosk connects to, while the kiosk's own database
  check is good before and after the lookup (`backend/features/health/mysqlService.js`, started by
  `backend/features/health/checks.js`). The answer is kept in memory, and no lookup starts while the database does not
  answer. Only an admin who was already signed in can read the hint then, because a sign in needs the database, also
  after a restart of the admin server. The lookup has only been run on a development PC, where it proved `MySQL84`. It
  has not been run on an installed kiosk yet, neither with the service `RPXKioskMySQL` nor on an install without
  administrator rights.
- `install.cmd -Check` of the package does not show the value of `KIOSK_AUTOMATION`. Only
  `scripts\install\setup.js check` does.
- `database/migrate.js` and `tests/ci-db-setup.js` fall back to the kiosk's own database name when `DB_NAME` is not
  set. A command that was meant for a test database can then reach the real one.

Device recovery:

- With "Email every admin about faults" on, a drill sends real emails to every active admin.
- A closed wall browser opens an incident after 10 to 12 minutes while the kiosk is open, but nothing opens it again
  (drill B1). Nothing can tell whether the monitor of the wall is on.
- Nothing of the card of a silent tablet was seen on a real tablet yet (drill F).
- When the server PC is on no network, other places still show a code that leads nowhere. The start page of a kiosk
  screen on that PC and its previews on the admin page show a code for `https://localhost:3000/feedback`, for an address that
  Windows made up (169.254), or for the adapter of a virtual machine. A phone that scans it opens nothing. They ask for
  a new code every 25 seconds, so the right one comes back with the network. A page that gets no answer keeps the
  code it had. Not repaired: the start page is not part of the card.
- A PC with two networks has two addresses, and the kiosk hands out one of them. Set `SERVER_IP` in `backend/.env` when it is
  the wrong one for the tablets. An adapter that is on but has only an address that Windows made up can be picked before
  the real one. The card then shows no address, and the other places show the wrong one.
- No fix of the kiosk starts its own MySQL. After a normal stop of the service, a person has to start it (drill D).
  Windows is set to start the service again only when the MySQL program ended by itself, and no drill on this page
  tests that (`Install-MySqlService` in `scripts/install/package/KioskMachine.ps1`).
- An install without administrator rights has no MySQL service. MySQL then runs as a hidden program of the Windows
  user, so drill D cannot be done on it and Windows does not start that program again after a crash.

Load benchmark:

- `docs/benchmarks/load-lab.md` does not exist yet. The two recorded runs of the load lab were on computers of GitHub
  ([The same lab on GitHub](#the-same-lab-on-github)), and so were [the long runs](benchmarks/long-run.md). No result of a
  PC like the one at the centre is recorded.
- The three gaps listed under
  [How the test records are kept apart from real visitors](#how-the-test-records-are-kept-apart-from-real-visitors).
- The lab only accepts MySQL on port 3306, so it cannot use the MySQL of an installed kiosk, which listens on
  another port.

To confirm on the VM, on the spare PC or at the centre, collected from the checks above:

- Check 1: the two commands for an installed kiosk in steps B and C, which use the package's own Node.js.
- Check 2: what the drill database holds before the backup is loaded, and all of part C.
- Check 3: the five points that CI does not cover (part A), the names and the place of the two settings files
  (part B), what the next run does after a power cut (part D), and whether the install folder is gone after an
  uninstall with `-RemoveData` (part E).
- Check 4: the order of the History lines (drill A), what the admin pages can show while the database is stopped,
  and that the MySQL service stays stopped after a normal stop (drill D).
- Check 5: steps 1 to 4, and whether a sign off leaves rows in a table that the cleanup does not cover.
- At the centre, not on the VM: the time the admin page needs to load with the tree preview (see
  [Needs a teammate](#needs-a-teammate)).
