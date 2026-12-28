// Owner: Role 3, Jun Kai.
// An archive that is cut off (the server stops, the drive is pulled out) can leave an unfinished file with names, pledges and
// photos. When it is not sure that the file is gone, the row of the run says so (file_state LEFT), the page names the file and
// staff can delete it there. Such a file is never the only copy: records are deleted only after their zip was finished.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const db = require('../../core/db');
const paths = require('../../core/paths');
const { patient } = require('./runLock');

const LEFT = 'partial';
const query = async (sql, params) => (await db.pool.promise().query(sql, params))[0];
const zipOf = (row) => path.join(row.folder, row.file_name);
const filesOf = (row) => [`${zipOf(row)}.partial`, zipOf(row), `${zipOf(row)}.sha256`];
const refusal = (message) => Object.assign(new Error(message), { status: 409 });

// Tells two drives apart that get the same letter one after the other
const placeOf = (folder) => fs.promises.stat(folder).then((stat) => `${stat.dev}:${stat.ino}`, () => null);

// The names of these files that are in the folder now, or null when nobody can look into it
async function namesThere(folder, files) {
    const names = await fs.promises.readdir(folder).catch(() => null);
    return names && files.map((file) => path.basename(file)).filter((name) => names.includes(name));
}

// Deletes the files of a run that did not finish. True when it is sure that none is left. sure(): asked when there was
// nothing to delete, because the files may be on another drive then
async function clear(folder, files, sure) {
    let deleted = false;
    for (const file of files) await fs.promises.rm(file).then(() => { deleted = true; }, () => {});
    const there = await namesThere(folder, files);
    return !!there && !there.length && (deleted || await sure());
}

// The data folder is never on a drive that is pulled out, so a file that is not there is gone
const inDataFolder = (folder) => !path.relative(paths.DATA, folder).startsWith('..') && !path.isAbsolute(path.relative(paths.DATA, folder));

// What the page has to know before staff delete it: 'whole' (the zip was finished after all), 'unfinished', or 'missing'
async function look(row) {
    const there = await namesThere(row.folder, filesOf(row));
    if (!there || !there.length) return 'missing';
    return there.includes(row.file_name) ? 'whole' : 'unfinished';
}

// Deletes what is left of a run. gone: the one at the page knows that the file does not exist any more (the drive is broken, or
// somebody deleted it by hand). Nothing was deleted then, so the row says "none", and findForgotten() still finds the file later
async function remove(row, gone) {
    const files = filesOf(row);
    const there = await namesThere(row.folder, files);
    if (!there || !there.length) {
        if (!gone) throw refusal(`The unfinished file is not in the folder ${row.folder} now. Connect the drive that holds it, then open this window again.`);
        return mark(row, { file_state: 'none' });
    }
    if (gone) throw refusal('The file is in its folder now. Close this window and open it again.');
    let code = '';
    for (const file of files) await fs.promises.rm(file, { force: true }).catch((error) => { code = error.code || error.message; });
    const still = await namesThere(row.folder, files);
    if (!still || still.length) throw refusal(`The unfinished file could not be deleted (${code || 'the folder does not answer'}). Another program may have it open. Try again in a minute.`);
    return mark(row, { file_state: 'deleted', file_deleted_at: new Date() });
}

const mark = (row, fields) => patient(() => query('UPDATE visitor_archives SET ? WHERE id = ?', [fields, row.id]))
    .catch(() => { throw Object.assign(new Error('The history could not be changed, because the database did not answer. Open this window again later.'), { status: 503 }); });

let looking = false; // a drive that hangs must not collect one question after the other

// Runs that ended without a file, while one is in their folder: from an older version, or from a drive that is back
async function findForgotten() {
    if (looking) return;
    looking = true;
    try {
        // a name that a finished archive has is the file of that archive
        const rows = await query(`SELECT id, folder, file_name FROM visitor_archives WHERE file_state = 'none' AND status IN ('failed', 'interrupted') AND folder IS NOT NULL
            AND file_name NOT IN (SELECT file_name FROM visitor_archives WHERE file_state = 'present' AND file_name IS NOT NULL)`, []);
        for (const row of rows) {
            if (await look(row) !== 'missing') await query("UPDATE visitor_archives SET file_state = ? WHERE id = ? AND file_state = 'none'", [LEFT, row.id]);
        }
    } catch (error) {
        console.debug(`Visitor archive: no look for unfinished files (${error.code || error.message})`);
    } finally { looking = false; }
}

module.exports = { LEFT, zipOf, filesOf, placeOf, clear, inDataFolder, look, remove, findForgotten };
// <Jun Kai end>
