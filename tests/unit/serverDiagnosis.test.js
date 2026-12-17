// Owner: Role 3, Jun Kai.
// Unit tests for what the readings from inside the kiosk servers say about an incident
// (backend/features/maintenance/serverDiagnosis.js): which incident kinds use them, what counts for and against each
// cause, and what stays unknown when readings are missing or a server restarted. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { diagnose, forIncident, groupOf } = require('../../backend/features/maintenance/serverDiagnosis');

const OPENED = '2026-12-17T04:00:00.000Z'; // 12:00 pm in Singapore
const O = Date.parse(OPENED);
const NOW = O + 60 * 60 * 1000;
const STARTED = '2026-12-17T01:00:00.000Z';
const slowDb = { detector: 'services', kind: 'slow', subject: 'database', opened_at: OPENED };
const memorySpike = { detector: 'spike', kind: 'high', subject: 'memory', opened_at: OPENED };
const cpuSpike = { detector: 'spike', kind: 'high', subject: 'cpu', opened_at: OPENED };

// one server's lines every 30 s from 10 minutes before the incident to 2 minutes after; change(s) edits the line at s seconds
function series({ pid = 10, started = STARTED, skip = [], change = () => ({}), from = -600, to = 120 } = {}) {
    const out = [];
    for (let s = from; s <= to; s += 30) {
        if (skip.some(([a, b]) => s >= a && s <= b)) continue;
        out.push({
            at: new Date(O + s * 1000).toISOString(), pid, started, cpu: 5, rssMb: 200, heapMb: 60, heapLimitMb: 4096,
            loopP99Ms: 2, loopMaxMs: 10, pcMemMb: 16384, cores: 8, queued: {}, limits: { main: 10 }, ...change(s)
        });
    }
    return out;
}
const quiet = () => ({ admin: series(), kiosk: series({ pid: 20 }) });
const causeOf = (result, key) => result.causes.find((c) => c.key === key);
const verdicts = (result) => Object.fromEntries(result.causes.map((c) => [c.key, c.verdict]));

test('only incident kinds that a server\'s own state can explain use the readings', () => {
    assert.equal(groupOf(memorySpike), 'memory');
    assert.equal(groupOf({ detector: 'drift', subject: 'memory' }), 'memory');
    assert.equal(groupOf({ detector: 'timeOfDay', subject: 'cpu' }), 'cpu');
    assert.equal(groupOf(slowDb), 'requests');
    assert.equal(groupOf({ detector: 'logs', kind: 'new' }), 'requests');
    for (const other of [
        { detector: 'services', kind: 'down', subject: 'email' }, { detector: 'tablets', kind: 'offline' },
        { detector: 'spike', kind: 'high', subject: 'gpu' },
        { detector: 'services', kind: 'put-back', subject: 'update' }, { detector: 'disk', kind: 'low' }
    ]) {
        assert.equal(groupOf(other), null, JSON.stringify(other));
        assert.deepEqual(diagnose({ ...other, opened_at: OPENED }, quiet(), NOW), { used: false });
    }
    assert.deepEqual(diagnose({ ...slowDb, opened_at: null }, quiet(), NOW), { used: false });
});

test('a test incident never gets the real readings, even with a real detector and a blocked server', async () => {
    const blocked = { admin: series({ change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0 } : {}) }), kiosk: series({ pid: 20 }) };
    assert.equal(causeOf(diagnose(slowDb, blocked, NOW), 'blocked').verdict, 'seen');
    for (const made of [
        { ...cpuSpike, fingerprint: 'test:spike:cpu' }, { ...slowDb, fingerprint: 'test:services:database' },
        { detector: 'test', kind: 'sample', opened_at: OPENED }
    ]) {
        assert.deepEqual(diagnose(made, blocked, NOW), { used: false, test: true }, JSON.stringify(made));
        assert.deepEqual(await forIncident(made, NOW, path.join(os.tmpdir(), 'no-such-readings-dir')), { used: false, test: true });
    }
});

test('a slow database with the admin server blocked for 1.8 s: blocked is seen, the rest is not seen', () => {
    const readings = quiet();
    readings.admin = series({ change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0 } : {}) });
    const result = diagnose(slowDb, readings, NOW);
    assert.equal(result.complete, true);
    assert.deepEqual(result.unknown, []);
    assert.deepEqual(result.readings, { admin: 25, kiosk: 25 });
    assert.deepEqual(verdicts(result), { pool: 'not seen', blocked: 'seen', busy: 'not seen', restart: 'not seen' });
    const blocked = causeOf(result, 'blocked');
    assert.equal(blocked.for[0], 'The admin server could not answer anything for 1.8 s (in the 30 s up to 12:00 pm).');
    // 0% of one core (under 0.5% before rounding) for 30 s is at most 0.15 s of CPU time, shown rounded up
    assert.equal(blocked.for[1], 'It used at most 0.2 s of CPU time in those 30 s, less than the 1.8 s it could not answer. So most of that time it was waiting, not working: ' +
        'on a file or disk call that holds everything up, or for the PC to give it time (the PC busy, short of memory, saving power or asleep).');
    assert.match(blocked.for[2], /runs the database check itself/);
    assert.equal(blocked.for.length, 3);
    assert.equal(causeOf(result, 'busy').against[0], 'The highest was 5% of one core (admin server). A full core is 90% or more.');
});

test('a block with enough CPU time for its own work, or with no reading before it, gets no waiting line', () => {
    const busy = quiet();
    // 10% of one core for 30 s is up to 3.15 s of CPU time, more than the 1.8 s block
    busy.admin = series({ change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 10 } : {}) });
    assert.equal(causeOf(diagnose(slowDb, busy, NOW), 'blocked').for.filter((t) => /^It used at most/.test(t)).length, 0);
    // the first reading kept for a process has no gap to measure the CPU time over
    const first = quiet();
    first.admin = series({ pid: 11, from: 0, change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0 } : {}) });
    first.admin = series({ to: -30 }).concat(first.admin);
    const blocked = causeOf(diagnose(slowDb, first, NOW), 'blocked');
    assert.equal(blocked.for[0], 'The admin server could not answer anything for 1.8 s (in the 30 s up to 12:00 pm).');
    assert.equal(blocked.for.filter((t) => /^It used at most/.test(t)).length, 0);
});

test('a blocked kiosk server is seen without blaming the database check', () => {
    const readings = quiet();
    readings.kiosk = series({ pid: 20, change: (s) => (s === -30 ? { loopMaxMs: 1000 } : {}) });
    const blocked = causeOf(diagnose(slowDb, readings, NOW), 'blocked');
    assert.deepEqual(blocked.for, ['The kiosk server could not answer anything for 1.0 s (in the 30 s up to 11:59 am).']);
});

test('requests that waited for a connection are added up per server and pool', () => {
    const readings = quiet();
    readings.admin = series({ change: (s) => (s === -60 ? { queued: { main: 4 } } : s === -30 ? { queued: { main: 2 } } : {}) });
    readings.kiosk = series({ pid: 20, change: (s) => (s === 0 ? { queued: { emailLookup: 1 }, limits: { main: 10, emailLookup: 1 } } : {}) });
    const pool = causeOf(diagnose(slowDb, readings, NOW), 'pool');
    assert.equal(pool.verdict, 'seen');
    assert.deepEqual(pool.for, [
        '6 requests in the admin server had to wait because all 10 connections of its main database pool were in use.',
        '1 request in the kiosk server had to wait because the only connection of its "emailLookup" database pool was in use.'
    ]);
});

test('missing readings with the same process are unknown, and "not seen" becomes "not seen in the readings kept"', () => {
    const readings = quiet();
    readings.admin = series({ skip: [[-300, -150]] });
    const result = diagnose(slowDb, readings, NOW);
    assert.equal(result.complete, false);
    assert.deepEqual(result.unknown, ['No readings from the admin server from 11:54 am to 11:58 am: it was stopped, blocked, or the PC was asleep.']);
    assert.deepEqual(verdicts(result), {
        pool: 'not seen in the readings kept', blocked: 'not seen in the readings kept',
        busy: 'not seen in the readings kept', restart: 'not seen in the readings kept'
    });
});

test('a restart inside the window is seen, and the readings it missed are unknown', () => {
    const readings = quiet();
    const restartedAt = new Date(O - 150 * 1000).toISOString();
    readings.kiosk = series({ pid: 20, to: -210 }).concat(series({ pid: 21, started: restartedAt, from: -120 }));
    const result = diagnose(slowDb, readings, NOW);
    assert.deepEqual(causeOf(result, 'restart').for, ['The kiosk server started again at 11:57 am.']);
    assert.deepEqual(result.unknown, ['No readings from the kiosk server from 11:56 am to 11:58 am, when it restarted.']);
    // a server that first started inside the window counts too, with the time before it as unknown
    readings.kiosk = series({ pid: 21, started: restartedAt, from: -120 });
    const fresh = diagnose(slowDb, readings, NOW);
    assert.deepEqual(causeOf(fresh, 'restart').for, ['The kiosk server started again at 11:57 am.']);
    assert.deepEqual(fresh.unknown, ['No readings from the kiosk server from 11:50 am to 11:58 am, when it restarted.']);
});

test('a quick restart with no reading missed still leaves the old process\'s last moments unknown', () => {
    const readings = quiet();
    readings.kiosk = series({ pid: 20, to: -180 }).concat(series({ pid: 21, started: new Date(O - 165 * 1000).toISOString(), from: -150 }));
    const result = diagnose(slowDb, readings, NOW);
    assert.deepEqual(result.unknown, ['No readings from the kiosk server for under a minute at 11:57 am, when it restarted.']);
    assert.deepEqual(verdicts(result), {
        pool: 'not seen in the readings kept', blocked: 'not seen in the readings kept',
        busy: 'not seen in the readings kept', restart: 'seen'
    });
});

test('no readings at all leave every cause not known; an unreadable file is said as such', () => {
    const none = diagnose(slowDb, { admin: [], kiosk: [] }, NOW);
    assert.deepEqual(verdicts(none), { pool: 'not known', blocked: 'not known', busy: 'not known', restart: 'not known' });
    assert.deepEqual(none.unknown, ['No readings from the admin server were kept for this time.', 'No readings from the kiosk server were kept for this time.']);
    const unreadable = diagnose(slowDb, { admin: null, kiosk: series({ pid: 20 }) }, NOW);
    assert.deepEqual(unreadable.unknown, ["The admin server's readings could not be read."]);
    assert.equal(causeOf(unreadable, 'busy').verdict, 'not seen in the readings kept');
});

test('readings outside the 10 minutes before to 2 minutes after are left out', () => {
    const readings = quiet();
    readings.admin = series({ from: -900, change: (s) => (s === -900 || s === 150 ? { loopMaxMs: 5000, cpu: 99 } : {}) }).concat(series({ from: 150, to: 150, change: () => ({ loopMaxMs: 5000 }) }));
    const result = diagnose(slowDb, readings, NOW);
    assert.equal(causeOf(result, 'blocked').verdict, 'not seen');
    assert.equal(result.readings.admin, 25);
});

test('a memory incident: the servers\' share of the PC and their own memory limit', () => {
    const small = diagnose(memorySpike, quiet(), NOW);
    assert.deepEqual(verdicts(small), { memoryShare: 'not seen', heap: 'not seen' });
    assert.equal(causeOf(small, 'memoryShare').against[0], "At most admin server 200 MB, kiosk server 200 MB: together 2% of the PC's 16 GB. Something else on the PC used the rest.");
    const readings = quiet();
    readings.admin = series({ change: (s) => (s === 60 ? { rssMb: 5000, heapMb: 3900 } : {}) });
    const big = diagnose(memorySpike, readings, NOW);
    assert.deepEqual(verdicts(big), { memoryShare: 'seen', heap: 'seen' });
    assert.equal(causeOf(big, 'heap').for[0], 'The admin server used 3900 MB of its 4096 MB limit at 12:01 pm.');
    // between a tenth and a quarter is not called either way
    readings.admin = series({ change: (s) => (s === 60 ? { rssMb: 2500 } : {}) });
    const middle = causeOf(diagnose(memorySpike, readings, NOW), 'memoryShare');
    assert.equal(middle.verdict, 'not known');
    assert.match(middle.unknown[0], /together 16% of the PC's 16 GB\. That is neither most nor a small part of it\.$/);
});

test('a CPU incident: a full core is counted per server, and the PC share needs the core count', () => {
    const readings = quiet();
    readings.admin = series({ change: (s) => (s >= 0 && s <= 60 ? { cpu: 95 } : {}) });
    const result = diagnose(cpuSpike, readings, NOW);
    assert.deepEqual(causeOf(result, 'busy').for, ['The admin server used 90% or more of its CPU core in 3 of its 30 s readings.']);
    assert.equal(causeOf(result, 'cpuShare').verdict, 'not known'); // 100% of one core out of 8 cores is 13%
    readings.admin = series({ change: () => ({ cores: null }) });
    readings.kiosk = series({ pid: 20, change: () => ({ cores: null }) });
    const noSize = causeOf(diagnose(cpuSpike, readings, NOW), 'cpuShare');
    assert.deepEqual([noSize.for, noSize.against, noSize.verdict], [[], [], 'not known']);
});

test('an incident that opened a moment ago is read up to now, not 2 minutes ahead', () => {
    const result = diagnose(slowDb, { admin: series({ to: 0 }), kiosk: series({ pid: 20, to: 0 }) }, O + 20 * 1000);
    assert.equal(result.to, new Date(O + 20 * 1000).toISOString());
    assert.equal(result.complete, true);
});

test('forIncident reads the day files, takes a database Date, and skips kinds the readings cannot explain', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-diagnosis-'));
    try {
        const lines = series({ change: (s) => (s === 30 ? { loopMaxMs: 2500 } : {}) });
        fs.writeFileSync(path.join(dir, 'admin-2026-12-17.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
        const result = await forIncident({ ...slowDb, opened_at: new Date(OPENED) }, NOW, dir);
        assert.equal(result.used, true);
        assert.equal(causeOf(result, 'blocked').verdict, 'seen');
        assert.deepEqual(result.unknown, ['No readings from the kiosk server were kept for this time.']);
        assert.deepEqual(await forIncident({ detector: 'tablets', kind: 'offline', opened_at: OPENED }, NOW, dir), { used: false });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
// <Jun Kai end>
