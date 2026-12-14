// Owner: Role 3, Jun Kai.
// What the playback of the live twin can show for a past stretch of time (GET /api/admin/maintenance/playback): the
// saved System Health rows (health_check_results), the saved visitor path check walks (maintenance_checks), the
// incidents that were open in that time, the saved server PC readings (hardware_samples) and the feedback submissions
// received in it (submission_traces). The page works out the state at each moment (maintenancePlayback.js). Times go
// out as epoch milliseconds, the same as the System Health strip (health/history.js).
// <Jun Kai start>
const db = () => require('../../core/db');
const { isTest } = require('../aiops/fixes');
const twinFeed = require('../trace/twinFeed');

const MIN = 60000;
const HOUR = 60 * MIN;
const MAX_SPAN_MS = 24 * HOUR;
// the health history is kept for 7 days (healthRecorder.js), a day more allows a stretch that starts at its edge
const MAX_AGE_MS = 8 * 24 * HOUR;
// rows from before the stretch, so its first moment already has the newest mail login check (every 30 minutes)
const LEAD_MS = 90 * MIN;
// a day has about 3,000 health rows and 300 walks; the caps stop a broken table from filling the answer
const MAX_HEALTH = 8000;
const MAX_WALKS = 2000;
const MAX_INCIDENTS = 500;
// the server PC readings (hardware_samples) go out as one average a minute, so a day is at most 1,440 rows
const MAX_LOAD = 1600;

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

// journeys is swapped in by the tests
async function load(from, to, { journeys = twinFeed.between } = {}) {
    const [health, walks, incidents, load, traces] = await Promise.all([
        all('SELECT check_key, UNIX_TIMESTAMP(checked_at) * 1000 AS t, status, summary FROM health_check_results WHERE checked_at >= ? AND checked_at <= ? ORDER BY checked_at LIMIT ?', [new Date(from - LEAD_MS), new Date(to), MAX_HEALTH]),
        all('SELECT UNIX_TIMESTAMP(checked_at) * 1000 AS t, state, run_trigger, steps FROM maintenance_checks WHERE checked_at >= ? AND checked_at <= ? ORDER BY checked_at LIMIT ?', [new Date(from - LEAD_MS), new Date(to), MAX_WALKS]),
        all('SELECT id, fingerprint, detector, kind, subject, severity, title, UNIX_TIMESTAMP(opened_at) * 1000 AS opened, UNIX_TIMESTAMP(resolved_at) * 1000 AS closed, verdict, UNIX_TIMESTAMP(verdict_at) * 1000 AS verdict_t FROM incidents WHERE opened_at <= ? AND (resolved_at IS NULL OR resolved_at >= ?) ORDER BY opened_at DESC LIMIT ?', [new Date(to), new Date(from), MAX_INCIDENTS]),
        // a sample can be up to 10 minutes apart (the Hardware page setting); a table that cannot be read only loses the bars
        all('SELECT FLOOR(UNIX_TIMESTAMP(sampled_at) / 60) AS m, AVG(cpu_percent) AS cpu, AVG(memory_percent) AS mem, AVG(gpu_percent) AS gpu, AVG(disk_percent) AS disk FROM hardware_samples WHERE sampled_at >= ? AND sampled_at <= ? GROUP BY m ORDER BY m LIMIT ?', [new Date(from - 11 * MIN), new Date(to), MAX_LOAD]).catch(() => null),
        // the feedback received in the stretch, read on the twin feed's own small pool; null when it cannot be read, so
        // the page can tell "none received" from "not known"
        Promise.resolve().then(() => journeys(from, to)).catch(() => null)
    ]);
    const fb = traces === null ? null : traces.map((r) => ({ ...r, t: r.received_at ? new Date(r.received_at).getTime() : null }))
        .filter((r) => Number.isFinite(r.t));
    // a stretch with more feedback than the read keeps is cut at the last one read, so the page can say so after it
    const cut = traces !== null && traces.length >= twinFeed.BETWEEN_MAX && fb.length ? fb[fb.length - 1].t : null;
    return {
        from,
        to,
        health: health.map((r) => ({ key: r.check_key, t: ms(r.t), status: r.status, summary: r.summary || '' })),
        walks: walks.map((r) => ({ t: ms(r.t), state: r.state, trigger: r.run_trigger, steps: stepsOf(r.steps) })),
        incidents: incidents.filter((r) => !isTest(r)).map((r) => ({
            id: r.id, detector: r.detector, kind: r.kind, subject: r.subject, severity: r.severity, title: r.title,
            openedAt: ms(r.opened), closedAt: ms(r.closed), verdict: r.verdict || null, verdictAt: ms(r.verdict_t)
        })),
        load: load === null ? null : load.map((r) => ({ t: Number(r.m) * MIN, cpu: pct(r.cpu), mem: pct(r.mem), gpu: pct(r.gpu), disk: pct(r.disk) })),
        journeys: fb,
        journeysCut: cut,
        capped: (traces !== null && traces.length >= twinFeed.BETWEEN_MAX) || health.length >= MAX_HEALTH || walks.length >= MAX_WALKS || incidents.length >= MAX_INCIDENTS
    };
}

module.exports = { span, load, stepsOf, MAX_SPAN_MS, MAX_AGE_MS, LEAD_MS };
// <Jun Kai end>
