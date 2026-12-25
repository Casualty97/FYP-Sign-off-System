// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// PUT /api/admin/ai-settings (backend/features/admin/routes.js puts the System Admin check in front of it): saves the
// switches and answers with what is saved now. Audit Logs gets one row for each asked switch that changed, also when the
// save failed, and one for every press on "All AI off", also when AI was off already.
// "All AI off" that only the small file next to the settings file holds is answered as a success, because it lasts. Held
// in this server's memory only it is answered as an error, because a restart can end it. held says which one it is.
// A switch that a failed save switched on in the file, and that only this server holds off, gets a row too: the kiosk server
// goes by the file.
function saveRoute({ aiSettings, logAudit }) {
    return (req, res) => {
        const asked = req.body || {};
        let result;
        let failed = false;
        try {
            result = aiSettings.save(asked);
        } catch (error) {
            console.error('Could not save the AI settings:', error.message);
            failed = true;
            result = { changed: error.changed || [], held: error.held, loose: error.loose || [], why: error.say || error.forStaff }; // forStaff: about the detection settings file
        }
        if (result.error) return res.status(400).json({ success: false, error: result.error, field: result.field });
        const who = req.session.user && req.session.user.username;
        const allOff = asked.all === false;
        // the switch's name goes in the target type: target_id is a number column
        if (allOff) logAudit(result.held === 'memory' ? 'AI_ALL_OFF_NOT_SAVED' : 'AI_SETTING_OFF', who, 'ai_settings:all', null, req);
        for (const [key, value] of result.changed) {
            if (key !== 'all' || !allOff) logAudit(value ? 'AI_SETTING_ON' : 'AI_SETTING_OFF', who, `ai_settings:${key}`, null, req);
        }
        const loose = result.loose || [];
        for (const key of loose) logAudit('AI_SETTING_ON', who, `ai_settings:${key}`, null, req);
        const answer = { ...aiSettings.status(), changed: result.changed.map(([key]) => key) };
        const refuse = (error) => res.status(500).json({ success: false, error, ...answer });
        if (allOff && result.held === 'memory') return refuse('Every AI feature is off in this server now, but that could not be saved.');
        const why = result.why ? ` ${result.why}` : '';
        const part = loose.length ? 'The change could not be saved in full, and could not be taken back.' : allOff || answer.changed.length ? 'Only part of the change was saved.' : null;
        if (failed) return refuse(`${part || 'Could not save the AI settings, so nothing was changed.'}${why}`);
        res.json({ success: true, ...answer });
    };
}

module.exports = { saveRoute };
// <Jun Kai end>
