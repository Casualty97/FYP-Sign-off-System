# Ground line, notes

This is a prototype. It puts one stylesheet and one small script on top of a running copy. No other file of the project changes.

**Some pictures are still early.** The pictures of the slow database and of the kiosk server that is back up still show answers that were recorded from the running copy. All others come from the live copy. The name of the signed in account is shown as "staff" in every picture, because this repository is public.

## How to make the pictures again

1. Start a copy of the project with an empty database.
2. `node docs/design/ground/shots.js prepare` signs one tablet in and sets both health checks to one minute.
3. `node docs/design/ground/shots.js set 1 normal` makes one state of one set. The sets have the numbers of the task.
4. `node docs/design/ground/measure.js` prints the numbers below.

The script reads the first login at run time from the project's own start page. It is not written down in this folder.

## What I changed from the task, and why

- **The ground is dark forest green in light mode too, with a lime line.** The task has a pale green ground. A fresh helper saw both next to the visitors' page. It said the dark one belongs to that page at once and stays in the mind. The pale one looked like many other tools.
- **The dark ground needs its own colours for the states.** Green, red and amber are lighter there. The blocks on it are one step lighter than the ground. Only a block with a fault is white, so it is the first thing one sees.
- **The answer is 32 px, not 28 px.** Both fresh helpers saw the four ticks before the sentence. The sentence has to win.
- **What was measured stands over the line, under the name.** The task has it below the disc. There the roots ran through the words.
- **"Tablets" stands at the start of the line.** It is a part of the map and had no place in the drawing of the task. Now it says who comes in.
- **"Server PC" is the lowest layer and carries the blocks.** A fresh helper read its four numbers as numbers of the database, because they stood right under it.
- **A root changes colour where it comes out of the ground.** One colour could not be seen on both the light and the dark side.
- **The drawing keeps its height with a fault as far as possible.** The task makes it 300 px high. Then the names and the roots came too close to each other.
- **The switch says "Drawing" and "Live twin".** These are the words of the task. Today's page has other words there.
