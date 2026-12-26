// Owner: Role 3, Jun Kai.
// The parts of the visitor load lab (scripts/load-lab.js) that decide things: the safety checks that refuse a
// run before anything is written, the settings the lab server gets, and the maths of the result (percentiles,
// one line per step, when to stop climbing). No database and no server here, so the unit tests can run them.
// <Jun Kai start>
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const REAL_PORTS = [3000, 3003];        // the real admin and kiosk servers
const REAL_DB = 'dp_kiosk_db';
const TEST_DB_PORT = 3306;               // the test MySQL (CI and the dev copy); the installed kiosk's own MySQL is on 3307
const LAB_DB = /_(citest|loadlab)$/;     // only a database whose name says it is a test copy
const DEFAULT_PORT = 3190;
const NAME_PREFIX = 'Load Lab';          // every visitor of a run is "Load Lab <run> <n>", so the clean up finds them
const MAIL_DOMAIN = 'loadlab.invalid';   // .invalid can never be delivered, even if a send got out
const STEPS_QUICK = [1, 2, 4];
const STEPS_FULL = [1, 2, 4, 8, 16, 32, 40];
const STOP_FAIL_SHARE = 0.05;            // stop climbing when more than 5% of the sign offs in a step failed
const STOP_P95_MS = 30000;               // or when the slowest 5% took longer than 30 seconds
// with 20 numbers the "slowest 5%" was the 19th of 20, almost the slowest one, and it jumped from run to run. With
// 100 the 95th has 5 slower ones above it (17 Dec 2026). A typical time (p50) needs 10.
const MIN_P95_SAMPLES = 100;
const MIN_P50_SAMPLES = 10;
const MIN_SAVE_SAMPLES = 10;             // below this one slow or fast save moves the typical save time too much to give a limit
const REQUEST_TIMEOUT_MS = 60000;        // one request of a visitor
const LEAF_WAIT_MS = 20000;              // how long a step waits for its last names to show up on the wall
const STEP_PAUSE_MS = 3000;              // pause between two steps
const RECOVERY_PAUSE_MS = 10000;         // pause after the last step before the recovery step
// the options of a run: visitors per tablet, repeats of the whole step list and warm up visitors. The address
// limit is 1000 requests a minute and a visitor sends 4, so 50 visitors on one tablet address stay far below it.
const PER_TABLET = { min: 1, max: 500, fallback: 10 }; // 100 lets the 1 tablet step reach a p95, more is for a steady run
// The kiosk stops one device after 120 photos and sign offs in 10 minutes (backend/core/requestLimit.js), which are 40
// visitors. A tablet of the lab makes no pause, so it is there within seconds: it goes on from a new address before that
const VISITORS_PER_ADDRESS = 30;
const REPEAT = { min: 1, max: 5, fallback: 1 };
const WARM_UP = { min: 0, max: 20, fallback: 3 };
const MAX_ROUNDS = 250;                  // each round gets its own 127.77.<round>.x addresses
const MAX_VISITORS = 20000;              // made up visitors in one run, warm up and recovery included
const KIOSK_PORT_OFFSET = 3;             // the lab's own kiosk server runs on the lab port + 3, like 3000 and 3003
const kioskPortOf = (port) => port + KIOSK_PORT_OFFSET;

const isLoopbackHost = (host) => {
    const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
};

// A computer that GitHub starts for one job and throws away afterwards. No real kiosk can run there, so the ports 3000 and
// 3003 are free to use. A self hosted runner says "self-hosted" and is no such computer
const onHostedRunner = (env) => env.GITHUB_ACTIONS === 'true' && env.RUNNER_ENVIRONMENT === 'github-hosted';

// Every reason the run must not start. An empty list means it may.
function refusals({ port, env }) {
    const out = [];
    const top = 65535 - KIOSK_PORT_OFFSET;
    if (!Number.isInteger(port) || port < 1024 || port > top) out.push(`Port ${port} is not a usable port (1024 to ${top}).`);
    if (onHostedRunner(env)) { /* no real kiosk here */ }
    else if (REAL_PORTS.includes(port)) out.push(`Port ${port} belongs to the real kiosk. Pick another one with --port.`);
    else if (REAL_PORTS.includes(kioskPortOf(port))) out.push(`With port ${port} the lab's kiosk server would use port ${kioskPortOf(port)}, which belongs to the real kiosk. Pick another one with --port.`);
    const name = String(env.DB_NAME || '');
    if (!name) out.push('DB_NAME is not set. Set it to the test database, for example dp_kiosk_db_citest.');
    else if (name.toLowerCase() === REAL_DB) out.push(`DB_NAME is ${REAL_DB}, the real visitor database. The lab only runs on a test copy.`);
    else if (!LAB_DB.test(name)) out.push(`DB_NAME ${name} does not end in _citest or _loadlab, so it may hold real visitors.`);
    if (!env.DB_USER) out.push('DB_USER is not set.');
    // an empty value is refused too: the server's database module (backend/core/db.js) then falls back to its own
    // built in password, so the lab would log in with a password nobody gave it
    if (!env.DB_PASSWORD) out.push('DB_PASSWORD is not set or empty. The lab needs the test account\'s own password.');
    if (env.DB_HOST && !isLoopbackHost(env.DB_HOST)) out.push(`DB_HOST ${env.DB_HOST} is not this PC. The lab only uses a database on this PC.`);
    // a name check alone can't see which MySQL it is: the installed kiosk's MySQL could hold a *_citest copy too
    const dbPort = String(env.DB_PORT ?? '').trim();
    if (dbPort && dbPort !== String(TEST_DB_PORT)) out.push(`DB_PORT ${dbPort} is not the test MySQL port ${TEST_DB_PORT}. The lab only uses the test MySQL.`);
    return out;
}

// The lab server's whole environment: nothing is taken from backend/.env or from the shell except what Windows
// and Node need to run. Mail, automation, the Bluetooth scanner and the sentiment model are all off.
const PASS_THROUGH = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE',
    'HOME', 'APPDATA', 'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS'];
function serverEnv({ env, port, kioskPort, nodePath, files, secret, key }) {
    const out = {};
    for (const name of PASS_THROUGH) if (env[name] !== undefined) out[name] = env[name];
    if (kioskPort !== undefined) out.KIOSK_PORT = String(kioskPort);
    return Object.assign(out, {
        NODE_ENV: 'production',
        NODE_PATH: nodePath,
        PORT: String(port),
        BIND_HOST: '127.0.0.1',
        DB_HOST: env.DB_HOST || '127.0.0.1',
        DB_PORT: env.DB_PORT || String(TEST_DB_PORT),
        DB_USER: env.DB_USER,
        DB_PASSWORD: env.DB_PASSWORD,
        DB_NAME: env.DB_NAME,
        SESSION_SECRET: secret,
        ENCRYPTION_KEY: key,
        KIOSK_AUTOMATION: 'off',
        BLUETOOTH_SCANNER: 'off',
        PLEDGE_SENTIMENT_MODE: 'rules',
        // the lab's random key can't open the test database's emails, so a fill would rewrite every visitor's hash
        EMAIL_LOOKUP_FILL: 'off',
        MAINTENANCE_TEST_OUTBOX: files.outbox,
        PASSWORD_RESET_TEST_OUTBOX: files.outbox,
        LOAD_LAB_MARKER: files.marker,
        LOAD_LAB_SAMPLES: files.samples,
        LOAD_LAB_MAIL: files.mail,
    });
}

// The two servers the lab runs from its copy, as the real kiosk PC runs them: the main server (tablets send their
// sign offs to it) and the kiosk server (the wall screens get the tree and its live events from it). Each has its
// own guard marker and samples file, so the CPU of one is never counted as the other's.
function serverPlan({ copy, port }) {
    const at = (...parts) => path.join(copy, ...parts);
    const shared = { mail: at('mail.jsonl'), outbox: at('outbox.jsonl') };
    return [
        { name: 'main', script: at('backend', 'server.js'), port, log: at('server.log'),
            files: { ...shared, marker: at('guard.json'), samples: at('samples.jsonl') } },
        { name: 'kiosk', script: at('backend', 'kioskServer.js'), port: kioskPortOf(port), log: at('kiosk-server.log'),
            files: { ...shared, marker: at('kiosk-guard.json'), samples: at('kiosk-samples.jsonl') } },
    ];
}

// What the wall watcher knows about each visitor. A visitor is expected before its sign off is sent, because the
// wall can fetch the new leaf before the sign off's reply reaches the tablet; registered after the reply, that
// leaf was missed and only found by the wall's 10 second timed check. The leaf time runs from the reply.
function wallBook() {
    const visitors = new Map(); // name -> { repliedAt, seenAt }
    return {
        expect: (name) => visitors.set(name, {}),
        forget: (name) => visitors.delete(name),
        replied: (name, at) => { const v = visitors.get(name); if (v) v.repliedAt = at; },
        // one fetch of the tree: every expected visitor whose name is in it counts as seen at that time
        look: (treeText, at) => {
            for (const [name, v] of visitors) if (v.seenAt === undefined && treeText.includes(name)) v.seenAt = at;
        },
        waiting: () => [...visitors.values()].filter((v) => v.seenAt === undefined).length,
        leafMs: (name) => {
            const v = visitors.get(name);
            if (!v || v.repliedAt === undefined || v.seenAt === undefined) return undefined;
            return Math.max(0, v.seenAt - v.repliedAt); // seen before the reply arrived: on the wall at the same moment
        },
    };
}

// The value below which the given share of the numbers fall (nearest rank), or null without numbers
function percentile(values, share) {
    const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
    if (!sorted.length) return null;
    const rank = Math.min(sorted.length, Math.max(1, Math.ceil(share * sorted.length)));
    return sorted[rank - 1];
}
// n is how many numbers there were; under MIN_P95_SAMPLES the p95 is left out (null) instead of shown as a guess
const spread = (values) => {
    const n = values.filter(Number.isFinite).length;
    return { n, p50: n >= MIN_P50_SAMPLES ? percentile(values, 0.5) : null, p95: n >= MIN_P95_SAMPLES ? percentile(values, 0.95) : null, max: percentile(values, 1) };
};

// What went wrong with one request, in words an admin knows
function failureKind(result) {
    if (result.timedOut) return 'no answer in time';
    if (result.networkError) return 'connection failed';
    if (result.status === 429) return /daily/i.test(result.message || '') ? 'daily limit' : 'too many requests (rate limit)';
    if (result.status >= 500) return 'server error';
    if (result.status >= 400) return `refused (${result.status})`;
    return 'unknown';
}

// One step of the climb: how many sign offs a minute, how long each part took, what failed, what the server
// and the database went through. visitors: [{ ok, failedAt, kind, ms: { questions, photo, processed, submit, total }, leafMs }]
function summariseStep({ tablets, visitors, startedAt, endedAt, traces = [], samples = [] }) {
    const done = visitors.filter((v) => v.ok);
    const minutes = Math.max(1, endedAt - startedAt) / 60000;
    const pick = (key) => done.map((v) => v.ms[key]);
    const failures = {};
    for (const v of visitors.filter((x) => !x.ok)) failures[v.kind] = (failures[v.kind] || 0) + 1;
    const leaves = done.map((v) => v.leafMs).filter(Number.isFinite);
    const peak = (key) => samples.reduce((m, s) => (Number.isFinite(s[key]) && s[key] > m ? s[key] : m), 0);
    return {
        tablets,
        visitors: visitors.length,
        signedOff: done.length,
        failed: visitors.length - done.length,
        failShare: visitors.length ? (visitors.length - done.length) / visitors.length : 0,
        perMinute: Math.round((done.length / minutes) * 10) / 10,
        seconds: Math.round((endedAt - startedAt) / 100) / 10,
        ms: { questions: spread(pick('questions')), photo: spread(pick('photo')), processed: spread(pick('processed')),
            submit: spread(pick('submit')), total: spread(pick('total')) },
        totalsMs: pick('total').filter(Number.isFinite),
        leafMs: spread(leaves),
        leavesSeen: leaves.length,
        failures,
        server: {
            lineMs: spread(traces.map((t) => t.line_ms)),
            gateMs: spread(traces.map((t) => t.gate_ms)),
            saveMs: spread(traces.map((t) => t.save_ms)),
            waitedBehind: spread(traces.map((t) => t.waited_behind)),
            traced: traces.length,
        },
        peak: {
            cpuPercent: peak('cpu'),
            rssMb: peak('rssMb'),
            loopDelayMs: peak('loopP99Ms'),
            dbWaiting: peak('dbWaiting'),
            dbInUse: peak('dbInUse'),
        },
    };
}

// Why the climb stops after this step, or null to go on
function stopReason(step) {
    if (step.failShare > STOP_FAIL_SHARE) return `${Math.round(step.failShare * 100)}% of the sign offs failed (more than ${STOP_FAIL_SHARE * 100}%)`;
    const p95 = step.ms.total.p95;
    if (p95 !== null && p95 > STOP_P95_MS) return `the slowest 5% of sign offs took ${Math.round(p95 / 1000)} s (more than ${STOP_P95_MS / 1000} s)`;
    // too few sign offs for a p95: the single slowest one decides, which stops the climb sooner, never later
    const max = step.ms.total.max;
    if (p95 === null && max !== null && max > STOP_P95_MS) return `the slowest sign off took ${Math.round(max / 1000)} s (more than ${STOP_P95_MS / 1000} s; too few sign offs for a slowest 5%)`;
    return null;
}

// Which part of the sign off grew the most from the first step to the last one, in plain words
function verdict(steps, { recovery = null } = {}) {
    if (!steps.length) return 'No step finished, so there is nothing to compare.';
    const first = steps[0];
    const last = steps[steps.length - 1];
    const best = steps.reduce((b, s) => (s.perMinute > b.perMinute ? s : b), first);
    const parts = [
        ['waiting for the save line', (s) => s.server.lineMs.p95],
        ['the database save itself', (s) => s.server.saveMs.p95],
        ['the photo uploads', (s) => (s.ms.photo.p95 === null || s.ms.processed.p95 === null ? null : (s.ms.photo.p95 || 0) + (s.ms.processed.p95 || 0))],
    ];
    // a part is only compared when both steps had enough sign offs for a slowest 5%
    const known = (v) => v !== null && v !== undefined;
    const growth = parts.map(([name, get]) => [name, known(get(last)) && known(get(first)) ? get(last) - get(first) : 0]).sort((a, b) => b[1] - a[1]);
    const lines = [`The most sign offs a minute was ${best.perMinute}, with ${best.tablets} tablet${best.tablets === 1 ? '' : 's'}.`];
    if (steps.length > 1 && growth[0][1] > 0) {
        lines.push(`From ${first.tablets} to ${last.tablets} tablets, ${growth[0][0]} grew the most (slowest 5% up by ${Math.round(growth[0][1])} ms).${biggerTable(first, last)}`);
    }
    // saves run one at a time, so the time one save takes at a load sets the most sign offs a minute at that load
    const save = last.server.saveMs.p50;
    const saves = last.server.saveMs.n || 0;
    if (save > 0 && saves >= MIN_SAVE_SAMPLES) lines.push(`At ${last.tablets} tablets one save took about ${Math.round(save)} ms (typical of ${saves} saves), and saves run one after another, so at that load the kiosk could not sign off more than about ${Math.floor(60000 / save)} visitors a minute.`);
    else if (saves > 0) lines.push(`At ${last.tablets} tablets only ${saves} save${saves === 1 ? ' was' : 's were'} timed, fewer than ${MIN_SAVE_SAMPLES}, so no visitors a minute limit is given. Send more visitors per tablet (--per-tablet) to get one.`);
    if (last.peak.loopDelayMs >= 200) lines.push(`The server was held up for up to ${Math.round(last.peak.loopDelayMs)} ms at a time at ${last.tablets} tablets, and every other request waits that long.`);
    const thin = steps.filter((s) => s.ms.total && s.signedOff && (s.ms.total.n || 0) < MIN_P95_SAMPLES);
    if (thin.length) {
        // each step's own sign offs decide its p95, so the step with the fewest tablets needs the most visitors per tablet
        const fewest = Math.min(...thin.map((s) => s.tablets));
        const need = Math.ceil(MIN_P95_SAMPLES / fewest);
        lines.push(`A step with fewer than ${MIN_P95_SAMPLES} sign offs has no slowest 5% figure, because a few slow sign offs would decide it. `
            + (need <= PER_TABLET.max
                ? `For a figure at ${fewest} tablet${fewest === 1 ? '' : 's'}, send at least ${need} visitors per tablet (--per-tablet=${need}).`
                : `At ${fewest} tablet${fewest === 1 ? '' : 's'} even the most visitors per tablet (${PER_TABLET.max}) is not enough for one.`));
    }
    if (last.failed) lines.push(`At ${last.tablets} tablets ${last.failed} of ${last.visitors} sign offs failed: ${Object.entries(last.failures).map(([k, n]) => `${n} ${k}`).join(', ')}.`);
    const repeated = acrossRepeats(steps);
    if (repeated.length) {
        const widest = repeated.reduce((w, g) => (g.perMinute.high - g.perMinute.low > w.perMinute.high - w.perMinute.low ? g : w));
        const same = steps.filter((s) => s.tablets === widest.tablets);
        lines.push(`Between repeats the sign offs a minute at the same number of tablets differed by up to ${Math.round((widest.perMinute.high - widest.perMinute.low) * 10) / 10} (${widest.perMinute.low} to ${widest.perMinute.high} at ${widest.tablets} tablet${widest.tablets === 1 ? '' : 's'}), so a smaller difference between two runs may be chance.${biggerTable(same[0], same[same.length - 1])}`);
    }
    if (recovery) lines.push(recoveryLine(first, recovery));
    return lines.join(' ');
}

const sec = (ms) => `${(ms / 1000).toFixed(1)} s`;
// The recovery step runs the first step's load again after the climb. It only says what it measured: a typical
// time next to the first step's, never "recovered", because a few sign offs can't show that.
function recoveryLine(first, recovery) {
    const a = first.ms.total;
    const b = recovery.ms.total;
    const failed = recovery.failed ? ` ${recovery.failed} of ${recovery.visitors} failed.` : '';
    if (a.p50 === null || b.p50 === null) {
        return `The recovery step (${recovery.tablets} tablet${recovery.tablets === 1 ? '' : 's'} again after the climb) had ${b.n} sign off${b.n === 1 ? '' : 's'} against ${a.n} in the first step, fewer than ${MIN_P50_SAMPLES} in at least one of them, so it does not show whether the kiosk got back to its first speed.${failed}`;
    }
    return `In the recovery step (${recovery.tablets} tablet${recovery.tablets === 1 ? '' : 's'} again after the climb) a sign off typically took ${sec(b.p50)} (${b.n} sign offs), against ${sec(a.p50)} (${a.n} sign offs) in the first step.${failed}${biggerTable(first, recovery)}`;
}

// The lab server's email lookup fill is off, so every daily limit check decrypts every stored visitor email, and each
// round starts with more visitors in the database than the one before (visitorsInDb, set by runRounds). Said next to
// every comparison of an earlier round with a later one, so a slower later round is not read as load alone.
function biggerTable(earlier, later) {
    const a = earlier && earlier.visitorsInDb;
    const b = later && later.visitorsInDb;
    if (!Number.isFinite(a) || !Number.isFinite(b) || b <= a) return '';
    return ` The later round started with at least ${b} visitors in the database against ${a} for the earlier one, and the lab server reads every stored email in each daily limit check, so part of this difference can come from the bigger table and not from the load.`;
}

// Steps of the same size from different repeats side by side: the lowest and highest sign offs a minute, and the
// sign off times of all of them pooled. Only sizes that ran in two or more repeats are listed.
function acrossRepeats(steps) {
    const groups = new Map();
    for (const s of steps) {
        if (!Number.isInteger(s.repeat)) continue;
        if (!groups.has(s.tablets)) groups.set(s.tablets, []);
        groups.get(s.tablets).push(s);
    }
    return [...groups.entries()].filter(([, list]) => list.length > 1).map(([tablets, list]) => ({
        tablets,
        repeats: list.length,
        perMinute: { low: Math.min(...list.map((s) => s.perMinute)), high: Math.max(...list.map((s) => s.perMinute)) },
        total: spread(list.flatMap((s) => s.totalsMs || [])),
    }));
}

// 127.<77 and up>.<round>.<tablet>: a new address for every tablet of every round, so no limit carries over between
// rounds, and one more for every 30 visitors. visitor counts from 1
const addressOf = ({ seq, index, visitor }) => `127.${77 + Math.floor((visitor - 1) / VISITORS_PER_ADDRESS)}.${seq}.${index + 1}`;

// The run's options from the command line. A value that is given but not usable is refused, never quietly
// changed, so the saved result always says what was really asked for.
function runOptions(get) {
    const problems = [];
    const whole = (name, { min, max, fallback }) => {
        const raw = get(name);
        if (raw === undefined) return fallback;
        const n = /^\d+$/.test(String(raw)) ? Number(raw) : NaN;
        if (!Number.isInteger(n) || n < min || n > max) {
            problems.push(`--${name}=${raw === true ? '' : raw} is not usable: give a whole number from ${min} to ${max}.`);
            return fallback;
        }
        return n;
    };
    const perTablet = whole('per-tablet', PER_TABLET);
    const repeat = whole('repeat', REPEAT);
    const warmUp = whole('warm-up', WARM_UP);
    let steps = get('full') ? STEPS_FULL : STEPS_QUICK;
    const rawSteps = get('steps');
    if (rawSteps !== undefined) {
        const list = String(rawSteps === true ? '' : rawSteps).split(',').map((s) => s.trim());
        const bad = list.filter((s) => !/^\d+$/.test(s) || Number(s) < 1 || Number(s) > 60);
        const twice = list.length !== new Set(list.map(Number)).size;
        if (!list.length || bad.length || twice) problems.push(`--steps=${rawSteps === true ? '' : rawSteps} is not usable: give numbers of tablets from 1 to 60, each number once, like --steps=1,8,40.`);
        else steps = list.map(Number);
    }
    const recovery = !get('no-recovery');
    const rounds = (warmUp ? 1 : 0) + steps.length * repeat + (recovery ? 1 : 0);
    if (rounds > MAX_ROUNDS) problems.push(`The run would have ${rounds} rounds, more than ${MAX_ROUNDS}. Use fewer steps or repeats.`);
    const visitors = warmUp + perTablet * (steps.reduce((a, b) => a + b, 0) * repeat + (recovery ? steps[0] : 0));
    if (visitors > MAX_VISITORS) problems.push(`The run would make ${visitors} visitors, more than ${MAX_VISITORS}. Use fewer visitors per tablet, steps or repeats.`);
    return { options: { steps, perTablet, repeat, warmUp, recovery }, problems };
}

// The order of the rounds. Every round gets its own number (seq), used in the visitors' names and in the tablets'
// 127.77.<seq>.x addresses, so no two rounds share a name or an address limit. The warm up runs first and the
// recovery round last; neither counts as a step of the climb.
function runSchedule({ steps, repeat, warmUp, recovery }) {
    const rounds = [];
    let seq = 0;
    if (warmUp) rounds.push({ seq: ++seq, kind: 'warm-up', tablets: 1, perTablet: warmUp });
    for (let r = 1; r <= repeat; r++) for (const tablets of steps) rounds.push({ seq: ++seq, kind: 'step', repeat: r, tablets });
    return { rounds, recovery: recovery ? { seq: ++seq, kind: 'recovery', tablets: steps[0] } : null };
}

// Runs the rounds of a schedule in order. runRound(round) does one round and gives its step summary, sleep(ms)
// waits, isStopping() is true after Ctrl+C and onRow(label, step) prints a line. Passed in, so the order can be
// tested without a server. Each finished round goes into `into` straight away, so a run that fails half way still
// saves what it measured.
async function runRounds({ schedule, repeat = 1, runRound, sleep, isStopping = () => false, onRow = () => {}, into = {} }) {
    const out = Object.assign(into, { warmUp: null, steps: Array.isArray(into.steps) ? into.steps : [], stoppedBecause: null, recovery: null });
    // visitors in the database when each round starts: the ones there before the run plus this run's sign offs so far
    // (a failed sign off may have left a row too, so it is "at least")
    let inDb = Number.isFinite(into.visitorsAlreadyInDb) ? into.visitorsAlreadyInDb : 0;
    const run = async (round) => {
        const step = await runRound(round);
        step.visitorsInDb = inDb;
        inDb += step.signedOff || 0;
        return step;
    };
    for (const [i, round] of schedule.rounds.entries()) {
        if (isStopping()) break;
        const step = await run(round);
        if (round.kind === 'warm-up') {
            // the first visitors after a start meet cold caches and fresh connections: kept apart from the climb
            out.warmUp = { visitors: step.visitors, signedOff: step.signedOff, failed: step.failed, seconds: step.seconds };
            onRow('warm up', step);
        } else {
            if (round.repeat) step.repeat = round.repeat;
            out.steps.push(step);
            onRow(repeat > 1 ? `repeat ${round.repeat}` : '', step);
            const why = stopReason(step);
            if (why) { out.stoppedBecause = `Stopped after ${round.tablets} tablets${repeat > 1 ? ` in repeat ${round.repeat}` : ''}: ${why}.`; break; }
        }
        if (i < schedule.rounds.length - 1) await sleep(STEP_PAUSE_MS);
    }
    // the first step's load again after a pause, also after a stop for being too slow, to see whether the kiosk
    // gets back to its first speed. Not after Ctrl+C, and not when no step finished (nothing to compare with).
    if (schedule.recovery && out.steps.length && !isStopping()) {
        await sleep(RECOVERY_PAUSE_MS);
        if (!isStopping()) {
            out.recovery = await run(schedule.recovery);
            onRow('recovery', out.recovery);
        }
    }
    if (isStopping()) out.stoppedBecause = 'Stopped with Ctrl+C.';
    return out;
}

// Every setting that shapes the numbers, from a fixed list, so no login or key can end up in a saved result
function runSettings(options) {
    return {
        steps: options.steps,
        visitorsPerTablet: options.perTablet,
        repeat: options.repeat,
        warmUpVisitors: options.warmUp,
        recovery: options.recovery,
        recoveryPauseMs: RECOVERY_PAUSE_MS,
        pauseBetweenStepsMs: STEP_PAUSE_MS,
        thinkTimeMs: 0,
        requestTimeoutMs: REQUEST_TIMEOUT_MS,
        leafWaitMs: LEAF_WAIT_MS,
        minP50Samples: MIN_P50_SAMPLES,
        minP95Samples: MIN_P95_SAMPLES,
        stopFailShare: STOP_FAIL_SHARE,
        stopP95Ms: STOP_P95_MS,
    };
}

// A short fingerprint of the settings files the lab server ran with, so two runs can be told apart when a setting
// changed. Only these files: the mail settings and the remembered sign ins are never read.
const HASHED_SETTINGS = ['parametersConfig.json', 'aiops-settings.json', 'health-settings.json', 'hardware-settings.json',
    'server-automation.json', 'sign-in-settings.json', 'kiosk-schedules.json', 'feedback-analysis-cache-settings.json'];
function fileHashes(dir) {
    const out = {};
    for (const name of HASHED_SETTINGS) {
        try { out[name] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, name))).digest('hex').slice(0, 12); } catch { /* not there */ }
    }
    return out;
}

// a temp copy whose folder or samples file changed in the last 5 minutes belongs to a lab that is still running
const LIVE_COPY_MS = 5 * 60000;
const splitCopies = (copies, now) => ({
    live: copies.filter((c) => now - c.lastActiveMs < LIVE_COPY_MS),
    stale: copies.filter((c) => now - c.lastActiveMs >= LIVE_COPY_MS),
});

// What a result was measured on, so a number can always be traced to the code and the PC that gave it. The lab
// builds it before anything can fail, so a run that stops early still says it; conn adds the MySQL version.
async function runHeader({ root, conn = null, run = require('child_process').execFileSync } = {}) {
    let commit = null;
    let changed = null;
    try {
        const git = (...a) => String(run('git', ['-C', root, ...a], { encoding: 'utf8', windowsHide: true })).trim();
        commit = git('rev-parse', 'HEAD');
        changed = git('status', '--porcelain', '--untracked-files=no').length > 0;
    } catch { /* not a git folder: left empty */ }
    let mysql = null;
    try { [[{ v: mysql }]] = await conn.query('SELECT VERSION() AS v'); } catch { /* no connection yet: left empty */ }
    // the MySQL settings that change how fast a save is: memory for data, how often a save is flushed to disk,
    // and how many connections it takes
    let database = null;
    try {
        const [[row]] = await conn.query('SELECT @@innodb_buffer_pool_size AS pool, @@innodb_flush_log_at_trx_commit AS flush, @@max_connections AS maxConn');
        const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
        database = { bufferPoolMb: num(row.pool) === null ? null : Math.round(num(row.pool) / 1048576), flushLogAtCommit: num(row.flush), maxConnections: num(row.maxConn) };
    } catch { /* no connection yet: left empty */ }
    const cpus = os.cpus();
    return {
        commit, uncommittedChanges: changed, node: process.version, os: `${os.type()} ${os.release()} ${os.arch()}`,
        cpu: cpus.length ? cpus[0].model.trim() : null, cores: cpus.length, memoryGb: Math.round(os.totalmem() / 1073741824), mysql, database,
    };
}

// the lines "id handles threads own-bytes all-bytes" of Get-Process: { id: { handles, threads, privateMb, rssMb } }.
// A name can come twice (mysqld is a small process that watches and the server itself): the bigger one counts
function processList(text) {
    const out = {};
    for (const one of String(text || '').split('\n')) {
        const [id, handles, threads, own, rss] = one.trim().split(' ');
        if (!rss) continue;
        const mb = (bytes) => Math.round(bytes / 104857.6) / 10;
        if (!out[id] || out[id].privateMb < mb(own)) out[id] = { handles: Number(handles), threads: Number(threads), privateMb: mb(own), rssMb: mb(rss) };
    }
    return out;
}
// one number of all these processes together, or null when one of them was not seen: half a sum would read as a fall
function sumOver(seen, pids, key) {
    const all = (pids || []).map((pid) => seen[pid] && seen[pid][key]);
    return all.length && all.every(Number.isFinite) ? Math.round(all.reduce((n, v) => n + v, 0)) : null;
}

module.exports = { processList, sumOver,
    runHeader, REAL_PORTS, DEFAULT_PORT, NAME_PREFIX, MIN_P95_SAMPLES, MIN_P50_SAMPLES, KIOSK_PORT_OFFSET, kioskPortOf, serverPlan, wallBook, MAIL_DOMAIN, STEPS_QUICK, STEPS_FULL, STOP_FAIL_SHARE, STOP_P95_MS, LIVE_COPY_MS,
    REQUEST_TIMEOUT_MS, LEAF_WAIT_MS, STEP_PAUSE_MS, RECOVERY_PAUSE_MS, PER_TABLET, VISITORS_PER_ADDRESS, addressOf, REPEAT, WARM_UP, MAX_ROUNDS, HASHED_SETTINGS,
    isLoopbackHost, onHostedRunner, refusals, serverEnv, percentile, spread, failureKind, summariseStep, stopReason, verdict, recoveryLine, splitCopies,
    acrossRepeats, runOptions, runSchedule, runRounds, runSettings, fileHashes, MAX_VISITORS,
};
// <Jun Kai end>
