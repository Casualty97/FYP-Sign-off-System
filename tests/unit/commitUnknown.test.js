// Owner: Role 3, Jun Kai.
// Unit tests for a commit whose answer never comes (withTransaction in backend/core/db.js) and for the question that finds
// out how it ended (backend/core/commitCheck.js). The real mysql2 driver talks to a small MySQL server made here, which
// breaks the connection at the commit or answers it with an error.
// Run: npm run test:unit
// <Jun Kai start>
const { it, before, beforeEach, after } = require('node:test');
const test = (name, work) => it(name, { timeout: 120000 }, work); // a wait without an end fails instead of going on
const assert = require('node:assert/strict');
const mysql = require('mysql2');

for (const name of ['log', 'warn', 'debug']) console[name] = () => {};
const said = []; // what the check told since the start, because it tells each error once
console.error = (...words) => { if (/refuses the question/.test(words[0])) said.push(words.join(' ')); };

let atCommit = 'ok';
// what the questions about the row get, one after the other, the last one for ever: a row ('here', or one with other
// metadata), 'none' (no such row), 'locked', 'breaks', 'silent' (no answer at all) or 'broken' (an error of its own)
let looks = [];
const looked = []; // the questions that came
let asking = [];   // the connections they came on
const MINE = { feedbackId: 7, saveId: 'm-7' };
const HERE = { metadata: '{"saveId":"m-7","device":"tablet"}' };
const METADATA = [{ catalog: 'def', schema: '', table: '', orgTable: '', name: 'metadata', orgName: 'metadata', characterSet: 33, columnLength: 65535, columnType: 253, flags: 0, decimals: 0 }];
function answerLook(connection, sql) {
    looked.push(sql);
    asking.push(connection);
    const look = looks.length > 1 ? looks.shift() : looks[0];
    if (look === 'silent') return undefined;
    if (look === 'breaks') return connection.stream.destroy();
    if (look === 'locked') return connection.writeError({ code: 3572, message: 'Statement aborted because lock(s) could not be acquired immediately and NOWAIT is set.' });
    if (look === 'broken') return connection.writeError({ code: 1146, message: 'no such table' });
    if (look === 'full') return connection.writeError({ code: 1040, message: 'Too many connections' });
    return connection.writeTextResult(look === 'none' ? [] : [look === 'here' ? HERE : look], METADATA);
}
const open = [];
const muted = []; // connections that sent a COMMIT and got no answer
const server = mysql.createServer();
server.on('connection', (connection) => {
    open.push(connection);
    connection.on('error', () => {});
    connection.serverHandshake({ protocolVersion: 10, serverVersion: '8.4.0', connectionId: open.length, statusFlags: 2, characterSet: 33, capabilityFlags: 0xffffff & ~2048 });
    connection.on('stmt_prepare', () => connection.writeOk()); // the server class of the driver gives SET statements here
    connection.on('query', (sql) => {
        if (/FROM feedback WHERE id/.test(sql)) return answerLook(connection, sql);
        if (/PROCESSLIST/.test(sql)) return connection.writeTextResult([], METADATA); // MySQL is not busy with a closed connection
        if (/^COMMIT/i.test(sql) && atCommit === 'breaks') return connection.stream.destroy();
        // a MySQL that is killed resets its connections, and the driver calls back before it knows that the connection is gone
        if (atCommit === `reset at ${sql.split(' ')[0]}`) return connection.stream.resetAndDestroy();
        if (/^INSERT/i.test(sql) && atCommit === 'reset at ROLLBACK') return connection.writeError({ code: 1406, message: 'Data too long' });
        if (/^COMMIT/i.test(sql) && atCommit === 'silent') return muted.push(connection);
        if (/^COMMIT/i.test(sql) && atCommit === 'busy') { // the answer is on its way, and then the server of the kiosk is busy
            connection.writeOk();
            for (const until = performance.now() + 3 * answerLimit.LIMITS.commitMs; performance.now() < until;);
            return undefined;
        }
        if (/^SELECT 'who'/.test(sql)) return connection.writeTextResult([{ metadata: String(open.indexOf(connection)) }], METADATA);
        if (/^COMMIT/i.test(sql) && atCommit === 'refused') return connection.writeError({ code: 1180, message: 'Got error 28 during COMMIT' });
        connection.writeOk({ affectedRows: 1, insertId: 7 });
    });
});

// Long enough for any computer: what these tests expect never depends on how fast an answer comes. The two that need the end
// of the time set it themselves, and the times of the kiosk itself are tested with a clock of its own (standingClock)
const PATIENT = { visitor: { forMs: 60000, everyMs: 5, askMs: 60000 }, later: { forMs: 60000, everyMs: 5, askMs: 100 } };
let db, traceContext, commitCheck, answerLimit, KIOSK, KIOSK_ANSWERS;
before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = String(server._server.address().port);
    db = require('../../backend/core/db');
    traceContext = require('../../backend/core/traceContext');
    commitCheck = require('../../backend/core/commitCheck');
    KIOSK = structuredClone(commitCheck.LIMITS);
    answerLimit = require('../../backend/core/answerLimit');
    KIOSK_ANSWERS = { ...answerLimit.LIMITS };
});
beforeEach(() => {
    Object.assign(commitCheck.LIMITS, structuredClone(PATIENT));
    Object.assign(answerLimit.LIMITS, { commitMs: 60000, otherCommitMs: 61000, answerMs: 62000 }); // a test that needs the end of the time sets it
});
after(async () => {
    await new Promise((resolve) => db.pool.end(resolve));
    open.forEach((connection) => connection.stream.destroy());
    await new Promise((resolve) => server.close(resolve));
});

function save(how, ...answers) {
    const result = how.gives; // what other work than a sign off hands back, and then the commit breaks (or how.at)
    atCommit = result ? how.at || 'breaks' : how;
    looks = answers;
    looked.length = 0;
    const steps = [];
    let ended = 0;
    return new Promise((resolve) => {
        traceContext.runWith({ mark: (step) => steps.push(step) }, () => db.withTransaction(
            (tx, finish) => tx.run('INSERT INTO feedback VALUES (1)', [], function (error) { finish(error, result || { ...MINE, feedbackId: this.lastID }); }),
            (error, saved) => { ended++; resolve({ error, saved, steps, ended: () => ended }); }));
    });
}

// A clock that stands still while the code works and jumps to the next timer when all of it waits, so a time is exact on any
// computer. An answer has to come at once, inside query(). Gives run(promise): the end of the promise
function standingClock(t) {
    let now = 0;
    const timers = new Set();
    t.mock.method(performance, 'now', () => now);
    t.mock.method(global, 'clearTimeout', (timer) => { timers.delete(timer); });
    t.mock.method(global, 'setTimeout', (work, ms, ...rest) => {
        const timer = { at: now + ms, work: () => work(...rest), unref() {} };
        timers.add(timer);
        return timer;
    });
    return async (promise) => {
        for (let over = false; ;) {
            promise.then(() => { over = true; });
            for (let turn = 0; turn < 5; turn++) await new Promise(setImmediate);
            if (over) return promise;
            const next = [...timers].reduce((a, b) => (b.at < a.at ? b : a));
            timers.delete(next);
            now = next.at;
            assert.ok(now < 24 * 60 * 60 * 1000, 'it still waits after a day');
            next.work();
        }
    };
}

test('a commit that MySQL confirmed is saved', async () => {
    const { error, saved, steps } = await save('ok');
    assert.equal(error, null);
    assert.deepEqual([saved, steps], [MINE, ['committed']]);
});

test('the connection breaks at the commit and the row is there: saved, like every other save', async () => {
    const { error, saved, steps } = await save('breaks', 'here');
    assert.deepEqual([error, saved, steps, looked.length], [null, MINE, ['committed'], 1]);
    assert.match(looked[0], /WHERE id = 7 FOR SHARE NOWAIT$/, 'a read that sees the newest state and says when the row is locked');
});

test('the connection breaks at the commit and there is no such row: not saved, and that is known', async () => {
    const { error, saved, steps } = await save('breaks', 'none');
    assert.equal(error.code, 'PROTOCOL_CONNECTION_LOST');
    assert.deepEqual([error.commitUnknown, saved, steps], [undefined, undefined, []]);
});

test('while the row is locked the old transaction is still open: nothing is said before it is over', async () => {
    asking = [];
    const saved = await save('breaks', 'locked', 'locked', 'locked', 'here');
    assert.deepEqual([saved.error, saved.steps, looked.length], [null, ['committed'], 4]);
    const lost = await save('breaks', 'locked', 'breaks', 'none');
    assert.deepEqual([lost.error.commitUnknown, lost.steps, looked.length], [undefined, [], 3], 'a second break is only asked again');
    assert.equal(asking.length, 7);
    await Promise.all(asking.map(({ stream }) => stream.destroyed || new Promise((resolve) => { stream.once('close', resolve); }))); // no question leaves its connection open
});

test('the visitor waits 5 s at most: two questions without an answer are given up, and the third one still finds out', async (t) => {
    const run = standingClock(t), every = (ms, n) => Array.from({ length: n }, (_, i) => i * ms);
    for (const [looks, answer, askedAt, end] of [
        [['here'], 'saved', [0], 0],
        [['locked', 'locked', 'here'], 'saved', [0, 250, 500], 500],
        [['silent', 'silent', 'here'], 'saved', [0, 2250, 4500], 4500],
        [['silent'], null, [0, 2250, 4500], 5000],
        [['locked'], null, every(250, 20), 4750]
    ]) {
        const from = performance.now(), asked = [];
        const connect = () => ({ on() {}, stream: { destroy() {} }, query(sql, params, callback) {
            const look = looks[Math.min(asked.length, looks.length - 1)];
            asked.push(performance.now() - from);
            if (look === 'here') callback(null, [HERE]);
            if (look === 'locked') callback(Object.assign(new Error('locked'), { errno: 3572, sqlState: 'HY000' }));
        } });
        assert.equal(await run(commitCheck.find(connect, MINE, KIOSK.visitor)), answer);
        assert.deepEqual([asked, performance.now() - from], [askedAt, end], looks.join(' '));
    }
});

test('a question that MySQL never answers is given up and asked again', async () => {
    commitCheck.LIMITS.visitor.askMs = 60;
    const { error, saved } = await save('breaks', 'silent', 'silent', 'here');
    assert.deepEqual([error, saved], [null, MINE]);
    assert.ok(looked.length >= 3, looked.length + ' questions'); // more when this computer took over 60 ms for an answer
});

test('a COMMIT that MySQL takes and never answers: the connection is closed after the limit and the server asks how it ended', async () => {
    answerLimit.LIMITS.commitMs = 60;
    for (const [look, wanted] of [['here', [null, MINE, ['committed']]], ['none', ['ETIMEDOUT', undefined, []]]]) {
        muted.length = 0;
        const { error, saved, steps, ended } = await save('silent', look);
        assert.deepEqual([error && error.code, saved, steps, looked.length, muted.length], [...wanted, 1, 1], look);
        assert.equal(error?.commitUnknown, undefined, 'it is known');
        if (!muted[0].stream.destroyed) await new Promise((resolve) => { muted[0].stream.once('close', resolve); });
        assert.equal(ended(), 1);
    }
    Object.assign(commitCheck.LIMITS.visitor, { forMs: 100, askMs: 60 });
    const { error, steps } = await save('silent', 'locked');
    assert.deepEqual([error.commitUnknown, error.message, steps], [true, 'MySQL gave no answer within 0.06 seconds', ['commit_unknown']]);
    looks = ['here'];
    assert.equal(await error.later.end, 'saved');
    assert.deepEqual((await save('ok')).steps, ['committed'], 'the next save goes through');
});

test('no answer in time: not known, and the end is found later', async () => {
    const refused = (why) => 'MySQL refuses the question whether a sign off was saved: ' + why;
    Object.assign(commitCheck.LIMITS.visitor, { forMs: 300, askMs: 60 });
    for (const nothing of ['silent', 'locked', 'breaks', 'full', 'broken']) {
        const { error, saved, steps, ended } = await save('breaks', nothing);
        assert.equal(error.commitUnknown, true, nothing);
        assert.deepEqual([saved, steps], [undefined, ['commit_unknown']]);
        assert.ok(!Object.keys(error).includes('later'), 'the route prints the error');
        assert.deepEqual(said, { full: [refused('Too many connections')], broken: [refused('Too many connections'), refused('no such table')] }[nothing] || [], 'each error once, and one that passes does not hide the next one');
        looks = [nothing === 'locked' ? 'none' : 'here'];
        assert.equal(await error.later.end, nothing === 'locked' ? 'not-saved' : 'saved');
        assert.deepEqual([error.later.feedbackId, ended()], [7, 1], 'the caller hears one end only');
    }
});

test('a row with another mark belongs to another visitor who got the same id after a crash: this one is not saved', async () => {
    for (const metadata of ['{"saveId":"m-8"}', '{"pledge":"m-7"}', '{"saveId":"undefined"}', null]) {
        const { error, saved } = await save('breaks', { metadata });
        assert.deepEqual([error.commitUnknown, saved, looked.length], [undefined, undefined, 1], metadata);
    }
    assert.equal(await commitCheck.find(() => { throw new Error('no socket'); }, MINE, { forMs: 20, everyMs: 5, askMs: 20 }), null);
});

test('however many are not known, the server has one question open at a time and forgets none', async (t) => {
    const run = standingClock(t), wait = (ms) => run(new Promise((resolve) => { setTimeout(resolve, ms); }));
    commitCheck.LIMITS.later = { ...KIOSK.later };
    let away = true, open = 0, most = 0;
    const connect = () => {
        most = Math.max(most, ++open);
        return { on() {}, query(sql, [id], callback) { if (!away) callback(null, [{ metadata: `{"saveId":"m-${id}"}` }]); }, stream: { destroy() { open--; } } };
    };
    let ended = 0;
    const thirty = () => Array.from({ length: 30 }, async (_, i) => {
        const answer = await commitCheck.follow(connect, { feedbackId: i + 1, saveId: 'm-' + (i + 1) }).end;
        ended++;
        return answer;
    });
    const all = Promise.all(thirty());
    await wait(10 * 60 * 1000);
    assert.deepEqual([most, ended], [1, 0]);
    away = false;
    assert.deepEqual(await run(all), Array(30).fill('saved'));
    assert.deepEqual([most, open], [1, 0]);
    // and each one ends by itself when MySQL never comes back: at its first question after 15 minutes, and one round of
    // 30 questions without an answer takes 5 minutes and 2 seconds
    away = true;
    const from = performance.now();
    assert.deepEqual(await run(Promise.all(thirty())), Array(30).fill(null));
    const minutes = (performance.now() - from) / 60000;
    assert.ok(minutes >= 15 && minutes < 20.1, minutes + ' minutes');
    assert.deepEqual([most, open], [1, 0]);
    // and nothing runs on when nobody is left
    const made = setTimeout.mock.callCount();
    await wait(60 * 60 * 1000);
    assert.equal(setTimeout.mock.callCount(), made + 1, 'only the timer of this wait');
});

test('whoever finds the answer first tells it, and each question gives its own answer', async (t) => {
    const answers = [], run = standingClock(t);
    const connect = () => ({ on() {}, query(sql, params, callback) { answers.push(callback); }, stream: { destroy() {} } });
    Object.assign(commitCheck.LIMITS, structuredClone(KIOSK), { later: { ...KIOSK.later, everyMs: 1e6 } });
    const commit = commitCheck.follow(connect, MINE);
    assert.equal(await run(commit.look()), null);
    assert.deepEqual([performance.now(), answers.length], [5000, 1], 'a visitor waits 5 s at most, and one question may take all of it');
    const slow = commit.look(), quick = commit.look();
    answers[2](null, [HERE]);
    assert.deepEqual([await quick, await commit.end], ['saved', 'saved']);
    answers[1](new Error('gone'));
    const deleted = commit.look();
    answers[3](null, []);
    assert.deepEqual([await deleted, await commit.end], ['not-saved', 'saved'], 'staff deleted the row after it was found');
    await run(new Promise((resolve) => { setTimeout(resolve, 250); }));
    assert.equal(answers.length, 5, 'the question that broke off is asked again');
    answers[4](null, []);
    assert.equal(await run(slow), 'not-saved', 'an older answer does not take its place');
});

test('MySQL answers, but every packet of a new connection comes 1 s late: the first try is not known in time, and the next tap finds out', async (t) => {
    const run = standingClock(t);
    for (const [found, answer] of [[[HERE], 'saved'], [[], 'not-saved']]) {
        // a new connection needs three packets of MySQL one after the other: the greeting, the login and the answer
        let open = 0;
        const connect = () => {
            let there = true;
            open++;
            return { on() {}, query(sql, params, callback) { setTimeout(() => { if (there) callback(null, found); }, 3 * 1000); }, stream: { destroy() { there = false; open--; } } };
        };
        Object.assign(commitCheck.LIMITS, structuredClone(KIOSK), { later: { ...KIOSK.later, everyMs: 1e6 } });
        const from = performance.now();
        assert.equal(await run(commitCheck.find(connect, MINE)), null);
        const told = performance.now();
        assert.equal(await run(commitCheck.follow(connect, MINE).look()), answer);
        assert.deepEqual([told - from, performance.now() - told, open], [5000, 3000, 0]);
    }
});

test('an answer that has arrived counts, however busy the server was when the time was over', async () => {
    answerLimit.LIMITS.commitMs = 100;
    const { error, saved, steps } = await save('busy', 'none'); // asked for by mistake it would be told as not saved
    assert.deepEqual([error, saved, steps, looked.length], [null, MINE, ['committed'], 0]);
});

test('the limits of the kiosk: 5 s for a sign off, 60 s for other work, and none ends early or while something still comes in', async (t) => {
    assert.deepEqual(KIOSK_ANSWERS, { commitMs: 5000, otherCommitMs: 60000, answerMs: 10000, gateMs: 5000 });
    const run = standingClock(t), wait = (ms) => run(new Promise((resolve) => { setTimeout(resolve, ms); }));
    let closed = null;
    const stream = { bytesRead: 10, destroy(error) { closed = [performance.now(), error.message, error.code]; } };
    answerLimit.closeAfter({ stream }, 5000, () => {});
    await wait(4999);
    assert.equal(closed, null);
    await wait(1);
    assert.deepEqual(closed, [5000, 'MySQL gave no answer within 5 seconds', 'ETIMEDOUT']);
    closed = null;
    answerLimit.closeAfter({ stream }, 5000, () => {});
    await wait(3000);
    stream.bytesRead += 1; // a part of an answer
    await wait(4900);
    assert.equal(closed, null);
    await wait(100);
    assert.equal(closed[0], 13000, '5 s after the last thing that came in');
    closed = null;
    let told = null;
    answerLimit.closeAfter({ stream }, 5000, (...answer) => { told = answer; })(null, 'rows');
    await wait(60000);
    assert.deepEqual([closed, told], [null, [null, 'rows']], 'an answer ends the clock');
});

test('a connection that was closed or broke is not handed to the next one that waits for a free one', async () => {
    const ask = () => new Promise((resolve) => { db.pool.query("SELECT 'who'", [], (error, rows) => resolve(error ? error.message : rows[0].metadata)); });
    answerLimit.LIMITS.commitMs = 60;
    for (const [how, ends] of [['silent'], ['breaks'], ['reset at COMMIT'], ['reset at START', 'ECONNRESET'], ['reset at ROLLBACK', 'ER_DATA_TOO_LONG']]) {
        const taken = await Promise.all(Array.from({ length: 9 }, () => new Promise((resolve) => { db.pool.getConnection((error, connection) => resolve(connection)); })));
        const saving = save(how, 'here');
        const waiting = ask();
        assert.equal((await saving).error?.code, ends, how);
        assert.match(await waiting, /^[0-9]+$/, how);
        for (const connection of taken) connection.release();
    }
});

test('other work whose COMMIT gets no answer ends too, and is not known', async () => {
    Object.assign(answerLimit.LIMITS, { commitMs: 60000, otherCommitMs: 60 });
    const { error, steps } = await save({ gives: { count: 3 }, at: 'silent' }, 'here');
    assert.deepEqual([error.commitUnknown, error.later, steps, looked.length], [true, null, ['commit_unknown'], 0]);
});

test('other work than a sign off cannot be looked for, and is told at once that it is not known', async (t) => {
    await save('ok'); // the test before this one had a silence, so this one asks MySQL what hangs
    const waits = t.mock.method(global, 'setTimeout').mock;
    for (const gives of [1, { feedbackId: 7 }]) { // without its saveId a row cannot be told from the row of somebody else
        const { error, steps } = await save({ gives }, 'here');
        assert.deepEqual([error.commitUnknown, error.later, steps, looked.length], [true, null, ['commit_unknown'], 0]);
        assert.deepEqual(waits.calls.map((call) => call.arguments[1]), [6200, 6200, 6100, 6100], 'the first step for the connection, BEGIN, COMMIT and ROLLBACK, and none for a look');
        waits.resetCalls();
    }
});

test('a commit that MySQL answered with an error is not saved, and that is known', async () => {
    const { error, steps } = await save('refused');
    assert.equal(error.errno, 1180);
    assert.equal(error.commitUnknown, undefined);
    assert.deepEqual(steps, []);
    assert.deepEqual((await save('ok')).steps, ['committed'], 'the next save goes through');
});
// <Jun Kai end>
