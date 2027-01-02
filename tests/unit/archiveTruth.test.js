// Owner: Role 3, Jun Kai.
// Unit tests for what a run of the Visitor Data Archive says about the records (visitorRunner.js, runLock.js,
// visitorScheduler.js): after a commit without an answer, after the database was away, after a restart and beside a second
// server. The real code and its real SQL run on a small SQLite file, see helpers/archiveDb.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { performance } = require('node:perf_hooks');

const { archiveDb, errorOf, fasterClock } = require('./helpers/archiveDb');
const { until } = require('./helpers/until');
const wait = fasterClock(200); // the two minutes of the code are 600 ms here
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-truth-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const ZIPS = path.join(folder, 'zips');
for (const dir of [ZIPS, paths.DATA, path.join(paths.UPLOADS, 'photos')]) fs.mkdirSync(dir, { recursive: true });

const said = [];
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = (line) => { said.push(`${name}: ${line}`); };

const settings = require('../../backend/config/defaults/visitor-archive-settings.json');
const cacheStore = require('../../backend/features/analysis/cacheStore');
const runner = require('../../backend/features/archive/visitorRunner');
const writer = require('../../backend/features/archive/visitorWriter');
const runLock = require('../../backend/features/archive/runLock');
const scheduler = require('../../backend/features/archive/visitorScheduler');
const clockCheck = require('../../backend/core/clockCheck');

cacheStore.purgeTexts = async () => 0;
test.after(() => db.end());

const OLD = new Date('2020-06-10T03:00:00Z');
const photo = (n) => path.join(paths.UPLOADS, 'photos', `Mei_${n}.png`);
const settle = (more = {}) => fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), JSON.stringify({ ...settings, folder: ZIPS, leaves: 'remove', ...more }));

function fresh(visitors = 2) {
    db.comeBack();
    db.before = () => null;
    db.onCommit = null;
    db.gate.save = false;
    db.names.clear();
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users; DELETE FROM lost_found_reports; DELETE FROM audit_logs');
    fs.rmSync(paths.dataFile('visitor-archive-state.json'), { force: true });
    for (const name of fs.readdirSync(ZIPS)) fs.rmSync(path.join(ZIPS, name));
    settle();
    for (let n = 1; n <= visitors; n++) {
        fs.writeFileSync(photo(n), 'photo');
        db.add('users', { id: n, name: `Visitor ${n}`, created_at: OLD, last_visit: OLD });
        db.add('feedback', { id: n, user_id: n, comment: `pledge ${n}`, metadata: '{}', photo_path: `photos/Mei_${n}.png`, created_at: OLD });
    }
    said.length = 0;
}
const CRITERIA = { types: ['feedback'], feedbackBefore: new Date('2021-01-01T00:00:00Z'), lostFoundBefore: null, onlyResolved: false, includePhotos: true };
const start = (more = {}) => runner.startRun({ trigger: 'manual', startedBy: 'staff', criteria: CRITERIA, deleteAfter: true, folder: ZIPS, ...more });
// what the code does on its own (the audit line): each question to the database takes one turn, also on a computer that stood still for longer than the wait
const settled = async () => { await wait(5); for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate); };
const idle = async () => { await until(() => !runner.isBusy()); await settled(); };
const row = (id) => db.rows('SELECT * FROM visitor_archives WHERE id = ?', id)[0];
const left = () => ({ records: db.rows('SELECT id FROM feedback').length, visitors: db.rows('SELECT id FROM users').length, photos: [1, 2].filter((n) => fs.existsSync(photo(n))).length });
const NOTHING_LEFT = { records: 0, visitors: 0, photos: 0 }, ALL_LEFT = { records: 2, visitors: 2, photos: 2 };
const audits = (id = null) => db.rows('SELECT action, admin_username, target_id FROM audit_logs').filter((a) => id === null || a.target_id === id).map((a) => `${a.action} ${a.admin_username} ${a.target_id}`);
const zips = () => fs.readdirSync(ZIPS).filter((name) => name.endsWith('.zip')).length;
const told = async (id) => { const run = await runner.describeRun(await runner.getRunRow(id)); return [run.status, run.error]; };
const KEPT = 'Stopped before the records were deleted; they are still in the database.';
const AGAIN = 'The server looks again by itself, within 15 minutes and before the next archive.';

test('a commit without an answer: the run says what really became of the records', async () => {
    fresh();
    let id = await start();
    await idle();
    assert.deepEqual([row(id).status, row(id).visitors_deleted, left(), audits()], ['done', 2, NOTHING_LEFT, [`VISITOR_ARCHIVE_RUN staff ${id}`]], 'without a fault');

    fresh();
    db.onCommit = 'lost after';
    id = await start();
    await idle();
    assert.deepEqual([row(id).status, row(id).stage, row(id).error_message, row(id).visitors_deleted], ['done', 'finished', null, 2], 'they went, so the photos go too');
    assert.deepEqual([left(), audits(), zips()], [NOTHING_LEFT, [`VISITOR_ARCHIVE_RUN staff ${id}`], 1]);

    fresh();
    db.onCommit = 'lost before';
    id = await start();
    await idle();
    assert.deepEqual([row(id).status, row(id).error_message, left(), zips()], ['saved', KEPT, ALL_LEFT, 1]);
});

test('an archive takes the number of its sign offs off their earlier tries, also when the answer of the commit is lost', async () => {
    for (const [answer, numbers] of [[null, [null, null, 'a-9']], ['lost after', [null, null, 'a-9']], ['lost before', ['a-1', 'a-1', 'a-9']]]) {
        fresh();
        db.exec('DELETE FROM submission_traces');
        for (const [visit, feedback] of [['a-1', null], ['a-1', 1], ['a-9', null]]) db.add('submission_traces', { feedback_id: feedback, visit });
        db.onCommit = answer;
        await start();
        await idle();
        assert.deepEqual([left().records, db.rows('SELECT visit FROM submission_traces ORDER BY id').map((one) => one.visit)], [answer === 'lost before' ? 2 : 0, numbers]);
    }
});

test('an old transaction that is still open: nothing is said before it has ended', async () => {
    for (const [ends, status, records] of [['commit', 'done', NOTHING_LEFT], ['rollback', 'saved', ALL_LEFT]]) {
        fresh();
        let end;
        db.onCommit = (commit, rollback) => { end = { commit, rollback }[ends]; };
        const id = await start();
        await until(() => end);
        await wait(100); // 20 seconds for the code
        assert.deepEqual([runner.isBusy(), row(id).status, (await told(id))[0], left().photos], [true, 'deleting', 'deleting', 2], 'it waits');
        end();
        await idle();
        assert.deepEqual([row(id).status, left()], [status, records]);
    }
});

test('the database stays away after the commit: neither kept nor deleted, and the next look finds out', async () => {
    for (const [how, status, records] of [['lost after', 'done', NOTHING_LEFT], ['lost before', 'saved', ALL_LEFT]]) {
        fresh();
        const ends = [];
        db.onCommit = (commit, rollback) => { (how === 'lost after' ? commit : rollback)(); db.goAway(); };
        const id = await start({ onFinish: (end) => ends.push([end.status, end.runId]) });
        await idle(); // it gives up after two minutes of its own time
        assert.deepEqual([ends, audits()], [[['interrupted', id]], []]);
        db.comeBack();
        // the row went to "cleaning" in the same transaction, so with the database it is known again
        const known = how === 'lost after' ? 'The records were deleted, but the clean-up of their photos has not finished.' : 'It is not known yet whether the records were deleted, because that has not been read from the database yet.';
        assert.deepEqual([row(id).status, row(id).error_message], [how === 'lost after' ? 'cleaning' : 'deleting', null]);
        assert.deepEqual(await told(id), ['interrupted', `${known} ${AGAIN}`]);
        assert.ok(!said.some((line) => /records kept|records deleted|could not be deleted/.test(line)), said.join('\n'));
        await runner.ensureRecovered();
        await settled();
        assert.deepEqual([row(id).status, left(), audits()], [status, records, [`VISITOR_ARCHIVE_RUN staff ${id}`]]);
    }
});

test('the database answers the question with an error: that is not "kept" either', async () => {
    fresh();
    db.onCommit = 'lost after';
    db.before = (sql) => (/SET stage = 'recovering'/.test(sql) ? errorOf('ER_TABLEACCESS_DENIED_ERROR') : null);
    const id = await start();
    await idle();
    assert.deepEqual([row(id).status, row(id).error_message, (await told(id))[0], audits()], ['cleaning', null, 'interrupted', []]);
});

test('the database is away for a while: the run waits and goes on', async () => {
    for (const moment of [/SET `?stage`? = |SET \? WHERE id = \? AND status IN/, /^SELECT photo_path AS path/]) {
        fresh();
        let cut = false;
        db.before = (sql, params) => {
            if (cut || !moment.test(sql) || (/^UPDATE/.test(sql) && params[0].stage !== 'verifying')) return null;
            cut = true;
            db.goAway();
            wait(150).then(db.comeBack); // 30 seconds for the code
            return errorOf('PROTOCOL_CONNECTION_LOST', { fatal: true });
        };
        const id = await start();
        await idle();
        assert.deepEqual([cut, row(id).status, row(id).error_message, left()], [true, 'done', null, NOTHING_LEFT], String(moment));
    }
});

test('an answer that is lost on the last update: the run is ended once', async () => {
    fresh();
    let lostOne = false;
    db.before = (sql, params) => {
        if (lostOne || !/^UPDATE visitor_archives SET \? WHERE id = \? AND status IN/.test(sql) || params[0].stage !== 'finished') return null;
        lostOne = true;
        db.exec(`UPDATE visitor_archives SET status = 'done', stage = 'finished', finished_at = '${endedAt(params[0].finished_at)}' WHERE id = ${params[1]}`);
        return errorOf('PROTOCOL_CONNECTION_LOST', { fatal: true });
    };
    let endedAt = (time) => time.toISOString().slice(0, 19).replace('T', ' ');
    let id = await start();
    await idle();
    assert.deepEqual([lostOne, row(id).status, audits()], [true, 'done', [`VISITOR_ARCHIVE_RUN staff ${id}`]]);

    // the same end, but another server saved it a while before: that server wrote the line
    const same = db.before;
    fresh();
    db.before = same;
    lostOne = false;
    endedAt = (time) => new Date(time.getTime() - 9000).toISOString().slice(0, 19).replace('T', ' ');
    id = await start();
    await idle();
    assert.deepEqual([lostOne, row(id).status, audits(id)], [true, 'done', []]);
});

test('the clean up stays open while the database is away, and says when the pledge texts could not be removed', async (t) => {
    fresh();
    t.mock.method(cacheStore, 'purgeTexts', async () => { throw errorOf('ER_NO_SUCH_TABLE'); });
    let id = await start();
    await idle();
    assert.deepEqual([row(id).status, row(id).error_message], ['done', 'The records were deleted, but their pledge texts could not be removed from the analysis cache (ER_NO_SUCH_TABLE).']);

    fresh();
    let tries = 0;
    cacheStore.purgeTexts.mock.mockImplementation(async () => { if (++tries < 4) throw errorOf('PROTOCOL_CONNECTION_LOST'); });
    id = await start();
    await idle();
    assert.deepEqual([tries, row(id).status, row(id).error_message], [4, 'done', null], 'it was away for three seconds only');

    fresh();
    cacheStore.purgeTexts.mock.mockImplementation(async () => { throw errorOf('PROTOCOL_CONNECTION_LOST'); });
    id = await start();
    await idle();
    assert.equal(row(id).status, 'cleaning');
    assert.deepEqual(await told(id), ['interrupted', `The records were deleted, but the clean-up of their photos has not finished. ${AGAIN}`]);
    cacheStore.purgeTexts.mock.mockImplementation(async () => 0);
    await runner.ensureRecovered();
    assert.deepEqual([row(id).status, row(id).error_message, left()], ['done', null, NOTHING_LEFT]);
});

test('the answer to the end of a run is lost after a commit without an answer: one end, one audit line', async () => {
    fresh();
    db.onCommit = 'lost before';
    let lostOne = false;
    db.before = (sql, params) => {
        if (lostOne || !/^UPDATE visitor_archives SET \? WHERE id = \? AND stage = 'recovering'/.test(sql)) return null;
        lostOne = true;
        db.exec(`UPDATE visitor_archives SET status = 'saved', stage = 'finished', error_message = '${params[0].error_message}' WHERE id = ${params[1]}`);
        return errorOf('PROTOCOL_CONNECTION_LOST', { fatal: true });
    };
    const id = await start();
    await idle();
    assert.deepEqual([lostOne, row(id).status, row(id).error_message, left(), audits(id)], [true, 'saved', KEPT, ALL_LEFT, [`VISITOR_ARCHIVE_RUN staff ${id}`]]);
});

test('another server ends the run after a commit without an answer: the audit log has its line, not a second one', async () => {
    fresh();
    const ends = [];
    db.onCommit = 'lost before';
    db.before = (sql) => { if (/SET stage = 'recovering'/.test(sql)) db.exec("UPDATE visitor_archives SET status = 'saved', stage = 'finished', error_message = 'ended by the other server'"); return null; };
    const id = await start({ onFinish: (end) => ends.push([end.status, end.error]) });
    await idle();
    assert.deepEqual([ends, row(id).status, audits(id)], [[['saved', 'ended by the other server']], 'saved', []]);
});

test('the answer to the end of a left over run is lost: it has its line in the audit log', async () => {
    fresh();
    const id = await leftOver('cleaning');
    let lostOne = false;
    db.before = (sql, params) => {
        if (lostOne || !/^UPDATE visitor_archives SET \? WHERE id = \? AND stage = 'recovering'/.test(sql)) return null;
        lostOne = true;
        db.exec(`UPDATE visitor_archives SET status = '${params[0].status}', stage = 'finished' WHERE id = ${params[1]}`);
        return errorOf('PROTOCOL_CONNECTION_LOST', { fatal: true });
    };
    await runner.ensureRecovered();
    await settled();
    assert.deepEqual([lostOne, row(id).status, audits(id)], [true, 'done', [`VISITOR_ARCHIVE_RUN staff ${id}`]]);
});

test('the numbers in the history are the numbers in the file, also with a visitor who came twice and one who stays', async () => {
    fresh(3);
    db.add('feedback', { id: 4, user_id: 2, comment: 'again', metadata: '{}', created_at: OLD });
    db.add('feedback', { id: 5, user_id: 3, comment: 'this year', metadata: '{}', created_at: '2026-12-01 03:00:00' });
    const id = await start();
    await idle();
    const { feedback, lostFound, visitors } = await writer.readArchiveData(path.join(ZIPS, row(id).file_name));
    assert.deepEqual([row(id).status, feedback.length, visitors.length, lostFound.length, left().visitors], ['done', 4, 3, 0, 1]);
    assert.deepEqual([row(id).feedback_count, row(id).visitor_count, row(id).lost_found_count], [4, 3, 0], 'the delete window compares these');
});

// a run that a server left behind: the row and its file as they were when it stopped
async function leftOver(status, { stage = status, fileState = 'present', trigger = 'manual', deletes = true } = {}) {
    const id = await start({ deleteAfter: false });
    await idle();
    db.exec(`DELETE FROM audit_logs; UPDATE visitor_archives SET status = '${status}', stage = '${stage}', finished_at = NULL, file_state = '${fileState}', trigger_type = '${trigger}', delete_records = ${deletes ? 1 : 0} WHERE id = ${id}`);
    return id;
}
const nameOf = (id) => id; // the stand in keeps the names by the number of the run

test('a run that no server works on is ended without a restart, at the next look', async () => {
    fresh();
    let id = await leftOver('running', { stage: 'writing', fileState: 'none' });
    assert.deepEqual(await told(id), ['interrupted', `The archive stopped before its end was saved. Nothing was deleted. ${AGAIN}`]);
    await runner.ensureRecovered();
    await settled();
    assert.deepEqual([row(id).status, row(id).file_state, row(id).error_message, zips(), audits()], ['interrupted', 'none', 'The archive stopped before its file was finished. Nothing was deleted.', 0, []]);
    // the next run looks by itself first
    fresh();
    id = await leftOver('running', { stage: 'writing', fileState: 'none' });
    const next = await start();
    await idle();
    assert.deepEqual([row(id).status, row(next).status], ['interrupted', 'done']);
    // and so does every later look, not only the first one of the process
    fresh();
    for (let n = 0; n < 2; n++) {
        id = await leftOver('deleting', { trigger: 'automatic' });
        await runner.ensureRecovered();
        await settled();
        assert.deepEqual([row(id).status, row(id).error_message, audits()], ['saved', KEPT, [`VISITOR_ARCHIVE_AUTO system ${id}`]]);
    }
});

test('a run that ended while the recovery looked at it is left as it is', async () => {
    fresh();
    const id = await leftOver('deleting');
    db.before = (sql) => { if (/SET stage = 'recovering'/.test(sql)) db.exec("UPDATE visitor_archives SET status = 'saved', stage = 'finished', error_message = 'ended by the other server'"); return null; };
    await runner.ensureRecovered();
    await settled();
    assert.deepEqual([row(id).status, row(id).error_message, audits(), said.filter((line) => line.includes(`archive ${id} saved`)).length], ['saved', 'ended by the other server', [], 1], 'said once, by the run itself');
});

test('a run that stopped in its delete step is saved while any of its records is there, also the last of many or a lost item', async () => {
    fresh(0);
    db.exec('BEGIN');
    for (let n = 1; n <= 501; n++) {
        db.add('users', { id: n, name: `Visitor ${n}`, created_at: OLD, last_visit: OLD });
        db.add('feedback', { id: n, user_id: n, comment: 'x', metadata: '{}', created_at: OLD });
    }
    db.exec('COMMIT');
    let id = await leftOver('deleting');
    const { ids } = await writer.readArchiveData(path.join(ZIPS, row(id).file_name)).then(({ manifest }) => manifest);
    db.exec(`DELETE FROM feedback WHERE id <> ${ids.feedback.at(-1)}`);
    await runner.ensureRecovered();
    assert.deepEqual([row(id).status, row(id).error_message, left().records], ['saved', KEPT, 1]);

    fresh(0);
    db.add('lost_found_reports', { id: 5, status: 'resolved', created_at: OLD, updated_at: OLD });
    id = await start({ deleteAfter: false, criteria: { ...CRITERIA, types: ['lostFound'], lostFoundBefore: CRITERIA.feedbackBefore } });
    await idle();
    db.exec(`UPDATE visitor_archives SET status = 'deleting', stage = 'deleting', finished_at = NULL, delete_records = 1 WHERE id = ${id}`);
    await runner.ensureRecovered();
    assert.deepEqual([row(id).lost_found_count, row(id).status, row(id).error_message], [1, 'saved', KEPT]);
});

test('a run that another server ended while the photos were cleaned keeps the end it has', async () => {
    fresh();
    const id = await leftOver('cleaning');
    db.before = (sql) => { if (/^SELECT photo_path AS path/.test(sql)) db.exec("UPDATE visitor_archives SET status = 'done', stage = 'finished', error_message = 'ended by the other server'"); return null; };
    await runner.ensureRecovered();
    assert.deepEqual([row(id).status, row(id).error_message], ['done', 'ended by the other server']);
});

test('a permanent deletion of many: every visitor goes along and is counted, and a save is looked for just before the end', async () => {
    fresh(0);
    db.exec('BEGIN');
    for (let n = 1; n <= 1100; n++) {
        db.add('users', { id: n, name: `Visitor ${n}`, created_at: OLD, last_visit: OLD });
        db.add('feedback', { id: n, user_id: n, comment: 'x', metadata: '{}', created_at: OLD });
    }
    db.exec('COMMIT');
    db.asked.length = 0;
    db.onCommit = 'lost after';
    const deletedCounts = require('../../backend/features/archive/deletedCounts');
    const count = await new Promise((resolve, reject) => {
        deletedCounts.deleteWhere('feedback', 'id > ?', [0], (error, deleted) => (error ? reject(error) : resolve(deleted)), 'NOT EXISTS (SELECT 1 FROM feedback WHERE user_id = users.id FOR SHARE)');
    });
    assert.deepEqual([count, left().records, left().visitors], [1100, 0, 0]);
    const counted = db.asked.filter(({ sql }) => /^INSERT INTO deleted_record_counts/.test(sql)).flatMap(({ params }) => params[0]).filter(([, kind]) => kind === 'visitor');
    assert.equal(counted.reduce((sum, [,, number]) => sum + number, 0), 1100);
    const last = db.asked.findLastIndex(({ sql }) => /^DELETE FROM users/.test(sql)), next = db.asked[last + 1];
    assert.ok(/^SELECT .* FROM visitor_save_gate/.test(next.sql) && next.params[0] === 'save', next.sql);
    assert.equal(db.asked.find(({ sql }) => / FOR SHARE NOWAIT$/.test(sql)).timeout, 5000, 'a database that never answers does not hold the admin for ever');
});

test('a sign off that is deleted for good takes its number off its earlier tries, and nobody else loses one', async () => {
    fresh(0);
    db.exec('DELETE FROM submission_traces');
    for (let n = 1; n <= 3; n++) db.add('users', { id: n, name: `Visitor ${n}`, created_at: OLD, last_visit: OLD });
    // the visitor of 1 has a hidden sign off as well (4), which goes with the visitor
    for (const [id, visitor, active] of [[1, 1, 1], [2, 2, 1], [3, 3, 1], [4, 1, 0]]) db.add('feedback', { id, user_id: visitor, comment: 'x', metadata: '{}', is_active: active, created_at: OLD });
    for (const [visit, feedback] of [['a-1', null], ['a-2', null], ['a-1', null], ['a-1', 1], ['a-2', 2], ['a-3', 3], ['a-4', null], ['a-5', null], ['a-5', 4], [null, null]]) db.add('submission_traces', { feedback_id: feedback, server: 'main', outcome: feedback ? 'saved' : 'error', visit });
    const deletedCounts = require('../../backend/features/archive/deletedCounts');
    const gone = (where, params, visitors, table = 'feedback') => new Promise((resolve, reject) => { deletedCounts.deleteWhere(table, where, params, (error, deleted) => (error ? reject(error) : resolve(deleted)), visitors); });
    const numbers = () => db.rows('SELECT visit FROM submission_traces ORDER BY id').map((row) => row.visit);
    const become = async (expected, why) => { await until(() => JSON.stringify(numbers()) === JSON.stringify(expected), { ms: 2000 }).catch(() => {}); assert.deepEqual(numbers(), expected, why); };
    assert.equal(await gone('id = ?', [2]), 1);
    await become(['a-1', null, 'a-1', 'a-1', null, 'a-3', 'a-4', 'a-5', 'a-5', null]);
    // the table is locked: the delete holds the saves of the visitors, so it does not wait for this table. The number goes later
    db.before = (sql) => (/^UPDATE submission_traces/.test(sql) ? errorOf('ER_LOCK_WAIT_TIMEOUT') : null);
    assert.equal(await gone('id = ?', [3]), 1);
    await until(() => db.asked.some(({ sql, params }) => /^UPDATE submission_traces/.test(sql) && params.flat().includes('a-3')));
    assert.equal(numbers()[5], 'a-3');
    db.before = () => null;
    await gone('id = ?', [1], '1 = 1');
    await become([null, null, null, null, null, null, 'a-4', null, null, null], 'the journeys stay, without the number');
    assert.equal(db.rows('SELECT id FROM submission_traces').length, 10);
    // the same visitor on another page: 7 names 6, so 6 goes with 7, and 9 and 12 go with the 8 that they name. 60 and 11 stay
    db.exec('DELETE FROM submission_traces');
    for (const id of [5, 6]) { db.add('users', { id, name: `Visitor ${id}`, created_at: OLD, last_visit: OLD }); db.add('feedback', { id, user_id: id, comment: 'x', metadata: '{}', is_active: 1, created_at: OLD }); }
    for (const [visit, feedback] of [['a-6?', null], ['a-7=6?', 5], ['a-8', 6], ['a-9=8?', null], ['a-12=8?', null], ['a-60', null], ['a-11=60?', null], ['b-8', null]]) db.add('submission_traces', { feedback_id: feedback, visit });
    assert.equal(await gone('id = ?', [5]), 1);
    await become([null, null, 'a-8', 'a-9=8?', 'a-12=8?', 'a-60', 'a-11=60?', 'b-8']);
    assert.equal(await gone('id = ?', [6]), 1);
    await become([null, null, null, null, null, 'a-60', 'a-11=60?', 'b-8'], 'no number names one that was deleted');
    // a lost and found report has no tries
    db.add('lost_found_reports', { id: 1, created_at: OLD }); db.asked.length = 0;
    assert.equal(await gone('id = ?', [1], null, 'lost_found_reports'), 1);
    for (let i = 0; i < 5; i++) await new Promise((resolve) => { setImmediate(resolve); });
    assert.equal(db.asked.some(({ sql }) => /submission_traces/.test(sql)), false);
});

test('a checked file is not thrown away when only the last line of the run was not saved', async () => {
    fresh();
    let id = await leftOver('running', { stage: 'verifying', deletes: false });
    await runner.ensureRecovered();
    assert.deepEqual([row(id).status, row(id).error_message, row(id).file_state, zips()], ['saved', null, 'present', 1]);
    id = await leftOver('running', { stage: 'verifying' });
    await runner.ensureRecovered();
    assert.deepEqual([row(id).status, row(id).error_message, zips()], ['saved', 'Stopped before the delete step. This archive deleted nothing.', 2]);
    // but a file that does not pass the check is
    id = await leftOver('running', { stage: 'verifying' });
    fs.appendFileSync(path.join(ZIPS, row(id).file_name), 'damage');
    fs.truncateSync(path.join(ZIPS, row(id).file_name), 200);
    await runner.ensureRecovered();
    assert.deepEqual([row(id).status, zips()], ['interrupted', 2]);
});

test('a run that another server works on is never touched, whatever its clock says', async () => {
    fresh();
    const id = await leftOver('running', { stage: 'writing' });
    db.exec("UPDATE visitor_archives SET started_at = '2001-01-01 00:00:00'"); // years old by the clock of this PC
    const other = {};
    db.names.set(nameOf(id), other);
    db.asked.length = 0;
    await runner.ensureRecovered();
    // counted and not timed: 5 seconds are 25 ms here, and a busy computer needs longer than that for one look
    assert.deepEqual(db.asked.filter(({ sql }) => /_LOCK\(/.test(sql)).map(({ sql }) => /IS_FREE_LOCK/.test(sql)), [true], 'one look, and no second one after 5 seconds');
    assert.deepEqual([row(id).status, row(id).stage, zips(), (await told(id))[0]], ['running', 'writing', 1, 'running']);
    const stage = async (status) => (await runner.describeRun({ ...await runner.getRunRow(id), status, stage: 'recovering' })).stage;
    assert.deepEqual([await stage('running'), await stage('deleting'), await stage('cleaning')], ['verifying', 'deleting', 'cleaning'], 'the page knows no "recovering"');
    // MySQL has no connection left to ask for the name: the page still opens and shows the row
    db.before = (sql) => (/IS_FREE_LOCK/.test(sql) ? errorOf('ER_CON_COUNT_ERROR') : null);
    db.names.clear();
    assert.deepEqual(await told(id), ['running', null]);
    db.before = () => null;
    db.names.set(nameOf(id), other);
    await assert.rejects(start(), { status: 409, message: 'An archive is already running.' });
    // MySQL was away for a moment: the name is free at the first look and taken again at the second
    db.names.clear();
    const look = runner.ensureRecovered();
    wait(10).then(() => db.names.set(nameOf(id), other)); // 2 of the 5 seconds
    await look;
    assert.deepEqual([row(id).status, row(id).stage, zips()], ['running', 'writing', 1]);
    db.names.clear();
    const looks = [];
    db.before = (sql) => { if (/_LOCK\(/.test(sql)) looks.push(wait.timers.length); return null; };
    await runner.ensureRecovered();
    assert.ok(looks.length === 2 && wait.timers.slice(...looks).some((ms) => ms >= 5000), `the second look comes after 5 seconds, because a working server takes its name again every second: ${looks}`);
    assert.equal(row(id).status, 'saved', 'nobody works on it any more');
    assert.equal(db.names.size, 0, 'and its name is given back');
});

test('a run of this server is not a left over, and it holds its name until its end', async (t) => {
    fresh();
    let go;
    const write = writer.writeArchive;
    t.mock.method(writer, 'writeArchive', async (...given) => { await new Promise((resolve) => { go = resolve; }); return write(...given); });
    const id = await start();
    await until(() => go && db.names.has(nameOf(id)));
    const first = db.names.get(nameOf(id));
    assert.ok(db.asked.filter(({ sql }) => /GET_LOCK/.test(sql)).every(({ sql }) => /CONCAT\(LEFT\(DATABASE\(\), 40\)/.test(sql)), 'a test copy with its own database on the same MySQL has other names');
    db.asked.length = 0;
    await runner.ensureRecovered();
    assert.deepEqual([row(id).status, row(id).stage], ['running', 'writing']);
    assert.ok(!db.asked.some(({ sql }) => /IS_FREE_LOCK/.test(sql)), 'it knows its own run without asking for the name, which can be free for a moment');
    // its connection breaks, so the name is free, and it is taken again
    first.destroy();
    assert.equal(db.names.has(nameOf(id)), false);
    assert.equal((await runner.describeRun(await runner.getRunRow(id))).status, 'running', 'not cut off, although the name is free');
    await until(() => db.names.has(nameOf(id)));
    go();
    await idle();
    assert.equal(row(id).status, 'done');
    await until(() => !db.names.has(nameOf(id)));
    await wait(30);
    assert.equal(db.names.has(nameOf(id)), false, 'let go for good');
});

test('a server whose run was taken over stops: it deletes nothing, changes nothing and leaves a finished file alone', async (t) => {
    const write = writer.writeArchive;
    for (const moment of ['writing', 'the answer about the finished file is lost', 'deleting']) {
        fresh();
        const ends = [];
        t.mock.method(writer, 'writeArchive', async (selection, meta, ...rest) => {
            const result = await write(selection, meta, ...rest);
            if (moment === 'writing') db.exec("UPDATE visitor_archives SET stage = 'recovering'");
            return result;
        });
        // taken over between "deleting" and the first line of the delete, while it asks the save gate
        db.before = (sql, params) => {
            if (moment === 'deleting' && sql.startsWith('INSERT INTO visitor_save_gate')) db.exec("UPDATE visitor_archives SET stage = 'recovering'");
            if (!moment.startsWith('the answer') || !/^UPDATE/.test(sql) || params[0].file_state !== 'present' || row(params[1]).stage === 'recovering') return null;
            db.exec("UPDATE visitor_archives SET stage = 'recovering', file_state = 'present'");
            return errorOf('PROTOCOL_CONNECTION_LOST', { fatal: true });
        };
        const id = await start({ onFinish: ({ status }) => ends.push(status) });
        await idle();
        assert.deepEqual([row(id).stage, row(id).error_message, left(), audits(), ends], ['recovering', null, ALL_LEFT, [], ['interrupted']], moment);
        assert.deepEqual([zips(), fs.readdirSync(ZIPS).filter((name) => name.endsWith('.partial'))], [moment === 'writing' ? 0 : 1, []], `${moment}: a finished file belongs to the other server now`);
        t.mock.restoreAll();
    }
});

test('a run that ends while the page asks for it is not called cut off', async () => {
    fresh();
    const id = await leftOver('deleting');
    const old = await runner.getRunRow(id);
    db.exec("UPDATE visitor_archives SET status = 'done', stage = 'finished'");
    assert.deepEqual((await runner.describeRun(old)).status, 'done');
});

test('a deleted archive file is told as deleted when the database is away for a moment after it', async () => {
    fresh();
    const id = await start({ deleteAfter: false });
    await idle();
    db.before = (sql) => {
        if (db.away || !/^UPDATE visitor_archives/.test(sql) || zips() !== 0) return null;
        db.before = () => null;
        db.goAway();
        wait(100).then(db.comeBack); // 20 seconds for the code
        return errorOf('PROTOCOL_CONNECTION_LOST', { fatal: true });
    };
    await runner.removeArchiveFile(await runner.getRunRow(id), 'deleted');
    assert.deepEqual([zips(), row(id).file_state], [0, 'deleted']);

    // it stays away: the file is gone, so that is not called a failed delete, and a second try puts the history right
    db.exec(`UPDATE visitor_archives SET file_state = 'present' WHERE id = ${id}`);
    const run = await runner.getRunRow(id);
    db.goAway();
    await assert.rejects(runner.removeArchiveFile(run, 'deleted'), { status: 503, message: 'The archive file was deleted, but its line in the history could not be changed. Press Delete again later.' });
    db.comeBack();
    assert.equal(row(id).file_state, 'present');
    await runner.removeArchiveFile(run, 'deleted');
    assert.equal(row(id).file_state, 'deleted');
});

test('the wait ends after its time, and an error of another kind is told at once', async () => {
    let asked = 0;
    const begin = performance.now();
    await assert.rejects(runLock.patient(async () => { asked++; throw errorOf('ECONNREFUSED'); }, 10000, 1000), { code: 'ECONNREFUSED' });
    assert.ok(asked > 1 && performance.now() - begin >= 10000, `${asked} questions`);
    // a row that another transaction holds, a deadlock and an answer that takes too long are asked again
    for (const code of ['ER_LOCK_NOWAIT', 'ER_LOCK_WAIT_TIMEOUT', 'ER_LOCK_DEADLOCK', 'PROTOCOL_SEQUENCE_TIMEOUT', 'PROTOCOL_CONNECTION_LOST']) {
        asked = 0;
        assert.equal(await runLock.patient(async () => { if (++asked < 3) throw errorOf(code); return 'an answer'; }), 'an answer', code);
    }
    asked = 0;
    await assert.rejects(runLock.patient(async () => { asked++; throw errorOf('ER_NO_SUCH_TABLE'); }), { code: 'ER_NO_SUCH_TABLE' });
    assert.equal(asked, 1);
});

const AUTO = { automatic: { ...settings.automatic, enabled: true, frequency: 'daily', enabledAt: '2026-01-01T00:00:00.000Z' }, lostFound: { ...settings.lostFound, enabled: false } };
const at = (hour, minute = 0) => new Date(Date.UTC(2026, 11, 24, hour, minute));
const auto = () => runner.readAutomationState();
const overview = async () => (await runner.overview()).automatic;

test('the timer clears the words that older deletions left with the AI reports, and a fault there stops nothing', async (t) => {
    fresh();
    settle(AUTO);
    let asked = 0;
    t.mock.method(require('../../backend/features/analysis/cacheStore'), 'dropOrphans', async () => { asked++; throw errorOf('EBUSY'); });
    await scheduler.tick(at(4));
    await idle();
    assert.deepEqual([asked, auto().lastAutomaticResult.status], [1, 'done']);
});

test('the page knows why and since when the automatic archive does not work', async (t) => {
    fresh();
    settle(AUTO);
    db.goAway();
    await scheduler.tick(at(4));
    assert.deepEqual([auto().failingSince, auto().lastAutomaticResult.error, auto().failures], [at(4).toISOString(), 'The database did not answer.', null], 'not one of the three tries');
    db.comeBack();
    // another archive is running, in another server
    const id = await leftOver('running', { stage: 'writing' });
    db.names.set(nameOf(id), {});
    await scheduler.tick(at(4, 15));
    assert.deepEqual([auto().failingSince, auto().lastAutomaticResult.error, auto().failures], [at(4).toISOString(), 'An archive is already running.', null], 'since the first time');
    assert.equal(row(id).status, 'running');
    db.names.clear();
    db.exec('DELETE FROM visitor_archives');
    // the records changed, so they were kept: a try that failed
    db.before = (sql) => (/FOR UPDATE$/.test(sql) && /FROM feedback WHERE/.test(sql) ? errorOf('ER_NO_SUCH_TABLE') : null);
    await scheduler.tick(at(4, 30));
    await idle();
    db.before = () => null;
    assert.deepEqual([auto().failingSince, auto().lastAutomaticResult.status, auto().failures.count], [at(4).toISOString(), 'saved', 1]);
    assert.deepEqual([(await overview()).failingSince, (await overview()).lastResult.status], [at(4).toISOString(), 'saved']);
    // it works again
    fs.writeFileSync(paths.dataFile('visitor-archive-state.json'), JSON.stringify({ ...auto(), failures: null }));
    await scheduler.tick(at(6));
    await idle();
    assert.deepEqual([auto().failingSince, auto().lastAutomaticResult.status, left().records], [null, 'done', 0]);
    assert.equal((await overview()).failingSince, null);
    // nothing to archive counts as working too
    fs.writeFileSync(paths.dataFile('visitor-archive-state.json'), JSON.stringify({ failingSince: at(4).toISOString() }));
    await scheduler.tick(at(7));
    assert.deepEqual([auto().failingSince, auto().lastAutomaticResult.status], [null, 'nothing-due']);
    // and an archive that is not due did not fail
    db.goAway();
    await scheduler.tick(at(8));
    assert.equal(auto().failingSince, null);
    settle({ automatic: { ...AUTO.automatic, enabled: false } });
    fs.rmSync(paths.dataFile('visitor-archive-state.json'));
    await scheduler.tick(at(9));
    assert.equal(auto().failingSince, null, 'and one that is switched off neither');
    // the page tells a broken settings file in its own note, so the tile does not blame the database for it
    settle(AUTO);
    db.comeBack();
    await overview();
    db.goAway();
    fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), '{ "automatic": ');
    await scheduler.tick(at(10));
    assert.equal(auto().failingSince, null, 'the settings are the reason then');
    settle(AUTO);
    // the database goes away between the recovery and the count of what is due: that is not one of the three tries either
    db.comeBack();
    db.before = (sql) => (/^\s*SELECT/.test(sql) && /FROM feedback/.test(sql) ? errorOf('PROTOCOL_CONNECTION_LOST', { fatal: true }) : null);
    await scheduler.tick(at(11));
    db.before = () => null;
    assert.deepEqual([auto().failingSince, auto().lastAutomaticResult.error, auto().failures], [at(11).toISOString(), 'The database did not answer.', null]);
});

test('a last automatic archive that lies ahead does not stop the next one, and one that was not due is not started by a clock far ahead', async (t) => {
    const STATE = paths.dataFile('visitor-archive-state.json'), CLOCK = paths.dataFile('run-state.json');
    t.after(() => { fs.rmSync(CLOCK, { force: true }); clockCheck.reset(); });
    const DAY = 24 * 60 * 60 * 1000, ahead = '2030-01-01T00:00:00.000Z';
    fresh();
    settle({ ...AUTO, automatic: { ...AUTO.automatic, time: '12:00' } }); // 04:00 UTC
    fs.writeFileSync(STATE, JSON.stringify({ lastAutomaticAt: ahead, failingSince: ahead }));
    assert.equal(auto().failingSince, null, 'a time ahead is no time since when it fails');
    await scheduler.tick(at(5));
    assert.deepEqual([left(), auto().countFrom], [ALL_LEFT, { at: at(5).toISOString(), from: [ahead] }], 'not at once');
    await scheduler.tick(at(27));
    assert.deepEqual([left(), auto().countFrom.at], [ALL_LEFT, at(5).toISOString()], 'and the time it counts from does not move');
    // the clock is a year ahead by the uptime: nothing is deleted, and the page says when it can be
    const saveClock = (more) => { clockCheck.reset(); fs.writeFileSync(CLOCK, JSON.stringify({ aliveAt: new Date().toISOString(), up: Math.round(os.uptime() * 1000), clock: { expected: Date.now() - 365 * DAY, needMs: 365 * DAY / 72, ranMs: 0, ...more } })); };
    for (const state of [undefined, 'null']) {
        saveClock();
        if (state) fs.writeFileSync(STATE, state);
        const days = (auto().waitsUntil - Date.now()) / DAY;
        assert.ok(days > 5 && days <= 5.1, String(days));
        await scheduler.tick(at(28));
        assert.deepEqual([left(), runner.isBusy()], [ALL_LEFT, false]);
    }
    const held = await overview();
    assert.ok(Date.parse(held.nextDueAt) >= Date.now() + 5 * DAY);
    assert.equal(held.waitsForClock, true);
    // sure again: it runs, once
    saveClock({ expected: Date.now() });
    fs.writeFileSync(STATE, JSON.stringify({ lastAutomaticAt: ahead, countFrom: { at: at(5).toISOString(), from: [ahead] } }));
    await scheduler.tick(at(28));
    await idle();
    assert.deepEqual([left().records, auto().lastAutomaticAt, auto().lastAutomaticResult.status], [0, at(28).toISOString(), 'done']);
    db.asked.length = 0;
    await scheduler.tick(at(28, 15));
    assert.deepEqual([auto().lastAutomaticAt, runner.isBusy()], [at(28).toISOString(), false]);
    // a switch-on that lies ahead does not hide that it fails
    settle({ ...AUTO, automatic: { ...AUTO.automatic, enabledAt: ahead } });
    fs.writeFileSync(STATE, JSON.stringify({ failingSince: at(4).toISOString() }));
    assert.equal(auto().failingSince, at(4).toISOString());
});

test('an automatic archive that takes longer than a tick is not called a failure', async () => {
    fresh();
    settle(AUTO);
    let end;
    db.onCommit = (commit) => { end = commit; };
    await scheduler.tick(at(4));
    await until(() => end);
    db.asked.length = 0;
    await scheduler.tick(at(4, 15));
    assert.ok(!db.asked.some(({ sql }) => /FROM feedback/.test(sql)), 'and it does not count the records for a second one');
    assert.deepEqual([runner.isBusy(), auto().failingSince, auto().lastAutomaticResult], [true, null, undefined]);
    db.before = (sql) => (/^SELECT \* FROM visitor_archives WHERE status IN/.test(sql) ? errorOf('PROTOCOL_CONNECTION_LOST', { fatal: true }) : null);
    await scheduler.tick(at(4, 30));
    db.before = () => null;
    assert.deepEqual([runner.isBusy(), auto().failingSince, auto().lastAutomaticResult], [true, null, undefined], 'the run waits for the database, so it has not failed');
    end();
    await idle();
    assert.deepEqual([auto().failingSince, auto().lastAutomaticResult.status], [null, 'done']);
});

test('a failure from before the automatic archive was switched off and on again is over', async () => {
    fresh();
    const failed = { failingSince: at(4).toISOString(), lastAutomaticResult: { at: at(4).toISOString(), status: 'failed', runId: null, error: 'x' } };
    fs.writeFileSync(paths.dataFile('visitor-archive-state.json'), JSON.stringify(failed));
    const switchedOn = (when) => settle({ ...AUTO, automatic: { ...AUTO.automatic, enabledAt: when.toISOString() } });
    switchedOn(at(3));
    assert.equal((await overview()).failingSince, at(4).toISOString());
    switchedOn(at(5));
    assert.equal((await overview()).failingSince, null);
    // a damaged state file counts as an empty one, and the page still opens
    for (const damaged of ['null', '7', '[1]', '{ "failingSince"']) {
        fs.writeFileSync(paths.dataFile('visitor-archive-state.json'), damaged);
        assert.deepEqual([{ ...auto(), failingSince: null }, (await overview()).failingSince], [{ failingSince: null, damaged: true }, null], damaged);
    }
    db.goAway();
    await scheduler.tick(new Date(at(5).getTime() + 30 * 3600 * 1000));
    assert.equal(auto().failingSince, new Date(at(5).getTime() + 30 * 3600 * 1000).toISOString(), 'a new failure has its own time');
    settle({ automatic: { ...AUTO.automatic, enabled: false } });
    assert.equal(auto().failingSince, null);
});

test('an automatic run that was ended later tells its real end', async () => {
    fresh();
    settle(AUTO);
    db.onCommit = (commit) => { commit(); db.goAway(); };
    await scheduler.tick(at(4));
    await idle();
    db.comeBack();
    let seen = await overview();
    assert.deepEqual([seen.lastResult.status, seen.failingSince !== null], ['interrupted', true]);
    assert.match(seen.lastResult.error, /^The records were deleted, but the clean-up of their photos has not finished/);
    await runner.ensureRecovered();
    seen = await overview();
    assert.deepEqual([seen.lastResult.status, seen.lastResult.error, seen.failingSince], ['done', null, null]);
});

test('an option is looked up only when its number is the whole answer, and only in its own question', async () => {
    fresh(1);
    db.exec(`DELETE FROM questions; DELETE FROM question_options;
        INSERT INTO questions VALUES (1, 'How old are you?', 'choice', 1), (2, 'How many?', 'choice', 2), (3, 'Why?', 'text', 3);
        INSERT INTO question_options VALUES (5, 1, 'Under 18', 1), (12, 1, '18 to 25', 2), (13, 2, '12', 1), (14, 2, '5', 2), (15, 2, 'more', 3), (16, 2, '13', 4)`);
    const answers = [[1, '18 to 25'], [1, '5'], [1, '5 and a half'], [1, '12'], [1, '13'], [1, '99'], [2, '5'], [2, '15'], [2, '14'], [2, '13'], [3, '5'], [1, '5\n'], [1, '05'], [1, ' 5'], [1, '%']];
    answers.forEach(([question, value], n) => db.add('feedback_answers', { id: n + 1, feedback_id: 1, question_id: question, answer_value: value }));
    const shown = ['18 to 25', 'Under 18', '5 and a half', '18 to 25', '13', '99', '5', 'more', '5', '13', '5', '5\n', '05', ' 5', '%'];
    const { CHOICE_JOIN } = require('../../backend/features/admin/feedbackList');
    const rows = db.rows(`SELECT fa.id, COALESCE(qo.option_label, fa.answer_value) AS shown FROM feedback_answers fa LEFT JOIN questions q ON q.id = fa.question_id ${CHOICE_JOIN} ORDER BY fa.id`);
    assert.deepEqual(rows.map((one) => one.shown), shown);

    // the archive writes the same words into its file
    const id = await start({ deleteAfter: false });
    await idle();
    const data = await writer.readArchiveData(path.join(ZIPS, row(id).file_name));
    assert.deepEqual(data.feedback[0].answers.map((one) => one.answer_text), shown);
});

// <Jun Kai end>
