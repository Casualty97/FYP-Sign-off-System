// Owner: Role 3, Jun Kai.
// Unit tests for the overview's reads of the saved path checks (week and line in
// backend/features/maintenance/checksLog.js) against a database that never answers. The database module is replaced
// by a stand in before checksLog.js is loaded, so nothing here reaches MySQL. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');

const DB = require.resolve('../../backend/core/db');
const LOG = require.resolve('../../backend/features/maintenance/checksLog');
const kindOf = (sql) => (/GROUP BY/.test(sql) ? 'line' : 'week');
const ROWS = { week: [{ checks: 6, passed: '5' }], line: [{ b: 55, w: 1, first: new Date('2026-12-23T01:10:00.000Z') }] };

// a database stand in: every query waits until the test answers it. open counts the queries that are started and not
// yet answered or stopped, of each kind; a query on a closed connection is no longer open
function database() {
    const f = { open: { week: 0, line: 0 }, started: { week: 0, line: 0 }, connections: [], pools: [], answering: false, late: false, connectWait: 0, connectError: null };
    const answer = (kind, cb) => (f.answering ? setImmediate(() => cb(null, ROWS[kind])) : null);
    function connection() {
        const c = { released: false, destroyed: false, waiting: null };
        c.query = (sql, params, cb) => {
            const kind = kindOf(sql);
            f.started[kind] += 1;
            f.open[kind] += 1;
            c.waiting = { kind, cb };
            if (f.answering) {
                setImmediate(() => {
                    if (!c.waiting || c.destroyed) return;
                    c.waiting = null;
                    f.open[kind] -= 1;
                    cb(null, ROWS[kind]);
                });
            }
        };
        c.release = () => { c.released = true; };
        c.destroy = () => {
            c.destroyed = true;
            if (c.waiting) { f.open[c.waiting.kind] -= 1; if (f.late) setImmediate(c.waiting.cb, Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' })); c.waiting = null; }
        };
        f.connections.push(c);
        return c;
    }
    const pool = {
        getConnection(cb) {
            if (f.connectError) return setImmediate(cb, f.connectError);
            setTimeout(() => cb(null, connection()), f.connectWait);
        }
    };
    // the main pool's helpers, which the reads used before they had a pool of their own: the same database
    const main = (sql, params, cb) => {
        const kind = kindOf(sql);
        f.started[kind] += 1;
        f.open[kind] += 1;
        answer(kind, (err, rows) => { f.open[kind] -= 1; cb(err, kind === 'week' ? rows[0] : rows); });
    };
    f.module = { get: main, all: main, run: (sql, params, cb) => cb(null), sidePool: (name, limit, more) => { f.pools.push({ name, limit, more }); return pool; } };
    f.pool = pool;
    return f;
}
// checksLog.js loaded fresh, with the stand in as its database
function load(f) {
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: f.module };
    delete require.cache[LOG];
    return require(LOG);
}
test.afterEach(() => { delete require.cache[DB]; delete require.cache[LOG]; });

// every call answered, or 'no answer' for each one that has not answered after ms
const within = (calls, ms) => Promise.all(calls.map((call) => Promise.race([call, new Promise((resolve) => setTimeout(resolve, ms, 'no answer'))])));

test('many overview reads against a database that never answers leave at most one waiting query of each kind, and each one answers null in time', { timeout: 10000 }, async () => {
    const f = database();
    const log = load(f);
    const calls = [];
    for (let i = 0; i < 8; i++) calls.push(log.week(), log.line());
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(f.open.week <= 1 && f.open.line <= 1, 'waiting queries: ' + JSON.stringify(f.open));
    const started = Date.now();
    const got = await within(calls, 2500);
    assert.deepEqual(got, calls.map(() => null), 'a part that could not be read in time is null, never an empty week');
    assert.ok(Date.now() - started < 2000);
    assert.deepEqual(f.open, { week: 0, line: 0 }, 'the query that ran out of time is stopped');
    // more calls while the database still hangs: still at most one of each kind
    const more = [log.week(), log.line(), log.week(), log.line()];
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.ok(f.open.week <= 1 && f.open.line <= 1, 'waiting queries: ' + JSON.stringify(f.open));
    assert.deepEqual(await within(more, 2500), [null, null, null, null]);
    // the database answers again: the next call reads the real rows
    f.answering = true;
    const [week, line] = await within([log.week(Date.parse('2026-12-23T02:00:00.000Z')), log.line(Date.parse('2026-12-23T02:00:00.000Z'))], 2500);
    assert.deepEqual(week, { from: '2026-12-16T02:00:00.000Z', passed: 5, checks: 6 });
    assert.equal(line.blocks.length, log.BLOCKS);
    assert.equal(line.blocks[55], 'w');
    assert.equal([...line.blocks].filter((b) => b === '-').length, log.BLOCKS - 1, 'no check ran in the other blocks');
    assert.deepEqual(f.open, { week: 0, line: 0 });
    assert.equal(f.pools.length > 0 && f.pools.every((p) => p.name === 'maintenance-overview' && p.limit === 2 && p.more.waitForConnections === false), true, JSON.stringify(f.pools));
    // a connection that cannot be made gives its place back before the next read needs it
    assert.ok(f.pools.every((p) => p.more.connectTimeout > 0 && p.more.connectTimeout < log.READ_WAIT_MS), JSON.stringify(f.pools));
});

test('calls that come while a read of the same kind is out share it, and the next call after it starts a new one', { timeout: 5000 }, async () => {
    const f = database();
    const reads = load(f).createReads({ pool: () => f.pool, waitMs: 40 });
    const a = reads.week(), b = reads.week(), c = reads.line();
    assert.equal(a, b, 'the same read');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(f.started, { week: 1, line: 1 });
    assert.deepEqual(await within([a, b, c], 500), [null, null, null]);
    f.answering = true;
    const week = await within([reads.week()], 500);
    assert.equal(week[0].checks, 6);
    assert.deepEqual(f.started, { week: 2, line: 1 });
});

test('a connection that answers goes back to the pool, and one that failed or ran out of time is closed', { timeout: 5000 }, async () => {
    const f = database();
    const reads = load(f).createReads({ pool: () => f.pool, waitMs: 40 });
    assert.equal(await reads.week(), null);
    assert.deepEqual([f.connections[0].destroyed, f.connections[0].released], [true, false]);
    f.answering = true;
    assert.equal((await reads.week()).passed, 5);
    assert.deepEqual([f.connections[1].destroyed, f.connections[1].released], [false, true]);
    // a query that fails: null, and the connection is closed instead of going back
    const broken = { query: (sql, params, cb) => setImmediate(cb, Object.assign(new Error('Table missing'), { code: 'ER_NO_SUCH_TABLE' })), release() { broken.released = true; }, destroy() { broken.destroyed = true; } };
    const failing = load(f).createReads({ pool: () => ({ getConnection: (cb) => setImmediate(cb, null, broken) }), waitMs: 40 });
    assert.equal(await failing.line(), null);
    assert.deepEqual([broken.destroyed, broken.released], [true, undefined]);
    // rows that are not a list are not read as a week with no checks
    const odd = { query: (sql, params, cb) => setImmediate(cb, null, { affectedRows: 0 }), release() {}, destroy() {} };
    const strange = load(f).createReads({ pool: () => ({ getConnection: (cb) => setImmediate(cb, null, odd) }), waitMs: 40 });
    assert.deepEqual([await strange.week(), await strange.line()], [null, null]);
    const none = { query: (sql, params, cb) => setImmediate(cb, null, []), release() {}, destroy() {} };
    assert.equal(await load(f).createReads({ pool: () => ({ getConnection: (cb) => setImmediate(cb, null, none) }), waitMs: 40 }).week(), null);
});

test('a connection that comes after the time limit is closed at once, and a late failure changes nothing', { timeout: 5000 }, async () => {
    const f = database();
    f.connectWait = 80;
    const reads = load(f).createReads({ pool: () => f.pool, waitMs: 40 });
    assert.equal(await reads.week(), null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(f.connections.length, 1);
    assert.deepEqual([f.connections[0].destroyed, f.started.week], [true, 0], 'no query is sent on it');
    // a query that answers with an error after it was stopped
    f.connectWait = 0;
    f.late = true;
    assert.equal(await reads.line(), null);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual([f.connections[1].destroyed, f.connections[1].released], [true, false]);
});

test('a pool that has no connection free, or that cannot be asked at all, answers null at once', { timeout: 5000 }, async () => {
    const f = database();
    f.connectError = Object.assign(new Error('No connections available.'), { code: 'POOL_CONNLIMIT' });
    const reads = load(f).createReads({ pool: () => f.pool, waitMs: 1000 });
    const started = Date.now();
    assert.equal(await reads.week(), null);
    assert.ok(Date.now() - started < 500);
    const broken = load(f).createReads({ pool: () => { throw new Error('Pool is closed.'); }, waitMs: 1000 });
    assert.deepEqual(await within([broken.week(), broken.line()], 500), [null, null]);
});

test('a query that throws answers null at once, and rows that come after the time limit never put a closed connection back', { timeout: 5000 }, async () => {
    const f = database();
    const seen = [];
    const given = (query) => ({ getConnection: (cb) => setImmediate(cb, null, { query, release: () => seen.push('released'), destroy: () => seen.push('closed') }) });
    const throwing = load(f).createReads({ pool: () => given(() => { throw new Error('Cannot send'); }), waitMs: 1000 });
    assert.deepEqual(await within([throwing.week()], 500), [null]);
    assert.deepEqual(seen, ['closed']);
    // the rows arrive 40 ms after the read was given up
    seen.length = 0;
    const slow = load(f).createReads({ pool: () => given((sql, params, cb) => setTimeout(cb, 80, null, ROWS.week)), waitMs: 40 });
    assert.equal(await slow.week(), null);
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(seen, ['closed'], 'closed once, and not handed back');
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
