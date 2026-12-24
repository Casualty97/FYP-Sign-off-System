// Owner: Role 3, Jun Kai.
// Deletes photo files and says which of them are really gone, because a photo that is still there must never be counted as
// deleted. Used by the retention clean up, by the photos that belong to no sign off and by everything that deletes records.
// <Jun Kai start>
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { writeJsonAtomic } = require('../../core/jsonFile');
const { insideUploads, plainName } = require('../../core/photoFiles');
const { resolveUploadPath } = require('./visitorFiles');

const TRIES = 3;
const WAIT_MS = 100;

// null when the file is gone: deleted now, or not there any more. Otherwise the code of the error, and the file may still
// be there. The code is all that is passed on, because the text of the error holds the path with the visitor's name.
async function deletePhoto(file) {
    for (let attempt = 1; ; attempt++) {
        let code;
        try { await fs.promises.unlink(file); return null; } catch (error) { code = error.code || 'unknown error'; }
        // when the whole folder is missing (a drive that is not connected), nobody knows whether the photo is gone
        if (code === 'ENOENT') return fs.existsSync(path.dirname(file)) ? null : code;
        if (attempt === TRIES) return code;
        // the other server may be deleting the same photo right now, or a virus scanner is reading it
        await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    }
}

// ---- the photos of deleted records ----
// Once a record is gone, nothing leads to its photos any more. So the photos of a delete are written into a small file of
// their own first (a note, in backend/data/photos-to-delete), and leave it when they are gone. What stays in it is tried
// again by the retention clean up (tryAgain). Each delete has its own note, so the two servers never write the same list.

const AT_ONCE = 50;    // a photo that is held takes 200 ms, and a whole folder can be held
const IN_ONE_QUESTION = 500;
const DELETE_MAX_MS = 10 * 60 * 1000; // a delete waits up to a minute for the saves of the kiosk, so it is long over by then
const OUTSIDE = 'outside the uploads folder';
// the columns that show a photo, with their table and the folder of a path that is only a name
const COLUMNS = {
    photo_path: ['feedback', 'photos'],
    processed_photo_path: ['feedback', 'processed'],
    item_photo_path: ['lost_found_reports', 'lost-found']
};
const notesFolder = () => path.join(paths.DATA, 'photos-to-delete');
const sameFile = (file) => file.toLowerCase(); // Windows and MySQL both take no notice of capitals

// { id, column, path } for every photo that these rows name
const photosOf = (rows) => rows.flatMap((row) => Object.keys(COLUMNS)
    .filter((column) => String(row[column] ?? '').trim())
    .map((column) => ({ id: row.id, column, path: String(row[column]).trim() })));

// null when the path leads out of the uploads folder and its photo is not in the folder of the column either (a full path
// from before the kiosk was moved)
function fileOf({ column, path: stored }) {
    const [, folder] = COLUMNS[column];
    const inFolder = (name) => (plainName(name) ? insideUploads(`${folder}/${plainName(name)}`) : null);
    const file = inFolder(stored) || resolveUploadPath(stored);
    if (file) return file;
    const moved = inFolder(stored.split(/[\\/]/).pop());
    return moved && fs.existsSync(moved) ? moved : null;
}

// Which of these files a record still shows, for example because the form was sent twice. Asked in every way a path is stored
async function stillShown(query, wanted) {
    const names = [...new Set(wanted.flatMap(({ photo, file }) => {
        const inside = path.relative(paths.UPLOADS, file).split(path.sep).join('/');
        return [photo.path, inside, `uploads/${inside}`, `/uploads/${inside}`, path.basename(file)];
    }))];
    const shown = new Set();
    for (let i = 0; i < names.length; i += IN_ONE_QUESTION) {
        for (const [column, [table]] of Object.entries(COLUMNS)) {
            const rows = await query(`SELECT ${column} AS path FROM ${table} WHERE ${column} IN (?)`, [names.slice(i, i + IN_ONE_QUESTION)]);
            for (const row of rows) shown.add(sameFile(fileOf({ column, path: row.path }) || ''));
        }
    }
    return shown;
}

// Says whether the note is on the disk. A write that fails leaves the older note, which names more photos and not fewer
function saveNote(note, photos) {
    try {
        if (!photos.length) { fs.rmSync(note, { force: true }); return true; }
        fs.mkdirSync(path.dirname(note), { recursive: true });
        writeJsonAtomic(note, { photos }, { flush: true });
        return true;
    } catch { return fs.existsSync(note); }
}

// Deletes the photos that no record shows any more. A photo that another record shows goes with the last of them.
// deleted: how many went now. left: { id, why, again } of each one that is still there, again: it is in the note.
// running: the delete may not have come to the records yet, so a photo that is still shown stays in the note
async function deleteAll(query, note, photos, running = false) {
    const byFile = new Map();
    const left = [];
    const waiting = [];
    for (const photo of photos) {
        const file = fileOf(photo);
        if (file) byFile.set(sameFile(file), { photo, file });
        else left.push({ ...photo, why: OUTSIDE });
    }
    const wanted = [...byFile.values()];
    let shown = null;
    let noAnswer = '';
    // without an answer nobody knows whether a record shows it, so nothing goes
    try { shown = await stillShown(query, wanted); } catch (error) { noAnswer = error.code || 'no answer from the database'; }
    let deleted = 0;
    for (let i = 0; i < wanted.length; i += AT_ONCE) {
        await Promise.all(wanted.slice(i, i + AT_ONCE).map(async ({ photo, file }) => {
            if (shown && shown.has(sameFile(file))) { if (running) waiting.push(photo); return; }
            const wasThere = fs.existsSync(file);
            const why = shown ? await deletePhoto(file) : noAnswer;
            if (why) left.push({ ...photo, why });
            else if (wasThere) deleted++;
        }));
    }
    waiting.push(...left.filter(({ why }) => why !== OUTSIDE));
    const again = saveNote(note, waiting.map(({ id, column, path: stored }) => ({ id, column, path: stored })));
    return { deleted, left: left.map(({ id, why }) => ({ id, why, again: again && why !== OUTSIDE })) };
}

const photosText = (n) => `${n} ${n === 1 ? 'photo' : 'photos'}`;
const reasonsOf = (left) => [...new Set(left.map(({ why }) => why))].join(', ');

// For the administrator: '' when every photo is gone
function leftText(left) {
    const again = left.filter((photo) => photo.again);
    const never = left.filter((photo) => !photo.again);
    return [
        again.length && `${photosText(again.length)} could not be deleted yet (${reasonsOf(again)}). The clean up tries again at every start of a server and every 6 hours.`,
        never.length && `${photosText(never.length)} could not be deleted (${reasonsOf(never)}) and will not be tried again, so somebody has to delete ${never.length === 1 ? 'it' : 'them'} by hand on the server PC.`
    ].filter(Boolean).join(' ');
}

// Call this before the records are deleted, with their rows: from then on a server that stops in the middle leaves the note.
// finish(query) deletes the photos after the records and gives { deleted, left, note }: note is the sentence for the
// administrator. A record that did not go keeps its photos, because it still shows them. cancel(): no record was deleted.
function photosOfDeleted(rows) {
    const photos = photosOf(rows);
    const note = path.join(notesFolder(), `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`);
    saveNote(note, photos);
    return {
        cancel: () => saveNote(note, []),
        async finish(query) {
            const { deleted, left } = await deleteAll(query, note, photos);
            const text = leftText(left);
            // the id of a record and never the name of the file, because that holds the name of the visitor. The words are the
            // same for one photo and for many, so the detection counts them as one kind of line
            if (left.length) console.warn(`⚠️ Photos of deleted records that are still there: ${left.length} (${reasonsOf(left)}), not tried again: ${left.filter((photo) => !photo.again).length}. The first one belonged to record ${left[0].id}`);
            return { deleted, left: left.length, note: text };
        }
    };
}

// For the retention clean up: goes through the notes. A record that is there after all, because its delete was refused or an
// older database was put back, keeps its photo. Prints nothing: the clean up runs again and again
async function tryAgain(query) {
    const total = { deleted: 0, left: 0 };
    let names = [];
    try { names = await fs.promises.readdir(notesFolder()); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const name of names) {
        const note = path.join(notesFolder(), name);
        let photos;
        try {
            photos = JSON.parse(await fs.promises.readFile(note, 'utf8')).photos.filter((photo) => COLUMNS[photo.column] && typeof photo.path === 'string');
        } catch { continue; } // the other server is done with it, or is writing it right now
        const running = Date.now() - parseInt(name, 10) < DELETE_MAX_MS; // the name starts with its time
        const { deleted, left } = await deleteAll(query, note, photos, running);
        total.deleted += deleted;
        total.left += left.length;
    }
    return total;
}

module.exports = { deletePhoto, photosOfDeleted, tryAgain };
// <Jun Kai end>
