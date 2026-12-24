// Owner: Role 3, Jun Kai.
// The settings file holds four size and type limits that nothing uses, so Kiosk Settings has no fields for them. A save of
// the page still has to leave them as they are. The real page functions, routes and store on a temp folder, with a stand in
// for the page and the database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const FRONTEND = path.join(__dirname, '../../frontend');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-limits-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const FILE = path.join(DIR, 'parametersConfig.json');
const answer = (sql, params, done = params) => done.call({ changes: 1 }, null, []);
const db = require.resolve('../../backend/core/db');
require.cache[db] = { id: db, filename: db, loaded: true, exports: { all: answer, get: answer, run: answer, query: answer, pool: { query: answer, promise: () => ({ query: async () => [[]] }), on() {} }, sidePool: () => ({ promise: () => ({ query: async () => [[]] }) }), onNewPool() {} } };
Object.assign(require('../../backend/core/paths'), { dataFile: (name) => path.join(DIR, name), DATA: DIR, UPLOADS: path.join(DIR, 'uploads') });
const routes = require('../../backend/features/admin/routes');

function send(method, url, body = {}) {
    return new Promise((resolve, reject) => {
        const session = { user: { id: 1, username: 'tester', role: 'system_admin' } };
        const req = { method, url, originalUrl: url, body, query: {}, headers: {}, ip: '127.0.0.1', connection: {}, session, get() {} };
        const res = { statusCode: 200, set: () => res, setHeader() {}, getHeader() {}, status(code) { res.statusCode = code; return res; }, json(value) { resolve({ status: res.statusCode, body: JSON.parse(JSON.stringify(value)) }); } };
        routes.handle(req, res, (error) => reject(error || new Error(`no route for ${url}`)));
    });
}

const html = fs.readFileSync(path.join(FRONTEND, 'admin/admin.html'), 'utf8');
// Kiosk Settings with the fields that admin.html really has; every other part of the page is missing, as it is for the browser
function openPage() {
    const field = (id) => { let text = ''; return { id, checked: false, dataset: {}, style: {}, addEventListener() {}, classList: { toggle() {}, add() {}, remove() {} }, get value() { return text; }, set value(next) { text = String(next ?? ''); } }; };
    const fields = new Map([...html.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(([, id]) => [id, field(id)]));
    const radios = [...html.matchAll(/<input type="radio" name="([^"]+)" value="([^"]+)"/g)].map(([, name, value]) => ({ name, value, checked: false }));
    const document = {
        getElementById: (id) => fields.get(id) || null, querySelectorAll: () => [], addEventListener() {},
        querySelector(selector) {
            const [, name, value] = selector.match(/^input\[name="([^"]+)"\](?:\[value="([^"]+)"\]|:checked)$/) || [];
            const found = radios.find((radio) => radio.name === name && (value ? radio.value === value : radio.checked));
            if (found && value) for (const radio of radios) if (radio.name === name) radio.checked = false;
            return found || null;
        }
    };
    const ctx = vm.createContext({ document, window: { addEventListener() {} }, console, setTimeout: () => 0, clearTimeout() {}, loadAvailableLeafImages() {}, loadAvailableVipLeafImages() {} });
    for (const name of ['core.js', 'uiKit.js', 'kioskPreview.js', 'email.js', 'parameters.js']) vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'admin/js', name), 'utf8'), ctx, { filename: name });
    return { fields, fill: (settings) => ctx.populateParameterForm(settings), form: () => JSON.parse(JSON.stringify(ctx.collectParameterForm())) };
}
const limitsOf = ({ photoSettings: photo, overlaySettings: overlay }) => [photo.maxPhotoFileSize, photo.supportedFormats, overlay.enableOverlayUpload, overlay.maxOverlayFileSize, overlay.supportedFormats];
const LIMITS = [7340033, ['webp'], false, 3145729, ['gif']];
const stored = (more) => ({ photoSettings: { maxPhotoFileSize: LIMITS[0], supportedFormats: LIMITS[1] }, overlaySettings: { enableOverlayUpload: LIMITS[2], maxOverlayFileSize: LIMITS[3], supportedFormats: LIMITS[4], ...more } });
const read = () => JSON.parse(fs.readFileSync(FILE, 'utf8'));

test('a save of another setting leaves the limits without a field as they were', async () => {
    fs.writeFileSync(FILE, JSON.stringify(stored()));
    const page = openPage();
    for (const [speed, title] of [['2', 'Thank you'], ['3', 'Goodbye']]) {
        const loaded = await send('GET', '/parameters');
        assert.equal(loaded.status, 200);
        page.fill(loaded.body.parameters);
        page.fields.get('param-gifOverlaySpeed').value = speed;
        page.fields.get('param-boomerangQuality').value = 'high';
        page.fields.get('param-thankYouTitle').value = title;
        const form = page.form();
        assert.deepEqual(limitsOf(form), LIMITS, 'the page sends them, for a file the server cannot read any more');
        assert.equal((await send('PUT', '/parameters', form)).status, 200);
        const saved = read();
        assert.deepEqual(limitsOf(saved), LIMITS);
        assert.deepEqual([saved.overlaySettings.gifOverlaySpeed, saved.photoSettings.boomerangQuality, saved.feedbackMessages.thankYouTitle], [Number(speed), 'high', title], 'what was changed is saved');
    }
});

test('a page that could not load its settings sends no limits, so the stored ones stay', async () => {
    fs.writeFileSync(FILE, JSON.stringify(stored()));
    const form = openPage().form();
    assert.deepEqual(limitsOf(form), [undefined, undefined, undefined, undefined, undefined]);
    assert.equal((await send('PUT', '/parameters', { photoSettings: form.photoSettings, overlaySettings: form.overlaySettings })).status, 200);
    assert.deepEqual(limitsOf(read()), LIMITS);
});

test('a wrong switch in the file can still be put right with a save, without its field', async () => {
    fs.writeFileSync(FILE, JSON.stringify(stored({ enableOverlayUpload: 'yes' })));
    const loaded = (await send('GET', '/parameters')).body;
    assert.match(loaded.problem, /parametersConfig\.json/);
    const page = openPage();
    page.fill(loaded.parameters);
    assert.equal((await send('PUT', '/parameters', page.form())).status, 200);
    assert.equal((await send('GET', '/parameters')).body.problem, null);
    assert.equal(typeof read().overlaySettings.enableOverlayUpload, 'boolean');
});

test('no page and no script looks for the fields that are gone', () => {
    const files = fs.readdirSync(FRONTEND, { recursive: true }).filter((name) => /\.(js|html|css)$/.test(name));
    const using = (pattern) => files.filter((name) => pattern.test(fs.readFileSync(path.join(FRONTEND, name), 'utf8')));
    assert.ok(using(/param-gifOverlaySpeed/).length >= 2, 'the search finds a field that is there');
    assert.deepEqual(using(/param-maxPhotoFileSize|param-maxOverlayFileSize|["']photo-format["']|["']overlay-upload["']|pa-group-limits|updateOverlayUploadOption/), []);
});
// <Jun Kai end>
