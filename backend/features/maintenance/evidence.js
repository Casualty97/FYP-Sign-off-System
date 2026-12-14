// Owner: Role 3, Jun Kai.
// The investigation in an incident file: which recorded conditions were there before incidents of one kind more often
// than at normal moments. It only counts ("9 of 16 incidents against 40 of 900 normal moments"), it never names a
// cause, and it says so when the history is too short to compare. No AI is used. The functions are pure and
// unit-tested in tests/unit/maintenanceEvidence.test.js.
// <Jun Kai start>
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SGT_MS = 8 * HOUR;
// incidents of one kind that open within this of the one before are one episode
const EPISODE_GAP_MS = 30 * MINUTE;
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

// sign ins, views, downloads and refused tries change nothing; test tools and answers to an incident are not settings
const NOT_A_CHANGE = /^(LOGIN|LOGOUT|VIEW_|DOWNLOAD_|DATA_EXPORT_|PASSWORD_|AIOPS_INCIDENT_|AIOPS_TEST_|AIOPS_EXAMPLES_)|_(DENIED|FAILED)$/;
const isChange = (action) => !NOT_A_CHANGE.test(String(action || ''));

const FACTORS = [
    { key: 'wake', text: 'The PC had just woken up or the server had just started' },
    { key: 'cpu', text: 'CPU use was high for most of the half hour before' },
    { key: 'memory', text: 'Memory use was high for most of the half hour before' },
    { key: 'database', text: 'A database check in the half hour before was slower than usual' },
    { key: 'other', text: 'Another kind of incident was already open' },
    { key: 'admin', text: 'An admin changed a setting in the half hour before' },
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
    if (family.startsWith('services:slow:database')) return ['database'];
    return [];
}

const finite = (v) => v !== null && v !== undefined && Number.isFinite(Number(v));

// raw rows -> sorted lists with times in ms. incidents: { id, detector, kind, subject, evidence, openedAt, closedAt };
// rounds: full health rounds { at, dbMs }; minutes: hardware minute averages { at, cpu, memory }; audits: { at, action }
function prepare(raw) {
    const byAt = (a, b) => a.at - b.at;
    const rounds = (raw.rounds || []).map((r) => ({ at: Number(r.at), dbMs: finite(r.dbMs) ? Number(r.dbMs) : null }))
        .filter((r) => Number.isFinite(r.at)).sort(byAt);
    rounds.forEach((round, i) => {
        round.gap = i === 0 ? null : round.at - rounds[i - 1].at;
        round.wake = i === 0 || round.gap > WAKE_GAP_MS;
    });
    const first = rounds.length ? rounds[0].at : Infinity;
    return {
        // A test incident is sent by hand, so it says nothing about the kiosk. An incident from before the first stored
        // health round is left out too: nothing normal was recorded around it to compare it with.
        incidents: (raw.incidents || []).filter((i) => i.detector !== 'test')
            .map((i) => ({ ...i, openedAt: Number(i.openedAt), closedAt: finite(i.closedAt) ? Number(i.closedAt) : null }))
            .filter((i) => Number.isFinite(i.openedAt) && i.openedAt >= first).sort((a, b) => a.openedAt - b.openedAt),
        rounds,
        minutes: (raw.minutes || []).map((m) => ({ at: Number(m.at), cpu: finite(m.cpu) ? Number(m.cpu) : null, memory: finite(m.memory) ? Number(m.memory) : null }))
            .filter((m) => Number.isFinite(m.at)).sort(byAt),
        audits: (raw.audits || []).filter((a) => isChange(a.action)).map((a) => ({ at: Number(a.at), action: String(a.action) })).filter((a) => Number.isFinite(a.at)).sort(byAt)
    };
}

function episodesOf(incidents, family) {
    const out = [];
    let last = -Infinity;
    for (const incident of incidents) {
        if (familyOf(incident) !== family) continue;
        if (incident.openedAt - last > EPISODE_GAP_MS) out.push({ at: incident.openedAt, until: incident.openedAt, ids: [] });
        const episode = out[out.length - 1];
        episode.ids.push(incident.id);
        // an incident that is still open blocks everything after it
        episode.until = Math.max(episode.until, incident.closedAt === null ? Infinity : incident.closedAt);
        last = incident.openedAt;
    }
    return out;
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

// health rounds more than an hour before the start and more than an hour after the end of every episode
function normalMoments(rounds, episodes) {
    return rounds.filter((round) => episodes.every((e) => round.at < e.at - CLEAR_MS || round.at > e.until + CLEAR_MS));
}

function percentile90(values) {
    if (!values.length) return null;
    const sorted = values.slice().sort((a, b) => a - b);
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

// every condition at one moment: true, false, or null when nothing was recorded to tell
function conditionsAt(ms, family, data, limits) {
    const out = {};
    const near = between(data.rounds, ms - WAKE_NEAR_MS, ms);
    out.wake = near.length === 0 ? null : near.some((round) => round.wake);
    const minutes = between(data.minutes, ms - BEFORE_MS, ms - 1);
    for (const part of ['cpu', 'memory']) {
        const read = minutes.map((m) => m[part]).filter((v) => v !== null);
        out[part] = limits[part] === null || read.length < MIN_MINUTES ? null : read.filter((v) => v > limits[part]).length * 2 >= read.length;
    }
    const earlier = between(data.rounds, ms - BEFORE_MS, ms - 1).map((round) => round.dbMs).filter((v) => v !== null);
    out.database = limits.database === null || earlier.length === 0 ? null : earlier.some((v) => v > limits.database);
    out.other = data.incidents.some((i) => i.openedAt < ms && (i.closedAt === null || i.closedAt > ms) && familyOf(i) !== family);
    out.admin = between(data.audits, ms - BEFORE_MS, ms).length > 0;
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
    const base = { family, episodes: episodes.length, normal: normal.length, need: { episodes: MIN_EPISODES, normal: MIN_NORMAL }, ...span };
    if (episodes.length < MIN_EPISODES || normal.length < MIN_NORMAL) return { ...base, state: 'not-enough-history', splitAt: null, limits: null, factors: [] };
    const splitAt = episodes[Math.ceil((episodes.length * 2) / 3)].at;
    const limits = limitsOf(data, splitAt);
    const rowsOf = (moments) => moments.map((m) => ({ at: m.at, is: conditionsAt(m.at, family, data, limits) }));
    const incidentRows = rowsOf(episodes);
    const normalRows = rowsOf(normal);
    const part = (rows, older) => rows.filter((row) => (row.at < splitAt) === older);
    const skipped = skippedFor(family);
    const factors = FACTORS.filter((f) => !skipped.includes(f.key)).map((f) => {
        const older = { incidents: countOf(part(incidentRows, true), f.key), normal: countOf(part(normalRows, true), f.key) };
        const newer = { incidents: countOf(part(incidentRows, false), f.key), normal: countOf(part(normalRows, false), f.key) };
        const all = { incidents: sumOf(older.incidents, newer.incidents), normal: sumOf(older.normal, newer.normal) };
        const tested = [older.incidents, older.normal, newer.incidents, newer.normal].every((c) => c.yes + c.no > 0);
        const gapOlder = tested ? rateOf(older.incidents) - rateOf(older.normal) : null;
        const gapNewer = tested ? rateOf(newer.incidents) - rateOf(newer.normal) : null;
        const held = tested && Math.sign(gapOlder) === Math.sign(gapNewer) && Math.abs(gapOlder) >= MIN_DIFF - 1e-9 && Math.abs(gapNewer) >= MIN_DIFF - 1e-9;
        return {
            key: f.key, text: f.text, time: f.time === true, older, newer, all, tested, held,
            more: tested ? rateOf(all.incidents) > rateOf(all.normal) : null,
            p: tested ? fisher(all.incidents.yes, all.incidents.no, all.normal.yes, all.normal.no) : null
        };
    });
    const tests = factors.filter((f) => f.tested).length;
    for (const f of factors) {
        f.pass = f.held && f.p < ALPHA / tests;
        f.guard = f.pass && !f.time ? timeGuard(f.key, f.more, incidentRows, normalRows) : null;
        // a time of day is context, and a condition that only follows the time of day explains nothing
        f.finding = f.pass && !f.time && f.guard.result !== 'follows-time';
    }
    factors.sort((a, b) => Number(b.finding) - Number(a.finding) || Number(b.pass) - Number(a.pass) || (a.p === null ? 2 : a.p) - (b.p === null ? 2 : b.p));
    return { ...base, state: factors.some((f) => f.finding) ? 'findings' : 'no-cause-found', splitAt, limits, tests, factors };
}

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
    if (!skipped.includes('database') && limits && limits.database !== null) {
        const earlier = between(data.rounds, ms - BEFORE_MS, ms - 1).filter((round) => round.dbMs !== null);
        const slowest = earlier.reduce((best, round) => (!best || round.dbMs > best.dbMs ? round : best), null);
        out.database = { checks: earlier.length, limit: limits.database, slowest: slowest ? { at: slowest.at, ms: slowest.dbMs } : null };
    }
    out.other = data.incidents.filter((i) => i.openedAt < ms && (i.closedAt === null || i.closedAt > ms) && familyOf(i) !== family)
        .slice(0, 5).map((i) => ({ id: i.id, title: i.title || null, openedAt: i.openedAt }));
    out.admin = between(data.audits, ms - BEFORE_MS, ms).slice(-5).map((a) => ({ at: a.at, action: a.action }));
    return out;
}

// The investigation of one incident: its family's result, and for each condition whether it was there at this incident.
// A condition that passed and was there supports the finding; one that passed and was missing here speaks against it.
function reportFor(incident, data) {
    const family = familyOf(incident);
    const found = investigate(family, data);
    const episode = episodesOf(data.incidents, family).find((e) => e.ids.includes(incident.id));
    const at = episode ? episode.at : Number(incident.openedAt);
    // an incident from before the first stored health round is not in the counts (prepare leaves it out)
    const inHistory = Boolean(episode);
    const details = detailsAt(at, family, data, found.limits);
    if (found.state === 'not-enough-history') return { ...found, at, inHistory, details, supporting: [], against: [], notRecorded: [] };
    const here = conditionsAt(at, family, data, found.limits);
    const factors = found.factors.map((f) => ({ ...f, here: here[f.key] === undefined ? null : here[f.key] }));
    const passed = factors.filter((f) => f.finding);
    return {
        ...found, at, inHistory, details, factors,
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

// The control that can fail: the same counting with every episode moved to a random recorded health round. Random
// moments have no cause, so a condition that still passes often means the counting cannot be trusted.
function control(family, data, options = {}) {
    const repeats = options.repeats || 200;
    const random = seeded(options.seed === undefined ? 1 : options.seed);
    const real = episodesOf(data.incidents, family).length;
    const passes = {};
    let runsWithAPass = 0;
    for (let i = 0; i < repeats; i++) {
        const episodes = [];
        for (let n = 0; n < real && data.rounds.length; n++) {
            const at = data.rounds[Math.floor(random() * data.rounds.length)].at;
            episodes.push({ at, until: at, ids: [] });
        }
        episodes.sort((a, b) => a.at - b.at);
        const passed = investigate(family, data, { episodes }).factors.filter((f) => f.pass);
        if (passed.length) runsWithAPass++;
        for (const f of passed) passes[f.key] = (passes[f.key] || 0) + 1;
    }
    return { repeats, runsWithAPass, passes, trusted: runsWithAPass <= repeats * ALPHA };
}

module.exports = {
    familyOf, isChange, prepare, episodesOf, normalMoments, limitsOf, conditionsAt, detailsAt, fisher, investigate, reportFor, control,
    timeGuard, FACTORS, MIN_EPISODES, MIN_NORMAL, EPISODE_GAP_MS, BEFORE_MS, CLEAR_MS
};
// <Jun Kai end>
