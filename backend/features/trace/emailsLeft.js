// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The visitor emails that did not go out and that somebody still has to send again. The kiosk tries each one once, and the incident of
// the mail server closes by itself when the login works again, so without this list these visitors would be forgotten. "Needs you" on
// the Dashboard names their number (note), and the sheet "Find a sign off" lists them (list, GET /api/admin/twin/emails-left).
// Nothing is sent from here. Only that an address is stored is read, never which one. Tests: tests/unit/emailsLeft.test.js
const mailWhy = require('../email/mailWhy');
const emailWhy = require('./emailWhy');
const { sameSignOff, firstTryRuns, triedOf, SECOND_TAP_MS } = require('./signOffNow');
const { tracingOn } = require('./traceStore');
const twinFeed = require('./twinFeed');

const DAY_MS = 24 * 60 * 60 * 1000, HOUR_MS = DAY_MS / 24;
const DAYS = 7;       // an older one is not asked for any more
const MOST = 100;     // rows in one answer, the count is always of all of them
const NOTE_MS = 3000; // the alerts of the Dashboard wait so long for the number

const HINT = 'SELECT /*+ MAX_EXECUTION_TIME(2000) */'; // like the guide of a mail incident: it ends in the database too
const TRIES = "('RESEND_VISITOR_EMAIL', 'RESEND_VISITOR_EMAIL_FAILED', 'RESEND_VISITOR_EMAIL_UNSURE')"; // "Send the email again" (core/auditActions.js)
// a first try that failed or whose end is not recorded, and a sign off without a first try for which staff tried one. A day ahead too: the clock can have been set back since
const TRACES_SQL = `${twinFeed.LIST_SQL.split('FROM')[0].replace('SELECT', HINT)}FROM submission_traces WHERE received_at >= ? AND received_at <= ? AND (email_state IN ('failed', 'queued')
    OR (email_state IS NULL AND feedback_id IN (SELECT target_id FROM audit_logs WHERE action IN ${TRIES} AND created_at >= ?))) ORDER BY received_at DESC, id DESC`;
// the ones that can still be sent: the record is there, holds an address, and no email went out for it
const OPEN_SQL = `${HINT} id, created_at FROM feedback WHERE id IN (?) AND is_active = 1 AND email_sent = 0 AND email_sent_at IS NULL
    AND EXISTS (SELECT 1 FROM users u WHERE u.id = feedback.user_id AND u.email_encrypted != '')`;
// one that went out can miss in its record, when the database could not be written then
const TRIES_SQL = `${HINT} target_id AS id, action, created_at FROM audit_logs WHERE action IN ${TRIES} AND created_at >= ? AND target_id IN (?) ORDER BY created_at, id`;
// when the newest email went out: of these days, or one that staff sent for an older sign off. created_at has an index, email_sent_at none
const LAST_SQL = `${HINT} MAX(email_sent_at) AS last FROM feedback WHERE created_at >= ? AND email_sent_at <= ?
    UNION ALL SELECT MAX(created_at) FROM audit_logs WHERE action = 'RESEND_VISITOR_EMAIL' AND created_at >= ? AND created_at <= ?`;

// What is left to do for one of them, or null: 'send' it again, or 'ask' the visitor first, because the email can be there already.
// why: the word of the first try (email/mailWhy.js), null when it is not known. tries: the ones of staff, the oldest first, true when the
// answer of the mail server was lost. A try of staff that failed keeps the visitor in the list. Only when the answer was lost twice it
// does not: staff asked before the second one, and nobody can know more.
// An address that was not taken is out when the kiosk itself found that it is none, or when the mail server took another email after it
// (went). Before that it can refuse everybody (the same rule: maintenance/burst.js). No page changes an address, so a new try changes nothing
function leftOf({ state, why, tries, went }) {
    if (why === 'own' || (why === 'address' && went)) return null;
    const lost = [state === 'queued' || why === 'unsure', ...tries];
    if (!lost.includes(true)) return 'send';
    return tries.at(-1) && lost.indexOf(true) < tries.length ? null : 'ask';
}

// until when it has to wait, 0 when it can be sent now: the times that mailWhy.js names. A day ends at midnight in Singapore
function freeFrom(why, endedAt) {
    if (why === 'later') return endedAt + HOUR_MS;
    return why === 'day' ? (Math.floor((endedAt + 8 * HOUR_MS) / DAY_MS) + 1) * DAY_MS - 8 * HOUR_MS : 0;
}

// Why no email of a visitor can go out now, or null. A state that is not known, or not checked lately, stops nothing. "The login works,
// but the newest visitor emails were not sent" does not either: one that goes out ends it. last: when the newest email went out (ms). After it
// the login that failed before works again. While the saved account is gone or not complete, the login that this server holds can still work
async function stopNow(last = 0) {
    const { thankYouEmailEnabled, badgeEmailEnabled } = require('../parameters/store').readParametersConfig().featureFlags || {}, mail = require('../email/state');
    if (thankYouEmailEnabled === false && badgeEmailEnabled === false) return 'Both visitor emails are switched off in Kiosk Settings';
    if (mail.ofFile() === 'not-set-up') return mail.WORDS['not-set-up'];
    const { code, fault, enter, status, at, words } = mail.current({ maxAgeMs: require('../aiops/healthRecorder').maxAgeMs('email') });
    if (enter ? status === 'down' : fault && code !== 'not-sent' && !(last > Date.parse(at))) return words;
    return await require('../email/visitorLimit').full() ? 'The limit of the kiosk for visitor emails is reached' : null;
}

// a good test email shows too that the mail server takes emails (maintenance/burst.js)
const testAt = (now) => { const test = require('../email/adminRoutes').lastTest() || {}, at = Date.parse(test.ok ? test.at : test.sentAt); return at <= now ? at : 0; };

// { rows, last }. rows: all of them, newest first, the rows of submission_traces with left: { do, text, tried, lost, waits }. tried: when staff
// tried last (ms, null when they did not), lost: whether its answer was lost, waits: until when it has to wait (ms), or null
async function read({ run, saved, now, tested }) {
    const since = now - DAYS * DAY_MS, traces = await run(TRACES_SQL, [new Date(since), new Date(now + DAY_MS), new Date(since)]);
    const ended = traces.filter((t) => !firstTryRuns(t.email_state, now - (t.committed_at || t.received_at), triedOf(t), t.outcome)), ids = ended.map((t) => t.feedback_id);
    if (!ids.length) return { rows: [], last: 0 };
    const range = [new Date(since), new Date(now)], [records, tries, words, sent] = await Promise.all([saved(OPEN_SQL, [ids]), run(TRIES_SQL, [new Date(since), ids]), emailWhy.read(run, ended), saved(LAST_SQL, [...range, ...range])]);
    const last = Math.max(...sent.map((row) => +row.last), tested(now)), open = new Map(records.map((record) => [record.id, record])), rows = [];
    for (const t of ended) {
        const record = open.get(t.feedback_id), own = tries.filter((a) => a.id === t.feedback_id && +a.created_at >= +t.received_at - 1000); // whole seconds. An older one is about another sign off with this number
        if (!record || !sameSignOff(t, record)) continue;
        open.delete(t.feedback_id); // two rows can have the same number, and the newest one is its sign off
        if (own.some((a) => a.action === 'RESEND_VISITOR_EMAIL')) continue;
        // when the first answer did not reach the visitor, the email can have gone out only at a second tap, whose time is not recorded (firstTryRuns).
        // So its try can have ended that much later
        const why = words.get(t.id) ?? null, endedAt = +(t.committed_at || t.received_at) + (t.email_ms || 0), latest = endedAt + (t.outcome === 'saved' ? 0 : SECOND_TAP_MS);
        const lost = own.map((a) => a.action === 'RESEND_VISITOR_EMAIL_UNSURE'), todo = leftOf({ state: t.email_state, why, tries: lost, went: last > latest });
        if (!todo) continue;
        const text = t.email_state === 'queued' ? 'Whether it was sent is not recorded.' : !t.email_state ? 'Nothing is recorded about the first try.' : mailWhy.said(why) || (t.email_ms === 0 ? 'The kiosk held it back itself.' : 'Why is not recorded.'), free = todo === 'send' ? freeFrom(why, endedAt) : 0; // who is asked first has not to wait
        rows.push({ ...t, left: { do: todo, text, tried: own.length ? +own.at(-1).created_at : null, lost: lost.at(-1) || false, waits: free > now ? free : null } });
    }
    return { rows, last };
}

// the list, and why none of it can go out now: also when each of them has to wait. That is only asked when somebody is in it
async function readAll(d, now) {
    const { rows, last } = await read({ ...d, now });
    return [rows, rows.length ? await d.stop(last) || (rows.every((t) => t.left.waits) ? rows[0].left.text.replace(/[.]$/, '') : null) : null];
}
const given = (more) => ({ run: twinFeed.pageQuery, saved: twinFeed.savedQuery, now: Date.now, stop: stopNow, tested: testAt, recording: tracingOn, noteMs: NOTE_MS, ...more });

// for the sheet. stop: why none can go out now, or null. off: new sign offs are not recorded, so they cannot be listed
async function list(more) {
    const d = given(more), now = d.now(), [rows, stop] = await readAll(d, now);
    return { at: new Date(now).toISOString(), days: DAYS, count: rows.length, ask: rows.filter((t) => t.left.do === 'ask').length, stop, off: !d.recording(), traces: rows.slice(0, MOST) };
}

// For "Needs you": { title, text, action, metric, calm }, or null when none is left. calm: nobody can do anything about them now, so it only
// says that they are waiting, also in the line under the title of the Dashboard (brief). It never throws, because the other alerts do not depend on it. "Could not be read" is never "none"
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
    const n = rows.length, one = n === 1, number = n.toLocaleString('en-SG'), ask = rows.filter((t) => t.left.do === 'ask').length, calm = !!stop;
    const title = !ask ? `${number} visitor email${one ? '' : 's'} did not go out` : ask < n ? `${number} visitors may still be without their email`
        : one ? 'A visitor email may not have gone out' : `${number} visitor emails may not have gone out`;
    const text = stop ? `${one ? 'It has' : 'They have'} to wait. ${stop}.` : !ask ? `Open the list and send ${one ? 'it' : 'each one'} again.`
        : ask < n ? 'Open the list. It says which visitor to ask first.' : `Ask the visitor${one ? '' : 's'} first. ${one ? 'It' : 'Each one'} can be there already.`;
    return { title, text, action: 'Press "Open" beside it in "Needs you" on this page.', metric: `${number} left`, calm, ...(calm ? { brief: `${title}. ${one ? 'It has' : 'They have'} to wait` } : {}) };
}

module.exports = { list, note, noteOf, leftOf, freeFrom, stopNow, testAt, DAYS, MOST };
// <Jun Kai end>
