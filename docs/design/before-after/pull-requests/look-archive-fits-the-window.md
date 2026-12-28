Title: fix(archive): the archive page fits its window, also with a full History

## What changes

With large values in the History table, the Visitor Data Archive was wider than its window. At 1440 px "Archive now" and the row buttons stood outside, at 125 % zoom also "Refresh" and the last card.

- The page stays inside the window, and from 960 px on the whole row fits, with its four buttons.
- Dates break after the comma, so "pm" never stands alone. Long account names break after a dot or a dash.
- The reason of a failed archive is read whole. Before it ended in dots.
- "26 Dec 2026," stays on one line in the card "Last archive".
- A reason with a long folder name stays inside its own card. Before it ran under the next one.
- When the table still scrolls sideways, its right edge fades at every width. Before only a phone showed that.
- In the dark the links "3 answers" have the link colour of the page and can be read.

## How it was checked

- `tests/unit/visitorArchiveFits.test.js`. Nine of its ten tests fail on main. Each rule was taken out once, and a test failed each time.
- The whole unit suite passes: 5867 pass, 0 fail.
- Two helpers who had built nothing compared the pictures without knowing which side is new. With large values both preferred the new side, because every button can be reached and every reason can be read. At 1024 px one picture shows only the top of the page and no row: there one helper preferred the old side, but was not sure.
- Without an archive the page is the same as before, pixel by pixel.
- The Tab key stops at the same 61 places in the same order.
- Pictures before and after: branch `design/before-after`, folder 9.
- The full CI run with the scope everything passed. Code scanning has the same open alerts as main, none is new.

## Not covered

- On a phone the table still scrolls sideways, so the status and the buttons need a swipe.
- Rows with long texts are higher than before.
- An account name of 38 letters without a dot or a dash still makes the table scroll sideways.
- Between 1101 and 1150 px the four cards at the top change to two rows when the answer comes.
- The long values are made up for the test. A real Windows PC, Firefox and Safari were not checked.
