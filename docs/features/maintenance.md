# Maintenance and diagnostics (visitor path check)

**Owner:** Role 3, Jun Kai

**Where the code is**

- backend/features/maintenance/probes.js (the four steps of the check), runner.js (when the check runs, the last 24 hours of runs in memory, the status and the overview), routes.js (the API), detector.js (the fault rules, used by the status route and by the anomaly detection)
- database/migrations/015_maintenance_probe.sql (the table the database step writes its test row into)
- server.js mounts the routes at /api/admin/maintenance and starts the check after the anomaly detection starts. It also hands the anomaly detection a way to read the runs (runner.js pathInput), so the faults become incidents.
- backend/features/aiops/detectors.js runs the fault rules as the detector "path", and frontend/admin/js/incidents.js shows the facts of a path incident on the System Health page
- frontend/admin/js/maintenance.js (the Maintenance page and the status button in the header) and maintenanceVerdict.js (the words and colours worked out from the status route, with no page parts in it, so the unit tests can try every case)
- frontend/admin/admin.html (the sidebar item, the header button and the page, with the incidents at its bottom), admin.css (the styles of the page), navigation.js (opening the page starts its refresh and the incidents' refresh), core.js and init.js (the header button reads the status after sign in and after a reload, and an open fault opens this page)
- frontend/admin/js/incidents.js (the incidents at the bottom of the page) and dashboardBoard.js (the Dashboard's Incidents widget and Quick action open the page at the incidents)

**What it does**

The System Health checks ask each part of the system on its own (is MySQL up, is the kiosk server answering). The visitor path check instead tries what a visitor's kiosk needs, in the same order a visitor meets it, on this server:

1. Start screen: GET /feedback on this server must answer 200 with a page. The static files answer /feedback with a redirect to /feedback/, so the step follows one redirect like a browser does, and only to a path on this same server (the host in the redirect is ignored). The detail also says whether the Operating Hours schedule has the kiosk open now and what the System Health kiosk check last saw.
2. Database: one random token is written into maintenance_probe, read back and deleted. No feedback table is touched. A row left behind by a check that stopped halfway is deleted by the next check after an hour.
3. Questions: GET /api/feedback/questions must answer a list. An empty list is a warning, because that route answers an empty list when its own database query fails.
4. Mail: no login of its own. It shows what the System Health mail check last saw (that check logs in every 30 minutes). A mail account that is not set up counts as "not set up", not as a problem.

Each request of a step has 5 seconds. A step that has still not answered 6 seconds after it began counts as down (for the start screen this covers the redirect as well, so its two requests together must finish in 6 seconds), so one stuck step can never stop the check. When the start screen or the database is down, the questions step is skipped ("Not checked: needs the database"). One outage then shows as one problem, and the questions route is not asked while its database is down, so it prints no error lines into the server terminal.

The server asks itself on 127.0.0.1, or on the one address it listens on when an address is set. With https it accepts only its own certificate, compared by the certificate's fingerprint, so the check never switches certificate checks off.

The check runs every pathCheckEverySeconds (an AIOps setting, 60 to 3600 seconds, 300 by default, set in the Advanced part of the detection settings drawer as "Try the visitor path every"), the first time one minute after the server starts. A timer looks every 30 seconds whether a run is due, so a new interval applies within 30 seconds without a restart. Check now runs it at once, and the next timer run then comes one interval after that press. Pressing Check now while a run is going returns that run instead of starting a second one.

The runs of the last 24 hours stay in memory only. A restart starts the history again. A run prints nothing in the terminal and writes no audit row. The server prints one line when the check starts.

The state is the worst step: down, then warn, then ok. Skipped steps and mail that is not set up do not count. The state is unknown before the first run, and when the last run is older than 3 intervals.

**Routes** (all need a signed in admin)

- GET /api/admin/maintenance/status: `{ state, note, checking, everySeconds, nextRunAt, lastRun, alarms, faults }`. lastRun is `{ at, trigger (timer or button), by, state, totalMs, steps: [{ key, label, state, ms, summary, detail }] }`. faults is a list of `{ step, severity, title, since, runs }`, worked out from the runs in memory with the same rules as the incidents (see Faults and incidents below), so the list still works while the database is down.
- GET /api/admin/maintenance/overview: the status plus the four steps and the last 24 hours in half-hour blocks, in the same letter format as the System Health strips (`o` ok, `w` warn, `d` down, `u` unknown, `-` nothing checked). The key `path` is the whole run, the other keys are the steps.
- POST /api/admin/maintenance/check-now: one run now, answers `{ run, status }`. Limited to 10 presses a minute per address (requestLimit.manualChecks). Answers 503 in the first moment after a start, before the check has started.

**Faults and incidents**

A step a visitor needs that keeps failing becomes a fault. The rules are in backend/features/maintenance/detector.js. The anomaly detection runs them at each of its checks (once a minute) as its eighth detector, "Visitor path check" (key path), so a fault opens an incident on the System Health page like the other detectors do. The incident is called path:fault: plus the step, for example path:fault:start, and its title says how many checks failed, for example "Kiosk start screen not loading (2 checks in a row)". Its explanation gives the time of the first failed run in Singapore time and the last answer of the step.

- A step raises only when it failed in 2 runs in a row and the first and the last of those runs are at least 60 seconds apart. Timer runs and Check now runs both count, so the 60 seconds stop two quick presses of Check now from opening an incident.
- The sensitivity of the detector (AIOps settings) changes only these two numbers: very low needs 4 runs over 3 minutes, low 3 runs over 2 minutes, normal 2 runs over 1 minute, high 2 runs with any gap between them (so a Check again right after a failed run confirms the fault), and very high the first failed run (the title then says "1 failed check"). Before 5 Dec 2026 normal and high were the same, and with the 5 minute timer very high was too.
- Start screen: down opens a critical incident. A warning (the server's own certificate failed the check) is not a fault.
- Questions: down opens a critical incident. An empty list (warn) opens a warning, and when the questions then fail fully the same incident turns critical.
- Database: down opens a critical incident, except while the System Health run from the time of that path run already reports the database down (the last run before it or one up to a minute after it, at most 15 minutes older). The System Health database incident covers that outage, so the visitor path check does not open a second one. Once the database answers again after an outage that the anomaly detection counted, the database step of the path runs from that outage counts as skipped, so those runs open nothing afterwards (see Database outages in docs/features/aiops.md). A missing check table is a warning that says to run npm run db:migrate.
- Mail never opens an incident, because the System Health mail check already has its own.
- Quiet hours change nothing. This server sends the start screen whether the kiosk is open or closed, so a closed kiosk is not a fault.
- A skipped step neither breaks nor lengthens a streak. When the latest run skipped the questions step while it was failing before, the open questions incident is kept open instead of closed.
- With no runs, with only 1 run, or when the last run is older than 3 intervals plus 30 seconds, the detector reports no data or learning and keeps every open path incident as it is. Nothing is closed while the check has nothing new to say.
- An incident closes by itself 10 minutes after the step passes again, like the incidents of the other detectors. Switching the detector off closes its open incidents.

The status route uses the same rules on the runs in memory and lists them as faults, at the level the detection learned from False alarm answers, the same level the incidents use. `alarms` is `on`, `detection-off` (Anomaly detection is switched off) or `detector-off` (its Visitor path check detector is switched off). When it is not `on` the list of faults is empty, because no incident opens either, but `state` still shows the last run, so a failed step never looks healthy. It has no System Health runs, so during a full database outage it still lists the database fault while the incident stays quiet.

**The Maintenance page**

The page is "Maintenance & Diagnostics" in the Monitoring group of the sidebar, above System Health. Every role that can sign in sees it and can press Check now, because a press only runs the check and changes no setting.

- The header of the page has a pill with the state and the Check now button. While a run is going the button says Checking and cannot be pressed. When the server refuses a press (more than 10 in a minute, or the check has not started yet) the page shows the server's message and keeps the last state.
- The band under it says in one sentence what a visitor meets now, for example "The start screen does not open.", then whether the fault is confirmed yet (or why it never opens an incident) and when the last and the next check are. For the database it promises nothing about an incident, because the System Health database incident can already cover the outage.
- The map shows the parts of the kiosk as boxes. The four steps are numbered chips on the box they test: 1 Start screen on the kiosk server, 2 Saves and 3 Questions on the database and 4 Mail on email, each with its time or its failure. Tablets, Admin server and Local AI follow the System Health checks tablets, server and ollama. The server PC box shows CPU, memory, GPU and disk from the Hardware page's live route, and a click on it opens the Hardware page. Tree wall, Archive and Pledgeboard read the database, so they turn amber while the database step fails. The small box beside the tablets shows the time of steps 1 to 3 together, or the step that failed. The caption under the map says which step failed and which steps are fine, and pointing at a box explains what that box does.
- Faults lists the faults of the status route. A click on a fault opens its incident in the incidents at the bottom of the page (the open incident called path:fault: plus the step), or just scrolls down to the incidents when the incident cannot be found. A fault marked as a false alarm is grey with a False alarm tag, and a click opens the closed incident that keeps it quiet. All incidents scrolls down to the incidents. When the last check failed but the fault rules have not confirmed it yet (one failed check at the normal sensitivity), the empty list says so, instead of "No open faults" next to a red map.
- Last 24 hours shows the whole run and each step in half hour blocks, with the same colours as the System Health strips.

The colour comes from the last run only. Green needs a last run that passed and is not older than 3 intervals, so a failed step with the alarms switched off still shows red, and a check that stopped running shows grey with "No check since" and the time. A kiosk closed by Operating Hours is grey too, with the time it opens again.

While the page is open it reads the hardware every 5 seconds, the status and the strips every 10 seconds and the System Health checks every 60 seconds. Each of the three can fail on its own. When the status cannot be read, the page says the server did not answer and tries again, and the boxes go back to grey instead of keeping old green.

The header button next to Light/Dark shows the same state on every page, for example "All working" or "Fault: Database", and opens the page when clicked. It reads the status route after sign in, after a reload and then every 60 seconds while another page is open. A new fault makes its dot pulse once.

**The incidents at the bottom of the page (since 5 Dec 2026)**

Under the map are the incidents of the anomaly detection, the part that used to be the Incidents page: the numbered list beside the chosen incident's story, the settings drawer and the approve dialog (incidents.js, described in aiops.md). The sidebar item of this page carries the count of incidents that need a look, and opening the page also loads the incidents and refreshes them every 30 seconds. System Health, the Hardware notice and the Dashboard open this page scrolled down to the incidents. Only a System Admin sees Was this right? and can send a test incident.

**Landing on this page after sign in**

When an admin of any role signs in (also when "Keep me signed in" signs them in by itself in a new tab), or opens the admin address again in the same tab while still signed in, and the visitor path has a fault that is not marked as a false alarm, the admin page opens on Maintenance & Diagnostics instead of the Dashboard (refreshMaintenanceDot in maintenance.js, called with 'sign-in' from core.js and with 'load' from init.js). It does not happen when the address already names a page, when the admin has already left the Dashboard, or on a refresh, so a refreshed Dashboard stays the Dashboard.

**Tests**

- tests/unit/maintenanceVerdict.test.js: the words and colours of the page (ok, fault, warning, closed by Operating Hours, never checked, stale, the server not answering, a run going), the alarm sentence, the chips with a skipped step, the boxes and their short words, the total and the caption, and a fault marked as a false alarm (still red, no incident, not counted as open).
- tests/unit/maintenanceDetector.test.js: the fault rules (no data, a check that stopped running, learning, the streak and its time span, skipped runs, the held questions incident, a warning that turns critical, the database exception, the missing table, mail and the sensitivity steps).
- tests/unit/aiopsDetectors.test.js and tests/unit/aiopsEngine.test.js: the path detector inside runAll (its state, the incident it opens, switched off) and the runs handed in by server.js.
- tests/unit/maintenanceProbes.test.js: the steps against real local http and https servers (including a server with a different certificate, which is refused, and the redirect from /feedback to /feedback/), a fake database pool (missing table, no answer, refused, a row that cannot be read back) and the mail mapping.
- tests/unit/maintenanceRunner.test.js: the order of the steps, a skipped step, a step that throws or never answers, joining a run, the state words, the stale state, the 24 hour memory, the overview strip, pathInput and the faults in the status, with a fault marked as a false alarm flagged quiet and given its incident.
- tests/smoke.js: the three routes refuse a request without a session, and with a session one real run must pass the start screen and the database steps.

**Known issues**

- The history is lost on a restart (memory only, by choice for this part).
- Path incidents have no suggested action of their own yet, so the advice says there is nothing to do yet.