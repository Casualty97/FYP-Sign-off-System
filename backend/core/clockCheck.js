// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// May a clean up by age run now? A clean up deletes what is older than some days by the clock of the PC, so under a clock
// that is far ahead it deletes history that is not old. The admin server saves every 20 seconds what time it is and how
// long the PC runs (run-state.json, runLog.js). The uptime goes on when the clock is set, so the time it should be now is
// known. While the clock shows another time, the automatic clean ups and the automatic archive wait.
//
// A PC that was switched off looks the same as a clock that was set ahead, so the wait must end by itself: after the
// server ran for 20 minutes per day of difference, at least an hour and at most 7 days, the new time counts. The nights
// that the PC is off meanwhile make it no longer. A clock that is put right ends the wait at once. What an admin starts
// by hand never waits.
const os = require('os');
const paths = require('./paths');
const { readJson } = require('./jsonFile');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const CLOSE_MS = 5 * 60 * 1000; // a small correction is no wrong clock
const LOOK_MS = 60 * 1000;      // at most this much counts as running between two looks: a sleep does not
const ALONE_MS = 20 * 60 * 1000; // the longest wait of a process while nobody saves run-state.json

const neededMs = (offMs) => (Math.abs(offMs) <= CLOSE_MS ? 0 : Math.min(7 * DAY_MS, Math.max(HOUR_MS, Math.abs(offMs) / 72)));

// One look at the clock. last: the look before (null: the first one ever, nothing to compare with). expected: the time it
// should be; needMs and ranMs: how long the server must run with the time that does not fit, and how long it did. now and
// up: the clock and the uptime in ms
function look(last, now, up) {
    const sure = { at: now, up, expected: now, needMs: 0, ranMs: 0, waitMs: 0 };
    if (!last) return sure;
    const passed = up >= last.up ? up - last.up : up; // the PC started again: it runs since up, how long it was off is not known
    const expected = last.expected + passed;
    const was = last.at - last.expected, off = now - expected;
    const moved = neededMs(off - was); // since the last look the clock was set or the PC was off
    // set back, or from behind to ahead: another time that does not fit, so what ran with the one before does not count
    const another = was > 0 ? off - was < -CLOSE_MS : was < 0 && off > 0;
    const needMs = Math.min(neededMs(off), another ? Infinity : Math.max(last.needMs, moved));
    const ranMs = another || moved > last.needMs ? 0 : last.ranMs + Math.min(passed, LOOK_MS);
    return needMs > ranMs ? { at: now, up, expected, needMs, ranMs, waitMs: needMs - ranMs } : sure;
}

// The look in a saved run-state.json. One of an older version has only the time it was last alive
function lookOf(state, up) {
    const at = Date.parse(state && state.aliveAt);
    if (!Number.isFinite(at)) return null;
    const { expected, needMs, ranMs } = state.clock || {};
    return [state.up, expected, needMs, ranMs].every(Number.isFinite) ? { at, up: state.up, expected, needMs, ranMs } : { at, up, expected: at, needMs: 0, ranMs: 0 };
}

// How long the clean ups still wait, 0 when they may run. Any process can ask. The file counts when it changed since the
// last look. While nobody saves it, the own looks count, and each start would begin with the same old time: so the wait is short
let known = null, readAt = null, alone = 0;
function waitMs(now = Date.now(), up = Math.round(os.uptime() * 1000)) {
    const state = readJson(paths.dataFile('run-state.json'), null);
    const saved = state && state.aliveAt !== readAt ? lookOf(state, up) : null;
    const last = known;
    known = look(saved || last, now, up);
    alone = saved || !last || !known.ranMs ? 0 : alone + Math.min(Math.abs(up - last.up), LOOK_MS);
    if (saved) readAt = state.aliveAt;
    if (alone >= ALONE_MS) known = look(null, now, up);
    return known.waitMs;
}

// Is an hourly clean up due? A last one that lies ahead is from before the clock was set back
const due = (last, now, everyMs) => Math.abs(now - last) >= everyMs && !module.exports.waitMs();

module.exports = { look, lookOf, waitMs, due, reset: () => { known = null; readAt = null; alone = 0; } };
// <Jun Kai end>
