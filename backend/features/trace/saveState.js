// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Whether the feedback of a row in submission_traces is saved: 'saved', 'not-saved' or 'unknown'. The impact of an incident
// counts with it, and the Recent feedback card keeps the same rule (rfSaveState in frontend/admin/js/maintenanceSubmissions.js;
// tests/unit/savedSignOff.test.js compares the two).
// The feedback id is only recorded once the database has confirmed the commit, so it decides, whatever went wrong after it.
const none = (v) => v === null || v === undefined;

function saveState(r) {
    if (!none(r.feedback_id) || r.outcome === 'saved' || r.outcome === 'saved_late') return 'saved';
    if (r.outcome === 'error' || r.outcome === 'daily_limit') return 'not-saved';
    // The visitor's screen left. It never reached the saves (no line time), or the save step ended without a commit (its
    // time is there): nothing is saved. Without that time the save was still going on when the recorder stopped waiting.
    if (r.outcome === 'client_gone' && (none(r.line_ms) || !none(r.save_ms))) return 'not-saved';
    return 'unknown';
}

module.exports = { saveState };
// <Jun Kai end>
