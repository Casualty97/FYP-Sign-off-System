// Owner: Role 3, Jun Kai.
// Unit tests for the session store of both servers (backend/core/sessionStore.js), through express-session itself on a
// small server of its own. No database.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { spawnSync } = require('child_process');
const express = require('express');
const session = require('express-session');
const sessionStore = require('../../backend/core/sessionStore');

// a server that starts a session for every browser, as the photo of a visitor does, and how many sessions it holds
async function serve(t, store, maxAge) {
    const app = express();
    app.use(session({ secret: 'only for this test', resave: false, saveUninitialized: false, rolling: true, store, cookie: { maxAge } }));
    app.get('/photo', (req, res) => { req.session.photos = (req.session.photos || 0) + 1; res.json(req.session.photos); });
    const server = http.createServer(app).listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => server.close());
    const ask = async (cookie) => {
        const answer = await fetch(`http://127.0.0.1:${server.address().port}/photo`, { headers: cookie ? { cookie } : {} });
        return { photos: await answer.json(), cookie: (answer.headers.get('set-cookie') || '').split(';')[0] };
    };
    return { ask, held: () => Object.keys(store.sessions).length };
}

// The clock stands still until a test moves it, so a slow computer cannot let a session run out in between
const MIN = 60 * 1000;
const clock = (t) => t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: Date.UTC(2026, 11, 26, 4) });

test('the store of express-session keeps the session of a browser that never comes back', async (t) => {
    clock(t);
    const { ask, held } = await serve(t, new session.MemoryStore(), 30 * MIN);
    for (let i = 0; i < 5; i++) await ask();
    t.mock.timers.tick(24 * 60 * MIN);
    assert.equal(held(), 5, 'the reason for this file is gone: the store cleans up by itself now');
});

test('our store drops the sessions that ran out, and only those', async (t) => {
    clock(t);
    const store = sessionStore.create();
    const { ask, held } = await serve(t, store, 30 * MIN);
    const tablet = await ask();
    for (let i = 0; i < 5; i++) await ask();
    t.mock.timers.tick(29 * MIN);
    assert.equal(held(), 6, 'nobody is dropped before the 30 minutes are over');
    assert.equal((await ask(tablet.cookie)).photos, 2);
    t.mock.timers.tick(11 * MIN);
    assert.equal(held(), 1, 'the five phones are gone, the tablet that came back is not');
    assert.equal((await ask(tablet.cookie)).photos, 3, 'the tablet kept its session');
});

test('a program that made the store can still end by itself', () => {
    const file = path.join(__dirname, '..', '..', 'backend', 'core', 'sessionStore.js');
    const run = spawnSync(process.execPath, ['-e', 'require(process.argv[1]).create()', file], { timeout: 20000 });
    assert.equal(run.status, 0, 'its timer kept the program alive');
});

test('both servers use this store', () => {
    for (const file of ['server.js', 'kioskServer.js']) {
        const text = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', file), 'utf8').split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
        assert.equal(text.split("store: require('./core/sessionStore').create()").length, 2, file);
        assert.equal(text.split('session({').length, 2, `${file} makes its sessions in one place`);
    }
});
// <Jun Kai end>
