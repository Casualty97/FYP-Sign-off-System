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
    return connection.writeTextResult(look === 'none' ? [] : [look === 'here' ? HERE : look], METADATA);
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
    const result = how.gives; // what other work than a sign off hands back, and then the commit breaks
    atCommit = result ? 'breaks' : how;
    looks = answers;
    looked.length = 0;
    const steps = [], from = performance.now();
    let ended = 0;
    return new Promise((resolve) => {
        traceContext.runWith({ mark: (step) => steps.push(step) }, () => db.withTransaction(
            (tx, finish) => tx.run('INSERT INTO feedback VALUES (1)', [], function (error) { finish(error, result || { ...MINE, feedbackId: this.lastID }); }),
            (error, saved) => { ended++; resolve({ error, saved, steps, ms: performance.now() - from, ended: () => ended }); }));
    });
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
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(asking.map((connection) => connection.stream.destroyed), Array(7).fill(true), 'no question leaves its connection open');
});

test('one question that MySQL never answers does not use up the time of the others', async () => {
    const { error, saved, ms } = await save('breaks', 'silent', 'silent', 'here');
    assert.deepEqual([error, saved, looked.length], [null, MINE, 3]);
    assert.ok(ms > 110 && ms < 290, ms + ' ms');
    // and the last question does not go on after the time of the visitor
    const from = performance.now(), silent = () => ({ on() {}, query() {}, stream: { destroy() {} } });
    assert.equal(await commitCheck.find(silent, MINE, { forMs: 600, everyMs: 5, askMs: 400 }), null);
    assert.ok(performance.now() - from < 760, performance.now() - from + ' ms');
});

test('no answer in time: not known, the visitor waits no longer, and the end is found later', async (t) => {
    const said = [];
    t.mock.method(console, 'error', (...words) => { if (/refuses the question/.test(words[0])) said.push(words.join(' ')); });
    for (const nothing of ['silent', 'locked', 'breaks', 'broken']) {
        const { error, saved, steps, ms, ended } = await save('breaks', nothing);
        assert.equal(error.commitUnknown, true, nothing);
        assert.deepEqual([saved, steps], [undefined, ['commit_unknown']]);
        assert.ok(ms > 250 && ms < 900, `${nothing}: ${ms} ms`);
        assert.ok(!Object.keys(error).includes('later'), 'the route prints the error');
        assert.deepEqual(said, nothing === 'broken' ? ['MySQL refuses the question whether a sign off was saved: no such table'] : [], 'an error that asking again does not cure is said once');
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

test('however many are not known, the server has one question open at a time and forgets none', async () => {
    let away = true, open = 0, most = 0;
    const connect = () => {
        most = Math.max(most, ++open);
        return { on() {}, query(sql, [id], callback) { if (!away) setImmediate(callback, null, [{ metadata: `{"saveId":"m-${id}"}` }]); }, stream: { destroy() { open--; } } };
    };
    commitCheck.LIMITS.later.askMs = 5;
    const all = Array.from({ length: 30 }, (_, i) => commitCheck.follow(connect, { feedbackId: i + 1, saveId: 'm-' + (i + 1) }));
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual([most, all.map((commit) => commit.answer)], [1, Array(30).fill(null)]);
    away = false;
    assert.deepEqual(await Promise.all(all.map((commit) => commit.end)), Array(30).fill('saved'));
    assert.deepEqual([most, open], [1, 0]);
    // and each one ends by itself when MySQL never comes back
    away = true;
    commitCheck.LIMITS.later.forMs = 20;
    assert.deepEqual(await Promise.all(all.map((commit, i) => commitCheck.follow(connect, { feedbackId: i + 1, saveId: 'm-' + (i + 1) }).end)), Array(30).fill(null));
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

test('whoever finds the answer first tells it, and a later question without an answer does not take it away', async () => {
    const answers = [];
    const connect = () => ({ on() {}, query(sql, params, callback) { answers.push(callback); }, stream: { destroy() {} } });
    Object.assign(commitCheck.LIMITS.later, { everyMs: 1e6, askMs: 3000 });
    const commit = commitCheck.follow(connect, MINE), from = performance.now();
    await commit.look();
    assert.ok(answers.pop() && performance.now() - from < 1000, 'a visitor waits for this question, so it has the short limit');
    const slow = commit.look(), quick = commit.look();
    answers[1](null, [HERE]);
    await quick;
    assert.deepEqual([commit.answer, await commit.end], ['saved', 'saved']);
    answers[0](new Error('gone'));
    await slow;
    assert.equal(commit.answer, 'saved');
    const deleted = commit.look();
    answers[2](null, []);
    await deleted;
    assert.deepEqual([commit.answer, await commit.end], ['not-saved', 'saved'], 'staff deleted the row after it was found');
    Object.assign(commitCheck.LIMITS.later, { everyMs: 5, askMs: 100 });
});

test('other work than a sign off cannot be looked for, and is told at once that it is not known', async () => {
    for (const gives of [1, { feedbackId: 7 }]) { // without its saveId a row cannot be told from the row of somebody else
        const { error, steps, ms } = await save({ gives }, 'here');
        assert.deepEqual([error.commitUnknown, error.later, steps, looked.length], [true, null, ['commit_unknown'], 0]);
        assert.ok(ms < 250, `${ms} ms`);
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
