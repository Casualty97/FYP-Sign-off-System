# Command line install, update and uninstall (offline package)

Owner: Role 3, Jun Kai. Task sheet point 5. Built 26 Nov 2026 in place of the setup.exe plan: the supervisor wants
installing and uninstalling done from the command line only.

The kiosk is installed from one offline package, a zip that carries everything: the kiosk code, its packages built
for 64 bit Windows, its own Node.js and its own MySQL 8.4. A fresh Windows 10 (1809 or newer) or Windows 11 PC needs
nothing else; PowerShell, curl.exe and tar.exe are part of Windows. A Node.js or MySQL already on the PC is never
used or changed: the kiosk's MySQL listens on its own port (3307) and only on this PC (127.0.0.1).

The older scripts in the project folder (`install.cmd` at the top of the repo, `docs/features/install.md`) stay for
developers who run the kiosk from a git checkout with their own Node.js and MySQL.

## In short

| Command | What happens |
|---|---|
| `install.cmd` in the unzipped package | asks the questions, then installs; on an installed PC it updates and keeps all data |
| `install.cmd -Role WallPC -NonInteractive -AdminPasswordFile pw.txt` | the same without questions |
| one line in PowerShell (below) | downloads the same zip, checks it and runs the same `install.cmd` |
| `install.cmd -Check` | only the checks before installing |
| `install.cmd -DryRun` | prints every step it would take |
| `C:\RPXperienceKiosk\app\update.cmd` | downloads the newest package and updates |
| `C:\RPXperienceKiosk\app\uninstall.cmd` | removes the kiosk, keeps the visitor data |
| `uninstall.cmd -RemoveData` | also deletes the visitor data (you type DELETE) |
| `export-data.cmd`, then `install.cmd -ImportData <file>` | moves the data to a new PC |

The one line (PowerShell):

```
curl.exe -fsSLo "$env:TEMP\get-kiosk.ps1" https://github.com/Casualty97/FYP-Sign-off-System/releases/latest/download/get-kiosk.ps1; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\get-kiosk.ps1"
```

`get-kiosk.ps1 -From <address or file>` takes any other source: a SharePoint or OneDrive download link, another web
server, a zip on a USB stick or an unzipped package folder. So the kiosk can still be installed when nobody can
reach the GitHub repo.

## What is in the package

`rp-xperience-kiosk-windows-x64.zip` holds one folder:

| Part | What it is |
|---|---|
| `install.cmd`, `update.cmd`, `uninstall.cmd`, `export-data.cmd` | the commands; each runs a PowerShell script from `installer\` for that one run (`-ExecutionPolicy Bypass`) |
| `README.txt` | short instructions and every option |
| `version.json` | build number (number of commits on main), commit, Node.js, MySQL, Python and bleak versions, the database changes it knows |
| `checksums.sha256` | the SHA256 of every file; `install.cmd` checks them before it changes anything |
| `payload\app.zip` | the kiosk: `backend`, `frontend`, `database`, `assets`, `scripts\install`, `node_modules` (built with `npm ci --omit=dev` on Windows, so bcrypt and sharp are ready), `runtime\node\node.exe`, and `runtime\python` (Python with bleak for the Bluetooth asset scanner) |
| `payload\mysql.zip` | MySQL 8.4 from Oracle's zip that needs no installer (server, client tools, plugins, messages; no headers or docs) |
| `installer\` | the PowerShell scripts (also inside `app.zip`, so the installed copy has them) |

Never in the package (the build stops if one gets in): `backend\.env`, `backend\certs`, `backend\data`,
`backend\cache`, `backend\config\defaults\emailConfig.json`, `uploads`, logs, keys, tests, docs and git history.
The installer makes a fresh `backend\.env` with new random keys and passwords on every PC.

The Visual C++ runtime DLLs sit next to `mysqld.exe` and next to the AI runtime (onnxruntime). A fresh PC does not
have them, and without them MySQL and the local sentiment model would not start. The build reads the import table
of every `.exe`, `.dll`, `.node` and `.pyd` file (`scripts/install/pe-imports.js`) and stops if a DLL is neither in
the package nor part of Windows.

## Python for the Bluetooth asset scanner

Ryan's asset scanner (`backend/features/assets/scanner.py`) is a Python program that needs the bleak library. A
kiosk PC has no Python, so the package brings its own in `runtime\python`:

- **What:** the embeddable Python 3.13 for Windows from python.org (a zip that needs no installer), with bleak and
  the ten packages bleak needs on Windows unpacked into `Lib\site-packages`. A wheel is a zip, so the build needs no
  pip and no Python. `python313._pth` lists that folder, which also makes this Python ignore every other Python on
  the PC.
- **Pinned:** `scripts/install/runtime.js` holds the Python version and the sha256 of every download. The build
  stops when a download does not match, and when `backend/features/assets/requirements.txt` asks for a package or
  a version that is not pinned. The winrt packages stay on 3.2.1, the ones bleak 2.1.1 was made for.
- **Checked:** the build runs the packed Python once. It loads every module `scanner.py` imports, and the Windows
  Bluetooth parts that bleak only loads when a scan starts.
- **Installed:** `install.cmd` writes `BLUETOOTH_PYTHON` (the packed `python.exe`) into `backend\.env`, and
  `BLUETOOTH_SCANNER=on` on a Wall PC. A laptop stays off. `-Bluetooth on|off` decides it by hand.
- **Later runs:** an update or repair keeps the admin's `BLUETOOTH_SCANNER`. It follows the role again only when
  the role changes. A `BLUETOOTH_PYTHON` that names another Python is left alone. Data moved from another PC does
  not bring these two keys, because they belong to the PC.
- **Stopping:** the scanner ends by itself when the server stops. An update or uninstall also stops a `python.exe`
  of the install folder, so the folder can be moved.
- **Without Bluetooth:** the kiosk runs as before. The Assets page says the scan failed, and the server logs one
  line.

The zip also carries the sentiment model (`Xenova/bert-base-multilingual-uncased-sentiment`, about 110 MB), so the
local AI check works on a PC without internet from the first start. There is one package only.

## Where things go

| Path | What | Who may change it |
|---|---|---|
| `C:\RPXperienceKiosk\app` | the kiosk with its own Node.js and Python, `start-kiosk.cmd`, `kiosk-status.cmd`, `kiosk-cert.cmd`, `update.cmd`, `uninstall.cmd`, `export-data.cmd` | the installing user |
| `C:\RPXperienceKiosk\mysql` | MySQL program files and `my.ini` (port 3307, 127.0.0.1 only, X protocol off) | administrators |
| `C:\RPXperienceKiosk\mysql-data` | the database files | the MySQL service and administrators |
| `C:\RPXperienceKiosk\data` | `install.json` (the record), `logs`, `backups`, and after an uninstall `kept` | the installing user |
| service `RPXKioskMySQL` | starts MySQL with Windows, runs as its own virtual account `NT SERVICE\RPXKioskMySQL` | |
| Wall PC: Startup shortcut, desktop link, firewall rule | start at sign in, the admin page link, TCP 3000 for tablets on Private and Domain networks | |

Why the rights look like this: a service that runs from a folder normal users can change lets them run their own
program as that service. So administrators own the install folder and the MySQL folders, and the user only owns
the folders they make in it (`app`, `data`). This is the same idea as the root of `C:\` itself. On a laptop where
nobody gives administrator rights, MySQL runs as a hidden program of the user instead of a service, and the whole
folder is private to that user.

## Install, in order

1. Check the package: every file against `checksums.sha256`, and that `version.json` and both payload zips are there.
2. Decide what to do: nothing installed (new install), the same build (repair), a newer build (update), an older
   build (refused unless `-AllowDowngrade`). A package that does not know a database change the installed database
   already has is always refused.
3. Questions, or the options: role, ports, first admin account, data from an old PC, and on a laptop whether MySQL
   should be a service.
4. Checks before installing: 64 bit Windows 10 1809 or newer, PowerShell 5.1, Windows' own `tar.exe`, free disk
   space, path length (the deepest file must stay under 260 characters), the folder is not a drive root, Windows,
   Program Files or inside the package, the folder is new, empty or holds kept data, and the three ports (3000, 3003,
   3307) are free or used by this install. A Node.js or MySQL found on the PC is only mentioned. `-Check` stops here.
5. One Windows prompt for administrator rights (`KioskMachine.ps1`): the folder and its rights, MySQL unpacked, its
   data folder set up with the database, its user and a random root password in one go (`mysqld --initialize` with
   `--init-file`, so no password is ever typed, shown or passed on a command line), the service, and on a Wall PC
   the firewall rule. Every path is passed in, because the account that answers the prompt may not be the user.
6. The kiosk unpacked into `app.new`, data kept by an earlier uninstall moved into it.
7. `backend\.env` from `.env.example` with `DB_HOST=127.0.0.1`, `DB_PORT`, the new database password and `PORT`
   (handed to `setup.js set-env` on standard input, never as arguments), then `setup.js install`: new
   `SESSION_SECRET` and `ENCRYPTION_KEY`, `schema.sql`, every migration, the database check.
8. The first admin account (`setup.js set-admin`): `systemadmin` gets the typed password; another name becomes a
   System Admin of its own and `systemadmin` gets a long random password. The public default password never works.
   The account has no email yet: add it on Users after the first sign in, so "Forgot password?" on the login card can
   send it a reset code.
9. `app.new` becomes `app`; on a Wall PC the Startup shortcut (`start-kiosk.cmd --logon`) and the desktop link.
10. The kiosk is started and the installer waits until the admin page and the kiosk screen server (port 3003) both
    answer, then prints the admin and tablet addresses. It waits for both since 8 Dec 2026, because startAll.js now
    keeps the admin server running when the kiosk screen server stops, so an admin page that answers no longer
    proves that both servers run.

If any step fails, everything this run made is undone in reverse order (the administrator items with one more
prompt), and data kept by an earlier uninstall goes back to `data\kept` first. If the PC is turned off in the
middle, `data\install-state.json` remembers the database login and whether kept data was moved; the next
`install.cmd` moves that data back and finishes the install. When the install was loading the data file of an old PC, the
next run needs that file again: the photos and the key are only in there.

Stopping the kiosk (before an update or an uninstall) ends only the node.exe processes that run from the install
folder and the console window they run in, for example the `cmd /k` window "Restart application" opens.
startAll.js is ended first, before its two servers, because since 8 Dec 2026 it starts the admin server again
when that ends by itself.

### When a program holds the folder

Windows does not rename a folder while a program has a file in it open, or while a command window stands in it. A virus
scanner that still reads the new files can do that too. So the installer does not give up at the first refusal: it tries again every
2 seconds for up to 2 minutes (`Move-Folder` in `KioskCommon.ps1`). After the third refusal one line on the screen says what
it waits for and which program has which file open, for example "a command window (cmd, process 4711)". If the folder is
still held after 2 minutes, the run stops like any other failure, and the error names the program and says what to do.
Windows does not always tell which program it is, and then the error says that as well.

Before `app.new` becomes `app`, before every rename of `app` in an update, and before the MySQL program files make room for newer
ones, it also waits until no node.exe, python.exe or mysqld.exe of that folder runs any more. Windows would allow that rename,
but the program would lose its files.

The window that the installer was started from can also be the one that stands in the folder. It never leaves, so the run stops
after some seconds and says not to close it, but to start again from another folder.

In an update the kiosk is closed during this wait, and every folder that is renamed has its own 2 minutes, so several held
folders make the closed time longer one after another. Giving up earlier would cost more, because the previous version has to
come back first. No file of the kiosk changes while it waits, so a power cut in the wait is the same as one just before the
rename, and the next run finishes the update.

In the step with administrator rights this line is only on the screen once the step has ended, because it runs in a window of its own.

When a new install into an empty folder fails and its own folders cannot be deleted either, the run names them. Delete them by
hand before you run `install.cmd` again.

## Update, in order

Run `install.cmd` (or `update.cmd`) of a newer package, or `app\update.cmd`:

1. Check the running version: the start screen, the database and the feedback questions, the way a visitor uses
   them (`update-check.js before`, run with the old version's own Node.js). Skipped when the old version does not
   answer on its port, or with `-NoStart`.
2. Unpack the new build into `app.new`. The kiosk stays open until this is done.
3. Close the kiosk: the real `startAll.js` is put away as `startAll.put-away.js`, a stop sign (`app-closed.js`) takes its
   place, and the servers of this folder are stopped (only node.exe whose command line is inside it, never every
   node.exe). Every way to start the kiosk runs `node startAll.js`, so from here on nobody can start it and no visitor
   can save anything, also when the installed version is older than this rule.
4. Back up: `mysqldump` of the database, `backend\.env` and `backend\data` into `data\backups\<time>-build<N>`
   (the last five are kept, but none that is older than 90 days, because deleted visitors are still in there; the one
   of this update always stays). The folder is called `unfinished` until everything is in it. The update stops here
   when one of the three cannot be copied.
5. A newer MySQL replaces the program files (the data is upgraded when MySQL starts); an older one is refused.
6. Copy `backend\.env` into `app.new`. Only when the package brings a database change that this database does not have
   yet: write the note `data\update-unfinished.json`, which says "take this update back" and names the backup, its
   SHA-256 and the last sign off in it. Then make the database changes (`setup.js install` never drops a table).
7. Swap: `app` becomes `app.old`; the app's own data moves from there into `app.new` (`backend\data`, `backend\certs`,
   `backend\cache`, `uploads`, `logs`, the downloaded AI model, and `backend\.env` last); the note is deleted; `app.new`
   becomes `app`. Pictures uploaded on the admin page (every file in `assets` that the old build did not ship, from its
   `.shipped-assets.txt`) were copied in step 6. When the new build has a picture of the same name, the uploaded one goes
   into `data\backups\<time>-set-aside`, and the run says so. Photos and settings that are in two folders after a cut go there
   too, when both have a file of the same name. An update deletes such a folder after 90 days, like the old backups, because
   there can be photos of deleted visitors in it.
8. Start, wait for the admin page and check the new version the same way (`update-check.js after`). A step that worked in step 1 and still fails after
   one more try puts the previous version back. A step that failed in step 1 too, or that the check could not run,
   keeps the new version with a note, because the update did not break it.
9. Write the new build number into `data\install.json`, then delete `app.old`. Until then the file holds the old number,
   so after a power cut in step 8 the nightly update does not think that everything is done.

### When an update fails or is cut off

If a step fails, the previous build comes back with its data, and the backup is loaded back when the package brought a
database change that was not there yet. A change that stopped half way is not in the list of applied changes, so the
list alone does not decide this.

After a power cut the next `install.cmd` or `update.cmd` (the nightly update included) repairs first and then goes on.
The nightly update leaves two states to a person: a cut repair of the same build, because it sees nothing new, and a missing
`app` folder, because its script is in there. It also stops, with exit code 3, wherever a developer has to decide.
Two things on the disk tell it everything: is there a note, and is there an `app` folder.

| The cut came | Note | `app` | A start before the repair | What the next run does |
|---|---|---|---|---|
| while the new build was unpacked | no | the old build, open | the kiosk starts as always | deletes `app.new` |
| from closing the kiosk until the database changes | no | the old build, closed | the kiosk opens itself and starts, because nothing had changed. Only while MySQL was being replaced it can wait for the next run | opens it, deletes the leftovers |
| during the database changes | yes | the old build, closed | stays closed and says why | loads the backup back, deletes the note, opens the old build |
| during the swap, before the note is deleted | yes | missing | nothing to start | puts the old build and its data back, then the same as above |
| during the swap, with no note (deleted, or no database change) | no | missing | nothing to start | finishes the swap: the new build |
| after the last rename, in the check, or right after it failed | no | the new build | the new build starts | keeps it, says that its check was not finished or not passed, deletes `app.old` |
| on the way back after a failed check, when the database goes back too | yes | either build, closed, or missing | stays closed and says why | finishes the way back: the old build |
| while an uninstall moves the data or deletes the programs | no | the old build, closed, half deleted or gone | stays closed and says why | `uninstall.cmd` finishes the uninstall, `install.cmd` puts the data back and keeps the kiosk |

The note always means that the database was being changed. An update without database changes never has one and never loads
a backup. The note is only deleted after the old build and its database are back, so a second power cut during the repair
changes nothing: the next run does it again. One case is different: when somebody ran an older package in between. What the
next run does then:

- The package deleted `app.old`, or a part of it, and stopped: the new build stays, because the database still fits it. When
  it stopped because the database is newer, `data\install.json` names the build from before until the next update.
- It opened the kiosk again: visitors may have signed off since then, so the run stops with exit code 3, changes nothing and
  names the backup. A developer decides which database counts. If it is the present one, delete
  `data\update-unfinished.json` and run `install.cmd` again: it goes on with every sign off in it. The installer does not load
  the backup in this case, a developer has to do that by hand.
- Its uninstaller removed the kiosk and kept the data: the next `install.cmd` loads the backup first, by the rules below. When
  there was no `app` folder, that uninstaller has deleted the photos and the key (see Uninstall).

A new install over kept data changes that database too, so it makes the same backup and the same note before it does.

An update that follows a repair in the same run starts the repaired kiosk first. Only a version that runs can be compared
with the new one, and without that a build that had failed its check would stay.

"Stays closed" means: the window and a message box say what stopped half way, and which file repairs it.
`kiosk-status.cmd` says that the kiosk is closed. While an installer or uninstaller is still working, the window says so and
ends by itself when it is done. `export-data.cmd`, and `uninstall.cmd` without `-RemoveData`, refuse to run while the note is
there, because the database can be half changed. `export-data.cmd` also refuses after an uninstall that stopped half way,
because the settings and photos are in two folders then.

When `data\install.json` itself is damaged or missing, for example after a disk error, the installer changes nothing and
says so. A developer has to write that file again. After a finished uninstall that kept the data that file is not needed: the
next install uses the kept data.

### Sign offs that are newer than the backup

A database in which the installer finds something that a visitor saved after the backup is never replaced. The kiosk is closed from before the
backup until the new version starts, so there are only three ways to get such a sign off: in the minute in which the new
version is checked, and then the check fails; from a server that the installer did not find, because somebody started it
with another Node.js (`npm start` in the app folder); or after an older package opened the kiosk again. Every time before a backup is loaded, the installer therefore:

1. checks the SHA-256 of the backup. A missing or different file stops the run with exit code 3 and changes nothing;
2. counts the sign offs, lost and found reports and likes that were saved after the backup. The note holds the number and
   the time of the last row of each table, and a row counts as newer when one of the two is higher;
3. saves the whole present database as `before-put-back.sql` in the backup folder and names that file.

| | The new version was open for its check | The kiosk was closed the whole time |
|---|---|---|
| nobody saved anything | the build before and the backup come back | the same |
| somebody did | the new build stays, with everybody in it | exit code 3, nothing changes, a developer decides |
| it cannot be read | the new build stays | the backup is loaded, and the run says in which file the present database is |
| the present database cannot be copied (a full disk) | the new build stays | the backup is only loaded when nobody saved anything |

A person and the nightly update get the same answer, and there is no question to get wrong. It has a price: when a visitor
signs off in the minute of a check that fails, the build that failed stays until a newer one comes. The run ends with exit
code 3 and says so.

What stays impossible: what an admin changed in the minute of a check that then fails is only in `before-put-back.sql`. That
file is for a developer, who can load it into a MySQL on a test PC. An update deletes it together with its old backup.

### The update history

Every update is written to `backend\data\update-checks.json` (the last 20, kept or put back, with the result of the
check). A put back also leaves a record in `backend\data\update-putbacks.json`. The next check of the anomaly
detection files it as a warning that is already over, so Maintenance and Diagnostics shows when the update ran, why
the previous version came back and whether the database was restored. Like the other saved incidents, it is only
filed while Anomaly detection and its Services down or slow detector are on.

The nightly update (`-OnlyNewer -NonInteractive`, which the automatic update task below uses) does not try a build
again when that build was put back after its database changes had started, because it would most likely fail the
same way every night. It ends with exit code 0 and says why. A newer build is tried as usual, and `update.cmd`
still tries the same build by hand. To rehearse a put back on a test PC, set `KIOSK_INSTALL_TEST_FAIL=check` before
the update: the check then finds the new start screen down.

## Uninstall

`uninstall.cmd` reads `data\install.json` and removes exactly the items listed there and nothing else: the service
(only when its program is inside the install folder), the firewall rule (by its own id), the shortcuts (only when
they still start this install), the program folders. The visitor data is kept: `backend\.env`, settings, photos,
logs and uploaded pictures go to `data\kept`, the database stays in `mysql-data`, and `data\README.txt` says what is
there. A later `install.cmd` in the same folder finds it and uses it again. Its package must not be older than the removed
kiosk: a database with changes that the package does not know is refused, and the data stays as it is.

When a program still uses one of the kiosk's two ports after its servers were stopped, `uninstall.cmd` stops there and names
it. It can be a kiosk server that the automatic update started: that one runs as administrator, and Windows does not tell a
normal window where it is from. Restart the PC and run `uninstall.cmd` again. With `-RemoveData` it goes on, because then
there are no photos to keep.

After a power cut in an update, run `install.cmd` first and never the `uninstall.cmd` of an older package. A package
without the file `installer/app-closed.js` does not know the states above, and in the seconds of the swap its uninstaller can
delete the photos and the key.

`uninstall.cmd -RemoveData` deletes everything, after you type `DELETE` (`-ConfirmDelete DELETE` when unattended).
At the end it checks that no folder, service, firewall rule, shortcut, scheduled task or kiosk program is left.

## Moving to a new PC

`export-data.cmd` packs the database (`mysqldump`), `backend\.env` (the encryption key that stored emails and archive
zips need), `backend\data`, the visitor photos and the uploaded pictures into one file, locked with a passphrase:
PBKDF2 SHA256 makes two keys, AES 256 locks the file, and an HMAC proves the passphrase and that nothing changed
before anything is unlocked (`KioskData.ps1`, plain .NET, so it needs no Node.js). On an older copy of the project
folder: `export-data.cmd -Source <folder>` from a package.

On the new PC, `install.cmd -ImportData <file>` loads it into a new install: the database instead of the empty
tables, the old encryption key instead of a new one, and the admin accounts of the old PC (so no admin question).

Close the kiosk before the export: click into its window on the taskbar and press Ctrl+C. MySQL goes on running, and the
export needs it. The kiosk may also stay open. The export never closes it, and it says what is not in the file:

| What the export finds | What it does |
|---|---|
| the passphrase is in the variable `KIOSK_DATA_PASSPHRASE`, and `-NonInteractive` is missing | exit code 3 and no file. A script that runs in a hidden window would wait for ever at the first question |
| the kiosk is open | it says so and how to close it, and asks whether to go on. Enter means no. With `-NonInteractive` it goes on |
| sign offs, lost and found reports, likes or archives that came after the copy of the database | it says how many at the end. The file is made |
| sign offs or lost and found reports that were deleted on a page of the kiosk after the copy of the database, or archive files that were deleted there or at the end of their keep time | exit code 3 and no file, because the deleted people would come back on the new PC. Run it again |
| an archive of visitor data runs, or ran at any moment until all files were copied | exit code 3 and no file. The file would have records without their photos. Try again when the archive has finished |
| an archive that was cut off, for example by a power cut | the file is made. It names the archive, says whether some of its records may be deleted already, and says where its file is |
| MySQL gives no answer before all files are copied, also not at the third try | exit code 1 and no file, because nobody can say whether an archive ran |
| archive files in another folder, for example on a USB stick | it says how many and in which folder. Copy them by hand, into the same folder on the new PC, before you run `install.cmd` there. Into a folder inside the kiosk itself copy them after it, because `install.cmd` refuses a folder that holds other files |
| two archives of the list that one file could belong to | it says that it is not known whether they are in the file |
| `mysql.exe` is missing next to `mysqldump.exe` (only with `-Source`) | the file is made, and it says "not known" and never "none". The last line says that an archive could have run |
| MySQL stops later, or another program locks a table for more than 10 seconds | the file is made, and it says that the number of later and deleted sign offs and archives is not known. When another table shows that something was deleted, there is no file (exit code 3) |

- The count compares the rows that are really in the copy with the rows in the database at the end. So a sign off that was still being
  saved during the copy counts. The export asks just before the file gets its name. What happens after that is not in the text.
- A sign off that is only changed after the copy is not noticed. The file has it as it was at the time of the copy, for example without a
  note that staff wrote later. At the end of the keep time of a sign off the kiosk does not delete it. It clears its photo and its email, and
  the export does not notice that either. The new PC then clears them too, because the date of the sign off came along.
- A like that a visitor takes back does not stop the export. The new PC has that like again.
- The last lines name the time of the copy. It is also in the locked file, and the install on the new PC shows it. Sign
  offs that are made on the old PC after that time are not in the file. So keep the old kiosk closed, or export again.
- Whether an archive still runs is no guess: a server that works on an archive holds a name in MySQL (`runLock.js`), and MySQL lets
  go of it when that server stops. So a kiosk that cannot start any more does not stop the export. The kiosk on the new PC ends
  the archive that was cut off by itself. When the file of that archive is in another folder, copy it before you run `install.cmd` there,
  because that starts the kiosk.
  An older kiosk does not hold that name. There an archive that was cut off counts as running: start that kiosk once, and it ends it.
- When the database is on another PC (`DB_HOST`), close the kiosk on every PC that uses it. The export only sees the kiosk of
  its own PC.
- The file gets its name when it is complete, and until then an older file with the same name stays. Two exports at the same time into
  one name both end well. The one that ends last gives the file.
- An export that fails leaves no half file. An export that is stopped hard (a power cut, or its window is closed) can leave three
  things: a file beside the new one that ends with `.part`, and in `%TEMP%` a folder `rpk-export-...`, or a file `rpk-....cnf` from
  an older package. The `.part` file is locked with the passphrase. The next export into that folder names it when it is older than an
  hour, and no program deletes it. The folder holds visitor data and the login of the database, and it is NOT locked. The next export of
  the same Windows user deletes it and says so, and so does an uninstall. An export keeps the file `running` in its folder open until it
  ends, so the folder of an export that still runs is never touched. A folder of an older package has no such file. It is only named, so
  delete it by hand, and the `.cnf` file too.
- When the new file is complete but cannot take the place of an older file, the older one stays, the new one is deleted, and the exit
  code is 1. Run the export again. When no file has that name any more, the new one stays as a `.part` file. The export says so, says
  what is not in it, and ends with the exit code 1. `install.cmd -ImportData` can open it.
- `backend\.env` and the uploaded pictures are tried for some seconds when another program has them open. Then the export ends without a
  file, and also when a folder with pictures cannot be opened. `install.cmd -ImportData` asks before it takes a file without the encryption key, and with `-NonInteractive` it refuses it.
- The half zip of an archive that was cut off (`.partial`) stays on the old PC.

The database keeps the full folder of every archive file. After a move that is a folder of the old PC, so the import writes the
new folder for every archive file that came along (the same name and the same size). It changes nothing for a file that did not come
along, or when one file could belong to two archives, and it says so. The database of the old PC is never changed.
Only the import does this. When somebody moves the kiosk or its archive folder by hand, the list still names the old folder. Then
the page can say that a file is missing although it is there, and the kiosk does not delete that file when its time is over. Put the
files back into the folder that the page names, or move with the export and the import.
On the new PC, look at the archive folder in the settings of the page Visitor Data Archive too: a folder that was typed
there is still the one of the old PC.

## Safety features

| Feature | Where |
|---|---|
| checks before installing, `-Check` | step 4 above |
| a log of every run, never with a password or key | `data\logs` (before the folder exists: `%TEMP%\rp-xperience-kiosk`) |
| dry run, `-DryRun` | prints the steps, changes nothing |
| rollback | fresh install: undo in reverse; update: previous build and database back |
| update check | the new version must pass the visitor path steps that the old version passed, or the old version comes back (steps 1 and 8 of the update) |
| version check | build number, database changes, MySQL version |
| backup before every update | `data\backups` |
| one run at a time | a system wide lock |
| unattended use | every question has an option; exit codes 0 done, 1 failed, 2 an administrator step is missing, 3 refused or a developer has to decide; the last lines on the screen say what is there now |
| health check | waits until the admin page and the kiosk screen server answer |
| status | `app\kiosk-status.cmd` |
| HTTPS certificate | `app\kiosk-cert.cmd show`, `trust`, `untrust` or `renew` (runs `scripts\cert.js` with the kiosk's own Node.js, because an installed PC has no npm); trust counts for the Windows user who runs it |

## Building the package

```
node scripts/install/build-package.js --out C:\rpkb
```

`--no-ai-model` leaves the model out, for a quicker test build only; releases always carry it.

Runs on Windows with Node.js 22 and git (Visual Studio's redistributable folder gives the Visual C++ runtime; the
GitHub Windows runner has it). Node.js is checked against nodejs.org's `SHASUMS256.txt`; MySQL against the SHA256
pinned in `scripts/install/runtime.js`. The result is in `C:\rpkb\dist`.

`release.yml` builds the zip after CI passes on main and publishes it, with `get-kiosk.ps1`, as a normal GitHub
Release, so `releases/latest/download/<name>` always gives the newest one. The zips are never committed. After
publishing, it deletes the older releases it made (tags `build-<number>-<commit>` with a lower number), except the two
builds just before the new one, so there is always a build to go back to. A release made by hand is never deleted, and
the git tags stay. The kiosks and the one command install only ask for the newest release. CI runs can finish out of
order, so a run for an older commit than the newest release publishes nothing. The workflow can also be started by hand
("Run workflow"), but it only builds main and stops when CI has not passed for that commit. Keep a copy of a zip
elsewhere if a build older than the last three may be needed again.

## Tests

CI job `installer-checks` (Windows runner): runs `tests/install/kiosk-data.test.ps1` (the passphrase lock, and what the export and
the import say about the file, in Windows PowerShell and in PowerShell 7), `tests/install/held-folder.test.ps1` (a folder that
real programs hold: the wait, the name in the error, and what is an error at once) and
`tests/install/installer-checks.test.ps1` (refusals, the dry run on a fake package, the nightly skip of a put back
build, which old backups an update deletes, and that every command the scripts call exists). They make their own small
files, so they do not wait for the package.

CI job `power-cut` (six runners that share the work, at the same time): `tests/install/power-cut.test.ps1` cuts an update, an
uninstall and an install over kept data off after every single file operation, on made up folders with stand ins for MySQL
and the servers. After each cut it starts the kiosk, lets a visitor sign off, tries the uninstall, and runs the installer
again, always through `Invoke-Install` and `Invoke-Uninstall`, the functions behind `install.cmd` and `uninstall.cmd`. With
`-Twice` every repair is cut off once more, which takes much longer, so CI does not do it. The cases without a cut
run once, in one of the parts. `ci-summary` proves that the six parts together did every cut and those cases.

CI job `package` (three more Windows runners, at the same time): each one builds the package, then runs its part of
`tests/install/package-flow.ps1`. A part that needs an installed kiosk with a visitor and older backups makes one itself, so no runner
waits for another one, and `-Part` left out runs all parts one after another. Together they do: the one command install from a download while another program has a file of the new folder open, the MySQL service stopped and started
again, a repair through the package's `install.cmd`, an update through its `update.cmd` with a "Restart application" window open and a file of the app folder held, three failed updates
that must put everything back (the third fails the update check), a nightly run that does not try that build again,
a refused older package, the installed `update.cmd` with another source, an export with the kiosk open, one in PowerShell 7 while
a visitor signs off, one that is refused because an archive runs, one after that archive was cut off, one that is refused because
a sign off is deleted meanwhile, two at the same time into one file name, an uninstall that keeps the
data, a reinstall cut off half way and then finished, a full uninstall, a laptop install that loads the exported
data (the same hashes as before the export), and a failed fresh install. After every uninstall it checks that nothing of the kiosk is left. It also checks
that the zip holds the AI model. Unit tests: `tests/unit/installPackage.test.js`, and `tests/unit/updateCheck.test.js`
for the update check (the steps, the decision and the files it keeps), and `tests/unit/installClosedApp.test.js` for the
stop sign and the newer sign offs.

CI job `put-back` (three more runners, shared in the same way): `tests/install/put-back.ps1` runs the real thing: the installer of
an older release, which does not know the stop sign, updated by a package with a real database change. The change fails half way, the new version
fails after it, the installer and MySQL are killed in the middle of it, a visitor signs off in between, and an older
uninstaller runs in between. After each one every compared table, the structure and the photos must have the same
hashes as before.

Not covered by CI (the runner is already an administrator and has the Visual C++ runtime): the real Windows prompt,
answered by a different administrator account while a standard user installs, the questions when `install.cmd` is
double clicked, a PC that never had Visual Studio or the Visual C++ runtime, a network that Windows calls Public,
a real restart of the Wall PC, and a real power cut (whether the last writes had reached the disk). These are for the test on the school VM.

## Not here on purpose

Hibernate and wake timers: Role 4's (Ryan) "server hibernation scheduling at the system level". The installer does
not touch the power plan.


## Automatic updates on centre PCs

After installing a release that includes this feature, open **Windows PowerShell as administrator** on each PC while signed in to the Windows administrator account that runs the kiosk. From the installed `app` folder, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\auto-update.ps1 -At "23:00"
```

Replace `23:00` with a time after the centre closes. The task checks GitHub at that local time each day when the PC is on and the selected Windows account is signed in. A missed run is skipped so the kiosk does not restart when reopened during visitor hours.

A newer official build is downloaded with its checksum and applied by the existing update installer. The installer keeps visitor data and settings, checks that the new app starts, and uses its existing rollback if the update fails. Up-to-date PCs skip the package download. Task Scheduler shows the last result. Install logs are available in the usual installer log folder.

Run the same command with a different time to reschedule. To disable the task, run:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\auto-update.ps1 -Disable
```

Uninstalling the kiosk removes its update task. Run the uninstall from an elevated console if you enabled automatic updates. Installations using a custom package source can continue using the manual update command.
