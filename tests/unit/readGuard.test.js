// Owner: Role 3, Jun Kai.
// Unit tests for the read guard of the admin server (backend/core/readGuard.js): a page never waits for ever on a
// MySQL that hangs, a slow report on a MySQL that works is never cut off, and everything else goes straight through.
// The rules run on a stand in pool with a clock moved by hand. The rest uses the real mysql2 pool and a small MySQL on
// a free port of this PC, made with mysql2's own server mode, so no real database is asked. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const vm = require('vm');
const { inspect } = require('util');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const express = require('express');
const mysql = require('mysql2');
const { NOT_ANSWERING } = require('../../backend/core/dbErrors');
const traceContext = require('../../backend/core/traceContext');
const { createTreeLiveEvents } = require('../../backend/features/tree/liveEvents');
const { createReadGuard, isPlainRead } = require('../../backend/core/readGuard');

const ROOT = path.resolve(__dirname, '..', '..');
const GET = { method: 'GET' };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };

// back holds every answer one read got: exactly one, and it is the error of a database that does not answer
function assertEnded(back, what = 'the read', message = 'The database does not answer') {
    assert.equal(back.length, 1, `${what} got ${back.length} answers, it should have ended with one error`);
    const [error, ...rest] = back[0];
    assert.ok(error instanceof Error, `${what} ended without an error`);
    assert.ok(NOT_ANSWERING.includes(error.code), `${what} ended with the code ${error.code}, which is not one of a database that does not answer`);
    assert.equal(error.message, message);
    assert.ok(rest.every((value) => value === null || value === undefined), `${what} got rows with its error`);
    return error;
}

test('which statements are plain reads', () => {
    const plain = [
        'SELECT 1', 'select name from users where id = ?', '\n    SELECT *\n    FROM feedback', '(SELECT 1) UNION (SELECT 2)', 'SELECT 1;',
        'SHOW TABLES', "SHOW GLOBAL STATUS LIKE 'Threads%'", 'WITH days AS (SELECT 1 AS d) SELECT d FROM days', 'SELECT ?? FROM ?? WHERE id = ?',
        'SELECT updated_at, last_update, deleted, soft_delete, lock_name, intolerance FROM t', "SELECT REPLACE(name, 'a', 'b') FROM users",
        // words inside quotes, names and comments do nothing
        "SELECT id FROM audit_logs WHERE action = 'UPDATE' AND note LIKE '% into %; for update'", 'SELECT `into`, "for update" FROM t',
        "SELECT 'it''s for update', 'a \\' for update' FROM t", 'SELECT "it""s for update", "a \\" for update" FROM t', "SELECT 'never closed, for update",
        '/* the newest into one list */ SELECT id FROM t', 'SELECT id FROM t -- for update\nORDER BY id',
        '# into\nSELECT 1', { sql: 'SELECT 1', timeout: 1000 }
    ];
    const more = [
        'INSERT INTO t VALUES (1)', 'UPDATE t SET a = 1', 'DELETE FROM t', 'REPLACE INTO t VALUES (1)', 'SET @a = 1', 'CALL clean_up()',
        'CREATE TABLE IF NOT EXISTS t (id INT)', 'ALTER TABLE t ADD COLUMN a INT', 'EXPLAIN SELECT 1',
        'SELECT * FROM t FOR UPDATE', 'SELECT * FROM t\nfor  update skip locked', 'SELECT * FROM t FOR SHARE', 'SELECT * FROM t LOCK IN SHARE MODE',
        "SELECT GET_LOCK('a', 10)", "select release_lock('a')", 'SELECT RELEASE_ALL_LOCKS()',
        "SELECT * FROM t INTO OUTFILE 'a.csv'", 'SELECT id INTO @a FROM t', 'SELECT @a := id FROM t',
        'WITH old AS (SELECT id FROM t) DELETE FROM t WHERE id IN (SELECT id FROM old)', 'WITH x AS (SELECT 1) UPDATE t SET a = 1',
        // a second statement, a comment MySQL runs, and comments that must not hide what comes after them
        'SELECT 1; DROP TABLE t', "SELECT * FROM t /*! INTO OUTFILE 'a.csv' */", 'SELECT * FROM t FOR/* */UPDATE', 'SELECT 1 FROM t --\nFOR UPDATE',
        "SELECT 5--2, 'a' FROM t FOR UPDATE", "SELECT 'a\\\\' FROM t FOR UPDATE", 'SELECT "a\\\\" FROM t FOR UPDATE', 'SELECT id FROM t FOR /*!80000 SHARE */',
        '', 'SELECTED', undefined, null, 42, {}, { sql: 5 }, () => {}
    ];
    for (const sql of plain) assert.equal(isPlainRead(sql), true, `this is a plain read: ${JSON.stringify(sql)}`);
    for (const sql of more) assert.equal(isPlainRead(sql), false, `this is not a plain read: ${JSON.stringify(sql) || String(sql)}`);
    // a long text with nothing closed in it is looked through once, not again from every quote
    const began = performance.now();
    for (const piece of ["'", '"', '`', '/*', "\\'", "''\\", '--', '(', 'for ', 'with ']) isPlainRead(`SELECT ${piece.repeat(200000)}`);
    assert.equal(isPlainRead(`SELECT '${'x'.repeat(3e7)}'`), true, 'a very long text is no error');
    assert.ok(performance.now() - began < 2000, 'a long statement must not hold up the server');
});

// ------------------------------------------------------------------ the rules, with a clock moved by hand
// advance() runs every timer at its own time. sleep() lets time pass with nothing running, as on a PC that slept, so
// the timers that came due in it run late, one after another
function handClock() {
    let at = 1000;
    let waiting = [];
    const clock = {
        now: () => at,
        timers: {
            setTimeout(fn, ms) {
                const timer = { at: at + ms, fn, free: false, unref() { timer.free = true; } };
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
        },
        async sleep(ms) { at += ms; await clock.advance(0); },
        waiting: () => waiting
    };
    return clock;
}

// A pool that only writes down what it is sent (with atOnce it also answers within the call), and questions that are
// answered by hand (or at once with answers: true)
function bench({ answers = false, atOnce = false, ...options } = {}) {
    const clock = handClock();
    const pool = new EventEmitter();
    const sent = [];
    for (const name of ['query', 'execute']) {
        pool[name] = function (...args) {
            const query = { name, args, answer: args.find((arg) => typeof arg === 'function') };
            sent.push(query);
            if (atOnce) query.answer(null, ['rows']);
            return query;
        };
    }
    pool.getConnection = (callback) => sent.push({ name: 'getConnection', args: [callback], answer: callback });
    const questions = [];
    const connect = () => {
        const connection = new EventEmitter();
        const question = {
            at: clock.now(), sql: null, closed: false, answer: null, connection,
            fail: (error) => connection.emit('error', Object.assign(new Error('stand in'), error))
        };
        connection.stream = { unref() {}, destroy() { question.closed = true; } };
        connection.destroy = () => {};
        connection.query = (sql, callback) => { question.sql = sql; question.answer = callback; if (answers) setImmediate(callback, null, [{ 1: 1 }]); };
        questions.push(question);
        return connection;
    };
    const lines = [];
    const page = createReadGuard({ pool, connect, now: clock.now, timers: clock.timers, log: (line) => lines.push(line), ...options });
    // sends one read in a request and returns what comes back
    const read = ({ sql = 'SELECT name FROM users', method = 'GET', res = { headersSent: false } } = {}) => {
        const back = [];
        page({ method }, res, () => pool.query(sql, [], (...answer) => back.push(answer)));
        return back;
    };
    // the state after a read that ended: the database is known not to answer
    const makeSilent = async () => {
        const back = read();
        await clock.advance(8000);
        assertEnded(back);
    };
    // something arrives from the database on a connection of the pool
    const line = { stream: new EventEmitter() };
    pool.emit('connection', line);
    const data = () => line.stream.emit('data', Buffer.from('x'));
    return { clock, pool, sent, questions, lines, page, read, makeSilent, data };
}

test('a read that is answered in time: the same rows and the same error object, no question and no timer left', async () => {
    const b = bench();
    const rows = [{ name: 'a' }];
    const fields = [];
    const good = b.read();
    const bad = b.read();
    await b.clock.advance(4999);
    b.sent[0].answer(null, rows, fields);
    const error = Object.assign(new Error('no such table'), { code: 'ER_NO_SUCH_TABLE' });
    b.sent[1].answer(error);
    assert.equal(good.length, 1);
    assert.equal(good[0][1], rows);
    assert.equal(good[0][2], fields);
    assert.equal(bad[0][0], error);
    assert.equal(b.clock.waiting().length, 0);
    await b.clock.advance(60000);
    assert.equal(b.questions.length, 0);
    assert.equal(good.length + bad.length, 2);
    // the call hands back the command of the pool, and an answer within the call leaves no timer behind
    b.page(GET, { headersSent: false }, () => assert.equal(b.pool.query('SELECT 1', () => {}), b.sent[2]));
    const quick = bench({ atOnce: true });
    assert.deepEqual(quick.read(), [[null, ['rows']]]);
    assert.equal(quick.clock.waiting().length, 0);
});

test('a read that is answered while the question is out asks no more', async () => {
    const b = bench();
    const back = b.read();
    await b.clock.advance(5100);
    b.sent[0].answer(null, ['rows']);
    b.questions[0].answer(null, [{ 1: 1 }]);
    await settle();
    assert.deepEqual(back, [[null, ['rows']]]);
    assert.equal(b.clock.waiting().length, 0);
    await b.clock.advance(60000);
    assert.equal(b.questions.length, 1);
});

test('a database that hangs: the read ends with an error after 8 seconds, once, and its late rows are dropped', async () => {
    const b = bench();
    const back = b.read();
    await b.clock.advance(4999);
    assert.equal(b.questions.length, 0, 'no question before 5 seconds');
    await b.clock.advance(1);
    assert.equal(b.questions.length, 1, 'after 5 seconds the database is asked whether it answers at all');
    assert.equal(b.questions[0].sql, 'SELECT 1');
    await b.clock.advance(2999);
    assert.deepEqual(back, [], 'the question has 3 seconds');
    await b.clock.advance(1);
    assertEnded(back);
    assert.equal(inspect(back[0][0]), "[Error: The database does not answer] { code: 'ETIMEDOUT' }", 'one line in the terminal for a route that prints the whole error');
    b.sent[0].answer(null, [{ name: 'late' }]);
    await b.clock.advance(60000);
    assert.equal(back.length, 1, 'the late rows are dropped');
    assert.equal(b.clock.waiting().length, 0);
});

test('a report that takes an hour on a working database is never cut off', async () => {
    const b = bench({ answers: true });
    const back = b.read();
    await b.clock.advance(3600 * 1000);
    assert.deepEqual(back, []);
    assert.equal(b.questions.length, 720, 'one question every 5 seconds');
    assert.ok(b.questions.every((question) => question.closed), 'every question closed its connection');
    b.sent[0].answer(null, ['rows'], ['fields']);
    assert.deepEqual(back, [[null, ['rows'], ['fields']]]);
    assert.equal(b.clock.waiting().length, 0);
});

test('reads that wait share one question, and each has waited its own 5 seconds', async () => {
    const b = bench();
    const first = b.read();
    await b.clock.advance(1000);
    const second = b.read();
    await b.clock.advance(6000);
    assert.equal(b.questions.length, 1);
    await b.clock.advance(1000);
    assertEnded(first, 'the first read');
    assertEnded(second, 'the second read');
    // sent just before the silence was known: it ends at its own 5 seconds, with no new question, also when the
    // connection of the question broke in between
    for (const broke of [false, true]) {
        const b2 = bench();
        b2.read();
        await b2.clock.advance(7900);
        const third = b2.read();
        await b2.clock.advance(1000);
        if (broke) b2.questions[0].fail({ code: 'ECONNRESET' });
        await b2.clock.advance(3999);
        assert.deepEqual(third, []);
        await b2.clock.advance(1);
        assertEnded(third, 'the third read');
        assert.equal(b2.questions.length, 1);
    }
});

test('while the database is known to be silent, a page read is not sent and ends at once', async () => {
    const b = bench();
    await b.makeSilent();
    const before = b.sent.length;
    const backs = Array.from({ length: 30 }, () => b.read());
    assert.ok(backs.every((back) => back.length === 0), 'never before the call returned');
    await settle();
    backs.forEach((back, i) => assertEnded(back, `read ${i + 1}`));
    assert.equal(b.sent.length, before, 'none of them went to the pool');
    assert.equal(new Set(backs.map(([[error]]) => error)).size, 30, 'each read has an error of its own');
});

test('one question stays out for as long as the database is silent, and its answer ends that at once', async () => {
    const b = bench();
    await b.makeSilent();
    for (let i = 0; i < 580; i++) {
        const back = b.read();
        await settle();
        assertEnded(back, `the read ${i} s after the silence was found`);
        await b.clock.advance(1000);
    }
    assert.equal(b.questions.length, 1, 'almost 10 minutes of reads, one question');
    assert.equal(b.questions[0].closed, false);
    assert.equal(b.sent.length, 1, 'and none of them went to the pool');
    // MySQL is back while no page reads
    b.questions[0].answer(null, [{ 1: 1 }]);
    assert.equal(b.questions[0].closed, true, 'its connection is closed once it is answered');
    assert.equal(b.lines.length, 2);
    b.read();
    assert.equal(b.sent.length, 2, 'the next read is sent, in the same moment');
});

test('a question that has been out for 10 minutes makes room for a new one, when a page reads', async () => {
    const b = bench();
    await b.makeSilent();
    await b.clock.advance(3600 * 1000);
    assert.equal(b.questions.length, 1, 'nobody reads, so nobody asks');
    const back = b.read();
    await b.clock.advance(499);
    assert.deepEqual([b.questions.length, b.questions[0].closed, b.questions[1].closed], [2, true, false]);
    assert.deepEqual(back, [], 'the new question has its first half second');
    await b.clock.advance(1);
    assertEnded(back);
    // the old one is out of the game: what comes from it late changes nothing
    b.questions[0].answer(null, [{ 1: 1 }]);
    const next = b.read();
    await settle();
    assertEnded(next);
    assert.deepEqual([b.questions.length, b.lines.length], [2, 1]);
});

test('a question whose connection breaks is asked again every 3 seconds at most, and only when a page reads', async () => {
    const b = bench();
    await b.makeSilent();
    b.questions[0].fail({ code: 'PROTOCOL_CONNECTION_LOST', fatal: true });
    assert.equal(b.questions[0].closed, true);
    await b.clock.advance(10 * 60000);
    assert.equal(b.questions.length, 1, 'nobody reads, so nobody asks');
    // MySQL is stopped now, so every question is turned down
    for (let i = 0; i < 600; i++) {
        b.read();
        await settle();
        const last = b.questions.at(-1);
        if (!last.closed) last.fail({ code: 'ECONNREFUSED' });
        await b.clock.advance(100);
    }
    const asked = b.questions.slice(1).map((question) => question.at);
    assert.ok(asked.length >= 18 && asked.length <= 20, `${asked.length} questions in a minute of reads`);
    for (let i = 1; i < asked.length; i++) assert.ok(asked[i] - asked[i - 1] >= 3000, `asked again after ${asked[i] - asked[i - 1]} ms`);
    assert.equal(b.sent.length, 1, 'none of the 600 reads went to the pool');
});

test('anything that arrives on a connection of the pool ends the silence at once', async () => {
    const b = bench();
    await b.makeSilent();
    b.data();
    assert.equal(b.questions[0].closed, true, 'the question is not needed any more');
    assert.equal(b.lines.length, 2);
    const back = b.read();
    assert.equal(b.sent.length, 2, 'the read is sent, in the same moment');
    b.sent[1].answer(null, ['rows']);
    assert.deepEqual(back, [[null, ['rows']]]);
    // the same when no question is out
    const c = bench();
    await c.makeSilent();
    c.questions[0].fail({ code: 'PROTOCOL_CONNECTION_LOST' });
    c.data();
    c.read();
    assert.deepEqual([c.sent.length, c.questions.length, c.lines.length], [2, 1, 2]);
});

test('rows that arrive for anyone while the question is out show that the database answers', async () => {
    const b = bench();
    const back = b.read();
    await b.clock.advance(5000 + 2900);
    assert.equal(b.questions.length, 1);
    b.data();
    await b.clock.advance(1000);
    assert.deepEqual(back, [], 'the read waits on');
    assert.equal(b.questions[0].closed, true);
    await b.clock.advance(4000);
    assert.equal(b.questions.length, 2, 'and asks again after another 5 seconds');
});

test('MySQL is started again after a hang: the first page waits for the new question, so all its reads work', async () => {
    // the restart broke the connection of the question, and nothing has read since
    const restarted = async () => {
        const b = bench();
        await b.makeSilent();
        b.questions[0].fail({ code: 'PROTOCOL_CONNECTION_LOST' });
        await b.clock.advance(60000);
        return b;
    };
    for (const how of ['the question', 'the pool']) {
        const b = await restarted();
        const backs = [b.read(), b.read()];
        await b.clock.advance(20);
        backs.push(b.read());
        await settle();
        assert.deepEqual([b.questions.length, b.sent.length], [2, 1]);
        if (how === 'the question') b.questions[1].answer(null, [{ 1: 1 }]);
        else b.data();
        await settle();
        assert.equal(b.sent.length, 4, `${how} answered, so all three reads are sent after all`);
        for (const query of b.sent.slice(1)) query.answer(null, ['rows']);
        assert.deepEqual(backs, Array(3).fill([[null, ['rows']]]));
    }
    // MySQL is not back. The connection of the question before this one failed, so this one gets its 3 seconds to end
    // (a PC can take a second or two to refuse a connection), and the reads after it end at once
    const c = await restarted();
    const first = c.read();
    await c.clock.advance(2999);
    const joined = c.read();
    await settle();
    assert.deepEqual([first, joined], [[], []]);
    await c.clock.advance(1);
    await settle();
    assertEnded(first, 'the first read');
    assertEnded(joined, 'the read that joined');
    const after = c.read();
    await settle();
    assertEnded(after, 'a read later in the same question');
    assert.deepEqual([c.questions.length, c.sent.length], [2, 1]);
});

test('what the end of a question says about the database', async () => {
    const cases = [
        ['MySQL is not running', { code: 'ECONNREFUSED', errno: -4078 }, 'silent'],
        ['the connection is lost', { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }, 'silent'],
        ['MySQL has too many connections', { code: 'ER_CON_COUNT_ERROR', errno: 1040, sqlState: '' }, 'answers'],
        ['MySQL turns the login down', { code: 'ER_ACCESS_DENIED_ERROR', errno: 1045, sqlState: '28000' }, 'answers'],
        ['this PC has no free socket', { code: 'EMFILE', errno: -4066 }, 'unknown'],
        ['the greeting could not be read', {}, 'unknown']
    ];
    for (const [what, error, verdict] of cases) {
        for (const way of ['the callback', 'the connection']) {
            const b = bench();
            const back = b.read();
            await b.clock.advance(5000);
            if (way === 'the callback') b.questions[0].answer(Object.assign(new Error('stand in'), error));
            else b.questions[0].fail(error);
            await settle();
            const name = `${what}, told by ${way}`;
            if (verdict === 'silent') assertEnded(back, name);
            else assert.deepEqual(back, [], `${name}: the read waits on`);
            const next = b.read();
            await settle();
            assert.equal(b.sent.length, verdict === 'silent' ? 1 : 2, `${name}: the next read is ${verdict === 'silent' ? 'not ' : ''}sent`);
            assert.equal(next.length, verdict === 'silent' ? 1 : 0, name);
            await b.clock.advance(5000);
            assert.equal(b.questions.length >= 2, verdict !== 'silent', `${name}: a read that waits on asks again`);
            // the same end while the database is known to be silent: only an answer ends that
            const known = bench();
            await known.makeSilent();
            known.questions[0].fail({ code: 'ECONNRESET' });
            await known.clock.advance(3000);
            const refused = known.read();
            await settle();
            assert.equal(known.questions.length, 2);
            if (way === 'the callback') known.questions[1].answer(Object.assign(new Error('stand in'), error));
            else known.questions[1].fail(error);
            await settle();
            assert.equal(known.sent.length, verdict === 'answers' ? 2 : 1, `${name}, during a silence: the read is ${verdict === 'answers' ? '' : 'not '}sent`);
            assert.equal(known.lines.length, verdict === 'answers' ? 2 : 1, name);
            // the read was not sent: a connection that failed is told with its own words and code
            if (verdict === 'silent') assert.equal(assertEnded(refused, name, 'stand in').code, error.code, name);
            if (verdict === 'unknown') assert.equal(assertEnded(refused, name).code, 'ETIMEDOUT', name);
        }
    }
});

test('after a question whose connection was refused, a page read that is not sent ends with that error and its code', async () => {
    const b = bench();
    await b.makeSilent();
    // MySQL is ended: the question that stayed out loses its connection, and the next one is refused
    b.questions[0].fail({ code: 'PROTOCOL_CONNECTION_LOST', fatal: true });
    await b.clock.advance(3000);
    const first = b.read();
    await settle();
    const refusal = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED', fatal: true });
    b.questions[1].answer(refusal);
    await settle();
    const got = assertEnded(first, 'the read that made the question be asked', 'connect ECONNREFUSED 127.0.0.1:3306');
    assert.deepEqual([got.code, got.stack], ['ECONNREFUSED', 'Error: connect ECONNREFUSED 127.0.0.1:3306'], 'its code, and a stack of one line');
    assert.notEqual(got, refusal, 'a copy, not the error of the question itself');
    const second = b.read();
    await settle();
    assert.notEqual(assertEnded(second, 'a read in the next 3 seconds', 'connect ECONNREFUSED 127.0.0.1:3306'), got, 'each read has an error of its own');
    // The next question is not refused: it gets no answer. It has its 3 seconds, and then the read ends as one of a
    // database that does not answer, not with what the question before it found
    await b.clock.advance(3000);
    const third = b.read();
    await settle();
    assert.equal(b.questions.length, 3);
    await b.clock.advance(2999);
    assert.deepEqual(third, []);
    await b.clock.advance(1);
    await settle();
    assert.equal(assertEnded(third, 'the read whose question got no answer').code, 'ETIMEDOUT');
    const fourth = b.read();
    await settle();
    assertEnded(fourth, 'a read after it');
    assert.equal(b.sent.length, 1, 'none of them went to the pool');
    // a PC that takes 1.5 seconds to refuse a connection: the read waits for the refusal and carries it
    const s = bench();
    await s.makeSilent();
    s.questions[0].fail({ code: 'PROTOCOL_CONNECTION_LOST', fatal: true });
    await s.clock.advance(3000);
    const slow = s.read();
    await s.clock.advance(1500);
    assert.deepEqual(slow, []);
    s.questions[1].fail({ code: 'ECONNREFUSED' });
    await settle();
    assert.equal(assertEnded(slow, 'the read on a PC that refuses slowly', 'stand in').code, 'ECONNREFUSED');
    // a read that was sent and waited its time still ends as before, whatever ended the question
    const c = bench();
    const sent = c.read();
    await c.clock.advance(5000);
    c.questions[0].answer(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED' }));
    await settle();
    assert.equal(assertEnded(sent, 'a read that was sent').code, 'ETIMEDOUT');
});

test('a question that cannot be asked cuts nothing off and does not end a known silence', async () => {
    const pool = Object.assign(new EventEmitter(), { sent: 0, query() { this.sent += 1; }, execute() {}, getConnection() {} });
    const clock = handClock();
    let tries = 0;
    let broken = true;
    let last = null;
    const connect = () => {
        tries += 1;
        if (broken) throw new Error('no socket');
        last = Object.assign(new EventEmitter(), { stream: { destroy() {}, unref() {} }, destroy() {}, query() {} });
        return last;
    };
    const page = createReadGuard({ pool, connect, now: clock.now, timers: clock.timers, log() {} });
    const read = () => { const back = []; page(GET, { headersSent: false }, () => pool.query('SELECT 1', (...answer) => back.push(answer))); return back; };
    const back = read();
    await clock.advance(20000);
    assert.deepEqual(back, []);
    assert.equal(tries, 4, 'it is tried again every 5 seconds');
    broken = false;
    await clock.advance(8000);
    assertEnded(back);
    broken = true;
    last.emit('error', Object.assign(new Error('gone'), { code: 'ECONNRESET' }));
    await clock.advance(60000);
    const next = read();
    await settle();
    assertEnded(next);
    assert.deepEqual([tries, pool.sent], [6, 1]);
});

test('a PC that slept: a read whose 5 seconds ran out hours later still gets its rows', async () => {
    const b = bench();
    const back = b.read();
    await b.clock.advance(1000);
    await b.clock.sleep(6 * 3600 * 1000);
    assert.equal(b.questions.length, 1, 'the late timer only asks');
    assert.deepEqual(back, []);
    b.questions[0].answer(null, [{ 1: 1 }]);
    await b.clock.advance(1000);
    b.sent[0].answer(null, ['rows']);
    assert.deepEqual(back, [[null, ['rows']]]);
});

test('a PC that slept, or a server that was busy, while the question was out: that time is not held against the database', async () => {
    for (const away of [4000, 8 * 3600 * 1000]) {
        const b = bench();
        const back = b.read();
        await b.clock.advance(5400);
        assert.equal(b.questions.length, 1);
        await b.clock.sleep(away);
        assert.deepEqual(back, [], `after ${away} ms with nothing running the read still waits`);
        await b.clock.advance(1900);
        assert.deepEqual(back, [], 'the database still has about 2 seconds to answer');
        b.questions[0].answer(null, [{ 1: 1 }]);
        await b.clock.advance(1000);
        b.sent[0].answer(null, ['rows']);
        assert.deepEqual(back, [[null, ['rows']]]);
    }
});

test('a server that was busy at the end of the question: an answer that has come in by then is read first', async () => {
    const b = bench();
    const back = b.read();
    await b.clock.advance(7999);
    // the late timer runs, and right after it, in the same turn of the event loop, the socket is read
    b.clock.waiting()[0].fn();
    b.questions[0].answer(null, [{ 1: 1 }]);
    await settle();
    assert.deepEqual(back, [], 'the read waits on');
    assert.deepEqual(b.lines, [], 'the database was never called silent');
    b.read();
    assert.equal(b.sent.length, 2, 'and the next read is sent');
    assert.equal(b.clock.waiting().length, 2, 'one timer for each of the two reads, none of the question');
});

test('what is no page read goes to the pool as it was given, before and during a silence', async () => {
    for (const silent of [false, true]) {
        const b = bench();
        if (silent) await b.makeSilent();
        const state = silent ? 'during a silence' : 'before one';
        const answered = { headersSent: true };
        const cases = {
            'a read of a POST': { method: 'POST' },
            'a read of a PUT': { method: 'PUT' },
            'a read of a DELETE': { method: 'DELETE' },
            'a write of a page': { sql: 'UPDATE users SET name = ?' },
            'a read of a page that locks': { sql: 'SELECT id FROM users FOR UPDATE' },
            'a read made after the page got its answer': { res: answered }
        };
        const asked = b.questions.length;
        for (const [what, options] of Object.entries(cases)) {
            const before = b.sent.length;
            const back = b.read(options);
            assert.equal(b.sent.length, before + 1, `${what} is sent ${state}`);
            await b.clock.advance(3600 * 1000);
            assert.deepEqual(back, [], `${what} is left alone ${state}`);
            b.sent[before].answer(null, ['rows']);
            assert.deepEqual(back, [[null, ['rows']]], what);
        }
        // outside any request, and without a callback: exactly the arguments and the command of the pool
        const callback = () => {};
        let before = b.sent.length;
        const command = b.pool.query('SELECT 1', ['a'], callback);
        assert.equal(command, b.sent[before]);
        assert.deepEqual(b.sent[before].args, ['SELECT 1', ['a'], callback]);
        b.page(GET, { headersSent: false }, () => {
            before = b.sent.length;
            assert.equal(b.pool.query('SELECT 1', ['a']), b.sent[before]);
            assert.deepEqual(b.sent[before].args, ['SELECT 1', ['a']]);
            for (const odd of [undefined, null, 7, {}, { sql: null }]) {
                before = b.sent.length;
                b.pool.query(odd, callback);
                assert.equal(b.sent.length, before + 1);
                assert.equal(b.sent[before].args[0], odd);
            }
        });
        await b.clock.advance(3600 * 1000);
        assert.equal(b.questions.length, asked, `nothing was asked ${state}`);
    }
});

test('a page read whose page got its answer meanwhile still ends, so nothing that shares it waits for ever', async () => {
    const b = bench();
    const res = { headersSent: false };
    const back = b.read({ res });
    await b.clock.advance(1000);
    res.headersSent = true;
    await b.clock.advance(7000);
    assertEnded(back);
});

test('the live stream of the tree pages: its checks go on for hours inside one GET and are not page reads', async () => {
    const b = bench();
    let check = null;
    const timers = { setInterval: (fn, ms) => { if (ms === 2000) check = fn; return {}; }, clearInterval() {} };
    let runs = 0;
    const live = createTreeLiveEvents({ timers, readFingerprint: (callback) => { runs += 1; b.pool.query('SELECT 1', [], callback); } });
    const res = Object.assign(new EventEmitter(), { headersSent: false, writeHead() { res.headersSent = true; }, write() {} });
    // the timer of the stream is made inside the GET, so its later checks carry that request with them
    let later = null;
    b.page(GET, res, () => { live.handler(new EventEmitter(), res); later = require('async_hooks').AsyncResource.bind(() => check()); });
    assert.equal(runs, 1);
    await b.clock.advance(3600 * 1000);
    assert.equal(b.questions.length, 0, 'the first check waits as it did before');
    b.sent[0].answer(null, [{}]);
    await b.makeSilent();
    const before = b.sent.length;
    later();
    assert.equal(b.sent.length, before + 1, 'a later check is sent also while the database is known to be silent');
    live.stop();
});

test('the timers never keep the server alive, and the silence leaves one line when it starts and one when it ends', async () => {
    const b = bench();
    b.read();
    assert.equal(b.clock.waiting().length, 1);
    assert.ok(b.clock.waiting().every((timer) => timer.free));
    await b.clock.advance(5100);
    assert.equal(b.clock.waiting().length, 1);
    assert.ok(b.clock.waiting().every((timer) => timer.free));
    await b.clock.advance(60000);
    b.read();
    await b.clock.advance(60000);
    assert.equal(b.lines.length, 1);
    b.data();
    b.data();
    assert.deepEqual(b.lines, [
        'The database does not answer. Admin pages that read it show an error until it answers again.',
        'The database answers again. Admin pages read it as usual.'
    ]);
});

// ------------------------------------------------------------------ the real mysql2 pool
// A small MySQL: it answers every statement with one row that repeats it. While `hangs` is true it takes connections
// and says nothing at all, as a frozen MySQL does; while `mute` is true it still lets a new connection in, but answers
// no statement. wake() answers all of them. A statement with SLOW in it is kept until finish(), while the others are
// answered. BROKEN gets an error of the server.
const COLUMN = {
    catalog: 'def', schema: '', table: '', orgTable: '', name: 'said', orgName: 'said', characterSet: 33, columnLength: 1000, columnType: 253, flags: 0, decimals: 0
};
async function smallMySql(t) {
    const my = { hangs: false, mute: false, asked: [], users: [], connections: 0, open: new Set() };
    const held = [];
    const slow = [];
    const whenAwake = (work) => { if (my.hangs) held.push(work); else work(); };
    const whenHeard = (work) => { if (my.mute) held.push(work); else whenAwake(work); };
    const answer = (client, sql) => {
        client.sequenceId = 1;
        if (/^SET /i.test(sql)) return client.writeOk();
        if (/BROKEN/.test(sql)) return client.writeError({ message: 'There is no such table', code: 1146 });
        client.writeColumns([COLUMN]);
        client.writeTextRow([sql]);
        client.writeEof();
    };
    const server = net.createServer((socket) => {
        my.connections += 1;
        const id = my.connections;
        my.open.add(socket);
        socket.on('error', () => {});
        socket.on('close', () => my.open.delete(socket));
        whenAwake(() => {
            if (socket.destroyed) return;
            const client = new mysql.Connection({ config: new mysql.ConnectionConfig({ stream: socket, isServer: true }) });
            client._warnPacketsOutOfOrder = () => {};
            client.on('error', () => {});
            const said = (sql) => {
                if (!/^SET /i.test(sql)) { my.asked.push(sql); my.users.push(client.clientHelloReply.user); }
                (/SLOW/.test(sql) ? (work) => slow.push(work) : whenHeard)(() => { if (!socket.destroyed) answer(client, sql); });
            };
            client.on('query', said);
            client.on('stmt_prepare', said); // a SET statement comes in here
            client.serverHandshake({
                protocolVersion: 10, serverVersion: '8.4.0', connectionId: id, statusFlags: 2, characterSet: 33, capabilityFlags: 0xffffff & ~0x800 & ~0x20
            });
        });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    my.port = server.address().port;
    my.wake = () => { my.hangs = false; for (const work of held.splice(0)) work(); };
    my.finish = () => { for (const work of slow.splice(0)) work(); };
    // MySQL is stopped and started again: every connection is gone, and new ones are answered
    my.restart = () => { held.length = 0; my.hangs = false; for (const socket of my.open) socket.destroy(); };
    my.options = { host: '127.0.0.1', port: my.port, user: 'page', password: 'x', database: 'x' };
    t.after(() => { for (const socket of my.open) socket.destroy(); server.close(); });
    return my;
}

// the guard's times cut down: a read of a hanging database ends after about half a second
const QUICK = { waitMs: 150, stepMs: 50, everyMs: 150 };
function guarded(t, my, { connectionLimit = 2, ...options } = {}) {
    const pool = plainPool(t, my, { connectionLimit });
    const questions = [];
    const lines = [];
    const connect = () => { const connection = mysql.createConnection({ ...my.options, connectTimeout: 0 }); questions.push(connection); return connection; };
    const page = createReadGuard({ pool, connect, log: (line) => lines.push(line), ...QUICK, ...options });
    return { pool, page, questions, lines };
}
// waits until check() holds, so a slow machine only makes a test slower
async function until(check, what, ms = 5000) {
    for (const end = performance.now() + ms; !check(); await sleep(10)) assert.ok(performance.now() < end, `still not true after ${ms} ms: ${what}`);
}
function plainPool(t, my, options) {
    const pool = mysql.createPool({ ...my.options, ...options });
    pool.on('connection', (connection) => connection.query("SET time_zone = '+00:00'"));
    t.after(() => new Promise((resolve) => { pool.end(() => resolve()); setTimeout(resolve, 200).unref(); }));
    return pool;
}
// starts one read and keeps what comes back; wait() gives up after ms, so a test never hangs with the read
function outcome(start) {
    const back = [];
    let tell;
    const came = new Promise((resolve) => { tell = resolve; });
    start((...answer) => { back.push(answer); tell(); });
    back.wait = async (ms = 5000) => {
        let limit;
        await Promise.race([came, new Promise((resolve) => { limit = setTimeout(resolve, ms); })]);
        clearTimeout(limit);
        return back;
    };
    return back;
}
const inPage = (page, start, res = { headersSent: false }) => outcome((done) => page(GET, res, () => start(done)));
const rowsOf = (back) => { assert.equal(back.length, 1, 'no answer came'); assert.equal(back[0][0], null); return back[0][1].map((row) => row.said); };

test('the real pool: a page read of a MySQL that accepts and never answers ends, and the next 30 end at once', async (t) => {
    const my = await smallMySql(t);
    const { pool, page, questions, lines } = guarded(t, my);
    assert.deepEqual(rowsOf(await inPage(page, (done) => pool.query('SELECT 1', done)).wait()), ['SELECT 1']);
    my.hangs = true;
    const before = questions.length; // 0, or 1 when this PC was so busy that the read above asked too
    assertEnded(await inPage(page, (done) => pool.query('SELECT 2', done)).wait());
    const asked = my.asked.length;
    const connections = my.connections;
    const backs = Array.from({ length: 30 }, () => inPage(page, (done) => pool.query('SELECT 3', done)));
    const began = performance.now();
    for (const back of backs) assertEnded(await back.wait());
    assert.ok(performance.now() - began < 1000);
    assert.equal(my.asked.length, asked, 'none of the 30 reached MySQL');
    assert.equal(pool._connectionQueue.length, 0, 'and none waits in the pool');
    await sleep(500);
    assertEnded(await inPage(page, (done) => pool.query('SELECT 3', done)).wait());
    assert.deepEqual([questions.length, my.connections], [before + 1, connections], 'the one question is still out');
    my.wake();
    await until(() => lines.length === 2, 'MySQL answers again, with no page reading');
    assert.deepEqual(rowsOf(await inPage(page, (done) => pool.query('SELECT 4', done)).wait()), ['SELECT 4']);
    // the connection of the question is really gone: mysql2's own destroy() only says goodbye and leaves the socket open
    await until(() => questions.at(-1).stream.destroyed && my.open.size === pool._allConnections.length, 'both sides closed the question');
});

test('the real pool: a MySQL that lets everyone in and answers no statement is a silent one', async (t) => {
    const my = await smallMySql(t);
    const { pool, page, questions, lines } = guarded(t, my);
    let letIn = 0;
    pool.on('connection', () => { letIn += 1; });
    my.mute = true;
    assertEnded(await inPage(page, (done) => pool.query('SELECT 1', done)).wait());
    assert.deepEqual([letIn, my.asked.filter((sql) => sql === 'SELECT 1').length], [1, 1], 'the question was let in too, and its statement arrived');
    // a connection that is let in is no answer: the pool opens its second one for a background job
    outcome((done) => pool.query('SELECT 2', done));
    await until(() => letIn === 2, 'the pool has its second connection');
    await sleep(50);
    assertEnded(await inPage(page, (done) => pool.query('SELECT 3', done)).wait());
    assert.deepEqual([questions.length, lines.length], [1, 1], 'still silent, with the same question');
    my.mute = false;
    my.wake();
    await until(() => lines.length === 2, 'MySQL answers again');
});

test('the real pool: a MySQL that has too many connections still answers, so a slow report goes on', async (t) => {
    const my = await smallMySql(t);
    // a server that greets nobody and sends an error instead, as MySQL does when it has too many connections
    const full = net.createServer((socket) => {
        socket.on('error', () => {});
        const client = new mysql.Connection({ config: new mysql.ConnectionConfig({ stream: socket, isServer: true }) });
        client.on('error', () => {});
        client.writeError({ message: 'Too many connections', code: 1040 });
        socket.end();
    });
    await new Promise((resolve) => full.listen(0, '127.0.0.1', resolve));
    t.after(() => full.close());
    let questions = 0;
    const connect = () => { questions += 1; return mysql.createConnection({ ...my.options, port: full.address().port, connectTimeout: 0 }); };
    const { pool, page } = guarded(t, my, { connect, stepMs: 300 });
    const report = inPage(page, (done) => pool.query("SELECT 'SLOW'", done));
    await until(() => questions >= 4, 'it is asked again and again');
    assert.deepEqual([...report], [], 'a slow report is not cut off because the question could not sign in');
    my.finish();
    assert.deepEqual(rowsOf(await report.wait()), ["SELECT 'SLOW'"]);
});

test('the real pool: a slow report on a MySQL that works is never cut off', async (t) => {
    const my = await smallMySql(t);
    const { pool, page, questions } = guarded(t, my, { stepMs: 300 });
    const report = inPage(page, (done) => pool.query("SELECT 'SLOW'", done));
    await until(() => questions.length >= 4, 'it is asked again and again');
    assert.deepEqual([...report], []);
    my.finish();
    assert.deepEqual(rowsOf(await report.wait()), ["SELECT 'SLOW'"]);
    await until(() => questions.every((connection) => connection.stream.destroyed), 'every question closed its socket');
    assert.ok(my.asked.filter((sql) => sql === 'SELECT 1').length >= 3, 'the questions reached MySQL and were answered');
});

test('the real pool: a read made in the callback of another read is judged by the request that made it', async (t) => {
    // the pool has one connection, opened by a page that keeps waiting for its own answer all through the test
    const my = await smallMySql(t);
    const { pool, page } = guarded(t, my, { connectionLimit: 1 });
    await inPage(page, (done) => pool.query('SELECT 1', done)).wait();
    const job = outcome((done) => pool.query('SELECT 2', () => { my.hangs = true; pool.query('SELECT 3', done); }));
    await sleep(1000);
    assert.deepEqual([...job], [], 'a background read in a callback on the connection of a page is no page read');
    my.wake();
    assert.deepEqual(rowsOf(await job.wait()), ['SELECT 3']);

    // the other way round: the connection was opened by a background job, and a page reads in a callback on it
    const other = guarded(t, my, { connectionLimit: 1 });
    await outcome((done) => other.pool.query('SELECT 4', done)).wait();
    const nested = inPage(other.page, (done) => other.pool.query('SELECT 5', () => { my.hangs = true; other.pool.query('SELECT 6', done); }));
    assertEnded(await nested.wait(), 'the page read in a callback');
    my.wake();

    // a write of a page keeps its request as well: the read after it is a page read again
    const third = guarded(t, my, { connectionLimit: 1 });
    await outcome((done) => third.pool.query('SELECT 7', done)).wait();
    const after = inPage(third.page, (done) => third.pool.query('UPDATE t SET a = 1', () => { my.hangs = true; third.pool.query('SELECT 8', done); }));
    assertEnded(await after.wait(), 'the page read after a write');
    my.wake();
});

test('the real pool: the trace of a sign off is read as it was without the guard', async (t) => {
    const my = await smallMySql(t);
    // the trace each callback sees, for requests that share one connection: with callbacks, with promises, in a
    // transaction, on a page and outside one
    async function seen(pool, page) {
        const out = [];
        const note = () => out.push(traceContext.current()?.name ?? 'none');
        const step = (name, req, work) => new Promise((resolve) => {
            traceContext.runWith({ name }, () => page(req, { headersSent: false }, () => work(resolve)));
        });
        await step('first', GET, (done) => pool.query('SELECT 1', () => { note(); done(); }));
        await step('second', GET, (done) => pool.query('SELECT 2', () => { note(); pool.query('SELECT 3', () => { note(); done(); }); }));
        await step('third', { method: 'POST' }, (done) => pool.query('SELECT 4', () => { note(); done(); }));
        await step('fourth', GET, (done) => pool.promise().query('SELECT 5').then(() => { note(); done(); }));
        await step('fifth', GET, (done) => pool.getConnection((error, connection) => { note(); connection.query('SELECT 6', () => { note(); connection.release(); done(); }); }));
        await new Promise((resolve) => pool.query('SELECT 7', () => { note(); resolve(); }));
        return out;
    }
    const without = await seen(plainPool(t, my, { connectionLimit: 1 }), (req, res, next) => next());
    const { pool, page } = guarded(t, my, { connectionLimit: 1 });
    assert.deepEqual(await seen(pool, page), without);
    assert.deepEqual(without.slice(0, 2), ['first', 'first'], 'a callback runs with the trace of the request that opened the connection');
});

test('the real pool: every way to write a read works as before, and ends during a hang', async (t) => {
    const my = await smallMySql(t);
    const { pool, page } = guarded(t, my, { connectionLimit: 10 });
    const plain = plainPool(t, my, { connectionLimit: 10 });
    const viaPromise = (promise, done) => { promise.then(([rows, fields]) => done(null, rows, fields), done); };
    const ways = {
        'query(sql, callback)': (p, done) => p.query('SELECT 1', done),
        'query(sql, params, callback)': (p, done) => p.query('SELECT ?', ["it's"], done),
        'query({ sql, values }, callback)': (p, done) => p.query({ sql: 'SELECT ? AS a', values: [2] }, done),
        'query({ sql }, params, callback)': (p, done) => p.query({ sql: 'SELECT ? AS a' }, [3], done),
        'query with names (??)': (p, done) => p.query('SELECT ?? FROM ?? WHERE id IN (?)', ['name', 'users', [1, 2]], done),
        'promise().query(sql)': (p, done) => viaPromise(p.promise().query('SELECT 4'), done),
        'promise().query(sql, params)': (p, done) => viaPromise(p.promise().query('SELECT ?', [5]), done),
        'promise().query({ sql, values })': (p, done) => viaPromise(p.promise().query({ sql: 'SELECT ?', values: [6] }), done),
        'a read with an error of the server': (p, done) => p.query('SELECT 1 FROM BROKEN', done),
        'promise().query with an error of the server': (p, done) => viaPromise(p.promise().query('SELECT 1 FROM BROKEN'), done)
    };
    const told = (back) => back.map(([error, rows, fields]) => ({
        error: error && { code: error.code, errno: error.errno, sqlState: error.sqlState, sqlMessage: error.sqlMessage, message: error.message, sql: error.sql },
        rows, names: fields && fields.map((field) => field.name)
    }));
    for (const [way, start] of Object.entries(ways)) {
        const before = await outcome((done) => start(plain, done)).wait();
        const now = await inPage(page, (done) => start(pool, done)).wait();
        assert.equal(before.length, 1, way);
        assert.deepEqual(told(now), told(before), way);
    }
    // a hang: mysql2's own time limit of a query still comes first with its own error
    my.hangs = true;
    const limited = await inPage(page, (done) => pool.query({ sql: 'SELECT 7', timeout: 40 }, done)).wait();
    assert.equal(limited[0][0].code, 'PROTOCOL_SEQUENCE_TIMEOUT');
    // these read with a statement prepared first, which the small MySQL does not do
    ways['execute(sql, callback)'] = (p, done) => p.execute('SELECT 1', done);
    ways['execute(sql, params, callback)'] = (p, done) => p.execute('SELECT ?', [1], done);
    ways['promise().execute(sql, params)'] = (p, done) => viaPromise(p.promise().execute('SELECT ?', [1]), done);
    const all = Object.entries(ways);
    const waiting = all.map(([, start]) => inPage(page, (done) => start(pool, done)));
    for (const [i, back] of waiting.entries()) assertEnded(await back.wait(), all[i][0]);
    const asked = my.asked.length;
    const again = all.map(([, start]) => inPage(page, (done) => start(pool, done)));
    for (const [i, back] of again.entries()) assertEnded(await back.wait(), `${all[i][0]}, while the silence is known`);
    assert.equal(my.asked.length, asked);
    my.wake();
});

test('the real pool: what is no page read waits through a hang and gets its answer after it', async (t) => {
    const my = await smallMySql(t);
    const { pool, page } = guarded(t, my, { connectionLimit: 10 });
    await inPage(page, (done) => pool.query('SELECT 1', done)).wait();
    my.hangs = true;
    assertEnded(await inPage(page, (done) => pool.query('SELECT 2', done)).wait());
    const post = (start) => outcome((done) => page({ method: 'POST' }, { headersSent: false }, () => start(done)));
    const waiting = {
        'a read of a POST': post((done) => pool.query('SELECT 3', done)),
        'a read of a background job': outcome((done) => pool.query('SELECT 4', done)),
        'a write of a page': inPage(page, (done) => pool.query('UPDATE t SET a = 1', done)),
        'a locking read of a page': inPage(page, (done) => pool.query('SELECT 5 FOR UPDATE', done)),
        'a transaction of a page': inPage(page, (done) => pool.getConnection((error, connection) => {
            if (error) return done(error);
            connection.query('START TRANSACTION', () => connection.query('SELECT 6', (...answer) => { connection.release(); done(...answer); }));
        })),
        'the rows of an export, one by one': inPage(page, (done) => {
            const rows = [];
            pool.query('SELECT 7').stream().on('data', (row) => rows.push(row)).on('end', () => done(null, rows)).on('error', done);
        }),
        'a read after the page got its answer': inPage(page, (done) => pool.query('SELECT 8', done), { headersSent: true })
    };
    await sleep(1000);
    for (const [what, back] of Object.entries(waiting)) assert.deepEqual([...back], [], `${what} still waits`);
    my.wake();
    for (const [what, back] of Object.entries(waiting)) assert.equal(rowsOf(await back.wait()).length, 1, what);
});

test('the real pool: as long as MySQL answers in time, it is sent nothing more, and the waits of the pool count the same', async (t) => {
    async function use(withGuard) {
        const my = await smallMySql(t);
        const pool = plainPool(t, my, { connectionLimit: 2 });
        let waits = 0;
        pool.on('enqueue', () => { waits += 1; });
        // the real times: nothing here takes 5 seconds
        const page = withGuard ? createReadGuard({ pool, connect: () => mysql.createConnection(my.options), log() {} }) : (req, res, next) => next();
        const reads = Array.from({ length: 12 }, (_, i) => inPage(page, (done) => pool.query('SELECT ?', [i], done)));
        const rows = [];
        for (const back of reads) rows.push(...rowsOf(await back.wait()));
        await sleep(50);
        return { waits, rows, asked: my.asked.slice().sort(), connections: my.connections };
    }
    const before = await use(false);
    assert.equal(before.waits, 10, 'with two connections, 10 of 12 reads wait');
    assert.deepEqual(await use(true), before);
});

test('the real pool: MySQL is stopped and started again after a hang, and the first page that opens then works', async (t) => {
    const my = await smallMySql(t);
    const { pool, page } = guarded(t, my, { steps: 1, stepMs: 1000 });
    await inPage(page, (done) => pool.query('SELECT 1', done)).wait();
    my.hangs = true;
    assertEnded(await inPage(page, (done) => pool.query('SELECT 2', done)).wait());
    my.restart();
    await sleep(400); // longer ago than the time between two questions, so the page gives MySQL one step
    assert.deepEqual(rowsOf(await inPage(page, (done) => pool.query('SELECT 3', done)).wait()), ['SELECT 3']);
});

// ------------------------------------------------------------------ what a browser sees
// 30 requests of a page over 6 connections, as Chrome sends them to one address. The last one needs no database.
async function openPage(t, my, pool, page) {
    const app = express();
    if (page) app.use(page);
    app.all('/read', (req, res) => { pool.query('SELECT 1', (error, rows) => (error ? res.status(500).json({ error: error.message }) : res.json(rows))); });
    app.get('/local', (req, res) => res.json({ needs: 'no database' }));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const agent = new http.Agent({ keepAlive: true, maxSockets: 6 });
    t.after(() => { agent.destroy(); server.closeAllConnections(); server.close(); });
    const ask = (url, { method = 'GET', via = agent } = {}) => outcome((done) => {
        const req = http.request({ host: '127.0.0.1', port: server.address().port, path: url, method, agent: via }, (res) => {
            res.resume();
            res.on('end', () => done(null, res.statusCode, res.socket?.localPort));
        });
        req.on('error', done);
        req.end();
    });
    return ask;
}

test('30 requests over 6 connections during a hang: the one that needs no database gets its turn', async (t) => {
    const my = await smallMySql(t);
    const plain = plainPool(t, my, { connectionLimit: 10 });
    const { pool, page } = guarded(t, my, { connectionLimit: 10 });
    const before = await openPage(t, my, plain, null);
    const now = await openPage(t, my, pool, page);
    for (const ask of [before, now]) for (const back of await Promise.all(Array.from({ length: 6 }, () => ask('/read').wait()))) assert.equal(back[0][1], 200);
    my.hangs = true;
    const send = (ask) => [...Array.from({ length: 29 }, () => ask('/read')), ask('/local')];
    const stuck = send(before);
    const free = send(now);
    assert.deepEqual([...(await free[29].wait(4000))], [[null, 200, free[29][0]?.[2]]], 'the request that needs no database is answered');
    for (const back of free.slice(0, 29)) assert.equal((await back.wait())[0][1], 500);
    await sleep(1000);
    assert.equal(stuck.filter((back) => back.length).length, 0, 'without the guard none of the 30 is answered');
    my.wake();
    assert.equal((await stuck[29].wait())[0][1], 200);
});

test('a POST on the connection a GET used before it is no page read', async (t) => {
    const my = await smallMySql(t);
    const { pool, page } = guarded(t, my);
    const ask = await openPage(t, my, pool, page);
    const via = new http.Agent({ keepAlive: true, maxSockets: 1 });
    t.after(() => via.destroy());
    await ask('/read', { via }).wait();
    my.hangs = true;
    const [[, status, port]] = await ask('/read', { via }).wait();
    assert.equal(status, 500);
    const post = ask('/read', { via, method: 'POST' });
    await sleep(1000);
    assert.deepEqual([...post], [], 'the POST waits, as it did before');
    my.wake();
    const [[, late, samePort]] = await post.wait();
    assert.deepEqual([late, samePort], [200, port], 'it came over the same connection');
});

// ------------------------------------------------------------------ db.js and the two servers
test('db.js: guardReads() covers get, all, query and the promises of the main pool, and leaves the rest alone', async (t) => {
    const my = await smallMySql(t);
    Object.assign(process.env, { DB_HOST: '127.0.0.1', DB_PORT: String(my.port), DB_NAME: 'kiosk', DB_USER: 'thekiosk', DB_PASSWORD: 'x' });
    const db = require('../../backend/core/db');
    const questions = [];
    const { createConnection } = mysql;
    mysql.createConnection = (options) => { const connection = createConnection(options); questions.push(connection); return connection; };
    t.after(() => { mysql.createConnection = createConnection; });
    t.after(() => new Promise((resolve) => { db.pool.end(() => resolve()); db.sidePool('guard-test').end(() => {}); setTimeout(resolve, 200).unref(); }));
    const page = db.guardReads({ ...QUICK, log() {} });
    const ways = {
        get: (done) => db.get('SELECT 1', [], done),
        all: (done) => db.all('SELECT 1', [], done),
        query: (done) => db.query('SELECT 1', [], done),
        'query without parameters': (done) => db.query('SELECT 1', done),
        'pool.query': (done) => db.pool.query('SELECT 1', done),
        'pool.promise().query': (done) => { db.pool.promise().query('SELECT 1').then(([rows]) => done(null, rows), done); }
    };
    for (const [way, start] of Object.entries(ways)) {
        const back = await inPage(page, start).wait();
        assert.deepEqual([].concat(back[0][1]).map((row) => row.said), ['SELECT 1'], way);
    }
    // a slow report: the question signs in as the pool does, and no time limit of mysql2 closes it while it waits
    const before = my.asked.length;
    const report = inPage(page, (done) => db.all('SELECT SLOW', [], done));
    await until(() => my.asked.length === before + 2, 'the question has arrived');
    assert.equal(my.asked.at(-1), 'SELECT 1');
    assert.deepEqual([...new Set(my.users)], ['thekiosk']);
    assert.equal(questions[0].config.connectTimeout, 0);
    my.finish();
    assert.deepEqual(rowsOf(await report.wait()), ['SELECT SLOW']);
    my.hangs = true;
    const waiting = Object.values(ways).map((start) => inPage(page, start));
    for (const [i, back] of waiting.entries()) assertEnded(await back.wait(), Object.keys(ways)[i]);
    const others = {
        'a side pool': inPage(page, (done) => { db.sidePool('guard-test').promise().query('SELECT 2').then(([rows]) => done(null, rows), done); }),
        'a transaction': inPage(page, (done) => db.withTransaction((tx, finish) => tx.all('SELECT 3', [], finish), done)),
        'a write': inPage(page, (done) => db.run('UPDATE t SET a = 1', [], (error) => done(error, [{ said: 'written' }]))),
        'a background job': outcome((done) => db.all('SELECT 4', [], done))
    };
    await sleep(1000);
    for (const [what, back] of Object.entries(others)) assert.deepEqual([...back], [], `${what} still waits`);
    my.wake();
    for (const [what, back] of Object.entries(others)) assert.equal(rowsOf(await back.wait()).length, 1, what);
});

test('the admin server switches the guard on before any route, for the admin page and for the tree an admin has open, the kiosk server never does', async (t) => {
    const code = (file) => fs.readFileSync(path.join(ROOT, 'backend', file), 'utf8').replace(/\r/g, '').replace(/^\s*\/\/.*$/gm, '');
    const server = code('server.js');
    const [lines] = server.match(/^const readGuard = db\.guardReads\(\);\n(?:app\.use\(\[.*\);\n){2}/m) || [];
    assert.ok(lines, 'server.js switches it on in three lines of its own');
    const at = server.indexOf(lines);
    assert.equal(server.split('guardReads').length, 2, 'once');
    assert.ok(at > server.indexOf('app.use(session('), 'after the session');
    const routes = /^app\.(get|post|put|delete|all)\(|^app\.use\((adminSessions|'\/|\[)/m;
    assert.equal(server.slice(0, at).search(routes), -1, 'and before the first route and everything that reads an account');
    assert.notEqual(server.slice(at + lines.length).search(routes), -1, 'and the search finds the routes after it');
    assert.ok(!code('kioskServer.js').includes('guardReads'));
    // the same lines on a small server that says whether the guard ran
    const app = express();
    app.use((req, res, next) => { req.session = req.headers.admin ? { user: { id: 1 } } : {}; next(); });
    vm.runInNewContext(lines, { app, db: { guardReads: () => (req, res, next) => { req.guarded = true; next(); } } });
    app.use((req, res) => { res.json(Boolean(req.guarded)); });
    const web = http.createServer(app);
    await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve));
    t.after(() => web.close());
    // [for a visitor, for a signed-in admin]
    const guarded = (address) => Promise.all([{}, { admin: '1' }].map(async (headers) => (await fetch(`http://127.0.0.1:${web.address().port}${address}`, { headers })).json()));
    for (const address of ['/api/admin/dashboard', '/API/Admin/aiops/status', '/api/pledgeboard/admin/pledges?page=1']) assert.deepEqual(await guarded(address), [true, true], address);
    for (const address of ['/api/tree?year=2026', '/api/tree/years', '/api/parameters']) assert.deepEqual(await guarded(address), [false, true], address);
    for (const address of ['/api/feedback/questions', '/api/feedback/visitor-count', '/api/pledgeboard/pledges', '/api/administrator', '/admin']) {
        assert.deepEqual(await guarded(address), [false, false], address);
    }
});

// runs a short program of its own and returns what it printed
async function program(script) {
    const child = spawn(process.execPath, ['-e', script], { cwd: ROOT, windowsHide: true, timeout: 15000 });
    let text = '';
    child.stdout.on('data', (data) => { text += data; });
    child.stderr.on('data', (data) => { text += data; });
    await new Promise((resolve) => child.on('close', resolve));
    return text.trim();
}
const GUARD = JSON.stringify(path.join(ROOT, 'backend', 'core', 'readGuard.js'));

test('a question that is out and a read that waits do not keep the program alive', async (t) => {
    const my = await smallMySql(t);
    my.hangs = true;
    const text = await program(`
        const { EventEmitter } = require('events');
        const mysql = require('mysql2');
        const { createReadGuard } = require(${GUARD});
        const connect = () => mysql.createConnection({ host: '127.0.0.1', port: ${my.port}, user: 'x', password: 'x', connectTimeout: 0 });
        for (const waitMs of [20, 5000]) {
            const pool = Object.assign(new EventEmitter(), { query() {}, execute() {}, getConnection() {} });
            createReadGuard({ pool, connect, waitMs })({ method: 'GET' }, { headersSent: false }, () => pool.query('SELECT 1', () => {}));
        }
        let done = 0;
        setTimeout(() => { done = performance.now(); }, 300);
        process.on('exit', () => console.log(Math.round(performance.now() - done)));`);
    assert.equal(my.connections, 1, 'one question was out');
    assert.match(text, /^\d+$/);
    assert.ok(Number(text) < 1000, `it ended ${text} ms after its last own work`);
});

test('a page that reads again as soon as it gets an error does not hold up the server', async () => {
    const text = await program(`
        const { EventEmitter } = require('events');
        const { createReadGuard } = require(${GUARD});
        const pool = Object.assign(new EventEmitter(), { query() {}, execute() {}, getConnection() {} });
        const connect = () => Object.assign(new EventEmitter(), { stream: { destroy() {}, unref() {} }, destroy() {}, query() {} });
        const page = createReadGuard({ pool, connect, waitMs: 20, stepMs: 20, steps: 2, log() {} });
        let reads = 0;
        const again = () => { reads += 1; pool.query('SELECT 1', again); };
        page({ method: 'GET' }, { headersSent: false }, () => again());
        setTimeout(() => { console.log(reads > 10 ? 'the timers still run' : 'only ' + reads + ' reads'); process.exit(); }, 300);`);
    assert.equal(text, 'the timers still run');
});

test('an error thrown by the code of a page in its own callback goes where it went before, never into nothing', async () => {
    const text = await program(`
        const { EventEmitter } = require('events');
        const { createReadGuard } = require(${GUARD});
        const seen = [];
        process.on('uncaughtException', (error, origin) => seen.push(origin + ' ' + error.message));
        const pool = Object.assign(new EventEmitter(), { query(sql, done) { if (sql.includes('wrong')) done(new Error('told at once')); }, execute() {}, getConnection() {} });
        let answers = false;
        let last = null;
        const connect = () => (last = Object.assign(new EventEmitter(), { stream: { destroy() {}, unref() {} }, destroy() {}, query(sql, done) { if (answers) setImmediate(done); } }));
        const page = createReadGuard({ pool, connect, waitMs: 20, stepMs: 20, steps: 2, everyMs: 20, log() {} });
        const read = (sql) => page({ method: 'GET' }, { headersSent: false }, () => pool.query(sql, (error) => { throw new Error('thrown at: ' + error.message); }));
        try { read('SELECT wrong'); } catch (error) { seen.push('the route caught what was ' + error.message); }
        read('SELECT 1');
        setTimeout(() => { answers = true; last.emit('error', Object.assign(new Error('gone'), { code: 'ECONNRESET' })); read('SELECT wrong'); }, 300);
        setTimeout(() => console.log(seen.join(', ')), 600);`);
    assert.equal(text, 'the route caught what was thrown at: told at once, '
        + 'uncaughtException thrown at: The database does not answer, uncaughtException thrown at: told at once');
});
// <Jun Kai end>
