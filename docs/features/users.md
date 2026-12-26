# Admin users and login

**Owner:** shared

**Where the code is**

- backend/core/auth.js (bcrypt, sessions, encryption helpers); routes inside backend/features/admin/routes.js
- backend/core/accountEmail.js (account emails and the password rule), backend/features/passwordReset/ (a forgotten password)
- backend/core/defaultPassword.js (says when the default password still opens the first account)
- frontend/admin/js/users.js, core.js, passwordReset.js (the reset steps on the login card)

**What it does**

System admin, IT admin and IT staff accounts with soft delete and restore. The seeded account is systemadmin.

**What each role may do** (26 Nov 2026, updated 8 Dec 2026, Jun Kai; Add user and Edit user show it as three role cards)

- System Admin: every page and every setting. The only role that can add users, show visitors' email addresses (decrypt), export visitor data and delete archived records for good. On Maintenance & Diagnostics only this role can approve a fix, mark a false alarm or send a test incident. Routes behind `auth.requireAdmin` need this role.
- IT Admin: the sidebar links without `data-admin-only` (10 now: Dashboard, Feedback, Pledgeboard, Feedback Reports, Tree Leaves, Tree Settings, Maintenance & Diagnostics, System Health, Hardware, Style & Theme). Can approve or reject pledges, run Check now on Maintenance & Diagnostics, rename a tablet, and delete one feedback entry. Cannot change settings, apart from their own theme and their own System Health layout. Approving an incident fix, marking a false alarm, sending a test incident, saving Tree Settings, the Hardware alert lines and the VIP list are refused (403), and Maintenance & Diagnostics does not show them the fix, false alarm and settings buttons. Tree Settings shows as view only for them (sidebar.js, applyTreeSettingsViewOnly): a note at the top, the fields greyed out and the save, upload, apply, revert and reset buttons hidden; checked with build-check/check-tree-viewonly.js.
- The change routes of System Admin pages need System Admin too (26 Nov 2026), not only a sign-in: Mail Account (PUT /email-config and its test), Operating Hours (every /server-schedules change, POST /server/start, /restart, /stop and /mode) and the Hardware settings (PUT /api/admin/hardware/settings). Photo Timer (PUT /countdown-management) and Start Screen Text (PUT /form-ui) follow in their own commit. Reading them stays open to every signed-in admin, except the mail account (see below). Checked with build-check/check-admin-gates.js: IT Staff gets 403 on each, a System Admin gets through.
- Two accounts in one browser (26 Dec 2026). A browser holds one sign in for all its tabs. When a second tab signs in as somebody else, the first tab used to keep the old name and menu while everything it did was done, and written into the Audit Logs, under the new account. Now the server names the account with each answer (`X-Signed-In-As`, `backend/core/signedInAs.js`), and a page sends the number of the account it was opened for with every change (`X-Page-Account`). When the two differ, the server changes nothing (412), and the page opens a dialog that names the account and offers "Go on as ..." or "Stay on this page" (`frontend/admin/js/signedInAs.js`). Two accounts at the same time need a private window for the second one. Signing out in either tab ends the one sign in the browser holds, and a sign in without "Keep me signed in" ends an older kept sign in of that browser.
- That check stops a mix up. It gives no rights and takes none: a request without the header (a script, a page of an older version) is served as before, by the rights of its own sign in.
- An admin who saves the own account sees the new name and role in the header and the menu at once. The page that is open stays, unless the new role may not open it. Giving up the own System Admin role asks first, because only another System Admin can give it back.
- Edit sends only the fields that were changed in its window (26 Dec 2026). Before, it sent all of them, so a new full name from an older page also put the old role back. A field that somebody else changed since is refused with a sentence, and nothing is saved. The new password is checked against the user name of now, or the new one when the same save changes it.
- Reading the mail account settings (GET `/email-config`) needs System Admin too, like the page that shows them. Before, IT Staff and IT Admin got the provider, the sender address and the account name from the route, with the password as stars.
- IT Staff: the same as IT Admin, but deleting feedback is refused (the check in DELETE /feedback/:id).
- The page list on the IT Admin card is read from the sidebar, so it stays right when a page is added. The texts were checked on a test copy with throwaway IT Staff and IT Admin accounts: every page they can open loads without a refused request, and each action above gave the answer written here.
- Add user starts with IT Staff (the least access) ticked. The windows are native dialogs (va-dialog): Escape closes them, the focus starts in the first field and goes back to the button that opened them, and a saved account shows a short note instead of an alert box.

**Account emails** (26 Nov 2026, Jun Kai)

- Every account has an email (migration 011, `admin_users.email`, unique). It is stored trimmed and in lower case; an account without one keeps NULL. The server adds the column by itself when the migration has not run yet.
- Add user asks for it. Edit user and the root's Edit my account can change it, but not clear it once set. Only the root changes the root's email. One email belongs to one account.
- The Users list shows each email, and a note says which accounts have none yet (they cannot reset a forgotten password).
- One password rule for adding, editing and resetting, checked by the server: at least 8 characters, at most 72 bytes (bcrypt ignores the rest), not the same as the username.
- A new email ends an open password reset of that account and sends a short note to the old address. A password set by an admin, or a soft delete, ends it too.

**A forgotten password** (26 Nov 2026, Jun Kai)

- "Forgot password?" on the login card: the username or the email of the account, then a 6 digit code from the email, or the link in it, then the new password twice.
- The answer to a request is the same whether or not the account exists, and the email is sent after the answer, so neither the words nor the time give an account away. When email is not set up on this PC, every name gets the same "not set up" answer.
- Only an active account with an email gets one; at most 5 emails per account per hour, 45 seconds apart (the page waits 60 seconds before "Send a new code", so only the limit of 5 an hour can hold that one back). When a limit holds an email back, the code and link of the last one keep working. The page never says whether an email was sent, because that would tell a stranger that the account exists.
- A reset lasts 15 minutes and a new request replaces it. After 5 wrong codes, or 10 in a day for the account across resets, the code stops working; the link keeps working for its owner. Every wrong, old or used up code gets the same answer, also for a name that does not exist, so a code check never tells whether an account exists. Only keyed hashes of the code and the link are stored (tables `admin_password_resets`, `admin_password_reset_failures`, migration 012), never the code or link.
- The link opens `/admin#reset=<token>`. The token is after "#", so it never reaches a server log, and the page removes it from the address bar at once. The link starts with the PC's own network address, never with the Host header a browser sends, so it only opens on the centre's network. The code works wherever the admin page opens.
- Saving the new password first deletes the reset (only one request can do that), so the code and the link stop working at the same moment. Then every sign-in of the account ends, including "keep me signed in", the sign-in lock of that username ends, and a "password changed" email goes to the account.
- Limits per address: 10 requests and 40 checks every 15 minutes.
- Audit log: PASSWORD_RESET_REQUESTED, PASSWORD_RESET_CODE_WRONG, PASSWORD_RESET_LIMITED, PASSWORD_RESET_EMAIL_FAILED, PASSWORD_RESET_DONE.
- Tests only: with `PASSWORD_RESET_TEST_OUTBOX=<file>` the reset emails are written to that file instead of being sent. Leave it empty on the kiosk PC.

**The default password** (23 Dec 2026, Jun Kai)

- database/schema.sql makes the account systemadmin with a password that everyone can read, because the code is public. While that password still opens the account, the admin server prints one line 20 seconds after its start, and the database card on System Health shows the same line as a yellow note to a System Admin. The other roles do not see it, because it says that a known password works.
- What to do: sign in as systemadmin, open Users, press Edit my account and set a new password. The line is gone when System Health loads its checks the next time. The root account cannot be deleted or switched off on the Users page, so a new password is the only way.
- The check reads the password from that file while the server runs, so it is not written in the code of the check, and it is never printed. It is compared like at the sign in, but nobody is signed in: the sign in limit and the audit log do not change. It is compared again only when the stored value of the account has changed.
- The line is a hint. The card keeps its own status, and there is no incident and no email. Without the file, the account or an answer of the database nothing is said.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/users` | backend/features/admin/routes.js |
| POST | `/api/admin/users` | backend/features/admin/routes.js |
| DELETE | `/api/admin/users/:id` | backend/features/admin/routes.js |
| PUT | `/api/admin/users/:id` | backend/features/admin/routes.js |
| DELETE | `/api/admin/users/:id/permanent` | backend/features/admin/routes.js |
| POST | `/api/admin/users/:id/restore` | backend/features/admin/routes.js |
| GET | `/api/admin/users/deleted` | backend/features/admin/routes.js |
| POST | `/api/admin/password-reset/request` | backend/features/passwordReset/routes.js |
| POST | `/api/admin/password-reset/verify-code` | backend/features/passwordReset/routes.js |
| POST | `/api/admin/password-reset/check-link` | backend/features/passwordReset/routes.js |
| POST | `/api/admin/password-reset/complete` | backend/features/passwordReset/routes.js |

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Change the seeded admin password on the wall PC.
- Fixed 19 Nov 2026: soft-deleted admins could still log in, and an admin who was signed in when the account was deleted stayed signed in for as long as the tab was open. Now `loginUser` (backend/core/auth.js) refuses an account in Deleted Users, which also covers every password re-check. `backend/core/adminSessions.js` ends the sign-ins of one account: `end(id)` gives the account the next number of a counter, every sign-in carries the number it began with, and a middleware right after the session setup in server.js empties any session of that account with a smaller number, so the next request answers 401 and the page shows "Your session ended. Please sign in again." It is called when an account is deleted, and when another admin changes an account's username, role or password, because a session holds the name and role from the sign-in. An admin who edits their own account stays signed in on that browser (the session takes the new name and role) and is signed out on other browsers. When somebody else changed or deleted the account while that edit was on its way, the sign in stays ended, and a sign in whose password was checked before the change gets no "Keep me signed in". A restored account signs in again as usual.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
