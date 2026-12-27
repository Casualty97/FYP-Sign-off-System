# The long run

A kiosk stays on for days. A server or a page that keeps a little more memory for every visitor looks fine in a test of minutes
and gets slow or falls over after a week. The long run lab keeps both servers, the database and the screens open for hours,
writes down their memory, timers, connections and page contents once a minute, and says for each of them whether it grows.

All numbers on this page come from Windows computers of GitHub without a graphics card, on 26 December 2026. They are not a
promise for the PC at the centre. Nothing was watched for longer than 5 hours and 25 minutes.

## What came out

| What | Answer | Watched | Cause |
| --- | --- | --- | --- |
| Sessions of the main server | grew without an end, repaired | 4.7 h, one run before and two after | express-session drops an old session only when the same browser comes back, and the phone of a visitor never does |
| Memory of the main server | grows and levels off | 4.7 h, three runs | the list of the last warnings and errors, which ends at 50,000 lines or 7 days |
| 3D buffers of the 3D wall | grows and levels off | 2.6 to 4.7 h, five legs, and 2 h with a fast turn | the view goes round the tree once a day, and each thing gets its buffers when it is seen for the first time |
| Elements and memory of the 2D wall | grows until the first fades are over, by default for 24 hours | 4.7 h, two runs, and 2 h with a short fade | the colour fade of a leaf waits 24 hours and holds the leaf, also after the leaf was taken off the page |
| Memory of an admin tab that walks through the pages | grew with each list it loaded, repaired | 4.6 h, two runs | the page logged whole lists, and the browser keeps the last 1,000 things a page logged |
| Memory of the 3D wall's page beside other pages | not known | 4.7 h, four legs | it crept up by 4 to 8 MB an hour, and stayed level when the wall was alone on its computer |
| Time of one visit, from the questions to the saved sign off | grows with the number of saved sign offs, no end seen | 4.7 h, three runs | the search for earlier sign offs with the same email read every visitor, twice in each sign off. Found and repaired on 27 December 2026 |

Everything else that was measured either stayed level or has a limit that is written in the code. The tables are further down.

## How it works

`scripts/long-run.js` runs only on a computer of GitHub and refuses to start anywhere else. On GitHub, open Actions, Capacity,
"Run workflow", choose the branch and fill in "long_legs". Each leg is a computer of its own for up to 5 hours and 25 minutes:

| Leg | What stays open | Visitors |
| --- | --- | --- |
| `servers` | the main server, the kiosk server and MySQL, no pages | one sign off every 2 seconds, and an admin who asks for the data of every admin page again and again |
| `day` | the 3D wall and the start page of a tablet | about one sign off a minute, 12 more every half hour, a quiet stretch in the middle |
| `wall2d` | the 2D wall and the pulse page | the same |
| `admin` | the Dashboard, Maintenance, the Live Twin, and an admin who walks through the pages | the same |
| `idle` | the 3D wall, a tablet, the Dashboard and Maintenance | nobody |
| `wall3d` | the 3D wall alone | nobody |
| `turn` | the 3D wall alone, and its view goes round the tree in 10 minutes and not in a day | nobody |
| `tint` | as `wall2d`, and a leaf stays light for half an hour and not for a day | as `wall2d` |
| `newyear` | the 3D wall, a tablet, the pulse page and the Dashboard, 66 minutes | one every 5 seconds |
| `proof`, `proof-leak` | the pulse page and the Dashboard, 14 minutes | one every 5 seconds |

One sign off in three comes from a phone, a browser that never comes back. The photos, the forms and the emails are made as for a
real visitor. The guard of the load lab writes each email down and never sends it. The kiosk's own limit of 450 visitor emails
in 24 hours is reached after about 16 minutes in the leg `servers`.

Before each reading the lab asks Node.js and Chrome to collect their garbage. Memory that only waits to be collected swings up and
down and looks like growth in a short window. After a forced collection only what is really still held is counted. The memory
that Windows shows for a program is noted too, but it follows the collector and not only the program, so it alone proves nothing.

Near the end of the warm up and at the end of the run the lab takes a snapshot of the memory of each server and page. It lists what
was made in between and is still there, and what holds it. That names the suspect.

`scripts/load-lab/growth.js` judges the rows. The first 45 minutes are left out (3 minutes in the short runs), because lists that
keep something for 15 or 30 minutes are full by then. Its answers:

- "Grows" needs three things: a line through the middle values of 12 blocks of time that rises for sure (95% range), a last third
  above the middle third by more than the blocks swing, and a rise that is bigger than rounding.
- "Look again" is a rise that is no steady growth, for example one step, or a rise that is over.
- "None seen" always comes with the smallest growth that would have shown. It is found by laying a growth on top of the real readings
  until the answer is "grows".
- "Not measurable" is used when readings are missing, or when a growth that matters within 14 days could still hide in them.

Its mistakes were counted with 1,000 made up level series of 280 readings each. It wrongly said "grows" in 0.4% of them when the
readings do not depend on each other, in 1.7% when neighbours hang together for 10 minutes, and in 7.2% when they hang together for
an hour. A run measures 50 to 110 things, so a few wrong answers in a run are normal. A growth therefore only counts here when the
snapshots or a second run show it too.

## The proof that it sees growth

Two runs of 14 minutes that are the same except for a leak put in on purpose (run 51965062457). In the servers: a list that keeps
something for each request, a database connection that is not given back, and a timer that is never stopped. On the pulse page:
a listener, an element, an observer and a timer every second.

| Measured, change an hour | With the leak | Without |
| --- | --- | --- |
| Memory of the main server | +263 ± 8.69 MB | none seen |
| Memory of the kiosk server | +43.3 ± 1.15 MB | none seen |
| Database connections in use, each server | +30.1 ± 3.71 | 0 all the time |
| Timers of the kiosk server | +248 ± 7.04 | none seen |
| Memory of the pulse page | +55.2 ± 1.42 MB | none seen |
| Listeners, observers and timers of the pulse page, each | +3,638 ± 33.1 | none seen |

An earlier pair gave the same answers with one difference (run 51923998192): without the leak the memory of the main server grew by
5.82 ± 1.8 MB an hour in its first minutes. The snapshots named the list with its place in the program. The leak did not cover sessions, files, 3D textures, network handles or
the database, so for those the lab was not proven with a leak of its own.

## The growths one by one

**Sessions.** Before the repair the main server kept every session: 535 at the start and 2,626 at the end of 4.7 hours (+522 ± 44.5 an
hour, run 51899703938). They are small, 2,300 of them took about 1 MB. `backend/core/sessionStore.js` now looks at all sessions
every ten minutes and drops the ones that ran out. After the repair the number went up and down between 1 and 378 with the same
visitors (run 51920894643).

**Memory of the main server.** In the leg `servers` it grew by 1.13 to 1.27 MB an hour while visitors came, in all three runs, and not
at all in the 40 minutes without visitors. The snapshots show what holds it. 5.06 MB were made in between and were still there: 2.99 MB of
them hang on the list of warnings and errors that the search for faults reads (`backend/features/aiops/logReader.js`), and 0.93 MB on
the times of the sign offs of the last 9 days (`backend/features/maintenance/windows.js`). The list of warnings gets a line for each email the kiosk refuses after
its 450th in 24 hours, which this leg reaches quickly. Two things show that this is the cause. In the leg `day`, with visitors but no
refused email, the memory grew by 0.17 ± 0.01 MB an hour. And the list alone, fed with 77,404 of these lines, stopped at 50,000 lines and
30.4 MB, and was empty eight days later. With nobody there the server grew by 0.14 MB an hour in the first half and 0.09 in the
second: the results of the health checks, kept for 24 hours, and program code that Node.js prepares when it is first used.

**3D buffers.** The 3D wall made about 11 more buffers an hour (10.9 ± 1.3 without visitors, 11 ± 1.22 with them). The new ones came in the
same steps at the same minutes after the page was opened in every run, at 2.8 pictures a second and at 4.7. The snapshots show no new thing in the
scene, only first uploads. The view goes round the tree once in 24 hours, so in the 5.4 hours of a run it turned by about 80 degrees. The leg `turn` lets it go round
in 10 minutes, and nothing else is changed (run 51958892678). The buffers climbed from 885 to 1,157 in the first 9 minutes and stayed at exactly 1,157 for the
other 111. So the 3D wall stops at about 1,160 buffers after its first day. More leaves on the tree than here give another number.

**2D wall.** With about one sign off a minute the page went from 7,646 to 45,578 elements in 4.7 hours (+8,429 ± 1,340 an hour) and its
process from 155 to 367 MB. A new sign off makes the page draw all leaves again, and now and then it does so by itself. A light leaf gets a colour fade that starts 24 hours after the sign
off, and a fade that waits holds its leaf, also after the leaf was taken off the page. In the snapshots nearly all of the 126 MB more
hang on these fades. The leg `tint` shortens the 24 hours to half an hour, and nothing else is changed (run 51958892678). After 40 minutes its
elements only went up and down between 2,857 and 4,554, and its process between 132 and 155 MB. With the 24 hours it had 17,666 elements
and 215 MB at the same minute. So a fade that is over lets its leaf go, and the growth ends when the first fades end. A whole day
was not watched, so how much a full day of visitors adds up to is not known. The lines belong to the owner of the 2D tree (`frontend/tree/tree.js`,
`playLeafTintFade`) and were not changed. Three lines there that cancel the old fades before the leaves are drawn again would repair it.

**Admin tab.** The tab that walks through the pages grew by 0.71 ± 0.09 MB an hour. The page logged the whole list of leaves at every load (`frontend/admin/js/tree.js`). Chrome keeps the last 1,000 things a page logged, also when its
developer tools were never opened: of 1,500 logged lists 1,000 were still in memory, and none when only the number was logged. The page
logs the number now. The hours were not repeated after this repair.

**A hidden tree in every admin tab.** This is no growth, but it was found here. Every open admin tab loads the tree screen into a part
of Tree Settings that is not shown, and with the 3D tree it is drawn all the time: 43 million draw calls in 5.4 hours on a Dashboard
nobody touched, about 9 pictures a second where the lab allows 10. The page and the drawing of a Dashboard took 424 and 706 MB with the
3D tree and 131 and 157 MB with the 2D tree. The lines belong to the owner of the wall editor (`frontend/admin/js/wall-editor.js`) and were
not changed. The tree would have to be loaded only while Tree Settings is open.

**With a limit in the code.** The log of events is two files of 5 MB for each server. The readings of the servers in `backend/data`
(about 0.1 MB an hour) are kept for 3 days. The photos took 5 MB for each sign off with a photo of full size, until the archive or the retention takes
them. The tables grew by 2 KB a sign off. The main server has one timer for each sign off of the last 15 minutes.

**Not known.** Beside other pages the process of the 3D wall crept up by 4.64 ± 0.42 MB an hour without visitors and 6.96 ± 2.48 with them.
Its own objects stayed level (13.2 MB), and alone on its computer the process stayed at 384 MB for 2.5 hours. Whether it ends was not
seen. The same holds for the admin tabs (3.5 to 6.1 MB an hour with visitors, nothing without).

**Time of one sign off.** The lab times a whole visit: the questions, the two photos and the sign off itself. In all three runs of `servers` the
typical time rose in a straight line with the number of saved sign offs, by 1.07 ± 0.05, 1.93 ± 0.08 and 1.95 ± 0.07 ms for each 1,000 more.
It began at 18 to 30 ms and stood at 27 to 44 ms after 7,700. A pause of 40 minutes did not bring it down. Which of the four steps gets
slower was not measured in these runs. It was measured afterwards: it is the search for a returning visitor
(`backend/features/feedback/emailLookup.js`), which read every visitor and which a sign off makes twice. The saving of the photos did not
get slower with 100,000 photos in the folder, on Linux. [Many sign offs](many-sign-offs.md) has the numbers, the repair and what was
left alone. The hours were not repeated after this repair.

## What stayed level

The last column is the smallest growth an hour that would have shown (run 51920894643, 4.7 hours after the warm up).

| Measured | Start | End | Would have shown |
| --- | --- | --- | --- |
| Kiosk server, memory | 17.9 MB | 18 MB | 0.11 MB |
| Main server and kiosk server, handles in Windows | 306 and 302 | 303 and 302 | 2.09 and 1.07 |
| Main server and kiosk server, network handles | 22 and 13 | 24 and 13 | 0.54 and 0.54 |
| Main server and kiosk server, threads | 14 and 12 | 13 and 12 | 0.63 and 0.32 |
| 3D wall, memory, elements, listeners | 14.1 MB, 538, 51 | 14.1 MB, 564, 51 | 0.11 MB, 8.63, 1.07 |
| Tablet, memory, elements, listeners | 4.42 MB, 2,635, 132 | 4.46 MB, 2,635, 132 | 0.11 MB, 4.29, 1.07 |
| Pulse page, memory, elements, listeners | 0.81 MB, 695, 1 | 0.81 MB, 695, 1 | 0.11 MB, 4.29, 1.07 |
| Dashboard, memory, elements, listeners | 18.2 MB, 17,030, 661 | 18.9 MB, 17,051, 661 | 0.11 MB, 8.63, 1.08 |

The typical number of database connections in use was 0 at the start and at the end of every run. The runs are too short to rule out a
connection that gets lost every six hours.

## What a new day changes

The leg `newyear` moves the clock of the GitHub computer: it starts on 31 December at 7:40 in the morning and jumps to 23:45 after half
an hour (run 51965058430). The kiosk opened at 7:50 and closed at 23:50 by its policy, and wrote down that the clock of the PC was set ahead by
15 hours and 34 minutes. At midnight the 3D wall took the leaves of the old day down (904 elements just before midnight, 480 a minute
later). All 751 sign offs were saved, and no page or server broke. The sessions fell from 149 to 42 at the first look after the jump. The visitor emails stopped at the 450th.

Fourteen days of the daily jobs run with a made up clock in `tests/unit/fourteenDays.test.js`: each job runs once a day, and no timer, no
event and no file is left over.

## What this cannot tell

- How smooth a wall looks. The pages get at most 10 pictures a second and are painted with fewer pixels, the blur behind panels is
  off, and the 3D pages do all their work for a picture but leave out the drawing itself. Memory of a graphics card is not covered.
- Anything slower than the last column of the table. A growth that takes weeks to show needs weeks.
- The rating of comments. The AI models are off in the lab, so the list of comments that were already rated does not fill up.
- The programs around the kiosk: Windows itself, a browser that updates itself, the Bluetooth scanner and the installed MySQL service.
- A display that is switched off and on, a network that breaks for a moment, or a person who types and drags on the pages.
