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
        return { photos, manifest: await zip.readJsonEntry(handle, entries.get('manifest.json')) };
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
        const { photos, manifest } = await zipOf(run);
        assert.deepEqual([run.status, run.error_message, run.file_state, run.visitors_deleted, ends], ['saved', UNREAD(code), 'present', 0, ['saved']], code);
        assert.deepEqual([onDisk(), records(), notes(), db.rows('SELECT id FROM users').length], ['Mei_1.png,Mei_2.png', 2, 0, 2], 'nothing went');
        assert.deepEqual([run.photo_count, run.missing_photo_count, [...photos.keys()], manifest.counts.missingPhotos, manifest.missingPhotos, manifest.unreadPhotos], [1, 0, ['photos/feedback/1-raw.png'], 0, [],
            [{ table: 'feedback', id: 2, column: 'photo_path', path: 'photos/Mei_2.png', why: code }]], 'not read is not missing');
        assert.ok(!said.some((line) => /records deleted/.test(line)));
        // an archive that keeps the records says it too
        noLook(t, 'Mei_2.png', code);
        run = await archive({ deleteAfter: false });
        t.mock.restoreAll();
        assert.deepEqual([run.status, run.error_message], ['saved', `The archive was saved, but 1 photo could not be read (${code}), so it is not in the zip. It belongs to submission 2.`]);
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
});

test('a photo that turns up after the archive looked for it stays, because it is not in the zip', async (t) => {
    two();
    noLook(t, 'Mei_2.png', 'ENOENT', 1);
    let run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, run.error_message, run.photo_count, run.missing_photo_count, onDisk(), records(), notes()], ['done', null, 1, 1, 'Mei_2.png', 0, 0]);
    // the same name in another folder is another photo: the delete goes to the file that was read
    two('Mei_2.png');
    put('photos/Mei_2.png.bak');
    const real = fs.promises.open;
    t.mock.method(fs.promises, 'open', async (file, ...rest) => { if (String(file).endsWith('.zip')) fs.writeFileSync(path.join(paths.UPLOADS, 'Mei_2.png'), 'another one'); return real.call(fs.promises, file, ...rest); });
    run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, onDisk(), fs.existsSync(path.join(paths.UPLOADS, 'Mei_2.png'))], ['done', 'Mei_2.png.bak', true]);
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
    // a folder with the name of a photo is no photo, and it is not deleted
    two('photos/Mei_5.png');
    fs.mkdirSync(upload('photos/Mei_5.png'));
    const dir = await archive();
    assert.deepEqual([dir.status, dir.missing_photo_count, onDisk()], ['done', 1, 'Mei_2.png,Mei_5.png']);
});
// <Jun Kai end>
