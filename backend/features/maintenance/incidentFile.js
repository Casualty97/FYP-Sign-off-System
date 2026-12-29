// Owner: Role 3, Jun Kai.
// The incident file on the Maintenance page: what changed in the 30 minutes before an incident opened (admin actions
// from audit_logs and those that still wait for it on this PC, and the warnings and errors the servers logged) and the
// hardware reading closest to that moment.
// changesOf and readingOf are pure and unit-tested in tests/unit/maintenanceIncidentFile.test.js.
// <Jun Kai start>
const { firstLine, withoutNames } = require('../aiops/detectors');
const pendingAudit = require('../../core/pendingAudit');
const auditSince = require('../../core/auditSince');
// loaded on first use, so the unit tests run without a database
const db = () => require('../../core/db');

const BEFORE_MS = 30 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_ROWS = 12;
// more admin actions than this in half an hour are counted as "at least" this many
const MAX_ACTIONS = 500;
// how long the servers' log lines (aiops/logReader.js) and the audit rows (archive/retention.js) are kept
const KEPT_DAYS = { logs: 7, actions: 365 };
// a reading this long before the incident still counts as "at" it (the sampler takes one every few minutes)
const READING_MS = 15 * 60 * 1000;
// sign ins, views, downloads, unlocking or decrypting an archive to read it, refused tries, asking for a password
// code and a press of the help for a slow database change nothing on the kiosk. Some need no account, so the database
// leaves them out before it counts: a flood of them must not push a real change out of the list.
// NOISE: how the actions to leave out begin. Adding one here is enough, the query and listOf() both use this pattern
const NOISE = ['LOGIN', 'LOGOUT', 'VIEW_', 'DOWNLOAD_', 'DATA_EXPORT_', 'PASSWORD_VERIFY', 'PASSWORD_RESET_REQUESTED', 'PASSWORD_RESET_LIMITED', 'PASSWORD_RESET_CODE_WRONG', 'VISITOR_ARCHIVE_UNLOCK', 'VISITOR_ARCHIVE_DOWNLOAD', 'VISITOR_ARCHIVE_DECRYPT', 'AIOPS_INCIDENT_GUIDE_'];
const NOISE_PATTERN = `^(${NOISE.join('|')})|_(DENIED|FAILED)$`;
const isNoise = (action) => new RegExp(NOISE_PATTERN).test(action);

// the admin actions of this page in plain words; any other action keeps its own name
const PLAIN = {
    AIOPS_TEST_INCIDENT: 'A test incident was sent',
    AIOPS_SETTINGS_UPDATE: 'Detection settings were saved',
    AIOPS_FIXES_ON: 'Fixes were switched on',
    AIOPS_FIXES_OFF: 'Fixes were switched off',
    AIOPS_LOCAL_AI_ON: 'The AI adviser was switched on',
    AIOPS_LOCAL_AI_OFF: 'The AI adviser was switched off',
    AIOPS_INCIDENT_FIX: 'A fix was approved on an incident',
    // written before the start, and also for a dry run, which starts nothing. A test incident never runs by itself
    AIOPS_INCIDENT_FIX_AUTO: 'An automatic fix was due on an incident',
    // the audit row does not say whether the fix started anything: the kiosk server can be running already
    AIOPS_INCIDENT_FIX_VERIFIED: 'A fix was asked for on an incident, and the checks after that passed',
    AIOPS_INCIDENT_FIX_NOT_VERIFIED: 'A fix was asked for on an incident, but the checks after that failed',
    AIOPS_INCIDENT_FIX_STOPPED: 'A fix stopped running by itself after 2 tries',
    // the audit row does not say which answer it was
    AIOPS_INCIDENT_VERDICT: 'An incident was marked real or a false alarm',
    AIOPS_INCIDENT_RESOLVE: 'An incident was closed',
    AIOPS_INCIDENT_ACKNOWLEDGE: 'An incident was acknowledged',
    HEALTH_SETTINGS_UPDATE: 'Health settings were saved',
    // the rows of core/auditActions.js
    EDIT_FEEDBACK: 'A feedback record was edited',
    UPDATE_ARCHIVE_STATUS: 'The archive update was run',
    ADD_USER: 'A user was added',
    EDIT_USER: 'A user was edited',
    DELETE_USER: 'A user was deleted',
    RESTORE_USER: 'A user was restored',
    PERMANENT_DELETE_USER: 'A user was permanently deleted',
    ADD_OVERLAY: 'A photo overlay was added',
    DELETE_OVERLAY: 'A photo overlay was deleted',
    ADD_QUESTION: 'A question was added',
    EDIT_QUESTION: 'A question was edited',
    DELETE_QUESTION: 'A question was deleted or turned off', // <Jun Kai/>
    COUNTDOWN_UPDATED: 'The photo countdown was saved',
    ANALYSIS_STORAGE_UPDATED: 'The storage mode of the feedback analysis was saved',
    SEND_TEST_EMAIL: 'A test email was sent',
    SEND_VISITOR_EMAIL: 'The kiosk email was sent to a visitor by hand',
    RESEND_VISITOR_EMAIL: 'The email of a feedback record was sent again',
    RESEND_VISITOR_EMAIL_UNSURE: 'The email of a feedback record was sent again, but the answer of the mail server was lost',
    ADD_POLICY: 'An operating hours policy was added',
    EDIT_POLICY: 'An operating hours policy was edited',
    DELETE_POLICY: 'An operating hours policy was deleted',
    SWITCH_ON_POLICY: 'An operating hours policy was switched on',
    SWITCH_OFF_POLICY: 'An operating hours policy was switched off',
    REORDER_POLICIES: 'The order of the operating hours policies was saved',
    POLICIES_SAVED_AGAIN: 'The operating hours policies were saved again after their file was damaged or gone',
    ENABLE_ALL_POLICIES: 'All operating hours policies were switched on',
    DISABLE_ALL_POLICIES: 'All operating hours policies were switched off',
    START_KIOSK: 'Start kiosk was pressed',
    CLOSE_KIOSK: 'The kiosk page was closed',
    HIBERNATE_PC: 'Hibernate was pressed for the server PC',
    RESTART_SERVERS: 'Restart application was pressed',
    SERVER_MODE_UPDATED: 'The mode of the kiosk was saved',
    HARDWARE_SETTINGS_UPDATE: 'Hardware settings were saved',
    HARDWARE_FILE_SAVED_AGAIN: 'All hardware settings and alert lines were saved again',
    RENAME_TABLET: 'The name of a tablet was changed',
    DELETE_TABLET: 'A tablet was removed from System Health',
    ASSET_SETTINGS_UPDATE: 'Bluetooth detection settings were saved',
    SAVE_ASSET: 'A Bluetooth asset was saved',
    DELETE_ASSET: 'A Bluetooth asset was deleted',
    APPROVE_PLEDGE: 'A pledge was approved',
    REJECT_PLEDGE: 'A pledge was rejected',
    HOLD_PLEDGE: 'A pledge was put back to waiting for approval',
    PLEDGE_TOPICS_UPDATED: 'The pledge topics were saved'
};

// "HEALTH_SETTINGS_UPDATE" -> "Health settings were saved", "SAVE_THEME" -> "Save theme"
function words(action) {
    const name = String(action || '');
    if (Object.prototype.hasOwnProperty.call(PLAIN, name)) return PLAIN[name];
    const text = name.toLowerCase().replace(/_/g, ' ').trim();
    return text ? text[0].toUpperCase() + text.slice(1) : 'An admin action';
}

// audit rows and log entries inside [fromMs, toMs]. Of a log entry only the first line is shown, never the rest of an
// error that was printed whole; the same line many times is one row with its count. At most MAX_ROWS, oldest first: the
// newest admin actions, then the newest log lines while there is room, because the servers can log a flood of lines.
// leftOut counts the older rows that are not shown
function listOf(auditRows, logEvents, fromMs, toMs) {
    const inside = (ms) => Number.isFinite(ms) && ms >= fromMs && ms <= toMs;
    const rows = [];
    for (const row of auditRows || []) {
        const ms = new Date(row.created_at).getTime();
        if (!inside(ms) || isNoise(String(row.action || ''))) continue;
        // a fix the kiosk ran by itself, and the checks after a fix, have no admin behind them
        const by = /^AIOPS_INCIDENT_FIX_(AUTO|VERIFIED|NOT_VERIFIED)$/.test(String(row.action)) ? '' : ` by ${row.admin_username || 'an admin'}`;
        rows.push({ ms, text: words(row.action) + by, tag: 'Admin actions', times: 1 });
    }
    const lines = new Map();
    for (const event of logEvents || []) {
        const ms = Date.parse(event.at);
        if (!inside(ms)) continue;
        const text = withoutNames(firstLine(event.message)).slice(0, 200); // staff give this file to others
        const seen = lines.get(text);
        if (seen) { seen.times++; seen.ms = Math.max(seen.ms, ms); } else lines.set(text, { ms, text, tag: 'Server logs', times: 1 });
    }
    const newest = (list, max) => list.sort((a, b) => b.ms - a.ms).slice(0, max);
    const actions = newest(rows, MAX_ROWS);
    const logged = newest([...lines.values()], MAX_ROWS - actions.length);
    return {
        // the rows come newest first, so turned round the ones of the same second stand in the order they were made
        changes: [...actions, ...logged].reverse().sort((a, b) => a.ms - b.ms)
            .map((r) => ({ at: new Date(r.ms).toISOString(), text: r.times > 1 ? `${r.text} (${r.times} times)` : r.text, tag: r.tag })),
        leftOut: { actions: rows.length - actions.length, logs: lines.size - logged.length }
    };
}
const changesOf = (...args) => listOf(...args).changes;

// a hardware_samples row -> whole percentages, null for a part that was not read
function readingOf(row) {
    if (!row) return null;
    const pct = (v) => (v === null || v === undefined || !Number.isFinite(Number(v)) ? null : Math.round(Number(v)));
    return { at: new Date(row.sampled_at).toISOString(), cpu: pct(row.cpu_percent), memory: pct(row.memory_percent), gpu: pct(row.gpu_percent), disk: pct(row.disk_percent) };
}

const all = (sql, params) => new Promise((resolve, reject) => db().all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || []))));

// what the log lines can miss of the time between fromMs and toMs: the servers whose file is missing or could not be read,
// the time of the first line when older ones were left out (from), and of the last read when it was before toMs (until).
// See reach() in aiops/logReader.js. null when that is not known
function logsOf(reach, fromMs, toMs) {
    if (!reach) return null;
    const servers = (files) => files.map((file) => (/kiosk[^/\\]*$/.test(file) ? 'kiosk' : 'admin'));
    const iso = (ms, counts) => (ms !== null && counts ? new Date(ms).toISOString() : null);
    return { from: iso(reach.from, reach.from > fromMs), until: iso(reach.to, reach.to < toMs), missing: servers(reach.missing), unread: servers(reach.unread) };
}

// The waiting entries that are not among the rows of the table, as such rows. One row stands for one entry with the same
// action, admin and second, so two equal changes within a second stay two
function notAmong(rows, entries) {
    const keyOf = (action, who, at) => JSON.stringify([action, who, Math.floor(at / 1000)]);
    const there = rows.map((row) => keyOf(row.action, row.admin_username, new Date(row.created_at).getTime()));
    return entries.filter(({ action, username, at }) => {
        const i = there.indexOf(keyOf(action, username, at));
        if (i >= 0) there.splice(i, 1);
        return i < 0;
    }).map(({ action, username, at }) => ({ action, admin_username: username, created_at: at }));
}

// openedAt: when the incident opened; logEvents: the engine's saved warnings and errors. changes is null when the table
// cannot be read and no change waits, and readingFailed is true when that table cannot be read, so the page says so
// instead of "nothing changed" or "no reading was kept".
// waiting: what could not be read of the changes that wait on this PC, and only: true when the table could not be read
// allSince: from when on every change has a row (core/auditSince.js), null when that is not known
// notKept: which of the two sources no longer reaches back to those 30 minutes, with the days it is kept
async function fileFor(openedAt, logEvents, now = Date.now()) {
    const toMs = new Date(openedAt).getTime();
    if (!Number.isFinite(toMs)) throw new Error('the incident has no start time');
    const fromMs = toMs - BEFORE_MS;
    // before the table: an entry that lands in between is in both then, and never in none. One more than is shown, so the
    // page can say that there are more
    const { entries, more, ...waiting } = pendingAudit.between(fromMs, toMs, { max: MAX_ROWS + 1, wanted: (action) => !isNoise(action) });
    const [audit, samples] = await Promise.all([
        all('SELECT action, admin_username, created_at FROM audit_logs WHERE created_at >= ? AND created_at <= ? AND action NOT REGEXP ? ORDER BY created_at DESC LIMIT ?',
            [new Date(fromMs), new Date(toMs), NOISE_PATTERN, MAX_ACTIONS + 1]).catch(() => null),
        all('SELECT sampled_at, cpu_percent, memory_percent, gpu_percent, disk_percent FROM hardware_samples WHERE sampled_at >= ? AND sampled_at <= ? ORDER BY sampled_at DESC LIMIT 1', [new Date(toMs - READING_MS), new Date(toMs + 60 * 1000)]).catch(() => null)
    ]);
    const late = notAmong(audit || [], entries);
    return {
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
        ...(audit === null && !late.length ? { changes: null, leftOut: null } : listOf([...late, ...(audit || [])], logEvents, fromMs, toMs)),
        waiting: { ...waiting, only: audit === null },
        allSince: auditSince.allSince(),
        logs: logsOf(logEvents && logEvents.reach, fromMs, toMs),
        atLeast: more || (audit !== null && audit.length > MAX_ACTIONS),
        notKept: Object.fromEntries(Object.entries(KEPT_DAYS).filter(([, days]) => fromMs < now - days * DAY_MS)),
        reading: samples === null ? null : readingOf(samples[0]),
        readingFailed: samples === null
    };
}

module.exports = { fileFor, changesOf, readingOf, PLAIN, NOISE, BEFORE_MS };
// <Jun Kai end>
