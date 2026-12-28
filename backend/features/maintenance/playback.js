// Owner: Role 3, Jun Kai.
// What the playback of the live twin can show for a past stretch of time (GET /api/admin/maintenance/playback): the
// saved System Health rows (health_check_results), the saved visitor path check walks (maintenance_checks), the
// incidents that were open in that time, the saved server PC readings (hardware_samples), the feedback submissions
// received in it (submission_traces) and the snapshots of the tablets, wall screens and opening state
// (maintenance_snapshots, from migration 018). The page works out the state at each moment (maintenancePlayback.js). Times go
// out as epoch milliseconds, the same as the System Health strip (health/history.js).
// <Jun Kai start>
const db = () => require('../../core/db');
const { isTest } = require('../aiops/fixes');
const { actualEpisodes, timeOf } = require('../aiops/episodes');
const { STEP_TIMEOUT_MS } = require('./probes');
const { GUARD_MS, PHOTO_FAILED } = require('./saveCheck');
const { RULES } = require('./detector');
const twinFeed = require('../trace/twinFeed');
const { onceEach } = require('../trace/bothSides');

const MIN = 60000;
const HOUR = 60 * MIN;
const MAX_SPAN_MS = 24 * HOUR;
// the walks and the snapshots are kept for 8 days (checksLog.js, snapshots.js); the health history is kept longer
// (retentionDays in the anomaly detection settings, 30 by default)
const MAX_AGE_MS = 8 * 24 * HOUR;
// rows from before the stretch, so its first moment already has the newest mail login check (every 30 minutes)
const LEAD_MS = 90 * MIN;
// a day has about 3,000 health rows and 300 walks, and with a health check every minute about 9,200 rows; the caps stop a broken table from filling the answer
const MAX_HEALTH = 12000;
const MAX_WALKS = 2000;
const MAX_INCIDENTS = 500;
// an incident has an opened event plus a reopened and a resolved one for each time it came back (14 at most on the
// kiosk PC by 16 Dec 2026) and one or two when it got worse, so 20 for each of the 500 incidents
const MAX_EPISODE_EVENTS = 10000;
// the server PC readings (hardware_samples) go out as one average a minute, so a day is at most 1,440 rows
const MAX_LOAD = 1600;
// a snapshot is taken every health round (every 300 s by default, about 288 a day); 2,000 still covers a day and the
// lead when healthEverySeconds is set as low as a minute (about 1,530 rows)
const MAX_SNAPS = 2000;
const SNAPS_SQL = 'SELECT UNIX_TIMESTAMP(taken_at) * 1000 AS t, tablets_online, tablets_known, tablets, meant_open, closed_by, UNIX_TIMESTAMP(opens_at) * 1000 AS opens, display, walls{alarms} FROM maintenance_snapshots WHERE taken_at >= ? AND taken_at <= ? ORDER BY taken_at LIMIT ?';
// the twin has three tablet stands, and the saved list puts the online tablets first, so the first three are enough
const STANDS = 3;

// an outage whose end nobody saw is closed with the time of its last failed check, and was open until this time (incidents.js savePast)
const ANSWERED_BY = "JSON_UNQUOTE(JSON_EXTRACT(evidence, '$.answeredBy')) >= ?";
const all = (sql, params) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || []))));
const ms = (v) => (v === null || v === undefined ? null : Math.round(Number(v)));
// one decimal, null for a part that was not read (no GPU, for example)
const pct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);

// the stretch asked for, or the reason it cannot be shown
function span(query, now = Date.now()) {
    const from = Number(query && query.from), to = Number(query && query.to);
    if (!Number.isFinite(from) || !Number.isFinite(to)) return { error: 'from and to must be times in milliseconds' };
    if (to <= from) return { error: 'to must be after from' };
    if (to - from > MAX_SPAN_MS) return { error: 'The stretch can be 24 hours at most' };
    if (to > now + MIN) return { error: 'to cannot be in the future' };
    if (from < now - MAX_AGE_MS) return { error: 'Only the last 8 days are kept' };
    return { from: Math.round(from), to: Math.round(Math.min(to, now)) };
}

// "start:ok,db:down" as saved by checksLog.js, back to the steps
const stepsOf = (text) => String(text || '').split(',').map((pair) => {
    const [key, state] = pair.split(':');
    return key ? { key, state: state || 'unknown' } : null;
}).filter(Boolean);

// JSON from a column, or null when it is missing or cannot be read. A column of the type JSON can come as an object already
function parse(text) {
    if (text === null || text === undefined) return null;
    if (typeof text === 'object') return text;
    try { return JSON.parse(text); } catch { return null; }
}

// a maintenance_snapshots row for the page. A part that was not read stays null, so the page can say "Not recorded
// then" instead of "none"
function snapOf(r) {
    const list = parse(r.tablets), walls = parse(r.walls);
    const known = r.tablets_known === null || r.tablets_known === undefined ? null : Number(r.tablets_known);
    return {
        t: ms(r.t),
        tablets: Array.isArray(list) && Number.isFinite(known) ? { online: Number(r.tablets_online) || 0, known, stands: list.slice(0, STANDS) } : null,
        open: r.meant_open === null || r.meant_open === undefined ? null : Number(r.meant_open) === 1,
        closedBy: r.closed_by || null,
        opensAt: ms(r.opens),
        display: r.display === '2d' || r.display === '3d' ? r.display : '',
        walls: walls && typeof walls === 'object' && !Array.isArray(walls) ? walls : null,
        // whether a failed check could open an incident then; null before migration 022 saved it
        alarms: ['on', 'detection-off', 'detector-off'].includes(r.alarms) ? r.alarms : null
    };
}

// the saved reason of each step (step_detail, from migration 018) added to the steps of a walk, and when the save
// step's test sign off ran (testedAt, read by impact.js). A save step that only could not save a photo says so as the live
// check does, because its box is the server PC and not the database (maintenanceVerdict.js)
function withReasons(steps, detail) {
    const reasons = {}, tested = {};
    (Array.isArray(detail) ? detail : []).forEach((d) => {
        if (!d || !d.key) return;
        reasons[d.key] = d.summary || '';
        if (typeof d.testedAt === 'string') tested[d.key] = d.testedAt;
    });
    return steps.map((s) => {
        const out = reasons[s.key] ? { ...s, summary: reasons[s.key] } : { ...s };
        if (s.key === 'save' && s.state === 'warn' && out.summary === PHOTO_FAILED) out.detail = { photo: true };
        return tested[s.key] ? { ...out, testedAt: tested[s.key] } : out;
    });
}

// When the answer of a visitor path check was there: its row has the time it began, and its steps ran one after another. A
// step saved without a time never ran or answered at once (the mail step, a save check used again). Only one that is down
// ran into its limit (runner.js). A check saved without any times counts each step for as long as it may take. The save
// step tries the photo folders beside the save for up to 5 s (saveCheck.js), and only the time of the save is kept
function walkKnownAt(t, steps, detail) {
    const took = new Map((Array.isArray(detail) ? detail : []).filter((d) => d && d.key).map((d) => [d.key, d.ms]));
    return steps.reduce((at, s) => {
        const ran = took.get(s.key), save = s.key === 'save', most = STEP_TIMEOUT_MS + 1000;
        if (s.state === 'skipped') return at;
        if (ran === undefined || (ran === null && s.state === 'down')) return at + (save ? GUARD_MS : most);
        return at + (save && s.state === 'warn' ? Math.max(ran, most) : ran || 0);
    }, t);
}

// What the events of an incident said at the time, one entry for each time it opened: its title and severity then, and when
// it got worse (with the title it had by then, since 27 Dec 2026). The row only keeps the worst and the newest. An outage, a
// restart or an update that was put back is written down after it was over (past). foundAt: when that was, for a database
// outage when a check reached the database again, for the others not known (null). spansOf decides when it was open, this only
// gives the words
function stretchesOf(events) {
    const out = [];
    let open = null;
    for (const e of [...(events || [])].sort((a, b) => a.id - b.id || 0)) {
        const d = e.detail || {};
        if (open && e.type === 'severity' && d.to) open.worse = (open.worse || []).concat({ at: e.t, severity: d.to, ...(d.title ? { title: d.title } : {}) });
        else if (open && e.type === 'resolved') {
            open.to = e.t;
            if (open.past) open.foundAt = d.reason !== 'database-back' ? null : d.endKnown === false ? timeOf(d.answeredBy) : open.to;
            open = null;
        } else if (e.type === 'opened' || e.type === 'reopened') {
            open = { from: e.t, to: null, title: d.title || null, severity: d.severity || null, ...(d.past === true ? { past: true, foundAt: null } : {}) };
            out.push(open);
        }
    }
    return out;
}

const WALKS_SQL = 'SELECT UNIX_TIMESTAMP(checked_at) * 1000 AS t, state, run_trigger, steps FROM maintenance_checks WHERE checked_at >= ? AND checked_at <= ? ORDER BY checked_at LIMIT ?';
const REASONS_SQL = 'SELECT UNIX_TIMESTAMP(checked_at) * 1000 AS t, step_detail FROM maintenance_checks WHERE checked_at >= ? AND checked_at <= ? AND step_detail IS NOT NULL ORDER BY checked_at LIMIT ?';
// The visitor path checks with the reasons of their steps, from the rows of these two
function walksOf(walks, reasons) {
    const detailAt = new Map((reasons || []).map((r) => [ms(r.t), parse(r.step_detail)]));
    return (walks || []).map((r) => {
        const t = ms(r.t), steps = stepsOf(r.steps), detail = detailAt.get(t);
        return { t, known: walkKnownAt(t, steps, detail), state: r.state, trigger: r.run_trigger, steps: withReasons(steps, detail) };
    });
}
const healthSql = (some) => `SELECT check_key, UNIX_TIMESTAMP(checked_at) * 1000 AS t, status, summary FROM health_check_results WHERE ${some ? 'check_key IN (?) AND ' : ''}checked_at >= ? AND checked_at <= ? ORDER BY checked_at LIMIT ?`;
const healthOf = (rows) => rows.map((r) => ({ key: r.check_key, t: ms(r.t), status: r.status, summary: r.summary || '' }));
// Only the path checks of a stretch. to: until when all of them are here, because the list has a limit. stepTimes: whether the
// reasons of their steps are here too
async function walksBetween(from, to, ask) {
    const params = [new Date(from), new Date(to), MAX_WALKS], [rows, reasons] = await Promise.all([ask(WALKS_SQL, params), ask(REASONS_SQL, params).catch(() => null)]);
    const walks = walksOf(rows, reasons);
    return { walks, to: walks.length < MAX_WALKS ? to : walks[walks.length - 1].t, stepTimes: reasons !== null };
}
// The same for the checks of System Health with these names
async function healthBetween(checks, from, to, ask) {
    const health = healthOf(await ask(healthSql(true), [checks, new Date(from), new Date(to), MAX_WALKS]));
    return { health, to: health.length < MAX_WALKS ? to : health[health.length - 1].t };
}

// A sign off that is not saved ('down', the database) and a photo that is not ('warn', the server PC) are one incident, and
// its row only keeps the newest state. The events hold the state as a severity (detector.js RULES.save). A critical one that
// changes writes no event: it takes the state of a longer row of failed checks (incidents.js mergeIncident), so that is
// counted from the saved checks. The live one counts in memory and begins again when the server restarts or the alarms are
// switched off, which no row says. The alarm looks after the check, so the stop of the check itself still has the old state.
// The title of its event has the number that the alarm counted (detector.js finding). The first ones can have run before the rows
// that are read, and a row from before the last start of the server is not one of them
const isSave = (r) => r.detector === 'path' && r.subject === 'save';
const savesAs = (state) => ({ state, title: (state === 'warn' ? RULES.save.warn : RULES.save).title });
const countOf = (title) => Number((/\((\d+) (?:checks in a row|failed check)\)$/.exec(title || '') || [])[1]) || 0;
function withSaveState(s, walks) {
    const checks = walks.map((w) => ({ at: w.known, step: w.steps.find((x) => x.key === 'save') })).filter((c) => c.step && c.step.state !== 'skipped');
    const worse = [];
    let now = s.severity === 'warn' ? 'warn' : 'down', critical = now === 'down', last = null, inRow = 0, longest = 0;
    const alarm = (title) => {
        const told = countOf(title);
        if (told) [last, inRow] = [now, told];
        longest = inRow;
    };
    for (const c of [...checks, { at: s.from, opened: true }, ...(s.worse || [])].sort((a, b) => a.at - b.at)) {
        if (c.opened) {
            alarm(s.title);
            continue;
        }
        if (c.severity) {
            worse.push({ ...savesAs('down'), ...c });
            [now, critical] = ['down', true];
            alarm(c.title);
            continue;
        }
        const state = c.step.state === 'down' ? 'down' : c.step.detail ? 'warn' : null;
        inRow = state === last ? inRow + 1 : 1;
        last = state;
        if (c.at > s.from && state && critical && inRow > longest) {
            longest = inRow;
            if (state !== now) worse.push({ at: c.at + 1, severity: 'critical', ...savesAs(state) });
            now = state;
        }
    }
    return { ...s, state: s.severity === 'warn' ? 'warn' : 'down', ...(worse.length ? { worse } : {}) };
}

// The stretches an incident was really open, oldest first, as [from, to] pairs (to is null while it is still open),
// from its opened, reopened and resolved events. A reopened incident keeps its first opening time and only its last
// closing time on the incidents row, so without these the playback shows it open through the hours it was resolved.
// An episode still open on the events but closed on the row ends at the row's closing time. null when the events
// give no episode (the page then uses the row's opening and closing times). The rule is episodes.actualEpisodes, the
// same one the reliability figures and the impact count use.
function spansOf(events, closedAt) {
    const out = actualEpisodes(events, Number.isFinite(closedAt) ? closedAt : null).map((ep) => [ep.start, ep.end]);
    return out.length ? out : null;
}

// the events of the incidents read that open, worsen or close one, by incident id, without who closed it and the note. When
// the cap is reached the last incident read may have lost some of its events, so it gets none and falls back to its row
async function episodeEvents(ids, past = null) {
    if (!ids.length) return { byId: new Map(), capped: false };
    const rows = await (past ? past.ask : all)(`SELECT id, incident_id, UNIX_TIMESTAMP(at) * 1000 AS t, type, JSON_REMOVE(detail, '$.by', '$.note') AS detail FROM incident_events WHERE incident_id IN (?) AND type IN ('opened', 'reopened', 'severity', 'resolved'${past ? ", 'verdict'" : ''}) ORDER BY incident_id, at, id LIMIT ?`, [ids, MAX_EPISODE_EVENTS]);
    const capped = rows.length >= MAX_EPISODE_EVENTS;
    const cut = capped && rows.length ? rows[rows.length - 1].incident_id : null;
    const byId = new Map();
    rows.forEach((r) => {
        if (r.incident_id === cut) return;
        if (!byId.has(r.incident_id)) byId.set(r.incident_id, []);
        byId.get(r.incident_id).push({ id: Number(r.id), t: ms(r.t), type: r.type, detail: parse(r.detail) });
    });
    return { byId, capped };
}

// saved: the reader of the saved feedback without a journey, which can wait 8 s when that table is locked. Only the incident file
// hands it in (impact.js), because the playback page shows none of it. journeys and readEpisodes are swapped in by the tests.
// past: the time around one sign off (trace/signOffPast.js), { ask, checks, until }. Its reads go through ask, and one that fails is
// null for its own part alone. Of System Health only these checks are read, which uses the index (check_key, checked_at). Faults
// that opened up to until are in it, each with its events and the start that its row holds. The PC readings are left out
async function load(from, to, { saved = null, journeys = twinFeed.between, readEpisodes = episodeEvents, past = null } = {}) {
    const ask = past ? past.ask : all, part = (read) => (past ? read.catch(() => null) : read);
    // The saved feedback without a journey first and the journeys after it: one that is saved between the two reads is then in
    // the journeys. The other way round it would be in neither. null when it cannot be read
    const alone = saved ? Promise.resolve().then(() => saved(from, to)).catch(() => null) : Promise.resolve();
    const [health, walks, incidents, load, traces, snaps, reasons] = await Promise.all([
        part(ask(healthSql(!!past), [...(past ? [past.checks] : []), new Date(from - LEAD_MS), new Date(to), MAX_HEALTH])),
        part(ask(WALKS_SQL, [new Date(from - LEAD_MS), new Date(to), MAX_WALKS])),
        part(ask("SELECT id, fingerprint, detector, kind, subject, severity, title, JSON_UNQUOTE(JSON_EXTRACT(evidence, '$.state')) AS state, JSON_UNQUOTE(JSON_EXTRACT(evidence, '$.since')) AS since, UNIX_TIMESTAMP(opened_at) * 1000 AS opened, UNIX_TIMESTAMP(resolved_at) * 1000 AS closed, verdict, UNIX_TIMESTAMP(verdict_at) * 1000 AS verdict_t, UNIX_TIMESTAMP(last_seen_at) * 1000 AS seen FROM incidents WHERE opened_at <= ? AND (resolved_at IS NULL OR resolved_at >= ?" + (past ? ' OR ' + ANSWERED_BY : '') + ') ORDER BY opened_at DESC LIMIT ?', [new Date(past ? past.until : to), new Date(from), ...(past ? [new Date(from).toISOString()] : []), MAX_INCIDENTS])),
        // a sample can be up to 10 minutes apart (the Hardware page setting); a table that cannot be read only loses the bars.
        // The average of a minute holds its last sample, so it has the time of that one
        past ? null : all('SELECT FLOOR(UNIX_TIMESTAMP(sampled_at) / 60) AS m, UNIX_TIMESTAMP(MAX(sampled_at)) * 1000 AS last, AVG(cpu_percent) AS cpu, AVG(memory_percent) AS mem, AVG(gpu_percent) AS gpu, AVG(disk_percent) AS disk FROM hardware_samples WHERE sampled_at >= ? AND sampled_at <= ? GROUP BY m ORDER BY m LIMIT ?', [new Date(from - 11 * MIN), new Date(to), MAX_LOAD]).catch(() => null),
        // the feedback received in the stretch, read on the twin feed's own small pool; null when it cannot be read, so
        // the page can tell "none received" from "not known"
        alone.then(() => journeys(from, to)).catch(() => null),
        // the snapshots and the step reasons only exist after migration 018: before it, or when they cannot be read,
        // the page keeps saying "Not recorded then" for those parts and the rest still plays
        // (a database without migration 022 is read without the alarms column)
        ask(SNAPS_SQL.replace('{alarms}', ', alarms'), [new Date(from - LEAD_MS), new Date(to), MAX_SNAPS])
            .catch((error) => (error && error.code === 'ER_BAD_FIELD_ERROR' ? ask(SNAPS_SQL.replace('{alarms}', ''), [new Date(from - LEAD_MS), new Date(to), MAX_SNAPS]) : null))
            .catch(() => null),
        ask(REASONS_SQL, [new Date(from - LEAD_MS), new Date(to), MAX_WALKS]).catch(() => null)
    ]);
    const walked = walksOf(walks, reasons);
    const shown = (incidents || []).filter((r) => !isTest(r));
    // events that cannot be read leave every incident on its row's times, as before
    const episodes = await readEpisodes(shown.map((r) => r.id), past).catch(() => null);
    const fb = traces === null ? null : onceEach(traces).map((r) => ({ ...r, t: r.received_at ? new Date(r.received_at).getTime() : null }))
        .filter((r) => Number.isFinite(r.t));
    // a stretch with more feedback than the read keeps is cut at the last one read, so the page can say so after it
    const cut = traces !== null && traces.length >= twinFeed.BETWEEN_MAX && fb.length ? fb[fb.length - 1].t : null;
    return {
        from,
        to,
        health: health && healthOf(health),
        walks: walks && walked,
        ...(past ? { stepTimes: reasons !== null } : {}), // how long each step of a path check took
        snaps: snaps === null ? null : snaps.map(snapOf),
        incidents: incidents && shown.map((r) => {
            const out = {
                id: r.id, detector: r.detector, kind: r.kind, subject: r.subject, severity: r.severity, title: r.title,
                openedAt: ms(r.opened), closedAt: ms(r.closed), verdict: r.verdict || null, verdictAt: ms(r.verdict_t),
                ...(isSave(r) && r.state ? { evidence: { state: r.state } } : {}) // of today, for a fault without its events
            };
            const events = episodes ? episodes.byId.get(r.id) : null, spans = spansOf(events, out.closedAt);
            // read, and there is none: the row was saved and its events were not (incidents.js savePast)
            if (!spans) return past && episodes ? { ...out, history: 'none' } : out;
            const stretches = stretchesOf(events);
            if (past) Object.assign(out, { events, since: timeOf(r.since), lastSeen: ms(r.seen) });
            return { ...out, spans, stretches: isSave(r) ? stretches.map((s) => withSaveState(s, walked)) : stretches };
        }),
        load: load === null ? null : load.map((r) => ({ t: ms(r.last), cpu: pct(r.cpu), mem: pct(r.mem), gpu: pct(r.gpu), disk: pct(r.disk) })),
        journeys: fb,
        ...(saved ? { saved: await alone } : {}),
        journeysCut: cut,
        capped: (traces !== null && traces.length >= twinFeed.BETWEEN_MAX) || (health || []).length >= MAX_HEALTH || walked.length >= MAX_WALKS || (incidents || []).length >= MAX_INCIDENTS || Boolean(episodes && episodes.capped)
    };
}

module.exports = { span, load, walksBetween, healthBetween, stepsOf, snapOf, withReasons, spansOf, MAX_SPAN_MS, MAX_AGE_MS, LEAD_MS };
// <Jun Kai end>
