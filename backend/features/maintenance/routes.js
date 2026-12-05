// Owner: Role 3, Jun Kai.
// Maintenance & Diagnostics API, mounted at /api/admin/maintenance (session required): the visitor path check's state
// for the header dot, the page overview with the last 24 hours, and Check now.
// <Jun Kai start>
const express = require('express');
const auth = require('../../core/auth');
const requestLimit = require('../../core/requestLimit');
const runner = require('./runner');
const checksLog = require('./checksLog');

const router = express.Router();

// GET /api/admin/maintenance/status  ok, warn, down or unknown, the last run and when the next one is due
router.get('/status', auth.requireAuth, (req, res) => {
    res.json({ success: true, status: runner.status() });
});

// GET /api/admin/maintenance/overview  the status plus the steps, the last 24 hours in half-hour blocks, and the
// checks of the past 7 days (week is null while the database cannot answer, so the page shows no made-up number)
router.get('/overview', auth.requireAuth, async (req, res) => {
    const week = await checksLog.week().catch(() => null);
    res.json({ success: true, overview: { ...runner.overview(), week } });
});

// POST /api/admin/maintenance/check-now  one run now (a run already going is joined, not started again)
router.post('/check-now', auth.requireAuth, requestLimit.manualChecks, async (req, res) => {
    if (!runner.isStarted()) return res.status(503).json({ success: false, error: 'The visitor path check has not started yet. Try again in a minute.' });
    const run = await runner.runNow({ trigger: 'button', by: req.session.user.username });
    if (!run) return res.status(500).json({ success: false, error: 'The check could not run. Try again.' });
    res.json({ success: true, run, status: runner.status() });
});

module.exports = router;
// <Jun Kai end>
