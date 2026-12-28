# Audit logs

**Owner:** shared

**Where the code is**

- the list: backend/features/admin/auditList.js answers GET /api/admin/audit-logs; table audit_logs; tests in tests/unit/auditList.test.js
- backend/core/auditActions.js: writes the row of every admin action whose own route writes none (its table ACTIONS); tests in tests/unit/auditActions.test.js
- tests/unit/auditRoutes.test.js: every route that changes something, with its row or the reason why it has none
- backend/core/audit.js: the same logAudit for feature routers (the Visitor Data Archive writes VISITOR_ARCHIVE_SETTINGS, _RUN, _AUTO, _UNLOCK, _UNLOCK_FAILED, _DOWNLOAD, _DECRYPT, _DELETE_FILE, _EXPIRE, _DELETE_PHOTOS_STARTED and _DELETE_PHOTOS)
- backend/core/pendingAudit.js: keeps the entries of backend/core/audit.js in files on the PC until the database has them (see "While the database is down"); table audit_receipts (migration 025); tests in tests/unit/pendingAudit.test.js
- backend/core/auditSince.js: remembers from when on every admin action has a row, in backend/data/audit-since.json; tests in tests/unit/auditSince.test.js
- frontend/admin/js/audit.js

**What it does**

Every admin action that changes something leaves a row, and the page lists the rows with filters. The whole log as a CSV file is on the Data Export page. A row says who did it, what was done, when, and from which address and browser. A text id goes into target_type.

Logged:

- Accounts: every sign in, sign out and lock, every wrong password at the sign in and where a page asks for it again, each step of a password reset, and adding, editing, deleting, restoring and permanently deleting a user.
- Visitor data: editing or deleting feedback, viewing an email or a contact, downloads and exports, the archives, the clean ups, Lost & Found, VIPs, approving or rejecting a pledge, and an email that is sent again or by hand.
- The kiosk: questions, overlays, themes, pictures, music, texts, pledge topics, the parameters, the countdown, the mail account, the test email, the AI settings, the detection settings and the answers to an incident.
- The servers: Start kiosk, Close kiosk, hibernate, restart, automatic or manual mode, every change of the operating hours, the hardware settings and alert lines, the health settings, the tablet names, the Bluetooth assets and their settings, and the layout of the Dashboard and System Health (moving several cards gives one row in 10 minutes).

Not logged, because nothing is changed: opening a page, a preview, a check before a save, Check now, Translate, and Close kiosk while it is closed already. A save has its row also when the values were the same as before. What visitors and tablets send is no admin action. A start or stop by the operating hours is in the History list of the Operating Hours page. The retention clean up that runs by itself writes no row, only the one an admin starts does. A visitor archive has its row when the run ends. The full list with the reason for each route is in tests/unit/auditRoutes.test.js, and a new route fails that test until it is on it.

What a row never holds: a password, a login, the name or email of a visitor or a VIP, or the text of a question. When the text of a question was saved as a new question, the row shows both numbers. When it was saved as the same question in better words, the row says that. An added VIP shows its number, a removed one only that it happened. The username that was typed at a failed sign in is shown.

**The list**

The server searches, filters, sorts and counts the whole log, and the page asks for 50 rows at a time. Before 26 Dec 2026 the page loaded the newest 10,000 rows and searched only those, so "Oldest first", a date or a search on a longer log left out the older rows without a word.

- The search looks in the admin, the sentence of the row ("signed in"), the action, the target, the IP address and the time. A date has its day first: 6/12/2026 is 6 December. It does not look in the browser, because no row shows it. The sentences are not in the database, so a search reads every row that the other filters leave, 5000 at a time, and stops when the browser no longer waits: the page closes a question as soon as it sends the next one. 27,799 rows took about 0.27 seconds on the test PC.
- The dates are days in Singapore. A row without a time stands under "Unknown date".
- The Action filter puts the actions in groups (ACTIONS in auditList.js). Download holds every kind of download and export, also those of Data Export. Actions that fit no group, such as a password reset or an email that is sent, only show under "any" or with a search.
- The answer names the newest row it knew (upTo). The next page sends it back, so rows that are written in the meantime do not move the pages.
- A question that fails gives an error with Try again, never an empty list.

GET /api/admin/audit-logs takes limit (1 to 10000), offset, order, search, action (a group), user, target, ip, from, to and upTo. With list=1 it also gives the number of all rows, the rows per day and the names for the Admin filter. Without these it gives the newest rows, as the Dashboard asks for them.

**How a row is written**

Most routes call logAudit of backend/core/audit.js after their work. For the others backend/core/auditActions.js stands in front of the routes and looks at the answer. It writes the row when the answer says that it worked. It writes none when the answer is an error, says `success: false`, or says that no record was changed. The text of the row comes from the answer, the saved settings or a checked part of the address, never from what the browser sent. The row is on the disk before the answer leaves. So Restart and Hibernate have their row, and an admin who closes the page too early has it too.

The page can send the same request twice, for example after a double click. For the actions of auditActions.js, two equal requests of one admin within 2 seconds, with nothing in between, give one row. The row has the time of the press, also when the answer comes later (Start kiosk). Adding a question, a user or an overlay twice and sending two emails are two actions, so these give two rows.

The three downloads of the feedback, the archive and the photos write their row when the password was right and the download starts, so a wrong password no longer looks like a download. Rows from before 25 Dec 2026 can be such tries.

A download of Data Export has its row when it starts ("asked for all feedback"). When the whole file did not go out, because of a fault or because the browser left, a second row with `_FAILED` says so (28 Dec 2026). The download of an archive zip has such a row too. When a browser leaves a very small file (less than what fits into the network buffers of Windows, some megabytes at most), nobody can tell that it did not arrive, so there is no second row. Before, a failed download looked like one that worked.

A permanent deletion on the Feedback page or the Archived Feedback page (one record, ticked records, by date) writes its row before it starts (28 Dec 2026): `beforeDelete` in backend/core/audit.js puts "not known if deleted" into a file on this PC, and the row with the result takes its place. When the server stops in between, the next start sends the first one, so the records are not gone without a row. A deletion that was refused leaves none. The first row never goes out while the server that wrote it still runs, also when the clock of the PC is set: the other server asks whether its program is there and looks at the time of the file, which the first server renews every minute. After half an hour without that sign another program has its number, and the row goes out. A result always gets its row, also when the first one was sent already. Then both stay, because no row of the audit log is changed. When the first row cannot be written (a full disk), the deletion goes on, and the window of the server says that no row tells of it if the server stops in the middle.

When the database is away, nobody can look at a password. The answer is then "The password could not be checked" (`notChecked` in backend/core/loginLimit.js) and no longer "Invalid password". It does not count as a wrong try, and no row says that the password was wrong. A question with answers that is deleted is only turned off, and its row says that. The row of a visitor archive says whether the records were deleted or kept.

**While the database is down**

Many settings are kept in files and still save while MySQL is down: the start screen, the kiosk and tree settings, the mail account, the badge email texts, the AI settings, the detection settings, Undo and Keep of an Operating Hours change, the sign out after no activity, the hardware alert lines, the health settings and the visitor archive settings. A sign out goes through then too. Their audit entries used to be lost, because the audit log is in the database. Now every entry is kept on the PC until the database has it, because every row goes through backend/core/audit.js:

1. Before the admin gets the answer, the entry is written as one small file in backend/data/pending-audit. The file name is the time of the action and an id.
2. Right after that the server sends the entry to the database on a connection of its own. It waits at most 2 seconds for the connection and 5 seconds for each answer, so a database that hangs holds up neither the page nor the other connections.
3. The file is deleted once the database has the entry. Until then it is tried again every minute, and once when a server starts. Both servers do this, so the entries also arrive while the admin server is stopped.

The row in Audit Logs shows the time of the action, not the time it was sent. For example, a switch changed at 10:05 during an outage that ends at 10:40 is listed at 10:05.

An entry that is sent twice is written once. Its id goes into the table audit_receipts in the same transaction as its row in audit_logs. When the answer of the database is lost, a server stops in the middle, or both servers send the same file, the second try meets the id and only deletes the file. The ids are deleted after 30 days, and never while an entry still waits. Until migration 025 has run there are no ids: the entries still arrive, the server prints one warning, and an entry that is sent twice gives two rows.

Limits, all in LIMITS at the top of backend/core/pendingAudit.js:

- At most 1000 entries wait. After that, or when no file can be written, an entry is sent straight to the database as before, and the server counts it and prints one line.
- An entry of a request without a sign in (a password reset, a wrong password at the sign in page) is kept while fewer than 100 entries wait, so a stranger cannot take the places of the admins. While the database is down a try to sign in leaves no entry: nobody can check the password then, and those tries have no limit.
- A file that holds no whole entry, or an entry the database refuses because of its values, gets the ending .damaged and is not sent. At most the 100 newest stay, for 30 days, and the server prints one line for each file it deletes.
- A table that something else has locked is waited for 4 seconds, then the entry waits for the next try. The database ends that wait itself, so it does not keep one more connection for every try.
- The console never shows more of an entry than its action, for example AI_SETTING_OFF.
- Only a started server puts entries into the folder. Tests and scripts that load backend/core/audit.js write straight to the database.
- between() gives the entries of a time window that the database does not have yet, each with its action, admin and time only. The incident file shows them (docs/features/maintenance.md). It opens at most 100 files and says how many it left out.

The database panel of the Maintenance page says how many entries wait and how many could not be kept. It reads GET /api/admin/maintenance/local, where `audit` holds these numbers of the admin server: `readable` (false when the folder could not be read, and then the other numbers of the folder are null), `waiting`, `damaged`, `oldestAt` (the time of the oldest entry that waits), `stopped` (the error code that ended the last try, null when it got through) and `notKept` (since the admin server started, split into requests with and without a sign in).

**From when on every action has a row**

Older versions wrote no row for the operating hours, Start, Close, the mode, the tablets, the assets and more, so a row that is missing from that time proves nothing. The admin server writes the time of its first start with those rows into backend/data/audit-since.json and never changes it. A damaged file gets the time of now, which only says less than could be said. A file that cannot be opened is left alone and counts as not known. The incident file says from when on the rows exist, for an incident whose 30 minutes began before that. When an older version runs again for a while, its changes have no row and nothing says so.

What can still be lost:

- An entry that could not be kept on the PC (the list of 1000 is full, or the disk is), when the database does not take it at that moment either.
- The entry of a kiosk start, when the admin server stops in the up to 30 seconds before the kiosk answers. The History list of the Operating Hours page has that press.
- The entry of a visitor data archive that a restart cut off and that was finished afterwards. Its own history shows it.
- An entry whose file was written in the same second as a power cut.
- The right time, when the clock of the PC is wrong at the moment of the action.
- The end of a policy name with more than 43 characters. It ends with "..." then.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/audit-logs` | backend/features/admin/routes.js |

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Fixed 19 Nov 2026: the Download button of the Audit Logs page called `/api/admin/logout-audit` "to log the download". That route is the Logout, so every download wrote a LOGOUT line and signed the admin out. The call is gone. The file it builds puts every cell in quotes and a ' in front of text that starts with = + - @, because a username typed at the login and a browser's user agent both land in it.
- Fixed 25 Dec 2026: adding, editing, deleting and restoring a user, adding and deleting an overlay, deleting a question and three downloads wrote their row before the checks, so a refused try looked like a done action. Now the row is written when it worked. EDIT_USER named the target instead of the admin until 19 Nov 2026.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
