// Owner: Role 3, Jun Kai.
// Unit tests for the look at the finished zip of an archive right before its records are deleted (finishedFile.js,
// visitorRunner.js): a file that goes away, is changed or gives no answer after it was checked. The real code and its real SQL
// run on a small SQLite file with real zips in a folder of this test, see helpers/archiveDb.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { archiveDb, fasterClock } = require('./helpers/archiveDb');
const { until } = require('./helpers/until');
const wait = fasterClock(200);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-looks-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const ZIPS = path.join(folder, 'zips'), AWAY = path.join(folder, 'zips-away');
for (const dir of [ZIPS, paths.DATA, path.join(paths.UPLOADS, 'photos')]) fs.mkdirSync(dir, { recursive: true });

const said = [];
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = (line) => { said.push(`${name}: ${line}`); };

const settings = require('../../backend/config/defaults/visitor-archive-settings.json');
const cacheStore = require('../../backend/features/analysis/cacheStore');
const runner = require('../../backend/features/archive/visitorRunner');
const scheduler = require('../../backend/features/archive/visitorScheduler');
const photoDelete = require('../../backend/features/archive/photoDelete');

const purged = [];
cacheStore.purgeTexts = async (texts) => { purged.push(...texts); return 0; };
test.after(() => db.end());

const OLD = new Date('2020-06-10T03:00:00Z');
const photo = (n) => path.join(paths.UPLOADS, 'photos', `Mei_${n}.png`);

function fresh() {
    db.before = () => null;
    db.onCommit = null;
    db.names.clear();
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users; DELETE FROM audit_logs');
    for (const file of [paths.dataFile('visitor-archive-state.json'), path.join(paths.DATA, 'photos-to-delete')]) fs.rmSync(file, { recursive: true, force: true });
    if (fs.existsSync(AWAY)) { fs.rmSync(ZIPS, { recursive: true, force: true }); fs.renameSync(AWAY, ZIPS); }
    for (const name of fs.readdirSync(ZIPS)) fs.rmSync(path.join(ZIPS, name));
    fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), JSON.stringify({ ...settings, folder: ZIPS, leaves: 'remove' }));
    for (const n of [1, 2]) {
        fs.writeFileSync(photo(n), 'photo');
        db.add('users', { id: n, name: `Visitor ${n}`, created_at: OLD, last_visit: OLD });
        db.add('feedback', { id: n, user_id: n, comment: `pledge ${n}`, metadata: '{}', photo_path: `photos/Mei_${n}.png`, created_at: OLD });
    }
    said.length = purged.length = 0;
}
const CRITERIA = { types: ['feedback'], feedbackBefore: new Date('2021-01-01T00:00:00Z'), lostFoundBefore: null, onlyResolved: false, includePhotos: true };
const start = (more = {}) => runner.startRun({ trigger: 'manual', startedBy: 'staff', criteria: CRITERIA, deleteAfter: true, folder: ZIPS, ...more });
const settled = async () => { await wait(5); for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate); };
const idle = async () => { await until(() => !runner.isBusy()); await settled(); };
const row = (id) => db.rows('SELECT * FROM visitor_archives WHERE id = ?', id)[0];
const left = () => ({ records: db.rows('SELECT id FROM feedback').length, visitors: db.rows('SELECT id FROM users').length, photos: [1, 2].filter((n) => fs.existsSync(photo(n))).length });
const NOTHING_LEFT = { records: 0, visitors: 0, photos: 0 }, ALL_LEFT = { records: 2, visitors: 2, photos: 2 }, ONLY_PHOTOS = { records: 0, visitors: 0, photos: 2 };
const theZip = () => path.join(ZIPS, db.rows('SELECT file_name FROM visitor_archives ORDER BY id DESC LIMIT 1')[0].file_name);

// Does something to the files right before a statement of the code runs. MOMENTS: before the delete begins, at its last
// statement, at the last question of the save gate before the commit, and after the commit
const MOMENTS = {
    'before the delete': (sql, params) => /^UPDATE visitor_archives SET \?/.test(sql) && params[0].stage === 'deleting',
    'in the delete': (sql) => /SET status = 'cleaning'/.test(sql),
    'at the last question before the commit': (sql, params, asked) => /visitor_save_gate WHERE holder/.test(sql) && params[0] === 'save' && /SET status = 'cleaning'/.test(asked.at(-2).sql),
    'after the commit': (sql, params) => /^UPDATE visitor_archives SET \?/.test(sql) && params[0].stage === 'cleaning'
};
function at(moment, work, times = 1) {
    let done = 0;
    db.before = (sql, params) => {
        if (done < times && MOMENTS[moment](sql, params, db.asked)) { done += 1; work(theZip()); }
        return null;
    };
    return () => done;
}
const gone = (zip) => fs.rmSync(zip);
// the same size, and also the same time when keepTime is set
function rewritten(zip, { where = 0.5, keepTime = false } = {}) {
    const { size, atime, mtime } = fs.statSync(zip), handle = fs.openSync(zip, 'r+'), one = Buffer.alloc(1), place = Math.floor(size * where);
    fs.readSync(handle, one, 0, 1, place);
    one[0] ^= 0xff;
    fs.writeSync(handle, one, 0, 1, place);
    fs.closeSync(handle);
    fs.utimesSync(zip, atime, keepTime ? mtime : new Date(mtime.getTime() + 5000));
    assert.equal(fs.statSync(zip).size, size);
}

const GONE = 'The finished file was gone before anything was deleted, so nothing was deleted. A virus scanner can have taken it away, or somebody deleted it. Find out why, then archive again.';
const CHANGED = 'The finished file was changed or damaged after it was written, so nothing was deleted. Another program or a bad drive can do that. Archive again, on another drive if it happens once more.';
const NO_FOLDER = `The archive was saved and checked, but its folder ${ZIPS} was not there any more right before the delete, so nothing was deleted. Connect its drive, then archive again.`;
const UNREAD = (why) => `The archive was saved and checked, but its file could not be read once more right before the delete (${why}), so nothing was deleted. Archive again in a minute.`;

test('without a fault the records and their photos go, and the file stays', async () => {
    fresh();
    const id = await start();
    await idle();
    assert.deepEqual([row(id).status, row(id).error_message, left(), fs.existsSync(theZip())], ['done', null, NOTHING_LEFT, true]);
});

test('the finished file goes away before the commit: nothing is deleted, and the run says that it has no file', async () => {
    for (const moment of ['before the delete', 'in the delete', 'at the last question before the commit']) {
        fresh();
        const ends = [], done = at(moment, gone);
        const id = await start({ onFinish: (end) => ends.push([end.status, end.error]) });
        await idle();
        assert.deepEqual([done(), left()], [1, ALL_LEFT], moment);
        assert.deepEqual([row(id).status, row(id).file_state, row(id).error_message, row(id).visitors_deleted], ['failed', 'none', GONE, 0], moment);
        assert.deepEqual([ends, fs.readdirSync(ZIPS)], [[['failed', GONE]], []], 'no checksum file of a zip that is not there');
        assert.ok(!said.some((line) => /records deleted|records kept/.test(line)), said.join('\n'));
    }
});

test('a file with other content is not the copy: also with the same size', async () => {
    for (const [moment, where] of [['before the delete', 0.5], ['in the delete', 0], ['in the delete', 0.5], ['in the delete', 0.999]]) {
        fresh();
        const done = at(moment, (zip) => rewritten(zip, { where }));
        const id = await start();
        await idle();
        assert.deepEqual([done(), left(), row(id).status, row(id).error_message], [1, ALL_LEFT, 'failed', CHANGED], `${moment} ${where}`);
        assert.deepEqual([row(id).file_state, fs.existsSync(theZip())], ['present', true], 'the file is not ours to judge: it stays, and Check file tells about it');
    }
    fresh();
    at('in the delete', (zip) => fs.appendFileSync(zip, 'more'));
    const id = await start();
    await idle();
    assert.deepEqual([left(), row(id).status, row(id).error_message], [ALL_LEFT, 'failed', CHANGED]);
});

test('a program that only changes the time of the file does not stop the archive: the whole file is read once more', async () => {
    fresh();
    const later = (zip) => { const { atime, mtime } = fs.statSync(zip); fs.utimesSync(zip, atime, new Date(mtime.getTime() + 60000)); };
    let done = at('in the delete', later);
    let id = await start();
    await idle();
    assert.deepEqual([done(), row(id).status, row(id).error_message, left()], [1, 'done', null, NOTHING_LEFT]);

    fresh();
    done = at('in the delete', later, 99);
    id = await start();
    await idle();
    assert.deepEqual([done(), row(id).status, left()], [3, 'saved', ALL_LEFT], 'not for ever');
    assert.equal(row(id).error_message, UNREAD('another program keeps changing it'));
});

test('the folder is gone, or another one stands in its place: the file may be whole, so the run says saved', async () => {
    fresh();
    at('in the delete', () => fs.renameSync(ZIPS, AWAY));
    let id = await start();
    await idle();
    assert.deepEqual([left(), row(id).status, row(id).file_state, row(id).error_message], [ALL_LEFT, 'saved', 'present', NO_FOLDER]);

    // another stick with the same letter, and with a file of the same name
    fresh();
    at('in the delete', (zip) => { fs.renameSync(ZIPS, AWAY); fs.mkdirSync(ZIPS); fs.cpSync(path.join(AWAY, path.basename(zip)), zip, { preserveTimestamps: true }); });
    id = await start();
    await idle();
    assert.deepEqual([left(), row(id).status, row(id).file_state, row(id).error_message], [ALL_LEFT, 'saved', 'present', NO_FOLDER]);
});

test('a file that cannot be read, or gives no answer in time: not known is not "there"', async (t) => {
    const real = fs.promises.open;
    let answer = () => null, free = () => {};
    t.mock.method(fs.promises, 'open', (file, ...rest) => answer(String(file)) || real.call(fs.promises, file, ...rest));
    fresh();
    at('in the delete', () => { answer = (file) => (file.endsWith('.zip') ? Promise.reject(Object.assign(new Error('EBUSY: made up'), { code: 'EBUSY' })) : null); });
    let id = await start();
    await idle();
    assert.deepEqual([left(), row(id).status, row(id).file_state, row(id).error_message], [ALL_LEFT, 'saved', 'present', UNREAD('EBUSY')]);

    answer = () => null;
    fresh();
    const { LIMITS } = require('../../backend/features/archive/finishedFile');
    t.after(() => { LIMITS.lookMs = 5000; });
    LIMITS.lookMs = 60;
    at('in the delete', () => { answer = (file) => (file.endsWith('.zip') ? new Promise((resolve, reject) => { free = () => reject(new Error('too late')); }) : null); });
    id = await start();
    await idle();
    assert.deepEqual([left(), row(id).status, row(id).error_message], [ALL_LEFT, 'saved', UNREAD('its drive did not answer in time')]);
    answer = () => null;
    free(); // the drive answers at last, and the next question to it goes through
    await settled();
    fresh();
    id = await start();
    await idle();
    assert.deepEqual([row(id).status, left()], ['done', NOTHING_LEFT]);
});

test('the file goes after the commit: the records are gone, so the photos stay and the run says so', async () => {
    fresh();
    at('after the commit', gone);
    let id = await start();
    await idle();
    assert.deepEqual([left(), row(id).status, row(id).visitors_deleted], [ONLY_PHOTOS, 'done', 2]);
    assert.equal(row(id).error_message, 'The records were deleted, but the finished file was gone after that, so their photos were kept in the uploads folder of the kiosk.');
    assert.deepEqual(purged.sort(), ['pledge 1', 'pledge 2'], 'the words of the deleted records still leave the stored answers');
    // the retention clean up goes through the notes of photos that still have to go: these are not in one
    await photoDelete.tryAgain(async (sql, params) => (await db.pool.promise().query(sql, params))[0]);
    assert.equal(left().photos, 2);

    fresh();
    at('after the commit', (zip) => rewritten(zip));
    id = await start();
    await idle();
    assert.deepEqual([left(), row(id).status, row(id).error_message], [ONLY_PHOTOS, 'done', 'The records were deleted, but the finished file was changed after that, so their photos were kept in the uploads folder of the kiosk.']);
});

test('a server that stopped between the commit and the photos: the next one looks at the file of this run, and at no other', async () => {
    async function stopped(id) {
        db.exec(`UPDATE visitor_archives SET status = 'cleaning', stage = 'cleaning', finished_at = NULL, delete_records = 1 WHERE id = ${id}`);
        db.exec('DELETE FROM feedback; DELETE FROM users');
        await runner.ensureRecovered();
        await settled();
    }
    fresh();
    let id = await start({ deleteAfter: false });
    await idle();
    await stopped(id);
    assert.deepEqual([row(id).status, row(id).error_message, left().photos], ['done', null, 0], 'its own whole file: the photos go');

    // a whole zip of another archive under the same name: another stick with the same letter
    fresh();
    const other = await start({ deleteAfter: false });
    await idle();
    const foreign = fs.readFileSync(theZip());
    db.exec(`DELETE FROM visitor_archives WHERE id = ${other}; UPDATE feedback SET comment = 'something longer' WHERE id = 1`);
    fs.rmSync(path.join(ZIPS, fs.readdirSync(ZIPS).find((name) => name.endsWith('.zip'))));
    for (const name of fs.readdirSync(ZIPS)) fs.rmSync(path.join(ZIPS, name));
    id = await start({ deleteAfter: false });
    await idle();
    fs.writeFileSync(theZip(), foreign);
    await stopped(id);
    assert.deepEqual([row(id).status, row(id).error_message, left().photos], ['done', 'The records were deleted, but the archive file is not the one that was written, so the photo clean-up was not finished.', 2]);
});

test('the automatic archive goes the same way, and tries again later', async () => {
    fresh();
    fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), JSON.stringify({ ...settings, folder: ZIPS, leaves: 'remove', automatic: { ...settings.automatic, enabled: true, enabledAt: '2026-01-01T00:00:00.000Z' } }));
    at('in the delete', gone);
    await scheduler.tick();
    await idle();
    const { lastAutomaticResult: last, failures } = runner.readAutomationState();
    assert.deepEqual([left(), last.status, last.error, Boolean(failures)], [ALL_LEFT, 'failed', GONE, true]);
});

test('what the short look sees of a large file, and what only the whole file shows', async () => {
    const { createHash } = require('node:crypto');
    const { readAgain, look, lookWell } = require('../../backend/features/archive/finishedFile');
    fresh();
    const file = path.join(ZIPS, 'large.zip'), content = Buffer.alloc(400 * 1024, 'visitor');
    const written = { file, size: content.length, sha256: createHash('sha256').update(content).digest('hex') };
    const kind = (work) => work.then(() => 'the same', (error) => error.fileLost);
    for (const [where, keepTime, short, whole] of [[0, true, 'touched', 'changed'], [0.999, true, 'touched', 'changed'], [0.5, false, 'touched', 'changed'],
        [0.5, true, 'the same', 'the same']]) { // the last one is not covered: the middle, and the old time put back
        fs.writeFileSync(file, content);
        fs.utimesSync(file, OLD, OLD); // whole seconds, so that the old time can be put back exactly
        const mark = await readAgain(written);
        assert.equal(await kind(look(mark)), 'the same');
        rewritten(file, { where, keepTime });
        assert.deepEqual([await kind(look(mark)), await kind(lookWell(mark)), await kind(readAgain(written))], [short, whole, 'changed'], `${where} ${keepTime}`);
    }
    // the size of the row is a text when MySQL gives a BIGINT as one
    fs.writeFileSync(file, content);
    assert.equal(await kind(readAgain({ ...written, size: String(written.size) })), 'the same');
    assert.equal(await kind(readAgain({ ...written, size: null, sha256: null })), 'changed', 'a row that does not say what was written');
    assert.equal(await kind(readAgain({ ...written, place: null })), 'away', 'the place was not known when the file was written');
    assert.equal(await kind(readAgain({ ...written, file: path.join(ZIPS, 'no folder', 'large.zip') })), 'away');
});

test('a drive that hangs while the whole file is read holds nobody for ever', async (t) => {
    const gate = require('../../backend/features/archive/silentDrive');
    const finished = require('../../backend/features/archive/finishedFile'), real = fs.promises.open, before = finished.LIMITS.pieceMs;
    t.after(() => { finished.LIMITS.pieceMs = before; });
    finished.LIMITS.pieceMs = 60;
    fresh();
    const file = path.join(ZIPS, 'slow.zip'), written = { file, size: 3, sha256: 'x' };
    fs.writeFileSync(file, 'zip');
    let closed = 0, calls = 0;
    const lateHandle = { close: async () => { closed += 1; } };
    for (const hangs of [1, 2, 3]) { // the short look, the opening, the first piece
        calls = 0;
        t.mock.method(fs.promises, 'open', async (...args) => {
            calls += 1;
            if (calls === hangs) return new Promise((resolve) => { setTimeout(resolve, 200 * 200, lateHandle); }); // 200 ms
            const handle = await real.apply(fs.promises, args);
            if (hangs === 3 && calls === 2) handle.read = () => new Promise((resolve) => { setTimeout(resolve, 200 * 200, { bytesRead: 0 }); });
            return handle;
        });
        await assert.rejects(finished.readAgain(written), { fileLost: 'unread', why: 'its drive did not answer in time' }, String(hangs));
        t.mock.restoreAll();
        await until(() => gate.callsOut() === 0); // the drive answers again
    }
    await until(() => closed === 2); // both files that opened too late are closed
    // the folder gives no answer, and the file in it can still be opened
    t.mock.method(fs.promises, 'stat', async () => { throw new Error('EIO: made up'); });
    await assert.rejects(finished.readAgain({ ...written, sha256: require('node:crypto').createHash('sha256').update('zip').digest('hex') }), { fileLost: 'away' });
});

test('an archive that keeps the records is as before: the file is not read a second time', async (t) => {
    fresh();
    const finished = require('../../backend/features/archive/finishedFile');
    t.mock.method(finished, 'readAgain');
    const id = await start({ deleteAfter: false });
    await idle();
    assert.deepEqual([row(id).status, left(), finished.readAgain.mock.callCount()], ['saved', ALL_LEFT, 0]);
});
// <Jun Kai end>
