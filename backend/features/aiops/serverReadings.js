// Owner: Role 3, Jun Kai.
// Readings from inside the two kiosk server processes (the admin server and the kiosk server), so the incident file can
// say whether a server itself was part of a problem. Only Node's own documented interfaces are read: process.cpuUsage,
// process.memoryUsage, os.totalmem, os.cpus, v8.getHeapStatistics, perf_hooks.monitorEventLoopDelay and the database pools' 'enqueue' event
// (a request found every connection in use and had to wait). Nothing here sends a query, so a struggling database is
// never asked anything. Every 30 s each server adds one line to backend/data/server-readings/<server>-<UTC day>.jsonl;
// a server deletes its own files older than 3 days. Started by backend/server.js and backend/kioskServer.js only.
// Each line covers the time since the reading before it, saved or not: spanMs is that time on a clock that never jumps
// and cpuMs the CPU time the process used in it, so a reading that could not be saved leaves a hole the incident file sees.
// mysql2 has no event for a waiting request that gets its connection, so the pool part is how many requests had to wait
// in that time, not how many are waiting now; watched names the pools whose waits were counted for all of that time.
// <Jun Kai start>
const fs = require('fs');
const os = require('os');
const path = require('path');
const v8 = require('v8');
const { monitorEventLoopDelay, performance } = require('perf_hooks');
const clockCheck = require('../../core/clockCheck');

const EVERY_MS = 30 * 1000;
const KEEP_DAYS = 3;
const DAY_MS = 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const DIR = path.join(__dirname, '..', '..', 'data', 'server-readings');
const SERVERS = ['admin', 'kiosk'];
const FILE_NAME = /^(admin|kiosk)-(\d{4}-\d{2}-\d{2})\.jsonl$/;

const state = {
    timer: null, server: null, dir: DIR, poolsOf: () => [], loop: null, lastCpu: null, lastAt: 0, lastMono: 0, started: null,
    pools: [], watched: new WeakSet(), queued: {}, lastPrune: 0, lines: 0, lastError: null, warned: false, afterReset: 0, resets: 0, every: EVERY_MS, lastTimer: 0
};

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const fileOf = (dir, server, ms) => path.join(dir, `${server}-${dayOf(ms)}.jsonl`);
const mb = (bytes) => (Number.isFinite(bytes) ? Math.round(bytes / 1048576) : null);
// the delay histogram times the gaps between its own 20 ms timer, so an idle server reads about 20 to 45 ms; only the
// part above the 20 ms step is kept, which is how late the timer ran (measured: a 300 ms block read 333 ms)
const STEP_MS = 20;
const lateOf = (ns) => (Number.isFinite(ns) && ns > 0 ? Math.max(0, Math.round(ns / 1e6) - STEP_MS) : null);

// the database pools of this process (core/db.js), each with the moment its waits are counted from: -Infinity for a
// pool there when the readings start or reported by db.onNewPool as it is made, so none of its waits is missed; now for
// a pool only found at a reading, which is then counted as watched from the next reading on
function watchPools(pools, since = performance.now()) {
    for (const [name, pool] of pools || []) {
        if (!pool || typeof pool.on !== 'function' || state.watched.has(pool)) continue;
        state.watched.add(pool);
        state.pools.push([name, pool, since]);
        pool.on('enqueue', () => { state.queued[name] = (state.queued[name] || 0) + 1; });
    }
}

// one line from the numbers gathered since the line before; pure, so the unit tests give it made up numbers
function lineOf({ now, mono, spanMs, cpuMicros, mem, heapLimit, loopP99Ns, loopMaxNs, afterResetMs = 0, pcMem, cores, queued, limits, watched, pid, started }) {
    const spanned = Number.isFinite(spanMs) && spanMs > 0;
    // the monitor's figure, or how late a check after its last reset ran when that is longer (see afterReset)
    const loopMax = Number.isFinite(afterResetMs) && afterResetMs > 0 ? Math.max(lateOf(loopMaxNs) || 0, Math.round(afterResetMs)) : lateOf(loopMaxNs);
    return {
        at: new Date(now).toISOString(),
        pid,
        started,
        // a clock that never jumps, in ms since this process started: only comparable inside one process
        mono: Number.isFinite(mono) ? Math.round(mono) : null,
        spanMs: spanned ? Math.round(spanMs) : null,
        cpuMs: spanned && Number.isFinite(cpuMicros) ? Math.round(cpuMicros / 1000) : null,
        // % of one core's worth of CPU time over the span, all the process's threads together
        cpu: spanned && Number.isFinite(cpuMicros) ? Math.round(cpuMicros / 1000 / spanMs * 100) : null,
        rssMb: mb(mem && mem.rss),
        heapMb: mb(mem && mem.heapUsed),
        heapLimitMb: mb(heapLimit),
        loopP99Ms: loopMax === null ? null : lateOf(loopP99Ns),
        loopMaxMs: loopMax,
        pcMemMb: mb(pcMem),
        cores: Number.isFinite(cores) ? cores : null,
        queued: { ...queued },
        limits: { ...limits },
        watched: [...(watched || [])]
    };
}

function note(err) {
    state.lastError = err.message;
    if (state.warned) return;
    state.warned = true;
    console.warn('[server readings] a reading could not be saved:', err.message);
}

// deletes this server's own files older than KEEP_DAYS; the other server cleans its own
async function prune(dir, server, now) {
    const oldest = dayOf(now - KEEP_DAYS * DAY_MS);
    let names;
    try { names = await fs.promises.readdir(dir); } catch { return 0; }
    let removed = 0;
    for (const name of names) {
        const m = FILE_NAME.exec(name);
        if (!m || m[1] !== server || m[2] >= oldest) continue;
        try {
            await fs.promises.unlink(path.join(dir, name));
            removed += 1;
        } catch { /* tried again in an hour */ }
    }
    return removed;
}

// reset() also drops the monitor's last sample time, so a block that starts before the monitor's next 20 ms sample is
// in no reading (measured: a 1 s block that started 0 to 2 ms after a reset read 12 to 19 ms). Another 30 s timer that
// runs right after tick() would land there every time. These one-off checks run back to back from the reset until the
// monitor has a sample again, so such a block holds one of them up, and how late it ran goes into the next reading.
function afterReset(from, run = state.resets) {
    setTimeout(() => {
        if (run !== state.resets) return; // a newer reset or a stop started a new reading
        const now = performance.now();
        state.afterReset = Math.max(state.afterReset, now - from - 2 * STEP_MS);
        if (state.timer && state.loop && state.loop.count === 0) afterReset(now, run);
    }, 2 * STEP_MS).unref();
}

// the timer's own call: the reading waits for the end of this turn of the loop. A block that ends just as the reading is
// due can let the reading's timer run before the monitor's held back sample (another timer due then is enough), and the
// reset would drop that sample (measured: a 450 ms block read 12 to 19 ms). By the end of the turn the monitor has
// recorded it. How late this timer ran, and how long the rest of its turn took, are time the server was held up too, so
// both go into the reading as well; both can only read short.
function onTimer() {
    const ran = performance.now();
    const late = ran - state.lastTimer - state.every;
    state.lastTimer = ran;
    setImmediate(() => {
        state.afterReset = Math.max(state.afterReset, late, performance.now() - ran);
        tick();
    });
}

// one reading; returns the line once it is written (the unit tests wait for it, the timer does not)
async function tick() {
    const now = Date.now();
    const mono = performance.now();
    try { watchPools(state.poolsOf(), mono); } catch { /* the pools already watched stay watched */ }
    const cpu = process.cpuUsage();
    const limits = {};
    const watched = [];
    for (const [name, pool, since] of state.pools) {
        const limit = pool.config && Number(pool.config.connectionLimit);
        if (Number.isFinite(limit)) limits[name] = limit;
        if (since <= state.lastMono) watched.push(name);
    }
    const line = lineOf({
        now,
        mono,
        spanMs: mono - state.lastMono,
        cpuMicros: (cpu.user - state.lastCpu.user) + (cpu.system - state.lastCpu.system),
        mem: process.memoryUsage(),
        heapLimit: v8.getHeapStatistics().heap_size_limit,
        loopP99Ns: state.loop.percentile(99),
        loopMaxNs: state.loop.max,
        afterResetMs: state.afterReset,
        pcMem: os.totalmem(),
        cores: os.cpus().length,
        queued: state.queued,
        limits,
        watched,
        pid: process.pid,
        started: state.started
    });
    state.loop.reset();
    state.resets += 1;
    state.afterReset = 0;
    afterReset(performance.now());
    state.queued = {};
    state.lastCpu = cpu;
    state.lastAt = now;
    state.lastMono = mono;
    const { dir, server } = state;
    if (clockCheck.due(state.lastPrune, now, PRUNE_EVERY_MS)) {
        state.lastPrune = now;
        prune(dir, server, now).catch(() => {});
    }
    try {
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.appendFile(fileOf(dir, server, now), JSON.stringify(line) + '\n');
        state.lines += 1;
        state.lastError = null;
    } catch (err) {
        note(err);
    }
    return line;
}

// server: 'admin' or 'kiosk'; pools: a function giving [name, pool] pairs; onNewPool: core/db.js onNewPool, which
// reports each pool as it is made. The timer never keeps the process alive.
function start({ server, pools, onNewPool, dir = DIR, every = EVERY_MS } = {}) {
    if (state.timer || !SERVERS.includes(server)) return false;
    state.server = server;
    state.dir = dir;
    state.poolsOf = typeof pools === 'function' ? pools : () => [];
    state.started = new Date(Math.round((Date.now() - process.uptime() * 1000) / 1000) * 1000).toISOString();
    state.loop = monitorEventLoopDelay({ resolution: STEP_MS });
    state.loop.enable();
    state.resets += 1;
    state.afterReset = 0;
    afterReset(performance.now());
    state.lastCpu = process.cpuUsage();
    state.lastAt = Date.now();
    state.lastMono = performance.now();
    try { watchPools(state.poolsOf(), -Infinity); } catch { /* found again at the next reading */ }
    if (typeof onNewPool === 'function') onNewPool((name, pool) => watchPools([[name, pool]], -Infinity));
    state.every = every; // only the unit tests read more often
    state.lastTimer = performance.now();
    state.timer = setInterval(onTimer, every);
    state.timer.unref();
    return true;
}

function stop() {
    if (state.timer) clearInterval(state.timer);
    if (state.loop) state.loop.disable();
    state.resets += 1;
    state.timer = null;
}

function status() {
    return { server: state.server, started: !!state.timer, lines: state.lines, lastError: state.lastError };
}

// both servers' lines from fromMs to toMs, oldest first. A missing file or a damaged line is skipped; a file that
// exists but cannot be read gives null for that server, so the page says "could not be read", not "no readings".
// The lines are looked for where this process writes its own.
async function readWindow(fromMs, toMs, dir = state.dir) {
    const out = {};
    for (const server of SERVERS) {
        let lines = [];
        for (let day = Date.parse(dayOf(fromMs)); day <= toMs && lines; day += DAY_MS) {
            let text;
            try {
                text = await fs.promises.readFile(fileOf(dir, server, day), 'utf8');
            } catch (err) {
                if (err.code === 'ENOENT') continue;
                lines = null;
                break;
            }
            for (const raw of text.split('\n')) {
                if (!raw.trim()) continue;
                let r;
                try { r = JSON.parse(raw); } catch { continue; }
                const at = r && Date.parse(r.at);
                if (Number.isFinite(at) && at >= fromMs && at <= toMs) lines.push(r);
            }
        }
        out[server] = lines && lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    }
    return out;
}

module.exports = { start, stop, status, readWindow, lineOf, watchPools, prune, tick, EVERY_MS, KEEP_DAYS, SERVERS, DIR, _state: state };
// <Jun Kai end>
