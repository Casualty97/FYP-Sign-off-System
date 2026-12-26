// Owner: Role 3, Jun Kai.
// Admin health API, mounted at /api/admin/health (session required).
const express = require('express');
const auth = require('../../core/auth');
const checks = require('./checks');
// <Jun Kai start>
const layout = require('./layout');
const tabletNames = require('./tabletNames');
const history = require('./history');
const db = require('../../core/db');
const healthSettings = require('./settings');
const defaultPassword = require('../../core/defaultPassword');
const { logAudit } = require('../../core/audit');
const settingsFile = require('../../core/settingsFile');
const requestLimit = require('../../core/requestLimit');
// <Jun Kai end>

const router = express.Router();

// <Jun Kai start>
const userKey = (req) => (req.session && req.session.user && req.session.user.id) || 'anonymous';

// GET /api/admin/health[?refresh=email][&all=1]  the checks this admin shows (all=1: every check, for scripts);
// refresh=email re-runs the (cached) SMTP login test
router.get('/', auth.requireAuth, requestLimit.emailRefreshes, async (req, res) => {
    try {
        const hidden = layout.hiddenFor(userKey(req));
        if (req.query.only === 'tablets') {
            res.set('Cache-Control', 'no-store');
            const tablets = hidden.includes('tablets') ? null : await checks.checkTablets();
            return res.json({ success: true, tablets });
        }
        const health = await checks.runAll({ refreshEmail: req.query.refresh === 'email' && !req.emailRefreshLimited, skip: req.query.all === '1' ? [] : hidden });
        // a System Admin only: the line says that a password everyone can read opens the first admin account
        if (req.session.user.role === 'system_admin') health.checks = await defaultPassword.withLine(health.checks);
        // Check now asked too often (requestLimit.emailRefreshes): the email result is the kept one, and the card says why
        if (req.emailRefreshLimited) health.checks = health.checks.map((c) => (c.key === 'email' ? { ...c, limited: true } : c));
        // damaged settings files are told beside the checks, not as one: the background checks and the incidents do not use them
        res.json({ success: true, health: { ...health, hidden, settingsFiles: settingsFile.problems(), itSupport: require('../aiops/settings').contact(), offlineAfterBroken: Boolean(healthSettings.note().problem) } });
    } catch (error) {
        console.error('❌ Health checks failed:', error);
        res.status(500).json({ success: false, error: 'Health checks failed: ' + error.message });
    }
});

// GET /api/admin/health/history  the last 24 hours of the background checks, per check, in half-hour blocks
router.get('/history', auth.requireAuth, async (req, res) => {
    try {
        res.json({ success: true, history: await history.lastDay() });
    } catch (error) {
        if (error.code === 'ER_NO_SUCH_TABLE') return res.json({ success: true, history: null, missing: 'Run npm run db:migrate to keep a 24-hour history of the checks.' });
        console.error('❌ Health history failed:', error);
        res.status(500).json({ success: false, error: 'Health history failed: ' + error.message });
    }
});

// GET /api/admin/health/layout  every monitoring option and the ones this admin removed
router.get('/layout', auth.requireAuth, (req, res) => {
    res.json({ success: true, options: layout.OPTIONS, hidden: layout.hiddenFor(userKey(req)) });
});

// PUT /api/admin/health/layout  { hidden: ['ollama', ...] }
router.put('/layout', auth.requireAuth, (req, res) => {
    try {
        const saved = layout.setHidden(userKey(req), (req.body || {}).hidden);
        if (!saved) return res.status(400).json({ success: false, error: `hidden must be a list of: ${layout.KEYS.join(', ')}` });
        res.json({ success: true, hidden: saved });
    } catch (error) {
        console.error('❌ Could not save the health layout:', error);
        res.status(500).json({ success: false, error: 'Could not save your choice' });
    }
});

// GET /api/admin/health/settings  the System Health settings every admin works with: when a tablet counts as offline
router.get('/settings', auth.requireAuth, (req, res) => {
    res.json({ success: true, settings: healthSettings.read(), ...healthSettings.note(), limits: healthSettings.LIMITS, defaults: healthSettings.DEFAULTS });
});

// PUT /api/admin/health/settings  (System Admin) { tabletOfflineMinutes }; out of range is refused with the field
router.put('/settings', auth.requireAdmin, (req, res) => {
    const result = healthSettings.validate(req.body);
    if (result.error) return res.status(400).json({ success: false, error: result.error, field: result.field });
    try {
        healthSettings.write(result.settings);
        logAudit('HEALTH_SETTINGS_UPDATE', req.session.user.username, 'health', null, req);
        res.json({ success: true, settings: result.settings });
    } catch (error) {
        console.error('❌ Could not save the health settings:', error);
        res.status(500).json({ success: false, error: error.forStaff || 'Could not save the settings' });
    }
});

// DELETE /api/admin/health/tablets/:deviceId removes a saved heartbeat entry.
router.delete('/tablets/:deviceId', auth.requireAdmin, (req, res) => {
    const { deviceId } = req.params;
    if (!tabletNames.isDeviceId(deviceId)) return res.status(400).json({ success: false, error: 'Not a device id' });
    db.run('DELETE FROM device_heartbeats WHERE device_id = ?', [deviceId], (error) => {
        if (error) {
            console.error('❌ Could not remove tablet entry:', error.message);
            return res.status(500).json({ success: false, error: 'Could not remove the device entry' });
        }
        try {
            tabletNames.setName(deviceId, null);
            res.json({ success: true });
        } catch (error) {
            console.error('❌ Could not clear tablet name:', error.message);
            res.status(500).json({ success: false, error: 'The entry was removed, but its saved name could not be cleared.' });
        }
    });
});

// PUT /api/admin/health/tablets/:deviceId/name  { name }  an empty name shows the device name again
router.put('/tablets/:deviceId/name', auth.requireAuth, (req, res) => {
    const deviceId = String(req.params.deviceId || '');
    if (!tabletNames.isDeviceId(deviceId)) return res.status(400).json({ success: false, error: 'Not a device id' });
    db.all('SELECT device_id FROM device_heartbeats', [], (err, rows) => {
        if (err) {
            console.error('❌ Could not look up the tablet:', err.message);
            return res.status(500).json({ success: false, error: 'Could not look up the tablet' });
        }
        const knownDeviceIds = new Set(rows.map(row => row.device_id));
        if (!knownDeviceIds.has(deviceId)) return res.status(404).json({ success: false, error: 'No tablet with that id has reported yet' });
        try {
            const result = tabletNames.setName(deviceId, (req.body || {}).name, knownDeviceIds);
            if (result.error) return res.status(result.status || 400).json({ success: false, error: result.error });
            res.json({ success: true, deviceId, name: result.name });
        } catch (error) {
            console.error('❌ Could not save the tablet name:', error);
            res.status(500).json({ success: false, error: 'Could not save the name' });
        }
    });
});
// <Jun Kai end>

module.exports = router;
