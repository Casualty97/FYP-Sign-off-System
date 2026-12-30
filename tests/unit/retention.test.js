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
const { entry } = require('../../backend/core/settingsFile').open('parametersConfig.json');
const newServer = () => Object.assign(entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false }); // it knows no earlier file

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse('2026-12-23T04:00:00.000Z'); // 12:00 noon in Singapore
const daysAgo = (days) => new Date(NOW - days * DAY);
const upload = (stored) => path.join(paths.UPLOADS, stored);
const isThere = (stored) => fs.existsSync(upload(stored));
const keepDays = (days) => fs.writeFileSync(settingsFile, JSON.stringify({ contentSettings: { temporaryRetentionDays: days } }));

// Everything the code prints goes in here and never to the terminal: the test runner of Node reads the terminal output of
// this file and now and then trips over such lines
const printed = [];
const shown = () => printed.filter((line) => line.name !== 'debug').map((line) => line.text);

test.beforeEach(async (t) => {
    printed.length = 0;
    for (const name of ['log', 'warn', 'error', 'debug']) t.mock.method(console, name, (...parts) => { printed.push({ name, text: parts.map(String).join(' ') }); });
    fs.rmSync(folder, { recursive: true, force: true });
    for (const name of ['photos', 'processed']) fs.mkdirSync(upload(name), { recursive: true });
    fs.mkdirSync(paths.DATA);
    keepDays(7);
    newServer();
    db.clear();
    await retention.cleanupExpiredData(); // nothing to do: the server forgets the photo folders of the test before
    printed.length = 0;
    db.asked = [];
    t.mock.timers.enable({ apis: ['Date'], now: NOW });
});
test.after(() => fs.rmSync(folder, { recursive: true, force: true }));

// One visitor with one sign off. Its two photo files are made, unless they are left out here with null.
function signOff(id, more = {}) {
    const row = {
        id, user_id: id, data_retention: 'temporary', created_at: daysAgo(30), metadata: null,
        photo_path: `photos/Mei_Lin_kiosk_${id}.png`, processed_photo_path: `processed/Mei_Lin_kiosk_forest_processed_${id}.png`, ...more
    };
    if (!db.row('users', row.user_id).id) db.add('users', { id: row.user_id, name: 'Mei Lin', email_encrypted: `secret-${row.user_id}`, last_visit: 'the day of the visit' });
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
// one run, and the lines it printed for the log
async function clean() {
    printed.length = 0;
    await retention.cleanupExpiredData();
    await db.quiet();
    return shown();
}

test('an expired sign off loses both photos and the email, and its record stays', async () => {
    const row = signOff(1);
    await clean();
    assert.equal(isThere(row.photo_path), false);
    assert.equal(isThere(row.processed_photo_path), false);
    const after = db.row('feedback', 1);
    assert.deepEqual([after.photo_path, after.processed_photo_path, after.data_retention], [null, null, 'temporary']);
    assert.equal(db.row('users', 1).email_encrypted, null);
    assert.equal(db.row('users', 1).name, 'Mei Lin');
    assert.equal(db.row('users', 1).last_visit, 'the day of the visit', 'the clean up is no visit');
});

test('an expired sign off loses the number it shares with its earlier tries, the others keep theirs', async () => {
    signOff(1);
    signOff(2, { created_at: daysAgo(6) });
    signOff(3, { data_retention: 'longterm' });
    let id = 0;
    for (const [visit, feedback] of [['a-1', null], ['a-1', 1], ['a-2', null], ['a-2', 2], ['a-3', 3]]) db.add('submission_traces', { id: id += 1, feedback_id: feedback, visit });
    const numbers = () => [1, 2, 3, 4, 5].map((n) => db.row('submission_traces', n).visit);
    fs.writeFileSync(settingsFile, 'no settings'); // nobody knows which ones are expired, so nothing goes
    await clean();
    assert.deepEqual(numbers(), ['a-1', 'a-1', 'a-2', 'a-2', 'a-3']);
    keepDays(7);
    await clean();
    assert.deepEqual(numbers(), [null, null, 'a-2', 'a-2', 'a-3']);
    // with nothing expired nothing is asked about the numbers
    db.clear();
    signOff(2, { created_at: daysAgo(6) });
    await clean();
    assert.deepEqual(db.asked.filter(({ sql }) => /submission_traces/.test(sql)), []);
});

test('a database without the numbers of the tries is cleaned as before', async () => {
    const row = signOff(1);
    for (const code of ['ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE']) {
        db.before = (sql) => (/submission_traces/.test(sql) ? Object.assign(new Error('not there'), { code }) : null);
        assert.deepEqual((await clean()).filter((line) => /error/.test(line)), []);
    }
    db.before = () => null;
    assert.deepEqual([isThere(row.photo_path), db.row('users', 1).email_encrypted], [false, null]);
});

test('a photo that cannot be deleted keeps its path, the other photo and the email still go, and the next run finishes it', async () => {
    for (const [id, stuck, other] of [[1, 'photo_path', 'processed_photo_path'], [2, 'processed_photo_path', 'photo_path']]) {
        const row = signOff(id);
        makeStuck(row[stuck]);
        await clean();
        assert.equal(db.row('feedback', id)[stuck], row[stuck], `${stuck} still names the file that is still there`);
        assert.equal(db.row('feedback', id)[other], null, `${other} is cleared`);
        assert.equal(isThere(row[other]), false);
        assert.equal(db.row('users', id).email_encrypted, null, 'the email does not wait for the photo');

        makeFree(row[stuck]);
        await clean();
        assert.equal(isThere(row[stuck]), false, 'the next run tried again');
        assert.equal(db.row('feedback', id)[stuck], null);
    }
});

test('a photo that is not there any more has its path cleared', async () => {
    const row = signOff(1);
    fs.unlinkSync(upload(row.photo_path));
    await clean();
    assert.equal(db.row('feedback', 1).photo_path, null);
    assert.equal(db.row('feedback', 1).processed_photo_path, null);
});

test('when the whole photo folder is missing, nobody knows whether the photo is gone, so its path stays', async () => {
    const row = signOff(1);
    fs.renameSync(upload('photos'), upload('photos-elsewhere'));
    const lines = await clean();
    assert.equal(db.row('feedback', 1).photo_path, row.photo_path);
    assert.equal(db.row('feedback', 1).processed_photo_path, null);
    assert.match(lines.join('\n'), /1 photo could not be deleted \(ENOENT\)/);
    fs.renameSync(upload('photos-elsewhere'), upload('photos'));
    await clean();
    assert.equal(isThere(row.photo_path), false);
    assert.equal(db.row('feedback', 1).photo_path, null);
});

test('a stored path that leaves the uploads folder deletes nothing and is not cleared', async () => {
    const outside = path.join(folder, 'keep.png');
    fs.writeFileSync(outside, 'not a photo of a sign off');
    signOff(1, { photo_path: '../keep.png', processed_photo_path: null });
    const lines = await clean();
    assert.equal(fs.existsSync(outside), true);
    assert.equal(db.row('feedback', 1).photo_path, '../keep.png');
    assert.match(lines.join('\n'), /1 photo could not be deleted \(outside the uploads folder\)/);
});

test('a photo in the right folder goes, in whatever form its path is stored, and no other file does', async () => {
    const forms = ['uploads/photos/a1.png', '/uploads/photos/a2.png', 'D:\\old kiosk\\backend\\uploads\\photos\\a3.png', 'D:/old kiosk/backend/uploads/photos/a4.png', `${paths.UPLOADS.replace(/\\/g, '/')}/photos/a5.png`, '../../old/uploads/photos/a6.png'];
    const outside = path.join(folder, 'keep');
    fs.mkdirSync(path.join(outside, 'uploads/photos'), { recursive: true });
    fs.writeFileSync(path.join(outside, 'uploads/photos/a7.png'), 'a file outside');
    forms.forEach((stored, n) => { fs.writeFileSync(upload(`photos/a${n + 1}.png`), 'photo'); db.add('users', { id: n + 1, name: 'Mei' }); db.add('feedback', { id: n + 1, user_id: n + 1, data_retention: 'temporary', created_at: daysAgo(30), metadata: null, photo_path: stored, processed_photo_path: null }); });
    db.add('users', { id: 7, name: 'Mei' });
    db.add('feedback', { id: 7, user_id: 7, data_retention: 'temporary', created_at: daysAgo(30), metadata: null, photo_path: path.relative(paths.UPLOADS, path.join(outside, 'uploads/photos/a7.png')), processed_photo_path: null });
    const lines = await clean();
    assert.deepEqual([fs.readdirSync(upload('photos')), forms.map((stored, n) => db.row('feedback', n + 1).photo_path)], [[], forms.map(() => null)]);
    assert.equal(fs.existsSync(path.join(outside, 'uploads/photos/a7.png')), true);
    assert.match(lines.join('\n'), /6 photos of expired sign offs cleared[\s\S]*1 photo could not be deleted \(outside the uploads folder\)\..*Feedback id 7$/);
    assert.ok(db.row('feedback', 7).photo_path);
});

test('a photo on another PC is told without asking its disk, because that can hang', async (t) => {
    signOff(1, { photo_path: null, processed_photo_path: null });
    db.add('feedback', { id: 2, user_id: 1, data_retention: 'temporary', created_at: daysAgo(30), metadata: null, photo_path: '\\\\other-pc\\share\\photos\\b.png', processed_photo_path: null });
    const asked = [], lstat = fs.promises.lstat;
    t.mock.method(fs.promises, 'lstat', (file) => { asked.push(file); return lstat(file); });
    assert.match((await clean()).join('\n'), /1 photo could not be deleted \(outside the uploads folder\)/);
    assert.ok(asked.length > 0 && asked.every((file) => file.startsWith(paths.UPLOADS)), asked.join());
});

test('a photo under a path of another form stays while another sign off shows it, and its missing file is looked for like any other', async () => {
    signOff(1, { photo_path: null, processed_photo_path: null });
    signOff(2, { data_retention: 'longterm', processed_photo_path: null });
    db.add('feedback', { id: 3, user_id: 1, data_retention: 'temporary', created_at: daysAgo(30), metadata: null, photo_path: '/uploads/photos/Mei_Lin_kiosk_2.png', processed_photo_path: null });
    db.add('feedback', { id: 4, user_id: 1, data_retention: 'temporary', created_at: daysAgo(30), metadata: null, photo_path: '/uploads/photos/deleted by hand.png', processed_photo_path: null });
    const lines = await clean();
    assert.deepEqual([isThere('photos/Mei_Lin_kiosk_2.png'), db.row('feedback', 3).photo_path, db.row('feedback', 4).photo_path], [true, '/uploads/photos/Mei_Lin_kiosk_2.png', null]);
    assert.match(lines.join('\n'), /1 photo of expired sign offs was not there any more, so only its path was cleared/);
    assert.doesNotMatch(lines.join('\n'), /could not be deleted/);
});

test('a path that is only a name is looked for in the folder of its own column', async () => {
    for (const stored of ['photos/bare.png', 'processed/bare_framed.png']) fs.writeFileSync(upload(stored), 'photo');
    db.add('users', { id: 1, name: 'Mei Lin', email_encrypted: null });
    db.add('feedback', { id: 1, user_id: 1, data_retention: 'temporary', created_at: daysAgo(30), photo_path: 'bare.png', processed_photo_path: 'bare_framed.png' });
    await clean();
    assert.deepEqual([isThere('photos/bare.png'), isThere('processed/bare_framed.png')], [false, false]);
    assert.deepEqual([db.row('feedback', 1).photo_path, db.row('feedback', 1).processed_photo_path], [null, null]);
});

test('a path that could not be cleared after its file was deleted is cleared by the next run', async () => {
    const row = signOff(1);
    db.before = (sql) => (/UPDATE feedback SET photo_path/.test(sql) ? new Error('Lock wait timeout exceeded') : null);
    const lines = await clean();
    assert.equal(isThere(row.photo_path), false);
    assert.equal(db.row('feedback', 1).photo_path, row.photo_path);
    assert.equal(db.row('feedback', 1).processed_photo_path, null, 'the other photo is still cleaned');
    assert.equal(db.row('users', 1).email_encrypted, null, 'and the email too');
    assert.match(lines.join('\n'), /1 step stopped with an error, the first one: Lock wait timeout exceeded/);
    db.before = () => null;
    await clean();
    assert.equal(db.row('feedback', 1).photo_path, null);
});

test('a path that was changed while the file was deleted is left alone', async () => {
    const row = signOff(1);
    db.before = (sql) => { if (/UPDATE feedback SET photo_path/.test(sql)) db.exec("UPDATE feedback SET photo_path = 'photos/new.png' WHERE id = 1"); };
    await clean();
    assert.equal(isThere(row.photo_path), false);
    assert.equal(db.row('feedback', 1).photo_path, 'photos/new.png');
});

test('one line says what was really deleted, and a run with nothing left to do says nothing', async () => {
    signOff(1);
    signOff(2, { processed_photo_path: null });
    signOff(3, { photo_path: null, processed_photo_path: null });
    signOff(4, { created_at: daysAgo(1) });
    assert.deepEqual((await clean()), ['🧹 Retention cleanup: 3 photos and 3 email addresses of expired sign offs cleared']);
    db.asked = [];
    assert.deepEqual((await clean()), [], 'the same old records do not count again');
    assert.deepEqual(db.asked.map(({ sql }) => sql.split(' ')[0]), ['SELECT', 'SELECT'], 'and nothing is written for them: one question for the sign offs, one for their numbers');
    assert.equal(isThere(db.row('feedback', 4).photo_path), true);

    signOff(5, { photo_path: null, processed_photo_path: null });
    assert.deepEqual((await clean()), ['🧹 Retention cleanup: 1 email address of expired sign offs cleared']);
    signOff(6, { user_id: 5, processed_photo_path: null });
    assert.deepEqual((await clean()), ['🧹 Retention cleanup: 1 photo of expired sign offs cleared']);
});

test('a stuck photo is told with the reason and the id, and no line names the visitor or the file', async () => {
    const row = signOff(12);
    makeStuck(row.photo_path);
    db.before = (sql) => (/UPDATE users/.test(sql) ? new Error('Connection lost') : null);
    const lines = await clean();
    assert.match(lines.find((line) => line.includes('could not be deleted')), /1 photo could not be deleted \(E[A-Z]+\)\. The path stays in the record and the next run tries again\. Feedback id 12$/);
    assert.doesNotMatch(printed.map((line) => line.text).join('\n'), /Mei|Lin|\.png|secret/, 'not in a debug line either');
});

test('a long list of sign offs is cut after 10 ids, and each id is there once', async () => {
    for (let id = 1; id <= 12; id++) signOff(id, { photo_path: `../${id}.png`, processed_photo_path: `../${id}.png` });
    const lines = await clean();
    assert.match(lines.find((line) => line.includes('could not be deleted')), /24 photos could not be deleted .* Feedback id 1, 2, 3, 4, 5, 6, 7, 8, 9, 10 and 2 more$/);
});

test('both servers clean at the same time: every photo and email is counted once and nothing is called stuck', async () => {
    for (const id of [1, 2, 3]) signOff(id);
    await Promise.all([retention.cleanupExpiredData(), retention.cleanupExpiredData()]);
    await db.quiet();
    const lines = shown();
    const sum = (what) => lines.reduce((total, line) => total + Number((new RegExp(`(\\d+) ${what}`).exec(line) || [0, 0])[1]), 0);
    assert.deepEqual([sum('photo'), sum('email')], [6, 3], lines.join('\n'));
    assert.doesNotMatch(lines.join('\n'), /could not|error/);
    for (const id of [1, 2, 3]) assert.deepEqual([db.row('feedback', id).photo_path, db.row('users', id).email_encrypted], [null, null]);
});

// ---- who is expired

test('a temporary sign off goes when its days have fully passed, not a moment earlier', async () => {
    signOff(1, { created_at: new Date(NOW - 7 * DAY) });
    signOff(2, { created_at: new Date(NOW - 7 * DAY + 1) });
    signOff(3, { created_at: daysAgo(-1) }); // a clock that was wrong when the visitor signed off
    await clean();
    assert.deepEqual([1, 2, 3].map((id) => isThere(`photos/Mei_Lin_kiosk_${id}.png`)), [false, true, true]);
    assert.deepEqual([1, 2, 3].map((id) => db.row('users', id).email_encrypted), [null, 'secret-2', 'secret-3']);
});

test('the days count the same whatever time zone the PC is set to', async () => {
    const before = Intl.DateTimeFormat().resolvedOptions().timeZone;
    try {
        for (const [i, zone] of ['UTC', 'Asia/Singapore', 'America/New_York'].entries()) {
            process.env.TZ = zone;
            const id = 10 + i;
            signOff(id, { created_at: new Date(NOW - 7 * DAY + 60 * 1000) });
            signOff(id + 10, { created_at: new Date(NOW - 7 * DAY - 60 * 1000) });
            await clean();
            assert.equal(isThere(`photos/Mei_Lin_kiosk_${id}.png`), true, `${zone}: one minute before its days are over`);
            assert.equal(isThere(`photos/Mei_Lin_kiosk_${id + 10}.png`), false, `${zone}: one minute after`);
        }
    } finally { process.env.TZ = before; } // taking TZ away again would leave the last zone in use
});

test('long term sign offs and unknown kinds never expire, the two old names of a temporary one do', async () => {
    const kept = ['longterm', 'indefinite', 'LongTerm', '', null, '30days'];
    const gone = ['temporary', '7days', '7day', 'Temporary'];
    [...kept, ...gone].forEach((kind, i) => signOff(i + 1, { data_retention: kind, created_at: daysAgo(4000) }));
    await clean();
    kept.forEach((kind, i) => assert.equal(isThere(`photos/Mei_Lin_kiosk_${i + 1}.png`), true, String(kind)));
    gone.forEach((kind, i) => assert.equal(isThere(`photos/Mei_Lin_kiosk_${kept.length + i + 1}.png`), false, kind));
    assert.equal(db.row('users', 1).email_encrypted, 'secret-1');
});

test('a sign off of no known kind never expires, so its photo and the email of the visitor stay', async () => {
    for (const [id, kind] of [[1, null], [3, ''], [5, 'forever']]) {
        const row = signOff(id);
        signOff(id + 1, { user_id: id, data_retention: kind, photo_path: row.photo_path, processed_photo_path: null });
        await clean();
        assert.equal(isThere(row.photo_path), true, `kind ${kind}`);
        assert.equal(db.row('users', id).email_encrypted, `secret-${id}`, `kind ${kind}`);
    }
});

test('a sign off that was switched off (is_active 0) is left alone, and does not keep the email of an expired one', async () => {
    const row = signOff(1, { is_active: 0 });
    await clean();
    assert.equal(isThere(row.photo_path), true);
    assert.equal(db.row('users', 1).email_encrypted, 'secret-1');
    const longterm = signOff(2, { user_id: 2, is_active: 0, data_retention: 'longterm' });
    signOff(3, { user_id: 2 });
    await clean();
    assert.equal(isThere(longterm.photo_path), true);
    assert.equal(db.row('users', 2).email_encrypted, null);
});

test('a sign off without a usable date never expires by itself, and one line says so', async () => {
    signOff(1, { created_at: null });
    signOff(2, { created_at: 'not a date' });
    signOff(3);
    const lines = await clean();
    assert.deepEqual([1, 2, 3].map((id) => isThere(`photos/Mei_Lin_kiosk_${id}.png`)), [true, true, false]);
    assert.deepEqual([1, 2].map((id) => db.row('users', id).email_encrypted), ['secret-1', 'secret-2']);
    assert.deepEqual(lines.filter((line) => line.includes('date')), ['⚠️ Retention cleanup: 2 temporary sign offs have no date, so nobody knows when they expire and they are never cleaned. Feedback id 1, 2']);
});

// ---- the number of days

test('the number of days of the Parameters page counts, and a changed one is used by the next run', async () => {
    keepDays(30);
    signOff(1, { created_at: daysAgo(29) });
    signOff(2, { created_at: daysAgo(30) });
    await clean();
    assert.deepEqual([isThere('photos/Mei_Lin_kiosk_1.png'), isThere('photos/Mei_Lin_kiosk_2.png')], [true, false]);
    keepDays(14);
    await clean();
    assert.equal(isThere('photos/Mei_Lin_kiosk_1.png'), false);
});

test('a number of days that was typed into the file by hand never means "at once"', async () => {
    const age = { 0.4: 1, 0.6: 1, 1: 1, 2.4: 2 };
    let id = 0;
    for (const [typed, days] of Object.entries(age)) {
        keepDays(Number.isNaN(Number(typed)) ? typed : Number(typed));
        const [young, old] = [++id, ++id];
        signOff(young, { created_at: new Date(NOW - days * DAY + 1) });
        signOff(old, { created_at: new Date(NOW - days * DAY) });
        await clean();
        assert.deepEqual([isThere(`photos/Mei_Lin_kiosk_${young}.png`), isThere(`photos/Mei_Lin_kiosk_${old}.png`)], [true, false], `${typed} means ${days} days`);
    }
});

test('no settings file yet, or no number in it: the built in days of the settings store, which the kiosk tells the visitor', async () => {
    const { readParametersConfig } = require('../../backend/features/parameters/store');
    let id = 0;
    for (const content of [null, '{}', '{"contentSettings": {}}']) {
        newServer();
        if (content === null) fs.rmSync(settingsFile);
        else fs.writeFileSync(settingsFile, content);
        const days = readParametersConfig().contentSettings.temporaryRetentionDays;
        const [young, old] = [++id, ++id];
        signOff(young, { created_at: daysAgo(days - 1) });
        signOff(old, { created_at: daysAgo(days) });
        await clean();
        assert.deepEqual([isThere(`photos/Mei_Lin_kiosk_${young}.png`), isThere(`photos/Mei_Lin_kiosk_${old}.png`)], [true, false], `${content}: ${days} days`);
    }
});

test('days that are no number clean nothing, also after a restart: the visitor was promised a number that is not known now', async () => {
    let id = 0;
    for (const restarted of [false, true]) {
        for (const typed of [0, -3, 'soon', 'thirty', '', null, true, false, [1], {}]) {
            keepDays(30);
            await clean();
            keepDays(typed);
            if (restarted) newServer();
            signOff(++id, { created_at: daysAgo(400) });
            await clean();
            assert.equal(isThere(`photos/Mei_Lin_kiosk_${id}.png`), true, JSON.stringify(typed));
        }
        // the group with the number in it is no group
        fs.writeFileSync(settingsFile, '{"contentSettings": "off"}');
        await clean();
        assert.equal(isThere(`photos/Mei_Lin_kiosk_${id}.png`), true);
        // a wrong switch elsewhere does not stop the clean up
        fs.writeFileSync(settingsFile, '{"contentSettings": {"temporaryRetentionDays": 30}, "featureFlags": {"photoUploadEnabled": "true"}}');
        await clean();
        assert.equal(isThere(`photos/Mei_Lin_kiosk_${id}.png`), false);
    }
});

// the lines of the clean up. The reader of the settings files says once in a line of its own what is wrong with the file
const cleanLines = async () => (await clean()).filter((line) => !line.startsWith('⚠️ parametersConfig.json '));
const SKIPPED = '⚠️ Retention cleanup: nothing was cleaned, because the number of days could not be read from the kiosk settings file (parametersConfig.json). The next run tries again.';

test('while the settings file cannot be read nothing is cleaned: the promised days are not known', async () => {
    keepDays(30);
    signOff(1, { created_at: daysAgo(20) });
    const good = fs.readFileSync(settingsFile);
    assert.deepEqual(await clean(), [], 'its 30 days are not over');
    for (const broken of ['', '{"contentSettings": {"temporaryRetent', 'null', '[]', '30']) {
        fs.writeFileSync(settingsFile, broken);
        const lines = await cleanLines();
        assert.equal(isThere('photos/Mei_Lin_kiosk_1.png'), true, `its 30 days are not over: ${broken}`);
        assert.equal(db.row('users', 1).email_encrypted, 'secret-1');
        assert.deepEqual(lines, [SKIPPED], 'one line and nothing else');
    }
    // removed while the server runs: the promised days are not known either, and the kiosk is not a new one
    fs.rmSync(settingsFile);
    assert.deepEqual(await cleanLines(), [SKIPPED]);
    assert.equal(isThere('photos/Mei_Lin_kiosk_1.png'), true);
    fs.writeFileSync(settingsFile, '30');
    fs.rmSync(settingsFile);
    fs.mkdirSync(settingsFile); // a file that is there but does not open
    await clean();
    assert.equal(isThere('photos/Mei_Lin_kiosk_1.png'), true);
    fs.rmdirSync(settingsFile);
    fs.writeFileSync(settingsFile, good);
    keepDays(10);
    await clean();
    assert.equal(isThere('photos/Mei_Lin_kiosk_1.png'), false);
});

test('a settings file that another program holds for a moment skips that run, and the next one goes by the promised days', async (t) => {
    keepDays(30);
    signOff(1, { created_at: daysAgo(20) }); // over with the built in 7 days, not over with the promised 30
    signOff(2, { created_at: daysAgo(31) });
    const readFileSync = fs.readFileSync;
    let reads = 0;
    let held = () => true;
    t.mock.method(fs, 'readFileSync', (file, ...rest) => {
        if (path.resolve(String(file)) === path.resolve(settingsFile) && held(++reads)) throw Object.assign(new Error(`${code}: resource busy or locked, open '${file}'`), { code });
        return readFileSync(file, ...rest);
    });
    let code;
    for (code of ['EBUSY', 'EPERM', 'EACCES']) {
        assert.deepEqual(await cleanLines(), [SKIPPED], code);
        assert.deepEqual([1, 2].map((id) => isThere(`photos/Mei_Lin_kiosk_${id}.png`)), [true, true]);
        assert.deepEqual([1, 2].map((id) => db.row('users', id).email_encrypted), ['secret-1', 'secret-2']);
    }
    // held only a moment later: whatever is read after the first time must not bring the built in days back
    held = (read) => read > 1;
    reads = 0;
    await clean();
    assert.deepEqual([1, 2].map((id) => isThere(`photos/Mei_Lin_kiosk_${id}.png`)), [true, false]);
});

// ---- more than one sign off

test('the email stays while the visitor has another sign off that may still keep it', async () => {
    const others = { longterm: daysAgo(400), indefinite: daysAgo(400), temporary: daysAgo(2) };
    let user = 0;
    for (const [kind, created] of Object.entries(others)) {
        user++;
        signOff(user * 10, { user_id: user });
        signOff(user * 10 + 1, { user_id: user, data_retention: kind, created_at: created });
        await clean();
        assert.equal(isThere(`photos/Mei_Lin_kiosk_${user * 10}.png`), false, 'the photo of the expired one goes');
        assert.equal(isThere(`photos/Mei_Lin_kiosk_${user * 10 + 1}.png`), true);
        assert.equal(db.row('users', user).email_encrypted, `secret-${user}`, `an old temporary one next to a ${kind} one`);
    }
});

test('the email goes when all sign offs of the visitor are expired, and other visitors keep theirs', async () => {
    signOff(1, { user_id: 1 });
    signOff(2, { user_id: 1, created_at: daysAgo(9) });
    signOff(3, { data_retention: 'longterm' });
    const lines = await clean();
    assert.equal(db.row('users', 1).email_encrypted, null);
    assert.equal(db.row('users', 3).email_encrypted, 'secret-3');
    assert.deepEqual(lines, ['🧹 Retention cleanup: 4 photos and 1 email address of expired sign offs cleared']);
});

test('a photo that another sign off still shows is not deleted, and goes when that one is expired too', async () => {
    // the same form sent twice: the second time with long term, or a moment later
    for (const [id, second] of [[1, { data_retention: 'longterm' }], [3, { created_at: daysAgo(2) }]]) {
        const row = signOff(id);
        signOff(id + 1, { photo_path: row.photo_path, processed_photo_path: row.processed_photo_path, ...second });
        await clean();
        assert.deepEqual([isThere(row.photo_path), isThere(row.processed_photo_path)], [true, true]);
        assert.equal(db.row('feedback', id).photo_path, row.photo_path, 'the file is still there, so the path is too');
        db.exec(`UPDATE feedback SET data_retention = 'temporary', created_at = ${daysAgo(8).getTime()} WHERE id = ${id + 1}`);
        await clean();
        assert.deepEqual([isThere(row.photo_path), isThere(row.processed_photo_path)], [false, false]);
        for (const each of [id, id + 1]) assert.deepEqual([db.row('feedback', each).photo_path, db.row('feedback', each).processed_photo_path], [null, null]);
    }
});

test('one other sign off that is not expired is enough to keep a photo, also when it stores the photo in another way', async () => {
    const row = signOff(1);
    signOff(2, { photo_path: row.photo_path, processed_photo_path: null }); // expired too
    const other = signOff(3, { photo_path: null, processed_photo_path: null, data_retention: 'longterm' });
    for (const stored of [row.photo_path, path.basename(row.photo_path), `uploads/${row.photo_path}`]) {
        for (const column of ['photo_path', 'processed_photo_path']) {
            db.exec(`UPDATE feedback SET photo_path = NULL, processed_photo_path = NULL WHERE id = ${other.id}`);
            db.exec(`UPDATE feedback SET ${column} = '${stored}' WHERE id = ${other.id}`);
            await clean();
            assert.equal(isThere(row.photo_path), true, `${stored} in ${column}`);
        }
    }
});

test('a photo that cannot be looked at first is still not deleted when another sign off shows it', async (t) => {
    const row = signOff(1);
    signOff(2, { photo_path: row.photo_path, processed_photo_path: null, data_retention: 'longterm' });
    t.mock.method(fs.promises, 'lstat', () => Promise.reject(Object.assign(new Error('not permitted'), { code: 'EPERM' })));
    await clean();
    assert.deepEqual([isThere(row.photo_path), isThere(row.processed_photo_path)], [true, false]);
});

test('when the database cannot say whether another sign off shows the photo, the photo stays', async () => {
    const row = signOff(1);
    db.before = (sql) => (/id <> \?/.test(sql) ? new Error('Connection lost') : null);
    await clean();
    assert.deepEqual([isThere(row.photo_path), isThere(row.processed_photo_path)], [true, true]);
    assert.equal(db.row('feedback', 1).photo_path, row.photo_path);
});

// ---- a photo folder that may not be the right one

// The folder was moved away, and the start of a server made a new empty one
function moveAway(name = 'photos') {
    fs.renameSync(upload(name), upload(`${name}-elsewhere`));
    fs.mkdirSync(upload(name));
}
const copyBack = (from, to, name = 'photos') => { for (let id = from; id <= to; id++) fs.copyFileSync(upload(`${name}-elsewhere/Mei_Lin_kiosk_${id}.png`), upload(`${name}/Mei_Lin_kiosk_${id}.png`)); };
const onlyPhoto = (id, more) => signOff(id, { processed_photo_path: null, ...more });
const pathsLeft = (ids) => ids.filter((id) => db.row('feedback', id).photo_path !== null).length;
const eight = [1, 2, 3, 4, 5, 6, 7, 8];
const ofFolder = (lines) => lines.filter((line) => /uploads\/photos/.test(line));

test('a photo folder that came back empty: every path stays, the log names the folder once, and the photos go when they are back', async () => {
    for (const id of eight) onlyPhoto(id);
    signOff(9, { photo_path: null }); // the other folder is the right one
    moveAway();
    const lines = await clean();
    assert.equal(pathsLeft(eight), 8);
    assert.equal(db.row('feedback', 9).processed_photo_path, null);
    assert.deepEqual(lines.filter((line) => /cleared/.test(line)), ['🧹 Retention cleanup: 1 photo and 9 email addresses of expired sign offs cleared'], 'nothing is called cleared that still lies somewhere');
    assert.equal(ofFolder(lines).length, 1, lines.join('\n'));
    assert.match(ofFolder(lines)[0], /^⚠️ Retention cleanup: 8 photos are not in the folder uploads\/photos\. This folder was made new on .*, after photos had been saved, .*Copy the photos of the right folder into this one, then check again\. /);
    assert.doesNotMatch(lines.join('\n'), /Mei|could not be deleted/);
    // the same again and again, so it is told once. One more is told
    for (let run = 0; run < 3; run++) assert.deepEqual(await clean(), []);
    onlyPhoto(10);
    fs.unlinkSync(upload('photos/Mei_Lin_kiosk_10.png'));
    assert.match(ofFolder(await clean())[0], /9 photos are not in the folder/);
    copyBack(1, 8);
    assert.deepEqual(await clean(), ['🧹 Retention cleanup: 8 photos of expired sign offs cleared']);
    assert.deepEqual(eight.filter((id) => isThere(`photos/Mei_Lin_kiosk_${id}.png`)), []);
    assert.equal(pathsLeft(eight), 0);
    // it came back empty once more: that is news again
    for (const id of [21, 22, 23, 24, 25, 26, 27, 28]) onlyPhoto(id); // 9 with number 10, the same number as before
    fs.rmSync(upload('photos-elsewhere'), { recursive: true });
    moveAway();
    assert.equal(ofFolder(await clean()).length, 1);
});

test('photos that somebody deleted by hand on a healthy kiosk: their paths are cleared, and nobody is told that they were deleted now', async () => {
    // 40 expired photos that go in this run and 8 that are missing: the folder is judged before the run takes the 40 away
    for (let id = 1; id <= 48; id++) onlyPhoto(id);
    for (const id of eight) fs.unlinkSync(upload(`photos/Mei_Lin_kiosk_${id}.png`));
    const lines = await clean();
    assert.deepEqual(lines, [
        '🧹 Retention cleanup: 40 photos and 48 email addresses of expired sign offs cleared',
        '🧹 Retention cleanup: 8 photos of expired sign offs were not there any more, so only their paths were cleared'
    ]);
    assert.equal(pathsLeft(Array.from({ length: 48 }, (_, i) => i + 1)), 0);
    assert.equal(db.asked.filter(({ sql }) => /AS path/.test(sql)).length, 1, 'the folder is asked about once and not for each photo');
    // a new kiosk with a few photos is never held up
    for (const id of [101, 102, 103, 104, 105]) { onlyPhoto(id); fs.unlinkSync(upload(`photos/Mei_Lin_kiosk_${id}.png`)); }
    assert.match((await clean())[1], /^🧹 Retention cleanup: 5 photos of expired sign offs were not there any more/);
    onlyPhoto(106);
    fs.unlinkSync(upload('photos/Mei_Lin_kiosk_106.png'));
    assert.match((await clean())[1], /^🧹 Retention cleanup: 1 photo of expired sign offs was not there any more, so only its path was cleared$/);
});

test('nobody can say whether the folder is the right one: the paths of missing photos stay, the photos that are there still go', async (t) => {
    onlyPhoto(1);
    onlyPhoto(2);
    fs.unlinkSync(upload('photos/Mei_Lin_kiosk_1.png'));
    db.before = (sql) => (/AS path/.test(sql) ? new Error('Connection lost') : null);
    assert.match((await clean()).join('\n'), /1 step stopped with an error, the first one: Connection lost/);
    assert.deepEqual([pathsLeft([1]), pathsLeft([2]), isThere('photos/Mei_Lin_kiosk_2.png')], [1, 0, false]);
    db.before = () => null;
    const readdir = fs.promises.readdir;
    t.mock.method(fs.promises, 'readdir', (dir, ...more) => (String(dir) === upload('photos') ? Promise.reject(Object.assign(new Error('no'), { code: 'EPERM' })) : readdir.call(fs.promises, dir, ...more)));
    assert.match((await clean()).join('\n'), /1 photo could not be deleted \(EPERM\)\. The path stays in the record and the next run tries again\. Feedback id 1/);
    assert.equal(pathsLeft([1]), 1);
    t.mock.restoreAll();
});

test('photos that are being copied back: a path waits one more run, and a photo that comes in the middle of a run stays for the next one', async () => {
    for (const id of eight) onlyPhoto(id);
    moveAway();
    await clean();
    copyBack(1, 5); // now most of them are there, and the copy still goes on
    await clean();
    assert.deepEqual([pathsLeft([1, 2, 3, 4, 5]), pathsLeft([6, 7, 8])], [0, 3]);
    copyBack(6, 7);
    await clean();
    assert.deepEqual([pathsLeft(eight), isThere('photos/Mei_Lin_kiosk_6.png')], [0, false], 'the last one was really gone');

    onlyPhoto(11);
    const file = upload('photos/Mei_Lin_kiosk_11.png');
    fs.unlinkSync(file);
    db.before = (sql) => { if (/AS path/.test(sql)) fs.writeFileSync(file, 'photo'); };
    await clean();
    assert.deepEqual([pathsLeft([11]), fs.existsSync(file)], [1, true], 'nobody asked yet whether another sign off shows it');
    db.before = () => null;
    await clean();
    assert.deepEqual([pathsLeft([11]), fs.existsSync(file)], [0, false]);
});

test('the folder is swapped in the middle of a run: what this run did not delete itself keeps its path', async () => {
    for (const id of eight) onlyPhoto(id);
    let asked = 0;
    db.before = (sql) => { if (/id <> \?/.test(sql) && ++asked === 3) moveAway(); };
    await clean();
    assert.deepEqual([pathsLeft([1, 2]), pathsLeft([3, 4, 5, 6, 7, 8])], [0, 6]);
    assert.equal(fs.readdirSync(upload('photos-elsewhere')).length, 6);
});

test('two expired sign offs that show the same photo: one photo is counted, and both paths go in the same run', async () => {
    const row = onlyPhoto(1);
    onlyPhoto(2, { photo_path: row.photo_path.toUpperCase().replace('PHOTOS/', 'photos/') });
    onlyPhoto(3, { photo_path: path.basename(row.photo_path) });
    if (process.platform !== 'win32') fs.rmSync(upload(db.row('feedback', 2).photo_path), { force: true }); // capitals name another file there
    const lines = await clean();
    assert.match(lines[0], /: 1 photo and 3 email addresses/);
    if (process.platform === 'win32') assert.equal(lines.length, 1, 'nobody is told that a photo was missing');
    assert.equal(pathsLeft(process.platform === 'win32' ? [1, 2, 3] : [1, 3]), 0);
});

test('photos that this server deleted itself are not taken for a lost folder when their paths could not be cleared', async () => {
    for (const id of eight) onlyPhoto(id);
    db.before = (sql) => (/UPDATE feedback SET photo_path/.test(sql) ? new Error('The table is read only') : null);
    await clean();
    assert.deepEqual([pathsLeft(eight), fs.readdirSync(upload('photos')).length], [8, 0]);
    db.before = () => null;
    assert.deepEqual(ofFolder(await clean()), []);
    assert.equal(pathsLeft(eight), 0);
    // one that was only missing is asked about again
    onlyPhoto(11);
    fs.unlinkSync(upload('photos/Mei_Lin_kiosk_11.png'));
    db.before = (sql) => (/UPDATE feedback SET photo_path/.test(sql) ? new Error('The table is read only') : null);
    await clean();
    db.before = () => null;
    for (let id = 12; id <= 17; id++) onlyPhoto(id);
    moveAway();
    await clean();
    assert.equal(pathsLeft([11, 12, 13, 14, 15, 16, 17]), 7);
});

// ---- photos the earlier version left behind

test('a photo whose path was cleared by the earlier version, although it could not be deleted, is deleted now', async () => {
    const left = ['photos/Mei_Lin_kiosk_2026-11-01T02-03-04-005Z.png', 'processed/Mei_Lin_kiosk_forest_processed_2026-11-01T02-03-05-005Z.png'];
    for (const stored of left) fs.writeFileSync(upload(stored), 'photo');
    const metadata = JSON.stringify({ photoId: path.basename(left[0]), processedPhotoId: path.basename(left[1]) });
    signOff(1, { photo_path: null, processed_photo_path: null, metadata });
    const lines = await clean();
    assert.deepEqual(left.map(isThere), [false, false]);
    assert.deepEqual(lines, ['🧹 Retention cleanup: 2 photos and 1 email address of expired sign offs cleared']);
    assert.deepEqual((await clean()), [], 'nothing is left to do or to tell after it');
});

test('a photo that is only named in the metadata stays when the sign off is not expired or another one shows it', async () => {
    const stored = 'photos/Tan_kiosk_2026-11-01T02-03-04-005Z.png';
    fs.writeFileSync(upload(stored), 'photo');
    const metadata = JSON.stringify({ photoId: path.basename(stored) });
    signOff(1, { photo_path: null, processed_photo_path: null, metadata, created_at: daysAgo(1) });
    signOff(2, { photo_path: null, processed_photo_path: null, metadata, data_retention: 'longterm' });
    await clean();
    assert.equal(isThere(stored), true);
    // an expired one names it too, but the photo is the one of somebody's long term sign off
    signOff(3, { photo_path: null, processed_photo_path: null, metadata });
    signOff(4, { photo_path: stored, processed_photo_path: null, data_retention: 'longterm' });
    await clean();
    assert.equal(isThere(stored), true);
});

test('metadata that cannot be read, or that names something else than a plain file, deletes nothing', async () => {
    const others = [path.join(paths.UPLOADS, 'keep.png'), upload('lost-found/umbrella_1.png')];
    fs.mkdirSync(upload('lost-found'));
    for (const file of others) fs.writeFileSync(file, 'stays');
    const odd = ['{"photoId": "Mei', 'null', '[]', '"text"', ...['../keep.png', 'lost-found/umbrella_1.png', { a: 1 }, ''].map((photoId) => JSON.stringify({ photoId }))];
    odd.forEach((metadata, i) => signOff(i + 1, { photo_path: null, processed_photo_path: null, metadata }));
    const lines = await clean();
    assert.deepEqual(others.map((file) => fs.existsSync(file)), [true, true]);
    assert.deepEqual(lines, [`🧹 Retention cleanup: ${odd.length} email addresses of expired sign offs cleared`], 'and it is no reason for a warning');
});

// ---- when the database fails

test('a database that cannot list the sign offs changes nothing and does not stop the server', async () => {
    const row = signOff(1);
    db.before = () => new Error('connect ECONNREFUSED 127.0.0.1:3306');
    const lines = await clean();
    assert.equal(isThere(row.photo_path), true);
    assert.match(lines.join('\n'), /connect ECONNREFUSED/);
    const all = db.all;
    db.all = () => { throw new Error('Pool is closed.'); };
    try { assert.match((await clean()).join('\n'), /Pool is closed/); } finally { db.all = all; }
});

test('an error at one step leaves the others alone: whatever step fails first, the next run finishes everything', async () => {
    signOff(100);
    await clean();
    const steps = db.asked.length;
    assert.ok(steps >= 5, `a clean run asks ${steps} questions`);
    for (let broken = 1; broken <= steps; broken++) {
        db.clear();
        const row = signOff(1);
        signOff(2);
        let asked = 0;
        db.before = () => (++asked === broken ? new Error('Lost connection') : null);
        await clean();
        for (const [column, stored] of [['photo_path', row.photo_path], ['processed_photo_path', row.processed_photo_path]]) {
            if (isThere(stored)) assert.equal(db.row('feedback', 1)[column], stored, `question ${broken}: a file that is there has its path`);
        }
        if (broken > 1) assert.equal(isThere(db.row('feedback', 2).photo_path || 'photos/Mei_Lin_kiosk_2.png'), false, `question ${broken}: the next visitor is cleaned all the same`);
        db.before = () => null;
        await clean();
        assert.deepEqual([isThere(row.photo_path), isThere(row.processed_photo_path)], [false, false], `question ${broken}`);
        const after = db.row('feedback', 1);
        assert.deepEqual([after.photo_path, after.processed_photo_path, db.row('users', 1).email_encrypted], [null, null, null], `question ${broken}`);
    }
});

// ---- the audit log

// the audit clean up answers nobody, so this waits until it asks nothing more
async function cleanAudit() {
    printed.length = 0;
    retention.cleanupAuditLogs();
    await db.quiet();
    return shown();
}

test('audit lines older than one year go, newer ones stay', async () => {
    [400, 366, 364, 0].forEach((days, i) => db.add('audit_logs', { id: i + 1, created_at: daysAgo(days) }));
    assert.deepEqual(await cleanAudit(), ['✅ Successfully deleted 2 audit log entries']);
    assert.deepEqual([1, 2, 3, 4].map((id) => db.row('audit_logs', id).id), [undefined, undefined, 3, 4]);
    db.asked = [];
    assert.deepEqual(await cleanAudit(), []);
    assert.deepEqual(db.asked.map((question) => question.sql.slice(0, 6)), ['SELECT'], 'with nothing old there is no delete');
});

test('an error while the old audit lines are counted or deleted leaves them all and is told', async (t) => {
    db.add('audit_logs', { id: 1, created_at: daysAgo(400) });
    for (const [broken, line] of [[/SELECT COUNT/, '❌ Error counting audit logs: Lost connection'], [/DELETE/, '❌ Error deleting audit logs: Lost connection']]) {
        db.before = (sql) => (broken.test(sql) ? new Error('Lost connection') : null);
        assert.deepEqual(await cleanAudit(), [line]);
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
    require('../../backend/core/clockCheck').reset();
    t.mock.method(os, 'uptime', () => Date.now() / 1000); // the PC counts on with the clock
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
    const end = performance.now() + 5000; // a real clock: the timers are made up here, the disk is not
    while (isThere(row.photo_path) && performance.now() < end) await new Promise((resolve) => setImmediate(resolve));
    assert.equal(isThere(row.photo_path), false);
    t.mock.timers.tick(1999);
    await db.quiet();
    assert.equal(db.asked.some(({ sql }) => sql.includes('audit_logs')), false);
    t.mock.timers.tick(1);
    await db.quiet();
    assert.equal(db.asked.some(({ sql }) => sql.includes('audit_logs')), true);
});
// <Jun Kai end>
