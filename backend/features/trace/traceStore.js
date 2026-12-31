// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Writes the live twin's records to submission_traces and twin_wall_screens (database/migrations/017_submission_traces.sql).
// It has a small pool of its own, so a trace never takes a connection that a save is waiting for. Every write is started
// and left to finish: a failed write is reported once and the kiosk carries on without it. The row of a sign off is kept
// and written later (rowFor).
const emailWhy = require('./emailWhy');
const { firstOf } = require('./visitNumbers');
const { createWaitingFile } = require('./waitingFile');
const query = async (sql, params) => (await require('../../core/db').sidePool('submission-trace', 2).promise().query(sql, params))[0];

// SIGNOFF_TRACE=off in backend/.env stops all recording
function tracingOn() {
    return !/^(off|false|0|no)$/i.test(String(process.env.SIGNOFF_TRACE || '').trim());
}

// A submission's own row. Feedback ids only start over when the feedback table is emptied by truncation or rebuilt (a
// fresh install or a cleared database), so the same id can come back: a wall time older than this submission belongs
// to the old one and is cleared.
// visit: the number of the sign off (visitNumbers.js). A table from before migration 028 has no such column
const addTraceSql = (visit) => `INSERT INTO submission_traces
    (feedback_id, server, source, received_at, line_ms, gate_ms, save_ms, reply_ms, committed_at, outcome,
     waited_behind, email_state, email_ms${visit ? ', visit' : ''})
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?${visit ? ', ?' : ''}) AS added
    ON DUPLICATE KEY UPDATE
    wall2d_at = IF(submission_traces.wall2d_at >= added.received_at, submission_traces.wall2d_at, NULL),
    wall3d_at = IF(submission_traces.wall3d_at >= added.received_at, submission_traces.wall3d_at, NULL),
    server = added.server, source = added.source, received_at = added.received_at, line_ms = added.line_ms,
    gate_ms = added.gate_ms, save_ms = added.save_ms, reply_ms = added.reply_ms, committed_at = added.committed_at,
    outcome = added.outcome, waited_behind = added.waited_behind, email_state = added.email_state,
    email_ms = added.email_ms${visit ? ', visit = added.visit' : ''}`;

// The thank you email ends after the reply, so it is added to the row afterwards
const SET_EMAIL_SQL = `UPDATE submission_traces SET email_state = ?, email_ms = ?
    WHERE feedback_id = ? AND received_at = ?`;

// Written by the wall PC's server, which can see a leaf before the submission's own row is written: the first time
// a screen of each kind loaded the leaf is kept. A wall time from before the leaf was made (its created_at, which has
// whole seconds, so 2 seconds of slack) belongs to an old submission with the same id and is replaced.
const WALL_SEEN_SQL = {
    '2d': `INSERT INTO submission_traces (feedback_id, wall2d_at) VALUES (?, NOW(3)) AS seen
    ON DUPLICATE KEY UPDATE
    wall2d_at = IF(submission_traces.wall2d_at >= ? - INTERVAL 2 SECOND, submission_traces.wall2d_at, seen.wall2d_at)`,
    '3d': `INSERT INTO submission_traces (feedback_id, wall3d_at) VALUES (?, NOW(3)) AS seen
    ON DUPLICATE KEY UPDATE
    wall3d_at = IF(submission_traces.wall3d_at >= ? - INTERVAL 2 SECOND, submission_traces.wall3d_at, seen.wall3d_at)`
};

// A save that ended after the recorder stopped waiting for a visitor's screen that left: its row went in without a
// feedback id, as client_gone. The row goes in again with the id as saved_late (ADD_TRACE_SQL keeps any wall time the
// wall PC wrote for that id meanwhile), and then the old row without an id goes.
const DROP_GONE_SQL = `DELETE FROM submission_traces
    WHERE feedback_id IS NULL AND outcome = 'client_gone' AND server = ? AND received_at = ? LIMIT 1`;

// A write can go through although its answer was lost. A row with a feedback id is only replaced by a second write, and a
// row without one is looked for before it is written again
const HAS_ROW_SQL = `SELECT 1 FROM submission_traces
    WHERE feedback_id IS NULL AND server = ? AND received_at = ? AND outcome = ? AND line_ms <=> ? LIMIT 1`;

// The same for a row out of the file of this server (waitingFile.js), which can be in the table already: the server was stopped after
// the write and before the file was written again. A row with this feedback id that came in later belongs to another sign off: the ids
// started again meanwhile. A row without an id can have become a saved one (savedLate), and that one keeps its time. One whose save was
// still looked for can be there with the end that was found
const HAS_ID_SQL = 'SELECT 1 FROM submission_traces WHERE feedback_id = ? AND received_at >= ? LIMIT 1';
const HAS_TRY_SQL = `SELECT 1 FROM submission_traces WHERE server = ? AND received_at = ?
    AND ((feedback_id IS NULL AND outcome = ? AND line_ms <=> ? AND gate_ms <=> ? AND save_ms <=> ? AND reply_ms <=> ?) OR outcome = 'saved_late'
    OR (? = 'save_unknown' AND line_ms <=> ?)) LIMIT 1`;

const WALL_SCREEN_SQL = `INSERT INTO twin_wall_screens (kind, watching_since, last_load_at) VALUES (?, NOW(3), NOW(3)) AS fresh
    ON DUPLICATE KEY UPDATE
    watching_since = IF(?, fresh.watching_since, twin_wall_screens.watching_since),
    last_load_at = fresh.last_load_at`;

// The number of a sign off goes from its row and from the rows of its earlier tries when its keep time ends (archive/retention.js).
// Without ids: of every sign off that is not there any more. Before migration 028 there is no number
const GONE = 'feedback_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM feedback WHERE feedback.id = submission_traces.feedback_id)';
async function forgetVisits({ all, run }, feedbackIds = null) {
    try {
        const rows = await all(`SELECT DISTINCT visit FROM submission_traces WHERE ${feedbackIds ? 'feedback_id IN (?)' : GONE} AND visit IS NOT NULL`, feedbackIds ? [feedbackIds] : []);
        if (!rows.length) return;
        // a number can name another one of the same visitor ("15=12?"), and these go with it
        const gone = new Set(rows.map((row) => firstOf(row.visit)));
        const naming = (await all("SELECT DISTINCT visit FROM submission_traces WHERE visit LIKE '%=%'", [])).map((row) => row.visit).filter((visit) => gone.has(firstOf(visit)));
        const visits = [...gone].flatMap((first) => [first, `${first}?`, `${first}??`]).concat(naming);
        for (let i = 0; i < visits.length; i += 500) await run('UPDATE submission_traces SET visit = NULL WHERE visit IN (?)', [visits.slice(i, i + 500)]);
    } catch (error) {
        if (!['ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE'].includes(error.code)) throw error;
    }
}

// Called after a delete has been committed (archive/deletedCounts.js,
// archive/visitorRunner.js), because the delete holds the saves of the visitors and must not wait for this table too. While the table
// is locked or the database is away it is tried again, and what a stopped server left over goes at the next clean up
const FORGET_AGAIN_MS = 60 * 1000;
let forgetting = null, more = false, forgetAgain = null;
function forgetDeleted() {
    clearTimeout(forgetAgain); // one timer, however many deletes met the lock
    more = true;
    if (!forgetting) forgetting = (async () => {
        while (more) {
            more = false;
            if (await safely(() => forgetVisits({ all: query, run: query }))) continue;
            forgetAgain = setTimeout(forgetDeleted, FORGET_AGAIN_MS);
            if (forgetAgain.unref) forgetAgain.unref();
            break;
        }
        forgetting = null; // here and not after the promise: a delete that ends just now starts a run of its own
    })();
    return forgetting;
}

// Why an email did not go out has a write of its own after the row or the state of the email is in (emailWhy.js). Nothing waits for it.
// One that fails is tried again like a row (rowFor), but not when the column is missing: then only the word is lost
const keepWhy = (key, email) => {
    rowFor(key.receivedAt)(() => emailWhy.keep(query, key, email).catch((error) => {
        if (error.code !== 'ER_BAD_FIELD_ERROR') throw error;
        reportOnce(error);
    }), true);
};

const KEEP_DAYS = 30;
const CLEAN_UP_SQL = `DELETE FROM submission_traces
    WHERE COALESCE(received_at, wall2d_at, wall3d_at) < NOW(3) - INTERVAL ${KEEP_DAYS} DAY`;

const store = {
    async addTrace(row, again = false) {
        if (again && !row.feedbackId && (await query(HAS_ROW_SQL, [row.server, row.receivedAt, row.outcome, row.lineMs])).length) return undefined;
        const values = [row.feedbackId, row.server, row.source, row.receivedAt, row.lineMs, row.gateMs,
            row.saveMs, row.replyMs, row.committedAt, row.outcome, row.waitedBehind, row.emailState, row.emailMs];
        const done = await query(addTraceSql(true), [...values, row.visit || null]).catch((error) => {
            if (!['ER_BAD_FIELD_ERROR', 'ER_DATA_TOO_LONG'].includes(error.code)) throw error;
            return query(addTraceSql(false), values);
        });
        keepWhy(row, { state: row.emailState, why: row.emailWhy });
        return done;
    },
    async setEmail(key, email) {
        const done = await query(SET_EMAIL_SQL, [email.state, email.ms, key.feedbackId, key.receivedAt]);
        keepWhy(key, email);
        return done;
    },
    // the new row first, so a failed write leaves the old row instead of none
    async savedLate(row) {
        await store.addTrace(row);
        return query(DROP_GONE_SQL, [row.server, row.receivedAt]);
    },
    async putBack({ row, late }) {
        const there = await (row.feedbackId ? query(HAS_ID_SQL, [row.feedbackId, row.receivedAt]) : query(HAS_TRY_SQL, [row.server, row.receivedAt, row.outcome, row.lineMs, row.gateMs, row.saveMs, row.replyMs, row.outcome, row.lineMs]));
        if (!there.length) return late ? store.savedLate(row) : store.addTrace(row);
        return late ? query(DROP_GONE_SQL, [row.server, row.receivedAt]) : undefined;
    },
    wallSeen(kind, feedbackId, createdAt) {
        const since = createdAt instanceof Date && !Number.isNaN(createdAt.getTime()) ? createdAt : new Date(0);
        return query(WALL_SEEN_SQL[kind], [feedbackId, since]);
    },
    wallScreen(kind, restarted) {
        return query(WALL_SCREEN_SQL, [kind, restarted ? 1 : 0]);
    },
    // the page got an error in place of its leaves: its last load stays, and it starts after that
    wallLost(kind) {
        return query('UPDATE twin_wall_screens SET watching_since = NOW(3) WHERE kind = ?', [kind]);
    },
    cleanUp() {
        return query(CLEAN_UP_SQL);
    }
};

const reported = new Set();
function reportOnce(error) {
    const code = (error && (error.code || error.message)) || 'unknown';
    if (reported.has(code)) return;
    reported.add(code);
    console.warn(`Submission trace: ${code}${error && ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code) ? ' (run npm run db:migrate)' : ''}; submissions carry on without it.`);
}

// Runs one write and never throws or rejects, whatever the write does: resolves true when it went through
function safely(write) {
    try {
        return Promise.resolve(write()).then(() => true, (error) => { reportOnce(error); return false; });
    } catch (error) {
        reportOnce(error);
        return Promise.resolve(false);
    }
}

// The sign offs whose row is not in the table yet. The row goes to the same database as the sign off, so when that breaks,
// the row waits here, in memory, and is tried again until it is in. It holds only what the table holds. A server also keeps the
// rows that wait in a small file (keepOnDisk), so a restart during an outage does not forget them.
const AGAIN_MS = 5000;
const MAX_WAITING = 500;
const waiting = new Set(); // { at, since, write, done, tries, busy, note, kept }; write is null while the end of the save is still looked for
const lost = [];           // when the sign offs came in whose row found no place here, the newest 1000
let timer = null;

// For one sign off. Gives write(fn, note): fn(again) writes the row, and the promise is true once it is in. A second write
// takes the place of one that is not in yet. note: the row is in already, and this only adds to it. kept: { row, late } for the file,
// at first what is known while the end of the save is still looked for
function rowFor(receivedAt, first = null) {
    const entry = { at: receivedAt.getTime(), since: performance.now(), write: null, done: null, tries: 0, busy: false, note: false, kept: first };
    waiting.add(entry);
    if (first) saveSoon();
    return (write, note = false, kept = null) => new Promise((done) => {
        Object.assign(entry, { write, done, note, kept });
        waiting.add(entry);
        tryRow(entry);
        if (kept) saveSoon(); // also for a database that never answers: such a try does not end
    });
}

async function tryRow(entry) {
    if (!entry.write || entry.busy) return true;
    const { write, done } = entry;
    entry.busy = true;
    const ok = await safely(() => write(entry.tries++ > 0));
    entry.busy = false;
    if (entry.write !== write) return tryRow(entry); // there is a newer row to write
    waiting.delete(entry);
    if (entry.kept) saveSoon();
    if (!ok) {
        timer = timer || setTimeout(tryAgain, AGAIN_MS);
        timer.unref();
        if (waiting.size < MAX_WAITING) {
            waiting.add(entry); // behind the others, so a row that MySQL never takes does not hold them up
            return false;
        }
        if (!entry.note) lost.push(entry.at);
        if (lost.length > 1000) lost.shift();
    }
    done(ok);
    return ok;
}

// every row that waits, up to the first one that fails again
async function tryAgain() {
    timer = null;
    for (const entry of waiting) if (!await tryRow(entry)) return;
}

// The file of the rows that wait. A row goes into it when it has waited for half a second, so a sign off whose row is in by then costs
// the disk nothing, also when many come, and a burst of tries is one write. disk: null in everything that is not a server. read: until the old file could be
// read, nothing is written over it
const SAVE_MS = 500;
let disk = null, read = false, saving = null;

function saveSoon(ms = SAVE_MS) {
    if (!disk || !read || saving) return;
    saving = setTimeout(() => saveNow(), ms);
    saving.unref();
}
function saveNow(all = false) {
    clearTimeout(saving);
    saving = null;
    const now = performance.now(), kept = [...waiting].filter((entry) => entry.kept && !entry.note), due = kept.filter((entry) => all || now - entry.since >= SAVE_MS);
    if (!disk.write(due.map((entry) => entry.kept))) saveSoon(AGAIN_MS);
    else if (due.length < kept.length) saveSoon(Math.ceil(SAVE_MS - now + Math.min(...kept.filter((entry) => !due.includes(entry)).map((entry) => entry.since))));
}

// Called once by a server, before it takes sign offs. The rows of the last run count as waiting at once, and they are written like the
// others, 5 s later: a second server that was started by mistake is gone by then, because its port is taken
function keepOnDisk(server, options = {}) {
    if (disk || !tracingOn()) return;
    disk = createWaitingFile({ server, keepDays: KEEP_DAYS, ...options });
    readBack();
    process.on('exit', () => { if (saving) saveNow(true); });
}
function readBack() {
    const found = disk.read();
    if (!found) return void setTimeout(readBack, AGAIN_MS).unref(); // another program holds the file
    read = true;
    for (const kept of found) waiting.add({ at: kept.row.receivedAt.getTime(), since: -SAVE_MS, write: () => store.putBack(kept), done() {}, tries: 1, busy: false, note: false, kept });
    saveSoon();
    if (!waiting.size) return;
    timer = timer || setTimeout(tryAgain, AGAIN_MS);
    timer.unref();
}

// how many sign offs came in from one time to another (ms) that are not in the table, as far as this server knows
const unrecorded = (from, to) => [...waiting].filter((entry) => !entry.note).map((entry) => entry.at).concat(lost).filter((at) => at >= from && at <= to).length;

// the sign offs that nobody has answered yet. One whose save hangs would be in no table and in no list
const open = new Set();
function stillOpen(at) {
    const entry = { at };
    open.add(entry);
    return () => open.delete(entry);
}
const unanswered = (from, to) => [...open].filter(({ at }) => at >= from && at <= to).length;

module.exports = { store, forgetVisits, forgetDeleted, safely, reportOnce, tracingOn, keepOnDisk, saveSoon, rowFor, tryAgain, unrecorded, stillOpen, unanswered, KEEP_DAYS, MAX_WAITING };
// <Jun Kai end>
