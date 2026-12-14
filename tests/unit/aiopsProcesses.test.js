// Owner: Role 3, Jun Kai.
// Unit tests for the top programmes a CPU or memory incident keeps when it opens (processes.js). The reader is faked,
// so no PowerShell or ps runs. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const processes = require('../../backend/features/aiops/processes');
const incidents = require('../../backend/features/aiops/incidents');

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
// <Jun Kai end>
