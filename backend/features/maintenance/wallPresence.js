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
// a wall that was used in this time is one that staff expect. After that nothing is said about it
const IN_USE_MS = 7 * 24 * 60 * 60 * 1000;

const isNumber = (value) => value !== null && value !== undefined && value !== '' && Number.isFinite(Number(value));

// rows: [{ kind, age_ms }] by the clock of the database, null when they could not be read. The newest of the two kinds counts,
// because only one tree can be shown at a time (Display 2D/3D Tree) and an open page moves to the other one by itself. A time
// from after now (the clock was set back) counts only when no other row shows a page that runs: { age: NaN }
function newestOf(rows) {
    const known = rows.filter((row) => row && (row.kind === '2d' || row.kind === '3d') && isNumber(row.age_ms))
        .map((row) => ({ kind: row.kind, age: Number(row.age_ms) }));
    const sure = known.filter((row) => row.age >= -readiness.AHEAD_MS).sort((a, b) => a.age - b.age);
    if (sure.length < known.length && !(sure.length && sure[0].age < LIMIT_MS)) return { kind: null, age: NaN };
    return sure[0] || null;
}

// What may be said about the wall now. state:
//   running     a wall page loaded its leaves in the last 10 minutes
//   silent      one did since the opening, and none for 10 minutes or longer
//   not-seen    none since the opening (after half an hour), and one was in use in the last 7 days
//   waiting     too early to say: this server watches for less than 10 minutes, or the kiosk server is not known to work
//   closed      the kiosk is closed, so nobody needs the wall
//   no-hours    no Operating Hours say that the kiosk is open, so nobody has said when the wall should run
//   no-tree     the saved layout of the wall has no tree, so its page never asks for leaves
//   unused      no wall page in the last 7 days, or never
//   off         recording is switched off (SIGNOFF_TRACE)
//   unread      could not be read, or its time does not fit the clock
// watchedMs: how long looks without a hole have been made while the wall was meant to run. kiosk: { answers, checkedAt } of
// kioskStatus.js. hours: readiness.hoursOf(). lastAt goes along with every state that has one
function judge({ rows, watchedMs = 0, recording = true, treeShown = true, open = null, hours = null, kiosk = null, now } = {}) {
    const out = (state, more) => ({ state, kind: null, lastAt: null, ...more });
    if (!recording) return out('off');
    if (!Array.isArray(rows)) return out('unread');
    const last = newestOf(rows);
    if (!last) return out('unused');
    if (Number.isNaN(last.age)) return out('unread');
    const at = now - Math.max(0, last.age), seen = { kind: last.kind, lastAt: new Date(at).toISOString() };
    if (last.age < LIMIT_MS) return out('running', seen);
    if (open !== true) return out(open === false ? 'closed' : 'unread', seen);
    if (last.age > IN_USE_MS) return out('unused', seen);
    if (!treeShown) return out('no-tree', seen);
    if (!hours) return out('no-hours', seen);
    // the kiosk server must have worked after the page should have asked again, or the fault can be the server's
    const checked = kiosk && kiosk.answers === true ? Date.parse(kiosk.checkedAt) : NaN;
    if (!(watchedMs >= LIMIT_MS) || !(checked >= at + ASK_MS)) return out('waiting', seen);
    if (at >= hours.since) return out('silent', seen);
    return now - hours.since >= readiness.SETTLE_MS ? out('not-seen', { ...seen, opened: hours.opened === false ? null : new Date(hours.since).toISOString() }) : out('waiting', seen);
}

// The looks. read() answers the rows; facts() what judge needs beside them, read fresh each time. mono: a clock that only
// goes forward, so a PC clock that is set back or forward is noticed.
function createWatch({ read, facts, now = Date.now, mono = () => performance.now() }) {
    let last = null; // the newest look: { at, mono, rows, since }, since: the start of the looks without a hole
    let looking = null;

    async function lookNow() {
        const rows = await read().catch(() => null);
        const at = now(), tick = mono(), f = facts();
        const hole = !last || !last.fine || tick - last.mono > GAP_MS || Math.abs((at - last.at) - (tick - last.mono)) > JUMP_MS;
        // while one of these is missing nothing can be proved, and a wall gets its full time again afterwards
        const fine = Array.isArray(rows) && f.open === true && !!f.hours && !!f.kiosk && f.kiosk.answers === true;
        last = { at, mono: tick, rows, fine, since: hole ? tick : last.since };
    }
    const look = () => {
        if (!looking) looking = lookNow().finally(() => { looking = null; });
        return looking;
    };

    // now, from the newest look. One that is too old says nothing
    function state() {
        const at = now(), tick = mono();
        if (!last || tick - last.mono > GAP_MS || Math.abs((at - last.at) - (tick - last.mono)) > JUMP_MS) return { state: last ? 'unread' : 'waiting', kind: null, lastAt: null };
        const passed = tick - last.mono, rows = last.rows && last.rows.map((row) => ({ ...row, age_ms: isNumber(row.age_ms) ? Number(row.age_ms) + passed : null }));
        return judge({ ...facts(), rows, watchedMs: last.fine ? tick - last.since : 0, now: at });
    }
    return { look, state };
}

// ---- on the server ----

const SQL = 'SELECT kind, TIMESTAMPDIFF(MICROSECOND, last_load_at, NOW(3)) DIV 1000 AS age_ms FROM twin_wall_screens';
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
    const shown = attempt(() => treeShown(require('../parameters/store').readParametersConfig(), require('../parameters/treeDisplay').activeTreeDisplayMode()));
    return {
        recording: require('../trace/traceStore').tracingOn(),
        treeShown: shown !== false,
        open: typeof open === 'boolean' ? open : null,
        hours: attempt(() => readiness.hoursOf(openState.policiesInForce(), Date.now())),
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

module.exports = { judge, createWatch, treeShown, start, state: watch.state, LIMIT_MS, ASK_MS, GAP_MS, JUMP_MS, IN_USE_MS };
// <Jun Kai end>
