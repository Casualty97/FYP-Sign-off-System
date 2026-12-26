// Owner: Role 3, Jun Kai.
// Unit tests for a start of the servers while MySQL does not answer yet, for example after a power cut: what a server does
// once at its start is done when MySQL is there (backend/core/untilAnswered.js), and a kiosk page that was loaded meanwhile
// loads itself again (frontend/feedback/js/heartbeat.js). MySQL, the page and the time are stand-ins. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const stub = (name, exports) => { const file = require.resolve(name); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
const db = { fault: null, only: '', asked: [], rows: [], held: null }; // fault: the code that every question gets, or only those with these words. held: the questions that get no answer
const answer = (sql, callback) => { db.asked.push(sql.replace(/\s+/g, ' ').trim()); if (db.held) { db.held.push(callback); return; } setImmediate(() => callback.call({ changes: 0 }, db.fault && sql.includes(db.only) ? Object.assign(new Error(db.fault), { code: db.fault }) : null, db.rows)); };
stub('../../backend/core/db', { all: (sql, params, back) => answer(sql, back), get: (sql, params, back) => answer(sql, (error) => back(error, { count: 3 })), run: (sql, params, back) => answer(sql, back) });

const paths = require('../../backend/core/paths');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'late-database-'));
paths.dataFile = (name) => path.join(folder, name);
paths.DATA = folder;
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const { untilAnswered } = require('../../backend/core/untilAnswered');
const keyCheck = require('../../backend/core/keyCheck');
const retention = require('../../backend/features/archive/retention');
const clockCheck = require('../../backend/core/clockCheck');

const MIN = 60 * 1000, HOUR = 60 * MIN;
const realTimeout = setTimeout;
// the clean ups also read real files, which takes real time on a busy PC. The clock of the test waits until they are read
let reading = 0;
for (const name of ['lstat', 'stat', 'readFile', 'readdir', 'open']) {
    const real = fs.promises[name];
    fs.promises[name] = async (...parts) => { reading++; try { return await real.apply(fs.promises, parts); } finally { reading--; } };
}
const settle = async () => { for (let quiet = 0; quiet < 12; quiet = reading ? 0 : quiet + 1) await new Promise((resolve) => (reading ? realTimeout(resolve, 1) : setImmediate(resolve))); };
const printed = [];
test.beforeEach((t) => {
    db.fault = null; db.only = ''; db.asked = []; db.rows = []; db.held = null;
    printed.length = 0;
    for (const name of ['log', 'warn', 'error', 'debug']) t.mock.method(console, name, (...parts) => { if (name !== 'debug') printed.push(parts.join(' ')); });
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-12-23T04:00:00.000Z') });
    clockCheck.reset();
    t.mock.method(os, 'uptime', () => Date.now() / 1000); // the PC counts on with the clock
});
// the time goes on in steps of 5 seconds, and what each step starts comes to its end
const pass = async (t, ms) => { for (let left = ms; left > 0; left -= 5000) { t.mock.timers.tick(Math.min(5000, left)); await settle(); } await new Promise((resolve) => realTimeout(resolve, 30)); };
// waits in real time, for work that also reads real files
const until = async (done) => { for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => realTimeout(resolve, 20)); };
const count = (words) => db.asked.filter((sql) => sql.includes(words)).length;

test('work that meets a database that does not answer runs again every minute until it could ask, and then never again', async (t) => {
    let runs = 0, fault = 'ECONNREFUSED';
    const run = untilAnswered(async () => { runs++; if (fault) throw Object.assign(new Error(fault), { code: fault }); });
    await run();
    assert.equal(runs, 1);
    await pass(t, 40 * MIN);
    assert.equal(runs, 41);
    fault = null;
    await pass(t, 1 * MIN);
    assert.equal(runs, 42);
    await pass(t, 10 * MIN);
    assert.equal(runs, 42, 'done');
    // a database that is gone again before the next work could ask: the same work waits again
    fault = 'PROTOCOL_CONNECTION_LOST';
    await run();
    fault = null;
    await pass(t, 2 * MIN);
    assert.equal(runs, 44);
});

test('work that is held asks every minute, runs once when it may, and is not left for the next normal run', async (t) => {
    let runs = 0, held = 5 * MIN;
    const run = untilAnswered(async () => { runs++; }, undefined, () => held);
    await run();
    await pass(t, 10 * MIN);
    assert.equal(runs, 0);
    held = 0;
    await pass(t, 1 * MIN);
    assert.equal(runs, 1);
    await pass(t, 10 * MIN);
    assert.equal(runs, 1);
});

test('any other fault waits for the next normal run, and a normal run takes the place of the one that waits', async (t) => {
    let runs = 0, error = { code: 'ER_NO_SUCH_TABLE' };
    const run = untilAnswered(() => { runs++; return error; });
    await run();
    await pass(t, 5 * MIN);
    assert.equal(runs, 1);
    error = { code: 'ETIMEDOUT' };
    await run();
    await pass(t, 30 * 1000);
    await run();
    assert.equal(runs, 3);
    await pass(t, 30 * 1000);
    assert.equal(runs, 3, 'the first wait is over, but the second run began a new one');
    await pass(t, 30 * 1000);
    assert.equal(runs, 4);
    // a normal run that could ask: nothing is left waiting
    error = null;
    await run();
    await pass(t, 10 * MIN);
    assert.equal(runs, 5);
});

test('runs that meet no database at the same time leave one wait, and a wait keeps no program from its end', async (t) => {
    let runs = 0;
    const run = untilAnswered(async () => { runs++; return { code: 'ETIMEDOUT' }; });
    await Promise.all([run(), run(), run()]);
    await pass(t, 1 * MIN);
    assert.equal(runs, 4);
    const file = JSON.stringify(path.join(ROOT, 'backend', 'core', 'untilAnswered.js'));
    const script = spawnSync(process.execPath, ['-e', `require(${file}).untilAnswered(async () => ({ code: 'ETIMEDOUT' }))()`], { timeout: 30000 });
    assert.equal(script.status, 0, 'it ends long before the minute is over');
});

test('a question that MySQL takes and does not answer is not asked again while it is out', async (t) => {
    for (const lost of [null, Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' })]) {
        const said = [];
        db.held = []; db.asked = []; db.rows = [{ email_encrypted: 'not of this key' }];
        keyCheck.warnAtStart({ env: { ENCRYPTION_KEY: 'a'.repeat(64), DB_PASSWORD: 'x' }, warn: (line) => said.push(line) });
        await pass(t, 40 * MIN);
        assert.equal(db.asked.length, 1, 'or each minute would take one more connection of the pool');
        const [answerNow] = db.held;
        db.held = null;
        answerNow(lost, db.rows);
        await pass(t, 2 * MIN);
        assert.deepEqual([db.asked.length, said.length], [2, 1], 'the look is taken again once that question is over');
    }
});

test('the clean ups of a start are done when MySQL comes 40 minutes late, not 6 and 24 hours later', async (t) => {
    db.fault = 'ECONNREFUSED';
    retention.initializeCleanup();
    await pass(t, 40 * MIN);
    assert.deepEqual(printed, [], 'the log is not filled meanwhile: db.js tells that MySQL is not there');
    const DELETE = 'DELETE FROM audit_logs';
    assert.equal(count(DELETE), 0);
    // MySQL is there again, but gone once more when the old audit lines are deleted
    db.only = DELETE; db.asked = [];
    await pass(t, 2 * MIN);
    assert.equal(count('FROM feedback f JOIN users u'), 1, 'the expired sign offs were looked at');
    assert.ok(count(DELETE) > 0);
    assert.deepEqual(printed, []);
    db.fault = null; db.asked = [];
    await pass(t, 2 * MIN);
    assert.equal(count(DELETE), 1, 'the old audit lines were deleted');
    assert.equal(count('FROM feedback f JOIN users u'), 0, 'and the sign offs wait for their next normal run');
    await pass(t, 10 * MIN);
    assert.equal(count(DELETE), 1, 'once');
    await pass(t, 24 * HOUR - 55 * MIN);
    assert.equal(count(DELETE), 1);
    db.fault = 'ER_BAD_FIELD_ERROR'; db.only = '';
    await pass(t, 2 * MIN);
    assert.match(printed.join('\n'), /Error counting audit logs/, 'another fault is told, as before');
});

test('a clean up every 6 hours that meets no MySQL is done again every minute too, and a clean up by hand says that it could not be done', async (t) => {
    retention.initializeCleanup();
    await pass(t, 6 * HOUR - 2 * MIN);
    db.fault = 'ECONNREFUSED'; db.asked = []; printed.length = 0;
    await pass(t, 10 * MIN);
    assert.ok(count('FROM feedback f JOIN users u') > 2, 'once in these 10 minutes without the wait');
    assert.deepEqual(printed, []);
    const told = () => printed.filter((line) => line.includes('Manual cleanup: the database did not answer, so it could not be finished: ECONNREFUSED')).length;
    retention.runManualCleanup();
    await pass(t, 10 * 1000);
    await until(() => told() === 2);
    assert.equal(told(), 2, printed.join(' | '));
    db.fault = null; db.asked = [];
    await pass(t, 2 * MIN);
    assert.equal(count('FROM feedback f JOIN users u'), 1);
    printed.length = 0;
    retention.runManualCleanup();
    await pass(t, 10 * 1000);
    assert.ok(!printed.some((line) => line.includes('could not')), printed.join(' | '));
});

test('the warning about the email key of a start comes when MySQL is there', async (t) => {
    const said = [];
    db.fault = 'ECONNREFUSED';
    keyCheck.warnAtStart({ env: { ENCRYPTION_KEY: 'a'.repeat(64), DB_PASSWORD: 'x' }, warn: (line) => said.push(line) });
    await pass(t, 40 * MIN);
    assert.deepEqual(said, []);
    db.fault = null; db.rows = [{ email_encrypted: 'not of this key' }];
    await pass(t, 1 * MIN);
    assert.equal(said.length, 1);
    assert.match(said[0], /None of the 1 newest stored visitor emails open/);
    await pass(t, 5 * MIN);
    assert.equal(said.length, 1);
});

test('an answer that never comes (a MySQL that hangs) counts as no answer', async (t) => {
    const result = keyCheck.sampleOpens({ all: () => new Promise(() => {}), timeoutMs: 5000 });
    t.mock.timers.tick(5000);
    assert.equal((await result).error.code, 'ETIMEDOUT');
});

// ---------------------------------------------------------------- the kiosk page
// heartbeat.js in a page of stand-ins. status: what GET /api/status answers now, or null for no answer. set: how far the
// clock of the tablet was set, in ms. display: how the start page is shown
function kioskPage() {
    const page = { status: null, reloads: 0, cover: null, asked: 0, listeners: {}, set: 0, display: 'block' };
    const loaded = Date.now();
    class TabletDate extends Date { static now() { return Date.now() + page.set; } }
    const element = () => ({ style: {}, dataset: {}, children: [], setAttribute() {}, append(...more) { this.children.push(...more); }, remove() { page.cover = null; } });
    const context = {
        console, AbortController, setTimeout, clearTimeout, setInterval, Date: TabletDate, performance: { now: () => Date.now() - loaded }, Math, Number, JSON, Promise,
        getComputedStyle: () => ({ display: page.display }),
        localStorage: { getItem: () => 'dev-test', setItem() {} },
        navigator: {},
        location: { pathname: '/feedback', reload: () => { page.reloads++; } },
        document: {
            hidden: false, addEventListener() {}, getElementById: () => ({}), createElement: element,
            body: { classList: { contains: () => false }, appendChild: (cover) => { page.cover = cover; } },
            documentElement: { style: {}, classList: { add() {} } }
        },
        fetch: async (url) => {
            if (url !== '/api/status') return { ok: true };
            page.asked++;
            if (!page.status) throw new Error('no answer');
            return { ok: true, json: async () => ({ online: true, open: true, ...page.status }) };
        }
    };
    context.window = { addEventListener(name, fn) { page.listeners[name] = fn; } };
    vm.runInNewContext(fs.readFileSync(path.join(ROOT, 'frontend', 'feedback', 'js', 'heartbeat.js'), 'utf8'), context);
    return page;
}

test('a kiosk page loaded before MySQL answered is covered, and loads itself again once the server is ready', async (t) => {
    const page = kioskPage();
    page.status = { startedAt: 'a', ready: false };
    await pass(t, 40 * 1000);
    assert.equal(page.cover && page.cover.dataset.kind, 'offline');
    assert.match(page.cover.children[1].textContent, /comes back by itself/);
    await pass(t, 40 * MIN);
    assert.equal(page.reloads, 0, 'not before: the questions could not be read either');
    page.status = { startedAt: 'a', ready: true };
    await pass(t, 10 * 1000);
    assert.equal(page.reloads, 1);
});

test('a clock of the tablet that is set changes neither the 30 seconds before the offline screen nor the 75 seconds after a touch', async (t) => {
    for (const set of [-2 * HOUR, 2 * HOUR]) {
        const page = kioskPage();
        page.status = { startedAt: 'a', ready: false };
        await pass(t, 10 * 1000);
        page.set = set;
        await pass(t, 15 * 1000);
        assert.equal(page.cover, null, 'not yet');
        await pass(t, 15 * 1000);
        assert.equal(page.cover && page.cover.dataset.kind, 'offline');

        const alone = kioskPage();
        alone.status = { startedAt: 'a' };
        await pass(t, 60 * 1000);
        Object.assign(alone, { set, status: null }); // nothing answers any more
        await pass(t, 20 * 1000);
        assert.equal(alone.cover, null, 'not yet');
        await pass(t, 20 * 1000);
        assert.equal(alone.cover && alone.cover.dataset.kind, 'offline');

        const visit = kioskPage();
        Object.assign(visit, { display: 'none', status: { startedAt: 'a' } }); // a visitor is in the form
        await pass(t, 20 * 1000);
        visit.listeners.pointerdown();
        Object.assign(visit, { set, status: { startedAt: 'b' } }); // and the server is started again
        await pass(t, 65 * 1000);
        assert.equal(visit.reloads, 0, 'the visitor may still be there');
        await pass(t, 20 * 1000);
        assert.equal(visit.reloads, 1);
    }
    const untouched = kioskPage();
    Object.assign(untouched, { display: 'none', status: { startedAt: 'a' } });
    await pass(t, 10 * 1000);
    untouched.status = { startedAt: 'b' };
    await pass(t, 20 * 1000);
    assert.equal(untouched.reloads, 1, 'nobody has touched it since it was loaded');
});

test('a closed kiosk keeps its closed screen while MySQL does not answer, and opens with a fresh page', async (t) => {
    const page = kioskPage();
    page.status = { startedAt: 'a', ready: false, open: false, opensAt: '2026-12-24T01:00:00.000Z' };
    await pass(t, 10 * MIN);
    assert.equal(page.cover && page.cover.dataset.kind, 'closed');
    assert.equal(page.reloads, 0);
    page.status = { startedAt: 'a', ready: true };
    await pass(t, 20 * 1000);
    assert.equal(page.reloads, 1);
});

test('a kiosk page of a server that was ready all the time is neither covered nor loaded again', async (t) => {
    const page = kioskPage();
    for (const status of [{ startedAt: 'a', ready: true }, { startedAt: 'a' }]) { // the second: an older server that does not say it
        page.status = status;
        await pass(t, 5 * MIN);
        assert.deepEqual([page.reloads, page.cover], [0, null]);
    }
    assert.ok(page.asked > 20);
});

test('both servers tell the kiosk page whether their database has answered since the start', () => {
    for (const name of ['server.js', 'kioskServer.js']) {
        const source = fs.readFileSync(path.join(ROOT, 'backend', name), 'utf8');
        const route = source.slice(source.indexOf("app.get('/api/status', (req"));
        assert.match(route.slice(0, 900), /ready: db\.reached\(\),/, name);
    }
});
// <Jun Kai end>
