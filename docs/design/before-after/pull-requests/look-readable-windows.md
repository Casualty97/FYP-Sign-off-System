Title: fix(admin): make small grey words and the x of short notes readable in light mode

## What changed

- The windows for adding and changing a user, the photo window and the window with the answers hang outside the admin pages. So they never got the darker grey of the pages, and their small words had a contrast of 2.56 to 1. They have the greys of the pages now, 5.49 to 1. Dark mode looks the same as before.
- The x that closes a short note was 12 px wide and hard to hit. It is 24 px wide now and a little darker.

## How I tested it

- `tests/unit/adminWindowsReadable.test.js` is new. Each rule was taken out once, and a test failed each time.
- A helper who had built nothing compared the pictures without knowing which side is new. It preferred the new side in every light window of the two dialogs (moderate) and for the note in all four windows (just).
- What it liked less: the example "name@example.com" in the empty field is darker too, like on the other pages, and one word of a long note moves to the next line.
- The CI started by hand passed: run 52177232164.

## Test Specification

None, because no function changes. Only colours and the size of one button do.

## Docs

Not needed, because no document names these colours.
