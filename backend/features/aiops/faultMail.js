// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Fault emails: when a real fault opens (the kiosk server down, a step of the visitor path check failing at Very high, or
// the database not answering), every active admin with an email address gets one email. A reminder follows after 30
// minutes when it is still open, and one more once its incident has stayed closed for 10 minutes. That last one
// says only what is recorded: a fix that ran and what the checks after it found, what an admin wrote, or that the alarm
// stayed quiet. The app cannot see what somebody does on the PC, so it never says that a fault fixed itself. Warnings such
// as a busy CPU never send an email, and neither do test incidents. The switch is "Fault emails" in the incident settings;
// it starts off.
//
// The newest email should fit what the app measures. "Fixed" is only written when the text can say what ended the fault and
// the newest check found it gone, else the subject says "Closed". A fault that is found again after a last email is mailed
// at once. One fault gets at most 3 emails an hour: a last email waits until a "Fault" email could still follow it. When a
// fault comes back within an hour of its last email, the next last email waits until it has stayed closed for an hour.
// Until then staff get one "Fault" email an hour, if any.
//
// An email that cannot go out (the mail account is not set up or the send fails) is tried again at the next check and
// marked "sent late". A last email that still waits after a day is dropped. A fault that is over before its first email
// could go out is never mailed; only an outage of the database still gets its last email then. What was sent and what
// waits is kept in data/fault-mail.json, so a restart does not send an email twice or forget one that waits.
// The admin addresses are kept in data/fault-mail-recipients.json, so the "database not answering" email can still go out
// while the database is down.
//
// MAINTENANCE_TEST_OUTBOX: only for tests on a test copy. When it names a file, these emails are written into that file
// (one JSON line each) instead of being sent. Leave it empty on the kiosk PC; the server prints a warning when it is set.
const fs = require('fs');
const paths = require('../../core/paths');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');
const fixes = require('./fixes');
const { fixRuns, quietEnd, closingOf, inOrder, detailOf } = require('./fixRuns');
const { latestStart } = require('./episodes');
const { unreachable } = require('./outage');
const { contact } = require('./settings');

const STATE_FILE = 'fault-mail.json';
const RECIPIENTS_FILE = 'fault-mail-recipients.json';
const MINUTE = 60 * 1000;
const REMIND_AFTER_MS = 30 * MINUTE;
const FIXED_AFTER_MS = 10 * MINUTE;
const HOUR = 60 * MINUTE;
const FOUND_GAP_MS = HOUR; // one "found" email per fault per hour, but at once after an email that said it was closed
const EMAILS_AN_HOUR = 3; // the most about one fault
const CAME_BACK_QUIET_MS = HOUR; // the quiet time before the last email of a fault that came back soon after one
const CHECK_WAIT_MS = HOUR; // a last email waits this long for a check that finds the fault gone, then it says "Closed"
const AWAY_MS = 15 * MINUTE; // no sweep for this long: the PC slept, or the database did not answer (checks run at least every 10 minutes)
const LATE_MS = 5 * MINUTE; // an email sent this long after it was due says "sent late"
const DROP_AFTER_MS = 24 * 60 * MINUTE; // a held email older than a day is dropped instead of sent
const MAX_EPISODES = 200;
const DATABASE = 'services:down:database'; // the fingerprint of an outage's incident (incidents.js)

const escapeHtml = (value) => String(value === undefined || value === null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const ms = (value) => (value === null || value === undefined || value === '' ? NaN : new Date(value).getTime());
const outbox = () => process.env.MAINTENANCE_TEST_OUTBOX || '';

// "9 Dec 2026, 3:05 pm" in Singapore time
function sgtTime(at) {
    const date = new Date(at);
    if (Number.isNaN(date.getTime())) return '';
    return date.toLocaleString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', hour12: true });
}

function minutesText(diffMs) {
    const minutes = Math.max(1, Math.round(diffMs / MINUTE));
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    const many = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (!hours) return many(minutes, 'minute');
    if (hours >= 48) return `${many(Math.floor(hours / 24), 'day')}${hours % 24 ? ` ${many(hours % 24, 'hour')}` : ''}`;
    return `${many(hours, 'hour')}${rest ? ` ${rest} min` : ''}`;
}

// the time between two times as the email prints them (whole minutes), or '' when the second is not after the first
function spanText(from, to) {
    const minutes = Math.floor(ms(to) / MINUTE) - Math.floor(ms(from) / MINUTE);
    if (!(minutes >= 0)) return '';
    return minutes === 0 ? 'less than a minute' : minutesText(minutes * MINUTE);
}

// the last emails about the database that wait in the state file: one, or two when an outage ended while one was going out
function cleanBacks(saved) {
    const areTimes = (list) => Array.isArray(list) && list.every((pause) => Array.isArray(pause) && pause.length === 2 && pause.every(Number.isFinite));
    return (Array.isArray(saved) ? saved : []).map((back) => ({ pauses: [], ...back }))
        .filter((back) => ['since', 'until', 'dueAt', 'first', 'times'].every((key) => Number.isFinite(back[key])) && areTimes(back.pauses));
}

// a record in the state file: an object. Anything else there is damaged and left out
const isRecord = (saved) => !!saved && typeof saved === 'object' && !Array.isArray(saved);
const cleanEpisodes = (saved) => Object.fromEntries(Object.entries(saved || {}).filter(([, rec]) => isRecord(rec)));
// the times in the state file, without the ones that are damaged
const cleanTimes = (saved) => Object.fromEntries(Object.entries(saved || {}).filter(([, at]) => Number.isFinite(at)));
const cleanSent = (saved) => Object.fromEntries(Object.entries(saved || {}).map(([fault, list]) => [fault, (Array.isArray(list) ? list : []).filter(Number.isFinite)]));

// a real fault: the kiosk server down, or a visitor path step failing at Very high. The database outage has its own
// emails (outageDown, outageBack), and its incident is written already resolved, so it never comes through here
function isFault(row) {
    if (!row || fixes.isTest(row)) return false;
    if (row.detector === 'services' && row.kind === 'down') return row.subject === 'kiosk';
    return row.detector === 'path' && row.severity === 'critical';
}

// the start of the incident's current episode (a reopen keeps the same incident), by the rule the playback and the
// impact count use too (episodes.latestStart), or the row's opening time when no event opened it. The value is kept
// in the state file as the episode's name, so latestStart hands it back exactly as the event gave it.
function episodeStart(row, events) {
    return latestStart(events) || row.opened_at;
}

// the events of one episode, from the one that opened it, in the order they were written. The event ids give the order,
// so a changed PC clock cannot move a fix out of its episode; when the opening is missing, the time decides
function episodeEvents(events, episodeAt) {
    const list = (events || []).filter(Boolean);
    const written = inOrder(list);
    const since = ms(episodeAt);
    for (let i = written.length - 1; i >= 0; i--) {
        if (['opened', 'reopened'].includes(written[i].type) && ms(written[i].at) === since) return written.slice(i);
    }
    return written.filter((event) => !(ms(event.at) < since));
}

// A run that started nothing itself: the kiosk server was running, or something else was starting it (joined). A shared
// start that failed is told as failed
const idle = (run) => run.nothing || (run.joined && run.started !== false);
const busy = (run) => `the kiosk server was already ${run.nothing ? 'running, so nothing was started' : 'being started, so this fix started nothing itself'}`;

// No email names a person, because a login name does not belong in a mailbox: it says "an admin", and only when the event
// names one. A run that started nothing is told as a request and not as a run
function runLine(run, at) {
    const fix = run.label ? `the fix "${run.label}"` : 'a fix (its name is not recorded)';
    const did = run.automatic ? `the app ${idle(run) ? 'was about to run' : 'ran'} ${fix} by itself` : run.by ? `an admin approved ${fix}` : `${fix} ${idle(run) ? 'was asked for' : 'ran'}`;
    const who = run.automatic || run.by ? '' : ` Who ${idle(run) ? 'asked for' : 'started'} it is not recorded.`;
    return `At ${at} ${did}${resultOf(run)}${who}`;
}

function resultOf(run) {
    const why = run.answered === false ? ': the kiosk server did not answer every time' : run.answered === true ? ': the kiosk server answered, but its wall page or the data for it did not load' : '';
    if (idle(run)) {
        const after = { passed: ' The checks right after that found it working.', failed: ` The checks right after that failed${why}.` };
        return `, but ${busy(run)}.${after[run.check] || ''}`;
    }
    if (run.check === 'passed') return `, and the checks right after it found the kiosk server working.`;
    if (run.check === 'failed') return `, but the checks right after it failed${why}.`;
    if (run.started === true) return `. The start went through, but no clear result of the checks after it is recorded, so it is not known whether the kiosk server stayed up.`;
    if (run.started === false) return `, but the start is recorded as failed${run.message ? `: ${run.message}` : ''}.`;
    return `, but no clear result of the start is recorded, so it is not known whether it helped.`;
}

// more than 2 runs: how many of them started something, before the last 2 are told
function countLine(runs) {
    const many = {};
    for (const run of runs) {
        const what = idle(run) ? busy(run) : run.started === true ? 'the start went through' : 'the start failed or its result is not recorded';
        many[what] = (many[what] || 0) + 1;
    }
    return `A fix was asked for ${runs.length} times. ${Object.entries(many).map(([what, n]) => `${n === 1 ? 'Once' : `${n} times`} ${what}.`).join(' ')} These are the last 2 times.`;
}

// the checks after this run found the kiosk server answering, but not its wall page
const wallFailed = (run) => !!run && run.answered === true;

// The incident closed because its alarm stayed quiet. Only when quietEnd (fixRuns.js) tells the last run as what ended the
// fault (byFix), the text does not say that the app cannot say it. That rule is shared with the Maintenance page.
function quietLines(row, closedAt, run, { gone, late, byFix }, mine, clock) {
    const looked = late ? 'After that the app did not look at this alarm for a while (for example closed hours, or the PC was off). When it looked again the alarm was off' : 'It stayed quiet after that';
    const quiet = gone >= 0
        ? `The alarm was last on at ${clock(row.last_seen_at)}. ${looked}, so the incident closed by itself`
        : 'The alarm stayed quiet, so the incident closed by itself';
    const unknown = `The app does not know whether somebody did something on the PC. ${wallFailed(run) ? 'The alarm only asks whether the kiosk server answers, so please look at the wall screen.' : 'Please check that the kiosk works.'}`;
    const cannot = 'The app cannot say what ended the fault.';
    const back = mine[0].type === 'reopened';
    // the answer or the check of a fix without its beginning. After a reopening it can belong to a run from before that
    const result = !back && !mine.some((event) => event.type === 'fix') && mine.find((event) => ['fix-done', 'fix-verified'].includes(event.type) && !detailOf(event).dryRun);
    if (!run) return `${quiet}. ${result ? `At ${clock(result.at)} the result of a fix was recorded, but its beginning is not, so who started it is not known.` : `No fix was run from this incident${back ? ' since it came back' : ''}.`} ${cannot} ${unknown}`;
    const span = spanText(run.at, closedAt);
    // a run that started nothing itself leaves no fix to name
    const story = `${quiet}${span ? `, ${span} after ${run.nothing ? 'it was found running' : idle(run) ? 'the fix was asked for' : 'the fix ran'}` : ''}.`;
    return byFix ? story : `${story} ${idle(run) ? cannot : 'The app cannot say that the fix ended the fault.'} ${unknown}`;
}

// How an incident ended, as far as this episode's events and its row record it: the runs of a fix, then what closed the
// incident, with a false alarm mark before or after that by its time. conf: the incident settings.
// fixed: the text says what ended the fault (an admin marked it as fixed, or quietEnd names the fix), so the subject may
// say "Fixed". Without that the page says "Closed" too. measured: the closing says that the fault is gone, so the email
// waits for a check that shows it.
function endingOf(row, events, episodeAt, conf = {}) {
    const mine = episodeEvents(events, episodeAt);
    const day = `${sgtTime(episodeAt).split(',')[0]}, `;
    // "9:05 am", with the date when it is another day than the start of the episode
    const clock = (at) => { const text = sgtTime(at); return text.startsWith(day) ? text.slice(day.length) : text; };
    const joined = mine.filter((event) => detailOf(event).joined === true).map((event) => event.id);
    const runs = fixRuns(mine).map((run) => ({ ...run, joined: run.ids.some((id) => joined.includes(id)) }));
    const lines = runs.slice(-2).map((run) => runLine(run, clock(run.at)));
    if (runs.length > 2) lines.unshift(countLine(runs));

    // The event is written after the row, so it can be missing while the row already says that the incident closed. The page
    // goes by closingOf too: without the event only the row's own mark can say why it closed
    const closedAt = row.resolved_at;
    const { reason } = closingOf(row, { resolved: mine.filter((event) => event.type === 'resolved').pop() }, conf);
    const by = row.resolved_by === 'auto' ? null : row.resolved_by;
    const falseAlarm = row.verdict === 'false-alarm';
    const closedAsFalse = reason === 'false-alarm';
    let fixed = !falseAlarm;
    let measured = fixed;
    if (closedAsFalse) {
        fixed = measured = false;
        lines.push(`At ${clock(closedAt)} an admin marked it as a false alarm, so the incident closed.${falseAlarm ? '' : ' That mark was changed later.'}`);
    } else if (reason === 'detector-off') {
        fixed = measured = false;
        lines.push('Its check was switched off in Detection settings, so the incident was closed. The app does not know whether the fault is gone. Please check that the kiosk works.');
    } else if (by) {
        fixed = fixed && reason === 'person';
        lines.push(`At ${clock(closedAt)} an admin ${reason === 'person' ? 'marked it as fixed' : 'closed the incident'}.${row.resolve_note ? ` Their note: "${row.resolve_note}"` : ''}`);
    } else {
        const last = runs[runs.length - 1] || null;
        const end = quietEnd(row, closedAt, last, conf || {});
        end.byFix = end.byFix && reason === 'quiet' && !idle(last);
        fixed = !falseAlarm && end.byFix;
        measured = !falseAlarm && !wallFailed(last);
        lines.push(reason === 'quiet' ? quietLines(row, closedAt, last, end, mine, clock)
            : `The incident closed at ${clock(closedAt)}. Why it closed is not recorded. The app cannot say what ended the fault. Please check that the kiosk works.`);
    }
    if (falseAlarm && !closedAsFalse) {
        const line = `At ${clock(row.verdict_at)} an admin marked it as a false alarm.`;
        lines.splice(ms(row.verdict_at) < ms(closedAt) ? lines.length - 1 : lines.length, 0, line);
    }
    return { fixed, measured, lines };
}

// who fixed it and how, as one text
const howFixed = (row, events, episodeAt, conf) => endingOf(row, events, episodeAt, conf).lines.join(' ');

// Who to call, for an email about a fault that is there now. '' when nobody is named in Detection settings
function whoLine(conf) {
    const who = contact(conf || {});
    return who ? `IT support: ${[who.name, who.reach].filter(Boolean).join(', ')}` : '';
}

function frame(heading, lines, link) {
    const body = lines.map((line) => `<p style="margin:0 0 10px">${escapeHtml(line)}</p>`).join('');
    const button = link ? `<p style="margin:16px 0 0"><a href="${escapeHtml(link)}" style="color:#1d4ed8">Open the Maintenance page</a></p>` : '';
    return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#0f172a;line-height:1.55">
        <h2 style="margin:0 0 14px;font-size:20px;color:#0f172a">${escapeHtml(heading)}</h2>${body}${button}
        <p style="margin:22px 0 0;font-size:12px;color:#64748b">RP Xperience Centre Sign-Off · Republic Polytechnic. Sent to every admin by the kiosk's fault emails (switch them off on the Maintenance page, under Detection settings). Replies are not read.</p>
    </div>`;
}

function createFaultMail(overrides = {}) {
    const d = {
        store: null,
        settings: () => ({}),
        now: () => new Date(),
        stateFile: () => paths.dataFile(STATE_FILE),
        recipientsFile: () => paths.dataFile(RECIPIENTS_FILE),
        // every active admin that has an email address (all roles)
        recipients: () => new Promise((resolve, reject) => {
            require('../../core/db').all("SELECT email FROM admin_users WHERE is_active = 1 AND is_deleted = 0 AND email IS NOT NULL AND email <> ''", [],
                (error, rows) => (error ? reject(error) : resolve((rows || []).map((row) => row.email))));
        }),
        ready: () => require('../email/service').emailReady(),
        send: (mail) => require('../email/service').sendAdminMail(mail),
        linkBase: () => '',
        // what the app measured last, only read from memory: the health rounds and the visitor path check of this server
        health: () => require('./healthRecorder'),
        pathRuns: () => require('../maintenance/runner').pathInput(),
        ...overrides
    };
    let state = null;
    let running = null;
    let sweptAt = null;
    let awakeSince = null;
    const on = () => (d.settings() || {}).faultEmails === true;
    // an email from "later" than now is from before the PC clock was set back, so it holds nothing
    const inTheHour = (sentMs, atMs) => atMs >= sentMs && atMs - sentMs < HOUR;
    // The emails about one fault are counted by its fingerprint. lastFound: its last "Fault" email. ended: its last email,
    // until the next "Fault" one. sentAt: every email of the last hour
    const inHour = (fault, atMs) => (state.sentAt[fault] || []).filter((sentMs) => inTheHour(sentMs, atMs)).length;
    function count(fault, at, ends) {
        state.sentAt[fault] = [...(state.sentAt[fault] || []).filter((sentMs) => inTheHour(sentMs, at)), at];
        if (ends) state.ended[fault] = at;
    }
    function countFound(fault) {
        const at = d.now().getTime();
        count(fault, at, false);
        state.lastFound[fault] = at;
        delete state.ended[fault];
    }
    // a "Fault" email goes out once an hour, and at once when the newest email about the fault said that it was closed
    const foundMayGo = (fault, atMs) => !!state.ended[fault] || !inTheHour(state.lastFound[fault] || 0, atMs);
    // the fault began less than an hour after the email that said it was closed
    const cameBackSoon = (fault, beganMs) => !!state.ended[fault] && beganMs - state.ended[fault] < HOUR;
    // a last email leaves one place free in the hour, so the "Fault" email that may have to follow it never waits
    const lastMayGo = (fault, atMs) => inHour(fault, atMs) <= EMAILS_AN_HOUR - 2;
    // since when that place is free
    const freeSince = (fault, atMs) => { const list = state.sentAt[fault] || []; return Math.min(atMs, (list[list.length - 2] || 0) + HOUR); };

    // The newest check of what the fault is about, as { ok, warn, at }, or null when there is none, when it is too old to speak
    // for now (two rounds and a minute) or when it did not look at this step
    function newestCheck(row) {
        let found = null;
        let at = NaN;
        let maxAgeMs = 0;
        if (row.detector === 'path') {
            const { runs = [], intervalSeconds } = d.pathRuns() || {};
            const run = runs[runs.length - 1];
            const step = run ? run.steps.find((one) => one.key === row.subject) : null;
            if (step) { found = step.state; at = ms(run.at); maxAgeMs = 2 * intervalSeconds * 1000 + MINUTE; }
        } else {
            const result = d.health().latest('kiosk');
            if (result) { found = result.status; at = ms(result.at); maxAgeMs = d.health().maxAgeMs('kiosk'); }
        }
        const age = d.now().getTime() - at;
        return ['ok', 'warn', 'down'].includes(found) && age >= 0 && age <= maxAgeMs ? { ok: found === 'ok', warn: found === 'warn', at } : null;
    }
    function checkText(row, check) {
        const path = row.detector === 'path';
        if (!check) return `The app has no recent ${path ? 'visitor path check of this step' : 'check of the kiosk server'}, so it cannot say whether the fault is gone.`;
        const when = `The newest ${path ? 'visitor path check' : 'check of the kiosk server'}, at ${sgtTime(check.at)},`;
        if (check.ok) return `${when} ${path ? 'found this step working' : 'got an answer'}.`;
        return `${when} ${!path ? 'got no answer' : check.warn ? 'gave a warning for this step' : 'did not find this step working'}, so the app cannot say that the fault is gone.`;
    }

    function load() {
        if (state) return state;
        const saved = readJson(d.stateFile(), null);
        // no file or an unreadable one: the faults open now are only recorded, never mailed (no burst of old faults)
        state = saved && typeof saved === 'object' && saved.version === 1
            ? { version: 1, primed: saved.primed === true, episodes: cleanEpisodes(saved.episodes), lastFound: cleanTimes(saved.lastFound), ended: cleanTimes(saved.ended), sentAt: cleanSent(saved.sentAt), outage: isRecord(saved.outage) ? saved.outage : null, backs: cleanBacks(saved.backs) }
            : { version: 1, primed: false, episodes: {}, lastFound: {}, ended: {}, sentAt: {}, outage: null, backs: [] };
        return state;
    }

    function save() {
        const ids = Object.keys(state.episodes);
        if (ids.length > MAX_EPISODES) ids.slice(0, ids.length - MAX_EPISODES).forEach((id) => delete state.episodes[id]);
        try { writeJsonAtomic(d.stateFile(), state); } catch (error) { console.warn(`[fault emails] could not save ${STATE_FILE}: ${error.message}`); }
    }

    // the addresses from the database, kept in a file for the time the database is down. mustAnswer: null instead of the
    // file while the database does not answer
    async function addresses(mustAnswer = false) {
        try {
            const list = [...new Set((await d.recipients()).map((email) => String(email).trim()).filter((email) => /^[^\s@]+@[^\s@]+$/.test(email)))];
            try { writeJsonAtomic(d.recipientsFile(), { savedAt: d.now().toISOString(), emails: list }); } catch { /* the next check tries again */ }
            return list;
        } catch (error) {
            if (mustAnswer && (!error.sqlState || unreachable(error))) return null; // only an error MySQL sent is an answer
            const saved = readJson(d.recipientsFile(), null);
            return saved && Array.isArray(saved.emails) ? saved.emails : [];
        }
    }

    // a fault's email opens that incident on the Maintenance page (the same link as Copy link there)
    const linkTo = (id) => {
        const base = String(d.linkBase() || '').replace(/\/+$/, '');
        if (!base) return '';
        return id ? `${base}/admin#incident=${encodeURIComponent(id)}` : `${base}/admin#maintenance`;
    };

    // one email per admin; true when it reached every one of them (or the test outbox)
    // returns how many admins were emailed (0 = not sent, so it is tried again at the next check)
    let warnedNobody = false;
    async function deliver(kind, subject, lines, list, id) {
        if (!list.length) {
            if (!warnedNobody) console.warn('[fault emails] a fault is waiting, but no active admin has an email address (Admin Users page)');
            warnedNobody = true;
            return 0;
        }
        warnedNobody = false;
        const link = () => linkTo(id);
        const text = `${lines.join('\n\n')}${link() ? `\n\nOpen the Maintenance page: ${link()}` : ''}\n\nRP Xperience Centre Sign-Off`;
        const html = frame(subject, lines, link());
        const file = outbox();
        if (file) {
            try {
                for (const to of list) fs.appendFileSync(file, `${JSON.stringify({ kind: `fault-${kind}`, to, subject, text, at: d.now().toISOString() })}\n`);
                return list.length;
            } catch (error) {
                console.warn(`[fault emails] could not write the test outbox: ${error.message}`);
                return 0; // never falls through to a real send while the outbox is set
            }
        }
        if (!(await d.ready())) return 0;
        // counts as sent when at least one admin got it, so one bad address does not resend it to the rest every minute
        let sent = 0;
        for (const to of list) {
            const result = await d.send({ to, subject, text, html }).catch(() => null);
            if (result && result.success) sent++;
        }
        if (sent && sent < list.length) console.warn(`[fault emails] ${list.length - sent} of ${list.length} admins could not be emailed`);
        return sent;
    }

    // after sending: an 'email' event on the incident (no addresses), so the timeline shows it
    async function note(id, kind, count, late) {
        try { await d.store.addEvent(id, 'email', { kind, count, late: !!late }, d.now()); } catch { /* the email went out; the note is extra */ }
    }

    const lateWord = (dueMs, nowMs) => (nowMs - dueMs >= LATE_MS ? ' (sent late)' : '');

    // the "Fault" email of this incident went out and its last email did not
    const waits = (rec) => !!rec.found && rec.found !== 'skipped' && !rec.fixed;
    const comings = (rec, events) => (rec.before || 0) + events.filter((event) => event.type === 'reopened' && ms(event.at) > ms(rec.first || rec.found)).length;
    // The emails follow the fault, not the incident. A fault that comes back after the cooldown opens a new incident, and
    // when an earlier one still waits for its last email, the new one takes over, so one last email speaks for both
    async function earlierOf(id, rec) {
        const hit = Object.entries(state.episodes).find(([other, old]) => other !== id && old.fingerprint === rec.fingerprint && waits(old));
        return hit ? { id: hit[0], old: hit[1], before: comings(hit[1], await d.store.events(hit[0])) + 1 } : null;
    }
    function takeOver(rec, { id, old, before }) {
        Object.assign(rec, { found: old.found, first: old.first || old.found, before, again: old.again });
        delete state.episodes[id];
    }

    async function sweepOnce() {
        load();
        const nowMs = d.now().getTime();
        // after a start, a sleep or a changed clock the newest check can be from before it, and the next one is minutes away
        if (sweptAt === null || nowMs < sweptAt || nowMs - sweptAt > AWAY_MS) awakeSince = nowMs;
        sweptAt = nowMs;
        if (!on()) {
            // Switched off: nothing goes out, and switching on again starts by recording what is open. What staff were told
            // is kept, so a fault whose "Fault" email went out still gets its last email when the emails are on again
            const kept = Object.entries(state.episodes).filter(([, rec]) => waits(rec));
            if (state.primed || kept.length < Object.keys(state.episodes).length) {
                state.primed = false;
                state.episodes = Object.fromEntries(kept);
                save();
            }
            return { sent: 0 };
        }
        // it can wait for a day, so a failure here never holds the other fault emails
        await sendBack().catch((error) => console.warn(`[fault emails] ${error.message}`));
        const store = d.store;
        const openRows = await store.listOpen();
        if (state.outage && !state.outage.answered) { state.outage.answered = true; save(); } // the next outage is another one
        const open = openRows.filter(isFault);
        let list = null;
        const who = async () => { if (!list) list = await addresses(); return list; };
        let sent = 0;
        let changed = false;
        if (!state.primed) await who(); // the address file is written before the first outage can need it
        const looking = (d.settings() || {}).enabled !== false;

        for (const row of open) {
            const id = String(row.id);
            const events = await store.events(row.id);
            const at = episodeStart(row, events);
            let rec = state.episodes[id];
            if (rec && rec.episodeAt !== at) {
                // opened again: a new fault once its last email went out (or it was never mailed), the same one before that
                if (!waits(rec)) rec = null;
                else { rec.episodeAt = at; rec.back = true; changed = true; }
            }
            if (!rec) {
                rec = { episodeAt: at, fingerprint: row.fingerprint, found: state.primed ? null : 'skipped', reminder: null, fixed: null };
                state.episodes[id] = rec;
                changed = true;
            }
            const fault = row.fingerprint;
            // open when the emails were switched on: only recorded, unless the newest email about it said that it was closed
            if (rec.found === 'skipped') {
                if (!state.ended[fault]) continue;
                rec.found = null;
            }
            // with the detection off nobody looks whether it is still there, and a check that found it working means that
            // its incident is about to close
            const check = newestCheck(row);
            if (!looking || (check && check.ok)) continue;
            // rec.back: it came back, and no email has said so yet. Within the hour that waits, it is not dropped
            if ((!rec.found || rec.back) && foundMayGo(fault, nowMs)) {
                const ended = state.ended[fault];
                const again = cameBackSoon(fault, ms(at));
                const earlier = rec.found ? null : await earlierOf(id, rec);
                const times = rec.found ? comings(rec, events) : earlier ? earlier.before : 0;
                const due = Math.max(ms(at) || nowMs, ended || (state.lastFound[fault] || 0) + FOUND_GAP_MS);
                const late = lateWord(due, nowMs);
                const lines = [
                    `${row.title}.`,
                    row.explanation || '',
                    `Found at ${sgtTime(at)} (Singapore time). Severity: ${row.severity === 'critical' ? 'Very high' : 'High'}.`,
                    again ? `The email of ${sgtTime(ended)} said that the incident of this fault was closed. The fault is open again. You will get the next email about its end once it has stayed closed for an hour.` : '',
                    times ? `It closed and came back ${times === 1 ? 'once' : `${times} times`} since the first email about it.` : '',
                    'Someone needs to look at it. Open the Maintenance page to see the details and the fix it offers, if any.',
                    whoLine(d.settings())
                ].filter(Boolean);
                const admins = await deliver('found', `Fault: ${row.title}${late}`, lines, await who(), row.id);
                if (admins) {
                    if (earlier) takeOver(rec, earlier);
                    const first = rec.first || rec.found || new Date(nowMs).toISOString();
                    Object.assign(rec, { found: new Date(nowMs).toISOString(), first, reminder: null, back: false, again: again || !!rec.again });
                    countFound(fault);
                    save(); // at once, so a stop or an error after this never sends it again
                    await note(row.id, 'found', admins, late);
                    sent++;
                }
                continue;
            }
            const openSince = Math.max(ms(rec.found), ms(at)); // not a number, so no reminder, before the "Fault" email
            if (!rec.reminder && !row.acknowledged_at && nowMs - openSince >= REMIND_AFTER_MS && inHour(fault, nowMs) < EMAILS_AN_HOUR) {
                const lines = [
                    `${row.title}.`,
                    `This fault is still open ${minutesText(nowMs - ms(at))} after it was found.`,
                    row.explanation || '',
                    'Someone needs to look at it. Open the Maintenance page to see the details and the fix it offers, if any.',
                    whoLine(d.settings())
                ].filter(Boolean);
                const admins = await deliver('reminder', `Still open: ${row.title}`, lines, await who(), row.id);
                if (admins) {
                    rec.reminder = new Date(nowMs).toISOString();
                    rec.back = false;
                    count(fault, d.now().getTime(), false);
                    save();
                    await note(row.id, 'reminder', admins, false);
                    sent++;
                }
            }
        }

        const openIds = new Set(open.map((row) => String(row.id)));
        const over = () => Object.entries(state.episodes).filter(([id]) => !openIds.has(id));
        // closed before its own email went out: nothing to tell, unless an earlier incident of the fault waits for its last one
        for (const [id, rec] of over().filter(([, one]) => !one.fixed && !waits(one))) {
            const row = await store.get(id);
            const earlier = row && row.status === 'resolved' ? await earlierOf(id, rec) : null;
            if (earlier) takeOver(rec, earlier);
            else delete state.episodes[id];
            changed = true;
        }
        // the last email: a mailed fault that has stayed closed for 10 minutes, or for an hour when it came back soon
        for (const [id, rec] of over().filter(([, one]) => waits(one))) {
            const row = await store.get(id);
            if (!row) { delete state.episodes[id]; changed = true; continue; }
            const fault = row.fingerprint;
            const quietUntil = ms(row.resolved_at) + (rec.again ? CAME_BACK_QUIET_MS : FIXED_AFTER_MS);
            // closed a moment ago, or still open but no longer a fault (its severity went down): wait
            if (!(nowMs >= quietUntil) || !lastMayGo(fault, nowMs)) continue;
            const due = Math.max(quietUntil, freeSince(fault, nowMs));
            if (nowMs - due > DROP_AFTER_MS) { rec.fixed = 'dropped'; changed = true; continue; }
            const events = await store.events(row.id);
            const late = lateWord(due, nowMs);
            // the last episode: the incident can have come back and closed again since the check that saw it open
            const at = episodeStart(row, events);
            const ending = endingOf(row, events, at, d.settings());
            const back = comings(rec, events);
            const span = spanText(at, row.resolved_at);
            // with a short cooldown the same fault opens as a new incident instead of coming back on this one, and it
            // can be a warning now (questions that load but are empty)
            const again = openRows.find((other) => other.fingerprint === fault);
            const newer = again && state.episodes[again.id];
            // The new incident is a fault that no email named yet: it takes over, as if the old one had come back. So its
            // closing sends the one last email, and while it lasts it gets the emails of a fault that came back
            if (newer && (!newer.found || newer.found === 'skipped')) {
                takeOver(newer, { id, old: rec, before: back + 1 });
                newer.back = true;
                changed = true;
                continue;
            }
            const check = newestCheck(row);
            const gone = !!check && check.ok;
            // the newest check still finds the fault, or there is none: it waits, and after an hour of checks it goes out as "Closed"
            if (ending.measured && !again && !gone && nowMs - Math.max(due, awakeSince) < CHECK_WAIT_MS) continue;
            const lines = [
                `${row.title}: the incident is closed.`,
                back ? `It closed and came back ${back === 1 ? 'once' : `${back} times`} after the first email. This email is about the last time.` : '',
                `It ${back ? 'came back' : 'was found'} at ${sgtTime(at)} and the incident closed at ${sgtTime(row.resolved_at)} (Singapore time)${span ? `, ${span} later` : ''}. ${!again ? checkText(row, check) : isFault(again) ? `The same fault is open again now, as incident ${again.id}.` : `The same check found something again: incident ${again.id} is open now, as a warning. There is no email about a warning.`}`,
                ...ending.lines
            ].filter(Boolean);
            const admins = await deliver('fixed', `${ending.fixed && !again && gone ? 'Fixed' : 'Closed'}: ${row.title}${late}`, lines, await who(), row.id);
            if (admins) {
                rec.fixed = new Date(nowMs).toISOString();
                count(fault, d.now().getTime(), true);
                save();
                await note(row.id, 'fixed', admins, late);
                sent++;
            }
        }
        if (!state.primed) { state.primed = true; changed = true; }
        if (changed) save();
        return { sent };
    }

    // runs in the background after each check; a second call while one runs waits for it
    function sweep() {
        if (!running) running = sweepOnce().finally(() => { running = null; });
        return running;
    }

    // The emails about the database go out one at a time, so a slow mail server never sends one twice, or an older
    // "answering again" after a newer "not answering"
    let busy = null; // what it is about
    async function deliverDatabase(about, kind, subject, lines, list) {
        busy = about;
        try { return await deliver(kind, subject, lines, list); } finally { busy = null; }
    }

    // The database does not answer for long enough to count (outage.js). engine.js calls this at every failed check, so an
    // outage that starts within an hour of the last "Fault" email is mailed when the hour is over, if it still lasts then.
    // After an email that said the database answers again it is mailed at once. The addresses come from the saved list.
    // When the checks pause during an outage (the PC slept, the admin server was off), outage.js counts the time after the
    // pause as a new one. While the database has not answered since (answered), it is still the same outage.
    async function outageDown(outage) {
        if (!on() || !outage || !outage.since || busy) return;
        load();
        const nowMs = d.now().getTime();
        if (!state.outage || state.outage.answered || state.outage.back) {
            state.outage = { since: outage.since, down: false, back: false, again: false };
            save();
        }
        const { since } = state.outage;
        // told already, unless a check failed after a newer email (about an earlier outage) said that the database answers
        const told = state.outage.down && !(outage.lastFailedAt > state.ended[DATABASE]);
        if (told || !foundMayGo(DATABASE, nowMs)) return;
        const again = cameBackSoon(DATABASE, since);
        const lines = [
            'The database is not answering.',
            `The admin server has not reached the MySQL database since ${sgtTime(since)} (Singapore time). While it is down, sign offs, the admin page and the checks cannot save anything.`,
            again ? `The email of ${sgtTime(state.ended[DATABASE])} said that the database was answering again. It has stopped again.` : '',
            `Check that MySQL is running on the kiosk PC. You will get another email once it has answered again for about ${again ? 'an hour' : '10 minutes'}.`,
            whoLine(d.settings())
        ].filter(Boolean);
        const list = (readJson(d.recipientsFile(), null) || {}).emails || [];
        const ok = !!await deliverDatabase(outage, 'database-down', 'Fault: Database not answering', lines, Array.isArray(list) ? list : []);
        Object.assign(state.outage, { down: ok, again });
        if (ok) countFound(DATABASE);
        save();
    }

    const quietOf = (back) => (Number.isFinite(back.quietMs) ? back.quietMs : FIXED_AFTER_MS);

    // The database answered again (engine.js asks for this only after a query got an answer). As for the other faults, the
    // last email waits 10 minutes (an hour when it came back soon), so nobody reads "answering again" while it goes down
    // again. While it waits, every other outage joins it, so there is one last email for all of them. An outage whose first
    // email could not go out still gets its last one. With the emails switched off, only one that staff know about does.
    function outageBack(record) {
        if (!record || !record.since) return;
        load();
        if (state.outage) state.outage.answered = true;
        const known = state.outage && state.outage.since === record.since ? state.outage : null;
        if ((known && known.back) || state.backs.some((back) => back.since === record.since)) return;
        const mailed = !!known && known.down;
        const waiting = state.backs[state.backs.length - 1];
        const joins = !!waiting && waiting !== busy;
        const quietMs = Math.max(known && known.again ? CAME_BACK_QUIET_MS : FIXED_AFTER_MS, joins ? quietOf(waiting) : 0);
        const heardAt = d.now().getTime();
        const newest = { since: record.since, until: record.until, endKnown: record.endKnown !== false, dueAt: heardAt + quietMs, quietMs, heardAt, pauses: [] };
        // The parts of an outage with a pause of the checks come together, at the first answer after the last of them. So a
        // part that began after the end of the one before it, and before that one was handed in (heardAt), goes on with the
        // same outage: no check found the database answering in between. The end of a part before a pause is never known. With a
        // known end a check that was only held (outage.js, answered) saw the database answer, so the next one is another outage
        if (joins && !waiting.endKnown && record.since > waiting.until && record.since < waiting.heardAt) Object.assign(waiting, newest, { since: waiting.since, pauses: [...waiting.pauses, [waiting.until, record.since]] });
        else if (joins) Object.assign(waiting, newest, { times: waiting.times + 1 });
        else if (mailed || on()) state.backs.push({ ...newest, first: record.since, times: 1 });
        save();
    }

    // the last email that is due (the sweep calls this), one at each check, so the database was asked right before it
    async function sendBack() {
        const nowMs = d.now().getTime();
        // the PC clock was set back: the quiet time starts again
        for (const back of state.backs) Object.assign(back, { dueAt: Math.min(back.dueAt, nowMs + quietOf(back)), heardAt: Math.min(back.heardAt, nowMs) });
        const due = () => (busy || !lastMayGo(DATABASE, nowMs) ? null : state.backs.find((back) => back.dueAt <= nowMs));
        if (!due()) return;
        // the address list is read from the database, so this query shows whether it really answers now
        const list = await addresses(true);
        const back = due(); // read again, because an outage can join it while the database answers
        if (!list || !back) return;
        const down = back.times > 1 ? `it was down ${back.times} times since ${sgtTime(back.first)}` : `it was down from ${sgtTime(back.since)}`;
        const dueMs = Math.max(back.dueAt, freeSince(DATABASE, nowMs));
        const dropped = nowMs - dueMs > DROP_AFTER_MS;
        if (!dropped && !await deliverDatabase(back, 'database-back', `Database answering again (${down})${lateWord(dueMs, nowMs)}`, backLines(back), list)) return;
        if (!dropped) count(DATABASE, d.now().getTime(), true);
        state.backs = state.backs.filter((other) => other !== back);
        if (state.outage && state.outage.since === back.since) state.outage.back = true;
        save();
    }

    function backLines(back) {
        const from = sgtTime(back.since);
        const { pauses } = back;
        const [[pausedAt, wentOnAt] = []] = pauses;
        const paused = pauses.length > 1
            ? `The checks paused ${pauses.length} times after that (for example the PC slept or the admin server was off), and each time they went on it still did not answer.`
            : `Between ${sgtTime(pausedAt)} and ${sgtTime(wentOnAt)} the checks paused (for example the PC slept or the admin server was off), and after that it still did not answer.`;
        // not known when the PC slept or the server was off: until is then the last failed check on record. The failed checks
        // of the first 5 minutes after a pause are not on record when the database answers or the checks pause again in them
        const when = !(back.until >= back.since)
            ? `The first check that failed was at ${from} (Singapore time). The PC's clock went back after that, so how long it was not answering is not known.`
            : pauses.length
                ? `The first check that failed was at ${from} (Singapore time). ${paused} ${back.endKnown ? `It answered again at ${sgtTime(back.until)}.` : `The last failed check on record was at ${sgtTime(back.until)}. When it came back after that is not known.`}`
            : !back.endKnown
                ? `The first check that failed was at ${from} and the last one on record at ${sgtTime(back.until)} (Singapore time). When it came back after that is not known.`
                : `It was not answering from ${from} to ${sgtTime(back.until)} (Singapore time), ${spanText(back.since, back.until)}.`;
        return [
            'The database is answering again.',
            `${when}${back.times > 1 ? ` The checks counted ${back.times} outages since ${sgtTime(back.first)}, and this was the last one.` : ''}`,
            'The app has no fix that starts the database, so it cannot say what brought it back. It does not know whether somebody did something on the PC. Please check that the kiosk works.'
        ];
    }

    return { sweep, outageDown, outageBack };
}

module.exports = { createFaultMail, isFault, howFixed, endingOf, episodeStart, STATE_FILE, RECIPIENTS_FILE, REMIND_AFTER_MS, FIXED_AFTER_MS, FOUND_GAP_MS };
// <Jun Kai end>
