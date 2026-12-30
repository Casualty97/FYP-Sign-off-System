// Owner: Role 3, Jun Kai.
// Where the photo of a stored path is. The archive that puts it into a zip and the delete that follows ask the same function, so
// a photo that the delete would find is never "already missing" for the archive. Nothing outside the uploads folder is looked for,
// read or deleted. The tests are in tests/unit/photosInTheZip.test.js.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { insideUploads, plainName } = require('../../core/photoFiles');

const TRIES = 3;
const WAIT_MS = 100;
const AWAY = 'its folder is not there', LINK = 'it is a link'; // why nobody knows, beside the codes of Windows
const NOT_THERE = new Set(['ENOENT', 'ENOTDIR', 'ENAMETOOLONG', 'ERR_INVALID_ARG_VALUE']); // no such file, or no name that a file can have

// the columns that show a photo, with their table and the folder of a path that is only a name
const COLUMNS = {
    photo_path: ['feedback', 'photos'],
    processed_photo_path: ['feedback', 'processed'],
    item_photo_path: ['lost_found_reports', 'lost-found']
};

// Two slashes in front: a folder of another PC. The disk is never asked about it, because the answer can take minutes
const onNetwork = (place) => /^[\\/]{2}/.test(place);

// 'photos/x.png', '/uploads/lost-found/x.png' -> absolute path inside uploads/, or null when it points anywhere else.
// where: path.win32 or path.posix in the tests
function resolveUploadPath(dbPath, where = path, uploads = paths.UPLOADS) {
    if (typeof dbPath !== 'string' || !dbPath.trim()) return null;
    let relative = dbPath.trim().replace(/\\/g, '/').replace(/^\/+/, '');
    if (relative.toLowerCase().startsWith('uploads/')) relative = relative.slice('uploads/'.length);
    const full = where.resolve(uploads, relative);
    const rel = where.relative(uploads, full);
    if (!rel || rel === '..' || rel.startsWith(`..${where.sep}`) || where.isAbsolute(rel)) return null;
    return full;
}

// The files that a stored path can mean, in the order in which they are looked for: the place that it names, then the photo of that
// name in the folder of the column (a full path from before the kiosk was moved, an address). A path that is only a name is in that
// folder. outside: the path leads out of uploads or to another PC
function placesOf({ column, path: stored }, where = path, uploads = paths.UPLOADS) {
    const [, folder] = COLUMNS[column];
    const inFolder = (name) => (plainName(name) ? resolveUploadPath(`${folder}/${plainName(name)}`, where, uploads) : null);
    const named = inFolder(stored) || resolveUploadPath(stored, where, uploads), today = inFolder(stored.split(/[\\/]/).pop());
    return { places: [...new Set([named, today].filter(Boolean))], outside: !named || onNetwork(stored.trim()) };
}

// Windows leaves out dots and spaces at the end of a name, so x.png. opens x.png
const realName = (file) => file.replace(/[. ]{1,20}$/, '');

// 'photos/x.png' for a file in uploads, as it stands in the manifest of an archive and in the notes of the delete, and back
const nameInUploads = (file) => path.relative(paths.UPLOADS, file).split(path.sep).join('/');
// null for anything that is not a name in uploads. insideUploads would take C:/x for a folder with that name in it
const fileInUploads = (name) => (typeof name === 'string' && !/^([a-z]:|[\\/])/i.test(name) ? insideUploads(name) : null);

// 'photos' for a file in one of the three folders, otherwise '': another folder can have the name of a visitor
const FOLDERS = Object.values(COLUMNS).map(([, name]) => name);
const folderOf = (file) => FOLDERS.find((name) => name === nameInUploads(file).split('/')[0].toLowerCase()) || '';

// { size } of a photo, {} when it is not there, { why } when nobody knows
async function look(file, tries) {
    for (let turn = 1; ; turn++) {
        try {
            const seen = await fs.promises.lstat(file);
            if (seen.isSymbolicLink()) return { why: LINK }; // it can lead anywhere
            return seen.isFile() ? { size: seen.size } : {};
        } catch (error) {
            if (NOT_THERE.has(error.code)) return {};
            if (turn >= tries) return { why: error.code || 'unknown error' };
        }
        // a drive that wakes up, or the other server that deletes it right now
        await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    }
}

// null when the folders of these places answer, otherwise { folder, why } of the one that does not: nobody knows what is in it
async function folderAway(places) {
    for (const folder of new Set(places.map(folderOf).filter(Boolean))) {
        const why = await fs.promises.stat(path.join(paths.UPLOADS, folder)).then((seen) => (seen.isDirectory() ? '' : AWAY), (error) => (error.code === 'ENOENT' ? AWAY : error.code || 'unknown error'));
        if (why) return { folder, why };
    }
    return null;
}

// The place of a path that leads out of uploads, as staff can be told it. Nobody looks there for a photo
const outsidePlace = (stored) => ({ outside: true, file: onNetwork(stored.trim()) ? stored.trim() : path.resolve(paths.UPLOADS, stored.trim()) });

// The photo of { column, path }, as one of three answers:
//   there    file and size
//   gone     sure: its folder answers and it is not in it. outside: its path leads out of uploads, where nobody looks
//   unread   nobody knows (why, folder). file: the place that gave no answer
async function findPhoto(photo, tries = TRIES) {
    const { places, outside } = placesOf(photo);
    for (const file of places) {
        const { size, why } = await look(file, tries);
        if (why) return { state: 'unread', why, folder: folderOf(file), file };
        if (size !== undefined) return { state: 'there', file, size };
    }
    const file = places.at(-1) || null;
    const away = await folderAway(places);
    if (away) return { state: 'unread', ...away, file };
    return { state: 'gone', ...(outside ? outsidePlace(photo.path) : { file }) };
}

const ROWS = 2000, FEW = 10;
// Every photo that the records name in a column: { path, created_at }, so many at a time, because a server has more to do. files: only
// these are looked for. A path always holds the name of its file, so for a few files MySQL leaves out the paths without one of their
// names. That is much less to read, and what is left is still looked at
async function* namedPhotos(query, column, files = []) {
    const names = files.length <= FEW ? files.map((file) => `%${path.basename(realName(file))}%`) : [];
    const only = names.length ? ` AND (${names.map(() => `${column} LIKE ?`).join(' OR ')})` : '';
    let id = 0, rows;
    do {
        rows = await query(`SELECT ${column} AS path, id, created_at FROM ${COLUMNS[column][0]} WHERE id > ? AND ${column} <> ''${only} ORDER BY id LIMIT ${ROWS}`, [id, ...names]);
        yield rows;
        if (rows.length) id = rows.at(-1).id;
    } while (rows.length === ROWS);
}

module.exports = { AWAY, LINK, COLUMNS, onNetwork, resolveUploadPath, placesOf, outsidePlace, findPhoto, folderOf, nameInUploads, fileInUploads, realName, namedPhotos };
// <Jun Kai end>
