// Owner: Role 3, Jun Kai.
// Unit tests for the monitoring while the database hangs, or answers while a statement of the monitoring waits (a
// locked table, no free connection, writes that do not end): the real anomaly engine (engine.js), outage counter
// (outage.js), health recorder (healthRecorder.js) and read guard (core/readGuard.js) on a stand in pool with a clock
// moved by hand. A statement that the stand in holds is answered when the test wakes it, and a write takes effect
// then, as on a real MySQL. Also the words for a check that got no answer in time, and the pause before a check. No
// database is asked. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const incidents = require('../../backend/features/aiops/incidents');
const settings = require('../../backend/features/aiops/settings');
const detectors = require('../../backend/features/aiops/detectors');
const { createRunner } = require('../../backend/features/aiops/engine');
const { createOutage } = require('../../backend/features/aiops/outage');
const { createRecorder } = require('../../backend/features/aiops/healthRecorder');
const { createReadGuard } = require('../../backend/core/readGuard');
const vm = require('vm');

const START = Date.parse('2026-12-23T01:00:00Z'); // 9:00 am in Singapore
const MINUTE = 60 * 1000;
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((resolve) => setImmediate(resolve)); };
const refused = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED', fatal: true });
const lost = () => Object.assign(new Error('Connection lost: The server closed the connection.'), { code: 'PROTOCOL_CONNECTION_LOST', fatal: true });
const WRITE = /^\s*(INSERT|UPDATE|DELETE|REPLACE)/i;
// what a check fails with while the database answers and only a statement of the monitoring waits
const HELD = 'The database answers, but a statement of the monitoring has waited 20 seconds or longer for a locked table or a free connection, so this check did not finish';

// The world of one test. w.db: 'ok', 'hang' (every statement is held, the question of the guard too), 'stuck' (writes
// are held, reads answer), 'busy' (every statement of the pool is held, as when all its connections are in use, and the
// question on its own connection is answered) or 'refuse'. w.lock: the statements of the pool that match it are held.
// w.slowMs: a statement of the pool takes this long, and the question is answered at once. advance() runs the timers of
// the guard at their own times; the engine's own timer is never started here, a test runs each check itself.
// overrides: other fakes for createRunner.
function setup(overrides = {}) {
    let at = START;
    let timers = [];
    const w = {
        db: 'ok', lock: null, slowMs: 0, held: [], sent: 0, downMails: [], backMails: [], sweeps: 0, conf: structuredClone(settings.DEFAULTS), healthRuns: [],
        // slowFixMs: the automatic fixes of a check take this long. mailJob: a fault email job takes 2 seconds to send
        // and then writes to the database; mailEnded counts the jobs that came to an end
        slowFixMs: 0, mailJob: false, mailEnded: 0,
        clockBackMs: 0 // how far the clock of the PC was set back. The timers do not follow it
    };
    const clock = {
        setTimeout(fn, ms) { const timer = { at: at + ms, fn, unref() {} }; timers.push(timer); return timer; },
        clearTimeout(timer) { timers = timers.filter((other) => other !== timer); },
        setImmediate
    };
    const pause = (ms) => new Promise((resolve) => clock.setTimeout(resolve, ms));
    async function advance(ms) {
        const end = at + ms;
        for (;;) {
            await settle();
            const next = timers.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!next) break;
            timers = timers.filter((timer) => timer !== next);
            at = Math.max(at, next.at);
            next.fn();
        }
        at = end;
        await settle();
    }
    // the stand in pool: an answer is the rows of a read, or the effect of a store call
    const answerOf = (params) => (params && typeof params.effect === 'function' ? params.effect() : []);
    // own: the question of the guard, on its own connection. sent counts the statements of the pool
    function ask(sql, params, done, own = false) {
        if (!own) w.sent += 1;
        const text = String(sql);
        if (w.db === 'refuse') return void setImmediate(done, refused());
        const waits = !own && (w.db === 'busy' || (w.db === 'stuck' && WRITE.test(text)) || (w.lock && w.lock.test(text)));
        if (w.db === 'hang' || waits) return void w.held.push({ text, params, done });
        if (!own && w.slowMs) return void clock.setTimeout(() => done(null, answerOf(params)), w.slowMs);
        setImmediate(() => done(null, answerOf(params)));
    }
    const pool = new EventEmitter();
    pool.query = (sql, params, done) => ask(sql, params, done);
    pool.execute = pool.query;
    pool.getConnection = (done) => done(new Error('stand in: no connections'));
    const connect = () => {
        const connection = new EventEmitter();
        connection.stream = { unref() {}, destroy() {} };
        connection.query = (sql, done) => ask(sql, [], done, true);
        return connection;
    };
    const guard = createReadGuard({ pool, connect, now: () => at, timers: clock, log: () => {} });
    const db = {
        all: (sql, params, done) => pool.query(sql, params, (error, rows) => done(error || null, error ? null : rows)),
        get: (sql, params, done) => pool.query(sql, params, (error, rows) => done(error || null, error ? null : rows[0] || null)),
        run: (sql, params, done) => pool.query(sql, params, (error) => done.call({ lastID: null, changes: error ? 0 : 1 }, error || null)),
        round: guard.round, late: guard.late, answers: guard.answers
    };
    // every call of the incident store is one statement, as with the SQL store: its effect lands with the answer
    const memory = incidents.memoryStore();
    const WRITES = ['insert', 'update', 'addEvent', 'deleteByFingerprintPrefix', 'prune'];
    const store = new Proxy(memory, {
        get: (target, key) => (typeof target[key] !== 'function' ? target[key] : (...args) => new Promise((resolve, reject) => {
            const params = Object.assign([], { effect: () => target[key](...args) });
            pool.query(`${WRITES.includes(String(key)) ? 'UPDATE' : 'SELECT'} stand_in /* store.${String(key)} */`, params, (error, value) => (error ? reject(error) : resolve(value)));
        }))
    });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-hang-'));
    const outageFile = path.join(dir, 'aiops-outage.json');
    const runner = createRunner({
        db: () => db,
        store: () => store,
        recorder: () => ({ start() {}, runs: () => w.healthRuns.slice(), latest: () => null, getStatus: () => ({ lastRunAt: null, lastError: null, runCount: 0 }) }),
        hardware: () => ({ read: () => ({ intervalSeconds: 60 }) }),
        control: () => ({ readModeConfig: () => ({ mode: 'manual', kioskClosed: null }), readSchedulesConfig: () => ({ schedules: [] }) }),
        env: () => ({}),
        tabletNames: () => ({ all: () => ({}) }),
        settings: () => w.conf,
        audit: () => {},
        files: () => [path.join(dir, 'app-events-server.jsonl'), path.join(dir, 'app-events-kiosk.jsonl')],
        now: () => new Date(at - w.clockBackMs),
        outage: () => createOutage({ file: outageFile }),
        restarts: () => ({ pending: () => false }),
        putBacks: () => ({ pending: () => false }),
        programmes: async () => [],
        localAiOn: () => false,
        advisor: () => ({ sweep: async () => 0, getStatus: () => ({}) }),
        fixer: () => ({ sweep: async () => { if (w.slowFixMs) await pause(w.slowFixMs); return 0; } }),
        faultMail: () => ({
            async sweep() {
                w.sweeps += 1;
                if (!w.mailJob) return;
                await pause(2000);
                try {
                    await new Promise((resolve, reject) => db.run('UPDATE stand_in /* fault email sent */', [], (error) => (error ? reject(error) : resolve())));
                } finally { w.mailEnded += 1; }
            },
            outageDown: async (outage) => { w.downMails.push({ at, since: outage.since }); },
            outageBack: (record) => { w.backMails.push({ at, since: record.since, until: record.until }); }
        }),
        ...overrides
    });
    return {
        w, runner, memory, db, guard, outageFile, advance,
        now: () => at,
        // the PC sleeps: the clock jumps and no timer runs in between
        sleep(ms) { at += ms; },
        // what the next check would fail with because a statement is still out, or null (the question gets 3 seconds)
        async late() { const asked = guard.late(); await advance(3000); return asked; },
        // one check, as the timer would start it: what it gave, or the error it ended with
        async check(waitMs = 1000, options) {
            const answer = runner.runNow(options).then((result) => result, (error) => error);
            await advance(waitMs);
            return Promise.race([answer, new Promise((resolve) => setImmediate(resolve, 'still running'))]);
        },
        // the file of the outage counter, which is only written once a failed check counted
        outage: () => (fs.existsSync(outageFile) ? JSON.parse(fs.readFileSync(outageFile, 'utf8')) : { current: null, finished: [] }),
        // the database goes on: every held statement gets its answer, or the error of a connection that was closed
        async wake(how = 'answers') {
            w.db = 'ok';
            for (const job of w.held.splice(0)) job.done(...(how === 'reset' ? [lost()] : [null, answerOf(job.params)]));
            await settle();
        },
        cleanup: () => fs.rmSync(dir, { recursive: true, force: true })
    };
}

test('a database that hangs: each check ends, counts as a failed database check, and one incident says from when to when', async () => {
    const s = setup();
    try {
        // ten quiet minutes first, so the start grace is over
        for (let i = 0; i < 10; i++) { await s.advance(MINUTE - 1000); assert.equal((await s.check()).skipped, null); }
        const hangFrom = s.now();
        s.w.db = 'hang';
        await s.advance(MINUTE - 1000);
        const firstAt = s.now();
        const first = s.runner.runNow().then((result) => result, (error) => error);
        await s.advance(7999);
        assert.equal(s.runner.getStatus().lastError, null, 'the first check is still waiting one millisecond before its limit');
        await s.advance(1);
        const error = await first;
        assert.equal(error.message, 'The database did not answer within 8 seconds');
        assert.equal(error.code, 'ETIMEDOUT');
        assert.equal(s.runner.getStatus().lastError, 'The database did not answer within 8 seconds');
        assert.deepEqual([s.outage().current.failures, s.outage().current.timedOut, s.outage().current.waitedMs], [1, 1, 8000]);
        assert.equal(s.w.downMails.length, 0, 'one failed check is not an outage yet');

        // the next checks start on time, send nothing after the statements that wait, and end at once
        const sentBefore = s.w.sent;
        await s.advance(MINUTE - 8000 - 1000);
        const second = await s.check();
        assert.ok(second instanceof Error, 'the second check ended, with an error');
        assert.equal(second.code, 'ETIMEDOUT');
        assert.equal(s.w.sent, sentBefore, 'nothing was sent to the pool');
        assert.equal(s.outage().current.failures, 2);
        assert.deepEqual(s.w.downMails.map((mail) => mail.since), [firstAt], 'the fault email is asked for after the second failed check, with the start of the first');
        for (let i = 0; i < 8; i++) { await s.advance(MINUTE - 1000); assert.ok((await s.check()) instanceof Error); }
        assert.equal(s.w.sent, sentBefore, 'ten minutes of a hang left nothing new in the pool');
        assert.equal((await s.memory.list({ status: 'all' })).length, 0, 'nothing can be saved while it hangs');

        // the database goes on: the first check that reaches it writes the outage, with the times it measured
        await s.wake();
        await s.advance(MINUTE - 1000);
        const backAt = s.now();
        const good = await s.check();
        assert.equal(good.skipped, null, 'the check after the hang is a normal one');
        const rows = await s.memory.list({ status: 'all' });
        assert.equal(rows.length, 1);
        const [row] = rows;
        assert.equal(row.title, 'Database not answering for about 10 minutes');
        assert.equal(row.status, 'resolved');
        assert.equal(Date.parse(row.opened_at), firstAt);
        assert.equal(Date.parse(row.resolved_at), backAt);
        assert.ok(firstAt - hangFrom <= MINUTE, 'the incident begins at the first check after the hang began');
        assert.match(row.explanation, /^The anomaly detection got no answer from the MySQL database from 9:10 am to 9:20 am Singapore time \(10 failed checks\)\. Each of these checks ended because the database did not answer in time \(the longest wait for an answer was 9 minutes\)\./);
        assert.doesNotMatch(`${row.title} ${row.explanation}`, /down|could not reach/i);
        assert.equal(row.evidence.timedOut, 10);
        assert.deepEqual(s.w.backMails, [{ at: backAt, since: firstAt, until: backAt }]);
        assert.equal(s.outage().current, null);
        assert.equal(await s.late(), null, 'no statement is left out');
    } finally { s.cleanup(); }
});

test('a database that refuses the connection keeps its words (the control)', async () => {
    const s = setup();
    try {
        for (let i = 0; i < 10; i++) { await s.advance(MINUTE - 1000); await s.check(); }
        s.w.db = 'refuse';
        for (let i = 0; i < 3; i++) { await s.advance(MINUTE - 1000); assert.equal((await s.check()).code, 'ECONNREFUSED'); }
        assert.equal('timedOut' in s.outage().current, false, 'a refused connection is not a time limit');
        s.w.db = 'ok';
        await s.advance(MINUTE - 1000);
        await s.check();
        const [row] = await s.memory.list({ status: 'all' });
        assert.equal(row.title, 'Database down for about 3 minutes');
        assert.match(row.explanation, /^The anomaly detection could not reach the MySQL database from 9:10 am to 9:13 am Singapore time \(3 failed checks\)\. Feedback,/);
        assert.equal('timedOut' in row.evidence, false);
    } finally { s.cleanup(); }
});

test('writes that never end, while the database answers: the health round ends, no check counts as an outage, and nothing is saved twice', async () => {
    const s = setup();
    const results = [{ key: 'kiosk', label: 'Kiosk server', status: 'ok', summary: 'Reachable, 3 ms', detail: {}, latencyMs: 3 }];
    const recorder = createRecorder({
        checks: () => ({ runAll: async () => ({ checkedAt: 'not a time', checks: results }), checkEmail: async () => null }),
        db: () => s.db, now: () => s.now(), getSettings: () => s.w.conf
    });
    try {
        for (let i = 0; i < 10; i++) { await s.advance(MINUTE - 1000); await s.check(); }
        s.w.db = 'stuck';
        // the round measures, keeps its results, and its INSERT is held
        const roundAt = s.now();
        const round = recorder.runNow();
        await s.advance(19999);
        assert.equal(recorder.getStatus().lastError, null, 'the INSERT is still waited for');
        await s.advance(1);
        const entry = await round;
        assert.equal(entry.at, new Date(roundAt).toISOString(), 'the round is dated when it measured, not 20 seconds later when its INSERT was given up');
        assert.equal(recorder.runs().length, 1, 'the results stay in memory');
        assert.equal(recorder.getStatus().lastError, HELD);
        assert.equal(s.w.held.length, 1);

        // the next round is not blocked: it runs, and its INSERT is not sent after the one that waits
        const sentBefore = s.w.sent;
        const second = recorder.runNow();
        await s.advance(40000); // time enough for two more writes to be given up, if they had been sent
        assert.ok((await second) && recorder.runs().length === 2, 'a second round ran while the first INSERT is still out');
        assert.equal(s.w.held.length, 1, 'no second INSERT waits in the pool');
        assert.equal(s.w.sent, sentBefore, 'nothing of the second round reached the pool');

        // the anomaly check fails and says why, but the database answers: no outage is counted and no email asked for
        const sweeps = s.w.sweeps;
        for (let i = 0; i < 30; i++) {
            await s.advance(MINUTE - 1000);
            const failed = await s.check();
            assert.deepEqual([failed.message, failed.held, failed.code], [HELD, true, undefined]);
        }
        assert.equal(s.runner.getStatus().lastError, HELD, 'System Health says what holds the checks');
        assert.deepEqual(s.outage(), { current: null, finished: [] });
        assert.deepEqual([s.w.downMails.length, s.w.sweeps - sweeps], [0, 0], 'no fault email, and no email job is sent after the statement that waits');
        assert.equal(s.w.held.length, 1, 'half an hour later still one statement waits, not one for each check');
        assert.equal(s.w.sent, sentBefore, 'and no check sent anything to the pool');

        // writes work again: the held INSERT lands, the checks go on, and no incident says the database was away
        await s.wake();
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).skipped, null);
        assert.equal(s.runner.getStatus().lastError, null);
        assert.deepEqual(await s.memory.list({ status: 'all' }), []);
        assert.equal(s.w.backMails.length, 0);
    } finally { s.cleanup(); }
});

test('a write of the check itself that never ends is given up after 20 seconds and is not sent again', async () => {
    const s = setup();
    try {
        for (let i = 0; i < 10; i++) { await s.advance(MINUTE - 1000); await s.check(); }
        // the kiosk server is down in the last two health rounds, so the next check has an incident to save
        const down = (at) => ({ at: new Date(at).toISOString(), results: [{ key: 'kiosk', status: 'down', latencyMs: 3, summary: 'Not reachable', detail: {} }] });
        s.w.healthRuns = [down(s.now() - 6 * MINUTE), down(s.now() - MINUTE)];
        s.w.db = 'stuck';
        await s.advance(MINUTE - 1000);
        const first = s.runner.runNow().then((result) => result, (error) => error);
        await s.advance(20000);
        assert.equal((await first).message, HELD);
        assert.deepEqual(s.w.held.map((job) => job.text), ['UPDATE stand_in /* store.insert */']);
        for (let i = 0; i < 5; i++) { await s.advance(MINUTE - 1000); assert.equal((await s.check()).message, HELD); }
        assert.equal(s.w.held.length, 1, 'the INSERT of the incident was sent once');
        // it lands when the database goes on: the next check finds that incident and opens no second one
        await s.wake();
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).skipped, null);
        const rows = await s.memory.list({ status: 'all' });
        assert.deepEqual(rows.map((row) => row.fingerprint), ['services:down:kiosk'], 'one incident, and none about the database, which answered all the time');
        assert.match(rows.find((row) => row.fingerprint === 'services:down:kiosk').explanation, /in the last 2 runs, since 9:04 am Singapore time/, 'the time it was measured, not the time the database went on');
    } finally { s.cleanup(); }
});

test('a hang that ends with a restart of MySQL (every held statement gets a lost connection) leaves nothing waiting', async () => {
    const s = setup();
    try {
        for (let i = 0; i < 10; i++) { await s.advance(MINUTE - 1000); await s.check(); }
        s.w.db = 'hang';
        await s.advance(MINUTE - 1000);
        await s.check(8000);
        for (let i = 0; i < 2; i++) { await s.advance(MINUTE - 1000); await s.check(); }
        assert.equal(s.outage().current.failures, 3, 'each of the three checks counted while it hung');
        await s.wake('reset');
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).skipped, null);
        const rows = await s.memory.list({ status: 'all' }), { since, until } = rows[0].evidence;
        assert.deepEqual([since.slice(11, 19), until.slice(11, 19)], ['01:10:59', '01:14:06']);
        assert.deepEqual(rows.map((row) => row.title), ['Database not answering for about 4 minutes'], 'counted between the two times as the page shows them');
        assert.equal(await s.late(), null);
    } finally { s.cleanup(); }
});

test('a shorter check interval set a while after the last check is not taken for a wake up, and a real pause still is', async () => {
    const s = setup();
    try {
        s.w.conf.intervalSeconds = 600;
        s.runner.start();
        // 20 minutes after the start the hardware rules are no longer left to settle
        await s.advance(20 * MINUTE);
        assert.notEqual((await s.check()).states.spike, 'muted');
        // 8 minutes later an admin sets 60 seconds: the check that follows comes 8 minutes after the last one, which is
        // longer than the pause allowed for 60 seconds (5 minutes), but nothing slept
        await s.advance(8 * MINUTE);
        s.w.conf.intervalSeconds = 60;
        s.runner.applySettings(s.w.conf);
        await s.advance(4000);
        const after = await s.check();
        assert.notEqual(after.states.spike, 'muted', 'no "The PC started or woke up" after a change of the interval');
        // the control: 8 minutes with no check and no change is a pause
        await s.advance(8 * MINUTE);
        const woke = await s.check();
        assert.equal(woke.states.spike, 'muted');
        assert.match(woke.notes.spike, /^The PC started or woke up 0 min ago/);
    } finally { s.cleanup(); }
});

test('a shorter check interval set during an outage does not cut the outage into two', async () => {
    const s = setup();
    try {
        s.w.conf.intervalSeconds = 600;
        s.runner.start();
        await s.advance(20 * MINUTE);
        await s.check();
        s.w.db = 'refuse';
        const failedAt = [];
        for (let i = 0; i < 3; i++) { await s.advance(10 * MINUTE - 1000); failedAt.push(s.now()); assert.ok((await s.check()) instanceof Error); }
        await s.advance(8 * MINUTE);
        s.w.conf.intervalSeconds = 60;
        s.runner.applySettings(s.w.conf);
        await s.advance(4000);
        assert.ok((await s.check()) instanceof Error);
        assert.equal(s.outage().current.failures, 4, 'the same outage goes on');
        assert.deepEqual(s.outage().finished, []);
        s.w.db = 'ok';
        await s.advance(MINUTE - 1000);
        const backAt = s.now();
        assert.equal((await s.check()).skipped, null);
        const rows = await s.memory.list({ status: 'all' });
        assert.equal(rows.length, 1);
        assert.deepEqual([Date.parse(rows[0].opened_at), Date.parse(rows[0].resolved_at)], [failedAt[0], backAt]);
        assert.deepEqual((await s.memory.events(rows[0].id)).map((event) => event.type), ['opened', 'resolved'], 'one outage, not two');
        assert.equal(rows[0].evidence.runs, 4);
    } finally { s.cleanup(); }
});

test('a check that took long is not taken for a wake up: the pause counts from its end', async () => {
    const s = setup();
    try {
        s.runner.start();
        await s.advance(20 * MINUTE);
        assert.notEqual((await s.check()).states.spike, 'muted');
        // the fixes of one check take 4 and a half minutes. The next check starts 5 and a half minutes after the long one
        // started, which is longer than the pause allowed between two checks (5 minutes), but only one after it ended
        s.w.slowFixMs = 4.5 * MINUTE;
        const long = s.runner.runNow();
        await s.advance(4.5 * MINUTE);
        assert.equal((await long).skipped, null);
        s.w.slowFixMs = 0;
        await s.advance(MINUTE - 1000);
        assert.notEqual((await s.check()).states.spike, 'muted', 'the next check came a minute after the end of the long one');
    } finally { s.cleanup(); }
});

test('a fault email job that goes on after its check is a round of its own, so its statement ends too', async () => {
    const s = setup();
    try {
        for (let i = 0; i < 10; i++) { await s.advance(MINUTE - 1000); await s.check(); }
        s.w.mailJob = true;
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).skipped, null, 'the check itself is over');
        // while the email is being sent the database stops ending writes, and then the job writes
        s.w.db = 'stuck';
        await s.advance(1000);
        assert.deepEqual(s.w.held.map((job) => job.text), ['UPDATE stand_in /* fault email sent */']);
        await s.advance(19999);
        assert.equal(s.w.mailEnded, 0, 'still waited for one millisecond before the limit');
        await s.advance(1);
        assert.equal(s.w.mailEnded, 1, 'the job ended, so the next fault emails are not held back by it');
        assert.equal((await s.late()).message, HELD, 'the next check waits for that write, and the database answers');
    } finally { s.cleanup(); }
});

test('a follow up reading of the database whose INSERT never ends does not hold back the next health round', async (t) => {
    const s = setup();
    // the recorder plans with the timers of Node, which this test moves together with the clock of the guard
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const both = async (ms) => { await s.advance(ms); t.mock.timers.tick(ms); await settle(); await s.advance(0); };
    const database = (latencyMs) => ({ key: 'database', label: 'MySQL database', status: 'ok', summary: `MySQL 8.4 answered in ${latencyMs} ms`, detail: {}, latencyMs });
    const recorder = createRecorder({
        checks: () => ({ runAll: async () => ({ checkedAt: new Date(s.now()).toISOString(), checks: [database(800)] }), checkDatabase: async () => database(3), checkEmail: async () => null }),
        db: () => s.db, now: () => s.now(), getSettings: () => s.w.conf
    });
    try {
        recorder.start();
        await both(20000);
        assert.equal(recorder.runs().length, 1, 'the first round ran, with a slow database answer');
        s.w.db = 'stuck';
        await both(60000);
        assert.deepEqual(recorder.runs().map((run) => run.followUp === true), [false, true], 'the follow up reading was taken a minute later');
        assert.equal(s.w.held.length, 1, 'and its INSERT waits');
        await both(20000);
        await both(300000 - 80000);
        assert.equal(recorder.runs().filter((run) => !run.followUp).length, 2, 'the next round ran on time, 5 minutes after the first');
    } finally { t.mock.timers.reset(); s.cleanup(); }
});

test('a shorter check interval set just before the database answers again keeps the end of the outage known', async () => {
    const s = setup();
    try {
        s.w.conf.intervalSeconds = 600;
        s.runner.start();
        await s.advance(20 * MINUTE);
        await s.check();
        s.w.db = 'refuse';
        for (let i = 0; i < 2; i++) { await s.advance(10 * MINUTE - 1000); assert.ok((await s.check()) instanceof Error); }
        // 8 minutes after the last failed check the database is back and an admin sets 60 seconds. The first check after
        // that comes more than the 5 minutes allowed for 60 seconds after the last failed one, but the engine never slept
        await s.advance(8 * MINUTE);
        s.w.db = 'ok';
        s.w.conf.intervalSeconds = 60;
        s.runner.applySettings(s.w.conf);
        await s.advance(4000);
        assert.equal((await s.check()).skipped, null);
        const [row] = await s.memory.list({ status: 'all' });
        assert.equal(row.title, 'Database down for about 18 minutes', 'the end is the first good check, not "last failed check"');
        assert.equal(row.evidence.endKnown, true);
    } finally { s.cleanup(); }
});

// The two reasons a check ends without its work: the database is silent (an outage), or it answers and a statement of
// the monitoring is held (no outage). The next tests give it locks, a pool with no free connection and slow statements.
const tenQuietMinutes = async (s) => { for (let i = 0; i < 10; i++) { await s.advance(MINUTE - 1000); await s.check(); } };

test('a table locked for 90 seconds, or a pool with no free connection, is no outage: no email, no incident, and the status says why', async () => {
    const cases = [
        ['a lock on hardware_samples', (s) => { s.w.lock = /hardware_samples/; }, (s) => { s.w.lock = null; }],
        ['no free connection', (s) => { s.w.db = 'busy'; }, () => {}]
    ];
    for (const [what, begin, end] of cases) {
        const s = setup();
        try {
            await tenQuietMinutes(s);
            begin(s);
            await s.advance(MINUTE - 1000);
            const first = s.runner.runNow().then((result) => result, (error) => error);
            await s.advance(19999);
            assert.equal(s.runner.getStatus().lastError, null, `${what}: still waited for one millisecond before the 20 seconds`);
            await s.advance(1);
            const error = await first;
            assert.deepEqual([error.message, error.held, error.code], [HELD, true, undefined], what);
            assert.equal(s.runner.getStatus().lastError, HELD, what);
            // a minute after the first check began: its statements are still out, and the database answers the question
            const sent = s.w.sent, sweeps = s.w.sweeps;
            await s.advance(MINUTE - 20000 - 1000);
            assert.equal((await s.check()).message, HELD, what);
            assert.equal(s.w.sent, sent, `${what}: the second check sent nothing after the statements that wait`);
            assert.deepEqual(s.outage(), { current: null, finished: [] }, `${what}: no failed check was counted`);
            assert.deepEqual([s.w.downMails.length, s.w.sweeps - sweeps], [0, 0], `${what}: no fault email, and no email job behind the lock`);
            // 90 seconds after it began the wait is over: the statements get their answers, and the checks go on
            await s.advance(30000 - 1000);
            end(s);
            await s.wake();
            await s.advance(30000);
            assert.equal((await s.check()).skipped, null, what);
            assert.equal(s.runner.getStatus().lastError, null, what);
            assert.deepEqual(await s.memory.list({ status: 'all' }), [], `${what}: no incident`);
            assert.deepEqual([s.w.downMails.length, s.w.backMails.length], [0, 0], what);
            assert.equal(await s.late(), null, what);
        } finally { s.cleanup(); }
    }
});

test('statements that take 25 seconds for 7 minutes, while the question is answered at once, are no outage', async () => {
    const s = setup();
    try {
        await tenQuietMinutes(s);
        s.w.slowMs = 25000;
        for (let i = 0; i < 7; i++) {
            await s.advance(MINUTE - (i ? 20000 : 1000));
            const failed = await s.check(20000);
            assert.deepEqual([failed.message, failed.held], [HELD, true], `check ${i + 1}`);
        }
        assert.deepEqual(s.outage(), { current: null, finished: [] });
        assert.equal(s.w.downMails.length, 0);
        s.w.slowMs = 0;
        await s.advance(MINUTE - 20000);
        assert.equal((await s.check()).skipped, null);
        assert.deepEqual(await s.memory.list({ status: 'all' }), []);
        assert.equal(s.w.backMails.length, 0);
    } finally { s.cleanup(); }
});

test('a lock, and then the database stops answering: the outage is counted from the first check whose question got no answer', async () => {
    const s = setup();
    try {
        await tenQuietMinutes(s);
        s.w.lock = /hardware_samples/;
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check(20000)).message, HELD);
        for (let i = 0; i < 2; i++) { await s.advance(MINUTE - 1000); assert.equal((await s.check()).message, HELD); }
        assert.deepEqual(s.outage(), { current: null, finished: [] }, 'three minutes of a lock counted nothing');
        // MySQL freezes: the reads are still out, and now the question gets no answer either
        s.w.db = 'hang';
        await s.advance(MINUTE - 1000);
        const silentAt = s.now();
        const silent = await s.check(3000);
        assert.deepEqual([silent.message, silent.code, silent.held], ['The database has not yet answered a statement of an earlier check', 'ETIMEDOUT', undefined]);
        assert.deepEqual([s.outage().current.since, s.outage().current.failures, s.outage().current.timedOut], [silentAt, 1, 1]);
        await s.advance(MINUTE - 3000);
        assert.equal((await s.check()).code, 'ETIMEDOUT');
        assert.deepEqual(s.w.downMails.map((mail) => mail.since), [silentAt], 'the fault email is asked for after the second check with no answer');
        for (let i = 0; i < 3; i++) { await s.advance(MINUTE - 1000); assert.equal((await s.check()).code, 'ETIMEDOUT'); }
        // MySQL goes on and the lock is gone
        s.w.lock = null;
        await s.wake();
        await s.advance(MINUTE - 1000);
        const backAt = s.now();
        assert.equal((await s.check()).skipped, null);
        const rows = await s.memory.list({ status: 'all' });
        assert.deepEqual(rows.map((row) => row.title), ['Database not answering for about 5 minutes']);
        assert.deepEqual([Date.parse(rows[0].opened_at), Date.parse(rows[0].resolved_at), rows[0].evidence.runs], [silentAt, backAt, 5], 'the three checks of the lock are no part of it');
    } finally { s.cleanup(); }
});

test('the database answers again while a write of the monitoring is still out: the outage ends at that check, and is written when the write is back', async () => {
    const s = setup();
    try {
        await tenQuietMinutes(s);
        const down = (at) => ({ at: new Date(at).toISOString(), results: [{ key: 'kiosk', status: 'down', latencyMs: 3, summary: 'Not reachable', detail: {} }] });
        s.w.healthRuns = [down(s.now() - 6 * MINUTE), down(s.now() - MINUTE)];
        // the INSERT of the kiosk incident is held, then MySQL freezes for three checks
        s.w.db = 'stuck';
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check(20000)).message, HELD);
        s.w.db = 'hang';
        await s.advance(MINUTE - 1000);
        const silentAt = s.now();
        assert.equal((await s.check(3000)).code, 'ETIMEDOUT');
        for (let i = 0; i < 2; i++) { await s.advance(MINUTE - 1000); assert.equal((await s.check()).code, 'ETIMEDOUT'); }
        const asked = s.w.downMails.length;
        assert.deepEqual([s.outage().current.failures, asked], [3, 2], 'the fault email was asked for at the second and the third check');
        // MySQL answers again, but the INSERT of the incident still waits (writes are stuck)
        s.w.db = 'stuck';
        const question = s.w.held.find((job) => job.text === 'SELECT 1');
        s.w.held = s.w.held.filter((job) => job !== question);
        question.done(null, []);
        await s.advance(MINUTE - 1000);
        const answeredAt = s.now();
        assert.equal((await s.check()).message, HELD);
        assert.equal(s.outage().current, null, 'the outage is over: the database answered');
        assert.deepEqual(s.outage().finished.map((outage) => [outage.since, outage.until, outage.endKnown, outage.failures]), [[silentAt, answeredAt, true, 3]]);
        for (let i = 0; i < 3; i++) { await s.advance(MINUTE - 1000); assert.equal((await s.check()).message, HELD); }
        assert.deepEqual([s.outage().finished.length, s.w.downMails.length, s.w.backMails.length], [1, asked, 0], 'held checks add nothing to it, and it waits to be saved');
        await s.wake();
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).skipped, null);
        const rows = await s.memory.list({ status: 'all' });
        const outage = rows.find((row) => row.fingerprint === 'services:down:database');
        assert.deepEqual(rows.map((row) => row.fingerprint).sort(), ['services:down:database', 'services:down:kiosk']);
        assert.deepEqual([outage.title, Date.parse(outage.opened_at), Date.parse(outage.resolved_at)], ['Database not answering for about 3 minutes', silentAt, answeredAt]);
        assert.deepEqual(s.w.backMails.map((mail) => [mail.since, mail.until]), [[silentAt, answeredAt]]);
    } finally { s.cleanup(); }
});

test('a held check that ends an outage keeps its end known when a shorter check interval was set just before it', async () => {
    const s = setup();
    try {
        s.w.conf.intervalSeconds = 600;
        s.runner.start();
        await s.advance(20 * MINUTE);
        await s.check();
        const down = (at) => ({ at: new Date(at).toISOString(), results: [{ key: 'kiosk', status: 'down', latencyMs: 3, summary: 'Not reachable', detail: {} }] });
        s.w.healthRuns = [down(s.now() - 6 * MINUTE), down(s.now() - MINUTE)];
        // the INSERT of the kiosk incident is held, then MySQL freezes for two checks
        s.w.db = 'stuck';
        await s.advance(10 * MINUTE - 1000);
        assert.equal((await s.check(20000)).message, HELD);
        s.w.db = 'hang';
        for (let i = 0; i < 2; i++) { await s.advance(10 * MINUTE - 1000); assert.equal((await s.check(3000)).code, 'ETIMEDOUT'); }
        const lastFailedAt = s.outage().current.lastFailedAt;
        // 8 minutes after the last failed check MySQL answers again, the INSERT still waits, and an admin sets 60
        // seconds. The next check comes more than the 5 minutes allowed for 60 seconds after the last failed one, but
        // the engine never slept
        await s.advance(8 * MINUTE);
        s.w.db = 'stuck';
        // a question is asked anew after 10 minutes, so more than one is out
        const questions = s.w.held.filter((job) => job.text === 'SELECT 1');
        s.w.held = s.w.held.filter((job) => !questions.includes(job));
        for (const question of questions) question.done(null, []);
        s.w.conf.intervalSeconds = 60;
        s.runner.applySettings(s.w.conf);
        await s.advance(4000);
        assert.equal((await s.check()).message, HELD);
        const [outage] = s.outage().finished;
        assert.equal(s.outage().current, null);
        assert.ok(outage.until - lastFailedAt > 5 * MINUTE, 'the held check came after a pause longer than the one allowed now');
        assert.equal(outage.endKnown, true, 'the end is the check that found the database answering, not "last failed check"');
    } finally { s.cleanup(); }
});

test('one failed check with no answer, then a held one: too few to count, so it is dropped and no email follows', async () => {
    const s = setup();
    try {
        await tenQuietMinutes(s);
        s.w.db = 'hang';
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check(8000)).message, 'The database did not answer within 8 seconds');
        assert.equal(s.outage().current.failures, 1);
        // the question is answered, the statements of the first check are not
        s.w.db = 'busy';
        const question = s.w.held.find((job) => job.text === 'SELECT 1');
        s.w.held = s.w.held.filter((job) => job !== question);
        question.done(null, []);
        // the extra check after a return neither counts a failed check nor drops one, only the regular ones do
        assert.equal((await s.check(1000, { extra: true })).message, HELD);
        assert.equal(s.outage().current.failures, 1);
        await s.advance(MINUTE - 2000);
        assert.equal((await s.check()).message, HELD);
        assert.deepEqual(s.outage(), { current: null, finished: [] });
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).message, HELD);
        assert.equal(s.w.downMails.length, 0, 'a silent check and a held check are never added up');
    } finally { s.cleanup(); }
});

test('a lock of 16 minutes: the reads of the first check stay counted, so no later check sends more reads after them', async () => {
    const s = setup();
    try {
        await tenQuietMinutes(s);
        s.w.lock = /hardware_samples/;
        await s.advance(MINUTE - 1000);
        assert.ok((await s.check(20000)) instanceof Error);
        const waiting = s.w.held.length;
        assert.equal(waiting, 6, 'the six reads of hardware_samples');
        for (let i = 0; i < 16; i++) { await s.advance(MINUTE - 1000); assert.ok((await s.check()) instanceof Error); }
        assert.equal(s.w.held.length, waiting, 'after 16 minutes the same six reads wait, each on its connection, and not six more');
        assert.equal((await s.late()).message, HELD);
        s.w.lock = null;
        await s.wake();
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).skipped, null);
        assert.deepEqual(await s.memory.list({ status: 'all' }), []);
    } finally { s.cleanup(); }
});

test('an outage that is over is kept while its incident cannot be saved because a write waits', async () => {
    const s = setup();
    try {
        await tenQuietMinutes(s);
        s.w.db = 'refuse';
        const downAt = [];
        for (let i = 0; i < 3; i++) { await s.advance(MINUTE - 1000); downAt.push(s.now()); assert.equal((await s.check()).code, 'ECONNREFUSED'); }
        // MySQL is back, but its writes do not end: the first check that reaches it cannot save the outage
        s.w.db = 'stuck';
        await s.advance(MINUTE - 1000);
        const backAt = s.now();
        assert.equal((await s.check(20000)).message, HELD);
        assert.deepEqual(s.outage().finished.map((outage) => [outage.since, outage.until, outage.endKnown]), [[downAt[0], backAt, true]], 'the outage is still there to be saved');
        assert.equal(s.w.backMails.length, 0, 'and no email says it is over before it is saved');
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).message, HELD);
        await s.wake();
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).skipped, null);
        const rows = await s.memory.list({ status: 'all' });
        assert.deepEqual(rows.map((row) => row.title), ['Database down for about 3 minutes']);
        assert.deepEqual((await s.memory.events(rows[0].id)).map((event) => event.type), ['opened', 'resolved'], 'saved once, with its history');
        assert.deepEqual(s.w.backMails.map((mail) => mail.since), [downAt[0]]);
        assert.deepEqual(s.outage(), { current: null, finished: [] });
    } finally { s.cleanup(); }
});

test('a hang, then MySQL is stopped and refuses the connection: the later checks carry the refusal, and the incident tells the two apart', async () => {
    const s = setup();
    try {
        await tenQuietMinutes(s);
        s.w.db = 'hang';
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check(8000)).message, 'The database did not answer within 8 seconds');
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).code, 'ETIMEDOUT');
        // MySQL is ended: every statement that waited gets a lost connection, and a new connection is refused
        s.w.db = 'refuse';
        for (const job of s.w.held.splice(0)) job.done(lost());
        const errors = [];
        for (let i = 0; i < 3; i++) { await s.advance(MINUTE - 1000); errors.push(await s.check()); }
        assert.deepEqual(errors.map((error) => [error.message, error.code]), Array(3).fill(['connect ECONNREFUSED 127.0.0.1:3306', 'ECONNREFUSED']));
        assert.equal(new Set(errors).size, 3, 'each check has an error of its own');
        assert.deepEqual([s.outage().current.failures, s.outage().current.timedOut, s.outage().current.code], [5, 2, 'ECONNREFUSED']);
        s.w.db = 'ok';
        await s.advance(MINUTE - 1000);
        assert.equal((await s.check()).skipped, null);
        const [row] = await s.memory.list({ status: 'all' });
        assert.match(row.explanation, /\(5 failed checks\)\. 2 of these checks ended because the database did not answer in time \(the longest wait for an answer was 67 seconds\); in the others the connection to the database failed\./);
        assert.equal(row.evidence.timedOut, 2);
    } finally { s.cleanup(); }
});

test('a refused connection, then a hang: the checks of the hang are time limits again', async () => {
    const s = setup();
    try {
        await tenQuietMinutes(s);
        s.w.db = 'refuse';
        for (let i = 0; i < 2; i++) { await s.advance(MINUTE - 1000); assert.equal((await s.check()).code, 'ECONNREFUSED'); }
        s.w.db = 'hang';
        await s.advance(MINUTE - 1000);
        const first = await s.check(8000);
        assert.deepEqual([first.message, first.code], ['The database did not answer within 8 seconds', 'ETIMEDOUT']);
        await s.advance(MINUTE - 8000);
        const second = await s.check();
        assert.deepEqual([second.message, second.code], ['The database has not yet answered a statement of an earlier check', 'ETIMEDOUT']);
        assert.deepEqual([s.outage().current.failures, s.outage().current.timedOut], [4, 2]);
    } finally { s.cleanup(); }
});

test('a sleep of the PC that begins while a check is in flight is noticed as a wake up', async () => {
    const s = setup();
    try {
        s.runner.start();
        await s.advance(20 * MINUTE);
        assert.notEqual((await s.check()).states.spike, 'muted');
        // a read of the next check takes 5 seconds, and 2 seconds into it the PC sleeps for 8 hours
        await s.advance(MINUTE - 1000);
        s.w.slowMs = 5000;
        const inFlight = s.runner.runNow().then((result) => result, (error) => error);
        await s.advance(2000);
        s.sleep(8 * 60 * MINUTE);
        await s.advance(10000);
        assert.equal((await inFlight).skipped, null, 'the check that was in flight ended after the wake up');
        s.w.slowMs = 0;
        await s.advance(MINUTE - 10000);
        const woke = await s.check();
        assert.equal(woke.states.spike, 'muted');
        assert.match(woke.notes.spike, /^The PC started or woke up 0 min ago/);
    } finally { s.cleanup(); }
});

test('a sleep of the PC inside the first failed check is no part of the outage, and the start grace begins again after it', async () => {
    // hangMs: how long the database goes on giving no answer after the wake up
    for (const [hangMs, minutes] of [[90 * 1000, null], [10 * MINUTE, 10]]) {
        const s = setup();
        try {
            for (let i = 0; i < 10; i++) { await s.advance(MINUTE - 1000); await s.check(); }
            await s.advance(MINUTE - 1000);
            // the database stops answering, and 2 seconds into the check the PC sleeps for 8 hours
            s.w.db = 'hang';
            const inFlight = s.runner.runNow().then((result) => result, (error) => error);
            await s.advance(2000);
            s.sleep(8 * 60 * MINUTE);
            const wokeAt = s.now();
            await s.advance(10000);
            assert.equal((await inFlight).code, 'ETIMEDOUT');
            while (s.now() - wokeAt < hangMs) { await s.advance(MINUTE - 1000); await s.check(); }
            // a database that is slow after a wake up is normal for 5 minutes, as after a start
            const early = s.w.downMails.filter((mail) => mail.at - wokeAt < 5 * MINUTE);
            assert.deepEqual(early, [], 'no email in the first 5 minutes after the wake up');
            assert.equal(s.w.downMails.length > 0, minutes !== null);
            await s.wake();
            await s.advance(MINUTE - 1000);
            await s.check();
            const rows = await s.memory.list({ status: 'all' });
            assert.deepEqual(rows.map((row) => row.title), minutes === null ? [] : [`Database not answering for about ${minutes} minutes`]);
            if (rows.length) assert.ok(Date.parse(rows[0].opened_at) > wokeAt, 'it begins at the first failed check after the wake up');
        } finally { s.cleanup(); }
    }
});

test('the PC clock is set back an hour: the start grace does not wait for that hour, so an outage is still told', async () => {
    const s = setup();
    try {
        s.runner.start();
        await s.advance(20 * MINUTE);
        assert.notEqual((await s.check()).states.spike, 'muted');
        s.w.clockBackMs = 60 * MINUTE;
        await s.advance(MINUTE - 1000);
        assert.match((await s.check()).notes.spike, /^The PC started or woke up 0 min ago/);
        const from = s.now();
        s.w.db = 'refuse';
        while (s.now() - from < 10 * MINUTE) { await s.advance(MINUTE - 1000); await s.check(); }
        assert.equal(s.w.downMails.length > 0, true, 'the fault email is asked for');
        assert.equal(Math.round((s.w.downMails[0].at - from) / MINUTE), 5, 'after the 5 minutes of the grace');
        await s.wake();
        await s.advance(MINUTE - 1000);
        await s.check();
        assert.deepEqual((await s.memory.list({ status: 'all' })).map((row) => row.title), ['Database down for about 10 minutes']);
    } finally { s.cleanup(); }
});

test('a check counts as slept through only when it lasted longer than the pause of a wake up, 5 minutes', async () => {
    for (const [lastedMs, slept] of [[5 * MINUTE, false], [5 * MINUTE + 1, true]]) {
        const s = setup();
        try {
            s.runner.start();
            await s.advance(20 * MINUTE);
            await s.check();
            s.w.slowFixMs = lastedMs;
            const long = s.runner.runNow();
            await s.advance(lastedMs);
            assert.equal((await long).skipped, null);
            s.w.slowFixMs = 0;
            await s.advance(MINUTE - 1000);
            assert.equal((await s.check()).states.spike === 'muted', slept, `a check of ${lastedMs} ms`);
        } finally { s.cleanup(); }
    }
});

test('a check with very slow statements, 19 seconds each, lasts about two minutes and is not taken for a sleep', async () => {
    const s = setup();
    try {
        s.runner.start();
        await s.advance(20 * MINUTE);
        await s.check();
        // the kiosk server is down in the last two health rounds, so this check also saves an incident
        const down = (at) => ({ at: new Date(at).toISOString(), results: [{ key: 'kiosk', status: 'down', latencyMs: 3, summary: 'Not reachable', detail: {} }] });
        s.w.healthRuns = [down(s.now() - 6 * MINUTE), down(s.now() - MINUTE)];
        s.w.slowMs = 19000;
        const from = s.now();
        const slow = s.runner.runNow().then((result) => result, (error) => error);
        let result = 'still running';
        while (result === 'still running' && s.now() - from < 10 * MINUTE) {
            await s.advance(1000);
            result = await Promise.race([slow, new Promise((resolve) => setImmediate(resolve, 'still running'))]);
        }
        assert.equal(result.opened, 1, 'the check ended with its work done');
        assert.ok(s.now() - from > 90000 && s.now() - from < 3 * MINUTE, `it lasted ${(s.now() - from) / 1000} s`);
        s.w.slowMs = 0;
        await s.advance(MINUTE - 1000);
        assert.notEqual((await s.check()).states.spike, 'muted');
    } finally { s.cleanup(); }
});

test('settings saved with the same interval do not hide a wake up', async () => {
    const s = setup();
    try {
        s.runner.start();
        await s.advance(20 * MINUTE);
        assert.notEqual((await s.check()).states.spike, 'muted');
        // the PC sleeps for 8 hours, and right after the wake up an admin saves the settings without changing the interval
        s.sleep(8 * 60 * MINUTE);
        s.runner.applySettings(s.w.conf);
        await s.advance(4000);
        const woke = await s.check();
        assert.equal(woke.states.spike, 'muted');
        assert.match(woke.notes.spike, /^The PC started or woke up 0 min ago/);
    } finally { s.cleanup(); }
});

test('the outage counter: a check that found the database answering ends the outage, and never counts as a failed one', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-hang-held-'));
    const make = () => createOutage({ file: path.join(dir, `${Math.random()}.json`) });
    const gapMs = 5 * MINUTE;
    const at = (nowMs) => ({ nowMs, awakeSince: START - 10 * MINUTE, gapMs });
    const held = Object.assign(new Error('held'), { held: true });
    try {
        const outage = make();
        assert.equal(outage.failed(held, at(START)), false, 'a held check is not the database not answering');
        assert.equal(outage.read().current, null);
        assert.equal(require('../../backend/features/aiops/outage').unreachable(held), false);
        assert.deepEqual([held, refused(), new Error('a broken table')].map(require('../../backend/features/aiops/outage').notThrough), [true, true, false]);
        // two failed checks, then the database answers: over at that check, and the end is known
        outage.failed(refused(), at(START)); outage.failed(refused(), at(START + MINUTE));
        outage.answered({ nowMs: START + 2 * MINUTE, gapMs });
        assert.deepEqual(outage.read().current, null);
        assert.deepEqual(outage.read().finished.map((one) => [one.since, one.until, one.endKnown, one.failures]), [[START, START + 2 * MINUTE, true, 2]]);
        outage.answered({ nowMs: START + 3 * MINUTE, gapMs });
        assert.equal(outage.read().finished.length, 1, 'with no outage being counted it changes nothing');
        // one failed check is too few: dropped
        const few = make();
        few.failed(refused(), at(START));
        few.answered({ nowMs: START + MINUTE, gapMs });
        assert.deepEqual(few.read(), { current: null, finished: [] });
        // after a pause longer than the gap nobody saw the end: it ended at its last failed check
        const paused = make();
        paused.failed(refused(), at(START)); paused.failed(refused(), at(START + MINUTE));
        paused.answered({ nowMs: START + MINUTE + gapMs + 1, gapMs });
        assert.deepEqual(paused.read().finished.map((one) => [one.until, one.endKnown]), [[START + MINUTE, false]]);
        const alive = make();
        alive.failed(refused(), at(START)); alive.failed(refused(), at(START + MINUTE));
        alive.answered({ nowMs: START + MINUTE + gapMs + 1, gapMs, aliveMs: START + MINUTE + gapMs });
        assert.deepEqual(alive.read().finished.map((one) => [one.until, one.endKnown]), [[START + MINUTE + gapMs + 1, true]], 'the engine was alive just before it');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the outage counter keeps how many failed checks were time limits, also over a restart, and a refused one has no such field', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-hang-outage-'));
    const file = path.join(dir, 'aiops-outage.json');
    const late = (waitedMs) => Object.assign(new Error('The database did not answer within 8 seconds'), { code: 'ETIMEDOUT', waitedMs });
    try {
        const outage = createOutage({ file });
        const options = (nowMs) => ({ nowMs, awakeSince: START - 10 * MINUTE, gapMs: 5 * MINUTE });
        assert.equal(outage.failed(late(8000), options(START)), true);
        assert.equal(outage.failed(refused(), options(START + MINUTE)), true);
        assert.equal(outage.failed(late(3000), options(START + 2 * MINUTE)), true);
        assert.equal(outage.failed(Object.assign(new Error('connect ETIMEDOUT'), { code: 'ETIMEDOUT' }), options(START + 3 * MINUTE)), true, 'the connect limit of the driver is a time limit too');
        assert.deepEqual(outage.read().current, { since: START, lastFailedAt: START + 3 * MINUTE, failures: 4, afterGrace: 4, code: 'ETIMEDOUT', message: 'connect ETIMEDOUT', timedOut: 3, waitedMs: 8000 });
        const again = createOutage({ file });
        assert.deepEqual(again.read().current, outage.read().current, 'a restart keeps both numbers');
        const [record] = again.ready({ nowMs: START + 4 * MINUTE, gapMs: 5 * MINUTE });
        assert.deepEqual([record.timedOut, record.waitedMs, record.endKnown], [3, 8000, true]);
        // a file that claims more time limits than failed checks is cut to the failed checks
        fs.writeFileSync(file, JSON.stringify({ current: { since: 1, lastFailedAt: 2, failures: 2, afterGrace: 2, timedOut: 9, waitedMs: 'x' }, finished: [] }));
        assert.deepEqual([createOutage({ file }).read().current.timedOut, createOutage({ file }).read().current.waitedMs], [2, 0]);
        // refused only: the record is the same as before
        fs.rmSync(file);
        const plain = createOutage({ file });
        plain.failed(refused(), options(START));
        assert.deepEqual(Object.keys(plain.read().current), ['since', 'lastFailedAt', 'failures', 'afterGrace', 'code', 'message']);
        assert.deepEqual(Object.keys(createOutage({ file }).read().current), ['since', 'lastFailedAt', 'failures', 'afterGrace', 'code', 'message'], 'also when it is read from the file again');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the pause that ends an outage counts from the later of the last failed check and the last sign of life of the engine', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aiops-hang-pause-'));
    const make = () => { const file = path.join(dir, `${Math.random()}.json`); return createOutage({ file }); };
    const gapMs = 5 * MINUTE;
    const at = (nowMs, aliveMs) => ({ nowMs, awakeSince: START - 10 * MINUTE, gapMs, ...(aliveMs === undefined ? {} : { aliveMs }) });
    try {
        // exactly the gap is not a pause, one millisecond more is
        const edge = make();
        edge.failed(refused(), at(START)); edge.failed(refused(), at(START + MINUTE));
        edge.failed(refused(), at(START + MINUTE + gapMs));
        assert.equal(edge.read().finished.length, 0);
        edge.failed(refused(), at(START + MINUTE + 2 * gapMs + 1));
        assert.equal(edge.read().finished.length, 1, 'no sign of life: the outage ended at its last failed check');
        // the engine was alive 5 seconds ago (it changed its interval): the same 8 minutes are no pause
        const alive = make();
        alive.failed(refused(), at(START)); alive.failed(refused(), at(START + MINUTE));
        alive.failed(refused(), at(START + 9 * MINUTE, START + 9 * MINUTE - 5000));
        assert.deepEqual([alive.read().finished.length, alive.read().current.failures], [0, 3]);
        assert.equal(alive.ready({ nowMs: START + 18 * MINUTE, gapMs, aliveMs: START + 18 * MINUTE - 5000 })[0].endKnown, true);
        assert.equal(alive.ready({ nowMs: START + 18 * MINUTE, gapMs })[0].endKnown, false, 'without it the end is not known');
        // a sign of life from before the last failed check changes nothing, and neither does one that is not a number
        const old = make();
        old.failed(refused(), at(START)); old.failed(refused(), at(START + MINUTE));
        old.failed(refused(), at(START + 9 * MINUTE, START - MINUTE));
        assert.equal(old.read().finished.length, 1);
        const odd = make();
        odd.failed(refused(), at(START)); odd.failed(refused(), at(START + MINUTE));
        odd.failed(refused(), at(START + 9 * MINUTE, null));
        assert.equal(odd.read().finished.length, 1);
        const nan = make();
        nan.failed(refused(), at(START)); nan.failed(refused(), at(START + MINUTE));
        nan.failed(refused(), at(START + 9 * MINUTE, NaN));
        assert.equal(nan.read().finished.length, 1);
        assert.equal(nan.ready({ nowMs: START + 30 * MINUTE, gapMs, aliveMs: NaN })[0].endKnown, false);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the words of an outage: time limits read "not answering" and "got no answer", a mixed one says how many, an older record is unchanged', () => {
    const base = { since: START, until: START + 6 * MINUTE, lastFailedAt: START + 5 * MINUTE, failures: 6, message: 'The database does not answer', endKnown: true, pathFailures: 0 };
    const all = incidents.outageAnomaly({ ...base, timedOut: 6, waitedMs: 8000 });
    assert.equal(all.title, 'Database not answering for 6 minutes');
    assert.equal(all.explanation, 'The anomaly detection got no answer from the MySQL database from 9:00 am to 9:06 am Singapore time (6 failed checks). Each of these checks ended because the database did not answer in time (the longest wait for an answer was 8 seconds). Feedback, health results and incidents could not be saved in that time, so this incident was written when the database answered again. Last error: The database does not answer');
    assert.equal(all.evidence.timedOut, 6);
    assert.deepEqual([all.fingerprint, all.kind, all.severity, all.evidence.status], ['services:down:database', 'down', 'critical', 'down'], 'the same incident for the rules, the emails and the page');

    const mixed = incidents.outageAnomaly({ ...base, timedOut: 2, waitedMs: 0, message: 'connect ECONNREFUSED' });
    assert.equal(mixed.title, 'Database not answering for 6 minutes');
    assert.match(mixed.explanation, /got no answer from the MySQL database .*\(6 failed checks\)\. 2 of these checks ended because the database did not answer in time; in the others the connection to the database failed\. Feedback/);
    const one = incidents.outageAnomaly({ ...base, failures: 1, timedOut: 5, waitedMs: 119000 });
    assert.match(one.explanation, /\(1 failed check\)\. That check ended because the database did not answer in time \(the longest wait for an answer was 119 seconds\)\./);
    assert.equal(one.evidence.timedOut, 1, 'never more time limits than failed checks');
    assert.match(incidents.outageAnomaly({ ...base, timedOut: 6, waitedMs: 120000 }).explanation, /the longest wait for an answer was 2 minutes\)/);
    const open = incidents.outageAnomaly({ ...base, endKnown: false, timedOut: 6 });
    assert.equal(open.title, 'Database not answering (last failed check 9:05 am)');
    assert.match(open.explanation, /^The anomaly detection got no answer from the MySQL database from 9:00 am Singapore time\. The last failed check was at 9:05 am,/);

    const plain = incidents.outageAnomaly({ ...base, message: 'connect ECONNREFUSED' });
    assert.equal(plain.title, 'Database down for 6 minutes');
    assert.match(plain.explanation, /^The anomaly detection could not reach the MySQL database from 9:00 am to 9:06 am Singapore time \(6 failed checks\)\. Feedback/);
    assert.equal('timedOut' in plain.evidence, false);
    for (const odd of [0, -3, 'x', null, NaN]) assert.equal(incidents.outageAnomaly({ ...base, timedOut: odd }).title, 'Database down for 6 minutes');
});

test('the services rule: database checks that got no answer in time are not called down or out of reach', () => {
    const run = (minute, result) => ({ at: new Date(START + minute * MINUTE).toISOString(), results: [{ key: 'database', latencyMs: null, ...result }] });
    const late = { status: 'down', summary: 'No answer within 5 seconds', detail: { error: 'MySQL timed out after 5000 ms', noAnswer: true } };
    const away = { status: 'down', summary: 'Not reachable', detail: { error: 'connect ECONNREFUSED' } };
    const ok = { status: 'ok', summary: 'MySQL 8.4 answered in 3 ms', latencyMs: 3, detail: {} };
    const found = (runs) => detectors.detectServices({ runs, now: START + 30 * MINUTE, sensitivity: 3, quiet: false, everySeconds: 300 })
        .filter((anomaly) => anomaly.fingerprint === 'services:down:database');

    const [slow] = found([run(0, ok), run(5, ok), run(10, late), run(15, late)]);
    assert.equal(slow.title, 'Database not answering (2 checks in a row)');
    assert.equal(slow.explanation, 'The health check got no answer from the MySQL database in the last 2 runs, since 9:10 am Singapore time: each time no answer came in time. Last message: No answer within 5 seconds');
    assert.doesNotMatch(`${slow.title} ${slow.explanation}`, /down|could not reach|Not reachable/i);
    assert.equal(slow.evidence.noAnswer, 2);
    assert.deepEqual([slow.severity, slow.kind, slow.evidence.status], ['critical', 'down', 'down']);

    const [mixed] = found([run(0, ok), run(5, away), run(10, late), run(15, away)]);
    assert.equal(mixed.title, 'Database not answering (3 checks in a row)');
    assert.equal(mixed.explanation, 'The health check got no answer from the MySQL database in the last 3 runs, since 9:05 am Singapore time: in 1 of them no answer came in time, in the others the connection failed. Last message: Not reachable');

    const [gone] = found([run(0, ok), run(5, away), run(10, away)]);
    assert.equal(gone.title, 'Database down (2 checks in a row)');
    assert.equal(gone.explanation, 'The health check could not reach the MySQL database in the last 2 runs, since 9:05 am Singapore time. Last message: Not reachable');
    assert.equal('noAnswer' in gone.evidence, false);
    assert.equal(found([run(0, ok), run(5, late)]).length, 0, 'one check alone is still not enough');
    // a mark on the result of another service changes nothing
    const kiosk = (minute) => ({ at: new Date(START + minute * MINUTE).toISOString(), results: [{ key: 'kiosk', status: 'down', latencyMs: 3, summary: 'Not reachable', detail: { noAnswer: true } }] });
    const [other] = detectors.detectServices({ runs: [kiosk(0), kiosk(5)], now: START + 30 * MINUTE, sensitivity: 3, quiet: false, everySeconds: 300 });
    assert.equal(other.title, 'Kiosk server down (2 checks in a row)');
});

test('the facts of an incident on the admin page say "No answer" for a time limit, and "Down" only for a failed connection', () => {
    const page = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'incidents.js'), 'utf8');
    const incidentFacts = vm.runInContext(`${page}\nincidentFacts;`, vm.createContext({ document: { addEventListener() {} }, window: {}, console }));
    const base = { since: START, until: START + 6 * MINUTE, lastFailedAt: START + 5 * MINUTE, failures: 6, message: 'x', endKnown: true, pathFailures: 0 };
    const facts = (anomaly) => incidentFacts({ ...anomaly, status: 'resolved' }).slice(0, 2).map((tile) => `${tile.label}: ${tile.value}`).join(', ');
    assert.equal(facts(incidents.outageAnomaly({ ...base, timedOut: 2 })), 'Database: No answer, No answer for: 6 min');
    assert.equal(facts(incidents.outageAnomaly(base)), 'Database: Down, Down for: 6 min');
    assert.equal(facts(incidents.outageAnomaly({ ...base, about: true })), 'Database: Down, Down for: about 6 min');
    const rule = { detector: 'services', kind: 'down', subject: 'database', evidence: { status: 'down', runs: 2 } };
    assert.equal(facts({ ...rule, evidence: { ...rule.evidence, noAnswer: 1 } }), 'Database: No answer, Failed checks: 2 in a row');
    assert.equal(facts(rule), 'Database: Down, Failed checks: 2 in a row');
});
// <Jun Kai end>
