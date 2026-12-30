# System and LLM health

**Owner:** Role 3, Jun Kai

**Where the code is**

- backend/features/health/checks.js (the checks), routes.js (GET /api/admin/health, GET and PUT /api/admin/health/layout), layout.js (each admin's chosen checks, backend/data/health-layout.json), tabletNames.js (the names admins give the tablets, backend/data/tablet-names.json), publicRoutes.js (POST /api/health/heartbeat, mounted on both servers)
- frontend/admin/js/health.js and the System Health page in admin.html; frontend/feedback/js/heartbeat.js posts the tablet heartbeat (Role 3 file inside the kiosk folder; since 19 Nov 2026 it also shows the kiosk page's offline and closed screens and brings the page back by itself, see serverControl.md)
- table device_heartbeats (database/migrations/001_device_heartbeats.sql, then 003_drop_heartbeat_battery.sql)

**What it does**

One page with a card per check: MySQL (version, latency), kiosk server (:3003 probe), Ollama (models, latency; OLLAMA_URL), email (SMTP login, cached 5 minutes, "Check now" forces it), disk space of the project drive, the server PC (CPU and memory load, uptime, app memory), the schedule automation (mode, next stop and start) and the tablets. Every kiosk screen posts a heartbeat once a minute (device id kept in localStorage); one row per device is kept. Refreshes every 30 seconds while open. While the Local AI models switch of the incident settings is off (17 Nov 2026) the Ollama card says Off instead of being checked: a fifth status, `off`, that never counts as a problem and is listed last under Switched off. The email card has it too while nobody entered a mail account (27 Dec 2026): it says "Not set up" in grey and leads a System Admin to the Mail Account page (the words are in email.md).

Customise (supervisor meeting 03): every check is shown by default; an admin removes the ones they do not need with the switches under Customise and adds them back the same way or with Show all (the cross on each card was taken out on 9 Nov 2026). The choice is saved per admin account on the server, hidden checks are not run for the page (the background recorder behind the anomaly detection still runs them, see Incidents below), the top pill counts only the checks on the page, and the Tablets panel follows its card. Placeholder cards hold the layout while the checks run, so the page does not jump. The Monitoring options panel closes with its close button or the Escape key.

Tablet names: the edit button next to a tablet in the Tablets panel gives it a name or a number (up to 40 characters, no two tablets with the same name); an empty name shows the device name again. Named tablets are listed first in number order ("Tablet 2" before "Tablet 10"), the others after them, most recent first. The phone of every visitor who opens the form reports as a device too. So once a tablet has a name, the Tablets card is judged by the named ones only, a named tablet always stays in the list, and the list shows 50 devices at most. The table holds 200: when it is full, devices without a name that were quiet for an hour make room (heartbeatLimit.js). The names are kept in backend/data/tablet-names.json, apart from the heartbeat rows, so a kiosk never overwrites them. A name also marks the tablet as one of the centre's own: it may use more than half of the visitor emails of a day (see "The share of one device" in [email.md](email.md)).

Look (9 Nov 2026): the status pill on each card carries the state; a card that needs a look or is down tints its whole border instead of a coloured side stripe. The disk card names the drive (the full folder path is in its tooltip), the Server PC card shows the CPU and memory load (Attention and Down by the CPU and Memory alert lines of the Hardware page, 85 % and 95 % unless changed there), the PC and app uptime with the app memory, and a link to the Hardware page for the graphs, so the Tablets list was the only panel under the cards until the Incidents panel joined it (11 Nov 2026), and an offline tablet shows an Offline pill with how long ago under it. The 30-second refresh redraws only the cards whose text changed.

Look (12 Nov 2026, picked from mockups): the summary is one big status line ("1 check needs a look", "All checks healthy") with the counts, tinted by the worst state. Checks that are not healthy come first under "Needs a look", the rest under "Healthy". Each card ends with a strip of its last 24 hours, one block per half hour showing the worst background result in it (GET /api/admin/health/history, from health_check_results; Ollama is not checked in the background, so its card says so). Under the strip stand the times of the checks that were not healthy, in words: "at 2:32 am" for one, "2:32 to 2:52 am" for the first and the last of several in a row, "since 10:05 am" while the newest check and the card still say so. A healthy check ends such a time, and so does a long time without a check (PC off). They come from `stretches` in the same answer (backend/features/health/history.js), the newest ten of each state with the number of all of them, because a block does not know when in its half hour a check failed. Log lines quoted in incidents lose the emoji of old console messages.

What the status line claims (25 Dec 2026): "All checks healthy" needs every shown check that is switched on to be healthy. A check without a result is never counted as healthy: the line is then grey and says "No faults found, 1 check gave no result", or "No check has a result yet" when none has one. When all of them are switched off it says "Every check here is switched off". Results older than 90 seconds (three rounds of the page) are told as old, for example while a request hangs.
Warnings on a healthy card, for example stored visitor emails that do not open, make the line amber: "All checks answer, 3 warnings to read". The line under it names the cards. The incidents summary keeps the open incidents in sight while anomaly detection is off, and counts the ones the newest check did not find any more apart. Times on all admin pages use the 12 hour clock.

Settings files (23 Dec 2026): the status line also names a settings file that is damaged, gone, cannot be opened or holds a value that cannot be used, and for 7 days the copy that was kept of it (see [parameters.md](parameters.md)). It is not a check of its own. The line the server writes to its log about such a file is an error line like any other, so it can open an incident of the lowest level. The page asks for it together with the checks, so it says nothing while every check is switched off under Customise.

Incidents (11 Nov 2026, moved 13 Nov 2026): the incidents the anomaly detection opens show on the Maintenance & Diagnostics page, in its fault panel and incident file, since 7 Dec 2026 (from 13 Nov 2026 they had their own Incidents page, and from 5 Dec 2026 they were a list at the bottom of the Maintenance & Diagnostics page); System Health keeps a short summary right under its status line: the counts, the three most urgent incidents and All incidents, a row opening that incident on the Maintenance & Diagnostics page. It sits there because the status line counts only the health checks, so an "All checks healthy" line can never hide a critical incident. The Customise option Incidents summary hides it for that admin without stopping the detection. The detectors, the page and the API are in docs/features/aiops.md. The detection also runs the health checks in the background every 5 minutes (every check except email and Ollama, the mail login every 30 minutes) and keeps the results in health_check_results, so Customise changes only what this page requests; a check hidden here still runs in the background.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/health` | backend/features/health/routes.js |
| GET | `/api/admin/health/history` | backend/features/health/routes.js |
| GET | `/api/admin/health/layout` | backend/features/health/routes.js |
| PUT | `/api/admin/health/layout` | backend/features/health/routes.js |
| GET | `/api/admin/health/settings` | backend/features/health/routes.js |
| PUT | `/api/admin/health/settings` | backend/features/health/routes.js |
| PUT | `/api/admin/health/tablets/:deviceId/name` | backend/features/health/routes.js |
| POST | `/api/health/heartbeat` | backend/features/health/publicRoutes.js (new devices are limited, backend/features/health/heartbeatLimit.js: 5 an hour from one address, 200 in the table; a known device is never limited) |
| GET | `/api/network-interfaces` | backend/kioskServer.js |
| GET | `/api/server-info` | backend/kioskServer.js |
| GET | `/api/status` | backend/kioskServer.js |
| GET | `/api/test-db` | backend/kioskServer.js |

**Task-sheet items for this feature**

- Monitor system and application health (LLM/AI training and anomaly detection) (Admin Screen point 3): the health monitoring is this page; the anomaly detection half is built (the Incidents panel, November 2026, see docs/features/aiops.md); the LLM advisor comes in the next PR. The supervisor had nothing specific in mind for "LLM training", so the team defined it as statistical anomaly detection plus a local LLM advisor, both switchable off.

Warnings on a healthy card (25 Dec 2026): the MySQL database card stays Healthy while the database answers, because the anomaly detection and the reliability numbers read its state that way. What still needs somebody (no email key, stored emails that do not open with the key, a sign in that everyone can read in the code) stands on the card as yellow notes, one for each warning (`detail.warnings` in the answer of the server). The line at the top of the page says how many warnings there are and on which card, also when that card is hidden under Customise. A System Admin sees the note about the sign in, the other roles do not.

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- None open.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31; Incidents panel and the Anomaly detection option added 2026-11-11; replaced by the incidents summary (the full list moved to the Incidents page) 2026-11-13. Update this page when you change the feature.

## Offline after and the alert lines (15 Nov 2026)
- Tablets: "Offline after" on the right of the Tablets header sets how long a tablet may stay quiet before the list calls
  it offline (`tabletOfflineMinutes`, 3 minutes by default, 2 to 30; the tablets report once a minute). A System Admin
  changes it (`PUT /api/admin/health/settings`, Audit Logs `HEALTH_SETTINGS_UPDATE`); for others it is greyed. Stored in
  `backend/data/health-settings.json` (backend/features/health/settings.js). The Tablets card's line follows it
  ("Online means a report in the last N minutes"). While that file cannot be read, a running server goes on with the
  minutes it read last, the note at the top of the page says so, and the same minutes can be chosen again to make a new file. Incidents keep their own minutes (Incidents, Settings, Named tablets
  offline), so the list and an incident can disagree.
- The Server PC and Disk cards follow the alert lines set on the Hardware page (see hardware.md, Alert lines per part).

## Pages while MySQL hangs (23 Dec 2026)
- MySQL can hang: Windows still takes connections for it, but no answer ever comes, for example while its process is
  frozen. A page that read the database then waited for ever. A browser opens at most 6 connections to one address, so
  six waiting requests held back all others, also `GET /api/admin/maintenance/local`, which needs no database.
- `backend/core/readGuard.js` ends that wait for the GET requests of the admin page: `/api/admin` and
  `/api/pledgeboard/admin`, and `/api/tree` and `/api/parameters` when an admin is signed in, because the tree inside the
  admin page keeps asking after the admin went on to another page. A read of the main pool that has no answer after 5
  seconds asks one question, `SELECT 1` on a connection of its own.
  - MySQL answers it: the read waits on and asks again after another 5 seconds, so a slow report is never cut off.
  - No answer within 3 seconds: the read ends with the error "The database does not answer" (code ETIMEDOUT). So the
    page shows its usual error after about 8 seconds.
- From then on the reads of pages are not sent at all and end with the same error at once. The question stays open, and
  its answer, or the first answer to anything on the main pool, ends this state. So the pages work again as soon as
  MySQL goes on.
- When the connection of the last question failed, for example refused because MySQL is stopped, a read that is not sent
  ends with that error and its code (ECONNREFUSED) and not with "The database does not answer" (since 25 Dec 2026). So
  the database card of System Health, which is read in the request of the page, says "Not reachable" after a hang that
  turned into a MySQL that is stopped.
- When the connection of the question breaks, for example because MySQL is started again, the next page that reads asks a
  new one, at most once in 3 seconds. The reads of that page wait until this question has ended, at most its 3 seconds
  (since 25 Dec 2026; half a second before). So the page works at once when MySQL is back, and a PC that takes a
  second or two to refuse a connection is still told as that. A read never ends with what an older question found.
  A question that has been open for 10 minutes is replaced too, and the reads give that one half a second.
- A count that could not be read is an error, not a 0. This holds for the feedback counts of the Dashboard
  (`/api/admin/dashboard` and `/api/admin/feedback-stats`) and for the number of open incidents in the sidebar
  (`/api/admin/aiops/status`). So these pages keep the numbers they had when they
  read again by themselves, also when MySQL is stopped. A press on Refresh shows a sentence instead.
- The terminal of the admin server gets one line when this starts and one when it ends.
- `server.js` switches it on (`db.guardReads()`), `kioskServer.js` does not. These still wait as they did before:
  - POST, PUT and DELETE requests, background jobs other than the two rounds of the monitoring (see the next part), and
    everything the pages of the visitors ask for, also on a tablet that gets them from the admin server. The visitor form
    asks for its questions once, so an error would stay on screen.
  - Writes and transactions, also the ones inside a GET request. `GET /api/admin/lost-found-reports` creates or changes
    its table before it reads, and `GET /api/admin/feedback-analysis-cache-storage` creates its table at its first use
    after a server start.
  - The small pools beside the main pool. The pages that read one have a limit of their own, for example 8 seconds for
    the feedback submissions of the live twin (`backend/features/trace/twinFeed.js`).
  - A table that is locked, or a disk that does not answer, while MySQL itself still answers `SELECT 1`.
- A MySQL that needs more than 3 seconds to let a new connection in and answer it, for example right after a cold start,
  counts as not answering until that answer comes.
- A read that is not sent does not wait in the pool, so the server readings kept for an incident count fewer waits
  while this lasts.

## The rounds of the monitoring while MySQL hangs (24 Dec 2026)
- Two background jobs of the admin server read and write the database again and again: the health round of this page
  (`backend/features/aiops/healthRecorder.js`, every 5 minutes unless changed) and the check of the anomaly detection
  (`backend/features/aiops/engine.js`, every minute unless changed). Before this change a round that got no answer
  never ended, and the next round is only planned when the one before it ends. So one hang switched both off until MySQL
  went on: no health results, no incident and no fault email, and nothing on the page said so.
- Both now run as a round of the same read guard (`round()` in `backend/core/readGuard.js`, reached through `db.round`).
  While a round runs, every statement that it sends on the main pool is watched, reads and writes, also the ones that
  its checks and its fixes send.
- A round ends when its work ends. What is sent after that is no part of it and is never limited, for example
  the result of a fix that is still starting the kiosk server, or a socket or a timer that was made in the round and
  calls back later. The fault emails that a check starts go on after the check, so each of them runs as a round of its
  own (`mailLater` in engine.js). A fault email job that waited for ever would hold back every later fault email.
- A statement outside a round is never limited by this, also when it is sent in a callback on a connection of the pool
  that a round used or opened. The pool opens its connections outside any round for that reason.
- A statement of a round is given up for one of two reasons, and the two are never mixed (25 Dec 2026):
  - Silent: no answer after 5 seconds and no answer to the question `SELECT 1` within 3 more seconds. The statement ends
    with the error "The database did not answer within 8 seconds" (code ETIMEDOUT). The database does not answer. From
    then on the statements of a round are not sent and end at once, like the reads of the pages.
  - Held: MySQL answers the question but not the statement, for example a read of a table that is locked, a write that
    waits for a full disk, or a statement that gets no free connection because every connection of the pool is in use.
    The statement waits on and is given up after 4 waits (20 seconds), with "The database answers, but a statement of
    the monitoring has waited 20 seconds or longer for a locked table or a free connection, so this check did not
    finish". This error has no code of a database that does not answer (`held: true`, `isHeld` in
    `backend/core/dbErrors.js`). A page read is never cut off this way. A round is, because the shortest check
    interval is 30 seconds and one stuck round must not hold back the next one.
  - A question that could not be asked at all proves nothing, so that statement is given up as not answered.
- A held check is no outage. It is not counted, it sends no email and it opens no incident, however long it lasts. Only
  the status of the anomaly detection on this page says it, with the words above. Played on a stand in database: a lock
  on one table and a pool with no free connection, each for 10, 25, 50, 90 and 700 seconds, with a check every 30, 60
  and 300 seconds, gave no email and no incident in all 30 runs (before this change 11 of them gave a "Database not
  answering" email or incident).
- After a question whose connection MySQL refused, a statement of a round that is not sent ends with that error and its
  code (for example ECONNREFUSED), not with "does not answer". So a hang that turns into a MySQL that is stopped is
  told as that. The same holds for a read of a page (see Pages while MySQL hangs above). The question after a failed
  one gets its 3 seconds first, because a refusal can take a second or two. When it gets no answer either, the
  statement ends with "The database does not answer".
- A statement that was given up is not taken back. It stays on its connection of the pool until MySQL answers it or the
  connection breaks. Its late answer is dropped. A write that MySQL finishes later still takes effect. The error of such
  a statement carries `sent: true`. The error of a statement that was never sent does not.
- What is held back while a statement that was given up is still out:
  - Given up as held, read or write: no other statement of a round is sent, also no read. Each ends at once with the
    held error. Without this rule every round would send its reads again behind the same lock, each on one more
    connection, until the pool is used up and the admin pages wait too. It is never forgotten: only its own answer or
    error ends it.
  - A write given up as silent: no other write of a round is sent, so the same INSERT is not saved twice when MySQL goes
    on. Reads are still sent once the database answers again. It is never forgotten either.
  - A read given up as silent is forgotten after 10 minutes, because its connection can be dead without a word and a
    read can be sent again.
- The check of the anomaly detection first asks the guard whether a statement of an earlier round is still out
  (`db.late()`), and the guard asks the question `SELECT 1` again each time. No answer: the check counts as a failed
  database check, as before. An answer: the check fails with the held error and counts as nothing. So a lock behind
  which the database stops answering is still counted, from the first check whose question got no answer.
- A statement that never gets an answer nor an error stops the checks for as long as it is out. This is by design: the
  checks cannot know whether their write took effect. When the database answers, this is the reason held: the status
  on this page says so at every check, and no email and no incident follows, because nothing can be written and the
  database itself is not down. It ends when the statement ends or the admin server is started again. With MySQL on the
  same PC this needs a lock wait that never ends. When its connection dies without a word, which needs a MySQL on
  another PC that lost its power, the checks keep failing until the connection reports its end (the pool of db.js has
  TCP keepalive on, with the timing of Windows, not measured).
- While the checks are held, the fault emails wait too, so nothing is sent after the statement that waits. An email that
  falls due in that time goes out after the first check that finishes, marked as sent late (played: due at 9:59:30,
  lock of 700 seconds from 9:58:40, sent at 10:10:50).
- The database card says what was measured. "No answer within 5 seconds" means the 5 seconds of the check ran out, "No
  answer" means the guard had already found that MySQL does not answer, and only a connection that failed reads "Not
  reachable". The status is `down` in these three cases, so the stored results and the reliability numbers count them
  as before. When the statement of the check waited but the database answers the question of the guard
  (`db.answers()`), the card is a warning: "Answers, but the connections of the app are busy or wait for a lock". Two
  such rounds in a row open no incident.
- Not covered: the small pools beside the main pool, connections taken with `getConnection` and transactions, and the
  other background jobs (the hardware readings, the clean up, the archive and the reliability numbers). These still
  wait for MySQL as before.
- Tests: tests/unit/readGuardRounds.test.js, tests/unit/readGuard.test.js (the reads of the pages),
  tests/unit/aiopsHang.test.js, tests/unit/databaseCheckNoAnswer.test.js.
