// Owner: shared (lead: Role 3, Jun Kai).
// Small JSON file helpers: a read with a fallback, and a write that goes through a temp file + rename so a
// crash or a second server process never leaves a half-written settings file behind.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto'); // <Jun Kai/>

// <Jun Kai start>
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const RENAME_MS = 300; // how long a rename that Windows refuses is tried again, and how long a read waits for one
const FRESH_MS = 5000; // a temp file older than this was left by a crash

// Is another process saving this file right now? Its temp file is still there, or the new file has its name by now.
function beingSaved(file) {
    const name = path.basename(file);
    let names;
    try { names = fs.readdirSync(path.dirname(file)); } catch { return false; }
    return names.some((other) => {
        if (other === name) return true;
        if (!other.startsWith(`${name}.`) || !other.endsWith('.tmp')) return false;
        try { return Math.abs(Date.now() - fs.statSync(path.join(path.dirname(file), other)).mtimeMs) < FRESH_MS; } catch { return true; } // renamed just now
    });
}

// Windows takes the old file away a moment before the new one gets its name (52 and 86 ms were measured on a busy PC). A
// file that is not there in that moment is not missing: this waits for it, and says whether it is there now.
function waitForSave(file) {
    const started = performance.now();
    while (!fs.existsSync(file)) {
        if (performance.now() - started >= RENAME_MS || !beingSaved(file)) return false;
        pause(5);
    }
    return true;
}

// The bytes of a file another process may be saving. Throws like readFileSync does. The read itself says whether the file
// is there: Windows can already list the new name while opening it still fails.
function readBytes(file) {
    const started = performance.now();
    for (;;) {
        try { return fs.readFileSync(file); }
        catch (error) { if (error.code !== 'ENOENT' || performance.now() - started >= RENAME_MS || !beingSaved(file)) throw error; }
        pause(5);
    }
}

// Notepad and Windows PowerShell can put a mark of three bytes (a BOM) in front of a good file
const parseJson = (bytes) => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));

function readJson(file, fallback) {
    try {
        return parseJson(readBytes(file));
    } catch (error) {
        // without the text of the JSON error: it quotes the file
        if (error.code !== 'ENOENT') console.error(`⚠️ Could not read ${file}: ${error.code || 'it is cut off or damaged'}`);
        return fallback;
    }
}

// flush: the text is on the disk before the rename, so a power cut cannot leave the new name on an empty file
function writeAtomic(file, content, { flush = false } = {}) {
    const tmp = `${file}.${process.pid}.tmp`;
    const dropTmp = () => { try { fs.unlinkSync(tmp); } catch { /* ignore */ } };
    try {
        fs.writeFileSync(tmp, content, { flush });
    } catch (error) {
        dropTmp(); // the disk is full: half a temp file helps nobody
        throw error;
    }
    // Windows refuses the rename while the file is open somewhere. A read by the other server is short, so many quick
    // tries before each pause mostly find the moment between two reads. Next to a program that reads the file without a
    // break, a save was still refused for a whole second now and then.
    const started = performance.now();
    for (let attempt = 0; ; attempt++) {
        try { fs.renameSync(tmp, file); return; }
        catch (error) {
            if (performance.now() - started >= RENAME_MS || !['EPERM', 'EBUSY', 'EACCES', 'EEXIST'].includes(error.code)) { dropTmp(); throw error; }
            if (attempt % 25 === 24) pause(10);
        }
    }
}

const sumOf = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const writeJsonAtomic = (file, data, options) => writeAtomic(file, JSON.stringify(data, null, 2), options);
// <Jun Kai end>

module.exports = { readJson, readBytes, parseJson, waitForSave, writeAtomic, writeJsonAtomic, sumOf, FRESH_MS };
