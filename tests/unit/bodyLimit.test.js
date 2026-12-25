// Owner: Role 3, Jun Kai.
// Unit tests for how the two web servers read the body of a request (backend/core/bodyLimit.js): 1 MB for every
// address, 50 MB only for the routes that get pictures as text, and a short answer without folders of the server for a
// body that cannot be read. The setup runs in a small express app on a free port. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const express = require('express');
const bodyLimit = require('../../backend/core/bodyLimit');

const ROOT = path.resolve(__dirname, '..', '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
const MB = 1024 * 1024;

const said = [];
const warn = console.warn;
test.before(() => { console.warn = (...parts) => said.push(parts.join(' ')); });
test.after(() => { console.warn = warn; });

const app = express();
bodyLimit.apply(app);
app.use((req, res) => res.json({ got: req.body ? JSON.stringify(req.body).length : null, body: JSON.stringify(req.body || null).slice(0, 80) }));
const server = http.createServer(app);
let base;
test.before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));

const JSON_TYPE = { 'Content-Type': 'application/json' };
async function send(route, body, { method = 'POST', headers = JSON_TYPE } = {}) {
    const res = await fetch(base + route, { method, headers, body, ...(body instanceof ReadableStream ? { duplex: 'half' } : {}) });
    const text = await res.text();
    let answer = null;
    try { answer = JSON.parse(text); } catch { /* an error page */ }
    return { status: res.status, type: res.headers.get('content-type'), text, answer };
}
// a JSON text of exactly this many bytes
const jsonOf = (bytes) => `{"photo":"${'A'.repeat(bytes - 12)}"}`;

test('every address takes a body of 1 MB and refuses one byte more', async () => {
    assert.equal(Buffer.byteLength(jsonOf(MB)), MB);
    for (const [method, route] of [
        ['POST', '/api/admin/login'], ['POST', '/api/feedback/submit-feedback'], ['PUT', '/api/admin/parameters'],
        ['POST', '/api/feedback/save-photo-2'], ['POST', '/nothing/here'], ['POST', '/'], ['DELETE', '/api/admin/vips/x'],
        ['PUT', '/api/feedback/save-photo'] // only POST is the photo route
    ]) {
        const fits = await send(route, jsonOf(MB), { method });
        assert.deepEqual([fits.status, fits.answer.got], [200, MB], `${method} ${route}`);
        const over = await send(route, jsonOf(MB + 1), { method });
        assert.equal(over.status, 413, `${method} ${route}`);
        assert.deepEqual(over.answer, { success: false, error: 'This is too much to send at once. The limit is 1 MB.' });
    }
});

test('the routes that get pictures as text take far more, also written with capitals, a slash or a question mark', async () => {
    assert.deepEqual(bodyLimit.LARGE_ROUTES, [
        '/api/feedback/save-photo', '/api/feedback/save-processed-photo', '/api/feedback/lost-found', '/api/admin/parameters/tree-style-capture'
    ]);
    for (const route of bodyLimit.LARGE_ROUTES) {
        const size = route === bodyLimit.LARGE_ROUTES[0] ? 50 * MB : 12 * MB; // the full size once, it takes a moment
        const full = await send(route, jsonOf(size));
        assert.deepEqual([full.status, full.answer.got], [200, size], route);
        for (const same of [`${route}/`, route.toUpperCase(), `${route}?from=page`]) {
            assert.equal((await send(same, jsonOf(3 * MB))).status, 200, same);
        }
    }
});

test('a picture route refuses more than 50 MB and says what to do', async () => {
    const over = await send('/api/feedback/save-photo', jsonOf(50 * MB + 1));
    assert.equal(over.status, 413);
    assert.deepEqual(over.answer, { success: false, error: 'Upload is too large. Please retake the photo or use a smaller image. Limit: 50mb.' });
});

test('the limit counts what arrives, not what the sender claims: no length, packed bodies and forms', async () => {
    const pieces = (count) => new ReadableStream({
        start(line) {
            line.enqueue(Buffer.from('{"a":"'));
            for (let i = 0; i < count; i++) line.enqueue(Buffer.alloc(64 * 1024, 65));
            line.enqueue(Buffer.from('"}'));
            line.close();
        }
    });
    assert.equal((await send('/api/admin/login', pieces(8))).status, 200, 'half a MB without a length');
    assert.equal((await send('/api/admin/login', pieces(17))).status, 413, 'a little over 1 MB without a length');
    const packed = zlib.gzipSync(jsonOf(20 * MB));
    assert.ok(packed.length < 100 * 1024, 'about 20 KB on the way');
    const headers = { ...JSON_TYPE, 'Content-Encoding': 'gzip' };
    assert.equal((await send('/api/admin/login', packed, { headers })).status, 413, '20 MB once it is unpacked');
    assert.equal((await send('/api/admin/login', zlib.gzipSync(jsonOf(1000)), { headers })).status, 200);
    const form = { 'Content-Type': 'application/x-www-form-urlencoded' };
    assert.equal((await send('/api/admin/login', `a=${'A'.repeat(1000)}`, { headers: form })).answer.body.startsWith('{"a":"AAA'), true);
    assert.equal((await send('/api/admin/login', `a=${'A'.repeat(900 * 1024)}`, { headers: form })).status, 200, 'a form may be as large as JSON');
    for (const route of ['/api/admin/login', '/api/feedback/save-photo']) {
        const over = await send(route, `a=${'A'.repeat(MB)}`, { headers: form });
        assert.deepEqual([over.status, over.answer.error], [413, 'This is too much to send at once. The limit is 1 MB.'], `a form to ${route}`);
    }
});

test('a body that cannot be read gets a short JSON answer: no folder, no stack and nothing of what was sent', async () => {
    const cases = [
        ['broken JSON', '{bad-secret', JSON_TYPE, 400],
        ['half a JSON', '{"password":"bad-secret', JSON_TYPE, 400],
        ['a bare word', 'bad-secret', JSON_TYPE, 400],
        ['an unknown charset', '{}', { 'Content-Type': 'application/json; charset=bad-secret' }, 415],
        ['an unknown encoding', '{}', { ...JSON_TYPE, 'Content-Encoding': 'bad-secret' }, 415],
        ['not really gzip', 'bad-secret', { ...JSON_TYPE, 'Content-Encoding': 'gzip' }, 400],
        ['a form nested too deep', `a${'[b]'.repeat(40)}=bad-secret`, { 'Content-Type': 'application/x-www-form-urlencoded' }, 400],
        ['a form with too many fields', 'a=bad-secret&'.repeat(1001), { 'Content-Type': 'application/x-www-form-urlencoded' }, 413]
    ];
    for (const route of ['/api/admin/login', '/api/feedback/save-photo']) {
        for (const [name, body, headers, status] of cases) {
            said.length = 0;
            const got = await send(route, body, { headers });
            assert.equal(got.status, status, `${name} to ${route}`);
            assert.match(got.type, /^application\/json/);
            assert.deepEqual(got.answer, { success: false, error: 'The server could not read what was sent. Reload the page and try again.' }, name);
            assert.equal(said.length, 1, 'one line in the terminal');
            assert.ok(said[0].includes(route) && !/bad-secret|node_modules|\n/.test(said[0]), said[0]);
        }
    }
});

test('the name of a VIP, which is a part of the address, is not printed', async () => {
    for (const [method, name] of [['DELETE', 'Mei%20Lin'], ['PATCH', 'Mei%20Lin/status']]) {
        said.length = 0;
        assert.equal((await send(`/api/admin/vips/${name}`, '{', { method })).status, 400);
        assert.deepEqual(said, [`⚠️ ${method} /api/admin/vips/...: the body was refused (400, entity.parse.failed)`]);
    }
});

test('an address with a line break in it cannot write a second line in the terminal', async () => {
    const other = express();
    // Express writes a line break in an address as %0A today; this one arrives as it is
    other.use((req, res, next) => { Object.defineProperty(req, 'path', { value: '/a\r\nSigned in: admin' }); next(); });
    bodyLimit.apply(other);
    const own = http.createServer(other);
    await new Promise((resolve) => own.listen(0, '127.0.0.1', resolve));
    said.length = 0;
    try {
        assert.equal((await fetch(`http://127.0.0.1:${own.address().port}/a`, { method: 'POST', headers: JSON_TYPE, body: '{' })).status, 400);
    } finally {
        await new Promise((resolve) => own.close(resolve));
    }
    assert.equal(said.length, 1);
    assert.match(said[0], /POST \/aSigned in: admin: the body was refused/);
    assert.doesNotMatch(said[0], /[\r\n]/);
});

for (const status of [undefined, 503]) test(`a fault of the server itself is not blamed on what was sent (status ${status})`, async () => {
    const other = express();
    other.set('env', 'production'); // as both servers do, see securityHeaders.js
    other.use((req, res, next) => next(Object.assign(new Error('something else went wrong'), { status })));
    bodyLimit.apply(other);
    const own = http.createServer(other);
    await new Promise((resolve) => own.listen(0, '127.0.0.1', resolve));
    const error = console.error;
    console.error = () => {}; // Express prints the fault
    try {
        const res = await fetch(`http://127.0.0.1:${own.address().port}/api/admin/login`, { method: 'POST', headers: JSON_TYPE, body: '{}' });
        assert.equal(res.status, status || 500);
        assert.doesNotMatch(await res.text(), /could not read|went wrong/);
    } finally {
        console.error = error;
        await new Promise((resolve) => own.close(resolve));
    }
});

test('an empty body and no body at all still reach the route', async () => {
    assert.equal((await send('/api/admin/login', '')).status, 200);
    assert.equal((await send('/api/feedback/save-photo', undefined, { headers: {} })).status, 200);
    assert.equal((await send('/api/feedback/save-photo', undefined, { method: 'GET', headers: {} })).status, 200);
});

test('both servers read bodies this way and no other', () => {
    for (const file of ['backend/server.js', 'backend/kioskServer.js']) {
        const code = read(file).split('\n').filter((line) => !/^\s*\/\//.test(line)).join('\n');
        const at = code.search(/^require\('\.\/core\/bodyLimit'\)\.apply\(app\);/m);
        assert.ok(at > 0, `${file} calls bodyLimit.apply`);
        assert.doesNotMatch(code, /express\.(json|urlencoded|raw|text)\(|bodyParser/, file);
        assert.ok(code.indexOf('app.use(rateLimit(') < at, `${file}: the request limit counts a request before its body is read`);
        assert.ok(at < code.search(/^app\.use\('\/api/m), `${file}: the body is read before the first route`);
    }
});

test('the two long text fields of the Parameters page cannot take the save over 1 MB', () => {
    const page = read('frontend/admin/admin.html');
    for (const id of ['param-feedbackBackground', 'param-treeBackground']) {
        const [field] = page.match(new RegExp(`<input[^>]* id="${id}"[^>]*>`)) || [];
        assert.match(field || 'no such field', / maxlength="2000"/, id);
    }
});

test('every picture route is a real route', () => {
    const table = read('tests/contracts/routes.snapshot.txt').split('\n');
    for (const route of bodyLimit.LARGE_ROUTES) {
        assert.ok(table.some((line) => line.startsWith(`POST   ${route}  (`)), `POST ${route} is in the route table: a renamed route needs its new name in bodyLimit.js`);
    }
});
// <Jun Kai end>
