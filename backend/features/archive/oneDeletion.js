// Owner: Role 3, Jun Kai.
// One admin can delete an archive file at the moment when another one deletes the records in it. Each of them still sees the
// other copy, and then both are gone. So these deletions take turns by a name that MySQL keeps (runLock.js): the one that is
// first ends, and only then the other one looks.
// <Jun Kai start>
const { performance } = require('perf_hooks'); // goes on evenly when the clock of the PC is set
const { take } = require('./runLock');

const NAME = 'deletion';
const LOOK_MS = 100;
const FILE_WAIT_MS = 5 * 1000;
const RECORDS_WAIT_MS = 60 * 1000;
const RUN_WAIT_MS = 5 * 60 * 1000; // nobody waits at the page for the records of an archive that runs
const JUST_MS = 10 * 1000;
const query = async (sql, params) => (await require('../../core/db').pool.promise().query(sql, params))[0];
const refusal = (message) => Object.assign(new Error(message), { status: 409, deletionRefused: true });

async function inTurn(work, waitMs, busy) {
    let connection;
    for (const end = performance.now() + waitMs; !(connection = await take(NAME)); await new Promise((resolve) => setTimeout(resolve, LOOK_MS))) {
        if (performance.now() > end) throw refusal(busy);
    }
    try { return await work(); } finally { connection.destroy(); }
}

const ofFile = (work) => inTurn(work, FILE_WAIT_MS, 'The records in this file may be deleted right now, so the file was not deleted. Try again in a minute.');

// Who pressed Delete for records saw the archive file in the list a moment ago. When it went meanwhile, these records can be the
// only copy. The time counts to both sides, because the clock of the PC can be set
async function fileJustDeleted() {
    const now = Date.now();
    return (await query('SELECT id FROM visitor_archives WHERE file_deleted_at BETWEEN ? AND ? LIMIT 1', [new Date(now - JUST_MS), new Date(now + JUST_MS)])).length > 0;
}
const ofRecords = (work) => inTurn(async () => {
    if (await fileJustDeleted()) throw refusal('An archive file was deleted a few seconds ago, and these records may have been in it. So nothing was deleted now. Look at the Visitor Data Archive page, then try again.');
    return work();
}, RECORDS_WAIT_MS, 'Other records or an archive file are being deleted right now, so nothing was deleted. Try again in a minute.');

// An archive that runs has written these records into a file of its own
const ofRun = (work) => inTurn(work, RUN_WAIT_MS, 'Another deletion did not end.');

module.exports = { ofFile, ofRecords, ofRun };
// <Jun Kai end>
