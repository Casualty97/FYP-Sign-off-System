// Owner: Role 3, Jun Kai.
// Unit tests for two rules about photos of visitors. A photo that another record still shows stays, in whatever way that record
// stores its path. The real code and its real SQL run on a small SQLite file with real photos and real zips in a folder of this
// test, see helpers/archiveDb.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { archiveDb, fasterClock } = require('./helpers/archiveDb');
const { until } = require('./helpers/until');
const wait = fasterClock(200);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-stay-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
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
const { photosOfDeleted, tryAgain } = require('../../backend/features/archive/photoDelete');
require('../../backend/features/analysis/cacheStore').purgeTexts = async () => 0;
test.after(() => db.end());

const OLD = new Date('2020-06-10T03:00:00Z'), NEW = new Date('2026-12-01T03:00:00Z'), BEFORE = new Date('2021-01-01T00:00:00Z');
const FOLDERS = { photo_path: 'photos', processed_photo_path: 'processed', item_photo_path: 'lost-found' };
const upload = (name) => path.join(paths.UPLOADS, ...name.split('/'));
const isThere = (name) => fs.existsSync(upload(name));
const put = (name) => fs.writeFileSync(upload(name), crypto.randomBytes(32));
const query = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
const errorOf = (code) => Object.assign(new Error(`${code}: made up`), { code });

function fresh() {
    db.before = () => null;
    db.names.clear();
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users; DELETE FROM lost_found_reports');
    for (const file of [path.join(paths.DATA, 'photos-to-delete'), paths.UPLOADS]) fs.rmSync(file, { recursive: true, force: true });
    for (const name of Object.values(FOLDERS)) fs.mkdirSync(upload(name), { recursive: true });
    for (const name of fs.readdirSync(ZIPS)) fs.rmSync(path.join(ZIPS, name));
    fs.writeFileSync(paths.dataFile('visitor-archive-settings.json'), JSON.stringify({ ...settings, folder: ZIPS, leaves: 'remove' }));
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

test('every record is asked, not only the first 2,000, and without an answer about all of them nothing goes', async () => {
    fresh();
    db.exec("WITH RECURSIVE n(id) AS (SELECT 10 UNION ALL SELECT id + 1 FROM n WHERE id < 4500) INSERT INTO users (id, name) SELECT id, 'Visitor' FROM n; INSERT INTO feedback (id, user_id, photo_path) SELECT id, id, 'photos/other_' || id || '.png' FROM users");
    put('photos/Mei_1.png');
    const gone = () => photosOfDeleted([{ id: 1, photo_path: 'photos/Mei_1.png' }]).finish(query);
    let asked = 0;
    db.before = (sql) => (/photo_path AS path/.test(sql) && ++asked === 3 ? errorOf('PROTOCOL_CONNECTION_LOST') : null);
    assert.deepEqual([(await gone()).left, isThere('photos/Mei_1.png'), notes()], [1, true, 1]);
    db.before = () => null;
    db.exec("UPDATE feedback SET photo_path = 'photos\\Mei_1.png' WHERE id = 4500");
    assert.deepEqual([(await gone()).deleted, isThere('photos/Mei_1.png')], [0, true], 'the last of 4,491 records shows it');
    db.exec('DELETE FROM feedback WHERE id = 4500');
    assert.deepEqual([(await gone()).deleted, isThere('photos/Mei_1.png')], [1, false]);
});
// <Jun Kai end>
