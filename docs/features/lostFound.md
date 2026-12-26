# Lost and found

**Owner:** shared

**Where the code is**

- backend/features/lostFound/store.js, backend/features/lostFound/contact.js (the encrypted contact); routes inside backend/features/admin/routes.js and backend/features/feedback/routes.js
- frontend/feedback/js/lostFound.js, frontend/admin/js/lostFound.js

**What it does**

Visitors report a lost item from the kiosk (with a photo); admins list, export and update the reports. Reports older than the keep period (12 months by default, set on the Visitor Data Archive page, optionally only resolved ones) are saved to the archive zip with their item photos, contact details encrypted, and then deleted (docs/features/archive.md).

The list holds every report that is not resolved, whatever its age, and the newest 500 resolved ones (`RESOLVED_LISTED` in store.js). When older resolved ones are left out, the line under the table says how many, and that the search does not look in them. The numbers on the status chips are the listed reports and the older resolved ones that the database counted. With a search typed they count the listed reports only. Export CSV holds every report. Until 26 Dec 2026 the list, the CSV file and the numbers stopped at the newest 500 reports without a word, so an old report that was still open disappeared behind newer resolved ones. With 5,000 open reports the page takes about 2 seconds to draw the list. With 5,000 reports of which 40 are open it draws 540 rows and stays quick.

A status only moves from the one that the page shows (26 Dec 2026): `PATCH .../:id/status` takes `{ status, from }` and changes nothing when the report has another status by now. The page then says what it is now, who marked it and when, and loads the list again. The name comes from the Audit Logs, so it is left out while that row is not written yet. A resolved report has the link Open again, which makes it reviewed and leaves the row REOPEN_LOST_FOUND_REPORT in the Audit Logs. The open reports stand above the resolved ones, the newest on top. The search looks in the code, the item, the place and the details, and in a contact only after it was decrypted on that page.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/lost-found-reports` | backend/features/admin/routes.js |
| PATCH | `/api/admin/lost-found-reports/:id/status` | backend/features/admin/routes.js |
| POST | `/api/admin/lost-found-reports/:id/contact` | backend/features/admin/routes.js |
| POST | `/api/admin/lost-found-reports/export.csv` | backend/features/admin/routes.js |
| POST | `/api/feedback/lost-found` | backend/features/feedback/routes.js |

**The contact is encrypted** (26 Nov 2026, Jun Kai)

- New reports store the contact like visitor emails: `auth.encryptEmail` (AES-256-GCM, the same ENCRYPTION_KEY) into `contact_info_encrypted` (migration 010); `contact_info` stays empty.
- The admin list never sends a contact, only `has_contact`. A System Admin sees it after typing their password again (`POST .../:id/contact`, audit VIEW_LOST_FOUND_CONTACT). The CSV export is a POST with the password and holds the decrypted contacts (audit DOWNLOAD_LOST_FOUND_CSV).
- The staff email about a new report has neither the contact nor the photo (26 Dec 2026). It names the tracking code, the item, the place and the details, says whether there is a photo, and leads to the Lost & Found page with the full address of the main server. Both servers pick that address in the same way (core/pcAddress.js). The page asks for a sign in, and the link works on the network of the kiosk. The details are the visitor's own words, so a contact typed there is in the email.
- The visitor archive copies the encrypted value as it is.
- Reports saved before the change: after a backup and `npm run db:migrate`, run `npm run lostfound:encrypt-contacts` (a dry run that names the database and counts the rows), then `npm run lostfound:encrypt-contacts -- --apply`. On a PC set up with the installer (no npm there), in `C:\RPXperienceKiosk\app`: `runtime\node\node.exe database\encrypt-lostfound-contacts.js`, then the same with `--apply` (the installer keeps backups in `C:\RPXperienceKiosk\data\backups`). Until then old reports are shown through the same password check.

**Known issues (from the October 2026 review, line numbers refer to the layout before the restructure where noted)**

- Fixed 26 Dec 2026: the link to the photo in the staff email had no server in it, so it led nowhere.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.
