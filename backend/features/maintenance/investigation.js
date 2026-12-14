// Owner: Role 3, Jun Kai.
// Reads what the investigation in an incident file counts (evidence.js): the incidents, the stored health rounds
// (health_check_results), the server PC readings as one average a minute (hardware_samples) and the admin actions
// (audit_logs). The reads take a fraction of a second, so the result is kept for 10 minutes and shared by every
// incident file opened in that time. A table that cannot be read gives no investigation; the incident file still opens.
// <Jun Kai start>
const db = () => require('../../core/db');
const { isTest } = require('../aiops/fixes');
const evidence = require('./evidence');

const KEEP_MS = 10 * 60 * 1000;

const all = (sql, params = []) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || []))));
const num = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Number(v));
const objectOf = (v) => {
    if (v && typeof v === 'object') return v;
    try { return JSON.parse(v || 'null'); } catch { return null; }
};

// rows of one health round share their checked_at; a follow-up database reading is stored alone and is not a round
function roundsOf(rows) {
    const byAt = new Map();
    for (const row of rows) {
        const at = num(row.t);
        if (at === null) continue;
        if (!byAt.has(at)) byAt.set(at, []);
        byAt.get(at).push(row);
    }
    return [...byAt.entries()].filter(([, list]) => list.length > 1).map(([at, list]) => {
        const database = list.find((row) => row.check_key === 'database');
        return { at, dbMs: database && database.status !== 'down' ? num(database.latency_ms) : null };
    });
}

async function read() {
    const [incidents, health, minutes, audits] = await Promise.all([
        all('SELECT id, fingerprint, detector, kind, subject, title, evidence, UNIX_TIMESTAMP(opened_at) * 1000 AS opened, UNIX_TIMESTAMP(resolved_at) * 1000 AS closed FROM incidents'),
        all('SELECT FLOOR(UNIX_TIMESTAMP(checked_at)) * 1000 AS t, check_key, status, latency_ms FROM health_check_results'),
        all('SELECT FLOOR(UNIX_TIMESTAMP(sampled_at) / 60) AS m, AVG(cpu_percent) AS cpu, AVG(memory_percent) AS memory FROM hardware_samples GROUP BY m'),
        all('SELECT action, UNIX_TIMESTAMP(created_at) * 1000 AS t FROM audit_logs')
    ]);
    return evidence.prepare({
        incidents: incidents.filter((row) => !isTest(row)).map((row) => ({
            id: row.id, detector: row.detector, kind: row.kind, subject: row.subject, title: row.title,
            evidence: objectOf(row.evidence), openedAt: num(row.opened), closedAt: num(row.closed)
        })),
        rounds: roundsOf(health),
        minutes: minutes.map((row) => ({ at: Number(row.m) * 60000, cpu: num(row.cpu), memory: num(row.memory) })),
        audits: audits.map((row) => ({ at: num(row.t), action: row.action }))
    });
}

let kept = null;
let keptAt = 0;
let reading = null;

// one read at a time; the ones asked for while it runs wait for the same answer
async function data(now = Date.now()) {
    if (kept && now - keptAt < KEEP_MS) return kept;
    if (!reading) {
        reading = read().then((result) => { kept = result; keptAt = Date.now(); return result; }).finally(() => { reading = null; });
    }
    return reading;
}

// the investigation for one incident row (as incidents.js gives it), or null for a test incident or a failed read
async function forIncident(incident) {
    if (!incident || isTest(incident)) return null;
    try {
        const report = evidence.reportFor({
            id: incident.id, detector: incident.detector, kind: incident.kind, subject: incident.subject,
            evidence: objectOf(incident.evidence), openedAt: new Date(incident.opened_at).getTime()
        }, await data());
        return report;
    } catch (error) {
        console.error('[maintenance] investigation failed:', error.message);
        return null;
    }
}

function forget() { kept = null; keptAt = 0; }

module.exports = { forIncident, roundsOf, forget, KEEP_MS };
// <Jun Kai end>
