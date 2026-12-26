// Owner: Role 3, Jun Kai.
// Unit tests for the look at the default admin password (backend/core/defaultPassword.js) and its line on the System
// Health page. The schema file, the account and the passwords are made up here, and the database is a stand in with one
// account. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const bcrypt = require('bcrypt');
const express = require('express');

const REAL_ROOT = path.join(__dirname, '..', '..');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-default-password-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
const paths = require('../../backend/core/paths');
paths.ROOT = HOME;
paths.dataFile = (name) => path.join(HOME, name);
fs.mkdirSync(path.join(HOME, 'database'));

const PUBLIC = 'words of the made up file';
const OTHER = 'words nobody else knows';
const hashOf = (text) => bcrypt.hashSync(text, 4);
const SCHEMA = path.join(HOME, 'database', 'schema.sql');
const schemaWith = (value) => fs.writeFileSync(SCHEMA, `CREATE TABLE admin_users (id INT);\r\nINSERT INTO admin_users (username, full_name, password_hash, role)\r\nVALUES ('root_made_up', 'A, (B)', '${value}', 'system_admin');\r\n`);

const standIn = (name, exports) => {
    const file = require.resolve(name);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
let account; // the one row of admin_users
let statements = [];
let answers = 'normal'; // or 'an error', or 'nothing'
const held = []; // the questions that got nothing
const db = {
    // a condition that is missing in the statement is not applied, as in MySQL
    get(sql, params, callback) {
        statements.push(`${sql} ${JSON.stringify(params)}`);
        if (answers === 'nothing') { held.push(callback); return; }
        if (answers === 'an error') { setImmediate(() => callback(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }))); return; }
        let row = account && account.username.toLowerCase() === String(params[0]).toLowerCase() ? { ...account } : undefined;
        if (row && /is_active = 1/.test(sql) && !row.is_active) row = undefined;
        if (row && /\(is_deleted = 0 OR is_deleted IS NULL\)/.test(sql) && row.is_deleted) row = undefined;
        setImmediate(() => callback(null, row));
    },
    run(sql, params, callback) { statements.push(sql); if (callback) setImmediate(() => callback(null)); },
    all(sql, params, callback) { statements.push(sql); setImmediate(() => callback(null, [])); }
};
standIn('../../backend/core/db', db);
let databaseCard;
standIn('../../backend/features/health/checks', { runAll: async () => ({ checkedAt: '2026-12-23T10:00:00.000Z', checks: [{ key: 'kiosk', status: 'ok' }, databaseCard] }) });

const said = []; // every console line as [level, text]
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = (...parts) => said.push([level, parts.join(' ')]);

const auth = require('../../backend/core/auth');
const compare = auth.verifyPassword;
let compares = []; // the promise of each comparison
auth.verifyPassword = (...args) => { const result = compare(...args); compares.push(result); return result; };
const defaultPassword = require('../../backend/core/defaultPassword');

const settle = async () => { await Promise.all(compares); await new Promise(setImmediate); };
async function until(done) { while (!done()) await new Promise(setImmediate); }
const card = (more = {}) => ({ key: 'database', status: 'ok', summary: 'MySQL answered in 2 ms', detail: { database: 'made_up', ...more } });
const hint = async () => (await defaultPassword.withLine([{ key: 'kiosk', status: 'ok' }, card()]))[1].detail.warnings?.join(' ');
const LINE = /^The account root_made_up still has its default password, which everyone can read in the public code\./;

test.beforeEach(() => {
    schemaWith(PUBLIC);
    account = { id: 1, username: 'root_made_up', password_hash: hashOf(PUBLIC), role: 'system_admin', is_active: 1, is_deleted: null };
    answers = 'normal';
    statements = [];
    said.length = 0;
    compares = [];
});

test('a file with several accounts, quotes, brackets and another order of the columns is read as MySQL reads it', () => {
    const { accountsIn } = defaultPassword;
    const insert = (columns, rows) => `-- a comment, it's fine\nINSERT INTO admin_users (${columns})\nVALUES ${rows};\nINSERT INTO other (username, password_hash) VALUES ('x', 'y');`;
    assert.deepEqual(accountsIn(insert('username, full_name, password_hash, role', "('a', 'b', 'c', 'd')")), [{ username: 'a', password: 'c' }]);
    assert.deepEqual(accountsIn(insert('`password_hash`, role,\n `username`', "('it''s; (one), two', NULL, 'a'),\n ('back\\'slash', 1, 'b')")), [
        { username: 'a', password: "it's; (one), two" }, { username: 'b', password: "back'slash" }
    ]);
    // a row that does not fit its columns, or that ends in the middle, names nobody
    for (const rows of ["('a', 'c')", "('a', 'b', 'c', 'd', 'e')", "('a', 'b', 'c', 'd", "('a', 'b', NULL, 'd')", "('', 'b', 'c', 'd')"]) {
        assert.deepEqual(accountsIn(insert('username, full_name, password_hash, role', rows)), [], rows);
    }
    assert.deepEqual(accountsIn("INSERT INTO admin_users (name, value) VALUES ('a', 'b');"), []);
    assert.deepEqual(accountsIn(''), []);
});

test('the real database/schema.sql still has the form this look can read', () => {
    // only yes or no with fixed messages: a compared value would be printed when the test fails
    const found = defaultPassword.accountsIn(fs.readFileSync(path.join(REAL_ROOT, 'database', 'schema.sql'), 'utf8'));
    assert.ok(found.length === 1, 'the file names one account');
    assert.ok(/^[a-z_]+$/.test(found[0].username), 'its name has the form of an account name');
    assert.ok(found[0].password.length >= 8 && found[0].password !== found[0].username, 'its password is another value');
});

test('while the default password opens the account, the database card says so and what to do', async () => {
    assert.equal(await hint(), undefined, 'nothing is said before the first look is done');
    await settle();
    const text = await hint();
    assert.match(text, LINE);
    assert.match(text, /To change it, sign in as root_made_up, open the Users page, press Edit my account and set a new password\.$/);
    const checks = await defaultPassword.withLine([{ key: 'kiosk', status: 'ok' }, card({ warnings: ['ENCRYPTION_KEY is not set.'] })]);
    assert.match(checks[1].detail.warnings.join(' '), /^ENCRYPTION_KEY is not set\. The account root_made_up /, 'a warning that is there stays');
    assert.deepEqual({ ...checks[1], detail: { database: checks[1].detail.database } }, card(), 'the status, the summary and the rest stay the same');
    assert.deepEqual(checks[0], { key: 'kiosk', status: 'ok' });
});

test('it says so exactly while the sign in itself accepts that password', async () => {
    const signsIn = () => new Promise((resolve) => auth.loginUser('root_made_up', PUBLIC, (error, user) => resolve(!error && !!user)));
    const cases = {
        'the default password': [{}, true],
        'a new database that still holds it as plain text': [{ password_hash: PUBLIC }, true],
        'another password': [{ password_hash: hashOf(OTHER) }, false],
        'another password as plain text': [{ password_hash: OTHER }, false],
        'the account is switched off': [{ is_active: 0 }, false],
        'the account is in Deleted Users': [{ is_deleted: 1 }, false],
        'the account has another name': [{ username: 'someone_else' }, false],
        'no value': [{ password_hash: '' }, false]
    };
    for (const [name, [change, expected]] of Object.entries(cases)) {
        account = { ...account, username: 'root_made_up', password_hash: hashOf(PUBLIC), is_active: 1, is_deleted: null, ...change };
        await hint();
        await settle();
        assert.equal(LINE.test(await hint()), expected, name);
        assert.equal(await signsIn(), expected, `${name}: the sign in`);
    }
});

test('a file that holds a bcrypt value does not say that this value is a password', async () => {
    const value = hashOf(OTHER);
    schemaWith(value);
    account.password_hash = value;
    await hint();
    await settle();
    assert.equal(await hint(), undefined);
});

test('the password is compared once for each stored value, however often the page asks', async () => {
    await Promise.all([hint(), hint(), hint()]);
    await settle();
    for (let i = 0; i < 20; i++) assert.match(await hint(), LINE);
    assert.equal(compares.length, 1);

    account.password_hash = hashOf(OTHER);
    assert.equal(await hint(), undefined, 'the line is gone at the first look at the page after the change');
    await settle();
    for (let i = 0; i < 20; i++) assert.equal(await hint(), undefined);
    assert.equal(compares.length, 2);

    account.password_hash = hashOf(PUBLIC); // the same words again, with another bcrypt value
    assert.equal(await hint(), undefined);
    await settle();
    assert.match(await hint(), LINE, 'the default password was set again');
    assert.equal(compares.length, 3);
    account.is_active = 0;
    assert.equal(await hint(), undefined);
    account.is_active = 1;
    assert.match(await hint(), LINE);
    assert.equal(compares.length, 3, 'the stored value did not change');
});

// the comparisons that start now take until release() is called
function holdCompares() {
    const counted = auth.verifyPassword;
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    auth.verifyPassword = async (...args) => { const result = await counted(...args); await held; return result; };
    return { release, holdNoMore() { auth.verifyPassword = counted; } };
}

test('nothing is said while the first comparison still runs', async () => {
    const { release, holdNoMore } = holdCompares();
    for (let i = 0; i < 3; i++) assert.equal(await hint(), undefined);
    holdNoMore();
    assert.equal(compares.length, 1);
    release();
    await settle();
    assert.match(await hint(), LINE);
});

test('the names come from the database, and an account of the file that does not exist does not hide the next one', async () => {
    fs.writeFileSync(SCHEMA, `INSERT INTO admin_users (username, password_hash) VALUES ('gone_made_up', 'x'), ('ROOT_MADE_UP', '${PUBLIC}');`);
    account.username = 'Root_Made_Up';
    defaultPassword.reset();
    await hint();
    await settle();
    assert.match(await hint(), /^The account Root_Made_Up still has .* sign in as Root_Made_Up, /);
    assert.match(said[0][1], /The account Root_Made_Up still has .* sign in as Root_Made_Up, /);
    assert.equal(said.length, 1);
});

test('a result that comes after the password was changed says nothing about the new one', async () => {
    const { release, holdNoMore } = holdCompares();
    await hint(); // the look at the default password starts and takes long
    account.password_hash = hashOf(OTHER);
    holdNoMore();
    await hint();
    await settle();
    release();
    await settle();
    assert.equal(await hint(), undefined);
});

test('no file, no account and no database give no line, and the page still gets its checks', async () => {
    await hint();
    await settle();
    assert.match(await hint(), LINE);
    const same = async (reason) => {
        const checks = [{ key: 'kiosk', status: 'ok' }, card()];
        assert.deepEqual(await defaultPassword.withLine(checks), [{ key: 'kiosk', status: 'ok' }, card()], reason);
    };
    answers = 'an error';
    await same('the database answers with an error');
    answers = 'nothing';
    const started = Date.now();
    await same('the database does not answer');
    assert.ok(Date.now() - started < 15000, 'the page waits a short time only');
    answers = 'normal';
    account = null;
    await same('no such account');
    account = { id: 1, username: 'root_made_up', password_hash: hashOf(PUBLIC), is_active: 1, is_deleted: 0 };
    fs.unlinkSync(SCHEMA);
    await same('no file');
    schemaWith(PUBLIC);
    statements = [];
    assert.deepEqual(await defaultPassword.withLine([{ ...card(), status: 'down' }]), [{ ...card(), status: 'down' }]);
    assert.deepEqual(await defaultPassword.withLine([{ key: 'kiosk', status: 'ok' }]), [{ key: 'kiosk', status: 'ok' }], 'this admin hid the database card');
    assert.deepEqual(statements, [], 'a database that is down is not asked');
});

test('it reads only: no sign in, no audit row and no change of the account', async () => {
    const before = { ...account };
    for (let i = 0; i < 3; i++) { await hint(); await settle(); }
    assert.ok(statements.length >= 3);
    for (const sql of statements) assert.match(sql, /^SELECT username, password_hash FROM admin_users WHERE username = \? .*\["root_made_up"\]$/);
    assert.deepEqual(account, before);
});

// what checkAtStart puts off: { ms, run, free }, where free says that a server that stops does not wait for it
function startOfTheServer(t) {
    const timers = [];
    t.mock.method(global, 'setTimeout', (run, ms) => { const timer = { ms, run, free: false, unref() { timer.free = true; } }; timers.push(timer); return timer; });
    defaultPassword.checkAtStart();
    global.setTimeout.mock.restore();
    assert.equal(timers.length, 1);
    return timers[0];
}

test('a little after the start there is one console line, not a warning that would open an incident, and never the password', async (t) => {
    defaultPassword.reset();
    const read = t.mock.method(fs.promises, 'readFile');
    const { ms, run, free } = startOfTheServer(t);
    assert.deepEqual([ms, free], [defaultPassword.START_DELAY_MS, true]);
    assert.equal(read.mock.callCount(), 0, 'the server is still starting');
    run();
    await until(() => compares.length);
    await settle();
    account.password_hash = hashOf(PUBLIC); // a second positive look
    await hint();
    await settle();
    assert.match(await hint(), LINE);
    assert.equal(said.length, 1, 'one line for the whole run of the server');
    assert.equal(said[0][0], 'log');
    assert.match(said[0][1], /The account root_made_up still has its default password/);
    const everything = JSON.stringify([said, statements, await hint()]);
    assert.ok(!everything.includes(PUBLIC), 'the password is in no line, no statement and no answer');
    assert.ok(!everything.includes('$2b$'), 'the stored value neither');
});

test('a database that is not there yet at the start gives no line and does not end the server', async (t) => {
    const lost = [];
    const listener = (error) => lost.push(error.message);
    process.on('unhandledRejection', listener);
    t.after(() => process.off('unhandledRejection', listener));
    answers = 'an error';
    startOfTheServer(t).run();
    await until(() => statements.length);
    for (let i = 0; i < 5; i++) await settle();
    assert.deepEqual([lost, said], [[], []]);
});

test('when MySQL comes later than the look of the start, the look is taken again until it could ask', async (t) => {
    defaultPassword.reset();
    account.password_hash = hashOf(PUBLIC);
    answers = 'an error';
    const { run } = startOfTheServer(t);
    const again = [], real = global.setTimeout;
    t.mock.method(global, 'setTimeout', (fn, ms, ...rest) => (ms === 60000 ? { unref() {}, at: again.push(fn) } : real(fn, answers === 'nothing' ? 0 : ms, ...rest)));
    run();
    await until(() => again.length === 1);
    again[0]();
    await until(() => again.length === 2);
    answers = 'nothing'; // it takes the connection and never answers
    held.length = 0;
    again[1]();
    await until(() => held.length === 1);
    await new Promise((resolve) => real(resolve, 50)); // the time limit of the look is over
    assert.equal(again.length, 2, 'no new question while MySQL holds this one: each would take a connection of the pool');
    held[0](Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' }));
    await until(() => again.length === 3);
    assert.deepEqual(said, []);
    answers = 'normal';
    again[2]();
    await until(() => said.length);
    assert.match(said[0][1], /The account root_made_up still has its default password/);
    assert.equal(again.length, 3);
});

test('nothing is printed when the account has another password', async () => {
    defaultPassword.reset();
    account.password_hash = hashOf(OTHER);
    await hint();
    await settle();
    assert.deepEqual(said, []);
});

test('System Health shows the line to a System Admin only, because it says that a known password opens an account', async () => {
    const app = express();
    app.use((req, res, next) => { req.session = { user: { id: 5, username: 'x', role: req.get('x-role') } }; next(); });
    app.use('/api/admin/health', require('../../backend/features/health/routes'));
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const ask = async (role) => (await (await fetch(`http://127.0.0.1:${server.address().port}/api/admin/health`, { headers: { 'x-role': role } })).json()).health.checks[1];
    try {
        databaseCard = card();
        await ask('system_admin');
        await settle();
        const shown = await ask('system_admin');
        assert.match(shown.detail.warnings.join(' '), LINE);
        assert.equal(shown.status, 'ok', 'the card keeps its own status');
        statements = [];
        for (const role of ['IT_admin', 'IT_staff', '']) assert.deepEqual(await ask(role), card(), `role "${role}"`);
        assert.deepEqual(statements, [], 'for another role the account is not even looked at');
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
});

test('the admin server starts the look and the kiosk server does not', () => {
    const uses = (file) => fs.readFileSync(path.join(REAL_ROOT, 'backend', file), 'utf8').includes("/core/defaultPassword').checkAtStart();");
    assert.ok(uses('server.js'));
    assert.ok(!uses('kioskServer.js'));
});
// <Jun Kai end>
