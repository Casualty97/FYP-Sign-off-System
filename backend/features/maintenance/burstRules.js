// Owner: Role 3, Jun Kai.
// What a burst of server errors means, and the one next step for staff: facts in (burst.js), answer out. Each part that has error lines
// gets the first of its own rows that fits (the table: docs/features/maintenance.md), and the biggest part whose row asks for something gives
// the main step. A login that works never proves that emails go out. A fact that could not be read is named and never counts as "none".
// <Jun Kai start>
const { clock } = require('../../core/clock'), { FILE_FAULTS, WORDS } = require('../email/state'), { LATENCY_FLOOR_MS } = require('../aiops/detectors'), { NO_ROOM_BYTES } = require('./guideDatabaseDown');
const MINUTE = 60 * 1000, LOGIN_OLD_MS = 5 * MINUTE, SLACK_MS = 2000, MOST = 30; // the mail check keeps an answer as long. The Audit Logs keep whole seconds, so a try can stand before its own line
const FRESH_MS = 2 * MINUTE, fresh = (at, now) => now - at < FRESH_MS; // a line this young says that its errors go on
// ---- the words: times in Singapore, with the date when it is not today
const DAY = new Intl.DateTimeFormat('en-SG', { day: 'numeric', month: 'short', timeZone: 'Asia/Singapore' }); const stamp = (t, now) => (!t ? 'a time that is not known' : DAY.format(t) === DAY.format(now) ? clock(t) : `${clock(t)} on ${DAY.format(t)}`);
const size = (bytes) => (bytes < 1024 ** 3 ? `${Math.floor(bytes / 1024 ** 2)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`), some = ({ count, total }) => `${count} of ${total} errors ${count === 1 ? 'is' : 'are'}`;
const share = (g) => (!g.count ? 'Earlier errors are' : g.count < g.total ? some(g) : g.total === 1 ? 'The newest error is' : `All ${g.total} errors are`);
const amount = (g) => (!g.count ? 'earlier errors are' : g.count === g.total ? 'all errors are' : g.count >= 0.9 * g.total ? 'nearly all errors are' : g.count > g.total / 2 ? 'most errors are' : some(g));
const SAID = { refused: 'The mail server refused the login', unreachable: 'The mail server could not be reached', later: 'The mail server asked to try again later', certificate: 'The certificate of the mail server was not accepted' }, BELOW = ' The steps are below.', FIRST = { unreachable: 'Look whether the server PC has internet.', later: 'Wait an hour, and then check the email again.', certificate: 'Compare the date and the time of the server PC with your phone.' }; // the first of the steps in playbooks.js
const seen = (what) => `You see that it worked when ${what}.`, EMAIL_OUT = seen('a visitor email goes out'), QUICK = `It is over when the database answers in less than ${LATENCY_FLOOR_MS} ms again.`;
const NO_PART = 'a technician has to read them', NO_CHECK = 'The kiosk cannot check by itself whether it is repaired. This incident closes when no new errors come, but that does not prove a repair.', ONLY_LINES = 'the kiosk only has the error lines';
// ---- the steps. admin: only a System Admin can do it, so the page asks everybody else to "Ask a System Admin to ..."
const step = (text, button = null, more = {}) => ({ text, button, admin: false, steps: null, done: false, after: null, ...more }), button = (kind, label, id = null) => ({ kind, id, label });
const NOTHING = step('Nothing to repair.', null, { done: true }), AGAIN = step('Press "Check again".'), HEALTH = step('Open System Health and look at the card "MySQL database".', button('health', 'Open System Health'));
const MAIL_PAGE = button('mail', 'Open Mail Account'), SEND_TEST = step('Press "Send test" on the Mail Account page.', MAIL_PAGE, { admin: true });
const LOOK = step('Look for the newest sign offs whose email was not sent, and send each of these emails again.'), openIncident = (what, id) => step(`Open the incident of the ${what}.`, button('incident', 'Open that incident', id));
const sendAgain = (id, more) => step(`Open sign off ${id} and press "Send the email again".${more}`, button('signoff', `Open sign off ${id}`, id)), toTeam = (after = null) => step('Give the error lines to the technical team. They are in the incident file, which you can print.', button('file', 'Open the incident file'), { after });
// the visitor emails that did not go out, also the ones of which nobody knows it, and the ones on their way: what is said, and the next step. until: up to the next full minute
const them = (n, one, more) => (n === 1 ? one : more), arrived = ({ count, sure, ended }) => `It is not known whether ${count - sure}${sure ? ' more' : ` visitor ${them(count, 'email', 'emails')}`} arrived, because ${ended ? `the server ended while ${them(count - sure, 'it was on its', 'they were on their')} way` : `the end of the ${them(count - sure, 'try is', 'tries is')} not on record`}.`;
const lostSaid = (f) => [f.sure && `${f.sure} visitor ${them(f.sure, 'email', 'emails')} did not go out.`, f.count > f.sure && arrived(f)].filter(Boolean).join(' ');
const lostNext = ({ count, newest, waits }, until, id = newest) => (newest ? sendAgain(id, count > 1 ? ` Then do the same for the other ${count === 2 ? 'one: this panel names it next' : `${count - 1}: this panel names them one by one`}.` : '') : step(`Wait until ${until(waits.until)}. Then open sign off ${waits.id} and press "Send the email again".`));
const thenSend = (id, first = '') => toTeam({ id, text: id ? `${first}After the technical team has answered, open sign off ${id} and press "Send the email again".` : 'After the technical team has answered, a System Admin presses "Send test" on the Mail Account page.' });
const works = (mail) => mail.code === 'ready' || mail.code === 'not-sent', failedAfter = (lines, mail) => works(mail) && lines.failedLoginAt > mail.at, refusedAfter = (lines, mail) => lines.refused && failedAfter(lines, mail);
// True while the newest login says nothing about now and a new one can be made: it is older than 5 minutes, it is of a time still to come (the clock was set back),
// or it worked and a newer line has the code of a failed login. Then burst.js starts a login. A line without a code never asks for one. nextAt: until then no page gets
// a new login (email/state.js), so nobody waits for one: the last answer counts. Only for a login that was refused the last minute is worth it
const needsCheck = (lines, mail, now) => Boolean(lines.email && !mail.why && mail.code !== 'not-set-up') && (!(mail.at <= now && now - mail.at <= LOGIN_OLD_MS) || failedAfter(lines, mail)) && (!mail.nextAt || now >= mail.nextAt || (lines.refused && mail.nextAt - now <= MINUTE));
// ---- the rows. shown: [what, fact, proven], unknown: [what, why], readAt: when the fact that decides was read. g: { count, total, at }
const row = (nr, found, next, reason, worked, more) => ({ row: nr, found, step: next, reason, works: next.done ? 'This incident closes by itself when no new errors come.' : worked, ...more });
function emailRow(f, g) {
    const { now, email: mail, sent, failed, test, lines: { email: line } } = f, at = (t) => stamp(t, now), until = (t) => at(Math.ceil(t / MINUTE) * MINUTE), about = `${share(g)} about the email`, readAt = mail.at;
    if (mail.code === 'not-set-up') return !g.count && failed.count === 0 ? null : row(12, `${about}. ${WORDS[mail.code]}.`, toTeam(), 'No email is tried then, so this does not explain these lines.', NO_CHECK);
    // a test email has no photo, so it says nothing while the email of a visitor failed
    const tested = (test && test.ok && failed.count === 0 && test.at) || 0, went = Math.max(sent.last || 0, tested), left = failed.count;
    const old = needsCheck(f.lines, mail, now), lost = mail.code === 'not-sent', broken = FILE_FAULTS.includes(mail.code), login = works(mail) ? `The login to the mail server worked at ${at(mail.at)}` : `An email went out at ${at(went)}`;
    const said = broken ? WORDS[mail.code] : `${SAID[mail.code] || 'The mail check failed'} at ${at(mail.at)}`;
    // a broken settings file is a fault also after an email went out: the other server may hold no login
    if (broken || (mail.fault && !lost && !old && went <= Math.max(mail.at, line.at))) return row(2, `${about}: ${mail.words}.`, f.open.mail ? openIncident('email', f.open.mail)
        : FIRST[mail.code] ? step(FIRST[mail.code] + BELOW, null, { steps: 'mail' }) : step('Open the Mail Account page.', MAIL_PAGE, { steps: 'mail', admin: true }), `${said}, and ${amount(g)} about the email.`, EMAIL_OUT, { readAt, shown: [said, about, true] });
    // the mail server refused the login of an email after the last login that worked, and a new one has to wait: the line is the newer answer
    if (!old && refusedAfter(f.lines, mail) && went <= f.lines.failedLoginAt) return row(2, `${about}: ${WORDS.refused}.`, step('Open the Mail Account page.', MAIL_PAGE, { steps: 'mail', admin: true }), `The mail server refused the login of an email at ${at(f.lines.failedLoginAt)}, and ${amount(g)} about the email.`, EMAIL_OUT, { readAt: f.lines.failedLoginAt, shown: [`The mail server refused the login of an email at ${at(f.lines.failedLoginAt)}`, about, true] });
    // a try that failed at the login says nothing once the login works. Row 3 waits for a check that runs, because it can end in row 2
    const tries = Array.isArray(f.tries) ? f.tries.filter((t) => t.half !== 'login') : [], odd = tries.find((t) => sent.first && t.at > sent.first), waiting = left - new Set(tries.map((t) => t.id)).size;
    const others = waiting > 0 ? `The other ${waiting === 1 ? 'one' : waiting} may go out now: send ${waiting === 1 ? 'it' : 'them'} again too. ` : '';
    if (odd && !old) return row(3, `Some emails go out, others do not${failed.sure ? `: ${failed.sure} did not go out` : ''}.`, thenSend(odd.id, others), `${about}. An email went out at ${at(sent.first)}. The email of sign off ${odd.id} was sent again and failed at ${at(odd.at)}.`, seen(`the email of sign off ${odd.id} goes out`),
        { shown: ['Some emails go out, others do not', `One went out at ${at(sent.first)}, another one failed at ${at(odd.at)}`, true], unknown: [`Why the email of sign off ${odd.id} does not go out`, ONLY_LINES] });
    const what = `${went === tested ? 'A test email went out' : 'An email went out again'} at ${at(went)}`;
    const [rest, next] = failed.why ? ['Whether others did not go out could not be read.', LOOK] : left ? [lostSaid(failed), lostNext(failed, until)]
        : failed.way ? [`${failed.way.count} visitor ${them(failed.way.count, 'email has been on its', 'emails have been on their')} way since ${at(failed.way.since)}.`, step(`Wait until ${until(failed.way.until)}: then this panel says whether ${them(failed.way.count, 'it', 'they')} went out.`)]
        : lost ? (went > mail.seenAt ? ['The mail check has not seen it yet.', AGAIN] : ['The newest visitor emails were not sent.', SEND_TEST]) : // the band says so too, until "Check again" asks the database (lookAgain in health/checks.js)
        sent.first && line.staffAt > Math.max(sent.first, tested) ? [`An email to staff did not go out at ${at(line.staffAt)}.`, SEND_TEST] : ['No failed visitor email of this incident is left.', NOTHING];
    if (line.at && went > line.at && !odd) return row(4, `${what}. ${rest}`, next, `${about}. An email went out after the newest error (${at(line.at)}).${left ? ' Emails that failed are not sent again by themselves.' : ''}`,
        left ? seen('no failed visitor email is left') : next === SEND_TEST ? seen('the test email goes out') : EMAIL_OUT, { readAt: went, shown: ['Emails go out again', what, true], unknown: ['Why emails failed before', ONLY_LINES] });
    if (old) return row(5, f.running ? 'The email is being checked now.' : 'The email is checked again in about a minute.', step('Wait a moment.'), `${about}. ${failedAfter(f.lines, mail) ? 'The newest one about the login to the mail server came after the last login that worked.' : 'The last answer of the mail check is too old.'}`,
        `The answer comes here by itself${f.running ? ' in less than a minute' : ''}.`, { unknown: ['Whether the mail server accepts the login', 'the check has not ended yet'] });
    if (mail.why) return row(null, `${about}. How the mail account stands could not be read.`, step('Press "Check again" on the Mail Account page.', MAIL_PAGE, { admin: true }), 'The state of the mail account decides what to do next.', EMAIL_OUT);
    // the mail server can also end the connection while it gets the email. After three such tries the next one would only be a circle
    const drops = [...(Array.isArray(f.tries) ? f.tries : []), ...f.tests.filter((t) => t.at > went)].filter((t) => t.dropped).sort((a, b) => b.at - a.at), stuck = drops[2] && drops[0];
    // the newest try of a person, when it was the last email that failed. Then that email is named, and not "emails"
    const last = [...tries.map((t) => ({ ...t, what: `the email of sign off ${t.id}` })), ...(test && !test.ok ? [{ id: null, at: test.at, what: 'the test email' }] : [])]
        .filter((t) => t.at >= line.at - SLACK_MS).sort((a, b) => b.at - a.at)[0] || (stuck && { ...stuck, what: stuck.id ? `the email of sign off ${stuck.id}` : 'the test email' });
    const since = sent.why || !line.at ? 'whether a visitor email has gone out since is not known' : 'no visitor email has gone out since', id = last?.id || failed.newest || null, worked = id || failed.why ? EMAIL_OUT : seen('the test email goes out');
    if ((stuck || line.half !== 'login') && (last || lost || fresh(line.at, now))) return row(6, `The mail server accepts the login of the kiosk, but ${last ? `${last.what} did` : sent.first ? 'the newest email did' : lost ? 'the newest visitor emails did' : failed.sure > 1 ? `${failed.sure} visitor emails did` : 'an email did'} not go out.`, thenSend(id),
        `${about}. ${login}. An email failed at ${at(line.at)}, and ${since}.`, worked, { readAt: Math.max(readAt, line.at),
        shown: ['The login works, but the email itself fails', `${login}. The newest failed email has ${line.code ? `the code ${line.code}` : 'no code'}`, Boolean(line.code) && !stuck], unknown: ['Why the email does not go out', ONLY_LINES] });
    return row(7, `The mail server accepts the login of the kiosk${lost ? ', but the newest visitor emails were not sent. Whether emails go out now' : '. Whether emails go out'} is not known.`, failed.why ? LOOK : failed.newest ? sendAgain(id, ' That shows whether emails go out.') : left ? lostNext(failed, until) : SEND_TEST,
        `${about}. ${login}. The newest error is from ${at(line.at)}, and ${since}.${left > failed.sure ? ` ${arrived(failed)}` : ''}`, worked, { readAt: Math.max(readAt, line.at), shown: ['The mail server accepts the login of the kiosk', login, true], unknown: ['Whether emails go out', 'a login does not show it'] });
}
// The errors stopped and the database answers. That is no save: a lock lets a small question through and stops every sign off. So a sign off, or the test sign off
// of the path check, has to be saved after the newest error and after the newest sign off without a save. Three of those in a row are a warning, and only a real one ends it
function savedRow({ now, open, saves }, newest) {
    const { trial, failedAt, n } = saves, at = (t) => stamp(t, now), after = (t) => t > Math.max(newest, failedAt) && t <= now, once = (why) => step(`${saves.shut ? 'When the kiosk is open, sign' : 'Sign'} off once on a tablet: a saved one ${why}.`);
    if (trial.state === 'down' && trial.at > newest - MINUTE && !(after(saves.savedAt) && saves.savedAt > trial.at)) return [`, but a test sign off could not be saved at ${at(trial.at)}`, open.save ? openIncident('failed test sign off', open.save) : toTeam()]; // it writes its own error line some seconds after its start
    if (after(saves.savedAt) || (after(trial.savedAt) && !saves.warns)) return [` again, and a ${after(saves.savedAt) ? '' : 'test '}sign off was saved at ${at(after(saves.savedAt) ? saves.savedAt : trial.savedAt)}`, NOTHING];
    if (trial.savedAt > newest && trial.savedAt <= now && n) return saves.warns && after(trial.savedAt) ? [` and a test sign off was saved at ${at(trial.savedAt)}, but the newest ${n} sign offs of visitors have no save on record`, once('ends this warning')] : [', but the newest sign off of a visitor has no save on record', AGAIN];
    if (['warn', 'skipped'].includes(trial.state) && !trial.savedAt && trial.at > newest) return [`, but the test sign off could not be tried at ${at(trial.at)}`, once('shows that it works again')];
    return [saves.why ? '. Whether a sign off was saved since its newest error could not be read' : ', but no sign off was saved since its newest error', AGAIN];
}
function databaseRow({ now, db, open, saves }, g) {
    const about = `${share(g)} about the database`, readAt = db.at, read = db.slow ? `it gave no answer within ${Math.round(db.ms / 1000)} seconds` : `it answered in ${db.ms} ms at ${stamp(db.at, now)}`;
    if (open.database || db.slow || db.ms >= LATENCY_FLOOR_MS) return row(8, `${about}, and ${open.database ? 'an open incident says that it is slow' : `it is slow: ${read}`}.`, open.database ? openIncident('slow database', open.database) : { ...HEALTH, text: `${HEALTH.text} If it stays slow, look on the Maintenance page for an incident about the database, which has its own steps. If there is none, ask IT.` },
        `A slow database can cause such errors, and ${amount(g)} about the database.`, open.database ? seen('that incident closes') : QUICK, { readAt, shown: ['The errors come from a slow database', open.database ? 'The incident of the slow database is open' : `The kiosk asked a question: ${read}`, false], unknown: ['Whether the slow database causes the errors', 'other faults look the same'] });
    if (db.why) return row(null, `${about}. Whether it answers now could not be read.`, HEALTH, 'The kiosk could not ask the database a question.', QUICK);
    const shown = ['The database answers', `The kiosk asked a question: ${read}`, true], newest = stamp(g.at, now), [what, next] = savedRow({ now, open, saves }, g.at);
    return fresh(g.at, now) ? row(10, 'The database answers, but its errors go on.', toTeam(), `${about}. It answered in ${db.ms} ms, so it is not slow. The newest error came at ${newest}, and a technician has to find out why.`, NO_CHECK, { readAt, shown, unknown: ['Why the errors of the database go on', ONLY_LINES] })
        : row(9, `The database answers${what}.`, next, `${about}. The newest is from ${newest}, and no new one came. The database answered in ${db.ms} ms at ${stamp(db.at, now)}.`, seen('a sign off is saved'), { readAt, shown, unknown: next.done ? ['Why the database had these errors', ONLY_LINES] : saves.why ? null : ['Whether sign offs are saved now', 'an answer of the database does not show it'] });
}
// A full drive can stop every other part, so it comes first. MySQL can keep its data on another drive than the kiosk, so its own error counts
function roomRow({ now, free }, g) {
    const low = free < NO_ROOM_BYTES, mysql = g && g.kinds.find((k) => /^ER_/.test(k.code)), when = g && stamp((mysql || g).at, now), left = free.why ? `${UNREAD.free} could not be read.` : `The drive of the kiosk has ${size(free)} free.`;
    const act = (text, found, worked, ...shown) => row(1, found, step(text, low ? button('disk', 'Open Hardware') : null, { steps: low ? 'disk' : 'drive' }), 'A full drive can stop the database, the photos and the emails, so this comes first.', worked, { shown: [...shown, true], unknown: low ? null : ['Which drive is full', 'the error lines do not name it'] });
    if (low) return act('Free some space on this drive with the steps below.', `The drive of the kiosk is full: ${size(free)} free.`, seen('the card "Disk space" in System Health shows more free space'), 'The drive of the kiosk is full', `${size(free)} free at ${stamp(now, now)}`);
    // no such error for 2 minutes does not show that the other drive has room again: nothing may have been written to it
    return g ? act(mysql || free.why || fresh(g.at, now) ? 'Find the drive of the server PC that is full, and free some space on it with the steps below. Ask IT if you do not know which drive that is.' : 'Look whether a drive of the server PC is still full, with the steps below.',
        `${mysql ? `The database said at ${when} that it has no space.` : `An error of ${when} says that a drive has no space.`} ${left}`, NO_CHECK, mysql ? 'The database had no space' : 'A drive had no space', `The error of ${when}`) : null;
}
const updateRow = (f, g, about = `${share(g)} about a missing table or column in the database`) => row(11, `${about}.`, toTeam(), 'An update of the database that was not finished can give such errors, and a technician has to check that.', NO_CHECK, { shown: ['An update of the database is not complete', about, false], unknown: ['Whether an update is the cause', 'other mistakes look the same'] });
const otherRow = (f, g) => row(12, `The kiosk does not know what ${g.count < g.total ? some(g) : g.total === 1 ? 'the newest error is' : `these ${g.total} errors are`} about.`, toTeam(), 'The kiosk does not know errors like these, so a technician has to read them.', NO_CHECK, { unknown: ['What went wrong', ONLY_LINES] });
const ROWS = [['room', roomRow], ['email', emailRow], ['database', databaseRow], ['update', updateRow], [null, otherRow]]; // in this order when they have the same number of lines
const UNREAD = { lines: 'When the newest errors came', free: 'How much is free on the drive of the kiosk', db: 'Whether the database answers in its usual time', open: 'Which other incidents are open',
    email: 'How the mail account stands', sent: 'Whether an email went out', failed: 'How many visitor emails did not go out', tries: 'Whether an email was sent again', saves: 'Whether the sign offs of visitors are saved' };
// f: { now, closed, lines: { total, from, to, kinds, email, failedLoginAt, why }, email, checking, sent, failed, tries, tests, test, db, saves, free, open }, times in ms
function answerFor(f) {
    const { now, lines, closed } = f, iso = (t) => (t ? new Date(t).toISOString() : null), at = (t) => stamp(t, now), timed = (kinds) => kinds.map((k) => ({ ...k, at: iso(k.at) })), facts = (list) => list.filter(Boolean).map(([what, fact, proven]) => ({ what, fact, ...(proven !== undefined && { proven }) }));
    const groups = ROWS.map(([part, rowOf]) => {
        const kinds = lines.kinds.filter((k) => k.part === part), { at: newest = null, line = null } = [...kinds].sort((a, b) => b.at - a.at)[0] || (part === 'email' && lines.email) || {};
        return { part, rowOf, kinds, count: kinds.reduce((n, k) => n + k.count, 0), total: lines.total, at: newest, line };
    });
    const answer = { closed, row: null, main: null, step: null, found: null, line: null, readAt: null, reason: null, works: null, others: [], shown: [], ruledOut: [], notKnown: [], checking: false,
        lines: { total: lines.total, from: iso(lines.from), to: iso(lines.to), kinds: timed(lines.kinds) } };
    const bySize = (a, b) => b.count - a.count, first = (r) => r.row === 1; // parts with the same number keep the order of ROWS
    if (closed || !lines.kinds.length) return { ...answer, main: groups.sort(bySize)[0].count ? groups[0].part : null };
    // a full drive has a row without a line, and emails that failed earlier in this incident still wait when the newest lines are about something else
    const rows = groups.filter((g) => g.count || g.part === 'room' || (g.part === 'email' && lines.email)).map((g) => ({ ...g, ...g.rowOf(f, g.count || g.part === 'email' ? g : null) }))
        .filter((r) => r.found && (r.count || !r.step.done)).sort((a, b) => first(b) - first(a) || bySize(a, b));
    const main = rows.find((r) => !r.step.done) || rows[0], rest = rows.filter((r) => r !== main), other = rest.find((r) => r.part === null), unread = Object.keys(UNREAD).filter((key) => f[key].why), most = lines.kinds.filter((k, i, all) => i < MOST || all.findIndex((one) => one.part === k.part) === i);
    const next = main.step.done && unread.length ? step('Press "Check again". Nothing to repair was found, but not everything could be read.') : main.step; // nothing to repair: only when everything was read
    const ruledOut = facts([!rows.some((r) => r.part === 'room') && !f.free.why && ['The drive of the kiosk is full', `${size(f.free)} free at ${at(now)}${f.open.disk ? '. An incident about this drive is open, but it is not full' : ''}`],
        !rows.some((r) => r.part === 'database') && !f.open.why && !f.open.database && f.db.ms < LATENCY_FLOOR_MS && ['The database is slow now', `It answered in ${f.db.ms} ms at ${at(f.db.at)}`],
        lines.email && works(f.email) && !needsCheck(lines, f.email, now) && !refusedAfter(lines, f.email) && ['The mail server refuses the login now', `The login to the mail server worked at ${at(f.email.at)}`]]);
    return { ...answer, row: main.row, main: main.part, step: next, found: main.found, line: next.button && next.button.kind === 'file' ? main.line : null, readAt: iso(main.readAt || now), reason: main.reason, works: main.works, checking: f.checking, lines: { ...answer.lines, kinds: timed(most.concat(rows.some((r) => r.part === 'email') && lines.earlier || [])), more: lines.kinds.length - most.length }, // earlier: of the emails that still wait
        others: rest.map((r) => ({ part: r.part, count: r.count, row: r.row, found: r.found, step: r.step.text.replace(BELOW, ''), admin: r.step.admin, button: r.step.button })), shown: facts([main, ...rest].map((r) => r.shown)), ruledOut,
        notKnown: [other && [`What ${other.count} of the errors ${other.count === 1 ? 'means' : 'mean'}`, NO_PART], main.unknown, ...unread.map((key) => [UNREAD[key], f[key].why])].filter(Boolean).map(([what, why]) => ({ what, why })) };
}
module.exports = { answerFor, needsCheck };
// <Jun Kai end>
