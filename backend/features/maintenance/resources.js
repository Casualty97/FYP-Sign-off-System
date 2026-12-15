// Owner: Role 3, Jun Kai.
// The CPU, Memory, GPU and Disk lanes of the Maintenance timeline (GET /api/admin/maintenance/resources): the server
// PC readings that the Hardware page sampler saved (hardware_samples), one average and one peak per hour for the past
// 7 days. An hour with no saved reading is left out, so the page draws a gap there and never a made up value. A PC
// with no GPU source saves NULL for the GPU, so its GPU stays null in every hour.
// <Jun Kai start>
const db = () => require('../../core/db');

const HOUR = 3600000;
const SPAN_MS = 7 * 24 * HOUR;
// the timeline starts at a 3 hour block edge before the 7 days, so the answer reaches 3 hours further back
const LEAD_MS = 3 * HOUR;
const KEYS = ['cpu', 'memory', 'gpu', 'disk'];

const all = (sql, params) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || []))));
// one decimal, null for a reading that was not taken
const pct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v) * 10) / 10);

// the rows of the query below as hours, oldest first; an hour where no part was read is dropped
function hoursOf(rows) {
    return (Array.isArray(rows) ? rows : []).map((r) => {
        const out = { t: Math.round(Number(r.t)) * 1000, n: Number(r.n) || 0 };
        for (const k of KEYS) { out[k] = pct(r[k]); out[k + 'Max'] = pct(r[k + 'Max']); }
        return out;
    }).filter((h) => Number.isFinite(h.t) && h.n > 0 && KEYS.some((k) => h[k] !== null)).sort((a, b) => a.t - b.t);
}

async function load(now = Date.now()) {
    const from = Math.floor((now - SPAN_MS - LEAD_MS) / HOUR) * HOUR;
    const rows = await all(
        `SELECT FLOOR(UNIX_TIMESTAMP(sampled_at) / 3600) * 3600 AS t, COUNT(*) AS n,
                AVG(cpu_percent) AS cpu, MAX(cpu_percent) AS cpuMax, AVG(memory_percent) AS memory, MAX(memory_percent) AS memoryMax,
                AVG(gpu_percent) AS gpu, MAX(gpu_percent) AS gpuMax,
                AVG(disk_percent) AS disk, MAX(disk_percent) AS diskMax
         FROM hardware_samples WHERE sampled_at >= ? GROUP BY t ORDER BY t`,
        [new Date(from)]
    );
    return { from, to: now, hourMs: HOUR, hours: hoursOf(rows) };
}

module.exports = { load, hoursOf, SPAN_MS, LEAD_MS };
// <Jun Kai end>
