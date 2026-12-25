// Owner: Role 3, Jun Kai.
// Finds out what became of a sign off whose COMMIT got no answer, because the connection to MySQL broke at that moment
// (withTransaction in db.js). The id of the feedback is known before the COMMIT, so a new connection can look for it:
// - the row is locked: MySQL has not ended the old transaction yet, so the question is asked again;
// - the row is there: the COMMIT arrived, the sign off is saved;
// - there is no such row: MySQL took the transaction back, nothing is saved.
// FOR SHARE sees the newest state and never a row that is not committed yet. NOWAIT says at once that a row is locked.
// <Jun Kai start>
const LOOK_SQL = 'SELECT TIMESTAMPDIFF(SECOND, created_at, NOW()) AS age FROM feedback WHERE id = ? FOR SHARE NOWAIT';

const LIMITS = {
    // The visitor waits for this, and so does the line of saves. A MySQL that runs answers in under 0.1 s, and one that
    // crashed and is started again needs 2 to 3 s. After 5 s the visitor is told that it could not be checked
    visitor: { forMs: 5000, everyMs: 250 },
    // after that answer the server goes on looking without anybody waiting
    later: { forMs: 15 * 60 * 1000, everyMs: 2000 }
};
const TRY_MS = 10 * 1000;  // one question waits this long for a MySQL that takes the connection and says nothing
const MAX_LATER = 20;      // more sign offs than this at the same time are not looked for any longer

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
async function find(connect, id, sentAt, { forMs, everyMs } = LIMITS.visitor) {
    const until = performance.now() + forMs;
    for (;;) {
        const answer = await ask(connect, id, sentAt, Math.min(TRY_MS, until - performance.now()));
        if (answer || performance.now() + everyMs >= until) return answer;
        await pause(everyMs);
    }
}

let looking = 0;
async function findLater(connect, id, sentAt) {
    if (looking >= MAX_LATER) return null;
    looking += 1;
    try {
        return await find(connect, id, sentAt, LIMITS.later);
    } finally {
        looking -= 1;
    }
}

module.exports = { find, findLater, LIMITS, MAX_LATER, LOOK_SQL };
// <Jun Kai end>
