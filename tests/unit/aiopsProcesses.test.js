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

test('two MySQL installs are two entries, and neither is called the kiosk\'s for certain', () => {
    const mysql = (pid, ppid, cpu, mb) => ({ name: pid % 2 ? 'mysqld#1' : 'mysqld', pid, ppid, cpu, memoryBytes: mb * 1024 * 1024 });
    const list = (rows, by = 'cpu') => processes.summarise(rows, by, 4, 6);
    // on Windows one install is two processes, the second started by the first
    const first = [mysql(101, 1000, 0, 8), mysql(102, 101, 180, 500)], second = [mysql(201, 1000, 0, 8), mysql(202, 201, 60, 4000)];
    assert.deepEqual(list(first), [{ name: 'MySQL', cpu: 45, memoryMb: 508, keep: "the kiosk's database" }]);
    const MAYBE = "one of 2 MySQL servers on this PC, so it may be the kiosk's database";
    const both = [{ name: 'MySQL', cpu: 45, memoryMb: 508, keep: MAYBE }, { name: 'MySQL', cpu: 15, memoryMb: 4008, keep: MAYBE }];
    assert.deepEqual(list([...second, ...first]), both);
    assert.deepEqual(list([first[1], second[1], second[0], first[0]], 'memory'), [both[1], both[0]]);
    // the other install counts also when it is too idle to be listed
    assert.deepEqual(list([...first, mysql(201, 1000, 0, 8), mysql(202, 201, 1, 400)]).map((p) => p.keep), [MAYBE]);
    // a list without a process id or a parent cannot tell installs apart, so it stays one entry
    assert.equal(list([...first, { ...second[1], ppid: NaN }]).length, 1);
    assert.equal(list([...first, { ...second[1], pid: undefined }]).length, 1);
    // two that name each other as parent (a process id used again) end the search
    assert.equal(list([mysql(101, 102, 40, 8), mysql(102, 101, 40, 8)]).reduce((sum, p) => sum + p.cpu, 0), 20);
});

// the kiosk's own processes, told apart by process id and start time
const T0 = Date.parse('2026-12-14T02:00:00Z');
const node = (pid, ppid, startMs, cpu) => ({ name: 'node', pid, ppid, startFrom: startMs, startTo: startMs, cpu, memoryBytes: 100 * 1024 * 1024 });
const ADMIN = { pid: 72032, startMs: T0 + 5000 };
const KIOSK = { pid: 164612, startMs: T0 + 6000 };
const BOTH = { admin: [ADMIN], kiosk: [KIOSK] };
const adminRow = (startMs = ADMIN.startMs) => node(72032, 177348, startMs, 200);
const kioskRow = () => node(164612, 177348, KIOSK.startMs, 100);
const YES = 'Node.js (the kiosk)', OTHER = 'Node.js (not identified as the kiosk)', PLAIN = 'Node.js';
const namesOf = (rows, kiosk, limit = 6) => processes.summarise(rows, 'cpu', 4, limit, kiosk).map((p) => p.name);

test('a Node.js process is the kiosk only when its pid and start time match a kiosk server, or it started one', () => {
    const rows = [
        node(72032, 177348, T0 + 5400, 200), // admin server, the age is in whole seconds
        kioskRow(),
        node(177348, 9000, T0 + 4000, 8), // the starter that runs both
        node(5555, 9000, T0, 300), // another program on Node.js
        { name: 'chrome', pid: 800, ppid: 1, startFrom: T0, startTo: T0, cpu: 40, memoryBytes: 0 }
    ];
    assert.deepEqual(processes.summarise(rows, 'cpu', 4, 5, BOTH), [
        { name: YES, cpu: 77, memoryMb: 300, keep: 'the kiosk', kiosk: true },
        { name: OTHER, cpu: 75, memoryMb: 100 },
        { name: 'Google Chrome', cpu: 10, memoryMb: 0 }
    ]);
});

test('with one kiosk server not found, a Node.js process that matches nothing is plain Node.js, because it may be that server', () => {
    const rows = [adminRow(), node(164612, 177348, KIOSK.startMs, 390)];
    // the kiosk server is stuck, so its last reading is too old: it is the busy one, and the list must not disown it
    assert.deepEqual(processes.summarise(rows, 'cpu', 4, 5, { admin: [ADMIN], kiosk: [] }), [
        { name: PLAIN, cpu: 98, memoryMb: 100 },
        { name: YES, cpu: 50, memoryMb: 100, keep: 'the kiosk', kiosk: true }
    ]);
    assert.deepEqual(namesOf(rows, { admin: [], kiosk: [KIOSK] }), [YES, PLAIN]);
    assert.deepEqual(namesOf(rows, { admin: [ADMIN] }), [PLAIN, YES], 'a server missing from the readings');
    // the kiosk server was started again a moment ago: its only readings are from the process that ended
    assert.deepEqual(namesOf([adminRow(), node(9999, 177348, T0 + 500000, 390)], BOTH), [PLAIN, YES]);
    assert.deepEqual(namesOf(rows, BOTH), [YES], 'both found');
    assert.deepEqual(namesOf([...rows, node(5555, 1, T0, 40)], BOTH), [YES, OTHER], 'both found, so another one can be told apart');
});

test('no kiosk pids known: Node.js is listed plainly, with no claim either way', () => {
    const rows = [adminRow(), node(5555, 9000, T0, 300)];
    for (const kiosk of [null, undefined, {}, { admin: null, kiosk: null }, { admin: [], kiosk: [] }]) {
        assert.deepEqual(processes.summarise(rows, 'cpu', 4, 5, kiosk), [{ name: PLAIN, cpu: 125, memoryMb: 200 }], JSON.stringify(kiosk));
    }
    // a row with no usable pid is never matched, and never told apart either
    for (const pid of [undefined, NaN, 0, -1, 1.5, '72032']) {
        const odd = { ...node(pid, 1, ADMIN.startMs, 80) };
        assert.deepEqual(namesOf([adminRow(), kioskRow(), odd], BOTH), [YES, PLAIN], String(pid));
        assert.deepEqual(namesOf([odd], { admin: [{ pid, startMs: ADMIN.startMs }], kiosk: [] }), [PLAIN], String(pid));
    }
});

test('a reused pid is not the kiosk: the start time must fit too, up to 3 s off', () => {
    const at = (offset) => namesOf([adminRow(ADMIN.startMs + offset)], BOTH)[0];
    for (const offset of [-3000, -2999, 0, 2999, 3000]) assert.equal(at(offset), YES, `${offset} ms`);
    for (const offset of [-3001, 3001, NaN]) assert.equal(at(offset), PLAIN, `${offset} ms`);
    // a list that took 8 s to read: the process may have started anywhere in those 8 s, and up to 3 s around them
    const slow = (offset) => namesOf([{ ...adminRow(), startFrom: ADMIN.startMs - offset, startTo: ADMIN.startMs - offset + 8000 }], BOTH)[0];
    for (const offset of [-3000, 0, 4000, 8000, 11000]) assert.equal(slow(offset), YES, `the list began ${offset} ms before`);
    for (const offset of [-3001, 11001]) assert.equal(slow(offset), PLAIN, `the list began ${offset} ms before`);
});

test('the starter is only the node process that started a kiosk server itself, in any order of the list', () => {
    const tool = node(300, 1, T0 - 60000, 4), starter = node(177348, 300, T0, 8), a = adminRow(), k = kioskRow();
    for (const rows of [[tool, starter, a, k], [k, a, starter, tool], [a, k, tool, starter], [starter, tool, k, a]]) {
        const list = processes.summarise(rows, 'cpu', 4, 5, BOTH);
        assert.deepEqual(list.map((p) => [p.name, p.cpu, p.memoryMb]), [[YES, 77, 300], [OTHER, 1, 100]], 'the program two levels up is not the kiosk');
    }
    // a parent pid that now belongs to a process started after its child is not the starter; 3 s later still fits
    const parentAt = (offset) => namesOf([adminRow(), kioskRow(), node(177348, 1, ADMIN.startMs + offset, 40)], { admin: [ADMIN], kiosk: [KIOSK] });
    assert.deepEqual(parentAt(4000), [YES], '3 s after the kiosk server it also started');
    assert.deepEqual(parentAt(4001), [YES, OTHER]);
    assert.deepEqual(parentAt(NaN), [YES, OTHER], 'no start time');
    // only a node process can be the starter
    assert.deepEqual(namesOf([a, k, { name: 'cmd', pid: 177348, ppid: 1, startFrom: T0, startTo: T0, cpu: 40, memoryBytes: 0 }], BOTH), [YES, 'cmd']);
});

test('a programme that only has the name of something else is not counted with it', () => {
    const named = (name, cpu) => ({ name, pid: 5, ppid: 1, startFrom: T0, startTo: T0, cpu, memoryBytes: 0 });
    for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty.exe']) {
        assert.deepEqual(processes.summarise([named(name, 40)], 'cpu', 4), [{ name: name.replace('.exe', ''), cpu: 10, memoryMb: 0 }]);
    }
    const spoof = processes.summarise([adminRow(), kioskRow(), named('Node.js (the kiosk).exe', 40)], 'cpu', 4, 5, BOTH);
    assert.deepEqual(spoof.map((p) => [p.cpu, p.kiosk]), [[75, true], [10, undefined]]);
    const client = processes.summarise([named('mysql', 40), named('mysqld', 80)], 'cpu', 4);
    assert.deepEqual(client, [{ name: 'MySQL', cpu: 20, memoryMb: 0, keep: "the kiosk's database" }, { name: 'mysql', cpu: 10, memoryMb: 0 }]);
});

test('the kiosk pids come only from recent, readable server readings', async () => {
    const now = T0 + 600000;
    // built by the readings writer itself, so a renamed field there breaks this test instead of every live match
    const line = (atMs, pid, started) => serverReadings.lineOf({ now: atMs, pid, started: new Date(started).toISOString() });
    const ask = (out) => processes.kioskFromReadings({ now, read: async (from, to) => { assert.deepEqual([from, to], [now - 90000, now]); return out; } });
    const admin = (age, pid = ADMIN.pid) => line(now - age, pid, ADMIN.startMs);
    const kiosk = [line(now - 10000, KIOSK.pid, KIOSK.startMs)];
    assert.deepEqual(await ask({ admin: [admin(20000), admin(50000)], kiosk }), BOTH, 'one entry per pid and start');
    // a restarted server: both its old and new process are listed, each with its own start, so only a live match counts
    assert.deepEqual(await ask({ admin: [admin(80000), line(now - 5000, 9999, now - 20000)], kiosk: [] }), { admin: [ADMIN, { pid: 9999, startMs: now - 20000 }], kiosk: [] });
    // exactly 90 s old still counts, and so does a reading of this moment; older ones and ones dated later do not
    for (const age of [0, 90000]) assert.deepEqual((await ask({ admin: [admin(age)], kiosk })).admin, [ADMIN], `${age} ms`);
    for (const age of [90001, -1]) assert.deepEqual(await ask({ admin: [admin(age)], kiosk }), { admin: [], kiosk: [KIOSK] }, `${age} ms`);
    // a server whose file cannot be read, or that is missing from the answer, has no process: the labels then make no claim
    assert.deepEqual(await ask({ admin: [admin(5000)], kiosk: null }), { admin: [ADMIN], kiosk: [] });
    assert.deepEqual(await ask({ admin: [admin(5000)] }), { admin: [ADMIN], kiosk: [] });
    // nothing usable at all, a broken line, or a read that fails
    assert.equal(await ask({ admin: [], kiosk: [] }), null);
    assert.equal(await ask({ admin: [{ at: new Date(now).toISOString(), pid: 72032, started: 'x' }, null], kiosk: [] }), null);
    assert.equal(await ask(null), null);
    assert.equal(await processes.kioskFromReadings({ now, read: async () => { throw new Error('EACCES'); } }), null);
    for (const pid of [0, -1, 1.5, '72032']) assert.equal(await ask({ admin: [admin(5000, pid)], kiosk: [] }), null, String(pid));
});

test('the Windows and Linux readings give each process its pid, parent and when it can have started', () => {
    const from = T0 + 100000, to = from + 1200;
    const rows = [
        { Name: 'node', IDProcess: 72032, CreatingProcessID: 177348, ElapsedTime: 95, PercentProcessorTime: 50, WorkingSetPrivate: 1024 },
        { Name: 'Idle', IDProcess: 0, CreatingProcessID: 0, ElapsedTime: null, PercentProcessorTime: 700, WorkingSetPrivate: 8 },
        { Name: 'odd', IDProcess: 9, CreatingProcessID: 1, ElapsedTime: -5, PercentProcessorTime: 0, WorkingSetPrivate: 8 }
    ];
    const win = processes.parseWindows(JSON.stringify({ from, to, rows }));
    assert.deepEqual(win[0], { name: 'node', pid: 72032, ppid: 177348, startFrom: T0 + 5000, startTo: T0 + 6200, cpu: 50, memoryBytes: 1024 });
    const none = (row, why) => assert.deepEqual([row.startFrom, row.startTo], [NaN, NaN], why);
    none(win[1], 'no age');
    none(win[2], 'an age below zero');
    for (const clock of [{}, { from }, { to }, { from: to, to: from }]) none(processes.parseWindows(JSON.stringify({ ...clock, rows }))[0], 'no clock, or one that went back');
    // one process comes back as an object, and PowerShell 5.1 can wrap a list in { value }
    assert.equal(processes.parseWindows(JSON.stringify({ from, to, rows: rows[0] })).length, 1);
    assert.equal(processes.parseWindows(JSON.stringify({ from, to, rows: { value: rows, Count: 3 } })).length, 3);
    assert.deepEqual(processes.parseWindows('not json'), []);
    assert.deepEqual(processes.parseWindows(''), []);
    const ps = processes.parsePs('  4120     1   300  12.5 20480 node\n bad line\n   77  4120     2   0.0   100 my tool\n', from, to);
    assert.deepEqual(ps, [
        { name: 'node', pid: 4120, ppid: 1, startFrom: from - 300000, startTo: to - 300000, cpu: 12.5, memoryBytes: 20480 * 1024 },
        { name: 'my tool', pid: 77, ppid: 4120, startFrom: from - 2000, startTo: to - 2000, cpu: 0, memoryBytes: 100 * 1024 }
    ]);
});

test('the saved list keeps kiosk: true on a matched entry, and never a pid or a start time', async () => {
    const store = incidents.memoryStore();
    const id = await store.insert({ fingerprint: 'spike:high:cpu', detector: 'spike', kind: 'high', subject: 'cpu', severity: 'warn', title: 't', status: 'open' });
    const read = async () => [
        { name: YES, cpu: 30, memoryMb: 300, keep: 'the kiosk', kiosk: true, pid: 72032, startFrom: T0 },
        { name: OTHER, cpu: 20, memoryMb: 100, kiosk: 'yes' }
    ];
    assert.equal(await processes.keepOnOpen({ store, read, now: () => AT })(id, reading('spike', 'cpu')), true);
    const saved = (await store.events(id)).find((e) => e.type === 'programmes').detail.programmes;
    assert.deepEqual(saved, [{ name: YES, cpu: 30, memoryMb: 300, keep: 'the kiosk', kiosk: true }, { name: OTHER, cpu: 20, memoryMb: 100 }]);
});

test('the page says "leave it running" only for a Node.js entry matched by process id', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const page = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'incidents.js'), 'utf8');
    const escapeHtmlSafe = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const { incidentBusiestList, incidentStepHtml } = vm.runInContext(`${page}\n({ incidentBusiestList, incidentStepHtml });`, vm.createContext({ document: { addEventListener() {} }, window: {}, console, escapeHtmlSafe }));
    const matched = incidentBusiestList([{ name: YES, cpu: 30, memoryMb: 300, keep: 'the kiosk', kiosk: true }], 'cpu');
    assert.equal(matched, `<strong>${YES}</strong> (30 %, leave it running)`);
    const other = incidentBusiestList([{ name: OTHER, cpu: 20, memoryMb: 100 }], 'cpu');
    assert.equal(other, `<strong>${OTHER}</strong> (20 %)`);
    const db = incidentBusiestList([{ name: 'MySQL', cpu: 5, memoryMb: 400, keep: "the kiosk's database" }], 'cpu');
    assert.match(db, /the kiosk's database: leave it running/);
    // the name of a programme is shown as it is, also with the signs that replace() reads as a pattern
    for (const name of ['a$&b', "a$'b", 'a$$b', 'a$`b']) {
        assert.equal(incidentStepHtml('Busiest: {busiest}.', incidentBusiestList([{ name, cpu: 3, memoryMb: 1 }], 'cpu')), `Busiest: <strong>${escapeHtmlSafe(name)}</strong> (3 %).`);
    }
});

test('top() matches the kiosk pids it is given, and a test reader alone compares none', async () => {
    const reader = async () => [adminRow(), kioskRow()];
    const names = async (options) => (await processes.top('cpu', options)).map((p) => p.name);
    assert.deepEqual(await names({ reader }), [PLAIN]);
    assert.deepEqual(await names({ reader, kiosk: async () => BOTH }), [YES]);
});
// <Jun Kai end>
