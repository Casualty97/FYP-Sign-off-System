// Owner: Role 3, Jun Kai.
// Who runs a feedback analysis (GET /api/admin/feedback-insight-summary). The rule-based one takes no model, so any number of
// people may run it at the same time. Of the model modes one runs at a time: a newer one stops the older one, and the page
// that waited for the older one is told so at once. (It used to get no answer at all, and waited for ever.)
// <Jun Kai start>
const REPLACED_TEXT = 'This analysis was stopped, because a newer one was started. Press Analyze feedback to run yours again.';
let modelRun = null; // the newest one, also after it ended: stopping that one again does nothing

// The signal of this run. It fires when the run is replaced, which is answered here, or when the browser is gone: the work
// stops then, and nothing may be answered any more
function begin(res, usesModel) {
    const controller = new AbortController();
    const run = {
        replace() {
            controller.abort();
            if (!res.headersSent) res.status(409).json({ success: false, error: REPLACED_TEXT, replaced: true });
        }
    };
    if (res.destroyed) controller.abort(); // the browser left during the sign in check, so this run replaces nobody
    else if (usesModel) {
        if (modelRun) modelRun.replace();
        modelRun = run;
    }
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    return controller.signal;
}

module.exports = { begin, REPLACED_TEXT };
// <Jun Kai end>
