// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Fault emails: when a real fault opens (the kiosk server down, a step of the visitor path check failing at Very high, or
// the database not answering), every active admin with an email address gets one email. A reminder follows after 30
// minutes when nobody has acknowledged it, and a "fixed" email once it has stayed fixed for 10 minutes, saying who fixed
// it and how (an admin, an automatic fix, or by itself). Warnings such as a busy CPU never send an email, and neither do
// test incidents. The switch is "Fault emails" in the incident settings; it starts off.
//
// An email that cannot go out (the mail account is not set up or the send fails) waits and is tried again at the next
// check, marked "sent late". What was sent is kept in data/fault-mail.json, so a restart never sends the same email twice.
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

const STATE_FILE = 'fault-mail.json';
const RECIPIENTS_FILE = 'fault-mail-recipients.json';
const MINUTE = 60 * 1000;
const REMIND_AFTER_MS = 30 * MINUTE;
const FIXED_AFTER_MS = 10 * MINUTE;
const FOUND_GAP_MS = 60 * MINUTE; // one "found" email per fault per hour: a fault that comes back sooner waits
const LATE_MS = 5 * MINUTE; // an email sent this long after it was due says "sent late"
const DROP_AFTER_MS = 24 * 60 * MINUTE; // a held email older than a day is dropped instead of sent
const MAX_EPISODES = 200;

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

// who fixed it and how, from this episode's events only
function howFixed(row, events, episodeAt) {
    const since = ms(episodeAt);
    const mine = (events || []).filter((event) => !(ms(event.at) < since));
    for (let i = mine.length - 1; i >= 0; i--) {
        const done = mine[i];
        if (done.type !== 'fix-done' || !done.detail || !done.detail.ok) continue;
        const run = mine.slice(0, i).reverse().find((event) => event.type === 'fix' && event.detail && event.detail.fix === done.detail.fix);
        if (!run || run.detail.test || run.detail.dryRun) continue;
        const label = (fixes.FIXES[done.detail.fix] || {}).label || done.detail.fix;
        return run.detail.automatic
            ? `The app fixed it by itself: the automatic fix "${label}" ran and worked.`
            : `${run.detail.by || 'An admin'} approved the fix "${label}", and it worked.`;
    }
    const resolved = mine.slice().reverse().find((event) => event.type === 'resolved');
    const detail = (resolved && resolved.detail) || {};
    if (detail.reason === 'false-alarm') return `${detail.by || 'An admin'} marked it as a false alarm.`;
    if (detail.by) return `${detail.by} marked it as fixed.${detail.note ? ` Their note: "${detail.note}"` : ''}`;
    if (detail.reason === 'detector-off') return 'Its check was switched off in the incident settings, so the incident was closed.';
    if (row.resolved_by && row.resolved_by !== 'auto') return `${row.resolved_by} marked it as fixed.${row.resolve_note ? ` Their note: "${row.resolve_note}"` : ''}`;
    return 'It fixed itself: the check found it working again and nobody had to step in.';
}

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
            ? { version: 1, primed: saved.primed === true, episodes: saved.episodes || {}, lastFound: saved.lastFound || {}, outage: saved.outage || null }
            : { version: 1, primed: false, episodes: {}, lastFound: {}, outage: null };
        return state;
    }

    function save() {
        const ids = Object.keys(state.episodes);
        if (ids.length > MAX_EPISODES) ids.slice(0, ids.length - MAX_EPISODES).forEach((id) => delete state.episodes[id]);
        try { writeJsonAtomic(d.stateFile(), state); } catch (error) { console.warn(`[fault emails] could not save ${STATE_FILE}: ${error.message}`); }
    }

    // the addresses from the database, kept in a file for the time the database is down
    async function addresses() {
        try {
            const list = [...new Set((await d.recipients()).map((email) => String(email).trim()).filter((email) => /^[^\s@]+@[^\s@]+$/.test(email)))];
            try { writeJsonAtomic(d.recipientsFile(), { savedAt: d.now().toISOString(), emails: list }); } catch { /* the next check tries again */ }
            return list;
        } catch {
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
            if (state.primed || Object.keys(state.episodes).length) {
                state = { version: 1, primed: false, episodes: {}, lastFound: {}, outage: null };
                save();
            }
            return { sent: 0 };
        }
        const store = d.store;
        const open = (await store.listOpen()).filter(isFault);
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
            const lines = [
                `${row.title}: fixed.`,
                howFixed(row, events, rec.episodeAt),
                `It was found at ${sgtTime(rec.episodeAt)} and fixed at ${sgtTime(row.resolved_at)} (Singapore time), ${minutesText(Math.floor(resolvedMs / MINUTE) * MINUTE - Math.floor(ms(rec.episodeAt) / MINUTE) * MINUTE)} later. It has stayed fixed for 10 minutes.`
            ];
            const count = await deliver('fixed', `Fixed: ${row.title}${late}`, lines, await who(), row.id);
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

    // the database answered again and its outage incident was written: "back", once per outage (also when the down
    // email could not go out, so nobody is left thinking it is still down)
    async function outageBack(record) {
        if (!on() || !record || !record.since) return false;
        load();
        if (state.outage && state.outage.since === record.since && state.outage.back) return false;
        const lines = [
            'The database is answering again.',
            `It was not answering from ${sgtTime(record.since)} to ${sgtTime(record.until)} (Singapore time), ${minutesText(record.until - record.since)}. It came back by itself: nobody had to start it from the admin page.`,
            'The outage is saved as an incident on the Maintenance page.'
        ];
        const ok = !!await deliver('database-back', `Fixed: Database answering again${state.outage && state.outage.since === record.since && state.outage.down ? '' : ' (it was down from ' + sgtTime(record.since) + ')'}`, lines, await addresses());
        if (ok) { state.outage = { since: record.since, down: !!(state.outage && state.outage.down), back: true }; save(); }
        return ok;
    }

    return { sweep, outageDown, outageBack };
}

module.exports = { createFaultMail, isFault, howFixed, episodeStart, STATE_FILE, RECIPIENTS_FILE, REMIND_AFTER_MS, FIXED_AFTER_MS, FOUND_GAP_MS };
// <Jun Kai end>
