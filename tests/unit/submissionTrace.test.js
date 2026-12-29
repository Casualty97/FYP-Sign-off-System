// Owner: Role 3, Jun Kai.
// Unit tests for the live twin's recorder (backend/features/trace/submissionTrace.js and traceStore.js): the steps of a
// feedback submission, the outcome kept for each kind of reply, a tablet that leaves before its reply, the thank you
// email that ends after the reply, the SIGNOFF_TRACE switch and a trace store that fails. The submissions go through a
// copy of the submit route's shape with the real line of saves, rate limit, save gate and transaction code. MySQL is a
// stand in. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const express = require('express');

const traceContext = require('../../backend/core/traceContext');

// The stand in MySQL answers every callback later, from a timer started here, inside a decoy trace, the way a pooled
// connection calls back in the context of another request: code that looks for the trace inside a callback (instead of
// at its start) adds its steps to the decoy.
const decoy = { steps: [], mark(step) { this.steps.push(step); } };
const later = [];
const pump = setInterval(() => { while (later.length) later.shift()(); }, 2);
test.after(() => clearInterval(pump));
const answer = (callback) => later.push(() => traceContext.runWith(decoy, callback));
let nextFeedbackId = 41;
const asked = [];
let found = []; // the rows of a side pool's question
const connection = () => ({
    query(sql, params, callback) { answer(() => callback(null, { insertId: nextFeedbackId++, affectedRows: 1 })); },
    beginTransaction(callback) { answer(() => callback(null)); },
    commit(callback) { answer(() => callback(null)); },
    rollback(callback) { answer(() => callback()); },
    release() {}, stream: { bytesRead: 0, destroy() {} }
});
let poolsMade = 0;
let loaded = false;
function standInPool() {
    const main = poolsMade++ === 0;
    return {
        on() {},
        // the main pool ignores the connection check that db.js makes as it loads
        getConnection(callback) { if (main && !loaded) return; answer(() => callback(null, connection())); },
        promise: () => ({ query: async (sql, params) => { asked.push({ sql: sql.replace(/\s+/g, ' ').trim(), params }); return [found]; } })
    };
}
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'mysql2' ? { createPool: standInPool } : load.call(this, request, ...rest); };
const db = require('../../backend/core/db');
Module._load = load;
loaded = true;

const { enqueueFeedbackSubmission } = require('../../backend/features/feedback/submissionQueue');
const requestLimit = require('../../backend/core/requestLimit');
const { createGate } = require('../../backend/features/archive/saveGate');
const traceStore = require('../../backend/features/trace/traceStore');
const { createTracer, outcomeFor } = require('../../backend/features/trace/submissionTrace');

const settle = () => new Promise((resolve) => setImmediate(resolve));
async function waitFor(check, ms = 3000) {
    const until = Date.now() + ms;
    while (!check()) {
        if (Date.now() > until) throw new Error('timed out');
        await new Promise((resolve) => setTimeout(resolve, 5));
    }
}
function deferred() {
    let resolve;
    const promise = new Promise((done) => { resolve = done; });
    return { promise, resolve };
}
function rowsStore() {
    const store = { rows: [], emails: [], cleanUps: 0 };
    store.addTrace = async (row) => { store.rows.push(row); };
    store.setEmail = async (key, email) => { store.emails.push({ key, email }); };
    store.lates = [];
    store.savedLate = async (row) => { store.lates.push(row); };
    store.cleanUp = async () => { store.cleanUps++; };
    return store;
}
function clockTracer(store) {
    const clock = { t: 1000 };
    return { clock, tracer: createTracer(store, { now: () => clock.t, tracingOn: () => true }) };
}
// a save gate whose store lets every save through; beforeAdd can hold the line
const openGate = (beforeAdd = async () => {}) => createGate({
    add: async () => { await beforeAdd(); return 1; },
    renew: async () => {},
    remove: async () => {},
    active: async () => false
});
const post = (url, body, signal) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal });

// The shape of the submit route (backend/features/feedback/routes.js): rate limit, line of saves, gate, daily limit
// check, save transaction, reply. bad, limited and fail in the body pick the other replies.
function startApp(tracer, gate, { arrived = () => {}, saved = () => {} } = {}) {
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => { arrived(req, res); next(); });
    app.use('/api/feedback', tracer.watchSubmissions('main'));
    app.post('/api/feedback/submit-feedback', requestLimit.kioskForms, async (req, res) => {
        try {
            if (req.body.bad) return res.status(400).json({ success: false });
            const { limited, result } = await enqueueFeedbackSubmission(async () => {
                const saveDone = await gate.enterSave();
                try {
                    if (req.body.limited) return { limited: true };
                    const result = await new Promise((resolve, reject) => {
                        db.withTransaction((tx, finish) => tx.run('stand in', [], function (error) {
                            if (error || req.body.fail) return finish(error || new Error('stand in failure'));
                            finish(null, { feedbackId: this.lastID });
                        }), (error, done) => (error ? reject(error) : resolve(done)));
                    });
                    return { result };
                } finally {
                    saveDone();
                }
            });
            saved(result);
            if (limited) return res.status(429).json({ success: false });
            return res.json({ success: true, feedbackId: result.feedbackId });
        } catch (error) {
            return res.status(500).json({ success: false });
        }
    });
    return new Promise((resolve) => {
        const server = app.listen(0, '127.0.0.1', () => resolve({
            url: `http://127.0.0.1:${server.address().port}/api/feedback/submit-feedback`,
            close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); })
        }));
    });
}

test('the outcome kept for each kind of reply, and no row for a submission turned away before the line', () => {
    assert.equal(outcomeFor(200, false, true), 'saved');
    assert.equal(outcomeFor(429, false, true), 'daily_limit');
    assert.equal(outcomeFor(500, false, true), 'error');
    assert.equal(outcomeFor(500, false, false), 'error');
    assert.equal(outcomeFor(429, false, false), null, 'too many requests: stopped before the line');
    assert.equal(outcomeFor(400, false, false), null, 'a bad form');
    assert.equal(outcomeFor(200, true, true), 'client_gone');
    assert.equal(outcomeFor(null, true, true), 'client_gone', 'the tablet left and the save never ended');
    assert.equal(outcomeFor(null, true, false), 'client_gone', 'the tablet left while its submission waited in the line');
    assert.equal(outcomeFor(429, true, true), 'daily_limit', 'the limit stopped it, although the tablet had left');
    assert.equal(outcomeFor(429, true, false), null);
    assert.equal(outcomeFor(400, true, false), null);
});

test('the route gives the tries of one visitor the same number (visitNumbers.js)', async (t) => {
    const store = rowsStore(), app = await startApp(createTracer(store, { tracingOn: () => true }), openGate());
    t.after(app.close);
    const send = (name, more) => post(app.url, { ...more, userData: { name, email: `${name}@example.com` } });
    for (const [name, more] of [['ann', { fail: true }], ['ben', { fail: true }], ['ann', {}], ['ann', { fail: true }]]) { await (await send(name, more)).text(); await settle(); }
    await waitFor(() => store.rows.length === 4);
    assert.deepEqual(store.rows.map((row) => [row.outcome, row.visit && row.visit.split('-')[1]]), [['error', '1'], ['error', '2'], ['saved', '1'], ['error', '3']]);
});

test('each step keeps its first time, only a real feedback id counts, and the row is written once', async () => {
    const store = rowsStore();
    const { clock, tracer } = clockTracer(store);
    const trace = tracer.newTrace('kiosk', 'mobile');
    clock.t = 1012; trace.mark('line_left');
    clock.t = 1500; trace.mark('line_left');
    clock.t = 1020; trace.mark('gate_passed');
    clock.t = 1030;
    trace.mark('committed', { feedbackId: 0 });
    trace.mark('committed', { feedbackId: '7' });
    trace.mark('committed');
    clock.t = 1061; trace.mark('committed', { feedbackId: 7 });
    clock.t = 1065; trace.mark('released');
    clock.t = 1070; trace.mark('replied');
    trace.finish(200, false);
    trace.finish(200, false);
    await settle();
    assert.deepEqual(store.rows, [{
        feedbackId: 7, server: 'kiosk', source: 'mobile', receivedAt: new Date(1000), lineMs: 12, gateMs: 8, saveMs: 45,
        replyMs: 5, committedAt: new Date(1061), outcome: 'saved', waitedBehind: 0, emailState: null, emailMs: null, visit: null
    }]);
});

test('a submission counts only the saves that ended while it waited in the line', async () => {
    const store = rowsStore();
    const { clock, tracer } = clockTracer(store);
    const first = tracer.newTrace('main', 'first');
    clock.t = 1001; const second = tracer.newTrace('main', 'second');
    clock.t = 1002; first.mark('line_left');
    clock.t = 1100; first.mark('released'); second.mark('line_left');
    clock.t = 1200; const third = tracer.newTrace('main', 'third');
    third.mark('line_left');
    for (const trace of [first, second, third]) trace.finish(200, false);
    await settle();
    assert.deepEqual(store.rows.map((row) => [row.source, row.waitedBehind]), [['first', 0], ['second', 1], ['third', 0]]);
});

test('a thank you email that ends before the reply goes into the row itself', async () => {
    const store = rowsStore();
    const { clock, tracer } = clockTracer(store);
    const trace = tracer.newTrace('main', 'mobile');
    for (const step of ['line_left', 'gate_passed']) trace.mark(step);
    trace.mark('committed', { feedbackId: 9 });
    trace.mark('released');
    clock.t = 1100; trace.mark('email_done', { success: true });
    clock.t = 1200; trace.mark('email_start');
    clock.t = 1450; trace.mark('email_done', { success: false });
    clock.t = 1500; trace.mark('email_done', { success: true });
    trace.finish(200, false);
    await settle();
    assert.equal(store.rows[0].emailState, 'failed', 'an end without a start is ignored, and only the first end counts');
    assert.equal(store.rows[0].emailMs, 250);
    assert.deepEqual(store.emails, []);
});

test('an email that was switched off while it waited is none, not a failed one', async () => {
    const store = rowsStore();
    const { clock, tracer } = clockTracer(store);
    const trace = tracer.newTrace('main', 'mobile');
    trace.mark('committed', { feedbackId: 9 });
    clock.t = 1200; trace.mark('email_start');
    clock.t = 1450; trace.mark('email_done', { success: false, none: true });
    trace.finish(200, false);
    await settle();
    assert.deepEqual([store.rows[0].emailState, store.rows[0].emailMs], ['none', null]);
    const ended = async (took, detail) => { const next = tracer.newTrace('main', 'mobile'); for (const step of [['committed', { feedbackId: 10 }], ['email_start']]) next.mark(...step);
        clock.t += took; next.mark('email_done', { success: false, ...detail }); next.finish(200, false); await settle(); const { emailState, emailMs } = store.rows.at(-1); return [emailState, emailMs]; };
    assert.deepEqual([await ended(90, { refused: true }), await ended(90), await ended(0), await ended(-60000)], [['failed', 0], ['failed', 90], ['failed', 1], ['failed', 1]], '0 only when the kiosk held it back itself');
});

test('why an email did not go out stands in the row, or comes with its state after the reply, and never beside one that went out', async () => {
    const store = rowsStore();
    const { tracer } = clockTracer(store);
    const run = async (detail, after) => {
        const trace = tracer.newTrace('main', 'mobile');
        trace.mark('committed', { feedbackId: 9 });
        if (after) trace.finish(200, false);
        trace.mark('email_start');
        trace.mark('email_done', detail);
        if (!after) trace.finish(200, false);
        await settle();
        return after ? store.emails.at(-1).email.why : store.rows.at(-1).emailWhy;
    };
    for (const after of [false, true]) {
        assert.equal(await run({ success: false, why: 'login' }, after), 'login');
        assert.equal(await run({ success: false, none: true, why: 'off' }, after), 'off');
        assert.equal(await run({ success: false }, after), undefined);
        assert.equal(await run({ success: true, why: 'login' }, after), undefined);
    }
});

test('an email that ends after the reply is added once the row is written, and never without a row', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const store = rowsStore();
    const write = deferred();
    store.addTrace = (row) => { store.rows.push(row); return write.promise; };
    const { clock, tracer } = clockTracer(store);
    const trace = tracer.newTrace('main', 'mobile');
    for (const step of ['line_left', 'gate_passed']) trace.mark(step);
    trace.mark('committed', { feedbackId: 9 });
    trace.mark('released');
    trace.finish(200, false);
    clock.t = 1300; trace.mark('email_start');
    clock.t = 1340; trace.mark('email_done', { success: true });
    await settle();
    assert.deepEqual(store.emails, [], 'not before the row is in');
    write.resolve();
    await settle();
    assert.deepEqual(store.emails, [{ key: { feedbackId: 9, receivedAt: new Date(1000) }, email: { state: 'sent', ms: 40 } }]);

    const failing = rowsStore();
    failing.addTrace = async () => { throw Object.assign(new Error('stand in'), { code: 'TEST_ROW_NOT_WRITTEN' }); };
    const lost = clockTracer(failing).tracer.newTrace('main', 'mobile');
    lost.mark('line_left');
    lost.mark('committed', { feedbackId: 10 });
    lost.finish(200, false);
    lost.mark('email_start');
    lost.mark('email_done', { success: true });
    const turnedAway = clockTracer(failing).tracer.newTrace('main', 'mobile');
    turnedAway.finish(400, false);
    turnedAway.mark('email_start');
    turnedAway.mark('email_done', { success: true });
    await settle();
    await settle();
    assert.deepEqual(failing.emails, []);
    assert.ok(warn.mock.calls.some((call) => String(call.arguments[0]).includes('TEST_ROW_NOT_WRITTEN')));
});

test('submissions that overlap each get their own steps and feedback id, whatever context the pool calls back in', async (t) => {
    const SAVES = 5;
    const store = rowsStore();
    const tracer = createTracer(store, { tracingOn: () => true });
    const everyone = deferred();
    let count = 0;
    let first = true;
    const gate = openGate(async () => { if (first) { first = false; await everyone.promise; } });
    // the first save waits until every submission is in, so they all overlap
    const app = await startApp(tracer, gate, { arrived: () => { if (++count === SAVES + 3) setTimeout(everyone.resolve, 20); } });
    t.after(app.close);
    const bodies = Array.from({ length: SAVES }, (_, i) => ({ device: `t${i}` }));
    bodies.push({ device: 'limited', limited: true }, { device: 'fail', fail: true }, { device: 'bad', bad: true });
    const replies = await Promise.all(bodies.map(async (body) => {
        const res = await post(app.url, body);
        return { device: body.device, status: res.status, json: await res.json() };
    }));
    await waitFor(() => store.rows.length === SAVES + 2);
    await settle();
    const rowOf = (device) => store.rows.filter((row) => row.source === device);
    const saved = replies.filter((reply) => reply.device.startsWith('t'));
    assert.equal(new Set(saved.map((reply) => reply.json.feedbackId)).size, SAVES);
    for (const reply of saved) {
        assert.equal(reply.status, 200);
        const rows = rowOf(reply.device);
        assert.equal(rows.length, 1);
        const [row] = rows;
        assert.equal(row.feedbackId, reply.json.feedbackId, `${reply.device} kept its own feedback id`);
        assert.equal(row.outcome, 'saved');
        assert.equal(row.server, 'main');
        assert.ok(row.committedAt instanceof Date);
        for (const gap of ['lineMs', 'gateMs', 'saveMs', 'replyMs']) assert.ok(Number.isInteger(row[gap]) && row[gap] >= 0, `${reply.device} ${gap}`);
    }
    const [limited] = rowOf('limited');
    assert.equal(limited.outcome, 'daily_limit');
    assert.equal(limited.feedbackId, null);
    assert.equal(limited.committedAt, null);
    const [failed] = rowOf('fail');
    assert.equal(replies.find((reply) => reply.device === 'fail').status, 500);
    assert.equal(failed.outcome, 'error');
    assert.equal(failed.feedbackId, null);
    assert.ok(Number.isInteger(failed.saveMs));
    assert.equal(replies.find((reply) => reply.device === 'bad').status, 400);
    assert.deepEqual(rowOf('bad'), [], 'a bad form never reached the line');
    const waited = store.rows.map((row) => row.waitedBehind).sort((a, b) => a - b);
    assert.deepEqual(waited, Array.from({ length: SAVES + 2 }, (_, i) => i), 'each one waited behind the saves before it');
    assert.deepEqual(decoy.steps, [], 'no step went to the context the pool called back in');
});

test('a tablet that leaves while its submission waits: the save still counts when it ends in time', async (t) => {
    const store = rowsStore();
    const tracer = createTracer(store, { tracingOn: () => true, goneWaitMs: 5000 });
    const atGate = deferred();
    const hold = deferred();
    const left = deferred();
    const gate = openGate(async () => { atGate.resolve(); await hold.promise; });
    const app = await startApp(tracer, gate, { arrived: (req, res) => res.on('close', left.resolve) });
    t.after(app.close);
    const controller = new AbortController();
    const reply = post(app.url, { device: 'gone' }, controller.signal).then(() => 'replied', () => 'aborted');
    await atGate.promise;
    controller.abort();
    await left.promise;
    hold.resolve();
    await waitFor(() => store.rows.length === 1);
    assert.equal(await reply, 'aborted');
    const [row] = store.rows;
    assert.equal(row.outcome, 'client_gone');
    assert.ok(Number.isInteger(row.feedbackId) && row.feedbackId > 0, 'the feedback id shows the save went through');
    assert.ok(row.committedAt instanceof Date);
});

test('a tablet that leaves while its submission waits: the row is written after the wait, once', async (t) => {
    const store = rowsStore();
    const tracer = createTracer(store, { tracingOn: () => true, goneWaitMs: 30 });
    const atGate = deferred();
    const hold = deferred();
    const left = deferred();
    const done = deferred();
    const gate = openGate(async () => { atGate.resolve(); await hold.promise; });
    const app = await startApp(tracer, gate, { arrived: (req, res) => res.on('close', left.resolve), saved: done.resolve });
    t.after(app.close);
    const controller = new AbortController();
    post(app.url, { device: 'gone' }, controller.signal).catch(() => {});
    await atGate.promise;
    controller.abort();
    await left.promise;
    await waitFor(() => store.rows.length === 1);
    const row = { ...store.rows[0] };
    assert.equal(row.outcome, 'client_gone');
    assert.equal(row.feedbackId, null, 'not saved yet when the wait ran out');
    hold.resolve();
    await done.promise;
    await settle();
    assert.equal(store.rows.length, 1, 'the save that ended later wrote nothing more');
    assert.deepEqual(store.rows[0], row);
});

test('a save that ends after the wait for a tablet that left is put right as saved late, once', async (t) => {
    const store = rowsStore();
    const tracer = createTracer(store, { tracingOn: () => true, goneWaitMs: 30 });
    const atGate = deferred();
    const hold = deferred();
    const left = deferred();
    const done = deferred();
    const gate = openGate(async () => { atGate.resolve(); await hold.promise; });
    const app = await startApp(tracer, gate, { arrived: (req, res) => res.on('close', left.resolve), saved: done.resolve });
    t.after(app.close);
    const controller = new AbortController();
    post(app.url, { device: 'gone' }, controller.signal).catch(() => {});
    await atGate.promise;
    controller.abort();
    await left.promise;
    await waitFor(() => store.rows.length === 1);
    assert.equal(store.lates.length, 0, 'nothing to put right before the save ends');
    hold.resolve();
    await done.promise;
    await waitFor(() => store.lates.length === 1);
    await settle();
    const [first] = store.rows;
    const [late] = store.lates;
    assert.equal(store.lates.length, 1);
    assert.equal(late.outcome, 'saved_late');
    assert.ok(Number.isInteger(late.feedbackId) && late.feedbackId > 0, 'the late save keeps its feedback id');
    assert.ok(late.committedAt instanceof Date);
    assert.equal(late.server, first.server);
    assert.deepEqual(late.receivedAt, first.receivedAt, 'the same submission as the row written after the wait');
});

test('a trace store that throws or rejects never reaches the submission', async (t) => {
    const warn = t.mock.method(console, 'warn', () => {});
    const loose = [];
    const onLoose = (error) => loose.push(error);
    process.on('unhandledRejection', onLoose);
    t.after(() => process.off('unhandledRejection', onLoose));
    const failures = {
        TEST_STORE_THROWS: (code) => () => { throw Object.assign(new Error('stand in'), { code }); },
        TEST_STORE_REJECTS: (code) => () => Promise.reject(Object.assign(new Error('stand in'), { code }))
    };
    for (const [code, make] of Object.entries(failures)) {
        const tracer = createTracer({ addTrace: make(code), setEmail: async () => {}, cleanUp: async () => {} }, { tracingOn: () => true });
        const app = await startApp(tracer, openGate());
        try {
            const res = await post(app.url, { device: 'store' });
            assert.equal(res.status, 200, code);
            assert.equal((await res.json()).success, true, code);
            await waitFor(() => warn.mock.calls.some((call) => String(call.arguments[0]).includes(code)));
        } finally {
            await app.close();
        }
    }
    await settle();
    await settle();
    assert.deepEqual(loose, [], 'no promise was left to fail on its own');
    for (const outcome of await Promise.all([traceStore.safely(() => 1), traceStore.safely(async () => {}), traceStore.safely(failures.TEST_STORE_THROWS('TEST_SAFE_THROWS')), traceStore.safely(failures.TEST_STORE_REJECTS('TEST_SAFE_REJECTS'))]).then((results) => results.entries())) {
        assert.equal(outcome[1], outcome[0] < 2, `safely result ${outcome[0]}`);
    }
});

test('SIGNOFF_TRACE=off records nothing and leaves no trace for the save code to find', async (t) => {
    const before = process.env.SIGNOFF_TRACE;
    t.after(() => { if (before === undefined) delete process.env.SIGNOFF_TRACE; else process.env.SIGNOFF_TRACE = before; });
    for (const value of ['off', 'OFF', ' false ', '0', 'no']) {
        process.env.SIGNOFF_TRACE = value;
        assert.equal(traceStore.tracingOn(), false, value);
    }
    for (const value of ['', 'on', 'yes']) {
        process.env.SIGNOFF_TRACE = value;
        assert.equal(traceStore.tracingOn(), true, value);
    }
    delete process.env.SIGNOFF_TRACE;
    assert.equal(traceStore.tracingOn(), true, 'on when not set');

    const store = rowsStore();
    const tracer = createTracer(store);
    const found = [];
    const app = await startApp(tracer, openGate(async () => { found.push(traceContext.current()); }));
    t.after(app.close);
    process.env.SIGNOFF_TRACE = 'off';
    assert.equal((await post(app.url, { device: 'off' })).status, 200);
    await settle();
    assert.equal(store.rows.length, 0);
    assert.equal(found[0], null);
    process.env.SIGNOFF_TRACE = '';
    assert.equal((await post(app.url, { device: 'on' })).status, 200);
    await waitFor(() => store.rows.length === 1);
    assert.notEqual(found[1], null, 'the same server records again once it is switched back on');
});

test('old rows are deleted a minute after the start and then every 6 hours, even with recording off', (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    const before = process.env.SIGNOFF_TRACE;
    t.after(() => { if (before === undefined) delete process.env.SIGNOFF_TRACE; else process.env.SIGNOFF_TRACE = before; });
    process.env.SIGNOFF_TRACE = 'off';
    const store = rowsStore();
    const stop = createTracer(store).startCleanup();
    t.mock.timers.tick(59 * 1000);
    assert.equal(store.cleanUps, 0);
    t.mock.timers.tick(1000);
    assert.equal(store.cleanUps, 1);
    t.mock.timers.tick(6 * 60 * 60 * 1000 - 60 * 1000);
    assert.equal(store.cleanUps, 2);
    stop();
    t.mock.timers.tick(12 * 60 * 60 * 1000);
    assert.equal(store.cleanUps, 2);
});

test('a MySQL that is not there a minute after the start: the old rows go a minute after it came, not 6 hours later', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    t.mock.method(console, 'warn', () => {});
    let calls = 0, fault = 'ECONNREFUSED';
    const stop = createTracer({ cleanUp: async () => { calls++; if (fault) throw Object.assign(new Error(fault), { code: fault }); } }).startCleanup();
    const pass = async (ms) => { t.mock.timers.tick(ms); for (let i = 0; i < 10; i++) await Promise.resolve(); };
    await pass(60 * 1000);
    await pass(60 * 1000);
    assert.equal(calls, 2);
    fault = null;
    await pass(60 * 1000);
    await pass(60 * 60 * 1000);
    assert.equal(calls, 3);
    stop();
});

test('each statement gets one value per question mark, and a wall time is checked against when the leaf was made', async () => {
    const made = new Date('2026-12-08T09:00:00.000Z');
    asked.length = 0;
    const { store } = traceStore;
    await store.addTrace({
        feedbackId: 5, server: 'main', source: 'mobile', receivedAt: made, lineMs: 1, gateMs: 2, saveMs: 3, replyMs: 4,
        committedAt: made, outcome: 'saved', waitedBehind: 0, emailState: null, emailMs: null
    });
    await store.setEmail({ feedbackId: 5, receivedAt: made }, { state: 'sent', ms: 40 });
    await store.wallSeen('2d', 5, made);
    await store.wallSeen('3d', 5, undefined);
    await store.wallSeen('2d', 5, new Date('not a date'));
    await store.wallScreen('3d', true);
    await store.wallScreen('2d', false);
    await store.cleanUp();
    assert.equal(asked.length, 8);
    for (const { sql, params } of asked) assert.equal((sql.match(/\?/g) || []).length, (params || []).length, sql);
    assert.deepEqual(asked[0].params, [5, 'main', 'mobile', made, 1, 2, 3, 4, made, 'saved', 0, null, null, null]);
    assert.deepEqual(asked[1].params, ['sent', 40, 5, made]);
    assert.match(asked[2].sql, /wall2d_at >= \? - INTERVAL 2 SECOND/);
    assert.deepEqual(asked[2].params, [5, made]);
    assert.match(asked[3].sql, /wall3d_at >= \? - INTERVAL 2 SECOND/);
    assert.deepEqual(asked[3].params, [5, new Date(0)], 'no created_at: the first wall time is kept');
    assert.deepEqual(asked[4].params, [5, new Date(0)]);
    assert.deepEqual(asked[5].params, ['3d', 1]);
    assert.deepEqual(asked[6].params, ['2d', 0]);
    assert.match(asked[7].sql, /INTERVAL 30 DAY/);
});

test('a second write of a row without an id first looks whether the first one went through after all', async () => {
    const at = new Date('2026-12-08T09:00:00.000Z');
    const row = { feedbackId: null, server: 'main', source: null, receivedAt: at, lineMs: 1, gateMs: 2, saveMs: 3, replyMs: 4,
        committedAt: null, outcome: 'error', waitedBehind: 0, emailState: null, emailMs: null };
    const { store } = traceStore;
    const words = () => asked.splice(0).map(({ sql, params }) => {
        assert.equal((sql.match(/\?/g) || []).length, params.length, sql);
        return sql.slice(0, 6);
    });
    asked.length = 0;
    await store.addTrace(row);
    assert.deepEqual(words(), ['INSERT']);
    await store.addTrace(row, true);
    assert.deepEqual(asked[0].params, ['main', at, 'error', 1]);
    assert.deepEqual(words(), ['SELECT', 'INSERT']);
    await store.addTrace({ ...row, feedbackId: 9, outcome: 'saved' }, true);
    assert.deepEqual(words(), ['INSERT'], 'a row with an id only replaces itself');
    found = [{ 1: 1 }];
    try { await store.addTrace(row, true); } finally { found = []; }
    assert.deepEqual(words(), ['SELECT']);
});

test('a late save writes its row with the id first, then removes the old row that had no id', async () => {
    const made = new Date('2026-12-08T09:00:00.000Z');
    asked.length = 0;
    await traceStore.store.savedLate({
        feedbackId: 6, server: 'kiosk', source: 'mobile', receivedAt: made, lineMs: 1, gateMs: 2, saveMs: 61000, replyMs: null,
        committedAt: made, outcome: 'saved_late', waitedBehind: 0, emailState: null, emailMs: null
    });
    assert.equal(asked.length, 2);
    for (const { sql, params } of asked) assert.equal((sql.match(/\?/g) || []).length, (params || []).length, sql);
    assert.match(asked[0].sql, /^INSERT INTO submission_traces/);
    assert.deepEqual(asked[0].params, [6, 'kiosk', 'mobile', made, 1, 2, 61000, null, made, 'saved_late', 0, null, null, null]);
    assert.match(asked[1].sql, /^DELETE FROM submission_traces WHERE feedback_id IS NULL AND outcome = 'client_gone'/);
    assert.deepEqual(asked[1].params, ['kiosk', made]);
});
// <Jun Kai end>
