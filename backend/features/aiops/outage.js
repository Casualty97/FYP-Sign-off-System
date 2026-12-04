// Owner: Role 3, Jun Kai.
// Database outages for the anomaly detection (engine.js). While MySQL does not answer, every check fails at its first
// query and no incident can be saved, so the failed checks are counted here instead: in memory, and in
// backend/data/aiops-outage.json so a restart during the outage keeps the time it began. At the first check that
// reaches the database again, the engine writes one incident from it that is already over (opened when the checks
// began to fail, resolved when the database answered again).
// <Jun Kai start>
const paths = require('../../core/paths');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');
const { NOT_ANSWERING, errorText } = require('../../core/dbErrors');

const FILE_NAME = 'aiops-outage.json';
const START_GRACE_MS = 5 * 60 * 1000; // db.js waits up to 5 minutes for MySQL after a start, so a slow MySQL then is normal
const MIN_FAILURES = 2;
const KEEP_FINISHED = 5;

const unreachable = (error) => !!error && (NOT_ANSWERING.includes(error.code) || error.fatal === true);
const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);

// an outage counts when at least 2 checks failed and the database was still not answering after the start grace
const counts = (outage) => !!outage && outage.failures >= MIN_FAILURES && outage.afterGrace >= 1;

function cleanOutage(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const since = num(raw.since);
    const lastFailedAt = num(raw.lastFailedAt);
    if (since === null || lastFailedAt === null) return null;
    return {
        since, lastFailedAt,
        failures: Math.max(0, Math.floor(num(raw.failures) || 0)),
        afterGrace: Math.max(0, Math.floor(num(raw.afterGrace) || 0)),
        code: typeof raw.code === 'string' ? raw.code : null,
        message: typeof raw.message === 'string' ? raw.message.slice(0, 200) : ''
    };
}

function cleanFinished(raw) {
    const outage = cleanOutage(raw);
    const until = raw ? num(raw.until) : null;
    return outage && until !== null ? { ...outage, until, endKnown: raw.endKnown === true } : null;
}

// file: where the state is kept (a temp file in the tests)
function createOutage({ file = paths.dataFile(FILE_NAME) } = {}) {
    const saved = readJson(file, null) || {};
    const state = {
        current: cleanOutage(saved.current),
        finished: (Array.isArray(saved.finished) ? saved.finished : []).map(cleanFinished).filter(Boolean).slice(-KEEP_FINISHED)
    };

    function save() {
        try { writeJsonAtomic(file, state); } catch (error) { console.warn(`[aiops] could not save ${FILE_NAME}: ${error.message}`); }
    }

    function finish(outage, until, endKnown) {
        if (!counts(outage)) return;
        state.finished.push({ ...outage, until, endKnown });
        if (state.finished.length > KEEP_FINISHED) state.finished.shift();
    }

    // a failed check; true when it was the database not answering. gapMs: a longer pause since the last failed check
    // means the PC was asleep or the server was off, so the earlier outage ends at its last failed check
    function failed(error, { nowMs, awakeSince, gapMs }) {
        if (!unreachable(error)) return false;
        if (state.current && nowMs - state.current.lastFailedAt > gapMs) {
            finish(state.current, state.current.lastFailedAt, false);
            state.current = null;
        }
        if (!state.current) state.current = { since: nowMs, lastFailedAt: nowMs, failures: 0, afterGrace: 0, code: null, message: '' };
        const outage = state.current;
        outage.failures++;
        outage.lastFailedAt = nowMs;
        if (nowMs - awakeSince >= START_GRACE_MS) outage.afterGrace++;
        outage.code = error.code || null;
        outage.message = errorText(error).slice(0, 200);
        save();
        return true;
    }

    const pending = () => !!state.current || state.finished.length > 0;

    // the outages to write now that the database answers again, oldest first; nothing is removed until written
    function ready({ nowMs, gapMs }) {
        const list = state.finished.slice();
        const outage = state.current;
        if (counts(outage)) {
            const endKnown = nowMs - outage.lastFailedAt <= gapMs;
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

    function clear() {
        if (!pending()) return;
        state.current = null;
        state.finished = [];
        save();
    }

    const read = () => ({ current: state.current ? { ...state.current } : null, finished: state.finished.map((item) => ({ ...item })) });

    return { failed, pending, ready, written, clear, read };
}

module.exports = { createOutage, unreachable, counts, FILE_NAME, START_GRACE_MS, MIN_FAILURES, KEEP_FINISHED };
// <Jun Kai end>
