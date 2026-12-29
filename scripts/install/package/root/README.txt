RP Xperience Centre Kiosk: offline install package for Windows
===============================================================

This folder installs the kiosk on a 64 bit Windows 10 (version 1809 or newer) or Windows 11 PC. Nothing has to be
installed first. Node.js, MySQL 8.4 and the Python of the Bluetooth asset scanner are inside the package and go into
the kiosk's own folder (C:\RPXperienceKiosk). MySQL runs on its own port (3307), so a Node.js, MySQL or Python that
is already on the PC is never used or changed. The install needs no internet. (Some admin pages load scripts from
the internet, and the online AI options need it, but the kiosk itself runs without.)


INSTALL
  Double click install.cmd and answer the questions, or run it in a terminal in this folder, for example:
      install.cmd -Role WallPC
  It asks for the PC role (Laptop or Wall PC), the ports, the first admin account and its password, and whether
  data comes from an old PC. Windows asks once for administrator rights (MySQL service, firewall rule for tablets).
  If Windows asks "Do you want to run this file?", choose Run.
  At the end it starts the kiosk and prints the admin page address and the address tablets use.

ONE COMMAND INSTALL (downloads this same package and runs this same install.cmd)
  Paste into PowerShell:
      curl.exe -fsSLo "$env:TEMP\get-kiosk.ps1" https://github.com/Casualty97/FYP-Sign-off-System/releases/latest/download/get-kiosk.ps1; powershell -NoProfile -ExecutionPolicy Bypass -File "$env:TEMP\get-kiosk.ps1"
  From another place (a SharePoint or OneDrive download link, a web server, a USB stick):
      powershell -NoProfile -ExecutionPolicy Bypass -File get-kiosk.ps1 -From <address, zip file or this folder>
  Options after these go to install.cmd, for example -Role WallPC.

UPDATE (all data is kept)
  Run install.cmd or update.cmd of a newer package, or C:\RPXperienceKiosk\app\update.cmd (downloads the newest).
  It backs up the database and settings first (C:\RPXperienceKiosk\data\backups). If any step fails, the previous
  version and the database are put back. The new version stays when a visitor has already signed off with it, or when
  the database from before cannot be put back safely. The last lines on the screen say so.
  Running the same package again repairs the install.
  If the PC goes off during an update, run install.cmd or update.cmd again: it repairs first. When the database was
  being changed at that moment, the kiosk stays closed until then and says so in a window. No sign off gets lost: a
  database in which newer ones than in the backup are found is never replaced. Any other one is copied into the backup
  folder first (before-put-back.sql). Without that copy it is only replaced when nobody signed off since the backup.

UNINSTALL
  C:\RPXperienceKiosk\app\uninstall.cmd, or uninstall.cmd in this folder.
  It removes exactly what the install made (the list is in C:\RPXperienceKiosk\data\install.json). Visitor data is
  kept in C:\RPXperienceKiosk\data and C:\RPXperienceKiosk\mysql-data, and a later install.cmd uses it again.
  To delete the visitor data too (asks you to type DELETE):
      uninstall.cmd -RemoveData

HTTPS CERTIFICATE (stops the browser warning on this PC)
  At its first start the kiosk makes its own certificate on this PC, for localhost and the PC's addresses. A browser
  warns about it until the PC trusts it:
      C:\RPXperienceKiosk\app\kiosk-cert.cmd trust     Windows asks once; then close every Chrome window
      C:\RPXperienceKiosk\app\kiosk-cert.cmd show      what it names, until when, and whether this PC trusts it
      C:\RPXperienceKiosk\app\kiosk-cert.cmd untrust   takes the trust away again (do this before uninstalling)
      C:\RPXperienceKiosk\app\kiosk-cert.cmd renew     makes a new one; restart the kiosk, then run trust again
  Trust only counts for the Windows user who runs it, so run it as the user the kiosk browser runs as. Its messages
  say npm run cert:<command>; on this PC that is kiosk-cert.cmd <command>. Tablets still warn once each.

BLUETOOTH ASSET SCANNER (the Assets page of the admin page)
  The scanner finds the Bluetooth tags of the registered assets near this PC. It runs with the Python inside the
  kiosk's folder (Python 3.13 with the bleak library), so nothing has to be installed for it.
  A Wall PC gets the scanner on. A laptop gets it off. To change it, run install.cmd of this package again:
      install.cmd -Bluetooth on        or        install.cmd -Bluetooth off
  The choice is the line BLUETOOTH_SCANNER in C:\RPXperienceKiosk\app\backend\.env, and later updates keep it.
  The PC needs Bluetooth switched on. Without it the kiosk still runs, and the Assets page says that the scan failed.

MOVE TO A NEW PC
  Old PC:  close the kiosk first (click into its window on the taskbar and press Ctrl+C), then run
           export-data.cmd              (an older copy of the project folder: export-data.cmd -Source <folder>)
  New PC:  install.cmd -ImportData <file>
  Sign offs that are made on the old PC after the export are not in the file. The last lines of the export name the time.
  Archive files in another folder (a USB stick) are not in the file. The export says where they are: copy them by hand.
  While an archive of visitor data runs, or when somebody deletes a sign off or an archive file
  meanwhile, export-data.cmd makes no file. Run it again when that has finished.
  The file is locked with a passphrase you choose. It holds the database, the encryption key, settings, archives,
  visitor photos and uploaded pictures, so keep it private and delete it when the new PC works.
  From a script: put the passphrase into the KIOSK_DATA_PASSPHRASE variable and add -NonInteractive. Then nobody is asked,
  and the export goes on while the kiosk is open. With the variable and without -NonInteractive nothing is exported.

OPTIONS OF install.cmd
  -Role Laptop|WallPC      Laptop: nothing starts by itself. Wall PC: starts at sign in, desktop link, firewall rule.
  -InstallDir <folder>     default C:\RPXperienceKiosk
  -Port <number>           the kiosk server that tablets connect to, default 3000 (the kiosk screen server stays 3003)
  -MySqlPort <number>      the kiosk's MySQL, this PC only, default 3307
  -AdminUser <name>        the first admin account, default systemadmin
  -AdminPasswordFile <f>   its password for an unattended install (or the KIOSK_ADMIN_PASSWORD variable)
  -ImportData <file>       data from an old PC (passphrase typed, or the KIOSK_DATA_PASSPHRASE variable)
  -NoService               MySQL as a normal program of this user instead of a Windows service
  -NoFirewall              no firewall rule on a Wall PC
  -Bluetooth on|off        the Bluetooth asset scanner (without it: on for a Wall PC, off for a laptop)
  -NoStart                 do not start the kiosk at the end
  -Check                   only the checks before installing; changes nothing
  -DryRun                  prints every step it would take; changes nothing
  -NonInteractive          no questions: options and defaults only
  -AllowDowngrade          allows going back to an older build
  Exit codes: 0 done, 1 failed, 2 an administrator step is missing, 3 refused, or a developer has to decide. The last
  lines on the screen say what is there now.

WHAT IS INSTALLED
  C:\RPXperienceKiosk\app          the kiosk with its own Node.js and Python, plus start-kiosk.cmd,
                                   kiosk-status.cmd, kiosk-cert.cmd, update.cmd, uninstall.cmd and export-data.cmd
  C:\RPXperienceKiosk\mysql        MySQL program files (only administrators can change them)
  C:\RPXperienceKiosk\mysql-data   the database (only the MySQL service and administrators can open it)
  C:\RPXperienceKiosk\data         the install record, logs and backups
  Windows service RPXKioskMySQL, with its own low rights account (when administrator rights were given)
  Wall PC only: a Startup shortcut, a desktop link to the admin page, and the firewall rule
  "RP Xperience Centre Kiosk - tablets to the kiosk server" (TCP 3000, Private and Domain networks only)
  Hibernate and wake timers are not set up by this package; they belong to the system level setup of the PC.

WHEN IT SAYS "WAITING UNTIL ... CAN BE MOVED"
  Another program has a file of the kiosk's folder open. The line names it when Windows knows it. Close that program, or wait:
  a virus scanner stops by itself. After 2 minutes the run stops, and says what to do.

CHECKS AND LOGS
  checksums.sha256 lists every file of this package; install.cmd checks them before it changes anything.
  Every run writes a log to C:\RPXperienceKiosk\data\logs (before that folder exists: %TEMP%\rp-xperience-kiosk).
  No password or key is ever written to a log.
