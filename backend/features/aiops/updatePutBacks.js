// Owner: Role 3, Jun Kai.
// Updates that the installer put back, for the anomaly detection (engine.js). When a new version fails during an update
// (Install-Kiosk.ps1), the installer puts the previous version back, and update-check.js (beside the installer) keeps
// a record of that here, in backend/data/update-putbacks.json. The next check of the engine writes it as an incident
// that is already over, so Maintenance and Diagnostics shows the put back.
// <Jun Kai start>
const paths = require('../../core/paths');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');

const FILE_NAME = 'update-putbacks.json';
const MAX_RECORDS = 10;
const CHECKS = ['pass', 'regression', 'not-compared', 'kept-failing', 'not-run']; // the results update-check.js gives

const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : null);
const text = (value, max) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : null);

// record: { since, until, from, to, check, summary, reason, tried, restored }, times in ms; since: when the update
// started; until: when the previous version was back; tried: its database changes had started; restored: the database
// was put back from the backup taken before the update
function cleanRecord(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const since = num(raw.since);
    const until = num(raw.until);
    if (since === null || until === null || since <= 0 || until < since) return null;
    return {
        since, until,
        from: text(raw.from, 20),
        to: text(raw.to, 20),
        check: CHECKS.includes(raw.check) ? raw.check : 'not-run',
        summary: text(raw.summary, 600),
        reason: text(raw.reason, 400),
        tried: raw.tried === true,
        restored: raw.restored === true
    };
}

// file: where the records are kept (a temp file in the tests). The file is read at every call, because the installer
// adds records while no server runs, and the engine only removes the ones it wrote.
function createPutBacks({ file = paths.dataFile(FILE_NAME) } = {}) {
    function load() {
        const saved = readJson(file, null);
        return (saved && Array.isArray(saved.records) ? saved.records : []).map(cleanRecord).filter(Boolean).sort((a, b) => a.since - b.since);
    }

    const pending = () => load().length > 0;

    // one put back was written: it is not written again
    function written(record) {
        const saved = readJson(file, null);
        const raw = saved && Array.isArray(saved.records) ? saved.records : [];
        const left = raw.filter((item) => num(item && item.since) !== record.since);
        if (left.length === raw.length) return;
        try { writeJsonAtomic(file, { records: left.slice(-MAX_RECORDS) }); } catch (error) { console.warn(`[aiops] could not save ${FILE_NAME}: ${error.message}`); }
    }

    return { pending, written, read: load };
}

module.exports = { createPutBacks, cleanRecord, FILE_NAME, MAX_RECORDS, CHECKS };
// <Jun Kai end>
