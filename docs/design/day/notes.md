# The day sheet: notes

A look for the admin side, shown on a running copy. It is a prototype and is never merged.
The page reads like the sheet of the day: one sentence that says how the centre is, one thing to do, the picture of the
centre, and under it Now, Today and Next in the order of the clock.

| File | What it is |
|---|---|
| `look.css`, `look.js` | the look. The browser adds both to the finished page |
| `pictures.js` | takes the pictures: `node pictures.js <state> [filter]` |
| `measure.js` | the numbers: `node measure.js <state> [width height] [dark] [twin]` |
| `tools/` | starts more test copies beside the first one, and draws the small pictures of the parts |
| `out/` | the pictures |

(The numbers follow when the last round of repairs is done.)

## How the states were made
Each state is a running copy with its own empty database. No answer of the server was changed for the Maintenance page.

- **normal** and **aioff**: a fresh copy with one tablet and one wall page open. The AI features are off in it, as at the
  rollout, so the two pictures show the same thing.
- **kioskdown**: the kiosk server of the copy was stopped. The product found the fault by itself.
- **kioskgone**: the kiosk server was started again, before the incident closed.
- **slow**: each answer of the database was held back for 600 ms on its way.
- **Dashboard**: the counts are examples, so the file names end with `-example`. All other pictures hold what the copy measured.
- The tablet got its name "Tablet 1" on the product's own page, as staff do it.
- "Approve and start" was never pressed.

## Font
The pictures show Inter, because the machine that took them has no Segoe UI. On a Windows PC the page uses Segoe UI, which
is a little narrower. The sentences then need the same number of lines or fewer. This was not seen on a Windows PC.
