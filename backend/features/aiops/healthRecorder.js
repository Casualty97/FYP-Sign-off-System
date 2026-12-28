// Owner: Role 3, Jun Kai.
// Runs the System Health checks in the background (server.js only) so the anomaly detection has a history: every
// healthEverySeconds all checks except email and Ollama, the mail login every 30 minutes. A slow database answer is
// timed again a minute later (at most twice) and a failed mail login is tried again on the next rounds, 5 minutes
// apart (at most twice), so the services detector can confirm a problem without waiting for the normal rhythm. The
// last 24 hours of runs stay in memory for the services detector; every result also goes into health_check_results,
// pruned to retentionDays.
// <Jun Kai start>
const settings = require('./settings');
const { LATENCY_FLOOR_MS } = require('./detectors');
const clockCheck = require('../../core/clockCheck');

const FIRST_RUN_DELAY_MS = 20 * 1000;
const SOON_MS = 5 * 1000;
const EMAIL_EVERY_MS = 30 * 60 * 1000;
const EMAIL_RETRY_MS = 5 * 60 * 1000;
const MAX_EMAIL_RETRIES = 2;
const FOLLOW_UP_MS = 60 * 1000;
const MAX_FOLLOW_UPS = 2;
const KEEP_RUNS_MS = 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const SKIP = ['email', 'ollama'];
// the newest stored rounds of a time window: the kiosk check marks a full round, a follow-up holds the database only
const BEFORE_SQL = `SELECT id, checked_at, check_key, status, latency_ms FROM health_check_results
    WHERE check_key IN ('database', 'kiosk') AND checked_at >= ? AND checked_at <= ? ORDER BY checked_at DESC LIMIT ?`;
const BEFORE_MS = 7 * 24 * 60 * 60 * 1000; // a weekend, or a few days, with the PC off
const BEFORE_ROUNDS = 288; // 24 hours of rounds at the default interval
const MISSING_TABLE = '[aiops] table health_check_results is missing: run npm run db:migrate';
// MySQL not reachable: the health page says so already, so the recorder only mentions it with LOG_LEVEL=debug
const CONNECTION_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'EPIPE',
    'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_ENQUEUE_AFTER_FATAL_ERROR', 'PROTOCOL_SEQUENCE_TIMEOUT', 'ER_ACCESS_DENIED_ERROR', 'ER_CON_COUNT_ERROR']);

// checks and db come in as loaders (both open the database when required), so the tests can hand in fakes. onRound is
// handed each full round after it is stored (the snapshot of maintenance/snapshots.js); it can never stop the round.
function createRecorder({ checks, db, now = () => Date.now(), getSettings = () => ({}), onRound = null }) {
    const state = {
        started: false, timer: null, every: 0, getSettings, runs: [], inFlight: null, emailDueAt: 0,
        emailRetries: 0, emailFresh: false, nextRunAt: 0, followUps: 0,
        lastRunAt: null, lastError: null, runCount: 0, lastPrune: 0, reported: new Set(), firstAt: null, older: [], olderRead: false
    };
    const run = (sql, params) => new Promise((resolve, reject) => db().run(sql, params, (err) => (err ? reject(err) : resolve())));
    const all = (sql, params) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows))));
    // A round runs as a round of the read guard (core/readGuard.js): every statement of it, also the ones the checks
    // send, is given up when the database does not answer it in time. So a round always ends, and the next one is
    // planned on time. A stand in database of a test has no round() and runs as before.
    const inRound = (fn) => { const database = db(); return typeof database.round === 'function' ? database.round(fn) : fn(); };
    const current = () => {
        try { return state.getSettings() || {}; }
        catch { return {}; }
    };
    const everySeconds = () => Number(current().healthEverySeconds) || settings.DEFAULTS.healthEverySeconds;
    const retentionDays = () => Number(current().retentionDays) || settings.DEFAULTS.retentionDays;

    function report(error, what) {
        const code = error.code || error.message || 'unknown';
        if (error.fatal || CONNECTION_CODES.has(code)) {
            console.debug(`[aiops] health results ${what} skipped: ${code}`);
            return;
        }
        if (state.reported.has(code)) return;
        state.reported.add(code);
        console.warn(code === 'ER_NO_SUCH_TABLE' ? MISSING_TABLE : `[aiops] health results ${what} failed: ${error.message}`);
    }

    // a mail account that nobody set up is saved as 'unknown' (nothing to watch): the strip of 24 hours has no 'off'
    const mailNotSetUp = (check) => check.detail?.code === 'not-set-up';
    function toResult(check) {
        return {
            key: check.key,
            status: check.key === 'email' && mailNotSetUp(check) ? 'unknown' : check.status,
            latencyMs: Number.isFinite(check.latencyMs) ? Math.round(check.latencyMs) : null,
            summary: typeof check.summary === 'string' ? check.summary.slice(0, 255) : '',
            detail: check.detail === undefined ? null : check.detail
        };
    }

    const keepOlder = (rounds) => { state.older = rounds.slice(-BEFORE_ROUNDS); };

    // After each new entry, which stays. Older entries that are dated later than now are from before the PC clock was set
    // back. They go, because the detector reads the runs by their time: they would stand as the newest ones and hide a
    // service that is down until the clock has reached their time again.
    function trim() {
        const nowMs = now();
        const added = state.runs[state.runs.length - 1];
        const old = state.runs.filter((entry) => entry !== added && Date.parse(entry.at) < nowMs - KEEP_RUNS_MS);
        if (old.length) keepOlder([...state.older, ...require('../maintenance/guideRecords').roundsInMemory(old)]);
        state.runs = state.runs.filter((entry) => entry === added || (Date.parse(entry.at) >= nowMs - KEEP_RUNS_MS && Date.parse(entry.at) <= nowMs));
    }

    async function store(entry) {
        if (!entry.results.length) return;
        const checkedAt = new Date(entry.at);
        const rows = entry.results.map((r) => [checkedAt, r.key, r.status, r.latencyMs, r.summary]);
        try {
            await run('INSERT INTO health_check_results (checked_at, check_key, status, latency_ms, summary) VALUES ?', [rows]);
        } catch (error) {
            state.lastError = error.message;
            report(error, 'insert');
        }
    }

    async function prune() {
        const days = retentionDays();
        if (settings.note().problem) return; // the file with the saved number of days cannot be used now: nothing is deleted
        if (!clockCheck.due(state.lastPrune, now(), PRUNE_EVERY_MS)) return;
        state.lastPrune = now();
        try {
            await run('DELETE FROM health_check_results WHERE checked_at < UTC_TIMESTAMP() - INTERVAL ? DAY', [days]);
        } catch (error) {
            report(error, 'prune');
        }
    }

    // The newest stored rounds from before this start, with their database answer alone. The services detector takes the
    // usual answer time from them, so neither a restart nor a weekend with the PC off makes it forget what is usual. Read
    // once. A read that failed is tried again with the next round, because right after a start the database may not answer yet
    async function readBefore() {
        if (state.olderRead) return;
        try {
            const rows = await all(BEFORE_SQL, [new Date(state.firstAt - BEFORE_MS), new Date(state.firstAt - 1000), 3 * BEFORE_ROUNDS]);
            keepOlder([...require('../maintenance/guideRecords').roundsInTable(rows), ...state.older]);
            state.olderRead = true;
        } catch (error) {
            report(error, 'read');
        }
    }

    // A failed mail login is tried again on the next round that is at least 5 minutes later, at most twice, instead of
    // 30 minutes later. After that the normal rhythm is back until a login works again.
    function retryEmail(result, startedAt) {
        if (result.status !== 'down') state.emailRetries = 0;
        else if (state.emailRetries < MAX_EMAIL_RETRIES) {
            state.emailRetries++;
            state.emailFresh = true;
            state.emailDueAt = startedAt + EMAIL_RETRY_MS;
        }
    }

    async function doRun() {
        try {
            const startedAt = now();
            // further away than any wait is: the clock of the PC was set back since the last look at the mail login
            const emailDue = startedAt >= state.emailDueAt || state.emailDueAt - startedAt > EMAIL_EVERY_MS;
            // a retry asks for a new login; the normal check may reuse the answer the health page got in the last 5 minutes
            const fresh = emailDue && state.emailFresh;
            if (emailDue) {
                state.emailDueAt = startedAt + EMAIL_EVERY_MS;
                state.emailFresh = false;
            }
            // a page saw it work again, fail again or fail in another way: taken in at once, so the incident says what the pages say
            const last = latest('email'), paged = checks().newestEmail?.(), news = paged?.status === 'down' ? paged.summary !== last?.summary : last?.status === 'down';
            const [all, email] = await Promise.all([
                checks().runAll({ skip: SKIP }),
                emailDue ? Promise.resolve().then(() => checks().checkEmail(fresh, true)).catch(() => null) : paged && news ? paged : null
            ]);
            const results = (all.checks || []).map(toResult);
            if (email) {
                results.push(toResult(email));
                if (email.cached) state.emailDueAt -= 5 * 60 * 1000; // a page asked up to 5 minutes ago, so that answer gets too old earlier
                retryEmail(results[results.length - 1], startedAt);
                // no answer, for example because the database did not say whether an account got lost: asked again in the next round
                if (email.detail?.code === 'not-checked') state.emailDueAt = 0;
            }
            const at = Number.isNaN(Date.parse(all.checkedAt)) ? new Date(now()).toISOString() : all.checkedAt;
            const entry = { at, results };
            if (state.firstAt === null) state.firstAt = Date.parse(at);
            state.runs.push(entry);
            trim();
            state.lastRunAt = at;
            state.lastError = null;
            state.runCount++;
            await store(entry);
            // a database that did not take the round just now is not asked again before the next one
            if (state.lastError === null) await readBefore();
            await prune();
            if (onRound) {
                try {
                    await onRound(entry);
                } catch (error) {
                    report(error, 'snapshot');
                }
            }
            return entry;
        } catch (error) {
            state.lastError = error.message;
            console.warn(`[aiops] health run failed: ${error.message}`);
            return null;
        }
    }

    // a run that is still going is handed back instead of started again
    function runNow() {
        if (!state.inFlight) state.inFlight = inRound(doRun).finally(() => { state.inFlight = null; });
        return state.inFlight;
    }

    const slowDatabase = (entry) => {
        const result = entry ? entry.results.find((r) => r.key === 'database') : null;
        return !!result && result.status !== 'down' && result.latencyMs !== null && result.latencyMs >= LATENCY_FLOOR_MS;
    };

    // A follow-up: the database check alone, kept and stored like a round but marked, and not counted as a run
    async function doFollowUp() {
        try {
            const check = await checks().checkDatabase();
            const entry = { at: new Date(now()).toISOString(), results: [toResult(check)], followUp: true };
            state.runs.push(entry);
            trim();
            await store(entry);
            return entry;
        } catch (error) {
            console.debug(`[aiops] database follow-up failed: ${error.message}`);
            return null;
        }
    }

    function schedule(ms, fn = tick) {
        if (state.timer) clearTimeout(state.timer);
        state.timer = setTimeout(fn, ms);
        if (state.timer.unref) state.timer.unref();
    }

    // After a round or a follow-up. A slow database answer is timed again a minute later, at most twice per round and
    // only when that still comes before the next round; otherwise the next round keeps its own time.
    function plan(entry) {
        if (slowDatabase(entry) && state.followUps < MAX_FOLLOW_UPS && now() + FOLLOW_UP_MS < state.nextRunAt) {
            state.followUps++;
            schedule(FOLLOW_UP_MS, followUp);
        } else schedule(Math.min(state.every * 1000, Math.max(0, state.nextRunAt - now()))); // a clock that was set back meanwhile
    }

    // A follow-up whose timer fires late (the PC slept in between) gives way to the round that is due by then, so the
    // first reading after a wake-up is always a full round
    function followUp() {
        if (now() >= state.nextRunAt) tick();
        else if (state.inFlight) plan(null);
        else inRound(doFollowUp).then(plan, () => plan(null));
    }

    // the interval is read again after every round
    function tick() {
        const next = (entry) => {
            state.every = everySeconds();
            state.nextRunAt = now() + state.every * 1000;
            state.followUps = 0;
            plan(entry);
        };
        runNow().then(next, () => next(null));
    }

    // a new interval from the settings applies at once: a run within 5 s, then the new rhythm
    function applySettings(next) {
        const seconds = Number(next && next.healthEverySeconds) || settings.DEFAULTS.healthEverySeconds;
        if (!state.started || seconds === state.every) return;
        state.every = seconds;
        const soon = Math.min(seconds * 1000, SOON_MS);
        state.nextRunAt = now() + soon;
        schedule(soon);
    }

    function start(nextSettings) {
        if (state.started) return;
        state.started = true;
        if (typeof nextSettings === 'function') state.getSettings = nextSettings;
        state.every = everySeconds();
        schedule(FIRST_RUN_DELAY_MS);
        console.log(`[aiops] health recorder on: every ${everySeconds()} s, results kept ${retentionDays()} days`);
    }

    const runs = () => state.runs.slice();
    // the rounds before those of runs(): the stored ones and the ones that runs() no longer keeps, oldest first
    const before = () => state.older.slice();

    // the newest result of one check, looking back past runs that do not hold it (email is only checked every 30 min),
    // with at: the time of the round that holds it
    function latest(key) {
        for (let i = state.runs.length - 1; i >= 0; i--) {
            const found = state.runs[i].results.find((r) => r.key === key);
            if (found) return { ...found, at: state.runs[i].at };
        }
        return null;
    }

    // how old a result of latest() may be and still count as the current state: two rounds and a minute, so one late
    // round is not enough. Mail is checked every 30 minutes in a round, so its limit adds those 30 minutes.
    const maxAgeMs = (key) => (key === 'email' ? EMAIL_EVERY_MS : 0) + 2 * everySeconds() * 1000 + 60 * 1000;

    const getStatus = () => ({ lastRunAt: state.lastRunAt, lastError: state.lastError, runCount: state.runCount });

    return { start, applySettings, runNow, runs, before, latest, maxAgeMs, getStatus };
}

const recorder = createRecorder({
    checks: () => require('../health/checks'),
    db: () => require('../../core/db'),
    onRound: (entry) => require('../maintenance/snapshots').save(entry)
});

module.exports = {
    ...recorder, createRecorder, FIRST_RUN_DELAY_MS, EMAIL_EVERY_MS, EMAIL_RETRY_MS, MAX_EMAIL_RETRIES, FOLLOW_UP_MS, MAX_FOLLOW_UPS,
    KEEP_RUNS_MS, PRUNE_EVERY_MS
};
// <Jun Kai end>
