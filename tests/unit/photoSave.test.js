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
// <Jun Kai end>
