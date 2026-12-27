Title: fix(schedule): keep the hours over the 7 days apart on a phone

## What changed

On the Operating Hours page the view "7 days" has the hours midnight, 6 am, noon, 6 pm and midnight over the days. On a phone "midnight" was printed over "6 am", and "6 pm" over the second "midnight", so none of the four could be read. Up to a width of 480 px, 6 am and 6 pm now stand in a row of their own. Wider windows look the same as before.

## How I tested it

- `tests/unit/policyAxisPhone.test.js` is new. Each rule was taken out once, and a test failed each time.
- Measured in a browser from 320 to 768 px. At 390 px the words overlapped by 16 px, now they are 33 px apart. At 320 px "midnight" and "noon" still touch by 2 px, before it was 33 px.
- A helper who had built nothing compared the pictures without knowing which side is new. It clearly preferred the new side on the phone. The price is one more row of 14 px.
- The CI started by hand passed: run 52177229701.

## Test Specification

None, because no function changes. Only the place of five words does.

## Docs

Not needed, because no document describes this row.
