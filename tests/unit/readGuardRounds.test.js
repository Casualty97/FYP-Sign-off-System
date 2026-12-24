// Owner: Role 3, Jun Kai.
// Unit tests for the rounds of the read guard (backend/core/readGuard.js, round() and late()): a round of the monitoring
// never waits for ever on a MySQL that hangs or that does not end a write, a write that was given up is not sent a
// second time, and everything outside a round stays as it was. The rules run on a stand in pool with a clock moved by
// hand, so no database is asked. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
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
    // sends one statement inside a round and returns what comes back
    const inRound = (sql = 'SELECT name FROM users') => {
        const back = [];
        page.round(() => pool.query(sql, [], (...answer) => back.push(answer)));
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

test('the callback of a statement of a round runs inside the round, and work outside is not marked', async () => {
    const b = bench();
    const back = [];
    b.page.round(() => b.pool.query('SELECT 1 AS first', [], () => {
        b.pool.query(INSERT, [], (...answer) => back.push(answer)); // sent from the callback, on a connection of the pool
    }));
    b.sent[0].answer(null, [{ first: 1 }]);
    assert.equal(b.sent.length, 2);
    await b.clock.advance(8000);
    ended(back, 'The database did not answer within 8 seconds');
    // what a round starts in the background is part of it too
    const b2 = bench();
    const later = [];
    b2.page.round(() => { Promise.resolve().then(() => b2.pool.query(INSERT, [], (...answer) => later.push(answer))); });
    await b2.clock.advance(8000);
    ended(later, 'The database did not answer within 8 seconds');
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
// <Jun Kai end>
