// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What is saved about the time around one sign off, for the two parts of its sheet "Known at that moment" and "What happened
// after" (GET /api/admin/twin/around). The rows are the ones that the playback of the live twin shows (maintenance/playback.js),
// from 20 minutes before the answer to an hour after it. The page works both parts out of them (maintenancePlayback.js stateAt
// with known, and signOffPast.js). Every part is read on its own: one that could not be read is null, and the page says so.
const playback = require('../maintenance/playback');
const { RULES } = require('../maintenance/detector');
const { timeOf } = require('../aiops/episodes');
const { KEEP_DAYS } = require('../maintenance/checksLog');
const settings = require('../aiops/settings');
const realSaves = require('../maintenance/realSaves');
const twinFeed = require('./twinFeed');
const mailWhy = require('../email/mailWhy');
const emailWhy = require('./emailWhy');

const SEC = 1000, MIN = 60 * SEC;
const BEFORE_MS = 20 * MIN;             // a check speaks for the 15 minutes after it, and a fault that ended 15 minutes before is told
const AFTER_MS = 60 * MIN;
const FOUND_MS = 4 * 24 * 60 * MIN;     // a fault that began on Friday evening can be found on Monday
const READ_MS = 8000;                   // for the whole answer. The page gives up after 12 s
const LATER_PART = 3 / 8;               // of that for the checks after the hour: when they hang, the rest is there all the same
const CHECKS = ['database', 'kiosk'], MAIL = 'email'; // the mail login only tells when a fault of it began
const ROUND_MS = 20 * 1000;             // a health round has one time for all its checks, taken after the slowest one, which may take 15 s
const ROUNDED_MS = 500;                 // a row has whole seconds
// How old the answer of a check of the mail login can be. One that is due takes an answer of the last 5 minutes again, and a round in
// between saves what a page got since the round before (healthRecorder.js), which is at most 30 minutes, because then it is due. A
// check that came without the other ones of its round has no round before it, and there the interval of the settings counts. Every
// round has a row of the kiosk server. A slow database is asked again alone, and that is no round.
// checks.js is read when it is asked for, because that file brings the mail service along
const MAIL_EVERY_MS = 30 * MIN;
function mailAges(health) {
    const times = [...new Set((health || []).filter((r) => r.key === 'kiosk').map((r) => r.t))], every = (Number(settings.read().healthEverySeconds) || 0) * SEC;
    return (t) => {
        const since = times.includes(t) ? t - Math.max(...times.filter((x) => x < t)) : every;
        return Math.max(require('../health/checks').EMAIL_CACHE_MS, Math.min(since, MAIL_EVERY_MS));
    };
}
const HOLE_MS = 15 * MIN;               // so long without a check, and nobody knows what happened in it (GAP_MS of the page)
const WALL_MS = 190 * 1000;             // a wall page that runs asks for its leaves at least so often (wallPresence.js)

// Two connections of its own: these are about twelve reads, and staff open sheets most when the database is slow. The pool that
// saves the visitors' forms and the ones of the lists and of the "now" part never wait for them. A database that hangs keeps
// what is asked in the line of this pool, and a full line refuses the next ones
const query = async (sql, params) => (await require('../../core/db').sidePool('twin-past', 2, { queueLimit: 60 }).promise().query(sql, params))[0];

// The reads of one answer, with one limit for all of them: work gets ask(sql, params), and what has not come by then fails
async function withLimit(work, limitMs) {
    let over = false, timer;
    const late = new Promise((resolve, reject) => { timer = setTimeout(() => { over = true; reject(Object.assign(new Error('The database does not answer'), { code: 'ETIMEDOUT' })); }, limitMs); });
    late.catch(() => {}); // told by the read that waits for it
    const ask = (sql, params) => Promise.race([over ? late : query(sql, params), late]).catch((error) => { if (error.code !== 'ER_BAD_FIELD_ERROR') twinFeed.reportOnce(error); throw error; });
    try { return await work(ask); } finally { clearTimeout(timer); }
}

// The moment of a sign off: when its answer went out. Without one of the four times nobody knows when that was, and it is the
// arrival, which is never written again: a late save replaces the row and keeps it. The page has the same rule (momentOf)
function momentOf(row) {
    const steps = [row.line_ms, row.gate_ms, row.save_ms, row.reply_ms], at = timeOf(row.received_at);
    return steps.some((ms) => ms === null || ms === undefined) ? { at, kind: 'arrived' } : { at: at + steps.reduce((sum, ms) => sum + Number(ms), 0), kind: 'answered' };
}

// The two kinds of links that twinFeed.signOff takes, and the row that it would take
const LINK = /^(?:([1-9]\d{0,9})|t([1-9]\d{0,9})-(\d{13}))$/;
const ROW = 'SELECT id, outcome, server, received_at, line_ms, gate_ms, save_ms, reply_ms, feedback_id, committed_at, email_state FROM submission_traces WHERE';
async function rowOf([, number, id, arrived], ask) {
    if (number) return (await ask(`${ROW} feedback_id = ? AND received_at IS NOT NULL`, [Number(number)]))[0];
    const rows = await ask(`${ROW} received_at = ? ORDER BY id`, [new Date(Number(arrived))]), late = rows.filter((r) => r.outcome === 'saved_late');
    return rows.find((r) => r.id === Number(id)) || (late.length === 1 ? late[0] : undefined);
}

// How long each part keeps its rows, in days: the path checks and the snapshots, and the System Health checks and the closed
// incidents as it is set today
function keepDays() {
    const set = settings.read(), days = (key) => Number(set[key]) || settings.DEFAULTS[key], health = days('retentionDays');
    return { database: health, kiosk: health, walk: KEEP_DAYS, snap: KEEP_DAYS, faults: days('keepIncidentsDays') };
}

// The oldest row that each part still holds, so the page can tell "no longer kept" from "nothing was recorded then". null: it
// holds none. One that could not be read is missing
async function oldestRows(ask) {
    const out = {}, first = (key, sql, params) => ask(`SELECT UNIX_TIMESTAMP(MIN(${sql}`, params).then(([r]) => { out[key] = r.t === null ? null : Math.round(Number(r.t)); }, () => {});
    await Promise.all([...CHECKS.map((key) => first(key, 'checked_at)) * 1000 AS t FROM health_check_results WHERE check_key = ?', [key])),
        first('walk', 'checked_at)) * 1000 AS t FROM maintenance_checks'), first('snap', 'taken_at)) * 1000 AS t FROM maintenance_snapshots')]);
    return out;
}

// When it was surely known what an event says, null when nothing shows it. A running check gives its events the time it began,
// and it can take LOOK_MS: many statements, and each of them may wait 20 s (core/readGuard.js). An outage, a restart or an
// update that was put back is written later than its times say, and no row has that time. The events are numbered as they were
// written, so it was there when the next event of a running check was
const LOOK_MS = 90 * 1000;
const AFTERWARDS = ['database-back', 'starter-restart', 'update-put-back'];
const afterwards = (e) => !!e.detail && (e.detail.past === true || AFTERWARDS.includes(e.detail.reason));
function toldBy(events) {
    const live = events.filter((e) => !afterwards(e)).sort((a, b) => a.id - b.id);
    return (e, later = afterwards(e)) => {
        const by = later ? live.find((x) => x.id > e.id && x.t >= e.t) : e;
        return by ? by.t + LOOK_MS : null;
    };
}

// Adds to each time a fault was open (playback.js stretchesOf, one for each opening event) when its beginning and its end were
// known (toldAt, endToldAt), how it was closed (how), the answers about a false alarm (marks), the pauses of the checks in it, and
// the number of its opening
function withTold({ events, ...inc }, told) {
    if (!events) return inc;
    const openings = [];
    for (const e of [...events].sort((a, b) => a.id - b.id)) {
        const own = openings[openings.length - 1];
        if (e.type === 'opened' || e.type === 'reopened') openings.push({ event: e, closing: null, marks: [] });
        else if (own && e.type === 'resolved') own.closing = own.closing || e;
        else if (own && e.type === 'verdict') own.marks.push({ at: e.t, falseAlarm: (e.detail || {}).verdict === 'false-alarm' });
    }
    return { ...inc, stretches: inc.stretches.map((s, i, all) => {
        const { event, closing, marks } = openings[i], next = all[i + 1];
        // a closing that was never written: it was over when it opened again, or at the time that the row has
        const to = s.to !== null ? s.to : next ? next.from : inc.closedAt >= s.from ? inc.closedAt : null;
        const endToldAt = closing ? told(closing) : to === null ? null : told({ id: event.id, t: to }, true);
        const toldAt = !s.past ? s.from : closing ? endToldAt : told(event, true), end = (closing && closing.detail) || {};
        // an outage whose end nobody saw: its end is the last check that failed, and by this time the database answered again
        const answeredBy = end.endKnown === false ? timeOf(end.answeredBy) : null;
        // the names of who closed it stay in the database, so a closing without auto is one by staff. null: it is not recorded
        const how = !closing || !closing.detail ? null : end.reason || (end.auto ? 'gone' : 'staff');
        return { ...s, to, id: event.id, toldAt, endToldAt, answeredBy, how, marks, pauses: ((event.detail || {}).stillDown || {}).pauses || [] };
    }) };
}

// A save fault can turn into a photo fault and back, and only the path checks tell that (playback.js withSaveState). When some of
// them are gone or unread, from the few that its alarm counted on, a change can be missing or wrong. Then only its own events
// speak, and state is null: what it was after them is not known
function withoutChecks(inc, walksFrom) {
    if (!inc.events) return inc;
    const told = inc.events.filter((e) => e.type === 'severity').map((e) => e.t); // only a save fault has a state
    const stretches = inc.stretches.map((s) => (s.state === undefined || s.from - BEFORE_MS >= walksFrom ? s : { ...s, state: null, worse: (s.worse || []).filter((w) => told.includes(w.at)).map((w) => ({ ...w, state: null })) }));
    return { ...inc, stretches };
}

// A step of the path check can fail and it can warn, and one incident can be about either (detector.js RULES). What a check says about
// a fault, as its alarm counts it: true it found it, false the fault was not there, null it says nothing. A failed save did not get
// to the photo, and a form without questions or a sign off without its photo still worked. Without its table the database was not tested
const isWarning = (s) => s.severity === 'warn';
function foundBy(step, warned) {
    if (step.state === 'ok') return false;
    const { warn } = RULES[step.key] || {};
    if (step.state === 'warn' && !(warn && step.summary === warn.only)) return null;
    if (warned && warn) return warn.states.includes(step.state) || null;
    return step.state === 'down' ? true : step.state === 'warn' && step.key !== 'db' ? false : null;
}

// The checks that look at the same part as a fault, oldest first: [{ t, at, by, bad, state }], at: the earliest
// time that its answer can be from, by: when it was surely there, bad: null
// when it did not look. null: this kind of fault has no rows of its own (a wall, a tablet, the hardware). None when its rows are
// gone or could not be read.
// A slow database: its alarm counts the slow checks in a row, so every check from its start (placeOf) to its opening was slow. No
// row says that a check was fast.
// A save test that passed is used again for an hour (maintenance/saveCheck.js), so it only counts with the time when it ran
// (testedAt), and without that time it says nothing. The photo folders are tried in every check. s: one opening of the fault
function looksAt({ detector, kind, subject }, { health, walks }, s) {
    const mail = subject === MAIL, ages = mail ? mailAges(health) : () => 0;
    const slow = (r) => (r.status !== 'down' && r.t <= s.from + SEC ? true : null);
    if (detector === 'services' && ['down', 'slow'].includes(kind)) return (health || []).filter((r) => r.key === subject).map((r) => [r, ages(r.t)]).map(([r, old]) => ({ t: r.t, ran: r.t, at: r.t - ROUND_MS - old, by: r.t + (mail ? ROUND_MS : ROUNDED_MS), old, bad: kind === 'slow' ? slow(r) : r.status === 'down' ? true : ['ok', 'warn'].includes(r.status) ? false : null, state: r.status }));
    if (detector !== 'path' || kind !== 'fault' || subject === 'wall') return null;
    const warned = isWarning(s), ranAt = (w, step, bad) => (step.key === 'save' && bad === false && !warned ? timeOf(step.testedAt) : w.t);
    return (walks || []).flatMap((w) => w.steps.filter((step) => step.key === subject).map((step) => { const bad = foundBy(step, warned), t = ranAt(w, step, bad); return { t: t ?? w.t, ran: w.t, at: t ?? w.t, by: Math.max(w.known, w.t) + ROUNDED_MS, bad: t === null ? null : bad, untimed: t === null, state: step.state }; }));
}

// A start that was not kept: the last good check of the same part before a check found the fault. When its answer is surely from
// after the moment T, the fault came later. Anything else shows nothing. unread: a read of its checks did not come (placeOf)
function withoutStart(s, inc, read, T) {
    const own = looksAt(inc, read, s), path = inc.detector === 'path', fine = (own || []).filter((r) => r.bad === false && (!path || r.state === 'ok') && r.t < s.from - SEC).pop();
    if (fine && fine.at - SEC > T) return { good: fine.t, during: false };
    const lost = path ? read.walks === null || read.walksLost || (read.stepTimes === false && (inc.subject === 'save' || (own || []).some((r) => r.state === 'warn'))) : read.health === null || (inc.subject === MAIL && read.mailLost);
    return { during: null, ...(own && lost ? { unread: true } : {}) };
}

// Whether a fault that was found or written down later was there at the moment T. began is the first check that failed, and the
// fault itself began at any time after the last good check before it (good, null when no row has it). So it was there when a check
// found it before T and another one after it (found), it came later when a check was fine after T, and in between nobody knows (null).
// gap: the two checks that found it, when a hole is between them, because an alarm counts them in a row over a night too.
// saved: when this sign off was saved, which proves that the database and the save worked then. took: its row shows in the same way
// that the part of this fault worked (tookPart). closed: when the same incident was closed the time before
function placeOf(s, inc, read, T, saved, took, closed = null) {
    const outage = inc.detector === 'services' && inc.kind === 'down' && inc.subject === 'database', path = inc.detector === 'path', wall = path && inc.subject === 'wall';
    // since of a wall is when its page last loaded the leaves, so that was the last good time
    let began = wall ? s.began + WALL_MS : s.began;
    // a restart and an update that was put back have the times of the server itself, and an end that was never written tells nothing
    if (s.past && !outage) return { during: s.to === null && began <= T ? null : began <= T && T < s.to };
    const own = looksAt(inc, read, s), looks = own || [], untoldOk = (r) => r.untimed;
    // until when its checks are here. asked: the ones after the hour were asked for too, and cut: they did not come up to its opening
    const mail = inc.detector === 'services' && inc.subject === MAIL, asked = path || mail, readTo = path ? read.walksTo : mail ? read.mailTo : read.to, cut = asked && s.from > readTo;
    const fine = wall ? { t: s.began, at: s.began } : looks.filter((r) => r.bad === false && r.t < began - SEC).pop();
    // a save that passed without the time of its test: when it was a good one, what failed before it was another fault
    const unsure = looks.filter((r) => untoldOk(r) && r.t < began - SEC && (!fine || r.t > fine.t)).pop();
    // An alarm only counts the checks since the start of the server, and for the mail login none right after the PC woke up. So the ones
    // before its first can have failed already (sooner): the fault had begun by then, when it was the same trouble and no hole is
    // between them (from: how far back that goes). No row says that an older check was slow. first: true when no check between the last
    // good one and began failed, was not read or is missing
    const sooner = s.past || inc.kind === 'slow' || began > readTo ? [] : looks.filter((r) => r.bad && r.t < began - SEC && (!fine || r.t > fine.t) && (!unsure || r.t > unsure.t) && (closed === null || r.t > closed));
    let from = began;
    const near = sooner.slice().reverse().filter((r) => { const yes = from - r.t <= HOLE_MS; if (yes) from = r.t; return yes; }).reverse();
    let sure = fine && fine.state === 'ok' && !unsure && began <= readTo && from - fine.ran <= HOLE_MS ? { first: true } : {};
    if (near.length) began = near[0].t;
    // one that failed before the closing in between had found the same fault already
    if (looks.some((r) => r.bad && fine && r.t > fine.t && r.t < began - SEC)) sure = {};
    // the last check of the same row that failed: the fault can have ended after it. The row of an outage has it for its newest one
    // only (null for the others), and an older one had a last failed check at most a pause before its end (engine.js gapMs). A round
    // of System Health that failed in an outage can be saved too, when the database was back by its end
    const next = looks.find((r) => r.t > began && r.bad === false), end = s.past ? s.answeredBy ?? s.to : Infinity;
    const failed = looks.filter((r) => r.bad && r.t >= began - SEC && r.t <= end + SEC && (!next || r.t < next.t)), row = failed[failed.length - 1];
    // the two checks nearest to T that found it. A row has whole seconds, rounded, so one within a second of T is neither
    // The one of the first check can have the next minute, so that one has the time of the start
    const before = failed.filter((r) => r.by + SEC < T).pop(), after = failed.find((r) => r.at - SEC > T);
    // began goes back from there to the first one without a hole between two of them: what failed before a hole can have ended in it
    if (before && !s.past) {
        let i = failed.indexOf(before);
        while (i > 0 && failed[i].t - failed[i - 1].t <= HOLE_MS) i--;
        if (i > 0 || failed[0].t - began > HOLE_MS) { began = failed[i].t; sure = {}; }
    }
    const when = (r) => (Math.abs(r.t - began) <= SEC ? began : r.t), first = looks.find((r) => r.bad && Math.abs(r.t - began) <= SEC), by = wall ? began : first ? first.by : began + ROUND_MS, good = fine ? fine.t : null, open = s.to === null || T < s.to;
    // while the checks paused nobody looked whether the outage went on
    if (s.pauses.some(([from, to]) => timeOf(from) <= T && T < timeOf(to))) return { began, good, by, during: null, paused: true };
    const works = outage || (path && ['save', 'db'].includes(inc.subject) && !isWarning(s));
    if (T < by && fine && fine.at - SEC > T) return { began, good, by, ...sure, during: false };
    // unread: the rows of its checks did not come (blind: none of them), which is not the same as no row. A save that passed says
    // nothing without the time of its test, and a warning nothing without its reason. Both come with a read of their own
    const blind = own !== null && ((path ? read.walks : read.health) === null || (path && read.stepTimes === false && (inc.subject === 'save' || looks.some((r) => r.state === 'warn'))));
    const unread = (yes) => (yes ? { unread: true } : {});
    const seen = s.answeredBy !== null ? s.to : inc.lastSeen >= began && inc.lastSeen <= s.to ? inc.lastSeen : null, last = !s.past ? (row ? when(row) : null) : seen === null ? null : Math.max(seen, row ? row.t : seen);
    if (works && saved !== null && (began > T || (open && began <= saved))) {
        // the first check that reached the database again: a round of System Health can be before the one that the record has
        const back = outage && looks.find((r) => r.bad === false && r.t > (last ?? began) && r.t < s.to);
        return { began, good, by, last, ...sure, during: false, saved: true, ...(outage ? { reached: back ? back.t : read.health && s.to <= read.to ? s.to : null } : {}) };
    }
    const early = unread(blind || (asked && began > readTo));
    if (took) return { began, good, by, ...sure, during: mail ? null : false, took: true, ...early };
    if (T < by) return { began, good, by, ...sure, during: null, ...early };
    if (!open) return { began, good, by, last, ...sure, during: s.answeredBy !== null && T < s.answeredBy && !(works && saved !== null) ? null : false };
    if (s.past) {
        const until = Math.max(seen ?? s.to - Math.max(5 * MIN, 3 * SEC * (Number(settings.read().intervalSeconds) || 0)), row ? row.at : -Infinity);
        return { began, good, by, last, ...(s.to === null || T > until ? { during: null, ...unread(blind) } : { during: true, found: [began, last] }) };
    }
    // pause: the hole that the sign off is in, and not one that came after it. looked: a check of the same part ran in the pause, whatever it found, so the page does not say that none is recorded there.
    // Without rows of its own the opening is the check after T, and the rounds of System Health show when the kiosk looked at all. A
    // wall page has one time for all of it, when it last loaded the leaves. An "ok" of the save without the time of its test can be a
    // good one. What was between the two no row says, because a fault can go and come back, so found has their times
    const rounds = own ? [] : (read.health || []).map((r) => r.t);
    const a = own ? (before ? when(before) : began) : Math.max(began, ...rounds.filter((t) => t <= T)), b = own ? after && after.t : Math.min(s.from, ...rounds.filter((t) => t > T));
    const untold = (from, to) => looks.some((r) => untoldOk(r) && r.t > from && r.t < to), all = [a, ...failed.map((r) => r.t).filter((t) => t > a && t < b), b];
    const holes = wall || !b ? [] : all.slice(1).map((t, i) => [all[i], t]).filter(([from, to]) => to - from > HOLE_MS), pause = own && holes.find(([from, to]) => from - SEC <= T && T <= to + SEC);
    // rowsFrom: when the rows that were read begin, because the check before a pause can be older than that
    const rowsFrom = read.from - playback.LEAD_MS, looked = pause && looks.some((r) => ['ok', 'warn', 'down'].includes(r.state) && r.t > pause[0] && r.t < pause[1]);
    if (b && !holes.length && !untold(a, b)) return { began, good, by, last, ...sure, during: true, ...(own ? { found: [a, b] } : {}) };
    if (blind || cut || ((path ? read.walksLost : mail && read.mailLost) && s.to > read.to) || (!own && read.health === null)) return { began, good, by, last: null, ...sure, during: null, unread: true };
    // The last check that failed is only named when every check of the fault was read, up to its end or up to now, and none is missing
    // after that one, because an older time would be a wrong one. Without a failed row it is only "not recorded" when they were read
    // from began on. No row says that a check after the opening was slow, and one that surely ran after T explains nothing
    const close = s.to ?? read.at, then = row && looks.find((r) => r.t > row.t), tail = looks.filter((r) => r.bad && r.t <= close + SEC).pop();
    const whole = inc.kind !== 'slow' && close <= readTo + SEC && (row ? row === tail && row.at - SEC <= T && (then ? then.t : close) - row.t <= HOLE_MS : began >= rowsFrom);
    return { began, good, by, ...(own && !whole ? {} : { last }), ...sure, during: null, ...(pause && !looked ? { gap: pause, ...(pause[0] < rowsFrom ? { gapFrom: rowsFrom } : {}) } : {}) };
}

// What the row of the sign off itself shows: the kiosk server that took it was there, and every email makes a login of its own. The
// row does not say when its email went out, so the page names it and no more
const tookPart = (row, inc) => inc.detector === 'services' && (inc.subject === MAIL ? row.email_state === 'sent' : inc.subject === 'kiosk' && row.server === 'kiosk');

// Whether a check had judged a fault before it closed without anybody: the last one before that was fine. A System Health fault and
// one of the disk stay open until a check has looked. The others can also close when nobody looks at their part any more
function judged(inc, read, s) {
    if (['services', 'disk'].includes(inc.detector)) return true;
    if (s.to > read.walksTo) return false;
    const own = (looksAt(inc, read, s) || []).filter((r) => r.bad !== null && r.t <= s.to + SEC).pop();
    return !!own && !own.bad && own.t > s.from;
}

// The checks after the hour, up to the last opening or closing there of a fault that can belong to the sign off by its own words:
// the visitor path and the mail login. They show when it had not begun yet, and whether a check had judged it before it closed. The
// page does not get them. walksTo, mailTo: until when they are here. walksLost, mailLost: they were asked for and did not come
const inTime = (work, waitMs) => { let timer; return Promise.race([work, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('The checks after the hour did not come')), waitMs); })]).finally(() => clearTimeout(timer)); };
async function withLaterRows(read, incidents, until, ask, waitMs) {
    const timesOf = (mine) => (incidents || []).filter(mine).flatMap((inc) => (inc.stretches || []).flatMap((s) => [s.from, s.to])).filter((t) => t > read.to && t <= until);
    const get = (times, rows, work) => (times.length && rows ? inTime(work(read.to + 1, Math.max(...times) + SEC), waitMs).catch(() => null) : null);
    const walkTimes = timesOf((inc) => inc.detector === 'path' && inc.subject !== 'wall'), mailTimes = timesOf((inc) => inc.detector === 'services' && inc.subject === MAIL);
    const [walks, mails] = await Promise.all([get(walkTimes, read.walks, (a, b) => playback.walksBetween(a, b, ask)), get(mailTimes, read.health, (a, b) => playback.healthBetween([MAIL], a, b, ask))]);
    return { ...read, walksTo: read.to, walksLost: !walks && walkTimes.length > 0, mailTo: read.to, mailLost: !mails && mailTimes.length > 0,
        ...(walks ? { walks: read.walks.concat(walks.walks), walksTo: walks.to, stepTimes: read.stepTimes && walks.stepTimes } : {}), ...(mails ? { health: read.health.concat(mails.health), mailTo: mails.to } : {}) };
}

// Adds to each fault that was found after the moment when it had begun, and whether it was going on at the moment (placeOf). The
// start is the one that the reliability figures keep for this opening, or the one on the row, which belongs to the newest opening.
// It counts when it lies before the opening and after the time the fault was open before. starts: what startsOf read
async function startsOf(incidents, moment, ask) {
    const later = (incidents || []).flatMap((inc) => (inc.stretches || []).filter((s) => s.from > moment));
    return !later.length ? new Map() : ask('SELECT event_id, UNIX_TIMESTAMP(started_at) * 1000 AS t FROM reliability_episodes WHERE event_id IN (?) AND started_at IS NOT NULL', [later.map((s) => s.id)])
        .then((rows) => new Map(rows.map((r) => [Number(r.event_id), Math.round(Number(r.t))])), () => null);
}
// How old the answers can be that the page names for a fault of the mail login, in whole minutes: the last good one, and the last one
// that failed. The round itself is no part of it
function oldest(s, inc, read) {
    const old = looksAt(inc, read, s).filter((r) => r.t === s.good || r.t === s.last).map((r) => r.old);
    return Math.ceil((Math.max(require('../health/checks').EMAIL_CACHE_MS, ...old) - ROUND_MS) / MIN) * MIN;
}

function addBegan(incidents, moment, saved, row, read, starts) {
    for (const inc of incidents) (inc.stretches || []).forEach((s, i, all) => {
        if (!s.past && s.from <= moment) return;
        const before = i ? all[i - 1].to : null, newest = i === all.length - 1 ? inc.since : null;
        s.began = s.past ? s.from : [starts && starts.get(s.id), newest].find((t) => Number.isFinite(t) && t <= s.from && (before === null || t >= before)) ?? null;
        Object.assign(s, s.began === null ? withoutStart(s, inc, read, moment) : placeOf(s, inc, read, moment, saved, tookPart(row, inc), before));
        if (inc.detector === 'services' && inc.subject === MAIL) s.old = oldest(s, inc, read);
    });
}

// asked: the end of a link to a sign off. null when it names none, moment: null when no such row is kept. at: the server's clock,
// id: the row it is about, because a feedback number can come back after the table was emptied. Only the row can fail the answer. ask and now are swapped in by the tests
async function around(asked, { ask = null, now = Date.now, limitMs = READ_MS, keep = keepDays } = {}) {
    const link = LINK.exec(asked), at = now();
    if (!link) return null;
    if (!ask) return withLimit((own) => around(asked, { ask: own, now, keep, limitMs }), limitMs);
    const row = await rowOf(link, ask);
    if (!row) return { at, moment: null };
    const moment = momentOf(row), from = moment.at - BEFORE_MS, to = Math.min(at, moment.at + AFTER_MS), until = Math.min(at, moment.at + FOUND_MS);
    const rest = Promise.all([playback.load(from, to, { journeys: async () => [], past: { ask, checks: [...CHECKS, MAIL], until } }), oldestRows(ask)]);
    // the sign offs around it that were not saved. Asked one after the other and only waited for at the end, so when they hang they take one connection and nothing else
    const others = realSaves.others({ run: ask, own: row, at: moment.at, until: moment.at + AFTER_MS, now: at });
    const [read, oldest] = await rest;
    // a list that reached its limit can have left the fault of that time out
    const found = read.capped ? null : read.incidents, told = found && toldBy(found.flatMap((inc) => inc.events || []));
    // from when on every path check is there with its reason
    const reasons = read.walks !== null && !read.walks.some((w) => w.steps.some((s) => s.key === 'save' && s.state === 'warn' && !s.summary));
    const walksFrom = reasons && Number.isFinite(oldest.walk) ? Math.max(from - playback.LEAD_MS, oldest.walk) : Infinity;
    const incidents = found && found.map((inc) => withTold(withoutChecks(inc, walksFrom), told));
    // when it was saved, only when its own answer said so: a save that was found out later says nothing about the moment
    const saved = row.outcome === 'saved' && moment.kind !== 'arrived' ? timeOf(row.committed_at) : null;
    // the starts are asked for first, so they never wait behind the checks after the hour
    const words = emailWhy.read(ask, [row]).then((found) => found.get(row.id) ?? null, () => undefined);
    const kept = startsOf(incidents, moment.at, ask), whole = { ...await withLaterRows(read, incidents, until, ask, limitMs * LATER_PART), at }, starts = await kept;
    for (const inc of incidents || []) for (const s of inc.stretches || []) {
        if (s.how === 'gone' && !judged(inc, whole, s)) s.how = 'by-itself';
        // a round of System Health can have failed after the last failed check that the record of an outage has
        if (s.answeredBy !== null) s.failedAt = Math.max(s.to, ...(looksAt(inc, read, s) || []).filter((r) => r.bad && r.t <= s.answeredBy + SEC).map((r) => r.t));
    }
    addBegan(incidents || [], moment.at, saved, row, whole, starts);
    // from when on the rows of each part must still be there. Before that they can be deleted
    const keptFrom = Object.fromEntries(Object.entries(keep()).map(([key, days]) => [key, at - days * 24 * 60 * MIN]));
    // why its email did not go out (email/mailWhy.js), in the words of the first part of the page
    const why = await words, email = why === undefined ? { unread: true } : { why, said: mailWhy.said(why) };
    return { at, id: row.id, moment, email, data: { from, to, health: read.health, walks: read.walks, stepTimes: read.stepTimes, snaps: read.snaps, incidents, oldest, keptFrom, starts: starts !== null, others: await others } };
}

module.exports = { around, momentOf };
// <Jun Kai end>
