Title: fix(archive): keep the page inside the window, and its answers link readable in the dark

## What changed

- In a window between 1025 and about 1240 px wide, for example a 1440 px screen at 125 % zoom, the Visitor Data Archive was wider than the window as soon as the History had a row. "Archive now", the last card and the end of the table stood outside the window. The page fits now, and the table scrolls in its own box, as it was meant to.
- In the window with the archived records, the links "3 answers" were dark blue on the dark page, with a contrast of 3.4 to 1. They have the link colour of the page now, about 6.9 to 1. Light mode looks the same as before.

Two lines of `admin.css`. Nothing else changes in the other windows.

## How I tested it

- `tests/unit/visitorArchiveFits.test.js` is new. Each rule was taken out once, and a test failed each time.
- In a browser with the answers of a real archive run in a test database: the page was 1246 px wide in a window of 1152 px and is 1152 px now.
- A helper who had built nothing compared the pictures without knowing which side is new. It preferred the new side at 1152 px (clear) and in the dark (moderate). In all other windows the pictures are the same.
- The CI started by hand passed: run 52177227491.

## Test Specification

None, because no function changes. Only the layout and one colour do.

## Docs

Not needed, because no document describes these two things.
