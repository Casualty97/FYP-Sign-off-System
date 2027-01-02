// Owner: Role 3, Jun Kai.
// Unit tests for the photos of deleted records (backend/features/archive/photoDelete.js): a photo that cannot be deleted with
// its record is told, noted and tried again by the clean up until it is gone. A small database in memory, files in a
// temporary folder. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { memoryDb } = require('./memoryDb');

const db = memoryDb();
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
const paths = require('../../backend/core/paths');
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'deleted-photos-test-'));
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const { photosOfDeleted, tryAgain } = require('../../backend/features/archive/photoDelete');
const { cleanupExpiredData } = require('../../backend/features/archive/retention');
const { templateOf } = require('../../backend/features/aiops/detectors');
const runner = require('../../backend/features/archive/visitorRunner');

const query = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
const upload = (stored) => path.join(paths.UPLOADS, stored);
const isThere = (stored) => fs.existsSync(upload(stored));
const put = (stored) => fs.writeFileSync(upload(stored), 'photo');
const notesFolder = path.join(paths.DATA, 'photos-to-delete');
const notes = () => (fs.existsSync(notesFolder) ? fs.readdirSync(notesFolder) : []);
const noted = () => notes().flatMap((name) => JSON.parse(fs.readFileSync(path.join(notesFolder, name), 'utf8')).photos.map((photo) => photo.path));
// a folder with the name of the photo: no program can delete that as a file, on Windows and on Linux
const makeStuck = (stored) => { fs.rmSync(upload(stored), { force: true }); fs.mkdirSync(upload(stored)); };
const makeFree = (stored) => { fs.rmdirSync(upload(stored)); put(stored); };
// that gives another code on Linux than on Windows, and only the one of Windows gets words
const STUCK = /^1 photo could not be deleted yet(?:, because another program may have it open \(EPERM\)| \(EISDIR\))\. The clean up tries again at every start of a server and every 6 hours\.$/;
const noNotes = () => { fs.rmSync(notesFolder, { recursive: true, force: true }); fs.mkdirSync(paths.DATA, { recursive: true }); fs.writeFileSync(notesFolder, 'a file in the place of the folder'); };
const errorOf = (code) => Object.assign(new Error(`${code}: made up`), { code });
// photos/Mei_1.png and so on. The delete of the first one fails with the first code
const many = (count) => Array.from({ length: count }, (none, n) => { put(`photos/Mei_${n + 1}.png`); return { id: n + 1, photo_path: `photos/Mei_${n + 1}.png` }; });
const refuse = (t, ...codes) => t.mock.method(fs.promises, 'unlink', async (file) => { throw errorOf(codes[path.parse(file).name.split('_').pop() - 1] || codes[0]); });
const gone = (stored) => photosOfDeleted([{ id: 7, photo_path: stored }]).finish(query);
const NOTHING = { deleted: 0, left: 0, note: '' };
const RAW = 'photos/Mei_Lin_kiosk_1.png';
const DONE = 'processed/Mei_Lin_kiosk_forest_processed_1.png';
const ROW = { id: 7, photo_path: RAW, processed_photo_path: DONE };

const printed = [];
test.beforeEach((t) => {
    for (const name of ['log', 'warn', 'error', 'debug']) t.mock.method(console, name, (...parts) => { printed.push({ name, text: parts.map(String).join(' ') }); });
    printed.length = 0;
    fs.rmSync(folder, { recursive: true, force: true });
    for (const name of ['photos', 'processed', 'lost-found']) fs.mkdirSync(upload(name), { recursive: true });
    db.clear();
    put(RAW);
    put(DONE);
});
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

test('the photos of a deleted record go, and nothing stays noted', async () => {
    const photos = photosOfDeleted([ROW, { id: 8, photo_path: null, processed_photo_path: ' ' }, { id: 9, photo_path: 'photos/', processed_photo_path: '.' }]);
    assert.deepEqual(noted(), [RAW, DONE], 'noted before the record is deleted, so a server that stops now leaves the note');
    assert.ok(!notes().join().includes('Mei'), 'the name of the note says nothing about the visitor');
    assert.deepEqual(await photos.finish(query), { deleted: 2, left: 0, note: '' });
    assert.deepEqual([isThere(RAW), isThere(DONE), notes().length, printed.length], [false, false, 0, 0]);
});

test('a photo that cannot be deleted is told without its name, and the clean up tries it until it is gone', async (t) => {
    makeStuck(RAW);
    const photos = photosOfDeleted([ROW]);
    t.mock.method(fs, 'mkdirSync', () => { throw errorOf('ENOSPC'); }, { times: 1 }); // the shorter note is not saved, so the older one counts
    const answer = await photos.finish(query);
    assert.deepEqual([answer.deleted, answer.left, isThere(DONE)], [1, 1, false]);
    assert.match(answer.note, STUCK);
    assert.deepEqual(noted(), [RAW, DONE]);
    assert.equal(printed.length, 1);
    assert.match(printed[0].text, /^⚠️ Photos of deleted records that are still there: 1 \(E[A-Z]+\), not tried again: 0\. The first one belonged to record 7$/);

    printed.length = 0;
    for (let run = 0; run < 3; run++) await cleanupExpiredData();
    assert.deepEqual(noted(), [RAW], 'the list does not grow');
    assert.deepEqual(printed.filter(({ name, text }) => name !== 'debug' && !/settings|parameters/i.test(text)), [], 'no line for every try');

    makeFree(RAW);
    printed.length = 0;
    await cleanupExpiredData();
    assert.deepEqual([isThere(RAW), notes().length], [false, 0]);
    assert.match(printed.map(({ text }) => text).join('\n'), /1 photo of deleted records, which could not be deleted before, is gone now/);
});

test('the detection sees one kind of line, however many photos stay', async () => {
    makeStuck(RAW);
    makeStuck(DONE);
    await photosOfDeleted([{ id: 7, photo_path: RAW }]).finish(query);
    await photosOfDeleted([{ id: 8, photo_path: RAW }, { id: 12, processed_photo_path: DONE }]).finish(query);
    assert.match(printed[1].text, /still there: 2 /);
    assert.equal(templateOf(printed[1].text), templateOf(printed[0].text));
});

test('the notes are gone through also while the number of days is not known', async () => {
    makeStuck(RAW);
    await photosOfDeleted([ROW]).finish(query);
    makeFree(RAW);
    fs.writeFileSync(paths.dataFile('parametersConfig.json'), '{ cut off');
    await cleanupExpiredData();
    assert.equal(isThere(RAW), false);
});

test('a photo that another record shows stays, in whatever way that record stores the path', async () => {
    const file = path.basename(RAW);
    const older = `D:\\old kiosk\\uploads\\photos\\${file}`; // from before the kiosk was moved
    for (const [stored, gone] of [[RAW, RAW], [`/uploads/${RAW}`, RAW], [`uploads/${RAW}`, RAW], [file, RAW], [RAW.toUpperCase(), RAW], [RAW, `/uploads/${RAW}`], [older, older]]) {
        db.clear();
        db.add('feedback', { id: 9, photo_path: stored });
        assert.deepEqual(await photosOfDeleted([{ id: 7, photo_path: gone }]).finish(query), { deleted: 0, left: 0, note: '' }, stored);
        assert.ok(isThere(RAW), stored);
        assert.equal(notes().length, 0, 'it goes with the last record that shows it');
    }
    db.clear();
    assert.equal((await photosOfDeleted([{ id: 9, photo_path: RAW }]).finish(query)).deleted, 1);
});

test('two deletes of two records with the same photo at the same moment: it is gone, and nobody is told that it stayed', async () => {
    const [a, b] = [photosOfDeleted([ROW]), photosOfDeleted([{ ...ROW, id: 8 }])];
    const answers = await Promise.all([a.finish(query), b.finish(query)]);
    assert.deepEqual(answers.map(({ left, note }) => [left, note]), [[0, ''], [0, '']]);
    assert.deepEqual([isThere(RAW), isThere(DONE), notes().length], [false, false, 0]);
});

test('while the database gives no answer no photo goes, and the clean up decides later', async () => {
    db.before = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    const answer = await photosOfDeleted([ROW]).finish(query);
    assert.deepEqual([answer.deleted, answer.left], [0, 2]);
    assert.match(answer.note, /2 photos could not be deleted yet \(ECONNREFUSED\)/);
    assert.ok(isThere(RAW) && isThere(DONE));
    assert.deepEqual(await gone('photos/gone.png'), NOTHING, 'gone already');
    db.before = () => null;
    assert.deepEqual(await tryAgain(query), { deleted: 2, left: 0 });
});

test('a record that did not go keeps its photo, and a refused delete leaves no note', async () => {
    db.add('feedback', { id: 8, photo_path: DONE });
    const some = photosOfDeleted([{ id: 7, photo_path: RAW }, { id: 8, photo_path: DONE }]);
    assert.equal((await some.finish(query)).deleted, 1);
    assert.ok(isThere(DONE));
    photosOfDeleted([{ id: 8, photo_path: DONE }]).cancel();
    assert.equal(notes().length, 0);
});

test('a server that stopped in the middle: the note is enough, and a record that is still there keeps its photo', async (t) => {
    db.add('feedback', { id: 8, photo_path: DONE });
    photosOfDeleted([{ id: 7, photo_path: RAW }, { id: 8, photo_path: DONE }]); // never finished
    assert.deepEqual(await tryAgain(query), { deleted: 1, left: 0 });
    assert.deepEqual([isThere(RAW), isThere(DONE), noted()], [false, true, [DONE]], 'the delete may still be running, so the note stays');
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 11 * 60 * 1000);
    assert.deepEqual(await tryAgain(query), { deleted: 0, left: 0 });
    assert.deepEqual([isThere(DONE), notes().length], [true, 0]);
});

test('both servers go through the same notes at once', async () => {
    photosOfDeleted([ROW]);
    makeStuck(DONE);
    const runs = await Promise.all([tryAgain(query), tryAgain(query)]);
    assert.ok(runs.every(({ left }) => left === 1), 'only the stuck one is left for both');
    assert.deepEqual([isThere(RAW), noted()], [false, [DONE]]);
    makeFree(DONE);
    await Promise.all([tryAgain(query), tryAgain(query)]);
    assert.deepEqual([isThere(DONE), notes().length], [false, 0]);
});

test('a path out of the uploads folder deletes nothing and says that nobody tries again', async () => {
    const old = path.join(folder, 'old', 'photos');
    fs.mkdirSync(old, { recursive: true });
    for (const name of ['Mei_9.png', '../logo.png', '.env']) fs.writeFileSync(path.join(old, name), 'x');
    const stored = '../old/photos/Mei_9.png';
    const photos = photosOfDeleted([{ id: 7, photo_path: stored }]);
    const told = '1 photo could not be deleted (outside the uploads folder). It will not be tried again, so somebody has to delete it by hand on the server PC';
    assert.equal((await photos.finish(query)).note, `${told}.`);
    assert.deepEqual([photos.answer(), photos.auditType('archived_feedback')], [`${told}: ${path.join(old, 'Mei_9.png')}`, 'archived_feedback:1 photo not deleted (outside)']);
    assert.deepEqual([fs.readdirSync(old).length, notes().length], [2, 0]);
    // nothing there, or no photo of a kiosk: the path came from a request once, so nobody may be sent to delete such a file
    for (const other of ['../old/photos/gone.png', '../old/logo.png', '../old/photos/.env']) assert.deepEqual(await gone(other), NOTHING, other);
    db.add('feedback', { id: 9, photo_path: stored });
    assert.deepEqual(await gone(stored), NOTHING, 'another record still shows it');
    const only = await photosOfDeleted([{ id: 8, processed_photo_path: path.basename(DONE) }]).finish(query);
    assert.deepEqual([only.deleted, isThere(DONE)], [1, false], 'a path that is only a name is in the folder of its column');
    assert.deepEqual(await photosOfDeleted([{ id: 8, processed_photo_path: DONE }]).finish(query), { deleted: 0, left: 0, note: '' }, 'a photo that is gone already is not told as deleted');
});

test('a photo on another PC is told without asking its disk, because that can hang', async (t) => {
    const asked = [];
    t.mock.method(fs, 'existsSync', (file) => { asked.push(file); return false; });
    for (const name of ['access', 'unlink']) t.mock.method(fs.promises, name, async (file) => { asked.push(file); });
    t.mock.method(fs.promises, 'lstat', async (file) => { asked.push(file); throw errorOf('ENOENT'); });
    for (const stored of ['\\\\old-pc\\kiosk\\photos\\Mei_9.png', '//old-pc/kiosk/photos/Mei_9.png']) {
        const photos = photosOfDeleted([{ id: 7, photo_path: stored }]);
        await photos.finish(query);
        assert.ok(photos.answer().endsWith(`by hand on the server PC: ${stored}`), photos.answer());
    }
    assert.ok(asked.length && asked.every((file) => !/^[\\/]{2}/.test(file)), asked.join());
});

test('an address or a full path from before: the photo of that name in the folder of its column goes, when no record shows it', async () => {
    for (const stored of ['D:\\old kiosk\\uploads\\photos\\Mei_1.png', '/home/kiosk/uploads/photos/Mei_1.png', 'http://kiosk.example/uploads/photos/Mei_1.png', '/api/uploads/photos/Mei_1.png']) {
        db.add('feedback', many(1)[0]);
        assert.deepEqual([await gone(stored), isThere('photos/Mei_1.png')], [NOTHING, true], stored);
        db.clear();
        assert.deepEqual([(await gone(stored)).deleted, isThere('photos/Mei_1.png')], [1, false], stored);
        assert.deepEqual([await gone(stored), notes()], [NOTHING, []], 'it is in neither place');
    }
    fs.renameSync(upload('photos'), upload('away'));
    for (const stored of ['/api/uploads/photos/Mei_1.png', 'Mei_1.png']) assert.equal((await gone(stored)).left, 1, 'the folder is away, so nobody knows');
});

test('the path is noted and asked for as it is stored, so the photo of a record that stays is found in it', async (t) => {
    many(1);
    for (const stored of ['photos/Mei_1.png\n', ' photos/Mei_1.png']) {
        db.clear();
        db.add('feedback', { id: 2, photo_path: stored });
        const photos = photosOfDeleted([{ id: 2, photo_path: stored }, { id: 3, photo_path: 'photos/Mei_1.png' }]);
        assert.deepEqual(noted(), [stored, 'photos/Mei_1.png']);
        await tryAgain(query);
        assert.deepEqual(noted(), [stored, 'photos/Mei_1.png'], 'the delete may still be running');
        assert.deepEqual([(await photos.finish(query)).deleted, isThere('photos/Mei_1.png')], [0, true]);
    }
    db.clear();
    assert.equal((await gone('photos/Mei_1.png\r\n')).deleted, 1);
});

test('the codes that say nothing to staff come in words', async (t) => {
    for (const [codes, words] of [
        [['EBUSY'], '1 photo could not be deleted yet, because another program may have it open (EBUSY).'],
        [['EPERM', 'EACCES'], '2 photos could not be deleted yet, because another program may have them open (EPERM, EACCES).'],
        [['EBUSY', 'EIO'], '1 photo could not be deleted yet, because another program may have it open (EBUSY). 1 photo could not be deleted yet (EIO).']
    ]) {
        const { mock } = refuse(t, ...codes);
        const photos = photosOfDeleted(many(codes.length));
        const { note } = await photos.finish(query);
        assert.deepEqual([note, photos.answer()], Array(2).fill(`${words} The clean up tries again at every start of a server and every 6 hours.`));
        assert.equal(photos.auditType('feedback'), `feedback:${codes.length === 1 ? '1 photo' : '2 photos'} not deleted (${codes.join(', ')})`);
        assert.equal(photos.auditType('x'.repeat(40)).length, 50, 'its column takes no more');
        mock.restore();
    }
});

test('when the note cannot be saved, only the answer names the photos that somebody has to delete', async (t) => {
    noNotes();
    refuse(t, 'EBUSY');
    const files = many(5).map((row) => path.join(paths.UPLOADS, row.photo_path));
    const photos = photosOfDeleted(many(5));
    const { note } = await photos.finish(query);
    assert.equal(note, '5 photos could not be deleted, because another program may have them open (EBUSY). They will not be tried again, so somebody has to delete them by hand on the server PC.');
    assert.equal(photos.answer(), `${note.slice(0, -1)}: ${files.slice(0, 3).join(', ')} and 2 more`);
    for (const stored of ['', 'photos/Mei_1.png']) await gone(stored); // a record without a photo does not start it again
    fs.rmSync(notesFolder);
    await gone('photos/Mei_1.png');
    noNotes();
    await gone('photos/Mei_1.png');
    const said = printed.map(({ text }) => text).join('\n');
    assert.equal(said.match(/^⚠️ The photos of deleted records cannot be noted \(EEXIST\)\./gm).length, 2, 'once while nothing changes, and again when it breaks a second time');
    assert.doesNotMatch(said, /Mei/);
});

// ---- the photo folder is another one at the next try
const DAY = 24 * 60 * 60 * 1000;
const swap = () => { fs.renameSync(upload('photos'), upload('photos-elsewhere')); fs.mkdirSync(upload('photos')); };
const moment = () => new Promise((resolve) => setTimeout(resolve, 30)); // the folder before, the note and the new folder each have another time
// a photo that is held when its record goes, so it is noted
async function heldPhoto() {
    await moment();
    makeStuck(RAW);
    await gone(RAW);
    makeFree(RAW);
    await moment();
}
test('a noted photo is not forgotten while its folder is a new one: it goes when it is back', async () => {
    await heldPhoto();
    swap();
    for (let run = 0; run < 2; run++) assert.deepEqual([await tryAgain(query), noted()], [{ deleted: 0, left: 1 }, [RAW]]);
    db.before = () => errorOf('ECONNREFUSED'); // the same while the database gives no answer
    await tryAgain(query);
    db.before = () => null;
    assert.deepEqual(noted(), [RAW]);
    fs.copyFileSync(upload('photos-elsewhere/Mei_Lin_kiosk_1.png'), upload(RAW));
    assert.deepEqual([await tryAgain(query), isThere(RAW), noted()], [{ deleted: 1, left: 0 }, false, []]);
});

test('a folder that was made in the same moment as the note is not a new one', async (t) => {
    const stat = fs.statSync, now = Date.now();
    t.mock.method(Date, 'now', () => now);
    t.mock.method(fs, 'statSync', (...asked) => Object.assign(stat(...asked), { birthtimeMs: now + 0.6 })); // the disk knows parts of a millisecond, the note does not
    photosOfDeleted([ROW]);
    for (const stored of [RAW, DONE]) fs.unlinkSync(upload(stored)); // by the other server
    assert.deepEqual([await tryAgain(query), notes().length], [{ deleted: 0, left: 0 }, 0]);
});

test('a note always ends: the right folder without the photo, or 90 days after the new folder was made', async (t) => {
    await heldPhoto();
    swap();
    fs.unlinkSync(upload('photos-elsewhere/Mei_Lin_kiosk_1.png'));
    await tryAgain(query);
    fs.rmdirSync(upload('photos'));
    fs.renameSync(upload('photos-elsewhere'), upload('photos'));
    assert.deepEqual([await tryAgain(query), noted()], [{ deleted: 0, left: 0 }, []], 'the folder of before is back, and the photo is not in it');
    put(RAW);
    await heldPhoto();
    swap();
    const now = Date.now();
    t.mock.method(Date, 'now', () => now + 89 * DAY);
    assert.deepEqual([(await tryAgain(query)).left, noted()], [1, [RAW]]);
    t.mock.method(Date, 'now', () => now + 91 * DAY);
    assert.deepEqual([(await tryAgain(query)).left, noted()], [0, []]);
});

test('no folder of notes is quiet, and a folder that cannot be read is told', async (t) => {
    const failed = () => printed.filter(({ text }) => /1 step stopped with an error/.test(text)).length;
    await cleanupExpiredData();
    assert.equal(failed(), 0);
    t.mock.method(fs.promises, 'readdir', async () => { throw errorOf('EACCES'); });
    await cleanupExpiredData();
    assert.equal(failed(), 1);
});

test('a damaged note does not stop the others, and a note can only name photos', async () => {
    photosOfDeleted([ROW]);
    const [{ photo_path: last }] = many(1);
    const good = ['password_hash', 'constructor', '__proto__'].map((column) => ({ id: 1, column, path: 'x' })).concat(null, { id: 1, column: 'photo_path', path: 5 }, { id: 1, column: 'photo_path', path: last });
    // the .tmp is one that the other server is writing right now, and Notepad puts a mark in front of a good file
    const texts = { '1.json': '{ "photos": [{', '2.json': '', '3.json': 'null', '4.json': '{}', '5.json.7.tmp': '{ "ph', '6.json': `\uFEFF${JSON.stringify({ photos: good })}` };
    for (const [name, text] of Object.entries(texts)) fs.writeFileSync(path.join(notesFolder, name), text);
    assert.deepEqual(await tryAgain(query), { deleted: 3, left: 0 });
    assert.deepEqual(notes().sort(), Object.keys(texts).slice(0, 5));
    await tryAgain(query);
    assert.deepEqual(printed.map(({ text }) => /^⚠️ A note of photos .* cannot be read \(damaged\)/.test(text)), [true, true, true, true], 'each one once');
});

test('a note that is locked is told once, and one that the other server was done with first is not', async (t) => {
    const errors = ['EPERM', 'EPERM', 'ENOENT', 'EACCES'];
    t.mock.method(fs.promises, 'readFile', async () => { throw errorOf(errors.shift()); });
    photosOfDeleted([ROW]);
    for (let run = 0; run < 4; run++) await tryAgain(query);
    assert.deepEqual(printed.map(({ text }) => text.match(/cannot be read \((\w+)\)/)[1]), ['EPERM', 'EACCES']);
});

test('more photos than one question or one round takes', async () => {
    const rows = Array.from({ length: 130 }, (none, n) => ({ id: n + 1, photo_path: `photos/many_${n}.png` }));
    rows.forEach((row) => put(row.photo_path));
    db.add('feedback', { id: 900, photo_path: rows[129].photo_path });
    assert.deepEqual(await photosOfDeleted(rows).finish(query), { deleted: 129, left: 0, note: '' });
    assert.ok(isThere(rows[129].photo_path));
});

test('the visitor archive notes and tells a photo that stays, and its history never shows the name', async () => {
    const photoSources = [{ table: 'feedback', id: 7, column: 'photo_path', path: RAW, file: RAW, entry: 'photos/feedback/7-raw.png' }, { table: 'lost_found_reports', id: 2, column: 'item_photo_path', path: 'lost-found/Mei_Lin_keys.png', file: 'lost-found/Mei_Lin_keys.png', entry: 'photos/lost-found/2.png' }];
    const manifest = { photoSources, missingPhotos: [], entries: { 'photos/feedback/7-raw.png': {}, 'photos/lost-found/2.png': {} } };
    put('lost-found/Mei_Lin_keys.png');
    makeStuck(RAW);
    // the photos only go beside the finished file of the archive (finishedFile.js)
    const zip = path.join(paths.DATA, 'finished.zip');
    fs.mkdirSync(paths.DATA, { recursive: true });
    fs.writeFileSync(zip, 'zip');
    const mark = await require('../../backend/features/archive/finishedFile').readAgain({ file: zip, size: 3, sha256: require('node:crypto').createHash('sha256').update('zip').digest('hex') });
    assert.match((await runner.cleanUp(manifest, [], mark)).replace(/^The records were deleted, but /, ''), STUCK);
    assert.deepEqual([noted(), isThere('lost-found/Mei_Lin_keys.png')], [[RAW], false]);
    makeFree(RAW);
    assert.equal(await runner.cleanUp(manifest, [], mark), null);
    assert.equal(isThere(RAW), false);

    let saved;
    db.before = (sql, params) => { if (/^UPDATE visitor_archives/.test(sql)) [saved] = params; return new Error('enough seen'); };
    await runner.finishRun({ runId: 5, selection: { counts: {} } }, 'failed', `The archive could not be written: EIO: i/o error, read '${upload(RAW)}'`);
    assert.equal(saved.status, 'failed');
    assert.match(saved.error_message, /^The archive could not be written: EIO: i\/o error, read '.*photo-of-a-visitor'$/);
});
// <Jun Kai end>
