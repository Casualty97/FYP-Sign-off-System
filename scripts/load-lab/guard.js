// Owner: Role 3, Jun Kai.
// Loaded into the load lab's own server before any of its code (node -r guard.js backend/server.js), never into
// the real kiosk. It does three things:
//  1. Mail: nodemailer's createTransport is replaced by a recorder, so a thank-you or fault email is written as
//     one JSON line into LOAD_LAB_MAIL and never sent, whatever the copied email settings say.
//  2. Network: a connection to anything that is not this PC (127.x, localhost, ::1) is refused and noted, so
//     nothing in the lab server can reach the internet or the school network. Starting a programme is refused too.
//     Only on a hosted GitHub runner, where no real kiosk can be, the long run lab lets its servers use the ports 3000 and
//     3003 and start the few programmes that only read (PowerShell, nvidia-smi), as they do on the kiosk PC.
//  3. Samples: every 250 ms one JSON line into LOAD_LAB_SAMPLES with the server's CPU, memory, event loop delay
//     and how many database connections are busy or waited for.
// It writes LOAD_LAB_MARKER once all three are in place; the lab refuses to send a visitor until it sees it.
// <Jun Kai start>
const fs = require('fs');
const net = require('net');
const path = require('path');
const childProcess = require('child_process');
const { monitorEventLoopDelay } = require('perf_hooks');
const { onHostedRunner } = require('./lab');

const MARKER = process.env.LOAD_LAB_MARKER;
const SAMPLES = process.env.LOAD_LAB_SAMPLES;
const SAMPLE_MS = Number(process.env.LOAD_LAB_SAMPLE_MS) || 250;
const HOSTED = onHostedRunner(process.env); // the lab passes the two names on only when it wants this
const MAIL = process.env.LOAD_LAB_MAIL;
if (!MARKER || !SAMPLES || !MAIL) {
    console.error('The load lab guard needs LOAD_LAB_MARKER, LOAD_LAB_SAMPLES and LOAD_LAB_MAIL. Stopping.');
    process.exit(1);
}
const note = (line) => { try { fs.appendFileSync(SAMPLES, JSON.stringify({ t: Date.now(), ...line }) + '\n'); } catch { /* the lab reads what it can */ } };

// 1. Mail recorder, on the same nodemailer the server will load (NODE_PATH points at the real node_modules)
const nodemailerPath = require.resolve('nodemailer', { paths: [process.env.NODE_PATH || process.cwd()] });
const nodemailer = require(nodemailerPath);
nodemailer.createTransport = function recorderTransport() {
    const done = (value, callback) => {
        if (typeof callback === 'function') process.nextTick(callback, null, value);
        return Promise.resolve(value);
    };
    return {
        sendMail(message, callback) {
            const to = [].concat(message && message.to ? message.to : []).join(',').split(',').filter((x) => x.trim()).length;
            fs.appendFileSync(MAIL, JSON.stringify({ t: Date.now(), to, subject: String((message && message.subject) || '').slice(0, 120) }) + '\n');
            return done({ messageId: 'load-lab-not-sent', accepted: [], rejected: [] }, callback);
        },
        verify(callback) { return done(true, callback); },
        close() {},
        on() { return this; },
        once() { return this; },
        use() { return this; },
        isIdle() { return true; },
    };
};

// 2. Only this PC: the target of every outgoing connection is checked before it opens
const isLoopback = (host) => {
    const h = String(host || 'localhost').trim().toLowerCase().replace(/^\[|\]$/g, '');
    return h === 'localhost' || h === '::1' || (net.isIPv4(h) && h.startsWith('127.'));
};
// the real kiosk runs on this PC too: the lab server's own checks of the kiosk server (port 3003) must not reach it
const REAL_PORTS = [3000, 3003];
const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
    const first = Array.isArray(args[0]) ? args[0][0] : args[0];
    const options = first && typeof first === 'object' ? first : { port: first, host: typeof args[1] === 'string' ? args[1] : undefined };
    const realKiosk = !HOSTED && REAL_PORTS.includes(Number(options.port));
    if (!options.path && (realKiosk || !isLoopback(options.host))) {
        note({ blocked: String(options.host || 'localhost').slice(0, 80), port: options.port });
        const why = realKiosk ? `the real kiosk's port ${options.port} is blocked` : `connections that leave this PC are blocked (${options.host})`;
        const error = Object.assign(new Error(`Load lab: ${why}`), { code: 'ELOADLAB' });
        process.nextTick(() => this.destroy(error));
        return this;
    }
    return originalConnect.apply(this, args);
};

// Programmes are blocked, not only noted: a programme the server starts is outside this guard, so it could reach
// the network or start a kiosk server on the real ports. The server's own reads (event log, process list, hardware)
// already handle a failed run, so they just get an error, the way a missing programme would give one.
const { EventEmitter } = require('events');
const { PassThrough } = require('stream');
const refuse = (name, command) => {
    const programme = path.basename(String(command)).slice(0, 60);
    note({ refusedRun: programme });
    return Object.assign(new Error(`Load lab: starting programmes is blocked (${name} ${programme})`), { code: 'ELOADLAB' });
};
// a child that never ran: it fails on the next tick like a programme that is not there, and never throws
const deadChild = (error, callback) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.stdio = [child.stdin, child.stdout, child.stderr];
    child.pid = undefined;
    child.exitCode = null;
    child.killed = false;
    child.kill = () => false;
    child.ref = () => child;
    child.unref = () => child;
    process.nextTick(() => {
        if (typeof callback === 'function') callback(error, '', '');
        if (child.listenerCount('error')) child.emit('error', error);
        child.stdout.end();
        child.stderr.end();
        child.exitCode = 1;
        child.emit('exit', 1, null);
        child.emit('close', 1, null);
    });
    return child;
};
const READERS = ['powershell', 'powershell.exe', 'nvidia-smi', 'nvidia-smi.exe', 'typeperf', 'typeperf.exe'];
for (const name of ['spawn', 'exec', 'execFile', 'fork']) {
    const original = childProcess[name];
    childProcess[name] = function blockedRun(command, ...rest) {
        if (HOSTED && name === 'execFile' && READERS.includes(path.basename(String(command)).toLowerCase())) return original.call(this, command, ...rest);
        return deadChild(refuse(name, command), rest.reverse().find((arg) => typeof arg === 'function'));
    };
}
for (const name of ['execSync', 'execFileSync']) {
    childProcess[name] = function blockedRunSync(command) { throw refuse(name, command); };
}
childProcess.spawnSync = function blockedSpawnSync(command) {
    const error = refuse('spawnSync', command);
    return { pid: 0, output: [null, '', ''], stdout: '', stderr: '', status: null, signal: null, error };
};

// 3. Samples
const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
let lastCpu = process.cpuUsage();
let lastAt = process.hrtime.bigint();
let pool = null;
const findPool = () => {
    if (pool) return pool;
    const id = Object.keys(require.cache).find((k) => k.endsWith(path.join('backend', 'core', 'db.js')));
    pool = id && require.cache[id].exports && require.cache[id].exports.pool ? require.cache[id].exports.pool : null;
    return pool;
};
const size = (list) => (list && Number.isFinite(list.length) ? list.length : null);
const timer = setInterval(() => {
    const now = process.hrtime.bigint();
    const used = process.cpuUsage(lastCpu);
    const wallUs = Number(now - lastAt) / 1000;
    lastCpu = process.cpuUsage();
    lastAt = now;
    const p = findPool();
    const all = p ? size(p._allConnections) : null;
    const free = p ? size(p._freeConnections) : null;
    note({
        cpu: Math.round(((used.user + used.system) / wallUs) * 1000) / 10, // percent of one CPU core
        rssMb: Math.round(process.memoryUsage().rss / 1048576),
        loopP99Ms: Math.round(loop.percentile(99) / 1e5) / 10,
        dbInUse: all !== null && free !== null ? all - free : null,
        dbWaiting: p ? size(p._connectionQueue) : null,
        dbLimit: p && p.config && Number.isFinite(p.config.connectionLimit) ? p.config.connectionLimit : null,
    });
    loop.reset();
}, SAMPLE_MS);
timer.unref();

fs.writeFileSync(MARKER, JSON.stringify({ pid: process.pid, mail: 'recorder', network: HOSTED ? 'this runner only' : 'this PC only, not ports 3000 and 3003', nodemailer: nodemailerPath, at: new Date().toISOString() }));
// <Jun Kai end>
