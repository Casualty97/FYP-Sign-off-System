// Owner: Role 3, Jun Kai.
// Unit tests for the sign-in that a "keep me signed in" token brings back (restore in backend/core/rememberMe.js) and
// for the sign-in while the database does not answer (loginUser in backend/core/auth.js). The database is a stand-in
// and the tokens file sits in a temp folder, so no database is opened and backend/data is never touched.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'remember-restore-'));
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
    return new Promise((resolve) => rememberMe.restore(req, res, () => resolve({ session: req.session, cleared })));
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
    assert.equal(typeof session.signedInAt, 'number');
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
    seed('token-a', { expiresAt: new Date(Date.now() - 1000).toISOString() });
    const expired = await visit('token-a');
    assert.equal(expired.session.user, undefined);
    assert.equal(expired.cleared.length, 1);
    assert.equal(database.asked.length, 0);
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
