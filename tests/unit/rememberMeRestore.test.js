// Owner: Role 3, Jun Kai.
// Unit tests for the sign-in that a "keep me signed in" token brings back (restore in backend/core/rememberMe.js), for
// what the login page is told and does with it (tryRememberedSignIn in frontend/admin/js/core.js) and for the sign-in
// while the database does not answer (loginUser in backend/core/auth.js). The database is a stand-in and the tokens
// file sits in a temp folder, so no database is opened and backend/data is never touched.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const DIR =fs.mkdtempSync(path.join(os.tmpdir(), 'remember-restore-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
// what the database answers next, and every question it was asked
const database = { answer: (done) => done(null, []), asked: [] };
const ask = (sql, params, done) => { database.asked.push({ sql, params }); database.answer(done); };
stub('../../backend/core/db', { all: ask, get: ask, run: ask });
stub('../../backend/core/paths', { ...require('../../backend/core/paths'), dataFile: (name) => path.join(DIR, name) });
stub('../../backend/features/assets/bluetooth', { isDeviceNearby: () => false });
const rememberMe = require('../../backend/core/rememberMe');
const auth = require('../../backend/core/auth');

const FILE = path.join(DIR, 'remember-tokens.json');
const STORED_HASH = 'stored-password-hash-of-the-account';
const ACCOUNT = { id: 7, username: 'staff', role: 'admin', password_hash: STORED_HASH };
const failure = (code, more = {}) => Object.assign(new Error(`connect ${code} 127.0.0.1:3306`), { code }, more);

// one token of account 7 in the tokens file, valid for another hour
function seed(token, { expiresAt } = {}) {
    const now = Date.now();
    const record = {
        hash: rememberMe.sha256(token), userId: 7, username: 'staff', passwordMark: rememberMe.passwordMark(STORED_HASH),
        createdAt: new Date(now).toISOString(), expiresAt: expiresAt || new Date(now + 60 * 60 * 1000).toISOString()
    };
    fs.writeFileSync(FILE, JSON.stringify([record]));
    database.asked = [];
    return record;
}
const saved = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));

// one request of a browser that holds the token and has no signed-in session
function visit(token) {
    const cleared = [];
    const req = {
        headers: { cookie: `${rememberMe.COOKIE}=${token}` }, secure: false,
        session: { regenerate(done) { this.fresh = true; done(null); } }
    };
    const res = { clearCookie: (name, options) => cleared.push({ name, options }) };
    return new Promise((resolve) => rememberMe.restore(req, res, () => resolve({ session: req.session, cleared, req })));
}

test('a database error signs nobody in and keeps the token record and the cookie', async () => {
    const errors = [
        failure('ECONNREFUSED'), failure('ETIMEDOUT'), failure('PROTOCOL_CONNECTION_LOST', { fatal: true }),
        failure('ER_ACCESS_DENIED_ERROR'), new Error('no code on this one')
    ];
    for (const error of errors) {
        const record = seed('token-a');
        database.answer = (done) => done(error);
        const { session, cleared } = await visit('token-a');
        assert.equal(session.user, undefined, `${error.code}: nobody is signed in`);
        assert.equal(session.fresh, undefined, `${error.code}: no new session is made`);
        assert.deepEqual(saved(), [record], `${error.code}: the token record stays`);
        assert.deepEqual(cleared, [], `${error.code}: the cookie stays`);
        assert.equal(database.asked.length, 1, 'the account was asked for once');
    }
});

test('a database error wins over rows that came with it', async () => {
    const record = seed('token-a');
    database.answer = (done) => done(failure('ECONNRESET'), [ACCOUNT]);
    const { session, cleared } = await visit('token-a');
    assert.equal(session.user, undefined, 'an answer with an error is not trusted');
    assert.deepEqual(saved(), [record]);
    assert.deepEqual(cleared, []);
});

test('the same token signs the admin back in once the database answers again', async () => {
    const record = seed('token-a');
    database.answer = (done) => done(failure('ECONNREFUSED'));
    assert.equal((await visit('token-a')).session.user, undefined);
    database.answer = (done) => done(null, [ACCOUNT]);
    const { session } = await visit('token-a');
    assert.deepEqual(session.user, { id: 7, username: 'staff', role: 'admin' });
    assert.equal(session.rememberUntil, record.expiresAt);
});

test('an account that is gone or inactive still loses its token and its cookie', async () => {
    // the query only finds an active account that is not deleted, so both cases answer no row
    for (const rows of [[], undefined, null]) {
        seed('token-a');
        database.answer = (done) => done(null, rows);
        const { session, cleared } = await visit('token-a');
        assert.equal(session.user, undefined);
        assert.deepEqual(saved(), [], 'the token record is deleted');
        assert.equal(cleared.length, 1);
        assert.equal(cleared[0].name, rememberMe.COOKIE);
        assert.equal(cleared[0].options.path, '/api/admin');
    }
    assert.match(database.asked[0].sql, /is_active = 1 AND is_deleted = 0/);
    assert.deepEqual(database.asked[0].params, [7]);
});

test('a changed password still ends the token', async () => {
    seed('token-a');
    database.answer = (done) => done(null, [{ ...ACCOUNT, password_hash: 'a-newer-password-hash' }]);
    const { session, cleared } = await visit('token-a');
    assert.equal(session.user, undefined);
    assert.deepEqual(saved(), []);
    assert.equal(cleared.length, 1);
});

test('a valid account is still signed back in with a new session, and its token stays', async () => {
    const record = seed('token-a');
    database.answer = (done) => done(null, [ACCOUNT]);
    const { session, cleared } = await visit('token-a');
    assert.deepEqual(session.user, { id: 7, username: 'staff', role: 'admin' });
    assert.equal(session.fresh, true, 'a new session id');
    assert.equal(typeof session.signInPlace, 'number');
    assert.equal(session.rememberUntil, record.expiresAt);
    assert.deepEqual(saved(), [record]);
    assert.deepEqual(cleared, []);
    assert.equal(database.asked.length, 1, 'the account is checked in the database every time');
});

test('an unknown or expired token never reaches the database and signs nobody in', async () => {
    seed('token-a');
    database.answer = (done) => done(null, [ACCOUNT]);
    const unknown = await visit('some-other-token');
    assert.equal(unknown.session.user, undefined);
    assert.equal(unknown.cleared.length, 1);
    // seed() empties the list of questions, so each count is read right after its own visit
    assert.equal(database.asked.length, 0, 'an unknown token asks the database nothing');
    seed('token-a', { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const expired = await visit('token-a');
    assert.equal(expired.session.user, undefined);
    assert.equal(expired.cleared.length, 1);
    assert.equal(database.asked.length, 0, 'an expired token asks the database nothing');
});

// a visit that counts every next() and holds the database answer until the test gives it
function heldVisit(token, { regenError = null } = {}) {
    const cleared = [];
    let calls = 0, reply = null, wentOn;
    const on = new Promise((resolve) => { wentOn = resolve; });
    database.answer = (done) => { reply = done; };
    const req = {
        headers: { cookie: `${rememberMe.COOKIE}=${token}` }, secure: false,
        session: { regenerate(done) { this.fresh = true; done(regenError); } }
    };
    const res = { clearCookie: (name, options) => cleared.push({ name, options }) };
    rememberMe.restore(req, res, () => { calls++; wentOn(); });
    return { req, cleared, on, calls: () => calls, answer: (...args) => reply(...args) };
}
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('a database that hangs past the limit signs nobody in, keeps the token and goes on once', { timeout: 3000 }, async (t) => {
    t.after(() => { rememberMe.restoreWait.ms = rememberMe.RESTORE_WAIT_MS; });
    assert.equal(rememberMe.RESTORE_WAIT_MS, 3000);
    rememberMe.restoreWait.ms = 30;
    const late = [['a good account', [null, [ACCOUNT]]], ['no account', [null, []]], ['an error', [failure('ECONNREFUSED')]]];
    for (const [what, args] of late) {
        const record = seed('token-a');
        const v = heldVisit('token-a');
        await v.on;
        assert.equal(v.calls(), 1, `${what}: the request goes on after the limit`);
        assert.equal(v.req.rememberUnchecked, true, `${what}: the login page will hear that the check could not be made`);
        // the late answer must change nothing at all
        v.answer(...args);
        await pause(20);
        assert.equal(v.calls(), 1, `${what}: no second next()`);
        assert.equal(v.req.session.user, undefined, `${what}: nobody is signed in`);
        assert.equal(v.req.session.fresh, undefined, `${what}: no new session is made`);
        assert.deepEqual(saved(), [record], `${what}: the token record stays`);
        assert.deepEqual(v.cleared, [], `${what}: the cookie is not touched`);
    }
});

test('an answer in time stops the limit, so the request goes on only once', { timeout: 3000 }, async (t) => {
    t.after(() => { rememberMe.restoreWait.ms = rememberMe.RESTORE_WAIT_MS; });
    rememberMe.restoreWait.ms = 40;
    for (const [what, args, user] of [['a good account', [null, [ACCOUNT]], 'staff'], ['no account', [null, []], undefined], ['an error', [failure('ETIMEDOUT')], undefined]]) {
        seed('token-a');
        const v = heldVisit('token-a');
        v.answer(...args);
        await v.on;
        await pause(80);
        assert.equal(v.calls(), 1, `${what}: the limit does not call next() again`);
        assert.equal(v.req.session.user ? v.req.session.user.username : undefined, user, what);
        assert.equal(v.req.rememberUnchecked, what === 'an error' ? true : undefined, `${what}: only an error is a check that could not be made`);
    }
});

test('a new session that cannot be made signs nobody in and keeps the token', { timeout: 3000 }, async () => {
    const record = seed('token-a');
    const v = heldVisit('token-a', { regenError: new Error('the session store failed') });
    v.answer(null, [ACCOUNT]);
    await v.on;
    assert.equal(v.calls(), 1);
    assert.equal(v.req.session.user, undefined, 'nobody is signed in');
    assert.deepEqual(saved(), [record], 'the token record stays');
    assert.deepEqual(v.cleared, [], 'the cookie stays');
});

// sets a limit of ms for restore and counts its timers of that length that were set and not stopped yet
function watchLimit(t, ms) {
    const realSet = global.setTimeout, realClear = global.clearTimeout, open = new Set(), answer = database.answer;
    global.setTimeout = (run, wait, ...rest) => { const id = realSet(run, wait, ...rest); if (wait === ms) open.add(id); return id; };
    global.clearTimeout = (id) => { open.delete(id); return realClear(id); };
    t.after(() => {
        global.setTimeout = realSet;
        global.clearTimeout = realClear;
        for (const id of open) realClear(id);
        rememberMe.restoreWait.ms = rememberMe.RESTORE_WAIT_MS;
        database.answer = answer;
    });
    rememberMe.restoreWait.ms = ms;
    return () => open.size;
}

test('an answer in time stops the timer of the limit', { timeout: 3000 }, async (t) => {
    const open = watchLimit(t, 43210);
    for (const [what, args] of [['a good account', [null, [ACCOUNT]]], ['no account', [null, []]], ['an error', [failure('ETIMEDOUT')]]]) {
        seed('token-a');
        const v = heldVisit('token-a');
        assert.equal(open(), 1, `${what}: the limit is set while the check waits`);
        v.answer(...args);
        await v.on;
        assert.equal(open(), 0, `${what}: the limit is stopped`);
    }
});

test('a database call that throws signs nobody in at once, keeps the token and stops the limit', { timeout: 3000 }, (t) => {
    const open = watchLimit(t, 43210);
    const record = seed('token-a');
    database.answer = () => { throw failure('ECONNREFUSED'); };
    const cleared = [];
    let calls = 0;
    const req = { headers: { cookie: `${rememberMe.COOKIE}=token-a` }, secure: false, session: { regenerate(done) { this.fresh = true; done(null); } } };
    rememberMe.restore(req, { clearCookie: (name) => cleared.push(name) }, () => { calls++; });
    assert.equal(calls, 1, 'the request goes on at once, without waiting for the limit');
    assert.equal(req.rememberUnchecked, true, 'the login page will hear that the check could not be made');
    assert.equal(req.session.user, undefined);
    assert.equal(req.session.fresh, undefined);
    assert.deepEqual(saved(), [record], 'the token record stays');
    assert.deepEqual(cleared, [], 'the cookie stays');
    assert.equal(open(), 0, 'the limit is stopped');
});

// ---------------------------------------------------------------- what the login page is told, and what it does
// GET /api/admin/remember, asked with the request that restore has just seen
const pageAsks = rememberMe.router.stack[0].route.stack[0].handle;
function answerTo(req) {
    const res = { code: 200, status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
    pageAsks(req, res);
    return { status: res.code, body: res.body };
}
const ENDED = { status: 401, body: { success: false, error: 'Not signed in on this browser' } };

test('while the account cannot be checked the page is told so, and is not told that the sign-in ended', async () => {
    seed('token-a');
    database.answer = (done) => done(failure('ECONNREFUSED'));
    const { req } = await visit('token-a');
    assert.deepEqual(answerTo(req), { status: 503, body: { success: false, unchecked: true, error: 'The sign in could not be checked' } });
    assert.equal(req.session.user, undefined, 'the answer signs nobody in');
});

test('an ended token, an unknown token and a browser with no token are still told that nobody is signed in', async () => {
    // the database does not answer for any of these: only a token that is still good may hear about it
    database.answer = (done) => done(failure('ECONNREFUSED'));
    seed('token-a');
    assert.deepEqual(answerTo((await visit('some-other-token')).req), ENDED, 'an unknown token');
    assert.equal(database.asked.length, 0, 'an unknown token asks the database nothing');
    seed('token-a', { expiresAt: new Date(Date.now() - 1000).toISOString() });
    assert.deepEqual(answerTo((await visit('token-a')).req), ENDED, 'an expired token');
    assert.equal(database.asked.length, 0, 'an expired token asks the database nothing');
    assert.deepEqual(answerTo({ headers: {}, session: {} }), ENDED, 'no token');
    assert.deepEqual(answerTo({ headers: {} }), ENDED, 'no session at all');
    // the database answers that the account is gone: that is an end, not a check that could not be made
    seed('token-a');
    database.answer = (done) => done(null, []);
    assert.deepEqual(answerTo((await visit('token-a')).req), ENDED, 'an account that is gone');
});

test('a signed-in browser is answered with its account, and a mark from the browser itself counts for nothing', async () => {
    const record = seed('token-a');
    database.answer = (done) => done(null, [ACCOUNT]);
    const { req } = await visit('token-a');
    assert.deepEqual(answerTo(req), { status: 200, body: { success: true, user: { id: 7, username: 'staff', role: 'admin' }, rememberUntil: record.expiresAt } });
    assert.deepEqual(answerTo({ headers: {}, session: {}, query: { rememberUnchecked: 'true' }, body: { rememberUnchecked: true } }), ENDED);
    // the mark counts only for a browser that is not signed in, and only as the value true that restore sets
    assert.equal(answerTo(Object.assign(req, { rememberUnchecked: true })).status, 200, 'a signed-in browser is never told that its sign-in could not be checked');
    assert.deepEqual(answerTo({ headers: {}, session: {}, rememberUnchecked: 'true' }), ENDED, 'a mark that is not the value true');
});

const CORE = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/core.js'), 'utf8');
const cutPage = (name) => new RegExp('(?:async )?function ' + name + '\\([^)]*\\) \\{[\\s\\S]*?\\n\\}').exec(CORE)[0];
const answered = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

// the login page of a browser that chose "keep me signed in", with the real functions of core.js
function loginPage(answer) {
    const store = { adminRememberHint: JSON.stringify({ username: 'staff', until: new Date(Date.now() + 60 * 60 * 1000).toISOString() }) };
    const fields = { username: { value: '' }, password: { focused: 0, focus() { this.focused++; } } };
    const page = { notes: [], asked: [], signedIn: [], started: [] };
    const ctx = vm.createContext({
        localStorage: { getItem: (key) => (key in store ? store[key] : null), removeItem: (key) => { delete store[key]; } },
        document: { getElementById: (id) => fields[id] || null },
        fetch: async (url) => { page.asked.push(url); return answer(); },
        showLoginNote: (text) => page.notes.push(text),
        finishAdminSignIn: async (user, until) => { page.signedIn.push({ user, until }); },
        initActivityTracking: () => page.started.push('activity'),
        startSessionMonitoring: () => page.started.push('monitoring')
    });
    vm.runInContext([cutPage('adminRememberHint'), cutPage('clearAdminRememberHint'), cutPage('tryRememberedSignIn')].join('\n'), ctx);
    return { ...page, fields, hint: () => store.adminRememberHint || null, load: () => vm.runInContext('tryRememberedSignIn()', ctx) };
}

test('the login page keeps its note of the 1 day sign-in when the check could not be made, and asks once', async () => {
    const page = loginPage(() => answered(503, { success: false, unchecked: true, error: 'The sign in could not be checked' }));
    const before = page.hint();
    await page.load();
    assert.equal(page.hint(), before, 'the note of this browser stays, so a reload can sign in once the database is back');
    assert.deepEqual(page.notes, [
        'Signing you in as staff',
        'Your 1 day sign in could not be checked in the database. It is kept. Reload this page once the database works again.'
    ]);
    assert.equal(page.fields.username.value, 'staff');
    assert.equal(page.fields.password.focused, 0, 'a password cannot sign in now either, so the page does not ask for one');
    assert.deepEqual(page.asked, ['/api/admin/remember'], 'one question, no loop');
    assert.deepEqual(page.signedIn, [], 'nobody is signed in');
    assert.deepEqual(page.started, []);
    // a second load of the page asks again and, with the database back, signs in
    const later = loginPage(() => answered(200, { success: true, user: { id: 7, username: 'staff', role: 'admin' }, rememberUntil: 'until' }));
    await later.load();
    assert.deepEqual(later.signedIn, [{ user: { id: 7, username: 'staff', role: 'admin' }, until: 'until' }]);
    assert.deepEqual(later.notes, ['Signing you in as staff', '']);
    assert.deepEqual(later.started, ['activity', 'monitoring']);
});

test('the login page still forgets the 1 day sign-in when the server says it ended, or answers anything else', async () => {
    const answers = [
        answered(401, { success: false, error: 'Not signed in on this browser' }),
        answered(503, { success: false, error: 'Service unavailable' }),
        answered(503, { success: false, unchecked: 'yes' }),
        answered(500, { success: false, unchecked: true }),
        answered(200, { success: false, unchecked: true })
    ];
    for (const answer of answers) {
        const page = loginPage(() => answer);
        await page.load();
        const said = `${answer.status} ${JSON.stringify(await answer.json())}`;
        assert.equal(page.hint(), null, `${said}: the note of this browser is gone`);
        assert.equal(page.notes[1], 'Your 1 day sign in has ended. Enter your password to sign in again.', said);
        assert.equal(page.fields.password.focused, 1, said);
        assert.deepEqual(page.signedIn, [], said);
    }
});

// ---------------------------------------------------------------- the sign-in itself
const login = (username, password) => new Promise((resolve) => auth.loginUser(username, password, (error, user) => resolve({ error, user })));

test('signing in while the database does not answer fails: no account is handed out', async (t) => {
    t.mock.method(console, 'error', () => {});
    t.mock.method(console, 'log', () => {});
    for (const error of [failure('ECONNREFUSED'), failure('ETIMEDOUT'), failure('PROTOCOL_CONNECTION_LOST', { fatal: true })]) {
        database.answer = (done) => done(error);
        const result = await login('systemadmin', 'the-right-password');
        assert.equal(result.user, null, `${error.code}: no user`);
        assert.equal(result.error, error, 'the database error is handed on, and the route answers 401 for any error');
    }
    // an answer with no row is a wrong sign-in, never a pass
    database.answer = (done) => done(null, undefined);
    const none = await login('systemadmin', 'the-right-password');
    assert.equal(none.user, null);
    assert.equal(none.error.message, 'Invalid username or password');
});
// <Jun Kai end>
