// Owner: Role 3, Jun Kai.
// Runs the saved policies. Started by backend/server.js only. Once a minute, in AUTO mode:
//  - the policies have just switched the kiosk off (an Active policy ended or a Stop policy began) -> the switch-off
//    is recorded in the automation log (once per switch) and the kiosk page shows its closed screen (openState.js,
//    19 Nov 2026); the kiosk server keeps running (option B, chosen 12 Nov 2026). Putting the PC itself to sleep
//    and waking it again is the system-level hibernation scheduling of Role 4 (Ryan); policies.status and
//    policies.wakeTimes give that part the stop and start times
//  - the policies say the kiosk runs and the kiosk server is not reachable -> start it
//  - the policies have just switched the kiosk on -> recorded too ("on hours started"), so the History list has both ends
// KIOSK_AUTOMATION=off disables everything (CI, laptops); KIOSK_AUTOMATION=dry-run logs instead of acting.
const control = require('./control');
// <Jun Kai start>
const os = require('os');
const policies = require('./policies');
const openState = require('./openState');

const state = { started: false, enabled: true, dryRun: false, lastTick: null, timer: null, lastOn: null, lastKnown: null, lastUp: null };
// startAll.js starts the kiosk server at the same moment as this server, and a cold start can take half a minute. A
// second copy started from here in that time would fight it for port 3003. The copy that loses ends with an error
// that shows in the server window for no real reason (startAll.js keeps this server running when its own copy
// ends). So the first automatic start waits this long.
const STARTUP_GRACE_MS = 90 * 1000;

function automationSetting() {
    const value = String(process.env.KIOSK_AUTOMATION || 'on').toLowerCase();
    return ['off', 'dry-run'].includes(value) ? value : 'on';
}

// Nothing further out catches an error of the timer, so it would end the whole server. It is written down once, not every
// minute, and again when it comes back after a run that went well
function safely(what, work) {
    const told = new Set();
    return (...args) => {
        try {
            work(...args);
            told.clear();
        } catch (error) {
            const kind = String((error && error.message) || error);
            if (!told.has(kind)) console.error(`⚠️ ${what}: ${kind}. The server goes on and checks the policies again in a minute. This line is not repeated while the error stays the same.`);
            told.add(kind);
        }
    };
}

const noteStart = safely('The start of the kiosk server could not be written down', (result) => {
    control.recordEvent(result.success ? 'start-ok' : 'start-failed', result.message || result.error);
});
const startIfDown = safely('The kiosk server could not be started by the policies', (status, decision) => {
    if (status.running) return;
    control.noteStartAttempt();
    control.recordEvent('start', `"${decision.winner.policy.schedule_name}" is in force and the kiosk server is not reachable`, state.dryRun);
    if (!state.dryRun) control.startKiosk(noteStart);
});

// Off hours that began while nothing was checked: this server was not running, or the PC slept. The words for the History, or null.
// When they began is only known by the policies of now, and why the hours are other ones than at the last check is not
// known at all. The search starts after the last line of the History that says what the kiosk did
const PAUSE_MS = 90 * 1000;
function unseenOff(list, now, before, clockMoved) {
    const known = [before, ...control.readAutomation().events.filter((e) => ['on', 'off', 'opened', 'closed', 'mode'].includes(e.type)).map((e) => new Date(e.at))].filter((d) => d && d < now);
    const from = known.length ? new Date(Math.max(...known)) : new Date(now.getTime() - 14 * 86400000);
    const began = policies.transitions(list, from, now).filter((c) => !c.on).pop();
    if (!began && !state.lastOn) return null;
    if (policies.transitions(list, now, new Date(now.getTime() + 5 * 60 * 1000)).some((c) => c.on)) return null; // back in a few minutes, like in policies.decide
    const clock = (date) => date.toLocaleString('en-SG', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
    return `off hours noticed now, at the first check after ${clockMoved ? 'the clock of the PC was set ahead' : 'a pause'}: ${began ? `by the policies of now they began on ${clock(began.at)}` : `they began some time after ${clock(from)}`}`;
}

// up: the uptime of the PC in ms. When the clock went on by more than the uptime since the last check, it was set ahead
function tick(now = new Date(), up = null) {
    state.lastTick = now.toISOString();
    const { schedules: list, unknown } = control.readSchedulesConfig();
    if (unknown) return; // policies that are not known switch nothing on or off
    const before = state.lastKnown;
    state.lastKnown = now;
    const clockMoved = !!before && up !== null && state.lastUp !== null && now - before - (up - state.lastUp) > PAUSE_MS;
    state.lastUp = up;
    // worked out in manual mode too, so switching back to automatic at night is not mistaken for a switch-off
    const decision = policies.decide(list, now, control.readAutomation().lastHibernateKey, { lastOn: state.lastOn, before });
    // lastOn is null on the first tick after a start: that is not a switch
    const switchedOn = decision.on && state.lastOn === false;
    const unseen = (!before || now - before > PAUSE_MS) && !decision.on ? unseenOff(list, now, before, clockMoved) : null;
    state.lastOn = decision.on;
    if (control.readModeConfig().mode !== 'auto') return;

    if (switchedOn) control.recordEvent('on', `on hours started: "${decision.winner.policy.schedule_name}" is in force`, state.dryRun);

    // the last enabled policy was switched off: nothing decides the hours any more, so the kiosk is open
    if ((unseen || decision.switchedOff) && list.some(policies.isEnabled)) {
        // lastHibernateKey (name kept for saved files) marks this switch-off as recorded
        control.setLastHibernateKey(decision.key);
        control.recordEvent('off', `${unseen || `off hours started: ${policies.offReason(decision.due)}`} (the kiosk page shows the closed screen; the kiosk server keeps running)`, state.dryRun);
        return;
    }

    // the last start attempt is shared with the incident fix (control.lastStartAttempt), so they never both start it
    if (decision.on && Date.now() - control.lastStartAttempt() > control.START_GAP_MS) {
        control.resolveKioskStatus((status) => startIfDown(status, decision));
    }
}
const safeTick = safely('The policies could not be checked', () => tick(new Date(), os.uptime() * 1000));

function start() {
    if (state.started) return;
    state.started = true;
    const setting = automationSetting();
    state.enabled = setting !== 'off';
    state.dryRun = setting === 'dry-run';
    if (!state.enabled) {
        console.log('⏸️  Kiosk automation is off on this machine (KIOSK_AUTOMATION=off)');
        return;
    }
    console.log(`⏰ Kiosk automation ${state.dryRun ? 'in DRY RUN (actions are only logged)' : 'on'}: policies apply in AUTO mode`);
    control.noteStartAttempt(Date.now() - control.START_GAP_MS + STARTUP_GRACE_MS);
    setTimeout(() => {
        safeTick();
        state.timer = setInterval(safeTick, 60000);
    }, 5000);
}

// limit: how many History lines to send, newest first
function getStatus(callback, { limit = 10 } = {}) {
    const now = new Date();
    const { schedules: list, unknown } = control.readSchedulesConfig();
    const enabledList = list.filter(policies.isEnabled);
    const current = policies.status(list, now);
    const automation = control.readAutomation();
    const until = current.until ? current.until.toISOString() : null;
    // the kiosk page's own answer (openState.js), so the admin page and the kiosk page never disagree
    let kiosk;
    try { kiosk = openState.work({ now, readPolicies: () => list }); } catch { kiosk = { open: true }; }
    // enabled one date policies whose day is over never apply again; the Server Schedule summary names them
    const today = policies.localYmd(now);
    const dateOf = (p) => String(p.specific_date || '').slice(0, 10);
    const pastDates = enabledList.filter((p) => p.schedule_type === 'specific_date' && /^\d{4}-\d{2}-\d{2}$/.test(dateOf(p)) && dateOf(p) < today)
        .map((p) => ({ schedule: p.schedule_name, date: dateOf(p) }));
    callback({
        enabled: state.enabled,
        dryRun: state.dryRun,
        mode: control.readModeConfig().mode,
        policiesUnknown: Boolean(unknown),
        lastTick: state.lastTick,
        activeSchedules: enabledList.length,
        stopPolicies: enabledList.filter((p) => policies.actionOf(p) === 'stop').length,
        activePolicies: enabledList.filter((p) => policies.actionOf(p) === 'active').length,
        currentWindow: current.on && current.policy ? { schedule: current.policy.schedule_name, until } : null,
        stoppedBy: !current.on && current.policy ? { schedule: current.policy.schedule_name, until } : null,
        nextStart: current.nextStart ? current.nextStart.toISOString() : null,
        nextStop: current.nextStop ? current.nextStop.toISOString() : null,
        kiosk,
        pastDates,
        events: control.byTime(automation.events).slice(-limit).reverse(),
        eventsTotal: automation.events.length
    });
}

module.exports = { start, tick, getStatus, STARTUP_GRACE_MS };
// <Jun Kai end>
