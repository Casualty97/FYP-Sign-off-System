# Email and badges

**Owner:** Role 3, Jun Kai

**Where the code is**

Look (12 Nov 2026, picked from mockups): a status line on top says whether the kiosk can send email (the System Health login check; Check again re-runs it), how many thank-you emails went out in the last 7 days (feedback.email_sent_at) and how the last test went (backend/data/email-last-test.json, no address kept): GET /api/admin/email/status, which never returns a password. Beside the settings, a preview shows the real thank-you email for a sample visitor: GET /api/admin/email/preview calls sendThankYouEmail with visitOptions.previewTransport, a stand-in transporter that keeps the message instead of sending it (real sends are unchanged).

- backend/features/email/service.js (transport, badges, templates), configStore.js, templateStore.js
- email routes still inside backend/features/admin/routes.js and backend/features/feedback/routes.js
- frontend/admin/js/email.js

**What it does**

The email account set up on this page also sends the emails of a forgotten admin password (the code and link, "your
password was changed", and "your email was changed" to the old address): see docs/features/users.md.

The emails to visitors have a limit (backend/features/email/visitorLimit.js): at most 450 in any 24 hours, all devices
together. One device gets only a share of them, see "The share of one device" below. The sign off form is open to everyone on the network and writes to the address that was typed in, so without a
limit one device could make the mail account send to strangers all day. Gmail stops an account for up to 24 hours after
500 emails in a day (Google's help pages, December 2026). The Lost & Found form is open to everyone too, and each report
sends one email to the centre's own address: at most 10 in 24 hours for each of the two servers. The other 30 are left for
the fault emails and password resets of the admins, which use the same account and are never counted or stopped.

- Above the limit a sign off is saved as always, but the visitor gets no email, and nothing sends that email later. The row of the sign off keeps email_sent = 0. The Maintenance page shows its email as failed, like any other email that was not sent. The terminal says once a day that emails to visitors are paused, and the server log has a line for each email that was not sent. That line is kept as a warning and not as an error (onPurpose in backend/core/log.js), so a busy day opens no incident about server errors, only a low one that says "New warning". The thank you page of the kiosk does not know about the limit and still says that the email was sent.
- A Lost & Found report above its limit is saved as always and shown on the Lost & Found page, only its email is missing. The terminal says so once a day. A restart of the server starts this count at zero.
- Emails go out again one by one, each time an older one is more than 24 hours old.
- The emails are counted from the sign offs (feedback.email_sent_at), so both servers count the same and a restart does not start at zero. When the clock of the PC was a day or more ahead and is put right, emails from that time count again once the clock reaches them. An email that failed does not count. An email that the other server is sending in the same moment is not seen yet, so the two servers together can go a little over 450. Near the limit an email of the last 2 seconds can count twice, so the last place can stay empty for a moment. When the database does not answer the count within 2 seconds, its last answer of the past hour counts, plus the emails this server sent since then. Without such an answer the email goes out, unless this server already sent 450 in the last 24 hours by its own list, which is empty after a restart.
- A Workspace account may send 2,000 emails a day. The limit is one number in the code, MAX_EMAILS in visitorLimit.js, so it can be raised when the centre uses such an account.
- The preview of the Email page sends nothing and does not count. POST /api/feedback/send-email (admins only, no page calls it) does not go through the limit. An email sent again with POST /api/feedback/feedback/:id/retry-email (admins only, no page calls it) goes through it, but the other server does not count it when the sign off is older than 25 hours.

**The share of one device**

Without shares one phone with a small script used up a quarter of the 450 emails in ten minutes, and four of them all. The
numbers are constants at the top of visitorLimit.js. Each counts the emails of the last 24 hours that went out or are on
their way, by the address of the connection the sign off came from (backend/core/requestAddress.js).

| Device | Emails in 24 hours |
|---|---|
| The kiosk PC itself, a tablet with a name on the System Health page that reported in the last 10 minutes, and the VIP tablet | no share, only the 450 of all devices |
| Every other address, when at least one tablet has a name | 50 (a teacher can sign off a whole class on one phone) |
| All these other addresses together, when at least one tablet has a name | 300, so the last 150 stay for the centre's own devices |
| Every address except the PC and the VIP tablet, while no tablet has a name | 150 |

- **Give every tablet of the centre a name** (System Health, Tablets). Every phone that opens the kiosk page is listed there too, so only the name says which ones are the centre's. While no tablet has a name, three devices can still use up the 450. When only some tablets have a name, the others stop at 50.
- An email over a share is handled like one over the 450: the sign off is saved, the email is not sent and not sent later, and the thank you page does not know about it.
- The Email page says under the state of the mail account how many visitor emails were held back in the last 24 hours, when the last one was and why. Each server writes one line for each of them into its own log file (logs/app-events-server.jsonl and app-events-kiosk.jsonl), without the visitor and without the address of the device. The page says "not known" when one of the two files cannot be read, and "at least" when one of them starts less than 24 hours ago.
- The tablets are looked up only when an address has used 50 emails or all other addresses 300. When that lookup fails, the email goes out and only the 450 hold.
- The shares are kept in memory, so a restart of the server starts them again. The 450 are counted in the database and stay.

Known limits of the shares:

- A tablet reports to the server without a sign in, with a random id that its browser made. Somebody who gets the id of a named tablet (for example from the browser of that tablet) can report with it. His address then counts as that tablet, and the real tablet has only the share of 50 until its next report, at most a minute later.
- Phones that reach the kiosk through one shared address (a router or a hotspot between them and the kiosk) count as one device.
- Somebody who changes his address gets a new share each time. The 300 for all unknown addresses stop him, and then the phones of real visitors get no email either until places come free.
- When a log cannot be written (a full disk), held back emails of that time are missing from the number on the Email page.

Sends the thank-you and badge emails through Gmail, Outlook or custom SMTP from the settings saved in the admin page; badge rules decide which badge a visitor earns.

When the file with the mail account (backend/data/emailConfig.json) is damaged, the page says that the saved account cannot be read, and not that no account is set up. The kiosk keeps the login it already uses until it restarts. A copy of the damaged file is kept before a new account is saved (see "A settings file that is cut off or damaged" in [parameters.md](parameters.md)). That copy can hold the old login, so it stays in backend/data: git ignores it and the data export leaves it out. A change of the mail account leaves a line in Audit Logs with who and when, never the account itself.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/badge-email-templates` | backend/features/admin/routes.js |
| PUT | `/api/admin/badge-email-templates` | backend/features/admin/routes.js |
| GET | `/api/admin/email-config` | backend/features/admin/routes.js |
| PUT | `/api/admin/email-config` | backend/features/admin/routes.js |
| POST | `/api/admin/email-config/test` | backend/features/admin/routes.js |
| POST | `/api/feedback/send-email` | backend/features/feedback/routes.js |
| POST | `/api/feedback/test-email` | backend/features/feedback/routes.js |
| GET | `/api/test-email-service` | backend/kioskServer.js |

**Task-sheet items for this feature**

- Set the sender email address from the admin page (exists: Email Management, sender field).

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Credentials live in backend/config/defaults/emailConfig.json (tracked from the previous team) and are copied to backend/data/ at boot; rotate them.
- initEmailService always reports success, so the startup log and GET /api/test-email-service lie (service.js 1085).
- The transport reloads only in the server.js process; the kiosk server keeps stale credentials until restart; the custom provider insists on user+pass.
- Save on the Mail Account page signs in to the mail server with the new settings first (checkMailAccount in backend/features/email/service.js, at most 15 seconds) and saves them only when the server accepts them. No email is sent. A server that keeps sending lines without an end holds its own connection open after that, until it stops. The page says when the server refused the login. For everything else it says that the sign in did not work, with a short error code and what to check. The old account stays in use. So a new account cannot be saved while the kiosk has no internet.
- "The mail server accepted the settings" is all that this check proves. A custom mail server that offers no login accepts every password, and a server can still refuse a sender address or an email later. Send test proves the whole way.
- When the custom server name changes, the saved password is not sent to the new server: the page asks for the password again.
- Fixed 12 Nov 2026 (confirmed 19 Nov 2026): the visitor name was inserted raw into the thank-you HTML. The name and the pledge are escaped.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
