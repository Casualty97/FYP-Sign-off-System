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
    const photos = photosOfDeleted([ROW, { id: 8, photo_path: null, processed_photo_path: ' ' }]);
    assert.deepEqual(noted(), [RAW, DONE], 'noted before the record is deleted, so a server that stops now leaves the note');
    assert.ok(!notes().join().includes('Mei'), 'the name of the note says nothing about the visitor');
    assert.deepEqual(await photos.finish(query), { deleted: 2, left: 0, note: '' });
    assert.deepEqual([isThere(RAW), isThere(DONE), notes().length, printed.length], [false, false, 0, 0]);
});

test('a photo that cannot be deleted is told without its name, and the clean up tries it until it is gone', async () => {
    makeStuck(RAW);
    const answer = await photosOfDeleted([ROW]).finish(query);
    assert.deepEqual([answer.deleted, answer.left, isThere(DONE)], [1, 1, false]);
    assert.match(answer.note, /^1 photo could not be deleted yet \(E[A-Z]+\)\. The clean up tries again at every start of a server and every 6 hours\.$/);
    assert.deepEqual(noted(), [RAW]);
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
    const outside = path.join(folder, 'keep.png');
    fs.writeFileSync(outside, 'not a photo of a visitor');
    const answer = await photosOfDeleted([{ id: 7, photo_path: '../keep.png' }]).finish(query);
    assert.match(answer.note, /^1 photo could not be deleted \(outside the uploads folder\) and will not be tried again, so somebody has to delete it by hand/);
    assert.deepEqual([fs.existsSync(outside), notes().length], [true, 0]);
    const only = await photosOfDeleted([{ id: 8, processed_photo_path: path.basename(DONE) }]).finish(query);
    assert.deepEqual([only.deleted, isThere(DONE)], [1, false], 'a path that is only a name is in the folder of its column');
    assert.deepEqual(await photosOfDeleted([{ id: 8, processed_photo_path: DONE }]).finish(query), { deleted: 0, left: 0, note: '' }, 'a photo that is gone already is not told as deleted');
});

test('the photo of a full path from before the kiosk was moved is found in the folder of today', { skip: process.platform !== 'win32' && 'a full path of Windows' }, async () => {
    const moved = await photosOfDeleted([{ id: 7, photo_path: `D:\\old kiosk\\uploads\\photos\\${path.basename(RAW)}` }]).finish(query);
    assert.deepEqual([moved.deleted, isThere(RAW)], [1, false]);
});

test('when the note cannot be saved, the answer does not promise another try', async () => {
    fs.mkdirSync(paths.DATA, { recursive: true });
    fs.writeFileSync(notesFolder, 'a file in the place of the folder');
    makeStuck(RAW);
    const answer = await photosOfDeleted([ROW]).finish(query);
    assert.match(answer.note, /^1 photo could not be deleted \(E[A-Z]+\) and will not be tried again/);
    assert.equal(isThere(DONE), false);
});

test('a damaged note does not stop the others, and a note can only name photos', async () => {
    photosOfDeleted([ROW]);
    fs.writeFileSync(path.join(notesFolder, '1.json'), '{ "photos": [{');
    fs.writeFileSync(path.join(notesFolder, '2.json'), JSON.stringify({ photos: [{ id: 1, column: 'password_hash', path: 'x' }, { id: 1, column: 'photo_path', path: 5 }] }));
    assert.deepEqual(await tryAgain(query), { deleted: 2, left: 0 });
    assert.deepEqual(notes(), ['1.json']);
});

test('more photos than one question or one round takes', async () => {
    const rows = Array.from({ length: 130 }, (none, n) => ({ id: n + 1, photo_path: `photos/many_${n}.png` }));
    rows.forEach((row) => put(row.photo_path));
    db.add('feedback', { id: 900, photo_path: rows[129].photo_path });
    assert.deepEqual(await photosOfDeleted(rows).finish(query), { deleted: 129, left: 0, note: '' });
    assert.ok(isThere(rows[129].photo_path));
});

test('the visitor archive notes and tells a photo that stays, and its history never shows the name', async () => {
    const sources = [{ table: 'feedback', id: 7, column: 'photo_path', path: RAW }, { table: 'lost_found_reports', id: 2, column: 'item_photo_path', path: 'lost-found/Mei_Lin_keys.png' }];
    put('lost-found/Mei_Lin_keys.png');
    makeStuck(RAW);
    assert.match(await runner.cleanUp(sources, []), /^The records were deleted, but 1 photo could not be deleted yet \(E[A-Z]+\)\. The clean up tries again/);
    assert.deepEqual([noted(), isThere('lost-found/Mei_Lin_keys.png')], [[RAW], false]);
    makeFree(RAW);
    assert.equal(await runner.cleanUp(sources, []), null);
    assert.equal(isThere(RAW), false);

    let saved;
    db.before = (sql, params) => { if (/^UPDATE visitor_archives/.test(sql)) [saved] = params; return new Error('enough seen'); };
    await runner.finishRun({ runId: 5, selection: { counts: {} } }, 'failed', `The archive could not be written: EIO: i/o error, read '${upload(RAW)}'`);
    assert.equal(saved.status, 'failed');
    assert.match(saved.error_message, /^The archive could not be written: EIO: i\/o error, read '.*photo-of-a-visitor'$/);
});
// <Jun Kai end>
