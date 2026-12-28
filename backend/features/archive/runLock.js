// Owner: Role 3, Jun Kai.
// Which server is working on an archive run right now. MySQL keeps a name (GET_LOCK) for one connection and lets go of it
// when that connection ends. So a server that stopped holds nothing, a server that works holds its name, and no clock is asked.
// <Jun Kai start>
const { performance } = require('perf_hooks'); // goes on evenly when the clock of the PC is set
const { comesBack } = require('../../core/dbErrors');

const NAME = "CONCAT(LEFT(DATABASE(), 40), ' archive ', ?)"; // a name counts for the whole MySQL server
const TAKE_AGAIN_MS = 1000;
const LOOK_AGAIN_MS = 5000; // longer than a working server needs to take its name again after MySQL was away
const HELD = ['ER_LOCK_NOWAIT', 'ER_LOCK_WAIT_TIMEOUT', 'ER_LOCK_DEADLOCK', 'PROTOCOL_SEQUENCE_TIMEOUT'];
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const pool = () => require('../../core/db').sidePool('visitor-archive', 3, { connectTimeout: 3000 }).promise();

// Asks again while the database is away or another transaction still holds the rows. Only for what may be done twice
async function patient(ask, forMs = 2 * 60 * 1000, everyMs = 1000) {
    for (const end = performance.now() + forMs; ; await sleep(everyMs)) {
        try { return await ask(); } catch (error) {
            if (!(comesBack(error) || HELD.includes(error.code)) || performance.now() > end) throw error;
        }
    }
}

// The connection that holds the name of this run from now on, or null when another one holds it
async function take(runId) {
    const connection = await pool().getConnection();
    const [[row]] = await connection.query(`SELECT GET_LOCK(${NAME}, 0) AS got`, [runId]).catch((error) => { connection.destroy(); throw error; });
    if (row.got !== 1) connection.release();
    return row.got === 1 ? connection : null;
}

// For the server that works on the run, until it calls the function it gets. A lost name is taken again at once
function hold(runId) {
    let connection = null, over = false;
    const drop = () => { if (connection) connection.destroy(); connection = null; };
    const keep = async () => {
        if (over) return;
        try { if (connection) await connection.query('SELECT 1'); else connection = await take(runId); } catch { drop(); }
        if (over) drop(); else setTimeout(keep, TAKE_AGAIN_MS).unref();
    };
    keep();
    return () => { over = true; drop(); };
}

// <Jun Kai/> whether this connection still keeps the name. Asked in an open transaction that holds up the kiosk, so not for long
const isMine = async (connection, name) => (await connection.query({ sql: `SELECT IS_USED_LOCK(${NAME}) = CONNECTION_ID() AS mine`, timeout: 5000 }, [name]))[0][0].mine === 1;

const isFree = async (runId) => (await pool().query(`SELECT IS_FREE_LOCK(${NAME}) AS free`, [runId]))[0][0].free === 1;

// Does the work only when no server works on the run. It looks twice: after MySQL was away the name is free for a moment
async function whenLeftOver(runId, work) {
    if (!await isFree(runId)) return;
    await sleep(LOOK_AGAIN_MS);
    const connection = await take(runId);
    if (connection) await work().finally(() => connection.destroy());
}

module.exports = { patient, take, isMine, hold, isFree, whenLeftOver };
// <Jun Kai end>
