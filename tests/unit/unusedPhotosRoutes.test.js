// Owner: Role 3, Jun Kai.
// Unit tests for the two routes of the photos that belong to no sign off (backend/features/archive/visitorRoutes.js): who
// may ask, the password before a delete, and the audit line. The handlers run here one after the other as Express would
// run them, on a small database in memory. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('node:vm');
const { memoryDb } = require('./memoryDb');

const PASSWORD = 'a made up one';
const db = memoryDb();
db.exec(`
    CREATE TABLE admin_users (id INTEGER PRIMARY KEY, password_hash TEXT, is_active INTEGER);
    DROP TABLE audit_logs;
    CREATE TABLE audit_logs (id INTEGER PRIMARY KEY, action TEXT, admin_username TEXT, target_type TEXT, target_id INTEGER, ip_address TEXT, user_agent TEXT);
`);
db.add('admin_users', { id: 1, password_hash: PASSWORD, is_active: 1 });
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };

const paths = require('../../backend/core/paths');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'unused-photos-routes-'));
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const auth = require('../../backend/core/auth');
const runner = require('../../backend/features/archive/visitorRunner');
const unusedPhotos = require('../../backend/features/archive/unusedPhotos');
const router = require('../../backend/features/archive/visitorRoutes');

const ROUTE = '/unused-photos';
const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now() + 30 * DAY; // the files are made while the test runs, so for the code they are 30 days old
let made = 0;
let visit = 0;

const stepsOf = (method, url) => router.stack.find((layer) => layer.route && layer.route.path === url && layer.route.methods[method]).route.stack.map((step) => step.handle);
// The answer to one request, after the same steps as in Express
async function ask(method, { body, role = 'system_admin', signedIn = true, session = 'one visit' } = {}) {
    const req = { body, headers: { 'user-agent': 'a browser' }, ip: '::1', sessionID: `${visit} ${session}`, session: signedIn ? { user: { id: 1, username: 'junkai', role } } : {} };
    const res = { statusCode: 200, body: null };
    res.status = (code) => { res.statusCode = code; return res; };
    res.json = (answer) => { res.body = JSON.parse(JSON.stringify(answer)); return res; };
    for (const step of stepsOf(method, ROUTE)) {
        let goOn = false;
        await step(req, res, () => { goOn = true; });
        if (!goOn) break;
    }
    return { status: res.statusCode, ...res.body };
}
const askDelete = (body, more) => ask('delete', { body: { password: PASSWORD, ...body }, ...more });
// the lines that the real logAudit saved, once it is done with all of them
async function auditLines() {
    await db.quiet();
    return (await db.pool.promise().query('SELECT action, admin_username, target_type, target_id FROM audit_logs ORDER BY id'))[0];
}
const deleted = (numbers) => ({ action: 'VISITOR_ARCHIVE_DELETE_PHOTOS', admin_username: 'junkai', target_type: `visitor_archive:${numbers}`, target_id: null });
const started = (photos) => ({ ...deleted(photos), action: 'VISITOR_ARCHIVE_DELETE_PHOTOS_STARTED' });

function photo(used) {
    const time = new Date(NOW - 20 * DAY + ++made).toISOString().replace(/[:.]/g, '-');
    const name = `photos/Mei_Lin_kiosk_${time}.png`;
    fs.writeFileSync(path.join(paths.UPLOADS, name), 'photo');
    if (used) db.add('feedback', { photo_path: name });
    return name;
}
const isThere = (name) => fs.existsSync(path.join(paths.UPLOADS, name));

const printed = [];
test.beforeEach(async (t) => {
    await db.quiet(); // an audit line is saved without waiting for it, so the last test may still be writing one
    printed.length = 0;
    visit++; // a new session, so no wrong password of an earlier test counts
    for (const name of ['log', 'warn', 'error', 'debug']) t.mock.method(console, name, (...parts) => { printed.push(parts.map(String).join(' ')); });
    fs.rmSync(folder, { recursive: true, force: true });
    for (const name of ['photos', 'processed']) fs.mkdirSync(path.join(paths.UPLOADS, name), { recursive: true });
    db.clear();
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
});
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

test('both routes ask for the same sign in and role as deleting an archive file', async () => {
    const guards = stepsOf('delete', '/runs/:id/file').slice(0, -1);
    assert.deepEqual(guards, [auth.requireAuth, auth.requireAdmin]);
    const unused = photo();
    [1, 2, 3].forEach(photo);
    for (const method of ['get', 'delete']) {
        assert.deepEqual(stepsOf(method, ROUTE).slice(0, -1), guards);
        const body = { password: PASSWORD, count: 1 };
        assert.equal((await ask(method, { body, signedIn: false })).status, 401);
        assert.equal((await ask(method, { body, role: 'admin' })).status, 403);
    }
    assert.equal(isThere(unused), true);
    assert.deepEqual(db.asked, [], 'no question to the database and no audit line');
});

test('the page gets the numbers, and a plain "unknown" when the database does not answer', async () => {
    assert.deepEqual(await ask('get'), { status: 200, success: true, state: 'none', count: 0 });
    [1, 2].forEach(photo);
    photo();
    const answer = await ask('get');
    assert.deepEqual([answer.status, answer.success, answer.state, answer.count, answer.bytes], [200, true, 'some', 1, 5]);
    db.before = () => Object.assign(new Error('down'), { code: 'ECONNREFUSED' });
    assert.deepEqual(await ask('get'), { status: 200, success: true, state: 'unknown' });
});

test('while an archive runs nothing is counted and nothing goes, also when it starts or ends during the count', async (t) => {
    [1, 2].forEach(photo);
    const unused = photo();
    let busy = true;
    t.mock.method(runner, 'isBusy', () => busy);
    assert.deepEqual(await ask('get'), { status: 200, success: true, state: 'busy' });
    assert.deepEqual(await askDelete({ count: 1 }), { status: 409, success: false, error: 'Wait until the archive has finished.' });
    for (const before of [true, false]) {
        busy = before;
        db.before = () => { busy = !before; return null; };
        assert.deepEqual(await ask('get'), { status: 200, success: true, state: 'busy' });
    }
    assert.equal(isThere(unused), true);
    db.before = () => null;
    assert.deepEqual(await auditLines(), []);
});

test('a delete needs the right password and the number that was on the page', async () => {
    [1, 2].forEach(photo);
    const unused = photo();
    for (const count of [undefined, null, 0, -1, 1.5, '1']) {
        assert.deepEqual(await askDelete({ count }), { status: 400, success: false, error: 'The number of photos is missing. Refresh the page and try again.' });
    }
    assert.equal((await ask('delete')).status, 400, 'a request without a body');
    assert.deepEqual(await askDelete({ count: 1, password: '' }), { status: 400, success: false, error: 'Enter your password.', field: 'password' });
    assert.deepEqual(await auditLines(), []);
    for (let wrong = 1; wrong <= 4; wrong++) {
        assert.deepEqual(await askDelete({ count: 1, password: 'wrong' }), { status: 403, success: false, error: 'Wrong password.', field: 'password' });
    }
    assert.equal((await askDelete({ count: 1, password: 'wrong' })).status, 429, 'the fifth wrong one locks the password for a minute');
    assert.equal((await askDelete({ count: 1 })).status, 429);
    const wrong = { action: 'VISITOR_ARCHIVE_UNLOCK_FAILED', admin_username: 'junkai', target_type: 'visitor_archive:unused-photos', target_id: null };
    assert.deepEqual(await auditLines(), Array(5).fill(wrong));
    assert.equal(isThere(unused), true);
    assert.equal((await askDelete({ count: 1 }, { session: 'another visit' })).deleted, 1);
    assert.equal(isThere(unused), false);
    assert.deepEqual((await auditLines()).slice(5), [started('1 photo'), deleted('1 deleted, 0 not deleted')]);
});

test('a delete leaves an audit line before the first photo goes and one with the numbers, and the page of the audit logs makes sentences of them', async (t) => {
    [1, 2, 3].forEach(photo);
    const unused = [photo(), photo(), photo()];
    const unlink = fs.promises.unlink;
    const order = [];
    db.before = (sql) => { if (/INSERT INTO audit_logs/.test(sql)) order.push('audit line'); return null; };
    t.mock.method(fs.promises, 'unlink', async (file) => {
        order.push('photo');
        if (path.basename(file) === `${path.basename(unused[1])}.removing`) throw Object.assign(new Error(`EBUSY: ${file}`), { code: 'EBUSY' });
        return unlink(file);
    });
    assert.deepEqual(await askDelete({ count: 3 }), { status: 200, success: true, total: 3, deleted: 2, failed: 1, code: 'EBUSY', kept: 0, left: 0, stopped: null });
    const lines = await auditLines();
    assert.deepEqual(lines, [started('3 photos'), deleted('2 deleted, 1 not deleted')]);
    assert.deepEqual([order[0], order[1], order.at(-1)], ['audit line', 'photo', 'audit line'], 'a server that stops in the middle leaves the first one');
    assert.deepEqual(unused.map(isThere), [false, true, false]);

    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'audit.js'), 'utf8');
    const auditSentence = vm.runInThisContext(`${source}\nauditSentence;`, { filename: 'audit.js' });
    assert.deepEqual(lines.map(auditSentence), [{ text: 'started to delete photos that belong to no submission (3 photos)', known: true },
        { text: 'deleted photos that belong to no submission (2 deleted, 1 not deleted)', known: true }]);
});

test('the last question about a photo sees a save that is still open too, and every connection is given back', async () => {
    const OPEN = 'SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED';
    [1, 2, 3].forEach(photo);
    const unused = [photo(), photo()];
    db.asked.length = 0;
    assert.equal((await askDelete({ count: 2 })).deleted, 2);
    // for each photo two questions as they are, then two that each have the setting right before them
    const asked = db.asked.map(({ sql }) => (sql === OPEN ? 'open' : / LIKE /.test(sql) ? 'question' : '')).filter(Boolean);
    const one = ['question', 'question', 'open', 'question', 'open', 'question'];
    assert.deepEqual(asked, [...one, ...one]);
    assert.equal(db.held, 0);
    assert.deepEqual(unused.map(isThere), [false, false]);

    // no answer to the last question: the photo stays, and the connection does not go back with its setting
    const third = photo();
    let questions = 0;
    db.before = (sql) => (/ LIKE /.test(sql) && ++questions === 3 ? Object.assign(new Error('closed'), { code: 'ECONNRESET' }) : null);
    const answer = await askDelete({ count: 1 });
    db.before = () => null;
    assert.deepEqual([answer.deleted, answer.left, answer.stopped], [0, 1, 'ECONNRESET']);
    assert.deepEqual([db.held, db.destroyed, isThere(third)], [0, 1, true]);
});

test('the audit line keeps both numbers when they are large, although a target is cut after 50 characters', async (t) => {
    t.mock.method(unusedPhotos, 'remove', async () => ({ total: 188887, deleted: 88888 }));
    assert.equal((await askDelete({ count: 188887 })).status, 200);
    assert.deepEqual(await auditLines(), [deleted('88888 deleted, 99999 not deleted')]);
});

test('a delete that is refused leaves no audit line, because nothing was deleted', async () => {
    photo(true);
    const unused = [photo(), photo()];
    assert.equal((await askDelete({ count: 2 })).status, 409, 'the database knows less than half');
    [1, 2].forEach(photo);
    assert.deepEqual(await askDelete({ count: 1 }), { status: 409, success: false, error: 'There are 2 such photos now, not 1. Nothing was deleted. Close this window and look at the new number first.' });
    db.before = (sql) => (/feedback/.test(sql) ? Object.assign(new Error('down'), { code: 'ECONNREFUSED' }) : null);
    assert.equal((await askDelete({ count: 2 })).status, 503);
    assert.deepEqual(unused.map(isThere), [true, true]);
    db.before = () => null;
    assert.deepEqual(await auditLines(), []);
});

test('no answer, audit line or line of the log holds the name of a visitor', async () => {
    [1, 2].forEach(photo);
    photo();
    const answers = [await ask('get'), await askDelete({ count: 1 }), await askDelete({ count: 1 })];
    assert.deepEqual(answers.map((answer) => answer.status), [200, 200, 404]);
    const lines = await auditLines();
    assert.equal(lines.length, 2);
    assert.doesNotMatch(JSON.stringify([answers, lines, printed]), /Mei|Lin|kiosk/i);
    assert.equal(printed.length, 1);
});
// <Jun Kai end>
