Title: fix(admin): every page says "Not known" while the server gives no answer

## What changes

When the server stopped answering, the line at the top of Maintenance said so. But the map, the live twin and the Dashboard went on showing old answers in green, as if they were from now.

- **Map and live twin:** every box that a check watches says "Not known" from the same moment as the line at the top. The admin server says "Not answering" in both, in the same grey as the header. It is not red, because the page cannot tell a server that is down from its own network that is down. When its answers are errors it says "Not known".
- **The panel of a box** says "Not known" too. Before it said "Nothing flagged. Its last check passed."
- **Recent activity** says "Could not be read just now." and no longer "Nothing yet."
- **Dashboard:** the cards Kiosk and System status say "Not known", with the time of the last answer. A request that hangs is given up.
- **The header button** is not painted green again from the state before the silence, also after a page change and in a second silence. When the server is back, the header asks for the new state. On main it could show an old green for up to 42 seconds. No old answer says any more that the database answers.
- One lost request does not empty the map. When the server answers again, the pages ask at once and are right again after a few seconds.

A database that does not answer is not part of this. The branch `fix/outage-told-in-time` is about that. Both change neighbouring lines in `maintenance.js` and its test, so the second one to be merged has two small conflicts. Both sides stay.

## How it was checked

- Unit tests in `tests/unit/maintenancePageRuns.test.js`, `tests/unit/maintenanceTwinPlan.test.js` and the new `tests/unit/dashboardSilentServer.test.js`. The tests for the new rules fail on main. Each rule was taken out once, and a test failed each time.
- The whole unit suite passes: 5899 pass, 0 fail.
- On a running copy with the network of the browser switched off, with the admin server frozen and with the admin server stopped: every box is grey after 8 to 16 seconds, and none is red. When the network or a frozen server came back, all was right again within 1 second.
- On a running copy with the real server behind a proxy that refuses, holds or cuts the answers: three silences in a row, a page change in the silence, Refresh in the silence and a slow list of faults. All of them are right now.
- A helper who had built nothing tried to break it, with crafted answers and 180 random silences. What it found in this change is repaired. In the random silences main showed a green box under "the server did not answer" for a long time, the new page only for a moment.
- Two other helpers compared the pictures without knowing which side is new: 19 pairs of Maintenance as it is now, and 8 pairs of the Dashboard. They preferred the new side in every pair that differs, because the old side says "Running" and "3 online" under a line that says the server did not answer. On a phone the Dashboard pairs are the same.
- Pictures before and after: branch `design/before-after`, folder 8.
- The full CI run with the scope everything passed. Code scanning has the same open alerts as main, none is new.

## Not covered

- When the answers are errors, the Dashboard keeps the last state and says from when it is, as before.
- When only the status is missing and everything else answers, an empty list of faults can still say "Nothing yet".
- In rare mixes of lost and late answers the header or the map can stay grey longer than before, up to 53 seconds in one case made by hand. It is never green by mistake there.
- With an open incident, the box says "Not known" while the panel behind it still says "Fault found".
- On a phone with a panel open, an empty strip can stand under the map until the panel is closed, because the page holds the height of the map while a panel is open. The words are shorter now, so the map needs one row less.
- The band does not say that the network of the reader can be the cause. Its words are in `maintenanceVerdict.js`, which this change does not touch.
- While somebody edits the Dashboard, its cards are not read again, as before.
- The page looks duller while the server is silent, because the green that was not true is gone.
- A real Windows PC, Firefox and Safari were not checked.
