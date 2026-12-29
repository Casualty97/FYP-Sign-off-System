// Owner: Role 3, Jun Kai.
// Reliability numbers per UTC day (reliability_daily and reliability_episodes, migration 020), worked out from the
// rows the kiosk already saves, by one set of rules (RULES_VERSION), so days from before and after a fix are measured
// the same way. The rules:
// - Watched time: each health round (a kiosk check row, healthRecorder.js) counts until the next round, at most twice
//   the usual spacing of the rounds around it (roundCaps). A longer gap is not watched from there on, so a stop is
//   only counted as up while it is shorter than two checks. The spacing comes from the
//   rounds themselves, not from today's healthEverySeconds, so changing the interval does not change older days. Time
//   with no round (PC off or asleep, admin server stopped) is not watched: it is neither up nor down.
// - Down time: watched time after a round where the kiosk server or the database check said down, plus every database
//   outage that outage.js wrote when the database answered again (from when the checks began to fail until then). Of one
//   that came and went only the times in which it did not answer (stretches in the detail of its resolved event).
//   Uptime = (watched - down) / watched.
// - Closed time (closed_watched_seconds, closed_down_seconds, migration 023): the part of the watched and down time
//   when the kiosk was meant to be closed, from the snapshot saved with each round (maintenance_snapshots.meant_open).
//   NULL when the opening state of any watched part of the day is not known (no snapshot, snapshots pruned after 8
//   days, or a database outage across a change of opening state), so an unknown hour never counts as closed. The API
//   adds open_uptime_pct: uptime over the watched time while the kiosk was meant to be open.
// - Coverage (API only, coverage_pct): watched time / the whole day, so a day with missing rounds shows as such.
// - A round whose result is not known (migration 024, unknown_seconds): the kiosk row says neither ok, warn nor down,
//   or the round has no database row. It still counts as a round, but its time is neither watched, up nor down, so an
//   unknown result never counts as up. It lowers the coverage like a missed round does.
// - Visitor path uptime: the timed visitor path checks (maintenance_checks, button runs left out) that were not down.
//   Only the steps a visitor needs to sign off count (maintenance/dependencies.js signOffOf, also used for the week line
//   of the Timeline): a mail login with a problem stops no sign off. path_warn (migration 024): the checks where one of
//   these steps needed a look. path_unknown: the checks where one was skipped or is missing. The rest passed, so the API's
//   path_full_pass is checks - down - warn - unknown; NULL for a day stored before migration 024.
// - Episode: an incident from its opened or reopened event to the next resolved event. Test incidents never count.
//   Faults are the incidents about something broken (services, tablets, visitor path, disk, server errors); the
//   usage patterns (sudden spikes, slow creep, unusual for the time of day) are warnings and only counted.
// - Time to detect: watched time from the start the evidence names (since or firstSeen) to the episode opening. Only
//   the last episode of an incident gets it from the evidence, because the evidence belongs to the newest episode; an
//   earlier episode keeps the start stored for it while it was the last one.
// - Time to recover: watched time from the episode opening to its resolved event.
// - An episode written after it was over (past) or closed as a false alarm has neither time.
// - A false alarm is counted on its own (false_alarms, migration 021), never as a fault or a warning. An episode is a
//   false alarm when it was resolved as one, or when it is the last episode of an incident with the false alarm
//   verdict: the verdict is about the episode it was given in, and a false alarm is never reopened (incidents.js), so
//   an earlier episode keeps its own resolve reason.
// - RULES_VERSION 2 (16 Dec 2026): the three rules above (round spacing, closed time, false alarm per episode). A
//   stored day keeps the version it was worked out with, and the API marks a day from older rules (older_rules).
//   The not known round (17 Dec 2026) did not need a new version: every version of the kiosk check only ever saved ok
//   or down, and the database check was never skipped, so no day stored by version 2 can hold such a round.
// - RULES_VERSION 3 (26 Dec 2026): a round counts at most two intervals. Until then it counted at least 15 minutes,
//   so with a check every minute a stop of 14 minutes was stored as up.
// - RULES_VERSION 4 (28 Dec 2026): path_warn and path_unknown leave the mail step out. Until then a day on which nobody
//   had set up the mail account said that none of its checks passed.
// The source tables are pruned (path checks 8 days, health results retentionDays, incidents keepIncidentsDays), so a
// day is only worked out while all of its health rounds are kept, and a stored day is never changed again once any of
// its sources has started to be pruned. retentionDays can have been lower before, so a stored day that now has fewer
// rounds than it was stored with, and a stored episode that starts before the oldest kept round, stay as stored.
// A part of a new day whose source is already gone is stored as NULL. The one
// exception: when an episode measured again differs from its stored row in anything its day counts (the false alarm
// mark, fault or warning, the detect or recover time, for example a late resolve), the episode counts of its stored
// day are worked out again while the day's incidents are all kept, and its health and path numbers stay as stored. A frozen day stored
// by older rules is never counted again, so its numbers all come from one version.
// <Jun Kai start>
const settings = require('./settings');
const { isTest } = require('./fixes');
const { actualEpisodes } = require('./episodes');
const { signOffOf } = require('../maintenance/dependencies');

// loaded on first use, so the unit tests of the rules do not open a database pool
const db = () => require('../../core/db');
const run = (sql, params) => new Promise((resolve, reject) => db().run(sql, params, (err, result) => (err ? reject(err) : resolve(result))));
const all = (sql, params) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || []))));

const RULES_VERSION = 4;
const DAY_MS = 24 * 60 * 60 * 1000;
const LONE_ROUND_MS = 2 * settings.DEFAULTS.healthEverySeconds * 1000; // no round near it, so no spacing is known
// the shortest: two of the shortest intervals settings.js allows (60 s), so a few clicks on Check now do not shrink it
const MIN_ROUND_GAP_MS = 2 * 60 * 1000;
// the longest a round can count: two intervals at the slowest health interval settings.js allows (3600 s)
const MAX_ROUND_GAP_MS = 2 * 3600 * 1000;
const NEAR_GAPS = 5;
// a snapshot is saved with its round's own time (snapshots.js); checked_at keeps whole seconds, taken_at milliseconds
const SNAP_MATCH_MS = 1500;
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

// sorted round times -> how long each round can count: twice the usual spacing around it, the lower median of up to 5
// gaps before and 5 after it, so a missed round or a PC that was off does not stretch it; between
// MIN_ROUND_GAP_MS and MAX_ROUND_GAP_MS. A lone round counts LONE_ROUND_MS.
function roundCaps(times) {
    const gaps = [];
    for (let i = 1; i < times.length; i++) gaps.push(times[i] - times[i - 1]);
    return times.map((_, i) => {
        // gap i - 1 ends at round i and gap i starts at it
        const near = gaps.slice(Math.max(0, i - NEAR_GAPS), i + NEAR_GAPS).sort((a, b) => a - b);
        if (!near.length) return LONE_ROUND_MS;
        return Math.min(MAX_ROUND_GAP_MS, Math.max(MIN_ROUND_GAP_MS, 2 * near[Math.floor((near.length - 1) / 2)]));
    });
}

const openValue = (open) => (open === true || open === false ? open : null);

// rounds: [{ t, down, open, known }] -> segments [{ from, to, down, open }] in time order, the past outages cut in as
// down. open: whether the kiosk was meant to be open (null when not known). An outage has no snapshot, so it takes the
// opening state of the rounds on both sides of it only when they agree. A round with known: false gives a segment with
// known: false, which is not watched time (sumIn, closedIn) and only counted by unknownIn.
function timeline(rounds, outages = []) {
    const list = rounds.filter((r) => Number.isFinite(r.t)).sort((a, b) => a.t - b.t);
    const caps = roundCaps(list.map((r) => r.t));
    let segments = [];
    for (let i = 0; i < list.length; i++) {
        const next = i + 1 < list.length ? list[i + 1].t : Infinity;
        const to = Math.min(next, list[i].t + caps[i]);
        if (to <= list[i].t) continue;
        const segment = { from: list[i].t, to, down: !!list[i].down, open: openValue(list[i].open) };
        if (list[i].known === false) segment.known = false;
        segments.push(segment);
    }
    for (const o of outages) {
        if (!(o.to > o.from)) continue;
        const before = list.filter((r) => r.t <= o.from).pop();
        const after = list.find((r) => r.t >= o.to);
        const open = before && after && openValue(before.open) !== null && before.open === after.open ? before.open : null;
        const kept = [];
        for (const s of segments) {
            if (s.to <= o.from || s.from >= o.to) { kept.push(s); continue; }
            if (s.from < o.from) kept.push({ ...s, to: o.from });
            if (s.to > o.to) kept.push({ ...s, from: o.to });
        }
        kept.push({ from: o.from, to: o.to, down: true, open });
        segments = kept.sort((a, b) => a.from - b.from);
    }
    return segments;
}

// the part of the segments between from and to while the kiosk was meant to be closed, and how much of it has no
// known opening state
function closedIn(segments, from, to) {
    let watched = 0;
    let down = 0;
    let unknown = 0;
    for (const s of segments) {
        if (s.from >= to) break;
        const part = Math.min(s.to, to) - Math.max(s.from, from);
        if (part <= 0 || s.known === false) continue;
        if (s.open === false) {
            watched += part;
            if (s.down) down += part;
        } else if (s.open !== true) unknown += part;
    }
    return { watched, down, unknown };
}

// rounds sorted by time + snapshots [{ at, meant_open }] -> the rounds with open: the meant_open of the snapshot saved
// with the round, null when there is none or it was not read then
function withOpen(rounds, snaps) {
    const list = snaps.map((s) => ({ t: ms(s.at), open: s.meant_open === null || s.meant_open === undefined ? null : Number(s.meant_open) === 1 }))
        .filter((s) => s.t !== null).sort((a, b) => a.t - b.t);
    let j = 0;
    return rounds.map((r) => {
        while (j < list.length && list[j].t < r.t - SNAP_MATCH_MS) j++;
        const snap = j < list.length && Math.abs(list[j].t - r.t) <= SNAP_MATCH_MS ? list[j] : null;
        return { ...r, open: snap ? snap.open : null };
    });
}

// watched and down milliseconds of the segments between from and to; a segment whose round is not known is not watched
function sumIn(segments, from, to) {
    let watched = 0;
    let down = 0;
    for (const s of segments) {
        if (s.from >= to) break;
        const part = Math.min(s.to, to) - Math.max(s.from, from);
        if (part <= 0 || s.known === false) continue;
        watched += part;
        if (s.down) down += part;
    }
    return { watched, down };
}

// milliseconds between from and to that a round with no known result would have counted
function unknownIn(segments, from, to) {
    let unknown = 0;
    for (const s of segments) {
        if (s.from >= to) break;
        const part = Math.min(s.to, to) - Math.max(s.from, from);
        if (part > 0 && s.known === false) unknown += part;
    }
    return unknown;
}

// the start the evidence names, when it is a real time
function evidenceStart(evidence) {
    const e = evidence && typeof evidence === 'object' ? evidence : {};
    return ms(e.since) ?? ms(e.firstSeen);
}

const detailOf = (event) => (event && event.detail && typeof event.detail === 'object' ? event.detail : {});

// incident + its events -> episodes [{ eventId, openedAt, resolvedAt, past, falseAlarm, startedAt }]. The stretches
// come from episodes.actualEpisodes, the one rule every part of the admin screen uses. No closing time is given, so an
// episode with no resolved event stays open (resolvedAt null) and is not measured. savedStarts: Map of event id -> the
// start stored for that episode, kept when the evidence no longer names it (after a reopen)
function episodesOf(incident, events, savedStarts = new Map()) {
    const out = actualEpisodes(events).map((ep) => {
        const reason = ep.endEvent ? detailOf(ep.endEvent).reason : null;
        return {
            eventId: Number(ep.startEvent.id), openedAt: ep.start, resolvedAt: ep.endEvent ? ep.end : null, past: detailOf(ep.startEvent).past === true,
            falseAlarm: reason === 'false-alarm', startedAt: null, reason: typeof reason === 'string' ? reason : null,
            stretches: ep.endEvent ? detailOf(ep.endEvent).stretches : null
        };
    });
    const last = out[out.length - 1];
    // the verdict belongs to the episode it was given in: a false alarm is never reopened, so that is the last one
    if (last && incident && incident.verdict === 'false-alarm') last.falseAlarm = true;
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

// The times in which the database did not answer in one episode of its incident, as [from, to] pairs: each of its own times when it
// came and went, because it worked in between. A beginning is only known when the incident was written afterwards or names it
function awayTimes(ep) {
    if (Array.isArray(ep.stretches)) return ep.stretches;
    if (ep.past) return [[ep.openedAt, ep.resolvedAt]];
    return ep.reason === 'database-back' ? [[Math.min(ep.startedAt ?? ep.openedAt, ep.openedAt), ep.resolvedAt]] : [];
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
            for (const [from, to] of awayTimes(ep)) out.push({ from, to });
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
        const closed = closedIn(health.segments, from, from + DAY_MS);
        const known = closed.unknown === 0;
        row.closed_watched_seconds = known ? seconds(closed.watched) : null;
        row.closed_down_seconds = known ? seconds(closed.down) : null;
        row.unknown_seconds = seconds(unknownIn(health.segments, from, from + DAY_MS));
    } else {
        Object.assign(row, { health_rounds: null, watched_seconds: null, down_seconds: null, uptime_pct: null,
            closed_watched_seconds: null, closed_down_seconds: null, unknown_seconds: null });
    }
    if (path) {
        const found = path.map(signOffOf), count = (what) => found.filter((f) => f === what).length;
        Object.assign(row, { path_checks: path.length, path_down: count('down'), path_warn: count('warn'), path_unknown: count('unknown'),
            path_uptime_pct: pct(path.length - count('down'), path.length) });
    } else Object.assign(row, { path_checks: null, path_down: null, path_warn: null, path_unknown: null, path_uptime_pct: null });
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
// keep: { healthDays, pathDays, incidentDays }.
function daysToWork(nowMs, keep, storedDays) {
    const gap = MAX_ROUND_GAP_MS;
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

const DAY_COLUMNS = ['day', 'rules_version', 'health_rounds', 'watched_seconds', 'down_seconds', 'uptime_pct', 'closed_watched_seconds',
    'closed_down_seconds', 'unknown_seconds', 'path_checks', 'path_down', 'path_warn', 'path_unknown',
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

// health rows (checked_at, check_key, status) -> rounds [{ t, down, known }]: a round is a time with a kiosk row. It is
// down when the kiosk or the database row said down. Otherwise it is up only when the kiosk row and a database row both
// said ok or warn; any other result, or no database row, is not known (known: false), never up.
const UP_STATES = new Set(['ok', 'warn']);
function roundsOf(rows) {
    const byTime = new Map();
    for (const r of rows) {
        const t = ms(r.at);
        if (t === null || (r.check_key !== 'kiosk' && r.check_key !== 'database')) continue;
        const round = byTime.get(t) || { t, kiosk: null, database: null, down: false };
        round[r.check_key] = r.status;
        if (r.status === 'down') round.down = true;
        byTime.set(t, round);
    }
    return [...byTime.values()].filter((r) => r.kiosk !== null).map(({ t, kiosk, database, down }) => {
        const known = down || (UP_STATES.has(kiosk) && UP_STATES.has(database));
        return known ? { t, down } : { t, down, known: false };
    });
}

// The whole calculation, without the database. keep: { healthDays, pathDays, incidentDays }; healthRows from the health
// cut on; paths: timed path checks; snaps: snapshots [{ at, meant_open }]; saved: stored episode rows of any rules
// version; storedDays: Set of stored days; storedRounds: Map of stored day -> its stored health_rounds;
// storedVersions: Map of stored day -> the rules_version it was stored with.
// Returns { episodes, days, recount }: the rows to upsert, and the episode counts of frozen days to write again.
function compute({ nowMs, keep, healthRows, incidents, events, paths, snaps = [], saved, storedDays, storedRounds = new Map(), storedVersions = new Map() }) {
    // a margin for the round before a cut: the longest any round can count
    const gap = MAX_ROUND_GAP_MS;
    const healthCut = nowMs - keep.healthDays * DAY_MS;
    const rounds = withOpen(roundsOf(healthRows).filter((r) => r.t >= healthCut).sort((a, b) => a.t - b.t), snaps);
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
    // stored episodes of every rules version: their start times are facts, and an episode that can no longer be measured
    // again is still counted on its day as stored
    const byEvent = new Map(saved.map((e) => [Number(e.event_id), e]));
    // a reopen gives the evidence start to the new episode, so an earlier one keeps the start it was stored with
    const savedStarts = new Map();
    for (const [eventId, e] of byEvent) if (ms(e.started_at) !== null) savedStarts.set(eventId, ms(e.started_at));
    const segments = timeline(rounds, outagesOf(real, eventsById, savedStarts));

    // an episode is only (re)measured while the health rounds from its start on are all kept, and a stored one that
    // starts before the oldest kept round keeps its stored times
    const episodes = [];
    for (const incident of real) {
        for (const ep of episodesOf(incident, eventsById.get(Number(incident.id)), savedStarts)) {
            const start = ep.startedAt ?? ep.openedAt;
            if (start - gap < healthCut) continue;
            // every round from the oldest kept one on is kept, so a start at or after it is measured on whole rounds
            if (byEvent.has(ep.eventId) && start < firstRound) continue;
            episodes.push(episodeRow(incident, ep, segments));
        }
    }
    // the days of the episodes whose counted parts are not what was stored: a verdict set or taken back since, or a
    // resolve or detect time that came after the day was stored
    const counted = (e) => [e.false_alarm, e.fault, e.detect_seconds, e.recover_seconds]
        .map((v) => (v === null || v === undefined ? null : Number(v))).join('|');
    const marked = new Set();
    for (const e of episodes) {
        const before = byEvent.get(e.event_id);
        if (before && counted(before) !== counted(e)) marked.add(e.day);
        byEvent.set(e.event_id, e);
    }
    const allEpisodes = [...byEvent.values()].map((e) => ({ ...e, day: e.day instanceof Date ? dayOf(e.day.getTime()) : String(e.day).slice(0, 10) }));
    // a stored day is never worked out again with fewer health rounds than it was stored with: they were pruned
    const worked = daysToWork(nowMs, keep, storedDays)
        .filter(({ day }) => !storedRounds.has(day) || (roundsPerDay.get(day) || 0) >= Number(storedRounds.get(day)));

    // a frozen day keeps its stored health and path numbers, but its episode counts are worked out again when one of
    // its episodes changed in a counted part, as long as all of the day's incidents are still kept and it was stored by these rules
    const incidentCut = nowMs - keep.incidentDays * DAY_MS;
    const recount = [...marked].sort()
        .filter((day) => storedDays.has(day) && !worked.some((w) => w.day === day) && dayStart(day) >= incidentCut
            && Number(storedVersions.get(day) ?? RULES_VERSION) === RULES_VERSION)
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

const keepDays = () => {
    const conf = settings.read() || {};
    return {
        healthDays: Number(conf.retentionDays) || settings.DEFAULTS.retentionDays,
        pathDays: PATH_KEEP_DAYS,
        incidentDays: Number(conf.keepIncidentsDays) || settings.DEFAULTS.keepIncidentsDays
    };
};

// One pass: store the episodes that can still be measured, then every day that is not frozen. Returns the counts.
async function record(nowMs = Date.now()) {
    const keep = keepDays();
    const healthCut = new Date(nowMs - keep.healthDays * DAY_MS);
    const stored = await all("SELECT DATE_FORMAT(day, '%Y-%m-%d') AS day, health_rounds, rules_version FROM reliability_daily", []);
    const result = compute({
        nowMs,
        keep,
        healthRows: await all("SELECT checked_at AS at, check_key, status FROM health_check_results WHERE checked_at >= ? AND check_key IN ('kiosk', 'database')", [healthCut]),
        incidents: await all('SELECT id, fingerprint, detector, kind, severity, verdict, evidence FROM incidents', []),
        events: await all("SELECT id, incident_id, at, type, detail FROM incident_events WHERE type IN ('opened', 'reopened', 'resolved')", []),
        paths: await all("SELECT checked_at AS at, state, steps FROM maintenance_checks WHERE run_trigger = 'timer' AND checked_at >= ?", [healthCut]),
        snaps: await all('SELECT taken_at AS at, meant_open FROM maintenance_snapshots WHERE taken_at >= ?', [healthCut]),
        saved: await all(`SELECT ${EPISODE_COLUMNS.join(', ')} FROM reliability_episodes WHERE day >= DATE(?)`, [healthCut]),
        storedDays: new Set(stored.map((r) => r.day)),
        storedRounds: new Map(stored.map((r) => [r.day, r.health_rounds])),
        storedVersions: new Map(stored.map((r) => [r.day, r.rules_version]))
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
// off, server stopped, rounds pruned) shows as such; NULL when the day's health part is not known. open_uptime_pct:
// uptime over the watched time while the kiosk was meant to be open, NULL when the closed time is not known or no open
// time was watched. older_rules: the day was worked out by an older RULES_VERSION and is not comparable as is.
// path_full_pass: the timed path checks that passed, NULL when the day was stored before path_warn and path_unknown were counted.
function dayOut(r) {
    const out = { ...r };
    const num = (value) => (value === null || value === undefined ? null : Number(value));
    for (const key of ['uptime_pct', 'path_uptime_pct']) out[key] = num(r[key]);
    const counts = [r.path_checks, r.path_down, r.path_warn, r.path_unknown].map(num);
    out.path_full_pass = counts.includes(null) ? null : counts[0] - counts[1] - counts[2] - counts[3];
    out.coverage_pct = num(r.watched_seconds) === null ? null : pct(Number(r.watched_seconds), DAY_MS / 1000);
    const [watched, down, closedWatched, closedDown] = [r.watched_seconds, r.down_seconds, r.closed_watched_seconds, r.closed_down_seconds].map(num);
    const known = ![watched, down, closedWatched, closedDown].includes(null);
    out.open_uptime_pct = known ? pct(watched - closedWatched - (down - closedDown), watched - closedWatched) : null;
    out.older_rules = Number(r.rules_version) < RULES_VERSION;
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

// quietMinutes: how long a fault stays away before its incident closes (clearAfterMinutes as it is set now), because that
// wait is part of every time to recover
const getState = () => ({ lastRun: state.lastRun, lastError: state.lastError, quietMinutes: Number((settings.read() || {}).clearAfterMinutes) || settings.DEFAULTS.clearAfterMinutes });

module.exports = { RULES_VERSION, notMigrated, LONE_ROUND_MS, MIN_ROUND_GAP_MS, MAX_ROUND_GAP_MS, roundCaps, withOpen, closedIn, timeline, sumIn, unknownIn, roundsOf, episodesOf, episodeRow, awayTimes, outagesOf, dayRow, daysToWork, compute, record, listDays, dayOut, start, stop, getState };
// <Jun Kai end>
