# When will the disk be full?

Owner: Role 3, Jun Kai. The method is in `backend/features/hardware/diskTrend.js`, the one answer that every page shows in `backend/features/maintenance/predict.js`. The comparison is `scripts/disk-forecast-replay.js`.

## The question
The server PC saves how full its disk is. Staff want to know on which day it is full, early enough to free space. The Maintenance page, the Hardware page, the dashboard, the maintenance window and the "Disk filling up" detector all use this one forecast. The alarm at 90 % full does not depend on it.

## The old way and where it failed
Until 26 Dec 2026 the page drew one straight line through all readings of the last 30 days. Take a disk that grew 1 GB a day for 26 days and then 30 GB a day for 4 days, with 255 GB free. It is really full in 8.5 days. The line said 105 days, because 26 slow days outvoted 4 fast ones. One big install tilted the line as well, so a disk that hardly grows seemed to fill up. After a big clean up it pointed down for weeks: on the kiosk PC's own readings it said "not growing" from 12 Nov to 10 Dec, while the used space grew by 24 GB.

## The new way in five sentences
1. Each day gets one number: the middle reading of its 24 hours.
2. Take the step from each day to the next, in GB.
3. Leave out steps that are far out of line, because they are events and not growth: one jump (an install), up to three clean ups, and a big file that came and was gone again within 10 days (what the disk usually grows is taken off both steps first, or a 6 GB file on a disk that grows 1.6 GB a day looks like +7.6 and -4.4).
4. Work out the average step twice, over all days and over the last 7 days, and use the faster of the two.
5. Days until full is the free space divided by that step, and the range comes from how much the steps differ from each other.

The same disk by hand: over all 30 days the average step is (26 x 1 + 4 x 30) / 30 = 4.9 GB. Over the last 7 days it is (3 x 1 + 4 x 30) / 7 = 17.6 GB, which is faster, so it counts. 255 / 17.6 = 14.5 days. The page says 16 days (11 to 25), because the middle reading of the newest day is already half a day old. One day later it says 11 days, and two days later 8.

The choices follow one idea: when in doubt, the sooner date. A second jump counts as growth, and the page names both, because staff know whether they were installs that are done. From the fourth clean up in 30 days on, clean ups are a habit of this disk (old logs that are deleted every week), so they stay in. More than 4 days without readings are left out when the disk grew less than usual in them, because the PC was off.

Days are too slow for a log that runs away. When the newest 3 hours alone would fill the disk within 3 days, the Maintenance page says "The disk is filling up right now". Every other page says the same time (see the list below). The sentence itself opens no incident. The "Slow creep" alarm does when the disk is over 70 % full and the rise is clear of the usual swing, because a log that runs away cannot wait for the forecast. A big copy looks the same until it stops, so its incident closes by itself about two days later. The alarm goes by the speed of the newest 24 hours as well, so it can be on while the forecast still gives a late date. While its incident is open every page goes by that speed when it is sooner and goes on, and the card names the days of the forecast beside it. It goes on when the newest 3 hours still bring at least half of it, or when the 24 hours before brought half as much too (a job that only writes at night or by day). A copy that is over does neither. One day later it lies on the border and counts in both days, so the two days together also have to bring 1.5 times the fullest 24 hours among them. Then the usual growth counts again, and the copy is named beside it ("30 GB came in the last 24 hours", or "in the newest 24 hours of readings" on a PC with office hours). The Hardware and Maintenance pages and the incident name the copy. The small Dashboard card has no room for it and shows the days, their range and the free space.

The newest hour still runs, so its average belongs to the middle of the part that has passed. A steady log would otherwise look slower at the start of every hour.

**After a night or a weekend with the PC off** the newest hours are counted on both sides of the break, and what came while nobody measured is left out (breaks of up to 3 days). What went away during the break is taken off, so files that are cleared at every shutdown count for nothing. So the time is there at the first reading in the morning, and it is gone again in the second hour when nothing more came since the start. Until the first hour after the start shows that the log goes on, the pages say "The disk was filling up before the break in the readings". That time is not counted down, because nobody knows whether the log still runs, and no alarm opens on it alone. When only the kiosk app was closed, for at most 5 hours, the PC and its logs ran on, so a big rise in those hours counts. A copy that ended on Friday is no rise of Monday: once three hours were measured on Monday, their own averages have to go up too. A log that had already stopped before an older break is not told either. On a PC with office hours, 24 hours with the PC on are two or three working days. What came in them is compared with the usual growth of the same days on the calendar, and their speed is one per day on the calendar too.

## One answer, and every place that shows it
Since 28 Dec 2026 the server works out the time until the disk is full once (`predict.current()`) and writes the words too (`left`: `text` such as "about 18 hours", `range` such as "5 to 7 days", `basis` such as "at the speed of the newest 3 hours of readings", `brief`, the same for a small card such as "at this speed", and `at`, the date itself). The pages show these words and work nothing out. Before, the Hardware page and the dashboard counted by whole days only, so they could say 328 days while the Maintenance page said 34 hours.

| Place | What it shows |
| --- | --- |
| Maintenance, Forecasts: the disk card | the time, its range or its speed, the details |
| Maintenance: the sentence at the top | the time, when it is within 14 days |
| Maintenance: the archive row | the time now and after an archive (`predict.leftWith`) |
| Maintenance: the maintenance window | the first day of the answer as its limit (`left.firstAt`) |
| Hardware: the line of the disk tile | the time |
| Hardware, Forecast: the numbers under the graph and the facts of the disk | the time, its range or its speed, the growth |
| Hardware, Forecast: the dashed line and the text under it | goes on at the speed of the answer |
| Dashboard: the Disk forecast card | the time as a big number, its range or its speed, and for an old estimate the day the disk was last read |
| Incident "Disk filling up" | the title, the text and "Full in", from the newest check, and beside "Used" how full it was at most ("at its fullest 220 GB") |
| Incident "Slow creep" of the disk | the text, from the newest check, and the title too when the averages show no clear rise any more ("Disk may be full in about 9 days"). When only a copy that is over keeps it open, the title says that: "Disk use went up by 20 GB in 24 hours" |
| The sample incident for a test | a fixed text, "about 6 days" |

The Incident advisor gets the numbers of the incident and none of its own. Under 36 hours the time is in hours, from then on in days, and over 10 years it says "more than 10 years". An old estimate says from which day it is. `tests/unit/diskOneAnswer.test.js` asks every place in made up situations and fails when one says something else, or when another file starts to read the full date.

The two incidents get their words anew at every check (every minute by default), so an open one says what the pages say, also after the space was freed again. The pages keep their answer for up to 10 minutes, so for that long the two can differ. While the averages show the rise, the title of "Slow creep" is about the rise itself and gives its times. In the first hours after a long break they are too few, so the incident then says "Disk use went up before a break in the readings" and that it is not known yet whether the rise goes on. The incident keeps the fullest level (`most`) and its highest severity. The words of the first find stay in the timeline of the incident, where the incident file and the playback of a past moment read them. When the readings stop, an open incident keeps the words of its last check, while the pages count on from the last reading. In a made up case the incident said "about 4 days" for 47 hours beside "about 398 days" on the pages. Until 28 Dec 2026 an incident kept the words of its fullest moment, so after one big temporary file it could say "about 3 hours" for days.

## Why not another way
The script makes up disks whose future is known: 28 kinds, 38 of each, eight times (seeds 8001 to 8008, used for nothing before). The limits it had to meet were written down before the run. It makes the forecast on every day from only what was known by then. The table is the average over the kinds, on days when the 90 % alarm is still silent.

| Way | No warning in the last 14 days | A false warning at least once on a disk | Off by, middle value | Full inside the range |
| --- | --- | --- | --- | --- |
| One line, 30 days (old) | 49 % of days | 13 % of disks | 13.7 days | 33 % |
| One line, last 7 days | 34 % | 28 % | 10.9 days | 48 % |
| The sooner of these two lines | 30 % | 28 % | 8.7 days | 44 % |
| Middle slope of all pairs (Theil Sen) | 39 % | 12 % | 11.3 days | 68 % |
| Two lines with one break | 36 % | 28 % | 11.0 days | 41 % |
| Average steps (chosen) | 28 % | 17 % | 8.4 days | 70 % |

A false warning is one given while the disk still had more than 28 days. The chosen way gives some more of them than the old line, because it reacts sooner. The sooner of two lines finds nearly as much, but one install gives a false warning on 69 % of the disks that have one (chosen way: 2 %). The middle slope is the calmest, but it notices faster growth as late as the old line. These numbers describe made up disks. They do not say how often the forecast is right on the kiosk PC, so no page shows them.

## What it assumes
- The coming days are like the past 30 days or like the past 7. A change that has not started yet cannot be seen.
- There are readings on at least 6 days that span 6 days. Before that the pages say how many days are still needed.
- The range is a rough spread and not a probability. It widens when the days differ a lot.

## Where it still fails
- Growth that gets a little faster every day, or one very busy week right before the disk is full: often no warning in time. The 90 % alarm is the net under both.
- Growth that has stopped still counts until those days are 30 days old, so a warning can stay too long.
- Logs that are deleted every week or two, two installs in one month, and the first two weeks of a new PC can look like fast growth and give a false warning. The page names the jumps it counts.
- A PC that is on only one day a week never gets a date.
- "Filling up right now" needs a clear rise: far more in the newest 24 hours than usual. On a disk whose days differ a lot that takes longer, up to a day.
- On a disk with a few very uneven days the days left move a lot. On the kiosk PC's own readings the answer went from 639 days on 15 Dec to 44 (26 to 122) on 18 Dec, after one day with 10 GB more, and to 98 on 24 Dec. All of them are far beyond the 14 days of a warning.
- When a start of the PC clears files while a log runs on, that space is taken off the speed of the log, so its warning comes later. In a made up case with 20 GB and a log of 5 GB an hour it came 182 minutes after the start. Before 28 Dec 2026 it was 122.
- On a PC that is on for 2 hours a day, a log that has just begun is told too early. In made up cases with 5 GB an hour the time was less than a third of the real one in 74 of 156 questions. Before 28 Dec 2026 it was 15.
- The first burst of a job that only writes at night or by day looks like a copy that is over once it ends. The day after, its speed counts.
- A copy that ran until the PC went off is told as "was filling up before the break" for up to an hour and a half the next morning.
- Something that would need about 3 days to fill the disk can go in and out of the answer, because 3 days is the limit of "right now".
- On a disk that is cleaned as a habit, faster growth is found some days later than on another disk: up to its usual clean up level the speed of one day does not count.
- On a PC with office hours a log that begins on a Monday is measured against the usual growth of three working days, so a slow one is found some hours later than on a PC that is always on.
- When the kiosk app was closed for more than 5 hours while a log ran, the time follows in the second hour after the start.

Run it yourself: `node scripts/disk-forecast-replay.js` (about a minute, made up numbers only, nothing is saved). The table is the average of eight runs with `--seed=8001 --disks=38` up to 8008. A small fixed run of it is a unit test, `tests/unit/diskForecastReplay.test.js`. The rules are tested in `tests/unit/diskTrend.test.js`, and the breaks in `tests/unit/diskBreaks.test.js`.
