// Owner: Role 3, Jun Kai.
// Reads what the investigation in an incident file counts (evidence.js): the incidents, the stored health rounds
// (health_check_results), the server PC readings as one average a minute (hardware_samples) and the admin actions
// (audit_logs), each from the last 90 days, and the older incidents that were still open in them. The result is kept for 10 minutes and shared by every incident file opened
// in that time. A table that cannot be read gives no investigation; the incident file still opens.
// <Jun Kai start>
const db = () => require('../../core/db');
const { isTest } = require('../aiops/fixes');
const evidence = require('./evidence');

const KEEP_MS = 10 * 60 * 1000;
// How far back the four tables are read, whatever the keep settings are. An incident from before that is not compared.
const READ_DAYS = 90;
const READ_MS = READ_DAYS * 24 * 60 * 60 * 1000;
// read a little further back, for the half hour before the oldest incident that is compared
const LEAD_MS = 2 * 60 * 60 * 1000;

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
async function read(query = all, now = Date.now()) {
    const from = [new Date(now - READ_MS - LEAD_MS)];
    const [incidents, health, minutes, audits] = await Promise.all([
        query('SELECT id, fingerprint, detector, kind, subject, title, evidence, verdict, UNIX_TIMESTAMP(opened_at) * 1000 AS opened, UNIX_TIMESTAMP(resolved_at) * 1000 AS closed FROM incidents WHERE opened_at >= ? OR resolved_at IS NULL OR resolved_at >= ?', [from[0], from[0]]),
        query('SELECT FLOOR(UNIX_TIMESTAMP(checked_at)) * 1000 AS t, check_key, status, latency_ms FROM health_check_results WHERE checked_at >= ?', from),
        query('SELECT FLOOR(UNIX_TIMESTAMP(sampled_at) / 60) AS m, AVG(cpu_percent) AS cpu, AVG(memory_percent) AS memory FROM hardware_samples WHERE sampled_at >= ? GROUP BY m', from),
        query('SELECT action, UNIX_TIMESTAMP(created_at) * 1000 AS t FROM audit_logs WHERE created_at >= ?', from)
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
const held = (now, id) => Boolean(kept) && now - keptAt < KEEP_MS && (id === null || (kept.readIds && kept.readIds.has(id)) || missed.has(id));
// whether data() would start a new read of the four tables (no kept answer for this id, and no read running to join)
const wouldRead = (now, id) => !held(now, id) && !reading;

async function data(now = Date.now(), id = null, reader = read) {
    if (held(now, id)) return kept;
    if (!reading) {
        reading = reader(undefined, now).then((result) => {
            kept = result;
            keptAt = now;
            missed = new Set();
            if (id !== null && !(result.readIds && result.readIds.has(id))) missed.add(id);
            return result;
        }).finally(() => { reading = null; });
    }
    return reading;
}

// The newest System Health result of the database (healthRecorder.latest), when it is recent enough to show the state
// now (maxAgeMs). An old result or none says nothing, so the history is read as before.
function databaseNow(now = Date.now(), recorder = require('../aiops/healthRecorder')) {
    const check = recorder.latest('database');
    const at = check ? Date.parse(check.at) : NaN;
    return Number.isFinite(at) && now - at <= recorder.maxAgeMs('database') ? check : null;
}

// While the database is slow (over 1 second, the card's amber) or down, reading 90 days of four tables would add to
// its load, so no new read starts. A kept read or one already running is still used. The answer says it was not read and why;
// it is never kept, so the next open after the database is quick again reads as usual.
function skipFor(now, id, check) {
    if (!check || (check.status !== 'warn' && check.status !== 'down') || !wouldRead(now, id)) return null;
    return { state: 'skipped', reason: check.status === 'down' ? 'database-down' : 'database-slow', at: check.at, ms: check.latencyMs };
}

// the investigation for one incident row (as incidents.js gives it), { state: 'too-old' } for one that opened before the
// days that are read, { state: 'skipped' } while the database is slow or down (skipFor), or null for a test incident or
// a failed read. dbCheck and reader: stand ins for databaseNow and read in the unit tests
async function forIncident(incident, { now = Date.now(), dbCheck = databaseNow, reader = read } = {}) {
    if (!incident || isTest(incident)) return null;
    if (new Date(incident.opened_at).getTime() < now - READ_MS) return { state: 'too-old', days: READ_DAYS };
    try {
        let check = null;
        try { check = dbCheck(now); } catch { check = null; }
        const skipped = skipFor(now, incident.id, check);
        if (skipped) return skipped;
        const row = {
            id: incident.id, detector: incident.detector, kind: incident.kind, subject: incident.subject,
            evidence: objectOf(incident.evidence), openedAt: new Date(incident.opened_at).getTime(), verdict: incident.verdict || null
        };
        const history = await data(now, incident.id, reader);
        // the control runs in steps first, so the server keeps answering while it counts; reportFor then reuses it
        await evidence.controlReady(evidence.familyOf(row), history);
        const report = evidence.reportFor(row, history);
        // how many days the counts cover: fewer than are read when the first stored health round is later, null without one
        return { ...report, days: report.from === null ? null : Math.min(READ_DAYS, Math.max(1, Math.floor((now - report.from) / (24 * 60 * 60 * 1000)))) };
    } catch (error) {
        console.error('[maintenance] investigation failed:', error.message);
        return null;
    }
}

function forget() { kept = null; keptAt = 0; missed = new Set(); }

module.exports = { forIncident, roundsOf, read, data, forget, databaseNow, KEEP_MS };
// <Jun Kai end>
