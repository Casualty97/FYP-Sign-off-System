// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Saves what the playback of the live twin could not show before (migration 018), once per health round of
// aiops/healthRecorder.js: the tablets (count, name, last heartbeat, battery), whether the kiosk was meant to be open,
// the tree the wall screens were set to show, when each wall screen last loaded the leaves and whether a failed visitor
// path check could open an incident then (alarms, from migration 022). Only these fields are
// kept: no device id, network address or browser of a tablet. A part that cannot be read is saved as NULL, so the
// playback says "Not recorded then" instead of "none". Rows older than 8 days go, the same as maintenance_checks.
// rowOf, tabletsOf, wallsOf, openOf and cleanReason are pure and unit-tested in tests/unit/maintenanceSnapshots.test.js.
const db = () => require('../../core/db');
const clockCheck = require('../../core/clockCheck');

const KEEP_DAYS = 8;
const MAX_TABLETS = 20;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const INSERT_SQL = 'INSERT INTO maintenance_snapshots (taken_at, tablets_online, tablets_known, tablets, meant_open, closed_by, opens_at, display, walls, alarms) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)';
// a database without migration 022 still gets the rest of each snapshot
const INSERT_OLD_SQL = 'INSERT INTO maintenance_snapshots (taken_at, tablets_online, tablets_known, tablets, meant_open, closed_by, opens_at, display, walls) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)';
const ALARMS = ['on', 'detection-off', 'detector-off'];
const WALLS_SQL = 'SELECT kind, watching_since, last_load_at FROM twin_wall_screens';
let lastPrune = 0;
let warned = false;

const iso = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const ms = value instanceof Date ? value.getTime() : Date.parse(value);
    return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

// An address in a reason (a mail account, or a database login such as 'user'@'host') is never saved
function cleanReason(text, max = 120) {
    return String(text || '').slice(0, 400).replace(/[^\s@]*@\S*/g, '(address)').slice(0, max);
}

// The tablets part of a health round: null when the tablet check did not run or could not read the heartbeats (only a
// read that worked carries onlineWindowSeconds), else the counts and a short list, online tablets first
function tabletsOf(result) {
    const detail = result && result.detail;
    if (!detail || !Array.isArray(detail.devices) || !Number.isFinite(Number(detail.onlineWindowSeconds))) return null;
    const devices = detail.devices.filter((d) => d && typeof d === 'object');
    // online ones first (the check's order kept inside each group), so the cut never drops a tablet that was working
    const ordered = devices.filter((d) => d.online).concat(devices.filter((d) => !d.online));
    const list = ordered.slice(0, MAX_TABLETS).map((d, i) => {
        const battery = Number(d.battery_level);
        return {
            name: String(d.name || d.label || 'Tablet ' + (i + 1)).slice(0, 60),
            named: !!d.name, // staff gave it this name, so it is no phone of a visitor
            online: !!d.online,
            lastSeen: iso(d.last_seen),
            battery: d.battery_level !== null && d.battery_level !== undefined && Number.isFinite(battery) ? Math.max(0, Math.min(100, Math.round(battery))) : null,
            charging: d.charging === null || d.charging === undefined ? null : !!Number(d.charging)
        };
    });
    return { online: devices.filter((d) => d.online).length, known: devices.length, list };
}

// rows of twin_wall_screens -> { '2d': { watching_since, last_load_at } | null, '3d': ... }, null when not read
function wallsOf(rows) {
    if (!Array.isArray(rows)) return null;
    const walls = { '2d': null, '3d': null };
    for (const row of rows) {
        if (row && (row.kind === '2d' || row.kind === '3d')) walls[row.kind] = { watching_since: iso(row.watching_since), last_load_at: iso(row.last_load_at) };
    }
    return walls;
}

// serverControl/openState.work() -> { open: 1 | 0, by, opensAt }, null when it could not be worked out
function openOf(state) {
    if (!state || typeof state.open !== 'boolean') return null;
    if (state.open) return { open: 1, by: null, opensAt: null };
    const opensAt = iso(state.opensAt);
    return { open: 0, by: state.byAdmin ? 'admin' : (state.closedBy ? String(state.closedBy).slice(0, 80) : null), opensAt: opensAt ? new Date(opensAt) : null };
}

// one health round ({ at, results }) and the parts read beside it -> the values of INSERT_SQL
function rowOf(entry, { open = null, walls = null, display = null, alarms = null } = {}) {
    const results = (entry && entry.results) || [];
    const tablets = tabletsOf(results.find((r) => r && r.key === 'tablets'));
    const at = Date.parse(entry && entry.at);
    return [
        new Date(Number.isFinite(at) ? at : Date.now()),
        tablets ? tablets.online : null,
        tablets ? tablets.known : null,
        tablets ? JSON.stringify(tablets.list) : null,
        open ? open.open : null,
        open ? open.by : null,
        open ? open.opensAt : null,
        display === '2d' || display === '3d' ? display : null,
        walls ? JSON.stringify(walls) : null,
        ALARMS.includes(alarms) ? alarms : null
    ];
}

const run = (sql, params) => new Promise((resolve, reject) => db().run(sql, params, (err) => (err ? reject(err) : resolve())));
const all = (sql, params) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows))));

function readOpen() {
    try {
        return openOf(require('../serverControl/openState').work());
    } catch {
        return null;
    }
}

// the rule of the live page (runner.js alarms()): 'on', 'detection-off' or 'detector-off'
function readAlarms() {
    try {
        return require('./runner').alarms();
    } catch {
        return null;
    }
}

function readDisplay() {
    try {
        return require('../parameters/treeDisplay').activeTreeDisplayMode();
    } catch {
        return null;
    }
}

function report(error) {
    if (error.code === 'ER_NO_SUCH_TABLE' && !warned) {
        warned = true;
        console.warn('[maintenance] table maintenance_snapshots is missing: run npm run db:migrate');
        return;
    }
    console.debug(`[maintenance] snapshot not saved: ${error.code || error.message}`);
}

// Never throws: a snapshot that cannot be saved must not cost the health round its other work
async function save(entry, { now = Date.now } = {}) {
    try {
        const walls = await all(WALLS_SQL).then(wallsOf, () => null);
        const row = rowOf(entry, { open: readOpen(), walls, display: readDisplay(), alarms: readAlarms() });
        await run(INSERT_SQL, row).catch((error) => {
            if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
            return run(INSERT_OLD_SQL, row.slice(0, -1));
        });
        if (clockCheck.due(lastPrune, now(), PRUNE_EVERY_MS)) {
            lastPrune = now();
            await run('DELETE FROM maintenance_snapshots WHERE taken_at < UTC_TIMESTAMP() - INTERVAL ? DAY', [KEEP_DAYS]);
        }
        return true;
    } catch (error) {
        report(error);
        return false;
    }
}

module.exports = { save, rowOf, tabletsOf, wallsOf, openOf, cleanReason, KEEP_DAYS, MAX_TABLETS };
// <Jun Kai end>
