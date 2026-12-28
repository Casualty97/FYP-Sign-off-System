# Kiosk parameters (shared settings)

**Owner:** Role 1, Zihan and Role 3, Jun Kai

**Where the code is**

- backend/features/parameters/store.js (defaults and backend/data/parametersConfig.json)
- parameters routes still inside backend/features/admin/routes.js; public GET /api/parameters in server.js
- frontend/admin/js/parameters.js; read by frontend/feedback/js/config.js and tree.js

**What it does**

One JSON file with the consent and pledge wording, validation rules, feature flags, photo settings, archive settings, tree parameters and email texts. The admin form edits it; the kiosk and tree read it.

A settings file that is cut off or damaged (backend/core/settingsFile.js, 23 Dec 2026). A save writes a second file first and then swaps it in, so a power cut or a full disk leaves the old settings in place. When the file cannot be read, a server that read it before goes on with the settings it read last, and a server that starts while the file is damaged runs on the built in settings, because it knows no others. The log names the file once, and the next save first copies the damaged file next to it (parametersConfig.damaged-20261223-042015.json; the newest 3 are kept). System Health names the file until it is saved again, and for 7 days after a copy was made. To put old settings back, look them up in the copy and enter them again. A file that another program holds open is not damaged: the settings read last (after a restart: the built in ones) are used until it opens again, and a save is refused after at most about a third of a second. That goes for every program that has the file open, also one that lets others write into it, because Windows cannot swap in the new file then. A page opened in that time shows those settings too. Once the file opens again, Save on that page saves nothing: it loads the real settings first, and Tree Settings loads the whole admin page again. The first save after such a time also copies the good file (parametersConfig.good-20261223-042015.json). A file that is gone after the server had seen it, also a broken one, is told on System Health too, until the settings are saved again or the server restarts. At a restart the built in file is copied in its place, and one warning line in the log names the file and says what to check. A new kiosk gets no such line: it is only written when the kiosk settings, the start screen text or the pledge topics file was already there an hour before the server started. Each of the two servers only knows what it read itself: when a file breaks before the kiosk server has read the last save, that server goes on with the settings from before that save. A file that is set to read only is never saved over. A switch only counts when the file holds true or false. Anything else, such as the word "false" in quotes, is never read as on or off: that one value is the one read last (after a restart: the built in one), the rest of the file counts as it was saved, and the note names the place of the value (24 Dec 2026). A save that would write such a value is refused. A setting that is not in the file at all counts as saved before that setting existed, so it gets the built in value without a note, and in the detection settings a number outside the limits is cut to the nearest limit. A page that saves only some settings of a file writes all the others again too. While those would be built in values that nobody chose, because the server never read a good file, such a save is refused and nothing is written: the wall layout, Tree Settings and the pictures (409, the answer names Kiosk Settings as the page to save first), and a switch on the AI Settings page (it names Detection settings). Kiosk Settings and Detection settings save everything they show while the file is damaged, so they still work and make the file good again. "All AI off" always works. While the number of days cannot be read, the clean up for "Temporary retention (days)" deletes nothing, and the note says so. The settings of the Visitor Data Archive (visitor-archive-settings.json), the detection settings (aiops-settings.json), the time before an admin is signed out (sign-in-settings.json), the hardware settings (hardware-settings.json) and the minutes until a tablet counts as offline (health-settings.json) work the same way, and there a number or a choice that cannot be used counts as such a value too. The mail account (emailConfig.json), the badge emails (badgeEmailTemplates.json), the start screen text (form-ui.json) and the pledge topics (pledge-topics.json, read by pledgeboard/topics.js for the pledge pages and the school report) are saved the same way, but while one of them cannot be read the built in ones are used, also by a server that read it before. Kiosk Settings, Tree Settings, Badge Emails, Start Screen Text, Feedback QR Code, Visitor Data Archive, Detection settings and the Sign-in card of User Management show a note while their file cannot be used. It names the file and says whether the settings read last or the built in ones are in use, and those pages say why a save was refused. A save makes the file good again: Visitor Data Archive, Detection settings and the Sign-in card offer it without a change while their file is broken. The buttons that save one tree setting or one picture say only that the save failed when the file cannot be written, and the editor of the wall layout never shows the reason. No admin page saves the pledge topics, so for that file System Health says to ask the person who looks after the kiosk. The operating hours have no built in values to fall back on: docs/features/serverControl.md says what happens while their files cannot be read.

A lost kiosk settings file deletes and moves nothing (28 Dec 2026). When backend/core/paths.js copies the built in file to a place where no file is, it writes a note beside it, parametersConfig.json.copied: when, the SHA-256 of the copy, and whether the kiosk ran before. While the file is still that copy and the kiosk ran before, its 7 days and 3 months are values that nobody chose. Then:

- the clean up of temporary sign offs deletes no photo and no email,
- Run archive update now and Auto archive move no feedback,
- System Health and Kiosk Settings say that the file was lost, and a save of only a part is refused.

To put it right, put the file back from a backup, or check every setting on Kiosk Settings and save there. A save on such a page first asks with the two times that delete or move something by themselves. When the whole data folder was lost, no file tells that the kiosk ran before. Then a sign off that is older than the copy tells it. On a new kiosk nothing waits.

"Temporary retention (days)" is sent as it was typed. A 0, an empty box or a number over 365 is refused with the reason. Before, a 0 or an empty box was saved as 7.

**Auto archive** (28 Dec 2026)

- "Keep the latest active feedback" keeps that many of the newest feedback, however old they are. All the others move, also young ones, so the number of months does not count then. With 0 only the age counts.
- Run archive update now asks the server first (GET `/api/admin/archive/update-status`) and says how many move and how many stay. The answer Yes sends the rule that was shown: when another admin saved other times meanwhile, nothing moves (409).
- No button brings a feedback back from Archived Feedback. The window says so.

**Two admins on this page** (26 Dec 2026)

Save sends only the settings that were changed on the page (`changedParameters` in parameters.js), each with the value it had when the page was opened. What somebody else saved in between stays, and the page shows it after the save. When both changed the same setting, nothing is saved yet: a window names the setting in the words of the page and asks which value to keep (`takeSavedParameters`). "Go back" saves nothing and leaves the typed values on the page. A third admin who saves while that window is open is noticed too, and the question comes again. The rule for all pages is in docs/features/admin.md.

**Settings that would stop visitors** (backend/features/parameters/visitorPage.js, 26 Dec 2026)

A save with one of these is refused with a sentence that says why, and nothing is saved. In a settings file that holds one already it counts as a value that cannot be used, like a switch that is neither true nor false (see above): the value read last or the built in one takes its place for the kiosk, for the server and on the Kiosk Settings page, the page and System Health name it, and a copy of the file is kept at the next save.

| Setting | Refused when |
|---|---|
| Allowed photo formats (step 6) | none of jpg, jpeg, png and webp is in the list |
| Max photo file size (step 6) | it is below 5 MB. A photo in its frame, as the page makes it, had up to 4.2 MB in a test with a grainy picture. An empty box or 0 means 5 MB |
| Name length (step 3) | the shortest name allowed is above 2 characters, because many names have two letters (Li, Ng), or it is longer than the longest one |
| Pledge length (step 5) | one of the listed pledges is shorter or longer than the rule allows, because a visitor who chooses it could not finish |

A list of pledges without a pledge in it (only by hand in the file) is replaced by the built in list. The pattern for email addresses is not checked: it has no box on the page either.

A text of the visitor screens that is left empty is not refused: the kiosk shows its own text again, the one the empty box shows in grey. Only the thank you message may stay empty when there is a subtitle, because the page takes the subtitle then.

**Settings that are saved and that nothing uses** (checked on 26 Dec 2026)

- On the Kiosk Settings page, with a line there that says so: the GIF overlay speed, the pledge examples, and the cycle (cadence in the file) and the pledge examples of a campaign.
- The thank you message and the subtitle are put on the thank you screen, but after a sign off the page writes the earned badge in their place at once (setupBadgeReward in navigation.js), so visitors do not see them. The page says so too.
- Only in the file: featureFlags.pledgeEnabled, validationRules.pledgeRequired, photoSettings.maxPhotoFileSize and supportedFormats, and overlaySettings.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/parameters` | backend/features/admin/routes.js |
| PUT | `/api/admin/parameters` | backend/features/admin/routes.js |
| GET | `/api/admin/parameters/:category` | backend/features/admin/routes.js |
| PUT | `/api/admin/parameters/:category` | backend/features/admin/routes.js |
| POST | `/api/admin/parameters/reset` | backend/features/admin/routes.js |
| GET | `/api/parameters` | backend/kioskServer.js |

**Task-sheet items for this feature**

- Hide the email-pattern setting from the admin page.
- Editable pledge and feedback titles and button names.

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Fixed 23 Dec 2026: the uploads for the feedback background, the leaf, the VIP leaf and the tree background store the picture with the ending of its checked type (.png, .jpg or .webp). Before, they kept the ending of the file's own name, so a web page sent as a picture was served from the kiosk's own address. The fields "Feedback background CSS" and "Digital tree background path" take at most 2000 characters: a whole picture pasted there as text would make every later save larger than the 1 MB that the server reads.
- A picture that could not be written (such as a full disk), or whose setting could not be saved, does not stay in its folder. Staff read why in words, and an empty file from before is in no list (backend/features/admin/pictureUpload.js).
- getNumberValue turns an empty box into 0 (parameters.js 529): the form should keep the previous value or the default instead.
- Fixed 23 Dec 2026: the settings files were written straight over the old file, and a damaged parametersConfig.json was replaced by the defaults on the next save without a word (same in email/configStore.js, templateStore.js, the form texts and the pledge topics). Still written the old way: assets/store.js and analysis/cacheStore.js.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
