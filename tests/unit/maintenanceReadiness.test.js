// Owner: Role 3, Jun Kai.
// Unit tests for what the Maintenance page may claim (backend/features/maintenance/readiness.js), together with the words
// the page makes of each code (maintenanceVerdict.js). Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { decide, tabletsOf, hoursOf } = require('../../backend/features/maintenance/readiness');
const { tabletsCheck, SAVES } = require('./helpers/readiness');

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
// the first of the five steps at the top of the page: its colour, its short words and the sentence behind it
const startCard = (o) => { const c = mv.cards(o, { now: NOW })[0]; return [c.s, c.text, c.title]; };
const answer = (status, { tablets = tabletsCheck([20]), open = { open: true }, hours = null, saves = SAVES, now = NOW } = {}) => ({ ...status, readiness: decide({ status, open, hours, tablets, saves, now }) });

const TABLETS = {
    online: tabletsCheck([20, 40, 7200]), gap9: tabletsCheck([540]), gap11: tabletsCheck([660, 90000]),
    today0: tabletsCheck([20 * 3600]), never: tabletsCheck([]), unknown: null
};
// Operating Hours that opened the kiosk 5 hours ago, or none that say when it is open
const HOURS = { open: { since: NOW - 5 * H }, none: null };
const PATHS = {
    passed: {}, mailUnknown: { mail: { state: 'unknown', summary: 'Mail is not set up' } }, mailOld: { mail: { state: 'unknown', summary: 'Not checked recently' } },
    dbUnknown: { db: { state: 'unknown', summary: 'odd' } }, saveSkipped: { save: { state: 'skipped', summary: 'Not checked: needs the database' } },
    warn: { mail: { state: 'warn', summary: 'Not ready' } }, down: { questions: { state: 'down', summary: 'No answer' } }
};
const LEVELS = { online: 'ready', gap9: 'passed', gap11: 'quiet', today0: 'passed', never: 'passed', unknown: 'passed' };
const PASSED = ['passed', 'mailUnknown', 'mailOld'], NONE = ['dbUnknown', 'saveSkipped'];

test('every mix of steps, tablets and opening state gives the level it proves, and words that claim no more', () => {
    let count = 0;
    for (const [steps, change] of Object.entries(PATHS)) for (const [name, tablets] of Object.entries(TABLETS)) for (const open of [true, false]) for (const [set, hours] of Object.entries(HOURS)) {
        const o = answer(statusOf(change), { tablets, hours, open: open ? { open } : { open, opensAt: iso(NOW + H) } }), v = mv.verdict(o, { now: NOW, readAt: NOW }), at = `${steps} ${name} open=${open} hours=${set}`;
        const gone = name === 'gap11' || (name === 'today0' && !!hours);
        const level = steps === 'down' ? 'fault' : steps === 'warn' ? 'attention' : !open ? 'closed' : NONE.includes(steps) ? 'incomplete' : gone ? 'quiet' : LEVELS[name];
        assert.equal(o.readiness.level, level, at);
        const all = [v.text, v.sub, v.dot, v.pill].join(' ');
        // a mail login that fails does not stop a sign off, so the same proof still counts there
        assert.equal(/Visitors can sign off/.test(all), level === 'ready' || (steps === 'warn' && name === 'online' && open), at);
        assert.equal(/^Visitors (can|may)|^The sign off checks passed|^It is not known if visitors can sign off|^The kiosk is closed/.test(v.text), true, `${v.text}: ${at}`);
        assert.equal(v.s === 'ok', ['ready', 'passed'].includes(level), at);
        assert.equal(v.s === 'warn', level === 'attention' || (['quiet', 'incomplete'].includes(level) && gone && !!hours), at);
        assert.equal(v.s === 'meant', level === 'closed', at);
        if (level === 'incomplete') assert.doesNotMatch(all, /pass/i, at);
        assert.equal(/\d tablets? (is|are) online/.test(all), name === 'online' && ['ready', 'incomplete'].includes(level), at);
        assert.equal(/(Email could not be checked|Mail is not set up)[.,]/.test(all), ['mailUnknown', 'mailOld'].includes(steps) && open, at);
        assert.equal(v.link === 'tablets', open && gone && (PASSED.includes(steps) || NONE.includes(steps)), at);
        assert.doesNotMatch(all, /undefined|NaN|null|Invalid|broken/, at);
        count += 1;
    }
    assert.equal(count, 7 * 6 * 2 * 2);
});

test('the lines staff read, word for word', () => {
    const said = (change, name, hours = null) => { const v = mv.verdict(answer(statusOf(change), { tablets: TABLETS[name], hours }), { now: NOW }); return [v.text, v.sub.replace(/ Checked 2 min ago(, next check in 3 minutes)?\.$/, ''), v.dot]; };
    const last = clock(NOW - 660000);
    assert.deepEqual(said({}, 'online'), ['Visitors can sign off.', '2 tablets are online.', 'Visitors can sign off']);
    assert.deepEqual(said(PATHS.mailOld, 'online'), ['Visitors can sign off.', '2 tablets are online. Email could not be checked.', 'Visitors can sign off']);
    assert.doesNotMatch(said({}, 'gap11')[1] + mv.verdict(answer(statusOf(), { tablets: TABLETS.gap11 }), { now: NOW }).sub, /Checked/, 'the band has room for the link');
    // the check called no tablet online (3 minutes), and a gap this short is no warning
    assert.deepEqual(said({}, 'gap9'), ['The sign off checks passed.', `A tablet last reported at ${clock(NOW - 540000)}.`, 'Checks passed']);
    assert.deepEqual(said({}, 'gap11'), ['The sign off checks passed, but no tablet is reporting.', `The last one reported at ${last}.`, 'No tablet is reporting']);
    assert.equal(mv.verdict(answer(statusOf(), { tablets: TABLETS.gap11 }), { now: NOW }).gaps[0], `The last tablet reported at ${last}.`, 'beside a sentence that names no tablet');
    assert.deepEqual(said(PATHS.mailUnknown, 'gap11')[1], `The last one reported at ${last}. Mail is not set up.`);
    assert.deepEqual(said(PATHS.mailUnknown, 'gap11', HOURS.open), [`Visitors may not be able to sign off: no tablet is reporting.`, `The last one reported at ${last}. Mail is not set up, the rest passed.`, 'No tablet is reporting']);
    assert.equal(said({ ...PATHS.dbUnknown, ...PATHS.mailOld }, 'online')[1], 'The database and email could not be checked. 2 tablets are online.');
    for (const name of ['today0', 'never']) assert.deepEqual(said({}, name), ['The sign off checks passed.', 'No tablet has reported today.', 'Checks passed']);
    // with Operating Hours that say open, a day without a report is a warning too
    assert.deepEqual(said({}, 'today0', HOURS.open), ['Visitors may not be able to sign off: no tablet is reporting.', 'None has reported today. The checks on the server passed.', 'No tablet is reporting']);
    const tone = (name, hours) => { const v = mv.verdict(answer(statusOf(), { tablets: TABLETS[name], hours }), { now: NOW }); return [v.s, v.pill, v.icon]; };
    assert.deepEqual([tone('gap11', HOURS.open), tone('today0', HOURS.open), tone('gap11', null)], [['warn', 'Needs a look', 'alert'], ['warn', 'Needs a look', 'alert'], ['off', 'No tablet', 'clock']]);
    assert.deepEqual(said({}, 'unknown'), ['The sign off checks passed.', 'Checked 2 min ago, next check in 3 minutes.', 'Checks passed']);
    // two lines of the band hold about 96 characters
    for (const change of Object.values(PATHS).slice(0, 4)) for (const name of Object.keys(TABLETS)) for (const alarms of ['on', 'detection-off']) for (const hours of Object.values(HOURS)) {
        const { sub, link } = mv.verdict(answer(statusOf(change, { alarms }), { tablets: TABLETS[name], hours }), { now: NOW });
        assert.ok(sub.length + (link ? ' View tablets'.length : 0) <= 96, `${sub.length}: ${sub}`);
        assert.equal(sub.includes('Fault alarms are off.'), alarms !== 'on');
    }
    assert.deepEqual(said({ ...PATHS.dbUnknown, ...PATHS.saveSkipped, ...PATHS.mailUnknown }, 'gap11'), ['It is not known if visitors can sign off: some checks gave no answer.', 'The database and saving a sign off could not be checked. No tablet is reporting. Mail is not set up.', 'Some checks gave no answer']);
    assert.equal(mv.verdict(answer(statusOf(), { tablets: tabletsCheck([5]) }), { now: NOW }).sub.startsWith('1 tablet is online.'), true);
});

test('the tablets: the edges of 10 minutes, the day in Singapore and a clock that was set back', () => {
    const state = (ages, now = NOW, window) => tabletsOf(tabletsCheck(ages, window), now).state;
    assert.deepEqual([state([599]), state([600]), state([601])], ['online', 'stopped', 'stopped']);
    // staff can let a tablet count as online for up to 30 minutes: the Tablets list says online then, and so does this
    assert.deepEqual([state([1500], NOW, 1800), state([1801], NOW, 1800)], ['online', 'stopped']);
    // midnight in Singapore is 16:00 UTC
    const midnight = Date.parse('2026-12-05T16:00:00Z');
    assert.equal(state([15 * 60], midnight - MIN), 'stopped');
    assert.equal(state([15 * 60], midnight + 10 * MIN), 'none-today');
    assert.equal(state([15 * 60], midnight + 20 * MIN), 'stopped');
    assert.equal(state([5 * 60], midnight + MIN), 'online', 'a short gap over midnight');
    // a report from after this PC's time or without an age is no proof of a tablet, and no proof that there is none
    for (const age of [-61, null, undefined, '']) {
        assert.equal(state([age]), 'unknown', String(age));
        assert.equal(state([age, 7200]), 'unknown', String(age));
        assert.equal(tabletsOf(tabletsCheck([age, 20]), NOW).online, 1, String(age));
    }
    // what checks.js answers when the heartbeats could not be read: an empty list, but not "no tablet"
    for (const detail of [{ devices: [], error: 'x' }, { devices: [] }, null]) assert.equal(tabletsOf({ key: 'tablets', status: 'unknown', detail }, NOW).state, 'unknown');
    assert.equal(tabletsOf(null, NOW).state, 'unknown', 'the database did not answer in time');
    assert.equal(tabletsOf(tabletsCheck([660]), NOW).lastAt, iso(NOW - 11 * MIN));
    assert.equal(tabletsOf(tabletsCheck([-30]), NOW).lastAt, iso(NOW), 'never later than now');
    assert.deepEqual(tabletsOf(tabletsCheck([]), NOW), { state: 'never', online: 0, lastAt: null });
});

test('a missing tablet is a warning only while Operating Hours say open: half an hour after the opening, or 10 minutes after a report since then', () => {
    const opened = NOW - 5 * H; // 9 am
    // now: minutes after the opening. last: the last report, in minutes after the opening too
    const seen = (minutes, last, hours = { since: opened }) => {
        const now = opened + minutes * MIN, ages = last === null ? [] : [(minutes - last) * 60];
        const { level, tablets } = answer(statusOf({}, { at: now - MIN, now }), { tablets: tabletsCheck(ages), hours, now }).readiness;
        return `${level} ${tablets.gone && tablets.expected ? 'warning' : tablets.gone ? 'told' : '-'}`;
    };
    const YESTERDAY = -15 * 60;
    assert.deepEqual([seen(5, -120), seen(29.9, -120), seen(30, -120)], ['quiet told', 'quiet told', 'quiet warning'], 'switched on early, then off');
    assert.deepEqual([seen(29.9, YESTERDAY), seen(30, YESTERDAY)], ['passed -', 'quiet warning'], 'nobody switched one on yet');
    assert.deepEqual([seen(11.9, 2), seen(12, 2), seen(10, 0)], ['passed -', 'quiet warning', 'quiet warning'], 'it was on, and stopped');
    assert.deepEqual([seen(300, null), seen(300, 299.5)], ['passed -', 'ready -'], 'a kiosk that never had a tablet misses none');
    assert.deepEqual([seen(1, YESTERDAY, { since: opened - 24 * H }), seen(1, -20, { since: opened - 24 * H })], ['quiet warning', 'quiet warning'], 'open for longer than a day');
    assert.deepEqual([seen(300, 200, null), seen(300, YESTERDAY, null)], ['quiet told', 'passed -'], 'no hours are set');
});

test('the opening that counts is the last one of the past day, and hours that say closed or decide nothing give none', () => {
    const at = (hour, minute = 0, date = 5) => new Date(2026, 11, date, hour, minute).getTime();
    const policy = (id, start_time, end_time, more) => ({ id, schedule_name: `P${id}`, action: 'active', schedule_type: 'daily', start_time, end_time, is_active: true, ...more });
    const day = [policy(1, '09:00', '18:00')], lunch = [policy(1, '09:00', '12:00'), policy(2, '13:00', '18:00')];
    assert.equal(hoursOf(null, at(14)), null);
    assert.deepEqual([hoursOf(day, at(14)), hoursOf(day, at(8)), hoursOf(day, at(20))], [{ since: at(9), opened: true }, null, null]);
    assert.deepEqual([hoursOf(lunch, at(11)), hoursOf(lunch, at(12, 30)), hoursOf(lunch, at(13, 5))], [{ since: at(9), opened: true }, null, { since: at(13), opened: true }]);
    assert.deepEqual(hoursOf([policy(1, '00:00', '12:00'), policy(2, '12:00', '00:00')], at(14)), { since: at(14, 0, 4), opened: false }, 'open day and night: since a day ago at least');
});

test('the strongest line needs all of it: the kiosk known to be open, no open fault and a run that is not from the future', () => {
    const level = (status, more) => answer(status, more).readiness.level;
    assert.equal(level(statusOf()), 'ready');
    for (const open of [null, {}, { open: null }]) assert.equal(level(statusOf(), { open }), 'passed', JSON.stringify(open));
    assert.equal(level(statusOf({}, { faults: [{ step: 'start' }] })), 'passed');
    assert.equal(level(statusOf({}, { faults: [{ step: 'start', quiet: true }] })), 'ready');
    assert.equal(level(statusOf({}, { at: NOW + MIN })), 'ready');
    const back = answer(statusOf({}, { at: NOW + H }));
    assert.deepEqual([back.readiness.level, mv.verdict(back, { now: NOW }).s, mv.verdict(back, { now: NOW }).text], ['unchecked', 'off', 'It is not known if visitors can sign off: the clock of the server PC was set back.']);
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
    // the first step says how the kiosk is now, not how the run found it
    assert.deepEqual(startCard(o), ['closed', 'Closed now', 'The kiosk is closed by Operating Hours.']);
    assert.deepEqual([closed.text, mv.closedText(o)], ['The kiosk is closed by Operating Hours.', 'The kiosk is closed by Operating Hours.']);
    // Close kiosk: no opening time, and what opens it again
    const byAdmin = mv.verdict(answer(statusOf(), { open: { open: false, opensAt: null, byAdmin: true } }), { now: NOW });
    assert.deepEqual([byAdmin.s, byAdmin.text, byAdmin.sub], ['meant', 'The kiosk is closed by an admin.', 'Visitors see the closed screen. Start kiosk on Operating Hours opens it. Checked 2 min ago.']);
    assert.ok(byAdmin.sub.length <= 96);
    const run = answer(statusOf({ start: { detail: { open: false, opensAt: null, byAdmin: true } } }), { open: { open: false, byAdmin: true } });
    assert.equal(mv.chips(run, NOW).find((c) => c.key === 'start').b, 'Closed by an admin');
    assert.match(mv.nodes(run, [], NOW).kiosk.title, /^Closed by an admin/);
    assert.deepEqual(startCard(run), ['closed', 'Closed now', 'The kiosk is closed by an admin.']);
    assert.equal(answer(statusOf(), { open: { open: true, byAdmin: true } }).readiness.byAdmin, false);
    assert.deepEqual(startCard(answer(statusOf(closedRun), { open: { open: false } })), ['closed', 'Closed now', 'The kiosk is closed by Operating Hours.']);
    assert.equal(startCard(answer(statusOf(closedRun)))[0], 'ok', 'it opened after the run');
});

test('the page claims nothing from codes of another run, from no codes and from an answer that is too old', () => {
    const o = answer(statusOf()), v = (change, opts) => mv.verdict({ ...o, ...change }, { now: NOW, ...opts });
    assert.equal(v({}).s, 'ok');
    for (const change of [{ readiness: undefined }, { readiness: { ...o.readiness, runAt: iso(NOW - H) } }]) assert.deepEqual([v(change).s, v(change).text], ['off', 'It is not known if visitors can sign off: the last check gave no clear result.']);
    assert.equal(v({}, { readAt: NOW - 3 * MIN }).s, 'ok');
    for (const readAt of [NOW - 3 * MIN - 1, NOW + 3 * MIN + 1]) assert.deepEqual([v({}, { readAt }).s, v({}, { readAt }).text], ['off', `It is not known if visitors can sign off now: the last answer of the server is from ${clock(readAt)}.`]);
    // an old answer cannot say that an incident is still open either
    assert.equal(v({ kioskDown: { id: 7 } }, { readAt: NOW - H }).s, 'off');
});

test('a kiosk server that does not answer is still named while no tablet reports, and then no visitor is promised a sign off', () => {
    const o = { ...answer(statusOf(), { tablets: TABLETS.gap11 }), kioskServer: { answers: false, open: true, checkedAt: iso(NOW - 4 * MIN), stale: false } };
    const v = mv.verdict(o, { now: NOW });
    assert.deepEqual([v.text, v.sub], ['The sign off checks passed, but the kiosk server is not answering.', 'No tablet is reporting. No incident is open for it. Checked 4 min ago.']);
    const down = mv.verdict({ ...o, kioskDown: { id: 7 } }, { now: NOW });
    assert.equal(down.text, 'The sign off checks passed, but the kiosk server does not answer.');
    assert.match(down.sub, /^No tablet is reporting\. The wall screen/);
});

test('the status, the overview and Check now each read the tablets for their own answer, and wait no longer than 1.5 s for them', async (t) => {
    // "700 s ago" is yesterday just after midnight, so the clock stands still at 2 pm. The timers stay real.
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
    const file = (name) => require.resolve(path.join('..', '..', 'backend', 'features', name));
    const stub = (name, exports) => { require.cache[file(name)] = { id: file(name), filename: file(name), loaded: true, exports }; };
    let asked = 0, devices = () => tabletsCheck([20, 30, 40]);
    const none = (sql, params, done) => done(new Error('no database in this test'));
    stub('../core/db', { all: none, get: none, run: none, sidePool: () => ({ query: none }) });
    stub('aiops/engine', { quiet: () => ({}), store: { list: async () => [] } });
    const status = () => statusOf({}, { at: Date.now() - MIN });
    stub('maintenance/runner', { status, overview: status, isStarted: () => true, runNow: async () => status().lastRun, endedFaults: () => [] });
    stub('health/checks', { checkTablets: async () => { asked += 1; return devices(); } });
    let list = null, saves = SAVES;
    const faults = [];
    stub('maintenance/realSaves', { now: async (ended) => { faults.push(ended); return saves; } });
    stub('serverControl/openState', { current: () => ({ open: true }), policiesInForce: () => { if (list === 'broken') throw new Error('no file'); return list; } });
    delete require.cache[file('maintenance/routes')];
    const router = require(file('maintenance/routes'));
    const ask = (at) => new Promise((resolve) => router.stack.find((layer) => layer.route && layer.route.path === at).route.stack.slice(-1)[0].handle({ session: { user: { username: 'x' } } }, { json: resolve }));
    const all = async () => [(await ask('/status')).status, (await ask('/overview')).overview, (await ask('/check-now')).status];
    for (const got of await all()) assert.deepEqual([got.readiness.level, got.readiness.tablets.online, got.readiness.runAt], ['ready', 3, got.lastRun.at]);
    assert.equal(asked, 3);
    // real sign offs that are not saved: none of the three answers says that visitors can sign off
    saves = { state: 'unsaved', n: 3, unknown: 0, warns: true, first: iso(NOW - 3 * MIN), last: iso(NOW - MIN), failedAt: NOW - MIN };
    for (const got of await all()) assert.deepEqual([got.readiness.level, got.readiness.saves.n], ['not-saving', 3]);
    assert.ok(faults.length && faults.every(Array.isArray), 'the faults that the check itself found go along');
    saves = SAVES;
    // the tablets went away since the last answer: no answer after that promises a sign off
    devices = () => tabletsCheck([200, 700]);
    for (const got of await all()) assert.deepEqual([got.readiness.level, got.readiness.tablets.online], ['passed', 0]);
    // hours that say open since longer than a day
    list = [{ id: 1, schedule_name: 'A', action: 'active', schedule_type: 'daily', start_time: '00:00', end_time: '12:00', is_active: true }, { id: 2, schedule_name: 'B', action: 'active', schedule_type: 'daily', start_time: '12:00', end_time: '00:00', is_active: true }];
    devices = () => tabletsCheck([700]);
    for (const got of await all()) assert.deepEqual([got.readiness.level, got.readiness.tablets.expected], ['quiet', true]);
    list = 'broken';
    assert.deepEqual([(await ask('/status')).status.readiness.level, (await ask('/status')).status.readiness.tablets.expected], ['quiet', false]);
    // the database hangs: the answer comes, and claims only what the run proved
    devices = () => new Promise(() => {});
    const from = performance.now(), stuck = (await ask('/status')).status.readiness;
    assert.deepEqual([stuck.level, stuck.tablets.state], ['passed', 'unknown']);
    assert.ok(performance.now() - from < 2500, `${performance.now() - from} ms`);
});
// <Jun Kai end>
