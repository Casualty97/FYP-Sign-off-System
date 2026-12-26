// Owner: Role 3, Jun Kai.
// Does a page on the wall still run? The checks prove only that the kiosk server can deliver the wall page. When the
// browser of the wall is closed, crashed or frozen, nothing else would notice. The kiosk server writes when a wall page
// last loaded its leaves (trace/wallWatch.js, table twin_wall_screens); the admin server reads that here once a minute and
// says when it stopped. What it proves: a wall page runs and gets its leaves. Not that the monitor is on, or that somebody
// can see the picture. There is one row for the 2D and one for the 3D tree, so two screens of one kind hide each other.
// judge and createWatch have no clock or database of their own and are unit-tested in tests/unit/maintenanceWallPresence.test.js.
// <Jun Kai start>
const readiness = require('./readiness');
const { createOneRead } = require('./oneRead');

// How long a wall page may be silent. A healthy one asks at least every 2 minutes (TREE_LIVE_FALLBACK_MS in
// frontend/tree/tree.js, LIVE_FALLBACK_MS in frontend/3dTree/live-updates.js). A browser that wakes the timers of a covered
// window only once a minute, and a load that is written up to 10 s late, make that about 3 minutes and 10 seconds at worst.
// Three of those in a row are missed before anything is said: 9.5 minutes, rounded up.
const ASK_MS = 190 * 1000;
const LIMIT_MS = 10 * 60 * 1000;
const LOOK_MS = 60 * 1000;
// a longer pause between two looks (the PC slept, the database hung), or a clock that moved by itself, starts the count again
const GAP_MS = 3 * 60 * 1000;
const JUMP_MS = 30 * 1000;
const READ_MS = 5 * 1000;
const SURE_MS = 5 * 1000; // many pages can ask at the same moment
// a wall that was used in this time is one that staff expect. After that nothing is said about it
const IN_USE_MS = 7 * 24 * 60 * 60 * 1000;

const isNumber = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

// rows: [{ kind, age_ms }] by the clock of the database, null when they could not be read. The newest of the two kinds counts,
// because only one tree can be shown at a time (Display 2D/3D Tree) and an open page moves to the other one by itself. A time
// from after now (the clock was set back) counts only when no other row shows a page that runs: { age: NaN }
function newestOf(rows) {
    const known = rows.filter((row) => row && (row.kind === '2d' || row.kind === '3d') && isNumber(row.age_ms))
        .map((row) => ({ kind: row.kind, age: Number(row.age_ms), stay: isNumber(row.stay_ms) ? Number(row.stay_ms) : null }));
    const sure = known.filter((row) => row.age >= -readiness.AHEAD_MS).sort((a, b) => a.age - b.age);
    if (sure.length < known.length && !(sure.length && sure[0].age < LIMIT_MS)) return { kind: null, age: NaN };
    return sure[0] || null;
}

// What may be said about the wall now. state:
//   running     a wall page loaded its leaves in the last 10 minutes. young: that page has not run for 10 minutes yet
//   silent      one did since the opening, and none for 10 minutes or longer
//   not-seen    none since the opening (after half an hour), and one was in use in the last 7 days
//   brief       the last page ran for less than 10 minutes, and this server saw none that ran longer in the last 7 days, so
//               it can be somebody who only looked
//   waiting     too early to say, with why: start (no look yet), looks (not 10 minutes of looks without a hole), kiosk (the
//               kiosk server is not known to work since then), database (the last check could not save), opening
//   closed      the kiosk is closed, so nobody needs the wall
//   no-hours    no Operating Hours say that the kiosk is open, so nobody has said when the wall should run
//   no-tree     the saved layout of the wall has no tree, so its page never asks for leaves
//   unused      no wall page in the last 7 days, or never
//   off         recording is switched off (SIGNOFF_TRACE)
//   unread      could not be read, or its time does not fit the clock
// rows also have stay_ms, how long that page had been running at its last load. watchedMs: how long looks without a hole have
// been made while the wall was meant to run. provedMs: for how long the kiosk server has been known to work after the page
// should have asked again. upMs: how long this server watches. openedAt: when a look saw the kiosk open after one that saw it
// closed, so hours that somebody changed count from then. ranLong: this server saw a page in the last 7 days that ran for
// 10 minutes, so there is a wall, and a short visit does not explain it any more. kiosk: { answers, checkedAt } of kioskStatus.js.
// hours: readiness.hoursOf(), undefined when they could not be read. saves: false when the last check could not save. lastAt goes along with every state that has one
function judge({ rows, watchedMs = 0, provedMs = 0, upMs = 0, openedAt = null, recording = true, treeShown = true, open = null, hours, kiosk = null, saves = true, ranLong = false, now } = {}) {
    const out = (state, more) => ({ state, kind: null, lastAt: null, ...more });
    if (!recording) return out('off');
    if (!Array.isArray(rows)) return out('unread');
    const last = newestOf(rows);
    // the recording can have been switched off until this server started, so it says "nobody uses one" only after some looks
    if ((!last || last.age > IN_USE_MS) && upMs < LIMIT_MS) return out('waiting', { why: 'looks' });
    if (!last) return out('unused');
    if (Number.isNaN(last.age)) return out('unread');
    const at = now - Math.max(0, last.age), seen = { kind: last.kind, lastAt: new Date(at).toISOString() };
    const short = last.stay !== null && last.stay < LIMIT_MS;
    if (last.age < LIMIT_MS) return out('running', short ? { ...seen, young: true } : seen);
    if (open !== true) return out(open === false ? 'closed' : 'unread', seen);
    if (hours === undefined) return out('unread', seen);
    if (last.age > IN_USE_MS) return out('unused', seen);
    if (!treeShown) return out('no-tree', seen);
    if (!hours) return out('no-hours', seen);
    if (short && !ranLong) return out('brief', seen);
    if (saves === false) return out('waiting', { ...seen, why: 'database' });
    if (!(watchedMs >= LIMIT_MS)) return out('waiting', { ...seen, why: 'looks' });
    // one check that passed is one moment: a page that waited for the kiosk server needs time to ask again
    if (!(kiosk && kiosk.answers === true && worked(kiosk, at)) || !(provedMs >= ASK_MS)) return out('waiting', { ...seen, why: 'kiosk' });
    const since = Math.max(hours.since, openedAt || 0);
    if (at >= since) return out('silent', seen);
    if (now - since < readiness.SETTLE_MS || upMs < readiness.SETTLE_MS) return out('waiting', { ...seen, why: 'opening' });
    return out('not-seen', { ...seen, opened: hours.opened === false && !openedAt ? null : new Date(since).toISOString() });
}
// the kiosk server passed a check after the page should have asked again, or the fault can be the server's
const worked = (kiosk, loadAt) => Date.parse(kiosk.checkedAt) >= loadAt + ASK_MS;

// The looks. read() answers the rows; facts() what judge needs beside them, read fresh each time. mono: a clock that only
// goes forward, so a PC clock that is set back or forward is noticed.
function createWatch({ read, facts, now = Date.now, mono = () => performance.now() }) {
    // the newest look: { at, mono, rows, fine, since, shut, proved }. since: the start of the looks without a hole. proved: from
    // when on the kiosk server has been known to work after the page should have asked again, null when it is not
    let last = null;
    let looking = null, startTick = null, openedAt = null, ranLongAt = null;

    async function lookNow() {
        const rows = await read().catch(() => null);
        const at = now(), tick = mono(), f = facts();
        const long = (rows || []).filter((row) => row && Number(row.stay_ms) >= LIMIT_MS).map((row) => at - Number(row.age_ms));
        if (long.length) ranLongAt = Math.max(...long);
        const jumped = !!last && Math.abs((at - last.at) - (tick - last.mono)) > JUMP_MS;
        const hole = !last || !last.fine || tick - last.mono > GAP_MS || jumped;
        if (startTick === null) startTick = tick;
        // hours that are null say that nobody set any; undefined, that they could not be read
        const shut = f.open === false || f.hours === null;
        // moves on with every look that finds it closed, so it stops at the first one that finds it open
        if (jumped) openedAt = null;
        else if (last && last.shut) openedAt = at;
        // while one of these is missing nothing can be proved, and a wall gets its full time again afterwards
        const fine = Array.isArray(rows) && f.open === true && !!f.hours && !!f.kiosk && f.kiosk.answers === true && f.saves !== false;
        const page = fine ? newestOf(rows) : null;
        const proved = !page || !worked(f.kiosk, at - page.age) ? null : last && last.proved !== null ? last.proved : tick;
        last = { at, mono: tick, rows, fine, shut, proved, since: hole ? tick : last.since };
    }
    const look = () => {
        if (!looking) looking = lookNow().finally(() => { looking = null; });
        return looking;
    };

    // now, from the newest look. One that is too old says nothing
    function state() {
        const at = now(), tick = mono();
        if (!last || tick - last.mono > GAP_MS || Math.abs((at - last.at) - (tick - last.mono)) > JUMP_MS) return { state: last ? 'unread' : 'waiting', kind: null, lastAt: null, ...(last ? {} : { why: 'start' }) };
        const passed = tick - last.mono, rows = last.rows && last.rows.map((row) => ({ ...row, age_ms: isNumber(row.age_ms) ? Number(row.age_ms) + passed : null }));
        return judge({ ...facts(), rows, watchedMs: last.fine ? tick - last.since : 0, provedMs: last.proved === null ? 0 : tick - last.proved, upMs: tick - startTick, openedAt, ranLong: ranLongAt !== null && at - ranLongAt < IN_USE_MS, now: at });
    }
    // A wall that would be said to have stopped, or not to have loaded a new leaf, is read once more first, or one that somebody
    // has just opened is blamed until the next look. Only a page that runs and has loaded since then becomes a look: nothing else
    // that this finds may change what the looks proved
    let asked = { tick: -Infinity, done: null };
    async function again() {
        const known = Date.parse(state().lastAt), rows = await read().catch(() => null), page = rows && newestOf(rows);
        if (page && page.age < LIMIT_MS && !(now() - page.age <= known + 1000)) await look();
    }
    async function sure() {
        const { state: is, lastAt } = state();
        // a page that runs asks at least every ASK_MS, and the last look can be a minute old
        if (is !== 'off' && !(is === 'running' && now() - Date.parse(lastAt) <= ASK_MS + LOOK_MS)) {
            if (mono() - asked.tick >= SURE_MS) asked = { tick: mono(), done: again() };
            await asked.done;
        }
        return state();
    }
    return { look, state, sure };
}

// ---- on the server ----

const SQL = 'SELECT kind, TIMESTAMPDIFF(MICROSECOND, last_load_at, NOW(3)) DIV 1000 AS age_ms, TIMESTAMPDIFF(MICROSECOND, watching_since, last_load_at) DIV 1000 AS stay_ms FROM twin_wall_screens';
const query = () => new Promise((resolve, reject) => require('../../core/db').all(SQL, [], (error, rows) => (error ? reject(error) : resolve(rows))));
// one question at a time, null when it fails or takes too long, so a database that hangs never collects them
const oneRead = createOneRead({ waitMs: READ_MS });

// The 2D wall can have a saved layout (Wall Studio) without a tree in it. A layout that cannot be read counts as one with a
// tree. The 3D wall has no layout
function treeShown(config, mode) {
    const items = config && config.layoutSettings && config.layoutSettings.wallItems;
    return mode === '3d' || !Array.isArray(items) || items.some((item) => item && item.kind === 'tree');
}

function factsNow() {
    const attempt = (read) => { try { return read(); } catch { return null; } };
    const openState = require('../serverControl/openState');
    const open = attempt(() => openState.current().open);
    let hours; // stays undefined when it cannot be read
    try { hours = readiness.hoursOf(openState.policiesInForce(), Date.now()); } catch { /* not known */ }
    // a database that takes no writes stops the time of the load too, while the page may still get its leaves
    const run = attempt(() => require('./runner').lastRun());
    const shown = attempt(() => treeShown(require('../parameters/store').readParametersConfig(), require('../parameters/treeDisplay').activeTreeDisplayMode()));
    return {
        recording: require('../trace/traceStore').tracingOn(),
        treeShown: shown !== false,
        open: typeof open === 'boolean' ? open : null,
        hours,
        saves: !(run && run.steps.some((step) => ['db', 'save'].includes(step.key) && step.state === 'down')),
        kiosk: require('./kioskStatus').kioskServer()
    };
}

const watch = createWatch({ read: () => oneRead('wall screens', query), facts: factsNow });
let timer = null;
function start() {
    if (timer) return;
    watch.look();
    timer = setInterval(watch.look, LOOK_MS);
    if (timer.unref) timer.unref();
}

module.exports = { judge, createWatch, treeShown, start, state: watch.state, sure: watch.sure, LIMIT_MS, ASK_MS, GAP_MS, JUMP_MS, IN_USE_MS };
// <Jun Kai end>
