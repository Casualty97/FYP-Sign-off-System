// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Fault emails: when a real fault opens (the kiosk server down, a step of the visitor path check failing at Very high, or
// the database not answering), every active admin with an email address gets one email. A reminder follows after 30
// minutes when nobody has acknowledged it, and one more once its incident has stayed closed for 10 minutes. That last one
// says only what is recorded: a fix that ran and what the checks after it found, what an admin wrote, or that the alarm
// stayed quiet. The app cannot see what somebody does on the PC, so it never says that a fault fixed itself. Warnings such
// as a busy CPU never send an email, and neither do test incidents. The switch is "Fault emails" in the incident settings;
// it starts off.
//
// An email that cannot go out (the mail account is not set up or the send fails) waits and is tried again at the next
// check, marked "sent late"; one about a fault or an outage that is over is dropped after a day. What was sent and what
// waits is kept in data/fault-mail.json, so a restart never sends the same email twice and never forgets one.
// The admin addresses are kept in data/fault-mail-recipients.json, so the "database not answering" email can still go out
// while the database is down.
//
// MAINTENANCE_TEST_OUTBOX: only for tests on a test copy. When it names a file, these emails are written into that file
// (one JSON line each) instead of being sent. Leave it empty on the kiosk PC; the server prints a warning when it is set.
const fs = require('fs');
const paths = require('../../core/paths');
const { readJson, writeJsonAtomic } = require('../../core/jsonFile');
const fixes = require('./fixes');
const { latestStart } = require('./episodes');
const { unreachable } = require('./outage');

const STATE_FILE = 'fault-mail.json';
const RECIPIENTS_FILE = 'fault-mail-recipients.json';
const MINUTE = 60 * 1000;
const REMIND_AFTER_MS = 30 * MINUTE;
const FIXED_AFTER_MS = 10 * MINUTE;
const FOUND_GAP_MS = 60 * MINUTE; // one "found" email per fault per hour: a fault that comes back sooner waits
const LATE_MS = 5 * MINUTE; // an email sent this long after it was due says "sent late"
const DROP_AFTER_MS = 24 * 60 * MINUTE; // a held email older than a day is dropped instead of sent
const MAX_EPISODES = 200;
const MAX_BACKS = 5; // the outages whose "answering again" email waits (outage.js keeps as many)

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
    if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'}`;
    const hours = Math.floor(minutes / 60);
    const rest = minutes % 60;
    return `${hours} hour${hours === 1 ? '' : 's'}${rest ? ` ${rest} min` : ''}`;
}

// the time between two times as the email prints them (whole minutes), or '' when the second is not after the first
function spanText(from, to) {
    const minutes = Math.floor(ms(to) / MINUTE) - Math.floor(ms(from) / MINUTE);
    if (!(minutes >= 0)) return '';
    return minutes === 0 ? 'less than a minute' : minutesText(minutes * MINUTE);
}

// the outages in the state file whose "answering again" email has not gone out yet, oldest first
function cleanBacks(saved) {
    const time = (value) => typeof value === 'number' && Number.isFinite(value);
    return (Array.isArray(saved) ? saved : []).filter((back) => back && time(back.since) && time(back.until) && time(back.dueAt))
        .map((back) => ({ since: back.since, until: back.until, endKnown: back.endKnown === true, down: back.down === true, dueAt: back.dueAt })).slice(-MAX_BACKS);
}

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

const detailOf = (event) => (event && event.detail && typeof event.detail === 'object' ? event.detail : {});
const secondsOr = (value, fallback) => (Number(value) > 0 ? Number(value) : fallback) * 1000;

// the events of one episode, from the one that opened it, in the order they were written. The event ids give the order,
// so a changed PC clock cannot move a fix out of its episode; when the opening is missing, the time decides
function episodeEvents(events, episodeAt) {
    const list = (events || []).filter(Boolean);
    const byId = list.every((event) => event.id !== null && Number.isFinite(Number(event.id)));
    const written = byId ? list.slice().sort((a, b) => Number(a.id) - Number(b.id)) : list;
    const since = ms(episodeAt);
    for (let i = written.length - 1; i >= 0; i--) {
        if (['opened', 'reopened'].includes(written[i].type) && ms(written[i].at) === since) return written.slice(i);
    }
    return written.filter((event) => !(ms(event.at) < since));
}

// The real runs of a fix in these events, each with what is recorded about it. A test or a dry run started nothing.
// check is 'passed' or 'failed' only when the check after that run says so, else 'unknown'; started is null when no
// result of the start is recorded, or two that differ. The attempt id ties the events of one run together, and events
// without one count for the run they follow.
function fixRuns(mine) {
    const runs = [];
    mine.forEach((event, i) => {
        const fix = detailOf(event);
        if (event.type !== 'fix' || fix.test || fix.dryRun) return;
        const next = mine.findIndex((other, j) => j > i && other.type === 'fix');
        const about = (type) => mine.filter((other, j) => {
            if (other.type !== type || j < i) return false;
            const attempt = detailOf(other).attempt;
            return fix.attempt && attempt ? attempt === fix.attempt : next < 0 || j < next;
        }).map(detailOf);
        const results = about('fix-done');
        const checks = about('fix-verified');
        const all = (list, ok) => list.length > 0 && list.every((d) => d.ok === ok);
        const bad = checks.find((d) => d.ok === false);
        const started = all(results, true) ? true : all(results, false) ? false : null;
        const message = String((results[results.length - 1] || {}).message || '').trim().replace(/\.$/, '').slice(0, 200);
        runs.push({
            at: event.at, by: fix.by || null, automatic: fix.automatic === true, readable: !!fix.fix,
            label: (fixes.FIXES[fix.fix] || {}).label || fix.fix,
            started, message,
            check: bad ? 'failed' : all(checks, true) ? 'passed' : 'unknown',
            answered: bad ? bad.service : null,
            // the start found the kiosk server running and counts that as a good start (serverControl/control.js)
            nothing: started === true && /already running/i.test(message)
        });
    });
    return runs;
}

function runLine(run, at) {
    if (!run.readable) return `A fix ran at ${at}, but its details cannot be read, so it is not known what it did.`;
    const ran = run.automatic ? `At ${at} the app ran the fix "${run.label}" by itself` : `At ${at} ${run.by || 'an admin'} approved the fix "${run.label}"`;
    const why = run.answered === false ? ': the kiosk server did not answer every time' : run.answered === true ? ': the kiosk server answered, but its wall page or the data for it did not load' : '';
    if (run.nothing) {
        const after = { passed: ' The checks right after that found it working.', failed: ` The checks right after that failed${why}.` };
        return `${ran}, but the kiosk server was already running, so nothing was started.${after[run.check] || ''}`;
    }
    if (run.check === 'passed') return `${ran}, and the checks right after it found the kiosk server working.`;
    if (run.check === 'failed') return `${ran}, but the checks right after it failed${why}.`;
    if (run.started === true) return `${ran}. The start went through, but no clear result of the checks after it is recorded, so it is not known whether the kiosk server stayed up.`;
    if (run.started === false) return `${ran}, but the start is recorded as failed${run.message ? `: ${run.message}` : ''}.`;
    return `${ran}, but no clear result of the start is recorded, so it is not known whether it helped.`;
}

// The incident closed because its alarm stayed quiet. The app sees that the alarm stopped, but never why it stopped: a
// start from Operating Hours or by hand on the PC is not on the incident. The closing is told as following the last run only
// when the check after it passed and the incident closed as soon as a run that worked lets it: the next health check
// sees the kiosk server, then the alarm stays quiet for clearAfterMinutes (plus two checks and a minute for the start).
function quietLines(row, closedAt, run, mine, clock, conf) {
    const everyMs = secondsOr(conf.intervalSeconds, 60);
    const usualMs = secondsOr(conf.healthEverySeconds, 300) + secondsOr(conf.clearAfterMinutes * 60, 600) + 2 * everyMs + MINUTE;
    const seenAt = ms(row.last_seen_at);
    const quiet = seenAt <= ms(closedAt)
        ? `The alarm was last on at ${clock(row.last_seen_at)}. It stayed quiet after that, so the incident closed by itself`
        : 'The alarm stayed quiet, so the incident closed by itself';
    const unknown = 'The app does not know whether somebody did something on the PC.';
    if (!mine.length) return `${quiet}. Its timeline is empty, so the app cannot say what was done about it.`;
    if (!run) return `${quiet}. No fix was run from this incident${mine[0].type === 'reopened' ? ' since it came back' : ''}. ${unknown}`;
    const after = ms(closedAt) - ms(run.at);
    const span = spanText(run.at, closedAt);
    if (run.check === 'passed' && !run.nothing && after >= 0 && after <= usualMs && seenAt >= ms(run.at) - 2 * everyMs) {
        return `After that the alarm went quiet, and the incident closed by itself ${span} after the fix ran.`;
    }
    return `${quiet}${span ? `, ${span} after the fix ran` : ''}. The app cannot say that the fix ended the fault. ${unknown}`;
}

// How an incident ended, as far as this episode's events and its row record it: the runs of a fix, then what closed the
// incident, with a false alarm mark before or after that by its time. conf: the incident settings. fixed is false when
// the closing says nothing about the fault being gone, so the email must not call it fixed.
function endingOf(row, events, episodeAt, conf = {}) {
    const mine = episodeEvents(events, episodeAt);
    const day = `${sgtTime(episodeAt).split(',')[0]}, `;
    // "9:05 am", with the date when it is another day than the start of the episode
    const clock = (at) => { const text = sgtTime(at); return text.startsWith(day) ? text.slice(day.length) : text; };
    const runs = fixRuns(mine);
    const lines = runs.slice(-2).map((run) => runLine(run, clock(run.at)));
    if (runs.length > 2) lines.unshift(`A fix ran ${runs.length} times. These are the last 2 runs.`);

    // the event is written after the row, so it can be missing while the row already says who closed the incident
    const closing = mine.filter((event) => event.type === 'resolved').pop();
    const closedAt = closing ? closing.at : row.resolved_at;
    const detail = detailOf(closing);
    const byRow = row.resolved_by && row.resolved_by !== 'auto' ? row.resolved_by : null;
    const by = detail.by || byRow;
    const marked = mine.filter((event) => event.type === 'verdict').pop();
    const mark = detailOf(marked);
    const falseAlarm = (row.verdict || mark.verdict) === 'false-alarm';
    const closedAsFalse = detail.reason === 'false-alarm' || (!closing && falseAlarm && !!byRow);
    let fixed = !falseAlarm;
    if (closedAsFalse) {
        fixed = false;
        lines.push(`At ${clock(closedAt)} ${by || 'an admin'} marked it as a false alarm, so the incident closed.${falseAlarm || !mark.verdict ? '' : ' That mark was changed later.'}`);
    } else if (detail.reason === 'detector-off') {
        fixed = false;
        lines.push('Its check was switched off in Detection settings, so the incident was closed. The app does not know whether the fault is gone.');
    } else if (by) {
        const text = detail.note || (closing ? null : row.resolve_note);
        lines.push(`At ${clock(closedAt)} ${by} marked it as fixed.${text ? ` Their note: "${text}"` : ''}`);
    } else if (closing || row.resolved_by === 'auto') {
        lines.push(quietLines(row, closedAt, runs[runs.length - 1] || null, mine, clock, conf || {}));
    } else {
        fixed = false;
        lines.push('It is not recorded who or what closed the incident.');
    }
    if (falseAlarm && !closedAsFalse) {
        const markedAt = row.verdict_at || (marked && marked.at);
        const line = `At ${clock(markedAt)} ${row.verdict_by || mark.by || 'an admin'} marked it as a false alarm.`;
        lines.splice(ms(markedAt) < ms(closedAt) ? lines.length - 1 : lines.length, 0, line);
    }
    return { fixed, lines };
}

// who fixed it and how, as one text
const howFixed = (row, events, episodeAt, conf) => endingOf(row, events, episodeAt, conf).lines.join(' ');

function frame(heading, lines, link) {
    const body = lines.map((line) => `<p style="margin:0 0 10px">${escapeHtml(line)}</p>`).join('');
    const button = link ? `<p style="margin:16px 0 0"><a href="${escapeHtml(link)}" style="color:#1d4ed8">Open the Maintenance page</a></p>` : '';
    return `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#0f172a;line-height:1.55">
        <h2 style="margin:0 0 14px;font-size:20px;color:#0f172a">${escapeHtml(heading)}</h2>${body}${button}
        <p style="margin:22px 0 0;font-size:12px;color:#64748b">RP Xperience Centre Sign-Off · Republic Polytechnic. Sent to every admin by the kiosk's fault emails (switch them off under Incidents, Settings). Replies are not read.</p>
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
        ...overrides
    };
    let state = null;
    let running = null;
    const on = () => (d.settings() || {}).faultEmails === true;

    function load() {
        if (state) return state;
        const saved = readJson(d.stateFile(), null);
        // no file or an unreadable one: the faults open now are only recorded, never mailed (no burst of old faults)
        state = saved && typeof saved === 'object' && saved.version === 1
            ? { version: 1, primed: saved.primed === true, episodes: saved.episodes || {}, lastFound: saved.lastFound || {}, outage: saved.outage || null, backs: cleanBacks(saved.backs) }
            : { version: 1, primed: false, episodes: {}, lastFound: {}, outage: null, backs: [] };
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
            if (mustAnswer && unreachable(error)) return null;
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

    async function sweepOnce() {
        load();
        const nowMs = d.now().getTime();
        if (!on()) {
            // switched off: nothing waits, and switching on again starts by recording what is open
            if (state.primed || Object.keys(state.episodes).length || state.backs.length) {
                state = { version: 1, primed: false, episodes: {}, lastFound: {}, outage: null, backs: [] };
                save();
            }
            return { sent: 0 };
        }
        // it can wait for a day, so a failure here never holds the other fault emails
        await sendBacks().catch((error) => console.warn(`[fault emails] ${error.message}`));
        const store = d.store;
        const openRows = await store.listOpen();
        const open = openRows.filter(isFault);
        let list = null;
        const who = async () => { if (!list) list = await addresses(); return list; };
        let sent = 0;
        let changed = false;
        if (!state.primed) await who(); // the address file is written before the first outage can need it

        for (const row of open) {
            const id = String(row.id);
            const events = await store.events(row.id);
            const at = episodeStart(row, events);
            let rec = state.episodes[id];
            if (rec && rec.episodeAt !== at) {
                // opened again: a new fault once its fixed email went out (or it was never mailed), the same one inside the 10 minutes
                if (rec.fixed || !rec.found || rec.found === 'skipped') rec = null;
                else { rec.episodeAt = at; rec.resolvedAt = null; changed = true; }
            }
            if (!rec) {
                rec = { episodeAt: at, fingerprint: row.fingerprint, found: state.primed ? null : 'skipped', reminder: null, fixed: null, resolvedAt: null };
                state.episodes[id] = rec;
                changed = true;
            }
            if (!rec.found) {
                const last = Number(state.lastFound[row.fingerprint]) || 0;
                if (nowMs - last < FOUND_GAP_MS) continue; // came back within the hour: it waits, it is not dropped
                const due = Math.max(ms(at) || nowMs, last + FOUND_GAP_MS);
                const late = lateWord(due, nowMs);
                const lines = [
                    `${row.title}.`,
                    row.explanation || '',
                    `Found at ${sgtTime(at)} (Singapore time). Severity: ${row.severity === 'critical' ? 'Very high' : 'High'}.`,
                    'Someone needs to look at it. Open the Maintenance page to see the details and the fix it offers, if any.'
                ].filter(Boolean);
                const count = await deliver('found', `Fault: ${row.title}${late}`, lines, await who(), row.id);
                if (count) {
                    rec.found = new Date(nowMs).toISOString();
                    state.lastFound[row.fingerprint] = nowMs;
                    await note(row.id, 'found', count, late);
                    sent++;
                    changed = true;
                }
                continue;
            }
            if (rec.found !== 'skipped' && !rec.reminder && !row.acknowledged_at && nowMs - ms(rec.found) >= REMIND_AFTER_MS) {
                const lines = [
                    `${row.title}.`,
                    `This fault is still open ${minutesText(nowMs - ms(at))} after it was found, and nobody has acknowledged it yet.`,
                    row.explanation || '',
                    'Open the Maintenance page to look at it, or acknowledge it there so the others know someone is on it.'
                ].filter(Boolean);
                const count = await deliver('reminder', `Still open: ${row.title}`, lines, await who(), row.id);
                if (count) {
                    rec.reminder = new Date(nowMs).toISOString();
                    await note(row.id, 'reminder', count, false);
                    sent++;
                    changed = true;
                }
            }
        }

        // fixed: a mailed fault that has stayed fixed for 10 minutes
        const openIds = new Set(open.map((row) => String(row.id)));
        for (const [id, rec] of Object.entries(state.episodes)) {
            if (openIds.has(id) || rec.fixed) continue;
            if (!rec.found || rec.found === 'skipped') { delete state.episodes[id]; changed = true; continue; }
            const row = await store.get(id);
            if (!row) { delete state.episodes[id]; changed = true; continue; }
            if (row.status !== 'resolved') continue; // open, but no longer a fault (its severity went down): wait
            const resolvedMs = ms(row.resolved_at);
            if (!(nowMs - resolvedMs >= FIXED_AFTER_MS)) continue;
            if (nowMs - resolvedMs - FIXED_AFTER_MS > DROP_AFTER_MS) { rec.fixed = 'dropped'; changed = true; continue; }
            const events = await store.events(row.id);
            const late = lateWord(resolvedMs + FIXED_AFTER_MS, nowMs);
            // the last episode: the incident can have come back and closed again since the check that saw it open
            const at = episodeStart(row, events);
            const ending = endingOf(row, events, at, d.settings());
            const back = events.filter((event) => event.type === 'reopened' && ms(event.at) > ms(rec.found)).length;
            const span = spanText(at, row.resolved_at);
            // with a short cooldown the same fault opens as a new incident instead of coming back on this one, and it
            // can be a warning now (questions that load but are empty)
            const again = openRows.find((other) => other.fingerprint === row.fingerprint);
            const lines = [
                `${row.title}: the incident is closed.`,
                back ? `It closed and came back ${back === 1 ? 'once' : `${back} times`} after the first email. This email is about the last time.` : '',
                `It ${back ? 'came back' : 'was found'} at ${sgtTime(at)} and the incident closed at ${sgtTime(row.resolved_at)} (Singapore time)${span ? `, ${span} later` : ''}. ${again ? `The same fault is open again now, as incident ${again.id}.` : 'It has stayed closed for 10 minutes.'}`,
                ...ending.lines
            ].filter(Boolean);
            const count = await deliver('fixed', `${ending.fixed && !again ? 'Fixed' : 'Closed'}: ${row.title}${late}`, lines, await who(), row.id);
            if (count) {
                rec.fixed = new Date(nowMs).toISOString();
                await note(row.id, 'fixed', count, late);
                sent++;
                changed = true;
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

    // the database stopped answering long enough to count (outage.js): one email from the saved address list
    async function outageDown(outage) {
        if (!on() || !outage || !outage.since) return false;
        load();
        if (state.outage && state.outage.since === outage.since && state.outage.down) return false;
        const lines = [
            'The database is not answering.',
            `The admin server has not reached the MySQL database since ${sgtTime(outage.since)} (Singapore time). While it is down, sign offs, the admin page and the checks cannot save anything.`,
            'Check that MySQL is running on the kiosk PC. You will get another email when it answers again.'
        ];
        const list = (readJson(d.recipientsFile(), null) || {}).emails || [];
        const ok = !!await deliver('database-down', 'Fault: Database not answering', lines, Array.isArray(list) ? list : []);
        state.outage = { since: outage.since, down: ok, back: false };
        save();
        return ok;
    }

    // The database answered again (engine.js asks for this only after a query got an answer): one "answering again" email
    // for each outage, also when the first email could not go out, so nobody is left thinking it is still down. It waits
    // like the other fault emails, in the state file. True when this outage's email went out now.
    async function outageBack(record) {
        if (!on() || !record || !record.since) return false;
        load();
        const known = state.outage && state.outage.since === record.since ? state.outage : null;
        if (known && known.back) return false;
        if (!state.backs.some((back) => back.since === record.since)) {
            state.backs.push({ since: record.since, until: record.until, endKnown: record.endKnown !== false, down: !!(known && known.down), dueAt: d.now().getTime() });
            state.backs = state.backs.slice(-MAX_BACKS);
            save();
        }
        return (await sendBacks()).includes(record.since);
    }

    // one run at a time, so the check that asks for an email and the sweep after it never send the same one twice
    let sending = Promise.resolve();
    function sendBacks() {
        const run = sending.then(sendBacksOnce);
        sending = run.catch(() => []);
        return run;
    }

    async function sendBacksOnce() {
        const sent = [];
        if (!state.backs.length) return sent;
        // the address list is read from the database, so this query shows whether it really answers now
        const list = await addresses(true);
        if (!list) return sent;
        for (const back of state.backs.slice()) {
            if (!on()) return sent;
            const nowMs = d.now().getTime();
            const dropped = nowMs - back.dueAt > DROP_AFTER_MS;
            const late = lateWord(back.dueAt, nowMs);
            if (!dropped && !await deliver('database-back', `Fixed: Database answering again${back.down ? '' : ` (it was down from ${sgtTime(back.since)})`}${late}`, backLines(back), list)) continue;
            state.backs = state.backs.filter((other) => other.since !== back.since);
            // a newer outage keeps its own record, or its first email would go out again
            if (!state.outage || state.outage.since === back.since || state.outage.back) state.outage = { since: back.since, down: back.down, back: true };
            save();
            if (!dropped) sent.push(back.since);
        }
        return sent;
    }

    function backLines(back) {
        const from = sgtTime(back.since);
        // not known when the PC slept or the server was off (until is then the last check that failed)
        const when = !(back.until >= back.since)
            ? `The first check that failed was at ${from} (Singapore time). The PC's clock went back after that, so how long it was not answering is not known.`
            : !back.endKnown
                ? `The first check that failed was at ${from} and the last one at ${sgtTime(back.until)} (Singapore time). When it came back after that is not known.`
                : `It was not answering from ${from} to ${sgtTime(back.until)} (Singapore time), ${minutesText(back.until - back.since)}.`;
        return [
            'The database is answering again.',
            when,
            'The app has no fix that starts the database, so it cannot say what brought it back. It does not know whether somebody did something on the PC.',
            'If the app could save the outage, it is on the Maintenance page as an incident.'
        ];
    }

    return { sweep, outageDown, outageBack };
}

module.exports = { createFaultMail, isFault, howFixed, endingOf, episodeStart, STATE_FILE, RECIPIENTS_FILE, REMIND_AFTER_MS, FIXED_AFTER_MS, FOUND_GAP_MS };
// <Jun Kai end>
