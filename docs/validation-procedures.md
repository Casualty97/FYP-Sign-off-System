# Validation procedures

**Owner:** Role 3, Jun Kai

This page holds five checks that cannot be proven on a development PC. Each one needs something a development PC
does not have: the owner's own sign ins, the team's test VM, the real devices at the centre, or a spare PC.

Read these three points before you use the page:

- Nothing on this page has been run yet. The table below says "not run yet" for every check. Change a status only
  after the check was done and its record was written.
- The commands were written from the code and have not been run. Try every command on the team's test VM before you
  rely on it. Where a behaviour could not be read from the code, the text says "to confirm on the VM".
- Every fact about the kiosk names the file it was read from, so you can open that file and check it.

## The five checks

| # | Check | Who must do it | What it needs | Status |
|---|---|---|---|---|
| 1 | [Credential rotation](#1-credential-rotation) | The owner, with the owner's own sign ins. Nobody else. | The mail provider account, the MySQL root login, a closed centre, a backup made the same day | not run yet |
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
   step changes one line of the settings file, the step says exactly how.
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
  MySQL (the Windows service `RPXKioskMySQL`) keeps running.
- Start: run `C:\RPXperienceKiosk\app\start-kiosk.cmd`.
- Look: run `C:\RPXperienceKiosk\app\kiosk-status.cmd`. It changes nothing
  (`scripts/install/package/Show-KioskStatus.ps1`). It prints the build, whether the MySQL service is running and
  on which port, and either "the kiosk servers run" with the address of the admin page, or "the kiosk servers are
  not running".

On a development copy of the repository: stop with Ctrl+C in the terminal that runs `node startAll.js`, and start
with `node startAll.js` in the repository folder.

## 1. Credential rotation

### Why this is needed

The settings file `backend/.env` was tracked in this public repository in the past. It was removed from the tree
later, but every clone and the history still hold it. Every login and key that the old file held counts as known to
anyone, until that login or key is changed where it is issued.

- The history is not rewritten. The repository is public and was already cloned, so a rewrite would not take the
  values back, and it would break every teammate's clone. Changing each value is the real fix.
- Nothing has been rotated yet.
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

### Step A: the mail account app password

Who and where: the owner, first on the mail provider's website, then on the admin page of the kiosk.

1. On the mail provider's account page, open the security settings and the list of app passwords. Delete the old
   app password of the kiosk. Deleting it is what makes the exposed one useless.
2. Create a new app password there.
3. On the admin page open "Mail Account" (System Admins only). Type the new app password and press "Save". The
   password goes in through this page only. Never put it into `backend/config/defaults/emailConfig.json`, because
   that file is tracked.
4. Press "Check again". The status must read "Connected: the kiosk can send email".
5. Press "Send test" and check that the test email arrives.
6. Stop the kiosk and start it again. `docs/features/email.md` says that only the admin server loads the new login
   at once and that the kiosk server keeps the old one until it restarts.
7. Open "Mail Account" again and check that the status still reads "Connected: the kiosk can send email".

Check without showing the value: the status text, the test email, and the time of the save. This prints a time and
no content:

```powershell
(Get-Item backend\data\emailConfig.json).LastWriteTime
```

- Pass: the status reads "Connected" after the restart, the test email arrived, and the old app password is gone
  from the provider's list.
- Fail: the status reads "The kiosk cannot send email".
- Undo: there is no way back to the old app password and none is wanted. If the new one does not work, create
  another one and save it again.
- Stop when the status still reads "The kiosk cannot send email" after a second new app password.

### Step B: the database login of the kiosk

First decide whether this step is needed on this PC:

- A kiosk installed with `install.cmd` got its own random database password and its own random MySQL root password
  on that PC (`Initialize-MySqlData` in `scripts/install/package/KioskCommon.ps1`). Those two were never in the
  repository. Rotate them only if the owner decides to.
- A kiosk that runs from a copy of the repository with a MySQL of the PC uses the login in its own `backend/.env`.
  If that login is the one from the old tracked file, or the one shown in `docs/START_HERE.md`, it is public and
  must be changed. The start of the kiosk also warns when no password is set at all: "DB_PASSWORD is not set in
  backend/.env, so the database password is the built-in one from backend/core/db.js, which anyone with the code can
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
7. Open `backend\.env` in Notepad, replace the value after `DB_PASSWORD=` with the new password, save and close.
   Nobody else may see the screen while the file is open.
8. Check the login without showing it. Both commands print no value:

   ```powershell
   (Select-String -Path backend\.env -Pattern '^DB_PASSWORD=.{24,}$').Count
   npm run doctor
   ```

   The first prints `1`. The second (`scripts/install/setup.js`, the part named `check`) prints a line of the form
   `database <name>: N tables, N admin account(s)`. That line only appears when the new login works.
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
  not be empty and must be less than 24 hours old. The tool accepts a file made by `export-data.cmd`, a mysqldump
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
  the kiosk and run npm run db:rotate-key again to finish it." (`backend/core/keyRotation.js`).
- The tool never prints a key. It prints fingerprints of 16 characters.
- Visitor archives that were written before the rotation keep the old key. The old key file must be kept with them.

Before you start: step B is done and the kiosk was started once with the new login. The kiosk is stopped now. MySQL
is running. No update is running and none is due in the next hour (see "Automatic updates on centre PCs" in
[command-line-install.md](features/command-line-install.md#automatic-updates-on-centre-pcs)).

The commands below are for a development copy. On an installed kiosk, replace `npm run db:rotate-key --` with
`.\runtime\node\node.exe database\rotate-encryption-key.js` (the package holds the `database` folder and its own
`node.exe`, but no npm: `scripts/install/build-package.js`). To confirm on the VM.

1. Open a new PowerShell 7 window in the app folder. Check that the shell has none of the six names. This must print
   nothing:

   ```powershell
   'ENCRYPTION_KEY', 'DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME' | Where-Object { Test-Path "Env:$_" }
   ```

2. Make the backup, today. On an installed kiosk run `C:\RPXperienceKiosk\app\export-data.cmd`. It asks for a
   passphrase and writes one file to the Desktop (`scripts/install/package/Export-KioskData.ps1`). On a development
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
   "A key rotation did not finish" message. About 15 seconds after the start, and then every 10 minutes, the kiosk
   tries the key on the 20 newest stored emails (`backend/core/keyCheck.js`). It must not print a line that starts
   with "None of the" or that says some of the newest stored visitor emails do not open. The database card on the
   System Health page shows the same check.
8. Run `npm run doctor`. Its settings line must say `ENCRYPTION_KEY set`.

- Pass: step 6 shows the new fingerprint with 0 values that open with neither key, and step 7 shows no key warning
  for at least 10 minutes.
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
and is shared by both servers. Changing the secret signs every admin out. The password reset links use the same
value, so a reset link that was sent before the change stops working.

1. Stop the kiosk.
2. Find out where the secret comes from. This prints `1` when the settings file has a value and `0` when it has
   none:

   ```powershell
   (Select-String -Path backend\.env -Pattern '^SESSION_SECRET=.').Count
   ```

3. If it printed `1`, put a new random value into the settings file. This makes 64 random characters, the same form
   the installer uses (`scripts/install/setup.js`), and prints nothing:

   ```powershell
   $new = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLower()
   (Get-Content backend\.env) -replace '^SESSION_SECRET=.*$', "SESSION_SECRET=$new" | Set-Content backend\.env
   Remove-Variable new
   ```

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

- Pass: step 6 and step 7 show what they say.
- Fail: an admin page from before the change still works without a new sign in.
- Undo: none is needed. A new secret only ends sign ins. If the kiosk does not start, run step 3 again.
- Stop when the start prints "Could not save a session secret".

### Step E: every other key of the old file

For each name of the list from "Before you start" that is not covered by steps A to D:

1. Sign in to the service that issued the key and delete or revoke the old key there.
2. Create a new key only if the kiosk uses that feature. The AI features start switched off
   (`backend/features/aiSettings/store.js`), so a key of an online AI service can stay empty until someone needs it.
3. If a new key is needed, the owner types it into `backend\.env` in Notepad and restarts the kiosk.
4. Check without showing the value. Put the name in place of `NAME`. It prints `1` when a value is set and `0` when
   the setting is empty:

   ```powershell
   (Select-String -Path backend\.env -Pattern '^NAME=.').Count
   ```

- Pass: the service shows the old key as deleted or revoked.
- Undo: none. A revoked key cannot come back.

### What to record for check 1

For each step: the date and time, who did it, the status text or the printed counts, and the fingerprints from step
C. For step E, the name of each setting and "revoked". Never the values.

## 2. Backup restore drill

### What the update backs up

From the code (`scripts/install/package/Install-Kiosk.ps1` and `KioskCommon.ps1`):

- Every update first stops the kiosk and makes a folder `data\backups\<yyyyMMdd-HHmmss>-build<N>`. `N` is the build
  that was installed before the update. The newest five folders are kept.
- The folder holds three things: `database.sql` (a mysqldump of the kiosk's database, made by
  `Backup-KioskDatabase`), `env.txt` (a copy of `backend\.env`) and `backend-data` (a copy of `backend\data` without
  its `archives` folder).
- When a later step of the update fails, the update puts the previous build back. It loads `database.sql` back only
  when the database changes of the new build had started and the list of applied migrations is different. It then
  says "the database is back as it was before the update (from the backup)". Otherwise it says "the database was
  not changed".
- Loading back (`Restore-KioskDatabase`) drops the kiosk's database, creates it again and runs `database.sql`.

So a backup folder holds secrets: `env.txt` and `backend-data` hold the keys and the mail login. Never open them,
never copy a backup folder to another PC and never upload one.

The update itself restores over the live database. This drill never does that. It loads `database.sql` into a
second database with another name, counts, and removes that second database again.

### Who, where and what you need

- Who: the owner, or a teammate the owner has signed in. The Windows account must be an administrator, because
  only administrators can read the MySQL root password file (`mysql-data\kiosk-root-password.txt`).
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
   [IO.File]::WriteAllText($cnf, "[client]`r`nuser=root`r`npassword=`"$pw`"`r`nhost=localhost`r`nport=$port`r`n", [Text.Encoding]::ASCII)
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

1. Open PowerShell 7 with "Run as administrator" and set the names:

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

1. Stop the kiosk.
2. Let the kiosk's own database user use the drill database. The name of the user is read from the settings file
   into a variable and is not shown:

   ```powershell
   $envFile = Join-Path $root 'app\backend\.env'
   $dbUser  = ((Get-Content $envFile) -match '^DB_USER=')[0] -replace '^DB_USER=', ''
   if (-not $dbUser) { throw 'DB_USER was not found. Stop here and do the cleanup.' }
   $hosts   = & $mysql "--defaults-extra-file=$cnf" -N -B -e "SELECT host FROM mysql.user WHERE user = '$dbUser'"
   foreach ($h in $hosts) { & $mysql "--defaults-extra-file=$cnf" -e "GRANT ALL PRIVILEGES ON $drill.* TO '$dbUser'@'$h'" }
   ```

3. Keep a copy of the settings file and change only the database name. The last line must print `1`. If it prints
   `0`, do the undo below and stop:

   ```powershell
   Copy-Item -LiteralPath $envFile -Destination "$envFile.before-drill"
   (Get-Content $envFile) -replace '^DB_NAME=.*$', "DB_NAME=$drill" | Set-Content $envFile
   (Select-String -Path $envFile -Pattern "^DB_NAME=$drill$").Count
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

Undo of part C, always, also after a stop:

```powershell
# stop the kiosk first: Ctrl+C in its window
Move-Item -LiteralPath "$envFile.before-drill" -Destination $envFile -Force
(Select-String -Path $envFile -Pattern '^DB_NAME=dp_kiosk_db$').Count
foreach ($h in $hosts) { & $mysql "--defaults-extra-file=$cnf" -e "REVOKE ALL PRIVILEGES ON $drill.* FROM '$dbUser'@'$h'" }
```

The count must print `1`.

- Pass: step 4 names the drill database with the right number of tables, the two pages load, and no key warning
  appears.
- Fail: the check cannot read the database, a page shows an error, or the key warning appears.

### Cleanup, always

Do this after part B, after part C and after every stop.

```powershell
& $mysql "--defaults-extra-file=$cnf" -e "DROP DATABASE dp_kiosk_db_restoredrill"
& $mysql "--defaults-extra-file=$cnf" -N -B -e "SELECT COUNT(*) FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = 'dp_kiosk_db_restoredrill'"
Show-Counts 'dp_kiosk_db'
Remove-Item -LiteralPath $cnf -Force
Test-Path $cnf
```

You should see `0` for the drill database, the same eight numbers for the kiosk's database as in step 5 of part B,
and `False` for the client file. Then start the kiosk and run `kiosk-status.cmd`. It must say that the kiosk
servers run.

### Stop conditions and record for check 2

Stop, do the cleanup and tell the owner when:

- the dump check of part B step 2 does not print `0`;
- the drill name is not free and the cleanup does not free it;
- any command names `dp_kiosk_db` where this page names the drill database;
- the kiosk's own counts at the cleanup differ from step 5 of part B.

Record: the name of the backup folder, the size of `database.sql`, the eight baseline numbers and their time, the
eight drill numbers, the result of part C or the reason it was not done, and the result of the cleanup.
