// Owner: Role 3, Jun Kai.
// Unit tests for the photos of a sign off (backend/features/feedback/photoOwner.js): a visitor always keeps the photos he
// made, and nobody gets another visitor's photo by naming it. Also what the public pledge list gives away. All through the
// real routes, with a temp uploads folder and no real mail. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { create, request, settle, savedFeedback } = require('./helpers/kioskRoutes');
const { createBrowser, openPage } = require('./helpers/kioskPage');

const logged = [];
for (const name of ['log', 'warn', 'error', 'debug']) console[name] = (...parts) => { if (name !== 'debug') logged.push(parts.map(String).join(' ')); };

const SUBMIT = '/api/feedback/submit-feedback';
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const kiosks = [];
test.after(async () => { await settle(); kiosks.forEach((kiosk) => kiosk.remove()); });
test.beforeEach(() => { logged.length = 0; });

// A kiosk whose database remembers the photos of the sign offs, and compares names without looking at capitals, like MySQL
// does for these columns. used: files that older sign offs hold; broken: the error the photo question gets instead
function kioskWithRows({ used = [], broken = null } = {}) {
    const kiosk = create({
        answer: (sql, params) => {
            if (!/photo_path = \?/.test(sql)) return null;
            if (broken) return broken;
            const taken = [...used, ...savedFeedback(kiosk).flatMap((row) => [row.photoPath, row.processedPhotoPath])].filter(Boolean).map((file) => file.toLowerCase());
            return params.some((file) => taken.includes(file.toLowerCase())) ? [{ id: 1 }] : [];
        }
    });
    kiosks.push(kiosk);
    return kiosk;
}

function putFile(kiosk, file, minutesOld = 0) {
    const full = path.join(kiosk.uploads, file);
    fs.writeFileSync(full, 'x');
    const time = new Date(Date.now() - minutesOld * 60000);
    fs.utimesSync(full, time, time);
    return file;
}

// A sign off sent by hand, with any photo names
async function signOff(kiosk, photos, session = {}) {
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const userData = { name: 'Mallory', email: 'mallory@example.com', pledge: preset.text, pledgeTopic: preset.topic, answers: {}, captureMode: 'photo', photoSkipped: false, ...photos };
    const answer = await request(kiosk, 'POST', SUBMIT, { body: { userData, device: 'desktop', theme: 'nature' }, session });
    await settle();
    assert.equal(answer.status, 200, answer.text);
    const row = savedFeedback(kiosk).at(-1);
    return { photos: [row.photoPath, row.processedPhotoPath], names: [row.metadata.photoId ?? null, row.metadata.processedPhotoId ?? null], mailed: kiosk.mails.at(-1).attachments || [], to: kiosk.mails.at(-1).to, session };
}

// A visit with the page's own scripts, up to the thank you page
async function visit(kiosk, browser, { again = false } = {}) {
    const page = openPage(kiosk, browser);
    page.details('Siti Nurhaliza', 'siti@example.com');
    page.feedback([{ id: 2, type: 'text', answer: 'The wall' }]);
    page.pledge([kiosk.config.contentSettings.pledgePresets[0]]);
    page.photo({ raw: PNG, framed: PNG });
    if (again) {
        browser.loseAnswerOf = SUBMIT;
        assert.equal(await page.submit(), null, 'the page did not get the first answer');
        await settle();
    }
    assert.ok(await page.submit(), `the page shows ${page.alerts}`);
    await settle();
    return page.userData();
}

const refusedPhotos = { photos: [null, null], names: [null, null], mailed: [] };
const outcome = ({ photos, names, mailed }) => ({ photos, names, mailed });

test('a photo of another visitor is not stored and not mailed, and the sign off itself is saved', async () => {
    const kiosk = kioskWithRows();
    const victim = await visit(kiosk, createBrowser(kiosk));
    const list = await request(kiosk, 'GET', '/api/pledgeboard/pledges');
    assert.equal(list.status, 200);
    logged.length = 0;
    const result = await signOff(kiosk, { photoId: victim.photoId, processedPhotoId: victim.processedPhotoId });
    assert.deepEqual(outcome(result), refusedPhotos);
    assert.equal(result.to, 'mallory@example.com');
    assert.equal(savedFeedback(kiosk).length, 2);
    // one short line that says so, without the name of a visitor or a file
    assert.deepEqual(logged.filter((line) => /photo/.test(line)), ['Sign off without its photos: the photo name was not accepted']);
    assert.ok(!logged.some((line) => line.includes('Siti')), logged.join('\n'));
    // the same with only one of the two names
    assert.deepEqual(outcome(await signOff(kiosk, { photoId: victim.photoId })), refusedPhotos);
    assert.deepEqual(outcome(await signOff(kiosk, { processedPhotoId: victim.processedPhotoId })), refusedPhotos);
    // with other capitals: Windows opens the same file, and MySQL finds the same row
    const capitals = (name) => name.toUpperCase().replace(/PNG$/, 'png');
    assert.deepEqual(outcome(await signOff(kiosk, { photoId: capitals(victim.photoId), processedPhotoId: capitals(victim.processedPhotoId) })), refusedPhotos);
    // and as the photo of the other kind, whose column does not hold it
    assert.deepEqual(outcome(await signOff(kiosk, { photoId: victim.processedPhotoId, processedPhotoId: victim.photoId })), refusedPhotos);
});

test('a visitor keeps both photos: a new browser, a browser that was here before, and one without cookies', async () => {
    for (const [kind, options, sessions] of [['a new browser', {}, 2], ['a browser that was here before', { before: true }, 1], ['a browser without cookies', { cookies: false }, 0]]) {
        const kiosk = kioskWithRows();
        const browser = createBrowser(kiosk, { cookies: options.cookies });
        if (options.before) await browser.fetch('/api/feedback/save-photo', { method: 'POST', body: JSON.stringify({ photo: PNG, userName: 'before', device: 'desktop' }) });
        const sent = await visit(kiosk, browser);
        const [row] = savedFeedback(kiosk);
        assert.equal(browser.sessions.size, sessions, kind);
        assert.ok(sent.photoId && sent.processedPhotoId, kind);
        assert.deepEqual([row.photoPath, row.processedPhotoPath], [`photos/${sent.photoId}`, `processed/${sent.processedPhotoId}`], kind);
        assert.deepEqual([row.metadata.photoId, row.metadata.processedPhotoId], [sent.photoId, sent.processedPhotoId], kind);
        assert.equal(kiosk.mails[0].attachments[0].filename, sent.processedPhotoId, kind);
        assert.ok(!logged.some((line) => /not accepted/.test(line)), kind);
    }
});

test('a visitor who presses Submit again after a lost answer keeps the framed photo', async () => {
    const kiosk = kioskWithRows();
    const sent = await visit(kiosk, createBrowser(kiosk), { again: true });
    const rows = savedFeedback(kiosk);
    assert.equal(rows.length, 2);
    for (const row of rows) assert.equal(row.processedPhotoPath, `processed/${sent.processedPhotoId}`);
    assert.ok(rows[1].photoPath);
    assert.deepEqual(kiosk.mails.map((mail) => mail.attachments[0].filename), [sent.processedPhotoId, sent.processedPhotoId]);
});

test('a photo from the session the browser lost is remembered, so a second try still finds it', async () => {
    const kiosk = kioskWithRows();
    const framed = putFile(kiosk, 'processed/Siti_desktop_nature_processed_2026-12-22T10-00-00-000Z.png');
    const name = path.basename(framed);
    const session = { ownUploads: ['photos/other.png'] };
    assert.deepEqual((await signOff(kiosk, { processedPhotoId: name }, session)).photos, [null, framed]);
    assert.deepEqual(session.ownUploads, ['photos/other.png', framed]);
    assert.deepEqual((await signOff(kiosk, { processedPhotoId: name }, session)).photos, [null, framed]);
    // another browser cannot use it any more
    assert.deepEqual((await signOff(kiosk, { processedPhotoId: name })).photos, [null, null]);
});

test('a photo no sign off uses counts for one hour', async () => {
    const kiosk = kioskWithRows();
    const name = 'Siti_desktop_2026-12-22T10-00-00-000Z.png';
    for (const [minutes, kept] of [[0, true], [59, true], [61, false], [60 * 24, false], [-61, false]]) {
        const fresh = kioskWithRows();
        const file = putFile(fresh, `photos/${name}`, minutes);
        assert.deepEqual((await signOff(fresh, { photoId: name })).photos, [kept ? file : null, null], `${minutes} minutes old`);
    }
    // the browser that made it may use it longer, like the page that stayed open on the last step
    const old = putFile(kiosk, `photos/${name}`, 200);
    assert.deepEqual((await signOff(kiosk, { photoId: name }, { ownUploads: [old] })).photos, [old, null]);
});

test('a photo an older sign off holds is taken, whatever its archive status and in either column', async () => {
    const name = 'Siti_desktop_2026-12-22T10-00-00-000Z.png';
    const kiosk = kioskWithRows({ used: [`photos/${name}`] });
    putFile(kiosk, `photos/${name}`);
    assert.deepEqual(outcome(await signOff(kiosk, { photoId: name })), refusedPhotos);
    const question = kiosk.queries.find((q) => /photo_path = \?/.test(q.sql));
    assert.match(question.sql, /photo_path = \? OR processed_photo_path = \?/);
    assert.doesNotMatch(question.sql, /archive|is_active/);
    assert.deepEqual(question.params, [`photos/${name}`, `photos/${name}`]);
});

test('a name that does not exist, is in the wrong folder, holds a path or is another way to write a file is no photo', async () => {
    const kiosk = kioskWithRows();
    const raw = path.basename(putFile(kiosk, 'photos/Siti_desktop_2026-12-22T10-00-00-000Z.png'));
    const framed = path.basename(putFile(kiosk, 'processed/Siti_desktop_nature_processed_2026-12-22T10-00-00-000Z.png'));
    putFile(kiosk, 'secret.png');
    putFile(kiosk, 'photos/notes.txt');
    const names = ['nobody_desktop_2026-12-22T10-00-00-000Z.png', framed, `photos/${raw}`, `../photos/${raw}`, `..\\photos\\${raw}`, `./${raw}`, `../processed/${framed}`, '../secret.png', '..', '.', ' ',
        `${raw}.`, `${raw} `, `${raw}::$DATA`, `${raw}\0`, path.join(kiosk.uploads, 'photos', raw), 'notes.txt'];
    for (const name of names) assert.deepEqual(outcome(await signOff(kiosk, { photoId: name })), refusedPhotos, JSON.stringify(name));
    assert.deepEqual(outcome(await signOff(kiosk, { processedPhotoId: raw })), refusedPhotos);
    assert.ok(!logged.some((line) => /Siti|secret|notes/.test(line)), logged.join('\n'));
    assert.ok(!logged.some((line) => /could not be checked/.test(line)), 'a wrong name is not a fault of the kiosk');
    assert.deepEqual(outcome(await signOff(kiosk, { photoId: names[0] }, null)), refusedPhotos, 'also when the server has no session for the request');
    assert.deepEqual((await signOff(kiosk, { photoId: raw, processedPhotoId: framed })).names, [raw, framed], 'the same files with their own names are accepted');
});

test('when the check itself fails, the sign off is saved without the photo', async () => {
    const name = 'Siti_desktop_2026-12-22T10-00-00-000Z.png';
    const lost = kioskWithRows({ broken: Object.assign(new Error(`could not read ${name}`), { code: 'ER_LOCK_WAIT_TIMEOUT' }) });
    putFile(lost, `photos/${name}`);
    assert.deepEqual(outcome(await signOff(lost, { photoId: name })), refusedPhotos);
    assert.ok(logged.includes('A photo of a sign off could not be checked and was left out: ER_LOCK_WAIT_TIMEOUT'), logged.join('\n'));

    const kiosk = kioskWithRows();
    putFile(kiosk, `photos/${name}`);
    const { statSync } = fs;
    fs.statSync = (file, ...rest) => {
        if (String(file).endsWith(name)) throw Object.assign(new Error(`EACCES: permission denied, stat '${file}'`), { code: 'EACCES' });
        return statSync(file, ...rest);
    };
    try {
        assert.deepEqual(outcome(await signOff(kiosk, { photoId: name })), refusedPhotos);
    } finally {
        fs.statSync = statSync;
    }
    assert.ok(logged.includes('A photo of a sign off could not be checked and was left out: EACCES'), logged.join('\n'));
    assert.ok(!logged.some((line) => line.includes('Siti')), logged.join('\n'));
});

test('a sign off does not wait behind the file work of a boomerang that is being made', async () => {
    const kiosk = kioskWithRows();
    const name = 'Siti_desktop_2026-12-22T10-00-00-000Z.png';
    const file = putFile(kiosk, `photos/${name}`);
    const { stat } = fs.promises;
    fs.promises.stat = () => new Promise(() => {}); // the queue for file work is full
    try {
        const late = new Promise((resolve) => { setTimeout(resolve, 3000, { photos: 'no answer in 3 seconds' }).unref(); });
        assert.deepEqual((await Promise.race([signOff(kiosk, { photoId: name }), late])).photos, [file, null]);
    } finally {
        fs.promises.stat = stat;
    }
});

test('a new photo gets a name nobody can work out', async () => {
    const kiosk = kioskWithRows();
    const codes = [];
    for (const [url, form] of [['/api/feedback/save-photo', /^Siti_desktop_[0-9TZ-]+_([0-9a-f]{16})\.png$/], ['/api/feedback/save-processed-photo', /^Siti_desktop_nature_processed_[0-9TZ-]+_([0-9a-f]{16})\.png$/]]) {
        for (let i = 0; i < 2; i++) {
            const { body } = await request(kiosk, 'POST', url, { body: { photo: PNG, userName: 'Siti', device: 'desktop', theme: 'nature' } });
            assert.match(body.filename, form);
            codes.push(body.filename.match(form)[1]);
        }
    }
    assert.equal(new Set(codes).size, 4);
});

test('the public pledge list holds only what its readers use, and the admin list keeps the rest', async () => {
    const metadata = JSON.stringify({ photoId: 'Siti_desktop_1.png', classGroup: 'C1', likedFeedback: 'The wall', pledgeTopic: 'climate-change', pledgeStatus: 'approved', moderatedBy: 'admin7', moderatedAt: '2026-12-01' });
    const row = { id: 5, name: 'Siti', pledge: 'I pledge to recycle', metadata, created_at: '2026-12-22T10:00:00.000Z', like_count: 2 };
    const kiosk = create({ answer: (sql) => (/COUNT\(pl\.id\) as like_count/.test(sql) ? [{ ...row }] : null) });
    kiosks.push(kiosk);
    const list = await request(kiosk, 'GET', '/api/pledgeboard/pledges');
    assert.deepEqual(list.body, { success: true, pledges: [{ id: 5, name: 'Siti', pledge: 'I pledge to recycle', created_at: '2026-12-22T10:00:00.000Z', like_count: 2 }] });
    assert.equal((await request(kiosk, 'GET', '/api/pledgeboard/admin/pledges')).status, 401);
    const admin = await request(kiosk, 'GET', '/api/pledgeboard/admin/pledges', { session: { user: { id: 1, username: 'admin7', role: 'system_admin' } } });
    assert.equal(admin.status, 200, admin.text);
    assert.deepEqual([admin.body.pledges[0].moderation_status, admin.body.pledges[0].moderated_by, admin.body.pledges[0].metadata.pledgeSentiment], ['approved', 'admin7', 'positive']);
});
// <Jun Kai end>
