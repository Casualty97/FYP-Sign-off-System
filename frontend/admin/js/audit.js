// Owner: shared. Previous team: none marked.
// Part 2/30 of the admin page: audit logs (load order in admin.html).
// ==================== 3. AUDIT LOGS MANAGEMENT ====================

// <Jun Kai start>
// The server searches, filters, sorts and counts the whole log (backend/features/admin/auditList.js) and gives the 50
// entries that the page shows. The page keeps no log of its own, so an old entry is found however many there are.
let auditShown = null; // the answer on the page: null before the first one and after one that failed
let auditAsk = null; // the newest question. The one before it is closed, so the server stops searching for it
let auditTimer = null;

function auditFilters() {
    const value = (id) => document.getElementById(id)?.value || '';
    return {
        search: value('audit-search-input'), action: value('filter-action'), user: value('filter-user'), target: value('filter-target-type'),
        ip: value('filter-ip'), from: value('filter-date-from'), to: value('filter-date-to')
    };
}

// upTo: the newest entry of the list whose page is turned, so an entry written meanwhile moves no entry to another page
async function loadAuditPage(page, upTo) {
    clearTimeout(auditTimer);
    auditAsk?.abort();
    const mine = auditAsk = new AbortController();
    currentAuditPage = page;
    const list = document.getElementById('audit-logs-body'), held = list?.contains?.(document.activeElement); // the keyboard is on Try again
    showAuditLoading();
    const params = new URLSearchParams({ list: 1, limit: auditLogsPerPage, offset: (page - 1) * auditLogsPerPage, order: currentSortDirection });
    for (const [name, value] of Object.entries(auditFilters())) if (value) params.set(name, value);
    if (upTo !== undefined) params.set('upTo', upTo);
    let answer = null, why = '';
    try {
        const response = await fetch(`/api/admin/audit-logs?${params}`, { signal: mine.signal });
        const data = await response.json().catch(() => ({}));
        if (response.ok && data.success) answer = data;
        else why = data.error || `the server answered with status ${response.status}`;
    } catch {
        why = 'the server does not answer';
    }
    if (mine.signal.aborted) return; // an older answer changes nothing
    if (answer && page > 1 && !answer.logs.length) return loadAuditPage(1); // the clean up of old entries took this page away
    auditShown = answer;
    document.getElementById('audit-logs-body')?.removeAttribute('aria-busy');
    if (!answer) showAuditLoadError(why);
    else {
        populateUserFilter(answer.users);
        updateAuditTable();
        updateAuditPagination();
    }
    if (held) (list.querySelector('[role="alert"] button') || document.getElementById('audit-search-input'))?.focus({ preventScroll: true });
}

function loadAuditLogs() {
    prepareAuditFilterBar();
    showAuditFilterState(); // a browser can put the filters of before a refresh back
    return loadAuditPage(1);
}

// Runs at every change of a filter. A word is asked for once the typing stops for a quarter of a second
function filterAuditLogs() {
    showAuditFilterState();
    auditAsk?.abort(); // its answer belongs to the filters before
    showAuditLoading();
    for (const id of ['prev-audit-btn', 'next-audit-btn']) document.getElementById(id).disabled = true;
    clearTimeout(auditTimer);
    auditTimer = setTimeout(() => loadAuditPage(1), 250);
}

// the entries of the answer before stay readable but dimmed, because they do not fit the filters any more
function showAuditLoading() {
    const body = document.getElementById('audit-logs-body');
    if (body && auditShown) body.setAttribute('aria-busy', 'true');
    else if (body) body.innerHTML = '<p class="ui-empty audit-empty">Loading the audit log</p>';
    document.getElementById('audit-page-info').textContent = 'Loading';
}

function updateAuditPagination() {
    const { total, all, offset, logs } = auditShown;
    const filtered = total !== all ? ` (${all} in total)` : '';
    document.getElementById('audit-page-info').textContent = total > 0 ? `Showing ${offset + 1} to ${offset + logs.length} of ${total}${filtered}` : 'Nothing to show';
    document.getElementById('prev-audit-btn').disabled = offset === 0;
    document.getElementById('next-audit-btn').disabled = offset + logs.length >= total;
}

function turnAuditPage(step) {
    const page = currentAuditPage + step;
    if (auditShown && page > 0 && (page - 1) * auditLogsPerPage < auditShown.total) loadAuditPage(page, auditShown.upTo);
}
function prevAuditPage() { turnAuditPage(-1); }
function nextAuditPage() { turnAuditPage(1); }

// every name that is in the log
function populateUserFilter(names) {
    const select = document.getElementById('filter-user');
    if (!select) return;
    const chosen = select.value; // kept when the list is loaded again
    select.innerHTML = '<option value="">Admin: any</option>';
    for (const name of names) select.appendChild(Object.assign(document.createElement('option'), { value: name, textContent: name }));
    if (names.includes(chosen)) select.value = chosen;
}
// <Jun Kai end>

// <Jun Kai start> Audit Logs B (admin redesign): the events of each day under a day heading, one short sentence per
// event. The day, the heading and the time all use Singapore time, the same as the date presets.
const AUDIT_ZONE = 'Asia/Singapore';
const AUDIT_AVATAR_HUES = [220, 262, 330, 12, 28, 160, 190, 290];
// one formatter for every row: making a new one per row was slow on a list of thousands
const AUDIT_DAY_FORMAT = new Intl.DateTimeFormat('en-CA', { timeZone: AUDIT_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' });

// What each action the server writes means, said as the rest of a sentence after the username.
// {id} becomes "#" and the record number, {n} the number of records, {name} the setting the row is about, "{text}" the
// name of a policy, a tablet or an asset as it was typed (left out when the row has none).
// An action that is not in this list (an old row, or one from a newer branch) shows only its code and target.
const AUDIT_SENTENCES = {
    LOGIN: 'signed in',
    LOGOUT: 'signed out',
    LOGIN_FAILED: 'failed to sign in',
    LOGIN_LOCKED: 'was locked out after too many failed sign ins',
    PASSWORD_VERIFY_FAILED: 'typed a wrong password when asked to confirm an action',
    PASSWORD_RESET_REQUESTED: 'asked for a password reset code by email',
    PASSWORD_RESET_DONE: 'set a new password with a reset code or link',
    PASSWORD_RESET_CODE_WRONG: 'typed a wrong password reset code',
    PASSWORD_RESET_LIMITED: 'asked for too many password reset emails (none was sent)',
    PASSWORD_RESET_EMAIL_FAILED: 'asked for a password reset, but the email could not be sent',
    ADMIN_IDLE_SIGNOUT_UPDATE: 'changed the idle sign out setting',
    ADD_USER: 'added a user {id}',
    EDIT_USER: 'edited user {id}',
    DELETE_USER: 'deleted user {id}',
    RESTORE_USER: 'restored user {id}',
    PERMANENT_DELETE_USER: 'permanently deleted user {id}',
    DELETE_FEEDBACK: 'deleted feedback {id}',
    DELETE_FEEDBACK_DENIED: 'was not allowed to delete feedback {id}',
    VIEW_ENCRYPTED_EMAIL: 'viewed the email of feedback {id}',
    DECRYPT_EMAIL_DENIED: 'was not allowed to view the email of feedback {id}',
    // these rows are written when the download starts, and before 25 Dec 2026 also for a wrong password
    DOWNLOAD_EXCEL: 'asked for the feedback as a spreadsheet',
    DOWNLOAD_ARCHIVE_EXCEL: 'asked for the archived feedback as a spreadsheet',
    DOWNLOAD_PHOTOS: 'asked for the visitor photos',
    DELETE_ARCHIVE_SELECTED: 'deleted {n} selected archived records',
    DELETE_ARCHIVE_FAILED: 'tried to delete selected archived records, but it failed',
    DELETE_ARCHIVE_BY_DATE: 'deleted {n} archived records by date',
    DELETE_ARCHIVE_BY_DATE_FAILED: 'tried to delete archived records by date, but it failed',
    ARCHIVE_BULK_DECRYPT: 'decrypted {n} archived emails',
    ARCHIVE_BULK_DECRYPT_FAILED: 'tried to decrypt the archived emails, but it failed',
    ARCHIVE_PHOTOS_DOWNLOAD: 'downloaded {n} archived photos',
    EDIT_LOST_FOUND_REPORT: 'updated Lost & Found report {id}',
    REOPEN_LOST_FOUND_REPORT: 'opened Lost & Found report {id} again',
    VIEW_LOST_FOUND_CONTACT: 'decrypted the contact of Lost & Found report {id}',
    DOWNLOAD_LOST_FOUND_CSV: 'exported {n} Lost & Found reports with their contacts',
    ADD_OVERLAY: 'added an overlay {id}',
    DELETE_OVERLAY: 'deleted overlay {id}',
    DELETE_QUESTION: 'deleted question {id}',
    ADD_QUESTION: 'added question {id}',
    EDIT_QUESTION: 'edited question {id} "{text}"', // <Jun Kai/> the text only when the words changed
    SAVE_THEME: 'saved theme {id}',
    UPDATE_THEME: 'updated theme {id}',
    ACTIVATE_THEME: 'switched to theme {id}',
    DEACTIVATE_ALL_THEMES: 'went back to the default theme',
    DELETE_THEME: 'deleted theme {id}',
    FORM_UI_UPDATED: 'changed the kiosk form settings',
    EMAIL_CONFIG_UPDATED: 'changed the mail account',
    ADD_VIP: 'added VIP {id}',
    DELETE_VIP: 'removed a VIP',
    PARAMETERS_UPDATED: 'changed the kiosk parameters',
    PARAMETERS_RESET: 'reset the kiosk parameters to the defaults',
    PARAMETER_TREE_UPDATED: 'changed the tree settings',
    PARAMETER_BACKGROUND_UPLOADED: 'uploaded a feedback page background',
    PARAMETER_LEAF_UPLOADED: 'uploaded a leaf picture',
    PARAMETER_LEAF_SELECTED: 'chose a leaf picture',
    PARAMETER_LEAF_REVERTED: 'went back to the default leaf picture',
    PARAMETER_VIP_LEAF_UPLOADED: 'uploaded a VIP leaf picture',
    PARAMETER_VIP_LEAF_SELECTED: 'chose a VIP leaf picture',
    PARAMETER_VIP_LEAF_REVERTED: 'went back to the default VIP leaf picture',
    PARAMETER_TREE_BACKGROUND_UPLOADED: 'uploaded a tree background',
    PARAMETER_TREE_BACKGROUND_SELECTED: 'chose a tree background',
    BADGE_EMAIL_TEMPLATES_UPDATED: 'updated the badge email templates',
    PARAMETER_TREE3D_MUSIC_UPLOADED: 'uploaded music for the 3D tree',
    PARAMETER_TREE3D_MUSIC_DELETED: 'deleted music of the 3D tree',
    PARAMETER_TREE_STYLE_CAPTURED: 'saved the pictures of a tree style',
    RETENTION_CLEANUP_RUN: 'started the data retention clean up',
    UPDATE_ARCHIVE_STATUS: 'ran the archive update ({n} feedback moved to the archive)',
    EDIT_FEEDBACK: 'edited feedback {id}',
    COUNTDOWN_UPDATED: 'set the countdown to {n} seconds',
    ANALYSIS_STORAGE_UPDATED: 'changed where the feedback analysis is kept ({name})',
    PLEDGE_TOPICS_UPDATED: 'saved the {n} pledge topics',
    APPROVE_PLEDGE: 'approved pledge {id}',
    REJECT_PLEDGE: 'rejected pledge {id}',
    HOLD_PLEDGE: 'put pledge {id} back to waiting for approval',
    SEND_TEST_EMAIL: 'sent a test email',
    SEND_VISITOR_EMAIL: 'sent a visitor the kiosk email by hand',
    RESEND_VISITOR_EMAIL: 'sent the email of feedback {id} again',
    RESEND_VISITOR_EMAIL_FAILED: 'tried to send the email of feedback {id} again, but nothing confirmed that it went out',
    RESEND_VISITOR_EMAIL_UNSURE: 'sent the email of feedback {id} again, but the answer of the mail server was lost',
    ADD_POLICY: 'added the operating hours policy "{text}"',
    EDIT_POLICY: 'edited the operating hours policy "{text}"',
    DELETE_POLICY: 'deleted the operating hours policy "{text}"',
    SWITCH_ON_POLICY: 'switched on the operating hours policy "{text}"',
    SWITCH_OFF_POLICY: 'switched off the operating hours policy "{text}"',
    REORDER_POLICIES: 'changed the order of the {n} operating hours policies',
    POLICIES_SAVED_AGAIN: 'saved the {n} operating hours policies again after their file was damaged or gone',
    ENABLE_ALL_POLICIES: 'switched on all {n} operating hours policies',
    DISABLE_ALL_POLICIES: 'switched off all {n} operating hours policies',
    UNDO_POLICY_CHANGE: 'took back an operating hours change',
    KEEP_POLICY_CHANGE: 'kept an operating hours change',
    SERVER_MODE_UPDATED: 'switched the kiosk to {name} mode',
    START_KIOSK: 'pressed Start kiosk',
    CLOSE_KIOSK: 'closed the kiosk page',
    HIBERNATE_PC: 'pressed Hibernate for the server PC',
    RESTART_SERVERS: 'pressed Restart application',
    HARDWARE_SETTINGS_UPDATE: 'changed the hardware settings',
    HARDWARE_FILE_SAVED_AGAIN: 'saved all hardware settings and alert lines again',
    ASSET_SETTINGS_UPDATE: 'changed the Bluetooth detection settings',
    SAVE_ASSET: 'saved the Bluetooth asset "{text}"',
    DELETE_ASSET: 'deleted the Bluetooth asset "{text}"',
    RENAME_TABLET: 'changed the name of the tablet "{text}"',
    DELETE_TABLET: 'removed the tablet "{text}" from System Health',
    VIEW_LAYOUT_DASHBOARD: 'changed the layout of their dashboard',
    VIEW_LAYOUT_HEALTH: 'changed which parts System Health shows them',
    AI_SETTING_ON: 'switched on {name}',
    AI_SETTING_OFF: 'switched off {name}',
    AI_ALL_OFF_NOT_SAVED: 'switched off all AI features, but it could not be saved',
    AIOPS_SETTINGS_UPDATE: 'changed the incident settings',
    AIOPS_FIXES_ON: 'switched on fix suggestions for incidents',
    AIOPS_FIXES_OFF: 'switched off fix suggestions for incidents',
    AIOPS_LOCAL_AI_ON: 'switched on the local AI for incidents',
    AIOPS_LOCAL_AI_OFF: 'switched off the local AI for incidents',
    AIOPS_FIX_MODE_ASK: 'set the {name} fix to ask first',
    AIOPS_FIX_MODE_DELAYED: 'set the {name} fix to ask first, then run by itself after a wait',
    AIOPS_FIX_MODE_AUTO: 'set the {name} fix to run automatically',
    AIOPS_INCIDENT_FIX: 'approved a fix for incident {id}',
    AIOPS_INCIDENT_FIX_AUTO: 'was due to run a fix for incident {id} by itself',
    // the lines of a fix do not say whether anything was started: the kiosk server can be running already
    AIOPS_INCIDENT_FIX_VERIFIED: 'asked for the fix on incident {id}, and the checks after that passed',
    AIOPS_INCIDENT_FIX_NOT_VERIFIED: 'asked for the fix on incident {id}, but the checks after that failed',
    AIOPS_INCIDENT_FIX_STOPPED: 'stopped running the fix on incident {id} by itself after 2 tries, so a person has to take over',
    AIOPS_INCIDENT_ACKNOWLEDGE: 'acknowledged incident {id}',
    AIOPS_INCIDENT_RESOLVE: 'resolved incident {id}',
    AIOPS_INCIDENT_VERDICT: 'gave a verdict on incident {id}',
    AIOPS_INCIDENT_GUIDE_CHECKS: 'ran the record checks of the step by step help for incident {id}',
    AIOPS_INCIDENT_GUIDE_ANSWER: 'answered a question of the step by step help for incident {id}',
    AIOPS_INCIDENT_GUIDE_RECHECK: 'checked the database again for incident {id}',
    AIOPS_TEST_INCIDENT: 'made test incident {id}',
    HARDWARE_ALERT_LINES_UPDATE: 'changed the hardware alert lines',
    HEALTH_SETTINGS_UPDATE: 'changed the System Health settings',
    DATA_EXPORT_UNLOCKED: 'unlocked Data Export',
    DATA_EXPORT_UNLOCK_FAILED: 'typed a wrong password to unlock Data Export',
    DATA_EXPORT_UNLOCK_DENIED: 'was not allowed to unlock Data Export',
    // written when the download starts. A second row, with _FAILED behind it, says that the whole file did not go out
    DATA_EXPORT_FEEDBACK_FULL: 'asked for all feedback',
    DATA_EXPORT_FEEDBACK_NOT_ARCHIVED: 'asked for the feedback that is not archived',
    DATA_EXPORT_FEEDBACK_ARCHIVED: 'asked for the archived feedback',
    DATA_EXPORT_PHOTOS_ALL: 'asked for all photos',
    DATA_EXPORT_PHOTOS_NOT_ARCHIVED: 'asked for the photos that are not archived',
    DATA_EXPORT_PHOTOS_ARCHIVED: 'asked for the archived photos',
    DATA_EXPORT_AUDIT_LOG: 'asked for the audit log',
    DATA_EXPORT_SCHOOL_IMPACT_CSV: 'asked for the school impact report as CSV',
    DATA_EXPORT_SCHOOL_IMPACT_PDF: 'asked for the school impact report as PDF',
    VISITOR_ARCHIVE_SETTINGS: 'changed the Visitor Data Archive settings',
    VISITOR_ARCHIVE_UNLOCK: 'unlocked the Visitor Data Archive',
    VISITOR_ARCHIVE_UNLOCK_FAILED: 'typed a wrong Visitor Data Archive password',
    VISITOR_ARCHIVE_RUN: 'made a visitor archive (run {id})',
    VISITOR_ARCHIVE_AUTO: 'made a visitor archive by itself (run {id})',
    VISITOR_ARCHIVE_DOWNLOAD: 'downloaded visitor archive {id}',
    VISITOR_ARCHIVE_DECRYPT: 'decrypted visitor archive {id}',
    VISITOR_ARCHIVE_DELETE_FILE: 'deleted the file of visitor archive {id}',
    VISITOR_ARCHIVE_FILE_GONE: 'said that the unfinished file of visitor archive {id} is gone', // <Jun Kai/>
    VISITOR_ARCHIVE_DELETE_PHOTOS_STARTED: 'started to delete photos that belong to no submission ({name})',
    VISITOR_ARCHIVE_DELETE_PHOTOS: 'deleted photos that belong to no submission ({name})',
    VISITOR_ARCHIVE_EXPIRE: 'removed expired visitor archive {id}',
};
// names for the {name} part, taken from the end of the target ("ai_settings:translate")
const AUDIT_NAMES = { all: 'all AI features', reportModels: 'the Feedback Reports AI', pledgeCheck: 'the pledge check', translate: 'Translate', incidentAdvisor: 'the incident advisor', 'start-kiosk': 'Start kiosk' };

// the target as stored, made readable: "visitor_archive:settings" becomes "visitor archive: settings", an id adds "#12"
function auditTargetText(log) {
    const type = String(log.target_type || '').replace(/_/g, ' ').replace(/:/g, ': ');
    const id = log.target_id !== null && log.target_id !== undefined ? `#${log.target_id}` : '';
    return [type, id].filter(Boolean).join(' ');
}

// { text, known }: the sentence for a known action, or for an unknown one the target only. Plain text, not escaped.
function auditSentence(log) {
    const download = /^(DATA_EXPORT_\w+|VISITOR_ARCHIVE_DOWNLOAD)_FAILED$/.exec(log.action);
    const template = AUDIT_SENTENCES[log.action] || (download && AUDIT_SENTENCES[download[1]] && `${AUDIT_SENTENCES[download[1]]}, but the whole file did not go out`);
    if (!template) return { text: auditTargetText(log), known: false };
    const hasId = log.target_id !== null && log.target_id !== undefined;
    const name = String(log.target_type || '').split(':')[1] || '';
    const typed = String(log.target_type || '').split(':').slice(1).join(':');
    const text = template
        .replace(/ \{id\}/g, hasId ? ` #${log.target_id}` : '')
        .replace(/\{n\} /g, hasId ? `${log.target_id} ` : '')
        .replace(/\{name\}/g, AUDIT_NAMES[name] || name.replace(/[-_.]/g, ' ') || 'a setting')
        .replace(/ "\{text\}"/g, () => (typed ? ` "${typed}"` : ''));
    // a delete whose photo stayed: "feedback:1 photo not deleted (EBUSY)", an archive: "visitor_archive:records kept"
    const more = /^(\d+ photos? not deleted |not known if deleted$|records (deleted|kept)$)/.test(name) ? `, ${name}` : '';
    // a question with answers: "question:turned off, its answers are kept"
    if (name.startsWith('turned off, ')) return { text: text.replace('deleted', 'turned off') + name.slice('turned off'.length), known: true };
    return { text: (name.startsWith('not known') ? text.replace('deleted', 'tried to delete') : text) + more, known: true };
}

// tag colour: amber for refusals and failures, red for deletes, green for adds, purple for downloads, exports and
// decrypts, grey for sign in and out, blue for every other change
function auditTone(action) {
    const a = String(action || '');
    if (/FAILED|DENIED|_LOCKED$|_WRONG$|_LIMITED$/.test(a)) return 'amber'; // _LOCKED at the end only: DATA_EXPORT_UNLOCKED is not a refusal
    if (/DELETE|EXPIRE/.test(a)) return 'red';
    if (/^ADD_|^SAVE_|UPLOADED|^RESTORE_|^CREATE_/.test(a)) return 'green';
    if (/DOWNLOAD|EXPORT|DECRYPT|VIEW_(?!LAYOUT_)|UNLOCK|ARCHIVE_RUN|ARCHIVE_AUTO/.test(a)) return 'purple';
    if (/^LOGIN$|^LOGOUT$/.test(a)) return 'grey';
    return 'blue';
}

function auditDate(log) {
    const date = new Date(log.created_at || NaN); // an entry without a time is not one of 1970
    return Number.isNaN(date.getTime()) ? null : date;
}

// "2026-11-26" for the Singapore calendar day of a date, "unknown" for a row without a usable time
function auditDayKey(date) {
    if (!date) return 'unknown';
    return AUDIT_DAY_FORMAT.format(date);
}

function auditDayLabel(key, count, continued) {
    const events = `${count} ${count === 1 ? 'event' : 'events'}${continued ? ', continued from the last page' : ''}`;
    if (key === 'unknown') return `Unknown date · ${events}`;
    const today = auditDayKey(new Date());
    const yesterday = auditDayKey(new Date(Date.now() - 24 * 60 * 60 * 1000));
    const long = new Date(`${key}T12:00:00+08:00`).toLocaleDateString('en-SG', {
        timeZone: AUDIT_ZONE, weekday: 'long', day: 'numeric', month: 'long', ...(key.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
    });
    const name = key === today ? `Today · ${long}` : key === yesterday ? `Yesterday · ${long}` : long;
    return `${name} · ${events}`;
}

function auditInitials(name) {
    const parts = String(name).split(/[^A-Za-z0-9]+/).filter(Boolean);
    const letters = parts.length > 1 ? parts[0][0] + parts[1][0] : (parts[0] || '?').slice(0, 2);
    return letters.toUpperCase();
}

function auditHue(name) {
    let hash = 7;
    for (const ch of String(name)) hash = (hash * 31 + ch.charCodeAt(0)) >>> 0;
    return AUDIT_AVATAR_HUES[hash % AUDIT_AVATAR_HUES.length];
}

function auditRow(log) {
    const who = log.admin_username || 'unknown';
    const { text, known } = auditSentence(log);
    const date = auditDate(log);
    const time = date ? date.toLocaleTimeString('en-SG', { timeZone: AUDIT_ZONE, hour: 'numeric', minute: '2-digit', second: '2-digit' }) : '';
    const action = log.action || 'UNKNOWN';
    const target = !known && text ? ` <span class="audit-target">${escapeHtml(text)}</span>` : '';
    return `<li class="audit-row">
        <span class="ui-avatar" style="--ui-hue: ${auditHue(who)}" aria-hidden="true">${escapeHtml(auditInitials(who))}</span>
        <span class="audit-what"><b class="audit-who" title="${escapeHtml(who)}">${escapeHtml(who)}</b> ${known ? escapeHtml(text) + ' ' : ''}<span class="ui-tag is-${auditTone(action)}">${escapeHtml(action)}</span>${target}</span>
        <span class="audit-ip">${escapeHtml(log.ip_address || '')}</span>
        <time class="audit-time"${date ? ` datetime="${date.toISOString()}"` : ''}>${escapeHtml(time)}</time>
    </li>`;
}

// Draws one page of events (50) under day headings. A heading counts the events of that day in the whole filtered
// list, so a day that runs over two pages still shows its full count.
function updateAuditTable() {
    const { logs, all, days, dayBefore } = auditShown;
    const body = document.getElementById('audit-logs-body');
    if (!body) return;

    if (logs.length === 0) {
        body.innerHTML = all === 0
            ? '<p class="ui-empty audit-empty">No audit logs have been recorded yet.</p>'
            : '<p class="ui-empty audit-empty">No audit logs match these filters. <button type="button" class="ui-link" onclick="clearAllFilters()">Clear filters</button></p>';
        return;
    }

    let html = '';
    let openDay = null;
    for (const log of logs) {
        const key = auditDayKey(auditDate(log));
        if (key !== openDay) {
            if (openDay !== null) html += '</ul>';
            html += `<h3 class="audit-day">${escapeHtml(auditDayLabel(key, days[key] || 0, openDay === null && key === dayBefore))}</h3><ul class="audit-list">`;
            openDay = key;
        }
        html += auditRow(log);
    }
    body.innerHTML = html + '</ul>';
}

// Shows which filters are set: a set filter is tinted, the date chip names its range, and Clear filters appears
function showAuditFilterState() {
    const value = (id) => document.getElementById(id)?.value || '';
    const anySet = ['audit-search-input', 'filter-action', 'filter-user', 'filter-target-type', 'filter-ip', 'filter-date-from', 'filter-date-to'].some((id) => value(id) !== '');
    const clear = document.getElementById('audit-clear-filters');
    if (clear) clear.hidden = !anySet;
    for (const id of ['filter-action', 'filter-user', 'filter-target-type', 'filter-ip']) {
        document.getElementById(id)?.classList.toggle('is-set', value(id) !== '');
    }
    const from = value('filter-date-from');
    const to = value('filter-date-to');
    const day = (text) => new Date(text + 'T00:00:00').toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric' });
    const label = document.getElementById('audit-date-label');
    if (label) label.textContent = from && to ? (from === to ? day(from) : `${day(from)} to ${day(to)}`) : from ? `From ${day(from)}` : to ? `Until ${day(to)}` : 'Any date';
    document.getElementById('audit-date-button')?.classList.toggle('is-set', !!(from || to));
}

// the Order chip: the timeline has no columns to sort, so it sorts by time only, newest or oldest first
function setAuditOrder(direction) {
    currentSortDirection = direction === 'asc' ? 'asc' : 'desc';
    filterAuditLogs();
}

// a load that failed says so, with a button to try again, instead of an empty list
function showAuditLoadError(message) {
    const body = document.getElementById('audit-logs-body');
    if (body) body.innerHTML = `<p class="ui-empty audit-empty audit-error" role="alert">Could not load the audit log: ${escapeHtml(String(message || 'no answer').replace(/\.$/, ''))}. <button type="button" class="ui-link" onclick="loadAuditPage(${currentAuditPage})">Try again</button></p>`;
    const info = document.getElementById('audit-page-info');
    if (info) info.textContent = 'Not loaded';
    for (const id of ['prev-audit-btn', 'next-audit-btn']) {
        const button = document.getElementById(id);
        if (button) button.disabled = true;
    }
}

// "Any date" in the date pop-up
function clearAuditDates() {
    for (const id of ['filter-date-from', 'filter-date-to']) {
        const input = document.getElementById(id);
        if (input) input.value = '';
    }
    filterAuditLogs();
}

// once, the first time the page loads: the search, calendar and refresh icons of the filter bar, and the date
// filter's small window opening under its chip (the same as on the Feedback list)
let auditFilterBarReady = false;
function prepareAuditFilterBar() {
    if (auditFilterBarReady) return;
    auditFilterBarReady = true;
    document.querySelectorAll('#audit-page [data-fb-icon]').forEach((slot) => {
        slot.innerHTML = uiIcon(slot.dataset.fbIcon, slot.tagName === 'BUTTON' ? 15 : 14);
    });
    const pop = document.getElementById('audit-date-pop');
    const chip = document.getElementById('audit-date-button');
    if (pop && chip) pop.addEventListener('toggle', (event) => {
        if (event.newState !== 'open') return;
        uiPlaceUnder(pop, chip);
    });
}

// The server looks for a typed word in these sentences too (backend/features/admin/auditList.js)
/* global module */
if (typeof module === 'object') module.exports = { auditSentence };
// <Jun Kai end>
