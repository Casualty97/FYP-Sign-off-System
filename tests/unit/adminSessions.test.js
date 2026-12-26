// Owner: Role 3, Jun Kai.
// Unit tests for ending the sign-ins of a deleted or changed admin account (backend/core/adminSessions.js).
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const session = require('express-session');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-admin-sessions-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
require('../../backend/core/paths').dataFile = (name) => path.join(HOME, name); // no settings of this PC
const nothing = () => {};
const pool = { on() {}, query: nothing, promise: () => ({ query: async () => [[]] }), getConnection: nothing };
const db = { pool, get: nothing, all: nothing, run: nothing, query: nothing, withTransaction: nothing, sidePool: () => pool, pools: () => [], onNewPool: nothing };
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const sessions = require('../../backend/core/adminSessions');
const rememberMe = require('../../backend/core/rememberMe');

const HOUR = 60 * 60 * 1000;
// a session as the login leaves it, signed in now
const signIn = (id, more = {}) => { const made = { user: { id, username: `user${id}`, role: 'IT_staff', ...more } }; sessions.stamp(made); return made; };

// what express-session gives a request: regenerate puts a new, empty session in its place
function request(session) {
    const req = { session };
    if (session) session.regenerate = (done) => { req.session = { fresh: true }; done(); };
    return req;
}
const through = (req) => { let passed = false; sessions.dropEnded(req, {}, () => { passed = true; }); return passed; };

test('a sign-in made before the account was ended is ended, a later one is kept', () => {
    sessions.reset();
    const before = signIn(7), another = signIn(8);
    sessions.end(7);
    assert.equal(sessions.isEnded(before), true);
    assert.equal(sessions.isEnded(signIn(7)), false, 'restored and signed in again, in the same millisecond');
    assert.equal(sessions.isEnded(another), false, 'another account is not touched');
    assert.equal(sessions.isEnded({ user: { id: 7 } }), true, 'a session with no number counts as old');
    const between = signIn(7);
    sessions.end(8);
    assert.equal(sessions.isEnded(between), false, 'the end of another account ends nothing here');
    sessions.end(7);
    assert.equal(sessions.isEnded(between), true, 'every new end counts');
});

test('the clock of the PC decides nothing: old sign-ins end and new ones work, wherever it is set', (t) => {
    const T = Date.UTC(2026, 11, 26, 9, 0);
    let clock = T;
    t.mock.method(Date, 'now', () => clock);
    const cases = { 'an hour ahead': HOUR, 'a day ahead': 24 * HOUR, 'a year ahead': 365 * 24 * HOUR, 'an hour back': -HOUR, 'a day back': -24 * HOUR };
    for (const [name, shift] of Object.entries(cases)) {
        sessions.reset();
        // the account is changed while the clock is wrong, and the clock is put right after that
        clock = T;
        const old = signIn(7);
        clock = T + shift;
        sessions.end(7);
        assert.equal(sessions.isEnded(old), true, `${name}: from before the change`);
        assert.equal(sessions.isEnded(signIn(7)), false, `${name}: signed in again at once`);
        clock = T + 60 * 1000;
        assert.equal(sessions.isEnded(signIn(7)), false, `${name}: signed in again after the clock was put right`);
        assert.equal(sessions.isEnded(old), true, `${name}: the old one stays ended`);
        // signed in while the clock is wrong, and the account is changed after it was put right
        clock = T + shift;
        const wrong = signIn(9);
        clock = T + 60 * 1000;
        sessions.end(9);
        assert.equal(sessions.isEnded(wrong), true, `${name}: signed in with the wrong clock, before the change`);
    }
});

test('the id matches as a number from the database and as text from a route', () => {
    sessions.reset();
    let old = signIn(7);
    sessions.end('7');
    assert.equal(sessions.isEnded(old), true);
    sessions.reset();
    old = signIn('7');
    sessions.end(7);
    assert.equal(sessions.isEnded(old), true);
});

test('nothing is ended for a missing id, and a visitor with no sign-in is left alone', () => {
    sessions.reset();
    const old = signIn(7);
    sessions.end(undefined);
    sessions.end(null);
    sessions.end('');
    assert.equal(sessions.isEnded(old), false);
    assert.equal(sessions.isEnded(undefined), false);
    assert.equal(sessions.isEnded({}), false);
    sessions.stamp(undefined); // no session: nothing to do, and no error
});

test('the middleware empties an ended session and lets the request go on', () => {
    sessions.reset();
    const ended = request(signIn(7)), other = request(signIn(8));
    sessions.end(7);
    assert.equal(through(ended), true);
    assert.deepEqual(ended.session, { fresh: true }, 'the request goes on with a new, empty session');
    assert.equal(through(other), true);
    assert.equal(other.session.user.id, 8, 'another admin keeps the session');
    assert.equal(through(request(undefined)), true, 'a request with no session passes');
});

test('another account that was renamed, given another role or a new password signs in again', () => {
    const target = { id: 7, username: 'user7', role: 'IT_staff' };
    for (const change of [{ username: 'renamed', role: 'IT_staff' }, { username: 'user7', role: 'IT_admin' }, { username: 'user7', role: 'IT_staff', passwordChanged: true }]) {
        sessions.reset();
        const old = signIn(7), req = request(signIn(1, { role: 'system_admin' }));
        sessions.accountChanged(req, target, change);
        assert.equal(sessions.isEnded(old), true, JSON.stringify(change));
        assert.equal(sessions.isEnded(req.session), false, 'the admin who made the change stays signed in');
    }
});

test('a change of the full name only ends nothing', () => {
    sessions.reset();
    const old = signIn(7), req = request(signIn(1));
    sessions.accountChanged(req, { id: 7, username: 'user7', role: 'IT_staff' }, { username: 'user7', role: 'IT_staff', passwordChanged: false });
    assert.equal(sessions.isEnded(old), false);
    sessions.accountChanged(req, { id: 7, username: 'user7', role: 'IT_staff' }, {});
    assert.equal(sessions.isEnded(old), false, 'no name and no role sent: nothing changed');
});

test('an admin who edits their own account stays signed in here, with the new name and role, and is signed out elsewhere', () => {
    sessions.reset();
    const target = { id: 7, username: 'user7', role: 'system_admin' };
    const here = request(signIn(7, { role: 'system_admin' }));
    const elsewhere = signIn(7, { role: 'system_admin' });
    sessions.accountChanged(here, target, { username: 'renamed', role: 'IT_staff' });
    assert.equal(here.session.user.username, 'renamed');
    assert.equal(here.session.user.role, 'IT_staff');
    assert.equal(sessions.isEnded(here.session), false, 'this browser stays signed in');
    assert.equal(sessions.isEnded(elsewhere), true, 'another browser of the same account signs in again');

    sessions.reset();
    const own = request(signIn(7, { role: 'system_admin' })), old = signIn(7);
    sessions.accountChanged(own, target, { passwordChanged: true });
    assert.equal(own.session.user.username, 'user7', 'a new password leaves the name alone');
    assert.equal(sessions.isEnded(own.session), false);
    assert.equal(sessions.isEnded(old), true);
});

test('an own edit that was on its way while somebody else changed or deleted the account does not bring the sign-in back', () => {
    sessions.reset();
    const target = { id: 7, username: 'user7', role: 'system_admin' };
    const own = request(signIn(7, { role: 'system_admin' }));
    sessions.end(7); // root deleted the account, or gave it a new password or another role
    sessions.accountChanged(own, target, { username: 'renamed' });
    assert.deepEqual([sessions.isEnded(own.session), own.session.user.username], [true, 'user7']);
});

test('a kept sign-in that was checked before the change of the account ends, one after it goes on', async () => {
    sessions.reset();
    const ACCOUNT = { id: 7, username: 'staff', role: 'IT_staff', password_hash: 'stored' };
    fs.writeFileSync(path.join(HOME, 'remember-tokens.json'), JSON.stringify([{
        hash: rememberMe.sha256('kept'), userId: 7, username: 'staff', passwordMark: rememberMe.passwordMark('stored'),
        createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + HOUR).toISOString()
    }]));
    // the account is read, and whatever happens before the answer comes happens in between
    const restored = (between) => new Promise((resolve) => {
        db.all = (sql, params, done) => { between(); done(null, [ACCOUNT]); };
        const req = { headers: { cookie: `${rememberMe.COOKIE}=kept` }, session: { regenerate: (done) => done(null) } };
        rememberMe.restore(req, { clearCookie: nothing }, () => resolve(req.session));
    });
    assert.equal(sessions.isEnded(await restored(() => sessions.end(7))), true, 'a role from before the change does not stay');
    const again = await restored(nothing);
    assert.deepEqual([again.user.id, sessions.isEnded(again)], [7, false]);
});

test('the sign in page: a password that was checked before the change of the account gives no sign-in that lasts', async (t) => {
    sessions.reset();
    const auth = require('../../backend/core/auth');
    let between = nothing;
    t.mock.method(auth, 'loginUser', (name, typed, done) => setImmediate(() => { between(); done(null, { id: 7, username: name, role: 'IT_staff' }); }));
    const app = express();
    app.use(session({ secret: 'only for this test', resave: false, saveUninitialized: false }), sessions.dropEnded);
    app.use('/api/admin', express.json(), require('../../backend/features/admin/routes'));
    app.get('/me', (req, res) => res.sendStatus(req.session.user ? 200 : 401));
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => server.close());
    const base = `http://127.0.0.1:${server.address().port}`;
    const login = async (more) => {
        const answer = await fetch(`${base}/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'staff', password: 'x', ...more }) });
        const cookies = answer.headers.getSetCookie().map((one) => one.split(';')[0]);
        return [answer.status, cookies.find((one) => one.startsWith('connect.sid')), cookies.some((one) => one.startsWith(`${rememberMe.COOKIE}=`))];
    };
    const me = async (cookie) => (await fetch(`${base}/me`, { headers: { cookie } })).status;
    const [status, first] = await login();
    assert.deepEqual([status, await me(first)], [200, 200]);
    between = () => sessions.end(7);
    const [, late] = await login();
    assert.deepEqual([await me(late), await me(first)], [401, 401]);
    // the token of "keep me signed in" would carry the new password, although the old one was typed
    db.all = (sql, params, done) => done(null, [{ password_hash: 'the new one' }]);
    t.mock.method(console, 'warn', nothing);
    const [, kept, token] = await login({ remember: true });
    assert.deepEqual([await me(kept), token], [401, false]);
    between = nothing;
    assert.equal(await me((await login())[1]), 200, 'and the next one works');
    assert.equal((await login({ remember: true }))[2], true, 'and is kept');
});
// <Jun Kai end>
