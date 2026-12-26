// Owner: Role 3, Jun Kai.
// Holds the two records of a sign off against each other. The saved feedback (table feedback) says what was saved, and its
// journey (submission_traces) says how it went. A journey can be missing, for example when a server stopped right after the
// save, so what was saved is counted from both. Here "alone" is a saved feedback without a journey of its own. Nothing in this
// file writes, repairs or deletes a row. The incident file counts with it (maintenance/impact.js).
// <Jun Kai start>
const { LIMITS } = require('../../core/commitCheck');
const { saveState } = require('./saveState');
const { sameSignOff } = require('./signOffNow');

const SEC = 1000, MIN = 60 * SEC;
const HUNG_MS = 10 * MIN;                       // a save without step times can have ended this long after its arrival (impact.js)
const STILL_MS = LIMITS.later.forMs + MIN;      // the server looks this long for the end of a save, and writes the journey then
const MAX = 2001;

const has = (v) => v !== null && v !== undefined;
const msOf = (v) => (has(v) ? new Date(v).getTime() : null);
const whole = (ms) => Math.floor(ms / SEC) * SEC; // created_at has whole seconds

// The saved feedback of a stretch that has no journey of its own, newest first. The two last conditions of the first bracket are
// sameSignOff() in signOffNow.js: a journey of another time belongs to an older sign off with the same number. Rows of the test
// data script have no metadata until an admin approves the pledge (pledgeboard/routes.js), and a real one never begins with that key
const ALONE_SQL = `SELECT f.id, f.created_at, t.received_at AS other_at, t.wall2d_at, t.wall3d_at,
        CASE WHEN f.metadata IS NULL OR f.metadata LIKE '{"pledgeStatus"%' THEN 'none' WHEN f.metadata LIKE '%"device":"save-check"%' THEN 'check' ELSE 'visitor' END AS meta
    FROM feedback f LEFT JOIN submission_traces t ON t.feedback_id = f.id
    WHERE f.created_at BETWEEN ? AND ?
      AND (t.received_at IS NULL OR f.created_at > t.committed_at + INTERVAL 2 SECOND OR f.created_at <= t.received_at - INTERVAL 1 DAY)
    ORDER BY f.created_at DESC, f.id DESC LIMIT ?`;

// Gives { rows: [{ id, t, walls }], cut }. walls: when a wall screen loaded its leaf (wallWatch.js writes that also without a
// journey). cut: null, or how far back a read that reached its limit got
async function savedAlone(from, to, run) {
    const rows = await run(ALONE_SQL, [new Date(whole(from)), new Date(to), MAX]);
    return {
        rows: rows.filter((r) => r.meta === 'visitor').map((r) => ({ id: r.id, t: +r.created_at, walls: r.other_at ? [] : [r.wall2d_at, r.wall3d_at].filter(Boolean).map(Number) })),
        cut: rows.length >= MAX ? +rows[rows.length - 1].created_at : null
    };
}

// A late save writes its row and then deletes the older one without a number (traceStore.savedLate). When that delete is lost, one
// sign off stands there twice: the same server, and the same arrival to the ms
function onceEach(rows) {
    const key = (r) => r.server + '|' + msOf(r.received_at);
    const late = new Set(rows.filter((r) => r.outcome === 'saved_late').map(key));
    return rows.filter((r) => !(r.outcome === 'client_gone' && !has(r.feedback_id) && late.has(key(r))));
}

// The saved ones that have no journey in the journeys read after them either, because one can be written between the two reads
function aloneOf(journeys, saved) {
    const own = new Map(journeys.filter((r) => has(r.feedback_id)).map((r) => [r.feedback_id, r]));
    const same = (r, f) => sameSignOff({ committed_at: msOf(r.committed_at), received_at: r.t }, { created_at: f.t });
    return saved.filter((f) => !(own.has(f.id) && same(own.get(f.id), f)));
}

// What both sides say together about the sign offs of a stretch. journeys: from HUNG_MS before it, saved: rows of savedAlone().
// waiting: sign offs that this server knows of and that are not in the journeys. now: null while no journeys are written.
// saved: how many are saved for certain. sent: at least so many were sent. alone: the saved ones without a journey. fresh: of
// those, the ones whose journey can still come. early: came in before the stretch and were saved in it. pairs: see below
function stretch(journeys, saved, from, to, { waiting = 0, now = null } = {}) {
    const own = journeys.filter((r) => r.t >= from && r.t <= to), isSaved = (r) => saveState(r) === 'saved';
    const alone = aloneOf(journeys, saved).filter((f) => f.t >= whole(from) && f.t <= to);
    // A save that nobody saw end, and a feedback of that moment, can be one sign off. Before 26 Dec 2026 such a save was written
    // as "error". Without step times it can have ended anywhere in HUNG_MS
    const unsure = own.filter((r) => !has(r.feedback_id) && (saveState(r) === 'unknown' || r.outcome === 'error')).map((r) => {
        const steps = [r.line_ms, r.gate_ms, r.save_ms];
        return [whole(r.t), r.t + (steps.every(has) ? steps.reduce((sum, ms) => sum + Number(ms), SEC) : HUNG_MS)];
    });
    const pairs = Math.min(alone.length, unsure.filter(([a, b]) => alone.some((f) => f.t >= a && f.t <= b)).length);
    const end = (r) => msOf(r.committed_at) ?? r.t;
    return {
        saved: own.filter(isSaved).length + alone.length,
        // one that waits in memory can be one of the saved ones, so the bigger number counts
        sent: own.length + Math.max(alone.length - pairs, waiting),
        alone: alone.length,
        fresh: has(now) ? alone.filter((f) => now - f.t < STILL_MS && now - f.t >= -2 * SEC).length : 0,
        pairs,
        early: journeys.filter((r) => r.t < from && isSaved(r) && end(r) >= from && end(r) <= to).length
    };
}

module.exports = { savedAlone, onceEach, aloneOf, stretch, ALONE_SQL, STILL_MS };
// <Jun Kai end>
