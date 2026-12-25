# When will the disk be full?

Owner: Role 3, Jun Kai. The code is `backend/features/hardware/diskTrend.js`. The comparison is `scripts/disk-forecast-replay.js`.

## The question
The server PC saves how full its disk is. Staff want to know on which day it is full, early enough to free space. The Maintenance page, the Hardware page, the dashboard, the maintenance window and the "Disk filling up" detector all use this one forecast. The alarm at 90 % full does not depend on it.

## The old way and where it failed
Until 26 Dec 2026 the page drew one straight line through all readings of the last 30 days. Take a disk that grew 1 GB a day for 26 days and then 30 GB a day for 4 days, with 255 GB free. It is really full in 8.5 days. The line said 105 days, because 26 slow days outvoted 4 fast ones. It failed the other way too: one big install tilted the line, so a disk that hardly grows seemed to fill up. And after a big clean up the line pointed down for weeks. On the kiosk PC's own readings, where about 230 GB were deleted on 11 Nov 2026, it said "not growing" from 12 Nov to 10 Dec, while the used space went from 210 GB on 13 Nov to 234 GB on 10 Dec.

## The new way in five sentences
1. Each day gets one number: the middle reading of its 24 hours.
2. Take the step from each day to the next, in GB.
3. Leave out steps that are far out of line, because they are events and not growth: one jump (an install), up to three clean ups, and a big file that came and was gone again within 10 days.
4. Work out the average step twice, over all days and over the last 7 days, and use the faster of the two.
5. Days until full is the free space divided by that step, and the range comes from how much the steps differ from each other.

The same disk by hand: over all 30 days the average step is (26 x 1 + 4 x 30) / 30 = 4.9 GB. Over the last 7 days it is (3 x 1 + 4 x 30) / 7 = 17.6 GB, which is faster, so it counts. 255 / 17.6 = 14.5 days. The page says 16 days (11 to 25), because the middle reading of the newest day is already half a day old. One day later it says 11 days, and two days later 8.

"When in doubt, the sooner date" is the idea behind the choices. A second jump counts as growth, and the page names both, because staff know whether they were installs that are done. From the fourth clean up in 30 days on, the clean ups are a habit of this disk (old logs that are deleted every week), so they stay in and the last 7 days are not looked at alone. More than 4 days without readings are left out when the disk grew less than usual in them: the PC was off, so they do not show that the disk fills slower.

Days are too slow for a log that runs away. When the newest 3 hours alone would fill the disk within 3 days, the Maintenance page says "The disk is filling up right now" with the GB of these hours. It opens no incident, because a big copy looks the same and stops by itself.

## Why not another way
The script makes up disks whose future is known: 28 kinds, 38 of each, eight times (seeds 8001 to 8008, used for nothing before). The limits it had to meet were written down before the run. It makes the forecast on every day from only what was known by then. The table is the average over the kinds, on days when the 90 % alarm is still silent.

| Way | No warning in the last 14 days | A false warning at least once on a disk | Off by, middle value | Full inside the range |
| --- | --- | --- | --- | --- |
| One line, 30 days (old) | 49 % of days | 13 % of disks | 13.9 days | 33 % |
| One line, last 7 days | 34 % | 28 % | 11.3 days | 48 % |
| The sooner of these two lines | 30 % | 28 % | 9.0 days | 44 % |
| Middle slope of all pairs (Theil Sen) | 40 % | 12 % | 11.5 days | 68 % |
| Two lines with one break | 36 % | 28 % | 11.4 days | 40 % |
| Average steps (chosen) | 29 % | 17 % | 8.7 days | 71 % |

A false warning is one given while the disk still had more than 28 days. The chosen way gives some more of them than the old line, because it reacts sooner. The sooner of two lines finds nearly as much, but one install gives a false warning on 69 % of the disks that have one (chosen way: 2 %). The middle slope is the calmest, but it notices faster growth as late as the old line. A model that learns was not tried: the forecast has at most 30 days of readings, and nobody could check its answer on a whiteboard.

These numbers describe made up disks. They do not say how often the forecast is right on the kiosk PC, so no page shows them.

## What it assumes
- The coming days are like the past 30 days or like the past 7. A change that has not started yet cannot be seen.
- There are readings on at least 6 days that span 6 days. Before that the pages say how many days are still needed.
- The range is a rough spread and not a probability. It widens when the days differ a lot.

## Where it still fails
- Growth that gets a little faster every day: no warning on 49 % of the last 14 days (old way 76 %).
- One very busy week right before the disk is full: 91 % (old way 98 %). Nobody could know it a week earlier.
- Growth that has stopped still counts until those days are 30 days old, so a warning can stay too long. The old way did the same.
- Logs that are deleted every 11 to 15 days always look like growth, because 30 days never hold four clean ups. 47 % of such disks got a false warning at least once (old way 21 %), and 32 % of all disks with logs that rotate (old way 6 %).
- Two installs in one month count as growth until the first one is 30 days old: a false warning at least once on 33 % of such disks (old way 12 %). The page names the two jumps.
- The first two weeks of a new PC, with an install on each of the first days, look like fast growth in every way that was tried (a false warning at least once on 93 % of such disks, old way 98 %).
- A PC that is on only one day a week has at most five days of readings in 30 days, so it never gets a date.
- On a disk with a few very uneven days the days left move a lot. On the kiosk PC's own readings the answer went from 639 days on 15 Dec to 44 (26 to 122) on 18 Dec, after one day with 10 GB more, and to 98 on 24 Dec. All of them are far beyond the 14 days of a warning, and the range shows how unsure they are.
- When the speed has just changed, the disk is full before the first day of the range more often than on a steady disk.

Run it yourself: `node scripts/disk-forecast-replay.js` (about a minute with 30 disks of each kind, made up numbers only, nothing is saved). The table above is the average of eight longer runs, `node scripts/disk-forecast-replay.js --seed=8001 --disks=38` and the same up to 8008, about a minute each. A small fixed run of it is a unit test, `tests/unit/diskForecastReplay.test.js`. The rules are tested in `tests/unit/diskTrend.test.js`.
