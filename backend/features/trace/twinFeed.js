// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The live twin's feed for Maintenance and Diagnostics: the recent feedback submissions (submission_traces, written by
// submissionTrace.js and wallWatch.js) and a live stream that tells an open Maintenance page when they change.
// While at least one page is connected, the database is checked every CHECK_MS with one small query (a fingerprint of
// the newest rows), however many pages are open. When the fingerprint changes (a new submission, its thank you email
// ending, a wall screen loading its leaf) every page is told "traces" and fetches the list again. The stream carries
// none of the submissions' data, only that something changed. It ends after LIFETIME_MS, so the browser connects again
// and the session is checked again: a page whose session has ended then gets 401 and goes back to its timed check. The
// stream follows the pattern of the wall screens' live refresh (backend/features/tree/liveEvents.js).
const CHECK_MS = 1000;            // how often the database is checked while a page is connected
const HEARTBEAT_MS = 25000;       // a comment line keeps an idle connection open
const MAX_CLIENTS = 20;           // more open pages than this are refused (they fall back to their timed check)
const LIFETIME_MS = 10 * 60 * 1000;
const RETRY_MS = 3000;            // how soon a browser connects again after the stream ends or drops
const LIST_DEFAULT = 50;
const LIST_MAX = 200;

const { createOneRead } = require('../maintenance/oneRead');
const signOffNow = require('./signOffNow');
const bothSides = require('./bothSides');

// Every query here runs on a small pool of its own, so the feed never takes a connection that a save is waiting for. The open
// sheets have another one, because one sheet asks up to nine questions and they would keep the lists of every page waiting
const on = (pool) => async (sql, params) => (await require('../../core/db').sidePool(pool, 2).promise().query(sql, params))[0];
const query = on('twin-feed');

// The same for a page that waits for the answer. core/readGuard.js does not watch this pool, so the wait ends here when
// MySQL hangs, after about the same time. A query cannot be stopped, so it counts as out until it ends, and over MAX_OUT
// no new one is sent (20 pages can be connected, and all of them read at the same moment when the feedback changes)
const READ_MS = 8000;
const MAX_OUT = 100;
const noAnswer = () => Object.assign(new Error('The database does not answer'), { code: 'ETIMEDOUT' });
const sender = (ask, out = 0) => async (sql, params) => {
    if (out >= MAX_OUT) throw noAnswer();
    out += 1;
    try { return await ask(sql, params); } finally { out -= 1; }
};
const send = sender(query), sendSheet = sender(on('twin-sheet')), sendSaved = sender(on('twin-saved'));
async function pageQuery(sql, params, ask = send) {
    const answer = ask(sql, params);
    let timer;
    // when the PC slept, the answer can have come in as well: it is read first, and only then the wait ends
    const waited = new Promise((resolve, reject) => { timer = setTimeout(() => setImmediate(reject, noAnswer()), READ_MS); });
    try {
        return await Promise.race([answer, waited]);
    } finally {
        clearTimeout(timer);
    }
}

// The same for an open sheet, which asks the same again every few seconds, on every PC that has it open. A question that is
// still out is not sent a second time (maintenance/oneRead.js), or the slow ones would fill their pool: who asks in its
// first 8 s gets its answer too, and a later one hears at once that there is none
const oneRead = createOneRead({ waitMs: READ_MS });
async function onceQuery(sql, params) {
    const rows = await oneRead(sql + JSON.stringify(params), () => sendSheet(sql, params).catch((error) => { reportOnce(error); throw error; }));
    if (!rows) throw noAnswer();
    return rows;
}

// The submissions of the past 7 days, newest first. Rows that only a wall screen wrote (their submission's own row has
// not been written yet) have no received_at and are left out.
const RECENT = `FROM submission_traces
    WHERE received_at IS NOT NULL AND received_at >= NOW(3) - INTERVAL 7 DAY
    ORDER BY received_at DESC, id DESC`;

// wall2d_ms and wall3d_ms: from the save's commit to a wall screen loading the leaf, worked out by the database
const COLUMNS = `id, feedback_id, server, source, received_at, line_ms, gate_ms, save_ms, reply_ms, committed_at,
    outcome, waited_behind, email_state, email_ms,
    TIMESTAMPDIFF(MICROSECOND, committed_at, wall2d_at) DIV 1000 AS wall2d_ms,
    TIMESTAMPDIFF(MICROSECOND, committed_at, wall3d_at) DIV 1000 AS wall3d_ms`;
const LIST_SQL = `SELECT ${COLUMNS} ${RECENT} LIMIT ?`;

// The submissions received in a past stretch, oldest first, for the playback of the live twin (maintenance/playback.js).
// Same columns as the list, so the page draws a past submission the same way as a recent one. 2000 is about one
// submission every 30 seconds for 16 hours; a busier stretch is cut there and the playback says so after the cut.
const BETWEEN_SQL = `SELECT ${COLUMNS} FROM submission_traces
    WHERE received_at >= ? AND received_at <= ? ORDER BY received_at, id LIMIT ?`;
const BETWEEN_MAX = 2000;
const between = (from, to, { run = pageQuery } = {}) => run(BETWEEN_SQL, [new Date(from), new Date(to), BETWEEN_MAX]);
// the saved feedback of the same stretch that has no such row
// (on a pool of its own: when the feedback table is locked, the reads of the journeys still get their answer)
const savedQuery = (sql, params) => pageQuery(sql, params, sendSaved);
const savedAlone = (from, to) => bothSides.savedAlone(from, to, savedQuery);

// One sign off, for a link to it: by its feedback number, or by the moment it arrived. With the time of each wall's load
// itself, because a wall can have the leaf before the server hears that the save went through
const BY_FEEDBACK_SQL = `SELECT ${COLUMNS}, wall2d_at, wall3d_at FROM submission_traces WHERE feedback_id = ? AND received_at IS NOT NULL`;
const BY_ARRIVAL_SQL = `SELECT ${COLUMNS}, wall2d_at, wall3d_at FROM submission_traces WHERE received_at = ? ORDER BY id`;
const { KEEP_DAYS } = require('./traceStore');

// One row that changes whenever one of the newest rows is added, removed or changed. Each column goes in as text, an
// empty one as '', so a value moving from one column to the next still changes the checksum.
const FINGERPRINT_SQL = `SELECT COUNT(*) AS row_count, COALESCE(MAX(id), 0) AS newest_id,
    COALESCE(SUM(CRC32(CONCAT_WS('|', id, IFNULL(feedback_id, ''), IFNULL(received_at, ''), IFNULL(committed_at, ''),
        IFNULL(outcome, ''), IFNULL(email_state, ''), IFNULL(email_ms, ''), IFNULL(wall2d_at, ''), IFNULL(wall3d_at, '')))), 0) AS checksum
    FROM (SELECT id, feedback_id, received_at, committed_at, outcome, email_state, email_ms, wall2d_at, wall3d_at
        ${RECENT} LIMIT ${LIST_MAX}) AS newest`;

// When each kind of wall screen started being watched and last loaded the leaves (twin_wall_screens), so the page can
// say why a submission has no wall time
const WALLS_SQL = 'SELECT kind, watching_since, last_load_at FROM twin_wall_screens';

const reported = new Set();
function reportOnce(error) {
    const code = (error && (error.code || error.message)) || 'unknown';
    if (reported.has(code)) return;
    reported.add(code);
    console.warn(`Submission feed: ${code}${error && error.code === 'ER_NO_SUCH_TABLE' ? ' (run npm run db:migrate)' : ''}`);
}

// One server sent events message
function formatEvent(type, data) {
    return `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
}

// The fingerprint row as one comparable string (null without a row)
function fingerprintKey(row) {
    if (!row) return null;
    return ['row_count', 'newest_id', 'checksum'].map((key) => String(row[key] ?? '')).join('|');
}

// The number of submissions asked for: 1 to LIST_MAX, LIST_DEFAULT when it is missing or not a whole number
function listLimit(asked) {
    if (!/^\d{1,4}$/.test(String(asked ?? ''))) return LIST_DEFAULT;
    return Math.min(LIST_MAX, Math.max(1, Number(asked)));
}

// Which tree the wall screens are set to show now ('2d' or '3d', chosen in Digital Tree Adjustment > Display 2D/3D
// Tree), so the page can say why the other wall gets no times. Only one tree's page opens on the walls, because the
// other address sends the screen to the chosen one. null when the setting cannot be read.
const chosenTree = () => require('../parameters/treeDisplay').activeTreeDisplayMode();

function readDisplay(read) {
    try {
        const mode = read();
        return mode === '2d' || mode === '3d' ? mode : null;
    } catch {
        return null;
    }
}

// The newest submissions, the wall screens' state, the tree the walls show and the server's time (the page works out
// how long ago things were from it, not from the clock of the computer it runs on). run and display are swapped in by
// the tests.
async function recent(asked, { run = pageQuery, now = Date.now, display = chosenTree } = {}) {
    const [traces, screens] = await Promise.all([run(LIST_SQL, [listLimit(asked)]), run(WALLS_SQL)]);
    return { at: new Date(now()).toISOString(), traces: bothSides.onceEach(traces), walls: wallsOf(screens), display: readDisplay(display) };
}

function wallsOf(screens) {
    const walls = { '2d': null, '3d': null };
    for (const screen of screens) {
        if (screen.kind === '2d' || screen.kind === '3d') walls[screen.kind] = { watching_since: screen.watching_since, last_load_at: screen.last_load_at };
    }
    return walls;
}

// The end of a link to a sign off: its feedback number ("7341"), or its journey number and the time it arrived in ms
// ("t9912-1766628372123"), for one that was not saved. Numbers start over when a table is emptied, so the time has to fit
const LINK = /^(?:([1-9]\d{0,9})|t([1-9]\d{0,9})-(\d{13}))$/;

// The journey a link names while its row is kept, and where its leaf and its email are now (signOffNow.js). null when the
// text names no sign off; trace: null when no such journey is there. saved_at tells then whether the feedback itself is
// still there. A read that failed is an error and never "not there", only a journey that was found opens without its record.
async function signOff(asked, { run = onceQuery, now = Date.now, ...more } = {}) {
    const link = LINK.exec(asked), at = new Date(now()).toISOString(); // before the reads, or an older reading can count as the newer one
    if (!link) return null;
    const [, number, id, arrived] = link;
    const read = number ? run(signOffNow.RECORD_SQL, [Number(number)]) : null;
    if (read) read.catch(() => {}); // told below
    const traces = await (number ? run(BY_FEEDBACK_SQL, [Number(number)]) : run(BY_ARRIVAL_SQL, [new Date(Number(arrived))]));
    let trace = traces[0] || null, record = null, state = null;
    if (!number) {
        // the row of a late save takes the place of the first one (traceStore.savedLate) and keeps its arrival
        const late = traces.filter((t) => t.outcome === 'saved_late');
        trace = traces.find((t) => t.id === Number(id)) || (late.length === 1 ? late[0] : null);
    }
    if (trace) {
        const { row, ...found } = await signOffNow.now(trace, { run, now, record: read, failed: reportOnce, ...more });
        state = found;
        if (number) record = row || null;
        if (record && !signOffNow.sameSignOff(trace, record)) trace = state = null;
    } else if (number) {
        record = (await read)[0] || null;
    }
    return { at, trace, saved_at: record && record.created_at, kept_days: KEEP_DAYS, now: state };
}

// The line about the newest leaves in the card. It is an extra: the list does not wait longer than this for it, and null
// means that it is not known
const LINE_MS = 1000;
async function treeLine(more) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, LINE_MS, null); });
    try {
        return await Promise.race([signOffNow.treeLine({ run: onceQuery, ...more }), late]);
    } catch (error) {
        reportOnce(error);
        return null;
    } finally {
        clearTimeout(timer);
    }
}

async function readFingerprint() {
    return (await query(FINGERPRINT_SQL))[0] || null;
}

// read() resolves to the fingerprint row (readFingerprint by default). The timers and the clock can be replaced in tests.
function createTwinFeed({ read = readFingerprint, checkMs = CHECK_MS, heartbeatMs = HEARTBEAT_MS, maxClients = MAX_CLIENTS,
    lifetimeMs = LIFETIME_MS, now = Date.now, timers = { setInterval, clearInterval, setTimeout, clearTimeout } } = {}) {
    const clients = new Set();
    let checkTimer = null, heartbeatTimer = null;
    let lastKey = null, checking = false, checkAgain = false;

    // a timer that never keeps the server running by itself
    const loose = (timer) => {
        if (timer && typeof timer.unref === 'function') timer.unref();
        return timer;
    };

    function send(text) {
        for (const res of clients) {
            try { res.write(text); } catch { clients.delete(res); }
        }
    }

    // One check at a time; a check asked for while one runs is done straight after it. Resolves when done, never rejects.
    async function check() {
        if (checking) { checkAgain = true; return; }
        checking = true;
        try {
            const key = fingerprintKey(await read());
            if (key !== null && lastKey !== null && key !== lastKey) send(formatEvent('traces', { at: new Date(now()).toISOString() }));
            if (key !== null) lastKey = key;
        } catch (error) {
            reportOnce(error);
        } finally {
            checking = false;
        }
        if (checkAgain) {
            checkAgain = false;
            if (clients.size) await check();
        }
    }

    function start() {
        if (checkTimer) return;
        check(); // the starting point
        checkTimer = loose(timers.setInterval(check, checkMs));
        heartbeatTimer = loose(timers.setInterval(() => send(': keep-alive\n\n'), heartbeatMs));
    }

    function stop() {
        if (checkTimer) timers.clearInterval(checkTimer);
        if (heartbeatTimer) timers.clearInterval(heartbeatTimer);
        checkTimer = heartbeatTimer = null;
        lastKey = null; // checked afresh when a page connects again
    }

    // GET /api/admin/twin/events
    function handler(req, res) {
        if (clients.size >= maxClients) {
            res.status(503).json({ success: false, error: 'Too many live feed connections' });
            return;
        }
        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no'
        });
        res.write(`retry: ${RETRY_MS}\n\n`);
        res.write(formatEvent('ready', { at: new Date(now()).toISOString() }));
        clients.add(res);
        start();
        let closed = false;
        const ends = loose(timers.setTimeout(() => {
            try { res.end(); } catch { /* already gone */ }
            close();
        }, lifetimeMs));
        function close() {
            if (closed) return;
            closed = true;
            timers.clearTimeout(ends);
            clients.delete(res);
            if (!clients.size) stop();
        }
        req.on('close', close);
        res.on('close', close);
        res.on('error', close);
    }

    return { handler, check, stop, clientCount: () => clients.size };
}

module.exports = {
    createTwinFeed, recent, between, savedAlone, signOff, treeLine, pageQuery, savedQuery, listLimit, formatEvent, fingerprintKey, reportOnce,
    LIST_SQL, BETWEEN_SQL, BETWEEN_MAX, FINGERPRINT_SQL, CHECK_MS, LIFETIME_MS, MAX_CLIENTS, LIST_DEFAULT, LIST_MAX
};
// <Jun Kai end>
