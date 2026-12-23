// Owner: Role 3, Jun Kai.
// Unit tests for the small pictures of the Feedback list (backend/features/admin/photoThumb.js): which files are read, how
// large a photo may be, how many are made at a time, and that a photo can be deleted afterwards. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sharp = require('sharp');
const paths = require('../../backend/core/paths');

const UPLOADS = fs.mkdtempSync(path.join(os.tmpdir(), 'photo-thumb-'));
paths.UPLOADS = UPLOADS;
fs.mkdirSync(path.join(UPLOADS, 'photos'));
test.after(() => fs.rmSync(UPLOADS, { recursive: true, force: true }));

// the database only knows which file a record names: record 1 the first one, record 2 the second
const files = [];
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { get: (sql, [id], callback) => setImmediate(callback, null, { rel: files[id - 1] }) } };

// sharp as it is, and what it was given. With making set, a small picture is only finished when a test says so
const given = [];
let making = null;
require.cache[require.resolve('sharp')].exports = (input, options) => {
    given.push(input);
    if (!making) return sharp(input, options);
    const picture = { rotate: () => picture, resize: () => picture, webp: () => picture };
    picture.toBuffer = () => new Promise((resolve, reject) => { making.push({ finish: () => resolve(Buffer.from('small')), fail: () => reject(new Error('a broken photo')) }); });
    return picture;
};
// how often more than the first bytes of a file are read, and how many files are open right now
let whole = 0;
let opened = 0;
const open = fs.promises.open;
fs.promises.open = async (...args) => {
    const handle = await open(...args);
    const { readFile, close } = handle;
    opened++;
    handle.readFile = (...rest) => { whole++; return readFile.apply(handle, rest); };
    handle.close = () => { opened--; return close.call(handle); };
    return handle;
};
const { handler } = require('../../backend/features/admin/photoThumb');

const flat = (type, background = '#789') => sharp({ create: { width: 160, height: 90, channels: 3, background } }).toFormat(type).toBuffer();
// every photo is called .png, whatever it is. Gives the number of its record
const put = (bytes) => { const rel = `photos/${files.length + 1}.png`; fs.writeFileSync(path.join(UPLOADS, rel), bytes); return files.push(rel); };
const fileOf = (id) => path.join(UPLOADS, files[id - 1]);
const ask = (id) => new Promise((resolve) => {
    let status = 200;
    const res = {
        set: () => res, type: () => res, status: (code) => { status = code; return res; },
        json: (body) => resolve({ status, body }), send: (picture) => resolve({ status, picture }), end: () => resolve({ status })
    };
    handler({ params: { id: String(id), kind: 'raw' }, headers: {} }, res);
});
test.afterEach(() => { making = null; });
const unreadable = { status: 404, body: { success: false, error: 'The photo could not be read' } };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('only a real PNG, JPEG or GIF is read, and only the first bytes of any other file, whatever it is called', async () => {
    for (const type of ['png', 'jpeg', 'gif']) {
        const answer = await ask(put(await flat(type)));
        assert.equal(answer.status, 200, type);
        const { format, width, height } = await sharp(answer.picture).metadata();
        assert.deepEqual([format, width, height], ['webp', 96, 96], type);
    }
    given.length = 0;
    whole = 0;
    const drawing = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="90"><rect width="160" height="90" fill="red"/></svg>');
    for (const [kind, bytes] of Object.entries({ drawing, webp: await flat('webp'), text: Buffer.from('hello'), nothing: Buffer.alloc(0) })) {
        assert.deepEqual(await ask(put(bytes)), unreadable, kind);
    }
    assert.deepEqual([given, whole], [[], 0]);
    const gone = put(await flat('png'));
    fs.unlinkSync(fileOf(gone));
    assert.deepEqual(await ask(gone), { status: 404, body: { success: false, error: 'The photo file is missing' } });
});

test('a photo may have 65 million pixels, more than phones and cameras normally take, and a larger one is not read', async () => {
    const large = (height) => sharp({ create: { width: 8125, height, channels: 3, background: '#789' } }).greyscale().png({ compressionLevel: 1 }).toBuffer();
    assert.equal((await ask(put(await large(8000)))).status, 200);
    assert.deepEqual(await ask(put(await large(8001))), unreadable);
});

test('a photo with far more parts than a real one has is not read', async () => {
    // the bytes a part starts with, put behind the picture, where they change nothing in it. The picture has one part itself
    const behind = async (type, start, times) => Buffer.concat([await flat(type), Buffer.from(start.repeat(times), 'hex')]);
    assert.equal((await ask(put(await behind('jpeg', 'ffda', 199)))).status, 200);
    assert.deepEqual(await ask(put(await behind('jpeg', 'ffda', 200))), unreadable);
    assert.equal((await ask(put(await behind('gif', '002c', 9999)))).status, 200);
    assert.deepEqual(await ask(put(await behind('gif', '002c', 10000))), unreadable);
});

test('one small picture is made at a time, and one that is already there does not wait', async () => {
    const ready = put(await flat('png'));
    assert.equal((await ask(ready)).status, 200);
    making = [];
    const started = async (count) => { for (let i = 0; i < 2000 && making.length < count; i++) await wait(1); await wait(40); return making.length; };
    const three = [];
    for (let i = 0; i < 3; i++) three.push(ask(put(await flat('png'))));
    assert.equal(await started(1), 1);
    assert.equal((await ask(ready)).status, 200);
    making[0].finish();
    assert.equal(await started(2), 2);
    making[1].fail(); // one that fails lets the next one in too
    assert.equal(await started(3), 3);
    making[2].finish();
    assert.deepEqual((await Promise.all(three)).map((answer) => answer.status).sort(), [200, 200, 404]);
    // the same picture asked for twice at once is made once
    const same = put(await flat('png'));
    const both = [ask(same), ask(same)];
    assert.equal(await started(4), 4);
    making[3].finish();
    assert.deepEqual((await Promise.all(both)).map((answer) => answer.status), [200, 200]);
    assert.equal(making.length, 4);
});

test('the small picture of a photo is kept, and made again when the photo was replaced', async () => {
    const id = put(await flat('png'));
    const { picture } = await ask(id);
    assert.equal((await ask(id)).picture, picture);
    fs.writeFileSync(fileOf(id), await flat('jpeg', '#987'));
    assert.notDeepEqual((await ask(id)).picture, picture);
});

test('a photo can be deleted after its small picture was made, a boomerang too', async () => {
    const boomerang = await sharp([await flat('png'), await flat('png', '#987')], { join: { animated: true } }).gif().toBuffer();
    for (const bytes of [await flat('png'), await flat('jpeg'), boomerang]) {
        const id = put(bytes);
        assert.equal((await ask(id)).status, 200);
        fs.unlinkSync(fileOf(id)); // Windows does not delete a file that is still open
    }
    assert.deepEqual([sharp.cache().files.current, opened], [0, 0], 'no file is left open, one that was not read neither');
});
// <Jun Kai end>
