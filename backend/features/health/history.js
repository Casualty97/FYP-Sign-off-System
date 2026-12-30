// Owner: Role 3, Jun Kai.
// The 24-hour strip on each System Health card: the background check results (table health_check_results, written by
// the anomaly detection's health recorder) in half-hour blocks, each block showing the worst result in it. A block does
// not say when in its half hour a check failed, so the times of the checks that were not healthy go beside the blocks.
// slotsOf and stretchesOf are pure and unit-tested in tests/unit/healthHistory.test.js.
// <Jun Kai start>
// loaded on first use, so the unit tests run without a database
const db = () => require('../../core/db');

const SLOT_MS = 30 * 60 * 1000;
const SLOTS = 48;
const RANK = { unknown: 0, ok: 1, warn: 2, down: 3 };
const LETTER = { ok: 'o', warn: 'w', down: 'd', unknown: 'u' };

// rows [{ key, t (ms), status }] -> { key: 'oowd-...' }: one letter per block, oldest first, '-' where nothing was checked
function slotsOf(rows, { from, slotMs = SLOT_MS, slots = SLOTS }) {
    const worst = {};
    for (const row of rows) {
        const i = Math.floor((row.t - from) / slotMs);
        if (i < 0 || i >= slots || !(row.status in RANK)) continue;
        const list = worst[row.key] || (worst[row.key] = new Array(slots).fill(null));
        if (list[i] === null || RANK[row.status] > RANK[list[i]]) list[i] = row.status;
    }
    const out = {};
    for (const [key, list] of Object.entries(worst)) out[key] = list.map((status) => (status === null ? '-' : LETTER[status])).join('');
    return out;
}

// The longest distance between two results of a check that still counts as "in a row": two rounds and a minute, and for the
// mail login 30 minutes more, because it is tried only every 30 minutes (maxAgeMs of aiops/healthRecorder.js, the same rule)
const EMAIL_EVERY_MS = 30 * 60 * 1000;
const gapMs = (key, everySeconds) => (key === 'email' ? EMAIL_EVERY_MS : 0) + 2 * everySeconds * 1000 + 60 * 1000;
const STRETCHES_SENT = 10; // of one state of one check, the newest ones: a day can have more than a hundred

// The stretches of results in a row with the same state that is not healthy, with the times of the results themselves:
// rows -> { key: { total: { d: 1 }, list: [{ state: 'd', from, to, count }] } }, oldest first. A healthy result ends a
// stretch, and so does a long time without a result (PC off), because nobody knows what was in between.
//   still: the newest result of this check is in it and is not old yet
//   first: the oldest result of the 24 hours is in it, so it may have begun earlier
function stretchesOf(rows, { from, now, everySeconds = 300, sent = STRETCHES_SENT }) {
    const byKey = {};
    // a result with a time after now is from before the PC clock was set back
    for (const row of rows) if (row.t >= from && row.t <= now + 1000) (byKey[row.key] || (byKey[row.key] = [])).push(row);
    const out = {};
    for (const [key, list] of Object.entries(byKey)) {
        const gap = gapMs(key, everySeconds), all = [];
        let open = null, last = null;
        for (const row of list.sort((a, b) => a.t - b.t)) {
            const state = ['warn', 'down', 'unknown'].includes(row.status) ? LETTER[row.status] : null;
            if (open && (open.state !== state || row.t - open.to > gap)) open = null;
            if (open) { open.to = row.t; open.count++; }
            else if (state) all.push(open = { state, from: row.t, to: row.t, count: 1, ...(last === null ? { first: true } : {}) });
            last = row.t;
        }
        if (!all.length) continue;
        if (open && now - open.to <= gap) open.still = true;
        const total = {};
        for (const one of all) total[one.state] = (total[one.state] || 0) + 1;
        out[key] = { total, list: all.filter((one, i) => all.slice(i + 1).filter((later) => later.state === one.state).length < sent) };
    }
    return out;
}

// The last 24 hours, the blocks lined up on the half hour (the last one is the half hour now running)
function lastDay(now = Date.now()) {
    const end = Math.ceil((now + 1) / SLOT_MS) * SLOT_MS;
    const from = end - SLOTS * SLOT_MS;
    return new Promise((resolve, reject) => {
        db().all('SELECT check_key AS check_key, UNIX_TIMESTAMP(checked_at) * 1000 AS t, status FROM health_check_results WHERE checked_at >= ?', [new Date(from)], (err, rows) => {
            if (err) return reject(err);
            const clean = (rows || []).map((row) => ({ key: row.check_key, t: Number(row.t), status: row.status }));
            const everySeconds = Number(require('../aiops/settings').read().healthEverySeconds) || 300;
            resolve({ from, slotMs: SLOT_MS, slots: SLOTS, checks: slotsOf(clean, { from }), stretches: stretchesOf(clean, { from, now, everySeconds }) });
        });
    });
}

module.exports = { slotsOf, stretchesOf, gapMs, lastDay, SLOT_MS, SLOTS, STRETCHES_SENT };
// <Jun Kai end>
