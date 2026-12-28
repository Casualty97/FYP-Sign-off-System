// Owner: Role 3, Jun Kai.
// How long a sign off waits for MySQL. A MySQL that hangs, or that cannot write, takes a question and never answers it. Sign
// offs are saved one at a time, so without a limit everybody behind waits too, until the server is started again. When the
// time is over the connection is closed: then nothing more can be sent on it, and it does not stay taken for ever.
// <Jun Kai start>
const LIMITS = {
    // The COMMIT of a sign off. The question how it ended has 5 s more (commitCheck.js). Closing the connection does not stop a
    // COMMIT that MySQL has begun
    commitMs: 5 * 1000,
    // of an archive, a deletion or a change of the questions, of their ROLLBACK and of their questions to the save gate. Those
    // are bigger, and no visitor stands there
    otherCommitMs: 60 * 1000,
    // of every other question of a sign off, and of the wait for a free connection. The COMMIT was not sent then
    answerMs: 10 * 1000,
    // of a question to the save gate, which a sign off can do without
    gateMs: 5 * 1000
};

const noAnswer = (ms) => Object.assign(new Error(`MySQL gave no answer within ${ms / 1000} seconds`), { code: 'ETIMEDOUT' });

// Calls giveUp when nothing came in for ms. Counted in ten steps: when this server or the PC stood still, one timer is over at
// once although the answer is there and only has to be read
function whenQuiet(ms, giveUp, bytes = () => 0) {
    let had = bytes();
    let quiet = 0;
    let timer = null;
    const step = () => {
        const has = bytes();
        quiet = has === had ? quiet + 1 : 0;
        had = has;
        if (quiet === 10) giveUp(); else timer = setTimeout(step, ms / 10);
    };
    timer = setTimeout(step, ms / 10);
    return () => clearTimeout(timer);
}

// Closing a connection does not end what MySQL has begun: a commit stays, with its connection, until MySQL can write again, and a
// statement until its lock is free. MySQL has 60 connections on the kiosk. So after a silence MySQL is asked before each new
// piece of work which of the closed connections are still busy there. With ten of them nothing more is sent
const BUSY_SQL = "SELECT ID AS id FROM information_schema.PROCESSLIST WHERE COMMAND = 'Query' AND ID IN (?)";
const MOST_HANGING = 10;
const closed = new Set(); // the numbers that MySQL gave these connections
let silent = false; // from a silence until MySQL says that none of them is busy
const wasSilent = () => silent;
const refused = new Set(); // the numbers of the errors that were told

// The callback for one statement on this connection. When MySQL says nothing for ms the connection is closed, and the driver
// gives the error to every statement that is out
function closeAfter(connection, ms, callback) {
    const giveUp = () => {
        silent = true;
        closed.add(connection.threadId);
        connection.stream.destroy(noAnswer(ms));
    };
    const stop = whenQuiet(ms, giveUp, () => connection.stream.bytesRead);
    return (...answer) => { stop(); callback(...answer); };
}

// A connection that broke must not go back: the pool would hand it to the next one that waits
function giveBack(connection, error) {
    if (error?.fatal) connection.destroy(); else connection.release();
}

// A connection of this pool. One that comes too late goes back unused
function connectionOf(pool, ms, callback) {
    let late = false;
    const stop = whenQuiet(ms, () => { late = true; silent = true; callback(noAnswer(ms)); });
    pool.getConnection((error, connection) => {
        stop();
        if (late) return connection?.release();
        if (error || !wasSilent()) return callback(error, connection);
        closed.delete(connection.threadId); // MySQL gives a number again after a restart, so the old connection is gone
        const asked = [...closed];
        connection.query(BUSY_SQL, [[0, ...asked]], closeAfter(connection, ms, (failed, rows) => {
            if (!failed) {
                const busy = new Set(rows.map((row) => Number(row.id)));
                for (const id of asked) if (!busy.has(id)) closed.delete(id);
                silent = closed.size > 0;
            } else if (!failed.fatal && !refused.has(failed.errno)) { // told once each, because then this look may never work
                refused.add(failed.errno);
                console.error('MySQL refuses the question which closed connections are still busy, so sign offs go on without the save gate and without a limit of hanging statements:', failed.message);
            }
            if (failed ? !failed.fatal : closed.size < MOST_HANGING) return callback(null, connection); // a question that MySQL refuses stops nobody
            giveBack(connection, failed);
            callback(failed || new Error(`${closed.size} statements hang in MySQL, so nothing more was sent`));
        }));
    });
}

// One question with a limit, on a connection of its own from this pool
function ask(pool, sql, params, ms, callback) {
    connectionOf(pool, ms, (noConnection, connection) => {
        if (noConnection) return callback(noConnection);
        connection.query(sql, params, closeAfter(connection, ms, (error, rows) => { giveBack(connection, error); callback(error, rows); }));
    });
}

module.exports = { LIMITS, closeAfter, connectionOf, giveBack, ask, wasSilent };
// <Jun Kai end>
