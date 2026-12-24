// Owner: Role 3, Jun Kai.
// What the Maintenance page and the button in the admin header may claim about the kiosk now. One place decides it, on
// the server, and answers codes only; the page turns them into words (maintenanceVerdict.js). Pure: the route hands in
// the state of the visitor path check, the opening state, the newest Tablets check of System Health and the time, so
// nothing here reads the database.
// <Jun Kai start>
const probes = require('./probes');

// what a visitor needs to sign off. Mail goes out after the visitor left, so without it a sign off still works
const NEEDED = ['start', 'db', 'questions', 'save'];
const STEPS = [...NEEDED, 'mail'];
// a tablet reports once a minute, so a shorter gap is a tablet that sleeps or changes its page
const QUIET_SECONDS = 10 * 60;
// a time further ahead than this means that this PC's clock was set back
const AHEAD_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SGT_OFFSET = 8 * 60 * 60 * 1000;

const WHY = { [probes.MAIL_NOT_SET_UP]: 'not-set-up', [probes.NOT_RECENT]: 'too-old', [probes.NOT_YET]: 'not-yet' };
const day = (ms) => Math.floor((ms + SGT_OFFSET) / DAY_MS);
const number = (value) => (value === null || value === undefined || value === '' ? NaN : Number(value));

// the steps of the run that showed neither a pass nor a problem, each with a reason
function noAnswer(run) {
    const steps = run && Array.isArray(run.steps) ? run.steps.filter(Boolean) : [];
    return STEPS.map((key) => steps.find((step) => step.key === key) || { key, state: 'missing' })
        .filter((step) => !['ok', 'warn', 'down'].includes(step.state))
        .map((step) => ({ step: step.key, why: step.state === 'skipped' ? 'skipped' : (step.state === 'unknown' && WHY[step.summary]) || 'no-answer' }));
}

// The tablets as the newest Tablets check saw them. online: how many counted as online then (the Offline after time of
// System Health); it can be 0 in a short gap. lastAt: when the last one reported.
//   online      one is online, or reported in the last 10 minutes
//   stopped     one reported earlier today, and none for 10 minutes or longer
//   none-today  the last report was on another day
//   never       no tablet ever reported
//   unknown     not checked, checked too long ago, not readable, or its times do not fit this PC's clock
function tabletsOf(check, maxAgeMs, now) {
    const unknown = { state: 'unknown', online: 0, lastAt: null };
    const at = check ? Date.parse(check.at) : NaN;
    if (!Number.isFinite(maxAgeMs) || !(now - at <= maxAgeMs) || at - now > AHEAD_MS) return unknown;
    // a list that could not be read is empty too, but only a list that was read comes with its window
    const { devices, onlineWindowSeconds } = check.detail || {};
    if (!Array.isArray(devices) || !Number.isFinite(onlineWindowSeconds)) return unknown;
    const ages = devices.map((device) => number(device && device.seconds_ago)), sure = ages.filter((age) => age >= -AHEAD_MS / 1000);
    const online = sure.filter((age) => age <= onlineWindowSeconds).length;
    const newest = Math.max(0, Math.min(...sure)), lastAt = sure.length ? at - newest * 1000 : null;
    if (online || newest < QUIET_SECONDS) return { state: 'online', online, lastAt: new Date(lastAt).toISOString() };
    // the ones left could be online: nothing is said. And a check from before midnight does not know today yet
    if (sure.length < ages.length || day(at) !== day(now)) return unknown;
    if (!ages.length) return { ...unknown, state: 'never' };
    return { state: day(lastAt) === day(now) ? 'stopped' : 'none-today', online, lastAt: new Date(lastAt).toISOString() };
}

// status: runner.status(). open: openState.current(), null when it cannot be read. tablets: the newest Tablets check
// with its time (healthRecorder.latest) and tabletsMaxAgeMs, how old it may be. level:
//   fault, attention  the last run found a fault, or something that needs a look
//   unchecked         no run that shows the state now (clockBack: the run's time is later than this PC's clock)
//   closed            closed by Operating Hours or by an admin: the tablets do not matter then
//   incomplete        a step that a sign off needs gave no answer
//   quiet             the steps passed, but no tablet reports any more
//   passed            the steps passed, and that is all that is known
//   ready             the steps passed, the kiosk is open and a tablet reports
function decide({ status, open, tablets, tabletsMaxAgeMs, now }) {
    const run = (status && status.lastRun) || null;
    const missing = noAnswer(run), seen = tabletsOf(tablets, tabletsMaxAgeMs, now);
    const isOpen = open && typeof open.open === 'boolean' ? open.open : null;
    const clockBack = !!run && !(Date.parse(run.at) - now <= AHEAD_MS);
    const fault = !!status && Array.isArray(status.faults) && status.faults.some((f) => f && !f.quiet);
    const levelOf = () => {
        if (status && status.state === 'down') return 'fault';
        if (status && status.state === 'warn') return 'attention';
        if (!run || !status || status.state !== 'ok' || clockBack) return 'unchecked';
        if (isOpen === false) return 'closed';
        if (missing.some((m) => NEEDED.includes(m.step))) return 'incomplete';
        if (seen.state === 'stopped') return 'quiet';
        return seen.state === 'online' && isOpen === true && !fault ? 'ready' : 'passed';
    };
    return { level: levelOf(), runAt: run ? run.at : null, clockBack, open: isOpen, opensAt: (isOpen === false && open.opensAt) || null, noAnswer: run ? missing : [], tablets: seen };
}

module.exports = { decide, tabletsOf, NEEDED, QUIET_SECONDS, AHEAD_MS };
// <Jun Kai end>
