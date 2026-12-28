// Owner: Role 3, Jun Kai.
// Does the database answer? The visitor path check asks that every 5 minutes, so the pages told an outage up to 5 minutes
// late, and told it for up to 5 minutes after it was over. This asks one short question every 10 seconds
// (localView.ping, on a connection of its own, so no visitor waits for it). It says nothing itself: it starts a
// visitor path check as soon as the answer changed, and every page reads that check. The tests are in
// tests/unit/maintenanceDatabaseWatch.test.js.
// <Jun Kai start>
const EVERY_MS = 10 * 1000;
// after an answer that failed, and while the database is down. Longer than the time in which ping() gives the same answer again
const AGAIN_MS = 3500;
// A hiccup of a few seconds is no outage: every question must have failed for this long, from the first one to the last one
const SURE_MS = 6 * 1000;
// as many good answers in a row end it, so a database that comes and goes is not called back at its first answer
const BACK_AFTER = 2;
// a longer pause between two questions means that the PC slept, so what was asked before it proves nothing about now
const PAUSE_MS = 30 * 1000;

// ask() resolves to true when the database answered. onDown() and onBack() are called once for each change
function createDatabaseWatch({ ask, onDown, onBack, now = () => performance.now(), timers = { setTimeout, clearTimeout } }) {
    const state = { on: false, timer: null, down: false, failedAt: null, good: 0, askedAt: null };

    const tell = (fn) => Promise.resolve().then(fn).catch((error) => console.debug(`[maintenance] after the database question: ${error.message}`));

    function schedule(ms) {
        state.timer = timers.setTimeout(look, ms);
        if (state.timer && state.timer.unref) state.timer.unref();
    }

    async function look() {
        const at = now();
        if (state.askedAt !== null && at - state.askedAt > PAUSE_MS) Object.assign(state, { failedAt: null, good: 0 });
        state.askedAt = at;
        const answers = await Promise.resolve().then(ask).catch(() => false);
        if (!state.on) return;
        if (answers === true) {
            Object.assign(state, { failedAt: null, good: state.good + 1 });
            if (state.down && state.good >= BACK_AFTER) {
                state.down = false;
                tell(onBack);
            }
        } else {
            state.good = 0;
            if (state.failedAt === null) state.failedAt = at;
            if (!state.down && at - state.failedAt >= SURE_MS) {
                state.down = true;
                tell(onDown);
            }
        }
        schedule(state.down || state.failedAt !== null ? AGAIN_MS : EVERY_MS);
    }

    // the first question comes after delayMs, because a MySQL that starts later than the servers is no outage
    function start(delayMs = 0) {
        if (state.on) return;
        state.on = true;
        schedule(delayMs);
    }

    function stop() {
        state.on = false;
        timers.clearTimeout(state.timer);
    }

    return { start, stop, isDown: () => state.down };
}

module.exports = { createDatabaseWatch, EVERY_MS, AGAIN_MS, SURE_MS, BACK_AFTER, PAUSE_MS };
// <Jun Kai end>
