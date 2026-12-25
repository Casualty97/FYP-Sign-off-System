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
const FOUND = { id: 7, since: '2026-12-23T01:00:00.000Z', gone: false };

// the two routes with a list of incidents that waits until the test ends it
function routes() {
    const f = { waiting: [], asked: 0, look: {}, answers: null };
    const none = (sql, params, done) => { done(new Error('no database in this test')); };
    stub('../core/db', { all: none, get: none, run: none, sidePool: () => ({ query: none }) });
    stub('aiops/engine', { quiet: () => ({}), lookOf: (incident) => f.look[incident.id] || 'found', store: { list: () => { f.asked += 1; return new Promise((resolve, reject) => f.waiting.push({ resolve, reject })); } } });
    stub('maintenance/kioskStatus', { kioskServer: () => ({ answers: f.answers, open: true, checkedAt: null, stale: false }) });
    // the other reads of the overview: the real modules without their question to the database
    for (const [name, reads] of [['checksLog', { week: async () => null, line: async () => null }], ['predict', { current: async () => null }], ['outlook', { current: async () => null }]]) {
        stub('maintenance/' + name, { ...require(file('maintenance/' + name)), ...reads });
    }
    delete require.cache[file('maintenance/routes')];
    const router = require(file('maintenance/routes'));
    const handler = (at) => router.stack.find((layer) => layer.route && layer.route.path === at).route.stack.slice(-1)[0].handle;
    // the kioskDown of one answer, or another part of it
    f.ask = (at, part = 'kioskDown') => new Promise((resolve) => handler(at)({}, { json: (body) => resolve((body.status || body.overview)[part]) }));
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

test('the status counts the other open faults that concern the sign off and were still found, and says when it could not read them', { timeout: 20000 }, async (t) => {
    const f = routes(), pass = clock(t);
    const row = (id, detector, kind, subject = null, fingerprint = detector + ':' + kind) => ({ id, detector, kind, subject, fingerprint, status: 'open', opened_at: OPEN.opened_at });
    const list = [OPEN, row(1, 'services', 'slow', 'database'), row(2, 'tablets', 'offline', 'tab-1'), row(3, 'spike', 'high', 'cpu'), row(4, 'disk', 'full'), row(5, 'services', 'down', 'database', 'test:services:down:database'), row(6, 'services', 'restarted', 'admin')];
    const read = async (at, rows) => { const answer = Promise.all([f.ask(at, 'openFaults'), f.ask(at)]); await turn(); f.waiting.shift().resolve(rows); return answer; };
    for (const at of ['/status', '/overview']) {
        f.look = { 4: 'gone' };
        assert.deepEqual(await read(at, list), [2, FOUND], at + ': the slow database and the tablet');
        f.look = { 1: 'gone', 2: 'old', 4: 'gone', 7: 'gone' };
        assert.deepEqual(await read(at, list), [0, { ...FOUND, gone: true }], at + ': the newest check found none of them any more, or nobody looked');
        // nobody looks for the kiosk server: only a failed check of System Health says that it is down now
        f.look = { 7: 'old' };
        for (const [answers, expected] of [[false, FOUND], [true, null], [null, null]]) {
            f.answers = answers;
            assert.deepEqual((await read(at, [OPEN]))[1], expected, at + ': answers ' + answers);
        }
        // a newer check of System Health that failed wins over a look that did not find it
        f.look = { 7: 'gone' };
        for (const [answers, gone] of [[false, false], [true, true], [null, true]]) {
            f.answers = answers;
            assert.deepEqual((await read(at, [OPEN]))[1], { ...FOUND, gone }, at + ': gone, answers ' + answers);
        }
        f.answers = null;
        f.look = {};
        assert.deepEqual(await read(at, []), [0, null], at);
    }
    // not known is not the same as none
    const late = f.ask('/status', 'openFaults');
    await turn();
    await pass(1500);
    assert.equal(await late, null);
});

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

test('a hang of two hours still holds one look and one database connection', { timeout: 20000 }, async (t) => {
    const f = routes(), pass = clock(t);
    // every answer of the status reads real files, so it asks each five minutes of the two hours and not each minute
    for (let minute = 0; minute < 120; minute += 5) {
        const answer = f.ask('/status');
        await pass(5 * 60000);
        assert.equal(await answer, null);
    }
    assert.deepEqual([f.asked, f.waiting.length], [1, 1]);
    f.waiting.shift().reject(new Error('Connection lost'));
    await turn();
    const after = f.ask('/status');
    await turn();
    f.waiting.shift().resolve([OPEN]);
    assert.deepEqual(await after, FOUND);
});
// <Jun Kai end>
