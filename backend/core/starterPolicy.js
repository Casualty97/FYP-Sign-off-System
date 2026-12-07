// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The rule startAll.js follows when the admin server ends by itself: start it again, or give up (core/starter.js asks
// it). A server that keeps ending right after its start is broken, and starting it again forever would only hide that.
// Every time comes in as a number of milliseconds, so the tests pass their own clock.
const MIN_RUN_MS = 60 * 1000;      // a run shorter than this counts as a failed start
const MAX_FAILED_STARTS = 2;       // this many failed starts in a row: give up
const MAX_RESTARTS = 5;            // at most this many restarts within WINDOW_MS: one more end gives up
const WINDOW_MS = 60 * 60 * 1000;
const DELAYS_MS = [3000, 10000, 30000, 60000, 120000]; // the wait before the 1st, 2nd, ... restart of the past hour

function createPolicy() {
    let startedAt = null;
    let failedStarts = 0;
    let restarts = [];

    function started(nowMs) {
        startedAt = nowMs;
    }

    // The server ended by itself at nowMs. { restart: true, delayMs, attempt, ranMs } or { restart: false, why, ranMs };
    // why is 'failed-starts' or 'too-many'.
    function ended(nowMs) {
        const ranMs = startedAt === null ? 0 : Math.max(0, nowMs - startedAt);
        startedAt = null;
        failedStarts = ranMs < MIN_RUN_MS ? failedStarts + 1 : 0;
        restarts = restarts.filter((at) => nowMs - at < WINDOW_MS);
        if (failedStarts >= MAX_FAILED_STARTS) return { restart: false, why: 'failed-starts', ranMs };
        if (restarts.length >= MAX_RESTARTS) return { restart: false, why: 'too-many', ranMs };
        const delayMs = DELAYS_MS[Math.min(restarts.length, DELAYS_MS.length - 1)];
        restarts.push(nowMs);
        return { restart: true, delayMs, attempt: restarts.length, ranMs };
    }

    return { started, ended };
}

// why a give up happened, as the end of a sentence
function whyText(why) {
    return why === 'too-many'
        ? `it had already been started again ${MAX_RESTARTS} times in the past hour`
        : `it ended within ${MIN_RUN_MS / 1000} seconds of its start ${MAX_FAILED_STARTS} times in a row`;
}

module.exports = { createPolicy, whyText, MIN_RUN_MS, MAX_FAILED_STARTS, MAX_RESTARTS, WINDOW_MS, DELAYS_MS };
// <Jun Kai end>
