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

// GET /api/admin/dashboard/layout  this admin's widgets in their order, and every widget there is to choose from
router.get('/layout', auth.requireAuth, (req, res) => {
    res.set('Cache-Control', 'no-store');
    res.json({
        success: true,
        layout: layout.layoutFor(userKey(req)),
        standard: catalogue.STANDARD,
        maxItems: layout.MAX_ITEMS,
        catalogue: { sizes: catalogue.SIZES, ranges: catalogue.RANGES, groups: catalogue.GROUPS, types: catalogue.TYPES }
    });
});

// PUT /api/admin/dashboard/layout  { layout: [{ type, size, range }, ...] }  answers with the layout as it was saved
router.put('/layout', auth.requireAuth, (req, res) => {
    try {
        const saved = layout.save(userKey(req), (req.body || {}).layout);
        if (!saved) return res.status(400).json({ success: false, error: `layout must be a list of at most ${layout.MAX_ITEMS} widgets` });
        res.json({ success: true, layout: saved });
    } catch (error) {
        console.error('❌ Could not save the dashboard layout:', error);
        res.status(500).json({ success: false, error: 'Could not save your dashboard' });
    }
});

module.exports = router;
// <Jun Kai end>
