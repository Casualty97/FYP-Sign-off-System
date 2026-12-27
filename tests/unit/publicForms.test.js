// Owner: Role 3, Jun Kai.
// Unit tests for what the public forms accept (backend/features/feedback/formInput.js and the routes that use it): every
// field with every wrong kind of value gives a normal answer and never an error that ends the server, and what a real
// visitor sends is saved exactly as the kiosk page built it. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const sharp = require('sharp');
const formInput = require('../../backend/features/feedback/formInput');
const { create, request, settle, savedFeedback, savedAnswers, savedUsers } = require('./helpers/kioskRoutes');
const { createBrowser, openPage } = require('./helpers/kioskPage');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const SUBMIT = '/api/feedback/submit-feedback';
const kiosks = [];
const kioskWith = (options) => { const kiosk = create(options); kiosks.push(kiosk); return kiosk; };
test.after(async () => { await settle(); kiosks.forEach((kiosk) => kiosk.remove()); }); // a mail still being made reads the settings

// ---------------------------------------------------------------- wrong values

// The table runs in a process of its own (helpers/formTable.js), so an error that ends a process is counted, not suffered
let table;
test.before(async () => {
    const file = path.join(os.tmpdir(), `form-table-${process.pid}-${Date.now()}.json`);
    await new Promise((resolve, reject) => {
        execFile(process.execPath, [path.join(__dirname, 'helpers', 'formTable.js'), file], { timeout: 140000 }, (error, out, err) => (error ? reject(new Error(`${error.message}\n${err}`)) : resolve()));
    });
    table = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.unlinkSync(file);
});

const cases = (form) => table.filter((row) => row.form && (!form || row.form.endsWith(form)));
const label = (row) => `${row.form} ${row.field} as ${row.kind}`;
const pick = (form, field, kind) => {
    const row = cases(form).find((r) => r.field === field && r.kind === kind);
    assert.ok(row, `no case ${form} ${field} ${kind}`);
    return row;
};

test('the table can see an error in a database callback and a rejected promise nobody waits for', () => {
    const [thrown, rejected] = table.filter((row) => row.control);
    assert.deepEqual(thrown.errors, ['uncaught: thrown on purpose in a database callback']);
    assert.equal(thrown.hung, true, 'the request after such an error never gets an answer');
    assert.deepEqual(rejected.errors, ['unhandled: rejected on purpose']);
});

test('no value in any field of a public form throws outside its route', () => {
    assert.ok(cases().length > 800, `only ${cases().length} cases ran`);
    assert.deepEqual(cases().filter((row) => row.errors.length).map((row) => `${label(row)}: ${row.errors[0]}`), []);
});

test('every value gets an answer of the route itself, with 200 or 400', () => {
    assert.deepEqual(cases().filter((row) => row.hung || !row.json || ![200, 400].includes(row.status)).map((row) => `${label(row)}: ${row.hung ? 'no answer' : `${row.status} ${row.text}`}`), []);
});

test('no value holds the server up for 100 ms', () => {
    assert.deepEqual(cases().filter((row) => row.ms >= 100).map((row) => `${label(row)}: ${row.ms} ms`), []);
});

test('only plain values reach the database, and a saved row always fits its column', () => {
    assert.deepEqual(cases().filter((row) => row.badValues.length).map((row) => `${label(row)}: ${row.badValues[0]}`), []);
    assert.deepEqual(cases().filter((row) => row.oddMetadata.length).map((row) => `${label(row)}: ${row.oddMetadata}`), []);
    assert.deepEqual(cases().filter((row) => row.savedBytes > 65535).map((row) => `${label(row)}: ${row.savedBytes} bytes`), []);
});

test('a name, email or pledge that is not text is refused, and the answer names the field', () => {
    const wrong = ['a list', 'an object', 'a number', 'true', 'null', 'an empty text', 'a very long text', 'a nested list', 'nothing', 'an object that cannot become text', 'a list nested 20,000 deep'];
    for (const field of ['name', 'email', 'pledge']) {
        for (const kind of wrong) {
            const row = pick('submit-feedback', `userData.${field}`, kind);
            assert.equal(row.status, 400, label(row));
            assert.ok(row.refusedFor.includes(field), `${label(row)} answered for ${row.refusedFor}`);
            assert.equal(row.savedBytes, null, `${label(row)} was saved`);
        }
    }
    assert.equal(pick('submit-feedback', 'userData.email', 'a list with a slow email').status, 400);
});

test('a wrong value in a smaller field never costs a visitor the sign off', () => {
    const small = ['photoId', 'processedPhotoId', 'photo', 'processedPhoto', 'captureMode', 'selectedFaceAccessory', 'beautyFilterStrength', 'boomerangQuality', 'classGroup', 'answers', 'answers.1', 'answers.2', 'q1', 'q2', 'q3', 'feedbackSkipped', 'boomerangFrameDelayMs'];
    const lost = cases('submit-feedback').filter((row) => (small.includes(row.field.replace('userData.', '')) || ['device', 'theme', 'retention'].includes(row.field)) && (row.status !== 200 || row.savedBytes === null));
    assert.deepEqual(lost.map(label), []);
});

test('a like needs a text of at most 255 characters as its identity', async () => {
    const kiosk = kioskWith();
    const send = (method, url, body) => request(kiosk, method, url, { body });
    for (const id of [[0], ['user_1'], 0, 7, true, { a: 1 }, '', null, 'x'.repeat(256)]) {
        for (const [method, url] of [['POST', '/api/pledgeboard/like/5'], ['DELETE', '/api/pledgeboard/unlike/5']]) {
            const answer = await send(method, url, { userIdentifier: id });
            assert.deepEqual([answer.status, answer.body.error], [400, 'User identifier is required'], `${method} ${JSON.stringify(id).slice(0, 20)}`);
        }
    }
    assert.equal((await request(kiosk, 'GET', '/api/pledgeboard/check-like/5?userIdentifier=a&userIdentifier=b')).status, 400);
    assert.deepEqual(kiosk.queries.filter((q) => /pledge_likes/.test(q.sql)), [], 'nothing was asked of the database');
    for (const id of ['user_1766440000000_ab12cd34e', 'x'.repeat(255)]) {
        assert.equal((await send('POST', '/api/pledgeboard/like/5', { userIdentifier: id })).status, 200);
        assert.equal((await send('DELETE', '/api/pledgeboard/unlike/5', { userIdentifier: id })).status, 200);
        assert.equal((await request(kiosk, 'GET', `/api/pledgeboard/check-like/5?userIdentifier=${id}`)).status, 200);
    }
});

// ---------------------------------------------------------------- the rules of formInput.js one by one

const signOff = (userData = {}, rest = {}) => ({ userData: { name: 'Ann', email: 'ann@example.com', pledge: 'I pledge to recycle', ...userData }, device: 'desktop', theme: 'nature', ...rest });
const cleaned = (userData, rest) => {
    const body = signOff(userData, rest);
    const errors = formInput.cleanSignOff(body);
    return { body, userData: body.userData, errors, fields: errors.map((e) => e.field) };
};

test('the longest name, email and pledge pass and one character more is refused', () => {
    assert.deepEqual(cleaned({ name: 'n'.repeat(formInput.NAME_MAX), email: 'e'.repeat(formInput.EMAIL_MAX), pledge: 'p'.repeat(formInput.PLEDGE_MAX) }).errors, []);
    assert.deepEqual(cleaned({ name: 'n'.repeat(formInput.NAME_MAX + 1) }).errors, [{ field: 'name', message: 'Name must be 255 characters or fewer.' }]);
    assert.deepEqual(cleaned({ email: 'e'.repeat(formInput.EMAIL_MAX + 1) }).errors, [{ field: 'email', message: 'Email format is invalid.' }]);
    assert.deepEqual(cleaned({ pledge: 'p'.repeat(formInput.PLEDGE_MAX + 1) }).errors, [{ field: 'pledge', message: 'The pledge is too long.' }]);
});

test('spaces around a name or a pledge do not get a very long text past the limits', async () => {
    const kiosk = kioskWith();
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const userData = { name: 'Ann', email: 'ann@example.com', pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true };
    assert.equal((await request(kiosk, 'POST', SUBMIT, { body: { userData } })).status, 200);
    assert.deepEqual((await request(kiosk, 'POST', SUBMIT, { body: { userData: { ...userData, name: `Ann${' '.repeat(300)}` } } })).body.errors.map((e) => e.field), ['name']);
    assert.deepEqual((await request(kiosk, 'POST', SUBMIT, { body: { userData: { ...userData, pledge: `${preset.text}${' '.repeat(100000)}` } } })).body.errors.map((e) => e.field), ['pledge']);
});

test('pledge topics are short texts in a list of normal length', () => {
    assert.deepEqual(cleaned({ pledgeTopics: ['climate-change', null] }).errors, []);
    assert.deepEqual(cleaned({ pledgeTopics: Array(200).fill('ocean-conservation') }).errors, []);
    for (const pledgeTopics of [Array(201).fill('ocean-conservation'), ['x'.repeat(101)], [7], [['climate-change']], [{ toString: 1 }]]) {
        assert.deepEqual(cleaned({ pledgeTopics }).fields, ['pledgeTopic'], JSON.stringify(pledgeTopics).slice(0, 40));
    }
    assert.deepEqual(cleaned({ pledgeTopic: ','.repeat(formInput.PLEDGE_MAX + 1) }).fields, ['pledgeTopic']);
});

test('a list of pledge ids that cannot be read chooses nothing, and no list at all stays no list', () => {
    assert.equal(cleaned({}).userData.pledgePresetIds, undefined);
    assert.deepEqual(cleaned({ pledgePresetIds: ['env-transport', 12] }).userData.pledgePresetIds, ['env-transport', 12]);
    for (const pledgePresetIds of [null, 'env-transport', { 0: 'env-transport' }, [['env-transport']], [null], ['x'.repeat(101)], Array(201).fill('a')]) {
        assert.deepEqual(cleaned({ pledgePresetIds }).userData.pledgePresetIds, [], JSON.stringify(pledgePresetIds).slice(0, 40));
    }
});

test('a photo name, a photo detail, the device and the theme that are no short text count as not given', () => {
    for (const value of [['a.png'], { a: 1 }, 7, true, 'x'.repeat(256)]) {
        const { userData, body, errors } = cleaned({ photoId: value, processedPhotoId: value, captureMode: value, classGroup: value }, { device: value, theme: value });
        assert.deepEqual([errors, userData.photoId, userData.processedPhotoId, userData.captureMode, userData.classGroup, body.device, body.theme], [[], null, null, null, null, null, null], JSON.stringify(value).slice(0, 20));
    }
    const { userData, body } = cleaned({ photoId: 'a.png', captureMode: 'photo', selectedFaceAccessory: 'rp-tie' });
    assert.deepEqual([userData.photoId, userData.processedPhotoId, userData.captureMode, userData.selectedFaceAccessory, body.device, body.theme], ['a.png', undefined, 'photo', 'rp-tie', 'desktop', 'nature']);
});

test('an answer is kept as text, a very long one keeps its first 20,000 characters, and anything else is no answer', () => {
    assert.equal(formInput.answerText('Nice'), 'Nice');
    assert.equal(formInput.answerText(''), '');
    assert.equal(formInput.answerText(4), '4');
    assert.equal(formInput.answerText(false), 'false');
    for (const value of [undefined, null, ['Nice'], { a: 1 }, { toString: 1 }]) assert.equal(formInput.answerText(value), undefined);
    assert.equal(formInput.answerText('a'.repeat(20000)).length, 20000);
    assert.equal(formInput.answerText('a'.repeat(20001)).length, 20000);
    // an emoji is two halves: the cut never leaves one half behind
    assert.equal(formInput.answerText(`${'a'.repeat(3999)}\u{1F600}b`, 4000), 'a'.repeat(3999));
    assert.equal(formInput.answerText(`${'a'.repeat(3998)}\u{1F600}b`, 4000), `${'a'.repeat(3998)}\u{1F600}`);
});

test('a long answer is saved whole, and only its copy next to the pledge is cut to 4,000 characters', async () => {
    const kiosk = kioskWith();
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const [short, long, tooLong] = ['a'.repeat(4000), 'b'.repeat(20000), 'c'.repeat(20001)];
    for (const [answer, saved] of [[short, short], [long, long], [tooLong, tooLong.slice(1)]]) {
        const userData = { name: 'Ann', email: `${answer.length}@example.com`, pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true, answers: { 2: answer }, q2: answer };
        assert.equal((await request(kiosk, 'POST', SUBMIT, { body: { userData } })).status, 200);
        await settle();
        assert.equal(savedAnswers(kiosk).at(-1)[1], saved, `${answer.length} characters`);
        assert.ok(!JSON.stringify(savedFeedback(kiosk).at(-1).metadata).includes(answer[0].repeat(4001)), `${answer.length} characters`);
    }
});

test('form data that is no record is an empty form', () => {
    for (const userData of [['Ann'], 'Ann', 7, true, null, undefined]) {
        const body = { userData };
        assert.deepEqual(formInput.cleanSignOff(body), [], JSON.stringify(userData));
        assert.deepEqual(body.userData, { name: '', answers: {}, q2: undefined, q3: undefined });
    }
});

test('the photo routes read only values of the right type', () => {
    const nothing = { photo: '', userName: '', device: '', theme: '', captureMode: '', expectedFormat: '', boomerangFrames: null, boomerangFrameDelayMs: null };
    for (const wrong of [['boomerang', 'gif'], { a: 1 }, true]) {
        const frames = Array.isArray(wrong) ? [wrong, wrong] : wrong;
        assert.deepEqual(formInput.cleanPhotoForm({ photo: wrong, userName: wrong, device: wrong, theme: wrong, captureMode: wrong, expectedFormat: wrong, boomerangFrames: frames, boomerangFrameDelayMs: wrong }), nothing);
    }
    for (const body of [undefined, null, [], 'text']) assert.deepEqual(formInput.cleanPhotoForm(body), nothing);
    const real = { photo: 'data:', userName: 'Ann', device: 'desktop', theme: 'nature', captureMode: 'boomerang', expectedFormat: 'gif', boomerangFrames: ['a', 'b'], boomerangFrameDelayMs: 90 };
    assert.deepEqual(formInput.cleanPhotoForm(real), real);
    assert.deepEqual(formInput.cleanPhotoForm(Object.assign([], real)), nothing, 'a list is no form');
});

test('a lost and found report that is no record cannot be read', () => {
    for (const report of [['x'], 'x', null]) assert.equal(formInput.lostFoundProblem(report), 'The report could not be read.');
    assert.equal(formInput.lostFoundProblem({ type: 'lost' }, null), null);
});

test('a list of answers is not read as answers by number', async () => {
    const kiosk = kioskWith();
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const userData = { name: 'Ann', email: 'ann@example.com', pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true, answers: ['zero', 'one', 'two'] };
    assert.equal((await request(kiosk, 'POST', SUBMIT, { body: { userData } })).status, 200);
    assert.deepEqual(savedAnswers(kiosk), []);
});

test('the save itself survives a pledge that is a list, also without the check in the route', async () => {
    const kiosk = kioskWith();
    let written;
    const result = await new Promise((resolve) => {
        const tx = {
            all: (sql, params, callback) => setImmediate(() => callback(null, [])),
            run: (sql, params, callback) => {
                if (/^\s*INSERT INTO feedback /.test(sql)) written = JSON.parse(params[2]);
                setImmediate(() => callback.call({ lastID: 5 }, null));
            }
        };
        kiosk.feedback.saveFeedbackToDatabase(tx, { name: 'Ann', email: 'ann@example.com', pledge: ['I pledge to recycle'] }, 'desktop', 'nature', 'longterm', false, (error, saved) => resolve({ error, saved }));
    });
    assert.match(written.saveId, /^[0-9a-f-]{36}$/);
    assert.deepEqual(result, { error: null, saved: { userId: 5, feedbackId: 5, saveId: written.saveId } }, 'the mark that the row got');
});

test('the photo routes save a photo with a name of any length and refuse one that is not text', async () => {
    const kiosk = kioskWith();
    const photo = 'data:image/png;base64,iVBORw0KGgo=';
    const long = { photo, userName: 'n'.repeat(1000), device: 'd'.repeat(1000), theme: 't'.repeat(1000) };
    for (const [url, folder] of [['/api/feedback/save-photo', 'photos'], ['/api/feedback/save-processed-photo', 'processed']]) {
        const saved = await request(kiosk, 'POST', url, { body: long });
        assert.equal(saved.status, 200, saved.text);
        assert.ok(saved.body.filename.length <= 255, `${saved.body.filename.length} characters`);
        assert.ok(fs.existsSync(path.join(kiosk.uploads, folder, saved.body.filename)));
        const wrong = await request(kiosk, 'POST', url, { body: { photo: [photo], userName: 'Ann', device: 'desktop' } });
        assert.equal(wrong.status, 400);
        for (const body of [[], [photo], [long]]) assert.equal((await request(kiosk, 'POST', url, { body })).status, 400, 'a list as the body');
        assert.equal(fs.readdirSync(path.join(kiosk.uploads, folder)).length, 1, 'the refused photo was not written');
    }
});

const UNREADABLE = 'The photo could not be read. Please go back and take or upload a new one, or continue without a photo.';

test('the photo routes store only a real PNG or JPEG, whatever the sender calls it', async () => {
    const kiosk = kioskWith();
    const flat = (type) => sharp({ create: { width: 4, height: 4, channels: 3, background: '#789' } }).toFormat(type).toBuffer();
    const called = (bytes, type) => `data:image/${type};base64,${bytes.toString('base64')}`;
    const drawing = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
    const others = { drawing, gif: await flat('gif'), webp: await flat('webp'), text: Buffer.from('hello') };
    for (const [url, folder] of [['/api/feedback/save-photo', 'photos'], ['/api/feedback/save-processed-photo', 'processed']]) {
        const files = () => fs.readdirSync(path.join(kiosk.uploads, folder));
        const save = (photo) => request(kiosk, 'POST', url, { body: { photo, userName: 'Siti', device: 'desktop', theme: 'nature' } });
        for (const [kind, bytes] of Object.entries(others)) for (const type of ['png', 'jpeg', 'gif', 'webp']) {
            const answer = await save(called(bytes, type));
            assert.deepEqual([answer.status, answer.body], [400, { error: UNREADABLE }], `${kind} as ${type}`);
        }
        assert.deepEqual(files(), [], 'nothing was written');
        for (const type of ['png', 'jpeg']) for (const label of ['png', 'jpeg']) {
            const bytes = await flat(type);
            const answer = await save(called(bytes, label));
            assert.equal(answer.status, 200, answer.text);
            assert.deepEqual(fs.readFileSync(path.join(kiosk.uploads, folder, answer.body.filename)), bytes, `${type} as ${label}`);
        }
    }
});

test('a finished GIF is not taken as a boomerang: the page sends its frames', async () => {
    const kiosk = kioskWith();
    const frames = await Promise.all(['#789', '#987'].map((background) => sharp({ create: { width: 4, height: 4, channels: 3, background } }).png().toBuffer()));
    const gif = await sharp(frames, { join: { animated: true } }).gif().toBuffer();
    const send = (body) => request(kiosk, 'POST', '/api/feedback/save-processed-photo', { waitMs: 10000, body: { userName: 'Siti', device: 'desktop', theme: 'nature', ...body } });
    const files = () => fs.readdirSync(path.join(kiosk.uploads, 'processed'));
    for (const asked of [{ captureMode: 'boomerang' }, { expectedFormat: 'gif' }]) {
        for (const bytes of [gif, frames[0], Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')]) for (const type of ['gif', 'png']) {
            const answer = await send({ photo: `data:image/${type};base64,${bytes.toString('base64')}`, ...asked });
            assert.deepEqual([answer.status, answer.body], [400, { error: 'The boomerang could not be read. Please go back and take it again.' }], JSON.stringify(asked));
        }
    }
    assert.deepEqual(files(), []);
    const made = await send({ photo: null, boomerangFrames: frames.map((bytes) => `data:image/png;base64,${bytes.toString('base64')}`), captureMode: 'boomerang' });
    assert.equal(made.status, 200, made.text);
    assert.deepEqual(files(), [made.body.filename]);
});

test('a photo the page could not draw is not stored: the visitor reads it, and takes a new one or goes on without a photo', async () => {
    const png = 'data:image/png;base64,iVBORw0KGgo=';
    for (const skips of [false, true]) {
        const kiosk = kioskWith();
        const page = openPage(kiosk, createBrowser(kiosk));
        const presets = [kiosk.config.contentSettings.pledgePresets[0]];
        page.details('Siti Nurhaliza', 'siti@example.com');
        page.feedback();
        page.pledge(presets);
        page.photo({ raw: png, framed: 'data:,' }); // what a canvas gives when it has no picture
        assert.equal(await page.submit(), null);
        assert.deepEqual(page.alerts, [UNREADABLE]);
        assert.deepEqual(savedFeedback(kiosk), []);
        if (skips) page.pledge(presets, { skipPhoto: true }); // back to the pledge page and Skip Photo
        else page.photo({ raw: png, framed: png });
        assert.ok(await page.submit(), `the page shows ${page.alerts}`);
        await settle();
        const { photoId, processedPhotoId } = page.userData();
        assert.deepEqual(savedFeedback(kiosk).map((row) => [row.photoPath, row.processedPhotoPath]), [skips ? [null, null] : [`photos/${photoId}`, `processed/${processedPhotoId}`]]);
    }
});

test('a boomerang with a frame that is not text, or with one frame only, is refused', async () => {
    const kiosk = kioskWith();
    const single = await request(kiosk, 'POST', '/api/feedback/save-processed-photo', { body: { photo: null, boomerangFrames: ['data:image/png;base64,iVBORw0KGgo='], captureMode: 'boomerang', device: 'desktop' } });
    assert.equal(single.status, 400, single.text);
    const answer = await request(kiosk, 'POST', '/api/feedback/save-processed-photo', { body: { photo: null, boomerangFrames: ['data:image/png;base64,iVBORw0KGgo=', { toString: 1 }], captureMode: 'boomerang', device: 'desktop' } });
    assert.equal(answer.status, 400, answer.text);
});

test('a lost and found report with a field that is not text is refused and nothing is saved', async () => {
    const kiosk = kioskWith();
    const report = { type: 'lost', item: 'Umbrella', location: 'Entrance', contact: 'ann@example.com', details: '', itemPhotoDataUrl: null, itemPhotoName: '', activePageId: null };
    const send = (body) => request(kiosk, 'POST', '/api/feedback/lost-found', { body });
    for (const field of ['type', 'item', 'location', 'contact', 'details', 'itemPhotoDataUrl', 'itemPhotoName', 'activePageId']) {
        const answer = await send({ report: { ...report, [field]: ['x'] } });
        assert.deepEqual([answer.status, answer.body.error], [400, `The report could not be read: ${field} must be text.`]);
    }
    assert.equal((await send({ report: [report] })).status, 400);
    assert.deepEqual(kiosk.queries.filter((q) => /INSERT INTO lost_found_reports/.test(q.sql)), []);
    assert.equal((await send({ report, feedbackProgress: { userData: { name: 'Ann' } } })).status, 200);
    assert.equal((await send(report)).status, 200, 'an older page sends the report as the body itself');
    assert.equal(kiosk.queries.filter((q) => /INSERT INTO lost_found_reports/.test(q.sql)).length, 2);
});

test('a lost and found report keeps a real picture of the four kinds and refuses anything else', async () => {
    const kiosk = kioskWith();
    const folder = path.join(kiosk.uploads, 'lost-found');
    const send = (itemPhotoDataUrl) => request(kiosk, 'POST', '/api/feedback/lost-found', { body: { report: { type: 'lost', item: 'Umbrella', location: 'Entrance', contact: 'ann@example.com', itemPhotoDataUrl, itemPhotoName: 'mine.png' } } });
    const called = (bytes) => `data:image/png;base64,${bytes.toString('base64')}`;
    const flat = (type) => sharp({ create: { width: 4, height: 4, channels: 3, background: '#789' } }).toFormat(type).toBuffer();
    const sound = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')]); // starts like a WebP
    for (const wrong of ['only words', called(Buffer.from('hello')), called(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>')), called(sound), 'data:image/png;base64,']) {
        const answer = await send(wrong);
        assert.deepEqual([answer.status, answer.body], [400, { success: false, error: 'Lost & Found item photo could not be read.' }], wrong.slice(0, 40));
    }
    assert.deepEqual(fs.readdirSync(folder), [], 'nothing was written');
    assert.deepEqual(kiosk.queries.filter((q) => /INSERT INTO lost_found_reports/.test(q.sql)), []);
    for (const type of ['png', 'jpeg', 'webp', 'gif']) {
        const bytes = await flat(type), answer = await send(called(bytes));
        assert.equal(answer.status, 200, `${type}: ${answer.text}`);
        assert.deepEqual(fs.readFileSync(path.join(folder, path.basename(answer.body.itemPhotoPath))), bytes, type);
    }
});

test('the visitor passport asks for an email as text', async () => {
    const kiosk = kioskWith();
    const send = (email) => request(kiosk, 'POST', '/api/feedback/visitor-passport', { body: { email } });
    assert.equal((await send(['ann@example.com'])).status, 400);
    assert.equal((await send(' Ann@Example.com ')).status, 200);
});

// ---------------------------------------------------------------- real visitors, with the page's own scripts

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const ANSWERS = [{ id: 1, type: 'rating', answer: '5' }, { id: 2, type: 'text', answer: 'The wall' }, { id: 3, type: 'choice', answer: 'More time' }];

// The row the save should hold: the body the page sent, field by field
function expectedRow(sent, vipTablet = false) {
    const u = sent.userData;
    return JSON.parse(JSON.stringify({
        device: sent.device, theme: sent.theme, retention: 'longterm', photoId: u.photoId, processedPhotoId: u.processedPhotoId, captureMode: u.captureMode || null,
        photoSkipped: u.photoSkipped === true, selectedFaceAccessory: u.selectedFaceAccessory || null, beautyFilterStrength: u.beautyFilterStrength || null, boomerangQuality: u.boomerangQuality || null,
        classGroup: null, likedFeedback: u.q2, improvementFeedback: u.q3, pledge: u.pledge, pledgePresetIds: u.pledgePresetIds, vipTablet, pledgeTopic: u.pledgeTopic, pledgeTopics: u.pledgeTopics
    }));
}

async function visit({ settings, ip, device, name = 'Siti Nurhaliza', email = 'siti@example.com', answers = ANSWERS, pledges = [0], photo = { raw: PNG, framed: PNG }, before } = {}) {
    const kiosk = kioskWith({ settings });
    const page = openPage(kiosk, createBrowser(kiosk, { ip }), { device });
    if (before) before(page);
    page.details(name, email);
    page.feedback(answers);
    page.pledge(pledges.map((n) => kiosk.config.contentSettings.pledgePresets[n]), { skipPhoto: photo === null });
    if (photo) page.photo(photo);
    const data = await page.submit();
    await settle();
    assert.deepEqual(page.alerts, [], 'the page showed no alert');
    assert.ok(data, 'the page reached the thank you page');
    const sent = page.browser.sent.at(-1);
    assert.equal(sent.url, SUBMIT);
    const [row] = savedFeedback(kiosk);
    const { saveId, badgeKeys, pledgeSentiment, pledgeSentimentConfidence, pledgeSentimentSource, pledgeStatus, ...metadata } = row.metadata; // eslint-disable-line no-unused-vars
    return { kiosk, page, data, sent: sent.body, row, metadata, answers: savedAnswers(kiosk), user: savedUsers(kiosk)[0] };
}

test('a normal visit: photo, frame and answers are saved as the page sent them', async () => {
    const { sent, row, metadata, answers, user, kiosk } = await visit();
    assert.deepEqual(metadata, expectedRow(sent));
    assert.deepEqual([row.comment, row.photoPath, row.processedPhotoPath], [sent.userData.pledge, `photos/${sent.userData.photoId}`, `processed/${sent.userData.processedPhotoId}`]);
    assert.deepEqual(answers, [[1, '5'], [2, 'The wall'], [3, 'More time']]);
    assert.deepEqual(user, { name: 'Siti Nurhaliza', email: 'siti@example.com' });
    assert.equal(kiosk.mails.length, 1);
    assert.equal(path.basename(kiosk.mails[0].attachments[0].path), sent.userData.processedPhotoId);
});

test('a visit without a photo, and one that skips the feedback questions', async () => {
    const noPhoto = await visit({ photo: null });
    assert.deepEqual(noPhoto.metadata, expectedRow(noPhoto.sent));
    assert.deepEqual([noPhoto.metadata.photoSkipped, noPhoto.metadata.captureMode, noPhoto.row.photoPath, noPhoto.row.processedPhotoPath], [true, 'none', null, null]);
    const skipped = await visit({ answers: null, photo: null });
    assert.deepEqual(skipped.metadata, expectedRow(skipped.sent));
    assert.deepEqual([skipped.sent.userData.feedbackSkipped, skipped.answers], [true, []]);
});

test('a boomerang is saved as a GIF', async () => {
    const frame = async (r) => `data:image/png;base64,${(await sharp({ create: { width: 8, height: 8, channels: 3, background: { r, g: 90, b: 60 } } }).png().toBuffer()).toString('base64')}`;
    const frames = [await frame(10), await frame(120), await frame(240)];
    const { sent, metadata, row, kiosk } = await visit({ photo: { raw: frames[1], frames } });
    assert.deepEqual(metadata, expectedRow(sent));
    assert.deepEqual([metadata.captureMode, metadata.boomerangQuality], ['boomerang', 'medium']);
    assert.match(row.processedPhotoPath, /\.gif$/);
    assert.equal((await sharp(path.join(kiosk.uploads, row.processedPhotoPath)).metadata()).format, 'gif');
});

test('a tablet that uploads its photo, and the VIP tablet', async () => {
    const mobile = await visit({ device: 'mobile' });
    assert.deepEqual(mobile.metadata, expectedRow(mobile.sent));
    assert.equal(mobile.metadata.device, 'mobile');
    const vip = await visit({ settings: (config) => { config.contentSettings.vipTabletIp = '172.20.100.7'; }, ip: '::ffff:172.20.100.7' });
    assert.deepEqual(vip.metadata, expectedRow(vip.sent, true));
});

test('names and answers in every language of the page, with emoji', async () => {
    const words = { ms: ['Siti binti Ahmad', 'Dinding itu cantik'], zh: ['陈美玲', '互动墙很有趣'], ta: ['கவிதா முருகன்', 'சுவர் மிகவும் அழகாக இருந்தது'], en: ["Zoë O'Neil \u{1F600}", 'Loved it \u{1F333}\nThank you'] };
    for (const [language, [name, answer]] of Object.entries(words)) {
        const { sent, metadata, answers, user } = await visit({ name, answers: [{ id: 1, type: 'rating', answer: '4' }, { id: 2, type: 'text', answer }, { id: 3, type: 'text', answer: '' }] });
        assert.deepEqual(metadata, expectedRow(sent), language);
        assert.deepEqual(answers, [[1, '4'], [2, answer]], language);
        assert.deepEqual([user.name, metadata.likedFeedback, metadata.improvementFeedback], [name, answer, ''], language);
    }
});

test('all fifteen pledges together, in a kiosk that allows more than one', async () => {
    const all = Array.from({ length: 15 }, (_, i) => i);
    const { sent, metadata, row, kiosk } = await visit({ settings: (config) => { config.contentSettings.allowMultiplePledges = true; }, pledges: all });
    assert.equal(kiosk.config.contentSettings.pledgePresets.length, 15);
    assert.deepEqual(metadata, expectedRow(sent));
    assert.equal(row.comment.split('\n').length, 15);
});

test('no name, no email and no photo feature, when the settings allow it', async () => {
    const settings = (config) => {
        Object.assign(config.validationRules, { nameRequired: false, emailRequired: false, photoRequired: false });
        Object.assign(config.featureFlags, { cameraCaptureEnabled: false, photoUploadEnabled: false });
    };
    const { sent, metadata, user, kiosk } = await visit({ settings, name: '', email: '', photo: undefined, before: (page) => { page.photo = () => {}; } });
    assert.deepEqual(metadata, expectedRow(sent));
    assert.deepEqual(user, { name: '', email: null });
    assert.deepEqual(kiosk.mails, []);
    // a page that leaves the name out or sends null: the name column takes no empty value, so it is saved as a blank name
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    for (const name of [undefined, null]) {
        const answer = await request(kiosk, 'POST', SUBMIT, { body: { userData: { name, pledge: preset.text, pledgeTopic: preset.topic } } });
        assert.equal(answer.status, 200, answer.text);
    }
    assert.deepEqual(savedUsers(kiosk).slice(1).map((saved) => saved.name), ['', '']);
});

test('a very long answer is cut, and the visitor still gets the thank you page', async () => {
    const answer = 'word '.repeat(20000);
    const { metadata, answers, row } = await visit({ answers: [{ id: 2, type: 'text', answer }, { id: 3, type: 'text', answer }] });
    assert.deepEqual(answers.map(([id, text]) => [id, text.length]), [[2, 20000], [3, 20000]]);
    assert.equal(metadata.likedFeedback, answer.slice(0, 4000));
    assert.ok(row.metadataBytes < 65535);
});

test('the largest values a form may hold still fit the row, with characters that take the most room', async () => {
    const kiosk = kioskWith({ settings: (config) => { config.contentSettings.allowMultiplePledges = true; } });
    const presets = kiosk.config.contentSettings.pledgePresets;
    for (const character of ['\u0001', '\ude00', '\u9648']) { // JSON writes the first two with 6 bytes each
        const short = character.repeat(100);
        const long = character.repeat(30000);
        const userData = {
            name: 'Ann', email: 'ann@example.com', pledge: presets.map((p) => p.text).join('\n'), pledgePresetIds: presets.map((p) => p.id), pledgeTopics: [...new Set(presets.map((p) => p.topic))],
            photoSkipped: true, answers: { 2: long, 3: long }, q2: long, q3: long, captureMode: short, selectedFaceAccessory: short, beautyFilterStrength: short, boomerangQuality: short, classGroup: short
        };
        assert.equal((await request(kiosk, 'POST', SUBMIT, { body: { userData, device: short, theme: short } })).status, 200);
        const { metadata, metadataBytes } = savedFeedback(kiosk).at(-1);
        assert.deepEqual([metadata.likedFeedback.length, metadata.classGroup.length], [4000, 100]);
        assert.ok(metadataBytes <= 65535, `${metadataBytes} bytes`);
        const saved = savedAnswers(kiosk).at(-1)[1];
        assert.ok(saved.length === 20000 && Buffer.byteLength(saved) <= 65535, `${saved.length} characters, ${Buffer.byteLength(saved)} bytes`);
    }
});

test('a page that sends only the pledge text and its topic still signs off', async () => {
    const kiosk = kioskWith();
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const body = { userData: { name: 'Ann', email: 'ann@example.com', pledge: preset.text, pledgeTopic: preset.topic, answers: { 1: 5 }, photoSkipped: true }, device: 'kiosk', theme: 'nature' };
    assert.equal((await request(kiosk, 'POST', SUBMIT, { body })).status, 200);
    assert.deepEqual([savedAnswers(kiosk), savedFeedback(kiosk)[0].metadata.pledgeTopics], [[[1, '5']], [preset.topic]]);
});
// <Jun Kai end>
