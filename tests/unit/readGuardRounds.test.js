// Owner: Role 3, Jun Kai.
// Unit tests for the rounds of the read guard (backend/core/readGuard.js, round() and late()): a round of the monitoring
// never waits for ever on a MySQL that hangs or that does not end a write, a write that was given up is not sent a
// second time, and everything outside a round stays as it was. The rules run on a stand in pool with a clock moved by
// hand, so no database is asked. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const { AsyncResource } = require('async_hooks');
const { NOT_ANSWERING } = require('../../backend/core/dbErrors');
const { createReadGuard } = require('../../backend/core/readGuard');

const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };
const MINUTE = 60 * 1000;

// advance() runs every timer at its own time. sleep() lets time pass with nothing running, as on a PC that slept.
function handClock() {
    let at = 1000;
    let waiting = [];
    const clock = {
        now: () => at,
        timers: {
            setTimeout(fn, ms) {
                const timer = { at: at + ms, fn, unref() {} };
                waiting.push(timer);
                return timer;
            },
            clearTimeout(timer) { waiting = waiting.filter((other) => other !== timer); },
            setImmediate
        },
        async advance(ms) {
            const end = at + ms;
            for (;;) {
                await settle();
                const next = waiting.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
                if (!next) break;
                waiting = waiting.filter((timer) => timer !== next);
                at = Math.max(at, next.at);
                next.fn();
            }
            at = end;
            await settle();
        },
        async sleep(ms) { at += ms; await clock.advance(0); },
        waiting: () => waiting
    };
    return clock;
}

// A pool that only writes down what it is sent, and questions (SELECT 1 on a connection of the guard) that are
// answered by hand, or at once with answers: true
function bench({ answers = false, ...options } = {}) {
    const clock = handClock();
    const pool = new EventEmitter();
    const sent = [];
    for (const name of ['query', 'execute']) {
        pool[name] = (...args) => {
            const query = { name, sql: args[0], args, answer: args.find((arg) => typeof arg === 'function') };
            sent.push(query);
            return query;
        };
    }
    pool.getConnection = (callback) => sent.push({ name: 'getConnection', answer: callback });
    const questions = [];
    const connect = () => {
        const connection = new EventEmitter();
        const question = { answer: null, closed: false };
        connection.stream = { unref() {}, destroy() { question.closed = true; } };
        connection.query = (sql, callback) => { question.answer = callback; if (answers) setImmediate(callback, null, [{ 1: 1 }]); };
        questions.push(question);
        return connection;
    };
    const lines = [];
    const page = createReadGuard({ pool, connect, now: clock.now, timers: clock.timers, log: (line) => lines.push(line), ...options });
    // sends one statement inside a round that goes on, and returns what comes back
    const inRound = (sql = 'SELECT name FROM users') => {
        const back = [];
        page.round(() => { pool.query(sql, [], (...answer) => back.push(answer)); return new Promise(() => {}); });
        return back;
    };
    // sends one read for a GET request of a page
    const pageRead = (sql = 'SELECT name FROM users') => {
        const back = [];
        page({ method: 'GET' }, { headersSent: false }, () => pool.query(sql, [], (...answer) => back.push(answer)));
        return back;
    };
    return { clock, pool, sent, questions, lines, page, inRound, pageRead };
}

// back holds every answer one statement got: exactly one, an error of a database that does not answer
function ended(back, message, waitedMs) {
    assert.equal(back.length, 1, `the statement got ${back.length} answers, it should have ended with one error`);
    const [error, ...rest] = back[0];
    assert.ok(error instanceof Error, 'it ended without an error');
    assert.ok(NOT_ANSWERING.includes(error.code), `the code ${error.code} is not one of a database that does not answer`);
    assert.equal(error.message, message);
    if (waitedMs !== undefined) assert.equal(error.waitedMs, waitedMs);
    assert.ok(rest.every((value) => value === null || value === undefined), 'it got rows with its error');
    return error;
}

const INSERT = 'INSERT INTO health_check_results (checked_at) VALUES ?';

test('round() and late() exist, and a round hands back what its work hands back', async () => {
    const b = bench();
    assert.equal(typeof b.page.round, 'function');
    assert.equal(typeof b.page.late, 'function');
    assert.equal(b.page.round(() => 5), 5);
    assert.equal(await b.page.round(async () => 'done'), 'done');
    assert.equal(b.page.late(), null);
});

test('a read and a write of a round that get no answer end after 8 seconds, and their late answers are dropped', async () => {
    const b = bench();
    const read = b.inRound();
    const write = b.inRound(INSERT);
    assert.equal(b.sent.length, 2, 'both were sent');
    await b.clock.advance(7999);
    assert.equal(read.length + write.length, 0, 'not before the question had its 3 seconds');
    await b.clock.advance(1);
    ended(read, 'The database did not answer within 8 seconds', 8000);
    ended(write, 'The database did not answer within 8 seconds', 8000);
    assert.equal(b.questions.length, 1, 'one question for both');
    assert.deepEqual(b.lines, ['The database does not answer. Admin pages that read it show an error until it answers again.']);
    // the answers of MySQL come an hour later: nobody gets them a second time
    await b.clock.advance(60 * MINUTE);
    b.sent[0].answer(null, [{ name: 'a' }]);
    b.sent[1].answer(null, { affectedRows: 1 });
    await settle();
    assert.equal(read.length + write.length, 2);
    assert.equal(b.clock.waiting().length, 0, 'no timer of the two is left');
});

test('the same write outside a round, in a request of a page, goes straight through as before', async () => {
    const b = bench();
    const back = b.pageRead(INSERT);
    const plain = [];
    b.pool.query(INSERT, [], (...answer) => plain.push(answer));
    await b.clock.advance(10 * MINUTE);
    assert.equal(back.length + plain.length, 0, 'neither was given up');
    assert.equal(b.questions.length, 0);
    assert.equal(b.page.late(), null, 'and neither counts as a statement of a round');
    assert.equal(b.pool.query(INSERT, [], () => {}), b.sent[2], 'the call hands back the command of the pool');
});

test('while the database is known not to answer, a statement of a round is not sent and ends at once', async () => {
    const b = bench();
    ended(await (async () => { const back = b.inRound(); await b.clock.advance(8000); return back; })(), 'The database did not answer within 8 seconds');
    const sentBefore = b.sent.length;
    const read = b.inRound();
    const write = b.inRound(INSERT);
    await b.clock.advance(500);
    ended(read, 'The database does not answer');
    ended(write, 'The database does not answer');
    assert.equal(b.sent.length, sentBefore, 'nothing was sent to the pool');
    // the question that stayed out gets its answer: the next statement is sent again
    b.questions[0].answer(null, [{ 1: 1 }]);
    await settle();
    const after = b.inRound();
    await settle();
    assert.equal(b.sent.length, sentBefore + 1);
    b.sent[sentBefore].answer(null, [{ name: 'a' }]);
    assert.deepEqual(after, [[null, [{ name: 'a' }]]]);
});

test('a statement of a round ends after 20 seconds while the database still answers the question, and the pages go on', async () => {
    const b = bench({ answers: true });
    const write = b.inRound(INSERT);
    await b.clock.advance(19999);
    assert.equal(write.length, 0);
    await b.clock.advance(1);
    ended(write, 'The database did not answer within 20 seconds', 20000);
    assert.equal(b.questions.length, 4, 'one question after each wait of 5 seconds');
    assert.deepEqual(b.lines, [], 'the database answers, so nothing says it does not');
    // a page still reads: the database is not taken for silent because one write did not end
    const read = b.pageRead();
    assert.equal(b.sent.length, 2, 'the read of the page was sent');
    b.sent[1].answer(null, [{ name: 'a' }]);
    assert.deepEqual(read, [[null, [{ name: 'a' }]]]);
    // a read of a page with the same wait is never cut off (the control)
    const slow = b.pageRead();
    await b.clock.advance(5 * MINUTE);
    assert.equal(slow.length, 0);
});

test('while a write that was given up is still out, no other write of a round is sent, but a read is', async () => {
    const b = bench({ answers: true });
    const first = b.inRound(INSERT);
    await b.clock.advance(20000);
    ended(first, 'The database did not answer within 20 seconds');
    const late = b.page.late();
    assert.equal(late.message, 'The database has not yet answered a statement of an earlier check');
    assert.equal(late.code, 'ETIMEDOUT');
    assert.equal(late.waitedMs, 20000);

    const second = b.inRound("UPDATE incidents SET status = 'open' WHERE id = 1");
    await settle();
    ended(second, 'The database has not yet answered a statement of an earlier check', 20000);
    assert.equal(b.sent.length, 1, 'the second write was not sent');
    const read = b.inRound('SELECT VERSION() AS version');
    assert.equal(b.sent.length, 2, 'a read is sent, so the database check still measures the database itself');
    b.sent[1].answer(null, [{ version: '8.4.0' }]);
    assert.equal(read.length, 1);

    // a write is never forgotten, however long it is out: a second INSERT of the same row could not be taken back
    await b.clock.advance(3 * 60 * MINUTE);
    assert.equal(b.page.late().waitedMs, 20000 + 3 * 60 * MINUTE);
    const third = b.inRound(INSERT);
    await settle();
    ended(third, 'The database has not yet answered a statement of an earlier check');
    assert.equal(b.sent.length, 2);

    // its own answer ends it, also an error such as a lost connection
    b.sent[0].answer(Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }));
    assert.equal(first.length, 1, 'the late answer is dropped');
    assert.equal(b.page.late(), null);
    const fourth = b.inRound(INSERT);
    assert.equal(b.sent.length, 3, 'writes are sent again');
    b.sent[2].answer(null, { affectedRows: 1 });
    assert.equal(fourth.length, 1);
});

test('a read that was given up holds back no write, and is forgotten after 10 minutes', async () => {
    const b = bench({ answers: true });
    const read = b.inRound();
    await b.clock.advance(20000);
    ended(read, 'The database did not answer within 20 seconds');
    assert.ok(b.page.late(), 'the next check counts as failed with it');
    const write = b.inRound(INSERT);
    assert.equal(b.sent.length, 2, 'the write was sent');
    b.sent[1].answer(null, { affectedRows: 1 });
    assert.equal(write.length, 1);
    await b.clock.advance(10 * MINUTE - 20000 - 1);
    assert.ok(b.page.late(), 'still out one millisecond before the 10 minutes');
    await b.clock.advance(1);
    assert.equal(b.page.late(), null, 'forgotten, like a question whose connection is dead');
});

test('the callback of a statement of a round runs inside the round, while the round goes on', async () => {
    const b = bench();
    const back = [];
    b.page.round(() => new Promise(() => {
        b.pool.query('SELECT 1 AS first', [], () => {
            b.pool.query(INSERT, [], (...answer) => back.push(answer)); // sent from the callback, on a connection of the pool
        });
    }));
    b.sent[0].answer(null, [{ first: 1 }]);
    assert.equal(b.sent.length, 2);
    await b.clock.advance(8000);
    ended(back, 'The database did not answer within 8 seconds');
    // what a round starts in the background while it runs is part of it too
    const b2 = bench();
    const later = [];
    b2.page.round(() => new Promise(() => { Promise.resolve().then(() => b2.pool.query(INSERT, [], (...answer) => later.push(answer))); }));
    await b2.clock.advance(8000);
    ended(later, 'The database did not answer within 8 seconds');
});

test('a round that has ended limits nothing: what still calls back with its mark goes to the pool as it was given', async () => {
    for (const how of ['returned', 'resolved', 'rejected', 'threw']) {
        const b = bench({ answers: true });
        // a write that a round gave up is still out, so a write of a round would be held back
        const first = b.inRound(INSERT);
        await b.clock.advance(20000);
        ended(first, 'The database did not answer within 20 seconds');
        // a round makes something that lives on (a socket, a timer) and ends; later that thing calls back with its mark
        let callsBack = null;
        const work = () => {
            callsBack = AsyncResource.bind((sql, done) => b.pool.query(sql, [], done));
            if (how === 'resolved') return Promise.resolve('done');
            if (how === 'rejected') return Promise.reject(new Error('the work failed'));
            if (how === 'threw') throw new Error('the work threw');
            return undefined;
        };
        if (how === 'threw') assert.throws(() => b.page.round(work), /the work threw/);
        else if (how === 'rejected') await assert.rejects(b.page.round(work), /the work failed/);
        else await b.page.round(work);
        await settle();
        const sentBefore = b.sent.length;
        const write = [];
        const done = (...answer) => write.push(answer);
        assert.equal(callsBack(INSERT, done), b.sent[sentBefore], `${how}: the call hands back the command of the pool`);
        assert.equal(b.sent[sentBefore].args[2], done, `${how}: with the callback it was given`);
        const read = [];
        callsBack('SELECT name FROM users', (...answer) => read.push(answer));
        assert.equal(b.sent.length, sentBefore + 2, `${how}: the write was sent although a write of a round is out`);
        await b.clock.advance(10 * MINUTE);
        assert.equal(write.length + read.length, 0, `${how}: neither is given up, they wait as before`);
        assert.equal(b.page.late().waitedMs, 20000 + 10 * MINUTE, `${how}: only the write of the round counts as out`);
    }
});

test('a statement sent while its round ran is still watched after the round ended, and a callback after the end is not', async () => {
    const b = bench();
    const back = [];
    const nested = [];
    await b.page.round(async () => {
        b.pool.query('SELECT 1 AS first', [], (...answer) => {
            back.push(answer);
            b.pool.query(INSERT, [], (...inner) => nested.push(inner));
        });
    });
    await b.clock.advance(8000);
    ended(back, 'The database did not answer within 8 seconds');
    // its callback ran after the end of the round, so the write in it is no statement of a round: during the silence it
    // is sent, as every write outside a round is
    await b.clock.advance(MINUTE);
    assert.equal(b.sent.length, 2);
    assert.equal(nested.length, 0);
});

test('the hours a PC slept are not counted as a wait for the database', async () => {
    const b = bench();
    const back = b.inRound();
    await b.clock.advance(4000);
    await b.clock.sleep(3 * 60 * MINUTE);
    await b.clock.advance(8000);
    const error = ended(back, 'The database did not answer within 8 seconds');
    assert.equal(error.waitedMs, 8000, 'the waits that ran, not the time on the clock');
});

test('a statement that is answered in time gets the same rows and leaves no timer, question or entry behind', async () => {
    const b = bench();
    const rows = [{ name: 'a' }];
    const good = b.inRound();
    const bad = b.inRound(INSERT);
    await b.clock.advance(4999);
    b.sent[0].answer(null, rows, []);
    const refused = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    b.sent[1].answer(refused);
    assert.equal(good[0][1], rows);
    assert.equal(bad[0][0], refused, 'the error of the driver is handed on as it is');
    assert.equal(b.clock.waiting().length, 0);
    await b.clock.advance(MINUTE);
    assert.equal(b.questions.length, 0);
    assert.equal(b.page.late(), null);
});

// ------------------------------------------------------------------ the real mysql2 pool
// A small MySQL on a free port of this PC. It answers a statement with one row that repeats it. While `hangs` is true it
// answers nothing, also no new connection, and wake() answers what it kept. A statement with STUCK in it is kept until
// finish(), while the others are answered, as a write that waits for a lock or a full disk.
const net = require('net');
const mysql = require('mysql2');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const COLUMN = {
    catalog: 'def', schema: '', table: '', orgTable: '', name: 'said', orgName: 'said', characterSet: 33, columnLength: 1000, columnType: 253, flags: 0, decimals: 0
};
async function smallMySql(t) {
    const my = { hangs: false, asked: [] };
    const held = [];
    const stuck = [];
    const open = new Set();
    const server = net.createServer((socket) => {
        open.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => open.delete(socket));
        const greet = () => {
            if (socket.destroyed) return;
            const client = new mysql.Connection({ config: new mysql.ConnectionConfig({ stream: socket, isServer: true }) });
            client._warnPacketsOutOfOrder = () => {};
            client.on('error', () => {});
            const said = (sql) => {
                // what db.js sets on a new connection is answered at once, also during a hang, and not counted
                if (/^SET /i.test(sql)) { client.sequenceId = 1; return client.writeOk(); }
                my.asked.push(sql);
                const answer = () => {
                    if (socket.destroyed) return;
                    client.sequenceId = 1;
                    client.writeColumns([COLUMN]);
                    client.writeTextRow([sql]);
                    client.writeEof();
                };
                if (/STUCK/.test(sql)) stuck.push(answer);
                else if (my.hangs) held.push(answer);
                else answer();
                return undefined;
            };
            client.on('query', said);
            client.on('stmt_prepare', said); // a SET statement of db.js comes in here
            client.serverHandshake({ protocolVersion: 10, serverVersion: '8.4.0', connectionId: open.size, statusFlags: 2, characterSet: 33, capabilityFlags: 0xffffff & ~0x800 & ~0x20 });
        };
        if (my.hangs) held.push(greet);
        else greet();
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    my.options = { host: '127.0.0.1', port: server.address().port, user: 'round', database: 'x' };
    my.wake = () => { my.hangs = false; for (const work of held.splice(0)) work(); };
    my.finish = () => { for (const work of stuck.splice(0)) work(); };
    t.after(() => { for (const socket of open) socket.destroy(); server.close(); });
    return my;
}
// the real pool with the guard on it, its times cut down: a statement of a round ends after about half a second
function guarded(t, my, connectionLimit) {
    const pool = mysql.createPool({ ...my.options, connectionLimit });
    t.after(() => new Promise((resolve) => { pool.end(() => resolve()); setTimeout(resolve, 200).unref(); }));
    const page = createReadGuard({ pool, connect: () => mysql.createConnection({ ...my.options, connectTimeout: 0 }), log() {}, waitMs: 150, stepMs: 50, everyMs: 150 });
    // one statement of a round that goes on
    const inRound = (sql, then) => outcome((done) => { page.round(() => new Promise(() => { pool.query(sql, then ? () => then(done) : done); })); });
    return { pool, page, inRound };
}
// starts one statement and keeps what comes back; wait() gives up after 5 seconds, so a test never hangs with it
function outcome(start) {
    const back = [];
    let tell;
    const came = new Promise((resolve) => { tell = resolve; });
    start((...answer) => { back.push(answer); tell(); });
    back.wait = async () => {
        let limit;
        await Promise.race([came, new Promise((resolve) => { limit = setTimeout(resolve, 5000); })]);
        clearTimeout(limit);
        return back;
    };
    return back;
}
const rowsOf = (back) => { assert.equal(back.length, 1, 'no answer came'); assert.equal(back[0][0], null); return back[0][1].map((row) => row.said); };
function gaveUp(back, words) {
    assert.equal(back.length, 1, 'the statement of the round did not end');
    assert.ok(back[0][0] instanceof Error, 'it ended without an error');
    assert.equal(back[0][0].code, 'ETIMEDOUT');
    assert.match(back[0][0].message, words);
}

test('the real pool: on a connection that a round opened, a write outside a round waits through a hang, also one sent in a callback', async (t) => {
    const my = await smallMySql(t);
    const { pool, inRound } = guarded(t, my, 1);
    // the one connection of the pool is opened by a round that goes on for the whole test
    assert.deepEqual(rowsOf(await inRound('SELECT 1').wait()), ['SELECT 1']);
    // a job outside any round writes on it, and writes again in the callback, which the driver calls on that connection
    const job = outcome((done) => pool.query('UPDATE t SET a = 1', () => { my.hangs = true; pool.query('INSERT INTO t VALUES (2)', done); }));
    const plain = outcome((done) => pool.query('INSERT INTO t VALUES (3)', done));
    // a statement of a round in the same hang is given up (the control)
    gaveUp(await inRound('SELECT 4').wait(), /^The database did not answer within/);
    await sleep(1000);
    assert.deepEqual([[...job], [...plain]], [[], []], 'the writes outside a round are not given up');
    my.wake();
    assert.deepEqual(rowsOf(await job.wait()), ['INSERT INTO t VALUES (2)']);
    assert.deepEqual(rowsOf(await plain.wait()), ['INSERT INTO t VALUES (3)']);

    // the other way round: a job outside a round opened the connection, and a round writes in its own callback on it
    const other = guarded(t, my, 1);
    await outcome((done) => other.pool.query('SELECT 5', done)).wait();
    const nested = other.inRound('SELECT 6', (done) => { my.hangs = true; other.pool.query('INSERT INTO t VALUES (7)', done); });
    gaveUp(await nested.wait(), /^The database did not answer within/);
    my.wake();
});

test('the real pool: a write of a round that MySQL does not end is given up, and only the writes of a round are held back by it', async (t) => {
    const my = await smallMySql(t);
    const { pool, page, inRound } = guarded(t, my, 3);
    gaveUp(await inRound('INSERT INTO t VALUES (1) /* STUCK */').wait(), /^The database did not answer within/);
    assert.equal(page.late().message, 'The database has not yet answered a statement of an earlier check');
    gaveUp(await inRound('INSERT INTO t VALUES (2)').wait(), /^The database has not yet answered/);
    assert.equal(my.asked.includes('INSERT INTO t VALUES (2)'), false, 'the second write of a round never reached MySQL');
    // outside a round the same write is sent and answered, straight and from a callback of the pool
    const outside = outcome((done) => pool.query('INSERT INTO t VALUES (3)', () => pool.query('INSERT INTO t VALUES (4)', done)));
    assert.deepEqual(rowsOf(await outside.wait()), ['INSERT INTO t VALUES (4)']);
    assert.deepEqual(rowsOf(await inRound('SELECT 5').wait()), ['SELECT 5'], 'a read of a round is still sent');
    // MySQL ends the first write: its late answer is dropped, and writes of a round are sent again
    my.finish();
    for (const end = Date.now() + 5000; page.late() !== null; await sleep(10)) assert.ok(Date.now() < end, 'the write is still counted as out');
    assert.deepEqual(rowsOf(await inRound('INSERT INTO t VALUES (6)').wait()), ['INSERT INTO t VALUES (6)']);
});

test('db.js: round() and late() use the one guard that guardReads() hands out, and a write outside a round is not limited', async (t) => {
    const my = await smallMySql(t);
    Object.assign(process.env, { DB_HOST: '127.0.0.1', DB_PORT: String(my.options.port), DB_NAME: 'x' });
    const db = require('../../backend/core/db');
    t.after(() => new Promise((resolve) => { db.pool.end(() => resolve()); setTimeout(resolve, 200).unref(); }));
    const page = db.guardReads({ waitMs: 150, stepMs: 50, everyMs: 150, log() {} });
    assert.equal(db.guardReads(), page, 'the server and the monitoring share one guard');
    const stuck = outcome((done) => { db.round(() => new Promise(() => { db.run('INSERT INTO t VALUES (1) /* STUCK */', [], done); })); });
    gaveUp(await stuck.wait(), /^The database did not answer within/);
    assert.deepEqual(my.asked.filter((sql) => sql !== 'SELECT 1'), ['INSERT INTO t VALUES (1) /* STUCK */'], 'the write of the round had reached MySQL');
    assert.equal(my.asked.length, 5, 'and the guard asked its question after each of the 4 waits');
    assert.equal(db.late().message, 'The database has not yet answered a statement of an earlier check');
    assert.equal(page.late().message, db.late().message);
    // db.run outside a round waits for the same kind of write for as long as it takes
    const plain = outcome((done) => db.run('INSERT INTO t VALUES (2) /* STUCK */', [], done));
    await sleep(1200);
    assert.deepEqual([...plain], [], 'it is not given up');
    my.finish();
    assert.equal((await plain.wait())[0][0], null);
    for (const end = Date.now() + 5000; db.late() !== null; await sleep(10)) assert.ok(Date.now() < end, 'the write is still counted as out');
});
// <Jun Kai end>
