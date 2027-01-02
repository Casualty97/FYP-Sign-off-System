// Owner: Role 3, Jun Kai.
// Deletes photo files and says which of them are really gone, because a photo that is still there must never be counted as
// deleted. Used by the retention clean up, by the photos that belong to no sign off and by everything that deletes records.
// <Jun Kai start>
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { parseJson, writeJsonAtomic } = require('../../core/jsonFile');
const { COLUMNS, onNetwork, placesOf, outsidePlace, findPhoto, fileInUploads, namedPhotos } = require('./photoPlace');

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
const DELETE_MAX_MS = 10 * 60 * 1000; // a delete waits up to a minute for the saves of the kiosk, so it is long over by then
const OUTSIDE = 'outside the uploads folder';
// A folder that was made after the note is not the one that the photo was in (a kiosk that was moved without its photos, a folder that
// somebody renamed), so a photo that is missing there may lie somewhere else and come back: it stays in the note. After 90 days in the
// new folder it counts as gone, so every note ends. Whole milliseconds, because the time of the note has no parts of one
const NEW_FOLDER = 'its folder is a new one', NEW_FOR_MS = 90 * 24 * 60 * 60 * 1000;
function isNewFolder(file, since) {
    try { const made = Math.floor(fs.statSync(path.dirname(file)).birthtimeMs); return made > since && Date.now() - made < NEW_FOR_MS; } catch { return false; }
}
const notesFolder = () => path.join(paths.DATA, 'photos-to-delete');
const sameFile = (file) => file.toLowerCase(); // Windows and MySQL both take no notice of capitals

// { id, column, path } for every photo that these rows name. The path is exactly as it is stored, because the records are
// asked for it again: with a space taken away it would not be found, and the photo of a record that stays would go
const photosOf = (rows) => rows.flatMap((row) => Object.keys(COLUMNS)
    .filter((column) => /[^\\/.\s][^\\/]*$/.test(String(row[column] ?? ''))) // a path that ends with a folder ("photos/") names no photo
    .map((column) => ({ id: row.id, column, path: String(row[column]) })));

// Where the photo of a stored path is, or was (photoPlace.js). A photo of an archive has its exact file, the one that is in the zip.
// outside: the archive found none, because the path leads out of uploads. It is not looked for again: what turned up has no copy
const placeOf = async (photo) => (photo.outside ? outsidePlace(photo.path) : photo.file ? { file: fileInUploads(photo.file) } : findPhoto(photo, 1));

// Whether somebody can be told to delete this file outside uploads by hand: it is there, and it is a photo of a kiosk by its
// folder and its name. An older version stored a name as the request gave it, so the path can lead to any file of this PC
const isKioskPhoto = async (file) => /[\\/](?:photos|processed|lost-found)[\\/][^\\/]+\.(?:png|jpe?g|gif|webp)$/i.test(file)
    && (onNetwork(file) || fs.promises.access(file).then(() => true, () => false));

// Which of these files a record still shows, for example because the form was sent twice. Every record that stays is looked at with
// the search of the archive (photoPlace.js), because one photo can be stored in many ways: a text that is only compared misses some.
// When that search does not find the photo of a record, each file that its path can mean counts as shown: not sure, so it stays
async function stillShown(query, wanted) {
    if (!wanted.length) return new Set(); // without a name every path of the database would be read
    const asked = new Set(wanted.map(({ file }) => sameFile(file))), shown = new Set();
    for (const column of Object.keys(COLUMNS)) {
        for await (const rows of namedPhotos(query, column, wanted.map(({ file }) => file))) {
            for (const { path: stored } of rows) {
                const { places, outside } = placesOf({ column, path: stored });
                const mine = [...places, ...(outside ? [outsidePlace(stored).file] : [])].map(sameFile).filter((file) => asked.has(file));
                if (!mine.length) continue;
                const { state, file } = await findPhoto({ column, path: stored }, 1);
                for (const one of state === 'there' ? [sameFile(file)] : mine) shown.add(one);
            }
        }
    }
    return shown;
}

// '' when the note is on the disk, otherwise the code of the error. A write that fails leaves the older note, which names
// more photos and not fewer
function saveNote(note, photos) {
    try {
        if (!photos.length) { fs.rmSync(note, { force: true }); return ''; }
        fs.mkdirSync(path.dirname(note), { recursive: true });
        writeJsonAtomic(note, { photos }, { flush: true });
        return '';
    } catch (error) { return fs.existsSync(note) ? '' : error.code || 'unknown error'; }
}

// Deletes the photos that no record shows any more. A photo that another record shows goes with the last of them.
// deleted: how many went now. left: { id, file, why, again } of each one that is still there, again: it is in the note.
// running: the delete may not have come to the records yet, so a photo that is still shown stays in the note. since: when the note was made
async function deleteAll(query, note, photos, running = false, since = Infinity) {
    const byFile = new Map();
    const left = [];
    const waiting = [];
    for (const photo of photos) {
        const { file, outside } = await placeOf(photo);
        const key = sameFile(file);
        if (!byFile.has(key)) byFile.set(key, { file, outside, photos: [] });
        byFile.get(key).photos.push(photo); // two records can store the same photo in two ways, and both are asked for
    }
    const wanted = [...byFile.values()];
    let shown = null;
    let noAnswer = '';
    // without an answer nobody knows whether a record shows it, so nothing goes
    try { shown = await stillShown(query, wanted); } catch (error) { noAnswer = error.code || 'no answer from the database'; }
    let deleted = 0;
    for (let i = 0; i < wanted.length; i += AT_ONCE) {
        await Promise.all(wanted.slice(i, i + AT_ONCE).map(async ({ photos: same, file, outside }) => {
            const [{ id }] = same;
            if (shown && shown.has(sameFile(file))) { if (running) waiting.push(...same); return; }
            if (outside) { if (await isKioskPhoto(file)) left.push({ id, file, why: OUTSIDE }); return; }
            const wasThere = fs.existsSync(file), isNew = !wasThere && isNewFolder(file, since);
            if (!shown && !wasThere && !isNew && fs.existsSync(path.dirname(file))) return; // gone already
            const why = !shown ? noAnswer : isNew ? NEW_FOLDER : await deletePhoto(file);
            if (why) { left.push({ id, file, why }); waiting.push(...same); } else if (wasThere) deleted++;
        }));
    }
    const noted = !saveNote(note, waiting);
    return { deleted, left: left.map((photo) => ({ ...photo, again: noted && photo.why !== OUTSIDE })) };
}

const photosText = (n) => `${n} ${n === 1 ? 'photo' : 'photos'}`;
const reasonsOf = (left) => [...new Set(left.map(({ why }) => why))].join(', ');
const HELD = new Set(['EBUSY', 'EPERM', 'EACCES']); // these codes say nothing to staff, so they get words and a sentence of their own
const couldNot = (left, yet) => [true, false].map((held) => {
    const some = left.filter(({ why }) => HELD.has(why) === held);
    const words = held ? `, because another program may have ${some.length === 1 ? 'it' : 'them'} open` : '';
    return some.length ? `${photosText(some.length)} could not be deleted${yet}${words} (${reasonsOf(some)}).` : '';
}).filter(Boolean).join(' ');

// For the administrator: '' when every photo is gone. withPaths: only for the answer to the one who deletes, never for the
// log or the history of the archive, because a path holds the name of the visitor
function leftText(left, withPaths = false) {
    const [again, never] = [true, false].map((yes) => left.filter((photo) => photo.again === yes));
    const one = never.length === 1;
    const files = never.slice(0, 3).map((photo) => photo.file).join(', ') + (never.length > 3 ? ` and ${never.length - 3} more` : '');
    return [
        again.length && `${couldNot(again, ' yet')} The clean up tries again at every start of a server and every 6 hours.`,
        never.length && `${couldNot(never, '')} ${one ? 'It' : 'They'} will not be tried again, so somebody has to delete ${one ? 'it' : 'them'} by hand on the server PC${withPaths ? `: ${files}` : '.'}`
    ].filter(Boolean).join(' ');
}

let notNoted = ''; // the code of the last note that could not be written, told once and not again at every delete
// Call this before the records are deleted, with their rows: from then on a server that stops in the middle leaves the note.
// finish(query) deletes the photos after the records and gives { deleted, left, note }: note is the sentence for the
// administrator. A record that did not go keeps its photos, because it still shows them. cancel(): no record was deleted.
// After finish, answer() is the same sentence with the paths, and auditType('feedback') the type for the line in the audit log,
// "feedback:1 photo not deleted (EBUSY)": its column takes 50 characters.
const photosOfDeleted = (rows) => photosToGo(photosOf(rows));
// The same for an archive, with the list of its zip: { id, column, path, file or outside } of each (visitorFiles.js photosToDelete)
const photosOfArchive = (photos) => photosToGo(photos);

function photosToGo(photos) {
    const note = path.join(notesFolder(), `${Date.now()}-${crypto.randomBytes(4).toString('hex')}.json`);
    let left = [];
    if (photos.length) {
        const why = saveNote(note, photos);
        if (why && why !== notNoted) console.warn(`⚠️ The photos of deleted records cannot be noted (${why}). A photo that cannot be deleted with its record is not tried again until this is repaired`);
        notNoted = why;
    }
    return {
        cancel: () => saveNote(note, []),
        async finish(query) {
            const result = await deleteAll(query, note, photos);
            left = result.left;
            // the id of a record and never the name of the file, because that holds the name of the visitor. The words are the
            // same for one photo and for many, so the detection counts them as one kind of line
            if (left.length) console.warn(`⚠️ Photos of deleted records that are still there: ${left.length} (${reasonsOf(left)}), not tried again: ${left.filter((photo) => !photo.again).length}. The first one belonged to record ${left[0].id}`);
            return { deleted: result.deleted, left: left.length, note: leftText(left) };
        },
        answer: () => leftText(left, true),
        auditType: (type) => (left.length ? `${type}:${photosText(left.length)} not deleted (${reasonsOf(left).replace(OUTSIDE, 'outside')})`.slice(0, 50) : type)
    };
}

const unreadable = new Set(); // the notes that were told with their trouble, so each one is told once

// For the retention clean up: goes through the notes. A record that is there after all, because its delete was refused or an
// older database was put back, keeps its photo. Prints nothing: the clean up runs again and again
async function tryAgain(query) {
    const total = { deleted: 0, left: 0 };
    let names = [];
    try { names = await fs.promises.readdir(notesFolder()); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const name of names) {
        const note = path.join(notesFolder(), name);
        try {
            const photos = parseJson(await fs.promises.readFile(note)).photos
                .filter((photo) => photo && Object.hasOwn(COLUMNS, photo.column) && typeof photo.path === 'string' && (photo.file === undefined || fileInUploads(photo.file)));
            const since = parseInt(name, 10); // the name starts with its time
            const { deleted, left } = await deleteAll(query, note, photos, Date.now() - since < DELETE_MAX_MS, since);
            total.deleted += deleted;
            total.left += left.length;
        } catch (error) {
            // not there any more: the other server is done with it. Another ending: it is writing that file right now
            const why = error.code || 'damaged';
            if (why === 'ENOENT' || !name.endsWith('.json') || unreadable.has(`${name} ${why}`)) continue;
            unreadable.add(`${name} ${why}`);
            console.warn(`⚠️ A note of photos that still have to be deleted cannot be read (${why}), so these photos may stay. The notes are in the folder photos-to-delete of the data folder`);
        }
    }
    return total;
}

module.exports = { deletePhoto, photosOfDeleted, photosOfArchive, tryAgain };
// <Jun Kai end>
