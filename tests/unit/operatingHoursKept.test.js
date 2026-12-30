// Owner: Role 3, Jun Kai.
// Unit tests for the operating hours while one of their files cannot be read: the policies, the mode with the Close kiosk
// mark, and the History. A running server goes on with what it read last. A server that never read them leaves the kiosk
// open, starts and records nothing because of that, and saves nothing over them. The real modules, routes and page code on
// a temp folder; everything that could start a program or ask the network is a stand-in. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const childProcess = require('child_process');

// first of all, and for as long as this file runs: no program is started and the kiosk's port is never asked
const touched = [];
for (const name of ['exec', 'spawn', 'execFile', 'fork', 'execSync', 'spawnSync', 'execFileSync']) childProcess[name] = (...args) => { touched.push(`${name} ${args[0]}`); throw new Error('a test started a program'); };
require('http').get = (url) => { touched.push(`get ${url}`); throw new Error('a test asked the network'); };

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hours-kept-'));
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
const changes = require('../../backend/features/serverControl/policyChanges');
const runLog = require('../../backend/features/serverControl/runLog');
const adminRoutes = require('../../backend/features/admin/routes');
const { createRunner } = require('../../backend/features/aiops/engine');

let started = 0;
control.resolveKioskStatus = (done) => done({ running: false, status: 'stand-in' });
control.startKiosk = (done) => { started++; done({ success: true, message: 'started' }); };
control.hibernateNow = () => { touched.push('hibernate'); };
let lines = [];
for (const level of ['log', 'info', 'warn', 'error', 'debug']) console[level] = (...args) => lines.push(args.map(String).join(' '));

const POLICIES = 'kiosk-schedules.json';
const MODE = 'server-control-mode.json';
const HISTORY = 'server-automation.json';
const CHANGES = 'policy-changes.json';
const copy = (value) => JSON.parse(JSON.stringify(value));
const policy = (id, name, over = {}) => ({ id, schedule_name: name, action: 'active', schedule_type: 'daily', start_time: '08:00', end_time: '18:00', is_active: true, ...over });
const LIST = [policy(1, 'Lunch', { action: 'stop', start_time: '12:00', end_time: '13:00' }), policy(2, 'Day')];
const at10pm = new Date(2026, 11, 28, 22, 0);
const at10am = new Date(2026, 11, 28, 10, 0);
const BROKEN = { empty: '', 'cut off': '{"sched', 'not JSON': 'hello', 'a list': '[1, 2]', null: 'null', zeros: '\0'.repeat(200), words: '{"schedules": "none", "mode": "on", "events": "none"}', 'a hole in the list': '{"schedules": [null], "mode": null, "events": [null]}' };

const put = (name, value) => fs.writeFileSync(at(name), typeof value === 'string' ? value : JSON.stringify(value));
const text = (name) => (fs.existsSync(at(name)) ? fs.readFileSync(at(name), 'utf8') : null);
const data = (name) => JSON.parse(text(name));
const names = () => data(POLICIES).schedules.map((p) => p.schedule_name);
const copies = (name) => fs.readdirSync(DIR).filter((other) => other.startsWith(`${name.replace('.json', '')}.damaged-`));
const mode = (value, over = {}) => put(MODE, { mode: value, updated_by: 'boss', ...over });
// a server that has just started: it has read nothing yet
const restart = () => {
    for (const name of [POLICIES, MODE, HISTORY]) Object.assign(settingsFile.open(name).entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false });
    openState.reset();
};
function scene() {
    for (const file of fs.readdirSync(DIR)) fs.rmSync(at(file), { recursive: true, force: true });
    restart();
    put(POLICIES, { schedules: LIST });
    mode('auto');
    put(HISTORY, { events: [{ at: '2026-12-01T10:00:00.000Z', type: 'mode', detail: 'old line' }], lastHibernateKey: null });
    control.readSchedulesConfig();
    control.readModeConfig();
    control.readAutomation();
    started = 0;
    lines = [];
}
function hold(t, name) {
    const real = fs.readFileSync;
    const holding = t.mock.method(fs, 'readFileSync', (file, ...rest) => {
        if (String(file) === at(name)) throw Object.assign(new Error('EBUSY: made up'), { code: 'EBUSY' });
        return real(file, ...rest);
    });
    return () => holding.mock.restore();
}
// the scheduler of a server that has just started
function newScheduler() {
    const file = require.resolve('../../backend/features/serverControl/scheduler');
    delete require.cache[file];
    return require(file);
}
const session = { user: { id: 1, username: 'tester', role: 'system_admin' } };
// a change is sent like a page does that has just read the list: with the key of what it saw (policyChanges.newer)
function seenBy(method, url) {
    const id = Number(url.split('/')[2]);
    if (!url.startsWith('/server-schedules/') || method === 'GET' || url.endsWith('/again')) return {};
    const { key, schedules } = require('../../backend/features/serverControl/policyChanges').forPage(control.readSchedulesConfig().schedules);
    return { seen: id ? schedules.find((p) => p.id === id)?.key : key };
}
function send(method, url, change = {}, query = {}) {
    const body = { ...seenBy(method, url), ...change };
    return new Promise((resolve, reject) => {
        const finished = [];
        const req = { method, url, originalUrl: url, body, query, headers: { 'user-agent': 'unit test' }, ip: '127.0.0.1', connection: {}, sessionID: 'one', session, get() { return undefined; } };
        const res = {
            statusCode: 200, headersSent: false, set() { return res; }, setHeader() {}, getHeader() {}, on(kind, done) { if (kind === 'finish') finished.push(done); return res; },
            status(code) { res.statusCode = code; return res; },
            json(value) { finished.forEach((done) => done()); resolve({ status: res.statusCode, body: copy(value) }); return res; }
        };
        adminRoutes.handle(req, res, (error) => reject(error || new Error(`no route for ${method} ${url}`)));
    });
}
const NEW = { schedule_name: 'New', action: 'active', schedule_type: 'daily', start_time: '09:00', end_time: '10:00' };
const WRITERS = {
    'a new policy': ['POST', '/server-schedules', NEW], 'an edit': ['PUT', '/server-schedules/2', { schedule_name: 'Day 2' }], 'a new order': ['POST', '/server-schedules/reorder', { order: 'default' }],
    'a delete': ['DELETE', '/server-schedules/2'], 'a switch': ['PUT', '/server-schedules/2/toggle', { is_active: false }], 'enable all': ['POST', '/server-schedules/enable-all'], 'disable all': ['POST', '/server-schedules/disable-all']
};
const openAt = (now) => openState.work({ now }).open;
// what the Operating Hours page is told about the files, and a press of its button right after that
const filesNow = async () => (await send('GET', '/server/automation')).body.files;
const pressAgain = async () => send('POST', '/server-schedules/again', { key: ((await filesNow()).again || {}).key });
const events = () => control.readAutomation().events.map((e) => e.type);
// what a server that has just started can find: each gives the function that ends it
const COLD = {
    'cut off': (name) => { put(name, '{"cut'); return () => {}; }, held: (name, t) => hold(t, name),
    deleted: (name) => { put(name, '{"cut'); control.readSchedulesConfig(); control.readModeConfig(); fs.rmSync(at(name)); return () => {}; }
};

test('a running server keeps its opening hours, and a new policy never loses the others', async (t) => {
    for (const [kind, broken] of Object.entries(BROKEN)) {
        scene();
        put(POLICIES, broken);
        assert.deepEqual([openAt(at10am), openAt(at10pm)], [true, false], kind);
        assert.equal(openState.hoursKnown(), true);
        const { problem, held, builtIn } = control.fileNotes().policies;
        assert.match(problem, /^The policy file \(kiosk-schedules\.json\) could not be read: it is cut off or damaged\. The kiosk goes on with the policies it read last\. After a restart they are not known and in automatic mode the kiosk stays open\. Save the policies again on Operating Hours to make a new file\.$/);
        assert.deepEqual([held, builtIn], [false, false]);
        assert.equal((await send('POST', '/server-schedules', NEW)).status, 200);
        assert.deepEqual([names().sort(), copies(POLICIES).length, control.fileNotes().policies.problem], [['Day', 'Lunch', 'New'], 1, null], kind);
        assert.equal(fs.readFileSync(at(copies(POLICIES)[0]), 'utf8'), broken);
    }
    scene();
    fs.rmSync(at(POLICIES));
    assert.deepEqual([openAt(at10pm), text(POLICIES)], [false, null], 'a read writes no empty list');
    for (const [kind, [method, url, body]] of Object.entries(WRITERS)) {
        scene();
        const before = text(POLICIES);
        const letGo = hold(t, POLICIES);
        const refused = await send(method, url, body);
        assert.equal(openAt(at10pm), false);
        letGo();
        assert.deepEqual([refused.status, refused.body.error, text(POLICIES)], [500, 'The policy file could not be saved, because another program has it open. Try again in a minute.', before], kind);
        assert.equal((await send(method, url, body)).status, 200, `${kind}, a moment later`);
    }
});

test('a server that never read the policies leaves the kiosk open, switches nothing and refuses every change with the reason', async (t) => {
    for (const [kind, start] of Object.entries(COLD)) {
        scene();
        restart();
        const letGo = start(POLICIES, t);
        const scheduler = newScheduler();
        for (const now of [at10am, at10pm, new Date(2026, 11, 28, 18, 0, 10), at10pm]) scheduler.tick(now);
        assert.deepEqual([openAt(at10pm), openState.hoursKnown(), events(), started], [true, false, ['mode'], 0], kind);
        for (const [writer, [method, url, body]] of Object.entries(WRITERS)) {
            const { status, body: answer } = await send(method, url, body);
            assert.equal(status, 409, `${kind}: ${writer}`);
            assert.match(answer.error, kind === 'held' ? /^The policy file .* could not be opened just now\. Try again in a minute\.$/ : /A change now would save a list without the policies in it\. Save the policies again on Operating Hours first\.$/);
        }
        assert.deepEqual([(await send('GET', '/server-schedules')).body.unknown, (await send('GET', '/server-schedules/preview')).status], [true, 503]);
        letGo();
        assert.deepEqual([text(POLICIES), copies(POLICIES)], [{ 'cut off': '{"cut', held: JSON.stringify({ schedules: LIST }), deleted: null }[kind], []]);
        put(POLICIES, { schedules: LIST });
        assert.deepEqual([openAt(at10pm), openState.hoursKnown()], [false, true], 'known again as soon as the file is good');
        scheduler.tick(at10am);
        assert.ok(!events().includes('on'), 'on hours did not begin at that moment');
    }
    scene();
    fs.rmSync(at(POLICIES));
    restart();
    assert.deepEqual([(await send('GET', '/server-schedules')).body.unknown, openState.hoursKnown()], [false, true], 'a new kiosk has no policies, and knows it');
    assert.equal((await send('POST', '/server-schedules', NEW)).status, 200);
});

test('the policies are saved again with one button: the ones read last, or after a restart the ones after the last change', async (t) => {
    const file = filesNow;
    scene();
    assert.equal((await file()).again, null);
    assert.equal((await pressAgain()).status, 409, 'nothing to repair');
    await send('POST', '/server-schedules', NEW);
    const saved = names();
    const recorded = data(CHANGES).changes.length;
    put(POLICIES, '{"cut');
    const warm = (await file()).again;
    assert.deepEqual([warm.label, warm.ask, typeof warm.key], ['Save these policies again', null, 'string']);
    assert.equal((await pressAgain()).status, 200);
    assert.deepEqual([names(), (await file()).again], [saved, null]);

    put(POLICIES, '{"cut');
    restart();
    const { label, ask } = (await file()).again;
    assert.equal(label, 'Put 3 policies back');
    assert.match(ask, /^This is the list after the last change kept on this PC, from .* by tester: .*New.*\. In automatic mode the kiosk follows it at once, so it may close now\.$/);
    assert.equal(openAt(at10pm), true);
    assert.equal((await pressAgain()).status, 200);
    assert.deepEqual([names(), openAt(at10pm), data(CHANGES).changes.length, copies(POLICIES).length > 0], [saved, false, recorded, true], 'putting them back is no change that could be undone');

    put(POLICIES, '{"cut');
    restart();
    const letGo = hold(t, CHANGES);
    assert.equal((await file()).again, null, 'the last change can be read in a moment');
    letGo();
    const heldFile = hold(t, POLICIES);
    assert.equal((await file()).again, null, 'a held file is not saved over');
    heldFile();
    for (const lost of ['{"cut', '{"changes": [{"id": 1}]}', '{"changes": [null]}', '{"changes": [{"id": 1, "after": [null]}]}', null]) {
        if (lost) put(CHANGES, lost); else fs.rmSync(at(CHANGES));
        const { again, policies } = await file();
        assert.equal(again, null, 'nobody knows how many policies there were, so no empty list is offered');
        assert.match(policies.problem, /Save the policies again on Operating Hours to make a new file\. If that page has no button for it, ask the person who looks after the kiosk to put the file back\.$/);
        assert.deepEqual([(await pressAgain()).status, text(POLICIES)], [409, '{"cut']);
    }
    // the way out without a list: the built in file is put in its place while the server runs
    put(POLICIES, fs.readFileSync(path.join(__dirname, '../../backend/config/defaults', POLICIES), 'utf8'));
    assert.deepEqual([(await send('POST', '/server-schedules', NEW)).status, names(), openState.hoursKnown()], [200, ['New'], true]);
    // the last change on record left no policy: then it is known how many there were
    put(CHANGES, { changes: [{ id: 1, at: '2026-12-24T10:00:00Z', who: 'boss', before: LIST, after: [] }] });
    put(POLICIES, '{"cut');
    restart();
    assert.equal((await file()).again.label, 'Put 0 policies back');
    put(CHANGES, { changes: [{ id: 1, at: '2026-12-24T10:00:00Z', who: 'boss', after: [policy(9, 'Shut', { action: 'stop', start_time: '00:00', end_time: '00:00' })] }] });
    put(POLICIES, '{"cut');
    restart();
    const before = openState.current().open;
    await pressAgain();
    assert.deepEqual([before, openState.current().open], [true, false], 'the kiosk page hears of it at once');
});

test('the button saves only the list that the page showed', async () => {
    const CHANGED = 'This list has changed in the meantime. Load the page again.';
    // the newest change on record is older than the list, because a later one could not be written down
    const older = { changes: [{ id: 1, at: '2026-12-24T10:00:00Z', who: 'boss', before: LIST, after: [policy(3, 'Old'), policy(4, 'Older')] }] };
    for (const [kind, onRecord] of Object.entries({ 'an older list': older, 'no list': null, 'the same number of policies': { changes: [{ ...older.changes[0], after: [LIST[0], policy(2, 'Day', { end_time: '19:00' })] }] } })) {
        scene();
        if (onRecord) put(CHANGES, onRecord);
        put(POLICIES, '{"cut');
        const { key } = (await filesNow()).again;
        restart(); // from here on only the list on record is known
        for (const sent of [{ key }, {}, { key: null }]) {
            const { status, body } = await send('POST', '/server-schedules/again', sent);
            assert.deepEqual([status, body.error, text(POLICIES), copies(POLICIES)], [409, CHANGED, '{"cut', []], kind);
        }
    }
    // the question is still open while the list on record breaks
    scene();
    put(CHANGES, older);
    put(POLICIES, '{"cut');
    restart();
    const asked = (await filesNow()).again;
    assert.equal(asked.label, 'Put 2 policies back');
    put(CHANGES, '{"cut');
    assert.deepEqual([(await send('POST', '/server-schedules/again', { key: asked.key })).status, text(POLICIES)], [409, '{"cut']);
    put(CHANGES, older);
    assert.deepEqual([(await send('POST', '/server-schedules/again', { key: asked.key })).status, names()], [200, ['Old', 'Older']]);
});

test('a policy file that was deleted and made new by the other server: the last list is offered, and nothing on a new kiosk', async () => {
    const DEFAULT = fs.readFileSync(path.join(__dirname, '../../backend/config/defaults', POLICIES), 'utf8');
    const lastList = { changes: [{ id: 1, at: '2026-12-24T10:00:00Z', who: 'boss', before: [], after: LIST }] };
    for (const [kind, fresh] of Object.entries({ 'the built in file': DEFAULT, 'a file without a date': '{"schedules": []}', 'no file': null })) {
        for (const running of [true, false]) {
            if (running && !fresh) continue; // that one is missed, see above
            scene();
            put(CHANGES, lastList);
            if (fresh) put(POLICIES, fresh); else fs.rmSync(at(POLICIES));
            if (!running) restart();
            const { again, policies } = await filesNow();
            assert.equal(again && again.label, 'Put 2 policies back', `${kind}, ${running ? 'the server runs' : 'after a restart'}`);
            assert.match(again.ask, /^This is the list after the last change kept on this PC, from .* by boss: Lunch, Day\. In automatic mode the kiosk follows it at once, so it may close now\.$/);
            assert.equal(policies.problem, 'The policy file (kiosk-schedules.json) has no policies in it, but nobody saved it like that. It was probably deleted. The last list is still kept on this PC: put it back, or add the policies again.');
            assert.equal((await pressAgain()).status, 200);
            const { again: after, policies: note } = await filesNow();
            assert.deepEqual([names(), openAt(at10pm), after, note.problem], [['Lunch', 'Day'], false, null, null], kind);
            assert.deepEqual(data(CHANGES), lastList, 'putting them back is no change that could be undone');
        }
    }
    // a new kiosk, or one where the last change left no policy
    for (const onRecord of [null, '{"cut', { changes: [] }, { changes: [{ id: 1, at: '2026-12-24T10:00:00Z', who: 'boss', before: LIST, after: [] }] }]) {
        scene();
        if (onRecord) put(CHANGES, onRecord);
        put(POLICIES, DEFAULT);
        restart();
        const { again, policies } = await filesNow();
        assert.deepEqual([again, policies.problem, (await pressAgain()).status], [null, null, 409]);
    }
    // policies typed into the file by hand have no date either, and they are in force
    scene();
    put(CHANGES, { changes: [{ id: 1, at: '2026-12-24T10:00:00Z', who: 'boss', before: LIST, after: [policy(3, 'Old')] }] });
    assert.deepEqual([(await filesNow()).again, (await pressAgain()).status, names()], [null, 409, ['Lunch', 'Day']]);
    // an administrator deleted every policy on the page, and the last one of these changes could not be written down
    scene();
    await send('DELETE', '/server-schedules/1');
    const onRecord = text(CHANGES);
    await send('DELETE', '/server-schedules/2');
    put(CHANGES, onRecord);
    assert.deepEqual([names(), (await filesNow()).again], [[], null], 'emptied on purpose');
    restart();
    assert.equal((await filesNow()).again, null);
});

test('"has not opened yet today" is only said while the History is known', () => {
    const says = () => openState.notOpenedYet({ env: {}, readMode: () => 'manual', readClosed: () => ({ by: 'x', at: '2026-12-01T00:00:00.000Z' }) });
    scene();
    assert.equal(says(), true, 'closed by hand since the first of December');
    put(HISTORY, '{"events": [{"at"');
    assert.equal(says(), true, 'cut off just now: this server still knows the lines from before');
    restart();
    assert.equal(says(), false, 'after a restart nobody knows whether it was open today');
    control.recordEvent('start-ok', 'made up');
    assert.deepEqual([data(HISTORY).events.map((e) => e.type), says()], [['history', 'start-ok'], false], 'written new today: the line about it stands in for what is lost');
    scene();
    fs.rmSync(at(HISTORY));
    restart();
    assert.equal(says(), true, 'a kiosk that has written no line yet');
});

test('an Undo never writes over policies that are not known, and a damaged list of changes is put aside', async (t) => {
    scene();
    await send('POST', '/server-schedules', NEW);
    const { id } = data(CHANGES).changes[0];
    put(POLICIES, '{"cut');
    restart();
    const cold = changes.undo(id, 'tester');
    assert.deepEqual([cold.status, text(POLICIES)], [409, '{"cut']);
    assert.match(cold.error, /Save the policies again on Operating Hours first\.$/);
    scene();
    await send('POST', '/server-schedules', NEW);
    const letGo = hold(t, POLICIES);
    const refused = changes.undo(data(CHANGES).changes[0].id, 'tester');
    letGo();
    assert.deepEqual([refused.status, refused.error, names().length], [500, 'The policy file could not be saved, because another program has it open. Try again in a minute.', 3]);
    put(POLICIES, '{"cut');
    assert.deepEqual([changes.undo(data(CHANGES).changes[0].id, 'tester').status, names()], [200, ['Lunch', 'Day']], 'a running server knows the list');
    const all = text(CHANGES);
    const letChanges = hold(t, CHANGES);
    await send('PUT', '/server-schedules/2/toggle', { is_active: false });
    letChanges();
    assert.equal(text(CHANGES), all, 'held: the older changes stay');
    put(CHANGES, all.slice(0, 100));
    assert.deepEqual([changes.readAll(), changes.pending()], [[], null]);
    await send('PUT', '/server-schedules/2/toggle', { is_active: true });
    const aside = fs.readdirSync(DIR).filter((name) => name.startsWith(`${CHANGES}.damaged-`));
    assert.deepEqual([aside.length, text(aside[0]), data(CHANGES).changes.length], [1, all.slice(0, 100), 1]);
    put(CHANGES, { changes: [null] });
    await send('PUT', '/server-schedules/2/toggle', { is_active: false });
    assert.deepEqual(data(CHANGES).changes.map((c) => c && c.who), ['tester'], 'an entry that cannot be used');
});

test('Undo and Keep say what happened while the list of changes cannot be opened or saved', async (t) => {
    const maintenance = require('../../backend/features/maintenance/routes');
    const post = (url) => new Promise((resolve, reject) => {
        const res = { statusCode: 200, status(code) { res.statusCode = code; return res; }, json: (body) => resolve({ status: res.statusCode, body: copy(body) }) };
        maintenance.handle({ method: 'POST', url, originalUrl: url, body: {}, query: {}, headers: {}, ip: '127.0.0.1', connection: {}, get() { return undefined; }, session }, res, (error) => reject(error || new Error('no route')));
    });
    // what the Maintenance page says after a press of its button
    const toasts = [];
    const js = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceIncidents.js'), 'utf8').replace(/\r\n/g, '\n');
    const page = vm.createContext({
        mi: { policy: { change: { id: 1 }, doing: null } }, mtPaint() {}, mtCheckNow() {}, miPolicyLoad() {}, showNotification: (words, kind) => toasts.push([words, kind]),
        incidentsFetch: async (url) => {
            const { status, body } = await post(url.replace('/api/admin/maintenance', ''));
            if (status !== 200) throw Object.assign(new Error(body.error), { status });
            return body;
        }
    });
    vm.runInContext(/^async function miPolicyDo[\s\S]*?\n\}$/m.exec(js)[0], page);
    // the file can be read, and Windows does not let anybody replace it
    const lock = () => {
        const real = fs.renameSync;
        const locked = t.mock.method(fs, 'renameSync', (from, to) => {
            if (String(to) === at(CHANGES)) throw Object.assign(new Error('EPERM: made up'), { code: 'EPERM', syscall: 'rename' });
            return real(from, to);
        });
        return () => locked.mock.restore();
    };
    const added = async () => { scene(); page.mi.policy = { change: { id: 1 }, doing: null }; await send('POST', '/server-schedules', NEW); };

    await added();
    const onRecord = text(CHANGES);
    let letGo = hold(t, CHANGES);
    for (const kind of ['undo', 'keep']) {
        const { status, body } = await post(`/policy-change/1/${kind}`);
        assert.deepEqual([status, body.error, names().length], [503, 'The list of Operating Hours changes cannot be opened just now. Try again in a moment.', 3], kind);
    }
    await page.miPolicyDo('undo', 1);
    assert.deepEqual(toasts.pop(), ['The list of Operating Hours changes cannot be opened just now. Try again in a moment.', 'error']);
    letGo();
    assert.equal(text(CHANGES), onRecord);
    letGo = lock();
    const kept = await post('/policy-change/1/keep');
    letGo();
    assert.deepEqual([kept.status, kept.body.error, text(CHANGES)], [500, 'The list of Operating Hours changes could not be saved. Try again in a moment.', onRecord]);

    letGo = lock();
    await page.miPolicyDo('undo', 1);
    letGo();
    assert.deepEqual([names().sort(), text(CHANGES)], [['Day', 'Lunch'], onRecord]);
    assert.deepEqual(toasts.pop(), ['Operating Hours are back as they were before the change. The list of changes could not be updated, so this Undo is not in it.', 'warning']);
    assert.deepEqual([page.mi.policy.change, page.mi.policy.undone.who, Date.now() - Date.parse(page.mi.policy.undone.at) < 60000], [null, 'tester', true]);

    await added();
    await page.miPolicyDo('undo', 1);
    assert.deepEqual(toasts.pop(), ['Operating Hours are back as they were before the change.', 'success']);
    assert.deepEqual([names().sort(), data(CHANGES).changes[1].undoOf, page.mi.policy.undone.at], [['Day', 'Lunch'], 1, data(CHANGES).changes[1].at]);
    for (const lost of ['{"cut', null]) {
        if (lost) put(CHANGES, lost); else fs.rmSync(at(CHANGES));
        for (const kind of ['undo', 'keep']) {
            const { status, body } = await post(`/policy-change/1/${kind}`);
            assert.deepEqual([status, body.error], [404, 'That Operating Hours change is no longer kept.'], kind);
        }
    }
});

test('a list that the next read could not use is never saved', async () => {
    for (const broken of [false, true]) {
        scene();
        put(CHANGES, { changes: [{ id: 1, at: '2026-12-24T10:00:00Z', who: 'boss', before: { a: 1 }, after: LIST }] });
        if (broken) put(POLICIES, '{"cut');
        const before = text(POLICIES);
        const result = changes.undo(1, 'tester');
        assert.deepEqual([result.status, result.error], [500, 'The policy file could not be saved, because the new policies cannot be used.']);
        assert.deepEqual([text(POLICIES), copies(POLICIES), openAt(at10am), openAt(at10pm)], [before, [], true, false]);
        assert.doesNotThrow(() => newScheduler().tick(at10am));
    }
    for (const [name, wrong, words] of [[MODE, { mode: 'on' }, 'mode'], [HISTORY, { events: [null] }, 'lines'], ['hardware-settings.json', [], 'settings'], ['health-settings.json', null, 'settings']]) {
        const file = settingsFile.open(name);
        assert.throws(() => file.save(wrong), { forStaff: `The ${file.entry.what} could not be saved, because the new ${words} cannot be used.` });
    }
});

test('an error in the scheduler never ends the server, and is written down once', (t) => {
    scene();
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    // a policy typed into the file by hand, with a time that is no text and cannot be made one
    put(POLICIES, JSON.stringify({ schedules: [policy(1, 'Day', { start_time: { toString: 1, valueOf: 1 } })] }));
    newScheduler().start();
    const told = () => lines.filter((line) => line.startsWith('⚠️ The policies could not be checked')).length;
    const minute = () => t.mock.timers.tick(60000);
    t.mock.timers.tick(5000);
    assert.equal(told(), 1);
    for (let i = 0; i < 5; i++) minute();
    assert.equal(told(), 1, 'not every minute');
    assert.match(lines.find((line) => line.startsWith('⚠️ The policies')), /^⚠️ The policies could not be checked: Cannot convert object to primitive value\. The server goes on and checks the policies again in a minute\. This line is not repeated while the error stays the same\.$/);
    const decide = t.mock.method(require('../../backend/features/serverControl/policies'), 'decide', () => { throw new Error('another one'); });
    for (let i = 0; i < 3; i++) minute();
    decide.mock.restore();
    for (let i = 0; i < 3; i++) minute();
    assert.equal(told(), 2, 'one line for each kind');
    put(POLICIES, { schedules: [policy(1, 'All day', { start_time: '00:00', end_time: '00:00' })] });
    // it goes on: the kiosk server does not answer, so the policies start it
    control.noteStartAttempt(0);
    minute();
    assert.deepEqual([told(), started], [2, 1]);
    put(POLICIES, JSON.stringify({ schedules: [policy(1, 'Day', { start_time: { toString: 1, valueOf: 1 } })] }));
    minute();
    assert.equal(told(), 3, 'it came back after a good minute');

    // the answers of the kiosk server come later, outside of the check itself
    put(POLICIES, { schedules: [policy(1, 'All day', { start_time: '00:00', end_time: '00:00' })] });
    let answer;
    t.mock.method(control, 'resolveKioskStatus', (done) => { answer = done; });
    let startAnswer;
    t.mock.method(control, 'startKiosk', (done) => { startAnswer = done; });
    control.noteStartAttempt(0);
    minute();
    answer({ running: false });
    t.mock.method(control, 'recordEvent', () => { throw new Error('no line'); });
    for (let i = 0; i < 2; i++) {
        assert.doesNotThrow(() => startAnswer({ success: true, message: 'started' }));
        assert.doesNotThrow(() => answer({ running: false }));
    }
    assert.deepEqual([lines.filter((line) => line.startsWith('⚠️ The kiosk server could not be started by the policies: no line.')).length, lines.filter((line) => line.startsWith('⚠️ The start of the kiosk server could not be written down: no line.')).length], [1, 1]);
});

test('the policies start the kiosk server only when it does not answer, and never in a dry run', (t) => {
    scene();
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    put(POLICIES, { schedules: [policy(1, 'All day', { start_time: '00:00', end_time: '00:00' })] });
    const startsWith = (setting, running) => {
        process.env.KIOSK_AUTOMATION = setting;
        const asked = t.mock.method(control, 'resolveKioskStatus', (done) => done({ running, status: 'stand-in' }));
        started = 0;
        const had = events().length;
        try {
            newScheduler().start();
            control.noteStartAttempt(0);
            t.mock.timers.tick(5000);
        } finally { process.env.KIOSK_AUTOMATION = 'on'; asked.mock.restore(); t.mock.timers.reset(); t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] }); }
        return [started, control.readAutomation().events.slice(had).map((e) => [e.type, e.dryRun])];
    };
    assert.deepEqual(startsWith('on', true), [0, []], 'it answers');
    assert.deepEqual(startsWith('dry-run', false), [0, [['start', true]]], 'only written down');
    assert.deepEqual(startsWith('on', false), [1, [['start', false], ['start-ok', false]]]);
});

test('the kiosk page follows the clock at once when it is put back', () => {
    scene();
    const HALF_PAST_FIVE = new Date(2026, 11, 28, 17, 30).getTime();
    const SIX = new Date(2026, 11, 28, 18, 0, 30).getTime();
    assert.deepEqual([openState.current(SIX).open, openState.current(HALF_PAST_FIVE).open], [false, true], 'closing time was an hour off');
    openState.reset();
    const EIGHT = new Date(2026, 11, 28, 8, 0, 30).getTime();
    assert.deepEqual([openState.current(EIGHT).open, openState.current(EIGHT - 3600000).open], [true, false], 'opening time as well');
    openState.reset();
    const ask = [SIX, SIX + 4000, SIX - 4000].map((now) => openState.current(now));
    assert.ok(ask[1] === ask[0] && ask[2] === ask[0], 'within 5 seconds it is still the same answer');
});

test('the list of changes is on the disk before it gets its name, because it is the spare copy of the policies', async (t) => {
    scene();
    const real = fs.writeFileSync;
    const flushed = [];
    t.mock.method(fs, 'writeFileSync', (file, content, options) => {
        if (String(file).startsWith(at(CHANGES))) flushed.push(Boolean(options && options.flush));
        return real(file, content, options);
    });
    await send('POST', '/server-schedules', NEW);
    changes.keep(1, 'tester');
    assert.deepEqual([flushed, data(CHANGES).changes.length], [[true, true], 1]);
});

test('a running server keeps the mode and the Close kiosk mark', async (t) => {
    for (const [kind, broken] of [...Object.entries(BROKEN), ['a mark that is a word', '{"mode": "manual", "kioskClosed": "false"}']]) {
        scene();
        put(MODE, broken);
        assert.deepEqual([control.readModeConfig().mode, openAt(at10pm)], ['auto', false], kind);
        assert.match(control.fileNotes().mode.problem, /^The mode file \(server-control-mode\.json\) could not be read: it is cut off or damaged\. The kiosk goes on with the mode it read last\. After a restart the mode is not known and the kiosk stays open\. Save the mode again on Operating Hours to make a new file\.$/);
        mode('manual', { kioskClosed: { by: 'boss' } });
        assert.equal(openAt(at10am), false);
        put(MODE, broken);
        assert.deepEqual([openAt(at10am), openState.work({ now: at10am }).byAdmin], [false, true], `${kind}: closed by an admin`);
    }
    scene();
    let letGo = hold(t, MODE);
    assert.equal((await send('POST', '/server/close')).status, 409, 'automatic mode, as before');
    letGo();
    assert.equal(data(MODE).mode, 'auto');
    scene();
    mode('manual');
    control.readModeConfig();
    letGo = hold(t, MODE);
    const held = await send('POST', '/server/close');
    letGo();
    assert.deepEqual([held.status, held.body.error, data(MODE).kioskClosed], [500, 'The mode file could not be saved, because another program has it open. Try again in a minute.', undefined]);
    put(MODE, '{"cut');
    assert.equal((await send('POST', '/server/close')).status, 200);
    assert.deepEqual([data(MODE).mode, data(MODE).kioskClosed.by, copies(MODE).length], ['manual', 'tester', 1]);

    const before = events();
    letGo = hold(t, MODE);
    const start = await send('POST', '/server/start');
    letGo();
    assert.deepEqual([start.status, start.body.error, events(), started], [500, 'The mode file could not be saved, because another program has it open. Try again in a minute.', before, 0], 'the kiosk page would stay closed');
    const again = await send('POST', '/server/start');
    assert.deepEqual([again.status, again.body.opened, data(MODE).kioskClosed, events().slice(before.length), started], [200, true, undefined, ['start', 'opened', 'start-ok'], 1]);
});

test('a mode that is not known is never saved as manual: the kiosk stays open until a person chooses', async (t) => {
    for (const [kind, start] of Object.entries(COLD)) {
        for (const choice of ['auto', 'manual']) {
            scene();
            restart();
            const letGo = start(MODE, t);
            const scheduler = newScheduler();
            for (const now of [at10am, at10pm]) scheduler.tick(now);
            assert.deepEqual([control.readModeConfig().mode, openAt(at10pm), events(), started], ['unknown', true, ['mode'], 0], kind);
            assert.equal(openState.hoursKnown(), false);
            const { status, body } = await send('POST', '/server/close');
            assert.equal(status, 409);
            assert.match(body.error, kind === 'held' ? /could not be opened just now\. Try again in a minute\.$/ : /The mode is not known\. Choose it again on Operating Hours first\.$/);
            const { preview } = (await send('GET', '/server-schedules/preview')).body;
            assert.deepEqual([preview.manual, preview.mode], [true, 'unknown']);
            letGo();
            assert.equal(text(MODE), { 'cut off': '{"cut', held: JSON.stringify({ mode: 'auto', updated_by: 'boss' }), deleted: null }[kind]);
            const chosen = await send('POST', '/server/mode', { mode: choice });
            assert.deepEqual([chosen.status, data(MODE).mode, copies(MODE).length, openAt(at10pm)], [200, choice, kind === 'cut off' ? 1 : 0, choice === 'manual'], kind);
        }
    }
    scene();
    fs.rmSync(at(MODE));
    restart();
    assert.deepEqual([control.readModeConfig().mode, openState.hoursKnown()], ['manual', true], 'a new kiosk');
});

test('the notes say what is true: a kiosk closed by hand stays closed without its policies, and opens without its mode', async (t) => {
    const OPEN_AGAIN = 'If the kiosk was closed by hand, it may be open again now. After the mode is saved as manual, press Close kiosk once more.';
    const health = (name) => settingsFile.problems().filter((p) => p.name === name).map((p) => p.text).join();
    for (const [kind, start] of Object.entries(COLD)) {
        scene();
        mode('manual', { kioskClosed: { by: 'boss' } });
        restart();
        let letGo = start(POLICIES, t);
        const words = [control.fileNotes().policies.problem, health(POLICIES)];
        assert.equal(openAt(at10am), false, kind);
        for (const said of words) assert.match(said, /The policies are not known, so in automatic mode the kiosk stays open/);
        letGo();

        scene();
        mode('manual', { kioskClosed: { by: 'boss' } });
        restart();
        letGo = start(MODE, t);
        const said = [control.fileNotes().mode.problem, health(MODE)];
        assert.equal(openAt(at10am), true);
        // a held file opens again by itself, with the mark in it
        assert.deepEqual(said.map((one) => one.endsWith(OPEN_AGAIN)), kind === 'held' ? [false, false] : [true, true], kind);
        letGo();
        if (kind === 'held') { assert.equal(openAt(at10am), false); continue; }
        // what the note says to do works
        assert.equal((await send('POST', '/server/mode', { mode: 'manual' })).status, 200);
        assert.equal((await send('POST', '/server/close')).status, 200);
        assert.equal(openAt(at10am), false);
    }
    scene();
    mode('manual', { kioskClosed: { by: 'boss' } });
    control.readModeConfig();
    put(MODE, '{"cut');
    assert.equal(openAt(at10am), false);
    assert.ok(![control.fileNotes().mode.problem, health(MODE)].join().includes('open again now'), 'a running server knows the mark');
});

test('a file that was only held while the server started is saved later without a copy and without a line on System Health', async (t) => {
    for (const [name, change] of [[POLICIES, ['POST', '/server-schedules', NEW]], [MODE, ['POST', '/server/mode', { mode: 'manual' }]]]) {
        scene();
        restart();
        const letGo = hold(t, name);
        openState.current();
        assert.match(control.fileNotes()[name === MODE ? 'mode' : 'policies'].problem, /could not be opened just now/);
        letGo();
        openAt(at10am);
        assert.equal((await send(...change)).status, 200);
        assert.deepEqual([settingsFile.problems(), fs.readdirSync(DIR).filter((file) => file.includes('.good-'))], [[], []], name);
    }
    assert.deepEqual([names().length, data(MODE).mode], [2, 'manual']);
});

test('the same mode saved again keeps Close kiosk and writes no History line; a switch of the mode keeps it too, until Start kiosk', async () => {
    scene();
    mode('manual', { kioskClosed: { by: 'boss' } });
    control.readModeConfig();
    put(MODE, '{"cut');
    assert.equal((await send('POST', '/server/mode', { mode: 'manual' })).status, 200);
    assert.deepEqual([data(MODE).kioskClosed, events()], [{ by: 'boss' }, ['mode']]);
    for (const next of ['auto', 'manual']) assert.equal((await send('POST', '/server/mode', { mode: next })).status, 200);
    // whether the switch opened or closed the kiosk page depends on the time of day here: operatingHoursTruth.test.js has those lines
    assert.deepEqual([data(MODE).kioskClosed, events().filter((type) => type === 'mode')], [{ by: 'boss' }, ['mode', 'mode', 'mode']]);
    assert.equal((await send('POST', '/server/start')).body.opened, true);
    assert.equal(data(MODE).kioskClosed, undefined);
});

test('the History keeps its lines, and off hours are written down once, whatever happens to its file', async (t) => {
    const SIX = new Date(2026, 11, 28, 18, 0, 10);
    for (const [kind, broken] of Object.entries(BROKEN)) {
        scene();
        control.noteStartAttempt();
        const scheduler = newScheduler();
        scheduler.tick(at10am);
        scheduler.tick(SIX);
        assert.deepEqual(events(), ['mode', 'off']);
        put(HISTORY, broken);
        scheduler.tick(new Date(SIX.getTime() + 60000));
        assert.deepEqual(events(), ['mode', 'off'], kind);
        control.recordEvent('mode', 'after it');
        assert.deepEqual([data(HISTORY).events.map((e) => e.detail).filter((d) => !d.startsWith('off')), copies(HISTORY).length], [['old line', 'after it'], 1], kind);
    }
    scene();
    control.noteStartAttempt();
    const scheduler = newScheduler();
    scheduler.tick(at10am);
    const letGo = hold(t, HISTORY);
    scheduler.tick(SIX);
    scheduler.tick(new Date(SIX.getTime() + 60000));
    control.recordEvent('mode', 'while it is held');
    assert.deepEqual(events(), ['mode', 'off', 'mode'], 'the lines wait in memory');
    letGo();
    assert.equal(data(HISTORY).events.length, 1);
    control.recordEvent('mode', 'after it');
    assert.deepEqual([data(HISTORY).events.map((e) => e.type), data(HISTORY).lastHibernateKey, copies(HISTORY)], [['mode', 'off', 'mode', 'mode'], `off|${new Date(2026, 11, 28, 18, 0).toISOString()}`, []]);
    put(HISTORY, '{"cut');
    restart();
    control.recordEvent('mode', 'first line');
    control.recordEvent('mode', 'second line');
    assert.deepEqual(data(HISTORY).events.map((e) => e.type), ['history', 'mode', 'mode'], 'a server that never read it says so in the new one');
    assert.match(data(HISTORY).events[0].detail, /^The older History could not be read\. The file with it was kept/);
    restart();
    const heldAtStart = hold(t, HISTORY);
    control.recordEvent('mode', 'third line');
    heldAtStart();
    control.recordEvent('mode', 'fourth line');
    assert.deepEqual([data(HISTORY).events.length, fs.readdirSync(DIR).filter((name) => name.includes('.good-'))], [5, []]);
    put(HISTORY, '{"cut');
    restart();
    control.readAutomation();
    fs.rmSync(at(HISTORY));
    control.recordEvent('mode', 'no copy to name');
    assert.deepEqual(data(HISTORY).events.map((e) => e.type), ['mode'], 'a line about a copy only when there is one');
    assert.deepEqual(settingsFile.problems().filter((p) => p.name === HISTORY), [], 'a log is no settings file');
    scene();
    control.recordEvent('stopped', 'found out later', false, { at: '2026-11-30T10:00:00.000Z' });
    assert.deepEqual(data(HISTORY).events.map((e) => e.detail), ['found out later', 'old line'], 'in the order of time');
    put(HISTORY, { events: Array.from({ length: 500 }, (_, i) => ({ at: new Date(Date.UTC(2026, 0, 1, 0, i)).toISOString(), type: 'mode', detail: String(i) })), lastHibernateKey: null });
    control.recordEvent('mode', 'the newest');
    assert.deepEqual([data(HISTORY).events.length, data(HISTORY).events[0].detail, data(HISTORY).events[499].detail], [500, '1', 'the newest']);
});

test('nothing is started, muted or planned from operating hours that are not known', async () => {
    const runner = createRunner({ now: () => at10pm, env: () => ({}) });
    const { plan, health, archive, windows } = {
        // a start of the server after the PC was off for an hour; it reads the mode and the policies in its own way
        plan: () => new Promise((done) => {
            runLog.reset();
            put('run-state.json', { pid: 1, aliveAt: new Date(at10am.getTime() - 3600000).toISOString(), kioskUp: true });
            const deps = { now: () => at10am, readEvents: (since, back) => back(null), bootMs: () => at10am.getTime() - 60000, bornMs: () => at10am.getTime(), noteRestart() {}, probe: (back) => back({ running: true }), openUrl: () => { started++; return true; }, stateFile: at('run-state.json'), noteFile: at('run-stop.json'), noTimers: true };
            runLog.begin({ port: 3000, host: 'x', deps, env: {}, done: (result) => done(result.plan) });
        }),
        health: async () => (await require('../../backend/features/health/checks').runAll({ skip: ['database', 'kiosk', 'disk', 'server', 'ollama', 'email', 'tablets'] })).checks[0],
        archive: () => require('../../backend/features/archive/settingsReview').review({}, { automatic: { enabled: true, time: '14:00', repeat: 'daily' } }, { now: at10am }).warnings.map((w) => w.text).join(' '),
        windows: () => new Promise((done) => { require('../../backend/features/maintenance/routes').handle({ method: 'GET', url: '/windows', query: {}, headers: {}, session }, { json: (body) => done(body.windows.checks.policies), status() { return this; } }, done); })
    };
    scene();
    assert.deepEqual([(await plan()).act, started, runner.kioskWanted(), await windows()], [true, 1, false, 'in-force']);
    const code = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8').replace(/\r\n/g, '\n');
    // what server.js writes in its window at the start
    const startLine = new Function('kioskOpenState', 'require', `${/^function kioskPageLine[\s\S]*?\n\}$/m.exec(code('backend/server.js'))[0]} return kioskPageLine();`);
    const pageWords = vm.runInNewContext(`${code('frontend/admin/js/maintenanceTimeline.js')}\n;(policies) => { mtlWin.data = { hours: mtlWin.hours, checks: { policies } }; return mtlWindow().more; };`, { miEsc: String, uiIcon: () => '', INCIDENTS_LIST_LIMIT: 500 });
    for (const name of [POLICIES, MODE]) {
        for (const broken of ['{"cut', null]) {
            scene();
            restart();
            put(name, '{"cut');
            control.readSchedulesConfig();
            control.readModeConfig();
            if (!broken) fs.rmSync(at(name));
            const { act, reason } = await plan();
            assert.deepEqual([act, reason, started], [false, 'the mode or the policies could not be read (see Operating Hours)', 0], name);
            assert.equal(runner.kioskWanted(), false, 'no fix starts the kiosk server by itself');
            const { status, summary } = await health();
            assert.deepEqual([status, summary], ['warn', `The ${name === MODE ? 'mode is' : 'policies are'} not known (the file could not be read), so the kiosk page stays open`]);
            assert.match(archive(), /^Could not check the automatic archive time against Operating Hours, because the policies could not be read\.$/);
            assert.equal(await windows(), 'unknown');
            assert.match(pageWords('unknown'), /The Operating Hours could not be read, so when they close the kiosk is not known\./);
            assert.equal(startLine(openState, () => control), '🚪 Kiosk page: open now (the mode or the policies could not be read)');
        }
    }
    assert.equal(runLog.recoveryPlan({ automation: 'on', mode: 'unknown', schedule: null, kioskWasUp: true }).act, false);
    scene();
    mode('manual');
    put(POLICIES, '{"cut');
    restart();
    assert.deepEqual([openState.hoursKnown(), runner.kioskWanted(), await windows()], [true, true, 'not-set'], 'manual mode does not ask the policies');
});

test('the Operating Hours page says what is not known, offers the buttons, and loads the list again when that is over', async (t) => {
    const read = (file) => fs.readFileSync(path.join(__dirname, '../../frontend/admin', file), 'utf8').replace(/\r\n/g, '\n');
    const html = read('admin.html');
    const js = read('js/serverControl.js');
    const elements = {};
    const seen = { toasts: [], asked: [] };
    const element = (id) => ({ get children() { return this.innerHTML ? [1] : []; }, textContent: '', innerHTML: '', hidden: new RegExp(`id="${id}"[^>]* hidden`).test(html), checked: true, disabled: false, dataset: {}, classList: { toggle() {}, add() {}, remove() {} }, addEventListener() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false });
    const page = vm.createContext({
        console: { log() {}, warn() {}, error() {} }, setTimeout() {}, setInterval() {}, clearInterval() {}, window: {}, localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => 'tester' },
        document: { addEventListener() {}, getElementById: (id) => (html.includes(`id="${id}"`) ? (elements[id] ??= element(id)) : null), querySelectorAll: () => [], querySelector: () => null },
        uiConfirm: async (options) => { seen.asked.push(options.message); return true; }, uiPill: (tone, words) => words, uiIcon: () => '', escapeHtmlSafe: String, uiFileProblem: null,
        fetch: async (url, options = {}) => {
            const [route, search] = url.replace('/api/admin', '').split('?');
            const { status, body } = await send(options.method || 'GET', route, options.body ? JSON.parse(options.body) : {}, Object.fromEntries(new URLSearchParams(search)));
            return { ok: status < 400, status, json: async () => body };
        }
    });
    page.window = page;
    vm.runInContext(`${/^function uiFileProblem[\s\S]*?\n\}$/m.exec(read('js/uiKit.js'))[0]}\n${read('js/historyLines.js')}\n${js}`, page);
    page.showNotification = (words) => seen.toasts.push(words);
    page.checkServerStatus = () => {}; // it asks whether the kiosk server answers
    const settle = async () => { for (let i = 0; i < 60; i++) await new Promise(setImmediate); };
    const open = async () => { page.loadSchedules(); await settle(); };
    const show = (...ids) => ids.map((id) => (elements[id].hidden ? null : elements[id].textContent || elements[id].innerHTML));
    const NOTES = ['policies-problem', 'policies-again', 'mode-problem', 'mode-again'];

    scene();
    // a policy that is in force at any hour, so the page knows a kiosk that is open now
    put(POLICIES, { schedules: [policy(1, 'Lunch', { action: 'stop', schedule_type: 'specific_date', specific_date: '2026-12-01' }), policy(2, 'Day', { start_time: '00:00', end_time: '00:00' })] });
    await send('POST', '/server-schedules', NEW);
    await open();
    assert.deepEqual([show('policies-problem', 'policies-again', 'mode-problem'), elements['mode-again'].hidden, elements['auto-mode-toggle'].checked, elements['mode-status'].textContent], [[null, null, null], true, true, 'Automatic mode: on']);
    assert.match(elements['policy-list'].innerHTML, /Lunch/);

    put(POLICIES, '{"cut');
    await open();
    assert.deepEqual([show('policies-again'), elements['policy-new'].disabled], [['Save these policies again'], false]);
    restart();
    await page.loadAutomationStatus(); // what the page asks every minute
    await settle();
    assert.match(show('policies-problem')[0], /The policies are not known, so in automatic mode the kiosk stays open\. Save the policies again/);
    assert.deepEqual([show('policies-again'), elements['policy-new'].disabled, elements['policy-mode'].textContent, elements['automation-next-stop-hint'].textContent, elements['policy-now-hint'].textContent, elements['automation-state'].innerHTML],
        [['Put 3 policies back'], true, 'Automatic', 'The policies are not known', 'The policies are not known', '<span class="ui-dot"></span>Not known']);
    assert.match(elements['policy-list'].innerHTML, /The policies are not known/);
    assert.match(elements['policy-calendar'].innerHTML, /there is no plan to show/);
    assert.ok(!seen.toasts.some((words) => /Off hours have started/.test(words)), 'the kiosk did not close');
    const onRecord = text(CHANGES);
    const agree = page.uiConfirm;
    page.uiConfirm = async (options) => { // the list on record breaks while the question is open, and the page asks again
        put(CHANGES, { changes: [{ id: 1, at: '2026-12-24T10:00:00Z', who: 'boss', before: [], after: [policy(7, 'Other')] }] });
        await page.loadAutomationStatus();
        return agree(options);
    };
    await page.savePoliciesAgain();
    await settle();
    assert.deepEqual([seen.toasts.slice(-1), text(POLICIES)], [['This list has changed in the meantime. Load the page again.'], '{"cut']);
    put(CHANGES, onRecord);
    page.uiConfirm = agree;
    await page.loadAutomationStatus();
    await page.savePoliciesAgain();
    await settle();
    assert.match(seen.asked[0], /by tester: .*New/);
    assert.deepEqual([show('policies-problem', 'policies-again'), names().length, elements['policy-new'].disabled], [[null, null], 3, false]);
    assert.match(elements['policy-list'].innerHTML, /Lunch/);
    assert.match(elements['policy-calendar'].innerHTML, /policy-cal-head/);

    put(HISTORY, '{"cut');
    restart();
    control.recordEvent('mode', 'a line');
    elements['schedule-history-drawer'].open = true;
    await open();
    assert.match(elements['automation-events'].innerHTML, /Older History not readable/);

    put(MODE, '{"cut');
    restart();
    await open();
    assert.match(show('mode-problem')[0], /The mode is not known, so the kiosk stays open and no policy runs\./);
    assert.deepEqual([elements['mode-again'].hidden, elements['auto-mode-toggle'].disabled, elements['mode-status'].textContent, elements['manual-controls'].hidden, elements['policy-mode'].textContent], [false, true, 'Mode not known', true, 'Not known']);
    assert.deepEqual([elements['automation-next-stop-hint'].textContent, elements['automation-state'].innerHTML], ['The mode is not known', '<span class="ui-dot"></span>Not known']);
    assert.match(elements['policy-calendar'].innerHTML, /The mode is not known, so no policy runs now/);
    assert.equal(elements['now-controls'].hidden, true, 'Start and Close are not offered while the mode is not known');
    page.saveModeAgain('manual');
    await settle();
    assert.equal(elements['now-controls'].hidden, false, 'manual mode shows them under Right now');
    assert.equal(seen.toasts.at(-1), 'Manual mode is saved', 'nobody knows which mode it was');
    assert.deepEqual([data(MODE).mode, show('mode-problem'), elements['mode-again'].hidden, elements['auto-mode-toggle'].disabled, elements['mode-status'].textContent, elements['manual-controls'].hidden], ['manual', [null], true, false, 'Automatic mode: off', false]);
    // the server runs and its file breaks: the same mode is no switch, the other one is
    put(MODE, '{"cut');
    await open();
    for (const [choice, words] of [['manual', 'Manual mode is saved'], ['auto', 'Switched to auto mode'], ['auto', 'Automatic mode is saved'], ['manual', 'Switched to manual mode']]) {
        page.saveModeAgain(choice);
        await settle();
        assert.deepEqual([seen.toasts.at(-1), data(MODE).mode], [words, choice]);
    }
    restart();
    const letGo = hold(t, MODE);
    await open();
    letGo();
    assert.deepEqual([elements['mode-problem'].hidden, elements['mode-again'].hidden], [false, true], 'a held file cannot be saved');
    assert.ok(NOTES.every((id) => html.includes(`id="${id}"`)));
});

test('the policy file can be kept at another path (SCHEDULE_CONFIG_PATH)', () => {
    const file = require.resolve('../../backend/core/settingsFile');
    const kept = require.cache[file];
    delete require.cache[file];
    process.env.SCHEDULE_CONFIG_PATH = at('elsewhere.json');
    try {
        assert.equal(require(file).open(POLICIES).entry.file, at('elsewhere.json'));
        delete process.env.SCHEDULE_CONFIG_PATH;
        delete require.cache[file];
        assert.equal(require(file).open(POLICIES).entry.file, at(POLICIES));
    } finally {
        require.cache[file] = kept;
    }
});

test('no test here started a program or asked the network', () => {
    assert.deepEqual(touched, []);
});
// <Jun Kai end>
