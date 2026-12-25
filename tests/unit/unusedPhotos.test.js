// Owner: Role 3, Jun Kai.
// Unit tests for the photos that belong to no sign off (backend/features/archive/unusedPhotos.js): which ones count, and
// what the delete takes and leaves. The database is a small one in memory, the uploads lie in a temporary folder.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { memoryDb } = require('./memoryDb');
const paths = require('../../backend/core/paths');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'unused-photos-test-'));
paths.UPLOADS = path.join(folder, 'uploads');
const unusedPhotos = require('../../backend/features/archive/unusedPhotos');

const db = memoryDb();
const query = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
const count = () => unusedPhotos.count(query);
const remove = (shown) => unusedPhotos.remove(query, shown);

const DAY = 24 * 60 * 60 * 1000;
const REAL = Date.now();
const NOW = REAL + 30 * DAY; // the files are made while the test runs, so for the code they are 30 days old
const stamp = (at) => new Date(at).toISOString().replace(/[:.]/g, '-');
const CODE = '0123456789abcdef';
const stored = (photo) => path.join(paths.UPLOADS, photo);
const isThere = (photo) => fs.existsSync(stored(photo));
const aside = (photo) => `${stored(photo)}.removing`; // its name while the records are asked for the last time
const inFolders = () => ['photos', 'processed'].flatMap((name) => fs.readdirSync(stored(name)).map((file) => `${name}/${file}`)).sort();
const NOTHING = { total: 0, deleted: 0, failed: 0, code: null, kept: 0, left: 0, stopped: null }; // what a delete answers

let made = 0;
// One photo file with a name of its own, as the kiosk gives it: 'photos/Mei_Lin_kiosk_<time>.png', 20 days old
function photo({ folder: where = 'photos', at = NOW - 20 * DAY + ++made, code = '', ext = 'png', text = 'photo' } = {}) {
    const name = `${where}/Mei_Lin_kiosk_${where === 'processed' ? 'forest_processed_' : ''}${stamp(at)}${code && `_${code}`}.${ext}`;
    fs.writeFileSync(stored(name), text);
    return name;
}
const signOff = (row) => db.add('feedback', { data_retention: 'longterm', created_at: new Date(NOW - 20 * DAY), ...row });
// photos with a sign off, so that the ones without are not more than half
function usedPhotos(n) {
    return Array.from({ length: n }, () => {
        const name = photo();
        signOff({ photo_path: name });
        return name;
    });
}

const printed = [];
test.beforeEach((t) => {
    printed.length = 0;
    // nothing goes to the terminal: the test runner of Node reads it and now and then trips over such lines
    for (const name of ['log', 'warn', 'error', 'debug']) t.mock.method(console, name, (...parts) => { printed.push(parts.map(String).join(' ')); });
    fs.rmSync(folder, { recursive: true, force: true });
    for (const name of ['photos', 'processed']) fs.mkdirSync(stored(name), { recursive: true });
    db.clear();
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
});
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

test('photos without a sign off are counted with their size and their dates', async () => {
    usedPhotos(3);
    photo({ at: NOW - 12 * DAY, text: 'x'.repeat(1000) });
    photo({ at: NOW - 40 * DAY, folder: 'processed', code: CODE, ext: 'gif', text: 'x'.repeat(24) });
    photo({ at: NOW - 9 * DAY, code: CODE, ext: 'webp', text: 'x' });
    assert.deepEqual(await count(), {
        state: 'some', count: 3, bytes: 1025, oldest: new Date(NOW - 40 * DAY).toISOString(), newest: new Date(NOW - 9 * DAY).toISOString()
    });
    assert.deepEqual(printed, []);
});

test('with a sign off for every photo, or with no photo at all, there is nothing to say', async () => {
    assert.deepEqual(await count(), { state: 'none', count: 0 });
    usedPhotos(2);
    assert.deepEqual(await count(), { state: 'none', count: 0 });
});

test('only names the kiosk gives count, every other file in the two folders is left alone', async () => {
    const T = stamp(NOW - 20 * DAY);
    const kiosk = [
        `photos/Mei_Lin_kiosk_${T}.png`, `photos/anonymous_mobile_${T}.jpg`, `photos/___kiosk_${T}.webp`, `photos/Mei_tablet-2_${T}.gif`,
        `photos/Mei_kiosk_${T}_${CODE}.png`, `photos/Mei_2026-01-01T00-00-00-000Z_${T}.png`,
        `processed/Mei_kiosk_forest_processed_${T}.png`, `processed/Mei_kiosk_forest-2_processed_${T}_${CODE}.gif`
    ];
    const others = [
        'photos/.gitkeep', 'photos/photo.png', `photos/${T}.png`, `photos/_${T}.png`, `photos/kiosk_${T}.png`, `photos/Mei Lin_kiosk_${T}.png`,
        `photos/Mei-Lin_kiosk_${T}.png`, `photos/Mei_kiosk_${T}.png.bak`, `photos/Mei_kiosk_${T} - Copy.png`, `photos/Mei_kiosk_${T}.jpeg`, `photos/Mei_kiosk_${T}`,
        `photos/Ana_kiosk_${T}_${CODE.toUpperCase()}.png`, `photos/Mei_kiosk_${T}_${CODE.slice(1)}.png`, `photos/Mei_kiosk_${T}_${CODE}0.png`,
        'photos/Mei_kiosk_2026-02-30T08-30-12-345Z.png', 'photos/Mei_kiosk_2026-01-10T25-30-12-345Z.png', 'photos/Mei_kiosk_2026-01-10T08-30-12Z.png',
        `processed/Mei_kiosk_forest_${T}.png`, `processed/Mei_processed_${T}.png`, `processed/kiosk_forest_processed_${T}.png`
    ];
    usedPhotos(20);
    for (const name of [...kiosk, ...others]) fs.writeFileSync(stored(name), 'x');
    assert.equal((await count()).count, kiosk.length);
    assert.equal((await remove(kiosk.length)).deleted, kiosk.length);
    assert.deepEqual(kiosk.filter(isThere), []);
    assert.deepEqual(others.filter((name) => !isThere(name)), []);
});

test('a photo counts only when it is older than 7 days', async (t) => {
    usedPhotos(3);
    const name = photo({ at: NOW - 7 * DAY });
    assert.equal((await count()).state, 'none', 'exactly 7 days');
    t.mock.timers.setTime(NOW + 1);
    assert.equal((await count()).count, 1, 'a moment later');
    fs.utimesSync(stored(name), new Date(NOW - 6 * DAY), new Date(NOW - 6 * DAY));
    assert.equal((await count()).state, 'none', 'the file was written later than its name says');
    fs.renameSync(stored(name), stored(name.replace(/_[^_]*$/, `_${stamp(NOW + DAY)}.png`)));
    assert.equal((await count()).state, 'none', 'a name from the future');
});

test('photos that were copied to this PC less than 7 days ago do not count, whatever their own dates say', async (t) => {
    usedPhotos(1);
    const name = photo();
    const lstat = fs.promises.lstat;
    // a copy keeps the time of the last change and gets a new time of its own
    const dates = { mtimeMs: NOW - 20 * DAY, birthtimeMs: NOW - DAY };
    t.mock.method(fs.promises, 'lstat', async (file) => Object.assign(await lstat(file), file === stored(name) ? dates : {}));
    assert.equal((await count()).state, 'none');
    await assert.rejects(remove(1), { status: 404 });
    dates.birthtimeMs = NOW - 8 * DAY;
    assert.equal((await count()).count, 1);
});

// how each column can hold the name of a photo
const PLACES = {
    'the raw photo of a sign off': (name) => signOff({ photo_path: name }),
    'the framed photo of a sign off': (name) => signOff({ processed_photo_path: name }),
    'a path from the top of the site': (name) => signOff({ photo_path: `/uploads/${name}` }),
    'a name without its folder': (name) => signOff({ photo_path: name.split('/')[1] }),
    'the photo column in capital letters': (name) => signOff({ photo_path: name.toUpperCase() }),
    'the wrong one of the two columns': (name) => signOff({ processed_photo_path: name.replace('photos/', 'processed/') }),
    'the form data of a sign off': (name) => signOff({ metadata: JSON.stringify({ device: 'kiosk', photoId: name.split('/')[1], processedPhotoId: null }) }),
    'a sign off that is archived or switched off': (name) => signOff({ photo_path: name, is_active: 0 }),
    'a temporary sign off that is over': (name) => signOff({ photo_path: name, data_retention: 'temporary', created_at: new Date(NOW - 400 * DAY) }),
    'the item photo of a lost and found report': (name) => db.add('lost_found_reports', { item_photo_path: `/uploads/${name}` }),
    'the half finished sign off of a lost and found report': (name) => db.add('lost_found_reports', { feedback_progress: JSON.stringify({ userData: { processedPhotoId: name.split('/')[1] } }) })
};
for (const [place, add] of Object.entries(PLACES)) {
    test(`a photo is used by ${place}: never counted, never deleted`, async () => {
        usedPhotos(2);
        for (const code of ['', CODE]) {
            const used = photo({ code });
            const unused = photo({ code });
            const before = await count();
            assert.equal(before.count, 2);
            // the sign off is saved after the page was read, right before the delete looks at this photo
            const real = db.before;
            let asked = false;
            db.before = (sql) => {
                if (/ LIKE /.test(sql) && !asked) { asked = true; add(used); }
                return null;
            };
            const result = await remove(2);
            db.before = real;
            assert.deepEqual([result.total, result.deleted, result.kept, result.failed, result.left], [2, 1, 1, 0, 0]);
            assert.equal(isThere(used), true);
            assert.equal(isThere(unused), false);
            assert.deepEqual(await count(), { state: 'none', count: 0 });
        }
    });
}

test('every column of the database that sounds like a file or a photo is asked, or is known to hold something else', () => {
    // when a new column fails here: if it can hold the name of a visitor's photo it belongs in USED_IN of unusedPhotos.js,
    // because the photos it names are deleted otherwise. If not, it belongs in this list
    const somethingElse = [
        'lost_found_reports.item_photo_original_name', // the name of the file on the visitor's own phone
        'overlays.desktop_filename', 'overlays.mobile_filename', // the frames
        'visitor_archives.file_name', 'visitor_archives.file_sha256', 'visitor_archives.file_state' // the zip files
    ];
    const schema = fs.readFileSync(path.join(__dirname, '..', '..', 'database', 'schema.snapshot.sql'), 'utf8');
    const found = [];
    let table = null;
    for (const line of schema.split(/\r?\n/)) {
        table = (/^CREATE TABLE `(\w+)`/.exec(line) || [null, table])[1];
        const column = /^ +`(\w+)` (?:\w*text|\w*blob|json|varchar|char)\b/.exec(line);
        if (column && /photo|image|picture|selfie|media|upload|file|path|metadata|progress/.test(column[1])) found.push(`${table}.${column[1]}`);
    }
    const asked = Object.entries(unusedPhotos.USED_IN).flatMap(([name, columns]) => columns.map((column) => `${name}.${column}`));
    assert.deepEqual(found.sort(), [...asked, ...somethingElse].sort());
});

test('the name is found in a long list of sign offs and of reports, in the last row too', async () => {
    const [first, last, report] = [photo(), photo(), photo()];
    usedPhotos(3);
    db.exec('BEGIN');
    signOff({ photo_path: first });
    for (let i = 0; i < 2100; i++) signOff({ metadata: '{}' });
    signOff({ photo_path: last });
    for (let i = 0; i < 1000; i++) db.add('lost_found_reports', { feedback_progress: null });
    db.add('lost_found_reports', { feedback_progress: `{"photoId":"${report.split('/')[1]}"}` });
    db.exec('COMMIT');
    assert.deepEqual(await count(), { state: 'none', count: 0 });
});

test('without an answer from the database nothing counts and nothing goes, whichever question fails', async () => {
    db.exec('BEGIN');
    for (let i = 0; i < 1100; i++) signOff({ metadata: '{}' });
    db.exec('COMMIT');
    usedPhotos(2);
    const unused = photo();
    assert.equal((await count()).count, 1);
    const questions = db.asked.length;
    assert.equal(questions, 3, 'two parts of the sign offs and one of the reports');
    for (let failing = 1; failing <= questions; failing++) {
        for (const ask of [count, () => remove(1)]) {
            let asked = 0;
            printed.length = 0;
            db.before = () => (++asked === failing ? Object.assign(new Error(`lost while reading ${unused}`), { code: 'ECONNRESET' }) : null);
            if (ask === count) {
                assert.deepEqual(await ask(), { state: 'unknown' });
                assert.deepEqual(printed, ['Photos that belong to no sign off could not be counted (ECONNRESET)']);
            } else {
                await assert.rejects(ask(), { status: 503, message: 'It could not be checked which photos belong to a submission (ECONNRESET). Nothing was deleted. Try again later.' });
                assert.deepEqual(printed, []);
            }
            assert.equal(isThere(unused), true);
        }
    }
});

test('a folder that is missing or is a link means not known, never none', async () => {
    const outside = path.join(folder, 'outside');
    for (const name of ['photos', 'processed']) {
        for (const bad of ['missing', 'link', 'file']) {
            fs.rmSync(folder, { recursive: true, force: true });
            for (const each of ['photos', 'processed']) fs.mkdirSync(stored(each), { recursive: true });
            usedPhotos(3);
            fs.mkdirSync(outside);
            const far = photo({ folder: name }).split('/')[1];
            fs.renameSync(stored(`${name}/${far}`), path.join(outside, far));
            fs.rmSync(stored(name), { recursive: true });
            if (bad === 'link') fs.symlinkSync(outside, stored(name), 'junction');
            if (bad === 'file') fs.writeFileSync(stored(name), 'x');
            printed.length = 0;
            assert.deepEqual(await count(), { state: 'unknown' }, `${name}: ${bad}`);
            assert.deepEqual(printed, [`Photos that belong to no sign off could not be counted (${bad === 'missing' ? 'ENOENT' : 'NOT_A_FOLDER'})`]);
            await assert.rejects(remove(1), { status: 503 });
            assert.equal(fs.existsSync(path.join(outside, far)), true);
            db.clear();
        }
    }
});

test('a drive that goes away while the photos are looked at means not known, not none', async (t) => {
    usedPhotos(2);
    photo();
    const lstat = fs.promises.lstat;
    let gone = false;
    t.mock.method(fs.promises, 'lstat', async (file) => {
        if (path.extname(file)) gone = true;
        if (gone) throw Object.assign(new Error(`ENOENT: no such file, lstat '${file}'`), { code: 'ENOENT' });
        return lstat(file);
    });
    assert.deepEqual(await count(), { state: 'unknown' });
});

test('a photo that was deleted in the meantime is not counted, one whose size cannot be read is', async (t) => {
    usedPhotos(4);
    const [gone, stuck, plain] = [photo({ text: '1' }), photo({ text: '22' }), photo({ text: '333' })];
    const lstat = fs.promises.lstat;
    t.mock.method(fs.promises, 'lstat', async (file) => {
        if (file === stored(gone)) fs.rmSync(file, { force: true });
        if (file === stored(stuck)) throw Object.assign(new Error(`EPERM: ${file}`), { code: 'EPERM' });
        return lstat(file);
    });
    const answer = await count();
    assert.deepEqual([answer.state, answer.count, answer.bytes], ['some', 2, 3]);
    const result = await remove(2);
    assert.deepEqual([result.deleted, result.failed, result.code], [1, 1, 'EPERM']);
    assert.deepEqual([isThere(stuck), isThere(plain)], [true, false], 'nobody knows how old the first one is, so it stays');
});

test('a link or a folder with the name of a photo is not a photo', async () => {
    usedPhotos(1); // counted as photos they would be more than half
    const outside = path.join(folder, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'keep.txt'), 'x');
    const names = [1, 2, 3].map((n) => photo({ at: NOW - 20 * DAY - n }));
    for (const name of names) fs.rmSync(stored(name));
    fs.symlinkSync(outside, stored(names[0]), 'junction');
    fs.mkdirSync(stored(names[1]));
    try { fs.symlinkSync(path.join(outside, 'keep.txt'), stored(names[2]), 'file'); } catch { /* Windows asks for more rights for a link to a file */ }
    assert.deepEqual(await count(), { state: 'none', count: 0 });
    assert.equal(fs.existsSync(path.join(outside, 'keep.txt')), true);
});

test('when the database knows less than half of the older photos, it is probably the wrong one: no size, no delete', async () => {
    usedPhotos(3);
    const unused = [photo(), photo(), photo()];
    assert.equal((await count()).state, 'some', 'exactly half');
    unused.push(photo({ folder: 'processed' }));
    // the photos of a busy week do not hide it
    for (let i = 1; i <= 50; i++) photo({ at: NOW - DAY + i });
    assert.deepEqual(await count(), { state: 'tooMany', count: 4, older: 7 });
    await assert.rejects(remove(4), { status: 409, message: 'More than half of the older photos belong to no submission now, so nothing was deleted. Close this window: the line on the page says why that can be.' });
    assert.deepEqual(unused.filter((name) => !isThere(name)), []);
});

test('an empty database is told as such, also while the photos themselves were copied here just now', async () => {
    const all = [photo(), photo(), photo()];
    assert.deepEqual(await count(), { state: 'tooMany', count: 3, older: 3 });
    for (const name of all) fs.utimesSync(stored(name), new Date(NOW), new Date(NOW));
    assert.deepEqual(await count(), { state: 'tooMany', count: 3, older: 3 });
});

test('a photo that only the metadata names counts as used, also when the database gives the metadata as an object', async () => {
    usedPhotos(2);
    const name = photo();
    signOff({ metadata: JSON.stringify({ photoId: path.basename(name) }) });
    const asObjects = async (sql, params) => (await query(sql, params)).map((row) => (row.metadata ? { ...row, metadata: JSON.parse(row.metadata) } : row));
    for (const ask of [query, asObjects]) assert.deepEqual(await unusedPhotos.count(ask), { state: 'none', count: 0 });
});

test('the delete takes the photos without a sign off and tells how many went', async () => {
    const used = usedPhotos(4);
    const young = photo({ at: NOW - DAY });
    const unused = [photo(), photo({ code: CODE }), photo({ folder: 'processed', code: CODE, ext: 'gif' })];
    assert.deepEqual(await remove(3), { ...NOTHING, total: 3, deleted: 3 });
    assert.deepEqual(unused.filter(isThere), []);
    assert.deepEqual([...used, young].filter((name) => !isThere(name)), []);
    assert.deepEqual(printed, ['Photos that belong to no sign off: 3 deleted, 0 not deleted']);
});

test('the database is asked about every single photo right before it goes, and once more when nobody can find the photo any more', async (t) => {
    usedPhotos(4);
    const unused = [photo(), photo(), photo()];
    const order = [];
    const asks = (who) => async (sql, params) => {
        if (/ LIKE /.test(sql)) order.push(`${who} ${/FROM (\w+)/.exec(sql)[1]} ${unused.findIndex((name) => params.every((value) => name.endsWith(value.slice(1, -1))))}`);
        return query(sql, params);
    };
    const { unlink, rename } = fs.promises;
    t.mock.method(fs.promises, 'rename', async (from, to) => { order.push(`aside ${unused.findIndex((name) => stored(name) === from && aside(name) === to)}`); return rename(from, to); });
    t.mock.method(fs.promises, 'unlink', async (file) => { order.push(`delete ${unused.findIndex((name) => aside(name) === file)}`); return unlink(file); });
    await unusedPhotos.remove(asks('first'), 3, () => {}, asks('last'));
    assert.deepEqual(order, [0, 1, 2].flatMap((n) => [`first feedback ${n}`, `first lost_found_reports ${n}`, `aside ${n}`, `last feedback ${n}`, `last lost_found_reports ${n}`, `delete ${n}`]));
});

test('a photo that gets a sign off or a report between the two questions stays, under its own name', async () => {
    for (const [table, row] of [
        ['feedback', (name) => ({ photo_path: name, data_retention: 'longterm', created_at: new Date(NOW) })],
        ['lost_found_reports', (name) => ({ feedback_progress: JSON.stringify({ photoId: name.split('/')[1] }) })] // a tablet that was off for days sends its report late
    ]) {
        db.clear();
        const used = usedPhotos(4);
        const [claimed, other] = [photo(), photo()];
        let questions = 0;
        let seen = null;
        db.before = async (sql) => {
            if (!/ LIKE /.test(sql) || ++questions !== 3) return null; // 1 and 2: nothing names it. 3: the first of the last questions
            db.add(table, row(claimed));
            seen = [isThere(claimed), fs.existsSync(aside(claimed))];
            return null;
        };
        assert.deepEqual(await remove(2), { ...NOTHING, total: 2, deleted: 1, kept: 1 }, table);
        assert.deepEqual(seen, [false, true], 'nobody finds it while the records are asked');
        assert.deepEqual([isThere(claimed), isThere(other), fs.existsSync(aside(claimed))], [true, false, false], table);
        assert.ok(used.every(isThere));
        db.before = () => null;
        assert.deepEqual(await count(), { state: 'none', count: 0 });
        fs.rmSync(stored(claimed));
        for (const name of used) fs.rmSync(stored(name));
    }
});

test('a count in the middle of a delete leaves the photo that is going alone', async () => {
    usedPhotos(4);
    const unused = photo();
    let questions = 0;
    let during = null;
    db.before = async (sql) => {
        if (!/ LIKE /.test(sql) || ++questions !== 3) return null;
        during = await unusedPhotos.count(async (...ask) => { const before = db.before; db.before = () => null; try { return await query(...ask); } finally { db.before = before; } });
        during.there = fs.existsSync(aside(unused));
        return null;
    };
    assert.equal((await remove(1)).deleted, 1);
    assert.deepEqual(during, { state: 'none', count: 0, there: true });
    assert.deepEqual([isThere(unused), fs.existsSync(aside(unused))], [false, false]);
});

test('a photo that a stopped server left set aside gets its own name back and counts like the others', async () => {
    const used = usedPhotos(4);
    const unused = photo({ folder: 'processed', code: CODE });
    for (const name of [used[0], unused]) fs.renameSync(stored(name), aside(name));
    // not from this code: another name, and a folder
    fs.writeFileSync(stored('photos/notes.txt.removing'), 'mine');
    fs.mkdirSync(stored('photos/old.removing'));
    const found = await count();
    assert.deepEqual([found.state, found.count], ['some', 1]);
    assert.deepEqual([isThere(used[0]), isThere(unused)], [true, true]);
    assert.deepEqual(inFolders().filter((name) => name.endsWith('.removing')), ['photos/notes.txt.removing', 'photos/old.removing']);
    assert.equal((await remove(1)).deleted, 1);
    assert.deepEqual([isThere(used[0]), isThere(unused)], [true, false]);
});

test('when the database stops answering in the middle, the rest stays', async () => {
    // each photo costs four questions: one of the two before it is set aside fails, then one of the two after it
    for (const stopsAt of [9, 10, 11, 12]) {
        db.clear();
        for (const name of inFolders()) fs.rmSync(stored(name));
        printed.length = 0;
        usedPhotos(4);
        const unused = [photo(), photo(), photo(), photo()];
        let asked = 0;
        db.before = (sql) => (/ LIKE /.test(sql) && ++asked === stopsAt ? Object.assign(new Error('closed'), { code: 'PROTOCOL_CONNECTION_LOST' }) : null);
        assert.deepEqual(await remove(4), { ...NOTHING, total: 4, deleted: 2, left: 2, stopped: 'PROTOCOL_CONNECTION_LOST' }, `question ${stopsAt}`);
        assert.deepEqual(unused.map(isThere), [false, false, true, true], `question ${stopsAt}`);
        assert.equal(inFolders().length, 6, 'none is left under the other name');
        assert.deepEqual(printed, ['Photos that belong to no sign off: 2 deleted, 2 not deleted (PROTOCOL_CONNECTION_LOST)']);
    }
});

test('a photo that cannot be deleted is told, and the others still go', async (t) => {
    usedPhotos(4);
    const unused = [photo(), photo(), photo()];
    const unlink = fs.promises.unlink;
    t.mock.method(fs.promises, 'unlink', async (file) => {
        if (file === aside(unused[1])) throw Object.assign(new Error(`EBUSY: resource busy or locked, unlink '${file}'`), { code: 'EBUSY' });
        return unlink(file);
    });
    assert.deepEqual(await remove(3), { ...NOTHING, total: 3, deleted: 2, failed: 1, code: 'EBUSY' });
    assert.deepEqual(unused.map(isThere), [false, true, false]);
    assert.deepEqual(printed, ['Photos that belong to no sign off: 2 deleted, 1 not deleted (EBUSY)']);

    // the two causes stay apart when the database stops after it
    photo();
    let asked = 0;
    db.before = (sql) => (/ LIKE /.test(sql) && ++asked === 5 ? Object.assign(new Error('closed'), { code: 'ECONNRESET' }) : null);
    assert.deepEqual(await remove(2), { ...NOTHING, total: 2, failed: 1, code: 'EBUSY', left: 1, stopped: 'ECONNRESET' });
    assert.equal(printed[1], 'Photos that belong to no sign off: 0 deleted, 2 not deleted (EBUSY, ECONNRESET)');
});

test('a photo that another program holds: tried three times, and nothing about it changes', async (t) => {
    usedPhotos(4);
    const unused = photo();
    const { rename } = fs.promises;
    let held = 2; // how often it is refused
    let tries = 0;
    t.mock.method(fs.promises, 'rename', async (from, to) => {
        tries++;
        if (held-- > 0) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
        return rename(from, to);
    });
    held = 3;
    assert.deepEqual(await remove(1), { ...NOTHING, total: 1, failed: 1, code: 'EBUSY' });
    assert.deepEqual([tries, isThere(unused)], [3, true]);
    held = 2;
    assert.equal((await remove(1)).deleted, 1, 'let go before the third try');
    assert.equal(isThere(unused), false);
});

test('a photo that cannot get its own name back at once is told, and the next count gives it back', async (t) => {
    usedPhotos(4);
    const claimed = photo();
    const { rename } = fs.promises;
    let held = true;
    t.mock.method(fs.promises, 'rename', async (from, to) => {
        if (held && from === aside(claimed)) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
        return rename(from, to);
    });
    let questions = 0;
    db.before = (sql) => { if (/ LIKE /.test(sql) && ++questions === 3) signOff({ photo_path: claimed }); return null; };
    assert.deepEqual(await remove(1), { ...NOTHING, total: 1, failed: 1, code: 'EPERM' });
    assert.deepEqual([isThere(claimed), fs.existsSync(aside(claimed))], [false, true]);
    assert.deepEqual(await count(), { state: 'none', count: 0 }, 'still held: not counted, and nothing thrown');
    held = false;
    assert.deepEqual(await count(), { state: 'none', count: 0 }, 'it has a sign off');
    assert.deepEqual([isThere(claimed), fs.existsSync(aside(claimed))], [true, false]);
});

test('a photo that is written again during the delete is kept', async () => {
    usedPhotos(2);
    const unused = photo();
    db.before = (sql) => {
        if (/ LIKE /.test(sql)) fs.utimesSync(stored(unused), new Date(NOW), new Date(NOW));
        return null;
    };
    assert.deepEqual(await remove(1), { ...NOTHING, total: 1, kept: 1 });
    assert.equal(isThere(unused), true);
});

test('a folder that becomes a link during the delete is not followed', async () => {
    usedPhotos(2);
    const unused = photo();
    const outside = path.join(folder, 'outside');
    db.before = (sql) => {
        if (/ LIKE /.test(sql) && !fs.existsSync(outside)) {
            fs.renameSync(stored('photos'), outside);
            fs.symlinkSync(outside, stored('photos'), 'junction');
        }
        return null;
    };
    assert.deepEqual(await remove(1), { ...NOTHING, total: 1, failed: 1, code: 'NOT_A_FOLDER' });
    assert.equal(fs.existsSync(path.join(outside, unused.split('/')[1])), true);
});

test('a photo that is gone already counts as deleted, but not when its whole folder is gone', async () => {
    usedPhotos(2);
    let unused = photo();
    db.before = (sql) => {
        if (/ LIKE /.test(sql)) fs.rmSync(stored(unused), { force: true });
        return null;
    };
    assert.equal((await remove(1)).deleted, 1);
    unused = photo();
    db.before = (sql) => {
        if (/ LIKE /.test(sql)) fs.rmSync(stored('photos'), { recursive: true, force: true });
        return null;
    };
    assert.deepEqual(await remove(1), { ...NOTHING, total: 1, failed: 1, code: 'ENOENT' });
});

test('the delete never takes more photos than the administrator saw', async () => {
    usedPhotos(4);
    const unused = [photo(), photo(), photo()];
    await assert.rejects(remove(2), { status: 409, message: 'There are 3 such photos now, not 2. Nothing was deleted. Close this window and look at the new number first.' });
    assert.deepEqual(unused.filter((name) => !isThere(name)), []);
    fs.rmSync(stored(unused[0]));
    assert.equal((await remove(3)).deleted, 2, 'fewer than shown is fine');
    await assert.rejects(remove(3), { status: 404, message: 'There are no such photos any more. Nothing was deleted.' });
    assert.deepEqual(printed, ['Photos that belong to no sign off: 2 deleted, 0 not deleted']);
});

test('two deletes at the same time: the second one is refused, a later one works again', async () => {
    usedPhotos(4);
    photo();
    const [first, second] = await Promise.allSettled([remove(1), remove(1)]);
    assert.equal(first.value.deleted, 1);
    assert.deepEqual([second.reason.status, second.reason.message], [409, 'These photos are being deleted already. Wait until that has finished.']);
    db.before = () => Object.assign(new Error('down'), { code: 'ECONNREFUSED' });
    photo();
    await assert.rejects(remove(1), { status: 503 });
    db.before = () => null;
    assert.equal((await remove(1)).deleted, 1, 'an error does not leave the door locked');
});

test('the name of a visitor is in no answer, no line of the log and no question to the database', async (t) => {
    const seen = [];
    db.before = (sql, params) => { seen.push(sql, ...params); return null; };
    usedPhotos(4);
    const unused = [photo(), photo(), photo({ folder: 'processed', code: CODE })];
    const unlink = fs.promises.unlink;
    t.mock.method(fs.promises, 'unlink', async (file) => {
        if (file === aside(unused[0])) throw new Error(`cannot delete ${file}`); // an error without a code
        return unlink(file);
    });
    seen.push(await count(), await remove(3));
    t.mock.method(fs.promises, 'readdir', async (dir) => { throw Object.assign(new Error(`EIO: ${stored(unused[0])} in ${dir}`), { code: 'EIO' }); });
    seen.push(await count(), await remove(3).catch((error) => error.message), ...printed);
    assert.equal(printed.length, 2);
    assert.doesNotMatch(JSON.stringify(seen), /Mei|Lin|kiosk/i);
    assert.match(JSON.stringify(seen), /unknown error/);
});
// <Jun Kai end>
