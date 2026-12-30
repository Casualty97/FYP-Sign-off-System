// Owner: Role 3, Jun Kai.
// Unit tests for two rules about photos of visitors. A photo that another record still shows stays, in whatever way that record
// stores its path. And when most photos of a folder are missing, it may not be the folder that they were saved in, so an archive that
// deletes the records asks staff first (photoFolders.js). The real code and its real SQL run on a small SQLite file with real photos
// and real zips in a folder of this test, see helpers/archiveDb.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { archiveDb, fasterClock } = require('./helpers/archiveDb');
const { request } = require('./helpers/kioskRoutes');
const { until } = require('./helpers/until');
const wait = fasterClock(200);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-stay-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
for (const name of Object.keys(require.cache)) if (name.includes(`${path.sep}backend${path.sep}`)) delete require.cache[name];
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const ZIPS = path.join(folder, 'zips');
for (const dir of [ZIPS, paths.DATA]) fs.mkdirSync(dir, { recursive: true });

const said = [];
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = (line) => { said.push(`${name}: ${line}`); };
const settings = require('../../backend/config/defaults/visitor-archive-settings.json');
const runner = require('../../backend/features/archive/visitorRunner');
const scheduler = require('../../backend/features/archive/visitorScheduler');
const { lostFolders, lostText } = require('../../backend/features/archive/photoFolders');
const { photosOfDeleted, tryAgain } = require('../../backend/features/archive/photoDelete');
const { cleanupExpiredData } = require('../../backend/features/archive/retention');
require('../../backend/core/clockCheck').waitMs = () => 0;
require('../../backend/features/analysis/cacheStore').purgeTexts = async () => 0;
test.after(() => db.end());

const OLD = new Date('2020-06-10T03:00:00Z'), NEW = new Date('2026-12-01T03:00:00Z'), BEFORE = new Date('2021-01-01T00:00:00Z');
const FOLDERS = { photo_path: 'photos', processed_photo_path: 'processed', item_photo_path: 'lost-found' };
const upload = (name) => path.join(paths.UPLOADS, ...name.split('/'));
const isThere = (name) => fs.existsSync(upload(name));
const put = (name) => fs.writeFileSync(upload(name), crypto.randomBytes(32));
const query = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
const errorOf = (code) => Object.assign(new Error(`${code}: made up`), { code });

const save = (more) => fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), JSON.stringify({ ...settings, folder: ZIPS, leaves: 'remove', ...more }));
function fresh() {
    db.before = () => null;
    db.names.clear();
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users; DELETE FROM lost_found_reports');
    for (const file of [path.join(paths.DATA, 'photos-to-delete'), paths.UPLOADS]) fs.rmSync(file, { recursive: true, force: true });
    for (const name of Object.values(FOLDERS)) fs.mkdirSync(upload(name), { recursive: true });
    for (const name of fs.readdirSync(ZIPS)) fs.rmSync(path.join(ZIPS, name));
    fs.rmSync(paths.dataFile('visitor-archive-state.json'), { force: true });
    save();
    said.length = 0;
}
// a sign off, or a lost and found report when it has an item photo
function add(id, photos, { at = OLD, retention = 'longterm' } = {}) {
    if (photos.item_photo_path) { db.add('lost_found_reports', { id, ...photos, status: 'resolved', created_at: at, updated_at: at }); return; }
    db.add('users', { id, name: `Visitor ${id}`, created_at: at, last_visit: at });
    db.add('feedback', { id, user_id: id, comment: `pledge ${id}`, metadata: '{}', data_retention: retention, created_at: at, ...photos });
}
const CRITERIA = { types: ['feedback', 'lostFound'], feedbackBefore: BEFORE, lostFoundBefore: BEFORE, onlyResolved: false, includePhotos: true };
const row = (id) => db.rows('SELECT * FROM visitor_archives WHERE id = ?', id)[0];
async function archive(more = {}) {
    const id = await runner.startRun({ trigger: 'manual', startedBy: 'staff', criteria: CRITERIA, deleteAfter: true, folder: ZIPS, ...more });
    await until(() => !runner.isBusy());
    await wait(5);
    return row(id);
}
const records = () => db.rows('SELECT id FROM feedback').length + db.rows('SELECT id FROM lost_found_reports').length;
const notes = () => { const dir = path.join(paths.DATA, 'photos-to-delete'); return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0; };

// ---- a photo that two records show ----
const FORMS = {
    'as today': (dir, name) => `${dir}/${name}`,
    'only a name': (dir, name) => name,
    'uploads in front': (dir, name) => `uploads/${dir}/${name}`,
    'a slash and uploads in front': (dir, name) => `/uploads/${dir}/${name}`,
    'a backslash': (dir, name) => `${dir}\\${name}`,
    'both kinds of slashes': (dir, name) => `uploads\\${dir}/${name}`,
    'two slashes': (dir, name) => `${dir}//${name}`,
    'a dot in front': (dir, name) => `./${dir}/${name}`,
    'a way round': (dir, name) => `processed/../${dir}/${name}`,
    'a slash at the end': (dir, name) => `${dir}/${name}/`,
    'spaces around it': (dir, name) => ` ${dir}/${name} `,
    'backend in front': (dir, name) => `backend/uploads/${dir}/${name}`,
    'a full path of another PC': (dir, name) => `D:\\old kiosk\\uploads\\${dir}\\${name}`,
    'the full path of this kiosk': (dir, name) => upload(`${dir}/${name}`),
    'an address': (dir, name) => `http://localhost:3000/uploads/${dir}/${name}`
};

test('a photo that a record still shows stays, in whatever way the two records store its path', async () => {
    const lost = [];
    for (const [form, stored] of Object.entries(FORMS)) {
        for (const [column, dir] of Object.entries(FOLDERS)) {
            const photo = `${dir}/Mei_1.png`, gone = { [column]: photo }, stays = { [column]: stored(dir, 'Mei_1.png') };
            // the archive: the one that goes agreed to temporary storage only, so no zip has the photo
            fresh();
            put(photo);
            add(1, gone, { retention: 'temporary' });
            add(2, stays, { at: NEW });
            const run = await archive();
            if (!isThere(photo) || run.status !== 'done' || records() !== 1) lost.push(`archive, ${form}, ${column}: ${run.status}`);
            // the same record is deleted by hand (Feedback Data and Archived Feedback both do it like this), and the two change places
            for (const [one, other] of [[gone, stays], [stays, gone]]) {
                fresh();
                put(photo);
                add(2, other, { at: NEW });
                const answer = await photosOfDeleted([{ id: 1, ...one }]).finish(query);
                if (!isThere(photo) || answer.deleted || answer.note) lost.push(`delete, ${form}, ${column}${one === stays ? ', the other way round' : ''}: ${JSON.stringify(answer)}`);
                if (other[column].endsWith('/')) continue; // for a delete by hand such a path names no photo, so that one stays
                // and with the last of them it goes
                db.exec('DELETE FROM feedback; DELETE FROM lost_found_reports');
                const last = await photosOfDeleted([{ id: 2, ...other }]).finish(query);
                if (isThere(photo) || last.deleted !== 1) lost.push(`the last one, ${form}, ${column}: ${JSON.stringify(last)}`);
            }
        }
    }
    assert.deepEqual(lost, []);
});

test('the clean up that tries again asks the records too, and one that comes in the meantime keeps its photo', async (t) => {
    fresh();
    put('photos/Mei_1.png');
    t.mock.method(fs.promises, 'unlink', async () => { throw errorOf('EBUSY'); });
    assert.equal((await photosOfDeleted([{ id: 1, photo_path: 'photos/Mei_1.png' }]).finish(query)).left, 1);
    t.mock.restoreAll();
    add(2, { photo_path: 'photos\\Mei_1.png' }, { at: NEW });
    t.mock.method(Date, 'now', () => new Date().getTime() + 11 * 60 * 1000); // a younger note can belong to a delete that still runs
    assert.deepEqual([await tryAgain(query), isThere('photos/Mei_1.png'), notes()], [{ deleted: 0, left: 0 }, true, 0]);
});

test('only the photo that a record shows is kept, and when nobody can say which one that is, all it can mean', async (t) => {
    // the path of 2 names a photo of its own that is there, so the one with the same name in the folder of the column is not shown
    fresh();
    fs.mkdirSync(upload('photos/2025'));
    for (const name of ['photos/Mei_1.png', 'photos/2025/Mei_1.png', 'photos/Mei_10.png']) put(name);
    add(2, { photo_path: 'photos/2025/Mei_1.png', processed_photo_path: 'photos/xMei_10.png' }, { at: NEW });
    assert.equal((await photosOfDeleted([{ id: 1, photo_path: 'photos/Mei_1.png' }, { id: 3, photo_path: 'photos/Mei_10.png' }]).finish(query)).deleted, 2);
    assert.ok(isThere('photos/2025/Mei_1.png'));
    // that photo gives no answer now
    put('photos/Mei_1.png');
    const real = fs.promises.lstat;
    t.mock.method(fs.promises, 'lstat', (file, ...more) => (/2025/.test(file) ? Promise.reject(errorOf('EIO')) : real.call(fs.promises, file, ...more)));
    assert.equal((await photosOfDeleted([{ id: 1, photo_path: 'photos/Mei_1.png' }]).finish(query)).deleted, 0);
    assert.ok(isThere('photos/Mei_1.png'));
});

test('staff are told about a photo outside uploads only when the last record that shows it goes', async () => {
    fresh();
    const photo = path.join(folder, 'old kiosk/photos/Mei_1.png'); // beside uploads
    fs.mkdirSync(path.dirname(photo), { recursive: true });
    fs.writeFileSync(photo, 'x');
    add(2, { photo_path: '..//old kiosk/./photos/Mei_1.png' }, { at: NEW });
    const gone = () => photosOfDeleted([{ id: 1, photo_path: '../old kiosk/photos/Mei_1.png' }]).finish(query);
    assert.equal((await gone()).left, 0);
    db.exec('DELETE FROM feedback');
    assert.deepEqual([(await gone()).left, fs.existsSync(photo)], [1, true]);
});

test('every record is asked, not only the first 2,000, and without an answer about all of them nothing goes', async () => {
    fresh();
    db.exec("WITH RECURSIVE n(id) AS (SELECT 10 UNION ALL SELECT id + 1 FROM n WHERE id < 4500) INSERT INTO users (id, name) SELECT id, 'Visitor' FROM n; INSERT INTO feedback (id, user_id, photo_path) SELECT id, id, 'photos/other_' || id || '.png' FROM users");
    put('photos/Mei_1.png');
    // more than ten photos: MySQL is not asked for their names, and every path is read
    const gone = () => photosOfDeleted(Array.from({ length: 12 }, (none, n) => ({ id: 1, photo_path: `photos/Mei_${n + 1}.png` }))).finish(query);
    let asked = 0;
    db.before = (sql) => (/photo_path AS path/.test(sql) && ++asked === 3 ? errorOf('PROTOCOL_CONNECTION_LOST') : null);
    assert.deepEqual([(await gone()).left, isThere('photos/Mei_1.png'), notes()], [1, true, 1]);
    db.before = () => null;
    assert.equal(asked, 3);
    db.exec("UPDATE feedback SET photo_path = 'photos\\Mei_1.png' WHERE id = 4500");
    assert.deepEqual([(await gone()).deleted, isThere('photos/Mei_1.png')], [0, true], 'the last of 4,491 records shows it');
    db.exec('DELETE FROM feedback WHERE id = 4500');
    db.asked = [];
    assert.deepEqual([(await gone()).deleted, isThere('photos/Mei_1.png')], [1, false]);
    assert.deepEqual(db.asked.map(({ params }) => params), [[0], [2009], [4009], [0], [0]]);
    // one photo: MySQL leaves out the other paths, and still finds this one behind the first 2,000
    put('photos/Mei_1.png');
    db.exec("UPDATE feedback SET photo_path = 'backend/uploads/photos/MEI_1.PNG' WHERE id = 4499");
    db.asked = [];
    assert.equal((await photosOfDeleted([{ id: 1, photo_path: 'photos/Mei_1.png' }]).finish(query)).deleted, 0); // Linux tells capitals apart and finds no photo of that name, and not sure means that it stays
    assert.deepEqual(db.asked.map(({ params }) => params), Array(3).fill([0, '%Mei_1.png%']));
    // a record without a photo: there is nothing to ask
    db.asked = [];
    assert.deepEqual(await photosOfDeleted([{ id: 1, photo_path: null }, { id: 2, photo_path: 'photos/' }]).finish(query), { deleted: 0, left: 0, note: '' });
    assert.deepEqual(db.asked, []);
    // two photos, each shown by a record of its own
    put('photos/Mei_2.png');
    db.exec("UPDATE feedback SET photo_path = 'photos//Mei_2.png' WHERE id = 4498");
    assert.equal((await photosOfDeleted([{ id: 1, photo_path: 'photos/Mei_1.png' }, { id: 1, photo_path: 'photos/Mei_2.png' }]).finish(query)).deleted, 0);
});

// ---- a folder of photos that is not the right one ----
const OLD_PLACE = 'photos-of-before';
// so many sign offs from 2020 with a photo each. gone: how many of the photos are not there
function kiosk(count, { gone = 0, column = 'photo_path', from = 1, at = OLD, retention } = {}) {
    for (let id = from; id < from + count; id++) {
        const name = `${FOLDERS[column]}/Mei_${id}.png`;
        if (id >= from + gone) put(name);
        add(id, { [column]: name }, { at, retention });
    }
}
// the folder was away while a server started, which made a new one (feedback/routes.js). Its photos are safe, but somewhere else
function cameBackEmpty(count) {
    kiosk(count, { gone: count });
    fs.mkdirSync(upload(OLD_PLACE), { recursive: true });
    for (let id = 1; id <= count; id++) put(`${OLD_PLACE}/Mei_${id}.png`);
}
const today = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Singapore' });
const QUESTION = (photos, day = today) => `${photos} photos are not in the folder uploads/photos. This folder was made new on ${day}, after photos had been saved, so the right folder may be somewhere else. Copy the photos of the right folder into this one, then check again.`;
const CONFIRM = 'When the photos are really gone, confirm that in the window of Archive now.';
const GONE = (photos) => `The records were deleted, but ${photos} photos were missing and have no copy. That was confirmed before the start.`;
const zips = () => fs.readdirSync(ZIPS).filter((name) => name.endsWith('.zip')).length;
const ends = (run) => [run.status, run.error_message, zips(), records()];

test('a folder that comes back empty: an archive that deletes stops before its zip, and staff can confirm that the photos are gone', async () => {
    fresh();
    cameBackEmpty(12);
    const { counts, photoProblem, photoQuestion } = await runner.preview(CRITERIA);
    assert.deepEqual([counts.missingPhotos, counts.unreadPhotos, photoProblem, photoQuestion], [12, 0, '', { text: QUESTION(12), photos: 12 }]);
    assert.deepEqual(ends(await archive()), ['failed', `Nothing was archived or deleted. ${QUESTION(12)} ${CONFIRM}`, 0, 12]);
    assert.equal(fs.readdirSync(upload(OLD_PLACE)).length, 12);
    // an archive that keeps the records is not stopped and says it
    assert.deepEqual(ends(await archive({ deleteAfter: false })), ['saved', `The archive was saved, but not every photo is in the zip. ${QUESTION(12)}`, 1, 12]);
    // somebody confirmed another number than the one of now
    for (const photosGone of [11, 13, null]) { // null: the window had nothing to ask
        await assert.rejects(archive({ photosGone }), { status: 409, field: 'photos', message: `The number of missing photos is 12 now${photosGone === null ? '' : `, not ${photosGone}`}. No archive was started and nothing was deleted. Look at this window again, then start.` });
    }
    assert.deepEqual([runner.isBusy(), records()], [false, 12]);
    assert.equal((await archive({ deleteAfter: false, photosGone: 11 })).status, 'saved', 'nothing is deleted, so nothing has to be confirmed');
    for (const name of fs.readdirSync(ZIPS)) fs.rmSync(path.join(ZIPS, name));
    // the photos are copied into the folder: every one is in the zip, and an answer from before does no harm
    for (const name of fs.readdirSync(upload(OLD_PLACE))) fs.copyFileSync(upload(`${OLD_PLACE}/${name}`), upload(`photos/${name}`));
    const back = await archive({ photosGone: 12 });
    assert.deepEqual([...ends(back), back.photo_count, back.missing_photo_count, fs.readdirSync(upload('photos')).length], ['done', null, 1, 0, 12, 0, 0]);

    fresh();
    cameBackEmpty(12);
    const run = await archive({ photosGone: 12 });
    assert.deepEqual([...ends(run), run.missing_photo_count], ['done', GONE(12), 1, 0, 12]);
    assert.equal(fs.readdirSync(upload(OLD_PLACE)).length, 12, 'the photos in the other folder are not touched');
});

test('one number: every photo of the archive that should be copied and is missing, also in a folder that is not asked about', async (t) => {
    const make = () => {
        fresh();
        kiosk(12, { gone: 12 });
        kiosk(3, { gone: 3, from: 20, column: 'processed_photo_path' });
        kiosk(2, { gone: 2, from: 30, column: 'item_photo_path' });
        kiosk(4, { gone: 4, from: 40, retention: 'temporary' }); // nobody wanted a copy of these
    };
    make();
    const { counts, photoQuestion } = await runner.preview(CRITERIA);
    assert.deepEqual([counts.missingPhotos, photoQuestion], [21, { text: QUESTION(12), photos: 17 }]);
    await assert.rejects(archive({ photosGone: 12 }), { status: 409, message: /^The number of missing photos is 17 now, not 12\./ });
    const run = await archive({ photosGone: 17 });
    assert.deepEqual([run.status, run.error_message], ['done', GONE(17)]);
    // a photo of a folder that does not show its files is not surely missing
    make();
    const real = fs.promises.readdir;
    t.mock.method(fs.promises, 'readdir', (dir, ...more) => (String(dir) === upload('processed') ? Promise.reject(errorOf('EPERM')) : real.call(fs.promises, dir, ...more)));
    assert.deepEqual((await runner.preview(CRITERIA)).photoQuestion, { text: QUESTION(12), photos: 14 });
});

test('a confirmed archive that is cut off after its delete still says how many photos have no copy', async (t) => {
    // the answer of the commit is lost, and the clean up breaks off as when the server is killed: the next look ends the run
    const files = require('../../backend/features/archive/visitorFiles');
    for (const [how, warning, begin] of [
        ['lost after', null, () => { db.onCommit = 'lost after'; }],
        ['killed', null, () => { let once = 0; const real = files.photosToDelete; t.mock.method(files, 'photosToDelete', (...asked) => { if (!once++) throw errorOf('PROTOCOL_CONNECTION_LOST'); return real(...asked); }); }],
        ['killed, and the zip is gone', 'The records were deleted, but the archive file is missing, so the photo clean-up was not finished.', () => { t.mock.method(files, 'photosToDelete', () => { for (const name of fs.readdirSync(ZIPS)) fs.rmSync(path.join(ZIPS, name)); throw errorOf('PROTOCOL_CONNECTION_LOST'); }); }]
    ]) {
        fresh();
        cameBackEmpty(12);
        begin();
        const run = await archive({ photosGone: 12 });
        db.onCommit = null;
        await runner.ensureRecovered();
        await until(() => row(run.id).status === 'done');
        assert.deepEqual([row(run.id).error_message, records()], [[GONE(12), warning].filter(Boolean).join(' '), 0], how);
        t.mock.restoreAll();
    }
    // an archive that nobody had to confirm says nothing about it
    fresh();
    kiosk(3, { gone: 1 });
    db.onCommit = 'lost after';
    const run = await archive();
    db.onCommit = null;
    assert.deepEqual([run.status, run.error_message], ['done', null]);
});

test('the automatic archive never answers the question: no zip and no delete at any of its tries, and its tile says where to confirm', async (t) => {
    fresh();
    cameBackEmpty(12);
    save({ automatic: { ...settings.automatic, enabled: true, frequency: 'daily', enabledAt: '2020-01-01T00:00:00.000Z' } });
    const start = Date.now();
    let days = 0;
    t.mock.method(Date, 'now', () => start + days * 24 * 60 * 60 * 1000);
    for (days = 0; days < 3; days += 0.25) {
        await scheduler.tick(new Date(Date.now()));
        await until(() => !runner.isBusy());
        await wait(5);
    }
    const runs = db.rows('SELECT status FROM visitor_archives').map(({ status }) => status);
    assert.ok(runs.length >= 3 && runs.every((status) => status === 'failed'), JSON.stringify(runs));
    assert.deepEqual([zips(), records()], [0, 12]);
    assert.equal(runner.readAutomationState().lastAutomaticResult.error, `Nothing was archived or deleted. ${QUESTION(12)} ${CONFIRM}`);
});

test('expired photos of a lost folder keep their paths: they stop no archive, and they count when a missing photo of the archive is judged', async () => {
    fresh();
    const temporary = { retention: 'temporary' }, paths = () => db.rows('SELECT id FROM feedback WHERE photo_path IS NOT NULL').length;
    kiosk(12, { gone: 12, ...temporary });
    await cleanupExpiredData();
    assert.equal(paths(), 12);
    assert.equal((await runner.preview(CRITERIA)).photoQuestion, null);
    assert.deepEqual(ends(await archive()), ['done', null, 1, 0]);
    // 5 photos of today and one long term photo that is missing: with the 12 it is clear that the folder is a new one
    fresh();
    kiosk(12, { gone: 12, ...temporary });
    kiosk(6, { gone: 1, from: 100 });
    await cleanupExpiredData();
    assert.equal((await runner.preview(CRITERIA)).photoQuestion.photos, 1);
    // back in their folder they go with the next clean up, and nothing is asked any more
    for (let id = 1; id <= 12; id++) put(`photos/Mei_${id}.png`);
    await cleanupExpiredData();
    assert.deepEqual([paths(), fs.readdirSync(upload('photos')).length], [6, 5]);
    assert.equal((await runner.preview(CRITERIA)).photoQuestion, null);
});

test('a kiosk with some missing photos is never asked', async () => {
    for (const [name, make] of [
        ...[1, 2, 3, 4, 5].map((n) => [`new, ${n} of ${n} missing`, () => kiosk(n, { gone: n })]),
        ['6 of 12 missing', () => kiosk(12, { gone: 6 })],
        ['a whole class was deleted by hand, and this archive takes only that class', () => { kiosk(9, { gone: 9 }); kiosk(12, { from: 100, at: NEW }); }],
        ['5 of 5 in each of the three folders', () => { kiosk(5, { gone: 5 }); kiosk(5, { gone: 5, from: 20, column: 'processed_photo_path' }); kiosk(5, { gone: 5, from: 40, column: 'item_photo_path' }); }],
        ['the missing ones agreed to temporary storage only', () => kiosk(12, { gone: 12, retention: 'temporary' })],
        ['the ones that are there have paths of other kinds', () => { kiosk(6, { gone: 6 }); for (let n = 30; n < 37; n++) { put(`photos/Mei_${n}.png`); add(n, { photo_path: `backend\\uploads\\photos\\Mei_${n}.png` }, { at: NEW }); } }],
        ['the ones that are there are in a folder of their own', () => { kiosk(6, { gone: 6 }); fs.mkdirSync(upload('photos/2019')); for (let n = 30; n < 37; n++) { put(`photos/2019/Mei_${n}.png`); add(n, { photo_path: `photos/2019/Mei_${n}.png` }, { at: NEW }); } }]
    ]) {
        fresh();
        make();
        const run = await archive();
        assert.deepEqual([run.status, run.error_message, zips()], ['done', null, 1], name);
    }
    // photos are left out: then nothing is lost that somebody wanted to keep
    fresh();
    kiosk(12, { gone: 12 });
    assert.equal((await archive({ criteria: { ...CRITERIA, includePhotos: false } })).status, 'done');
    // one more than half is enough, and a report has a folder of its own
    fresh();
    kiosk(13, { gone: 7 });
    kiosk(5, { gone: 3, from: 20, column: 'processed_photo_path' });
    assert.match((await archive()).error_message, /^Nothing was archived or deleted\. 7 photos are not in the folder uploads\/photos\. /);
    // a photo of the same name in this folder is not the one that the path names, and a name with two dots is not looked for here
    fresh();
    for (let n = 1; n <= 6; n++) { put(`photos/Mei..${n}.png`); add(n, { photo_path: `processed/Mei..${n}.png` }); }
    assert.equal((await archive()).status, 'failed');
    fresh();
    kiosk(6, { gone: 6, column: 'item_photo_path' });
    assert.match((await archive()).error_message, /6 photos are not in the folder uploads\/lost-found\. /);
});

test('the time when the folder was made: the photos from before it count on their own', async () => {
    const at = (day) => new Date(`2025-${day}T03:00:00Z`), made = at('06-01').getTime();
    const missing = [{ table: 'feedback', id: 1, column: 'photo_path', path: 'photos/Mei_1.png', at: at('01-01') }];
    const look = (time, photos = missing, names = fs.readdirSync(upload('photos'))) => lostFolders(query, photos, async () => ({ made: time, names: new Set(names.map((name) => name.toLowerCase())) }));
    // ten photos from before, all missing, and a hundred new ones in the folder that a start of the kiosk made
    fresh();
    kiosk(10, { gone: 10, at: at('01-01') });
    kiosk(100, { from: 1000, at: at('09-01') });
    const day = { made: '2025-06-01T03:00:00.000Z' };
    assert.deepEqual(await look(made), { lost: [{ folder: 'photos', photos: 1, gone: 10, all: 110, ...day }], unread: [] });
    assert.equal(lostText((await look(made)).lost), '1 photo is not in the folder uploads/photos. This folder was made new on 1 Jun 2025, after photos had been saved, so the right folder may be somewhere else. Copy the photos of the right folder into this one, then check again.');
    // no time at all, the same minute, and a folder that is older than its photos: these were deleted one by one
    for (const time of [0, NaN, at('01-01').getTime() + 60000, at('01-01').getTime() - 1]) assert.deepEqual((await look(time)).lost, [], String(time));
    assert.equal((await look(at('01-01').getTime() + 60001)).lost.length, 1);
    // a time that is still to come (the clock of the PC was wrong): then every photo is from before, and most of them are there
    assert.deepEqual((await look(Date.now() + 1e10)).lost, []);
    // the missing photo of this archive is a new one, and the old ones went long ago
    assert.deepEqual((await look(made, [{ ...missing[0], id: 1001, at: at('09-01') }])).lost, []);
    // a kiosk that was put on a new PC with its photos: the folder is new, and most photos from before are in it
    db.exec("DELETE FROM feedback WHERE id > 6 AND id < 1000; UPDATE feedback SET created_at = '2025-01-01 03:00:00'");
    assert.deepEqual((await look(made)).lost, []);
    // most photos of all records are missing, in a folder that is older than they are: another folder took its place
    assert.deepEqual((await look(1, missing, ['Mei_1003.png'])).lost, [{ folder: 'photos', photos: 1, gone: 105, all: 106, made: null }]);
    assert.equal(lostText([{ folder: 'photos', photos: 1200, gone: 1050, all: 2060, made: null }, { folder: 'processed', photos: 3, gone: 4, all: 5, made: day.made }]),
        '1,203 photos are not in the folders uploads/photos and uploads/processed. Of all photos in the records, 1,054 of 2,065 are missing there, so the right folders may be somewhere else. Copy the photos of the right folders into these, then check again.');
});

test('a folder that does not show its files: nobody knows whether its photos are missing, so nothing is deleted', async (t) => {
    fresh();
    kiosk(3, { gone: 1 });
    const real = fs.promises.readdir;
    let code = 'EPERM';
    t.mock.method(fs.promises, 'readdir', (dir, ...more) => (String(dir) === upload('photos') ? Promise.reject(errorOf(code)) : real.call(fs.promises, dir, ...more)));
    const { counts, photoProblem, photoQuestion } = await runner.preview(CRITERIA);
    const why = '1 photo could not be read, because the kiosk has no rights to read in the folder uploads/photos (EPERM). It belongs to submission 1. Somebody has to repair these rights on the kiosk PC first.';
    assert.deepEqual([counts.missingPhotos, counts.unreadPhotos, photoProblem, photoQuestion], [0, 1, why, null]);
    // it goes before an answer to another question
    assert.deepEqual(ends(await archive({ photosGone: 1 })), ['failed', `Nothing was archived or deleted. ${why}`, 0, 3]);
    code = 'ENOENT'; // it went in this moment
    assert.match((await runner.preview(CRITERIA)).photoProblem, /^1 photo could not be read, because the folder uploads\/photos is not there\. .* Connect its drive or put the folder back, then try again\.$/);
});

test('the answer of the window goes through the route: only a whole number, and a page from before the update is told to load again', async () => {
    db.exec('CREATE TABLE IF NOT EXISTS admin_users (id INTEGER PRIMARY KEY, password_hash TEXT, is_active INTEGER); DELETE FROM admin_users');
    db.add('admin_users', { id: 1, password_hash: 'a made up one', is_active: 1 });
    const app = require('express')().use(require('express').json()).use((req, res, next) => { req.session = req.socket.testSession; req.sessionID = 'one'; next(); }).use('/api', require('../../backend/features/archive/visitorRoutes'));
    const ask = (url, body) => request({ app }, 'POST', `/api${url}`, { body, session: { user: { id: 1, username: 'staff', role: 'system_admin' } }, waitMs: 6000000 });
    const START = { password: 'a made up one', types: ['feedback'], feedbackBefore: '2021-01-01', deleteAfter: true, leaves: 'remove' };
    fresh();
    cameBackEmpty(7);
    assert.deepEqual((await ask('/preview', START)).body.photoQuestion, { text: QUESTION(7), photos: 7 });
    for (const photosGone of [true, '7', 0, -7, 7.5, [7]]) assert.equal((await ask('/runs', { ...START, photosGone })).status, 400, JSON.stringify(photosGone));
    const other = await ask('/runs', { ...START, photosGone: 6 });
    assert.deepEqual([other.status, other.body.field, db.rows('SELECT id FROM visitor_archives').length], [409, 'photos', 0]);
    // the window of today says that it had nothing to ask, and then it asks. An older page does not know the question
    const none = await ask('/runs', { ...START, photosGone: null });
    assert.deepEqual([none.status, none.body.field], [409, 'photos']);
    const older = await ask('/runs', START);
    assert.deepEqual([older.status, older.body.error], [400, 'This page is older than the last update of the kiosk, so no archive was started. Load it again (F5), then start once more.']);
    assert.deepEqual([db.rows('SELECT id FROM visitor_archives').length, records()], [0, 7]);
    // it can still archive without a delete, and everything when no photo has to be confirmed
    for (const [more, status, left] of [[{ deleteAfter: false }, 'saved', 7], [{ photosGone: 7 }, 'done', 0]]) {
        const { body } = await ask('/runs', { ...START, ...more });
        await until(() => !runner.isBusy());
        await wait(5);
        assert.deepEqual([row(body.runId).status, records()], [status, left]);
    }
    fresh();
    kiosk(5, { gone: 5 });
    assert.equal((await ask('/runs', START)).status, 202);
    await until(() => !runner.isBusy());
    assert.equal(records(), 0);
});
// <Jun Kai end>
