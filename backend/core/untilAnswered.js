// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Work that a server does once after its start, or only every few hours, and that needs the database. While the database
// does not answer, the work runs again every minute until it could ask, so a MySQL that comes late leaves nothing undone
// for the day. Any other fault waits for the next normal run: it would only come back every minute.
const { comesBack } = require('./dbErrors');

const AGAIN_MS = 60 * 1000;

// work rejects with the error of the database, or gives it back when it has already told about it. The function that comes
// back does the work; when a normal run falls into the wait, that run takes the place of the one that waits.
// held: the work does not begin while this gives a number, for example while the clock is not sure (core/clockCheck.js)
function untilAnswered(work, againMs = AGAIN_MS, held = () => 0) {
    let waiting = null;
    return async function run() {
        clearTimeout(waiting);
        const wait = () => { clearTimeout(waiting); waiting = setTimeout(run, againMs); waiting.unref(); };
        if (held()) return wait();
        let error;
        try { error = await work(); } catch (thrown) { error = thrown; }
        if (!comesBack(error)) return;
        // error.asked: the question of a look that has a time limit. MySQL may still hold it, for example behind a locked
        // table, and a new one every minute would take one connection of the pool after the other: the wait begins at its end
        if (error.asked) error.asked.then(wait, wait); else wait();
    };
}

module.exports = { untilAnswered, AGAIN_MS };
// <Jun Kai end>
