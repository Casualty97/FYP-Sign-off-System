// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// "Is the kiosk open now?" for the kiosk page. Both servers put the answer into GET /api/status, and the page shows a
// closed screen while it is not (frontend/feedback/js/heartbeat.js). No program is stopped for this.
// Closed in two cases:
//  - Manual mode and an admin pressed Close kiosk (Operating Hours): closed until Start kiosk is pressed, also after a
//    restart (the mark is kept in the mode file). Automatic mode only sets the mark aside: back in manual mode it counts
//    again. byAdmin says so, without the admin's name, because GET /api/status is public.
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

// True only when it is sure that the kiosk page was closed the whole day until now (from midnight in Singapore), for the
// Dashboard: closed by hand since before midnight, or no policy opened it. After a change of the mode or a save of the policies
// today it says nothing, because the policies of now do not say what the page was before, and also while the History is not known
function notOpenedYet({ now = new Date(), readEvents = () => control.readAutomation().events, historyKnown = control.historyKnown, readSaved = () => control.readSchedulesConfig().last_updated, readClosed = () => control.readModeConfig().kioskClosed, ...deps } = {}) {
    try {
        const midnight = new Date(Math.floor((now.getTime() + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000);
        const today = (at) => !(new Date(at) < midnight); // a time that cannot be read counts as today
        const state = work({ now, readClosed, ...deps });
        if (state.open || !historyKnown() || readEvents().some((event) => ['on', 'opened', 'closed', 'mode', 'history'].includes(event.type) && today(event.at))) return false;
        if (state.byAdmin) return !today(readClosed().at);
        return !today(readSaved()) && !policies.timeline(policiesInForce(deps), midnight, now).some((part) => part.on);
    } catch { return false; }
}

function reset() {
    cached = null;
}

// After an admin changed the mode or the policies: a History line when the kiosk page opens or closes because of it.
// before: how work() read the two files until then. Both answers are for the same moment, so no other change slips in
function noteChange(before, because) {
    reset();
    try {
        const now = new Date();
        const was = work({ ...before, now });
        const is = work({ now });
        if (was.open === is.open) return;
        control.recordEvent(is.open ? 'opened' : 'closed', `The kiosk page ${is.open ? 'opened' : 'closed'}, because ${because(is)}`);
    } catch (error) { console.error('⚠️ Could not write down what a change of Operating Hours did:', error.message); }
}

module.exports = { work, policiesInForce, hoursKnown, current, notOpenedYet, reset, noteChange, CACHE_MS };
// <Jun Kai end>
