// Owner: Role 3, Jun Kai.
// How long a sign off waits for one answer of MySQL. A MySQL that hangs, or that cannot write, takes a question and never
// answers it. Sign offs are saved one at a time, so without a limit everybody behind waits too, until the server is started
// again.
// <Jun Kai start>
const LIMITS = {
    // The COMMIT of a sign off. The question how it ended has 5 s more (commitCheck.js), so MySQL has 10 s in all. Closing
    // the connection stops no COMMIT that MySQL has begun
    signOffCommitMs: 5 * 1000,
    // of an archive, a deletion or a change of the questions. Those are bigger, and no visitor stands there
    otherCommitMs: 60 * 1000
};

const noAnswer = (ms) => Object.assign(new Error(`MySQL gave no answer within ${ms / 1000} seconds`), { code: 'ETIMEDOUT' });

// Gives the callback for one statement on this connection. When nothing comes in for ms, the connection is closed: the
// driver hands the error to every statement that is out, and nothing can be sent on it any more
function closeAfter(connection, ms, callback) {
    let over = false;
    let timer = null;
    const wait = () => {
        const had = connection.stream.bytesRead;
        // looked at once more after the sockets were read: a busy server or a PC that slept has the answer waiting there
        timer = setTimeout(() => setImmediate(() => {
            if (over) return;
            if (connection.stream.bytesRead === had) connection.stream.destroy(noAnswer(ms)); else wait();
        }), ms);
    };
    wait();
    return (...answer) => {
        over = true;
        clearTimeout(timer);
        callback(...answer);
    };
}

module.exports = { LIMITS, noAnswer, closeAfter };
// <Jun Kai end>
