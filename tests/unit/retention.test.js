// Owner: Role 3, Jun Kai.
// Unit tests for the clean up of temporary sign offs and old audit lines (backend/features/archive/retention.js). The
// database is a small one in memory, the uploads and the settings lie in a temporary folder. Run: npm run test:unit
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
const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-test-'));
paths.UPLOADS = path.join(folder, 'uploads');
paths.DATA = path.join(folder, 'data');
paths.dataFile = (name) => path.join(paths.DATA, name);
const settingsFile = path.join(paths.DATA, 'parametersConfig.json');
const retention = require('../../backend/features/archive/retention');

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-23T04:00:00.000Z'); // 12:00 noon in Singapore
const daysAgo = (days) => new Date(NOW - days * DAY);
const upload = (stored) => path.join(paths.UPLOADS, stored);
const isThere = (stored) => fs.existsSync(upload(stored));
const keepDays = (days) => fs.writeFileSync(settingsFile, JSON.stringify({ contentSettings: { temporaryRetentionDays: days } }));

test.beforeEach((t) => {
    fs.rmSync(folder, { recursive: true, force: true });
    for (const name of ['photos', 'processed']) fs.mkdirSync(upload(name), { recursive: true });
    fs.mkdirSync(paths.DATA);
    keepDays(7);
    db.clear();
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
});
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

// One visitor with one sign off. Its two photo files are made, unless they are left out here with null.
function signOff(id, more = {}) {
    const row = {
        id, user_id: id, data_retention: 'temporary', created_at: daysAgo(30), metadata: null,
        photo_path: `photos/Mei_Lin_kiosk_${id}.png`, processed_photo_path: `processed/Mei_Lin_kiosk_forest_processed_${id}.png`, ...more
    };
    if (!db.row('users', row.user_id).id) db.add('users', { id: row.user_id, name: 'Mei Lin', email_encrypted: `secret-${row.user_id}` });
    db.add('feedback', row);
    for (const stored of [row.photo_path, row.processed_photo_path]) {
        if (stored && !isThere(stored)) fs.writeFileSync(upload(stored), 'photo');
    }
    return row;
}
// a folder with the name of the photo: no program can delete that as a file, on Windows and on Linux
function makeStuck(stored) {
    fs.rmSync(upload(stored), { force: true });
    fs.mkdirSync(upload(stored));
}
function makeFree(stored) {
    fs.rmdirSync(upload(stored));
    fs.writeFileSync(upload(stored), 'photo');
}
// one run, with everything it printed (debug lines too)
async function clean(t) {
    const lines = [];
    const watched = ['log', 'warn', 'error', 'debug'].map((name) => t.mock.method(console, name, (...parts) => { lines.push({ name, text: parts.map(String).join(' ') }); }));
    try {
        await retention.cleanupExpiredData();
        await db.quiet();
    } finally { watched.forEach((method) => method.mock.restore()); }
    return { all: lines.map((line) => line.text).join('\n'), shown: lines.filter((line) => line.name !== 'debug').map((line) => line.text) };
}

test('an expired sign off loses both photos and the email, and its record stays', async (t) => {
    const row = signOff(1);
    await clean(t);
    assert.equal(isThere(row.photo_path), false);
    assert.equal(isThere(row.processed_photo_path), false);
    const after = db.row('feedback', 1);
    assert.deepEqual([after.photo_path, after.processed_photo_path, after.data_retention], [null, null, 'temporary']);
    assert.equal(db.row('users', 1).email_encrypted, null);
    assert.equal(db.row('users', 1).name, 'Mei Lin');
});

test('a photo that cannot be deleted keeps its path, the other photo and the email still go, and the next run finishes it', async (t) => {
    for (const [id, stuck, other] of [[1, 'photo_path', 'processed_photo_path'], [2, 'processed_photo_path', 'photo_path']]) {
        const row = signOff(id);
        makeStuck(row[stuck]);
        await clean(t);
        assert.equal(db.row('feedback', id)[stuck], row[stuck], `${stuck} still names the file that is still there`);
        assert.equal(db.row('feedback', id)[other], null, `${other} is cleared`);
        assert.equal(isThere(row[other]), false);
        assert.equal(db.row('users', id).email_encrypted, null, 'the email does not wait for the photo');

        makeFree(row[stuck]);
        await clean(t);
        assert.equal(isThere(row[stuck]), false, 'the next run tried again');
        assert.equal(db.row('feedback', id)[stuck], null);
    }
});

test('a photo that is not there any more has its path cleared', async (t) => {
    const row = signOff(1);
    fs.unlinkSync(upload(row.photo_path));
    await clean(t);
    assert.equal(db.row('feedback', 1).photo_path, null);
    assert.equal(db.row('feedback', 1).processed_photo_path, null);
});

test('when the whole photo folder is missing, nobody knows whether the photo is gone, so its path stays', async (t) => {
    const row = signOff(1);
    fs.renameSync(upload('photos'), upload('photos-elsewhere'));
    const { shown } = await clean(t);
    assert.equal(db.row('feedback', 1).photo_path, row.photo_path);
    assert.equal(db.row('feedback', 1).processed_photo_path, null);
    assert.match(shown.join('\n'), /1 photo could not be deleted \(ENOENT\)/);
    fs.renameSync(upload('photos-elsewhere'), upload('photos'));
    await clean(t);
    assert.equal(isThere(row.photo_path), false);
    assert.equal(db.row('feedback', 1).photo_path, null);
});

test('a stored path that leaves the uploads folder deletes nothing and is not cleared', async (t) => {
    const outside = path.join(folder, 'keep.png');
    fs.writeFileSync(outside, 'not a photo of a sign off');
    signOff(1, { photo_path: '../keep.png', processed_photo_path: null });
    const { shown } = await clean(t);
    assert.equal(fs.existsSync(outside), true);
    assert.equal(db.row('feedback', 1).photo_path, '../keep.png');
    assert.match(shown.join('\n'), /1 photo could not be deleted \(outside the uploads folder\)/);
});

test('a path that is only a name is looked for in the folder of its own column', async (t) => {
    for (const stored of ['photos/bare.png', 'processed/bare_framed.png']) fs.writeFileSync(upload(stored), 'photo');
    db.add('users', { id: 1, name: 'Mei Lin', email_encrypted: null });
    db.add('feedback', { id: 1, user_id: 1, data_retention: 'temporary', created_at: daysAgo(30), photo_path: 'bare.png', processed_photo_path: 'bare_framed.png' });
    await clean(t);
    assert.deepEqual([isThere('photos/bare.png'), isThere('processed/bare_framed.png')], [false, false]);
    assert.deepEqual([db.row('feedback', 1).photo_path, db.row('feedback', 1).processed_photo_path], [null, null]);
});

test('a path that could not be cleared after its file was deleted is cleared by the next run', async (t) => {
    const row = signOff(1);
    db.before = (sql) => (/UPDATE feedback SET photo_path/.test(sql) ? new Error('Lock wait timeout exceeded') : null);
    const { shown } = await clean(t);
    assert.equal(isThere(row.photo_path), false);
    assert.equal(db.row('feedback', 1).photo_path, row.photo_path);
    assert.equal(db.row('feedback', 1).processed_photo_path, null, 'the other photo is still cleaned');
    assert.equal(db.row('users', 1).email_encrypted, null, 'and the email too');
    assert.match(shown.join('\n'), /1 step stopped with an error, the first one: Lock wait timeout exceeded/);
    db.before = () => null;
    await clean(t);
    assert.equal(db.row('feedback', 1).photo_path, null);
});

test('a path that was changed while the file was deleted is left alone', async (t) => {
    const row = signOff(1);
    db.before = (sql) => { if (/UPDATE feedback SET photo_path/.test(sql)) db.exec("UPDATE feedback SET photo_path = 'photos/new.png' WHERE id = 1"); };
    await clean(t);
    assert.equal(isThere(row.photo_path), false);
    assert.equal(db.row('feedback', 1).photo_path, 'photos/new.png');
});

test('one line says what was really deleted, and a run with nothing left to do says nothing', async (t) => {
    signOff(1);
    signOff(2, { processed_photo_path: null });
    signOff(3, { photo_path: null, processed_photo_path: null });
    signOff(4, { created_at: daysAgo(1) });
    assert.deepEqual((await clean(t)).shown, ['🧹 Retention cleanup: 3 photos and 3 email addresses of expired sign offs cleared']);
    db.asked = [];
    assert.deepEqual((await clean(t)).shown, [], 'the same old records do not count again');
    assert.equal(db.asked.length, 1, 'and nothing is written for them');
    assert.equal(isThere(db.row('feedback', 4).photo_path), true);

    signOff(5, { photo_path: null, processed_photo_path: null });
    assert.deepEqual((await clean(t)).shown, ['🧹 Retention cleanup: 1 email address of expired sign offs cleared']);
    signOff(6, { user_id: 5, processed_photo_path: null });
    assert.deepEqual((await clean(t)).shown, ['🧹 Retention cleanup: 1 photo of expired sign offs cleared']);
});

test('a stuck photo is told with the reason and the id, and no line names the visitor or the file', async (t) => {
    const row = signOff(12);
    makeStuck(row.photo_path);
    db.before = (sql) => (/UPDATE users/.test(sql) ? new Error('Connection lost') : null);
    const { shown, all } = await clean(t);
    assert.match(shown.find((line) => line.includes('could not be deleted')), /1 photo could not be deleted \(E[A-Z]+\)\. The path stays in the record and the next run tries again\. Feedback id 12$/);
    assert.doesNotMatch(all, /Mei|Lin|\.png|secret/, 'not in a debug line either');
});

test('both servers clean at the same time: every photo and email is counted once and nothing is called stuck', async (t) => {
    for (const id of [1, 2, 3]) signOff(id);
    const lines = [];
    for (const name of ['log', 'warn', 'error']) t.mock.method(console, name, (text) => lines.push(text));
    await Promise.all([retention.cleanupExpiredData(), retention.cleanupExpiredData()]);
    await db.quiet();
    const sum = (what) => lines.reduce((total, line) => total + Number((new RegExp(`(\\d+) ${what}`).exec(line) || [0, 0])[1]), 0);
    assert.deepEqual([sum('photo'), sum('email')], [6, 3], lines.join('\n'));
    assert.doesNotMatch(lines.join('\n'), /could not|error/);
    for (const id of [1, 2, 3]) assert.deepEqual([db.row('feedback', id).photo_path, db.row('users', id).email_encrypted], [null, null]);
});

// ---- who is expired

test('a temporary sign off goes when its days have fully passed, not a moment earlier', async (t) => {
    signOff(1, { created_at: new Date(NOW - 7 * DAY) });
    signOff(2, { created_at: new Date(NOW - 7 * DAY + 1) });
    signOff(3, { created_at: daysAgo(-1) }); // a clock that was wrong when the visitor signed off
    await clean(t);
    assert.deepEqual([1, 2, 3].map((id) => isThere(`photos/Mei_Lin_kiosk_${id}.png`)), [false, true, true]);
    assert.deepEqual([1, 2, 3].map((id) => db.row('users', id).email_encrypted), [null, 'secret-2', 'secret-3']);
});

test('the days count the same whatever time zone the PC is set to', async (t) => {
    const before = Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
        for (const [i, zone] of ['UTC', 'Asia/Singapore', 'America/New_York'].entries()) {
            process.env.TZ = zone;
            const id = 10 + i;
            signOff(id, { created_at: new Date(NOW - 7 * DAY + 60 * 1000) });
            signOff(id + 10, { created_at: new Date(NOW - 7 * DAY - 60 * 1000) });
            await clean(t);
            assert.equal(isThere(`photos/Mei_Lin_kiosk_${id}.png`), true, `${zone}: one minute before its days are over`);
            assert.equal(isThere(`photos/Mei_Lin_kiosk_${id + 10}.png`), false, `${zone}: one minute after`);
        }
    } finally { process.env.TZ = before; } // taking TZ away again would leave the last zone in use
});

test('long term sign offs and unknown kinds never expire, the two old names of a temporary one do', async (t) => {
    const kept = ['longterm', 'indefinite', 'LongTerm', '', null, '30days'];
    const gone = ['temporary', '7days', '7day', 'Temporary'];
    [...kept, ...gone].forEach((kind, i) => signOff(i + 1, { data_retention: kind, created_at: daysAgo(4000) }));
    await clean(t);
    kept.forEach((kind, i) => assert.equal(isThere(`photos/Mei_Lin_kiosk_${i + 1}.png`), true, String(kind)));
    gone.forEach((kind, i) => assert.equal(isThere(`photos/Mei_Lin_kiosk_${kept.length + i + 1}.png`), false, kind));
    assert.equal(db.row('users', 1).email_encrypted, 'secret-1');
});

test('a sign off that was switched off (is_active 0) is left alone', async (t) => {
    const row = signOff(1, { is_active: 0 });
    await clean(t);
    assert.equal(isThere(row.photo_path), true);
    assert.equal(db.row('users', 1).email_encrypted, 'secret-1');
});

test('a sign off without a usable date never expires by itself, and one line says so', async (t) => {
    signOff(1, { created_at: null });
    signOff(2, { created_at: 'not a date' });
    signOff(3);
    const { shown } = await clean(t);
    assert.deepEqual([1, 2, 3].map((id) => isThere(`photos/Mei_Lin_kiosk_${id}.png`)), [true, true, false]);
    assert.deepEqual([1, 2].map((id) => db.row('users', id).email_encrypted), ['secret-1', 'secret-2']);
    assert.deepEqual(shown.filter((line) => line.includes('date')), ['⚠️ Retention cleanup: 2 temporary sign offs have no date, so nobody knows when they expire and they are never cleaned. Feedback id 1, 2']);
});

// ---- the number of days

test('the number of days of the Parameters page counts, and a changed one is used by the next run', async (t) => {
    keepDays(30);
    signOff(1, { created_at: daysAgo(29) });
    signOff(2, { created_at: daysAgo(30) });
    await clean(t);
    assert.deepEqual([isThere('photos/Mei_Lin_kiosk_1.png'), isThere('photos/Mei_Lin_kiosk_2.png')], [true, false]);
    keepDays(14);
    await clean(t);
    assert.equal(isThere('photos/Mei_Lin_kiosk_1.png'), false);
});

test('a number of days that was typed into the file by hand never means "at once"', async (t) => {
    const age = { 0.4: 1, 0.6: 1, 1: 1, 2.4: 2, 0: 7, '-3': 7, soon: 7 };
    let id = 0;
    for (const [typed, days] of Object.entries(age)) {
        keepDays(Number.isNaN(Number(typed)) ? typed : Number(typed));
        const [young, old] = [++id, ++id];
        signOff(young, { created_at: new Date(NOW - days * DAY + 1) });
        signOff(old, { created_at: new Date(NOW - days * DAY) });
        await clean(t);
        assert.deepEqual([isThere(`photos/Mei_Lin_kiosk_${young}.png`), isThere(`photos/Mei_Lin_kiosk_${old}.png`)], [true, false], `${typed} means ${days} days`);
    }
});

test('a settings file that is not there yet means the built in 7 days', async (t) => {
    fs.rmSync(settingsFile);
    signOff(1, { created_at: daysAgo(6) });
    signOff(2, { created_at: daysAgo(7) });
    await clean(t);
    assert.deepEqual([isThere('photos/Mei_Lin_kiosk_1.png'), isThere('photos/Mei_Lin_kiosk_2.png')], [true, false]);
});

test('while the settings file cannot be read nothing is cleaned: the promised days are not known', async (t) => {
    keepDays(30);
    signOff(1, { created_at: daysAgo(20) });
    const good = fs.readFileSync(settingsFile);
    for (const broken of ['', '{"contentSettings": {"temporaryRetent']) {
        fs.writeFileSync(settingsFile, broken);
        const { shown } = await clean(t);
        assert.equal(isThere('photos/Mei_Lin_kiosk_1.png'), true, 'its 30 days are not over');
        assert.equal(db.row('users', 1).email_encrypted, 'secret-1');
        assert.ok(shown.includes('⚠️ Retention cleanup: nothing was cleaned, because the kiosk settings file (parametersConfig.json) could not be read and the number of days is in it. The next run tries again.'), shown.join('\n'));
    }
    fs.rmSync(settingsFile);
    fs.mkdirSync(settingsFile); // a file that is there but does not open
    await clean(t);
    assert.equal(isThere('photos/Mei_Lin_kiosk_1.png'), true);
    fs.rmdirSync(settingsFile);
    fs.writeFileSync(settingsFile, good);
    keepDays(10);
    await clean(t);
    assert.equal(isThere('photos/Mei_Lin_kiosk_1.png'), false);
});

// ---- more than one sign off

test('the email stays while the visitor has another sign off that may still keep it', async (t) => {
    const others = { longterm: daysAgo(400), indefinite: daysAgo(400), temporary: daysAgo(2) };
    let user = 0;
    for (const [kind, created] of Object.entries(others)) {
        user++;
        signOff(user * 10, { user_id: user });
        signOff(user * 10 + 1, { user_id: user, data_retention: kind, created_at: created });
        await clean(t);
        assert.equal(isThere(`photos/Mei_Lin_kiosk_${user * 10}.png`), false, 'the photo of the expired one goes');
        assert.equal(isThere(`photos/Mei_Lin_kiosk_${user * 10 + 1}.png`), true);
        assert.equal(db.row('users', user).email_encrypted, `secret-${user}`, `an old temporary one next to a ${kind} one`);
    }
});

test('the email goes when all sign offs of the visitor are expired, and other visitors keep theirs', async (t) => {
    signOff(1, { user_id: 1 });
    signOff(2, { user_id: 1, created_at: daysAgo(9) });
    signOff(3, { data_retention: 'longterm' });
    const { shown } = await clean(t);
    assert.equal(db.row('users', 1).email_encrypted, null);
    assert.equal(db.row('users', 3).email_encrypted, 'secret-3');
    assert.deepEqual(shown, ['🧹 Retention cleanup: 4 photos and 1 email address of expired sign offs cleared']);
});

test('a photo that another sign off still shows is not deleted, and goes when that one is expired too', async (t) => {
    // the same form sent twice: the second time with long term, or a moment later
    for (const [id, second] of [[1, { data_retention: 'longterm' }], [3, { created_at: daysAgo(2) }]]) {
        const row = signOff(id);
        signOff(id + 1, { photo_path: row.photo_path, processed_photo_path: row.processed_photo_path, ...second });
        await clean(t);
        assert.deepEqual([isThere(row.photo_path), isThere(row.processed_photo_path)], [true, true]);
        assert.equal(db.row('feedback', id).photo_path, row.photo_path, 'the file is still there, so the path is too');
        db.exec(`UPDATE feedback SET data_retention = 'temporary', created_at = ${daysAgo(8).getTime()} WHERE id = ${id + 1}`);
        await clean(t);
        assert.deepEqual([isThere(row.photo_path), isThere(row.processed_photo_path)], [false, false]);
        for (const each of [id, id + 1]) assert.deepEqual([db.row('feedback', each).photo_path, db.row('feedback', each).processed_photo_path], [null, null]);
    }
});

test('when the database cannot say whether another sign off shows the photo, the photo stays', async (t) => {
    const row = signOff(1);
    db.before = (sql) => (/id <> \?/.test(sql) ? new Error('Connection lost') : null);
    await clean(t);
    assert.deepEqual([isThere(row.photo_path), isThere(row.processed_photo_path)], [true, true]);
    assert.equal(db.row('feedback', 1).photo_path, row.photo_path);
});

// ---- photos the earlier version left behind

test('a photo whose path was cleared by the earlier version, although it could not be deleted, is deleted now', async (t) => {
    const left = ['photos/Mei_Lin_kiosk_2026-11-01T02-03-04-005Z.png', 'processed/Mei_Lin_kiosk_forest_processed_2026-11-01T02-03-05-005Z.png'];
    for (const stored of left) fs.writeFileSync(upload(stored), 'photo');
    const metadata = JSON.stringify({ photoId: path.basename(left[0]), processedPhotoId: path.basename(left[1]) });
    signOff(1, { photo_path: null, processed_photo_path: null, metadata });
    const { shown } = await clean(t);
    assert.deepEqual(left.map(isThere), [false, false]);
    assert.deepEqual(shown, ['🧹 Retention cleanup: 2 photos and 1 email address of expired sign offs cleared']);
    assert.deepEqual((await clean(t)).shown, [], 'nothing is left to do or to tell after it');
});

test('a photo that is only named in the metadata stays when the sign off is not expired or another one shows it', async (t) => {
    const stored = 'photos/Tan_kiosk_2026-11-01T02-03-04-005Z.png';
    fs.writeFileSync(upload(stored), 'photo');
    const metadata = JSON.stringify({ photoId: path.basename(stored) });
    signOff(1, { photo_path: null, processed_photo_path: null, metadata, created_at: daysAgo(1) });
    signOff(2, { photo_path: null, processed_photo_path: null, metadata, data_retention: 'longterm' });
    await clean(t);
    assert.equal(isThere(stored), true);
    // an expired one names it too, but the photo is the one of somebody's long term sign off
    signOff(3, { photo_path: null, processed_photo_path: null, metadata });
    signOff(4, { photo_path: stored, processed_photo_path: null, data_retention: 'longterm' });
    await clean(t);
    assert.equal(isThere(stored), true);
});

test('metadata that cannot be read, or that names something else than a plain file, deletes nothing', async (t) => {
    const outside = path.join(paths.UPLOADS, 'keep.png');
    fs.writeFileSync(outside, 'stays');
    const odd = ['{"photoId": "Mei', 'null', '[]', '"text"', JSON.stringify({ photoId: '../keep.png' }), JSON.stringify({ photoId: { a: 1 } }), JSON.stringify({ photoId: '' })];
    odd.forEach((metadata, i) => signOff(i + 1, { photo_path: null, processed_photo_path: null, metadata }));
    const { shown } = await clean(t);
    assert.equal(fs.existsSync(outside), true);
    assert.deepEqual(shown, [`🧹 Retention cleanup: ${odd.length} email addresses of expired sign offs cleared`], 'and it is no reason for a warning');
});

// ---- when the database fails

test('a database that cannot list the sign offs changes nothing and does not stop the server', async (t) => {
    const row = signOff(1);
    db.before = () => new Error('connect ECONNREFUSED 127.0.0.1:3306');
    const { shown } = await clean(t);
    assert.equal(isThere(row.photo_path), true);
    assert.match(shown.join('\n'), /connect ECONNREFUSED/);
    const all = db.all;
    db.all = () => { throw new Error('Pool is closed.'); };
    try { assert.match((await clean(t)).shown.join('\n'), /Pool is closed/); } finally { db.all = all; }
});

test('an error at one step leaves the others alone: whatever step fails first, the next run finishes everything', async (t) => {
    signOff(100);
    await clean(t);
    const steps = db.asked.length;
    assert.ok(steps >= 5, `a clean run asks ${steps} questions`);
    for (let broken = 1; broken <= steps; broken++) {
        db.clear();
        const row = signOff(1);
        signOff(2);
        let asked = 0;
        db.before = () => (++asked === broken ? new Error('Lost connection') : null);
        await clean(t);
        for (const [column, stored] of [['photo_path', row.photo_path], ['processed_photo_path', row.processed_photo_path]]) {
            if (isThere(stored)) assert.equal(db.row('feedback', 1)[column], stored, `question ${broken}: a file that is there has its path`);
        }
        if (broken > 1) assert.equal(isThere(db.row('feedback', 2).photo_path || 'photos/Mei_Lin_kiosk_2.png'), false, `question ${broken}: the next visitor is cleaned all the same`);
        db.before = () => null;
        await clean(t);
        assert.deepEqual([isThere(row.photo_path), isThere(row.processed_photo_path)], [false, false], `question ${broken}`);
        const after = db.row('feedback', 1);
        assert.deepEqual([after.photo_path, after.processed_photo_path, db.row('users', 1).email_encrypted], [null, null, null], `question ${broken}`);
    }
});

// ---- the audit log

// the lines of the audit clean up alone, which answers nobody
async function cleanAudit(t) {
    const lines = [];
    const watched = ['log', 'error'].map((name) => t.mock.method(console, name, (...parts) => { lines.push(parts.join(' ')); }));
    t.mock.method(console, 'debug', () => {});
    retention.cleanupAuditLogs();
    await db.quiet();
    watched.forEach((method) => method.mock.restore());
    return lines;
}

test('audit lines older than one year go, newer ones stay', async (t) => {
    [400, 366, 364, 0].forEach((days, i) => db.add('audit_logs', { id: i + 1, created_at: daysAgo(days) }));
    assert.deepEqual(await cleanAudit(t), ['✅ Successfully deleted 2 audit log entries']);
    assert.deepEqual([1, 2, 3, 4].map((id) => db.row('audit_logs', id).id), [undefined, undefined, 3, 4]);
    db.asked = [];
    assert.deepEqual(await cleanAudit(t), []);
    assert.deepEqual(db.asked.map((question) => question.sql.slice(0, 6)), ['SELECT'], 'with nothing old there is no delete');
});

test('an error while the old audit lines are counted or deleted leaves them all and is told', async (t) => {
    db.add('audit_logs', { id: 1, created_at: daysAgo(400) });
    for (const [broken, line] of [[/SELECT COUNT/, '❌ Error counting audit logs: Lost connection'], [/DELETE/, '❌ Error deleting audit logs: Lost connection']]) {
        db.before = (sql) => (broken.test(sql) ? new Error('Lost connection') : null);
        assert.deepEqual(await cleanAudit(t), [line]);
        assert.equal(db.row('audit_logs', 1).id, 1);
    }
});

// ---- the timers

// what was asked since the last look: 'feedback' for each run over the sign offs, 'audit' for each run over the audit log
async function runsSince() {
    await db.quiet();
    const runs = db.asked.map(({ sql }) => (/FROM feedback f/.test(sql) ? 'feedback' : /SELECT COUNT.*audit_logs/.test(sql) ? 'audit' : null)).filter(Boolean);
    db.asked = [];
    return runs;
}
function mockTimers(t) {
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: NOW });
    for (const name of ['log', 'debug']) t.mock.method(console, name, () => {});
}

test('the server cleans 5 and 10 seconds after it started, then every 6 hours and every 24 hours', async (t) => {
    mockTimers(t);
    const HOUR = 60 * 60 * 1000;
    retention.initializeCleanup();
    t.mock.timers.tick(4999);
    assert.deepEqual(await runsSince(), []);
    t.mock.timers.tick(1);
    assert.deepEqual(await runsSince(), ['feedback']);
    t.mock.timers.tick(4999);
    assert.deepEqual(await runsSince(), []);
    t.mock.timers.tick(1);
    assert.deepEqual(await runsSince(), ['audit']);
    t.mock.timers.tick(6 * HOUR - 10001);
    assert.deepEqual(await runsSince(), []);
    t.mock.timers.tick(1);
    assert.deepEqual(await runsSince(), ['feedback']);
    for (const hours of [12, 18]) {
        t.mock.timers.tick(6 * HOUR);
        assert.deepEqual(await runsSince(), ['feedback'], `after ${hours} hours`);
    }
    t.mock.timers.tick(6 * HOUR);
    assert.deepEqual((await runsSince()).sort(), ['audit', 'feedback'], 'after 24 hours');
});

test('the manual clean up starts at once and looks at the audit log 2 seconds later', async (t) => {
    mockTimers(t);
    const row = signOff(1);
    retention.runManualCleanup();
    assert.deepEqual(await runsSince(), ['feedback']);
    for (let i = 0; i < 200 && isThere(row.photo_path); i++) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(isThere(row.photo_path), false);
    t.mock.timers.tick(1999);
    await db.quiet();
    assert.equal(db.asked.some(({ sql }) => sql.includes('audit_logs')), false);
    t.mock.timers.tick(1);
    await db.quiet();
    assert.equal(db.asked.some(({ sql }) => sql.includes('audit_logs')), true);
});
// <Jun Kai end>
