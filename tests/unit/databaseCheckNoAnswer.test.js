// Owner: Role 3, Jun Kai.
// Unit tests for what the database check of System Health says when MySQL gives no answer in time
// (backend/features/health/checks.js, checkDatabase): that is not the same as a database that cannot be reached, so the
// card and the incident say what was measured. PowerShell and the database are faked before the file loads.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');

require('node:child_process').execFile = (file, args, options, done) => { setImmediate(() => done(null, '')); };
// checks.js loads db.js, which connects at once; a stand-in keeps this test away from every database
const dbPath = require.resolve('../../backend/core/db');
let dbAnswer = (cb) => cb(new Error('connect ECONNREFUSED'));
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { get: (sql, params, cb) => dbAnswer(cb) } };
const checks = require('../../backend/features/health/checks');
const detectors = require('../../backend/features/aiops/detectors');

const START = Date.parse('2026-12-23T01:00:00Z'); // 09:00 in Singapore
const MINUTE = 60 * 1000;

test('a database that gives no answer for 5 seconds is "No answer within 5 seconds", not "Not reachable"', async (t) => {
    dbAnswer = () => {};
    t.mock.timers.enable({ apis: ['setTimeout'] });
    let result = null;
    const asked = checks.checkDatabase().then((value) => { result = value; });
    t.mock.timers.tick(4999); await new Promise((resolve) => setImmediate(resolve));
    assert.equal(result, null, 'the check still waits one millisecond before its limit');
    t.mock.timers.tick(1); await asked;
    t.mock.timers.reset();
    assert.deepEqual([result.status, result.summary, result.latencyMs], ['down', 'No answer within 5 seconds', null]);
    assert.equal(result.detail.noAnswer, true);
    assert.equal(result.detail.error, 'MySQL timed out after 5000 ms');
    assert.equal(typeof result.detail.hint, 'string');
});

test('a read that the read guard ended, because the database does not answer, is "No answer"', async () => {
    dbAnswer = (cb) => cb(Object.assign(new Error('The database does not answer'), { code: 'ETIMEDOUT' }));
    const result = await checks.checkDatabase();
    assert.deepEqual([result.status, result.summary, result.detail.noAnswer, result.detail.error], ['down', 'No answer', true, 'The database does not answer']);
});

test('a connection that failed stays "Not reachable" and carries no mark (the control)', async () => {
    for (const code of ['ECONNREFUSED', 'PROTOCOL_CONNECTION_LOST', 'ER_ACCESS_DENIED_ERROR', undefined]) {
        dbAnswer = (cb) => cb(Object.assign(new Error('connect failed'), { code }));
        const result = await checks.checkDatabase();
        assert.deepEqual([result.status, result.summary], ['down', 'Not reachable'], String(code));
        assert.equal('noAnswer' in result.detail, false, String(code));
    }
    // only the limit of this check itself counts as its 5 seconds: another error with the word in it does not
    dbAnswer = (cb) => cb(Object.assign(new Error('Lock wait timed out'), { timedOut: 'yes' }));
    assert.equal((await checks.checkDatabase()).summary, 'Not reachable');
});

test('two rounds with no answer in time open "Database not answering", with the words of the check itself', async (t) => {
    dbAnswer = () => {};
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const runs = [];
    for (const minute of [0, 5]) {
        const asked = checks.checkDatabase();
        t.mock.timers.tick(5000);
        runs.push({ at: new Date(START + minute * MINUTE).toISOString(), results: [await asked] });
    }
    t.mock.timers.reset();
    const [found] = detectors.detectServices({ runs, now: START + 6 * MINUTE, sensitivity: 3, quiet: false, everySeconds: 300 });
    assert.equal(found.title, 'Database not answering (2 checks in a row)');
    assert.equal(found.explanation, 'The health check got no answer from the MySQL database in the last 2 runs, since 09:00 Singapore time: each time no answer came in time. Last message: No answer within 5 seconds');
});
// <Jun Kai end>
