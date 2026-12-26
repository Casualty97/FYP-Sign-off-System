// Owner: Role 3, Jun Kai.
// Unit tests for the database connections of the step by step help (backend/features/maintenance/guideConnections.js).
// They use the real driver against a small MySQL on this PC that answers as slowly as each test says, so the numbers of
// connections and statements are the ones that a real server would see. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2');
const { slowMysql } = require('./helpers/slowMysql');
const { createConnections, SETUP_MS, QUESTION_MS, READY, POOL } = require('../../backend/features/maintenance/guideConnections');

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (done) => { for (let i = 0; i < 400 && !done(); i++) await wait(5); assert.ok(done(), 'it never got there'); };
const LIMITS = { setupMs: 1000, questionMs: 250, leastMs: 20, keepMs: 60000, retryMs: 60000 };

// a MySQL, the pool of the guide on it with the listeners of db.js, and the connections over that pool. took: how long a
// question took, with its answer or the code of its error
async function line(t, how, limits) {
    const s = await slowMysql({ answer: (sql) => [[{ said: sql.split(' */ ')[1] }], ['said']], ...how });
    const [, connectionLimit, more] = POOL;
    const pool = mysql.createPool({ host: '127.0.0.1', port: s.port, user: 'test', connectionLimit, ...more, connectTimeout: { ...LIMITS, ...limits }.setupMs });
    pool.on('connection', (connection) => connection.query("SET time_zone = '+00:00'"));
    const c = createConnections({ ...LIMITS, pool: () => pool, ...limits });
    t.after(async () => { pool.end(() => {}); await s.close(); });
    const took = async (sql = 'SELECT 1', ...rest) => {
        const from = performance.now();
        const said = await c.query(sql, [], ...rest).then((rows) => rows[0].said, (error) => error.code);
        return [said, performance.now() - from];
    };
    return { s, c, pool, took };
}

test('a question on a new connection needs three round trips, and one on a connection that was prepared needs one', async (t) => {
    const { s, c, took } = await line(t, { roundTripMs: 200 });
    // 600 ms in all, and still an answer: the limit of 250 ms counts from the moment the question is sent
    const [said, cold] = await took('SELECT a FROM t');
    assert.equal(said, 'a FROM t');
    assert.ok(cold >= 590 && cold < 900, `${cold} ms`);
    assert.deepEqual(s.statements, ["SET time_zone = '+00:00'", 'SELECT /*+ MAX_EXECUTION_TIME(250) */ a FROM t']);
    c.prepare();
    await until(() => s.made === READY);
    await wait(450);
    const three = await Promise.all([took(), took(), took()]);
    for (const [, ms] of three) assert.ok(ms >= 190 && ms < 400, `${ms} ms`);
    assert.deepEqual([s.made, s.selects(), s.statements.length], [3, 4, 7], 'three connections, one time zone for each, and no question that nobody asked');
    assert.deepEqual([SETUP_MS, QUESTION_MS, READY, POOL], [5000, 3000, 3, ['guide-records', 5, { connectTimeout: 5000, keepAliveInitialDelay: 10000, waitForConnections: false }]]);
});

test('looking at the box for a long time opens three connections once and asks nothing, and they are closed after their last use', async (t) => {
    const { s, c, took } = await line(t, { roundTripMs: 20 }, { keepMs: 400 });
    await wait(50);
    assert.equal(s.made, 0, 'nothing is opened while nobody looks');
    // longer than they are kept, because each look keeps them
    for (let i = 0; i < 12; i++) { c.prepare(); c.prepare(); await wait(60); }
    assert.deepEqual([s.made, s.open, s.statements.length, s.selects()], [3, 3, 3, 0]);
    // so does each question, for all of them
    for (let i = 0; i < 5; i++) { await took(); await wait(150); }
    assert.deepEqual([s.made, s.open], [3, 3]);
    await until(() => s.open === 0);
    // the next look opens them again
    c.prepare();
    await until(() => s.made === 6 && s.open === 3);
});

test('a press right after the box was opened uses the connections that are on their way, and opens no other ones', async (t) => {
    const { s, c, took } = await line(t, { roundTripMs: 100 });
    // the box, and then the press with its three questions, before one of the connections is ready
    for (const later of [0, 50, 150]) {
        s.kill();
        await until(() => s.open === 0);
        await wait(20);
        [s.made, s.statements.length] = [0, 0];
        const looked = performance.now();
        c.prepare();
        await wait(later);
        const waited = performance.now() - looked; // a busy PC waits longer than it was told
        const all = await Promise.all([took('SELECT a'), took('SELECT b'), took('SELECT c')]);
        assert.deepEqual([all.map(([said]) => said), s.made, s.selects()], [['a', 'b', 'c'], 3, 3], `${later} ms after the look`);
        for (const [, ms] of all) assert.ok(ms >= 290 - waited && ms < 440 - waited, `${ms} ms after ${waited} ms`);
    }
    // one is free and two are on their way: a question takes the free one and waits for nothing
    s.kill();
    await until(() => s.open === 0);
    await wait(20);
    s.made = 0;
    await took();
    c.prepare();
    await wait(20);
    const [, ms] = await took();
    assert.ok(ms >= 90 && ms < 190, `${ms} ms`);
    assert.equal(s.made, 3);
    // looking again takes nothing away from a question, and a question that is out counts as one of the three
    c.prepare();
    await Promise.all([took(), took(), took()]);
    assert.equal(s.made, 3);
    s.kill();
    await until(() => s.open === 0);
    await wait(20);
    s.made = 0;
    const own = took();
    await until(() => s.made === 1);
    await wait(210);
    c.prepare();
    await own;
    await wait(250);
    assert.equal(s.made, 3);
    // more questions than the three that were prepared: the others open their own
    s.kill();
    await until(() => s.open === 0);
    await wait(20);
    s.made = 0;
    c.prepare();
    assert.deepEqual([(await Promise.all(['a', 'b', 'c', 'd', 'e'].map((x) => took('SELECT ' + x)))).map(([said]) => said), s.made], [['a', 'b', 'c', 'd', 'e'], 5]);
    // a question that is over before its connection came leaves it to the next one
    s.kill();
    await until(() => s.open === 0);
    await wait(20);
    s.made = 0;
    c.prepare();
    const gone = took('SELECT a', performance.now() + 60);
    assert.deepEqual([(await gone)[0], (await took('SELECT b'))[0], s.made], ['GUIDE_TOO_LATE', 'b', 3]);
    // the ones that are on their way fail: each question that waits for one gets the error, and none waits for ever
    s.kill();
    await until(() => s.open === 0);
    await wait(20);
    s.hang = 'connect';
    c.prepare();
    const lost = [took(), took(), took()];
    await wait(50);
    s.kill();
    assert.deepEqual((await Promise.all(lost)).map(([said]) => said), Array(3).fill('PROTOCOL_CONNECTION_LOST'));
});

test('what a question does with the connection that it gets, step by step', async () => {
    // a pool that hands out what the test says, when it says it
    const asked = [], log = [];
    const pool = { on: (sign, fn) => { pool.made = fn; }, getConnection: (done) => asked.push(done) };
    const give = (i, name) => {
        const connection = { on() {}, release: () => log.push(name + ' back'), destroy: () => log.push(name + ' goodbye'), stream: { destroy: () => log.push(name + ' closed') }, query: (question, done) => { log.push(name + ' asked'); connection.answer = done; } };
        pool.made(connection);
        asked[i](null, connection);
        return connection;
    };
    const c = createConnections({ ...LIMITS, setupMs: 60, questionMs: 60, pool: () => pool });
    // one of the three on their way fails: the question waits for the next one, and its error reaches nobody
    c.prepare();
    const first = c.query('SELECT 1', []);
    asked[0](new Error('refused'));
    const b = give(1, 'b');
    give(2, 'c');
    b.answer(null, [7]);
    assert.deepEqual([await first, log.splice(0)], [[7], ['b asked', 'c back', 'b back']]);
    // a question that never gets an answer: its connection is told goodbye, and closed without waiting for the other side
    const second = assert.rejects(c.query('SELECT 1', []), { code: 'GUIDE_TOO_LATE' });
    asked[3](null, b);
    await second;
    assert.deepEqual(log.splice(0), ['b asked', 'b goodbye', 'b closed']);
    // the driver reports that closing to the question too, and nothing is counted down or closed a second time
    b.answer(new Error('closed'));
    assert.deepEqual(log, []);
    // a connection that comes when its question is over is kept, and nothing is asked on it
    const third = assert.rejects(c.query('SELECT 1', []), { code: 'GUIDE_TOO_LATE' });
    await third;
    give(4, 'd');
    assert.deepEqual(log.splice(0), ['d back']);
    // two of the three on their way fail: the question still waits for the last one
    const late = createConnections({ ...LIMITS, pool: () => pool });
    late.prepare();
    const only = late.query('SELECT 1', []);
    for (const i of [5, 6]) asked[i](new Error('refused'));
    give(7, 'e').answer(null, [8]);
    assert.deepEqual([await only, log.splice(0)], [[8], ['e asked', 'e back']]);
});

test('at most five connections are open, and a question that finds none free is refused at once and never waits', async (t) => {
    const { s, took } = await line(t, { roundTripMs: 100 });
    const all = await Promise.all(Array.from({ length: 8 }, () => took()));
    const refused = all.filter(([said]) => said === 'POOL_CONNLIMIT');
    assert.deepEqual([refused.length, s.made, s.selects()], [3, 5, 5]);
    for (const [, ms] of refused) assert.ok(ms < 100, `${ms} ms`);
});

test('a question that gets no answer is given up with its connection, six times in a row, and the next one is read', async (t) => {
    const { s, c, took } = await line(t, { hang: 'questions' });
    c.prepare();
    await until(() => s.statements.length === 3);
    for (let i = 0; i < 6; i++) {
        const [said, ms] = await took();
        assert.ok(said === 'PROTOCOL_SEQUENCE_TIMEOUT' && ms >= 240 && ms < 600, `${said} after ${ms} ms`);
    }
    // the server sees that they are gone, so nothing is left on it
    await until(() => s.open === 0);
    assert.deepEqual([s.made, s.selects()], [6, 6]);
    s.hang = null;
    assert.equal((await took('SELECT b'))[0], 'b');
    assert.equal(s.open, 1);
});

test('an answer that comes after its question was given up is not taken for the answer of the next one', async (t) => {
    const { s, took } = await line(t, { roundTripMs: 0 });
    await took('SELECT a');
    s.roundTripMs = 400;
    const late = took('SELECT first');
    await wait(50);
    s.roundTripMs = 0;
    assert.equal((await late)[0], 'PROTOCOL_SEQUENCE_TIMEOUT');
    assert.equal((await took('SELECT second'))[0], 'second');
});

test('a MySQL that takes no connection, or never answers the time zone, holds a question for its limit and no longer', async (t) => {
    const silent = await line(t, { hang: 'connect' }, { setupMs: 300 });
    const [code, ms] = await silent.took();
    assert.ok(code === 'ETIMEDOUT' && ms >= 290 && ms < 540, `${code} after ${ms} ms`);
    const zone = await line(t, { hang: 'all' }, { setupMs: 300 });
    const [late, after] = await zone.took();
    assert.ok(late === 'GUIDE_TOO_LATE' && after >= 540 && after < 900, `${late} after ${after} ms`);
    assert.equal(zone.s.selects(), 0, 'the question itself was never sent');
    await until(() => silent.s.open === 0 && zone.s.open === 0);
});

test('after a connection that failed, looking at the box tries again only after a minute, and a press tries at once', async (t) => {
    let now = 0;
    const { s, c, took } = await line(t, { hang: 'connect' }, { setupMs: 100, steady: () => now });
    for (let i = 0; i < 20; i++) c.prepare();
    await until(() => s.made === 3 && s.open === 0);
    for (now of [1, 30000, 59999]) { c.prepare(); await wait(20); }
    assert.equal(s.made, 3);
    s.hang = null;
    assert.equal((await took('SELECT a'))[0], 'a');
    assert.equal(s.made, 4);
    now = 60000;
    c.prepare();
    await until(() => s.made === 6 && s.open === 3);
});

test('an error of MySQL itself keeps the connection, and one that MySQL closed is not used again', async (t) => {
    const { s, c, took } = await line(t);
    s.answer = () => ({ code: 3024, sqlState: 'HY000', message: 'Query execution was interrupted, maximum statement execution time exceeded' });
    assert.equal((await took())[0], 'ER_QUERY_TIMEOUT');
    s.answer = (sql) => [[{ said: sql.split(' */ ')[1] }], ['said']];
    assert.deepEqual([(await took('SELECT a'))[0], s.made], ['a', 1]);
    // for example a restart of MySQL
    c.prepare();
    await until(() => s.open === 3);
    s.kill();
    await until(() => s.open === 0);
    await wait(20);
    assert.deepEqual([(await took('SELECT b'))[0], s.made], ['b', 4]);
});

test('with too little time left nothing is sent, and a connection that came too late waits for the next press', async (t) => {
    const { s, c, took } = await line(t, { roundTripMs: 100 }, { leastMs: 60 });
    const at = (ms) => performance.now() + ms;
    assert.equal((await took('SELECT a', at(59)))[0], 'GUIDE_TOO_LATE');
    assert.equal(s.made, 0);
    // connecting takes 100 ms, and less than 60 of the 150 are left then
    const [code, ms] = await took('SELECT a', at(150));
    assert.ok(code === 'GUIDE_TOO_LATE' && ms < 150, `${code} after ${ms} ms`);
    await wait(150);
    assert.deepEqual([s.made, s.open, s.selects()], [1, 1, 0]);
    assert.deepEqual([(await took('SELECT a'))[0], s.made], ['a', 1]);
    // a question that is out is over at the end of its press, before its own limit, and it takes its connection along
    s.roundTripMs = 5000;
    const [over, after] = await took('SELECT a', at(100));
    assert.ok(over === 'GUIDE_TOO_LATE' && after < 200, `${over} after ${after} ms`);
    await until(() => s.open === 0);
    // a pool that cannot be made is an error of the question, and never one of the page load
    const broken = createConnections({ ...LIMITS, pool: () => { throw new Error('no database'); } });
    t.mock.method(console, 'debug', () => {});
    broken.prepare();
    await assert.rejects(broken.query('SELECT 1', []), /no database/);
    const throws = createConnections({ ...LIMITS, pool: () => ({ on() {}, getConnection() { throw new Error('no connection'); } }) });
    throws.prepare();
    await assert.rejects(throws.query('SELECT 1', []), /no connection/);
    c.prepare();
});
// <Jun Kai end>
