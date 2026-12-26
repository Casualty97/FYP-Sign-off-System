// Owner: Role 3, Jun Kai.
// Can the server write into the archive folder? Windows says yes for every folder until a file is really written, so the saved
// folder and a new one are tested with a small file. A typed folder is only looked at. A drive that hangs holds nobody up.
// <Jun Kai start>
const fs = require('fs');
const os = require('os');
const path = require('path');
const paths = require('../../core/paths');
const db = require('../../core/db');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');
const settingsStore = require('./visitorSettings');
const files = require('./visitorFiles');

const LIMIT_MS = 5000;
const MB = 1024 * 1024;
const MIN_FREE = 50 * MB; // a run needs that much besides its own size
const SILENT = `did not answer within ${LIMIT_MS / 1000} seconds. A drive that was asleep can need a moment, so try again.`;
const formatSize = (bytes) => (bytes < MB ? `${Math.max(1, Math.round(bytes / 1024))} KB` : bytes < 1024 * MB ? `${(bytes / MB).toFixed(1)} MB` : `${(bytes / (1024 * MB)).toFixed(1)} GB`);
const tooFull = (folder, free) => (free !== null && free < MIN_FREE ? `Only ${formatSize(free)} is free on the drive of ${folder}. An archive needs at least ${MIN_FREE / MB} MB.` : null);
const targetOf = (folder) => (folder ? path.resolve(folder) : files.DEFAULT_FOLDER);
const savedTarget = () => targetOf(settingsStore.read().folder);

// One job at a time for each folder, and 5 seconds. A job on a drive that hangs holds one of the 4 threads that the server has for all
// its files. So everybody after it is told at once, and while 3 folders are stuck no other one is asked
const lanes = new Map(); // folder: { last, stuck }
async function inTime(folder, work) {
    const lane = lanes.get(folder) || { last: Promise.resolve(), stuck: false }, job = { began: false, over: false };
    const silent = () => Object.assign(new Error(`The folder ${folder} ${SILENT}`), { late: true, began: job.began });
    if (lane.stuck) throw silent();
    const others = [...lanes].filter(([, one]) => one.stuck).map(([name]) => name);
    if (others.length > 2) throw Object.assign(new Error(`The server still waits for an answer from ${others.join(', ')}. Try again in a minute.`), { late: true, began: false });
    lanes.set(folder, lane);
    const turn = lane.last.then(() => { job.began = true; return job.over ? null : work(job); });
    lane.last = turn.catch(() => {}).then(() => { job.over = true; lane.stuck = false; });
    let timer;
    // setImmediate: when the server itself stood still, an answer that is there by now still counts
    const limit = new Promise((_, refuse) => { timer = setTimeout(() => setImmediate(() => { if (!job.over) { job.over = lane.stuck = true; refuse(silent()); } }), LIMIT_MS).unref(); });
    return Promise.race([turn, limit]).finally(() => clearTimeout(timer));
}

// What the page shows about a folder. Writes nothing. A \\server\share is refused by its text and never asked
async function look(folder) {
    const text = typeof folder === 'string' ? folder.trim() : '', target = targetOf(text);
    if (files.folderTextProblem(text)) return files.checkFolder(text);
    try {
        const report = await inTime(target, () => files.checkFolder(text));
        return { ...report, problem: report.problem || tooFull(target, report.freeBytes) };
    } catch (error) { return { path: text || target, isDefault: !text, exists: false, writable: false, willCreate: false, freeBytes: null, totalBytes: null, problem: error.message }; }
}

// For staff. The code is for the person who looks after the kiosk
function whyNot(folder, { code = 'no code', message, late, gone }) {
    if (late) return `it ${SILENT}`;
    if (gone) return message;
    if (['EEXIST', 'ENOTDIR'].includes(code)) return `the path leads to a file and not to a folder (${code}). Choose another folder.`;
    if (code === 'ENOSPC') return `the drive is full (${code}). Make room on it, or choose a folder on another drive.`;
    if (['ENOENT', 'ENODEV', 'ENXIO', 'EIO', 'UNKNOWN'].includes(code)) return `the drive cannot be reached (${code}). Connect it and try again, or choose another folder.`;
    if (path.parse(folder).root === folder) return `this is the drive itself (${code}). Choose a folder on the drive, for example ${path.join(folder, 'Archives')}.`;
    if (['EACCES', 'EPERM', 'EROFS'].includes(code)) return `it is not allowed to write or delete files there (${code}). Ask the person who looks after the kiosk to allow it, or choose another folder.`;
    return `something went wrong (${code}). Try again, or choose another folder.`;
}

// Before a run and for a test: makes the folder when it is not there, and writes a small file. An empty new folder in the place of one
// that was moved away would make its archive files look deleted, and the timer would write that into the history
const keptFolders = async () => (await db.pool.promise().query("SELECT DISTINCT folder FROM visitor_archives WHERE file_state = 'present' AND folder IS NOT NULL"))[0].map((row) => row.folder);
async function prepare(target, kept) {
    for (const folder of kept) if (files.isInside(target, folder) && !(await files.pathExists(folder))) {
        throw Object.assign(new Error(`${folder} is not there any more, and it held archive files. Connect its drive or put the folder back, then try again. Or choose another folder.`), { gone: true });
    }
    return files.prepareFolder(target);
}

// Writes a small file into the folder and deletes it. Never for a path that comes straight from a request. problem is for staff or
// null, place says that no archive may be there, folder and error are for note()
async function tryFolder(folder) {
    const target = targetOf(folder);
    let place = null;
    const kept = await keptFolders().catch(() => null);
    if (!kept) return { problem: 'The folder could not be tested, because the database did not answer. Try again in a minute.' };
    try {
        const free = await inTime(target, async (job) => {
            place = await files.folderRealProblem(folder);
            return place || job.over ? null : prepare(target, kept);
        });
        return place ? { problem: place, place: true } : { problem: tooFull(target, free), folder: target };
    } catch (error) {
        if (error.late && !error.began) return { problem: error.message }; // nothing was tried
        return { problem: error.late ? error.message : `The server could not use the folder ${target}: ${whyNot(target, error)}`, folder: target, error };
    }
}

// The last try to write into the saved folder. pc: backend/data can move to another PC, where it proves nothing. next: the path of testNew()
const noteFile = () => paths.dataFile('visitor-archive-folder.json');
let unwritten = null; // a try that could not be noted, so that an older note does not say Ready

// The folder of a save, before it is saved. The path goes through a file of the server, and only what is read back is written into
async function testNew(folder) {
    let next;
    try {
        writeJsonAtomic(noteFile(), { ...readJson(noteFile(), {}), next: folder });
        ({ next } = readJson(noteFile(), {}));
    } catch { /* next stays empty */ }
    return next === folder ? tryFolder(next) : { problem: 'The folder could not be tested, because the server could not write into its own data folder. Try again in a minute.' };
}

function note({ folder, error }) {
    const now = savedTarget();
    if (folder !== now) return;
    unwritten = { folder: now, at: new Date().toISOString(), problem: error ? whyNot(now, error) : null, pc: os.hostname() };
    try {
        writeJsonAtomic(noteFile(), unwritten);
        unwritten = null;
    } catch (failed) { console.warn(`Visitor archive: the test of the folder was not noted (${failed.code || failed.message})`); }
}

// look() for the saved folder, with the last try. What the look finds now counts first
async function savedReport() {
    const { folder } = settingsStore.read(), target = targetOf(folder);
    const last = unwritten || readJson(noteFile(), null) || {}, at = new Date(Date.parse(last.at));
    const counts = last.folder === target && last.pc === os.hostname() && at <= new Date() && [null, `${last.problem}`].includes(last.problem);
    const report = { ...await look(folder), saved: true, testedAt: counts && !last.problem ? at.toISOString() : null };
    if (report.problem || !counts || !last.problem) return report;
    const when = at.toLocaleString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
    return { ...report, failed: true, problem: `On ${when} the server could not use the folder ${target}: ${last.problem} Press Check folder to test it again.` };
}

// For files of the history: true, false, or null when nobody knows. Each folder is read once, one after the other, and none after
// one that did not answer: old folders are often on the same drive
async function filesThere(list) {
    const names = new Map(list.filter(Boolean).map((file) => [path.dirname(file), null]));
    for (const folder of names.keys()) {
        try { names.set(folder, new Set(await inTime(folder, () => fs.promises.readdir(folder)))); } catch ({ code, late }) {
            if (late) break;
            if (['ENOENT', 'ENOTDIR'].includes(code)) names.set(folder, new Set());
        }
    }
    return list.map((file) => Boolean(file) && names.get(path.dirname(file)) && names.get(path.dirname(file)).has(path.basename(file)));
}
const folderThere = (folder) => inTime(folder, () => files.pathExists(folder)).catch(() => false);

module.exports = { MIN_FREE, formatSize, keptFolders, prepare, look, tryFolder, testNew, note, savedReport, filesThere, folderThere };
// <Jun Kai end>
