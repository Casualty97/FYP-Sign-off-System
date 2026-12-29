// Owner: Role 3, Jun Kai.
// Unit tests for the visitor path check runner (backend/features/maintenance/runner.js), with fake steps and a fake
// clock. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { createRunner, KEEP_RUNS_MS, DEFAULT_EVERY_SECONDS, STEP_GUARD_MS } = require('../../backend/features/maintenance/runner');

const START = Date.parse('2026-12-05T02:00:00.000Z');
const ok = (ms, summary = 'fine') => ({ state: 'ok', ms, summary, detail: null });

// steps that answer what each test asks; calls counts how often each step ran
function fakes({ answers = {}, settings = {}, stepGuardMs = 50, quiet = () => ({}), onFault } = {}) {
    let clock = START;
    const calls = { start: 0, db: 0, questions: 0, save: 0, mail: 0 };
    const triggers = [];
    const defaults = { start: ok(30), db: ok(12), questions: ok(40, '5 questions load'), save: ok(80, 'A test sign off was saved and undone'), mail: ok(null, 'Ready to send') };
    const steps = Object.fromEntries(Object.keys(calls).map((key) => [key, async (input) => {
        calls[key]++;
        if (key === 'save') triggers.push(input && input.trigger);
        const answer = key in answers ? answers[key] : defaults[key];
        return typeof answer === 'function' ? answer() : answer;
    }]));
    const runner = createRunner({ steps, now: () => clock, getSettings: () => settings, getQuiet: quiet, onFault, wait: async () => {}, firstRunDelayMs: 0, stepGuardMs });
    return { runner, calls, triggers, tick: (ms) => { clock += ms; } };
}

test('a run tries every step in order and the total time adds up the timed steps', async () => {
    const { runner, calls, triggers } = fakes();
    const run = await runner.runNow({ trigger: 'button', by: 'junkai' });
    assert.deepEqual(run.steps.map((s) => s.key), ['start', 'db', 'questions', 'save', 'mail']);
    assert.equal(run.state, 'ok');
    assert.equal(run.totalMs, 30 + 12 + 40, 'the save check and mail are not counted, so the total stays comparable with older runs');
    assert.deepEqual(triggers, ['button'], 'the save check is told what started the run, so Check now always saves again');
    assert.equal(run.by, 'junkai');
    assert.deepEqual(calls, { start: 1, db: 1, questions: 1, save: 1, mail: 1 });
});

test('Check now during a run joins that run instead of starting a second one', async () => {
    let release;
    const slow = new Promise((resolve) => { release = resolve; });
    const { runner, calls } = fakes({ answers: { start: () => slow.then(() => ok(5)) } });
    const first = runner.runNow({ trigger: 'timer' });
    const second = runner.runNow({ trigger: 'button', by: 'junkai' });
    assert.equal(first, second);
    release();
    const run = await second;
    assert.equal(run.trigger, 'timer');
    assert.equal(calls.start, 1);
});

test('a database that is down skips the questions, so one outage shows as one problem', async () => {
    const { runner, calls } = fakes({ answers: { db: { state: 'down', ms: 5000, summary: 'The database gave no answer in 5 s' } } });
    const run = await runner.runNow();
    const byKey = Object.fromEntries(run.steps.map((s) => [s.key, s]));
    assert.equal(run.state, 'down');
    assert.equal(byKey.questions.state, 'skipped');
    assert.match(byKey.questions.summary, /needs the database/);
    assert.equal(calls.questions, 0, 'the questions route is not asked (it prints an error when the database fails)');
    assert.equal(byKey.mail.state, 'ok', 'mail does not need the database');
});

test('failed questions while the database answers mark only the questions, not the database', async () => {
    const { runner, calls } = fakes({ answers: { questions: { state: 'down', ms: 40, summary: 'The questions route answered 500' } } });
    const run = await runner.runNow();
    const byKey = Object.fromEntries(run.steps.map((s) => [s.key, s]));
    assert.equal(byKey.db.state, 'ok');
    assert.equal(byKey.questions.state, 'down');
    // the save check builds its sign off from the questions, so it is skipped, but for the questions and not the database
    assert.equal(byKey.save.state, 'skipped');
    assert.equal(byKey.save.summary, 'Not checked: the questions step failed');
    assert.doesNotMatch(byKey.save.summary, /database/);
    assert.equal(calls.save, 0);
    assert.equal(byKey.mail.state, 'ok');
    // the page gets the same table: which steps are a part's own check
    const steps = Object.fromEntries(runner.overview().steps.map((s) => [s.key, s]));
    assert.deepEqual([steps.db.own, steps.questions.own, steps.save.own], [true, false, false]);
    assert.deepEqual(steps.save.uses, ['questions']);
});

test('a step that throws or never answers counts as down, and later steps still run', async () => {
    const { runner } = fakes({ answers: { start: () => { throw new Error('boom'); }, mail: () => new Promise(() => {}) } });
    const run = await runner.runNow();
    const byKey = Object.fromEntries(run.steps.map((s) => [s.key, s]));
    assert.equal(byKey.start.state, 'down');
    assert.match(byKey.start.summary, /boom/);
    assert.equal(byKey.questions.state, 'skipped');
    assert.equal(byKey.db.state, 'ok');
    assert.equal(byKey.mail.state, 'down');
    assert.equal(byKey.mail.summary, 'No answer in 0.05 s');
});

test('a warning makes the run a warning, and mail that is not set up does not', async () => {
    const warned = fakes({ answers: { questions: { state: 'warn', ms: 9, summary: 'The feedback form has no questions to show' } } });
    assert.equal((await warned.runner.runNow()).state, 'warn');
    const noMail = fakes({ answers: { mail: { state: 'unknown', ms: null, summary: 'Mail is not set up' } } });
    assert.equal((await noMail.runner.runNow()).state, 'ok');
});

test('status is unknown before the first run and when the last run is older than 3 intervals', async () => {
    const { runner, tick } = fakes({ settings: { pathCheckEverySeconds: 60 } });
    assert.equal(runner.status().state, 'unknown');
    runner.start();
    try {
        assert.equal(runner.status().state, 'unknown');
        assert.match(runner.status().note, /first check/);
        await runner.runNow();
        assert.equal(runner.status().state, 'ok');
        assert.equal(runner.status().everySeconds, 60);
        assert.deepEqual(runner.status().faults, []);
        tick(3 * 60 * 1000 + 31 * 1000);
        assert.equal(runner.status().state, 'unknown');
        assert.match(runner.status().note, /Not checked since/);
    } finally {
        runner.stop();
    }
});

test('a clock that is set back does not stop the check until it is that late again', async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.mock.method(console, 'log', () => {});
    let takes = () => {}; // reading the settings takes a moment, so two looks at the clock are never the same
    const { runner, calls, tick } = fakes({ settings: { get pathCheckEverySeconds() { takes(1); return 60; } } });
    takes = tick;
    const pass = async (ms) => { tick(ms); t.mock.timers.tick(ms); for (let i = 0; i < 50; i++) await Promise.resolve(); };
    tick(8 * 60 * 60 * 1000); // the clock of the PC is 8 hours ahead when it starts
    runner.start();
    await pass(60 * 1000);
    assert.equal(calls.start, 1);
    tick(-8 * 60 * 60 * 1000);
    assert.ok(Date.parse(runner.status().nextRunAt) <= START + 2 * 60 * 1000, 'the page does not name a run in 8 hours');
    for (let i = 0; i < 3; i++) await pass(60 * 1000);
    assert.ok(calls.start >= 3, `${calls.start} runs`);
    runner.stop();
});

test('the interval falls back to 5 minutes when the setting is missing or broken', () => {
    assert.equal(STEP_GUARD_MS, 6000, 'the guard sits 1 s after the 5 s limit of each step');
    assert.equal(fakes().runner.status().everySeconds, DEFAULT_EVERY_SECONDS);
    assert.equal(fakes({ settings: { pathCheckEverySeconds: 'soon' } }).runner.status().everySeconds, DEFAULT_EVERY_SECONDS);
});

test('runs older than 24 hours leave the memory, and the overview lists the steps without a strip', async () => {
    const { runner, tick } = fakes();
    await runner.runNow();
    tick(KEEP_RUNS_MS + 60 * 1000);
    await runner.runNow();
    const overview = runner.overview();
    assert.equal(overview.runCount, 1);
    assert.deepEqual(overview.steps.map((s) => s.key), ['start', 'db', 'questions', 'save', 'mail']);
    assert.equal('strip' in overview, false, 'the timeline reads the saved runs instead');
});

test('the times in which nothing could be saved by the check are kept, from the pass before to the pass after, also after 24 hours', async () => {
    const answers = {}, { runner, tick } = fakes({ answers }), M = 60 * 1000;
    const run = async (change = {}, minutes = 5) => { tick(minutes * M); for (const key of Object.keys(answers)) delete answers[key]; Object.assign(answers, change); await runner.runNow(); };
    const down = { state: 'down', ms: 5, summary: 'x', detail: null }, seen = () => runner.endedFaults().map((f) => [(f.from - START) / M, (f.to - START) / M]);
    await run();
    assert.deepEqual(seen(), []);
    await run({ save: down });
    await run({ db: down });
    assert.deepEqual(seen(), [], 'a fault that is still there has not ended');
    await run({ save: { state: 'unknown', ms: null, summary: 'x', detail: null } });
    assert.deepEqual(seen(), [], 'a check without an answer ends nothing');
    await run({ save: { state: 'warn', ms: 5, summary: 'x', detail: null } });
    assert.deepEqual(seen(), [[5, 25]], 'the sign off itself was saved');
    await run({ mail: down });
    await run();
    assert.deepEqual(seen(), [[5, 25]], 'nobody needs the mail for a sign off');
    // a start screen or questions that gave no answer once say nothing about saving, so they take no warning back
    await run({ start: down });
    await run({ questions: down, save: { state: 'skipped', ms: null, summary: 'x', detail: null } });
    await run();
    assert.deepEqual(seen(), [[5, 25]]);
    tick(KEEP_RUNS_MS);
    await run();
    assert.equal(runner.overview().runCount, 1);
    assert.deepEqual(seen(), [[5, 25]]);
    // the save alone fails, while the database answers
    await run({ save: down });
    await run();
    assert.deepEqual(seen().slice(1).map(([from, to]) => to - from), [10]);
    // the first check after a start fails: nobody knows how it was before
    const broken = { db: down }, fresh = fakes({ answers: broken });
    fresh.tick(M);
    await fresh.runner.runNow();
    fresh.tick(M);
    await fresh.runner.runNow();
    delete broken.db;
    fresh.tick(M);
    await fresh.runner.runNow();
    assert.deepEqual(fresh.runner.endedFaults(), [{ from: START + M, failed: START + M, to: START + 3 * M }], 'from the first of the two that failed');
    // one more every two minutes: the newest 50 stay
    for (let i = 1; i <= 52; i++) {
        for (const state of [down, null]) { if (state) broken.db = state; else delete broken.db; fresh.tick(M); await fresh.runner.runNow(); }
        if (i === 2) assert.deepEqual(fresh.runner.endedFaults().map((f) => (f.to - START) / M), [3, 5, 7]);
    }
    const ends = fresh.runner.endedFaults().map((f) => (f.to - START) / M);
    assert.deepEqual([ends.length, ends[0], ends[49]], [50, 9, 107]);
});

test('when nothing can be saved any more by the check, the sign offs are read once more before that time is noted', async () => {
    const down = { state: 'down', ms: 5, summary: 'x', detail: null }, answers = {}, M = 60 * 1000;
    let asked = 0, fails = false;
    const { runner, tick } = fakes({ answers, onFault: async () => { asked += 1; await new Promise((resolve) => setImmediate(resolve)); tick(1500); if (fails) throw new Error('no answer'); } });
    const run = async (change) => { tick(5 * M); for (const key of Object.keys(answers)) delete answers[key]; await runner.runNow(Object.assign(answers, change) && {}); return asked; };
    assert.equal(await run({}), 0);
    assert.equal(await run({ questions: down }), 0, 'questions that do not load say nothing about saving');
    assert.deepEqual([await run({ save: down }), await run({ db: down })], [1, 1], 'once for each fault');
    assert.equal(await run({}), 1);
    assert.deepEqual(runner.endedFaults(), [{ from: START + 5 * M, failed: START + 15 * M + 1500, to: START + 25 * M + 1500 }]);
    fails = true;
    assert.deepEqual([await run({ db: down }), await run({})], [2, 2]);
    assert.equal(runner.endedFaults().length, 2, 'the time counts without an answer');
});

test('the server hands the time of the newest unsaved sign off to the test save', async (t) => {
    t.mock.method(console, 'log', () => {});
    const real = require('../../backend/features/maintenance/runner'), saveCheck = require('../../backend/features/maintenance/saveCheck'), make = t.mock.method(saveCheck, 'createSaveCheck', () => ({}));
    const was = Object.entries({
        'core/db': { withTransaction() {}, sidePool: () => ({}) }, 'features/feedback/routes': {}, 'features/aiops/healthRecorder': { latest() {}, maxAgeMs() {} },
        'features/maintenance/wallPresence': { start() {} }, 'features/maintenance/checksLog': { warm() {} }, 'features/maintenance/realSaves': { now: t.mock.fn(async () => ({ state: 'unsaved', failedAt: 42 })) }
    }).map(([name, exports]) => { const at = require.resolve('../../backend/' + name), before = require.cache[at]; require.cache[at] = { id: at, filename: at, loaded: true, exports }; return [at, before]; });
    try {
        real.startOnServer({ port: 1, host: '127.0.0.1', cert: null });
        assert.equal(await make.mock.calls[0].arguments[0].failedAt(), 42);
        // and reads the sign offs when a check of its own finds that nothing can be saved
        real.stop();
        const { now } = require('../../backend/features/maintenance/realSaves'), before = now.mock.callCount();
        real.start(Object.fromEntries(['start', 'db', 'questions', 'save', 'mail'].map((key) => [key, async () => (key === 'db' ? { state: 'down', ms: 5, summary: 'x', detail: null } : ok(5))])));
        await real.runNow();
        assert.equal(now.mock.callCount() - before, 1);
    } finally {
        real.stop();
        for (const [at, before] of was) if (before) require.cache[at] = before; else delete require.cache[at];
    }
});

test('pathInput hands the anomaly detection only what the fault rules need, and status lists the faults from memory', async () => {
    const down = { state: 'down', ms: 5, summary: 'The database did not answer: ECONNREFUSED', detail: { secret: 'x' } };
    const { runner, tick } = fakes({ answers: { db: down }, settings: { detectors: { path: { sensitivity: 3 } } } });
    assert.deepEqual(runner.pathInput(), { runs: [], intervalSeconds: DEFAULT_EVERY_SECONDS, lastRunAt: null });
    await runner.runNow();
    assert.deepEqual(runner.status().faults, [], 'one failed run is not a fault yet');
    tick(60 * 1000);
    await runner.runNow({ trigger: 'button' });
    const input = runner.pathInput();
    assert.equal(input.runs.length, 2);
    assert.equal(input.lastRunAt, input.runs[1].at);
    assert.equal(input.runs[1].trigger, 'button');
    assert.deepEqual(input.runs[0].steps.find((s) => s.key === 'db'), { key: 'db', state: 'down', summary: down.summary });
    assert.equal(input.runs[0].steps.find((s) => s.key === 'questions').state, 'skipped');
    assert.equal(input.runs[0].steps.find((s) => s.key === 'save').state, 'skipped', 'no test sign off is saved while the database is down');
    // no health runs here: the page still shows the database fault while the health check reports it down
    assert.deepEqual(runner.status().faults, [{ step: 'db', severity: 'critical', title: 'Feedback may not be saved (2 checks in a row)', since: input.runs[0].at, runs: 2 }]);
    assert.equal(runner.status().alarms, 'on');
});

test('a fault marked as a false alarm is listed as quiet with its incident, and a broken quiet list changes nothing', async () => {
    const down = { state: 'down', ms: 5, summary: 'The database did not answer', detail: null };
    let quiet = { 'path:fault:db': { id: 42, by: 'systemadmin', at: new Date(START).toISOString() }, 'spike:cpu:-': { id: 7 } };
    const { runner, tick } = fakes({ answers: { db: down }, quiet: () => quiet });
    await runner.runNow();
    tick(60 * 1000);
    await runner.runNow();
    const [fault] = runner.status().faults;
    assert.deepEqual([fault.step, fault.quiet, fault.incidentId], ['db', true, 42]);
    quiet = null;
    assert.equal(runner.status().faults[0].quiet, undefined, 'no quiet list: an ordinary fault');
    const broken = fakes({ answers: { db: down }, quiet: () => { throw new Error('engine not ready'); } });
    await broken.runner.runNow();
    broken.tick(60 * 1000);
    await broken.runner.runNow();
    assert.equal(broken.runner.status().faults.length, 1, 'the fault still shows');
    assert.equal(broken.runner.status().faults[0].quiet, undefined);
});

test('with the detection or its visitor path detector off, the page lists no faults but still shows the failed run', async () => {
    const down = { state: 'down', ms: 5, summary: 'The database did not answer: ECONNREFUSED', detail: null };
    const settings = { detectors: { path: { enabled: false, sensitivity: 3 } } };
    const { runner, tick } = fakes({ answers: { db: down }, settings });
    runner.start();
    try {
        await runner.runNow();
        tick(60 * 1000);
        await runner.runNow();
        assert.deepEqual(runner.status().faults, []);
        assert.equal(runner.status().alarms, 'detector-off');
        assert.equal(runner.status().state, 'down', 'not shown as healthy: the run itself still failed');
        settings.detectors.path.enabled = true;
        settings.enabled = false;
        assert.equal(runner.status().alarms, 'detection-off');
        assert.deepEqual(runner.status().faults, []);
        settings.enabled = true;
        assert.equal(runner.status().faults.length, 1);
    } finally {
        runner.stop();
    }
});

test('runNow before the runner has its steps is refused', async () => {
    const runner = createRunner({ now: () => START });
    await assert.rejects(runner.runNow(), /has not started/);
    assert.equal(runner.status().state, 'unknown');
    assert.equal(runner.status().nextRunAt, null);
});

test('every finished run is handed to onRun, and an onRun that throws or rejects does not stop the check', async () => {
    const steps = { start: async () => ok(5), db: async () => ok(5), questions: async () => ok(5), save: async () => ok(5), mail: async () => ok(null) };
    const saved = [];
    const keeper = createRunner({ steps, now: () => START, onRun: (run) => { saved.push(run); }, firstRunDelayMs: 0 });
    const run = await keeper.runNow({ trigger: 'button', by: 'junkai' });
    assert.equal(saved.length, 1);
    assert.equal(saved[0], run);
    for (const onRun of [() => { throw new Error('table missing'); }, () => Promise.reject(new Error('database down'))]) {
        const broken = createRunner({ steps, now: () => START, onRun, firstRunDelayMs: 0 });
        const next = await broken.runNow({ trigger: 'timer' });
        assert.equal(next.state, 'ok');
        assert.equal(broken.lastRun(), next);
    }
});
// <Jun Kai end>
