// Owner: Role 3, Jun Kai.
// Unit tests for one rule of the Visitor Data Archive: a photo that is gone from the disk after an archive is in its zip, or was
// left out on purpose. The archive and the delete look for a photo in the same way (photoPlace.js), and the delete takes only what
// the zip of that run says. The real code and its real SQL run on a small SQLite file with real photos and real zips in a folder
// of this test, see helpers/archiveDb.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { archiveDb, fasterClock } = require('./helpers/archiveDb');
const { until } = require('./helpers/until');
const wait = fasterClock(200);
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'photos-in-zip-'));
const db = archiveDb(folder);
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const ZIPS = path.join(folder, 'zips'), OLD_KIOSK = path.join(folder, 'old', 'uploads', 'photos');
for (const dir of [ZIPS, paths.DATA, OLD_KIOSK]) fs.mkdirSync(dir, { recursive: true });

const said = [];
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = (line) => { said.push(`${name}: ${line}`); };
const settings = require('../../backend/config/defaults/visitor-archive-settings.json');
const zip = require('../../backend/core/zip');
const files = require('../../backend/features/archive/visitorFiles');
const runner = require('../../backend/features/archive/visitorRunner');
const { placesOf } = require('../../backend/features/archive/photoPlace');
const { tryAgain } = require('../../backend/features/archive/photoDelete');
require('../../backend/features/analysis/cacheStore').purgeTexts = async () => 0;
test.after(() => db.end());

const OLD = new Date('2020-06-10T03:00:00Z'), NEW = new Date('2026-12-01T03:00:00Z');
const FOLDERS = { photo_path: 'photos', processed_photo_path: 'processed', item_photo_path: 'lost-found' };
const upload = (name) => path.join(paths.UPLOADS, ...name.split('/'));
const isThere = (name) => fs.existsSync(upload(name));
const put = (name, bytes = crypto.randomBytes(64)) => { fs.writeFileSync(upload(name), bytes); return bytes; };

function fresh() {
    db.before = () => null;
    db.names.clear();
    db.exec('DELETE FROM visitor_archives; DELETE FROM feedback; DELETE FROM users; DELETE FROM lost_found_reports; DELETE FROM audit_logs');
    for (const file of [paths.dataFile('visitor-archive-state.json'), path.join(paths.DATA, 'photos-to-delete'), paths.UPLOADS]) fs.rmSync(file, { recursive: true, force: true });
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
const BEFORE = new Date('2021-01-01T00:00:00Z');
const CRITERIA = { types: ['feedback', 'lostFound'], feedbackBefore: BEFORE, lostFoundBefore: BEFORE, onlyResolved: false, includePhotos: true };
const settled = async () => { await wait(5); for (let turn = 0; turn < 20; turn++) await new Promise(setImmediate); };
const row = (id) => db.rows('SELECT * FROM visitor_archives WHERE id = ?', id)[0];
async function archive({ includePhotos = true, ...more } = {}) {
    const id = await runner.startRun({ trigger: 'manual', startedBy: 'staff', criteria: { ...CRITERIA, includePhotos }, deleteAfter: true, folder: ZIPS, ...more });
    await until(() => !runner.isBusy());
    await settled();
    return { id, ...row(id) };
}
// the photos of a finished zip as they are in it: entry name -> bytes, and its manifest
async function zipOf({ file_name: name }) {
    const handle = await zip.openZip(path.join(ZIPS, name));
    try {
        const entries = await zip.listEntries(handle), photos = new Map();
        for (const [entry, one] of entries) if (entry.startsWith('photos/')) photos.set(entry, await zip.readEntry(handle, one));
        return { photos, manifest: await zip.readJsonEntry(handle, entries.get('manifest.json')), readme: String(await zip.readEntry(handle, entries.get('README.txt'))) };
    } finally { handle.close(); }
}
// the entry of a photo in the zip, whatever its last part is
const entryOf = (photos, id, column) => photos.get([...photos.keys()].find((name) => name.startsWith({ photo_path: `photos/feedback/${id}-raw.`, processed_photo_path: `photos/feedback/${id}-processed.`, item_photo_path: `photos/lost-found/${id}.` }[column])));
const records = () => db.rows('SELECT id FROM feedback').length + db.rows('SELECT id FROM lost_found_reports').length;
const errorOf = (code) => Object.assign(new Error(`${code}: made up`), { code });
// the look at a photo gives this error, so many times
function noLook(t, name, code, times = Infinity) {
    let asked = 0;
    for (const how of ['stat', 'lstat']) {
        const real = fs.promises[how];
        t.mock.method(fs.promises, how, (file, ...rest) => (String(file).endsWith(name) && asked++ < times ? Promise.reject(errorOf(code)) : real.call(fs.promises, file, ...rest)));
    }
}

// every way in which a path was stored since the first version
const FORMS = {
    'as today': (dir, name) => `${dir}/${name}`,
    'only a name': (dir, name) => name,
    'an old full path': (dir, name) => `D:\\old kiosk\\backend\\uploads\\${dir}\\${name}`,
    'an old full path of Linux': (dir, name) => `/home/kiosk/uploads/${dir}/${name}`,
    'the full path of this kiosk': (dir, name) => upload(`${dir}/${name}`),
    'an address': (dir, name) => `http://localhost:3000/uploads/${dir}/${name}`,
    'with backend in front': (dir, name) => `backend/uploads/${dir}/${name}`,
    'with uploads in front': (dir, name) => `/uploads/${dir}/${name}`,
    'slashes the other way': (dir, name) => `${dir}\\${name}`,
    'other capitals': (dir, name) => `${dir}/${name}`.toUpperCase(),
    'a space in front and a new line at the end': (dir, name) => ` ${dir}/${name}\n`
};

test('a photo goes with its record only when it is in the zip, in whatever way its path is stored', async () => {
    const wrong = [];
    for (const [form, stored] of Object.entries(FORMS)) {
        fresh();
        const bytes = {};
        for (const [n, [column, dir]] of Object.entries(FOLDERS).entries()) {
            const name = `Mei_${n + 1}.png`;
            bytes[column] = put(`${dir}/${name}`);
            add(n + 1, { [column]: stored(dir, name) });
        }
        // Linux tells capitals apart: there is no photo of that name, and the one with the other name stays
        const found = form !== 'other capitals' || fs.existsSync(upload('PHOTOS/MEI_1.PNG'));
        const run = await archive(), { photos } = await zipOf(run);
        for (const [n, [column, dir]] of Object.entries(FOLDERS).entries()) {
            const gone = !isThere(`${dir}/Mei_${n + 1}.png`), inZip = entryOf(photos, n + 1, column), copy = Boolean(inZip && bytes[column].equals(inZip));
            if (gone !== copy || copy !== found) wrong.push(`${form}, ${column}: ${copy ? 'in the zip' : 'not in the zip'}, ${gone ? 'gone' : 'still on the disk'}`);
        }
        if (![...photos.keys()].every((name) => name.endsWith('.png'))) wrong.push(`${form}, names in the zip: ${[...photos.keys()]}`);
        const told = [run.status, run.error_message, run.photo_count, run.missing_photo_count, records()].join();
        if (told !== ['done', null, found ? 3 : 0, found ? 0 : 3, 0].join()) wrong.push(`${form}, the row of the run: ${told}`);
    }
    assert.deepEqual(wrong, []);
});

// Mei_1 is a sign off with a photo that is fine, Mei_2 is the one under test
function two(stored = 'photos/Mei_2.png', more) {
    fresh();
    for (const n of [1, 2]) put(`photos/Mei_${n}.png`);
    add(1, { photo_path: 'photos/Mei_1.png' });
    add(2, { photo_path: stored }, more);
}
const onDisk = () => fs.readdirSync(upload('photos')).sort().join();
const notes = () => { const dir = path.join(paths.DATA, 'photos-to-delete'); return fs.existsSync(dir) ? fs.readdirSync(dir).length : 0; };
const UNREAD = (why) => `The archive was saved, but 1 photo could not be read (${why}), so it is not in the zip and nothing was deleted. It belongs to submission 2. Archive again in a minute. When it says the same then, look at that photo in the uploads folder of the kiosk.`;

test('one look at a photo that fails is asked again, and a photo that stays unread stops the delete of the whole run', async (t) => {
    for (const code of ['EBUSY', 'EIO']) {
        const why = code === 'EBUSY' ? 'another program may have it open, EBUSY' : code;
        two();
        noLook(t, 'Mei_2.png', code, 1);
        let run = await archive();
        t.mock.restoreAll();
        assert.deepEqual([run.status, run.error_message, run.missing_photo_count, (await zipOf(run)).photos.size, onDisk(), records()], ['done', null, 0, 2, '', 0], `${code} once`);

        two();
        noLook(t, 'Mei_2.png', code);
        const ends = [];
        run = await archive({ onFinish: ({ status }) => ends.push(status) });
        t.mock.restoreAll();
        const { photos, manifest, readme } = await zipOf(run);
        assert.match(readme, /^- 1 photo \(1 photo file could not be read\)\r$/m);
        assert.deepEqual([run.status, run.error_message, run.file_state, run.visitors_deleted, ends], ['saved', UNREAD(why), 'present', 0, ['saved']], code);
        assert.deepEqual([onDisk(), records(), notes(), db.rows('SELECT id FROM users').length], ['Mei_1.png,Mei_2.png', 2, 0, 2], 'nothing went');
        assert.deepEqual([run.photo_count, run.missing_photo_count, [...photos.keys()], manifest.counts.missingPhotos, manifest.missingPhotos, manifest.unreadPhotos], [1, 0, ['photos/feedback/1-raw.png'], 0, [],
            [{ table: 'feedback', id: 2, column: 'photo_path', path: 'photos/Mei_2.png', why: code }]], 'not read is not missing');
        assert.ok(!said.some((line) => /records deleted/.test(line)));
        // an archive that keeps the records says it too
        noLook(t, 'Mei_2.png', code);
        run = await archive({ deleteAfter: false });
        t.mock.restoreAll();
        assert.deepEqual([run.status, run.error_message], ['saved', `The archive was saved, but 1 photo could not be read (${why}), so it is not in the zip. It belongs to submission 2.`]);
        // the next one finds it
        run = await archive();
        assert.deepEqual([run.status, run.error_message, (await zipOf(run)).photos.size, onDisk()], ['done', null, 2, '']);
    }
});

test('a folder of photos that is away is not the same as photos that are not there', async () => {
    two();
    put('processed/Mei_3.png');
    add(3, { photo_path: 'photos/Mei_1.png', processed_photo_path: 'processed/Mei_3.png' });
    fs.renameSync(upload('photos'), upload('photos-away'));
    let run = await archive();
    assert.deepEqual([run.status, run.photo_count, run.missing_photo_count, records()], ['saved', 1, 0, 3]);
    assert.match(run.error_message, /but 3 photos could not be read \(the folder photos is not there\), so they are not in the zip and nothing was deleted\. The first one belongs to submission 1\. Archive again in a minute\./);
    fs.renameSync(upload('photos-away'), upload('photos'));
    fs.rmSync(upload('photos/Mei_2.png'));
    run = await archive();
    assert.deepEqual([run.status, run.error_message, run.photo_count, run.missing_photo_count, records()], ['done', null, 3, 1, 0], 'its folder is there and it is not in it: that is sure');
    // the folder that the path names, and not only the one of today
    two('processed/Mei_2.png');
    fs.rmSync(upload('photos/Mei_2.png'));
    fs.rmdirSync(upload('processed'));
    run = await archive();
    assert.deepEqual([run.status, run.error_message, records()], ['saved', UNREAD('the folder processed is not there'), 2]);
    // a file in the place of the folder
    fs.writeFileSync(upload('processed'), '');
    assert.equal((await archive()).error_message, UNREAD('the folder processed is not there'));
});

test('a photo that turns up after the archive looked for it stays, because it is not in the zip', async (t) => {
    two();
    noLook(t, 'Mei_2.png', 'ENOENT', 1);
    let run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, run.error_message, run.photo_count, run.missing_photo_count, onDisk(), records(), notes()], ['done', null, 1, 1, 'Mei_2.png', 0, 0]);
    // a second file at the first place that the path can mean: the delete goes to the file that was read
    const stored = 'backend/uploads/photos/Mei_2.png', real = fs.promises.open, unlink = fs.promises.unlink;
    const another = () => { fs.mkdirSync(path.dirname(upload(stored)), { recursive: true }); put(stored); };
    two(stored);
    t.mock.method(fs.promises, 'open', async (file, ...rest) => { if (String(file).endsWith('.zip')) another(); return real.call(fs.promises, file, ...rest); });
    run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, run.error_message, onDisk(), isThere(stored)], ['done', null, '', true]);
    // the photo was held, and the clean up tries it again later
    two(stored);
    t.mock.method(fs.promises, 'unlink', async (file) => { if (String(file).endsWith('Mei_2.png')) throw errorOf('EIO'); return unlink.call(fs.promises, file); });
    run = await archive();
    t.mock.restoreAll();
    assert.match(run.error_message, /^The records were deleted, but 1 photo could not be deleted yet \(EIO\)\./);
    another();
    const query = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
    assert.deepEqual([await tryAgain(query), onDisk(), isThere(stored), notes()], [{ deleted: 1, left: 0 }, '', true, 0]);
    // a note whose file leads out of uploads names no photo
    const outside = path.join(OLD_KIOSK, 'Mei_8.png');
    put('photos/Mei_8.png');
    fs.writeFileSync(outside, 'photo');
    fs.writeFileSync(path.join(paths.DATA, 'photos-to-delete', '1.json'), JSON.stringify({ photos: [{ id: 8, column: 'photo_path', path: 'photos/Mei_8.png', file: '../old/uploads/photos/Mei_8.png' }] }));
    assert.deepEqual([await tryAgain(query), onDisk(), fs.existsSync(outside), notes()], [{ deleted: 0, left: 0 }, 'Mei_8.png', true, 0]);
});

// The records of a finished run are gone and its server stopped before the photos
async function restarted(run) {
    db.exec(`UPDATE visitor_archives SET status = 'cleaning', stage = 'cleaning', finished_at = NULL, delete_records = 1 WHERE id = ${run.id}`);
    db.exec('DELETE FROM feedback; DELETE FROM users');
    await runner.ensureRecovered();
    await settled();
    return row(run.id);
}

test('after a restart only the photos go that are in the zip, for a zip of an older version too', async (t) => {
    two('Mei_2.png', { retention: 'temporary' });
    put('photos/Mei_3.png');
    add(3, { photo_path: 'Mei_3.png' });
    noLook(t, 'Mei_3.png', 'ENOENT', 1);
    let run = await archive({ deleteAfter: false });
    t.mock.restoreAll();
    run = await restarted(run);
    assert.deepEqual([run.status, run.error_message, run.missing_photo_count, onDisk()], ['done', null, 1, 'Mei_3.png'], 'the temporary one was left out on purpose');

    // stopped right after its file was finished: the photo that could not be read is told all the same
    two();
    noLook(t, 'Mei_2.png', 'EIO');
    run = await archive({ deleteAfter: false });
    t.mock.restoreAll();
    const told = 'The archive was saved, but 1 photo could not be read (EIO), so it is not in the zip. It belongs to submission 2.';
    for (const [deletes, message] of [[0, told], [1, `Stopped before the delete step. This archive deleted nothing. ${told}`]]) {
        db.exec(`UPDATE visitor_archives SET status = 'running', stage = 'verifying', finished_at = NULL, error_message = NULL, delete_records = ${deletes}`);
        await runner.ensureRecovered();
        await settled();
        assert.deepEqual([row(run.id).status, row(run.id).error_message, onDisk()], ['saved', message, 'Mei_1.png,Mei_2.png']);
    }

    // Before 30 Dec 2026 the archive looked at one place only and did not write down the file. What it did not find there it called missing
    const older = async (criteria) => {
        two();
        put('photos/Mei_3.png');
        put('photos/Mei_4.png');
        add(3, { photo_path: 'D:\\old kiosk\\uploads\\photos\\Mei_3.png' });
        add(4, { photo_path: 'photos/Mei_4.png' }, { retention: '7days' });
        const real = files.planPhotos;
        t.mock.method(files, 'planPhotos', async (...asked) => {
            const plan = await real(...asked), lost = plan.sources.find((source) => source.id === 3);
            plan.photos = plan.photos.filter((photo) => photo.entry !== lost.entry);
            lost.entry = null;
            for (const source of plan.sources) { delete source.file; delete source.leftOut; }
            plan.missing.push({ table: lost.table, id: 3, column: lost.column, path: lost.path });
            return plan;
        });
        const made = await archive({ deleteAfter: false, ...criteria });
        t.mock.restoreAll();
        assert.equal((await zipOf(made)).manifest.photoSources.some((source) => 'file' in source || 'leftOut' in source), false);
        return restarted(made);
    };
    run = await older();
    assert.deepEqual([run.status, run.error_message, run.photo_count, onDisk()], ['done', null, 2, 'Mei_3.png'], 'called missing, so it is not in the zip and stays');
    run = await older({ includePhotos: false });
    assert.deepEqual([run.status, run.photo_count, onDisk()], ['done', 0, 'Mei_3.png'], 'the others were left out on purpose');
});

test('the list of a finished zip: only what is in it, and what was left out on purpose', () => {
    const one = (id, more) => ({ table: 'feedback', id, column: 'photo_path', path: `photos/Mei_${id}.png`, entry: null, ...more }), file = 'photos/today.png', entry = 'photos/feedback/1-raw.png';
    const goes = (manifest) => files.photosToDelete(manifest).map((photo) => [photo.id, photo.file]);
    assert.deepEqual(goes({ entries: { [entry]: {} }, missingPhotos: [], photoSources: [one(1, { entry, file, leftOut: false }), one(2, { entry: 'photos/feedback/2-raw.png', file, leftOut: false }), one(3, { file, leftOut: false }), one(4, { file, leftOut: true }), one(5, { file: null, leftOut: true })] }), [[1, file], [4, file]]);
    // an older version: Mei_2 was missing for it, Mei_3 was left out, and the last path leads out of uploads
    assert.deepEqual(goes({ entries: { [entry]: {} }, missingPhotos: [one(2)], photoSources: [one(1, { entry }), one(2), one(3), one(4, { path: '../Mei_4.png' })] }), [[1, 'photos/Mei_1.png'], [3, 'photos/Mei_3.png']]);
    assert.deepEqual(goes({}), []);
});

test('photos that staff left out, and temporary ones, go without a copy, and one that cannot be read does not stop them', async (t) => {
    const all = () => { two('Mei_2.png', { retention: 'temporary' }); put('photos/Mei_3.png'); add(3, { photo_path: 'photos/Mei_1.png' }); };
    all();
    let run = await archive();
    let { photos, manifest } = await zipOf(run);
    assert.deepEqual([run.status, run.photo_count, run.missing_photo_count, onDisk(), [...photos.keys()]], ['done', 2, 0, 'Mei_3.png', ['photos/feedback/1-raw.png', 'photos/feedback/3-raw.png']], 'no record names Mei_3.png');
    assert.deepEqual(manifest.photoSources.map(({ id, file, leftOut }) => [id, file, leftOut]), [[1, 'photos/Mei_1.png', false], [2, 'photos/Mei_2.png', true], [3, 'photos/Mei_1.png', false]]);
    all();
    run = await archive({ includePhotos: false });
    ({ photos, manifest } = await zipOf(run));
    assert.deepEqual([run.status, run.photo_count, run.missing_photo_count, onDisk(), photos.size], ['done', 0, 0, 'Mei_3.png', 0]);
    all();
    noLook(t, 'Mei_2.png', 'EBUSY');
    run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, run.error_message, onDisk()], ['done', null, 'Mei_3.png'], 'nothing of it had to be in the zip');
    all();
    noLook(t, 'Mei_2.png', 'ENOENT', 1);
    run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, run.missing_photo_count, onDisk()], ['done', 1, 'Mei_2.png,Mei_3.png'], 'it was told as missing, so it was not one of the photos that go');
});

test('a path that leads out of the uploads folder, to another PC or through a link is never asked, read or deleted', async (t) => {
    const asked = [], outside = path.join(OLD_KIOSK, 'Mei_9.png');
    fs.writeFileSync(outside, 'photo');
    for (const stored of ['../old/uploads/photos/Mei_9.png', outside, '\\\\old-pc\\kiosk\\photos\\Mei_9.png', '//old-pc/kiosk/photos/Mei_9.png', '../../package.json']) {
        two(stored);
        asked.length = 0;
        for (const how of ['stat', 'lstat', 'open', 'access', 'unlink', 'realpath']) { const real = fs.promises[how]; t.mock.method(fs.promises, how, (file, ...rest) => { asked.push(String(file)); return real.call(fs.promises, file, ...rest); }); }
        const exists = fs.existsSync;
        t.mock.method(fs, 'existsSync', (file) => { asked.push(String(file)); return exists(file); });
        const run = await archive();
        t.mock.restoreAll();
        assert.deepEqual([run.status, run.photo_count, run.missing_photo_count, fs.existsSync(outside)], ['done', 1, 1, true], stored);
        assert.ok(asked.length > 5);
        assert.deepEqual(asked.filter((file) => /^[\\/]{2}/.test(file) || (/Mei_9|package\.json/.test(file) && !file.startsWith(paths.UPLOADS))), [], stored);
        // a photo of that name in the folder of today is the one that is meant
        two(stored);
        const name = stored.split(/[\\/]/).pop(), bytes = put(`photos/${name}`), { photos } = await zipOf(await archive());
        assert.deepEqual([isThere(`photos/${name}`), bytes.equals(entryOf(photos, 2, 'photo_path'))], [false, true], stored);
    }
    // a link can lead anywhere
    two();
    const real = fs.promises.lstat;
    t.mock.method(fs.promises, 'lstat', async (file, ...rest) => { const seen = await real.call(fs.promises, file, ...rest); if (String(file).endsWith('Mei_2.png')) seen.isSymbolicLink = () => true; return seen; });
    const run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, run.error_message, onDisk(), records()], ['saved', UNREAD('it is a link'), 'Mei_1.png,Mei_2.png', 2]);
    // a whole drive that fails: only the first 20 photos are asked three times
    fresh();
    for (let id = 1; id <= 25; id++) { put(`photos/Mei_${id}.png`); add(id, { photo_path: `photos/Mei_${id}.png` }); }
    let looks = 0;
    t.mock.method(fs.promises, 'lstat', async () => { looks++; throw errorOf('EIO'); });
    const broken = await archive();
    t.mock.restoreAll();
    assert.deepEqual([broken.status, looks, records()], ['saved', 20 * 3 + 5, 25]);
    // a folder with the name of a photo is no photo, and it is not deleted
    two('photos/Mei_5.png');
    fs.mkdirSync(upload('photos/Mei_5.png'));
    const dir = await archive();
    assert.deepEqual([dir.status, dir.missing_photo_count, onDisk()], ['done', 1, 'Mei_2.png,Mei_5.png']);
});

test('a few hundred records with paths of every kind: every photo that is gone is in the zip byte by byte, or was left out on purpose', async (t) => {
    fresh();
    let seed = 262;
    const pick = (n) => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return (seed >> 8) % n; };
    const sameCapitals = fs.existsSync(path.join(folder, 'UPLOADS')), forms = Object.keys(FORMS).filter((form) => sameCapitals || form !== 'other capitals');
    const byName = new Map(); // name of a photo -> the rows that show it
    let turnedUp = 0;
    for (let id = 1; id <= 400; id++) {
        const columns = id % 4 === 0 ? ['item_photo_path'] : [['photo_path'], ['processed_photo_path'], ['photo_path', 'processed_photo_path']][pick(3)];
        const at = pick(8) ? OLD : NEW, retention = pick(6) ? 'longterm' : 'temporary', photos = {};
        for (const column of columns) {
            // now and then the photo of another record, or one that is not on the disk. A new record stores its path as today
            const dir = FOLDERS[column], others = [...byName.keys()].filter((name) => name.startsWith(`${dir}/`)), form = at === NEW ? 'as today' : forms[pick(forms.length)];
            const name = others.length && !pick(6) ? others[pick(others.length)] : `${dir}/Mei Lin_${id}.${['png', 'jpg', 'gif'][pick(3)]}`;
            if (!byName.has(name)) { byName.set(name, []); if (pick(12)) put(name); }
            photos[column] = FORMS[form](dir, name.slice(dir.length + 1));
            byName.get(name).push({ id, column, form, stays: at === NEW, onPurpose: retention === 'temporary' && column !== 'item_photo_path' });
        }
        add(id, photos, { at, retention });
    }
    for (let n = 0; n < 20; n++) put(`photos/nobody_${n}.png`);
    const all = () => new Map(Object.values(FOLDERS).flatMap((dir) => fs.readdirSync(upload(dir)).map((name) => [`${dir}/${name}`, fs.readFileSync(upload(`${dir}/${name}`))])));
    const before = all(), run = await archive(), after = all(), { photos } = await zipOf(run);
    const copies = new Set([...photos.values()].map((bytes) => bytes.toString('hex'))), gone = [...before].filter(([name]) => !after.has(name));
    const without = gone.filter(([, bytes]) => !copies.has(bytes.toString('hex')));
    assert.deepEqual([run.status, run.error_message], ['done', null]);
    assert.deepEqual(without.filter(([name]) => !byName.get(name).every((one) => one.onPurpose)).map(([name]) => name), [], 'gone without a copy');
    for (const [name, rows] of byName) {
        if (!before.has(name)) { turnedUp += rows.filter((one) => !one.stays).length; continue; }
        assert.equal(after.has(name), rows.some((one) => one.stays), `${name}: ${JSON.stringify(rows)}`);
        for (const { id, column, stays, onPurpose } of rows) if (!stays && !onPurpose) assert.ok(before.get(name).equals(entryOf(photos, id, column)), `${name} of ${id}`);
    }
    assert.equal(run.missing_photo_count, turnedUp, 'the ones that were not on the disk, and no other');
    const went = forms.map((form) => [form, gone.filter(([name]) => byName.get(name).some((one) => one.form === form)).length]);
    assert.ok(went.every(([, count]) => count > 5), JSON.stringify(went));
    assert.ok(without.length > 10 && after.size > 40 && turnedUp > 10, JSON.stringify([without.length, after.size, turnedUp]));
    t.diagnostic(`${before.size} photos of 400 records: ${gone.length} gone, ${photos.size} entries in the zip, ${without.length} left out on purpose, ${after.size} still there, ${turnedUp} missing before. Gone by the kind of path: ${went.map(([form, count]) => `${form} ${count}`).join(', ')}`);
});

test('the places of a stored path on Windows and on Linux', () => {
    const on = (where, uploads) => (stored, column = 'photo_path') => { const { places, outside } = placesOf({ column, path: stored }, where, uploads); return [...places.map((place) => where.relative(uploads, place)), outside ? 'outside' : 'inside'].join(' | '); };
    const windows = on(path.win32, 'C:\\kiosk\\uploads'), linux = on(path.posix, '/srv/kiosk/uploads');
    for (const [stored, onWindows, onLinux] of [
        ['photos/a.png', 'photos\\a.png | inside', 'photos/a.png | inside'],
        ['a.png', 'photos\\a.png | inside', 'photos/a.png | inside'],
        ['D:\\old\\uploads\\photos\\a.png', 'photos\\a.png | outside', 'D:/old/uploads/photos/a.png | photos/a.png | inside'],
        ['C:\\kiosk\\uploads\\photos\\a.png', 'photos\\a.png | inside', 'C:/kiosk/uploads/photos/a.png | photos/a.png | inside'],
        ['/old/uploads/photos/a.png', 'old\\uploads\\photos\\a.png | photos\\a.png | inside', 'old/uploads/photos/a.png | photos/a.png | inside'],
        ['../../etc/passwd', 'photos\\passwd | outside', 'photos/passwd | outside'],
        ['photos/../../a..png', 'outside', 'outside'],
        ['//pc/photos/a.png', 'pc\\photos\\a.png | photos\\a.png | outside', 'pc/photos/a.png | photos/a.png | outside'],
        ['photos/', 'photos | inside', 'photos | inside']
    ]) assert.deepEqual([windows(stored), linux(stored)], [onWindows, onLinux], stored);
    assert.equal(windows('http://kiosk/uploads/lost-found/a.png', 'item_photo_path').split(' | ').at(-2), 'lost-found\\a.png');
});

test('the window before an archive tells photos that could not be read apart from the missing ones', async (t) => {
    two();
    add(3, { photo_path: 'photos/Mei_7.png' });
    noLook(t, 'Mei_2.png', 'EBUSY');
    const seen = await runner.preview(CRITERIA);
    t.mock.restoreAll();
    assert.deepEqual([seen.counts.photos, seen.counts.photosArchived, seen.counts.missingPhotos, seen.counts.unreadPhotos], [1, 1, 1, 1]);
    const page = vm.createContext({ console, Intl, document: { addEventListener() {}, getElementById: () => null }, window: { addEventListener() {} }, escapeHtmlSafe: String });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/visitorArchive.js'), 'utf8'), page);
    const says = (deleting, counts = seen.counts) => page.vaPhotoParts(counts, { ...seen, criteria: { includePhotos: true } }, deleting).slice(1).join(', ');
    assert.equal(says(true), '1 already missing, <span class="va-warn-text">1 could not be read, and nothing is deleted while that is so</span>');
    assert.equal(says(false, { ...seen.counts, missingPhotos: 0, unreadPhotos: 2 }), '<span class="va-warn-text">2 could not be read, so they are not in the zip</span>');
    assert.equal(says(true, { ...seen.counts, missingPhotos: 0, unreadPhotos: 0 }), '');
});
// <Jun Kai end>
