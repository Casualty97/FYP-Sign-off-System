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
    otherCommitMs: 60 * 1000,
    // of any other question. The COMMIT was not sent then, so nothing is saved
    answerMs: 10 * 1000,
    // the same while a question that had this whole time is still out: MySQL answers in some ms when it works, and the people
    // behind do not wait the whole time each
    againMs: 2 * 1000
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

// For a question to a pool before the save, as a promise. No answer in time: it fails with silent, and the sign off ends as
// not saved. MySQL can still take the question later
// Questions that had the whole time and still have no answer. One that had the short time does not count: it would keep the
// time short for the next one, and with a MySQL that is only slow nobody would ever be saved again
let hanging = 0;
function inTime(question) {
    return new Promise((resolve, reject) => {
        const whole = hanging === 0;
        const ms = whole ? LIMITS.answerMs : LIMITS.againMs;
        let over = false;
        let late = false;
        const timer = setTimeout(() => setImmediate(() => {
            if (over) return;
            late = whole;
            if (late) hanging += 1;
            reject(Object.assign(noAnswer(ms), { silent: true }));
        }), ms);
        const end = (tell) => (value) => {
            over = true;
            clearTimeout(timer);
            if (late) hanging -= 1;
            tell(value);
        };
        question.then(end(resolve), end(reject));
    });
}

module.exports = { LIMITS, noAnswer, closeAfter, inTime };
// <Jun Kai end>
