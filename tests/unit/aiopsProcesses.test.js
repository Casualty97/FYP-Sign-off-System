// Owner: Role 3, Jun Kai.
// Unit tests for the top programmes a CPU or memory incident keeps when it opens (processes.js). The reader is faked,
// so no PowerShell or ps runs. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const processes = require('../../backend/features/aiops/processes');
const incidents = require('../../backend/features/aiops/incidents');
const serverReadings = require('../../backend/features/aiops/serverReadings');

const AT = new Date('2026-12-14T03:00:00Z');
const reading = (detector, subject) => ({ detector, kind: 'x', subject });

test('only CPU and memory incidents of the reading detectors keep the top programmes', () => {
    assert.equal(processes.keptFor(reading('spike', 'cpu')), 'cpu');
    assert.equal(processes.keptFor(reading('spike', 'memory')), 'memory');
    assert.equal(processes.keptFor(reading('timeOfDay', 'memory')), 'memory');
    assert.equal(processes.keptFor(reading('drift', 'memory')), 'memory');
    assert.equal(processes.keptFor(reading('drift', 'disk')), null, 'disk use is not about programmes');
    assert.equal(processes.keptFor(reading('spike', 'gpu')), null);
    assert.equal(processes.keptFor(reading('services', 'database')), null);
    assert.equal(processes.keptFor(reading('disk', null)), null);
    assert.equal(processes.keptFor(null), null);
});

test('a memory incident saves the programmes read by memory as one event, names and amounts only', async () => {
    const store = incidents.memoryStore();
    const id = await store.insert({ fingerprint: 'spike:high:memory', detector: 'spike', kind: 'high', subject: 'memory', severity: 'warn', title: 't', status: 'open' });
    const asked = [];
    const read = async (by) => {
        asked.push(by);
        return [
            { name: 'Google Chrome', cpu: 4, memoryMb: 2100, commandLine: 'chrome.exe --secret', pid: 4120 },
            { name: 'Node.js', cpu: '2', memoryMb: 640, keep: 'the kiosk' }
        ];
    };
    const keep = processes.keepOnOpen({ store, read, now: () => AT });
    assert.equal(await keep(id, reading('spike', 'memory')), true);
    assert.deepEqual(asked, ['memory']);
    const events = (await store.events(id)).filter((e) => e.type === 'programmes');
    assert.equal(events.length, 1);
    assert.equal(new Date(events[0].at).toISOString(), AT.toISOString());
    assert.deepEqual(events[0].detail, {
        by: 'memory',
        programmes: [
            { name: 'Google Chrome', cpu: 4, memoryMb: 2100 },
            { name: 'Node.js', cpu: 2, memoryMb: 640, keep: 'the kiosk' }
        ]
    });
});

test('other incidents and an empty or broken reading save nothing', async () => {
    const store = incidents.memoryStore();
    const id = await store.insert({ fingerprint: 'services:down:email', detector: 'services', kind: 'down', subject: 'email', severity: 'warn', title: 't', status: 'open' });
    let reads = 0;
    const keep = processes.keepOnOpen({ store, read: async () => { reads++; return []; }, now: () => AT });
    assert.equal(await keep(id, reading('services', 'email')), false);
    assert.equal(reads, 0, 'the programmes are not even read for a mail incident');
    assert.equal(await keep(id, reading('spike', 'cpu')), false);
    assert.equal(reads, 1);
    const notAList = processes.keepOnOpen({ store, read: async () => null, now: () => AT });
    assert.equal(await notAList(id, reading('spike', 'cpu')), false);
    assert.equal((await store.events(id)).filter((e) => e.type === 'programmes').length, 0);
});

test('summarise drops Windows processes and the idle counters and puts the kiosk programmes together', () => {
    const list = processes.summarise([
        { name: 'Idle', cpu: 700, memoryBytes: 0 },
        { name: 'svchost#3', cpu: 50, memoryBytes: 900 * 1024 * 1024 },
        { name: 'chrome', cpu: 40, memoryBytes: 1500 * 1024 * 1024 },
        { name: 'chrome#1', cpu: 20, memoryBytes: 500 * 1024 * 1024 },
        { name: 'ollama', cpu: 0, memoryBytes: 300 * 1024 * 1024 },
        { name: 'ollama_llama_server', cpu: 0, memoryBytes: 900 * 1024 * 1024 }
    ], 'memory', 4);
    assert.deepEqual(list, [
        { name: 'Google Chrome', cpu: 15, memoryMb: 2000 },
        { name: 'Ollama', cpu: 0, memoryMb: 1200, keep: 'the local AI' }
    ]);
});

// the kiosk's own processes, told apart by process id and start time
const T0 = Date.parse('2026-12-14T02:00:00Z');
const node = (pid, ppid, startMs, cpu) => ({ name: 'node', pid, ppid, startMs, cpu, memoryBytes: 100 * 1024 * 1024 });
const ADMIN = { pid: 72032, startMs: T0 + 5000 };
const KIOSK = { pid: 164612, startMs: T0 + 6000 };

test('a Node.js process is the kiosk only when its pid and start time match a kiosk server, or it started one', () => {
    const rows = [
        node(72032, 177348, T0 + 5400, 200), // admin server, Windows age rounds to the second
        node(164612, 177348, T0 + 6000, 100), // kiosk server
        node(177348, 9000, T0 + 4000, 8), // the starter that runs both
        node(5555, 9000, T0, 300), // another program on Node.js
        { name: 'chrome', pid: 800, ppid: 1, startMs: T0, cpu: 40, memoryBytes: 0 }
    ];
    const list = processes.summarise(rows, 'cpu', 4, 5, [ADMIN, KIOSK]);
    assert.deepEqual(list, [
        { name: 'Node.js (the kiosk)', cpu: 77, memoryMb: 300, keep: 'the kiosk', kiosk: true },
        { name: 'Node.js (not identified as the kiosk)', cpu: 75, memoryMb: 100 },
        { name: 'Google Chrome', cpu: 10, memoryMb: 0 }
    ]);
});

test('no kiosk pids known: Node.js is listed plainly, with no claim either way', () => {
    const rows = [node(72032, 177348, T0 + 5000, 200), node(5555, 9000, T0, 300)];
    for (const kiosk of [null, undefined, []]) {
        assert.deepEqual(processes.summarise(rows, 'cpu', 4, 5, kiosk), [{ name: 'Node.js', cpu: 125, memoryMb: 200 }], String(kiosk));
    }
    // rows with no pid (a reading that could not give them) are never matched
    const noPid = processes.summarise([{ name: 'node', cpu: 200, memoryBytes: 0 }], 'cpu', 4, 5, [ADMIN]);
    assert.deepEqual(noPid, [{ name: 'Node.js', cpu: 50, memoryMb: 0 }]);
});

test('a reused pid is not the kiosk: the pid matches but the start time does not', () => {
    const later = processes.summarise([node(72032, 177348, ADMIN.startMs + 3001, 200)], 'cpu', 4, 5, [ADMIN]);
    assert.deepEqual(later.map((p) => p.name), ['Node.js (not identified as the kiosk)']);
    const earlier = processes.summarise([node(72032, 177348, ADMIN.startMs - 3001, 200)], 'cpu', 4, 5, [ADMIN]);
    assert.deepEqual(earlier.map((p) => p.name), ['Node.js (not identified as the kiosk)']);
    const unknownStart = processes.summarise([node(72032, 177348, NaN, 200)], 'cpu', 4, 5, [ADMIN]);
    assert.deepEqual(unknownStart.map((p) => p.name), ['Node.js (not identified as the kiosk)'], 'a pid alone proves nothing');
    // a parent pid that now belongs to a process started after its child is not the starter
    const reusedParent = processes.summarise([node(72032, 177348, ADMIN.startMs, 200), node(177348, 9000, ADMIN.startMs + 60000, 300)], 'cpu', 4, 5, [ADMIN]);
    assert.deepEqual(reusedParent.map((p) => p.name), ['Node.js (not identified as the kiosk)', 'Node.js (the kiosk)']);
    // only a node process can be the starter
    const shell = processes.summarise([node(72032, 177348, ADMIN.startMs, 200), { name: 'cmd', pid: 177348, ppid: 1, startMs: T0, cpu: 300, memoryBytes: 0 }], 'cpu', 4, 5, [ADMIN]);
    assert.deepEqual(shell.map((p) => p.name), ['cmd', 'Node.js (the kiosk)']);
    // a parent with no start time, or a pid that is not a real one, is never the kiosk
    const noStartParent = processes.summarise([node(72032, 177348, ADMIN.startMs, 200), node(177348, 9000, null, 300)], 'cpu', 4, 5, [ADMIN]);
    assert.deepEqual(noStartParent.map((p) => p.name), ['Node.js (not identified as the kiosk)', 'Node.js (the kiosk)']);
    for (const pid of [0, -1, 1.5, '72032']) {
        const odd = processes.summarise([node(pid, 1, ADMIN.startMs, 200)], 'cpu', 4, 5, [{ pid, startMs: ADMIN.startMs }]);
        assert.deepEqual(odd, [{ name: 'Node.js', cpu: 50, memoryMb: 100 }], String(pid));
    }
});

test('the kiosk pids come only from recent, readable server readings', async () => {
    const now = T0 + 600000;
    // built by the readings writer itself, so a renamed field there breaks this test instead of every live match
    const line = (atMs, pid, started) => serverReadings.lineOf({ now: atMs, pid, started: new Date(started).toISOString() });
    const read = (out) => async (from, to) => { assert.equal(to - from, processes.FRESH_MS); return out; };
    const fresh = await processes.kioskFromReadings({ now, read: read({ admin: [line(now - 20000, 72032, ADMIN.startMs), line(now - 50000, 72032, ADMIN.startMs)], kiosk: [line(now - 10000, 164612, KIOSK.startMs)] }) });
    assert.deepEqual(fresh, [ADMIN, KIOSK], 'one entry per pid and start');
    // a restarted server: both its old and new process are listed, each with its own start, so only a live match counts
    const restarted = await processes.kioskFromReadings({ now, read: read({ admin: [line(now - 80000, 72032, ADMIN.startMs), line(now - 5000, 9999, now - 20000)], kiosk: [] }) });
    assert.deepEqual(restarted, [ADMIN, { pid: 9999, startMs: now - 20000 }]);
    // readings older than the window, or dated after now, are not used even when the reader returns them
    assert.equal(await processes.kioskFromReadings({ now, read: read({ admin: [line(now - processes.FRESH_MS - 1, 72032, ADMIN.startMs), line(now + 1000, 72032, ADMIN.startMs)], kiosk: [] }) }), null);
    // one server's readings unreadable: no claim, rather than calling that server's process not the kiosk
    assert.equal(await processes.kioskFromReadings({ now, read: read({ admin: [line(now - 5000, 72032, ADMIN.startMs)], kiosk: null }) }), null);
    // no recent readings at all, or a broken line, or the read fails
    assert.equal(await processes.kioskFromReadings({ now, read: read({ admin: [], kiosk: [] }) }), null);
    assert.equal(await processes.kioskFromReadings({ now, read: read({ admin: [{ at: new Date(now).toISOString(), pid: '72032', started: 'x' }, null], kiosk: [] }) }), null);
    assert.equal(await processes.kioskFromReadings({ now, read: async () => { throw new Error('EACCES'); } }), null);
    assert.equal(await processes.kioskFromReadings({ now, read: async () => ({}) }), null);
    for (const pid of [0, -1, 1.5, '72032']) {
        assert.equal(await processes.kioskFromReadings({ now, read: read({ admin: [line(now - 5000, pid, ADMIN.startMs)], kiosk: [] }) }), null, String(pid));
    }
});

test('the Windows and Linux readings give each process its pid, parent and start time', () => {
    const at = T0 + 100000;
    const win = processes.parseWindows(JSON.stringify({ at, rows: [
        { Name: 'node', IDProcess: 72032, CreatingProcessID: 177348, ElapsedTime: 95, PercentProcessorTime: 50, WorkingSetPrivate: 1024 },
        { Name: 'Idle', IDProcess: 0, CreatingProcessID: 0, ElapsedTime: null, PercentProcessorTime: 700, WorkingSetPrivate: 8 }
    ] }));
    assert.deepEqual(win[0], { name: 'node', pid: 72032, ppid: 177348, startMs: T0 + 5000, cpu: 50, memoryBytes: 1024 });
    assert.equal(Number.isNaN(win[1].startMs), true, 'no age, no start time');
    // one process comes back as an object, and PowerShell 5.1 can wrap a list in { value }
    assert.equal(processes.parseWindows(JSON.stringify({ at, rows: { Name: 'node', IDProcess: 1, ElapsedTime: 1 } })).length, 1);
    assert.equal(processes.parseWindows(JSON.stringify({ at, rows: { value: [{ Name: 'a' }, { Name: 'b' }], Count: 2 } })).length, 2);
    assert.equal(Number.isNaN(processes.parseWindows(JSON.stringify({ rows: [{ Name: 'node', IDProcess: 1, ElapsedTime: 1 }] }))[0].startMs), true, 'no read time, no start time');
    assert.deepEqual(processes.parseWindows('not json'), []);
    assert.deepEqual(processes.parseWindows(''), []);
    const ps = processes.parsePs('  4120     1   300  12.5 20480 node\n bad line\n   77  4120     2   0.0   100 my tool\n', at);
    assert.deepEqual(ps, [
        { name: 'node', pid: 4120, ppid: 1, startMs: at - 300000, cpu: 12.5, memoryBytes: 20480 * 1024 },
        { name: 'my tool', pid: 77, ppid: 4120, startMs: at - 2000, cpu: 0, memoryBytes: 100 * 1024 }
    ]);
});

test('the saved list keeps kiosk: true on a matched entry, and never a pid or a start time', async () => {
    const store = incidents.memoryStore();
    const id = await store.insert({ fingerprint: 'spike:high:cpu', detector: 'spike', kind: 'high', subject: 'cpu', severity: 'warn', title: 't', status: 'open' });
    const read = async () => [
        { name: 'Node.js (the kiosk)', cpu: 30, memoryMb: 300, keep: 'the kiosk', kiosk: true, pid: 72032, startMs: T0 },
        { name: 'Node.js (not identified as the kiosk)', cpu: 20, memoryMb: 100, kiosk: 'yes' }
    ];
    assert.equal(await processes.keepOnOpen({ store, read, now: () => AT })(id, reading('spike', 'cpu')), true);
    const saved = (await store.events(id)).find((e) => e.type === 'programmes').detail.programmes;
    assert.deepEqual(saved, [
        { name: 'Node.js (the kiosk)', cpu: 30, memoryMb: 300, keep: 'the kiosk', kiosk: true },
        { name: 'Node.js (not identified as the kiosk)', cpu: 20, memoryMb: 100 }
    ]);
});

test('the page says "leave it running" only for a Node.js entry matched by process id, never for an old list saved by name', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const page = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'incidents.js'), 'utf8');
    const escapeHtmlSafe = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const { incidentBusiestList } = vm.runInContext(`${page}\n({ incidentBusiestList });`, vm.createContext({ document: { addEventListener() {} }, window: {}, console, escapeHtmlSafe }));
    const old = incidentBusiestList([{ name: 'Node.js', cpu: 2, memoryMb: 640, keep: 'the kiosk' }], 'cpu');
    assert.equal(old, '<strong>Node.js</strong> (2 %, may include the kiosk)');
    const matched = incidentBusiestList([{ name: 'Node.js (the kiosk)', cpu: 30, memoryMb: 300, keep: 'the kiosk', kiosk: true }], 'cpu');
    assert.equal(matched, '<strong>Node.js (the kiosk)</strong> (30 %, leave it running)');
    const other = incidentBusiestList([{ name: 'Node.js (not identified as the kiosk)', cpu: 20, memoryMb: 100 }], 'cpu');
    assert.equal(other, '<strong>Node.js (not identified as the kiosk)</strong> (20 %)');
    assert.doesNotMatch(other, /leave it running|end it/);
    const db = incidentBusiestList([{ name: 'MySQL', cpu: 5, memoryMb: 400, keep: "the kiosk's database" }], 'cpu');
    assert.match(db, /the kiosk's database: leave it running/);
});

test('top() matches the kiosk pids it is given, and a test reader alone compares none', async () => {
    const reader = async () => [node(72032, 1, ADMIN.startMs, 400)];
    assert.deepEqual((await processes.top('cpu', { reader })).map((p) => p.name), ['Node.js']);
    assert.deepEqual((await processes.top('cpu', { reader, kiosk: async () => [ADMIN] })).map((p) => p.name), ['Node.js (the kiosk)']);
    assert.deepEqual((await processes.top('cpu', { reader, kiosk: async () => [KIOSK] })).map((p) => p.name), ['Node.js (not identified as the kiosk)']);
});
// <Jun Kai end>
