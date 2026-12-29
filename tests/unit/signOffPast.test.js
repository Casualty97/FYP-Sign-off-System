// Owner: Role 3, Jun Kai.
// What was known when the answer to a sign off went out, and what happened after it: the rows go through the server's own
// reads (trace/signOffPast.js) and the page's stateAt with known. Each case has a wrong answer that is easy to give.
// Run: npm run test:unit
process.env.TZ = 'Asia/Singapore'; // the page names the clock of the kiosk
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// nothing here may ask a real database: each test hands its own rows over, and the pool is a stand in
const DB = require.resolve('../../backend/core/db'), pools = [], onMain = [];
let onPool = async () => [];
require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: {
    all(sql, params, done) { onMain.push(sql); done(new Error('the main pool was asked')); },
    sidePool: (...made) => { pools.push(made); return { promise: () => ({ query: async (sql, params) => [await onPool(sql, params)] }) }; }
} };
const past = require('../../backend/features/trace/signOffPast');
const playback = require('../../backend/features/maintenance/playback');
const twinFeed = require('../../backend/features/trace/twinFeed');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', `${name}.js`), 'utf8');
const page = vm.createContext({ console, maintenanceTwinPlan: {}, document: { getElementById: () => null, querySelector: () => null }, window: {}, maintenanceDependencies: require('../../backend/features/maintenance/dependencies') });
vm.runInContext(`${['maintenanceVerdict', 'maintenancePlayback', 'maintenanceSubmissions', 'signOffPast'].map(read).join('\n')}\n;globalThis.pb = maintenancePlayback; globalThis.past = signOffPast;`, page);

const SEC = 1000, MIN = 60 * SEC, DAY = 24 * 60 * MIN;
const T0 = Date.parse('2026-12-18T02:30:00Z'), T = T0 + 75; // it arrived at 10:30 am in Singapore and was answered 75 ms later
const at = (min, sec = 0) => T0 + min * MIN + sec * SEC, iso = (t) => new Date(t).toISOString();
const plain = (v) => JSON.parse(JSON.stringify(v)); // as the page gets it

const SIGN_OFF = { id: 9, feedback_id: 41, received_at: new Date(T0), line_ms: 5, gate_ms: 2, save_ms: 60, reply_ms: 8, committed_at: new Date(T0 + 67), outcome: 'saved' };
let nextId = 1;
const ev = (t, type, detail) => ({ id: nextId++, t, type, detail });
const opened = (t, title = 'Tablet quiet', more = {}) => ev(t, 'opened', { title, severity: 'warn', ...more }), again = (t, title, more = {}) => ev(t, 'reopened', { title, severity: 'warn', ...more });
const closed = (t, reason) => ev(t, 'resolved', { auto: true, ...(reason ? { reason } : {}) }), marked = (t, verdict = 'false-alarm') => ev(t, 'verdict', { verdict });
const fault = (events, more = {}) => ({ id: events[0].id, detector: 'services', kind: 'slow', subject: 'database', severity: 'critical', title: 'the title of today', since: null, events, ...more });
const live = (t) => fault([opened(t)], { detector: 'tablets', subject: 'tablet-2' }); // any fault that a running check wrote down
const check = (t, status = 'ok', key = 'database') => ({ key, t, status });
// what a warning of each step is about (detector.js RULES). The one of the start screen is none of its own
const WARNS = { save: require('../../backend/features/maintenance/saveCheck').PHOTO_FAILED, questions: require('../../backend/features/maintenance/probes').NO_QUESTIONS, db: require('../../backend/features/maintenance/probes').MISSING_TABLE, start: "The server's own certificate failed the check (x)" };
const walk = (t, state, ...steps) => ({ t, state, steps }); // steps: [key, state, ms, reason, when a passed save was tested (null: not recorded)]
const snap = (t, alarms = 'on') => ({ t, alarms });

// the rows as MySQL gives them for each statement: by the stretch, the checks and the kinds of events that it names
const database = ({ traces = [SIGN_OFF], others = [], alone = [], health = [], walks = [], snaps = [], faults = [], episodes = [], oldest = {}, broken = [] }, asked = []) => async (sql, params = []) => {
    asked.push([sql, params]);
    if (params.some((p) => Array.isArray(p) && !p.length)) throw new Error('MySQL takes no IN ()');
    if (broken.some((word) => sql.includes(word))) throw new Error(`no answer: ${sql.slice(0, 60)}`);
    const times = params.filter((p) => p instanceof Date).map(Number), inside = (list) => list.filter((r) => r.t >= times[0] && r.t <= times[1]);
    const first = (list, key) => [{ t: key in oldest ? oldest[key] : Math.min(at(-9000), ...list.map((r) => r.t)) }];
    // only the columns that it asks for, as MySQL does
    const only = (r) => Object.fromEntries(/^SELECT ([\w, ]+) FROM/.exec(sql)[1].split(', ').filter((name) => name in r).map((name) => [name, r[name]]));
    // the sign offs around it (maintenance/realSaves.js), newest first. Its own row is one of them
    if (sql.includes('FROM feedback f')) return alone.filter((t) => t >= times[0] && t <= times[1]).sort((a, b) => b - a).map((t, i) => ({ id: 9000 + i, created_at: new Date(t), meta: 'visitor' }));
    if (/received_at (<=|>) \?/.test(sql)) return [...traces, ...others].filter((r) => r.received_at && (sql.includes('received_at <=') && !sql.includes('received_at >') ? +r.received_at <= times[0] : +r.received_at > times[0] && !(+r.received_at > times[1]))).sort((a, b) => b.received_at - a.received_at || b.id - a.id);
    if (sql.includes('FROM submission_traces WHERE id IN')) return traces.filter((r) => params[0].includes(r.id)).map(only);
    if (sql.includes('FROM submission_traces')) return traces.filter((r) => (r.received_at || !sql.includes('received_at IS NOT NULL')) && (times.length ? Number(r.received_at) === times[0] : r.feedback_id === params[0])).map(only);
    if (sql.includes('MIN(')) return sql.includes('health') ? first(health.filter((r) => r.key === params[0]), params[0]) : sql.includes('checks') ? first(walks, 'walk') : first(snaps, 'snap');
    if (sql.includes('FROM health_check_results')) return inside(health).filter((r) => !sql.includes('check_key IN') || params[0].includes(r.key)).map((r) => ({ check_key: r.key, t: r.t, status: r.status }));
    if (sql.includes('step_detail IS NOT NULL')) return inside(walks).map((w) => ({ t: w.t, step_detail: JSON.stringify(w.steps.map(([key, state, ms, summary, tested = iso(w.t)]) => ({ key, ms, summary, ...(key === 'save' && (state === 'ok' || summary === WARNS.save) && tested ? { testedAt: tested } : {}) }))) }));
    if (sql.includes('FROM maintenance_checks')) return inside(walks).map((w) => ({ t: w.t, state: w.state, steps: w.steps.map(([key, state]) => `${key}:${state}`).join() }));
    if (sql.includes('FROM maintenance_snapshots')) return inside(snaps).map((s) => ({ t: s.t, alarms: s.alarms, tablets_online: 1, tablets_known: 2, tablets: '[]', meant_open: 1 }));
    if (sql.includes('FROM reliability_episodes')) return episodes.filter((e) => params[0].includes(e.event_id));
    if (sql.includes('FROM incident_events')) return faults.flatMap((f) => f.events.filter((e) => params[0].includes(f.id) && sql.includes(`'${e.type}'`)).map((e) => ({ ...e, incident_id: f.id })));
    if (!sql.includes('FROM incidents')) throw new Error(`no stand in for: ${sql.slice(0, 80)}`);
    return faults.map((f) => { const last = f.events.filter((e) => e.type !== 'verdict').pop(); return { ...f, opened: f.events[0].t, closed: 'closed' in f ? f.closed : last.type === 'resolved' ? last.t : null }; })
        .filter((f) => f.opened <= times[0] && (f.closed === null || f.closed >= times[1] || (sql.includes('$.answeredBy') && f.answeredBy >= params.find((p) => typeof p === 'string'))));
};
const around = async (rows, { of = '41', now = T + 10 * DAY, keep = () => ({ database: 30, kiosk: 30, walk: 8, snap: 8, faults: 90 }) } = {}) => plain(await past.around(of, { ask: database(rows), now: () => now, ...(keep ? { keep } : {}) }));
// the first part: what the page's own stateAt says had been found out by then
async function known(rows, options) {
    const { moment, data } = await around(rows, options);
    return page.pb.stateAt(data, moment.at, { known: true });
}
const faultsOf = (st) => plain([st.open.map((f) => [f.title, f.severity, f.sure]), st.over.map((f) => f.title)]);

// ---- the faults that were known ----

const OUTAGE = [['opened', 'Database was away', { severity: 'critical', past: true }], 'database-back'];
const outage = (from, to) => fault([opened(from, OUTAGE[0][1], OUTAGE[0][2]), closed(to, OUTAGE[1])], { kind: 'down' });
const slow = 'Database slow: 640 ms';

// name, the faults, what was open then as [title, severity, sure], what had just ended
const FAULTS = [
    ['found ten minutes later', () => [fault([opened(at(10))])], [], []],
    ['got worse later: the title and the severity it had', () => [fault([opened(at(-4), slow), ev(at(8), 'severity', { to: 'critical' })])], [[slow, 'warn', true]], []],
    ['had got worse before', () => [fault([opened(at(-9), slow), ev(at(-3), 'severity', { to: 'high' })])], [[slow, 'high', true]], []],
    ['got worse in a check that began 10 s before', () => [fault([opened(at(-9), slow), ev(at(0, -10), 'severity', { to: 'critical' })])], [[slow, 'warn', false]], []],
    ['came back later', () => [fault([opened(at(-60), 'first'), closed(at(-40)), again(at(10), 'second')])], [], []],
    ['closed later and came back again', () => [fault([opened(at(-20), 'first'), closed(at(5)), again(at(20), 'second')])], [['first', 'warn', true]], []],
    ['closed later', () => [fault([opened(at(-20), 'x'), closed(at(3))])], [['x', 'warn', true]], []],
    ['closed 5 minutes before', () => [fault([opened(at(-20), 'x'), closed(at(-5))])], [], ['x']],
    ['closed in a check that began 10 s before', () => [fault([opened(at(-20), 'x'), closed(at(0, -10))])], [['x', 'warn', false]], []],
    // a check gives a fault the time it began, and has 90 s
    ['found by a check that began 90 s before', () => [fault([opened(at(-1, -30), 'x')])], [['x', 'warn', true]], []],
    ['found by a check that began 89 s before', () => [fault([opened(at(-1, -29), 'x')])], [['x', 'warn', false]], []],
    ['closed in a check that began 90 s before', () => [fault([opened(at(-20), 'x'), closed(at(-1, -30))])], [], ['x']],
    ['closed in a check that began 89 s before', () => [fault([opened(at(-20), 'x'), closed(at(-1, -29))])], [['x', 'warn', false]], []],
    ['closed an hour before', () => [fault([opened(at(-90), 'x'), closed(at(-60))])], [], []],
    ['closed more than 15 minutes before, still in the stretch that is read', () => [fault([opened(at(-90), 'x'), closed(at(-16))])], [], []],
    ['found by a check that began 10 s before', () => [fault([opened(at(0, -10), 'x')])], [['x', 'warn', false]], []],
    ['an outage that was written down 4 minutes later', () => [outage(at(-5), at(4)), live(at(6))], [], []],
    ['an outage that had just ended, and a later check shows that it was written by then', () => [outage(at(-9), at(-2)), live(at(-2))], [['Tablet quiet', 'warn', true]], ['Database was away']],
    ['an outage that had just ended, and nothing shows when it was written', () => [outage(at(-9), at(-2)), live(at(3))], [], []],
    ['a check from before the end of an outage does not show that it was written', () => { const o = outage(at(-9), at(-2)); return [o, fault([opened(at(-9)), closed(at(-5))])]; }, [], ['Tablet quiet']],
    ['an outage that was written after a later check', () => { const l = live(at(-2)); return [l, outage(at(-9), at(-2))]; }, [['Tablet quiet', 'warn', true]], []],
    ['an outage does not show when the one before it was written', () => [outage(at(-9), at(-5)), outage(at(-4), at(-2)), live(at(3))], [], []],
    ['an outage without its end that a check closed: that was known at once', () => [fault([opened(at(-20), 'away', { past: true }), closed(at(-5))]), live(at(3))], [], ['away']],
    ['a restart without its end, and nothing shows when it was written', () => [fault([opened(at(-3), 'Server restarted', { past: true })], { closed: null }), live(at(3))], [], []],
    ['a restart that was written down without its end', () => [fault([opened(at(-3), 'Server restarted', { past: true })], { closed: null }), live(at(-2))], [['Tablet quiet', 'warn', true]], ['Server restarted']],
    ...['starter-restart', 'update-put-back'].map((reason) => [`an outage does not show itself when what was written after it is another one of the past: ${reason}`, () => [outage(at(-9), at(-7)), fault([opened(at(-5), 'back', { past: true }), closed(at(-4), reason)]), live(at(3))], [], []]),
    ['closed twice: the first closing counts', () => [fault([opened(at(-20), 'x'), closed(at(-5)), closed(at(20))])], [], ['x']],
    ['its closing is missing, and the row has the one from before it came back', () => [fault([opened(at(-5), 'x')], { closed: at(-12) })], [['x', 'warn', true]], []],
    ['closed afterwards with an earlier time: nobody knew that it was over', () => [fault([opened(at(-20), 'Database down', { severity: 'critical' }), closed(at(-2), 'database-back')]), live(at(3))], [['Database down', 'critical', false]], []],
    ['the closing is only on the row, and a later check shows it', () => [fault([opened(at(-20), 'x')], { closed: at(-5) }), live(at(-4))], [['Tablet quiet', 'warn', true]], ['x']],
    ['the closing is only on the row, and nothing shows when it was known', () => [fault([opened(at(-20), 'x')], { closed: at(-5) }), live(at(3))], [['x', 'warn', false]], []],
    ['an opening that holds no title: the one of today, and nothing about how bad it was', () => [fault([opened(at(-4), null)])], [['the title of today', null, true]], []],
    ['its closing was never written, and it came back', () => [fault([opened(at(-60), 'first'), again(at(-20), 'second'), closed(at(-10))])], [], ['second']],
    ['got worse with another title', () => [fault([opened(at(-9), slow), ev(at(-3), 'severity', { to: 'critical', title: 'Database slow: 4200 ms' })])], [['Database slow: 4200 ms', 'critical', true]], []]
];
for (const [name, faults, open, over] of FAULTS) {
    test(`known at that moment, a fault: ${name}`, async () => assert.deepEqual(faultsOf(await known({ faults: faults() })), [open, over]));
}

test('a false alarm counts from the moment it was marked, for the time it was marked in, also when the answer was changed later', async () => {
    const quiet = async (...events) => plain((await known({ faults: [fault([opened(at(-20)), ...events].map((e) => ({ ...e, id: nextId++ })))] })).open.map((f) => f.quiet));
    assert.deepEqual([await quiet(marked(at(20))), await quiet(marked(at(-5))), await quiet(marked(at(-5)), marked(at(20), 'correct')), await quiet(marked(T0))], [[false], [true], [true], [false]]);
    assert.deepEqual([await quiet(marked(at(-9)), marked(at(-5), 'correct')), await quiet(closed(at(-15)), again(at(-9), 'second'), marked(at(-5)))], [[false], [true]]);
    assert.deepEqual(await quiet(closed(at(-15)), marked(at(-9, 55)), again(at(-9, 50), 'second')), [false]);
    // a quiet one takes no part of the twin's rules, the same as in the playback
    const st = await known({ faults: [fault([opened(at(-20)), marked(at(-5)), marked(at(20), 'correct')], { kind: 'down', subject: 'kiosk' })] });
    assert.deepEqual([st.incidents.length, st.o.kioskDown], [0, null]);
});

test('the title of today is told as that, and faults without their history are never told as none', async () => {
    assert.equal((await known({ faults: [fault([opened(at(-4), null)])] })).open[0].later, true);
    assert.equal((await known({ faults: [fault([opened(at(-4))])] })).open[0].later, undefined);
    const st = await known({ faults: [fault([opened(at(-4))])], broken: ['incident_events'] });
    assert.deepEqual([st.open.length, st.reasons.faults], [0, 'unread']);
    assert.equal((await known({ faults: [fault([opened(at(4))])], broken: ['incident_events'] })).reasons.faults, null, 'it had not opened yet');
});

// ---- the checks that were known ----

const db = (...list) => ({ health: list.map(([t, status]) => check(t, status)) });
const step = (t, state, ms) => walk(t, state, ['db', 'ok', 5], ['save', state === 'down' ? 'down' : 'ok', ms]);
const said = (st) => plain([st.health.map((c) => [c.key, c.status])[0] || st.reasons.database, st.walk ? st.o.state : st.reasons.walk, st.snap ? st.o.alarms : st.reasons.snap]);
// name, the rows, what was known of the database check, the visitor path check and the snapshot
const none = 'not-recorded';
const CHECKS = [
    ['the newest check before the moment counts', db([at(-7), 'ok'], [at(-2), 'warn'], [at(3), 'down']), [['database', 'warn'], none, none]],
    ['a check with the stamp of this second may be younger', { ...db([at(-5), 'ok'], [T0, 'down']), snaps: [snap(at(-5)), snap(T0, 'detection-off')] }, [['database', 'ok'], none, 'on']],
    // a health round and its snapshot are written when the slowest check has answered, and that has 20 s
    ['a round that began 20 s before', { ...db([at(-5), 'ok'], [at(0, -20), 'down']), snaps: [snap(at(-5)), snap(at(0, -20), 'detection-off')] }, [['database', 'down'], none, 'detection-off']],
    ['a round that began 19 s before', { ...db([at(-5), 'ok'], [at(0, -19), 'down']), snaps: [snap(at(-5)), snap(at(0, -19), 'detection-off')] }, [['database', 'ok'], none, 'on']],
    ['only checks that were still running', { ...db([at(0, -19), 'down']), walks: [step(at(0, -3), 'down', 5000)], snaps: [snap(at(0, -19))] }, Array(3).fill('running')],
    ['nobody knows whether a newer path check had its answer', { walks: [step(at(-5), 'ok', 400), step(at(0, -20), 'down', 6000)], broken: ['step_detail'] }, [none, 'unread', none]],
    ['the same, and the newer one began after it', { walks: [step(at(-5), 'ok', 400), step(at(1), 'down', 6000)], broken: ['step_detail'] }, [none, 'ok', none]],
    ['a path check that was still running', { walks: [step(at(-5), 'ok', 400), step(at(0, -3), 'down', 2100)] }, [none, 'ok', none]],
    ['a path check whose save had no answer took 15 s', { walks: [step(at(-5), 'ok', 400), step(at(0, -9), 'down', null)] }, [none, 'ok', none]],
    ['nothing in the 15 minutes before', { ...db([at(-40), 'ok']), walks: [step(at(-40), 'ok', 400)], snaps: [snap(at(-40))] }, [none, none, none]],
    // each part has its own oldest row: the path checks and the snapshots go after 8 days, the health checks after 30
    ['only what is gone is no longer kept', { ...db([at(-2), 'ok']), oldest: { walk: at(600), snap: at(600) } }, [['database', 'ok'], 'no-longer-kept', 'no-longer-kept']],
    ['the oldest row is from the quarter hour before, so an older one may be gone', { oldest: { database: at(-14), walk: at(-14), snap: at(-14) } }, ['not-there', 'no-longer-kept', 'no-longer-kept']],
    ['a table with no rows', { oldest: { database: null, walk: null, snap: null } }, ['not-there', 'no-longer-kept', 'no-longer-kept']],
    ['nothing can be read', { broken: ['FROM health_check_results', 'FROM maintenance_', 'FROM incidents'] }, Array(3).fill('unread')],
    ['only the oldest rows cannot be read', { ...db([at(-2), 'ok']), broken: ['MIN('] }, [['database', 'ok'], 'unread', 'unread']],
    ['with the anomaly check switched off nobody looked for faults', { snaps: [snap(at(-2), 'detection-off')] }, [none, none, 'detection-off']]
];
for (const [name, rows, want] of CHECKS) test(`known at that moment, the checks: ${name}`, async () => assert.deepEqual(said(await known(rows)), want));

test('rows that are not there are only called deleted when they are older than their part keeps them', async (t) => {
    const settings = require('../../backend/features/aiops/settings'), later = { oldest: { database: at(600), kiosk: at(600), walk: at(600), snap: at(600) } };
    const said3 = async (now, keep) => said(await known(later, { now, keep }));
    assert.deepEqual(await said3(T + DAY), Array(3).fill('not-there'), 'the recording began after it');
    assert.deepEqual(await said3(T + 40 * DAY), Array(3).fill('no-longer-kept'));
    t.mock.method(settings, 'read', () => ({ retentionDays: 3, keepIncidentsDays: 7 }));
    assert.deepEqual(await said3(T + 4 * DAY, null), ['no-longer-kept', 'not-there', 'not-there'], 'the System Health checks have a setting');
    const faults = async (now) => (await known({}, { now, keep: null })).reasons.faults;
    assert.deepEqual([await faults(T + 7 * DAY), await faults(T + 7 * DAY + 1)], [null, 'no-longer-kept'], 'and so have the closed incidents');
    const { all } = await words(later, rowOf(), { now: T + DAY });
    assert.equal(all.filter((l) => l === 'No check of that time is recorded.').length, 4);
});

test('each part that cannot be read is told on its own, and the others stay', async () => {
    const rows = { health: [check(at(-2)), check(at(-2), 'warn', 'kiosk')], walks: [step(at(-5), 'ok', 400)], snaps: [snap(at(-2))], faults: [fault([opened(at(-4))])] };
    const without = async (...broken) => { const st = await known({ ...rows, broken }), r = st.reasons; return [r.database, r.kiosk, r.walk, r.snap, r.faults].map((x) => x === 'unread'); };
    assert.deepEqual(await without(), [false, false, false, false, false]);
    assert.deepEqual(await without('FROM health_check_results'), [true, true, false, false, false]);
    assert.deepEqual(await without('FROM maintenance_checks'), [false, false, true, false, false]);
    assert.deepEqual(await without('FROM maintenance_snapshots'), [false, false, false, true, false]);
    assert.deepEqual(await without('FROM incidents'), [false, false, false, false, true]);
});

const lost = (t) => ({ id: 500 + nextId++, server: 'main', received_at: new Date(t), outcome: 'error', feedback_id: null, line_ms: 5, gate_ms: 2, save_ms: 40, reply_ms: 3, committed_at: null }); // another sign off that was not saved
test('the answer has the other sign offs that were not saved, up to its moment and in the hour after it, and null when that read failed', async () => {
    const part = (o) => o && [o.before, o.after].map((x) => [x.state, x.why, x.n]);
    const others = [lost(at(-9)), lost(at(-3)), lost(at(4)), lost(at(59)), lost(at(61))], of = async (rows, options) => part((await around(rows, options)).data.others);
    assert.deepEqual(await of({ others }), [['unsaved', null, 2], ['unsaved', null, 2]]);
    assert.deepEqual(await of({ others: others.slice(0, 3) }, { now: at(20) }), [['unsaved', null, 2], ['unsaved', null, 1]]);
    assert.deepEqual(await of({ others }, { now: at(20) }), [['unsaved', null, 2], ['unread', 'clock', 0]], 'one that came in 39 minutes ahead of now');
    assert.deepEqual(await of({ others, alone: [at(-5)] }), [['unsaved', null, 1], ['unsaved', null, 2]], 'a saved feedback without a journey ends the row');
    assert.deepEqual(await of({}), [['none', null, 0], ['none', null, 0]], 'its own row is no other one');
    // the journeys of that time, and the feedback that is only needed when one was not saved
    const broken = await around({ others, broken: ['received_at >'] });
    assert.deepEqual([broken.data.others, broken.moment.at], [null, T]);
    assert.deepEqual([await of({ others, broken: ['FROM feedback f'] }), await of({ broken: ['FROM feedback f'] })], [null, [['none', null, 0], ['none', null, 0]]]);
});

test('without known the twin draws what was there, and gets nothing of the first part', async () => {
    const { data } = await around({ faults: [outage(at(-5), at(4))], health: [check(T0)] }), st = page.pb.stateAt(data, T);
    assert.deepEqual([st.incidents.map((f) => f.title).join(), st.health.length, st.open, st.over, st.reasons], ['Database was away', 1, undefined, undefined, undefined]);
});

// ---- what was found out afterwards ----

const since = (events, start) => fault(events, { since: iso(start) });
const paused = (more) => fault([opened(at(-20), 'away', { past: true }), closed(at(-10), 'database-back'), again(at(12), 'away', { past: true, stillDown: { pauses: [[iso(at(-10)), iso(at(12))]] } }), closed(at(15), 'database-back')], more);
const twice = (start) => since([opened(at(5), 'first'), closed(at(10)), again(at(20), 'second')], start);
// name, the fault, [title, minutes to its start, whether it was going on at the moment] of each time it opened after it
const LATER = [
    ['found 10 minutes later, it had begun before', () => since([opened(at(10), 'x')], at(-2)), [['x', -2, true]]],
    ['found on Monday, it had begun on Friday', () => since([opened(at(4 * 24 * 60 - 5), 'x')], at(-2)), [['x', -2, true]]],
    ['found after more than 4 days', () => since([opened(at(4 * 24 * 60 + 5), 'x')], at(-2)), []],
    ['it began after the sign off, or before it: no row says when it was fine', () => since([opened(at(95), 'x')], at(90)), [['x', 90, null]]],
    ['open at the moment, so it stands in the first part', () => since([opened(at(-5), 'x')], at(-6)), []],
    ['its start was not kept, so nobody can tell', () => fault([opened(at(10), 'x')]), [['x', null, null]]],
    ['the start on the row belongs to the newest opening', () => twice(at(18)), [['first', null, null], ['second', 18, null]]],
    ['a start before the time it was open earlier fits none', () => twice(at(-5)), [['first', null, null], ['second', null, null]]],
    ['a start after its opening fits none', () => twice(at(25)), [['first', null, null], ['second', null, null]]],
    ['an outage over the moment, but this sign off was saved', () => outage(at(-5), at(4)), [['Database was away', -5, false]]],
    ['an outage that had ended before', () => outage(at(-9), at(-2)), [['Database was away', -9, false]]],
    ['it is over and its end is not recorded', () => fault([opened(at(-3), 'x', { past: true })], { closed: null }), [['x', -3, null]]],
    ['the same, and it began after the sign off', () => fault([opened(at(3), 'x', { past: true })], { closed: null }), [['x', 3, false]]],
    ['the checks paused around the moment', () => paused({ kind: 'down' }), [['away', -20, false], ['away', 12, null]]]
];
const minutes = (t) => (t === null ? null : (t - T0) / MIN);
const later = ({ data }) => data.incidents.flatMap((f) => f.stretches.filter((s) => 'during' in s).map((s) => [s.title, minutes(s.began), s.during]));
for (const [name, one, want] of LATER) test(`found out afterwards: ${name}`, async () => assert.deepEqual(later(await around({ faults: [one()], health: [check(at(1))] })), want));

test('the start that the reliability figures keep belongs to its own opening, and when they cannot be read that is said', async () => {
    const f = twice(at(18)), first = f.events[0].id, asked = [];
    const both = plain(await past.around('41', { ask: database({ faults: [f], health: [check(at(1))], episodes: [{ event_id: first, t: at(-1) }] }, asked), now: () => T + DAY }));
    assert.deepEqual([later(both), both.data.starts], [[['first', -1, true], ['second', 18, null]], true]);
    assert.deepEqual(asked.find(([sql]) => sql.includes('reliability_episodes'))[1], [[first, f.events[2].id]]);
    const without = await around({ faults: [f], broken: ['reliability_episodes'] });
    assert.deepEqual([later(without), without.data.starts], [[['first', null, null], ['second', 18, null]], false]);
});

// Whether a later fault was there at the sign off. The first check that failed is the latest time it can have begun, and the last
// good one before it the earliest
const FAILED = { outcome: 'error', feedback_id: null, committed_at: null };
const looks = (key, ...list) => list.map(([m, status = 'down']) => check(at(m), status, key)), runs = (key, ...list) => list.map(([m, state = 'down', tested]) => walk(at(m), state, [key, state, 400, undefined, tested && iso(at(tested))]));
const shut = (inc, m) => ({ ...inc, events: [...inc.events, closed(at(m))] }); // the same fault, closed m minutes after the sign off
const on = (what, open, start, more) => ({ ...since([opened(at(open), 'x', { severity: 'critical' })], at(start)), ...what, ...more });
const KIOSK = { kind: 'down', subject: 'kiosk' }, SLOW = { kind: 'slow', subject: 'database' }, MAILS = { kind: 'down', subject: 'email' }, SAVE = { detector: 'path', kind: 'fault', subject: 'save', state: 'down' }, WALL = { detector: 'path', kind: 'fault', subject: 'wall' };
const away = (from, to, more, end) => { const o = outage(at(from), at(to)); Object.assign(o.events[1].detail, end); return { faults: [{ ...o, ...more }] }; };
// name, the rows, what the row of the sign off says, [during, the last good check, the first that failed] and what else is told
const PLACED = [
    ['between the last good check and the first failed one', { faults: [on(KIOSK, 10, 5)], health: looks('kiosk', [-5, 'ok'], [5], [10]) }, {}, [null, -5, 5]],
    ['a good check after it', { faults: [on(KIOSK, 10, 5)], health: looks('kiosk', [-5], [1, 'ok'], [5], [10]) }, {}, [false, 1, 5]],
    ['a path check that still ran at the sign off', { faults: [on({ ...SAVE, subject: 'start' }, 31, -0.05)], walks: [walk(at(-0.05), 'down', ['start', 'down', 10000]), ...runs('start', [31])] }, {}, [null, null, -0.05]],
    ['a path check that ended within half a second of the sign off, because a row has whole seconds', { faults: [on({ ...SAVE, subject: 'start' }, 5.5, -0.2)], walks: [walk(at(-0.2), 'down', ['start', 'down', 11800]), ...runs('start', [5])] }, {}, [null, null, -0.2]],
    ['one that ended a second before it', { faults: [on({ ...SAVE, subject: 'start' }, 5.5, -0.2)], walks: [walk(at(-0.2), 'down', ['start', 'down', 11000]), ...runs('start', [5])] }, {}, [true, null, -0.2, { last: 5 }]],
    ['a round that still ran at the sign off, and its row is not there', { faults: [on(KIOSK, 9, -0.1)], health: looks('kiosk', [9]) }, {}, [null, null, -0.1]],
    ['a path check of the same second that was fine', { faults: [on({ ...SAVE, subject: 'start' }, 10, 5)], walks: runs('start', [0.01, 'ok'], [5], [10]) }, {}, [null, 0.01, 5]],
    ['it was saved, and nobody knows when its answer went out', away(-5, 4, { seen: at(3) }), { reply_ms: null }, [true, null, -5, { last: 3 }]],
    ['an outage, and a round after its last failed look was saved', { ...away(-8, 1, { seen: at(-1) }), health: looks('database', [-10, 'ok'], [0.9], [5, 'ok']) }, FAILED, [true, -10, -8, { last: 0.9 }]],
    ['the same, and that round can have run before the sign off', { ...away(-8, 1, { seen: at(-1) }), health: looks('database', [-10, 'ok'], [0.2], [5, 'ok']) }, FAILED, [null, -10, -8, { last: 0.2 }]],
    ['a failed round after the end of an outage is not in it', { ...away(-8, 1, { seen: at(-1) }), health: looks('database', [-10, 'ok'], [2], [5, 'ok']) }, FAILED, [null, -10, -8, { last: -1 }]],
    ['a look after the last failed round', { ...away(-8, 4, { seen: at(3) }), health: looks('database', [-10, 'ok'], [-7], [5, 'ok']) }, FAILED, [true, -10, -8, { last: 3 }]],
    ['an outage whose last look is not kept, and a failed round', { ...away(-8, 14, { seen: at(30) }), health: looks('database', [-10, 'ok'], [-3], [15, 'ok']) }, FAILED, [true, -10, -8, { last: null }]],
    ['the same, and the round is newer than the pause before its end', { ...away(-8, 1, { seen: at(30) }), health: looks('database', [-10, 'ok'], [0.9], [5, 'ok']) }, FAILED, [true, -10, -8, { last: null }]],
    ['nobody saw its end, and a round failed after its last look', { ...away(-20, -5, {}, { endKnown: false, answeredBy: iso(at(15)) }), health: looks('database', [-3], [16, 'ok']) }, FAILED, [null, null, -20, { last: -3, answeredBy: 15 }]],
    ['a round that ended in the 20 seconds before the sign off, and the next one', { faults: [on(KIOSK, 9, -0.1)], health: looks('kiosk', [-0.1], [4], [9]) }, {}, [true, null, -0.1, { last: 9 }]],
    ['a round of the same second', { faults: [on(KIOSK, 9, 0)], health: looks('kiosk', [0], [4], [9]) }, {}, [null, null, 0]],
    ['a slow answer is a good check too, and one that did not look is none', { faults: [on(KIOSK, 10, 5)], health: looks('kiosk', [1, 'warn'], [3, 'off'], [5], [10]) }, {}, [false, 1, 5]],
    ['the checks of another part say nothing', { faults: [on(KIOSK, 10, 5)], health: [...looks('kiosk', [5], [10]), ...looks('database', [1, 'ok'])] }, {}, [null, null, 5]],
    ['failed on both sides of it', { faults: [on(KIOSK, 2, -3)], health: looks('kiosk', [-8, 'ok'], [-3], [2]) }, {}, [true, -8, -3, { last: 2 }]],
    ['the first answer about the mail login that failed was there at about the same moment', { faults: [on(MAILS, 5, -0.2)], health: looks('email', [-5, 'ok'], [-0.2], [5]) }, {}, [null, -5, -0.2, { old: 5 }]],
    ['the last one that failed ran before it', { faults: [shut(on(KIOSK, 0.5, -7), 13)], health: looks('kiosk', [-12, 'ok'], [-7], [-2], [3, 'ok'], [8, 'ok']) }, {}, [null, -12, -7, { last: -2 }]],
    ['the same, and one failed again before it closed', { faults: [shut(on(KIOSK, 0.5, -7), 30)], health: looks('kiosk', [-12, 'ok'], [-7], [-2], [3, 'ok'], [8], [13, 'ok']) }, {}, [null, -12, -7]],
    ['the same, and it was not closed: its later checks are not read', { faults: [on(KIOSK, 0.5, -7)], health: looks('kiosk', [-12, 'ok'], [-7], [-2], [3, 'ok']) }, {}, [null, -12, -7]],
    ['the same, and it closed after the hour', { faults: [shut(on(KIOSK, 0.5, -7), 70)], health: looks('kiosk', [-12, 'ok'], [-7], [-2], [3, 'ok']) }, {}, [null, -12, -7]],
    // the server started again between two failed checks, so its alarm only counted from the second one
    ['a check had failed before the first one that the alarm counted', { faults: [on(KIOSK, 9, 4)], health: looks('kiosk', [-10, 'ok'], [-5], [4], [9]) }, {}, [true, -10, -5, { last: 9 }]],
    ['the same, and more than 15 minutes lie between them: that one can have been another fault', { faults: [on(KIOSK, 45, 40)], health: looks('kiosk', [-10, 'ok'], [-3], [2], [40], [45]) }, {}, [null, -10, 40]],
    ['the same, and only some of them came shortly before it', { faults: [on(KIOSK, 45, 40)], health: looks('kiosk', [-3], [2], [30], [35], [40], [45]) }, {}, [null, null, 30]],
    ['the same, and one between them was fine', { faults: [on(KIOSK, 9, 4)], health: looks('kiosk', [-10], [-5, 'ok'], [4], [9]) }, {}, [null, -5, 4]],
    ['the checks cannot be read, and it had failed before', { faults: [on(KIOSK, 5, -3)], broken: ['FROM health_check'] }, {}, [null, null, -3, { last: null }]],
    ['its path checks are gone: nobody knows when the last one before the opening failed', { faults: [on({ ...SAVE, subject: 'start' }, 5, -3)] }, {}, [null, null, -3]],
    ['the same, and it is closed', { faults: [shut(on({ ...SAVE, subject: 'start' }, 5, -3), 20)] }, {}, [null, null, -3, { last: null }]],
    ['the same, and it had begun long before: the checks of that time are not read', { faults: [shut(on({ ...SAVE, subject: 'start' }, 5, -300), 20)] }, {}, [null, null, -300]],
    ['a slow database: every check between its start and its opening was slow', { faults: [on(SLOW, 5, -3)], health: looks('database', [-3, 'ok'], [2, 'ok'], [5, 'ok']) }, {}, [true, null, -3, { last: 5 }]],
    ['a slow database, and its opening is the only thing after it: the last slow one is not named', { faults: [on(SLOW, 5, -3)], health: looks('database', [-3, 'ok'], [-1, 'ok'], [6, 'ok']) }, {}, [null, null, -3]],
    ['a slow database without the rows of its checks', { faults: [on(SLOW, 5, -3)] }, {}, [null, null, -3]],
    ['a slow database: a fast check before it is not named as one', { faults: [on(SLOW, 10, 5)], health: looks('database', [1, 'ok'], [5, 'ok'], [10, 'ok']) }, {}, [null, null, 5]],
    // a hole of more than 15 minutes between the two checks around it: an alarm counts them in a row all the same
    ['the last check before a night failed, and the first one after the sign off', { faults: [on(KIOSK, 7, -600)], health: looks('kiosk', [2], [7]) }, {}, [null, null, -600, { gap: [-600, 2] }]],
    ['the same, and a check of the morning had failed too: nobody knows more than that one', { faults: [on(KIOSK, 7, -600)], health: looks('kiosk', [-3], [2], [7]) }, {}, [true, null, -3, { last: 7 }]],
    ['15 minutes between the two', { faults: [on(KIOSK, 7, -13)], health: looks('kiosk', [-13], [2], [7]) }, {}, [true, null, -13, { last: 7 }]],
    ['16 minutes', { faults: [on(KIOSK, 7, -14)], health: looks('kiosk', [-14], [2], [7]) }, {}, [null, null, -14, { gap: [-14, 2] }]],
    ['a hole before the checks around it: it had begun by the first one after the hole', { faults: [on(KIOSK, 7, -30)], health: looks('kiosk', [-40, 'ok'], [-30], [-8], [-3], [2], [7]) }, {}, [true, -40, -8, { last: 7 }]],
    ['the path checks left this step out', { faults: [on({ ...SAVE, subject: 'questions' }, 6, -600)], walks: runs('questions', [-4, 'skipped'], [1], [6]) }, {}, [null, null, -600, { gap: [-600, 1] }]],
    ['a check at the same moment is neither before nor after it, but it is there: only the pause is named', { faults: [on(KIOSK, 45, -25)], health: looks('kiosk', [-25], [0], [40], [45]) }, {}, [null, null, -25, { gap: [-25, 0] }]],
    ['the same, and the pause came after it', { faults: [on(KIOSK, 45, -10)], health: looks('kiosk', [-10], [0], [40], [45]) }, {}, [null, null, -10, { gap: [0, 40] }]],
    ['the same, without a pause', { faults: [on(KIOSK, 16, -10)], health: looks('kiosk', [-10], [0], [11], [16]) }, {}, [true, null, -10, { last: 16 }]],
    ['an answer about the mail login that can be older than the sign off is there all the same', { faults: [on(MAILS, 20, -5)], health: looks('email', [-5], [4], [13], [20]) }, {}, [true, null, -5, { last: 20, old: 5 }]],
    ['a pause with an answer of the save in it that has no time: a check is recorded there', { faults: [on(SAVE, 45, -25)], walks: runs('save', [-25], [5, 'ok', null], [40], [45]) }, FAILED, [null, null, -25]],
    ['a slow database, and a night before it', { faults: [on(SLOW, 6, -600)], health: looks('database', [1, 'ok'], [6, 'ok']) }, {}, [null, null, -600, { gap: [-600, 1] }]],
    ['a slow database, and a night after it', { faults: [on(SLOW, 600, -5)], health: looks('database', [-5, 'ok']) }, {}, [null, null, -5]],
    ['a kind without rows of its own: the rounds show that the kiosk looked', { faults: [on({ detector: 'tablets', kind: 'offline', subject: 'tablet-2' }, 600, -5)], health: looks('database', [-3, 'ok'], [2, 'ok']) }, {}, [true, null, -5, { last: null }]],
    ['the same, and nobody looked after it', { faults: [on({ detector: 'tablets', kind: 'offline', subject: 'tablet-2' }, 600, -5)], health: looks('database', [-3, 'ok']) }, {}, [null, null, -5, { last: null }]],
    ['the same, and nobody looked before it', { faults: [on({ detector: 'tablets', kind: 'offline', subject: 'tablet-2' }, 600, -600)], health: looks('database', [2, 'ok']) }, {}, [null, null, -600, { last: null }]],
    ['a check between them that did not get to the save says nothing', { faults: [on(SAVE, 9, 4)], walks: runs('save', [-10, 'ok', -10], [-3], [1, 'skipped'], [4], [9]) }, FAILED, [true, -10, -3, { last: 9 }]],
    ['an answer of the save between them without the time of its test can be a good one', { faults: [on(SAVE, 9, -3)], walks: runs('save', [-3], [1, 'ok', null], [4], [9]) }, FAILED, [null, null, -3]],
    ['such an answer between an older failed check and the first one of the alarm: the older one can be another fault', { faults: [on(SAVE, 10, 5)], walks: runs('save', [-10], [-5, 'ok', null], [5], [10]) }, FAILED, [null, null, 5]],
    ['a save test that is used again was fine at its own time', { faults: [on(SAVE, 35, 30)], walks: runs('save', [-30, 'ok'], [0.7, 'ok', -30], [25, 'ok', -30], [30], [35]) }, FAILED, [null, -30, 30]],
    ['the same, and the sign off came before that test', { faults: [on(SAVE, 35, 30)], walks: runs('save', [1, 'ok'], [25, 'ok', 1], [30], [35]) }, FAILED, [false, 1, 30]],
    ['a pass of the save without the time of its test proves nothing', { faults: [on(SAVE, 10, 5)], walks: runs('save', [1, 'ok', null], [5], [10]) }, FAILED, [null, null, 5]],
    ['the photo folders are tried in every check', { faults: [fault([opened(at(10), 'x')], { ...SAVE, since: iso(at(5)) })], walks: runs('save', [1, 'ok', -30], [5, 'warn'], [10, 'warn']) }, FAILED, [false, 1, 5]],
    ['an error whose save was found later does not show that the database worked', away(-5, 4, { seen: at(3) }), { outcome: 'error' }, [true, null, -5, { last: 3 }]],
    ['the same for a save fault', { faults: [on(SAVE, 10, 5)], walks: runs('save', [-5, 'ok'], [5], [10]) }, { outcome: 'error' }, [null, -5, 5]],
    ['a good answer about the mail login can be 5 minutes old', { faults: [on(MAILS, 20, 15)], health: looks('email', [-25, 'ok'], [5.2, 'ok'], [15], [20]) }, {}, [null, 5.2, 15, { old: 5 }]],
    ['the same, and it is from after the sign off all the same', { faults: [on(MAILS, 20, 15)], health: looks('email', [5.5, 'ok'], [15], [20]) }, {}, [false, 5.5, 15, { old: 5 }]],
    ['a failed answer about it can be as old', { faults: [shut(on(MAILS, 2, -8), 9)], health: looks('email', [-30, 'ok'], [-8], [2]) }, {}, [null, -30, -8, { last: 2, old: 5 }]],
    ['the same, and it is from after the sign off all the same', { faults: [on(MAILS, 2, -8)], health: looks('email', [-30, 'ok'], [-8], [2], [5.5]) }, {}, [true, -30, -8, { last: 5.5, old: 5 }]],
    ['a round is written down when its checks have ended: it was fine some seconds after it', { faults: [on(KIOSK, 10, 5)], health: looks('kiosk', [0.2, 'ok'], [5], [10]) }, {}, [null, 0.2, 5]],
    ['the same, and it failed some seconds after it', { faults: [shut(on(KIOSK, 1, -5), 9)], health: looks('kiosk', [-10, 'ok'], [-5], [0.2], [3, 'ok']) }, {}, [null, -10, -5, { last: 0.2 }]],
    ['the mail login, half an hour apart', { faults: [on(MAILS, 20, 15)], health: looks('email', [-15, 'ok'], [15], [20]) }, {}, [null, -15, 15, { old: 5 }]],
    ['an outage that came again: its row has the last failed check of the newer one', away(-5, 4, { seen: at(30) }), FAILED, [null, null, -5, { last: null }]],
    ['the same, long before its end', away(-5, 14, { seen: at(30) }), FAILED, [true, null, -5, { last: null }]],
    ['an outage over a sign off that was not saved, and its last failed check ran before it', away(-5, 4, { seen: at(-1) }), FAILED, [null, null, -5, { last: -1 }]],
    ['the same, and it ran after it', away(-5, 4, { seen: at(3) }), FAILED, [true, null, -5, { last: 3 }]],
    ['an outage over a sign off that was saved', away(-5, 4, { seen: at(3) }), {}, [false, null, -5, { saved: true, last: 3 }]],
    ['the same, and it had failed for the last time before', away(-5, 4, { seen: at(-1) }), {}, [false, null, -5, { saved: true, last: -1 }]],
    ['a save after the answer says nothing about the moment', away(-5, 4, { seen: at(3) }), { outcome: 'saved_late', reply_ms: null, committed_at: new Date(at(1)) }, [true, null, -5, { last: 3 }]],
    ['an outage without its end on record, and a round after the sign off failed too', { faults: [{ ...outage(at(-5), at(4)), events: outage(at(-5), at(4)).events.slice(0, 1) }], health: looks('database', [-5], [3]) }, FAILED, [null, null, -5, { last: null }]],
    ['nobody saw the end of an outage', away(-40, -10, {}, { endKnown: false, answeredBy: iso(at(15)) }), FAILED, [null, null, -40, { last: -10, answeredBy: 15 }]],
    ['the same, and the last failed check ran after it', away(-40, 5, {}, { endKnown: false, answeredBy: iso(at(15)) }), FAILED, [true, null, -40, { last: 5, answeredBy: 15 }]],
    ['the same, and this sign off was saved', away(-40, -10, {}, { endKnown: false, answeredBy: iso(at(15)) }), {}, [false, null, -40, { last: -10, answeredBy: 15 }]],
    ['the same, and the database had answered before', away(-40, -10, {}, { endKnown: false, answeredBy: iso(at(-3)) }), FAILED, [false, null, -40, { last: -10, answeredBy: -3 }]],
    ['an outage after it, and the database was fine before', { ...away(8, 12), health: looks('database', [-3, 'ok']) }, FAILED, [null, -3, 8]],
    ['a save fault, and the sign off failed', { faults: [on(SAVE, 10, 5)], walks: runs('save', [-5, 'ok'], [5], [10]) }, FAILED, [null, -5, 5]],
    ['a save fault, and the sign off was saved', { faults: [on(SAVE, 10, 5)], walks: runs('save', [-5, 'ok'], [5], [10]) }, {}, [false, -5, 5, { saved: true, last: 10 }]],
    ['photos that cannot be saved say nothing about this one', { faults: [fault([opened(at(10), 'x')], { ...SAVE, since: iso(at(5)) })], walks: runs('save', [-5, 'ok'], [5, 'warn'], [10, 'warn']) }, {}, [null, -5, 5]],
    ['a save fault over a sign off that was saved all the same', { faults: [on(SAVE, 5, -5)], walks: runs('save', [-10, 'ok'], [-5], [5]) }, {}, [false, -10, -5, { saved: true, last: 5 }]],
    ['a step that was skipped is no good check', { faults: [on(SAVE, 10, 5)], walks: runs('save', [1, 'skipped'], [5], [10]) }, FAILED, [null, null, 5]],
    ['a wall that stopped loading before it', { faults: [on(WALL, 5, -6)] }, {}, [true, -6, -6 + 190 / 60, { last: null }]],
    ['a wall that had just loaded its leaves', { faults: [on(WALL, 12, -1)] }, {}, [null, -1, -1 + 190 / 60]],
    ['a wall that loaded them after it', { faults: [on(WALL, 14, 3)] }, {}, [false, 3, 3 + 190 / 60]]
];
// One step of the path check has a failure and a warning, and the alarm tells them apart (WARNS)
const warnings = (key, ...list) => list.map(([m, tested = m]) => walk(at(m), 'warn', [key, 'warn', 400, WARNS[key], tested === null ? null : iso(at(tested))]));
const stepFault = (subject, severity, open, start) => on({ ...SAVE, subject, severity }, open, start, { events: [opened(at(open), 'x', { severity })] });
const mixed = (subject, severity, failed, warned, more) => ({ faults: [stepFault(subject, severity, 11, 6)], walks: [...runs(subject, ...failed.map((m) => [m])), ...warnings(subject, ...warned)].sort((a, b) => a.t - b.t), ...more });
PLACED.push(
    ['a check that only warned shows that the mail login worked', { faults: [on(MAILS, 17, 12)], health: looks('email', [7, 'warn'], [12], [17]) }, {}, [false, 7, 12, { old: 5 }]],
    ['the email of this sign off went out some time after it, so it only shows that the login worked by then', { faults: [on(MAILS, 9, -2)], health: looks('email', [-2], [3], [9]) }, { email_state: 'sent' }, [null, null, -2, { old: 5, took: true }]],
    ['a pause of the mail checks that ended right before the sign off', { faults: [on(MAILS, 9, -20)], health: looks('email', [-20], [-0.1], [6], [9]) }, {}, [null, null, -20, { old: 5 }]],
    ['a check in the same second, and then nobody looked', { faults: [on(KIOSK, 26, -4.83)], health: looks('kiosk', [-4.83], [0.01], [25.33], [30.33]) }, {}, [null, null, -4.83, { gap: [0.01, 25.33] }]],
    ['a check that can have run in the same second was the last one that failed', { faults: [shut(on(KIOSK, 5, -4.83), 12)], health: looks('kiosk', [-4.83], [20.5 / 60], [6, 'ok']) }, {}, [null, null, -4.83, { last: 0.34 }]],
    ['a slow database that was over soon: no row says which check was the last slow one', { faults: [shut(on(SLOW, 5, -3), 8)], health: looks('database', [-3, 'ok'], [-1, 'ok']) }, {}, [null, null, -3]],
    ['a tablet with the name of the kiosk server, and that server took the sign off', { faults: [on({ detector: 'tablets', kind: 'offline', subject: 'kiosk' }, 10, -4)], health: looks('database', [-5, 'ok'], [3, 'ok']) }, { server: 'kiosk' }, [true, null, -4, { last: null }]],
    ['the kiosk server took a sign off that the database did not save', { ...away(-5, 4, { seen: at(3) }) }, { ...FAILED, server: 'kiosk' }, [true, null, -5, { last: 3 }]],
    ['the kiosk server that took this sign off was there', { faults: [on(KIOSK, 3, -2)], health: looks('kiosk', [-2], [3]) }, { server: 'kiosk' }, [false, null, -2, { took: true }]],
    ['the mail login fails, two quick tries, and then a pause that begins after the sign off', { faults: [on(MAILS, 0.75, -4.83)], health: looks('email', [-4.83], [0.17], [5.17], [35.25]) }, {}, [null, null, -4.83, { old: 5 }]],
    ['the kiosk server failed right after the sign off, and then the PC slept', { faults: [on(KIOSK, 26, -4.83)], health: looks('kiosk', [-4.83], [0.17], [25.33], [30.33]) }, {}, [null, null, -4.83]],
    ['the same, and it was closed: the last check that failed ran after the sign off and explains nothing', { faults: [shut(on(KIOSK, 26, -4.83), 36)], health: looks('kiosk', [-4.83], [0.17], [25.33], [30.33], [35.33, 'ok']) }, {}, [null, null, -4.83]],
    ['the same, and it slept right before the sign off', { faults: [on(KIOSK, 26, -4.83)], health: looks('kiosk', [-4.83], [-0.01], [25.33], [30.33]) }, {}, [null, null, -4.83, { gap: [-0.01, 25.33] }]],
    ['no row of its checks since its start, which was before the hour and was read', { faults: [shut(on(KIOSK, 0.5, -60), 25)], health: [] }, FAILED, [null, null, -60, { last: null }]],
    ['a slow database, and the check in between got no answer', { faults: [shut(on(SLOW, 9, -14), 12)], health: looks('database', [-14, 'ok'], [-3], [4, 'ok'], [9, 'ok'], [12, 'ok']) }, FAILED, [null, null, -14]],
    ['a start screen that failed, and in between only a warning about the certificate', { faults: [stepFault('start', 'critical', 13, -9)], walks: runs('start', [-9], [-4, 'warn'], [8], [13]) }, FAILED, [null, null, -9]],
    ['the same, and the step was skipped', { faults: [stepFault('start', 'critical', 13, -9)], walks: runs('start', [-9], [-4, 'skipped'], [8], [13]) }, FAILED, [null, null, -9, { gap: [-9, 8] }]],
    ['the answer about the mail login comes a while after the time of its row', { faults: [on(MAILS, 9, -0.1)], health: looks('email', [-0.1], [4], [9]) }, {}, [null, null, -0.1, { old: 5 }]],
    ['a wall has one time for all of it, however long', { faults: [on(WALL, 25, -6)] }, {}, [true, -6, -6 + 190 / 60, { last: null }]],
    ['a tablet that was away for long, and System Health looked shortly before and after the sign off', { faults: [on({ detector: 'tablets', kind: 'offline', subject: 'tablet-2' }, 10, -40)], health: looks('database', [-5, 'ok'], [3, 'ok']) }, {}, [true, null, -40, { last: null }]],
    ['answers of the save without the time of their test, before its first check and after its opening', { faults: [on(SAVE, 9, -4)], walks: runs('save', [-20, 'ok', null], [-4], [4], [9], [12, 'ok', null]) }, FAILED, [true, null, -4, { last: 9 }]],
    ['such an answer, and it failed before the alarm counted', { faults: [on(SAVE, 10, 5)], walks: runs('save', [-14, 'ok', null], [-9], [5], [10]) }, FAILED, [true, null, -9, { last: 10 }]],
    ['a path check every 30 minutes found it before and after, and nobody looked in between', { faults: [stepFault('start', 'critical', 31, -29)], walks: runs('start', [-29], [1], [31]) }, FAILED, [null, null, -29, { gap: [-29, 1] }]],
    ['photos that cannot be saved, and between two of their checks saving itself failed', mixed('save', 'warn', [-24, -19, -14, -9, -4, 1], [[-29], [6], [11]]), FAILED, [null, null, 6]],
    ['sign offs that are not saved, and around it only the photo was not', mixed('save', 'critical', [-9, 6, 11], [[-4], [1]]), FAILED, [false, 1, 6]],
    ['the same, and the save test of these checks ran before it', mixed('save', 'critical', [-9, 6, 11], [[-4], [1, -4]]), FAILED, [null, -4, 6]],
    ['the same, and the time of the save test is not recorded', mixed('save', 'critical', [-9, 6, 11], [[-4, null], [1, null]]), FAILED, [null, null, 6]],
    ['a warning about the certificate says nothing about the start screen', mixed('start', 'critical', [-14, 6, 11], [[-9], [-4], [1]]), FAILED, [null, null, 6]],
    ['a warning without its reason says nothing either', mixed('start', 'critical', [-14, 6, 11], [], { walks: runs('start', [-14], [1, 'warn'], [6], [11]) }), FAILED, [null, null, 6]],
    ['a step that this version does not know', mixed('printer', 'critical', [-4, 1, 6, 11], []), FAILED, [true, null, -4, { last: 11 }]],
    ['questions that do not load, and around it the form opened without any', mixed('questions', 'critical', [-9, 6, 11], [[-4], [1]]), FAILED, [false, 1, 6]],
    ['a form without questions: a check that did not load them counts too', mixed('questions', 'warn', [-4, 1, 6], [[-9], [11]]), FAILED, [true, null, -9, { last: 11 }]],
    ['the check table is missing, and between two of these checks the database test failed', mixed('db', 'warn', [-9, -4, 1], [[-14], [6], [11]]), FAILED, [null, null, 6]],
    ['the database test failed, and without its table it was not run', mixed('db', 'critical', [-14, 6, 11], [[-9], [-4], [1]]), FAILED, [null, null, 6]]
);
for (const [name, rows, t, [during, good, began, more = {}]] of PLACED) test(`whether a later fault was there: ${name}`, async () => {
    const { data } = await around({ traces: [{ ...SIGN_OFF, ...t }], ...rows, health: rows.health || [] }, { of: t.feedback_id === null ? `t9-${T0}` : '41' }), [s] = data.incidents[0].stretches, near = (ms) => (ms === null || ms === undefined ? ms ?? null : Math.round(minutes(ms) * 100) / 100);
    assert.deepEqual([s.during, near(s.good), near(s.began), s.saved === true, 'last' in s ? near(s.last) : undefined, near(s.answeredBy), s.old && s.old / MIN, s.gap && s.gap.map(near), s.took],
        [during, good, Math.round(began * 100) / 100, more.saved === true, 'last' in more ? more.last : undefined, more.answeredBy ?? null, more.old, more.gap, more.took]);
});

// the two checks around the sign off that found it, the nearest ones that are surely from before and from after it. A fault can go
// and come back between them, so the page names them. name, the rows, [minutes before, minutes after]
const FOUND_BY = [
    ['the nearest ones', { faults: [on(KIOSK, 9, -5)], health: looks('kiosk', [-5], [-1], [4], [9]) }, [-1, 4]],
    ['a round that ended 12 seconds before it', { faults: [on(KIOSK, 9, -5)], health: looks('kiosk', [-5], [-0.2], [4], [9]) }, [-0.2, 4]],
    ['a round of the same second is neither', { faults: [on(KIOSK, 9, -5)], health: looks('kiosk', [-5], [0], [4], [9]) }, [-5, 4]],
    ['an answer about the mail login that was there at about the sign off is neither', { faults: [on(MAILS, 29, -10)], health: looks('email', [-10], [-0.2], [9], [29]) }, [-10, 9]],
    ['an outage, and a round after its last failed look was saved', { ...away(-8, 1, { seen: at(-1) }), health: looks('database', [-10, 'ok'], [0.9], [5, 'ok']) }, [-8, 0.9]],
    ['a round that can have begun before it is not one after it', { faults: [on(KIOSK, 9, -5)], health: looks('kiosk', [-5], [0.2], [9]) }, [-5, 9]],
    ['a mail answer that can be from before it', { faults: [on(MAILS, 9, -10)], health: looks('email', [-10], [3], [9]) }, [-10, 9]],
    ['a check every 10 minutes', { faults: [on({ ...SAVE, subject: 'start' }, 11, -9)], walks: runs('start', [-9], [1], [11]) }, [-9, 1]],
    ['a warning of the save check about itself is no failed save', { faults: [on(SAVE, 9, -5)], walks: runs('save', [-5], [2, 'warn'], [9]) }, [-5, 9]],
    ['a round that did not look at this part', { faults: [on(KIOSK, 9, -5)], health: looks('kiosk', [-5], [2, 'off'], [9]) }, [-5, 9]],
    ['one within a second of the sign off is neither, because its time is rounded', { faults: [on({ ...SAVE, subject: 'start' }, 7, -7)], walks: runs('start', [-7], [-0.02], [-0.01], [0.015], [7]) }, [-7, 7]],
    ['the first check ended in the second before it', { faults: [on({ ...SAVE, subject: 'start' }, 11, -0.02)], walks: runs('start', [-0.02], [11]) }, [-0, 11]],
    ['one that ended more than a second before it, and one that began more than a second after it', { faults: [on({ ...SAVE, subject: 'start' }, 31, -29)], walks: runs('start', [-29], [-0.1], [0.1], [31]) }, [-0.1, 0.1]],
    ['the row of the first one was not written', { faults: [on(KIOSK, 9, -5)], health: looks('kiosk', [4], [9]) }, [-5, 4]],
    ['a slow database, and a check that got no answer in between', { faults: [on(SLOW, 9, -3)], health: looks('database', [-3, 'ok'], [2], [4, 'ok'], [9, 'ok']) }, [-3, 4]],
    ['a slow database, and its opening is stored with the next full second', { faults: [on(SLOW, 4, -3)], health: looks('database', [-3, 'ok'], [4 + 0.5 / 60, 'ok']) }, [-3, 4]],
    ['an outage has its first and its last one', away(-5, 4, { seen: at(3) }), [-5, 3]],
    ['an outage whose row has the last one of an opening before', away(-5, 14, { seen: at(-30) }), [-5, null]],
    ['an outage whose end was seen, whatever else its record says', away(-5, 4, { seen: at(3) }, { answeredBy: iso(at(6)) }), [-5, 3]],
    ['an outage whose checks had paused before', ((o) => { o.faults[0].events[0].detail.stillDown = { pauses: [[iso(at(-4)), iso(at(-3))]] }; return o; })(away(-5, 4, { seen: at(3) })), [-5, 3]],
    ['an outage whose last one is not known', away(-5, 14, { seen: at(30) }), [-5, null]],
    ['a wall has one time for all of it', { faults: [on(WALL, 5, -6)] }, undefined],
    ['a check that could not save at all did not look at the photo', mixed('save', 'warn', [-4, 1], [[-9], [6], [11]]), [-9, 6]],
    ['a warning about the certificate is no failed start screen', mixed('start', 'critical', [-9, 6, 11], [[-4], [1]]), [-9, 6]],
    ['a form without questions counts the checks that did not load them', mixed('questions', 'warn', [-4, 6], [[-9], [1], [11]]), [-4, 1]]
];
for (const [name, rows, want] of FOUND_BY) test(`the checks before and after the sign off that found a fault: ${name}`, async () => {
    const { data } = await around({ traces: [{ ...SIGN_OFF, ...FAILED }], health: [], ...rows }, { of: `t9-${T0}` }), [s] = data.incidents[0].stretches;
    assert.deepEqual([s.during, s.found && s.found.map((t) => t && Math.round(minutes(t) * 10) / 10)], [true, want]);
});

test('one check in the second of the sign off, and the one after it left no row: nobody knows', async () => {
    const { after } = await words({ faults: [on({ ...SAVE, subject: 'start' }, 31, -29)], walks: runs('start', [-29], [-0.01]) });
    assert.match(after.find((l) => l.includes('A check found it.')), /It had begun by 10:01 am, and nobody knows whether it was there at this sign off\. It is not closed\.$/);
});

test('an outage whose last check that failed ran just before the sign off: its time is exact, so nobody knows', async () => {
    const during = async (seen) => (await around({ traces: [{ ...SIGN_OFF, ...FAILED }], health: [], ...away(-5, 4, { seen: at(seen) }) }, { of: `t9-${T0}` })).data.incidents[0].stretches[0].during;
    assert.deepEqual([await during(-0.005), await during(0.005)], [null, true]);
});

test('an outage whose last failed check is not known had it at most one pause of the checks before its end', async (t) => {
    const settings = require('../../backend/features/aiops/settings'), real = settings.read();
    const during = async (seconds) => { t.mock.method(settings, 'read', () => ({ ...real, intervalSeconds: seconds })); return (await around({ traces: [{ ...SIGN_OFF, ...FAILED }], ...away(-5, 10, { seen: at(30) }) }, { of: `t9-${T0}` })).data.incidents[0].stretches[0].during; };
    assert.deepEqual([await during(30), await during(300)], [true, null], 'three rounds of 5 minutes are longer than 5 minutes');
});

// a start that was not kept: only a check of the same part that was fine after the sign off shows that the fault came later
const noStart = (open, what, more) => fault([opened(at(open), 'x', { severity: 'critical' })], { ...what, ...more }), TWICE = fault([opened(at(10), 'x'), closed(at(12)), again(at(20), 'x')], { ...KIOSK, closed: null }), START = { ...SAVE, subject: 'start' };
// name, the rows, [during, the good check] of each opening
const FINE = [
    ['a good check after it', { faults: [noStart(10, KIOSK)], health: looks('kiosk', [-5, 'ok'], [1, 'ok'], [2, 'warn'], [5], [10]) }, [[false, 2]]],
    ['only a good check before it', { faults: [noStart(10, KIOSK)], health: looks('kiosk', [-5, 'ok'], [5], [10]) }, [[null, null]]],
    ['a good check of the same second', { faults: [noStart(10, KIOSK)], health: looks('kiosk', [0.01, 'ok'], [5], [10]) }, [[null, null]]],
    ['a good path check of the same second', { faults: [noStart(10, START)], walks: runs('start', [0.01, 'ok'], [5], [10]) }, [[null, null]]],
    ['the good steps of the same path checks', { faults: [noStart(10, START)], walks: [5, 10].map((m) => walk(at(m), 'down', ['db', 'ok', 5], ['start', 'down', 400])) }, [[null, null]]],
    ['a good check after it was found', { faults: [noStart(10, KIOSK)], health: looks('kiosk', [5], [10], [12, 'ok']) }, [[null, null]]],
    ['the good check of another part', { faults: [noStart(10, KIOSK)], health: looks('database', [1, 'ok']) }, [[null, null]]],
    ['a check that did not look', { faults: [noStart(10, KIOSK)], health: looks('kiosk', [1, 'off']) }, [[null, null]]],
    ['the checks cannot be read', { faults: [noStart(10, KIOSK)], broken: ['FROM health_check'] }, [[null, null]]],
    ['a slow part: no check says that it was fast', { faults: [noStart(10, { subject: 'kiosk' })], health: looks('kiosk', [1, 'ok']) }, [[null, null]]],
    ['a step of the visitor path', { faults: [noStart(10, START)], walks: runs('start', [1, 'ok'], [5], [10]) }, [[false, 1]]],
    ['a save test that ran after it, and was used again', { faults: [noStart(10, SAVE)], walks: runs('save', [1, 'ok', 1], [4, 'ok', 1], [7], [10]) }, [[false, 1]]],
    ['a save test from before it that was used again', { faults: [noStart(10, SAVE)], walks: runs('save', [-20, 'ok', -20], [1, 'ok', -20], [4, 'ok', -20], [10]) }, [[null, null]]],
    ['a passed save step that does not say when it was tested', { faults: [noStart(10, SAVE)], walks: runs('save', [1, 'ok', null], [10]) }, [[null, null]]],
    ['a photo fault: the folders are tried in every check', { faults: [fault([opened(at(10), 'x')], SAVE)], walks: runs('save', [1, 'ok', -20], [10, 'warn']) }, [[false, 1]]],
    ['a mail answer that can be from before it', { faults: [noStart(10, MAILS)], health: looks('email', [4, 'ok'], [10]) }, [[null, null]]],
    ['a mail answer that is surely from after it', { faults: [noStart(10, MAILS)], health: looks('email', [6, 'ok'], [10]) }, [[false, 6]]],
    ['a good check whose round can have begun before it', { faults: [noStart(10, KIOSK)], health: looks('kiosk', [0.3, 'ok'], [10]) }, [[null, null]]],
    ['two openings, each with its own good check', { faults: [TWICE], health: looks('kiosk', [5, 'ok'], [10], [15, 'ok'], [20]) }, [[false, 5], [false, 15]]]
];
for (const [name, rows, want] of FINE) test(`a later fault whose start was not kept: ${name}`, async () => {
    const { data } = await around({ ...rows, health: rows.health || [] });
    assert.deepEqual(data.incidents[0].stretches.map((s) => [s.began, s.during, s.good === undefined ? null : Math.round(minutes(s.good))]), want.map((w) => [null, ...w]));
});

test('a save fault that became a photo fault: the words of then, and only the ones of its events when path checks are gone or unread', async () => {
    const { PHOTO_FAILED } = require('../../backend/features/maintenance/saveCheck'), failed = (m) => step(at(m), 'down', null);
    const only = (m) => ({ t: at(m), state: 'warn', steps: [['db', 'ok', 5], ['save', 'warn', 400, PHOTO_FAILED]] });
    const save = (m) => fault([opened(at(m), 'Sign offs are not saved', { severity: 'critical' })], { detector: 'path', subject: 'save', state: 'warn' });
    const walks = [failed(-31), only(-20), only(-15), only(-10)], weaker = [['Sign offs are not saved', null, 'critical', null]];
    const read = async (rows, m = -30) => plain((await known({ faults: [save(m)], walks, ...rows })).open.map((f) => [f.title, f.titleAt && Math.floor(minutes(f.titleAt)), f.severity, f.evidence.state]));
    assert.deepEqual(await read({}), [['Photos cannot be saved', -15, 'critical', 'warn']]);
    for (const walk of [at(600), null]) assert.deepEqual(await read({ walks: [], oldest: { walk } }), weaker, 'all are gone');
    assert.deepEqual(await read({ oldest: { walk: at(-45) } }), weaker, 'the first ones that the alarm counted can be gone');
    for (const table of ['FROM maintenance_checks', 'step_detail', 'MIN(']) assert.deepEqual(await read({ broken: [table] }), weaker, table);
    assert.deepEqual(await read({}, -100), weaker, 'it opened before the stretch that is read');
    assert.equal((await known({ faults: [fault([opened(at(-30), 'x')])], broken: ['FROM maintenance_checks'] })).open[0].evidence.state, undefined, 'another fault has no state');
    // what its own events say stays: a photo fault that became a save fault
    const grew = { ...save(-30), events: [opened(at(-30), 'Photos cannot be saved'), ev(at(-12), 'severity', { to: 'critical', title: 'Sign offs are not saved (3 checks in a row)' })] };
    assert.deepEqual(await read({ faults: [grew], walks: [], oldest: { walk: at(600) } }), [['Sign offs are not saved (3 checks in a row)', -12, 'critical', null]]);
});

// A round of System Health that is not due for the mail login saves what a page got since the round before (healthRecorder.js), so
// that answer can be as old as the time between two rounds, which is 60 seconds to an hour
test('a pause that began before the rows that are read: only the hours that were read are told', async () => {
    // three failed checks in a row open the alarm, two of them in the evening before. The second one is not read
    const rows = (...before) => ({ faults: [fault([opened(at(3), 'x')], KIOSK, { since: at(-960), closed: null })].map((f) => ({ ...f, since: at(-960) })), health: looks('kiosk', ...before, [2]) });
    const { s, after } = await askedFor(rows([-960], [-955]), rowOf()), line = after.find((l) => l.includes('A check found it.'));
    assert.deepEqual([s.during, s.gap.map(minutes), s.gapFrom === T - 110 * MIN], [null, [-960, 2], true]);
    assert.ok(line.includes(`It was found on Thu 6:30 pm and at 10:32 am. No check of it is recorded from 8:40 am until then, so ${NOBODY}`), line);
    // one that was read stands on the other side of the pause
    const near = await askedFor(rows([-960], [-109]), rowOf());
    assert.deepEqual([near.s.gap.map(minutes), near.s.gapFrom], [[-109, 2], undefined]);
});

test('how old the answer of a check of the mail login can be: 5 minutes, or the time since the round before', async () => {
    const rounds = (...list) => looks('kiosk', ...list.map((m) => [m, 'ok'])), fails = [[50], [55]];
    const told = async (health) => { const { s } = await askedFor({ faults: [on(MAILS, 55.75, 50)], health }, rowOf({ email_state: 'failed' })); return [s.during, s.old / MIN]; };
    assert.deepEqual(await told([...rounds(-10, -5, 0, 5, 10, 15, 50, 55), ...looks('email', [10, 'ok'], ...fails)]), [false, 5], 'a round every 5 minutes');
    assert.deepEqual(await told([...rounds(5, 10 + 20 / 60, 50, 55), ...looks('email', [10 + 20 / 60, 'ok'], ...fails)]), [false, 5], 'the 20 seconds that a round can take are no part of the 5 minutes');
    assert.deepEqual(await told([...rounds(-30, -10, 10, 30, 50, 55), ...looks('email', [-10], [10, 'ok'], ...fails)]), [null, 20], 'every 20 minutes');
    assert.deepEqual(await told([...rounds(-30, -10, 10, 30, 50, 55), ...looks('email', [-10], [30, 'ok'], ...fails)]), [false, 20], 'and one that is surely from after it');
    assert.deepEqual(await told([...rounds(-2, 20, 50, 55), ...looks('email', [20, 'ok'], ...fails)]), [null, 22], 'the PC slept in between');
    assert.deepEqual(await told([...rounds(-60, 20, 50, 55), ...looks('email', [20, 'ok'], ...fails)]), [null, 30], 'after 30 minutes every round asks for itself');
    assert.deepEqual(await told([...rounds(-1, 9, 50, 55), ...looks('database', [-1, 'ok'], [0, 'ok'], [1, 'ok'], [9, 'ok']), ...looks('email', [9, 'ok'], ...fails)]), [null, 10], 'a slow database that was asked again alone is no round');
    assert.deepEqual(await told([...rounds(20, 50, 55), ...looks('email', [20, 'ok'], ...fails)]), [null, 30], 'no round before it is here');
    assert.deepEqual(await told([...rounds(1, 2, 3, 4, 5, 50, 55), ...looks('email', [5, 'ok'], ...fails)]), [null, 5], 'a round every minute: one that is due takes an answer of the last 5 minutes');
    // the last check that failed can have the older answer
    const { s } = await askedFor({ faults: [shut(on(MAILS, 5, -10), 12)], health: [...rounds(-15, -10, 4, 12), ...looks('email', [-10], [4], [12, 'ok'])] }, rowOf());
    assert.deepEqual([s.during, minutes(s.last), s.old / MIN], [null, 4, 14]);
    // the checks after the hour come without the other ones, so the interval of the settings counts
    const settings = require('../../backend/features/aiops/settings'), { read } = settings;
    try {
        for (const [seconds, old] of [[300, 5], [1200, 20], [3600, 30], [undefined, 5]]) {
            settings.read = () => ({ ...read(), healthEverySeconds: seconds });
            assert.equal((await told(looks('email', [20, 'ok'], ...fails)))[1], old, String(seconds));
        }
    } finally { settings.read = read; }
});

// ---- the reads ----

test('the moment is when the answer went out, and the arrival when one of its steps has no time, also after a late save', () => {
    assert.deepEqual(past.momentOf(SIGN_OFF), { at: T, kind: 'answered' });
    for (const key of ['line_ms', 'gate_ms', 'save_ms', 'reply_ms']) assert.deepEqual(past.momentOf({ ...SIGN_OFF, [key]: null }), { at: T0, kind: 'arrived' }, key);
    assert.deepEqual(past.momentOf({ ...SIGN_OFF, line_ms: 0, gate_ms: 0 }), { at: T0 + 68, kind: 'answered' });
});

test('it takes the links that the journey takes, and the same row', async () => {
    const lateRow = { ...SIGN_OFF, id: 12, outcome: 'saved_late', reply_ms: null }, two = [{ ...SIGN_OFF, id: 3 }, lateRow];
    const same = async (of, traces) => { const run = database({ traces }), theirs = await twinFeed.signOff(of, { run: async (sql, params) => (sql.includes('submission_traces') ? run(sql, params) : []) }).catch(() => 'found'); return [theirs, await past.around(of, { ask: run, now: () => T + DAY })]; };
    for (const of of [undefined, '', '0', '41a', ' 41', '41\n', '12345678901', 't9', `t0-${T0}`, 't9-123', ['41', '42']]) assert.deepEqual(await same(of, two), [null, null], String(of));
    for (const [of, traces, id] of [['41', [SIGN_OFF], 9], [`t3-${T0}`, two, 3], [`t5-${T0}`, two, 12], [`t5-${T0}`, [...two, { ...lateRow, id: 13 }], null], [`t9-${T0 + 1}`, two, null], ['42', [SIGN_OFF], null], ['44', [{ ...SIGN_OFF, feedback_id: 44, received_at: null }], null]]) {
        const [theirs, own] = await same(of, traces);
        assert.deepEqual([own.id ?? null, own.moment === null], [id, id === null], of);
        if (theirs !== 'found') assert.equal(theirs.trace ? theirs.trace.id : null, id, of);
    }
});

test('only the row can fail the answer, and every read goes over the own two connections with one limit for all', async (t) => {
    await assert.rejects(around({ broken: ['submission_traces'] }), /no answer/);
    const rows = { health: [check(at(-2))], walks: [step(at(-5), 'ok', 400)], snaps: [snap(at(-2))], faults: [since([opened(at(4))], at(-2))] }, asked = [], quick = database(rows, asked);
    try {
        onPool = quick; onMain.length = 0; // the other readers of the tests before ask it too
        const all = plain(await past.around('41', { now: () => T + DAY })), open = page.pb.stateAt(all.data, T, { known: true });
        assert.deepEqual([all.data.incidents.length, all.data.starts, open.health.length, open.walk, !!open.snap], [1, true, 1, true, true]);
        assert.deepEqual([[...new Set(pools.map((p) => JSON.stringify(p)))], onMain], [['["twin-past",2,{"queueLimit":60}]'], []]);
        assert.ok(asked.length > 10 && asked.length < 15, String(asked.length));
        assert.deepEqual(asked.find(([sql]) => sql.includes('WHERE check_key IN (?) AND checked_at'))[1][0], ['database', 'kiosk', 'email']);
        assert.ok(!asked.some(([sql]) => /hardware_samples|FROM submission_traces.*BETWEEN/.test(sql)), 'no PC readings and no journeys');
        // the limit runs on a clock that only moves here, after everything that answers has answered
        t.mock.timers.enable({ apis: ['setTimeout'] });
        const cut = async (now) => { const answer = past.around('41', { now, limitMs: 60 }); answer.catch(() => {}); for (let i = 0; i < 200; i += 1) await new Promise(setImmediate); t.mock.timers.tick(60); return plain(await answer); };
        // the other sign offs hang: they take one of the two connections, and everything else is there
        let hang = 0;
        onPool = (sql, params) => { if (!/received_at (<=|>) \?/.test(sql)) return quick(sql, params); hang += 1; return new Promise(() => {}); };
        const { data: lone } = await cut(() => T + DAY);
        assert.deepEqual([lone.others, lone.incidents[0].stretches[0].began, lone.starts, hang], [null, all.data.incidents[0].stretches[0].began, true, 1]);
        onPool = (sql, params) => (sql.includes('FROM incidents') || sql.includes('MIN(') ? new Promise(() => {}) : quick(sql, params));
        const slow = await cut(() => T + DAY);
        assert.deepEqual([slow.data.incidents, slow.data.oldest, slow.data.health.length], [null, {}, 1]);
        asked.length = 0; // after the limit nothing more is sent, so faults whose history was still to come are not read as none
        onPool = (sql, params) => (sql.includes('health_check_results') ? new Promise(() => {}) : quick(sql, params));
        const { data } = await cut(() => T + 5 * MIN);
        assert.deepEqual([asked.some(([sql]) => sql.includes('incident_events')), data.health, data.incidents.map((f) => f.stretches || null)], [false, null, [null]]);
        onPool = () => new Promise(() => {});
        await assert.rejects(cut(), { code: 'ETIMEDOUT' });
    } finally { t.mock.timers.reset(); onPool = async () => []; }
});

test('the stretch ends at the present, and a list that reached its limit is not read as whole', async () => {
    const { data } = await around({}, { now: T + 10 * MIN });
    assert.deepEqual([data.from, data.to], [T - 20 * MIN, T + 10 * MIN]);
    const whole = (await around({})).data;
    assert.deepEqual([whole.to, whole.starts], [T + 60 * MIN, true], 'and no start is asked for when no fault came later');
    assert.equal((await around({ faults: Array.from({ length: 500 }, () => live(at(-3))) })).data.incidents, null);
});

test('the playback page still gets its own reads: all checks, the PC readings, no answers about false alarms, and an error when one fails', async () => {
    const db = require('../../backend/core/db'), before = db.all, asked = [];
    const run = (broken) => { const ask = database({ faults: [fault([opened(at(-4))])], broken }, asked); db.all = (sql, params, done) => (sql.includes('hardware_samples') ? (asked.push([sql, params]), done(null, [])) : ask(sql, params).then((r) => done(null, r), done)); return playback.load(at(-20), at(60), { journeys: async () => [] }); };
    try {
        const [fault1] = (await run([])).incidents;
        assert.deepEqual([fault1.events, fault1.since, fault1.stretches[0].toldAt], [undefined, undefined, undefined]);
        assert.ok(asked.some(([sql]) => sql.includes('hardware_samples')) && !asked.some(([sql]) => /check_key IN|'verdict'|answeredBy/.test(sql)));
        for (const table of ['FROM health_check_results', 'FROM incidents']) await assert.rejects(run([table]), /no answer/);
    } finally { db.all = before; }
});

// ---- the words of the two parts (frontend/admin/js/signOffPast.js) ----

const rowOf = (more = {}) => ({ id: 9, feedback_id: 41, received_at: iso(T0), line_ms: 5, gate_ms: 2, save_ms: 60, reply_ms: 8, committed_at: iso(T0 + 67), outcome: 'saved', email_state: 'none', email_ms: null, wall2d_at: null, wall3d_at: null, ...more });
const LEFT = { outcome: 'client_gone', reply_ms: null, feedback_id: null, committed_at: null }, LATE = { ...LEFT, outcome: 'saved_late', feedback_id: 41, committed_at: iso(at(1, 5)) };
const sql = (t) => ({ ...SIGN_OFF, ...t, feedback_id: 41, received_at: new Date(t.received_at) });
// a quiet kiosk: a check every 5 minutes, with the fault alarms on
const steady = (from = -18, to = 90, alarms = () => 'on') => { const t = []; for (let m = from; m <= to; m += 5) t.push(m); return { health: t.map((m) => check(at(m))), snaps: t.map((m) => snap(at(m), alarms(m))) }; };
const texts = [];
const text = (lines) => plain(lines).map((l) => { texts.push(l.text, l.proof); return [l.name, l.text].filter(Boolean).join(' | '); });
// The title of a part says it in one line while it is folded (short). It never says more than the lines under it: this reads both as
// somebody at the sheet does, for every made up record of this file
const shorts = new Set(), some = (lines, re) => lines.some((l) => re.test(l.text));
// The other sign offs: the title has the ones that were not saved, and says "no fault" only when there is no line about them
const OTHERS = (l) => l.label === 'Sign offs' || l.name === 'Sign offs';
function honestOthers({ lines, short }) {
    const [line] = lines.filter(OTHERS);
    if (!line) return assert.ok(!/other sign off|sign offs? before/.test(short), short);
    assert.ok(!/no (open |other )?fault/.test(short), short);
    const n = /(\d[\d,]*) (?:sign offs|others)/.exec(line.text), what = /no save on record|not saved/.exec(line.text);
    if (what && !/are not in the record yet, so/.test(line.text)) assert.ok(short.includes(what[0]) && /sign off/.test(short) && (!n || short.includes(n[1])), line.text + ' | ' + short);
}
function honestThen({ lines, short }) {
    const named = lines.filter((l) => l.label === 'Fault'), quiet = named.filter((l) => /^Open since/.test(l.text) && /marked as a false alarm/.test(l.text)), live = named.filter((l) => !quiet.includes(l));
    const doubt = live.filter((l) => /not certain/.test(l.text)).length, open = live.filter((l) => /^Open since/.test(l.text)).length - doubt, says = Number((/^(\d+) faults? (?:was|were) open/.exec(short) || [])[1] || 0);
    assert.equal(says, open, 'the number of open faults: ' + short);
    assert.equal(/not certain/.test(short), doubt > 0, 'what is not certain: ' + short);
    const record = lines.filter((l) => l.label === 'Faults'), checks = lines.filter((l) => ['Database', 'Kiosk server', 'Visitor path'].includes(l.label)), none = !open && !doubt;
    for (const why of ['could not be read', 'no longer kept', 'no history']) if (record.some((l) => l.text.includes(why))) assert.ok(short.includes(why), why + ': ' + short);
    // "no fault was open" is only said by a snapshot with the alarms on, and never beside a line that says less
    if (/no fault was open/.test(short)) assert.ok(!named.some((l) => /^Open since/.test(l.text)) && !lines.some((l) => l.label === 'Fault alarms') && !record.some((l) => l.text !== 'No fault was open then.'), short);
    if (some(record, /No open fault was known/)) assert.match(short, /no open fault was known|failed|look|be read/);
    // whoever only reads the title must not think that all was well
    if (none && some(checks, /It failed.* No fault was open for it then/)) assert.match(short, /a check had failed/);
    else if (none && !quiet.length && some(checks, /needed a look/)) assert.match(short, /a check needed a look/);
    if (none && some(checks, /^What it found then could not be read/)) assert.match(short, /could not be read/);
    if (none && !record.some((l) => l.tone === 'none') && checks.every((l) => l.tone === 'none')) assert.match(short, /check|be read|a false alarm/);
}
function honestAfter({ lines, short, sub }) {
    const faults = lines.filter((l) => l.id), isFound = (l) => /^(?:A check found it|It was only found out)/.test(l.text), end = lines.at(-1).text, own = lines.filter((l) => !l.name && !OTHERS(l)).slice(0, -1);
    const before = new Set(faults.filter((l) => !isFound(l) && !/^Staff marked it/.test(l.text)).map((l) => l.id)), found = faults.filter(isFound), ids = new Set(found.map((l) => l.id).filter((id) => !before.has(id))), looked = lines.filter((l) => l.name && !l.id && !OTHERS(l) && /needed a look/.test(l.text));
    // an outage that was over by then can have been found before the sign off too: nothing shows when it was written down
    const early = new Set(found.filter((l) => /so it was over before this sign off/.test(l.text)).map((l) => l.id).filter((id) => ids.has(id)));
    early.forEach((id) => { if (!found.some((l) => l.id === id && !/so it was over before this sign off/.test(l.text))) ids.delete(id); else early.delete(id); });
    const says = Number((/(?:^|, |and )(\d+) (?:more )?faults? (?:was|were) found/.exec(short) || [])[1] || 0);
    assert.equal(says, ids.size, 'the number of faults that were found: ' + short);
    if (early.size && !ids.size && !/^(the|this) .*, and .*/.test(short)) assert.ok(short.includes(`${early.size} fault${early.size === 1 ? ' was' : 's were'} over before this sign off`), short); // it goes first when two lines are not enough
    if (/ more fault/.test(short)) assert.ok(before.size, short);
    const inHour = early.size > 0 || found.some((l) => !/so it was over before this sign off/.test(l.text)); // an outage that was over, of a fault that the first part has, is no other fault
    if (!ids.size && !early.size && inHour) assert.match(short, /came back/);
    // "no fault was found" is only said when the last line says it, and never alone beside something that is missing
    const none = /no (?:other )?fault was found/.test(short);
    if (none) assert.ok(!inHour && !faults.some((l) => /^It got worse/.test(l.text)) && /no (?:other )?fault was found\./.test(end), short + ' | ' + end);
    if (!ids.size && lines.some((l) => l.name && !l.id && !OTHERS(l) && !looked.includes(l))) assert.match(short, /checks? failed/);
    // a check that needed a look is no fault, and the title has it only when nothing worse is there
    if (/needed a look/.test(short)) assert.ok(looked.length && !ids.size && !/failed|not saved/.test(short), short);
    if (none && looked.length) assert.match(short, /needed a look|checks? failed/); // the worse one takes the title
    for (const why of ['could not be read', 'no history']) if (end.includes(why)) assert.ok(short.includes(why) || /not everything could be read/.test(short) || (why === 'no history' && /be read/.test(short)), why + ': ' + short);
    if (!ids.size && !own.length && /may be missing here/.test(end)) assert.match(short, /missing|not always on|no check|be read|no longer kept|no history|failed/);
    if (!ids.size && /Saving was not tested again/.test(end)) assert.ok(/saving was not tested again|missing|be read/.test(short) || !/no fault was found/.test(short), short);
    if (/ yet$| yet,| so far/.test(short)) assert.match(sub, /^Until now,/);
    if (/found by \d/.test(short)) assert.match(sub, /when this was read/);
    if (/had begun before/.test(short)) assert.ok(found.some((l) => /before and after this sign off|going on during/.test(l.text)), short);
    // this sign off comes first
    for (const [line, first] of [['Its email failed.', 'the email failed'], ['The kiosk did not send its email.', 'the kiosk did not send the email'], ['It was not saved.', 'this sign off was not saved']]) if (own.some((l) => l.text.startsWith(line))) assert.ok(short.startsWith(first) || first.length + 2 + short.length > 78, first + ': ' + short); // two lines, and the title of the sheet has it
}
function honest(made) {
    for (const { short } of made) {
        assert.ok(short.length <= 78 && !/[.\u2013\u2014]|-|undefined|null|NaN|, ?$|^[A-Z]/.test(short) && !/\b(seen|saw|received|told|because|caused)\b/.test(short), short);
        if (short) shorts.add(short.replace(/\d+/g, 'n'));
    }
    honestThen(made[0]);
    honestAfter(made[1]);
    made.forEach(honestOthers);
}
async function words(rows, t = rowOf(), options) {
    const answer = JSON.parse(JSON.stringify(await around({ traces: [sql(t)], ...rows }, options))); // as the page gets it
    if (!page.past.notThis(t, answer)) honest(plain(page.past.parts(t, answer)));
    const lines = plain(page.past.thenLines(t, answer)), said = Object.fromEntries(lines.map((l) => [l.label, l.text]));
    return { said, faults: text(lines.filter((l) => /^Fault/.test(l.label))), all: text(lines), after: text(page.past.afterList(t, answer)), answer };
}
const QUIET = 'Until 11:30 am no fault was found.', MORE = 'Until 11:30 am no other fault was found.';

test('the page takes the same moment as the server', () => {
    for (const t of [{}, { line_ms: null }, { gate_ms: null }, { save_ms: null }, { reply_ms: null }, { line_ms: 0, gate_ms: 0 }, LEFT, LATE]) {
        const row = sql(rowOf(t)); // as the database gives it: a Date with its ms and whole numbers, and the page gets it as JSON
        row.received_at = new Date(T0 + 123);
        assert.deepEqual(plain(page.past.momentOf(JSON.parse(JSON.stringify(row)))), past.momentOf(row), JSON.stringify(t));
    }
});

const NOT_YET = 'The email had not gone out yet.', NO_LOAD = 'No wall is recorded as asking for this leaf by then.', NO_MAIL = 'No email had gone out for it.';
const took = (rest) => `The answer went out on Fri, 18 Dec 10:30 am, 75 ms after the sign off arrived. ${rest}`, saved = (mail, leaf = NO_LOAD) => took(`It was saved. ${mail} ${leaf}`);
const ARRIVED = 'No time is recorded for its answer. So this is how it was when it arrived, on Fri, 18 Dec 10:30 am. Nothing of it was saved or sent then.';
const SAVED_ALL_THE_SAME = 'It was saved all the same. When that was found out is not recorded.';
// name, the row, the first line of "Known at that moment", what "What happened after" says of the sign off itself
const OWN = [
    ['an email that ended 3 s later', { email_state: 'sent', email_ms: 3000 }, saved(NOT_YET), ['The mail server took its email.']],
    ['one that failed 3 ms after it began: before or after the answer', { email_state: 'failed', email_ms: 3 }, saved('Whether its email had gone out by then is not known.'), ['Its email failed.']],
    ['one that was sent in less than half a millisecond, as an old row can say', { email_state: 'sent', email_ms: 0 }, saved('Whether its email had gone out by then is not known.'), ['The mail server took its email.']],
    ['one that the kiosk did not send', { email_state: 'failed', email_ms: 0 }, saved(NO_MAIL), ['The kiosk did not send its email.']],
    ['the same for a sign off that was saved late', { ...LATE, email_state: 'failed', email_ms: 0 }, ARRIVED, ['It was saved, 1 min 5 s after it arrived.', 'The kiosk did not send its email.']],
    ['one that is still queued today', { email_state: 'queued' }, saved('Its email was on its way.'), ['Its email was on its way. What became of it is not recorded.']],
    ['none was due', {}, saved(NO_MAIL), []],
    ['nothing recorded about it', { email_state: null }, saved('Nothing is recorded about its email.'), []],
    ['only a second tap was thanked: when is not known', { outcome: 'error', email_state: 'sent', email_ms: 3000 }, took('The answer was an error.'), [SAVED_ALL_THE_SAME, 'The mail server took its email. When is not recorded.']],
    ['a wall that asked 50 s later', { wall3d_at: iso(at(0, 50)) }, saved(NO_MAIL), ['The 3D wall asked for its leaves, and this one was among them.']],
    ['a wall that had asked before the answer went out', { wall3d_at: iso(T0 + 70) }, saved(NO_MAIL, 'The 3D wall had asked for its leaves by then, and this one was among them.'), []],
    ['a row of the list, with the time after the save only', { wall2d_at: undefined, wall3d_at: undefined, wall2d_ms: 3, wall3d_ms: 50000 }, saved(NO_MAIL, 'The 2D wall had asked for its leaves by then, and this one was among them.'), ['The 3D wall asked for its leaves, and this one was among them.']],
    ['not saved', { outcome: 'error', feedback_id: null, committed_at: null, email_state: null }, took('The answer was an error.'), ['It was not saved.']],
    ['a full day', { outcome: 'daily_limit', feedback_id: null, committed_at: null, email_state: null }, took('It was not saved.'), []],
    ['not known whether saved', { outcome: 'save_unknown', feedback_id: null, committed_at: null, email_state: null }, took('The answer was an error, and whether it was saved was not known.'), ['Whether it was saved is not known.']],
    ['the visitor left', LEFT, ARRIVED, ['It was not saved.']],
    ['the visitor left and nobody saw the end of the save', { ...LEFT, save_ms: null }, ARRIVED, ['Whether it was saved is not known.']],
    ['the visitor left and it was saved after all', LATE, ARRIVED, ['It was saved, 1 min 5 s after it arrived.', 'No email went out for it.']],
    ['an email of a late save can have gone out with a second tap: when is not known', { ...LATE, email_state: 'sent', email_ms: 900 }, ARRIVED, ['It was saved, 1 min 5 s after it arrived.', 'The mail server took its email. When is not recorded.']],
    ['a late save without its time', { ...LATE, committed_at: null, email_state: null }, ARRIVED, ['It was saved. When is not recorded.', 'Nothing is recorded about its email.']]
];
test('one failed login of the mail server is one line: a path check that only repeats it does not tell it again', async () => {
    const { WORDS } = require('../../backend/features/email/state'), NOT_IN = `Not ready: ${WORDS.refused}`, LOGIN = /^Mail login \| A check failed\./, PATH = /^Visitor path \| A check needed a look at /;
    const has = async (email, walked, faults = []) => { const { after } = await words({ ...steady(), health: [...steady().health, ...email.map(([m, status = 'down']) => check(at(m), status, 'email'))], walks: walked.map(([m, ...steps]) => walk(at(m), 'warn', ...steps)), faults }, rowOf()); return [after.filter((l) => LOGIN.test(l)).length, after.filter((l) => PATH.test(l)).map((l) => /look at (.*?)\./.exec(l)[1]).join()]; };
    const MAIL = ['mail', 'warn', 5, NOT_IN], OTHER = ['questions', 'warn', 5];
    assert.deepEqual(await has([[10]], [[12, MAIL]]), [1, '']);
    assert.deepEqual(await has([[10]], [[12, OTHER, MAIL]]), [1, '"Questions"'], 'the other step stays');
    assert.deepEqual(await has([], [[12, MAIL]]), [0, '"Mail"'], 'no failed login is told');
    assert.deepEqual(await has([[10, 'ok']], [[12, MAIL]]), [0, '"Mail"']);
    assert.deepEqual(await has([[8], [10, 'ok']], [[12, MAIL]]), [1, '"Mail"'], 'it had worked again meanwhile');
    assert.deepEqual(await has([[-3]], [[12, MAIL]]), [0, '"Mail"'], 'the failed login was before the sign off, so this part does not have it');
    assert.deepEqual(await has([[14]], [[12, MAIL]]), [1, '"Mail"'], 'it failed later');
    assert.deepEqual([await has([[10]], [[51, MAIL]]), await has([[10]], [[52, MAIL]])], [[1, ''], [1, '"Mail"']], 'an answer of 42 minutes is not repeated any more');
    assert.deepEqual(await has([[10]], [[12, ['mail', 'warn', 5, WORDS['not-sent']]]]), [1, '"Mail"'], 'the login works, and the emails do not go out: another thing');
});
const WHY = [['refused', 9000, 'Its email failed. The mail server refused the login.'], ['address', 9000, 'Its email failed. The mail server did not accept the address of the visitor.'], ['limit', 0, 'The kiosk did not send its email. The limit of the kiosk for visitor emails was reached.'],
    ['unsure', 9000, 'It is not known whether its email went out. The whole email was on its way, but the answer of the mail server did not come.'], [null, 9000, 'Its email failed.'], [null, 0, 'The kiosk did not send its email.'], ['550 5.1.1 a@b.c', 9000, 'Its email failed.']];
test('a fault of the mail login that is found later is only the same trouble when its email failed at the login', async () => {
    const login = on(MAILS, 20, 15, { title: 'Cannot log in to the mail server' }), health = [...looks('email', [-10, 'ok'], [5.5, 'ok'], [15], [20])];
    const same = async (email_why, more = {}) => { const { after } = await askedFor({ faults: [login], health, ...more }, rowOf({ email_state: 'failed', email_ms: 900, email_why })), line = after.find((l) => l.includes(FOUND)); assert.ok(line, JSON.stringify(after)); return line.includes(SAME); };
    for (const word of ['refused', 'certificate', 'login', 'account', 'unreachable', null]) assert.equal(await same(word), true, String(word));
    for (const word of ['address', 'own', 'no', 'day', 'later', 'lost', 'slow', 'unsure']) assert.equal(await same(word), false, word);
    assert.equal(await same('refused', { broken: ['email_why'] }), false, 'a reason that could not be read is not guessed');
});

test('why its email did not go out stands in the line about it, in the words of the first part, and never in "Known at"', async () => {
    const { emailNow } = require('../../backend/features/trace/signOffNow');
    for (const [email_why, email_ms, want] of WHY) {
        const { answer, after } = await askedFor({ faults: [on(SAVE, 200, 195)] }, rowOf({ email_state: 'failed', email_ms, email_why })), line = after.find((l) => /email/.test(l)), { why = null, said = null } = answer.email;
        assert.equal(line, want, String(email_why));
        if (why) assert.ok(emailNow({ id: 9, now: T, saved: 'saved', savedAt: T, record: { state: 'here' }, email: { state: 'failed', ms: email_ms, sentAt: null, why } }).text.includes(said));
        const [then, part] = page.past.parts(rowOf({ email_state: 'failed', email_ms, email_why }), answer);
        assert.doesNotMatch(JSON.stringify(then), /refused|limit of the kiosk|address of the visitor/);
        if (why === 'unsure') { assert.match(part.short, /^the email may not have gone out|, the email may not/i); assert.doesNotMatch(part.short, /email failed/); }
    }
    const proof = async (more) => JSON.stringify(page.past.afterList(rowOf(more), (await askedFor({ faults: [on(SAVE, 200, 195)] }, rowOf(more))).answer)), one = { email_state: 'failed', email_ms: 9000 };
    assert.deepEqual([(await proof({ ...one, email_why: 'refused' })).includes('It also holds why.'), (await proof(one)).includes('It also holds why.')], [true, false], 'where it stands');
    const off = await askedFor({ faults: [on(SAVE, 200, 195)] }, rowOf({ email_state: 'none', email_why: 'off' }));
    assert.ok(off.after.includes('No email went out for it. Both visitor emails were switched off in Kiosk Settings.'));
    const broken = await askedFor({ faults: [on(SAVE, 200, 195)], broken: ['email_why'] }, rowOf({ email_state: 'failed', email_ms: 9000 }));
    assert.ok(broken.after.includes('Its email failed. Why could not be read.'));
});
for (const [name, more, first, own] of OWN) test(`in words, the sign off: ${name}`, async () => {
    const { said, after } = await words(steady(), rowOf(more));
    assert.deepEqual([said['Sign off'], after], [first, [...own, QUIET]]);
});

const name = (title) => title, OPEN = 'Open since 10:10 am.';
// name, the faults, the lines about them in the first part, and in the second one
const NOBODY = 'nobody knows whether it was there at this sign off.', NONE_KNOWN = 'No open fault was known by then.';
const GONE = 'It was closed. The checks had not found it any more.', CLOSED = 'It was closed at 10:50 am. The checks had not found it any more.';
const TOLD = [
    ['none', [], ['No fault was open then.'], [QUIET]],
    ['open and ended later', [fault([opened(at(-20), 'x'), closed(at(3))])], [`${name('x')} | ${OPEN}`], [`${name('x')} | ${GONE}`, MORE]],
    ['ended before', [fault([opened(at(-20), 'x'), closed(at(-5))])], [`${name('x')} | It had been closed at 10:25 am. The checks had not found it any more.`], [QUIET]],
    ['got worse before it, and again after more than an hour', [fault([opened(at(-20), 'x'), ev(at(-9), 'severity', { to: 'high', title: 'y' }), ev(at(70), 'severity', { to: 'critical' }), closed(at(80))])], [`y | ${OPEN}`], ['y | It was still open.', MORE]],
    ['ended in a check that was running', [fault([opened(at(-20), 'x'), closed(at(0, -10))])], [`${name('x')} | ${OPEN} Whether it was still open is not certain.`], [`${name('x')} | ${GONE}`, MORE]],
    ['a restart before it without its end, written down by then', [fault([opened(at(-3), 'Restarted', { past: true })], { closed: null }), live(at(-2))], [`${name('Tablet quiet')} | Open since 10:28 am.`, 'Restarted | It was already over.'], ['Tablet quiet | It is not closed.', MORE]],
    ['found later, and only the title of today is left', [fault([opened(at(10), null), closed(at(20))])], [NONE_KNOWN], [`Title as it is today: the title of today | A check found it. When it began is not recorded. ${CLOSED}`, MORE]],
    ['got worse later', [fault([opened(at(-20), 'x'), ev(at(8), 'severity', { to: 'critical', title: 'y' })])], [`${name('x')} | ${OPEN}`], ['y | It got worse.', 'y | It is not closed.', MORE]],
    ['found by a check that was running', [fault([opened(at(0, -10), 'x')])], [`${name('x')} | Open since 10:29 am. It was found at about the same moment, so whether it was known by then is not certain.`], ['x | It is not closed.', MORE]],
    ['another title before it, and then a change without one', [fault([opened(at(-20), 'x'), ev(at(-9), 'severity', { to: 'high', title: 'y' }), ev(at(-5), 'severity', { to: 'critical' }), closed(at(3))])], [`y | ${OPEN}`], [`y | ${GONE}`, MORE]],
    ['got worse in a check that was running', [fault([opened(at(-20), 'x'), ev(at(0, -10), 'severity', { to: 'critical' })])], [`${name('x')} | ${OPEN} It got worse at about the same moment.`], [`${name('x')} | It got worse.`, 'x | It is not closed.', MORE]],
    ['closed afterwards with an earlier time', [fault([opened(at(-20), 'x'), closed(at(-2), 'database-back')]), live(at(70))], [`${name('x')} | ${OPEN} Whether it was still open is not certain.`], [`${name('x')} | The database answered again. That was only known later.`, MORE]],
    ['the same, and nothing shows when that was known', [fault([opened(at(-20), 'x'), closed(at(-2), 'database-back')])], [`${name('x')} | ${OPEN} Whether it was still open is not certain.`], [`${name('x')} | The database answered again. When that was known is not recorded.`, MORE]],
    ['another title before it, and it ended later', [fault([opened(at(-20), 'x'), ev(at(-9), 'severity', { to: 'high', title: 'y' }), closed(at(3))])], [`y | ${OPEN}`], [`y | ${GONE}`, MORE]],
    ['it ended after it, and that was written down later', [fault([opened(at(-20), 'x'), closed(at(3), 'database-back')]), live(at(70))], [`${name('x')} | ${OPEN}`], [`${name('x')} | The database answered again.`, MORE]],
    ['it changed after the end that was written down later', [fault([opened(at(-20), 'x'), ev(at(5), 'severity', { to: 'critical', title: 'z' }), closed(at(-2), 'database-back')]), live(at(70))], [`${name('x')} | ${OPEN} Whether it was still open is not certain.`], [`${name('x')} | The database answered again. That was only known later.`, 'z | It got worse.', MORE]],
    ['a false alarm, and the title of today', [fault([opened(at(-20), null), marked(at(-5))])], [`Title as it is today: the title of today | ${OPEN} It was marked as a false alarm.`], ['Title as it is today: the title of today | It is not closed.', MORE]],
    ['found later, and checks before and after it found it', [since([opened(at(10), 'x')], at(-2))], [NONE_KNOWN], [`${name('x')} | A check found it. It had begun by 10:28 am. The checks at 10:28 am and 10:32 am, before and after this sign off, both found it. It is not closed.`, MORE]],
    ['found on Monday, and checks before and after it found it', [since([opened(at(3 * 24 * 60), 'x'), closed(at(3 * 24 * 60 + 9))], at(-2))], [NONE_KNOWN], [`${name('x')} | A check found it. It had begun by 10:28 am. The checks at 10:28 am and 10:32 am, before and after this sign off, both found it. It was closed on Mon 10:39 am. The checks had not found it any more.`, MORE]],
    ['found on Monday, its start is not recorded', [fault([opened(at(3 * 24 * 60), 'x')])], [NONE_KNOWN], [QUIET]],
    ['found later, and no row says when it was fine', [since([opened(at(10), 'x'), closed(at(20))], at(9))], ['No fault was open then.'], [`${name('x')} | A check found it. It began at 10:39 am or before, so ${NOBODY} ${CLOSED}`, MORE]],
    ['found later, its start is not recorded', [fault([opened(at(10), 'x'), closed(at(20))])], [NONE_KNOWN], [`${name('x')} | A check found it. When it began is not recorded. ${CLOSED}`, MORE]],
    ['an outage over the moment', [outage(at(-5), at(4))], [NONE_KNOWN], ['Database was away | It was only found out then. It is recorded from 10:25 am to 10:34 am, but this sign off was saved all the same.', MORE]],
    ['an outage before it, and nothing shows when it was written', [outage(at(-9), at(-2)), live(at(70))], [NONE_KNOWN], ['Database was away | It was only found out then. It is recorded from 10:21 am to 10:28 am, so it was over before this sign off.', MORE]],
    ['an outage after it', [outage(at(3), at(9))], ['No fault was open then.'], ['Database was away | It was only found out then. It is recorded from 10:33 am to 10:39 am, after this sign off.', MORE]],
    ['one that ended more than a quarter of an hour before', [outage(at(-19), at(-16))], ['No fault was open then.'], ['Database was away | It was only found out then. It is recorded from 10:11 am to 10:14 am, so it was over before this sign off.', MORE]],
    ['an old one in the same incident is not told', [fault([opened(at(-600), 'old', { past: true }), closed(at(-590), 'database-back'), again(at(3), 'new', { past: true }), closed(at(9), 'database-back')], { kind: 'down' })], ['No fault was open then.'], ['new | It was only found out then. It is recorded from 10:33 am to 10:39 am, after this sign off.', MORE]],
    ['it changed in a check that was running, and did not get worse', [fault([opened(at(-20), 'x'), ev(at(0, -10), 'severity', { to: 'warn', title: 'z' }), closed(at(3))])], [`${name('x')} | ${OPEN} It changed at about the same moment.`], ['z | It changed.', `z | ${GONE}`, MORE]],
    ['open, and its end was written back to an earlier time after it', [fault([opened(at(-60), 'x', { severity: 'critical' }), ev(at(-50), 'resolved', { auto: true, reason: 'database-back', endKnown: false, answeredBy: iso(at(0, 30)) })], { kind: 'down', answeredBy: iso(at(0, 30)) })], [`${name('x')} | Open since 9:30 am.`], ['x | The database answered again. The last check that failed ran at 9:40 am.', MORE]],
    ['an outage before it that was known', [outage(at(-9), at(-2)), live(at(-2))], [`${name('Tablet quiet')} | Open since 10:28 am.`, 'Database was away | The database had answered again by 10:28 am.'], ['Tablet quiet | It is not closed.', MORE]],
    ['a restart without its end', [fault([opened(at(-3), 'Restarted', { past: true })], { closed: null })], [NONE_KNOWN], ['Restarted | It was only found out later. When is not recorded. It began at 10:27 am. When it ended is not recorded, so nobody knows whether it was there at this sign off.', MORE]],
    ['a restart after it without its end', [fault([opened(at(3), 'Restarted', { past: true })], { closed: null })], ['No fault was open then.'], ['Restarted | It was only found out later. When is not recorded. It began at 10:33 am, after this sign off. When it ended is not recorded.', MORE]],
    ['the checks paused around it', [paused({ kind: 'down' })], [NONE_KNOWN], [null, `away | It was only found out then. It is recorded from 10:42 am to 10:45 am. The checks paused around this sign off, so ${NOBODY}`, MORE]]
];
for (const [what, faults, then, after] of TOLD) test(`in words, a fault: ${what}`, async () => {
    const got = await words({ ...steady(), faults });
    assert.deepEqual([got.faults, got.after.map((line, i) => (after[i] === null ? null : line))], [then, after]);
});

// where the sign off lies between the checks, and what it says itself
const SAME = 'This sign off had the same trouble.', FOUND = 'A check found it. ', PAST = 'It was only found out then. ';
const SAID = [
    ['between two checks', { faults: [on(KIOSK, 10, 5)], health: looks('kiosk', [-5, 'ok'], [5], [10]) }, {}, FOUND + 'It began between 10:25 am and 10:35 am, so ' + NOBODY],
    ['its first check still ran at the sign off', { faults: [on(KIOSK, 9, -0.1)], health: looks('kiosk', [9]) }, {}, FOUND + 'It began at 10:30 am or before, so ' + NOBODY],
    ['the rows of its checks could not be read', { faults: [on(KIOSK, 9, -5)], health: looks('kiosk', [-5], [4], [9]), broken: ['FROM health_check_results'] }, {}, FOUND + 'It had begun by 10:25 am. Which check failed last could not be read. So ' + NOBODY],
    ['the path checks could not be read', { faults: [on({ ...SAVE, subject: 'start' }, 9, -5)], walks: runs('start', [-5], [4], [9]), broken: ['FROM maintenance_checks'] }, {}, FOUND + 'It had begun by 10:25 am. Which check failed last could not be read. So ' + NOBODY],
    ['between two checks of the same minute', { faults: [on(KIOSK, 10, 0.5)], health: looks('kiosk', [-0.5, 'ok'], [0.5], [10]) }, {}, FOUND + 'It began between 10:29 am and 10:30 am, so ' + NOBODY],
    ['a good check after it', { faults: [on(KIOSK, 10, 5)], health: looks('kiosk', [2, 'ok'], [5], [10]) }, {}, FOUND + 'It began between 10:32 am and 10:35 am, after this sign off.'],
    ['two checks within one minute after it', { faults: [on(KIOSK, 10, 5.5)], health: looks('kiosk', [5.1, 'ok'], [5.5], [10]) }, {}, FOUND + 'It began at about 10:35 am, after this sign off.'],
    ['no failed check after it', { faults: [shut(on(KIOSK, 0.5, -7), 13)], health: looks('kiosk', [-7], [-2], [3, 'ok']) }, {}, 'A check found it. It had begun by 10:23 am. The last check that failed ran at 10:28 am. So ' + NOBODY + ' It was closed at 10:43 am. The checks had not found it any more.'],
    ['the same, and it was not closed', { faults: [on(KIOSK, 0.5, -7)], health: looks('kiosk', [-7], [-2], [3, 'ok']) }, {}, FOUND + 'It had begun by 10:23 am, and ' + NOBODY],
    ['a save fault, the sign off was saved, and a check had failed before the first one that the alarm counted', { faults: [on(SAVE, 8, 3)], walks: runs('save', [-10, 'ok'], [-5], [3], [8]) }, {}, FOUND + 'It had begun by 10:25 am, but this sign off was saved all the same.'],
    ['an outage over a sign off that was saved, and a check reached the database before the record says so', { ...away(-5, 4, { seen: at(-1) }), health: looks('database', [2, 'ok'], [7, 'ok']) }, {}, PAST + 'It is recorded from 10:25 am to 10:34 am. The database answered again by the time this sign off was saved. The first check that reached it ran at 10:32 am.'],
    ['the save failed, and so did this sign off', { faults: [on(SAVE, 10, 5)], walks: runs('save', [-5, 'ok'], [5], [10]) }, FAILED, FOUND + 'It began between 10:25 am and 10:35 am, so ' + NOBODY + ' ' + SAME],
    ['the same, found after the hour', { faults: [on(SAVE, 70, 65)], walks: runs('save', [-5, 'ok'], [65], [70]) }, FAILED, 'A check found it. It began between 10:25 am and 11:35 am, so ' + NOBODY + ' ' + SAME],
    ['the save failed later, and this one was saved', { faults: [on(SAVE, 10, 5)], walks: runs('save', [-5, 'ok'], [5], [10]) }, {}, FOUND + 'This sign off was still saved, so the fault began after it. The first check that found it ran at 10:35 am.'],
    ['the mail login was fine long before and failed later, and the email of this sign off went out', { faults: [on(MAILS, 8, 3)], health: looks('email', [-27, 'ok'], [3], [8]) }, { email_state: 'sent', email_ms: 1900 }, FOUND + 'It began between 9:58 am and 10:33 am, but the mail server took the email of this sign off.'],
    ['the mail login failed around it, and the email of this sign off went out', { faults: [on(MAILS, 9, -2)], health: looks('email', [-2], [3], [9]) }, { email_state: 'sent', email_ms: 1900 }, 'A check found it. It had begun by 10:28 am, but the mail server took the email of this sign off.'],
    ['the same, and no email was due', { faults: [on(MAILS, 9, -2)], health: looks('email', [-2], [3], [9]) }, {}, 'A check found it. It had begun by 10:28 am. The checks at 10:28 am and 10:39 am, before and after this sign off, both found it.'],
    ['the kiosk server failed around it, and it took this sign off', { faults: [on(KIOSK, 3, -2)], health: looks('kiosk', [-2], [3]) }, { server: 'kiosk' }, 'A check found it. It had begun by 10:28 am, but the kiosk server took this sign off.'],
    ['the same, and its checks could not be read', { faults: [on(KIOSK, 8, 3)], broken: ['FROM health_check'] }, { server: 'kiosk' }, FOUND + 'It had begun by 10:33 am. Its checks before that could not be read, but the kiosk server took this sign off.'],
    ['the same, and the admin server took it', { faults: [on(KIOSK, 3, -2)], health: looks('kiosk', [-2], [3]) }, { server: 'main' }, 'A check found it. It had begun by 10:28 am. The checks at 10:28 am and 10:33 am, before and after this sign off, both found it.'],
    ['the kiosk server was fine again after it, and it took this sign off', { faults: [on(KIOSK, 8, 3)], health: looks('kiosk', [1, 'ok'], [3], [8]) }, { server: 'kiosk' }, FOUND + 'It began between 10:31 am and 10:33 am, after this sign off.'],
    ['the save failed around it, and this one was saved', { faults: [on(SAVE, 5, -5)], walks: runs('save', [-5], [5]) }, {}, 'A check found it. It had begun by 10:25 am, but this sign off was saved all the same.'],
    ['the daily limit is no trouble of the save', { faults: [on(SAVE, 10, 5)], walks: runs('save', [-5, 'ok'], [5], [10]) }, { ...FAILED, outcome: 'daily_limit' }, FOUND + 'It began between 10:25 am and 10:35 am, so ' + NOBODY],
    ['the save test was used again', { faults: [on(SAVE, 35, 30)], walks: runs('save', [-30, 'ok'], [0.7, 'ok', -30], [25, 'ok', -30], [30], [35]) }, FAILED, FOUND + 'It began between 10:00 am and 11:00 am, so ' + NOBODY + ' ' + SAME],
    ['a save that was only found later, and the save failed', { faults: [on(SAVE, 10, 5)], walks: runs('save', [-5, 'ok'], [5], [10]) }, { outcome: 'error' }, FOUND + 'It began between 10:25 am and 10:35 am, so ' + NOBODY],
    ['the last failed answer about the mail login can be from before it', { faults: [shut(on(MAILS, 2, -8), 9)], health: looks('email', [-30, 'ok'], [-8], [2]) }, {}, FOUND + 'It had begun by 10:22 am. The last check that failed ran at 10:32 am. Its answer can be up to 5 minutes old. So ' + NOBODY + ' It was closed at 10:39 am. The checks had not found it any more.'],
    ['the same, and no row of its checks is there', { faults: [shut(on(MAILS, 2, -8), 9)] }, {}, FOUND + 'It had begun by 10:22 am. Which check failed last is not recorded. So ' + NOBODY + ' It was closed at 10:39 am. The checks had not found it any more.'],
    ['an outage whose checks failed after this one was saved', away(-5, 4, { seen: at(3) }), {}, PAST + 'It is recorded from 10:25 am to 10:34 am, but this sign off was saved all the same.'],
    ['the same, and it ended after the checks that were read', { ...away(-5, 70, { seen: at(-1) }), health: [] }, {}, PAST + 'It is recorded from 10:25 am to 11:40 am. The database answered again by the time this sign off was saved.'],
    ['an outage whose last failed check ran before this one was saved', away(-5, 4, { seen: at(-1) }), {}, PAST + 'It is recorded from 10:25 am to 10:34 am. The database answered again by the time this sign off was saved. The first check that reached it ran at 10:34 am.'],
    ['nobody saw its end, and this one was saved after its last failed check', away(-40, -10, {}, { endKnown: false, answeredBy: iso(at(15)) }), {}, PAST + 'It is recorded from 9:50 am to 10:20 am, so it was over before this sign off.'],
    ['the same, and it failed after it', away(-40, 5, {}, { endKnown: false, answeredBy: iso(at(15)) }), {}, PAST + 'It is recorded from 9:50 am to 10:35 am, but this sign off was saved all the same.'],
    ['an outage that came again', away(-5, 4, { seen: at(30) }), FAILED, PAST + 'It is recorded from 10:25 am to 10:34 am. Which check failed last is not recorded. So ' + NOBODY],
    ['the mail login failed, and so did the email', { faults: [on(MAILS, 20, 15)], health: looks('email', [-15, 'ok'], [15], [20]) }, { email_state: 'failed', email_ms: 900 }, 'A check found it. It began between 10:10 am and 10:45 am, so ' + NOBODY + ' ' + SAME],
    ['the same, and the kiosk had held the email back itself', { faults: [on(MAILS, 20, 15)], health: looks('email', [-15, 'ok'], [15], [20]) }, { email_state: 'failed', email_ms: 0 }, 'A check found it. It began between 10:10 am and 10:45 am, so ' + NOBODY],
    ['the mail login failed, and the email went out', { faults: [on(MAILS, 20, 15)], health: looks('email', [-15, 'ok'], [15], [20]) }, { email_state: 'sent', email_ms: 900 }, 'A check found it. It began between 10:10 am and 10:45 am, but the mail server took the email of this sign off.'],
    ['the same, and nothing is recorded about the email', { faults: [on(MAILS, 20, 15)], health: looks('email', [-15, 'ok'], [15], [20]) }, { email_state: 'queued' }, 'A check found it. It began between 10:10 am and 10:45 am, so ' + NOBODY],
    ['an outage over a sign off that was not saved', away(-5, 4, { seen: at(3) }), FAILED, PAST + 'It is recorded from 10:25 am to 10:34 am. The checks at 10:25 am and 10:33 am, before and after this sign off, both failed.'],
    ['the same, and its last failed check is not known', away(-5, 14, { seen: at(30) }), FAILED, PAST + 'It is recorded from 10:25 am to 10:44 am. Checks before and after this sign off failed.'],
    ['the same, and its last failed check ran on another day', away(-5, 3 * 24 * 60, { seen: at(3 * 24 * 60 - 1) }), FAILED, PAST + 'It is recorded from 10:25 am to Mon 10:30 am. The checks at 10:25 am and on Mon 10:29 am, before and after this sign off, both failed.'],
    ['checks before and after it found it', { faults: [on(KIOSK, 9, -5)], health: looks('kiosk', [-5], [-1], [4], [9]) }, {}, FOUND + 'It had begun by 10:25 am. The checks at 10:29 am and 10:34 am, before and after this sign off, both found it.'],
    ['the row of its first check has the next full second', { faults: [on(KIOSK, 9, -5 - 0.5 / 60)], health: looks('kiosk', [-5], [9]) }, {}, FOUND + 'It had begun by 10:24 am. The checks at 10:24 am and 10:39 am, before and after this sign off, both found it.'],
    ['the same, and it is also the last one that failed', { faults: [shut(on(KIOSK, 9, -5 - 0.5 / 60), 9.5)], health: looks('kiosk', [-5]) }, {}, FOUND + 'It had begun by 10:24 am. The last check that failed ran at 10:24 am. So ' + NOBODY + ' It was closed at 10:39 am. The checks had not found it any more.'],
    ['two checks of the same minute around it', { faults: [on({ ...SAVE, subject: 'start' }, 2, 0.05)], walks: runs('start', [0.05], [0.9], [2]) }, { line_ms: 30000 }, FOUND + 'It had begun by 10:30 am. Checks before and after this sign off found it.'],
    ['a wall that stopped loading before it', { faults: [on(WALL, 5, -6)] }, {}, FOUND + 'It had begun by 10:27 am, so it was going on during this sign off.'],
    ['a slow database: no row says which check was the last slow one', { faults: [on(SLOW, 5, -3)], health: looks('database', [-3, 'ok'], [-1, 'ok']) }, {}, FOUND + 'It had begun by 10:27 am, and ' + NOBODY],
    ['a slow database, and its checks could not be read', { faults: [on(SLOW, 5, -3)], broken: ['FROM health_check'] }, {}, FOUND + 'It had begun by 10:27 am. Which check found it last could not be read. So ' + NOBODY],
    ['a slow database without the rows of its checks', { faults: [on(SLOW, 5, -3)] }, {}, FOUND + 'It had begun by 10:27 am, and ' + NOBODY],
    ['nobody saw its end', away(-40, -10, {}, { endKnown: false, answeredBy: iso(at(15)) }), FAILED, PAST + 'It is recorded from 9:50 am to 10:20 am. The last check that failed ran at 10:20 am, and the database answered again by 10:45 am. So ' + NOBODY],
    ['an outage after it', { ...away(8, 12), health: looks('database', [-3, 'ok']) }, FAILED, PAST + 'It is recorded from 10:38 am to 10:42 am. It began between 10:27 am and 10:38 am, so ' + NOBODY],
    ['its start was not kept, and a check still got an answer', { faults: [noStart(10, KIOSK, { closed: null })], health: looks('kiosk', [2, 'ok'], [5], [10]) }, {}, FOUND + 'Its check still got an answer at 10:32 am, so it began after this sign off.'],
    ['the same with a slow answer, which is not fine', { faults: [noStart(10, { kind: 'down', subject: 'database' }, { closed: null })], health: looks('database', [-5, 'warn'], [2, 'warn'], [5], [10]) }, {}, FOUND + 'Its check still got an answer at 10:32 am, so it began after this sign off.'],
    ['the same for a step of the path check, which was fine', { faults: [noStart(10, { ...SAVE, subject: 'start' }, { closed: null })], walks: runs('start', [2, 'ok'], [5], [10]) }, {}, FOUND + 'Its check was still fine at 10:32 am, so it began after this sign off.'],
    ['its start was not kept, and its checks cannot be read', { faults: [noStart(10, KIOSK, { closed: null })], broken: ['FROM health_check'] }, {}, FOUND + 'When it began is not recorded, and its checks could not be read.'],
    ['the same for the save, whose test times cannot be read', { faults: [noStart(10, SAVE, { closed: null })], walks: runs('save', [2, 'ok'], [5], [10]), broken: ['step_detail'] }, {}, FOUND + 'When it began is not recorded, and its checks could not be read.'],
    ['the same, and neither its start nor its checks', { faults: [noStart(10, KIOSK, { closed: null })], broken: ['FROM health_check', 'reliability_episodes'] }, {}, FOUND + 'When it began could not be read.'],
    ['its start was not kept, and one of its checks only could not save a photo', { faults: [noStart(10, SAVE, { closed: null })], walks: [...warnings('save', [2]), ...runs('save', [5], [10])] }, {}, FOUND + 'When it began is not recorded.'],
    ['the same for a warning whose reason cannot be read', { faults: [noStart(10, { ...SAVE, subject: 'questions' }, { closed: null })], walks: [...warnings('questions', [2]), ...runs('questions', [5], [10])], broken: ['step_detail'] }, {}, FOUND + 'When it began is not recorded, and its checks could not be read.'],
    ['its start was not kept, and none of its checks was fine', { faults: [noStart(10, KIOSK, { closed: null })], health: looks('kiosk', [5], [10]) }, {}, FOUND + 'When it began is not recorded.'],
    ['the same, and the starts cannot be read', { faults: [noStart(10, KIOSK, { closed: null })], health: looks('kiosk', [2, 'ok'], [5], [10]), broken: ['reliability_episodes'] }, {}, FOUND + 'Its check still got an answer at 10:32 am, so it began after this sign off.'],
    ['the same for the mail login, whose answer can be older than its check', { faults: [noStart(10, MAILS, { closed: null })], health: looks('email', [6, 'ok'], [10]) }, {}, FOUND + 'Its check of 10:36 am still got an answer, so it began after this sign off.']
];
for (const [what, rows, t, want] of SAID) test(`in words, where a later fault stands: ${what}`, async () => {
    const row = rowOf(t), { after } = await words({ health: [], ...rows }, row), line = after.map((l) => l.split(' | ')[1]).find((l) => l && /^(A check found it|It was only found)/.test(l));
    assert.equal(line.replace(' It is not closed.', ''), want);
});

test('the proof of a fault that was found later has its first failed check, the good one before it and how old an answer can be', async () => {
    const proof = async (what, key, list, health) => (await parts({ ...steady(), faults: [on(what, 10, 5, { closed: null })], health: looks(key, ...(health || list)) }))[1].lines.find((l) => l.label === '10:40 am').proof;
    assert.match(await proof(KIOSK, 'kiosk', [[2, 'ok'], [5], [10]]), / was opened by a check .*10:40:00 am\. The first check that found it ran .*10:35:00 am, the last good one before it .*10:32:00 am\.$/);
    assert.match(await proof(KIOSK, 'kiosk', [[5], [10]]), / It had begun by 10:35:00 am\.$/);
    assert.match(await proof(MAILS, 'email', [[2, 'ok'], [5], [10]]), / the last good one before it .*10:32:00 am\. An answer can be up to 5 minutes old\.$/);
});

test('a start that was not kept: the proof has the good check, and a fault of a later day that surely came later is not called unread', async () => {
    const rows = (open, more) => ({ ...steady(), faults: [noStart(open, KIOSK, { closed: null })], health: looks('kiosk', [2, 'ok'], [5], [10]), ...more }), proof = async (r) => (await parts(r))[1].lines.find((l) => l.label === '10:40 am').proof;
    assert.match(await proof(rows(10)), / A check before it still got an answer at 10:32:00 am\.$/);
    assert.ok(!/good check|first check/.test(await proof(rows(10, { health: [] }))));
    const unread = async (more) => (await words(rows(2 * 24 * 60, { broken: ['reliability_episodes'], ...more }), rowOf(), { now: T + 3 * DAY })).after.some((l) => l.includes('Whether faults found later had begun by then could not be read.'));
    assert.deepEqual([await unread(), await unread({ health: [] })], [false, true]);
    // the first part of the sheet knows it too
    const then = async (r) => (await known(r)).untoldYet;
    assert.deepEqual([await then(rows(10)), await then(rows(10, { health: [] }))], [false, true]);
    // one that was known by then is no surprise, one that was written down later is
    assert.deepEqual([await then({ faults: [fault([opened(at(-20), 'x')])] }), await then(away(-20, -2, {}, {}))], [false, true]);
});

test('a start that was not kept: "could not be read" only when a read of the checks of the same part failed', async () => {
    const later = (table) => (text, params) => text.includes(table) && !text.includes('MIN(') && Number(params.find((p) => p instanceof Date)) > at(60);
    const START = { ...SAVE, subject: 'start' }, NO_MAIL = { email_state: 'failed' }, MAILS_LATER = noStart(605, MAILS, { closed: null });
    const unread = async (fault, rows, t = {}, fails = () => false) => {
        const answers = database({ traces: [sql(rowOf(t))], health: [], ...rows, faults: [fault, ...(rows.faults || [])] });
        const ask = (text, params) => (fails(text, params) ? Promise.reject(new Error('no answer')) : answers(text, params));
        return (await past.around('41', { ask, now: () => T + DAY, keep: () => ({}) })).data.incidents[0].stretches[0].unread === true;
    };
    const kiosk = noStart(10, KIOSK, { closed: null }), start = (m) => noStart(m, START, { closed: null }), walks = runs('start', [-10, 'ok'], [5], [10]), health = looks('email', [-10, 'ok'], [600], [605]);
    assert.deepEqual([
        await unread(kiosk, { broken: ['FROM health_check'] }), await unread(noStart(10, { detector: 'tablets', kind: 'offline', subject: 'tablet-2' }, { closed: null }), { broken: ['FROM health_check'] }),
        await unread(start(10), { walks }), await unread(start(10), { walks, broken: ['FROM maintenance_checks'] }), await unread(start(10), { walks, broken: ['step_detail'] }),
        await unread(start(70), { walks }, { ...FAILED, outcome: 'error' }), await unread(start(70), { walks }, { ...FAILED, outcome: 'error' }, later('FROM maintenance_checks')),
        await unread(MAILS_LATER, { health }, NO_MAIL), await unread(MAILS_LATER, { health }, NO_MAIL, later('FROM health_check')), await unread(kiosk, { health, faults: [{ ...MAILS_LATER, id: 78 }] }, NO_MAIL, later('FROM health_check'))
    ], [true, false, false, true, false, false, true, false, true, false]);
});

// how a fault was closed: the closing event, what the second part says beside its time, and the first part when it was closed before
const by = (t, detail) => ev(t, 'resolved', detail);
const ENDED = [
    ['the checks did not find it any more', { auto: true }, GONE, 'It had been closed at 10:25 am. The checks had not found it any more.'],
    ['staff', {}, 'Staff closed it.', 'Staff had closed it at 10:25 am.'],
    ['staff, as a false alarm', { reason: 'false-alarm' }, 'Staff closed it as a false alarm.', 'Staff had closed it at 10:25 am as a false alarm.'],
    ['its alarm was switched off', { auto: true, reason: 'detector-off' }, 'It was closed when its alarm was switched off. That does not show that it was over.', 'It had been closed at 10:25 am, when its alarm was switched off. That does not show that it was over.'],
    ['it needs nobody', { auto: true, reason: 'not-soon' }, 'It was closed. The disk was not filling up fast enough for this alarm any more.', 'It had been closed at 10:25 am. The disk was not filling up fast enough for this alarm any more.'],
    ['the details of the closing are not there', null, 'It was over by then. How it was closed is not recorded.', 'It was over by 10:25 am. How it was closed is not recorded.']
];
for (const [how, detail, second, before] of ENDED) test(`in words, how it was closed: ${how}`, async () => {
    const at0 = (m) => fault([opened(at(-20), 'x'), by(at(m), detail)]), last = (l) => l[0].split(' | ')[1];
    assert.deepEqual([last((await words({ faults: [at0(3)] })).after), last((await words({ faults: [at0(-5)] })).faults)], [second, before]);
    const later = (await words({ faults: [fault([opened(at(10), 'x'), by(at(20), detail)])] })).after[0]; // the same words with the time
    assert.ok(later.endsWith(before.replace('It had been', 'It was').replace('Staff had', 'Staff').replace('10:25', '10:50')), later);
});

test('in words, a fault that closed by itself: the checks had not found it any more only when one had judged it', async () => {
    const ended = async (what, rows = {}) => (await words({ faults: [fault([opened(at(-20), 'x', { severity: 'critical' }), closed(at(20))], what)], ...rows })).after[0].split(' | ')[1], SELF = 'It was closed by the kiosk itself.';
    const bad = [[-25], [-20], [-15]], QUESTIONS = { ...SAVE, subject: 'questions', state: undefined }, DB = { ...SAVE, subject: 'db', state: undefined };
    assert.equal(await ended(QUESTIONS, { walks: runs('questions', ...bad, [10, 'ok'], [15, 'ok']) }), GONE);
    assert.equal(await ended(QUESTIONS, { walks: runs('questions', ...bad, [15]) }), SELF, 'the last check before it failed');
    assert.equal(await ended(QUESTIONS, { walks: runs('questions', ...bad, [21, 'ok']) }), SELF, 'the good one came after it');
    assert.equal(await ended(QUESTIONS, { walks: runs('questions', [-22, 'ok'], [15, 'skipped']) }), SELF, 'the good one came before it opened');
    assert.equal(await ended(QUESTIONS, { broken: ['FROM maintenance_checks'] }), SELF, 'no row to tell it');
    assert.equal(await ended(DB, { walks: runs('db', ...bad, [10], [15]) }), SELF, 'the database fault took over');
    assert.equal(await ended(SAVE, { walks: runs('save', ...bad, [10, 'ok'], [15, 'ok', 10]) }), GONE);
    assert.equal(await ended(SAVE, { walks: runs('save', ...bad, [15, 'ok', null]) }), SELF, 'when it was tested is not recorded');
    for (const detector of ['tablets', 'logs', 'spike']) assert.equal(await ended({ detector }), SELF, detector);
    assert.equal(await ended(WALL), SELF);
    for (const what of [KIOSK, { kind: 'slow' }, { detector: 'disk' }]) assert.equal(await ended(what), GONE, 'it stays open until a check has looked');
    const staff = await words({ faults: [fault([opened(at(-20), 'x'), ev(at(20), 'resolved', {})], { detector: 'tablets' })] });
    assert.equal(staff.after[0], 'x | Staff closed it.', 'only a closing by the checks needs one that looked');
    const before = await words({ faults: [fault([opened(at(-20), 'x'), closed(at(-5))], { detector: 'tablets' })] });
    assert.equal(before.faults[0], 'x | It had been closed at 10:25 am by the kiosk itself.');
});

test('in words, the end of an outage, a restart and an update that was put back', async () => {
    const end = async (o, extra = []) => (await words({ faults: [o, ...extra] })).faults.concat((await words({ faults: [o, ...extra] })).after).filter((l) => l.includes('Database was away') || l.includes('Restarted')).map((l) => l.split(' | ')[1]);
    const past = (reason) => fault([opened(at(-9), 'Restarted', { past: true }), closed(at(-2), reason)]);
    assert.deepEqual(await end(past('starter-restart'), [live(at(-2))]), ['The server was running again at 10:28 am.']);
    assert.deepEqual(await end(past('update-put-back'), [live(at(-2))]), ['The previous version was back at 10:28 am.']);
    assert.deepEqual(await end(away(-20, -10, {}, { endKnown: false, answeredBy: iso(at(-3)) }).faults[0], [live(at(-2))]), ['The database had answered again by 10:27 am. The last check that failed ran at 10:20 am.']);
    const open = fault([opened(at(-20), 'Database was away'), by(at(3), { auto: true, reason: 'database-back', endKnown: false, answeredBy: iso(at(9)) })], { kind: 'down' });
    assert.deepEqual(await end(open), [OPEN, 'The database answered again. The last check that failed ran at 10:33 am.']);
    assert.deepEqual((await parts({ faults: [open] }))[1].lines.filter((l) => l.name === 'Database was away').map((l) => l.label), ['10:39 am'], 'its line stands where it was found out');
});

test('in words, a fault that is not closed was last found at the time of its row, and a lost closing is said', async () => {
    const said = async (more) => (await words({ faults: [fault([opened(at(10), 'x')], { closed: null, ...more })] })).after[0].split('is not recorded. ')[1];
    assert.deepEqual([await said({ seen: at(25) }), await said({}), await said({ closed: at(5) })], ['It was last found at 10:55 am and is not closed.', 'It is not closed.', 'When it was closed is not recorded.']);
});

test('in words, a false alarm that staff marked after the sign off is told, and only once', async () => {
    const x = (...list) => ({ faults: [fault(list)] }), after = async (rows) => (await words(rows)).after.slice(0, -1).map((l) => l.split(' | ')[1]);
    assert.deepEqual(await after(x(opened(at(-20), 'x'), closed(at(3)), marked(at(70)))), [GONE, 'Staff marked it as a false alarm.']);
    assert.deepEqual(await after(x(opened(at(-20), 'x'), closed(at(-5)), marked(at(70)))), ['Staff marked it as a false alarm.'], 'it was over before');
    assert.deepEqual(await after(x(opened(at(-20), 'x'), by(at(3), { reason: 'false-alarm' }), marked(at(3)))), ['Staff closed it as a false alarm.']);
    assert.deepEqual(await after(x(opened(at(-20), 'x'), closed(at(3)), marked(at(70)), marked(at(80), 'correct'))), [GONE], 'the newest answer counts');
    assert.deepEqual(await after(x(opened(at(-20), 'x'), marked(at(-10)))), ['It is not closed.'], 'the first part has it');
    assert.match((await after(x(opened(at(10), 'x'), closed(at(20)), marked(at(70)))))[0], / Staff marked it as a false alarm later[.]$/);
    assert.deepEqual((await words(x(opened(at(-20), 'x'), by(at(-5), { reason: 'false-alarm' }), marked(at(-5))))).faults[0], name('x') + ' | Staff had closed it at 10:25 am as a false alarm.');
});

test('a fault found after the hour is told when checks around the sign off found it, or when nobody knows and the sign off itself failed there', async () => {
    const told = async (rows, t) => (await words({ health: [], ...rows }, rowOf(t))).after.filter((l) => l.startsWith('x | ')).length, walks = runs('save', [-5, 'ok'], [65], [70]);
    assert.deepEqual([await told({ faults: [on(SAVE, 70, 65)], walks }, FAILED), await told({ faults: [on(SAVE, 70, 65)], walks }), await told({ faults: [on(KIOSK, 70, 65)] }, FAILED)], [1, 0, 0]);
    assert.equal(await told({ faults: [on(SAVE, 70, 65)], walks: [...walks, ...runs('save', [30, 'ok'])] }, FAILED), 0, 'a check was fine in between');
});

test('in words, a save fault whose path checks are gone: what it was later is not known, in both parts', async () => {
    const save = (m) => fault([opened(at(m), 'x', { severity: 'critical' })], { detector: 'path', subject: 'save', state: 'warn' }), gone = { ...steady(), oldest: { walk: at(6000) } };
    assert.deepEqual((await words({ ...gone, faults: [save(-20)] })).faults, [`${name('x')} | ${OPEN} Whether it changed after that is not known.`]);
    assert.match((await words({ ...gone, faults: [save(5)] })).after[0], /Whether it changed later is not known\.$/);
    assert.match((await words({ ...steady(), faults: [save(-20)], broken: ['run_trigger'] })).faults[0], /Whether it changed after that could not be read\.$/, 'the checks cannot be read, and the oldest one can');
    for (const read of ['step_detail', 'AS t FROM maintenance_checks']) assert.match((await words({ ...steady(), walks: warnings('save', [-10], [5]), faults: [save(-20)], broken: [read], oldest: { walk: at(6000) } })).faults[0], /Whether it changed after that could not be read\.$/, read);
    // the photo fault that it became is told as a change, because it is not worse
    const { PHOTO_FAILED } = require('../../backend/features/maintenance/saveCheck'), only = (m) => ({ t: at(m), state: 'warn', steps: [['save', 'warn', 400, PHOTO_FAILED]] });
    assert.match((await words({ ...steady(), walks: [step(at(-21), 'down', null), only(5), only(10)], faults: [save(-20)] })).after[0], /^Photos cannot be saved \| It changed\.$/);
});

const NOT_YET_CHECKED = 'No check is recorded since this sign off yet.', bare = (m) => ({ ...fault([ev(at(m), 'seen')]), closed: at(m + 9) });
const LOST = 'so a fault may be missing here.', ALARMS = 'Whether fault alarms were on all the time is not known.';
const upTo = (m) => steady(-18, m), week = 9 * DAY;
// name, the rows, when it is read, the last line of the second part
const LOOKED = [
    ['5 minutes after it', upTo(2), at(5), 'Until now, 10:35 am, no fault was found.'],
    ['the PC went to sleep', upTo(12), T + DAY, `Until 10:42 am no fault was found. No check is recorded after that, ${LOST}`],
    ['it slept at once', upTo(-3), T + DAY, `No check is recorded after this sign off, ${LOST}`],
    ['a hole in the middle', { health: [...upTo(12).health, ...steady(42, 90).health], snaps: [...upTo(12).snaps, ...steady(42, 90).snaps] }, T + DAY, `${QUIET} No check is recorded between 10:42 am and 11:12 am, ${LOST}`],
    ['fault alarms were off', steady(-18, 90, (m) => (m >= 7 ? 'detection-off' : 'on')), T + DAY, `${QUIET} At 10:37 am fault alarms were off, ${LOST}`],
    ['they were off before it already', steady(-18, 90, () => 'detection-off'), T + DAY, `${QUIET} At 10:27 am fault alarms were off, ${LOST}`],
    ['one alarm was off', steady(-18, 90, (m) => (m === 7 ? 'detector-off' : 'on')), T + DAY, `${QUIET} At 10:37 am the alarm of the visitor path check was off, ${LOST}`],
    ['nobody knows whether they were on', { health: steady().health, oldest: { snap: at(6000), walk: at(6000) } }, T + week, `${QUIET} ${ALARMS}`],
    ['no check of that time is kept', { oldest: { database: at(6000), kiosk: at(6000), snap: at(6000), walk: at(6000) } }, T + 40 * DAY, `The checks of that time are no longer kept, ${LOST}`],
    ['none is kept, and one kind could not be read as well', { oldest: { database: at(6000), kiosk: at(6000), snap: at(6000), walk: at(6000) }, broken: ['FROM health_check_results WHERE check_key IN'] }, T + 40 * DAY, `The checks of that time are no longer kept, ${LOST}`],
    ['one kind of check would still be there', { oldest: { database: at(6000), kiosk: at(6000), snap: at(6000), walk: at(6000) } }, T + week, `No check is recorded after this sign off, ${LOST}`],
    ['the checks cannot be read', { ...steady(), broken: ['FROM health_check', 'FROM maintenance_'] }, T + DAY, `The checks after it could not be read, ${LOST}`],
    ['the checks cannot be read, a moment after it', { broken: ['FROM health_check', 'FROM maintenance_'] }, at(5), `The checks after it could not be read, ${LOST}`],
    ['one kind of check cannot be read and the others are not there', { broken: ['FROM health_check_results WHERE check_key IN'] }, T + DAY, `The checks after it could not be read, ${LOST}`],
    ['the System Health checks cannot be read, and the others can', { ...steady(), walks: runs('start', [5, 'ok'], [40, 'ok']), snaps: [], broken: ['FROM health_check_results WHERE check_key IN'] }, T + DAY, `The System Health checks after it could not be read, so a failed one may be missing here. Until 11:10 am no fault was found. No other check is recorded after that, ${LOST} No other check is recorded between 10:35 am and 11:10 am, ${LOST} ${ALARMS}`],
    ['the visitor path checks cannot be read, and the others can', { ...steady(), broken: ['FROM maintenance_checks'] }, T + DAY, `The visitor path checks after it could not be read, so a failed one may be missing here. ${QUIET}`],
    ['the oldest rows cannot be read, and no check is there', { broken: ['MIN('] }, T + DAY, `The checks after it could not be read, ${LOST}`],
    ['the alarms were off only before the snapshot of the moment', steady(-18, 90, (m) => (m === -13 ? 'detection-off' : 'on')), T + DAY, QUIET],
    ['the faults cannot be read', { ...steady(), broken: ['FROM incidents'] }, T + DAY, 'The faults after it could not be read.'],
    ['their history cannot be read', { ...steady(), faults: [live(at(5))], broken: ['incident_events'] }, T + DAY, `The history of some faults could not be read, so they are missing here. ${MORE}`],
    ['one has no history, because it was never written', { ...steady(), faults: [bare(5)] }, T + DAY, `Some faults have no history in the record, so they are missing here. ${MORE}`],
    ['one without its history opened after the hour', { ...steady(), faults: [bare(70)] }, T + DAY, QUIET],
    ['the sheet was opened before the next check', { health: [check(at(-2))] }, at(14), NOT_YET_CHECKED],
    ['the same, and one kind of check cannot be read', { health: [check(at(-2))], broken: ['FROM maintenance_checks'] }, at(4), `The checks after it could not be read, ${LOST}`],
    ['the same, and nothing ran for longer than two checks are apart', { health: [check(at(-2))] }, at(40), `No check is recorded after this sign off, ${LOST}`],
    ['a fault was found days later, and its start cannot be read', { ...steady(), faults: [fault([opened(at(2 * 24 * 60), 'x')])], broken: ['reliability_episodes'] }, T + 3 * DAY, `Whether faults found later had begun by then could not be read. ${QUIET}`],
    ['a fault was found days later, and its history cannot be read', { ...steady(), faults: [fault([opened(at(2 * 24 * 60), 'x')])], broken: ['incident_events'] }, T + 3 * DAY, `Whether faults found later had begun by then could not be read. ${QUIET}`],
    ['the same, and another one opened in the hour', { ...steady(), faults: [fault([opened(at(2 * 24 * 60), 'x')]), { ...fault([opened(at(20), 'y')]), id: 78 }], broken: ['incident_events'] }, T + 3 * DAY, `The history of some faults could not be read, so they are missing here. Whether faults found later had begun by then could not be read. ${MORE}`]
];
for (const [what, rows, now, last] of LOOKED) test(`in words, until when somebody looked: ${what}`, async () => assert.deepEqual((await words(rows, rowOf(), { now })).after, [last]));

test('in words, a fault that was open stays "open since", also when a check before this sign off was fine again', async () => {
    const kiosk = [opened(at(-20), 'Kiosk server not reachable', 'critical'), closed(at(3))], start = [opened(at(-19), 'Kiosk start screen not loading'), closed(at(4))];
    const { faults, said } = await words({ ...steady(), health: looks('kiosk', [-25], [-20], [-3, 'ok']), walks: runs('start', [-24], [-19], [-4, 'ok']), faults: [fault(kiosk, KIOSK), { ...fault(start, START), id: 78 }] });
    assert.deepEqual([faults.map((l) => l.split(' | ')[1]), said['Kiosk server']], [['Open since 10:10 am.', 'Open since 10:11 am.'], 'Checked at 10:27 am. It was fine.']);
});

test('in words, incidents that the clean up deleted are never called none', async () => {
    const rows = { ...steady(), health: [...steady().health, ...looks('kiosk', [-5], [5])] }, now = T + 8 * DAY, keep = () => ({ database: 30, kiosk: 30, walk: 8, snap: 8, faults: 7 }), GONE_NOW = 'The faults of that time are no longer kept';
    const { faults, said, after } = await words(rows, rowOf(), { now, keep });
    assert.deepEqual([faults[0], said['Kiosk server'], after], [GONE_NOW + '.', 'Checked at 10:25 am. It failed.', ['Kiosk server | A check failed.', `${GONE_NOW}, ${LOST}`]]);
    const some = await words({ ...rows, faults: [live(at(-20))] }, rowOf(), { now, keep });
    assert.deepEqual([some.faults[1], some.after.pop()], ['The other faults of that time are no longer kept.', `${GONE_NOW}, ${LOST}`], 'one that is not closed stays');
    assert.equal((await words({ ...rows, broken: ['FROM incidents'] }, rowOf(), { now, keep })).faults[0], 'The faults of that time could not be read.');
    const proofs = plain(page.past.parts(rowOf(), (await words(rows, rowOf(), { now, keep })).answer)).map((p) => p.lines.map((l) => l.proof).filter((x) => /^Closed incidents/.test(x)));
    assert.deepEqual(proofs, Array(2).fill(['Closed incidents are only kept from Sat 10:30:00 am on.']));
});

test('in words, the checks and the parts without an answer', async () => {
    const rows = { ...steady(), walks: [step(at(-5), 'down', 400)] }, one = async (more) => { const { said } = await words({ ...rows, ...more }); return [said.Database, said['Kiosk server'], said['Visitor path'], said.Tablets]; };
    const NONE = 'No check is recorded in the 15 minutes before.', ROOM = 'Checked at 10:27 am. 1 of 2 tablets was online. The kiosk was meant to be open.', UNREAD = 'What it found then could not be read.';
    assert.deepEqual(await one({}), ['Checked at 10:27 am. It was fine.', NONE, 'Checked at 10:25 am. It failed at "Saving a sign off". No fault was open for it then.', ROOM]);
    assert.deepEqual(await one({ health: [check(at(-2), 'down'), check(at(-2), 'warn', 'kiosk')], walks: [step(at(-5), 'ok', 400)] }), ['Checked at 10:28 am. It failed. No fault was open for it then.', 'Checked at 10:28 am. It needed a look.', 'Checked at 10:25 am. It passed.', ROOM]);
    assert.deepEqual(await one({ broken: ['FROM health_check', 'FROM maintenance_'] }), Array(4).fill(UNREAD));
    assert.deepEqual((await one({ walks: [], snaps: [], oldest: { walk: at(6000), snap: at(6000) } })).slice(2), Array(2).fill('Its checks of that time are no longer kept.'));
    // a snapshot and checks with a part that was not recorded, and two results that the page has no word for
    const { answer } = await words(rows), data = answer.data, room = (more) => plain(page.past.thenLines(rowOf(), { ...answer, data: { ...data, snaps: [{ t: at(-2), alarms: 'on', tablets: null, open: null, ...more }] } })).pop().text;
    assert.deepEqual([room({}), room({ tablets: { online: 0, known: 0 }, open: false }), room({ tablets: { online: 2, known: 2 }, open: true })], ['Checked at 10:28 am. How many tablets were online is not recorded. Whether the kiosk was meant to be open is not recorded.', 'Checked at 10:28 am. No tablet was known. The kiosk was meant to be closed.', 'Checked at 10:28 am. 2 of 2 tablets were online. The kiosk was meant to be open.']);
    assert.deepEqual((await one({ health: [check(at(-2), 'off')], walks: [step(at(-5), 'odd', 400)] })).filter((x, i) => i !== 1), ['Checked at 10:28 am. Its result is not known.', 'Checked at 10:25 am. Its result is not known.', ROOM]);
    const half = { ...answer, data: { ...data, incidents: [...(await words({ faults: [live(at(-4))] })).answer.data.incidents, { id: 5, openedAt: at(-3) }] } };
    assert.deepEqual(text(page.past.thenLines(rowOf(), half)).slice(1, 3), [`${name('Tablet quiet')} | Open since 10:26 am.`, 'The other faults of that time could not be read.']);
    const faults = async (more) => (await words({ ...rows, ...more })).faults, off = (alarms) => ({ snaps: [snap(at(-2), alarms)] });
    assert.deepEqual(await faults({ broken: ['FROM incidents'] }), ['The faults of that time could not be read.']);
    assert.deepEqual(await faults(off('detection-off')), ['No fault is recorded as open then.', 'At 10:28 am fault alarms were off, so a fault could have gone unnoticed.']);
    assert.deepEqual(await faults(off(null)), ['No fault is recorded as open then.', 'Whether fault alarms were on then is not known.']);
});

// a passed save test is used again for an hour, and the mail step gives the answer of the mail check again
test('in words, a path check that used an older save test names the time of that test', async () => {
    const saves = (...step) => walk(at(-5), 'ok', ['db', 'ok', 5], ['save', 'ok', 400, undefined, ...step], ['mail', 'ok', null]), CHECKED = 'Checked at 10:25 am. It passed.';
    const one = async (...list) => { const { answer, said } = await words({ ...steady(), walks: list }); return [said['Visitor path'], page.past.thenLines(rowOf(), answer).find((l) => l.label === 'Visitor path').proof.replace(/\s/g, ' ')]; };
    const PROOF = (tested) => `The visitor path check of 10:25:00 am. Database: fine, Saving a sign off: fine${tested}, Mail: fine in the last mail check.`;
    assert.deepEqual(await one(saves(iso(at(-30)))), [CHECKED + ' Saving was last tested at 10:00 am.', PROOF(' in the test of 10:00:00 am')]);
    assert.deepEqual(await one(saves(null)), [CHECKED + ' When saving was last tested is not recorded.', PROOF(', and when that was tested is not recorded')]);
    for (const own of [iso(at(-5)), iso(at(-4, -58))]) assert.deepEqual(await one(saves(own)), [CHECKED, PROOF('')], 'it was tested in this check');
    const failed = walk(at(-5), 'down', ['db', 'down', 5], ['save', 'skipped', null]);
    assert.equal((await one(failed))[0], 'Checked at 10:25 am. It failed at "Database". No fault was open for it then.');
    const st = await known({ walks: [saves(iso(at(-30)))] }), drawn = page.pb.stateAt((await around({ walks: [saves(iso(at(-30)))] })).data, T);
    assert.deepEqual([st.o.lastRun.steps[1].testedAt, 'testedAt' in drawn.o.lastRun.steps[1]], [iso(at(-30)), false], 'the twin gets what it got before');
});

test('in words, saving that was not tested again after a sign off that failed is named', async () => {
    const last = async (walks, t = FAILED, now = at(12)) => (await words({ ...upTo(12), walks }, rowOf({ email_state: null, ...t }), { now, of: t === FAILED ? `t9-${T0}` : '41' })).after.at(-1), UNTIL = 'Until now, 10:42 am, no fault was found.', NOT = ' Saving was not tested again in that time.';
    const again = runs('save', [-30, 'ok'], [2, 'ok', -30], [7, 'ok', -30]);
    assert.equal(await last(again), UNTIL + NOT);
    assert.equal(await last(again, { outcome: 'error' }), UNTIL + NOT, 'a save that was only found later');
    assert.equal(await last([...again, ...runs('save', [11, 'ok'])]), UNTIL);
    assert.equal(await last(runs('save', [-30, 'ok'], [2, 'ok', -30], [7, 'ok', null])), UNTIL + ' Whether saving was tested again in that time is not recorded.');
    assert.equal(await last(runs('save', [2, 'ok', null], [7, 'ok'])), UNTIL, 'one test is known');
    assert.equal(await last(again, {}), UNTIL, 'this sign off was saved itself');
    assert.equal(await last([]), UNTIL, 'no path check at all');
    // the path checks can stop before the others
    const stopped = async (m) => (await words({ ...steady(), walks: [...again, ...runs('save', [m, 'ok', -30])] }, rowOf({ email_state: null, ...FAILED }), { of: `t9-${T0}` })).after.at(-1);
    assert.deepEqual([await stopped(46), await stopped(44)], [`${QUIET}${NOT}`, `${QUIET} Saving was not tested again by 11:14 am.`]);
});

// the checks that failed after the sign off: [the rows, the lines of them]
const FAILS = [
    ['checks of one part without a fault', { health: [...looks('kiosk', [-5], [5], [10], [15, 'ok'], [20], [25, 'ok']), ...looks('database', [5, 'ok'])] }, ['Kiosk server | 3 checks failed. The last one ran at 10:50 am. No fault was open for it then.']],
    ['one check', { health: looks('email', [15]) }, ['Mail login | A check failed. No fault was open for it then.']],
    ['they still failed at the end of the hour, and the checks after it are not read', { health: [...looks('kiosk', [50], [55], [60], [65]), ...looks('database', [60, 'ok'])] }, ['Kiosk server | 3 checks failed. No fault was open for it then.']],
    ['the same for the visitor path', { walks: runs('save', [55], [60], [65, 'ok']) }, ['Visitor path | 2 checks failed at "Saving a sign off". No fault was open for it then.']],
    ['two parts, and the step of the visitor path', { health: looks('database', [6]), walks: [...runs('save', [5]), ...runs('questions', [12], [17, 'ok'])] }, ['Visitor path | 2 checks failed at "Saving a sign off" and "Questions". The last one ran at 10:42 am. No fault was open for it then.', 'Database | A check failed. No fault was open for it then.']],
    ['the fault that was found by them', { faults: [on(KIOSK, 10, 5)], health: looks('kiosk', [5], [10], [15]) }, []],
    ['checks before it began, and after staff closed it', { faults: [{ ...on(KIOSK, 10, 8), events: [opened(at(10), 'x'), ev(at(12), 'resolved', {})] }], health: looks('kiosk', [3], [5, 'ok'], [8], [10], [15], [20, 'ok']) }, ['Kiosk server | 2 checks failed. The last one ran at 10:45 am. No fault was open for it then.']],
    ['a fault that was open at the sign off', { faults: [fault([opened(at(-9), 'x')], KIOSK)], health: looks('kiosk', [5], [10]) }, []],
    ['a fault of another part', { faults: [fault([opened(at(-9), 'x')], MAILS)], health: looks('kiosk', [5]) }, ['Kiosk server | A check failed. No fault was open for it then.']],
    ['a fault of another step', { faults: [fault([opened(at(-9), 'x')], { ...SAVE, subject: 'questions' })], walks: runs('start', [5]) }, ['Visitor path | A check failed at "Start screen". No fault was open for it then.']],
    ['the steps fail when the database is away', { faults: [fault([opened(at(-9), 'x')], { kind: 'down' })], walks: runs('save', [5]) }, []],
    ['the first steps fail when the kiosk server is away, and saving does not', { faults: [fault([opened(at(-9), 'x')], KIOSK)], walks: [...runs('start', [5]), ...runs('save', [10])] }, ['Visitor path | A check failed at "Saving a sign off". No fault was open for it then.']],
    ['a check without its steps', { walks: [{ t: at(5), state: 'down', steps: [] }] }, ['Visitor path | A check failed. No fault was open for it then.']],
    ['a warning is no failure', { health: looks('kiosk', [5, 'warn']), walks: runs('save', [5, 'warn']) }, []],
    ['the faults cannot be read', { health: looks('kiosk', [5]), broken: ['FROM incidents'] }, ['Kiosk server | A check failed.']],
    ['a fault has no history', { health: looks('kiosk', [5]), faults: [bare(3)] }, ['Kiosk server | A check failed.']]
];
for (const [what, rows, want] of FAILS) test(`in words, the checks that failed after it: ${what}`, async () => {
    const { after } = await words({ health: [], ...rows });
    assert.deepEqual(after.filter((l) => /check(s)? failed/.test(l)), want);
    assert.equal(/no fault was found/.test(after.at(-1)), !want.length && !rows.faults, after.at(-1));
});

test('the last failed check is only the last one when the next check came within 15 minutes', async () => {
    const line = async (list, now) => (await words({ health: looks('kiosk', [5], [10], ...list) }, rowOf(), { now })).after.find((l) => l.includes('checks failed')).replace('Kiosk server | 2 checks failed.', '').replace(' No fault was open for it then.', '');
    assert.deepEqual([await line([[25, 'ok']]), await line([[26, 'ok']]), await line([], at(25)), await line([], at(26))], [' The last one ran at 10:40 am.', '', ' The last one ran at 10:40 am.', '']);
    // the check of another part does not speak for it, and what ran after the hour was not read
    const other = await words({ health: [...looks('kiosk', [5], [10]), ...looks('database', [20, 'ok'])] }), late = await words({ health: looks('kiosk', [50], [55]) }, rowOf(), { now: at(62) });
    assert.deepEqual([other, late].map(({ after }) => after.some((l) => l.includes('The last one ran'))), [false, false]);
});

test('the last failed check up to now is the last one', async () => {
    const { after } = await words({ health: looks('kiosk', [5], [10]) }, rowOf(), { now: at(12) });
    assert.ok(after.includes('Kiosk server | 2 checks failed. The last one ran at 10:40 am. No fault was open for it then.'), after.join(' // '));
});

test('in words, a failed check in the first part has no fault only when none was open for it', async () => {
    const said = async (rows, label) => / No fault was open for it then[.]$/.test((await words({ health: [], ...rows })).said[label]), kiosk = looks('kiosk', [-3]), save = runs('save', [-3]);
    assert.deepEqual([await said({ health: kiosk }, 'Kiosk server'), await said({ walks: save }, 'Visitor path')], [true, true]);
    assert.deepEqual([await said({ health: kiosk, faults: [fault([opened(at(-3), 'x')], KIOSK)] }, 'Kiosk server'), await said({ walks: save, faults: [fault([opened(at(-3), 'x')], { ...SAVE, state: undefined })] }, 'Visitor path')], [false, false]);
    assert.equal(await said({ health: kiosk, faults: [fault([opened(at(-3), 'x')], MAILS)] }, 'Kiosk server'), true, 'a fault of the mail');
    assert.equal(await said({ health: kiosk, broken: ['FROM incidents'] }, 'Kiosk server'), false, 'nobody knows');
    assert.equal(await said({ health: looks('kiosk', [-3, 'warn']) }, 'Kiosk server'), false);
    assert.deepEqual((await words({ ...steady(), faults: [bare(-5)] })).faults, ['Some faults have no history in the record, so they are missing here.']);
});

test('in words, a fault that was still open at the end of the hour', async () => {
    const last = async (events, more, now) => { const { after } = await words({ ...steady(), faults: [fault(events, more)] }, rowOf(), { now: now || T + DAY }); return after.slice(0, -1); };
    assert.deepEqual(await last([opened(at(-20), 'x'), closed(at(75))]), ['x | It was still open.'], 'closed later');
    assert.deepEqual(await last([opened(at(-20), 'x')], { seen: at(200) }), ['x | It was still open.'], 'found again later');
    assert.deepEqual(await last([opened(at(-20), 'x')], { seen: at(25) }), ['x | It was last found at 10:55 am and is not closed.']);
    assert.deepEqual(await last([opened(at(-20), 'x')], { seen: at(3) }, at(4)), ['x | It was last found at 10:33 am and is not closed.'], 'the hour is not over');
    assert.deepEqual(await last([opened(at(-20), 'x'), ev(at(9), 'severity', { to: 'critical', title: 'y' }), ev(at(70), 'severity', { to: 'critical', title: 'z' }), closed(at(75))]), ['y | It got worse.', 'y | It was still open.'], 'its title of then');
});

test('an email that is queued was on its way, and an hour and a half later nobody knows what became of it', async () => {
    const said = async (now) => (await words(steady(), rowOf({ email_state: 'queued' }), { now })).after.find((l) => /email/.test(l));
    assert.deepEqual([await said(at(1)), await said(at(90)), await said(at(91))], ['Its email was on its way.', 'Its email was on its way.', 'Its email was on its way. What became of it is not recorded.']);
});

test('an answer that is not about the open journey is not shown, and one about the row of its late save fits it', async () => {
    const t = rowOf({ email_state: 'sent', email_ms: 3000 }), { answer } = await words(steady(), t);
    assert.equal(page.past.notThis(t, answer), '');
    const back = 'The clock of the server was put back since this sign off, so what was known then cannot be shown.', read = async (now) => page.past.notThis(t, (await words(steady(), t, { now })).answer);
    assert.deepEqual([await read(T), await read(T - 1), await read(at(-53))], ['', back, back]);
    texts.push(back);
    for (const [got, why] of [[null, 'What is saved about the time around this sign off could not be read.'], [{ at: T, moment: null }, 'The record of this sign off is not there any more, so this part cannot be shown.'],
        [{ ...answer, id: 77, moment: { at: T - DAY, kind: 'answered' } }, 'The server has another record under this link now. Open the sign off again to see this part.']]) {
        assert.equal(page.past.notThis(t, got), why);
        texts.push(why);
    }
    // in the order of time, and what has no time last. A start that could not be read is not called "not recorded"
    const many = await words({ ...steady(), faults: [fault([opened(at(2), 'x'), closed(at(9))])], broken: ['reliability_episodes'] }, rowOf({ email_state: 'queued', wall2d_at: iso(at(5)), wall3d_at: iso(at(1)) }));
    assert.deepEqual(many.after, ['The 3D wall asked for its leaves, and this one was among them.', `${name('x')} | A check found it. When it began could not be read. It was closed at 10:39 am. The checks had not found it any more.`, 'The 2D wall asked for its leaves, and this one was among them.', 'Its email was on its way. What became of it is not recorded.', MORE]);
    const late = rowOf({ ...LATE, id: 12 }), old = rowOf(LEFT), newer = (await words(steady(), late)).answer, older = (await words(steady(), old)).answer;
    assert.deepEqual([newer.id, older.id, page.past.notThis(old, newer), text(page.past.thenLines(old, newer))], [12, 9, '', text(page.past.thenLines(old, older))]);
    assert.deepEqual(text(page.past.afterList(old, newer)), ['Its record has changed since it was opened. Open it again to see what became of it.', QUIET]);
    assert.deepEqual(text(page.past.afterList(late, older)), ['It was saved, 1 min 5 s after it arrived.', 'No email went out for it.', QUIET]);
});

const MAIL = { email_state: 'sent', email_ms: 3000 }, UNKNOWN = /not known|not recorded|not be read|no longer kept|No check is recorded|may be missing|unnoticed/;
// both parts for these rows. What is not known never has the mark of what was fine
async function parts(rows, t = rowOf(), now = T + DAY) {
    const made = plain(page.past.parts(t, (await words(rows, t, { now })).answer));
    for (const l of made.flatMap((p) => p.lines)) if (!l.name && UNKNOWN.test(l.text)) assert.equal(l.tone, 'none', l.text);
    texts.push(...made.flatMap((p) => [p.how, ...p.lines.map((l) => l.proof)]));
    return made;
}

// name, the rows, the title of the first part after "Known at 10:30 am: "
const OPEN_1 = (min, title, more = {}, ...events) => fault([opened(at(min), title), ...events.map((e) => ({ ...e, id: nextId++ }))], { closed: null, ...more }), ALL = ['database', 'kiosk'].flatMap((key) => looks(key, [-2, 'ok'])), GOOD = { health: ALL, walks: runs('save', [-3, 'ok']), snaps: [snap(at(-2))] };
const SHORT_THEN = [
    ['nothing at all', GOOD, 'no fault was open'],
    ['one fault', { ...GOOD, faults: [OPEN_1(-20, 'a')] }, '1 fault was open'],
    ['two, one of them got worse at about the same moment', { ...GOOD, faults: [OPEN_1(-20, 'a'), OPEN_1(-30, 'b', {}, ev(at(0, -5), 'severity', { to: 'critical' }))] }, '2 faults were open'],
    ['two open ones and a failed check', { ...GOOD, health: [...looks('database', [-2]), ...looks('kiosk', [-2, 'ok'])], faults: [OPEN_1(-20, 'a'), OPEN_1(-30, 'b')] }, '2 faults were open'],
    ['one that was found at about the same moment', { ...GOOD, faults: [OPEN_1(-0.1, 'a')] }, 'whether 1 fault was open is not certain'],
    ['two that were closed at about the same moment', { ...GOOD, faults: [-20, -30].map((m) => fault([opened(at(m), 'a'), closed(at(0, -5))])) }, 'whether 2 faults were open is not certain'],
    ['one for certain and one not', { ...GOOD, faults: [OPEN_1(-20, 'a'), OPEN_1(-0.1, 'b')] }, '1 fault was open, and for 1 more it is not certain'],
    ['one that staff had marked as a false alarm', { ...GOOD, faults: [OPEN_1(-20, 'a', {}, marked(at(-10)))] }, '1 fault was marked as a false alarm'],
    ['one that was marked and closed at about the same moment: nobody knows whether it was still open', { ...GOOD, faults: [fault([opened(at(-20), 'a'), marked(at(-2)), closed(at(0, -5))])] }, '1 fault was marked as a false alarm'],
    ['two of them', { ...GOOD, faults: [-20, -30].map((m) => OPEN_1(m, 'a', {}, marked(at(-10)))) }, '2 faults were marked as false alarms'],
    ['a false alarm beside a fault', { ...GOOD, faults: [OPEN_1(-20, 'a', {}, marked(at(-10))), OPEN_1(-30, 'b')] }, '1 fault was open'],
    ['one that had just been closed', { ...GOOD, faults: [fault([opened(at(-20), 'a'), closed(at(-5))])] }, 'no fault was open any more'],
    ['the same without a snapshot', { ...GOOD, snaps: [], faults: [fault([opened(at(-20), 'a'), closed(at(-5))])] }, 'no fault is recorded as still open'],
    ['the alarms are not known', { ...GOOD, snaps: [] }, 'no fault is recorded as open'],
    ['the alarms were off', { ...GOOD, snaps: [snap(at(-2), 'detection-off')] }, 'no fault is recorded as open, but fault alarms were off'],
    ['one alarm was off', { ...GOOD, snaps: [snap(at(-2), 'detector-off')] }, 'no fault is recorded as open, but one fault alarm was off'],
    ['a fault had begun, and nothing shows that anybody knew it', { ...GOOD, faults: [on(KIOSK, 10, -5)] }, 'no open fault was known'],
    ['a check had failed', { ...GOOD, health: [...looks('database', [-2, 'ok']), ...looks('kiosk', [-2])] }, 'no fault was open, but a check had failed'],
    ['a path check had failed', { ...GOOD, walks: runs('save', [-3]) }, 'no fault was open, but a check had failed'],
    ['a check needed a look', { ...GOOD, health: [...looks('database', [-2, 'warn']), ...looks('kiosk', [-2, 'ok'])] }, 'no fault was open, but a check needed a look'],
    ['a path check needed a look', { ...GOOD, walks: runs('questions', [-3, 'warn']) }, 'no fault was open, but a check needed a look'],
    ['one failed and another one needed a look', { ...GOOD, health: [...looks('database', [-2, 'warn']), ...looks('kiosk', [-2])] }, 'no fault was open, but a check had failed'],
    ['a check had failed, and the alarms were off', { ...GOOD, health: [...looks('database', [-2, 'ok']), ...looks('kiosk', [-2])], snaps: [snap(at(-2), 'detection-off')] }, 'a check had failed, and fault alarms were off'],
    ['one that had just been closed, and one alarm was off', { ...GOOD, snaps: [snap(at(-2), 'detector-off')], faults: [fault([opened(at(-20), 'a'), closed(at(-5))])] }, 'one fault alarm was off'],
    ['the failed check belongs to a false alarm', { ...GOOD, health: [...looks('database', [-2, 'ok']), ...looks('kiosk', [-2])], faults: [OPEN_1(-20, 'a', KIOSK, marked(at(-10)))] }, '1 fault was marked as a false alarm'],
    ['the failed path check belongs to a false alarm', { ...GOOD, walks: runs('save', [-3]), faults: [OPEN_1(-20, 'a', SAVE, marked(at(-10)))] }, '1 fault was marked as a false alarm'],
    ['a failed check of another part beside a false alarm', { ...GOOD, health: [...looks('database', [-2]), ...looks('kiosk', [-2, 'ok'])], faults: [OPEN_1(-20, 'a', KIOSK, marked(at(-10)))] }, '1 fault was marked as a false alarm, and a check had failed'],
    ['a path check failed at two steps, and only one of them belongs to a false alarm', { ...GOOD, walks: [walk(at(-3), 'down', ['questions', 'down', 400], ['save', 'down', 9000])], faults: [OPEN_1(-20, 'a', SAVE, marked(at(-10)))] }, '1 fault was marked as a false alarm, and a check had failed'],
    ['a failed path check without its steps', { ...GOOD, walks: [walk(at(-3), 'down')] }, 'no fault was open, but a check had failed'],
    ['nobody looked', { snaps: [snap(at(-2))] }, 'no fault was open, but no check is recorded'],
    ['a failed check of the mail login, which has no line in this part', { ...GOOD, health: [...ALL, ...looks('email', [-2])] }, 'no fault was open'],
    ['no check and no snapshot', {}, 'no fault is recorded as open, but no check is recorded'],
    ['the only checks ran at about the same moment', { ...GOOD, health: ['database', 'kiosk'].flatMap((key) => looks(key, [-0.02, 'ok'])), walks: [walk(at(-0.02), 'ok', ['save', 'ok', 9000])] }, 'no fault was open, but no check had finished for certain'],
    ['the same beside a false alarm: too long for one line', { ...GOOD, health: ['database', 'kiosk'].flatMap((key) => looks(key, [-0.02, 'ok'])), walks: [walk(at(-0.02), 'ok', ['save', 'ok', 9000])], faults: [OPEN_1(-20, 'a', {}, marked(at(-10)))] }, '1 fault was marked as a false alarm'],
    ['two results that the page has no word for, and one that was not recorded', { ...GOOD, health: looks('database', [-2, 'off']), walks: [walk(at(-3), 'odd', ['save', 'odd', 400])] }, 'no fault was open, but no result of a check is known'],
    ['one result that it has no word for', { ...GOOD, walks: [walk(at(-3), 'odd', ['save', 'odd', 400])] }, 'no fault was open'],
    ['a false alarm, and nobody looked', { snaps: [snap(at(-2))], faults: [OPEN_1(-20, 'a', {}, marked(at(-10)))] }, '1 fault was marked as a false alarm, and no check is recorded'],
    ['a false alarm, and the checks could not be read', { ...GOOD, faults: [OPEN_1(-20, 'a', {}, marked(at(-10)))], broken: ['FROM maintenance_checks'] }, '1 fault was marked as a false alarm, and some checks could not be read'],
    ['the faults could not be read', { ...GOOD, broken: ['FROM incidents'] }, 'the faults could not be read'],
    ['the checks could not be read', { ...GOOD, broken: ['FROM health_check_results', 'FROM maintenance_checks'] }, 'no fault was open, but the checks could not be read'],
    ['some of them', { ...GOOD, broken: ['FROM maintenance_checks'] }, 'no fault was open, but some checks could not be read'],
    ['the snapshots could not be read, so nobody knows whether alarms were on', { ...GOOD, broken: ['FROM maintenance_snapshots'] }, 'no fault is recorded as open, but not everything could be read'],
    ['only the oldest one could not be read, and the one of that time says that alarms were on', { ...GOOD, broken: ['MIN('] }, 'no fault was open'],
    ['the same when nobody looked', { broken: ['FROM maintenance_snapshots'] }, 'no check is recorded, and not everything could be read'],
    ['neither they nor the path checks', { ...GOOD, broken: ['FROM maintenance_'] }, 'some checks could not be read'],
    ['the same with one that had just been closed: too long for one line', { ...GOOD, faults: [fault([opened(at(-20), 'a'), closed(at(-5))])], broken: ['FROM maintenance_snapshots'] }, 'not everything could be read'],
    ['one had failed, and others could not be read', { ...GOOD, health: [...looks('database', [-2, 'ok']), ...looks('kiosk', [-2])], broken: ['FROM maintenance_checks'] }, 'a check had failed, and some checks could not be read']
];
test('the title of the first part says in one line what its lines say, and never more', async () => {
    for (const [what, rows, short] of SHORT_THEN) assert.equal((await parts(rows))[0].short, short, what);
    // no tablet was online while the kiosk was meant to be open
    const { answer } = await words(GOOD), room = (more) => plain(page.past.parts(rowOf(), { ...answer, data: { ...answer.data, snaps: answer.data.snaps.map((s) => ({ ...s, ...more })) } }))[0].short;
    assert.deepEqual([room({ tablets: { online: 0, known: 2 }, open: true }), room({ tablets: { online: 0, known: 2 }, open: false }), room({ tablets: { online: 0, known: 0 }, open: true })], ['no fault was open, but no tablet was online', 'no fault was open', 'no fault was open']);
    assert.equal(room({ tablets: { online: 0, known: 2 }, open: true, alarms: 'detection-off' }), 'no tablet was online, and fault alarms were off');
    // why faults of that time are missing: without a history, or with one that could not be read
    const bare = (history, open = []) => plain(page.past.parts(rowOf(), { ...answer, data: { ...answer.data, incidents: [...open, { id: 7, title: 'x', openedAt: at(-9), closedAt: null, stretches: [], history }] } }))[0].short, live = answer.data.incidents, with1 = (await words({ ...GOOD, faults: [OPEN_1(-20, 'a')] })).answer.data.incidents;
    assert.deepEqual([live, bare('none'), bare('unread'), bare('none', with1), bare('unread', with1)], [[], 'some faults have no history in the record', 'the faults could not be read', '1 fault was open, and some have no history', '1 fault was open, and some could not be read']);
    // the rows of that time are deleted by now
    const late = { now: T + 200 * DAY }, gone = async (rows) => plain(page.past.parts(rowOf(), (await words(rows, rowOf(), late)).answer))[0].short, OLD = { oldest: { database: at(100000), kiosk: at(100000), walk: at(100000), snap: at(100000) } };
    assert.deepEqual([await gone(OLD), await gone({ ...OLD, faults: [OPEN_1(-20, 'a')] })], ['the faults of that time and the sign offs before it are no longer kept', '1 fault was open, and others are no longer kept']);
    late.now = T + 40 * DAY; // the checks are deleted earlier than the faults
    assert.equal(await gone({ oldest: { ...OLD.oldest } }), 'the checks and the sign offs before it are no longer kept');
});

// name, the rows, the title of the second part after "What happened after: ", the row, when it was read
const SPOIL = { email_state: 'failed', email_ms: 3000 }, THERE = { ...steady(), health: [...steady().health, ...looks('kiosk', [-5], [5], [10])], faults: [on(KIOSK, 10, -5)] }, NEW = (n) => Array.from({ length: n }, (_, i) => OPEN_1(10 + i, 'n' + i));
const SHORT_AFTER = [
    ['nothing', steady(), 'no fault was found'],
    ['one from before is still open', { ...steady(), faults: [OPEN_1(-20, 'a')] }, 'no other fault was found'],
    ['one', { ...steady(), faults: NEW(1) }, '1 fault was found'],
    ['three beside an open one', { ...steady(), faults: [OPEN_1(-20, 'a'), ...NEW(3)] }, '3 more faults were found'],
    ['one that came and went and came again', { ...steady(), faults: [TWICE] }, '1 fault was found'],
    ['one of before came back', { ...steady(), faults: [fault([opened(at(-20), 'a'), closed(at(5)), again(at(20), 'a')])] }, 'a fault came back'],
    ['two of them', { ...steady(), faults: [1, 2].map(() => fault([opened(at(-20), 'a'), closed(at(5)), again(at(20), 'a')])) }, '2 faults came back'],
    ['one got worse', { ...steady(), faults: [OPEN_1(-20, 'a', {}, ev(at(9), 'severity', { to: 'critical' }))] }, 'a fault got worse'],
    ['two of them', { ...steady(), faults: [1, 2].map(() => OPEN_1(-20, 'a', {}, ev(at(9), 'severity', { to: 'critical' }), ev(at(20), 'severity', { to: 'high' }))) }, '2 faults got worse'],
    ['one got worse twice', { ...steady(), faults: [OPEN_1(-20, 'a', {}, ev(at(9), 'severity', { to: 'high' }), ev(at(20), 'severity', { to: 'critical' }))] }, 'a fault got worse'],
    ['one turned into another one of the same weight', { ...steady(), faults: [OPEN_1(-20, 'a', {}, ev(at(9), 'severity', { to: 'warn', title: 'b' }))] }, 'no other fault was found'],
    ['one got worse and another one was found', { ...steady(), faults: [OPEN_1(-20, 'a', {}, ev(at(9), 'severity', { to: 'critical' })), ...NEW(1)] }, '1 more fault was found'],
    ['an outage that was over before it, and nothing shows when it was written down', { ...steady(), faults: [outage(at(-9), at(-5))] }, '1 fault was over before this sign off'],
    ['two of them', { ...steady(), faults: [outage(at(-9), at(-7)), outage(at(-6), at(-5))] }, '2 faults were over before this sign off'],
    ['the same, and one that was found', { ...steady(), faults: [outage(at(-9), at(-5)), ...NEW(1)] }, '1 fault was found, and 1 more was over before this sign off'],
    ['an outage that was over, of a fault that the first part has', { ...steady(), faults: [fault([opened(at(-9), OUTAGE[0][1], OUTAGE[0][2]), closed(at(-5), OUTAGE[1]), again(at(-3), 'a')])] }, 'no other fault was found'],
    ['the same, and it was written down after the closing', { ...steady(), faults: [fault([opened(at(-20), 'a'), closed(at(0, -5)), again(at(-9), OUTAGE[0][1], OUTAGE[0][2]), closed(at(-5), OUTAGE[1])])] }, 'no other fault was found'],
    ['the same, and the hour is not over', { ...steady(-18, 12), faults: [outage(at(-9), at(-5))] }, '1 fault was over before this sign off', {}, 14],
    ['an outage after it', { ...steady(), faults: [outage(at(3), at(9))] }, '1 fault was found'],
    ['one that was there at the sign off', THERE, '1 fault was found, and it had begun before this sign off'],
    ['one of three', { ...THERE, faults: [...THERE.faults, ...NEW(2)] }, '3 faults were found, and 1 had begun before this sign off'],
    ['both', { ...THERE, faults: [...THERE.faults, ...THERE.faults.map((f) => ({ ...f, id: f.id + 0.5 }))] }, '2 faults were found, and both had begun before this sign off'],
    ['all three', { ...THERE, faults: [0, 0.25, 0.5].flatMap((d) => THERE.faults.map((f) => ({ ...f, id: f.id + d }))) }, '3 faults were found, and all had begun before this sign off'],
    ['one that staff marked as a false alarm later', { ...steady(), faults: [OPEN_1(10, 'a', {}, marked(at(20)))] }, '1 fault was found, and staff marked it as a false alarm'],
    ['one that staff closed as a false alarm', { ...steady(), faults: [fault([opened(at(10), 'a'), ev(at(20), 'resolved', { by: 'staff' }), marked(at(20))])] }, '1 fault was found, and staff marked it as a false alarm'],
    ['a false alarm says nothing about the sign off', { ...THERE, faults: THERE.faults.map((f) => ({ ...f, events: [...f.events, marked(at(20))] })) }, '1 fault was found, and staff marked it as a false alarm'],
    ['the same with the reason on the closing', { ...steady(), faults: [fault([opened(at(10), 'a'), ev(at(20), 'resolved', { by: 'staff', reason: 'false-alarm' }), marked(at(20))])] }, '1 fault was found, and staff marked it as a false alarm'],
    ['one of two', { ...steady(), faults: [OPEN_1(10, 'a', {}, marked(at(20))), ...NEW(1)] }, '2 faults were found, and 1 was marked as a false alarm'],
    ['both', { ...steady(), faults: [1, 2].map(() => OPEN_1(10, 'a', {}, marked(at(20)))) }, '2 faults were found, and staff marked them as false alarms'],
    ['a check failed and opened nothing', { ...steady(), health: [...steady().health, ...looks('kiosk', [5], [10, 'ok'])] }, 'no fault was found, but a check failed'],
    ['two did', { ...steady(), health: [...steady().health, ...looks('kiosk', [5], [10])] }, 'no fault was found, but checks failed'],
    ['one failed, and another one needed a look', { ...steady(), health: [...steady().health, ...looks('kiosk', [5], [10, 'ok']), ...looks('database', [12, 'warn'], [17, 'ok'])] }, 'no fault was found, but a check failed'],
    ['a check failed beside a fault', { ...steady(), health: [...steady().health, ...looks('kiosk', [5], [10, 'ok'])], faults: NEW(1) }, '1 fault was found'],
    ['the checks stopped', steady(-18, 20), 'no fault was found, but some checks are missing'],
    ['a hole between them', { health: [...steady(-18, 12).health, ...steady(47, 90).health], snaps: [...steady(-18, 12).snaps, ...steady(47, 90).snaps] }, 'no fault was found, but some checks are missing'],
    ['a fault and a hole', { ...steady(-18, 20), faults: NEW(2) }, '2 faults were found, and some checks are missing'],
    ['nobody looked', steady(-18, -3), 'no check is recorded'],
    ['nobody looked, and an old fault is open', { ...steady(-18, -3), faults: [OPEN_1(-20, 'a')] }, 'no check is recorded'],
    ['the alarms were off for a while', steady(-18, 90, (m) => (m === 12 ? 'detection-off' : 'on')), 'no fault was found, but alarms were not always on'],
    ['whether alarms were on is not known: the snapshots are gone', { ...steady(), snaps: [] }, 'no fault is recorded'],
    ['the same beside an open one, and the email failed', { ...steady(), snaps: [], faults: [OPEN_1(-20, 'a')] }, 'the email failed, and no other fault is recorded', SPOIL],
    ['the same, and the hour is not over', { ...steady(-18, 12), snaps: [] }, 'no fault is recorded yet', {}, 14],
    ['the same, and a check failed', { ...steady(), snaps: [], health: [...steady().health, ...looks('kiosk', [5], [10, 'ok'])] }, 'no fault is recorded, but a check failed'],
    ['the same, and one was found', { ...steady(), snaps: [], faults: NEW(1) }, '1 fault was found'],
    ['one does not say it, and another one says that they were off', { ...steady(), snaps: steady(-18, 90, (m) => (m === 12 ? 'detection-off' : 'on')).snaps.map((s, i) => (i === 3 ? { ...s, alarms: null } : s)) }, 'no fault was found, but alarms were not always on'],
    ['one snapshot does not say it', { ...steady(), snaps: steady().snaps.map((s, i) => (i === 3 ? { ...s, alarms: null } : s)) }, 'no fault is recorded'],
    ['the email failed, and the alarms were off for a while', steady(-18, 90, (m) => (m === 12 ? 'detection-off' : 'on')), 'the email failed, and alarms were not always on', SPOIL],
    ['the kiosk did not send it, and the alarms were off: too long for one line', steady(-18, 90, (m) => (m >= 7 ? 'detection-off' : 'on')), 'the kiosk did not send the email', { email_state: 'failed', email_ms: 0 }],
    ['saved late, and the alarms were off', steady(-18, 90, (m) => (m >= 7 ? 'detection-off' : 'on')), 'this sign off was saved late, and alarms were not always on', LATE],
    ['a hole while the alarms were off', { ...steady(-18, 20, () => 'detection-off'), faults: [OPEN_1(-20, 'a')] }, 'some checks are missing, and alarms were not always on'],
    ['the faults could not be read', { ...steady(), broken: ['FROM incidents'] }, 'the faults could not be read'],
    ['the faults could not be read, and a check failed', { ...steady(), health: [...steady().health, ...looks('kiosk', [5], [10])], broken: ['FROM incidents'] }, 'checks failed, and the faults could not be read'],
    ['the checks could not be read', { ...steady(), broken: ['FROM health_check_results', 'FROM maintenance_'] }, 'the checks could not be read'],
    ['some of them', { ...steady(), broken: ['FROM health_check_results'] }, 'no fault was found, but some checks could not be read'],
    ['the snapshots could not be read', { ...steady(), broken: ['FROM maintenance_snapshots'] }, 'no fault was found, but not everything could be read'],
    ['right after the sign off', steady(-18, -3), 'no check is recorded yet', {}, 1],
    ['a check that began just before the sign off failed, and no other one ran yet', { ...steady(-18, -3), health: [...steady(-18, -3).health, ...looks('kiosk', [-0.03])] }, 'a check failed', {}, 1],
    ['the same, and no other one ran in the whole hour', { ...steady(-18, -3), health: [...steady(-18, -3).health, ...looks('kiosk', [-0.03])] }, 'a check failed, and some checks are missing'],
    ['a fault was found, and the only check that failed began before the sign off', { ...steady(-18, -3), health: [...steady(-18, -3).health, ...looks('kiosk', [-0.03])], faults: NEW(1) }, '1 fault was found, and some checks are missing'],
    ['the hour is not over', steady(-18, 12), 'no fault was found yet', {}, 14],
    ['and one was found', { ...steady(-18, 12), faults: NEW(1) }, '1 fault was found so far', {}, 14],
    ['not saved, and the hour is not over', { ...steady(-18, 12), faults: [OPEN_1(-20, 'a')] }, 'this sign off was not saved, and no other fault was found yet', FAILED, 14],
    ['the email failed', steady(), 'the email failed, and no fault was found', SPOIL],
    ['the email failed, and faults', { ...steady(), faults: [OPEN_1(-20, 'a'), ...NEW(3)] }, 'the email failed, and 3 more faults were found', SPOIL],
    ['the email failed, and the checks stopped', { ...steady(-18, 20), faults: [OPEN_1(-20, 'a')] }, 'the email failed, and some checks are missing', SPOIL],
    ['the email failed, and nobody looked', steady(-18, -3), 'the email failed, and no check is recorded', SPOIL],
    ['the email failed, an outage was over before it, and nobody looked', { ...steady(-18, -3), faults: [outage(at(-9), at(-5))] }, 'the email failed, and no check is recorded', SPOIL],
    ['not saved, and an outage was over before it', { ...steady(), faults: [outage(at(-9), at(-5))] }, 'this sign off was not saved, and 1 fault was over before this sign off', FAILED],
    ['the email failed, and one was there', THERE, 'the email failed, and 1 fault was found', SPOIL],
    ['the kiosk did not send it', steady(), 'the kiosk did not send the email, and no fault was found', { email_state: 'failed', email_ms: 0 }],
    ['not saved, and the path checks after it used an older save test', { ...steady(), walks: runs('save', [-30, 'ok'], [2, 'ok', -30], [32, 'ok', -30], [62, 'ok', -30]) }, 'this sign off was not saved, and saving was not tested again', FAILED],
    ['the same, and when it was tested is not recorded', { ...steady(), walks: runs('save', [-30, 'ok'], [2, 'ok', -30], [32, 'ok', null]) }, 'this sign off was not saved', FAILED],
    ['the same, and that could not be read', { ...steady(), walks: runs('save', [-30, 'ok'], [2, 'ok', -30], [32, 'ok', -30]), broken: ['step_detail IS NOT NULL'] }, 'this sign off was not saved, and not everything could be read', FAILED],
    ['saved, and the path checks used an older test', { ...steady(), walks: runs('save', [-30, 'ok'], [2, 'ok', -30], [32, 'ok', -30], [62, 'ok', -30]) }, 'no fault was found'],
    ['the email failed, a fault was found, and the checks could not be read', { ...steady(), faults: NEW(1), broken: ['FROM health_check_results', 'FROM maintenance_'] }, 'the email failed, 1 fault was found, and the checks could not be read', SPOIL],
    ['not saved, a fault was found, and the checks could not be read: the title of the sheet says the first', { ...steady(), faults: NEW(1), broken: ['FROM health_check_results', 'FROM maintenance_'] }, '1 fault was found, and the checks could not be read', FAILED],
    ['the kiosk did not send it, a fault came back, and the checks could not be read', { ...steady(), faults: [fault([opened(at(-20), 'a'), closed(at(5)), again(at(20), 'a')])], broken: ['FROM health_check_results', 'FROM maintenance_'] }, 'a fault came back, and the checks could not be read', { email_state: 'failed', email_ms: 0 }],
    ['the same with one that got worse', { ...steady(), faults: [OPEN_1(-20, 'a', {}, ev(at(9), 'severity', { to: 'critical' }))], broken: ['FROM health_check_results', 'FROM maintenance_'] }, 'a fault got worse, and the checks could not be read', { email_state: 'failed', email_ms: 0 }],
    ['an email that went out', steady(), 'no fault was found', { email_state: 'sent', email_ms: 3000 }],
    ['saved late', steady(), 'this sign off was saved late, and no fault was found', LATE],
    ['not saved', steady(), 'this sign off was not saved, and no fault was found', FAILED]
];
test('the title of the second part says in one line what its lines say, and never more', async () => {
    for (const [what, rows, short, more = {}, minutes] of SHORT_AFTER) assert.equal((await parts(rows, rowOf(more), minutes ? at(minutes) : undefined))[1].short, short, what);
    // an answer that was read a while ago says until when
    const { answer } = await words({ ...steady(-18, 12), faults: NEW(1) }, rowOf(), { now: at(14) }), old = (data) => plain(page.past.parts(rowOf(), { ...answer, data: { ...answer.data, ...data } }, true))[1].short.replace(/\s/g, ' ');
    assert.deepEqual([old({}), old({ incidents: [] }), old({ incidents: [], snaps: [] })], ['1 fault was found by 10:44 am', 'no fault was found by 10:44 am', 'no fault was recorded by 10:44 am']);
    // the same sign off a week later and nine days later: the snapshots and the path checks are deleted after 8 days, and the line under it says what that leaves open
    const later = async (day) => { const { short, lines } = (await parts(day > 8 ? { health: steady().health, snaps: [snap(at(day * 1440 - 5))], walks: [], oldest: { snap: at((day - 8) * 1440), walk: at((day - 8) * 1440) } } : steady(), rowOf(), T + day * DAY))[1]; return [short, lines[lines.length - 1].text.includes('Whether fault alarms were on all the time is not known.')]; };
    assert.deepEqual([await later(7), await later(9)], [['no fault was found', false], ['no fault is recorded', true]]);
    // the same when nobody had looked yet: a check can have run since then. One that began just before the sign off is no check after it
    const early = async (...failed) => plain(page.past.parts(rowOf(), (await words({ ...steady(-18, -3), health: [...steady(-18, -3).health, ...looks('kiosk', ...failed)] }, rowOf(), { now: at(1) })).answer, true))[1].short.replace(/\s/g, ' ');
    assert.deepEqual([await early(), await early([-0.03])], ['no check was recorded by 10:31 am', 'a check failed']);
    // faults without their history, one that was found after the hour and has no start, and faults that are deleted by now
    const whole = (await words(steady())).answer, has = (data) => plain(page.past.parts(rowOf(), { ...whole, data: { ...whole.data, ...data } }))[1].short, bare = (history, m = 9) => ({ incidents: [{ id: 7, title: 'x', openedAt: at(m), closedAt: null, stretches: [], history }] });
    const noHealth = (await words({ ...steady(), broken: ['FROM health_check_results'] })).answer;
    assert.equal(plain(page.past.parts(rowOf(), { ...noHealth, data: { ...noHealth.data, ...bare('unread') } }))[1].short, 'no other fault was found, but some could not be read', 'the faults weigh more than the checks');
    assert.deepEqual([has(bare('none')), has(bare('unread')), has(bare('unread', 90)), has(bare('none', 90))], ['no other fault was found, but some have no history', 'no other fault was found, but some could not be read', 'no fault was found, but not everything could be read', 'no fault was found']);
    const one = (await words({ ...steady(), faults: NEW(1) })).answer.data.incidents, kept = { keptFrom: { ...whole.data.keptFrom, faults: at(30) } };
    assert.deepEqual([has(kept), has({ ...kept, incidents: one })], ['the faults of that time are no longer kept', '1 fault was found, and others are no longer kept']);
    // the same when nobody looked, right after the sign off, and when the checks could not be read or are deleted: "some" are faults
    const beside = async (rows, now, ...lists) => { const { answer: a } = await words(rows, rowOf(), now ? { now } : {}); return lists.map((list) => plain(page.past.parts(rowOf(), { ...a, data: { ...a.data, ...list } }))[1].short); }, NO_ROWS = steady(-18, -3);
    assert.deepEqual(await beside(NO_ROWS, null, bare('none'), bare('unread')), ['no check is recorded, and some faults have no history', 'no check is recorded, and some faults could not be read']);
    assert.deepEqual(await beside(NO_ROWS, at(1), bare('none', 0.5), bare('unread', 0.5), bare('unread', 90)), ['no check is recorded yet, and some faults have no history', 'no check is recorded yet, and some faults could not be read', 'no check is recorded yet, and not everything could be read']);
    assert.deepEqual(await beside({ ...steady(), broken: ['FROM health_check_results', 'FROM maintenance_'] }, null, bare('unread'), bare('unread', 90)), ['the checks could not be read, and some faults could not be read', 'the checks could not be read']);
    assert.deepEqual(await beside({ oldest: { database: at(100000), kiosk: at(100000), walk: at(100000), snap: at(100000) } }, T + 40 * DAY, {}), ['the checks are no longer kept']);
    // the record of the sign off is another one by now
    assert.equal(plain(page.past.parts(rowOf(), { ...whole, id: 12 }))[1].short, 'the record of this sign off has changed');
    // nobody knows whether it was saved, one that was found saved later, and one that was refused, which its own answer said already
    const own = async (more) => { const t = rowOf(more); return plain(page.past.parts(t, (await words(steady(), t)).answer))[1].short; };
    assert.deepEqual([await own({ ...FAILED, outcome: 'save_unknown' }), await own({ outcome: 'error' }), await own({ ...FAILED, outcome: 'daily_limit' })], ['whether this sign off was saved is not known', 'this sign off was saved all the same, and no fault was found', 'no fault was found']);
});

test('beside sign offs that were not saved a title still fits in two lines, and it always says that they were not', async () => {
    const heavy = (n, unknown = 0) => ({ state: 'unsaved', why: null, n, unknown, warns: true, first: iso(at(-9)), last: iso(at(-8)), gap: false });
    const titles = async (rows, t, now, before, after) => { const { answer } = await words(rows, t, now && { now: at(now) }); return plain(page.past.parts(t, { ...answer, data: { ...answer.data, others: { before, after } } })); };
    for (const [what, rows, , more, now] of [...SHORT_THEN.map((row) => row.slice(0, 3)), ...SHORT_AFTER]) {
        for (const o of [heavy(1), heavy(34), heavy(200, 200)]) {
            for (const own of [more, { ...more, outcome: 'error', feedback_id: null, committed_at: null, email_state: null, email_ms: null }]) {
                for (const { short } of await titles(rows, rowOf(own), now, o, o)) {
                    assert.ok(short.length <= 78, `${what}: ${short} (${short.length})`);
                    assert.match(short, o.n === 1 ? /sign off (before it )?(was not saved|has no save on record)/ : new RegExp(`${o.n} (more )?sign offs (before it )?${o.unknown ? 'have no save on record' : 'were not saved'}`), what);
                    assert.ok(!/no (open |other )?fault/.test(short) && (!/\d more sign offs/.test(short) || short.startsWith('this sign off was not saved')), `${what}: ${short}`);
                }
            }
        }
    }
    const UNSAVED = rowOf({ outcome: 'error', feedback_id: null, committed_at: null, email_state: null, email_ms: null }), none = { ...heavy(0), state: 'none', warns: false, first: null, last: null };
    const second = async (rows, n, t = rowOf(), now) => (await titles(rows, t, now, none, heavy(n)))[1].short;
    assert.deepEqual([await second({ ...steady(-18, -3), faults: [OPEN_1(-20, 'a'), ...NEW(1)] }, 3), await second({ ...steady(-18, -3), faults: [OPEN_1(-20, 'a'), ...NEW(1)] }, 3, UNSAVED), await second({ ...steady(), faults: NEW(1) }, 3, UNSAVED)],
        ['1 more fault was found, 3 sign offs were not saved, and no check is recorded', '1 more fault was found, 3 sign offs were not saved, and no check is recorded', '1 fault was found, and 3 sign offs were not saved']);
    assert.equal(await second({ ...steady(), broken: ['FROM health_check_results'], faults: NEW(3) }, 34), '3 faults were found, and 34 sign offs were not saved');
    const first = async (rows, n) => (await titles({ ...GOOD, ...rows }, rowOf(), undefined, heavy(n), none))[0].short, SURE = [-20, -21, -22].map((m) => OPEN_1(m, 'a' + m)), NOT_SURE = OPEN_1(-0.1, 'b');
    assert.deepEqual([await first({ faults: [...SURE, NOT_SURE] }, 34), await first({ faults: [NOT_SURE] }, 7), await first({ faults: [SURE[0], NOT_SURE] }, 2), await first({ faults: SURE }, 34)],
        ['3 faults were open, maybe 1 more, and 34 sign offs were not saved', 'maybe 1 fault was open, and 7 sign offs were not saved', '1 fault was open, maybe 1 more, and 2 sign offs were not saved', '3 faults were open, and the 34 sign offs before it were not saved']);
    // what could not be read goes last, and the lines under the title still say it
    assert.deepEqual([await first({ faults: SURE, broken: ['incident_events'] }, 34), await first({ health: [...looks('database', [-2, 'ok']), ...looks('kiosk', [-2])], broken: ['FROM maintenance_checks'] }, 34)],
        ['the faults could not be read, and the 34 sign offs before it were not saved', '34 sign offs were not saved, and a check had failed']);
});

test('the title of the second part with faults, checks and other sign offs together', async () => {
    const short = async (rows, more = {}, now) => (await parts({ ...steady(), ...rows }, rowOf(more), now))[1].short, two = { others: [lost(at(3)), lost(at(4))] }, UNREAD = { broken: ['received_at >'] };
    assert.deepEqual([await short({ ...two, faults: NEW(1) }), await short({ ...UNREAD, faults: NEW(1) }), await short({ ...UNREAD, faults: NEW(1) }, SPOIL)],
        ['1 fault was found, and 2 sign offs were not saved', '1 fault was found, and the other sign offs could not be read', 'the email failed, and 1 fault was found'], 'what could not be read goes first when the line is too long');
    assert.equal((await parts({ ...steady(-18, 12), ...two, faults: NEW(1) }, rowOf(), at(14)))[1].short, '1 fault was found so far, and 2 sign offs were not saved', 'how far it was read stands there once');
    assert.equal(await short({ ...two, health: [...steady().health, ...looks('kiosk', [5], [10])] }), '2 sign offs were not saved, and checks failed');
    // a look that belongs to a fault that is told is no line of its own, and the mail login has its own line under "Email"
    const looked = async (rows) => (await words({ ...steady(), ...rows })).after.filter((l) => /needed a look/.test(l)), SLOW = [5, 10].map((m) => check(at(m), 'warn')), MAIL = runs('mail', [5, 'warn'], [10, 'warn']);
    assert.deepEqual([await looked({ health: [...steady().health, ...SLOW] }), await looked({ health: [...steady().health, ...SLOW], faults: [on({ detector: 'services', kind: 'slow', subject: 'database' }, 9, 4)] })], [['Database | 2 checks needed a look. The last one ran at 10:40 am.'], []]);
    assert.deepEqual([(await looked({ walks: MAIL })).length, await looked({ walks: MAIL, faults: [on({ detector: 'services', kind: 'down', subject: 'email' }, 9, 4)] })], [1, []]);
    assert.deepEqual(await looked({ health: [...steady().health, ...looks('email', [5, 'warn'])] }), []);
});

test('a usual day is one line: only when no fault was open, none was found, no check is missing and both parts were read', async () => {
    const both = (...of) => { const rows = steady(...of); return { ...rows, health: rows.health.flatMap((c) => [c, { ...c, key: 'kiosk' }]) }; };
    const ROOM = { open: true, tablets: { known: 2, online: 2 } }, FINE = { ...both(), walks: runs('save', ...[-28, -3, 27, 57].map((m) => [m, 'ok'])) }, SENT = { email_state: 'sent', email_ms: 3000 };
    const one = async (rows = {}, { more = SENT, now = T + DAY, room = ROOM, old = false } = {}) => {
        const t = rowOf(more), { answer } = await words({ ...FINE, ...rows }, t, { now }), snaps = answer.data.snaps && answer.data.snaps.map((s) => ({ ...s, ...room }));
        const [then, after] = plain(page.past.parts(t, { ...answer, data: { ...answer.data, snaps } }, old));
        assert.equal('one' in after, false);
        return then.one.replace(/\s/g, ' ');
    };
    const DAY_LINE = 'Known at 10:30 am and in the hour after: no fault';
    // the hour is over, it is not over yet, and that was read a while ago
    const young = { ...both(-18, 12), walks: runs('save', [-28, 'ok'], [-3, 'ok']) };
    assert.deepEqual([await one(), await one(young, { now: at(14) }), await one(young, { now: at(14), old: true })], [DAY_LINE, 'Known at 10:30 am and until now: no fault', 'Known at 10:30 am and until 10:44 am: no fault']);
    // what became of the email says nothing about a fault, and at night no tablet has to be there
    assert.deepEqual([await one({}, { more: { email_state: 'queued' } }), await one({}, { room: { open: false, tablets: { known: 2, online: 0 } } })], [DAY_LINE, DAY_LINE]);
    // anything else keeps its two lines
    const off = (m) => (m === 12 ? 'detection-off' : 'on'), warn = { t: at(-2), key: 'database', status: 'warn', summary: '' };
    for (const [what, rows, more] of [
        ['a fault was open', { faults: [OPEN_1(-20, 'a')] }], ['one was found', { faults: NEW(1) }], ['one was closed just before', { faults: [fault([opened(at(-20), 'a'), closed(at(-5))])] }], ['a false alarm', { faults: [OPEN_1(-20, 'a', {}, marked(at(-10)))] }],
        ['an outage that was over', { faults: [outage(at(-9), at(-5))] }], ['a fault without a history', { faults: [{ ...fault([opened(at(9))]), events: [] }] }],
        ['no path check before it', { walks: runs('save', [27, 'ok'], [57, 'ok']) }], ['no System Health before it', { health: both(3, 90).health }], ['no snapshot before it', { snaps: steady(3, 90).snaps }], ['a hole after it', { snaps: [...steady(-18, 12).snaps, ...steady(47, 90).snaps], health: [...both(-18, 12).health, ...both(47, 90).health] }], ['nobody looked after it', both(-18, -3)],
        ['a check needed a look', { health: [...FINE.health.filter((c) => c.key !== 'database' || c.t !== at(-3)), warn] }], ['a path check had failed', { walks: runs('save', [-3], [27, 'ok']) }], ['a check failed after it', { health: [...FINE.health, ...looks('kiosk', [5], [10, 'ok'])] }],
        ['the alarms were off for a while', { snaps: steady(-18, 90, off).snaps }], ['whether they were on is not known', { snaps: FINE.snaps.map((s) => (s.t > T ? { ...s, alarms: null } : s)) }], ['no tablet was online', {}, { room: { open: true, tablets: { known: 2, online: 0 } } }], ['whether the kiosk was meant to be open is not known', {}, { room: { open: null, tablets: { known: 2, online: 2 } } }],
        ['the faults could not be read', { broken: ['FROM incidents'] }], ['the snapshots could not be read', { broken: ['FROM maintenance_snapshots'] }], ['the path checks could not be read', { broken: ['FROM maintenance_checks'] }], ['System Health could not be read', { broken: ['FROM health_check_results'] }],
        ['the email failed', {}, { more: SPOIL }], ['it was not saved', {}, { more: FAILED }], ['it was saved late', {}, { more: LATE }],
        ['no time of its answer is recorded', {}, { more: { ...SENT, reply_ms: null } }],
        ['a tablet found offline 10 hours later, and nobody knows since when', { faults: [{ ...on({ detector: 'tablets', kind: 'offline', subject: 'tablet-2' }, 600, 600), since: null }] }]
    ]) assert.equal(await one(rows, more), '', what);
});

test('the two parts: each has its own time, the first one stands first, and nothing later stands in it', async () => {
    const faults = [fault([opened(at(-20), 'Wall quiet', { severity: 'critical' })]), since([opened(at(10), 'Database slow'), closed(at(20))], at(-2))];
    const [then, after] = await parts({ ...steady(), faults }, rowOf(MAIL));
    assert.deepEqual([then.title, then.sub, after.title, after.sub], ['Known at 10:30 am', 'What the kiosk had found out by then.', 'What happened after', 'Until 11:30 am. Read on Sat 10:30 am.']);
    assert.deepEqual([then.lines, after.lines].map((l) => l.map((x) => x.label)), [['Sign off', 'Fault', 'Database', 'Kiosk server', 'Visitor path', 'Tablets'], ['10:30 am', '10:40 am', '11:30 am', 'Checks']]);
    assert.deepEqual([JSON.stringify(then).includes('Database slow'), JSON.stringify(after).includes('Database slow'), JSON.stringify(then).includes('10:40')], [false, true, false]);
    assert.deepEqual([then.key, after.key, ...['label', 'name', 'text', 'tone'].map((k) => then.lines[1][k])], ['then', 'after', 'Fault', 'Wall quiet', 'Open since 10:10 am.', 'bad']);
});

test('the time of the second part: until now with its clock, and what came later than that is announced', async () => {
    const sub = async (t, now) => (await parts(steady(), t, now))[1].sub;
    assert.deepEqual([await sub(rowOf(), at(5)), await sub(rowOf(), at(60)), await sub(rowOf(), at(62))], ['Until now, 10:35 am.', 'Until now, 11:30 am.', 'Until 11:30 am.']);
    const open = async (now) => (await parts({ ...steady(), faults: [fault([opened(at(-20), 'Wall quiet')])] }, rowOf(), now))[1].sub;
    assert.deepEqual([await open(at(5)), await open(at(62))], ['Until now, 10:35 am.', 'Until 11:30 am. Read at 11:32 am.'], 'with a fault that is open its time stands there once');
    assert.equal(await sub(rowOf({ wall3d_at: iso(at(90)) })), 'Until 11:30 am, and what came later about this sign off.');
    const [then] = await parts(steady(), rowOf(LATE));
    const CAUSE = 'Whether a fault was there at this sign off comes from its times. It does not say that one led to the other.';
    assert.deepEqual([(await parts({ ...steady(), faults: [on(KIOSK, 10, 5)] }))[1].how, (await parts(steady()))[1].how], [CAUSE, '']);
    assert.deepEqual([then.sub, then.lines[0].tone, /the time the sign off arrived\. /.test(then.how)], ['What the kiosk had found out by then.', 'none', true]);
});

test('in words, a check of about the same moment is named in the first part and told in the second one', async () => {
    const near = [...steady().health, ...looks('kiosk', [-5, 'ok'], [-0.2])], SAME_MOMENT = ' The next check ran at about the same moment.';
    const { said, after } = await words({ ...steady(), health: near, walks: [step(at(-4), 'ok', 400), step(at(0, -3), 'down', 5000)] });
    assert.deepEqual([said['Kiosk server'], said['Visitor path'], said.Database], ['Checked at 10:25 am. It was fine.' + SAME_MOMENT, 'Checked at 10:26 am. It passed.' + SAME_MOMENT, 'Checked at 10:27 am. It was fine.']);
    assert.deepEqual(after.slice(0, -1), ['Kiosk server | A check failed. No fault was open for it then.', 'Visitor path | A check failed at "Saving a sign off". No fault was open for it then.']);
    const alone = await words({ ...steady(), health: looks('kiosk', [-0.2]) });
    assert.equal(alone.said['Kiosk server'], 'The only check of that time ran at about the same moment, so nobody knows whether its answer was there.');
    // a row has whole seconds, and the database rounds: half a second after the moment can be a check that began before it
    const rounded = async (sec) => (await words({ ...steady(), walks: [step(at(-4), 'down', 400), step(at(0, sec), 'ok', 400)] })).said['Visitor path'].endsWith(SAME_MOMENT);
    assert.deepEqual([await rounded(0.5), await rounded(0.6)], [true, false]);
    const before = await words({ ...steady(), health: [...steady().health, ...looks('kiosk', [-5])], walks: [step(at(-4), 'down', 400)] });
    assert.equal(before.after.length, 1, 'a check that was known stands in the first part only');
    const skipped = await words({ ...steady(), walks: [walk(at(-4), 'down', ['db', 'down', 30], ['questions', 'skipped', null], ['save', 'skipped', null])] });
    assert.equal(skipped.said['Visitor path'], 'Checked at 10:26 am. It failed at "Database". No fault was open for it then.');
});

test('the marks: red and amber for a fault, green for fine, grey for what is not known', async () => {
    const tones = async (rows, t) => { const [then, after] = await parts(rows, t); return [Object.fromEntries(then.lines.map((l) => [l.label, l.tone])), after.lines.map((l) => l.tone)]; };
    const fine = { 'Sign off': '', Faults: '', Database: '', 'Kiosk server': 'none', 'Visitor path': 'none', Tablets: '' }, other = { ...fine };
    delete other.Faults;
    assert.deepEqual(await tones({ ...steady(), walks: [step(at(-5), 'down', 400)] }), [{ ...fine, 'Visitor path': 'bad' }, ['']]);
    assert.deepEqual((await tones({ ...steady(), walks: [step(at(5), 'down', 400)] }))[1], ['bad', ''], 'a check that failed after it');
    assert.deepEqual(await tones({ ...steady(), health: [check(at(-2), 'down'), check(at(-2), 'warn', 'kiosk')], walks: [step(at(-5), 'odd', 400)] }), [{ ...fine, Database: 'bad', 'Kiosk server': 'wait' }, ['']]);
    assert.deepEqual(await tones({ ...steady(), faults: [fault([opened(at(-20), 'x', { severity: 'critical' }), closed(at(-5))]), fault([opened(at(4), 'y'), closed(at(6))])] }, rowOf({ email_state: 'failed', email_ms: 90 })), [{ ...other, Fault: '' }, ['bad', 'wait', '']]);
    assert.deepEqual(await tones({ ...steady(), faults: [fault([opened(at(-20), 'x'), ev(at(8), 'severity', { to: 'critical' }), closed(at(9))])] }), [{ ...other, Fault: 'wait' }, ['bad', '', '']]);
    assert.deepEqual(await tones({ broken: ['FROM health_check', 'FROM maintenance_', 'FROM incidents', 'MIN('] }), [{ 'Sign off': '', Faults: 'none', 'Fault alarms': 'none', Database: 'none', 'Kiosk server': 'none', 'Visitor path': 'none', Tablets: 'none' }, ['none']]);
    assert.deepEqual(await tones({ ...steady(-18, 90, () => 'detection-off') }), [{ ...fine, Faults: 'none', 'Fault alarms': 'none' }, ['none']]);
    // 0 ms: nothing was sent, so no mail server failed. That the kiosk held it back is only sure for the rows of today
    const mail = async (ms) => { const { label, tone, proof } = (await parts(steady(), rowOf({ email_state: 'failed', email_ms: ms })))[1].lines[0]; return [label, tone, proof]; };
    assert.deepEqual([await mail(0), (await mail(90))[1]], [['10:30 am', 'wait', 'The journey record holds 0 ms for it, as it does when the kiosk holds an email back itself.'], 'bad']);
    const proof = async (ms) => (await parts(steady(), rowOf({ email_state: 'failed', email_ms: ms, committed_at: iso(T + 5) })))[0].lines[0].proof.includes('Sending the email took');
    assert.deepEqual([await proof(0), await proof(90)], [false, true]);
    // what became of the sign off itself: a server error, a visitor who left, and nobody knows
    const own = async (more) => (await parts(steady(), rowOf({ feedback_id: null, committed_at: null, ...more }), T + DAY))[0].lines[0].tone;
    assert.deepEqual([await own({ outcome: 'error' }), await own({ outcome: 'daily_limit' })], ['bad', 'wait']);
    // no tablet online while the kiosk was open needs a look, as on the Maintenance page. One of two does not
    const { answer } = await words(steady()), room = (tablets, open) => page.past.thenLines(rowOf(), { ...answer, data: { ...answer.data, snaps: [{ t: at(-2), alarms: 'on', tablets, open }] } }).pop().tone, off = { online: 0, known: 2 };
    assert.deepEqual([room(off, true), room({ online: 1, known: 2 }, true), room(off, false), room(off, null), room({ online: 0, known: 0 }, true), room(null, true)], ['wait', '', '', 'none', 'none', 'none']);
});

test('the proof names the record and its own time, or why there is none', async () => {
    const proof = async (...of) => Object.fromEntries((await parts(...of)).flatMap((p) => p.lines).map((l) => [l.name || l.label, l.proof])), UNREAD = 'Reading this record from the database did not work.';
    const said = await proof({ ...steady(), walks: [step(at(-5, 3), 'down', 400)], faults: [live(at(-4, 7))] }, rowOf({ ...MAIL, wall3d_at: iso(at(1, 9)) }));
    assert.equal(said['Sign off'], 'The journey record says that it arrived at 10:30:00 am and that its four steps took 75 ms together. Sending the email took 3.0 s and began after the save.');
    assert.match(said[name('Tablet quiet')], /^Incident \d+ has no closing in the record\.$/);
    assert.deepEqual([said['Kiosk server'], said['Visitor path'], said.Tablets], ['This record has nothing between 10:15 am and 10:30 am.', 'The visitor path check of 10:25:03 am. Database: fine, Saving a sign off: failed.', 'The snapshot of 10:27:00 am.']);
    assert.equal(said['10:31 am'], 'The journey record holds when a page with the 3D tree asked: 10:31:09 am. What its screen showed is not recorded.');
    assert.match(said.Checks, /^\d+ readings were saved between 10:30 am and 11:30 am, the last one at 11:27:00 am\. Readings are /);
    const first = async (...events) => (await parts({ ...steady(), faults: [fault(events)] }))[0].lines[1].proof.replace(/\d+/, 'N'), quiet = opened(at(-4, 7));
    assert.deepEqual([await first(quiet), await first(quiet, ev(at(-2, 9), 'severity', { to: 'critical', title: 'z' })), await first(opened(at(-4, 7), null))], ['Incident N was opened by a check at 10:26:07 am. Its title is the one of that check.',
        'Incident N was opened by a check at 10:26:07 am. Its title is the one of 10:28:09 am.', 'Incident N was opened by a check at 10:26:07 am.']);
    const later = async (rows) => (await parts({ ...steady(), ...rows }))[1].lines[0].proof;
    assert.equal(await later({ walks: [step(at(5, 3), 'down', 400)] }), 'The visitor path check of 10:35:03 am says so.');
    assert.equal(await later({ health: [check(at(5), 'down'), check(at(10, 4), 'down')] }), 'The System Health checks between 10:35:00 am and 10:40:04 am say so.');
    // not read, not kept, not there and not said by it are four answers
    const gone = await proof({ oldest: { database: at(6000), kiosk: at(6000), snap: at(6000), walk: at(6000) } }, rowOf(), T + week), never = 'The oldest entry that is there is from Tue 2:30:00 pm.', lost = await proof({ health: steady().health, broken: ['FROM maintenance_'] });
    assert.deepEqual([gone.Database, gone['Fault alarms']], [never, 'The oldest entry that is still kept is from Tue 2:30:00 pm.']);
    assert.equal((await parts({ ...steady(), walks: [step(at(0, -3), 'down', 5000)] }))[0].lines.find((l) => l.label === 'Visitor path').proof, 'The record has when the check began, and not when its answer was there.');
    assert.deepEqual([lost['Visitor path'], lost['Fault alarms'], / Not all of them could be read\. /.test(lost.Checks), /Not all/.test(said.Checks)], [UNREAD, UNREAD, true, false]);
    assert.equal((await proof({ ...steady(), snaps: [snap(at(-2), null)] }))['Fault alarms'], 'The snapshot of 10:28:00 am does not say it.');
    assert.equal((await proof({ ...steady(), snaps: [] }))['Fault alarms'], 'This record has nothing between 10:15 am and 10:30 am.');
});

test('the line about saving goes by the save tests of the path checks after the sign off', async () => {
    const last = async (...list) => (await words({ ...steady(), walks: list }, rowOf(FAILED))).after.pop(), NOT = 'Saving was not tested again by 10:35 am.';
    const one = (m, state, tested) => runs('save', [m, state, tested])[0], says = async (...list) => (await last(...list)).includes(NOT);
    assert.equal(await says(one(5, 'ok', -30)), true);
    assert.equal((await last(one(5, 'down'))).includes('tested again'), false, 'a save that failed was tested');
    assert.equal(await says(one(-5, 'ok', -30)), false, 'no path check after it');
    assert.equal(await says(one(-5, 'down'), one(5, 'ok', -30)), true, 'one before it does not count');
    assert.equal(await says(walk(at(5), 'ok', ['start', 'ok', 400], ['save', 'ok', 400, undefined, iso(at(-30))])), true, 'the other steps have no test of their own');
    const t = rowOf(FAILED), { answer } = await words({ ...steady(), walks: [one(5, 'ok', -30)] }, t), later = plain(answer);
    later.data.walks.push(...(await words({ ...steady(), walks: [one(50, 'ok', 50)] }, t)).answer.data.walks.map((w) => ({ ...w, t: at(70) })));
    assert.ok(text(page.past.afterList(t, later)).pop().includes(NOT), 'a path check after the hour is not in that time');
    // everything up to 10 minutes after it is deleted by now: the save tests that are left do not speak for that time
    const kept = plain((await words({ ...steady(), walks: [one(20, 'ok', -30)] }, t)).answer);
    assert.ok(text(page.past.afterList(t, kept)).pop().includes('Saving was not tested again by 10:50 am.'));
    for (const key of Object.keys(kept.data.oldest)) kept.data.oldest[key] = at(10);
    kept.data.keptFrom = { ...kept.data.oldest };
    const said = text(page.past.afterList(t, kept)).pop();
    assert.deepEqual([said.includes('are no longer kept'), said.includes('Saving was not tested again')], [true, false]);
});

test('a mail step that is not known names no mail check', async () => {
    const proof = async (state) => (await parts({ ...steady(), walks: [walk(at(-5), 'ok', ['db', 'ok', 5], ['mail', state, null])] }))[0].lines.find((l) => l.label === 'Visitor path').proof.includes('in the last mail check');
    assert.deepEqual([await proof('ok'), await proof('unknown')], [true, false]);
});

test('a sign off that has no answer time or an answer that was an error: one line about it, and its mark', async () => {
    const own = async (more, part) => { const t = rowOf(more), { answer } = await words(steady(), t); return plain(part ? page.past.afterList(t, answer) : page.past.thenLines(t, answer)).filter((l) => l.label === 'Sign off'); }, NO_REPLY = { ...LEFT, save_ms: null };
    assert.deepEqual((await own({ ...FAILED, reply_ms: null }, 1)).map((l) => [l.text, l.tone]), [['It was not saved.', 'bad']]);
    assert.deepEqual((await own(NO_REPLY, 1)).map((l) => [l.text, l.tone]), [['Whether it was saved is not known.', 'none']]);
    assert.deepEqual((await own({ outcome: 'error' }, 0)).map((l) => l.tone), ['bad'], 'it was saved all the same, and the visitor had an error');
    assert.ok((await own(NO_REPLY, 0))[0].proof.endsWith('One of its four steps has no time, so nobody knows when the answer went out.'));
    assert.ok((await own({ ...LEFT, reply_ms: 8, outcome: 'an outcome of a newer version' }, 0))[0].text.endsWith(' Whether it was saved was not known.'));
    const [mail] = (await parts(steady(), rowOf({ ...LATE, email_state: null })))[1].lines.filter((l) => l.label === 'Email');
    assert.deepEqual([mail.text, mail.tone], ['Nothing is recorded about its email.', 'none']);
    const sent = async (more) => (await own(more, 0))[0].proof.includes('Sending the email took');
    assert.deepEqual([await sent({ email_state: 'sent', email_ms: 3000 }), await sent({ email_state: 'sent', email_ms: 1 }), await sent({})], [true, false, false]);
});

test('the time, the mark and the proof of a fault in the two parts', async () => {
    const line = async (rows, label, part = 1) => (await parts({ ...steady(), ...rows }, rowOf(FAILED)))[part].lines.find((l) => l.label === label || l.name === label);
    // nobody saw its end: it stands where the database had answered again
    const end = await line(away(5, 10, {}, { endKnown: false, answeredBy: iso(at(15)) }), '10:45 am');
    assert.equal(end.name, 'Database was away');
    // how bad it was at the end of the hour, and not later
    const grew = (m) => ({ faults: [fault([opened(at(-10), 'x'), ev(at(m), 'severity', { to: 'critical', title: 'y' })])] });
    assert.deepEqual([(await line(grew(70), '11:30 am')).tone, (await line(grew(20), '11:30 am')).tone], ['wait', 'bad']);
    // two changes in a row: only the first one was worse than before
    const twice2 = await words({ faults: [fault([opened(at(-20), 'x'), ev(at(5), 'severity', { to: 'critical', title: 'y' }), ev(at(10), 'severity', { to: 'critical', title: 'z' })])] });
    assert.deepEqual(twice2.after.slice(0, 2), ['y | It got worse.', 'z | It changed.']);
    const alarm = (...more) => ({ faults: [fault([opened(at(-5), 'x', { severity: 'critical' }), ...more].map((e) => ({ ...e, id: nextId++ })))] });
    assert.deepEqual([(await line(alarm(), 'Fault', 0)).tone, (await line(alarm(marked(at(-3))), 'Fault', 0)).tone], ['bad', '']);
    const known = await line({ faults: [outage(at(-9), at(-2)), live(at(-2))] }, 'Database was away', 0);
    assert.ok(known.proof.includes('was written down after it was over. The entries after it in the record show that this was before the sign off.'), known.proof);
    assert.ok((await line(away(5, 10), 'Database was away')).proof.includes('was written down after it was over, so its times are older than its record.'));
    // a fault that had begun and that nobody had found, and no snapshot about the alarms
    assert.equal((await words({ faults: [on(KIOSK, 10, -5)] })).said.Faults, 'No open fault was known by then.');
    // a fault right after the sign off is a check too, also when no reading is there yet
    const soon = await words({ faults: [fault([opened(at(0.5), 'x')])] }, rowOf(), { now: T + MIN });
    assert.ok(!soon.after.pop().startsWith('No check is recorded since'));
});

// The path faults are told up to four days after the sign off, and the path checks that show when they began and closed too. The
// answer has only the ones of the hour, as the rest of the page's rows
async function askedFor(rows, t, { now = T + DAY, fail = () => false } = {}) {
    const asked = [], answers = database({ traces: [sql(t)], health: [], ...rows }), late = (text, params) => text.includes('FROM maintenance_checks') && !text.includes('MIN(') && Number(params[0]) > at(60);
    const ask = (text, params) => { if (late(text, params)) { asked.push(params.map(Number)); if (fail(text)) return Promise.reject(new Error('no answer')); } return answers(text, params); };
    const answer = plain(await past.around('41', { ask, now: () => now, keep: () => ({}) }));
    return { asked, answer, s: answer.data.incidents[0].stretches[0], after: text(page.past.afterList(t, answer)) };
}
test('a save fault that began hours later: the save test after the hour shows that it came after this sign off', async () => {
    const rows = { faults: [on(SAVE, 200, 195)], walks: runs('save', [-65, 'ok', -65], [-5, 'ok', -65], [55, 'ok', -65], [64, 'ok', 64], [129, 'ok', 129], [195], [200]) };
    const { asked, answer, s, after } = await askedFor(rows, rowOf(FAILED));
    assert.deepEqual([s.during, minutes(s.good)], [false, 129]);
    assert.ok(!after.some((l) => l.includes('A check found it.')), 'later faults are only told when they can belong to it');
    assert.deepEqual([answer.data.walks.map((w) => minutes(w.t)), asked], [[-65, -5, 55], [[T + 60 * MIN + 1, at(200) + SEC, 2000], [T + 60 * MIN + 1, at(200) + SEC, 2000]]]);
});

test('the path checks after the hour are only read for a path fault that opened or closed there', async () => {
    const none = [{ faults: [on(START, 9, -5), fault([opened(at(20), 'x'), closed(at(30))], START)] }, { faults: [on(KIOSK, 200, 195)] }, { faults: [on(WALL, 200, 195)] }];
    for (const rows of none) assert.deepEqual((await askedFor({ walks: runs('start', [-5], [9]), ...rows }, rowOf(FAILED))).asked, []);
    const two = await askedFor({ faults: [on(START, 200, 195), { ...on(SAVE, 300, 295), id: 78 }], walks: runs('start', [195], [200]) }, rowOf(FAILED));
    assert.deepEqual(two.asked.map((q) => q[1]), [at(300) + SEC, at(300) + SEC], 'up to the last of them');
    // not further than the faults are told, and not at all when the first ones could not be read
    const long = { faults: [fault([opened(at(50), 'x'), closed(at(6 * 24 * 60))], START)], walks: runs('start', [50], [100, 'ok']) };
    assert.deepEqual((await askedFor(long, rowOf(FAILED), { now: T + 9 * DAY })).asked, []);
    assert.deepEqual((await askedFor({ faults: [on(START, 200, 195)], broken: ['FROM maintenance_checks'] }, rowOf(FAILED))).asked, []);
});

test('the checks of the mail login after the hour are read too, and the page does not get them', async () => {
    const LATE_MAIL = rowOf({ email_state: 'failed' }), rows = { faults: [on(MAILS, 605, 600)], health: looks('email', [-10, 'ok'], [540, 'ok'], [570, 'ok'], [600], [605]) }, asked = [];
    const read = async (more, hangs = () => false, limitMs) => {
        const answers = database({ traces: [sql(LATE_MAIL)], health: [], ...rows, ...more }), ask = (text, params) => { if (/FROM (health_check_results|maintenance_checks)/.test(text) && !text.includes('MIN(') && Number(params.find((p) => p instanceof Date)) > at(60)) { asked.push(params.map((p) => (Array.isArray(p) ? p.join() : Number(p)))); if (hangs(text)) return new Promise(() => {}); } return answers(text, params); };
        const answer = plain(await past.around('41', { ask, now: () => T + DAY, keep: () => ({}), limitMs })), s = answer.data.incidents.map((inc) => inc.stretches[0]);
        return { s, data: answer.data, line: text(page.past.afterList(LATE_MAIL, answer)).find((l) => l.includes('A check found it.')) };
    };
    const good = await read();
    assert.deepEqual([good.s[0].during, minutes(good.s[0].good), good.line, good.data.health.map((r) => minutes(r.t))], [false, 570, undefined, [-10]]);
    assert.deepEqual(asked, [['email', T + 60 * MIN + 1, at(605) + SEC, 2000]]);
    await read({ faults: [shut(on(KIOSK, 5, 3), 100)] });
    assert.equal(asked.length, 1, 'only for a fault of the mail login');
    assert.equal(minutes((await read({ health: looks('email', [2, 'ok'], [600], [605]) })).s[0].good), 2, 'the ones of the hour stay');
    // a list that reached its limit ends at its last check, so what came after that was not read
    const many = await read({ health: looks('email', ...Array.from({ length: 2000 }, (none, i) => [595 - (1999 - i) / 4, 'ok'])) });
    assert.deepEqual([many.s[0].during, minutes(many.s[0].good), many.s[0].first], [false, 595, undefined]);
    // opened in the hour and closed after it. The fault of another part does not wait for these checks
    const pair = { faults: [shut(on(MAILS, 9, -14), 100), { ...shut(on(KIOSK, 9, -14), 100), id: 79 }], health: [...looks('email', [-14], [9], [100, 'ok']), ...looks('kiosk', [-14], [4], [9])] };
    const came = await read(pair), lost = await read(pair, (text) => text.includes('health'), 160), says = ({ s }) => s.map((x) => [x.during, !!x.gap, x.unread === true]);
    assert.deepEqual([says(came), says(lost)], [[[null, true, false], [null, true, false]], [[null, false, true], [null, true, false]]]);
    // they hang: the answer comes all the same, with the starts, with the path checks and with the reason
    const both = { faults: [on(MAILS, 605, 600), { ...on(START, 200, 195), id: 78 }], walks: runs('start', [64, 'ok'], [195], [200]) };
    const late = await read({ ...both, episodes: [{ event_id: rows.faults[0].events[0].id, t: at(600) }] }, (text) => text.includes('health'), 160);
    assert.deepEqual([late.data.starts, late.s.map((s) => s.during), late.s.map((s) => minutes(s.good)), late.line], [true, [null, false], [-10, 64], `x | A check found it. It had begun by 8:30 pm. Its checks before that could not be read, so ${NOBODY} This sign off had the same trouble. It is not closed.`]);
    const other = await read(both, (text) => text.includes('maintenance_checks'), 160);
    assert.deepEqual(other.s.map((s) => s.during), [false, null], 'only the ones that hang are missing');
});

test('the checks after the hour have three eighths of the time, and the starts are asked for before them', async (t) => {
    const rows = { traces: [sql(rowOf(FAILED))], health: [], faults: [on(SAVE, 200, 195)], walks: runs('save', [-5, 'ok'], [195], [200]) }, answers = database(rows), asked = [];
    const late = (text, params) => text.includes('FROM maintenance_checks') && !text.includes('MIN(') && Number(params[0]) > at(60), turns = async () => { for (let i = 0; i < 200; i += 1) await new Promise(setImmediate); };
    const ask = (text, params) => { asked.push(late(text, params) ? 'later' : text.includes('reliability_episodes') ? 'starts' : 'other'); return late(text, params) ? new Promise(() => {}) : answers(text, params); };
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let came = false; const answer = past.around('41', { ask, now: () => T + DAY, keep: () => ({}), limitMs: 800 }).then((got) => { came = true; return got; });
    await turns(); t.mock.timers.tick(299); await turns();
    const early = came; t.mock.timers.tick(1); await turns();
    assert.deepEqual([early, came, asked.indexOf('starts') > 0 && asked.indexOf('starts') < asked.indexOf('later')], [false, true, true]);
    assert.equal((await answer).data.starts, true);
});

test('the times of the save tests of the hour did not come, and the ones after it did', async () => {
    const answers = database({ traces: [sql(rowOf(FAILED))], health: [], faults: [on(SAVE, 70, 65)], walks: runs('save', [-5, 'ok'], [65], [70]) });
    const ask = (text, params) => (text.includes('IS NOT NULL') && text.includes('step_detail') && Number(params[0]) < at(60) ? Promise.reject(new Error('no answer')) : answers(text, params));
    const [s] = (await past.around('41', { ask, now: () => T + DAY, keep: () => ({}) })).data.incidents[0].stretches;
    assert.deepEqual([s.during, s.unread], [null, true]);
});

test('a list of path checks that ends before the opening was not read up to it', async () => {
    const many = Array.from({ length: 2000 }, (none, i) => [61 + i, 'skipped']), { s } = await askedFor({ faults: [on(START, 2100, -5)], walks: runs('start', [-5], ...many) }, rowOf(FAILED), { now: T + 2 * DAY });
    assert.deepEqual([s.during, s.last, s.unread], [null, null, true]);
});

test('an outage whose last failed check ran in the second before the sign off: its time is exact, so nobody knows', async () => {
    const during = async (m) => (await askedFor({ health: [], ...away(-5, 4, { seen: at(m) }) }, rowOf(FAILED))).s.during;
    assert.deepEqual([await during(-0.005), await during(0.005)], [null, true]);
});

test('a warning whose reason could not be read says so, for every step', async () => {
    const said = async (subject) => (await words({ health: [], ...mixed(subject, 'warn', [], [[-9], [-4], [1], [6], [11]]), broken: ['step_detail'] }, rowOf(FAILED))).after.find((l) => l.includes('A check found it.'));
    for (const subject of ['save', 'questions', 'db']) assert.match(await said(subject), / could not be read, so nobody knows whether it was there at this sign off\./, subject);
});

test('how a path fault closed after the hour goes by the last check before that', async () => {
    const closing = async (list, options) => (await askedFor({ faults: [fault([opened(at(50), 'x'), closed(at(100))], START)], walks: runs('start', [45], [50], ...list) }, rowOf(), options)).s.how;
    assert.equal(await closing([[90, 'ok'], [95, 'ok']]), 'gone');
    assert.equal(await closing([[90, 'ok'], [95, 'ok']], { fail: (text) => text.includes('IS NOT NULL') }), 'gone', 'only the reasons of the steps could not be read');
    assert.equal(await closing([[55, 'ok'], [95]]), 'by-itself', 'the last one failed');
    assert.equal(await closing([[70, 'ok'], [75, 'ok']]), 'gone', 'the last one was fine, however long before');
    const save = await askedFor({ faults: [fault([opened(at(50), 'x', { severity: 'critical' }), closed(at(100))], SAVE)], walks: runs('save', [45], [50], [62, 'ok'], [95, 'ok', 62]) }, rowOf());
    assert.equal(save.s.how, 'gone', 'a save test that is used again is looked at in every check');
    assert.equal(await closing([[55, 'ok'], [101, 'ok']], { fail: () => true }), 'by-itself', 'the later ones could not be read');
});

test('the first check that failed is only named when every check back to the last good one was read', async () => {
    const { PHOTO_FAILED } = require('../../backend/features/maintenance/saveCheck'), photo = (m) => ({ t: at(m), state: 'warn', steps: [['save', 'warn', 400, PHOTO_FAILED]] });
    const line = async (rows, t = rowOf(FAILED)) => { const { answer } = await words({ health: [], ...rows }, t), l = plain(page.past.afterList(t, answer)).find((x) => / was opened by a check /.test(x.proof)); return [l.text.replace(/^A check found it\. | It is not closed\..*$/g, ''), l.proof.replace(/^.* was opened by a check at [\d:]+ [ap]m\. /, '')]; };
    const BY = (clock) => `It had begun by ${clock}.`, ROWS = (first, good) => `The first check that found it ran at ${first}, the last good one before it at ${good}.`, SAVED = 'This sign off was still saved, so the fault began after it. ';
    assert.deepEqual(await line({ faults: [on(SAVE, 10, 5)], walks: runs('save', [-5, 'ok'], [5], [10]) }, rowOf()), [SAVED + 'The first check that found it ran at 10:35 am.', ROWS('10:35:00 am', '10:25:00 am')]);
    assert.deepEqual(await line({ faults: [on(SAVE, 10, 5)], walks: runs('save', [5], [10]) }, rowOf()), [SAVED + BY('10:35 am'), BY('10:35:00 am')], 'no good check is kept');
    assert.deepEqual(await line({ faults: [on(SAVE, 10, 5)], broken: ['FROM maintenance_checks'] }, rowOf()), [SAVED + BY('10:35 am'), BY('10:35:00 am')], 'they could not be read');
    // one that failed before the first one of the alarm was the first
    assert.equal((await line({ faults: [on(KIOSK, 9, 4)], health: looks('kiosk', [-10, 'ok'], [-5], [4], [9]) }))[1], ROWS('10:25:00 am', '10:20:00 am'));
    // another trouble of the same step is not this fault, and a check of the time before it was closed belongs to that time
    const down = await askedFor({ faults: [on(SAVE, 9, 4)], walks: [...runs('save', [-10, 'ok']), photo(-5), ...runs('save', [4], [9])] }, rowOf(FAILED)), kept = (s) => [minutes(s.good), minutes(s.began), s.first];
    assert.deepEqual(kept(down.s), [-5, 4, undefined], 'saving still worked then, and that check was no good one');
    const photos = await askedFor({ faults: [on({ ...SAVE, severity: 'warn' }, 9, 4, { events: [opened(at(9), 'x', { severity: 'warn' })] })], walks: [...runs('save', [-10, 'ok']), photo(-5), photo(4), photo(9)] }, rowOf(FAILED));
    assert.deepEqual(kept(photos.s), [-10, -5, true]);
    const twice = await words({ faults: [{ ...on(KIOSK, 9, 4), events: [opened(at(-15), 'x'), closed(at(-8)), ev(at(9), 'reopened', { title: 'x', severity: 'critical' })] }], health: looks('kiosk', [-10], [4], [9]) }, rowOf(FAILED));
    assert.deepEqual(minutes(twice.answer.data.incidents[0].stretches[1].began), 4);
    const untold = await askedFor({ faults: [on(SAVE, 9, 4)], walks: runs('save', [-8, 'ok'], [-3, 'ok', null], [4], [9]) }, rowOf(FAILED)), slow = await askedFor({ faults: [on(KIOSK, 9, 4)], health: looks('kiosk', [-5, 'warn'], [4], [9]) }, rowOf(FAILED));
    assert.deepEqual([kept(untold.s), kept(slow.s)], [[-8, 4, undefined], [-5, 4, undefined]], 'a newer one that passed, and a warning');
    const beside = await askedFor({ faults: [on(SAVE, 9, 4)], walks: runs('save', [-14, 'ok', null], [-8, 'ok'], [4], [6, 'ok', null], [9]) }, rowOf(FAILED));
    assert.deepEqual(kept(beside.s), [-8, 4, true], 'answers without a time before the good one and after the first failed one do not matter');
    const after = await askedFor({ faults: [on(KIOSK, 67, 65)], health: looks('kiosk', [55, 'ok'], [65], [67]) }, rowOf(FAILED));
    assert.deepEqual([kept(after.s), after.s.unread], [[55, 65, undefined], undefined], 'the ones after the hour are not read, and nobody asked for them');
    const alone = await askedFor({ faults: [on(KIOSK, 67, 65)], health: looks('kiosk', [65], [67]) }, rowOf(FAILED));
    assert.deepEqual([alone.s.during, alone.s.unread], [null, undefined], 'the same without a good one');
    const besideMail = await askedFor({ faults: [on(KIOSK, 67, 65), { ...on(MAILS, 605, 600), id: 78 }], health: [...looks('kiosk', [55, 'ok'], [65], [67]), ...looks('email', [600], [605])] }, rowOf({ email_state: 'failed' }));
    assert.deepEqual(kept(besideMail.s), [55, 65, undefined], 'also when the ones of the mail login were');
    // System Health is only read for the hour, so what failed before a later alarm is not known
    const late = async (what, key) => kept((await askedFor({ faults: [on(what, 102, 100)], health: looks(key, [-10, 'ok'], [80, 'ok'], [90], [100], [102]) }, rowOf({ email_state: 'failed' }))).s);
    assert.deepEqual([await late(KIOSK, 'kiosk'), await late(MAILS, 'email')], [[-10, 100, undefined], [80, 90, true]], 'only the ones of the mail login are read');
    // a wall has no check of its own: its page did not ask for the leaves any more
    assert.equal((await line({ faults: [on(WALL, 5, -6)] }))[1], BY('10:27:10 am'));
});

test('the first check that found a fault: none before it found the same one since the last good check', async () => {
    const proof = async (faults, walks, more = {}) => { const { answer } = await askedFor({ faults, walks, ...more }, rowOf()), line = plain(page.past.afterList(rowOf(), answer)).filter((l) => l.text.includes('found it')).pop(), s = answer.data.incidents[0].stretches.pop(); return [s.first === true, line.proof.split(' am. ').pop()]; };
    const step = (m, ...steps) => ({ t: at(m), state: 'down', steps }), FIRST = 'The first check that found it ran at 10:45:00 am, the last good one before it at 10:35:00 am.';
    const saves = [on(SAVE, 21, 15, { severity: 'critical' })];
    // a check of the start screen failed in between, so saving was not tried
    assert.deepEqual(await proof(saves, [...runs('save', [5, 'ok']), step(10, ['start', 'down', 20], ['save', 'skipped', null]), ...runs('save', [15], [21])]), [true, FIRST]);
    // staff closed it as a false alarm in between, and the check before that had found the same one
    const twice = { ...on(KIOSK, 21, 15), events: [opened(at(9), 'x'), closed(at(11), 'false-alarm'), ev(at(21), 'reopened', { title: 'x', severity: 'critical' })] };
    assert.deepEqual(await proof([twice], [], { health: looks('kiosk', [5, 'ok'], [9], [15], [21]) }), [false, 'It had begun by 10:45:00 am.']);
});

test('the last check that failed is not named when none is recorded for a while after it, and the first one that reached the database only when it is known', async () => {
    const last = async (...list) => { const { s } = await askedFor({ faults: [shut(on(KIOSK, 0.5, -7), 25)], health: looks('kiosk', [-12, 'ok'], [-7], [-2], ...list) }, rowOf(FAILED)); return 'last' in s ? minutes(s.last) : 'not named'; };
    assert.deepEqual([await last([13, 'ok'], [25, 'ok']), await last([14, 'ok'], [25, 'ok']), await last()], [-2, 'not named', 'not named']);
    const reached = async (rows, to = 4) => minutes((await askedFor({ ...away(-5, to, { seen: at(-1) }), ...rows }, rowOf())).s.reached);
    assert.deepEqual([await reached({ health: looks('database', [2, 'ok']) }), await reached({}), await reached({ health: looks('database', [6, 'ok']) }), await reached({ health: looks('database', [2, 'ok']) }, 70)], [2, 4, 4, 2]);
    assert.deepEqual([await reached({}, 70), await reached({ broken: ['FROM health_check'] })], [null, null], 'a check before that was not read');
    assert.equal(await reached({ health: looks('database', [-7, 'ok'], [2, 'ok']) }), 2, 'one from before the outage is not it');
});

test('in words, a night without a check before this sign off', async () => {
    const { after } = await words({ faults: [on(KIOSK, 7, -16 * 60)], health: looks('kiosk', [2], [7]) }), line = after.find((l) => l.includes('A check found it.'));
    assert.ok(line.includes(`A check found it. It was found on Thu 6:30 pm and at 10:32 am. No check of it is recorded from 8:40 am until then, so ${NOBODY}`), line);
    const { s } = await askedFor({ faults: [on(KIOSK, 7, -30)], health: looks('kiosk', [-40, 'ok'], [-30], [-8], [-3], [2], [7]) }, rowOf());
    assert.equal(s.first, undefined, 'one failed before the hole');
});

test('a read that failed is said before "nobody knows" and "not recorded"', async () => {
    const line = async (rows, t = rowOf(), more) => { const { after } = await words({ health: [], ...rows }, t, more), l = after.find((x) => x.includes('A check found it. ')); return l && l.split('A check found it. ')[1].replace(/( This sign off had the same trouble\.)? It (is not closed|was closed .*)\.$/, ''); };
    const BEFORE = (clock) => `It had begun by ${clock}. Its checks before that could not be read, so ${NOBODY}`, LAST = (clock) => `It had begun by ${clock}. Which check failed last could not be read. So ${NOBODY}`;
    // it began after the sign off, and the checks before that did not come
    assert.equal(await line({ faults: [on(KIOSK, 10, 5)], broken: ['FROM health_check_results'] }), BEFORE('10:35 am'));
    assert.equal(await line({ faults: [on(START, 10, 5)], broken: ['run_trigger'] }), BEFORE('10:35 am'));
    assert.equal(await line({ faults: [on(KIOSK, 10, 5)] }), `It began at 10:35 am or before, so ${NOBODY}`, 'they came, and there are none');
    // only the times of the save tests did not come. The other steps do not need them
    const both = (what, key) => ({ faults: [on(what, 10, 5)], walks: runs(key, [-5, 'ok'], [1, 'ok'], [5], [10]), broken: ['step_detail'] });
    assert.deepEqual([await line(both(SAVE, 'save'), rowOf(FAILED)), await line(both(START, 'start'))], [BEFORE('10:35 am'), 'It began between 10:31 am and 10:35 am, after this sign off.']);
    assert.equal(await line({ ...both(START, 'start'), walks: runs('start', [-5, 'ok'], [5], [10]) }), `It began between 10:25 am and 10:35 am, so ${NOBODY}`);
    assert.equal(await line({ faults: [on(SAVE, 4, -5)], walks: runs('save', [-5], [-1, 'ok'], [4]), broken: ['step_detail'] }, rowOf(FAILED)), LAST('10:25 am'));
    // a kind without rows of its own needs the rounds, and an outage can have a failed round
    const tablet = { faults: [on({ detector: 'tablets', kind: 'offline', subject: 'tablet-2' }, 60, -5)], broken: ['FROM health_check_results'] };
    assert.equal(await line(tablet), LAST('10:25 am'));
    assert.equal(await line({ faults: [on({ detector: 'tablets', kind: 'offline', subject: 'tablet-2' }, 10, 5)], broken: tablet.broken }), `It began at 10:35 am or before, so ${NOBODY}`, 'it has no checks of its own that could be read');
    const out = async (more) => (await words({ ...away(-5, 4, { seen: at(30) }), health: [], ...more }, rowOf(FAILED))).after.find((l) => l.includes('It is recorded from'));
    assert.match(await out({ broken: ['FROM health_check_results'] }), /Which check failed last could not be read\. So/);
    assert.match(await out({}), /Which check failed last is not recorded\. So/);
    // whether alarms were on comes with the snapshots
    const alarms = async (broken) => { const { all, after } = await words({ ...steady(), broken }); return [all.some((l) => l.includes('Whether fault alarms were on then could not be read.')), after.at(-1).endsWith(' Whether fault alarms were on all the time could not be read.')]; };
    assert.deepEqual([await alarms(['FROM maintenance_snapshots']), await alarms([])], [[true, true], [false, false]]);
    const none = await words({ health: [] });
    assert.ok(none.all.some((l) => l.includes('Whether fault alarms were on then is not known.')), 'read, and there is no snapshot');
});

test('a fault that opened later and whose start nobody can tell: the first part does not say that none was there', async () => {
    const says = async (rows) => (await words({ ...steady(), ...rows })).faults[0], later = on(KIOSK, 20, -3), CAREFUL = NONE_KNOWN;
    assert.deepEqual([await says({ faults: [later] }), await says({ faults: [on(KIOSK, 20, 15)] }), await says({ faults: [] })], [CAREFUL, 'No fault was open then.', 'No fault was open then.']);
    assert.equal(await says({ faults: [on(KIOSK, 20, 15)], broken: ['incident_events'] }), CAREFUL, 'its history cannot be read');
    assert.equal(await says({ faults: [fault([opened(at(20), 'x')], KIOSK)] }), CAREFUL, 'no start is kept');
    assert.equal(await says({ faults: [on(KIOSK, 20, 15)], broken: ['incident_events'], snaps: [] }), CAREFUL, 'without a snapshot');
});

test('the first check that failed is not named when nobody looked for more than 15 minutes before it', async () => {
    const first = async (what, key, list, at0 = [10, 5]) => (await askedFor({ faults: [on(what, ...at0)], health: looks('kiosk', ...(key === 'kiosk' ? list : [])), walks: key === 'kiosk' ? [] : runs(key, ...list) }, rowOf())).s.first;
    assert.deepEqual([await first(KIOSK, 'kiosk', [[-10, 'ok'], [5], [10]]), await first(KIOSK, 'kiosk', [[-11, 'ok'], [5], [10]])], [true, undefined]);
    assert.deepEqual([await first(KIOSK, 'kiosk', [[-15, 'ok'], [-1], [5], [10]]), await first(KIOSK, 'kiosk', [[-17, 'ok'], [-1], [5], [10]])], [true, undefined], 'one had failed before the first one of the alarm');
    assert.equal(await first(KIOSK, 'kiosk', [[-15, 'ok'], [-12], [5], [10]]), undefined, 'and one of them is too far away');
    // the save is only tested once an hour, but the path check says each time that it uses that test again
    assert.deepEqual([await first(SAVE, 'save', [[-40, 'ok', -40], [-5, 'ok', -40], [5], [10]]), await first(SAVE, 'save', [[-40, 'ok', -40], [5], [10]])], [true, undefined]);
});

test('an outage after a saved sign off names its first failed check only when the checks before it are there', async () => {
    const line = async (more) => (await words({ ...away(5, 14, { seen: at(12) }), health: looks('database', [-4, 'ok'], [16, 'ok']), ...more })).after.find((l) => l.includes('still saved')).replace(/^.*so the fault began after it\. /, '');
    assert.deepEqual([await line({}), await line({ health: [] }), await line({ broken: ['FROM health_check'] })], ['The first check that found it ran at 10:35 am.', 'It is recorded from 10:35 am to 10:44 am.', 'It is recorded from 10:35 am to 10:44 am.']);
    // its closing is missing in the record. Its time is the one of a failed check, and not a start
    const open = (await words({ faults: [fault([opened(at(-3), OUTAGE[0][1], OUTAGE[0][2])], { kind: 'down', closed: null })] }, rowOf(FAILED))).after.find((l) => l.includes('When it ended is not recorded'));
    assert.match(open, / It had begun by 10:27 am\. When it ended is not recorded, so nobody knows /);
});

test('the last good check before the first failed one is only named when no answer without its time is between them', async () => {
    const first = async (tested) => (await askedFor({ faults: [on(SAVE, 10, 5)], walks: runs('save', [-15, 'ok'], [-5, 'ok', tested], [5], [10]) }, rowOf())).s.first;
    assert.deepEqual([await first(null), await first(-15)], [undefined, true]);
});

test('the path checks after the hour that did not come are said where they matter', async () => {
    const same = rowOf({ ...FAILED, outcome: 'error' }), says = async (rows, what) => (await askedFor(rows, same, { fail: (text) => text.includes(what) })).after.filter((l) => l.includes('A check found it.')).join();
    const later = { faults: [on(SAVE, 200, 195)], walks: runs('save', [-5, 'ok', -65], [64, 'ok', 64], [195], [200]) }, BEFORE = `It had begun by 1:45 pm. Its checks before that could not be read, so ${NOBODY}`;
    assert.ok((await says(later, 'run_trigger')).includes(BEFORE), await says(later, 'run_trigger'));
    assert.ok((await says(later, 'IS NOT NULL')).includes(BEFORE), 'only the times of the save tests did not come');
    // opened in the hour and closed after it
    const over = { faults: [shut(on(SAVE, 5, -5), 100)], walks: runs('save', [-5], [-1, 'ok', null], [5], [100, 'ok', 100]) };
    assert.ok((await says(over, 'run_trigger')).includes('Which check failed last could not be read.'));
    // one that is still open is not read any further, and the read of another fault that did not come says nothing about it
    const open = { faults: [on(SAVE, 5, -5), shut(on(START, 5, 4), 100)], walks: runs('save', [-5], [-1, 'ok', null], [5]) };
    assert.ok(!(await says(open, 'run_trigger')).includes('could not be read'), await says(open, 'run_trigger'));
    // and one that began in the hour has all its checks before that
    const began = { faults: [shut(on(SAVE, 9, 5), 100)], walks: runs('save', [-5, 'ok'], [5], [9]) };
    assert.ok((await says(began, 'run_trigger')).includes('It began between 10:25 am and 10:35 am'), await says(began, 'run_trigger'));
});

test('an outage whose end nobody saw, and a saved check that failed after its last look: that one was the last', async () => {
    // the entry of the other fault is newer and from before the sign off, so the outage was known by then
    const says = async (from, to, back, ...list) => { const { all, after } = await words({ faults: [...away(from, to, {}, { endKnown: false, answeredBy: iso(at(back)) }).faults, live(at(-2))], health: looks('database', ...list) }, rowOf(FAILED)); return [...all, ...after].filter((l) => l.includes('The last check that failed ran')).map((l) => l.slice(l.indexOf('The last check that failed ran'))); };
    assert.deepEqual(await says(-20, -10, -3, [-6]), ['The last check that failed ran at 10:24 am.']);
    assert.deepEqual(await says(-20, -10, -3, [-2]), ['The last check that failed ran at 10:20 am.'], 'one after its end is not in it');
});

test('when saving was tested could not be read, which is not the same as not recorded', async () => {
    const rows = { ...upTo(12), walks: runs('save', [-5, 'ok', -30], [2, 'ok', -30], [7, 'ok', -30]) }, t = rowOf(FAILED);
    const { said, after, answer } = await words({ ...rows, broken: ['step_detail IS NOT NULL'] }, t, { now: at(12) }), path = page.past.thenLines(t, answer).find((l) => l.label === 'Visitor path');
    assert.ok(said['Visitor path'].endsWith(' When saving was last tested could not be read.'), said['Visitor path']);
    assert.ok(path.proof.includes(', and when that was tested could not be read'), path.proof);
    assert.ok(after.pop().endsWith(' Whether saving was tested again in that time could not be read.'));
});

test('a failed path check after the hour does not show that a fault was there: the alarm also counts over a night without checks', async () => {
    const night = { faults: [on(START, 600, -5)], walks: runs('start', [-10, 'ok'], [-5], [600]) }, says = (lines) => lines.filter((l) => l.includes('A check found it.')), same = rowOf({ ...FAILED, outcome: 'error' });
    assert.deepEqual(says((await askedFor(night, rowOf())).after), []);
    const known = await askedFor({ faults: [shut(on({ ...SAVE }, 600, -5), 610)], walks: runs('save', [-10, 'ok', -10], [-5], [600]) }, same);
    assert.equal(known.s.during, null);
    assert.deepEqual(says(known.after).map((l) => l.includes(`It was found at 10:25 am and next at 8:30 pm. No check of it is recorded in between, so ${NOBODY}`)), [true]);
    // the same fault, still open: the checks after its opening are not read
    const still = await askedFor({ faults: [on({ ...SAVE }, 600, -5)], walks: runs('save', [-10, 'ok', -10], [-5], [600], [605]) }, same);
    assert.deepEqual([says(still.after).map((l) => l.includes(`It was found at 10:25 am and next at 8:30 pm. No check of it is recorded in between, so ${NOBODY}`)), 'last' in still.s], [[true], false]);
    // the mail login: its checks after the hour are not read, so nothing is said about the last one that failed
    const mails = { faults: [on(MAILS, 600, -5)], health: looks('email', [-10, 'ok'], [-5]) }, LATE_MAIL = rowOf({ email_state: 'failed' }), mail = await askedFor(mails, LATE_MAIL);
    assert.deepEqual([mail.s.during, 'last' in mail.s, 'unread' in mail.s], [null, false, false]);
    assert.deepEqual(says(mail.after).map((l) => l.includes(`It had begun by 10:25 am, and ${NOBODY}`)), [true]);
    const gone = await askedFor({ ...mails, broken: ['FROM health_check_results'] }, LATE_MAIL);
    assert.deepEqual(says(gone.after).map((l) => l.includes(`Which check failed last could not be read. So ${NOBODY}`)), [true]);
    // the next check does, also when the fault was only found later, and one at the end of the hour does not
    for (const [m, during] of [[5, true], [59, null]]) assert.equal((await askedFor({ ...night, walks: runs('start', [-10, 'ok'], [-5], [m], [600]) }, rowOf())).s.during, during);
});

test('path checks after the hour that did not come: what they would tell is not told', async () => {
    const rows = { faults: [shut(on(START, 70, -5), 75)], walks: runs('start', [-5], [65], [70]) }, same = rowOf({ ...FAILED, outcome: 'error' });
    const good = await askedFor(rows, same), unread = await askedFor(rows, same, { fail: (text) => text.includes('run_trigger') });
    assert.deepEqual([[good.s.during, good.s.gap.map(minutes), good.s.unread], [unread.s.during, unread.s.gap, unread.s.unread]], [[null, [-5, 65], undefined], [null, undefined, true]]);
    // without the reasons nobody knows when a save was tested, so its check says nothing
    const tested = { faults: [on(SAVE, 200, 195)], walks: runs('save', [64, 'ok', 64], [195], [200]) };
    assert.equal((await askedFor(tested, same, { fail: (text) => text.includes('IS NOT NULL') })).s.during, null);
    // a list that reached its limit ends at its last check
    const many = Array.from({ length: 2000 }, (none, i) => [61 + i, 'ok']), full = { faults: [fault([opened(at(50), 'x'), closed(at(2065))], START)], walks: runs('start', [50], ...many) };
    assert.equal((await askedFor(full, rowOf(), { now: T + 3 * DAY })).s.how, 'by-itself');
    assert.equal((await askedFor({ ...full, walks: full.walks.slice(0, -1) }, rowOf(), { now: T + 3 * DAY })).s.how, 'gone');
});

test('no sentence of the two parts has more than 24 words, or says that somebody saw or got something', () => {
    const sentences = [...new Set(texts.flatMap((t) => t.split(/(?<=\.) /)))];
    assert.ok(sentences.length > 60, String(sentences.length));
    for (const s of sentences) assert.ok(s.split(' ').length <= 24 && !/\b(seen|saw|received|told|shown on|because|caused|undefined|null|NaN|Invalid)\b|[-\u2013\u2014] /.test(s), s);
});
// <Jun Kai end>
