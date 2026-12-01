# Feedback form text and layout

**Owner:** Role 1, Zihan

**Where the code is**

- routes inside backend/features/admin/routes.js and backend/features/feedback/routes.js (/form-ui); file backend/data/form-ui.json
- frontend/admin/js/formUi.js; applied by frontend/feedback/js/config.js

**What it does**

Landing title, subtitle, background and whether the landing QR shows.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/form-ui` | backend/features/admin/routes.js |
| PUT | `/api/admin/form-ui` | backend/features/admin/routes.js |
| GET | `/api/feedback/form-ui` | backend/features/feedback/routes.js |

**Notes**

- Title and subtitle (1 Dec 2026). The kiosk's language code writes the standard text of the language 100 ms after
  the page loads and at every language change. That used to wipe the saved title and subtitle, so they never showed
  on the kiosk. config.js now keeps them (`startScreenText`) and `applyParameterOverrides()` puts them back each
  time. Like the other admin texts they show while the kiosk is in English; the other languages keep their
  translation. An empty title or subtitle shows the kiosk's own text.
- The preview on the admin page (1 Dec 2026). Kiosk Settings (step 1), Start Screen Text and Feedback QR Code show
  the real kiosk page, small (frontend/admin/js/kioskPreview.js), in place of three sketches that no longer matched
  the page. The page is loaded as `/feedback/?preview=1` in a frame as large as the admin's browser window, which is
  then shrunk to the width of its card. So the picture is what the kiosk address shows on that device, with the QR
  code beside the text when it is on. Only inside a frame with `?preview=1` the page counts as a preview
  (`isKioskPreview()` in config.js): it sends no heartbeat, does not ask whether the kiosk is open and has no idle
  reset. A tablet that opens that address is not inside a frame, so it stays a normal kiosk. Values that are not
  saved yet (title, subtitle, the QR switch, the sizes and positions of Kiosk Settings step 1) are handed to the page
  with `showKioskPreviewDraft()`. The frame is emptied when its admin page or step is left. A click on a preview
  (or Enter) opens the whole page full size in a window with the same unsaved values; it scrolls with the mouse
  wheel, by dragging or with the arrow keys, and the X, Esc or a click beside the window closes it.
  Tests: tests/unit/kioskStartScreen.test.js.

**Task-sheet items for this feature**

- Editable pledge and feedback titles and main button names.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
