// Owner: Role 3, Jun Kai.
// The used disk space of the last 30 days, one average an hour. Every disk forecast starts from these points: the
// Hardware page and the dashboard at every forecast length, and the Maintenance page. The detector reads the same
// averages with its own query (aiops/engine.js), and forecast.diskForecast rounds both the same way.
// <Jun Kai start>
// loaded on first use, so the unit tests run without a database
const db = () => require('../../core/db');

const all = (sql, params) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows))));
const round1 = (x) => Math.round(Number(x) * 10) / 10;

// a reading from a time still to come (the clock was ahead once) is left out: it would pass as the newest one for days.
// { points: [{ t: ms, v: GB used }], totalGb: the newest disk size, or null before the first reading }
async function hourlyDisk(days = 30) {
    const rows = await all(
        `SELECT FLOOR(UNIX_TIMESTAMP(sampled_at) / 3600) * 3600 AS t, AVG(disk_used_gb) AS used, MAX(disk_total_gb) AS total
         FROM hardware_samples
         WHERE sampled_at >= UTC_TIMESTAMP() - INTERVAL ? SECOND AND sampled_at <= UTC_TIMESTAMP()
         GROUP BY t ORDER BY t`,
        [days * 86400]
    );
    const points = [];
    let totalGb = null;
    for (const row of rows || []) {
        if (row.used !== null && row.used !== undefined) points.push({ t: Number(row.t) * 1000, v: round1(row.used) });
        if (row.total !== null && row.total !== undefined) totalGb = round1(row.total);
    }
    return { points, totalGb };
}

module.exports = { hourlyDisk };
// <Jun Kai end>
