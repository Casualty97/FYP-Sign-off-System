// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The Reliability card of the Maintenance page: the numbers the reliability recorder (backend/features/aiops/reliability.js)
// stores for each finished UTC day, read from GET /api/admin/aiops/reliability, for the past 7 days. The recorder only
// knows the time the health checks ran (the watched time): a PC that was off or an admin server that was stopped is not
// watched, so it counts as neither up nor down, and the card always shows the watched time beside the uptime. A value the
// recorder stored as NULL (its source was already pruned) shows as "not kept", never as zero. The totals only add up the
// days worked out by the newest rules, because a day stored by older rules is not directly comparable.
const maintenanceReliability = (() => {
    const DAY = 86400000;
    const SPAN = 7;
    const isoDay = (ms) => new Date(ms).toISOString().slice(0, 10);
    const dayMs = (day) => Date.parse(day + 'T00:00:00Z');
    const num = (v) => (v === null || v === undefined || v === '' ? null : Number(v));
    const plural = (n, word) => n + ' ' + word + (n === 1 ? '' : 's');
    const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

    // the last n finished UTC days before now, oldest first; a day the recorder has not stored is { day, missing: true }
    function pick(list, now, n = SPAN) {
        const by = new Map((list || []).map((d) => [d.day, d]));
        const today = dayMs(isoDay(now));
        const out = [];
        for (let i = n; i >= 1; i--) {
            const day = isoDay(today - i * DAY);
            out.push(by.get(day) || { day, missing: true });
        }
        return out;
    }

    // "Tue 15 Dec" from the day's own date, so the browser's time zone cannot move it to the day before
    function label(day) {
        const d = new Date(dayMs(day));
        return DOW[d.getUTCDay()] + ' ' + d.getUTCDate() + ' ' + MON[d.getUTCMonth()];
    }

    function dur(s) {
        if (s < 59.5) return Math.round(s) + ' s';
        if (s < 3570) return Math.round(s / 60) + ' min';
        return Math.round(s / 360) / 10 + ' h';
    }

    // a share that is not whole never shows as 100% or 0%
    function pct(p) {
        if (p === null || !Number.isFinite(p)) return null;
        if (p >= 100) return '100%';
        if (p <= 0) return '0%';
        const r = Math.round(p * 10) / 10;
        return (r >= 100 ? 99.9 : r <= 0 ? 0.1 : r) + '%';
    }

    // before version 4 of the rules the mail step counted like the others
    const mailIn = (d) => !!d.older_rules && !(num(d.rules_version) >= 4);

    // the cells of one day's column: { text, title, s } with s 'ok', 'bad', 'none' or ''
    function cells(d) {
        const w = num(d.watched_seconds), down = num(d.down_seconds);
        const out = { day: d.day, head: label(d.day), older: !!d.older_rules, missing: !!d.missing };
        if (d.missing) {
            const gap = { text: '', title: 'The recorder has not stored this day yet.', s: 'none' };
            return Object.assign(out, { watched: { text: 'not counted yet', title: gap.title, s: 'none' }, uptime: gap, path: gap, faults: gap, warnings: gap, falseAlarms: gap, recover: gap });
        }
        if (w === null) out.watched = { text: 'not kept', title: 'The health checks of this day were already pruned when it was counted.', s: 'none' };
        else if (w === 0) out.watched = { text: 'none', title: 'No health check was saved on this day, so nothing is known about it.', s: 'none' };
        else out.watched = { text: dur(w), title: 'The health checks ran for ' + pct(num(d.coverage_pct)) + ' of this day.', s: '' };
        // a health round whose result is not known is neither up nor down, so its time is left out of the watched time
        const unknown = num(d.unknown_seconds);
        if (w !== null && unknown > 0) {
            out.watched.sub = dur(unknown) + ' not known';
            out.watched.title += ' For ' + dur(unknown) + ' more a health check ran but its result was not known, so that time counts as neither up nor down.';
        }

        if (!w || down === null) out.uptime = { text: '', title: 'Nothing was watched, so there is no uptime.', s: 'none' };
        else {
            const open = num(d.open_uptime_pct);
            const openText = open === null ? '' : ' Uptime while the kiosk was meant to be open: ' + pct(open) + '.';
            // red only for down time; a day with none stays plain, because a short watched time says little
            out.uptime = down > 0
                ? { text: pct(num(d.uptime_pct)), sub: 'down ' + dur(down), title: 'Down ' + dur(down) + ' of the ' + dur(w) + ' watched.' + openText, s: 'bad' }
                : { text: '100%', title: 'No down time in the ' + dur(w) + ' watched.' + openText, s: '' };
        }

        // the same rule as the line of the Timeline (dependencies.js signOffOf). A day stored before path_warn and path_unknown
        // were counted (NULL) cannot say whether every check passed, so it never shows "all passed"
        const checks = num(d.path_checks), pathDown = num(d.path_down), pathWarn = num(d.path_warn), pathUnknown = num(d.path_unknown);
        const counted = pathWarn !== null && pathUnknown !== null;
        const full = counted ? checks - pathDown - pathWarn - pathUnknown : null;
        // a day that counted the mail step too keeps the words it had
        const old = mailIn(d), passed = old ? ' passed in full' : ' passed';
        const only = old ? '' : ' Only the checks that ran by themselves count here, not the ones of Check now, and email is not part of it.';
        const detail = (!counted ? ' Checks that needed a look were not counted when this day was stored, so it is not known whether every check' + passed + '.'
            : ' ' + full + ' of ' + checks + passed + (pathWarn > 0 ? ', ' + pathWarn + ' needed a look' : '')
                + (pathUnknown > 0 ? ', ' + pathUnknown + (old ? ' had a step whose result was not known (mail not set up or not checked recently, for example)' : ' left a step out') : '') + '.') + only;
        if (checks === null) out.path = { text: 'not kept', title: 'The sign off checks of this day were already pruned when it was counted.', s: 'none' };
        else if (checks === 0) out.path = { text: 'none ran', title: 'No sign off check ran by itself on this day.', s: 'none' };
        else if (pathDown > 0) {
            out.path = { text: pathDown + ' of ' + checks + ' failed', sub: pathWarn > 0 ? pathWarn + ' need a look' : '', title: plural(pathDown, 'check') + ' of ' + checks + ' failed.' + detail, s: 'bad' };
        } else if (!counted) out.path = { text: 'none of ' + checks + ' failed', title: 'No sign off check failed.' + detail, s: '' };
        else if (full < checks) {
            out.path = { text: full + ' of ' + checks + ' passed', sub: pathWarn > 0 ? pathWarn + ' need a look' : pathUnknown + (old ? ' not fully known' : ' left a step out'), title: 'No sign off check failed.' + detail, s: pathWarn > 0 ? 'warn' : '' };
        } else out.path = { text: checks === 1 ? '1 passed' : 'all ' + checks + ' passed', title: 'Every sign off check' + passed + '.' + only, s: 'ok' };

        const faults = num(d.faults_opened), warnings = num(d.warnings_opened), falseAlarms = num(d.false_alarms);
        const notKept = { text: 'not kept', title: 'The incidents of this day were already pruned when it was counted.', s: 'none' };
        out.faults = faults === null ? notKept : { text: String(faults), title: 'Incidents about something broken that opened on this day.', s: faults > 0 ? 'bad' : '' };
        out.warnings = warnings === null ? notKept : { text: String(warnings), title: 'Usage patterns that opened an incident on this day. They are only counted.', s: '' };
        out.falseAlarms = falseAlarms === null ? notKept : { text: String(falseAlarms), title: 'Incidents closed as a false alarm. They are counted as neither a fault nor a warning.', s: '' };

        const n = num(d.recover_n), sum = num(d.recover_sum_seconds), max = num(d.recover_max_seconds);
        if (faults === null) out.recover = notKept;
        else if (n > 0) out.recover = { text: dur(sum / n), title: 'Average of ' + plural(n, 'fault') + ' (watched time from the opening of the incident until it closed), longest ' + dur(max) + '.', s: '' };
        else if (faults > 0) out.recover = { text: 'not measured', title: 'No fault of this day has a recover time: it is still open, or it was written after it was over.', s: 'none' };
        else out.recover = { text: '', title: 'No fault opened on this day.', s: 'none' };
        if (n > 0 && faults > n) out.recover.sub = n + ' of ' + faults;
        return out;
    }

    // the totals of the days worked out by the newest rules: downtime over watched time (never an average of the daily
    // shares), and the average time to recover and to detect from the stored counts and sums
    function summary(days) {
        const counted = days.filter((d) => !d.missing && !d.older_rules);
        const add = (key) => counted.reduce((s, d) => s + (num(d[key]) || 0), 0);
        const known = counted.filter((d) => num(d.watched_seconds) !== null);
        const watched = add('watched_seconds'), down = add('down_seconds');
        const faultDays = counted.filter((d) => num(d.faults_opened) !== null);
        const faults = faultDays.reduce((s, d) => s + num(d.faults_opened), 0);
        return {
            days: counted.length,
            older: days.filter((d) => !d.missing && d.older_rules).length,
            withMail: days.filter((d) => !d.missing && mailIn(d)).length,
            missing: days.filter((d) => d.missing).length,
            unwatched: known.filter((d) => num(d.watched_seconds) === 0).length,
            known: known.length,
            notKept: counted.length - known.length,
            watched, down,
            coverage: known.length ? (watched / (known.length * 86400)) * 100 : null,
            uptime: watched > 0 ? ((watched - down) / watched) * 100 : null,
            faults,
            faultsKnown: faultDays.length,
            recoverN: add('recover_n'), recoverSum: add('recover_sum_seconds'),
            recoverMax: Math.max(0, ...counted.map((d) => num(d.recover_max_seconds) || 0)),
            detectN: add('detect_n'), detectSum: add('detect_sum_seconds')
        };
    }

    // when the newest of these days ended, on the clock of this browser: "8 am today". A fault after that is in none of them
    function upTo(days, now) {
        const end = new Date(dayMs(days[days.length - 1].day) + DAY), at = end.getHours() % 12 || 12, half = end.getHours() < 12 ? 'am' : 'pm';
        const min = end.getMinutes() ? ':' + String(end.getMinutes()).padStart(2, '0') : '';
        return at + min + ' ' + half + (end.toDateString() === new Date(now).toDateString() ? ' today' : ' on ' + DOW[end.getDay()] + ' ' + end.getDate() + ' ' + MON[end.getMonth()]);
    }

    // the one line the closed card shows. end: from upTo
    function line(t, end) {
        if (!t.days) return 'No day counted by the current rules yet.';
        if (!t.known) return 'The watched time of these days was not kept.';
        if (!t.watched) return 'No health check was saved on these days.';
        // the hours out of the days whose watched time is known; a day that was not kept is not counted as unwatched
        return (t.down > 0 ? 'Up ' + pct(t.uptime) + ' of the time watched' : 'No down time seen in the time watched') + ' in the ' + SPAN + ' days up to ' + end + ' (' + dur(t.watched) + ' of ' + (t.known * 24) + ' h).' +
            (t.faultsKnown ? ' ' + (t.faults ? plural(t.faults, 'new fault') : 'No new faults') + '.' : '') + (t.missing ? ' ' + plural(t.missing, 'day') + (t.missing === 1 ? ' is' : ' are') + ' not counted yet.' : '');
    }

    // the notes under the table: what the numbers leave out, said once. quietMinutes: how long a fault has to stay away
    // before its incident closes, null when the server did not say. mail: the line of the Timeline says that email needed a
    // look. No number of it here, because the Timeline counts other days: the past 7 days up to now
    function notes(t, quietMinutes = null, mail = false) {
        const out = [];
        if (t.notKept) out.push(plural(t.notKept, 'day') + ' had no watched time kept, so ' + (t.notKept === 1 ? 'it is' : 'they are') + ' left out of the watched hours.');
        if (t.unwatched) out.push(plural(t.unwatched, 'day') + ' had no health check saved, so nothing is known about ' + (t.unwatched === 1 ? 'it' : 'them') + '.');
        if (t.older) out.push(plural(t.older, 'day') + ' worked out by older rules ' + (t.older === 1 ? 'is' : 'are') + ' shown but left out of the totals.');
        if (mail && t.days) out.push('Email is not part of the sign off checks' + (t.withMail ? ', except on the days worked out by older rules' : '') + '. The Timeline says in how many checks it needed a look.');
        if (t.down > 0) out.push('Down for ' + dur(t.down) + ' in all.');
        if (t.recoverN) out.push('It took ' + dur(t.recoverSum / t.recoverN) + ' of watched time on average until a fault counted as recovered' + (t.recoverN > 1 ? ', the longest ' + dur(t.recoverMax) : '') + '.' + (num(quietMinutes) > 0 ? ' That includes the wait at the end: an incident only closes once the fault has stayed away for ' + plural(num(quietMinutes), 'minute') + ' (as it is set now).' : ''));
        if (t.faults && t.recoverN < t.faults) out.push('Time to recover is known for ' + t.recoverN + ' of ' + plural(t.faults, 'fault') + ': a fault that is still open, or that was written after it was over, has none.');
        if (t.faults) out.push('Time to detect is known for ' + t.detectN + ' of ' + plural(t.faults, 'fault') + (t.detectN ? ' (' + dur(t.detectSum / t.detectN) + ' on average)' : '') + ': only some kinds of fault save when the problem began, for example a service that stopped answering.');
        return out;
    }

    return { pick, label, dur, pct, cells, summary, upTo, line, notes, SPAN };
})();

const MTR_KEY = 'mtRelOpen';
const MTR_EVERY = 30 * 60000; // the recorder stores the days once an hour
const MTR_RETRY = 60000;
const MTR_ROWS = [['watched', 'Watched'], ['uptime', 'Uptime'], ['path', 'Sign off checks'], ['faults', 'Faults'], ['warnings', 'Warnings'], ['falseAlarms', 'False alarms'], ['recover', 'Time to recover']];
const mtr = { built: false, open: false, data: null, error: '', at: 0, readAt: 0, busy: false, failed: false, key: '', el: {} };

function mtrBuild() {
    if (mtr.built) return;
    const box = document.getElementById('mt-rel');
    if (!box) return;
    box.innerHTML = '<div class="mt-time-top"><div class="mt-time-say"><h3 id="mt-rel-title">Reliability</h3><span class="mt-rel-sum">Loading</span></div>' +
        '<div class="mt-time-acts"><button type="button" class="mt-time-tog" aria-controls="mt-rel-body" aria-expanded="false"><span>Show days</span>' + MTL_CHEV + '</button></div></div>' +
        '<div class="mt-rel-body" id="mt-rel-body" hidden></div>';
    mtr.el = { box, sum: box.querySelector('.mt-rel-sum'), tog: box.querySelector('.mt-time-tog'), body: box.querySelector('.mt-rel-body') };
    try { mtr.open = localStorage.getItem(MTR_KEY) === 'open'; } catch (err) { mtr.open = false; }
    mtr.el.tog.addEventListener('click', () => {
        mtr.open = !mtr.open;
        try { localStorage.setItem(MTR_KEY, mtr.open ? 'open' : 'shut'); } catch (err) { /* kept for this visit only */ }
        mtrPaint(true);
    });
    box.addEventListener('click', (event) => { if (!mtr.open && !event.target.closest('button')) mtr.el.tog.click(); });
    mtr.built = true;
}

function mtrLoad() {
    const now = Date.now();
    if (mtr.busy || (mtr.at && now - mtr.at < (mtr.failed ? MTR_RETRY : MTR_EVERY))) return;
    mtr.busy = true;
    incidentsFetch('/api/admin/aiops/reliability?days=' + (maintenanceReliability.SPAN + 2))
        .then((data) => { mtr.data = data; mtr.error = ''; mtr.failed = false; mtr.readAt = Date.now(); })
        .catch((err) => {
            mtr.failed = true;
            // numbers read before stay on screen with a note, so one failed read does not empty the card
            mtr.error = err.status === 503 ? err.message : 'The reliability numbers could not be read. The page tries again in a minute.';
        })
        .finally(() => { mtr.busy = false; mtr.at = Date.now(); mtrPaint(false); });
}

function mtrTable(cols) {
    const R = maintenanceReliability;
    const rows = MTR_ROWS.filter(([k]) => k !== 'falseAlarms' || cols.some((c) => c.falseAlarms.text && c.falseAlarms.text !== '0'));
    const head = cols.map((c) => '<th scope="col"' + (c.older ? ' class="is-older" title="Worked out by older rules: shown, but left out of the totals."' : '') + '>' + R.label(c.day) + (c.older ? '<small>older rules</small>' : '') + '</th>').join('');
    const body = rows.map(([k, name]) => '<tr><th scope="row">' + name + '</th>' + cols.map((c) => {
        const x = c[k];
        return '<td' + (c.older ? ' class="is-older"' : '') + (x.s ? ' data-s="' + x.s + '"' : '') + ' title="' + escapeHtml(x.title) + '">' + escapeHtml(x.text)
            + (x.sub ? '<small>' + escapeHtml(x.sub) + '</small>' : '') + '</td>';
    }).join('') + '</tr>').join('');
    return '<div class="mt-rel-scroll"><table class="mt-rel-days"><thead><tr><td></td>' + head + '</tr></thead><tbody>' + body + '</tbody></table></div>';
}

function mtrPaint(force) {
    if (!mtr.built) return;
    const E = mtr.el, R = maintenanceReliability;
    E.box.classList.toggle('is-shut', !mtr.open);
    E.tog.setAttribute('aria-expanded', String(mtr.open));
    E.tog.firstElementChild.textContent = mtr.open ? 'Hide days' : 'Show days';
    E.body.hidden = !mtr.open;
    if (!mtr.data && !mtr.error) return;
    const days = mtr.data ? R.pick(mtr.data.days, Date.now()) : [];
    const mail = mtWeekMail() > 0, key = JSON.stringify([mtr.error, days, mtr.data && mtr.data.recorder, mail]);
    if (key === mtr.key && !force) return;
    mtr.key = key;
    if (!mtr.data) {
        E.sum.textContent = mtr.error;
        E.body.innerHTML = '<p class="mt-soft">' + escapeHtml(mtr.error) + '</p>';
        return;
    }
    const t = R.summary(days);
    E.sum.textContent = R.line(t, R.upTo(days, Date.now()));
    const here = new Date(Date.parse(days[0].day + 'T00:00:00Z'));
    const from = here.toLocaleTimeString([], { hour: 'numeric', minute: here.getMinutes() ? '2-digit' : undefined });
    const run = mtr.data.recorder && mtr.data.recorder.lastRun;
    const foot = ['The past ' + R.SPAN + ' days as UTC days (each from ' + from + ' to ' + from + ' here). Only the time the health checks ran is watched: time the PC was off or the admin server was stopped counts as neither up nor down. A stop that is shorter than two usual waits between the checks is not seen. A fault counts on the day it began.']
        .concat(R.notes(t, mtr.data.recorder && mtr.data.recorder.quietMinutes, mail))
        .concat(run ? ['Counted once an hour, last at ' + mtrStamp(run.at) + '.'] : []);
    // the recorder's own message stays in the server log; the card only says that the days may be out of date
    const warn = [];
    if (mtr.data.recorder && mtr.data.recorder.lastError) warn.push('The last count of the reliability numbers failed, so the newest days may be missing or out of date.');
    if (mtr.error) warn.push('Could not refresh just now. These are the numbers read at ' + mtrStamp(mtr.readAt) + '.');
    if (warn.length) E.sum.textContent = 'Not up to date. ' + E.sum.textContent;
    E.body.innerHTML = warn.map((s) => '<p class="mt-rel-warn">' + escapeHtml(s) + '</p>').join('')
        + mtrTable(days.map(R.cells)) + foot.map((s) => '<p class="mt-soft">' + escapeHtml(s) + '</p>').join('');
}

const mtrStamp = (at) => new Date(at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

// maintenance.js calls this every time it paints the page
function mtPaintReliability() {
    mtrBuild();
    mtrLoad();
    mtrPaint(false);
}
// <Jun Kai end>
