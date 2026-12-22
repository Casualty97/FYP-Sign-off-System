// Owner: Role 3, Jun Kai.
// The live list of processes.js as the server asks for it: its own PowerShell or ps call and its own look at the server
// readings. Both are faked before the file loads, so no program runs and no reading is read. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');

const T0 = Date.parse('2026-12-14T02:00:00Z');
const calls = [];
let clock = T0 + 600000;
let failing = false;
Date.now = () => clock; // every time in this file comes from here
require('node:child_process').execFile = (file, args, options, done) => {
    calls.push({ file, args, options });
    const rows = [[200, 594, 1200], [100, 595, 300], [77, 10, 80]]; // pid, age in seconds, CPU
    const out = file === 'ps'
        ? rows.map(([pid, age, cpu]) => `${pid} 1 ${age} ${cpu} 90000 node`).join('\n')
        : JSON.stringify({ from: clock, to: clock, rows: rows.map(([pid, age, cpu]) => ({ Name: 'node', IDProcess: pid, CreatingProcessID: 1, ElapsedTime: age, PercentProcessorTime: cpu, WorkingSetPrivate: 9e7 })) });
    setImmediate(() => done(failing ? new Error('timed out') : null, out));
};
const serverReadings = require('../../backend/features/aiops/serverReadings');
const line = (at, pid, start) => serverReadings.lineOf({ now: at, pid, started: new Date(start).toISOString() });
let kioskAge = 10000;
serverReadings.readWindow = async () => ({ admin: [line(clock - 10000, 100, T0 + 5000)], kiosk: [line(clock - kioskAge, 200, T0 + 6000)] });
const processes = require('../../backend/features/aiops/processes');
const names = async (by) => (await processes.top(by)).map((p) => p.name);

test('the live list asks the server readings which Node.js is the kiosk', async () => {
    assert.deepEqual(await names('cpu'), ['Node.js (the kiosk)', 'Node.js (not identified as the kiosk)']);
    kioskAge = 95000; // a kiosk server that has been stuck for 95 s
    assert.deepEqual(await names('memory'), ['Node.js', 'Node.js (the kiosk)'], 'it is not disowned');
    kioskAge = 10000;
});

test('the process query reads the pid, the parent, the age and the clock on both sides, and stops after 10 s', () => {
    const { file, args, options } = calls[0];
    assert.equal(options.timeout, 10000);
    if (file === 'ps') return assert.deepEqual(args, ['-eo', 'pid=,ppid=,etimes=,pcpu=,rss=,comm=']);
    assert.equal(options.windowsHide, true);
    const script = args[args.length - 1];
    assert.match(script, /\$from = \[DateTimeOffset\]::UtcNow\.ToUnixTimeMilliseconds\(\); \$rows = @\(Get-CimInstance \S+ \| Select-Object Name, IDProcess, CreatingProcessID, ElapsedTime, PercentProcessorTime, WorkingSetPrivate\); \[pscustomobject\]@\{ from = \$from; to = \[DateTimeOffset\]::UtcNow/);
});

test('the list is kept 15 s, and read again after the clock was set back', async () => {
    await names('cpu');
    let before = calls.length;
    clock += 14999 - (clock - T0 - 600000);
    await names('cpu');
    assert.equal(calls.length, before, 'under 15 s');
    clock += 1;
    await names('cpu');
    assert.equal(calls.length, before + 1, '15 s');
    before = calls.length;
    clock -= 3600000;
    await names('cpu');
    assert.equal(calls.length, before + 1, 'an hour back');
});

test('a process list that fails gives an empty list', async () => {
    clock += 60000;
    failing = true;
    assert.deepEqual(await names('cpu'), []);
});
// <Jun Kai end>
