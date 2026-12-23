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
const { auditKind } = require('./evidence');
const { BEFORE_MS } = require('./incidentFile');
const { AFTER_MS, GAP_MS, SLACK_MS } = require('./serverDiagnosis');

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

// The database answers in the rounds, { at, ms }, ms null when the check failed. Times that run backwards mean that the
// PC's clock was set back: the rounds cannot be put in order then, so none of them is used.
function answersOf(runs) {
    const list = (Array.isArray(runs) ? runs : []).flatMap((run) => (run && Array.isArray(run.results) ? run.results : [])
        .filter((r) => r && r.key === 'database').map((r) => ({ at: timeOf(run.at), ms: r.status === 'down' ? null : number(r.latencyMs) })));
    return list.some((c, i) => c.at === null || (i > 0 && c.at < list[i - 1].at)) ? [] : list;
}

// When the slow answers began, as close as the health rounds show it, and the time the record checks have to cover.
// As in the alarm, the answers of 500 ms or more in a row before the opening are the slow ones, and a check that failed
// is passed over. since (evidence.since) is used only when no round shows them and it is not later than the opening: an
// open incident takes over the evidence of its worst answer, which can come from a later slow stretch.
// runs: rounds in the form of healthRecorder.runs(), in the order they ran. unread: older ones could not be read.
// Gives { firstSlow, lastNormal, exact, over, from, exportsFrom, to, reason }. firstSlow is null when nothing shows it.
//   lastNormal: the last check before firstSlow that was not slow. While it is null no check can be 'clear', and reason
//               says why it is missing: 'unreadable' or 'not-recorded'
//   exact:      false when rounds are missing between the two, so the start is only known to be before firstSlow
//   over:       the first check after the slow answers that was not slow, or null while there is none
//   to:         last_seen_at, or now while the incident is open
function timeAsked({ runs, unread, openedAt, since, closed, lastSeenAt, maxAgeMs, now }) {
    const [opened, began, to] = [timeOf(openedAt), timeOf(since), timeOf(closed === false ? now : lastSeenAt)];
    const slow = (c) => c.ms >= LATENCY_FLOOR_MS;
    const answers = answersOf(runs).filter((c) => c.ms !== null);
    const before = answers.filter((c) => opened !== null && c.at <= opened);
    let firstSlow = null;
    while (before.length && slow(before[before.length - 1])) firstSlow = before.pop().at;
    const lastNormal = firstSlow !== null && before.length ? before[before.length - 1].at : null;
    if (firstSlow === null && began !== null && opened !== null && began <= opened) firstSlow = began;
    // an opening later than now was dated by a clock that has been set back since
    const known = firstSlow !== null && to !== null && to >= opened;
    const reason = known && lastNormal !== null ? null : unread || !Array.isArray(runs) ? 'unreadable' : 'not-recorded';
    if (!known) return { firstSlow: null, lastNormal: null, exact: false, over: null, from: null, exportsFrom: null, to: null, reason };
    const during = answers.filter((c) => c.at >= firstSlow && c.at <= to);
    const lastSlow = during.filter(slow).pop();
    const over = lastSlow ? during.find((c) => c.at > lastSlow.at) : null;
    const from = lastNormal === null ? firstSlow : lastNormal;
    return {
        firstSlow, lastNormal, exact: lastNormal !== null && within(firstSlow - lastNormal, maxAgeMs), over: over ? over.at : null,
        from, exportsFrom: from - BEFORE_MS, to, reason
    };
}

// A check without a lead is 'clear' only when nothing is left that could be the reason for 'unknown'. asked.reason is
// such a reason whenever the last normal check is not known.
const outcomeOf = (key, lead, reason, facts) => ({ key, outcome: lead ? 'lead' : reason ? 'unknown' : 'clear', reason: lead ? null : reason, ...facts });
const slowUntil = (asked) => (asked.over === null ? asked.to : asked.over);
// whether rows of that time may already be deleted. keptFrom: the oldest time still kept, and none given counts as deleted
const gone = (keptFrom, from) => timeOf(keptFrom) === null || timeOf(keptFrom) > from;
const MAX_ROWS = 5; // a saved step stays small: the rows nearest to the first slow check, beside how many there were
const nearest = (list, asked, timeIn) => [...list].sort((a, b) => Math.abs(a[timeIn] - asked.firstSlow) - Math.abs(b[timeIn] - asked.firstSlow))
    .slice(0, MAX_ROWS).sort((a, b) => a[timeIn] - b[timeIn]);

// Where a recorded start lies against the slow answers: 'before' (the last normal check), 'unclear' (between that and
// the first slow check, so which came first cannot be told), 'after' (the first slow check) or 'after-end' (once a
// check was not slow any more)
function orderOf(start, asked) {
    if (asked.over !== null && start > asked.over) return 'after-end';
    if (start > asked.firstSlow) return 'after';
    return asked.lastNormal !== null && start <= asked.lastNormal ? 'before' : 'unclear';
}

// one archive run held against the time asked about, or null when it does not touch it
function archiveRun(row, asked, busy, now) {
    const [start, finished] = [timeOf(row && row.startedAt), timeOf(row && row.finishedAt)];
    if (start === null) return { start, end: null, ended: 'not-known', order: null };
    // a recorded end is never earlier than the real one, so a run recorded as ended before that time did not touch it
    if (start > asked.to || (finished !== null && finished >= start && finished < asked.from)) return null;
    // after a restart the recovery writes its own time as the end, and only the recovery writes 'interrupted'
    const usable = finished !== null && finished >= start && finished <= now && row.restarted !== true && row.status !== 'interrupted';
    const ended = usable ? (row.restarted === false ? 'known' : 'record') : finished === null && busy && row.live === true ? 'running' : 'not-known';
    const end = usable ? finished : null;
    return { start, end, ended, order: ended === 'not-known' ? null : end !== null && end < asked.firstSlow ? 'ended' : orderOf(start, asked) };
}

// 1. Was a visitor data archive running? rows: the archive runs that started up to asked.to and did not end before
// asked.from, and every run that is still active: { startedAt, finishedAt, status, live, restarted }.
//   live: this server is working on it (progressFor()). busy: isBusy()
//   restarted: whether the server readings show a start of the admin server while it ran, null when they cannot tell
// Gives runs: [{ start, end, ended, order }] and count. ended: 'running', 'known', 'record' (only its record says so) or
// 'not-known'. order: 'ended' (before the first slow check) or as in orderOf(). An archive reads the database for a
// while before its start is written, so a start after the slow answers does not rule it out.
function archiveOutcome({ asked, rows, busy, now }) {
    const readable = Array.isArray(rows) && typeof busy === 'boolean';
    const runs = readable && asked.firstSlow !== null ? rows.map((row) => archiveRun(row, asked, busy, timeOf(now))).filter(Boolean) : [];
    // busy without a row: an archive is being prepared, and it already reads the database
    const preparing = readable && busy && !rows.some((row) => row && row.live === true);
    const reason = !readable ? 'unreadable' : runs.length ? 'not-recorded' : preparing ? 'too-early' : asked.reason;
    return outcomeOf('archive', runs.some((run) => run.order), reason, { from: asked.from, to: asked.to, runs: nearest(runs, asked, 'start'), count: runs.length });
}

const DOWNLOADS = ['DOWNLOAD_EXCEL', 'DOWNLOAD_ARCHIVE_EXCEL', 'DOWNLOAD_PHOTOS'];
const STARTS = ['export-started', 'download-asked', 'cleanup-started'];
// What an audit row stands for, because each action is written at another moment: 'export-started', 'download-asked'
// (before the password is checked), 'cleanup-started', 'delete-done' (after the delete) or 'job' (one added later).
// null for everything else, the archive actions included, because the first check covers those
function kindOf(action) {
    if (typeof action !== 'string' || action.startsWith('VISITOR_ARCHIVE_')) return null;
    if (/^DATA_EXPORT_(?!UNLOCK)\w+$/.test(action) && !/_(DENIED|FAILED)$/.test(action)) return 'export-started';
    if (DOWNLOADS.includes(action)) return 'download-asked';
    if (auditKind(action) !== 'job') return null;
    return action === 'RETENTION_CLEANUP_RUN' ? 'cleanup-started' : action === 'DELETE_ARCHIVE_BY_DATE' ? 'delete-done' : 'job';
}

// 2. Did an export or a clean up start near it? rows: the audit rows from asked.exportsFrom to asked.to, { at, action }.
// Gives jobs: [{ at, action, kind, order }], never who did it, and count. order is null when the row is not written at
// the start. mayRun: one of them has no recorded end.
function exportsOutcome({ asked, rows, keptFrom }) {
    const to = slowUntil(asked);
    const all = (Array.isArray(rows) ? rows : []).map((row) => ({ at: timeOf(row && row.at), action: row && row.action, kind: kindOf(row && row.action) }))
        .filter((job) => job.kind);
    // a row written when the work was done can come after the slow answers it belongs to
    const jobs = all.filter((job) => job.at !== null && asked.firstSlow !== null && job.at >= asked.exportsFrom && job.at <= (STARTS.includes(job.kind) ? to : asked.to))
        .map((job) => ({ ...job, order: STARTS.includes(job.kind) ? orderOf(job.at, asked) : null }));
    const reason = !Array.isArray(rows) || all.some((job) => job.at === null) ? 'unreadable' : asked.reason || (gone(keptFrom, asked.exportsFrom) ? 'too-old' : null);
    return outcomeOf('exports', jobs.length > 0, reason,
        { from: asked.exportsFrom, to, jobs: nearest(jobs, asked, 'at'), count: jobs.length, mayRun: jobs.some((job) => job.kind !== 'delete-done') });
}

const CAUSES = ['pool', 'blocked', 'busy', 'restart'];
// 3. Were requests held up inside the kiosk's own servers? diagnosis: what incidentEvidence.shownFor() gives for this
// opening, null when it could not be read. It covers the 10 minutes before the opening and the 2 minutes after it.
// Gives seen and notKnown (the causes), adminBlocked, and retryAt with 'too-early'. Until then nothing is said, not even
// about a cause already seen: a lead is final, so it would hide what the last readings add.
function serversOutcome({ asked, diagnosis, openedAt, keptFrom, now }) {
    const opened = timeOf(openedAt);
    // no reading saved after this one still counts
    const retryAt = opened === null ? null : opened + AFTER_MS + GAP_MS + SLACK_MS;
    const early = retryAt !== null && !(timeOf(now) >= retryAt);
    const ours = !early && Boolean(diagnosis) && diagnosis.used === true && opened !== null && timeOf(diagnosis.started) === opened;
    const said = (name) => (ours && Array.isArray(diagnosis[name]) ? diagnosis[name].filter(Boolean) : []);
    const causeOf = (key) => { const own = said('causes').filter((c) => c.key === key); return own.length === 1 ? own[0] : {}; };
    const seen = CAUSES.filter((key) => causeOf(key).verdict === 'seen');
    const notKnown = CAUSES.filter((key) => !['seen', 'not seen'].includes(causeOf(key).verdict));
    const [from, to] = ours ? [timeOf(diagnosis.from), timeOf(diagnosis.to)] : [null, null];
    const whole = !notKnown.length && from !== null && asked.from !== null && from <= asked.from && to !== null && to >= opened + AFTER_MS;
    const unreadable = !diagnosis || said('unknown').some((line) => /^The (admin|kiosk) server's readings could not be read\.$/.test(line));
    // only its sentences name the blocked server, so all but "the kiosk server alone" counts as the admin server
    const lines = JSON.stringify(causeOf('blocked').for || '');
    return outcomeOf('servers', seen.length > 0,
        early ? 'too-early' : unreadable ? 'unreadable' : asked.reason || (whole ? null : gone(keptFrom, asked.from) ? 'too-old' : 'not-recorded'),
        {
            from, to, seen, notKnown, retryAt: early ? retryAt : null,
            adminBlocked: seen.includes('blocked') && (lines.includes('The admin server') || !lines.includes('The kiosk server'))
        });
}

// 4. Was the whole server PC busy? rows: the hardware samples from asked.from to asked.to, { at, cpu, memory } in % as
// numbers. lines: the amber lines { cpu, memory }. stepSeconds: the time between two samples.
// Gives over (what was at its amber line or over it), highest, lines, and samples (how many)
function pcOutcome({ asked, rows, lines, stepSeconds, keptFrom }) {
    const percent = (v) => (number(v) !== null && v <= 100 ? v : null);
    const amber = { cpu: percent(lines && lines.cpu), memory: percent(lines && lines.memory) };
    const readable = Array.isArray(rows) && amber.cpu !== null && amber.memory !== null;
    const to = slowUntil(asked);
    const samples = (readable && asked.firstSlow !== null ? rows : []).map((row) => ({ at: timeOf(row && row.at), cpu: percent(row && row.cpu), memory: percent(row && row.memory) }))
        .filter((s) => s.at !== null && s.at >= asked.from && s.at <= to).sort((a, b) => a.at - b.at);
    const highestOf = (part) => samples.reduce((most, s) => (s[part] !== null && (most === null || s[part] > most) ? s[part] : most), null);
    const highest = { cpu: highestOf('cpu'), memory: highestOf('memory') };
    const over = ['cpu', 'memory'].filter((part) => highest[part] !== null && highest[part] >= amber[part]);
    const times = [asked.from, ...samples.filter((s) => s.cpu !== null && s.memory !== null).map((s) => s.at), to];
    const whole = times.length > 2 && times.every((t, i) => i === 0 || within(t - times[i - 1], 3000 * number(stepSeconds)));
    return outcomeOf('pc', over.length > 0, !readable ? 'unreadable' : asked.reason || (whole ? null : gone(keptFrom, asked.from) ? 'too-old' : 'not-recorded'),
        { from: asked.from, to, over, highest, lines: amber, samples: samples.length });
}

// The buttons of the steps that need a person, and what each answer stands for. The last step is no check: it only says
// whether it was done.
const ANSWERS = {
    backup: { yes: 'lead', no: 'clear', 'not-found-out': 'unknown' },
    disk: { mysql: 'lead', other: 'lead', nothing: 'clear', 'not-checked': 'unknown' },
    restart: { done: 'done', 'not-done': 'not-done' }
};
// null for a step or an answer that does not exist
function answerOutcome(key, answer) {
    const outcome = Object.hasOwn(ANSWERS, key) && Object.hasOwn(ANSWERS[key], answer) ? ANSWERS[key][answer] : null;
    return outcome === null ? null : { key, outcome, reason: outcome === 'unknown' ? 'staff' : null, answer };
}

module.exports = {
    alarmLine, readingOf, bandOf, compare, timeAsked, archiveOutcome, exportsOutcome, serversOutcome, pcOutcome, answerOutcome
};
// <Jun Kai end>
