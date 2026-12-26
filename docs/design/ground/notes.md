# Ground line, notes

This is a prototype. It puts one stylesheet and one small script on top of a running copy. No other file of the project changes. It is not meant to be merged.

## The idea in three sentences

The page is one wide drawing with a ground line through it. Above the ground is what a visitor meets, from the tablet to the leaf on the wall. Below it are the servers that carry it, and a fault runs as one thick line from the broken server to the button that helps.

## The pictures

All pictures come from the live copy, in a real browser, with all AI features off. No answer of the server was changed for them, except the counts in the pictures whose name ends with "-example". Those counts are the ones from the task.

- The name of the signed in account is shown as "staff", because this repository is public.
- The test tablet is called "Tablet 1". That name was given with the product's own setting.
- Hardware shows the last hour, chosen with the page's own button. A fresh copy has no older readings, and the usual 24 hours would be almost empty.
- The slow database is real: a small relay waits 600 ms before each answer of the database. For that picture a second copy of the project ran on other ports.
- A picture asks for new readings when the processor is above 85 %, because the test browsers themselves cause that load. The numbers shown are always real readings.
- "aioff" looks like "normal", because a fresh copy starts with all AI features off.
- The letters are Open Sans and Roboto Condensed. Segoe UI and Bahnschrift are not on this machine. On a Windows PC the page will show those two, and they are a little narrower.

## How to make the pictures again

1. Start a copy of the project with an empty database.
2. `node docs/design/ground/shots.js prepare` signs in, sets both checks to one minute and keeps one tablet open.
3. `node docs/design/ground/shots.js set 1 normal` makes one state of one set. The sets have the numbers of the task.
4. `node docs/design/ground/measure.js live` prints the numbers below.

The script reads the first login at run time from the project's own start page. It is not written down in this folder.

## My numbers

Measured with `measure.js` on the live copy, on the last files. Fault means the stopped kiosk server.

| # | Question | Goal | Reached |
|---|---|---|---|
| 5 | Lower edges with a fault at 1440x900: picture, button, facts, time | all above 900, picture 700 wide | 628, 792, 732, 700. The picture is 1207 wide |
| 6 | Words on the first screen at 1440x900 | 120, with a fault 160 | 141, with a fault 157 |
| 7 | Smallest text, lowest contrast | 12 px, 4.5 for text, 3 for signs | 12 px. Text 5.89 in light and 8.52 in dark. No sign below 3 |
| 8 | Cut or covered, in ten windows and zooms | no hit, no sideways scrolling | no hit in all ten, with and without a fault |
| 9 | Pictures drawn at rest, without an event | 0, also when the page is hidden | 0 and 0 |
| 10 | Cost | the shared part alone changes 20 of 28 pages | 27 of 28 pages change. The shared part has 192 lines |

- Today's page counted the same way: 225 words on the same live copy without a fault. On recorded answers today's page has 236 words, and 245 with a fault. The look has 158 and 160 on the same recorded answers. The numbers differ because the list of recent activity had more rows there.
- The words of the normal page miss the goal. 36 of the 141 are the menu and the header, 18 are the long title and the answer. I kept "Not monitored" under each wall and the reason why one check has no result, because people asked for both.
- The lime line on the light page has a contrast of only 1.21. It is an ornament. The edge itself is the change from a light to a very dark ground, and that can be seen without the line.
- look.css has 1206 lines and look.js has 1461. That is much for a prototype. A large part of the script only moves things and draws lines, which the real pages would do themselves.
- When this look is built for real, about ten files would change: admin.html, admin.css, maintenance.js, maintenanceIncidents.js, maintenanceGuide.js, dashboardWidgets.js, dashboardBoard.js, hardware.js, uiKit.js and maintenanceTwin.js. I searched the code for the parts that the script touches. I did not try the change.
- The 28th page, the demo of the tree, is a page of its own and does not use the shared part.

## The longest text I tried

Tried with recorded answers in which I made the texts longer, at 1440x900 and at 390x844.

- Title of an incident: 200 letters, the most the database can hold. It is shown to its last word.
- The line that says what a fault does: 300 letters.
- Name of a tablet: 40 letters, the most the field takes.
- One word without a space: 40 letters at 1440 wide. On the phone the large sentence holds 24 letters and cuts at 28. The page of today does the same there. The title in the help holds 36 letters and cuts at 40, and the page of today does not cut there.
- The help for the slow database, the longest one I saw. At 1440x900 it fits on the first screen, and its button ends at 834.

## What I changed from the task, and why

- **The ground is dark forest green in light mode too, with a lime line.** The task has a pale green ground. Somebody who did not know the project saw both beside the visitors' page. The dark one belonged to that page at once and stayed in the mind. The pale one looked like many other tools.
- **The dark ground has its own colours for the states.** Green, red and amber are lighter there. The blocks are one step lighter than the ground. Only a block that needs somebody is white, so it is seen first.
- **The answer has 34 px, not 28 px.** The first look showed that the ticks were seen before the sentence. The sentence has to win.
- **The answer has one sign for each half.** "Visitors can sign off, but the kiosk server does not answer." had a stop sign in front. It was read as "visitors cannot sign off". Now a tick stands before the first half and the octagon before the second.
- **What was measured stands over the line, under the name.** The task has it below the disc. There the roots ran through the words.
- **"Tablets" stands at the start of the line.** It is a part of the map and had no place in the drawing of the task. Now it says who comes in.
- **"Server PC" is the lowest layer and carries the blocks.** Its four numbers were read as numbers of the database, because they stood right under it.
- **Each wall has one root to the Kiosk server, and the Database has one root for both.** The task has two roots for each wall. In the picture that was a tangle.
- **A root changes its colour where it comes out of the ground.** One colour could not be seen on both sides.
- **The drawing is higher than 300 px with a fault.** The names and the roots came too close to each other. The next step, the facts and the time still stand on the first screen.
- **The thick line ends in the button.** The task lets it end at the help. Ending in the button was the thing people remembered.
- **"What visitors meet" and "What carries it" are left out with a fault.** That saves words when somebody is in a hurry.
- **On the phone the steps that work are one row, "5 steps to sign off".** "Start screen to Email" from the task was not true, because Email is not set up here.
- **Email stands before the walls on the phone.** So each wall stands right above its server, and its broken root can be seen.
- **The state "Working again" has a lime edge.** Without it the good moment was not seen.
- **On Hardware the words "Critical", "High" and "Normal" became "Fault", "Needs a look" and "Working".** The task allows no severity words.
- **The orange line to the walls has a gap with two caps.** Without the caps the gap looked like a mistake of the drawing. Now it looks like a cable that was cut.
- **Each wall says "Not monitored" itself.** One text between the two walls was floating and belonged to nothing.
- **In the live twin the thick line starts at a tab with the name of the server.** Before, it started somewhere at the edge, and nobody knew where it came from.
- **Hardware has its own large sentence.** It is the sentence of the product about open incidents. Without it the page had no answer.
- **The content is up to 1624 px wide.** At 1920x1080 the drawing was a small island before.
- **The answer on Dashboard and Hardware has 28 px.** These pages carry more below it, and Maintenance should be the loudest.

## What does not work yet

**Against the task**

- The normal page has 141 words, the goal is 120.
- With the slow database the first screen has 214 words, the goal is 160. The help has 100 of them. They are the words of the product, and a stylesheet should not hide what was found.
- The labels of the live twin cover some of its parts, and the model looks small in the wide field. The product places the labels and the camera, and a stylesheet cannot reach them.
- "Working" and "Normal" are laid over each other on Hardware. The eye sees "Working", a screen reader still says "Normal".
- When Maintenance is opened first, the bars use the limits 85 % and 95 %. The staff's own limits are only known after the Dashboard was open once.

**Where the page can be misread**

- "Working" stands in the header while "4 of 5 checks passed" stands below. Both are true, because the fifth check is the email check and email is not set up.
- On Hardware the cards show the value of this second and the drawing shows the average of a minute. So the CPU can say 1 % on the left and 26 % on the right.
- The four lines about time on Hardware are the product's own words.
- The number cards in the lower half of the Dashboard still look like many other tools. I spent the work on Maintenance.
- At 1024x700 and 1280x720, with a fault and the live twin open, the lower half of the help needs scrolling.
- With a slow database the check of the Admin server can fail too. Then the header says "Fault", and the sentence speaks only about the database.

**Not tried**

- No person of the centre has seen this. Questions 1 to 4 of the task and the moving half of question 9 were not measured with people. The fresh helpers saw only pictures.
- No real screen reader was used. The spoken texts were read in the code of the page.
- Printing the incident file, the panel for the database and the playback of a day without data have no picture and no check of their own.
- "Approve and start" was not pressed. It needs a system service that is not on this machine.
- The real fonts of a Windows PC were not seen.
- Nothing ran in CI, because this branch changes no file of the product.
