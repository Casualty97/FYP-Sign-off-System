# Dashboard widgets

**Owner:** Role 3, Jun Kai (supervisor meeting 07, 2 Dec 2026: admins choose which widgets the Dashboard shows)

**Where the code is**

- backend/features/dashboard/catalogue.js (the widget types, their sizes and the standard board), layout.js (each admin's board, backend/data/dashboard-layout.json, seeded from backend/config/defaults/dashboard-layout.json), routes.js (GET and PUT /api/admin/dashboard/layout)
- frontend/admin/js/dashboardPack.js (where each widget goes on the board), dashboardWidgets.js (what each widget shows and where its numbers come from), dashboardBoard.js (the board: moving, resizing, the gallery, saving), the Dashboard section of admin.html and its block in admin.css
- frontend/admin/js/dashboard.js keeps loadDashboardData and refreshDashboard (called by core.js, init.js and navigation.js) and the Feedback trends chart that Feedback Reports still uses

**What it does**

The Dashboard is one board of widgets. Each admin arranges their own board and it is saved for their account, so it is the same on any PC they sign in from. An admin who has not changed anything sees the standard board, which holds the cards the Dashboard Overview had before: Feedback today, This month, Leaves, Pledges, Kiosk, Feedback trends, Needs you, Daily leaves and pledges, Feedback breakdown and Quick actions. The cards of the old Visitors and System tabs (Visitors, Journey Passport, Most stamps, Intervention alerts, System status) are in the widget gallery, so nothing was lost when the tabs went.

- Sizes: Small (1 by 1), Medium (2 by 1), Large (2 by 2) and Extra large (4 by 2) on a board of 6 columns (4 and then 2 columns on narrower screens). Each widget type allows only the sizes that suit it.
- Edit widgets (or a long press, or picking a widget up with the mouse) starts edit mode: drag a widget to move it and the others make room, pull its corner or right click it to change its size, use the minus badge to remove it (with Undo), Add widgets opens the gallery, Reset brings the standard board back. Escape or Done ends edit mode.
- Outside edit mode a click on a widget opens its page, through the same role rule the address bar uses, so a widget never opens a page the signed in role may not see.
- When Needs you is not on the board, its count is shown beside the page title, so an alert cannot be hidden by removing the widget.
- The numbers come from the routes the Dashboard used before: /api/admin/dashboard, /visitor-trends, /leaf-pledge-trends, /feedback-stats, /journey-passport, /intervention-alerts, /server/status and /api/test-db. Every text from them is escaped before it is shown.
- A change is saved a moment after it is made. If the save fails, the page says so in plain words, keeps the change on the screen and saves it with the next change.

**How a saved board is checked (layout.js)**

The server keeps only what the catalogue allows: a widget whose type does not exist, whose size that type cannot take, or whose type is on the board already is dropped. A layout that is not a list, or that holds more than 40 widgets, is refused with nothing written. An empty board is kept as empty: only an admin with nothing saved gets the standard board.

| Method | Route | File |
|---|---|---|
| GET | `/api/admin/dashboard/layout` | backend/features/dashboard/routes.js |
| PUT | `/api/admin/dashboard/layout` | backend/features/dashboard/routes.js |

**Checks**

- tests/unit/dashboardLayout.test.js (the checks of a saved board) and tests/unit/dashboardPack.test.js (where widgets go on the board).
