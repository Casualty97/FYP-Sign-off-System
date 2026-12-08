// Owner: Role 3, Jun Kai.
// Restarts of the admin server by startAll.js for the anomaly detection (engine.js). When the admin server ends by
// itself, startAll.js starts it again (core/starter.js) and the new run reads that from the stop note
// (serverControl/runLog.js). The run keeps the restart here, in backend/data/starter-restarts.json, and a later check
// of the engine writes it as an incident that is already over. A restart only counts as a fix when a check saw the new
// run still up a minute after its start.
// <Jun Kai start>
const paths = require('../../core/paths');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');

const FILE_NAME = 'starter-restarts.json';
const HOLD_MS = 60 * 1000; // a server that was started again and still runs this long later works again
const MAX_RECORDS = 10;
const BORN_MS = Date.now() - process.uptime() * 1000; // when this program started

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);

function cleanRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const since = num(raw.since);
    const until = num(raw.until);
    if (since === null || until === null || until < since) return null;
    return {
        since, until,
        code: Number.isInteger(raw.code) ? raw.code : null,
        signal: typeof raw.signal === 'string' && raw.signal ? raw.signal.slice(0, 12) : null,
        attempts: Math.max(1, Math.min(99, Math.floor(num(raw.attempts) || 1))),
        stop: typeof raw.stop === 'string' ? raw.stop.slice(0, 400) : null,
        pid: Number.isInteger(raw.pid) ? raw.pid : null,
        held: raw.held === true
    };
}

// file: where the records are kept (a temp file in the tests). The file is read at every call, because the run log
// adds a record through its own copy while the engine may hold another one.
function createRestarts({ file = paths.dataFile(FILE_NAME) } = {}) {
    function load() {
        const saved = readJson(file, null);
        return (saved && Array.isArray(saved.records) ? saved.records : []).map(cleanRecord).filter(Boolean);
    }

    function save(records) {
        try { writeJsonAtomic(file, { records }); } catch (error) { console.warn(`[aiops] could not save ${FILE_NAME}: ${error.message}`); }
    }

    // the restart this run came from; pid: this program, so the engine can tell its own run from an earlier one
    function add(record, { pid = process.pid } = {}) {
        const clean = cleanRecord({ ...record, pid, held: false });
        if (!clean) return false;
        const records = load().filter((item) => item.since !== clean.since);
        records.push(clean);
        records.sort((a, b) => a.since - b.since);
        save(records.slice(-MAX_RECORDS));
        return true;
    }

    const pending = () => load().length > 0;

    // The records to write now, oldest first. The record of this run waits until the run has been up for a minute;
    // then it is marked held in the file, so a write that fails later cannot lose that. A record of an earlier run is
    // ready at once: when it was never marked held, that run stopped before a check saw it up for a minute.
    function ready({ nowMs, pid = process.pid, bornMs = BORN_MS }) {
        const records = load();
        const list = [];
        let changed = false;
        for (const record of records) {
            const own = record.pid === pid && record.until >= bornMs;
            if (own && !record.held) {
                if (nowMs - record.until < HOLD_MS) continue;
                record.held = true;
                changed = true;
            }
            list.push({ ...record });
        }
        if (changed) save(records);
        return list;
    }

    // one restart was written: it is not written again
    function written(record) {
        const records = load();
        const left = records.filter((item) => item.since !== record.since);
        if (left.length !== records.length) save(left);
    }

    return { add, pending, ready, written, read: load };
}

module.exports = { createRestarts, FILE_NAME, HOLD_MS, MAX_RECORDS };
// <Jun Kai end>
