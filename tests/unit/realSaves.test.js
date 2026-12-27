// Owner: Role 3, Jun Kai.
// Unit tests for the sentence "Visitors can sign off" while the sign offs of real visitors are not saved
// (backend/features/maintenance/realSaves.js, readiness.js and the words of maintenanceVerdict.js). The new test save after
// such a sign off: maintenanceSaveCheck.test.js.
// Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { read, NEWEST } = require('../../backend/features/maintenance/realSaves');
const { decide, tabletsOf } = require('../../backend/features/maintenance/readiness');
const { tabletsCheck } = require('./helpers/readiness');

globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const mv = vm.runInThisContext(`${fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceVerdict.js'), 'utf8')}\nmaintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });

const MIN = 60000, NOW = Date.parse('2026-12-15T06:00:00Z'); // 2 pm in Singapore
const iso = (ms) => new Date(ms).toISOString();
const SAVED = { outcome: 'saved', feedback_id: 7, save_ms: 30 }, ERROR = { outcome: 'error', feedback_id: null, save_ms: 12 };
const LEFT = { outcome: 'client_gone', feedback_id: null, save_ms: null }, UNSURE = { outcome: 'save_unknown', feedback_id: null, save_ms: 15000 };
// kinds: oldest first, one a minute, the newest one a minute ago. The database gives them newest first
const rowsOf = (kinds) => kinds.map((kind, i) => ({ ...kind, received_at: new Date(NOW - (kinds.length - i) * MIN) })).reverse();
const reading = (kinds, { alone = [], cut = null, now = NOW } = {}) => {
    const asked = [];
    return read({ run: async () => rowsOf(kinds), savedAlone: async (from, to) => { asked.push([from, to]); return { rows: alone, cut }; }, now }).then((got) => ({ got, asked }));
};

test('three newest sign offs in a row without a save count, two do not, and a saved one ends the row', async () => {
    const three = (await reading([SAVED, ERROR, ERROR, ERROR])).got;
    assert.deepEqual(three, { n: 3, unknown: 0, since: iso(NOW - 3 * MIN), last: iso(NOW - MIN), failedAt: NOW - MIN });
    assert.deepEqual((await reading([SAVED, ERROR, ERROR])).got, { n: 0, unknown: 0, since: null, last: null, failedAt: NOW - MIN });
    assert.deepEqual((await reading([ERROR, ERROR, ERROR, SAVED])).got, { n: 0, unknown: 0, since: null, last: null, failedAt: NOW - 2 * MIN });
    assert.deepEqual((await reading([SAVED, SAVED])).got, { n: 0, unknown: 0, since: null, last: null, failedAt: null });
    assert.deepEqual((await reading([])).got, { n: 0, unknown: 0, since: null, last: null, failedAt: null });
    assert.equal((await reading(Array(NEWEST).fill(ERROR))).got.n, NEWEST);
});

test('sign offs whose end nobody saw are counted apart, and a saved feedback without a journey takes the claim back', async () => {
    assert.deepEqual((({ n, unknown }) => [n, unknown])((await reading([SAVED, ERROR, LEFT, UNSURE])).got), [3, 2]);
    const { got, asked } = await reading([ERROR, ERROR, ERROR], { alone: [{ id: 9, t: NOW - MIN }] });
    assert.equal(got.n, 0);
    assert.deepEqual(asked, [[NOW - 3 * MIN - 1000, NOW + 1000]], 'only the stretch of these sign offs is looked at');
    assert.equal((await reading([ERROR, ERROR, ERROR], { cut: NOW - 2 * MIN })).got.n, 0, 'a list that was cut proves nothing');
    assert.deepEqual((await reading([SAVED, SAVED, SAVED])).asked, [], 'nothing is looked up when nothing failed');
});

test('a time in the future means that the clock was set back, so nothing is known', async () => {
    assert.equal((await reading([ERROR, ERROR, ERROR], { now: NOW - 10 * MIN })).got, null);
    assert.notEqual((await reading([ERROR, ERROR, ERROR], { now: NOW - MIN - 30000 })).got, null, 'half a minute is no clock change');
});

const steps = (change) => ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, label: key, state: 'ok', ms: 5, summary: 'fine', detail: key === 'start' ? { open: true, opensAt: null } : null, ...change[key] }));
function answer({ saves = null, open = { open: true }, change = {}, at = NOW - 2 * MIN, tablets = tabletsCheck([20]), more = {} } = {}) {
    const list = steps(change), state = list.some((s) => s.state === 'down') ? 'down' : list.some((s) => s.state === 'warn') ? 'warn' : 'ok';
    const status = { state, note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: iso(NOW + 3 * MIN), lastRun: { at: iso(at), trigger: 'timer', state, steps: list }, ...more };
    return { ...status, readiness: decide({ status, open, tablets, saves, now: NOW }) };
}
const FAILED = { n: 3, unknown: 0, since: iso(NOW - 3 * MIN), last: iso(NOW - MIN), failedAt: NOW - MIN };
const verdict = (o) => mv.verdict(o, { now: NOW, readAt: NOW });

test('the page does not say that visitors can sign off while the newest real ones were not saved', () => {
    const before = verdict(answer()), v = verdict(answer({ saves: FAILED }));
    assert.deepEqual([before.s, before.text], ['ok', 'Visitors can sign off.']);
    assert.deepEqual([v.s, v.pill, v.text, v.dot, v.link, v.mayNot], ['warn', 'Needs a look', 'Visitors may not be able to sign off: the newest 3 were not saved.', 'Sign offs are not saved', 'signoffs', true]);
    assert.match(v.sub, /^The last one came at 1:59 pm\. The test sign off was saved\.$/i);
    const open = verdict(answer({ saves: { ...FAILED, unknown: 1 } }));
    assert.equal(open.text, 'Visitors may not be able to sign off: the newest 3 have no save on record.');
    assert.equal(open.dot, 'No save on record');
    assert.equal(mv.bandAct({ signoffs: true }).act, 'signoffs');
});

test('what stands before and after it: a fault, a mail warning, a closed kiosk, an old run and an answer that could not be read', () => {
    const level = (o) => answer(o).readiness.level;
    assert.equal(level({ saves: FAILED, change: { save: { state: 'down', summary: 'x' } } }), 'fault');
    // email is not needed for a sign off, so its warning must not hide the sign offs that fail
    assert.equal(level({ saves: FAILED, change: { mail: { state: 'warn', summary: 'x' } } }), 'not-saving');
    assert.match(verdict(answer({ saves: FAILED, change: { mail: { state: 'warn', summary: 'x' } } })).text, /the newest 3 were not saved/);
    assert.equal(level({ saves: FAILED, open: { open: false } }), 'closed');
    assert.equal(level({ saves: FAILED, at: NOW + 5 * MIN }), 'unchecked');
    assert.equal(level({ saves: null }), 'ready');
    assert.equal(level({ saves: { n: 0, unknown: 0, since: null, last: null, failedAt: NOW - MIN } }), 'ready', 'one that failed is no fault of the kiosk');
    assert.equal(answer({ saves: FAILED, open: { open: false } }).readiness.saves, null);
    assert.equal(level({ saves: FAILED, more: { state: 'unknown' } }), 'unchecked');
});

test('once a tablet has a name, the phone of a visitor does not count as a tablet', () => {
    const check = (list) => ({ detail: { onlineWindowSeconds: 180, devices: list.map(([name, age]) => ({ device_id: 'x', name, seconds_ago: age })) } });
    const state = (list) => { const t = tabletsOf(check(list), NOW); return [t.state, t.online]; };
    assert.deepEqual(state([[null, 20], [null, 30]]), ['online', 2], 'without any name every device counts, as before');
    assert.deepEqual(state([['Lobby', 20], [null, 30]]), ['online', 1]);
    assert.deepEqual(state([['Lobby', 3600], [null, 30]]), ['other', 0]);
    assert.deepEqual(state([['Lobby', 3600], [null, 7200]]), ['stopped', 0]);
    assert.deepEqual(state([['Lobby', 3600], [null, null]]), ['stopped', 0], 'a device without a time is no tablet that reports');
    const o = answer({ tablets: check([['Lobby', 3600], [null, 30]]) }), v = verdict(o);
    assert.equal(o.readiness.level, 'passed');
    assert.match(v.sub, /^Only a device without a name is reporting\./);
    assert.equal(o.readiness.tablets.gone, false, 'a tablet that nobody named yet looks the same, so nothing is called missing');
});
// <Jun Kai end>
