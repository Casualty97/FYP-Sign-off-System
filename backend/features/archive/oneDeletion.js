// Owner: Role 3, Jun Kai.
// One admin can delete an archive file at the moment when another one deletes the records in it. Each of them still sees the
// other copy, and then both are gone. So these deletions take turns by a name that MySQL keeps (runLock.js): the one that is
// first ends, and only then the other one looks.
// <Jun Kai start>
const { performance } = require('perf_hooks'); // goes on evenly when the clock of the PC is set
const { take, isMine } = require('./runLock');

const NAME = 'deletion';
const LOOK_MS = 100;
const FILE_WAIT_MS = 5 * 1000;
const RECORDS_WAIT_MS = 60 * 1000;
const RUN_WAIT_MS = 5 * 60 * 1000; // nobody waits at the page for the records of an archive that runs
const WRITE_MS = 5 * 1000;
const JUST_MS = 11 * 1000; // 10 seconds, and MySQL keeps whole seconds
const query = async (sql, params) => (await require('../../core/db').pool.promise().query(sql, params))[0];
const refusal = (message) => Object.assign(new Error(message), { status: 409, deletionRefused: true });

// work(still): still() is asked right before the step that cannot be taken back. It fails when the connection that keeps the
// name broke in the meantime, because then somebody else can have the turn
async function inTurn(work, waitMs, busy) {
    let connection;
    for (const end = performance.now() + waitMs; !(connection = await take(NAME)); await new Promise((resolve) => setTimeout(resolve, LOOK_MS))) {
        if (performance.now() > end) throw refusal(busy);
    }
    const still = async () => { if (!await isMine(connection, NAME).catch(() => false)) throw refusal('The connection to the database broke, so nothing was deleted. Try again.'); };
    try { return await work(still); } finally { connection.destroy(); }
}

// The time of a deleted file, by the clock of MySQL: two servers can have different clocks. It is written before the file goes
// too, because a server can stop right after that, and nobody would know that it went. isThere(): asked when the work failed
async function ofFile(id, work, isThere) {
    const write = (value, params) => query({ sql: `UPDATE visitor_archives SET file_deleted_at = ${value} WHERE id = ?`, timeout: WRITE_MS }, [...params, id]);
    const note = () => write('UTC_TIMESTAMP()', []);
    return inTurn(async (still) => {
        const [before] = await query('SELECT file_deleted_at FROM visitor_archives WHERE id = ?', [id]);
        const putBack = () => write('?', [before.file_deleted_at]).catch(() => {}); // the file stays
        await note().catch(async (error) => {
            // MySQL holds a write back while its disk is full. Then no records can go either, and a file that goes makes room
            if (error.code === 'PROTOCOL_SEQUENCE_TIMEOUT') return;
            await putBack(); // only the answer can be lost
            throw refusal('The database did not answer, so the file was not deleted. Try again.');
        });
        try { await work(still); } catch (error) {
            if (error.status === 409 || await isThere()) await putBack();
            throw error;
        }
        await note().catch(() => {});
    }, FILE_WAIT_MS, 'The records in this file may be deleted right now, so the file was not deleted. Try again in a minute.');
}

// Who pressed Delete for records saw the archive file in the list a moment ago. When it went since then, also while this one
// waited for its turn, these records can be the only copy. A time far ahead was written by a wrong clock and does not count
async function ofRecords(work) {
    const [{ pressed_at: pressed }] = await query('SELECT UTC_TIMESTAMP() AS pressed_at', []);
    const between = [new Date(pressed.getTime() - JUST_MS), new Date(pressed.getTime() + RECORDS_WAIT_MS + JUST_MS)];
    return inTurn(async (still) => {
        const gone = await query('SELECT id FROM visitor_archives WHERE file_deleted_at BETWEEN ? AND ? LIMIT 1', between);
        if (gone.length) throw refusal('An archive file was deleted a few seconds ago, and these records may have been in it. So nothing was deleted now. Look at the Visitor Data Archive page, then try again.');
        return work(still);
    }, RECORDS_WAIT_MS, 'Other records or an archive file are being deleted right now, so nothing was deleted. Try again in a minute.');
}

// An archive that runs has written these records into a file of its own
const ofRun = (work) => inTurn(work, RUN_WAIT_MS, 'Another deletion did not end.');

module.exports = { ofFile, ofRecords, ofRun };
// <Jun Kai end>
