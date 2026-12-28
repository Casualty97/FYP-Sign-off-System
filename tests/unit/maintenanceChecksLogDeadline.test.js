// Owner: Role 3, Jun Kai.
// Unit tests for the overview's reads of the saved path checks (week and line in
// backend/features/maintenance/checksLog.js) against a database that never answers. The database module is replaced
// by a stand in before checksLog.js is loaded, so nothing here reaches MySQL. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// a folder that does not exist: a check that really waits on this PC (waitingChecks.js) is not counted here
Object.assign(require('../../backend/core/paths'), { DATA: path.join(__dirname, 'no-such-folder') });
const DB = require.resolve('../../backend/core/db');
const LOG = require.resolve('../../backend/features/maintenance/checksLog');
const NOW = Date.parse('2026-12-23T02:00:00.000Z');
const kindOf = (sql) => (/GROUP BY b/.test(sql) ? 'line' : 'week');
const OK = 'start:ok,db:ok,questions:ok,save:ok,mail:ok';
const ROWS = { week: [{ steps: OK, state: 'ok', n: '5' }, { steps: 'start:ok,db:down,questions:skipped,save:skipped,mail:ok', state: 'down', n: 1 }], line: [{ b: 55, w: 1, first: new Date('2026-12-23T01:10:00.000Z') }] };
const lost = () => Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// a database stand in. A query waits in it until the test ends it (end), whatever its caller does: closing a
// connection does not stop a query that MySQL is running. While answering is set, a new query is answered at once
function database() {
    const f = { waiting: [], started: { week: 0, line: 0 }, most: { week: 0, line: 0 }, pools: [], answering: false };
    const open = (kind) => f.waiting.filter((query) => query.kind === kind).length;
    f.open = () => ({ week: open('week'), line: open('line') });
    const query = (sql, params, cb) => {
        const kind = kindOf(sql);
        f.started[kind] += 1;
        if (f.answering) return void setImmediate(cb, null, ROWS[kind]);
        f.waiting.push({ kind, cb });
        f.most[kind] = Math.max(f.most[kind], open(kind));
    };
    // every query that waits ends now, with its rows or with an error
    f.end = async (error) => {
        for (const waiting of f.waiting.splice(0)) waiting.cb(error || null, error ? undefined : ROWS[waiting.kind]);
        await pause(5);
    };
    f.pool = { query };
    // get and all are the helpers of the main pool: the same database
    const first = (sql, params, cb) => query(sql, params, (error, rows) => cb(error, rows && rows[0]));
    f.module = { get: first, all: query, run: (sql, params, cb) => cb(null), sidePool: (name, limit, more) => { f.pools.push({ name, limit, more }); return f.pool; } };
    return f;
}
// checksLog.js loaded fresh, with the stand in as its database
function load(f) {
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: f.module };
    delete require.cache[LOG];
    return require(LOG);
}
// a read that starts after its test has ended finds a closed stand in, never the real database module
const CLOSED = { sidePool() { throw new Error('the test is over'); } };
test.afterEach(() => { require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: CLOSED }; delete require.cache[LOG]; });

// every call answered, or 'no answer' for each one that has not answered after ms
const within = (calls, ms) => Promise.all(calls.map((call) => Promise.race([call, new Promise((resolve) => setTimeout(resolve, ms, 'no answer'))])));

test('many overview reads against a database that never answers leave at most one waiting query of each kind, and each one answers null in time', { timeout: 20000 }, async () => {
    const f = database();
    const log = load(f);
    // the page asks again and again while the database hangs
    for (let round = 1; round <= 4; round++) {
        const calls = [];
        for (let i = 0; i < 8; i++) calls.push(log.week(), log.line());
        const started = Date.now();
        const got = await within(calls, 2500);
        assert.deepEqual(f.most, { week: 1, line: 1 }, 'queries that wait in the database at the same time, round ' + round);
        assert.deepEqual(got, calls.map(() => null), 'a part that could not be read in time is null, never an empty week');
        const ms = Date.now() - started;
        assert.ok(round === 1 ? ms >= 1400 && ms < 2300 : ms < 500, 'round ' + round + ' took ' + ms + ' ms');
    }
    assert.deepEqual([f.started, f.open()], [{ week: 1, line: 1 }, { week: 1, line: 1 }]);
    // the database answers again: the two old queries end, and the next call reads the real rows
    f.answering = true;
    await f.end();
    const [week, line] = await within([log.week(NOW), log.line(NOW)], 1000);
    assert.deepEqual(week, { from: '2026-12-16T02:00:00.000Z', passed: 5, checks: 6, mail: 0 });
    assert.equal(line.blocks.length, log.BLOCKS);
    assert.equal(line.blocks[55], 'w');
    assert.equal([...line.blocks].filter((b) => b === '-').length, log.BLOCKS - 1, 'no check ran in the other blocks');
    assert.equal(line.since, '2026-12-23T01:10:00.000Z');
    assert.deepEqual([f.started, f.open()], [{ week: 2, line: 2 }, { week: 0, line: 0 }]);
    // a pool of its own, with a place for each kind. A connection that cannot be made gives its place back before the
    // next round of the page (10 s), and one that died is noticed by the PC itself
    assert.ok(f.pools.length > 0);
    for (const pool of f.pools) assert.deepEqual(pool, { name: 'maintenance-overview', limit: 2, more: { connectTimeout: 5000, keepAliveInitialDelay: 10000 } });
});

test('calls that come while a read of the same kind is out share it, and the next call after it starts a new one', { timeout: 5000 }, async () => {
    const f = database();
    const reads = load(f).createReads({ pool: () => f.pool, waitMs: 1000 });
    const a = reads.week(), b = reads.week(), c = reads.line();
    assert.deepEqual(f.started, { week: 1, line: 1 });
    await f.end();
    const [first, second, line] = await within([a, b, c], 500);
    assert.deepEqual([first.checks, second.checks, line.blocks[55]], [6, 6, 'w']);
    f.answering = true;
    assert.equal((await within([reads.week()], 500))[0].checks, 6);
    assert.deepEqual(f.started, { week: 2, line: 1 }, 'an answer is not kept for a later call');
});

test('the late rows of a read that ran out of time are given to nobody, and a call after them reads again', { timeout: 5000 }, async () => {
    const f = database();
    const reads = load(f).createReads({ pool: () => f.pool, waitMs: 40 });
    assert.deepEqual(await within([reads.week(NOW), reads.line(NOW)], 500), [null, null]);
    // this call comes after the time limit, and the old rows arrive while it is made
    const late = reads.week(NOW + 60000);
    f.answering = true;
    await f.end();
    assert.equal(await late, null, 'the old rows are not the answer of a newer call');
    assert.deepEqual(await reads.week(NOW + 120000), { from: '2026-12-16T02:02:00.000Z', passed: 5, checks: 6, mail: 0 }, 'counted from the time of its own call');
    assert.deepEqual(f.started, { week: 2, line: 1 });
});

test('a query that fails answers null at once, and a query whose connection is lost no longer holds its place', { timeout: 5000 }, async () => {
    const f = database();
    const reads = load(f).createReads({ pool: () => f.pool, waitMs: 1000 });
    const calls = [reads.week(), reads.line()];
    await f.end(Object.assign(new Error('Table missing'), { code: 'ER_NO_SUCH_TABLE' }));
    assert.deepEqual(await within(calls, 500), [null, null]);
    // the wait is over first, and the connection is lost afterwards
    const quick = load(f).createReads({ pool: () => f.pool, waitMs: 40 });
    assert.deepEqual(await within([quick.week(), quick.line()], 500), [null, null]);
    await f.end(lost());
    f.answering = true;
    const [week, line] = await within([quick.week(), quick.line()], 500);
    assert.deepEqual([week.checks, line.blocks[55]], [6, 'w']);
});

test('no check at all is an empty week, and an answer that holds no rows is a week that could not be read', { timeout: 5000 }, async () => {
    const reads = (rows) => load(database()).createReads({ pool: () => ({ query: (sql, params, cb) => setImmediate(cb, null, rows[kindOf(sql)]) }), waitMs: 1000 });
    const empty = reads({ week: [], line: [] });
    assert.deepEqual(await empty.week(NOW), { from: '2026-12-16T02:00:00.000Z', passed: 0, checks: 0, mail: 0 });
    const line = await empty.line(NOW);
    assert.deepEqual([/^-+$/.test(line.blocks), line.since], [true, null]);
    const odd = reads({ week: { affectedRows: 0 }, line: { affectedRows: 0 } });
    assert.deepEqual([await odd.week(), await odd.line()], [null, null]);
});

test('a pool that cannot be asked answers null at once, and the next call asks it again', { timeout: 5000 }, async () => {
    const f = database();
    let broken = true;
    const reads = load(f).createReads({ pool: () => { if (broken) throw new Error('Pool is closed.'); return f.pool; }, waitMs: 1000 });
    assert.deepEqual(await within([reads.week(), reads.line()], 500), [null, null]);
    broken = false;
    f.answering = true;
    assert.equal((await within([reads.week()], 500))[0].checks, 6);
});

test('the overview waits at most 1.5 s for its reads', { timeout: 5000 }, async (t) => {
    const f = database();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const reads = [load(f).week(), load(f).line()], got = [];
    reads.forEach((read) => read.then((value) => got.push(value)));
    const turn = () => new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(1499);
    await turn();
    assert.deepEqual(got, []);
    t.mock.timers.tick(1);
    await turn();
    assert.deepEqual(got, [null, null]);
});

test('a read that ends with an error and rows is not read', { timeout: 5000 }, async () => {
    const reads = load(database()).createReads({ pool: () => ({ query: (sql, params, cb) => setImmediate(cb, lost(), ROWS[kindOf(sql)]) }), waitMs: 1000 });
    assert.deepEqual([await reads.week(), await reads.line()], [null, null]);
});

test('the admin server opens both connections of the overview reads when it starts, and a database that fails then is quiet', { timeout: 5000 }, async () => {
    const f = database();
    const reads = load(f).createReads({ pool: () => f.pool, waitMs: 40 });
    const warm = reads.warm();
    // both questions are out at the same time, so the pool has to open its two connections
    assert.deepEqual(f.open(), { week: 1, line: 1 });
    await f.end(lost());
    await warm;
    f.answering = true;
    assert.equal((await reads.week()).checks, 6, 'the first overview reads as usual');
    const closed = load(f).createReads({ pool: () => { throw new Error('Pool is closed.'); }, waitMs: 40 });
    await closed.warm();
    await load(database()).createReads({ pool: () => ({ query() {} }), waitMs: 40 }).warm();
});

test('the start of the path check asks the two overview reads once', { timeout: 5000 }, async (t) => {
    const f = database();
    load(f);
    const put = (name, exports) => { const file = require.resolve('../../backend/features/' + name); require.cache[file] = { id: file, filename: file, loaded: true, exports }; t.after(() => { delete require.cache[file]; }); };
    // what the steps of a run need: no run starts in this test
    put('aiops/healthRecorder', { latest: () => () => null, maxAgeMs: () => () => 0 });
    put('serverControl/openState', { current: () => null });
    put('feedback/routes', { saveFeedbackToDatabase() {} });
    put('feedback/validationRules', { validateFeedbackSubmission() {} });
    put('feedback/pledgeSentiment', { detectPledgeSentimentRule() {} });
    // the looks at the wall screens have a database question of their own
    let walls = 0;
    put('maintenance/wallPresence', { start() { walls++; } });
    const RUNNER = require.resolve('../../backend/features/maintenance/runner');
    delete require.cache[RUNNER];
    const runner = require(RUNNER);
    t.after(() => { runner.stop(); delete require.cache[RUNNER]; });
    runner.startOnServer({ port: 1, host: '127.0.0.1', cert: null });
    assert.equal(runner.isStarted(), true);
    assert.deepEqual(f.started, { week: 1, line: 1 });
    assert.equal(walls, 1);
    await f.end();
});

test('a read that was answered leaves no timer behind', { timeout: 5000 }, async (t) => {
    const f = database();
    f.answering = true;
    const set = t.mock.method(globalThis, 'setTimeout'), clear = t.mock.method(globalThis, 'clearTimeout');
    const reads = load(f).createReads({ pool: () => f.pool, waitMs: 4000 });
    assert.equal((await reads.week()).checks, 6);
    const limits = set.mock.calls.filter((call) => call.arguments[1] === 4000).map((call) => call.result);
    assert.equal(limits.length, 1, 'the read has one time limit');
    assert.ok(clear.mock.calls.some((call) => call.arguments[0] === limits[0]));
});
// <Jun Kai end>
