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
const STILL_MS = LIMITS.later.forMs + MIN;      // the server looks this long for the end of a save, and writes the journey then
const NEAR_MS = 5 * SEC;                        // so far apart are two clocks that are set by the network at most
const CLOCK_MS = 10 * MIN;                      // MySQL can run on another PC, and its clock can be ahead by this much
const MAX = 2001;
// Until 26 Dec 2026 a save that nobody saw end was written as "error", and the kiosk writes save_unknown since that day. A row does
// not say which version wrote it, so on a PC that got the update later the errors up to then count as failed ones here
const SURE_FROM = Date.parse('2026-12-27T00:00:00+08:00');

const has = (v) => v !== null && v !== undefined;
const msOf = (v) => (has(v) ? new Date(v).getTime() : null);
const whole = (ms) => Math.floor(ms / SEC) * SEC; // created_at has whole seconds

// The saved feedback of a stretch that has no journey of its own, newest first. The two last conditions of the first bracket are
// sameSignOff() in signOffNow.js with room for two clocks: a journey of another time is of an older sign off with this number. Rows of the test
// data script have no metadata until an admin approves the pledge (pledgeboard/routes.js), and a real one never begins with that key
const ALONE_SQL = `SELECT f.id, f.created_at, CASE WHEN f.metadata IS NULL OR f.metadata LIKE '{"pledgeStatus"%' THEN 'none' WHEN f.metadata LIKE '%"device":"save-check"%' THEN 'check' ELSE 'visitor' END AS meta
    FROM feedback f LEFT JOIN submission_traces t ON t.feedback_id = f.id
    WHERE f.created_at BETWEEN ? AND ?
      AND (t.received_at IS NULL OR f.created_at > t.committed_at + INTERVAL ${CLOCK_MS / SEC} SECOND OR f.created_at <= t.received_at - INTERVAL 1 DAY)
    ORDER BY f.created_at DESC, f.id DESC LIMIT ?`;

// Gives { rows: [{ id, t }], cut }. cut: null, or how far back a read that reached its limit got
async function savedAlone(from, to, run) {
    const rows = await run(ALONE_SQL, [new Date(whole(from)), new Date(to), MAX]);
    return { rows: rows.filter((r) => r.meta === 'visitor').map((r) => ({ id: r.id, t: +r.created_at })), cut: rows.length >= MAX ? +rows[rows.length - 1].created_at : null };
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
    const same = (r, f) => sameSignOff({ committed_at: has(r.committed_at) ? msOf(r.committed_at) + CLOCK_MS : null, received_at: r.t }, { created_at: f.t });
    return saved.filter((f) => !(own.has(f.id) && same(own.get(f.id), f)));
}

// What both sides say together about the sign offs of a stretch. journeys: from STILL_MS before it, saved: rows of savedAlone().
// waiting: sign offs that this server knows of and that are not in the journeys. now: null while no journeys are written.
// saved: how many were saved in it for certain. sent: at least so many came in during it. alone: the saved ones without a journey. fresh: of
// those, the ones whose journey can still come. early: came in before the stretch and were saved in it. after: came in
// during it and were saved after it. pairs: at most so many
// sign offs that stand on both sides. orFailed: one of these can be such an older error. recorded: the journeys of the saved ones
// atStart, atEnd: saved without a journey in the second in which the stretch begins or ends. created_at has whole seconds, so these
// can be from just before or just after it and are in no other number. ended: false while the stretch still goes on
function stretch(journeys, saved, from, to, { waiting = 0, now = null, ended = true } = {}) {
    const atStart = (f) => f.t < from, atEnd = (f) => ended && f.t + SEC > to, near = pairsOf(journeys, saved, from, to).alone;
    const isSaved = (r) => saveState(r) === 'saved', { own, alone, found, pairs } = pairsOf(journeys, saved.filter((f) => !atStart(f) && !atEnd(f)), from, to);
    const end = (r) => msOf(r.committed_at) ?? r.t, savedIn = journeys.filter((r) => isSaved(r) && end(r) >= from && end(r) <= to);
    return {
        saved: savedIn.length + alone.length,
        // one that waits in memory can be one of the saved ones, so the bigger number counts
        sent: own.length + Math.max(alone.length - pairs, waiting),
        alone: alone.length,
        atStart: near.filter(atStart).length,
        atEnd: near.filter((f) => !atStart(f) && atEnd(f)).length,
        fresh: alone.filter((f) => now - f.t < STILL_MS && now - f.t >= -2 * SEC).length, // now null gives 0: it is far below that
        pairs,
        orFailed: found.some((u) => u.error),
        early: savedIn.filter((r) => r.t < from).length,
        after: own.filter((r) => end(r) > to).length, // only a saved one has its own end
        recorded: savedIn
    };
}

// own: the journeys of the stretch, alone: its saved ones without a journey, found: the journeys (r) that can be one of these, and
// pairs: how many of them are, at most
function pairsOf(journeys, saved, from, to) {
    const own = journeys.filter((r) => r.t >= from && r.t <= to);
    const alone = aloneOf(journeys, saved).filter((f) => f.t >= whole(from) && f.t <= to);
    // A save that nobody saw end, and a feedback of that moment, can be one sign off. Without step times it can have ended
    // anywhere in STILL_MS
    const unsure = own.filter((r) => !has(r.feedback_id) && (saveState(r) === 'unknown' || (r.outcome === 'error' && r.t < SURE_FROM))).map((r) => {
        const steps = [r.line_ms, r.gate_ms, r.save_ms];
        return { r, a: whole(r.t) - NEAR_MS, b: r.t + (steps.every(has) ? steps.reduce((sum, ms) => sum + Number(ms), NEAR_MS) : STILL_MS), error: r.outcome === 'error' };
    });
    const fits = (f, { a, b }) => f.t >= a && f.t <= b, found = unsure.filter((u) => alone.some((f) => fits(f, u)));
    return { own, alone, found, pairs: Math.min(alone.filter((f) => unsure.some((u) => fits(f, u))).length, found.length) };
}

module.exports = { savedAlone, onceEach, aloneOf, stretch, pairsOf, ALONE_SQL, STILL_MS, NEAR_MS, CLOCK_MS };
// <Jun Kai end>
