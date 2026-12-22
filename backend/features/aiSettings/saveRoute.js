// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// PUT /api/admin/ai-settings (backend/features/admin/routes.js puts the System Admin check in front of it): saves the
// switches, writes one Audit Logs row for each asked switch that changed, also when the save failed half way, and
// answers with what is saved now.
function saveRoute({ aiSettings, logAudit }) {
    return (req, res) => {
        let result;
        let failed = false;
        try {
            result = aiSettings.save(req.body || {});
        } catch (error) {
            console.error('Could not save the AI settings:', error.message);
            failed = true;
            result = { changed: error.changed || [] };
        }
        if (result.error) return res.status(400).json({ success: false, error: result.error, field: result.field });
        const who = req.session.user && req.session.user.username;
        // the switch's name goes in the target type: target_id is a number column
        for (const [key, value] of result.changed) logAudit(value ? 'AI_SETTING_ON' : 'AI_SETTING_OFF', who, `ai_settings:${key}`, null, req);
        const answer = { ...aiSettings.status(), changed: result.changed.map(([key]) => key) };
        if (!failed) return res.json({ success: true, ...answer });
        res.status(500).json({ success: false, error: answer.changed.length ? 'Only part of the change was saved.' : 'Could not save the AI settings.', ...answer });
    };
}

module.exports = { saveRoute };
// <Jun Kai end>
