// Owner: Role 3, Jun Kai.
// Unit tests for a commit whose answer never comes (withTransaction in backend/core/db.js). The real mysql2 driver talks to
// a small MySQL server made here, which breaks the connection at the commit or answers it with an error.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const mysql = require('mysql2');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

let atCommit = 'ok';
const open = [];
const server = mysql.createServer();
server.on('connection', (connection) => {
    open.push(connection);
    connection.on('error', () => {});
    connection.serverHandshake({ protocolVersion: 10, serverVersion: '8.4.0', connectionId: open.length, statusFlags: 2, characterSet: 33, capabilityFlags: 0xffffff & ~2048 });
    connection.on('stmt_prepare', () => connection.writeOk()); // the server class of the driver gives SET statements here
    connection.on('query', (sql) => {
        if (/^COMMIT/i.test(sql) && atCommit === 'breaks') return connection.stream.destroy();
        if (/^COMMIT/i.test(sql) && atCommit === 'refused') return connection.writeError({ code: 1180, message: 'Got error 28 during COMMIT' });
        connection.writeOk({ affectedRows: 1, insertId: 7 });
    });
});

let db, traceContext;
test.before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    process.env.DB_HOST = '127.0.0.1';
    process.env.DB_PORT = String(server._server.address().port);
    db = require('../../backend/core/db');
    traceContext = require('../../backend/core/traceContext');
});
test.after(async () => {
    await new Promise((resolve) => db.pool.end(resolve));
    open.forEach((connection) => connection.stream.destroy());
    await new Promise((resolve) => server.close(resolve));
});

function save(how) {
    atCommit = how;
    const steps = [];
    return new Promise((resolve) => {
        traceContext.runWith({ mark: (step) => steps.push(step) }, () => db.withTransaction(
            (tx, finish) => tx.run('INSERT INTO feedback VALUES (1)', [], function (error) { finish(error, { feedbackId: this.lastID }); }),
            (error, saved) => resolve({ error, saved, steps })));
    });
}

test('a commit that MySQL confirmed is saved', async () => {
    const { error, saved, steps } = await save('ok');
    assert.equal(error, null);
    assert.deepEqual([saved, steps], [{ feedbackId: 7 }, ['committed']]);
});

test('a connection that breaks before the commit is answered: not known', async () => {
    const { error, saved, steps } = await save('breaks');
    assert.equal(error.code, 'PROTOCOL_CONNECTION_LOST');
    assert.equal(error.commitUnknown, true);
    assert.deepEqual([saved, steps], [undefined, ['commit_unknown']]);
});

test('a commit that MySQL answered with an error is not saved, and that is known', async () => {
    const { error, steps } = await save('refused');
    assert.equal(error.errno, 1180);
    assert.equal(error.commitUnknown, undefined);
    assert.deepEqual(steps, []);
    assert.deepEqual((await save('ok')).steps, ['committed'], 'the next save goes through');
});
// <Jun Kai end>
