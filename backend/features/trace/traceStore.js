// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Writes the live twin's records to submission_traces and twin_wall_screens (database/migrations/017_submission_traces.sql).
// It has a small pool of its own, so a trace never takes a connection that a save is waiting for. Every write is started
// and left to finish: a failed write is reported once and the kiosk carries on without it.
const query = async (sql, params) => (await require('../../core/db').sidePool('submission-trace', 2).promise().query(sql, params))[0];

// SIGNOFF_TRACE=off in backend/.env stops all recording
function tracingOn() {
    return !/^(off|false|0|no)$/i.test(String(process.env.SIGNOFF_TRACE || '').trim());
}

// A submission's own row. Feedback ids only start over when the feedback table is emptied by truncation or rebuilt (a
// fresh install or a cleared database), so the same id can come back: a wall time older than this submission belongs
// to the old one and is cleared.
const ADD_TRACE_SQL = `INSERT INTO submission_traces
    (feedback_id, server, source, received_at, line_ms, gate_ms, save_ms, reply_ms, committed_at, outcome,
     waited_behind, email_state, email_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) AS added
    ON DUPLICATE KEY UPDATE
    wall2d_at = IF(submission_traces.wall2d_at >= added.received_at, submission_traces.wall2d_at, NULL),
    wall3d_at = IF(submission_traces.wall3d_at >= added.received_at, submission_traces.wall3d_at, NULL),
    server = added.server, source = added.source, received_at = added.received_at, line_ms = added.line_ms,
    gate_ms = added.gate_ms, save_ms = added.save_ms, reply_ms = added.reply_ms, committed_at = added.committed_at,
    outcome = added.outcome, waited_behind = added.waited_behind, email_state = added.email_state,
    email_ms = added.email_ms`;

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

const WALL_SCREEN_SQL = `INSERT INTO twin_wall_screens (kind, watching_since, last_load_at) VALUES (?, NOW(3), NOW(3)) AS fresh
    ON DUPLICATE KEY UPDATE
    watching_since = IF(?, fresh.watching_since, twin_wall_screens.watching_since),
    last_load_at = fresh.last_load_at`;

const KEEP_DAYS = 30;
const CLEAN_UP_SQL = `DELETE FROM submission_traces
    WHERE COALESCE(received_at, wall2d_at, wall3d_at) < NOW(3) - INTERVAL ${KEEP_DAYS} DAY`;

const store = {
    addTrace(row) {
        return query(ADD_TRACE_SQL, [row.feedbackId, row.server, row.source, row.receivedAt, row.lineMs, row.gateMs,
            row.saveMs, row.replyMs, row.committedAt, row.outcome, row.waitedBehind, row.emailState, row.emailMs]);
    },
    setEmail(key, email) {
        return query(SET_EMAIL_SQL, [email.state, email.ms, key.feedbackId, key.receivedAt]);
    },
    // the new row first, so a failed write leaves the old row instead of none
    async savedLate(row) {
        await store.addTrace(row);
        return query(DROP_GONE_SQL, [row.server, row.receivedAt]);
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
    console.warn(`Submission trace: ${code}${error && error.code === 'ER_NO_SUCH_TABLE' ? ' (run npm run db:migrate)' : ''}; submissions carry on without it.`);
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

module.exports = { store, safely, reportOnce, tracingOn, KEEP_DAYS };
// <Jun Kai end>
