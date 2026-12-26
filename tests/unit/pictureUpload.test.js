// Owner: Role 3, Jun Kai.
// Unit tests for the pictures that staff upload for the kiosk (backend/features/admin/pictureUpload.js): one that could not
// be saved does not stay in its folder and is in no list. The real routes run in a small express app with a temporary
// folder; the full disk is a write that is refused. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');

for (const say of ['log', 'debug', 'warn', 'error']) console[say] = () => {};

const paths = require('../../backend/core/paths');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-picture-'));
paths.UPLOADS = path.join(HOME, 'uploads');
paths.ASSETS = path.join(HOME, 'assets');
paths.CACHE = path.join(HOME, 'cache');
paths.dataFile = (name) => path.join(HOME, name);
const say = (sql, params, done) => setImmediate(() => done && done(null, []));
const pool = { on() {}, query: say, promise: () => ({ query: async () => [[]] }), getConnection: (done) => setImmediate(done, new Error('none')) };
const file = require.resolve('../../backend/core/db');
require.cache[file] = { id: file, filename: file, loaded: true, exports: { get: say, all: say, run: say, query: say, pool, sidePool: () => pool, pools: () => [['main', pool]], onNewPool() {}, withTransaction() {} } };
const settings = require('../../backend/features/parameters/store');

const app = express();
app.use((req, res, next) => { req.session = { user: { id: 1, username: 'staff', role: 'system_admin' } }; next(); });
app.use('/api/admin', require('../../backend/features/admin/routes'));
const server = http.createServer(app);
let base;
test.before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}/api/admin`;
});
test.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(HOME, { recursive: true, force: true });
});

const PLACES = [ // route, field, folder, list, the list's name in the answer
    ['/parameters/leaf', 'leaf', 'Tree/leaf', '/parameters/leaf/list', 'leafImages'],
    ['/parameters/vip-leaf', 'vipLeaf', 'Tree/vip-leaf', '/parameters/vip-leaf/list', 'vipLeafImages'],
    ['/parameters/tree-background/upload', 'background', 'Tree/background', '/parameters/tree-background/list', 'backgroundImages'],
    ['/parameters/background', 'background', 'backgrounds']
];
const inside = (folder) => { try { return fs.readdirSync(path.join(paths.ASSETS, folder)); } catch { return []; } };
async function send(route, ...fields) {
    const form = new FormData();
    for (const [name, value] of fields) form.append(name, ...(name === 'theme_id' || name === 'display_name' ? [value] : [new Blob([value], { type: 'image/png' }), 'a.png']));
    const res = await fetch(base + route, { method: 'POST', body: form });
    return { status: res.status, ...await res.json() };
}
// every write of an upload is refused after its file was made, as on a full disk
function refuseWrites(t, code) {
    const real = fs.createWriteStream;
    const refused = Object.assign(new Error(`${code}: told to fail, write`), { code, syscall: 'write' });
    return t.mock.method(fs, 'createWriteStream', (name) => real(name, { fs: { open: fs.open, close: fs.close, write: (...args) => args.at(-1)(refused), writev: (...args) => args.at(-1)(refused) } }));
}

test('a picture that cannot be written leaves no empty file behind, and staff read why', async (t) => {
    const full = refuseWrites(t, 'ENOSPC');
    for (const [route, field, folder] of PLACES) {
        const answer = await send(route, [field, 'a picture']);
        assert.deepEqual([answer.status, answer.error], [400, 'The file could not be saved, because the disk is full.'], route);
        assert.deepEqual(inside(folder), [], route);
    }
    const frame = [['theme_id', 'forest'], ['display_name', 'Frame'], ['desktop_file', 'a picture'], ['mobile_file', 'a picture']];
    assert.equal((await send('/overlays', ...frame)).error, 'The file could not be saved, because the disk is full.');
    assert.deepEqual([inside('overlays/DesktopOverlay'), inside('overlays/MobileOverlay')], [[], []]);
    assert.equal(full.mock.callCount() > 4, true, 'the writes were really refused');
    full.mock.restore();
    refuseWrites(t, 'EPERM');
    assert.equal((await send(...['/parameters/leaf', ['leaf', 'a picture']])).error, 'The file could not be saved, because Windows did not allow it. Try again in a minute.');
    assert.equal((await send('/parameters/leaf', ['other', 'a picture'])).error, 'Unexpected file field', 'any other reason stays as it is');
});

test('a picture whose setting cannot be saved is removed again, a saved one stays and is flushed first', async (t) => {
    const flushed = t.mock.method(fs, 'fsync');
    for (const [route, field, folder] of PLACES) {
        const before = flushed.mock.callCount();
        let seen;
        const save = t.mock.method(settings, 'writeParametersConfig', () => { seen = [inside(folder).length, flushed.mock.callCount() - before]; return false; });
        assert.equal((await send(route, [field, 'a picture'])).status, 500, route);
        assert.deepEqual([seen, inside(folder)], [[1, 1], []], `${route}: on the disk before the settings name it, gone when they do not`);
        save.mock.mockImplementation(() => { throw new Error('the disk is full'); });
        assert.equal((await send(route, [field, 'a picture'])).status, 500, route);
        assert.deepEqual(inside(folder), [], route);
        save.mock.mockImplementation(() => true);
        assert.equal((await send(route, [field, 'a picture'])).status, 200, route);
        assert.equal(fs.readFileSync(path.join(paths.ASSETS, folder, inside(folder)[0]), 'utf8'), 'a picture', route);
        save.mock.restore();
    }
});

test('only a picture below the folder of the pictures is ever deleted', (t) => {
    t.mock.method(settings, 'writeParametersConfig', () => false);
    const beside = `${paths.ASSETS}-other.png`, up = path.join(paths.ASSETS, '..', 'up.png'), own = path.join(paths.ASSETS, 'own.png');
    for (const one of [beside, up, own]) {
        fs.writeFileSync(one, 'x');
        assert.equal(require('../../backend/features/admin/pictureUpload').saveWithPicture({}, { path: one }), false);
    }
    assert.deepEqual([beside, up, own].map((one) => fs.existsSync(one)), [true, true, false]);
});

test('an empty file from an earlier upload is not offered in a list', async () => {
    for (const [, , folder, list, name] of PLACES.filter((place) => place[3])) {
        const there = path.join(paths.ASSETS, folder);
        fs.rmSync(there, { recursive: true, force: true });
        fs.mkdirSync(there, { recursive: true });
        fs.writeFileSync(path.join(there, 'whole.png'), 'a picture');
        fs.writeFileSync(path.join(there, 'empty.png'), '');
        const answer = await (await fetch(base + list)).json();
        assert.deepEqual(answer[name].map((one) => one.filename), ['whole.png'], list);
    }
});
// <Jun Kai end>
