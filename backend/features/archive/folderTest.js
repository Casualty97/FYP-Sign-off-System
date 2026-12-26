// Owner: Role 3, Jun Kai.
// Can the server write into the archive folder? Windows says yes for every folder until a file is really written, so the saved
// folder and a new one are tested with a small file. A typed folder is only looked at. A drive that hangs holds nobody up.
// <Jun Kai start>
const fs = require('fs');
const os = require('os');
const path = require('path');
const paths = require('../../core/paths');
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

// A job on a drive that hangs holds one of the 4 threads that the server has for all its files. So a lane does one job at a time, and
// the saved folder has its own. The 5 seconds count from when the lane became busy: while a job is stuck, everybody after it hears so at once
const newLane = (of) => ({ of, jobs: 0, last: Promise.resolve() });
const typed = newLane(), history = newLane();
let saved = newLane();
async function inTime(other, folder, work) {
    const isSaved = folder === savedTarget();
    if (isSaved && saved.of !== folder) saved = newLane(folder); // staff chose another folder, and the old one may still hang
    const lane = isSaved ? saved : other;
    const tooLate = (late = lane.folder === folder) => Object.assign(new Error(late ? `The folder ${folder} ${SILENT}` : `The server still waits for ${lane.folder}, which does not answer. Try again in a minute.`), { late });
    if (!lane.jobs) lane.since = performance.now();
    const left = lane.since + LIMIT_MS - performance.now();
    if (left <= 0) throw tooLate();
    const job = { over: false };
    const turn = lane.last.then(() => { if (!job.over) { lane.folder = folder; return work(job); } return null; });
    lane.jobs++;
    lane.last = turn.catch(() => {}).then(() => { lane.jobs--; });
    let timer;
    // setImmediate: when the server itself stood still, an answer that is there by now still counts
    const over = new Promise((_, refuse) => { timer = setTimeout(() => setImmediate(() => { job.over = true; refuse(tooLate()); }), left).unref(); });
    return Promise.race([turn, over]).finally(() => clearTimeout(timer));
}

// What the page shows about a folder. Writes nothing. A \\server\share is refused by its text and never asked
async function look(folder) {
    const text = typeof folder === 'string' ? folder.trim() : '', target = targetOf(text);
    if (files.folderTextProblem(text)) return files.checkFolder(text);
    try {
        const report = await inTime(typed, target, () => files.checkFolder(text));
        return { ...report, problem: report.problem || tooFull(target, report.freeBytes) };
    } catch (error) { return { path: text || target, isDefault: !text, exists: false, writable: false, willCreate: false, freeBytes: null, totalBytes: null, problem: error.message }; }
}

// For staff. The code is for the person who looks after the kiosk
function whyNot(folder, { code = 'no code', late }) {
    if (late) return `it ${SILENT}`;
    if (code === 'ENOSPC') return `the drive is full (${code}). Make room on it, or choose a folder on another drive.`;
    if (['ENOENT', 'ENODEV', 'ENXIO', 'EIO', 'UNKNOWN'].includes(code)) return `the drive cannot be reached (${code}). Connect it and try again, or choose another folder.`;
    if (path.parse(folder).root === folder) return `this is the drive itself (${code}). Choose a folder on the drive, for example ${path.join(folder, 'Archives')}.`;
    if (['EACCES', 'EPERM', 'EROFS'].includes(code)) return `it is not allowed to write or delete files there (${code}). Ask the person who looks after the kiosk to allow it, or choose another folder.`;
    return `something went wrong (${code}). Try again, or choose another folder.`;
}

// Writes a small file into the folder and deletes it. Never for a path that comes straight from a request. Never throws: problem is
// for staff or null, place says that no archive may be there, folder and error are for note()
async function tryFolder(folder) {
    const target = targetOf(folder);
    let place = null;
    try {
        const free = await inTime(typed, target, async (job) => {
            place = await files.folderRealProblem(folder);
            return place || job.over ? null : files.prepareFolder(target);
        });
        return place ? { problem: place, place: true } : { problem: tooFull(target, free), folder: target };
    } catch (error) {
        if (error.late === false) return { problem: error.message }; // nothing was tried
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

// For files of the history: true, false, or null when nobody knows, because their folder did not answer. Each folder is read once
async function filesThere(list) {
    const names = new Map(list.filter(Boolean).map((file) => [path.dirname(file), null]));
    const ask = (folder) => inTime(history, folder, () => fs.promises.readdir(folder)).catch(({ code }) => (['ENOENT', 'ENOTDIR'].includes(code) ? [] : null));
    await Promise.all([...names.keys()].map(async (folder) => { const found = await ask(folder); names.set(folder, found && new Set(found)); }));
    return list.map((file) => Boolean(file) && names.get(path.dirname(file)) && names.get(path.dirname(file)).has(path.basename(file)));
}
const folderThere = (folder) => inTime(history, folder, () => files.pathExists(folder)).catch(() => false);

module.exports = { MIN_FREE, formatSize, look, tryFolder, testNew, note, savedReport, filesThere, folderThere };
// <Jun Kai end>
