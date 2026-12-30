// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// How long an archive waits for its drive while its file is written, checked or cleared away. Windows cannot take a question to a drive
// back, so after the limit only the wait ends: what was asked can still happen later, and whoever asked has to look after it then (rest).
// Tests: tests/unit/archiveSilentDrive.test.js
const folderTest = require('./folderTest');

const LIMITS = { quietMs: 5 * 60 * 1000, stepMs: 10 * 1000 };

// work(job) begins at once. job.alive() says that the drive has done something, job.over is true after the limit. bytes: what the drive may
// have to write or read in one go, at 1 MB a second. The time is counted in steps, so a night in which the PC slept counts as one of them
function onDrive(folder, work, bytes = 0) {
    const limit = LIMITS.quietMs + Number(bytes || 0) / 1000, job = { over: false, alive: () => { if (job.over) throw silent(); quiet = 0; } };
    const silent = () => Object.assign(new Error(`the drive of ${folder} gave no answer for ${folderTest.minutes(limit)}`), { late: true, rest });
    let quiet = 0, timer;
    const rest = Promise.resolve().then(() => work(job));
    const late = new Promise((resolve, reject) => {
        const step = () => { timer = setTimeout(() => { quiet += LIMITS.stepMs; if (quiet < limit) return step(); job.over = true; reject(silent()); }, LIMITS.stepMs); };
        step();
    });
    rest.catch(() => {}); // after the limit nobody waits for it here any more
    return Promise.race([rest, late]).finally(() => clearTimeout(timer));
}

module.exports = { onDrive, LIMITS };
// <Jun Kai end>
