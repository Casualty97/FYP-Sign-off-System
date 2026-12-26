# Pulse screen

**Owner:** Role 2, Wei Jie

**Where the code is**

- backend/features/pulse/routes.js
- frontend/pulse/

**What it does**

Live sentiment wall: today / week / month counts, newest pledges, badge earners and a preview of tree visitors. Polls /api/pulse/summary on a fixed interval.

<!-- <Jun Kai start> -->
Role 3 hook (Visitor Data Archive, marked in routes.js and pulse.html): All-Time Pledges counts every pledge ever made, archived and deleted ones included (backend/features/archive/deletedCounts.js); its note says so. The today, week and month counts and the lists still show only what is on show. See docs/features/archive.md.

What this screen and the cards on the wall show to everybody (since 26 Dec 2026, tests/unit/pulseSummary.test.js):

- Newest pledges: the newest 8 that the pledge board shows. A pledge that waits for staff or was rejected is left out, and so is one whose words keep its leaf off the tree, also when staff approved it.
- Digital Leaves: the number of leaves that the 2D and 3D trees load for this year. The preview below it still draws the newest 80 visitors.
- Badge earners: only visitors whose name may be kept. Two visitors with the same name are two badge earners (27 Dec 2026). A visitor who comes back with the same email and the same name stays one, because the sign off keeps one row for them. The page gets the name and no number, email or hash of it. Two rows of one person cannot be told from two people: a person who types another email or another spelling of the name, or whose saved email cannot be decrypted any more, is shown as two, and so is a visitor who gave no email and comes back.
- When one of these cannot be read, the answer is an error and the screen keeps its last numbers.
<!-- <Jun Kai end> -->

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/pulse/summary` | backend/features/pulse/routes.js |
| GET | `/pulse` | backend/kioskServer.js |

**Task-sheet items for this feature**

- Corrected pulse screen layout for the 7 m by 2 m wall.

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- The newest pledges look at the newest 200 records. With more than 192 hidden ones among them, fewer than 8 are shown.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
