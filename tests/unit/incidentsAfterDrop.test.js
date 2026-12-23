// Owner: Role 3, Jun Kai.
// Unit tests for an outage, a restart and an update put back that are written while the database comes and goes
// (recordOutage, recordRestart and recordPutBack in backend/features/aiops/incidents.js): wherever the database goes
// away while one is written, the next try ends with the same incident and the same events as without the drop.
// The real engine runs over the memory store. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createEngine, memoryStore } = require('../../backend/features/aiops/incidents');
const { createRunner } = require('../../backend/features/aiops/engine');
const { createOutage } = require('../../backend/features/aiops/outage');
const settings = require('../../backend/features/aiops/settings');

const MIN = 60 * 1000;
const START = Date.parse('2026-12-10T02:00:00Z');
const iso = (ms) => new Date(ms).toISOString();
const gone = () => Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED', fatal: true });

// a store whose database goes away at query number at. landed: the query was done, only its answer was lost
function shaky() {
    const store = memoryStore();
    const drop = { at: 0, landed: false, calls: 0, writes: 0 };
    const guarded = Object.create(store);
    for (const name of ['listOpen', 'findResolvedSince', 'events', 'insert', 'update', 'addEvent']) {
        guarded[name] = async (...args) => {
            drop.calls += 1;
            if (['insert', 'update', 'addEvent'].includes(name)) drop.writes += 1;
            if (drop.calls !== drop.at) return store[name](...args);
            if (drop.landed) await store[name](...args);
            throw gone();
        };
    }
    return { store: guarded, drop };
}

function kiosk(cooldownMinutes = 30) {
    const { store, drop } = shaky();
    const world = { now: START, anomalies: [] };
    const engine = createEngine({ store, audit: () => {}, now: () => new Date(world.now), load: async () => ({}), detect: () => ({ anomalies: world.anomalies }),
        settings: () => ({ ...settings.DEFAULTS, cooldownMinutes }) });
    return { store, drop, world, engine };
}
const DOWN = { detector: 'services', kind: 'down', subject: 'database', severity: 'critical', title: 'Database down', explanation: 'x', evidence: {} };
const outage = (from, to) => ({ since: START + from * MIN, until: START + to * MIN, lastFailedAt: START + (to - 1) * MIN, failures: 4 });
const restart = (from, to) => ({ since: START + from * MIN, until: START + to * MIN, code: 1 });
const putBack = (from, to) => ({ since: START + from * MIN, until: START + to * MIN, from: 'v1.0.0-build.1', to: 'v1.0.0-build.2' });
// everything that is saved, without the ids of the events, which a real database also counts for failed tries
async function saved(store) {
    const out = [];
    for (const row of await store.list({ status: 'all', limit: 100 })) {
        const events = (await store.events(row.id)).sort((a, b) => a.id - b.id).map(({ type, at, detail }) => ({ type, at, detail }));
        out.push({ row, events });
    }
    return out;
}

// what is there before the record is written, the record, and the events it adds
const CASES = [
    ['an outage is a new incident', async () => {}, (k) => k.engine.recordOutage(outage(0, 8)), ['opened', 'resolved'], 3],
    ['an outage with no cooldown is a new incident', async () => {}, (k) => k.engine.recordOutage(outage(0, 8)), ['opened', 'resolved'], 3, 0],
    ['an outage soon after another opens that incident again', (k) => k.engine.recordOutage(outage(-20, -15)), (k) => k.engine.recordOutage(outage(0, 8)),
        ['opened', 'resolved', 'reopened', 'resolved'], 3],
    ['an outage soon after another with no cooldown is its own incident', (k) => k.engine.recordOutage(outage(-20, -15)), (k) => k.engine.recordOutage(outage(0, 8)),
        ['opened', 'resolved'], 3, 0],
    ['an outage soon after a false alarm is its own incident', async (k) => {
        const id = await k.engine.recordOutage(outage(-20, -15));
        await k.engine.setVerdict(id, 'false-alarm', 'admin');
    }, (k) => k.engine.recordOutage(outage(0, 8)), ['opened', 'resolved'], 3],
    ['an outage closes the incident that is open for the database', async (k) => {
        k.world.now = START - 2 * MIN;
        k.world.anomalies = [DOWN];
        await k.engine.tick();
        k.world.now = START + 8 * MIN;
    }, (k) => k.engine.recordOutage(outage(0, 8)), ['opened', 'resolved'], 2],
    ['an outage with no cooldown closes the incident that is open for the database', async (k) => {
        k.world.now = START - 2 * MIN;
        k.world.anomalies = [DOWN];
        await k.engine.tick();
        k.world.now = START + 8 * MIN;
    }, (k) => k.engine.recordOutage(outage(0, 8)), ['opened', 'resolved'], 2, 0],
    ['an outage closes an incident that opened at the same moment', async (k) => {
        k.world.anomalies = [DOWN];
        await k.engine.tick();
    }, (k) => k.engine.recordOutage(outage(0, 8)), ['opened', 'resolved'], 2],
    ['an outage closes an incident that is open again', async (k) => {
        await k.engine.recordOutage(outage(-20, -15));
        k.world.now = START - 2 * MIN;
        k.world.anomalies = [DOWN];
        await k.engine.tick();
        k.world.now = START + 8 * MIN;
    }, (k) => k.engine.recordOutage(outage(0, 8)), ['opened', 'resolved', 'reopened', 'resolved'], 2],
    ['a restart is a new incident', async () => {}, (k) => k.engine.recordRestart(restart(0, 1)), ['opened', 'resolved'], 3],
    ['a restart with no cooldown is a new incident', async () => {}, (k) => k.engine.recordRestart(restart(0, 1)), ['opened', 'resolved'], 3, 0],
    ['a restart soon after another opens that incident again', (k) => k.engine.recordRestart(restart(-10, -9)), (k) => k.engine.recordRestart(restart(0, 1)),
        ['opened', 'resolved', 'reopened', 'resolved'], 3],
    ['an update put back is a new incident', async () => {}, (k) => k.engine.recordPutBack(putBack(0, 5)), ['opened', 'resolved'], 3],
    ['an update put back right after another is its own incident', (k) => k.engine.recordPutBack(putBack(-5, 0)), (k) => k.engine.recordPutBack(putBack(0, 5)), ['opened', 'resolved'], 3]
];

for (const [name, before, write, types, writes, cooldown] of CASES) {
    test(`${name}, and the same after the database went away in the middle`, async () => {
        const start = async () => { const k = kiosk(cooldown); await before(k); Object.assign(k.drop, { calls: 0, writes: 0 }); return k; };
        const whole = await start();
        const id = await write(whole);
        const { calls } = whole.drop;
        assert.equal(whole.drop.writes, writes);
        const want = await saved(whole.store);
        assert.deepEqual(want.find((x) => x.row.id === id).events.map((e) => e.type), types);
        for (let at = 1; at <= calls; at++) for (const landed of [false, true]) {
            const k = await start();
            Object.assign(k.drop, { at, landed });
            const where = `the database went away at query ${at} of ${calls}, ${landed ? 'after' : 'before'} it was done`;
            await assert.rejects(() => write(k), { code: 'ECONNREFUSED' }, where);
            assert.equal(await write(k), id, where);
            assert.deepEqual(await saved(k.store), want, where);
            // the server stopped before it could note that the record is saved: the same record again writes nothing
            k.drop.writes = 0;
            assert.equal(await write(k), id, where);
            assert.equal(k.drop.writes, 0, where);
            assert.deepEqual(await saved(k.store), want, `${where}, and written once more`);
        }
        // two drops in a row
        for (let at = 1; at < calls; at++) for (let next = 1; next <= 3; next++) {
            const k = await start();
            Object.assign(k.drop, { at, landed: true });
            await assert.rejects(() => write(k));
            Object.assign(k.drop, { at: next, calls: 0 });
            await write(k).catch(() => {});
            assert.equal(await write(k), id);
            assert.deepEqual(await saved(k.store), want, `twice, first at query ${at} and then at query ${next}`);
        }
    });
}

// the failed check in the middle counts for the same outage, so the next try has the same start and a later end
const steps = (events) => events.map((e) => [e.type, e.at]);
for (const [name, before, , , , cooldown] of CASES.filter(([label]) => label.startsWith('an outage'))) {
    test(`${name}, and an outage that went on after the drop is saved with its later end`, async () => {
        const start = async () => { const k = kiosk(cooldown); await before(k); k.drop.calls = 0; return k; };
        const first = (k) => k.engine.recordOutage(outage(0, 8)), later = (k) => k.engine.recordOutage(outage(0, 60));
        const whole = await start();
        const id = await later(whole);
        const want = await saved(whole.store);
        const story = steps(want.find((x) => x.row.id === id).events);
        assert.deepEqual(story.at(-1), ['resolved', iso(START + 60 * MIN)]);
        const once = await start();
        await first(once);
        const { calls } = once.drop;
        for (let at = 1; at <= calls; at++) for (const landed of [false, true]) {
            const k = await start();
            Object.assign(k.drop, { at, landed });
            await assert.rejects(() => first(k));
            for (let i = 0; i < 2; i++) {
                assert.equal(await later(k), id);
                const got = await saved(k.store);
                assert.deepEqual(got.map((x) => x.row), want.map((x) => x.row), `query ${at}, landed ${landed}`);
                const events = steps(got.find((x) => x.row.id === id).events);
                // the end at 8 minutes was saved already: the history keeps it and says that the outage went on from there
                const kept = at === calls && landed ? [...story.slice(0, -1), ['resolved', iso(START + 8 * MIN)], ['reopened', iso(START + 8 * MIN)], story.at(-1)] : story;
                assert.deepEqual(events, kept, `query ${at}, landed ${landed}`);
            }
        }
    });
}

// a restart: outage.js never heard that the outage was saved, and works out its end again from the last failed check
const HANDED_IN = [
    ['soon, the end is the first check of the new server', { ...outage(0, 11), lastFailedAt: START + 7 * MIN }],
    ['after a long pause, the end is the last failed check', { ...outage(0, 7), lastFailedAt: START + 7 * MIN, endKnown: false }]
];
for (const [when, again] of HANDED_IN) {
    test(`an outage that is handed in again after a restart keeps the end that was saved: ${when}`, async () => {
        for (const before of [async () => {}, (k) => k.engine.recordOutage(outage(-20, -15))]) {
            const whole = kiosk();
            await before(whole);
            whole.drop.calls = 0;
            const id = await whole.engine.recordOutage(outage(0, 8));
            const { calls } = whole.drop;
            const want = await saved(whole.store);
            assert.equal(await whole.engine.recordOutage(again), id);
            assert.deepEqual(await saved(whole.store), want);
            // the server was killed in the middle of the first try, after the row was saved
            for (let at = 4; at <= calls; at++) for (const landed of [false, true]) {
                const k = kiosk();
                await before(k);
                Object.assign(k.drop, { calls: 0, at, landed });
                await assert.rejects(() => k.engine.recordOutage(outage(0, 8)));
                for (let i = 0; i < 2; i++) assert.equal(await k.engine.recordOutage(again), id);
                const got = await saved(k.store);
                assert.deepEqual(got.map((x) => x.row), want.map((x) => x.row));
                assert.deepEqual(got.map((x) => steps(x.events)), want.map((x) => steps(x.events)), `query ${at}, landed ${landed}`);
            }
        }
    });
}

test('an incident marked a false alarm between the drop and the next try still gets its events, and keeps the mark', async () => {
    const k = kiosk();
    k.drop.at = 4;
    await assert.rejects(() => k.engine.recordOutage(outage(0, 8)));
    const [row] = await k.store.list({ status: 'all' });
    await k.engine.setVerdict(row.id, 'false-alarm', 'admin');
    assert.equal(await k.engine.recordOutage(outage(0, 9)), row.id);
    const [{ row: after, events }, ...others] = await saved(k.store);
    assert.equal(others.length, 0);
    assert.deepEqual([after.verdict, after.resolved_at], ['false-alarm', iso(START + 9 * MIN)]);
    assert.deepEqual(steps(events), [['verdict', iso(START)], ['opened', iso(START)], ['resolved', iso(START + 9 * MIN)]]);
});

test('an outage keeps who acknowledged the open incident it closes, and forgets it for one that it opens again', async () => {
    const k = kiosk();
    k.world.now = START - 30 * MIN;
    k.world.anomalies = [DOWN];
    await k.engine.tick();
    const [{ id }] = await k.store.listOpen();
    await k.engine.acknowledge(id, 'admin');
    // no time of a last failed check, or one after the end: last seen at the end
    await k.engine.recordOutage({ ...outage(-28, -20), lastFailedAt: undefined });
    let row = await k.store.get(id);
    assert.deepEqual([row.status, row.acknowledged_by, row.last_seen_at], ['resolved', 'admin', iso(START - 20 * MIN)]);
    assert.equal(await k.engine.recordOutage({ ...outage(0, 8), lastFailedAt: START + 9 * MIN }), id);
    row = await k.store.get(id);
    assert.deepEqual([row.status, row.acknowledged_by, row.acknowledged_at, row.last_seen_at, row.occurrences], ['resolved', null, null, iso(START + 8 * MIN), 3]);
});

test('an outage soon after an incident with no facts opens that incident again', async () => {
    const k = kiosk();
    k.world.now = START - 30 * MIN;
    k.world.anomalies = [{ ...DOWN, evidence: null }];
    await k.engine.tick();
    const [{ id, evidence }] = await k.store.listOpen();
    assert.equal(evidence, null);
    k.world.now = START - 10 * MIN;
    await k.engine.resolve(id, 'admin', 'looked at it');
    assert.equal(await k.engine.recordOutage(outage(0, 8)), id);
    assert.deepEqual((await k.store.events(id)).map((e) => e.type), ['opened', 'resolved', 'reopened', 'resolved']);
});

test('a record whose times hold a part of a millisecond is saved once too', async () => {
    const k = kiosk();
    const record = { ...putBack(0, 5), since: START + 0.4, until: START + 5 * MIN + 0.6 };
    const id = await k.engine.recordPutBack(record);
    assert.equal(await k.engine.recordPutBack(record), id);
    assert.deepEqual(steps(await k.store.events(id)), [['opened', iso(START)], ['resolved', iso(START + 5 * MIN)]]);
});

test('an incident closed by hand after the end of an outage that is saved late gets that outage once, with its own times', async () => {
    const k = kiosk();
    k.world.now = START - 30 * MIN;
    k.world.anomalies = [DOWN];
    await k.engine.tick();
    const [{ id }] = await k.store.listOpen();
    k.world.now = START + 20 * MIN;
    await k.engine.resolve(id, 'admin', 'looked at it');
    const story = [['opened', iso(START - 30 * MIN)], ['resolved', iso(START + 20 * MIN)], ['reopened', iso(START)], ['resolved', iso(START + 8 * MIN)]];
    for (let i = 0; i < 2; i++) {
        assert.equal(await k.engine.recordOutage(outage(0, 8)), id);
        assert.deepEqual(steps((await saved(k.store))[0].events), story);
    }
});

test('an incident whose opening was never saved gets it with the time it opened, not the time of the outage', async () => {
    const k = kiosk();
    k.world.now = START - 2 * MIN;
    k.world.anomalies = [DOWN];
    const { drop } = k;
    k.store.insert = async (row) => { const id = await Object.getPrototypeOf(k.store).insert(row); drop.at = drop.calls + 1; return id; };
    await assert.rejects(() => k.engine.tick(), { code: 'ECONNREFUSED' });
    const id = await k.engine.recordOutage(outage(0, 8));
    assert.deepEqual(steps(await k.store.events(id)), [['opened', iso(START - 2 * MIN)], ['resolved', iso(START + 8 * MIN)]]);
});

// the admin server's detection over one database and one outage file; server(): a new start of it
async function detection(work) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-drop-'));
    const warn = console.warn;
    console.warn = () => {};
    try {
        const { store, drop } = shaky();
        const w = { store, drop, now: START, down: false, file: path.join(dir, 'outage.json') };
        const answers = new Proxy(store, { get: (target, key) => (...args) => (w.down ? Promise.reject(gone()) : target[key](...args)) });
        w.server = () => {
            const tracked = createOutage({ file: w.file });
            w.runner = createRunner({
                db: () => ({ all: (sql, params, done) => (w.down ? done(gone()) : done(null, [])) }), store: () => answers, now: () => new Date(w.now), audit: () => {},
                recorder: () => ({ start() {}, runs: () => [], latest: () => null, getStatus: () => ({ lastRunAt: null, lastError: null, runCount: 0 }) }),
                hardware: () => ({ read: () => ({ intervalSeconds: 60 }) }), env: () => ({}), tabletNames: () => ({ all: () => ({}) }), settings: () => settings.DEFAULTS,
                control: () => ({ readModeConfig: () => ({ mode: 'manual', kioskClosed: null }), readSchedulesConfig: () => ({ schedules: [] }) }),
                files: () => [], outage: () => tracked,
                restarts: () => ({ pending: () => false, ready: () => [] }), putBacks: () => ({ pending: () => false, ready: () => [] })
            });
        };
        w.server();
        w.minute = () => { w.now += MIN; return w.runner.runNow(); };
        w.failing = async (n) => { w.down = true; for (let i = 0; i < n; i++) await assert.rejects(w.minute, { code: 'ECONNREFUSED' }); w.down = false; };
        for (let i = 0; i < 6; i++) await w.minute();
        await work(w);
    } finally {
        console.warn = warn;
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

test('a server that stopped right after an outage was saved changes nothing about it when it runs again', async () => {
    for (const pause of [2, 60]) {
        await detection(async (w) => {
            await w.failing(4);
            const unsaved = fs.readFileSync(w.file);
            await w.minute();
            const want = await saved(w.store);
            assert.deepEqual(want.map((x) => x.events.map((e) => e.type)), [['opened', 'resolved']]);
            // killed before outage.js could write that this one is saved
            fs.writeFileSync(w.file, unsaved);
            w.now += pause * MIN;
            w.server();
            await w.minute();
            assert.deepEqual(await saved(w.store), want, `${pause} minutes later`);
            assert.deepEqual(JSON.parse(fs.readFileSync(w.file, 'utf8')), { current: null, finished: [] });
        });
    }
});

test('the running detection writes the missing events at the next check', async () => {
    await detection(async (w) => {
        const { store, drop, minute, failing } = w;
        await failing(4);
        await minute();
        await failing(5);
        // the database answers, takes the row and goes away again, before the history is written
        const { update } = store;
        store.update = async (...args) => { const done = await update(...args); drop.at = drop.calls + 1; store.update = update; return done; };
        await assert.rejects(minute, { code: 'ECONNREFUSED' });
        assert.equal((await saved(store))[0].events.length, 2);
        await minute();
        const [{ row, events }, ...others] = await saved(store);
        assert.equal(others.length, 0);
        assert.equal(row.status, 'resolved');
        assert.deepEqual(events.map((e) => e.type), ['opened', 'resolved', 'reopened', 'resolved']);
        assert.equal(events[2].at, iso(START + 12 * MIN));
        assert.equal(row.resolved_at, iso(w.now), 'the outage ended at the check that could save it');
        assert.equal(events[3].at, row.resolved_at);
        await minute();
        assert.equal((await saved(store))[0].events.length, 4);
    });
});
// <Jun Kai end>
