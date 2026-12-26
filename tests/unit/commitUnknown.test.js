// Owner: Role 3, Jun Kai.
// Unit tests for a commit whose answer never comes (withTransaction in backend/core/db.js) and for the question that finds
// out how it ended (backend/core/commitCheck.js). The real mysql2 driver talks to a small MySQL server made here, which
// breaks the connection at the commit or answers it with an error.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

let atCommit = 'ok';
// what the questions about the row get, one after the other, the last one for ever: seconds since the row was made, 'none'
// (no such row), 'locked', 'breaks', 'silent' (no answer at all) or 'broken' (an error of its own)
let looks = [];
const looked = []; // the questions that came
let asking = [];   // the connections they came on
const AGE = [{ catalog: 'def', schema: '', table: '', orgTable: '', name: 'age', orgName: 'age', characterSet: 63, columnLength: 21, columnType: 8, flags: 0, decimals: 0 }];
function answerLook(connection, sql) {
    looked.push(sql);
    asking.push(connection);
    const look = looks.length > 1 ? looks.shift() : looks[0];
    if (look === 'silent') return undefined;
    if (look === 'breaks') return connection.stream.destroy();
    if (look === 'locked') return connection.writeError({ code: 3572, message: 'Statement aborted because lock(s) could not be acquired immediately and NOWAIT is set.' });
    if (look === 'broken') return connection.writeError({ code: 1146, message: 'no such table' });
    return connection.writeTextResult(look === 'none' ? [] : [{ age: String(look) }], AGE);
}
const open = [];
const server = mysql.createServer();
server.on('connection', (connection) => {
    open.push(connection);
    connection.on('error', () => {});
    connection.serverHandshake({ protocolVersion: 10, serverVersion: '8.4.0', connectionId: open.length, statusFlags: 2, characterSet: 33, capabilityFlags: 0xffffff & ~2048 });
    connection.on('stmt_prepare', () => connection.writeOk()); // the server class of the driver gives SET statements here
    connection.on('query', (sql) => {
        if (/FROM feedback WHERE id/.test(sql)) return answerLook(connection, sql);
        if (/^COMMIT/i.test(sql) && atCommit === 'breaks') return connection.stream.destroy();
        if (/^COMMIT/i.test(sql) && atCommit === 'refused') return connection.writeError({ code: 1180, message: 'Got error 28 during COMMIT' });
        connection.writeOk({ affectedRows: 1, insertId: 7 });
    });
});

let db, traceContext, commitCheck;
test.before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = String(server._server.address().port);
    db = require('../../backend/core/db');
    traceContext = require('../../backend/core/traceContext');
    commitCheck = require('../../backend/core/commitCheck');
    Object.assign(commitCheck.LIMITS, { visitor: { forMs: 300, everyMs: 5, askMs: 60 }, later: { forMs: 1500, everyMs: 5, askMs: 100 } });
});
test.after(async () => {
    await new Promise((resolve) => db.pool.end(resolve));
    open.forEach((connection) => connection.stream.destroy());
    await new Promise((resolve) => server.close(resolve));
});

function save(how, ...answers) {
    atCommit = how;
    looks = answers;
    looked.length = 0;
    const steps = [], from = performance.now();
    let ended = 0;
    return new Promise((resolve) => {
        traceContext.runWith({ mark: (step) => steps.push(step) }, () => db.withTransaction(
            (tx, finish) => tx.run('INSERT INTO feedback VALUES (1)', [], function (error) { finish(error, how === 'other work' ? 1 : { feedbackId: this.lastID }); }),
            (error, saved) => { ended++; resolve({ error, saved, steps, ms: performance.now() - from, ended: () => ended }); }));
    });
}

test('a commit that MySQL confirmed is saved', async () => {
    const { error, saved, steps } = await save('ok');
    assert.equal(error, null);
    assert.deepEqual([saved, steps], [{ feedbackId: 7 }, ['committed']]);
});

test('the connection breaks at the commit and the row is there: saved, like every other save', async () => {
    const { error, saved, steps } = await save('breaks', 0);
    assert.deepEqual([error, saved, steps, looked.length], [null, { feedbackId: 7 }, ['committed'], 1]);
    assert.match(looked[0], /WHERE id = 7 FOR SHARE NOWAIT$/, 'a read that sees the newest state and says when the row is locked');
});

test('the connection breaks at the commit and there is no such row: not saved, and that is known', async () => {
    const { error, saved, steps } = await save('breaks', 'none');
    assert.equal(error.code, 'PROTOCOL_CONNECTION_LOST');
    assert.deepEqual([error.commitUnknown, saved, steps], [undefined, undefined, []]);
});

test('while the row is locked the old transaction is still open: nothing is said before it is over', async () => {
    asking = [];
    const saved = await save('breaks', 'locked', 'locked', 'locked', 0);
    assert.deepEqual([saved.error, saved.steps, looked.length], [null, ['committed'], 4]);
    const lost = await save('breaks', 'locked', 'breaks', 'none');
    assert.deepEqual([lost.error.commitUnknown, lost.steps, looked.length], [undefined, [], 3], 'a second break is only asked again');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(asking.map((connection) => connection.stream.destroyed), Array(7).fill(true), 'no question leaves its connection open');
});

test('one question that MySQL never answers does not use up the time of the others', async () => {
    const { error, saved, ms } = await save('breaks', 'silent', 'silent', 0);
    assert.deepEqual([error, saved, looked.length], [null, { feedbackId: 7 }, 3]);
    assert.ok(ms > 110 && ms < 290, ms + ' ms');
    // and the last question does not go on after the time of the visitor
    const from = performance.now(), silent = () => ({ on() {}, query() {}, stream: { destroy() {} } });
    assert.equal(await commitCheck.find(silent, 7, from, { forMs: 600, everyMs: 5, askMs: 400 }), null);
    assert.ok(performance.now() - from < 760, performance.now() - from + ' ms');
});

test('no answer in time: not known, the visitor waits no longer, and the end is found later', async () => {
    for (const nothing of ['silent', 'locked', 'breaks', 'broken']) {
        const { error, saved, steps, ms, ended } = await save('breaks', nothing);
        assert.equal(error.commitUnknown, true, nothing);
        assert.deepEqual([saved, steps], [undefined, ['commit_unknown']]);
        assert.ok(ms > 250 && ms < 900, `${nothing}: ${ms} ms`);
        assert.ok(!Object.keys(error).includes('later'), 'the route prints the error');
        looks = [nothing === 'locked' ? 'none' : 1];
        assert.equal(await error.later.end, nothing === 'locked' ? 'not-saved' : 'saved');
        assert.deepEqual([error.later.feedbackId, ended()], [7, 1], 'the caller hears one end only');
    }
});

test('a row that is younger than the commit belongs to another visitor who got the same id after a crash', async () => {
    const find = (sentAgoMs, age) => { looks = [age]; return commitCheck.find(connect, 7, performance.now() - sentAgoMs, { forMs: 40, everyMs: 5, askMs: 40 }); };
    const connect = () => mysql.createConnection({ host: '127.0.0.1', port: server._server.address().port });
    assert.deepEqual([await find(10000, 10), await find(10900, 10), await find(10000, 8), await find(10000, 0), await find(200, 0)], ['saved', 'saved', null, null, 'saved']);
    assert.equal(await commitCheck.find(() => { throw new Error('no socket'); }, 7, performance.now(), { forMs: 20, everyMs: 5, askMs: 20 }), null);
});

test('however many are not known, the server has one question open at a time and forgets none', async () => {
    let away = true, open = 0, most = 0;
    const connect = () => {
        most = Math.max(most, ++open);
        return { on() {}, query(sql, params, callback) { if (!away) setImmediate(callback, null, [{ age: 5 }]); }, stream: { destroy() { open--; } } };
    };
    commitCheck.LIMITS.later.askMs = 5;
    const all = Array.from({ length: 30 }, (_, i) => commitCheck.follow(connect, i + 1, performance.now()));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual([most, all.map((commit) => commit.answer)], [1, Array(30).fill(null)]);
    away = false;
    assert.deepEqual(await Promise.all(all.map((commit) => commit.end)), Array(30).fill('saved'));
    assert.deepEqual([most, open], [1, 0]);
    // and each one ends by itself when MySQL never comes back
    away = true;
    commitCheck.LIMITS.later.forMs = 20;
    assert.deepEqual(await Promise.all(all.map((commit, i) => commitCheck.follow(connect, i + 1, performance.now()).end)), Array(30).fill(null));
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.deepEqual([most, open], [1, 0]);
    Object.assign(commitCheck.LIMITS.later, { forMs: 1500, askMs: 100 });
    // and nothing runs on when nobody is left
    const { setTimeout: real } = global, made = [];
    global.setTimeout = (fn, ms, ...more) => { made.push(ms); return real(fn, ms, ...more); };
    await new Promise((resolve) => real(resolve, 40));
    global.setTimeout = real;
    assert.deepEqual(made, []);
});

test('whoever finds the answer first tells it, and nothing changes it after that', async () => {
    const answers = [];
    const connect = () => ({ on() {}, query(sql, params, callback) { answers.push(callback); }, stream: { destroy() {} } });
    Object.assign(commitCheck.LIMITS.later, { everyMs: 1e6, askMs: 3000 });
    const commit = commitCheck.follow(connect, 7, performance.now()), from = performance.now();
    await commit.look();
    assert.ok(answers.pop() && performance.now() - from < 1000, 'a visitor waits for this question, so it has the short limit');
    const slow = commit.look(), quick = commit.look();
    answers[1](null, [{ age: 5 }]);
    await quick;
    assert.deepEqual([commit.answer, await commit.end], ['saved', 'saved']);
    answers[0](new Error('gone'));
    await slow;
    await commit.look();
    assert.deepEqual([commit.answer, answers.length], ['saved', 2], 'a known end is not asked for again');
    Object.assign(commitCheck.LIMITS.later, { everyMs: 5, askMs: 100 });
});

test('other work than a sign off cannot be looked for, and is told at once that it is not known', async () => {
    const breaks = save('other work', 0);
    atCommit = 'breaks';
    const { error, steps, ms } = await breaks;
    assert.deepEqual([error.commitUnknown, error.later, steps, looked.length], [true, null, ['commit_unknown'], 0]);
    assert.ok(ms < 250, `${ms} ms`);
});

test('a commit that MySQL answered with an error is not saved, and that is known', async () => {
    const { error, steps } = await save('refused');
    assert.equal(error.errno, 1180);
    assert.equal(error.commitUnknown, undefined);
    assert.deepEqual(steps, []);
    assert.deepEqual((await save('ok')).steps, ['committed'], 'the next save goes through');
});
// <Jun Kai end>
