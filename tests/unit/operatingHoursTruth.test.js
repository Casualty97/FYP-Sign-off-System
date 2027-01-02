// Owner: Role 3, Jun Kai.
// Operating Hours never surprises an admin: a change made on an older list is refused with who was faster, the page shows
// one state at a time, a switch says what it does to the kiosk now, and the calendar claims nothing about past days. The
// real routes on a temp folder and the real page code on a small stand in for the browser, two admins at a time.
// Nothing here can start, stop or hibernate anything. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const childProcess = require('child_process');

process.env.TZ = 'Asia/Singapore';
const touched = [];
for (const name of ['exec', 'spawn', 'execFile', 'fork', 'execSync', 'spawnSync', 'execFileSync']) childProcess[name] = (...args) => { touched.push(`${name} ${args[0]}`); throw new Error('a test started a program'); };
require('http').get = (url) => { touched.push(`get ${url}`); throw new Error('a test asked the network'); };

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hours-truth-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });
process.env.KIOSK_AUTOMATION = 'on';
delete process.env.SCHEDULE_CONFIG_PATH;
delete process.env.POLICY_CHANGES_PATH;
const none = (sql, params, done) => { const back = typeof params === 'function' ? params : done; if (back) back(null, []); };
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { all: none, get: none, run: none, query: none, pool: { query: none, promise: () => ({ query: async () => [[]] }), on() {} }, sidePool: () => ({ promise: () => ({ query: async () => [[]] }) }), onNewPool() {}, withTransaction: async () => {} } };

const settingsFile = require('../../backend/core/settingsFile');
const control = require('../../backend/features/serverControl/control');
const openState = require('../../backend/features/serverControl/openState');

control.resolveKioskStatus = (done) => done({ running: true, status: 'stand-in' });
control.startKiosk = (done) => done({ success: true, message: 'started' });
const hibernated = [];
control.hibernateNow = (why) => { hibernated.push(why); };
const adminRoutes = require('../../backend/features/admin/routes'); // after the stand ins, it takes some of them by name
for (const level of ['log', 'info', 'warn', 'error', 'debug']) console[level] = () => {};

const POLICIES = 'kiosk-schedules.json', MODE = 'server-control-mode.json', HISTORY = 'server-automation.json', CHANGES = 'policy-changes.json';
const copy = (value) => JSON.parse(JSON.stringify(value));
const policy = (id, name, over = {}) => ({ id, schedule_name: name, action: 'active', schedule_type: 'daily', start_time: '08:00', end_time: '18:00', is_active: true, color: null, ...over });
const DAY = policy(1, 'Day'), LATE = policy(2, 'Late', { start_time: '20:00', end_time: '21:00' }), SHUT = policy(3, 'Shut', { action: 'stop', schedule_type: 'specific_date', specific_date: '2026-12-31', start_time: '00:00', end_time: '00:00', all_day: true });
const put = (name, value) => fs.writeFileSync(at(name), typeof value === 'string' ? value : JSON.stringify(value));
const data = (name) => JSON.parse(fs.readFileSync(at(name), 'utf8'));
const saved = (id) => data(POLICIES).schedules.find((p) => p.id === id);
const history = () => control.readAutomation().events.map((e) => `${e.type}: ${e.detail}`);
const moment = (day, hour, minute = 0) => new Date(2026, 11, day, hour, minute);
// what the server has in memory of a file is gone, like after a restart
const forget = (name) => Object.assign(settingsFile.open(name).entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false });
// Monday 28 Dec 2026, 10:00 in Singapore, unless the test needs another moment
function scene(t, { list = [DAY, LATE], mode = 'auto', closed = null, now = moment(28, 10) } = {}) {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ['Date'], now });
    for (const file of fs.readdirSync(DIR)) fs.rmSync(at(file), { recursive: true, force: true });
    [POLICIES, MODE, HISTORY].forEach(forget);
    put(POLICIES, { schedules: list });
    put(MODE, { mode, updated_by: 'boss', ...(closed ? { kioskClosed: closed } : {}) });
    openState.reset();
}
let later = null; // a list here holds back what the server does once an answer is out
function send(method, url, body, who = 'Ann', query = {}) {
    return new Promise((resolve, reject) => {
        const finished = [];
        const req = { method, url, originalUrl: url, body, query, headers: { 'user-agent': 'unit test' }, ip: '127.0.0.1', connection: {}, sessionID: who, session: { user: { id: 1, username: who, role: 'system_admin' } }, get() { return undefined; } };
        const res = {
            statusCode: 200, headersSent: false, set() { return res; }, setHeader() {}, getHeader() {}, on(kind, done) { if (kind === 'finish') finished.push(done); return res; },
            status(code) { res.statusCode = code; return res; },
            json(value) { if (later) later.push(...finished); else finished.forEach((done) => done()); resolve({ status: res.statusCode, body: copy(value) }); return res; }
        };
        adminRoutes.handle(req, res, (error) => reject(error || new Error(`no route for ${method} ${url}`)));
    });
}
// the minute check of a server that has just started
const start = () => { const file = require.resolve('../../backend/features/serverControl/scheduler'); delete require.cache[file]; return require(file); };
const P = '/server-schedules';
const read = async () => (await send('GET', P)).body;
const keyOf = (list, id) => list.schedules.find((p) => p.id === id).key;
const OLD_PAGE = 'This page is older than the last update of the kiosk, so nothing was changed. Load it again (F5), then make the change once more.';

test('an edit made on an older policy is refused with who changed it and when, and the newer hours stay', async (t) => {
    scene(t);
    const a = await read();
    const { schedules: [mine] } = a;
    // Bob is faster, in the same second: no date can tell the two states apart
    assert.equal((await send('PUT', `${P}/1`, { ...mine, end_time: '16:30', seen: keyOf(a, 1) }, 'Bob')).status, 200);
    const late = await send('PUT', `${P}/1`, { ...mine, color: 'rose', seen: keyOf(a, 1) });
    assert.deepEqual([late.status, late.body.error, late.body.changed, late.body.policy.end_time, late.body.policy.key], [409, 'Bob changed "Day" at 10:00 am, after this page had read it.', true, '16:30', keyOf(await read(), 1)]);
    assert.deepEqual([saved(1).end_time, saved(1).color], ['16:30', null]);
    assert.equal((await send('PUT', `${P}/1`, { ...late.body.policy, color: 'rose', seen: late.body.policy.key })).status, 200);
    assert.deepEqual([saved(1).end_time, saved(1).color], ['16:30', 'rose']);
    // a form from before "Disable all" does not switch its policy on again
    const form = (await read()).schedules[0];
    await send('POST', `${P}/disable-all`, { seen: (await read()).key }, 'Bob');
    const on = await send('PUT', `${P}/1`, { ...form, color: 'teal', seen: form.key });
    assert.deepEqual([on.status, on.body.error, saved(1).is_active, saved(1).color], [409, 'Bob changed "Day" at 10:00 am, after this page had read it.', false, 'rose']);
    await send('POST', `${P}/enable-all`, { seen: (await read()).key }, 'Ann');
    t.mock.timers.setTime(moment(29, 9).getTime());
    assert.equal((await send('PUT', `${P}/1`, { ...mine, seen: keyOf(a, 1) })).body.error, 'Ann changed "Day" on 28 Dec at 10:00 am, after this page had read it.');
});

test('a policy that is the same again, or a change of another policy, is no reason to refuse', async (t) => {
    scene(t);
    const a = await read();
    for (const end_time of ['16:30', '18:00']) {
        const now = await read();
        assert.equal((await send('PUT', `${P}/1`, { ...now.schedules[0], end_time, seen: keyOf(now, 1) }, 'Bob')).status, 200);
    }
    assert.equal((await send('PUT', `${P}/2/toggle`, { is_active: false, seen: keyOf(a, 2) }, 'Bob')).status, 200);
    assert.equal(keyOf(await read(), 1), keyOf(a, 1), 'the date of a save is no part of the state');
    for (const other of [{ action: 'stop' }, { is_active: false }, { schedule_name: 'Dag' }, { days_of_week: '2', schedule_type: 'weekly' }]) {
        put(POLICIES, { schedules: [{ ...DAY, ...other }, LATE] });
        assert.notEqual(keyOf(await read(), 1), keyOf(a, 1), `another state: ${JSON.stringify(other)}`);
    }
    // a policy written in an older way or by hand, saved from the form without a change: it says the same as before
    for (const old of [{}, { color: 'pink' }, { start_time: '8:00', schedule_name: 'Day  one' }, { schedule_type: 'weekly', days_of_week: [4, 3, 2] }, { start_time: '00:00', end_time: '00:00' }]) {
        put(POLICIES, { schedules: [{ ...DAY, ...old }, LATE] });
        const was = await read();
        assert.equal((await send('PUT', `${P}/1`, { ...was.schedules[0], color: 'green', all_day: old.end_time === '00:00', seen: keyOf(was, 1) }, 'Bob')).status, 200);
        assert.equal(keyOf(await read(), 1), keyOf(was, 1), JSON.stringify(old));
    }
    put(POLICIES, { schedules: [DAY, LATE] });
    assert.equal((await send('PUT', `${P}/1`, { ...a.schedules[0], color: 'rose', seen: keyOf(a, 1) })).status, 200);
});

test('switch, delete, all on, all off, a drag and the default order are refused on an older list too', async (t) => {
    const whole = {
        'enable all': ['POST', `${P}/enable-all`, {}], 'disable all': ['POST', `${P}/disable-all`, {}],
        'a drag': ['POST', `${P}/reorder`, { ids: [1, 3, 2] }], 'default order': ['POST', `${P}/reorder`, { order: 'default' }]
    };
    const one = { 'a switch': ['PUT', `${P}/1/toggle`, { is_active: false }], 'a delete': ['DELETE', `${P}/1`, {}] };
    const list = [DAY, LATE, SHUT];
    for (const [kind, [method, url, body]] of Object.entries({ ...whole, ...one })) {
        scene(t, { list });
        const a = await read();
        const seen = one[kind] ? keyOf(a, 1) : a.key;
        await send('PUT', `${P}/1`, { ...a.schedules[0], end_time: '16:30', seen: keyOf(a, 1) }, 'Bob');
        const before = copy(data(POLICIES).schedules);
        const no = await send(method, url, { ...body, seen });
        assert.deepEqual([no.status, no.body.error, no.body.changed], [409, one[kind] ? 'Bob changed "Day" at 10:00 am, after this page had read it.' : 'The list was changed after this page had read it: Bob edited "Day" at 10:00 am.', true], kind);
        assert.deepEqual(data(POLICIES).schedules, before, `${kind}: nothing was written`);
        const now = await read();
        assert.equal((await send(method, url, { ...body, seen: one[kind] ? keyOf(now, 1) : now.key })).status, 200, `${kind}, on the newer list`);
    }
    // the same ids in another order: the first drag is not taken back by the second one
    scene(t, { list });
    const { key } = await read();
    assert.equal((await send('POST', `${P}/reorder`, { ids: [3, 1, 2], seen: key }, 'Bob')).status, 200);
    const second = await send('POST', `${P}/reorder`, { ids: [2, 1, 3], seen: key });
    assert.deepEqual([second.status, second.body.error, data(POLICIES).schedules.map((p) => p.id)], [409, 'The list was changed after this page had read it: Bob changed the order at 10:00 am.', [3, 1, 2]]);
});

test('a policy that was deleted meanwhile says who deleted it, and several changes are all named', async (t) => {
    scene(t, { list: [DAY, LATE, SHUT] });
    const a = await read();
    await send('DELETE', `${P}/1`, { seen: keyOf(a, 1) }, 'Bob');
    for (const [method, url, body] of [['PUT', `${P}/1`, a.schedules[0]], ['PUT', `${P}/1/toggle`, { is_active: false }], ['DELETE', `${P}/1`, {}]]) {
        const { status, body: answer } = await send(method, url, { ...body, seen: keyOf(a, 1) });
        assert.deepEqual([status, answer.error, answer.gone], [404, 'Bob deleted "Day" at 10:00 am.', true], `${method} ${url}`);
    }
    for (const seen of [undefined, null]) assert.equal((await send('DELETE', `${P}/77`, { seen })).body.error, 'This policy is not in the list any more.');
    await send('PUT', `${P}/2/toggle`, { is_active: false, seen: keyOf(a, 2) }, 'Cy');
    assert.equal((await send('POST', `${P}/enable-all`, { seen: a.key })).body.error, 'The list was changed after this page had read it: Bob deleted "Day" at 10:00 am, Cy switched off "Late" at 10:00 am.');
    for (const end_time of ['19:00', '20:00', '21:00']) { const now = await read(); await send('PUT', `${P}/3`, { ...now.schedules[1], schedule_name: `Shut ${end_time}`, seen: keyOf(now, 3) }, 'Cy'); }
    assert.equal((await send('POST', `${P}/enable-all`, { seen: a.key })).body.error, 'The list was changed after this page had read it: Cy edited "Shut 19:00" at 10:00 am, Cy edited "Shut 20:00" at 10:00 am, Cy edited "Shut 21:00" at 10:00 am, and 2 more before that.');
    // put back with Undo: the one who did that changed nothing in it
    const { id } = data(CHANGES).changes.find((c) => c.who === 'Bob');
    scene(t, { list: [DAY] });
    await send('DELETE', `${P}/1`, { seen: keyOf(a, 1) }, 'Bob');
    assert.ok(id && require('../../backend/features/serverControl/policyChanges').undo(data(CHANGES).changes[0].id, 'Dee').status === 200);
    assert.equal((await send('PUT', `${P}/1`, { ...DAY, seen: 'older' })).body.error, 'Dee put "Day" back at 10:00 am, after this page had read it.');
});

test('who changed it is only said when it is known for sure', async (t) => {
    scene(t);
    const a = await read();
    await send('PUT', `${P}/1`, { ...a.schedules[0], end_time: '16:30', seen: keyOf(a, 1) }, 'Bob');
    // a change after Bob's that nobody wrote down, for example by hand in the file
    const list = data(POLICIES).schedules;
    list[0].end_time = '15:00';
    put(POLICIES, { schedules: list });
    const tries = async () => [(await send('PUT', `${P}/1`, { ...a.schedules[0], seen: keyOf(a, 1) })).body.error, (await send('POST', `${P}/enable-all`, { seen: a.key })).body.error];
    const unknown = ['"Day" was changed after this page had read it. Who changed it is not known.', 'The list was changed after this page had read it. Who changed it is not known.'];
    assert.deepEqual(await tries(), unknown);
    for (const broken of ['{"cut', { changes: [{ id: 1 }, { id: 2, before: null, after: [null] }] }, { changes: [{ at: moment(28, 9).toISOString(), before: [DAY], after: list }] }, { changes: [{ who: 'Bob', at: 'no date', before: [DAY], after: list }] }]) {
        put(CHANGES, broken);
        assert.deepEqual(await tries(), unknown);
    }
    // an id that is text, written by hand: the policy is there, and nothing is changed or called deleted
    put(POLICIES, { schedules: [{ ...DAY, id: '1' }, LATE] });
    const text = keyOf(await read(), '1');
    for (const [method, url] of [['PUT', `${P}/1`], ['PUT', `${P}/1/toggle`], ['DELETE', `${P}/1`]]) assert.match((await send(method, url, { ...DAY, seen: text })).body.error, /^(Policy|Schedule) not found$/);
    put(POLICIES, { schedules: [LATE] });
    assert.equal((await send('PUT', `${P}/1`, { ...a.schedules[0], seen: keyOf(a, 1) })).body.error, 'This policy is not in the list any more.');
    // by hand first, then by Dan: his change alone does not lead from the list of the page to the list of now
    scene(t, { list: [{ ...DAY, end_time: '15:00' }, LATE] });
    const byHand = await read();
    await send('PUT', `${P}/2/toggle`, { is_active: false, seen: keyOf(byHand, 2) }, 'Dan');
    assert.equal((await send('POST', `${P}/enable-all`, { seen: a.key })).body.error, unknown[1]);
    // what was changed before the page had read the list is not named
    const later = await read();
    await send('PUT', `${P}/1`, { ...later.schedules[0], end_time: '16:30', seen: keyOf(later, 1) }, 'Bob');
    assert.equal((await send('POST', `${P}/enable-all`, { seen: later.key })).body.error, 'The list was changed after this page had read it: Bob edited "Day" at 10:00 am.');
});

test('a page that sends no state, because it still runs the script from before an update, changes nothing', async (t) => {
    const list = [DAY, LATE];
    for (const [method, url, body] of [['PUT', `${P}/1`, { ...DAY, end_time: '23:30' }], ['PUT', `${P}/1/toggle`, { is_active: false }], ['DELETE', `${P}/1`, undefined], ['POST', `${P}/enable-all`, undefined], ['POST', `${P}/disable-all`, {}], ['POST', `${P}/reorder`, { ids: [2, 1] }], ['POST', `${P}/reorder`, { order: 'default' }]]) {
        scene(t, { list });
        const { status, body: answer } = await send(method, url, body);
        assert.deepEqual([status, answer.error, data(POLICIES).schedules], [409, OLD_PAGE, list], `${method} ${url}`);
    }
});

test('the server PC is hibernated in manual mode only', async (t) => {
    const waits = [];
    const real = global.setTimeout;
    const press = async () => { global.setTimeout = (work, ms) => { waits.push([work, ms]); }; try { return await send('POST', '/server/stop'); } finally { global.setTimeout = real; } };
    scene(t);
    const no = await press();
    assert.deepEqual([no.status, no.body.error, waits.length], [409, 'Switch to manual mode first: in automatic mode the policies decide when the kiosk is open', 0]);
    assert.equal((await send('POST', '/server/close')).body.error, no.body.error, 'the sentence of Close kiosk');
    scene(t);
    put(MODE, '{"cut');
    const unknown = await press();
    assert.deepEqual([unknown.status, unknown.body.error, waits.length], [409, 'The mode is not known. Choose it again on Operating Hours first.', 0]);
    scene(t, { mode: 'manual' });
    assert.deepEqual([(await press()).status, waits.length, waits[0][1]], [200, 1, 3000]);
    assert.deepEqual(hibernated, []);
    waits[0][0]();
    assert.deepEqual(hibernated, ['manual stop by Ann'], 'only the stand in ran');
});

test('Close kiosk counts in manual mode until Start kiosk: automatic mode only sets it aside, and the History says each opening', async (t) => {
    scene(t, { mode: 'manual' });
    await send('POST', '/server/close', {}, 'Ann');
    assert.equal(openState.current().open, false);
    const start = history().length;
    await send('POST', '/server/mode', { mode: 'auto' }, 'Bob');
    assert.equal(openState.current().open, true, 'the kiosk page hears of it at once');
    assert.deepEqual([openState.work().open, history().slice(start)], [true, ['mode: Automatic mode was switched on by Bob: the policies decide when the kiosk runs', 'opened: The kiosk page opened, because Bob switched automatic mode on. Ann had closed it with Close kiosk']]);
    // a page that still shows the manual buttons cannot take the mark away
    const press = await send('POST', '/server/start', {}, 'Cy');
    assert.deepEqual([press.status, press.body.error, data(MODE).kioskClosed.by], [409, 'Switch to manual mode first: in automatic mode the policies decide when the kiosk is open', 'Ann']);
    await send('POST', '/server/mode', { mode: 'manual' }, 'Bob');
    assert.deepEqual([openState.work(), data(MODE).kioskClosed.by, history().at(-1)], [{ open: false, opensAt: null, closedBy: null, byAdmin: true }, 'Ann', 'closed: The kiosk page closed, because Bob switched manual mode on, and Ann had closed the kiosk with Close kiosk before']);
    assert.equal((await send('POST', '/server/start', {}, 'Cy')).body.opened, true);
    assert.deepEqual([openState.work().open, data(MODE).kioskClosed], [true, undefined]);
    // off hours: automatic closes, manual opens, and a switch that changes nothing for the visitors writes no such line
    scene(t, { mode: 'manual', now: moment(28, 22), list: [DAY, policy(4, 'Night', { action: 'stop', start_time: '21:00', end_time: '07:00' })] });
    await send('POST', '/server/mode', { mode: 'auto' }, 'Bob');
    await send('POST', '/server/mode', { mode: 'manual' }, 'Bob');
    assert.deepEqual(history().filter((line) => !line.startsWith('mode')), ['closed: The kiosk page closed, because Bob switched automatic mode on ("Night" keeps it closed now)', 'opened: The kiosk page opened, because Bob switched manual mode on']);
    scene(t, { mode: 'manual' });
    await send('POST', '/server/mode', { mode: 'auto' }, 'Bob');
    assert.equal(history().filter((line) => !line.startsWith('mode')).length, 0);
});

test('a policy that is switched, saved or deleted leaves a line when the kiosk opens or closes because of it', async (t) => {
    scene(t, { now: moment(28, 22) });
    assert.equal(openState.work().open, false);
    openState.current();
    await send('POST', `${P}/disable-all`, { seen: (await read()).key }, 'Bob');
    assert.deepEqual([openState.current().open, history()], [true, ['opened: The kiosk page opened, because Bob switched off "Day", switched off "Late"']], 'the kiosk page hears of it at once');
    await send('POST', `${P}/enable-all`, { seen: (await read()).key }, 'Bob');
    assert.equal(history().at(-1), 'closed: The kiosk page closed, because Bob switched on "Day", switched on "Late"');
    const lines = history().length;
    await send('PUT', `${P}/2/toggle`, { is_active: false, seen: keyOf(await read(), 2) }, 'Bob');
    assert.equal(history().length, lines, 'nothing changed for the visitors');
    await send('PUT', `${P}/1/toggle`, { is_active: false, seen: keyOf(await read(), 1) }, 'Bob');
    const changes = require('../../backend/features/serverControl/policyChanges');
    assert.equal(changes.undo(data(CHANGES).changes.at(-1).id, 'Cy').status, 200);
    assert.equal(history().at(-1), 'closed: The kiosk page closed, because Cy put back the policies from before a change: switched on "Day"');
    // the policy file is lost and the server starts again: open, until somebody puts the policies back
    forget(POLICIES);
    put(POLICIES, '{"cut');
    const { key } = (await send('GET', '/server/automation')).body.files.again;
    assert.equal((await send('POST', `${P}/again`, { key }, 'Cy')).status, 200);
    assert.equal(history().at(-1), 'closed: The kiosk page closed, because Cy put the policies back');
    // a History that cannot be written stops no change and no record of it
    const held = t.mock.method(control, 'recordEvent', () => { throw new Error('held'); });
    assert.equal((await send('POST', `${P}/disable-all`, { seen: (await read()).key }, 'Bob')).status, 200);
    held.mock.restore();
    assert.equal(data(CHANGES).changes.at(-1).who, 'Bob');
    // an answer that is finished late takes no change of somebody else, and a question of the page is no change
    scene(t, { now: moment(28, 22) });
    later = [];
    const first = await read();
    assert.equal((await send('POST', `${P}/check`, { kind: 'disable-all' }, 'Cy')).body.key, undefined);
    await send('PUT', `${P}/2/toggle`, { is_active: false, seen: keyOf(first, 2) }, 'Ann');
    const [finish] = [later, (later = null)];
    await send('PUT', `${P}/1/toggle`, { is_active: false, seen: keyOf(first, 1) }, 'Bob');
    finish.forEach((done) => done());
    assert.deepEqual([history(), data(CHANGES).changes.map((c) => `${c.who} ${c.summary}`)], [['opened: The kiosk page opened, because Bob switched off "Day"'], ['Bob switched off "Day"', 'Ann switched off "Late"']]);
    // the scheduler does not say "off hours, closed screen" for a kiosk that no enabled policy closes
    scene(t);
    const scheduler = start();
    control.noteStartAttempt();
    scheduler.tick(moment(28, 10));
    await send('POST', `${P}/disable-all`, { seen: (await read()).key }, 'Bob');
    scheduler.tick(moment(28, 10, 1));
    assert.deepEqual([openState.work().open, history()], [true, []]);
});

test('off hours that nobody saw begin are noticed later, without a cause that nobody knows', async (t) => {
    const lines = () => history().map((line) => line.replace(' (the kiosk page shows the closed screen; the kiosk server keeps running)', ''));
    const tick = (scheduler, now) => { t.mock.timers.setTime(now.getTime()); control.noteStartAttempt(); scheduler.tick(now); };
    const NOTICED = 'off: off hours noticed now, at the first check after a pause: by the policies of now they began on Mon, 28 Dec, 6:00 pm';
    // the PC slept from 17:59 to 18:30, or this server was started again in that time, twice
    for (const restarts of [0, 2]) {
        scene(t, { list: [DAY], now: moment(28, 17, 59) });
        let scheduler = start();
        tick(scheduler, moment(28, 17, 59));
        for (const now of [moment(28, 18, 30), moment(28, 18, 31), moment(28, 19)]) {
            if (restarts) scheduler = start();
            tick(scheduler, now);
            assert.deepEqual(lines(), [NOTICED], `${restarts} ${now}`);
        }
    }
    // a policy file that nobody could read until somebody put the old one back by hand is a pause too
    scene(t, { now: moment(28, 17) });
    put(POLICIES, '{"cut');
    const lost = start();
    for (let minute = 0; minute < 3; minute++) tick(lost, moment(28, 18, 28 + minute));
    put(POLICIES, { schedules: [DAY] });
    tick(lost, moment(28, 18, 31));
    assert.deepEqual(lines(), [NOTICED]);
    // a gap that ends in a few minutes is no off hours, like without a pause
    scene(t, { list: [DAY, policy(2, 'Evening', { start_time: '18:04', end_time: '21:00' })], now: moment(28, 17, 58) });
    tick(start(), moment(28, 18, 2));
    assert.deepEqual(lines(), []);
    // other hours after the pause: when they were changed, and by whom, is not known
    scene(t, { list: [DAY] });
    let scheduler = start();
    tick(scheduler, moment(28, 10));
    put(POLICIES, { schedules: [{ ...DAY, end_time: '09:00' }] });
    tick(scheduler, moment(28, 12));
    assert.deepEqual(lines(), ['off: off hours noticed now, at the first check after a pause: they began some time after Mon, 28 Dec, 10:00 am']);
    // the clock went on by more than the PC counted: there was no pause
    for (const [passed, after] of [[60 * 1000, 'the clock of the PC was set ahead'], [31 * 60 * 1000, 'a pause']]) {
        scene(t, { list: [DAY], now: moment(28, 17, 59) });
        scheduler = start();
        for (const [now, up] of [[moment(28, 17, 59), 5000], [moment(28, 18, 30), 5000 + passed]]) { t.mock.timers.setTime(now.getTime()); control.noteStartAttempt(); scheduler.tick(now, up); }
        assert.deepEqual(lines(), [NOTICED.replace('a pause', after)]);
    }
    // the clock went back over the opening time, and nobody changed a policy
    scene(t, { list: [DAY], now: moment(28, 8, 10) });
    scheduler = start();
    for (const now of [moment(28, 8, 10), moment(28, 7, 12), moment(28, 7, 13)]) tick(scheduler, now);
    assert.deepEqual(lines(), ['off: off hours started: the clock of the PC was set back, no policy keeps it on']);
    tick(scheduler, moment(28, 8, 14));
    assert.deepEqual(history().map((line) => line.split(':')[0]).sort(), ['off', 'on']);
    // without a pause the cause is known, and what the History has already is not told again
    for (const [now, over, why] of [[moment(28, 18), {}, '"Day" ends'], [moment(28, 17, 59), { end_time: '09:00' }, 'a policy change, no policy keeps it on']]) {
        scene(t, { list: [DAY], now: moment(28, 17, 58) });
        scheduler = start();
        for (const minute of [58, 59]) if (moment(28, 17, minute) < now) tick(scheduler, moment(28, 17, minute));
        put(POLICIES, { schedules: [{ ...DAY, ...over }] });
        tick(scheduler, now);
        assert.deepEqual(lines(), [`off: off hours started: ${why}`]);
        tick(start(), moment(28, 20));
        assert.equal(lines().length, 1);
    }
    scene(t, { mode: 'manual', now: moment(28, 22) });
    await send('POST', '/server/mode', { mode: 'auto' }, 'Bob');
    tick(start(), moment(28, 22, 30));
    assert.deepEqual(history().map((line) => line.split(':')[0]), ['mode', 'closed']);
});

test('the check knows both directions, the three switches, and whether a next change exists at all', async (t) => {
    const ask = async (body) => (await send('POST', `${P}/check`, body)).body;
    const pick = ({ open, closesNow, opensNow, opensAt, closesAt, newlyEndless, why }) => ({ open, closesNow, opensNow, opensAt, closesAt, newlyEndless, why });
    const night = moment(28, 22);
    scene(t, { now: night });
    assert.deepEqual(pick(await ask({ kind: 'disable-all' })), { open: true, closesNow: false, opensNow: true, opensAt: null, closesAt: null, newlyEndless: true, why: 'no-policy' });
    scene(t);
    assert.deepEqual(pick(await ask({ kind: 'disable-all' })), { open: true, closesNow: false, opensNow: false, opensAt: null, closesAt: null, newlyEndless: true, why: 'no-policy' }, 'open now, and tonight nothing closes it');
    assert.deepEqual(pick(await ask({ kind: 'toggle', id: 2, is_active: false })), { open: true, closesNow: false, opensNow: false, opensAt: null, closesAt: moment(28, 18).toISOString(), newlyEndless: false, why: null });
    scene(t, { mode: 'manual', now: night, closed: { by: 'Ann', at: moment(28, 20, 20).toISOString() } });
    const auto = await ask({ kind: 'mode', mode: 'auto' });
    assert.deepEqual([pick(auto), auto.closedByAdmin], [{ open: false, closesNow: false, opensNow: false, opensAt: moment(29, 8).toISOString(), closesAt: null, newlyEndless: false, why: null }, { by: 'Ann', at: moment(28, 20, 20).toISOString() }]);
    t.mock.timers.setTime(moment(29, 10).getTime());
    assert.deepEqual(pick(await ask({ kind: 'mode', mode: 'auto' })), { open: true, closesNow: false, opensNow: true, opensAt: null, closesAt: moment(29, 18).toISOString(), newlyEndless: false, why: null });
    scene(t, { closed: { by: 'Ann', at: moment(27, 9).toISOString() } });
    assert.deepEqual(pick(await ask({ kind: 'mode', mode: 'manual' })), { open: false, closesNow: true, opensNow: false, opensAt: null, closesAt: null, newlyEndless: false, why: 'manual' });
    scene(t, { list: [policy(5, 'Always', { start_time: '00:00', end_time: '00:00', all_day: true })] });
    assert.deepEqual([(await ask({ kind: 'enable-all' })).why, (await ask({ kind: 'enable-all' })).newlyEndless], ['no-change', false], 'it was like that before');
    process.env.KIOSK_AUTOMATION = 'off';
    try {
        scene(t, { mode: 'manual', now: night });
        assert.deepEqual(pick(await ask({ kind: 'mode', mode: 'auto' })), { open: true, closesNow: false, opensNow: false, opensAt: null, closesAt: null, newlyEndless: false, why: 'automation-off' });
    } finally { process.env.KIOSK_AUTOMATION = 'on'; }
    assert.equal((await send('POST', `${P}/check`, { kind: 'mode', mode: 'sometimes' })).status, 400);
    scene(t);
    put(POLICIES, '{"cut');
    const lost = await send('POST', `${P}/check`, { kind: 'mode', mode: 'auto' });
    assert.deepEqual([lost.status, lost.body.error, (await send('POST', `${P}/check`, { kind: 'mode', mode: 'manual' })).status], [503, 'The policies are not known, so what this does cannot be worked out.', 200]);
});

// ---------------------------------------------------------------- the page: two admins, each with the real page code
const admin = (file) => fs.readFileSync(path.join(__dirname, '../../frontend/admin', file), 'utf8').replace(/\r\n/g, '\n');
const html = admin('admin.html');
const code = ['js/historyLines.js', 'js/serverControl.js'].map(admin).join('\n');
const settle = async () => { for (let i = 0; i < 80; i++) await new Promise(setImmediate); };
const plain = (markup) => String(markup).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// answer: what the admin presses in a window; slow: holds an answer back until it is called; gone: which requests fail
function pageOf(who) {
    const elements = {}, timers = [], seen = { toasts: [], windows: [], calls: [] };
    const classes = () => { const set = new Set(); return { add: (c) => set.add(c), remove: (c) => set.delete(c), contains: (c) => set.has(c), toggle: (c, on) => { if (on === undefined ? !set.has(c) : on) set.add(c); else set.delete(c); } }; };
    const element = (id) => {
        const tag = new RegExp(`<[a-z]+[^>]*id="${id}"[^>]*>`).exec(html)[0];
        const box = { id, textContent: '', value: '', hidden: / hidden/.test(tag), checked: / checked/.test(tag), disabled: / disabled/.test(tag), style: {}, dataset: {}, classList: classes(), drawn: 0, focused: null,
            addEventListener() {}, setAttribute() {}, closest: () => ({}), focus() { page.document.activeElement = box; },
            // the parts inside are only known by their data-slot, which is what the page looks for after a redraw
            querySelector: () => null, slot: (name) => (box.markup.includes(`data-slot="${name}"`) ? { focus(options) { box.focused = [name, options]; } } : null),
            querySelectorAll: () => [], contains: (other) => !!other && other.inside === id, markup: '' };
        Object.defineProperty(box, 'innerHTML', { get: () => box.markup, set: (text) => { box.markup = text; box.drawn++; } });
        Object.defineProperty(box, 'children', { get: () => (box.markup ? [1] : []) });
        return box;
    };
    const inputs = {
        'policy-action': ['active', 'stop'], day: ['1', '2', '3', '4', '5', '6', '7'], month: Array.from({ length: 12 }, (_, i) => String(i + 1)),
        'policy-color': ['blue', 'green', 'purple', 'orange', 'teal', 'rose', 'indigo', 'amber', 'cyan', 'brown']
    };
    for (const name of Object.keys(inputs)) inputs[name] = inputs[name].map((value) => ({ value, checked: false }));
    const group = (rule) => { const m = /input\[name="([^"]+)"\](:checked)?$/.exec(rule); return m ? inputs[m[1]].filter((input) => !m[2] || input.checked) : []; };
    const button = element('policy-new');
    const page = vm.createContext({
        console: { log() {}, warn() {}, error() {} }, Date, URLSearchParams, setTimeout: (work) => { work(); }, clearTimeout() {}, setInterval: (work, ms) => { timers.push([ms, work]); }, clearInterval() {}, localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => who },
        document: { addEventListener() {}, activeElement: null, getElementById: (id) => (html.includes(`id="${id}"`) ? (elements[id] ??= element(id)) : null), querySelectorAll: group, querySelector: (rule) => { if (rule.startsWith('dialog')) return seen.shown || null; const slot = /data-slot="([^"]+)"/.exec(rule); return slot ? Object.values(elements).map((box) => box.slot(slot[1])).find(Boolean) || null : rule === '#schedule-modal .modal-submit-btn' ? button : group(rule)[0] || null; } },
        uiConfirm: async (options) => { seen.windows.push(options); seen.shown = true; const yes = await (seen.answer ? seen.answer(options) : seen.windows.length < 20); seen.shown = false; return yes; }, uiAlert: async (options) => { seen.windows.push(options); return true; },
        uiPill: (tone, words) => words, uiIcon: () => '', escapeHtmlSafe: String, uiFileProblem(id, words) { page.document.getElementById(id).textContent = words || ''; },
        fetch: async (url, options = {}) => {
            const [route, search] = url.replace('/api/admin', '').split('?');
            seen.calls.push(route);
            if (seen.gone === true || route === seen.gone) throw new Error('no network');
            const { status, body } = await send(options.method || 'GET', route, options.body ? JSON.parse(options.body) : undefined, who, Object.fromEntries(new URLSearchParams(search)));
            if (seen.slow) await new Promise((go, fail) => { seen.slow.push(Object.assign(go, { fail })); });
            return { ok: status < 400, status, json: async () => body };
        }
    });
    page.window = page;
    const get = page.document.getElementById;
    get('schedule-modal').querySelector = () => button;
    vm.runInContext(code, page);
    page.showNotification = (words, kind) => seen.toasts.push([words, kind]);
    const text = (id) => { const box = get(id); return box.hidden ? null : box.textContent || plain(box.innerHTML); };
    return {
        page, seen, get, text, inputs,
        open: async () => { page.loadSchedules(); if (page.loadServerMode) page.loadServerMode(); page.checkServerStatus(); page.startServerStatusPolling(); await settle(); },
        wait: async (ms) => { timers.filter(([every]) => every <= ms).forEach(([, work]) => work()); await settle(); },
        colour: (key) => inputs['policy-color'].forEach((input) => { input.checked = input.value === key; }),
        // everything on the page that says which mode it is, what the kiosk does and which hours count
        says: () => ({ tile: text('policy-mode'), switch: text('mode-status'), buttons: [!get('now-controls').hidden, !get('manual-controls').hidden], now: text('policy-now'), stop: text('automation-next-stop'), list: /8:00 am to (\S+ \S+)/.exec(text('policy-list'))?.[1], calendar: /8:00 am to (\S+ [ap]m)/.exec(text('policy-calendar'))?.[1] })
    };
}
const opened = async (who, t, over) => { if (t) scene(t, over); const page = pageOf(who); await page.open(); return page; };

test('page: another admin changes the mode and the hours, and every part follows together within one short refresh', async (t) => {
    const a = await opened('Ann', t, { mode: 'manual' });
    assert.deepEqual(a.says(), { tile: 'Manual', switch: 'Automatic mode: off', buttons: [true, true], now: 'Kiosk open', stop: '–', list: '6:00 pm', calendar: undefined });
    const now = await read();
    await send('POST', '/server/mode', { mode: 'auto' }, 'Bob');
    await send('PUT', `${P}/1`, { ...now.schedules[0], end_time: '09:30', seen: keyOf(now, 1) }, 'Bob');
    // the half filled form and the calendar button with the focus stay as they are
    a.page.editSchedule(2);
    a.get('schedule-name').value = 'Late, half typed';
    a.page.document.activeElement = { inside: 'policy-calendar', dataset: { slot: '2026-12-30' } };
    await a.wait(10000);
    assert.deepEqual(a.says(), { tile: 'Automatic', switch: 'Automatic mode: on', buttons: [false, false], now: 'Closed (off hours)', stop: 'Today 9:00 pm', list: '9:30 am', calendar: '9:30 am' });
    assert.deepEqual([a.get('schedule-name').value, a.get('schedule-modal').style.display, copy(a.get('policy-calendar').focused)], ['Late, half typed', 'block', ['2026-12-30', { preventScroll: true }]]);
    const drawn = ['policy-list', 'policy-calendar'].map((id) => a.get(id).drawn);
    await a.wait(60000);
    assert.deepEqual(['policy-list', 'policy-calendar'].map((id) => a.get(id).drawn), drawn);
    let calls = a.seen.calls.length;
    await a.wait(10000);
    assert.deepEqual(a.seen.calls.slice(calls), ['/server/status'], 'the short check is enough while nothing changes');
    t.mock.timers.setTime(moment(28, 20, 30).getTime());
    await a.wait(10000);
    assert.deepEqual([a.says().now, a.text('policy-now-hint')], ['Kiosk open', 'By the policy "Late"']);
    await send('POST', '/server/mode', { mode: 'manual' }, 'Bob');
    await a.wait(10000);
    assert.deepEqual([a.says().tile, a.says().now], ['Manual', 'Kiosk open']);
    // the page can read what the kiosk does but not the rest: no kiosk of one mode beside the switch of another
    await send('POST', '/server/mode', { mode: 'auto' }, 'Bob');
    a.seen.gone = '/server/automation';
    await a.wait(10000);
    assert.deepEqual([a.says().tile, a.says().now], ['Manual', 'Not known']);
    // a dry run closes nothing, but the policies are enabled
    a.page.renderAutomationStatus({ ...(await send('GET', '/server/automation')).body.automation, dryRun: true, currentWindow: null, kiosk: { open: true } });
    assert.equal(a.text('policy-now-hint'), 'No policy covers this moment');
});

test('page: a slow answer from before a newer one, and an answer during a drag, change nothing', async (t) => {
    const a = await opened('Ann', t);
    a.seen.slow = [];
    await settle(a.page.loadSchedules());
    const late = a.seen.slow;
    a.seen.slow = null;
    const now = await read();
    await send('PUT', `${P}/1`, { ...now.schedules[0], end_time: '16:30', seen: keyOf(now, 1) }, 'Bob');
    await a.wait(60000);
    assert.equal(a.says().list, '4:30 pm');
    late.forEach((go) => go());
    await settle();
    assert.deepEqual([a.says().list, a.says().calendar], ['4:30 pm', '4:30 pm']);
    a.seen.gone = '/server/automation';
    await settle(a.page.setPolicyView('week'));
    a.page.shiftPolicyView(1);
    for (let i = 0; i < 3; i++) await a.wait(60000);
    assert.match(a.text('policy-preview'), /could not be read/);
    assert.equal(a.seen.toasts.filter(([words]) => words === 'The calendar could not be read').length, 2);
    a.seen.gone = null;
    await settle(a.page.setPolicyView('month'));
    a.seen.slow = [];
    await settle(a.page.loadSchedules());
    const [cut] = a.seen.slow;
    a.seen.slow = null;
    await a.wait(60000);
    cut.fail(new Error('cut'));
    await settle();
    assert.deepEqual([a.says().now, a.text('policy-mode-hint')], ['Kiosk open', 'Policies are followed.'], 'an older read that failed takes nothing away');
    vm.runInContext('policyDrag = {}', a.page);
    await send('POST', `${P}/disable-all`, { seen: (await read()).key }, 'Bob');
    await a.wait(60000);
    assert.deepEqual([a.says().list, a.says().tile, a.says().stop], ['4:30 pm', 'Automatic', 'Today 4:30 pm'], 'the row under the pointer stays');
    vm.runInContext('policyDrag = null', a.page);
    await a.wait(10000);
    assert.equal(a.says().stop, '–');
    // a switch that fails during a drag is drawn again after it, also when the drag itself is saved
    a.seen.gone = `${P}/2/toggle`;
    vm.runInContext('policyDrag = {}', a.page);
    await settle(await a.page.toggleScheduleStatus(2, true));
    vm.runInContext('policyDrag = null', a.page);
    const { drawn } = a.get('policy-list');
    await settle(await a.page.savePolicyOrder(['2', '1'], ['1', '2'], null));
    assert.equal(a.get('policy-list').drawn, drawn + 1);
});

test('page: the last policy goes while the kiosk is open, and nothing says off hours', async (t) => {
    const acts = { switch: (p) => p.toggleScheduleStatus(1, false), delete: (p) => p.deleteSchedule(1), all: (p) => p.disableAllSchedules() };
    for (const [kind, act] of Object.entries(acts)) {
        const a = await opened('Ann', t, { list: [DAY] });
        await settle(await act(a.page));
        assert.deepEqual([a.says().now, a.text('policy-now-hint'), a.seen.toasts.filter(([words]) => /off hours/i.test(words)), a.seen.windows.length], ['Kiosk open', 'No policy is enabled: open day and night', [], 1], kind);
        assert.match(a.seen.windows[0].message, /The kiosk stays open now, and nothing closes it again: with no enabled policy it is open day and night\.$/, kind);
    }
    const b = await opened('Ann', t, { list: [DAY] });
    t.mock.timers.setTime(moment(28, 18, 1).getTime());
    await b.wait(60000);
    assert.equal(b.seen.toasts.filter(([words]) => /^Off hours have started/.test(words)).length, 1);
});

test('page: the server does not answer, and nothing on the page turns into a claim', async (t) => {
    scene(t);
    const a = pageOf('Ann');
    a.seen.gone = true;
    await a.open();
    assert.deepEqual([a.text('mode-status'), a.text('mode-description'), a.get('auto-mode-toggle').disabled, a.get('now-controls').hidden, a.text('policy-now')], ['Mode not known', 'The mode could not be read. The page tries again every minute.', true, true, 'Not known']);
    assert.deepEqual([a.text('policy-list'), a.text('policy-calendar')], ['The policies could not be read. The page tries again every minute.', 'The calendar could not be read. The page tries again every minute.']);
    a.seen.gone = false;
    await a.wait(60000);
    assert.deepEqual([a.says().switch, a.says().now, a.get('auto-mode-toggle').disabled], ['Automatic mode: on', 'Kiosk open', false]);
    a.seen.gone = true;
    await a.wait(60000);
    assert.deepEqual([a.says().now, a.text('policy-mode-hint'), a.says().list], ['Not known', 'Automation status is not available right now.', '6:00 pm']);
    // not known, and then known as an empty list: two different things with the same policies
    scene(t);
    put(POLICIES, '{"cut');
    const b = await opened('Ann');
    assert.match(b.text('policy-list'), /not known/);
    put(POLICIES, { schedules: [] });
    await b.wait(60000);
    assert.match(b.text('policy-list'), /^No policies yet/);
});

test('page: a save on an older policy keeps what was typed, shows the newer values and saves only after a second press', async (t) => {
    const a = await opened('Ann', t);
    a.page.editSchedule(1);
    a.colour('rose');
    a.get('schedule-name').value = 'Day time';
    const now = await read();
    await send('PUT', `${P}/1`, { ...now.schedules[0], end_time: '16:30', schedule_name: 'Weekdays', seen: keyOf(now, 1) }, 'Bob');
    await a.wait(60000); // the list behind the form is new, the form still knows what it was opened with
    await settle(await a.page.saveSchedule());
    const [told] = a.seen.windows;
    assert.equal(told.title, 'Not saved: this policy was changed');
    assert.equal(told.message, ['Bob changed "Weekdays" at 10:00 am, after this page had read it.',
        'Name: now Weekdays, before Day. Yours stays in the form: Day time.\nHours: now 8:00 am to 4:30 pm, before 8:00 am to 6:00 pm.',
        'The form has the newer values and keeps what you changed. Save again when it is right.'].join('\n\n'));
    assert.deepEqual([saved(1).end_time, saved(1).schedule_name, saved(1).color], ['16:30', 'Weekdays', null]);
    assert.deepEqual([a.get('schedule-modal').style.display, a.get('end-time').value, a.get('schedule-name').value, a.inputs['policy-color'].find((i) => i.checked).value], ['block', '16:30', 'Day time', 'rose']);
    await settle(await a.page.saveSchedule());
    assert.deepEqual([saved(1).end_time, saved(1).schedule_name, saved(1).color, a.get('schedule-modal').style.display, a.seen.windows.length], ['16:30', 'Day time', 'rose', 'none', 1]);
});

test('page: the answer to a save touches no form that was opened after it', async (t) => {
    const c = await opened('Ann', t);
    const form = (name) => { c.page.showAddScheduleModal(); c.get('schedule-name').value = name; return true; };
    form('First');
    Object.assign(c.seen, { gone: `${P}/check`, answer: () => form('Second') }); // a check that fails, so that it asks
    await settle(await c.page.saveSchedule());
    assert.deepEqual([c.get('schedule-modal').style.display, c.get('schedule-name').value, data(POLICIES).schedules.length], ['block', 'Second', 3]);
    for (const older of [false, true]) {
        const a = await opened('Ann', t);
        a.page.editSchedule(1);
        a.get('schedule-name').value = 'Day time';
        if (older) { const now = await read(); await send('PUT', `${P}/1`, { ...now.schedules[0], end_time: '16:30', seen: keyOf(now, 1) }, 'Bob'); }
        a.seen.slow = [];
        const saving = a.page.saveSchedule();
        await settle();
        a.seen.slow.shift()(); // the check
        await settle();
        const [answer] = a.seen.slow;
        a.seen.slow = null;
        a.page.editSchedule(2);
        answer();
        await saving;
        await settle();
        assert.deepEqual([a.get('schedule-name').value, a.get('schedule-modal').style.display, saved(1).schedule_name, a.seen.windows.map((w) => w.title)], ['Late', 'block', older ? 'Day' : 'Day time', older ? ['Nothing was changed: the list is newer'] : []]);
    }
});

// one press or one key in the form. on: which policy the form is of, { field: value }
function typeIn(a, values) {
    for (const [id, value] of Object.entries(values)) { const box = a.get(id); if (typeof value === 'boolean') box.checked = value; else box.value = value; }
    a.page.updateFormFields();
}
const newPolicy = (a, action, values) => { a.page.showAddScheduleModal(); a.inputs['policy-action'].forEach((input) => { input.checked = input.value === action; }); typeIn(a, values); };
const CHECK = `${P}/check`, asked = (a) => a.seen.calls.filter((route) => route === CHECK).length;
const AT_REST = 'The kiosk runs every day, from 8:00 am to 6:00 pm.';

test('page: the sentence of the form says the real hours of the day once the check has answered, and a form at rest asks nothing', async (t) => {
    const a = await opened('Ann', t), summary = () => a.get('policy-summary').textContent;
    a.page.showAddScheduleModal();
    await settle();
    assert.deepEqual([summary(), asked(a)], [AT_REST, 0]);
    a.page.editSchedule(1);
    a.page.updateFormFields();
    await settle();
    assert.deepEqual([summary(), asked(a)], [AT_REST, 0]);
    // a new form is asked about as soon as it has a name, although its hours are the ones it was opened with
    a.page.showAddScheduleModal();
    typeIn(a, { 'schedule-name': 'Second' });
    await settle();
    assert.equal(summary(), `${AT_REST.replace('from', 'at least from')} "Late" also covers these days. For shorter hours, add a Stop policy for the rest. The open hours of the next 7 days stay as they are.`);
    a.page.showAddScheduleModal();
    typeIn(a, { 'schedule-type': 'specific_date', 'specific-date': '2026-12-30', 'start-time': '13:00', 'end-time': '16:00' });
    assert.equal(summary(), 'The kiosk runs on Wed, 30 Dec 2026, from 1:00 pm to 4:00 pm.', 'until the answer is there');
    await settle();
    const real = 'On Wed, 30 Dec the kiosk is then open from 8:00 am to 6:00 pm and from 8:00 pm to 9:00 pm. "Day", "Late" also cover this day. For shorter hours that day, add a Stop policy for the rest.';
    assert.equal(summary(), real);
    // its name and its colour change nothing about the hours: no new check, and the sentence stays
    const before = asked(a);
    typeIn(a, { 'schedule-name': 'Visit' });
    assert.deepEqual([summary(), asked(a)], [real, before]);
    // a time that is half typed
    typeIn(a, { 'end-time': '' });
    await settle();
    assert.deepEqual([summary(), asked(a)], ['The kiosk runs on Wed, 30 Dec 2026, from 1:00 pm to --:--.', before]);
    // repeats, with more hours than the form says
    typeIn(a, { 'schedule-type': 'daily', 'end-time': '19:00' });
    await settle();
    assert.equal(summary(), 'The kiosk runs every day, at least from 1:00 pm to 7:00 pm. "Day", "Late" also cover these days. For shorter hours, add a Stop policy for the rest. Changed in the next 7 days: Mon, 28 Dec to Sun, 3 Jan 2027 open from 8:00 am to 7:00 pm and from 8:00 pm to 9:00 pm.');
    // without an answer the sentence is the one of before
    a.seen.gone = CHECK;
    typeIn(a, { 'end-time': '19:30' });
    await settle();
    assert.equal(summary(), 'The kiosk runs every day, from 1:00 pm to 7:30 pm.');
    // another admin changes the list behind the open form: the next key asks again
    a.seen.gone = null;
    typeIn(a, { 'end-time': '18:00' });
    await settle();
    assert.match(summary(), /"Day", "Late" also cover/);
    await send('PUT', `${P}/1/toggle`, { is_active: false, seen: keyOf(await read(), 1) }, 'Bob');
    await a.wait(60000);
    typeIn(a, { 'schedule-name': 'Afternoon' });
    await settle();
    assert.match(summary(), / "Late" also covers these days/);
    // the policy of the form was deleted, so the server cannot check it
    a.page.editSchedule(2);
    await send('DELETE', `${P}/2`, { seen: keyOf(await read(), 2) }, 'Bob');
    typeIn(a, { 'end-time': '22:00' });
    await settle();
    assert.equal(summary(), 'The kiosk runs every day, from 8:00 pm to 10:00 pm.');
});

test('page: an answer that comes late says nothing about newer hours or another form, and holds up no save', async (t) => {
    const a = await opened('Ann', t), summary = () => a.get('policy-summary').textContent;
    newPolicy(a, 'active', { 'schedule-name': 'Visit', 'schedule-type': 'specific_date', 'specific-date': '2026-12-30', 'start-time': '13:00', 'end-time': '16:00' });
    await settle();
    a.seen.slow = [];
    typeIn(a, { 'end-time': '19:00' });
    typeIn(a, { 'end-time': '20:30' });
    await settle();
    const [older, newer] = a.seen.slow;
    newer();
    await settle();
    const now = summary();
    assert.match(now, /^On Wed, 30 Dec the kiosk is then open from 8:00 am to 9:00 pm\. /);
    older();
    await settle();
    assert.equal(summary(), now);
    // the form of another policy is open by then
    a.seen.slow = [];
    typeIn(a, { 'end-time': '19:30' });
    await settle();
    const [left] = a.seen.slow;
    a.page.editSchedule(2);
    left();
    await settle();
    assert.equal(summary(), 'The kiosk runs every day, from 8:00 pm to 9:00 pm.');
    // the save asks its own check, and goes ahead while the one of the form is still on its way
    a.seen.slow = [];
    typeIn(a, { 'end-time': '21:30' });
    await settle();
    const [held] = a.seen.slow;
    a.seen.slow = null;
    await settle(await a.page.saveSchedule());
    assert.deepEqual([saved(2).end_time, a.seen.windows.length], ['21:30', 0]);
    held();
    await settle();
});

test('page: a date that is over is asked about once, and Keep editing saves nothing', async (t) => {
    const a = await opened('Ann', t), words = '1 Jan 2026 is over, so it would do nothing. Did you mean 1 Jan 2027?';
    newPolicy(a, 'stop', { 'schedule-name': 'New Year', 'schedule-type': 'specific_date', 'specific-date': '2026-01-01', 'policy-all-day': true });
    await settle();
    assert.equal(a.get('policy-summary').textContent, words);
    a.seen.answer = () => false;
    await settle(await a.page.saveSchedule());
    assert.deepEqual([a.seen.windows.map((w) => [w.title, w.message, w.confirmText, w.danger]), data(POLICIES).schedules.length, a.get('schedule-modal').style.display], [[['Save this policy?', words, 'Save anyway', false]], 2, 'block']);
    a.seen.answer = null;
    await settle(await a.page.saveSchedule());
    assert.deepEqual([a.seen.windows.length, data(POLICIES).schedules.length], [2, 3]);
    // the policy of before, only with another name
    const { id } = data(POLICIES).schedules.find((p) => p.schedule_name === 'New Year');
    a.page.editSchedule(id);
    typeIn(a, { 'schedule-name': 'New Year 2026' });
    await settle(await a.page.saveSchedule());
    assert.deepEqual([a.seen.windows.length, saved(id).schedule_name], [2, 'New Year 2026']);
    // the right year is a normal save
    a.page.editSchedule(id);
    typeIn(a, { 'specific-date': '2027-01-01' });
    await settle(await a.page.saveSchedule());
    assert.deepEqual([a.seen.windows.length, saved(id).specific_date], [2, '2027-01-01']);
});

test('page: a Stop that closes the kiosk for a month is asked about once, as a danger, and together with the one that it closes now', async (t) => {
    const a = await opened('Ann', t);
    newPolicy(a, 'stop', { 'schedule-name': 'Holidays', 'schedule-type': 'monthly', 'policy-all-day': true });
    a.inputs.month.forEach((box) => { box.checked = box.value === '1'; });
    a.page.updateFormFields();
    await settle();
    const words = 'The kiosk is then closed for 31 days in a row, from Thu, 31 Dec 9:00 pm to Mon, 1 Feb 8:00 am.';
    assert.ok(a.get('policy-summary').textContent.endsWith(words));
    await settle(await a.page.saveSchedule());
    assert.deepEqual(a.seen.windows.map((w) => [w.message, w.danger]), [[words, true]]);
    // from now on, for good
    newPolicy(a, 'stop', { 'schedule-name': 'Shut', 'schedule-type': 'daily', 'policy-all-day': true });
    await settle(await a.page.saveSchedule());
    const { message } = a.seen.windows[1];
    assert.match(message, /^This closes the kiosk now\. "Shut" decides this moment\./);
    assert.match(message, /\n\nThe kiosk is then closed from now, and no policy opens it again within a year\.$/);
    assert.equal(a.seen.windows.length, 2);
});

test('page: in manual mode the question about a long closed time says that it does not count yet', async (t) => {
    const a = await opened('Ann', t, { mode: 'manual' });
    newPolicy(a, 'stop', { 'schedule-name': 'Shut', 'schedule-type': 'daily', 'policy-all-day': true });
    await settle(await a.page.saveSchedule());
    assert.deepEqual(a.seen.windows.map((w) => w.message), ['The kiosk is then closed from now, and no policy opens it again within a year. Manual mode is on, so this counts only once automatic mode is on.']);
});

test('page: a long closed time is asked about once, however long the question is read, and again only when it is another one', async (t) => {
    const january = (a, over = {}) => { newPolicy(a, 'stop', { 'schedule-name': 'Holidays', 'schedule-type': 'monthly', 'policy-all-day': true, ...over }); a.inputs.month.forEach((box) => { box.checked = box.value === '1'; }); a.page.updateFormFields(); };
    // each window is read for so many minutes, and something else can happen meanwhile
    const questions = async (scene, type, minutes, meanwhile = async () => {}) => {
        const a = await opened('Ann', t, scene), before = data(POLICIES).schedules;
        type(a);
        a.seen.answer = async () => { t.mock.timers.setTime(Date.now() + minutes * 60000); if (a.seen.windows.length === 1) await meanwhile(); return a.seen.windows.length < 4; };
        await settle(await a.page.saveSchedule());
        assert.notDeepEqual(data(POLICIES).schedules, before, 'it is saved');
        return a.seen.windows.map((w) => w.message);
    };
    const closed = (from, to = 'Mon, 1 Feb 8:00 am') => `The kiosk is then closed for 31 days in a row, from ${from} to ${to}.`;
    assert.deepEqual(await questions({ now: moment(31, 21, 14) }, january, 3), [closed('now')], 'it is closed already');
    assert.deepEqual(await questions({ now: moment(31, 20, 59) }, january, 3), [closed('today 9:00 pm')], 'it closes while the question is read');
    assert.deepEqual(await questions({ now: moment(30, 23, 59) }, january, 3), [closed('tomorrow 9:00 pm')], 'over midnight');
    assert.deepEqual(await questions({ now: moment(31, 20, 59) }, january, 8 * 60), [closed('today 9:00 pm')], 'the window stood open all night');
    // a kiosk that is open at night: by now the same Stop also closes it on the visitors
    const house = policy(1, 'Open house', { all_day: true, start_time: '00:00', end_time: '00:00' }), night = await questions({ list: [house], now: moment(31, 23, 59) }, january, 3);
    assert.deepEqual(night.map((text) => text.split('\n')[0]), [closed('tomorrow 12:00 am', 'Mon, 1 Feb 12:00 am'), 'This closes the kiosk now. "Holidays" decides this moment. It opens again Mon, 1 Feb 12:00 am.']);
    // 7 days and 1 minute, and 2 minutes later it is not long any more
    const most = policy(1, 'Most', { schedule_type: 'monthly', months: '1,2,3,4,5,6,7,8,9,10,11' }), last = policy(2, 'Last', { schedule_type: 'specific_date', specific_date: '2026-12-31' });
    assert.deepEqual(await questions({ list: [last, most], now: moment(25, 7, 59) }, (a) => { a.page.editSchedule(2); typeIn(a, { 'specific-date': '2027-01-05' }); }, 2), ['The kiosk is then closed for 7 days in a row, from now to Fri, 1 Jan 8:00 am.']);
    // a date that is over, on the day itself and after midnight
    assert.deepEqual(await questions({ now: moment(30, 23, 59) }, (a) => newPolicy(a, 'active', { 'schedule-name': 'Visit', 'schedule-type': 'specific_date', 'specific-date': '2026-12-30', 'start-time': '07:00', 'end-time': '08:30' }), 3), ['The time of this policy is over, so it would do nothing.']);
    // the other admin changes when it begins or ends
    const day = policy(9, 'First day', { action: 'stop', schedule_type: 'specific_date', specific_date: '2027-02-01', all_day: true, start_time: '00:00', end_time: '00:00' });
    assert.deepEqual(await questions({ now: moment(31, 21, 14) }, january, 1, () => send('POST', P, day, 'Bob')), [closed('now'), closed('now', 'Tue, 2 Feb 8:00 am').replace('31', '32')]);
    assert.deepEqual(await questions({ now: moment(31, 20, 30) }, january, 1, async () => send('PUT', `${P}/2/toggle`, { is_active: false, seen: keyOf(await read(), 2) }, 'Bob')), [closed('today 9:00 pm'), closed('now')]);
});

test('page: a policy deleted while it is edited can be made again from the form', async (t) => {
    const a = await opened('Ann', t);
    a.page.editSchedule(1);
    a.get('end-time').value = '17:15';
    await send('DELETE', `${P}/1`, { seen: keyOf(await read(), 1) }, 'Bob');
    await settle(await a.page.saveSchedule());
    assert.deepEqual([a.seen.windows[0].title, a.seen.windows[0].message], ['Not saved: this policy was deleted', 'Bob deleted "Day" at 10:00 am.\n\nWhat you typed is still in the form. "Create policy" makes a new policy from it.']);
    assert.deepEqual([a.get('schedule-modal').style.display, a.get('end-time').value, data(POLICIES).schedules.map((p) => p.schedule_name)], ['block', '17:15', ['Late']]);
    await settle(await a.page.saveSchedule());
    assert.deepEqual(data(POLICIES).schedules.map((p) => [p.schedule_name, p.end_time]).sort(), [['Day', '17:15'], ['Late', '21:00']]);
});

test('page: switch, delete, all on and a drag on an older list say who was faster, and show the newer list', async (t) => {
    const acts = { switch: (p) => p.toggleScheduleStatus(1, false), delete: (p) => p.deleteSchedule(1), all: (p) => p.disableAllSchedules(), order: (p) => p.resetPolicyOrder(), drag: (p) => { p.restorePolicyOrder = () => {}; return p.savePolicyOrder(['2', '1'], ['1', '2'], null); } };
    for (const [kind, act] of Object.entries(acts)) {
        const a = await opened('Ann', t);
        // Bob's change comes while the question is still open, and the page refreshes behind it
        const change = async () => { const now = await read(); await send('PUT', `${P}/1`, { ...now.schedules[0], end_time: '16:30', seen: keyOf(now, 1) }, 'Bob'); };
        if (['switch', 'drag'].includes(kind)) await change(); else a.seen.answer = async () => { a.seen.answer = null; await change(); await a.wait(60000); return true; };
        if (kind === 'drag') a.seen.shown = true; // another window is open: the refusal is told all the same
        await settle(await act(a.page));
        const told = a.seen.windows.at(-1);
        assert.equal(told.title, 'Nothing was changed: the list is newer', kind);
        const who = ['switch', 'delete'].includes(kind) ? 'Bob changed "Day" at 10:00 am, after this page had read it.\n\nHours: now 8:00 am to 4:30 pm, before 8:00 am to 6:00 pm.' : 'The list was changed after this page had read it: Bob edited "Day" at 10:00 am.';
        assert.equal(told.message, `${who}\n\nIf you still want it, do it again on the newer list.`, kind);
        assert.deepEqual([saved(1).end_time, saved(1).is_active, a.says().list], ['16:30', true, '4:30 pm'], kind);
    }
});

test('page: the three switches say what happens now, when the next change comes, and that nothing closes the kiosk again', async (t) => {
    const asks = async (act, over) => { scene(t, over); const a = pageOf('Ann'); await a.open(); a.seen.answer = () => false; await act(a); await settle(); return a.seen.windows.map((w) => w.message).join(' || ') || null; };
    const auto = (a) => { a.get('auto-mode-toggle').checked = true; return a.page.toggleServerMode(); };
    const manual = (a) => { a.get('auto-mode-toggle').checked = false; return a.page.toggleServerMode(); };
    const enable = (a) => a.page.enableAllSchedules(), disable = (a) => a.page.disableAllSchedules();
    const night = moment(28, 22), closed = { by: 'Ann', at: moment(27, 20, 20).toISOString() };
    const DAYS = '\n\nOpen hours in the next 7 days with this change:\n';
    assert.equal(await asks(auto, { mode: 'manual', closed }), 'The kiosk was closed by Ann on Sun, 27 Dec 8:20 pm. The policies take over. This opens the kiosk now. It closes again Today 6:00 pm.');
    assert.match(await asks(auto, { mode: 'manual', closed: {} }), /^The kiosk was closed by an admin\. The policies/, 'who and when are not known');
    assert.ok((await asks(auto, { mode: 'manual', now: night })).startsWith(`The policies take over. This closes the kiosk now. No Active policy covers this moment. It opens again Tomorrow 8:00 am.${DAYS}Mon, 28 Dec: 8:00 am to 6:00 pm, 8:00 pm to 9:00 pm`));
    assert.equal(await asks(auto, { mode: 'manual' }), 'The policies take over. The kiosk stays open now. It closes again Today 6:00 pm.');
    assert.equal(await asks(auto, { mode: 'manual', list: [] }), 'The policies take over. The kiosk stays open now, and nothing closes it again: with no enabled policy it is open day and night.');
    assert.equal(await asks(disable, { now: night }), 'This opens the kiosk now, and nothing closes it again: with no enabled policy it is open day and night.');
    assert.equal(await asks(disable), 'The kiosk stays open now, and nothing closes it again: with no enabled policy it is open day and night.');
    assert.equal(await asks(disable, { mode: 'manual' }), 'Manual mode is on, so nothing changes now. In automatic mode the kiosk is then open day and night, because no policy closes it.');
    assert.equal(await asks(enable, { now: night }), 'The kiosk stays closed now. It opens again Tomorrow 8:00 am.');
    assert.equal(await asks(enable, { mode: 'manual' }), 'Manual mode is on, so nothing changes now. The policies count again in automatic mode.');
    assert.equal(await asks(manual), null);
    assert.equal(await asks(manual, { closed }), 'The kiosk was closed by Ann on Sun, 27 Dec 8:20 pm, and nobody has pressed Start kiosk since. This closes the kiosk now, until somebody presses Start kiosk.');
    assert.equal(await asks(manual, { now: night }), 'This opens the kiosk now, and nothing closes it again: in manual mode you close it yourself.');
    assert.equal(await asks(manual, { closed, now: night }), 'The kiosk was closed by Ann on Sun, 27 Dec 8:20 pm, and nobody has pressed Start kiosk since. The kiosk stays closed now, until somebody presses Start kiosk.');
    const off = (id) => (a) => a.page.toggleScheduleStatus(id, false);
    const LESS = 'Changed in the next 7 days: Mon, 28 Dec to Sun, 3 Jan 2027 open from 8:00 am to 6:00 pm.', COUNTS = 'Manual mode is on, so this counts only once automatic mode is on.';
    assert.deepEqual([await asks(off(2)), await asks(off(2), { mode: 'manual' })], [LESS, `${LESS} ${COUNTS}`]);
    // it takes nothing away: an other one covers its hours, a Stop, and one that is switched on
    const inside = policy(5, 'Inside', { start_time: '09:00', end_time: '12:00' }), later = policy(6, 'Later', { action: 'stop', start_time: '16:00', end_time: '17:00', is_active: false });
    assert.deepEqual([await asks(off(5), { list: [inside, DAY] }), await asks(off(6), { list: [{ ...later, is_active: true }, DAY] }), await asks((a) => a.page.toggleScheduleStatus(2, true), { list: [DAY, { ...LATE, is_active: false }] })], [null, null, null]);
    assert.equal(await asks((a) => a.page.toggleScheduleStatus(6, true), { list: [later, DAY] }), 'Changed in the next 7 days: Mon, 28 Dec to Sun, 3 Jan 2027 open from 8:00 am to 4:00 pm and from 5:00 pm to 6:00 pm.');
    assert.equal(await asks(off(1), { list: [DAY] }), 'The kiosk stays open now, and nothing closes it again: with no enabled policy it is open day and night.');
    assert.equal(await asks(off(1), { list: [DAY], now: night }), 'This opens the kiosk now, and nothing closes it again: with no enabled policy it is open day and night.');
    const closing = await asks(off(1));
    assert.match(closing, /^This closes the kiosk now\. No Active policy covers this moment\. It opens again Today 8:00 pm\./);
    assert.doesNotMatch(closing, /Changed in/, 'the hours of the next 7 days stand there already');
    const NOON = policy(6, 'Noon', { action: 'stop', start_time: '09:00', end_time: '12:00' });
    assert.equal(await asks(off(6), { list: [NOON, DAY] }), 'This opens the kiosk now. It closes again Today 6:00 pm.');
    let stands, moved;
    const drag = (a) => { moved = a; a.page.restorePolicyOrder = (ol, ids) => { stands = ids; }; return a.page.savePolicyOrder(['6', '1'], ['1', '6'], null); };
    assert.match(await asks(drag, { list: [DAY, NOON] }), /^This closes the kiosk now\. "Noon" decides this moment\. It opens again Today 12:00 pm\./);
    assert.deepEqual([stands, data(POLICIES).schedules.map((p) => p.id), moved.seen.toasts], [['1', '6'], [1, 6], []], 'the row goes back, and a No is no error');
    assert.equal(await asks((a) => a.page.deleteSchedule(1), { list: [DAY], now: night }), 'This cannot be undone.\n\nThis opens the kiosk now, and nothing closes it again: with no enabled policy it is open day and night.');
    assert.equal(await asks((a) => a.page.deleteSchedule(2)), `This cannot be undone.\n\n${LESS}`);
    assert.equal(await asks((a) => a.page.deleteSchedule(5), { list: [inside, DAY] }), 'This cannot be undone.', 'it takes nothing away');
    const months = (id, which) => policy(id, which, { schedule_type: 'monthly', months: which });
    assert.match(await asks((a) => a.page.deleteSchedule(8), { list: [months(7, '1,12'), months(8, '3')] }), /^This cannot be undone\.\n\nThe kiosk is then closed for \d+ days in a row, from .* to .*\.$/, 'a month that is not in the next 7 days');
    const a = await opened('Ann', t);
    Object.assign(a.seen, { gone: `${P}/check`, answer: () => false });
    for (const act of [disable, manual, off(1), drag]) await act(a);
    assert.deepEqual(a.seen.windows.map((w) => w.message), Array(4).fill('What this does to the kiosk now could not be checked.'));
    // without the permission or the sign in the server refuses the change itself, so nothing is asked
    const asked = async (status) => { a.seen.windows.length = 0; a.page.policyRequest = async () => { throw Object.assign(new Error('x'), { status }); }; await a.page.policyConfirmClose({ kind: 'disable-all' }, { title: 'x' }); return a.seen.windows.length; };
    assert.deepEqual([await asked(400), await asked(401), await asked(403), await asked(503)], [0, 0, 0, 1]);
});

test('page: a window whose words are not true any more when its button is pressed asks again', async (t) => {
    const mode = (to, who) => send('POST', '/server/mode', { mode: to }, who);
    const cases = [
        [{ mode: 'manual', now: moment(28, 22) }, (p) => p.disableAllSchedules(), () => mode('auto', 'Bob'), /^Manual mode is on, so nothing changes now/, /^This opens the kiosk now, and nothing closes it again/],
        [{ list: [policy(6, 'Noon', { action: 'stop', start_time: '09:00', end_time: '12:00' }), DAY] }, (p) => p.toggleScheduleStatus(6, false), () => mode('manual', 'Bob'), /^This opens the kiosk now/, /^Manual mode is on, so nothing changes now/]
    ];
    for (const [over, act, change, first, second] of cases) {
        const a = await opened('Ann', t, over);
        a.seen.answer = async () => { if (a.seen.windows.length === 1) await change(); return a.seen.windows.length === 1; };
        await settle(await act(a.page));
        assert.equal(a.seen.windows.length, 2);
        assert.match(a.seen.windows[0].message, first);
        assert.match(a.seen.windows[1].message, second);
        assert.ok(data(POLICIES).schedules.every((p) => p.is_active), 'not confirmed, so nothing was changed');
    }
});

test('page: a quick second change is made on the list that the first one gave, and is not refused', async (t) => {
    const a = await opened('Ann', t, { list: [DAY, LATE, SHUT] });
    a.page.restorePolicyOrder = () => {};
    await settle(await Promise.all([a.page.policySwitch(2, false), a.page.policySwitch(2, true), a.page.savePolicyOrder(['2', '1', '3'], ['1', '2', '3'], null), a.page.policySwitch(2, false)]));
    assert.deepEqual([data(POLICIES).schedules.map((p) => [p.id, p.is_active]), a.seen.windows.splice(0).map((w) => w.title)], [[[2, false], [1, true], [3, true]], ['Disable "Late"?', 'Disable "Late"?']]);
    const refused = () => a.seen.windows.splice(0).filter((w) => w.title.startsWith('Nothing was changed')).length;
    for (const [act, id] of [['enableAllSchedules', 2], ['resetPolicyOrder', 2], ['disableAllSchedules', 2], ['enableAllSchedules', 1]]) {
        const quick = a.page.policySwitch(id, true);
        await a.page[act]();
        if (act === 'resetPolicyOrder') await a.page.enableAllSchedules();
        await settle(await Promise.all([quick, a.page.policySwitch(2, false)]));
        assert.equal(refused(), 0, act);
    }
    // still refused: a row moved on another order than the one of now, and a change of somebody else in between
    const ids = data(POLICIES).schedules.map((p) => String(p.id));
    await settle(await a.page.savePolicyOrder(ids, [...ids].reverse(), null));
    assert.equal(refused(), 1);
    const quick = a.page.policySwitch(2, true);
    await send('PUT', `${P}/2`, { ...saved(2), start_time: '19:00', seen: keyOf(await read(), 2) }, 'Bob');
    await settle(await quick);
    assert.deepEqual([saved(2).is_active, refused()], [false, 1]);
});

test('page: a switch that was refused or not confirmed goes back to what the server has', async (t) => {
    const a = await opened('Ann', t, { mode: 'manual' });
    a.seen.answer = () => false;
    a.seen.gone = '/server/automation';
    a.get('auto-mode-toggle').checked = true;
    await settle(await a.page.toggleServerMode());
    assert.deepEqual([a.get('auto-mode-toggle').checked, data(MODE).mode], [false, 'manual']);
    const b = await opened('Ann', t);
    b.seen.answer = () => false;
    const { drawn } = b.get('policy-list');
    await settle(await b.page.toggleScheduleStatus(1, false));
    assert.deepEqual([b.get('policy-list').drawn, saved(1).is_active], [drawn + 1, true]);
    b.seen.answer = null;
    b.seen.gone = `${P}/1/toggle`;
    await settle(await b.page.toggleScheduleStatus(1, false));
    assert.deepEqual([b.get('policy-list').drawn, saved(1).is_active, b.seen.toasts.at(-1)], [drawn + 2, true, ['no network', 'error']]);
    // pressed twice while the check is on its way: one window, and the second press does nothing
    for (const act of ['deleteSchedule', 'enableAllSchedules', 'disableAllSchedules', 'resetPolicyOrder']) {
        const { length } = b.seen.windows;
        b.seen.answer = async () => { await b.page[act](1); return false; };
        await b.page[act](1);
        assert.equal(b.seen.windows.length, length + 1, act);
    }
});

test('page: the calendar writes its times like the list under it, and a period up to the end of the day ends at midnight', async (t) => {
    const a = await opened('Ann', t, { list: [policy(1, 'Day', { start_time: '09:30', end_time: '18:30' }), policy(2, 'Late', { start_time: '20:15', end_time: '00:00' })] });
    assert.match(plain(a.get('policy-calendar').innerHTML), /28 Day Late 9:30 am to 6:30 pm, 8:15 pm to midnight/);
    await settle(a.page.setPolicyView('week'));
    assert.match(a.get('policy-preview').innerHTML, /aria-label="Today, 8:15 pm to midnight: Late, kiosk runs, priority 2"/);
    assert.match(plain(a.get('policy-preview').innerHTML), /midnight ?6 am ?noon ?6 pm ?midnight/);
});

test('page: the calendar claims nothing about past days, in the month and in the week', async (t) => {
    const a = await opened('Ann', t);
    const days = () => a.get('policy-calendar').innerHTML.split('<button').slice(1).map((day) => [/is-past/.test(day), plain(`<${day}`), /aria-label="([^"]*)"/.exec(day)[1]]);
    const SAYS = 'The policies of now, from today on. ';
    assert.equal(days().length, 31);
    for (const [i, [past, words, label]] of days().entries()) {
        assert.deepEqual([past, words], i < 27 ? [true, String(i + 1)] : [false, `${i + 1} Day Late 8:00 am to 6:00 pm, 8:00 pm to 9:00 pm`], `day ${i + 1}`);
        if (i < 27) assert.match(label, /^\S+, \d+ December: a past day\. Open this week\.$/);
    }
    assert.ok(a.text('policy-preview-text').startsWith(SAYS));
    await settle(a.page.shiftPolicyView(1));
    assert.equal(a.text('policy-preview-text'), 'The policy that decides each day. Click a day to see its hours.', 'no past day in January');
    await settle(a.page.shiftPolicyView(-2));
    assert.deepEqual([days().filter(([past, words]) => past && /^\d+$/.test(words)).length, a.get('policy-legend').hidden, a.text('policy-preview-text').startsWith(SAYS)], [30, true, true]);
    await settle(a.page.openPolicyWeek('2026-12-25'));
    const rows = a.get('policy-preview').innerHTML.split('class="policy-day').slice(1).filter((row) => row.includes('policy-track'));
    assert.deepEqual([rows.map((row) => (row.match(/policy-seg-on/g) || []).length), a.text('policy-preview-text').startsWith(SAYS)], [[0, 0, 0, 2, 2, 2, 2], true]);
    // a page that stays open over midnight marks the new day, also when no policy covers these days
    put(POLICIES, { schedules: [policy(9, 'Far', { schedule_type: 'specific_date', specific_date: '2027-03-01' })] });
    await settle(a.page.openPolicyWeek('2026-12-27'));
    const today = () => a.get('policy-preview').innerHTML.split('class="policy-day"').findIndex((row) => row.includes('is-today'));
    assert.equal(today(), 2);
    t.mock.timers.setTime(moment(29, 0, 1).getTime());
    await a.wait(60000);
    assert.equal(today(), 3);
    // while nothing changes, a later week is left alone too, with the words of the bar under the pointer
    await settle(a.page.openPolicyWeek('2027-02-27'));
    const { drawn } = a.get('policy-preview');
    await a.wait(60000);
    assert.equal(a.get('policy-preview').drawn, drawn);
    a.get('policy-preview').innerHTML = ''; // like the note about a damaged policy file does
    await a.wait(60000);
    assert.ok(a.get('policy-preview').innerHTML);
});

test('a planned opening more than 6 days away has its date on the Dashboard, on Maintenance and in the playback', () => {
    const NOW = moment(28, 10).getTime(), DAY_MS = 86400000;
    const { when } = vm.runInNewContext(`${admin('js/maintenanceVerdict.js')}; maintenanceVerdict`, { maintenanceDependencies: require('../../backend/features/maintenance/dependencies') });
    const near = moment(28, 9).getTime();
    assert.deepEqual([when(near, NOW), when(near + 6 * DAY_MS, NOW), when(near + 7 * DAY_MS, NOW), when(near + 17 * DAY_MS, NOW), when(near + 400 * DAY_MS, NOW), when(near - 7 * DAY_MS, NOW)],
        ['9:00 am', 'Sun 9:00 am', 'Mon, 4 Jan 9:00 am', 'Thu, 14 Jan 9:00 am', 'Tue, 1 Feb 2028 9:00 am', 'Mon, 21 Dec 9:00 am']);
    // the Dashboard card with the words of Operating Hours, both real files in one page like in the browser
    class Then extends Date { constructor(...of) { super(...(of.length ? of : [NOW])); } static now() { return NOW; } }
    const page = vm.createContext({ console, Date: Then, setInterval() {}, setTimeout() {}, performance, escapeHtmlSafe: String, uiIcon: () => '', matchMedia: () => ({ matches: true }), localStorage: { getItem: () => null },
        document: { addEventListener() {}, getElementById: () => null, querySelector: () => null, createElement: () => ({ getContext: () => null }) },
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, kiosk_running: true, kiosk: { open: false, opensAt: new Date(near + page.days * DAY_MS).toISOString() } }) }) });
    page.window = page;
    vm.runInContext(`${admin('js/historyLines.js')}\n${admin('js/serverControl.js')}\n${admin('js/dashboardWidgets.js')}\nthis.widgets = dashboardWidgets;`, page);
    const card = async (days) => { page.days = days; await page.widgets.load(page.widgets.needsOf({ type: 'kiosk', size: 'M' }), true, true); return /opens ([^<]*)/.exec(page.widgets.html({ type: 'kiosk', size: 'M' }, { w: 400, h: 500 }, 'Kiosk'))[1]; };
    const line = /const mtPlayClock = .*/.exec(admin('js/maintenance.js'))[0];
    const clock = vm.runInNewContext(`const mtPlayNow = () => ${NOW}; ${line}; mtPlayClock`);
    assert.deepEqual([clock(near - DAY_MS), clock(near - 7 * DAY_MS)], ['Sun 9:00 am', 'Mon, 21 Dec, 9:00 am']);
    return card(1).then(async (tomorrow) => assert.deepEqual([tomorrow, await card(17), await card(400)], ['tomorrow 9:00\u00a0am', 'Thu, 14 Jan 9:00\u00a0am', 'Tue, 1 Feb 2028 9:00\u00a0am'], 'and the time stays on one line'));
});

test('a kiosk server that died is still started in automatic mode, by the approved fix and by the policies', async (t) => {
    scene(t);
    const starts = [];
    t.mock.method(control, 'startKiosk', (done) => { starts.push('start'); done({ success: true, message: 'started' }); });
    t.mock.method(control, 'resolveKioskStatus', (done) => done({ running: false, status: 'stand-in' }));
    const fixes = require('../../backend/features/aiops/fixes');
    let fixer = null;
    t.mock.method(fixes, 'createFixer', (options) => { fixer = options; return {}; });
    require('../../backend/features/aiops/engine').createRunner({ store: () => ({}), advisor: () => ({}), faultMail: () => ({}) });
    assert.equal((await send('POST', '/server/start')).status, 409, 'the button of an older page');
    assert.deepEqual([await fixer.stillNeeded['start-kiosk'](), (await fixer.actions['start-kiosk']()).success, starts.length], [true, true, 1]);
    control.noteStartAttempt(moment(28, 9).getTime()); // longer ago than the gap between two starts
    start().tick(new Date());
    assert.equal(starts.length, 2, 'the minute check of the policies');
});

test('no test here started a program or asked the network', () => {
    assert.deepEqual(touched, []);
});
// <Jun Kai end>
