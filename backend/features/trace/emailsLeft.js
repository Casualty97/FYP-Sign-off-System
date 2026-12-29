// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The visitor emails that did not go out and that somebody still has to send again. The kiosk tries each one once, and the incident of
// the mail server closes by itself when the login works again, so without this list these visitors would be forgotten. "Needs you" on
// the Dashboard names their number (note), and the sheet "Find a sign off" lists them (list, GET /api/admin/twin/emails-left).
// Nothing is sent from here. Only that an address is stored is read, never which one. Tests: tests/unit/emailsLeft.test.js
const mailWhy = require('../email/mailWhy');
const emailWhy = require('./emailWhy');
const { sameSignOff, firstTryRuns, triedOf } = require('./signOffNow');
const { tracingOn } = require('./traceStore');
const twinFeed = require('./twinFeed');

const DAY_MS = 24 * 60 * 60 * 1000, HOUR_MS = DAY_MS / 24;
const DAYS = 7;       // an older one is not asked for any more
const MOST = 100;     // rows in one answer, the count is always of all of them
const NOTE_MS = 3000; // the alerts of the Dashboard wait so long for the number

const TRACES_SQL = `${twinFeed.LIST_SQL.split('FROM')[0]}FROM submission_traces
    WHERE received_at >= ? AND received_at <= ? AND email_state IN ('failed', 'queued') AND feedback_id IS NOT NULL ORDER BY received_at DESC, id DESC`;
// the ones that can still be sent: the record is there, holds an address, and no email went out for it
const OPEN_SQL = `SELECT id, created_at FROM feedback WHERE id IN (?) AND is_active = 1 AND email_sent = 0 AND email_sent_at IS NULL
    AND EXISTS (SELECT 1 FROM users u WHERE u.id = feedback.user_id AND u.email_encrypted != '')`;
// "Send the email again" (core/auditActions.js). One that went out can miss in its record, when the database could not be written then
const TRIES_SQL = `SELECT target_id AS id, action, created_at FROM audit_logs WHERE action IN ('RESEND_VISITOR_EMAIL', 'RESEND_VISITOR_EMAIL_FAILED')
    AND created_at >= ? AND target_id IN (?)`;
const LAST_SQL = 'SELECT MAX(email_sent_at) AS last FROM feedback WHERE email_sent_at BETWEEN ? AND ?';

// What is left to do for one of them, or null: 'send' it again, or 'ask' the visitor first, because the email can be there already.
// why: the word of the first try (email/mailWhy.js), null when it is not known. tried: staff sent it again and nothing confirmed that
// it went out. Why that try failed is not kept, so it leaves the visitor in the list. Only after a lost answer it does not, because then
// staff have asked. An address that was not taken is out when the kiosk itself found that it is none, or when the mail server took
// another email after it (went). Before that it can refuse everybody (the same rule: maintenance/burst.js)
function leftOf({ state, why, tried, went }) {
    if (state === 'queued' || why === 'unsure') return tried ? null : 'ask';
    return !tried && (why === 'own' || (why === 'address' && went)) ? null : 'send';
}

// until when it has to wait, 0 when it can be sent now: the times that mailWhy.js names. A day ends at midnight in Singapore
function freeFrom(why, endedAt) {
    if (why === 'later') return endedAt + HOUR_MS;
    return why === 'day' ? (Math.floor((endedAt + 8 * HOUR_MS) / DAY_MS) + 1) * DAY_MS - 8 * HOUR_MS : 0;
}

// Why no email of a visitor can go out now, or null. A state that is not known, or not checked lately, stops nothing. "The login
// works, but the newest visitor emails were not sent" does not either: one that goes out ends it
async function stopNow() {
    const { thankYouEmailEnabled, badgeEmailEnabled } = require('../parameters/store').readParametersConfig().featureFlags || {};
    if (thankYouEmailEnabled === false && badgeEmailEnabled === false) return 'Both visitor emails are switched off in Kiosk Settings';
    const { code, fault, words } = require('../email/state').current({ maxAgeMs: require('../aiops/healthRecorder').maxAgeMs('email') });
    if (code === 'not-set-up' || (fault && code !== 'not-sent')) return words;
    return await require('../email/visitorLimit').full() ? 'The limit of the kiosk for visitor emails is reached' : null;
}

// all of them, newest first: the rows of submission_traces with left: { do, text, tried (ms, null when staff did not try), waits }
async function read({ run, saved, now }) {
    const since = now - DAYS * DAY_MS, traces = await run(TRACES_SQL, [new Date(since), new Date(now)]);
    const ended = traces.filter((t) => !firstTryRuns(t.email_state, now - (t.committed_at || t.received_at), triedOf(t), t.outcome)), ids = ended.map((t) => t.feedback_id);
    if (!ids.length) return [];
    const [records, tries, words, [{ last }]] = await Promise.all([saved(OPEN_SQL, [ids]), run(TRIES_SQL, [new Date(since), ids]), emailWhy.read(run, ended), saved(LAST_SQL, [new Date(since), new Date(now)])]);
    const open = new Map(records.map((record) => [record.id, record])), rows = [];
    for (const t of ended) {
        const record = open.get(t.feedback_id), own = tries.filter((a) => a.id === t.feedback_id && +a.created_at >= +t.received_at - 1000); // whole seconds. An older one is about another sign off with this number
        if (!record || !sameSignOff(t, record) || own.some((a) => a.action === 'RESEND_VISITOR_EMAIL')) continue;
        const why = words.get(t.id) ?? null, endedAt = +(t.committed_at || t.received_at) + (t.email_ms || 0), tried = own.length ? Math.max(...own.map((a) => +a.created_at)) : null;
        const todo = leftOf({ state: t.email_state, why, tried: tried !== null, went: +last > endedAt });
        if (!todo) continue;
        open.delete(t.feedback_id); // two rows can have the same number, and the newest one is its sign off
        const text = t.email_state === 'queued' ? 'Whether it was sent is not recorded.' : mailWhy.said(why) || (t.email_ms === 0 ? 'The kiosk held it back itself.' : 'Why is not recorded.');
        rows.push({ ...t, left: { do: todo, text, tried, waits: freeFrom(why, endedAt) > now } });
    }
    return rows;
}

// the list, and why none of it can go out now. That is only asked when somebody waits
async function readAll(d, now) { const rows = await read({ ...d, now }); return [rows, rows.length ? await d.stop() : null]; }
const given = (more) => ({ run: twinFeed.pageQuery, saved: twinFeed.savedQuery, now: Date.now, stop: stopNow, recording: tracingOn, noteMs: NOTE_MS, ...more });

// for the sheet. stop: why none can go out now, or null. off: new sign offs are not recorded, so they cannot be listed
async function list(more) {
    const d = given(more), now = d.now(), [rows, stop] = await readAll(d, now);
    return { at: new Date(now).toISOString(), days: DAYS, count: rows.length, ask: rows.filter((t) => t.left.do === 'ask').length, stop, off: !d.recording(), traces: rows.slice(0, MOST) };
}

// For "Needs you": { title, text, action, metric, calm }, or null when none is left. calm: nobody can do anything about them now, so it only
// says that they are waiting. It never throws, because the other alerts do not depend on it. "Could not be read" is never "none"
async function note(more) {
    const d = given(more), now = d.now();
    let timer;
    const late = new Promise((resolve, reject) => { timer = setTimeout(() => reject(Object.assign(new Error('no answer in time'), { code: 'ETIMEDOUT' })), d.noteMs); });
    try {
        const [rows, stop] = await Promise.race([readAll(d, now), late]);
        return rows.length ? noteOf(rows, stop) : null;
    } catch (error) {
        twinFeed.reportOnce(error);
        return { title: 'The visitor emails could not be checked', text: 'Whether some did not go out could not be read. Press Refresh to try again.', action: 'Press Refresh on this page.', metric: 'Not read', calm: false, unread: true };
    } finally {
        clearTimeout(timer);
    }
}
function noteOf(rows, stop) {
    const n = rows.length, one = n === 1, number = n.toLocaleString('en-SG'), ask = rows.filter((t) => t.left.do === 'ask').length, calm = !!stop || rows.every((t) => t.left.waits);
    const title = ask === n ? (one ? 'A visitor email may not have gone out' : `${number} visitor emails may not have gone out`)
        : `${number} visitor email${one ? '' : 's'} did not go out${ask ? ', or may not have' : ''}`;
    const text = stop ? `${one ? 'It has' : 'They have'} to wait. ${stop}.` : calm ? `${one ? 'It has' : 'They have'} to wait. ${rows[0].left.text}`
        : ask === n ? `Ask the visitor${one ? '' : 's'} first. ${one ? 'It' : 'Each one'} can be there already.` : `Open the list and send ${one ? 'it' : 'each one'} again. The kiosk does not do it by itself.`;
    return { title, text, action: 'Press "Open" beside it in "Needs you" on this page.', metric: `${number} left`, calm };
}

module.exports = { list, note, noteOf, leftOf, freeFrom, stopNow, DAYS, MOST };
// <Jun Kai end>
