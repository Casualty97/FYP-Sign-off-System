// Owner: Role 3, Jun Kai.
// The kiosk server's own state for the status and the overview of the Maintenance page. The visitor path check cannot
// see the kiosk server (the tablets use the main server), so the page reads it here even when no incident is open.
// <Jun Kai start>

// answers: true when the newest kiosk server check of System Health passed, false when it found the server down, null
// when it has not run or cannot be read. open: whether the kiosk is open by Operating Hours, null when that cannot be
// read. latest and current are given by the unit tests, so nothing reads the database there.
function kioskServer({ latest, current } = {}) {
    let answers = null, open = null;
    try {
        const check = (latest || ((key) => require('../aiops/healthRecorder').latest(key)))('kiosk');
        if (check && check.status === 'ok') answers = true;
        else if (check && check.status === 'down') answers = false;
    } catch {
        answers = null;
    }
    try {
        const state = (current || (() => require('../serverControl/openState').current()))();
        if (state && typeof state.open === 'boolean') open = state.open;
    } catch {
        open = null;
    }
    return { answers, open };
}

module.exports = { kioskServer };
// <Jun Kai end>
