// Owner: Role 3, Jun Kai.
// Unit tests for the look at the open incidents that GET /maintenance/status and /maintenance/overview do for a kiosk
// server that is down (backend/features/maintenance/routes.js), against a database that never answers. The incidents
// and the other reads are stand ins, so nothing here reaches MySQL. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const file = (name) => require.resolve(path.join('..', '..', 'backend', 'features', name));
const stub = (name, exports) => { require.cache[file(name)] = { id: file(name), filename: file(name), loaded: true, exports }; };
const OPEN = { id: 7, detector: 'services', kind: 'down', subject: 'kiosk', status: 'open', fingerprint: 'services:down:kiosk', opened_at: '2026-12-23T01:00:00.000Z' };
const FOUND = { id: 7, since: '2026-12-23T01:00:00.000Z' };

// the two routes with a list of incidents that waits until the test ends it
function routes() {
    const f = { waiting: [], asked: 0 };
    const none = (sql, params, done) => { done(new Error('no database in this test')); };
    stub('../core/db', { all: none, get: none, run: none, sidePool: () => ({ query: none }) });
    stub('aiops/engine', { quiet: () => ({}), store: { list: () => { f.asked += 1; return new Promise((resolve, reject) => f.waiting.push({ resolve, reject })); } } });
    // the other reads of the overview: the real modules without their question to the database
    for (const [name, reads] of [['checksLog', { week: async () => null, line: async () => null }], ['predict', { current: async () => null }], ['outlook', { current: async () => null }]]) {
        stub('maintenance/' + name, { ...require(file('maintenance/' + name)), ...reads });
    }
    delete require.cache[file('maintenance/routes')];
    const router = require(file('maintenance/routes'));
    const handler = (at) => router.stack.find((layer) => layer.route && layer.route.path === at).route.stack.slice(-1)[0].handle;
    // the kioskDown of one answer
    f.ask = (at) => new Promise((resolve) => handler(at)({}, { json: (body) => resolve((body.status || body.overview).kioskDown) }));
    return f;
}
const turn = () => new Promise((resolve) => setImmediate(resolve));
// timers run when the test moves the clock on; setImmediate stays real, so a promise can end in between
function clock(t) {
    let now = 1000;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(performance, 'now', () => now);
    return async (ms) => { now += ms; t.mock.timers.tick(ms); await turn(); };
}
const state = async (promise) => Promise.race([promise, turn().then(() => 'still waiting')]);

test('many status and overview requests leave at most one look at the open incidents waiting in the database', { timeout: 20000 }, async (t) => {
    const f = routes(), pass = clock(t);
    const first = [f.ask('/status'), f.ask('/overview'), f.ask('/status')];
    await turn();
    assert.equal(f.asked, 1, 'they share one');
    await pass(1499);
    assert.equal(await state(first[0]), 'still waiting');
    await pass(1);
    assert.deepEqual(await Promise.all(first.map(state)), [null, null, null], 'the answer never waits longer');
    // the page asks on and on: each request is answered at once and none adds a query
    for (let round = 0; round < 14; round++) {
        await pass(10000);
        assert.equal(await state(f.ask(round % 2 ? '/status' : '/overview')), null, 'round ' + round);
    }
    assert.deepEqual([f.asked, f.waiting.length], [1, 1]);
    // the database answers again: the old rows go to nobody, and the next request reads them again
    const late = f.ask('/status');
    f.waiting.shift().resolve([OPEN]);
    assert.equal(await late, null);
    await turn();
    const next = f.ask('/status');
    await turn();
    assert.equal(f.asked, 2);
    f.waiting.shift().resolve([OPEN]);
    assert.deepEqual(await next, FOUND);
});

test('requests that share a look all get its answer, and a look that fails gives null and frees its place', { timeout: 20000 }, async () => {
    const f = routes();
    const both = [f.ask('/status'), f.ask('/overview')];
    await turn();
    // a test incident for the kiosk server is not a kiosk server that is down
    f.waiting.shift().resolve([{ ...OPEN, id: 3, fingerprint: 'test:services:down:kiosk' }, OPEN]);
    assert.deepEqual(await Promise.all(both), [FOUND, FOUND]);
    const failed = f.ask('/status');
    await turn();
    f.waiting.shift().reject(new Error('Connection lost'));
    assert.equal(await failed, null);
    const after = f.ask('/status');
    await turn();
    f.waiting.shift().resolve([]);
    assert.equal(await after, null);
    assert.equal(f.asked, 3);
});

test('a look that never ends, for example on a connection that died without a word, is asked again after 5 minutes', { timeout: 20000 }, async (t) => {
    const f = routes(), pass = clock(t);
    const dead = f.ask('/status');
    await pass(1500);
    assert.equal(await dead, null);
    await pass(298400);
    assert.equal(await state(f.ask('/status')), null);
    assert.equal(f.asked, 1);
    await pass(100);
    const again = f.ask('/status');
    await turn();
    assert.equal(f.asked, 2, 'a kiosk server that is down is not hidden until a restart');
    // the dead look ends now: it does not free the place of the newer one
    f.waiting.shift().resolve([]);
    await turn();
    const shared = f.ask('/overview');
    await turn();
    assert.equal(f.asked, 2);
    f.waiting.shift().resolve([OPEN]);
    assert.deepEqual([await again, await shared], [FOUND, FOUND]);
});
// <Jun Kai end>
