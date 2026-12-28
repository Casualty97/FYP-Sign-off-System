// Owner: Role 3, Jun Kai.
// Unit tests for two admins who work with the Visitor Data Archive at the same time: one deletes an archive file while the
// other deletes its records, and one starts an archive while the other changes what happens to the leaves on the tree.
// The real routes run on a small SQLite file (helpers/archiveDb.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { archiveDb, errorOf, fasterClock } = require('./helpers/archiveDb');
const { request } = require('./helpers/kioskRoutes');
const wait = fasterClock(100); // half a second of the code is 5 ms here
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'two-admins-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
for (const name of Object.keys(require.cache)) if (name.includes(`${path.sep}backend${path.sep}`)) delete require.cache[name];
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const ZIPS = path.join(folder, 'zips');
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const settings = require('../../backend/config/defaults/visitor-archive-settings.json');
const runner = require('../../backend/features/archive/visitorRunner');
const deletedCounts = require('../../backend/features/archive/deletedCounts');
const oneDeletion = require('../../backend/features/archive/oneDeletion');
const writer = require('../../backend/features/archive/visitorWriter');
const router = require('../../backend/features/archive/visitorRoutes');
const app = require('express')().use(require('express').json()).use((req, res, next) => { req.session = req.socket.testSession; req.sessionID = String(req.session.visits); next(); }).use('/api', router);
test.after(() => db.end());

const PASSWORD = 'a made up one', WHEN = '2020-06-10 03:00:00';
db.exec('CREATE TABLE admin_users (id INTEGER PRIMARY KEY, password_hash TEXT, is_active INTEGER)');
db.add('admin_users', { id: 1, password_hash: PASSWORD, is_active: 1 });
const save = (more) => fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), JSON.stringify({ ...settings, folder: ZIPS, ...more }));

function fresh() {
    db.comeBack();
    db.before = () => null;
    db.open = false;
    db.names.clear();
    db.ahead = 0;
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users; DELETE FROM audit_logs');
    for (const dir of [ZIPS, paths.DATA]) { fs.rmSync(dir, { recursive: true, force: true }); fs.mkdirSync(dir, { recursive: true }); }
    save();
    for (let id = 1; id <= 3; id++) {
        db.add('users', { id, name: `Visitor ${id}`, created_at: WHEN, last_visit: WHEN });
        db.add('feedback', { id, user_id: id, comment: `pledge ${id}`, metadata: '{}', created_at: WHEN });
    }
}
let visits = 0;
const ask = (method, url, body) => { visits++; return request({ app }, method, `/api${url}`, { body, session: { user: { id: 1, username: 'staff', role: 'system_admin' }, visits }, waitMs: 6000000 }); };
const ended = async () => { for (const end = Date.now() + 8000; runner.isBusy(); await wait(5)) if (Date.now() > end) throw new Error('the run did not end'); };
// a busy PC needs longer than a few milliseconds, so a test waits for the thing itself
const until = async (came) => { for (const end = Date.now() + 20000; !came(); await wait(1)) if (Date.now() > end) throw new Error('it did not come'); };
const START = { password: PASSWORD, types: ['feedback'], feedbackBefore: '2021-01-01', deleteAfter: true };
const archives = () => db.rows('SELECT id FROM visitor_archives').length;
const zips = () => fs.readdirSync(ZIPS).filter((name) => name.endsWith('.zip')).length;

// a saved archive file whose three records are still in the database
async function saved() {
    fresh();
    const { status, body } = await ask('POST', '/runs', { ...START, deleteAfter: false });
    assert.equal(status, 202);
    await ended();
    assert.deepEqual((await ask('GET', `/runs/${body.runId}/copies`)).body, { success: true, there: 3, total: 3 });
    return body.runId;
}
const removeFile = (id, more, password = PASSWORD) => ask('DELETE', `/runs/${id}/file`, { password, ...more });
const stateOf = (id) => db.rows('SELECT file_state FROM visitor_archives WHERE id = ?', id)[0].file_state;

test('the records were deleted after the window said that they are still there: the only copy stays', async () => {
    const id = await saved();
    db.exec('DELETE FROM feedback WHERE id = 2');
    const refused = await removeFile(id, { there: 3 });
    assert.deepEqual([refused.status, stateOf(id), zips()], [409, 'present', 1]);
    assert.equal(refused.body.error, 'Records of this file are not in the database any more, so this file may be the only copy left. Nothing was deleted.');
    assert.equal(db.rows("SELECT action FROM audit_logs WHERE action LIKE '%DELETE_FILE%'").length, 0);
    // the window that was opened again says it, so now staff decide
    assert.deepEqual((await ask('GET', `/runs/${id}/copies`)).body, { success: true, there: 2, total: 3 });
    assert.deepEqual([(await removeFile(id, { there: 2 })).status, stateOf(id), zips()], [200, 'deleted', 0]);
});

test('nothing changed since the window looked: the file goes', async () => {
    const id = await saved();
    assert.deepEqual([(await removeFile(id, { there: 3 })).status, stateOf(id), zips()], [200, 'deleted', 0]);
});

test('the records are being deleted at this moment: the file waits for the end of that deletion', async (t) => {
    clockStands(t);
    const id = await saved();
    let end;
    const held = new Promise((resolve) => { db.onCommit = (commit, rollback) => { end = { commit, rollback }; resolve(); }; });
    const deletion = new Promise((resolve) => { deletedCounts.deleteWhere('feedback', 'id IN (?)', [[1, 2, 3]], resolve); });
    await held;
    const answer = removeFile(id, { there: 3 });
    await wait(12);
    assert.equal(zips(), 1, 'it waits');
    end.commit();
    const refused = await answer;
    assert.deepEqual([refused.status, zips(), db.rows('SELECT id FROM feedback').length], [409, 1, 0]);
    assert.match(refused.body.error, /may be the only copy left/);
    await deletion;

    // that deletion was taken back: the records are there, so the file may go
    const other = await saved();
    const turn = await takeTurn(oneDeletion.ofRun);
    const later = removeFile(other, { there: 3 });
    await wait(12);
    assert.equal(zips(), 1);
    turn.end();
    assert.deepEqual([(await later).status, zips()], [200, 0]);
});

// somebody deletes something until end() is called
async function takeTurn(kind) {
    let end;
    const over = new Promise((resolve) => { end = resolve; });
    await new Promise((resolve, reject) => { kind(() => { resolve(); return over; }).catch(reject); });
    return { end };
}
const deleteRecords = (ids = [1, 2, 3]) => new Promise((resolve) => { deletedCounts.deleteWhere('feedback', 'id IN (?)', [ids], (error, count) => resolve(error ? deletedCounts.deleteFailure(error) || error : count)); });
// a slow PC is no long wait: the clock of the waits stands still
const clockStands = (t) => { const now = performance.now(); t.mock.method(performance, 'now', () => now); };
const signOffs = () => db.rows('SELECT id FROM feedback').length;
// after a lost turn nobody knows whose time stands there, so it stays, and the records wait until it is 10 seconds old
const anHourLater = () => db.exec("UPDATE visitor_archives SET file_deleted_at = datetime(file_deleted_at, '-1 hour')");

test('a deletion that takes long: the file is not deleted, and the answer says why', async () => {
    const id = await saved();
    const turn = await takeTurn(oneDeletion.ofRun);
    assert.deepEqual([...db.names.keys()], ['deletion'], 'the same name on every server');
    const refused = await removeFile(id, { there: 3 });
    assert.deepEqual([refused.status, refused.body.error, zips()], [409, 'The records in this file may be deleted right now, so the file was not deleted. Try again in a minute.', 1]);
    assert.deepEqual([await deleteRecords(), signOffs()], [{ status: 409, message: 'Other records or an archive file are being deleted right now, so nothing was deleted. Try again in a minute.' }, 3]);
    turn.end();
    await wait(5);
    assert.equal(db.names.size, 0, 'the turn is over');
    assert.deepEqual([await deleteRecords(), signOffs()], [3, 0]);
});

test('the file and its records are deleted at the same moment: one of them always stays', async (t) => {
    clockStands(t);
    const seen = new Set();
    for (let trial = 0; trial < 24 || (seen.size < 2 && trial < 200); trial++) { // a busy PC needs more tries for both orders
        const id = await saved();
        const file = async (ms) => { await wait(ms); return removeFile(id, { there: 3 }); }, records = async (ms) => { await wait(ms); return deleteRecords(); };
        const [one, other] = trial % 2 ? await Promise.all([file(0), records(trial)]) : (await Promise.all([records(trial / 4), file(0)])).reverse();
        assert.deepEqual([zips() + (signOffs() ? 1 : 0), signOffs() % 3], [1, 0], `trial ${trial}: ${one.status} ${JSON.stringify(other)}`);
        assert.ok(zips() ? one.status === 409 && other === 3 : one.status === 200 && other.status === 409, `trial ${trial}`);
        seen.add(zips());
    }
    assert.equal(seen.size, 2, 'both orders came');
});

test('the archive file went a few seconds ago: who deletes the records is told first, for ten seconds', async (t) => {
    clockStands(t); // the clock of these tests is faster than the one of MySQL here
    const id = await saved();
    assert.equal((await removeFile(id, { there: 3 })).status, 200);
    const TOLD = { status: 409, message: 'An archive file was deleted a few seconds ago, and these records may have been in it. So nothing was deleted now. Look at the Visitor Data Archive page, then try again.' };
    const went = (seconds) => db.exec(`UPDATE visitor_archives SET file_deleted_at = '${new Date(Date.now() + seconds * 1000).toISOString().slice(0, 19).replace('T', ' ')}'`);
    for (const seconds of [0, -10, 5]) {
        went(seconds);
        assert.deepEqual([await deleteRecords([1]), signOffs()], [TOLD, 3], `${seconds}`);
    }
    // long ago, or by a clock that was ahead
    for (const [row, seconds] of [[1, -12], [2, 3600]]) {
        went(seconds);
        assert.equal(await deleteRecords([row]), 1, `${seconds}`);
    }
    // an archive that runs has these records in its own file
    t.mock.restoreAll();
    went(0);
    save({ leaves: 'keep' });
    assert.equal((await ask('POST', '/runs', { ...START, leaves: 'keep' })).status, 202);
    await ended();
    assert.deepEqual([signOffs(), zips()], [0, 1]);
});

test('the ten seconds count from the press: a file that went while the deletion of records waited counts too', async () => {
    for (const [seconds, stays] of [[-10, 3], [30, 3], [65, 3], [80, 0]]) {
        await saved();
        const turn = await takeTurn(oneDeletion.ofRun);
        const pressed = deleteRecords();
        await wait(5);
        db.exec(`UPDATE visitor_archives SET file_deleted_at = '${new Date(Date.now() + seconds * 1000).toISOString().slice(0, 19).replace('T', ' ')}'`);
        turn.end();
        const answer = await pressed;
        assert.deepEqual([signOffs(), answer.status || answer], [stays, stays ? 409 : 3], `${seconds}`);
    }
});

test('one clock counts for all servers: the one of MySQL', async () => {
    for (const ahead of [-3600 * 1000, 3600 * 1000]) {
        const id = await saved();
        db.ahead = ahead;
        assert.equal((await removeFile(id, { there: 3 })).status, 200);
        assert.deepEqual([(await deleteRecords()).status, signOffs()], [409, 3], `${ahead}`);
    }
});

test('the server stops right after the file went: the time is there already, so the records are not deleted next', async (t) => {
    const id = await saved();
    const rm = fs.promises.rm;
    let then;
    t.mock.method(fs.promises, 'rm', async (...args) => { then = then || db.rows('SELECT file_state, file_deleted_at FROM visitor_archives WHERE id = ?', id)[0]; return rm(...args); });
    assert.equal((await removeFile(id, { there: 3 })).status, 200);
    assert.deepEqual([then.file_state, /^20/.test(then.file_deleted_at)], ['present', true]);
    t.mock.restoreAll();

    // the file stays: then no time stays either, so nobody is told that a file went
    const other = await saved();
    const time = () => db.rows('SELECT file_deleted_at FROM visitor_archives WHERE id = ?', other)[0].file_deleted_at;
    t.mock.method(fs.promises, 'rm', async () => { throw Object.assign(new Error('held'), { code: 'EBUSY' }); });
    assert.deepEqual([(await removeFile(other, { there: 3 })).status, time(), zips()], [500, null, 1]);
    t.mock.restoreAll();
    assert.deepEqual([(await removeFile(other, { there: 4 })).status, time(), zips()], [409, null, 1]);
    // only its checksum file is held: the zip is gone, and that is what the answer says
    t.mock.method(fs.promises, 'rm', async (file, ...more) => { if (String(file).endsWith('.sha256')) throw Object.assign(new Error('held'), { code: 'EBUSY' }); return rm(file, ...more); });
    assert.deepEqual([(await removeFile(other, { there: 3 })).status, zips(), stateOf(other)], [200, 0, 'deleted']);
    assert.ok(time());
    t.mock.restoreAll();
    assert.deepEqual([(await deleteRecords()).status, signOffs()], [409, 3]);
});

test('the server stopped before the file went: nobody says that it was deleted', async (t) => {
    const id = await saved();
    let end;
    const stopped = new Promise((begun) => { t.mock.method(fs.promises, 'rm', () => new Promise((resolve, reject) => { end = reject; begun(); })); });
    const removal = removeFile(id, { there: 3 });
    await stopped; // the server is gone here
    db.names.clear();
    const refused = await deleteRecords();
    assert.deepEqual([refused.status, signOffs(), zips()], [409, 3, 1]);
    assert.equal(refused.message, 'A few seconds ago somebody wanted to delete an archive file, and it is not known whether it is still there. These records may be in it. So nothing was deleted now. Look at the Visitor Data Archive page, then try again.');
    // another file surely went: that is said first
    const other = db.add('visitor_archives', { started_at: WHEN, trigger_type: 'manual', started_by: 'staff', status: 'saved', stage: 'finished', folder: ZIPS, file_name: 'other.zip', file_state: 'expired' });
    db.exec(`UPDATE visitor_archives SET file_deleted_at = (SELECT file_deleted_at FROM visitor_archives WHERE id = ${id}) WHERE id = ${other}`);
    assert.match((await deleteRecords()).message, /^An archive file was deleted a few seconds ago/);
    end(errorOf('EBUSY'));
    await removal;
});

test('reading whose the file is takes long and the turn is lost meanwhile: the file stays', async (t) => {
    const leftFiles = require('../../backend/features/archive/leftFiles'), whose = leftFiles.whose;
    const id = await saved();
    let answer;
    t.mock.method(leftFiles, 'whose', async (...all) => {
        // the connection that kept the turn is gone, and 15 seconds later another admin deletes the three records
        db.names.clear();
        db.exec("UPDATE visitor_archives SET file_deleted_at = '2026-01-01 00:00:00'");
        answer = await deleteRecords();
        return whose(...all);
    });
    const refused = await removeFile(id, { there: 3 });
    assert.deepEqual([answer, refused.status, zips(), stateOf(id)], [3, 409, 1, 'present'], 'the only copy');
});

test('the turn is lost right before the file goes: the time is new, so the records stay', async (t) => {
    const leftFiles = require('../../backend/features/archive/leftFiles'), whose = leftFiles.whose, rm = fs.promises.rm;
    const id = await saved();
    let answer;
    t.mock.method(leftFiles, 'whose', async (...all) => { db.exec("UPDATE visitor_archives SET file_deleted_at = '2026-01-01 00:00:00'"); return whose(...all); });
    t.mock.method(fs.promises, 'rm', async (...all) => { if (!answer) { db.names.clear(); answer = await deleteRecords(); } return rm(...all); });
    assert.equal((await removeFile(id, { there: 3 })).status, 200);
    assert.deepEqual([answer.status, signOffs(), zips()], [409, 3, 0]);
    t.mock.restoreAll();

    // it is lost while that time is written, and the other admin has looked already: the file stays
    const other = await saved();
    let known = false;
    t.mock.method(leftFiles, 'whose', async (...all) => { known = true; return whose(...all); });
    db.before = (sql) => { if (known && /^UPDATE visitor_archives SET file_deleted_at = UTC/.test(sql)) { db.names.clear(); db.exec('DELETE FROM feedback'); } return null; };
    assert.deepEqual([(await removeFile(other, { there: 3 })).status, signOffs(), zips()], [409, 0, 1]);
});

test('another admin deletes the same file after the turn was lost: the older time does not come back over the new one', async (t) => {
    const leftFiles = require('../../backend/features/archive/leftFiles'), whose = leftFiles.whose, rm = fs.promises.rm;
    const id = await saved();
    let goOn, reads, second, begin, finish;
    const reading = new Promise((resolve) => { reads = resolve; }), slow = new Promise((resolve) => { goOn = resolve; });
    const removes = new Promise((resolve) => { begin = resolve; }), held = new Promise((resolve) => { finish = resolve; });
    t.mock.method(leftFiles, 'whose', async (...all) => { if (!second) { reads(); await slow; } return whose(...all); });
    t.mock.method(fs.promises, 'rm', async (...all) => { begin(); await held; return rm(...all); });
    const first = removeFile(id, { there: 3 });
    await reading;
    db.names.clear(); // its connection is gone
    second = removeFile(id, { there: 3 });
    await removes; // the second one deletes the file now, and nothing says yet that it is deleted
    goOn();
    const lost = await first;
    const [{ file_state: state, file_deleted_at: at }] = db.rows('SELECT file_state, file_deleted_at FROM visitor_archives WHERE id = ?', id);
    finish();
    assert.deepEqual([lost.status, state, /^20/.test(at), (await second).status, zips()], [409, 'present', true, 200, 0]);
    assert.deepEqual([(await deleteRecords()).status, signOffs()], [409, 3]);
});

test('the keep time takes the file while an admin has the turn: its time stays, so the records do too', async () => {
    const id = await saved();
    db.before = (sql) => {
        if (!/^UPDATE visitor_archives SET file_deleted_at = UTC/.test(sql)) return null;
        db.before = (next) => {
            if (!/^SELECT .*FROM visitor_archives/.test(next)) return null;
            db.before = () => null;
            fs.rmSync(path.join(ZIPS, fs.readdirSync(ZIPS).find((name) => name.endsWith('.zip'))));
            db.exec("UPDATE visitor_archives SET file_state = 'expired'");
            return null;
        };
        return null;
    };
    assert.deepEqual([(await removeFile(id, { there: 3 })).status, stateOf(id), zips()], [409, 'expired', 0]);
    assert.deepEqual([(await deleteRecords()).status, signOffs()], [409, 3]);
});

test('MySQL says nothing for 25 seconds after Delete was pressed: the ten seconds count from the request', async (t) => {
    for (const [waited, stays] of [[27, 3], [0, 0]]) {
        const id = await saved();
        db.exec(`UPDATE visitor_archives SET file_state = 'deleted', file_deleted_at = '${new Date(Date.now() - 28000).toISOString().slice(0, 19).replace('T', ' ')}' WHERE id = ${id}`);
        const answer = await new Promise((resolve) => { deletedCounts.deleteWhere('feedback', 'id IN (?)', [[1, 2, 3]], (error, count) => resolve(error ? deletedCounts.deleteFailure(error).status : count), null, performance.now() - waited * 1000); });
        assert.deepEqual([answer, signOffs()], [stays ? 409 : 3, stays], `${waited}`);
    }
    // the silence comes before the time of MySQL
    const id = await saved(), real = performance.now;
    let later = 0;
    t.mock.method(performance, 'now', () => real.call(performance) + later);
    db.exec(`UPDATE visitor_archives SET file_state = 'deleted', file_deleted_at = '${new Date(Date.now() - 28000).toISOString().slice(0, 19).replace('T', ' ')}' WHERE id = ${id}`);
    db.before = (sql) => { if (/AS pressed_at/.test(sql)) later = 27000; return null; };
    assert.deepEqual([(await deleteRecords()).status, signOffs()], [409, 3]);
});

test('the time of the file cannot be written: the file stays, and the answer says it in words', async () => {
    const id = await saved();
    db.before = (sql) => (/^UPDATE visitor_archives SET file_deleted_at/.test(sql) ? errorOf('ER_LOCK_WAIT_TIMEOUT') : null);
    const answer = await removeFile(id, { there: 3 });
    assert.deepEqual([answer.status, answer.body.error, zips()], [409, 'The database did not answer, so the file was not deleted. Try again.', 1]);
    // only the answer got lost: the time was written, and it does not stay
    const time = () => db.rows('SELECT file_deleted_at AS at FROM visitor_archives WHERE id = ?', id)[0].at;
    for (const older of [null, '2020-06-10 03:00:00']) {
        db.exec(`UPDATE visitor_archives SET file_deleted_at = ${older && `'${older}'`}`);
        db.before = (sql) => {
            if (!/^UPDATE visitor_archives SET file_deleted_at = UTC/.test(sql)) return null;
            db.exec("UPDATE visitor_archives SET file_deleted_at = '2026-12-28 03:00:00'");
            return errorOf('PROTOCOL_CONNECTION_LOST');
        };
        assert.deepEqual([(await removeFile(id, { there: 3 })).status, zips(), time()], [409, 1, older]);
    }
    db.before = () => null;
    // the folder is away: the older time comes back too
    fs.renameSync(ZIPS, `${ZIPS} away`);
    assert.deepEqual([(await removeFile(id, { there: 0 })).status, time()], [409, '2020-06-10 03:00:00']);
    fs.renameSync(`${ZIPS} away`, ZIPS);
    assert.deepEqual([(await removeFile(id, { there: 3 })).status, zips()], [200, 0]);
});

test('the time of the file cannot be written, because the disk is full or a table is locked: the file stays', async () => {
    const id = await saved();
    db.asked.length = 0;
    db.before = (sql) => (/^UPDATE visitor_archives SET file_deleted_at/.test(sql) ? errorOf('PROTOCOL_SEQUENCE_TIMEOUT') : null);
    const refused = await removeFile(id, { there: 3 });
    assert.deepEqual([refused.status, zips(), stateOf(id)], [409, 1, 'present'], 'a server that stops now would leave no trace, and the records could go too');
    assert.match(refused.body.error, /^The database did not answer, so the file was not deleted\. .* drive of the database is full/);
    const writes = db.asked.filter(({ sql }) => /^UPDATE visitor_archives SET file_deleted_at/.test(sql));
    assert.deepEqual(writes.map(({ timeout }) => timeout), [5000, 5000], 'nobody waits long');
    db.before = () => null;
    assert.deepEqual([(await removeFile(id, { there: 3 })).status, zips()], [200, 0], 'and later it goes');
});

test('the connection that keeps the turn says nothing any more: nobody waits for it longer than 5 seconds', async () => {
    const id = await saved();
    for (const work of [() => removeFile(id, { there: 3 }), () => deleteRecords()]) {
        db.asked.length = 0;
        db.before = (sql) => (/IS_USED_LOCK/.test(sql) ? errorOf('PROTOCOL_SEQUENCE_TIMEOUT') : null);
        assert.deepEqual([(await work()).status, signOffs(), zips()], [409, 3, 1]);
        assert.deepEqual(db.asked.filter(({ sql }) => /IS_USED_LOCK/.test(sql)).map(({ timeout }) => timeout), [5000]);
        anHourLater();
    }
    db.before = () => null;
});

test('the connection that keeps the turn breaks: nothing is deleted without a turn', async () => {
    const id = await saved();
    const cut = (wanted) => { db.before = (sql) => { if (wanted.test(sql)) { db.before = () => null; db.names.get('deletion')?.destroy(); db.names.clear(); } return null; }; };
    cut(/^SELECT id, created_at FROM feedback WHERE id IN/);
    const file = await removeFile(id, { there: 3 });
    assert.deepEqual([file.status, file.body.error, zips()], [409, 'The connection to the database broke, so nothing was deleted. Try again.', 1]);
    assert.deepEqual([(await deleteRecords()).message.slice(0, 19), signOffs()], ['A few seconds ago s', 3]);
    anHourLater();
    cut(/^DELETE FROM feedback/);
    assert.deepEqual([(await deleteRecords()).status, signOffs(), zips()], [409, 3, 1]);
    assert.deepEqual([await deleteRecords(), signOffs()], [3, 0], 'and the next try works');
});

test('a drive hangs while its file is read: the other deletions go on', async (t) => {
    const id = await saved();
    let answer;
    const read = writer.readArchiveData;
    t.mock.method(writer, 'readArchiveData', (file) => new Promise((resolve) => { answer = () => resolve(read(file)); }));
    const stuck = removeFile(id, { there: 3 });
    for (const end = Date.now() + 5000; !answer && Date.now() < end;) await wait(2);
    assert.deepEqual([await deleteRecords(), signOffs()], [3, 0]);
    answer();
    assert.deepEqual([(await stuck).status, zips()], [409, 1], 'and the file is looked at after that');
});

test('how long each deletion waits for its turn', async (t) => {
    const id = await saved();
    const turn = await takeTurn(oneDeletion.ofRun);
    // the clock of the code stands still, and goes on only when the test says so
    const start = performance.now();
    let seconds = 0;
    t.mock.method(performance, 'now', () => start + seconds * 1000);
    // the time of each of them counts from the moment it asks for the turn, so all three ask before the clock goes on
    const asked = (sql) => until(() => db.asked.some((question) => question.sql.includes(sql)));
    db.asked.length = 0;
    const zip = removeFile(id, { there: 3 });
    await asked('GET_LOCK');
    const records = deleteRecords();
    await asked('AS pressed_at'); // the question right before it
    const run = oneDeletion.ofRun(async () => 'ran').catch((error) => error.message);
    const says = (answer, ms) => Promise.race([answer.then((value) => value.status || value), wait(ms).then(() => 'waits')]);
    for (const [at, ...wanted] of [[4.9, 'waits', 'waits', 'waits'], [5.1, 409, 'waits', 'waits'], [59.9, 409, 'waits', 'waits'], [60.1, 409, 409, 'waits'], [299.9, 409, 409, 'waits'], [300.1, 409, 409, 'Another deletion did not end.']]) {
        seconds = at;
        const said = [];
        for (const [n, answer] of [zip, records, run].entries()) said.push(await says(answer, wanted[n] === 'waits' ? 50 : 20000));
        assert.deepEqual(said, wanted, `${at} seconds`);
    }
    turn.end();
});

test('two admins delete the same file: the second one is told that it is gone, and nothing else', async (t) => {
    clockStands(t);
    for (const there of [3, 0]) {
        const id = await saved();
        const answers = await Promise.all([removeFile(id, { there }), removeFile(id, { there })]);
        assert.deepEqual([answers.map((answer) => answer.status).sort(), zips()], [[200, 409], 0]);
        const { body } = answers.find((answer) => answer.status === 409);
        assert.deepEqual([body.error, body.field], ['This archive file was deleted a moment ago by somebody else, or by its keep time.', 'file']);
        assert.equal(db.rows("SELECT action FROM audit_logs WHERE action LIKE '%DELETE_FILE%'").length, 1);
    }
});

test('the file went before this admin pressed Delete: the page hears it in the same way', async () => {
    const id = await saved();
    assert.equal((await removeFile(id, { there: 3 })).status, 200);
    for (const state of ['deleted', 'expired']) {
        db.exec(`UPDATE visitor_archives SET file_state = '${state}'`);
        const { status, body } = await removeFile(id, { there: 3 });
        assert.deepEqual([status, body.field, body.error], [409, 'file', 'This archive file was deleted already, by somebody else or by its keep time.']);
    }
    db.exec("UPDATE visitor_archives SET file_state = 'none'");
    assert.deepEqual([(await removeFile(id, { there: 3 })).status, (await removeFile(id, { there: 3 })).body.error], [404, 'This archive has no file to delete.']);
});

test('the database breaks while the records are counted: the answer says in words that nothing was deleted', async () => {
    const id = await saved();
    db.before = (sql) => (/^SELECT id, created_at FROM feedback WHERE id IN/.test(sql) ? errorOf('PROTOCOL_CONNECTION_LOST') : null);
    const { status, body } = await removeFile(id, { there: 3 });
    db.before = () => null;
    assert.deepEqual([status, zips(), body.error], [409, 1, 'It could not be checked whether the records in this file are still in the database. Nothing was deleted. Close this window and open it again.']);
});

test('more records are back than the window showed: the file can go', async () => {
    const id = await saved();
    assert.deepEqual([(await removeFile(id, { there: 2 })).status, zips()], [200, 0]);
});

test('an archive waits with its deletion while somebody deletes a file', async () => {
    fresh();
    const turn = await takeTurn((work) => oneDeletion.ofFile(0, work));
    assert.equal((await ask('POST', '/runs', { ...START, leaves: 'keep' })).status, 202);
    for (const end = Date.now() + 5000; !db.rows("SELECT id FROM visitor_archives WHERE status = 'deleting'").length && Date.now() < end;) await wait(5);
    await wait(12);
    assert.deepEqual([signOffs(), runner.isBusy()], [3, true]);
    turn.end();
    await ended();
    assert.deepEqual([signOffs(), db.rows('SELECT status FROM visitor_archives')[0].status], [0, 'done']);
});

test('a deletion that fails lets the next one go on', async () => {
    fresh();
    await assert.rejects(oneDeletion.ofRecords(async () => { throw new Error('made up'); }), /made up/);
    assert.equal(db.names.size, 0);
    db.before = (sql) => (/file_deleted_at BETWEEN/.test(sql) ? new Error('no answer') : null);
    assert.match((await deleteRecords()).message, /no answer/);
    assert.deepEqual([signOffs(), db.names.size], [3, 0], 'it is not known whether a file went, so the records stay');
});

test('the keep time took the file while the window was open: the answer does not say that nothing was deleted', async () => {
    const id = await saved();
    db.before = (sql) => {
        if (/^SELECT GET_LOCK/.test(sql)) { db.exec("UPDATE visitor_archives SET file_state = 'expired'"); fs.rmSync(path.join(ZIPS, fs.readdirSync(ZIPS).find((name) => name.endsWith('.zip')))); db.before = () => null; }
        return null;
    };
    const { status, body } = await removeFile(id, { there: 3 });
    assert.deepEqual([status, body.error], [409, 'This archive file was deleted a moment ago by somebody else, or by its keep time.']);
});

test('the window warned that it may be the only copy: staff can delete the file, also a damaged one', async (t) => {
    const id = await saved();
    fs.writeFileSync(path.join(ZIPS, fs.readdirSync(ZIPS).find((name) => name.endsWith('.zip'))), 'damaged');
    assert.equal((await removeFile(id, { there: 3 })).status, 409, 'the window promised that the records are there, and nobody can tell now');
    assert.equal(zips(), 1);
    const read = t.mock.method(writer, 'readArchiveData');
    assert.equal((await removeFile(id, { there: 0 })).status, 200);
    assert.deepEqual([zips(), read.mock.callCount()], [0, 0], 'staff know it, so nobody waits for a slow drive');
});

test('a page that does not tell what its window said only deletes a file whose records are all there', async () => {
    let id = await saved();
    for (const there of [undefined, null, '0', -1, 1.5]) {
        db.exec('DELETE FROM feedback WHERE id = 2');
        const refused = await removeFile(id, { there });
        assert.deepEqual([refused.status, zips()], [409, 1], String(there));
        if (there === undefined) assert.match(refused.body.error, /load the page again\.$/);
    }
    id = await saved();
    assert.equal((await removeFile(id)).status, 200);
});

test('a run that ended asks for its name no more', async () => {
    fresh();
    const { hold } = require('../../backend/features/archive/runLock');
    const end = hold(7);
    await until(() => db.names.has(7));
    end();
    assert.equal(db.names.size, 0, 'the name is free');
    db.asked.length = 0;
    await wait(40); // its timer comes every 10
    assert.deepEqual(db.asked, []);

    // it ended before MySQL answered: the name that still comes is let go, and it is the last question
    hold(8)();
    await until(() => db.asked.length);
    await wait(40);
    assert.deepEqual([db.asked.map(({ params }) => params), db.names.size], [[[8]], 0]);
});

test('the password is asked before the records are counted', async () => {
    const id = await saved();
    db.asked.length = 0;
    assert.equal((await removeFile(id, { there: 3 }, 'a wrong one')).status, 403);
    assert.deepEqual([zips(), db.asked.filter(({ sql }) => /GET_LOCK|FROM feedback/.test(sql)).length], [1, 0]);
});

test('somebody else changed what happens to the leaves after the window was opened: no archive starts', async () => {
    fresh();
    save({ leaves: 'keep' });
    const shown = (await ask('POST', '/preview', START)).body.leaves;
    assert.equal(shown, 'keep');
    save({ leaves: 'remove' });
    const refused = await ask('POST', '/runs', { ...START, leaves: shown });
    assert.deepEqual([refused.status, refused.body.field, archives(), runner.isBusy()], [409, 'leaves', 0, false]);
    assert.match(refused.body.error, /^Somebody else changed the setting Leaves on the tree\. No archive was started and nothing was deleted\./);
    assert.equal(db.rows('SELECT id FROM feedback').length, 3);

    // the window counts again and shows the new choice, so this start is the one that was confirmed
    const next = (await ask('POST', '/preview', START)).body.leaves;
    assert.equal(next, 'remove');
    assert.equal((await ask('POST', '/runs', { ...START, leaves: next })).status, 202);
    await ended();
    assert.equal(db.rows('SELECT id FROM feedback').length, 0);
});

test('the choice about the leaves is only asked where the window shows it', async () => {
    fresh();
    save({ leaves: 'remove' });
    // nothing is deleted, or no feedback is archived, so no leaf changes
    assert.equal((await ask('POST', '/runs', { ...START, deleteAfter: false, leaves: 'keep' })).status, 202);
    await ended();
    db.add('lost_found_reports', { id: 1, status: 'open', created_at: WHEN, updated_at: WHEN });
    for (const leaves of ['keep', undefined]) {
        const { status, body } = await ask('POST', '/runs', { password: PASSWORD, types: ['lostFound'], lostFoundBefore: leaves ? '2021-01-01' : '2019-01-01', deleteAfter: true, leaves });
        assert.ok(leaves ? status === 202 : /Nothing to archive/.test(body.error), `${status} ${JSON.stringify(body)}`);
        await ended();
    }
});

test('a page from before the update does not say what its window showed: no leaf goes without a word', async () => {
    fresh();
    save({ leaves: 'remove' });
    const refused = await ask('POST', '/runs', START);
    assert.deepEqual([refused.status, refused.body.error, archives(), signOffs()], [400, 'This page is older than the last update of the kiosk, so no archive was started. Load it again (F5), then start once more.', 0, 3]);
    assert.equal((await ask('POST', '/runs', { ...START, leaves: null })).status, 409, 'null is no choice');
    // names were promised to go, and now initials would stay
    save({ leaves: 'initials' });
    assert.deepEqual([(await ask('POST', '/runs', START)).status, archives(), signOffs()], [400, 0, 3]);
    save({ leaves: 'remove' });
    // the timer has no window
    await runner.startRun({ trigger: 'automatic', criteria: { types: ['feedback'], feedbackBefore: new Date('2021-01-01T00:00:00Z'), lostFoundBefore: null, onlyResolved: false, includePhotos: true }, deleteAfter: true, folder: ZIPS });
    await ended();
    assert.equal(signOffs(), 0);
    // the leaves stay, so nothing is lost
    fresh();
    save({ leaves: 'keep' });
    assert.equal((await ask('POST', '/runs', START)).status, 202);
    await ended();
});

test('the choice that was compared is the one that counts, also when somebody changes it while the archive runs', async () => {
    fresh();
    save({ leaves: 'keep' });
    db.before = (sql) => { if (/^INSERT INTO visitor_archives/.test(sql)) save({ leaves: 'remove' }); return null; };
    db.asked.length = 0;
    assert.equal((await ask('POST', '/runs', { ...START, leaves: 'keep' })).status, 202);
    await ended();
    assert.deepEqual([signOffs(), db.asked.filter(({ sql }) => /^INSERT INTO archived_leaves/.test(sql)).length], [0, 1]);
});

test('the page sends what its two windows showed', async () => {
    const parts = {}, sent = [], seen = [], said = [];
    const part = (id) => (parts[id] ||= { id, value: '', textContent: '', innerHTML: '', hidden: false, disabled: false, checked: true, className: '', dataset: {}, open: true, listeners: {},
        classList: { toggle() {}, add() {}, remove() {}, contains: (name) => name === 'active' }, setAttribute() {}, removeAttribute() {}, focus() {}, select() {}, addEventListener() {}, querySelectorAll: () => [], getClientRects: () => [{}], scrollIntoView() { seen.push([id, parts['va-sum-leaves'].textContent]); } });
    const answers = { copies: { there: 2, total: 3 }, preview: { counts: { feedback: 3, visitors: 3, leaves: 3 }, estimatedBytes: 1, freeBytes: 9e9, leaves: 'keep' } };
    const page = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console, setTimeout: () => 0, clearTimeout() {}, escapeHtmlSafe: String, showNotification: (text) => said.push(text), uiFileProblem() {}, sessionStorage: { getItem: () => 'staff' },
        document: { getElementById: part, querySelector: () => null, querySelectorAll: () => [], activeElement: null },
        fetch: async (url, { method, body }) => {
            sent.push([`${method} ${url.split('/visitor-archive')[1]}`, body && JSON.parse(body)]);
            const answer = method === 'DELETE' && answers.remove ? answers.remove : url.endsWith('/copies') ? answers.copies : url.endsWith('/preview') ? answers.preview : { status: 409, field: 'leaves', error: 'Somebody else changed the setting' };
            const { status = 200, ...data } = answer;
            return { ok: status < 400, status, json: async () => ({ success: status < 400, ...data }) };
        } });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8'), page);
    for (const name of ['vaOpenDialog', 'vaPasswordReset', 'vaAnnounce']) page[name] = () => {};
    const closed = [];
    let loads = 0;
    page.vaLoad = () => { loads++; };
    page.vaCloseDialog = (id, then) => { if (!part(id).open) return; closed.push(id); if (then) then(); };
    vm.runInContext("vaRuns = [{ id: 1, status: 'done', file: { name: 'a.zip' } }]; vaData = { settings: { leaves: 'initials' }, due: {} }; vaRunCriteria = () => ({ types: ['feedback'], feedbackBefore: '2021-01-01', includePhotos: true }); vaCriteriaProblem = () => '';", page);
    const last = (start) => sent.filter(([name]) => name.startsWith(start)).at(-1)[1];
    const quiet = () => wait(20);

    page.vaOpenDelete(1);
    await quiet();
    part('va-delete-password').value = 'made up';
    await page.vaSubmitDelete({ preventDefault() {} });
    assert.deepEqual(last('DELETE'), { password: 'made up', there: 2 });
    // refused, because the records went meanwhile: the window looks again, so it does not say two things, and the password is typed again
    answers.remove = { status: 409, error: 'Records of this file are not in the database any more' };
    answers.copies = { there: 3, total: 3 };
    page.vaOpenDelete(1);
    await quiet();
    assert.match(part('va-delete-warn').textContent, /^The records in this file are still in the database\./);
    part('va-delete-password').value = 'made up';
    answers.copies = { there: 0, total: 3 };
    await page.vaSubmitDelete({ preventDefault() {} });
    assert.match(part('va-delete-warn').textContent, /^The records in this file are not in the database any more/);
    assert.deepEqual([part('va-delete-error').textContent, part('va-delete-error').hidden, part('va-delete-password').value, part('va-delete-submit').disabled, said], ['Records of this file are not in the database any more.', false, '', false, []]);
    part('va-delete-password').value = 'made up';
    await page.vaSubmitDelete({ preventDefault() {} });
    assert.equal(last('DELETE').there, 0, 'what the window says now');
    // the window was closed while the server waited, or is closing, or shows another file
    const dialog = part('va-delete-dialog'), contains = dialog.classList.contains;
    for (const how of ['closed', 'closing', 'another file']) {
        page.vaOpenDelete(1);
        await quiet();
        said.length = 0;
        part('va-delete-password').value = 'made up';
        if (how === 'closed') dialog.open = false;
        if (how === 'closing') dialog.classList.contains = (name) => name === 'is-closing' || contains(name);
        const sending = page.vaSubmitDelete({ preventDefault() {} });
        if (how === 'another file') vm.runInContext('vaDeleteRunId = 2', page);
        await sending;
        assert.deepEqual([said, part('va-delete-error').hidden], [['Records of this file are not in the database any more.'], true], how);
        dialog.open = true;
        dialog.classList.contains = contains;
    }
    // somebody else deleted the file: the window has nothing left to ask, so it closes
    page.vaOpenDelete(1);
    await quiet();
    said.length = 0;
    part('va-delete-password').value = 'made up';
    answers.remove = { status: 409, field: 'file', error: 'This archive file was deleted a moment ago' };
    const before = [loads, closed.length];
    let loadedFirst = null;
    const close = page.vaCloseDialog;
    page.vaCloseDialog = (...args) => { loadedFirst = loads > before[0]; close(...args); };
    await page.vaSubmitDelete({ preventDefault() {} });
    assert.deepEqual([said, part('va-delete-error').hidden, part('va-delete-password').value, closed.slice(before[1]), loads - before[0]], [['This archive file was deleted a moment ago.'], true, '', ['va-delete-dialog'], 1]);
    page.vaCloseDialog = close;
    assert.equal(loadedFirst, true, 'the list is new before the window closes, so the keyboard focus does not go to a button that is gone');
    // staff close the window while the list loads: the reason is said all the same
    const load = page.vaLoad;
    page.vaLoad = async () => { dialog.open = false; };
    said.length = 0;
    part('va-delete-password').value = 'made up';
    await page.vaSubmitDelete({ preventDefault() {} });
    assert.deepEqual(said, ['This archive file was deleted a moment ago.']);
    Object.assign(page, { vaLoad: load });
    dialog.open = true;
    // a new window does not send what the one before said
    page.vaOpenDelete(1);
    part('va-delete-password').value = 'made up';
    await page.vaSubmitDelete({ preventDefault() {} });
    assert.equal('there' in last('DELETE'), false);
    await quiet();
    answers.remove = null;
    // the count failed, so the window warned that this may be the only copy
    answers.copies = { status: 500 };
    page.vaOpenDelete(1);
    await quiet();
    part('va-delete-password').value = 'made up';
    await page.vaSubmitDelete({ preventDefault() {} });
    assert.equal(last('DELETE').there, 0);

    await page.vaRunPreview();
    assert.match(part('va-sum-leaves').textContent, /^3 leaves stay on the tree without names/, 'what the server counted with, not the older settings of the page');
    part('va-run-password').value = 'made up';
    answers.preview = { ...answers.preview, leaves: 'remove' };
    const loaded = loads;
    await page.vaStartRun({ preventDefault() {} });
    assert.equal(last('POST /runs').leaves, 'keep');
    assert.match(part('va-run-error').textContent, /Somebody else changed the setting/);
    assert.equal(loads - loaded, 1, 'the page shows the new setting too');
    assert.match(part('va-sum-leaves').textContent, /^3 leaves leave the tree/, 'the window was counted again and says the new choice');
    assert.deepEqual(seen, [['va-run-error', part('va-sum-leaves').textContent]], 'the reason is brought into view, after the window has its last height');
    await page.vaStartRun({ preventDefault() {} });
    assert.equal(last('POST /runs').leaves, 'remove');
    part('va-run-password').value = 'made up';
    part('va-archive-dialog').open = false;
    said.length = 0;
    await page.vaStartRun({ preventDefault() {} });
    assert.deepEqual(said, ['Somebody else changed the setting.'], 'the window was closed while the server looked');
});
// <Jun Kai end>
