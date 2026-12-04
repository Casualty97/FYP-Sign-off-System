// Owner: Role 3, Jun Kai.
// Unit tests for the admin session setup in backend/server.js: a request that is still running when an admin signs
// out must not bring the ended session back.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const express = require('express');
const session = require('express-session');

// the options of the app.use(session(...)) line in server.js, comments left out
function serverSessionOptions() {
    const src = fs.readFileSync(path.join(__dirname, '../../backend/server.js'), 'utf8')
        .split('\n').filter((line) => !line.trim().startsWith('//')).join('\n');
    const start = src.indexOf('app.use(session({');
    assert.ok(start >= 0, 'server.js should set up the session with app.use(session({ ... }))');
    return src.slice(start, src.indexOf('}));', start));
}

// a small app with the same session rules: sign in, a slow request, sign out, and "am I signed in"
async function signOutDuringSlowRequest(resave) {
    let entered;
    let release;
    const inSlow = new Promise((resolve) => { entered = resolve; });
    const slowDone = new Promise((resolve) => { release = resolve; });
    const app = express();
    app.use(session({ secret: 'test', resave, saveUninitialized: false, rolling: true }));
    app.post('/login', (req, res) => { req.session.user = { id: 1 }; res.json({ ok: true }); });
    app.get('/slow', async (req, res) => { entered(); await slowDone; res.json({ ok: true }); });
    app.post('/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));
    app.get('/me', (req, res) => res.sendStatus(req.session.user ? 200 : 401));

    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    const base = 'http://127.0.0.1:' + server.address().port;
    try {
        const login = await fetch(base + '/login', { method: 'POST' });
        const cookie = login.headers.get('set-cookie').split(';')[0];
        const slow = fetch(base + '/slow', { headers: { cookie } });
        await inSlow;
        await fetch(base + '/logout', { method: 'POST', headers: { cookie } });
        release();
        await slow;
        return (await fetch(base + '/me', { headers: { cookie } })).status;
    } finally {
        server.close();
    }
}

test('the admin server does not save an unchanged session again', () => {
    const options = serverSessionOptions();
    assert.match(options, /resave:\s*false/);
    assert.doesNotMatch(options, /resave:\s*true/);
});

test('with resave off, a request still running at sign out cannot bring the session back', async () => {
    assert.equal(await signOutDuringSlowRequest(false), 401);
});

test('with resave on, the same sign out leaves the old cookie working (the bug this guards against)', async () => {
    assert.equal(await signOutDuringSlowRequest(true), 200);
});
// <Jun Kai end>
