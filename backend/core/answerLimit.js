// Owner: Role 3, Jun Kai.
// How long a sign off waits for MySQL. A MySQL that hangs, or that cannot write, takes a question and never answers it. Sign
// offs are saved one at a time, so without a limit everybody behind waits too, until the server is started again. When the
// time is over the connection is closed: then nothing more can be sent on it, and it does not stay taken for ever.
// <Jun Kai start>
const LIMITS = {
    // The COMMIT of a sign off. The question how it ended has 5 s more (commitCheck.js). Closing the connection does not stop a
    // COMMIT that MySQL has begun
    commitMs: 5 * 1000,
    // of an archive, a deletion or a change of the questions. Those are bigger, and no visitor stands there
    otherCommitMs: 60 * 1000,
    // of every other question of a sign off, and of the wait for a free connection. The COMMIT was not sent then
    answerMs: 10 * 1000,
    // of a question to the save gate, which a sign off can do without
    gateMs: 5 * 1000
};

const noAnswer = (ms) => Object.assign(new Error(`MySQL gave no answer within ${ms / 1000} seconds`), { code: 'ETIMEDOUT', silent: true });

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

// The callback for one statement on this connection. When MySQL says nothing for ms the connection is closed, and the driver
// gives the error to every statement that is out
function closeAfter(connection, ms, callback) {
    const stop = whenQuiet(ms, () => connection.stream.destroy(noAnswer(ms)), () => connection.stream.bytesRead);
    return (...answer) => { stop(); callback(...answer); };
}

// A connection of this pool. One that comes too late goes back unused
function connectionOf(pool, ms, callback) {
    let late = false;
    const stop = whenQuiet(ms, () => { late = true; callback(noAnswer(ms)); });
    pool.getConnection((error, connection) => {
        stop();
        if (late) connection?.release(); else callback(error, connection);
    });
}

// A connection that broke must not go back: the pool would hand it to the next one that waits
function giveBack(connection, error) {
    if (error?.fatal) connection.destroy(); else connection.release();
}

// One question with a limit, on a connection of its own from this pool
function ask(pool, sql, params, ms, callback) {
    connectionOf(pool, ms, (noConnection, connection) => {
        if (noConnection) return callback(noConnection);
        connection.query(sql, params, closeAfter(connection, ms, (error, rows) => { giveBack(connection, error); callback(error, rows); }));
    });
}

module.exports = { LIMITS, noAnswer, closeAfter, connectionOf, giveBack, ask };
// <Jun Kai end>
