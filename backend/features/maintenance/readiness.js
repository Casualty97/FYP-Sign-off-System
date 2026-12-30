// Owner: Role 3, Jun Kai.
// What the Maintenance page and the button in the admin header may claim about the kiosk now. One place decides it, on
// the server, and answers codes only; the page turns them into words (maintenanceVerdict.js). Pure: the route hands in
// the state of the visitor path check, the opening state, the opening hours, the tablets as they are now, the newest real
// sign offs (realSaves.js) and the time, so nothing here reads the database.
// <Jun Kai start>
const probes = require('./probes');
const { NEEDED } = require('./dependencies');
const policies = require('../serverControl/policies');
const { WORDS } = require('../email/state');

const STEPS = [...NEEDED, 'mail'];
// a tablet reports once a minute, so a shorter gap is a tablet that sleeps or changes its page
const QUIET_SECONDS = 10 * 60;
// how long after an opening the tablets may take to come up
const SETTLE_MS = 30 * 60 * 1000;
// a time further ahead than this means that this PC's clock was set back
const AHEAD_MS = 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SGT_OFFSET = 8 * 60 * 60 * 1000;

const WHY = { [WORDS['not-set-up']]: 'not-set-up', [probes.NOT_RECENT]: 'too-old', [probes.NOT_YET]: 'not-yet' };
const day = (ms) => Math.floor((ms + SGT_OFFSET) / DAY_MS);
const number = (value) => (value === null || value === undefined || value === '' ? NaN : Number(value));

// the steps of the run that showed neither a pass nor a problem, each with a reason
function noAnswer(run) {
    const steps = run && Array.isArray(run.steps) ? run.steps.filter(Boolean) : [];
    return STEPS.map((key) => steps.find((step) => step.key === key) || { key, state: 'missing' })
        .filter((step) => !['ok', 'warn', 'down'].includes(step.state))
        .map((step) => ({ step: step.key, why: step.state === 'skipped' ? 'skipped' : (step.state === 'unknown' && WHY[step.summary]) || 'no-answer' }));
}

// The tablets as the Tablets check of this answer saw them. online: how many count as online (the Offline after time of
// System Health); it can be 0 in a short gap. lastAt: when the last one reported.
//   online      one is online, or reported in the last 10 minutes
//   other       only a device without a name is, although the tablets have names: it can be the phone of a visitor
//   stopped     one reported earlier today, and none for 10 minutes or longer
//   none-today  the last report was on another day
//   never       no tablet ever reported
//   unknown     not readable, or its times do not fit this PC's clock
function tabletsOf(check, now) {
    const unknown = { state: 'unknown', online: 0, lastAt: null };
    if (!check) return unknown;
    // a list that could not be read is empty too, but only a list that was read comes with its window
    const { devices, onlineWindowSeconds } = check.detail || {};
    if (!Array.isArray(devices) || !Number.isFinite(onlineWindowSeconds)) return unknown;
    // the page of the kiosk also runs on the phones of visitors. Once a tablet has a name, only the named ones count
    const named = devices.filter((device) => device && device.name), counted = named.length ? named : devices;
    const agesOf = (list) => list.map((device) => number(device && device.seconds_ago));
    const ages = agesOf(counted), sure = ages.filter((age) => age >= -AHEAD_MS / 1000);
    const online = sure.filter((age) => age <= onlineWindowSeconds).length;
    const newest = Math.max(0, Math.min(...sure)), lastAt = sure.length ? now - newest * 1000 : null;
    if (online || newest < QUIET_SECONDS) return { state: 'online', online, lastAt: new Date(lastAt).toISOString() };
    // the ones left could be online: nothing is said
    if (sure.length < ages.length) return unknown;
    // a tablet that nobody named yet looks the same, so nothing is said to be missing
    if (named.length && agesOf(devices).some((age) => age >= -AHEAD_MS / 1000 && age < QUIET_SECONDS)) return { ...unknown, state: 'other', lastAt: lastAt === null ? null : new Date(lastAt).toISOString() };
    if (!ages.length) return { ...unknown, state: 'never' };
    return { state: day(lastAt) === day(now) ? 'stopped' : 'none-today', online, lastAt: new Date(lastAt).toISOString() };
}

// Since when Operating Hours say that the kiosk is open: { since }, the last opening, or a day ago when there was none in that
// time (opened: false then). null when no hours decide it (list: openState.policiesInForce()) or when they say closed
function hoursOf(list, now) {
    if (!list) return null;
    const from = now - DAY_MS, last = policies.transitions(list, new Date(from), new Date(now)).pop();
    return last && !last.on ? null : { since: last ? last.at.getTime() : from, opened: !!last };
}

// Whether a tablet should be reporting by now. Only hours that say open can tell: without them the kiosk counts as open at
// night too. After an opening the tablets get half an hour, and once one reported, tabletsOf waits its 10 minutes
function expected(seen, hours, now) {
    if (!hours) return false;
    return now - hours.since >= SETTLE_MS || Date.parse(seen.lastAt) >= hours.since;
}

// meant: whether a System Admin said that the kiosk stays closed (policyChanges.keep), null when nobody looked. noOpening: Operating
// Hours close the kiosk, no policy opens it again, and nobody said that this is meant.
// status: runner.status(). open: openState.current(), null when it cannot be read. hours: hoursOf(). tablets: the Tablets
// check of System Health, made for this answer, null when it cannot be read. level:
//   fault, attention  the last run found a fault, or something that needs a look
//   not-saving        no fault, but the newest 3 or more real sign offs have no save on record (realSaves.js), also without a fresh run
//   unchecked         no run that shows the state now (clockBack: the run's time is later than this PC's clock)
//   closed            closed by Operating Hours or by an admin: the tablets do not matter then
//   incomplete        a step that a sign off needs gave no answer
//   quiet             the steps passed, but no tablet reports any more (tablets.gone: one did today, or one is expected).
//                     tablets.expected: one should, by Operating Hours
//   passed            the steps passed, and that is all that is known
//   ready             the steps passed, the kiosk is open, at least one tablet is online, and the newest real sign off was saved,
//                     or there is none on record
// saves: the one answer of realSaves.now(), whatever the level is. warns is false while the kiosk is closed: nobody can sign off then, so
// what was not saved before is told, and is no fault of now
function decide({ status, open, meant = null, hours = null, tablets, saves, now }) {
    const run = (status && status.lastRun) || null;
    const missing = noAnswer(run), seen = tabletsOf(tablets, now), due = expected(seen, hours, now);
    const gone = seen.state === 'stopped' || (seen.state === 'none-today' && due);
    const isOpen = open && typeof open.open === 'boolean' ? open.open : null;
    const clockBack = !!run && !(Date.parse(run.at) - now <= AHEAD_MS);
    const fault = !!status && Array.isArray(status.faults) && status.faults.some((f) => f && !f.quiet);
    const real = saves || { state: 'unread', why: 'read' }, warns = !!real.warns && isOpen !== false;
    // a test sign off that passes says nothing against real ones that fail, and neither does a check that is missing or too old
    const levelOf = () => {
        if (status && status.state === 'down') return 'fault';
        if (warns) return 'not-saving';
        if (status && status.state === 'warn') return 'attention';
        if (!run || !status || status.state !== 'ok' || clockBack) return 'unchecked';
        if (isOpen === false) return 'closed';
        if (missing.some((m) => NEEDED.includes(m.step))) return 'incomplete';
        if (gone) return 'quiet';
        return seen.online && isOpen === true && !fault && ['saved', 'none'].includes(real.state) ? 'ready' : 'passed';
    };
    return { level: levelOf(), runAt: run ? run.at : null, clockBack, open: isOpen, opensAt: (isOpen === false && open.opensAt) || null, byAdmin: isOpen === false && !!open.byAdmin,
        noOpening: isOpen === false && !open.byAdmin && !open.opensAt && meant === false,
        noAnswer: run ? missing : [], tablets: { ...seen, gone, expected: due },
        saves: { state: real.state, why: real.why || null, n: real.n || 0, tries: real.tries || 0, visitors: real.visitors === true, unknown: real.unknown || 0, warns, first: real.first || null, last: real.last || null, readAt: real.readAt || null } };
}

module.exports = { decide, tabletsOf, hoursOf, NEEDED, QUIET_SECONDS, SETTLE_MS, AHEAD_MS };
// <Jun Kai end>
