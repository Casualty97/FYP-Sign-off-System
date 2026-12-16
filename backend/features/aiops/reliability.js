// Owner: Role 3, Jun Kai.
// Reliability numbers per UTC day (reliability_daily and reliability_episodes, migration 020), worked out from the
// rows the kiosk already saves, by one set of rules (RULES_VERSION), so days from before and after a fix are measured
// the same way. The rules:
// - Watched time: each health round (a kiosk check row, healthRecorder.js) counts until the next round, at most two
//   health intervals (healthEverySeconds) and never less than 15 minutes. Time with no round (PC off or asleep, admin
//   server stopped) is not watched: it is neither up nor down.
// - Down time: watched time after a round where the kiosk server or the database check said down, plus every database
//   outage that outage.js wrote when the database answered again (from when the checks began to fail until then).
//   Uptime = (watched - down) / watched.
// - Coverage (API only, coverage_pct): watched time / the whole day, so a day with missing rounds shows as such.
// - Visitor path uptime: the timed visitor path checks (maintenance_checks, button runs left out) that were not down.
// - Episode: an incident from its opened or reopened event to the next resolved event. Test incidents never count.
//   Faults are the incidents about something broken (services, tablets, visitor path, disk, server errors); the
//   usage patterns (sudden spikes, slow creep, unusual for the time of day) are warnings and only counted.
// - Time to detect: watched time from the start the evidence names (since or firstSeen) to the episode opening. Only
//   the last episode of an incident gets it from the evidence, because the evidence belongs to the newest episode; an
//   earlier episode keeps the start stored for it while it was the last one.
// - Time to recover: watched time from the episode opening to its resolved event.
// - An episode written after it was over (past) or closed as a false alarm has neither time.
// - A false alarm (resolved as one, or given the false alarm verdict) is counted on its own (false_alarms, migration
//   021), never as a fault or a warning.
// The source tables are pruned (path checks 8 days, health results retentionDays, incidents keepIncidentsDays), so a
// day is only worked out while all of its health rounds are kept, and a stored day is never changed again once any of
// its sources has started to be pruned. retentionDays can have been lower before, so a stored day that now has fewer
// rounds than it was stored with, and a stored episode that starts before the oldest kept round, stay as stored.
// A part of a new day whose source is already gone is stored as NULL. The one
// exception: when the false alarm mark of an episode changes, the episode counts of its stored day are worked out
// again while the day's incidents are all kept, and its health and path numbers stay as stored.
// <Jun Kai start>
const settings = require('./settings');
const { isTest } = require('./fixes');

// loaded on first use, so the unit tests of the rules do not open a database pool
const db = () => require('../../core/db');
const run = (sql, params) => new Promise((resolve, reject) => db().run(sql, params, (err, result) => (err ? reject(err) : resolve(result))));
const all = (sql, params) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || []))));

const RULES_VERSION = 1;
const DAY_MS = 24 * 60 * 60 * 1000;
const ROUND_GAP_MS = 15 * 60 * 1000;
const PATH_KEEP_DAYS = 8; // maintenance/checksLog.js KEEP_DAYS
const WARNING_DETECTORS = new Set(['spike', 'drift', 'timeOfDay']);
const OUTAGE_FINGERPRINT = 'services:down:database'; // incidents.js
const FIRST_RUN_DELAY_MS = 2 * 60 * 1000;
const EVERY_MS = 60 * 60 * 1000;
const MISSING_TABLE = '[aiops] table reliability_daily is missing or older than this code: run npm run db:migrate';
// a table or a column of a newer migration (021 added false_alarms) is not there yet
const notMigrated = (error) => !!error && (error.code === 'ER_NO_SUCH_TABLE' || error.code === 'ER_BAD_FIELD_ERROR');

const ms = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const t = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(t) ? t : null;
};
const dayOf = (t) => new Date(t).toISOString().slice(0, 10);
const dayStart = (day) => Date.parse(`${day}T00:00:00.000Z`);
const seconds = (n) => Math.round(n / 1000);
const pct = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100000) / 1000 : null);

// rounds: [{ t, down }] -> watched segments [{ from, to, down }] in time order, the past outages cut in as down
function timeline(rounds, outages = [], gapMs = ROUND_GAP_MS) {
    const list = rounds.filter((r) => Number.isFinite(r.t)).sort((a, b) => a.t - b.t);
    let segments = [];
    for (let i = 0; i < list.length; i++) {
        const next = i + 1 < list.length ? list[i + 1].t : Infinity;
        const to = Math.min(next, list[i].t + gapMs);
        if (to > list[i].t) segments.push({ from: list[i].t, to, down: !!list[i].down });
    }
    for (const o of outages) {
        if (!(o.to > o.from)) continue;
        const kept = [];
        for (const s of segments) {
            if (s.to <= o.from || s.from >= o.to) { kept.push(s); continue; }
            if (s.from < o.from) kept.push({ from: s.from, to: o.from, down: s.down });
            if (s.to > o.to) kept.push({ from: o.to, to: s.to, down: s.down });
        }
        kept.push({ from: o.from, to: o.to, down: true });
        segments = kept.sort((a, b) => a.from - b.from);
    }
    return segments;
}

// watched and down milliseconds of the segments between from and to
function sumIn(segments, from, to) {
    let watched = 0;
    let down = 0;
    for (const s of segments) {
        if (s.from >= to) break;
        const part = Math.min(s.to, to) - Math.max(s.from, from);
        if (part <= 0) continue;
        watched += part;
        if (s.down) down += part;
    }
    return { watched, down };
}

// the start the evidence names, when it is a real time
function evidenceStart(evidence) {
    const e = evidence && typeof evidence === 'object' ? evidence : {};
    return ms(e.since) ?? ms(e.firstSeen);
}

// incident + its events -> episodes [{ eventId, openedAt, resolvedAt, past, falseAlarm, startedAt }]. savedStarts:
// Map of event id -> the start stored for that episode, kept when the evidence no longer names it (after a reopen)
function episodesOf(incident, events, savedStarts = new Map()) {
    const list = (events || []).filter((e) => ms(e.at) !== null).sort((a, b) => ms(a.at) - ms(b.at) || Number(a.id) - Number(b.id));
    const out = [];
    let open = null;
    for (const e of list) {
        const detail = e.detail && typeof e.detail === 'object' ? e.detail : {};
        if (e.type === 'opened' || e.type === 'reopened') {
            open = { eventId: Number(e.id), openedAt: ms(e.at), resolvedAt: null, past: detail.past === true, falseAlarm: false, startedAt: null, reason: null };
            out.push(open);
        } else if (e.type === 'resolved' && open && open.resolvedAt === null) {
            open.resolvedAt = ms(e.at);
            open.falseAlarm = detail.reason === 'false-alarm';
            open.reason = typeof detail.reason === 'string' ? detail.reason : null;
            open = null;
        }
    }
    const wrong = incident && incident.verdict === 'false-alarm';
    for (const ep of out) if (wrong) ep.falseAlarm = true;
    const last = out[out.length - 1];
    const start = evidenceStart(incident && incident.evidence);
    const before = out.length > 1 ? out[out.length - 2].resolvedAt : null;
    if (last && start !== null && start <= last.openedAt && (before === null || start >= before)) last.startedAt = start;
    for (const ep of out) if (ep.startedAt === null && savedStarts.has(ep.eventId)) ep.startedAt = savedStarts.get(ep.eventId);
    return out;
}

// one episode -> the row for reliability_episodes, with its times measured on the watched segments
function episodeRow(incident, ep, segments) {
    const timed = !ep.past && !ep.falseAlarm;
    const detect = timed && ep.startedAt !== null ? seconds(sumIn(segments, ep.startedAt, ep.openedAt).watched) : null;
    const recover = timed && ep.resolvedAt !== null ? seconds(sumIn(segments, ep.openedAt, ep.resolvedAt).watched) : null;
    return {
        event_id: ep.eventId, incident_id: Number(incident.id), day: dayOf(ep.openedAt), rules_version: RULES_VERSION,
        detector: String(incident.detector || ''), kind: String(incident.kind || ''), severity: String(incident.severity || ''),
        fault: WARNING_DETECTORS.has(incident.detector) ? 0 : 1, past: ep.past ? 1 : 0, false_alarm: ep.falseAlarm ? 1 : 0,
        started_at: ep.startedAt === null ? null : new Date(ep.startedAt), opened_at: new Date(ep.openedAt),
        resolved_at: ep.resolvedAt === null ? null : new Date(ep.resolvedAt), detect_seconds: detect, recover_seconds: recover
    };
}

// the database outages that outage.js wrote once the database answered again, as down intervals: no health round can
// be saved while the database is down, so these are the only record of that time. An outage that was already open
// is resolved with the reason database-back; its down time starts at the since of the evidence when it has one.
function outagesOf(incidents, eventsById, savedStarts) {
    const out = [];
    for (const incident of incidents) {
        if (incident.fingerprint !== OUTAGE_FINGERPRINT) continue;
        for (const ep of episodesOf(incident, eventsById.get(Number(incident.id)), savedStarts)) {
            if (ep.resolvedAt === null) continue;
            if (ep.past) out.push({ from: ep.openedAt, to: ep.resolvedAt });
            else if (ep.reason === 'database-back') out.push({ from: Math.min(ep.startedAt ?? ep.openedAt, ep.openedAt), to: ep.resolvedAt });
        }
    }
    return out;
}

const tally = (values) => {
    const list = values.filter((v) => v !== null && v !== undefined).map(Number);
    return list.length ? { n: list.length, sum: list.reduce((a, b) => a + b, 0), max: Math.max(...list) } : { n: 0, sum: null, max: null };
};

// One day's row. health: { rounds, segments } or null when its rounds are no longer all kept; path: the day's timed
// path checks or null when they are no longer all kept; episodes: the episode rows of the day, or null when the
// incidents of the day are no longer all kept.
function dayRow(day, { health, path, episodes }) {
    const from = dayStart(day);
    const row = { day, rules_version: RULES_VERSION };
    if (health) {
        const { watched, down } = sumIn(health.segments, from, from + DAY_MS);
        row.health_rounds = health.rounds.filter((r) => r.t >= from && r.t < from + DAY_MS).length;
        row.watched_seconds = seconds(watched);
        row.down_seconds = seconds(down);
        row.uptime_pct = pct(watched - down, watched);
    } else Object.assign(row, { health_rounds: null, watched_seconds: null, down_seconds: null, uptime_pct: null });
    if (path) {
        const downs = path.filter((p) => p.state === 'down').length;
        Object.assign(row, { path_checks: path.length, path_down: downs, path_uptime_pct: pct(path.length - downs, path.length) });
    } else Object.assign(row, { path_checks: null, path_down: null, path_uptime_pct: null });
    return Object.assign(row, episodeCounts(episodes));
}

const EPISODE_COUNT_KEYS = ['faults_opened', 'warnings_opened', 'false_alarms', 'detect_n', 'detect_sum_seconds', 'detect_max_seconds',
    'recover_n', 'recover_sum_seconds', 'recover_max_seconds'];

// The episode part of a day's row. A false alarm is counted on its own, never as a fault or a warning. episodes: the
// episode rows of the day, or null when the incidents of the day are no longer all kept (then every count is NULL).
function episodeCounts(episodes) {
    if (!episodes) return Object.fromEntries(EPISODE_COUNT_KEYS.map((key) => [key, null]));
    const real = episodes.filter((e) => Number(e.false_alarm) !== 1);
    const faults = real.filter((e) => Number(e.fault) === 1);
    const detect = tally(faults.map((e) => e.detect_seconds));
    const recover = tally(faults.map((e) => e.recover_seconds));
    return {
        faults_opened: faults.length, warnings_opened: real.length - faults.length, false_alarms: episodes.length - real.length,
        detect_n: detect.n, detect_sum_seconds: detect.sum, detect_max_seconds: detect.max,
        recover_n: recover.n, recover_sum_seconds: recover.sum, recover_max_seconds: recover.max
    };
}

// The days to work out at nowMs: every finished day whose health rounds are all still kept (with the round before
// midnight), minus the stored days that are frozen because one of their sources has started to be pruned.
// keep: { healthDays, pathDays, incidentDays, roundGapMs }.
function daysToWork(nowMs, keep, storedDays) {
    const gap = keep.roundGapMs || ROUND_GAP_MS;
    const healthCut = nowMs - keep.healthDays * DAY_MS;
    const pathCut = nowMs - keep.pathDays * DAY_MS;
    const incidentCut = nowMs - keep.incidentDays * DAY_MS;
    const today = dayStart(dayOf(nowMs));
    const out = [];
    for (let start = today - DAY_MS; start - gap >= healthCut; start -= DAY_MS) {
        const day = dayOf(start);
        const pathWhole = start >= pathCut;
        const incidentsWhole = start >= incidentCut;
        if (storedDays.has(day) && !(pathWhole && incidentsWhole)) continue;
        out.push({ day, pathWhole, incidentsWhole });
    }
    return out.reverse();
}

const DAY_COLUMNS = ['day', 'rules_version', 'health_rounds', 'watched_seconds', 'down_seconds', 'uptime_pct', 'path_checks', 'path_down',
    'path_uptime_pct', 'faults_opened', 'warnings_opened', 'false_alarms', 'detect_n', 'detect_sum_seconds', 'detect_max_seconds', 'recover_n',
    'recover_sum_seconds', 'recover_max_seconds'];
const EPISODE_COLUMNS = ['event_id', 'incident_id', 'day', 'rules_version', 'detector', 'kind', 'severity', 'fault', 'past', 'false_alarm',
    'started_at', 'opened_at', 'resolved_at', 'detect_seconds', 'recover_seconds'];
const upsertSql = (table, columns) => `INSERT INTO ${table} (${columns.join(', ')}, updated_at) VALUES ? ON DUPLICATE KEY UPDATE `
    + `${columns.slice(1).map((c) => `${c} = VALUES(${c})`).join(', ')}, updated_at = VALUES(updated_at)`;

const parse = (value) => {
    if (value && typeof value === 'object') return value;
    try { return value ? JSON.parse(value) : {}; } catch { return {}; }
};

// health rows (checked_at, check_key, status) -> rounds [{ t, down }]: a round is a time with a kiosk row
function roundsOf(rows) {
    const byTime = new Map();
    for (const r of rows) {
        const t = ms(r.at);
        if (t === null || (r.check_key !== 'kiosk' && r.check_key !== 'database')) continue;
        const round = byTime.get(t) || { t, kiosk: false, down: false };
        if (r.check_key === 'kiosk') round.kiosk = true;
        if (r.status === 'down') round.down = true;
        byTime.set(t, round);
    }
    return [...byTime.values()].filter((r) => r.kiosk).map(({ t, down }) => ({ t, down }));
}

// The whole calculation, without the database. keep: { healthDays, pathDays, incidentDays }; healthRows from the health
// cut on; paths: timed path checks; saved: stored episode rows; storedDays: Set of stored days; storedRounds: Map of
// stored day -> its stored health_rounds.
// Returns { episodes, days, recount }: the rows to upsert, and the episode counts of frozen days to write again.
function compute({ nowMs, keep, healthRows, incidents, events, paths, saved, storedDays, storedRounds = new Map() }) {
    const gap = keep.roundGapMs || ROUND_GAP_MS;
    const healthCut = nowMs - keep.healthDays * DAY_MS;
    const rounds = roundsOf(healthRows).filter((r) => r.t >= healthCut);
    // retentionDays can have been lower before, so the oldest round still kept is the real start of the kept rounds
    const firstRound = rounds.reduce((min, r) => Math.min(min, r.t), Infinity);
    const roundsPerDay = new Map();
    for (const r of rounds) roundsPerDay.set(dayOf(r.t), (roundsPerDay.get(dayOf(r.t)) || 0) + 1);
    const real = incidents.map((i) => ({ ...i, evidence: parse(i.evidence) })).filter((i) => !isTest(i));
    const eventsById = new Map();
    for (const e of events) {
        if (!['opened', 'reopened', 'resolved'].includes(e.type)) continue;
        const key = Number(e.incident_id);
        if (!eventsById.has(key)) eventsById.set(key, []);
        eventsById.get(key).push({ ...e, detail: parse(e.detail) });
    }
    const byEvent = new Map(saved.filter((e) => Number(e.rules_version) === RULES_VERSION).map((e) => [Number(e.event_id), e]));
    // a reopen gives the evidence start to the new episode, so an earlier one keeps the start it was stored with
    const savedStarts = new Map();
    for (const [eventId, e] of byEvent) if (ms(e.started_at) !== null) savedStarts.set(eventId, ms(e.started_at));
    const segments = timeline(rounds, outagesOf(real, eventsById, savedStarts), gap);

    // an episode is only (re)measured while the health rounds from its start on are all kept, and a stored one that
    // starts before the oldest kept round keeps its stored times
    const episodes = [];
    for (const incident of real) {
        for (const ep of episodesOf(incident, eventsById.get(Number(incident.id)), savedStarts)) {
            const start = ep.startedAt ?? ep.openedAt;
            if (start - gap < healthCut) continue;
            if (byEvent.has(ep.eventId) && start - gap < firstRound) continue;
            episodes.push(episodeRow(incident, ep, segments));
        }
    }
    // the days of the episodes whose false alarm mark is not what was stored (a verdict set or taken back since)
    const marked = new Set();
    for (const e of episodes) {
        const before = byEvent.get(e.event_id);
        if (before && Number(before.false_alarm) !== e.false_alarm) marked.add(e.day);
        byEvent.set(e.event_id, e);
    }
    const allEpisodes = [...byEvent.values()].map((e) => ({ ...e, day: e.day instanceof Date ? dayOf(e.day.getTime()) : String(e.day).slice(0, 10) }));
    // a stored day is never worked out again with fewer health rounds than it was stored with: they were pruned
    const worked = daysToWork(nowMs, keep, storedDays)
        .filter(({ day }) => !storedRounds.has(day) || (roundsPerDay.get(day) || 0) >= Number(storedRounds.get(day)));

    // a frozen day keeps its stored health and path numbers, but its episode counts are worked out again when a
    // false alarm mark changed, as long as all of the day's incidents are still kept
    const incidentCut = nowMs - keep.incidentDays * DAY_MS;
    const recount = [...marked].sort()
        .filter((day) => storedDays.has(day) && !worked.some((w) => w.day === day) && dayStart(day) >= incidentCut)
        .map((day) => ({ day, rules_version: RULES_VERSION, ...episodeCounts(allEpisodes.filter((e) => e.day === day)) }));

    const days = worked.map(({ day, pathWhole, incidentsWhole }) => {
        const from = dayStart(day);
        const inDay = (t) => t >= from && t < from + DAY_MS;
        return dayRow(day, {
            health: { rounds, segments },
            path: pathWhole ? paths.filter((p) => inDay(ms(p.at))) : null,
            episodes: incidentsWhole ? allEpisodes.filter((e) => e.day === day) : null
        });
    });
    return { episodes, days, recount };
}

// a round counts for two health intervals, so one missed round is still watched time, and never less than 15 minutes,
// so the numbers at the default 300 s stay as they were
const roundGap = (everySeconds) => Math.max(ROUND_GAP_MS, 2 * 1000 * (Number(everySeconds) || settings.DEFAULTS.healthEverySeconds));

const keepDays = () => {
    const conf = settings.read() || {};
    return {
        healthDays: Number(conf.retentionDays) || settings.DEFAULTS.retentionDays,
        pathDays: PATH_KEEP_DAYS,
        incidentDays: Number(conf.keepIncidentsDays) || settings.DEFAULTS.keepIncidentsDays,
        roundGapMs: roundGap(conf.healthEverySeconds)
    };
};

// One pass: store the episodes that can still be measured, then every day that is not frozen. Returns the counts.
async function record(nowMs = Date.now()) {
    const keep = keepDays();
    const healthCut = new Date(nowMs - keep.healthDays * DAY_MS);
    const stored = await all("SELECT DATE_FORMAT(day, '%Y-%m-%d') AS day, health_rounds FROM reliability_daily", []);
    const result = compute({
        nowMs,
        keep,
        healthRows: await all("SELECT checked_at AS at, check_key, status FROM health_check_results WHERE checked_at >= ? AND check_key IN ('kiosk', 'database')", [healthCut]),
        incidents: await all('SELECT id, fingerprint, detector, kind, severity, verdict, evidence FROM incidents', []),
        events: await all("SELECT id, incident_id, at, type, detail FROM incident_events WHERE type IN ('opened', 'reopened', 'resolved')", []),
        paths: await all("SELECT checked_at AS at, state FROM maintenance_checks WHERE run_trigger = 'timer' AND checked_at >= ?", [healthCut]),
        saved: await all(`SELECT ${EPISODE_COLUMNS.join(', ')} FROM reliability_episodes WHERE day >= DATE(?)`, [healthCut]),
        storedDays: new Set(stored.map((r) => r.day)),
        storedRounds: new Map(stored.map((r) => [r.day, r.health_rounds]))
    });
    const stamp = new Date(nowMs);
    // before the episodes: if this pass stops after the episodes are stored, the next pass would see no changed mark
    for (const r of result.recount) {
        await run(`UPDATE reliability_daily SET ${EPISODE_COUNT_KEYS.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE day = ? AND rules_version = ?`,
            [...EPISODE_COUNT_KEYS.map((c) => r[c]), stamp, r.day, r.rules_version]);
    }
    if (result.episodes.length) {
        await run(upsertSql('reliability_episodes', EPISODE_COLUMNS), [result.episodes.map((e) => [...EPISODE_COLUMNS.map((c) => e[c]), stamp])]);
    }
    if (result.days.length) {
        await run(upsertSql('reliability_daily', DAY_COLUMNS), [result.days.map((r) => [...DAY_COLUMNS.map((c) => r[c]), stamp])]);
    }
    return { days: result.days.length, episodes: result.episodes.length, recounted: result.recount.length };
}

// GET /api/admin/aiops/reliability: the stored days, newest last
async function listDays(days) {
    const n = Math.min(Math.max(Math.round(Number(days)) || 30, 1), 3650);
    const rows = await all(`SELECT DATE_FORMAT(day, '%Y-%m-%d') AS day, ${DAY_COLUMNS.slice(1).join(', ')}, updated_at
        FROM reliability_daily WHERE day >= UTC_DATE() - INTERVAL ? DAY ORDER BY day`, [n]);
    return rows.map(dayOut);
}

// one stored day for the API. coverage_pct: the share of the day that was watched, so a day with missing rounds (PC
// off, server stopped, rounds pruned) shows as such; NULL when the day's health part is not known
function dayOut(r) {
    const out = { ...r };
    for (const key of ['uptime_pct', 'path_uptime_pct']) out[key] = r[key] === null ? null : Number(r[key]);
    out.coverage_pct = r.watched_seconds === null || r.watched_seconds === undefined ? null : pct(Number(r.watched_seconds), DAY_MS / 1000);
    return out;
}

const state = { timer: null, first: null, lastRun: null, lastError: null, missingSaid: false };

async function tick() {
    try {
        const result = await record();
        state.lastRun = { at: new Date().toISOString(), ...result };
        state.lastError = null;
    } catch (error) {
        state.lastError = error.message;
        if (notMigrated(error)) {
            if (!state.missingSaid) console.warn(MISSING_TABLE);
            state.missingSaid = true;
        } else console.debug('[aiops] reliability recorder:', error.message);
    }
}

// server.js only: first pass 2 minutes after the start, then every hour
function start() {
    if (state.timer || state.first) return;
    state.first = setTimeout(() => {
        state.first = null;
        tick();
        state.timer = setInterval(tick, EVERY_MS);
        if (state.timer.unref) state.timer.unref();
    }, FIRST_RUN_DELAY_MS);
    if (state.first.unref) state.first.unref();
}

function stop() {
    if (state.first) clearTimeout(state.first);
    if (state.timer) clearInterval(state.timer);
    state.first = null;
    state.timer = null;
}

const getState = () => ({ lastRun: state.lastRun, lastError: state.lastError });

module.exports = { RULES_VERSION, notMigrated, ROUND_GAP_MS, roundGap, timeline, sumIn, roundsOf, episodesOf, episodeRow, outagesOf, dayRow, daysToWork, compute, record, listDays, dayOut, start, stop, getState };
// <Jun Kai end>
