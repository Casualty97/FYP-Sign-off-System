// Owner: Role 3, Jun Kai.
// Unit tests for one rule of the Visitor Data Archive: a photo that is gone from the disk after an archive is in its zip, or was
// left out on purpose. The archive and the delete look for a photo in the same way (photoPlace.js), and the delete takes only what
// the zip of that run says. The real code and its real SQL run on a small SQLite file with real photos and real zips in a folder
// of this test, see helpers/archiveDb.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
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
// what staff are told about a photo outside uploads that is still there
const BY_HAND = 'The records were deleted, but 1 photo could not be deleted (outside the uploads folder). It will not be tried again, so somebody has to delete it by hand on the server PC.';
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

// The kiosk itself writes the first one, and '/uploads/lost-found/x.png' for a report. A script for test data writes only a name.
// The others can come from rows that somebody put in by hand or took over from another PC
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
const zips = () => fs.readdirSync(ZIPS);
// the sentences for staff about the photo of Mei_2
const STOPPED = 'Nothing was archived or deleted. ', SAVED = 'The archive was saved, but not every photo is in the zip. ';
const says = (because, advice) => `1 photo could not be read, because ${because}. It belongs to submission 2. ${advice}`;
const HELD = says('another program has it open (EBUSY)', 'Try again in a minute.');
const FAULT = says('the disk gave an error (EIO)', 'Try again in a minute. When it says the same then, look at it in the uploads folder of the kiosk.');
const NO_RIGHTS = (code) => says(`the kiosk has no rights to read in the folder uploads/photos (${code})`, 'Somebody has to repair these rights on the kiosk PC first.');
const AWAY = (name) => says(`the folder uploads/${name} is not there`, 'Connect its drive or put the folder back, then try again.');
const CAUSES = [['EBUSY', HELD], ['EIO', FAULT], ['EPERM', NO_RIGHTS('EPERM')], ['EACCES', NO_RIGHTS('EACCES')]];

test('one look at a photo that fails is asked again, and a photo that stays unread stops a run that deletes before its zip', async (t) => {
    for (const [code, told] of CAUSES) {
        two();
        noLook(t, 'Mei_2.png', code, 1);
        let run = await archive();
        t.mock.restoreAll();
        assert.deepEqual([run.status, run.error_message, run.missing_photo_count, (await zipOf(run)).photos.size, onDisk(), records()], ['done', null, 0, 2, '', 0], `${code} once`);

        two();
        noLook(t, 'Mei_2.png', code);
        const ends = [];
        // the automatic archive tries three times in each period, and no zip may pile up
        for (let turn = 0; turn < 3; turn++) run = await archive({ trigger: 'automatic', onFinish: ({ status, error }) => ends.push([status, error]) });
        t.mock.restoreAll();
        assert.deepEqual([run.status, run.error_message, run.file_state, run.visitors_deleted, zips()], ['failed', STOPPED + told, 'none', 0, []], code);
        assert.deepEqual(ends, Array(3).fill(['failed', STOPPED + told]), 'for the tile of the page');
        assert.deepEqual([onDisk(), records(), notes(), db.rows('SELECT id FROM users').length, run.missing_photo_count], ['Mei_1.png,Mei_2.png', 2, 0, 2, 0], 'nothing went');
        assert.ok(!said.some((line) => /records deleted/.test(line)));
        // an archive that keeps the records is written without the photo, and tells it
        noLook(t, 'Mei_2.png', code);
        run = await archive({ deleteAfter: false });
        t.mock.restoreAll();
        const { photos, manifest, readme } = await zipOf(run);
        assert.match(readme, /^- 1 photo \(1 photo file could not be read, see unreadPhotos in manifest\.json\)\r$/m);
        assert.deepEqual([run.status, run.error_message, run.file_state], ['saved', SAVED + told, 'present']);
        assert.deepEqual([run.photo_count, run.missing_photo_count, [...photos.keys()], manifest.counts.missingPhotos, manifest.missingPhotos, manifest.unreadPhotos], [1, 0, ['photos/feedback/1-raw.png'], 0, [],
            [{ table: 'feedback', id: 2, column: 'photo_path', path: 'photos/Mei_2.png', why: code, folder: 'photos' }]], 'not read is not missing');
        // the next one finds it
        run = await archive();
        assert.deepEqual([run.status, run.error_message, (await zipOf(run)).photos.size, onDisk()], ['done', null, 2, '']);
    }
});

// Windows: another program has the file open and lets nobody else in. Gives the function that lets it go
function heldByAnother(file) {
    const child = spawn('powershell', ['-NoProfile', '-Command', "$f = [IO.File]::Open($env:HELD_FILE, 'Open', 'Read', 'None'); [Console]::Out.WriteLine('held'); [void][Console]::In.ReadLine(); $f.Close()"], { env: { ...process.env, HELD_FILE: file }, stdio: ['pipe', 'pipe', 'ignore'] });
    return new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code) => reject(new Error(`the other program ended (${code})`)));
        child.stdout.once('data', () => resolve(() => new Promise((done) => { child.once('exit', done); child.stdin.end('\n'); })));
    });
}

test('a photo that another program really holds open: Windows shows it, does not open it, and nothing is deleted', { skip: process.platform !== 'win32' && 'only Windows refuses to open such a file' }, async () => {
    two();
    const file = upload('photos/Mei_2.png'), bytes = fs.readFileSync(file), letGo = await heldByAnother(file);
    let run;
    try {
        assert.equal((await fs.promises.lstat(file)).size, 64);
        await assert.rejects(fs.promises.open(file, 'r'), { code: 'EBUSY' });
        run = await archive();
        assert.deepEqual([run.status, run.error_message, run.file_state, zips(), onDisk(), records(), notes()], ['failed', STOPPED + HELD, 'none', [], 'Mei_1.png,Mei_2.png', 2, 0]);
    } finally { await letGo(); }
    run = await archive();
    assert.deepEqual([run.status, run.error_message, onDisk(), records()], ['done', null, '', 0]);
    assert.ok(bytes.equals(entryOf((await zipOf(run)).photos, 2, 'photo_path')));
});

test('the copy into the zip asks three times for a photo that does not open', async (t) => {
    const { open } = fs.promises;
    let asked;
    const noOpen = (code, times = Infinity) => { asked = 0; t.mock.method(fs.promises, 'open', async (file, ...rest) => { if (String(file).endsWith('Mei_2.png') && asked++ < times) throw errorOf(code); return open.call(fs.promises, file, ...rest); }); };
    for (const [code, told] of CAUSES) {
        two();
        noOpen(code, 2);
        let run = await archive();
        assert.deepEqual([run.status, run.error_message, (await zipOf(run)).photos.size, onDisk(), asked], ['done', null, 2, '', 3], `${code} twice`);
        for (const deleteAfter of [true, false]) {
            two();
            t.mock.restoreAll();
            noOpen(code);
            run = await archive({ deleteAfter });
            assert.deepEqual([run.status, run.error_message, run.file_state, zips(), onDisk(), records(), notes(), asked], ['failed', STOPPED + told, 'none', [], 'Mei_1.png,Mei_2.png', 2, 0, 3], code);
        }
        t.mock.restoreAll();
    }
    // the read breaks off in the middle: that is the same for staff
    two();
    t.mock.method(fs.promises, 'open', async (file, ...rest) => {
        const handle = await open.call(fs.promises, file, ...rest);
        if (String(file).endsWith('Mei_2.png')) t.mock.method(handle, 'read', async () => { throw errorOf('EIO'); });
        return handle;
    });
    let run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, run.error_message, zips(), onDisk(), records()], ['failed', STOPPED + FAULT, [], 'Mei_1.png,Mei_2.png', 2]);
    // gone since the archive looked at it: no use in asking again, and the next archive tells what is there then
    two();
    noOpen('ENOENT');
    run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, run.error_message, onDisk(), records(), asked], ['failed', 'The archive could not be written: photo photos/feedback/2-raw.png could not be read (ENOENT)', 'Mei_1.png,Mei_2.png', 2, 1]);
});

test('the sentence for staff names the folders and as many reasons as a line of the history has room for', () => {
    const one = (id, why, name = 'photos', table = 'feedback') => ({ table, id, why, folder: name }), away = 'its folder is not there', text = (...unread) => files.unreadText(unread);
    assert.equal(text(), '');
    assert.equal(text(one(7, away), one(8, away, 'processed'), one(9, away)), '3 photos could not be read, because the folders uploads/photos and uploads/processed are not there. The first one belongs to submission 7. Connect its drive or put the folders back, then try again.');
    assert.equal(text(one(3, 'EACCES', 'lost-found', 'lost_found_reports'), one(4, 'EPERM', 'lost-found', 'lost_found_reports')), '2 photos could not be read, because the kiosk has no rights to read in the folder uploads/lost-found (EACCES). The first one belongs to report 3. Somebody has to repair these rights on the kiosk PC first.');
    assert.equal(text(one(5, 'EPERM', '')), '1 photo could not be read, because the kiosk has no rights to read in the folder uploads (EPERM). It belongs to submission 5. Somebody has to repair these rights on the kiosk PC first.');
    assert.equal(text(one(5, 'EBUSY'), one(6, 'EBUSY')), '2 photos could not be read, because another program has them open (EBUSY). The first one belongs to submission 5. Try again in a minute.');
    assert.equal(text(one(5, 'it is a link'), one(6, 'it is a link')), '2 photos could not be read, because they are links and no photo. The first one belongs to submission 5. Look at them in the uploads folder of the kiosk.');
    // two reasons, and more than the history has room for
    assert.equal(text(one(5, 'EBUSY'), one(6, away), one(7, 'EBUSY')), '2 photos could not be read, because another program has them open (EBUSY). The first one belongs to submission 5. Try again in a minute. 1 photo could not be read, because the folder uploads/photos is not there. It belongs to submission 6. Connect its drive or put the folder back, then try again.');
    const id = 1234567, all = ['photos', 'processed', 'lost-found'], many = [
        [...all.map((name) => one(id, away, name)), one(id, 'EIO'), one(id, 'EBUSY'), one(id, 'EBUSY')],
        [...Array.from({ length: 99999 }, () => one(id, 'EIO')), ...all.map((name) => one(id, 'EPERM', name)), one(id, 'EBUSY'), one(id, 'it is a link')]
    ].map((unread) => SAVED + text(...unread));
    assert.match(many[0], /because the folders uploads\/photos, uploads\/processed and uploads\/lost-found are not there\. .* 1 more could not be read for other reasons\.$/);
    assert.match(many[1], /^The archive was saved.* 99999 photos could not .* another program has it open .* 4 more could not be read for other reasons\.$/);
    assert.ok(many.every((line) => line.length <= 500), String(many.map((line) => line.length)));
});

test('a folder of photos that is away is not the same as photos that are not there', async (t) => {
    two();
    put('processed/Mei_3.png');
    add(3, { photo_path: 'photos/Mei_1.png', processed_photo_path: 'processed/Mei_3.png' });
    fs.renameSync(upload('photos'), upload('photos-away'));
    let run = await archive();
    assert.deepEqual([run.status, run.error_message, run.photo_count, run.missing_photo_count, records(), zips()], ['failed', `${STOPPED}3 photos could not be read, because the folder uploads/photos is not there. The first one belongs to submission 1. Connect its drive or put the folder back, then try again.`, 1, 0, 3, []]);
    fs.renameSync(upload('photos-away'), upload('photos'));
    fs.rmSync(upload('photos/Mei_2.png'));
    run = await archive();
    assert.deepEqual([run.status, run.error_message, run.photo_count, run.missing_photo_count, records()], ['done', null, 3, 1, 0], 'its folder is there and it is not in it: that is sure');
    // the folder that the path names, and not only the one of today
    two('processed/Mei_2.png');
    fs.rmSync(upload('photos/Mei_2.png'));
    fs.rmdirSync(upload('processed'));
    run = await archive();
    assert.deepEqual([run.status, run.error_message, records()], ['failed', STOPPED + AWAY('processed'), 2]);
    // a file in the place of the folder
    fs.writeFileSync(upload('processed'), '');
    assert.equal((await archive()).error_message, STOPPED + AWAY('processed'));
    // the folder is there and tells nobody what is in it
    for (const code of ['EPERM', 'EACCES']) {
        two();
        fs.rmSync(upload('photos/Mei_2.png'));
        noLook(t, path.join('uploads', 'photos'), code);
        run = await archive();
        t.mock.restoreAll();
        assert.deepEqual([run.status, run.error_message, run.missing_photo_count, records()], ['failed', STOPPED + NO_RIGHTS(code), 0, 2]);
    }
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
    for (const [deletes, message] of [[0, SAVED + FAULT], [1, 'Stopped before the delete step. This archive deleted nothing.']]) {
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
        fs.writeFileSync(path.join(OLD_KIOSK, 'Mei_5.png'), 'photo');
        add(5, { photo_path: '../old/uploads/photos/Mei_5.png' });
        const real = files.planPhotos;
        t.mock.method(files, 'planPhotos', async (...asked) => {
            const plan = await real(...asked), lost = plan.sources.find((source) => source.id === 3);
            plan.photos = plan.photos.filter((photo) => photo.entry !== lost.entry);
            lost.entry = null;
            for (const source of plan.sources) { delete source.file; delete source.leftOut; delete source.outside; }
            plan.missing.push({ table: lost.table, id: 3, column: lost.column, path: lost.path });
            return plan;
        });
        const made = await archive({ deleteAfter: false, ...criteria });
        t.mock.restoreAll();
        assert.equal((await zipOf(made)).manifest.photoSources.some((source) => 'file' in source || 'leftOut' in source || 'outside' in source), false);
        return restarted(made);
    };
    run = await older();
    assert.deepEqual([run.status, run.error_message, run.photo_count, onDisk(), fs.existsSync(path.join(OLD_KIOSK, 'Mei_5.png'))], ['done', BY_HAND, 2, 'Mei_3.png', true], 'called missing, so it is not in the zip and stays');
    run = await older({ includePhotos: false });
    assert.deepEqual([run.status, run.photo_count, onDisk()], ['done', 0, 'Mei_3.png'], 'the others were left out on purpose');
});

test('a list in a zip that names a file outside uploads, or that is damaged: the run ends after a restart, and the next archive starts', async (t) => {
    const outside = path.join(OLD_KIOSK, 'Mei_9.png'), real = files.planPhotos;
    fs.writeFileSync(outside, 'photo');
    // change: what is wrong in the list with the photo of Mei_2
    const listed = async (change) => {
        two();
        t.mock.method(files, 'planPhotos', async (...asked) => { const plan = await real(...asked); change(plan.sources.find((source) => source.id === 2)); return plan; });
        const run = await archive({ deleteAfter: false });
        t.mock.restoreAll();
        return restarted(run);
    };
    for (const file of ['../old/uploads/photos/Mei_9.png', outside, outside.replaceAll('\\', '/'), '..', '', 5]) {
        const run = await listed((source) => { source.file = file; });
        assert.deepEqual([run.status, run.error_message, onDisk(), fs.existsSync(outside), notes()], ['done', null, 'Mei_2.png', true, 0], String(file));
        add(3, { photo_path: 'photos/Mei_2.png' });
        assert.deepEqual([(await archive()).status, onDisk()], ['done', '']);
    }
    const run = await listed((source) => { source.path = 5; source.entry = null; delete source.file; });
    assert.deepEqual([run.status, onDisk()], ['done', 'Mei_1.png,Mei_2.png']);
    assert.match(run.error_message, /^The records were deleted, but the clean-up stopped early \(/);
    add(3, { photo_path: 'photos/Mei_2.png' });
    assert.equal((await archive()).status, 'done');
    // the database that does not answer is no fault of the list: the row waits for it
    two();
    const waits = await archive({ deleteAfter: false });
    db.before = (sql) => (/^SELECT comment AS text/.test(sql) ? Object.assign(errorOf('PROTOCOL_CONNECTION_LOST'), { fatal: true }) : null);
    db.exec(`UPDATE visitor_archives SET status = 'cleaning', stage = 'cleaning', finished_at = NULL, delete_records = 1 WHERE id = ${waits.id}`);
    db.exec('DELETE FROM feedback; DELETE FROM users');
    await runner.ensureRecovered();
    assert.deepEqual([row(waits.id).status, onDisk()], ['cleaning', '']);
    db.before = () => null;
    await runner.ensureRecovered();
    await settled();
    assert.deepEqual([row(waits.id).status, onDisk()], ['done', '']);
});

test('the list of a finished zip: only what is in it, and what was left out on purpose', () => {
    const one = (id, more) => ({ table: 'feedback', id, column: 'photo_path', path: `photos/Mei_${id}.png`, entry: null, ...more }), file = 'photos/today.png', entry = 'photos/feedback/1-raw.png';
    const goes = (manifest) => files.photosToDelete(manifest).map((photo) => [photo.id, photo.outside ? 'outside' : photo.file]);
    assert.deepEqual(goes({ entries: { [entry]: {} }, missingPhotos: [], photoSources: [one(1, { entry, file, leftOut: false }), one(2, { entry: 'photos/feedback/2-raw.png', file, leftOut: false }), one(3, { file, leftOut: false }), one(4, { file, leftOut: true }), one(5, { file: null, leftOut: true }), one(6, { file: null, leftOut: false, outside: true })] }), [[1, file], [4, file], [6, 'outside']]);
    // an older version: Mei_2 was missing for it, Mei_3 was left out, and the last path leads out of uploads
    assert.deepEqual(goes({ entries: { [entry]: {} }, missingPhotos: [one(2)], photoSources: [one(1, { entry }), one(2), one(3), one(4, { path: '../Mei_4.png' })] }), [[1, 'photos/Mei_1.png'], [3, 'photos/Mei_3.png'], [4, 'outside']]);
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

test('a path that leads out of the uploads folder, to another PC or through a link is never read or deleted, and staff are told about a photo that is there', async (t) => {
    const asked = [], outside = path.join(OLD_KIOSK, 'Mei_9.png'), { open } = fs.promises;
    fs.writeFileSync(outside, 'photo');
    for (const stored of ['../old/uploads/photos/Mei_9.png', outside, '\\\\old-pc\\kiosk\\photos\\Mei_9.png', '//old-pc/kiosk/photos/Mei_9.png', '../../package.json']) {
        // Linux takes a full path as one in uploads. Another PC is told without a look, and a file that is no photo of a kiosk is not told
        const told = stored !== '../../package.json' && placesOf({ column: 'photo_path', path: stored }).outside ? BY_HAND : null;
        two(stored);
        asked.length = 0;
        for (const how of ['stat', 'lstat', 'open', 'access', 'unlink', 'realpath']) { const real = fs.promises[how]; t.mock.method(fs.promises, how, (file, ...rest) => { asked.push(`${how} ${file}`); return real.call(fs.promises, file, ...rest); }); }
        const exists = fs.existsSync;
        t.mock.method(fs, 'existsSync', (file) => { asked.push(`existsSync ${file}`); return exists(file); });
        let run = await archive();
        t.mock.restoreAll();
        assert.deepEqual([run.status, run.error_message, run.photo_count, run.missing_photo_count, fs.existsSync(outside), notes()], ['done', told, 1, 1, true, 0], stored);
        assert.equal(said.filter((line) => /still there: 1 \(outside the uploads folder\), not tried again: 1\. The first one belonged to record 2$/.test(line)).length, told ? 1 : 0, stored);
        assert.ok(asked.length > 5);
        const there = asked.filter((one) => / [\\/]{2}/.test(one) || (/Mei_9|package\.json/.test(one) && !one.includes(` ${paths.UPLOADS}`)));
        assert.deepEqual(there, told && !/old-pc/.test(stored) ? [`access ${outside}`] : [], stored);
        // a photo of that name in the folder of today is the one that is meant
        two(stored);
        const name = stored.split(/[\\/]/).pop(), bytes = put(`photos/${name}`);
        run = await archive();
        assert.deepEqual([run.error_message, isThere(`photos/${name}`), bytes.equals(entryOf((await zipOf(run)).photos, 2, 'photo_path'))], [null, false, true], stored);
        // but not when it turns up after the archive looked for it: then it has no copy
        two(stored);
        t.mock.method(fs.promises, 'open', async (file, ...rest) => { if (String(file).endsWith('.zip')) put(`photos/${name}`); return open.call(fs.promises, file, ...rest); });
        run = await archive();
        t.mock.restoreAll();
        assert.deepEqual([run.status, run.error_message, onDisk()], ['done', told, `Mei_2.png,${name}`], stored);
    }
    // the same path, and the photo is not there any more
    fs.rmSync(outside);
    two('../old/uploads/photos/Mei_9.png');
    assert.deepEqual([(await archive()).error_message, said.filter((line) => /still there/.test(line))], [null, []]);
    // a link can lead anywhere
    two();
    const real = fs.promises.lstat;
    t.mock.method(fs.promises, 'lstat', async (file, ...rest) => { const seen = await real.call(fs.promises, file, ...rest); if (String(file).endsWith('Mei_2.png')) seen.isSymbolicLink = () => true; return seen; });
    const run = await archive();
    t.mock.restoreAll();
    assert.deepEqual([run.status, run.error_message, onDisk(), records()], ['failed', STOPPED + says('it is a link and no photo', 'Look at it in the uploads folder of the kiosk.'), 'Mei_1.png,Mei_2.png', 2]);
    // a whole drive that fails: only the first 20 photos are asked three times, also when they do not have to be in the zip
    for (const [retention, includePhotos] of [['longterm', true], ['temporary', true], ['longterm', false]]) {
        fresh();
        for (let id = 1; id <= 25; id++) { put(`photos/Mei_${id}.png`); add(id, { photo_path: `photos/Mei_${id}.png` }, { retention }); }
        let looks = 0;
        t.mock.method(fs.promises, 'lstat', async () => { looks++; throw errorOf('EIO'); });
        const { counts } = await runner.preview({ ...CRITERIA, includePhotos });
        t.mock.restoreAll();
        assert.deepEqual([looks, counts.missingPhotos, counts.unreadPhotos], [20 * 3 + 5, 0, retention === 'longterm' && includePhotos ? 25 : 0], `${retention} ${includePhotos}`);
    }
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

// The window before an archive, with a stand in for the page. answers: what the server says to each count
function openWindow(answers) {
    const parts = {}, sent = [];
    const part = (id) => (parts[id] ||= { id, textContent: '', innerHTML: '', value: '', checked: false, hidden: false, disabled: false, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, setAttribute() {}, removeAttribute() {}, focus() { page.document.activeElement = this; } });
    const page = vm.createContext({
        console, Intl, setTimeout: () => 0, clearTimeout() {}, sessionStorage: { getItem: () => null }, escapeHtmlSafe: String, showNotification() {}, window: { addEventListener() {}, matchMedia: () => ({ matches: true }) },
        document: { activeElement: null, addEventListener() {}, getElementById: part, querySelectorAll: () => [] },
        fetch: async (url, { body }) => { sent.push([url.split('/').pop(), JSON.parse(body)]); const answer = answers.shift(); if (answer instanceof Error) throw answer; return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify({ success: true, ...answer })) }; }
    });
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/visitorArchive.js'), 'utf8'), page);
    vm.runInContext("vaData = { settings: { feedback: { enabled: true, keep: { amount: 12, unit: 'months' } }, includePhotos: true }, due: { feedback: { beforeDay: '2021-01-01' } } }; vaOpenDialog = () => {};", page);
    const seen = () => ({ header: part('va-archive-sub').textContent, line: part('va-run-preview-text').textContent, photos: part('va-sum-photos').innerHTML, tree: part('va-sum-leaves').textContent, off: part('va-run-submit').disabled, why: part('va-run-blocked').hidden ? null : part('va-run-blocked-text').textContent });
    // the tick under the question: null when there is none
    const tick = () => (part('va-run-blocked').hidden || part('va-run-gone-line').hidden ? null : [part('va-run-gone-text').textContent, part('va-run-gone').checked]);
    const choose = (id, checked) => { part(id).checked = checked; page.vaArchiveFormChanged({ target: part(id) }); };
    return { tick, choose, page, part, sent, seen, count: () => page.vaRunPreview() };
}
const DELETES = 'The records below are saved to a zip file and checked, then deleted from the database. This cannot be undone.';

test('the window before an archive promises no delete while a photo cannot be read, and looks again', async (t) => {
    two();
    add(3, { photo_path: 'photos/Mei_7.png' });
    noLook(t, 'Mei_2.png', 'EBUSY');
    const held = await runner.preview(CRITERIA);
    t.mock.restoreAll();
    const free = await runner.preview(CRITERIA);
    assert.deepEqual([held.counts.photos, held.counts.photosArchived, held.counts.missingPhotos, held.counts.unreadPhotos, held.photoProblem, free.photoProblem], [1, 1, 1, 1, HELD, '']);

    const { page, part, sent, seen, count } = openWindow([held, held, held, free]);
    page.vaOpenArchive();
    assert.deepEqual([seen().header, seen().off, seen().why], [DELETES, true, null], 'nothing is counted yet');
    await count();
    const stopped = {
        header: 'Records are only deleted when all their photos are in the zip file. That is not possible now.', line: '3 records cannot be archived and deleted now, because 1 photo could not be read.',
        photos: '1 can be read, 1 already missing, <span class="va-warn-text">1 could not be read</span>', tree: '', off: true, why: HELD
    };
    assert.deepEqual(seen(), stopped);
    // the Enter key does not start it either
    part('va-run-password').value = 'a password';
    await page.vaStartRun({ preventDefault() {} });
    assert.deepEqual(sent.map(([what]) => what), ['preview']);
    // an archive that keeps the records can be made without the photo
    part('va-run-delete').checked = false;
    page.vaArchiveFormChanged({ target: part('va-run-keep') });
    assert.deepEqual(seen(), { header: 'The records below are saved to a zip file and checked. They stay in the database.', line: '3 records will be saved to a zip file and checked. They stay in the database.', photos: '1 kept in the zip (64 B), 1 already missing, <span class="va-warn-text">1 could not be read, so it is not in the zip</span>', tree: '', off: false, why: null });
    part('va-run-delete').checked = true;
    page.vaArchiveFormChanged({ target: part('va-run-delete') });
    assert.deepEqual(seen(), stopped);
    // Check again: the words stay while it counts, and the keyboard stays on the button
    part('va-run-again').focus();
    page.vaQueuePreview(0);
    assert.deepEqual([seen().header, seen().off, seen().why, page.document.activeElement.id], [stopped.header, true, HELD, 'va-run-again']);
    await count();
    assert.deepEqual([seen(), page.document.activeElement.id], [stopped, 'va-run-again']);
    // the window is closed and opened again, and the photo is still held
    page.vaOpenArchive();
    assert.deepEqual([seen().header, seen().why], [DELETES, null]);
    await count();
    assert.equal(seen().why, HELD);
    // now it can be read: the button goes away, and the password comes next
    part('va-run-again').focus();
    await count();
    assert.deepEqual(seen(), { header: DELETES, line: '3 records will be saved to a zip file, checked, then deleted from the database.', photos: '2 kept in the zip (128 B), 1 already missing', tree: seen().tree, off: false, why: null });
    assert.equal(page.document.activeElement.id, 'va-run-password');
    // a run that is shown in this window has no such line
    vm.runInContext(`vaPhotoProblem = ${JSON.stringify(HELD)}; vaRenderBlocked()`, page);
    assert.equal(seen().why, HELD);
    page.vaSetArchiveMode('result');
    assert.equal(seen().why, null);

    // a server that does not answer Check again: the reason and the button stay, so somebody can look again
    const later = openWindow([held, new Error('no answer'), held]);
    later.page.vaOpenArchive();
    await later.count();
    later.part('va-run-again').focus();
    await later.count();
    assert.deepEqual([later.seen().header, later.seen().line, later.seen().off, later.seen().why, later.page.document.activeElement.id], [stopped.header, 'Could not count the records: The server did not answer. Check that it is running.', true, HELD, 'va-run-again']);
    // no type of record is chosen: then nobody has looked for a photo
    for (const id of ['va-run-feedback', 'va-run-lostfound']) later.part(id).checked = false;
    later.page.vaArchiveFormChanged({ target: later.part('va-run-feedback') });
    await later.count();
    assert.deepEqual([later.seen().header, later.seen().off, later.seen().why], [DELETES, true, null]);
});

test('the window asks whether the photos are really gone when most of a folder are missing, and only the tick lets the delete start', async (t) => {
    fresh();
    for (let id = 1; id <= 8; id++) add(id, { photo_path: `photos/Mei_${id}.png` });
    put('photos/Mei_8.png');
    const lost = await runner.preview(CRITERIA);
    const text = lost.photoQuestion.text;
    assert.match(text, /^7 photos are not in the folder uploads\/photos\. This folder was made new on /);
    assert.equal(lost.photoQuestion.photos, 7);
    noLook(t, 'Mei_7.png', 'EBUSY');
    const both = await runner.preview(CRITERIA); // six are missing, and one cannot be read
    t.mock.restoreAll();
    put('photos/Mei_1.png');
    const fewer = await runner.preview(CRITERIA);
    for (let id = 2; id <= 7; id++) put(`photos/Mei_${id}.png`);
    const all = await runner.preview(CRITERIA);
    assert.deepEqual([both.photoQuestion.photos, fewer.photoQuestion.photos, all.photoQuestion], [6, 6, null]);

    const { page, part, sent, seen, count, tick, choose } = openWindow([lost, lost, lost, fewer, both, all]);
    page.vaOpenArchive();
    await count();
    const LABEL = 'All 7 missing photos are really gone. Delete the records without them.';
    const asked = { header: 'Photos of these records are missing. Nothing is deleted before you answer the question at the bottom.', line: '8 records cannot be archived and deleted yet, because 7 photos are missing.', photos: '1 can be read, 7 already missing', tree: '8 leaves leave the tree; its year book still counts them', off: true, why: text };
    assert.deepEqual([seen(), tick()], [asked, [LABEL, false]]);
    part('va-run-password').value = 'a password';
    const enter = () => page.vaStartRun({ preventDefault() {} });
    await enter();
    assert.equal(sent.length, 1, 'the Enter key does not start it');
    // an archive that keeps the records needs no answer
    choose('va-run-delete', false);
    assert.deepEqual([seen().off, seen().why, tick()], [false, null, null]);
    choose('va-run-delete', true);
    // the answer: the question stays in its place, and the window says again what the delete does
    choose('va-run-gone', true);
    const answered = { header: DELETES, line: '8 records will be saved to a zip file, checked, then deleted from the database.', photos: '1 kept in the zip (64 B), 7 already missing', tree: asked.tree, off: false, why: text };
    assert.deepEqual([seen(), tick()], [answered, [LABEL, true]]);
    choose('va-run-gone', false);
    assert.deepEqual([seen(), tick()], [asked, [LABEL, false]]);
    // Check again keeps an answer about the same photos, and the keyboard stays on the button
    choose('va-run-gone', true);
    part('va-run-again').focus();
    await count();
    assert.deepEqual([seen().off, tick(), page.document.activeElement.id], [false, [LABEL, true], 'va-run-again']);
    // another choice of records takes the answer away, before and after they are counted
    part('va-run-lostfound-before').value = '2021-01-01';
    choose('va-run-lostfound', true);
    assert.equal(tick()[1], false);
    await count();
    assert.deepEqual([seen().off, tick()], [true, [LABEL, false]]);
    // and so does another number
    choose('va-run-gone', true);
    await count();
    assert.deepEqual([seen().off, tick()], [true, [LABEL.replace('7', '6'), false]]);
    // a photo that cannot be read goes first, and there is nothing to agree to
    choose('va-run-gone', true);
    await count();
    assert.deepEqual([seen().off, seen().why, tick()], [true, both.photoProblem, null]);
    assert.match(seen().header, /^Records are only deleted when/);
    part('va-run-again').focus();
    await count();
    assert.deepEqual([seen().header, seen().off, seen().why, tick(), page.document.activeElement.id], [DELETES, false, null, null, 'va-run-password']);
    vm.runInContext('vaLoad = async () => {}; vaShowLive = () => {}; vaArchiveDialogShown = () => true;', page);
    await enter();
    assert.deepEqual([sent.length, sent.at(-1)[0]], [7, 'runs']);
    assert.equal(sent.at(-1)[1].photosGone, null, 'no question, and the server is told so');

    // what is sent, and an answer that came too late: the window counts again
    const start = openWindow([lost, Object.assign(new Error(), { status: 409 }), fewer]);
    start.page.vaOpenArchive();
    await start.count();
    start.choose('va-run-gone', true);
    start.part('va-run-password').value = 'a password';
    vm.runInContext("vaLoad = async () => {}; vaArchiveDialogShown = () => true; { const ask = vaRequest; vaRequest = (url, how, body) => (/runs$/.test(url) ? ask(url, how, body).catch(() => { throw Object.assign(new Error('The number of missing photos is 6 now, not 7.'), { status: 409, field: 'photos' }); }) : ask(url, how, body)); }", start.page);
    start.part('va-run-error').scrollIntoView = () => {};
    await start.page.vaStartRun({ preventDefault() {} });
    assert.deepEqual([start.sent[1][0], start.sent[1][1].photosGone, start.sent[1][1].deleteAfter], ['runs', 7, true]);
    assert.deepEqual([start.part('va-run-error').textContent, start.seen().off, start.tick()], ['The number of missing photos is 6 now, not 7.', true, [LABEL.replace('7', '6'), false]]);
    // a date is missing, so nobody looks for the photos of these records, and there is nothing to agree to
    const broken = openWindow([lost]);
    broken.page.vaOpenArchive();
    await broken.count();
    broken.choose('va-run-lostfound', true);
    await broken.count();
    assert.deepEqual([broken.seen().off, broken.seen().why, broken.tick(), broken.part('va-run-gone').checked], [true, null, null, false]);
    // the same sentence about this folder with another number in all takes the tick away. The temporary ones are told on their own
    const more = { ...lost, photoQuestion: { ...lost.photoQuestion, photos: 9 }, counts: { ...lost.counts, missingPhotos: 12 } };
    const sum = openWindow([lost, more]);
    sum.page.vaOpenArchive();
    await sum.count();
    sum.choose('va-run-gone', true);
    await sum.count();
    assert.deepEqual([sum.seen().off, sum.tick(), sum.seen().line, sum.seen().photos], [true, [LABEL.replace('7', '9'), false], '8 records cannot be archived and deleted yet, because 9 photos are missing.', '1 can be read, 9 already missing, 3 already missing (temporary consent)']);
    // closed and opened again: nothing is answered
    start.choose('va-run-gone', true);
    start.page.vaOpenArchive();
    assert.deepEqual([start.part('va-run-gone').checked, start.seen().why], [false, null]);
});
// <Jun Kai end>
