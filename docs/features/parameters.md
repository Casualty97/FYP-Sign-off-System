# Kiosk parameters (shared settings)

**Owner:** Role 1, Zihan and Role 3, Jun Kai

**Where the code is**

- backend/features/parameters/store.js (defaults and backend/data/parametersConfig.json)
- parameters routes still inside backend/features/admin/routes.js; public GET /api/parameters in server.js
- frontend/admin/js/parameters.js; read by frontend/feedback/js/config.js and tree.js

**What it does**

One JSON file with the consent and pledge wording, validation rules, feature flags, photo settings, archive settings, tree parameters and email texts. The admin form edits it; the kiosk and tree read it.

A settings file that is cut off or damaged (backend/core/settingsFile.js, 23 Dec 2026). A save writes a second file first and then swaps it in, so a power cut or a full disk leaves the old settings in place. When the file cannot be read, the kiosk runs on its built in settings, the log names the file once, and the next save first copies the damaged file next to it (parametersConfig.damaged-20261223-042015.json; the newest 3 are kept). System Health names the file until it is saved again, and for 7 days after a copy was made. To put old settings back, look them up in the copy and enter them again. A file that another program holds open is not damaged: the built in settings are used until it opens again, and a save is refused after at most about a third of a second. That goes for every program that has the file open, also one that lets others write into it, because Windows cannot swap in the new file then. A page opened in that time shows the built in settings. Once the file opens again, Save on that page saves nothing: it loads the real settings first, and Tree Settings loads the whole admin page again. The first save after such a time also copies the good file (parametersConfig.good-20261223-042015.json). A file that is gone after the server had read it is told on System Health too, until the settings are saved again or the server restarts. A file that is set to read only is never saved over. The mail account (emailConfig.json), the badge emails (badgeEmailTemplates.json), the start screen text (form-ui.json) and the pledge topics (pledge-topics.json, read by pledgeboard/topics.js for the pledge pages and the school report) work the same way. Kiosk Settings, Start Screen Text and Feedback QR Code show a note while the built in settings are in use, and say why a save was refused. The buttons that save one tree setting or one picture still only say that the save failed. No admin page saves the pledge topics, so for that file System Health says to ask the person who looks after the kiosk.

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
- getNumberValue turns an empty box into 0, and blank text fields are saved as "" (store.js 217; parameters.js 529): the form should keep the previous value or the default instead.
- Fixed 23 Dec 2026: the settings files were written straight over the old file, and a damaged parametersConfig.json was replaced by the defaults on the next save without a word (same in email/configStore.js, templateStore.js, the form texts and the pledge topics). Still written the old way: assets/store.js and analysis/cacheStore.js.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
