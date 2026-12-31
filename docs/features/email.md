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
together. One device gets at most half of them, see "The share of one device" below. The sign off form is open to everyone on the network and writes to the address that was typed in, so without a
limit one device could make the mail account send to strangers all day. Gmail stops an account for up to 24 hours after
500 emails in a day (Google's help pages, December 2026). The Lost & Found form is open to everyone too, and each report
sends one email to the centre's own address: at most 10 in 24 hours for each of the two servers. The other 30 are left for
the fault emails and password resets of the admins, which use the same account and are never counted or stopped.

- Above the limit a sign off is saved as always, but the visitor gets no email, and nothing sends that email later. The row of the sign off keeps email_sent = 0. The Maintenance page shows its email as failed, like any other email that was not sent. The terminal says once a day that emails to visitors are paused, and the server log has a line for each email that was not sent. That line is kept as a warning and not as an error (onPurpose in backend/core/log.js), so a busy day opens no incident about server errors, only a low one that says "New warning". The thank you page of the kiosk does not know about the limit and still says that the email was sent.
- A Lost & Found report above its limit is saved as always and shown on the Lost & Found page, only its email is missing. The terminal says so once a day. A restart of the server starts this count at zero.
- Emails go out again one by one, each time an older one is more than 24 hours old.
- The emails are counted from the sign offs (feedback.email_sent_at), so both servers count the same and a restart does not start at zero. When the clock of the PC was a day or more ahead and is put right, emails from that time count again once the clock reaches them. An email that failed does not count. An email that the other server is sending in the same moment is not seen yet, so the two servers together can go a little over 450. Near the limit an email of the last 2 seconds can count twice, so the last place can stay empty for a moment. When the database does not answer the count within 2 seconds, its last answer of the past hour counts, plus the emails this server sent since then. Without such an answer the email goes out, unless this server already sent 450 in the last 24 hours by its own list, which is empty after a restart.
- A Workspace account may send 2,000 emails a day. The limit is one number in the code, MAX_EMAILS in visitorLimit.js, so it can be raised when the centre uses such an account.
- The preview of the Email page sends nothing and does not count. POST /api/feedback/send-email (admins only, no page calls it) does not go through the limit. An email sent again with POST /api/feedback/feedback/:id/retry-email (admins only, "Send the email again" on the journey of a sign off) goes through it, but the other server does not count it when the sign off is older than 25 hours.

**The share of one device**

One address may use at most half of the visitor emails of 24 hours (225 of 450, worked out from MAX_EMAILS in visitorLimit.js).
The emails that went out or are on their way count, by the address of the connection the sign off came from (backend/core/requestAddress.js).

| Device | Emails in 24 hours |
|---|---|
| The kiosk PC itself, the VIP tablet, and a tablet with a name on the System Health page that reported in the last 10 minutes | only the 450 of all devices |
| Every other address | 225 |

- **A tablet with more than 225 sign offs in 24 hours needs a name** (System Health, Tablets). Every phone that opens the kiosk page is listed there too, so only the name says which ones are the centre's. A name takes nothing away from the other tablets.
- Tablets or phones behind one shared address (a router or a hotspot between them and the kiosk) count as one device.
- An email over the half is handled like one over the 450: the sign off is saved, the email is not sent and not sent later, and the thank you page does not know about it.
- The Email page says under the state of the mail account how many visitor emails were held back in the last 24 hours, when the last one was and why. Each server writes one line for each of them into its own log file (logs/app-events-server.jsonl and app-events-kiosk.jsonl), without the visitor and without the address of the device. The page says "not known" when one of the two files cannot be read. When the lines of a file do not reach back 24 hours, it says "at least" and names the time of the first line.
- The named tablets are looked up by their ids, and only when an address has used its half. When that lookup fails, the email goes out and only the 450 hold.
- The halves are kept in memory, so a restart of the server starts them again. The 450 are counted in the database and stay.

What this does not cover:

- Two devices together, or one that changes its address, can still use up the 450. Then nobody gets an email until places come free.
- A tablet reports without a sign in, with a random id that its browser made. A device that knows the id of a named tablet counts as that tablet.
- When a log cannot be written (a full disk), held back emails of that time are missing from the number on the Email page.

Sends the thank-you and badge emails through Gmail, Outlook or custom SMTP from the settings saved in the admin page; badge rules decide which badge a visitor earns. The badge is a part of the thank you email. Nothing sends an email of its own for a badge at the moment (sendBadgeEmail has no caller), so visitors do not see the texts of the Badge Emails page, and the page says so.

When the file with the mail account (backend/data/emailConfig.json) is damaged, the page says that the saved account cannot be read, and not that no account is set up. Both servers go on with the login that worked last. Only a server that starts while the file is damaged has none. A copy of the damaged file is kept before a new account is saved (see "A settings file that is cut off or damaged" in [parameters.md](parameters.md)). That copy can hold the old login, so it stays in backend/data: git ignores it and the data export leaves it out. A change of the mail account leaves a line in Audit Logs with who and when, never the account itself.

The line "Data retention" of the thank you email says "Kept until the centre deletes it" (31 Dec 2026), and the leaf on the tree wall says "Name shown while the record is kept". Before, both spoke of a long-term consent, but no screen asks a visitor for one: every new sign off is saved as long term, and it stays until staff or an archive run remove it (see [archive.md](archive.md)). Only sign offs from before that were saved as temporary say a number of days.

**Two admins with the Mail Account page open** (29 Dec 2026)

Until 29 Dec 2026 every save sent the whole form. When Anna had changed the sender address and Ben, with the page open since before, then changed only the SMTP username, his save put the old sender address back and nobody was told. Now a save says which account the page had read (`seen`), and `backend/features/email/accountSeen.js` compares that with the saved one, first before the mail server is asked and again after its answer.

- When any part of the account is another one now, nothing is saved and the mail server is not asked. A window says who saved it last and when, what every changed part is now and what it was before. The answer brings the account of now along, so the form then has the newer values and keeps what was typed. A second press of Save saves it. The card at the top and the preview are read again too.
- The account is refused as a whole, and not part by part as on Kiosk Settings, because the parts belong to one login.
- When the provider was changed meanwhile, the form stays at the own provider while something is typed in its fields, and the window says so.
- Another provider that is chosen in the list shows its saved account and not empty fields. So a port that nobody touched is never saved as 587, and what was typed there and given up does not come back with a refusal.
- While the account is read or the mail server is asked, nobody can type into the form or choose another provider, so what stands there is what is saved. That ends with the answer, or after a minute without one. After a save without an answer the page says that it is not known whether the account was saved. Save is grey while the account is read.
- When the page was left before the answer came, a save that was not taken is told as a short message on the page that is open then. A page that was opened again meanwhile reads the account once more when the save has ended.
- A password is never compared or told in clear. The page only knows whether one is saved. When a password was typed here, the window says that the saved one can be another one now too. A page without a new password just keeps the one that is saved.
- Who saved it last is only known for the time since the admin server started, else the window says that it is not known. Audit Logs has every save.
- A file that is damaged or cannot be opened is no change of somebody. The page says what is wrong with it when it is opened and when a save needs the saved password. When the whole login was typed, a damaged file is written new. A file that another program holds open can be read again when that program is done. If the file can be read again by then, the window says that this page did not have the account.
- What was typed for a provider that is not on the form stays there until the page is opened again. After a refusal the window names it.
- "Send test" always uses the saved account. When the page shows an older one, the line under the button says so and names the sender.
- An admin page that was open before this change came cannot save the mail account: it is asked to load the page again.

**Which login an email goes out with** (26 Dec 2026)

Two servers send emails, the main server (server.js) and the kiosk server (kioskServer.js), and the Mail Account page saves in the main server only. So each server looks before every email whether the file with the mail account is another one now, and reads it again only then. It compares the size and the times of the file, never its contents.

- A saved account is used by both servers from the next email on, without a restart.
- A file that cannot be read, that is cut off, or that names a provider the kiosk does not know, keeps the login that worked last. The next good file is used.
- An account that was emptied sends nothing any more, until there is one again.
- An email that is on its way ends with the login it started with.
- The line in the log at the start of a server says whether a mail account is loaded. Whether the mail server accepts it is shown on System Health and on the Mail Account page.

**A kiosk without a mail account** (27 Dec 2026)

The email is an extra, so a kiosk that nobody gave a mail account is a normal kiosk. `ofFile()` in backend/features/email/state.js says how the account stands. It looks at the settings file only, and it never gives out a value of it.

| Code | When |
|---|---|
| `not-set-up` | there is no file, or it holds no user, no password and no server address under any provider |
| `gone` | this server read the file before, and now it is not there. A file that held no account stays `not-set-up` |
| `unreadable` | the file is there and cannot be opened, is cut off, or names a provider the kiosk does not know |
| `incomplete` | something is typed in, but not all that the chosen provider needs |
| `set` | everything a login needs is there |

- While the code is `not-set-up`, no email is due. The sign off is saved as always, the tablet promises no email and the log gets no error line. Every other code is tried, because a running server can still hold the login that worked last.
- `GET /api/parameters` then says that both email switches are off, so the page of the visitors shows "Disabled" and "Visitor email disabled". The saved switches stay as they are. The page reads them once, when it is opened. **After a mail account is entered, load the page on every open tablet again.** The emails go out before that too, only the words on the tablet are old.
- "Send the email again", "Send test" and the email about a Lost & Found report answer that the kiosk has no mail account.
- A server that starts without the file makes a new one with nothing in it, so a lost account looks like none. The mail check then asks the database whether an email went out or a mail login worked in the last 30 days. When one did, the check fails with "The saved mail account is gone", and an incident opens when the next checks fail too, about 10 minutes after a start. When the database does not answer within 2 seconds, the check says "Not checked yet", and the next round asks again.

**One state for every page** (27 Dec 2026)

`current()` in the same file gives the state that System Health, Maintenance & Diagnostics, the Mail Account page, the incidents and the password reset all use: the code, whether it is a fault, the status, the time and the words. It asks the file first and then the newest login, whoever made it. A login only counts for the account it was made with, so after a change the answer is "Not checked yet".

| Code | Words on every page | Fault |
|---|---|---|
| `not-set-up` | Mail is not set up | no |
| `gone` | The saved mail account is gone | yes |
| `unreadable` | The saved mail account cannot be read | yes |
| `incomplete` | The saved mail account is not complete | yes |
| `not-checked` | Not checked yet | no |
| `too-old` | Not checked recently (Maintenance only, after about 40 minutes without a login) | no |
| `ready` | Ready to send | no |
| `not-sent` | The login works, but the newest visitor emails were not sent | yes |
| `refused`, `unreachable`, `later`, `certificate`, `other` | the five sentences in mailFault.js | yes |

- A fault is "down" on System Health, and an incident opens when the next check fails too. While the admin server still holds a login that works, a file that is gone or damaged only needs a look: "The admin server can still send for now". No incident opens then. The kiosk server holds a login of its own, and the admin server cannot see whether it still has one.
- A login that works does not prove that emails go out. When it works, the check also asks how the newest 3 visitor emails of the last 30 days ended. When none of them went out, every page says so in amber, and no incident opens for it. Only an email that goes out takes the amber away: to any visitor after the newest failed one ended, or with Send test. A repaired login alone does not. Every page that shows a kept answer, and the visitor path check, ask the database again for this, without a new login (`lookAgain` in health/checks.js). `seenAt` says when it last answered. Emails that the kiosk's own limit held back do not count, because the mail server never saw them.
- Many logins in a short time can make the mail server lock the account. So with the same answer again the next login waits 1, 5 and then 15 minutes, for every page, and until then "Check again" shows the last answer. `nextAt` says from when a new one can be made, and it is null when that is now. Another answer, another account, a test email that went out and 16 quiet minutes start with 1 minute again. The checks in the background do not make the wait longer, and neither does a login to a server that cannot be reached. When an email failed since the last login because the mail server could not be reached, an open incident of server errors makes one login already after a minute. It does so once in each wait, and never after a refused login. When an email of a visitor went out after a login that failed, the mail server may work again: then the next page that asks, or the visitor path check, makes a new login at once, also during a pause. That happens only once while the login keeps failing, because the other server can still send all the time.
- The incident of a file that is gone, damaged or not complete has that as its title, and its steps say to enter the account again. When somebody took the account out on purpose, "False alarm" keeps it quiet while the PC runs.
- When a page sees that the mail works again, or that it fails again, the next round of the background check takes that in. So the incident closes about 15 minutes after a repair, and it stays or comes back while the newest login fails.
- `ofRow()` reads the words of rows, incidents and visitor checks that were saved before. A row says what it said then.

**Why the email of a sign off did not go out** (29 Dec 2026)

When the first try of a visitor's email fails, one word of a fixed list is kept with the sign off, in `submission_traces.email_why` (migration 029). backend/features/email/mailWhy.js makes the word and also its sentence, so the sheet of a sign off, the answer to "Send the email again" and the guide of a burst of errors on the Maintenance page all say the same.

| Word | What happened | What the page says to do before it is sent again |
|---|---|---|
| `refused`, `certificate`, `login`, `account` | the login was refused, the certificate was not accepted, the login failed in another way before the email had begun, or there was no working mail account | look on the Mail Account page whether the login works now |
| `unreachable`, `lost`, `slow` | the server could not be reached, the connection broke before it had the whole email, or it took too long | look whether the server PC has internet |
| `later`, `day` | the server asked to try again later (a 4xx answer), or its daily limit is reached | wait an hour, or until the next day |
| `address`, `own` | the server refused the address for good (a 5xx answer with 5.1.1 to 5.1.10, but not 5.1.7 or 5.1.8, which are about the sender), or the kiosk itself saw that it is no address | look whether the address is right, because sending it again ends the same way |
| `no` | the server refused this email for another reason | sending it again can end the same way |
| `limit`, `share` | the limit of the kiosk was reached, or one device had used its half | wait, or send it from another device |
| `unsure` | the kiosk had read its whole email to the end for the server, but no answer came | ask the visitor whether it arrived, because a second one can arrive twice |
| `off` | both visitor emails were switched off after the visitor was told that one comes | |

- The word comes from the codes of the error. The text of the mail server is only compared with two patterns, for the address and for the daily limit. It is never kept or shown, because it can hold the address of the visitor. An address in it is left out before the comparison. `wordOf()` lets nothing pass that is not in the list.
- How does the kiosk know that the server can have the whole email? The mail library makes the email after the login and reads it to its end only after the server agreed to take it. `watch()` notes both moments for each email. When the end was not read, the email surely did not go out. When it was read and no answer came, parts of a small email can still have been on their way. So nobody knows whether it went out, and the page says that.
- "The mail server took it" still does not mean that it arrived.
- The word has a write of its own after the row (backend/features/trace/emailWhy.js), and nothing waits for it. A write that fails is tried again every 5 seconds, like a row. Until then, and before migration 029, only the word is missing and the page says what it said before. So a sign off without a word is one whose reason is not known, and that includes every sign off from before this change.
- A feedback number can be given again after the table was emptied. So a sign off without a word takes an older one away.
- The word is about the first try. When staff send the email again and that fails, the open page says why, and it is not kept. After a refresh the sheet only says that staff tried it and that nothing confirmed it.
- The lists ("Recent feedback", "Find a sign off"), the live twin and the count in the incident file only know that the first email failed, not the word. The word goes with its row after 30 days.

**Visitors still without their email** (29 Dec 2026)

The kiosk tries each visitor email once. Until 29 Dec 2026 the visitors whose email failed were forgotten when the incident of the mail server closed itself: the Dashboard was green again, and nothing said that somebody still had to send these emails. Now `backend/features/trace/emailsLeft.js` keeps them for 7 days. "Needs you" on the Dashboard has one row with their number, and its button opens their list in the sheet "Find a sign off" (`GET /api/admin/twin/emails-left`). Each row says why the email did not go out and when staff last tried it. A click opens the sign off, and "Send the email again" is there. Nothing is sent without a person, and the limits of the kiosk for visitor emails stay.

Who is in the list: a sign off of the last 7 days whose first email failed, or whose first try has no end on record, with a record that is there and holds an address. A sign off without any note about a first try comes in when staff tried to send its email and it failed. Who leaves it:

- An email went out. The record or Audit Logs say so.
- The address was not accepted. The kiosk itself found that it is no address, or the mail server refused it and took another email (a good test email counts too) after that. Before another one went out, the mail server can be refusing everybody, so the visitor stays (the same rule as in the guide of a burst of errors).
- The answer of the mail server was lost twice, the second time after staff had asked the visitor and sent it again. After one lost answer the list says to ask the visitor first, because the email can have arrived.
- The record was deleted or switched off, or 7 days are over.

A try of staff that failed does not take a visitor out, because a login that was refused again helps nobody. Audit Logs keep whether such a try surely failed (`RESEND_VISITOR_EMAIL_FAILED`) or its answer was lost (`RESEND_VISITOR_EMAIL_UNSURE`). A try from before 29 Dec 2026 counts as one that failed. More about its reason is not kept.

When none can go out now, the row on the Dashboard is grey, says why ("They have to wait. Cannot log in to the mail server.") and does not count as something that needs somebody. That is so while both visitor emails are switched off, while no mail account is set up or the newest mail check found a fault, while the limit of all devices together is reached, and while the mail server asked for time (an hour, or until the next day). A mail check that is old or was not done stops nothing, and neither does a refused login from before the newest email that went out. When the saved account is gone but the server still holds a login that works, the row stays amber, because the emails can go out. A sign off where the visitor is asked first never waits for a time that the mail server asked for. The reading of all this waits 3 seconds at most. When it fails, the row says that the emails could not be checked.

The list only knows sign offs whose steps are recorded (`submission_traces`). It leaves out a sign off that has no first try on record until staff tried to send its email, and one that was made while no mail account was set up. The sheet of such a sign off still says what is known.

**The two switches of the visitor email** (Kiosk Settings, step 8, 26 Dec 2026)

| Photo thank you email | Badge details in the email | What a visitor gets |
|---|---|---|
| on | on | the email with the photo and the badge |
| off | on | the email with the badge, without the photo |
| on | off | the email with the photo, without the badge |
| off | off | no email, and the sign off is saved as always. Only an email that waited or is sent again leaves a warning in the server log |

Both servers look at the switches when an email goes out, so an email that waited, or one that is sent again, follows them too. Without the photo the built in sentence about it goes as well, but an introduction in staff's own words is sent as it is. The preview on the Mail Account page is always built.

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
- Fixed 26 Dec 2026: the log and GET /api/test-email-service said that the email service was ready without any mail account, and the kiosk server kept the old login until it was started again.
- The custom provider insists on a user and a password, so a mail server without a login cannot be used.
- Save on the Mail Account page signs in to the mail server with the new settings first (checkMailAccount in backend/features/email/service.js, at most 15 seconds) and saves them only when the server accepts them. No email is sent. A server that keeps sending lines without an end holds its own connection open after that, until it stops. The page says when the server refused the login. For everything else it says that the sign in did not work, with a short error code and what to check. The old account stays in use. So a new account cannot be saved while the kiosk has no internet.
- "The mail server accepted the settings" is all that this check proves. A custom mail server that offers no login accepts every password, and a server can still refuse a sender address or an email later. Send test proves the whole way.
- When the custom server name changes, the saved password is not sent to the new server: the page asks for the password again.
- Fixed 12 Nov 2026 (confirmed 19 Nov 2026): the visitor name was inserted raw into the thank-you HTML. The name and the pledge are escaped.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
