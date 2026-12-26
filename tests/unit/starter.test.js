// Owner: Role 3, Jun Kai.
// Unit tests for what startAll.js does when one of its two servers ends (backend/core/starter.js and
// backend/core/starterPolicy.js): the kiosk server alone leaves the admin server running, the admin server is started
// again after a wait and given up on when it keeps ending, a stop on purpose stops both, and the kiosk server that the
// admin page started is only ended after a lookup shows it is one. The clock, the timers, the note file and the process
// lookup are stand-ins, and one test runs a copy of startAll.js with two small stand-in servers. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const stopNote = require('../../backend/core/stopNote');
const policyLib = require('../../backend/core/starterPolicy');
const starterLib = require('../../backend/core/starter');

const { ADMIN, KIOSK, CONSOLE_EVENT_EXIT } = starterLib;
const ROOT = path.join(__dirname, '..', '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-starter-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

const T0 = Date.parse('2026-12-08T02:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;
const iso = (offset) => new Date(T0 + offset).toISOString();
const last = (list) => list[list.length - 1];
let fileCount = 0;
const tempFile = (name) => path.join(tmp, `${++fileCount}-${name}`);

// createStarter with its own clock, timers, note file, log and process lookup. over: options, or a function of the
// stand-in that gives them
function standIn(over = {}) {
    const s = { clock: T0, set: 0, lines: [], waits: [], restarted: [], killed: [], lookups: [], noteFile: tempFile('run-stop.json'), pidFile: tempFile('kioskServer.pid') };
    const options = typeof over === 'function' ? over(s) : over;
    s.starter = starterLib.createStarter({
        root: 'C:\\kiosk',
        restart: (scriptName) => s.restarted.push(scriptName),
        noteFile: s.noteFile,
        pidFile: s.pidFile,
        now: () => s.clock + s.set,
        steady: () => s.clock - T0, // counts from the start of the program, not from 1970
        timers: {
            set: (fn, ms) => { const wait = { fn, ms }; s.waits.push(wait); return wait; },
            clear: (wait) => { if (s.waits.includes(wait)) s.waits.splice(s.waits.indexOf(wait), 1); }
        },
        log: (line) => s.lines.push(line),
        pid: 4242,
        platform: 'win32',
        lookup: (target, callback) => { s.lookups.push(target); callback(null, null); },
        kill: (target) => s.killed.push(target),
        ...options
    });
    s.note = () => stopNote.read(s.noteFile);
    s.advance = (ms) => { s.clock += ms; };
    s.runWaits = () => s.waits.splice(0).forEach((wait) => wait.fn());
    return s;
}

test('the policy: the waits grow from 3 seconds to 2 minutes, and a sixth end within the hour gives up', () => {
    const policy = policyLib.createPolicy();
    let clock = T0;
    const delays = [];
    for (let i = 0; i < 5; i++) {
        policy.started(clock);
        clock += 2 * MIN;
        const decision = policy.ended(clock);
        assert.deepEqual([decision.restart, decision.attempt], [true, i + 1]);
        delays.push(decision.delayMs);
    }
    assert.deepEqual(delays, [3000, 10000, 30000, 60000, 120000]);
    policy.started(clock);
    assert.deepEqual(policy.ended(clock + 2 * MIN), { restart: false, why: 'too-many', ranMs: 2 * MIN });
});

test('the policy: restarts older than an hour no longer count', () => {
    const policy = policyLib.createPolicy();
    policy.started(T0);
    assert.equal(policy.ended(T0 + 2 * MIN).delayMs, 3000);
    policy.started(T0 + 2 * MIN + 3 * SEC);
    assert.equal(policy.ended(T0 + 10 * MIN).delayMs, 10000);
    policy.started(T0 + 10 * MIN + 10 * SEC);
    const later = policy.ended(T0 + 2 * 60 * MIN);
    assert.deepEqual([later.restart, later.delayMs, later.attempt], [true, 3000, 1]);
});

test('the policy: two failed starts in a row give up, and a run of over a minute in between resets the count', () => {
    const policy = policyLib.createPolicy();
    policy.started(T0);
    assert.deepEqual(policy.ended(T0 + 10 * SEC), { restart: true, delayMs: 3000, attempt: 1, ranMs: 10 * SEC });
    policy.started(T0 + 13 * SEC);
    assert.deepEqual(policy.ended(T0 + 15 * SEC), { restart: false, why: 'failed-starts', ranMs: 2 * SEC });

    const reset = policyLib.createPolicy();
    reset.started(T0);
    assert.equal(reset.ended(T0 + 20 * SEC).restart, true, 'a failed start');
    reset.started(T0 + 23 * SEC);
    assert.equal(reset.ended(T0 + 5 * MIN + 23 * SEC).restart, true, 'a run of 5 minutes');
    reset.started(T0 + 5 * MIN + 33 * SEC);
    const third = reset.ended(T0 + 5 * MIN + 53 * SEC);
    assert.deepEqual([third.restart, third.delayMs], [true, 30000], 'one failed start after the long run is not two in a row');

    assert.equal(policyLib.whyText('too-many'), 'it had already been started again 5 times in the past hour');
    assert.equal(policyLib.whyText('failed-starts'), 'it ended within 60 seconds of its start 2 times in a row');
});

test('the stop note: merge keeps when and why it was written, and only a fresh note of a stop on purpose counts', () => {
    const file = tempFile('run-stop.json');
    assert.equal(stopNote.merge({ restart: { pid: 1 } }, { file }), false, 'no note and no fallback: nothing is written');
    assert.equal(fs.existsSync(file), false);
    const fallback = { at: T0, reason: 'child-exit', detail: 'backend/server.js ended (code 1).' };
    assert.equal(stopNote.merge({ restart: { pid: 1 } }, { file, fallback }), true);
    assert.deepEqual(stopNote.read(file), { at: iso(0), reason: 'child-exit', detail: 'backend/server.js ended (code 1).', restart: { pid: 1 } });
    stopNote.merge({ restart: null, after: 'z'.repeat(900) }, { file, fallback: { at: T0 + MIN, reason: 'other', detail: 'other' } });
    const merged = stopNote.read(file);
    assert.deepEqual([merged.at, merged.reason, merged.detail, merged.restart, merged.after.length], [iso(0), 'child-exit', 'backend/server.js ended (code 1).', null, 400]);

    const asked = tempFile('run-stop.json');
    stopNote.write('restart-request', 'Restart application was pressed on the admin page by systemadmin.', { file: asked, now: new Date(T0) });
    const onPurpose = (offset, notBefore) => stopNote.onPurpose({ file: asked, now: new Date(T0 + offset), notBefore });
    assert.equal(onPurpose(5 * SEC), true);
    assert.equal(onPurpose(40 * SEC), false, 'older than 30 seconds');
    assert.equal(onPurpose(5 * SEC, T0 + SEC), false, 'written before the program that asks was started');
    assert.equal(onPurpose(5 * SEC, T0), true);
    const ended = tempFile('run-stop.json');
    stopNote.write('child-exit', 'backend/server.js ended (code 1).', { file: ended, now: new Date(T0) });
    assert.equal(stopNote.onPurpose({ file: ended, now: new Date(T0 + SEC) }), false, 'a server that ended by itself is no stop on purpose');
});

test('the kiosk server ends by itself: the admin server keeps running, and nothing is noted or started yet', () => {
    const s = standIn();
    s.starter.answered(KIOSK);
    s.advance(MIN);
    assert.equal(s.starter.ended(KIOSK, 1, null), true, 'the admin server keeps running');
    assert.deepEqual(s.lines, ['Process ended: backend/kioskServer.js (code 1). The admin server keeps running. Its health check reports the kiosk server as down, and the fix for that incident starts it again.']);
    assert.equal(s.note(), null);
    assert.deepEqual([s.waits.length, s.restarted.length, s.starter.stopping()], [0, 0, false], 'startAll.js does not start the kiosk server again itself');

    s.advance(10 * SEC);
    s.starter.beginStop('ctrl-c');
    assert.equal(s.note().reason, 'ctrl-c');
    assert.deepEqual([s.starter.stopping(), s.starter.onPurpose(), s.lookups], [true, true, []], 'the admin page left no kiosk server id, so nothing is looked up');
    assert.equal(s.starter.ended(ADMIN, null, 'SIGINT'), false);
    assert.equal(last(s.lines), 'Stopped backend/server.js');
});

test('a kiosk server that ends before it ever answered is started again two times, and then left to its incident', () => {
    const s = standIn();
    s.starter.answered(ADMIN); // the admin server's answer says nothing about the kiosk server
    for (const ms of [3000, 30000]) {
        assert.equal(s.starter.ended(KIOSK, 1, null), true, 'the admin server keeps running');
        assert.equal(last(s.lines), `Process ended: backend/kioskServer.js (code 1), before it ever answered. Starting it again in ${ms / 1000} seconds.`);
        assert.deepEqual(s.waits.map((wait) => wait.ms), [ms]);
        s.runWaits();
        assert.equal(last(s.lines), 'Starting backend/kioskServer.js again.');
    }
    assert.equal(s.starter.ended(KIOSK, 1, null), true);
    assert.match(last(s.lines), /The admin server keeps running\. Its health check reports the kiosk server as down/);
    assert.deepEqual([s.restarted, s.waits.length, s.note()], [[KIOSK, KIOSK], 0, null], 'no third start, and nothing in the note: the programs did not stop');
});

test('a kiosk server that answered once is never started again by startAll.js, also when it needed a second start', () => {
    const s = standIn();
    s.starter.ended(KIOSK, 1, null);
    s.runWaits();
    s.starter.answered(KIOSK);
    s.starter.ended(KIOSK, 1, null);
    assert.deepEqual([s.restarted, s.waits.length], [[KIOSK], 0]);
});

test('a stop on purpose while a kiosk server waits for its next start: nothing is started, and the note names the stop alone', () => {
    const s = standIn();
    s.starter.ended(KIOSK, 1, null);
    const [wait] = s.waits;
    s.starter.beginStop('ctrl-c');
    assert.equal(s.waits.length, 0);
    wait.fn(); // the timer was already on its way
    assert.deepEqual([s.restarted, s.note().reason, s.note().after], [[], 'ctrl-c', undefined]);
    const gaveUp = standIn();
    gaveUp.starter.ended(ADMIN, 1, null);
    gaveUp.runWaits();
    gaveUp.starter.ended(KIOSK, 1, null);
    assert.equal(gaveUp.starter.ended(ADMIN, 1, null), false, 'the admin server failed two starts');
    assert.equal(gaveUp.waits.length, 0, 'so the kiosk server is not started any more');
});

test('a stop on purpose looks for the kiosk server of the admin page until one of startAll.js has answered', () => {
    const lookupsAfter = (ends, answers) => {
        const s = standIn();
        fs.writeFileSync(s.pidFile, '5150');
        for (let i = 0; i < ends; i++) { s.starter.ended(KIOSK, 1, null); s.runWaits(); }
        if (answers) s.starter.answered(KIOSK);
        s.starter.beginStop('ctrl-c');
        return s.lookups;
    };
    assert.deepEqual([lookupsAfter(1), lookupsAfter(3)], [[5150], [5150]], 'the fix can have started one while the new one did not answer');
    assert.deepEqual([lookupsAfter(0), lookupsAfter(2, true)], [[], []], 'the kiosk server that answers is the one of startAll.js');
});

test('Windows refuses to make the second kiosk server: that is one more failed start, and startAll.js goes on', () => {
    const s = standIn((t) => ({ restart: (scriptName) => { if (t.restarted.push(scriptName) === 1) throw Object.assign(new Error('spawn EPERM'), { code: 'EPERM' }); } }));
    s.starter.ended(KIOSK, 1, null);
    s.runWaits();
    assert.equal(last(s.lines), 'Process ended: backend/kioskServer.js (code EPERM), before it ever answered. Starting it again in 30 seconds.');
    s.runWaits();
    assert.deepEqual([s.restarted, s.waits.length], [[KIOSK, KIOSK], 0]);
});

test('a clock that is set during a start changes no decision: a server that ended at once stays a failed start', () => {
    for (const set of [2 * 60 * MIN, -2 * 60 * MIN]) {
        const s = standIn();
        s.advance(5 * MIN);
        assert.equal(s.starter.ended(ADMIN, 1, null), true, 'a long run is no failed start');
        s.runWaits();
        s.set = set;
        s.advance(5 * SEC);
        assert.equal(s.starter.ended(ADMIN, 1, null), true, 'the first failed start');
        s.runWaits();
        s.set = 2 * set;
        s.advance(5 * SEC);
        assert.equal(s.starter.ended(ADMIN, 1, null), false, 'the second one in a row');
    }
});

test('the admin server ends by itself: it is started again after a wait, and the restart is written into the note', () => {
    const s = standIn();
    s.advance(5 * MIN);
    assert.equal(s.starter.ended(ADMIN, 1, null), true);
    assert.equal(last(s.lines), 'Process ended: backend/server.js (code 1). Starting it again in 3 seconds.');
    assert.deepEqual(s.note(), { at: iso(5 * MIN), reason: 'child-exit', detail: 'backend/server.js ended (code 1).' });
    assert.deepEqual([s.waits.map((wait) => wait.ms), s.starter.waiting(), s.restarted], [[3000], true, []], 'nothing is started before the wait is over');

    s.advance(3 * SEC);
    s.runWaits();
    assert.deepEqual(s.restarted, [ADMIN]);
    assert.equal(last(s.lines), 'Starting backend/server.js again.');
    assert.deepEqual(s.note().restart, { pid: 4242, endedAt: iso(5 * MIN), code: 1, signal: null, attempts: 1, at: iso(5 * MIN + 3 * SEC) });
    assert.equal(s.starter.waiting(), false);

    stopNote.clear(s.noteFile); // the admin server that was started read the note at its start
    s.advance(10 * MIN);
    assert.equal(s.starter.ended(ADMIN, null, 'SIGTERM'), true);
    assert.equal(last(s.lines), 'Process ended: backend/server.js (SIGTERM). Starting it again in 10 seconds.', 'the second restart within the hour waits longer');
    s.advance(10 * SEC);
    s.runWaits();
    assert.deepEqual(s.note().restart, { pid: 4242, endedAt: iso(15 * MIN + 3 * SEC), code: null, signal: 'SIGTERM', attempts: 1, at: iso(15 * MIN + 13 * SEC) });
    assert.deepEqual(s.restarted, [ADMIN, ADMIN]);
});

test('the admin server ends again within a minute of its start twice: both servers are stopped, and the note says why', () => {
    const s = standIn();
    s.advance(10 * SEC);
    assert.equal(s.starter.ended(ADMIN, 1, null), true, 'it ran 10 seconds: one failed start, started again');
    s.advance(3 * SEC);
    s.runWaits();
    s.advance(2 * SEC);
    assert.equal(s.starter.ended(ADMIN, 1, null), false, 'the second failed start in a row gives up');
    assert.equal(last(s.lines), 'Process ended: backend/server.js (code 1). It is not started again, because it ended within 60 seconds of its start 2 times in a row. Stopping the kiosk server too.');
    assert.deepEqual(s.note(), {
        at: iso(10 * SEC), reason: 'child-exit', detail: 'backend/server.js ended (code 1).', restart: null,
        after: 'startAll.js started it again once, then stopped both servers, because it ended within 60 seconds of its start 2 times in a row.'
    });
    assert.deepEqual([s.starter.stopping(), s.starter.onPurpose(), s.starter.waiting()], [true, false, false]);
    assert.equal(s.starter.ended(KIOSK, null, 'SIGTERM'), false, 'the kiosk server that startAll.js stopped');
    assert.equal(last(s.lines), 'Process ended: backend/kioskServer.js (SIGTERM)');
});

test('a restarted admin server that ends before it reads the note: the tries add up, and the give up says how many', () => {
    const s = standIn();
    s.advance(2 * MIN);
    s.starter.ended(ADMIN, 1, null);
    s.advance(3 * SEC);
    s.runWaits();
    s.advance(70 * SEC);
    assert.equal(s.starter.ended(ADMIN, 1, null), true, 'it ran 70 seconds, so it was no failed start');
    assert.equal(last(s.lines), 'Process ended: backend/server.js (code 1). Starting it again in 10 seconds.');
    s.advance(10 * SEC);
    s.runWaits();
    assert.deepEqual(s.note().restart, { pid: 4242, endedAt: iso(2 * MIN), code: 1, signal: null, attempts: 2, at: iso(3 * MIN + 23 * SEC) }, 'the first end is kept, with 2 tries');
    s.advance(5 * SEC);
    s.starter.ended(ADMIN, 1, null);
    s.advance(30 * SEC);
    s.runWaits();
    s.advance(5 * SEC);
    assert.equal(s.starter.ended(ADMIN, 1, null), false);
    assert.equal(s.note().after, 'startAll.js started it again 3 times, then stopped both servers, because it ended within 60 seconds of its start 2 times in a row.');
    assert.equal(s.note().at, iso(2 * MIN), 'the note still says when the admin server first ended');
});

test('the admin server is started again 5 times in an hour at most', () => {
    const s = standIn();
    for (let i = 0; i < 5; i++) {
        s.advance(2 * MIN);
        assert.equal(s.starter.ended(ADMIN, 1, null), true);
        s.advance(s.waits[0].ms);
        s.runWaits();
        stopNote.clear(s.noteFile);
    }
    s.advance(2 * MIN);
    assert.equal(s.starter.ended(ADMIN, 1, null), false);
    assert.match(last(s.lines), /It is not started again, because it had already been started again 5 times in the past hour\. Stopping the kiosk server too\.$/);
    assert.equal(s.note().after, 'startAll.js stopped both servers, because it had already been started again 5 times in the past hour.');
    assert.equal(s.restarted.length, 5);
});

test('exit code 0 is a stop by the server itself: the other server is stopped too, and nothing is started again', () => {
    const s = standIn();
    s.advance(MIN);
    assert.equal(s.starter.ended(ADMIN, 0, null), false);
    assert.deepEqual(s.note(), { at: iso(MIN), reason: 'child-exit', detail: 'backend/server.js ended (code 0), so startAll.js stopped the other server too.' });
    assert.deepEqual([s.waits.length, s.restarted.length, s.starter.stopping()], [0, 0, true]);
    const kiosk = standIn();
    assert.equal(kiosk.starter.ended(KIOSK, 0, null), false);
    assert.match(kiosk.note().detail, /^backend\/kioskServer\.js ended \(code 0\), so startAll\.js stopped the other server too\.$/);
});

test('Ctrl+C during the wait: the restart is called off, and the note says so', () => {
    const s = standIn();
    s.advance(5 * MIN);
    s.starter.ended(ADMIN, 1, null);
    s.advance(SEC);
    s.starter.beginStop('ctrl-c');
    assert.deepEqual([s.waits.length, s.starter.waiting(), s.restarted.length], [0, false, 0]);
    assert.deepEqual(s.note(), {
        at: iso(5 * MIN), reason: 'child-exit', detail: 'backend/server.js ended (code 1).',
        after: 'The programs were stopped with Ctrl+C before startAll.js started it again.'
    });
    assert.equal(last(s.lines), 'Stopping both servers...');
    assert.equal(s.starter.ended(KIOSK, CONSOLE_EVENT_EXIT, null), false);
    assert.equal(last(s.lines), 'Stopped backend/kioskServer.js');
});

test('the exit code of a console event is a stop on purpose, even before the signal with its reason comes', () => {
    const s = standIn();
    s.advance(MIN);
    assert.equal(s.starter.ended(KIOSK, CONSOLE_EVENT_EXIT, null), false);
    assert.deepEqual([s.starter.stopping(), s.starter.onPurpose(), s.note()], [true, true, null]);
    assert.deepEqual(s.lines, ['Stopping both servers...', 'Stopped backend/kioskServer.js']);
    s.starter.beginStop('window-closed');
    assert.equal(s.note().reason, 'window-closed', 'the signal that follows gives the reason');
    assert.equal(s.lines.length, 2, 'and no second "Stopping" line');
});

test('a fresh note of a stop on purpose: the admin server that ends for Restart application or a Ctrl+C is not started again', () => {
    const asked = standIn();
    fs.writeFileSync(asked.pidFile, '5150');
    asked.advance(MIN);
    asked.starter.ended(KIOSK, 1, null);
    asked.advance(10 * MIN);
    stopNote.write('restart-request', 'Restart application was pressed on the admin page by systemadmin.', { file: asked.noteFile, now: new Date(asked.clock - 2 * SEC) });
    assert.equal(asked.starter.ended(ADMIN, 1, null), false);
    assert.equal(asked.starter.onPurpose(), true);
    assert.deepEqual([asked.lookups, asked.waits.length, asked.note().reason], [[], 0, 'restart-request'], 'Restart application stops the kiosk server itself, so nothing is looked up');
    assert.equal(last(asked.lines), 'Stopped backend/server.js');

    const ctrlC = standIn();
    fs.writeFileSync(ctrlC.pidFile, '5150');
    ctrlC.advance(MIN);
    ctrlC.starter.ended(KIOSK, 1, null);
    ctrlC.advance(10 * MIN);
    stopNote.write('ctrl-c', '', { file: ctrlC.noteFile, now: new Date(ctrlC.clock - 2 * SEC) });
    assert.equal(ctrlC.starter.ended(ADMIN, null, 'SIGINT'), false);
    assert.deepEqual([ctrlC.lookups, ctrlC.waits.length], [[5150], 0], 'a Ctrl+C that reached the admin server first still looks for the kiosk server that its fix started');
});

test('a note of a stop on purpose from before this start does not count: the admin server is started again', () => {
    const s = standIn();
    stopNote.write('restart-request', 'Restart application was pressed on the admin page by systemadmin.', { file: s.noteFile, now: new Date(T0 - 20 * SEC) });
    s.advance(5 * SEC);
    assert.equal(stopNote.onPurpose({ file: s.noteFile, now: new Date(s.clock) }), true, 'without notBefore the note would still count');
    assert.equal(s.starter.ended(ADMIN, 1, null), true, 'the restart that started this program is over');
    assert.equal(s.note().reason, 'child-exit');
});

const KIOSK_LINE = '"C:\\Program Files\\nodejs\\node.exe" C:\\kiosk\\backend\\kioskServer.js';
const running = (over = {}) => ({ name: 'node.exe', createdAt: iso(2 * MIN), commandLine: KIOSK_LINE, ...over });

// startAll.js's own kiosk server ended, the admin page's fix started another one (its id is in the pid file), and
// then Ctrl+C stops everything. found: what the lookup answers (an Error for a failed lookup)
function detached(found, { pidText = '5150', kioskEnds = true, options = {} } = {}) {
    const s = standIn((t) => ({ lookup: (target, callback) => { t.lookups.push(target); return found instanceof Error ? callback(found) : callback(null, found); }, ...options }));
    fs.writeFileSync(s.pidFile, pidText);
    s.advance(MIN);
    if (kioskEnds) s.starter.ended(KIOSK, 1, null);
    s.advance(9 * MIN);
    s.starter.beginStop('ctrl-c');
    return s;
}

test('a stop on purpose ends the kiosk server that the admin page started, but only after a lookup shows it is one', () => {
    const s = detached(running(), { pidText: '5150\r\n' });
    assert.deepEqual([s.lookups, s.killed], [[5150], [5150]]);
    assert.equal(last(s.lines), 'Stopped backend/kioskServer.js (the one the admin server had started)');
    const others = [running({ name: 'chrome.exe' }), running({ commandLine: 'node C:\\kiosk-old\\backend\\kioskServer.js' }), running({ createdAt: iso(10 * MIN + SEC) }), null];
    for (const other of others) {
        const t = detached(other);
        assert.deepEqual([t.lookups, t.killed], [[5150], []], `left alone: ${JSON.stringify(other)}`);
    }
});

test('a lookup that fails or a kill that is refused leaves the kiosk server running, and says so', () => {
    const left = 'The kiosk server that the admin server had started (process 5150) could not be checked, so it was left running.';
    const failed = detached(new Error('PowerShell took too long'));
    assert.deepEqual(failed.killed, []);
    assert.equal(last(failed.lines), left);
    assert.deepEqual([failed.note().reason, failed.note().after], ['ctrl-c', left]);
    const refused = detached(running(), { options: { kill: () => { throw new Error('access denied'); } } });
    assert.equal(last(refused.lines), left);
    assert.equal(refused.note().after, left);
});

test('nothing is looked up when there is nothing to look up, and never twice in one stop', () => {
    assert.deepEqual(detached(running(), { kioskEnds: false }).lookups, [], 'startAll.js\'s own kiosk server still runs and stops with it');
    assert.deepEqual(detached(running(), { pidText: '4242' }).lookups, [], 'the id of startAll.js itself');
    assert.deepEqual(detached(running(), { pidText: 'abc' }).lookups, []);
    assert.deepEqual(detached(running(), { options: { platform: 'linux' } }).lookups, [], 'Windows only');
    const twice = detached(running());
    twice.starter.beginStop('terminated');
    twice.starter.ended(ADMIN, null, 'SIGINT');
    assert.deepEqual(twice.lookups, [5150]);
});

test('isKioskServer: a node program that runs this folder\'s kioskServer.js and was running before the stop began', () => {
    const check = (found) => starterLib.isKioskServer(found, { root: 'C:\\kiosk', beforeMs: T0 + 10 * MIN });
    assert.equal(check(running()), true);
    assert.equal(check(running({ name: 'NODE', commandLine: 'node c:/KIOSK/backend/kioskserver.js' })), true, 'case and slashes do not matter on Windows');
    assert.equal(check(running({ commandLine: 'node C:\\kiosk-old\\backend\\kioskServer.js' })), false, 'another folder');
    assert.equal(check(running({ createdAt: 'yesterday' })), false);
    assert.equal(check(running({ createdAt: iso(10 * MIN) })), false, 'started when the stop began: Windows gave the id to a new program');
    assert.equal(check(running({ name: 'node.exe.bak' })), false);
    assert.equal(check(null), false);
});

test('lookupProcess: one PowerShell call read back line by line, and anything but a process id never runs it', () => {
    const calls = [];
    const fake = (stdout, error = null) => (file, args, options, callback) => { calls.push({ file, args, options }); callback(error, stdout); };
    let result;
    const keep = (error, found) => { result = { error, found }; };
    starterLib.lookupProcess(5150, keep, { run: fake(`node.exe\r\n2026-12-08T02:01:00.0000000Z\r\n${KIOSK_LINE}\r\n`) });
    assert.deepEqual(result, { error: null, found: { name: 'node.exe', createdAt: '2026-12-08T02:01:00.0000000Z', commandLine: KIOSK_LINE } });
    assert.equal(calls[0].file, 'powershell.exe');
    assert.match(last(calls[0].args), /ProcessId = 5150'/);
    assert.deepEqual([calls[0].options.timeout, calls[0].options.windowsHide], [starterLib.LOOKUP_MS, true]);
    starterLib.lookupProcess(5150, keep, { run: fake('') });
    assert.deepEqual(result, { error: null, found: null }, 'no such process');
    const slow = new Error('timed out');
    starterLib.lookupProcess(5150, keep, { run: fake('', slow) });
    assert.equal(result.error, slow);

    calls.length = 0;
    for (const bad of ['5150; Stop-Computer', 0, -1, 'abc']) {
        starterLib.lookupProcess(bad, keep, { run: fake('') });
        assert.equal(result.error.message, 'not a process id', String(bad));
    }
    assert.equal(calls.length, 0, 'PowerShell never runs with anything but a process id');
});

test('lookupProcess on this PC: the test program is a node program, and not a kiosk server', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
    const found = await new Promise((resolve, reject) => {
        starterLib.lookupProcess(process.pid, (error, value) => (error ? reject(error) : resolve(value)), { timeoutMs: 20000 });
    });
    assert.match(found.name, /^node(\.exe)?$/i);
    const createdMs = Date.parse(found.createdAt);
    assert.ok(Number.isFinite(createdMs) && createdMs <= Date.now(), found.createdAt);
    assert.ok(found.commandLine.length > 0);
    assert.equal(starterLib.isKioskServer(found, { root: ROOT, beforeMs: Date.now() }), false);
});

// a copy of startAll.js and its three modules, with stand-in servers that never open a port
function copyStartAll() {
    const copy = path.join(tmp, 'copy');
    fs.mkdirSync(path.join(copy, 'backend', 'core'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'startAll.js'), path.join(copy, 'startAll.js'));
    for (const name of ['starter.js', 'starterPolicy.js', 'stopNote.js']) {
        fs.copyFileSync(path.join(ROOT, 'backend', 'core', name), path.join(copy, 'backend', 'core', name));
    }
    // the first run ends at once; the second reads and clears the note like server.js does, then ends within a second
    fs.writeFileSync(path.join(copy, 'backend', 'server.js'), [
        "const fs = require('fs');",
        "const path = require('path');",
        "const counter = path.join(__dirname, '..', 'runs.txt');",
        "const runs = (fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0) + 1;",
        'fs.writeFileSync(counter, String(runs));',
        'if (runs === 1) process.exit(1);',
        "const file = path.join(__dirname, 'data', 'run-stop.json');",
        'let note = null;',
        "try { note = JSON.parse(fs.readFileSync(file, 'utf8')); fs.unlinkSync(file); } catch { note = null; }",
        "console.log('RESTART ' + JSON.stringify(note && note.restart) + ' PPID ' + process.ppid);",
        'setTimeout(() => process.exit(1), 200);'
    ].join('\n'));
    fs.writeFileSync(path.join(copy, 'backend', 'kioskServer.js'), [
        "require('fs').writeFileSync(require('path').join(__dirname, '..', 'kiosk-standin.pid'), String(process.pid));",
        'setTimeout(() => {}, 20000);'
    ].join('\n'));
    return copy;
}

async function gone(pid) {
    for (let i = 0; i < 20; i++) {
        try { process.kill(pid, 0); } catch { return true; }
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
}

test('startAll.js with two stand-in servers: the admin server is started again once, then both stop', async () => {
    const copy = copyStartAll();
    const before = Date.now();
    const run = spawnSync(process.execPath, [path.join(copy, 'startAll.js')], { cwd: copy, encoding: 'utf8', timeout: 30000 });
    const tookMs = Date.now() - before;
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stdout, /Process ended: backend\/server\.js \(code 1\)\. Starting it again in 3 seconds\./);
    assert.match(run.stdout, /Starting backend\/server\.js again\./);
    assert.match(run.stdout, /It is not started again, because it ended within 60 seconds of its start 2 times in a row\. Stopping the kiosk server too\./);

    const seen = run.stdout.match(/RESTART (.+) PPID (\d+)/);
    assert.ok(seen, run.stdout);
    const restart = JSON.parse(seen[1]);
    assert.equal(restart.pid, Number(seen[2]), 'the note names the startAll.js that started the server');
    assert.deepEqual([restart.attempts, restart.code, restart.signal], [1, 1, null]);
    assert.ok(Date.parse(restart.at) - Date.parse(restart.endedAt) >= 2900, 'started again after the 3 second wait');

    const note = stopNote.read(path.join(copy, 'backend', 'data', 'run-stop.json'));
    assert.deepEqual([note.reason, note.detail, note.restart, note.after], [
        'child-exit', 'backend/server.js ended (code 1).', null,
        'startAll.js stopped both servers, because it ended within 60 seconds of its start 2 times in a row.'
    ]);
    const kioskPid = Number(fs.readFileSync(path.join(copy, 'kiosk-standin.pid'), 'utf8'));
    assert.ok(tookMs < 15000, `the kiosk stand-in was stopped, not waited for (${tookMs} ms)`);
    assert.equal(await gone(kioskPid), true, 'the kiosk stand-in is not running any more');
});
// <Jun Kai end>
