// Owner: Role 3, Jun Kai.
// What the visitor load lab (scripts/load-lab.js) and the long run lab (scripts/long-run.js) share: the throwaway copy of
// the kiosk, its two servers under the guard, one made up visitor, and the test database with its clean up.
// <Jun Kai start>
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn } = require('child_process');
const lab = require('./lab');

const ROOT = path.resolve(__dirname, '..', '..');
const GUARD = path.join(__dirname, 'guard.js');
const COPY_PREFIX = 'kiosk-load-lab-'; // only folders in temp with this name are ever removed
const { REQUEST_TIMEOUT_MS } = lab;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// reads a file straight away; null while it is not there yet (or, for JSON, not fully written yet)
const readOrNull = (file, asJson) => {
    try {
        const text = fs.readFileSync(file, asJson ? 'utf8' : undefined);
        return asJson ? JSON.parse(text) : text;
    } catch { return null; }
};

const portFree = (p) => new Promise((resolve) => {
    const probe = net.createServer().once('error', () => resolve(false)).once('listening', () => probe.close(() => resolve(true)));
    probe.listen(p, '127.0.0.1');
});

// --- the throwaway copy: backend (without its settings, certificates and cache), database and package.json.
// Nothing is linked: the server finds its packages through NODE_PATH. A lab that opens the pages gets all of frontend and
// assets. One that only calls the API gets the scripts of the admin page alone, because the server loads some of them too.
function makeCopy({ pages = false, settings = {} } = {}) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), COPY_PREFIX));
    const skip = new Set(['data', 'cache', 'certs', '.env', 'node_modules'].map((n) => path.join(ROOT, 'backend', n)));
    fs.cpSync(path.join(ROOT, 'backend'), path.join(dir, 'backend'), { recursive: true, filter: (src) => !skip.has(src) });
    fs.cpSync(path.join(ROOT, 'database'), path.join(dir, 'database'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(dir, 'package.json'));
    for (const empty of ['frontend', 'assets', path.join('backend', 'data')]) fs.mkdirSync(path.join(dir, empty), { recursive: true });
    for (const folder of pages ? ['frontend', 'assets'] : [path.join('frontend', 'admin', 'js')]) fs.cpSync(path.join(ROOT, folder), path.join(dir, folder), { recursive: true });
    for (const [name, value] of Object.entries(settings)) fs.writeFileSync(path.join(dir, 'backend', 'data', name), JSON.stringify(value));
    return dir;
}

// Removes the copy only when it is the lab's own folder in temp and holds no link that leads outside it
function removeCopy(dir) {
    if (!dir) return 'no copy was made';
    const temp = fs.realpathSync(os.tmpdir());
    if (path.dirname(fs.realpathSync(dir)) !== temp || !path.basename(dir).startsWith(COPY_PREFIX)) return `kept ${dir}: it is not the lab's own temp folder`;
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
// jar: an object that keeps the cookies of one browser ({ name: value }); without one every request is a stranger's
function caller(base, ca) {
    const lib = base.startsWith('https:') ? https : http;
    return (method, route, { body, localAddress, agent, timeoutMs = REQUEST_TIMEOUT_MS, raw = false, jar = null } = {}) => new Promise((resolve) => {
        const started = Date.now();
        const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
        const req = lib.request(`${base}${route}`, {
            method, agent, localAddress, ca, timeout: timeoutMs,
            headers: Object.assign({ Accept: 'application/json' }, data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {},
                jar && Object.keys(jar).length ? { Cookie: Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        }, (res) => {
            const chunks = [];
            if (jar) for (const line of res.headers['set-cookie'] || []) {
                const [, name, value] = /^([^=;]+)=([^;]*)/.exec(line) || [];
                if (name && value) jar[name] = value; else if (name) delete jar[name];
            }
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

// --- one visitor: questions, photo, processed photo, sign off, as the kiosk sends them
async function visitor(ctx, { name, email, localAddress, agent, jar }) {
    const ms = {};
    const started = Date.now();
    const fail = (at, r) => ({ ok: false, name, failedAt: at, kind: lab.failureKind(r), status: r.status, ms });
    const q = await ctx.call('GET', '/api/feedback/questions', { localAddress, agent, jar });
    ms.questions = q.ms;
    if (q.status !== 200) return fail('questions', q);
    const photo = await ctx.call('POST', '/api/feedback/save-photo', { localAddress, agent, jar, body: { photo: ctx.photo, userName: name, device: 'kiosk' } });
    ms.photo = photo.ms;
    if (photo.status !== 200) return fail('photo', photo);
    const processed = await ctx.call('POST', '/api/feedback/save-processed-photo', { localAddress, agent, jar, body: { photo: ctx.photo, userName: name, device: 'kiosk', theme: 'nature' } });
    ms.processed = processed.ms;
    if (processed.status !== 200) return fail('processed photo', processed);
    ctx.wall.expect(name); // before sending: the wall may fetch the leaf before the reply gets back here
    const submit = await ctx.call('POST', '/api/feedback/submit-feedback', {
        localAddress, agent, jar, body: {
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

// Starts the lab's servers from the copy, each under the guard. Nobody may use a server before it said itself that mail is
// recorded and which database it is on: its own answer decides, not the settings it got. Every started server is put into
// `servers` at once, so the caller can stop it when a later step fails.
async function startServers({ plan, copy, envOf, dbName, servers, preload = [], ipc = false }) {
    for (const one of plan) {
        const log = fs.openSync(one.log, 'a');
        const child = spawn(process.execPath, [GUARD, ...preload].flatMap((file) => ['-r', file]).concat(one.script), {
            cwd: copy, stdio: ['ignore', log, log, ...(ipc ? ['ipc'] : [])], windowsHide: true, env: envOf(one),
        });
        fs.closeSync(log);
        const entry = { ...one, child, exited: null };
        child.on('exit', (code) => { entry.exited = code; });
        servers.push(entry);
    }
    for (const one of servers) {
        one.guard = await waitFor(() => readOrNull(one.files.marker, true), 30000);
        if (!one.guard) throw new Error(`the lab's ${one.name} server did not confirm that mail is recorded and outside connections are blocked`);
    }
    const certFile = path.join(copy, 'backend', 'certs', 'selfsigned.pem');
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
            Object.assign(one, { base, ca, call, lib: ca ? https : http });
            return 'up';
        }, 90000, 1000);
        if (ready !== 'up') {
            const tail = String(readOrNull(one.log) || '').split('\n').slice(-15).join('\n');
            throw new Error(`the lab's ${one.name} server did not start${ready === 'exited' ? ` (it stopped with code ${one.exited})` : ''}.\n${tail}`);
        }
        if (db !== dbName) throw new Error(`the lab's ${one.name} server uses the database ${db}, not ${dbName}. Stopped before any visitor.`);
    }
}
async function stopServers(servers) {
    for (const { child } of servers) {
        if (child.exitCode !== null) continue;
        child.kill();
        await waitFor(() => child.exitCode !== null || child.signalCode !== null, 10000, 200);
    }
}

// --- the photo and the answers a made up visitor sends
async function visitorKit({ conn, copy }) {
    const sharp = require('sharp');
    // the kiosk sends its camera photo as a PNG (frontend/feedback/js/photo.js); a smooth 1280 x 720 PNG is about as big
    const noise = crypto.randomBytes(64 * 36 * 3);
    const png = await sharp(noise, { raw: { width: 64, height: 36, channels: 3 } }).resize(1280, 720).png().toBuffer();
    const parameters = JSON.parse(fs.readFileSync(path.join(copy, 'backend', 'data', 'parametersConfig.json'), 'utf8'));
    const preset = ((parameters.contentSettings || {}).pledgePresets || []).find((p) => p && p.text && p.topic);
    const [qs] = await conn.query('SELECT id, question_type FROM questions WHERE is_active = 1');
    const answers = {};
    for (const row of qs) answers[row.id] = row.question_type === 'rating' ? '4' : row.question_type === 'text' ? 'Load lab visit' : 'Yes';
    return {
        photoKb: Math.round(png.length / 1024),
        photo: `data:image/png;base64,${png.toString('base64')}`,
        pledge: preset ? { text: preset.text, topic: preset.topic } : { text: 'I pledge to save energy', topic: 'sustainable-living' },
        answers,
    };
}

module.exports = {
    ROOT, COPY_PREFIX, sleep, readOrNull, readLines, portFree, waitFor, makeCopy, removeCopy, caller, visitor, visitorKit,
    startServers, stopServers, labDb, visitorsOf, tracesOf, savedRows, cleanUp,
};
// <Jun Kai end>
