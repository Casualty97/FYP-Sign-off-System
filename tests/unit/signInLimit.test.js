// Owner: Role 3, Jun Kai.
// Unit tests for the limit on wrong passwords when tries arrive together. The real sign-in route and the real
// auth.loginUser run in a small express app. MySQL is a stand in, and so is the slow password check: it takes a few
// milliseconds and counts how often it was asked. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { Writable } = require('stream');
const express = require('express');
const bcrypt = require('bcrypt');
const mysql = require('mysql2'); // only its format(), which writes a value into a statement

for (const say of ['log', 'debug', 'warn', 'error']) console[say] = () => {}; // hundreds of refused sign-ins print a line each

// ---------------------------------------------------------------- the stand ins
const SHAPE = '$2b$12$'; // what auth.js takes for a stored password hash
const world = {};
function fresh() {
    Object.assign(world, {
        lookups: 0, // how many tries asked for an account
        checks: 0, // how many passwords were really looked at
        fault: null, // an error the database answers with
        silent: false, // a database that never answers
        held: null, // [] keeps the answers of the database until the test gives them
        plain: null, // a username whose password is still stored as typed (a new install)
        saveFault: null, // an error when that password is saved as a hash
        audit: [], // the actions in the audit log
        rows: [], // and the whole rows
        auditFault: null, // thrown once instead of writing a row
        waitMs: 15 // how long a check takes; 0 is at once
    });
    loginLimit.reset();
}
const later = (work) => (world.waitMs ? setTimeout(work, world.waitMs) : setImmediate(work));
bcrypt.compare = (typed, stored) => new Promise((resolve) => {
    world.checks++;
    later(() => resolve(stored === `${SHAPE}right-${typed}`));
});
// every account "name" has the password "pw-name"; a name that starts with "nobody" has no account
const accountOf = (name) => (/^nobody/.test(name) ? null : {
    id: 1, username: name, role: 'system_admin', is_active: 1,
    password_hash: world.plain === name ? `pw-${name}` : `${SHAPE}right-pw-${name}`
});
// MySQL turns a name into a number when it is compared with one, and a name that starts with a letter becomes 0. So a
// username that reaches the statement as 0 finds the first account, whatever its name is
const nameAsked = (value) => (/^\(*(0|false)\)*$/.test(mysql.format('?', [value])) ? 'systemadmin' : String(value));
const ask = (sql, params, callback) => {
    if (/FROM admin_users/.test(sql)) {
        world.lookups++;
        if (world.silent) return;
        const answer = () => (world.fault ? callback(world.fault, null) : callback(null, accountOf(nameAsked(params[0]))));
        return world.held ? world.held.push(answer) : later(answer);
    }
    if (/INSERT INTO audit_logs/.test(sql)) {
        if (world.auditFault) { const fault = world.auditFault; world.auditFault = null; throw fault; }
        world.audit.push(params[0]);
        world.rows.push(params);
    }
    if (/SET password_hash/.test(sql) && world.saveFault) return setImmediate(() => callback(world.saveFault));
    setImmediate(() => callback && callback.call({ lastID: 1, changes: 1 }, null, null));
};
const pool = { on() {}, query: (sql, params, callback) => ask(sql, params, callback || (() => {})), promise: () => ({ query: async () => [[]] }), getConnection() {} };
const standIn = {
    pool, get: ask, all: (sql, params, callback) => ask(sql, params, (err, row) => callback(err, row ? [row] : [])), run: ask, query: ask,
    withTransaction(work, done) { done(new Error('not used here')); }, sidePool: () => pool, pools: () => [['main', pool]], onNewPool() {}
};
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: standIn };

const loginLimit = require('../../backend/core/loginLimit');
const adminRoutes = require('../../backend/features/admin/routes');

// ---------------------------------------------------------------- the app
// The requests are handed to the app without a network connection, so 300 of them really arrive in the same moment
// (Windows refuses the last ones of 300 new connections).
let throwing = 0; // how many of the next answers throw instead of being sent
const app = express();
app.use((req, res, next) => {
    req.body = req.typed;
    req.session = { user: req.signedIn, regenerate(done) { done(); }, touch() {} };
    const json = res.json.bind(res);
    res.json = (body) => { if (throwing > 0) { throwing--; throw new Error('the answer could not be written'); } return json(body); };
    next();
});
app.use('/api/admin', adminRoutes);
app.use('/api/admin/data-export', require('../../backend/features/archive/exportRoutes'));
app.use((err, req, res, next) => (res.headersSent ? next(err) : res.status(500).send('failed')));

function post(url, typed, address = '10.0.0.9', signedIn = undefined, method = 'POST') {
    return new Promise((resolve) => {
        const req = new http.IncomingMessage({ remoteAddress: address, readable: true });
        Object.assign(req, { method, url, headers: { host: 'kiosk' }, typed, signedIn });
        const res = new http.ServerResponse(req);
        const parts = [];
        res.assignSocket(new Writable({ write(chunk, encoding, done) { parts.push(chunk); done(); } }));
        res.on('finish', () => {
            const text = Buffer.concat(parts).toString('utf8').split('\r\n\r\n').slice(1).join('');
            let body = {};
            try { body = JSON.parse(text); } catch { /* the error page */ }
            resolve({ status: res.statusCode, ...body });
        });
        app(req, res);
    });
}
const signIn = (username, password, address) => post('/api/admin/login', { username, password }, address);
const turns = async (count) => { for (let i = 0; i < count; i++) await new Promise((resolve) => setImmediate(resolve)); };
const many = (count, one) => Promise.all(Array.from({ length: count }, (_, i) => one(i)));
const tally = (answers) => answers.reduce((all, a) => ({ ...all, [a.status]: (all[a.status] || 0) + 1 }), {});

const ADMIN = { id: 1, username: 'staff', role: 'system_admin' };
const WRONG = new Error('Invalid username or password'), AWAY = Object.assign(new Error('the database is away'), { code: 'ECONNREFUSED' });
// one wrong password, without the route
const wrongOne = (name, address) => loginLimit.signIn(name, address, (answer) => answer(WRONG, null));
// would the next try be refused? Asked with a try that counts nothing, because the database did not answer it
const isLocked = async (name, address) => !!(await loginLimit.signIn(name, address, (answer) => answer(AWAY, null))).blocked;

// ---------------------------------------------------------------- tries sent together
test('300 wrong passwords sent together for one username: only 5 are looked at', async () => {
    fresh();
    const answers = await many(300, (i) => signIn('someone', `wrong${i}`));
    assert.equal(world.checks, 5, 'passwords looked at');
    assert.deepEqual(tally(answers), { 401: 5, 429: 295 });
    assert.equal(world.audit.filter((a) => a === 'LOGIN_LOCKED').length, 1, 'one line in the audit log for the lock');
    assert.equal((await signIn('someone', 'pw-someone')).status, 429, 'the lock holds for the next try');
    assert.equal(world.checks, 5);
});

test('300 wrong passwords sent together on 300 usernames from one address: only 20 are looked at', async () => {
    fresh();
    const answers = await many(300, (i) => signIn(`person${i}`, 'one-password'));
    assert.equal(world.checks, 20, 'passwords looked at');
    assert.deepEqual(tally(answers), { 401: 20, 429: 280 });
});

test('names without an account count the same way when they are sent together', async () => {
    fresh();
    const answers = await many(100, (i) => signIn(`nobody${i}`, 'x'));
    assert.equal(world.lookups, 20);
    assert.deepEqual(tally(answers), { 401: 20, 429: 80 });
});

// ---------------------------------------------------------------- right passwords sent together
test('20 right sign-ins at once from one address all work: 20 usernames, or one username that 20 people share', async () => {
    fresh();
    assert.deepEqual(tally(await many(20, (i) => signIn(`staff${i}`, `pw-staff${i}`))), { 200: 20 }, '20 usernames');
    fresh();
    assert.deepEqual(tally(await many(20, () => signIn('shared', 'pw-shared'))), { 200: 20 }, 'one username');
    fresh();
    for (const name of ['a', 'b', 'c']) assert.equal((await signIn(name, 'typo')).status, 401);
    assert.deepEqual(tally(await many(40, (i) => signIn(`staff${i}`, `pw-staff${i}`))), { 200: 40 }, '40 usernames after three typing mistakes');
    assert.equal(await isLocked('anyone', '10.0.0.9'), false, 'and nothing is locked after them');
});

test('a right sign-in goes through while someone else at that address tries wrong ones on another username', async () => {
    fresh();
    const [others, mine] = await Promise.all([many(300, (i) => signIn('someone', `wrong${i}`)), signIn('staff', 'pw-staff')]);
    assert.equal(mine.status, 200);
    assert.deepEqual(tally(others), { 401: 5, 429: 295 });
    fresh();
    const [nineteen, later] = await Promise.all([many(19, (i) => signIn(`person${i}`, 'wrong')), many(3, (i) => signIn(`staff${i}`, `pw-staff${i}`))]);
    assert.deepEqual(tally(nineteen), { 401: 19 });
    assert.deepEqual(tally(later), { 200: 3 }, 'with 19 wrong ones on 19 other usernames too');
});

test('a lock starts only with passwords that were really wrong, and then it refuses the tries that still wait', async () => {
    fresh();
    const [first, , last] = await Promise.all([signIn('staff', 'pw-staff'), many(30, (i) => signIn(`person${i}`, 'wrong')), signIn('other', 'pw-other')]);
    assert.equal(first.status, 200);
    assert.equal(last.status, 429, '20 wrong ones before it locked the address, as they do one after another');
});

test('a right password after wrong ones clears the count, also when they are sent together', async () => {
    fresh();
    for (let i = 0; i < 4; i++) assert.equal((await signIn('staff', `typo${i}`)).status, 401);
    assert.equal((await signIn('staff', 'pw-staff')).status, 200);
    assert.deepEqual(tally(await many(4, (i) => signIn('staff', `typo${i}`))), { 401: 4 }, 'counted from zero again');
    assert.equal((await signIn('staff', 'pw-staff')).status, 200, 'four wrong ones do not lock');
});

// ---------------------------------------------------------------- answers that are not about the password
test('an error of the database is not a wrong password, and it does not take a wrong one back', async () => {
    fresh();
    world.fault = Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
    assert.deepEqual(tally(await many(30, () => signIn('staff', 'pw-staff'))), { 503: 30 });
    world.fault = null;
    assert.equal((await signIn('staff', 'pw-staff')).status, 200, '30 errors did not lock anyone out');

    for (let i = 0; i < 4; i++) assert.equal((await signIn('staff', `typo${i}`)).status, 401);
    world.fault = Object.assign(new Error('connect refused'), { code: 'ECONNREFUSED' });
    await many(3, () => signIn('staff', 'pw-staff'));
    world.fault = null;
    assert.equal((await signIn('staff', 'typo5')).status, 401);
    assert.equal((await signIn('staff', 'pw-staff')).status, 429, 'the four wrong ones before the errors still count, so the fifth locked');
});

test('a connection that was closed gives the plain sentence, not the text of the database', async () => {
    fresh();
    world.fault = Object.assign(new Error("Can't add new command when connection is in closed state"), { fatal: true });
    const answer = await signIn('staff', 'pw-staff');
    assert.equal(answer.status, 503);
    assert.match(answer.error, /^The sign in could not be checked because the database is not answering/);
});

test('a connection that broke gives an error without a code: not a wrong password either', async () => {
    fresh();
    const broken = Object.assign(new Error('the connection is closed'), { fatal: true });
    for (let i = 0; i < 6; i++) assert.equal((await loginLimit.signIn('staff', '10.0.0.9', (answer) => answer(broken, null))).err, broken, `try ${i + 1}`);
    assert.equal(await isLocked('staff', '10.0.0.9'), false);
});

test('wrong passwords older than 15 minutes take no place away', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 23, 4, 0) });
    fresh();
    for (let i = 0; i < 4; i++) await wrongOne('staff', '10.0.0.9');
    t.mock.timers.tick(loginLimit.WINDOW_MS);
    const answers = [];
    const five = Promise.all(Array.from({ length: 5 }, () => loginLimit.signIn('staff', '10.0.0.9', (answer) => answers.push(answer))));
    assert.equal(answers.length, 5, 'five places again');
    for (const answer of answers) answer(null, ADMIN);
    assert.equal((await five).length, 5);
});

test('a right password that a new install could not save as a hash is not counted as a wrong one', async () => {
    fresh();
    world.plain = 'staff';
    world.saveFault = Object.assign(new Error('lock wait'), { code: 'ER_LOCK_WAIT_TIMEOUT' });
    for (let i = 0; i < 6; i++) assert.equal((await signIn('staff', 'pw-staff')).error, 'Authentication failed', `try ${i + 1}`);
    world.saveFault = null;
    assert.equal((await signIn('staff', 'pw-staff')).status, 200);
});

test('an answer that cannot be written counts the try once, and a right one not at all', async () => {
    fresh();
    for (let i = 0; i < 4; i++) {
        throwing = 1;
        await signIn('staff', `typo${i}`);
    }
    assert.equal(await isLocked('staff', '10.0.0.9'), false, 'four wrong ones are four, not eight');
    assert.equal((await signIn('staff', 'typo5')).status, 401);
    assert.equal(await isLocked('staff', '10.0.0.9'), true, 'and the fifth locks');
    fresh();
    for (let i = 0; i < 8; i++) {
        throwing = 1;
        await signIn('staff', 'pw-staff');
    }
    assert.equal((await signIn('staff', 'pw-staff')).status, 200, 'right passwords whose answer failed never lock');
    fresh();
    throwing = 2; // the error answer fails too: the process must live and the place of the try must come back
    await signIn('staff', 'typo');
    throwing = 0;
    assert.deepEqual(tally(await many(20, () => signIn('staff', 'pw-staff'))), { 200: 20 });
});

// ---------------------------------------------------------------- the routes that ask for the password again
test('300 wrong passwords sent together to a route that asks for the password again: only 20 are looked at', async () => {
    fresh();
    const answers = await many(300, (i) => post('/api/admin/verify-password', { password: `wrong${i}` }, '10.0.1.1', ADMIN));
    assert.equal(world.checks, 20);
    assert.deepEqual(tally(answers), { 403: 20, 429: 280 });
});

test('every route that asks for the password again counts a wrong one', async () => {
    fresh();
    world.waitMs = 0;
    const routes = [
        ['lost-found-reports/1/contact'], ['lost-found-reports/export.csv'], ['archive/delete-selected', { feedbackIds: [1] }],
        ['archive/delete-by-date', { beforeDate: '2026-01-01' }], ['verify-photo-access'], ['decrypt-email', { feedbackId: 1 }], ['verify-password'],
        ['download-excel'], ['download-archive-excel'], ['download-photos'], ['data-export/unlock'], ['feedback/5', {}, 'DELETE']
    ];
    for (const [i, [route, more, method]] of routes.entries()) {
        const one = () => post(`/api/admin/${route}`, { ...more, password: 'wrong' }, `10.0.2.${i}`, ADMIN, method);
        for (let n = 0; n < 20; n++) assert.ok([401, 403].includes((await one()).status), `${route}: a wrong password is refused as one`);
        assert.equal((await one()).status, 429, `${route}: the 21st waits`);
    }
});

test('a photo download while the database is down is not counted as a wrong password', async () => {
    for (const mark of [{ code: 'ECONNREFUSED' }, { fatal: true }]) {
        fresh();
        world.waitMs = 0;
        const address = `10.0.3.${mark.code ? 1 : 2}`;
        const one = (password) => post('/api/admin/download-photos', { password }, address, ADMIN);
        world.fault = Object.assign(new Error('the database is down'), mark);
        for (let n = 0; n < 25; n++) assert.equal((await one('pw-staff')).status, 500, `try ${n + 1}`);
        world.fault = null;
        assert.equal((await one('wrong')).status, 401, 'the first wrong password after them is looked at');
    }
});

// ---------------------------------------------------------------- a database that never answers
test('tries without an answer give their place back after a while, and the ones that wait are told so', async (t) => {
    fresh();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    world.silent = true;
    const stuck = many(8, () => signIn('staff', 'pw-staff'));
    await turns(5);
    assert.equal(world.lookups, 5, 'five are being looked at, three wait');
    t.mock.timers.tick(loginLimit.ANSWER_MS - 1);
    await turns(5);
    assert.equal(world.lookups, 5, 'nothing is given up before the time is over');
    t.mock.timers.tick(1);
    const answers = await stuck;
    assert.deepEqual(tally(answers), { 503: 8 });
    assert.ok(answers.every((a) => a.error === loginLimit.LATE_TEXT));
    await turns(5);
    assert.deepEqual(loginLimit.sizes(), { tries: 0, running: 0, lines: 0 }, 'nothing is left of them');
    world.silent = false;
    t.mock.timers.reset();
    assert.equal((await signIn('staff', 'pw-staff')).status, 200, 'the database is back: the right password works at once');
});

test('an answer that comes too late signs nobody in, but a wrong password still counts', async (t) => {
    fresh();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const answers = [];
    const look = (answer) => answers.push(answer);
    const slow = Promise.all(Array.from({ length: 5 }, () => loginLimit.signIn('staff', '10.0.0.9', look)));
    t.mock.timers.tick(loginLimit.ANSWER_MS);
    assert.deepEqual(await slow, Array(5).fill({ late: true }));
    for (const answer of answers.slice(0, 4)) answer(new Error('Invalid username or password'), null);
    answers[4](null, { id: 1, username: 'staff' });
    assert.equal(await isLocked('staff', '10.0.0.9'), false);
    const next = loginLimit.signIn('staff', '10.0.0.9', look);
    answers[5](new Error('Invalid username or password'), null);
    assert.equal((await next).locked, true, 'the four late wrong ones count, and the late right one did not clear them');
    await turns(3);
    assert.deepEqual(loginLimit.sizes(), { tries: 2, running: 0, lines: 0 }, 'a place is given back once, not twice');
});

test('a wrong password that is found out after the time is over is in the audit log, and so is its lock', async (t) => {
    fresh();
    Object.assign(world, { waitMs: 0, held: [] });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const slow = many(5, (i) => signIn('staff', `typo${i}`));
    await turns(5);
    t.mock.timers.tick(loginLimit.ANSWER_MS);
    assert.deepEqual(tally(await slow), { 503: 5 });
    assert.equal(world.held.length, 5, 'five questions that the database still has to answer');
    for (const answer of world.held.splice(0)) answer();
    world.held = null;
    await turns(5);
    assert.deepEqual(world.audit, [...Array(5).fill('LOGIN_FAILED'), 'LOGIN_LOCKED']);
    assert.ok(world.rows.every((row) => row[1] === 'staff' && row[4] === '10.0.0.9'), 'with the username and the address');
    assert.equal((await signIn('staff', 'pw-staff')).status, 429);
});

test('each wrong password is in the audit log once, each lock too, and a refused try is not', async () => {
    fresh();
    await many(8, (i) => signIn('staff', `typo${i}`));
    assert.deepEqual(world.audit, [...Array(5).fill('LOGIN_FAILED'), 'LOGIN_LOCKED']);
    fresh();
    await signIn('staff', 'pw-staff');
    assert.deepEqual(world.audit, ['LOGIN']);
});

test('an audit line that cannot be written changes no answer, and the try still counts once', async () => {
    fresh();
    for (let i = 0; i < 4; i++) {
        world.auditFault = new Error('no connection');
        const answer = await signIn('staff', `typo${i}`);
        assert.deepEqual([answer.status, answer.error], [401, 'Invalid username or password']);
    }
    await turns(3);
    assert.ok(world.audit.length <= 4 && !world.audit.includes('LOGIN_LOCKED'), `no try has two lines: ${world.audit}`);
    assert.equal((await signIn('staff', 'pw-staff')).status, 200, 'four wrong ones, not eight');
});

test('the text for a try that took too long says what happened and what to do, and not that the password was wrong', () => {
    assert.match(loginLimit.LATE_TEXT, /nobody was signed in/);
    assert.match(loginLimit.LATE_TEXT, /try again/);
    assert.doesNotMatch(loginLimit.LATE_TEXT, /password|database/i);
});

// ---------------------------------------------------------------- one try, whatever look does
test('a check that throws gives its place back, and one that answers twice counts once', async () => {
    fresh();
    for (let i = 0; i < 30; i++) await assert.rejects(loginLimit.signIn('staff', '10.0.0.9', () => { throw new Error('broken'); }), /broken/);
    const wrong = new Error('Invalid username or password');
    for (let i = 0; i < 4; i++) await loginLimit.signIn('staff', '10.0.0.9', (answer) => { answer(wrong, null); answer(wrong, null); answer(null, {}); });
    assert.equal(await isLocked('staff', '10.0.0.9'), false, 'four tries, each answered three times');
    await turns(3);
    assert.deepEqual(loginLimit.sizes(), { tries: 2, running: 0, lines: 0 });
    assert.equal((await loginLimit.signIn('staff', '10.0.0.9', (answer) => answer(wrong, null))).locked, true, 'the fifth locks');
});

test('a long line of tries that are answered at once ends well: each one starts from a fresh stack', async () => {
    fresh();
    const answers = [];
    const first = many(20, (i) => loginLimit.signIn(`staff${i}`, '10.0.0.9', (answer) => answers.push(answer)));
    const line = many(6000, (i) => loginLimit.signIn(`next${i}`, '10.0.0.9', (answer) => answer(null, ADMIN)));
    assert.equal(loginLimit.sizes().lines, 1, 'they wait');
    for (const answer of answers) answer(null, ADMIN);
    assert.ok([...(await first), ...(await line)].every((a) => a.user === ADMIN && !a.err));
});

test('an empty sign-in and one without a body are refused, and leave no place taken', async () => {
    fresh();
    assert.equal((await signIn('', '')).status, 401);
    assert.equal((await post('/api/admin/login', undefined)).error, 'Username and password are required');
    await turns(3);
    assert.equal(loginLimit.sizes().running, 0);
});

test('a username or a password that is not text never reaches the database, and it counts as a wrong try', async () => {
    fresh();
    const notText = [0, [0], [[0]], [false], false, true, 1, ['systemadmin'], [], {}, { username: 1 }, null];
    for (const [i, username] of notText.entries()) { // each from its own address, the sixth one would be locked
        const answer = await signIn(username, 'pw-systemadmin', `10.0.8.${i}`);
        assert.deepEqual([answer.status, answer.error], [401, 'Username and password are required'], JSON.stringify(username));
    }
    for (const password of [0, ['pw-systemadmin'], { a: 1 }, true]) {
        assert.equal((await signIn('systemadmin', password, '10.0.0.7')).status, 401, JSON.stringify(password));
    }
    assert.deepEqual([world.lookups, world.checks], [0, 0], 'accounts looked for and passwords looked at');

    // sent together with different values, they are all tries on the same empty name: 5, not 5 for each value
    fresh();
    const answers = await many(60, (i) => signIn([[0], [[0]], [false], 0, true][i % 5], `wrong${i}`));
    assert.deepEqual(tally(answers), { 401: 5, 429: 55 });
    assert.equal(world.lookups, 0);
});

// ---------------------------------------------------------------- the same name in another spelling
// MySQL finds systemadmin with each of these: capitals, accents, spaces around it, characters that print nothing,
// full width letters and a letter in a circle
const SPELLINGS = [
    'SystemAdmin', ' systemadmin ', 'syst\u00e9madmin', 'systema\u0301dmin', 'system\u0000admin', 's\u00adystemadmin',
    '\u200bsystemadmin', 'systemadmin\ufeff', '\uff53ystemadmin', '\uff33\uff39\uff33temadmin', 'syste\u24dcadmin'
];
test('another spelling that MySQL takes for the same username does not give five more tries', async () => {
    fresh();
    assert.equal(new Set(SPELLINGS).size, SPELLINGS.length);
    const same = new Intl.Collator('en', { sensitivity: 'base' }); // compares close to the way the column does
    for (const name of SPELLINGS) assert.equal(same.compare(name.trim(), 'systemadmin'), 0, `the same name: ${JSON.stringify(name)}`);
    const answers = await many(120, (i) => signIn(SPELLINGS[i % SPELLINGS.length], `wrong${i}`));
    assert.equal(world.lookups, 5, 'tries that were looked at');
    assert.deepEqual(tally(answers), { 401: 5, 429: 115 });
});

test('characters that print nothing cannot push a username over the length where it is cut', async () => {
    for (const [cut, lookups] of [[100, 5], [1000, 0]]) { // of the first ones, those with 100 characters still are looked for
        fresh();
        const answers = await many(60, (i) => signIn(`${'\u00ad'.repeat(cut - i % 12)}systemadmin`, `wrong${i}`));
        assert.equal(world.lookups, lookups, `the database was asked, cut at ${cut}`);
        assert.ok(tally(answers)[401] <= 10, 'the longer ones count together, as one other name');
    }
    fresh();
    assert.equal((await signIn('a'.repeat(100), `pw-${'a'.repeat(100)}`)).status, 200, '100 characters still are a username');
    assert.equal((await signIn('a'.repeat(101), `pw-${'a'.repeat(101)}`)).status, 401);
});

test('after a password reset the lock ends for a username that is saved with capitals', async () => {
    fresh();
    await many(5, (i) => signIn('systemadmin', `wrong${i}`));
    assert.equal((await signIn('systemadmin', 'pw-systemadmin')).status, 429);
    loginLimit.forgetName('SystemAdmin');
    assert.equal((await signIn('systemadmin', 'pw-systemadmin')).status, 200);
});

// ---------------------------------------------------------------- which limit it was
test('the answer says "from this network" when the wrong passwords of others at that address are the reason', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 23, 4, 0) });
    fresh();
    world.waitMs = 0;
    await many(5, (i) => signIn('staff', `typo${i}`));
    assert.equal((await signIn('staff', 'pw-staff')).error, 'Too many wrong passwords. Try again in 15 minutes.');
    t.mock.timers.tick(5 * 60 * 1000);
    await many(15, (i) => signIn(`person${i}`, 'wrong'));
    assert.equal((await signIn('other', 'pw-other')).error, 'Too many wrong passwords from this network. Try again in 15 minutes.');
    assert.equal((await signIn('staff', 'pw-staff')).error, 'Too many wrong passwords from this network. Try again in 15 minutes.', 'both are locked: the one that lasts longer is the reason');
    // both limits are reached with the same wrong password: this person typed the last five
    fresh();
    await many(15, (i) => signIn(`person${i}`, 'wrong'));
    await many(5, (i) => signIn('staff', `typo${i}`));
    assert.equal((await signIn('staff', 'pw-staff')).error, 'Too many wrong passwords. Try again in 15 minutes.');
    assert.equal((await signIn('other', 'pw-other')).error, 'Too many wrong passwords from this network. Try again in 15 minutes.');
    // the tries that waited while the lock started get the same text
    fresh();
    const waited = await many(40, (i) => signIn(`person${i}`, 'wrong'));
    assert.deepEqual([...new Set(waited.filter((a) => a.status === 429).map((a) => a.error))], ['Too many wrong passwords from this network. Try again in 15 minutes.']);
    // one username alone: 20 wrong ones on it are never reached, its own limit comes first
    fresh();
    const alone = await many(40, (i) => signIn('staff', `typo${i}`));
    assert.deepEqual([...new Set(alone.filter((a) => a.status === 429).map((a) => a.error))], ['Too many wrong passwords. Try again in 15 minutes.']);
});

// ---------------------------------------------------------------- the size of the counters
test('the counters stay small: long usernames are cut, and the oldest entries go when there are too many', async () => {
    fresh();
    const long = 'x'.repeat(1000 * 1000);
    for (let i = 0; i < 5; i++) await wrongOne(`${long}${i}`, '10.0.0.9');
    assert.equal(loginLimit.sizes().tries, 2, 'one entry for the long names, one for the address');
    assert.equal(await isLocked(long, '10.0.0.9'), true);

    loginLimit.reset();
    for (let i = 0; i < 5; i++) await wrongOne('early', '10.0.0.1');
    for (let i = 0; i < loginLimit.MAX_KEYS; i++) {
        await wrongOne('nobody', `10.1.${Math.floor(i / 250)}.${i % 250}`);
        if (i % 1000 === 0) await wrongOne('staff', '10.0.0.2'); // five in all, so it is still being tried
    }
    assert.equal(loginLimit.sizes().tries, loginLimit.MAX_KEYS);
    assert.equal(await isLocked('early', '10.0.0.1'), false, 'the oldest one was dropped');
    assert.equal(await isLocked('staff', '10.0.0.2'), true, 'one that is still being tried stays');
});
// <Jun Kai end>
