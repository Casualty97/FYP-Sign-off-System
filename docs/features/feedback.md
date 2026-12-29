# Feedback screen (kiosk)

**Owner:** Role 1, Zihan

**Where the code is**

- backend/features/feedback/ (routes.js, validationRules.js, pledgeSentiment.js)
- frontend/feedback/ (feedback.html, feedback.css, js/*.js in load order: core, bear, lostFound, flowPages, faceDetect, faceFilters, init, inactivity, questions, submit, photo, overlays, navigation, backNavigation, events, config, language, nextVisitor, heartbeat)

**What has been done**
- admin Pledge Step and Pledge Required checkboxes are removed and the pledge is always required.
- feedback are able to be skipped

**What it does**

The visitor flow on the tablets: landing page with the QR code and the RP bear, consent, details, feedback questions, pledge, photo with face detection and filters, thank-you page and email. Server side it validates the submission, encrypts the email, stores the feedback and answers, picks badges and sends the thank-you email.

<!-- <Jun Kai start> -->
Role 3 hooks (Visitor Data Archive, marked in routes.js): the visitor number adds the feedback the archive deleted (backend/features/archive/deletedCounts.js), so a number is never handed out twice; GET /api/feedback/visitor-count also returns totalPledges (every pledge ever made, archived and deleted ones included), which the thank-you page's "total pledges" and "crossed N pledges" use (navigation.js); and the background save goes through backend/features/archive/saveGate.js, so an archive never deletes a returning visitor in the middle of their save. See docs/features/archive.md.

What the public forms accept (backend/features/feedback/formInput.js, checked before any other code reads the request):

- A name, email or pledge that is not text, or is longer than 255, 254 or 20,000 characters, is refused with status 400 and the field's name. The admin's own validation rules (for example 80 characters for a name) still run after this check.
- A smaller field with a wrong value (photo name, capture mode, filter, device, theme) counts as not given, so it never costs a visitor the sign off.
- A feedback answer keeps its first 20,000 characters, and the copy of two answers that is kept next to the pledge its first 4,000. A list or an object is no answer.
- Without AI, a list of words decides whether a pledge waits for approval on the pledge board. A complaint word counts only where a word begins, so "whenever" is not "never" and "phosphate" is not "hate". The end of the word stays open: "hated" and "problems" still wait. tests/unit/pledgeWords.test.js also checks that nobody waits because of a pledge that the kiosk suggests.
- The two photo routes leave out what is not text and cut the name, device and theme they put into the file name. A lost and found report with a field that is not text is refused.
- They store only a real PNG or JPEG, whatever the sender calls it: `isPngOrJpeg` in backend/core/photoFiles.js looks at the first bytes. The page always sends PNG, also for a photo that was uploaded on a phone. Anything else is refused with status 400 before it is written, and the visitor reads a sentence that asks for a new photo. A boomerang comes as its frames, so a finished GIF is refused too.
- Why: an error inside a database callback of a visitor's request ends the whole server (one of the admin page only ends its own request, see aiops.md), and before this check one request with a list as the pledge caused such an error. tests/unit/publicForms.test.js sends every field with every wrong kind of value through the real routes.

Whose photo a sign off may name (backend/features/feedback/photoOwner.js):

- The name of a photo comes from the request. It is accepted when this browser's session made the file, or when the file was written in the last hour and no sign off uses it yet (archived sign offs count too). The second rule is needed because the page saves the raw and the framed photo at the same moment: a new browser then gets two sessions and keeps only one of them.
- Any other name counts as no photo. The sign off is saved and the email is sent without a picture, and the log says only that a photo name was not accepted.
- A question to the database that fails is asked a second time, so one broken connection costs the visitor no photo. When the check fails again (the database or the folder cannot be read), the photo is left out too, and the log says that it could not be checked: the visitor keeps the sign off, and another visitor's photo can never be sent to a stranger.
- Both photo columns of `feedback` have an index (migration 026), so the question does not have to read the whole table.
- The name of a new photo ends with 16 random characters, so nobody can work it out from a visitor's name and the time. No code reads anything out of a file name except its extension.

What a boomerang may cost the server (backend/features/feedback/boomerangLimits.js, 23 Dec 2026):

- A frame may have 500,000 pixels. The page sends frames of 480 x 270 or 360 x 450. A larger one is refused before it is read.
- A frame has to be a PNG or JPEG by its first bytes, whatever it is called. A JPEG may have 200 passes, far more than a real photo has (`tooManyParts` in backend/core/photoFiles.js, the small pictures of the Feedback list use it too).
- Two boomerangs are made at a time, and the next one waits for its turn. Each one uses one of the four threads the server also needs to read files.
- The GIF is made with effort 4 of 10. With 7, as before, it took five times as long and looked the same.

Nothing of one visitor reaches the next one (frontend/feedback/js/nextVisitor.js, 26 Dec 2026):

- Every way back to the start page ends in `showLandingPages()`: Submit another, Home, Back from the details page, and the page that goes back by itself. It calls `clearVisitor()` first, which empties the forms, the hidden inputs (the rating), the photo, the frame, the filters and every text that names the visitor. The language stays, because it belongs to the screen. A new field or variable that remembers something of a visitor has to be emptied there too.
- Back inside the steps clears nothing: rating, answers, pledge, photo and frame are still there.
- When the kiosk closes, the visit behind the closed screen ends too. The offline screen keeps the visit when only the network was away. After a restart of the server the page loads itself again, and a visit that was not sent yet is gone.
- When the browser's Back button brings the page back from the pledge board, a thank you page that is still open is cleared, and a visit in the middle goes on.
- The thank you page goes back to the start after 10 minutes without a touch, with the warning of the other pages 30 seconds before.
- The camera belongs to the camera page. `leaveCamera()` runs when any other page opens: it stops the camera and the countdown. A camera that opens later is closed again. Every step that waits (the face check, the countdown, the pictures of a boomerang) ends with its visitor (`endsWith()`).
- A photo that is ready late is nobody's: the framed picture (overlays.js), a saved file name (photo.js), and a photo that the camera app of a tablet hands over after the page went back to the start.
- While a sign off is being sent there is no Back. One that gets no answer for 10 minutes ends like every other page, with the same warning. Its late answer then does nothing, and the next visitor's data is sent only when that visitor presses Submit.
- When the questions could not be loaded, the page asks again after about 10 seconds. The pause doubles up to 2 minutes and has a random part, so many tablets do not ask at the same moment. The next visitor's details page asks too, unless the last try is less than 10 seconds old. A try without an answer ends after 30 seconds. Once questions are there, the page does not ask again.
- The thank you page speaks of a photo only when the email has one, and says that it will be sent. The page cannot know whether the email arrives.
- The numbers of the thank you page (pledges this month, total pledges, tree leaves) come from the server, and the page adds nothing to them: it asks after the sign off is saved, and once more about 2 seconds later. A number that cannot be read shows "--".
- The total holds every pledge. The pledges of this month are the ones on the board, sorted by the date of the tablet, so a pledge that waits for approval is not in them. The tree leaves leave out a leaf that is kept away because of a complaint word.

Who gets the visitor passport of an email (backend/features/feedback/recentSignOff.js, 24 Dec 2026):

- The thank you page asks for the earlier visits of the visitor's email. Only the device that signed off with this email in the last 15 minutes gets it (the address of the connection, never one from a header). Everybody else gets the answer for an email without a passport. All addresses of the kiosk PC count as one device.
- To know this, the server keeps a hash of the email together with the address, only in memory. The hash is made with a key that is new at every start and is never written anywhere. It is gone after 15 minutes or when the server stops. After a restart in between, the page shows the current visit only.
- The answer holds only what the page shows: the numbers of visits and stamps, the badges, and the last five visits with date, badge, topic and the start of the pledge. The name on the page is the one the visitor just typed.
- The passport is an extra after the save. When the device cannot be remembered, for example because Windows does not tell the addresses of the PC, the passport is not shown there and the log says so once. The visitor still gets the answer that the sign off is saved.
- Known limits: somebody can still sign off with the email of another person and then see that person's last five visits. That leaves a sign off on the Feedback page and sends an email to that person. Devices behind one shared address, and all visitors who use the same kiosk within 15 minutes, count as one device.

What a visitor is told when something goes wrong (the end of POST /submit-feedback in routes.js, 26 Dec 2026):

- Nothing was saved: "Feedback could not be submitted. Please try again."
- The database had confirmed the save and something after it went wrong: the answer is still an error (500), but it says that the feedback is saved and asks not to send it again. A second tap gets the thank you page (see the lost answer below). A second try with another mark is stopped by the daily limit for the email (1 a day when nothing else is set). With a higher limit, no limit or no email it is saved twice.
- The connection to the database broke before it answered the commit: the server finds out by itself how it ended (backend/core/commitCheck.js, called by withTransaction in backend/core/db.js). It knows the id of the feedback before the commit, so it looks for that row on a new connection. A locked row means that MySQL has not ended the old transaction yet, and the server asks again. A row that is there means saved, and everything goes on as after any other save: thank you page, leaf, email. No row means not saved, and the visitor may try again. After a crash MySQL can give the same id twice. So every save writes a random mark into the metadata of its row (`saveId`), and a row with another mark belongs to another visitor: then this one is not saved. A commit that MySQL answered with an error is not saved.
- From the moment the connection is broken, the visitor waits at most 5 seconds for that. The visitors behind in the line of saves wait up to 5 seconds for each such save in front of them, so with many broken saves in a row the last one can wait for minutes. A MySQL that hangs or cannot write keeps the connection open and never answers the commit. So the server closes the connection itself after 5 seconds (backend/core/answerLimit.js) and then looks for the row in the same way, which makes 10 seconds at most. Closing it does not stop a commit that MySQL has begun: the row stays locked until MySQL has ended it, so "no such row" is only said after that. A MySQL that runs answers in about 0.1 s. A question that gets no answer is given up after 2 seconds, so two of them may be lost and the next one can still find out. The price is that a MySQL that is there but very slow (1 second late with every packet of a new connection) cannot answer the first try. After a crash the 5 seconds are not enough, because Windows starts MySQL again after 5 seconds at the earliest and the start takes 2 to 3 seconds more. A visitor should not stand there for so long, so then the second tap finds out. When MySQL refuses the question itself, the server says so in its log, once for each kind of error. After 5 seconds the visitor reads "The kiosk could not check whether your feedback was saved" and is asked to tell a staff member before sending it again (the error has `commitUnknown`). The server goes on looking every 2 seconds for about 15 minutes, and longer while MySQL says that the row is still locked, because then the commit can still arrive (one question at a time for all such sign offs, and one that MySQL takes and does not answer is given up after 10 seconds), and then writes the row of this sign off for Recent feedback: saved, not saved, or not known. The staff member can also search the name on the Feedback page.
- Every other question in the line of saves has a limit too (backend/core/answerLimit.js), and when it is over the connection is closed, so nothing more can be sent on it. The save gate has 5 seconds. A sign off can do without the gate, so it goes on. The visitors with this email, the count for the visitor number, the wait for a free connection and each statement of the save have 10 seconds. Without the count the sign off is saved without a number. Without one of the others the visitor reads "Feedback could not be submitted. Please try again.", and that is certain, because no commit was sent. The limit is counted in ten steps, so a server or a PC that stood still for a while still reads an answer that is waiting. Four questions outside the line have no limit, and no visitor stands behind them: whether the photo belongs to this visitor (before the line), and after the thank you the count of emails to this address, the note that the email was sent and the row for Recent feedback.
- When MySQL cannot write for a while, each sign off ends at its commit, as "could not check". MySQL ends those commits when it can write again, so these sign offs are saved then, unless MySQL itself ends before it could write them. Each one keeps a connection of MySQL busy until then, and MySQL has 60 of them on the kiosk. The same goes for a statement that waits for a lock. So after a silence the server asks MySQL before each new piece of work, for example a save, which of the connections it closed are still busy (`information_schema.PROCESSLIST`). With ten of them nothing more is sent, and the sign off ends as not saved. Until the answer is "none" the save gate is left out, because its row is a commit too. When MySQL refuses this question, for example because a later version no longer has that table, sign offs are still saved, but without the save gate and without this limit, until MySQL answers it again or the server is started again. The log says so once.
- When the same visitor sends the sign off again, the server looks once more, for 5 seconds at most and before the line of saves, so nobody else's save waits for it (backend/features/feedback/openSignOffs.js). Here one question may take all of the 5 seconds, so a slow MySQL can answer it too. A row that is locked for a moment, for example while the server notes that its email went out, is asked about again. While MySQL is away, this visitor waits the full 5 seconds again. Only the answer to these questions counts and never an older one, because staff can delete a sign off meanwhile. While it is still not known, the tap is not saved and gets the same answer. When the first one is not saved, the tap is saved.
- When the first one is saved, every tap of the same visitor with the same words gets the thank you page and the visitor number of the first one, until 15 minutes after the server found it (that can be half an hour after the first try, or later while MySQL cannot be asked), also two taps at the same moment. The first of these thank yous sends the email, so it goes out once. Other words, for example another pledge, are a sign off of their own, so nobody is thanked for words that are not saved; with the normal limit of 1 a day for each email that visitor reads "try again tomorrow". A photo that the visitor took out or added before the second tap counts as other words too, and the saved sign off then still has the photo of the first try until staff delete it. With an email and a name another photo is not noticed: the page saves the raw photo again under a new name at every tap, so a new name does not mean a new photo. When a visitor goes back and takes another photo before the second tap, the record keeps the photo of the first try, and the thank you email has that one too. Before the email goes out the server reads the record: when it says that staff have sent the email already, no second one is sent. When staff are sending it at that moment from the same server, it waits for the end of that, and sends one only when nothing confirmed theirs. An email of staff that MySQL could not write down counts for 2 minutes on that server. When the record cannot be read, the server asks three more times (after 20 seconds to a minute in all), and then the sheet says that nothing confirmed the email, so that staff can send it. The other way round, "Send the email" is refused on the same server until the email of the second tap has ended, and for 2 minutes more when it went out. The sheet of the sign off shows staff what is known about the email.
- The same visitor means the same email and name (capitals and spaces around them do not count). When one of them is missing, the raw photo decides: the page saves it again at every tap, under a new name but with the same content. That makes four cases:
  - Email and name: a tap with the same words gets the thank you page of the first one. Two people who type the same email, the same name and the same answers within this time are taken for one, and only the first one is saved.
  - A photo, and the name or the email is missing: the same picture is the same visitor, who gets the thank you page of the first one. Two people who send the very same picture with the same answers are taken for one. The form asks for a new photo from the camera, so that needs a phone or tablet whose browser offers stored pictures too. Another picture is somebody else, or the same visitor who took a new one, so it is a sign off of its own and the daily limit counts as always.
  - An email, but no name and no photo: the second tap can come from the same visitor or from somebody else with the same email, for example a family. It is not saved, and nobody is thanked for it. The visitor reads "This email address and these answers are saved already. If you sent them, you are done. If somebody else did, go back, use your own email address and submit again." (status 409). The email about the saved one goes out once, to that address.
  - No email and no photo: nothing is remembered. Two visitors on one tablet can have the same name, or none, and tap the same choices, and the second one would be thanked without being saved. The price is a double: somebody whose first try was saved after all and who taps again is saved twice.
- For this only hashes made with a key of this start, the visitor number, the id of the feedback and its timing row are kept, in memory. An entry ends when the first one is found not saved, when the looking ends (after about 15 minutes, or later while MySQL still holds the row), or 15 minutes after it was found saved. Each entry needs a save that nobody could check for 5 seconds, and the saves go one at a time, so there are about 400 at most, less than 2 MB. The looking takes longer when many are open and MySQL answers none of them, because the questions wait for each other: in a test of an hour in which every commit broke and no question got an answer, there were about 540 entries, still less than 2 MB, and the longest was looked for more than 2 hours.
- What this cannot do: a server that is started again forgets it, and the server on port 3000 and the one on port 3003 do not know of each other. Then only the daily limit stops a second tap, so with the limit switched off it is saved a second time. The same goes for a tap after the 15 minutes, and for two taps at the same moment when the first try was not saved. And while the end of a save is not known it is not counted, so the next visitor can get the same visitor number.
- Before 26 Dec 2026 a fault while remembering the device for the passport came out as "please try again" for a sign off that was saved. The walls were not told, no email went out, and a second try was refused by the daily limit or, with a higher limit, saved twice. A row of that time whose save lost its connection reads as not saved, because nothing in it says that the end of the save is not known.
- The database had confirmed the save, but the answer got lost on its way to the tablet, for example because the Wi-Fi was gone for a moment (29 Dec 2026). The page then shows an error, and the visitor taps Submit again. This second tap gets the answer of the first one: the same visitor number, badge and leaf. There is still one sign off and one email.
  - The page makes a random mark for each stay on the last check (`newMark()` in nextVisitor.js) and sends it with the sign off as `signOffMark`. Nothing of the sign off can be changed on that page, so the same mark means the same sign off, also without a name or an email. The server compares the email, the name and the words all the same.
  - Somebody else with the same email has another mark, and the daily limit stops that sign off as before. The same goes for a visitor who goes Back and comes to the last check again, for a page that was loaded again, and for a page from before this change: they read "try again tomorrow", although the first sign off is saved.
  - Before it says "saved" the server reads whether the record is still there. When staff deleted it, the second tap is saved. When the record cannot be read, the visitor reads "The kiosk could not check whether your feedback was saved".
  - For this the server keeps the mark, a hash of the words, the visitor number, the id of the feedback and its timing row, in memory, for 15 minutes and for the newest 1000 sign offs at most. The mark is written nowhere. A server that is started again has forgotten it, and the server on port 3000 and the one on port 3003 do not know of each other.
  - The second tap has no row of its own in the live twin. The row of the first one stays.
- In every other case the server does not recognise a second try of the same sign off. Only the daily limit stops it, and that counts emails, not tries.
<!-- <Jun Kai end> -->

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| POST | `/api/feedback/feedback/:id/retry-email` | backend/features/feedback/routes.js |
| POST | `/api/feedback/save-photo` | backend/features/feedback/routes.js |
| POST | `/api/feedback/save-processed-photo` | backend/features/feedback/routes.js |
| POST | `/api/feedback/submit-feedback` | backend/features/feedback/routes.js |
| GET | `/api/feedback/visitor-count` | backend/features/feedback/routes.js |
| POST | `/api/feedback/visitor-passport` | backend/features/feedback/routes.js |
| GET | `/feedback` | backend/kioskServer.js |

**Task-sheet items for this feature**

- Face detection must block the photo when no face is in front (already the case; supervisor confirmed the task-sheet wording was inverted).
- RP photo props and a more interactive RP bear.
- Pledge required, feedback skippable; admin-editable titles and button names. (skip pledged removed, skip feedback added)
- Display is 7 m by 2 m.
- Application able to remotely monitor tablet battery status (not built yet; a web page can only read the battery through navigator.getBattery, which needs HTTPS and Android Chrome).

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Fixed 26 Dec 2026: the next visitor could submit the previous visitor's rating, because hidden inputs survive form.reset().
- Fixed 26 Dec 2026: after a successful submit the kiosk never went back to the start by itself.
- Fixed 26 Dec 2026: the upload page kept the previous visitor's photo preview and an enabled Continue button.
- Fixed 26 Dec 2026: the frame on the screen was the one of the previous visitor, and another one was saved.
- The on-screen keepsake shows the raw unframed capture because processedPhoto is nulled before the thank-you page (old 3880, 5146).
- Fixed 26 Dec 2026: an empty list of photo formats refused every upload from a phone, and an emptied text left the place on the page empty. The server answers with a usable list and with the built in text now, see "Settings that would stop visitors" in [parameters.md](parameters.md). The page itself (config.js, language.js) still shows whatever the server sends.
- The photoRequired rule does not make a photo required: the page always offers to go on without one, and the server accepts photoSkipped (validationRules.js). It only matters while taking photos is switched off for the device: with the rule on, the button for a photo shows a message, with the rule off it goes on without a photo (startPhotoFlow in submit.js). The server follows the rule too, and only for a request that has no photo and does not say that it was skipped. The Photo step of Kiosk Settings says so.
- Fixed 26 Dec 2026: returning to the start page waited for the form-ui settings, so the kiosk was blank when they did not come.
- Fixed 26 Dec 2026: Back while the camera opened left the camera on.
- Fixed 26 Dec 2026: the capture countdown went on after its page was left and took a photo.
- Android tablets are classified as "mobile", so the in-page camera, filters and boomerang are unreachable on the real hardware and the upload input opens the rear camera (old 2066; html 774).
- "View Pledgeboards" on tablets redirects back to /feedback (server.js 150 gate).
- Fixed 26 Dec 2026: the thank-you page always said the photo was emailed, also without a photo.
- Overlay load failure silently produces an unframed keepsake; schema.sql seeds a wrong Tech mobile overlay path (old 4502; schema 289).
- face-api script and model come from the internet; offline, every capture and upload fails with a camera error (old 1170, 3655).
- Upload size is checked on the JPEG file but the server checks the re-encoded PNG (old 3331; routes 466).
- Fixed 26 Dec 2026: one failed questions fetch disabled the feedback step until a reload.
- On a phone (390 wide) the bear stands on the right half of Submit on the last check, so a tap in the middle of the button does nothing (seen 26 Dec 2026).
- The upload page always says "Upload a photo to run face detection.", also while it checks and after a photo is accepted: photo.js gives updateFaceDetectionStatus() the element, and it wants the id.
- After the first return to the start page the capture button says "Capture Photo" in English in every language.
- A thank you page that goes back by itself shows "Session timed out. Please start again.", although the sign off is saved.
- form-ui background overrides the parameters background on every return to landing (old 5846).
- Idle warning and timeout toast appear on the landing page itself (old 2165).
- confirmStyle writes its error to an alert on a hidden page (old 4590).
- "N questions answered" counts unanswered questions (old 4629).
- No touch-reachable language switcher in the shipped configuration (html 147).
- With pledge disabled, Back from the photo-choice page returns to the disabled pledge page (old 5783).
- Lost and Found is unreachable: both openers are inside HTML comments (html 155, 944).
- MediaPipe and face-api load from CDNs: keep local copies for the day the centre has no internet.
- overlaySettings, photoSettings.maxPhotoFileSize and photoSettings.supportedFormats are in the settings file but read by nothing. Kiosk Settings has no fields for the size and type limits among them any more (the Upload limits card is gone); a save sends them back unchanged. What counts: validationRules.maxPhotoFileSizeMb and allowedPhotoFormats for a photo, and the fixed limit of the overlay upload (PNG or GIF, 10 MB, backend/features/admin/routes.js).
- Fixed: submit-feedback answered "success" before anything was saved. It now answers after the save, and a failed save gives an error.
- Fixed 26 Dec 2026: with "Photo thank you email" off the photo still went out. What each pair of the two email switches does is in [email.md](email.md).
- Fixed: device and theme went unsanitised into saved filenames, and a userName that is not text gave status 500.
- Fixed 26 Dec 2026: the School Impact Report measured against PULSE_CAMPAIGN_GOAL and not against the goal in Kiosk Settings, see [archive.md](archive.md).
- Fixed 23 Dec 2026: three open routes that no page used are removed. /email-status made the kiosk log in at the mail provider on every call, /languages/languages.json served a file that does not exist, and /test-db never answered. A failed save of a sign off or a lost and found report, and a failed list of overlays, are answered with a fixed sentence; the error itself, with the folder or the address of the database, is only printed on the server. /save-photo and /save-processed-photo no longer answer with the folder of the saved file on the server.
- Fixed 23 Dec 2026: both servers read at most 1 MB of JSON for a request, and 50 MB only for the routes that get pictures as text (save-photo, save-processed-photo, lost-found and the tree pictures of the admin page). A page that starts sending pictures inside its JSON needs its route in the list of backend/core/bodyLimit.js. A body that cannot be read is answered with a short JSON text; before, the answer was a page that showed folders of the server.
- Fixed 26 Nov 2026: POST /send-email, /test-email and /feedback/:id/retry-email need an admin sign-in, a photo name with a folder part is ignored, and an empty photo name no longer marks every row as sent. The pages use only the last one, for "Send the email again" on the journey of a sign off (see [maintenance.md](maintenance.md)).
- Visitors are told the email is on its way before the transporter is known to work. What became of the email is recorded with the journey of the sign off (see [maintenance.md](maintenance.md)).
- Every new sign off is saved as `longterm`: the page sends that value and the server sets it again, whatever the request says. Nothing removes such a sign off by itself, because the automatic runs of the Visitor Data Archive are off until an admin switches them on (see [archive.md](archive.md)). temporaryRetentionDays only counts for older sign offs that were saved as temporary. The texts about a number of days belong to the consent screen, which visitors no longer see.
- Required questions are enforced client-side only (validationRules never checks answers).
- Unmatched data URLs are decoded as garbage and saved as .png (282-298); allowedPhotoFormats is never enforced server-side.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
