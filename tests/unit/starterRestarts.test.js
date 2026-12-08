// Owner: Role 3, Jun Kai.
// Unit tests for the restarts of the admin server by startAll.js that wait for the anomaly detection
// (backend/features/aiops/starterRestarts.js). Every test keeps them in its own temp file. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createRestarts, HOLD_MS, MAX_RECORDS } = require('../../backend/features/aiops/starterRestarts');

const T0 = Date.parse('2026-12-08T02:00:00Z');
const SEC = 1000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const PID = 4242;

function tempRestarts() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'starter-restarts-'));
    const file = path.join(dir, 'starter-restarts.json');
    return { file, kept: createRestarts({ file }), cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a restart is kept with the program that added it, cleaned, and the same restart again replaces it', () => {
    const t = tempRestarts();
    try {
        assert.equal(t.kept.pending(), false, 'no file yet');
        assert.equal(t.kept.add({ since: T0, until: T0 + 3 * SEC, code: 1, signal: 'SIGTERMXXXXXXXX', attempts: 2.7, stop: 'x'.repeat(500), held: true }, { pid: PID }), true);
        assert.deepEqual(t.kept.read(), [{ since: T0, until: T0 + 3 * SEC, code: 1, signal: 'SIGTERMXXXXX', attempts: 2, stop: 'x'.repeat(400), pid: PID, held: false }]);
        assert.equal(t.kept.pending(), true);

        for (const broken of [null, {}, { since: T0 }, { since: 'x', until: T0 }, { since: T0, until: T0 - 1 }]) assert.equal(t.kept.add(broken, { pid: PID }), false);
        assert.equal(t.kept.read().length, 1, 'a broken record changes nothing');

        t.kept.add({ since: T0, until: T0 + 5 * SEC, code: 1.5, attempts: 0 }, { pid: PID });
        assert.deepEqual(t.kept.read(), [{ since: T0, until: T0 + 5 * SEC, code: null, signal: null, attempts: 1, stop: null, pid: PID, held: false }]);
    } finally { t.cleanup(); }
});

test('a damaged file counts as no restarts, and only the good records of a file are used', () => {
    const t = tempRestarts();
    const error = console.error;
    try {
        fs.writeFileSync(t.file, 'not json');
        console.error = () => {};
        assert.deepEqual(t.kept.read(), []);
        assert.equal(t.kept.pending(), false);
        console.error = error;
        fs.writeFileSync(t.file, JSON.stringify({ records: 'x' }));
        assert.equal(t.kept.pending(), false);
        fs.writeFileSync(t.file, JSON.stringify({ records: [null, { since: T0 }, { since: T0, until: T0 + SEC, pid: PID, held: true }] }));
        assert.deepEqual(t.kept.read(), [{ since: T0, until: T0 + SEC, code: null, signal: null, attempts: 1, stop: null, pid: PID, held: true }]);
    } finally { console.error = error; t.cleanup(); }
});

test('the restart this program came from waits a minute and is then marked held in the file', () => {
    const t = tempRestarts();
    try {
        const own = { pid: PID, bornMs: T0 };
        t.kept.add({ since: T0 - 3 * SEC, until: T0 + SEC, code: 1 }, { pid: PID });
        assert.deepEqual(t.kept.ready({ nowMs: T0 + SEC + HOLD_MS - 1, ...own }), [], 'up for less than a minute');
        assert.equal(t.kept.read()[0].held, false);
        const [done] = t.kept.ready({ nowMs: T0 + SEC + HOLD_MS, ...own });
        assert.deepEqual([done.since, done.held], [T0 - 3 * SEC, true]);
        assert.equal(t.kept.read()[0].held, true, 'saved, so a write that fails later cannot lose it');
        assert.equal(t.kept.ready({ nowMs: T0 + 10 * MIN, pid: 9999, bornMs: T0 + 5 * MIN })[0].held, true, 'the next program gets it as held');
    } finally { t.cleanup(); }
});

test('a restart added by an earlier program is ready at once and is never marked held', () => {
    const t = tempRestarts();
    try {
        t.kept.add({ since: T0 - 3 * SEC, until: T0 }, { pid: PID });
        assert.deepEqual(t.kept.ready({ nowMs: T0 + SEC, pid: 9999, bornMs: T0 + 500 }).map((r) => r.held), [false], 'another program');
        assert.deepEqual(t.kept.ready({ nowMs: T0 + SEC, pid: PID, bornMs: T0 + 500 }).map((r) => r.held), [false], 'the same pid, but added before this program started');
        assert.equal(t.kept.read()[0].held, false, 'and the file is not changed');
    } finally { t.cleanup(); }
});

test('the oldest restarts come first, written removes only that one, and at most 10 are kept', () => {
    const t = tempRestarts();
    const sinceOf = () => t.kept.read().map((r) => (r.since - T0) / MIN);
    try {
        for (const i of [3, 1, 2]) t.kept.add({ since: T0 + i * MIN, until: T0 + i * MIN + 3 * SEC }, { pid: PID });
        assert.deepEqual(sinceOf(), [1, 2, 3]);
        assert.deepEqual(t.kept.ready({ nowMs: T0 + HOUR, pid: 9999, bornMs: T0 + HOUR }).map((r) => (r.since - T0) / MIN), [1, 2, 3]);
        t.kept.written({ since: T0 + 2 * MIN });
        assert.deepEqual(sinceOf(), [1, 3]);
        t.kept.written({ since: T0 + 9 * MIN });
        assert.deepEqual(sinceOf(), [1, 3], 'not there: nothing changes');
        for (let i = 4; i <= 13; i++) t.kept.add({ since: T0 + i * MIN, until: T0 + i * MIN + 3 * SEC }, { pid: PID });
        assert.equal(MAX_RECORDS, 10);
        assert.deepEqual(sinceOf(), [4, 5, 6, 7, 8, 9, 10, 11, 12, 13]);
    } finally { t.cleanup(); }
});
// <Jun Kai end>
