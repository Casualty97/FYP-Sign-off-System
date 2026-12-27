// Owner: Role 3, Jun Kai.
// How long a sign off waits for MySQL. A MySQL that hangs, or that cannot write, takes a question and never answers it. Sign
// offs are saved one at a time, so without a limit everybody behind waits too, until the server is started again. When the
// time is over the connection is closed: then nothing more can be sent on it, and it does not stay taken for ever.
// <Jun Kai start>
const LIMITS = {
    // The COMMIT of a sign off. The question how it ended has 5 s more (commitCheck.js). Closing the connection does not stop a
    // COMMIT that MySQL has begun
    commitMs: 5 * 1000,
    // of an archive, a deletion or a change of the questions, and of their questions to the save gate. Those are bigger, and no
    // visitor stands there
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

// Closing a connection does not end what MySQL has begun: a commit stays, with its connection, until MySQL can write again, and a
// statement until its lock is free. MySQL has 60 connections on the kiosk. So after a silence MySQL is asked before each new
// piece of work how many statements of this login still hang there. With ten of them nothing more is sent
const HANGING_SQL = `SELECT COUNT(*) AS n FROM information_schema.PROCESSLIST
    WHERE USER = SUBSTRING_INDEX(USER(), '@', 1) AND COMMAND = 'Query' AND TIME >= 3`;
const MOST_HANGING = 10;
let silences = 0; // since MySQL last said that nothing hangs
const wasSilent = () => silences > 0;

// The callback for one statement on this connection. When MySQL says nothing for ms the connection is closed, and the driver
// gives the error to every statement that is out
function closeAfter(connection, ms, callback) {
    const giveUp = () => { silences += 1; connection.stream.destroy(noAnswer(ms)); };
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
    const stop = whenQuiet(ms, () => { late = true; silences += 1; callback(noAnswer(ms)); });
    pool.getConnection((error, connection) => {
        stop();
        if (late) return connection?.release();
        if (error || !wasSilent()) return callback(error, connection);
        const before = silences;
        connection.query(HANGING_SQL, closeAfter(connection, ms, (failed, rows) => {
            const n = Number(rows?.[0]?.n) || 0;
            if (!failed && n === 0 && silences === before) silences = 0;
            if (!failed?.fatal && n < MOST_HANGING) return callback(null, connection); // a question that MySQL refuses stops nobody
            giveBack(connection, failed);
            callback(failed || new Error(`${n} statements hang in MySQL, so nothing more was sent`));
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

module.exports = { LIMITS, noAnswer, closeAfter, connectionOf, giveBack, ask, wasSilent };
// <Jun Kai end>
