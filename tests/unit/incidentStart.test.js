// Owner: Role 3, Jun Kai.
// Unit tests for the start of an incident's newest opening (startedAt in backend/features/maintenance/serverDiagnosis.js):
// the history route and the incident file route both send it, and every part of the file but the comparison with earlier
// incidents is for that opening, so the page only has to compare two times. The histories are written by the real incident engine over the memory store.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
// what the database is asked, answered with nothing found
const asked = [];
stub('../../backend/core/db', {
    all: (sql, params, done) => { asked.push({ sql, params }); done(null, []); },
    get: (sql, params, done) => done(null, null),
    run: () => { throw new Error('nothing is written here'); }
});
const settings = require('../../backend/features/aiops/settings');
settings.read = () => ({ ...settings.DEFAULTS });
require('../../backend/features/aiops/serverReadings').readWindow = async () => ({ admin: [], kiosk: [] });
require('../../backend/features/maintenance/incidentEvidence').forIncident = async () => null;

const { createEngine, memoryStore } = require('../../backend/features/aiops/incidents');
const { latestStart } = require('../../backend/features/aiops/episodes');
const { startedAt, windowOf, BEFORE_MS } = require('../../backend/features/maintenance/serverDiagnosis');
const engine = require('../../backend/features/aiops/engine');
const aiopsRoutes = require('../../backend/features/aiops/routes');
const maintenanceRoutes = require('../../backend/features/maintenance/routes');
// how many hours of the server log the file route asks for
let logHours = 0;
engine.logs = (hours) => { logHours = hours; return []; };

const MIN = 60 * 1000;
const T0 = Date.now() - 6 * 60 * MIN;
const iso = (ms) => new Date(ms).toISOString();

// calls the handler of a route the way express does, after the sign in check
async function ask(router, path, id) {
    const route = router.stack.find((layer) => layer.route && layer.route.path === path && layer.route.methods.get).route;
    const answer = { status: 200, body: null };
    const res = { status(code) { answer.status = code; return res; }, json(body) { answer.body = JSON.parse(JSON.stringify(body)); return res; } };
    await route.stack[route.stack.length - 1].handle({ params: { id: String(id) }, query: {}, session: { user: { username: 'admin', role: 'admin' } } }, res);
    return answer;
}

// an incident engine with a clock of its own, whose incidents the routes read
function kiosk() {
    const clock = { now: T0 };
    const store = memoryStore();
    const incidents = createEngine({ store, settings: () => ({ ...settings.DEFAULTS, cooldownMinutes: 30 }), load: async () => ({}), audit: () => {}, now: () => clock.now });
    for (const name of ['get', 'events', 'list']) engine.store[name] = store[name];
    return { clock, store, incidents };
}
// what the two routes say about one incident
async function said(id) {
    asked.length = 0;
    const story = await ask(aiopsRoutes, '/incidents/:id', id), file = await ask(maintenanceRoutes, '/incident-file/:id', id);
    assert.equal(story.status, 200);
    assert.equal(file.status, 200);
    return { started: story.body.started, file: file.body.file };
}

test('the history and the file of an incident name the same start, and the parts of the file are for that opening', async () => {
    const { store, incidents } = kiosk();
    const outage = (from, to) => incidents.recordOutage({ since: T0 + from * MIN, until: T0 + to * MIN, failedChecks: 3 });
    const id = await outage(0, 5);
    let now = await said(id);
    assert.equal(now.started, iso(T0), 'opened once');
    assert.equal(now.file.to, iso(T0));
    // opened again within the cooldown: the same incident, whose row keeps its first opening time
    assert.equal(await outage(20, 28), id);
    assert.equal((await store.get(id)).opened_at, iso(T0));
    now = await said(id);
    assert.equal(now.started, iso(T0 + 20 * MIN));
    assert.deepEqual([now.file.from, now.file.to], [iso(T0 - 10 * MIN), iso(T0 + 20 * MIN)], 'part 1 covers the 30 minutes before the newest opening');
    assert.equal(now.file.servers.started, now.file.to);
    assert.equal(now.file.impact.from, now.file.to);
    // the admin actions and the hardware reading are looked up for that opening too
    const span = (table) => asked.find((q) => q.sql.includes(table)).params.filter((p) => p instanceof Date).map((d) => d.getTime() - T0);
    assert.deepEqual(span('FROM audit_logs'), [-10 * MIN, 20 * MIN]);
    assert.deepEqual(span('FROM hardware_samples'), [5 * MIN, 21 * MIN]);
    assert.ok(Date.now() - logHours * 60 * MIN < T0 - 10 * MIN, 'the server log reaches back to the start of part 1');
});

test('an opening written between two reads of the history never splits a file: it is read once for all its parts', async () => {
    const { store, incidents } = kiosk();
    const id = await incidents.recordOutage({ since: T0, until: T0 + 5 * MIN, failedChecks: 3 });
    let reads = 0;
    const events = store.events;
    engine.store.events = async (key) => {
        const list = await events(key);
        reads += 1;
        if (reads === 1) await incidents.recordOutage({ since: T0 + 20 * MIN, until: T0 + 28 * MIN, failedChecks: 3 });
        return list;
    };
    const { body } = await ask(maintenanceRoutes, '/incident-file/:id', id);
    assert.equal(reads, 1);
    assert.deepEqual([body.file.to, body.file.servers.started, body.file.impact.from], [iso(T0), iso(T0), iso(T0)]);
});

test('an incident with no readings of its own and a test incident have a start too', async () => {
    const { store, incidents, clock } = kiosk();
    const tablet = await store.insert({ fingerprint: 'tablets:offline:1', detector: 'tablets', kind: 'offline', subject: 'tablet 1', severity: 'warn', title: 'Tablet 1 is offline',
        status: 'open', opened_at: iso(T0), last_seen_at: iso(T0), occurrences: 1 });
    await store.addEvent(tablet, 'opened', {}, iso(T0));
    clock.now = T0 + 10 * MIN;
    const made = await incidents.openTest('admin');
    for (const [id, start] of [[tablet, T0], [made.id, T0 + 10 * MIN]]) {
        const now = await said(id);
        assert.deepEqual([now.started, now.file.to, now.file.servers.used], [iso(start), iso(start), false]);
    }
});

test('the start is the one the readings are looked up around', () => {
    const at = (m) => iso(T0 + m * MIN);
    const row = (opened, resolved) => ({ id: 7, detector: 'services', subject: 'kiosk', opened_at: at(opened), resolved_at: resolved === null ? null : at(resolved) });
    const now = T0 + 60 * MIN;
    const cases = [
        [row(0, 10), [], 0],
        [row(0, 10), [{ id: 1, type: 'opened', at: at(0) }, { id: 2, type: 'resolved', at: at(10) }], 0],
        [row(0, null), [{ id: 1, type: 'opened', at: at(0) }, { id: 2, type: 'resolved', at: at(10) }, { id: 3, type: 'reopened', at: at(40) }], 40],
        // an outage written later that joins the last opening from an earlier start
        [row(0, 45), [{ id: 1, type: 'opened', at: at(0) }, { id: 2, type: 'resolved', at: at(10) }, { id: 3, type: 'reopened', at: at(40) }, { id: 4, type: 'resolved', at: at(42) },
            { id: 5, type: 'reopened', at: at(38) }, { id: 6, type: 'resolved', at: at(45) }], 38],
        // a reopening after the incident closed, or after now, belongs to another time
        [row(0, 10), [{ id: 1, type: 'opened', at: at(0) }, { id: 2, type: 'resolved', at: at(5) }, { id: 3, type: 'reopened', at: at(20) }], 0],
        [row(0, null), [{ id: 1, type: 'opened', at: at(0) }, { id: 2, type: 'resolved', at: at(5) }, { id: 3, type: 'reopened', at: at(70) }], 0],
        // the incident itself starts after now: the clock was set back
        [row(80, null), [{ id: 1, type: 'opened', at: at(80) }], 80]
    ];
    for (const [incident, events, start] of cases) {
        assert.equal(startedAt(incident, events, now), at(start), JSON.stringify(events));
        assert.equal(startedAt(incident, events, now), iso(windowOf(incident, now, latestStart(events))[0] + BEFORE_MS));
    }
});
// <Jun Kai end>
