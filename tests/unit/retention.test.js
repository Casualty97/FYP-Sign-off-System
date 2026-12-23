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
// <Jun Kai end>
