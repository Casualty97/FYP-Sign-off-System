// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A "Database slow" incident across a restart of the server, with the real health recorder, detectors and incident engine
// and a stand in for the database. The database is still slow after the restart, so nothing may say that it is over.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRecorder } = require('../../backend/features/aiops/healthRecorder');
const { assembleInput } = require('../../backend/features/aiops/input');
const detectors = require('../../backend/features/aiops/detectors');
const incidents = require('../../backend/features/aiops/incidents');

const MINUTE = 60 * 1000, NOW = Date.parse('2026-12-25T02:00:00Z');
const quietLog = (t) => ['log', 'warn', 'debug'].forEach((name) => t.mock.method(console, name, () => {}));

// a server PC: table holds the stored rounds and incidents the stored incidents, and both survive a restart of the server
function serverPc({ readable = () => true } = {}) {
    const world = { now: NOW, ms: 12, status: 'ok', table: [], store: incidents.memoryStore(), asked: 0 };
    const db = {
        run(sql, params, done) {
            if (sql.startsWith('INSERT')) for (const [at, key, status, ms] of params[0]) world.table.push({ id: world.table.length + 1, checked_at: new Date(Math.round(at / 1000) * 1000), check_key: key, status, latency_ms: ms });
            done(null);
        },
        all(sql, params, done) {
            world.asked++;
            if (!readable(world)) { done(Object.assign(new Error('no answer'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' })); return; }
            const [from, to, max] = params;
            done(null, world.table.filter((r) => ['database', 'kiosk'].includes(r.check_key) && r.checked_at >= from && r.checked_at <= to).sort((a, b) => b.checked_at - a.checked_at).slice(0, max));
        }
    };
    const down = () => world.status === 'down';
    const checks = {
        runAll: async () => ({ checkedAt: new Date(world.now).toISOString(), checks: [
            { key: 'database', status: world.status, latencyMs: down() ? null : world.ms, summary: 'x' }, { key: 'kiosk', status: 'ok', latencyMs: 5, summary: 'x' }] }),
        checkEmail: async () => null
    };
    let recorder, engine;
    world.start = () => {
        recorder = createRecorder({ checks: () => checks, db: () => db, now: () => world.now, getSettings: () => ({ healthEverySeconds: 300 }) });
        engine = incidents.createEngine({
            store: world.store, now: () => new Date(world.now), settings: () => ({ enabled: true, cooldownMinutes: 30, clearAfterMinutes: 10 }), audit: () => {},
            load: async () => assembleInput({ now: world.now, runs: recorder.runs(), runsBefore: recorder.before ? recorder.before() : [], healthEverySeconds: 300 }),
            detect: (input) => detectors.runAll(input, { detectors: Object.fromEntries(detectors.DETECTOR_KEYS.map((key) => [key, { enabled: key === 'services', sensitivity: 3 }])) })
        });
    };
    // n health rounds, 5 minutes apart, with the check of the engine every minute as on the real server
    world.rounds = async (n) => {
        for (let i = 0; i < n; i++) {
            await recorder.runNow();
            for (let m = 0; m < 5; m++) { await engine.tick(); world.now += MINUTE; }
        }
    };
    world.look = () => engine.tick();
    world.incidents = async () => (await world.store.list({ status: 'all' })).filter((i) => i.fingerprint === 'services:slow:database');
    world.start();
    return world;
}

test('an incident of a slow database stays open over a restart while the database is still slow', async (t) => {
    quietLog(t);
    const pc = serverPc();
    await pc.rounds(12);
    pc.ms = 760;
    await pc.rounds(3);
    assert.deepEqual((await pc.incidents()).map((i) => i.status), ['open']);
    pc.now += 2 * MINUTE;
    pc.start();
    await pc.rounds(8);
    const [incident, ...more] = await pc.incidents();
    assert.deepEqual([incident.status, more.length], ['open', 0], 'still slow for 40 minutes after the restart');
    assert.match(incident.title, /^Database slow: 760 ms, usually 12 ms$/);
    // it closes once the database answers normally, 10 minutes after the last slow answer
    pc.ms = 12;
    await pc.rounds(1);
    assert.equal((await pc.incidents())[0].status, 'open');
    await pc.rounds(3);
    assert.equal((await pc.incidents())[0].status, 'resolved');
});

test('a database that is slow from the start of the server on raises the alarm', async (t) => {
    quietLog(t);
    const pc = serverPc();
    await pc.rounds(12);
    pc.ms = 760;
    pc.start();
    await pc.rounds(3);
    const [incident] = await pc.incidents();
    assert.ok(incident, 'the usual time comes from the rounds before the restart');
    assert.match(incident.title, /^Database slow: 760 ms, usually 12 ms$/);
});

test('without a usual time to compare with an open incident still does not close while the answers are slow', async (t) => {
    quietLog(t);
    let readable = true;
    const pc = serverPc({ readable: () => readable });
    await pc.rounds(12);
    pc.ms = 760;
    await pc.rounds(3);
    readable = false;
    pc.start();
    await pc.rounds(8);
    const [incident] = await pc.incidents();
    assert.equal(incident.status, 'open');
    assert.ok(pc.now - Date.parse(incident.last_seen_at) <= MINUTE, 'and it counts as seen, so its closing never names an old time');
    // the table can be read again: the rounds from before the restart come back with the next round
    readable = true;
    const asked = pc.asked;
    await pc.rounds(2);
    assert.equal(pc.asked, asked + 1, 'read once');
});

test('a slow database is found after a weekend with the PC off, and an open incident does not close over it', async (t) => {
    quietLog(t);
    for (const restarted of [true, false]) {
        const pc = serverPc();
        await pc.rounds(12);
        pc.now += 62 * 60 * MINUTE;
        if (restarted) pc.start();
        // the first answers after a wake up are often slow for a moment, which is no alarm
        pc.ms = 900;
        await pc.rounds(1);
        pc.ms = 12;
        await pc.rounds(2);
        assert.equal((await pc.incidents()).length, 0);
        pc.now += 62 * 60 * MINUTE;
        if (restarted) pc.start();
        pc.ms = 760;
        await pc.rounds(3);
        assert.deepEqual((await pc.incidents()).map((i) => [i.status, i.title]), [['open', 'Database slow: 760 ms, usually 12 ms']], restarted ? 'restarted' : 'asleep');
        // asleep again: the first look comes before the first new check, so it says nothing new
        const seen = (await pc.incidents())[0].last_seen_at;
        pc.now += 62 * 60 * MINUTE;
        await pc.look();
        assert.deepEqual((await pc.incidents()).map((i) => [i.status, i.last_seen_at]), [['open', seen]]);
        await pc.rounds(3);
        assert.deepEqual((await pc.incidents()).map((i) => i.status), ['open']);
    }
});

test('a database that is slow for more than a day keeps its incident', async (t) => {
    quietLog(t);
    const pc = serverPc();
    await pc.rounds(12);
    pc.ms = 760;
    await pc.rounds(26 * 12);
    assert.deepEqual((await pc.incidents()).map((i) => i.status), ['open']);
});

test('a slow database that stops answering does not close as if it had recovered', async (t) => {
    quietLog(t);
    const pc = serverPc();
    await pc.rounds(12);
    pc.ms = 760;
    await pc.rounds(3);
    pc.status = 'down';
    await pc.rounds(6);
    assert.deepEqual((await pc.incidents()).map((i) => i.status), ['open']);
});
// <Jun Kai end>
