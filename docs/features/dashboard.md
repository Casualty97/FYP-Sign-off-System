# Dashboard widgets

**Owner:** Role 3, Jun Kai (supervisor meeting 07, 2 Dec 2026: admins choose which widgets the Dashboard shows)

**Where the code is**

- backend/features/dashboard/catalogue.js holds the widget types (sizes, gallery group, and the roles that may have a type) and the standard board of each role.
- backend/features/dashboard/layout.js holds the role rule and each admin's board. The boards are kept in backend/data/dashboard-layout.json, which is seeded from backend/config/defaults/dashboard-layout.json.
- backend/features/dashboard/routes.js answers GET and PUT /api/admin/dashboard/layout.
- frontend/admin/js/dashboardPack.js works out where each widget goes on the board.
- frontend/admin/js/dashboardWidgets.js draws each widget, says where its numbers come from and writes the words of each tip.
- frontend/admin/js/dashboardBoard.js runs the board: moving, resizing, the gallery, saving, the refresh every 30 seconds and the tips. The page itself is the Dashboard section of admin.html and its block in admin.css.
- frontend/admin/js/dashboard.js keeps loadDashboardData and refreshDashboard (called by core.js, init.js and navigation.js) and the Feedback trends chart that Feedback Reports still uses.

**What it does**

The Dashboard is one board of widgets. Each admin arranges their own board and it is saved for their account, so it is the same on any PC they sign in from. An admin who has not changed anything sees the standard board of their role (see below).

- Sizes: Small (1 by 1), Medium (2 by 1), Large (2 by 2) and Extra large (4 by 2) on a board of 6 columns (8 on a very wide screen, 4 and then 2 columns on narrower screens). Each widget type allows only the sizes that suit it.
- Edit widgets (or a long press, or picking a widget up with the mouse) starts edit mode: drag a widget to move it and the others make room, pull its corner or right click it to change its size, use the minus badge to remove it (with Undo), Add widgets opens the gallery, Reset brings the standard board of the role back. Escape or Done ends edit mode.
- The board works without a mouse. "Add widgets" pressed with the keyboard leads into the gallery, and Escape or Done leads back. The button of a widget keeps the keyboard when it is pressed: Add becomes Added, and the next press takes the widget off again. A screen reader hears what was added, its size and how many widgets there are now. A widget that is removed with the keyboard hands it to the next widget.
- A widget also moves without dragging. In edit mode the arrow keys move the widget that has the keyboard, one place at a time and without a slide. Right click a widget (a finger: hold it) and choose "Move widget" for a small bar with four arrows and Done, which works with a finger or a pen too. Each step gives the order that a drag to the same place gives (`dashboardPack.step`), the arrow back undoes the last step, and an arrow that leads nowhere is grey. A small widget never stands under a free cell, because every widget takes the first free place, so it can have no way down. Escape or Done ends the move, and edit mode with it when the menu started both. After every step the whole widget is in the window (`inView`): the board takes its new height at once, and while the bar is open the board has room under it, so a widget of the last row can stand above the bar.
- A message with Undo stays 10 seconds, and it waits while the pointer or the keyboard is on it. F6 leads to its button and back, and Escape there puts the message away. After a press of a key the message names F6.
- A click with a slip of the hand (the mouse moves 6 pixels or more while the button is down) picks the widget up, but when it is let go in its old place edit mode ends again, nothing is saved and no page opens.
- Outside edit mode a click or a tap on a widget opens its page. A tap opens the page on the click that follows the touch, so that click cannot land on a button of the page that just opened.
- Under the page title stands the answer first, on every board: from 3 newest sign offs on that are not saved those (not while the kiosk is closed), then the worst open incident or alert with how many more there are, and "Show the next step" for an incident. When nothing needs somebody it shows the sentence of the header button about the sign off checks, for example "Visitors can sign off." (`mtPaintDot` in maintenance.js hands it over with `dashboardWidgets.signOff`), and the line under it says "No open incident and no alert." A grey row of Needs you (see below) is named there instead, for example "No open incident. 4 answers about food to read.", so the line never says that there is no alert while one stands in the list. Green needs four things: both lists were read, nothing in them needs somebody, the last sign off check passed, and nothing is unsaved or unknown about the newest sign offs. What is known about those stands in the line under the sentence, also beside an incident and with a closed kiosk. One or two that were not saved are the sentence itself while nothing else needs somebody (see "Real sign offs" in maintenance.md). A check without an answer is grey with "Open Maintenance". It cannot be removed, so an alert cannot be hidden by removing the Needs you widget (`answer` in dashboardWidgets.js, `drawAnswer` in dashboardBoard.js).
- When the automatic archive of old visitor records failed, is overdue or could not be checked, Needs you has a row for it, and the line under the title names it when nothing worse is open (31 Dec 2026). "Open" leads to Visitor Data Archive, for a System Admin only. The tile of that archive then says the same instead of the days to the next archive. The words come from the server (archive.md, `automaticState.js`).
- Needs you shows the open incidents first, the worst on top, and then the alerts. A click on a row of the Incidents widget opens that incident too. "Open" beside an incident opens it on Maintenance & Diagnostics. An incident that somebody handles, or that the newest check did not find any more, stands below the rest and does not count. A test incident is left out. When one of the two lists could not be read, the card says so. "No open incident and no alert" needs both lists.
- Visitor emails that did not go out have a row among the alerts, for example "5 visitor emails did not go out", and "Open" beside it leads to their list on Maintenance & Diagnostics. The line under the page title has the same button when nothing worse is open. While none of them can go out, the row is grey, says what they wait for and does not count, and the line under the page title says "5 visitor emails did not go out. They have to wait." When the emails could not be checked, the row says that ([email.md](email.md)).
- The Kiosk card does not cut its sentence at the edge, also not in a window of 320 px, where the smallest card has room for a few words ("Closed", "by an admin"). When the sentence has no room beside "Kiosk server" and "Kiosk page", those two rows give way and it takes the width of the card (dashboardWidgets.js, `noteThatFits`). A small card takes a shorter sentence, and the whole one shows when the pointer rests on it. In the narrowest one the time comes first and stays on one line: "until 8:00 am tomorrow".
- When the numbers of a widget could not be read again, it keeps the last ones and shows from when they are ("From 10:05"), until an answer comes. In a small card that time stands under the name, so the name can be read. Nothing else in the card moves for it. A request that brings no answer is given up after 20 seconds, the one about the kiosk after 8 seconds, so a server that hangs does not leave the board as it was. When the server gives no answer at all, the Kiosk and the System status widget say "Not known", like the map of the Maintenance page, and Kiosk says how it was the last time, unless Refresh was pressed since. An answer that breaks off half way counts as none. The button in the header asks at the same moment.
- Every text from the server is escaped before it is shown.
- A change is saved a moment after it is made. If the save fails, the page says so in plain words, keeps the change on the screen and saves it with the next change.

**The widgets and where their numbers come from**

Every widget reads a route of the admin pages, most of them the route its own page uses, so both show the same numbers.

| Group | Widgets | Routes |
|---|---|---|
| Visitors | Feedback today, This month, Feedback trends, Feedback breakdown, Visitors, Journey Passport, Most stamps | /api/admin/dashboard, /api/admin/visitor-trends, /api/admin/feedback-stats, /api/admin/journey-passport |
| Tree | Leaves, Pledges, Daily leaves and pledges | /api/admin/leaf-pledge-trends |
| Kiosk | Kiosk, Needs you, Intervention alerts, System status | /api/admin/server/status, /api/admin/aiops/incidents, /api/admin/intervention-alerts, /api/test-db |
| Monitoring | Hardware, Disk forecast, Incidents, System Health | /api/admin/hardware/live, /api/admin/hardware/settings, /api/admin/hardware/series, /api/admin/aiops/incidents, /api/admin/health/history, /api/admin/health/layout |
| Data | Visitor Data Archive, Audit log (System Admin only) | /api/admin/visitor-archive/overview, /api/admin/audit-logs |
| Shortcuts | Quick actions | none |

The Hardware widget uses the colours of the Hardware page for each part (CPU, memory, disk, GPU). The System Health widget leaves out the checks the admin removed on the System Health page, so both pages count the same checks.

When the large Needs you widget has no room for everything that is open, a last line says how many more need you and are not shown, so the rows and that line add up to the count in its title.

A share in a tip (Feedback breakdown, Journey Passport) follows the rule of the Reliability card on Maintenance & Diagnostics (`maintenanceReliability.pct`): 299 of 300 is 99.7% and 1 of 300 is 0.3%, so a share that is not whole never says 100% or 0%.

The Visitors widget counts two things and its words say which: the visitors who left feedback are people, and the other three numbers count sign offs, so somebody who came twice is one visitor with two sign offs. A sign off is not a proof that somebody was in the centre at that time.

**What counts as feedback of a day** (backend/features/admin/signOffDays.js, tests in tests/unit/signOffDays.test.js)

Feedback today, This month, Feedback trends, Leaves, Pledges and Daily leaves and pledges use one rule: a sign off counts on the day it was made, in Singapore time. It still counts after its feedback was archived, and after it was deleted, because the table deleted_record_counts keeps how many records of a day were deleted. The visitor number of the kiosk follows the same rule. Before 26 Dec 2026 these widgets left out archived feedback, so the curve of the year dropped to 0 for a month whose feedback had moved to Archived Feedback.

These count something else on purpose: the Feedback page lists what is not archived, so its "This month" can show fewer rows than the widget. Feedback breakdown, Visitors, Journey Passport and Most stamps also leave out archived feedback. "Without email" in Feedback breakdown also counts the temporary sign offs whose email the clean up deleted after its days, and its tip says so.

Feedback today says how many more or fewer there are "than by this time yesterday", because a day that is not over cannot be compared with a whole one. A card without room for that says "9 by now yesterday" instead. In a window of 320 px the numbers of Feedback today and This month are a little smaller, so that both lines of the note under them stand whole in the card (`numberAndNote` in dashboardWidgets.js). The two numbers come from the same answer of GET /api/admin/dashboard. Nothing is compared when yesterday had no feedback at all ("feedback, none yesterday"), when feedback of yesterday was deleted (the table keeps the day of a deleted record, not its time) or when the count of yesterday failed or took longer than 1.5 seconds, so it never holds up the numbers of today. While there is no feedback today and the kiosk page has been closed since midnight, the card says "the kiosk has not opened yet today". backend/features/serverControl/openState.js answers that (notOpenedYet), and only when the operating hours were not changed today and the History of the automation can be read.

**The intervention alerts** (getInterventionAlerts in backend/features/admin/routes.js, numbers from backend/features/admin/alertCounts.js, tests in tests/unit/alertCounts.test.js)

- The database counts every sign off of today, of this week and of last week that was not deleted. Weeks begin on Monday in Singapore. Before 26 Dec 2026 the alerts read the newest 800 answers, so from about 27 visitors a day on last week was cut short and a topic seemed to grow although the same number of visitors wrote about it.
- A topic grew when at least 2 answers of this week are about it and at least half as many again as last week up to the same day and time, so Monday morning is compared with last Monday morning. Archived feedback counts for this. The alert says how many answers there were in how many days, how many of them read as negative, and the number of last week. It is high from 4 negative answers on and medium from 1. The words are read by the rules of Feedback Reports (docs/features/analysis.md), which know a list of words and miss many complaints, for example "There was a cockroach in my food". So without a negative answer the alert is low, but it never says that all is well: it says that the check misses many complaints and asks to read the answers. It is a grey row in "Needs you" (`calm`) that does not count, the tag of the widget says "1 low" and not "No urgent alerts", and the line under the page title names it. Pledges are not read.
- "Open" beside a topic opens the Feedback page with the feedback of this week (`showFeedbackOfWeek` in feedbackFilters.js). The word of the topic stands in its search when all of these answers have it, because the search takes one word only. That page lists what is not archived, so the row counts only those as "to read", and when all of them are archived it has no "Open" and names the Archived Feedback page.
- Negative feedback needs review: the share is negative answers out of the answers with an opinion. Archived answers are left out of the three numbers of its text (negative, opinions, answers read), because somebody has dealt with them.
- Pledges wait for a decision: as many as the Pledgeboard lists as pending, however old they are (formatPledgeRow in backend/features/pledgeboard/routes.js decides).
- The photo alert stays silent while the camera is switched off on Parameters, because a visitor at the kiosk has no photo step then, even when phones may still upload a photo. A folder that cannot be written is told all the same.
- A question that fails gives an error, and the widget keeps its last alerts with the time they are from.
- With 21,000 sign offs in two weeks the alerts took about 1.2 seconds on the test PC, with 60 sign offs a day under 0.1 seconds.

**Roles**

- A widget type can name the roles that may have it (roles in catalogue.js). Visitor Data Archive and Audit log are only for a System Admin, because their routes answer 403 to every other role.
- The server leaves those types out of the board it sends, out of the gallery list and out of the standard board, and drops them when a board is saved. When a board is only opened, a widget the role may not have is left out of the answer but stays in the saved file, so opening a board never changes it.
- The gallery and Quick actions also leave out widgets and buttons whose page the role may not open. This uses the same rule as a page named in the address bar (adminPageFromAddress in navigation.js). The Kiosk widget opens Operating Hours, a System Admin page, so IT Admin and IT Staff are not offered it.

**The standard board of each role**

- System Admin: the cards of the old Overview (Feedback today, This month, Leaves, Pledges, Kiosk, Feedback trends, Needs you, Daily leaves and pledges, Feedback breakdown, Quick actions), then System Health, Incidents, Hardware, Disk forecast, Visitor Data Archive and Audit log.
- IT Admin and IT Staff: the old Overview with Incidents in the place of Kiosk, then System Health, Hardware and Disk forecast. The two roles share one board because IT Staff opens the same pages as IT Admin and only may not delete.
- Any other role gets the old Overview.
- Each standard board fills all its rows of 6 columns with no empty cell.

**The numbers refresh by themselves**

- Every 30 seconds the widgets on the board load their numbers again. This only happens while the tab is in front, the Dashboard is the page on screen and the admin is not holding or resizing a widget. A round that came while a widget was held runs when it is let go. The numbers go on in edit mode too, and while the gallery is open its pictures get new numbers with them, without touching its buttons.
- The slow numbers (a year of feedback, 30 days of hardware readings, the archive, the audit log, and the hardware and health settings) load at most every 5 minutes. One whose last load failed is asked for again at the next refresh, 30 seconds later, so a tile does not say "could not be loaded" for minutes after the database is back.
- When the database stops answering or answers again, the refresh does not wait for its next round (maintenance.md, the header button). Needs you shows no green dot while its lists could not be read again: they keep the time they are from.
- A number that changed is drawn straight away, without the count up. A widget whose numbers did not change is not drawn again, only once on a new day (Singapore time), because words like "tomorrow" or a time without its date are over then. New numbers wait while the right click menu is open, while a widget is held, or while the tip of that widget is open.
- A refresh that fails keeps the numbers on the screen, and the "updated" time under the title stays at the last refresh that worked. An answer of 401 (signed out) stops the refresh for good.
- Back in the tab after more than 30 seconds, the numbers catch up once and the 30 second timer starts again. The Refresh button loads every number and also starts the timer again.
- The refresh does not keep an admin signed in. The sign out after no activity (core.js, set on User Management) counts only clicks, touches and key presses, so a Dashboard left open still signs out after the set minutes. With "Keep me signed in" there is no such sign out for 1 day, and the refresh goes on all that time. The routes the refresh calls write no audit log rows and print nothing in the server terminal.
- No refresh starts in the last 30 seconds before that sign out, so the Dashboard sends no requests while the admin is being signed out. The server also ends the sign in properly when another request is still running: the session setup in backend/server.js uses `resave: false`, so a request that did not change the session does not save it again, and the old cookie stops working at once. tests/unit/sessionSignOut.test.js checks this.

**The exact number under the pointer**

- Every chart, bar, ring, row, health block and hardware tile shows its exact number in a small tip, for example "12 feedback" over "Thu, Dec 3" on Feedback trends. A chart shows the point nearest the pointer with a guide line.
- With a finger the tip shows while the finger presses, and sliding moves along the chart or from bar to bar. Holding still for about half a second still picks the widget up, and a tap still opens the page.
- The tip stays inside the board. It closes on Escape, on scroll, when the pointer leaves the widget and in edit mode.

**How a saved board is checked (layout.js)**

The server keeps only what the catalogue allows. A widget is dropped when its type does not exist, the role may not have it, that type cannot take its size, or its type is on the board already. A layout that is not a list, or that holds more than 40 widgets, is refused with nothing written. An empty board is kept as empty: only an admin with nothing saved gets the standard board of their role.

| Method | Route | File |
|---|---|---|
| GET | `/api/admin/dashboard/layout` | backend/features/dashboard/routes.js |
| PUT | `/api/admin/dashboard/layout` | backend/features/dashboard/routes.js |

GET answers with the admin's board, the standard board of their role, the most widgets a board may hold and the widget types their role may choose from. PUT takes `{ layout: [{ type, size, range }] }` and answers with the board as it was saved.

**Checks**

- tests/unit/dashboardLayout.test.js checks a saved board, the role rule and the standard board of each role.
- tests/unit/dashboardTodayFair.test.js checks what Feedback today compares and says, on cards of every width.
- tests/unit/dashboardMove.test.js checks the arrow keys and the bar of "Move widget", also against a drag to the same place.
- tests/unit/dashboardKeyboard.test.js checks the board without a mouse: the gallery, removing with Undo and the message.
- tests/unit/dashboardPack.test.js checks where widgets go on the board, and that the standard board of each role has no empty cell.
