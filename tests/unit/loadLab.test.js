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
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'kioskServer.js'), 'utf8');
    assert.match(source, /const PORT = Number\(process\.env\.KIOSK_PORT\) \|\| 3003;/);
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

test('a p95 is only given with at least 20 numbers, and the count is always there', () => {
    const nineteen = Array.from({ length: 19 }, (_, i) => (i + 1) * 100);
    assert.deepEqual(lab.spread(nineteen), { n: 19, p50: 1000, p95: null, max: 1900 });
    const twenty = [...nineteen, 2000];
    assert.deepEqual(lab.spread(twenty), { n: 20, p50: 1000, p95: 1900, max: 2000 });
    assert.equal(lab.MIN_P95_SAMPLES, 20);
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
    assert.deepEqual(step.ms.total, { n: 3, p50: 3000, p95: null, max: 4000 }); // 3 sign offs: too few for a p95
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
    // with 20 or more sign offs the slowest 5% decides (the 19th of 20), so one slow sign off alone does not stop it
    const many = (slow, slowMs) => lab.summariseStep({
        tablets: 16, startedAt: 0, endedAt: 60000,
        visitors: [...Array.from({ length: 20 - slow }, () => visit(2000)), ...Array.from({ length: slow }, () => visit(slowMs))],
    });
    assert.equal(lab.stopReason(many(1, 31000)), null);
    assert.equal(lab.stopReason(many(2, 29000)), null);
    assert.match(lab.stopReason(many(2, 31000)), /slowest 5% of sign offs took 31 s/);
});

test('the verdict does not call a part "grown" when the first step had too few sign offs to measure it', () => {
    const step = (tablets, lineP95) => ({
        tablets, perMinute: 10, failed: 0, visitors: 5, failures: {},
        ms: { total: { n: 5, p95: null }, photo: { p95: null }, processed: { p95: null } },
        server: { lineMs: { p95: lineP95 }, saveMs: { p50: 0, p95: null } }, peak: { loopDelayMs: 0 }, signedOff: 5,
    });
    const text = lab.verdict([step(1, null), step(4, 3000)]);
    assert.doesNotMatch(text, /grew the most/);
    assert.match(text, /fewer than 20 sign offs has no slowest 5%/);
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
        { run: 'r2', startedAt: '2026-12-16T02:00:00.000Z', database: 'dp_kiosk_db_citest', port: 3200, kioskPort: 3203, perTablet: 30, header, steps: [stepOf(1, 30, 2500)] },
        { run: 'r1', startedAt: '2026-12-16T01:00:00.000Z', database: 'dp_kiosk_db_citest', port: 3200, perTablet: 5, steps: [stepOf(1, 5, null)] },
        { run: 'r3', startedAt: '2026-12-16T03:00:00.000Z', database: 'dp_kiosk_db_citest', port: 3200, perTablet: 5, error: 'the lab server did not start\nlog tail' },
    ], { generatedAt: 'fixed' });
    assert.match(text, /They are not a capacity promise for the real kiosk\./);
    assert.match(text, /from 3 result files/);
    assert.ok(text.indexOf('Run r1') < text.indexOf('Run r2') && text.indexOf('Run r2') < text.indexOf('Run r3'), 'oldest run first');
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
    const noGit = await lab.runHeader({ root, run: () => { throw new Error('git is not there'); } });
    assert.equal(noGit.commit, null);
    assert.equal(noGit.uncommittedChanges, null);
});
// <Jun Kai end>
