Title: fix(dashboard): make the pale small words of the widget gallery readable

## What changed

In the window "Widget gallery" of the Dashboard some small words were too pale. In light mode "Added" had a contrast of 2.8 to 1 and the numbers beside the groups 3.2 to 1. In dark mode "Search widgets" in the empty field had 3.9 to 1. All of them have at least 4.7 to 1 now. "Added" stays green, only deeper.

The board itself stays as it was. A darker green for "6 more than yesterday" and a darker red for the count of "Needs you" were tried and taken out again, because today's fresh colours looked better.

## How I tested it

- `tests/unit/dashboardGalleryReadable.test.js` is new. Each rule was taken out once, and a test failed each time.
- A helper who had built nothing compared the pictures without knowing which side is new. It preferred the new gallery in all four windows (moderate, on the phone just). What it liked less: the green of "Added" is less fresh.
- CI started by hand: see the runs of this branch.

## Test Specification

None, because no function changes. Only three colours do.

## Docs

Not needed, because no document names these colours.
