// Owner: Role 3, Jun Kai.
// The Dashboard board API, mounted at /api/admin/dashboard (session required). The numbers inside the widgets come
// from the routes the Dashboard used before (backend/features/admin/routes.js).
// <Jun Kai start>
const express = require('express');
const auth = require('../../core/auth');
const catalogue = require('./catalogue');
const layout = require('./layout');

const router = express.Router();

const userKey = (req) => (req.session && req.session.user && req.session.user.id) || 'anonymous';
const roleOf = (req) => (req.session && req.session.user && req.session.user.role) || '';

// GET /api/admin/dashboard/layout  this admin's widgets in their order, and every widget their role may choose from
router.get('/layout', auth.requireAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    const role = roleOf(req);
    res.json({
        success: true,
        layout: layout.layoutFor(userKey(req), role),
        standard: layout.standardFor(role),
        maxItems: layout.MAX_ITEMS,
        catalogue: { sizes: catalogue.SIZES, ranges: catalogue.RANGES, groups: catalogue.GROUPS, types: layout.typesFor(role) }
    });
});

// PUT /api/admin/dashboard/layout  { layout: [{ type, size, range }, ...] }  answers with the layout as it was saved,
// without the widgets this role may not have
router.put('/layout', auth.requireAuth, (req, res) => {
    try {
        const saved = layout.save(userKey(req), (req.body || {}).layout, roleOf(req));
        if (!saved) return res.status(400).json({ success: false, error: `layout must be a list of at most ${layout.MAX_ITEMS} widgets` });
        res.json({ success: true, layout: saved });
    } catch (error) {
        console.error('❌ Could not save the dashboard layout:', error);
        res.status(500).json({ success: false, error: 'Could not save your dashboard' });
    }
});

module.exports = router;
// <Jun Kai end>
