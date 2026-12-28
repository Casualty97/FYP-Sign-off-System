// Owner: Role 3, Jun Kai.
// The rules for working through a "Database slow" incident: the order of the checks, what each check may say, which step
// comes next, whether a new reading is better than the one before it, and the summary of the saved steps.
// Pure functions: every fact is passed in, the time now included. Nothing here reads, saves or starts anything.
// The results are codes, numbers and times in ms, never sentences: the page has the words, one for every code in CODES.
// What is missing, damaged or of another type is "unknown", never "clear", "better" or "under" the alarm line.
// Two things stay unseen. An archive that stops while it is being prepared leaves no row, so a second look says "clear".
// When an incident closed before any check was normal again, an archive with a row from after both the closing and the
// last check is not counted.
// A time may be given in ms, as a Date or as a date string. The unit tests are in tests/unit/guideRules.test.js.
// <Jun Kai start>
const { K, LATENCY_FLOOR_MS, markRounds } = require('../aiops/detectors');
const { actualEpisodes, timeOf } = require('../aiops/episodes');
const { BEFORE_MS } = require('./incidentFile');
const { AFTER_MS, EVERY_MS, GAP_MS, SLACK_MS, coverOf } = require('./serverDiagnosis');

// A round is dated when its slowest check is done, so some seconds after it timed the database. MySQL gets 5 s to answer
// there, but the check of the tablets has no limit, so it can also be later than this. Times closer than this are not put
// in order.
const ROUND_MS = 15 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const SETTLE_MS = 5 * 60 * 1000; // a slow answer sooner than this after the end of an archive does not speak against it yet
const number = (v) => (Number.isFinite(v) && v >= 0 ? v : null);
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
// Gives { ms, failed, line, usual, at, steady, pid, started, rounds }; failed is null when the check gave no usable answer.
// A warning without a time is one: the database answers, but the app's own questions wait, for example for a lock. Then
// waited is true
function readingOf({ check, evidence, sensitivity, runs, everySeconds, maxAgeMs, at, steady, pid, started }) {
    const status = check ? check.status : null;
    const ms = ['ok', 'warn'].includes(status) ? number(check.latencyMs) : null;
    return {
        ms, failed: ms !== null ? false : status === 'down' ? true : null, ...(ms === null && status === 'warn' ? { waited: true } : {}),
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

// The newest regular check, { at, ms, band }, when it says how the database went on after this reading. It is held against
// the same alarm line. null without one that gave a time, and when it was not dated clearly after the reading (ROUND_MS),
// is dated later than now by a clock that has been set back since, or is too old to say something about now
function regularSince(reading, runs, { now, maxAgeMs }) {
    const newest = Array.isArray(runs) ? runs[runs.length - 1] : null;
    const check = newest && newest.results.find((r) => r && r.key === 'database');
    if (!reading || !check || check.status === 'down') return null;
    const [at, ms, moment] = [timeOf(newest.at), number(check.latencyMs), timeOf(now)];
    const band = bandOf({ failed: false, ms }, reading.line);
    return band && at > reading.at + ROUND_MS && at <= moment && within(moment - at, maxAgeMs) ? { at, ms, band } : null;
}

const RANK = { under: 0, slow: 1, failed: 2 };
// Two readings that follow each other in the guide, the older one first. Both are held against the newest line, so a
// changed setting alone never makes one look better. clockJumpMs: how far the PC's clock and the steady clock may differ.
// Gives { result: 'better' | 'same' | 'worse' | 'unknown', reason, before, after, clock }: before and after are the bands.
// It also gives pace, 'faster' or 'slower', when both answers are slow and one took at least PACE times as long.
// clock: 'ok', 'changed' or 'unknown'. When it is not 'ok' the result stays, because the answers are timed on the steady
// clock, but nothing may be said that puts times of day in order.
const PACE = 2;
function compare(before, after, clockJumpMs) {
    const usable = (r) => Boolean(r) && (r.failed === true || (r.failed === false && number(r.ms) !== null));
    const both = usable(before) && usable(after);
    const same = Boolean(before && after) && number(before.pid) !== null && before.pid === after.pid && number(before.started) !== null && before.started === after.started;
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
    const slow = reason === null && bands.every((band) => band === 'slow');
    const moved = steady && number(before.at) !== null && number(after.at) !== null && number(clockJumpMs) !== null
        ? Math.abs((after.at - before.at) - (after.steady - before.steady)) : null;
    const pace = slow && before.ms >= PACE * after.ms ? 'faster' : slow && after.ms >= PACE * before.ms ? 'slower' : null;
    return {
        result: reason ? 'unknown' : change < 0 ? 'better' : change > 0 ? 'worse' : 'same',
        reason, before: bands[0], after: bands[1],
        clock: moved === null ? 'unknown' : moved > clockJumpMs ? 'changed' : 'ok', ...(pace ? { pace } : {})
    };
}

// The database answers in the rounds, { at, ms, wake }, ms null when the check failed. null when the rounds cannot be
// used: no list, or times that run backwards, because the PC's clock was set back and they cannot be put in order then.
// started: the last start of the server, no older one is known here. As in the alarm, the first round after it is a wake up.
function answersOf(runs, everySeconds, started) {
    const times = Array.isArray(runs) ? runs.map((run) => timeOf(run && run.at)) : [null];
    if (times.some((time, i) => time === null || time < times[i - 1])) return null;
    const older = times.filter((time) => time < started).length;
    const rounds = [runs.slice(0, older), runs.slice(older)].flatMap((part) => markRounds(part, everySeconds));
    return rounds.flatMap((run) => run.results.filter((r) => r && r.key === 'database')
        .map((r) => ({ at: run.at, ms: r.status === 'down' ? null : number(r.latencyMs), wake: run.wake })));
}

// When the slow answers began, as close as the health rounds show it, and the time the record checks have to cover.
// As in the alarm, the answers of 500 ms or more in a row before the opening are the slow ones, and a check that failed
// is passed over. since (evidence.since) is used only when no round shows them and it is not later than the opening: an
// open incident takes over the evidence of its worst answer, which can come from a later slow stretch.
// runs: rounds in the form of healthRecorder.runs(), in the order they ran. unread: older ones could not be read.
// Gives { firstSlow, lastNormal, exact, over, from, exportsFrom, to, archiveTo, reason }. firstSlow is null when nothing
// shows it.
//   lastNormal: the last check before firstSlow that was not slow. While it is null no check can be 'clear', and reason
//               says why it is missing: 'unreadable' or 'not-recorded'
//   exact:      false when rounds are missing between the two, so the start is only known to be before firstSlow
//   over:       the first check after the slow answers that was not slow, or null while there is none. For a closed
//               incident the checks up to its closing count, as they did while it was open, so it can be later than to
//   to:         last_seen_at, or now while the incident is open. A closed incident without such a check after the slow
//               answers has its closing here, because nothing shows that they ended before
//   archiveTo:  up to when the row of an archive or a delete counts, because both write it only after they have worked
//               with the database. Once the incident has closed, that is its closing (closedAt), or the first check after
//               the slow answers that was not slow when that is later, or the last check known while there is none
function timeAsked({ runs, unread, openedAt, since, closed, closedAt, lastSeenAt, maxAgeMs, now }) {
    const [opened, began, to] = [timeOf(openedAt), timeOf(since), timeOf(closed === false ? now : lastSeenAt)];
    const until = Math.max(to, timeOf(closedAt));
    const slow = (c) => c.ms >= LATENCY_FLOOR_MS;
    // when the PC's clock was set back, only the rounds since then are in order. They are used alone when every older one
    // is from well before the opening. Otherwise the incident may have opened before that, and none of them can be used
    const times = (Array.isArray(runs) ? runs : []).map((run) => timeOf(run && run.at));
    const back = times.findLastIndex((time, i) => time < times[i - 1]);
    const alone = back > 0 && times.slice(0, back).every((time) => time !== null && time < opened - maxAgeMs);
    const all = answersOf(alone ? runs.slice(back) : runs) || [];
    const answers = all.filter((c) => c.ms !== null);
    // a missing opening or end is null, and no time is earlier than null: then nothing is found
    const before = answers.filter((c) => c.at <= opened);
    let firstSlow = null;
    while (before.length && slow(before[before.length - 1])) firstSlow = before.pop().at;
    const lastNormal = firstSlow !== null && before.length ? before[before.length - 1].at : null;
    if (firstSlow === null && began <= opened) firstSlow = began;
    // an opening later than now was dated by a clock that has been set back since
    const known = firstSlow !== null && to >= opened;
    const reason = known && lastNormal !== null ? null : unread || !Array.isArray(runs) ? 'unreadable' : 'not-recorded';
    if (!known) return { firstSlow: null, lastNormal: null, exact: false, over: null, from: null, exportsFrom: null, to: null, archiveTo: null, reason };
    const during = answers.filter((c) => c.at >= firstSlow && c.at <= until);
    const lastSlow = during.filter(slow).pop();
    const over = lastSlow && during.find((c) => c.at > lastSlow.at);
    const next = lastSlow && (answers.find((c) => c.at > lastSlow.at && !slow(c)) || all[all.length - 1]);
    const from = lastNormal === null ? firstSlow : lastNormal;
    return {
        firstSlow, lastNormal, exact: within(firstSlow - lastNormal, maxAgeMs), over: over ? over.at : null,
        from, exportsFrom: from - BEFORE_MS, to: over ? to : until, archiveTo: next && next.at > until ? next.at : until, reason
    };
}

// A check without a lead is 'clear' only when nothing is left that could be the reason for 'unknown'
const outcomeOf = (key, lead, reason, facts) => ({ key, outcome: lead ? 'lead' : reason ? 'unknown' : 'clear', reason: lead ? null : reason, ...facts });
// such a reason for every check: without the last normal one nothing shows how far back to look
const noStart = (asked) => ([asked.firstSlow, asked.lastNormal, asked.archiveTo].some((time) => number(time) === null) ? asked.reason || 'not-recorded' : null);
const slowUntil = (asked) => (asked.over === null ? asked.to : asked.over);
// whether rows of that time may already be deleted. keptFrom: the oldest time still kept, and none given counts as deleted
const gone = (keptFrom, from) => timeOf(keptFrom) === null || timeOf(keptFrom) > from;
const MAX_ROWS = 4; // a saved step stays small: the rows nearest to the first slow check, beside how many there were
// an archive that still runs always comes along, because its end is still to come, and what came long after the start
// comes last: it is no lead
const nearest = (list, asked, timeIn) => {
    const distance = (row) => (row.ended === 'running' ? -1 : nearStart(row.order) ? Math.abs(row[timeIn] - asked.firstSlow) : Infinity);
    return [...list].sort((a, b) => (distance(a) === distance(b) ? 0 : distance(a) - distance(b))).slice(0, MAX_ROWS).sort((a, b) => a[timeIn] - b[timeIn]);
};

// Where a job lies against the slow answers. end: null when it is still running or not recorded.
//   'before':    started before the last normal check, and no end before the first slow one is known
//   'ended':     over before the first slow check
//   'unclear':   the times are too close to tell whether it was running when the slow answers began
//   'after':     started after the first slow check
//   'after-end': started once a check was not slow any more
//   'during':    started more than BEFORE_MS after the first slow check, so it does not show how the slow answers began
//   'later':     the same, and a check was not slow any more by then
function orderOf(start, end, asked) {
    const over = asked.over !== null && start > asked.over;
    if (start > asked.firstSlow + BEFORE_MS) return over ? 'later' : 'during';
    if (over) return 'after-end';
    if (start > asked.firstSlow) return 'after';
    if (end !== null && end < asked.firstSlow - ROUND_MS) return 'ended';
    return start <= asked.lastNormal - ROUND_MS && (end === null || end >= asked.firstSlow) ? 'before' : 'unclear';
}

// whether something with this order can have to do with how the slow answers began
const nearStart = (order) => order !== 'during' && order !== 'later';

// One archive run held against the time asked about, or null when it does not touch it. Its start is enough to put it in
// order. A run without an end that started more than a day before the slow answers is no lead: no archive takes that long
function archiveRun(row, asked, busy, starting, now) {
    const [start, finished] = [timeOf(row && row.startedAt), timeOf(row && row.finishedAt)];
    if (start === null) return { start, end: null, ended: 'not-known', order: null };
    // a recorded end is never earlier than the real one, so a run recorded as ended before that time did not touch it
    if (start > asked.archiveTo + ROUND_MS || (finished >= start && finished < asked.from)) return null;
    // after a restart the recovery writes its own time as the end, and only the recovery writes 'interrupted'. The row can
    // be a little newer than now, because it is read after that and MySQL rounds to whole seconds
    const usable = finished >= start && finished <= now + ROUND_MS && row.restarted !== true && row.status !== 'interrupted';
    const open = busy && row.live === true ? 'running' : busy || starting !== false ? 'not-saved' : 'not-recorded';
    const ended = usable ? (row.restarted === false ? 'known' : 'record') : finished !== null ? 'not-known' : open;
    const end = usable ? finished : null;
    return { start, end, ended, order: usable || ended === 'running' || start >= asked.firstSlow - DAY_MS ? orderOf(start, end, asked) : null };
}

// 1. Was a visitor data archive running? rows: the archive runs that started up to asked.archiveTo and did not end before
// asked.from, and every run that is still active: { startedAt, finishedAt, status, live, restarted }.
//   live: this server is working on it (progressFor()). busy: isBusy()
//   restarted: whether the server readings show a start of the admin server while it ran, null when they cannot tell
//   starting: whether the server started so recently that its recovery can still write the end of a run that a restart cut
//             off. Only false ends the wait for such an end
// Gives runs: [{ start, end, ended, order }], count, and waiting: true while an archive has no row or no end yet.
//   ended: 'running', 'known', 'record' (only its record says so), 'not-known' (the server restarted while it ran, or its
//          times cannot be right), 'not-saved' (no end yet, and this server is not working on it) or 'not-recorded' (no
//          end, and nothing is left that would still write one: the write of its end failed)
// An archive reads all its records before its start is written, so a start after the slow answers does not rule it out.
function archiveOutcome({ asked, rows, busy, starting, now }) {
    const readable = Array.isArray(rows) && typeof busy === 'boolean';
    const runs = readable ? rows.map((row) => archiveRun(row, asked, busy, starting, timeOf(now))).filter(Boolean) : [];
    // busy without a row: an archive is being prepared, and it already reads the database. A row without an end was read
    // while its archive ended, or its recovery is still to come
    const waiting = readable && ((busy && !rows.some((row) => row && row.live === true)) || runs.some((run) => run.ended === 'not-saved'));
    const reason = !readable ? 'unreadable' : waiting ? 'too-early' : runs.some((run) => !run.order) ? 'not-recorded' : noStart(asked);
    return outcomeOf('archive', runs.some((run) => run.order && nearStart(run.order)), reason, { from: asked.from, to: asked.archiveTo, runs: nearest(runs, asked, 'start'), count: runs.length, ...(waiting ? { waiting } : {}) });
}

// What an audit row stands for, because each action is written at another moment: most downloads before the password is
// checked, the Lost & Found list once it was read, a clean up at its start and a delete at its end. The runs of the
// visitor data archive are left out, the first check covers them.
const JOBS = {
    DOWNLOAD_EXCEL: 'download-asked', DOWNLOAD_ARCHIVE_EXCEL: 'download-asked', DOWNLOAD_PHOTOS: 'download-asked',
    DOWNLOAD_LOST_FOUND_CSV: 'download-done', RETENTION_CLEANUP_RUN: 'cleanup-started',
    DELETE_ARCHIVE_BY_DATE: 'delete-done', DELETE_ARCHIVE_SELECTED: 'delete-done'
};
// unended: the row of a delete that was in the middle when its server stopped has the time of its start
// A data export writes its row at the start. Its unlock, refused and failed rows are no export. null for all other rows
function kindOf(action, unended = false) {
    if (/^DATA_EXPORT_(?!UNLOCK)\w+$/.test(action) && !/_(DENIED|FAILED)$/.test(action)) return 'export-started';
    return Object.hasOwn(JOBS, action) ? (unended && JOBS[action] === 'delete-done' ? 'delete-started' : JOBS[action]) : null;
}

// the actions with a name of their own, so that the query asks for no row that never counts
const JOB_ACTIONS = Object.keys(JOBS);

// 2. Did an export or a clean up start near it? rows: the audit rows from asked.exportsFrom to asked.archiveTo, { at, action }.
// Gives jobs: [{ at, kind, order }], never who did it or the name of the action, and count. With a job from before the
// last check that was not slow it gives lastNormal too, the time of that check. order is null for a job whose row was
// written when it was done, because its start is not recorded. Long after the first slow check it has its order all the same.
// damaged: an entry of that time that never reached the table can't be read any more. It may have been an export, and no
// later look will show it, so this result is final
function exportsOutcome({ asked, rows, keptFrom, damaged }) {
    const to = slowUntil(asked);
    const done = (job) => job.kind.endsWith('-done');
    const orderIn = (job) => { const order = orderOf(job.at, null, asked); return done(job) && nearStart(order) ? null : order; };
    const all = (Array.isArray(rows) ? rows : []).map((row) => ({ at: timeOf(row && row.at), kind: kindOf(row && row.action, Boolean(row && row.unended)) }))
        .filter((job) => job.kind);
    // a row written when the work was done can come after the slow answers it belongs to
    const jobs = all.filter((job) => job.at !== null && job.at >= asked.exportsFrom && job.at <= (done(job) ? asked.archiveTo : to))
        .map((job) => ({ ...job, order: orderIn(job) }));
    // a row that names no action may be an export
    const unreadable = !Array.isArray(rows) || rows.some((row) => !(row && row.action)) || all.some((job) => job.at === null);
    const reason = unreadable ? 'unreadable' : noStart(asked) || (damaged ? 'damaged' : gone(keptFrom, asked.exportsFrom) ? 'too-old' : null);
    return outcomeOf('exports', jobs.some((job) => nearStart(job.order)), reason,
        { from: asked.exportsFrom, to, jobs: nearest(jobs, asked, 'at'), count: jobs.length, ...(jobs.some((job) => job.order === 'before') ? { lastNormal: asked.lastNormal } : {}) });
}

const CAUSES = ['pool', 'blocked', 'busy', 'restart'];
// 3. Were requests held up inside the kiosk's own servers? diagnosis: what incidentEvidence.shownFor() gives for this
// opening, null when it could not be read. It covers the 10 minutes before the opening and the 2 minutes after it.
// Gives seen and notKnown (the causes), adminBlocked, and retryAt with 'too-early'. Until then nothing is said, not even
// about a cause already seen: a lead is final, so it would hide what the last readings add.
function serversOutcome({ asked, diagnosis, openedAt, keptFrom, now }) {
    const opened = timeOf(openedAt);
    // no reading saved after this one still counts
    const retryAt = opened + AFTER_MS + GAP_MS + SLACK_MS;
    const early = !(timeOf(now) >= retryAt);
    const ours = !early && Boolean(diagnosis) && diagnosis.used === true && opened !== null && timeOf(diagnosis.started) === opened;
    const said = (name) => (ours && Array.isArray(diagnosis[name]) ? diagnosis[name].filter(Boolean) : []);
    const causeOf = (key) => said('causes').find((c) => c.key === key) || {};
    const seen = CAUSES.filter((key) => causeOf(key).verdict === 'seen');
    const notKnown = CAUSES.filter((key) => !['seen', 'not seen'].includes(causeOf(key).verdict));
    const [from, to] = ours ? [timeOf(diagnosis.from), timeOf(diagnosis.to)] : [null, null];
    const whole = !notKnown.length && from !== null && from <= asked.from && to >= opened + AFTER_MS;
    const unreadable = !diagnosis || said('unknown').some((line) => /^The (admin|kiosk) server's readings could not be read\.$/.test(line));
    // only its sentences name the blocked server, so all but "the kiosk server alone" counts as the admin server
    const lines = JSON.stringify(causeOf('blocked').for || '');
    return outcomeOf('servers', seen.length > 0,
        early ? 'too-early' : unreadable ? 'unreadable' : noStart(asked) || (whole ? null : gone(keptFrom, asked.from) ? 'too-old' : 'not-recorded'),
        {
            from, to, seen, notKnown, retryAt: early ? retryAt : null,
            adminBlocked: seen.includes('blocked') && (lines.includes('The admin server') || !lines.includes('The kiosk server'))
        });
}

// 4. Was the whole server PC busy? rows: the hardware samples from asked.from to slowUntil(asked), { at, cpu, memory } in % as
// numbers. lines: the amber lines { cpu, memory }. stepSeconds: the time between two samples.
// Gives over (what was at its amber line or over it), highest, highestAt (the time of the first sample that high), lines,
// samples (how many), and always: what was over in every sample, with no gap between them, when there is such a part
function pcOutcome({ asked, rows, lines, stepSeconds, keptFrom }) {
    const percent = (v) => (number(v) !== null && v <= 100 ? v : null);
    const amber = { cpu: percent(lines && lines.cpu), memory: percent(lines && lines.memory) };
    const readable = Array.isArray(rows) && amber.cpu !== null && amber.memory !== null;
    const to = slowUntil(asked);
    const samples = (readable ? rows.filter(Boolean) : []).map((row) => ({ at: timeOf(row.at), cpu: percent(row.cpu), memory: percent(row.memory) }))
        .filter((s) => s.at !== null && s.at >= asked.from && s.at <= to).sort((a, b) => a.at - b.at);
    const topOf = (part) => samples.reduce((top, s) => (s[part] !== null && (top === null || s[part] > top[part]) ? s : top), null);
    const [cpu, memory] = [topOf('cpu'), topOf('memory')];
    const [highest, highestAt] = [{ cpu: cpu && cpu.cpu, memory: memory && memory.memory }, { cpu: cpu && cpu.at, memory: memory && memory.at }];
    const over = ['cpu', 'memory'].filter((part) => highest[part] !== null && highest[part] >= amber[part]);
    // no gap may be longer than three steps, the ends included
    const times = [asked.from, ...samples.filter((s) => s.cpu !== null && s.memory !== null).map((s) => s.at), to];
    const whole = times.length > 2 && times.every((t, i) => i === 0 || within(t - times[i - 1], 3 * number(stepSeconds) * 1000));
    const always = whole ? over.filter((part) => samples.every((s) => s[part] !== null && s[part] >= amber[part])) : [];
    return outcomeOf('pc', over.length > 0, !readable ? 'unreadable' : noStart(asked) || (whole ? null : gone(keptFrom, asked.from) ? 'too-old' : 'not-recorded'),
        { from: asked.from, to, over, highest, highestAt, lines: amber, samples: samples.length, ...(always.length ? { always } : {}) });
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

const RULES_VERSION = 1;
// the steps in the order they are asked: the first four read records and run together, the others need a person. What uses
// the disk is asked before the backup, because it can only be seen while the database is slow
const CHECKS = ['archive', 'exports', 'servers', 'pc', 'disk', 'backup', 'restart'];
const RECORDS = CHECKS.slice(0, 4);
const HOLDS = ['archive', 'servers']; // without a result of these two the restart of MySQL is not offered at once
const DID = ['start', 'retry', 'answer', 'recheck'];
const OUTCOMES = ['lead', 'clear', 'unknown', 'done', 'not-done'];
const runsOf = (check) => (check && Array.isArray(check.runs) ? check.runs.filter(Boolean) : []);
const stillRuns = (check) => runsOf(check).some((run) => run.ended === 'running');
const sureRun = (run) => run.ended === 'known';

// Whether a check may be asked: not asked yet, not readable or too early the last time, or an archive that was still
// running or being prepared then. Every other outcome is final for its opening.
const mayAsk = (check) => !check || ['unreadable', 'too-early'].includes(check.reason) || check.waiting === true || stillRuns(check);
// staff could not find out about the backup: IT can still tell them later
const askLater = (check) => Boolean(check) && check.key === 'backup' && check.reason === 'staff';

// The checks that count after these steps, by their key. The first final outcome of a check stays. A lead is not undone by
// a look that found less, and "could not find out" only by a real answer
function checksOf(steps) {
    const checks = {};
    for (const check of steps.flatMap((step) => step.checks)) {
        const had = checks[check.key];
        const undoes = had && had.outcome === 'lead' && check.outcome !== 'lead' && check.reason !== 'not-recorded';
        if (askLater(had) || (mayAsk(had) && !undoes)) checks[check.key] = check;
    }
    return checks;
}

const looksAt = (steps, key) => steps.flatMap((step) => step.checks).filter((check) => check.key === key);
// how many of the newest looks at a check in a row could not read it
function unreadInRow(steps, key) {
    const looks = looksAt(steps, key);
    return looks.length - 1 - looks.findLastIndex((check) => check.reason !== 'unreadable');
}

// The saved steps of one opening put together. events: all events of the incident, as the store gives them. A step is an
// event of the type 'guide' with the detail { v, opening, did, asked, checks, reading, result, archive, waits }: asked is
// from timeAsked(), checks holds the outcomes of that press, and the others are from readingOf(), compare(),
// archiveThen() and waitsSince(), null when there is none.
// Gives { steps, checks, readings, newest, asked, others, unread }: checks by key, others counts the steps of other
// openings by their start, and unread the steps of this one that another version of the rules saved or that are damaged.
// newest is the last reading, null when a later step could not be read or should have one and has none. null when the
// events could not be read, because then nothing shows which checks were already answered.
function stateOf(events, opening) {
    if (!Array.isArray(events)) return null;
    const state = { steps: [], checks: {}, readings: [], newest: null, asked: null, others: {}, unread: 0 };
    const newer = (step) => (step.reading || ['start', 'recheck'].includes(step.did) ? step.reading : state.newest);
    for (const event of events.filter((e) => e && e.type === 'guide').sort((a, b) => Number(a.id) - Number(b.id))) {
        const d = event.detail || {};
        const own = timeOf(d.opening);
        const whole = d.v === RULES_VERSION && DID.includes(d.did) && Array.isArray(d.checks) && d.checks.every((c) => c && CHECKS.includes(c.key) && OUTCOMES.includes(c.outcome));
        if (own !== null && own !== timeOf(opening)) state.others[own] = (state.others[own] || 0) + 1;
        else if (own === null || !whole) Object.assign(state, { unread: state.unread + 1, newest: null });
        else {
            const step = { at: timeOf(event.at), did: d.did, checks: d.checks, reading: d.reading || null, result: d.result || null, archive: d.archive || null, waits: d.waits || null };
            state.steps.push(step);
            if (step.reading) state.readings.push(step.reading);
            state.newest = newer(step);
            if (d.asked && (!state.asked || state.asked.lastNormal === null)) state.asked = d.asked;
        }
    }
    state.checks = checksOf(state.steps);
    return state;
}

// The next step after these steps, and with 'to-it' the reason why the restart of MySQL is not offered, or null.
// newest: the last reading, or null. later: the regular check after it, from regularSince()
function follow({ steps, checks, newest }, { open, busy, now, maxAgeMs, later = null }) {
    const say = (next, reason = null) => ({ next, reason });
    const age = newest ? number(timeOf(now) - newest.at) : null;
    const old = open && newest !== null && !(age !== null && within(age, maxAgeMs));
    const band = old ? null : bandOf(newest);
    const quick = later !== null && later.band === 'under';
    // quick at the reading, and slow again since: first a new check, because every other step depends on it
    if (open && later !== null && !quick && bandOf(newest) === 'under') return say('check-slow');
    // a planned backup explains a slowdown that is over too, and what else ran does not
    if (!open || band === 'under') return say(checks.backup ? null : 'backup');
    if (band === 'failed') return say(quick ? 'check-quick' : 'database-panel');
    // the newest look, not the lead that is kept: an archive that ended without a readable end is asked about once
    if (busy === true || stillRuns(looksAt(steps, 'archive').pop())) return say(busy === false ? 'recheck' : 'wait-archive');
    if (steps.findLastIndex((step) => step.checks.some((c) => c.outcome === 'done')) > steps.findLastIndex((step) => step.reading)) return say('check-restart');
    // what follows is about a database that is slow now, so the last check has to show that
    // When the questions of the app had to wait twice in a row, a third check would most likely say the same: the help goes
    // on with what it can ask, and ends at IT
    const waits = newest !== null && steps.flatMap((step) => step.reading || []).slice(-2).filter((r) => r.waited === true).length === 2;
    const again = quick ? 'check-quick' : old ? 'check-old' : waits ? null : !newest || newest.failed !== false ? 'check-unsure' : newest.rounds === 'woke-up' ? 'check-woke-up' : null;
    if (!checks.disk) return say(again || 'disk');
    if (!checks.backup) return say('backup');
    if (again) return say(again);
    // work that IT planned gets its time before a restart is named, because a restart would break it off
    if (steps.findLastIndex((step) => step.checks.some((c) => c.key === 'backup' && c.outcome === 'lead')) > steps.findLastIndex((step) => step.reading)) return say('wait-backup');
    if (checks.restart) return say('to-it');
    // A restart would break off an archive, and it cannot help an admin server that stood still itself. Only this server
    // runs archives, and it cleans up one that a restart cut off without being busy. Both write the end last, so with busy
    // false an archive that has an end is over, whether that end is right or not. One without an end is waited for only
    // while its end can still come (archiveOutcome()). Runs that could not be read twice do not hold the restart back for
    // ever: staff look themselves first (askFirst)
    const { servers } = checks;
    if (busy !== false) return say('to-it', 'archive-not-known');
    if (HOLDS.some((key) => mayAsk(checks[key]) && unreadInRow(steps, key) < 2)) return say('retry');
    if (mayAsk(servers)) return say('to-it', 'servers-not-checked');
    if (servers.adminBlocked) return say('to-it', 'admin-blocked');
    if (band !== 'slow') return say('to-it', 'not-seen-slow');
    if (newest.rounds === 'ok') return say('restart');
    // the regular checks run again since the reading, and a new one can count
    return later ? say('check-slow') : say('to-it', 'rounds-stopped');
}

// What comes next, or null without a state. closed: whether the incident is closed, and closedAt: since when. busy:
// isBusy() at this moment, because an archive can start after the archive check was answered for good. now: this moment
// too, so never earlier than the newest reading. maxAgeMs: while the incident is open, an older reading says nothing
// about now. runs: the regular rounds, or nothing when a question that was open may still be answered.
// Gives { next, again, leftOut, askFirst, answers, recheck }, and with 'check-quick' and 'check-slow' regular, { at, ms }:
//   next:     'start', the question 'disk', 'backup' or 'restart', or
//             'database-panel': the database does not answer. 'wait-archive': an archive runs. 'recheck': it has ended
//             'check-old', 'check-unsure', 'check-woke-up': check the database again first, because the last check is too
//             old, gave no usable answer, or came just after a wake up. 'check-restart': it was made before the restart
//             'check-quick': the regular check after it was under the alarm line. 'check-slow': it was slow again
//             'wait-backup': staff said that work was planned, let it end
//             'retry': the archive or the servers have no result yet, and the restart waits for it
//             'asked-restart': the restart was offered before, so only whether it was done is asked
//             'to-it': it is not known to be quick again, and no step is left. null: nothing more to do
//   again:    the record checks that may be asked again
//   leftOut:  the steps that this help will not offer, [{ key, reason }]
//   askFirst: before a restart of MySQL, what staff make sure of first: no export, no backup and no archive is running
//             at that moment. The checks were about the slow time, so their outcomes do not show that, and the restart can
//             be made an hour later
//   answers:  the questions that can be answered now. The restart is one of them for good once it was offered: it is done
//             an hour later or at night, when the database is quick again or the last check is old
//   recheck:  whether the database may be checked again
function nextStep(state, { closed, closedAt, busy, now, maxAgeMs, runs }) {
    if (!state) return null;
    const { checks, steps } = state;
    if (!steps.length) return { next: 'start', again: [], leftOut: [], askFirst: [], answers: [], recheck: false };
    const open = closed === false;
    const later = regularSince(state.newest, runs, { now, maxAgeMs });
    const { next, reason } = follow(state, { open, busy, now, maxAgeMs, later });
    // Each saved step is looked at once more as it was then. Whether an archive ran at that moment is not saved, so it
    // counts as none: then staff are asked about a restart that was not offered to them, and "Not done" is still right.
    // A step from after the closing offered no restart
    const offered = !checks.restart && steps.some((step, i) => {
        if (!open && number(closedAt) !== null && step.at >= closedAt) return false;
        const then = steps.slice(0, i + 1);
        // a check of the database that has no reading counts here too: how slow it was then is not known
        const read = then.findLast((one) => one.reading || ['start', 'recheck'].includes(one.did));
        return follow({ steps: then, checks: checksOf(then), newest: read ? read.reading : null }, { open: true, busy: false, now: step.at, maxAgeMs }).next === 'restart';
    });
    const left = open ? [['restart', reason]] : ['disk', 'restart'].filter((key) => !checks[key] && !(key === 'restart' && offered)).map((key) => [key, 'closed']);
    return {
        next: next === null && offered ? 'asked-restart' : next,
        again: RECORDS.filter((key) => mayAsk(checks[key])), leftOut: left.filter((step) => step[1]).map(([key, why]) => ({ key, reason: why })),
        askFirst: next === 'restart' ? ['exports', 'backup', 'archive'] : [],
        answers: ['disk', 'backup', 'restart'].filter((key) => next === key || (key === 'restart' && offered) || askLater(checks[key])),
        recheck: open, ...(['check-quick', 'check-slow'].includes(next) ? { regular: { at: later.at, ms: later.ms } } : {})
    };
}

// What may be said about an archive that was a lead, once it has ended. runs: the health rounds, as for timeAsked().
// readings: every reading of this opening, the newest last. Both count as checks of the database, held against the
// newest alarm line. unread: a round, or a saved step of this opening, could not be read.
// Gives { code, at }, at being the time of the check that shows it, or null when there is nothing to say: no archive as
// a lead, one still running or being prepared, or a newest reading that failed or was taken before the end.
//   'still-slow':      still slow 5 minutes after the end and later (SETTLE_MS), so the archive alone does not explain it
//   'too-early':       still slow, but the end is not that long ago
//   'slow-again':      under the line after the end, and slow again later without it
//   'against':         still slow after its row was written, so after its reading, and under the line before its end
//   'fits':            every check up to the end was slow and the first one after it was not, which is no proof. Its row
//                      came soon after the first slow check at the latest
//   'fits-reading':    every check up to its row was slow and every one from then on was not. That fits its reading, which
//                      ends when the row is written, and is no proof either
//   'not-known':       the checks do not show whether the slow answers stopped with it
//   'end-not-known':   the end itself is not known for sure. 'not-all': there were more archives than are saved
//   'order-not-known': the PC's clock was changed or the server restarted between the readings, or its start is not known
function archiveThen({ asked, archive, runs, unread, readings, everySeconds, maxAgeMs, clockJumpMs }) {
    const newest = readings[readings.length - 1];
    const band = bandOf(newest);
    // one that started once the slow answers were over, or long after they began, says nothing about them
    const found = archive && archive.outcome === 'lead' ? runsOf(archive).filter((run) => run.order !== 'after-end' && nearStart(run.order)) : [];
    if (!found.length || mayAsk(archive) || (band !== 'under' && band !== 'slow')) return null;
    if (!found.every(sureRun)) return { code: 'end-not-known', at: null };
    // a run that is not saved, because there were more than MAX_ROWS, may have ended later. The ones long after the start are left out first
    if (runsOf(archive).length !== archive.count && runsOf(archive).every((run) => nearStart(run.order))) return { code: 'not-all', at: null };
    if (number(newest.started) === null || readings.slice(1).some((reading, i) => compare(readings[i], reading, clockJumpMs).clock !== 'ok')) return { code: 'order-not-known', at: null };
    const { start, end } = found.reduce((last, run) => (run.end > last.end ? run : last));
    if (newest.at <= end + ROUND_MS) return null;
    // an answer from just after a wake up can be slow for that reason alone, and compare() does not judge one either
    const usable = (c) => c.ms !== null && !c.wake;
    const slow = (c) => usable(c) && c.ms >= newest.line;
    const rounds = answersOf(runs, everySeconds, newest.started);
    const checks = [...(rounds || []), ...readings.map((r) => ({ at: r.at, ms: r.failed === false ? number(r.ms) : null, wake: r.rounds !== 'ok' }))]
        .sort((a, b) => a.at - b.at);
    const after = checks.filter((c) => c.at > end + ROUND_MS);
    const judged = after.filter(usable);
    const quick = judged.findIndex((c) => !slow(c));
    const still = judged.slice(0, quick < 0 ? judged.length : quick).pop();
    if (still && still.at > end + SETTLE_MS) return { code: 'still-slow', at: still.at };
    if (still && quick < 0) return { code: 'too-early', at: still.at };
    const again = judged.find((c, i) => i > quick && slow(c));
    if (again) return { code: 'slow-again', at: again.at };
    if (still || !rounds || unread || asked.firstSlow === null || band === 'slow') return { code: 'not-known', at: null };
    // the alarm line can lie above 500 ms, so the first slow answers may still have been under it
    const first = checks.find((c) => c.at >= asked.firstSlow && slow(c));
    const upTo = first ? checks.filter((c) => c.at >= first.at && c.at <= end + ROUND_MS) : [];
    if (!upTo.length) return { code: 'not-known', at: null };
    const lastSlow = upTo.filter(slow).pop();
    // every usable answer after the last slow one was under the line
    const early = lastSlow.at > start + ROUND_MS && upTo.find((c) => usable(c) && c.at > lastSlow.at && c.at <= end);
    if (early) return { code: 'against', at: early.at };
    const fits = within(start - first.at, maxAgeMs) && upTo.every(slow) && usable(after[0]) && within(end - upTo[upTo.length - 1].at, maxAgeMs) && within(after[0].at - end, maxAgeMs);
    if (fits) return { code: 'fits', at: after[0].at };
    // the checks while it read its records, which is half an hour at most (orderOf()), and those from its row to the first one after its end
    const reading = checks.filter((c) => c.at >= first.at && c.at <= start);
    const writing = checks.filter((c) => c.at > start + ROUND_MS && c.at <= after[0].at);
    const read = reading.length > 0 && reading.every(slow) && writing.every((c) => usable(c) && !slow(c))
        && within(start - reading[reading.length - 1].at, maxAgeMs) && within(writing[0].at - start, maxAgeMs);
    return read ? { code: 'fits-reading', at: writing[0].at } : { code: 'not-known', at: null };
}

// Whether requests still had to wait for a database connection after the step before a recheck. servers: the outcome of
// check 3. lines: { admin, kiosk } from serverReadings.readWindow(). since: the time of that step. clock: from compare().
// Only readings whose whole span lies after that step count. The recheck itself can be one of the waits.
// Gives null when check 3 saw no waits before, or { code, from, to }:
//   'none-since': both servers' readings are whole and count none. from and to: the time they cover
//   'stopped':    some waited, but at least two later readings of each server are whole up to now and count none
//   'still':      some waited, and nothing shows that it stopped. For these two, from and to are the newest reading with one
//   'not-yet':    the first whole reading is not due yet
//   'not-known':  readings are missing or damaged, or the PC's clock was changed
function waitsSince({ servers, lines, since, clock, now }) {
    if (!servers || !Array.isArray(servers.seen) || !servers.seen.includes('pool')) return null;
    const [step, end] = [timeOf(since), timeOf(now)];
    const say = (code, from = null, to = null) => ({ code, from, to });
    const began = (l) => (number(l.spanMs) ? timeOf(l.at) - l.spanMs : -1);
    const kept = ['admin', 'kiosk'].map((name) => (lines && lines[name] ? lines[name].filter((l) => began(l) >= step) : null));
    if (clock !== 'ok' || step === null || end === null) return say('not-known');
    const counts = (l) => (l.queued && typeof l.queued === 'object' && !Array.isArray(l.queued) ? Object.values(l.queued) : [null]);
    // an empty count means no waits only when the reading names its pools and watched every one of them
    const counted = (l) => {
        const pools = Object.keys(l.limits || {});
        return counts(l).every((n) => Number.isInteger(n) && n >= 0) && Array.isArray(l.watched) && pools.length > 0 && pools.every((pool) => l.watched.includes(pool));
    };
    // the time that one server's readings cover from then until now, or null when they are fewer or not whole
    const covered = (list, from, least) => {
        const own = (list || []).filter((l) => began(l) >= from);
        if (own.length < least) return null;
        const [first, last] = [began(own[0]), timeOf(own[own.length - 1].at)];
        // a restart in between always leaves a hole too
        const whole = own.every(counted) && !coverOf(own, first, last).missing.length && within(first - from, EVERY_MS + SLACK_MS) && within(end - last, EVERY_MS + SLACK_MS);
        return whole ? [first, last] : null;
    };
    const waited = kept.flatMap((list) => list || []).filter((l) => counts(l).some((n) => Number.isInteger(n) && n > 0)).sort((a, b) => timeOf(a.at) - timeOf(b.at)).pop();
    if (waited) return say(kept.every((list) => covered(list, timeOf(waited.at), 2)) ? 'stopped' : 'still', began(waited), timeOf(waited.at));
    if (kept.includes(null)) return say('not-known');
    if (kept.some((list) => !list.length)) return say(end - step <= 2 * EVERY_MS + SLACK_MS ? 'not-yet' : 'not-known');
    const spans = kept.map((list) => covered(list, step, 1));
    return spans.includes(null) ? say('not-known') : say('none-since', Math.max(spans[0][0], spans[1][0]), Math.min(spans[0][1], spans[1][1]));
}

// The newest opening of the incident, { start, end, endEvent }. A step is saved with this start and found again by it.
// start is null when one of the two could not be read, or when the event of a reopening was not saved: the row is open
// but its events end with a closing, or it was closed after the last of them. The steps from before that reopening would
// pass for new ones.
function openingOf(incident, events) {
    const none = { start: null, end: null, endEvent: null };
    if (!incident || !Array.isArray(events)) return none;
    // only a closed incident opens again, so a reopening starts a new one also when the closing before it was not saved
    const again = Math.max(0, ...events.map((e) => (e && e.type === 'reopened' ? Number(e.id) : 0)));
    const last = actualEpisodes(events.filter((e) => e && Number(e.id) >= again), incident.resolved_at).pop();
    if (incident.status !== 'resolved' && (last ? last.end !== null : events.some((e) => e && e.type === 'resolved'))) return none;
    if (last && last.end !== null && timeOf(incident.resolved_at) > last.end) return none;
    return last || { start: timeOf(incident.opened_at), end: timeOf(incident.resolved_at), endEvent: null };
}

// what no record of the app shows, so it is named as not known however the checks ended
const BLIND_SPOTS = ['mysql-backup', 'disk-use', 'query-locks', 'connections-used', 'archive-previews', 'timed-clean-ups'];

// how the newest opening closed. A quiet alarm and a switched off one say nothing about the database
function closingOf(incident, endEvent) {
    if (['open', 'acknowledged'].includes(incident.status)) return 'open';
    const how = (endEvent && endEvent.detail) || {};
    if (how.auto === true) return !how.reason ? 'quiet' : how.reason === 'detector-off' ? 'detector-off' : 'not-known';
    return how.by ? 'person' : 'not-known';
}

// The summary of the newest opening, made from the saved steps each time and never stored. incident and events: as the
// store gives them. busy, now, maxAgeMs and runs: as for nextStep(). null when the events could not be read.
//   worst, usual, slowInRow: from the evidence. slowInRow counts the slow checks up to the worst answer, not all of them
//   confirmed:  only what was measured: the causes seen in the servers, and the times in the rows of archives whose end is
//               sure
//   leads, clear, notKnown: the checks by outcome. A lead is never a proof, also when its cause is under confirmed
//   blindSpots: always the same list
//   archive, waits: the newest of archiveThen() and waitsSince(), which can speak against a lead
//   reopened:   whether this opening is not the first one of the incident
//   steps, others, unread, asked, last (the newest reading): from stateOf(). band: where last lies, from bandOf()
//   alarmAfter: last_seen_at when the alarm was still seen long after the newest reading, otherwise null. What looked
//               settled in that reading did not last then, so archive and waits are null when they say so
function summaryOf({ incident, events, busy, now, maxAgeMs, runs }) {
    if (!incident || !Array.isArray(events)) return null;
    const { start, end, endEvent } = openingOf(incident, events);
    const state = stateOf(events, start);
    const closed = incident.status === 'resolved';
    const { leftOut } = nextStep(state, { closed, closedAt: end, busy, now, maxAgeMs, runs });
    const evidence = incident.evidence && incident.evidence.metric === 'database_latency' ? incident.evidence : {};
    const { archive, servers } = state.checks;
    // the restart of MySQL is no check, so it is only among the steps
    const checks = CHECKS.filter((key) => key !== 'restart' && !leftOut.some((step) => step.key === key))
        .map((key) => state.checks[key] || { key, outcome: 'unknown', reason: 'not-asked' });
    const newest = (part) => state.steps.map((step) => step[part]).filter(Boolean).pop() || null;
    const [last, lastSeen] = [newest('reading'), timeOf(incident.last_seen_at)];
    // a time later than now was written before the clock of the PC was set back
    const alarmAfter = last && lastSeen > last.at && !(lastSeen > timeOf(now) + ROUND_MS) && !within(lastSeen - last.at, maxAgeMs) ? lastSeen : null;
    const lasting = (part, settled) => { const said = newest(part); return alarmAfter !== null && said && settled.includes(said.code) ? null : said; };
    return {
        used: state.steps.length > 0, opening: start, closedAt: end, closing: closingOf(incident, endEvent),
        worst: number(evidence.value), usual: number(evidence.baseline), slowInRow: number(evidence.runs), asked: state.asked,
        confirmed: {
            seen: (servers && servers.seen) || [],
            archives: runsOf(archive).filter(sureRun).map((run) => ({ start: run.start, end: run.end }))
        },
        leads: checks.filter((c) => c.outcome === 'lead'), clear: checks.filter((c) => c.outcome === 'clear'),
        notKnown: checks.filter((c) => !['lead', 'clear'].includes(c.outcome)), blindSpots: BLIND_SPOTS, leftOut,
        archive: lasting('archive', ['fits', 'fits-reading']), waits: lasting('waits', ['none-since', 'stopped']), last, band: bandOf(last), alarmAfter, steps: state.steps, others: state.others, unread: state.unread,
        reopened: events.some((e) => e && e.type === 'reopened')
    };
}

// Every code above that needs words on the page, by the place it stands in. 'ok' (rounds, clock) needs none.
const CODES = {
    check: CHECKS, did: DID, outcome: OUTCOMES,
    reason: ['unreadable', 'damaged', 'not-recorded', 'too-old', 'too-early', 'staff', 'not-asked'],
    ended: ['running', 'known', 'record', 'not-known', 'not-saved', 'not-recorded'], order: ['before', 'unclear', 'after', 'after-end', 'ended', 'during', 'later'],
    kind: ['export-started', 'download-asked', 'download-done', 'cleanup-started', 'delete-started', 'delete-done'], cause: CAUSES, over: ['cpu', 'memory'],
    backup: Object.keys(ANSWERS.backup), disk: Object.keys(ANSWERS.disk), restart: Object.keys(ANSWERS.restart),
    band: Object.keys(RANK), rounds: ['stopped', 'woke-up'], clock: ['changed', 'unknown'],
    pair: ['no-reading', 'restarted', 'out-of-order', 'no-line', 'woke-up', 'rounds-stopped', 'before-not-sure'],
    next: ['start', 'database-panel', 'wait-archive', 'recheck', 'check-old', 'check-unsure', 'check-woke-up', 'check-quick', 'check-slow', 'check-restart', 'disk', 'backup', 'wait-backup', 'retry', 'restart', 'asked-restart', 'to-it'],
    leftOut: ['closed', 'archive-not-known', 'servers-not-checked', 'admin-blocked', 'not-seen-slow', 'rounds-stopped'],
    archive: ['still-slow', 'too-early', 'slow-again', 'against', 'fits', 'fits-reading', 'not-known', 'end-not-known', 'not-all', 'order-not-known'],
    result: ['better', 'same', 'worse', 'unknown'], pace: ['faster', 'slower'], waits: ['none-since', 'stopped', 'still', 'not-yet', 'not-known'],
    closing: ['open', 'quiet', 'detector-off', 'person', 'not-known'], blindSpots: BLIND_SPOTS
};

module.exports = {
    alarmLine, readingOf, bandOf, regularSince, compare, timeAsked, archiveOutcome, exportsOutcome, serversOutcome, pcOutcome, answerOutcome,
    mayAsk, askLater, unreadInRow, stateOf, nextStep, archiveThen, waitsSince, openingOf, summaryOf, kindOf, RULES_VERSION, ROUND_MS, CHECKS, RECORDS, HOLDS, CODES, JOB_ACTIONS
};
// <Jun Kai end>
