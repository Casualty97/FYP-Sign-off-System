# VIP visitors

**Owner:** shared

**Where the code is**

- routes inside backend/features/admin/routes.js; table vip_management
- frontend/admin/js/vips.js; gold leaves in frontend/tree/tree.js

**What it does**

Names on this list get a gold leaf on the tree. The Visitor Data Archive never archives these leaves, so they stay on the tree with their names (see "The leaves of names on the VIP list are never archived" in [archive.md](archive.md)). A leaf that is gold only because of the VIP tablet (below) is archived like any other.

**Routes** (from tests/contracts/routes.snapshot.txt)

| Method | Path | Registered in |
|---|---|---|
| GET | `/api/admin/vips` | backend/features/admin/routes.js |
| POST | `/api/admin/vips` | backend/features/admin/routes.js |
| DELETE | `/api/admin/vips/:name` | backend/features/admin/routes.js |

**Where the VIP list is** (26 Nov 2026, Jun Kai)

- The VIP list is a card on the Tree Leaves page (VIP B), for a System Admin only. The sidebar has no VIPs link any more: it only opened Tree Leaves, so it showed the same page twice. A System Admin who searches the sidebar for VIP finds Tree Leaves, marked "Has: VIPs" (`data-also` on the link, sidebar.js). An old call to showPage('vip') still opens Tree Leaves with the card in view (vips.js loadVipManagementData).
- The list and the tree compare names in two ways. The list (its unique key) takes "Renée Lim" and "Renee Lim" for one name, the tree goes by the exact letters, only capitals do not matter. So Make VIP or Add VIP with another spelling than the one on the list does not turn a leaf golden: the answer of the server names the spelling that is on the list (`existing`), the page says that the leaf stays green and offers to change the list to the new spelling. Add VIP also says when no leaf shows the name, and which leaf is close to it.

---
Generated from the route snapshot plus hand-written notes on 2026-10-31. Update this page when you change the feature.

## VIP tablet

A System Admin can enter one address under **Kiosk Settings → Pledge → VIP tablet IP address**.
Use the device address shown in **System Health → Tablets**. Leave the field blank to disable it.
The server compares the configured IP to the direct connection's address and stores a VIP marker
on matching submissions. Changing the setting affects future submissions. The existing VIP name
list works independently.

Use a reserved address for the production tablet. IP matching controls leaf colour only.
Device-marked submissions follow the normal archiving and deletion rules. Kept leaves retain
their gold colour.

<!-- <Jun Kai start> -->
The address does one more thing: the VIP tablet may use more than half of the visitor emails of a day
(see "The share of one device" in [email.md](email.md)).
<!-- <Jun Kai end> -->
