// Owner: Role 3, Jun Kai.
// The facts behind an incident "120 server errors in 5 minutes": the error lines, how the mail account stands, which visitor emails went
// out, how fast the database answers, whether sign offs are saved, the room on the drive and the other open incidents. burstRules.js makes the one next step of them.
// Everything is only read. When the newest mail login is too old a new one is started, and nobody waits for it.
// <Jun Kai start>
const { createOneRead } = require('./oneRead'), { answerFor, needsCheck } = require('./burstRules'), { failedHalf } = require('../email/mailFault'), { latestStart } = require('../aiops/episodes'), { kindsOf, partOf } = require('../aiops/errorParts');
const READ_MS = 3000, HOUR = 60 * 60 * 1000, BEFORE_MS = 5 * 60 * 1000; // for all the reads together. BEFORE_MS: a burst is counted over 5 minutes, so its first errors are older than the incident
const DETAILS = /^\W*Error details:/, TEST_FAILED = /^\W*Email service test failed:/, TO_STAFF = /^\W*(?:Error sending Lost & Found alert email|Error sending an admin account email|Password reset email to account)/; // the line that says why, a test email that failed, and the emails that are not for visitors
const detailsAt = (lines, at) => lines.find((e) => e.t <= at + 2000 && e.t > at - 60000 && DETAILS.test(e.message)); // of the minute before. The Audit Logs keep whole seconds
const NOT_READ = { read: 'the read failed', clock: 'their times lie in the future', waiting: 'their newest end is not on record yet' }; // of realSaves.js. When nothing is recorded, or only long ago, the test sign off counts alone
// the mail server says itself for how long it takes nothing: 421, or the daily limit of the account. The limit of the kiosk has no number of a mail server
const holdOf = ({ message, responseCode }) => (responseCode && /\bdaily\b[^.\n]{0,40}\b(?:limit|quota)\b/i.test(message) ? 'day' : responseCode === 421 ? 'hour' : null);
const ms = (value) => { const t = new Date(value ?? NaN).getTime(); return Number.isFinite(t) ? t : null; };
const SENT_SQL = 'SELECT /*+ MAX_EXECUTION_TIME(2000) */ MIN(CASE WHEN email_sent_at >= ? THEN email_sent_at END) AS first, MAX(email_sent_at) AS last FROM feedback WHERE email_sent = 1 AND email_sent_at BETWEEN ? AND ?';
// The visitor emails that failed (0 ms: the kiosk held the email back itself), and the ones without an end on record. A try can take 10 minutes, so a failed one counts when it ended in the time that is
// looked at (the third ?). Only what "Send the email again" takes: an address is stored, and no email of it went out (noResend in trace/signOffNow.js)
const FAILED_SQL = `SELECT /*+ MAX_EXECUTION_TIME(2000) */ t.id, t.feedback_id, t.server, t.outcome, t.email_state, t.received_at, t.committed_at FROM submission_traces t JOIN feedback f ON f.id = t.feedback_id JOIN users u ON u.id = f.user_id
    WHERE t.received_at BETWEEN ? AND ? AND (t.email_state = 'queued' OR (t.email_state = 'failed' AND t.email_ms > 0 AND COALESCE(t.committed_at, t.received_at) + INTERVAL t.email_ms * 1000 MICROSECOND >= ?)) AND f.email_sent = 0 AND f.email_sent_at IS NULL AND f.is_active = 1 AND u.email_encrypted != ''
    AND f.id NOT IN (SELECT target_id FROM audit_logs WHERE action = 'RESEND_VISITOR_EMAIL' AND target_id IS NOT NULL AND created_at >= ?) ORDER BY t.received_at DESC, t.id DESC`;
const TRIES_SQL = `SELECT /*+ MAX_EXECUTION_TIME(2000) */ a.target_id AS id, a.created_at AS at, f.email_sent = 1 OR f.is_active = 0 AS settled FROM audit_logs a JOIN feedback f ON f.id = a.target_id
    WHERE a.action = 'RESEND_VISITOR_EMAIL_FAILED' AND a.created_at BETWEEN ? AND ? ORDER BY a.created_at DESC, a.id DESC LIMIT 20`;
// The errors of the 5 minutes before the newest one, and the newest email lines of this incident. A closed incident, and one whose
// lines are gone, has the kinds that were saved with it. Lines of a time still to come (the clock was set back) do not count
function linesOf({ incident, events, opened, now }) {
    const { top = [], value = 0 } = incident.evidence || {};
    const own = events.filter((e) => e.level === 'error').map((e) => ({ ...e, t: ms(e.at) })).filter((e) => e.t >= opened - BEFORE_MS && e.t <= now).sort((a, b) => b.t - a.t);
    const to = own.length ? own[0].t : null, window = own.filter((e) => e.t > to - BEFORE_MS), mails = own.filter((e) => partOf(e) === 'email'), earlier = mails[0]?.t <= to - BEFORE_MS ? kindsOf(mails.filter((e) => e.t > mails[0].t - BEFORE_MS)) : [];
    const kinds = own.length ? kindsOf(window) : top.map(({ template, count, part }) => ({ line: template, count, part: part === undefined ? partOf({ message: template }) : part, at: null, code: null }));
    const newest = own.length ? kindsOf(mails.slice(0, 1))[0] : kinds.find((k) => k.part === 'email'), coded = mails.find((e) => e.code || DETAILS.test(e.message)), login = mails.find((e) => e.code && failedHalf(e) === 'login'), staff = mails.find((e) => TO_STAFF.test(e.message));
    const email = newest ? { at: newest.at, line: newest.line, half: failedHalf(coded), code: coded ? kindsOf([coded])[0].code : null, staffAt: staff && failedHalf(detailsAt(mails, staff.t)) === 'email' ? staff.t : 0, hold: coded ? holdOf(coded) : null, holds: mails.filter(holdOf).map((e) => e.t) } : null;
    return { own, total: own.length ? window.length : value, from: own.length ? window.at(-1).t : null, to, kinds, earlier, email, failedLoginAt: login ? login.t : null, refused: login?.code === 'EAUTH', ...(!own.length && { why: 'the log has no lines of this incident' }) };
}
// rows of FAILED_SQL, newest first. An email without an end on record is lost when its server has started again since (starts, ms), or when no try can take that long. Until then nobody
// can send it again (firstTryRuns), and it is on its way. newest: the first that can be sent again. waits: the first that cannot yet. way: slower than usual. sure: how many failed for sure
function lostEmails(rows, starts, now) {
    const { firstTryRuns, triedOf, EMAIL_SOON_MS } = require('../trace/signOffNow'), { EMAIL_TRY_MS } = require('../email/service');
    const all = rows.map((row) => { const since = +(row.committed_at || row.received_at), end = since + EMAIL_TRY_MS, queued = row.email_state === 'queued', runs = firstTryRuns(row.email_state, now - since, triedOf(row), row.outcome);
        return { id: row.feedback_id, since, queued, runs, ended: queued && starts[row.server] <= now && +row.received_at < starts[row.server], until: end > now && end - now <= EMAIL_TRY_MS ? end : now + EMAIL_TRY_MS }; });
    const lost = all.filter((e) => !e.runs || e.ended), way = all.filter((e) => e.runs && !e.ended && now - e.since > EMAIL_SOON_MS);
    return { count: lost.length, sure: lost.filter((e) => !e.queued).length, ended: lost.some((e) => e.ended), newest: lost.find((e) => !e.runs)?.id ?? null, waits: lost.find((e) => e.runs) || null, way: way.length ? { count: way.length, since: way.at(-1).since, until: way[0].until } : null };
}
function createBurst(given = {}) { // it can replace every reader, the clock and the time limit (the unit tests)
    const db = () => require('../../core/db'), engine = () => require('../aiops/engine'), d = {
        readMs: READ_MS, now: Date.now, opened: (incident) => incident.opened_at, events: (hours) => engine().logs(hours, true), open: () => engine().store.listOpen(),
        mail: () => require('../email/state').current(), login: () => require('../health/checks').checkEmail(true), test: () => require('../email/adminRoutes').lastTest(), traced: () => require('../trace/traceStore').tracingOn(),
        // when each server started. This one knows it, and the kiosk server writes it down every 30 s
        starts: async (now) => ({ main: now - process.uptime() * 1000, kiosk: Date.parse((await require('../aiops/serverReadings').readWindow(now - BEFORE_MS, now)).kiosk?.at(-1)?.started) }),
        // a small pool of its own, so these take no connection that a sign off waits for. The timed question waits for one like every page
        rows: async (sql, params) => (await db().sidePool('burst', 3).promise().query(sql, params))[0],
        ping: async () => { const from = performance.now(); await new Promise((resolve, reject) => { db().get('SELECT 1 AS ok', [], (error) => (error ? reject(error) : resolve())); }); return Math.max(1, Math.round(performance.now() - from)); },
        saves: () => require('./realSaves').now(require('./runner').endedFaults()), run: () => require('./runner').lastRun(), shut: () => !require('../serverControl/openState').current().open,
        off: () => { const { thankYouEmailEnabled, badgeEmailEnabled } = require('../parameters/store').readParametersConfig().featureFlags || {}; return thankYouEmailEnabled === false && badgeEmailEnabled === false; }, // no visitor gets an email then
        free: async () => { const s = await require('fs').promises.statfs(require('../../core/paths').ROOT); return s.bavail * s.bsize; }, ...given
    };
    const oneRead = createOneRead({ waitMs: d.readMs }), whyOf = (error) => ({ why: /^[A-Z][A-Z0-9_]+$/.test(error && error.code) ? `the read failed with ${error.code}` : 'the read failed' }); // never its text
    // one read of a kind at a time, for all the panels that ask. late: what it is when no answer came in time
    const part = async (kind, read, late = { why: `no answer came within ${Math.round(d.readMs / 1000)} seconds` }) => (await oneRead(kind, async () => { try { return await read(); } catch (error) { return whyOf(error); } })) ?? late;
    const mailNow = () => { try { const mail = d.mail(); return { ...mail, at: ms(mail.at), nextAt: ms(mail.nextAt), seenAt: ms(mail.seenAt) }; } catch (error) { return whyOf(error); } };
    let login = null; const running = new Map(), shared = (key, make) => running.get(key) || running.set(key, make().finally(() => running.delete(key))).get(key); // login: started here and still running. shared: a flood has 50,000 lines
    async function work(incident, timeline) { // when it opened again, the emails of the first time can still wait. That others went out or were tried counts only since then (again)
        const began = d.now(), from = ms(d.opened(incident)), opened = from > began ? began - BEFORE_MS : from, closed = incident.status === 'resolved', again = Math.max(opened, ms(latestStart(timeline)));
        const { own, ...lines } = linesOf({ incident, opened, now: began, events: closed ? [] : d.events(Math.ceil((began - opened + BEFORE_MS) / HOUR)) });
        if (closed) return answerFor({ closed, now: began, lines }); // opened: when the clock was set back behind it, the lines of the last minutes count
        if (needsCheck(lines, mailNow(), began)) login = login || Promise.resolve().then(d.login).catch(() => null).finally(() => { login = null; });
        const span = (from) => [new Date(from), new Date(began)], about = (kind, none, read) => (lines.email ? part(`${kind} ${opened}`, read) : none);
        const inBase = lines.kinds.some((k) => k.part === 'database'), [sent, failed, tries, speed, free, open, saves] = await Promise.all([
            about('sent', {}, async () => (await d.rows(SENT_SQL, [new Date(again), ...span(opened)]))[0]),
            about('failed', {}, async () => {
                if (!d.traced()) return { why: 'the recording of sign offs is switched off' };
                const range = span(opened - BEFORE_MS - require('../email/service').EMAIL_TRY_MS), rows = await d.rows(FAILED_SQL, [...range, new Date(opened - BEFORE_MS), range[0]]);
                return lostEmails(rows, rows.some((row) => row.email_state === 'queued') ? await d.starts(began) : {}, began);
            }),
            about('tries', [], () => d.rows(TRIES_SQL, span(again))),
            part('db', async () => ({ ms: await d.ping(), at: d.now() }), { slow: true, ms: d.readMs }), part('free', d.free), part('open', d.open), inBase ? part('saves', d.saves) : {}]);
        const run = inBase && d.run(), save = run && run.steps.find((s) => s.key === 'save'), trial = { state: save ? save.state : null, at: save ? ms(run.at) : null, savedAt: save && save.detail ? ms(save.detail.testedAt) : null }; // the test sign off of the path check
        const now = d.now(), email = mailNow(), test = d.test(), tested = test && ms(test.at);
        const tried = (at) => { const line = detailsAt(own, at); return { at, held: own.length > 0 && !own.some((e) => e.t <= at + 2000 && e.t > at - 60000 && partOf(e) === 'email'), half: failedHalf(line), dropped: failedHalf(line) === 'login' && line.code !== 'EAUTH' }; }; // only the log says why. held: no line at all, so the kiosk held it back itself
        const idOf = (...fingerprints) => (open.find((i) => fingerprints.includes(i.fingerprint)) || { id: null }).id;
        return answerFor({
            now, closed, lines, email, off: Boolean(lines.email) && d.off(), checking: Boolean(login) || needsCheck(lines, email, now), running: Boolean(login), failed, db: speed, free, sent: sent.why ? sent : { first: ms(sent.first), last: ms(sent.last) }, test: tested && tested <= now ? { ok: test.ok, at: tested } : null,
            tests: own.filter((e) => TEST_FAILED.test(e.message)).map((e) => ({ id: null, ...tried(e.t) })), tries: tries.why ? tries : tries.filter((t) => !Number(t.settled)).map((t) => ({ id: t.id, ...tried(ms(t.at)) })).filter((t) => !t.held),
            saves: { ...saves, trial, shut: inBase && d.shut(), why: saves.state ? NOT_READ[saves.why] : saves.why }, open: open.why ? open : { mail: idOf('services:down:email'), database: idOf('services:slow:database'), disk: idOf('disk:full:-', 'disk:filling:-'), save: idOf('path:fault:save') }
        });
    }
    // incident: a row of the engine, timeline: its events. null for every other kind of incident, and when the facts cannot be worked out: then the old steps stay
    const failed = (error) => { console.warn(`[aiops] what the errors are about could not be worked out: ${error.message}`); return null; };
    return { forIncident: async (incident, timeline) => (incident && incident.detector === 'logs' && incident.kind === 'burst' ? shared(`${incident.id} ${incident.status}`, () => work(incident, timeline).catch(failed)) : null) };
}
module.exports = { ...createBurst(), createBurst, SENT_SQL, FAILED_SQL, TRIES_SQL };
// <Jun Kai end>
