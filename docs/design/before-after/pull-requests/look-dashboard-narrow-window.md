Title: fix(dashboard): Needs you says how many more are waiting, and the free disk space is never cut

## What changes

Two faults of the Dashboard in a narrow window, for example a laptop at 150 % zoom.

- **Needs you.** The count in its title said 5, but the card showed three or four rows and said nothing about the rest. The width of a title is measured and each row counts with its own height, so at 1024 px all five fit. When some have no room, a last line says it, for example "1 more needs you, not shown here" at 960 px. The rows and that line add up to the count.
- **Disk forecast.** The last line, "95 of 504 GB free", was cut in half at 1024 px and missing at 960 px. In a card so low that the line would be cut it now stands under the chart. Everywhere else, also on a phone 390 px wide, it stays where it is.

No colour, font or kind of card is new.

## How it was checked

- New unit tests in `tests/unit/dashboardNeedsYou.test.js`. The tests for the new rules fail on main. Each rule of the change was taken out once, and a test failed each time.
- The whole unit suite passes: 5862 pass, 0 fail.
- A helper who had built nothing compared 20 pairs of pictures without knowing which side is new. It preferred the new side in 14 pairs, because the rows and the count agree and the free space can be read. At 1920 px the 4 pairs are the same. The disk card at 390 px was a tie, so there it was put back to how it is today.
- The Tab key stops at the same 36 places in the same order.
- Pictures before and after: branch `design/before-after`, folder 17.
- The full CI run with the scope everything passed. Code scanning has the same open alerts as main, none is new.

## Not covered

- The line needs room too. When it does not fit under the rows, a large card shows one row less than before. This happens now and then, most at 1366 px.
- In a small card the line is left out when it would cost a row.
- In a low card the chart of the Disk forecast is flatter, because the line stands under it.
- At 960 px the last lines of the Visitor Data Archive card stand close to its lower edge. They are not cut.
- The pictures use test values. A real Windows PC, Firefox and Safari were not checked.
