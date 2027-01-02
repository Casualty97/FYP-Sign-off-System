// Owner: Role 3, Jun Kai.
// File helpers for the Visitor Data Archive: archive folder rules, upload paths, photo lists, entry names and CSV text (no database).
// <Jun Kai start>
const fs = require('fs');
const path = require('path');
const paths = require('../../core/paths');
const { disk } = require('./silentDrive');
const schedule = require('./visitorSchedule');
const { AWAY, LINK, resolveUploadPath, placesOf, findPhoto, nameInUploads, fileInUploads } = require('./photoPlace');
const { csvCell, toCsv } = require('../../core/csv'); // the same CSV files as everywhere

const DEFAULT_FOLDER = path.join(paths.DATA, 'archives');
const IS_WINDOWS = process.platform === 'win32';
const TEMPORARY_RETENTION = new Set(['temporary', '7days', '7day']);

const isTemporary = (value) => TEMPORARY_RETENTION.has(String(value || '').toLowerCase());

// The disk checks below take their turn (silentDrive.js), so a slow or missing drive never blocks the server. A drive that owes an answer is no "not there"
const pathExists = (target) => disk.stat(target).then(() => true, (error) => { if (error.late) throw error; return false; });

async function nearestExisting(target) {
    let current = path.resolve(target);
    while (!(await pathExists(current))) {
        const parent = path.dirname(current);
        if (parent === current) return null;
        current = parent;
    }
    return current;
}

// Real path even when the last folders do not exist yet (8.3 short names and links are resolved on the part that exists)
async function realPath(target) {
    const resolved = path.resolve(target);
    const existing = await nearestExisting(resolved);
    if (!existing) return resolved;
    const real = await disk.realpath(existing).catch((error) => { if (error.late) throw error; return existing; });
    return path.join(real, path.relative(existing, resolved));
}

function isInside(child, parent) {
    const rel = path.relative(IS_WINDOWS ? parent.toLowerCase() : parent, IS_WINDOWS ? child.toLowerCase() : child);
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

// The drive of a folder: a letter, or a share in the network. where: path.win32 in the tests
const driveOf = (folder, where = path) => where.parse(where.resolve(folder)).root.toUpperCase();
// Every drive that a PC can have. Linux has one tree
const allDrives = (windows = IS_WINDOWS) => (windows ? Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', (letter) => `${letter}:\\`) : ['/']);

// Read when called (the unit tests point paths.UPLOADS at a temp folder)
const servedFolders = () => [paths.FRONTEND, paths.ASSETS, paths.UPLOADS];

// Where an archive folder may not be: anywhere the web server serves without a login, or inside the app
function placeProblem(target, served, root, data) {
    if (served.some((dir) => isInside(target, dir))) return 'This folder is served by the web server without a login. Choose a folder outside the app.';
    if (isInside(target, root) && !isInside(target, data)) return 'Choose a folder outside the app folder, or use the default folder.';
    return null;
}

// The path text only (no disk access): returns a plain-English problem or null. '' means the default folder.
function folderTextProblem(folder) {
    if (typeof folder !== 'string') return 'Enter the folder as text.';
    const value = folder.trim();
    if (!value) return null;
    if (value.length > 400) return 'The folder path is too long (400 characters at most).';
    // \\server\share, \\?\ and \\.\ paths (and //server): the archive goes to a disk of this PC
    if (/^[\\/]{2}/.test(value)) return 'Choose a folder on this PC or on a drive plugged into it. Network folders are not supported.';
    if (!path.isAbsolute(value) || (IS_WINDOWS && !/^[a-zA-Z]:[\\/]/.test(value))) return 'Enter a full folder path, for example D:\\Visitor archives.';
    const rest = value.slice(path.parse(value).root.length);
    if (/[\u0000-\u001f]/.test(value) || (IS_WINDOWS && /[<>:"|?*]/.test(rest))) return 'The folder path contains characters that are not allowed.';
    return null;
}

// Windows drops a dot or a space at the end of a name and keeps names like NUL for itself, so the archive would go somewhere else.
// Only a look and a test ask this: a folder that was saved before this rule still works and must not stop the other settings
const badName = (name) => (/[. ]$/.test(name) && !/^\.\.?$/.test(name)) || /^(con|prn|aux|nul|(com|lpt)[1-9¹²³]) *(\.|$)/i.test(name);
function nameProblem(folder, windows = IS_WINDOWS) {
    const names = folder.split(/[\\/]+/).filter(Boolean);
    if (names.some((name) => name.length > 255)) return 'A folder name in this path is too long (255 characters at most).';
    return windows && names.some(badName) ? 'Windows allows no folder name that ends with a dot or a space, and no name like CON, NUL or COM1. Choose another name.' : null;
}

// Path rules without touching the disk (settings validation): the text, then the place of the folder as written
function folderProblem(folder) {
    const problem = folderTextProblem(folder);
    if (problem || !folder.trim()) return problem;
    return placeProblem(path.resolve(folder.trim()), servedFolders().map((dir) => path.resolve(dir)), path.resolve(paths.ROOT), path.resolve(paths.DATA));
}

// All the rules, with the place checked again on real paths (links, junctions and short names resolved)
async function folderRealProblem(folder) {
    const problem = folderProblem(folder);
    if (problem || !folder.trim()) return problem;
    const [target, root, data, ...served] = await Promise.all([folder.trim(), paths.ROOT, paths.DATA, ...servedFolders()].map(realPath));
    return placeProblem(target, served, root, data);
}

// What the Storage card shows about a folder; no side effects
async function checkFolder(folder) {
    const value = typeof folder === 'string' ? folder.trim() : '';
    const isDefault = value === '';
    const target = isDefault ? DEFAULT_FOLDER : value;
    const report = { path: target, isDefault, exists: false, writable: false, willCreate: false, freeBytes: null, totalBytes: null, problem: isDefault ? null : await folderRealProblem(folder) };
    if (report.problem) return report;
    const resolved = path.resolve(target);
    const existing = await nearestExisting(resolved);
    if (!existing) return { ...report, problem: 'This drive or folder does not exist.' };
    try {
        if (!(await disk.stat(existing)).isDirectory()) {
            return { ...report, problem: existing === resolved ? 'This path is a file, not a folder.' : 'Part of this path is a file, not a folder.' };
        }
        const canWrite = await disk.access(existing, fs.constants.W_OK).then(() => true, (error) => { if (error.late) throw error; return false; });
        report.exists = existing === resolved;
        if (report.exists) report.writable = canWrite;
        else report.willCreate = canWrite;
        const stats = await disk.statfs(existing);
        report.freeBytes = stats.bavail * stats.bsize;
        report.totalBytes = stats.blocks * stats.bsize;
    } catch (error) {
        if (error.late) throw error;
        return { ...report, problem: `The folder could not be checked (${error.code || error.message}).` };
    }
    if (report.exists && !report.writable) report.problem = 'The server cannot write to this folder.';
    else if (!report.exists && !report.willCreate) report.problem = 'The folder does not exist and cannot be created there.';
    return report;
}

// Before a run: create the folder, prove a file can be written, seen, read and removed, return the free bytes
async function prepareFolder(dir) {
    await disk.mkdir(dir, { recursive: true });
    const probe = path.join(dir, `.write-test-${process.pid}-${Date.now()}.tmp`);
    const clean = () => disk.rm(probe, { force: true, maxRetries: 5 });
    try {
        await disk.writeFile(probe, 'ok');
        const names = await disk.readdir(dir);
        if (!names.includes(path.basename(probe)) || String(await disk.readFile(probe)) !== 'ok') throw Object.assign(new Error('the test file came back changed'), { code: 'CHANGED' });
    } catch (error) { await clean().catch(() => {}); throw error; } // a full disk keeps an empty file
    await clean();
    const stats = await disk.statfs(dir);
    return stats.bavail * stats.bsize;
}

function photoEntryName(table, id, column, name) {
    const ext = path.extname(String(name || '')).slice(1).toLowerCase();
    const safeExt = /^[a-z0-9]{1,5}$/.test(ext) ? ext : 'bin';
    if (table === 'lost_found_reports') return `photos/lost-found/${id}.${safeExt}`;
    return `photos/feedback/${id}-${column === 'processed_photo_path' ? 'processed' : 'raw'}.${safeExt}`;
}

const WAIT_FOR = 20; // a photo that cannot be read is asked three times, but not every one of a whole broken drive

// Every photo path of the selected rows: which files exist, which go into the zip, which are missing (sure) and which could not be
// read (nobody knows). The sources go into the manifest: entry is the photo in the zip, file the one on the disk ('photos/x.png', null
// when none was found), leftOut: staff chose archives without photos, or the visitor agreed to temporary storage only, outside: none was
// found, and the path leads out of uploads. uncopied: the missing ones that should be in the zip, with the time of their record (at)
async function planPhotos(feedbackRows, lostFoundRows, includePhotos) {
    const wanted = [];
    for (const row of feedbackRows) {
        for (const column of ['photo_path', 'processed_photo_path']) {
            if (row[column]) wanted.push({ table: 'feedback', id: row.id, column, path: row[column], at: row.created_at, temporary: isTemporary(row.data_retention) });
        }
    }
    for (const row of lostFoundRows) {
        if (row.item_photo_path) wanted.push({ table: 'lost_found_reports', id: row.id, column: 'item_photo_path', path: row.item_photo_path, at: row.created_at, temporary: false });
    }
    const plan = { sources: [], photos: [], missing: [], uncopied: [], unread: [], onDisk: 0, onDiskBytes: 0, includedBytes: 0, temporaryTrimmed: 0 };
    let waited = 0;
    for (const { temporary, at, ...photo } of wanted) {
        const { state, file, size, why, folder, outside } = await findPhoto(photo, waited < WAIT_FOR ? undefined : 1);
        if (state === 'unread') waited++;
        const leftOut = !includePhotos || temporary;
        let entry = null;
        if (state === 'gone') { plan.missing.push(photo); if (!leftOut) plan.uncopied.push({ ...photo, at }); }
        else if (state === 'unread' && !leftOut) plan.unread.push({ ...photo, why, folder });
        else if (state === 'there') {
            plan.onDisk++;
            plan.onDiskBytes += size;
            if (!leftOut) {
                entry = photoEntryName(photo.table, photo.id, photo.column, file);
                plan.photos.push({ entry, file, size, of: { table: photo.table, id: photo.id } });
                plan.includedBytes += size;
            } else if (includePhotos) {
                plan.temporaryTrimmed++;
            }
        }
        plan.sources.push({ entry, ...photo, file: state !== 'gone' && (entry || leftOut) ? nameInUploads(file) : null, leftOut, ...(outside && { outside }) });
    }
    return plan;
}

// The photos that go with the records of a finished archive, by the manifest that was read out of its zip: the ones that are in the
// zip, and the ones that were left out on purpose. Each is one exact file, because a new search can find a photo that nobody copied.
// A file that is not in uploads is no photo of a kiosk and stays. outside: nothing is deleted, but staff are told when a photo is there.
// A version before 30 Dec 2026 wrote no file into the manifest: it had looked at one place only, and what was not there was missing
function photosToDelete({ photoSources = [], missingPhotos = [], entries = {} }) {
    const keyOf = ({ table, id, column }) => `${table}:${id}:${column}`, missing = new Set(missingPhotos.map(keyOf));
    return photoSources.flatMap((source) => {
        const older = source.file === undefined, place = older && resolveUploadPath(source.path);
        const file = older ? place && nameInUploads(place) : source.file;
        if (!source.entry && (older ? placesOf(source).outside : source.outside)) return [{ id: source.id, column: source.column, path: source.path, outside: true }];
        const goes = source.entry ? Object.hasOwn(entries, source.entry) : older ? !missing.has(keyOf(source)) : source.leftOut;
        return goes && fileInUploads(file) ? [{ id: source.id, column: source.column, path: source.path, file }] : [];
    });
}

const NO_RIGHTS = /^(EPERM|EACCES)$/;
const ROOM = 390; // a line of the history has 500 characters, with the words before and after this
// '' or, for each reason, how many photos could not be read, why, the first record and what staff can do. unread: { table, id, why, folder }
// of each. Reasons that do not fit any more are only counted
function unreadText(unread) {
    let text = '', more = 0;
    for (const same of Object.values(Object.groupBy(unread, ({ why }) => (NO_RIGHTS.test(why) ? 'rights' : why)))) {
        const [{ table, id, why }] = same, one = same.length === 1, them = one ? 'it' : 'them';
        const names = [...new Set(same.map(({ folder }) => (folder ? `uploads/${folder}` : 'uploads')))], single = names.length === 1;
        const folders = `the ${single ? 'folder' : 'folders'} ${names.join(', ').replace(/, ([^,]*)$/, ' and $1')}`;
        const [because, advice] = why === AWAY ? [`${folders} ${single ? 'is' : 'are'} not there`, `Connect its drive or put the ${single ? 'folder' : 'folders'} back, then try again.`]
            : NO_RIGHTS.test(why) ? [`the kiosk has no rights to read in ${folders} (${why})`, 'Somebody has to repair these rights on the kiosk PC first.']
                : why === 'EBUSY' ? [`another program has ${them} open (EBUSY)`, 'Try again in a minute.']
                    : why === LINK ? [`${one ? 'it is a link' : 'they are links'} and no photo`, `Look at ${them} in the uploads folder of the kiosk.`]
                        : [`the disk gave an error (${why})`, `Try again in a minute. When it says the same then, look at ${them} in the uploads folder of the kiosk.`];
        const told = `${same.length} ${one ? 'photo' : 'photos'} could not be read, because ${because}. ${one ? 'It' : 'The first one'} belongs to ${table === 'feedback' ? 'submission' : 'report'} ${id}. ${advice}`;
        if (text && text.length + told.length >= ROOM) more += same.length; else text += `${text && ' '}${told}`;
    }
    return more ? `${text} ${more} more could not be read for other reasons.` : text;
}

function archiveBaseName(now) {
    const stamp = schedule.toSgtDateTime(now);
    return `visitor-archive-${stamp.slice(0, 10)}-${stamp.slice(11, 13)}${stamp.slice(14, 16)}`;
}

// visitor-archive-YYYY-MM-DD-HHmm.zip, then -2, -3... when that name is on disk or already used by a history row.
// onDisk: the folder's file names when the caller has already read them (a run reads them with fs.promises)
function pickArchiveName(folder, now, taken = [], onDisk = null) {
    const used = new Set(taken.map((name) => String(name).toLowerCase()));
    const present = onDisk ? new Set(onDisk.map((name) => String(name).toLowerCase())) : null;
    const isOnDisk = (name) => (present ? present.has(name.toLowerCase()) : fs.existsSync(path.join(folder, name)));
    const base = archiveBaseName(now);
    for (let n = 1; n <= 500; n++) {
        const name = `${base}${n === 1 ? '' : `-${n}`}.zip`;
        if (used.has(name.toLowerCase())) continue;
        if ([name, `${name}.partial`, `${name}.sha256`].some(isOnDisk)) continue;
        return name;
    }
    throw new Error('Could not find a free archive file name.');
}

module.exports = {
    DEFAULT_FOLDER, allDrives, isTemporary, resolveUploadPath, folderTextProblem, folderProblem, folderRealProblem, checkFolder, prepareFolder,
    pathExists, isInside, driveOf, nameProblem, photoEntryName, planPhotos, photosToDelete, unreadText, pickArchiveName, csvCell, toCsv
};
// <Jun Kai end>
