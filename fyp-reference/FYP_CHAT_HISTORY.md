# C300 FYP working history for Codex

This is a reconstructed record of the FYP conversation, not a verbatim export. Use the accompanying brief and task spreadsheet for official scope and the local checkout for the current code. Historical tests and Git snapshots reflect what Ryan reported at the time.

## Project and people

Ryan Ng owns Role 4 (Server Configuration Enhancements) for Republic Polytechnic’s existing ESG Centre Sign-Off System. Supervisor: Mr Sim. Team: Jun Kai, Zi Han, Wei Jie, and Ryan Ng. Supervisor meetings are normally Wednesdays. Ryan also helped a teammate improve the Blender tree design early in the project.

The system has a kiosk, an admin website, feedback and pledge features, and wall displays including the Digital Tree and Pulse. Windows project folder: C:\C300 FYP Project\FYP-Sign-off-System. GitHub repository: https://github.com/Casualty97/FYP-Sign-off-System. Ryan works in VS Code and prefers to reuse existing files where practical.

The project brief and task allocation spreadsheet govern Role 4 scope. Known workstreams are Bluetooth tablet proximity and GUI, configurable out-of-range alerts with sound, and graphical wall display positioning. Confirm any shared responsibilities such as hibernation with the team before taking ownership.

## Setup and first Bluetooth milestone

- Initial npm start crashed because yauzl was missing. The dependency installation was fixed and the admin site opened successfully. The initial startup logs showed MySQL connected and a VMware interface selected.
- The Asset Registry initially accepted a dummy MAC entry. That verified registration only. It did not prove physical Bluetooth detection.
- On the Windows laptop, py and python were initially unavailable. Python 3.13 was installed, then the scanner found 11 devices. Using an iPhone advertiser named ESG-Test-Tablet gave a matching device at roughly −52 dBm. The iPhone was a foreground test device. Production tablets still need physical testing.
- The Bluetooth patch used a registered service UUID to identify the test asset, rather than relying on the observed Bluetooth address. The Node server starts the Python scanner, which feeds received advertisements back to the server. The GUI shows proximity status, RSSI, and actual last seen. The test asset appeared as Detected Nearby at roughly −41 dBm.
- Ryan reported 96 passing tests. The first smoke run passed 40/44. The failures were an admin assets unauthenticated-response expectation and three hardware checks blocked by a missing hardware_samples table. After the smoke expectation and migration were addressed, Ryan reported 44/44 passing.
- The first milestone commit was 7f808f7 (feat(assets): add live Bluetooth asset tracking) on feat/bluetooth-tracking. The original base reviewed was 859a8c7. The team leader handles commits and pushes for subsequent changes; keep edits local.

## Supervisor feedback and Bluetooth settings

Mr Sim said the iPhone test was a good approach but the site took too long to reflect walking away. The prototype measures Bluetooth proximity. The timeout starts after the last signal received, so walking away and losing reception are different events. A separate stop-advertising test isolates timeout behavior.

Ryan wanted a signal threshold and timeout editable in the admin website, with −75 dBm and 3 seconds as the trial values. The settings patch reused existing source and test files and added the Detection settings controls to Admin → Assets. It lets admins save threshold and timeout without editing environment variables. The local Git screenshot showed the settings source changes and a separately modified backend/.env while HEAD remained at 7f808f7. Ryan later confirmed the settings work locally. A new smoke-test total on Ryan’s laptop was not reported after this change. Keep the local settings changes and leave backend/.env untouched.

## Out-of-range alert follow-up

The alert is unfinished in the known project history. Ryan thinks some partial work may exist locally, so inspect the checkout before implementing. The desired outcome is admin configuration for an out-of-range alert and an audible sound or beep. Existing nearby status and detection settings do not establish that the alert has been built. Check which device should play the sound and whether the supervisor has specified when to repeat or stop it. Keep scanner failure distinct from a device going out of range.

## Canvas milestone and latest plan

The goal is a graphical editor for positioning content on the wall display, with saved placement staying proportional when displayed on a different monitor or via HDMI. The immediate demo is one draggable item. Save its center as percentages of the preview width and height, then reload the display page and resize it to verify that the item stays in the same relative position. Try a physical HDMI monitor when available.

Codex in VS Code previously inspected the user’s checkout and reported:
- /admin → Digital Tree Adjustment already saves the title box position through a dropdown. It did not find a drag editor there. The feedback layout preview uses number inputs.
- /tree is the 2D wall display. It runs on the kiosk server at port 3003 according to the inspected checkout. /3dTree and /pulse serve other displays. /tree-demo is for leaf-animation testing.
- Relevant code is in frontend/admin/admin.html, frontend/admin/js/tree.js, frontend/tree/tree.js, and backend/kioskServer.js.
- Suggested first demo: add a one-box preview under Digital Tree Adjustment, reuse the tree settings save/load path if appropriate, and render the saved position on /tree. Preserve the existing title controls. No canvas implementation was confirmed in this conversation.

Meeting Minutes 05 referred to the previous Wednesday, 18 November 2026. The supplied note says MC and LOA were approved and checked by the supervisor, with canvas work planned for the following week. Actual attendance was not confirmed.

## Instructions for the next Codex session

Read the original brief, spreadsheet and setup guide in this folder. Compare those sources with this history and inspect the local branch and uncommitted changes. Explain Ryan’s responsibilities, completed work, and open questions in plain English. Then prioritize the one-box canvas demo for Mr Sim. Keep alerts separate until the existing alert code and requirements are understood. Reuse existing files where practical. Preserve the Bluetooth edits and leave backend/.env untouched. Keep all edits local without committing or pushing.
