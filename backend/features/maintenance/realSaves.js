// Owner: Role 3, Jun Kai.
// Are the sign offs of real visitors saved? The path check saves a test sign off with the same code and undoes it again
// (saveCheck.js), so it proves neither the route, nor the commit, nor a visitor with a photo: it can pass while every real
// sign off fails. This reads the newest real ones from submission_traces, and readiness.js and saveCheck.js use the answer.
// The tests are in tests/unit/realSaves.test.js.
// <Jun Kai start>
const { createOneRead } = require('./oneRead');
const { saveState } = require('../trace/saveState');
const { LIMITS } = require('../../core/commitCheck');
const { NEAR_MS, CLOCK_MS, STILL_MS, onceEach, pairsOf } = require('../trace/bothSides');
const { KEEP_DAYS } = require('../trace/traceStore');
const { tally } = require('../trace/visitors');

const NEWEST = 200;
const UNSAVED_IN_A_ROW = 3; // from here on it is a warning
const WAIT_MS = 1500;
const SECOND = 1000;
// a time further ahead than this means that this PC's clock was set back
const AHEAD_MS = 60 * SECOND;
// a sign off that came in this long ago has its journey in the table, or the table did not take it
const HELD_MS = 30 * SECOND;
const HOUR = 60 * 60 * SECOND, DAY = 24 * HOUR, AGAIN_MS = 5 * 60 * SECOND;
// how far back the look for saved feedback goes when no journey of a saved one is left
const EVER_MS = 10 * 365 * DAY;

// a sign off over the daily limit was answered as it should be. A row that only a wall screen wrote has no received_at
const REAL = "COALESCE(outcome, '') <> 'daily_limit' ORDER BY received_at DESC, id DESC LIMIT";
const NEWEST_SQL = `SELECT received_at, outcome, feedback_id, save_ms, server, visit FROM submission_traces
    WHERE received_at IS NOT NULL AND ${REAL} ${NEWEST}`;
// for the sheet of one sign off (others): the ones up to its answer, with two more for its own row, and the ones after it
const WINDOW_MAX = 2001;
const COLUMNS = 'SELECT id, server, received_at, line_ms, gate_ms, save_ms, committed_at, outcome, feedback_id, visit FROM submission_traces WHERE';
const BEFORE_SQL = `${COLUMNS} received_at <= ? AND ${REAL} ${NEWEST + 2}`;
const AFTER_SQL = `${COLUMNS} received_at > ? AND received_at <= ? AND ${REAL} ${WINDOW_MAX}`;
const LATER_SQL = 'SELECT id FROM submission_traces WHERE received_at > ? LIMIT 1';

// Every tap on Submit is a row, and the taps of one visitor have the same number until one of them is saved (trace/visitNumbers.js).
// So the sign offs are counted by that number (tally in trace/visitors.js), and a tap without one counts on its own. The name of the
// server stands in front, because two servers can give the same number
const visitOf = (row) => (row.visit ? `${row.server} ${row.visit}` : null);
const signOffsIn = (rows) => tally(rows).signOffs;
const savedVisits = (rows) => new Set(rows.filter((row) => row.save === 'saved' && row.visit).map((row) => row.visit));
// the column came with migration 028. Without it no tap has a number
const rowsOf = (run, sql, params) => run(sql, params).catch((error) => {
    if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
    return run(sql.replace(/, visit\b/, ''), params);
});

// The sign offs in a row without a save, up to the last saved one. rows: [{ t, save, visit }], newest first. A visitor who was saved is
// none of them, also when a second tap came in after the saved one. A journey can be lost although its
// feedback was saved, so only what came in after the newest of these (last) is without a save for sure. ever and to: the
// stretch in which these are looked for when no saved one is in rows (none). cut: that list was cut, and nothing in it says how it was
async function inARow(rows, ever, to, savedAlone, run) {
    const saved = rows.findIndex((row) => row.save === 'saved'), none = saved < 0;
    const done = savedVisits(rows), missed = (none ? rows : rows.slice(0, saved)).filter((row) => !done.has(row.visit)).map((row) => ({ t: row.t, unknown: row.save === 'unknown', visit: row.visit }));
    if (!missed.length && !none) return { missed, none, last: null, cut: false };
    const alone = await savedAlone(none ? ever : missed[missed.length - 1].t - SECOND, to, run), last = alone.rows.length ? alone.rows[0].t : alone.cut;
    return { missed: last === null ? missed : missed.filter((row) => row.t > last + NEAR_MS), none, last, cut: !alone.rows.length && alone.cut !== null };
}

// what this server knows besides the table
const here = {
    recording: () => require('../trace/traceStore').tracingOn(),
    savedAlone: (...args) => require('../trace/bothSides').savedAlone(...args),
    held: (from, to) => ['unrecorded', 'unanswered'].reduce((sum, name) => sum + require('../trace/traceStore')[name](from, to), 0)
};

// The newest sign offs up to the last one that was saved. state:
//   read    missed: the taps in a row without a save, newest first: [{ t, unknown, visit }], at most 200. unknown: nobody saw the end, so
//           it may be saved after all. any: whether there is any sign off on record. failedAt: the newest one without a save in ms,
//           also when a later one was saved, or null. savedAt: when the newest saved one came in, or null. again: the ones that were surely not saved, { from, to } the first and the newest of 5 minutes, saved: whether another one was saved between these two
//   unread  not known. why:
//             clock    a time lies in the future
//             read     there is too much saved feedback without a journey to read
//             waiting  newer sign offs wait in memory: the table did not take their journeys, their end is not known yet, or nobody got an answer
//             old      nothing in the table says how the newest one ended, and the last saved feedback is older than the table reaches
//                      back: the clean up may have taken journeys. One or two that are there and were not saved are told
// held(from, to): how many wait there (unrecorded and unanswered in trace/traceStore.js). run(sql, params) resolves to rows. savedAlone(from, to, run): the saved feedback that no journey belongs to (trace/bothSides.js)
async function read({ run, savedAlone, now, held = () => 0 }) {
    const rows = (await rowsOf(run, NEWEST_SQL, [])).map((row) => ({ t: new Date(row.received_at).getTime(), save: saveState(row), visit: visitOf(row) })).filter((row) => Number.isFinite(row.t));
    if (rows.length && rows[0].t > now + AHEAD_MS) return { state: 'unread', why: 'clock' };
    // the database can be on another PC, so its clock gets some room
    const { missed, none, last, cut } = await inARow(rows, now - EVER_MS, now + CLOCK_MS, savedAlone, run), newest = rows.find((row) => row.save !== 'saved');
    // a tap that came in after the saved one of the same visitor is no sign off that failed
    const second = (row) => row.visit && rows.some((one) => one.save === 'saved' && one.visit === row.visit && one.t < row.t), few = signOffsIn(missed) < UNSAVED_IN_A_ROW;
    const sure = rows.filter((row) => row.save === 'not-saved' && !second(row)), to = sure[0]?.t, from = sure.filter((row) => row.t > to - AGAIN_MS).at(-1)?.t;
    if (few) {
        const old = none && last !== null && last < now - KEEP_DAYS * DAY;
        if (old && !missed.length) return { state: 'unread', why: 'old' };
        // the list was cut, and nothing in it says how it was before
        if (!old && cut) return { state: 'unread', why: 'read' };
    }
    if (few && held(rows.length ? rows[0].t + 1 : 0, now - HELD_MS) > 0) return { state: 'unread', why: 'waiting' };
    return { state: 'read', missed, any: rows.length > 0 || last !== null, failedAt: newest ? newest.t : null, again: to ? { from, to, saved: rows.some((row) => row.save === 'saved' && row.t > from && row.t < to) } : null, savedAt: Math.max(rows.find((row) => row.save === 'saved')?.t || 0, (!cut && last) || 0) || null }; // cut: last is only the end of a list then
}

// The one answer about them. Everything on the pages that speaks of the sign offs of visitors reads it (maintenanceVerdict.js signOffs).
//   state    saved    the newest one was saved
//            none     there is no sign off on record at all
//            unsaved  the newest n in a row were not saved, unknown of them without an end that anybody saw. tries: how many taps stand
//                     behind them, first and last: when the first and the last of these came. visitors: whether these n are n
//                     different visitors for certain. Without that n is the most there can be
//            unread   not known, with why (read() above). A read that failed or came late has why 'read'
//            off      nothing is recorded
//   warns    3 or more were not saved, however often each of them tapped. One or two can be a visitor with bad luck, so they are told and are no warning
// faults: [{ from, failed, to }], oldest first: the times in which the save step or the database of the path check failed as well
// (runner.js endedFaults). It passes again since then, so the sign offs of that time are no reason to warn, with two exceptions:
//   - one that was not saved outside of every such time shows that the fault is still there, so all before it count again
//   - a warning that stood when the check first failed goes on. The time starts at that failed check then, not at the pass before
// A missed row has seen: when a read first found it there. Only a saved one ends the warning
const counted = (missed, faults) => {
    const outside = missed.findIndex((row) => !faults.some((f) => row.t >= f.from && row.t < f.to));
    return outside < 0 ? 0 : signOffsIn(missed.slice(outside));
};
const timesOf = (missed, faults) => faults.reduce((before, f) => {
    const stood = counted(missed.filter((row) => row.seen <= f.failed), before) >= UNSAVED_IN_A_ROW;
    return [...before, stood ? { from: f.failed, to: f.to } : f];
}, []);

function count(got, faults = []) {
    const { missed = [] } = got, { tries, signOffs: n, sure } = tally(missed), at = (row) => new Date(row.t).toISOString();
    const said = { state: got.state, why: got.why || null, n, tries, visitors: false, unknown: 0, warns: false, first: null, last: null, readAt: null, failedAt: got.failedAt ?? null, savedAt: got.savedAt ?? null, again: got.again || null };
    if (got.state !== 'read') return said;
    if (!n) return { ...said, state: got.any ? 'saved' : 'none' };
    const warns = counted(missed, timesOf(missed, faults)) >= UNSAVED_IN_A_ROW;
    return { ...said, state: 'unsaved', warns, visitors: n > 1 && sure, unknown: signOffsIn(missed.filter((row) => row.unknown)), first: at(missed[tries - 1]), last: at(missed[0]) };
}

// The other sign offs around one sign off, for the two past parts of its sheet (trace/signOffPast.js): { before, after }, or null when
// they could not be read. Both have the answer of count(), and each tap without a save counts in one of them. tried: the other taps of
// the visitor of this sign off, { n, unknown, first, last } or null. They are no other sign offs:
//   before  the ones in a row up to at, the moment when its answer went out, as far as the kiosk knew their end by then. gap: one
//           whose end was not known then came in after the oldest of them
//   after   the others that came in up to until. first and last can lie before at, when the end was only known after it. warns: 3 in a row
// why beside a number: others can be missing. own: its row, which counts in neither. now: the time of the reading
const msOf = (v) => (v === null || v === undefined ? null : new Date(v).getTime());
// When the kiosk knew how a sign off ended. Without the time of its save nobody saw the end, and from HELD_MS on it counts as not known
const endOf = (r) => (r.save_ms === null || r.save_ms === undefined ? r.t + HELD_MS : r.t + ['line_ms', 'gate_ms', 'save_ms'].reduce((sum, key) => sum + Number(r[key] || 0), 0));
// The longest row without a save in a list of { t, saved, here, visit }. Only a row that reaches one with here counts
function longest(line) {
    let row = [], most = 0, reached = false;
    for (const r of [...line].sort((a, b) => a.t - b.t)) {
        row = r.saved ? [] : [...row, { visit: r.visit }];
        reached = !r.saved && (reached || !!r.here);
        if (reached) most = Math.max(most, signOffsIn(row));
    }
    return most;
}
// The server looks for the end of a commit for up to STILL_MS, and no row says when it was found: a feedback that was saved
// although its answer did not say so, and an error, or a screen that left, after the time that the visitor waits for it
const foundLater = (r) => (['error', 'client_gone'].includes(r.outcome) && Number(r.save_ms) >= LIMITS.visitor.forMs) || (r.save === 'saved' && ['error', 'saved_late', 'save_unknown'].includes(r.outcome));

async function others({ run, own, at, until, now, savedAlone = here.savedAlone, held = here.held, recording = here.recording }) {
    try {
        const to = Math.min(now, until), isOwn = (r) => r.server === own.server && r.t === msOf(own.received_at); // a late save gives it a new row
        // while the hour is not over, a row ahead of now shows that the clock was set back
        const early = await rowsOf(run, BEFORE_SQL, [new Date(at)]), late = await rowsOf(run, AFTER_SQL, [new Date(at), new Date(to < until ? now + EVER_MS : until)]);
        const ahead = late.length > 0 && msOf(late[0].received_at) > now + AHEAD_MS, full = late.length >= WINDOW_MAX;
        const found = onceEach([...late, ...early]).map((r) => ({ ...r, t: msOf(r.received_at), save: saveState(r), visit: visitOf(r) }));
        const visit = found.find(isOwn)?.visit ?? null, ofOwn = (r) => visit !== null && r.visit === visit, rows = found.filter((r) => !isOwn(r));
        // this sign off stands in the row for the warning too, when it was not saved. One that the daily limit stopped does not count
        const mine = own.outcome === 'daily_limit' ? [] : [{ t: msOf(own.received_at), saved: saveState(own) === 'saved', visit }], mineToo = mine.length && !mine[0].saved && endOf({ ...own, t: mine[0].t }) <= at ? 1 : 0;
        let inRow = new Set(); // the times of the ones that the first part counts
        return { before: await beforeIt(rows.filter((r) => r.t <= at)), after: ahead ? unread('clock') : full ? unread('read') : await afterIt(rows) };

        async function beforeIt(all) {
            const open = (r) => foundLater(r) && r.t + STILL_MS > at, known = (r) => (r.save === 'saved' ? !open(r) && (msOf(r.committed_at) ?? endOf(r)) <= at : endOf(r) <= at);
            const list = all.filter(known).slice(0, NEWEST).map((r) => ({ t: r.t, save: r.save !== 'saved' && open(r) ? 'unknown' : r.save, visit: r.visit }));
            if (!list.length && held(0, at - HELD_MS) > 0) return unread('waiting');
            // the clean up took what came before it
            if (!list.length) return at <= now - KEEP_DAYS * DAY + HOUR ? unread('old') : answer([], false);
            const { missed: taps, cut } = await inARow(list, list[list.length - 1].t - SECOND, at, savedAlone, run), missed = taps.filter((r) => !ofOwn(r)), tried = triesOf(taps.filter(ofOwn));
            const few = signOffsIn(missed) < UNSAVED_IN_A_ROW;
            if (few && cut) return { ...unread('read'), tried };
            if (few && held(list[0].t + 1, at - HELD_MS) > 0) return { ...unread('waiting'), tried };
            const oldest = missed.length ? missed[missed.length - 1].t : at;
            inRow = new Set(taps.map((r) => r.t));
            // one that came while this one was being saved did not come before it
            const during = missed.filter((r) => r.t > msOf(own.received_at)).length;
            // one that was saved ends the row, also when that was only known later
            const line = [...taps.map((r) => ({ t: r.t, here: !ofOwn(r), saved: false, visit: r.visit })), ...mine.filter((r) => r.saved || mineToo), ...all.filter((r) => r.save === 'saved').map((r) => ({ t: r.t, saved: true }))];
            return { ...answer(missed, true, { visit }), tried, warns: longest(line) >= UNSAVED_IN_A_ROW, gap: during > 0 || all.some((r) => r.t > oldest && !known(r)) || held(oldest + 1, at) > 0 };
        }

        async function afterIt(all) {
            const missed = all.filter((r) => r.save !== 'saved' && !(r.t <= at && endOf(r) <= at)), came = all.filter((r) => r.t > at || missed.includes(r));
            // one whose end nobody saw can be a saved feedback without a journey. Asked for from this
            // sign off on, because the ones that the first part counts have none after them
            const since = Math.min(...missed.map((r) => r.t), msOf(own.received_at)) - NEAR_MS;
            const alone = missed.length ? await savedAlone(since, to + STILL_MS, run) : { rows: [], cut: null };
            if (alone.cut !== null) return unread('read');
            const both = pairsOf(came, alone.rows, missed.length ? since : at, to + STILL_MS), late = new Set(both.found.slice(0, both.pairs).map((u) => u.r));
            // a visitor who was saved in the end is none of them
            const done = savedVisits([...all, { save: saveState(own), visit }]), lost = missed.filter((r) => !late.has(r) && !done.has(r.visit)), left = lost.filter((r) => !ofOwn(r)), tried = triesOf(lost.filter(ofOwn).map(asMissed));
            const why = !recording() && !(await run(LATER_SQL, [new Date(to)])).length ? 'off' : held(at - HELD_MS + 1, Math.min(to, now - HELD_MS)) > 0 ? 'waiting' : null;
            if (!left.length) return { ...(why ? unread(why) : answer([], came.length > 0)), tried };
            // the longest row without a save that has one of this part. It can begin in the first part and go over this sign off. A
            // saved one without a journey ends it, with the room of inARow
            const line = [...all.filter((r) => r.save === 'saved' || !done.has(r.visit)).map((r) => { const here = came.includes(r); return { t: r.t, here: here && !ofOwn(r), saved: here ? r.save === 'saved' || late.has(r) : !inRow.has(r.t), visit: r.visit }; }), ...mine, ...both.alone.flatMap((f) => [f.t, f.t + NEAR_MS]).map((t) => ({ t, saved: true }))];
            return { ...answer(left.map(asMissed), true, { visit }), tried, why, warns: longest(line) >= UNSAVED_IN_A_ROW };
        }
    } catch { return null; }
}
const picked = ({ state, why, n, tries, visitors, unknown, warns, first, last }) => ({ state, why, n, tries, visitors, unknown, warns, first, last, tried: null });
const unread = (why) => picked(count({ state: 'unread', why })), answer = (missed, any, own) => { const said = picked(count({ state: 'read', missed, any })); return own ? { ...said, visitors: said.visitors && apartFrom(own, missed) } : said; };
// after a restart the visitor of the sheet has a new number, so one of the others can be that visitor
const apartFrom = (own, missed) => tally([...missed, own]).sure;
const asMissed = (r) => ({ t: r.t, unknown: r.save === 'unknown', visit: r.visit });
function triesOf(missed) {
    if (!missed.length) return null;
    const { first, last } = answer(missed, true);
    return { n: missed.length, unknown: missed.filter((r) => r.unknown).length, first, last };
}

// recording(): false when nothing is recorded, state 'off' then
function createRealSaves({ recording, run, savedAlone, held, clock = Date.now, waitMs = WAIT_MS }) {
    const oneRead = createOneRead({ waitMs });
    let kept = null; // the newest answer that was read, with its time, also when it came too late for the page. null once a later read showed that it no longer holds
    let seen = new Map(); // the sign offs without a save, by their time: when a read first found each of them

    async function look() {
        const at = clock(), got = await read({ run, savedAlone, held, now: at });
        if (got.state === 'read') {
            const found = clock();
            for (const row of got.missed) row.seen = seen.get(row.t) ?? found;
            seen = new Map(got.missed.map((row) => [row.t, row.seen]));
            kept = { ...got, readAt: at };
        }
        else if (['waiting', 'old'].includes(got.why)) kept = null;
        return got;
    }

    // Every open admin page asks, so all share one read. When it gives no answer in time, sign offs that were not saved are still
    // told, with the time of that answer (readAt): a slow database must not take a warning back
    async function now(faults) {
        if (!recording()) return count({ state: 'off' });
        const got = await oneRead('saves', look) || { state: 'unread', why: 'read' };
        const old = got.state === 'unread' && kept && kept.readAt <= clock() + AHEAD_MS ? count(kept, faults) : null;
        return old && old.n ? { ...old, readAt: new Date(kept.readAt).toISOString() } : count(got, faults);
    }
    return { now };
}

// on the pool of the Recent feedback list, so a save never waits for a connection because of it
const { now } = createRealSaves({ ...here, run: async (sql, params) => (await require('../../core/db').sidePool('twin-feed', 2).promise().query(sql, params))[0] });

module.exports = { read, count, others, createRealSaves, now, NEWEST, NEWEST_SQL, WINDOW_MAX };
// <Jun Kai end>
