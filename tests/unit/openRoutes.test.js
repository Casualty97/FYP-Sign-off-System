// Owner: Role 3, Jun Kai.
// Unit tests for what the open feedback routes answer and what the admin picture uploads store. The real routers run in
// a small express app on a free port. MySQL and the mail library are stand ins, and every file goes to a new temporary
// folder. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');

for (const say of ['log', 'debug', 'warn', 'error']) console[say] = () => {}; // the routes print a line for each step

const paths = require('../../backend/core/paths');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-open-routes-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
paths.UPLOADS = path.join(HOME, 'uploads');
paths.ASSETS = path.join(HOME, 'assets');
paths.dataFile = (name) => path.join(HOME, name);
fs.copyFileSync(path.join(paths.DEFAULTS, 'parametersConfig.json'), paths.dataFile('parametersConfig.json'));

const standIn = (name, exports) => {
    const file = require.resolve(name);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
standIn('nodemailer', { createTransport: () => ({ verify: (done) => done && done(null, true), sendMail() { throw new Error('no mail in a test'); } }) });
let fault = null; // { at, err }: the statements that match at get this error instead of an answer
const faultOf = (sql) => (fault && fault.at.test(sql) ? fault.err : null);
const ask = (sql, params, callback) => setImmediate(() => typeof callback === 'function' && callback.call({ lastID: 1, changes: 1 }, faultOf(sql), []));
const pool = { on() {}, query: ask, promise: () => ({ query: async () => [[]] }), getConnection() {} };
standIn('../../backend/core/db', {
    pool, get: ask, all: ask, run: ask, query: ask,
    withTransaction(work, done) { done(faultOf('transaction') || new Error('not used here')); }, sidePool: () => pool, pools: () => [['main', pool]], onNewPool() {}
});

const emailService = require('../../backend/features/email/service');
let mailChecks = 0;
emailService.checkEmailService = async () => { mailChecks++; return { available: true, sender: 'kiosk@example.test' }; };

const app = express();
app.use(express.json({ limit: '50mb' }));
app.use((req, res, next) => { req.session = { user: req.get('x-admin') ? { id: 1, username: 'staff', role: 'system_admin' } : undefined }; next(); });
app.use('/api/feedback', require('../../backend/features/feedback/routes'));
const tree = require('../../backend/features/tree/routes');
tree.setDatabase({ all: ask, get: ask, run: ask, query: ask });
const OPEN = [['/api/feedback', require('../../backend/features/feedback/routes')], ['/api/tree', tree.router], ['/api/pledgeboard', require('../../backend/features/pledgeboard/routes')],
    ['/api/pulse', require('../../backend/features/pulse/routes')], ['/api/health', require('../../backend/features/health/publicRoutes')]];
for (const [address, router] of OPEN.slice(1)) app.use(address, router);
app.use('/api/admin/data-export', require('../../backend/features/archive/exportRoutes'));
app.use('/api/admin', require('../../backend/features/admin/routes'));
const server = http.createServer(app);
let base;
test.before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => server.close(resolve)));

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const send = async (route, body) => {
    const res = await fetch(base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, text: await res.text() };
};

test('nobody without a sign-in can make the kiosk log in at the mail provider', async () => {
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await fetch(`${base}/api/feedback/email-status`)).status);
    assert.equal(mailChecks, 0, 'logins at the mail provider');
    assert.deepEqual([...new Set(statuses)], [404]);
    const list = await (await fetch(`${base}/api/feedback/`)).json();
    assert.equal(list.success, true);
    assert.equal(JSON.stringify(list).includes('email-status'), false, 'the list of routes does not name it either');
});

test('the route of the languages file that does not exist is gone', async () => {
    const res = await fetch(`${base}/api/feedback/languages/languages.json`);
    assert.equal(res.status, 404);
    assert.match(await res.text(), /Cannot GET/, 'no route takes it, instead of a file that is not found');
});

for (const [route, folder, more] of [
    ['/api/feedback/save-photo', 'photos', {}],
    ['/api/feedback/save-processed-photo', 'processed', { theme: 'nature' }]
]) {
    test(`${route} answers with the name of the picture and never with a folder of the server`, async () => {
        const { status, text } = await send(route, { photo: PNG, userName: 'Mei Lin', device: 'kiosk', ...more });
        assert.equal(status, 200, text);
        const answer = JSON.parse(text);
        assert.ok(fs.existsSync(path.join(paths.UPLOADS, folder, answer.filename)), 'the picture is saved under that name');
        assert.equal(answer.photoId || answer.processedPhotoId, answer.filename, 'what the page sends back with the feedback');
        assert.equal('filepath' in answer, false);
        assert.equal(text.includes(path.basename(HOME)), false, 'no part of the folder path');
    });
}

// every open route that sent the text of an error on: what goes wrong, what the answer has to be
const REPORT = { type: 'lost', item: 'Umbrella', location: 'Hall', contact: 'mei@example.test' };
const [PRESET] = JSON.parse(fs.readFileSync(paths.dataFile('parametersConfig.json'), 'utf8')).contentSettings.pledgePresets;
const FORM = { userData: { name: 'Mei Lin', email: 'mei@example.test', pledge: PRESET.text, pledgeTopic: PRESET.topic, photoSkipped: true }, device: 'kiosk', theme: 'nature' };
const refusedAt = (at, mark) => ({ at, err: Object.assign(new Error('connect ECONNREFUSED 10.9.8.7:3307'), mark) });
const DOWN = { code: 'ECONNREFUSED' }, CLOSED = { fatal: true };
const NOT_SAVED = { success: false, error: 'The report could not be saved. Please try again, or tell a staff member.' };
const NO_OVERLAYS = { success: false, error: 'The overlays could not be loaded. Please try again.' };
const NO_FEEDBACK = { success: false, message: 'Feedback could not be submitted. Please try again.', error: 'The feedback could not be saved.' };
for (const [name, route, body, at, mark, status, expected] of [
    ['a report while the database is down', 'lost-found', { report: REPORT }, /lost_found/, DOWN, 400, NOT_SAVED],
    ['a report on a closed connection', 'lost-found', { report: REPORT }, /lost_found/, CLOSED, 400, NOT_SAVED],
    ['the feedback while the database is down', 'submit-feedback', FORM, /./, DOWN, 500, NO_FEEDBACK],
    ['the overlays, the first question', 'overlays', null, /information_schema/, DOWN, 500, NO_OVERLAYS],
    ['the overlays, the second question', 'overlays', null, /FROM overlays/, DOWN, 500, NO_OVERLAYS]
]) {
    test(`${name}: the answer never tells where the database is`, async () => {
        fault = refusedAt(at, mark);
        try {
            const url = `${base}/api/feedback/${route}`;
            const answer = body ? await send(`/api/feedback/${route}`, body) : await fetch(url).then(async (res) => ({ status: res.status, text: await res.text() }));
            assert.deepEqual([answer.status, JSON.parse(answer.text)], [status, expected]);
        } finally { fault = null; }
    });
}

test('no route without a sign-in tells the address of the database when it does not answer', async (t) => {
    t.after(() => { fault = null; });
    const { requireAuth, requireAdmin } = require('../../backend/core/auth');
    const body = { email: 'a@example.test', userIdentifier: 'made-up', deviceId: '123e4567-e89b-42d3-a456-426614174000' };
    const tried = [];
    const wrong = [];
    // everything fails, or all but the first question of a route (the tree asks for the VIP names first)
    for (const at of [/./, /^(?!\s*SELECT name\s+FROM vip_management)/]) {
        fault = refusedAt(at);
        for (const [address, router] of OPEN) {
            for (const { route } of router.stack.filter((step) => step.route && ![requireAuth, requireAdmin].includes(step.route.stack[0].handle))) {
                for (const method of Object.keys(route.methods)) {
                    if (route.path === '/events') continue; // the live connection of the tree never ends
                    const res = await fetch(base + address + route.path.replace(/:\w+/g, '1') + (method === 'get' ? '?userIdentifier=made-up' : ''),
                        { method, headers: { 'Content-Type': 'application/json' }, ...(method === 'get' ? {} : { body: JSON.stringify(body) }) });
                    const text = await res.text();
                    tried.push(`${method} ${address}${route.path} ${res.status}`);
                    if (/10\.9\.8\.7|3307|ECONNREFUSED/.test(text)) wrong.push(`${method} ${address}${route.path}: ${text}`);
                }
            }
        }
    }
    assert.ok(tried.length > 40 && tried.filter((one) => one === 'get /api/tree/ 500').length === 2, `both questions of the tree failed: ${tried.join(', ')}`);
    assert.deepEqual(wrong, []);
});

test('a report whose photo cannot be written names no folder, and one that is too large still gets its own sentence', async () => {
    const folder = path.join(paths.UPLOADS, 'lost-found');
    fs.rmSync(folder, { recursive: true, force: true });
    const lost = await send('/api/feedback/lost-found', { report: { ...REPORT, itemPhotoDataUrl: PNG } });
    fs.mkdirSync(folder, { recursive: true });
    assert.deepEqual([lost.status, JSON.parse(lost.text)], [400, { success: false, error: 'The photo of the item could not be saved. Please try again, or send the report without it.' }]);
    const large = await send('/api/feedback/lost-found', { report: { ...REPORT, itemPhotoDataUrl: `data:image/png;base64,${'A'.repeat(6 * 1024 * 1024)}` } });
    assert.equal(JSON.parse(large.text).error, 'Lost & Found item photo must be 4MB or smaller.');
});

test('the database test of the feedback routes, which never answered, is gone', async () => {
    const res = await fetch(`${base}/api/feedback/test-db`, { signal: AbortSignal.timeout(5000) });
    assert.equal(res.status, 404);
});

test('an error that no route handles is answered without folders of the server', async () => {
    const plain = express();
    require('../../backend/core/securityHeaders').apply(plain); // the first line of both servers
    plain.post('/feedback/:id/retry-email', (req, res) => res.json({}));
    plain.get('/fault', () => { throw new Error('ENOENT: no such file C:\\kiosk\\languages.json'); });
    const own = http.createServer(plain);
    await new Promise((resolve) => own.listen(0, '127.0.0.1', resolve));
    try {
        const at = `http://127.0.0.1:${own.address().port}`;
        for (const [method, url, status] of [['POST', '/feedback/%ff/retry-email', 400], ['GET', '/fault', 500]]) {
            const res = await fetch(at + url, { method });
            const text = await res.text();
            assert.equal(res.status, status, url);
            assert.doesNotMatch(text, /node_modules|kiosk|\.js/, `${url} shows no file of the server`);
        }
    } finally {
        await new Promise((resolve) => own.close(resolve));
    }
});

// these routes use a guard of their own instead of auth.requireAdmin
test('the exports of the visitor data ask for a sign-in and for the unlock', async () => {
    const file = path.join(paths.BACKEND, 'features', 'archive', 'exportRoutes.js');
    const own = [...fs.readFileSync(file, 'utf8').matchAll(/^router\.get\('([^']+)', requireDataExportUnlocked,/gm)].map((m) => m[1]);
    assert.ok(own.length >= 9, `${own.length} routes`);
    for (const route of own) {
        for (const [headers, why] of [[{}, /^Authentication required/], [{ 'x-admin': '1' }, /unlock again/]]) {
            const res = await fetch(`${base}/api/admin/data-export${route}`, { headers });
            assert.equal(res.status, 401, route);
            assert.match((await res.json()).error, why, route);
        }
    }
});

// the four picture uploads of the admin page: route, field name, folder under assets
const PICTURES = [
    ['/api/admin/parameters/background', 'background', 'backgrounds'],
    ['/api/admin/parameters/leaf', 'leaf', 'Tree/leaf'],
    ['/api/admin/parameters/vip-leaf', 'vipLeaf', 'Tree/vip-leaf'],
    ['/api/admin/parameters/tree-background/upload', 'background', 'Tree/background']
];
async function upload(route, field, name, type, content = '<script>1</script>') {
    const form = new FormData();
    form.append(field, new Blob([content], { type }), name);
    const res = await fetch(base + route, { method: 'POST', headers: { 'x-admin': '1' }, body: form });
    return { status: res.status, ...await res.json() };
}
for (const [route, field, folder] of PICTURES) {
    test(`${route} stores a picture with the ending of its type, never the one of its name`, async () => {
        const dir = path.join(paths.ASSETS, folder);
        const stored = () => (fs.existsSync(dir) ? fs.readdirSync(dir) : []);
        for (const [name, type, ending] of [
            ['page.html', 'image/png', '.png'], ['page.svg', 'image/webp', '.webp'], ['page.HTM', 'image/jpeg', '.jpg'],
            ['no ending', 'image/jpeg', '.jpg'], ['photo.jpeg', 'image/jpeg', '.jpg'], ['photo.png', 'image/png', '.png']
        ]) {
            const before = new Set(stored());
            const answer = await upload(route, field, name, type);
            assert.equal(answer.status, 200, JSON.stringify(answer));
            const added = stored().filter((file) => !before.has(file));
            assert.equal(added.length, 1);
            assert.equal(path.extname(added[0]), ending, `${name} sent as ${type}`);
            assert.equal(answer.assetPath, `/assets/${folder}/${added[0]}`, 'the page gets the address of the stored file');
            fs.unlinkSync(path.join(dir, added[0])); // the name holds the time only, so the next one could be the same
        }
        const before = stored().length;
        assert.equal((await upload(route, field, 'page.html', 'text/html')).status, 400, 'a type that is not a picture is still refused');
        assert.equal((await upload(route, field, 'photo.png', 'image/svg+xml')).status, 400);
        assert.equal(stored().length, before, 'and nothing is stored for it');
    });
}

// The row of a sign off is on the disk the moment the visitor is thanked, so its photo has to be there too: without the
// flush Windows writes the file some seconds later, and a power cut in between leaves a row with an empty photo
test('every photo a visitor sends is written through to the disk before the answer', async (t) => {
    const flushed = [], note = (file, options) => { if (String(file).startsWith(paths.UPLOADS)) flushed.push([path.basename(path.dirname(file)), !!(options && options.flush)]); };
    const sync = fs.writeFileSync, later = fs.promises.writeFile;
    t.mock.method(fs, 'writeFileSync', (file, data, options) => { note(file, options); return sync(file, data, options); });
    t.mock.method(fs.promises, 'writeFile', (file, data, options) => { note(file, options); return later(file, data, options); });
    const who = { photo: PNG, userName: 'Mei Lin', device: 'kiosk' };
    assert.equal((await send('/api/feedback/save-photo', who)).status, 200);
    assert.equal((await send('/api/feedback/save-processed-photo', { ...who, theme: 'nature' })).status, 200);
    await send('/api/feedback/lost-found', { report: { ...REPORT, itemPhotoDataUrl: PNG } });
    assert.deepEqual(flushed, [['photos', true], ['processed', true], ['lost-found', true]]);
});
// <Jun Kai end>
