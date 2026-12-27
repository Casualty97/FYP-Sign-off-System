// Owner: Role 3, Jun Kai.
// Are the sign offs of real visitors saved? The path check saves a test sign off with the same code and undoes it again
// (saveCheck.js), so it proves neither the route, nor the commit, nor a visitor with a photo: it can pass while every real
// sign off fails. This reads the newest real ones from submission_traces, and readiness.js and saveCheck.js use the answer.
// The tests are in tests/unit/realSaves.test.js.
// <Jun Kai start>
const { createOneRead } = require('./oneRead');
const { UNSAVED_IN_A_ROW } = require('./signOffTrend');
const { saveState } = require('../trace/saveState');
const { NEAR_MS, CLOCK_MS } = require('../trace/bothSides');

const NEWEST = 20;
const WAIT_MS = 1500;
const SECOND = 1000;
// a time further ahead than this means that this PC's clock was set back
const AHEAD_MS = 60 * SECOND;
// a sign off that came in this long ago has its journey in the table, or the table did not take it
const HELD_MS = 30 * SECOND;

// a sign off over the daily limit was answered as it should be. A row that only a wall screen wrote has no received_at
const NEWEST_SQL = `SELECT received_at, outcome, feedback_id, save_ms FROM submission_traces
    WHERE received_at IS NOT NULL AND COALESCE(outcome, '') <> 'daily_limit' ORDER BY received_at DESC, id DESC LIMIT ${NEWEST}`;

// The newest sign offs up to the last one that was saved. state:
//   read    missed: the ones in a row without a save, newest first: [{ t, unknown }], at most 20. unknown: nobody saw the end, so
//           it may be saved after all. failedAt: the newest one without a save in ms, also when a later one was saved, or null
//   unread  not known: a time lies in the future, there is too much saved feedback without a journey to read, or newer sign offs
//           wait in memory, because the table did not take their journeys
// held(from, to): how many wait there (unrecorded in trace/traceStore.js). run(sql, params) resolves to rows. savedAlone(from, to, run): the saved feedback that no journey belongs to (trace/bothSides.js)
async function read({ run, savedAlone, now, held = () => 0 }) {
    const rows = (await run(NEWEST_SQL, [])).map((row) => ({ t: new Date(row.received_at).getTime(), save: saveState(row) })).filter((row) => Number.isFinite(row.t));
    if (rows.length && rows[0].t > now + AHEAD_MS) return { state: 'unread' };
    const saved = rows.findIndex((row) => row.save === 'saved'), newest = rows.find((row) => row.save !== 'saved');
    let missed = (saved < 0 ? rows : rows.slice(0, saved)).map((row) => ({ t: row.t, unknown: row.save === 'unknown' }));
    if (missed.length >= UNSAVED_IN_A_ROW) {
        // A journey can be lost although its feedback was saved. Only what came in after the newest of these is without a save for
        // sure. The database can be on another PC, so its clock gets some room
        const alone = await savedAlone(missed[missed.length - 1].t - SECOND, now + CLOCK_MS, run);
        const last = alone.rows.length ? alone.rows[0].t : alone.cut;
        if (last !== null) missed = missed.filter((row) => row.t > last + NEAR_MS);
        // the list was cut, and nothing in it says how it was before
        if (!alone.rows.length && alone.cut !== null && missed.length < UNSAVED_IN_A_ROW) return { state: 'unread' };
    }
    if (missed.length < UNSAVED_IN_A_ROW && held(rows.length ? rows[0].t + 1 : 0, now - HELD_MS) > 0) return { state: 'unread' };
    return { state: 'read', missed, failedAt: newest ? newest.t : null };
}

// What is said about it. n: how many of the newest ones in a row were not saved. Below 3 it is 0, because one visitor with bad luck
// is no fault of the kiosk. first and last: when they came. faults: [{ from, to }], the times in which the path check failed as
// well (runner.js endedFaults). It passes again since then, so the sign offs of that time do not speak against it
function count(got, faults = []) {
    const none = { state: got.state, n: 0, unknown: 0, first: null, last: null, readAt: null, failedAt: got.failedAt ?? null };
    if (got.state !== 'read' || got.missed.filter((row) => !faults.some((f) => row.t >= f.from && row.t < f.to)).length < UNSAVED_IN_A_ROW) return none;
    const at = (row) => new Date(row.t).toISOString(), { missed } = got;
    return { ...none, n: missed.length, unknown: missed.filter((row) => row.unknown).length, first: at(missed[missed.length - 1]), last: at(missed[0]) };
}

// recording(): false when nothing is recorded, state 'off' then
function createRealSaves({ recording, run, savedAlone, held, clock = Date.now, waitMs = WAIT_MS }) {
    const oneRead = createOneRead({ waitMs });
    let kept = null; // the newest answer that was read, with its time, also when it came too late for the page

    async function look() {
        const at = clock(), got = await read({ run, savedAlone, held, now: at });
        if (got.state === 'read') kept = { ...got, readAt: at };
        return got;
    }

    // Every open admin page asks, so all share one read. When it gives no answer in time, sign offs that were not saved are still
    // told, with the time of that answer (readAt): a slow database must not turn the page green again
    async function now(faults) {
        if (!recording()) return count({ state: 'off' });
        const got = await oneRead('saves', look) || { state: 'unread' };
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
    held: (from, to) => require('../trace/traceStore').unrecorded(from, to)
});

module.exports = { read, count, createRealSaves, now, NEWEST, NEWEST_SQL };
// <Jun Kai end>
