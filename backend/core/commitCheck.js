// Owner: Role 3, Jun Kai.
// Finds out what became of a sign off whose COMMIT got no answer: the connection to MySQL broke at that moment, or MySQL said
// nothing for 5 s and the server closed it (withTransaction in db.js, answerLimit.js). The id of the feedback is known before
// the COMMIT, so a new connection can look for it:
// - the row is locked: MySQL has not ended the old transaction yet, so the question is asked again;
// - the row is there, with the saveId of this save in its metadata: the COMMIT arrived, the sign off is saved;
// - there is no such row: MySQL took the transaction back, nothing is saved. A row with another saveId says the same: after
//   a crash MySQL can give an id a second time, to the next visitor.
// FOR SHARE sees the newest state and never a row that is not committed yet. NOWAIT says at once that a row is locked.
// <Jun Kai start>
const LOOK_SQL = 'SELECT metadata FROM feedback WHERE id = ? FOR SHARE NOWAIT';
const LOCKED = 3572; // the error number of NOWAIT

// How long to look (forMs), how long to wait between two questions (everyMs), and how long one question may take (askMs)
const LIMITS = {
    // The visitor waits for this, and so does the line of saves. A MySQL that runs answers in under 0.1 s. In 5 s two
    // questions may stay without any answer, and the next one can still find out. It is not long enough for a crash: Windows
    // starts MySQL again after 5 s at the earliest (scripts/install/package/KioskMachine.ps1), and the start takes 2 to 3 s
    // more. Nobody should stand in front of a screen for that long, so then the visitor's next tap finds out
    // (feedback/openSignOffs.js)
    visitor: { forMs: 5000, everyMs: 250, askMs: 2000 },
    // after that answer the server goes on looking without anybody waiting, so a slow MySQL gets more time for one question
    later: { forMs: 15 * 60 * 1000, everyMs: 2000, askMs: 10 * 1000 }
};

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
const refused = new Set(); // the numbers of the errors that were told

// One question on a connection of its own: 'saved', 'not-saved', 'locked' or null when it cannot be told now
function ask(connect, { feedbackId, saveId }, limitMs) {
    return new Promise((resolve) => {
        let connection = null;
        const end = (answer) => {
            clearTimeout(timer);
            connection?.stream.destroy();
            resolve(answer);
        };
        const timer = setTimeout(end, limitMs, null);
        try {
            connection = connect();
            connection.on('error', () => end(null));
            connection.query(LOOK_SQL, [feedbackId], (error, rows) => {
                if (error) {
                    // an error that MySQL sent has an sqlState. Each one is told once, because then this check may never work
                    if (error.sqlState && error.errno !== LOCKED && !refused.has(error.errno)) {
                        refused.add(error.errno);
                        console.error('MySQL refuses the question whether a sign off was saved:', error.message);
                    }
                    return end(error.errno === LOCKED ? 'locked' : null);
                }
                end(rows.length && String(rows[0].metadata).includes(`"saveId":"${saveId}"`) ? 'saved' : 'not-saved');
            });
        } catch {
            end(null);
        }
    });
}

// Asks until there is an answer or the time is over (null). connect() opens a new connection, save is { feedbackId, saveId }
async function find(connect, save, { forMs, everyMs, askMs } = LIMITS.visitor) {
    const until = performance.now() + forMs;
    for (;;) {
        let answer = await ask(connect, save, Math.min(askMs, until - performance.now()));
        if (answer === 'locked') answer = null;
        if (answer || performance.now() + everyMs >= until) return answer;
        await pause(everyMs);
    }
}

// The sign offs that are still not known after that. Every 2 s the server asks about each of them, one after the other, so
// it has one question open at a time, however many there are
const followed = new Set();
let timer = null;

// Gives { feedbackId, end, look, lookOnce }. look() is for a visitor who sends the sign off again. It looks for 5 s like the
// first try, but one question may take all of that time: when MySQL is slow, a new connection alone can need 3 s, and then
// questions of 2 s never get an answer. It gives the answer to its own questions. lookOnce() is one question of the rounds.
// end is a promise of the first answer, whoever finds it, or of null when the time is over. While the row is locked the COMMIT
// can still arrive, so then the time is not over: otherwise the same sign off, sent again, would be saved twice
function follow(connect, save) {
    let until = performance.now() + LIMITS.later.forMs;
    let tell;
    const commit = { feedbackId: save.feedbackId, end: new Promise((resolve) => { tell = resolve; }) };
    const told = (answer) => {
        if (answer || performance.now() >= until) {
            followed.delete(commit);
            tell(answer);
        }
        return answer;
    };
    commit.look = async () => told(await find(connect, save, { ...LIMITS.visitor, askMs: LIMITS.visitor.forMs }));
    commit.lookOnce = async () => {
        const answer = await ask(connect, save, LIMITS.later.askMs);
        if (answer !== 'locked') return told(answer);
        until = Math.max(until, performance.now() + 2 * (LIMITS.later.everyMs + LIMITS.later.askMs)); // one lost question does not end it
        return null;
    };
    followed.add(commit);
    if (!timer) nextRound();
    return commit;
}

function nextRound() {
    timer = setTimeout(async () => {
        for (const commit of followed) await commit.lookOnce();
        timer = null;
        if (followed.size) nextRound();
    }, LIMITS.later.everyMs);
    timer.unref();
}

module.exports = { find, follow, LIMITS };
// <Jun Kai end>
