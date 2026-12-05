// Owner: Role 3, Jun Kai.
// The incident file on the Maintenance page: what changed in the 30 minutes before an incident opened (admin actions
// from audit_logs, and the warnings and errors the servers logged) and the hardware reading closest to that moment.
// changesOf and readingOf are pure and unit-tested in tests/unit/maintenanceIncidentFile.test.js.
// <Jun Kai start>
// loaded on first use, so the unit tests run without a database
const db = () => require('../../core/db');

const BEFORE_MS = 30 * 60 * 1000;
const MAX_ROWS = 12;
// a reading this long before the incident still counts as "at" it (the sampler takes one every few minutes)
const READING_MS = 15 * 60 * 1000;
// sign ins, views, downloads and refused tries change nothing on the kiosk
const NOISE = /^(LOGIN|LOGOUT|VIEW_|DOWNLOAD_|DATA_EXPORT_|PASSWORD_VERIFY)|_(DENIED|FAILED)$/;

// "HEALTH_SETTINGS_UPDATE" -> "Health settings update"
function words(action) {
    const text = String(action || '').toLowerCase().replace(/_/g, ' ').trim();
    return text ? text[0].toUpperCase() + text.slice(1) : 'An admin action';
}

// audit rows and log lines inside [fromMs, toMs], oldest first; the same log line many times is one row with its count
function changesOf(auditRows, logEvents, fromMs, toMs) {
    const inside = (ms) => Number.isFinite(ms) && ms >= fromMs && ms <= toMs;
    const rows = [];
    for (const row of auditRows || []) {
        const ms = new Date(row.created_at).getTime();
        if (!inside(ms) || NOISE.test(String(row.action || ''))) continue;
        rows.push({ ms, text: `${words(row.action)} by ${row.admin_username || 'an admin'}`, tag: 'Admin actions', times: 1 });
    }
    const lines = new Map();
    for (const event of logEvents || []) {
        const ms = Date.parse(event.at);
        if (!inside(ms)) continue;
        const text = String(event.message || '').slice(0, 200);
        const seen = lines.get(text);
        if (seen) { seen.times++; seen.ms = Math.max(seen.ms, ms); } else lines.set(text, { ms, text, tag: 'Server logs', times: 1 });
    }
    rows.push(...lines.values());
    return rows.sort((a, b) => a.ms - b.ms).slice(-MAX_ROWS)
        .map((r) => ({ at: new Date(r.ms).toISOString(), text: r.times > 1 ? `${r.text} (${r.times} times)` : r.text, tag: r.tag }));
}

// a hardware_samples row -> whole percentages, null for a part that was not read
function readingOf(row) {
    if (!row) return null;
    const pct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
    return { at: new Date(row.sampled_at).toISOString(), cpu: pct(row.cpu_percent), memory: pct(row.memory_percent), gpu: pct(row.gpu_percent), disk: pct(row.disk_percent) };
}

const all = (sql, params) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || []))));

// openedAt: when the incident opened; logEvents: the engine's saved warnings and errors. A table that cannot be read
// gives null for its part, so the page says it could not be read instead of "nothing changed".
async function fileFor(openedAt, logEvents) {
    const toMs = new Date(openedAt).getTime();
    if (!Number.isFinite(toMs)) throw new Error('the incident has no start time');
    const fromMs = toMs - BEFORE_MS;
    const [audit, samples] = await Promise.all([
        all('SELECT action, admin_username, created_at FROM audit_logs WHERE created_at >= ? AND created_at <= ? ORDER BY created_at DESC LIMIT 60', [new Date(fromMs), new Date(toMs)]).catch(() => null),
        all('SELECT sampled_at, cpu_percent, memory_percent, gpu_percent, disk_percent FROM hardware_samples WHERE sampled_at >= ? AND sampled_at <= ? ORDER BY sampled_at DESC LIMIT 1', [new Date(toMs - READING_MS), new Date(toMs + 60 * 1000)]).catch(() => null)
    ]);
    return {
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
        changes: audit === null ? null : changesOf(audit, logEvents, fromMs, toMs),
        reading: samples === null ? null : readingOf(samples[0])
    };
}

module.exports = { fileFor, changesOf, readingOf, BEFORE_MS };
// <Jun Kai end>
