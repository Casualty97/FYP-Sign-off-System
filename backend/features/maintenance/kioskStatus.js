// Owner: Role 3, Jun Kai.
// The kiosk server's own state for the status and the overview of the Maintenance page. The visitor path check cannot
// see the kiosk server (the tablets use the main server), so the page reads it here even when no incident is open.
// <Jun Kai start>

// answers: true when the newest kiosk server check of System Health passed, false when it found the server down, null
// when it has not run, cannot be read or is too old to say how the server is now. checkedAt: when that check ran (ISO),
// null when there is none. stale: a check exists but is older than maxAgeMs (two health rounds and a minute, see
// healthRecorder.js), so an old pass is never shown as the current state. open: whether the kiosk is open by Operating
// Hours, null when that cannot be read. latest, current, maxAgeMs and now are given by the unit tests, so nothing reads
// the database there.
function kioskServer({ latest, current, maxAgeMs, now } = {}) {
    let answers = null, open = null, checkedAt = null, stale = false;
    try {
        const recorder = () => require('../aiops/healthRecorder');
        const check = (latest || ((key) => recorder().latest(key)))('kiosk');
        if (check) {
            const at = Date.parse(check.at);
            const limit = Number.isFinite(maxAgeMs) ? maxAgeMs : recorder().maxAgeMs('kiosk');
            checkedAt = Number.isFinite(at) ? new Date(at).toISOString() : null;
            // a check with no readable time cannot show the current state either
            stale = !Number.isFinite(at) || (Number.isFinite(now) ? now : Date.now()) - at > limit;
            if (!stale && check.status === 'ok') answers = true;
            else if (!stale && check.status === 'down') answers = false;
        }
    } catch {
        answers = null;
    }
    try {
        const state = (current || (() => require('../serverControl/openState').current()))();
        if (state && typeof state.open === 'boolean') open = state.open;
    } catch {
        open = null;
    }
    return { answers, open, checkedAt, stale };
}

module.exports = { kioskServer };
// <Jun Kai end>
