// Owner: Role 3, Jun Kai.
// Unit tests for the visitor path checks that could not be saved when they ran (backend/features/maintenance/checksLog.js
// and waitingChecks.js): a check that failed because the database was away is saved later, once, and counted until then.
// The statements run in a real SQL engine. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'waiting-checks-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
Object.assign(require('../../backend/core/paths'), { DATA: DIR });
const FILE = path.join(DIR, 'waiting-checks.jsonl');
const DB = require.resolve('../../backend/core/db');
const LOG = require.resolve('../../backend/features/maintenance/checksLog');
const MIN = 60000, DAY = 24 * 60 * MIN;
// The timeline has blocks of three hours. NOW is the middle of the last whole one, so the checks of the minutes before it
// are in the same block, whatever the time is when the tests run
const BLOCK = 180 * MIN, NOW = Math.floor(Date.now() / BLOCK) * BLOCK - BLOCK / 2;
const iso = (ms) => new Date(ms).toISOString();

const text = (value) => (value instanceof Date ? value.toISOString() : value);
const inSqlite = (sql) => sql.replace(/ FROM DUAL/, '').replace(/<=>/g, 'IS')
    .replace(/FLOOR\(TIMESTAMPDIFF\(SECOND, \?, checked_at\) \/ \?\)/, "FLOOR((strftime('%s', checked_at) - strftime('%s', ?)) / ?)")
    .replace(/UTC_TIMESTAMP\(\) - INTERVAL \? DAY/, "strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-' || ? || ' days')");

// a database that can be up, away (it refuses connections), silent (it takes a statement and never answers), or lost (the
// statement is done, and the connection breaks before the answer)
function database(columns = 'checked_at TEXT, state TEXT, run_trigger TEXT, steps TEXT, step_detail TEXT') {
    const lite = new DatabaseSync(':memory:');
    lite.exec(`CREATE TABLE maintenance_checks (id INTEGER PRIMARY KEY, ${columns})`);
    const f = { is: 'up', sent: [], closed: 0, given: 0, refuse: () => null, held: [] };
    const gone = (code) => Object.assign(new Error(code), { code });
    const query = (sql, params, done) => {
        f.sent.push(sql);
        const answer = (error, rows) => setImmediate(done, error, rows);
        if (f.is === 'away') return answer(gone('ECONNREFUSED'));
        if (f.is === 'silent') return f.held.push([sql, params]);
        const no = f.refuse(params);
        if (no) return answer(no);
        let rows;
        try { rows = lite.prepare(inSqlite(sql)).all(...params.map(text)); } catch (error) {
            return answer(/no column named|no such column/.test(error.message) ? Object.assign(error, { code: 'ER_BAD_FIELD_ERROR', sqlState: '42S22' }) : error);
        }
        return f.is === 'lost' ? answer(gone('PROTOCOL_CONNECTION_LOST')) : answer(null, rows);
    };
    const pool = {
        query,
        getConnection: (done) => {
            if (f.is === 'away') return setImmediate(done, gone('ECONNREFUSED'));
            return setImmediate(done, null, { query, release: () => { f.given += 1; }, destroy: () => { f.closed += 1; } });
        }
    };
    f.module = { run: query, all: query, sidePool: () => pool };
    // a silent MySQL does what it was asked after all, for a connection that is closed by now: the oldest statement
    f.wake = () => { const [sql, params] = f.held.shift(); f.held = []; lite.prepare(inSqlite(sql)).all(...params.map(text)); };
    f.rows = () => lite.prepare('SELECT * FROM maintenance_checks ORDER BY id').all().map((row) => ({ ...row }));
    f.add = (at, state, steps, trigger = 'timer') => lite.prepare('INSERT INTO maintenance_checks (checked_at, state, run_trigger, steps) VALUES (?, ?, ?, ?)').run(iso(at), state, trigger, steps);
    return f;
}
// the admin server starts: checksLog.js loaded fresh, with this database
function start(f) {
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: f.module };
    delete require.cache[LOG];
    return require(LOG);
}
test.beforeEach(() => fs.rmSync(FILE, { force: true }));

const STEPS = ['start', 'db', 'questions', 'save', 'mail'];
const run = (at, states = [], more = {}) => ({
    at: iso(at), trigger: 'timer', state: states.includes('down') ? 'down' : states.includes('warn') ? 'warn' : 'ok',
    steps: STEPS.map((key, i) => ({ key, state: states[i] || 'ok', ms: 3, summary: `${key} at ${iso(at)}` })), ...more
});
const AWAY = ['ok', 'down', 'skipped', 'skipped', 'ok'];
const ago = (minutes) => NOW - minutes * MIN;

test('nine checks that failed while the database was away are saved with the next one, each with its own time and reasons', async () => {
    const f = database(), log = start(f);
    await log.save(run(ago(50)));
    f.is = 'away';
    for (let i = 9; i >= 1; i--) await log.save(run(ago(i * 5), AWAY));
    assert.equal(f.rows().length, 1);
    f.is = 'up';
    await log.save(run(ago(0)));
    const rows = f.rows();
    assert.deepEqual(rows.map((row) => [row.checked_at, row.state]), [[50, 'ok'], ...[45, 40, 35, 30, 25, 20, 15, 10, 5].map((m) => [m, 'down']), [0, 'ok']].map(([m, state]) => [iso(ago(m)), state]));
    assert.equal(rows[3].steps, 'start:ok,db:down,questions:skipped,save:skipped,mail:ok');
    assert.equal(JSON.parse(rows[3].step_detail)[1].summary, `db at ${iso(ago(35))}`);
    assert.deepEqual([(await log.week(NOW)).checks, (await log.week(NOW)).passed], [11, 2]);
    await log.save(run(NOW + MIN));
    assert.equal(f.rows().length, 12, 'nothing is sent a second time');
});

test('until the next check runs, the week and the timeline count what waits', async () => {
    const f = database(), log = start(f);
    f.add(ago(300), 'ok', 'start:ok,db:ok,questions:ok,save:ok,mail:ok');
    f.is = 'away';
    for (let i = 3; i >= 1; i--) await log.save(run(ago(i), AWAY));
    // the check of 10 days ago waits too, and it is in neither of the two
    await log.save(run(ago(10 * 24 * 60), AWAY));
    assert.deepEqual([await log.week(NOW), await log.line(NOW)], [null, null], 'nothing is said about the week while the database is away');
    f.is = 'up';
    const [week, line] = [await log.week(NOW), await log.line(NOW)];
    assert.deepEqual([week.checks, week.passed], [4, 1]);
    assert.equal(line.blocks[Math.floor((ago(2) - Date.parse(line.from)) / log.BLOCK_MS)], 'd');
    assert.equal(line.since, iso(ago(300)));
    await log.save(run(ago(0)));
    assert.deepEqual([(await log.week(NOW)).checks, (await log.line(NOW)).blocks], [5, line.blocks], 'and nothing is counted twice when it is saved');
    // a database with no check in it yet
    const empty = database(), first = start(empty);
    empty.is = 'away';
    await first.save(run(ago(2), AWAY));
    empty.is = 'up';
    assert.equal((await first.line(NOW)).since, iso(ago(2)));
});

test('the server stops in the middle of an outage: what waits is saved after the start, and the file goes', async () => {
    const f = database(), log = start(f);
    f.is = 'away';
    for (const m of [30, 25, 20]) await log.save(run(ago(m), AWAY));
    const again = start(f);
    f.is = 'up';
    assert.equal((await again.week(NOW)).checks, 3, 'counted right after the start');
    f.is = 'away';
    await again.save(run(ago(15), AWAY));
    const third = start(f);
    f.is = 'up';
    await third.save(run(ago(10)));
    assert.deepEqual(f.rows().map((row) => row.checked_at), [30, 25, 20, 15, 10].map((m) => iso(ago(m))));
    assert.ok(f.rows().every((row) => JSON.parse(row.step_detail).length === 5));
    assert.equal(fs.existsSync(FILE), false);
    // the PC lost its power while a line was written: the others are saved, and so is the next one
    f.is = 'away';
    await third.save(run(ago(9), AWAY));
    fs.appendFileSync(FILE, '\n["2026-12-2');
    const fourth = start(f);
    await fourth.save(run(ago(8), AWAY));
    const fifth = start(f);
    f.is = 'up';
    await fifth.save(run(ago(7)));
    assert.deepEqual(f.rows().slice(5).map((row) => row.checked_at), [9, 8, 7].map((m) => iso(ago(m))));
});

test('the file through more than one start: each check stands in it once, also when two end at the same time', async () => {
    fs.rmSync(DIR, { recursive: true, force: true }); // a new PC has no folder for it yet
    const f = database(), log = start(f), inFile = () => fs.readFileSync(FILE, 'utf8').split('\n').filter(Boolean).length;
    f.is = 'away';
    await Promise.all([log.save(run(ago(30), AWAY)), log.save(run(ago(29), AWAY))]);
    assert.equal(inFile(), 2);
    await start(f).save(run(ago(25), AWAY));
    await start(f).save(run(ago(20), AWAY));
    assert.equal(inFile(), 4);
    fs.appendFileSync(FILE, '\nnull\n5\n{}');
    const last = start(f);
    f.is = 'up';
    assert.equal((await last.week(NOW)).checks, 4, 'a line that is no check is left out');
    await last.save(run(ago(15)));
    assert.deepEqual(f.rows().map((row) => row.checked_at), [30, 29, 25, 20, 15].map((m) => iso(ago(m))));
    assert.equal(fs.existsSync(FILE), false);
});

test('another program holds the file: it is not deleted, and it is read again at the next check', async (t) => {
    const f = database(), away = async (minutes) => { f.is = 'away'; const log = start(f); for (const m of minutes) await log.save(run(ago(m), AWAY)); };
    await away([50, 45, 40]);
    const real = fs.readFileSync, held = { now: true };
    t.mock.method(fs, 'readFileSync', (file, ...more) => {
        if (file === FILE && held.now) throw Object.assign(new Error('busy'), { code: 'EBUSY' });
        return real(file, ...more);
    });
    const log = start(f);
    f.is = 'up';
    await log.save(run(ago(35)));
    assert.deepEqual([f.rows().length, fs.existsSync(FILE)], [1, true], 'the new check is saved, and the file stays');
    // the database goes away again while the file is held: these two wait after the ones of the file
    f.is = 'away';
    await log.save(run(ago(30), AWAY));
    held.now = false;
    await log.save(run(ago(25), AWAY));
    f.is = 'up';
    assert.equal((await log.week(NOW)).checks, 6, 'each of them is counted once');
    await log.save(run(ago(20)));
    assert.deepEqual(f.rows().map((row) => row.checked_at), [35, 50, 45, 40, 30, 25, 20].map((m) => iso(ago(m))));
    assert.equal(fs.existsSync(FILE), false);
});

test('a check whose answer got lost is in the table once', async () => {
    const f = database(), log = start(f);
    f.is = 'lost';
    await log.save(run(ago(10)));
    assert.equal(f.rows().length, 1);
    f.is = 'up';
    assert.equal((await start(f).week(NOW)).checks, 2, 'nobody knows yet that it is there');
    await log.save(run(ago(5)));
    assert.deepEqual(f.rows().map((row) => row.checked_at), [iso(ago(10)), iso(ago(5))]);
    // two checks of the same second that found different things are two checks
    await log.save(run(ago(5), [], { trigger: 'button' }));
    await log.save(run(ago(5), ['ok', 'ok', 'ok', 'ok', 'warn']));
    const slower = run(ago(5));
    slower.steps[0].ms = 4;
    await log.save(slower);
    assert.equal(f.rows().length, 5);
    // the time in the table has whole seconds: a check with a part of a second finds its own row as well
    f.is = 'lost';
    await log.save(run(ago(4) + 600));
    f.is = 'up';
    await log.save(run(ago(3) + 400));
    assert.deepEqual(f.rows().slice(5).map((row) => row.checked_at), [iso(ago(4) + 1000), iso(ago(3))]);
});

test('a database that takes a check and never answers does not hold up the checks after it', { timeout: 10000 }, async () => {
    const f = database(), log = start(f);
    const { save, waiting } = log.createSaves({ file: FILE, answerMs: 60 });
    f.is = 'silent';
    const began = Date.now();
    await save(run(ago(10), AWAY));
    await save(run(ago(5), AWAY));
    assert.ok(Date.now() - began < 2000);
    assert.deepEqual([waiting().length, f.closed, f.given], [2, 2, 0], 'its connection is closed, so the next check gets a new one');
    f.is = 'up';
    // MySQL does what it was asked after all, before the check is sent again
    f.wake();
    assert.equal(f.rows().length, 1);
    await save(run(ago(0)));
    assert.deepEqual(f.rows().map((row) => row.checked_at), [10, 5, 0].map((m) => iso(ago(m))));
    // and the other way round: the check is sent again, and MySQL does the old statement after it
    f.is = 'silent';
    await save(run(ago(-5), AWAY));
    f.is = 'up';
    await save(run(ago(-10)));
    f.wake();
    assert.equal(f.rows().length, 5);
    assert.equal(waiting().length, 0);
    // a connection that comes too late is given back
    const given = f.given, late = log.createSaves({ file: FILE, answerMs: 30, pool: () => ({ getConnection: (done) => setTimeout(done, 90, null, { query() { throw new Error('nothing is sent on it'); }, release: () => { f.given += 1; }, destroy() {} }) }) });
    await late.save(run(ago(-15)));
    await new Promise((resolve) => { setTimeout(resolve, 120); });
    assert.deepEqual([late.waiting().length, f.given], [1, given + 1]);
    // and an answer that comes too late changes nothing: its connection is closed already
    const ends = [], slow = log.createSaves({ file: FILE, answerMs: 30, pool: () => ({ getConnection: (done) => done(null, { query: (sql, params, answer) => setTimeout(answer, 90, null), release: () => ends.push('given back'), destroy: () => ends.push('closed') }) }) });
    await slow.save(run(ago(-20)));
    await new Promise((resolve) => { setTimeout(resolve, 120); });
    assert.deepEqual(ends, ['closed']);
});

test('checks that end at the same time are saved once each, and one that the database refuses is left out', async () => {
    const f = database(), log = start(f);
    f.is = 'away';
    for (const m of [30, 25, 20]) await log.save(run(ago(m), AWAY));
    f.is = 'up';
    f.sent.length = 0;
    await Promise.all([log.save(run(ago(3))), log.save(run(ago(2))), log.save(run(ago(1)))]);
    assert.equal(f.sent.filter((sql) => sql.startsWith('INSERT')).length, 6, 'one statement for each');
    assert.deepEqual(f.rows().map((row) => row.checked_at), [30, 25, 20, 3, 2, 1].map((m) => iso(ago(m))));
    f.is = 'away';
    for (const m of [-1, -2, -3]) await log.save(run(ago(m), AWAY));
    f.is = 'up';
    f.refuse = (params) => (text(params[0]) === iso(ago(-2)) ? Object.assign(new Error('Data too long'), { code: 'ER_DATA_TOO_LONG', sqlState: '22001' }) : null);
    await log.save(run(ago(-4)));
    assert.deepEqual(f.rows().slice(6).map((row) => row.checked_at), [-1, -3, -4].map((m) => iso(ago(m))));
    assert.equal((await log.week(NOW)).checks, 9);
    // a sign that the column cannot hold, as MySQL says it. A full disk has the same general state, and then the check waits
    f.refuse = (params) => (text(params[0]) === iso(ago(-5)) ? Object.assign(new Error('Incorrect string value'), { code: 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD', errno: 1366, sqlState: 'HY000' }) : null);
    await log.save(run(ago(-5)));
    await log.save(run(ago(-6)));
    f.refuse = () => Object.assign(new Error('Disk full'), { code: 'ER_DISK_FULL', errno: 1021, sqlState: 'HY000' });
    await log.save(run(ago(-7)));
    f.refuse = () => null;
    await log.save(run(ago(-8)));
    assert.deepEqual(f.rows().slice(9).map((row) => row.checked_at), [-6, -7, -8].map((m) => iso(ago(m))));
});

test('a database without the table or without the reasons of migration 018', async (t) => {
    const said = t.mock.method(console, 'warn', () => {});
    const f = database(), log = start(f);
    f.refuse = () => Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE', sqlState: '42S02' });
    for (const m of [30, 25]) await log.save(run(ago(m)));
    assert.equal(said.mock.callCount(), 1);
    f.refuse = () => null;
    await log.save(run(ago(20)));
    assert.equal(f.rows().length, 3, 'the checks wait until the table is there');
    const old = database('checked_at TEXT, state TEXT, run_trigger TEXT, steps TEXT'), before = start(old);
    old.is = 'lost';
    await before.save(run(ago(10)));
    old.is = 'up';
    await before.save(run(ago(5)));
    assert.deepEqual(old.rows().map((row) => [row.checked_at, row.steps]), [10, 5].map((m) => [iso(ago(m)), 'start:ok,db:ok,questions:ok,save:ok,mail:ok']));
});

test('a very long outage keeps the newest checks, and a disk that cannot be written keeps them in memory', async () => {
    const f = database(), log = start(f);
    f.is = 'away';
    const { createWaiting } = require('../../backend/features/maintenance/waitingChecks');
    const sent = [], make = () => createWaiting({ file: FILE, most: 3, report() {}, send: async (row) => { if (f.is === 'away') throw new Error('away'); sent.push(row[0]); } });
    const list = make();
    for (let i = 1; i <= 5; i++) await list.add([i]);
    assert.deepEqual(list.list(), [[3], [4], [5]]);
    assert.deepEqual(make().list(), [[3], [4], [5]]);
    f.is = 'up';
    await list.add([6]);
    assert.deepEqual(sent, [4, 5, 6]);
    f.is = 'away';
    fs.mkdirSync(FILE);
    const told = [];
    assert.deepEqual(createWaiting({ file: FILE, report: (error) => told.push(error.code), send() {} }).list(), []);
    assert.equal(told.length, 1, 'a file that is there and cannot be read is told');
    await log.save(run(ago(5), AWAY));
    await log.save(run(ago(4), AWAY));
    f.is = 'up';
    await log.save(run(ago(3)));
    assert.equal(f.rows().length, 3);
    fs.rmdirSync(FILE);
});

test('a check passed when a visitor could sign off: mail is counted on its own, and a step that is not known is no pass', async () => {
    const f = database(), log = start(f);
    const add = (n, state, steps) => { for (let i = 0; i < n; i++) f.add(ago(60 + i), state, steps); };
    add(4, 'ok', 'start:ok,db:ok,questions:ok,save:ok,mail:ok');
    add(3, 'warn', 'start:ok,db:ok,questions:ok,save:ok,mail:warn');
    add(2, 'ok', 'start:ok,db:ok,questions:ok,save:ok,mail:unknown');
    add(1, 'down', 'start:ok,db:ok,questions:ok,save:ok,mail:down');
    const week = () => log.week(NOW).then(({ passed, checks, mail }) => [passed, checks, mail]);
    assert.deepEqual(await week(), [10, 10, 4]);
    // the photo folder fails, there are no questions, the database is away, a check from before the test sign off, no steps
    add(1, 'warn', 'start:ok,db:ok,questions:ok,save:warn,mail:ok');
    add(1, 'warn', 'start:ok,db:ok,questions:warn,save:skipped,mail:ok');
    add(1, 'down', 'start:ok,db:down,questions:skipped,save:skipped,mail:warn');
    add(1, 'ok', 'start:ok,db:ok,questions:ok,mail:ok');
    add(1, 'ok', '');
    assert.deepEqual(await week(), [10, 15, 5]);
    f.is = 'away';
    await log.save(run(ago(4), ['ok', 'ok', 'ok', 'ok', 'warn']));
    await log.save(run(ago(3), ['ok', 'ok', 'ok', 'down']));
    f.is = 'up';
    assert.deepEqual(await week(), [11, 17, 6], 'also for the ones that wait');
});

test('one check says one of four things about signing off', () => {
    const { signOffOf, NEEDED } = require('../../backend/features/maintenance/dependencies');
    const of = (states, state = 'ok') => signOffOf({ steps: NEEDED.map((key, i) => `${key}:${states[i] || 'ok'}`).join(','), state });
    assert.equal(of([]), 'passed');
    for (let i = 0; i < 4; i++) for (const [state, says] of [['down', 'down'], ['warn', 'warn'], ['skipped', 'unknown'], ['unknown', 'unknown']]) assert.equal(of(Object.assign([], { [i]: state })), says, NEEDED[i] + ' ' + state);
    assert.equal(of(['warn', 'down', 'skipped', 'skipped'], 'down'), 'down', 'the worst one counts');
    assert.deepEqual(['down', 'ok', 'warn'].map((state) => signOffOf({ steps: '', state })), ['down', 'unknown', 'unknown']);
});

test('a check on a day without trouble is one statement and no file, and old checks go once an hour', async () => {
    const f = database(), log = start(f);
    f.add(NOW - 9 * DAY, 'ok', 'start:ok');
    const clocks = () => process.getActiveResourcesInfo().filter((kind) => kind === 'Timeout').length, before = clocks();
    await log.save(run(ago(5)));
    assert.equal(clocks(), before, 'the clock of the time limit ends with the answer');
    assert.deepEqual(f.sent.map((sql) => sql.split(' ')[0]), ['INSERT', 'DELETE']);
    assert.deepEqual(f.rows().map((row) => row.checked_at), [iso(ago(5))]);
    await log.save(run(ago(0)));
    assert.deepEqual([f.sent.length, f.given, f.closed, fs.readdirSync(DIR)], [3, 3, 0, []]);
    // the clean up fails: that is no reason to keep the check, and it is not an error of the check
    const g = database(), second = start(g);
    g.refuse = (params) => (params.length === 1 ? new Error('locked') : null);
    await second.save(run(ago(0)));
    assert.deepEqual([g.rows().length, fs.readdirSync(DIR)], [1, []]);
});
// <Jun Kai end>
