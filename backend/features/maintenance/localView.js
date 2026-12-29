// Owner: Role 3, Jun Kai.
// What the Maintenance page can still show while the database does not answer (GET /api/admin/maintenance/local).
// Nothing here reads the database: the newest server readings come from the files on disk (serverReadings.js), the
// saved copies of incident readings from their own folder (incidentEvidence.js), the visitor path check and the kiosk
// server check from memory, and the audit entries that wait on this PC are counted in their folder
// (core/pendingAudit.js). The database is only asked whether it answers, and that
// question never holds the answer back for longer than PING_WAIT_MS.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const serverReadings = require('../aiops/serverReadings');

const WINDOW_MS = 30 * 60 * 1000;
// a reading is due every 30 seconds; after three missed ones the newest reading no longer shows how the server is now
const LATE_AFTER_MS = 3 * serverReadings.EVERY_MS;
const PING_WAIT_MS = 1500;
// shorter than the wait, so a connect that hangs ends itself before the wait is over and nothing is left behind
const PING_CONNECT_MS = 1000;
const NO_ANSWER_IN_TIME = 'no-answer-in-time';
// one database answer serves the requests of the next 3 seconds, so pages that ask often cannot pile up questions
const REUSE_MS = 3000;
const DAY_MS = 24 * 60 * 60 * 1000;
// a reading dated more than a minute after this PC's clock means the clock seems to have moved back. The files of the
// next day are read too, so such readings are found and never taken for the newest one
const AHEAD_MS = 60 * 1000;
const AHEAD_LOOK_MS = DAY_MS;
const POOL_NAME = /^[a-z][a-z0-9-]{0,39}$/;
const SERVER_NAMES = { admin: 'Admin server', kiosk: 'Kiosk server' };

// What only the database holds. The page lists these as "cannot be read", so none of them shows as empty or zero.
const UNAVAILABLE = Object.freeze([
    { key: 'incidents', name: 'Incidents: the list, their history and their files' },
    { key: 'checks', name: 'The visitor path checks of the past 7 days (the timeline and the reliability record)' },
    { key: 'resources', name: 'The saved CPU, memory, GPU and disk history, and the disk forecast' },
    { key: 'feedback', name: 'Sign offs and the recent feedback' },
    { key: 'playback', name: 'Playback of an earlier moment' },
    { key: 'settings', name: 'Admin accounts, questions and the other settings that are saved in the database' }
].map((item) => Object.freeze(item)));
// what the route sends when the list of saved copies failed: the same keys as a folder that could not be read
const UNREAD_SAVED = Object.freeze({ readable: false, total: null, shown: null, more: null, unreadable: null, evicted: null, rulesNow: null });

const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const timeOf = (value) => {
    const ms = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
};
const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

// 'unreachable': no answer came (refused, timed out, no connection); 'error': the database answered, with a MySQL error
const kindOf = (result) => (result.answers ? null : /^ER_/.test(result.reason) ? 'error' : 'unreachable');

// only an error code ever leaves this file. An error's own text can hold the database's address or login name
const codeOf = (error) => (error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(error.code) ? error.code : 'error');

const isSet = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
const poolNames = (list) => [...new Set(list.filter((name) => typeof name === 'string' && POOL_NAME.test(name)))];
const watchedOf = (line) => (Array.isArray(line.watched) ? poolNames(line.watched) : []);

// how many requests waited for a free database connection during the reading, counted over the pools that were
// watched for the whole reading only. null when the reading watched no pool or holds a count that is not a number, so
// "not measured" never shows as 0
function waitsOf(line) {
    const watched = watchedOf(line);
    if (!watched.length || !isSet(line.queued)) return null;
    for (const value of Object.values(line.queued)) if (num(value) === null || value < 0) return null;
    let total = 0;
    for (const name of watched) total += Object.prototype.hasOwnProperty.call(line.queued, name) ? line.queued[name] : 0;
    return total;
}

// the pools the wait count holds, and the pools the reading knows but did not watch for the whole of it (a pool made
// in the middle of a reading), so the page can say which ones the count leaves out
function poolsOf(line) {
    const watched = watchedOf(line);
    const known = poolNames([line.limits, line.queued].flatMap((set) => (isSet(set) ? Object.keys(set) : [])));
    return { poolsWatched: watched, poolsNotWatched: known.filter((name) => !watched.includes(name)) };
}

// one server's newest reading with its age. state: 'read', 'none' (no reading in the window), 'unreadable' (its file
// could not be read, or holds bytes but no reading that can be used, for example a line cut off by a power cut) or
// 'ahead' (its only readings are dated more than AHEAD_MS after this PC's clock). A figure the reading does not hold
// stays null. aheadMs: how far the newest reading dated after the clock is ahead, null when none is.
function serverView(key, lines, nowMs, cut = false) {
    const base = { key, name: SERVER_NAMES[key] || key };
    if (!Array.isArray(lines)) return { ...base, state: 'unreadable' };
    let last = null, lastAt = null, aheadAt = null, undated = false;
    for (const line of lines) {
        const at = isSet(line) ? timeOf(line.at) : null;
        if (at === null) { undated = true; continue; }
        if (at > nowMs + AHEAD_MS) {
            if (aheadAt === null || at > aheadAt) aheadAt = at;
            continue;
        }
        if (lastAt === null || at >= lastAt) { last = line; lastAt = at; }
    }
    const aheadMs = aheadAt === null ? null : aheadAt - nowMs;
    if (!last) {
        if (aheadMs !== null) return { ...base, state: 'ahead', aheadMs };
        return { ...base, state: undated || cut ? 'unreadable' : 'none' };
    }
    return {
        ...base,
        state: 'read',
        at: iso(lastAt),
        ageMs: Math.max(0, nowMs - lastAt),
        late: nowMs - lastAt > LATE_AFTER_MS,
        spanMs: num(last.spanMs),
        cpu: num(last.cpu),
        memoryMb: num(last.rssMb),
        loopP99Ms: num(last.loopP99Ms),
        loopMaxMs: num(last.loopMaxMs),
        poolWaits: waitsOf(last),
        ...poolsOf(last),
        aheadMs
    };
}

// the file the readings of one server and one day are kept in, named the way serverReadings.js names it
const readingsFile = (dir, server, ms) => path.join(dir, `${server}-${new Date(ms).toISOString().slice(0, 10)}.jsonl`);
const usable = (raw) => {
    try {
        const r = JSON.parse(raw);
        return !!r && Number.isFinite(Date.parse(r.at));
    } catch {
        return false;
    }
};

// whether the newest readings file of the window holds bytes but ends in no reading that can be used. Reads the same
// files readWindow reads, takes nothing from the request and never throws. An empty file holds no bytes: not cut off.
async function cutOff(dir, server, fromMs, toMs) {
    let cut = false;
    try {
        for (let day = Date.parse(new Date(fromMs).toISOString().slice(0, 10)); day <= toMs; day += DAY_MS) {
            let text;
            try { text = await fs.promises.readFile(readingsFile(dir, server, day), 'utf8'); } catch { continue; }
            if (!text.length) continue;
            const rows = text.split('\n').filter((raw) => raw.trim());
            cut = !rows.length || !usable(rows[rows.length - 1]);
        }
    } catch {
        return cut;
    }
    return cut;
}

// the visitor path check as the runner holds it in memory: its state and each step's state, never an error text
function pathView(status) {
    if (!status || typeof status !== 'object') return null;
    const run = status.lastRun && typeof status.lastRun === 'object' ? status.lastRun : null;
    const steps = run && Array.isArray(run.steps) ? run.steps : [];
    return {
        state: String(status.state || 'unknown'),
        note: status.note ? String(status.note) : null,
        checking: !!status.checking,
        checkedAt: run ? iso(timeOf(run.at)) : null,
        steps: steps.map((step) => ({ key: String(step.key), label: String(step.label || step.key), state: String(step.state) }))
    };
}

function createLocalView(given = {}) {
    const d = {
        now: () => Date.now(),
        // a clock that never jumps, for how long ago the last database answer came
        mono: () => performance.now(),
        waitMs: PING_WAIT_MS,
        reuseMs: REUSE_MS,
        readWindow: (fromMs, toMs) => serverReadings.readWindow(fromMs, toMs),
        dir: serverReadings.DIR,
        // a pool of its own with one connection: the question never waits behind other work, and other work never
        // waits behind it. waitForConnections off: a second question is refused at once instead of queued
        pool: () => require('../../core/db').sidePool('local-ping', 1, { connectTimeout: PING_CONNECT_MS, waitForConnections: false }),
        path: () => require('./runner').status(),
        pathRuns: () => require('./runner').pathInput().runs,
        kiosk: () => require('./kioskStatus').kioskServer(),
        healthRuns: () => require('../aiops/healthRecorder').runs(),
        // the saved copies of incident readings (incidentEvidence.js): the files on disk only, never the database
        saved: () => require('./incidentEvidence').listSaved(),
        audit: () => require('../../core/pendingAudit').counts(),
        // what to do first while the database does not answer (guideDatabaseDown.js)
        step: (database) => require('./guideDatabaseDown').forPing(database),
        ...given
    };
    const state = { inFlight: null, answeredAt: null, last: null, lastMono: 0 };

    // SELECT 1 on a new connection each time, so an idle connection that is long dead cannot make a database that is
    // back look down, and a database that stopped cannot look up. Always resolves, never later than waitMs.
    function ask() {
        return new Promise((resolve) => {
            const started = d.now();
            let done = false;
            let held = null;
            let timer = null;
            const close = (connection) => { try { connection.destroy(); } catch { /* already closed */ } };
            const finish = (answers, reason) => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                if (held) close(held);
                held = null;
                const at = d.now();
                resolve({ answers, reason, ms: Math.max(0, at - started), checkedAt: iso(at) });
            };
            timer = setTimeout(() => finish(false, NO_ANSWER_IN_TIME), d.waitMs);
            try {
                d.pool().getConnection((error, connection) => {
                    if (error) return finish(false, codeOf(error));
                    // the wait is already over: this connection is not needed any more
                    if (done) return close(connection);
                    held = connection;
                    try {
                        connection.query('SELECT 1', (err) => finish(!err, err ? codeOf(err) : null));
                    } catch (err) {
                        finish(false, codeOf(err));
                    }
                });
            } catch (error) {
                finish(false, codeOf(error));
            }
        });
    }

    // requests that arrive together share one question, and the answer serves the requests of the next reuseMs too. fresh: the
    // question of databaseWatch.js, which counts every answer and so never takes an older one
    function ping({ fresh = false } = {}) {
        const since = d.mono() - state.lastMono;
        if (!fresh && state.last && since >= 0 && since < d.reuseMs) return Promise.resolve(state.last);
        if (!state.inFlight) {
            state.inFlight = ask().then((result) => {
                state.inFlight = null;
                if (result.answers) state.answeredAt = d.now();
                state.last = result;
                state.lastMono = d.mono();
                return result;
            });
        }
        return state.inFlight;
    }

    // The newest moment the database is known to have answered, from memory only: this file's own question, a visitor
    // path check whose database step passed, or a System Health round whose database check passed. null when none of
    // them saw it answer since this server started.
    function lastAnswered() {
        let best = { at: state.answeredAt, from: state.answeredAt === null ? null : 'ping' };
        const offer = (at, from) => { if (at !== null && (best.at === null || at > best.at)) best = { at, from }; };
        try {
            for (const run of d.pathRuns() || []) {
                const step = (run.steps || []).find((s) => s.key === 'db');
                if (step && step.state === 'ok') offer(timeOf(run.at), 'path');
            }
        } catch { /* the path check has not started */ }
        try {
            for (const round of d.healthRuns() || []) {
                const check = (round.results || []).find((r) => r.key === 'database');
                if (check && check.status === 'ok') offer(timeOf(round.at), 'health');
            }
        } catch { /* the health rounds have not started */ }
        return best;
    }

    // Reads nothing from the request and never throws: a part that cannot be worked out says so instead.
    async function build() {
        const nowMs = d.now();
        const fromMs = nowMs - WINDOW_MS, toMs = nowMs + AHEAD_LOOK_MS;
        const [readings, database, preserved] = await Promise.all([
            Promise.resolve().then(() => d.readWindow(fromMs, toMs)).catch(() => null),
            ping(),
            // a list that failed or came back as something else reads as a folder that could not be read, never as no copies
            Promise.resolve().then(() => d.saved()).then((got) => (got !== null && typeof got === 'object' && !Array.isArray(got) ? got : { ...UNREAD_SAVED })).catch(() => ({ ...UNREAD_SAVED }))
        ]);
        const servers = [];
        for (const key of serverReadings.SERVERS) {
            const lines = readings ? readings[key] : null;
            const first = serverView(key, lines, nowMs);
            // no reading in the window: a file that holds only lines that cannot be used is not the same as no file
            servers.push(first.state === 'none' ? serverView(key, lines, nowMs, await cutOff(d.dir, key, fromMs, toMs)) : first);
        }
        let path = null, kiosk = null, audit = null;
        try { path = pathView(d.path()); } catch { path = null; }
        try { kiosk = d.kiosk() || null; } catch { kiosk = null; }
        try { audit = d.audit() || null; } catch { audit = null; }
        const seen = lastAnswered();
        const step = database.answers ? null : await Promise.resolve().then(() => d.step(database)).catch(() => null);
        return {
            at: iso(d.now()),
            live: {
                everyMs: serverReadings.EVERY_MS,
                windowMs: WINDOW_MS,
                servers,
                path,
                kiosk
            },
            database: { ...database, kind: kindOf(database), waitMs: d.waitMs, reuseMs: d.reuseMs, lastAnsweredAt: iso(seen.at), lastAnsweredFrom: seen.from, ...(step ? { step } : {}) },
            unavailable: UNAVAILABLE.map((item) => ({ ...item })),
            // the saved copies of incident readings as listSaved() gives them: { readable, total, shown, more, unreadable,
            // evicted, rulesNow }. readable: false means the folder could not be read, which never means that none is saved
            preserved,
            // the audit entries that wait on this PC as counts() gives them, numbers and one error code only: { readable,
            // waiting, damaged, oldestAt, stopped, notKept }. null or readable: false never means that none waits
            audit
        };
    }

    return { build, ping, _state: state };
}

module.exports = {
    ...createLocalView(), createLocalView, serverView, pathView, readingsFile, UNAVAILABLE, WINDOW_MS, LATE_AFTER_MS, PING_WAIT_MS, PING_CONNECT_MS,
    NO_ANSWER_IN_TIME, REUSE_MS, AHEAD_MS, AHEAD_LOOK_MS
};
// <Jun Kai end>
