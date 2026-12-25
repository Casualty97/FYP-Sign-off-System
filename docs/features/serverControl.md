# Server schedules and control (hibernation)

**Owner:** Role 3, Jun Kai

**Where the code is**

Look (12 Nov 2026, picked from mockups; supervisor meeting 04 item 1): four tiles on top (Next stop, Next start, Right now, Mode), then the plan as a month calendar like a phone calendar: each day shows the policies that decide it as chips in their colours and the hours the kiosk runs, and clicking a day opens its week in the 7 days view (the bars now in the colour of each policy). Each policy has one of ten colours (field color, picked in its form; a new policy takes the first colour no other Active policy has; without one it gets a colour from its id); Stop policies are always grey. GET /api/admin/server-schedules/preview allows up to 42 days for the month. Then the policies, the controls and the automation details.

- backend/features/serverControl/runLog.js (why the kiosk stopped and started, and the check after the PC was off), powerEvents.js (reads the Windows System event log), recoveryView.js (the History to read only, for the page that opens after the PC was off), backend/core/stopNote.js (the note a program leaves when it is closed), startAll.js at the project root (writes that note too, and starts the admin server again when it ends by itself, with backend/core/starter.js and the rule in backend/core/starterPolicy.js)
- backend/features/serverControl/policies.js (the policy rules: priority order, which policy decides a moment, the on/off timeline, wake times, the 7-day preview; unit tests in tests/unit/policies.test.js), control.js (schedule, mode and automation files, kiosk probe, start and hibernate actions), scheduler.js (the once-a-minute runner, started by server.js only), wakeTask.js (Windows "RP Xperience Centre Kiosk Wake" scheduled task)
- routes still inside backend/features/admin/routes.js; files backend/data/kiosk-schedules.json, server-control-mode.json, server-automation.json
- frontend/admin/js/serverControl.js, countdown.js, kioskReload.js, historyLines.js (the names and rows of the History lines); frontend/admin/recovery.html with js/recoveryView.js (the page that opens after the PC was off)
- hibernate.bat, restart-app.bat, startup-monitor.bat at the project root

**What it does**

Policies (supervisor meeting 03, 4 Nov 2026). Each policy is Active (the kiosk runs) or Stop (the kiosk is off) for a time window, repeating every day, on chosen days of the week (listed one by one, Monday first), on every day of selected months, or on one date; "All day" is 00:00 to 00:00. The list order is the priority: at any moment the first enabled policy that covers it decides, and with no policy the kiosk is off. A new policy is placed just above the first policy it outranks: one date > days of the week > months > every day, and at the same level Stop > Active. Admins can drag a policy (or move it with the arrow keys on its handle) anywhere, for example an Active policy above a Stop policy so that it wins; "Default order" re-sorts. With only Active policies the result is the same union of windows as before. In AUTO mode the scheduler hibernates the PC right after the policies switch the kiosk off (once per switch, never just because the state is off, so a PC woken by hand stays on) and starts the kiosk server while the policies say it runs and the kiosk is not reachable, which is also what brings it back after the Windows wake timer resumes the PC. The wake timer is a scheduled task with WakeToRun and one-time triggers 3 minutes before every switch-on in the next 14 days (at most 40; after a longer Stop period, the first switch-on that follows it), rebuilt on every policy change and once a day, so a Stop day never wakes the PC, and removed in manual mode (the policies are paused, so nothing wakes the PC; switching back to automatic rebuilds it at once); wake timers must be allowed in the Windows power plan (the install script does that). The "Next 7 days" card shows which policy decides each part of the week; its arrows, date box (a calendar) and Today button show any other week, from 2 years back to 5 years ahead, and in manual mode the days are empty because the policies are paused. While a policy is dragged, a grey slot shows where it lands. The manual "Stop and hibernate" button hibernates as well; the previous team's "Start the day / End the day" button was removed on 6 Nov 2026 (its routes stay, they are the same start, stop and mode routes the Controls card uses). KIOSK_AUTOMATION=off switches all of it off (laptops, CI); dry-run only logs. The Automation card on the page shows the next stop and start, the wake-timer state and the last automatic actions.

Look (9 Nov 2026): the Controls card sat right under the Automation card, so the state and the mode switch were together. Since 17 Nov 2026 the Automation card is the History drawer: the History button at the top right (beside New policy) opens it from the right with the automation state (On, Paused, No policies, Dry run, Off on this machine, with its summary and the last check of the scheduler) and the recent automatic actions, refreshed when it opens and every minute while the page is open (the same ids as the old card, filled by `loadAutomationStatus`). A dry run and an unreadable status are also said on the Mode tile, so nothing important hides behind the button. Start kiosk, Close kiosk, Restart application and Hibernate server PC (called Stop and hibernate until 1 Dec 2026) show only in manual mode (Start kiosk is greyed while the kiosk is open), switching to automatic mode asks for confirmation first because the policies take over within a minute, and the switch is named for screen readers. With no policies the list offers a New policy button and Default order, Enable all and Disable all are greyed. The ordering rules sit behind "How new policies are placed", and Stop periods in the 7-day preview are hatched red like the Stop pills; a bar too short for its name shows the name only in its tooltip.

**Why the kiosk stopped and started (History, 18 Nov 2026)**

The supervisor asked for more than the times the policies switch on and off: also when the kiosk itself stopped and started, and what caused it (the program was closed, the PC was shut down, the power was cut, or something else). All of it is in one list, the History drawer of this page (button at the top right), newest first, with a filter: All, Starts and stops, Schedule. The list is `events` in backend/data/server-automation.json, kept to the newest 500 lines (it was 50) and sorted by time, because a stop is only written down at the next start, with the time it happened. `GET /api/admin/server/automation?limit=N` sends up to 500 lines (10 without `limit`, as before) and `eventsTotal`.

How a stop is found out. Nothing can write to a file at the moment the power goes, so the server leaves two traces while it runs and reads them at its next start (runLog.js, called once by server.js when it is listening):

1. "Still alive": every 20 seconds the server writes backend/data/run-state.json (its process id, when it started, the time now, whether the kiosk server answered). The last time in that file is when the run ended, to within 20 seconds.
2. A stop note: a program that is closed in a way it can notice writes backend/data/run-stop.json first, in one synchronous call (core/stopNote.js). startAll.js writes it for Ctrl+C, for a closed window (Windows sends SIGHUP), for a server that ends with exit code 0 (startAll.js then stops the other server too) and when the admin server ends by itself (it names the server and its exit code). Since 8 Dec 2026 startAll.js starts the admin server again after such an end and adds that restart to the note, so the History line of the new run says that startAll.js started it again (see "startAll.js starts the admin server again" below). The kiosk server ending by itself leaves no note, because the admin server keeps running. server.js writes it for its own Ctrl+C or closed window, for an error that ends it (the message is kept) and for any other exit (the exit code). Restart application on the admin page writes "Restart application was pressed on the admin page by <user>" before it restarts. The first note of a stop wins, so the program that knows the most is the one that is kept.
3. With no note, the server asks Windows: powerEvents.js reads the System event log from 2 minutes before the last "still alive", with one PowerShell call, and uses only event ids and values (never the message text, which changes with the display language). Kernel-Boot 27 says the PC started (0 cold start, 1 fast startup; 2 is only a return from hibernation), Kernel-Power 41 and EventLog 6008 say the start followed an unexpected shutdown, User32 1074 says who asked for a shutdown or restart and why, Kernel-General 13 that Windows shut down.

| What History says | When |
|---|---|
| Stopped: power lost | the PC started again and Windows recorded an unexpected shutdown (41 or 6008). Windows cannot tell a power cut from a held power button, so the sentence says "lost power or was switched off without shutting down" |
| Stopped: Windows error | the same, and event 41 carries a bug check code |
| Stopped: PC shut down / PC restarted | Windows shut down in the normal way; with event 1074 the line names the program that asked and its reason, for example a Windows Update restart |
| Stopped: PC went off | the PC started again but Windows has no record of how it went off |
| Stopped: window closed, Ctrl+C, Restart application, a server ended, error, ended by itself | the stop note |
| Stopped: program ended | no note and the PC stayed on: End task in Task Manager, or a kill from another program |
| Started: PC switched on / Windows sign-in / after a restart / Started | what began the run: the PC started (with its time), the logon shortcut of install.cmd (it runs `startAll.js --logon`, and startAll.js passes `--logon` on to the two servers), Restart application, or a start by hand |
| Started: again by itself | startAll.js started the admin server again after it ended by itself, for example "Started again by startAll.js 4 seconds after the admin server ended (exit code 1)." When startAll.js needed more than one try, the line says how many. The stop line before it says how the admin server ended |
| PC went to sleep, PC woke up | a "still alive" that comes more than 90 seconds late means the programs were paused, not closed; Windows says whether it was sleep or hibernation (Kernel-Power 42), and the wake line says how long |
| Kiosk server not answering / answers again | the main server asks the kiosk server (port 3003) once a minute and writes down a change |
| On hours started / Off hours started | the policies switched (automatic mode). The switch to on hours is new; it is never written on the first check after a start |
| Starting the kiosk, Kiosk started, Mode changed | Start kiosk and the mode switch on this page now say who pressed them |

A stop note that Windows also causes while it shuts down (the window closing, a server ending) gives way to a shutdown within 3 minutes of it; any other note wins, because a program that had time to leave a note was stopping already. A shutdown more than 3 minutes after the last "still alive" did not end the run either: the program had ended before. A run-state.json that cannot be read (a power cut can leave it half written) still counts through the time it was last written. A stop note only counts when it was written at the end of that run (from 30 seconds before its last "still alive" to a minute after), so a note from a start in between that failed never hides a power cut. The event log gets 90 seconds and a second try, because PowerShell is slow right after sign-in. When it still cannot be read (or on another system) the stop is written as "Stopped: cause not known", and the PC's uptime is the only sign that it restarted; with Windows Fast Startup the uptime does not start over, so in that one case the check after the PC was off is skipped.

Sleep and hibernation are only recorded here. Putting the PC to sleep, waking it and scheduling that stay with the system-level part (Role 4).

**After the PC was off (18 Nov 2026)**

When the server starts and the PC was off since its last run (a power cut or a normal shutdown, found as above), it checks the policies once (`recover` in runLog.js):

- Automatic mode and a policy says the kiosk runs now: it waits up to 90 seconds for the kiosk server (startAll.js starts it at the same moment), starts it if it still does not answer, and opens the History in the default browser of the person signed in to Windows (`https://<the PC's network address>:<PORT>/admin/recovery.html`; on Windows through `rundll32 url.dll,FileProtocolHandler`). Since 19 Nov 2026 the page opens at the PC's network address, the same one the QR code shows, and no longer at `localhost` (chosen on purpose). The address is asked for when the browser is opened, not when the server starts: right after a power cut the network can come up after the server, and then the address picked at the start is `localhost` or that of a virtual adapter. So the address is picked again each time, the way the server picks it at its start. With no network address at that moment the page opens at `localhost`, which always works on the PC itself. The costs of the network address: a browser keeps its certificate exception and its "Keep me signed in" per address, so a browser that only ever used the desktop link (`https://localhost:<PORT>/admin`) shows the certificate warning once for the new address, and again when the PC gets another address.
- Automatic mode and off hours (a Stop policy, or no policy): nothing is started or opened; the scheduler starts the kiosk when the next policy begins. startAll.js has started the kiosk server anyway, so it runs, but the kiosk page shows its closed screen (next section), and the History line says so.
- Manual mode: the policies are paused, so the kiosk comes back the way it was: checked and opened if the kiosk server answered before the stop, left alone if it did not.
- The mode or the policies could not be read (see below): nothing is started or opened, and the line says why.
- `KIOSK_AUTOMATION=off` (laptops, CI): nothing is started or opened. `dry-run`: only written down.

One History line says what was decided and done ("PC back on: kiosk checked" or "PC back on: nothing started"). A start that did not follow the PC being off (a restart of the programs, a sign-out and sign-in) opens nothing.

**Off hours: the kiosk page shows a closed screen (19 Nov 2026)**

The kiosk should be "off" when the policies say so, also after a power cut. Nothing in the system switched it off: the History recorded the switch-off and the kiosk programs kept running. The choice of 19 Nov 2026 is a closed screen for now. Stopping the kiosk server in off hours is planned for later, together with the system-level hibernation of Role 4; it needs startAll.js changed first, because startAll.js stops the other server when one of the two ends. That startAll.js change is done since 8 Dec 2026: when the kiosk server ends, startAll.js keeps the admin server running (see "startAll.js starts the admin server again" below).

- `backend/features/serverControl/openState.js` answers "is the kiosk open now?". Closed means all of these: the automation is on on this machine (`KIOSK_AUTOMATION`), the mode is Automatic, at least one policy is enabled, and the policies say the kiosk is off now. Manual mode, automation off or dry-run, or no enabled policy: open. So Manual mode reopens the kiosk at once, and a PC that does not use the policies never closes.
- Both servers put the answer into `GET /api/status` (`open`, `opensAt`, `closedBy`), next to `startedAt`, the time that server started.
- The kiosk page asks every 10 seconds (`frontend/feedback/js/heartbeat.js`) and covers itself with "The kiosk is closed. It opens again at 9:00 am." It is loaded again when the kiosk opens. On the start page nobody has begun a visit, so the closed screen comes at once, and the start page stays hidden until the first answer, so it never shows for a moment before the closed screen. A visitor in the middle of the form (or in the Lost & Found form) is not cut off: there the closed screen waits until nobody has used the screen for 75 seconds (every event the page's own idle timer counts, and a visit that is being sent).
- No program is stopped and nothing is refused on the server: the closed screen is the kiosk page covering itself. The tree, pledgeboard and pulse pages are not covered.
- After the PC was off, nothing extra is needed: the state comes from the policies, so a kiosk page that is opened in off hours closes by itself.

**When one of the files cannot be read (25 Dec 2026)**

The policies (kiosk-schedules.json), the mode with the Close kiosk mark (server-control-mode.json) and the History (server-automation.json) can be cut off by a power cut, damaged, deleted, or held open by another program for a moment. backend/core/settingsFile.js looks after them, the same as for the kiosk settings (docs/features/parameters.md).

- A running server goes on with the policies and the mode it read last. The kiosk opens and closes on time, a kiosk closed with Close kiosk stays closed, and a save writes the whole list with the change in it. The damaged file is copied first (kiosk-schedules.damaged-20261225-091500.json). While another program holds the file, a save is refused with the reason. The admin server and the kiosk server each go on with what they read themselves.
- A server that starts while the file is broken does not know them. Then the kiosk page stays open (without the policies only in automatic mode: in manual mode a kiosk closed with Close kiosk stays closed), the scheduler starts and records nothing, no fix starts the kiosk server by itself, and the page says "Not known" instead of "Manual". A change of a policy and Close kiosk are refused, because they would write a list without the other policies, or manual mode over automatic mode. System Health, the Maintenance page and the check of the archive time say that the operating hours are not known.
- A note at the top of the page says what is wrong, with buttons that make the file good again. For the policies (`POST /api/admin/server-schedules/again`, System Admin) that is "Save these policies again", or after a restart "Put 5 policies back": the list after the last change on this page, which policy-changes.json keeps. For the mode it is "Save as automatic mode" and "Save as manual mode". The same mode saved again keeps the Close kiosk mark and writes no History line. After a restart the mark is not known either, so the note asks to press Close kiosk once more when the kiosk was closed by hand.
- The button saves only the list that the page showed. The page gets a short `key` of that list and sends it back, also after the question. When the list is another one by then (the server restarted, policy-changes.json broke, another admin was faster), the answer is 409 "This list has changed in the meantime. Load the page again." and nothing is written.
- When policy-changes.json has no list either, there is no button, because an empty list would look like a repair and lose every policy. The person who looks after the kiosk then puts a backup of kiosk-schedules.json into backend/data. Without a backup, that person keeps a copy of the broken file in another folder and copies backend/config/defaults/kiosk-schedules.json over it. The kiosk then has no policies, and they can be added on the page. Nothing has to be stopped for this: both servers read the file again by themselves.
- A policy file that is deleted is made new by the first server that starts, as an empty list. That file has no date of a save (`last_updated`), so when policy-changes.json still has a list, the page says that the file was probably deleted and offers "Put 5 policies back". A new kiosk has no such list, and a list that an admin emptied has a date, so neither gets an offer. A deleted mode file is not found out like this: the new one says manual mode, and a Close kiosk mark is lost.
- A policy list or a mode that the next read could not use is never saved (settingsFile.save checks it first). An error while the scheduler checks the policies is written into the log once, and the next check runs a minute later. Before, it could end the server.
- Undo and Keep on Maintenance & Diagnostics answer "The list of Operating Hours changes cannot be opened just now. Try again in a moment." while another program holds policy-changes.json. When the policies are back but that file could not be written, Undo says both.
- The History is a log, so it has no note. A damaged one is copied (server-automation.damaged-...) and written new with every line the server still knows. A server that never read it starts a new list with one line that says so. While another program holds the file, new lines wait in memory. The mark that off hours were already written down (`lastHibernateKey`) stays with them, so a switch is written down once.
- A policy with a time or a day that cannot be used, typed into the file by hand, never applies, as before. The rest of the list still counts.

**Close kiosk, and a hibernate button that says what it does (1 Dec 2026)**

The only manual way to stop the kiosk was "Stop and hibernate", which put the whole server PC to sleep: the admin page for every admin, the wall screen and the tablets, until someone pressed the power button. Its one line warning did not say that. And the Kiosk label read "Kiosk running" in off hours, because it only said whether the kiosk server on port 3003 answers, which it does all night.

- Close kiosk (manual mode) closes the kiosk without stopping anything. `POST /api/admin/server/close` (System Admin) writes `kioskClosed: { by, at }` into the mode file, and `openState.js` then answers closed with `byAdmin: true` in manual mode (no admin name in the public `GET /api/status`). The kiosk pages show their closed screen, as in off hours. The mark lasts through a restart. Start kiosk removes it, and saving the mode again drops it. Both are History lines that name the admin.
- In manual mode Start kiosk and Close kiosk stand in the Right now tile at the top of the page, beside what the kiosk does now. Restart application and Hibernate server PC stay in the Controls card at the bottom, so a click meant for Close kiosk cannot put the PC to sleep. The switch keeps its name, "Automatic mode: on" or "Automatic mode: off".
- Hibernate server PC is the old button under a name that says what it does. Its dialog (`controlDialog` in serverControl.js, on the kit dialog classes, because `uiConfirm` only shows one block of text) names the server PC (`server_name` from `GET /api/admin/server/status`) and lists three short points with icons: the kiosk screens and the admin page go offline, it stays off until someone presses its power button, and save open work first. A "Close kiosk instead" button under them closes the kiosk without asking again, and the dialog starts on Cancel. Close kiosk asks in the same style.
- The Kiosk label on the Operating Hours page (pill and Right now tile) and the Kiosk tile on the Dashboard follow the kiosk pages' own answer (`kiosk` in `GET /api/admin/server/status`): Kiosk open, Closed (off hours), Closed (Stop policy), Closed by an admin, or Kiosk stopped when the kiosk server does not answer. In manual mode Start kiosk works while the kiosk is stopped or closed, and Close kiosk while it is open.
- The startup line of the main server and the Schedules line on System Health say when an admin closed the kiosk.

**The kiosk page comes back by itself (19 Nov 2026)**

When the server PC lost power, the kiosk pages on the tablets stayed on a page whose requests failed, and somebody had to reload each one after the server was back. The same 10-second question fixes that:

- No answer for 30 seconds: the page covers itself with "The kiosk is offline. This screen comes back by itself when the kiosk is on again." One slow answer is not enough, so a busy moment of the server does not cover a visitor's form.
- The server answers again, twice in a row: the page is loaded again when `startedAt` changed (the server was started in between), and only uncovered when it did not (just the network was away), so a visitor's answers stay.
- A restart that the page did not see (shorter than the 30 seconds): the page is loaded again at once on the start page, and during a visit once nobody has touched the screen for 75 seconds.
- Limits: a tablet whose browser itself shows an error page (it was reloaded or switched on while the server was off) has no script running, so it cannot come back by itself; a kiosk browser app with "reload on error" covers that. Each tablet has to load the page once after this change to get the new script.

**The page that opens: the History without a sign-in, to read only (18 Nov 2026)**

The first version opened `/admin`, which stopped at the login page: nobody is at the PC when it opens, so nothing was shown. Now `frontend/admin/recovery.html` opens. It shows the History straight away: "What happened" (the stop, the start and the "PC back on" line of this start, oldest first), "Since then" (updated every minute) and "Before that".

It is not a way into the admin page. A sign-in without a password after a power cut would let anyone who switches the PC off and on into the admin page, on a screen that visitors can see. So the page gets the History lines and nothing else:

- The server makes a link when it opens the browser (`issue` in `backend/features/serverControl/recoveryView.js`): 48 random hex characters after `#` in the address. The page takes it off the address at once and keeps it for that tab only.
- `GET /api/admin/recovery-view` gives the newest 60 History lines only to a request that carries that link in the `X-Recovery-View` header and that comes from the PC itself: the address of the connection, never a header, is `127.0.0.1`, `::1` or one of the PC's own network addresses (`isOwnAddress` in `backend/core/localPc.js`). The own addresses count since 19 Nov 2026, because a browser on the PC that opens the page through the PC's network address connects from that address. Another machine cannot use the PC's address as its own (the answers would go to the PC), so it gets 403; a wrong or missing link gets 401. The refusal of another machine is covered by a test that sets the address of the connection; from the laptop itself every one of its addresses now counts as the PC.
- The link is kept in memory only. It ends when the kiosk programs stop, when the next one is made, or after 24 hours. It is never written down: the History line names the page without it.
- The link is not a sign-in: it opens these lines and nothing else, so it adds no way into any other route. The page has a "Sign in to the admin page" button that leads to `/admin#schedule-history`; after the sign-in the admin page opens the Server Schedule page with its History drawer (`openAdminLinkTarget` in core.js).
- A browser that chose "Keep me signed in" and is still accepted by the server skips the read-only page and goes to the admin page with the History drawer open.

The names and rows of the History lines are in `frontend/admin/js/historyLines.js`, shared by the drawer and this page.

Three things had to change for an unattended start to work:

- The scheduler's first automatic kiosk start now waits 90 seconds after the server starts (`STARTUP_GRACE_MS`). It used to check after 5 seconds. A kiosk server that startAll.js had started but that was not listening yet could get a second copy; the two then fight for port 3003, and when startAll.js's own copy loses, startAll.js stops the main server too. Since 8 Dec 2026 startAll.js keeps the main server running when its kiosk server copy ends.
- backend/core/db.js waits 5 minutes for a MySQL that does not answer yet (connection refused, timed out) instead of 30 seconds. After a power cut Windows can sign in while MySQL is still starting; a server that gave up then ended, startAll.js stopped the other one, and nothing started them again. Since 8 Dec 2026 startAll.js starts the main server again after such an end, under the rule in "startAll.js starts the admin server again" below. A MySQL that answers with an error (wrong password, unknown database) still ends the server after 6 tries.
- Two settings outside the software, for the person who sets up the PC: the PC must switch itself on when power returns (firmware setting, often "Restore on AC power loss: Power on"), and Windows must sign in by itself, because the logon shortcut and the browser both need a signed-in session. The installer changes neither.

Not tested on real hardware yet: the power-cut line is proven with recorded events (a real Windows Update restart of the development laptop, and the documented events of an unexpected shutdown), not with a PC whose power was pulled.

**startAll.js starts the admin server again (8 Dec 2026)**

Before this change startAll.js stopped both servers as soon as one of them ended by itself. A crash of the kiosk server took the admin page and the tablets down with it, and a crash of the admin server left the whole kiosk off until somebody started it again by hand. startAll.js now treats the two servers differently (backend/core/starter.js, with the restart rule in backend/core/starterPolicy.js):

- When the kiosk server (kioskServer.js, port 3003) ends by itself, the admin server keeps running, so the tablets and the admin page keep working. startAll.js does not start the kiosk server again. The health check reports it as down, which opens the incident "Kiosk server down", and the fix of that incident starts the kiosk server. With the fix mode "ask" that fix waits until a System Admin approves it.
- When the admin server (server.js) ends by itself, startAll.js starts it again after a short wait. The wait depends on how many restarts there were in the past hour: 3 seconds before the first one, then 10, 30, 60 and 120 seconds. The terminal says "Process ended: backend/server.js (code 1). Starting it again in 3 seconds." and then "Starting backend/server.js again."
- startAll.js gives up and stops both servers when the admin server ended within 60 seconds of its start 2 times in a row (it cannot start, for example because of a wrong setting), or when startAll.js had already started it again 5 times in the past hour. The terminal then says why, and the stop note keeps that sentence, so the History line of the next start says it too.
- A server that ends with exit code 0 was stopped on purpose, so both servers stop, as before. Ctrl+C, a closed window and Restart application are stops on purpose too, and nothing is started again after them. A Ctrl+C during the wait before a restart cancels that restart, and the stop note says that the programs were stopped before startAll.js started the admin server again.
- The admin server that was started again reads the stop note at its start. It only believes the restart in the note when its own parent startAll.js wrote it, within 30 seconds of its own start, and never after the PC was off. History then shows "Started: again by itself" with how long the admin server was gone.
- When startAll.js stops both servers on purpose after its own kiosk server had already ended, it also stops the kiosk server that the fix of "Kiosk server down" started outside startAll.js. Its process id is in backend/kioskServer.pid, but that file is never deleted, so startAll.js first asks Windows which program that process is. It is only stopped when it is a node program that runs this folder's kioskServer.js and was already running before the stop began. This only happens on Windows. After Restart application startAll.js leaves it alone, because Restart application ends whatever listens on the kiosk port itself.
- Only one kiosk start runs at a time (`sharedStart` in control.js). A cold start can take up to 30 seconds. A second start in that time, for example Start kiosk pressed twice, or the button and a policy together, does not start a second kioskServer.js (which would overwrite backend/kioskServer.pid). It waits for the running start and gets its answer. Every start that really launches the kiosk server, the Start kiosk button included, records the start time that the policies and the incident fix share, so neither the policies nor an automatic incident fix starts the kiosk server by itself within the next 5 minutes.
- Maintenance & Diagnostics shows each restart as an incident that is already over: "Admin server stopped and was started again by itself" when the admin server was still running a minute after the restart, or "Admin server stopped, and its restart did not last" when it was not. See "Restarts by startAll.js" in aiops.md and the Maintenance page in maintenance.md.

Limits:

- The restart is proven with unit tests and with runs of startAll.js on a temporary copy with stand in servers (tests/unit/starter.test.js and tests/unit/serverStart.test.js), not yet with `npm start` on the real kiosk PC.
- Windows gives the programs about 5 seconds after a window is closed. Asking Windows about the kiosk server that the fix started took about 2 seconds on the development laptop and gives up after 3 seconds. When it gives up, that kiosk server is left running, and at the next start the stop line in History says so. This was not tested on the real kiosk PC either.
- While startAll.js waits before a restart (3 seconds to 2 minutes), the admin server is down, so the tablets cannot send feedback and the admin page does not open.
- startAll.js never starts the kiosk server again itself. With the fix mode "ask" the kiosk server stays down until a System Admin approves the fix.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/countdown-management` | backend/features/admin/routes.js |
| PUT | `/api/admin/countdown-management` | backend/features/admin/routes.js |
| GET | `/api/admin/kiosk-status` | backend/features/admin/routes.js |
| GET | `/api/admin/server-schedules` | backend/features/admin/routes.js |
| POST | `/api/admin/server-schedules` | backend/features/admin/routes.js |
| DELETE | `/api/admin/server-schedules/:id` | backend/features/admin/routes.js |
| PUT | `/api/admin/server-schedules/:id` | backend/features/admin/routes.js |
| PUT | `/api/admin/server-schedules/:id/toggle` | backend/features/admin/routes.js |
| POST | `/api/admin/server-schedules/disable-all` | backend/features/admin/routes.js |
| POST | `/api/admin/server-schedules/enable-all` | backend/features/admin/routes.js |
| GET | `/api/admin/server-schedules/preview` | backend/features/admin/routes.js |
| POST | `/api/admin/server-schedules/reorder` | backend/features/admin/routes.js |
| POST | `/api/admin/server-schedules/again` | backend/features/admin/routes.js |
| GET | `/api/admin/server/automation` | backend/features/admin/routes.js |
| GET | `/api/admin/server/mode` | backend/features/admin/routes.js |
| POST | `/api/admin/server/mode` | backend/features/admin/routes.js |
| POST | `/api/admin/server/restart` | backend/features/admin/routes.js |
| POST | `/api/admin/server/start` | backend/features/admin/routes.js |
| GET | `/api/admin/server/status` | backend/features/admin/routes.js |
| POST | `/api/admin/server/stop` | backend/features/admin/routes.js |
| GET | `/api/feedback/countdown-timer` | backend/features/feedback/routes.js |

**Task-sheet items for this feature**

- Enhance Hibernation setting via policy-based setting (meeting 03: Active and Stop policies, single weekdays, specific beats general, drag-and-drop priority).
- Supervisor, 18 Nov 2026: record when and why the kiosk stopped and started, and after a power shutdown check the policy, start the kiosk and open the admin page: built 18 Nov 2026 (see the sections above). After the test on 18 Nov 2026 the page that opens is the History to read only, not the login page.
- Install and uninstall scripts for the whole application: built 12 Nov 2026, see [install.md](install.md) (`install.cmd`, `uninstall.cmd`).

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Auto-archive never ran when the PC hibernates every night (old 6466-6487): fixed in November 2026, see docs/features/archive.md.
- Waking from hibernation needs a PC whose firmware supports RTC wake (most desktops do); that is for the system-level part of Role 4.

**Hibernation at the system level belongs to Role 4 (12 Nov 2026)**

The task sheet gives "Set up server hibernation scheduling at the system level" to Ryan (Role 4), so the parts of this feature that did it were removed: the scheduler no longer hibernates the PC when the policies switch the kiosk off (it records the switch-off in the automation log as "Off hours started"; the kiosk server keeps running, the choice of 12 Nov 2026 until the system-level part exists, the kiosk page shows a closed screen since 19 Nov 2026, and the page says "Off hours" instead of "the kiosk is off"), and the "RP Xperience Centre Kiosk Wake" Windows wake-timer task (backend/features/serverControl/wakeTask.js), its status on this page and its check on System Health are gone. What stays here (Role 3, point 1): the policies, the calendar and the 7-day preview, the next stop and start, starting the kiosk server when a policy needs it, and the previous team's manual Stop and hibernate button. For the system-level part, `GET /api/admin/server/status` gives the next stop and start, and `policies.wakeTimes` lists the coming switch-on times.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
