// Owner: Role 3, Jun Kai.
// The parts of the visitor load lab (scripts/load-lab.js) that decide things: the safety checks that refuse a
// run before anything is written, the settings the lab server gets, and the maths of the result (percentiles,
// one line per step, when to stop climbing). No database and no server here, so the unit tests can run them.
// <Jun Kai start>
const net = require('net');

const REAL_PORTS = [3000, 3003];        // the real admin and kiosk servers
const REAL_DB = 'dp_kiosk_db';
const LAB_DB = /_(citest|loadlab)$/;     // only a database whose name says it is a test copy
const DEFAULT_PORT = 3190;
const NAME_PREFIX = 'Load Lab';          // every visitor of a run is "Load Lab <run> <n>", so the clean up finds them
const MAIL_DOMAIN = 'loadlab.invalid';   // .invalid can never be delivered, even if a send got out
const STEPS_QUICK = [1, 2, 4];
const STEPS_FULL = [1, 2, 4, 8, 16, 32, 40];
const STOP_FAIL_SHARE = 0.05;            // stop climbing when more than 5% of the sign offs in a step failed
const STOP_P95_MS = 30000;               // or when the slowest 5% took longer than 30 seconds

const isLoopbackHost = (host) => {
    const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
};

// Every reason the run must not start. An empty list means it may.
function refusals({ port, env }) {
    const out = [];
    if (!Number.isInteger(port) || port < 1024 || port > 65535) out.push(`Port ${port} is not a usable port (1024 to 65535).`);
    if (REAL_PORTS.includes(port)) out.push(`Port ${port} belongs to the real kiosk. Pick another one with --port.`);
    const name = String(env.DB_NAME || '');
    if (!name) out.push('DB_NAME is not set. Set it to the test database, for example dp_kiosk_db_citest.');
    else if (name.toLowerCase() === REAL_DB) out.push(`DB_NAME is ${REAL_DB}, the real visitor database. The lab only runs on a test copy.`);
    else if (!LAB_DB.test(name)) out.push(`DB_NAME ${name} does not end in _citest or _loadlab, so it may hold real visitors.`);
    if (!env.DB_USER) out.push('DB_USER is not set.');
    if (env.DB_PASSWORD === undefined) out.push('DB_PASSWORD is not set (set it to an empty value if the test account has none).');
    if (env.DB_HOST && !isLoopbackHost(env.DB_HOST)) out.push(`DB_HOST ${env.DB_HOST} is not this PC. The lab only uses a database on this PC.`);
    return out;
}

// The lab server's whole environment: nothing is taken from backend/.env or from the shell except what Windows
// and Node need to run. Mail, automation, the Bluetooth scanner and the sentiment model are all off.
const PASS_THROUGH = ['PATH', 'Path', 'SystemRoot', 'SYSTEMROOT', 'windir', 'ComSpec', 'TEMP', 'TMP', 'USERPROFILE',
    'HOME', 'APPDATA', 'LOCALAPPDATA', 'NUMBER_OF_PROCESSORS', 'PROCESSOR_ARCHITECTURE', 'OS'];
function serverEnv({ env, port, nodePath, files, secret, key }) {
    const out = {};
    for (const name of PASS_THROUGH) if (env[name] !== undefined) out[name] = env[name];
    return Object.assign(out, {
        NODE_ENV: 'production',
        NODE_PATH: nodePath,
        PORT: String(port),
        BIND_HOST: '127.0.0.1',
        DB_HOST: env.DB_HOST || '127.0.0.1',
        DB_PORT: env.DB_PORT || '3306',
        DB_USER: env.DB_USER,
        DB_PASSWORD: env.DB_PASSWORD,
        DB_NAME: env.DB_NAME,
        SESSION_SECRET: secret,
        ENCRYPTION_KEY: key,
        KIOSK_AUTOMATION: 'off',
        BLUETOOTH_SCANNER: 'off',
        PLEDGE_SENTIMENT_MODE: 'rules',
        MAINTENANCE_TEST_OUTBOX: files.outbox,
        PASSWORD_RESET_TEST_OUTBOX: files.outbox,
        LOAD_LAB_MARKER: files.marker,
        LOAD_LAB_SAMPLES: files.samples,
        LOAD_LAB_MAIL: files.mail,
    });
}

// The value below which the given share of the numbers fall (nearest rank), or null without numbers
function percentile(values, share) {
    const sorted = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
    if (!sorted.length) return null;
    const rank = Math.min(sorted.length, Math.max(1, Math.ceil(share * sorted.length)));
    return sorted[rank - 1];
}
const spread = (values) => ({ p50: percentile(values, 0.5), p95: percentile(values, 0.95), max: percentile(values, 1) });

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
    return null;
}

// Which part of the sign off grew the most from the first step to the last one, in plain words
function verdict(steps) {
    if (!steps.length) return 'No step finished, so there is nothing to compare.';
    const first = steps[0];
    const last = steps[steps.length - 1];
    const best = steps.reduce((b, s) => (s.perMinute > b.perMinute ? s : b), first);
    const parts = [
        ['waiting for the save line', (s) => s.server.lineMs.p95],
        ['the database save itself', (s) => s.server.saveMs.p95],
        ['the photo uploads', (s) => (s.ms.photo.p95 || 0) + (s.ms.processed.p95 || 0)],
    ];
    const growth = parts.map(([name, get]) => [name, (get(last) || 0) - (get(first) || 0)]).sort((a, b) => b[1] - a[1]);
    const lines = [`The most sign offs a minute was ${best.perMinute}, with ${best.tablets} tablet${best.tablets === 1 ? '' : 's'}.`];
    if (steps.length > 1 && growth[0][1] > 0) {
        lines.push(`From ${first.tablets} to ${last.tablets} tablets, ${growth[0][0]} grew the most (slowest 5% up by ${Math.round(growth[0][1])} ms).`);
    }
    // saves run one at a time, so the time one save takes at a load sets the most sign offs a minute at that load
    const save = last.server.saveMs.p50;
    if (save > 0) lines.push(`At ${last.tablets} tablets one save took about ${Math.round(save)} ms, and saves run one after another, so at that load the kiosk could not sign off more than about ${Math.floor(60000 / save)} visitors a minute.`);
    if (last.peak.loopDelayMs >= 200) lines.push(`The server was held up for up to ${Math.round(last.peak.loopDelayMs)} ms at a time at ${last.tablets} tablets, and every other request waits that long.`);
    if (last.failed) lines.push(`At ${last.tablets} tablets ${last.failed} of ${last.visitors} sign offs failed: ${Object.entries(last.failures).map(([k, n]) => `${n} ${k}`).join(', ')}.`);
    return lines.join(' ');
}

// a temp copy whose folder or samples file changed in the last 5 minutes belongs to a lab that is still running
const LIVE_COPY_MS = 5 * 60000;
const splitCopies = (copies, now) => ({
    live: copies.filter((c) => now - c.lastActiveMs < LIVE_COPY_MS),
    stale: copies.filter((c) => now - c.lastActiveMs >= LIVE_COPY_MS),
});

module.exports = {
    REAL_PORTS, DEFAULT_PORT, NAME_PREFIX, MAIL_DOMAIN, STEPS_QUICK, STEPS_FULL, STOP_FAIL_SHARE, STOP_P95_MS, LIVE_COPY_MS,
    isLoopbackHost, refusals, serverEnv, percentile, failureKind, summariseStep, stopReason, verdict, splitCopies,
};
// <Jun Kai end>
