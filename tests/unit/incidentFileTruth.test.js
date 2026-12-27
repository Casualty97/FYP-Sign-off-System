// Owner: Role 3, Jun Kai.
// Unit tests for what the incident file says when its records are cut, missing or of another time. The real server code
// runs over a stand in for the database, and the real page code (maintenanceIncidents.js) puts its answer into words.
// Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore'; // the page writes its times in the zone of the PC
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const MIN = 60 * 1000;
const DAY = 24 * 60 * MIN;
const T = Date.parse('2026-12-23T02:00:00.000Z'); // 10:00 am in Singapore
const iso = (ms) => new Date(ms).toISOString();

// the two tables behind parts 4 and 5 of the file. The statement is followed as MySQL would: its times, its pattern of
// actions to leave out and its limit
const tables = { audit: [], hardware: [], failed: null, land: null };
const file = require.resolve('../../backend/core/db');
require.cache[file] = { id: file, filename: file, loaded: true, exports: { all(sql, params, done) {
    const table = sql.includes('audit_logs') ? 'audit' : 'hardware', time = table === 'audit' ? 'created_at' : 'sampled_at';
    if (tables.failed === table) return done(new Error('the read failed'));
    const left = sql.includes('NOT REGEXP ?') ? new RegExp(params[2]) : null;
    const limit = sql.endsWith('LIMIT ?') ? params[params.length - 1] : Number(sql.split('LIMIT ')[1]);
    const rows = tables[table].filter((row) => row[time] >= params[0] && row[time] <= params[1] && !(left && left.test(row.action))).sort((a, b) => b[time] - a[time]).slice(0, limit);
    if (table === 'audit' && tables.land) { tables.land(); tables.land = null; } // right after the statement has looked at the table
    return done(null, rows);
} } };
// the entries that wait are files in a folder of these tests. since: when every change began to have a row
const pendingAudit = require('../../backend/core/pendingAudit');
const auditSince = require('../../backend/core/auditSince');
const box = { dir: fs.mkdtempSync(path.join(os.tmpdir(), 'incident-file-')), since: 1 };
test.after(() => fs.rmSync(box.dir, { recursive: true, force: true }));
pendingAudit.between = (...given) => pendingAudit.createPendingAudit({ dir: box.dir, now: () => T + 20 * MIN }).between(...given);
auditSince.allSince = () => box.since;
const { fileFor, changesOf, PLAIN, NOISE } = require('../../backend/features/maintenance/incidentFile');

const audit = (action, before, who = 'staff1') => ({ action, admin_username: who, created_at: new Date(T - before * MIN) });
const log = (message, before) => ({ at: iso(T - before * MIN), level: 'warn', message });
const many = (n, make) => Array.from({ length: n }, (_, i) => make(i));

// the page's own functions, with the clock of the page at now
function filePage(now = T + 20 * MIN) {
    const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', `${name}.js`), 'utf8');
    const page = vm.createContext({ clock: { now }, escapeHtml: String, incidentText: String, incidentAiNote: () => '', uiIcon: () => '', maintenanceVerdict: { when: (ms) => iso(ms + 8 * 60 * MIN).slice(11, 16) } });
    vm.runInContext('Date = class extends Date { constructor(...given) { super(...(given.length ? given : [clock.now])); } static now() { return clock.now; } };', page);
    vm.runInContext(read('maintenanceIncidents').split(/\r?\n/).filter((line) => line !== 'miBind();').join('\n'), page);
    return page;
}
const words = (html) => html.split('<').map((piece) => piece.slice(piece.indexOf('>') + 1)).join(' ').replace(/ +/g, ' ').trim();
// the log lines as the log reader hands them over: every line was read unless a test says otherwise
const WHOLE = { from: null, to: T + 20 * MIN, missing: [], unread: [] };
// folded under its own line, and the same with every list
const NOT_LISTED = ' What this list never holds This list does not hold sign ins, views, downloads and exports, starts and stops by the operating hours, or an archive run that has not ended yet.';
const FOLD_LINE = /^In this list .*?(?=\d\d:\d\d )/; // see incidentFileOrder.test.js
const wholePart1 = async (logs, now, reach) => words(filePage(now).miFileChanges({ file: await fileFor(iso(T), Object.assign([...logs], { reach }), now) }, {})).split('10:00 ')[1];
const part1 = async (logs = [], now = T + 20 * MIN, reach = WHOLE) => (await wholePart1(logs, now, reach)).replace(NOT_LISTED, '').replace(FOLD_LINE, '');
const NOTHING = 'No changed setting and no logged error was found in these 30 minutes.';

test('a change of a setting stays in part 4 whatever number of sign ins, forgotten passwords and views follows it', async () => {
    for (const [action, n] of [['VIEW_ENCRYPTED_EMAIL', 59], ['VIEW_ENCRYPTED_EMAIL', 60], ['LOGIN_FAILED', 600], ['PASSWORD_RESET_REQUESTED', 600], ['DOWNLOAD_EXCEL', 60], ['DECRYPT_EMAIL_DENIED', 60]]) {
        tables.audit = [audit('AIOPS_SETTINGS_UPDATE', 20), ...many(n, (i) => audit(action, 19 - (i * 18) / n))];
        assert.equal(await part1(), '09:40 Detection settings were saved by staff1 Admin actions', `${n} of ${action}`);
    }
    tables.audit = tables.audit.slice(1);
    assert.equal(await part1(), NOTHING);
});

test('part 4 says what its list does not hold and which log lines it could not read, with and without a row', async () => {
    const NO_CHANGE = 'No changed setting was found in these 30 minutes.', ROW = '09:40 Save theme by staff1 Admin actions';
    const from = (before) => ({ ...WHOLE, from: T - before * MIN });
    const unsure = [
        [{ ...WHOLE, unread: ['logs/app-events-server.jsonl'] }, 'The log file of the admin server could not be read, so its warnings and errors may be missing here.'],
        [{ ...WHOLE, missing: ['logs/app-events-kiosk.jsonl'] }, 'The kiosk server has no log file (a server makes it when it starts, so it was removed, could not be made, or the server has not started since this was added), so its warnings and errors may be missing here.'],
        [{ ...WHOLE, unread: ['app-events-server.jsonl', 'app-events-kiosk.jsonl'] }, 'The log file of the admin server could not be read, so its warnings and errors may be missing here. The log file of the kiosk server could not be read, so its warnings and errors may be missing here.'],
        [from(29), 'The server log lines that could be read start at 09:31, so warnings and errors before that may be missing here.'],
        [from(-5), 'The server log lines that could be read start at 10:05, so warnings and errors before that may be missing here.'],
        [{ ...WHOLE, to: T - 1 }, 'The server log lines were last read at 09:59, so warnings and errors after that may be missing here.'],
        [undefined, 'It is not known which server log lines could be read, so warnings and errors may be missing here.']
    ];
    for (const rows of [[], [audit('SAVE_THEME', 20)]]) {
        tables.audit = rows;
        assert.ok((await wholePart1([], T + 20 * MIN, WHOLE)).endsWith(NOT_LISTED), 'the line stays with a full list too');
        for (const [reach, text] of unsure) assert.equal(await wholePart1([], T + 20 * MIN, reach), `${rows.length ? ROW : NO_CHANGE} ${text}${NOT_LISTED}`);
        for (const reach of [from(30), from(31), { ...WHOLE, to: T }]) assert.equal(await part1([], T + 20 * MIN, reach), rows.length ? ROW : NOTHING);
    }
    // the days the lines are kept say it already
    tables.audit = [];
    assert.doesNotMatch(await part1([], T + 8 * DAY, from(-60)), /start /);
});

test('one list of prefixes decides what is left out, in the query and in the rows it gives', async () => {
    // unlocking, downloading and reading a visitor archive change nothing in it; clearing it does
    for (const action of ['UNLOCK', 'DOWNLOAD', 'DECRYPT']) assert.deepEqual(changesOf([audit(`VISITOR_ARCHIVE_${action}`, 5)], [], T - 30 * MIN, T), [], action);
    for (const action of ['RUN', 'SETTINGS', 'DELETE_FILE', 'DELETE_PHOTOS_STARTED']) assert.equal(changesOf([audit(`VISITOR_ARCHIVE_${action}`, 5)], [], T - 30 * MIN, T).length, 1, action);
    assert.ok(NOISE.length >= 9 && NOISE.every((prefix) => /^[A-Z_]+$/.test(prefix)), String(NOISE));
    for (const prefix of [...NOISE, 'ANYTHING_DENIED', 'ANYTHING_FAILED']) {
        const flood = many(600, () => audit(`${prefix}${NOISE.includes(prefix) ? '_X' : ''}`, 5));
        tables.audit = [audit('SAVE_THEME', 20), ...flood];
        assert.equal(await part1(), '09:40 Save theme by staff1 Admin actions', prefix);
        assert.deepEqual(changesOf(flood, [], T - 30 * MIN, T), [], prefix);
    }
    // a change is not left out because one of these words stands somewhere else in its name
    tables.audit = [audit('RESET_LOGIN_PAGE', 3), audit('PASSWORD_RESET_DONE', 2), audit('FAILED_IMPORT_REMOVED', 1)];
    assert.match(await wholePart1([]), /^In this list 3 recorded actions /);
});

test('a list that is cut keeps the admin actions and says how many older rows are not shown', async () => {
    tables.audit = [audit('AIOPS_SETTINGS_UPDATE', 20)];
    const lines = (n) => many(n, (i) => log(`slow answer ${i + 1}`, 10 - (i * 9) / n));
    const whole = await part1(lines(11));
    assert.ok(whole.startsWith('09:40 Detection settings were saved by staff1') && !whole.includes('not shown'), whole);
    const one = await part1(lines(12));
    assert.ok(one.startsWith('09:40 Detection settings were saved by staff1') && !one.includes('slow answer 1 '), one);
    // the line of the fold counts what is in the list, never what happened
    assert.match(await wholePart1(lines(12)), /^In this list 1 recorded action and 11 different lines of the server logs /);
    assert.ok(one.endsWith('Only the newest 12 rows are shown, recorded actions first. Not shown: 1 line of the server logs.'), one);
    tables.audit = many(14, (i) => audit('SAVE_THEME', 14 - i));
    const full = await part1(lines(40));
    assert.ok(full.endsWith('Only the newest 12 rows are shown, recorded actions first. Not shown: 2 recorded actions and 40 different lines of the server logs.'), full);
    assert.equal(full.split('Save theme by staff1').length - 1, 12);
    assert.match(await wholePart1(lines(40)), /^In this list 12 recorded actions \d/);
    tables.audit = many(700, () => audit('SAVE_THEME', 5));
    assert.ok((await part1()).endsWith('Not shown: at least 489 recorded actions.'), await part1());
});

test('records that no longer reach back to those minutes never read as "nothing changed"', async () => {
    tables.audit = [];
    const LOGS = 'The server log lines are kept for 7 days, so warnings and errors of that time may be missing here.';
    assert.equal(await part1([], T + 6 * DAY), NOTHING);
    assert.equal(await part1([], T + 8 * DAY), `No changed setting was found in these 30 minutes. ${LOGS}`);
    assert.equal(await part1([], T + 400 * DAY), `No record of a change is left. The admin actions are kept for 365 days, so older ones may be missing here. ${LOGS}`);
    tables.audit = [audit('AIOPS_SETTINGS_UPDATE', 20)];
    assert.ok((await part1([], T + 8 * DAY)).endsWith(`Detection settings were saved by staff1 Admin actions ${LOGS}`));
});

const waitName = (ms, n = 0) => `${ms}-00000000-0000-4000-8000-${String(n).padStart(12, '0')}.json`;
// puts one entry into the folder; text: what stands in the file instead of the entry
function wait(action, before, { n = 0, who = 'staff1', end = '', text } = {}) {
    const at = T - before * MIN, name = waitName(at, n);
    const entry = { id: name.slice(14, 50), at, action, username: who, targetType: 'policy:SecretName', targetId: null, ip: '10.9.8.7', userAgent: 'SecretBrowser' };
    fs.writeFileSync(path.join(box.dir, name + end), text === undefined ? JSON.stringify(entry) : text);
}
function empty(t) {
    const clear = () => { for (const name of fs.readdirSync(box.dir)) fs.rmSync(path.join(box.dir, name)); Object.assign(tables, { audit: [], failed: null, land: null }); box.since = 1; };
    clear();
    t.after(clear);
    return clear;
}
const CLOSED = '09:50 The kiosk page was closed by staff1 Admin actions', PART = 'No changed setting was found in the part that could be read.';
const ONLY = 'Only changes that are not saved in the database yet are shown.', LOCKED = 'Changes that are not saved yet could not be read.';

test('a change that still waits to be saved is in part 4, also while the table does not answer', async (t) => {
    const clear = empty(t);
    wait('CLOSE_KIOSK', 10);
    wait('LOGIN_FAILED', 9, { n: 1 });
    wait('START_KIOSK', 31, { n: 2 });
    wait('START_KIOSK', -1, { n: 3 });
    assert.equal(await part1(), CLOSED);
    assert.doesNotMatch(JSON.stringify(await fileFor(iso(T), [])), /Secret|10\.9/, 'action, admin and time only');
    tables.failed = 'audit';
    assert.equal(await part1(), `${CLOSED} ${ONLY}`);
    clear();
    tables.failed = 'audit';
    assert.equal(await part1(), 'What changed could not be read.');
});

test('a change that is saved while the file is made is shown once, and equal changes of one second stay two', async (t) => {
    const clear = empty(t);
    const row = { action: 'CLOSE_KIOSK', admin_username: 'staff1', created_at: new Date(T - 10 * MIN) };
    const land = () => { fs.rmSync(path.join(box.dir, waitName(T - 10 * MIN + 700))); tables.audit = [row]; };
    // the table keeps whole seconds, the name of the file does not
    wait('CLOSE_KIOSK', 10 - 700 / MIN);
    tables.land = land;
    assert.equal(await part1(), CLOSED, 'right after the table was read');
    assert.equal(await part1(), CLOSED, 'the row alone');
    wait('CLOSE_KIOSK', 10 - 700 / MIN);
    assert.equal(await part1(), CLOSED, 'the row is there and the file as well');
    wait('CLOSE_KIOSK', 10 - 800 / MIN, { n: 1 });
    wait('CLOSE_KIOSK', 10 - 700 / MIN, { n: 2, who: 'staff2' });
    wait('CLOSE_KIOSK', 9, { n: 3 });
    wait('START_KIOSK', 10 - 700 / MIN, { n: 4 });
    assert.deepEqual((await fileFor(iso(T), [])).changes.map((c) => [c.at.slice(14, 19), c.text]), [
        ['50:00', 'The kiosk page was closed by staff1'], ['50:00', 'The kiosk page was closed by staff1'], ['50:00', 'The kiosk page was closed by staff2'],
        ['50:00', 'Start kiosk was pressed by staff1'], ['51:00', 'The kiosk page was closed by staff1']
    ], 'in the order they were made');
    // a waiting entry and its row are inside or outside the 30 minutes together
    clear();
    const edge = async () => (await fileFor(iso(T + 300), [])).changes.length;
    wait('CLOSE_KIOSK', -700 / MIN);
    const waits = await edge();
    clear();
    tables.audit = [{ ...row, created_at: new Date(T) }];
    assert.deepEqual([waits, await edge()], [1, 1]);
});

test('300 waiting changes give the newest 12 and say that there are more, and a real change is never lost among views', async (t) => {
    const clear = empty(t);
    const opened = t.mock.method(fs, 'readFileSync');
    for (let n = 0; n < 300; n++) wait('SAVE_THEME', 20 - n / 60, { n });
    opened.mock.resetCalls();
    const text = await part1();
    assert.ok(opened.mock.calls.filter((c) => String(c.arguments[0]).startsWith(box.dir)).length <= 13, 'the files that are not shown stay closed');
    assert.equal(text.split('Save theme by staff1').length - 1, 12);
    assert.ok(text.endsWith('Only the newest 12 rows are shown, recorded actions first. Not shown: at least 1 recorded action.'), text);
    clear();
    wait('CLOSE_KIOSK', 10);
    for (let n = 1; n <= 99; n++) wait('VIEW_LAYOUT_HEALTH', 9, { n });
    assert.equal(await part1(), CLOSED);
    for (let n = 100; n <= 101; n++) wait('VIEW_LAYOUT_HEALTH', 9, { n });
    assert.equal(await part1(), `${PART} 2 entries of this time were not opened and are not shown.`);
});

test('what could not be read of the waiting changes is told, and "No changed setting was found" never stands alone then', async (t) => {
    const clear = empty(t);
    wait('', 40, { text: '{"id":' });
    assert.equal(await part1(), NOTHING, 'a damaged file of another time');
    wait('', 20, { n: 1, text: '{"id":' });
    assert.equal(await part1(), `${PART} 1 entry of this time is damaged and cannot be shown.`);
    wait('', 20, { n: 2, text: '{"id":', end: '.damaged' });
    wait('CLOSE_KIOSK', 10, { n: 3 });
    assert.equal(await part1(), `${CLOSED} 2 entries of this time are damaged and cannot be shown.`);
    // the values were refused by the database, or the server stopped before the file had its name: the entry is whole
    clear();
    for (const end of ['.damaged', '.123.tmp']) { wait('CLOSE_KIOSK', 10, { end }); assert.equal(await part1(), CLOSED, end); clear(); }
    // another program holds one file, or the whole folder
    const held = (name, only) => {
        const real = fs[name];
        return t.mock.method(fs, name, (file, ...more) => { if (String(file).startsWith(only)) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return real(file, ...more); });
    };
    wait('CLOSE_KIOSK', 10);
    let broken = held('readFileSync', box.dir);
    assert.equal(await part1(), `${PART} 1 entry of this time was not opened and is not shown.`);
    broken.mock.restore();
    broken = held('readdirSync', box.dir);
    assert.equal(await part1(), `${PART} ${LOCKED}`);
    assert.equal(await part1([], T + 400 * DAY), `${PART} ${LOCKED} The admin actions are kept for 365 days, so older ones may be missing here. The server log lines are kept for 7 days, so warnings and errors of that time may be missing here.`);
    tables.audit = [audit('SAVE_THEME', 20)];
    assert.equal(await part1(), `09:40 Save theme by staff1 Admin actions ${LOCKED}`);
    tables.failed = 'audit';
    assert.equal(await part1(), 'What changed could not be read.');
    broken.mock.restore();
});

test('an incident from before every change had a row says so, and one after it does not', async (t) => {
    empty(t);
    const WHAT = 'Changes of the operating hours, Start, Close, the mode and some other settings', SINCE = `${WHAT} have rows only since 25 Dec 2026, 08:10.`;
    const from = T - 30 * MIN;
    for (const since of [1, from]) { box.since = since; assert.equal(await part1(), NOTHING, String(since)); }
    box.since = Date.parse('2026-12-25T00:10:00.000Z');
    assert.equal(await part1(), `${NOTHING} ${SINCE}`);
    box.since = from + 1;
    assert.match(await part1(), /have rows only since/, 'it began within these 30 minutes');
    box.since = null;
    assert.equal(await part1(), `${NOTHING} ${WHAT} may be missing for older incidents.`);
    tables.audit = [audit('SAVE_THEME', 20)];
    assert.equal(await part1(), `09:40 Save theme by staff1 Admin actions ${WHAT} may be missing for older incidents.`);
});

test('an answer without the new fields is not taken for a complete one', async (t) => {
    empty(t);
    const { waiting, allSince, ...old } = await fileFor(iso(T), Object.assign([], { reach: WHOLE }), T + 20 * MIN);
    assert.deepEqual([waiting, allSince], [{ readable: true, damaged: 0, unread: 0, only: false }, 1]);
    const said = words(filePage().miFileChanges({ file: old }, {}));
    assert.ok(said.includes(`${PART} ${LOCKED} Changes of the operating hours`), said);
});

test('every change that core/auditActions.js can write has its sentence', () => {
    const { ACTIONS } = require('../../backend/core/auditActions');
    const changes = Object.values(ACTIONS).flatMap((entry) => entry.actions).filter((action) => changesOf([audit(action, 5)], [], T - 30 * MIN, T).length);
    assert.ok(changes.length > 35, String(changes.length));
    assert.deepEqual(changes.filter((action) => !Object.hasOwn(PLAIN, action)), []);
});

test('the busiest programmes are the ones saved for the opening the file is about, with their time', () => {
    const OPEN2 = T + 20 * MIN, OPEN3 = T + 60 * MIN;
    const event = (id, type, ms, detail = {}) => ({ id, type, at: iso(ms), detail });
    const list = (id, ms, name, by = 'cpu') => event(id, 'programmes', ms, { by, programmes: [{ name, cpu: 85, memoryMb: 900 }] });
    const twice = [event(1, 'opened', T), list(2, T + 2000, 'Google Chrome'), event(3, 'resolved', T + 13 * MIN), event(4, 'reopened', OPEN2)];
    const part = (events, to, { now = OPEN2 + 5 * MIN, incident = {} } = {}) => words(filePage(now).miFileProgrammes({ events, incident: { detector: 'spike', subject: 'cpu', ...incident } }, { file: { to: iso(to) } }));
    const shows = (name, time) => `Busiest programmes by CPU when it opened: ${name} (85% CPU, 900 MB). This list was saved at ${time}.`;
    const none = (time) => `No list of the busiest programmes was saved when it opened at ${time}, so which ones were busy then is not known.`;
    // the read failed when it opened again: the list of 10:00 is not the list of 10:20
    assert.equal(part(twice, OPEN2), none('10:20'));
    assert.equal(part(twice, T), shows('Google Chrome', '10:00'));
    const both = [...twice, list(5, OPEN2 + 3000, 'Blender')];
    assert.equal(part(both, OPEN2), shows('Blender', '10:20'));
    assert.equal(part(both, T), shows('Google Chrome', '10:00'));
    // a third opening while the file is still about the second
    assert.equal(part([...both, event(6, 'resolved', T + 30 * MIN), event(7, 'reopened', OPEN3), list(8, OPEN3 + 1000, 'Zoom')], OPEN2, { now: OPEN3 + MIN }), shows('Blender', '10:20'));
    // the clock was set back after the list was asked for: the order they were written in decides, not the time
    assert.equal(part([...twice, list(5, T - 60 * MIN, 'Blender')], OPEN2), shows('Blender', '09:00'));
    // the opening itself is not in the history: the time decides
    const unread = 'The opening at 10:20 is not in the history that this page has read, so the list of the busiest programmes of that moment could not be read yet.';
    assert.equal(part(twice.slice(0, 3), OPEN2), unread);
    assert.equal(part(twice.slice(0, 3), OPEN2, { now: OPEN2 + 59000 }), '');
    assert.equal(part(twice.slice(0, 3), OPEN2, { incident: { subject: 'gpu' } }), '');
    assert.equal(part([...twice.slice(0, 3), list(5, OPEN2 + 3000, 'Blender')], OPEN2), shows('Blender', '10:20'));
    // the read takes some seconds, so nothing is said in the first minute
    assert.equal(part(twice, OPEN2, { now: OPEN2 + 59000 }), '');
    assert.equal(part(twice, OPEN2, { now: OPEN2 + 60000 }), none('10:20'));
    // only a CPU or memory incident of a reading keeps a list, and never a test
    for (const incident of [{ subject: 'gpu' }, { detector: 'services', subject: 'database' }, { detector: 'patterns' }, { test: true }]) assert.equal(part(twice.slice(3), OPEN2, { incident }), '', JSON.stringify(incident));
    for (const incident of [{ detector: 'drift', subject: 'memory' }, { detector: 'timeOfDay' }]) assert.equal(part(twice.slice(3), OPEN2, { incident }), none('10:20'), JSON.stringify(incident));
    assert.equal(words(filePage().miFileProgrammes({ events: null, incident: { detector: 'spike', subject: 'cpu' } }, { file: { to: iso(T) } })), '', 'a history that could not be read');
});

test('a failed read of the PC reading is said as that, and never as a reading that was not kept', async () => {
    const reads = async () => words(filePage().miFileReads({ file: { ...await fileFor(iso(T), []), servers: { used: false }, guidance: null } }, { events: [] }));
    tables.hardware = [{ sampled_at: new Date(T - 2 * MIN), cpu_percent: 41.2, memory_percent: 63.7, gpu_percent: null, disk_percent: 71 }];
    assert.match(await reads(), /CPU 41 % Memory 64 %/);
    tables.failed = 'hardware';
    assert.match(await reads(), /The reading of the server PC could not be read\./);
    assert.doesNotMatch(await reads(), /was kept/);
    tables.failed = null;
    tables.hardware = [];
    assert.match(await reads(), /No reading of the server PC was kept for that moment\./);
    tables.failed = 'audit';
    assert.equal(await part1([log('slow answer', 3)]), 'What changed could not be read.');
    tables.failed = null;
});
// <Jun Kai end>
