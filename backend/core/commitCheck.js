// Owner: Role 3, Jun Kai.
// Finds out what became of a sign off whose COMMIT got no answer, because the connection to MySQL broke at that moment
// (withTransaction in db.js). The id of the feedback is known before the COMMIT, so a new connection can look for it:
// - the row is locked: MySQL has not ended the old transaction yet, so the question is asked again;
// - the row is there: the COMMIT arrived, the sign off is saved;
// - there is no such row: MySQL took the transaction back, nothing is saved.
// FOR SHARE sees the newest state and never a row that is not committed yet. NOWAIT says at once that a row is locked.
// <Jun Kai start>
const LOOK_SQL = 'SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age FROM feedback WHERE id = ? FOR SHARE NOWAIT';

// How long to look (forMs), how long to wait between two questions (everyMs), and how long one question may take (askMs)
const LIMITS = {
    // The visitor waits for this, and so does the line of saves. A MySQL that runs answers in under 0.1 s. In 5 s two
    // questions may stay without any answer, and the next one can still find out. It is not long enough for a crash: Windows
    // starts MySQL again only after 5 s (scripts/install/package/KioskMachine.ps1) and the start takes 2 to 3 s more. Nobody
    // should stand in front of a screen for that long, so then the visitor's next tap finds out (feedback/openSignOffs.js)
    visitor: { forMs: 5000, everyMs: 250, askMs: 2000 },
    // after that answer the server goes on looking without anybody waiting, so a slow MySQL gets more time for one question
    later: { forMs: 15 * 60 * 1000, everyMs: 2000, askMs: 10 * 1000 }
};

const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

// One question on a connection of its own: 'saved', 'not-saved', or null when it cannot be told now
function ask(connect, id, sentAt, limitMs) {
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
            connection.query(LOOK_SQL, [id], (error, rows) => {
                if (error) return end(null);
                if (!rows.length) return end('not-saved');
                // After a crash MySQL can give the same id to the next visitor. That row is younger than this COMMIT, so it
                // says nothing about this sign off (created_at has whole seconds, so one second of slack)
                end(rows[0].age + 1 >= (performance.now() - sentAt) / 1000 ? 'saved' : null);
            });
        } catch {
            end(null);
        }
    });
}

// Asks until there is an answer or the time is over (null). connect() opens a new connection, sentAt is when the COMMIT
// was sent (performance.now())
async function find(connect, id, sentAt, { forMs, everyMs, askMs } = LIMITS.visitor) {
    const until = performance.now() + forMs;
    for (;;) {
        const answer = await ask(connect, id, sentAt, Math.min(askMs, until - performance.now()));
        if (answer || performance.now() + everyMs >= until) return answer;
        await pause(everyMs);
    }
}

// The sign offs that are still not known after that. Every 2 s the server asks about each of them, one after the other, so
// it has one question open at a time, however many there are
const followed = new Set();
let timer = null;

// Gives { feedbackId, answer, end, look }. answer is null until the end is known. look() asks one question now, for a
// visitor who sends the sign off again. end is a promise of the answer, whoever finds it, or of null when the time is over
function follow(connect, id, sentAt) {
    const until = performance.now() + LIMITS.later.forMs;
    let tell;
    const commit = { feedbackId: id, answer: null, end: new Promise((resolve) => { tell = resolve; }) };
    commit.look = async (askMs = LIMITS.visitor.askMs) => {
        const answer = commit.answer || await ask(connect, id, sentAt, askMs);
        commit.answer = commit.answer || answer; // another question may have found it meanwhile
        if (!commit.answer && performance.now() < until) return;
        followed.delete(commit);
        tell(commit.answer);
    };
    followed.add(commit);
    if (!timer) nextRound();
    return commit;
}

function nextRound() {
    timer = setTimeout(async () => {
        for (const commit of followed) await commit.look(LIMITS.later.askMs);
        timer = null;
        if (followed.size) nextRound();
    }, LIMITS.later.everyMs);
    timer.unref();
}

module.exports = { find, follow, LIMITS, LOOK_SQL };
// <Jun Kai end>
