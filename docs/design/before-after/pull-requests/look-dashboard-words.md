Title: fix(dashboard): keep every word of the Kiosk, System Health and Feedback breakdown cards whole

## What changed

- **Kiosk card, kiosk stopped.** In a narrow window the red dot stood on a line of its own and pushed "the kiosk server is not answering" out of the card. "Kiosk server" ended in dots. Now the dot stays beside "Stopped", and where there is little room "Offline" stands under "Kiosk server".
- **System Health card.** "checks passing, 3 more gave no result" lost its last line. Its column is at least 118 px wide now, so two lines are enough.
- **Feedback breakdown.** In a window of 1366 px and less, the word "submissions" ran onto the blue ring. There it is now the first line of the list beside the ring. The ring keeps its size.

At 1440 px and wider the three cards look the same as before. No card changes its size or place.

## How I tested it

- `tests/unit/dashboardNotesWhole.test.js` and `tests/unit/dashboardRingWord.test.js` are new. Each rule was taken out once, and a test failed each time.
- Measured in a browser at 12 widths, light and dark, with and without a fault.
- A helper who had built nothing compared the pictures without knowing which side is new. It preferred the new side in every window where the two differ.
- What it liked less: the row of the last 24 hours in System Health is a little shorter (178 to 169 px at 1366), and "submissions" stands a little apart from its number.
- CI started by hand: see the runs of this branch.

Still cut: the longer note of a kiosk that is stopped and also closed for the off hours, at 1366 px and less. More of it can be read than before.

## Test Specification

None, because no function changes. Only the layout of three cards does.

## Docs

Not needed, because no document describes the inside of these cards.
