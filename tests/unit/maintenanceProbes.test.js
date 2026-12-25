// Owner: Role 3, Jun Kai.
// Unit tests for the steps of the visitor path check (backend/features/maintenance/probes.js): real local http and
// https servers, a fake database pool and fake health check results. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const https = require('https');
const probes = require('../../backend/features/maintenance/probes');
const httpsCert = require('../../backend/core/httpsCert');

// a small server on a free port of 127.0.0.1 that answers with handle(req, res)
function serve(handle, tls = null) {
    const server = tls ? https.createServer(tls, handle) : http.createServer(handle);
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}
const close = (server) => new Promise((resolve) => server.close(resolve));

function kioskLike(req, res) {
    // like express.static: the folder answers with a redirect to the same path with a slash
    if (req.url === '/feedback') {
        res.writeHead(301, { location: '/feedback/' });
        return res.end();
    }
    if (req.url === '/feedback/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=UTF-8' });
        return res.end('<!doctype html><title>kiosk</title>');
    }
    if (req.url === '/api/feedback/questions') {
        res.writeHead(200, { 'content-type': 'application/json' });
        return res.end(JSON.stringify({ success: true, questions: [{ id: 1 }, { id: 2 }] }));
    }
    res.writeHead(404);
    res.end();
}

const OPEN = () => ({ open: true, opensAt: null });

test('the server asks itself on 127.0.0.1 unless it listens on one address only', () => {
    assert.equal(probes.selfHost(null), '127.0.0.1');
    assert.equal(probes.selfHost('0.0.0.0'), '127.0.0.1');
    assert.equal(probes.selfHost('::'), '127.0.0.1');
    assert.equal(probes.selfHost('192.168.1.20'), '192.168.1.20');
});

test('over http the start screen and the questions pass, and the detail carries the open state and the kiosk check', async () => {
    const server = await serve(kioskLike);
    try {
        const request = probes.makeRequester({ port: server.address().port, host: null, cert: null });
        const checkedAt = new Date(Date.now() - 2 * 60 * 1000).toISOString();
        const start = await probes.startScreen({ request, openState: OPEN, kioskCheck: { status: 'ok', summary: 'Kiosk server answered', at: checkedAt }, maxAgeMs: 11 * 60 * 1000 });
        assert.equal(start.state, 'ok');
        assert.ok(Number.isFinite(start.ms));
        assert.deepEqual(start.detail, { open: true, opensAt: null, byAdmin: false, kiosk: { state: 'ok', summary: 'Kiosk server answered', at: checkedAt } });
        // a kiosk check older than the limit is not shown as the state now; the page itself still passes
        const oldAt = new Date(Date.now() - 20 * 60 * 1000).toISOString();
        const old = await probes.startScreen({ request, openState: OPEN, kioskCheck: { status: 'ok', summary: 'Kiosk server answered', at: oldAt }, maxAgeMs: 11 * 60 * 1000 });
        assert.equal(old.state, 'ok');
        assert.deepEqual(old.detail.kiosk, { state: 'unknown', summary: 'Not checked recently', at: oldAt });
        const byAdmin = await probes.startScreen({ request, openState: () => ({ open: false, opensAt: null, byAdmin: true }) });
        assert.deepEqual([byAdmin.detail.open, byAdmin.detail.byAdmin], [false, true]);
        const questions = await probes.questions({ request });
        assert.equal(questions.state, 'ok');
        assert.equal(questions.summary, '2 questions load');
    } finally {
        await close(server);
    }
});

test('over https only the server\'s own certificate is accepted', async () => {
    const own = httpsCert.makeCert({ addresses: [] });
    const other = httpsCert.makeCert({ addresses: [] });
    const server = await serve(kioskLike, own);
    try {
        const port = server.address().port;
        const mine = await probes.startScreen({ request: probes.makeRequester({ port, host: null, cert: own.cert }), openState: OPEN, kioskCheck: null });
        assert.equal(mine.state, 'ok');
        const notMine = await probes.startScreen({ request: probes.makeRequester({ port, host: null, cert: other.cert }), openState: OPEN, kioskCheck: null });
        assert.equal(notMine.state, 'warn');
        assert.match(notMine.summary, /certificate failed the check/);
    } finally {
        await close(server);
    }
});

test('a redirect is followed once and only on this server', async () => {
    const asked = [];
    const request = async (path) => {
        asked.push(path);
        if (path === '/feedback') return { status: 302, type: '', location: 'https://evil.example:9999/feedback/?x=1', body: '' };
        return { status: 302, type: '', location: '/again', body: '' };
    };
    const r = await probes.startScreen({ request, openState: OPEN, kioskCheck: null });
    assert.deepEqual(asked, ['/feedback', '/feedback/?x=1'], 'the host of the redirect is dropped and a second redirect is not followed');
    assert.equal(r.state, 'down');
    assert.equal(r.summary, 'The start screen answered 302');
});

test('a wrong answer, a missing server and a slow server are each down', async () => {
    const wrong = await serve((req, res) => {
        res.writeHead(req.url === '/feedback' ? 500 : 200, { 'content-type': 'application/json' });
        res.end(req.url === '/feedback' ? 'no' : '{"success":true}');
    });
    const slow = await serve(() => {});
    try {
        const request = probes.makeRequester({ port: wrong.address().port, host: null, cert: null });
        const start = await probes.startScreen({ request, openState: OPEN, kioskCheck: null });
        assert.equal(start.state, 'down');
        assert.equal(start.summary, 'The start screen answered 500');
        const questions = await probes.questions({ request });
        assert.equal(questions.state, 'down');
        assert.match(questions.summary, /not come back as a list/);

        const gonePort = wrong.address().port;
        await close(wrong);
        const gone = await probes.startScreen({ request: probes.makeRequester({ port: gonePort, host: null, cert: null }), openState: OPEN, kioskCheck: null });
        assert.equal(gone.state, 'down');
        assert.match(gone.summary, /No answer: ECONNREFUSED/);

        const late = await probes.questions({ request: probes.makeRequester({ port: slow.address().port, host: null, cert: null, timeoutMs: 200 }) });
        assert.equal(late.state, 'down');
        assert.equal(late.summary, 'no answer in 0.2 s');
    } finally {
        slow.closeAllConnections();
        await close(slow);
        if (wrong.listening) await close(wrong);
    }
});

test('an empty question list is a warning, because the route answers an empty list when the database fails', async () => {
    const request = async () => ({ status: 200, type: 'application/json', body: '{"success":true,"questions":[]}' });
    const r = await probes.questions({ request });
    assert.equal(r.state, 'warn');
    assert.deepEqual(r.detail, { count: 0 });
});

// a pool that keeps the rows in memory; failWith makes every query fail with that error code
function fakePool({ failWith = null, readBack = true } = {}) {
    const rows = [];
    const sql = [];
    return {
        sql,
        rows,
        query({ sql: text, values }, cb) {
            sql.push(text);
            if (failWith) return setImmediate(() => cb(Object.assign(new Error(failWith), { code: failWith })));
            if (text.startsWith('INSERT')) rows.push(values[0]);
            if (text.startsWith('SELECT')) return setImmediate(() => cb(null, readBack && rows.includes(values[0]) ? [{ token: values[0] }] : []));
            if (text.startsWith('DELETE')) rows.splice(rows.indexOf(values[0]), 1);
            setImmediate(() => cb(null, { affectedRows: 1 }));
        }
    };
}

test('the database step writes a token, reads it back and leaves the table empty', async () => {
    const pool = fakePool();
    const r = await probes.database({ pool });
    assert.equal(r.state, 'ok');
    assert.equal(pool.rows.length, 0);
    assert.deepEqual(pool.sql.map((s) => s.split(' ')[0]), ['INSERT', 'SELECT', 'DELETE']);
    assert.match(pool.sql[2], /INTERVAL 1 HOUR/, 'rows left by a run that stopped halfway are cleaned up');
});

test('the database step names the problem: missing table, no answer, refused, or a row it cannot read back', async () => {
    const missing = await probes.database({ pool: fakePool({ failWith: 'ER_NO_SUCH_TABLE' }) });
    assert.equal(missing.state, 'warn');
    assert.equal(missing.summary, probes.MISSING_TABLE);
    const slow = await probes.database({ pool: fakePool({ failWith: 'PROTOCOL_SEQUENCE_TIMEOUT' }) });
    assert.equal(slow.state, 'down');
    assert.equal(slow.summary, 'The database gave no answer in 5 s');
    const refused = await probes.database({ pool: fakePool({ failWith: 'ECONNREFUSED' }) });
    assert.equal(refused.state, 'down');
    assert.match(refused.summary, /ECONNREFUSED/);
    const lost = await probes.database({ pool: fakePool({ readBack: false }) });
    assert.equal(lost.state, 'down');
    assert.match(lost.summary, /could not read it back/);
});

test('mail follows the System Health mail check and has no time of its own', () => {
    assert.deepEqual(probes.mail({ emailCheck: null }), { state: 'unknown', ms: null, summary: 'Not checked yet', detail: null });
    assert.equal(probes.mail({ emailCheck: { status: 'unknown', summary: 'Not set up' } }).summary, 'Mail is not set up');
    assert.equal(probes.mail({ emailCheck: { status: 'ok', summary: 'gmail login works' } }).state, 'ok');
    const bad = probes.mail({ emailCheck: { status: 'down', summary: 'Login refused' } });
    assert.equal(bad.state, 'warn');
    assert.equal(bad.summary, 'Not ready: Login refused');
});

test('a mail check older than its limit is neither ready nor failing: it says it was not checked recently', () => {
    const NOW = Date.parse('2026-12-16T06:00:00Z'), MIN = 60 * 1000, LIMIT = 41 * MIN;
    const at = (ageMs) => new Date(NOW - ageMs).toISOString();
    for (const status of ['ok', 'down']) {
        const recent = probes.mail({ emailCheck: { status, summary: 'Login refused', at: at(LIMIT) }, maxAgeMs: LIMIT, now: NOW });
        assert.equal(recent.state, status === 'ok' ? 'ok' : 'warn', status);
        const old = probes.mail({ emailCheck: { status, summary: 'Login refused', at: at(LIMIT + 1000) }, maxAgeMs: LIMIT, now: NOW });
        assert.deepEqual([old.state, old.summary], ['unknown', 'Not checked recently'], status);
        const noTime = probes.mail({ emailCheck: { status, summary: 'Login refused' }, maxAgeMs: LIMIT, now: NOW });
        assert.equal(noTime.summary, 'Not checked recently', status);
    }
    // mail that is not set up stays "not set up", whatever its age
    assert.equal(probes.mail({ emailCheck: { status: 'unknown', summary: '', at: at(5 * LIMIT) }, maxAgeMs: LIMIT, now: NOW }).summary, 'Mail is not set up');
});
// <Jun Kai end>
