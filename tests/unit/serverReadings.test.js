// Owner: Role 3, Jun Kai.
// Unit tests for the readings from inside the kiosk servers (backend/features/aiops/serverReadings.js): the database
// pool's wait event with no database at all, one real reading written and read back, damaged and missing files, and
// the 3 day clean up. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mysql = require('mysql2');
const readings = require('../../backend/features/aiops/serverReadings');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'server-readings-'));

test('a request that finds every connection in use is counted, with no database to answer', async () => {
    // nothing listens on port 1: the first request takes the only connection, the next two have to wait
    const pool = mysql.createPool({ host: '127.0.0.1', port: 1, user: 'nobody', connectionLimit: 1, connectTimeout: 2000 });
    readings.watchPools([['probe', pool]]);
    readings.watchPools([['probe', pool]]); // watched once, so each wait is counted once
    for (let i = 0; i < 3; i++) pool.getConnection(() => {});
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(readings._state.queued.probe, 2);
    await new Promise((resolve) => pool.end(() => resolve()));
    delete readings._state.queued.probe;
});

test('a line keeps the CPU as a share of one core, sizes in MB and only the delay above the 20 ms step', () => {
    const line = readings.lineOf({
        now: Date.parse('2026-12-17T12:00:00.000Z'), wallMs: 30000, cpuMicros: 15000000,
        mem: { rss: 300 * 1048576, heapUsed: 80 * 1048576 }, heapLimit: 4096 * 1048576,
        loopP99Ns: 45e6, loopMaxNs: 1520e6, pcMem: 16384 * 1048576, cores: 8,
        queued: { main: 3 }, limits: { main: 10 }, pid: 42, started: '2026-12-17T11:00:00.000Z'
    });
    assert.deepEqual(line, {
        at: '2026-12-17T12:00:00.000Z', pid: 42, started: '2026-12-17T11:00:00.000Z', cpu: 50, rssMb: 300, heapMb: 80,
        heapLimitMb: 4096, loopP99Ms: 25, loopMaxMs: 1500, pcMemMb: 16384, cores: 8, queued: { main: 3 }, limits: { main: 10 }
    });
    // an empty delay histogram and a zero length interval give "not known", not zero
    const empty = readings.lineOf({ now: 0, wallMs: 0, cpuMicros: 5, mem: {}, loopP99Ns: 0, loopMaxNs: 0, queued: {}, limits: {} });
    assert.equal(empty.cpu, null);
    assert.equal(empty.loopMaxMs, null);
    assert.equal(empty.rssMb, null);
});

test('a real reading from this process is written to its day file and read back', async () => {
    const dir = tempDir();
    try {
        assert.equal(readings.start({ server: 'teapot', dir }), false);
        assert.equal(readings.start({ server: 'admin', pools: () => [], dir }), true);
        assert.equal(readings.start({ server: 'kiosk', dir }), false); // one sampler per process
        await new Promise((resolve) => setTimeout(resolve, 150)); // some time for the CPU and delay readings to cover
        const line = await readings.tick();
        assert.equal(line.pid, process.pid);
        assert.ok(Number.isFinite(line.cpu) && line.cpu >= 0, `cpu ${line.cpu}`);
        assert.ok(Number.isFinite(line.loopMaxMs) && line.loopMaxMs >= 0, `loopMaxMs ${line.loopMaxMs}`);
        assert.ok(line.rssMb > 0 && line.heapLimitMb > 0 && line.pcMemMb > 0 && line.cores >= 1, JSON.stringify(line));
        const name = `admin-${line.at.slice(0, 10)}.jsonl`;
        assert.deepEqual(fs.readdirSync(dir), [name]);
        const at = Date.parse(line.at);
        const back = await readings.readWindow(at - 1000, at + 1000, dir);
        assert.deepEqual(back.admin, [line]);
        assert.deepEqual(back.kiosk, []);
        assert.equal(readings.status().lines, 1);
    } finally {
        readings.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('reading skips damaged lines and lines outside the window, and crosses midnight', async () => {
    const dir = tempDir();
    try {
        const one = { at: '2026-12-16T23:59:30.000Z', pid: 1 };
        const two = { at: '2026-12-17T00:00:00.000Z', pid: 1 };
        fs.writeFileSync(path.join(dir, 'kiosk-2026-12-16.jsonl'), `{"at":"2026-12-16T20:00:00.000Z"}\n${JSON.stringify(one)}\nnot json\n`);
        fs.writeFileSync(path.join(dir, 'kiosk-2026-12-17.jsonl'), `${JSON.stringify(two)}\n{"at":"garbage"}\n\n`);
        const back = await readings.readWindow(Date.parse('2026-12-16T23:50:00Z'), Date.parse('2026-12-17T00:10:00Z'), dir);
        assert.deepEqual(back.kiosk, [one, two]);
        assert.deepEqual(back.admin, []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a day file that exists but cannot be read gives null for that server, not an empty list', async () => {
    const dir = tempDir();
    try {
        fs.mkdirSync(path.join(dir, 'admin-2026-12-17.jsonl')); // a folder with the file's name: reading it fails
        const back = await readings.readWindow(Date.parse('2026-12-17T01:00:00Z'), Date.parse('2026-12-17T02:00:00Z'), dir);
        assert.equal(back.admin, null);
        assert.deepEqual(back.kiosk, []);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('each server deletes only its own files older than 3 days', async () => {
    const dir = tempDir();
    try {
        for (const name of ['admin-2026-12-13.jsonl', 'admin-2026-12-14.jsonl', 'admin-2026-12-17.jsonl', 'kiosk-2026-12-01.jsonl', 'notes.txt']) {
            fs.writeFileSync(path.join(dir, name), '');
        }
        const removed = await readings.prune(dir, 'admin', Date.parse('2026-12-17T12:00:00Z'));
        assert.equal(removed, 1);
        assert.deepEqual(fs.readdirSync(dir).sort(), ['admin-2026-12-14.jsonl', 'admin-2026-12-17.jsonl', 'kiosk-2026-12-01.jsonl', 'notes.txt']);
        assert.equal(await readings.prune(path.join(dir, 'missing'), 'admin', Date.now()), 0);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});
// <Jun Kai end>
