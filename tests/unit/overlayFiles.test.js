// Owner: Role 3, Jun Kai.
// Unit tests for the pictures of a photo frame (POST /api/admin/overlays): a refused upload must not touch the files of a
// frame that visitors use. The real route runs in a small express app, with a stand in for MySQL and a temporary folder.
// Run: npm run test:unit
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
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-overlay-files-'));
paths.UPLOADS = path.join(HOME, 'uploads');
paths.ASSETS = path.join(HOME, 'deep', 'er', 'assets');
paths.CACHE = path.join(HOME, 'cache');
paths.dataFile = (name) => path.join(HOME, name);
const DESKTOP = path.join(paths.ASSETS, 'overlays', 'DesktopOverlay'), MOBILE = path.join(paths.ASSETS, 'overlays', 'MobileOverlay');

const NOW = 1798282800000; // part of the name of a new picture
let frames, deleteFails;
function ask(sql, params) {
    if (/FROM admin_users/.test(sql)) return { id: 1, username: params[0], role: 'system_admin' };
    if (/information_schema/.test(sql)) return { name: 'overlays' };
    if (/COUNT\(/.test(sql)) return { count: frames.length };
    if (/MAX\(/.test(sql)) return { max_order: frames.length };
    if (/FROM overlays WHERE theme_id/.test(sql)) return frames.find((one) => one.theme_id === params[0]);
    throw new Error('unknown question: ' + sql);
}
const db = {
    get: (sql, params, done) => setImmediate(() => done(null, ask(sql, params))),
    all: (sql, params, done) => setImmediate(() => done(null, [])),
    query: (sql, params, done) => setImmediate(() => done && done(null, [])),
    run(sql, params, done) {
        setImmediate(() => {
            if (/^\s*DELETE FROM overlays/.test(sql)) {
                if (deleteFails) return done.call({}, new Error('gone'));
                frames = frames.filter((one) => one.id !== params[0]);
                return done.call({ changes: 1 }, null);
            }
            assert.match(sql, /INSERT INTO overlays/);
            const [display_name, theme_id, desktop_filename, mobile_filename] = params;
            if (frames.some((one) => one.theme_id === theme_id)) return done.call({}, Object.assign(new Error('Duplicate entry'), { code: 'ER_DUP_ENTRY' }));
            const id = 9 + frames.length;
            frames.push({ id, display_name, theme_id, desktop_filename, mobile_filename });
            return done.call({ lastID: id }, null);
        });
    }
};
const pool = { on() {}, query: db.query, promise: () => ({ query: async () => [[]] }), getConnection: (done) => setImmediate(done, new Error('none')) };
const file = require.resolve('../../backend/core/db');
require.cache[file] = { id: file, filename: file, loaded: true, exports: { ...db, pool, sidePool: () => pool, pools: () => [['main', pool]], onNewPool() {}, withTransaction: (work, done) => work(db, done) } };

const app = express();
app.use((req, res, next) => { req.session = { user: { id: 1, username: 'staff', role: 'system_admin' } }; next(); });
app.use('/api/admin', require('../../backend/features/admin/routes'));
const server = http.createServer(app);
let base;
test.before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(HOME, { recursive: true, force: true });
});
test.beforeEach((t) => {
    t.mock.method(Date, 'now', () => NOW);
    fs.rmSync(path.join(HOME, 'deep'), { recursive: true, force: true });
    for (const folder of [DESKTOP, MOBILE]) fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(DESKTOP, 'oceanThemeDesktop.png'), 'live desktop');
    fs.writeFileSync(path.join(MOBILE, 'oceanThemeMobile.png'), 'live mobile');
    frames = [{ id: 9, display_name: 'Ocean', theme_id: 'ocean' }];
    deleteFails = false;
});

const LIVE = { 'DesktopOverlay/oceanThemeDesktop.png': 'live desktop', 'MobileOverlay/oceanThemeMobile.png': 'live mobile' };
// every file below the temporary "deep" folder with its text, so one that lands outside of the two folders is seen too
const all = () => Object.fromEntries(fs.readdirSync(path.join(HOME, 'deep'), { recursive: true, withFileTypes: true }).filter((one) => one.isFile()).map((one) => {
    const full = path.join(one.parentPath || one.path, one.name);
    return [path.relative(path.join(paths.ASSETS, 'overlays'), full).split(path.sep).join('/'), fs.readFileSync(full, 'utf8')];
}));
async function add(theme, { desktop = 'new desktop', mobile = 'new mobile', idLast = false, gif = false } = {}) {
    const form = new FormData();
    const picture = (text) => new Blob([text], { type: gif ? 'image/gif' : 'image/png' });
    if (!idLast) form.append('theme_id', theme);
    form.append('display_name', 'Frame');
    form.append('desktop_file', picture(desktop), gif ? 'a.GIF' : 'a.png');
    if (mobile !== null) form.append('mobile_file', picture(mobile), gif ? 'b.gif' : 'b.png');
    if (idLast) form.append('theme_id', theme);
    const res = await fetch(base + '/api/admin/overlays', { method: 'POST', body: form });
    return { status: res.status, answer: await res.json() };
}

test('a new frame gets two files of its own, never under the name of one that comes with the kiosk, and the answer names them', async () => {
    const { status, answer } = await add('forest');
    assert.equal(status, 200);
    assert.equal(answer.overlay.id, 10);
    assert.equal(answer.overlay.desktop_filename, '/assets/overlays/DesktopOverlay/forestThemeDesktop-1798282800000.png');
    assert.equal(answer.overlay.mobile_filename, '/assets/overlays/MobileOverlay/forestThemeMobile-1798282800000.png');
    assert.deepEqual(all(), { ...LIVE, 'DesktopOverlay/forestThemeDesktop-1798282800000.png': 'new desktop', 'MobileOverlay/forestThemeMobile-1798282800000.png': 'new mobile' });
});
test('the theme id may come after the pictures, and a GIF keeps its ending', async () => {
    assert.equal((await add('forest', { idLast: true, gif: true })).status, 200);
    assert.deepEqual(all(), { ...LIVE, 'DesktopOverlay/forestThemeDesktop-1798282800000.gif': 'new desktop', 'MobileOverlay/forestThemeMobile-1798282800000.gif': 'new mobile' });
});
test('a theme id that exists is refused, and the frame in use keeps its files', async () => {
    const { status, answer } = await add('ocean');
    assert.equal(status, 400);
    assert.match(answer.error, /already exists/);
    assert.deepEqual(all(), LIVE);
});
test('a refused picture leaves the frame in use alone: too large, or one of the two is missing', async () => {
    assert.equal((await add('ocean', { mobile: 'x'.repeat(10 * 1024 * 1024 + 1) })).status, 400);
    assert.deepEqual(all(), LIVE);
    assert.equal((await add('ocean', { mobile: null })).status, 400);
    assert.deepEqual(all(), LIVE);
});
test('a theme id with a path in it writes nothing outside of the two folders, and nothing stays', async () => {
    for (const theme of ['../../../../out', '../DesktopOverlay/ocean', 'Ocean', '']) {
        assert.equal((await add(theme)).status, 400, theme);
        assert.deepEqual(all(), LIVE, theme);
    }
});
test('two admins add the same theme id at the same moment: one frame, with the pictures of one of them', async () => {
    const both = await Promise.all([add('forest', { desktop: 'A', mobile: 'A' }), add('forest', { desktop: 'B', mobile: 'B' })]);
    assert.deepEqual(both.map((one) => one.status === 200).sort(), [false, true]);
    const winner = both[0].status === 200 ? 'A' : 'B';
    assert.deepEqual(all(), { ...LIVE, 'DesktopOverlay/forestThemeDesktop-1798282800000.png': winner, 'MobileOverlay/forestThemeMobile-1798282800000.png': winner });
    assert.equal(frames.length, 2);
});
test('pictures that cannot be put in place take the frame back, and the answer says what stands in the list', async () => {
    fs.mkdirSync(path.join(MOBILE, 'forestThemeMobile-1798282800000.png', 'x'), { recursive: true }); // the second move fails
    const { status, answer } = await add('forest');
    assert.equal(status, 500);
    assert.match(answer.error, /was not added/);
    assert.equal(frames.length, 1);
    assert.deepEqual(all(), LIVE);
    deleteFails = true;
    assert.match((await add('forest')).answer.error, /stands in the list/);
    assert.deepEqual(all(), LIVE);
});
// <Jun Kai end>
