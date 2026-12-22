// Owner: shared (lead: Role 3, Jun Kai).
// Small JSON file helpers: a read with a fallback, and a write that goes through a temp file + rename so a
// crash or a second server process never leaves a half-written settings file behind.
const fs = require('fs');

function readJson(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
        if (error.code !== 'ENOENT') console.error(`⚠️ Could not read ${file}: ${error.message}`);
        return fallback;
    }
}

const RENAME_MS = 300; // how long a rename that Windows refuses is tried again
// flush: the text is on the disk before the rename, so a power cut cannot leave the new name on an empty file
function writeJsonAtomic(file, data, { flush = false } = {}) {
    const tmp = `${file}.${process.pid}.tmp`;
    const dropTmp = () => { try { fs.unlinkSync(tmp); } catch { /* ignore */ } };
    try {
        fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { flush });
    } catch (error) {
        dropTmp(); // the disk is full: half a temp file helps nobody
        throw error;
    }
    // Windows refuses the rename while the other server has the file open for a read. A read is short, so five quick
    // tries before each pause get through where one try per pause can meet a read every time.
    const started = performance.now();
    for (let attempt = 0; ; attempt++) {
        try { fs.renameSync(tmp, file); return; }
        catch (error) {
            if (performance.now() - started >= RENAME_MS || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) { dropTmp(); throw error; }
            if (attempt % 5 === 4) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
        }
    }
}

module.exports = { readJson, writeJsonAtomic };
