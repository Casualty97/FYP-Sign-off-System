# Anomaly detection and incidents (AIOps)

**Owner:** Role 3, Jun Kai

**Where the code is**

- backend/features/aiops/detectors.js (the eight detectors; pure functions, no clock, database or network; the rules of the visitor path detector are in backend/features/maintenance/detector.js), incidents.js (the incident engine with its memory store and its SQL store), settings.js (backend/data/aiops-settings.json, seeded from backend/config/defaults/aiops-settings.json), healthRecorder.js (the background health runs), logReader.js (follows the event log files), engine.js (the wiring in server.js: the tick timer, the detectors' input, quiet hours, the status), routes.js (the API below, mounted at /api/admin/aiops by backend/server.js)
- backend/features/aiops/outage.js (the failed checks counted while MySQL does not answer, see Database outages at the end) and backend/core/dbErrors.js (the error codes of a database that does not answer, shared with db.js, and errorText(), which finds the words of such an error when its own message is empty)
- backend/core/log.js captureEvents(): server.js and kioskServer.js call it right after setupLogging(), so every console.warn and console.error also lands in logs/app-events-server.jsonl or logs/app-events-kiosk.jsonl. log.keep() adds a line at the level "info" without printing it: the log reader hands it to no detector and no incident, and the Email page counts the visitor emails that a limit held back (see [email.md](email.md))
- backend/features/aiops/fixes.js (the fix an admin approves: starting the kiosk server; modes and status), fixRuns.js (what is recorded about a fix that ran and about how the incident closed, for the Maintenance page and the fault emails), playbooks.js (the step-by-step help, written once), processes.js (the busiest programmes for the CPU and memory steps), testIncidents.js (the made-up incident of each kind for Send test incident)
- frontend/admin/js/incidents.js (loads the incidents and holds the detection settings drawer and the approve dialog) and frontend/admin/js/maintenanceIncidents.js (the fault panel and the incident file on the Maintenance & Diagnostics page, see maintenance.md; until 5 Dec 2026 the incidents had a page of their own). The sidebar item of Maintenance & Diagnostics carries the count of incidents that need a look, and there is a short summary under System Health's status line and a notice on the Hardware page (styles in the UI kit block of admin.css); the summary's Customise switch is the `incidents` option of backend/features/health/layout.js
- tables incidents, incident_events and health_check_results (database/migrations/007_aiops_incidents.sql); scripts/setup/Purge_Actuator.js and Datastore_Assembly.js clear them with the other Role 3 tables
- scripts/aiops-replay.js (`npm run aiops:replay`, the evaluation) and tests/unit/aiopsDetectors.test.js, aiopsIncidents.test.js, aiopsSettings.test.js, aiopsHealthRecorder.test.js, aiopsLogReader.test.js, aiopsInput.test.js, aiopsEngine.test.js, aiopsReplay.test.js, aiopsAdvisor.test.js, aiopsLearning.test.js, aiopsFixes.test.js, aiopsPlaybooks.test.js, aiopsTestIncidents.test.js, aiopsOutage.test.js, aiopsProcesses.test.js, aiopsIncidentHelp.test.js, aiopsRiseAdvice.test.js (run with `npm run test:unit`, also in CI; none needs a database)

**What it does**

Statistics on the PC's own data, no model, and nothing is sent off this PC. Every minute by default (intervalSeconds, 30 s to 10 min; the first check 90 seconds after the server starts) server.js runs eight detectors over what the system already records and turns what they find into incidents on the System Health page. The data: the hardware_samples rows the Hardware page's sampler takes (CPU, memory, GPU and disk, one row per sampling interval); the health checks, which a background recorder now runs every 5 minutes (healthEverySeconds, 1 to 60 minutes; the first run 20 seconds after boot) for every check except email and Ollama, with the mail login every 30 minutes (since 14 Dec 2026 a failed login is tried again 5 minutes later and a slow database answer is timed again a minute later, see the section of that date), keeping the last 24 hours of runs in memory and writing one row per check per run to health_check_results (a mail account that is not set up is stored as `unknown`, not `down`; rows older than retentionDays go once an hour); the warnings and errors of both server processes, which core/log.js now appends as one JSON line each (time, process, level, the first 400 characters of the message) to logs/app-events-server.jsonl and logs/app-events-kiosk.jsonl, each file rotated at 5 MB with one older file kept, and lines that start with "[aiops]" skipped so the detection never feeds on its own warnings (the reader takes the last 2 MB of each file at start, then only the new lines, and keeps 7 days); the heartbeats of the tablets an admin has named in the Tablets panel (device_heartbeats plus backend/data/tablet-names.json; a phone that opened the page once is not watched); the hibernation policies with the automation mode, for quiet hours; and the runs of the visitor path check, kept in memory by backend/features/maintenance/runner.js and handed in by server.js. Customise on the health page changes only what the page requests: a check hidden from the page is still run by the recorder in the background.

The eight detectors, each with its own switch and a sensitivity from 1 (very low) to 5 (very high), default 3:

- Sudden spikes (`spike`): per metric for CPU, memory and GPU, the mean of the last window of raw samples (at least 5 minutes, or three sampler intervals when the Hardware page samples less often) against the median and MAD (median absolute deviation) of the 24 hours before it; it fires when the robust z-score (the mean minus the median, divided by the MAD; a MAD of 0 counts as 1) reaches K, the mean is over the floor (CPU 60 %, memory 80 %, GPU 60 %, so a quiet PC going from 3 % to 9 % is never an incident) and at least 60 % of the window's samples (3 or more) are over that line themselves; critical at twice K or at 95 %, otherwise warn.
- Unusual for the time of day (`timeOfDay`): the last 15 minutes (or three sampler intervals) against the earlier days' samples of the same hour in Singapore time, up to 14 days back, with the same floor, K and 60 % rule; once the samples span 14 days and three days of the same weekday are in, the baseline is that weekday only, so a Saturday is compared with Saturdays.
- Slow creep (`drift`): a CUSUM over evenly spaced averages (10-minute means of memory over 24 hours, hourly disk % over 7 days): with the mean and the spread of the first third of the series as the reference (spread at least 1), the running sum S = max(0, S + value - mean - 0.5 spread) must pass H spreads while the least-squares slope of that run is upward and the level is over the floor (memory 80 %, disk 70 %); always warn. A sudden rise passes that line too, so `riseOf` reads from the averages how the level rose, and the words follow it (`evidence.shape`). A rise starts after the last fall that took away more than half of it (a restart, a clean up). `step`: one jump, over one or two gaps between averages, holds nearly all of the rise (85 %). `jumps`: up to 4 separate jumps hold nearly all of it, and none of them more than half. A jump is more than 6 times the usual change between two averages, more than 1 %, because readings can come in whole percent, and clearly over the averages just before it. `climb`: the rise is spread out and still goes on: no jump of more than a quarter of it, and no part of its time holds a third more or a third less of the rise than its share. Only this one carries the % per hour and for how many hours it has been climbing. `level`: the rise ended a while ago, or the level fell back. `unsure` is every other rise: the incident says from which level to which and between which two times, and why it is not told as a jump or a climb: it is shorter than 7 averages (about an hour for memory, 7 hours for disk), readings are missing where much of it came, a part of it came at once and a part at other times, or it did not go up evenly. Except for `level`, one more sentence says what the 6 hours before the newest average did ("it went from 89 % to 95 %", "it stayed at about 80 %"). It is left out when an average of those hours is missing, or when the text has the same numbers already. An older incident has no shape and gets the neutral help. A rise is `unsure` first, so its title can change while the incident is open. The alarm looks at the whole rise, so it can go on long after the level went flat: in a test run the last alarm came about 20 hours after a rise of memory ended, and about 6 days after one of disk use. The title and the text are saved again only when the level goes up, so they name the time of the newest average and never say "now".
- Disk filling up (`disk`): the straight-line fit of 30 days of hourly used GB (forecast.diskForecast, the same fit as the Hardware page) gives GB per day and days until full; warn when that is D days or less, and regardless of history warn at 90 % full and critical at 95 %. When the newest disk sample is 26 hours old or older, the detector says nothing about the disk (No data on the panel) and an open disk incident stays as it is, because nobody looked at the disk. The days until full are only used once the samples span 6 days (forecast.diskReady, the same wait as the Hardware, dashboard and Maintenance pages; it was one day until 16 Dec 2026); before that the detector shows "Needs 6 days of disk samples to forecast".
- Services down or slow (`services`): a service is down when its last two health runs say so, so one failed run is never an incident and a failed service is reported 5 to 10 minutes after it fails at the default interval (database critical, kiosk server critical, mail login warn); the database is also slow when its last two answers in a row took 500 ms or more and each lies K spreads above the median of the newest regular checks before them (288 at most, at least 6), warn. Since 14 Dec 2026 the first check after the PC wakes up or the server starts is not one of the two for the slow alarm and for the mail login (see the section of that date); before, one slow answer was enough.
- Named tablets offline (`tablets`): a named tablet with no heartbeat for more than M minutes is offline, one warning per tablet; when there are two or more named tablets and every one of them is silent, that is one critical incident instead.
- Server errors (`logs`): a burst is B or more error lines in the last 5 minutes that are also at least three times the median 5-minute count of the last 24 hours (warn; critical at three times B); a new error shape is a message template, with quoted text, file paths, ids, dates and numbers masked (`"..."`, `<path>`, `<id>`, `#`, so "Cannot open 'C:\x\y.txt' (code 42)" and "Cannot open 'D:\z.txt' (code 7)" are the same shape), first seen in the last 10 minutes and never in the 7 days before (info; a new warning shape counts too). An error that is logged whole goes on in the next lines with the places in the code and its fields. All of it counts for the shape, but an incident, its email and the incident file only show the first line of an entry (`firstLine`, 23 Dec 2026).
- Visitor path check (`path`): the runs of the visitor path check that server.js hands in from memory (rules in backend/features/maintenance/detector.js, see docs/features/maintenance.md). A step raises when it failed in R runs in a row and the first and the last of those runs are at least S apart. The start screen or the questions down is critical. The database down is critical too, unless the health run from the time of that path run (the last one before it or up to a minute after it, at most 15 minutes older) says the database is down, because the services incident covers that outage. Empty questions or a missing check table is a warning, and mail never raises because the services detector already watches the mail login. The fingerprint is `path:fault:` plus the step. A skipped step neither breaks nor lengthens a streak, and while the check has no recent runs every open path incident is kept as it is.

| Sensitivity | 1 (very low) | 2 (low) | 3 (normal) | 4 (high) | 5 (very high) |
|---|---|---|---|---|---|
| K, spreads above normal (spikes, time of day, slow database) | 6 | 4.5 | 3.5 | 2.8 | 2.2 |
| H, CUSUM limit in spreads (slow creep) | 8 | 6.5 | 5 | 4 | 3 |
| D, days until the disk is full | 3 | 7 | 14 | 21 | 30 |
| M, minutes without a heartbeat (tablets) | 30 | 20 | 10 | 5 | 3 |
| B, errors in 5 minutes (bursts) | 15 | 10 | 6 | 4 | 3 |
| R, failed checks in a row (visitor path) | 4 | 3 | 2 | 2 | 2 |
| S, time from the first to the last of those checks (visitor path) | 3 min | 2 min | 1 min | 1 min | 30 s |

Sensitivity changes nothing else: the rule that a service is down after two failed runs, the 90 % and 95 % disk rules and the rule for a new kind of log error are fixed. Before a detector has enough data it says Learning on the panel and stays silent: spikes need 2 hours of samples (and at least 6 of them), time of day needs 3 earlier days with samples for the current hour, slow creep needs 12 averages (2 hours for memory, 12 hours for disk), the disk forecast needs a day of samples (the 90 % and 95 % rules work at once), services need 2 health runs (about 5 minutes after the server starts; a follow up reading of the database is not a run, and the slow alarm and the mail login leave out the first run as well, see the section of 14 Dec 2026), the visitor path check needs 2 runs (about 6 minutes after the server starts) and new error shapes need 24 hours of log history. A detector with nothing to look at (no named tablet, no log file yet, no recent visitor path run) says No data; a detector that throws is shown as Error with its message and never stops the others.

Every anomaly carries a fingerprint (detector, kind and subject, for example `spike:high:cpu` or `tablets:offline:<device id>`) and incidents are kept by it. A check keeps one anomaly per fingerprint (the highest severity wins). An anomaly whose fingerprint already has an open or acknowledged incident merges into it: last seen and the occurrence count move on, a "seen" entry goes on the timeline at most every 10 minutes in the first hour, once an hour for the rest of the first day, and after that each time the incident has become a 24th older (about 110 entries in 30 days and 175 in a year; a server restart adds none), and a higher severity raises the incident (a "severity" entry). Otherwise, if the same fingerprint was resolved less than cooldownMinutes ago (default 30; 0 switches reopening off), that incident reopens (acknowledgement and resolution cleared, the verdict kept); else a new one opens. An open or acknowledged incident whose fingerprint has not been seen for clearAfterMinutes (default 10) resolves itself (resolved by `auto`); a test incident resolves 10 minutes after it was opened. Every change is a row in incident_events (opened, seen, severity, reopened, acknowledged, resolved, verdict), shown as the timeline. An incident keeps its title, a plain-English explanation with the numbers in it, and the evidence (value, usual level, spread, z, window, and up to 60 points for the sparkline). Resolved incidents are kept for keepIncidentsDays (default 90) with their events, then deleted.

The API lets an admin acknowledge an open incident and resolve an open or acknowledged one with an optional note (up to 500 characters), and lets a System Admin give any incident a verdict: Correct, Not useful or False alarm. The verdict is stored with who gave it and when, and Learn from your answers uses it (see Settings below). On the Maintenance & Diagnostics page only False alarm has a button: a System Admin sees it in the fault panel of an open incident that has no verdict yet, and it closes the incident in the same call. Since 7 Dec 2026 the page has no buttons for acknowledge, resolve, Correct or Not useful (the old incident detail had them). Each action is audited (AIOPS_INCIDENT_ACKNOWLEDGE, AIOPS_INCIDENT_RESOLVE, AIOPS_INCIDENT_VERDICT, and AIOPS_TEST_INCIDENT for the Test incident button) and written to the timeline.

The master switch (Anomaly detection, on by default) switches the detection off: off, the engine does not check, nothing new opens or resolves itself, the open incidents stay as they are and the panel says Detection off. It does not switch off the advisor (its own switch) or the local AI models (the Local AI models switch, see the section at the end); the background health recorder has no switch of its own, because the health history is useful on its own. Each detector has its own switch as well. Nothing leaves this PC: the detectors read the PC's own samples, health results, log lines and heartbeats, and the incidents live in its own database. Quiet hours (on by default): while the automation is in automatic mode and the hibernation policies say the kiosk should be off, the tablets detector and the kiosk server check are muted (their anomalies are dropped, not stored, and the panel says Muted); the database, the mail login, the hardware, the disk and the log detectors keep running, because the server PC is still on when the kiosk is not. In manual mode the policies are paused, so nothing is muted.

The incidents had their own page from 13 Nov 2026 (Incidents, under SYSTEM in the sidebar, between System Health and Hardware); from 5 Dec 2026 they were a list at the bottom of the Maintenance & Diagnostics page, and since 7 Dec 2026 they show on that page in a fault panel and an incident file (see maintenance.md). The sidebar item of Maintenance & Diagnostics carries the number of incidents that need a look (amber, red while one of them is critical; hidden while the master switch is off, because nothing resolves itself then), refreshed on every page change and every minute. System Health keeps a short summary right under its status line (the counts, the three most urgent incidents, All incidents), because its status line counts only the health checks; the Customise option Incidents summary hides it for that admin without stopping the engine. The Hardware page shows a notice above its graphs while a CPU, memory, GPU or disk incident is open (View incident opens it), and a quiet line with a link when none is. Example incidents (below) show everywhere, tagged Example.

Settings (the gear button, Detection settings, at the top of the Maintenance & Diagnostics page opens a drawer from the right; system admins only, others see it read-only; the file is backend/data/aiops-settings.json, and while it cannot be used the drawer shows a note and the servers go on with the settings they read last and delete no health results and no old incidents, see "A settings file that is cut off or damaged" in [parameters.md](parameters.md)): the master switch, Learn from your answers, Offer fixes on incidents and each fix's mode, one card per detector with its switch and its five levels with the number behind each (from detectors.levels()) and a sentence for the chosen level, the advisor, quiet hours, the check interval and how long to keep data, an Advanced fold (see Advanced settings below), and Show / Remove example incidents. The limits, like the Hardware settings: intervalSeconds 30 to 600 (default 60), healthEverySeconds 60 to 3600 (300), pathCheckEverySeconds 60 to 3600 (300; the visitor path check of the Maintenance page, see maintenance.md; in the Detection part of the drawer), retentionDays for the health results 1 to 365 (30), keepIncidentsDays 7 to 730 (90), cooldownMinutes 0 to 1440 (30), clearAfterMinutes 1 to 120 (10), fixDelayMinutes 1 to 60 (5), learnStreak 2 to 10 (3), learnMaxSteps 1 to 4 (2), learnWindowDays 7 to 365 (30), sensitivity 1 to 5 (3). PUT /settings refuses a value out of range (400 with the field, for example `detectors.spike.sensitivity`) instead of clamping it, and keeps the keys a body leaves out; read() repairs a hand-edited file (numbers clamped, switches on unless exactly false), so a bad file can never stop the engine. A change takes effect without a restart.

Evaluation: scripts/aiops-replay.js (`npm run aiops:replay`) builds 7 synthetic days of minute samples (busy 10:00 to 18:00, quiet nights, a weekday and weekend difference, noise) and injects faults with known windows: a CPU spike of 25 minutes, a memory leak ramping for 36 hours, a disk filling over 3 days, the database down for 12 minutes, a tablet offline for 40 minutes, an error burst of 8 minutes and a new error template. It runs the engine with the memory store in 1-minute steps and prints, per fault, whether it was detected and after how long, plus the incidents opened outside any fault window. An incident counts for a fault when it opened inside the fault's window and is one the fault can rightly cause (a memory leak is caught as a slow creep first and, hours later, also as memory far above normal and unusual for the hour). Measured on 11 Nov 2026 with seeds 1 to 3: precision 1.00 and recall 1.00; the sudden faults were caught within 1 to 10 minutes, the leak once memory passed 80 % and the filling disk once the forecast came within 14 days. Precision is the share of opened incidents that fall inside a fault window (1.0 means no false alarms), recall is the share of injected faults that got an incident (1.0 means none was missed), and time to detect is the minutes from the start of a fault to its incident. tests/unit/aiopsReplay.test.js runs the same replay with a fixed seed in CI and fails below a precision of 0.8 or a recall of 0.85, so a change that makes a detector noisier or blinder fails the build.

Refinements after the first live test (11 Nov 2026). Privacy: email addresses in a warning or error line are replaced by `<email>` before the line is written to logs/app-events-*.jsonl, and the message templates mask them too, so a visitor's address never reaches the log file or an incident. Since 24 Dec 2026 the same is done for the file name of a photo, which starts with the name of the visitor (withoutVisitor in backend/core/log.js): the line says `photo-of-a-visitor` and keeps the folder and the error, and this counts for everything the two servers print in the terminal, not only for the kept lines. Every address that the sign off form accepts goes, also one with a typing mistake like name@gmail,com. A photo name that is only a number stays. A name that stands alone in a line cannot be recognised, so no code may print one: print the id of the feedback instead. How long the lines are kept: each server writes to its own file, logs/app-events-server.jsonl and logs/app-events-kiosk.jsonl. When a file has reached 5 MB it is renamed to .1 before the next line and takes the place of the older .1, so there are never more than two files per server. There is no limit in days: on a quiet kiosk a line can stay for months. Files written before 24 Dec 2026 are not changed and can still hold the name of a visitor in the name of a photo; with the servers stopped they can be deleted by hand, and the Email page and the detection then only start again without the older lines. Since 23 Dec 2026 the error of a failed database question brings none of its values along (keepValuesOut in backend/core/dbErrors.js, which db.js uses for every connection): the statement is printed with a ? for each value, and a value that MySQL quotes in its message is printed as '?'. Before, a sign off that could not be saved printed the visitor's name, pledge and answers in the terminal. Settling: after a start or a wake-up from hibernation (a pause of more than 5 minutes between two checks) the spike and time-of-day detectors wait 15 minutes, because the PC is busy with itself. Tablets: they are read from device_heartbeats at every check, and a tablet only counts as offline once it has been quiet for the limit within the time the PC has been awake with the kiosk meant to be on, so a night in hibernation or quiet hours is not an outage; the text still gives the real time since its last report. Worst state on show: a higher reading or a higher severity replaces an incident's title, explanation and evidence (the timeline keeps the first title), and a reopened incident takes the text of the new episode. Nothing is closed blind: incidents that no detector looked at in a check stay as they are instead of being resolved as "back to normal" (tablets and the kiosk check in quiet hours, the hardware detectors while the PC settles, the services until two health runs exist, a detector that failed), and the incidents of a detector that is switched off are closed at once with that reason on the timeline. The Incidents panel lists critical incidents first, keeps the rows in a fixed order between refreshes and folds a long timeline to its first and last entries.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/aiops/status` | backend/features/aiops/routes.js |
| GET | `/api/admin/aiops/incidents` | backend/features/aiops/routes.js |
| GET | `/api/admin/aiops/incidents/:id` | backend/features/aiops/routes.js |
| POST | `/api/admin/aiops/incidents/:id/acknowledge` | backend/features/aiops/routes.js |
| POST | `/api/admin/aiops/incidents/:id/resolve` | backend/features/aiops/routes.js |
| POST | `/api/admin/aiops/incidents/:id/verdict` | backend/features/aiops/routes.js |
| POST | `/api/admin/aiops/incidents/:id/fix` | backend/features/aiops/routes.js |
| POST | `/api/admin/aiops/incidents/:id/advice` | backend/features/aiops/routes.js |
| GET | `/api/admin/aiops/processes` | backend/features/aiops/routes.js |
| GET | `/api/admin/aiops/reliability` | backend/features/aiops/routes.js |
| GET | `/api/admin/aiops/advisor` | backend/features/aiops/routes.js |
| GET | `/api/admin/aiops/settings` | backend/features/aiops/routes.js |
| PUT | `/api/admin/aiops/settings` | backend/features/aiops/routes.js |
| POST | `/api/admin/aiops/run-now` | backend/features/aiops/routes.js |
| POST | `/api/admin/aiops/test-incident` | backend/features/aiops/routes.js |

All of them need a login; PUT /settings, POST /run-now, POST /incidents/:id/fix, POST /incidents/:id/verdict and POST /test-incident need a system admin (the verdict and the test incident since 5 Dec 2026). GET /status answers the engine state (enabled, last and next check, each detector's switch, sensitivity, state and note, how much data it has, the open, acknowledged and resolved-today counts, quiet now); GET /incidents takes `?status=open|resolved|all&limit=50` (open first, newest first, at most 500); GET /incidents/:id adds the timeline and `started`, when the newest opening of the incident began; POST /resolve takes `{ note }` and POST /verdict `{ verdict: 'correct' | 'not-useful' | 'false-alarm' }`; POST /run-now runs one check now and answers how many anomalies, opened, merged and resolved. A wrong id is 404, and the tables missing before `npm run db:migrate` are 503.

GET /incidents/:id also carries the field `guide`: the step by step help for a "Database slow" incident, which is described in docs/features/maintenance.md under "The step by step help for a slow database". It is null for every other incident, for a test incident and for one marked False alarm. The saved steps of that help are events of the type `guide` on the incident. The route leaves them out of `events`, because the page gets them in `guide.summary.steps`, and the prompt of the advisor leaves them out of its timeline.

**Task-sheet items for this feature**

- Monitor system and application health (LLM/AI training and anomaly detection) (Admin Screen point 3): the health monitoring is docs/features/health.md; the anomaly detection half is this page. The LLM advisor (a local model that explains an incident and suggests what to do), the fixes an admin approves and the learning from verdicts are in the sections at the end, each behind its own switch.

**Known issues**

- Unusual for the time of day needs 3 days of samples before it says anything, and 14 days before it tells weekdays from weekends; until then a busy Saturday morning is compared with the weekdays.
- New error shapes need 24 hours of log history (the event files start with this version), so on the first day every message counts as known; bursts work from the start.
- Ollama is not watched yet (the recorder skips it); it comes with the advisor in the next PR, when its being down matters.
- A laptop with no named tablet watches no tablet at all (No data on the panel): name the tablets in the Tablets panel first.

---
Hand-written on 2026-11-11. Update this page when you change the feature.

## Part 2: the advisor (local AI), 12 Nov 2026
- `backend/features/aiops/advisor.js`. For an open incident it asks the local model (Ollama `/api/chat`, JSON mode,
  default `qwen2.5:3b`, `OLLAMA_URL`) for a short summary, at most three likely causes and ONE next step from a fixed
  list (`ACTIONS`: nothing yet, look at what uses the CPU or memory, restart the kiosk server, check MySQL, free disk
  space, run an archive, check the mail account, check the tablet, read the server log, test the failed step of the
  visitor path again). The model is told never to have
  a program or a service closed, ended or stopped. It can still write that and nothing checks its words, so the page
  puts one fixed sentence under them (`incidentAiNote` in `incidents.js`): they are the AI's own words, and nothing is to
  be closed, stopped or restarted because of them. Advice saved earlier gets it too, the built in rules' advice never does.
- Evidence only: the incident's numbers (the last 12 values of its line, not the whole list), its timeline, and up to
  three earlier resolved incidents of the same detector that no admin marked False alarm or Not useful, with their
  resolve notes (since 8 Dec 2026; before that only incidents marked Correct counted, and the Maintenance and
  Diagnostics page has not offered a Correct answer since 7 Dec 2026). That is how the
  verdicts teach it ("LLM/AI training" of task-sheet point 3, without fine-tuning on a kiosk PC). No visitor records go
  in, and nothing leaves the PC.
- It never runs anything: the step is a suggestion on the page. The answer is checked (an unknown step becomes "none",
  steps copied into the causes are dropped, texts cut to size). A test incident gets real advice for its kind, but its
  answer never becomes an example for a real incident.
- Since 14 Dec 2026 it also gets the incident file's history check (maintenance/investigation.js, the same counts as the
  "What came before incidents like this" section). Only a condition that passed the frozen rules, came before these
  incidents more often than at normal moments and was there at this incident is sent, with its two counts. The others
  (less often, missing here or not recorded here) are only counted, so the model never sees them as causes. The prompt
  says a pattern does not prove a cause and that no cause may be claimed from the history when the check found nothing
  or had too little history. The rule-based advice puts the sent patterns first, as "a pattern, not proof", with
  likelihood medium; a long condition is cut, never its counts. The model's answer is held to the same check
  (`capLikelihood`, since 16 Dec 2026): a cause stays "high" (Most likely on the page) only when its text names a sent
  pattern, any other "high" becomes "medium" (Possible), and causes that name a pattern come first. The cap runs when
  the answer is read and again before it is stored. The advice records `historyChecked`. When the check cannot be read,
  the advice is given without it and one warning line is logged.
- Since 16 Dec 2026 each sent pattern also carries the checks behind it, so the model can tell a strong pattern from a
  weak one: `key`, `direction`, the two counts for the older and the newer part (`olderPart`, `newerPart`), `chance`
  (the Fisher p value, two significant figures) and `timeOfDayCheck` (`holds` or `not-checked`). The history part also
  has `conditionsCompared` (how many conditions were tested) and `control` (`shuffledRuns`, `runsThatFoundAPattern`,
  `trusted`, from the same counting on random moments). The prompt says to use these only to say how strong a pattern
  is, never to add a cause, and to say a pattern may be chance when the control is not trusted. Every number comes
  from the evidence result, so the page never needs the model to show them.
- When Ollama is off, slow (120 s) or answers in the wrong shape, rule-based advice per detector is given instead and
  marked as such.
- When: after every check, an open incident whose newest open, reopen or severity step has no advice after it is
  queued; one incident at a time. "Ask again" in the incident's details: `POST /api/admin/aiops/incidents/:id/advice`
  (at most every 30 s per incident). Each answer is an `advice` event on the timeline; `GET /incidents` carries the
  newest one (`advice`, `adviceBusy`). `GET /api/admin/aiops/advisor`: its state, the step list and Ollama's models.
- Settings: `advisor.enabled` and `advisor.model`, in the Settings panel. Since 17 Nov 2026 Anomaly detection off no longer
  switches the advisor off: the sweep also runs after a skipped check (engine.js), so open incidents still get advice.
- Also: the log reader now works out each line's template once (review of part 1).

## Learning from the verdicts, 12 Nov 2026
- `backend/features/aiops/learning.js`. A detector whose incidents are marked False alarm or Not useful three times in
  a row (verdicts given after its last step, within 30 days) turns itself one step less sensitive; three Correct in a
  row bring it one step back. Never above the level the admin chose, at most two steps below it, never below Very low.
  Those three numbers are settings since 15 Nov 2026 (learnStreak, learnMaxSteps, learnWindowDays; see Advanced
  settings below); `learning.ruleOf` reads them and `learning.clampOffset` caps older steps when the limit is lowered.
- The detectors run with the learned levels (`learning.apply` in engine.js); the saved settings keep the admin's levels.
  The steps are kept in `backend/data/aiops-learning.json`. Saving a new level for a detector in Settings forgets what
  was learned for it. When that fails, the save is taken back too: the settings file gets the exact bytes it had. When the
  file cannot be put back either, the answer says that the new settings stay saved. Switch: "Learn from verdicts" (`learnFromVerdicts`, on by default).
- The page shows it: "Tuned to Low by your verdicts: 3 incidents in a row were marked False alarm or Not useful" under
  the detector in Settings, and "1 tuned by your verdicts" in the summary line (`tuned` on each detector in
  `GET /api/admin/aiops/status`, `learned` in `GET /api/admin/aiops/settings`).
- Together with the advisor's use of the earlier incidents that nobody marked wrong as examples, this is the
  "training" of task-sheet point 3: it adapts to the admins' feedback without fine-tuning a model on the kiosk PC.
- Health recorder: switching Anomaly detection off stops the comparisons and new incidents; the background health
  checks keep running, because the 24-hour history strips of System Health are built from them.

## Fixes with an admin's approval, step-by-step help, example incidents and the Incidents page, 13 Nov 2026
- `fixes.js`: one fix, the one that is safe and already exists in the app: start the kiosk server when it is down (the
  same `control.startKiosk` as Start kiosk on Server Schedule). A System Admin approves it on the incident
  (`POST /incidents/:id/fix`, a dialog asks once more), or ahead in Settings per fix: Ask first, Auto after a wait (waits
  for an approval, runs by itself fixDelayMinutes after the incident opened or last reopened; 5 minutes by default),
  Automatic. An approval always runs, like the
  Start kiosk button; KIOSK_AUTOMATION holds only what runs by itself (off: the automatic modes wait for an approval;
  dry-run: recorded only). An automatic start first checks the kiosk is still down, never runs while the policies keep
  the kiosk off, never twice within 10 minutes on one incident, and shares one last-start record with the policies
  (`control.noteStartAttempt`, `START_GAP_MS`), so the two never start the kiosk back to back; Acknowledge pauses it.
  Each run is a `fix` and a `fix-done` event and an Audit Logs line (AIOPS_INCIDENT_FIX, AIOPS_INCIDENT_FIX_AUTO; a mode
  change AIOPS_FIX_MODE_ASK / _DELAYED / _AUTO). A `fix-done` with `notStarted: true` belongs to a run that was called
  off before anything started, which is no run and has no audit line (see A database that hangs, below). `fixStatus` gives the card its state: offer, running, started, failed.
  Only one run of a fix goes at a time on one incident: the lock is taken before anything is written, so a second
  approval from another tab, or an automatic run, that arrives at the same moment gets "This fix is already running",
  and the lock is let go again when the run cannot be recorded. Every run has an attempt id that its `fix`,
  `fix-done` and `fix-verified` events carry, so the checks of one run never count for another. The timeline also
  counts as a start record: after a restart of the admin server in the middle of a fix, the new run of the admin
  server does not start the kiosk again within 10 minutes of an automatic run on the timeline, or within the shared
  5 minute gap of an approved one. A fix result belongs to the episode it ran in: after the incident reopens, the
  card offers the fix again instead of the old "started" or "verified" (the timeline still shows the earlier run).
- `verifyFix.js` (14 Dec 2026): after a start that succeeded, proves it worked instead of waiting for the next health
  checks. It asks the started kiosk server three times, 20 seconds apart, for what the wall screen loads from it:
  `/api/status` (service), then `/tree` (following the move to the chosen 2D or 3D tree), `/api/parameters` and
  `/api/tree/years` (wall). All of it is reads, so no feedback is saved and no email goes out. The rounds stop at the
  first one that fails. One round also runs just before the start, so the record shows what was broken. The outcome
  is one `fix-verified` event `{ fix, before, action, service, wall, ok, rounds, wanted, attempt }` and an Audit Logs line
  (AIOPS_INCIDENT_FIX_VERIFIED or AIOPS_INCIDENT_FIX_NOT_VERIFIED). `fixCheck` turns it into `status.check` (checking,
  verified or not-verified, only for the latest run), which the Maintenance page shows on the fix card, the band and
  the timeline. The tablets are not part of it: they use the admin server, which the visitor path check watches.
- `playbooks.js`: the steps for each kind of incident, written once (Task Manager with Ctrl + Shift + Esc, Services and
  the MySQL service that `health/mysqlService.js` found on this PC, Disk Cleanup, the Visitor Data Archive page,
  `logs\app-events-kiosk.jsonl`); `allowedFor` lets each detector show only help that fits it, so the advisor picks
  the help but never writes the steps. A visitor path fault has steps of its own for each step of the path (what it
  means for visitors, where to look first, when to get help). A warning gets other words only when its answer is the
  one of a form without questions or of a missing table. A step that names a page only a System Admin can open says so. "Nothing to do yet" is only allowed for a PC that is
  busier than usual and for a rise of memory or disk use that came in jumps or is over, while the incident is a
  warning. The restart and "Archive now" for such a rise are only allowed when it is a climb. The advice of the built in
  rules for a rise is worked out again each time it is shown (`shownAdvice`), so it fits the present title; advice of
  the local AI is shown as it was saved. No step tells staff to end a programme: one they do not
  recognise stays, one they know is not needed (a game, a video) is closed the normal way, and anything else goes to
  IT. Restarting MySQL stays a step done by hand at a quiet time.
- `health/mysqlService.js`: which Windows service runs the kiosk's database, read only. A service is called the kiosk's
  only when its `mysqld.exe`, or the second `mysqld.exe` it started, is the one program that listens on the port and
  host the kiosk connects to (`DB_PORT` and `DB_HOST`, read the way `core/db.js` reads them), and the kiosk's own database
  check was good right before that lookup and is good again right after it. Its name does not count. The System Health
  check of the database starts the lookup, and only when the database answers: with it down, another MySQL can have taken
  the port. A failed check only makes the next good one look at once. A proven service stays until another one is proven,
  until the services were read and none has its name any more, or until the database answered while one other program
  listened on that port in two lookups in a row (then it is not confirmed any more, until a lookup proves a service again).
  One lookup is not enough, because a restart of the service between its lists looks the same. A proven service, or a PC
  with no MySQL service, is looked up again after an hour, a service that one lookup ruled out and anything else after 4 minutes. An answer is dropped when a check failed or a newer lookup
  started before it was ready. The steps show the display name, because that is what the Services window lists, with the
  service name behind it. Without proof the step is the same text as the hint on the System Health card: the services
  found are named as not confirmed, and staff check with IT before they start or restart one. MySQL that runs without a
  service (an install without administrator rights) is never proven. When `DB_HOST` does not match an address or the name
  of this PC, the text names that host and no service. This PC's name with a domain behind it can also be another PC, so
  it stays not confirmed. Before the first answer, or off Windows, the text gives the usual names: `RP Xperience Centre
  Kiosk database` (`RPXKioskMySQL`) on an installed kiosk, `MySQL84` on a development PC. Only the admin server runs the
  lookup, in the background, so the help and the System Health check never wait for it.
- `processes.js` (`GET /processes?by=cpu|memory`): the busiest programmes, one PowerShell read kept 15 s (ps on Linux);
  MySQL and Ollama come back marked keep. When more than one MySQL runs on the PC (told apart by process id and parent),
  each is an entry of its own whose keep says that it is one of them and may be the kiosk's database. Windows' own processes, the antivirus and the reading's own PowerShell are
  never listed. A Node.js process is listed as `Node.js (the kiosk)` (keep, `kiosk: true`) only when its process id
  and start time match a kiosk server in the server readings of the last 90 s, or when it is the Node.js process that
  started that server. The start time may be 3 s off, on top of the time the process list took. Another Node.js process
  is `Node.js (not identified as the kiosk)`, but only while both kiosk servers were found in the list. When one was
  not (it is stuck, it started a moment ago, or its readings cannot be read), that process may be the missing server, so
  it is plain `Node.js`, with no claim either way.
  Asked only when an incident is chosen or on Check again, never on the refresh.
  When a CPU or memory incident of the spike, unusual for the hour or creeping detector opens or reopens, the engine
  also reads this list once (`keepOnOpen`, passed to the incident engine as `onOpen`) and saves the top three as a
  `programmes` event on the incident's timeline: `{ by, programmes: [{ name, cpu, memoryMb, keep?, kiosk? }] }`. A
  list saved before the process id check has `keep: 'the kiosk'` on plain `Node.js` and no `kiosk` field. The incident
  file (`miFileProgrammes`) shows only the names and amounts of a saved list, so an old one shows `Node.js` with no
  claim. It shows the list saved for the opening the file is about, with the time it was saved, never the list of another
  opening. When none was saved for that opening (the read failed) it says so. `incidentBusiestList` draws only the list of right now, where a Node.js entry says "leave it running" only
  with `kiosk: true`. The busy
  programme may be closed by the time an admin opens the incident, so the list from the moment it was found is kept.
  Only names and amounts are saved, never command lines. The check does not wait for the reading, and a failed reading
  or save is only logged. Disk, GPU and every other incident save nothing. Tests: tests/unit/aiopsProcesses.test.js
  and the onOpen tests in tests/unit/aiopsIncidents.test.js.
- `examples.js` (`POST` and `DELETE /examples`): seven example incidents (fingerprints starting `example:`) that show
  every part of the page; they never tune a detector, never teach the advisor, never resolve themselves and their fix
  is only recorded. Removed on 17 Nov 2026: Send test incident does the same job (see the section of that date).
- `detectors.levels()` gives the drawer the number behind each sensitivity level; `GET /status` counts the open
  critical incidents for the sidebar colour (`counts.critical`).

## Advanced settings, 15 Nov 2026
- The settings drawer has an Advanced fold after Timing and keeping. It is folded on every opening; its title says
  Defaults, or how many of its values differ from the defaults (`incidentsAdvancedTexts`). Use the defaults puts the
  lists back to the defaults; nothing is saved until Save. A 400 on one of its fields opens the fold first.
- Incidents: close after normal for (`clearAfterMinutes`, 5 min to 2 h in the list), open the old incident again if it
  comes back within (`cooldownMinutes`, Never to 24 h). Health checks: run every (`healthEverySeconds`, 1 to 15 min in
  the list; longer gaps would leave holes in the 24-hour strips, which have one block per 30 minutes; a service counts
  as down after 2 failed checks in a row). Fixes: how long "Ask, then automatic" waits (`fixDelayMinutes`, 1 min to
  1 h). Learning: answers in a row for one step, at most this many steps below the admin's level, answers from the
  last N days (`learnStreak`, `learnMaxSteps`, `learnWindowDays`).
- The labels follow the lists on screen: the fix mode reads "Auto after 10 min" when the wait is 10 minutes, and the
  Learn switch's sentence says the chosen numbers. A value saved outside a list (a hand-edited file) shows as
  "(current)".
- The wait of "Ask, then automatic" now counts from the incident's newest reopening (`latestEvents(ids, 'reopened')`
  in the sweep): before, a kiosk that went down again within the reopen window ran its fix at once, because
  `opened_at` stays the first opening.
- A new health check interval applies within 5 seconds (`healthRecorder.applySettings`, called from
  `engine.applySettings`), like the detection interval; before, it waited out the old gap.

## Local AI models switch, 17 Nov 2026
- `localAi` in aiops-settings.json (on by default), shown as Local AI models (Ollama and Xenova) under Local AI advisor in
  the Settings drawer. It covers every local AI model of the app: Ollama (the advisor; the Qwen AI, Gemma AI and
  LocalGPT modes of Feedback Reports) and Xenova (the Xenova AI mode there). `settings.localAiOn()` is the one check the
  other features use.
- Off: the advisor never asks Ollama and gives the rule-based advice, marked `localAiOff` (the page says "Local AI models
  is switched off in Settings"); GET /advisor does not ask Ollama for its models; Feedback Reports disables those four
  modes and the server refuses them with 409 (backend/features/admin/routes.js, before any analysis starts or is
  cached); System Health's Ollama card says Off without contacting Ollama (health/checks.js, status `off`); the Task
  Manager steps stop saying to keep Ollama running (playbooks.helpFor `localAi`) and the busiest programmes list stops
  marking it keep (processes.withoutAiKeep).
- With this switch off, no AI model runs on this PC for the admin pages, whatever the advisor switch says. Since 16 Dec
  2026 the rule-based advice is written even with the advisor off too (see the last section). Not covered: two kiosk features keep their own models (Role 1's pledge
  check at submission and face detection on the tablets), and Translate to English calls Google's online translation.
- A change is audited as AIOPS_LOCAL_AI_ON or AIOPS_LOCAL_AI_OFF.

## Test incidents replace the example incidents, 17 Nov 2026
- The seven Example incidents and "Send a test incident" did the same job for different reasons, which was confusing.
  They are one feature now: the Test incident section of the Settings drawer has a list of kinds and a Send test
  incident button (any admin who is signed in): CPU much busier than usual, Kiosk server down, Disk filling up, Tablet offline
  and Server errors (`testIncidents.testKinds()`, sent to the page in `GET /settings` as `testKinds`).
- `POST /test-incident { kind }` (CPU when no kind is given; an unknown kind is a 400 that lists the kinds) opens one
  incident with made up numbers and the real detector of that kind, so the page shows it like a real one: the chart, the advisor's
  answer, the steps, Acknowledge, Resolve and the verdict. Its explanation starts with "Test opened by <admin>: the
  numbers are made up", it is labelled Test on the page, the summary and the Hardware notice, and an Audit Logs line
  (AIOPS_TEST_INCIDENT) records who sent it.
- Its fingerprint starts with `test:` (`fixes.TEST_PREFIX`, `fixes.isTest`). Because of that it closes by itself 10
  minutes after it opened, even while its detector is held or switched off; it never becomes an example for the advisor
  and never tunes a detector (the SQL store filters `fingerprint NOT LIKE 'test:%'`); a fix on it is only recorded
  ("Test incident: nothing was run") and never runs by itself. Unlike the examples it follows Offer fixes on incidents:
  with fixes switched off it shows no fix card, like a real incident.
- The runner deletes the old example incidents once at start (`deleteByFingerprintPrefix('example:')`), and
  `POST` and `DELETE /examples` are gone.

## Database outages, 5 Dec 2026

While MySQL refuses connections, every check of the anomaly detection fails at its first query and no incident can be saved. While MySQL hangs (it takes a statement and never answers it), a check ends on a time limit instead and counts in the same way, see A database that hangs at the end of this part. Before this change a short outage (under about 10 minutes) left no incident at all, and a longer one only opened when the database came back, with the time it came back as its start. The visitor path detector could then open a second incident for the same outage.

- backend/features/aiops/outage.js counts the failed checks instead. A failed check counts only when its error says the database did not answer at all: one of the codes in backend/core/dbErrors.js (the same list db.js waits for at a start) or a fatal connection error. The count is kept in memory and in `backend/data/aiops-outage.json`, so a restart during the outage keeps the time it began.
- An outage counts when at least 2 checks failed and at least one of them came 5 minutes or more after the server started or the PC woke up. MySQL still starting after a boot is normal (db.js waits up to 5 minutes for it), so that is not an incident.
- At the first check that reaches the database again, the engine first writes the outage as one incident that is already over: fingerprint `services:down:database`, critical, opened at the first failed check and resolved at the first good one, with a title like "Database down for 6 minutes". An outage of more than 120 minutes has its length in hours and minutes. The explanation gives both times in Singapore time, each with its date when they are not on the same day, the number of failed checks, how often the visitor path check could not save its test row in that time, and the last error. The timeline says "Found it: Database down for 6 minutes" and "The database answered again, so the incident closed".
- A pause longer than the wake up gap (5 minutes, or 3 check intervals when the checks run less often) means the server was off or the PC was asleep. The pause is counted from the last failed check, or from the last sign of life of the engine when that is later: the start or the end of a check, or a change of the check interval (24 Dec 2026). The outage then ends at its last failed check, and the title says "Database down (last failed check 14:05)" because the time the database answered again is not known.
- An outage that starts within the cooldown of an earlier one reopens that incident and resolves it again. Like any reopened incident, its title, explanation and facts then describe the newest outage, and the earlier one stays in the history. An open database incident is closed by the outage. An outage that was already saved before a restart is not saved a second time (it has the same start time).
- The incident is saved first and its events after it. When the database goes away again in between, the next check that reaches it finishes the same incident: its history gets only the events it does not have yet. The incident takes the later end only when a check failed at the saved end or after it. An outage that is handed in again only because the server restarted keeps the end that was saved. When the history has an end already and the outage went on, or somebody closed the incident in the middle of the outage, the incident opens again at the start of the outage and closes at its real end; times that overlap count once. A history without its last closing is finished before the incident opens again, for another outage or by a normal check, so the time in between is not counted. The restarts and the updates put back (below) are saved the same way. Tests: tests/unit/incidentsAfterDrop.test.js.
- After the write, the health runs and visitor path runs from before the database answered again no longer count as "database down" for the detectors, so the outage cannot open or reopen a second incident in the next checks. Everything else in those runs still counts, for example the database answer times from before the outage.
- An outage ends only when a query of the check got an answer, also when nothing is saved for it (`databaseAnswers` in engine.js, 23 Dec 2026). An error that MySQL itself sent, for example a missing table, is an answer too. Any other error proves nothing, so the outage goes on.
- With Anomaly detection or its Services down or slow detector switched off, an outage that ended is dropped and not kept for later. Any other error while saving it (for example a missing table) drops it with one log line, so the detection never gets stuck behind it.
- The incidents show the facts of such an incident as Down for, Since and Until, or Since and Last failed check when the end is not known.

### A database that hangs or does not end a write, 24 Dec 2026

Why: a MySQL that hangs takes a statement and never answers it. A check that waited for such an answer never ended, and the next check is only planned when the one before it ends. So one hang switched the anomaly detection and the health rounds off without a trace: in a run with a stand in database that hung for 10 minutes there was no incident, no outage file and no email, and a kiosk server that went down in a hang of 32 minutes was later reported as down "since 10:02", the minute the database went on, when it had been down since 09:32.

- Each check of the engine (`runTick` in engine.js), each fault email job a check starts (`mailLater` in engine.js) and each health round (`runNow` and `followUp` in healthRecorder.js) now runs as a round of the read guard (`db.round`, see health.md, The rounds of the monitoring while MySQL hangs). A round ends with its work, so what is sent afterwards, for example the result of a fix or the advice of the AI advisor, is not limited and waits as before. When the result of a start is sent while the check still runs and is given up, it lands later, and no second line calls that start failed (25 Dec 2026). A statement of a round that gets no answer ends with an error after 8 seconds (MySQL answers nothing, the reason silent) or after 20 seconds (MySQL still answers `SELECT 1` but not this statement, the reason held). So a check always ends, and the next one starts on time.
- A check that ended because the database does not answer (silent) is a failed database check: its error has the code ETIMEDOUT, which outage.js counts. After 2 failed checks the fault email is asked for and at the first good check the outage is written as one incident, on the same path as for a database that refuses connections. The outage file also keeps how many of the failed checks ended on a time limit (`timedOut`) and the longest wait for an answer (`waitedMs`).
- The words say what was measured. When at least one failed check ended on a time limit, the title is "Database not answering for 10 minutes" and the explanation begins "The anomaly detection got no answer from the MySQL database from 09:30 to 09:40 Singapore time (10 failed checks). Each of these checks ended because the database did not answer in time (the longest wait for an answer was 9 minutes)." A mixed outage says "2 of these checks ended because the database did not answer in time; in the others the connection to the database failed." An outage where every check was refused keeps "Database down" and "could not reach". The facts of the incident on the page follow: "Database: No answer" and "No answer for" where they said "Down" and "Down for" (frontend/admin/js/incidents.js). The fingerprint, the kind and the status in the facts stay `services:down:database`, `down` and `down`, so the cooldown, the emails and the steps work as before.
- A check that was only held is no outage (25 Dec 2026). Held means the database answers the question of the guard, and only a statement of the monitoring waited 20 seconds: a table is locked, every connection of the pool is in use, or a write does not end (for example a full disk). Such a check is never counted (`isHeld` in core/dbErrors.js, `notThrough` and `answered` in outage.js): no email, no incident and no "Database not answering". The status of the detection (`lastError`, shown on System Health) says "The database answers, but a statement of the monitoring has waited 20 seconds or longer for a locked table or a free connection, so this check did not finish". Before this rule a lock of 90 seconds or a full pool of 100 seconds gave a "Database not answering" email and incident on a database that answered. On a stand in database, a lock and a full pool of 10, 25, 50, 90 and 700 seconds with a check every 30, 60 and 300 seconds now give none in all 30 runs (before: 11 of 30).
- While a statement that was given up is still out, the next check asks the question again (`db.late()` at the start of the check). No answer: the check counts as a failed database check. An answer: the check ends as held, sends nothing after the statement that waits and counts as nothing. So a lock behind which the database stops answering is counted from the first check whose question got no answer, and a held check ends an outage that was being counted, because it proves that the database answers again. No write is sent after a write that is still out, so nothing is saved twice when MySQL goes on. The write that was given up is still saved then.
- What this costs: a database that answers but takes no writes for a long time (a full disk, a lock that is not let go) stops the checks for that time with only the line on System Health. In a played hour of writes that did not end, with the kiosk server down, the version of 24 Dec 2026 sent "Fault: Database not answering" within 3 minutes and wrote "Database not answering for 59 minutes" afterwards. Now no email and no incident tell it, and the kiosk incident is written when the writes work again, as before. An email of its own for checks that are held for a long time is not built.
- After a question whose connection failed, for example refused because MySQL is stopped, a statement of a round that is not sent ends with that error and its code. So when a hang turns into a MySQL that is stopped, only the checks of the hang count as time limits (`timedOut`) and the explanation says "1 of these checks ended because the database did not answer in time; in the others the connection to the database failed". The title stays "Database not answering" as soon as one check ended on a time limit.
- A read of a page that is not sent carries that error too (25 Dec 2026). The database card of System Health is read in the request of the page, so it says "Not reachable" then, and not "No answer".
- The newest question decides (25 Dec 2026). A check or a page read that comes 3 seconds or more after a failed question asks a new one, and then waits until that one has ended, at most its 3 seconds, because a PC can take a second or two to refuse a connection. It ends with what this question found: the refusal, or "The database does not answer" when nothing came. So a check never counts for what an older question found.
- The health rounds go on measuring during a hang and keep their results in memory. So a fault of another part is reported with the time it was first measured: in the same 32 minute run the kiosk server incident now says "in the last 6 runs, since 09:35", the first round after it went down. The incident itself can only be saved once the database answers, so its opening time is still that moment (10:02:40 in that run), as after a database that refused connections.
- The Services down or slow rule uses the same words for the database check of System Health. A round whose database check got no answer in time carries a mark (`detail.noAnswer`). With such a round in the row of failed rounds the incident is "Database not answering (2 checks in a row)" and says "The health check got no answer from the MySQL database in the last 2 runs, since 09:30 Singapore time: each time no answer came in time." A database that answers after 8 seconds is no longer called down or out of reach.
- A change of the check interval is no longer taken for a wake up. Before, the engine compared the start of a check with the start of the one before it, so a shorter interval set a while after the last check gave the note "The PC started or woke up" on the hardware detectors and cut a running outage into two. The engine now measures the pause from its last sign of life (see the pause rule above).
- A check that itself lasted longer than the wake up gap (5 minutes, or 3 check intervals when that is longer) did not run all that time: the PC slept inside it. The engine then keeps the start of that check as its last sign of life, so the next check sees the pause like any other sleep (25 Dec 2026): the hardware detectors get their 15 minutes to settle, the 5 minutes of the start grace begin again, and an outage ends at its last failed check. Before, a sleep of 8 hours inside the first failed check of a hang gave "Database not answering for 8 hours 7 minutes" and an email 2 minutes after the wake up. A check with very slow statements, 19 seconds each, lasts about 2 minutes and is not taken for a sleep.
- When the clock of the PC is set back, a start or a wake up that now lies in the future is moved to the time of the check (25 Dec 2026). Before, the start grace waited until the clock had reached that time again: with the clock set back an hour, half an hour after a start, a database that was down for 20 minutes gave no email and no incident. At each new result the health recorder drops the older ones in memory that are dated later than the PC clock now says, because the rules read them by their time. Before, a kiosk server that went down after the clock was set back an hour was found an hour later, now at the second round. The results in the database stay.
- Nothing new runs by itself. A fix still writes its "fix" event before it starts anything, so a start is not made while that write gets no answer, and the number of tries is read from the saved history as before.
- A run whose "fix" event was given up is written down as not started (25 Dec 2026). The guard gives the write up, but MySQL had got it (`sent: true` on the error), so the event can land on the timeline later. Before, it then read as a start with no answer and used one of the 2 tries: after a freeze of 45 seconds at that write the kiosk server was started 10 minutes late, and after two freezes of 12 seconds, each at that write, it was not started at all. The fixer now keeps a run it called off in memory (`unsettled` in fixes.js). At the first check that finds the event, it adds a `fix-done` with `ok: false`, `notStarted: true` and the message "Not started: the database did not save the record of the start in time", dated when the run was called off, and writes no audit line, because nothing was started. The wait before the next run counts from the run before it again, so the real start can come at that same check (in the same played freeze: 68 seconds after the first one was due). Such a run is no try and no start: `triesOf` and `fixLimits` leave it out, `fixRuns` (fixRuns.js) leaves it out for the fault emails and the diagnosis, `newestStarted` keeps the run before it as the newest one for the card, and the timeline words it "Due by itself: start the kiosk server (nothing was started)" and "Not started: ...".
- Limits of that record: it is kept in memory, so after a restart of the admin server an event that lands late reads as a start with no answer and uses a try, as before. Between the moment the event lands and the next check (at most one check interval) the page shows it as a fix that is running. An event that never lands leaves nothing on the timeline, and the next run by itself waits 10 minutes as before.
- Limits: the fault email and the "Fixed" email keep their wording for a database that is down. The hardware readings and the other background jobs are not rounds and still wait for MySQL.
- Tests: tests/unit/aiopsHang.test.js, tests/unit/readGuardRounds.test.js, tests/unit/readGuard.test.js (the reads of the pages), tests/unit/databaseCheckNoAnswer.test.js, tests/unit/aiopsFixCalledOff.test.js.

## The incidents move into Maintenance & Diagnostics, and False alarm closes the incident, 5 Dec 2026

- The incidents are no longer a page of their own. They are the bottom part of the Maintenance & Diagnostics page (see maintenance.md), under the map of the visitor path, with the same list, story, settings drawer and approve dialog. The Incidents item left the sidebar, and its count of incidents that need a look now sits on the Maintenance & Diagnostics item. An old address ending in #incidents opens Maintenance & Diagnostics.
- System Health's summary (its button is now All incidents), the Hardware notice, the Dashboard's Incidents widget and its Quick action open Maintenance & Diagnostics scrolled down to the incidents, at the incident when the click names one.
- Only a System Admin may answer Was this right? or send a test incident. The server answers 403 to the other roles, so the page hides the answer buttons for them and greys out the test box. The answer itself stays visible to everyone in the line under the title.
- False alarm now also closes the incident: it is resolved by that admin, and the timeline and What was done say it was closed as a false alarm.
- The fault behind a false alarm then stays quiet. While the same fault (the same fingerprint) keeps coming back at the same or a lower severity, no new incident opens, and each check moves the false alarm's last seen time on. A worse severity opens a new incident. Once the fault has stayed away for longer than clearAfterMinutes ("Close an incident once it has been normal for") plus two check intervals, the quiet ends and the same fault opens a new incident. A false alarm is never reopened, because its answer would then sit on a new problem.
- The quiet is worked out from the database at every check (resolved false alarms seen since that time), so a restart keeps it. Test incidents never make a fault quiet.
- GET /api/admin/maintenance/status marks a visitor path fault that is quiet with `quiet: true` and the `incidentId` of the false alarm, so the Maintenance page shows it in grey with a False alarm tag, says in the band at the top that no incident opens while it keeps failing, and leaves it out of the "N faults open" count on the Admin server box. The colours still follow the last check, so a step that really fails stays red.

## Restarts by startAll.js, 8 Dec 2026

When the admin server ends by itself, startAll.js now starts it again (see "startAll.js starts the admin server again" in serverControl.md). No check runs while the admin server is down, so the detection could not see that gap. Each restart is now written as one incident that is already over.

- The new run of the admin server reads the restart from the stop note (backend/features/serverControl/runLog.js) and keeps it in `backend/data/starter-restarts.json` (backend/features/aiops/starterRestarts.js): when the admin server ended, when the new run started, the exit code or signal, how many tries startAll.js needed, and the reason the old run left. At most 10 restarts are kept, oldest first.
- A restart is written at the first check that comes at least a minute after that start. When the admin server is still running then, the restart is marked as held, which means it worked. When the new run ends before that, the next run finds the restart in the file and writes it as not held.
- The incident comes from the Services down or slow detector with the fingerprint `services:restarted:admin` and the severity warn. It opens at the time the admin server ended and resolves by itself at the start of the new run. Its title is "Admin server stopped and was started again by itself" when the restart held, or "Admin server stopped, and its restart did not last" when it did not. The explanation gives the time in Singapore time, the exit code or signal, how many seconds the admin server was gone and the tries, says that the tablets could not reach the admin server in that time, and ends with how the old run stopped when it left a reason. No fix is offered, because startAll.js already did the work.
- The same restart is never written twice. When the admin server ended after the incident was saved but before the file was updated, the next run finds that incident by the time the admin server ended. A restart within the cooldown of an earlier restart incident reopens that incident and resolves it again. When the earlier one was marked as a false alarm, a new incident opens instead, so the answer of an admin never sits on a new restart.
- The restarts are saved after the database outages. While the database does not answer, a restart stays in the file for a later check. With Anomaly detection or its Services down or slow detector switched off, a restart is dropped and not kept for later. Any other error while saving it drops it with one log line, so the detection never gets stuck behind it.
- Maintenance & Diagnostics counts a restart that held in "This week, by itself" (see maintenance.md).

Limits:

- Held means the admin server was still running at the first check that came at least a minute after the restart. With a long check interval, an admin server that ran for a few minutes and then ended before that check counts as a restart that did not last.
- When restarts are merged into one incident, its title, explanation and facts describe the newest restart, and the earlier ones stay in the count and on the timeline. The check against writing a restart twice compares it with that newest restart only. This is safe because the restarts are written oldest first.

Tests: tests/unit/starterRestarts.test.js (the file: cleaning, held, oldest first, at most 10), tests/unit/aiopsIncidents.test.js (the incident, the wording, writing it twice, the cooldown and the false alarm) and tests/unit/aiopsEngine.test.js (when a restart is written, held or not held, the database not answering, the detection switched off, another error).

## A new install starts with every AI feature off, 16 Dec 2026
- The AI Settings page keeps its switches in backend/data/ai-settings.json (backend/features/aiSettings/store.js). When
  that file does not exist yet (a new install, or a copy of the repo that never saved a switch), the store now writes it
  with every switch off, the switch for all AI features included, and also writes the incident advisor off in
  aiops-settings.json. Before, a missing file was written with everything on, so a new kiosk used AI without anyone
  choosing it.
- An existing ai-settings.json is never changed by a read, so a kiosk where an admin already switched AI on keeps it on.
- Since 23 Dec 2026 the file is only opened when its time or its size has changed, or when it is another file. Every sign
  off asks for the pledge check switch, and opening a file that was just saved can hold the whole server up. A saved
  switch still works at once in both servers.
- Anything the store cannot trust counts as off: a file that cannot be read or is not a JSON object (a yellow note on
  the page then says so, and the server logs it once), a switch whose value is not true or false, a switch the file does
  not mention, and a feature name the store does not know. Such a file is left as it is until an admin saves a switch, which writes a new one.
- A read error other than "file not found" (for example while another program holds the file) also counts as off, until
  the file can be read again. That is the safe direction: AI is off for a moment, never on by mistake. Since 25 Dec 2026
  a server that read the file before goes on with those switches, as long as the time and the size of the file are the same.
- Switching AI on only lets the AI features run. It does not let any fix run by itself; automatic fixes have their own
  setting, chosen once per fix (ask, delayed or automatic) in aiops-settings.json, which the AI switches never read.
- Tests: tests/unit/aiSettings.test.js (no file, the old Local AI models switch, an existing file left as it is, a
  partly written file, a damaged file, an unknown feature).

## Updates that the installer put back, 8 Dec 2026

An update runs while the kiosk is stopped, so no check of the anomaly detection can see it. When the installer puts the previous version back (see "Update, in order" in command-line-install.md), the put back is now written as one incident that is already over.

- The installer (update-check.js beside it) leaves a record in `backend/data/update-putbacks.json`, which backend/features/aiops/updatePutBacks.js reads: when the update started and when the previous version was back, the two builds, the result of the update check, whether the database changes had started, whether the backup was loaded back, and the reason. At most 10 records are kept, oldest first.
- The next check of the running version writes the record. The incident comes from the Services down or slow detector with the fingerprint `services:put-back:update` and the severity warn, because the previous version runs again. It opens at the time the update started and resolves at the time the previous version was back.
- Its title is "Update to build N failed its check and was put back" when the new version failed a visitor path step that worked before the update, or "Update to build N failed and was put back" for any other failed step. The explanation names the failed step, says whether the database was restored, and says whether the nightly update tries that build again. The incident file on the Maintenance and Diagnostics page shows this explanation under "How it ended" (see maintenance.md).
- Every put back is its own incident and is never merged into an earlier one, because each one is a separate try of an update. The same record is never written twice: when the server stopped after the incident was saved but before the file was updated, the next run finds that incident by the time the update started.
- The put backs are saved after the restarts, with the same rules. While the database does not answer, a record stays in the file for a later check. With Anomaly detection or its Services down or slow detector switched off, a record is dropped. Any other error drops it with one log line.

Limit: when the installer puts back a build from before this change, that build does not read the file, so the put back is only written once a later build runs.

Tests: tests/unit/aiopsIncidents.test.js (the incident, its wording, writing it twice), tests/unit/aiopsEngine.test.js (when a record is written, the database not answering, the detection switched off) and tests/unit/updateCheck.test.js (the record the installer writes is read back by the app unchanged).

## Detection settings in two columns, and a learned step wears off, 8 Dec 2026

- The settings drawer is now called Detection settings and is 860 pixels wide, in two columns. The left column holds Detection, the fixes, the local AI advisor, Timing and keeping, Advanced and the test incident. The right column holds the detectors and their sensitivity, with the Visitor path check first. Below 900 pixels the two columns become one.
- "Check the visitor path every" (pathCheckEverySeconds) moved from Advanced into Detection, and its list now goes up to 1 hour. It is not counted in the Advanced fold's "N differ from the defaults", and "Use the defaults" leaves it as it is.
- Save works only while a value differs from the saved settings. After a save the drawer stays open, the foot says Saved and the detector cards are drawn again, because a saved level resets what was learned for that detector. Close, Esc and a click beside the drawer drop the unsaved changes.
- A step that a detector learned from the answers now wears off. When a whole window of learnWindowDays ("Count answers from the last", 30 days by default) passes with no False alarm or Not useful since the last step, the detector goes back one step towards the admin's level. The anomaly detection looks at this once an hour, and the step's reason then says "one step wore off after 30 days with no False alarm or Not useful". This was needed because the page can no longer mark an incident Correct, so three Correct in a row could never bring a detector back. The rule for three Correct in a row stays in the backend, because the verdict route still accepts Correct.

## The first check after a wake up is not counted for Database slow and Mail login failing, 14 Dec 2026

Why: almost every "Database slow" and "Mail login failing" incident on the kiosk PC came from the first health check after the PC woke up or the server started, when MySQL and the mail login answer slowly or fail once and are normal again on the next check. The health rounds stored on the kiosk PC from 12 Nov 2026 to 9:25 am on 14 Dec 2026 show it (3382 rounds; 90 of them are a first round, or come more than 15 minutes after the round before):

- The database answered in 500 ms or more in 45 of the 90 rounds after a pause, and in 17 of the 3292 other rounds. 15 of those 17 were followed by a normal answer on the next round. The other 2 were the last answer before a pause (of 44 minutes and of 2.5 hours), and the next slow answer was the first one after that pause.
- The mail login failed in 36 rounds, and 34 of them were a round after a pause. The other 2 were each followed by a login that worked.
- Run round by round over these stored rounds, the old rule (one slow answer, or two failed logins in a row) opens "Database slow" 44 times and "Mail login failing" 6 times. The new rule opens neither.

What the numbers prove and what they do not. The stored rounds are about 5 minutes apart, and before this change no reading was taken sooner than that after a slow answer or a failed login. So the replay shows what the rule does with the full rounds and says nothing about the new follow up readings and mail retries:

- After a wake up the rule counts nothing from the first 4.5 minutes: not the wake round, not the follow up readings taken after it, and at a health check interval shorter than 5 minutes not the full rounds of those minutes either. At the default interval the first answer that counts is the next full round. In the 25 cases where the PC stayed awake for the round after a slow wake round, the database answer of that round was normal every time. 24 of those rounds came 292 to 315 seconds after the wake round and one came after 181 seconds. So the stored rounds show a normal database from about 5 minutes after a wake up, and almost nothing about the minutes before that.
- For a slow answer in normal running the follow up reading a minute later does count, and the stored rounds cannot say how often it would have been slow as well. At most it would have been 17 incidents in the month, one for each slow answer on a regular round, against 44 with the old rule.
- The stored rounds have one mail login every 30 minutes. In the 14 cases where the PC stayed awake until the next login after a failed login on a wake round (29 to 35 minutes later), that login worked. Nothing was recorded 5 or 10 minutes after a failed login, so the stored rounds cannot say whether the two retries would have failed as well.
- The stored rounds hold no case of two slow answers in a row away from a wake up. That a slowdown that lasts is still caught is proven by the unit tests, with made up rounds.

The rule (`detectServices`, `markRounds` and `streakOf` in backend/features/aiops/detectors.js):

- A wake round is the first round the recorder has, or a round that comes more than 15 minutes after the round before it (3 health check intervals when that is longer, so a 10 minute interval gives 30 minutes). The gap is measured between full rounds, and a follow up reading has the same mark as the full round before it. A full round that comes less than 4.5 minutes after a wake round has its mark as well, which only happens at a health check interval shorter than the default 5 minutes. The health check interval reaches the detector through `health.everySeconds` in the detection input.
- Database slow needs two answers in a row of 500 ms or more, each K spreads above the median of the regular rounds before the slow answers began. The answer of a wake round is never one of the two, and neither is a follow up reading taken after a wake round, because the database can still be warming up a minute later. A normal answer ends the slow stretch, also when it comes from a wake round. A slow answer on a wake round does not end a slow stretch that began before the pause, so an incident that is open stays open.
- Mail login failing needs two failed logins in a row, and a failed login on a wake round is not one of the two. A login that works ends the streak, also on a wake round.
- Database down and Kiosk server down keep the plain rule: two failed rounds in a row, and a wake round counts.
- What is usual for the database comes from the newest 288 regular rounds, which are 24 hours at the default interval, also over a restart of the server or a weekend with the PC off (25 Dec 2026). After its first round the recorder reads the newest stored rounds of the 7 days before the start once, and a read that fails is tried again with the next round. Rounds that are older than 24 hours leave the list in memory and are kept with them, 288 at most and with their database answer alone (`before()` in healthRecorder.js). Only the slow rule uses them. A kiosk server that was down before the restart is not the first of two failed rounds, and a slow answer of more than 24 hours ago raises no alarm.
- An incident is not over while the newest check still finds its fault (25 Dec 2026). A check can find a fault without raising an alarm, for example the first round after a start, a slow answer with nothing to compare it with, or a slow database that stopped answering. The detectors hand these to the engine as `still`: the incident stays open and its last seen time moves on. When the newest round is from before the PC slept, the incident stays open but does not count as seen. So it closes only after `clearAfterMinutes` of checks that find nothing, and the closing names the time the fault was really last seen.
- Until it closes, each open row of `GET /incidents` says what the last look found (`look`: `found`, `gone` or `old`) and whether the fault concerns the visitor sign off (`signOff`). The Maintenance & Diagnostics page chooses its words by them (docs/features/maintenance.md).
- The incident says how many checks in a row were slow and since when ("The last 3 database checks in a row were slow, since 14:35 Singapore time"), and its facts show "Slow checks: 3 in a row" and "Since".

So that a real fault is still reported fast, the recorder (backend/features/aiops/healthRecorder.js) checks again sooner:

- After a database answer of 500 ms or more it times the database alone again 60 seconds later, at most twice per round and only when that comes before the next round. A follow up reading is kept with the rounds and stored as one `database` row in health_check_results. It is not counted as a run, and the down rule does not read it. After a wake round the follow up readings are still taken and stored, so that the stored readings can later show how long a warm up really lasts, but the slow rule does not count them. A follow up whose timer fires late, because the PC slept, gives way to the full round that is due by then, so the first reading after a wake up is always a full round.
- After a failed mail login it logs in again on the next round that is at least 5 minutes later, at most twice, and asks for a new login instead of the answer the System Health page kept. After that the login is back to every 30 minutes until one works.

How long a real fault takes to show at the default 5 minute interval: a database that stays slow is reported after 1 to 2 minutes (before: at once, after one answer). A database that is still slow after a wake up is reported after about 6 to 7 minutes (the wake round and its follow up readings are not counted, then come the next full round and its follow up reading). Nothing from the first 4.5 minutes after a wake round is counted, so at an interval of 1 to 3 minutes this also takes about 6 to 7 minutes. At a 4 minute interval it takes about 9 to 10 minutes, because the round 4 minutes after the wake round still falls inside those 4.5 minutes and only the round after it counts. A mail login that keeps failing is reported after about 5 minutes in normal running (before: 30 minutes) and about 10 minutes after a wake up.

The evidence of a Database slow and a Mail login failing incident carries `rule: 2`, which says the incident was opened under these rules. Incidents opened before the change have no rule. The investigation in the incident file (described in maintenance.md) counts the two groups apart, because under the old rules one slow database answer was enough to open an incident, also on a wake round, and a failed login on a wake round counted as well.

Limits:

- A slow answer right before the PC sleeps and a slow answer on the first full round after the wake round count as two in a row when every reading in between was slow as well.
- A database that needs longer than a minute to warm up after a wake up is the reason the readings of the first 4.5 minutes after a wake round are not counted. The 4.5 minutes sit just under the default interval, because the stored rounds only show normal answers from about 5 minutes after a wake up. The follow up readings after a wake round are still stored. Once the kiosk PC has stored enough of them, they can show whether counting them would be safe. Until then a slowdown that starts with a wake up is reported about 4 minutes later than it could be.
- At a 1 minute health check interval no follow up reading fits before the next round, so the rounds themselves confirm.
- The recorder keeps its rounds in memory, so after a server start the slow alarm waits for 6 regular rounds first, as before.
- The 60 seconds of the follow up reading and the 5 minutes of the mail retry are chosen values. The stored rounds cannot test them, because no reading was taken that soon after a slow answer or a failed login.

Tests: tests/unit/aiopsStillSlow.test.js (a slow database over a restart of the server, with the real recorder, detectors and incident engine), tests/unit/aiopsDetectors.test.js (two slow answers in a row, the follow up reading, the wake round for the database and the mail login, the follow up readings after a wake round, the first 4.5 minutes after a wake round at a 1 minute interval, `markRounds`, a follow up reading is not a health run), tests/unit/aiopsHealthRecorder.test.js (the follow up reading and its limits, a late follow up, the mail retry), tests/unit/aiopsEngine.test.js (the wake gap follows the saved health check interval) and tests/unit/aiopsInput.test.js.

## A fix runs by itself at most 2 times on one incident, 15 Dec 2026

Why: a fix set to Automatic (or to Auto after a wait) was tried again every 10 minutes for as long as its incident stayed open. A start that keeps failing, for example because the kiosk files are broken, would then start the kiosk again and again all day and fill the timeline, while nobody was told that the fix does not help.

Before choosing what to build, the stored incident history was checked (a copy of the kiosk PC's incident tables from 9 Dec 2026: 132 incidents with 704 timeline events). It holds no fix run at all and no "Kiosk server down" incident. The incidents that do happen are memory alarms (90, about the whole PC's memory), "Database slow" (25) and "Mail login failing" (6). The memory and database incidents closed because their alarm stayed quiet (`resolved_by` is `auto`; the history does not say what ended the fault), and the mail ones need a person (the network or the mail login). So no new automatic fix was added, because none of these has a safe action that the history shows would have helped. The missing guard on the one fix that exists was built instead.

The rule (`MAX_AUTO_TRIES` and `triesUsed` in backend/features/aiops/fixes.js):

- After 2 runs by itself on one incident, the sweep after each check stops running that fix on it. A dry run, a test incident and a run that an admin approved do not use up a try.
- A dry run that is due by itself is written down once for each time the incident opened, not every 10 minutes, because it starts nothing.
- Both incident routes send how far the runs by itself are as `limits` on the fix (`fixLimits` in fixes.js): `max`, `used`, `left`, `notBefore` (the earliest time of the next one, or null) and, when something holds them back, `stop`: `acknowledged`, `tries`, `off` (anomaly detection is switched off) or `closed` (Operating Hours keep the kiosk closed, or could not be read). In the list `limits` is null for a fix that never runs by itself and when the timeline could not be read.
- The tries are counted from the incident's timeline (its `fix` events with `automatic: true`), not from memory, so a restart of the admin server does not give the fix new tries.
- The count starts again when the incident reopens, the same way the "Auto after a wait" wait does. The newest `reopened` event is now read in every fix mode, not only in "Auto after a wait".
- The first time the limit is reached, one `fix-stopped` event `{ fix, tries }` goes on the timeline ("Stopped trying to start the kiosk server by itself after 2 tries, because the incident was still open. A System Admin has to take over.") and one Audit Logs line (AIOPS_INCIDENT_FIX_STOPPED). Later checks add nothing.
- Approve still works, so an admin can run the fix by hand after looking. The fault email and its reminder after 30 minutes go out as before, so the admins are told.
- When the timeline cannot be read, the fix counts as having no tries left, so a failing database read never means endless runs.

Tests: tests/unit/aiopsFixes.test.js (2 tries then one stop event and audit line, Approve still works, tries from a server before the restart, dry runs and approved runs not counted, new tries after a reopening, a timeline that cannot be read). They fail on the code before this change.

## What the last fault email says, 23 Dec 2026

With "Email every admin about faults" on, a fault sends up to three emails: when it is found, a reminder after 30 minutes if it is still open and nobody acknowledged it, and one more once its incident has stayed closed for 10 minutes (backend/features/aiops/faultMail.js). The last email can wait longer, see "When the fault emails go out" below. The database not answering has its own emails, described below.

Before this change the last email looked only at the result of the start command. A kiosk server that was started, fell over again and was repaired by an admin an hour later was still mailed as "The app fixed it by itself", and the admin's name and note were left out. Every closing with no fix ended with "It fixed itself ... nobody had to step in", which the app cannot know: a start from Operating Hours or by hand on the PC leaves nothing on the incident.

Now the email says only what is recorded in the incident's timeline and its row (`endingOf`): first each fix that ran (the last 2 when there were more), then what closed the incident, with a false alarm mark before or after it by its time.

What it says about each fix that ran:

| What is recorded | What the email says |
|---|---|
| The check after the fix passed (`fix-verified` with `ok: true`) | "At 9:05 am the app ran the fix ... by itself" or "... an admin approved the fix ...", "and the checks right after it found the kiosk server working" |
| The check after the fix failed | "but the checks right after it failed", and whether the kiosk server did not answer or its wall page did not load |
| No check result, or one that cannot be read | "no clear result of the checks after it is recorded, so it is not known whether the kiosk server stayed up" |
| The start failed, or its result was never recorded | "the start is recorded as failed" with the reason, or "no clear result of the start is recorded" |
| The kiosk server was already running | "the app was about to run the fix ... by itself" or "an admin approved the fix ...", "but the kiosk server was already running, so nothing was started" |
| Something else was already starting the kiosk server, so the fix only got the answer of that start (`joined: true` in `fix-done`) | the same, with "but the kiosk server was already being started, so this fix started nothing itself" |
| Nothing about who started it | "the fix ... ran" with the same results, and "Who started it is not recorded" |
| The result of a fix, but not its beginning | "the result of a fix was recorded, but its beginning is not, so who started it is not known" |

No fault email prints a login name: a person in it is always "an admin". The incident on the Maintenance page still shows who it was. With more than 2 runs the email first counts them by what is recorded, for example "A fix was asked for 5 times. 2 times the start failed or its result is not recorded. Once the kiosk server was already running, so nothing was started. 2 times the start went through."

What it says about the closing, which also decides the first word of the subject. "Fixed" is only used when the text names what ended the fault and the newest check also found it gone. In every other case the subject says "Closed", like the title on the Maintenance page, and the line about the newest check says whether the fault was gone:

| What closed the incident | What the email says | Subject |
|---|---|---|
| The alarm stayed quiet, and the last fix is told as what ended the fault (the rule is below) | when the alarm was last on, and how long after the fix the incident closed | Fixed |
| The alarm stayed quiet in any other way | when the alarm was last on, that no fix was run from the incident (when none was), "The app cannot say what ended the fault" or "The app cannot say that the fix ended the fault", "The app does not know whether somebody did something on the PC" and "Please check that the kiosk works" | Closed |
| The alarm stayed quiet, but the check after the last fix did not get the wall page | the same, and to look at the wall screen, because the alarm only asks whether the kiosk server answers | Closed |
| An admin | "an admin marked it as fixed" with the time and the note | Fixed |
| A false alarm mark, also one set after the incident closed | that an admin set it, and when | Closed |
| Its detector was switched off | that the app does not know whether the fault is gone | Closed |
| Nothing says what closed it (the write of its `resolved` event failed) | when the incident closed and "Why it closed is not recorded", like on the Maintenance page | Closed |
| Any of these, but the same step has a new incident as a warning (a short cooldown) | the number of that incident, and that there is no email about a warning | Closed |

- When a fix is followed by a quiet closing, the email says when the alarm was last on and how long after the fix the incident closed. It adds "The app cannot say that the fix ended the fault" unless the record fits a start that worked: the start of the last run is recorded as gone through (a lost answer could have been "already running"), the check after it passed, the alarm was last on less than one health check interval after the fix (and not more than two checks before it), and the incident closed within the quiet time of "Close an incident once it has been normal for", two checks and one minute after the alarm was last on (13 minutes at the defaults).
- When the incident closed later than that quiet time after the alarm was last on, nothing looked at the alarm in between, for example in closed hours. The email then says so, does not call those hours quiet and does not name the fix as the end of the fault.
- The time line says when the incident closed, not when the fault was fixed, because an incident closes some minutes after the last alarm. A fault that closed and came back before its last email is told from its last opening, and the email says how often it came back.
- A dry run and a test incident start nothing, so they are not told as a fix.
- The events of one run belong together by their attempt id, and they are read in the order they were written, so a changed PC clock does not move a fix out of its incident.
- The last email about the database says when it did not answer and that the app has no fix for it. When the PC slept or the server was off when it came back, it says that the end is not known and gives no length. When the checks paused in the middle of the outage, it says when the first check failed, from when to when the checks paused and when the database answered again, and it gives no length either. When the PC's clock went back in between, it says so and gives no length.

The emails about the database:

- "Fault: Database not answering" goes out when an outage counts, at most once an hour, like every other fault. After an email that said the database answers again, it goes out at once. While no such email went out, an outage that starts within the hour waits. When it still lasts at the end of the hour its email goes out then, and when it is over before that only the last email tells it.
- "Database answering again" goes out about 10 minutes after the outage ended, and only while the database really answers. When the outage began within an hour of the last such email, it waits for an hour instead. While it waits, another outage that counts joins it and starts the wait again. The email then says how many outages the checks counted and since when, and gives the times of the last one. Every outage whose Fault email went out is covered by a last email, unless that one had to wait for more than a day.
- When the last email cannot go out (no answer, or the mail account does not work), it waits like the other fault emails: it is tried again at every check, says "sent late" after 5 minutes and is dropped after a day. The wait is kept in `backend/data/fault-mail.json` (`backs`), so a restart of the admin server does not lose it.
- When the PC sleeps or the admin server is off for more than 5 minutes during an outage, the checks count the time before and the time after as two outages (outage.js). For the emails it stays one outage as long as no check found the database answering in between: one Fault email that names the first failed check, and one last email. Before 24 Dec 2026 one outage from 9:03 am to 9:35 am with a sleep from 9:12 am to 9:20 am was mailed as "it was down 2 times" and as an outage of 15 minutes. When the database did answer in between, they are two outages.
- With the Services down or slow detector switched off, the engine used to call an outage over without asking the database, so one outage of 40 minutes gave an email at nearly every check. With Anomaly detection switched off no new Fault email goes out, but an outage that was already mailed still gets its last email.

### When the fault emails go out, 24 Dec 2026

Staff act on the newest email about a fault, so it should fit what the app measures. Before this change a "Fault" email went out at most once an hour, also right after a last one. A kiosk server that went down again 13 minutes after it came back was never mailed again, and the newest email said "It has stayed closed since then". With a kiosk server that is down for 12 minutes and up for 18, for 48 hours, a last email ("Fixed") was the newest one during 833 of the 1152 minutes in which it was down. Now a last email ("Fixed" or "Closed") is the newest one during 6 of them. These are played hours with stand ins for the kiosk, the database and the mail service.

- A "Fault" email goes out at the check that opens the incident, or that counts the outage. It only waits when a "Fault" email about the same fault went out less than an hour before and no last email followed it. In that case the newest email already says that the fault is there.
- One fault gets at most 3 emails an hour. The last email leaves one place free: it waits until at most one email about the fault went out in the past hour, so the "Fault" email that may have to follow it never waits. When a reminder went out, the last email can therefore come later than 10 minutes after the closing. A reminder waits when 3 emails went out in the hour.
- When a fault comes back within an hour of its last email, the next last email waits until the incident has stayed closed for an hour, or the database has answered for an hour. A fault that keeps coming back gets one "Fault" email an hour until then, which says how often it came back.
- The last email needs a check that found the fault gone: the newest health round for the kiosk server, or the newest visitor path run for a step, no older than two rounds and a minute. The email gives the time of that check and says nothing about the time after it. When the newest check still finds the fault, or there is none, the email waits. After an hour it goes out anyway, always as "Closed", and says that the app cannot say the fault is gone. The hour starts again when the admin server starts or the PC wakes up, because the next health round is minutes away then.
- "Fault" and "Still open" are not sent while Anomaly detection is off or while the newest check finds the fault gone. The reminder counts its 30 minutes from the "Fault" email or from the last opening, whichever is later.
- When the same fault comes back as a new incident (a short cooldown) before the last email of the old one, the new incident takes over, so one last email speaks for both. When it lasts, staff are told before that, like about a fault that came back: "Still open" after 30 minutes, or a "Fault" email when the hour of the last one is over.
- With "Email every admin about faults" off, nothing goes out. A fault whose "Fault" email went out before still gets its last email when the setting is on again within a day. A fault that is open when the setting is switched on is only recorded, as before, unless the newest email about it said that it was over.

What was sent is kept in `backend/data/fault-mail.json`: `lastFound` (the last "Fault" email of each fault), `ended` (its last email, until the next "Fault" one) and `sentAt` (its emails of the last hour), so a restart of the admin server forgets nothing. It is saved right after each email. An entry that is no object is left out when the file is read.

The newest email can still say that a fault is closed for the few minutes until an outage counts: an incident needs 2 failed health rounds, and the database 2 failed checks. While the database is down no incident can be saved, so a kiosk server that goes down at the same time is mailed once the database answers again.

What the emails cannot tell: whether the schedule, the Start kiosk button or a person on the PC started the kiosk server, because none of these is written on the incident. A check that passed means that the kiosk server answered and served the wall page and its data three times in about 40 seconds, not that a wall screen showed it.

The other places that name how an incident ended:

- GET /api/admin/aiops/incidents sends `fixRun` for the newest fix of each incident, and GET /api/admin/aiops/incidents/:id sends it on its `incident` (`fixRun` in fixRuns.js). `ok` is the answer of the start itself, as on every incident saved before, or null when no answer is recorded. `began` is when the fix began, `at` is when its start answered, and `label` is its name. `proof` is `passed` or `failed` (the check after the run, or a start that failed), `nothing` (the server was already running, or with `joined: true` something else was already starting it), `unknown` (no clear result) or null for a test or a dry run. `startKnown: false` comes with checks that `passed` or `failed` when the answer of the start was lost or is recorded as failed. An answer whose own `fix` event is lost counts as the newest run too, with no `label` and no `by`. `earlier` is true when the run was before the incident last opened again, so it says nothing about how the incident ended. Only `passed` without `earlier` backs the words "the fix worked".
- Both routes also send `closing` for a closed incident (`closingOf` in fixRuns.js), and null for an open one. `reason` is `quiet` (its alarm stayed off), `test` (a test incident closes after 10 minutes), `person` (an admin marked it as fixed), `false-alarm`, `detector-off`, `database-back`, `starter-restart` or `update-put-back`. It is null when the reason is not recorded for this closing. `from` is when the opening that ended there began. `endKnown: false` marks a database outage whose end nobody saw, also when the event of its closing is lost, and `stillDown` (`since`, `pauses`) an outage that went on after a pause of the checks. `savePast` in incidents.js writes both on the timeline: the closing keeps `endKnown: false` and `answeredBy`, when it was saved, and an outage that began before that time went on from the one before it, because no check found the database answering in between. `byFix` is true when the newest fix is told as what ended the fault: the incident closed because its alarm was off, the fix ran since the incident last opened, its start is recorded as gone through and it started something, the check after it passed, the alarm stopped within one health check of it, and the incident closed as soon as it could after that (`quietEnd` in fixRuns.js, with the incident settings). The last fault email asks the same function before it leaves out "The app cannot say that the fix ended the fault", so both go by the same rule. They can still differ where they read different records: the email takes the last real run and the closing of its own opening from the events, and the page takes the newest fix event and the incident's row, with the settings of the moment it is opened. The Maintenance page makes its words from `fixRun` and `closing` and has no rules of its own for them.
- The Incidents widget of the Dashboard says "Closed 5 min ago" about the last closed incident, or "False alarm, closed 5 min ago", with a plain dot. It said "Fixed" with a green dot for every closed incident, also for a false alarm or a detector that was switched off.
- The incident file words the audit line AIOPS_INCIDENT_FIX_AUTO as "An automatic fix was due on an incident". That line is written before the start, and also for a dry run, which starts nothing. It is never written for a test incident: a fix never runs by itself on a test incident, only after an approval.
- A run that found the kiosk server running started nothing (the start answers "Server is already running"), so no place tells it as a fix that ran or passed. GET /api/admin/aiops/incidents/:id marks the `fix`, `fix-done` and `fix-verified` events of such a run with `nothing: true` (`shownEvents` in fixRuns.js; a run that shared a start something else had begun also gets `joined: true`, from the mark `sharedStart` in serverControl/control.js puts on the answer), and the incident file then says "The checks after that passed" under the heading "What the checks found", the step "Due by itself: start the kiosk server (it was already running, nothing was started)", "No approval needed: the fix was due by itself" and the badge "By itself, nothing started". The last fault email says that the app was about to run the fix, or that an admin approved it, but that nothing was started; for a run that shared a start it says "the kiosk server was already being started, so this fix started nothing itself". It counts such a run apart from the ones that started something, says "14 minutes after it was found running" and "The app cannot say what ended the fault", and its subject says "Closed". The audit lines of an approval and of the checks do not know whether something was started, so their words are true for both cases: "approved a fix for incident #5" and "asked for the fix on incident #5, and the checks after that passed" in Audit Logs and the Dashboard's audit widget, and "A fix was asked for on an incident, and the checks after that passed" under "What changed" in an incident file.

Tests: tests/unit/aiopsFaultMail.test.js (when each email goes out, with a check every minute), tests/unit/aiopsOutageMail.test.js (the emails of one outage, from the failed checks to the mail), tests/unit/aiopsFixRuns.test.js and tests/unit/dashboardIncidentsWidget.test.js. tests/unit/aiopsFaultMailWords.test.js plays a kiosk minute by minute with the real incident engine, detectors, fixer and checks after a fix, with one test per ending. The kiosk start and the mail service are fakes, so no real email was sent and no real kiosk server was started.

## Uptime, time to detect and time to recover for each day, 15 Dec 2026

Why: to show whether a change made the kiosk more reliable, the days before and after it must be measured by the same rules. The rows the kiosk already saves are pruned (visitor path checks after 8 days, health results after `retentionDays`, incidents after `keepIncidentsDays`), so the numbers are worked out once per day and kept for good. The Reliability card on the Maintenance page (17 Dec 2026, see maintenance.md) shows the last 7 stored days. A view that compares the days before and after a change is still a later step.

The recorder (backend/features/aiops/reliability.js, started by backend/server.js) runs 2 minutes after the admin server starts and then once an hour. It writes two tables (migration 020):

- `reliability_daily`: one row per UTC day, with the `rules_version` it was worked out by (now 2).
- `reliability_episodes`: one row per incident episode, so the medians of any date range can still be worked out after the incidents are pruned.

The rules (version 2, since 16 Dec 2026):

- **Watched time.** Each health round (the kiosk check row of healthRecorder.js, every `healthEverySeconds`, 5 minutes by default) counts until the next round, at most twice the usual spacing of the rounds around it and never less than 15 minutes. The usual spacing is the lower median of up to 5 gaps before the round and 5 after it, and a round never counts more than 2 hours (twice the slowest interval the settings allow). So with rounds every 5 minutes a round counts at most 15 minutes, with rounds every hour one missed round is still watched, and a PC that was off for two hours is not bridged. The spacing comes from the rounds themselves, not from today's setting, so changing `healthEverySeconds` does not change how older days are counted. Time with no round, for example when the PC is off or asleep, is not watched. It counts as neither up nor down.
- **Uptime.** The watched time that is not down, divided by the watched time. A round is down when its kiosk server check or its database check said down. A database outage that the outage tracker (outage.js and engine.js) wrote when the database answered again is down from when the checks began to fail, because no health round can be saved while the database is down. The server check is a CPU and memory tone, so it never counts as down. A day with no watched time has no uptime (NULL), not 100 %.
- **Closed time.** The part of the watched time and of the down time when the kiosk was meant to be closed (`closed_watched_seconds` and `closed_down_seconds`, migration 023). It comes from the opening state saved with each health round (`maintenance_snapshots.meant_open`, the snapshot saved with the round's own time, matched within 1.5 seconds). A database outage has no snapshot, so it takes the opening state of the rounds before and after it only when the two agree. Both columns are NULL when the opening state of any watched part of the day is not known: a round without a snapshot, a snapshot that did not read the opening state, a day older than the 8 days the snapshots are kept, or an outage across a change of opening state. An unknown hour is never counted as closed.
- **Not known time.** A health round whose result is not known (the kiosk row says neither ok, warn nor down, or the round has no database row) still counts as a round, but its time is neither watched nor down. It is stored on its own as `unknown_seconds` (migration 024), so it lowers the coverage like a missed round does and never counts as up. A warn from the database check counts as up. The rules version stays 2 for this: the kiosk check has only ever saved ok or down, and every round on the kiosk PC up to 17 Dec 2026 has a database row, so no stored day changes.
- **Visitor path uptime.** The timed visitor path checks of the day (`maintenance_checks` with `run_trigger = 'timer'`, button runs left out) that were not down, divided by all of them. Migration 024 also keeps `path_warn` (the checks that needed a look) and `path_unknown` (the ok checks with a step that was not known or was skipped, for example mail not set up or not checked recently). The API's `path_full_pass` is the checks that passed in full: checks minus down, warn and unknown. It is NULL for a day stored before migration 024, so the card never says "all passed" for such a day.
- **Episode.** An incident from its `opened` or `reopened` event to the next `resolved` event. The stretches come from episodes.actualEpisodes, the rule the playback, the impact receipt and the fault email use too (see Actual and grouped episodes in maintenance.md). It belongs to the UTC day it opened. Test incidents never count. Faults are the incidents about something broken (services, tablets, visitor path, disk, server errors). The usage patterns (sudden spikes, slow creep, unusual for the time of day) are warnings and are only counted.
- **Time to detect.** The watched time from the start the evidence names (`since`, or `firstSeen` for server errors) to the episode opening. Only the last episode of an incident can have it, because the evidence belongs to the newest episode, and only when that start falls after the episode before it ended. Only the services checks (`since`) and server errors (`firstSeen`) name a start, so the other incidents have no time to detect.
- **Time to recover.** The watched time from the episode opening to its resolved event.
- An episode written after it was over (`past`, for example a restart by startAll.js) or closed as a false alarm has neither time. The daily row keeps the count, the sum and the largest of each time for the faults, so an average or a total over any range can be worked out.
- **False alarm.** An episode resolved as a false alarm, or the last episode of an incident given the False alarm verdict, is counted in `false_alarms` (migration 021) and never as a fault or a warning. The verdict is about the episode it was given in, and a false alarm is never reopened, so that is the last one. An earlier episode of the same incident keeps its own resolve reason (version 1 marked every episode of the incident). Migration 021 moved the false alarms of the days stored before it out of `faults_opened` and `warnings_opened`.

Version 2 changed three rules: the round spacing (version 1 used today's `healthEverySeconds` for every day), the closed time (new) and the false alarm verdict per episode. A stored day keeps the version it was worked out by. A day is worked out again by version 2 while all of its sources are kept, and a frozen day stored by version 1 stays as stored: its episode counts are not worked out again by the newer rules, so all of its numbers come from one version. A stored episode of any version that can no longer be measured (its health rounds are gone) is still counted on its day as stored.

When a day is worked out again: only finished days, and only while every health round of the day (and the round before midnight) is still kept. A stored day is not changed again once its path checks or its incidents have started to be pruned, so a stored number never drops because its source was deleted. A part of a new day whose source is already partly gone is stored as NULL, never as zero. The one exception: when an episode measured again differs from its stored row in a part the day counts (its false alarm mark after a verdict is set or taken back, fault or warning, or its detect or recover time, for example when it resolves after its day was stored), the episode counts of its stored day are worked out again from the stored episodes, as long as all of that day's incidents are still kept. Its health and path numbers stay as stored. The episode itself is only measured again while the health rounds from its start are kept (`retentionDays`), so a verdict on an older episode does not change its day.

`GET /api/admin/aiops/reliability?days=30` (any signed in admin) answers `{ rulesVersion, days, recorder }`: the stored days of the last 1 to 3650 days, oldest first, and when the recorder last ran. Each day also has `coverage_pct` (the watched time over the whole day), `open_uptime_pct` (the uptime over the watched time while the kiosk was meant to be open, NULL when the closed time is not known or no open time was watched) and `older_rules` (true when the day was worked out by an older `rules_version`, so it is not directly comparable with the newer days). It is 503 while migration 020, 021, 023 or 024 has not run, and the Reliability card then says to run db:migrate.

What the version 1 rules gave on the kiosk PC's history (a copy of the source tables from 15 Dec 2026, worked out as at 15 Dec 10:00 UTC): 29 days, 16 Nov to 14 Dec. Four days had no watched time. Every other day had 100 % uptime except 22 Nov (97.079 %, two database checks that said down). The visitor path checks cover 8 to 14 Dec; on 11 Dec 1 of 11 checks was down (90.909 %). There were 34 fault episodes and 149 warnings, and none of them was a false alarm (no episode had one on 16 Dec either), so migration 021 changes none of these numbers. All 34 faults have a time to recover (median 843 s, largest 4741 s), and 7 have a time to detect (median 962 s). The time to recover is mostly the close rule itself (the fault has to stay away for `clearAfterMinutes`, 10 minutes by default, and the incident closes at the first check after that), so a change shows in it only when faults last longer than that. Two examples of the watched time rule:

- Incident 146 (Mail login failing): its `since` was 29 hours before it opened, but the PC was off for most of that time, so its time to detect is 1800 s, the two rounds that were watched.
- Incident 160 (Database slow): it opened on 11 Dec and resolved on 13 Dec. Only 900 s of that was watched, so its time to recover is 900 s.

Tests: tests/unit/aiopsReliability.test.js (watched time and the 15 minute cap, the kiosk and database rounds, the outages, the episodes and which one gets the evidence start, watched time for detect and recover, a whole pass with a test incident left out, which days are worked out again, NULL for a missing part and for a day with no watched time).

## The AI switches are read when the model is asked, and the rules always answer, 16 Dec 2026

The switches decide only whether Ollama may be asked. They no longer decide whether an incident gets advice.

- `conf().mayAsk` in advisor.js is true only when the advisor's own switch (`advisor.enabled`), the old Local AI models switch and the AI Settings switch for all AI features are all on. `adviseOne` reads it right before the call to Ollama. An incident that was queued while the switches were on, and reaches the front of the queue after one of them went off, gets rule advice and is never sent to Ollama. The advice is marked `advisorOff` or `localAiOff`.
- The switches are read again when Ollama answers. A call can take up to 120 s. If a switch went off during the call, the model's answer is dropped and rule advice is saved instead, marked `offDuring`, with the reason in `fallbackReason`.
- `request()` and `sweep()` no longer stop when the advisor is switched off, so every open incident still gets rule advice. `POST /api/admin/aiops/incidents/:id/advice` no longer answers 409 for a switched off advisor: it queues the incident and the rules answer.
- The advice box on the Maintenance & Diagnostics page is titled by where its advice came from: "AI adviser" with the brain icon for an Ollama answer, "Advice from rules" with a clipboard icon for rule advice. Before, every box said "AI adviser" and only the tooltip said the advice came from the rules. With AI off and no advice yet, the box says the built in rules give the advice and its button is "Get advice from the rules". On rule advice, the link in the box head is "Ask the AI adviser" while the model may be asked.
- The incident timeline says why the rules answered: the local AI was off, the AI adviser was off, or AI was switched off while the model was answering.

Not changed: the AI Settings store and its defaults, so an install where the advisor switch was never saved still counts it as on. Old advice is not marked as out of date. A new opening, reopening or severity change already gets new advice from the sweep.

Tests: tests/unit/aiopsAdvisor.test.js (the advisor off still gives rule advice and asks no model, each of the two switches turned off during a call, an incident queued before the advisor went off).

## Tests in the four AI modes, 17 Dec 2026

What each mode means here: Mode 1 is every AI feature off (a new install), Mode 2 is AI switched on, Mode 3 is AI switched on but the model is not running or answers too slowly, and Mode 4 is AI switched off while the model is still answering.

tests/unit/aiModes.test.js runs one "Kiosk server down" incident through the real engine, the real advisor, the real AI Settings store and the real fixer in all four modes. Each test checks that the AI switches only change where the advice text comes from:

| Mode | The model | The advice | The fix offer | The fix |
|---|---|---|---|---|
| 1, every AI feature off | never asked | from the rules, marked "local AI off" | Start kiosk server, needs an admin's approval | runs once an admin approves |
| 2, AI switched on | asked once | from the model | the same as in Mode 1 | never runs by itself in 10 more minutes |
| 3, model refused or too slow | asked once | from the rules, with the reason; the status shows the last error | the same as in Mode 1 | runs once an admin approves |
| 4, switched off during the call | its answer is dropped, and Ask again does not reach it | from the rules, marked "off during"; the earlier model advice keeps its source | the same as in Mode 1 | runs once an admin approves |

- Mode 2 also checks that the incident itself (its fingerprint, severity, title, start time and state) is the same with AI on and off.
- The incident file wording is checked by loading the page code: model advice from before the switch went off is still shown as the AI adviser's, and the rules advice after it says AI was switched off while the model was answering.
- A source check makes sure the detectors, the forecasts, the outlook, the incident file, the evidence, the reliability numbers and the fixes do not load the AI Settings store or the advisor. incidents.js and reliability.js do read the AIOps settings file for their timings and how many days to keep, and that file also holds the local AI switch, but neither of them reads that switch. The same search must find the two places that do load the AI parts (engine.js and settings.js), so a miss is a real miss.
- Each check was seen failing once on purpose: the model asked while AI was off, the answer kept after the switch went off, a fix that ran by itself, a missing reason, the wrong timeline wording, and an AI require added to outlook.js and to fixes.js.
- tests/smoke.js (CI only, where the server starts with every AI feature off) now also checks that the Feedback Reports model modes and Translate to English answer 409 before a model or Google is used, and that Rule Based Analysis is not refused.

Already covered elsewhere: tests/unit/aiopsAdvisor.test.js (a refused or failing model, each switch turned off during a call, the master switch), tests/unit/aiSettings.test.js (the defaults and the store), tests/unit/aiopsFixes.test.js (when a fix may run by itself).

Limits of these tests: the database, the health checks, the model and the kiosk start are fakes, so they show how the code decides, not how a real Ollama or a real kiosk PC behaves. Not tested: a real Ollama that is stopped or slow, the tablet camera models, and fault simulation (not built).

What each AI feature has tests for, mode by mode ("not tested" means no automatic test covers it yet):

| Feature | Mode 1, all off | Mode 2, on | Mode 3, model fails | Mode 4, off during a call |
|---|---|---|---|---|
| Incident advisor and fixes | aiModes.test.js | aiModes.test.js | aiModes.test.js | aiModes.test.js |
| Feedback Reports model modes | smoke.js (409) | feedbackModels.test.js (a fake model) | feedbackModels.test.js | feedbackModels.test.js |
| Feedback Reports Xenova sentiment page | smoke.js (409) | not tested | not tested | not tested |
| Translate to English | smoke.js (409) | not tested | not tested | not tested |
| Pledge wall sentiment check | aiSettings.test.js (word rules only) | not tested | not tested | not tested |

## Feedback Reports when the model cannot answer, 17 Dec 2026

The Feedback Reports page can analyse the visitor comments with a local model (Xenova AI, Qwen AI, Gemma AI or LocalGPT) instead of the rules. Before this change, a comment whose model call failed was counted as "neutral" and saved in the analysis cache as if the model had answered, and an Ollama call had no time limit, so a stopped or hanging model gave a wrong result that looked real.

How it works now (backend/features/admin/feedbackModels.js, called by the feedback insight route in admin/routes.js):

- Each Ollama call has a time limit of 60 s, which also leaves time for the first call to load the model.
- The first call that fails or runs out of time stops the whole analysis. The page shows the error with the model's name and the reason, for example "Qwen AI is not available (Ollama is not running)", how many comments were done before it stopped, and that it can try again or use Rule Based Analysis. No chart is shown, so nothing is counted as neutral because of the error.
- Answers that did come back are still saved in the cache, so the next try only asks the model about the rest. A failure is never saved.
- A run that is replaced by a newer one, or that the page leaves, is a cancel, not a failure, so it never shows as a dead model.
- The AI Settings switch for the report models is read again before and after each comment. Switching it off during an analysis stops it with the same "switched off" answer as a new request, and an answer that comes back after the switch went off is dropped.
- The Xenova engine goes through the same failure check.

tests/unit/feedbackModels.test.js covers a refused model, a timeout, a missing model, a server error, a cancel, the stop at the first failure, the cache, and the switch going off during a run, with a fake HTTP call. A source check makes sure none of the four engines in routes.js returns "neutral" after a failure. Each check was seen failing once on purpose: no time limit, a failure returned as neutral, a cancel reported as a failure (in the call and in the run), a run that carried on after a failure, no check after the answer, the old Xenova catch, and the switch check removed from the route.

Limits and known gaps:

- Not tested against a real Ollama or a real Xenova model; the calls are fakes.
- Old "neutral" answers that were cached from failed calls before this change are still in the analysis cache. They cannot be told apart from real neutral answers, so they were left as they are.
- The separate Xenova sentiment page (/feedback-sentiment-analysis) already stopped with an error when the model failed, so it was not changed, and it still has no time limit.
- Translate to English (the previous team's code, not changed here) still has no time limit on its call to Google.

## A failed AI settings save never leaves a feature on that was not switched on, 23 Dec 2026

Saving the AI settings can write two files: backend/data/ai-settings.json (the switch for all AI features and the three features kept there) and the advisor switch in aiops-settings.json. Before this change the AI settings file was always written first. A request that switched "All AI features" on and the incident advisor off together, and whose second write failed, left the advisor working. The answer said "Could not save the AI settings.", and Audit Logs had no row for the switch that did change. The AI Settings page sends one switch per save, so the page itself never sent such a request, but the API accepted it. A PC whose AI settings file was missing and could not be made also threw an error each time the server checked whether a feature may use AI, instead of answering off. The check of a visitor's pledge then failed as a whole, and the pledge was approved without the result of the word rules. And when the answer of a save was lost on the way back, the page said "Not saved" while the server had saved the switch.

How it works now (backend/features/aiSettings/store.js and saveRoute.js, frontend/admin/js/aiSettings.js):

- When a save switches "All AI features" on, the advisor switch is written first and the AI settings file last. Every other save writes the AI settings file first. So in the moment between the two writes a feature only works if it worked before the save or the save switches it on. What happens after a failed write changed on 24 Dec 2026, see the next section.
- A save that does not change the advisor switch does not write aiops-settings.json. The one exception is the first save on a PC that has no AI settings file yet, because that save makes the file first (see below).
- While aiops-settings.json cannot be used and the server never read a good one, nothing is written over it from here: the file would hold built in detection settings that nobody chose. The switch is refused, and the answer names the file and says to save Detection settings first. A missing AI settings file is not made in that time either, so every AI feature counts as off.
- When a write fails, the server answers with an error and the switches as they are saved now. Each asked switch that did change gets its Audit Logs row, the same as in a full save.
- After an error, or when no answer comes back, the page reads the settings from the server again and shows what is saved. It says "All AI features are on now. The first answer of the server failed, so the page checked again." when the switch is at the asked value, and "Not saved." with the reason when it is not. When the page cannot read the settings either, it says that it could not check whether the change was saved, and asks to open the page again before changing a switch. Since 25 Dec 2026 the page does not read again when the failed answer itself says that the asked switch did not change. It then says "Not saved." with the reason. An answer to a read that was sent before a save was answered is not used, so it cannot put the old switches back.
- A PC without an AI settings file gets one the first time the server reads it, with every feature off, and the advisor switch in aiops-settings.json goes off with it. Audit Logs gets no row for that, because no admin asked for it. When the file cannot be made, every feature counts as off, the server logs it once and tries again at most once a minute, and no switch is saved until the file can be made. A request with an unknown switch is refused before this set up starts.
- An AI settings file that is there but cannot be opened counts as every feature off too on a server that has not read it yet, and a save is refused in both cases, so nothing is written over switches that nobody can see. (Switching "All AI features" off is never refused, see the next section.) A file that can be opened but holds something else than settings is replaced by the next save, as before.

tests/unit/aiSettings.test.js takes three switches, one of each kind: the switch for all AI, a feature kept in the AI settings file, and the advisor. It runs every request that sets one, two or three of them on or off, from each of their 8 starting states, with each of the two writes failing in turn (416 saves). Each run checks that no feature works afterwards unless it worked before or the save switched it on, and that a failed save reports exactly the switches that changed. Other tests run the save route with a store on temporary files (a full save, a half save, nothing saved, a refused request, an error after the save), and cover the write order, a new PC whose files cannot be made or read, the warning and the wait between two tries, a file that cannot be opened, and the page's words after each kind of answer (run in a small fake page).

The save route was also run for real on 23 Dec on a test copy with the test database, with the copy's incident settings file made read only so that its write failed. The answers below are the words of that day. A request that switches all AI on and the advisor off answered "Could not save the AI settings." and left every switch as it was. A request that switches all AI off and the advisor on answered "Only part of the change was saved.", named the switch for all AI, and wrote its Audit Logs row. The same run on the code before this change left the advisor working after the first request, and wrote no Audit Logs row for the switch that changed in either request. The page was checked in a real browser on the same test copy: a lost answer, a save that never reached the server, and a save and a read that both failed.

Limits and known gaps:

- On a new PC the kiosk server (through the pledge check) and the admin server can both make the missing AI settings file in the same first seconds. The kiosk server's copy, with everything off, can then replace an admin's first save. The result is off, never on, and the code before this change had the same race.
- The route and the page were checked only on a test copy with the test database, never on the real kiosk. The failed write was made with a read only file. A full disk or another kind of write failure was not made.

## "All AI off" works when its file cannot be saved, and a failed save changes nothing, 24 Dec 2026

Before this change the switch "All AI features" only worked when backend/data/ai-settings.json could be written. With a read only file, a file that another program held open or a full disk, the server answered "Could not save the AI settings.", every AI feature kept working, and Audit Logs had no row for the try. And a request that switched on several features kept in the two files, whose second write failed, left the first one on.

Switching "All AI features" off (backend/features/aiSettings/store.js and saveRoute.js) now always works in the admin server. The server tries three places, and stops at the first that works:

| Where "off" is kept | Other server and after a restart | Answer of the server | Audit Logs |
|---|---|---|---|
| The settings file, backend/data/ai-settings.json | Off | 200, as before | AI_SETTING_OFF |
| A small file next to it, backend/data/ai-settings-off.json | Off. Both servers look for this file each time they ask for a switch | 200, with `held`, which says that the settings file could not be saved | AI_SETTING_OFF |
| The memory of the admin server | Not off. The kiosk server (port 3003) and a restarted server follow the settings file | 500, "Every AI feature is off in this server now, but that could not be saved.", with `held` | AI_ALL_OFF_NOT_SAVED |

- While AI is held off in one of the last two ways, a yellow note at the top of the AI Settings page says so, and says what a restart does. The switch shows off, and the page never says "Saved".
- Held in memory only, the server tries to write the small file again when a switch is asked for, at most once a minute. Opening the AI Settings page asks for the switches, so opening it again after a minute shows whether it worked.
- The next save on the page that works puts the switches into the settings file and removes the small file. Until then the small file wins, also over a settings file that somebody changed by hand. A small file that cannot be read, or that holds something else than a list of known switches, holds every AI feature off.
- When the small file cannot be opened or removed, AI is not switched on: the save fails, nothing is changed, and the answer names that file. While it cannot be opened, every AI feature counts as off, and no other save is taken either, except all AI off.
- Every press on "All AI features" that asks for off writes one Audit Logs row, also when AI was off already.

A save of several switches is all or nothing. When a write fails, the server puts back what it had written, answers "Could not save the AI settings, so nothing was changed.", and writes no Audit Logs row. A request that switches all AI off and also changes other switches is handled as two saves: all off first, which always works, and then the others, all or nothing. When only the others fail, the answer is "Only part of the change was saved."

The file can also fail to go back. A feature that the failed save had switched on is then held off in the same way as above (small file, or memory). A switch that it had switched off stays off. The answer names it, and it gets its Audit Logs row.

tests/unit/aiSettings.test.js runs 6,240 saves with faults: every request for three switches from each of their 8 starting states, with nothing held, with all AI held off and with one feature held off, each time with one of the first five writes failing and with every write failing from one of them on. No run lets a feature work that was off and not asked for, no failed save leaves a feature on, and "All AI features" off always works. Other tests cover each of the three places, the retry once a minute, a locked file, a damaged small file, a small file that cannot be removed, the route's answers and Audit Logs rows, and the words of the page (in a small fake page). tests/unit/aiModes.test.js switches AI off while the incident advisor waits for a model, in each of the three ways: the answer is dropped and no new question is sent.

Limits and known gaps:

- Audit Logs entries wait in backend/data too while the database is down. When no file can be written there, the entry of the press goes straight to the database, and it is lost when the database is down in the same moment.
- The third place covers one server only. The kiosk server runs the pledge check when a sign off is sent to it, and it cannot be told when no file can be written.
- An older version of the kiosk does not know the small file. When an update is put back to a version from before this change while the small file holds AI off, the settings file decides again.
- When the server is stopped between the two writes of a save, for example by a power cut, only the first one is saved, and Audit Logs has no row for it. No feature works then that was not asked for.
- An online request or a model that was asked just before the press is not called back. The incident advisor and Feedback Reports drop an answer that comes after it. The pledge check, Translate to English and the separate Xenova sentiment page finish the request they were working on. A pledge check that is on its way when AI is switched off is part of this: when its online answer fails after that, the local model is still asked once.
- The unit tests make the faults with stand ins. A real read only file, a real file held open by another program and a real folder that refuses every write were tried with the store and the save route, without a server. A full disk was not tried. The page was opened in a browser with a stand in for the server's answers.

## The AI Settings page while one of its files cannot be read, 25 Dec 2026

The switches of the AI Settings page are in two files in backend/data: ai-settings.json (all AI and three features) and aiops-settings.json (the detection settings, with the switch of the incident advisor). Another program, for example a virus scanner or a backup, can hold such a file for a moment, and a file can be damaged. This section says what the page and the server do then.

The page asks the server for the switches each time it opens: from the sidebar, from a link and after a refresh (loadAiSettingsPage() in frontend/admin/js/aiSettings.js, called by showPage()). Until the answer is there, the main switch is locked and shows neither On nor Off. When the switches could not be read, it stays locked and says "Not known", and a System Admin still has the button "Turn all AI off". Before 25 Dec 2026 only a click in the sidebar loaded them, so a refresh left the list of features empty and the main switch at off, whatever was saved.

ai-settings.json cannot be opened (backend/features/aiSettings/store.js):

- A server that read the file before goes on with those switches, as long as the time and the size of the file are the same. A server that has not read it yet counts every AI feature as off.
- A save is refused, except all AI off (see the section above). The answer is "Could not save the AI settings, so nothing was changed.", with the name of the file and "Try again in a minute." The page then says "Not saved.", also when the switches it shows happen to match what was asked. It reads the settings again only when no usable answer came, or when the answer says that the asked switch did change.
- When the server does not know the switches, a yellow note says that the page cannot show them, that nothing in the file was changed, and that the saved switches count again once the file can be opened.
- The main switch shows off then, so a click on it could only ask for on. That is why a button "Turn all AI off" stands under the note, for a System Admin only. It sends the same request as the switch. The button is there whenever AI only counts as off for the moment: also when the file is damaged, when only the memory of the server holds AI off, and when the small file that holds AI off cannot be read. It goes away once a file makes sure that AI stays off.

aiops-settings.json cannot be used:

- The page shows the same note about the file as Maintenance & Diagnostics, with one more sentence: the switch of the Incident advisor is in that file.
- While the server has only the built in detection settings to go by, nobody knows how the switch is saved. Every request that names the advisor is then refused, also one that asks for the value the page shows. The answer names the file and says what to do. Nothing is written, so the built in settings never land in the file from this page.
- All AI cannot be switched on while that file cannot be opened and the server never read it, because the advisor could start with it. With a file that is damaged or gone it can: the advisor then stays off until somebody saves Detection settings.
- Switching all AI off always works, also then.
- A PC without ai-settings.json gets that file only once the detection settings file can be used, because the switch of the advisor is written off first. Until then every AI feature is off, and the note names the detection settings file.

What the answers and Audit Logs say:

- When a save fails, cannot be taken back and only the memory of the admin server holds the switch off, the kiosk server goes by the file, which says on. The answer is then "The change could not be saved in full, and could not be taken back.", and Audit Logs gets an AI_SETTING_ON row for that switch.
- The small file that holds AI off, ai-settings-off.json, has a note of its own while it cannot be read. It names the file and says that AI can be on again as soon as the file can be read.

tests/unit/aiSettingsLocks.test.js runs the real stores and the save route on a temporary folder while one of the two files is held. On Windows, where the kiosk runs, a second process really opens the file without sharing it. On other systems no program can keep a file from the others, so there the test makes reading and replacing that file fail in the same way. The words and the button of the page are in tests/unit/aiSettings.test.js.
