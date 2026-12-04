# Maintenance and diagnostics (visitor path check)

**Owner:** Role 3, Jun Kai

**Where the code is**

- backend/features/maintenance/probes.js (the four steps of the check), runner.js (when the check runs, the last 24 hours of runs in memory, the status and the overview), routes.js (the API)
- database/migrations/015_maintenance_probe.sql (the table the database step writes its test row into)
- server.js mounts the routes at /api/admin/maintenance and starts the check after the anomaly detection starts
- The Maintenance page itself comes in a later part. This part is the backend only.

**What it does**

The System Health checks ask each part of the system on its own (is MySQL up, is the kiosk server answering). The visitor path check instead tries what a visitor's kiosk needs, in the same order a visitor meets it, on this server:

1. Start screen: GET /feedback on this server must answer 200 with a page. The static files answer /feedback with a redirect to /feedback/, so the step follows one redirect like a browser does, and only to a path on this same server (the host in the redirect is ignored). The detail also says whether the Operating Hours schedule has the kiosk open now and what the System Health kiosk check last saw.
2. Database: one random token is written into maintenance_probe, read back and deleted. No feedback table is touched. A row left behind by a check that stopped halfway is deleted by the next check after an hour.
3. Questions: GET /api/feedback/questions must answer a list. An empty list is a warning, because that route answers an empty list when its own database query fails.
4. Mail: no login of its own. It shows what the System Health mail check last saw (that check logs in every 30 minutes). A mail account that is not set up counts as "not set up", not as a problem.

Each request of a step has 5 seconds. A step that has still not answered 6 seconds after it began counts as down (for the start screen this covers the redirect as well, so its two requests together must finish in 6 seconds), so one stuck step can never stop the check. When the start screen or the database is down, the questions step is skipped ("Not checked: needs the database"). One outage then shows as one problem, and the questions route is not asked while its database is down, so it prints no error lines into the server terminal.

The server asks itself on 127.0.0.1, or on the one address it listens on when an address is set. With https it accepts only its own certificate, compared by the certificate's fingerprint, so the check never switches certificate checks off.

The check runs every pathCheckEverySeconds (an AIOps setting, 60 to 3600 seconds, 300 by default), the first time one minute after the server starts. A timer looks every 30 seconds whether a run is due, so a new interval applies within 30 seconds without a restart. Check now runs it at once, and the next timer run then comes one interval after that press. Pressing Check now while a run is going returns that run instead of starting a second one.

The runs of the last 24 hours stay in memory only. A restart starts the history again. A run prints nothing in the terminal and writes no audit row. The server prints one line when the check starts.

The state is the worst step: down, then warn, then ok. Skipped steps and mail that is not set up do not count. The state is unknown before the first run, and when the last run is older than 3 intervals.

**Routes** (all need a signed in admin)

- GET /api/admin/maintenance/status: `{ state, note, checking, everySeconds, nextRunAt, lastRun, faults }`. lastRun is `{ at, trigger (timer or button), by, state, totalMs, steps: [{ key, label, state, ms, summary, detail }] }`. faults is an empty list for now: the faults will come from the anomaly detection's incidents in the next part.
- GET /api/admin/maintenance/overview: the status plus the four steps and the last 24 hours in half-hour blocks, in the same letter format as the System Health strips (`o` ok, `w` warn, `d` down, `u` unknown, `-` nothing checked). The key `path` is the whole run, the other keys are the steps.
- POST /api/admin/maintenance/check-now: one run now, answers `{ run, status }`. Limited to 10 presses a minute per address (requestLimit.manualChecks). Answers 503 in the first moment after a start, before the check has started.

**Tests**

- tests/unit/maintenanceProbes.test.js: the steps against real local http and https servers (including a server with a different certificate, which is refused, and the redirect from /feedback to /feedback/), a fake database pool (missing table, no answer, refused, a row that cannot be read back) and the mail mapping.
- tests/unit/maintenanceRunner.test.js: the order of the steps, a skipped step, a step that throws or never answers, joining a run, the state words, the stale state, the 24 hour memory and the overview strip.
- tests/smoke.js: the three routes refuse a request without a session, and with a session one real run must pass the start screen and the database steps.

**Known issues**

- The history is lost on a restart (memory only, by choice for this part).
- The Maintenance page and the faults list come in the next parts.
