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
const express = require('express');
const session = require('express-session');
const sessionStore = require('../../backend/core/sessionStore');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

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

test('the store of express-session keeps the session of a browser that never comes back', async (t) => {
    const { ask, held } = await serve(t, new session.MemoryStore(), 40);
    for (let i = 0; i < 5; i++) await ask();
    await sleep(120);
    assert.equal(held(), 5, 'the reason for this file is gone: the store cleans up by itself now');
});

test('our store drops the sessions that ran out, and only those', async (t) => {
    const store = sessionStore.create({ every: 30 });
    const phones = await serve(t, store, 1500); // long enough for five answers on a slow computer
    for (let i = 0; i < 5; i++) await phones.ask();
    assert.equal(phones.held(), 5);
    // a tablet of the same store, whose session lasts longer
    const tablet = await serve(t, store, 60000);
    const { cookie } = await tablet.ask();
    for (let i = 0; i < 100 && Object.keys(store.sessions).length > 1; i++) await sleep(50);
    assert.equal(store.sessions && Object.keys(store.sessions).length, 1);
    assert.equal((await tablet.ask(cookie)).photos, 2, 'the tablet kept its session');
});

test('both servers use this store', () => {
    for (const file of ['server.js', 'kioskServer.js']) {
        const text = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', file), 'utf8').split(/\r?\n/).filter((l) => !/^\s*\/\//.test(l)).join('\n');
        assert.equal(text.split("store: require('./core/sessionStore').create()").length, 2, file);
        assert.equal(text.split('session({').length, 2, `${file} makes its sessions in one place`);
    }
});
// <Jun Kai end>
