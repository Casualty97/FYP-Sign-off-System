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

// ask() resolves to { answers, reason } (localView.ping). onDown() and onBack() are called once for each change.
// clock: the time of day, for outage()
function createDatabaseWatch({ ask, onDown, onBack, now = () => performance.now(), clock = () => Date.now(), timers = { setTimeout, clearTimeout } }) {
    // failing: the failed questions since the last good answer; it becomes the outage. known: the database has answered before,
    // because one that was never there since the start is no outage
    const state = { on: false, timer: null, down: false, failedAt: null, good: 0, askedAt: null, known: false, goodAt: null, failing: null, outage: null };

    const tell = (fn) => Promise.resolve().then(fn).catch((error) => console.debug(`[maintenance] after the database question: ${error.message}`));

    function schedule(ms) {
        state.timer = timers.setTimeout(look, ms);
        if (state.timer && state.timer.unref) state.timer.unref();
    }

    async function look() {
        const at = now();
        if (state.askedAt !== null && at - state.askedAt > PAUSE_MS) {
            Object.assign(state, { failedAt: null, good: 0, failing: null });
            if (state.down) state.outage = null; // nobody saw when it ended
        }
        state.askedAt = at;
        const time = clock();
        const said = await Promise.resolve().then(ask).catch((error) => ({ answers: false, reason: error.message }));
        if (!state.on) return;
        if (said.answers === true) {
            Object.assign(state, { failedAt: null, good: state.good + 1 });
            if (state.good === 1) state.goodAt = time;
            if (state.down && state.good >= BACK_AFTER) {
                state.down = false;
                if (state.outage) state.outage.until = state.goodAt;
                tell(onBack);
            }
            if (!state.down) Object.assign(state, { failing: null, known: true });
        } else {
            state.good = 0;
            if (state.failedAt === null) state.failedAt = at;
            if (!state.down && !state.failing) state.failing = { since: time, until: null, failures: 0, timedOut: 0 };
            if (state.failing) {
                state.failing.failures += 1;
                if (said.reason === 'no-answer-in-time') state.failing.timedOut += 1;
                else state.failing.message = said.reason;
                state.failing.lastFailedAt = time;
            }
            if (!state.down && at - state.failedAt >= SURE_MS) {
                state.down = true;
                state.outage = state.known ? state.failing : null;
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

    // the newest outage: { since, until, lastFailedAt, failures, timedOut, message }, until is null while it goes on. null when there was none
    return { start, stop, isDown: () => state.down, outage: () => state.outage && { ...state.outage } };
}

module.exports = { createDatabaseWatch, EVERY_MS, AGAIN_MS, SURE_MS, BACK_AFTER, PAUSE_MS };
// <Jun Kai end>
