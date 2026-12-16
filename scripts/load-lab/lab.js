// Owner: Role 3, Jun Kai.
// The parts of the visitor load lab (scripts/load-lab.js) that decide things: the safety checks that refuse a
// run before anything is written, the settings the lab server gets, and the maths of the result (percentiles,
// one line per step, when to stop climbing). No database and no server here, so the unit tests can run them.
// <Jun Kai start>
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
const MIN_P95_SAMPLES = 20;              // below this a "slowest 5%" is just the slowest one or two, so no p95 is given
const MIN_SAVE_SAMPLES = 10;             // below this one slow or fast save moves the typical save time too much to give a limit
const KIOSK_PORT_OFFSET = 3;             // the lab's own kiosk server runs on the lab port + 3, like 3000 and 3003
const kioskPortOf = (port) => port + KIOSK_PORT_OFFSET;

const isLoopbackHost = (host) => {
    const h = String(host || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
};

// Every reason the run must not start. An empty list means it may.
function refusals({ port, env }) {
    const out = [];
    const top = 65535 - KIOSK_PORT_OFFSET;
    if (!Number.isInteger(port) || port < 1024 || port > top) out.push(`Port ${port} is not a usable port (1024 to ${top}).`);
    if (REAL_PORTS.includes(port)) out.push(`Port ${port} belongs to the real kiosk. Pick another one with --port.`);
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
    return { n, p50: percentile(values, 0.5), p95: n >= MIN_P95_SAMPLES ? percentile(values, 0.95) : null, max: percentile(values, 1) };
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
function verdict(steps) {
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
        lines.push(`From ${first.tablets} to ${last.tablets} tablets, ${growth[0][0]} grew the most (slowest 5% up by ${Math.round(growth[0][1])} ms).`);
    }
    // saves run one at a time, so the time one save takes at a load sets the most sign offs a minute at that load
    const save = last.server.saveMs.p50;
    const saves = last.server.saveMs.n || 0;
    if (save > 0 && saves >= MIN_SAVE_SAMPLES) lines.push(`At ${last.tablets} tablets one save took about ${Math.round(save)} ms (typical of ${saves} saves), and saves run one after another, so at that load the kiosk could not sign off more than about ${Math.floor(60000 / save)} visitors a minute.`);
    else if (save > 0) lines.push(`At ${last.tablets} tablets only ${saves} save${saves === 1 ? ' was' : 's were'} timed, fewer than ${MIN_SAVE_SAMPLES}, so no visitors a minute limit is given. Send more visitors per tablet (--per-tablet) to get one.`);
    if (last.peak.loopDelayMs >= 200) lines.push(`The server was held up for up to ${Math.round(last.peak.loopDelayMs)} ms at a time at ${last.tablets} tablets, and every other request waits that long.`);
    if (steps.some((s) => s.ms.total && s.ms.total.p95 === null && s.signedOff)) {
        lines.push(`A step with fewer than ${MIN_P95_SAMPLES} sign offs has no slowest 5% figure, because one or two slow sign offs would decide it. Send more visitors per tablet (--per-tablet) to get one.`);
    }
    if (last.failed) lines.push(`At ${last.tablets} tablets ${last.failed} of ${last.visitors} sign offs failed: ${Object.entries(last.failures).map(([k, n]) => `${n} ${k}`).join(', ')}.`);
    return lines.join(' ');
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
    const cpus = os.cpus();
    return {
        commit, uncommittedChanges: changed, node: process.version, os: `${os.type()} ${os.release()} ${os.arch()}`,
        cpu: cpus.length ? cpus[0].model.trim() : null, cores: cpus.length, memoryGb: Math.round(os.totalmem() / 1073741824), mysql,
    };
}

module.exports = {
    runHeader, REAL_PORTS, DEFAULT_PORT, NAME_PREFIX, MIN_P95_SAMPLES, KIOSK_PORT_OFFSET, kioskPortOf, serverPlan, wallBook, MAIL_DOMAIN, STEPS_QUICK, STEPS_FULL, STOP_FAIL_SHARE, STOP_P95_MS, LIVE_COPY_MS,
    isLoopbackHost, refusals, serverEnv, percentile, spread, failureKind, summariseStep, stopReason, verdict, splitCopies,
};
// <Jun Kai end>
