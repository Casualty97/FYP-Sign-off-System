// Owner: Role 3, Jun Kai.
// Where the photo of a stored path is. The archive that puts it into a zip and the delete that follows ask the same function, so
// a photo that the delete would find is never "already missing" for the archive. Nothing outside the uploads folder is asked,
// read or deleted. The tests are in tests/unit/photosInTheZip.test.js.
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { insideUploads, plainName } = require('../../core/photoFiles');

const TRIES = 3;
const WAIT_MS = 100;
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

// 'photos/x.png' for a file in uploads, as it stands in the manifest of an archive and in the notes of the delete, and back
const nameInUploads = (file) => path.relative(paths.UPLOADS, file).split(path.sep).join('/');
const fileInUploads = (name) => insideUploads(name);

// { size } of a photo, {} when it is not there, { why } when nobody knows
async function look(file, tries) {
    for (let turn = 1; ; turn++) {
        try {
            const seen = await fs.promises.lstat(file);
            if (seen.isSymbolicLink()) return { why: 'it is a link' }; // it can lead anywhere
            return seen.isFile() ? { size: seen.size } : {};
        } catch (error) {
            if (NOT_THERE.has(error.code)) return {};
            if (turn >= tries) return { why: error.code || 'unknown error' };
        }
        // a virus scanner or the other server can have it for a moment
        await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    }
}

// '' when the folders of these places answer, otherwise why nobody knows what is in them
async function foldersAway(folder, places) {
    const known = Object.values(COLUMNS).map(([, name]) => name);
    const folders = new Set([folder, ...places.map((place) => nameInUploads(place).split('/')[0].toLowerCase()).filter((name) => known.includes(name))]);
    for (const name of folders) {
        const why = await fs.promises.stat(path.join(paths.UPLOADS, name)).then((seen) => (seen.isDirectory() ? '' : 'ENOENT'), (error) => error.code || 'unknown error');
        if (why) return why === 'ENOENT' ? `the folder ${name} is not there` : why;
    }
    return '';
}

// The photo of { column, path }, as one of three answers:
//   there    file and size
//   gone     sure: its folder answers and it is not in it. outside: its path leads out of uploads, where nobody looks
//   unread   nobody knows (why). file: the place that gave no answer
async function findPhoto(photo, tries = TRIES) {
    const { places, outside } = placesOf(photo), [, folder] = COLUMNS[photo.column];
    for (const file of places) {
        const { size, why } = await look(file, tries);
        if (why) return { state: 'unread', why, file };
        if (size !== undefined) return { state: 'there', file, size };
    }
    const file = places.at(-1) || null;
    const why = file && await foldersAway(folder, places);
    if (why) return { state: 'unread', why, file };
    return outside ? { state: 'gone', outside, file: onNetwork(photo.path.trim()) ? photo.path.trim() : path.resolve(paths.UPLOADS, photo.path.trim()) } : { state: 'gone', file };
}

module.exports = { COLUMNS, onNetwork, resolveUploadPath, placesOf, findPhoto, nameInUploads, fileInUploads };
// <Jun Kai end>
