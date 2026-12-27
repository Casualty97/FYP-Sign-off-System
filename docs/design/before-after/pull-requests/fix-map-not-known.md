Title: fix(maintenance): say "Not known" on the map while the server gives no answer

## What changed

When the server stopped answering, the line at the top of the Maintenance page said so within seconds. But the boxes of the map and the parts of the live twin stayed green with the last answer of System Health, for up to 80 seconds.

- Every box that a check watches now says "Not known" from the same moment as the line at the top. The same is true when the last answer is older than 3 minutes, for example after the laptop slept.
- One lost request does not empty the map.
- When the server answers again, the page asks for the status and System Health at once, so the map is right after about 4 seconds.
- Archive and Pledgeboard still say "Not monitored", because no check watches them.

Measured with a real server that was stopped: the untrue green stood for 52.4 seconds before and for 2.8 seconds now, which is as long as the line at the top needs.

## How I tested it

- Unit tests in `tests/unit/maintenancePageRuns.test.js` and `tests/unit/maintenanceTwinPlan.test.js`. Each of the 31 rules of the change was taken out once, and a test failed each time.
- The whole unit suite: 4620 passed, 2 skipped, none failed.
- A helper who had built nothing compared the pictures without knowing which side is new, and called the new side clearly more honest in every window. (The frame of the Tree wall box was made plain after that.)

Known and not changed here, because other files hold it:

- "Recent activity" still says "Nothing yet." while nothing could be read (`maintenanceIncidents.js`, line 204).
- The panel of a box says "Nothing flagged. Not checked." in that time (`miPartView` in the same file).
- In the live twin the admin server is red with "Not answering", on the map it says "Not known". An older test holds the words of the twin.

## Test Specification

None, because no test case describes the page while the server is silent.

## Docs

Updated `docs/features/maintenance.md` (the boxes of the map).
