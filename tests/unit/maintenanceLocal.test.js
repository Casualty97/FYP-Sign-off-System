// Owner: Role 3, Jun Kai.
// Unit tests for what the Maintenance page can still read while the database does not answer
// (backend/features/maintenance/localView.js and GET /api/admin/maintenance/local). No database is used: the database
// module is replaced by a pool the tests control, and the readings come from a temporary folder.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const vm = require('vm');
const express = require('express');
const session = require('express-session');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'maintenance-local-'));
const ROUTE_DIR = path.join(DIR, 'route');
fs.mkdirSync(ROUTE_DIR);
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};

// the pool the route's own question gets. mode: 'ok', 'refuse', 'throw', 'hang' (never calls back) or 'stall' (hands
// out a connection whose query never answers)
const fake = { mode: 'ok', asked: 0, options: null, destroyed: 0, queries: [] };
function fakePool(control) {
    return {
        getConnection(cb) {
            control.asked += 1;
            if (control.mode === 'throw') throw Object.assign(new Error('pool broke at 10.1.2.3 as kioskuser'), { code: 'EPOOLBROKE' });
            if (control.mode === 'hang') return;
            if (control.mode === 'refuse') return void setImmediate(() => cb(Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:3306 as kioskuser'), { code: 'ECONNREFUSED' })));
            const connection = {
                query(sql, done) {
                    control.queries.push(sql);
                    if (control.mode === 'stall') return;
                    if (control.mode === 'denied') {
                        const said = "Access denied for user 'kioskuser'@'10.1.2.3' (using password: YES)";
                        return void setImmediate(() => done(Object.assign(new Error(said), { code: 'ER_ACCESS_DENIED_ERROR', errno: 1045, sqlState: '28000', sqlMessage: said })));
                    }
                    setImmediate(() => done(null, [{ 1: 1 }]));
                },
                destroy() { control.destroyed += 1; },
                release() { control.released = (control.released || 0) + 1; }
            };
            if (control.late) return void setTimeout(() => cb(null, connection), control.late);
            setImmediate(() => cb(null, connection));
        }
    };
}

const realReadings = require('../../backend/features/aiops/serverReadings');
const readingCalls = [];
stub('../../backend/features/aiops/serverReadings', {
    ...realReadings,
    DIR: ROUTE_DIR,
    readWindow: (...args) => { readingCalls.push(args); return realReadings.readWindow(args[0], args[1], ROUTE_DIR); }
});
stub('../../backend/core/db', {
    all: () => { throw new Error('the database is not used here'); },
    get: () => { throw new Error('the database is not used here'); },
    run: () => { throw new Error('the database is not used here'); },
    sidePool: (name, limit, more) => {
        fake.options = { name, limit, more };
        if (fake.mode === 'no-module') throw Object.assign(new Error('Cannot reach 10.1.2.3 as kioskuser'), { code: 'ENOTFOUND' });
        return fakePool(fake);
    }
});
stub('../../backend/features/assets/bluetooth', { isDeviceNearby: () => false });
stub('../../backend/features/maintenance/kioskStatus', { kioskServer: () => ({ answers: null, open: null, checkedAt: null, stale: false }) });
// the route reads the saved copies of incident readings with the real reader, from a folder of the test's own
const EVIDENCE_DIR = path.join(DIR, 'evidence');
const realEvidence = require('../../backend/features/maintenance/incidentEvidence');
const RULES = require('../../backend/features/maintenance/serverDiagnosis').RULES_VERSION;
const savedCalls = [];
stub('../../backend/features/maintenance/incidentEvidence', {
    ...realEvidence,
    listSaved: (...args) => { savedCalls.push(args); return realEvidence.listSaved({ ...args[0], dir: EVIDENCE_DIR }); }
});
// what the reader gives for a folder that does not exist yet, and what the route gives when the reader itself failed
const NO_COPIES = { readable: true, total: 0, shown: [], more: 0, unreadable: 0, evicted: { removed: 0, complete: true }, rulesNow: RULES };
const UNREAD = { readable: false, total: null, shown: null, more: null, unreadable: null, evicted: null, rulesNow: null };

const localView = require('../../backend/features/maintenance/localView');
const auth = require('../../backend/core/auth');
const pendingAudit = require('../../backend/core/pendingAudit');
const { logAudit } = require('../../backend/core/audit');
const router = require('../../backend/features/maintenance/routes');
// the route's own view keeps its last database answer for a few seconds: every test starts without one
const forget = () => { localView._state.last = null; };
test.beforeEach(forget);

const T = Date.UTC(2026, 11, 21, 4, 0, 0);
const SEC = 1000;
const MIN = 60 * SEC;
const line = (at, more = {}) => JSON.stringify({
    at: new Date(at).toISOString(), pid: 10, started: '2026-12-21T00:00:00.000Z', mono: 1, spanMs: 30000, cpuMs: 3600, cpu: 12, rssMb: 180,
    heapMb: 60, heapLimitMb: 4096, loopP99Ms: 4, loopMaxMs: 45, pcMemMb: 16000, cores: 8, queued: {}, limits: { main: 10 }, watched: ['main'], ...more
});
const writeDay = (dir, server, at, lines) => fs.writeFileSync(path.join(dir, `${server}-${new Date(at).toISOString().slice(0, 10)}.jsonl`), lines.join('\n') + '\n');
const folder = (name) => { const dir = path.join(DIR, name); fs.mkdirSync(dir); return dir; };
const answering = () => ({ pool: () => fakePool({ mode: 'ok', asked: 0, destroyed: 0, queries: [] }) });
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// reuseMs 0: each build asks the database again, unless a test sets the reuse itself
const view = (dir, more = {}) => localView.createLocalView({
    now: () => T,
    reuseMs: 0,
    dir,
    readWindow: (from, to) => realReadings.readWindow(from, to, dir),
    path: () => ({ state: 'unknown', note: 'The first check has not run yet', checking: false, lastRun: null }),
    pathRuns: () => [],
    kiosk: () => ({ answers: null, open: null, checkedAt: null, stale: false }),
    healthRuns: () => [],
    saved: () => realEvidence.listSaved({ dir: path.join(dir, 'evidence') }),
    ...answering(),
    ...more
});

// ---------------------------------------------------------------- the readings from disk
test('each server shows its newest reading from the readings folder, with its time and age', async () => {
    const dir = folder('newest');
    writeDay(dir, 'admin', T, [line(T - 80 * SEC, { cpu: 90 }), line(T - 50 * SEC, { cpu: 70 }), line(T - 20 * SEC, { queued: { main: 2, maintenance: 1 }, watched: ['main', 'maintenance'] })]);
    writeDay(dir, 'kiosk', T, [line(T - 5 * MIN, { cpu: 3, rssMb: 95, loopMaxMs: 12 })]);
    const { live } = await view(dir).build();
    assert.deepEqual(live.servers.map((s) => s.key), ['admin', 'kiosk']);
    const [admin, kiosk] = live.servers;
    assert.deepEqual(admin, {
        key: 'admin', name: 'Admin server', state: 'read', at: new Date(T - 20 * SEC).toISOString(), ageMs: 20 * SEC, late: false,
        spanMs: 30000, cpu: 12, memoryMb: 180, loopP99Ms: 4, loopMaxMs: 45, poolWaits: 3, poolsWatched: ['main', 'maintenance'], poolsNotWatched: [], aheadMs: null
    });
    assert.equal(kiosk.state, 'read');
    assert.equal(kiosk.ageMs, 5 * MIN);
    assert.equal(kiosk.late, true, 'a reading is due every 30 s, so one from 5 minutes ago is late');
    assert.equal(kiosk.poolWaits, 0, 'a watched pool with no waits is a real zero');
    assert.equal(live.everyMs, 30 * SEC);
});

test('the reading is late only after three missed readings', async () => {
    for (const [age, late] of [[90 * SEC, false], [90 * SEC + 1, true]]) {
        const dir = folder(`late-${age}`);
        writeDay(dir, 'admin', T, [line(T - age)]);
        assert.equal((await view(dir).build()).live.servers[0].late, late, `${age} ms old`);
    }
});

test('no reading in the past 30 minutes says none, and a file that cannot be read says unreadable: neither shows figures', async () => {
    const dir = folder('missing');
    // the newest lines of the file cannot be used, so how the server is now cannot be read from it
    writeDay(dir, 'admin', T, [line(T - 31 * MIN), 'not json at all', JSON.stringify({ at: 'no time' })]);
    fs.mkdirSync(path.join(dir, `kiosk-${new Date(T).toISOString().slice(0, 10)}.jsonl`)); // a folder with the file's name: reading it fails
    const { live } = await view(dir).build();
    assert.deepEqual(live.servers, [{ key: 'admin', name: 'Admin server', state: 'unreadable' }, { key: 'kiosk', name: 'Kiosk server', state: 'unreadable' }]);
    const empty = await view(folder('empty')).build();
    assert.deepEqual(empty.live.servers.map((s) => s.state), ['none', 'none']);
    const old = folder('only-old');
    writeDay(old, 'admin', T, [line(T - 40 * MIN), line(T - 31 * MIN)]);
    assert.deepEqual((await view(old).build()).live.servers.map((s) => s.state), ['none', 'none'], 'good readings that are only old say none');
});

test('a readings file with bytes but no reading that can be used says unreadable, and an empty file says none', { timeout: 5000 }, async () => {
    const zero = folder('zero-bytes');
    fs.writeFileSync(localView.readingsFile(zero, 'admin', T), '');
    const cut = folder('cut-only');
    writeDay(cut, 'admin', T, [line(T - 50 * SEC).slice(0, 60), line(T - 20 * SEC).slice(0, 35)]);
    // a power cut can leave the end of a file filled with zero bytes
    fs.writeFileSync(localView.readingsFile(cut, 'kiosk', T), String.fromCharCode(0).repeat(200));
    const [zeroAdmin] = (await view(zero).build()).live.servers;
    assert.deepEqual(zeroAdmin, { key: 'admin', name: 'Admin server', state: 'none' }, 'a file with no bytes holds no reading');
    const [cutAdmin, cutKiosk] = (await view(cut).build()).live.servers;
    assert.deepEqual([cutAdmin.state, cutKiosk.state], ['unreadable', 'unreadable']);
    assert.equal('cpu' in cutAdmin, false, 'no figures');
    // good older readings followed by newer lines that were cut off: the good reading shows, with its true age
    const mixed = folder('good-then-cut');
    writeDay(mixed, 'admin', T, [line(T - 80 * SEC, { cpu: 40 }), line(T - 50 * SEC, { cpu: 33 }), line(T - 20 * SEC, { cpu: 99 }).slice(0, 50)]);
    const [admin] = (await view(mixed).build()).live.servers;
    assert.deepEqual([admin.state, admin.cpu, admin.at, admin.ageMs, admin.late], ['read', 33, new Date(T - 50 * SEC).toISOString(), 50 * SEC, false]);
});

test('the file the page looks in is the file the readings are written to and read from', async () => {
    const dir = folder('file-name');
    for (const at of [T, Date.UTC(2026, 11, 31, 23, 59, 59), Date.UTC(2027, 0, 1, 0, 0, 1)]) {
        fs.writeFileSync(localView.readingsFile(dir, 'kiosk', at), line(at) + String.fromCharCode(10));
        const read = await realReadings.readWindow(at - SEC, at + SEC, dir);
        assert.deepEqual(read.kiosk.map((r) => r.at), [new Date(at).toISOString()], new Date(at).toISOString());
    }
});

test('readings dated more than a minute after this PC clock are never taken for the newest one', { timeout: 5000 }, async () => {
    const dir = folder('clock-moved');
    // written before the clock was set back 2 hours, then a reading written after it
    writeDay(dir, 'admin', T, [line(T + 2 * 60 * MIN, { cpu: 99 }), line(T - 20 * SEC, { cpu: 5 })]);
    // only readings dated after the clock, one of them in the file of the next day
    writeDay(dir, 'kiosk', T, [line(T + 90 * MIN)]);
    writeDay(dir, 'kiosk', T + 21 * 60 * MIN, [line(T + 21 * 60 * MIN)]);
    const [admin, kiosk] = (await view(dir).build()).live.servers;
    assert.deepEqual([admin.state, admin.cpu, admin.ageMs, admin.aheadMs], ['read', 5, 20 * SEC, 2 * 60 * MIN]);
    assert.deepEqual(kiosk, { key: 'kiosk', name: 'Kiosk server', state: 'ahead', aheadMs: 21 * 60 * MIN });
    const at = (ms) => localView.serverView('admin', [JSON.parse(line(ms))], T);
    assert.deepEqual([at(T + localView.AHEAD_MS).state, at(T + localView.AHEAD_MS).aheadMs], ['read', null], 'a minute ahead is still the newest reading');
    assert.deepEqual([at(T + localView.AHEAD_MS + 1).state, at(T + localView.AHEAD_MS + 1).aheadMs], ['ahead', localView.AHEAD_MS + 1]);
});

test('the wait count holds only the pools watched for the whole reading, and names them', () => {
    const read = (more) => localView.serverView('admin', [JSON.parse(line(T - 10 * SEC, more))], T);
    const some = read({ queued: { main: 2, 'local-ping': 4 }, limits: { main: 10, 'local-ping': 1 }, watched: ['main'] });
    assert.deepEqual([some.poolWaits, some.poolsWatched, some.poolsNotWatched], [2, ['main'], ['local-ping']], 'a pool made during the reading is not in the count');
    const none = read({ queued: {}, limits: { main: 10, maintenance: 2 }, watched: ['main', 'maintenance'] });
    assert.deepEqual([none.poolWaits, none.poolsWatched, none.poolsNotWatched], [0, ['main', 'maintenance'], []]);
    const odd = read({ queued: { main: 1 }, limits: { main: 10, '<b>x</b>': 1, 'Main Pool': 3 }, watched: ['main', 'main', 7, '<i>'] });
    assert.deepEqual([odd.poolWaits, odd.poolsWatched, odd.poolsNotWatched], [1, ['main'], []], 'only plain pool names, each once');
    assert.equal(read({ queued: [1, 2] }).poolWaits, null, 'a list is not a set of counts');
    assert.equal(read({ watched: [7] }).poolWaits, null, 'no pool name that can be shown: the count is not known');
});

test('a figure the reading does not hold stays null and never turns into 0', async () => {
    const dir = folder('holes');
    writeDay(dir, 'admin', T, [line(T - 10 * SEC, { cpu: null, rssMb: '180', loopP99Ms: undefined, loopMaxMs: 'slow', spanMs: null, queued: {}, watched: [] })]);
    writeDay(dir, 'kiosk', T, [line(T - 10 * SEC, { queued: { main: 'many' } })]);
    const [admin, kiosk] = (await view(dir).build()).live.servers;
    for (const key of ['cpu', 'memoryMb', 'loopP99Ms', 'loopMaxMs', 'spanMs']) assert.equal(admin[key], null, key);
    assert.equal(admin.poolWaits, null, 'no pool was watched, so no wait count is known');
    assert.equal(kiosk.poolWaits, null, 'a count that is not a number is not a count');
    assert.equal(localView.serverView('admin', [{ at: 'never' }], T).state, 'unreadable');
    assert.equal(localView.serverView('admin', undefined, T).state, 'unreadable');
    // a reading that names its pools but holds no wait counts: the count is not known, and the other figures still show
    const bare = folder('no-counts');
    writeDay(bare, 'admin', T, [line(T - 10 * SEC, { queued: undefined })]);
    writeDay(bare, 'kiosk', T, [line(T - 10 * SEC, { queued: null })]);
    for (const server of (await view(bare).build()).live.servers) assert.deepEqual([server.state, server.cpu, server.poolWaits], ['read', 12, null], server.key);
    assert.equal(localView.serverView('admin', [JSON.parse(line(T - 10 * SEC, { queued: 'none' }))], T).poolWaits, null);
    // pools that are not a list, counts that are not a set of counts and a count below 0 give no count, never 0
    const read = (more) => localView.serverView('admin', [JSON.parse(line(T - 10 * SEC, more))], T);
    assert.equal(read({ watched: 'main', queued: { main: 2 } }).poolWaits, null, 'the watched pools are not a list');
    const unnamed = read({ watched: undefined, queued: { main: 2 } });
    assert.deepEqual([unnamed.state, unnamed.cpu, unnamed.poolWaits], ['read', 12, null], 'the reading names no pools');
    for (const queued of [5, true]) assert.equal(read({ queued }).poolWaits, null, `${queued} is not a set of counts`);
    for (const queued of [{ main: -1 }, { main: -1, maintenance: 1 }]) assert.equal(read({ queued, watched: ['main', 'maintenance'] }).poolWaits, null, 'a count below 0 is not a count');
    assert.equal(read({ queued: { main: 2, maintenance: 1 }, watched: ['main', 'maintenance'] }).poolWaits, 3);
});

test('a reading with a time after the server clock has the age 0, never a negative age', () => {
    const ahead = localView.serverView('admin', [JSON.parse(line(T + 5 * SEC))], T);
    assert.deepEqual([ahead.state, ahead.ageMs, ahead.late], ['read', 0, false]);
});

test('the reading folder failing as a whole still gives an answer, with both servers unreadable', async () => {
    for (const readWindow of [() => { throw new Error('disk gone'); }, () => Promise.reject(new Error('disk gone')), () => null, () => ({})]) {
        const { live } = await view(null, { readWindow }).build();
        assert.deepEqual(live.servers.map((s) => s.state), ['unreadable', 'unreadable']);
    }
});

// ---------------------------------------------------------------- what memory holds
test('the path check and the kiosk server check come from memory, without any error text', async () => {
    const run = {
        at: new Date(T - 2 * MIN).toISOString(), trigger: 'timer', state: 'down', totalMs: 40,
        steps: [
            { key: 'start', label: 'Start screen', state: 'ok', ms: 12, summary: 'The start screen loads', detail: null },
            { key: 'db', label: 'Database', state: 'down', ms: 3, summary: 'The database did not answer: connect ECONNREFUSED 10.1.2.3:3306', detail: { host: '10.1.2.3' } },
            { key: 'questions', label: 'Questions', state: 'skipped', ms: null, summary: 'Not checked: needs the database', detail: null }
        ]
    };
    const kiosk = { answers: true, open: true, checkedAt: new Date(T - 40 * SEC).toISOString(), stale: false };
    const local = await view(folder('memory'), { path: () => ({ state: 'down', note: null, checking: true, everySeconds: 300, lastRun: run }), kiosk: () => kiosk }).build();
    assert.deepEqual(local.live.path, {
        state: 'down', note: null, checking: true, checkedAt: run.at,
        steps: [{ key: 'start', label: 'Start screen', state: 'ok' }, { key: 'db', label: 'Database', state: 'down' }, { key: 'questions', label: 'Questions', state: 'skipped' }]
    });
    assert.deepEqual(local.live.kiosk, kiosk);
    assert.equal(JSON.stringify(local).includes('10.1.2.3'), false, 'no step summary or detail is passed on');
});

test('a part of memory that throws or is not there yet becomes null, and the answer still comes', async () => {
    const boom = () => { throw new Error('not started'); };
    const local = await view(folder('throws'), { path: boom, kiosk: boom, pathRuns: boom, healthRuns: boom }).build();
    assert.equal(local.live.path, null);
    assert.equal(local.live.kiosk, null);
    assert.equal(local.database.lastAnsweredAt, new Date(T).toISOString(), 'this question was answered just now');
    assert.equal(localView.pathView(null), null);
    assert.deepEqual(localView.pathView({ state: 'ok', lastRun: { at: 'never' } }).checkedAt, null);
    for (const odd of ['starting', 42, true]) assert.equal(localView.pathView(odd), null, `${odd} is not the status of a path check`);
    // a kiosk server check with no result is null, so the answer always holds the key
    for (const none of [undefined, 0, '', false]) {
        const { live } = await view(null, { readWindow: () => ({}), kiosk: () => none }).build();
        assert.equal(live.kiosk, null);
        assert.ok('kiosk' in JSON.parse(JSON.stringify(live)));
    }
});

test('a path check that has not run yet keeps its state and its note, with no time and no steps', async () => {
    const { live } = await view(folder('first-check')).build();
    assert.deepEqual(live.path, { state: 'unknown', note: 'The first check has not run yet', checking: false, checkedAt: null, steps: [] });
    // a status that names no state is not known, and a run with no list of steps shows none
    assert.deepEqual(localView.pathView({ lastRun: null }), { state: 'unknown', note: null, checking: false, checkedAt: null, steps: [] });
    assert.deepEqual(localView.pathView({ state: 'ok', checking: 1, lastRun: { at: new Date(T).toISOString() } }),
        { state: 'ok', note: null, checking: true, checkedAt: new Date(T).toISOString(), steps: [] });
});

// ---------------------------------------------------------------- does the database answer now
test('a database that answers is asked SELECT 1 on a new connection, which is closed again', async () => {
    const control = { mode: 'ok', asked: 0, destroyed: 0, queries: [] };
    const local = await view(folder('answers'), { pool: () => fakePool(control) }).build();
    assert.equal(local.database.answers, true);
    assert.equal(local.database.reason, null);
    assert.equal(local.database.waitMs, 1500);
    assert.equal(local.database.checkedAt, new Date(T).toISOString());
    assert.equal(local.database.lastAnsweredAt, new Date(T).toISOString());
    assert.equal(local.database.lastAnsweredFrom, 'ping');
    assert.deepEqual(control.queries, ['SELECT 1'], 'it only reads');
    assert.equal(control.destroyed, 1, 'the connection is not kept for the next question');
    assert.equal(control.released || 0, 0);
});

test('a database that refuses, throws or answers with an error reads as not answering, with the error code and never its text', async () => {
    const cases = [
        [{ mode: 'refuse' }, 'ECONNREFUSED'],
        [{ mode: 'throw' }, 'EPOOLBROKE'],
        [{ mode: 'denied' }, 'ER_ACCESS_DENIED_ERROR']
    ];
    for (const [control, reason] of cases) {
        Object.assign(control, { asked: 0, destroyed: 0, queries: [] });
        const local = await view(folder(`fails-${control.mode}`), { pool: () => fakePool(control) }).build();
        assert.equal(local.database.answers, false, control.mode);
        assert.equal(local.database.reason, reason, control.mode);
        assert.equal(local.database.lastAnsweredAt, null, 'nothing saw it answer');
        const text = JSON.stringify(local);
        assert.equal(/kioskuser|10\.1\.2\.3|Access denied/.test(text), false, `${control.mode}: no error text leaves the server`);
        assert.equal(local.unavailable.length, 6, 'the list is still there');
    }
    const denied = { mode: 'denied', asked: 0, destroyed: 0, queries: [] };
    await view(folder('fails-closed'), { pool: () => fakePool(denied) }).build();
    assert.equal(denied.destroyed, 1, 'a connection whose query failed is closed');
});

test('an error with no usable code gives the fixed word, not the error text', async () => {
    const weird = [new Error('secret host 10.1.2.3'), Object.assign(new Error('x'), { code: 42 }), Object.assign(new Error('x'), { code: 'lower case words 10.1.2.3' }), null, 'a string',
        // a code that only looks like one when it is turned into text
        Object.assign(new Error('x'), { code: ['ECONNREFUSED'] }), Object.assign(new Error('x'), { code: { toString: () => 'EHOSTDOWN', text: 'at 10.1.2.3 as kioskuser' } })];
    for (const error of weird) {
        const pool = () => ({ getConnection: (cb) => setImmediate(() => cb(error || new Error('x'))) });
        const local = await view(null, { pool, readWindow: () => ({}) }).build();
        assert.equal(local.database.reason, 'error');
        assert.equal(JSON.stringify(local).includes('10.1.2.3'), false);
    }
    const local = await view(null, { pool: () => { throw new Error('no module at C:/secret'); }, readWindow: () => ({}) }).build();
    assert.deepEqual([local.database.answers, local.database.reason], [false, 'error']);
    // something that is thrown and is no error at all still gives the answer
    for (const thrown of [null, undefined]) {
        const none = await view(null, { pool: () => { throw thrown; }, readWindow: () => ({}) }).build();
        assert.deepEqual([none.database.answers, none.database.reason], [false, 'error']);
        const connection = { query() { throw thrown; }, destroy() {} };
        const late = await view(null, { pool: () => ({ getConnection: (cb) => setImmediate(() => cb(null, connection)) }), readWindow: () => ({}), waitMs: 300 }).build();
        assert.deepEqual([late.database.answers, late.database.reason], [false, 'error']);
    }
});

test('a database that never answers cannot hold the answer past the wait, and its connection is closed', { timeout: 5000 }, async () => {
    for (const mode of ['hang', 'stall']) {
        const control = { mode, asked: 0, destroyed: 0, queries: [] };
        const started = Date.now();
        const local = await view(folder(`slow-${mode}`), { pool: () => fakePool(control), waitMs: 80 }).build();
        const took = Date.now() - started;
        assert.equal(local.database.answers, false, mode);
        assert.equal(local.database.reason, 'no-answer-in-time', mode);
        assert.ok(took >= 70 && took < 1000, `${mode}: answered after ${took} ms, the wait is 80 ms`);
        assert.equal(control.destroyed, mode === 'stall' ? 1 : 0, `${mode}: a connection that was handed out is closed`);
        assert.equal(local.live.servers.length, 2, 'the rest of the answer is complete');
    }
    assert.ok(localView.PING_CONNECT_MS < localView.PING_WAIT_MS, 'a hanging connect ends itself before the wait is over');
    assert.ok(localView.PING_WAIT_MS <= 2000, 'the wait stays short');
});

test('a query that throws on a connection that was handed out later reads as not answering, and the connection is closed', async () => {
    let destroyed = 0;
    const connection = { query() { throw Object.assign(new Error('query broke at 10.1.2.3 as kioskuser'), { code: 'EQUERYBROKE' }); }, destroy() { destroyed += 1; } };
    const pool = () => ({ getConnection: (cb) => setImmediate(() => cb(null, connection)) });
    const local = await view(null, { pool, readWindow: () => ({}), waitMs: 300 }).build();
    assert.deepEqual([local.database.answers, local.database.reason], [false, 'EQUERYBROKE']);
    assert.equal(destroyed, 1);
    assert.equal(JSON.stringify(local).includes('10.1.2.3'), false);
});

test('a connection that cannot be closed still gives the answer, when the database answers and when it does not', { timeout: 5000 }, async () => {
    const gone = () => { throw new Error('already closed'); };
    const answers = { query: (sql, done) => setImmediate(() => done(null, [{ 1: 1 }])), destroy: gone };
    const silent = { query() {}, destroy: gone };
    const cases = [[answers, true, null], [silent, false, 'no-answer-in-time']];
    for (const [connection, expected, reason] of cases) {
        const pool = () => ({ getConnection: (cb) => setImmediate(() => cb(null, connection)) });
        const built = view(null, { pool, readWindow: () => ({}), waitMs: 80 }).build();
        let timer;
        const local = await Promise.race([built, new Promise((resolve) => { timer = setTimeout(() => resolve(null), 2000); })]);
        clearTimeout(timer);
        assert.ok(local, 'the answer came');
        assert.deepEqual([local.database.answers, local.database.reason], [expected, reason]);
    }
});

test('a connection that arrives after the wait is over is closed and never turns the answer around', { timeout: 5000 }, async () => {
    const control = { mode: 'ok', late: 160, asked: 0, destroyed: 0, queries: [] };
    const local = await view(folder('late-connection'), { pool: () => fakePool(control), waitMs: 60 }).build();
    assert.equal(local.database.answers, false);
    await new Promise((resolve) => setTimeout(resolve, 200));
    assert.equal(control.destroyed, 1, 'the late connection is closed');
    assert.deepEqual(control.queries, [], 'and nothing is asked on it');
});

test('after a question that got no answer, the next one asks again and sees the database back', { timeout: 5000 }, async () => {
    const control = { mode: 'stall', asked: 0, destroyed: 0, queries: [] };
    let now = T;
    const local = view(folder('recovers'), { pool: () => fakePool(control), waitMs: 60, now: () => now });
    const down = await local.build();
    assert.equal(down.database.answers, false);
    assert.equal(down.database.lastAnsweredAt, null);
    assert.equal(local._state.inFlight, null, 'the question that ran out of time is not kept');
    control.mode = 'ok';
    now = T + 9 * SEC;
    const up = await local.build();
    assert.equal(up.database.answers, true);
    assert.equal(control.asked, 2, 'a new connection was asked for');
    assert.equal(up.database.lastAnsweredAt, new Date(T + 9 * SEC).toISOString());
    control.mode = 'refuse';
    now = T + 18 * SEC;
    const again = await local.build();
    assert.equal(again.database.answers, false);
    assert.equal(again.database.lastAnsweredAt, new Date(T + 9 * SEC).toISOString(), 'the last answer it saw is remembered');
    assert.equal(again.database.lastAnsweredFrom, 'ping');
});

test('requests that arrive together share one question', async () => {
    const control = { mode: 'ok', asked: 0, destroyed: 0, queries: [] };
    const local = view(folder('together'), { pool: () => fakePool(control) });
    const all = await Promise.all([local.build(), local.build(), local.build()]);
    assert.equal(control.asked, 1);
    assert.deepEqual(all.map((a) => a.database.answers), [true, true, true]);
    await local.build();
    assert.equal(control.asked, 2, 'a later request asks again');
});

test('one database answer serves the requests of the next 3 seconds, timed on a clock that never jumps', async () => {
    const control = { mode: 'ok', asked: 0, destroyed: 0, queries: [] };
    let mono = 5000, now = T;
    const local = view(folder('reuse'), { pool: () => fakePool(control), reuseMs: localView.REUSE_MS, mono: () => mono, now: () => now });
    const first = await local.build();
    assert.deepEqual([control.asked, first.database.answers, first.database.reuseMs], [1, true, 3000]);
    control.mode = 'refuse';
    mono += 2999;
    now = T - 60 * MIN; // the PC clock was set back an hour: the reuse does not follow it
    const second = await local.build();
    assert.equal(control.asked, 1, 'the answer from under 3 s ago is used again');
    assert.equal(second.database.checkedAt, first.database.checkedAt, 'with the time it was asked, so the page sees it is the same answer');
    mono += 1;
    const third = await local.build();
    assert.deepEqual([control.asked, third.database.answers], [2, false], 'after 3 s the database is asked again');
    mono -= 10;
    await local.build();
    assert.equal(control.asked, 3, 'a clock reading before the last answer never keeps an old answer');
});

test('the kind of fault: no answer at all, or an answer that is a MySQL error', { timeout: 5000 }, async () => {
    const kinds = [];
    for (const mode of ['ok', 'refuse', 'throw', 'hang', 'stall', 'denied']) {
        const control = { mode, asked: 0, destroyed: 0, queries: [] };
        const { database } = await view(null, { pool: () => fakePool(control), readWindow: () => ({}), waitMs: 60 }).build();
        kinds.push([mode, database.reason, database.kind]);
    }
    const odd = await view(null, { pool: () => ({ getConnection: (cb) => setImmediate(() => cb(new Error('x'))) }), readWindow: () => ({}) }).build();
    kinds.push(['no code', odd.database.reason, odd.database.kind]);
    assert.deepEqual(kinds, [
        ['ok', null, null], ['refuse', 'ECONNREFUSED', 'unreachable'], ['throw', 'EPOOLBROKE', 'unreachable'], ['hang', 'no-answer-in-time', 'unreachable'],
        ['stall', 'no-answer-in-time', 'unreachable'], ['denied', 'ER_ACCESS_DENIED_ERROR', 'error'], ['no code', 'error', 'unreachable']
    ]);
});

test('an answer that comes after the wait is over changes nothing, not even the clock it reads', { timeout: 5000 }, async () => {
    for (const late of [null, Object.assign(new Error('late at 10.1.2.3'), { code: 'ER_LOCK_WAIT_TIMEOUT' })]) {
        let reads = 0;
        const connection = { query: (sql, done) => setTimeout(() => done(late, late ? undefined : [{ 1: 1 }]), 150), destroy() {} };
        const local = view(null, {
            pool: () => ({ getConnection: (cb) => setImmediate(() => cb(null, connection)) }),
            readWindow: () => ({}), waitMs: 60, now: () => { reads += 1; return T; }
        });
        const built = await local.build();
        assert.deepEqual([built.database.answers, built.database.reason], [false, 'no-answer-in-time']);
        const before = reads;
        await pause(250);
        assert.equal(reads, before, `${late ? 'a late error' : 'a late answer'} was not taken in`);
        assert.equal(local._state.answeredAt, null);
    }
});

test('the last time the database answered comes from memory: the newest passed check, never a failed one', async () => {
    const refuse = { pool: () => fakePool({ mode: 'refuse', asked: 0, destroyed: 0, queries: [] }) };
    const run = (ago, state) => ({ at: new Date(T - ago).toISOString(), steps: [{ key: 'start', state: 'ok' }, { key: 'db', state }] });
    const round = (ago, status, extra = {}) => ({ at: new Date(T - ago).toISOString(), results: [{ key: 'kiosk', status: 'ok' }, { key: 'database', status }], ...extra });
    const seen = async (pathRuns, healthRuns) => {
        const { database } = await view(null, { ...refuse, readWindow: () => ({}), pathRuns: () => pathRuns, healthRuns: () => healthRuns }).build();
        return [database.lastAnsweredAt, database.lastAnsweredFrom];
    };
    assert.deepEqual(await seen([], []), [null, null], 'not known since this server started');
    assert.deepEqual(await seen([run(20 * MIN, 'ok'), run(15 * MIN, 'ok'), run(10 * MIN, 'down'), run(5 * MIN, 'skipped')], []), [new Date(T - 15 * MIN).toISOString(), 'path']);
    assert.deepEqual(await seen([run(15 * MIN, 'ok')], [round(12 * MIN, 'ok'), round(7 * MIN, 'down'), round(2 * MIN, 'unknown')]), [new Date(T - 12 * MIN).toISOString(), 'health']);
    assert.deepEqual(await seen([run(3 * MIN, 'ok')], [round(12 * MIN, 'ok')]), [new Date(T - 3 * MIN).toISOString(), 'path']);
    assert.deepEqual(await seen([run(3 * MIN, 'warn'), { at: 'never', steps: [{ key: 'db', state: 'ok' }] }, { at: new Date(T).toISOString() }], [{ at: new Date(T).toISOString() }]), [null, null],
        'a warning, a run with no readable time and a round with no results prove nothing');
    // a run or a round that holds no database result, or no results at all, does not hide the passed check after it
    const at4 = new Date(T - 4 * MIN).toISOString(), at6 = new Date(T - 6 * MIN).toISOString();
    assert.deepEqual(await seen([{ at: at4, steps: [{ key: 'start', state: 'ok' }] }, run(6 * MIN, 'ok')], []), [at6, 'path']);
    assert.deepEqual(await seen([{ at: at4 }, run(6 * MIN, 'ok')], []), [at6, 'path']);
    assert.deepEqual(await seen([], [{ at: at4, results: [{ key: 'kiosk', status: 'ok' }] }, round(6 * MIN, 'ok')]), [at6, 'health']);
    assert.deepEqual(await seen([], [{ at: at4 }, round(6 * MIN, 'ok')]), [at6, 'health']);
    // a clock set before 1970 gives a time below 0, and the first passed check still counts
    const old = '1960-01-01T00:00:00.000Z';
    assert.deepEqual(await seen([{ at: old, steps: [{ key: 'db', state: 'ok' }] }], []), [old, 'path']);
});

// ---------------------------------------------------------------- what cannot be read, and the saved copies
test('the things that need the database are a fixed list of plain names, and the saved copies come from their own folder', async () => {
    const first = await view(folder('list')).build();
    assert.deepEqual(first.unavailable.map((u) => u.key), ['incidents', 'checks', 'resources', 'feedback', 'playback', 'settings']);
    for (const item of first.unavailable) assert.ok(typeof item.name === 'string' && item.name.length > 10, item.key);
    // no evidence folder yet: readable, with nothing in it
    assert.deepEqual(first.preserved, NO_COPIES);
    first.unavailable[0].name = 'changed';
    first.unavailable.push({ key: 'x', name: 'y' });
    const second = await view(folder('list-2')).build();
    assert.equal(second.unavailable.length, 6, 'an answer that was changed does not change the next one');
    assert.notEqual(second.unavailable[0].name, 'changed');
    assert.throws(() => { 'use strict'; localView.UNAVAILABLE.push({}); });
});

test('the list of saved copies is handed on as its reader gives it, and a reader that fails reads as a folder that could not be read', async () => {
    const given = { readable: true, total: 3, shown: [{ id: '7' }], more: 1, unreadable: 1, evicted: null, rulesNow: RULES };
    let asked = 0;
    const once = await view(folder('saved-given'), { saved: () => { asked += 1; return given; } }).build();
    assert.deepEqual([once.preserved, asked], [given, 1]);
    assert.deepEqual((await view(folder('saved-later'), { saved: async () => given }).build()).preserved, given);
    const failing = [
        () => { throw new Error('read failed in C:/kiosk/backend/data'); }, () => Promise.reject(new Error('EIO in C:/kiosk/backend/data')),
        () => null, () => undefined, () => 'none', () => 0, () => true, () => [], async () => null, async () => [given]
    ];
    for (const [i, saved] of failing.entries()) {
        const local = await view(folder(`saved-bad-${i}`), { saved }).build();
        assert.deepEqual(local.preserved, UNREAD, String(i));
        assert.equal(JSON.stringify(local).includes('C:/kiosk'), false, 'no error text');
        // the readings and the database answer still come
        assert.deepEqual([local.live.servers.length, local.database.answers], [2, true], String(i));
    }
    // every answer gets its own copy, so changing one answer cannot change the next
    const changed = await view(folder('saved-copy-1'), { saved: () => null }).build();
    changed.preserved.readable = true;
    assert.equal(changed.preserved.readable, true, 'an answer is a plain object of its own, not the shared frozen one');
    assert.deepEqual((await view(folder('saved-copy-2'), { saved: () => null }).build()).preserved, UNREAD);
});

test('the copies are read while the database question waits, so a database that hangs does not hold them up', { timeout: 5000 }, async () => {
    let readAt = null;
    const started = Date.now();
    const local = await view(folder('saved-hang'), {
        pool: () => fakePool({ mode: 'hang', asked: 0, destroyed: 0, queries: [] }),
        saved: () => { readAt = Date.now() - started; return realEvidence.listSaved({ dir: path.join(DIR, 'saved-hang', 'evidence') }); }
    }).build();
    assert.equal(local.database.answers, false);
    assert.deepEqual(local.preserved, NO_COPIES);
    assert.ok(readAt !== null && readAt < 500, `the copies were read ${readAt} ms after the start`);
});

test('the counts of the audit entries that wait on this PC come with the answer, and counts that cannot be read are never 0', async () => {
    const counts = { readable: true, waiting: 2, damaged: 1, oldestAt: new Date(T - 5 * MIN).toISOString(), stopped: 'ECONNREFUSED', notKept: { signedIn: 1, open: 0 } };
    assert.deepEqual((await view(folder('audit-given'), { audit: () => counts }).build()).audit, counts);
    const failing = [() => null, () => undefined, () => { throw new Error('EIO in C:/kiosk/backend/data'); }];
    for (const [i, audit] of failing.entries()) {
        const local = await view(folder(`audit-bad-${i}`), { audit }).build();
        assert.deepEqual([local.audit, local.live.servers.length, 'answers' in local.database], [null, 2, true], String(i));
        assert.equal(JSON.stringify(local).includes('C:/kiosk'), false, 'no error text');
    }
    // the sender only runs in a started server, so here there is nothing to count
    assert.equal((await view(folder('audit-not-started')).build()).audit, null);
});

// ---------------------------------------------------------------- the route
let server, base;
test.before(async () => {
    const app = express();
    app.use(express.json());
    app.use(session({ secret: 'unit-test-only', resave: false, saveUninitialized: false }));
    app.post('/sign-in-for-the-test', (req, res) => { req.session.user = { id: 7, username: 'tester', role: req.body.role || 'admin' }; res.json({ ok: true }); });
    app.use('/api/admin/maintenance', router);
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = { host: '127.0.0.1', port: server.address().port };
});
test.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));

function ask(method, url, { cookie, body } = {}) {
    return new Promise((resolve, reject) => {
        const text = body ? JSON.stringify(body) : null;
        const headers = { ...(cookie ? { cookie } : {}), ...(text ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } : {}) };
        const req = http.request({ ...base, method, path: url, headers }, (res) => {
            let data = '';
            res.on('data', (chunk) => { data += chunk; });
            res.on('end', () => {
                let json = null;
                try { json = JSON.parse(data); } catch { json = null; }
                resolve({ status: res.statusCode, json, cookie: (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ') });
            });
        });
        req.on('error', reject);
        req.end(text || undefined);
    });
}
const signIn = async (role) => (await ask('POST', '/sign-in-for-the-test', { body: { role } })).cookie;
const LOCAL = '/api/admin/maintenance/local';

test('without a sign-in the route answers 401 like its neighbours, before anything is read or asked', async () => {
    fake.mode = 'ok';
    fake.asked = 0;
    readingCalls.length = 0;
    savedCalls.length = 0;
    const neighbour = await ask('GET', '/api/admin/maintenance/status');
    const local = await ask('GET', LOCAL);
    assert.equal(local.status, 401);
    assert.deepEqual(local.json, { error: 'Authentication required' });
    assert.deepEqual([local.status, local.json], [neighbour.status, neighbour.json]);
    assert.equal((await ask('GET', LOCAL, { cookie: 'connect.sid=s%3Amade-up.signature' })).status, 401, 'a made-up cookie signs nobody in');
    assert.equal(fake.asked, 0, 'the database was not asked');
    assert.equal(readingCalls.length, 0, 'no reading was read');
    assert.equal(savedCalls.length, 0, 'no saved copy was read');
});

test('a signed-in admin gets the readings, the list and the saved copies while the database refuses, throws or cannot be loaded', async () => {
    const now = Date.now();
    writeDay(ROUTE_DIR, 'admin', now, [line(now - 20 * SEC)]);
    const cookie = await signIn('admin');
    for (const [mode, reason, kind] of [['refuse', 'ECONNREFUSED', 'unreachable'], ['throw', 'EPOOLBROKE', 'unreachable'], ['no-module', 'ENOTFOUND', 'unreachable'], ['denied', 'ER_ACCESS_DENIED_ERROR', 'error']]) {
        fake.mode = mode;
        forget();
        const answer = await ask('GET', LOCAL, { cookie });
        assert.equal(answer.status, 200, mode);
        assert.equal(answer.json.success, true);
        const local = answer.json.local;
        assert.deepEqual([local.database.answers, local.database.reason, local.database.kind, local.database.reuseMs], [false, reason, kind, localView.REUSE_MS], mode);
        assert.equal(local.live.servers[0].state, 'read', mode);
        assert.equal(local.live.servers[0].cpu, 12);
        assert.ok(local.live.servers[0].ageMs >= 20 * SEC && local.live.servers[0].ageMs < 80 * SEC, `age ${local.live.servers[0].ageMs}`);
        assert.equal(local.live.servers[1].state, 'none');
        assert.equal(local.unavailable.length, 6);
        assert.deepEqual(local.preserved, NO_COPIES, mode);
        assert.equal(/kioskuser|10\.1\.2\.3|Access denied|sqlMessage/.test(JSON.stringify(answer.json)), false, 'no error text');
    }
    assert.deepEqual(fake.options, { name: 'local-ping', limit: 1, more: { connectTimeout: localView.PING_CONNECT_MS, waitForConnections: false } },
        'the question has a pool of its own that never queues and whose connect ends before the wait');
});

test('while the database refuses, a damaged copy is counted as one that could not be read, and a folder that cannot be read is said so', async () => {
    fake.mode = 'refuse';
    const cookie = await signIn('admin');
    try {
        fs.mkdirSync(EVIDENCE_DIR);
        // named like a copy, but not a copy inside; a file with another name is not one of the copies at all
        fs.writeFileSync(path.join(EVIDENCE_DIR, '41-1765000000000.json'), '{ not a copy');
        fs.writeFileSync(path.join(EVIDENCE_DIR, 'notes.txt'), 'not a copy either');
        let local = (await ask('GET', LOCAL, { cookie })).json.local;
        assert.equal(local.database.answers, false);
        assert.deepEqual(local.preserved, { ...NO_COPIES, total: 1, unreadable: 1 });
        // a file where the folder should be: the folder cannot be read, and that never reads as no copies
        fs.rmSync(EVIDENCE_DIR, { recursive: true, force: true });
        fs.writeFileSync(EVIDENCE_DIR, 'not a folder');
        forget();
        local = (await ask('GET', LOCAL, { cookie })).json.local;
        assert.equal(local.database.answers, false);
        assert.deepEqual(local.preserved, { ...UNREAD, rulesNow: RULES });
    } finally {
        fs.rmSync(EVIDENCE_DIR, { recursive: true, force: true });
    }
});

test('during an outage the route counts the audit entries that wait in the folder, and the page says that number', async (t) => {
    const dir = folder('audit-route');
    const words = vm.runInThisContext(`${fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceLocal.js'), 'utf8')}; maintenanceLocal;`);
    pendingAudit.start({ dir, pool: () => fakePool({ mode: 'refuse', asked: 0, destroyed: 0, queries: [] }), log: { log() {}, warn() {} } });
    t.after(() => pendingAudit.stop());
    fake.mode = 'refuse';
    const cookie = await signIn('admin');
    const local = async () => { forget(); return (await ask('GET', LOCAL, { cookie })).json.local; };
    assert.deepEqual((await local()).audit, { readable: true, waiting: 0, damaged: 0, oldestAt: null, stopped: null, notKept: { signedIn: 0, open: 0 } });
    const req = { ip: '10.9.8.7', headers: { 'user-agent': 'a browser of its own' }, session: { user: { username: 'somebody' } } };
    for (const target of ['first', 'second']) logAudit('SAVED_IN_A_FILE', 'somebody', target, null, req);
    while (!pendingAudit.counts().stopped) await pause(5); // the first try has met the database that refuses
    const answer = await local();
    const files = fs.readdirSync(dir).sort();
    assert.equal(files.length, 2);
    assert.deepEqual(answer.audit, { readable: true, waiting: 2, damaged: 0, oldestAt: new Date(Number(files[0].slice(0, 13))).toISOString(), stopped: 'ECONNREFUSED', notKept: { signedIn: 0, open: 0 } });
    const line = words.view(answer).changes.find((text) => text.startsWith('2 audit entries wait on the server PC (the oldest is '));
    assert.ok(line, words.view(answer).changes.join(' | '));
    // numbers only: who did what stays in the folder
    assert.doesNotMatch(JSON.stringify(answer), /somebody|10\.9\.8\.7|a browser of its own|SAVED_IN_A_FILE/);
});

test('a database that hangs cannot hold the route past its short wait, and the route recovers once it answers', { timeout: 30000 }, async () => {
    const cookie = await signIn('admin');
    for (const mode of ['hang', 'stall']) {
        fake.mode = mode;
        forget();
        const started = Date.now();
        const answer = await ask('GET', LOCAL, { cookie });
        const took = Date.now() - started;
        assert.equal(answer.status, 200, mode);
        assert.deepEqual([answer.json.local.database.answers, answer.json.local.database.reason], [false, 'no-answer-in-time'], mode);
        // room for a busy PC: a route that waits for this database would not answer at all
        assert.ok(took >= localView.PING_WAIT_MS - 100 && took < localView.PING_WAIT_MS + 6000, `${mode}: answered after ${took} ms`);
    }
    fake.mode = 'ok';
    const reused = await ask('GET', LOCAL, { cookie });
    assert.equal(reused.json.local.database.answers, false, 'within 3 s the last answer is used again');
    forget();
    const back = await ask('GET', LOCAL, { cookie });
    assert.equal(back.json.local.database.answers, true, 'the next request after the hang sees the database back');
});

test('nothing in the request changes what is read', async () => {
    fake.mode = 'ok';
    const cookie = await signIn('admin');
    readingCalls.length = 0;
    savedCalls.length = 0;
    const plain = (await ask('GET', LOCAL, { cookie })).json.local;
    const pushed = (await ask('GET', `${LOCAL}?dir=..%2F..%2F&server=..%2Fsecret&file=C%3A%5Cx&from=0&to=9999999999999&minutes=100000&limit=50`, { cookie })).json.local;
    assert.deepEqual(pushed.live.servers.map((s) => [s.key, s.state, s.at]), plain.live.servers.map((s) => [s.key, s.state, s.at]));
    assert.deepEqual(Object.keys(pushed).sort(), ['at', 'audit', 'database', 'itSupport', 'live', 'preserved', 'unavailable']);
    // the copies are listed with the reader's own folder and its own limit of 20: nothing is handed to it
    assert.deepEqual([pushed.preserved, savedCalls], [plain.preserved, [[], []]]);
    assert.equal(readingCalls.length, 2);
    for (const args of readingCalls) {
        assert.equal(args.length, 2, 'only a start and an end time are handed to the readings, never a folder or a name');
        // the past 30 minutes, and the next day too, so readings dated after a clock that was set back are found
        assert.equal(args[1] - args[0], 30 * MIN + localView.AHEAD_LOOK_MS);
        assert.ok(Math.abs(args[1] - localView.AHEAD_LOOK_MS - Date.now()) < 5000, 'the window is around now');
    }
    assert.equal((await ask('GET', `${LOCAL}/..%2F..%2Fsecret`, { cookie })).status, 404);
});

test('the route is read only: GET alone, behind the same sign-in check, and no other route was added', async () => {
    const cookie = await signIn('system_admin');
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) assert.equal((await ask(method, LOCAL, { cookie, body: { a: 1 } })).status, 404, method);
    const routes = router.stack.filter((layer) => layer.route).map((layer) => ({
        line: `${Object.keys(layer.route.methods).filter((m) => layer.route.methods[m]).map((m) => m.toUpperCase()).join(',')} ${layer.route.path}`,
        first: layer.route.stack[0].handle
    }));
    assert.deepEqual(routes.map((r) => r.line), [
        'GET /status', 'GET /overview', 'GET /local', 'GET /windows', 'GET /archive-room', 'GET /playback', 'GET /resources', 'GET /incident-file/:id',
        'POST /check-now', 'GET /policy-change', 'POST /policy-change/:id/undo', 'POST /policy-change/:id/keep',
        'POST /guide/:id/checks', 'POST /guide/:id/answer', 'POST /guide/:id/recheck'
    ]);
    // the two System Admin routes start with requireAdmin, which checks the sign-in and the role in one step
    for (const route of routes) assert.ok([auth.requireAuth, auth.requireAdmin].includes(route.first), `${route.line}: a sign-in check runs first`);
    assert.equal(router.stack.filter((layer) => !layer.route).length, 0, 'no middleware sits in front of the routes');
    const local = router.stack.find((layer) => layer.route && layer.route.path === '/local').route;
    assert.equal(local.stack[0].handle, auth.requireAuth, 'the same sign-in check as /status and /overview');
    assert.equal(local.stack.length, 2, 'the sign-in check and the handler, nothing else');
});
// <Jun Kai end>
