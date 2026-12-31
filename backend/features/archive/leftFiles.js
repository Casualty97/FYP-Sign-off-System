// Owner: Role 3, Jun Kai.
// An archive that is cut off (the server stops, the drive is pulled out) can leave an unfinished file with names, pledges and
// photos. When it is not sure that the file is gone, the row of the run says so (file_state LEFT), the page names the file and
// staff can delete it there. A finished zip with the same name can be the only copy of another archive, so only its own goes.
// <Jun Kai start>
const path = require('path');
const timers = require('timers'); // real time, also in the tests with a faster clock
const { execFile } = require('child_process');
const db = require('../../core/db');
const paths = require('../../core/paths');
const { patient } = require('./runLock');
const { disk, turn } = require('./silentDrive');

const LEFT = 'partial';
const LIMITS = { ownMs: 20 * 1000 }; // the tests wait shorter
const query = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
const zipOf = (row) => path.join(row.folder, row.file_name);
const refusal = (message, status = 409) => Object.assign(new Error(message), { status });
const rm = (file) => disk.rm(file, { maxRetries: 5 }); // Windows can hold a new file for a moment. No force: a file that is not there was not deleted

// Tells two drives apart that get the same letter one after the other
const placeOf = (folder) => disk.stat(folder).then((stat) => `${stat.dev}:${stat.ino}`, (error) => { if (error.late) throw error; return null; });

// What zipOwner.js reads, or only { late } when it has no answer after 20 seconds. Nobody waits for a program that cannot be stopped either
const ownerOf = (file) => new Promise((resolve) => {
    let timer, child;
    const done = (error, text) => { timers.clearTimeout(timer); try { resolve(error ? {} : JSON.parse(text)); } catch { resolve({}); } };
    try { child = execFile(process.execPath, [path.join(__dirname, 'zipOwner.js'), file], { windowsHide: true }, done); } catch { return resolve({}); } // too little memory
    timer = timers.setTimeout(() => { child.kill('SIGKILL'); child.unref(); done(null, '{"late":true}'); }, LIMITS.ownMs);
});

// own: whether the finished zip with this name is the one of this run. null: it cannot be read, so nobody knows. gone: no such file.
// late: the drive gave no answer
async function whose(row) {
    // the program has files of its own to wait for, but a drive that owes an answer is not asked by it either
    const { archiveId, createdAt, sum, gone = false, late = false } = await turn(row.folder, () => ownerOf(zipOf(row))).catch(() => ({ late: true }));
    if (!createdAt) return { gone, late, own: !!(sum && row.file_sha256 && sum.startsWith(row.file_sha256)) || null }; // damaged: its checksum file can tell it
    return { gone, late, own: archiveId === row.id && Math.abs(new Date(createdAt) - new Date(row.started_at)) <= 1000 }; // the row has no milliseconds
}
const isOwn = async (row) => (await whose(row)).own;

// What is in the folder of a run that did not finish: 'whole' (its zip was finished after all), 'unfinished', 'unknown' (a zip
// that cannot be read), 'other' (only the zip of another archive), 'missing', 'unreadable' (the folder is there, but nobody can
// look into it, like on a broken stick), or null when there is no such folder
async function look(row) {
    const names = await disk.readdir(row.folder).catch((error) => { if (error.late) throw error; return error.code === 'ENOENT' ? null : 'unreadable'; });
    if (!names || names === 'unreadable') return names;
    const zip = names.includes(row.file_name);
    const own = zip && await isOwn(row);
    if (own) return 'whole';
    if (names.includes(`${row.file_name}.partial`)) return 'unfinished';
    return own === null ? 'unknown' : zip ? 'other' : 'missing';
}

// Deletes the files of a run that did not finish. True when it is sure that none is left. sure(): asked when there was
// nothing to delete, because the files may be on another drive then. zipToo(): false when another server may have finished it, or when
// nobody waits for this any more
async function clear(row, sure, zipToo = () => true) {
    let deleted = false;
    const go = (file) => rm(file).then(() => { deleted = true; }, () => {});
    await go(`${zipOf(row)}.partial`);
    if (zipToo() && await isOwn(row) && zipToo()) {
        await go(zipOf(row));
        await rm(`${zipOf(row)}.sha256`).catch(() => {}); // it holds no visitor data
    }
    return ['missing', 'other'].includes(await look(row)) && (deleted || await sure());
}

// The data folder is never on a drive that is pulled out, so a file that is not there is gone
const inDataFolder = (folder) => !path.relative(paths.DATA, folder).startsWith('..') && !path.isAbsolute(path.relative(paths.DATA, folder));

// Deletes the unfinished file of a run. gone: the one at the page knows that it does not exist any more (the drive is broken,
// or somebody deleted it by hand). Nothing was deleted then, so the row says "none", and findForgotten() still finds the file
// later. log(): writes the line for the audit log
async function removeNow(id, gone, log) {
    const [row] = await query('SELECT * FROM visitor_archives WHERE id = ?', [id]);
    if (!row || row.file_state !== LEFT) throw refusal('Somebody else has changed this line of the history. Close this window and look at the history.');
    const left = await look(row);
    const away = `The unfinished file was not found in the folder ${row.folder}. Connect the drive that holds it, then open this window again.`;
    if (left === 'unknown') throw refusal(`The file ${row.file_name} in the folder ${row.folder} cannot be read, so it is not known to which archive it belongs. It was not deleted. Delete it by hand when you know what it is.`);
    if (gone) {
        if (left === 'unfinished' || left === 'whole') throw refusal('The file is in its folder now. Close this window and open it again.');
        await mark(id, { file_state: 'none' }, 'The history');
        return log();
    }
    if (left !== 'unfinished') throw refusal(away);
    await rm(`${zipOf(row)}.partial`).catch(({ code, message }) => { throw refusal(code === 'ENOENT' ? away : `The unfinished file could not be deleted (${code || message}). Another program may have it open. Try again in a minute.`); });
    log(); // it is gone, also when the history cannot be changed now
    return mark(id, { file_state: 'deleted', file_deleted_at: new Date() }, 'The unfinished file was deleted, but the history');
}

const turns = {}; // by run: two admins can press the button at the same moment
function remove({ id }, gone, log) {
    const mine = Promise.resolve(turns[id]).then(() => removeNow(id, gone, log));
    turns[id] = mine.catch(() => {});
    return mine;
}

const mark = (id, fields, what) => patient(() => query('UPDATE visitor_archives SET ? WHERE id = ?', [fields, id]))
    .catch(() => { throw refusal(`${what} could not be changed, because the database did not answer. Open this window again later.`, 503); });

let looking = false; // a drive that hangs must not collect one question after the other

// Runs that ended without a file, or whose file was deleted, while one is in their folder: from an older version, or from a
// drive that is back
async function findForgotten() {
    if (looking) return;
    looking = true;
    try {
        // taken: a zip with this name that cannot be read just now is more likely the one of that finished archive
        const rows = await query(`SELECT id, folder, file_name, file_sha256, started_at, EXISTS (SELECT 1 FROM visitor_archives p WHERE p.file_state = 'present' AND p.file_name = v.file_name) AS taken
            FROM visitor_archives v WHERE file_state IN ('none', 'deleted') AND status IN ('failed', 'interrupted') AND folder IS NOT NULL AND file_name IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM visitor_archives r WHERE r.file_name = v.file_name AND r.status NOT IN ('done', 'saved', 'failed', 'interrupted'))`, []);
        for (const row of rows) {
            const left = await look(row).catch((error) => { if (error.late) return null; throw error; }); // the folders on other drives are looked at all the same
            if (left === 'whole' || left === 'unfinished' || (left === 'unknown' && !row.taken)) await query("UPDATE visitor_archives SET file_state = ? WHERE id = ? AND file_state IN ('none', 'deleted')", [LEFT, row.id]);
        }
    } catch (error) {
        console.debug(`Visitor archive: no look for unfinished files (${error.code || error.message})`);
    } finally { looking = false; }
}

module.exports = { LEFT, LIMITS, whose, placeOf, clear, inDataFolder, look, remove, findForgotten };
// <Jun Kai end>
