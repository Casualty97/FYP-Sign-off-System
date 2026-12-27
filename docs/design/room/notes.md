# The room: notes

**Stopped on 28 December 2026. This direction was looked at and rejected, so it is not built. The look the admin side has
today stays the base. This folder is only a record.**

A prototype for a new look of the admin side, shown in pictures of a running copy. It is never merged. No file of the
product changes: the browser adds `look.css` and `look.js` to the page and gets `maintenanceTwin.js` in place of the
original one.

The page opens onto the centre itself: one large, quiet, dark green room with the tablets, the server PC and the two
walls, seen from the staff's side. The answer is written on it like a title on a wall. With a fault the camera goes to the
broken part, everything that works steps back, and dashed lines show who gets nothing because of it. The next step stands
in a dock at the right, the last 24 hours at the foot.

| File | What it is |
|---|---|
| look.css, look.js | the look: one stylesheet and one script. The script has three parts: the drawing, the Maintenance page, every other page |
| maintenanceTwin.js | the changed copy of frontend/admin/js/twin/maintenanceTwin.js, the live twin in the same room |
| shoot.js | takes the pictures, the head of the file says how |
| measure.js | counts words and measures sizes, contrast, overlaps, movement and cost, the head of the file says how |
| example.js | the example counts, used only in pictures that end in `-example` |
| names.js | compares each name in the picture with each part, line, name and window edge. Written, but its proof with planted faults did not finish |
| out/ | the 27 pictures, from different days of the work. Most show a version before the last commits |
| unfinished/ | the half built last round, see below |

The first sign in is read from docs/START_HERE.md when the script runs and is written nowhere.

## How the states in the pictures came about

Every state is real: four copies of the kiosk ran beside each other, each with its own empty database, two windows with
the visitors' page as tablets and all AI features off.

| State | What was done |
|---|---|
| normal | nothing, everything runs |
| slow | a relay before the database holds every answer back by 600 ms, the product opened "Database slow" by itself |
| kioskdown | the kiosk server was stopped, the product opened "Kiosk server down" by itself |
| kioskgone | the same, then the kiosk server was started again and the next health check had passed |
| aioff | the same copy as normal. A fresh copy starts with AI off, so this picture looks like normal |

The pictures ending in `-example` show the example counts of the task (41, 718, 201, 188). These numbers are not measured.
The days given for them add to 760 and not to 718, and the two empty days fall on Monday and Tuesday because the machine's
clock said Sunday, 27 December. The numbers stand as they were given.

## Numbers

Measured with measure.js at 1440x900, light, in one browser on Linux without a graphics card. Nothing ran in CI.

| | This look (commit a53490c) | The admin page of today |
|---|---|---|
| words on the first screen, normal | 121 to 125, goal 120, not reached | 228 |
| words on the first screen, fault | 176, goal 160, not reached | 249 |
| contrast, sizes of letters, nothing covered, no movement at rest | reached | not reached, see "Faults of the pages of today" |

The shared part of look.css alone (181 lines) changes 27 of 27 pages of the menu. No file of the product was changed.

## What differs from the sketch, and why

- **The map is a drawing.** The sketch put the boxes of the map into the room. Boxes in a dark field looked like a diagram,
  so the parts are drawn as things: tablets on stands, a server PC with four bodies, two walls. The boxes of the product are
  still there, they are the names on the drawing and stay buttons.
- **The camera.** The sketch looked from the left. The drawing is turned 10 degrees the other way and looks down 29
  degrees, so the large tree wall stands at the right and leaves the place at the left to the answer.
- **The Dashboard's still picture** is the same drawing and not a rendered picture of the live twin: it stays sharp at every size, needs
  no second file and shows a fault at once.
- **The dock is dark green, not white.** White beside the dark room pulled the eye away from the answer. Only the plate under a
  fault sign is white.
- **Bars of CPU, Memory, GPU and Disk have one quiet colour on Maintenance.** A fresh viewer took four colours for four
  states. The four colours stay on Hardware, where they are the key to the lines.
- **"Forecasts" is still called "Forecasts".** The sketch says "Next". The words of the product stay.
- **The server PC stands in a row above Recent activity and Forecasts,** not between them, so its numbers can be larger.
- **The counts beside closed menu groups and the hint "Ctrl K" are hidden.** They cost words on the first screen. The shortcut
  works, the hint is the title of the search field.
- **"Not monitored" on a normal day is only the sign** (an empty dotted ring) at Tree wall, Pledgeboard and Archive. The word comes with
  the mouse, with the keyboard and in the list on the phone.
- **The line under the answer** is hidden while the dock says the same.
- **The Hardware page has a dark band** as its head, which the sketch does not have. Without it a fresh viewer said it felt
  like another tool. The pictures in out/ still show the version before, with a piece of the drawing.
- **Two tablet windows** stand for the tablets, there was no real tablet.

## Longest texts tried

The answer with 103 characters takes three lines at 1440x900. A line under it with 159 characters and an incident title with 74 characters fit.

## What does not work yet

- In laptop windows (1366x768, 1280x720, 1024x700, 125 %) the picture is cut and names lie in a pile. The round that should
  repair it was stopped.
- A tester who did not build it found, on a version before the last repairs: the fault sign at the wrong part when the
  database and the kiosk server are both down, a test incident that hardly says that it is a test, "since 2:34 am" in red
  after the incident had ended, signs that vanish in the contrast themes of Windows, the keyboard focus lost after "Look at
  the fix" and "Back to now", names on the title at 1280x720. None of these is repaired.
- look.js has the last version of Hardware and Dashboard, which was joined just before the stop. Nobody checked it.

unfinished/maintenance.js and .css: the Maintenance page with the line of the visit above the picture and the larger answer.
They would take the place of the second part of look.js and look.css. unfinished/drawing.js and drawing-solver.js: the start of
a hall with one frame for each window. unfinished/flat.js: presses every part of the map without 3D. On the version before the
last round 31 checks were right and one was wrong, a mouse click on "Server PC". None of these files was tried as a whole.

## Letters

The pictures show Inter. The stylesheet asks for Segoe UI first, which this machine does not have. On a Windows PC the
letters are Segoe UI, a little narrower, so nothing should get longer. That was not seen.

## What people who saw only pictures said

- The first: "dark green control page, one server crashed but visitors fine, one big green button".
- The second: "One server was dead; one button starts it."
- A third look at the end did not take place.

## Faults of the pages of today

Seen on the version d206c7d without the look, light, in the letters of this machine (Inter, not Segoe UI). main has moved on
since, but the css lines behind the first and the third fault are the same there.

- Maintenance, 1440x900: "Not monitored" (Archive), and with a stopped kiosk server "Leaves cannot load" and "Pledges cannot
  load", end in "..." on the map. They miss 1, 3 and 8 px.
- Dashboard, 1440x900: "No reading" (GPU) misses 5 px and "Memory" 1 px in the tile of the server PC.
- Maintenance, 1440x900, with a fault: the word "Possible" has a contrast of 2.45 to 1 at 12 px, 4.5 is needed.
- Live twin, 1440x900: the grey words under the names have a contrast of 3.95 to 4.01 to 1 at 12 px.
- Maintenance, 390x844: the map is cut at the right edge. "Kiosk server", "Admin server" and "Memory" stand there in half,
  the rest comes only by moving the map sideways.
- Maintenance, 1440x900, answers of the server blocked in the browser: the page says "the server did not answer", while the
  map still shows Admin server and Kiosk server as "Running" and "2 online" in green, for 38 seconds or longer.
- No text under 12 px and no text covered by another was found on Maintenance, Dashboard and Hardware at 1440x900.
