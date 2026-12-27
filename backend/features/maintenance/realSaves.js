// Owner: Role 3, Jun Kai.
// Are the sign offs of real visitors saved? The path check saves a test sign off with the same code and undoes it again
// (saveCheck.js), so it proves neither the route, nor the commit, nor a visitor with a photo: it can pass while every real
// sign off fails. This reads the newest real ones from submission_traces, and readiness.js and saveCheck.js use the answer.
// <Jun Kai start>
const { createOneRead } = require('./oneRead');
const { unsavedNow } = require('./signOffTrend');
const { saveState } = require('../trace/saveState');

const NEWEST = 20;
const WAIT_MS = 1500;
// the feedback table keeps whole seconds
const SECOND = 1000;

// a sign off over the daily limit was answered as it should be. A row that only a wall screen wrote has no received_at
const NEWEST_SQL = `SELECT received_at, outcome, feedback_id, save_ms FROM submission_traces
    WHERE received_at IS NOT NULL AND COALESCE(outcome, '') <> 'daily_limit' ORDER BY received_at DESC, id DESC LIMIT ${NEWEST}`;

const timeOf = (row) => new Date(row.received_at).getTime();

// null: not known (nothing is recorded, the database gave no answer in time, or a time lies in the future). Else:
//   n         how many of the newest sign offs in a row were not saved, at most 20. Below 3 it is 0: one visitor with bad
//             luck is no fault of the kiosk
//   unknown   of how many of them nobody saw the end, so these may be saved after all
//   since     when the first of them came, and last: when the newest one came. null when n is 0
//   failedAt  the newest sign off without a save, in ms, also when it is the only one. null when all 20 were saved
// run(sql, params) resolves to rows. savedAlone(from, to, run): the saved feedback that no journey belongs to (trace/bothSides.js)
async function read({ run, savedAlone, now }) {
    const rows = (await run(NEWEST_SQL, [])).filter((row) => Number.isFinite(timeOf(row))).reverse();
    if (rows.length && timeOf(rows[rows.length - 1]) > now + 60 * SECOND) return null; // the clock was set back
    const missed = rows.filter((row) => saveState(row) !== 'saved'), newest = missed[missed.length - 1];
    const none = { n: 0, unknown: 0, since: null, last: null, failedAt: newest ? timeOf(newest) : null };
    const row = unsavedNow(rows.map((r) => ({ t: timeOf(r), r })));
    if (!row) return none;
    // a journey can be lost although its feedback was saved: then the newest ones are not all without a save
    const alone = await savedAlone(Date.parse(row.since) - SECOND, now + SECOND, run);
    if (alone.rows.length || alone.cut) return none;
    return { ...none, n: row.n, unknown: row.unknown, since: row.since, last: new Date(timeOf(rows[rows.length - 1])).toISOString() };
}

const oneRead = createOneRead({ waitMs: WAIT_MS });

// the answer for the page and for the path check. Every open admin page asks, so all share one read
function now() {
    if (!require('../trace/traceStore').tracingOn()) return Promise.resolve(null);
    const run = (sql, params) => require('../../core/db').pool.promise().query(sql, params).then(([rows]) => rows);
    return oneRead('saves', () => read({ run, savedAlone: require('../trace/bothSides').savedAlone, now: Date.now() }));
}

module.exports = { read, now, NEWEST, NEWEST_SQL };
// <Jun Kai end>
