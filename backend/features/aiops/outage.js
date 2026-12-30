// Owner: Role 3, Jun Kai.
// Database outages for the anomaly detection (engine.js). While MySQL does not answer, no check can end its work and
// no incident can be saved, so the failed checks are counted here instead: in memory, and in
// backend/data/aiops-outage.json so a restart during the outage keeps the time it began. A MySQL that refuses the
// connection fails the check at its first query. A MySQL that hangs fails it when the read guard gives the statement up
// (core/readGuard.js), and those checks are counted apart as timedOut. A check that failed while the database answered
// (the guard's reason held: a locked table, no free connection) is never counted: it ends an outage that was being
// counted. At the first check that reaches the database again, the engine writes one incident from it that is
// already over (opened when the checks began to fail, resolved when the database answered again).
// <Jun Kai start>
const paths = require('../../core/paths');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');
const { NOT_ANSWERING, errorText, isHeld } = require('../../core/dbErrors');
const { partOf, ofSignOff, lostDatabase } = require('./errorParts');

const FILE_NAME = 'aiops-outage.json';
const START_GRACE_MS = 5 * 60 * 1000; // after a boot MySQL often starts later than the servers, which wait for it (db.js): no incident yet
const MIN_FAILURES = 2;
const KEEP_FINISHED = 5;

const unreachable = (error) => !!error && (NOT_ANSWERING.includes(error.code) || error.fatal === true);
// the statement did not get through, so what it was to save is kept and tried again at a later check
const notThrough = (error) => unreachable(error) || isHeld(error);
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);

// an outage counts when at least 2 checks failed and the database was still not answering after the start grace
const counts = (outage) => !!outage && outage.failures >= MIN_FAILURES && outage.afterGrace >= 1;

function cleanOutage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const since = num(raw.since);
    const lastFailedAt = num(raw.lastFailedAt);
    if (since === null || lastFailedAt === null) return null;
    const failures = Math.max(0, Math.floor(num(raw.failures) || 0));
    const timedOut = Math.min(failures, Math.max(0, Math.floor(num(raw.timedOut) || 0)));
    return {
        since, lastFailedAt, failures,
        afterGrace: Math.max(0, Math.floor(num(raw.afterGrace) || 0)),
        code: typeof raw.code === 'string' ? raw.code : null,
        message: typeof raw.message === 'string' ? raw.message.slice(0, 200) : '',
        ...(timedOut ? { timedOut, waitedMs: Math.max(0, num(raw.waitedMs) || 0) } : {})
    };
}

// The error lines that only say that the database did not answer, for the "server errors" alarm (detectors.js detectLogs). Every
// request that needs the database writes one then, so an outage opened a second incident when it was over, and a hiccup one of its own
const SAYS_SO = /[Tt]he database (?:does|did) not answer|MySQL gave no answer within|Connection lost: The server closed the connection/;
const CODES = new RegExp(`\\b(?:${NOT_ANSWERING.join('|')})\\b`);
const ADDRESS = /\b(?:connect|read|write) E[A-Z]+ \S*:(\d+)\b/;
// The mail server and the kiosk server give the same codes. Whose line it is says errorParts.js, or else the port in it. lostDatabase: also
// a line without any words, as a lost connection to "localhost" prints it
function ofDatabase(event, port) {
    const message = String(event.message);
    return SAYS_SO.test(message) || lostDatabase(event) || (CODES.test(message) && (partOf(event) === 'database' || (ADDRESS.exec(message) || [])[1] === port));
}
// When a sign off got no answer from the database, by the lines that the kiosk server wrote about it
const unansweredAt = (events, port = String(process.env.DB_PORT || 3306)) => events.filter((e) => e.level === 'error' && ofSignOff(e) && ofDatabase(e, port)).map((e) => Date.parse(e.at));
const HICCUP_MS = 15 * 1000, HICCUP_LOOK_MS = 10 * 60 * 1000;
// events: the log lines, each with at, level and message. outages: [{ from, to }] in ms, the ones that have an incident, which tells these errors.
// A hiccup: all such lines of the last 10 minutes came within 15 seconds. Two hiccups, or a longer one, count like any other error
function withoutOutages(events, outages, nowMs, port = String(process.env.DB_PORT || 3306)) {
    const left = [], late = [];
    for (const e of events) {
        const t = Date.parse(e.at);
        if (e.level !== 'error' || !ofDatabase(e, port)) left.push(e);
        else if (outages.some((o) => t >= o.from && t <= o.to)) continue;
        else { left.push(e); if (t > nowMs - HICCUP_LOOK_MS) late.push({ e, t }); }
    }
    const times = late.map(({ t }) => t).sort((a, b) => a - b);
    if (!late.length || times[times.length - 1] - times[0] > HICCUP_MS) return left;
    const hiccup = new Set(late.map(({ e }) => e));
    return left.filter((e) => !hiccup.has(e));
}

// the check ended on a time limit: no answer came in time, from the read guard or from the driver's own connect limit
const ranOut = (error) => !!error && error.code === 'ETIMEDOUT';
// The pause before nowMs. aliveMs: when the engine last ended a check or changed its interval (null after a start). The
// later of that and the last failed check counts, so a shorter interval set during an outage does not look like a pause.
const pauseMs = (outage, nowMs, aliveMs) => nowMs - Math.max(outage.lastFailedAt, Number.isFinite(aliveMs) ? aliveMs : -Infinity);

// stretches: [from, to] of each time a database that came and went did not answer (maintenance/databaseWatch.js). cut: nobody saw
// that it answered for a minute after them. folded: the last stretch holds the time of all later ones, so its end is no moment
const cameAndWent = (raw) => (Array.isArray(raw.stretches) && raw.stretches.length
    && raw.stretches.every((s) => Array.isArray(s) && s.every(Number.isFinite) && s[0] <= s[1])
    ? { cut: true, times: num(raw.times), pathFailures: num(raw.pathFailures), stretches: raw.stretches, ...(raw.folded === true ? { folded: true } : {}), awayMs: raw.stretches.reduce((ms, [from, to]) => ms + to - from, 0) } : {});

function cleanFinished(raw) {
    const outage = cleanOutage(raw);
    const until = raw ? num(raw.until) : null;
    return outage && until !== null ? { ...outage, until, endKnown: raw.endKnown === true, ...cameAndWent(raw) } : null;
}

// file: where the state is kept (a temp file in the tests)
function createOutage({ file = paths.dataFile(FILE_NAME) } = {}) {
    const saved = readJson(file, null) || {};
    const state = {
        current: cleanOutage(saved.current),
        finished: (Array.isArray(saved.finished) ? saved.finished : []).map(cleanFinished).filter(Boolean).slice(-KEEP_FINISHED)
    };
    // The server stopped while the database came and went. That outage is over with what was seen of it, and the next one begins anew:
    // nobody knows whether the database worked in the time without a server
    const before = cleanFinished(saved.going);
    if (before) Object.assign(state, { current: null, finished: [...state.finished, before].slice(-KEEP_FINISHED) });

    function save() {
        try { writeJsonAtomic(file, state); } catch (error) { console.warn(`[aiops] could not save ${FILE_NAME}: ${error.message}`); }
    }

    function finish(outage, until, endKnown) {
        if (!counts(outage)) return;
        state.finished.push({ ...outage, until, endKnown });
        if (state.finished.length > KEEP_FINISHED) state.finished.shift();
    }

    // a failed check; true when it was the database not answering. gapMs: a longer pause since the last failed check
    // means the PC was asleep or the server was off, so the earlier outage ends at its last failed check. seenSince: when the
    // question every 6 to 10 seconds got no answer first (maintenance/databaseWatch.js), up to a minute before a check noticed it
    function failed(error, { nowMs, awakeSince, gapMs, aliveMs = null, seenSince = null }) {
        if (!unreachable(error)) return false;
        if (state.current && pauseMs(state.current, nowMs, aliveMs) > gapMs) {
            finish(state.current, state.current.lastFailedAt, false);
            state.current = null;
        }
        if (!state.current) state.current = { since: nowMs, lastFailedAt: nowMs, failures: 0, afterGrace: 0, code: null, message: '' };
        const outage = state.current;
        if (outage.between) Object.assign(outage, { since: nowMs, between: false });
        if (seenSince !== null && nowMs - seenSince <= gapMs) outage.since = Math.min(outage.since, seenSince);
        outage.failures++;
        outage.lastFailedAt = nowMs;
        if (nowMs - awakeSince >= START_GRACE_MS) outage.afterGrace++;
        outage.code = error.code || null;
        outage.message = errorText(error).slice(0, 200);
        // timedOut: how many of the failed checks ended on a time limit; waitedMs: the longest wait for an answer in them
        if (ranOut(error)) {
            outage.timedOut = (outage.timedOut || 0) + 1;
            outage.waitedMs = Math.max(outage.waitedMs || 0, num(error.waitedMs) || 0);
        }
        save();
        return true;
    }

    const pending = () => !!state.current || state.finished.length > 0;

    // the outages to write now that the database answers again, oldest first; nothing is removed until written
    function ready({ nowMs, gapMs, aliveMs = null }) {
        const list = state.finished.slice();
        const outage = state.current;
        if (counts(outage)) {
            const endKnown = pauseMs(outage, nowMs, aliveMs) <= gapMs;
            list.push({ ...outage, until: endKnown ? nowMs : outage.lastFailedAt, endKnown });
        }
        return list;
    }

    // one outage was written: it is not written again
    function written(record) {
        state.finished = state.finished.filter((item) => item.since !== record.since);
        if (state.current && state.current.since === record.since) state.current = null;
        save();
    }

    // A check found that the database answers but could not finish (held): the outage that was being counted ends at
    // this check, like at one that reached the database, and one with too few failures is dropped
    function answered({ nowMs, gapMs, aliveMs = null }) {
        const outage = state.current;
        if (!outage) return;
        const endKnown = pauseMs(outage, nowMs, aliveMs) <= gapMs;
        finish(outage, endKnown ? nowMs : outage.lastFailedAt, endKnown);
        state.current = null;
        save();
    }

    // The database answered between two regular checks. The failed checks keep counting, but the outage begins at the next one
    function between() {
        if (state.current) state.current.between = true;
    }

    // The database comes and goes (seen: databaseWatch.js outage()), or no longer (null). Kept in the file for a restart
    function goes(seen, nowMs) {
        if (!seen && !state.going) return;
        const stretches = seen && seen.stretches.map(([from, to]) => [from, to ?? Math.max(from, nowMs)]);
        if (seen) state.going = { ...seen, stretches, until: seen.folded ? seen.lastFailedAt : stretches[stretches.length - 1][1], endKnown: true };
        else delete state.going;
        save();
    }

    function clear() {
        if (!pending()) return;
        state.current = null;
        state.finished = [];
        save();
    }

    const read = () => ({ current: state.current ? { ...state.current } : null, finished: state.finished.map((item) => ({ ...item })) });

    return { failed, answered, pending, ready, written, between, goes, clear, read };
}

module.exports = { unansweredAt, createOutage, withoutOutages, HICCUP_MS, unreachable, notThrough, counts, FILE_NAME, START_GRACE_MS, MIN_FAILURES, KEEP_FINISHED };
// <Jun Kai end>
