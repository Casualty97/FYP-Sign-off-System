// Owner: Role 3, Jun Kai.
// The investigation in an incident file: which recorded conditions were there before incidents of one kind more often
// than at normal moments. It only counts ("9 of 16 incidents against 40 of 900 normal moments"), it never names a
// cause, and it says so when the history is too short to compare. No AI is used. The functions are pure and
// unit-tested in tests/unit/maintenanceEvidence.test.js.
// <Jun Kai start>
const { groupEpisodes } = require('../aiops/episodes');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SGT_MS = 8 * HOUR;
// an incident of one kind that opens within this of the end of the episode before joins that episode
const EPISODE_GAP_MS = 30 * MINUTE;
// a stored onset (the first failing check) further than this before the opening time is not used
const ONSET_MAX_MS = 60 * MINUTE;
// how far back from a moment a condition is read
const BEFORE_MS = 30 * MINUTE;
// a longer pause between two health rounds means the PC slept or the server was off
const WAKE_GAP_MS = 15 * MINUTE;
const WAKE_NEAR_MS = 10 * MINUTE;
// a normal moment is at least this far from every episode
const CLEAR_MS = 60 * MINUTE;
const MIN_EPISODES = 8;
const MIN_NORMAL = 30;
const MIN_MINUTES = 5;
// a condition counts only when incidents and normal moments differ by 20 points in the older and in the newer part
const MIN_DIFF = 0.2;
const ALPHA = 0.05;
// the newer part must have this many incidents with a known value before a difference there counts
const MIN_NEWER = 4;

// Each audit action is a setting change, an archive or clean up job, or other (it changes neither how the kiosk runs
// nor the database load). An action on no list is unknown and counts for neither; a unit test scans the backend so a
// new action cannot stay off the lists unseen.
const SETTINGS = new Set(['ACTIVATE_THEME', 'ADD_OVERLAY', 'ADMIN_IDLE_SIGNOUT_UPDATE', 'AIOPS_FIXES_OFF', 'AIOPS_FIXES_ON',
    'AIOPS_LOCAL_AI_OFF', 'AIOPS_LOCAL_AI_ON', 'AIOPS_SETTINGS_UPDATE', 'AI_SETTING_OFF', 'AI_SETTING_ON', 'BADGE_EMAIL_TEMPLATES_UPDATED',
    'AI_ALL_OFF_NOT_SAVED',
    'DEACTIVATE_ALL_THEMES', 'DELETE_OVERLAY', 'DELETE_QUESTION', 'DELETE_THEME', 'EMAIL_CONFIG_UPDATED', 'FORM_UI_UPDATED', 'HARDWARE_ALERT_LINES_UPDATE',
    'HEALTH_SETTINGS_UPDATE', 'KEEP_POLICY_CHANGE', 'PARAMETERS_RESET', 'PARAMETERS_UPDATED', 'SAVE_THEME', 'UNDO_POLICY_CHANGE',
    'UPDATE_THEME', 'VISITOR_ARCHIVE_SETTINGS',
    'ADD_QUESTION', 'EDIT_QUESTION', 'COUNTDOWN_UPDATED', 'ANALYSIS_STORAGE_UPDATED', 'PLEDGE_TOPICS_UPDATED', 'HARDWARE_SETTINGS_UPDATE',
    'ASSET_SETTINGS_UPDATE', 'SERVER_MODE_UPDATED', 'ADD_POLICY', 'EDIT_POLICY', 'DELETE_POLICY', 'SWITCH_ON_POLICY', 'SWITCH_OFF_POLICY',
    'REORDER_POLICIES', 'ENABLE_ALL_POLICIES', 'DISABLE_ALL_POLICIES', 'POLICIES_SAVED_AGAIN', 'HARDWARE_FILE_SAVED_AGAIN']);
const SETTING_PREFIX = /^(PARAMETER_|AIOPS_FIX_MODE_)/;
// started by the scheduler or by an admin's button; both make the database work hard for a while
const JOBS = new Set(['VISITOR_ARCHIVE_AUTO', 'VISITOR_ARCHIVE_RUN', 'VISITOR_ARCHIVE_EXPIRE', 'VISITOR_ARCHIVE_DELETE_PHOTOS', 'RETENTION_CLEANUP_RUN', 'DELETE_ARCHIVE_BY_DATE']);
// sign ins, views, downloads, refused or failed tries, answers to an incident, and changes to users or single records.
// Also the buttons that start, close or restart: no setting changes, and the condition "wake" sees the start itself. The
// archive update is one short statement
const OTHER = new Set(['ADD_USER', 'ADD_VIP', 'DELETE_VIP', 'EDIT_USER', 'DELETE_USER', 'RESTORE_USER', 'PERMANENT_DELETE_USER', 'DELETE_FEEDBACK',
    'DELETE_ARCHIVE_SELECTED', 'ARCHIVE_BULK_DECRYPT', 'ARCHIVE_PHOTOS_DOWNLOAD', 'EDIT_LOST_FOUND_REPORT', 'REOPEN_LOST_FOUND_REPORT', 'VISITOR_ARCHIVE_DECRYPT',
    'VISITOR_ARCHIVE_DELETE_FILE', 'VISITOR_ARCHIVE_FILE_GONE', 'VISITOR_ARCHIVE_DELETE_PHOTOS_STARTED', 'VISITOR_ARCHIVE_DOWNLOAD', 'VISITOR_ARCHIVE_UNLOCK',
    'START_KIOSK', 'CLOSE_KIOSK', 'HIBERNATE_PC', 'RESTART_SERVERS', 'EDIT_FEEDBACK', 'APPROVE_PLEDGE', 'REJECT_PLEDGE', 'HOLD_PLEDGE',
    'SEND_TEST_EMAIL', 'SEND_VISITOR_EMAIL', 'RESEND_VISITOR_EMAIL', 'RESEND_VISITOR_EMAIL_UNSURE', 'SAVE_ASSET', 'DELETE_ASSET', 'RENAME_TABLET', 'DELETE_TABLET',
    'UPDATE_ARCHIVE_STATUS']);
const OTHER_PATTERN = /^(LOGIN|LOGOUT|VIEW_|DOWNLOAD_|DATA_EXPORT_|PASSWORD_|AIOPS_INCIDENT_|AIOPS_TEST_|AIOPS_EXAMPLES_)|_(DENIED|FAILED)$/;
function auditKind(action) {
    const name = String(action || '');
    if (OTHER_PATTERN.test(name) || OTHER.has(name)) return 'other';
    if (SETTINGS.has(name) || SETTING_PREFIX.test(name)) return 'setting';
    if (JOBS.has(name)) return 'job';
    return 'unknown';
}
const isChange = (action) => auditKind(action) === 'setting';

const FACTORS = [
    { key: 'wake', text: 'The PC had just woken up or the server had just started' },
    { key: 'cpu', text: 'CPU use was high for most of the half hour before' },
    { key: 'memory', text: 'Memory use was high for most of the half hour before' },
    { key: 'database', text: 'A database check in the half hour before was slower than usual or found the database down' },
    { key: 'other', text: 'Another kind of incident was already open' },
    { key: 'admin', text: 'A setting was changed in the half hour before' },
    { key: 'job', text: 'An archive or clean up job ran in the half hour before' },
    { key: 'night', time: true, text: 'It was between midnight and 6 am' },
    { key: 'morning', time: true, text: 'It was between 6 am and noon' },
    { key: 'afternoon', time: true, text: 'It was between noon and 6 pm' },
    { key: 'evening', time: true, text: 'It was between 6 pm and midnight' }
];

const READING_DETECTORS = new Set(['spike:high', 'drift:rising', 'timeOfDay:unusual']);
// These two alarms changed in December 2026: they no longer count the first check after a wake-up. An incident that
// carries no rule number was opened by the rule before that, and is kept apart from the ones the rule in use opens.
const RULE_CHANGED = new Set(['services:slow:database', 'services:down:email']);

// High, rising and unusual for the hour read the same number, so they are one family per reading.
function familyOf(incident) {
    const detector = String((incident && incident.detector) || '');
    const kind = String((incident && incident.kind) || '');
    const raw = incident ? incident.subject : null;
    const subject = raw === null || raw === undefined || raw === '' ? '-' : String(raw);
    if (subject !== '-' && READING_DETECTORS.has(`${detector}:${kind}`)) return `reading:${subject}`;
    const key = `${detector}:${kind}:${subject}`;
    const rule = incident && incident.evidence ? Number(incident.evidence.rule) : NaN;
    return RULE_CHANGED.has(key) && !(rule >= 2) ? `${key}@1` : key;
}

// a family is not compared with the reading it alarms on
function skippedFor(family) {
    if (family === 'reading:cpu') return ['cpu'];
    if (family === 'reading:memory') return ['memory'];
    if (family.startsWith('services:slow:database') || family.startsWith('services:down:database')) return ['database'];
    return [];
}

const finite = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));

// raw rows -> sorted lists with times in ms. incidents: { id, detector, kind, subject, evidence, openedAt, closedAt };
// rounds: full health rounds { at, dbMs, dbDown }; minutes: hardware minute averages { at, cpu, memory }; audits: { at, action }.
// An incident an admin marked as a false alarm goes to falseAlarms: it is not an episode and not another open incident.
// open: the incidents that count as "another one was open", which also holds the ones from before the first round that
// were still open after it
function prepare(raw) {
    const byAt = (a, b) => a.at - b.at;
    const rounds = (raw.rounds || []).map((r) => ({ at: Number(r.at), dbMs: finite(r.dbMs) ? Number(r.dbMs) : null, dbDown: r.dbDown === true }))
        .filter((r) => Number.isFinite(r.at)).sort(byAt);
    rounds.forEach((round, i) => {
        round.gap = i === 0 ? null : round.at - rounds[i - 1].at;
        round.wake = i === 0 || round.gap > WAKE_GAP_MS;
    });
    const first = rounds.length ? rounds[0].at : Infinity;
    // A test incident is sent by hand, so it says nothing about the kiosk. An incident from before the first stored
    // health round is left out too: nothing normal was recorded around it to compare it with.
    const all = (raw.incidents || []).filter((i) => i.detector !== 'test')
        .map((i) => ({ ...i, openedAt: Number(i.openedAt), closedAt: finite(i.closedAt) ? Number(i.closedAt) : null }))
        .filter((i) => Number.isFinite(i.openedAt)).sort((a, b) => a.openedAt - b.openedAt);
    const kept = all.filter((i) => i.openedAt >= first);
    return {
        incidents: kept.filter((i) => i.verdict !== 'false-alarm'),
        open: all.filter((i) => i.verdict !== 'false-alarm' && (i.openedAt >= first || i.closedAt === null || i.closedAt > first)),
        falseAlarms: kept.filter((i) => i.verdict === 'false-alarm'),
        rounds,
        minutes: (raw.minutes || []).map((m) => ({ at: Number(m.at), cpu: finite(m.cpu) ? Number(m.cpu) : null, memory: finite(m.memory) ? Number(m.memory) : null }))
            .filter((m) => Number.isFinite(m.at)).sort(byAt),
        audits: (raw.audits || []).map((a) => ({ at: Number(a.at), action: String(a.action), kind: auditKind(a.action) }))
            .filter((a) => Number.isFinite(a.at) && (a.kind === 'setting' || a.kind === 'job')).sort(byAt)
    };
}

// The stored onset of an incident: the first failing check its detector saw (evidence.since). A detector waits for
// two failing checks in a row, so the opening time is about 5 to 10 minutes after it. Only an onset before the
// opening and at most ONSET_MAX_MS before it is used; otherwise the opening time is the start.
function onsetOf(incident) {
    const opened = Number(incident.openedAt);
    const since = incident.evidence && typeof incident.evidence.since === 'string' ? Date.parse(incident.evidence.since) : NaN;
    return Number.isFinite(since) && since <= opened && opened - since <= ONSET_MAX_MS ? since : opened;
}

// The episodes here are grouped episodes, made only for these statistics: incidents of one kind that follow each
// other closely count as one stretch of trouble, so a check that keeps failing and recovering is not counted ten times
// against the same normal moments. They are not the actual episodes (aiops/episodes.js actualEpisodes, the stretches
// an incident was really open), and they group whole incident rows, from the first onset to the last closing. An
// incident starts a new group only when it starts more than EPISODE_GAP_MS after the end of the group before (the
// latest closing or opening in it), so a second alarm that opens while the first one is still open joins it; an
// incident that is still open blocks everything after it. at is the onset of the first incident (fromOnset when that
// came from a stored onset, not the opening time).
function episodesOf(incidents, family) {
    const items = incidents.filter((incident) => familyOf(incident) === family).map((incident) => ({
        start: onsetOf(incident), end: incident.closedAt === null ? null : Math.max(incident.openedAt, incident.closedAt), id: incident.id, openedAt: incident.openedAt
    }));
    return groupEpisodes(items, EPISODE_GAP_MS).map((group) => ({
        at: group.start, until: group.end, fromOnset: group.start < group.items[0].openedAt, ids: group.items.map((item) => item.id)
    }));
}

// the items of a list sorted by .at with from <= at <= to
function between(list, from, to) {
    let lo = 0;
    let hi = list.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (list[mid].at < from) lo = mid + 1; else hi = mid;
    }
    let end = lo;
    while (end < list.length && list[end].at <= to) end++;
    return list.slice(lo, end);
}

// health rounds more than an hour before the start and more than an hour after the end of every episode.
// The blocked hours are joined first and the sorted rounds walked once, so a long history does not cost rounds x episodes.
function normalMoments(rounds, episodes) {
    const blocked = [];
    for (const [from, to] of episodes.map((e) => [e.at - CLEAR_MS, e.until + CLEAR_MS]).sort((a, b) => a[0] - b[0])) {
        const last = blocked[blocked.length - 1];
        if (last && from <= last[1]) last[1] = Math.max(last[1], to); else blocked.push([from, to]);
    }
    let b = 0;
    return rounds.filter((round) => {
        while (b < blocked.length && blocked[b][1] < round.at) b++;
        return b === blocked.length || round.at < blocked[b][0];
    });
}

// The times when an incident of another family was open, joined into separate stretches and kept per history read.
// An incident is open after it opened and before it closed (never closed: open from then on).
const otherOpen = new WeakMap();
function otherOpenFor(incidents, family) {
    if (!otherOpen.has(incidents)) otherOpen.set(incidents, new Map());
    const kept = otherOpen.get(incidents);
    if (!kept.has(family)) {
        const spans = [];
        for (const i of incidents.slice().sort((a, b) => a.openedAt - b.openedAt)) {
            const until = i.closedAt === null ? Infinity : i.closedAt;
            if (familyOf(i) === family || until <= i.openedAt) continue;
            const last = spans[spans.length - 1];
            if (last && i.openedAt < last[1]) last[1] = Math.max(last[1], until); else spans.push([i.openedAt, until]);
        }
        kept.set(family, spans);
    }
    return kept.get(family);
}
function otherOpenAt(ms, incidents, family) {
    const spans = otherOpenFor(incidents, family);
    let lo = 0;
    let hi = spans.length;
    while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (spans[mid][0] < ms) lo = mid + 1; else hi = mid;
    }
    return lo > 0 && ms < spans[lo - 1][1];
}

function percentile90(values) {
    if (!values.length) return null;
    // a typed array sorts numbers in order without a compare function, several times faster on a long history
    const sorted = Float64Array.from(values).sort();
    return sorted[Math.ceil(0.9 * sorted.length) - 1];
}

// "high" and "slower than usual" mean above the 90th percentile of what was recorded before beforeMs
function limitsOf(data, beforeMs) {
    const minutes = data.minutes.filter((m) => m.at < beforeMs);
    return {
        cpu: percentile90(minutes.map((m) => m.cpu).filter((v) => v !== null)),
        memory: percentile90(minutes.map((m) => m.memory).filter((v) => v !== null)),
        database: percentile90(data.rounds.filter((r) => r.at < beforeMs && r.dbMs !== null).map((r) => r.dbMs))
    };
}

// The value that decides "more than half of the minutes were above the limit": with n readings, at least half are
// above a limit exactly when the ceil(n / 2)-th highest reading is. null when too few minutes were recorded.
function halfHighest(minutes, part) {
    const read = minutes.map((m) => m[part]).filter((v) => v !== null);
    if (read.length < MIN_MINUTES) return null;
    return read.sort((a, b) => b - a)[Math.ceil(read.length / 2) - 1];
}

// What was recorded around one moment does not depend on the family or the limits, so it is worked out once per moment
// and history read and reused by the control's copies, which ask about the same health rounds again and again.
const recorded = new WeakMap();
function recordedAt(ms, data) {
    let kept = recorded.get(data.rounds);
    if (!kept || kept.minutes !== data.minutes || kept.audits !== data.audits) {
        kept = { minutes: data.minutes, audits: data.audits, at: new Map() };
        recorded.set(data.rounds, kept);
    }
    if (kept.at.has(ms)) return kept.at.get(ms);
    const near = between(data.rounds, ms - WAKE_NEAR_MS, ms);
    const minutes = between(data.minutes, ms - BEFORE_MS, ms - 1);
    const rounds = between(data.rounds, ms - BEFORE_MS, ms - 1);
    const earlier = rounds.map((round) => round.dbMs).filter((v) => v !== null);
    const audits = between(data.audits, ms - BEFORE_MS, ms);
    const found = {
        wake: near.length === 0 ? null : near.some((round) => round.wake),
        cpu: halfHighest(minutes, 'cpu'),
        memory: halfHighest(minutes, 'memory'),
        down: rounds.some((round) => round.dbDown),
        slowest: earlier.length === 0 ? null : Math.max(...earlier),
        admin: audits.some((a) => a.kind === 'setting'),
        job: audits.some((a) => a.kind === 'job')
    };
    kept.at.set(ms, found);
    return found;
}

// every condition at one moment: true, false, or null when nothing was recorded to tell
function conditionsAt(ms, family, data, limits) {
    const out = {};
    const found = recordedAt(ms, data);
    out.wake = found.wake;
    for (const part of ['cpu', 'memory']) out[part] = limits[part] === null || found[part] === null ? null : found[part] > limits[part];
    // a database found down counts as yes with or without a usual answer time
    if (found.down) out.database = true;
    else out.database = limits.database === null || found.slowest === null ? null : found.slowest > limits.database;
    out.other = otherOpenAt(ms, data.open, family);
    out.admin = found.admin;
    out.job = found.job;
    const hour = Math.floor(((((ms + SGT_MS) % DAY) + DAY) % DAY) / HOUR);
    out.night = hour < 6;
    out.morning = hour >= 6 && hour < 12;
    out.afternoon = hour >= 12 && hour < 18;
    out.evening = hour >= 18;
    for (const key of skippedFor(family)) delete out[key];
    return out;
}

const logFactorials = [0];
function logFactorial(n) {
    for (let i = logFactorials.length; i <= n; i++) logFactorials.push(logFactorials[i - 1] + Math.log(i));
    return logFactorials[n];
}

// Fisher's exact test, two sided, for the table [[a, b], [c, d]]: how likely a split at least this uneven is by chance
function fisher(a, b, c, d) {
    const n = a + b + c + d;
    if (n === 0) return 1;
    const row = a + b;
    const col = a + c;
    const fixed = logFactorial(row) + logFactorial(n - row) + logFactorial(col) + logFactorial(n - col) - logFactorial(n);
    const logP = (x) => fixed - logFactorial(x) - logFactorial(row - x) - logFactorial(col - x) - logFactorial(n - row - col + x);
    const observed = logP(a);
    let sum = 0;
    for (let x = Math.max(0, row + col - n); x <= Math.min(row, col); x++) {
        const p = logP(x);
        if (p <= observed + 1e-7) sum += Math.exp(p);
    }
    return Math.min(1, sum);
}

function countOf(rows, key) {
    const out = { yes: 0, no: 0, unknown: 0 };
    for (const row of rows) {
        if (row.is[key] === true) out.yes++; else if (row.is[key] === false) out.no++; else out.unknown++;
    }
    return out;
}
const rateOf = (count) => (count.yes + count.no > 0 ? count.yes / (count.yes + count.no) : null);
const sumOf = (a, b) => ({ yes: a.yes + b.yes, no: a.no + b.no, unknown: a.unknown + b.unknown });

const TIMES = FACTORS.filter((f) => f.time).map((f) => f.key);

// Incidents and conditions can both follow the time of day without one having to do with the other. So a condition
// that passed is counted again inside each 6 hour part of the day. It stays a finding when every part with enough
// history still shows the difference, and also when no part has enough history to tell (the report says which).
function timeGuard(key, more, incidentRows, normalRows) {
    const bins = TIMES.map((time) => {
        const incidents = countOf(incidentRows.filter((row) => row.is[time]), key);
        const normal = countOf(normalRows.filter((row) => row.is[time]), key);
        const usable = incidents.yes + incidents.no >= MIN_EPISODES && normal.yes + normal.no >= MIN_NORMAL;
        const gap = usable ? rateOf(incidents) - rateOf(normal) : null;
        return { key: time, incidents, normal, usable, holds: usable ? (more ? gap : -gap) >= MIN_DIFF - 1e-9 : null };
    });
    const usable = bins.filter((bin) => bin.usable);
    return { bins, result: usable.length === 0 ? 'not-checked' : usable.every((bin) => bin.holds) ? 'holds' : 'follows-time' };
}

// One family against its own normal moments. The older two thirds of the episodes set what "high" means; a condition
// passes only when the newer third shows the same difference and the whole table is unlikely by chance.
// options.episodes replaces the family's real episodes (the control with random moments uses it).
function investigate(family, data, options = {}) {
    const episodes = options.episodes || episodesOf(data.incidents, family);
    const normal = normalMoments(data.rounds, episodes);
    const span = data.rounds.length ? { from: data.rounds[0].at, to: data.rounds[data.rounds.length - 1].at } : { from: null, to: null };
    // marked as a false alarm by an admin, so not an episode
    const leftOut = (data.falseAlarms || []).filter((i) => familyOf(i) === family).length;
    // episodes: grouped episodes (see episodesOf); incidents: the incident rows in them; groupMinutes: the gap that joins them
    const base = { family, episodes: episodes.length, incidents: episodes.reduce((n, e) => n + e.ids.length, 0), groupMinutes: EPISODE_GAP_MS / MINUTE, leftOut, normal: normal.length, need: { episodes: MIN_EPISODES, normal: MIN_NORMAL }, ...span };
    if (episodes.length < MIN_EPISODES || normal.length < MIN_NORMAL) return { ...base, state: 'not-enough-history', splitAt: null, limits: null, factors: [] };
    const splitAt = episodes[Math.ceil((episodes.length * 2) / 3)].at;
    const limits = limitsOf(data, splitAt);
    const rowsOf = (moments) => moments.map((m) => ({ at: m.at, is: conditionsAt(m.at, family, data, limits) }));
    const incidentRows = rowsOf(episodes);
    const normalRows = rowsOf(normal);
    const part = (rows, older) => rows.filter((row) => (row.at < splitAt) === older);
    const rows = { olderIncidents: part(incidentRows, true), olderNormal: part(normalRows, true), newerIncidents: part(incidentRows, false), newerNormal: part(normalRows, false) };
    const skipped = skippedFor(family);
    const factors = FACTORS.filter((f) => !skipped.includes(f.key)).map((f) => {
        const older = { incidents: countOf(rows.olderIncidents, f.key), normal: countOf(rows.olderNormal, f.key) };
        const newer = { incidents: countOf(rows.newerIncidents, f.key), normal: countOf(rows.newerNormal, f.key) };
        const all = { incidents: sumOf(older.incidents, newer.incidents), normal: sumOf(older.normal, newer.normal) };
        const tested = [older.incidents, older.normal, newer.incidents, newer.normal].every((c) => c.yes + c.no > 0);
        const gapOlder = tested ? rateOf(older.incidents) - rateOf(older.normal) : null;
        const gapNewer = tested ? rateOf(newer.incidents) - rateOf(newer.normal) : null;
        const held = tested && Math.sign(gapOlder) === Math.sign(gapNewer) && Math.abs(gapOlder) >= MIN_DIFF - 1e-9 && Math.abs(gapNewer) >= MIN_DIFF - 1e-9;
        const newerEnough = newer.incidents.yes + newer.incidents.no >= MIN_NEWER && newer.normal.yes + newer.normal.no >= MIN_NORMAL;
        const split = tested && Math.abs(gapOlder) >= MIN_DIFF - 1e-9 && Math.abs(gapNewer) >= MIN_DIFF - 1e-9 && Math.sign(gapOlder) !== Math.sign(gapNewer);
        return {
            key: f.key, text: f.text, time: f.time === true, older, newer, all, tested, held, newerEnough, split, gapOlder,
            more: tested ? rateOf(all.incidents) > rateOf(all.normal) : null,
            p: tested ? fisher(all.incidents.yes, all.incidents.no, all.normal.yes, all.normal.no) : null
        };
    });
    const tests = factors.filter((f) => f.tested).length;
    for (const f of factors) {
        f.pass = f.held && f.p < ALPHA / tests;
        f.guard = f.pass && !f.time ? timeGuard(f.key, f.more, incidentRows, normalRows) : null;
        // a time of day is context and gets no grade; only a "sufficient" condition is a finding
        Object.assign(f, f.time ? { grade: null, gradeWhy: null } : gradeOf(f, tests));
        f.finding = f.grade === 'sufficient';
        delete f.gapOlder;
    }
    factors.sort((a, b) => Number(b.finding) - Number(a.finding) || Number(b.pass) - Number(a.pass) || (a.p === null ? 2 : a.p) - (b.p === null ? 2 : b.p));
    return { ...base, state: stateOf(factors), splitAt, limits, tests, factors };
}

// One grade per condition (not for a time of day). Only "sufficient" may be offered as a possible cause.
// insufficient: too few counts to tell. preliminary: it looks like a pattern but one check is still missing.
// conflicting: the two parts of the history disagree, or it only follows the time of day. no-relationship: checked, no pattern.
function gradeOf(f, tests) {
    if (!f.tested) return { grade: 'insufficient', gradeWhy: 'not-tested' };
    if (!f.newerEnough) {
        const olderStrong = Math.abs(f.gapOlder) >= MIN_DIFF - 1e-9 && f.p < ALPHA / tests;
        return { grade: olderStrong ? 'preliminary' : 'insufficient', gradeWhy: 'newer-small' };
    }
    if (f.split) return { grade: 'conflicting', gradeWhy: 'parts' };
    if (!f.pass) return { grade: 'no-relationship', gradeWhy: null };
    if (f.guard.result === 'follows-time') return { grade: 'conflicting', gradeWhy: 'time' };
    if (f.guard.result === 'not-checked') return { grade: 'preliminary', gradeWhy: 'time-not-checked' };
    return { grade: 'sufficient', gradeWhy: null };
}

const stateOf = (factors) => (factors.some((f) => f.finding) ? 'findings' : 'no-cause-found');

// What was measured at one moment, so the report shows the reading behind each yes or no. It never changes a count.
// The engine can open an incident a second or two before the health round of the same wake-up is stored; that round
// is shown as "stored just after", while the count keeps its frozen answer (not recorded).
function detailsAt(ms, family, data, limits) {
    const out = {};
    const near = between(data.rounds, ms - WAKE_NEAR_MS, ms);
    const wake = near.filter((round) => round.wake).pop();
    if (wake) out.wake = { at: wake.at, pause: wake.gap, after: false };
    else if (!near.length) {
        const next = between(data.rounds, ms + 1, ms + WAKE_NEAR_MS)[0];
        if (next && next.wake) out.wake = { at: next.at, pause: next.gap, after: true };
    }
    const skipped = skippedFor(family);
    const minutes = between(data.minutes, ms - BEFORE_MS, ms - 1);
    for (const part of ['cpu', 'memory']) {
        if (skipped.includes(part) || !limits || limits[part] === null) continue;
        const read = minutes.map((m) => m[part]).filter((v) => v !== null);
        out[part] = { minutes: read.length, above: read.filter((v) => v > limits[part]).length, limit: limits[part], highest: read.length ? Math.max(...read) : null };
    }
    const rounds = between(data.rounds, ms - BEFORE_MS, ms - 1);
    const down = rounds.filter((round) => round.dbDown).length;
    const limit = limits && limits.database !== null && limits.database !== undefined ? limits.database : null;
    if (!skipped.includes('database') && (limit !== null || down > 0)) {
        const earlier = rounds.filter((round) => round.dbMs !== null);
        const slowest = earlier.reduce((best, round) => (!best || round.dbMs > best.dbMs ? round : best), null);
        out.database = { checks: earlier.length, down, limit, slowest: slowest ? { at: slowest.at, ms: slowest.dbMs } : null };
    }
    out.other = data.open.filter((i) => i.openedAt < ms && (i.closedAt === null || i.closedAt > ms) && familyOf(i) !== family)
        .slice(0, 5).map((i) => ({ id: i.id, title: i.title || null, openedAt: i.openedAt }));
    const audits = between(data.audits, ms - BEFORE_MS, ms);
    for (const [key, kind] of [['admin', 'setting'], ['job', 'job']]) {
        out[key] = audits.filter((a) => a.kind === kind).slice(-5).map((a) => ({ at: a.at, action: a.action }));
    }
    return out;
}

// A control that failed, or could not be made, leaves no condition trusted enough to be a finding: each one that was
// "sufficient" becomes "preliminary" and says why
function demoted(factors, control) {
    if (control && control.trusted === true) return factors;
    const why = control && control.trusted === false ? 'control' : 'control-not-made';
    return factors.map((f) => (f.finding ? { ...f, grade: 'preliminary', gradeWhy: why, finding: false } : f));
}

// The investigation of one incident: its family's result, and for each condition whether it was there at this incident.
// A condition that passed and was there supports the finding; one that passed and was missing here speaks against it.
function reportFor(incident, data) {
    const family = familyOf(incident);
    const found = investigate(family, data);
    const episode = episodesOf(data.incidents, family).find((e) => e.ids.includes(incident.id));
    const at = episode ? episode.at : onsetOf(incident);
    // inRun: an earlier incident of the same episode started it; fromOnset: at is a stored onset, not an opening time
    const inRun = Boolean(episode) && episode.ids[0] !== incident.id;
    const fromOnset = episode ? episode.fromOnset : at < Number(incident.openedAt);
    // an incident from before the first stored health round is not in the counts (prepare leaves it out), and neither
    // is one an admin marked as a false alarm
    const inHistory = Boolean(episode);
    const falseAlarm = incident.verdict === 'false-alarm' || (data.falseAlarms || []).some((i) => i.id === incident.id);
    const details = detailsAt(at, family, data, found.limits);
    if (found.state === 'not-enough-history') return { ...found, at, inRun, fromOnset, inHistory, falseAlarm, details, control: null, supporting: [], against: [], notRecorded: [] };
    const here = conditionsAt(at, family, data, found.limits);
    const control = controlFor(family, data);
    const factors = demoted(found.factors.map((f) => ({ ...f, here: here[f.key] === undefined ? null : here[f.key] })), control);
    const passed = factors.filter((f) => f.finding);
    return {
        ...found, state: stateOf(factors), at, inRun, fromOnset, inHistory, falseAlarm, details, factors, control,
        supporting: passed.filter((f) => f.here !== null && f.here === f.more).map((f) => f.key),
        against: passed.filter((f) => f.here !== null && f.here !== f.more).map((f) => f.key),
        notRecorded: passed.filter((f) => f.here === null).map((f) => f.key)
    };
}

// a small seeded generator, so the control gives the same answer every run
function seeded(seed) {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6D2B79F5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// the 6 hour part of the day of a moment in Singapore time: 0 night, 1 morning, 2 afternoon, 3 evening (as conditionsAt)
const partOfDay = (ms) => Math.floor(((((ms + SGT_MS) % DAY) + DAY) % DAY) / (6 * HOUR));

// One copy of the history for the control: every real episode moves to a random health round in the same part of the
// day, and no two picks are within EPISODE_GAP_MS of each other, so a round is never used twice and the copy keeps the
// real mix of times of day. null when a part of the day has no free round left, so that copy is not counted.
const PICK_TRIES = 50;
function drawEpisodes(real, byPart, random) {
    const picked = [];
    for (const episode of real) {
        const pool = byPart[partOfDay(episode.at)];
        let at = null;
        for (let tries = 0; tries < PICK_TRIES && at === null && pool.length; tries++) {
            const candidate = pool[Math.floor(random() * pool.length)].at;
            if (picked.every((p) => Math.abs(p - candidate) > EPISODE_GAP_MS)) at = candidate;
        }
        if (at === null) return null;
        picked.push(at);
    }
    return picked.sort((a, b) => a - b).map((at) => ({ at, until: at, ids: [] }));
}

// The control that can fail: the same counting with every episode moved to a random recorded health round at the same
// time of day. Random moments have no cause, so a condition that still passes often means the counting cannot be
// trusted. ran counts the copies that could be drawn and still had enough normal moments to be counted; trusted is null
// when none had. The steps yield after every copy, so controlReady can let the server answer other requests between them.
const CONTROL_REPEATS = 100;
const CONTROL_SEED = 1;
function* controlSteps(family, data, options = {}) {
    const repeats = options.repeats || CONTROL_REPEATS;
    const random = seeded(options.seed === undefined ? CONTROL_SEED : options.seed);
    const real = episodesOf(data.incidents, family);
    const byPart = [[], [], [], []];
    for (const round of data.rounds) byPart[partOfDay(round.at)].push(round);
    const passes = {};
    let runsWithAPass = 0;
    let ran = 0;
    for (let i = 0; i < repeats; i++) {
        if (i > 0) yield;
        const episodes = drawEpisodes(real, byPart, random);
        if (!episodes) continue;
        const result = investigate(family, data, { episodes });
        if (result.state === 'not-enough-history') continue;
        ran++;
        // the copies keep the real times of day on purpose, so a time of day always "passes" in them and says nothing;
        // it is never a finding either, so only the other conditions are counted
        const passed = result.factors.filter((f) => f.pass && !f.time);
        if (passed.length) runsWithAPass++;
        for (const f of passed) passes[f.key] = (passes[f.key] || 0) + 1;
    }
    return { repeats, ran, runsWithAPass, passes, trusted: ran === 0 ? null : runsWithAPass <= ran * ALPHA };
}
function control(family, data, options = {}) {
    const steps = controlSteps(family, data, options);
    let step = steps.next();
    while (!step.done) step = steps.next();
    return step.value;
}

// the control in a report: run once per family for one read of the history (the read is kept for 10 minutes)
const controls = new WeakMap();
const keptFor = (data) => {
    if (!controls.has(data)) controls.set(data, new Map());
    return controls.get(data);
};
const shown = ({ repeats, ran, runsWithAPass, trusted }) => ({ repeats, seed: CONTROL_SEED, ran, runsWithAPass, trusted });
function controlFor(family, data) {
    const kept = keptFor(data);
    if (!kept.has(family)) kept.set(family, shown(control(family, data, { repeats: CONTROL_REPEATS, seed: CONTROL_SEED })));
    return kept.get(family);
}

// The same control for the incident file, run in steps that give the server back between copies, so other requests
// are answered while it counts. Two files of the same family opened at once share one run. reportFor then finds the
// result kept and does not count again. A family without enough episodes for a control is not run here.
const running = new WeakMap();
async function controlReady(family, data) {
    const kept = keptFor(data);
    if (kept.has(family)) return kept.get(family);
    if (episodesOf(data.incidents, family).length < MIN_EPISODES) return null;
    if (!running.has(data)) running.set(data, new Map());
    const pending = running.get(data);
    if (!pending.has(family)) {
        pending.set(family, (async () => {
            const steps = controlSteps(family, data, { repeats: CONTROL_REPEATS, seed: CONTROL_SEED });
            let step = steps.next();
            while (!step.done) {
                await new Promise((resolve) => setImmediate(resolve));
                step = steps.next();
            }
            kept.set(family, shown(step.value));
            return kept.get(family);
        })().finally(() => pending.delete(family)));
    }
    return pending.get(family);
}

module.exports = {
    auditKind, CONTROL_REPEATS, CONTROL_SEED,
    familyOf, isChange, prepare, episodesOf, normalMoments, limitsOf, conditionsAt, detailsAt, fisher, investigate, reportFor, control, controlReady, drawEpisodes, partOfDay,
    timeGuard, gradeOf, demoted, onsetOf, FACTORS, MIN_EPISODES, MIN_NORMAL, MIN_NEWER, EPISODE_GAP_MS, ONSET_MAX_MS, BEFORE_MS, CLEAR_MS
};
// <Jun Kai end>
