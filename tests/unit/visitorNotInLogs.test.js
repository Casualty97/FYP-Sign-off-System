// Owner: Role 3, Jun Kai.
// Unit tests for what the real routes print and keep about a visitor: a made up visitor goes through every route that can log
// one while files, mail and the database fail, and no line may hold the name, the address or the photo. The three delete
// routes also say when a photo stays. Everything lies in a temporary folder. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const util = require('util');
const { create, request, settle } = require('./helpers/kioskRoutes');

const printed = []; // debug lines too: LOG_LEVEL=debug shows them
for (const name of ['debug', 'log', 'info', 'warn', 'error']) console[name] = (...parts) => { printed.push(util.format(...parts)); };

const NAME = 'Zebraquokka Tan';
const EMAIL = 'Zebraquokka.TAN@gmail.con.sg,'; // two usual typing mistakes that the form takes
const RAW = 'photos/Zebraquokka_Tan_mobile_2026-11-24T12-25-54-178Z_f57285e4b7ee1bc8.png';
const DONE = 'processed/Zebraquokka_Tan_mobile_nature_processed_2026-11-24T12-25-55-178Z_f57285e4b7ee1bc9.png';
const PNG = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a00000000', 'hex').toString('base64')}`;
const down = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:1'), { code: 'ECONNREFUSED' });

// the feedback table: enough for the routes that delete from it
const table = new Map();
let fails = null; // the statements that get an error
let listed = []; // what every list of sign offs, visitors and VIPs shows
const audits = [];
const has = (value, list) => list.flat().some((other) => String(other).toLowerCase() === String(value).toLowerCase());
function answer(sql, params) {
    const s = sql.trim();
    if (/^INSERT INTO audit_logs/.test(s)) audits.push(params.slice(0, 4).join());
    if (fails && fails.test(s)) return (fails.went && table.clear()) || fails.rows || fails.error || down();
    if (/FROM admin_users/i.test(s)) return [{ id: 1, role: 'system_admin', is_active: 1, password_hash: HASH }];
    if (/^SELECT\s+f\.id,\s+f\.user_id,\s+f\.photo_path/.test(s)) return [...table.values()].filter((row) => /created_at <|AND f.created_at/.test(s) || has(row.id, params));
    if (/^SELECT id, (user_id|created_at, is_active, comment) FROM feedback WHERE/.test(s)) return [...table.values()].filter((row) => has(row.id, params));
    if (/^DELETE FROM feedback WHERE id IN/.test(s)) return { affectedRows: params.flat().filter((id) => table.delete(id)).length };
    if (listed.length && /information_schema\.tables/i.test(s)) return [{ name: 'it is there' }];
    if (listed.length && /^SELECT[^]* FROM (feedback f\b|users\b|vip_management)/.test(s)) return listed;
    const asked = s.match(/^SELECT (\w+) AS path, id, created_at FROM feedback WHERE id > /);
    if (asked) return [...table.values()].filter((row) => row.id > params[0] && row[asked[1]]).sort((a, b) => a.id - b.id).map((row) => ({ id: row.id, path: row[asked[1]] }));
    return undefined;
}

const kiosk = create({ answer });
const paths = require('../../backend/core/paths');
paths.DATA = path.join(kiosk.folder, 'data');
const log = require('../../backend/core/log');
const auth = require('../../backend/core/auth');
const db = require('../../backend/core/db');
const { tryAgain } = require('../../backend/features/archive/photoDelete');
kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
auth.loginUser = (username, password, done) => done(null, { id: 1, username, role: 'system_admin' });
const events = log.captureEvents('test', { dir: path.join(kiosk.folder, 'logs') });
test.after(async () => { await settle(); events.stop(); kiosk.remove(); });

const kept = () => fs.readFileSync(events.file, { encoding: 'utf8', flag: 'a+' }).split('\n').filter(Boolean).map((line) => JSON.parse(line).message);
const upload = (stored) => path.join(kiosk.uploads, stored);
const query = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
const notes = () => fs.readdirSync(path.join(paths.DATA, 'photos-to-delete'));
const later = async (t, work) => { // eleven minutes on: a younger note can belong to a delete that is still running
    const clock = t.mock.method(Date, 'now', () => performance.timeOrigin + performance.now() + 11 * 60 * 1000);
    try { return await work(); } finally { clock.mock.restore(); }
};
const HASH = require('bcrypt').hashSync('made up', 4);
const ADMIN = { user: { id: 1, username: 'admin7', role: 'system_admin' } };
// what was printed and kept since the last call; none of it may show the visitor
function lines() {
    const all = printed.splice(0);
    for (const line of [...all, ...kept(), ...audits]) assert.doesNotMatch(line, /quokka/i);
    return all.join('\n');
}

test.beforeEach(() => {
    fails = null;
    listed = [];
    table.clear();
    for (const name of ['photos', 'processed']) {
        fs.rmSync(upload(name), { recursive: true, force: true });
        fs.mkdirSync(upload(name), { recursive: true });
    }
});

test('a sign off with failing files, mail and database statements leaves no line with the visitor', async (t) => {
    const session = {};
    const ask = (url, body) => request(kiosk, 'POST', `/api/feedback/${url}`, { session, body, ip: '10.1.2.3', waitMs: 8000 });
    const photo = { photo: PNG, userName: NAME, device: 'mobile', theme: 'nature' };
    const raw = await ask('save-photo', photo);
    const done = await ask('save-processed-photo', photo);
    assert.deepEqual([raw.status, done.status], [200, 200], raw.text + done.text);
    assert.match(raw.body.photoId, /^Zebraquokka_Tan_mobile_/);
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const signOff = {
        device: 'mobile', theme: 'nature',
        userData: { name: NAME, email: EMAIL, pledge: preset.text, pledgeTopic: preset.topic, photoId: raw.body.photoId, processedPhotoId: done.body.processedPhotoId, answers: { 1: '5' }, retention: 'longterm' }
    };
    lines();
    kiosk.mails.push = (mail) => { // what a mail server answers names the address, and nodemailer adds the attachment
        throw Object.assign(new Error(`550 5.1.1 <${mail.to}>: user unknown`), { rejected: [mail.to], path: upload(`photos/${raw.body.photoId}`) });
    };
    const sent = await ask('submit-feedback', signOff);
    assert.equal(sent.status, 200, sent.text);
    await settle(200);
    assert.match(lines(), /550 5\.1\.1 <<email>,>: user unknown/, 'the mail failed and was told');

    listed = [{ id: 3, name: NAME, email_encrypted: auth.encryptEmail(EMAIL), visit_count: 2, photo_path: `photos/${raw.body.photoId}`, created_at: new Date() }];
    await ask('submit-feedback', signOff);
    const { body } = await ask('visitor-passport', { email: EMAIL });
    assert.ok(body.passport, 'the visitor is found again');
    await settle(200);
    assert.match(lines(), /Updated user 3, visit count: 3/);

    for (const statement of [/FROM users/, /^INSERT INTO users/, /^INSERT INTO feedback \(/, /^INSERT INTO feedback_answers/, /^UPDATE/, /./]) {
        fails = statement;
        await ask('submit-feedback', signOff);
        await settle(200);
        lines();
    }
    fails = null;
    for (const name of ['photos', 'processed', 'lost-found']) { // a file in the place of the folder: every write fails
        fs.rmSync(upload(name), { recursive: true, force: true });
        fs.writeFileSync(upload(name), '');
    }
    assert.equal((await ask('save-photo', photo)).status, 500);
    assert.equal((await ask('save-processed-photo', photo)).status, 500);
    // the folder goes away after it was made: now the write fails, and its error names the file with the visitor's name
    const make = t.mock.method(fs, 'mkdirSync', () => {});
    assert.equal((await ask('save-photo', photo)).status, 500);
    assert.equal((await ask('save-processed-photo', photo)).status, 500);
    make.mock.restore();
    await ask('submit-feedback', signOff);
    await ask('lost-found', { name: NAME, email: EMAIL, itemDescription: 'keys', photo: PNG });
    await ask('visitor-passport', { email: EMAIL });
    await settle(200);
    const told = lines();
    assert.match(told, /Error saving photo: Error: E[A-Z]+: .*open '.*photo-of-a-visitor'/);
    assert.match(told, /Error saving processed photo: Error: E[A-Z]+: .*open '.*photo-of-a-visitor'/);
    for (const name of ['photos', 'processed', 'lost-found']) fs.rmSync(upload(name));
});

test('an admin who sends, looks up or removes something of a visitor leaves no line with the visitor', async () => {
    const ask = (method, url, body) => request(kiosk, method, url, { session: structuredClone(ADMIN), body, waitMs: 8000 });
    listed = [
        { id: 7, name: NAME, email_encrypted: auth.encryptEmail(EMAIL), photo_path: RAW, processed_photo_path: DONE, comment: '', data_retention: 'longterm', created_at: new Date(), date: new Date() },
        { id: 8, name: NAME, email_encrypted: 'cannot be read', created_at: new Date(), date: new Date() }
    ];
    for (const stored of [RAW, DONE]) fs.writeFileSync(upload(stored), 'photo');
    for (fails of [null, /./]) {
        await ask('POST', '/api/feedback/send-email', { email: EMAIL, userName: NAME, photoPath: `photos/${NAME}.png` });
        await ask('POST', '/api/feedback/test-email', { email: EMAIL });
        await ask('POST', '/api/feedback/feedback/7/retry-email', {});
        for (const url of ['feedback', 'archive', 'vips', 'users']) await ask('GET', `/api/admin/${url}?search=${encodeURIComponent(EMAIL)}`);
        for (const url of ['download-excel', 'download-archive-excel', 'download-photos']) await ask('POST', `/api/admin/${url}`, { password: 'made up' });
        await ask('POST', '/api/admin/decrypt-email', { feedbackId: 8, password: 'made up' });
        await ask('POST', '/api/admin/vips', { name: NAME });
        await ask('DELETE', `/api/admin/vips/${encodeURIComponent(NAME)}`);
        await settle(200);
    }
    const said = lines();
    for (const line of [/Decrypted email of feedback 7/, /Failed to decrypt email of feedback 8/, /Decrypted email of archived feedback 7/, /Image file found \(\.png\)/, /VIP deleted/, /550 5\.1\.1/, /ECONNREFUSED/]) assert.match(said, line);
    assert.equal(kept().filter((line) => line.includes('Failed to decrypt email of feedback 8')).length, 2, 'one for each of the two lists');
});

const ROUTES = {
    'one sign off': () => ['DELETE', '/api/admin/feedback/7', { password: 'made up' }],
    'the chosen archived ones': () => ['POST', '/api/admin/archive/delete-selected', { feedbackIds: [7, 8], password: 'made up' }],
    'the archived ones before a day': () => ['POST', '/api/admin/archive/delete-by-date', { beforeDate: '2026-12-01', password: 'made up' }]
};
for (const [what, route] of Object.entries(ROUTES)) {
    const send = () => {
        const [method, url, body] = route();
        return request(kiosk, method, url, { session: structuredClone(ADMIN), body, waitMs: 8000 });
    };
    const signOff = () => {
        table.set(7, { id: 7, user_id: 3, photo_path: RAW, processed_photo_path: DONE, name: NAME, is_active: 1, created_at: new Date('2026-11-24') });
        for (const stored of [RAW, DONE]) fs.writeFileSync(upload(stored), 'photo');
    };
    const sendStuck = async () => {
        signOff();
        fs.rmSync(upload(RAW));
        fs.mkdirSync(upload(RAW)); // a folder: no program can delete it as a file
        const answered = await send();
        await settle();
        return answered;
    };

    test(`the delete of ${what}: a photo that stays is told to the admin and goes later`, async () => {
        lines();
        const stuck = await sendStuck();
        assert.equal(stuck.status, 200, stuck.text);
        assert.deepEqual([stuck.body.success, stuck.body.photosLeft, table.size], [true, 1, 0]);
        if (what.includes('day')) assert.equal(stuck.body.photosDeleted, 1);
        assert.match(stuck.body.photoNote, /^1 photo could not be deleted yet.* \(E[A-Z]+\)\. The clean up/);
        assert.match(audits.pop(), /^DELETE_\w+,admin7,(?:feedback:1 photo not deleted \(E[A-Z]+\),7|archived_feedback:1 photo not deleted \(E[A-Z]+\),1)$/);
        assert.ok(stuck.body.message.endsWith(stuck.body.photoNote), stuck.body.message);
        assert.doesNotMatch(stuck.text, /quokka|uploads/i);
        assert.match(lines(), /⚠️ Photos of deleted records that are still there: 1 .* belonged to record 7/);
        assert.equal(fs.existsSync(upload(DONE)), false);

        fs.rmdirSync(upload(RAW));
        fs.writeFileSync(upload(RAW), 'photo');
        assert.deepEqual(await tryAgain(query), { deleted: 1, left: 0 });
        assert.deepEqual([fs.existsSync(upload(RAW)), notes()], [false, []]);

        const folder = path.join(paths.DATA, 'photos-to-delete');
        fs.rmdirSync(folder);
        fs.writeFileSync(folder, ''); // no note can be saved, so somebody has to delete the photo and has to know where it is
        const { body } = await sendStuck();
        fs.rmSync(folder);
        fs.mkdirSync(folder);
        for (const text of [body.photoNote, body.message]) assert.ok(text.endsWith(`by hand on the server PC: ${path.join(kiosk.uploads, RAW)}`), text);
        assert.match(lines(), /not tried again: 1/, 'and no line has the path');
    });

    test(`the delete of ${what}: nothing is told when both photos went, and a delete that failed keeps them`, async (t) => {
        for (const error of [Object.assign(new Error("Table 'x' doesn't exist"), { code: 'ER_NO_SUCH_TABLE' }), down()]) {
            signOff();
            fails = Object.assign(/^DELETE FROM feedback WHERE id IN/, { error });
            const refused = await send();
            assert.equal(refused.status, error.code === 'ECONNREFUSED' ? 500 : 503);
            fails = null;
            if (refused.status === 503) assert.deepEqual(notes(), [], 'the record is surely still there');
            assert.deepEqual(await later(t, () => tryAgain(query)), { deleted: 0, left: 0 });
            assert.deepEqual(notes(), []);
            assert.ok(fs.existsSync(upload(RAW)) && fs.existsSync(upload(DONE)) && table.size === 1);
        }
        fails = Object.assign(/^DELETE FROM feedback WHERE id IN/, { went: true }); // the rows went, and then the connection broke
        assert.equal((await send()).status, 500);
        fails = null;
        assert.deepEqual([notes().length, await tryAgain(query)], [1, { deleted: 2, left: 0 }]);
        signOff();
        const gone = await send();
        await settle();
        assert.match(audits.pop(), /^DELETE_\w+,admin7,(?:archived_)?feedback,[17]$/);
        assert.deepEqual([gone.status, gone.body.photosLeft, gone.body.photoNote, notes().length], [200, 0, '', 0]);
        assert.doesNotMatch(gone.body.message, /photo/);
        assert.deepEqual([fs.existsSync(upload(RAW)), fs.existsSync(upload(DONE))], [false, false]);
        lines();
    });
}

test('a sign off that another delete took a moment before: not found, and its photos are left to that delete', async () => {
    fails = Object.assign(/^SELECT id, user_id FROM feedback WHERE/, { rows: [] });
    table.set(7, { id: 7, user_id: 3, photo_path: RAW, processed_photo_path: DONE, name: NAME });
    fs.writeFileSync(upload(RAW), 'photo');
    const late = await request(kiosk, 'DELETE', '/api/admin/feedback/7', { session: structuredClone(ADMIN), body: { password: 'made up' }, waitMs: 8000 });
    assert.deepEqual([late.status, notes(), fs.existsSync(upload(RAW))], [404, [], true]);
    lines();
});
// <Jun Kai end>
