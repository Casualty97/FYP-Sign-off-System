// Owner: Role 3, Jun Kai.
// Unit tests for what the Maintenance page may claim (backend/features/maintenance/readiness.js), together with the words
// the page makes of each code (maintenanceVerdict.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { decide, tabletsOf } = require('../../backend/features/maintenance/readiness');
const { tabletsCheck, MAX_AGE_MS } = require('./helpers/readiness');

globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const mv = vm.runInThisContext(`${fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceVerdict.js'), 'utf8')}\nmaintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });

const MIN = 60000, H = 3600000;
const NOW = Date.parse('2026-12-05T06:00:00Z'); // 2 pm in Singapore
const iso = (ms) => new Date(ms).toISOString();
const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });
// a run with these steps changed; the state of the run is worked out the way runner.js does it
function statusOf(change = {}, { at = NOW - 2 * MIN, now = NOW, ...more } = {}) {
    const steps = ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, label: key, state: 'ok', ms: 5, summary: 'fine', detail: key === 'start' ? { open: true, opensAt: null } : null, ...change[key] }));
    const state = steps.some((s) => s.state === 'down') ? 'down' : steps.some((s) => s.state === 'warn') ? 'warn' : 'ok';
    return { state, note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: iso(now + 3 * MIN), lastRun: { at: iso(at), trigger: 'timer', state, steps }, ...more };
}
const answer = (status, { tablets = tabletsCheck([20], NOW), open = { open: true }, now = NOW } = {}) => ({ ...status, readiness: decide({ status, open, tablets, tabletsMaxAgeMs: MAX_AGE_MS, now }) });

const TABLETS = {
    online: tabletsCheck([20, 40, 7200], NOW - MIN), gap9: tabletsCheck([540], NOW - MIN), gap11: tabletsCheck([660, 90000], NOW - MIN),
    today0: tabletsCheck([20 * 3600], NOW - MIN), never: tabletsCheck([], NOW - MIN), unknown: null
};
const PATHS = {
    passed: {}, mailUnknown: { mail: { state: 'unknown', summary: 'Mail is not set up' } }, mailOld: { mail: { state: 'unknown', summary: 'Not checked recently' } },
    dbUnknown: { db: { state: 'unknown', summary: 'odd' } }, saveSkipped: { save: { state: 'skipped', summary: 'Not checked: needs the database' } },
    warn: { mail: { state: 'warn', summary: 'Not ready' } }, down: { questions: { state: 'down', summary: 'No answer' } }
};
const LEVELS = { online: 'ready', gap9: 'passed', gap11: 'quiet', today0: 'passed', never: 'passed', unknown: 'passed' };
const PASSED = ['passed', 'mailUnknown', 'mailOld'], NONE = ['dbUnknown', 'saveSkipped'];

test('every mix of steps, tablets and opening state gives the level it proves, and words that claim no more', () => {
    let count = 0;
    for (const [steps, change] of Object.entries(PATHS)) for (const [name, tablets] of Object.entries(TABLETS)) for (const open of [true, false]) {
        const o = answer(statusOf(change), { tablets, open: open ? { open } : { open, opensAt: iso(NOW + H) } }), v = mv.verdict(o, { now: NOW, readAt: NOW }), at = `${steps} ${name} open=${open}`;
        const level = steps === 'down' ? 'fault' : steps === 'warn' ? 'attention' : !open ? 'closed' : NONE.includes(steps) ? 'incomplete' : LEVELS[name];
        assert.equal(o.readiness.level, level, at);
        const all = [v.text, v.sub, v.dot, v.pill].join(' ');
        assert.equal(/can sign off/i.test(all), level === 'ready', at);
        assert.equal(v.s === 'ok', ['ready', 'passed'].includes(level), at);
        assert.equal(v.s === 'warn', level === 'attention' || level === 'quiet' || (level === 'incomplete' && name === 'gap11'), at);
        assert.equal(v.s === 'meant', level === 'closed', at);
        if (level === 'incomplete') assert.doesNotMatch(all, /pass/i, at);
        assert.equal(/\d tablets? (is|are) online/.test(all), name === 'online' && ['ready', 'incomplete'].includes(level), at);
        assert.equal(/Email (could not be checked|is not set up)[.,]/.test(all), ['mailUnknown', 'mailOld'].includes(steps) && open, at);
        assert.equal(v.link === 'tablets', open && name === 'gap11' && (PASSED.includes(steps) || NONE.includes(steps)), at);
        assert.doesNotMatch(all, /undefined|NaN|null|Invalid|broken/, at);
        count += 1;
    }
    assert.equal(count, 7 * 6 * 2);
});

test('the lines staff read, word for word', () => {
    const said = (change, name) => { const v = mv.verdict(answer(statusOf(change), { tablets: TABLETS[name] }), { now: NOW }); return [v.text, v.sub.replace(/ Checked 2 min ago(, next check in 3 minutes)?\.$/, ''), v.dot]; };
    const last = clock(NOW - MIN - 660000);
    assert.deepEqual(said({}, 'online'), ['Visitors can sign off.', '2 tablets are online.', 'Visitors can sign off']);
    assert.deepEqual(said(PATHS.mailOld, 'online'), ['Visitors can sign off.', '2 tablets are online. Email could not be checked.', 'Visitors can sign off']);
    assert.doesNotMatch(said({}, 'gap11')[1] + mv.verdict(answer(statusOf(), { tablets: TABLETS.gap11 }), { now: NOW }).sub, /Checked/, 'the band has room for the link');
    // the check called no tablet online (3 minutes), and a gap this short is no warning
    assert.deepEqual(said({}, 'gap9'), ['The sign off checks passed.', `A tablet last reported at ${clock(NOW - MIN - 540000)}.`, 'Checks passed']);
    assert.deepEqual(said({}, 'gap11'), ['No tablet is reporting.', `The last one reported at ${last}. The checks on the server passed.`, 'No tablet is reporting']);
    assert.deepEqual(said(PATHS.mailUnknown, 'gap11')[1], `The last one reported at ${last}. Email is not set up, the rest passed.`);
    assert.equal(said({ ...PATHS.dbUnknown, ...PATHS.mailOld }, 'online')[1], 'The database and email could not be checked. 2 tablets are online.');
    for (const name of ['today0', 'never']) assert.deepEqual(said({}, name), ['The sign off checks passed.', 'No tablet has reported today.', 'Checks passed']);
    assert.deepEqual(said({}, 'unknown'), ['The sign off checks passed.', 'Checked 2 min ago, next check in 3 minutes.', 'Checks passed']);
    // two lines of the band hold about 96 characters
    for (const change of Object.values(PATHS).slice(0, 4)) for (const name of Object.keys(TABLETS)) for (const alarms of ['on', 'detection-off']) {
        const { sub, link } = mv.verdict(answer(statusOf(change, { alarms }), { tablets: TABLETS[name] }), { now: NOW });
        assert.ok(sub.length + (link ? ' View tablets'.length : 0) <= 96, `${sub.length}: ${sub}`);
        assert.equal(sub.includes('Fault alarms are off.'), alarms !== 'on');
    }
    assert.deepEqual(said({ ...PATHS.dbUnknown, ...PATHS.saveSkipped, ...PATHS.mailUnknown }, 'gap11'), ['Some checks gave no answer.', 'The database and saving a sign off could not be checked. No tablet is reporting. Email is not set up.', 'Some checks gave no answer']);
    assert.equal(mv.verdict(answer(statusOf(), { tablets: tabletsCheck([5], NOW) }), { now: NOW }).sub.startsWith('1 tablet is online.'), true);
});

test('the tablets: the edges of 10 minutes, the day in Singapore, the age of the check and a clock that was set back', () => {
    const state = (ages, at = NOW, now = at, window) => tabletsOf(tabletsCheck(ages, at, window), MAX_AGE_MS, now).state;
    assert.deepEqual([state([599]), state([600]), state([601])], ['online', 'stopped', 'stopped']);
    // staff can let a tablet count as online for up to 30 minutes: the Tablets list says online then, and so does this
    assert.deepEqual([state([1500], NOW, NOW, 1800), state([1801], NOW, NOW, 1800)], ['online', 'stopped']);
    // the gap is the one the check saw: a tablet can have reported since
    assert.equal(state([300], NOW - 9 * MIN, NOW), 'online');
    // midnight in Singapore is 16:00 UTC
    const midnight = Date.parse('2026-12-05T16:00:00Z');
    assert.equal(state([15 * 60], midnight - MIN), 'stopped');
    assert.equal(state([15 * 60], midnight + 10 * MIN), 'none-today');
    assert.equal(state([15 * 60], midnight + 20 * MIN), 'stopped');
    assert.equal(state([5 * 60], midnight + MIN), 'online', 'a short gap over midnight');
    // a check from before midnight does not know whether a tablet reported in the new day
    assert.equal(state([15 * 60], midnight - MIN, midnight + MIN), 'unknown');
    assert.equal(state([], midnight - MIN, midnight + MIN), 'unknown');
    // too old, no age limit, a check from the future, no readable time
    assert.deepEqual([state([20], NOW - MAX_AGE_MS, NOW), state([20], NOW - MAX_AGE_MS - 1, NOW)], ['online', 'unknown']);
    assert.equal(tabletsOf(tabletsCheck([20], NOW), NaN, NOW).state, 'unknown');
    assert.deepEqual([state([20], NOW + MIN, NOW), state([20], NOW + MIN + 1, NOW)], ['online', 'unknown']);
    assert.equal(tabletsOf({ ...tabletsCheck([20], NOW), at: null }, MAX_AGE_MS, NOW).state, 'unknown');
    // a report from after this PC's time or without an age is no proof of a tablet, and no proof that there is none
    for (const age of [-61, null, undefined, '']) {
        assert.equal(state([age]), 'unknown', String(age));
        assert.equal(state([age, 7200]), 'unknown', String(age));
        assert.equal(tabletsOf(tabletsCheck([age, 20], NOW), MAX_AGE_MS, NOW).online, 1, String(age));
    }
    // what checks.js answers when the heartbeats could not be read: an empty list, but not "no tablet"
    for (const detail of [{ devices: [], error: 'x' }, { devices: [] }, null]) assert.equal(tabletsOf({ key: 'tablets', at: iso(NOW), status: 'unknown', detail }, MAX_AGE_MS, NOW).state, 'unknown');
    assert.equal(tabletsOf(tabletsCheck([660], NOW), MAX_AGE_MS, NOW).lastAt, iso(NOW - 11 * MIN));
    assert.equal(tabletsOf(tabletsCheck([-30], NOW), MAX_AGE_MS, NOW).lastAt, iso(NOW), 'never later than the check');
    assert.deepEqual(tabletsOf(tabletsCheck([], NOW), MAX_AGE_MS, NOW), { state: 'never', online: 0, lastAt: null });
});

test('the strongest line needs all of it: the kiosk known to be open, no open fault and a run that is not from the future', () => {
    const level = (status, more) => answer(status, more).readiness.level;
    assert.equal(level(statusOf()), 'ready');
    for (const open of [null, {}, { open: null }]) assert.equal(level(statusOf(), { open }), 'passed', JSON.stringify(open));
    assert.equal(level(statusOf({}, { faults: [{ step: 'start' }] })), 'passed');
    assert.equal(level(statusOf({}, { faults: [{ step: 'start', quiet: true }] })), 'ready');
    assert.equal(level(statusOf({}, { at: NOW + MIN })), 'ready');
    const back = answer(statusOf({}, { at: NOW + H }));
    assert.deepEqual([back.readiness.level, mv.verdict(back, { now: NOW }).s, mv.verdict(back, { now: NOW }).text], ['unchecked', 'off', 'It is not known how old the last check is.']);
    // a step that is missing from the run, and a run without steps
    const short = statusOf();
    short.lastRun.steps = short.lastRun.steps.filter((s) => s.key !== 'save');
    assert.deepEqual(answer(short).readiness.noAnswer, [{ step: 'save', why: 'no-answer' }]);
    assert.equal(level(short), 'incomplete');
    short.lastRun.steps = null;
    assert.equal(level(short), 'incomplete');
    assert.deepEqual(answer(statusOf({ mail: { state: 'unknown', summary: 'Not checked yet' } })).readiness.noAnswer, [{ step: 'mail', why: 'not-yet' }]);
    for (const status of [null, { state: 'unknown', lastRun: null }, statusOf({}, { state: 'unknown' })]) assert.equal(level(status), 'unchecked');
});

test('the opening state is the one of now, not the one of the last run', () => {
    const closedRun = { start: { detail: { open: false, opensAt: iso(NOW - MIN) } } };
    const opened = mv.verdict(answer(statusOf(closedRun)), { now: NOW });
    assert.deepEqual([opened.s, opened.text], ['ok', 'Visitors can sign off.'], 'it opened after the run');
    const o = answer(statusOf(), { open: { open: false, opensAt: iso(NOW + H) } }), closed = mv.verdict(o, { now: NOW });
    assert.deepEqual([closed.s, closed.dot], ['meant', 'Closed'], 'it closed after the run');
    assert.ok(closed.sub.startsWith(`Visitors see the closed screen until ${clock(NOW + H)}.`));
    assert.equal(mv.nodes(o, [], NOW).kiosk.s, 'closed', 'the map says the same');
    // the sentence under the map is about the run
    assert.doesNotMatch(mv.caption(o), /found the kiosk closed/);
    assert.match(mv.caption(answer(statusOf(closedRun), { open: { open: false } })), /found the kiosk closed/);
});

test('the page claims nothing from codes of another run, from no codes and from an answer that is too old', () => {
    const o = answer(statusOf()), v = (change, opts) => mv.verdict({ ...o, ...change }, { now: NOW, ...opts });
    assert.equal(v({}).s, 'ok');
    for (const change of [{ readiness: undefined }, { readiness: { ...o.readiness, runAt: iso(NOW - H) } }]) assert.deepEqual([v(change).s, v(change).text], ['off', 'The result of the last check is not known.']);
    assert.equal(v({}, { readAt: NOW - 3 * MIN }).s, 'ok');
    for (const readAt of [NOW - 3 * MIN - 1, NOW + 3 * MIN + 1]) assert.deepEqual([v({}, { readAt }).s, v({}, { readAt }).text], ['off', `The last answer of the server is from ${clock(readAt)}.`]);
    // an old answer cannot say that an incident is still open either
    assert.equal(v({ kioskDown: { id: 7 } }, { readAt: NOW - H }).s, 'off');
});

test('a kiosk server that does not answer is still named while no tablet reports, and then no visitor is promised a sign off', () => {
    const o = { ...answer(statusOf(), { tablets: TABLETS.gap11 }), kioskServer: { answers: false, open: true, checkedAt: iso(NOW - 4 * MIN), stale: false } };
    const v = mv.verdict(o, { now: NOW });
    assert.deepEqual([v.text, v.sub], ['The kiosk server is not answering.', 'The sign off checks still pass. No incident is open for it. Checked 4 min ago.']);
    assert.match(mv.verdict({ ...o, kioskDown: { id: 7 } }, { now: NOW }).sub, /^The sign off checks still pass\. The wall screen/);
});

test('the status, the overview and Check now all send the codes, and the status asks the database nothing for them', async () => {
    const file = (name) => require.resolve(path.join('..', '..', 'backend', 'features', name));
    const stub = (name, exports) => { require.cache[file(name)] = { id: file(name), filename: file(name), loaded: true, exports }; };
    let asked = 0;
    const none = (sql, params, done) => { asked += 1; done(new Error('no database in this test')); };
    stub('../core/db', { all: none, get: none, run: none, sidePool: () => ({ query: none }) });
    stub('aiops/engine', { quiet: () => ({}), store: { list: async () => [] } });
    const status = () => statusOf({}, { at: Date.now() - MIN });
    stub('maintenance/runner', { status, overview: status, isStarted: () => true, runNow: async () => status().lastRun });
    stub('aiops/healthRecorder', { latest: (key) => (key === 'tablets' ? tabletsCheck([20, 30, 40], Date.now()) : null), maxAgeMs: () => MAX_AGE_MS });
    stub('serverControl/openState', { current: () => ({ open: true }) });
    delete require.cache[file('maintenance/routes')];
    const router = require(file('maintenance/routes'));
    const ask = (at) => new Promise((resolve) => router.stack.find((layer) => layer.route && layer.route.path === at).route.stack.slice(-1)[0].handle({ session: { user: { username: 'x' } } }, { json: resolve }));
    const first = (await ask('/status')).status;
    assert.equal(asked, 0);
    for (const got of [first, (await ask('/overview')).overview, (await ask('/check-now')).status]) {
        assert.deepEqual([got.readiness.level, got.readiness.tablets.online, got.readiness.runAt], ['ready', 3, got.lastRun.at]);
    }
});
// <Jun Kai end>
