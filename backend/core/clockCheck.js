// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// May a clean up by age run now? A clean up deletes what is older than some days by the clock of the PC, so under a clock
// that is far ahead it deletes history that is not old. The admin server saves every 20 seconds what time it is and how
// long the PC runs (run-state.json, runLog.js). The uptime goes on when the clock is set, so the time it should be now is
// known. While the clock shows another time, the automatic clean ups and the automatic archive wait.
//
// A PC that was switched off looks the same as a clock that was set ahead, so the wait must end by itself: after the
// server ran for ten minutes per day of difference, at least an hour, with a clock that goes on evenly the new time
// counts. Above 60 days that takes 7 days of running, because a wrong clock is then the likely reason. A clock that is
// put right ends the wait at once. What an admin starts by hand never waits.
const os = require('os');
const paths = require('./paths');
const { readJson } = require('./jsonFile');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CLOSE_MS = 5 * 60 * 1000; // a small correction is no wrong clock
const LONG_MS = 60 * DAY_MS;
const LOOK_MS = 60 * 1000;      // at most this much counts as running between two looks: a sleep does not

function neededMs(offMs) {
    const off = Math.abs(offMs);
    if (off <= CLOSE_MS) return 0;
    return off > LONG_MS ? 7 * DAY_MS : Math.max(HOUR_MS, off / 144);
}

// One look at the clock. last: the look before (null: the first one ever, nothing to compare with). expected: the time it
// should be; ranMs: how long the server ran with the time that does not fit. now and up: the clock and the uptime in ms
function look(last, now, up) {
    if (!last) return { at: now, up, expected: now, ranMs: 0, waitMs: 0 };
    const sameStart = up >= last.up;
    const passed = sameStart ? up - last.up : up; // the PC started again: it runs since up, how long it was off is not known
    const expected = last.expected + passed;
    // set once more between two looks of a running server: what ran with the time before does not count for the new one
    const setAgain = sameStart && passed <= 2 * LOOK_MS && Math.abs(now - last.at - passed) > CLOSE_MS;
    const ranMs = setAgain ? 0 : last.ranMs + Math.min(passed, LOOK_MS);
    const waitMs = Math.max(0, neededMs(now - expected) - ranMs);
    return waitMs ? { at: now, up, expected, ranMs, waitMs } : look(null, now, up);
}

// The look in a saved run-state.json. One of an older version has only the time it was last alive
function lookOf(state, up) {
    const at = Date.parse(state && state.aliveAt);
    if (!Number.isFinite(at)) return null;
    const saved = state.clock || {};
    return [state.up, saved.expected, saved.ranMs].every(Number.isFinite) ? { at, up: state.up, expected: saved.expected, ranMs: saved.ranMs } : { at, up, expected: at, ranMs: 0 };
}

// How long the clean ups still wait, 0 when they may run. Any process can ask. The file is newer than the own last look
// while the admin server saves it; without that the own looks count
let known = null;
function waitMs(now = Date.now(), up = Math.round(os.uptime() * 1000)) {
    const saved = lookOf(readJson(paths.dataFile('run-state.json'), null), up);
    const newer = saved && (!known || (saved.up <= up && saved.up >= known.up));
    known = look(newer ? saved : known, now, up);
    return known.waitMs;
}

// Is an hourly clean up due? A last one that lies ahead is from before the clock was set back
const due = (last, now, everyMs) => Math.abs(now - last) >= everyMs && !module.exports.waitMs();

module.exports = { look, lookOf, waitMs, due, reset: () => { known = null; } };
// <Jun Kai end>
