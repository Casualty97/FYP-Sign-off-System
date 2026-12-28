// Owner: Role 3, Jun Kai.
// Are the sign offs of real visitors saved? The path check saves a test sign off with the same code and undoes it again
// (saveCheck.js), so it proves neither the route, nor the commit, nor a visitor with a photo: it can pass while every real
// sign off fails. This reads the newest real ones from submission_traces, and readiness.js and saveCheck.js use the answer.
// The tests are in tests/unit/realSaves.test.js.
// <Jun Kai start>
const { createOneRead } = require('./oneRead');
const { saveState } = require('../trace/saveState');
const { NEAR_MS, CLOCK_MS } = require('../trace/bothSides');
const { KEEP_DAYS } = require('../trace/traceStore');

const NEWEST = 200;
const UNSAVED_IN_A_ROW = 3; // from here on it is a warning
const WAIT_MS = 1500;
const SECOND = 1000;
// a time further ahead than this means that this PC's clock was set back
const AHEAD_MS = 60 * SECOND;
// a sign off that came in this long ago has its journey in the table, or the table did not take it
const HELD_MS = 30 * SECOND;
const DAY = 24 * 60 * 60 * SECOND;
// how far back the look for saved feedback goes when no journey of a saved one is left
const EVER_MS = 10 * 365 * DAY;

// a sign off over the daily limit was answered as it should be. A row that only a wall screen wrote has no received_at
const NEWEST_SQL = `SELECT received_at, outcome, feedback_id, save_ms FROM submission_traces
    WHERE received_at IS NOT NULL AND COALESCE(outcome, '') <> 'daily_limit' ORDER BY received_at DESC, id DESC LIMIT ${NEWEST}`;

// The newest sign offs up to the last one that was saved. state:
//   read    missed: the ones in a row without a save, newest first: [{ t, unknown }], at most 200. unknown: nobody saw the end, so
//           it may be saved after all. any: whether there is any sign off on record. failedAt: the newest one without a save in ms,
//           also when a later one was saved, or null. savedAt: when the newest saved one came in, or null
//   unread  not known. why:
//             clock    a time lies in the future
//             read     there is too much saved feedback without a journey to read
//             waiting  newer sign offs wait in memory: the table did not take their journeys, their end is not known yet, or nobody got an answer
//             old      nothing in the table says how the newest one ended, and the last saved feedback is older than the table reaches
//                      back: the clean up may have taken journeys. One or two that are there and were not saved are told
// held(from, to): how many wait there (unrecorded and unanswered in trace/traceStore.js). run(sql, params) resolves to rows. savedAlone(from, to, run): the saved feedback that no journey belongs to (trace/bothSides.js)
async function read({ run, savedAlone, now, held = () => 0 }) {
    const rows = (await run(NEWEST_SQL, [])).map((row) => ({ t: new Date(row.received_at).getTime(), save: saveState(row) })).filter((row) => Number.isFinite(row.t));
    if (rows.length && rows[0].t > now + AHEAD_MS) return { state: 'unread', why: 'clock' };
    const saved = rows.findIndex((row) => row.save === 'saved'), newest = rows.find((row) => row.save !== 'saved');
    let missed = (saved < 0 ? rows : rows.slice(0, saved)).map((row) => ({ t: row.t, unknown: row.save === 'unknown' }));
    let last = null, aloneAt = 0;
    if (missed.length || saved < 0) {
        // A journey can be lost although its feedback was saved. Only what came in after the newest of these is without a save for
        // sure. The database can be on another PC, so its clock gets some room
        const alone = await savedAlone(saved < 0 ? now - EVER_MS : missed[missed.length - 1].t - SECOND, now + CLOCK_MS, run);
        last = alone.rows.length ? alone.rows[0].t : alone.cut;
        aloneAt = alone.rows.length ? last : 0;
        if (last !== null) missed = missed.filter((row) => row.t > last + NEAR_MS);
        if (missed.length < UNSAVED_IN_A_ROW) {
            const old = saved < 0 && last !== null && last < now - KEEP_DAYS * DAY;
            if (old && !missed.length) return { state: 'unread', why: 'old' };
            // the list was cut, and nothing in it says how it was before
            if (!old && !alone.rows.length && alone.cut !== null) return { state: 'unread', why: 'read' };
        }
    }
    if (missed.length < UNSAVED_IN_A_ROW && held(rows.length ? rows[0].t + 1 : 0, now - HELD_MS) > 0) return { state: 'unread', why: 'waiting' };
    return { state: 'read', missed, any: rows.length > 0 || last !== null, failedAt: newest ? newest.t : null, savedAt: Math.max(saved < 0 ? 0 : rows[saved].t, aloneAt) || null };
}

// The one answer about them. Everything on the pages that speaks of the sign offs of visitors reads it (maintenanceVerdict.js signOffs).
//   state    saved    the newest one was saved
//            none     there is no sign off on record at all
//            unsaved  the newest n in a row were not saved, unknown of them without an end that anybody saw. first and last: when they came
//            unread   not known, with why (read() above). A read that failed or came late has why 'read'
//            off      nothing is recorded
//   warns    3 or more were not saved. One or two can be a visitor with bad luck, so they are told and are no warning
// faults: [{ from, failed, to }], oldest first: the times in which the save step or the database of the path check failed as well
// (runner.js endedFaults). It passes again since then, so the sign offs of that time are no reason to warn, with two exceptions:
//   - one that was not saved outside of every such time shows that the fault is still there, so all before it count again
//   - a warning that stood when the check first failed goes on. The time starts at that failed check then, not at the pass before
// A missed row has seen: when a read first found it there. Only a saved one ends the warning
const counted = (missed, faults) => {
    const outside = missed.findIndex((row) => !faults.some((f) => row.t >= f.from && row.t < f.to));
    return outside < 0 ? 0 : missed.length - outside;
};
const timesOf = (missed, faults) => faults.reduce((before, f) => {
    const stood = counted(missed.filter((row) => row.seen <= f.failed), before) >= UNSAVED_IN_A_ROW;
    return [...before, stood ? { from: f.failed, to: f.to } : f];
}, []);

function count(got, faults = []) {
    const { missed = [] } = got, n = missed.length, at = (row) => new Date(row.t).toISOString();
    const said = { state: got.state, why: got.why || null, n, unknown: 0, warns: false, first: null, last: null, readAt: null, failedAt: got.failedAt ?? null, savedAt: got.savedAt ?? null };
    if (got.state !== 'read') return said;
    if (!n) return { ...said, state: got.any ? 'saved' : 'none' };
    const warns = counted(missed, timesOf(missed, faults)) >= UNSAVED_IN_A_ROW;
    return { ...said, state: 'unsaved', warns, unknown: missed.filter((row) => row.unknown).length, first: at(missed[n - 1]), last: at(missed[0]) };
}

// recording(): false when nothing is recorded, state 'off' then
function createRealSaves({ recording, run, savedAlone, held, clock = Date.now, waitMs = WAIT_MS }) {
    const oneRead = createOneRead({ waitMs });
    let kept = null; // the newest answer that was read, with its time, also when it came too late for the page. null once a later read showed that it no longer holds
    let seen = new Map(); // the sign offs without a save, by their time: when a read first found each of them

    async function look() {
        const at = clock(), got = await read({ run, savedAlone, held, now: at });
        if (got.state === 'read') {
            const found = clock();
            for (const row of got.missed) row.seen = seen.get(row.t) ?? found;
            seen = new Map(got.missed.map((row) => [row.t, row.seen]));
            kept = { ...got, readAt: at };
        }
        else if (['waiting', 'old'].includes(got.why)) kept = null;
        return got;
    }

    // Every open admin page asks, so all share one read. When it gives no answer in time, sign offs that were not saved are still
    // told, with the time of that answer (readAt): a slow database must not take a warning back
    async function now(faults) {
        if (!recording()) return count({ state: 'off' });
        const got = await oneRead('saves', look) || { state: 'unread', why: 'read' };
        const old = got.state === 'unread' && kept && kept.readAt <= clock() + AHEAD_MS ? count(kept, faults) : null;
        return old && old.n ? { ...old, readAt: new Date(kept.readAt).toISOString() } : count(got, faults);
    }
    return { now };
}

// on the pool of the Recent feedback list, so a save never waits for a connection because of it
const { now } = createRealSaves({
    recording: () => require('../trace/traceStore').tracingOn(),
    run: async (sql, params) => (await require('../../core/db').sidePool('twin-feed', 2).promise().query(sql, params))[0],
    savedAlone: (...args) => require('../trace/bothSides').savedAlone(...args),
    held: (from, to) => ['unrecorded', 'unanswered'].reduce((sum, name) => sum + require('../trace/traceStore')[name](from, to), 0)
});

module.exports = { read, count, createRealSaves, now, NEWEST, NEWEST_SQL };
// <Jun Kai end>
