// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// "Is the kiosk open now?" for the kiosk page. Both servers put the answer into GET /api/status, and the page shows a
// closed screen while it is not (frontend/feedback/js/heartbeat.js). No program is stopped for this.
// Closed in two cases:
//  - Manual mode and an admin pressed Close kiosk (Server Schedule): closed until Start kiosk or a switch of mode,
//    also after a restart (the mark is kept in the mode file). byAdmin says so, without the admin's name, because
//    GET /api/status is public.
//  - Automatic mode, the automation is on on this machine (KIOSK_AUTOMATION), at least one policy is enabled, and the
//    policies say the kiosk is off now.
// Manual mode without Close kiosk, automation off or dry-run in Automatic mode, or no enabled policy at all: open, so
// a PC that does not use the policies never shows a closed kiosk. While one of the two files cannot be read, the server goes
// on with what it read last; a server that never read it leaves the kiosk open (control.js: mode 'unknown', unknown: true).
const control = require('./control');
const policies = require('./policies');

const CACHE_MS = 5000; // every kiosk page asks every 10 seconds: read the two files at most this often
let cached = null;     // { at, state }

// The policy list when the policies decide the opening hours on this machine, or null when they do not (Manual mode,
// automation off or dry-run, or no enabled policy). Also used by the archive settings check (archive/settingsReview.js).
function policiesInForce({ env = process.env, readMode = () => control.readModeConfig().mode,
    readPolicies = () => control.readSchedulesConfig().schedules } = {}) {
    if (readMode() !== 'auto') return null;
    const automation = String(env.KIOSK_AUTOMATION || 'on').toLowerCase();
    if (automation === 'off' || automation === 'dry-run') return null;
    const list = readPolicies() || [];
    return list.some(policies.isEnabled) ? list : null;
}

// False while the mode, or in automatic mode the policies, are not known. The kiosk is open then, but nothing may be said
// or started because of that
function hoursKnown() {
    const { mode } = control.readModeConfig();
    return mode !== 'unknown' && !(mode === 'auto' && control.readSchedulesConfig().unknown);
}

function work({ now = new Date(), env = process.env, readMode = () => control.readModeConfig().mode,
    readPolicies = () => control.readSchedulesConfig().schedules, readClosed = () => control.readModeConfig().kioskClosed } = {}) {
    if (readMode() !== 'auto') return readClosed() ? { open: false, opensAt: null, closedBy: null, byAdmin: true } : { open: true };
    const list = policiesInForce({ env, readMode: () => 'auto', readPolicies });
    if (!list) return { open: true };
    const status = policies.status(list, now);
    if (status.on) return { open: true };
    return {
        open: false,
        opensAt: status.nextStart ? status.nextStart.toISOString() : null,
        closedBy: status.policy ? status.policy.schedule_name : null
    };
}

// the answer for now, worked out again every few seconds
function current(nowMs = Date.now()) {
    if (cached && Math.abs(nowMs - cached.at) < CACHE_MS) return cached.state; // Math.abs: the clock can be put back
    let state;
    try { state = work({ now: new Date(nowMs) }); } catch { state = { open: true }; }
    cached = { at: nowMs, state };
    return state;
}

// for the tests
function reset() {
    cached = null;
}

module.exports = { work, policiesInForce, hoursKnown, current, reset, CACHE_MS };
// <Jun Kai end>
