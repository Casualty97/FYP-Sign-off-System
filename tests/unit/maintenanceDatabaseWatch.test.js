// Owner: Role 3, Jun Kai.
// When the pages hear of a database outage (backend/features/maintenance/databaseWatch.js), and the visitor path check that
// runs then (runner.js). No database, no real waiting.
// <Jun Kai start>
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDatabaseWatch, EVERY_MS, AGAIN_MS, SURE_MS, PAUSE_MS } = require('../../backend/features/maintenance/databaseWatch');
const { createRunner } = require('../../backend/features/maintenance/runner');
const { REUSE_MS } = require('../../backend/features/maintenance/localView');

const DAY = Date.parse('2026-12-29T02:00:00Z');
// A watch on a clock of its own. works(t): whether the database answers a question asked at t; it takes takesMs
function lab({ works, takesMs = 0, delayMs = 0, onDown, onBack } = {}) {
    let clock = 0, due = null;
    const asked = [], told = [];
    const timers = { setTimeout: (fn, ms) => { due = { fn, at: clock + ms }; return due; }, clearTimeout: () => { due = null; } };
    const watch = createDatabaseWatch({
        ask: async () => { const at = clock; asked.push(at); clock += works(at) === true ? 0 : takesMs; const answer = works(at); if (answer === 'throws') throw new Error('no pool'); return { answers: answer, reason: answer === true ? null : takesMs ? 'no-answer-in-time' : 'ECONNREFUSED' }; },
        onDown: () => { told.push(['down', clock]); return onDown && onDown(); }, onBack: () => { told.push(['back', clock]); return onBack && onBack(); },
        now: () => clock, clock: () => DAY + clock, timers
    });
    const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    // everything that is due up to that moment. jump: the PC slept, so the timer fires that much late
    const until = async (to, jump = 0) => { while (due && due.at <= to) { const next = due; due = null; clock = Math.max(clock, next.at) + jump; jump = 0; next.fn(); await settle(); } clock = Math.max(clock, to); };
    watch.start(delayMs);
    return { watch, asked, told, until };
}

test('a database that answers is asked every 10 seconds and starts nothing', async () => {
    const { asked, told, until, watch } = lab({ works: () => true });
    await until(60000);
    assert.deepEqual(asked, [0, 10000, 20000, 30000, 40000, 50000, 60000]);
    assert.deepEqual([told, watch.isDown()], [[], false]);
});

test('an outage is told within 20 seconds, once, and its end within 10', async () => {
    for (const cut of [1, 5000, 9999]) {
        const back = cut + 120000, { told, until, watch } = lab({ works: (t) => t < cut || t >= back });
        await until(cut + 60000);
        assert.equal(told.length, 1);
        assert.equal(watch.isDown(), true);
        assert.ok(told[0][0] === 'down' && told[0][1] - cut >= SURE_MS && told[0][1] - cut <= 20000, `told after ${told[0][1] - cut} ms`);
        await until(back + 60000);
        assert.equal(told.length, 2);
        assert.equal(watch.isDown(), false);
        assert.ok(told[1][0] === 'back' && told[1][1] - back <= 10000, `over after ${told[1][1] - back} ms`);
    }
});

test('a hiccup of up to 6 seconds is no outage, wherever it falls between two questions', async () => {
    for (let cut = 10000; cut < 20000; cut += 500) {
        const { told, until } = lab({ works: (t) => t < cut || t >= cut + SURE_MS });
        await until(90000);
        assert.deepEqual(told, [], `from ${cut}`);
    }
});

test('a database that hangs is told too, and a slow answer to one question is not', async () => {
    const hangs = lab({ works: (t) => t < 10000, takesMs: 1500 });
    await hangs.until(40000);
    assert.equal(hangs.told.length, 1);
    assert.ok(hangs.told[0][1] - 10000 <= 20000);
    const slow = lab({ works: (t) => t < 10000 || t > 10500, takesMs: 20000 });
    await slow.until(90000);
    assert.deepEqual(slow.told, []);
});

test('one good answer in the middle starts the count again, on the way down and on the way back', async () => {
    const bad = new Set([10000, 13500, 27000, 30500]), down = lab({ works: (t) => !bad.has(t) });
    await down.until(60000);
    assert.deepEqual([down.told, down.asked.includes(30500)], [[], true]);
    // down from 10 s on; one good answer at 20.5 s, then down again until 31 s
    const back = lab({ works: (t) => t < 10000 || t === 20500 || t >= 31000 });
    await back.until(60000);
    assert.deepEqual(back.told.map((x) => x[0]), ['down', 'back']);
    assert.ok(back.told[1][1] > 31000);
});

test('a PC that slept between two failed questions is not an outage of that length', async () => {
    const { told, until } = lab({ works: (t) => t < 10000 || t > 200000 });
    await until(10000);
    await until(13500, 100000); // the next question comes 100 s late and fails too, because MySQL starts after the PC
    assert.deepEqual(told, []);
    assert.ok(100000 > PAUSE_MS);
    await until(150000);
    assert.equal(told.length, 1, 'it still fails 6 seconds later, so it is down');
});

test('a question that throws counts as no answer, and a listener that fails stops nothing', async () => {
    const { told, until } = lab({ works: (t) => (t < 10000 || t >= 40000 ? true : 'throws'), onDown: () => { throw new Error('the check failed'); } });
    await until(80000);
    assert.deepEqual(told.map((x) => x[0]), ['down', 'back']);
});

test('the outage has the time of its first failed question and of the first answer after it, and what the questions met', async () => {
    const { until, watch } = lab({ works: (t) => t < 15000 || t >= 60000 });
    await until(10000);
    assert.equal(watch.outage(), null);
    await until(30000);
    assert.deepEqual(watch.outage(), { since: DAY + 20000, until: null, failures: 3, timedOut: 0, message: 'ECONNREFUSED', lastFailedAt: DAY + 27000, pathFailures: 0, times: 1, awayMs: 0, stretches: [[DAY + 20000, null]], repeats: false });
    await until(90000);
    const o = watch.outage();
    assert.deepEqual([o.since - DAY, o.until - DAY, o.failures], [20000, 62000, 12]);
    assert.ok(o.lastFailedAt < DAY + 60000);
    // a second one is a new one, and a hiccup is none
    const two = lab({ works: (t) => !(t >= 15000 && t < 40000) && !(t >= 70000 && t < 73000) && !(t >= 100000 && t < 130000), takesMs: 1500 });
    await two.until(99000);
    assert.ok(two.watch.outage().since < DAY + 25000);
    await two.until(125000);
    assert.ok(two.watch.outage().since >= DAY + 100000 && two.watch.outage().until === null);
    assert.equal(two.watch.outage().timedOut, two.watch.outage().failures);
});

test('no outage is kept of a database that was not there since the start, nor of one in which the PC slept', async () => {
    const late = lab({ works: (t) => t >= 60000 });
    await late.until(90000);
    assert.deepEqual([late.told.map((x) => x[0]), late.watch.outage()], [['down', 'back'], null]);
    const slept = lab({ works: (t) => t < 5000 || t > 3600000 });
    await slept.until(40000);
    assert.equal(slept.watch.outage().until, null);
    await slept.until(45000, 3600000);
    await slept.until(3680000);
    assert.deepEqual([slept.watch.isDown(), slept.watch.outage()], [false, null]);
    // the PC slept after the first failed questions: the outage begins after the sleep
    const early = lab({ works: (t) => t < 15000 });
    await early.until(24000);
    await early.until(3640000, 3600000);
    assert.ok(early.watch.outage().since > DAY + 3600000);
});

test('nothing is asked before its first question is due, nor after it was stopped, and a second start changes nothing', async () => {
    const { asked, until, watch } = lab({ works: () => true, delayMs: 60000 });
    await until(59999);
    assert.deepEqual(asked, []);
    watch.start(0);
    await until(60000);
    assert.deepEqual(asked, [60000]);
    watch.stop();
    await until(200000);
    assert.equal(asked.length, 1);
});

test('an answer that comes after the watch was stopped starts nothing', async () => {
    let answer;
    const asked = [], told = [];
    const timers = { setTimeout: (fn) => { asked.push(fn); return {}; }, clearTimeout() {} };
    const watch = createDatabaseWatch({ ask: () => new Promise((resolve) => { answer = resolve; }), onDown: () => told.push('down'), onBack: () => told.push('back'), now: () => 0, timers });
    watch.start();
    asked[0]();
    await Promise.resolve();
    watch.stop();
    answer({ answers: true });
    await new Promise(setImmediate);
    assert.deepEqual([asked.length, told], [1, []]);
});

test('a question is never asked again within the time in which the same answer is handed out', () => {
    assert.ok(AGAIN_MS > REUSE_MS && EVERY_MS > REUSE_MS);
});

// ---------- the check that runs then ----------
const ok = { state: 'ok', ms: 5, summary: 'fine' }, down = { state: 'down', ms: 1, summary: 'The database did not answer: ECONNREFUSED' };
function checks({ db, isDown, saves = [], questions = ok }) {
    const calls = { db: 0, questions: 0 }, waited = [], steps = {};
    for (const key of ['start', 'mail']) steps[key] = async () => ok;
    steps.questions = async () => { calls.questions += 1; return questions; };
    steps.db = async () => db(++calls.db);
    steps.save = async ({ trigger }) => { saves.push(trigger); return ok; };
    return { calls, waited, runner: createRunner({ steps, isDown, wait: async (ms) => { waited.push(ms); }, stepGuardMs: 50 }) };
}

test('a planned check that falls into a hiccup asks the database once more, about 6 seconds later, and passes', async () => {
    const { runner, calls, waited } = checks({ db: (n) => (n === 1 ? down : ok) });
    const run = await runner.runNow({ trigger: 'timer' });
    assert.deepEqual([run.state, calls.db, waited.length], ['ok', 2, 1]);
    assert.ok(waited[0] > 5000 && waited[0] <= 6000);
});

test('a database that fails twice is down, and while it is known to be down it is asked once', async () => {
    const twice = checks({ db: () => down }), run = await twice.runner.runNow({ trigger: 'timer' });
    assert.deepEqual([run.state, twice.calls.db, run.steps.map((s) => s.state).join()], ['down', 2, 'ok,down,skipped,skipped,ok']);
    const known = checks({ db: () => down, isDown: () => true });
    assert.equal((await known.runner.runNow({ trigger: 'button' })).state, 'down');
    assert.deepEqual([known.calls.db, known.waited], [1, []]);
    // only the database has hiccups: another step that failed is told as it is
    const other = checks({ db: () => ok, questions: { ...down, summary: 'No question set' } });
    assert.equal((await other.runner.runNow({ trigger: 'timer' })).state, 'down');
    assert.deepEqual([other.calls.questions, other.waited], [1, []]);
});

test('a run that is still going counts for the change only when it shows it', async () => {
    const shows = (run) => run.steps.some((s) => s.key === 'db' && s.state === 'down');
    const old = checks({ db: (n) => (n === 1 ? ok : down), isDown: () => true });
    const going = old.runner.runNow({ trigger: 'timer' }), fresh = await old.runner.runFresh({ trigger: 'database' }, shows);
    assert.deepEqual([(await going).state, fresh.state, fresh.trigger], ['ok', 'down', 'database']);
    const seen = checks({ db: () => down, isDown: () => true });
    const first = seen.runner.runNow({ trigger: 'timer' });
    assert.equal(await seen.runner.runFresh({ trigger: 'database' }, shows), await first, 'no second run that says the same');
    assert.equal(seen.calls.db, 1);
});

test('the admin server runs a check at the change, and the anomaly detection after the one that ends it', async (t) => {
    const feature = (name) => require.resolve('../../backend/features/' + name);
    const told = [], use = {}, world = { answers: false, down: true, outage: null };
    const stub = (name, exports) => {
        const file = feature(name), before = require.cache[file];
        require.cache[file] = { id: file, filename: file, loaded: true, exports };
        t.after(() => { if (before) require.cache[file] = before; else delete require.cache[file]; });
    };
    const real = feature('maintenance/runner'), before = require.cache[real];
    delete require.cache[real];
    t.after(() => { require.cache[real] = before; });
    stub('maintenance/databaseWatch', { createDatabaseWatch: (o) => Object.assign(use, o) && { start: (ms) => told.push('asks after ' + ms), isDown: () => world.down, outage: () => world.outage } });
    stub('maintenance/localView', { ping: async () => ({ answers: world.answers }) });
    stub('maintenance/wallPresence', { start() {}, state: () => null });
    stub('maintenance/checksLog', { warm() {}, save: (entry) => told.push(entry.trigger + ' ' + entry.steps.map((s) => s.key + ' ' + s.state).slice(0, 2).join(', ')) });
    stub('maintenance/realSaves', { now: async () => null });
    stub('aiops/engine', { quiet: () => ({}), runNow: async () => { told.push('detection'); } });
    let asked = 0;
    const good = async () => ({ state: 'ok', summary: '' });
    stub('maintenance/probes', { makeRequester: () => null, startScreen: good, questions: good, mail: good, database: async () => { asked += 1; return world.answers ? good() : { state: 'down', summary: 'no answer' }; } });
    const runner = require(real);
    runner.startOnServer({ port: 1, host: '127.0.0.1' });
    t.after(() => runner.stop());
    assert.deepEqual(told.splice(0), ['asks after 60000'], 'the first question comes with the first check');
    assert.equal((await use.ask()).answers, false);
    assert.equal('outage' in runner.pathInput(), false);
    await use.onDown();
    assert.deepEqual(told.splice(0), ['database start ok, db down']);
    assert.equal(asked, 1, 'the watch knows it already, so the step is not tried twice');
    Object.assign(world, { answers: true, down: false });
    assert.equal((await use.ask()).answers, true);
    world.outage = { since: 1, until: 2 };
    assert.deepEqual(runner.pathInput().outage, { since: 1, until: 2 }, 'the anomaly detection reads it here');
    await use.onBack();
    assert.deepEqual(told.splice(0), ['database start ok, db ok', 'detection']);
});
// <Jun Kai end>
