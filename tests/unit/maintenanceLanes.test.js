// Owner: Role 3, Jun Kai.
// Unit tests for the CPU, Memory, GPU and Disk lanes of the Maintenance timeline: the hours the server sends
// (backend/features/maintenance/resources.js) and the shapes, marks and playback stretch the page works out from them
// (frontend/admin/js/maintenanceLanes.js). An hour with nothing saved must stay a gap. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceLanes.js'), 'utf8');
const lanes = vm.runInThisContext(`${src}\nmaintenanceLanes;`, { filename: 'maintenanceLanes.js' });
const resources = require('../../backend/features/maintenance/resources');

const HOUR = 3600000;
const T0 = Date.parse('2026-12-08T00:00:00Z');
const hour = (i, cpu, memory = null, disk = null) => ({ t: T0 + i * HOUR, n: 6, cpu, memory, disk });

test('the server keeps each hour that has a reading, oldest first, and drops an hour where nothing was read', () => {
    const rows = [
        { t: (T0 + HOUR) / 1000, n: 6, cpu: 12.345, cpuMax: 40, memory: 55.55, memoryMax: 61, disk: 70.04, diskMax: 70.1 },
        { t: T0 / 1000, n: 3, cpu: '8.2', cpuMax: '9', memory: null, memoryMax: null, disk: null, diskMax: null },
        { t: (T0 + 2 * HOUR) / 1000, n: 4, cpu: null, cpuMax: null, memory: null, memoryMax: null, disk: null, diskMax: null },
        { t: (T0 + 3 * HOUR) / 1000, n: 0, cpu: 5, cpuMax: 5, memory: 5, memoryMax: 5, disk: 5, diskMax: 5 }
    ];
    const hours = resources.hoursOf(rows);
    assert.deepEqual(hours.map((h) => h.t), [T0, T0 + HOUR], 'an hour with no part read and an hour with no samples are left out');
    assert.deepEqual(hours[0], { t: T0, n: 3, cpu: 8.2, cpuMax: 9, memory: null, memoryMax: null, gpu: null, gpuMax: null, disk: null, diskMax: null }, 'a part that was not read stays null, never 0');
    assert.equal(hours[1].cpu, 12.3);
    assert.equal(hours[1].memory, 55.6);
    assert.deepEqual(resources.hoursOf(null), []);
});

test('the server asks for the past 7 days and 3 hours, from a whole hour', async () => {
    const dbPath = require.resolve('../../backend/core/db');
    const asked = [];
    const had = require.cache[dbPath];
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { all: (sql, params, cb) => { asked.push({ sql, params }); cb(null, [{ t: T0 / 1000, n: 2, cpu: 10, cpuMax: 20, memory: 30, memoryMax: 31, disk: 50, diskMax: 50 }]); } } };
    try {
        const now = T0 + 30 * 60000;
        const out = await resources.load(now);
        assert.equal(asked.length, 1);
        assert.match(asked[0].sql, /FROM hardware_samples WHERE sampled_at >= \? GROUP BY t ORDER BY t/);
        assert.equal(asked[0].params[0].getTime(), T0 - 7 * 24 * HOUR - 3 * HOUR, 'the first hour is a whole hour, 7 days and 3 hours back');
        assert.deepEqual({ from: out.from, to: out.to, hourMs: out.hourMs, n: out.hours.length }, { from: T0 - 7 * 24 * HOUR - 3 * HOUR, to: now, hourMs: HOUR, n: 1 });
    } finally {
        if (had) require.cache[dbPath] = had; else delete require.cache[dbPath];
    }
});

test('each lane takes only its own incidents, GPU spikes mark the GPU lane, and test incidents mark no lane', () => {
    const cases = [
        [{ detector: 'spike', kind: 'high', subject: 'cpu' }, 'cpu'],
        [{ detector: 'timeOfDay', kind: 'high', subject: 'memory' }, 'memory'],
        [{ detector: 'drift', kind: 'rising', subject: 'memory' }, 'memory'],
        [{ detector: 'drift', kind: 'rising', subject: 'disk' }, 'disk'],
        [{ detector: 'disk', kind: 'filling', subject: null }, 'disk'],
        [{ detector: 'spike', kind: 'high', subject: 'gpu' }, 'gpu'],
        [{ detector: 'timeOfDay', kind: 'high', subject: 'gpu' }, 'gpu'],
        [{ detector: 'spike', kind: 'high', subject: 'gpu', test: true }, null],
        [{ detector: 'services', kind: 'down', subject: 'database' }, null],
        [{ detector: 'spike', kind: 'high', subject: 'cpu', test: true }, null],
        [null, null]
    ];
    for (const [inc, want] of cases) assert.equal(lanes.laneOf(inc), want, JSON.stringify(inc));
});

test('a lane is drawn as one flat step per hour and breaks at an hour with nothing saved', () => {
    const hours = [hour(0, 50), hour(1, 60), hour(3, 70)];
    const p = lanes.paths(hours, 'cpu', T0, 4 * HOUR);
    assert.equal(p.line, 'M0.00 50.0 H250.00 V40.0 H500.00 M750.00 30.0 H1000.00');
    assert.equal(p.area, 'M0.00 100 V50.0 H250.00 V40.0 H500.00 V100 Z M750.00 100 V30.0 H1000.00 V100 Z');
    assert.deepEqual(lanes.paths(hours, 'memory', T0, 4 * HOUR), { area: '', line: '' }, 'a part never read draws nothing at all');
    assert.equal(lanes.runs([hour(0, 1), hour(1, null), hour(2, 3)], 'cpu').length, 2, 'a null reading inside the hours is a gap too');
});

test('a reading outside the timeline is clipped to its edges, and values stay between 0 and 100 %', () => {
    const p = lanes.paths([hour(-1, 120), hour(0, -5)], 'cpu', T0, 2 * HOUR);
    assert.equal(p.line, 'M0.00 100.0 H500.00', 'the hour before the start has no width and is skipped, -5 % draws as 0 %');
    assert.equal(p.area, 'M0.00 100 V100.0 H500.00 V100 Z', 'the filled shape still starts with a move when its first hour was skipped');
    const q = lanes.paths([hour(0, 120)], 'cpu', T0, HOUR);
    assert.equal(q.line, 'M0.00 0.0 H1000.00');
});

test('the hour that is still going is drawn only up to now', () => {
    const p = lanes.paths([hour(0, 20), hour(1, 40)], 'cpu', T0, 4 * HOUR, T0 + HOUR + 30 * 60000);
    assert.equal(p.line, 'M0.00 80.0 H250.00 V60.0 H375.00', 'half of the second hour has passed, so its step ends at its middle');
    assert.equal(lanes.paths([hour(1, 40)], 'cpu', T0, 4 * HOUR, T0 + HOUR).line, '', 'an hour that starts at now has no width yet');
});

test('the hour under the pointer is found, and an hour with nothing saved gives null', () => {
    const hours = [hour(0, 10), hour(2, 30)];
    assert.equal(lanes.hourAt(hours, T0 + 59 * 60000).cpu, 10);
    assert.equal(lanes.hourAt(hours, T0 + HOUR + 1), null);
    assert.equal(lanes.hourAt(hours, T0 + 2 * HOUR).cpu, 30);
});

test('a lane marks each of its incidents from its opening to its end, cut to the timeline', () => {
    const now = T0 + 10 * HOUR;
    const iso = (t) => new Date(t).toISOString();
    const list = [
        { id: 1, detector: 'spike', subject: 'cpu', opened_at: iso(T0 + 2 * HOUR), status: 'resolved', end: T0 + 3 * HOUR },
        { id: 2, detector: 'spike', subject: 'cpu', opened_at: iso(T0 - 5 * HOUR), status: 'resolved', end: T0 + HOUR },
        { id: 3, detector: 'spike', subject: 'cpu', opened_at: iso(T0 + 8 * HOUR), status: 'open', end: null },
        { id: 4, detector: 'spike', subject: 'cpu', opened_at: iso(T0 - 9 * HOUR), status: 'resolved', end: T0 - 8 * HOUR },
        { id: 5, detector: 'spike', subject: 'memory', opened_at: iso(T0 + 2 * HOUR), status: 'open', end: null }
    ];
    const endOf = (inc, n) => (inc.end === null ? n : inc.end);
    const m = lanes.marks(list, 'cpu', T0, now, endOf);
    assert.deepEqual(m.map((x) => [x.inc.id, x.a - T0, x.b - T0]), [[2, 0, HOUR], [1, 2 * HOUR, 3 * HOUR], [3, 8 * HOUR, 10 * HOUR]],
        'one that ended before the timeline is left out, an open one reaches now, one from another lane is not here');
});

test('a clicked moment plays back with the moment in the middle, never past now and never older than the server keeps', () => {
    const now = T0 + 10 * 24 * HOUR;
    assert.deepEqual(lanes.playWindow(now - HOUR, now), { from: now - 24 * HOUR, to: now }, 'near now the stretch ends now');
    const mid = now - 3 * 24 * HOUR;
    assert.deepEqual(lanes.playWindow(mid, now), { from: mid - 12 * HOUR, to: mid + 12 * HOUR });
    const old = now - 8 * 24 * HOUR + 10 * 60000;
    const oldest = now - 8 * 24 * HOUR + 5 * 60000;
    assert.deepEqual(lanes.playWindow(old, now), { from: oldest, to: oldest + 24 * HOUR }, 'at the edge the stretch starts at the oldest time and still holds the moment');
    assert.equal(lanes.playWindow(now - 8 * 24 * HOUR, now), null, 'older than the server keeps');
    assert.equal(lanes.playWindow(now + 1, now), null, 'a future moment');
    assert.equal(lanes.playWindow(NaN, now), null);
    for (const at of [now, now - 7 * 24 * HOUR, old]) {
        const w = lanes.playWindow(at, now);
        assert.ok(w.to - w.from <= 24 * HOUR && w.from <= at && at <= w.to && w.to <= now, `the stretch holds ${at}`);
    }
});

test('the GPU lane: the server averages gpu_percent, an hour with only a GPU reading is kept, and a PC with no GPU draws nothing', async () => {
    assert.deepEqual(lanes.LANES, ['cpu', 'memory', 'gpu', 'disk'], 'the same order as the readings on the page');
    assert.equal(lanes.NAME.gpu, 'GPU');
    const rows = [
        { t: T0 / 1000, n: 2, cpu: null, cpuMax: null, memory: null, memoryMax: null, gpu: '33.33', gpuMax: '80', disk: null, diskMax: null },
        { t: (T0 + HOUR) / 1000, n: 2, cpu: 10, cpuMax: 10, memory: 20, memoryMax: 20, gpu: null, gpuMax: null, disk: 30, diskMax: 30 }
    ];
    const hours = resources.hoursOf(rows);
    assert.equal(hours.length, 2, 'an hour where only the GPU was read is still an hour with a reading');
    assert.deepEqual([hours[0].gpu, hours[0].gpuMax, hours[1].gpu], [33.3, 80, null]);
    assert.equal(lanes.paths(hours, 'gpu', T0, 2 * HOUR).line, 'M0.00 66.7 H500.00', 'the GPU line stops at the hour with no GPU reading');
    const noGpu = resources.hoursOf([rows[1]]);
    assert.deepEqual(lanes.paths(noGpu, 'gpu', T0, 2 * HOUR), { area: '', line: '' }, 'a PC that never saved a GPU reading draws no GPU line');

    const dbPath = require.resolve('../../backend/core/db');
    const asked = [];
    const had = require.cache[dbPath];
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { all: (sql, params, cb) => { asked.push(sql); cb(null, rows); } } };
    try {
        const out = await resources.load(T0 + 2 * HOUR);
        assert.match(asked[0], /AVG\(gpu_percent\) AS gpu, MAX\(gpu_percent\) AS gpuMax/);
        assert.equal(out.hours[0].gpu, 33.3);
    } finally {
        if (had) require.cache[dbPath] = had; else delete require.cache[dbPath];
    }
});
// <Jun Kai end>
