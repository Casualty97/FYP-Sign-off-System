// Owner: Role 3, Jun Kai.
// Is the finished zip of an archive still the file that was written? The records are deleted from the database after it was
// checked, and from then on this file is the only copy. A virus scanner can take it away in between, a stick can be pulled out,
// somebody can delete it. So the whole file is read again before the delete begins (readAgain), and right before the commit
// there is a short look (look): same folder, same size, same time of the last change, same first and last part. The commit waits
// for this look only, because the visitors at the kiosk wait for the commit.
// An error of this file has fileLost, and "not known" is an answer of its own:
//   gone      the folder is the same one and the file is not in it
//   changed   its size or its checksum is another one
//   touched   it looks different, and only the whole file can tell whether it is
//   away      the folder is not there, or another drive has its place. The file may be whole
//   unread    it is there or not, but nobody knows: an error, or no answer in time (why)
// Not covered: what happens after the last look (some milliseconds before the commit), and a change in the middle of the file
// after it was read by a program that also puts the old time back.
// The tests are in tests/unit/archiveLooksAgain.test.js.
// <Jun Kai start>
const crypto = require('crypto');
const path = require('path');
const timers = require('timers'); // real time, also in the tests with a faster clock
const folderTest = require('./folderTest');
const { disk, inJob, end } = require('./silentDrive');
const { placeOf } = require('./leftFiles');

const PART = 64 * 1024;
const PIECE = 1024 * 1024;
const LIMITS = { lookMs: 5000, pieceMs: 60 * 1000 }; // the tests wait shorter
const NO_ANSWER = 'its drive did not answer in time';
const lost = (fileLost, why = '') => Object.assign(new Error(`the finished file: ${fileLost}${why && `, ${why}`}`), { fileLost, why });

const asLost = (error) => (error.fileLost ? error : lost('unread', error.late ? NO_ANSWER : error.code || error.message));

async function openIn(place, file) {
    try { return await disk.open(file, 'r'); } catch (error) {
        if (error.late) throw lost('unread', NO_ANSWER);
        const now = await placeOf(path.dirname(file));
        if (!now || now !== place) throw lost('away');
        throw ['ENOENT', 'ENOTDIR'].includes(error.code) ? lost('gone') : lost('unread', error.code || error.message);
    }
}

// What a short look sees of the file: { size, time, ends }
async function glance(place, file) {
    const handle = await openIn(place, file);
    try {
        const { size, mtimeMs: time } = await handle.stat();
        const hash = crypto.createHash('sha256');
        for (const from of [0, Math.max(0, size - PART)]) {
            const { buffer, bytesRead } = await handle.read(Buffer.alloc(PART), 0, PART, from);
            hash.update(buffer.subarray(0, bytesRead));
        }
        if (await placeOf(path.dirname(file)) !== place) throw lost('away'); // a file with the same name on another drive
        return { size, time, ends: hash.digest('hex') };
    } catch (error) { throw asLost(error); } finally { handle.close().catch(() => {}); }
}

// A drive that hangs never answers, and the archive must not wait for it for ever
function inTime(ask) {
    let timer;
    const job = { over: false }, work = inJob(job, ask);
    const late = new Promise((resolve, reject) => { timer = timers.setTimeout(() => { end(job); reject(lost('unread', NO_ANSWER)); }, LIMITS.pieceMs); });
    work.then((handle) => { if (job.over && handle && handle.close) handle.close().catch(() => {}); }, () => {}); // opened after the limit
    return Promise.race([work, late]).finally(() => timers.clearTimeout(timer));
}

async function checksumOf(place, file) {
    const hash = crypto.createHash('sha256'), piece = Buffer.alloc(PIECE), handle = await inTime(() => openIn(place, file));
    try {
        for (let at = 0, bytesRead; ; at += bytesRead) {
            ({ bytesRead } = await inTime(() => handle.read(piece, 0, PIECE, at)));
            if (!bytesRead) return hash.digest('hex');
            hash.update(piece.subarray(0, bytesRead));
        }
    } catch (error) { throw asLost(error); } finally { handle.close().catch(() => {}); }
}

// Reads the whole file and compares it with what was written: { file, size, sha256 }. place: the folder as it was then
// (leftFiles.placeOf), or nothing when this is the first look. Gives the mark that look() compares with. The short look comes
// first: what changes while the file is read is found by the next look
async function readAgain({ file, size, sha256, place }) {
    const from = place === undefined ? await inTime(() => placeOf(path.dirname(file))) : place;
    if (!from) throw lost('away');
    const seen = await inTime(() => glance(from, file));
    if (seen.size !== Number(size) || await checksumOf(from, file) !== sha256) throw lost('changed');
    return { file, sha256, place: from, ...seen };
}

// Right before something that cannot be taken back. Its drive has 5 seconds
async function look(mark) {
    const seen = await folderTest.inTime(path.dirname(mark.file), () => glance(mark.place, mark.file), LIMITS.lookMs)
        .catch((error) => { throw asLost(error); });
    if (['size', 'time', 'ends'].some((key) => seen[key] !== mark[key])) throw lost('touched');
}

// The same without a hurry: when it looks different, the whole file is read
const lookWell = (mark) => look(mark).catch((error) => { if (error.fileLost !== 'touched') throw error; return readAgain(mark); });

// How a run ends that deleted nothing because of this: [status, sentence for staff, more fields of its row]
function endOf({ fileLost, why }, folder) {
    const none = 'so nothing was deleted';
    if (fileLost === 'gone') return ['failed', `The finished file was gone before anything was deleted, ${none}. A virus scanner can have taken it away, or somebody deleted it. Find out why, then archive again.`, { file_state: 'none' }];
    if (fileLost === 'changed') return ['failed', `The finished file was changed or damaged after it was written, ${none}. Another program or a bad drive can do that. Archive again, on another drive if it happens once more.`, {}];
    const saved = 'The archive was saved and checked, but its';
    if (fileLost === 'away') return ['saved', `${saved} folder ${folder} was not there any more right before the delete, ${none}. Connect its drive, then archive again.`, {}];
    return ['saved', `${saved} file could not be read once more right before the delete (${fileLost === 'touched' ? 'another program keeps changing it' : why}), ${none}. Archive again in a minute.`, {}];
}

// Why the photos of the deleted records were kept
const photosKept = ({ fileLost, why }) => `${{ gone: 'the finished file was gone after that', changed: 'the finished file was changed after that', away: 'the folder of the finished file was not there any more after that' }[fileLost]
    || `the finished file could not be read after that (${why})`}, so their photos were kept in the uploads folder of the kiosk.`;

module.exports = { LIMITS, readAgain, look, lookWell, endOf, photosKept };
// <Jun Kai end>
