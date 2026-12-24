# Audit logs

**Owner:** shared

**Where the code is**

- routes inside backend/features/admin/routes.js; table audit_logs
- backend/core/audit.js: the same logAudit for feature routers (the Visitor Data Archive writes VISITOR_ARCHIVE_SETTINGS, _RUN, _AUTO, _UNLOCK, _UNLOCK_FAILED, _DOWNLOAD, _DECRYPT, _DELETE_FILE, _EXPIRE, _DELETE_PHOTOS_STARTED and _DELETE_PHOTOS)
- backend/core/pendingAudit.js: keeps the entries of backend/core/audit.js in files on the PC until the database has them (see "While the database is down"); table audit_receipts (migration 025); tests in tests/unit/pendingAudit.test.js
- frontend/admin/js/audit.js

**What it does**

Every admin action is logged and listed with filters and CSV export (since 31 Oct logAudit records every action; text target ids go into target_type). Since 23 Dec 2026 a new mail account and a VIP added or removed are logged too. The line holds no login and no VIP name: an added VIP shows its number, a removed one only that it happened.

**While the database is down**

Many settings are kept in files and still save while MySQL is down: the start screen, the kiosk and tree settings, the mail account, the badge email texts, the AI settings, the detection settings, Undo and Keep of an Operating Hours change, the sign out after no activity, the hardware alert lines, the health settings and the visitor archive settings. A sign out goes through then too. Their audit entries used to be lost, because the audit log is in the database. Since 24 Dec 2026 every entry that goes through backend/core/audit.js is kept on the PC until the database has it:

1. Before the admin gets the answer, the entry is written as one small file in backend/data/pending-audit. The file name is the time of the action and an id.
2. Right after that the server sends the entry to the database on a connection of its own. It waits at most 2 seconds for the connection and 5 seconds for each answer, so a database that hangs holds up neither the page nor the other connections.
3. The file is deleted once the database has the entry. Until then it is tried again every minute, and once when a server starts. Both servers do this, so the entries also arrive while the admin server is stopped.

The row in Audit Logs shows the time of the action, not the time it was sent. For example, a switch changed at 10:05 during an outage that ends at 10:40 is listed at 10:05.

An entry that is sent twice is written once. Its id goes into the table audit_receipts in the same transaction as its row in audit_logs. When the answer of the database is lost, a server stops in the middle, or both servers send the same file, the second try meets the id and only deletes the file. The ids are deleted after 30 days, and never while an entry still waits. Until migration 025 has run there are no ids: the entries still arrive, the server prints one warning, and an entry that is sent twice gives two rows.

Limits, all in LIMITS at the top of backend/core/pendingAudit.js:

- At most 1000 entries wait. After that, or when no file can be written, an entry is sent straight to the database as before, and the server counts it and prints one line.
- An entry of a request without a sign in (only the password reset has those) is kept while fewer than 100 entries wait, so a stranger cannot take the places of the admins. While the database is down those routes write no entry at all, because each of them reads the database first.
- A file that holds no whole entry, or an entry the database refuses because of its values, gets the ending .damaged and is not sent. At most the 100 newest stay, for 30 days, and the server prints one line for each file it deletes.
- A table that something else has locked is waited for 4 seconds, then the entry waits for the next try. The database ends that wait itself, so it does not keep one more connection for every try.
- The console never shows more of an entry than its action, for example AI_SETTING_OFF.
- Only a started server uses the folder. Tests and scripts that load backend/core/audit.js write straight to the database.

The database panel of the Maintenance page says how many entries wait and how many could not be kept. It reads GET /api/admin/maintenance/local, where `audit` holds these numbers of the admin server: `readable` (false when the folder could not be read, and then the other numbers of the folder are null), `waiting`, `damaged`, `oldestAt` (the time of the oldest entry that waits), `stopped` (the error code that ended the last try, null when it got through) and `notKept` (since the admin server started, split into requests with and without a sign in).

What can still be lost:

- The entry of an action in the database, when the connection breaks between the action and its entry. The two older copies of logAudit, in backend/features/admin/routes.js and backend/features/archive/exportRoutes.js, send these entries straight to the database, and only settings in files and a sign out go through backend/core/audit.js. That is on purpose: several of those routes write their entry before the work, for example DELETE_USER, and while the database is down the work is not done. An entry that was kept would claim it later.
- An entry whose file was written in the same second as a power cut.
- The right time, when the clock of the PC is wrong at the moment of the action.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/audit-logs` | backend/features/admin/routes.js |

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Fixed 19 Nov 2026: the Download button of the Audit Logs page called `/api/admin/logout-audit` "to log the download". That route is the Logout, so every download wrote a LOGOUT line and signed the admin out. The call is gone. The file it builds puts every cell in quotes and a ' in front of text that starts with = + - @, because a username typed at the login and a browser's user agent both land in it.
- Several routes write the audit row before the role or password check succeeds (old 3545, 3647, 4182, 4368, 4516, 4738, 5090), and EDIT_USER named the target instead of the actor (old 3850; fixed 19 Nov 2026, it names the admin who made the edit). Since 19 Nov 2026 these routes ask for a sign-in first, so the row is only written for a signed-in admin and carries the name of the session, not a name sent by the browser.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
