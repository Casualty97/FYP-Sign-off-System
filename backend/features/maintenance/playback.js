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
const { actualEpisodes } = require('../aiops/episodes');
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
// a day has about 3,000 health rows and 300 walks; the caps stop a broken table from filling the answer
const MAX_HEALTH = 8000;
const MAX_WALKS = 2000;
const MAX_INCIDENTS = 500;
// an incident has an opened event plus a reopened and a resolved one for each time it came back (14 at most on the
// kiosk PC by 16 Dec 2026), so 20 for each of the 500 incidents
const MAX_EPISODE_EVENTS = 10000;
// the server PC readings (hardware_samples) go out as one average a minute, so a day is at most 1,440 rows
const MAX_LOAD = 1600;
// a snapshot is taken every health round (every 300 s by default, about 288 a day); 2,000 still covers a day and the
// lead when healthEverySeconds is set as low as a minute (about 1,530 rows)
const MAX_SNAPS = 2000;
const SNAPS_SQL = 'SELECT UNIX_TIMESTAMP(taken_at) * 1000 AS t, tablets_online, tablets_known, tablets, meant_open, closed_by, UNIX_TIMESTAMP(opens_at) * 1000 AS opens, display, walls{alarms} FROM maintenance_snapshots WHERE taken_at >= ? AND taken_at <= ? ORDER BY taken_at LIMIT ?';
// the twin has three tablet stands, and the saved list puts the online tablets first, so the first three are enough
const STANDS = 3;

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

// JSON text from a column, or null when it is missing or cannot be read
function parse(text) {
    if (text === null || text === undefined) return null;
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
// step's test sign off ran (testedAt, read by impact.js)
function withReasons(steps, detail) {
    const reasons = {}, tested = {};
    (Array.isArray(detail) ? detail : []).forEach((d) => {
        if (!d || !d.key) return;
        reasons[d.key] = d.summary || '';
        if (typeof d.testedAt === 'string') tested[d.key] = d.testedAt;
    });
    return steps.map((s) => {
        const out = reasons[s.key] ? { ...s, summary: reasons[s.key] } : s;
        return tested[s.key] ? { ...out, testedAt: tested[s.key] } : out;
    });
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

// the opened, reopened and resolved events of the incidents read, by incident id. When the cap is reached the last
// incident read may have lost some of its events, so it gets none and falls back to its row's times
async function episodeEvents(ids) {
    if (!ids.length) return { byId: new Map(), capped: false };
    const rows = await all("SELECT id, incident_id, UNIX_TIMESTAMP(at) * 1000 AS t, type FROM incident_events WHERE incident_id IN (?) AND type IN ('opened', 'reopened', 'resolved') ORDER BY incident_id, at, id LIMIT ?", [ids, MAX_EPISODE_EVENTS]);
    const capped = rows.length >= MAX_EPISODE_EVENTS;
    const cut = capped && rows.length ? rows[rows.length - 1].incident_id : null;
    const byId = new Map();
    rows.forEach((r) => {
        if (r.incident_id === cut) return;
        if (!byId.has(r.incident_id)) byId.set(r.incident_id, []);
        byId.get(r.incident_id).push({ id: Number(r.id), t: ms(r.t), type: r.type });
    });
    return { byId, capped };
}

// saved, journeys and readEpisodes are swapped in by the tests
async function load(from, to, { saved = twinFeed.savedAlone, journeys = twinFeed.between, readEpisodes = episodeEvents } = {}) {
    // The saved feedback without a journey first and the journeys after it: one that is saved between the two reads is then in
    // the journeys. The other way round it would be in neither. null when it cannot be read
    const alone = Promise.resolve().then(() => saved(from, to)).catch(() => null);
    const [health, walks, incidents, load, traces, snaps, reasons] = await Promise.all([
        all('SELECT check_key, UNIX_TIMESTAMP(checked_at) * 1000 AS t, status, summary FROM health_check_results WHERE checked_at >= ? AND checked_at <= ? ORDER BY checked_at LIMIT ?', [new Date(from - LEAD_MS), new Date(to), MAX_HEALTH]),
        all('SELECT UNIX_TIMESTAMP(checked_at) * 1000 AS t, state, run_trigger, steps FROM maintenance_checks WHERE checked_at >= ? AND checked_at <= ? ORDER BY checked_at LIMIT ?', [new Date(from - LEAD_MS), new Date(to), MAX_WALKS]),
        all('SELECT id, fingerprint, detector, kind, subject, severity, title, UNIX_TIMESTAMP(opened_at) * 1000 AS opened, UNIX_TIMESTAMP(resolved_at) * 1000 AS closed, verdict, UNIX_TIMESTAMP(verdict_at) * 1000 AS verdict_t FROM incidents WHERE opened_at <= ? AND (resolved_at IS NULL OR resolved_at >= ?) ORDER BY opened_at DESC LIMIT ?', [new Date(to), new Date(from), MAX_INCIDENTS]),
        // a sample can be up to 10 minutes apart (the Hardware page setting); a table that cannot be read only loses the bars
        all('SELECT FLOOR(UNIX_TIMESTAMP(sampled_at) / 60) AS m, AVG(cpu_percent) AS cpu, AVG(memory_percent) AS mem, AVG(gpu_percent) AS gpu, AVG(disk_percent) AS disk FROM hardware_samples WHERE sampled_at >= ? AND sampled_at <= ? GROUP BY m ORDER BY m LIMIT ?', [new Date(from - 11 * MIN), new Date(to), MAX_LOAD]).catch(() => null),
        // the feedback received in the stretch, read on the twin feed's own small pool; null when it cannot be read, so
        // the page can tell "none received" from "not known"
        alone.then(() => journeys(from, to)).catch(() => null),
        // the snapshots and the step reasons only exist after migration 018: before it, or when they cannot be read,
        // the page keeps saying "Not recorded then" for those parts and the rest still plays
        // (a database without migration 022 is read without the alarms column)
        all(SNAPS_SQL.replace('{alarms}', ', alarms'), [new Date(from - LEAD_MS), new Date(to), MAX_SNAPS])
            .catch((error) => (error && error.code === 'ER_BAD_FIELD_ERROR' ? all(SNAPS_SQL.replace('{alarms}', ''), [new Date(from - LEAD_MS), new Date(to), MAX_SNAPS]) : null))
            .catch(() => null),
        all('SELECT UNIX_TIMESTAMP(checked_at) * 1000 AS t, step_detail FROM maintenance_checks WHERE checked_at >= ? AND checked_at <= ? AND step_detail IS NOT NULL ORDER BY checked_at LIMIT ?', [new Date(from - LEAD_MS), new Date(to), MAX_WALKS]).catch(() => null)
    ]);
    const detailAt = new Map((reasons || []).map((r) => [ms(r.t), parse(r.step_detail)]));
    const shown = incidents.filter((r) => !isTest(r));
    // events that cannot be read leave every incident on its row's times, as before
    const episodes = await readEpisodes(shown.map((r) => r.id)).catch(() => null);
    const fb = traces === null ? null : onceEach(traces).map((r) => ({ ...r, t: r.received_at ? new Date(r.received_at).getTime() : null }))
        .filter((r) => Number.isFinite(r.t));
    // a stretch with more feedback than the read keeps is cut at the last one read, so the page can say so after it
    const cut = traces !== null && traces.length >= twinFeed.BETWEEN_MAX && fb.length ? fb[fb.length - 1].t : null;
    return {
        from,
        to,
        health: health.map((r) => ({ key: r.check_key, t: ms(r.t), status: r.status, summary: r.summary || '' })),
        walks: walks.map((r) => ({ t: ms(r.t), state: r.state, trigger: r.run_trigger, steps: withReasons(stepsOf(r.steps), detailAt.get(ms(r.t))) })),
        snaps: snaps === null ? null : snaps.map(snapOf),
        incidents: shown.map((r) => {
            const out = {
                id: r.id, detector: r.detector, kind: r.kind, subject: r.subject, severity: r.severity, title: r.title,
                openedAt: ms(r.opened), closedAt: ms(r.closed), verdict: r.verdict || null, verdictAt: ms(r.verdict_t)
            };
            const spans = episodes ? spansOf(episodes.byId.get(r.id), out.closedAt) : null;
            return spans ? { ...out, spans } : out;
        }),
        load: load === null ? null : load.map((r) => ({ t: Number(r.m) * MIN, cpu: pct(r.cpu), mem: pct(r.mem), gpu: pct(r.gpu), disk: pct(r.disk) })),
        journeys: fb,
        saved: await alone,
        journeysCut: cut,
        capped: (traces !== null && traces.length >= twinFeed.BETWEEN_MAX) || health.length >= MAX_HEALTH || walks.length >= MAX_WALKS || incidents.length >= MAX_INCIDENTS || Boolean(episodes && episodes.capped)
    };
}

module.exports = { span, load, stepsOf, snapOf, withReasons, spansOf, MAX_SPAN_MS, MAX_AGE_MS, LEAD_MS };
// <Jun Kai end>
