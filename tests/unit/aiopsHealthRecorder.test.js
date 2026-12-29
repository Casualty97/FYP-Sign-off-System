// Owner: Role 3, Jun Kai.
// Unit tests for the background health recorder, with fake checks and a fake database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// an empty data folder: the real one can hold the run-state.json of a server that runs or was killed, and its old time
// holds the hourly clean up back
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'health-recorder-'));
test.after(() => fs.rmSync(DATA, { recursive: true, force: true }));
Object.assign(require('../../backend/core/paths'), { DATA, dataFile: (name) => path.join(DATA, name) });
const {
    createRecorder, FIRST_RUN_DELAY_MS, FOLLOW_UP_MS, EMAIL_EVERY_MS, EMAIL_RETRY_MS, KEEP_RUNS_MS, PRUNE_EVERY_MS
} = require('../../backend/features/aiops/healthRecorder');

const START = Date.parse('2026-11-11T06:00:00.000Z');
const EMAIL_OK = { key: 'email', label: 'Email (SMTP)', status: 'ok', summary: 'gmail login works, 900 ms', detail: { provider: 'gmail', sender: 'kiosk@example.com' }, latencyMs: 900 };
const LOGIN_FAILED = { key: 'email', status: 'down', summary: 'Cannot log in to the mail server', detail: { sender: 'kiosk@example.com', error: 'Invalid login' }, latencyMs: null };

// checks and db that record what they were asked; dbError is a code (or a function of the SQL giving one), email the
// mail result (or a function giving it), latency the database answer time of each reading in ms
function fakes({ email = EMAIL_OK, dbError = null, runAllError = null, settings = {}, latency = () => 12.4, stored = () => [] } = {}) {
    let clock = START;
    const calls = { runAll: [], email: 0, fresh: [], database: 0, sql: [], read: [] };
    const database = () => ({ key: 'database', label: 'MySQL database', status: 'ok', summary: 'MySQL 8 answered in 12 ms', detail: { host: 'localhost' }, latencyMs: latency() });
    const checks = {
        async runAll(options) {
            calls.runAll.push(options);
            if (runAllError) throw new Error(runAllError);
            return {
                checkedAt: new Date(clock).toISOString(),
                checks: [
                    database(),
                    { key: 'kiosk', label: 'Kiosk server (:3003)', status: 'down', summary: 'x'.repeat(300), detail: { hint: 'start it' }, latencyMs: null }
                ]
            };
        },
        async checkEmail(fresh) {
            calls.email++;
            calls.fresh.push(fresh);
            return typeof email === 'function' ? email() : email;
        },
        async checkDatabase() {
            calls.database++;
            return database();
        }
    };
    const db = {
        run(sql, params, callback) {
            calls.sql.push({ sql, params });
            const code = typeof dbError === 'function' ? dbError(sql) : dbError;
            callback(code ? Object.assign(new Error(code), { code }) : null);
        },
        all(sql, params, callback) {
            calls.read.push({ sql, params });
            const rows = stored(calls.read.length);
            callback(rows ? null : Object.assign(new Error('PROTOCOL_SEQUENCE_TIMEOUT'), { code: 'PROTOCOL_SEQUENCE_TIMEOUT' }), rows || undefined);
        }
    };
    const recorder = createRecorder({ checks: () => checks, db: () => db, now: () => clock, getSettings: () => settings });
    return { recorder, calls, advance: (ms) => { clock += ms; } };
}

// runs fn with a console that only records warn and debug lines
async function quietly(fn) {
    const original = { warn: console.warn, debug: console.debug, log: console.log };
    const printed = { warn: [], debug: [] };
    console.warn = (...args) => printed.warn.push(args.join(' '));
    console.debug = (...args) => printed.debug.push(args.join(' '));
    try { await fn(printed); }
    finally { Object.assign(console, original); }
    return printed;
}

test('the recorder loads without the database or the health checks', () => {
    const loaded = Object.keys(require.cache).map((file) => file.replace(/\\/g, '/'));
    assert.deepEqual(loaded.filter((file) => /backend\/(core\/db|features\/health\/checks)\.js$/.test(file)), []);
});

test('a run keeps the results in memory and writes one row per result', async () => {
    const { recorder, calls } = fakes({ settings: { healthEverySeconds: 120, retentionDays: 7 } });
    const run = await recorder.runNow();
    assert.deepEqual(calls.runAll, [{ skip: ['email', 'ollama'] }]);
    assert.equal(run.at, '2026-11-11T06:00:00.000Z');
    assert.deepEqual(run.results.map((r) => r.key), ['database', 'kiosk', 'email'], 'the first run includes the mail login');
    assert.deepEqual(run.results[0], { key: 'database', status: 'ok', latencyMs: 12, summary: 'MySQL 8 answered in 12 ms', detail: { host: 'localhost' } });
    assert.equal(run.results[1].summary.length, 255);
    assert.equal(run.results[1].latencyMs, null);
    assert.deepEqual(recorder.runs(), [run]);
    assert.equal(recorder.latest('kiosk').status, 'down');
    assert.equal(recorder.latest('email').status, 'ok');
    assert.equal(recorder.latest('disk'), null);

    const insert = calls.sql.find((c) => c.sql.startsWith('INSERT INTO health_check_results'));
    const rows = insert.params[0];
    assert.equal(rows.length, 3);
    assert.ok(rows[0][0] instanceof Date, 'checked_at is a Date (the pool stores it as UTC)');
    assert.equal(rows[0][0].toISOString(), run.at);
    assert.deepEqual(rows[0].slice(1), ['database', 'ok', 12, 'MySQL 8 answered in 12 ms']);
    assert.equal(rows[1][4].length, 255);
    const prune = calls.sql.find((c) => c.sql.startsWith('DELETE FROM health_check_results'));
    assert.deepEqual(prune.params, [7], 'the retention comes from the settings');
    assert.deepEqual(recorder.getStatus(), { lastRunAt: run.at, lastError: null, runCount: 1 });
});

test('the mail login is checked every 30 minutes, and an account that is not set up is unknown', async () => {
    const notSetUp = { key: 'email', status: 'off', summary: 'Mail is not set up', detail: { code: 'not-set-up' }, latencyMs: null };
    const { recorder, calls, advance } = fakes({ email: notSetUp });
    const first = await recorder.runNow();
    assert.equal(first.results.find((r) => r.key === 'email').status, 'unknown');
    advance(5 * 60 * 1000);
    const second = await recorder.runNow();
    assert.equal(second.results.some((r) => r.key === 'email'), false, 'no mail check 5 minutes later');
    assert.equal(recorder.latest('email').status, 'unknown', 'latest() looks back past runs without it');
    // and gives the time of the round that holds it, not the newest round's time
    assert.equal(recorder.latest('email').at, first.at);
    assert.equal(recorder.latest('kiosk').at, second.at);
    assert.notEqual(first.at, second.at);
    assert.equal(first.results.find((r) => r.key === 'email').at, undefined, 'the stored result itself is not changed');
    advance(EMAIL_EVERY_MS);
    const third = await recorder.runNow();
    assert.equal(third.results.some((r) => r.key === 'email'), true);
    assert.equal(calls.email, 2);
    advance(-8 * 60 * 60 * 1000); // the clock of the PC is set back: the next check is not 8 hours away
    await recorder.runNow();
    assert.equal(calls.email, 3);
    await recorder.runNow();
    assert.equal(calls.email, 3);

    const timedOut = { key: 'email', status: 'down', summary: 'Cannot reach the mail server', detail: { error: 'SMTP check timed out after 15000 ms' }, latencyMs: null };
    const other = fakes({ email: timedOut });
    assert.equal((await other.recorder.runNow()).results.find((r) => r.key === 'email').status, 'down', 'a check that names no sender is a fault too, for example one of a damaged file');
    const loginFailed = { ...timedOut, detail: { sender: 'kiosk@example.com', error: 'Invalid login' } };
    const failing = fakes({ email: loginFailed });
    assert.equal((await failing.recorder.runNow()).results.find((r) => r.key === 'email').status, 'down');
});

test('the newest rounds from before the start are read once, with their database answer alone', async () => {
    const row = (id, minutesAgo, check_key, latency_ms, status = 'ok') => ({ id, checked_at: new Date(START - minutesAgo * 60000), check_key, status, latency_ms });
    // the newest rows come first; the round 9 minutes ago has no kiosk check, so it was a follow-up
    const rows = [row(6, 9, 'database', 820), row(5, 10, 'kiosk', 4), row(4, 10, 'database', 790), row(2, 15, 'kiosk', null, 'down'), row(1, 15, 'database', 13)];
    const { recorder, calls, advance } = fakes({ stored: (n) => (n === 1 ? null : rows) });
    assert.deepEqual(recorder.before(), []);
    await quietly(async () => { await recorder.runNow(); });
    assert.deepEqual([recorder.before(), calls.read.length], [[], 1], 'the first read got no answer');
    advance(300 * 1000);
    await quietly(async () => { await recorder.runNow(); });
    const [from, to] = calls.read[1].params;
    assert.deepEqual([+from, +to], [START - 7 * 24 * 3600 * 1000, START - 1000], 'up to the first round of this start, which is in the table as well');
    assert.deepEqual(recorder.before().map((r) => [(START - r.at) / 60000, r.followUp, r.results.map((x) => [x.key, x.latencyMs])]),
        [[15, false, [['database', 13]]], [10, false, [['database', 790]]], [9, true, [['database', 820]]]]);
    advance(300 * 1000);
    await quietly(async () => { await recorder.runNow(); });
    assert.equal(calls.read.length, 2, 'not read again');
    // a round that is older than 24 hours leaves runs() and goes on here, without the kiosk and mail checks
    advance(25 * 3600 * 1000);
    await quietly(async () => { await recorder.runNow(); });
    assert.equal(recorder.runs().length, 1);
    assert.deepEqual(recorder.before().slice(3).map((r) => [(r.at - START) / 60000, r.followUp, r.results.map((x) => [x.key, x.latencyMs])]),
        [[0, false, [['database', 12]]], [5, false, [['database', 12]]], [10, false, [['database', 12]]]]);
    for (let i = 0; i < 300; i++) { advance(25 * 3600 * 1000); await quietly(async () => { await recorder.runNow(); }); }
    assert.equal(recorder.before().length, 288, 'the newest 288 rounds, so the list cannot grow');
    // the clock of the PC is set right while a round runs: its round looks old by the new time, but it is the newest one
    let late = 0;
    const jump = fakes({ latency: () => { const by = late; late = 0; jump.advance(by); return 12.4; } });
    late = 25 * 3600 * 1000;
    await quietly(async () => { await jump.recorder.runNow(); });
    assert.deepEqual([jump.recorder.runs().length, jump.recorder.before().length], [1, 0]);
    // a database that did not take the round is not asked for the older ones in the same round
    const lost = fakes({ dbError: 'ECONNREFUSED' });
    await quietly(async () => { await lost.recorder.runNow(); });
    assert.equal(lost.calls.read.length, 0);
});

test('a run is kept when the insert fails: a missing table is said once, a lost connection only in debug', async () => {
    const { recorder } = fakes({ dbError: 'ER_NO_SUCH_TABLE' });
    const printed = await quietly(async () => {
        await recorder.runNow();
        await recorder.runNow();
    });
    assert.equal(recorder.runs().length, 2);
    assert.deepEqual(printed.warn, ['[aiops] table health_check_results is missing: run npm run db:migrate']);
    assert.equal(recorder.getStatus().lastError, 'ER_NO_SUCH_TABLE');

    const lost = fakes({ dbError: 'ECONNREFUSED' });
    const quiet = await quietly(() => lost.recorder.runNow());
    assert.equal(lost.recorder.runs().length, 1);
    assert.deepEqual(quiet.warn, []);
    assert.ok(quiet.debug.length >= 1);
    assert.match(quiet.debug[0], /^\[aiops\] /);

    const broken = fakes({ runAllError: 'checks exploded' });
    const failed = await quietly(async () => {
        assert.equal(await broken.recorder.runNow(), null);
    });
    assert.deepEqual(failed.warn, ['[aiops] health run failed: checks exploded']);
    assert.deepEqual(broken.recorder.runs(), []);
    assert.equal(broken.recorder.getStatus().lastError, 'checks exploded');
});

test('a run that is still going is not started twice, and runs older than 24 hours are dropped', async () => {
    const { recorder, calls, advance } = fakes();
    const a = recorder.runNow();
    const b = recorder.runNow();
    assert.equal(a, b);
    await a;
    assert.equal(calls.runAll.length, 1);
    const c = recorder.runNow();
    assert.notEqual(c, a, 'the next call starts a new run');
    await c;
    advance(KEEP_RUNS_MS + 1000);
    await recorder.runNow();
    assert.equal(recorder.runs().length, 1, 'only the newest run is inside the 24 hours');
    assert.equal(recorder.getStatus().runCount, 3);
});

test('a new health check interval from the settings applies at once: a run within 5 seconds, then the new rhythm', async () => {
    const timers = [];
    const original = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout, log: console.log };
    global.setTimeout = (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; };
    global.clearTimeout = () => {};
    console.log = () => {};
    try {
        const settings = { healthEverySeconds: 300 };
        const { recorder, calls } = fakes({ settings });
        recorder.applySettings({ healthEverySeconds: 60 });
        assert.equal(timers.length, 0, 'nothing happens before the recorder starts');
        recorder.start();
        assert.deepEqual(timers.map((x) => x.ms), [20000]);
        recorder.applySettings({ healthEverySeconds: 300 });
        assert.equal(timers.length, 1, 'the same interval changes nothing');
        settings.healthEverySeconds = 60;
        recorder.applySettings(settings);
        assert.deepEqual(timers.map((x) => x.ms), [20000, 5000], 'a run within 5 seconds');
        timers[1].fn();
        await new Promise((resolve) => setImmediate(resolve));
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(calls.runAll.length, 1);
        assert.equal(timers[timers.length - 1].ms, 60000, 'then every minute');
    } finally {
        Object.assign(global, { setTimeout: original.setTimeout, clearTimeout: original.clearTimeout });
        console.log = original.log;
    }
});

// runs fn with setTimeout swapped for a list of { fn, ms }; fireLast() runs the newest timer and lets it finish
async function withTimers(fn) {
    const timers = [];
    const original = { setTimeout: global.setTimeout, clearTimeout: global.clearTimeout, log: console.log };
    global.setTimeout = (run, ms) => { timers.push({ fn: run, ms }); return { unref() {} }; };
    global.clearTimeout = () => {};
    console.log = () => {};
    const fireLast = async () => {
        timers[timers.length - 1].fn();
        for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
    };
    try {
        await fn(timers, fireLast);
    } finally {
        Object.assign(global, { setTimeout: original.setTimeout, clearTimeout: original.clearTimeout });
        console.log = original.log;
    }
}

test('a slow database answer is timed again a minute later, at most twice, and kept as a follow-up', async () => {
    await withTimers(async (timers, fireLast) => {
        const readings = [820, 790, 760, 15, 830];
        const { recorder, calls, advance } = fakes({ settings: { healthEverySeconds: 300 }, latency: () => readings.shift() });
        const wait = () => timers[timers.length - 1].ms;
        recorder.start();
        advance(FIRST_RUN_DELAY_MS);
        await fireLast();
        assert.deepEqual([calls.runAll.length, calls.database], [1, 0]);
        assert.equal(wait(), FOLLOW_UP_MS, 'the round answered in 820 ms');
        advance(FOLLOW_UP_MS);
        await fireLast();
        assert.deepEqual([calls.runAll.length, calls.database], [1, 1]);
        assert.equal(wait(), FOLLOW_UP_MS, 'the first follow-up was still slow');
        advance(FOLLOW_UP_MS);
        await fireLast();
        assert.deepEqual([calls.runAll.length, calls.database], [1, 2]);
        assert.equal(wait(), 300000 - 2 * FOLLOW_UP_MS, 'after two follow-ups the next round keeps its own time');

        const kept = recorder.runs();
        assert.deepEqual(kept.map((r) => [r.followUp === true, r.results.map((x) => `${x.key} ${x.latencyMs}`)]),
            [[false, ['database 820', 'kiosk null', 'email 900']], [true, ['database 790']], [true, ['database 760']]]);
        assert.equal(kept[1].at, new Date(START + FIRST_RUN_DELAY_MS + FOLLOW_UP_MS).toISOString());
        const inserts = calls.sql.filter((c) => c.sql.startsWith('INSERT INTO health_check_results'));
        assert.deepEqual(inserts[1].params[0].map((row) => row.slice(1, 4)), [['database', 'ok', 790]], 'one row of its own');
        assert.equal(recorder.getStatus().runCount, 1, 'a follow-up is not a run');

        advance(300000 - 2 * FOLLOW_UP_MS);
        await fireLast();
        assert.deepEqual([calls.runAll.length, calls.database], [2, 2]);
        assert.equal(wait(), 300000, 'a normal answer: the usual rhythm, no follow-up');
        advance(300000);
        await fireLast();
        assert.deepEqual([calls.runAll.length, calls.database], [3, 2]);
        assert.equal(wait(), FOLLOW_UP_MS, 'a later slow round gets its own follow-ups');
    });
});

test('a follow-up that is back to normal ends the follow-ups, and none is taken when the next round comes first', async () => {
    await withTimers(async (timers, fireLast) => {
        const readings = [820, 14];
        const { recorder, calls, advance } = fakes({ settings: { healthEverySeconds: 300 }, latency: () => readings.shift() });
        recorder.start();
        advance(FIRST_RUN_DELAY_MS);
        await fireLast();
        advance(FOLLOW_UP_MS);
        await fireLast();
        assert.deepEqual([calls.runAll.length, calls.database], [1, 1]);
        assert.equal(timers[timers.length - 1].ms, 300000 - FOLLOW_UP_MS);

        const minute = fakes({ settings: { healthEverySeconds: 60 }, latency: () => 820 });
        minute.recorder.start();
        minute.advance(FIRST_RUN_DELAY_MS);
        await fireLast();
        assert.equal(timers[timers.length - 1].ms, 60000);
        minute.advance(60000);
        await fireLast();
        assert.deepEqual([minute.calls.runAll.length, minute.calls.database], [2, 0], 'at a 1 minute interval the rounds themselves confirm');

        // at a 90 second interval one follow-up fits; a second one would push the next round back, so it is not taken
        const short = fakes({ settings: { healthEverySeconds: 90 }, latency: () => 820 });
        short.recorder.start();
        short.advance(FIRST_RUN_DELAY_MS);
        await fireLast();
        assert.equal(timers[timers.length - 1].ms, FOLLOW_UP_MS);
        short.advance(FOLLOW_UP_MS);
        await fireLast();
        assert.deepEqual([short.calls.runAll.length, short.calls.database], [1, 1]);
        assert.equal(timers[timers.length - 1].ms, 90000 - FOLLOW_UP_MS, 'the next round keeps its own time');
    });
});

test('a follow-up that fires late, after the PC slept, gives way to the full round', async () => {
    await withTimers(async (timers, fireLast) => {
        const { recorder, calls, advance } = fakes({ settings: { healthEverySeconds: 300 }, latency: () => 820 });
        recorder.start();
        advance(FIRST_RUN_DELAY_MS);
        await fireLast();
        assert.equal(timers[timers.length - 1].ms, FOLLOW_UP_MS);
        advance(2 * 60 * 60 * 1000);
        await fireLast();
        assert.deepEqual([calls.runAll.length, calls.database], [2, 0]);
        assert.equal(recorder.runs().some((r) => r.followUp), false);
        assert.equal(timers[timers.length - 1].ms, FOLLOW_UP_MS, 'the wake round was slow too, so it gets its own follow-up');
    });
});

test('the PC clock is set back 2 hours while a follow-up waits: the next round comes after one interval, not after 2 hours', async () => {
    await withTimers(async (timers, fireLast) => {
        const readings = [820, 15];
        const { recorder, calls, advance } = fakes({ settings: { healthEverySeconds: 300 }, latency: () => readings.shift() });
        recorder.start();
        advance(FIRST_RUN_DELAY_MS);
        await fireLast();
        advance(FOLLOW_UP_MS - 2 * 60 * 60 * 1000);
        await fireLast();
        assert.equal(calls.database, 1);
        assert.equal(timers[timers.length - 1].ms, 300000);
    });
});

test('a failed mail login is tried again 5 minutes later with a new login, at most twice', async () => {
    let mail = LOGIN_FAILED;
    const { recorder, calls, advance } = fakes({ email: () => mail });
    // true when the round that runs `after` ms later includes the mail login
    const round = async (after) => {
        advance(after);
        return (await recorder.runNow()).results.some((r) => r.key === 'email');
    };
    assert.equal(await round(0), true);
    assert.equal(await round(EMAIL_RETRY_MS), true, 'first retry');
    assert.equal(await round(EMAIL_RETRY_MS), true, 'second retry');
    assert.equal(await round(EMAIL_RETRY_MS), false, 'then back to every 30 minutes');
    assert.deepEqual(calls.fresh, [false, true, true], 'a retry asks for a new login, not a kept answer');
    assert.equal(await round(EMAIL_EVERY_MS - EMAIL_RETRY_MS), true);
    assert.equal(await round(EMAIL_RETRY_MS), false, 'still failing: no more quick retries');
    mail = EMAIL_OK;
    assert.equal(await round(EMAIL_EVERY_MS - EMAIL_RETRY_MS), true);
    mail = LOGIN_FAILED;
    assert.equal(await round(EMAIL_EVERY_MS), true);
    assert.equal(await round(EMAIL_RETRY_MS), true, 'after a login that worked the retries start again');
    assert.deepEqual(calls.fresh, [false, true, true, false, false, false, true]);
});

test('a mail account that got lost stays down, and an answer that is not known is asked for again in the next round', async () => {
    const gone = { key: 'email', status: 'down', summary: 'The saved mail account is gone', detail: { code: 'gone' }, latencyMs: null };
    const lost = fakes({ email: gone });
    assert.equal((await lost.recorder.runNow()).results.find((r) => r.key === 'email').status, 'down');
    let mail = { key: 'email', status: 'unknown', summary: 'Not checked yet', detail: { code: 'not-checked' }, latencyMs: null };
    const { recorder, calls, advance } = fakes({ email: () => mail });
    for (let round = 1; round <= 8; round++, advance(60 * 1000)) {
        assert.equal((await recorder.runNow()).results.find((r) => r.key === 'email').status, 'unknown');
        assert.equal(calls.email, round);
    }
    mail = EMAIL_OK;
    await recorder.runNow();
    advance(60 * 1000);
    await recorder.runNow();
    assert.equal(calls.email, 9, 'then every 30 minutes again');
    mail = { ...EMAIL_OK, cached: true }; // a page asked up to 5 minutes before
    for (const wait of [EMAIL_EVERY_MS, EMAIL_EVERY_MS - 5 * 60 * 1000]) { advance(wait); await recorder.runNow(); }
    assert.equal(calls.email, 11);
});

test('a mail retry that was waiting when the PC slept runs on the wake round, then once more', async () => {
    const { recorder, calls, advance } = fakes({ email: LOGIN_FAILED });
    const round = async (after) => {
        advance(after);
        return (await recorder.runNow()).results.some((r) => r.key === 'email');
    };
    assert.equal(await round(0), true);
    assert.equal(await round(2 * 60 * 60 * 1000), true, 'the wake round');
    assert.equal(await round(EMAIL_RETRY_MS), true, 'the round after it');
    assert.equal(await round(EMAIL_RETRY_MS), false);
    assert.deepEqual(calls.fresh, [false, true, true]);
});

test('the PC clock is set back an hour: a kiosk server that goes down then is found at the second round, not an hour later', async () => {
    const { detectServices } = require('../../backend/features/aiops/detectors');
    let clock = START;
    let kiosk = 'ok';
    const recorder = createRecorder({
        checks: () => ({ runAll: async () => ({ checkedAt: new Date(clock).toISOString(), checks: [{ key: 'kiosk', status: kiosk, summary: '', latencyMs: null }] }), checkEmail: async () => null }),
        db: () => ({ run: (sql, params, callback) => callback(null) }), now: () => clock
    });
    const found = () => detectServices({ runs: recorder.runs(), now: new Date(clock), sensitivity: 'medium', quiet: false, everySeconds: 300 }).map((one) => one.title);
    const round = async () => { clock += 5 * 60 * 1000; await recorder.runNow(); };
    for (let i = 0; i < 24; i++) await round();
    assert.equal(recorder.runs().length, 24, 'two hours of rounds');
    clock -= 60 * 60 * 1000;
    kiosk = 'down';
    await round();
    assert.equal(recorder.runs().length, 14, 'the 11 rounds dated after this one are gone, the 13 before it stay');
    assert.deepEqual(found(), []);
    await round();
    assert.deepEqual(found(), ['Kiosk server down (2 checks in a row)']);
});

test('a reading taken while a round waits for the mail login stays: only a time later than the PC clock is from before it was set back', async () => {
    await withTimers(async (timers, fireLast) => {
        const wait = () => { let answer; const promise = new Promise((resolve) => { answer = resolve; }); return { promise, answer }; };
        const database = (latencyMs) => ({ key: 'database', status: 'ok', summary: '', latencyMs });
        const [login, reading] = [wait(), wait()];
        let clock = START;
        let logins = 0;
        const recorder = createRecorder({
            checks: () => ({
                runAll: async () => ({ checkedAt: new Date(clock).toISOString(), checks: [database(820)] }),
                checkEmail: () => (++logins === 1 ? null : login.promise), checkDatabase: () => reading.promise
            }),
            db: () => ({ run: (sql, params, callback) => callback(null) }), now: () => clock, getSettings: () => ({ healthEverySeconds: 300 })
        });
        recorder.start();
        await fireLast();
        clock += FOLLOW_UP_MS;
        await fireLast(); // the follow-up reading of the slow round begins
        clock += EMAIL_EVERY_MS;
        const round = recorder.runNow(); // its checks end now, and it waits for the mail login
        await new Promise((resolve) => setImmediate(resolve));
        clock += 2000;
        reading.answer(database(790));
        await new Promise((resolve) => setImmediate(resolve));
        clock += 2000;
        login.answer(EMAIL_OK);
        await round;
        assert.equal(logins, 2);
        assert.deepEqual(recorder.runs().map((r) => [r.followUp === true, r.results[0].latencyMs, (Date.parse(r.at) - START) / 1000]), [[false, 820, 0], [true, 790, 1862], [false, 820, 1860]]);
    });
});

test('the PC clock is set back while a round waits for the mail login: that round is kept, and the next one replaces it', async () => {
    let clock = START;
    const recorder = createRecorder({
        checks: () => ({
            runAll: async () => ({ checkedAt: new Date(clock).toISOString(), checks: [{ key: 'kiosk', status: 'ok', summary: '', latencyMs: null }] }),
            checkEmail: async () => { await new Promise((resolve) => setImmediate(resolve)); clock -= 60 * 60 * 1000; return EMAIL_OK; }
        }),
        db: () => ({ run: (sql, params, callback) => callback(null) }), now: () => clock
    });
    await recorder.runNow();
    assert.equal(recorder.latest('kiosk').status, 'ok', 'the page has the newest result');
    clock += 5 * 60 * 1000;
    await recorder.runNow();
    assert.deepEqual(recorder.runs().map((r) => r.at), [new Date(START - 55 * 60 * 1000).toISOString()]);
});

test('the prune runs once an hour', async () => {
    const { recorder, calls, advance } = fakes();
    const prunes = () => calls.sql.filter((c) => c.sql.startsWith('DELETE FROM')).length;
    await recorder.runNow();
    assert.equal(prunes(), 1);
    advance(5 * 60 * 1000);
    await recorder.runNow();
    assert.equal(prunes(), 1);
    advance(PRUNE_EVERY_MS);
    await recorder.runNow();
    assert.equal(prunes(), 2);
});

test('a result counts as current for two health rounds and a minute, and mail for its 30 minutes on top', () => {
    const { recorder } = fakes({ settings: { healthEverySeconds: 120, retentionDays: 7 } });
    assert.equal(recorder.maxAgeMs('kiosk'), (2 * 120 + 60) * 1000);
    assert.equal(recorder.maxAgeMs('email'), EMAIL_EVERY_MS + (2 * 120 + 60) * 1000);
    // the default interval when the settings give none
    assert.equal(fakes().recorder.maxAgeMs('kiosk'), (2 * 300 + 60) * 1000);
});
// <Jun Kai end>
