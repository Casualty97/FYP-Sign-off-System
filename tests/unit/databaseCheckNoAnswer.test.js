// Owner: Role 3, Jun Kai.
// Unit tests for what the database check of System Health says when MySQL gives no answer in time
// (backend/features/health/checks.js, checkDatabase): that is not the same as a database that cannot be reached, so the
// card and the incident say what was measured. A check that only waited for a free connection or a lock, while the
// database answers a question on a connection of its own, is a warning. PowerShell and the database are faked before
// the file loads.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');

require('node:child_process').execFile = (file, args, options, done) => { setImmediate(() => done(null, '')); };
// checks.js loads db.js, which connects at once; a stand-in keeps this test away from every database
const dbPath = require.resolve('../../backend/core/db');
let dbAnswer = (cb) => cb(new Error('connect ECONNREFUSED'));
// what the read guard finds when it asks its question now (db.answers): false is no answer
let dbQuestion = async () => false;
const standIn = { get: (sql, params, cb) => dbAnswer(cb), answers: () => dbQuestion() };
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: standIn };
const checks = require('../../backend/features/health/checks');
const detectors = require('../../backend/features/aiops/detectors');

const START = Date.parse('2026-12-23T01:00:00Z'); // 9:00 am in Singapore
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

const HELD_SUMMARY = 'Answers, but the connections of the app are busy or wait for a lock';

test('a check that waited its 5 seconds while the database answers the question is a warning, and two of them open no incident', async (t) => {
    dbAnswer = () => {};
    dbQuestion = async () => true;
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const runs = [];
    for (const minute of [0, 5]) {
        const asked = checks.checkDatabase();
        t.mock.timers.tick(5000);
        runs.push({ at: new Date(START + minute * MINUTE).toISOString(), results: [await asked] });
    }
    t.mock.timers.reset();
    dbQuestion = async () => false;
    const [result] = runs[0].results;
    assert.deepEqual([result.status, result.summary, result.latencyMs, result.detail.held], ['warn', HELD_SUMMARY, null, true]);
    assert.equal('noAnswer' in result.detail, false, 'it is not marked as a check with no answer');
    assert.deepEqual(detectors.detectServices({ runs, now: START + 6 * MINUTE, sensitivity: 3, quiet: false, everySeconds: 300 }), []);
});

test('a statement the read guard did not send after one that waits: a warning when the question is answered, "No answer" when it is not', async () => {
    const held = () => Object.assign(new Error('The database answers, but a statement of the monitoring has waited'), { held: true });
    dbAnswer = (cb) => cb(held());
    dbQuestion = async () => true;
    const warn = await checks.checkDatabase();
    assert.deepEqual([warn.status, warn.summary, warn.detail.held], ['warn', HELD_SUMMARY, true]);
    // the database stopped answering since: the card says so, and does not repeat that it answers
    dbQuestion = async () => false;
    const silent = await checks.checkDatabase();
    assert.deepEqual([silent.status, silent.summary, silent.detail.noAnswer, 'held' in silent.detail], ['down', 'No answer', true, false]);
    // a question that fails, and a database module without the question, prove no answer either
    dbQuestion = async () => { throw new Error('the question failed'); };
    assert.deepEqual([(await checks.checkDatabase()).status, (await checks.checkDatabase()).summary], ['down', 'No answer']);
    delete standIn.answers;
    try {
        dbQuestion = async () => true;
        assert.equal((await checks.checkDatabase()).status, 'down');
    } finally { standIn.answers = () => dbQuestion(); dbQuestion = async () => false; }
    // only the two kinds of waiting ask the question: a refused connection stays "Not reachable" whatever it would say
    dbAnswer = (cb) => cb(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    dbQuestion = async () => true;
    assert.deepEqual([(await checks.checkDatabase()).status, (await checks.checkDatabase()).summary], ['down', 'Not reachable']);
    dbAnswer = (cb) => cb(Object.assign(new Error('The database does not answer'), { code: 'ETIMEDOUT' }));
    assert.deepEqual([(await checks.checkDatabase()).status, (await checks.checkDatabase()).summary], ['down', 'No answer']);
    dbQuestion = async () => false;
});

test('the card read in a page request after a hang that became a refusal says "Not reachable", and "No answer" while a newer question is out', async () => {
    // the real read guard on a pool that never answers, with short waits; the question is answered by hand
    const { EventEmitter } = require('events');
    const { createReadGuard } = require('../../backend/core/readGuard');
    const pool = new EventEmitter();
    const sent = [];
    pool.query = (...args) => { sent.push(args); };
    pool.execute = pool.query;
    pool.getConnection = () => {};
    const questions = [];
    const connections = [];
    const connect = () => {
        const connection = new EventEmitter();
        connection.stream = { unref() {}, destroy() {} };
        connection.query = (sql, callback) => questions.push(callback);
        connections.push(connection);
        return connection;
    };
    const page = createReadGuard({ pool, connect, waitMs: 20, stepMs: 150, steps: 1, everyMs: 60, log: () => {} });
    const inRequest = (work) => new Promise((resolve) => page({ method: 'GET' }, { headersSent: false }, () => resolve(work())));
    const until = async (ready) => { for (let i = 0; i < 400 && !ready(); i++) await new Promise((resolve) => setTimeout(resolve, 5)); assert.ok(ready(), 'it took too long'); };
    dbAnswer = (cb) => pool.query('SELECT VERSION() AS version, DATABASE() AS name', [], cb);
    try {
        // a hang: the read of the card is sent, and its question gets no answer
        const hang = inRequest(() => checks.checkDatabase());
        await until(() => questions.length === 1);
        const first = await hang;
        assert.deepEqual([first.status, first.summary, sent.length], ['down', 'No answer', 1]);
        // MySQL is stopped: the question that stayed out loses its connection, the next one is refused, and the read
        // that was not sent carries that
        connections[0].emit('error', Object.assign(new Error('Connection lost'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true }));
        await new Promise((resolve) => setTimeout(resolve, 70));
        const refused = inRequest(() => checks.checkDatabase());
        await until(() => questions.length === 2);
        questions[1](Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED', fatal: true }));
        const second = await refused;
        assert.deepEqual([second.status, second.summary, second.detail.error, 'noAnswer' in second.detail, sent.length], ['down', 'Not reachable', 'connect ECONNREFUSED 127.0.0.1:3306', false, 1]);
        // MySQL is started again and hangs: the newer question gets no answer, and the card says that
        await new Promise((resolve) => setTimeout(resolve, 70));
        const third = await inRequest(() => checks.checkDatabase());
        assert.deepEqual([questions.length, third.status, third.summary, third.detail.noAnswer, sent.length], [3, 'down', 'No answer', true, 1]);
    } finally { dbAnswer = (cb) => cb(new Error('connect ECONNREFUSED')); }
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
    assert.equal(found.explanation, 'The health check got no answer from the MySQL database in the last 2 runs, since 9:00 am Singapore time: each time no answer came in time. Last message: No answer within 5 seconds');
});
// <Jun Kai end>
