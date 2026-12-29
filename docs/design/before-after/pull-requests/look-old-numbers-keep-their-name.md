Title: fix(dashboard): a small card with old numbers keeps its name

## What changes

- **A small card shows its name while its numbers are old.** When the newest numbers cannot be read, a card says from when its numbers are ("From 3:37 am"). In the small cards that label stood beside the name and pushed it away. In a window of 1440 px one letter was left of "Feedback today", "This month", "Leaves" and "Pledges", and in a window of 1024 px nothing.
- **The same label stands under the name now.** Both take exactly the room the row had before, so nothing below them moves. The numbers, the notes, the rings and the small charts stay where they are.
- In narrow cards the icon stands small beside the name. Only in the narrowest cards, as in a window of 960 px, there is no room for it.
- The two long names, "Feedback breakdown" and "Visitor Data Archive", have one line and end with dots in narrow cards. Before, nothing of them could be read there.
- Large cards, a window of 1920 px and all cards with fresh numbers stay as they are.

No colour, font, shadow or kind of label is new.

## How it was checked

- Three unit tests, which fail on main. They work out the room for the name and for the time in every card from 122 to 540 px, and that the row is as high as before. Each line of the new style was taken out once, and a test failed each time.
- The whole unit suite passes: 6280 pass, 0 fail, 2 skipped.
- A helper who had built nothing compared 12 pairs of pictures without knowing which side is new. It preferred the new side in all 10 pairs that differ, because the names of the cards can be read there. At 1920 px the pictures are the same to the pixel.
- All thirteen small cards were measured beside main in 1201 windows from 320 to 2560 px, with the longest time of the day. No other line is cut and no small chart is missing.
- A helper who had built nothing tried twice to break it. The first try found lines that were cut, so the row was built again. The second try found no fault with normal letters.
- Pictures before and after: branch `design/before-after`, folder 18.
- The full CI passed with every job (run 52421539248, commit 4f527266). Only the check of the pull request itself was left out, as there was none. There is no new code scanning alert.

## Not covered

- The name and the time stand close together, as they use only the room the row had.
- With old numbers the names stand a little higher than on the cards beside them that show no time.
- In narrow cards the word "submissions" lies over the ring of "Feedback breakdown", as on main.
- When somebody sets the smallest letter of the browser to 20 px, the name and the time touch. On main the name is missing then.
- A real Windows PC, a real phone, a screen reader, Firefox and Safari were not checked.
