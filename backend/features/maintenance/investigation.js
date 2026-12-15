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

// rows of one health round share their checked_at; a follow-up database reading is stored alone and is not a round.
// A database found down has no answer time but is kept as dbDown, so "down" never reads as "not recorded".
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
        const down = Boolean(database) && database.status === 'down';
        return { at, dbMs: database && !down ? num(database.latency_ms) : null, dbDown: down };
    });
}

// query is the database read (a stand in for it in the unit tests). readIds holds every incident id the read saw.
async function read(query = all) {
    const [incidents, health, minutes, audits] = await Promise.all([
        query('SELECT id, fingerprint, detector, kind, subject, title, evidence, verdict, UNIX_TIMESTAMP(opened_at) * 1000 AS opened, UNIX_TIMESTAMP(resolved_at) * 1000 AS closed FROM incidents'),
        query('SELECT FLOOR(UNIX_TIMESTAMP(checked_at)) * 1000 AS t, check_key, status, latency_ms FROM health_check_results'),
        query('SELECT FLOOR(UNIX_TIMESTAMP(sampled_at) / 60) AS m, AVG(cpu_percent) AS cpu, AVG(memory_percent) AS memory FROM hardware_samples GROUP BY m'),
        query('SELECT action, UNIX_TIMESTAMP(created_at) * 1000 AS t FROM audit_logs')
    ]);
    const prepared = evidence.prepare({
        incidents: incidents.filter((row) => !isTest(row)).map((row) => ({
            id: row.id, detector: row.detector, kind: row.kind, subject: row.subject, title: row.title,
            evidence: objectOf(row.evidence), openedAt: num(row.opened), closedAt: num(row.closed), verdict: row.verdict || null
        })),
        rounds: roundsOf(health),
        minutes: minutes.map((row) => ({ at: Number(row.m) * 60000, cpu: num(row.cpu), memory: num(row.memory) })),
        audits: audits.map((row) => ({ at: num(row.t), action: row.action }))
    });
    prepared.readIds = new Set(incidents.map((row) => row.id));
    return prepared;
}

let kept = null;
let keptAt = 0;
let reading = null;
// ids a fresh read did not hold (deleted, or a test incident): read again once, not on every open
let missed = new Set();

// One read at a time; the ones asked for while it runs wait for the same answer. An incident opened after the kept
// read is not in it, so asking for its id reads the history again. now and reader are stand ins for the unit tests.
async function data(now = Date.now(), id = null, reader = read) {
    const fresh = kept && now - keptAt < KEEP_MS;
    const known = id === null || (kept && kept.readIds && kept.readIds.has(id)) || missed.has(id);
    if (fresh && known) return kept;
    if (!reading) {
        reading = reader().then((result) => {
            kept = result;
            keptAt = now;
            missed = new Set();
            if (id !== null && !(result.readIds && result.readIds.has(id))) missed.add(id);
            return result;
        }).finally(() => { reading = null; });
    }
    return reading;
}

// the investigation for one incident row (as incidents.js gives it), or null for a test incident or a failed read
async function forIncident(incident) {
    if (!incident || isTest(incident)) return null;
    try {
        const report = evidence.reportFor({
            id: incident.id, detector: incident.detector, kind: incident.kind, subject: incident.subject,
            evidence: objectOf(incident.evidence), openedAt: new Date(incident.opened_at).getTime(), verdict: incident.verdict || null
        }, await data(Date.now(), incident.id));
        return report;
    } catch (error) {
        console.error('[maintenance] investigation failed:', error.message);
        return null;
    }
}

function forget() { kept = null; keptAt = 0; missed = new Set(); }

module.exports = { forIncident, roundsOf, read, data, forget, KEEP_MS };
// <Jun Kai end>
