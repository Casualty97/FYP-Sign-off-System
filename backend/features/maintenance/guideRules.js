// Owner: Role 3, Jun Kai.
// The rules for working through a "Database slow" incident: the order of the checks, what each check may say, which step
// comes next, whether a new reading is better than the one before it, and the summary of the saved steps.
// Pure functions: every fact is passed in, the time now included. Nothing here reads, saves or starts anything.
// The results are codes, numbers and times in ms, never sentences: the page has the words, one for every code in CODES.
// What is missing, damaged or of another type is "unknown", never "clear", "better" or "under" the alarm line.
// A time may be given in ms, as a Date or as a date string. The unit tests are in tests/unit/guideRules.test.js.
// <Jun Kai start>
const { K, LATENCY_FLOOR_MS, markRounds } = require('../aiops/detectors');
const { timeOf } = require('../aiops/episodes');

const number = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
// a limit that was not passed in is never kept
const within = (ms, limit) => number(limit) !== null && ms <= limit;

// The answer time from which the alarm counts a check as slow, as detectServices() in aiops/detectors.js works it out.
// evidence: the incident's own. sensitivity: today's setting with the learned steps applied, 1 to 5.
// null when it cannot be worked out.
function alarmLine(evidence, sensitivity) {
    if (!evidence || evidence.metric !== 'database_latency') return null;
    const [usual, spread] = [number(evidence.baseline), number(evidence.spread)];
    const k = Number.isInteger(sensitivity) ? K[sensitivity] : undefined;
    return usual === null || spread === null || !k ? null : Math.max(LATENCY_FLOOR_MS, usual + k * (spread || 1));
}

// Whether the regular health rounds can speak for this moment: 'ok', 'stopped' (none lately, so the incident may be out
// of date) or 'woke-up' (the PC just woke up or the server just started, and the first answers are often slow then).
// runs: healthRecorder.runs(), whole: the first round of any list counts as a wake up.
function roundsAt(runs, everySeconds, maxAgeMs, now) {
    const newest = markRounds((Array.isArray(runs) ? runs : []).filter(Boolean), everySeconds)
        .filter((run) => run.results.some((r) => r && r.key === 'database')).pop();
    if (!newest || now === null || !within(now - newest.at, maxAgeMs)) return 'stopped';
    return newest.wake ? 'woke-up' : 'ok';
}

// One reading taken by the guide, in the form it is saved in. check: the answer of checkDatabase(). at and steady: the
// PC's clock and the steady clock just before it was asked. pid and started: the admin server's own process.
// Gives { ms, failed, line, usual, at, steady, pid, started, rounds }; failed is null when the check gave no real answer.
function readingOf({ check, evidence, sensitivity, runs, everySeconds, maxAgeMs, at, steady, pid, started }) {
    const answered = Boolean(check) && ['ok', 'warn'].includes(check.status);
    return {
        ms: answered ? number(check.latencyMs) : null,
        failed: answered ? false : check && check.status === 'down' ? true : null,
        line: alarmLine(evidence, sensitivity),
        usual: evidence ? number(evidence.baseline) : null,
        at: timeOf(at), steady: number(steady), pid: number(pid), started: timeOf(started),
        rounds: roundsAt(runs, everySeconds, maxAgeMs, timeOf(at))
    };
}

// 'under' the alarm line, 'slow' (at the line or over it), 'failed', or null when it is not known
function bandOf(reading, line = reading && reading.line) {
    if (reading && reading.failed === true) return 'failed';
    const ms = reading && reading.failed === false ? number(reading.ms) : null;
    return ms === null || number(line) === null ? null : ms >= line ? 'slow' : 'under';
}

const RANK = { under: 0, slow: 1, failed: 2 };
// Two readings that follow each other in the guide, the older one first. Both are held against the newest line, so a
// changed setting alone never makes one look better. clockJumpMs: how far the PC's clock and the steady clock may differ.
// Gives { result: 'better' | 'same' | 'worse' | 'unknown', reason, before, after, clock }: before and after are the bands.
// clock: 'ok', 'changed' or 'unknown'. When it is not 'ok' the result stays, because the answers are timed on the steady
// clock, but nothing may be said that puts times of day in order.
function compare(before, after, clockJumpMs) {
    const usable = (r) => Boolean(r) && (r.failed === true || (r.failed === false && number(r.ms) !== null));
    const both = usable(before) && usable(after);
    const same = both && number(before.pid) !== null && before.pid === after.pid && number(before.started) !== null && before.started === after.started;
    const steady = same && number(before.steady) !== null && number(after.steady) !== null;
    const bands = both ? [bandOf(before, after.line), bandOf(after)] : [null, null];
    let reason = null;
    if (!both) reason = 'no-reading';
    else if (!same) reason = 'restarted';
    else if (!steady || after.steady <= before.steady) reason = 'out-of-order';
    else if (bands.includes(null)) reason = 'no-line';
    else if (after.rounds !== 'ok') reason = after.rounds === 'woke-up' ? 'woke-up' : 'rounds-stopped';
    else if (before.rounds !== 'ok') reason = 'before-not-sure';
    const change = RANK[bands[1]] - RANK[bands[0]];
    const moved = steady && number(before.at) !== null && number(after.at) !== null && number(clockJumpMs) !== null
        ? Math.abs((after.at - before.at) - (after.steady - before.steady)) : null;
    return {
        result: reason ? 'unknown' : change < 0 ? 'better' : change > 0 ? 'worse' : 'same',
        reason, before: bands[0], after: bands[1],
        clock: moved === null ? 'unknown' : moved > clockJumpMs ? 'changed' : 'ok'
    };
}

module.exports = { alarmLine, readingOf, bandOf, compare };
// <Jun Kai end>
