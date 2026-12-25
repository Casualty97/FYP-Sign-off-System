// Owner: Role 3, Jun Kai.
// Remembers from when on every admin action leaves an audit row on this PC (core/auditActions.js). Before that a missing
// row proves nothing, and the incident file says so. The admin server writes the time once, at its first start with those
// rows, in backend/data/audit-since.json.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('./paths');
const { readBytes, parseJson, writeJsonAtomic } = require('./jsonFile');

const FILE = path.join(paths.DATA, 'audit-since.json');

// The time in ms, or null when the file holds none. Throws when the file cannot be opened
function read(file) {
    const bytes = readBytes(file);
    try {
        const { since } = parseJson(bytes);
        return Number.isInteger(since) && since > 0 ? since : null;
    } catch { return null; }
}

// A time that is there is never changed. A damaged file gets the time of now: too late a time only says less than could
// be said. A file that cannot be opened can be a good one, so it is left alone
function start({ file = FILE, now = Date.now(), log = console } = {}) {
    try {
        if (read(file) !== null) return;
    } catch (error) {
        if (error.code !== 'ENOENT') { log.warn(`⚠️ backend/data/audit-since.json could not be read (${error.code})`); return; }
    }
    try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        writeJsonAtomic(file, { since: now }, { flush: true });
    } catch (error) { log.warn(`⚠️ backend/data/audit-since.json could not be saved (${error.code})`); }
}

// null: not known
function allSince(file = FILE) {
    try { return read(file); } catch { return null; }
}

module.exports = { start, allSince };
// <Jun Kai end>
const neverDefined = thisNameDoesNotExist;
