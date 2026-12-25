// Owner: Role 3, Jun Kai.
// Unit tests for the rounds of the read guard (backend/core/readGuard.js, round(), late() and answers()): a round of
// the monitoring never waits for ever on a MySQL that hangs or that does not end a statement, the two reasons a
// statement is given up for (silent and held) are told apart, a write that was given up is not sent a second time, and
// everything outside a round stays as it was. The rules run on a stand in pool with a clock moved by hand, so no
// database is asked. Run: npm run test:unit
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
// answered by hand, or at once with answers: true (state.answers can be changed later)
function bench({ answers = false, ...options } = {}) {
    const state = { answers };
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
        const question = { answer: null, closed: false, connection };
        connection.stream = { unref() {}, destroy() { question.closed = true; } };
        connection.query = (sql, callback) => { question.answer = callback; if (state.answers) setImmediate(callback, null, [{ 1: 1 }]); };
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
    return { clock, pool, sent, questions, lines, page, inRound, pageRead, state };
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

// the other reason: exactly one answer, an error that says the database answers and has none of those codes
const HELD = 'The database answers, but a statement of the monitoring has waited 20 seconds or longer for a locked table or a free connection, so this check did not finish';
function endedHeld(back) {
    assert.equal(back.length, 1, `the statement got ${back.length} answers, it should have ended with one error`);
    const [error, ...rest] = back[0];
    assert.ok(error instanceof Error, 'it ended without an error');
    assert.deepEqual([error.message, error.held, error.code], [HELD, true, undefined]);
    assert.ok(rest.every((value) => value === null || value === undefined), 'it got rows with its error');
    return error;
}
const REFUSED = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED', fatal: true });

const INSERT = 'INSERT INTO health_check_results (checked_at) VALUES ?';

test('round(), late() and answers() exist, and a round hands back what its work hands back', async () => {
    const b = bench();
    assert.equal(typeof b.page.round, 'function');
    assert.equal(typeof b.page.late, 'function');
    assert.equal(typeof b.page.answers, 'function');
    assert.equal(b.page.round(() => 5), 5);
    assert.equal(await b.page.round(async () => 'done'), 'done');
    assert.equal(await b.page.late(), null);
    assert.equal(b.questions.length, 0, 'with no statement out, late() asks the database nothing');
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
    assert.equal(await b.page.late(), null, 'and neither counts as a statement of a round');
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

test('a statement of a round ends after 20 seconds as held while the database still answers the question, and the pages go on', async () => {
    const b = bench({ answers: true });
    const write = b.inRound(INSERT);
    await b.clock.advance(19999);
    assert.equal(write.length, 0);
    await b.clock.advance(1);
    endedHeld(write);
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

test('while a statement that was given up as held is still out, no other statement of a round is sent', async () => {
    for (const given of [INSERT, 'SELECT name FROM users']) {
        const b = bench({ answers: true });
        const first = b.inRound(given);
        await b.clock.advance(20000);
        endedHeld(first);
        assert.equal(b.questions.length, 4);
        const late = await b.page.late();
        assert.deepEqual([late.message, late.held, late.code], [HELD, true, undefined]);
        assert.equal(b.questions.length, 5, 'late() asked the question again, and it was answered');

        const second = b.inRound("UPDATE incidents SET status = 'open' WHERE id = 1");
        await settle();
        endedHeld(second);
        const read = b.inRound('SELECT VERSION() AS version');
        await settle();
        endedHeld(read);
        assert.equal(b.sent.length, 1, `${given}: neither a write nor a read of a round was sent after it`);
        // a read of a page is no statement of a round, so it is sent as always
        const page = b.pageRead();
        assert.equal(b.sent.length, 2);
        b.sent[1].answer(null, [{ name: 'a' }]);
        assert.equal(page.length, 1);

        // it is never forgotten, however long it is out: it sits on a connection that works
        await b.clock.advance(3 * 60 * MINUTE);
        assert.equal((await b.page.late()).message, HELD);
        const third = b.inRound('SELECT name FROM users');
        await settle();
        endedHeld(third);
        assert.equal(b.sent.length, 2, `${given}: three hours later still nothing was sent after it`);

        // its own answer ends it, also an error such as a lost connection
        b.sent[0].answer(Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }));
        assert.equal(first.length, 1, 'the late answer is dropped');
        assert.equal(await b.page.late(), null);
        const fourth = b.inRound(INSERT);
        assert.equal(b.sent.length, 3, 'statements of a round are sent again');
        b.sent[2].answer(null, { affectedRows: 1 });
        assert.equal(fourth.length, 1);
    }
});

test('a read that was given up as silent holds back nothing once the database answers again, and is forgotten after 10 minutes', async () => {
    const b = bench();
    const read = b.inRound();
    await b.clock.advance(8000);
    ended(read, 'The database did not answer within 8 seconds', 8000);
    // the database answers again, but the read is still out: its connection can be dead without a word
    b.questions[0].answer(null, [{ 1: 1 }]);
    b.state.answers = true;
    await settle();
    assert.equal((await b.page.late()).message, HELD, 'the next check waits for it, and the database answers');
    const write = b.inRound(INSERT);
    const other = b.inRound('SELECT VERSION() AS version');
    assert.equal(b.sent.length, 3, 'a write and a read of a round are both sent');
    b.sent[1].answer(null, { affectedRows: 1 });
    b.sent[2].answer(null, [{ version: '8.4.0' }]);
    assert.equal(write.length + other.length, 2);
    await b.clock.advance(10 * MINUTE - 8000 - 1);
    assert.ok(await b.page.late(), 'still out one millisecond before the 10 minutes');
    await b.clock.advance(1);
    assert.equal(await b.page.late(), null, 'forgotten, like a question whose connection is dead');
});

test('a write that was given up as silent is never forgotten: once the database answers again it holds back the writes of a round, not the reads', async () => {
    const b = bench();
    const first = b.inRound(INSERT);
    await b.clock.advance(8000);
    ended(first, 'The database did not answer within 8 seconds', 8000);
    b.questions[0].answer(null, [{ 1: 1 }]);
    b.state.answers = true;
    await settle();
    await b.clock.advance(3 * 60 * MINUTE);
    const second = b.inRound(INSERT);
    await settle();
    endedHeld(second);
    assert.equal(b.sent.length, 1, 'the second INSERT was not sent: the first one can still take effect');
    const read = b.inRound('SELECT VERSION() AS version');
    assert.equal(b.sent.length, 2, 'a read is sent');
    b.sent[1].answer(null, [{ version: '8.4.0' }]);
    assert.equal(read.length, 1);
    assert.equal((await b.page.late()).message, HELD);
    b.sent[0].answer(null, { affectedRows: 1 });
    assert.equal(await b.page.late(), null);
});

test('late() asks the question each time: no answer is the counted reason, an answer is held', async () => {
    const b = bench({ answers: true });
    const read = b.inRound();
    await b.clock.advance(20000);
    endedHeld(read);
    // the database stops answering while that read is still out
    b.state.answers = false;
    const asked = b.page.late();
    let silent = null;
    asked.then((error) => { silent = error; });
    await b.clock.advance(2999);
    assert.equal(silent, null, 'the question has its 3 seconds');
    await b.clock.advance(1);
    assert.deepEqual([silent.message, silent.code, silent.held, silent.waitedMs], ['The database has not yet answered a statement of an earlier check', 'ETIMEDOUT', undefined, 23000]);
    assert.deepEqual(b.lines, ['The database does not answer. Admin pages that read it show an error until it answers again.']);
    const again = await b.page.late();
    assert.equal(again.code, 'ETIMEDOUT', 'while it is known to be silent the answer comes at once');
    assert.notEqual(again, silent, 'and each check gets an error of its own');
    assert.equal(b.questions.length, 5, 'the question that got no answer stays out, no new one is asked');
    // that question is answered: the database is back, and the read is held again
    b.questions[4].answer(null, [{ 1: 1 }]);
    b.state.answers = true;
    await settle();
    assert.equal((await b.page.late()).message, HELD);
});

test('a question that cannot be asked proves nothing: the statement is given up as not answered, and no check is called held', async () => {
    const b = bench({ connect: () => { throw new Error('no socket left on this PC'); } });
    const read = b.inRound();
    await b.clock.advance(19999);
    assert.equal(read.length, 0, 'it waits on, as long as nothing says the database is silent');
    await b.clock.advance(1);
    ended(read, 'The database did not answer within 20 seconds', 20000);
    assert.deepEqual(b.lines, [], 'nothing was learnt about the database');
    const late = await b.page.late();
    assert.deepEqual([late.message, late.code, late.held], ['The database has not yet answered a statement of an earlier check', 'ETIMEDOUT', undefined]);
    assert.equal(await b.page.answers(), false);
    // it was not given up as held, so it is forgotten like a read on a dead connection
    await b.clock.advance(10 * MINUTE - 20000);
    assert.equal(await b.page.late(), null);
});

test('answers() is true only when the question is answered now', async () => {
    const yes = bench({ answers: true });
    assert.equal(await yes.page.answers(), true);
    assert.equal(yes.questions.length, 1);
    const no = bench();
    let said = null;
    no.page.answers().then((value) => { said = value; });
    await no.clock.advance(2999);
    assert.equal(said, null);
    await no.clock.advance(1);
    assert.equal(said, false);
    assert.equal(await no.page.answers(), false, 'known to be silent: false at once');
    no.questions[0].answer(null, [{ 1: 1 }]);
    no.state.answers = true;
    await settle();
    assert.equal(await no.page.answers(), true);
});

test('after a question whose connection was refused, a statement of a round ends with that error and its code', async () => {
    const b = bench();
    const first = b.inRound();
    await b.clock.advance(8000);
    ended(first, 'The database did not answer within 8 seconds', 8000);
    // MySQL is ended: the question that stayed out loses its connection, and the next one is refused
    const refusal = REFUSED();
    b.questions[0].answer(Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }));
    const second = b.inRound();
    await settle();
    b.questions[1].answer(refusal);
    await b.clock.advance(500);
    const got = ended(second, 'connect ECONNREFUSED 127.0.0.1:3306');
    assert.equal(got.code, 'ECONNREFUSED');
    assert.notEqual(got, refusal, 'a copy, not the error of the question itself');
    const third = b.inRound(INSERT);
    await b.clock.advance(500);
    assert.notEqual(ended(third, 'connect ECONNREFUSED 127.0.0.1:3306'), got, 'each statement gets an error of its own');
    assert.equal(b.sent.length, 1, 'neither was sent');
    // late(): a statement of the first round is still out, and the check that asks fails with the refusal too
    const late = await b.page.late();
    assert.deepEqual([late.message, late.code], ['connect ECONNREFUSED 127.0.0.1:3306', 'ECONNREFUSED']);
    // The next question is not refused: it gets no answer. The statement that made it be asked waits for its 3
    // seconds, because a refusal can take a second or two, and then ends as one of a database that does not answer:
    // never with what the question before it found
    await b.clock.advance(3000);
    const fourth = b.inRound();
    await settle();
    assert.equal(b.questions.length, 3);
    await b.clock.advance(500);
    assert.deepEqual(fourth, []);
    await b.clock.advance(2500);
    await settle();
    ended(fourth, 'The database does not answer');
    const fifth = b.inRound();
    await settle();
    ended(fifth, 'The database does not answer');
    assert.equal((await b.page.late()).message, 'The database has not yet answered a statement of an earlier check');
    // a refusal to "localhost" has an empty message and the two tries inside: the first inner message is used
    b.questions[2].answer(Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }));
    const sixth = b.inRound();
    await settle();
    b.questions[3].answer(Object.assign(new Error(''), { code: 'ECONNREFUSED', errors: [new Error('connect ECONNREFUSED ::1:3306'), new Error('connect ECONNREFUSED 127.0.0.1:3306')] }));
    await b.clock.advance(500);
    assert.equal(ended(sixth, 'connect ECONNREFUSED ::1:3306').code, 'ECONNREFUSED');
    // an answer ends it: the statement that made the question be asked is sent after all
    await b.clock.advance(3000);
    const after = b.inRound();
    await settle();
    b.questions[4].answer(null, [{ 1: 1 }]);
    await settle();
    assert.equal(b.sent.length, 2);
    b.sent[1].answer(null, [{ name: 'a' }]);
    assert.equal(after.length, 1);
});

test('a PC that takes 1.5 seconds to refuse a connection: checks a minute apart still end with the refusal, not with a time limit', async () => {
    const b = bench();
    const first = b.inRound();
    await b.clock.advance(8000);
    ended(first, 'The database did not answer within 8 seconds', 8000);
    // MySQL is ended: the question that stayed out loses its connection
    b.questions[0].answer(Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }));
    for (let check = 1; check <= 3; check++) {
        await b.clock.advance(60000);
        const statement = b.inRound();
        await settle();
        assert.equal(b.questions.length, check + 1);
        await b.clock.advance(1500);
        assert.deepEqual(statement, [], `check ${check} waits for the end of its question`);
        b.questions[check].answer(REFUSED());
        await settle();
        assert.equal(ended(statement, 'connect ECONNREFUSED 127.0.0.1:3306').code, 'ECONNREFUSED', `check ${check}`);
    }
    assert.equal(b.sent.length, 1, 'none of them was sent');
});

test('the error of a statement that was given up says that MySQL has got it, and the error of one that was not sent does not', async () => {
    // given up with no answer to the question, then two that are not sent while the database is silent
    const silent = bench();
    const first = silent.inRound(INSERT);
    await silent.clock.advance(8000);
    assert.equal(ended(first, 'The database did not answer within 8 seconds').sent, true);
    const next = silent.inRound(INSERT);
    await silent.clock.advance(500);
    assert.equal('sent' in ended(next, 'The database does not answer'), false);
    assert.equal(silent.sent.length, 1);

    // given up as held, then one that is not sent because the first is still out
    const held = bench({ answers: true });
    const write = held.inRound(INSERT);
    await held.clock.advance(20000);
    assert.equal(endedHeld(write).sent, true);
    const after = held.inRound(INSERT);
    await settle();
    assert.equal('sent' in endedHeld(after), false);
    assert.equal(held.sent.length, 1);

    // an error of MySQL itself is handed on as it came
    const plain = bench({ answers: true });
    const back = plain.inRound(INSERT);
    plain.sent[0].answer(Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' }));
    assert.equal('sent' in back[0][0], false);
});

test('a refusal that the connection of the question reports by itself is kept too, and an error that says nothing about the database is not', async () => {
    // the connection breaks with an error event, not through the answer of the question
    const b = bench();
    const first = b.inRound();
    await b.clock.advance(5000);
    b.questions[0].connection.emit('error', REFUSED());
    await settle();
    ended(first, 'The database did not answer within 5 seconds');
    const next = b.inRound();
    await b.clock.advance(500);
    assert.deepEqual([next[0][0].message, next[0][0].code], ['connect ECONNREFUSED 127.0.0.1:3306', 'ECONNREFUSED']);

    // A question that fails on this side (no free socket) proves nothing. A statement that is still out then counts as
    // before, with the code of a database that does not answer, and the error of this side is not handed on
    const k = bench({ answers: true });
    const write = k.inRound(INSERT);
    await k.clock.advance(20000);
    endedHeld(write);
    k.state.answers = false;
    const asked = k.page.late();
    await settle();
    k.questions[k.questions.length - 1].answer(Object.assign(new Error('connect EMFILE'), { code: 'EMFILE' }));
    const late = await asked;
    assert.deepEqual([late.message, late.code, late.held], ['The database has not yet answered a statement of an earlier check', 'ETIMEDOUT', undefined]);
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
        endedHeld(first);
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
        b.sent[0].answer(null, { affectedRows: 1 });
        assert.equal(await b.page.late(), null, `${how}: only the write of the round counted as out`);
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
    assert.equal(await b.page.late(), null);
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
// the reason held, with the short times of guarded()
function heldUp(back) {
    assert.equal(back.length, 1, 'the statement of the round did not end');
    assert.ok(back[0][0] instanceof Error, 'it ended without an error');
    assert.deepEqual([back[0][0].held, back[0][0].code], [true, undefined]);
    assert.match(back[0][0].message, /^The database answers, but a statement of the monitoring has waited/);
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

test('the real pool: a write of a round that MySQL does not end is given up as held, and only the statements of a round are held back by it', async (t) => {
    const my = await smallMySql(t);
    const { pool, page, inRound } = guarded(t, my, 3);
    heldUp(await inRound('INSERT INTO t VALUES (1) /* STUCK */').wait());
    assert.equal((await page.late()).held, true);
    heldUp(await inRound('INSERT INTO t VALUES (2)').wait());
    heldUp(await inRound('SELECT 5').wait());
    assert.deepEqual(my.asked.filter((sql) => sql !== 'SELECT 1'), ['INSERT INTO t VALUES (1) /* STUCK */'], 'no other statement of a round reached MySQL');
    // outside a round the same write is sent and answered, straight and from a callback of the pool
    const outside = outcome((done) => pool.query('INSERT INTO t VALUES (3)', () => pool.query('INSERT INTO t VALUES (4)', done)));
    assert.deepEqual(rowsOf(await outside.wait()), ['INSERT INTO t VALUES (4)']);
    // MySQL ends the first write: its late answer is dropped, and statements of a round are sent again
    my.finish();
    for (const end = Date.now() + 5000; (await page.late()) !== null; await sleep(10)) assert.ok(Date.now() < end, 'the write is still counted as out');
    assert.deepEqual(rowsOf(await inRound('INSERT INTO t VALUES (6)').wait()), ['INSERT INTO t VALUES (6)']);
});

test('the real pool: every connection in use is told as held, and a MySQL that then freezes as no answer', async (t) => {
    const my = await smallMySql(t);
    const { pool, page, inRound } = guarded(t, my, 2);
    // two statements outside a round take both connections of the pool
    const busy = [1, 2].map((n) => outcome((done) => pool.query(`SELECT ${n} /* STUCK */`, done)));
    while (my.asked.length < 2) await sleep(10);
    const waits = inRound('SELECT 3');
    heldUp(await waits.wait());
    assert.equal(my.asked.includes('SELECT 3'), false, 'it waited for a connection and never reached MySQL');
    assert.equal(await page.answers(), true, 'the question on its own connection is answered');
    assert.equal((await page.late()).held, true);
    // MySQL freezes: the same check now fails with the counted reason
    my.hangs = true;
    const silent = await page.late();
    assert.deepEqual([silent.code, silent.held], ['ETIMEDOUT', undefined]);
    assert.equal(await page.answers(), false);
    my.wake();
    my.finish();
    await Promise.all(busy.map((one) => one.wait()));
    for (const end = Date.now() + 5000; (await page.late()) !== null; await sleep(10)) assert.ok(Date.now() < end, 'the read is still counted as out');
    assert.deepEqual(rowsOf(await inRound('SELECT 4').wait()), ['SELECT 4']);
});

test('db.js: round() and late() use the one guard that guardReads() hands out, and a write outside a round is not limited', async (t) => {
    const my = await smallMySql(t);
    Object.assign(process.env, { DB_HOST: '127.0.0.1', DB_PORT: String(my.options.port), DB_NAME: 'x' });
    const db = require('../../backend/core/db');
    t.after(() => new Promise((resolve) => { db.pool.end(() => resolve()); setTimeout(resolve, 200).unref(); }));
    const page = db.guardReads({ waitMs: 150, stepMs: 50, everyMs: 150, log() {} });
    assert.equal(db.guardReads(), page, 'the server and the monitoring share one guard');
    const stuck = outcome((done) => { db.round(() => new Promise(() => { db.run('INSERT INTO t VALUES (1) /* STUCK */', [], done); })); });
    heldUp(await stuck.wait());
    assert.equal((await stuck.wait())[0][0].sent, true, 'db.run hands the error on with the mark that MySQL had got the write');
    assert.deepEqual(my.asked.filter((sql) => sql !== 'SELECT 1'), ['INSERT INTO t VALUES (1) /* STUCK */'], 'the write of the round had reached MySQL');
    assert.equal(my.asked.length, 5, 'and the guard asked its question after each of the 4 waits');
    assert.equal((await db.late()).held, true);
    assert.equal((await page.late()).message, (await db.late()).message);
    assert.equal(await db.answers(), true, 'answers() asks through the same guard');
    // db.run outside a round waits for the same kind of write for as long as it takes
    const plain = outcome((done) => db.run('INSERT INTO t VALUES (2) /* STUCK */', [], done));
    await sleep(1200);
    assert.deepEqual([...plain], [], 'it is not given up');
    my.finish();
    assert.equal((await plain.wait())[0][0], null);
    for (const end = Date.now() + 5000; (await db.late()) !== null; await sleep(10)) assert.ok(Date.now() < end, 'the write is still counted as out');
});
// <Jun Kai end>
