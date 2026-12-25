// Owner: Role 3, Jun Kai.
// Unit tests for the presses of the step by step help for a slow database incident (backend/features/maintenance/guide.js)
// and for its three routes. The incident and its events are in the store of the unit tests, the records are read by the
// real guideRecords.js from the small kiosk of guideRecords.test.js, and the rules are the real ones. The database check
// and the clock are stand ins, and every time limit runs on a clock that the test moves. Nothing reaches MySQL.
// Run: npm run test:unit
// <Jun Kai start>
const nodeTest = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// checks.js and the routes load db.js, which connects at once: a stand in keeps this file away from every database
const dbFile = require.resolve('../../backend/core/db');
const none = (sql, params, done) => done(new Error('no database in this test'));
const db = { get: none, all: none, run: none };
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { get: (...q) => db.get(...q), all: (...q) => db.all(...q), run: (...q) => db.run(...q), sidePool: () => ({ query: none }) } };

// how long this process ran before guide.js was loaded, which works out the start of the process once
const UP_AT_LOAD_MS = process.uptime() * 1000;
const { createGuide, REFUSALS, MAX_BYTES, MAX_STEPS, MAX_INCIDENT_STEPS, MAX_READS, PRESS_MS, READ_WAIT_MS, SAVE_WAIT_MS } = require('../../backend/features/maintenance/guide');
const { memoryStore } = require('../../backend/features/aiops/incidents');
const healthRecorder = require('../../backend/features/aiops/healthRecorder');

// The small kiosk of guideRecords.test.js, which is everything above its first test: the tables, the rounds and the
// server readings that the real record reads work on
const head = fs.readFileSync(path.join(__dirname, 'guideRecords.test.js'), 'utf8').split('\r\n').join('\n').split("\ntest('")[0];
const lab = { exports: {} };
new Function('require', 'module', '__dirname', `${head}\nmodule.exports = { kiosk, incident, round, NORMAL, SLOW, series, minutes, at, iso, NOW, OPENED, STARTED, ADMIN, MIN };`)(require, lab, __dirname);
const { kiosk, incident, round, NORMAL, SLOW, series, minutes, at, iso, NOW, OPENED, STARTED, ADMIN, MIN } = lab.exports;
// Node 22.12 has its SQLite behind a flag only, so there these tests show as skipped
const test = process.getBuiltinModule('node:sqlite') ? nodeTest : nodeTest.skip;

const EVIDENCE = { metric: 'database_latency', since: iso(at(14)), value: 1310, baseline: 11, spread: 1, runs: 2 };
const SETTINGS = { healthEverySeconds: 300, clearAfterMinutes: 10, detectors: { services: { sensitivity: 3 } } };
const HOUR = 60 * MIN;
const turn = () => new Promise((resolve) => setImmediate(resolve));
// bounded by the clock and not by a count of turns: 5000 turns are over in 35 ms, and a file read on a busy PC takes longer
const until = async (done) => { for (const end = performance.now() + 10000; performance.now() < end && !done();) await turn(); assert.ok(done(), 'it never got there'); };
const waiting = (promise) => Promise.race([promise.then(() => false), turn().then(() => true)]);
const denied = () => Object.assign(new Error("Access denied for user 'mei.tan'@'localhost'"), { code: 'ER_ACCESS_DENIED_ERROR' });
// what the health check answers: its summary and detail hold the host and an error text, which must never come along
const checked = (ms) => (ms === null
    ? { key: 'database', label: 'MySQL database', status: 'down', summary: 'Not reachable', detail: { error: 'connect ECONNREFUSED 10.0.0.8:3306', hint: 'ask mei.tan' }, latencyMs: null }
    : { key: 'database', label: 'MySQL database', status: ms > 1000 ? 'warn' : 'ok', summary: `MySQL 8.4.0 answered in ${ms} ms`, detail: { database: 'dp_kiosk_db', host: 'db.example.org' }, latencyMs: ms });

// A kiosk at 2:22 pm with one open slow database incident in the store, and a guide over both. more: parts of the kiosk
// (see guideRecords.test.js), and
//   one:    fields of the incident. events: more events of it, [type, time, detail]. given: readers of the guide
//   ms:     what the database check answers, null when it fails. It takes that long, or 5 s when it gives up
//   how:    how the store's get, events and save and the database check behave: they work, 'fail' gives an error,
//           'hang' never answers, a number is after how many ms it answers, a function gives the answer, and a list is
//           used up one by one
//   calls:  how often each was asked, and the checks each record read was for. order: the same as one list
//   saves:  what was handed to the store for each step. readers: what the guide is made of, for a guide without one
async function world({ one, events = [], given, ...more } = {}) {
    const w = { k: kiosk(more), store: memoryStore(), ms: 1240, how: {}, calls: { get: 0, events: 0, save: 0, check: 0, records: [], prepare: 0 }, saves: [], order: [], skew: 0, mysql: { kind: 'unknown' }, learned: {} };
    w.add = async (fields, extra = []) => {
        const id = await w.store.insert(incident({ evidence: EVIDENCE, ...fields }));
        for (const [type, time, detail = null] of [['opened', OPENED], ...extra]) await w.store.addEvent(id, type, detail, iso(time));
        return id;
    };
    w.id = await w.add(one, events);
    const acted = (name, answer) => {
        w.calls[name] += 1;
        w.order.push(name);
        const how = Array.isArray(w.how[name]) ? w.how[name].shift() : w.how[name];
        if (how === 'fail') return Promise.reject(denied());
        if (how === 'hang') return new Promise(() => {});
        if (typeof how === 'function') return Promise.resolve().then(how);
        return typeof how === 'number' ? new Promise((resolve) => { setTimeout(resolve, how); }).then(answer) : Promise.resolve().then(answer);
    };
    const steady = () => 1000 + w.k.now - at(0) + w.skew;
    w.readers = () => ({
        now: () => w.k.now, steady, prepare: () => { w.calls.prepare += 1; }, pid: ADMIN, started: STARTED,
        store: () => ({
            get: (id) => acted('get', () => w.store.get(id)), events: (id) => acted('events', () => w.store.events(id)),
            addEvent: (...step) => { w.saves.push(step); return acted('save', () => w.store.addEvent(...step)); }
        }),
        check: () => acted('check', () => { w.k.now += w.ms === null ? 5000 : w.ms; return w.waits ? { status: 'warn', latencyMs: null } : checked(w.ms); }),
        records: (incidentRow, eventRows, keys, endsAt) => { w.calls.records.push(keys); w.order.push('records'); w.k.steady = steady; return w.k.ask(keys, incidentRow, eventRows, endsAt); },
        busy: () => w.k.busy(), recorder: () => ({ runs: () => w.k.rounds, maxAgeMs: () => 11 * MIN }),
        settings: () => SETTINGS, learned: () => w.learned, mysql: () => w.mysql, ...given
    });
    w.make = (other) => createGuide({ ...w.readers(), ...other });
    w.guide = w.make();
    w.press = (route, body, id = w.id) => w.guide.press(route, id, { opening: OPENED, ...body });
    w.steps = async (id = w.id) => (await w.store.events(id)).filter((e) => e.type === 'guide');
    w.load = async (id = w.id) => w.guide.forIncident(await w.store.get(id), await w.store.events(id));
    return w;
}
// the time limits run on timers that the test moves, together with the clock of the kiosk
function clock(t, w) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    return async (ms) => { w.k.now += ms; t.mock.timers.tick(ms); for (let i = 0; i < 5; i++) await turn(); };
}
// Lets the clock run in steps of 10 ms until the press has its answer, and gives that answer. The readers that work on
// real files are waited for first, so the time that passes is only that of the statements and of the time limits
async function answerOf(pass, w, press) {
    let out = null;
    press.then((answer) => { out = answer; });
    for (let n = 0; !out && n < 3000; n++) {
        for (let i = 0; i < 3; i++) { await turn(); await Promise.allSettled(w.k.work); }
        if (!out) await pass(10);
    }
    return out;
}
// [status, code or saved] of an answer
const said = ({ status, body }) => [status, body.success ? body.saved : body.code];
const outcomes = (checks) => checks.map((c) => `${c.key} ${c.outcome}${c.reason ? ` ${c.reason}` : ''}`);
const saved = (step) => ({ v: 1, opening: OPENED, did: 'answer', asked: null, checks: [], reading: null, result: null, archive: null, waits: null, ...step });
const BACKUP = { key: 'backup', answer: 'no' };
const DISK = { key: 'disk', answer: 'nothing' }; // the first question while the database is slow

test('the first press times the database before it reads a record, and saves one step that the page load shows the same way', async () => {
    const w = await world({ one: { evidence: { ...EVIDENCE, value: 9999 } } });
    const before = (await w.load()).guide;
    assert.deepEqual(Object.keys(before), ['v', 'refused', 'opening', 'closed', 'pressing', 'stepsLeft', 'readingAt', 'waitMs', 'every', 'clearAfter', 'mysql', 'restartStep', 'next', 'summary']);
    assert.deepEqual([before.summary.used, before.next.next, before.stepsLeft, before.summary.asked], [false, 'start', MAX_STEPS, null]);
    const { status, body } = await w.press('checks');
    assert.deepEqual([status, body.success, body.saved], [200, true, 'yes']);
    assert.deepEqual(w.order, ['get', 'events', 'check', 'records', 'save']);
    const [event] = await w.steps();
    assert.deepEqual(Object.keys(event.detail), ['v', 'opening', 'did', 'asked', 'checks', 'reading', 'result', 'archive', 'waits']);
    assert.deepEqual([event.type, event.detail.v, event.detail.opening, event.detail.did, outcomes(event.detail.checks)], ['guide', 1, OPENED, 'start', ['archive clear', 'exports clear', 'servers clear', 'pc clear']]);
    // the figure is the answer of this check, never the worst one of the incident
    assert.deepEqual(event.detail.reading, { ms: 1240, failed: false, line: 500, usual: 11, at: NOW, steady: 1000 + NOW - at(0), pid: ADMIN, started: STARTED, rounds: 'ok' });
    // the step is dated after its reads, so never before its reading
    assert.deepEqual(body.step, { at: NOW + 1240, did: 'start', checks: event.detail.checks, reading: event.detail.reading, result: null, archive: null, waits: null });
    assert.equal(Date.parse(event.at), body.step.at);
    // the store gets the time of the step as a date, which is what the table of the events takes
    assert.deepEqual([w.saves.length, w.saves[0].slice(0, 2), w.saves[0][3] instanceof Date && w.saves[0][3].getTime()], [1, [w.id, 'guide'], body.step.at]);
    const after = await w.load();
    assert.deepEqual(body.guide, after.guide, 'the answer of a press and the page load give the same guide');
    assert.deepEqual(after.guide.summary.steps, [body.step]);
    assert.deepEqual(after.events, (await w.store.events(w.id)).filter((e) => e.type !== 'guide'), 'the saved steps are not sent a second time');
    assert.deepEqual([after.events.length, after.guide.opening, after.guide.closed, after.guide.pressing, after.guide.stepsLeft, after.guide.readingAt], [1, OPENED, false, false, MAX_STEPS - 1, null]);
    assert.deepEqual([after.guide.every, after.guide.clearAfter, after.guide.mysql, after.guide.next.next, after.guide.next.recheck], [300, 10, 'unknown', 'disk', true]);
    // the restart sentence names a service only when it is proven to be the kiosk's
    assert.match(after.guide.restartStep, /ask IT to restart the kiosk's database/);
    w.mysql = { kind: 'service', name: 'RPXKioskMySQL', display: 'Kiosk database' };
    assert.match((await w.load()).guide.restartStep, /right-click \*\*Kiosk database\*\* \(RPXKioskMySQL\)/);
    w.mysql = { kind: 'elsewhere', host: '192.168.1.9' };
    const elsewhere = JSON.stringify((await w.load()).guide);
    assert.ok(elsewhere.includes('"mysql":"elsewhere"') && !elsewhere.includes('192.168'), 'where the database runs, never its address');
});

test('an archive whose end was never saved is not waited for without end, and the last step is offered', async () => {
    const w = await world({ archives: [{ id: 31, started_at: at(12), finished_at: null, status: 'running' }], busy: () => true, live: 31 });
    const first = (await w.press('checks')).body.guide;
    assert.deepEqual([first.next.next, first.summary.leads.map((c) => c.runs[0].ended)], ['wait-archive', ['running']]);
    // the archive is done, but the database did not take the end of its row
    Object.assign(w.k, { busy: () => false, live: null, now: at(26) });
    const again = (await w.press('recheck')).body.guide;
    assert.deepEqual([again.next.next, again.next.again, again.next.leftOut], ['disk', [], []]);
    assert.deepEqual(again.summary.leads.map((c) => c.runs), [[{ start: at(12), end: null, ended: 'not-recorded', order: 'unclear' }]], 'a known start is enough for a lead');
    for (const answer of [DISK, BACKUP]) { w.k.now += 3000; assert.deepEqual(said(await w.press('answer', answer)), [200, 'yes']); }
    assert.equal((await w.load()).guide.next.next, 'restart');
});

test('an answer is final, is taken only for the step on offer, and reads nothing', async () => {
    const w = await world();
    await w.press('checks');
    const asked = JSON.stringify(w.calls);
    // "I could not check" is an answer too
    w.k.now += 3000;
    assert.deepEqual(said(await w.press('answer', { key: 'disk', answer: 'not-checked' })), [200, 'yes']);
    assert.deepEqual(said(await w.press('answer', { key: 'disk', answer: 'mysql' })), [409, 'answered']);
    w.k.now += 3000;
    const next = await w.press('answer', BACKUP);
    assert.deepEqual([said(next), next.body.step], [[200, 'yes'], { at: NOW + 7240, did: 'answer', checks: [{ key: 'backup', outcome: 'clear', reason: null, answer: 'no' }], reading: null, result: null, archive: null, waits: null }]);
    assert.deepEqual((await w.steps())[2].detail, saved({ checks: next.body.step.checks }));
    const again = await w.press('answer', { key: 'backup', answer: 'yes' });
    assert.deepEqual([said(again), again.body.guide.summary.clear.at(-1).answer, again.body.guide.next.next], [[409, 'answered'], 'no', 'restart']);
    w.k.now += 3000;
    const last = await w.press('answer', { key: 'restart', answer: 'not-done' });
    assert.deepEqual([said(last), last.body.guide.next.next, last.body.guide.summary.steps.map((s) => s.did)], [[200, 'yes'], 'to-it', ['start', 'answer', 'answer', 'answer']]);
    assert.deepEqual(said(await w.press('answer', { key: 'restart', answer: 'done' })), [409, 'answered']);
    assert.equal(JSON.stringify({ ...w.calls, get: 0, events: 0, save: 0 }), JSON.stringify({ ...JSON.parse(asked), get: 0, events: 0, save: 0 }), 'no reading and no record read for an answer');
    // each step is found again by its time and what it did
    assert.deepEqual((await w.steps()).map((e) => Date.parse(e.at)), [1240, 4240, 7240, 10240].map((ms) => NOW + ms));
    assert.deepEqual(last.body.guide.summary.steps.map((s) => s.at), [1240, 4240, 7240, 10240].map((ms) => NOW + ms));
});

test('the restart is answered an hour later, when the database is quick again, and not before it was offered', async () => {
    const w = await world();
    const [done, answer] = [{ key: 'restart', answer: 'done' }, async (body) => { w.k.now += 3000; return said(await w.press('answer', body)); }];
    await w.press('checks');
    assert.deepEqual([await answer(done), await answer(DISK), await answer(done), await answer(BACKUP)], [[409, 'not-offered'], [200, 'yes'], [409, 'not-offered'], [200, 'yes']]);
    // the page stayed open: its newest reading is an hour old, and then IT restarts MySQL and it is quick again
    w.k.now += HOUR;
    assert.deepEqual([(await w.load()).guide.next.next, (await w.load()).guide.next.answers], ['check-old', ['restart']]);
    w.ms = 12;
    assert.deepEqual([said(await w.press('recheck')), (await w.load()).guide.next.next], [[200, 'yes'], 'asked-restart']);
    assert.deepEqual([await answer(done), await answer({ key: 'restart', answer: 'not-done' })], [[200, 'yes'], [409, 'answered']]);
    assert.deepEqual([(await w.load()).guide.next.next, (await w.steps()).map((e) => e.detail.did)], [null, ['start', 'answer', 'answer', 'recheck', 'answer']]);
    // the last question before the restart was answered after the closing, so nobody was asked to restart MySQL
    const other = await world();
    await other.press('checks');
    await other.press('answer', DISK);
    await other.store.update(other.id, { status: 'resolved', resolved_at: iso(other.k.now + 1000), resolved_by: 'mei' });
    await other.store.addEvent(other.id, 'resolved', { by: 'mei' }, iso(other.k.now + 1000));
    other.k.now += 2000;
    assert.deepEqual([said(await other.press('answer', BACKUP)), said(await other.press('answer', done)), (await other.load()).guide.next.answers], [[200, 'yes'], [409, 'not-offered'], []]);
});

test('"could not find out" about the backup makes way for a real answer, once', async () => {
    const w = await world();
    const answer = async (key, value) => { w.k.now += 3000; return said(await w.press('answer', { key, answer: value })); };
    await w.press('checks');
    await answer('disk', 'nothing');
    assert.deepEqual([await answer('backup', 'not-found-out'), await answer('backup', 'not-found-out'), (await w.steps()).length], [[200, 'yes'], [409, 'answered'], 3]);
    assert.deepEqual([await answer('backup', 'yes'), await answer('backup', 'no')], [[200, 'yes'], [409, 'answered']]);
    assert.deepEqual((await w.load()).guide.summary.leads.map((c) => [c.key, c.answer]), [['backup', 'yes']]);
});

test('two admins who answer one step at the same moment leave one saved answer', async () => {
    const w = await world();
    await w.press('checks');
    await w.press('answer', DISK);
    const both = await Promise.all([w.press('answer', { key: 'backup', answer: 'yes' }), w.press('answer', BACKUP)]);
    assert.deepEqual(both.map(said), [[200, 'yes'], [409, 'busy']]);
    assert.deepEqual([both[1].body.since, both[1].body.saving, 'guide' in both[1].body], [w.k.now, false, false]);
    const late = await w.press('answer', BACKUP);
    assert.deepEqual([said(late), late.body.guide.summary.leads.map((c) => c.answer), (await w.steps()).length], [[409, 'answered'], ['yes'], 3]);
});

test('ten presses while the database check hangs leave one check out, and after a failed one the next waits a minute', async (t) => {
    const w = await world();
    const pass = clock(t, w);
    const other = await w.add();
    Object.assign(w, { ms: null, how: { check: [4000] } });
    const first = w.press('checks');
    await until(() => w.calls.check === 1);
    // the same incident, whatever the route and however its id is written
    for (const route of ['checks', 'recheck', 'answer']) assert.deepEqual(said(await w.guide.press(route, `0${w.id}`, { opening: OPENED, ...(route === 'answer' ? BACKUP : {}) })), [409, 'busy'], route);
    for (let i = 0; i < 7; i++) {
        const { status, body } = await w.press('checks', {}, other);
        assert.deepEqual([status, body.code, body.retryAt, body.guide.readingAt, body.guide.summary.used], [409, 'wait', null, null, false]);
    }
    assert.deepEqual([w.calls.check, w.calls.records, await w.steps(other)], [1, [], []], 'a press that may not take its reading reads no record and saves nothing');
    await pass(4000);
    const out = await first;
    const failedAt = w.k.now;
    assert.deepEqual([said(out), out.body.step.reading.failed, out.body.step.reading.ms, out.body.guide.next.next], [[200, 'yes'], true, null, 'database-panel']);
    // the wait is the one between a slow health check and its follow up
    assert.equal(healthRecorder.FOLLOW_UP_MS, 60000);
    for (const id of [other, w.id]) {
        const { status, body } = await w.press(id === other ? 'checks' : 'recheck', {}, id);
        assert.deepEqual([status, body.code, body.retryAt, body.guide.readingAt, body.guide.waitMs], [409, 'wait', failedAt + healthRecorder.FOLLOW_UP_MS, failedAt + 60000, 60000]);
    }
    // an answer and a look at the records alone need no reading
    assert.equal((await w.load()).guide.readingAt, failedAt + 60000);
    await pass(59999);
    assert.deepEqual([said(await w.press('checks', {}, other)), (await w.load()).guide.waitMs], [[409, 'wait'], 1]);
    await pass(1);
    w.ms = 1240;
    const { guide } = await w.load();
    assert.deepEqual([said(await w.press('checks', {}, other)), w.calls.check, guide.readingAt, guide.waitMs], [[200, 'yes'], 2, null, null]);
});

test('while the questions of the app wait there is no usable answer, and the next check waits as after a failed one', async () => {
    const w = await world();
    w.waits = true;
    const { body } = await w.press('checks');
    assert.deepEqual([body.step.reading.ms, body.step.reading.failed, body.step.reading.waited, body.guide.next.next], [null, null, true, 'check-unsure']);
    assert.deepEqual([said(await w.press('recheck')), w.calls.check], [[409, 'wait'], 1]);
});

test('a regular check that is quick again after a press is named, and a question that was open can still be answered', async () => {
    const w = await world();
    await w.press('checks');
    const [before, quickAt] = [(await w.load()).guide.next, w.k.now + 60000];
    w.k.rounds.push(round(quickAt, 12));
    w.k.now += 2 * 60000;
    const { next, summary } = (await w.load()).guide;
    assert.deepEqual([before.next, next.next, next.regular, next.answers, summary.leftOut], ['disk', 'check-quick', { at: quickAt, ms: 12 }, [], []]);
    // whether a backup was planned can be asked at any time
    assert.deepEqual([said(await w.press('answer', DISK)), (await w.load()).guide.next.next], [[200, 'yes'], 'backup']);
    assert.deepEqual([said(await w.press('answer', BACKUP)), (await w.load()).guide.next.next], [[200, 'yes'], 'check-quick']);
});

test('a wait that a clock change made longer than a minute is dropped', async () => {
    const w = await world();
    w.ms = null;
    await w.press('checks');
    assert.deepEqual(said(await w.press('recheck')), [409, 'wait']);
    w.k.now -= HOUR;
    assert.deepEqual([(await w.load()).guide.readingAt, said(await w.press('recheck'))], [null, [200, 'yes']]);
});

test('a reading carries the start of this process when no other start is given', async () => {
    const w = await world();
    const readers = w.readers();
    delete readers.started;
    const { body } = await createGuide(readers).press('checks', w.id, { opening: OPENED });
    // the same start at every press: the time now less the time this process has run
    const off = Math.abs(Date.now() - process.uptime() * 1000 - body.step.reading.started);
    assert.ok(off < Math.min(50, UP_AT_LOAD_MS), `${off} ms off, ${UP_AT_LOAD_MS} ms at the load`);
});

test('a step is never dated before its own reading', async () => {
    const w = await world({ given: { check: async () => { w.k.now -= 3000; return checked(1240); } } });
    const { body } = await w.press('checks');
    assert.deepEqual([body.step.reading.at, body.step.at, Date.parse((await w.steps())[0].at)], [NOW, NOW, NOW]);
});

test('a question at the start of a press that hangs is given up after 5 s, and no press piles a second question on it', async (t) => {
    const w = await world();
    const pass = clock(t, w);
    w.how.get = [60000];
    const first = w.press('checks');
    await until(() => w.calls.get === 1);
    assert.deepEqual(said(await w.press('recheck')), [409, 'busy']);
    await pass(READ_WAIT_MS - 1);
    assert.equal(await waiting(first), true);
    await pass(1);
    assert.deepEqual((await first).body, { success: false, code: 'unreadable', error: REFUSALS.unreadable[1] });
    // the question is still out: every press is refused at once and asks nothing
    for (const route of ['checks', 'recheck', 'checks']) assert.deepEqual(said(await w.press(route)), [503, 'unreadable']);
    assert.deepEqual([w.calls.get, w.calls.events, w.calls.check, w.calls.records, await w.steps()], [1, 1, 0, [], []]);
    // its late answer goes to nobody, and the next press reads again
    await pass(60000);
    assert.deepEqual([w.calls.get, w.calls.events, w.calls.check], [1, 1, 0]);
    assert.deepEqual([said(await w.press('checks')), w.calls.get, w.calls.events], [[200, 'yes'], 2, 2]);

    // the saved steps have the same 5 s, and also hold the place of the incident until MySQL has ended their question
    Object.assign(w.how, { get: [1], events: [60000] });
    const second = w.press('recheck');
    await until(() => w.calls.events === 3);
    await pass(READ_WAIT_MS - 1);
    assert.equal(await waiting(second), true);
    await pass(1);
    assert.deepEqual(said(await second), [503, 'unreadable']);
    // so one incident never has more than these two questions out, and one of them alone keeps the other from being asked
    for (const route of ['answer', 'recheck']) assert.deepEqual(said(await w.press(route, route === 'answer' ? BACKUP : {})), [503, 'unreadable']);
    assert.deepEqual([w.calls.get, w.calls.events, w.calls.check, (await w.steps()).length], [3, 3, 1, 1]);
    await pass(60000);
    assert.deepEqual([said(await w.press('recheck')), w.calls.get, w.calls.events, w.calls.check], [[200, 'yes'], 4, 4, 2]);
});

test('one press is over after 15 s, whatever its parts add up to', async (t) => {
    t.mock.method(console, 'debug', () => {});
    const HANG = { visitor_archives: 'hang', audit_logs: 'hang', hardware_samples: 'hang' };
    // how each part behaves: how long the press takes, and what it says. The tables give no answer at all in any of them
    for (const [parts, takes, saved, ms, unread] of [
        [{ get: 4990, events: 10, check: 'hang', save: 'hang' }, PRESS_MS, 'not-sure', null, 4],
        [{ get: 4990, events: 4990, check: 4900, save: 4900 }, 4990 + 4900 + 4900, 'yes', 4900, 3],
        [{ get: 3000, events: 3000, check: 3000, save: 'hang' }, 3000 + 3000 + 3000 + SAVE_WAIT_MS, 'not-sure', 3000, 3],
        // the records have what is left before the time of the save
        [{ get: 4000, events: 4000, check: 4000, save: 4990 }, PRESS_MS - 10, 'yes', 4000, 3],
        [{ get: 10, events: 10, check: 10, save: 10 }, 10 + 10 + 3000 + 10, 'yes', 10, 3]
    ]) {
        const w = await world({ limits: {}, how: { ...HANG, ...(ms === null ? { servers: 'hang' } : {}) }, given: { check: () => new Promise((resolve) => { if (parts.check !== 'hang') setTimeout(resolve, parts.check, checked(parts.check)); }) } });
        const pass = clock(t, w);
        Object.assign(w.how, { get: parts.get, events: parts.events, save: parts.save });
        const from = w.k.now;
        const out = await answerOf(pass, w, w.press('checks'));
        assert.deepEqual([said(out), w.k.now - from, out.body.step.reading.ms, out.body.step.checks.filter((c) => c.reason === 'unreadable').length], [[200, saved], takes, ms, unread], JSON.stringify(parts));
        t.mock.timers.reset();
    }
});

test('the connections of a press are opened when somebody looks at the box of an open incident, and for nothing else', async () => {
    const asked = async (w) => { const before = w.calls.prepare; await w.load(); return w.calls.prepare - before; };
    const w = await world();
    assert.deepEqual([await asked(w), w.order], [1, []], 'and no question goes out');
    // the page can have been open for longer than they are kept: a press that times the database has them made meanwhile
    w.how.check = () => { w.order.push(`prepared ${w.calls.prepare}`); return checked(1240); };
    await w.press('checks');
    assert.deepEqual([w.calls.prepare, w.order], [2, ['get', 'events', 'check', 'prepared 2', 'records', 'save']]);
    await w.press('answer', DISK);
    assert.equal(w.calls.prepare, 2, 'an answer reads no record');
    // no press can follow in any of these
    const closed = await world({ one: { status: 'resolved', resolved_at: iso(at(20)) } });
    await closed.press('checks');
    const others = [closed, await world({ one: { verdict: 'false-alarm' } }), await world({ one: { subject: 'kiosk' } }), await world({ one: { id: 9, fingerprint: 'example:1' } })];
    for (const [i, other] of others.entries()) if ((await other.load()).guide === null || i === 0) assert.equal(other.calls.prepare, 0, String(i));
    for (let i = 0; i < 40; i++) await w.store.addEvent(w.id, 'guide', saved({ did: 'recheck' }), iso(at(23, i)));
    assert.deepEqual([(await w.load()).guide.stepsLeft, w.calls.prepare], [0, 2]);
});

// what a press takes when every statement of the database needs the same time: the two questions at the start together,
// the check, the record reads (all at once, each given up after 3 s, and not asked with less than a second left of the
// first 10) and the save
const pressTime = (route, ms) => (route === 'answer' ? 2 : 3) * ms + (route === 'answer' || (route === 'recheck' && ms < 3000) || 2 * ms > 9000 ? 0 : Math.min(ms, 3000, 10000 - 2 * ms));

test('a database that answers every statement in 500 ms to 4.9 s lets all three presses through, each with one saved step', async (t) => {
    let slowest = 0;
    for (const ms of [500, 750, 1240, 2000, 2990, 3010, 4400, 4900]) {
        const w = await world({ limits: {}, how: { visitor_archives: ms, audit_logs: ms, hardware_samples: ms }, given: { check: () => new Promise((resolve) => { w.calls.check += 1; setTimeout(resolve, ms, checked(ms)); }) } });
        const pass = clock(t, w);
        Object.assign(w.how, { get: ms, events: ms, save: ms });
        for (const [i, route] of ['checks', 'recheck', 'answer'].entries()) {
            const from = w.k.now;
            const out = await answerOf(pass, w, w.press(route, route === 'answer' ? DISK : {}));
            assert.deepEqual([said(out), w.k.now - from, (await w.steps()).length, w.calls.get, w.calls.events, w.calls.save], [[200, 'yes'], pressTime(route, ms), i + 1, i + 1, i + 1, i + 1], `${route} at ${ms} ms`);
            if (route !== 'answer') assert.deepEqual([out.body.step.reading.ms, out.body.step.reading.failed, w.calls.check], [ms, false, i + 1], `${route} at ${ms} ms`);
            slowest = Math.max(slowest, w.k.now - from);
            // the record reads that were given up are left to end before the next press
            await pass(5000);
        }
        t.mock.timers.reset();
    }
    assert.equal(slowest, 14700, 'the page waits 18 s for the answer of a press');
});

test('a database that needs 6 s, 60 s or for ever for a statement is given up after 5 s, with two questions out', async (t) => {
    for (const ms of [6000, 60000, 'hang']) {
        for (const route of ['checks', 'recheck', 'answer']) {
            const w = await world();
            const pass = clock(t, w);
            Object.assign(w.how, { get: ms, events: ms, save: ms, check: ms });
            const from = w.k.now;
            const out = await answerOf(pass, w, w.press(route, route === 'answer' ? BACKUP : {}));
            assert.deepEqual([said(out), w.k.now - from, w.calls.get, w.calls.events, w.calls.check, w.calls.records, w.calls.save], [[503, 'unreadable'], READ_WAIT_MS, 1, 1, 0, [], 0], `${route} at ${ms}`);
            // the late answer starts nothing
            await pass(120000);
            assert.deepEqual([w.calls.get, w.calls.events, w.calls.check, w.calls.save, await w.steps()], [1, 1, 0, 0, []], `${route} at ${ms}`);
            t.mock.timers.reset();
        }
    }
});

test('steps that could not be read are never taken as no steps', async () => {
    const w = await world();
    await w.press('checks');
    for (const how of ['fail', () => null, () => ({ length: 0 }), () => 'none']) {
        w.how.events = [how];
        assert.deepEqual(said(await w.press('checks')), [503, 'unreadable'], String(how));
    }
    w.how.get = ['fail'];
    assert.deepEqual(said(await w.press('answer', BACKUP)), [503, 'unreadable']);
    assert.deepEqual([w.calls.check, w.calls.records.length, (await w.steps()).length], [1, 1, 1], 'nothing was timed, read or saved');
    // the lock is free again, and the step that was there is found
    assert.deepEqual(said(await w.press('checks')), [409, 'nothing-to-check']);
});

test('on a database that hangs, presses for many incidents leave the reads of at most two of them out', async (t) => {
    const w = await world();
    const pass = clock(t, w);
    w.how.get = 'hang';
    const out = Array.from({ length: MAX_READS }, (_, i) => w.guide.press('answer', 500 + i, { opening: OPENED, ...BACKUP }));
    await until(() => w.calls.get === MAX_READS);
    for (const id of [w.id, 900, 901]) assert.deepEqual(said(await w.press('checks', {}, id)), [503, 'unreadable']);
    assert.equal(w.calls.get, MAX_READS);
    await pass(READ_WAIT_MS);
    assert.deepEqual((await Promise.all(out)).map(said), Array(MAX_READS).fill([503, 'unreadable']));
});

test('a save that answers after 6 s is told as not certain after 5 s, and the incident stays locked until it is in', async (t) => {
    const w = await world();
    const pass = clock(t, w);
    w.how.save = [6000];
    const first = w.press('checks');
    await until(() => w.calls.save === 1);
    assert.deepEqual((await w.press('recheck')).body, { success: false, code: 'busy', error: REFUSALS.busy[1], since: NOW, saving: false });
    await pass(SAVE_WAIT_MS - 1);
    assert.equal(await waiting(first), true);
    await pass(1);
    const { status, body } = await first;
    assert.deepEqual([status, body.saved, body.step.did, body.step.reading.ms, body.guide.pressing, body.guide.summary.used], [200, 'not-sure', 'start', 1240, true, false]);
    const second = await w.press('checks');
    assert.deepEqual([said(second), second.body.since, second.body.saving, (await w.load()).guide.pressing, w.calls.save], [[409, 'busy'], NOW, true, true, 1]);
    // the page load finds the lock also when the id of the row is a text
    assert.equal(w.guide.forIncident({ ...await w.store.get(w.id), id: String(w.id) }, await w.store.events(w.id)).guide.pressing, true);
    await pass(1000);
    const shown = (await w.load()).guide;
    assert.deepEqual([shown.pressing, shown.summary.steps.map((s) => [s.at, s.did])], [false, [[body.step.at, 'start']]], 'the page finds the step by its time and what it did');
    // the next press reads it first, so nothing is saved twice
    assert.deepEqual([said(await w.press('checks')), (await w.steps()).length], [[409, 'nothing-to-check'], 1]);
});

test('a save that never answers keeps its incident locked and no other', async (t) => {
    const w = await world();
    const pass = clock(t, w);
    const other = await w.add();
    w.how.save = ['hang'];
    const first = w.press('checks');
    await until(() => w.calls.save === 1);
    await pass(SAVE_WAIT_MS);
    assert.deepEqual(said(await first), [200, 'not-sure']);
    await pass(HOUR);
    const late = await w.press('answer', BACKUP);
    assert.deepEqual([said(late), late.body.saving, late.body.since], [[409, 'busy'], true, NOW]);
    assert.deepEqual(said(await w.press('checks', {}, other)), [200, 'yes']);
});

test('a save that fails still gives the results, says so, and leaves the lock free', async (t) => {
    const w = await world();
    const warn = t.mock.method(console, 'warn', () => {});
    for (const how of ['fail', () => { throw denied(); }]) {
        w.how.save = [how];
        const { status, body } = await w.press('checks');
        assert.deepEqual([status, body.saved, body.step.did, outcomes(body.step.checks).length, body.step.reading.ms], [200, 'no', 'start', 4, 1240]);
        assert.deepEqual([body.guide.pressing, body.guide.summary.used, body.guide.stepsLeft, body.guide.next.next], [false, false, MAX_STEPS, 'start']);
    }
    // the message of a database error can hold a login name
    assert.deepEqual(warn.mock.calls.map((call) => call.arguments.join(' ')), Array(2).fill(`[maintenance] guide: a step of incident ${w.id} was not saved: ER_ACCESS_DENIED_ERROR`));
    assert.deepEqual([said(await w.press('checks')), (await w.steps()).length], [[200, 'yes'], 1]);
});

test('a step may have 4,096 bytes, and a larger one is not handed to the store', async (t) => {
    const error = t.mock.method(console, 'error', () => {});
    const padded = (pad) => world({ given: { records: async () => ({ refused: null, opening: OPENED, asked: null, checks: [{ key: 'pc', outcome: 'unknown', reason: 'unreadable', pad, gone: undefined }], serverOnly: { runs: [], unread: false, lines: null } }) } });
    const sizeOf = async (w) => Buffer.byteLength(JSON.stringify((await w.steps())[0].detail));
    const small = await padded('');
    await small.press('checks');
    const room = MAX_BYTES - await sizeOf(small);
    const full = await padded('x'.repeat(room));
    const whole = await full.press('checks');
    assert.deepEqual([said(whole), await sizeOf(full)], [[200, 'yes'], MAX_BYTES]);
    // the answer holds the step as it is read back from the table
    assert.deepEqual(whole.body.step.checks, (await full.steps())[0].detail.checks);
    const over = await padded('x'.repeat(room + 1));
    const { status, body } = await over.press('checks');
    assert.deepEqual([status, body.saved, body.step.checks[0].pad.length, body.guide.summary.used, over.calls.save, await over.steps()], [200, 'too-big', room + 1, false, 0, []]);
    assert.deepEqual(error.mock.calls.map((call) => call.arguments.join(' ')), [`[maintenance] guide: a step of ${MAX_BYTES + 1} bytes (start) was not saved, the limit is ${MAX_BYTES}`]);
});

test('the fullest press that the records can make is saved whole', async (t) => {
    t.mock.method(console, 'debug', () => {});
    const full = (now) => ({
        now, archives: Array.from({ length: 9 }, (_, i) => ({ started_at: at(8, i * 5), finished_at: at(17, i * 5), status: 'done' })),
        audit: Array.from({ length: 30 }, (_, i) => ({ created_at: at(10, i), action: 'DATA_EXPORT_FEEDBACK_NOT_ARCHIVED' })),
        admin: series(ADMIN, at(-60, 10), now).map((l) => (l.at === iso(at(14, 10)) ? { ...l, queued: { main: 3 }, cpu: 99, loopMaxMs: 9000, loopP99Ms: 9000 } : l)),
        wall: series(4300, at(-60, 10), now), samples: minutes(-60, 21, { cpu_percent: '97.4', memory_percent: '93.1' })
    });
    const w = await world({ ...full(at(22)), how: Object.fromEntries(['visitor_archives', 'audit_logs', 'servers', 'hardware_samples', 'lines'].map((name) => [name, 'fail'])) });
    w.ms = 1234;
    const records = ['archive', 'exports', 'servers', 'pc'];
    const unreadable = records.map((key) => `${key} unknown unreadable`);
    const start = await w.press('checks');
    assert.deepEqual([said(start), outcomes(start.body.step.checks), start.body.guide.next.again], [[200, 'yes'], unreadable, records]);
    // a second try that reads nothing either is saved, because the restart waits for it, and a third one is not
    assert.deepEqual([said(await w.press('checks')), said(await w.press('checks')), (await w.steps()).length], [[200, 'yes'], [409, 'nothing-new'], 2]);
    w.k = kiosk({ ...full(at(25)), rounds: [...NORMAL, ...SLOW, round(at(24), 1150)] });
    w.ms = 1500;
    const recheck = await w.press('recheck');
    assert.deepEqual([said(recheck), outcomes(recheck.body.step.checks)], [[200, 'yes'], ['archive lead', 'exports lead', 'servers lead', 'pc lead']]);
    // requests waited for a connection before, and the readings since the step before count none
    assert.deepEqual([recheck.body.step.result.result, recheck.body.step.waits], ['same', { code: 'none-since', from: at(22, 10), to: at(24, 40) }]);
    // the clock of the PC was changed between two readings: no times of day are put in order then
    w.k.now += 30000;
    w.skew = 60000;
    const moved = await w.press('recheck');
    assert.deepEqual([moved.body.step.result.clock, moved.body.step.waits], ['changed', { code: 'not-known', from: null, to: null }]);
    const bytes = (await w.steps()).map((e) => Buffer.byteLength(JSON.stringify(e.detail)));
    assert.ok(bytes.length === 4 && bytes[2] > 1800 && bytes[2] <= MAX_BYTES / 2 + 100, `${bytes} bytes`);
});

test('no more than 40 steps for one opening and 200 for one incident, counting the ones that cannot be read', async () => {
    const steps = (count, more) => Array.from({ length: count }, (_, i) => ['guide', at(16, i), saved(more)]);
    // 39 of this opening, 37 and two of a newer version that cannot be read, and 199 of an older opening
    const cases = [
        [steps(MAX_STEPS - 1), 'retry', 0, {}],
        [[...steps(MAX_STEPS - 3), ...steps(2, { v: 2 })], 'retry', 2, {}],
        [steps(MAX_INCIDENT_STEPS - 1, { opening: OPENED - HOUR }), 'start', 0, { [OPENED - HOUR]: MAX_INCIDENT_STEPS - 1 }]
    ];
    for (const [events, did, unread, others] of cases) {
        const w = await world({ events });
        const before = (await w.load()).guide;
        assert.deepEqual([before.stepsLeft, before.summary.unread, before.summary.others], [1, unread, others]);
        const last = await w.press('checks');
        assert.deepEqual([said(last), last.body.step.did, last.body.guide.stepsLeft], [[200, 'yes'], did, 0]);
        for (const [route, body] of [['checks', {}], ['recheck', {}], ['answer', BACKUP]]) {
            const { status, body: refused } = await w.press(route, body);
            assert.deepEqual([status, refused.code, refused.guide.stepsLeft], [409, 'full', 0], route);
        }
        assert.deepEqual([(await w.steps()).length, w.calls.check, w.calls.records.length], [events.length + 1, did === 'start' ? 1 : 0, 1]);
    }
    // more steps than the limit, as a late save can leave them, are full too
    const over = await world({ events: steps(MAX_STEPS + 1) });
    assert.deepEqual([(await over.load()).guide.stepsLeft, said(await over.press('checks'))], [0, [409, 'full']]);
});

test('a press from a page that shows an older opening is refused with the new state, and nothing is done', async () => {
    const w = await world({ events: [['resolved', at(17), { auto: true }], ['reopened', at(20)]] });
    for (const [route, body] of [['checks', {}], ['recheck', {}], ['answer', BACKUP]]) {
        const { status, body: refused } = await w.press(route, body);
        assert.deepEqual([status, refused.code, refused.error, refused.guide.opening, refused.guide.pressing], [409, 'other-opening', REFUSALS['other-opening'][1], at(20), false], route);
    }
    assert.deepEqual([w.calls.check, w.calls.records, w.calls.save], [0, [], 0]);
    assert.deepEqual(said(await w.press('checks', { opening: at(20) })), [200, 'yes']);
});

test('a test incident, a false alarm, another kind and an opening that cannot be told get no guide, and nothing is read for them', async () => {
    const w = await world();
    const kinds = [[{ fingerprint: 'test:services:slow:database' }, 'test', null], [{ verdict: 'false-alarm', status: 'resolved' }, 'false-alarm', null], [{ kind: 'down' }, 'other-kind', null], [{ subject: 'email' }, 'other-kind', null]];
    for (const [fields, reason, guide] of [...kinds, [{}, 'no-opening', { v: 1, refused: 'no-opening' }]]) {
        const id = await w.add(fields, reason === 'no-opening' ? [['resolved', at(17), { auto: true }]] : []);
        for (const [route, body] of [['checks', {}], ['recheck', {}], ['answer', BACKUP]]) {
            assert.deepEqual((await w.press(route, body, id)).body, { success: false, code: 'no-guide', error: REFUSALS['no-guide'][1], reason, guide }, `${reason} ${route}`);
        }
        assert.deepEqual([(await w.load(id)).guide, await w.steps(id)], [guide, []]);
    }
    assert.deepEqual([w.calls.check, w.calls.records, w.calls.save], [0, [], 0]);
});

test('a request that is not exactly what a button sends is refused before anything is read', async () => {
    const w = await world();
    const opening = OPENED;
    const bodies = {
        checks: [undefined, null, [], 'x', 7, {}, { opening: String(OPENED) }, { opening: OPENED + 0.5 }, { opening: 0 }, { opening: -OPENED }, { opening: 2 ** 53 }, { opening, more: 1 }, { opening, ...BACKUP }],
        answer: [{ opening }, { opening, key: 'backup' }, { opening, answer: 'no' }, { opening, key: 'backup', answer: 'maybe' }, { opening, key: 'archive', answer: 'yes' }, { opening, key: 'disk', answer: 'yes' },
            { opening, key: ['backup'], answer: 'no' }, { opening, key: 'backup', answer: ['no'] }, { opening, key: 'constructor', answer: 'name' }, { ...BACKUP }, { opening, ...BACKUP, note: 'x' }, { opening, 'answer,key': 'no' }]
    };
    for (const [route, list] of [...Object.entries(bodies), ['recheck', bodies.checks], ['other', [{ opening }]]]) {
        for (const body of list) assert.deepEqual((await w.guide.press(route, w.id, body)).body, { success: false, code: 'bad-request', error: REFUSALS['bad-request'][1] }, `${route} ${JSON.stringify(body)}`);
    }
    for (const id of ['abc', '', '0', '-1', '1.5', '1234567890', null, undefined, `${w.id} OR 1=1`]) assert.deepEqual((await w.guide.press('checks', id, { opening })).body, { success: false, code: 'not-found', error: REFUSALS['not-found'][1] }, String(id));
    assert.deepEqual(w.order, []);
    // an id that no incident has is only known once the store was asked
    assert.deepEqual([said(await w.press('checks', {}, 999)), w.order], [[404, 'not-found'], ['get', 'events']]);
});

test('an error inside a press is a 500 without detail, the page load gets "error" instead of a guide, and the lock is free after it', async (t) => {
    const error = t.mock.method(console, 'error', () => {});
    const w = await world({ given: { busy: () => { if (w.broken) throw new Error('boom at mei.tan'); return false; } } });
    w.broken = true;
    assert.deepEqual((await w.press('checks')).body, { success: false, code: 'failed', error: REFUSALS.failed[1] });
    const shown = await w.load();
    assert.deepEqual([shown.guide, shown.events.length], [{ v: 1, refused: 'error' }, 1]);
    assert.equal(error.mock.callCount(), 2);
    w.broken = false;
    assert.deepEqual([said(await w.press('checks')), w.calls.save], [[200, 'yes'], 1]);
});

test('after a restart nothing is locked and nothing waits, the saved steps are read first, and the readings of two processes are not compared', async (t) => {
    const w = await world();
    const pass = clock(t, w);
    await w.press('checks');
    Object.assign(w, { ms: null, how: { save: ['hang'] } });
    const stuck = w.press('recheck');
    await until(() => w.calls.save === 2);
    await pass(SAVE_WAIT_MS);
    assert.deepEqual([said(await stuck), said(await w.press('recheck'))], [[200, 'not-sure'], [409, 'busy']]);
    const restarted = w.make({ started: STARTED + HOUR });
    w.ms = 1100;
    const first = await restarted.press('recheck', w.id, { opening: OPENED });
    assert.deepEqual([said(first), first.body.step.result, first.body.guide.summary.steps.length], [[200, 'yes'], { result: 'unknown', reason: 'restarted', before: 'slow', after: 'slow', clock: 'unknown' }, 2]);
    // two readings of one process have the same start, so they are compared
    await pass(MIN);
    const second = await restarted.press('recheck', w.id, { opening: OPENED });
    assert.deepEqual(second.body.step.result, { result: 'same', reason: null, before: 'slow', after: 'slow', clock: 'ok' });
});

test('a second try of an open incident reads only what gave no answer, takes no reading, and leaves the newest one to compare with', async () => {
    const w = await world({ how: { audit_logs: ['fail'] } });
    assert.deepEqual(said(await w.press('recheck')), [409, 'not-started']);
    const start = await w.press('checks');
    assert.deepEqual([outcomes(start.body.step.checks)[1], start.body.guide.next.again], ['exports unknown unreadable', ['exports']]);
    w.k.now += 20000;
    const retry = await w.press('checks');
    assert.deepEqual([said(retry), outcomes(retry.body.step.checks), w.calls.check, w.calls.records[1]], [[200, 'yes'], ['exports clear'], 1, ['exports']]);
    assert.deepEqual({ ...retry.body.step, checks: [] }, { at: NOW + 21240, did: 'retry', checks: [], reading: null, result: null, archive: null, waits: null });
    assert.equal(retry.body.guide.summary.last.at, NOW, 'the reading of the first press is still the newest');
    w.k.now += 20000;
    const again = await w.press('recheck');
    assert.deepEqual([again.body.step.result, w.calls.check, w.calls.records[2]], [{ result: 'same', reason: null, before: 'slow', after: 'slow', clock: 'ok' }, 2, []]);
    assert.deepEqual(said(await w.press('checks')), [409, 'nothing-to-check']);
});

test('tries that read no record are not saved, 45 times in a row after the second one, and the first one that reads them is', async (t) => {
    t.mock.method(console, 'debug', () => {});
    const w = await world({ samples: minutes(-60, 30), how: { visitor_archives: 'fail', audit_logs: 'fail', hardware_samples: 'fail' } });
    const start = await w.press('checks');
    const unreadable = ['archive unknown unreadable', 'exports unknown unreadable', 'servers clear', 'pc unknown unreadable'];
    assert.deepEqual([said(start), outcomes(start.body.step.checks), start.body.guide.next.again], [[200, 'yes'], unreadable, ['archive', 'exports', 'pc']]);
    // the archive could not be read twice: the restart does not wait for it any longer, so this try is saved
    assert.deepEqual([said(await w.press('checks')), (await w.steps()).length], [[200, 'yes'], 2]);
    for (let i = 0; i < 45; i++) {
        w.k.now += 7000;
        // the last normal round comes from the table from here on, where its time is kept to the second: the time asked
        // about begins 400 ms later, and nothing else is new
        if (i === 20) w.k.rounds = [...NORMAL.slice(0, -1), round(at(9) + 400, 11), ...SLOW];
        const { status, body } = await w.press('checks');
        assert.deepEqual([status, body], [409, { success: false, code: 'nothing-new', error: REFUSALS['nothing-new'][1], guide: (await w.load()).guide }], `try ${i + 1}`);
    }
    assert.deepEqual([(await w.steps()).length, w.calls.save, w.calls.records.length, w.calls.check], [2, 2, 47, 1]);
    const { guide } = await w.load();
    assert.deepEqual([guide.stepsLeft, guide.next.next, guide.next.again, guide.next.recheck, guide.pressing], [MAX_STEPS - 2, 'disk', ['archive', 'exports', 'pc'], true, false]);
    // the records can be read again: that try is saved, and the other steps were never closed
    w.k.how = {};
    const retry = await w.press('checks');
    assert.deepEqual([said(retry), retry.body.step.did, outcomes(retry.body.step.checks), (await w.steps()).length], [[200, 'yes'], 'retry', ['archive clear', 'exports clear', 'pc clear'], 3]);
    assert.deepEqual([said(await w.press('checks')), said(await w.press('answer', DISK)), said(await w.press('recheck'))], [[409, 'nothing-to-check'], [200, 'yes'], [200, 'yes']]);
});

test('a second try is saved as soon as one of its checks came out differently, and only then', async (t) => {
    t.mock.method(console, 'debug', () => {});
    const w = await world({ how: { visitor_archives: Array(3).fill('fail'), audit_logs: Array(4).fill('fail'), hardware_samples: ['fail'] } });
    await w.press('checks');
    const tries = [];
    for (let i = 0; i < 5; i++) {
        w.k.now += 7000;
        const { status, body } = await w.press('checks');
        tries.push([status, status === 200 ? outcomes(body.step.checks).join(', ') : body.code, (await w.steps()).length]);
    }
    assert.deepEqual(tries, [
        [200, 'archive unknown unreadable, exports unknown unreadable, pc clear', 2],
        [409, 'nothing-new', 2],
        [200, 'archive clear, exports unknown unreadable', 3],
        [200, 'exports clear', 4],
        [409, 'nothing-to-check', 4]
    ]);
    assert.deepEqual(w.calls.records.slice(1), [['archive', 'exports', 'pc'], ['archive', 'exports'], ['archive', 'exports'], ['exports']]);
});

test('an archive that is still running is not saved again at each try, but its end is, and so is the one look that could not read it', async (t) => {
    t.mock.method(console, 'debug', () => {});
    const w = await world({ archives: [{ id: 31, started_at: at(12), finished_at: null, status: 'running' }], busy: () => true, live: 31 });
    const start = await w.press('checks');
    assert.deepEqual([outcomes(start.body.step.checks)[0], start.body.step.checks[0].runs.map((run) => run.ended), start.body.guide.next.again], ['archive lead', ['running'], ['archive']]);
    for (let i = 0; i < 3; i++) {
        w.k.now += 30000;
        assert.deepEqual(said(await w.press('checks')), [409, 'nothing-new']);
    }
    // One look cannot read the table. That is new, and so is the second one like it, because the restart waits for no third.
    // The lead stays
    w.k.how.visitor_archives = ['fail', 'fail', 'fail'];
    const failed = await w.press('checks');
    assert.deepEqual([said(failed), outcomes(failed.body.step.checks), failed.body.guide.summary.leads.map((c) => c.key)], [[200, 'yes'], ['archive unknown unreadable'], ['archive']]);
    assert.deepEqual([said(await w.press('checks')), said(await w.press('checks')), (await w.steps()).length], [[200, 'yes'], [409, 'nothing-new'], 3]);
    // the archive has ended. Its outcome is a lead as before and its reason is the same, but its end is new
    w.k = kiosk({ now: at(26), archives: [{ id: 31, started_at: at(12), finished_at: at(25), status: 'done' }], admin: series(ADMIN, at(-60, 10), at(26)), wall: series(4300, at(-60, 10), at(26)) });
    const ended = await w.press('checks');
    const [archive] = ended.body.step.checks;
    assert.deepEqual([said(ended), archive.outcome, archive.reason, archive.runs.map((run) => [run.end, run.ended]), ended.body.guide.next.again], [[200, 'yes'], 'lead', null, [[at(25), 'known']], []]);
    assert.deepEqual([said(await w.press('checks')), (await w.steps()).length], [[409, 'nothing-to-check'], 4]);

    // the same end right after a look that saw it running: outcome and reason are the same in both, and it is saved
    const other = await world({ archives: [{ id: 31, started_at: at(12), finished_at: null, status: 'running' }], busy: () => true, live: 31 });
    await other.press('checks');
    other.k.now += 30000;
    assert.deepEqual(said(await other.press('checks')), [409, 'nothing-new']);
    other.k = kiosk({ now: at(26), archives: [{ id: 31, started_at: at(12), finished_at: at(25), status: 'done' }], admin: series(ADMIN, at(-60, 10), at(26)), wall: series(4300, at(-60, 10), at(26)) });
    const over = await other.press('checks');
    assert.deepEqual([said(over), outcomes(over.body.step.checks), over.body.step.checks[0].runs.map((run) => run.ended), (await other.steps()).length], [[200, 'yes'], ['archive lead'], ['known'], 2]);
});

test('a closed incident is never timed: the newest regular round stands in once, while no reading is saved, and a second look takes none', async () => {
    const closed = { status: 'resolved', last_seen_at: iso(at(16)), resolved_at: iso(at(27)) };
    const rounds = [...NORMAL, ...SLOW.slice(0, 3), round(at(19), 12), round(at(24), 12)];
    const ended = [['resolved', at(27), { auto: true }]];
    const w = await world({ one: closed, events: ended, now: at(28), rounds: [...rounds], admin: series(ADMIN, at(-60, 10), at(28)), wall: series(4300, at(-60, 10), at(28)), how: { audit_logs: ['fail'] } });
    assert.deepEqual(said(await w.press('recheck')), [409, 'closed']);
    const start = await w.press('checks');
    const regular = { ms: 12, failed: false, line: 500, usual: 11, at: at(24), steady: null, pid: null, started: STARTED, rounds: 'ok' };
    assert.deepEqual([said(start), start.body.step.did, start.body.step.reading, start.body.step.result], [[200, 'yes'], 'start', regular, null]);
    assert.deepEqual([start.body.guide.closed, start.body.guide.next.next, start.body.guide.next.again, start.body.guide.next.recheck, start.body.guide.summary.last.pid], [true, 'backup', ['exports'], false, null]);
    // the slow answers are over, so no step about what happens now is on offer. A planned backup still explains them
    assert.deepEqual([said(await w.press('answer', DISK)), said(await w.press('answer', { key: 'restart', answer: 'done' })), said(await w.press('answer', BACKUP))], [[409, 'not-offered'], [409, 'not-offered'], [200, 'yes']]);
    w.k.now = at(30);
    w.k.rounds.push(round(at(29), 13));
    const retry = await w.press('checks');
    // a reading is saved by now, so no round is taken a second time: the two could not be put in order
    assert.deepEqual([said(retry), retry.body.step.did, retry.body.step.reading, retry.body.step.result, retry.body.step.waits, outcomes(retry.body.step.checks)], [[200, 'yes'], 'retry', null, null, null, ['exports clear']]);
    assert.deepEqual(retry.body.guide.summary.last, regular);
    assert.deepEqual([w.calls.check, w.calls.records, said(await w.press('checks')), said(await w.press('recheck'))], [0, [['archive', 'exports', 'servers', 'pc'], ['exports']], [409, 'nothing-to-check'], [409, 'closed']]);

    // an incident that closed after its first step keeps the reading of that press, and no round is held against it
    const open = await world({ how: { audit_logs: ['fail'] } });
    await open.press('checks');
    await open.store.update(open.id, { status: 'resolved', resolved_at: iso(at(27)) });
    await open.store.addEvent(open.id, 'resolved', { auto: true }, iso(at(27)));
    open.k.now = at(30);
    open.k.rounds.push(round(at(24), 12), round(at(29), 12));
    const later = await open.press('checks');
    assert.deepEqual([later.body.step.did, later.body.step.reading, later.body.step.result, later.body.guide.summary.last.pid, open.calls.check], ['retry', null, null, ADMIN, 1]);

    // a first look that found no round yet takes one at the second try
    const early = await world({ one: { ...closed, last_seen_at: iso(at(26)) }, events: ended, now: at(28), rounds: [...rounds], how: { audit_logs: ['fail'] } });
    assert.equal((await early.press('checks')).body.step.reading, null);
    early.k.now = at(30);
    early.k.rounds.push(round(at(29), 13));
    const second = await early.press('checks');
    assert.deepEqual([second.body.step.did, second.body.step.reading, second.body.step.result], ['retry', { ...regular, ms: 13, at: at(29) }, null]);

    // and that try is saved for its reading alone, also when its checks say what they said before. The next one is not
    const same = await world({ one: { ...closed, last_seen_at: iso(at(26)) }, events: ended, now: at(28), rounds: [...rounds], how: { audit_logs: 'fail' } });
    assert.deepEqual([(await same.press('checks')).body.step.reading, said(await same.press('checks'))], [null, [409, 'nothing-new']]);
    same.k.now = at(30);
    same.k.rounds.push(round(at(29), 13));
    const taken = await same.press('checks');
    assert.deepEqual([said(taken), taken.body.step.did, outcomes(taken.body.step.checks), taken.body.step.reading], [[200, 'yes'], 'retry', ['exports unknown unreadable'], { ...regular, ms: 13, at: at(29) }]);
    assert.deepEqual([said(await same.press('checks')), (await same.steps()).length], [[409, 'nothing-new'], 2]);

    // The round in which the alarm was last seen is not one after it: it has the time of the alarm to the millisecond
    const exact = await world({ one: { ...closed, last_seen_at: iso(at(24)) }, events: ended, now: at(28), rounds: [...rounds] });
    const before = await world({ one: { ...closed, last_seen_at: iso(at(24) - 1) }, events: ended, now: at(28), rounds: [...rounds] });
    assert.deepEqual([(await exact.press('checks')).body.step.reading, (await before.press('checks')).body.step.reading], [null, regular]);

    // no round after the alarm was last seen, a newest round without a database answer, or no such time: no reading
    const quiet = { at: iso(at(27, 30)), results: [{ key: 'kiosk', status: 'ok', latencyMs: 4 }] };
    for (const [fields, more] of [[{ last_seen_at: iso(at(26)) }, []], [{}, [quiet]], [{ last_seen_at: null }, []]]) {
        const other = await world({ one: { ...closed, ...fields }, events: ended, now: at(28), rounds: [...rounds, ...more] });
        const out = await other.press('checks');
        assert.deepEqual([said(out), out.body.step.reading, out.body.step.archive, other.calls.check], [[200, 'yes'], null, null, 0], JSON.stringify(fields));
    }
});

test('a second look at a closed incident says the same about an archive that ended as the first', async () => {
    for (const end of [at(24), at(43)]) {
        const w = await world({
            one: { status: 'resolved', last_seen_at: iso(at(16, 30)), resolved_at: iso(at(27)) }, events: [['resolved', at(27), { auto: true }]], now: at(61),
            rounds: [...NORMAL, ...SLOW.slice(0, 3), ...Array.from({ length: 9 }, (_, i) => round(at(19 + 5 * i), 12))], archives: [{ started_at: at(18, 40), finished_at: end, status: 'done' }],
            admin: series(ADMIN, at(-200, 10), at(61)), wall: series(4300, at(-60, 10), at(61)), samples: minutes(-60, 60), how: { hardware_samples: ['fail', null] }
        });
        // the PC samples could not be read at first, so that check may be asked again
        const first = await w.press('checks');
        assert.deepEqual([first.body.step.did, outcomes(first.body.step.checks)[3], first.body.step.reading.pid, first.body.step.archive.code, first.body.guide.next.again], ['start', 'pc unknown unreadable', null, 'fits-reading', ['pc']]);
        const second = await w.press('checks');
        assert.deepEqual([said(second), second.body.step.did, outcomes(second.body.step.checks), second.body.step.reading, second.body.step.archive], [[200, 'yes'], 'retry', ['pc clear'], null, first.body.step.archive]);
        assert.deepEqual([second.body.guide.summary.archive.code, second.body.guide.summary.last], ['fits-reading', first.body.step.reading]);
    }
});

test('what is said about an archive that ended uses the time asked of this press, never a saved one', async () => {
    const archives = [{ started_at: at(13), finished_at: at(21, 30), status: 'done' }];
    const asked = { firstSlow: null, lastNormal: null, exact: false, over: null, from: at(0), exportsFrom: at(0), to: at(1), archiveTo: at(1), reason: 'unreadable' };
    const w = await world({ archives, events: [['guide', at(21, 50), saved({ did: 'start', asked })]] });
    w.ms = 12;
    const { body } = await w.press('recheck');
    assert.deepEqual([body.step.archive, outcomes(body.step.checks)[0], body.step.reading.ms], [{ code: 'fits', at: NOW }, 'archive lead', 12]);
    // a saved step of this opening that cannot be read may hold a check that says otherwise
    const torn = await world({ archives, events: [['guide', at(21, 50), saved({ did: 'start', asked })], ['guide', at(21, 55), saved({ v: 2 })]] });
    torn.ms = 12;
    assert.deepEqual((await torn.press('recheck')).body.step.archive, { code: 'not-known', at: null });
    // and so may a health round that could not be read
    const cut = await world({ archives, given: { records: async (row, events, keys) => { const got = await cut.k.ask(keys, row, events); return { ...got, serverOnly: { ...got.serverOnly, unread: true } }; } } });
    cut.ms = 12;
    assert.deepEqual((await cut.press('checks')).body.step.archive, { code: 'not-known', at: null });
    // a second try has no reading of its own, and says it from the saved one
    const again = await world({ archives, how: { audit_logs: ['fail'] } });
    again.ms = 12;
    assert.deepEqual((await again.press('checks')).body.step.archive, { code: 'fits', at: NOW });
    again.k.now += 20000;
    const retry = await again.press('checks');
    assert.deepEqual([retry.body.step.did, retry.body.step.reading, retry.body.step.archive], ['retry', null, { code: 'fits', at: NOW }]);
});

test('the alarm line of a reading is the one of today, with the learned steps applied', async () => {
    const { alarmLine } = require('../../backend/features/maintenance/guideRules');
    const evidence = { ...EVIDENCE, baseline: 400, spread: 100 };
    const lines = [];
    // one false alarm too many made the alarm one step less sensitive
    for (const learned of [{}, { services: { offset: -1 } }]) {
        const w = await world({ one: { evidence } });
        w.learned = learned;
        lines.push((await w.press('checks')).body.step.reading.line);
    }
    assert.deepEqual(lines, [alarmLine(evidence, 3), alarmLine(evidence, 2)]);
    assert.notEqual(lines[0], lines[1]);
});

test('no name, address, file or host from a record or from the database check is saved, answered or shown', async () => {
    const w = await world({
        rounds: SLOW, table: [...NORMAL, ...SLOW], audit: [{ created_at: at(12), action: 'DOWNLOAD_EXCEL', admin_username: 'mei.tan', ip_address: '10.0.0.8', target_type: 'mei@example.org' }],
        archives: [{ started_at: at(12), finished_at: at(13), status: 'done', started_by: 'mei.tan', folder: 'D:/Archive', file_name: 'visitors.zip' }]
    });
    const out = [await w.press('checks'), await w.press('answer', { key: 'disk', answer: 'mysql' })];
    Object.assign(w, { ms: null });
    out.push(await w.press('recheck'));
    w.k.now += 61000;
    w.ms = 700;
    out.push(await w.press('recheck'));
    assert.deepEqual(out.map(said), Array(4).fill([200, 'yes']));
    assert.deepEqual(outcomes(out[0].body.step.checks).slice(0, 2), ['archive lead', 'exports lead']);
    const text = JSON.stringify([out, await w.steps(), await w.load()]);
    for (const word of ['mei', 'example.org', '10.0.0.8', 'Archive', 'zip', '8.4.0', 'dp_kiosk_db', 'ECONNREFUSED', 'Not reachable', 'answered in']) assert.equal(text.includes(word), false, word);
    // of the check only the status and the time go on
    assert.deepEqual(out.slice(2).map((o) => [o.body.step.reading.ms, o.body.step.reading.failed]), [[null, true], [700, false]]);
    assert.deepEqual(Object.keys(out[3].body.step.reading), ['ms', 'failed', 'line', 'usual', 'at', 'steady', 'pid', 'started', 'rounds']);
});

test('a check that gives no real answer is a reading that says so, and the next one waits too', async (t) => {
    t.mock.method(console, 'debug', () => {});
    for (const check of [async () => { throw new Error('boom'); }, async () => ({ status: 'off', latencyMs: 3 })]) {
        const w = await world({ given: { check } });
        const { status, body } = await w.press('checks');
        assert.deepEqual([status, body.saved, body.step.reading.ms, body.step.reading.failed, body.guide.readingAt], [200, 'yes', null, null, NOW + 60000]);
        assert.deepEqual(said(await w.press('recheck')), [409, 'wait']);
    }
});

test('the steps of the guide reach no prompt of the advisor and no "What changed" list', () => {
    const advisor = require('../../backend/features/aiops/advisor');
    const { changesOf } = require('../../backend/features/maintenance/incidentFile');
    const events = [{ id: 1, type: 'opened', at: iso(OPENED), detail: null }, ...Array.from({ length: 12 }, (_, i) => ({ id: 2 + i, type: 'guide', at: iso(at(16, i)), detail: saved({ did: 'recheck', checks: [{ key: 'backup', answer: 'yes' }] }) }))];
    const prompt = advisor.buildPrompt(incident({ evidence: EVIDENCE }), events, []);
    assert.deepEqual(JSON.parse(prompt.user).timeline, [{ at: iso(OPENED), type: 'opened' }]);
    assert.equal(`${prompt.system}${prompt.user}`.includes('guide'), false);
    // a press is no change of the kiosk, the same as a look at a page
    const rows = ['AIOPS_INCIDENT_GUIDE_CHECKS', 'AIOPS_INCIDENT_GUIDE_ANSWER', 'AIOPS_INCIDENT_GUIDE_RECHECK', 'AIOPS_INCIDENT_ACKNOWLEDGE'].map((action, i) => ({ created_at: iso(at(5, i)), action, admin_username: 'mei.tan' }));
    assert.deepEqual(changesOf(rows, [], at(-15), at(15)).map((row) => row.text), ['An incident was acknowledged by mei.tan']);
});

test('the page load gets the guide and the other events as they are, and null events stay null', async (t) => {
    const error = t.mock.method(console, 'error', () => {});
    const w = await world({ events: [['acknowledged', at(16), { by: 'mei.tan' }], ['advice', at(16, 30), { summary: 'x' }], ['seen', at(19), { occurrences: 2, value: 1200 }]] });
    await w.press('checks');
    w.k.now += 5000;
    await w.press('answer', DISK);
    const all = await w.store.events(w.id);
    const out = await w.load();
    assert.deepEqual([all.map((e) => e.type), out.events, out.guide.summary.steps.map((s) => s.did)], [['opened', 'acknowledged', 'advice', 'seen', 'guide', 'guide'], all.slice(0, 4), ['start', 'answer']]);
    assert.equal(all.length, 6, 'the list that was handed in is left as it was');
    const row = await w.store.get(w.id);
    // events that could not be read are never an empty list: the page must not take them as "no steps"
    for (const unread of [null, undefined, 'none']) assert.deepEqual(w.guide.forIncident(row, unread), { guide: { v: 1, refused: 'error' }, events: unread });
    assert.equal(error.mock.callCount(), 3);
    assert.deepEqual(w.guide.forIncident(row, [null, ...all]).events, [null, ...all.slice(0, 4)]);
});

test('no sentence of a refusal says what caused the slowdown or that it is over', () => {
    const codes = ['bad-request', 'not-found', 'busy', 'unreadable', 'no-guide', 'other-opening', 'full', 'nothing-to-check', 'answered', 'not-offered', 'closed', 'not-started', 'wait', 'nothing-new', 'failed'];
    assert.deepEqual(Object.keys(REFUSALS), codes);
    assert.deepEqual(codes.map((code) => REFUSALS[code][0]), [400, 404, 409, 503, 409, 409, 409, 409, 409, 409, 409, 409, 409, 409, 500]);
    for (const [, sentence] of Object.values(REFUSALS)) assert.doesNotMatch(sentence, /caused by|fixed|solved|back to normal/i);
    assert.deepEqual([PRESS_MS, READ_WAIT_MS, SAVE_WAIT_MS, MAX_BYTES, MAX_STEPS, MAX_INCIDENT_STEPS, MAX_READS], [15000, 5000, 5000, 4096, 40, 200, 2]);
});

// The real checkDatabase() of health/checks.js over a stand in database: what the guide reads of its answer
test('the health check gives the status and the time that a reading is made of, and gives up by itself after 5 s', async (t) => {
    const keyCheck = require('../../backend/core/keyCheck');
    const checks = require('../../backend/features/health/checks');
    const { readingOf } = require('../../backend/features/maintenance/guideRules');
    const facts = { evidence: EVIDENCE, sensitivity: 3, runs: [...NORMAL, ...SLOW], everySeconds: 300, maxAgeMs: 11 * MIN, at: NOW, steady: 5000, pid: ADMIN, started: STARTED };
    let tick = 0n;
    let takes = 14;
    t.mock.method(process.hrtime, 'bigint', () => { tick += BigInt(takes) * 1000000n; return tick; });
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => { Object.assign(db, { get: none, all: none }); keyCheck.resetCache(); });
    const sampled = [];
    db.all = (sql, params, done) => { sampled.push(sql); done(null, []); };
    const asked = [];
    const one = async (ms, get, how) => {
        keyCheck.resetCache();
        takes = ms;
        db.get = (sql, params, done) => { asked.push(sql); get(done); };
        const check = checks.checkDatabase(how);
        for (let i = 0; i < 5; i++) await turn();
        t.mock.timers.tick(5000);
        const { status, latencyMs, ...rest } = await check;
        return { check: { status, latencyMs }, rest, reading: readingOf({ check: { status, latencyMs }, ...facts }) };
    };
    const answers = (done) => done(null, { version: '8.4.0', name: 'dp_kiosk_db_citest' });
    const fast = await one(14, answers);
    assert.deepEqual([fast.check, fast.reading.ms, fast.reading.failed, Object.keys(fast.rest)], [{ status: 'ok', latencyMs: 14 }, 14, false, ['key', 'label', 'summary', 'detail']]);
    assert.deepEqual([asked[0], asked.every((sql) => /^SELECT /.test(sql))], ['SELECT VERSION() AS version, DATABASE() AS name', true], 'a guide reading only reads');
    // a health round also takes the sample of stored emails when it is due. The guide asks for the check without it,
    // and gets the same status and time
    assert.deepEqual([sampled.length, /^SELECT email_encrypted FROM users /.test(sampled[0])], [1, true]);
    const bare = await one(14, answers, { keySample: false });
    assert.deepEqual([bare.check, bare.rest.detail.warnings, sampled.length, asked.length], [fast.check, undefined, 1, 2]);
    const slow = await one(1240, answers);
    assert.deepEqual([slow.check, slow.reading.ms, slow.reading.failed], [{ status: 'warn', latencyMs: 1240 }, 1240, false]);
    const refused = await one(3, (done) => done(denied()));
    assert.deepEqual([refused.check, refused.reading.ms, refused.reading.failed], [{ status: 'down', latencyMs: null }, null, true]);
    assert.match(JSON.stringify(refused.rest), /mei\.tan/, 'its detail holds what the database said, so the guide passes none of it on');
    const silent = await one(3, () => {});
    assert.deepEqual([silent.check, silent.reading.failed, silent.rest.detail.error], [{ status: 'down', latencyMs: null }, true, 'MySQL timed out after 5000 ms']);
    // the wait after a reading that failed is the follow up time of the health rounds, and the guide reads these of the recorder
    assert.deepEqual([healthRecorder.FOLLOW_UP_MS, typeof healthRecorder.runs, typeof healthRecorder.maxAgeMs('database')], [60000, 'function', 'number']);
});

test('the reading of a press asks the database one question, and none about a stored email', async (t) => {
    const keyCheck = require('../../backend/core/keyCheck');
    const asked = [];
    db.get = (sql, params, done) => { asked.push(sql); done(null, { version: '8.4.0', name: 'dp_kiosk_db_citest' }); };
    db.all = (sql, params, done) => { asked.push(sql); done(null, []); };
    t.after(() => { Object.assign(db, { get: none, all: none }); keyCheck.resetCache(); });
    // the sample is due, so a health round would take it now
    keyCheck.resetCache();
    const w = await world();
    const readers = w.readers();
    delete readers.check;
    const { body } = await createGuide(readers).press('checks', w.id, { opening: OPENED });
    assert.deepEqual([body.saved, body.step.reading.failed, asked], ['yes', false, ['SELECT VERSION() AS version, DATABASE() AS name']]);
});

test('the incident route sends the guide, and leaves the saved steps out of its events', async (t) => {
    const w = await world({ events: [['acknowledged', at(16), { by: 'mei.tan' }]] });
    await w.press('checks');
    const engine = require('../../backend/features/aiops/engine');
    const kept = { get: engine.store.get, events: engine.store.events };
    Object.assign(engine.store, { get: w.store.get, events: w.store.events });
    t.after(() => Object.assign(engine.store, kept));
    const router = require('../../backend/features/aiops/routes');
    const { route } = router.stack.find((layer) => layer.route && layer.route.path === '/incidents/:id' && layer.route.methods.get);
    const res = { status(code) { this.code = code; return this; }, json(sent) { this.sent = JSON.parse(JSON.stringify(sent)); return this; } };
    await route.stack.at(-1).handle({ params: { id: String(w.id) }, query: {}, session: { user: { username: 'mei.tan', role: 'admin' } } }, res);
    assert.deepEqual([res.code, res.sent.success, res.sent.events.map((e) => e.type), res.sent.guide.opening, res.sent.guide.summary.steps.map((s) => s.did)], [undefined, true, ['opened', 'acknowledged'], OPENED, ['start']]);
    assert.deepEqual(res.sent.guide.summary.steps[0].reading.ms, 1240);
});

test('the entry in the incident list says how the newest regular check was since the last reading of the help, without a statement', async (t) => {
    const w = await world(), other = await w.add({ fingerprint: 'other', subject: 'kiosk' });
    const engine = require('../../backend/features/aiops/engine'), shared = require('../../backend/features/maintenance/guide');
    const kept = { ...engine.store }, asked = [];
    // the real list route over the store of this world, with the guide of this world in it
    Object.assign(engine.store, { list: (...q) => { asked.push('list'); return w.store.list(...q); }, latestEvents: (...q) => { asked.push('latest'); return w.store.latestEvents(...q); }, events: (id) => { asked.push('events'); return w.store.events(id); } });
    t.mock.method(shared, 'inList', (row) => w.guide.inList(row));
    t.after(() => Object.assign(engine.store, kept));
    const { route } = require('../../backend/features/aiops/routes').stack.find((layer) => layer.route && layer.route.path === '/incidents' && layer.route.methods.get);
    const list = async () => {
        const res = { status(code) { this.code = code; return this; }, json(sent) { this.sent = JSON.parse(JSON.stringify(sent)); return this; } };
        await route.stack.at(-1).handle({ params: {}, query: { status: 'all' } }, res);
        const rows = Object.fromEntries(res.sent.incidents.map((row) => [row.id, row]));
        assert.equal('regularCheck' in rows[other], false, 'nothing for another incident');
        if (!('regularCheck' in rows[w.id])) return 'no field';
        assert.equal(rows[w.id].regularCheck.since, readAt);
        return rows[w.id].regularCheck.was;
    };
    let readAt = w.k.now;
    const later = async (ms, min = 1) => { w.k.now += min * MIN; w.k.rounds.push(round(w.k.now, ms)); return list(); };
    await w.load();
    assert.deepEqual([await list(), asked], ['no field', ['list', ...Array(6).fill('latest')]]);
    await w.press('checks');
    const calls = { ...w.calls };
    // back and forth around the alarm line of 500 ms
    assert.deepEqual([await list(), await later(1240), await later(12), await later(499), await later(500), await later(null), await later(12)], [null, 'slow', 'quick', 'quick', 'slow', null, 'quick']);
    assert.deepEqual([w.calls, asked.filter((name) => name === 'events')], [calls, []], 'nothing more is asked');
    // slow once more at a new reading of the help: a check that is quick again after it is news, although it was quick before too
    readAt = w.k.now += MIN;
    await w.press('recheck');
    assert.deepEqual([(await w.load()).guide.next.next, await list(), await later(12), (await w.load()).guide.next.next], ['disk', null, 'quick', 'check-quick']);
    // the regular checks stop
    w.k.now += 11 * MIN;
    const last = await list();
    w.k.now += 1;
    assert.deepEqual([last, await list()], ['quick', null]);
    // the clock is set back, and forward again
    assert.equal(await later(12), 'quick');
    w.k.now -= HOUR;
    assert.deepEqual([await list(), await later(12)], [null, null]);
    w.k.now += 2 * HOUR;
    assert.deepEqual([await list(), await later(12)], [null, 'quick']);
    // a server that has just started has not read the steps yet, and the page that loads the incident brings them back
    w.guide = w.make();
    assert.equal(await list(), 'no field');
    await w.load();
    assert.equal(await list(), 'quick');
    // marked as a false alarm, and closed
    await w.store.update(w.id, { verdict: 'false-alarm' });
    await w.load();
    assert.equal(await list(), 'no field');
    await w.store.update(w.id, { verdict: null });
    await w.load();
    assert.equal(await list(), 'quick');
    // closed, looked at while it is closed, and open again
    const [closed, open] = [{ status: 'resolved', resolved_at: iso(w.k.now) }, { status: 'open', resolved_at: null }];
    await w.store.update(w.id, closed);
    assert.equal(await list(), 'no field');
    await w.load();
    await w.store.update(w.id, open);
    assert.equal(await list(), 'no field');
    // and closed without a look at it
    await w.load();
    assert.equal(await list(), 'quick');
    await w.store.update(w.id, closed);
    await list();
    await w.store.update(w.id, open);
    assert.equal(await list(), 'no field');
});

// The guide as the admin server runs it: only the store and the database are stand ins here, and the clock is the real one
test('without stand ins a press runs the real health check, record reads and settings, and saves its step in the store of the incidents', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(console, 'debug', () => {});
    const engineFile = require.resolve('../../backend/features/aiops/engine');
    const kept = require.cache[engineFile];
    const store = memoryStore();
    require.cache[engineFile] = { id: engineFile, filename: engineFile, loaded: true, exports: { store } };
    t.after(() => { if (kept) require.cache[engineFile] = kept; else delete require.cache[engineFile]; });
    // a server that ran in this copy minutes ago has left its readings, and they would be found
    const readings = require('../../backend/features/aiops/serverReadings')._state, readingsDir = readings.dir;
    readings.dir = require('path').join(require('os').tmpdir(), `no-readings-${process.pid}`);
    t.after(() => { readings.dir = readingsDir; });
    const real = require('../../backend/features/maintenance/guide');
    const opened = Date.now() - 5 * MIN;
    const id = await store.insert(incident({ evidence: { ...EVIDENCE, since: iso(opened - MIN) }, opened_at: iso(opened), last_seen_at: iso(opened + 4 * MIN) }));
    await store.addEvent(id, 'opened', null, iso(opened));
    const { status, body } = await real.press('checks', String(id), { opening: opened });
    // the database of this test refuses every question
    assert.deepEqual([status, body.saved, body.step.did, body.step.checks.map((c) => `${c.key} ${c.outcome}`)], [200, 'yes', 'start', ['archive unknown', 'exports unknown', 'servers unknown', 'pc unknown']]);
    assert.deepEqual([body.step.reading.ms, body.step.reading.failed, body.step.reading.pid, body.step.reading.line], [null, true, process.pid, 500]);
    assert.deepEqual([typeof body.step.reading.started, typeof body.guide.every, typeof body.guide.clearAfter, typeof body.guide.mysql, typeof body.guide.restartStep], ['number', 'number', 'number', 'string', 'string']);
    assert.deepEqual((await store.events(id)).map((e) => e.type), ['opened', 'guide']);
    const next = await real.press('recheck', String(id), { opening: opened });
    assert.deepEqual([next.status, next.body.code, next.body.retryAt], [409, 'wait', body.guide.readingAt]);
});

test('the three routes ask for a signed in admin and no role, limit the two that time the database, and write one audit row for each press that was done', async (t) => {
    const core = (name) => require.resolve(`../../backend/core/${name}`);
    const files = { audit: core('audit'), guide: require.resolve('../../backend/features/maintenance/guide'), routes: require.resolve('../../backend/features/maintenance/routes') };
    const kept = { audit: require.cache[files.audit], guide: require.cache[files.guide] };
    const [audits, presses] = [[], []];
    let answer = null;
    const put = (file, exports) => { require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
    put(files.audit, { logAudit: (...row) => { audits.push(row); } });
    put(files.guide, { press: async (...asked) => { presses.push(asked); return answer; } });
    delete require.cache[files.routes];
    t.after(() => { for (const name of ['audit', 'guide']) { if (kept[name]) require.cache[files[name]] = kept[name]; else delete require.cache[files[name]]; } delete require.cache[files.routes]; });
    const router = require(files.routes);
    const [auth, requestLimit] = [require(core('auth')), require(core('requestLimit'))];
    const routes = router.stack.filter((layer) => layer.route && layer.route.path.startsWith('/guide/')).map((layer) => layer.route);
    assert.deepEqual(routes.map((route) => [route.path, Object.keys(route.methods)]), ['checks', 'answer', 'recheck'].map((name) => [`/guide/:id/${name}`, ['post']]));
    const [checks, answers, recheck] = routes.map((route) => route.stack.map((layer) => layer.handle));
    assert.deepEqual([checks.slice(0, -1), answers.slice(0, -1), recheck.slice(0, -1)], [[auth.requireAuth, requestLimit.manualChecks], [auth.requireAuth], [auth.requireAuth, requestLimit.manualChecks]]);
    // any admin who is signed in, and nobody else
    const staff = { session: { user: { username: 'mei.tan', role: 'admin' } } };
    const seen = [];
    auth.requireAuth(staff, {}, () => seen.push('in'));
    auth.requireAuth({ session: {} }, { status: (code) => ({ json: () => seen.push(code) }) }, () => seen.push('in'));
    assert.deepEqual(seen, ['in', 401]);

    const send = async (handler, body) => {
        const [req, res] = [{ ...staff, params: { id: '7' }, body }, { status(code) { this.code = code; return this; }, json(sent) { this.sent = sent; return this; } }];
        await handler(req, res);
        return { req, answered: [res.code, res.sent] };
    };
    const names = { checks: 'AIOPS_INCIDENT_GUIDE_CHECKS', answer: 'AIOPS_INCIDENT_GUIDE_ANSWER', recheck: 'AIOPS_INCIDENT_GUIDE_RECHECK' };
    for (const [i, name] of Object.keys(names).entries()) {
        const handler = routes[i].stack.at(-1).handle;
        const body = { opening: OPENED };
        // a save that failed is still a press that was done
        for (const how of ['yes', 'no', 'not-sure', 'too-big']) {
            answer = { status: 200, body: { success: true, saved: how } };
            const { req, answered } = await send(handler, body);
            assert.deepEqual([answered, presses.splice(0), audits.length], [[200, answer.body], [[name, '7', body]], 1], `${name} ${how}`);
            const [row] = audits.splice(0);
            assert.deepEqual([row.slice(0, 4), row[4] === req], [[names[name], 'mei.tan', 'incident', 7], true]);
        }
        for (const [code, [status]] of Object.entries(REFUSALS)) {
            answer = { status, body: { success: false, code } };
            assert.deepEqual((await send(handler, body)).answered, [status, answer.body]);
        }
        assert.deepEqual([audits, presses.splice(0).length], [[], Object.keys(REFUSALS).length], 'a refusal is no admin action');
    }
    // the incident file sorts audit rows by their name, and knows these three
    const { auditKind } = require('../../backend/features/maintenance/evidence');
    assert.deepEqual(Object.values(names).map((action) => auditKind(action)), ['other', 'other', 'other']);
});
// <Jun Kai end>
