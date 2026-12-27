// Owner: Role 3, Jun Kai.
// Loaded into each server of the long run lab (scripts/long-run.js) after guard.js, never into the real kiosk. The lab asks
// over the ipc channel for one reading a minute, and the answer holds what can grow inside a server: the memory before and
// after a forced collection, the open handles by kind, the database pools, the sessions, and how late the event loop was.
// Memory that is only waiting for the collector is gone after the forced collection, so a rise that is left is still held.
//
// LOAD_LAB_LEAK puts a leak in on purpose, so a run can prove that the lab would see one:
//   requests     every request leaves 20 KB in an array that nothing empties
//   connections  every eighth reading takes a database connection out of the pool and never gives it back
//   timers       every reading starts a timer that is never stopped
// <Jun Kai start>
const path = require('path');
const v8 = require('v8');
const vm = require('vm');
const { monitorEventLoopDelay } = require('perf_hooks');
const channel = require('diagnostics_channel');

v8.setFlagsFromString('--expose-gc');
const collect = vm.runInNewContext('gc');
const STARTED = Date.now(); // the same in every reading, so a server that started again is told apart from a late reading
const Timeout = (() => { const one = setTimeout(() => {}, 0); clearTimeout(one); return one.constructor; })();
const LEAKS = String(process.env.LOAD_LAB_LEAK || '').split(',').filter(Boolean);
const mb = (bytes) => Math.round(bytes / 10485.76) / 100;
const memory = () => {
    const m = process.memoryUsage();
    return { rssMb: mb(m.rss), heapMb: mb(m.heapUsed), heapTotalMb: mb(m.heapTotal), externalMb: mb(m.external), buffersMb: mb(m.arrayBuffers) };
};

// requests that came in, counted by Node itself
let requests = 0;
const kept = [];
channel.subscribe('http.server.request.start', () => {
    requests++;
    if (LEAKS.includes('requests')) kept.push(Buffer.alloc(20 * 1024, requests % 256).toString('latin1'));
});

// the session store of express-session keeps every session in memory: each store that saves one is counted
const stores = new Set();
try {
    const Memory = require(require.resolve('express-session/session/memory', { paths: [process.env.NODE_PATH || process.cwd()] }));
    const set = Memory.prototype.set;
    Memory.prototype.set = function countedSet(...args) { stores.add(this); return set.apply(this, args); };
} catch { /* another store: the reading then says null */ }
const sessions = () => (stores.size ? [...stores].reduce((n, s) => n + Object.keys(s.sessions || {}).length, 0) : null);

const loop = monitorEventLoopDelay({ resolution: 10 });
loop.enable();
const ms = (ns) => Math.round(ns / 1e4) / 100;

let db = null;
function pools() {
    const id = Object.keys(require.cache).find((k) => k.endsWith(path.join('backend', 'core', 'db.js')));
    if (id) db = require.cache[id].exports;
    if (!db || typeof db.pools !== 'function') return null;
    const size = (list) => (list && Number.isFinite(list.length) ? list.length : null);
    return Object.fromEntries(db.pools().map(([name, pool]) => {
        const all = size(pool._allConnections), free = size(pool._freeConnections);
        return [name, { open: all, inUse: all === null || free === null ? null : all - free, waiting: size(pool._connectionQueue), limit: pool.config && pool.config.connectionLimit }];
    }));
}

let readings = 0;
function leakOnPurpose() {
    if (LEAKS.includes('timers')) setInterval(() => {}, 60000).unref();
    if (LEAKS.includes('connections') && db && readings % 8 === 0) db.pool.getConnection((error, connection) => { if (connection) kept.push(connection); });
}

function reading() {
    readings++;
    const before = memory();
    collect();
    const after = memory();
    const kinds = {};
    for (const name of process.getActiveResourcesInfo()) kinds[name] = (kinds[name] || 0) + 1;
    const cpu = process.cpuUsage();
    const out = {
        started: STARTED, upSeconds: Math.round(process.uptime()), before, after, kinds, requests,
        // all timers in memory: Node's own list of open things leaves out the ones that do not keep the process alive
        timers: v8.queryObjects(Timeout, { format: 'count' }), sessions: sessions(), pools: pools(),
        loop: { typicalMs: ms(loop.percentile(50)), p99Ms: ms(loop.percentile(99)), maxMs: ms(loop.max) },
        cpuSeconds: Math.round((cpu.user + cpu.system) / 1e4) / 100,
    };
    loop.reset();
    leakOnPurpose();
    return out;
}

process.on('message', (message) => {
    if (!message || !message.lab) return;
    const answer = { lab: message.lab, id: message.id };
    try {
        if (message.lab === 'reading') answer.reading = reading();
        if (message.lab === 'snapshot') { collect(); answer.file = v8.writeHeapSnapshot(message.file); }
    } catch (error) { answer.error = error.message; }
    process.send(answer, () => {});
});
process.channel.unref();
// <Jun Kai end>
