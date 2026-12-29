# Admin page shell and the big admin router

**Owner:** Role 3, Jun Kai (lead); each route group belongs to the role listed on its page

**Where the code is**

- backend/features/admin/routes.js: the former adminRoutes.js, 8.7k lines, still one file
- frontend/admin/admin.html, admin.css, js/core.js, js/navigation.js, js/init.js, js/dashboard.js, js/unsaved.js

**What it does**

The login card has "Forgot password?": a code or a link by email resets the password (docs/features/users.md).

Login, session timeout, navigation between the admin pages, the dashboard with its charts and alerts, and the feedback data table. The router file still holds every admin route group; each owner extracts theirs into backend/features/<feature>/routes.js when they first work on it (see "Extracting a route group" below).

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/admin` | backend/server.js |
| GET | `/admin/` | backend/server.js |
| GET | `/api/admin/dashboard` | backend/features/admin/routes.js |
| GET | `/api/admin/feedback` | backend/features/admin/routes.js |
| GET | `/api/admin/feedback-stats` | backend/features/admin/routes.js |
| DELETE | `/api/admin/feedback/:id` | backend/features/admin/routes.js |
| PUT | `/api/admin/feedback/:id` | backend/features/admin/routes.js |
| GET | `/api/admin/feedback/:id/questions` | backend/features/admin/routes.js |
| GET | `/api/admin/intervention-alerts` | backend/features/admin/routes.js |
| GET | `/api/admin/journey-passport` | backend/features/admin/routes.js |
| POST | `/api/admin/keep-alive` | backend/features/admin/routes.js |
| GET | `/api/admin/leaf-pledge-trends` | backend/features/admin/routes.js |
| POST | `/api/admin/login` | backend/features/admin/routes.js |
| POST | `/api/admin/logout-audit` | backend/features/admin/routes.js |
| GET | `/api/admin/nick-usage-analytics` | backend/features/admin/routes.js |
| GET | `/api/admin/school-summary` | backend/features/admin/routes.js |
| GET | `/api/admin/sign-in-settings` | backend/core/idleSignOut.js |
| PUT | `/api/admin/sign-in-settings` | backend/core/idleSignOut.js |
| GET | `/api/admin/test-db` | backend/features/admin/routes.js |
| POST | `/api/admin/verify-password` | backend/features/admin/routes.js |
| GET | `/api/admin/visitor-trends` | backend/features/admin/routes.js |

**Task-sheet items for this feature**

- Health monitoring including the LLM (Ollama) status.
- Hardware usage graphs with statistical forecasting (no AI).
- Policy-based hibernation, archive workflow, install and uninstall scripts, hide the email-pattern setting, set the sender address (see the archive, serverControl, email and parameters pages).

**Dashboard** (since 4 Dec 2026 one board of widgets that each admin arranges, see docs/features/dashboard.md; the tabs below are gone, their cards are widgets now)

**Dashboard, Visitors tab** (26 Nov 2026, Jun Kai; it replaces the old Visitors and Journey Passport tabs, so the Dashboard has three tabs: Overview, Visitors, System)

- Four tiles: visitors who left feedback (from GET /api/admin/journey-passport), and of all feedback how much left an email, took a photo and was kept long term (from GET /api/admin/feedback-stats). The note under each says what it is counted against, for example "of 52 feedback".
- Journey Passport: a bar for each of the six milestones (First Feedback, First Pledge, Photo Keepsake, Community Liked, Repeat Visitor, Topic Explorer) and each of the six pledge topic badges, as "N of all visitors", with a few words on what earns each one. The text above says the most stamps there are (12) and the average.
- Last 6 days: leaves and pledges per day as a small table with a total row (GET /api/admin/leaf-pledge-trends).
- Most stamps: the 10 visitors with the most stamps, with the stamp names, their feedback, pledges and likes and the last visit. On a phone each visitor becomes a small block.
- No visitors yet, or a failed load, shows a sentence (and Try again) instead of empty bars.
- Fixed in buildJourneyPassport (backend/features/admin/routes.js, code by Nick): the stamp totals counted visitors without feedback, so Repeat Visitor said 35 next to 31 repeat visitors; the totals now count the same visitors as the summary. The query only takes visitors with active feedback and has no row limit any more (LIMIT 1200 cut the counts on a busy kiosk). Every pledge topic is listed, 0 too, the stamp and topic keys are sent, `summary.maxStamps` says 12, and the list holds 10 visitors instead of 6.
- Checked with build-check/check-visitors.js (22 steps, throwaway visitors with 12, 7 and 1 stamps, a very long name, no name and one without feedback).

**Small pictures in the Feedback list** (24 Dec 2026, Jun Kai, backend/features/admin/photoThumb.js)

- GET /api/admin/feedback/:id/thumb/raw or /processed makes a small picture of a stored photo, so a page of 25 rows does not load 50 full photos. The 400 pictures made last are kept in memory, each until its file changes.
- Only a real PNG, JPEG or GIF (a boomerang) is read. The server looks at the first bytes of the file and not at its name, because a file from before 24 Dec 2026 can be anything.
- A photo may have 65 million pixels. Phones and cameras normally take up to 64 million. A photo from the special 108 or 200 million modes of some phones is not read, because a picture of that size can need very much memory. The kiosk page never stores one: it makes every uploaded photo at most 1600 pixels wide and high.
- A JPEG can be stored in several passes and a GIF holds several pictures, and each of these parts takes time to read. A photo normally has 1 to 14 passes and a boomerang up to 24 pictures. A file with more than 200 passes or 10,000 pictures is not read (`tooManyParts` in backend/core/photoFiles.js).
- One small picture is made at a time. A photo that is slow to read then holds up only the other small pictures, not the pages of the kiosk.
- When a photo is not read, the list shows its "no photo" box. The photo itself stays where it is and can still be opened, downloaded and deleted.
- The server reads the file into memory and closes it before it makes the picture. Before, the file of a boomerang stayed open, and Windows refused to delete it when its record was deleted.

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Fixed 19 Nov 2026: 36 routes of `backend/features/admin/routes.js` answered without a sign-in ("only 39 of about 108 admin routes use auth.requireAuth"). Now every route of that file starts with `auth.requireAuth` (any signed-in admin role: the dashboard numbers, the feedback list, the overlay and question lists, the email decrypt) or `auth.requireAuth, auth.requireAdmin` (system admin: users, VIPs, archive, audit log, every change to overlays and questions, the old download routes). Only `/login` and `/logout-audit` have none. The handlers used to take "who is asking" from an `x-username` header that fell back to `systemadmin`; they now use the admin of the session. The `/admin` routes of `backend/features/pledgeboard/routes.js` got their sign-in check the same day (see pledgeboard.md). Since 23 Dec 2026 `tests/unit/adminSignIn.test.js` loads every router that the two servers use and fails when an admin route answers without asking for the sign-in first. It also holds the short list of routes that are open on purpose.
- Fixed 19 Nov 2026: three queries used a feedback.rating column that does not exist (the count in GET /api/admin/test-db and the Rating column of the two old CSV downloads).
- Fixed 19 Nov 2026: wrong passwords at the sign-in are limited (`backend/core/loginLimit.js`: 5 for one username from one address in 15 minutes, 20 from one address; the lock lasts 15 minutes and is kept in memory). The login page shows "Too many wrong passwords. Try again in N minutes." and the audit log gets a LOGIN_LOCKED line.
- Fixed 23 Dec 2026: that limit also holds for tries that arrive at the same moment. Before, 300 wrong passwords sent together were all looked at, because each one was only counted after the slow password check. Now a try gets a place before its password is looked at (at most 5 places for one username from one address and 20 for one address, less the wrong passwords so far). A try without a place waits for one, so many right sign ins at once from one shared address all work. A try that has no answer after 45 seconds gets "The sign in took too long to check, so nobody was signed in. Please try again in a minute.". `POST /api/admin/download-photos` answered a wrong password as a failed ZIP, which the limit on wrong passwords did not count; it now answers 401 like the other downloads. A username is counted without capitals, accents, full width letters and characters that print nothing, because MySQL finds the same account with them (letters such as đ and ø still count as another name, so there the limit of the address holds). When the limit of the address is the reason, the login page shows "Too many wrong passwords from this network. Try again in N minutes.". A wrong password that is found out after the 45 seconds has its LOGIN_FAILED and LOGIN_LOCKED lines in the audit log too.
- Fixed 27 Dec 2026: deleting one feedback needs the own password on the server too. Before, only the window of the page asked for it, and `DELETE /api/admin/feedback/:id` deleted for every signed in IT Admin or System Admin who sent the request another way. A wrong one is refused, written to the audit log and counted by the limit of 20 in 15 minutes. A page that was opened before the update has to be loaded again to delete.
- Fixed 19 Nov 2026: `/uploads` asks for a sign-in (`backend/core/uploadsGate.js`), except for the browser that just saved the file. `/api/server-info`, `/api/network-interfaces`, `/api/test-db` and `/api/test-email-service` answer a signed-in admin or a request made on the PC itself (`backend/core/localPc.js`).
- Fixed 19 Nov 2026: `/tree/tree.html` and `/3dTree/3dTree.html` are sent to their gated routes (`backend/core/pageGates.js`). The pledgeboard page is still a plain file, and the kiosk server has no gates.
- Fixed 26 Dec 2026: the admin server sent phones and Android tablets from /pledgeboard back to the kiosk page. It asked for a session flag that nothing set. The kiosk server never asked for it.
- getSelectedIP falls back to the first adapter unless one is literally named "Wi-Fi 2" (server.js 227); set SERVER_IP on the wall PC.
- kioskServer.js has drifted from server.js (no page gates, different static handling) if the wall browser is pointed at :3003.
- Fixed 19 Nov 2026: restart-app.bat and startup-monitor.bat could double-launch the servers. The monitor looks twice, 10 seconds apart, before it starts them; restart-app.bat is unchanged. Tested with a stand-in copy of the monitor, not with the real programs.
- Dashboard kiosk status poller was removed because its elements never existed; the Kiosk Server badge is updated by checkServerStatus instead.
- scripts/setup: Simulation_Generator stores bare filenames in photo_path (the app expects photos/<file>) and needs pngjs, which is not a dependency; Purge_Actuator "CLEAR ALL TEST DATA" leaves photo files and several tables behind.

**Extracting a route group from routes.js**

1. Create `backend/features/<feature>/routes.js` with an Express router and move your `router.get/post/...` blocks and the helpers only they use into it.
2. Helpers shared with other groups stay in `backend/features/admin/routes.js` and are exported from it (or move to `backend/core/`).
3. Mount the new router in `backend/server.js` under `/api/admin` **before** the big router so the registration order is preserved, run `npm run routes:update`, and check that the snapshot only changed the "Registered in" column.
4. `npm run check` and `npm run smoke` must pass; ESLint `no-undef` tells you which helper you forgot to import.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.

## An admin page that was opened earlier never undoes what somebody else saved (26 Dec 2026)

An admin page holds the settings as they were when it was opened. Until 26 Dec 2026 a save sent all of them back. When Anna saved a setting while Ben had the same page open, the next save of Ben put the old value back, and nobody was told. This could switch the deletion of visitor data on again, or make somebody a System Admin again who had just lost that role.

Now a save sends, next to the new values, a list called `seen`: what each setting that it saves was when the page was opened. `backend/core/olderPage.js` compares that list with what is saved now. When a setting is something else now, and not what this page chose too, the server answers 409 with `changed` (the names) and `now` (the values), and writes nothing. Lost & Found has a check of its own, because there it is one status. A request without `seen` (a script, or the wall layout) is saved as before, only for the mail account it is refused.

| Page | What a save sends | When somebody else changed it in between |
|---|---|---|
| Kiosk Settings, and the cards of Tree Settings that share its save | only the settings that were changed on the page. A time and its unit count as one setting, and so do Screen size, its width and its height | another setting: both stay. The same setting: a window shows what it was, what it is now and what this admin chose, and asks which one to keep |
| Users | only the changed fields | the same field: refused with a sentence in the window |
| Lost & Found | the new status and the status that the page showed | refused. The page says what the report is now, who marked it and when, and loads the list again |
| Pledgeboard | the decision and the one that the page showed | another decision: refused with a sentence |
| Detection settings | only the changed settings. The detectors count as one setting, and so do the fixes, the AI adviser (its switch and its model) and who to call (the name and the number) | the same setting: refused with a sentence |
| Hardware settings | only the changed numbers and the lines of the changed parts | the same number or part: refused with a sentence |
| Mail Account | the whole form | any part of the account: refused. A window says who changed what, the form takes the newer values and keeps what was typed ([email.md](email.md)) |
| Visitor Data Archive, Start Screen Text, Badge Emails | the whole form | any setting of that form: refused with a sentence |
| Feedback QR Code | reads the saved texts again right before it saves its switch | the texts stay |
| Photo Timer, the sign out time, the offline time of the tablets, the AI switches | one value | the last save counts, as before |

- The sentence says that the change was not saved and that F5 shows what is saved now. Load the page again and make the change once more.
- Nothing changed on Kiosk Settings or in the edit window of a user: nothing is sent, and the page says so. Kiosk Settings then shows what is saved now.
- A second click on Save while the first save of Kiosk Settings is still on its way does nothing. What is typed in the meantime stays on the page as a change that is not saved yet. When somebody else had changed that same setting, the window asks about it right after the save.
- Tree Settings puts the typed values back after each of its saves, because a save fills the form again. It only puts back what was changed on the page, so the other fields show what is saved now. The 3D fields are still put back as they were, except Maximum Visible Leaves, Time at the bottom middle and the tree stage, which both trees share: they follow the answer to the question. "Go back", and a shared save that is refused or fails, also stops the saves that would come after it.
- The Detection settings window stays open after a save. The fields that were not saved still count as opened with the values that they show.
- A settings file that is damaged is written new with every setting of the form, as before (docs/features/parameters.md). While it is damaged, a save of only some settings is refused, because the other ones would become the built in ones. When the file is cut off after Kiosk Settings was opened, its save still works: the server adds the settings that it read last, and after a restart, when it only has the built in ones, the page sends every setting as it shows them. When only a few values in the file cannot be used, that save is refused until the page is loaded again (F5) and shows the note about them, because the older page does not know what the others are now. The Detection settings window does the same after a restart.
- In `frontend/admin/js/uiKit.js`, `uiOnlyChanged()` makes the list and `uiKeepWhich()` is the window that asks.
- Not covered: the 2D and 3D display settings of the tree and the wall layout. They have a save of their own that still sends their whole group. When a value was saved that way and somebody else sets it back to exactly the old one, the next shared save of the same page brings it back without a question. The Questions page is not covered here either.

Tests: tests/unit/olderPage.test.js.

## The number of a visitor's feedback (29 Dec 2026)

Other pages name a sign off by its number ("sign off 15"). The Feedback page and the Archived Feedback page know it too (frontend/admin/js/submissionList.js).

- The side panel starts with "Feedback 15" and the time to the second, because two visitors can sign off in the same minute. In the table the same words show when the mouse rests on the date.
- The search takes the number as well: "15", "#15", "sign off 15" or "feedback 15". That one comes first and has its number under the date, because "15" also stands in many dates and answers.
- `#feedback=15` and `#archive=15` open that visitor: the page of the table, the row and the panel. When the search or a filter leaves it out, they are cleared and the page says so. When the number is not there any more, no panel opens and the page says that it may have been archived or deleted. While the list loads, the panel of another visitor is closed.

## Ratings on the Feedback pages (29 Dec 2026)

A visitor who only tapped a rating used to stand in the column Typed feedback as "4". The Feedback page, the Archived Feedback page and their side panel now say what it is (frontend/admin/js/submissionList.js).
In the side panel only typed words stand under Typed feedback. A rating and a chosen option stand under Questions and answers, each under its question.

- "Rated 4 of 5" when the visitor gave nothing else. When the row shows typed words or a chosen option, the rating stands beside the number of answers: "2 answers, rated 1 of 5". With more than one rating question it is the lowest one: "Lowest rating 2 of 5".
- The question says that an answer is a rating (`question_type`), so a visitor who typed "4" still has "4" there. The database keeps no end of a scale. The kiosk page always draws five buttons, so only 1 to 5 get "of 5", and any other value stands there as it was saved.
- Until 26 December 2026 the kiosk page could send the rating of the visitor before (see [feedback.md](feedback.md)), and the server cannot see which ratings that were. Such a sign off keeps its number and gets a question mark: "Rated 4 of 5?", "2 answers, rated 1 of 5?". The mouse on the cell shows why, and the side panel says "Rated 4 of 5 (not sure)" with the same sentence. With "(not sure)" in the list five of nine rows were up to 20 px higher in a window of 1366 px.
- From when a rating is sure comes from the database (backend/features/admin/feedbackList.js): migration 027 came after the repair, so the server that applied it had the repaired page. A tablet that had the old page open during the update keeps it until it loads itself again, so one day more is not sure. That day is a choice and no measurement.
- Only a database that shows that it was new at 027 needs no such day: its first migration and its first account are at most ten minutes older than 027, and no sign off came before it. No clean up deletes the first account, so a kiosk whose old sign offs are all gone still shows that it was in use. When that account is gone the database shows nothing, and the day counts too. A backup that is put back and a database on a new PC keep these times.
- When the time cannot be read, no rating is sure and the list still loads. The same goes for a kiosk in use whose clock was wrong at 027 (a time before 26 December 2026).
- The search on both pages finds a rating as the list says it: "rated 1", "rated 1 of 5", "lowest rating". It takes whole words, so "ted" finds a visitor and no rating. With a question mark, "rated 1 of 5?" or "rated 1?", it finds only the ones that are not sure. A search without a letter, such as "5", finds what it always found.
- Not covered: the CSV export and the Visitor Data Archive give the saved number without this remark. A sign off that was saved while the clock of the PC was ahead counts by that wrong time. A new and empty database on a PC whose tablets still show the page of an older kiosk looks like a new installation, and a page that stays open for more than a day after the update still counts as new.

Tests: tests/unit/feedbackList.test.js.

## Typed settings are not lost without a question (26 Dec 2026)

Until 26 Dec 2026 a click on another page of the menu threw away what was typed and not saved, on most pages without a word. A refresh and a closed tab did the same. Now `frontend/admin/js/unsaved.js` asks, in the same way on every page.

What the admin sees:

- The menu, Back, Forward and an address with # ask "Leave without saving?" and name what is not saved. "Stay" is the default and has the keyboard. It keeps the values, the place on the page and the address. "Leave without saving" opens the page that was clicked.
- A refresh and a closed tab ask with the question of the browser.
- Logout, and "Sign out now" in the warning before the sign out, ask too. The end of a session, a sign out by the server and a role that may not open the page any more never wait for an answer.
- Reset, Refresh and Reload ask "Discard your changes?", with the words of Discard on Tree Settings.
- Nothing is asked when nothing differs: a value that was changed back, a value that the page filled in, a search, a filter, a folded part or a preview.

How a typed value is told apart from a loaded one: the page keeps a list of what it wrote into its own fields last (`unsavedBase`). It is made when the page opens, after each load and after a save that worked. A field that holds something else than its value in that list was changed by a person. Events are not counted, so a value that was changed back is no change.

- A load that ends late puts the saved values only where nobody typed. What was typed in the meantime goes back on top of them (`unsavedAfter`, and `unsavedFill` for the functions that fill many fields at once). The load and save functions of the 2D and 3D tree are watched from outside and not changed (`unsavedAround`).
- While a save is on its way the values are not saved yet, so leaving asks. `unsavedSent()` notes what a save sends. Only when the server says yes is that the new list. What is typed after the click on Save stays a change.
- The forms that fill themselves again after a save are locked until it ends: Visitor Data Archive, the drawers of Maintenance and System Hardware, and the name of a tablet.
- A save of Kiosk Settings that finds no change puts the fields back, and then nothing is asked. That is the case after a space at the end of a text, or after a number was emptied.
- The page that is open already just stays when its menu link is clicked again. Before, that loaded it again and dropped what was typed.
- After a save the fields of Tree Settings show what the server kept: 500 for 600 leaves, 10000 for a fall time of 20007, and 30 for each later stage that was lower than a new 30 for stage 1. What was typed after the click on Save stays and counts as not saved. While an older load of the 3D settings is still on its way, the typed value stays too, because nobody can tell its answer from the one of the save. A value that is set back to the old one while the save runs is a change again.
- A time and its unit count as one setting (`parameterSettingKey` in parameters.js), and so do Screen size, its width and its height. 60 minutes come back as 1 hour, so the page takes both or keeps both. Else "1 minutes" would stand there, and the next save would send it. The window that asks after somebody else saved the same time shows both halves too, "60 minutes" and "2 hours", and the answer goes for both.
- What is put back is put back letter by letter, with the marked text. So 0.0 can still become 0.05, and a new word replaces a marked title, also when an answer comes in between.
- Two times go to the server as it rounds them: "A leaf stays light for" and "Time at the bottom middle". Else the Save bar would name them for ever after they were saved.
- "Maximum Visible Leaves" is saved by the 2D form and then again by the 3D form, which allows 500 at most. The page remembers the last of the two, so the next save does not say that somebody else changed it.
- A leaf picture that was picked and not saved stays picked when the lists of pictures are drawn again, after another save, after an upload and after a save that the server refused.
- A save of the leaf area of the 3D tree has two steps. When the server refuses the second one, "Maximum Visible Leaves" and "Time at the bottom middle" stay not saved, although the first answer already filled the form again.
- The mouse wheel over a number with the keyboard in it scrolls the page. Chrome would count the number up or down, and then the page would ask about a change that nobody wanted to make. The field is read only for that moment, so it keeps the keyboard, and the arrow keys still count. The next key ends that moment, so no digit gets lost.
- A music file for the 3D tree is saved at once when it is uploaded, picked with Use or deleted, so it is no change. Another choice of music that was not saved stays when a file is deleted. The same goes for "Turn on sound", when the server took it. When the saved file is gone, the page shows the built in music and asks nothing.
- The password fields of Mail Account say `new-password`. Without that, a browser with a saved admin login filled them by itself after a refresh, and the page counted it as typed.
- A saved text can hold the line breaks of Windows. A text field cannot, so both sides are compared without that difference.

| Page | What is compared |
|---|---|
| Kiosk Settings, Photo Timer, Start Screen Text, Feedback QR Code, Mail Account, the AI cache choice, the VIP name, the name of a tablet, the name of a theme | the fields. A VIP name that is on the list already is no change, and neither is an empty box |
| Badge Emails | the texts of every badge, also of the ones that are not open |
| Tree Settings | the sections, as its Save bar names them, the places of the boxes on the wall (not which box is picked), the name for a new view and a file address for the wall. A title that differs only in capital letters is a change. Before, the Save bar did not see it, so it could not be saved |
| Style & Theme | the colours that every page shows with these settings |
| Questions, Photo Overlays, Visitor Data Archive, Asset settings, the drawers of Maintenance and System Hardware | their own check of the form |
| Windows with a form (users, assets, the policy) | the fields. The menu is out of reach while one is open, so this counts for a refresh, a closed tab and "Sign out now" |

A new page with fields needs one line in `UNSAVED_PAGES`. When it has a save, it also needs `const saved = unsavedSent();` where the save reads the fields, and `saved();` where the server said yes. unsaved.js stays the last script of admin.html, because it watches functions of the other files.

Not covered: a drawer or a window that is closed with X, Cancel or Escape drops its text as before. A box of the wall layout that was moved stays where it is after "Leave without saving", and the page asks about it again. A value that is set back while the save runs is not asked about until that save has ended.

Tests: tests/unit/unsavedValues.test.js.

## Login: show password and "keep me signed in" (12 Nov 2026, supervisor meeting 04)
- The eye button inside the password field shows or hides the password (aria-pressed, the label says what it does).
- "Keep me signed in on this computer for 1 day": the login answer sets an httpOnly, SameSite=Strict cookie (esg_admin_remember, path /api/admin, secure over HTTPS) holding a random 256-bit token. The server keeps only its SHA-256 hash, the admin, a fingerprint of the password hash and the expiry in backend/data/remember-tokens.json (the newest 10 per admin, so the tenth newer sign in with the box ticked ends an older one); the password is never stored. backend/core/rememberMe.js runs on every /api/admin request: with no session but a valid token it opens a fresh session for that admin, as long as the account is active and not deleted and its password is unchanged. GET /api/admin/remember lets the page sign in by itself on load (the browser keeps only a hint with the username and the end time in localStorage). While the day lasts the page's 30-minute idle logout is off and the server renews the session from the token. Logout deletes the token; it ends after 24 hours in any case. While the database does not answer, or gives no answer within 3 seconds (RESTORE_WAIT_MS), the account cannot be checked: the token signs nobody in and is kept, an answer that comes later changes nothing, GET /api/admin/remember answers 503 with `unchecked: true` instead of 401, and the login page keeps its hint and says that the sign in could not be checked, so loading the page again signs in once the database is back. Apart from Logout, the 24 hours and 10 newer tokens of the same admin, only an answer from the database that shows no such active account, or a changed password, ends the token. An admin page that was already open when its session was lost signs out by itself on its next request, and that sign out ends the token of that browser like every Logout, so that admin signs in with the password once the database is back.

## Sign out after no activity (15 Nov 2026)
- The previous team's page timer (frontend/admin/js/core.js, Preti) signed an admin out after 30 minutes without a click
  or key press, with a warning popup 2 minutes before. The 30 minutes is now a setting: User Management, Sign-in card,
  "Sign out after no activity for" (5 min to 8 h, or Never; 30 minutes by default), the same for every admin. A System
  Admin changes it (`PUT /api/admin/sign-in-settings`, Audit Logs `ADMIN_IDLE_SIGNOUT_UPDATE`); every admin page asks
  for it when monitoring starts (`loadAdminIdleSetting`, after a login, a kept session or a remembered sign-in). Stored in
  `backend/data/sign-in-settings.json` (backend/core/idleSignOut.js). While that file cannot be used, the time read last
  stays (after a restart: 30 minutes) and the card shows a note.
- The notice is a calm dialog (`#idle-dialog`): "Still there?", a countdown in m:ss, Stay signed in and Sign out now;
  Esc counts as Stay signed in. 2 minutes of notice, 1 minute below 10 minutes. The popup with an emoji and the browser
  alert boxes are gone: after signing out by itself (or when the server session ended, the 401 path) the login page says
  why ("You were signed out after 30 minutes without activity.", "Your session ended. Please sign in again.").
- The latest activity of any admin tab of this browser counts (localStorage `adminLastActivity`), so a busy tab keeps an
  idle one signed in and closes its notice. Tab and the arrow keys count as activity too (keydown).
- Unchanged on purpose: a browser signed in with "Keep me signed in" is not signed out this way (12 Nov 2026, PR #21).
- The page's own requests (the Incidents count every minute) keep the 30-minute server session alive, so this page timer
  is what signs an idle admin out; a closed browser still loses its session after 30 minutes on the server.

## The menu in a narrow window (25 Dec 2026)

Up to 1024 pixels wide the menu stands above the page instead of beside it. That is also the case in a wide window at a high zoom: a window of 1440 pixels has room for 960 at 150 %. There the menu is folded into one row: a button "Menu" that names the open page, and the page search. The button opens the list under it, in as many columns as fit. A page picked with the mouse or from the search folds the list again, and Escape does too. The keyboard then stands on the button. A page that is opened from somewhere else, for example with a button on another page, folds the list as well and leaves the keyboard where it is. A search shows its matches without opening the list, and the button then folds them. The button also shows how many incidents need a look, like the headings of the menu, so a folded menu does not hide it. A page without a link in the menu (Live Pulse) goes by its own heading there.

When the window gets narrow, or somebody zooms in, while the keyboard is on a link of the menu, the list opens around that link. Without that the link would go away and take the keyboard with it.

## The way of the keyboard (26 Dec 2026)

The first stop of the Tab key is "Skip to the page", which only shows while the keyboard is on it. It leads past the menu to the heading of the open page. Enter on a menu link and Enter in the page search end on that heading as well, so the next Tab reaches the first control of the page. Before, it went on through the rest of the menu. A click with the mouse changes nothing (navToPage in sidebar.js tells them apart by the click count of the event, which is 0 for the keyboard).

A field that gets the keyboard stops above the Save bar of its page: Kiosk Settings, Tree Settings and Visitor Data Archive have such a bar, and the policy form of Operating Hours has one in its window (scroll-padding-bottom in admin.css). A new bar at the lower edge needs a line there too, and tests/unit/keyboardWay.test.js fails without it.

The code is `navSetMenu`, `navNameMenu`, `navCloseMenu` and `navMirrorBadges` in frontend/admin/js/sidebar.js, and the rule for 1024 pixels after `.nav-menu-btn` in admin.css. In a wide window the button is hidden and nothing changes. Tests: tests/unit/narrowMenu.test.js.
