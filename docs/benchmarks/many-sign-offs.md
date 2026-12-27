# Many sign offs

The long run ([long-run.md](long-run.md)) showed that a visit gets a little slower with every saved sign off, and did not know why.
This page says why, what was repaired on 27 December 2026, what was left alone, and how many sign offs this kiosk can expect.

All numbers come from one Linux computer with 4 processors and MySQL 8.0, with made up sign offs over two years and
nothing else running. They are not a promise for the PC at the centre, which runs Windows. Each number is the
typical one (the median) of 30 tries or more, unless the text says another number. All AI features were off.

## How many sign offs are realistic

The opening hours of the centre are not in the program, so nobody can work out the number from the code. What is known:

- The kiosk sends at most 450 visitor emails in 24 hours, and an email address can sign off once a day.
- One tablet that is used without a break for 9 hours, 3 minutes for each visitor, gives about 180 sign offs a day.
- With 60 a day on 250 days (an assumption) a year has 15,000 sign offs, and two years have 30,000.
- With 450 a day on 250 days a year has 112,500. That is the ceiling, not a plan.

So the numbers at 10,000 and 50,000 matter, and those at 100,000 show only where it would end. The archive of old visitors keeps
the number down when staff use it.

## What made a visit slower

A sign off looks for earlier sign offs with the same email twice: once for the daily limit and once to know a returning visitor again.
Both times MySQL read every visitor. The two searches explain 241 of the 259 ms that a sign off got slower from 1,000 to 100,000.
The count for the visitor number explains 16 ms. The saving of the photos did not get slower: with 100,000 files in the folder it
took the same time, on Linux. On Windows this was not measured.

| Milliseconds, before and after | 1,000 | 10,000 | 50,000 | 100,000 |
| --- | --- | --- | --- | --- |
| Whole visit: questions, two photos, sign off | 56, now 41 | 80, now 40 | 175, now 50 | 317, now 65 |
| The sign off alone | 22, now 14 | 46, now 15 | 143, now 23 | 281, now 34 |
| Both searches for the email | 4.5, now 1.3 | 26, now 1.3 | 117, now 1.5 | 245, now 1.9 |
| The count for the visitor number, not changed | 1, now 0.7 | 2.6, now 2 | 8.9, now 8 | 17, now 17 |
| The passport of a visitor | 11, now 6.9 | 21, now 7.1 | 64, now 7.2 | 125, now 8.7 |
| 40 visitors press Submit at once: the last one waits (10 tries) | 609, now 604 | 1,463, now 700 | 5,071, now 946 | 9,719, now 1,423 |

At 1,000 sign offs the runs before and after also differ in steps that nobody changed (the photos took 9.9 and 7.9 ms), so a difference of
a fifth there says nothing.

**The repair.** The keyed hash of the email was already saved since migration 019. But the search asked for each visitor whether that hash still
belongs to the email in the row, and MySQL can use no index for such a question. Migration 027 adds a column that MySQL works out itself
(`email_lookup_valid`) and an index on it. The search now reads the visitors with this hash and the few whose hash is not made yet. The
decrypting and the comparing of the email stay as they were, so a wrong hash can cost time but cannot find a wrong visitor. Until the
migration has run, the old search is used.

**Personal data.** A hash of an email is personal data too, also with a key. So the way without a new one was taken:

- No new hash is made. The one of migration 019 stays as it is, with the same key and the same background fill.
- The new column holds no part of an email and nothing made from one. It holds the short fingerprint of the server's key, which is the same for
  everybody, or a fixed text for a visitor without an email, or nothing.
- The hash stands in one index, as before: the index of migration 019 is dropped, because no search could use it.
- The column is left out of a `SELECT *` and out of the visitor archive.
- When an email is cleared, its hash stays until the next fill, 30 seconds at most, as before.

**Migrate while the servers are stopped.** The migration took 0.8 seconds with 100,000 sign offs. Two visitors who signed off in that moment were
refused, nothing of them was saved, and they could press Submit again. This is so for every change of the table with the visitors: with
the program of before, 40 small changes of that table refused 15 of 216 sign offs. The installer stops the servers first.

**An older backup.** A backup from before the migration lacks the new column. When it is loaded while the servers run, sign offs fail until the server has
looked again, which it does once a minute (57 seconds in the try). The installer closes the kiosk before it loads a
backup. Who loads one by hand stops the servers first and runs `npm run db:migrate` after it.

**A visitor without an email.** When staff turn "email required" off, a sign off without an email still read and sent every visitor and then looked at
none of them. MySQL is now told to read nobody. Such a visit takes 45 ms at 10,000 sign offs and 51 ms at 100,000, before it was 55 and 182
(median of 40).

## What held up everybody else

The server does one thing at a time. While it goes through many rows, no other tablet, wall or page gets an answer.

| Milliseconds in which nobody else is answered | 1,000 | 10,000 | 50,000 | 100,000 |
| --- | --- | --- | --- | --- |
| The year book (`/api/tree/years`) | 114, now 11 | 624, now 67 | 2,745, now 311 | 5,495, now 612 |
| The pledge list (`/api/pledgeboard/pledges`) | 15, now 8.7 | 86, now 34 | 341, now 152 | 740, now 288 |
| The leaves of the year (`/api/tree`) | 15, now 13 | 65, now 48 | 221, now 204 | 466, now 373 |
| All that the thank you page asks for one visitor (10 tries, 6 at 100,000) | 160, now 127 | 696, now 538 | 2,999, now 2,068 | 6,606, now 3,942 |

| Milliseconds until the whole answer is there | 1,000 | 10,000 | 50,000 | 100,000 |
| --- | --- | --- | --- | --- |
| The year book | 152, now 30 | 771, now 148 | 3,317, now 927 | 6,886, now 2,055 |
| The pledge list | 41, now 40 | 253, now 208 | 1,156, now 1,118 | 3,021, now 2,458 |
| The leaves of the year | 54, now 51 | 219, now 193 | 826, now 919 | 2,366, now 2,238 |

At 1,000 and 10,000 both programs were measured one after the other on the same data, which held 2,015 and 11,171 sign offs by then because the
tests add some. At 50,000 the new program had about 1,000 leaves more to go through than the old one, and the leaves of the year took
a little longer.

**The year book.** The 3D wall asks for it every 30 seconds, also while the book is closed. For each leaf the server made a new tool that knows the time of Singapore,
about 0.06 ms each time. For 100,000 leaves that is about 6 seconds, and the whole answer held the server for 5.5 seconds, so nothing else mattered.
One tool does it for all leaves now. What is left is mostly the reading of the rows and the check for bad words.

**The thank you page.** This is the biggest cost of all, and it was not on the list of suspects. After each sign off the tablet asks three times for the
whole pledge list and all leaves of the year, only to count them. The server now judges each pledge sentence once and not once for
each visitor who chose it, and reads the saved details of a pledge only when they can matter. That takes a fifth to two fifths off. The real
repair is in the page and in the question for the leaves. They belong to the owners of the visitors' page and of the wall. If the page asked
for the lists once and not three times, the 538 ms at 10,000 would be 153, and the 2,068 at 50,000 would be 736 (measured with the same
requests, the page was not changed).

## What was left alone

| What | At 10,000 | At 100,000 | Why |
| --- | --- | --- | --- |
| Question for the leaves (`/api/tree`), every 5 seconds from each wall | 200 ms | 2.4 s | the lines belong to the owner of the wall. A quicker question with the same rows was tried and handed over |
| Feedback list of the admin (`/api/admin/feedback`) | 0.36 s | 3.4 s | asked when the page is opened. At 100,000 it sends 89 MB. Pages of 100 rows would change the search and the sorting of the page |
| Flagged list (`/api/admin/flagged-feedback`) | 0.42 s | 5.5 s | asked when the page is opened, and nearly all of it is the work of MySQL, so others wait 0.1 s |
| Summary of the reports (`/api/admin/feedback-insight-summary`) | 0.27 s | 3.2 s | asked when the page is opened |
| Pledge list of the admin | 0.28 s | 3.2 s | asked when the page is opened |
| Hearts on the pledge board | not timed | not timed | the page asks once for each pledge of this month whether it was liked (`checkUserLikes`). With about 1,000 pledges in a month it runs into the limit of 1,000 requests a minute, and a like fails. Seen in a browser, the page is not changed here |
| Passport and alerts of the Dashboard | 0.12 and 0.09 s | 1.2 and 0.8 s | asked every 30 seconds while a Dashboard with them is on screen. Others wait 0.07 s at 10,000 |
| Count for the visitor number | 2 ms | 17 ms | small, and a number kept beside the rows could become wrong |
| Fill of the hashes | 30 ms | 230 ms | reads every visitor twice, every 30 seconds, on a connection of its own |

## How the answers were compared

- The old and the new program got the same 562 questions (300 sign offs and 262 passports) on two copies of the same odd data: several visitors with one
  email, hashes that do not fit, emails that cannot be read, no email. All answers and all saved rows were the same. The same test without
  the sorting of the new search found 27 other rows, so it can see a fault.
- Somebody who did not write the repair tried to get a different answer from old and new, also with MySQL 8.4: odd names and emails, 100 sign offs at once, a new key,
  an archive run, staff decisions about pledges. The older backup above was the only case found. It needed a restart then, and was repaired.
- 15 requests of the wall, the tablet and the admin at each of the four sizes, up to 92 MB long, were compared between old and new. 12 were the same to the last
  letter. The other three held the same values: two carry the time of the answer, and one writes its names in the order in which MySQL answers, also
  when the old program is asked twice.
- Every change of the SQL of the pledge list moved pledges with the same number of likes and the same second. So its SQL was left as it is.

## What is not known

- The photo folder on Windows, and the times on the PC of the centre and with MySQL 8.4.
- How many sign offs the centre really gets in a year.
- About 4 of the 20 ms that a sign off still gets slower from 1,000 to 100,000. They are spread over many small steps.
