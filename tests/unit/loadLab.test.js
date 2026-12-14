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

const TEST_ENV = { DB_NAME: 'dp_kiosk_db_citest', DB_USER: 'kiosk_user', DB_PASSWORD: 'x', DB_HOST: '127.0.0.1' };

test('the lab starts on a test database and a free lab port', () => {
    assert.deepEqual(lab.refusals({ port: 3190, env: TEST_ENV }), []);
    assert.deepEqual(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_NAME: 'kiosk_loadlab', DB_HOST: 'localhost' } }), []);
    assert.deepEqual(lab.refusals({ port: 3190, env: { ...TEST_ENV, DB_PASSWORD: '' } }), []);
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
});

test('percentiles use the nearest rank and ignore values that are not numbers', () => {
    const values = Array.from({ length: 20 }, (_, i) => i + 1);
    assert.equal(lab.percentile(values, 0.5), 10);
    assert.equal(lab.percentile(values, 0.95), 19);
    assert.equal(lab.percentile(values, 1), 20);
    assert.equal(lab.percentile([5, null, undefined, NaN], 0.95), 5);
    assert.equal(lab.percentile([], 0.5), null);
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
    assert.deepEqual(step.ms.total, { p50: 3000, p95: 4000, max: 4000 });
    assert.equal(step.leavesSeen, 2);
    assert.deepEqual(step.failures, { 'server error': 1 });
    assert.equal(step.server.lineMs.p95, 900);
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
    assert.match(lab.stopReason(slow), /took 31 s/);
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
        server: { lineMs: { p95: lineP95 }, saveMs: { p50: saveP50, p95: saveP50 } },
        peak: { loopDelayMs: loop },
    });
    const text = lab.verdict([step(1, 39, 0, 500, 100), step(4, 48, 3600, 1000, 900, 2)]);
    assert.match(text, /most sign offs a minute was 48, with 4 tablets/);
    assert.match(text, /waiting for the save line grew the most/);
    assert.match(text, /At 4 tablets one save took about 1000 ms, .* at that load the kiosk could not sign off more than about 60 visitors a minute/);
    assert.match(text, /held up for up to 900 ms/);
    assert.match(text, /2 of 12 sign offs failed: 2 no answer in time/);
    assert.match(lab.verdict([]), /No step finished/);
    assert.doesNotMatch(lab.verdict([step(1, 39, 0, 500, 100)]), /grew the most|held up/);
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
// <Jun Kai end>
