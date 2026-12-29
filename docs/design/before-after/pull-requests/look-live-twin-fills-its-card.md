Title: feat(maintenance): the live twin fills its card, and its larger view shows more values

## What changes

- **The scene is larger.** It was small in a wide card. It now also uses the free room behind the title row, and the camera moves as close as the labels allow.
- **Labels cover less.** Each label stands beside its part with a short line to it. The label of a tablet stands nearest to its own tablet.
- **"Larger view" stands in the title row**, beside Map and Live twin.
- **Larger view shows one more line on its labels:** how fast the servers and the database answered and when, the last heartbeat of each tablet, the memory in use and the free disk space. All of these values were on the page before. What nobody measured is left out, so nothing reads as zero. In a low window the labels go without this line, so the scene stays large. While the server gives no answer no value stands there.
- **A finger that moves up or down over the scene scrolls the page.** Sideways it turns the scene. Before, the page did not scroll there. In the larger view every finger turns the scene, as today.
- The scene keeps its size while the labels change quickly, as in a playback, and is fitted again when they rest for a second.
- The grey words on the labels are a little darker in light mode, with the grey the page already uses.

No colour, font, shadow or kind of card is new. The panel of a fault stays where it is.

## How it was checked

- Unit tests for the places of the labels, the camera and the new line. They fail on main.
- The whole unit suite passes: 6303 pass, 0 fail, 2 skipped.
- Two helpers who had built nothing compared 21 pairs of pictures without knowing which side is new. They preferred the new side in all 21, because the parts are larger and the labels leave them free. Five of these pairs show low windows, such as a laptop with a zoomed browser.
- Speed while the scene is turned, on a machine without a graphics card: about 43 frames a second in the card (50 before, because the scene is larger now) and about 29 in the larger view (26 before). At rest nothing is drawn.
- A helper who had built nothing tried three times to break it, with made up values, quick changes and window sizes from 320 to 2560 px. What it found is repaired or stands below.
- The Tab key stops at the same 47 places. "Larger view" comes before Map now, as it stands there.
- Pictures before and after: branch `design/before-after`, folder 16.
- The full CI passed with every job (run 52420516549, commit d8fe6105). Only the check of the pull request itself was left out, as there was none. There is no new code scanning alert.

## Not covered

- The speed was measured on a machine without a graphics card. The PC of the centre was not measured.
- At some widths the label of the tree wall or of the email stands close to another part, so its line has to be read.
- In a low window the bars of the PC load stand in front of the foot of the admin server, and the label of the email can stand below its part.
- In a very low window, such as 500 px, a label can still cover about a quarter of another part. In a few small windows the scene is a little smaller than on main, or a label covers a little more.
- When a value changes its length with every new reading, the scene can change its size a little every five seconds. Ten minutes of usual values did not show it.
- After the start of a playback the scene can take its new size about a second later.
- On a phone the lines of the tablet labels stand close together.
- A real Windows PC, a real phone, a screen reader, Firefox and Safari were not checked.
