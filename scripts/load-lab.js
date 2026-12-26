#!/usr/bin/env node
// Owner: Role 3, Jun Kai.
// Visitor load lab: how many tablets can sign visitors off at the same time before the kiosk slows down or fails,
// and which part slows down first (the save line, the database save, the photo uploads or the tree update).
//   npm run load:lab                      1, 2 and 4 tablets at once, 10 visitors each
//   npm run load:lab -- --full            1, 2, 4, 8, 16, 32 and 40 tablets (stops early when it gets too slow)
//   npm run load:lab -- --steps=1,8,40    your own steps;  --per-tablet=25  visitors per tablet (1 to 100);  --port=3191
//   --repeat=3      run the whole list of steps 3 times (1 to 5), to see how much the numbers change between runs
//   --warm-up=5     visitors sent on one tablet before the first step and left out of the result (0 to 20, default 3)
//   --no-recovery   skip the recovery step (the first step's load again, 10 s after the last step)
// A slowest 5% (p95) needs at least 100 sign offs in a step and a typical time (p50) at least 10.
// It never touches the real kiosk. It refuses to start unless DB_NAME names a test database (ending in _citest or
// _loadlab) and the port is not 3000 or 3003, then runs its own server from a throwaway copy of the backend in the
// temp folder, bound to this PC only, with mail replaced by a recorder (scripts/load-lab/guard.js). The database
// login comes only from DB_HOST, DB_PORT, DB_USER, DB_PASSWORD and DB_NAME in the shell; backend/.env is not read.
// Each tablet sends from its own 127.x address, so the per address limits count it as its own tablet. Afterwards
// every visitor the run made is deleted again, the server is stopped and the copy is removed, also after Ctrl+C.
// The result is printed and saved in backend/data/load-lab/.
// <Jun Kai start>
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const lab = require('./load-lab/lab');
const steady = require('./load-lab/steady');

const ROOT = path.resolve(__dirname, '..');
const GUARD = path.join(__dirname, 'load-lab', 'guard.js');
const { REQUEST_TIMEOUT_MS, LEAF_WAIT_MS } = lab;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// reads a file straight away; null while it is not there yet (or, for JSON, not fully written yet)
const readOrNull = (file, asJson) => {
    try {
        const text = fs.readFileSync(file, asJson ? 'utf8' : undefined);
        return asJson ? JSON.parse(text) : text;
    } catch { return null; }
};

const arg = (name) => {
    const found = process.argv.slice(2).find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
    if (!found) return undefined;
    return found.includes('=') ? found.slice(found.indexOf('=') + 1) : true;
};
const port = Number(arg('port') || lab.DEFAULT_PORT);
const { options, problems: optionProblems } = lab.runOptions(arg);
const { steps, perTablet } = options;
const schedule = lab.runSchedule(options);

let stopping = false;
process.on('SIGINT', () => {
    if (stopping) return;
    stopping = true;
    console.log('\nCtrl+C: finishing the requests that are on their way, then cleaning up...');
});

const portFree = (p) => new Promise((resolve) => {
    const probe = net.createServer().once('error', () => resolve(false)).once('listening', () => probe.close(() => resolve(true)));
    probe.listen(p, '127.0.0.1');
});

// --- the throwaway copy: backend (without its settings, certificates and cache), database and package.json.
// Nothing is linked: the server finds its packages through NODE_PATH, and frontend and assets are empty folders
// because the lab only calls the API.
function makeCopy() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-load-lab-'));
    const skip = new Set(['data', 'cache', 'certs', '.env', 'node_modules'].map((n) => path.join(ROOT, 'backend', n)));
    fs.cpSync(path.join(ROOT, 'backend'), path.join(dir, 'backend'), { recursive: true, filter: (src) => !skip.has(src) });
    fs.cpSync(path.join(ROOT, 'database'), path.join(dir, 'database'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
    for (const empty of ['frontend', 'assets', path.join('backend', 'data')]) fs.mkdirSync(path.join(dir, empty), { recursive: true });
    // the anomaly checks would watch the lab's own load and ask a local model about it: off in the copy
    fs.writeFileSync(path.join(dir, 'backend', 'data', 'aiops-settings.json'), JSON.stringify({ enabled: false }));
    return dir;
}

// Removes the copy only when it is the lab's own folder in temp and holds no link that leads outside it
function removeCopy(dir) {
    if (!dir) return 'no copy was made';
    const temp = fs.realpathSync(os.tmpdir());
    if (path.dirname(fs.realpathSync(dir)) !== temp || !path.basename(dir).startsWith('kiosk-load-lab-')) return `kept ${dir}: it is not the lab's own temp folder`;
    const links = [];
    const walk = (folder) => {
        for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
            const full = path.join(folder, entry.name);
            if (fs.lstatSync(full).isSymbolicLink()) links.push(full);
            else if (entry.isDirectory()) walk(full);
        }
    };
    walk(dir);
    if (links.length) return `kept ${dir}: it holds a link (${links[0]}), so it was not deleted`;
    fs.rmSync(dir, { recursive: true, force: true });
    return 'removed';
}

// --- requests
function caller(base, ca) {
    const lib = base.startsWith('https:') ? https : http;
    return (method, route, { body, localAddress, agent, timeoutMs = REQUEST_TIMEOUT_MS, raw = false } = {}) => new Promise((resolve) => {
        const started = Date.now();
        const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
        const req = lib.request(`${base}${route}`, {
            method, agent, localAddress, ca, timeout: timeoutMs,
            headers: Object.assign({ Accept: 'application/json' }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}),
        }, (res) => {
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                const text = Buffer.concat(chunks).toString('utf8');
                let json = null;
                if (!raw) { try { json = JSON.parse(text); } catch { /* not JSON */ } }
                resolve({ status: res.statusCode, json, text, ms: Date.now() - started, message: json && (json.message || json.error) });
            });
        });
        req.on('timeout', () => { req.destroy(Object.assign(new Error('timeout'), { code: 'LAB_TIMEOUT' })); });
        req.on('error', (e) => resolve({ status: 0, ms: Date.now() - started, timedOut: e.code === 'LAB_TIMEOUT', networkError: e.code !== 'LAB_TIMEOUT', message: e.message }));
        if (data) req.write(data);
        req.end();
    });
}

// One wall screen, as the real 2D and 3D walls do it: one live events connection to the kiosk server, and the leaves
// fetched again whenever it says the tree changed. Reports when each expected visitor's name first shows up.
function wallWatcher(base, ca, call) {
    const book = lab.wallBook();
    let fetching = false;
    let again = false;
    let stream = null;
    let closed = false;
    const look = async () => {
        if (fetching) { again = true; return; }
        fetching = true;
        do {
            again = false;
            const r = await call('GET', '/api/tree', { raw: true, timeoutMs: 30000 });
            if (r.status === 200) book.look(r.text, Date.now());
        } while (again && !closed);
        fetching = false;
    };
    const open = () => {
        if (closed) return;
        const lib = base.startsWith('https:') ? https : http;
        stream = lib.get(`${base}/api/tree/events`, { ca, headers: { Accept: 'text/event-stream' } }, (res) => {
            res.setEncoding('utf8');
            res.on('data', (chunk) => { if (/event: tree/.test(chunk)) look(); });
            res.on('end', () => { if (!closed) setTimeout(open, 3000); });
        });
        stream.on('error', () => { if (!closed) setTimeout(open, 3000); });
    };
    const fallback = setInterval(() => { if (book.waiting()) look(); }, 10000); // the walls' own timed check
    open();
    return {
        expect: book.expect,
        replied: book.replied,
        forget: book.forget,
        leafMs: book.leafMs,
        pending: book.waiting,
        close: () => { closed = true; clearInterval(fallback); if (stream) stream.destroy(); },
    };
}

// --- one visitor: questions, photo, processed photo, sign off, as the kiosk sends them
async function visitor(ctx, { name, email, localAddress, agent }) {
    const ms = {};
    const started = Date.now();
    const fail = (at, r) => ({ ok: false, name, failedAt: at, kind: lab.failureKind(r), status: r.status, ms });
    const q = await ctx.call('GET', '/api/feedback/questions', { localAddress, agent });
    ms.questions = q.ms;
    if (q.status !== 200) return fail('questions', q);
    const photo = await ctx.call('POST', '/api/feedback/save-photo', { localAddress, agent, body: { photo: ctx.photo, userName: name, device: 'kiosk' } });
    ms.photo = photo.ms;
    if (photo.status !== 200) return fail('photo', photo);
    const processed = await ctx.call('POST', '/api/feedback/save-processed-photo', { localAddress, agent, body: { photo: ctx.photo, userName: name, device: 'kiosk', theme: 'nature' } });
    ms.processed = processed.ms;
    if (processed.status !== 200) return fail('processed photo', processed);
    ctx.wall.expect(name); // before sending: the wall may fetch the leaf before the reply gets back here
    const submit = await ctx.call('POST', '/api/feedback/submit-feedback', {
        localAddress, agent, body: {
            userData: {
                name, email, pledge: ctx.pledge.text, pledgeTopic: ctx.pledge.topic,
                photoId: photo.json && photo.json.photoId, processedPhotoId: processed.json && processed.json.processedPhotoId,
                answers: ctx.answers,
            },
            device: 'kiosk', theme: 'nature',
        },
    });
    ms.submit = submit.ms;
    if (submit.status !== 200 || !submit.json || !submit.json.success) {
        ctx.wall.forget(name);
        return fail('sign off', submit);
    }
    ms.total = Date.now() - started;
    ctx.wall.replied(name, Date.now());
    return { ok: true, name, ms, doneAt: Date.now() };
}

async function tablet(ctx, { seq, index, count }) {
    // 127.77.<round>.<tablet>: a new address for every tablet of every round, so no limit carries over between rounds
    const localAddress = `127.77.${seq}.${index + 1}`;
    const agent = new ctx.lib.Agent({ keepAlive: true, maxSockets: 1, ca: ctx.ca });
    const out = [];
    try {
        for (let v = 1; v <= count && !stopping; v++) {
            const name = `${lab.NAME_PREFIX} ${ctx.run} s${seq}t${index + 1}v${v}`;
            const email = `${ctx.run}.s${seq}t${index + 1}v${v}@${lab.MAIL_DOMAIN}`;
            out.push(await visitor(ctx, { name, email, localAddress, agent }));
        }
    } finally {
        agent.destroy();
    }
    return out;
}

function readLines(file) {
    try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
}

// --- the lab database (test copy only): checks before, traces during, clean up after
async function labDb(env) {
    const mysql = require('mysql2/promise');
    const conn = await mysql.createConnection({
        host: env.DB_HOST || '127.0.0.1', port: Number(env.DB_PORT) || 3306, user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME,
    });
    const [[{ db }]] = await conn.query('SELECT DATABASE() AS db');
    if (db !== env.DB_NAME) { await conn.end(); throw new Error(`connected to ${db}, not ${env.DB_NAME}`); }
    return conn;
}
const visitorsOf = async (conn, prefix) => {
    const [rows] = await conn.query('SELECT u.id AS userId, u.name, f.id AS feedbackId FROM users u LEFT JOIN feedback f ON f.user_id = u.id WHERE u.name LIKE ?', [`${prefix}%`]);
    return rows;
};
async function tracesOf(conn, prefix) {
    const ids = (await visitorsOf(conn, prefix)).map((r) => r.feedbackId).filter(Boolean);
    if (!ids.length) return [];
    try {
        const [rows] = await conn.query('SELECT feedback_id, line_ms, gate_ms, save_ms, reply_ms, waited_behind FROM submission_traces WHERE feedback_id IN (?)', [ids]);
        return rows;
    } catch { return []; }
}
// every feedback row of the run with its number of answers and whether both photos are named in it
async function savedRows(conn, prefix) {
    const [rows] = await conn.query('SELECT u.name, f.id AS feedbackId, (SELECT COUNT(*) FROM feedback_answers a WHERE a.feedback_id = f.id) AS answers, '
        + '(f.photo_path IS NOT NULL AND f.processed_photo_path IS NOT NULL) AS photos FROM users u LEFT JOIN feedback f ON f.user_id = u.id WHERE u.name LIKE ?', [`${prefix}%`]);
    return rows;
}
async function cleanUp(conn, prefix) {
    const rows = await visitorsOf(conn, prefix);
    const userIds = [...new Set(rows.map((r) => r.userId))];
    const feedbackIds = rows.map((r) => r.feedbackId).filter(Boolean);
    if (feedbackIds.length) {
        try { await conn.query('DELETE FROM submission_traces WHERE feedback_id IN (?)', [feedbackIds]); } catch { /* no traces table */ }
        await conn.query('DELETE FROM feedback_answers WHERE feedback_id IN (?)', [feedbackIds]);
        await conn.query('DELETE FROM feedback WHERE id IN (?)', [feedbackIds]);
    }
    if (userIds.length) await conn.query('DELETE FROM users WHERE id IN (?)', [userIds]);
    const left = await visitorsOf(conn, prefix);
    return { users: userIds.length, signOffs: feedbackIds.length, left: left.length };
}

async function waitFor(check, ms, every = 300) {
    const until = Date.now() + ms;
    while (Date.now() < until) {
        const value = await check();
        if (value) return value;
        await sleep(every);
    }
    return null;
}

const fmt = (s) => (s === null || s === undefined ? '-' : s >= 10000 ? `${Math.round(s / 1000)} s` : `${(s / 1000).toFixed(1)} s`);
// a p95 with too few numbers behind it is not shown: the column says how many there were instead
const fmtP95 = (spread) => (spread.p95 === null && spread.n ? `n=${spread.n}` : fmt(spread.p95));
const fmtP50 = (spread) => (spread.p50 === null && spread.n ? `n=${spread.n}` : fmt(spread.p50));


(async () => {
    const env = process.env;
    const problems = [...lab.refusals({ port, env }), ...optionProblems];
    for (const p of problems.length ? [] : [port, lab.kioskPortOf(port)]) {
        if (!(await portFree(p))) problems.push(`Port ${p} is already in use on this PC (the lab uses ${port} and ${lab.kioskPortOf(port)}). Pick another one with --port.`);
    }
    if (problems.length) {
        console.error('The load lab did not start:\n- ' + problems.join('\n- '));
        process.exit(1);
    }

    const run = `r${crypto.randomBytes(3).toString('hex')}`;
    const prefix = `${lab.NAME_PREFIX} ${run} `;
    const result = { run, startedAt: new Date().toISOString(), port, kioskPort: lab.kioskPortOf(port), database: env.DB_NAME, steps: [], perTablet,
        settings: lab.runSettings(options), notes: [] };
    // the header comes first, so even a run that fails to connect or start its servers says what it ran on
    result.header = await lab.runHeader({ root: ROOT });
    let conn = null;
    let copy = null;
    const servers = [];
    let wall = null;
    let pcTimer = null;
    let exitCode = 0;
    try {
        conn = await labDb(env);
        result.header = await lab.runHeader({ root: ROOT, conn });
        // a run that was stopped hard (closed window, killed process) could not clean up: its visitors and copy go now,
        // unless another lab is still running (its server writes a sample every 250 ms)
        const copies = fs.readdirSync(os.tmpdir()).filter((n) => n.startsWith('kiosk-load-lab-')).map((n) => {
            const dir = path.join(os.tmpdir(), n);
            const times = [dir, path.join(dir, 'samples.jsonl')].map((p) => { try { return fs.statSync(p).mtimeMs; } catch { return 0; } });
            return { dir, lastActiveMs: Math.max(...times) };
        });
        const { live, stale } = lab.splitCopies(copies, Date.now());
        if (live.length) {
            console.log(`Another load lab looks like it is still running (${live.length} temp copy changed in the last ${lab.LIVE_COPY_MS / 60000} minutes), so nothing from earlier runs is cleaned up now.`);
        } else {
            const leftover = await cleanUp(conn, `${lab.NAME_PREFIX} `);
            for (const old of stale) removeCopy(old.dir);
            if (leftover.users || stale.length) {
                result.earlierRunCleanedUp = { visitors: leftover.users, copies: stale.length };
                console.log(`Cleaned up after an earlier run that was stopped: visitors ${leftover.users}, temp copies ${stale.length}.`);
            }
        }
        const [[{ n: questions }]] = await conn.query('SELECT COUNT(*) AS n FROM questions WHERE is_active = 1');
        const [[{ n: known }]] = await conn.query('SELECT COUNT(*) AS n FROM users WHERE email_encrypted IS NOT NULL');
        result.visitorsAlreadyInDb = Number(known);
        if (!Number(questions)) throw new Error(`${env.DB_NAME} has no active questions, so a sign off cannot be made`);

        copy = makeCopy();
        // the main server and the kiosk server, both from the copy and both under the guard, with the same random
        // key and secret (the real two servers share theirs too)
        const plan = lab.serverPlan({ copy, port });
        const files = plan[0].files;
        const kioskFiles = plan[1].files;
        const secrets = { secret: crypto.randomBytes(32).toString('hex'), key: crypto.randomBytes(32).toString('hex') };
        for (const one of plan) {
            const log = fs.openSync(one.log, 'a');
            const child = spawn(process.execPath, ['-r', GUARD, one.script], {
                cwd: copy, stdio: ['ignore', log, log], windowsHide: true,
                env: lab.serverEnv({ env, port, kioskPort: lab.kioskPortOf(port), nodePath: path.join(ROOT, 'node_modules'), files: one.files, ...secrets }),
            });
            fs.closeSync(log);
            const entry = { ...one, child, exited: null };
            child.on('exit', (code) => { entry.exited = code; });
            servers.push(entry);
        }

        for (const one of servers) {
            const guard = await waitFor(() => readOrNull(one.files.marker, true), 30000);
            if (!guard) throw new Error(`the lab's ${one.name} server did not confirm that mail is recorded and outside connections are blocked`);
            if (one.name === 'main') result.guard = { mail: guard.mail, network: guard.network };
        }

        // each server must answer and name the test database itself: its own answer decides, not the settings it got
        const certFile = path.join(copy, 'backend', 'certs', 'selfsigned.pem');
        let ctx = null;
        let kioskCall = null;
        for (const one of servers) {
            let db = null;
            const ready = await waitFor(async () => {
                if (one.exited !== null) return 'exited';
                const ca = one.name === 'main' ? readOrNull(certFile) || undefined : undefined; // the kiosk server is plain http
                const base = `${ca ? 'https' : 'http'}://127.0.0.1:${one.port}`;
                const call = caller(base, ca);
                const r = await call('GET', '/api/test-db', { timeoutMs: 3000 });
                if (r.status !== 200) return null;
                db = r.json && r.json.database;
                if (one.name === 'main') ctx = { base, ca, call, lib: ca ? https : http };
                else kioskCall = { base, call };
                return 'up';
            }, 90000, 1000);
            if (ready !== 'up') {
                const tail = String(readOrNull(one.log) || '').split('\n').slice(-15).join('\n');
                throw new Error(`the lab's ${one.name} server did not start${ready === 'exited' ? ` (it stopped with code ${one.exited})` : ''}.\n${tail}`);
            }
            if (db !== env.DB_NAME) throw new Error(`the lab's ${one.name} server uses the database ${db}, not ${env.DB_NAME}. Stopped before any visitor.`);
        }

        const sharp = require('sharp');
        // the kiosk sends its camera photo as a PNG (frontend/feedback/js/photo.js); a smooth 1280 x 720 PNG is about as big
        const noise = crypto.randomBytes(64 * 36 * 3);
        const png = await sharp(noise, { raw: { width: 64, height: 36, channels: 3 } }).resize(1280, 720).png().toBuffer();
        result.photoKb = Math.round(png.length / 1024);
        const parameters = JSON.parse(fs.readFileSync(path.join(copy, 'backend', 'data', 'parametersConfig.json'), 'utf8'));
        const preset = ((parameters.contentSettings || {}).pledgePresets || []).find((p) => p && p.text && p.topic);
        const [qs] = await conn.query('SELECT id, question_type FROM questions WHERE is_active = 1');
        const answers = {};
        for (const row of qs) answers[row.id] = row.question_type === 'rating' ? '4' : row.question_type === 'text' ? 'Load lab visit' : 'Yes';
        Object.assign(ctx, {
            run,
            photo: `data:image/png;base64,${png.toString('base64')}`,
            pledge: preset ? { text: preset.text, topic: preset.topic } : { text: 'I pledge to save energy', topic: 'sustainable-living' },
            answers,
        });
        // the wall screens get the tree from the kiosk server, which checks the database for changes every 2 s
        ctx.wall = wall = wallWatcher(kioskCall.base, undefined, kioskCall.call);
        await sleep(5000); // the wall connects and the servers finish their start up work before the first visitor

        console.log(`Load lab ${run}: main server on 127.0.0.1:${port}, kiosk server (wall) on 127.0.0.1:${lab.kioskPortOf(port)}, database ${env.DB_NAME} (${result.visitorsAlreadyInDb} visitors with an email already in it), photo ${result.photoKb} KB.`);
        console.log(`Steps: ${steps.join(', ')} tablets at once, ${perTablet} visitors each, one after another without a pause${options.repeat > 1 ? `, the whole list ${options.repeat} times` : ''}.`);
        console.log(`A p50 needs at least ${lab.MIN_P50_SAMPLES} numbers and a p95 at least ${lab.MIN_P95_SAMPLES}; with fewer the column shows how many there were (n=...).\n`);
        console.log('round     tablets  signed off  failed  per min  sign off p50/p95   save line p95  db save p95  wall p95  peak CPU  loop delay  db waiting  visitors in db');
        // the whole PC once a second: the servers, MySQL and the tablets of the lab share it
        const pcReadings = [];
        let cpusBefore = os.cpus();
        pcTimer = setInterval(() => {
            const now = os.cpus();
            pcReadings.push({ t: Date.now(), cpu: steady.cpuShare(cpusBefore, now), freeMb: Math.round(os.freemem() / 1048576) });
            cpusBefore = now;
        }, 1000);
        const everyVisitor = [];
        // one round: its tablets at once, then the wall, the traces and the server samples of that round only
        const runRound = async (round) => {
            const startedAt = Date.now();
            const count = round.perTablet || perTablet;
            const lists = await Promise.all(Array.from({ length: round.tablets }, (_, index) => tablet(ctx, { seq: round.seq, index, count })));
            const endedAt = Date.now();
            const visitors = lists.flat();
            everyVisitor.push(...visitors);
            if (!stopping) await waitFor(() => !wall.pending(), LEAF_WAIT_MS, 250);
            for (const v of visitors) if (v.ok) v.leafMs = wall.leafMs(v.name);
            const traces = await tracesOf(conn, `${prefix}s${round.seq}t`);
            const samples = readLines(files.samples).filter((s) => s.t >= startedAt && s.t <= endedAt && s.cpu !== undefined);
            const step = lab.summariseStep({ tablets: round.tablets, visitors, startedAt, endedAt, traces, samples });
            step.tail = steady.tail(step.totalsMs);
            step.overTime = steady.overTime({ visitors, samples, startedAt, endedAt });
            step.pc = steady.pcLoad(pcReadings, startedAt, endedAt);
            step.leavesMissing = visitors.filter((v) => v.ok && !Number.isFinite(v.leafMs)).length;
            step.kioskPeakCpuPercent = readLines(kioskFiles.samples).filter((s) => s.t >= startedAt && s.t <= endedAt && Number.isFinite(s.cpu))
                .reduce((m, s) => Math.max(m, s.cpu), 0);
            return step;
        };
        const printRow = (label, step) => console.log([
            label.padEnd(9), String(step.tablets).padEnd(8), `${step.signedOff}/${step.visitors}`.padEnd(11), String(step.failed).padEnd(7), String(step.perMinute).padEnd(8),
            `${fmtP50(step.ms.total)} / ${fmtP95(step.ms.total)}`.padEnd(18), fmtP95(step.server.lineMs).padEnd(14), fmtP95(step.server.saveMs).padEnd(12),
            fmtP95(step.leafMs).padEnd(9), `${step.peak.cpuPercent}%`.padEnd(9), `${step.peak.loopDelayMs} ms`.padEnd(11), String(step.peak.dbWaiting).padEnd(11), String(step.visitorsInDb ?? ''),
        ].join(' '));
        await lab.runRounds({ schedule, repeat: options.repeat, runRound, sleep, isStopping: () => stopping, onRow: printRow, into: result });
        // at the very end, so a save that was still running when its tablet gave up is in the table by now
        try { result.rows = steady.rowsCheck({ visitors: everyVisitor, rows: await savedRows(conn, prefix), answersSent: Object.keys(answers).length }); } catch (e) { result.rows = { ok: false, error: e.message }; }
        if (!result.rows.ok) exitCode = 1;
        result.verdict = lab.verdict(result.steps, { recovery: result.recovery || null });
        const limit = readLines(files.samples).find((s) => Number.isFinite(s.dbLimit));
        result.dbPoolLimit = limit ? limit.dbLimit : null;
        result.settingsFiles = lab.fileHashes(path.join(copy, 'backend', 'data'));
        const mail = readLines(files.mail);
        const all = [...readLines(files.samples), ...readLines(kioskFiles.samples)];
        result.mailRecorded = mail.length;
        result.blockedConnections = all.filter((s) => s.blocked).map((s) => `${s.blocked}:${s.port}`);
        result.programmesBlocked = [...new Set(all.filter((s) => s.refusedRun).map((s) => s.refusedRun))];
        result.notes.push('The lab servers and the tablets run on the same PC, so they share its CPU.');
        result.notes.push(`The wall time runs from the sign off's reply to the moment the name is in the tree that the lab's kiosk server (port ${lab.kioskPortOf(port)}) gives a wall screen. That server checks the database for changes every 2 s, so up to 2 s of it is that check, as on the real wall.`);
        result.notes.push('Pledge sentiment used the built in rules (PLEDGE_SENTIMENT_MODE=rules), not the local model.');
        result.notes.push('The lab servers may not start programmes, so their GPU, process list and event log reads (nvidia-smi, PowerShell) fail straight away; the time those reads take on the real kiosk is not in these numbers.');
        result.notes.push('Each tablet sends its next visitor straight away; real visitors take a minute or more to fill the form, so this is the worst case.');
        result.notes.push('The lab server has its own random encryption key, so it cannot read the emails already in the test database. Its email lookup fill is off (EMAIL_LOOKUP_FILL=off), so it never rewrites the lookup of visitors it did not create; every returning visitor check therefore decrypts every stored email and never matches, which costs more than on the real kiosk, where the filled lookup skips most of them. That cost also grows with every sign off of the run, so a later round (a higher step, a later repeat, the recovery step) runs on a bigger table than an earlier one; the visitors in db column shows how big it was when each round started.');
    } catch (error) {
        result.error = error.message;
        exitCode = 1;
        console.error(`\nThe load lab stopped: ${error.message}`);
    } finally {
        clearInterval(pcTimer);
        if (wall) wall.close();
        if (conn) {
            try { result.cleanUp = await cleanUp(conn, prefix); } catch (e) { result.cleanUp = { error: e.message }; exitCode = 1; }
            await conn.end().catch(() => {});
        }
        for (const { child } of servers) {
            if (child.exitCode !== null) continue;
            child.kill();
            await waitFor(() => child.exitCode !== null || child.signalCode !== null, 10000, 200);
        }
        try { result.copy = removeCopy(copy); } catch (e) { result.copy = `not removed: ${e.message}`; }
        result.endedAt = new Date().toISOString();
        const outDir = path.join(ROOT, 'backend', 'data', 'load-lab');
        fs.mkdirSync(outDir, { recursive: true });
        const outFile = path.join(outDir, `${result.startedAt.replace(/[:.]/g, '-')}-${run}.json`);
        fs.writeFileSync(outFile, JSON.stringify(result, null, 2));
        if (result.verdict) console.log(`\n${result.verdict}`);
        if (result.stoppedBecause) console.log(result.stoppedBecause);
        if (result.steps.length) console.log(steady.rowsLine(result.rows));
        if (result.cleanUp) console.log(result.cleanUp.error ? `Clean up failed: ${result.cleanUp.error}` : `Clean up: ${result.cleanUp.signOffs} sign offs and ${result.cleanUp.users} visitors deleted, ${result.cleanUp.left} left.`);
        if (result.mailRecorded !== undefined) console.log(`Mail recorded, not sent: ${result.mailRecorded}. Connections blocked: ${result.blockedConnections.length}${result.blockedConnections.length ? ` (${[...new Set(result.blockedConnections)].join(', ')})` : ''}.`);
        console.log(`Lab copy: ${result.copy}. Result: ${path.relative(ROOT, outFile)}`);
        process.exit(exitCode || (result.cleanUp && result.cleanUp.left ? 1 : 0));
    }
})();
// <Jun Kai end>
