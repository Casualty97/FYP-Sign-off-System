// Owner: Role 3, Jun Kai.
// Can the server write into the archive folder? Windows says yes for every folder until a file is really written, so the saved
// folder and a new one are tested with a small file. For a typed folder only its drive is asked. A drive that hangs holds nobody up.
// <Jun Kai start>
const os = require('os');
const path = require('path');
const paths = require('../../core/paths');
const db = require('../../core/db');
const answerLimit = require('../../core/answerLimit');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');
const settingsStore = require('./visitorSettings');
const files = require('./visitorFiles');
const { disk, known, inJob, end, allBack, isBeside, minutes, timeOf, driveWords } = require('./silentDrive');

const LIMIT_MS = 5000;
const MB = 1024 * 1024;
const MIN_FREE = 50 * MB; // a run needs that much besides its own size
const WAIT_MS = 2 * 60 * 1000; // the archive of the timer: nobody waits for it, and a USB drive that sleeps needs up to 10 seconds
const silentWords = (ms = LIMIT_MS) => `did not answer within ${minutes(ms)}. ${ms < 60000 ? 'A drive that was asleep can need a moment, so try again.' : 'Look whether it is connected and switched on.'}`;
const formatSize = (bytes) => (bytes < MB ? `${Math.max(1, Math.round(bytes / 1024))} KB` : bytes < 1024 * MB ? `${(bytes / MB).toFixed(1)} MB` : `${(bytes / (1024 * MB)).toFixed(1)} GB`);
const AWAY = ['ENOENT', 'ENODEV', 'ENXIO', 'EIO', 'UNKNOWN']; // errors of a drive that is not there
const tooFull = (folder, free) => (free !== null && free < MIN_FREE ? `Only ${formatSize(free)} is free on the ${driveWords(folder)}. An archive needs at least ${MIN_FREE / MB} MB.` : null);
const targetOf = (folder) => (folder ? path.resolve(folder) : files.DEFAULT_FOLDER);
const savedTarget = () => targetOf(settingsStore.read().folder);

// One job at a time for each drive, and 5 seconds. Everybody after a job that hangs is told at once. That a drive which hangs holds one
// thread of the server and never more is the work of silentDrive.js, for every file call
const lanes = new Map(); // drive: { last, stuck, at }, at: the folder that is asked just now
// The other folders on the drive of the server have a second lane while one hangs there (isBeside)
function laneOf(folder) {
    const drive = files.driveOf(folder), lane = lanes.get(drive);
    return !lane || !lane.stuck || isBeside(folder, lane.at) ? drive : `${drive} 2`;
}
async function inTime(folder, work, limit = LIMIT_MS) {
    const name = laneOf(folder), lane = lanes.get(name) || { last: Promise.resolve(), stuck: false }, job = { began: false, over: false, folder };
    // whoever waited behind another folder names that one: his own was not asked
    const silent = () => Object.assign(known(folder, job) || new Error(`The ${driveWords(job.began ? folder : lane.at)} ${silentWords(job.began ? limit : undefined)}`), { late: true, began: job.began, limit: job.began ? limit : undefined });
    const answer = known(folder) || (lane.stuck && silent());
    if (answer) throw answer;
    lanes.set(name, lane);
    const turn = lane.last.then(() => { job.began = true; lane.at = folder; return job.over ? null : inJob(job, work); });
    lane.last = turn.catch(() => {}).then(() => allBack(job)).then(() => { job.over = true; lane.stuck = false; });
    let timer;
    // setImmediate: when the server itself stood still, an answer that is there by now still counts
    const late = new Promise((_, refuse) => { timer = setTimeout(() => setImmediate(() => { if (!job.over) { const why = silent(); lane.stuck = true; end(job); refuse(why); } }), limit).unref(); });
    return Promise.race([turn, late]).finally(() => clearTimeout(timer));
}

// Many folders: the drives side by side, the folders of one drive one after the other, so that each has its own
// 5 seconds. Gives a Map of the answers, without the folders that nobody knows about
async function askAll(folders, work) {
    const answers = new Map(), drives = Map.groupBy(new Set(folders), (folder) => files.driveOf(folder));
    await Promise.all([...drives.values()].map(async (same) => {
        for (const folder of same) await inTime(folder, () => work(folder)).then((answer) => answers.set(folder, answer), () => {});
    }));
    return answers;
}
const isGone = ({ code }) => ['ENOENT', 'ENOTDIR'].includes(code);

// What the page shows about the saved folder and the default one. Writes nothing. A \\server\share is refused by its text and never asked. forRun: a folder that
// was saved before the rule about names still gets its archives
async function look(folder, forRun = false) {
    const text = typeof folder === 'string' ? folder.trim() : '', target = targetOf(text);
    const refused = (problem) => ({ path: text || target, isDefault: !text, exists: false, writable: false, willCreate: false, freeBytes: null, totalBytes: null, problem });
    if (files.folderProblem(text)) return files.checkFolder(text);
    if (!forRun && files.nameProblem(text)) return refused(files.nameProblem(text));
    try {
        const report = await inTime(target, () => files.checkFolder(text));
        return { ...report, problem: report.problem || tooFull(target, report.freeBytes) };
    } catch (error) { return refused(error.message); }
}

// A folder that somebody typed. It only chooses one of the drives in the list of the server, and the disk is asked about that drive alone.
// So nobody can find out here which files and folders this PC has. The folder itself is asked for when it is saved. It can lead to another
// disk, so a full drive is no problem here
async function lookTyped(folder) {
    const text = typeof folder === 'string' ? folder.trim() : '';
    if (!text) return look('');
    const problem = files.folderProblem(text) || files.nameProblem(text), drive = problem ? null : files.allDrives().find((one) => one === files.driveOf(text)) || null;
    const report = { path: text, isDefault: false, drive, exists: null, writable: null, willCreate: null, freeBytes: null, totalBytes: null, problem };
    if (!drive) return { ...report, problem: problem || 'Choose a folder on a drive of this PC.' };
    try {
        const { bavail, blocks, bsize } = await inTime(drive, () => disk.statfs(drive));
        return { ...report, freeBytes: bavail * bsize, totalBytes: blocks * bsize };
    } catch (error) {
        // another error: the free room is not known, and that is no problem of the folder
        return { ...report, problem: error.late ? error.message : AWAY.includes(error.code) ? `The drive ${drive} cannot be reached (${error.code}). Connect it and try again, or choose a folder on another drive.` : null };
    }
}

// For staff. The code is for the person who looks after the kiosk
function whyNot(folder, { code = 'no code', message, late, limit, gone, link }) {
    if (late) return `it ${silentWords(limit)}`;
    if (gone) return message;
    if (link) return `${link} leads to a folder that is not there any more (${code}). Connect its drive or put that folder back, or choose another folder.`;
    if (code === 'EBUSY') return `another program has this folder or a file in it open (${code}). Close it and try again, or choose another folder.`;
    if (['EEXIST', 'ENOTDIR'].includes(code)) return `the path leads to a file and not to a folder (${code}). Choose another folder.`;
    if (code === 'ENOSPC') return `the drive is full (${code}). Make room on it, or choose a folder on another drive.`;
    if (code === 'CHANGED') return `a test file came back changed (${code}). The drive may be damaged, so choose a folder on another drive.`;
    if (AWAY.includes(code)) return `the drive cannot be reached (${code}). Connect it and try again, or choose another folder.`;
    if (path.parse(folder).root === folder) return `this is the drive itself (${code}). Choose a folder on the drive, for example ${path.join(folder, 'Archives')}.`;
    if (['EACCES', 'EPERM', 'EROFS'].includes(code)) return `it is not allowed to write, read and delete files there (${code}). Ask the person who looks after the kiosk to allow it, or choose another folder.`;
    return `something went wrong (${code}). Try again, or choose another folder.`;
}

// The real path. Also for a link whose target is gone, and for folders that are not there yet
async function realWay(folder, turns = 100) {
    const real = await disk.realpath(folder).catch(() => null), up = path.dirname(folder);
    if (real || up === folder || !turns) return real || folder;
    const above = await realWay(up, turns - 1), link = await disk.readlink(folder).catch(() => null);
    return link ? realWay(path.resolve(above, link), turns - 1) : path.join(above, path.basename(folder));
}

// The folders that are gone and still hold archive files, as the history says. unsure: its drive did not answer in time
// limit: how long somebody waits for the database. MySQL ends the question itself a little earlier, because after a connection that had to be
// closed the sign offs go without the save gate for a while. An archive waits as long as it takes
async function goneFolders(limit) {
    const sql = `SELECT ${limit ? `/*+ MAX_EXECUTION_TIME(${limit - 500}) */ ` : ''}DISTINCT folder FROM visitor_archives WHERE file_state = 'present' AND folder IS NOT NULL`;
    const rows = limit ? await new Promise((resolve, reject) => { answerLimit.ask(db.pool, sql, [], limit, (error, found) => (error ? reject(error) : resolve(found))); }) : (await db.pool.promise().query(sql))[0];
    const answers = await askAll(rows.map((row) => row.folder), async (folder) => (await disk.stat(folder).then(() => false, isGone) ? { folder, real: await realWay(folder) } : null));
    return rows.map(({ folder }) => (answers.has(folder) ? answers.get(folder) : { folder, real: path.resolve(folder), unsure: true })).filter(Boolean);
}

// The link in this path whose folder is gone, or null: a junction to a folder that was moved away
async function deadLink(folder) {
    for (let one = folder, up; (up = path.dirname(one)) !== one; one = up) {
        if (await disk.readlink(one).then(() => disk.stat(one)).then(() => false, ({ code, syscall }) => syscall === 'stat' && isGone({ code }))) return one;
    }
    return null;
}

// Before a run and for a test: makes the folder when it is not there, and tries a small file. An empty new folder in the place of one
// that was moved away would make its archive files look deleted, and the timer would write that into the history. Real paths are
// compared, because a folder can have a second name: a junction, a letter of subst, a short name
async function movedAway(target, gone) {
    const real = gone.length && await realWay(target);
    for (const one of gone) {
        if (!files.isInside(one.unsure ? target : real, one.real) || (one.unsure && await files.pathExists(one.folder))) continue;
        return `${one.folder} is not there any more, and it held archive files. Connect its drive or put the folder back, then try again. Or choose another folder.`;
    }
    return null;
}
async function prepare(target, gone, job = {}) {
    const moved = await movedAway(target, gone);
    if (moved) throw Object.assign(new Error(moved), { gone: true });
    if (job.over) return null;
    try { return await files.prepareFolder(target); } catch (error) {
        if (['EEXIST', 'ENOTDIR', 'ENOENT'].includes(error.code) && !job.over) error.link = await deadLink(target);
        throw error;
    }
}

// Writes a small file into the folder, reads it and deletes it. A system admin may choose any folder on a drive of this PC, so the server
// makes that folder and writes there, wherever its own account may. problem is for staff or
// null, place says that no archive may be there, folder and error are for note()
async function tryFolder(folder) {
    const target = targetOf(folder), name = files.nameProblem(folder);
    let place = null, made = false;
    if (name) return { problem: name };
    const gone = await goneFolders(LIMIT_MS).catch(() => null);
    if (!gone) return { problem: 'The folder could not be tested, because the database did not answer. Try again in a minute.' };
    try {
        const free = await inTime(target, async (job) => {
            place = await files.folderRealProblem(folder);
            if (place || job.over) return null;
            made = !await files.pathExists(target);
            return prepare(target, gone, job);
        });
        return place ? { problem: place, place: true } : { problem: tooFull(target, free), folder: target, made };
    } catch (error) {
        if (error.late && !error.began) return { problem: error.message }; // nothing was tried
        return { problem: error.late ? error.message : `The server could not use the folder ${target}: ${whyNot(target, error)}`, folder: target, error };
    }
}

// The last try to write into the saved folder. pc: backend/data can move to another PC, where it proves nothing
const noteFile = () => paths.dataFile('visitor-archive-folder.json');
let unwritten = null; // a try that could not be noted, so that an older note does not say Ready

const lastNote = () => unwritten || readJson(noteFile(), null) || {};

// stayed: a save was refused because of this folder, but the one from before could not be put back. That is said until the folder works or
// another one is saved, first with what to do and after the next failed try with its reason
const STAYED = 'The server refused this folder but could not put the old one back, so this one is saved now.';
function note({ folder, error, problem }, stayed = false) {
    const now = savedTarget(), last = lastNote(), at = new Date();
    const why = problem || (error ? `The server could not use the folder ${now}: ${whyNot(now, error)}` : null);
    const still = stayed || (why && last.stayed === true && last.folder === now && last.pc === os.hostname() && [now, undefined].includes(folder));
    if (folder !== now && !still) return;
    if (!why && !stayed) seen = { folder: now, problem: null, at: Date.now() }; // it worked just now
    unwritten = { folder: now, at: at.toISOString(), problem: stayed ? 'Choose another folder and save, or press Check folder for the reason.' : still ? `Last try on ${timeOf(at)}: ${why}` : error ? whyNot(now, error) : null, pc: os.hostname(), ...(still && { stayed: true }) };
    try {
        writeJsonAtomic(noteFile(), unwritten);
        unwritten = null;
    } catch (failed) { console.warn(`Visitor archive: the test of the folder was not noted (${failed.code || failed.message})`); }
}

// What the last look at the saved folder found, for "Needs you": it must not wake the drive every minute
let seen = null; // { folder, problem, failed, at }
const lastSeen = () => (seen && seen.folder === savedTarget() ? seen : null);
async function savedReport() {
    const folder = savedTarget(), report = await reportNow();
    seen = { folder, problem: report.problem, failed: report.failed && !report.moved, at: Date.now() };
    return report;
}

// The question of a run, without a write: a folder that was moved away with archive files is not made again, so no archive can start
async function movedNow(target) {
    try {
        const gone = await goneFolders(LIMIT_MS);
        return gone.length ? await inTime(target, () => movedAway(target, gone)) : null;
    } catch (error) { return error.late ? error.message : null; } // the page says itself that the database is away
}

// look() for the saved folder, with the last try. What the look finds now counts first, except for a folder that stayed
async function reportNow() {
    const { folder } = settingsStore.read(), target = targetOf(folder);
    const last = lastNote(), at = new Date(Date.parse(last.at));
    const counts = last.folder === target && last.pc === os.hostname() && at <= new Date() && [null, `${last.problem}`].includes(last.problem);
    const now = await look(folder), moved = now.problem || now.exists ? null : await movedNow(target);
    if (moved) return { ...now, problem: moved, saved: true, testedAt: null, failed: true, moved: true };
    const report = { ...now, saved: true, testedAt: counts && !last.problem ? at.toISOString() : null };
    if (counts && last.problem && last.stayed === true) return { ...report, failed: true, problem: `${STAYED} ${last.problem}` };
    if (report.problem || !counts || !last.problem) return report;
    return { ...report, failed: true, problem: `On ${timeOf(at)} the server could not use the folder ${target}: ${last.problem} Press Check folder to test it again.` };
}

// For files of the history: true, false, or null when nobody knows. Each folder is read once. For Windows A.zip and a.zip are one name
async function filesThere(list) {
    const plain = (name) => (process.platform === 'win32' ? name.toLowerCase() : name);
    const names = await askAll(list.filter(Boolean).map((file) => path.dirname(file)), (folder) => disk.readdir(folder).then((all) => new Set(all.map(plain)), (error) => { if (isGone(error)) return new Set(); throw error; }));
    return list.map((file) => (file ? names.has(path.dirname(file)) ? names.get(path.dirname(file)).has(plain(path.basename(file))) : null : false));
}
const folderThere = (folder, limit) => inTime(folder, () => files.pathExists(folder), limit);

module.exports = { LIMIT_MS, WAIT_MS, timeOf, MIN_FREE, formatSize, inTime, minutes, whyNot, goneFolders, prepare, look, lookTyped, tryFolder, note, savedReport, lastSeen, filesThere, folderThere, isBeside };
// <Jun Kai end>
