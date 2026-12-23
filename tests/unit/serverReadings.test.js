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
const { EventEmitter } = require('events');
const mysql = require('mysql2');
const readings = require('../../backend/features/aiops/serverReadings');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'server-readings-'));

// Other programs on a busy PC add their own delay to a measured block, so a measurement that misses its range is taken
// again, three times at most. A reading that is wrong misses it every time.
async function measured(run) {
    for (let left = 2; ; left--) {
        const dir = tempDir();
        try {
            return await run(dir);
        } catch (error) {
            if (!left) throw error;
        } finally {
            readings.stop();
            fs.rmSync(dir, { recursive: true, force: true });
        }
    }
}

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
        now: Date.parse('2026-12-17T12:00:00.000Z'), mono: 3600000.4, spanMs: 30000.2, cpuMicros: 15000000,
        mem: { rss: 300 * 1048576, heapUsed: 80 * 1048576 }, heapLimit: 4096 * 1048576,
        loopP99Ns: 45e6, loopMaxNs: 1520e6, pcMem: 16384 * 1048576, cores: 8,
        queued: { main: 3 }, limits: { main: 10 }, watched: ['main'], pid: 42, started: '2026-12-17T11:00:00.000Z'
    });
    assert.deepEqual(line, {
        at: '2026-12-17T12:00:00.000Z', pid: 42, started: '2026-12-17T11:00:00.000Z', mono: 3600000, spanMs: 30000, cpuMs: 15000,
        cpu: 50, rssMb: 300, heapMb: 80, heapLimitMb: 4096, loopP99Ms: 25, loopMaxMs: 1500, pcMemMb: 16384, cores: 8,
        queued: { main: 3 }, limits: { main: 10 }, watched: ['main']
    });
    // an empty delay histogram and a zero length span give "not known", not zero
    const empty = readings.lineOf({ now: 0, spanMs: 0, cpuMicros: 5, mem: {}, loopP99Ns: 0, loopMaxNs: 0, queued: {}, limits: {} });
    assert.deepEqual([empty.cpu, empty.cpuMs, empty.spanMs, empty.mono, empty.loopMaxMs, empty.rssMb], [null, null, null, null, null, null]);
    assert.deepEqual(empty.watched, []);
});

test('a block that starts right after a reading still reaches the next reading', async () => {
    // how late the check after the reset ran is used when the monitor's own figure is lower, and only then
    const base = { now: 0, spanMs: 30000, cpuMicros: 0, mem: {}, loopP99Ns: 30e6, loopMaxNs: 32e6, queued: {}, limits: {} };
    assert.deepEqual([readings.lineOf(base).loopMaxMs, readings.lineOf(base).loopP99Ms], [12, 10]);
    assert.deepEqual([readings.lineOf({ ...base, afterResetMs: 1172.4 }).loopMaxMs, readings.lineOf({ ...base, afterResetMs: 1172.4 }).loopP99Ms], [1172, 10]);
    assert.equal(readings.lineOf({ ...base, afterResetMs: 5 }).loopMaxMs, 12);
    assert.equal(readings.lineOf({ ...base, loopP99Ns: 0, loopMaxNs: 0, afterResetMs: 900 }).loopMaxMs, 900);
    // a real 400 ms block that starts the moment a reading is taken: the monitor alone reads it as about 15 ms
    await measured(async (dir) => {
        assert.equal(readings.start({ server: 'admin', pools: () => [], dir }), true);
        await new Promise((resolve) => setTimeout(resolve, 100));
        const first = readings.tick();
        const from = performance.now();
        while (performance.now() - from < 400) { /* the block */ }
        await first;
        await new Promise((resolve) => setTimeout(resolve, 100));
        const line = await readings.tick();
        assert.ok(line.loopMaxMs >= 300 && line.loopMaxMs <= 450, `loopMaxMs ${line.loopMaxMs}`);
    });
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const busy = (ms) => { const from = performance.now(); while (performance.now() - from < ms) { /* the block */ } };

// the first reading in the day file. It is written a moment after it is taken, which can take a while on a busy PC
async function firstLine(dir) {
    const written = () => fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).find((text) => text.includes('\n'));
    for (let i = 0; i < 100 && !written(); i++) await sleep(50);
    return JSON.parse(written().split('\n')[0]);
}

test('a block that ends just as a reading is due, with another timer due then too, still reaches that reading', async () => {
    // the other timer lets the reading's timer run before the monitor's held back sample; the reading waits for the
    // end of that turn of the loop, when the monitor has recorded the block (taken straight away it read about 15 ms)
    await measured(async (dir) => {
        readings.start({ server: 'admin', pools: () => [], dir, every: 400 });
        await sleep(200);
        setTimeout(() => {}, 0);
        setImmediate(() => busy(450));
        const first = await firstLine(dir);
        assert.ok(first.loopMaxMs >= 300 && first.loopMaxMs <= 500, `loopMaxMs ${first.loopMaxMs}`);
    });
});

test('how late a reading ran, and how long the rest of its turn took, go into it even when the monitor saw nothing', async () => {
    // the swapped monitor has a sample but no delay, so only the reading's own timer can tell. The reading is due 200 ms
    // after the start, inside a block of 400 ms, and runs about 250 ms late. The second time another timer that is due
    // with it holds the same turn up for 600 ms more
    for (const [rest, least, most] of [[0, 200, 320], [600, 580, 720]]) {
        await measured(async (dir) => {
            let real;
            try {
                readings.start({ server: 'admin', pools: () => [], dir, every: 200 });
                real = readings._state.loop;
                readings._state.loop = { count: 1, max: 0, percentile: () => 0, reset() {}, disable() {} };
                if (rest) setTimeout(() => busy(rest), 200);
                await sleep(50);
                busy(400);
                const first = await firstLine(dir);
                assert.ok(first.loopMaxMs >= least && first.loopMaxMs <= most, `rest ${rest}: loopMaxMs ${first.loopMaxMs}`);
            } finally {
                if (real) readings._state.loop = real; // the real monitor is the one to stop
            }
        });
    }
});

test('a check left over from an older reading adds nothing to a newer one, and the checks go on until the monitor has a sample', async () => {
    await measured(async (dir) => {
        let real;
        try {
            readings.start({ server: 'admin', pools: () => [], dir });
            await sleep(100);
            // a block between two readings taken back to back: the first reading's check runs late, after the second reset
            const first = readings.tick();
            busy(300);
            const second = readings.tick();
            await Promise.all([first, second]);
            await sleep(100);
            const third = await readings.tick();
            assert.ok(third.loopMaxMs !== null && third.loopMaxMs < 100, `loopMaxMs ${third.loopMaxMs}`);
            // a monitor with no sample yet: a block that starts after the first check is still caught by a later one
            real = readings._state.loop;
            readings._state.loop = { count: 0, max: 0, percentile: () => 0, reset() {}, disable() {} };
            await readings.tick();
            await sleep(60);
            busy(200);
            await sleep(50);
            const line = await readings.tick();
            assert.ok(line.loopMaxMs >= 150 && line.loopMaxMs <= 250, `loopMaxMs ${line.loopMaxMs}`);
        } finally {
            if (real) readings._state.loop = real; // the real monitor is the one to stop
        }
    });
});

test('a real reading from this process is written to its day file and read back', async () => {
    const dir = tempDir();
    const linesBefore = readings.status().lines;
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
        assert.equal(readings.status().lines, linesBefore + 1);
    } finally {
        readings.stop();
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a pool reported as it is made is watched from then on; one only found at a reading counts from the next reading', async () => {
    const dir = tempDir();
    const fake = (limit) => Object.assign(new EventEmitter(), { config: { connectionLimit: limit } });
    const [first, made, found] = [fake(10), fake(2), fake(1)];
    let report = null;
    let list = [['first', first]];
    try {
        assert.equal(readings.start({ server: 'admin', pools: () => list, onNewPool: (fn) => { report = fn; }, dir }), true);
        report('made', made); // made between two readings: none of its waits can be from before it existed
        made.emit('enqueue');
        list = [['first', first], ['found', found]]; // found by the next reading, which may have missed waits before it
        const one = await readings.tick();
        assert.deepEqual([one.limits.first, one.limits.made, one.limits.found], [10, 2, 1]);
        assert.deepEqual(['first', 'made', 'found'].map((n) => one.watched.includes(n)), [true, true, false]);
        assert.equal(one.queued.made, 1);
        const two = await readings.tick();
        assert.equal(two.watched.includes('found'), true);
        assert.ok(Math.abs(two.mono - two.spanMs - one.mono) <= 1, `${one.mono} ${two.mono} ${two.spanMs}`);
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
