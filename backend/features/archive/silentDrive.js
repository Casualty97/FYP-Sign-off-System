// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The one place that asks an archive drive. Node has 4 threads for all files of the server, and a call to a drive that hangs holds one of
// them until the drive answers. With four of them no page is sent any more. So every single call to an archive folder waits here for its
// turn: one at a time for each drive, and two at most together. Who waits holds no thread, and who comes while a drive hangs hears it at once.
// Tests: tests/unit/archiveSilentDrive.test.js and tests/unit/archiveDriveTurns.test.js
const fs = require('fs');
const path = require('path');
const timers = require('timers'); // real time, also in the tests with a faster clock
const { AsyncLocalStorage } = require('async_hooks');
const yauzl = require('yauzl');
const paths = require('../../core/paths');

const MOST = 2; // of the 4 threads
// silentMs: a drive owes an answer when a call is out for so long. giveUpMs: for a call that nobody else watches. The other two: onDrive()
const LIMITS = { quietMs: 5 * 60 * 1000, stepMs: 10 * 1000, silentMs: 5000, giveUpMs: 60 * 1000 };
const clock = () => Number(process.hrtime.bigint() / 1000000n); // does not jump with the clock of the PC

const files = () => require('./visitorFiles'); // it asks its folders here too
const minutes = (ms) => (ms < 60000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60000)} minute${ms < 90000 ? '' : 's'}`);
const timeOf = (at) => at.toLocaleString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
const driveWords = (folder) => (path.dirname(folder) === folder ? `drive ${folder}` : `drive of ${folder}`);

// A junction on the drive of the server can lead to a dead drive. So its other folders are asked meanwhile, but not the ones
// beside the stuck folder: C:\Link\a and C:\Link\b are behind the same junction
function isBeside(folder, stuck) {
    const drive = files().driveOf(folder), above = path.dirname(stuck);
    if (drive !== files().driveOf(stuck) || drive !== files().driveOf(paths.ROOT)) return drive === files().driveOf(stuck);
    return files().isInside(folder, path.dirname(above) === above ? stuck : above);
}

const out = new Set(); // the calls that have not come back: { folder, job, at, since }
const waiting = []; // { folder, job, how, call, resolve, reject, timer }, the oldest first
const jobs = new AsyncLocalStorage(); // the job { over, late } of whoever asks. It has a limit of its own, so its calls wait, and none begins after it

const isSilent = (call) => (call.job && call.job.late) || clock() - call.at >= LIMITS.silentMs;
const late = (message, began = false) => Object.assign(new Error(message), { late: true, began });
const hasTurn = (folder) => out.size < MOST && ![...out].some((call) => isBeside(folder, call.folder) || (!isSilent(call) && files().driveOf(folder) === files().driveOf(call.folder)));

// What is known about a drive that owes an answer, as an error, or null. job: its own calls do not count
function known(folder, job = null) {
    const silent = [...out].filter((call) => isSilent(call) && !(job && call.job === job)), mine = silent.find((call) => isBeside(folder, call.folder));
    if (mine) return late(`The ${driveWords(mine.folder)} still gives no answer since ${timeOf(mine.since)}. Look whether it is connected and switched on.`);
    return silent.length < MOST ? null : late(`The server still waits for an answer from ${silent.map((call) => call.folder).join(' and ')}. Look whether these drives are connected and switched on, then try again.`);
}

function begin(one) {
    const mark = { folder: one.folder, job: one.job, at: clock(), since: new Date() };
    let over = false;
    out.add(mark);
    if (one.job) one.job.out = (one.job.out || 0) + 1;
    // a change is waited for: "not deleted" could be wrong
    const timer = one.job || one.how ? null : timers.setTimeout(() => { over = true; one.reject(late(`The ${driveWords(one.folder)} gave no answer for ${minutes(LIMITS.giveUpMs)}. Look whether it is connected and switched on.`, true)); }, LIMITS.giveUpMs);
    Promise.resolve().then(one.call).then((answer) => { if (over && answer && answer.close) answer.close().catch(() => {}); one.resolve(answer); }, one.reject)
        .finally(() => {
            timers.clearTimeout(timer);
            out.delete(mark);
            if (one.job && one.job.alive && !one.job.over) one.job.alive(); // slow is not silent
            if (one.job && !(one.job.out -= 1) && one.job.back) one.job.back();
            next();
        });
}

function next() {
    for (const one of [...waiting]) {
        const turn = hasTurn(one.folder), dropped = one.how === 'close' ? null : one.job ? one.job.over && late('Nobody waits for this any more.') : !turn && known(one.folder);
        if (!turn && !dropped) continue;
        waiting.splice(waiting.indexOf(one), 1);
        timers.clearTimeout(one.timer);
        if (dropped) one.reject(dropped); else begin(one);
    }
}

// call() asks the drive once. how: 'change' for a call that changes something, 'close' for one that must come in the end
function turn(folder, call, how = '', job = jobs.getStore()) {
    return new Promise((resolve, reject) => {
        const one = { folder, job, how, call, resolve, reject };
        // the call before it can be a silent one by then
        const lookAgain = () => { if (waiting.includes(one)) one.timer = timers.setTimeout(() => { next(); lookAgain(); }, LIMITS.silentMs).unref(); };
        waiting.push(one);
        next();
        lookAgain();
    });
}
const inJob = (job, work) => jobs.run(job, async () => work(job));
const end = (job) => { job.over = job.late = true; next(); }; // its limit is over: what it has out is silent, and what still waits never begins
// when no call of this job is out any more. The job itself can fail before, when a call of it that still waited is dropped
const allBack = (job) => new Promise((resolve) => { if (job.out) job.back = resolve; else resolve(); });
const answered = (folder) => turn(folder, () => null, 'close');

// fs.promises for archive folders
const CHANGES = ['mkdir', 'writeFile', 'rm', 'rename'], OF_FILES = ['writeFile', 'readFile', 'rm', 'rename'];
const disk = Object.fromEntries(['stat', 'statfs', 'access', 'realpath', 'readlink', 'readdir', 'readFile', ...CHANGES].map((name) => [name, (target, ...rest) =>
    turn(folderOf(OF_FILES.includes(name) ? path.dirname(target) : target), () => fs.promises[name](target, ...rest), CHANGES.includes(name) ? 'change' : '')]));
const folderOf = (folder) => (jobs.getStore() || {}).folder || folder;

disk.open = async (file, flags = 'r') => {
    const folder = folderOf(path.dirname(file)), handle = await turn(folder, () => fs.promises.open(file, flags));
    return { read: (...all) => turn(folder, () => handle.read(...all)), stat: (...all) => turn(folder, () => handle.stat(...all)), close: () => turn(folder, () => handle.close(), 'close') };
};

// The option fs for a stream of one archive file
function fsOf(file) {
    const folder = folderOf(path.dirname(file)), job = jobs.getStore();
    const asked = (name, how) => (...all) => {
        const done = all.pop();
        turn(folder, () => new Promise((resolve, reject) => { fs[name](...all, (error, ...got) => (error ? reject(error) : resolve(got))); }), how, job)
            .then((got) => process.nextTick(done, null, ...got), (error) => process.nextTick(done, error));
    };
    return { open: asked('open'), fstat: asked('fstat'), read: asked('read'), write: asked('write', 'change'), writev: asked('writev', 'change'), fsync: asked('fsync', 'change'), close: asked('close', 'close') };
}
const readStream = (file) => fs.createReadStream(file, { fs: fsOf(file) });
const writeStream = (file, options) => fs.createWriteStream(file, { ...options, fs: fsOf(file) });

// For core/zip.js openZip()
class ZipReader extends yauzl.RandomAccessReader {
    constructor(fd, asks) { super(); Object.assign(this, { fd, asks }); }
    // the stream of one entry must not close the file of the others
    _readStreamForRange(start, stop) { return fs.createReadStream(null, { fd: this.fd, fs: { ...this.asks, close: (fd, done) => done(null) }, autoClose: false, start, end: stop - 1 }); }
    read(buffer, offset, length, position, callback) { this.asks.read(this.fd, buffer, offset, length, position, callback); }
    close(callback) { this.asks.close(this.fd, callback); }
}
async function zipReader(file) {
    const asks = fsOf(file), ask = (name, ...all) => new Promise((resolve, reject) => { asks[name](...all, (error, got) => (error ? reject(error) : resolve(got))); });
    const fd = await ask('open', file, 'r');
    try { return { reader: new ZipReader(fd, asks), size: (await ask('fstat', fd)).size }; } catch (error) { asks.close(fd, () => {}); throw error; }
}

// How long an archive waits for its drive while its file is written, checked or cleared away. Windows cannot take a call back, so after the
// limit only the wait ends: the call that is out can still happen later, and whoever asked has to look after it then (rest). Its next calls
// never begin.
// work(job) begins at once. job.alive() says that the drive has done something (every answer does), job.over is true after the limit. bytes: what the drive may
// have to write or read in one go, at 1 MB a second. The time is counted in steps, so a night in which the PC slept counts as one of them
function onDrive(folder, work, bytes = 0) {
    const limit = LIMITS.quietMs + Number(bytes || 0) / 1000, job = { over: false, folder, alive: () => { if (job.over) throw silent(); quiet = 0; } };
    const silent = () => Object.assign(new Error(`the drive of ${folder} gave no answer for ${minutes(limit)}`), { late: true, rest });
    let quiet = 0, timer;
    const rest = Promise.resolve().then(() => inJob(job, work));
    const limited = new Promise((resolve, reject) => {
        const step = () => { timer = setTimeout(() => { quiet += LIMITS.stepMs; if (quiet < limit) return step(); end(job); reject(silent()); }, LIMITS.stepMs); };
        step();
    });
    rest.catch(() => {}); // after the limit nobody waits for it here any more
    return Promise.race([rest, limited]).finally(() => clearTimeout(timer));
}

module.exports = { onDrive, LIMITS, MOST, turn, inJob, end, allBack, answered, known, isBeside, disk, readStream, writeStream, zipReader, minutes, timeOf, driveWords, callsOut: () => out.size };
// <Jun Kai end>
