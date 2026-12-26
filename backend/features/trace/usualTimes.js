// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The usual time of each step of a feedback submission, so the journey sheet on Maintenance and Diagnostics can say
// whether one step of one submission was slower than usual, instead of only which step took longest. Each step is
// compared with the same step of the submissions before it: the 30 days that submission_traces keeps, at most the
// newest 10 of one day. For each step it gives how many of these times there are, the median
// (half took less) and the 90th percentile (9 in 10 took less). Below MIN_TIMES past times nothing is worked out, because a few submissions do not
// show what is usual. The page decides "slower than usual" from these numbers (maintenanceTwinPlan.usual).
const DAYS = 30;           // the same 30 days submissionTrace keeps (traceStore.js KEEP_DAYS)
const MIN_TIMES = 20;      // fewer past times than this: the usual time is not known yet
const DAY_SHARE = 10;      // the newest so many of a day count, or one load test day would say what is usual
const DAY_ROWS = 100;      // read for each day: a step that 1 in 10 of them has still finds its 10 times
const CACHE_MS = 60000;    // the answer for "now" is reused this long

// Each step, which past submissions it is compared with, and how much longer than the median a time must be before it
// can count as slower than usual. Without that floor a quiet server, where the line and the gate take 0 to 2 ms,
// would call a 3 ms wait slower than usual.
//   line, gate: every submission waited in the line and at the gate, whatever happened after.
//   save, reply: only submissions whose save went through. A daily limit stop only checks the limit, and an error
//     stops part way, so their times are not saves. A visitor's screen that left first got no reply.
//   email: only thank you emails that were sent. walls: only submissions a wall screen timed.
const STEPS = {
    line: { floor: 25, take: (r) => r.line_ms },
    gate: { floor: 25, take: (r) => r.gate_ms },
    save: { floor: 25, take: (r) => (saved(r) ? r.save_ms : null) },
    reply: { floor: 25, take: (r) => (r.outcome === 'saved' ? r.reply_ms : null) },
    email: { floor: 1000, take: (r) => (r.email_state === 'sent' ? r.email_ms : null) },
    wall2d: { floor: 2000, take: (r) => r.wall2d_ms },
    wall3d: { floor: 2000, take: (r) => r.wall3d_ms }
};
// the save went through, whatever went wrong after it: the one rule of saveState.js
const saved = (r) => saveState(r) === 'saved';

// The submissions that arrived in the 30 days before the time asked for, newest first, and of each day in Singapore the
// newest DAY_ROWS: a limit over all days together let a load test of thousands push every other day out of the read. A
// wall time is counted from the save's commit, as on the journey sheet (twinFeed.js LIST_SQL).
const PAST_SQL = `SELECT received_at, feedback_id, outcome, line_ms, gate_ms, save_ms, reply_ms, email_state, email_ms, wall2d_ms, wall3d_ms FROM (
    SELECT id, received_at, feedback_id, outcome, line_ms, gate_ms, save_ms, reply_ms, email_state, email_ms,
        TIMESTAMPDIFF(MICROSECOND, committed_at, wall2d_at) DIV 1000 AS wall2d_ms,
        TIMESTAMPDIFF(MICROSECOND, committed_at, wall3d_at) DIV 1000 AS wall3d_ms,
        ROW_NUMBER() OVER (PARTITION BY DATE(CONVERT_TZ(received_at, '+00:00', '+08:00')) ORDER BY received_at DESC, id DESC) AS k
    FROM submission_traces WHERE received_at < ? AND received_at >= ? - INTERVAL ${DAYS} DAY) t
    WHERE k <= ${DAY_ROWS} ORDER BY received_at DESC, id DESC`;

const { pageQuery } = require('./twinFeed');
const { saveState } = require('./saveState');

// a time in whole ms, or null when it was not recorded. A wall screen can load the leaf a moment before the save's
// commit time is written, so a time below 0 counts as 0, as on the journey sheet.
function wholeMs(value) {
    if (value === null || value === undefined || value === '') return null;
    const n = Number(value);
    return Number.isFinite(n) ? Math.max(0, Math.round(n)) : null;
}

// The nearest rank percentile: the smallest time that at least share of the times are equal to or below. sorted is
// in ascending order and not empty. The median is the 50th: with an even count it is the lower of the middle two.
function percentile(sorted, share) {
    return sorted[Math.max(0, Math.ceil(share * sorted.length) - 1)];
}

// the times that count: at most DAY_SHARE of each day in Singapore, the newest ones (the list is newest first). All of them
// while that would leave too few, for example when the history is one or two days long
function shareOf(times) {
    const days = new Map();
    const some = times.filter(({ t }) => {
        if (!Number.isFinite(t)) return true;
        const day = Math.floor((t + 8 * 3600000) / 86400000), n = days.get(day) || 0;
        days.set(day, n + 1);
        return n < DAY_SHARE;
    });
    return some.length >= MIN_TIMES ? some : times;
}

// rows: the past submissions, newest first. For each step: n past times that count, and median and p90 in ms once n reaches
// MIN_TIMES (null before that), and the floor for that step.
function summarise(rows) {
    const steps = {};
    const list = (Array.isArray(rows) ? rows : []).map((r) => ({ r, t: r.received_at ? new Date(r.received_at).getTime() : NaN }));
    for (const [key, step] of Object.entries(STEPS)) {
        const times = shareOf(list.map(({ r, t }) => ({ t, ms: wholeMs(step.take(r)) })).filter(({ ms }) => ms !== null)).map(({ ms }) => ms).sort((a, b) => a - b);
        const known = times.length >= MIN_TIMES;
        steps[key] = { n: times.length, median: known ? percentile(times, 0.5) : null, p90: known ? percentile(times, 0.9) : null, floor: step.floor };
    }
    return steps;
}

// The time asked for: an ISO time no later than now, or now when it is missing, not a time, or in the future
function beforeTime(asked, now) {
    const ms = typeof asked === 'string' && asked.length <= 40 ? Date.parse(asked) : NaN;
    return Number.isFinite(ms) && ms <= now ? new Date(ms) : new Date(now);
}

let cached = null;
// The usual times before the time asked for. run and now are swapped in by the tests.
async function usualTimes(asked, { run = pageQuery, now = Date.now } = {}) {
    const at = now();
    const before = beforeTime(asked, at);
    const forNow = before.getTime() === at;
    if (forNow && cached && at >= cached.at && at - cached.at < CACHE_MS && run === pageQuery) return cached.answer; // not when the clock was set back
    const rows = await run(PAST_SQL, [before, before]);
    const answer = { before: before.toISOString(), days: DAYS, min: MIN_TIMES, steps: summarise(rows) };
    if (forNow && run === pageQuery) cached = { at, answer };
    return answer;
}

module.exports = { usualTimes, summarise, saved, percentile, wholeMs, beforeTime, STEPS, DAYS, MIN_TIMES };
// <Jun Kai end>
