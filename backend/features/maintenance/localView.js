// Owner: Role 3, Jun Kai.
// What the Maintenance page can still show while the database does not answer (GET /api/admin/maintenance/local).
// Nothing here reads the database: the newest server readings come from the files on disk (serverReadings.js), the
// visitor path check and the kiosk server check from memory. The database is only asked whether it answers, and that
// question never holds the answer back for longer than PING_WAIT_MS.
// <Jun Kai start>
const serverReadings = require('../aiops/serverReadings');

const WINDOW_MS = 30 * 60 * 1000;
// a reading is due every 30 seconds; after three missed ones the newest reading no longer shows how the server is now
const LATE_AFTER_MS = 3 * serverReadings.EVERY_MS;
const PING_WAIT_MS = 1500;
// shorter than the wait, so a connect that hangs ends itself before the wait is over and nothing is left behind
const PING_CONNECT_MS = 1000;
const NO_ANSWER_IN_TIME = 'no-answer-in-time';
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

const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const timeOf = (value) => {
    const ms = typeof value === 'number' ? value : Date.parse(value);
    return Number.isFinite(ms) ? ms : null;
};
const iso = (ms) => (ms === null ? null : new Date(ms).toISOString());

// only an error code ever leaves this file. An error's own text can hold the database's address or login name
const codeOf = (error) => (error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(error.code) ? error.code : 'error');

// how many requests waited for a free database connection during the reading. null when the reading watched no pool
// or holds a count that is not a number, so "not measured" never shows as 0
function waitsOf(line) {
    if (!Array.isArray(line.watched) || !line.watched.length || !line.queued || typeof line.queued !== 'object') return null;
    let total = 0;
    for (const value of Object.values(line.queued)) {
        if (num(value) === null || value < 0) return null;
        total += value;
    }
    return total;
}

// one server's newest reading with its age. state: 'read', 'none' (no reading in the window) or 'unreadable' (its file
// could not be read). A figure the reading does not hold stays null.
function serverView(key, lines, nowMs) {
    const base = { key, name: SERVER_NAMES[key] || key };
    if (!Array.isArray(lines)) return { ...base, state: 'unreadable' };
    const last = lines[lines.length - 1];
    if (!last) return { ...base, state: 'none' };
    const at = timeOf(last.at);
    if (at === null) return { ...base, state: 'unreadable' };
    return {
        ...base,
        state: 'read',
        at: iso(at),
        ageMs: Math.max(0, nowMs - at),
        late: nowMs - at > LATE_AFTER_MS,
        spanMs: num(last.spanMs),
        cpu: num(last.cpu),
        memoryMb: num(last.rssMb),
        loopP99Ms: num(last.loopP99Ms),
        loopMaxMs: num(last.loopMaxMs),
        poolWaits: waitsOf(last)
    };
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
        waitMs: PING_WAIT_MS,
        readWindow: (fromMs, toMs) => serverReadings.readWindow(fromMs, toMs),
        // a pool of its own with one connection: the question never waits behind other work, and other work never
        // waits behind it. waitForConnections off: a second question is refused at once instead of queued
        pool: () => require('../../core/db').sidePool('local-ping', 1, { connectTimeout: PING_CONNECT_MS, waitForConnections: false }),
        path: () => require('./runner').status(),
        pathRuns: () => require('./runner').pathInput().runs,
        kiosk: () => require('./kioskStatus').kioskServer(),
        healthRuns: () => require('../aiops/healthRecorder').runs(),
        ...given
    };
    const state = { inFlight: null, answeredAt: null };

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

    // requests that arrive together share one question
    function ping() {
        if (!state.inFlight) {
            state.inFlight = ask().then((result) => {
                state.inFlight = null;
                if (result.answers) state.answeredAt = d.now();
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
        const [readings, database] = await Promise.all([
            Promise.resolve().then(() => d.readWindow(nowMs - WINDOW_MS, nowMs)).catch(() => null),
            ping()
        ]);
        let path = null, kiosk = null;
        try { path = pathView(d.path()); } catch { path = null; }
        try { kiosk = d.kiosk() || null; } catch { kiosk = null; }
        const seen = lastAnswered();
        return {
            at: iso(d.now()),
            live: {
                everyMs: serverReadings.EVERY_MS,
                windowMs: WINDOW_MS,
                servers: serverReadings.SERVERS.map((key) => serverView(key, readings ? readings[key] : null, nowMs)),
                path,
                kiosk
            },
            database: { ...database, waitMs: d.waitMs, lastAnsweredAt: iso(seen.at), lastAnsweredFrom: seen.from },
            unavailable: UNAVAILABLE.map((item) => ({ ...item })),
            // Saved incident evidence will be handed in here once it is kept on disk. Until then the slot is null,
            // and the page says that no saved evidence can be shown yet. null never means that no evidence exists.
            preserved: null
        };
    }

    return { build, ping, _state: state };
}

module.exports = { ...createLocalView(), createLocalView, serverView, pathView, UNAVAILABLE, WINDOW_MS, LATE_AFTER_MS, PING_WAIT_MS, PING_CONNECT_MS, NO_ANSWER_IN_TIME };
// <Jun Kai end>
