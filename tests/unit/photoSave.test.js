// Owner: Role 3, Jun Kai.
// Unit tests for a picture of a visitor that the server cannot save: through the real routes, with a temp uploads folder.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { create, request } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};
const kiosk = create();
test.after(() => kiosk.remove());

const PICTURE = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const WORDS = 'Your photo could not be saved, but your answers are still here. Go back and continue without a photo, or ask a staff member.';
const ROUTES = [['photos', '/api/feedback/save-photo'], ['processed', '/api/feedback/save-processed-photo']];
const send = (address) => request(kiosk, 'POST', address, { body: { photo: PICTURE, userName: 'Siti', device: 'desktop', theme: 'nature' } });

for (const [name, address] of ROUTES) {
    const folder = path.join(kiosk.uploads, name);
    test(`${name}: a folder that somebody deleted while the server runs is made again`, async () => {
        fs.rmSync(folder, { recursive: true });
        const answer = await send(address);
        assert.equal(answer.status, 200, answer.text);
        assert.deepEqual(fs.readdirSync(folder), [answer.body.filename]);
    });

    test(`${name}: a picture that cannot be saved tells the visitor how to go on without it`, async (t) => {
        const write = t.mock.method(fs, 'writeFileSync', () => { throw Object.assign(new Error(`ENOSPC: no space left on device, write '${folder}'`), { code: 'ENOSPC' }); });
        const answer = await send(address);
        write.mock.restore();
        assert.ok(write.mock.callCount() >= 1, 'the disk refused the write');
        assert.deepEqual([answer.status, answer.body], [500, { error: WORDS }]);
    });
}

test('the sign off check of the running server tries the two folders that these routes write into', (t) => {
    const saveCheck = require('../../backend/features/maintenance/saveCheck'), runner = require('../../backend/features/maintenance/runner');
    let given = null;
    t.mock.method(saveCheck, 'createSaveCheck', (options) => { given = options; throw new Error('enough'); });
    assert.throws(() => runner.startOnServer({ port: 1, host: '127.0.0.1' }), /enough/);
    assert.deepEqual(given.photoFolders, ROUTES.map(([name]) => path.join(kiosk.uploads, name)));
});
// A picture with the first bytes of a PNG and exactly this size
const pictureOf = (bytes) => { const data = Buffer.alloc(bytes, 7); Buffer.from('89504e470d0a1a0a', 'hex').copy(data); return `data:image/png;base64,${data.toString('base64')}`; };
const MB = 1024 * 1024;
const hand = (address, bytes) => request(kiosk, 'POST', address, { body: { photo: pictureOf(Math.round(bytes)), userName: 'Siti', device: 'mobile', theme: 'nature', captureMode: 'photo', expectedFormat: 'png' } });

for (const [name, address] of ROUTES) {
    const folder = path.join(kiosk.uploads, name), says = name === 'photos' ? 'Photo' : 'Processed photo';
    // a photo of 4.7 MB became a PNG of 6.2 MB in the page, and 8.4 MB is the most that the page can make
    test(`${name}: what the page makes of a file that it accepted is saved, also when it is larger than the file`, async () => {
        for (const mb of [5, 5.01, 6.2, 8.4]) {
            const answer = await hand(address, mb * MB);
            assert.equal(answer.status, 200, `${mb} MB: ${answer.text}`);
            assert.equal(fs.statSync(path.join(folder, answer.body.filename)).size, Math.round(mb * MB));
        }
    });

    test(`${name}: the limit is twice the photo size of Kiosk Settings, and one byte more is not written`, async (t) => {
        const { validationRules } = kiosk.config, before = validationRules.maxPhotoFileSizeMb;
        t.after(() => { validationRules.maxPhotoFileSizeMb = before; });
        for (const [setting, most] of [[5, 10], [8, 16], ['6', 12], [0, 10], ['', 10], [undefined, 10]]) {
            validationRules.maxPhotoFileSizeMb = setting;
            assert.equal((await hand(address, most * MB)).status, 200, `setting ${setting}`);
            const files = fs.readdirSync(folder).length, over = await hand(address, most * MB + 1);
            assert.deepEqual([over.status, over.body, fs.readdirSync(folder).length], [400, { error: `${says} exceeds ${most}MB limit` }, files], `setting ${setting}`);
        }
    });
}

test('the page makes no picture that is larger than this limit', () => {
    const read = (file) => fs.readFileSync(path.join(__dirname, '../../frontend/feedback/js', file), 'utf8');
    const side = Number(/const maxProcessedDimension = (\d+);/.exec(read('photo.js'))[1]);
    const frames = [.../deviceDimensions = \{([^;]+)\};/.exec(read('overlays.js'))[1].matchAll(/width: (\d+), height: (\d+)/g)].map(([, width, height]) => width * height);
    assert.deepEqual([side, frames], [1600, [1920 * 1080, 1080 * 1350]], 'the page makes pictures of another size now: measure again how many MB they have');
    // Chrome needs 3.45 bytes for a pixel when every pixel is random, and no picture needs more. The smallest setting is 5
    assert.ok(Math.max(side * side, ...frames) * 3.45 < 2 * 5 * MB);
});
// <Jun Kai end>
