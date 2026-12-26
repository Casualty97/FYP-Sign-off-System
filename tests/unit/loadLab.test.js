// Owner: Role 3, Jun Kai.
// Unit tests for the visitor load lab (scripts/load-lab/lab.js and scripts/load-lab/guard.js). No database, no server.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const lab = require('../../scripts/load-lab/lab');
const { startServer } = require('./helpers/serverProcess');

const TEST_ENV = { DB_NAME: 'dp_kiosk_db_citest', DB_USER: 'kiosk_user', DB_PASSWORD: 'x', DB_HOST: '127.0.0.1' };

test('the lab starts on a test database and a free lab port', () => {
    assert.deepEqual(lab.refusals({ port: 3190, env: TEST_ENV }), []);
    assert.deepEqual(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_NAME: 'kiosk_loadlab', DB_HOST: 'localhost' } }), []);
});

test('the lab refuses a port whose kiosk server (port + 3) would land on the real kiosk', () => {
    assert.equal(lab.kioskPortOf(3190), 3193);
    assert.match(lab.refusals({ port: 2997, env: TEST_ENV }).join(' '), /kiosk server would use port 3000/);
    assert.match(lab.refusals({ port: 3000, env: TEST_ENV }).join(' '), /Port 3000 belongs to the real kiosk/);
    assert.match(lab.refusals({ port: 65535, env: TEST_ENV }).join(' '), /not a usable port \(1024 to 65532\)/);
    assert.deepEqual(lab.refusals({ port: 65532, env: TEST_ENV }), []);
});

test('an empty database password is refused, because the database module would fall back to its own', () => {
    assert.match(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_PASSWORD: '' } }).join(' '), /DB_PASSWORD is not set or empty/);
    const db = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'core', 'db.js'), 'utf8');
    assert.match(db, /process\.env\.DB_PASSWORD \|\|/); // the fallback this refusal exists for
});

test('the lab refuses the real kiosk ports and the real database', () => {
    for (const port of [3000, 3003]) {
        assert.match(lab.refusals({ port, env: TEST_ENV }).join(' '), /real kiosk/);
    }
    for (const name of ['dp_kiosk_db', 'DP_KIOSK_DB']) {
        assert.match(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_NAME: name } }).join(' '), /real visitor database/);
    }
    assert.match(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_NAME: 'dp_kiosk_db_backup' } }).join(' '), /_citest or _loadlab/);
    assert.match(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_NAME: '' } }).join(' '), /DB_NAME is not set/);
});

test('the lab refuses a missing login, a database on another PC and a bad port', () => {
    assert.match(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_USER: '' } }).join(' '), /DB_USER/);
    const noPassword = { ...TEST_ENV };
    delete noPassword.DB_PASSWORD;
    assert.match(lab.refusals({ port: 3190, env: noPassword }).join(' '), /DB_PASSWORD/);
    assert.match(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_HOST: '10.0.0.5' } }).join(' '), /not this PC/);
    assert.match(lab.refusals({ port: 80, env: TEST_ENV }).join(' '), /not a usable port/);
    assert.match(lab.refusals({ port: NaN, env: TEST_ENV }).join(' '), /not a usable port/);
});

test('only addresses on this PC count as loopback', () => {
    for (const host of ['localhost', '127.0.0.1', '127.77.3.2', '::1', '[::1]']) assert.equal(lab.isLoopbackHost(host), true, host);
    for (const host of ['10.0.0.5', '192.168.1.73', 'smtp.gmail.com', '', undefined, '127.example.com']) assert.equal(lab.isLoopbackHost(host), false, String(host));
});

test('the lab server gets only the settings it needs, with mail, automation and the scanner off', () => {
    const env = { ...TEST_ENV, PATH: 'C:/bin', SMTP_PASSWORD: 'secret', EMAIL_USER: 'someone', ENCRYPTION_KEY: 'real', SESSION_SECRET: 'real', KIOSK_AUTOMATION: 'on' };
    const files = { outbox: 'o.jsonl', marker: 'm.json', samples: 's.jsonl', mail: 'mail.jsonl' };
    const out = lab.serverEnv({ env, port: 3190, nodePath: 'N', files, secret: 'lab-secret', key: 'lab-key' });
    assert.equal(out.PATH, 'C:/bin');
    assert.equal(out.SMTP_PASSWORD, undefined);
    assert.equal(out.EMAIL_USER, undefined);
    assert.equal(out.ENCRYPTION_KEY, 'lab-key');
    assert.equal(out.SESSION_SECRET, 'lab-secret');
    assert.equal(out.KIOSK_AUTOMATION, 'off');
    assert.equal(out.BLUETOOTH_SCANNER, 'off');
    assert.equal(out.PLEDGE_SENTIMENT_MODE, 'rules');
    assert.equal(out.BIND_HOST, '127.0.0.1');
    assert.equal(out.PORT, '3190');
    assert.equal(out.DB_NAME, 'dp_kiosk_db_citest');
    assert.equal(out.LOAD_LAB_MAIL, 'mail.jsonl');
    assert.equal(out.MAINTENANCE_TEST_OUTBOX, 'o.jsonl');
    assert.equal(lab.serverEnv({ env: { DB_NAME: 'a_citest', DB_USER: 'u', DB_PASSWORD: '' }, port: 3190, nodePath: 'N', files, secret: 's', key: 'k' }).DB_HOST, '127.0.0.1');
    assert.equal(out.KIOSK_PORT, undefined);
    const withKiosk = lab.serverEnv({ env: { ...env, KIOSK_PORT: '3003' }, port: 3190, kioskPort: 3193, nodePath: 'N', files, secret: 's', key: 'k' });
    assert.equal(withKiosk.KIOSK_PORT, '3193');
});

test('the lab runs its own main server and kiosk server from the copy, each with its own marker and samples', () => {
    const copy = path.join(os.tmpdir(), 'lab-copy');
    const [main, kiosk] = lab.serverPlan({ copy, port: 3200 });
    assert.equal(main.script, path.join(copy, 'backend', 'server.js'));
    assert.equal(main.port, 3200);
    assert.equal(kiosk.script, path.join(copy, 'backend', 'kioskServer.js'));
    assert.equal(kiosk.port, 3203);
    assert.notEqual(main.files.marker, kiosk.files.marker);
    assert.notEqual(main.files.samples, kiosk.files.samples);
    assert.notEqual(main.log, kiosk.log);
    assert.equal(main.files.mail, kiosk.files.mail);
    for (const one of [main, kiosk]) assert.ok(one.script.startsWith(copy), one.script);
});

test('the kiosk server takes its port from KIOSK_PORT and keeps 3003 without it', () => {
    // the server really starts and says which port it wants to open, on both addresses of this PC (helpers/serverProcess.js)
    const wants = (KIOSK_PORT) => startServer('kioskServer.js', { env: { KIOSK_PORT } }).ports;
    assert.deepEqual(wants('3193'), [{ port: 3193, host: '127.0.0.1' }, { port: 3193, host: '::1' }]);
    assert.deepEqual(wants(''), [{ port: 3003, host: '127.0.0.1' }, { port: 3003, host: '::1' }]);
});

test('the wall time counts a leaf that shows up before the sign off reply as 0, not as missed', () => {
    const book = lab.wallBook();
    book.expect('early');
    book.expect('late');
    book.expect('failed');
    assert.equal(book.waiting(), 3);
    book.look('tree with early in it', 1000);   // fetched while the reply was still on its way
    book.replied('early', 1200);
    book.forget('failed');                       // its sign off failed, so nothing waits for it
    assert.equal(book.leafMs('early'), 0);
    assert.equal(book.waiting(), 1);
    book.replied('late', 2000);
    assert.equal(book.leafMs('late'), undefined);
    book.look('tree with early and late', 3500);
    book.look('tree with early and late', 9000); // a later fetch does not move the first sighting
    assert.equal(book.leafMs('late'), 1500);
    assert.equal(book.waiting(), 0);
    assert.equal(book.leafMs('failed'), undefined);
});

test('percentiles use the nearest rank and ignore values that are not numbers', () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    assert.equal(lab.percentile(values, 0.5), 10);
    assert.equal(lab.percentile(values, 0.95), 19);
    assert.equal(lab.percentile(values, 1), 20);
    assert.equal(lab.percentile([5, null, undefined, NaN], 0.95), 5);
    assert.equal(lab.percentile([], 0.5), null);
});

test('a p95 is only given with at least 100 numbers and a p50 with at least 10, and the count is always there', () => {
    assert.equal(lab.MIN_P95_SAMPLES, 100);
    assert.equal(lab.MIN_P50_SAMPLES, 10);
    const upTo = (n) => Array.from({ length: n }, (_, i) => (i + 1) * 10);
    assert.deepEqual(lab.spread(upTo(9)), { n: 9, p50: null, p95: null, max: 90 });
    assert.deepEqual(lab.spread(upTo(10)), { n: 10, p50: 50, p95: null, max: 100 });
    // 20 numbers used to be enough for a p95; the slowest 5% of 20 is one sign off, so it is not any more
    assert.deepEqual(lab.spread(upTo(20)), { n: 20, p50: 100, p95: null, max: 200 });
    assert.deepEqual(lab.spread(upTo(99)), { n: 99, p50: 500, p95: null, max: 990 });
    assert.deepEqual(lab.spread(upTo(100)), { n: 100, p50: 500, p95: 950, max: 1000 });
});

test('failures are named the way an admin would say them', () => {
    assert.equal(lab.failureKind({ timedOut: true }), 'no answer in time');
    assert.equal(lab.failureKind({ status: 0, networkError: true }), 'connection failed');
    assert.equal(lab.failureKind({ status: 429, message: 'Daily submission limit reached' }), 'daily limit');
    assert.equal(lab.failureKind({ status: 429, message: 'Too many requests' }), 'too many requests (rate limit)');
    assert.equal(lab.failureKind({ status: 503 }), 'server error');
    assert.equal(lab.failureKind({ status: 400 }), 'refused (400)');
    assert.equal(lab.failureKind({ status: 200 }), 'unknown');
});

const visit = (total, extra = {}) => ({ ok: true, ms: { questions: 20, photo: 100, processed: 120, submit: total - 240, total }, leafMs: 1500, ...extra });

test('a step summary counts sign offs a minute, failures, server traces and the busiest moment', () => {
    const step = lab.summariseStep({
        tablets: 2,
        visitors: [visit(2000), visit(3000), { ok: false, kind: 'server error', ms: {} }, visit(4000, { leafMs: undefined })],
        startedAt: 0,
        endedAt: 30000,
        traces: [{ line_ms: 0, gate_ms: 1, save_ms: 800, waited_behind: 0 }, { line_ms: 900, gate_ms: 2, save_ms: 1000, waited_behind: 1 }],
        samples: [{ cpu: 50, rssMb: 120, loopP99Ms: 30, dbWaiting: 0, dbInUse: 1 }, { cpu: 95.5, rssMb: 140, loopP99Ms: 400, dbWaiting: 2, dbInUse: 3 }],
    });
    assert.equal(step.signedOff, 3);
    assert.equal(step.failed, 1);
    assert.equal(step.failShare, 0.25);
    assert.equal(step.perMinute, 6);
    assert.equal(step.seconds, 30);
    assert.deepEqual(step.ms.total, { n: 3, p50: null, p95: null, max: 4000 }); // 3 sign offs: too few for a p50 or a p95
    assert.deepEqual(step.totalsMs, [2000, 3000, 4000], 'the raw times are kept so repeats can be pooled');
    assert.equal(step.leavesSeen, 2);
    assert.deepEqual(step.failures, { 'server error': 1 });
    assert.equal(step.server.lineMs.p95, null);
    assert.equal(step.server.lineMs.max, 900);
    assert.equal(step.server.traced, 2);
    assert.deepEqual(step.peak, { cpuPercent: 95.5, rssMb: 140, loopDelayMs: 400, dbWaiting: 2, dbInUse: 3 });
});

test('a step with no visitors gives empty numbers instead of crashing', () => {
    const step = lab.summariseStep({ tablets: 1, visitors: [], startedAt: 0, endedAt: 0 });
    assert.equal(step.failShare, 0);
    assert.equal(step.ms.total.p95, null);
    assert.equal(lab.stopReason(step), null);
});

test('the climb stops when too many fail or the slowest sign offs take too long', () => {
    const quick = lab.summariseStep({ tablets: 4, visitors: [visit(2000), visit(3000)], startedAt: 0, endedAt: 10000 });
    assert.equal(lab.stopReason(quick), null);
    const failing = lab.summariseStep({ tablets: 8, visitors: [visit(2000), { ok: false, kind: 'no answer in time', ms: {} }], startedAt: 0, endedAt: 10000 });
    assert.match(lab.stopReason(failing), /50% of the sign offs failed/);
    const slow = lab.summariseStep({ tablets: 16, visitors: [visit(2000), visit(31000)], startedAt: 0, endedAt: 40000 });
    assert.match(lab.stopReason(slow), /slowest sign off took 31 s .*too few sign offs/);
    // with 100 or more sign offs the slowest 5% decides (the 95th of 100), so five slow sign offs alone do not stop it
    const many = (slow, slowMs) => lab.summariseStep({
        tablets: 16, startedAt: 0, endedAt: 60000,
        visitors: [...Array.from({ length: 100 - slow }, () => visit(2000)), ...Array.from({ length: slow }, () => visit(slowMs))],
    });
    assert.equal(lab.stopReason(many(5, 31000)), null);
    assert.equal(lab.stopReason(many(6, 29000)), null);
    assert.match(lab.stopReason(many(6, 31000)), /slowest 5% of sign offs took 31 s/);
    // 99 sign offs is still too few, so the single slowest one decides
    const ninetyNine = lab.summariseStep({ tablets: 16, startedAt: 0, endedAt: 60000, visitors: [...Array.from({ length: 98 }, () => visit(2000)), visit(31000)] });
    assert.match(lab.stopReason(ninetyNine), /slowest sign off took 31 s .*too few sign offs/);
});

test('the verdict does not call a part "grown" when the first step had too few sign offs to measure it', () => {
    const step = (tablets, lineP95) => ({
        tablets, perMinute: 10, failed: 0, visitors: 5, failures: {},
        ms: { total: { n: 5, p95: null }, photo: { p95: null }, processed: { p95: null } },
        server: { lineMs: { p95: lineP95 }, saveMs: { p50: 0, p95: null } }, peak: { loopDelayMs: 0 }, signedOff: 5,
    });
    const text = lab.verdict([step(1, null), step(4, 3000)]);
    assert.doesNotMatch(text, /grew the most/);
    // the 1 tablet step is the thin one, so it needs all 100 sign offs from its one tablet
    assert.match(text, /fewer than 100 sign offs has no slowest 5%.*at 1 tablet, send at least 100 visitors per tablet \(--per-tablet=100\)/);
    const thinAtFour = lab.verdict([{ ...step(4, 3000), visitors: 40, signedOff: 40, ms: { ...step(4).ms, total: { n: 40, p95: null } } }]);
    assert.match(thinAtFour, /at 4 tablets, send at least 25 visitors per tablet \(--per-tablet=25\)/);
});

test('the busiest part is named when both steps are built from real sign offs at the most visitors per tablet', () => {
    // the 1 tablet step is the one that limits the p95: the largest --per-tablet must be enough for it
    assert.ok(lab.PER_TABLET.max >= lab.MIN_P95_SAMPLES, 'a 1 tablet step must be able to reach a p95');
    const built = (tablets, lineMs) => {
        const count = tablets * lab.PER_TABLET.max;
        return lab.summariseStep({
            tablets, startedAt: 0, endedAt: 60000,
            visitors: Array.from({ length: count }, () => visit(2000)),
            traces: Array.from({ length: count }, () => ({ line_ms: lineMs, gate_ms: 1, save_ms: 50, waited_behind: 0 })),
        });
    };
    const steps = [built(1, 100), built(4, 1600)];
    assert.ok(steps[0].server.lineMs.p95 !== null && steps[0].ms.photo.p95 !== null, 'the first step has its p95 figures');
    assert.match(lab.verdict(steps), /From 1 to 4 tablets, waiting for the save line grew the most \(slowest 5% up by 1500 ms\)/);
    assert.doesNotMatch(lab.verdict(steps), /The later round/, 'steps without the database counts say nothing about them');
});

test('every comparison of an earlier round with a later one says the later round ran on a bigger table', () => {
    const tens = (ms) => Array.from({ length: 10 }, () => ms);
    const grown = (tablets, lineMs, inDb, extra = {}) => ({
        ...timed(tablets, 30, tens(2000), extra), visitorsInDb: inDb,
        server: { lineMs: { p95: lineMs }, saveMs: { n: 0, p50: null, p95: null } },
    });
    const bigger = /The later round started with at least (\d+) visitors in the database against (\d+) for the earlier one, and the lab server reads every stored email in each daily limit check/g;
    const said = (text) => [...text.matchAll(bigger)].map((m) => `${m[1]}>${m[2]}`);
    // climb: first step 500 in the database, the last 540; the repeats of 1 tablet: 500 then 520; recovery 560
    const steps = [grown(1, 100, 500, { repeat: 1 }), grown(4, 1600, 510, { repeat: 1 }), grown(1, 100, 520, { repeat: 2, perMinute: 40 }), grown(4, 1600, 540, { repeat: 2 })];
    const text = lab.verdict(steps, { recovery: grown(1, 100, 560) });
    assert.match(text, /grew the most \(slowest 5% up by 1500 ms\)\. The later round started with at least 540 visitors in the database against 500/);
    assert.match(text, /may be chance\. The later round started with at least 520 visitors in the database against 500/);
    assert.match(text, /in the first step\. The later round started with at least 560 visitors in the database against 500/);
    assert.deepEqual(said(text), ['540>500', '520>500', '560>500']);
    // an older result file without the counts says nothing about them
    const old = steps.map(({ visitorsInDb, ...s }) => s);
    assert.deepEqual(said(lab.verdict(old, { recovery: grown(1, 100, undefined) })), []);
});

test('the rounds run in order: warm up kept apart, a pause between rounds, none after the last, recovery after a stop', async () => {
    const fake = (slowAt = null) => {
        const log = [];
        const runRound = async (round) => {
            log.push(`round ${round.seq} ${round.kind}`);
            const slow = round.tablets === slowAt;
            return lab.summariseStep({ tablets: round.tablets, startedAt: 0, endedAt: 60000,
                visitors: Array.from({ length: 10 }, () => visit(slow ? 40000 : 2000)) });
        };
        const sleep = async (ms) => { log.push(`sleep ${ms}`); };
        return { log, runRound, sleep };
    };
    const schedule = lab.runSchedule({ steps: [1, 4], repeat: 2, warmUp: 3, recovery: true });
    const a = fake();
    const rows = [];
    const out = await lab.runRounds({ schedule, repeat: 2, runRound: a.runRound, sleep: a.sleep, onRow: (label) => rows.push(label) });
    assert.deepEqual(a.log, ['round 1 warm-up', `sleep ${lab.STEP_PAUSE_MS}`, 'round 2 step', `sleep ${lab.STEP_PAUSE_MS}`, 'round 3 step',
        `sleep ${lab.STEP_PAUSE_MS}`, 'round 4 step', `sleep ${lab.STEP_PAUSE_MS}`, 'round 5 step', `sleep ${lab.RECOVERY_PAUSE_MS}`, 'round 6 recovery']);
    assert.deepEqual(rows, ['warm up', 'repeat 1', 'repeat 1', 'repeat 2', 'repeat 2', 'recovery']);
    assert.equal(out.steps.length, 4, 'the warm up is not one of the steps');
    assert.deepEqual(out.steps.map((s) => s.repeat), [1, 1, 2, 2]);
    assert.deepEqual(out.warmUp, { visitors: 10, signedOff: 10, failed: 0, seconds: 60 });
    assert.equal(out.recovery.tablets, 1);
    assert.equal(out.stoppedBecause, null);
    // each round starts with the sign offs of every round before it in the database, warm up included
    assert.deepEqual(out.steps.map((s) => s.visitorsInDb), [10, 20, 30, 40]);
    assert.equal(out.recovery.visitorsInDb, 50);

    // too slow at 4 tablets: the climb stops there, and the recovery round still runs after its pause
    const b = fake(4);
    const into = { steps: [], visitorsAlreadyInDb: 500 };
    const stepsArray = into.steps;
    await lab.runRounds({ schedule: lab.runSchedule({ steps: [1, 4, 8], repeat: 1, warmUp: 0, recovery: true }), runRound: b.runRound, sleep: b.sleep, into });
    assert.deepEqual(b.log, ['round 1 step', `sleep ${lab.STEP_PAUSE_MS}`, 'round 2 step', `sleep ${lab.RECOVERY_PAUSE_MS}`, 'round 4 recovery']);
    assert.match(into.stoppedBecause, /^Stopped after 4 tablets: /);
    assert.equal(into.steps, stepsArray, 'the finished steps stay in the caller\'s array, so a run that fails later still saves them');
    assert.equal(into.steps.length, 2);
    assert.deepEqual([...into.steps.map((s) => s.visitorsInDb), into.recovery.visitorsInDb], [500, 510, 520], 'counted from the visitors there before the run');

    // Ctrl+C after the first round: nothing more runs, no recovery
    const c = fake();
    let stopping = false;
    const runRound = async (round) => { const s = await c.runRound(round); stopping = true; return s; };
    const stopped = await lab.runRounds({ schedule: lab.runSchedule({ steps: [1, 4], repeat: 1, warmUp: 0, recovery: true }), runRound, sleep: c.sleep, isStopping: () => stopping });
    assert.deepEqual(c.log, ['round 1 step', `sleep ${lab.STEP_PAUSE_MS}`]);
    assert.equal(stopped.recovery, null);
    assert.equal(stopped.stoppedBecause, 'Stopped with Ctrl+C.');
});

test('a temp copy that changed in the last 5 minutes counts as a lab that is still running', () => {
    const now = 10 * 60 * 60000;
    const copies = [
        { dir: 'running', lastActiveMs: now - 1000 },
        { dir: 'edge', lastActiveMs: now - lab.LIVE_COPY_MS },
        { dir: 'stopped', lastActiveMs: now - 2 * 60 * 60000 },
        { dir: 'unreadable', lastActiveMs: 0 },
    ];
    const { live, stale } = lab.splitCopies(copies, now);
    assert.deepEqual(live.map((c) => c.dir), ['running']);
    assert.deepEqual(stale.map((c) => c.dir), ['edge', 'stopped', 'unreadable']);
});

test('the verdict names the best step, the part that grew the most, the save limit and the last failures', () => {
    const step = (tablets, perMinute, lineP95, saveP50, loop, failed = 0) => ({
        tablets, perMinute, failed, visitors: 12, failures: failed ? { 'no answer in time': failed } : {},
        ms: { photo: { p95: 100 }, processed: { p95: 100 } },
        server: { lineMs: { p95: lineP95 }, saveMs: { n: 12, p50: saveP50, p95: saveP50 } },
        peak: { loopDelayMs: loop },
    });
    const text = lab.verdict([step(1, 39, 0, 500, 100), step(4, 48, 3600, 1000, 900, 2)]);
    assert.match(text, /most sign offs a minute was 48, with 4 tablets/);
    assert.match(text, /waiting for the save line grew the most/);
    assert.match(text, /At 4 tablets one save took about 1000 ms \(typical of 12 saves\), .* at that load the kiosk could not sign off more than about 60 visitors a minute/);
    assert.match(text, /held up for up to 900 ms/);
    assert.match(text, /2 of 12 sign offs failed: 2 no answer in time/);
    assert.match(lab.verdict([]), /No step finished/);
    assert.doesNotMatch(lab.verdict([step(1, 39, 0, 500, 100)]), /grew the most|held up/);
});

test('the verdict gives no visitors a minute limit from fewer than 10 timed saves', () => {
    const step = (saves) => ({
        tablets: 2, perMinute: 8, failed: 0, visitors: 3, failures: {},
        ms: { photo: { p95: null }, processed: { p95: null } },
        server: { lineMs: { p95: null }, saveMs: { n: saves, p50: saves ? 400 : null, p95: null } },
        peak: { loopDelayMs: 0 },
    });
    for (const saves of [1, 3, 9]) {
        const text = lab.verdict([step(saves)]);
        assert.doesNotMatch(text, /could not sign off more than/, `${saves} saves`);
        assert.match(text, new RegExp(`only ${saves} saves? (was|were) timed, fewer than 10, so no visitors a minute limit is given`));
    }
    assert.match(lab.verdict([step(10)]), /could not sign off more than about 150 visitors a minute/);
    assert.doesNotMatch(lab.verdict([step(0)]), /could not sign off|saves? (was|were) timed/, 'no timed save at all gives neither line');
});

test('the report names what each run was measured on and never shows a p95 from too few samples', () => {
    const { buildReport } = require('../../scripts/load-lab/report');
    const spreadOf = (n, p50, p95) => ({ n, p50, p95, max: p95 || p50 });
    const stepOf = (tablets, n, p95) => ({
        tablets, visitors: n, signedOff: n, failed: 0, perMinute: 12,
        ms: { total: spreadOf(n, 1500, p95) }, server: { lineMs: spreadOf(n, 10, p95), saveMs: spreadOf(n, 300, p95) },
        leafMs: spreadOf(n, 1800, p95), peak: { cpuPercent: 40 },
    });
    const header = { commit: 'a'.repeat(40), uncommittedChanges: false, node: 'v24.0.0', os: 'Windows_NT 10 x64', cpu: 'Test CPU', cores: 8, memoryGb: 16, mysql: '8.4.0' };
    const text = buildReport([
        { run: 'r2', startedAt: '2026-12-16T02:00:00.000Z', database: 'dp_kiosk_db_citest', port: 3200, kioskPort: 3203, perTablet: 30, header, steps: [stepOf(1, 120, 2500)] },
        { run: 'r1', startedAt: '2026-12-16T01:00:00.000Z', database: 'dp_kiosk_db_citest', port: 3200, perTablet: 5, steps: [stepOf(1, 5, null)] },
        { run: 'r3', startedAt: '2026-12-16T03:00:00.000Z', database: 'dp_kiosk_db_citest', port: 3200, perTablet: 5, error: 'the lab server did not start\nlog tail' },
        // an older result file kept a p95 from 20 numbers on; the report goes by the count, so 30 is too few now
        { run: 'r0', startedAt: '2026-12-16T00:00:00.000Z', database: 'dp_kiosk_db_citest', port: 3200, perTablet: 30, steps: [stepOf(1, 30, 2700)] },
    ], { generatedAt: 'fixed' });
    assert.match(text, /They are not a capacity promise for the real kiosk\./);
    assert.match(text, /from 4 result files/);
    assert.ok(text.indexOf('Run r1') < text.indexOf('Run r2') && text.indexOf('Run r2') < text.indexOf('Run r3'), 'oldest run first');
    assert.match(text, /too few samples \(30\)/);
    assert.doesNotMatch(text, /2\.7 s/, 'a p95 from 30 numbers in an old file is not shown');
    assert.match(text, /at least 10 numbers.*at least 100/);
    assert.doesNotMatch(text, /at least 20 numbers/);
    assert.match(text, /commit aaaaaaaaaaaa, *\n|commit aaaaaaaaaaaa\n/);
    assert.match(text, /Test CPU, 8 cores, 16 GB memory/);
    assert.match(text, /MySQL 8\.4\.0/);
    assert.match(text, /kiosk server \(wall\) on port 3203/);
    assert.match(text, /\| 2\.5 s \|/);
    assert.match(text, /too few samples \(5\)/);
    assert.match(text, /Measured on: not recorded/);
    assert.match(text, /This run failed before it finished: the lab server did not start\n/);
    assert.doesNotMatch(text, /log tail/);
    assert.match(buildReport([], { generatedAt: 'fixed' }), /No result files were found/);
});

test('run options take whole numbers in range and refuse anything else instead of quietly changing it', () => {
    const from = (args) => lab.runOptions((name) => args[name]);
    const plain = from({});
    assert.deepEqual(plain.problems, []);
    assert.deepEqual(plain.options, { steps: lab.STEPS_QUICK, perTablet: 10, repeat: 1, warmUp: 3, recovery: true });
    const given = from({ 'per-tablet': '50', repeat: '3', 'warm-up': '0', 'no-recovery': true, steps: '1, 8,40' });
    assert.deepEqual(given.problems, []);
    assert.deepEqual(given.options, { steps: [1, 8, 40], perTablet: 50, repeat: 3, warmUp: 0, recovery: false });
    assert.deepEqual(from({ full: true }).options.steps, lab.STEPS_FULL);
    assert.deepEqual(from({ 'per-tablet': '100' }).options.perTablet, 100);
    for (const [name, raw] of [['per-tablet', '0'], ['per-tablet', '501'], ['per-tablet', 'abc'], ['per-tablet', '2.5'], ['per-tablet', true], ['per-tablet', ''],
        ['per-tablet', '1e1'], ['per-tablet', '0x10'], ['per-tablet', ' 5'], ['per-tablet', '+5'],
        ['repeat', '0'], ['repeat', '6'], ['warm-up', '-1'], ['warm-up', '21']]) {
        const { problems } = from({ [name]: raw });
        assert.equal(problems.length, 1, `--${name}=${raw}`);
        assert.match(problems[0], new RegExp(`^--${name}=.* is not usable: give a whole number from`));
    }
    for (const raw of ['0', '61', '1,,2', 'a', '', true, '4,4', '1,4,04']) assert.match(from({ steps: raw }).problems[0] || '', /--steps=.* is not usable/, `--steps=${raw}`);
    // the built in lists fit inside the visitor limit at the default; a huge run is refused before it makes anyone
    assert.deepEqual(from({ full: true }).problems, []);
    const huge = from({ steps: '60', 'per-tablet': '100', repeat: '5' });
    assert.match(huge.problems.join(' '), new RegExp(`would make 36003 visitors, more than ${lab.MAX_VISITORS}`));
    // 3 rounds of 60 steps, 5 times, is more rounds than the lab allows
    const tooMany = from({ steps: Array.from({ length: 60 }, (_, i) => i + 1).join(','), repeat: '5' });
    assert.match(tooMany.problems.join(' '), /would have 302 rounds, more than 250/);
});

test('every round gets its own number, the warm up goes first and the recovery round repeats the first step', () => {
    const { rounds, recovery } = lab.runSchedule({ steps: [1, 4], repeat: 2, warmUp: 3, recovery: true });
    assert.deepEqual(rounds, [
        { seq: 1, kind: 'warm-up', tablets: 1, perTablet: 3 },
        { seq: 2, kind: 'step', repeat: 1, tablets: 1 },
        { seq: 3, kind: 'step', repeat: 1, tablets: 4 },
        { seq: 4, kind: 'step', repeat: 2, tablets: 1 },
        { seq: 5, kind: 'step', repeat: 2, tablets: 4 },
    ]);
    assert.deepEqual(recovery, { seq: 6, kind: 'recovery', tablets: 1 });
    const bare = lab.runSchedule({ steps: [2], repeat: 1, warmUp: 0, recovery: false });
    assert.deepEqual(bare, { rounds: [{ seq: 1, kind: 'step', repeat: 1, tablets: 2 }], recovery: null });
    // the round number becomes the third part of a tablet's 127.77.<seq>.x address, so the biggest allowed run must stay under 256
    // (1 visitor per tablet keeps it under the visitor limit, so only the round count is tested here)
    const biggest = lab.runOptions((name) => ({ steps: Array.from({ length: 49 }, (_, i) => i + 1).join(','), repeat: '5', 'warm-up': '20', 'per-tablet': '1' })[name]);
    assert.deepEqual(biggest.problems, []);
    const plan = lab.runSchedule(biggest.options);
    const seqs = [...plan.rounds.map((r) => r.seq), plan.recovery.seq];
    assert.equal(new Set(seqs).size, seqs.length, 'no two rounds share a number');
    assert.ok(Math.max(...seqs) <= lab.MAX_ROUNDS && lab.MAX_ROUNDS < 256);
});

const timed = (tablets, perMinute, totals, extra = {}) => ({
    tablets, perMinute, visitors: totals.length, signedOff: totals.length, failed: 0, failures: {},
    totalsMs: totals, ms: { total: lab.spread(totals), photo: { p95: null }, processed: { p95: null } },
    server: { lineMs: { p95: null }, saveMs: { n: 0, p50: null, p95: null } }, peak: { loopDelayMs: 0 }, ...extra,
});

test('repeats of the same step size are pooled, and the spread of sign offs a minute between them is given', () => {
    const steps = [timed(1, 30, [1000, 2000], { repeat: 1 }), timed(4, 50, [3000], { repeat: 1 }), timed(1, 34.5, [1500], { repeat: 2 }), timed(4, 41, [3500], { repeat: 2 })];
    const groups = lab.acrossRepeats(steps);
    assert.deepEqual(groups.map((g) => [g.tablets, g.repeats, g.perMinute]), [[1, 2, { low: 30, high: 34.5 }], [4, 2, { low: 41, high: 50 }]]);
    assert.equal(groups[0].total.n, 3, 'all sign off times of the same size pooled');
    assert.deepEqual(lab.acrossRepeats([timed(1, 30, [1000])]), [], 'a single run has nothing to compare');
    assert.deepEqual(lab.acrossRepeats([timed(1, 30, [1000]), timed(1, 31, [1000])]), [], 'steps from an older file without a repeat number are not grouped');
    assert.match(lab.verdict(steps), /differed by up to 9 \(41 to 50 at 4 tablets\), so a smaller difference between two runs may be chance/);
});

test('the recovery line says what it measured and never claims the kiosk recovered', () => {
    const tens = (ms) => Array.from({ length: 10 }, () => ms);
    const first = timed(1, 30, tens(1000));
    const line = lab.recoveryLine(first, timed(1, 28, tens(1400)));
    assert.match(line, /a sign off typically took 1\.4 s \(10 sign offs\), against 1\.0 s \(10 sign offs\) in the first step/);
    const thin = lab.recoveryLine(first, { ...timed(1, 5, [900, 950]), failed: 1, visitors: 3 });
    assert.match(thin, /had 2 sign offs against 10 in the first step, fewer than 10 .* does not show whether the kiosk got back to its first speed\. 1 of 3 failed\./);
    for (const text of [line, thin]) assert.doesNotMatch(text, /recovered|back to normal|healthy/i);
    assert.match(lab.verdict([first], { recovery: timed(1, 28, tens(1400)) }), /In the recovery step/);
    assert.doesNotMatch(lab.verdict([first]), /recovery/);
});

test('the saved settings come from a fixed list with no login, and only listed settings files are fingerprinted', () => {
    const settings = lab.runSettings({ steps: [1, 2], perTablet: 10, repeat: 2, warmUp: 3, recovery: true });
    assert.equal(settings.visitorsPerTablet, 10);
    assert.equal(settings.minP95Samples, 100);
    for (const key of Object.keys(settings)) assert.doesNotMatch(key, /pass|secret|key|token|user|host/i, key);
    const text = JSON.stringify(settings);
    for (const v of Object.values(TEST_ENV)) if (v.length > 2) assert.ok(!text.includes(v), 'no environment value is copied in');
    assert.ok(!lab.HASHED_SETTINGS.some((f) => /email|remember|credential|token/i.test(f)), 'the mail login and remembered sign ins are never read');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-lab-hash-test-'));
    try {
        fs.writeFileSync(path.join(dir, 'health-settings.json'), '{"a":1}');
        fs.writeFileSync(path.join(dir, 'emailConfig.json'), '{"x":1}');
        const hashes = lab.fileHashes(dir);
        assert.deepEqual(Object.keys(hashes), ['health-settings.json']);
        assert.match(hashes['health-settings.json'], /^[0-9a-f]{12}$/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    assert.deepEqual(lab.fileHashes(path.join(os.tmpdir(), 'load-lab-no-such-folder')), {});
});

test('the report shows the workload, the warm up, the repeats and the recovery round of a newer result', () => {
    const { buildReport } = require('../../scripts/load-lab/report');
    const hundred = (ms) => Array.from({ length: 100 }, () => ms);
    const withServer = (s) => ({ ...s, server: { lineMs: lab.spread([]), saveMs: lab.spread([]) }, leafMs: lab.spread([]), peak: { cpuPercent: 30 } });
    const settings = lab.runSettings({ steps: [1, 2], perTablet: 50, repeat: 2, warmUp: 3, recovery: true });
    const header = { commit: 'b'.repeat(40), node: 'v24.0.0', os: 'x', cpu: 'Test CPU', cores: 8, memoryGb: 16, mysql: '8.4.0',
        database: { bufferPoolMb: 128, flushLogAtCommit: 1, maxConnections: 151 } };
    const steps = [withServer(timed(1, 30, hundred(1000), { repeat: 1 })), withServer(timed(2, 44, hundred(1200), { repeat: 1 })),
        withServer(timed(1, 32, hundred(1100), { repeat: 2 })), withServer(timed(2, 40, hundred(1300), { repeat: 2 }))];
    const recovery = withServer(timed(1, 29, hundred(1050)));
    const text = buildReport([{
        run: 'r9', startedAt: '2026-12-17T00:00:00.000Z', database: 'dp_kiosk_db_loadlab', port: 3190, kioskPort: 3193, perTablet: 50, settings, header,
        settingsFiles: { 'health-settings.json': 'abcdef012345' }, dbPoolLimit: 10,
        warmUp: { visitors: 3, signedOff: 3, failed: 0, seconds: 4 },
        steps, recovery, verdict: lab.verdict(steps, { recovery }),
    }], { generatedAt: 'fixed' });
    assert.match(text, /Workload: steps of 1, 2 tablets, 50 visitors per tablet, the whole list run 2 times/);
    assert.match(text, /MySQL settings: buffer pool 128 MB, innodb_flush_log_at_trx_commit 1, max_connections 151/);
    assert.match(text, /at most 10 at once/);
    assert.match(text, /health-settings\.json abcdef012345/);
    assert.match(text, /Warm up, left out of the numbers below: 3 of 3 visitors/);
    assert.match(text, /\| Repeat \| Tablets \|/);
    assert.match(text, /\| 2 \| 2 \| 100\/100 \|/);
    assert.match(text, /\| recovery \| 1 \| 100\/100 \|/);
    assert.match(text, /Across repeats/);
    assert.match(text, /\| 2 \| 2 \| 40 to 44 \|/);
    assert.match(text, /In the recovery step/);
});

// The guard runs in a real child process, the way the lab server loads it
function runGuarded(script, envFiles) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'load-lab-guard-test-'));
    const files = { marker: path.join(dir, 'm.json'), samples: path.join(dir, 's.jsonl'), mail: path.join(dir, 'mail.jsonl') };
    const env = { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, NODE_PATH: path.join(__dirname, '..', '..', 'node_modules') };
    if (envFiles) Object.assign(env, { LOAD_LAB_MARKER: files.marker, LOAD_LAB_SAMPLES: files.samples, LOAD_LAB_MAIL: files.mail });
    const scriptFile = path.join(dir, 'run.js');
    fs.writeFileSync(scriptFile, script);
    const run = spawnSync(process.execPath, ['-r', path.join(__dirname, '..', '..', 'scripts', 'load-lab', 'guard.js'), scriptFile], { env, encoding: 'utf8', timeout: 20000 });
    const read = (file) => { try { return fs.readFileSync(file, 'utf8'); } catch { return ''; } };
    const out = { run, marker: read(files.marker), samples: read(files.samples), mail: read(files.mail) };
    fs.rmSync(dir, { recursive: true, force: true });
    return out;
}

test('the guard will not run without its files, so a server cannot start half guarded', () => {
    const { run } = runGuarded('console.log("started")', false);
    assert.notEqual(run.status, 0);
    assert.doesNotMatch(run.stdout, /started/);
});

test('the guard records mail instead of sending it and blocks connections that leave this PC', () => {
    const script = `
const nodemailer = require(require.resolve('nodemailer', { paths: [process.env.NODE_PATH] }));
const net = require('net');
(async () => {
  const transport = nodemailer.createTransport({ host: 'smtp.example.com', port: 587, auth: { user: 'u', pass: 'p' } });
  const info = await transport.sendMail({ to: 'a@loadlab.invalid', subject: 'Thank you' });
  console.log('sent', JSON.stringify(info));
  const socket = net.connect({ host: '203.0.113.9', port: 25 });
  socket.on('error', (e) => { console.log('blocked', e.code); process.exit(0); });
  socket.on('connect', () => { console.log('connected'); process.exit(0); });
})();`;
    const { run, marker, samples, mail } = runGuarded(script, true);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(JSON.parse(marker).mail, 'recorder');
    assert.match(run.stdout, /sent/);
    assert.match(run.stdout, /blocked ELOADLAB/);
    assert.doesNotMatch(run.stdout, /connected/);
    const mailLine = JSON.parse(mail.trim().split('\n')[0]);
    assert.equal(mailLine.subject, 'Thank you');
    assert.match(samples, /"blocked":"203\.0\.113\.9"/);
});

test('the guard blocks the real kiosk ports on this PC but lets other local connections through', () => {
    const script = `
const net = require('net');
const tryPort = (port) => new Promise((resolve) => {
  const socket = net.connect({ host: '127.0.0.1', port });
  socket.on('error', (e) => resolve(e.code));
  socket.on('connect', () => { socket.destroy(); resolve('connected'); });
});
const server = net.createServer().listen(0, '127.0.0.1', async () => {
  const results = [await tryPort(3000), await tryPort(3003), await tryPort(server.address().port)];
  console.log(results.join(','));
  server.close();
});`;
    const { run, samples } = runGuarded(script, true);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'ELOADLAB,ELOADLAB,connected');
    assert.match(samples, /"port":3000/);
    assert.match(samples, /"port":3003/);
});

test('the guard blocks every way of starting a programme, and the blocked runs fail without crashing the server', () => {
    const script = `
const cp = require('child_process');
const results = [];
const child = cp.spawn(process.execPath, ['-e', 'console.log(123)']);
let got = '';
child.stdout.on('data', (d) => { got += d; });
child.on('error', (e) => results.push('spawn ' + e.code));
child.on('close', () => {
  results.push('spawn out=' + got.trim());
  cp.execFile(process.execPath, ['-e', 'console.log(123)'], (error, stdout) => {
    results.push('execFile ' + (error && error.code) + ' out=' + String(stdout).trim());
    cp.exec('echo 123', (error2, stdout2) => {
      results.push('exec ' + (error2 && error2.code) + ' out=' + String(stdout2).trim());
      try { results.push('execSync out=' + String(cp.execSync('echo 123')).trim()); } catch (e) { results.push('execSync ' + e.code); }
      try { results.push('execFileSync out=' + String(cp.execFileSync(process.execPath, ['-e', 'console.log(123)'])).trim()); } catch (e) { results.push('execFileSync ' + e.code); }
      const s = cp.spawnSync(process.execPath, ['-e', 'console.log(123)'], { encoding: 'utf8' });
      results.push('spawnSync ' + (s.error && s.error.code) + ' out=' + String(s.stdout).trim());
      const forked = cp.fork('no-such-lab-module.js', [], { silent: true });
      let forkError = 'none';
      forked.on('error', (e) => { forkError = e.code; });
      forked.on('exit', () => { results.push('fork ' + forkError); console.log(results.join('|')); });
    });
  });
});`;
    const { run, samples } = runGuarded(script, true);
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.stdout.trim(), 'spawn ELOADLAB|spawn out=|execFile ELOADLAB out=|exec ELOADLAB out=|execSync ELOADLAB|execFileSync ELOADLAB|spawnSync ELOADLAB out=|fork ELOADLAB');
    assert.equal(samples.split('\n').filter((line) => line.includes('"refusedRun"')).length, 7);
});

test('the lab refuses a database port that is not the test MySQL', () => {
    assert.deepEqual(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_PORT: '3306' } }), []);
    assert.deepEqual(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_PORT: '' } }), []);
    for (const dbPort of ['3307', '3308', 'abc', '03306']) {
        assert.match(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_PORT: dbPort } }).join(' '), /is not the test MySQL port 3306/, dbPort);
    }
});

test('the lab server never fills the email lookup, so it cannot rewrite visitors it did not create', () => {
    const files = { outbox: 'o.jsonl', marker: 'm.json', samples: 's.jsonl', mail: 'mail.jsonl' };
    const out = lab.serverEnv({ env: TEST_ENV, port: 3190, nodePath: 'N', files, secret: 's', key: 'k' });
    assert.equal(out.EMAIL_LOOKUP_FILL, 'off');
    assert.equal(out.DB_PORT, '3306');
});

test('the run header names the commit, Node, the CPU, cores and memory even without a database, and MySQL with one', async () => {
    const root = path.join(__dirname, '..', '..');
    const early = await lab.runHeader({ root });
    assert.equal(early.node, process.version);
    assert.equal(early.cores, os.cpus().length);
    assert.ok(early.cores > 0);
    assert.equal(typeof early.cpu, 'string');
    assert.equal(early.memoryGb, Math.round(os.totalmem() / 1073741824));
    assert.equal(early.mysql, null);
    assert.ok(early.commit === null || /^[0-9a-f]{40}$/.test(early.commit), String(early.commit));
    const conn = { query: async () => [[{ v: '8.4.0' }]] };
    const fake = (file, args) => (args.includes('rev-parse') ? 'a'.repeat(40) + '\n' : ' M x.js\n');
    const full = await lab.runHeader({ root, conn, run: fake });
    assert.equal(full.mysql, '8.4.0');
    assert.equal(full.commit, 'a'.repeat(40));
    assert.equal(full.uncommittedChanges, true);
    // a connection that gives no MySQL settings leaves them empty instead of NaN
    assert.deepEqual(full.database, { bufferPoolMb: null, flushLogAtCommit: null, maxConnections: null });
    assert.equal(early.database, null);
    const withSettings = { query: async (sql) => (/@@innodb/.test(sql) ? [[{ pool: '134217728', flush: 1, maxConn: 151 }]] : [[{ v: '8.4.0' }]]) };
    const tuned = await lab.runHeader({ root, conn: withSettings, run: fake });
    assert.deepEqual(tuned.database, { bufferPoolMb: 128, flushLogAtCommit: 1, maxConnections: 151 });
    const noGit = await lab.runHeader({ root, run: () => { throw new Error('git is not there'); } });
    assert.equal(noGit.commit, null);
    assert.equal(noGit.uncommittedChanges, null);
});
// <Jun Kai end>
