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

const ROOT = path.resolve(__dirname, '..', '..');
const stub = (name, exports) => { const file = require.resolve(name); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
const db = { fault: null, only: '', asked: [], rows: [] }; // fault: the code that every question gets, or only those with these words
const answer = (sql, callback) => { db.asked.push(sql.replace(/\s+/g, ' ').trim()); setImmediate(() => callback.call({ changes: 0 }, db.fault && sql.includes(db.only) ? Object.assign(new Error(db.fault), { code: db.fault }) : null, db.rows)); };
stub('../../backend/core/db', { all: (sql, params, back) => answer(sql, back), get: (sql, params, back) => answer(sql, (error) => back(error, { count: 3 })), run: (sql, params, back) => answer(sql, back) });

const paths = require('../../backend/core/paths');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'late-database-'));
paths.dataFile = (name) => path.join(folder, name);
paths.DATA = folder;
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));
const { untilAnswered } = require('../../backend/core/untilAnswered');
const keyCheck = require('../../backend/core/keyCheck');
const retention = require('../../backend/features/archive/retention');

const MIN = 60 * 1000, HOUR = 60 * MIN;
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
const realTimeout = setTimeout; // the clean ups also read real files, which takes real time on a busy PC
const printed = [];
test.beforeEach((t) => {
    db.fault = null; db.only = ''; db.asked = []; db.rows = [];
    printed.length = 0;
    for (const name of ['log', 'warn', 'error', 'debug']) t.mock.method(console, name, (...parts) => { if (name !== 'debug') printed.push(parts.join(' ')); });
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: Date.parse('2026-12-23T04:00:00.000Z') });
});
// the time goes on in steps of 5 seconds, and what each step starts comes to its end
const pass = async (t, ms) => { for (let left = ms; left > 0; left -= 5000) { t.mock.timers.tick(Math.min(5000, left)); await settle(); } await new Promise((resolve) => realTimeout(resolve, 30)); };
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
// heartbeat.js in a page of stand-ins. status: what GET /api/status answers now, or null for no answer
function kioskPage() {
    const page = { status: null, reloads: 0, cover: null, asked: 0, listeners: {} };
    const element = () => ({ style: {}, dataset: {}, children: [], setAttribute() {}, append(...more) { this.children.push(...more); }, remove() { page.cover = null; } });
    const context = {
        console, AbortController, setTimeout, clearTimeout, setInterval, Date, Math, Number, JSON, Promise,
        getComputedStyle: () => ({ display: 'block' }),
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
    context.window = { addEventListener() {} };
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
