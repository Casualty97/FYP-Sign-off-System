// Owner: Role 3, Jun Kai.
// The incidents the anomaly detection opened: this file loads them, keeps the chosen incident's story fresh and sends
// what an admin does (ask the AI adviser, approve a fix, false alarm). The Maintenance & Diagnostics page draws them
// in its fault panel, its "What happened" list and the incident file (maintenanceIncidents.js). The settings open in
// a drawer; a fix asks once more in a dialog. The list refreshes every 30 seconds while the page is open.
// Elsewhere: the count in the sidebar (every page), a short summary under System Health's status line, and a notice
// on Hardware while a CPU, memory, GPU or disk incident is open; each opens the page at that incident.
// <Jun Kai start>
let incidentsStatus = null;          // the last answer of GET /status
let incidentsList = [];              // the last answer of GET /incidents?status=all
let incidentsError = null;           // message of the last failed load, cleared by the next good one
let incidentsErrorStatus = null;     // its HTTP status, or null with no answer at all (the database panel reads it)
let incidentsLoading = 0;            // the number of the question (incidentsAsked) that runs now, or 0
let incidentsReloadQueued = false;
let incidentsLoadedAt = 0;
let incidentsSelected = null;        // id of the incident in the detail panel (a string), or null
let incidentsAdvisorOn = false; // until the server has said so: a page that does not know offers no AI
let incidentsAdviceTimer = null;     // refreshes every 5 s while an advice is being prepared
let incidentsFixTimer = null;        // refreshes every 4 s while a fix is starting
let incidentsSettingsBusy = false;
let incidentsSettingsData = null;    // the last answer of GET /settings, for the drawer
let incidentsDrawerDirty = false;
let incidentsDrawerSnapshot = '';   // the drawer's values as they were loaded
let incidentsApproveFor = null;      // { id, fix, test } waiting in the approve dialog
const incidentsJson = new Map();     // id -> the list entry as last loaded; a change reloads its story
const incidentsDetail = new Map();   // id -> { data } or { error } from GET /incidents/:id
const incidentsDetailStale = new Set();
const incidentsDetailLoading = new Set();
const incidentsBusiest = new Map();  // 'cpu' | 'memory' -> { at, list } | { at, error } | { loading }
const incidentsBusiestFor = new Set(); // incidents whose busiest list was asked for since they were chosen
const incidentsDrawn = new WeakMap(); // element -> its HTML as last drawn
// The list holds the open incidents and every incident that closed in the past 8 days (the timeline shows 7 days from
// a 3 hour block edge, so 8 covers it), up to the server's maximum of 500. A full list is cut, and the timeline says so.
const INCIDENTS_LIST_LIMIT = 500;
const INCIDENTS_LIST_DAYS = 8;
const incidentsListUrl = (now) => '/api/admin/aiops/incidents?status=all&limit=' + INCIDENTS_LIST_LIMIT +
    '&since=' + encodeURIComponent(new Date(now - INCIDENTS_LIST_DAYS * 86400000).toISOString());

const INCIDENT_SEVERITY = { critical: { tone: 'down', label: 'Fault' }, warn: { tone: 'warn', label: 'Needs a look' }, info: { tone: 'info', label: 'Info' } };
const INCIDENT_DETECTOR_LABEL = {
    spike: 'Sudden spikes', timeOfDay: 'Unusual for the time of day', drift: 'Slow creep', disk: 'Disk filling up',
    services: 'Services down or slow', tablets: 'Named tablets offline', logs: 'Server errors', path: 'Visitor path check', test: 'Test'
};
const INCIDENT_PATH_STEP_LABEL = { start: 'Start screen', db: 'Database', questions: 'Questions', save: 'Saving a sign off', wall: 'Wall screen' };
const INCIDENT_LIKELY = { high: 'Most likely', medium: 'Possible', low: 'Less likely' };
const INCIDENT_SENSITIVITY = ['Very low', 'Low', 'Normal', 'High', 'Very high'];
const INCIDENT_METRIC_LABEL = { cpu: 'CPU', memory: 'Memory', gpu: 'GPU', disk: 'Disk' };
const INCIDENT_SERVICE_LABEL = { kiosk: 'Kiosk server', database: 'Database', email: 'Mail login' };
const INCIDENT_PROCESS_LABEL = { server: 'the admin server', kiosk: 'the kiosk server' };
const INCIDENT_VALUE_LABEL = { seconds_ago: 'Offline for', template: 'Times seen', errors: 'Errors', disk: 'Used', database_latency: 'Answer time' };
const INCIDENT_FIX_DONE = { 'start-kiosk': 'start the kiosk server' };
// {wait} is the "Ask, then automatic" wait from the settings
const INCIDENT_MODE_SHORT = { ask: 'Ask first', delayed: 'Auto after {wait}', auto: 'Automatic' };
const INCIDENT_MODE_SENTENCE = {
    ask: 'Waits for a System Admin to press Approve on the incident.',
    delayed: 'Waits for an approval. If nobody approves within {wait} of the incident opening or opening again, it runs by itself. Acknowledge stops the countdown.',
    auto: 'Runs by itself as soon as the incident opens, at most once every 10 minutes, and never while the policies keep the kiosk off.'
};
const INCIDENT_RANK = { critical: 0, warn: 1, info: 2 };
const INCIDENT_FIELD_ID = { enabled: 'incidents-enabled', learnFromVerdicts: 'incidents-learn', offerFixes: 'incidents-offer-fixes', faultEmails: 'incidents-fault-emails', quietHours: 'incidents-quiet', intervalSeconds: 'incidents-interval', retentionDays: 'incidents-retention', keepIncidentsDays: 'incidents-keep', clearAfterMinutes: 'incidents-clear-after', cooldownMinutes: 'incidents-cooldown', healthEverySeconds: 'incidents-health-every', pathCheckEverySeconds: 'incidents-path-every', fixDelayMinutes: 'incidents-fix-delay', learnStreak: 'incidents-learn-streak', learnMaxSteps: 'incidents-learn-steps', learnWindowDays: 'incidents-learn-window', itName: 'incidents-it-name', itReach: 'incidents-it-reach' };
// the Advanced fold: [settings key, its list, how a value reads when it is not one of the list's choices]
const INCIDENT_ADVANCED = [
    ['clearAfterMinutes', 'incidents-clear-after', (v) => incidentWait(v)],
    ['cooldownMinutes', 'incidents-cooldown', (v) => (Number(v) === 0 ? 'Never' : incidentWait(v))],
    ['healthEverySeconds', 'incidents-health-every', (v) => (v % 60 ? `${v} s` : incidentWait(v / 60))],
    ['pathCheckEverySeconds', 'incidents-path-every', (v) => (v % 60 ? `${v} s` : incidentWait(v / 60))],
    ['fixDelayMinutes', 'incidents-fix-delay', (v) => incidentWait(v)],
    ['learnStreak', 'incidents-learn-streak', (v) => `${v} answers`],
    ['learnMaxSteps', 'incidents-learn-steps', (v) => `${v} step${Number(v) === 1 ? '' : 's'}`],
    ['learnWindowDays', 'incidents-learn-window', (v) => `${v} days`]
];
const INCIDENT_TEXTS = ['itName', 'itReach']; // the settings that are typed, not chosen
const INCIDENT_FRESH_MS = 5000;      // a load this recent is not repeated (health.js asks more than once per cycle)
const INCIDENT_BUSIEST_FRESH_MS = 60 * 1000;

const incidentIsNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const incidentIsOpen = (incident) => incident.status === 'open' || incident.status === 'acknowledged';
const incidentMs = (iso) => { const t = new Date(iso || '').getTime(); return Number.isNaN(t) ? null : t; };
const incidentDetectorOn = (d) => d.enabled !== false && d.state !== 'off';
const incidentFind = (id) => incidentsList.find((i) => String(i.id) === String(id)) || null;
// the incidents show on the Maintenance & Diagnostics page
const incidentsPageOpen = () => { const page = document.getElementById('maintenance-page'); return !!(page && page.classList.contains('active')); };

// ---- words and numbers ----

// Server log lines quoted in an incident keep their words but not the emoji some old console messages carry
function incidentText(text) {
    return String(text === null || text === undefined ? '' : text).replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]+\s*/gu, '').replace(/ {2,}/g, ' ').trim();
}

function incidentWords(key) {
    const words = String(key || '').replace(/([A-Z])/g, ' $1').replace(/[_-]+/g, ' ').trim().toLowerCase();
    return words.charAt(0).toUpperCase() + words.slice(1);
}

function incidentJoin(parts) {
    if (parts.length < 2) return parts.join('');
    return `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}

function incidentNumber(value) {
    const n = Number(value);
    if (!Number.isFinite(n)) return '';
    return (Math.abs(n) >= 100 ? Math.round(n) : Math.round(n * 10) / 10).toLocaleString('en-SG');
}

function incidentWithUnit(value, unit) {
    const text = incidentNumber(value);
    return text && unit ? `${text} ${unit}` : text;
}

function incidentDuration(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    const unit = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
    if (s < 90) return unit(Math.round(s), 'second');
    if (s < 5400) return unit(Math.round(s / 60), 'minute');
    if (s < 172800) return unit(Math.round(s / 3600), 'hour');
    return unit(Math.round(s / 86400), 'day');
}

// a wait set in minutes: "5 min" / "5 minutes", "1 h" / "1 hour"
function incidentWait(minutes, long = false) {
    const m = Math.max(0, Number(minutes) || 0);
    if (m >= 60 && m % 60 === 0) {
        const h = m / 60;
        return long ? `${h} hour${h === 1 ? '' : 's'}` : `${h} h`;
    }
    return long ? `${m} minute${m === 1 ? '' : 's'}` : `${m} min`;
}

function incidentModeText(table, mode, minutes) {
    return String(table[mode] || '').replace('{wait}', incidentWait(Number(minutes) || 5, table === INCIDENT_MODE_SENTENCE));
}

// "45 s", "5 min", "9 h", "6 days"
function incidentShort(seconds) {
    const s = Math.max(0, Number(seconds) || 0);
    if (s < 90) return `${Math.round(s)} s`;
    if (s < 5400) return `${Math.round(s / 60)} min`;
    if (s < 172800) return `${Math.round(s / 3600)} h`;
    const d = Math.round(s / 86400);
    return `${d} day${d === 1 ? '' : 's'}`;
}

// how long a database outage was, as its title counts it ("Database down for about 3 minutes" gives "about 3 min"), so that one
// outage never has two lengths on a page. '' when the title names none
function incidentLasted(incident) {
    const [, length = ''] = / for ((?:about |less than ).+|\d.*)$/.exec(String((incident && incident.title) || '')) || [];
    return length.replace(/(\d) minutes?/g, '$1 min').replace(/(\d) hours?/g, '$1 h');
}

function incidentMb(mb) {
    const n = Number(mb) || 0;
    return n >= 1024 ? `${(n / 1024).toFixed(1)} GB` : `${Math.round(n)} MB`;
}

function incidentClock(iso) {
    const t = incidentMs(iso);
    return t === null ? '–' : new Date(t).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });
}

function incidentStamp(iso) {
    const t = incidentMs(iso);
    return t === null ? '–' : `${new Date(t).toLocaleDateString('en-SG', { day: 'numeric', month: 'short' })} ${incidentClock(iso)}`;
}

// how long an open incident has been going: "just now", "25 min", "3 h", "2 days"
function incidentAge(iso, nowMs) {
    const t = incidentMs(iso);
    if (t === null) return '';
    const s = Math.max(0, (nowMs - t) / 1000);
    return s < 90 ? 'just now' : incidentShort(s);
}

// "5 min ago", "3 h ago", "yesterday", "4 days ago"
function incidentAgoText(iso, nowMs) {
    const t = incidentMs(iso);
    if (t === null) return '';
    const s = Math.max(0, (nowMs - t) / 1000);
    if (s < 90) return 'just now';
    if (s < 5400) return `${Math.round(s / 60)} min ago`;
    if (s < 86400) return `${Math.round(s / 3600)} h ago`;
    const startOfDay = (ms) => { const d = new Date(ms); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    const days = Math.round((startOfDay(nowMs) - startOfDay(t)) / 86400000);
    return days <= 1 ? 'yesterday' : `${days} days ago`;
}

function incidentDetectorLabel(key) {
    const known = ((incidentsStatus && incidentsStatus.detectors) || []).find((d) => d.key === key);
    return (known && known.label) || INCIDENT_DETECTOR_LABEL[key] || incidentWords(key || 'detector');
}

function incidentsIsAdmin() {
    try { return sessionStorage.getItem('userRole') === 'system_admin'; } catch { return false; }
}

function incidentsUsername() {
    try { return sessionStorage.getItem('loggedUser') || 'you'; } catch { return 'you'; }
}

// GET by default; options make it a JSON request. Throws an Error with .status (and .field on a 400 from PUT /settings).
async function incidentsFetch(url, options) {
    const request = options ? { ...options, headers: { 'Content-Type': 'application/json', ...(options.headers || {}) } } : { cache: 'no-store' };
    const response = await fetch(url, request);
    let data = null;
    try { data = await response.json(); } catch { data = null; }
    if (!response.ok || !data || !data.success) {
        const error = new Error((data && data.error) || `Request failed (${response.status})`);
        error.status = response.status;
        if (data && data.field) error.field = data.field;
        throw error;
    }
    return data;
}

// Puts html into the element only when it changed, so a refresh leaves focus and hover alone
function incidentsPut(el, html) {
    if (!el || incidentsDrawn.get(el) === html) return;
    incidentsDrawn.set(el, html);
    el.innerHTML = html;
}

// ---- what is being watched ----

// How many tablets have a name: from the detector status, else the Tablets check on this page
function incidentsNamedTablets(status) {
    if (status.data && incidentIsNumber(status.data.namedTablets)) return status.data.namedTablets;
    const check = typeof healthTabletCheck === 'function' ? healthTabletCheck() : null;
    const devices = check && check.detail && Array.isArray(check.detail.devices) ? check.detail.devices : null;
    return devices ? devices.filter((d) => d.name).length : null;
}

function incidentsWatchingText(status, namedTablets) {
    const on = new Set((status.detectors || []).filter(incidentDetectorOn).map((d) => d.key));
    const parts = [];
    const hardware = ['spike', 'timeOfDay', 'drift'].some((key) => on.has(key));
    if (hardware && on.has('disk')) parts.push('CPU, memory, GPU and disk');
    else if (hardware) parts.push('CPU, memory and GPU');
    else if (on.has('disk')) parts.push('disk');
    if (on.has('services')) parts.push('3 services');
    if (on.has('tablets')) {
        if (namedTablets === 0) parts.push('no named tablet yet (name one in the Tablets panel to watch it)');
        else if (namedTablets === null || namedTablets === undefined) parts.push('the named tablets');
        else parts.push(`${namedTablets} named tablet${namedTablets === 1 ? '' : 's'}`);
    }
    if (on.has('logs')) parts.push('the server logs');
    if (on.has('path')) parts.push('the visitor path');
    if (!parts.length) return 'Every detector is switched off. Open Settings to choose what to watch.';
    return `Watching ${incidentJoin(parts)}.`;
}

// ---- the order of the incidents ----

// Critical first, then attention, then info; newest first. The order never depends on when an incident was last
// seen, so the rows stay where they are between refreshes.
function incidentOrder(a, b) {
    const rank = (i) => (INCIDENT_RANK[i.severity] === undefined ? 1 : INCIDENT_RANK[i.severity]);
    return rank(a) - rank(b) || (incidentMs(b.opened_at) || 0) - (incidentMs(a.opened_at) || 0) || Number(b.id) - Number(a.id);
}

// ---- the numbers of an incident ----

// The numbers that matter for each kind of incident, as up to four tiles. A resolved incident's numbers are from when
// it was open, so they lose "Worst so far" and the red (the page puts "At the time" above them).
function incidentFacts(incident) {
    const e = incident.evidence && typeof incident.evidence === 'object' ? incident.evidence : {};
    const unit = typeof e.unit === 'string' ? e.unit : '';
    const past = incident.status === 'resolved';
    const tiles = [];
    const add = (label, value, hint = '', tone = '') => { if (value !== '' && value !== null && value !== undefined) tiles.push({ label, value: String(value), hint, tone: past ? '' : tone }); };
    const metric = INCIDENT_METRIC_LABEL[e.metric] || 'Reading';
    // an open incident keeps its worst state, so its number is not the one of this moment
    const worst = past ? metric : `Worst ${/^[A-Z][a-z]/.test(metric) ? metric.toLowerCase() : metric} so far`;
    const spread = incidentIsNumber(e.spread) && e.spread > 0 ? `± ${incidentWithUnit(e.spread, unit)}` : '';
    switch (incident.detector) {
        case 'spike':
        case 'timeOfDay':
            if (incidentIsNumber(e.value)) add(worst, incidentWithUnit(e.value, unit));
            if (incidentIsNumber(e.baseline)) {
                if (e.baselineKind === 'climb') add('Before the climb', `about ${incidentWithUnit(e.baseline, unit)}`);
                else add(incident.detector === 'timeOfDay' && !e.sinceOpening ? 'Usually at this hour' : 'Usually', incidentWithUnit(e.baseline, unit), spread);
            }
            if (incidentIsNumber(e.z)) add('How far off', `${Math.abs(e.z) >= 10 ? Math.round(Math.abs(e.z)) : incidentNumber(Math.abs(e.z))}×`, 'its usual swing');
            if (incidentIsNumber(e.windowSeconds)) add('For', incidentShort(e.windowSeconds), incidentIsNumber(e.samples) && incidentIsNumber(e.above) ? `${e.above} of ${e.samples} readings` : '');
            break;
        case 'drift':
            if (incidentIsNumber(e.value)) add(worst, incidentWithUnit(incidentIsNumber(e.most) ? e.most : e.value, unit)); // most: of a disk, which is told anew at every check
            if (incidentIsNumber(e.slopePerHour)) add('Rose', `${e.slopePerHour} ${unit} an hour`); // a slow rise has two decimals
            if (incidentIsNumber(e.hours)) add('For', incidentShort(e.hours * 3600));
            // the level the climb started from, not the usual one
            if (incidentIsNumber(e.baseline)) add('Before the climb', `about ${incidentWithUnit(e.baseline, unit)}`);
            break;
        case 'disk':
            if (incidentIsNumber(e.value) && unit === 'GB') add('Used', `${incidentNumber(e.value)} GB`, incidentIsNumber(e.percent) && incidentIsNumber(e.totalGb) ? `${incidentNumber(e.percent)} % of ${incidentNumber(e.totalGb)} GB${e.most >= e.value + 1 ? `, at its fullest ${Math.round(e.most)} GB` : ''}` : '');
            else if (incidentIsNumber(e.percent)) add('Used', `${incidentNumber(e.percent)} %`);
            if (incidentIsNumber(e.gbPerDay)) add('Growth', e.gbPerDay < 0 ? 'None' : `${incidentNumber(e.gbPerDay)} GB a day`, (e.gbPerDay < 0 ? `the disk got emptier by ${incidentNumber(-e.gbPerDay)} GB a day ` : '') + (incidentIsNumber(e.spanDays) ? `over ${incidentNumber(e.spanDays)} days` : ''));
            if (e.fullIn) add('Full in', String(e.fullIn)); // the words of the disk forecast, an incident from before 28 Dec 2026 has only the days
            else if (incidentIsNumber(e.daysUntilFull)) add('Full in', `about ${incidentShort(e.daysUntilFull * 86400)}`);
            if (incidentIsNumber(e.totalGb) && incidentIsNumber(e.value) && unit === 'GB') add('Free', `${incidentNumber(e.totalGb - e.value)} GB`);
            break;
        case 'services': {
            const down = incident.kind === 'down' || e.status === 'down';
            // no answer came in time in at least one failed check: that was measured, it does not prove the database is down
            const late = incidentIsNumber(e.timedOut) || incidentIsNumber(e.noAnswer);
            if (down) add(INCIDENT_SERVICE_LABEL[incident.subject] || incidentWords(incident.subject || 'service'), late ? 'No answer' : 'Down', '', 'bad');
            else if (incidentIsNumber(e.value)) add('Answer time', incidentWithUnit(e.value, unit || 'ms'));
            if (!down && incidentIsNumber(e.baseline)) add('Usually', incidentWithUnit(e.baseline, unit || 'ms'), spread);
            // a database that came and went, or still does (comingAndGoing in aiops/incidents.js)
            if (down && incidentIsNumber(e.times)) {
                add('Did not answer', `${e.times} times`, e.awaySeconds ? `about ${incidentShort(e.awaySeconds)} together` : 'how long is not known');
                add('Since', incidentClock(e.since));
                if (e.until) add('Until', incidentClock(e.until));
                break;
            }
            // a database outage written when the database answered again (outage.js): how long, from when, until when
            if (down && e.until) {
                if (e.endKnown !== false && incidentIsNumber(e.minutes)) add(late ? 'No answer for' : 'Down for', incidentLasted(incident) || incidentShort(e.minutes * 60), incidentIsNumber(e.runs) ? `${e.runs} failed checks` : '');
                if (e.since) add('Since', incidentClock(e.since));
                add(e.endKnown === false ? 'Last failed check' : 'Until', incidentClock(e.until));
                if (e.endKnown === false && e.summary) add('Last answer', incidentText(e.summary));
                break;
            }
            if (!down && incidentIsNumber(e.z)) add('How far off', `${Math.abs(e.z) >= 10 ? Math.round(Math.abs(e.z)) : incidentNumber(Math.abs(e.z))}×`, 'its usual swing');
            if (incidentIsNumber(e.runs)) add(down ? 'Failed checks' : 'Slow checks', `${e.runs} in a row`);
            if (e.since) add('Since', incidentClock(e.since));
            // the page itself comes from the admin server, so it is running (said only while it matters)
            if (down && incident.subject === 'kiosk' && !past) add('Admin server', 'Running');
            else if (e.summary) add('Last answer', incidentText(e.summary));
            break;
        }
        case 'tablets':
            if (e.name) add('Tablet', e.name);
            if (Array.isArray(e.names) && e.names.length) add('Tablets', e.names.join(', '));
            if (incidentIsNumber(e.value)) add('Offline for', incidentShort(e.value * 60));
            if (incidentIsNumber(e.limitMinutes)) add('Counts as offline after', `${e.limitMinutes} min`);
            break;
        case 'logs':
            if (incidentIsNumber(e.value) && e.metric === 'errors') add('Errors', incidentNumber(e.value), incidentIsNumber(e.windowSeconds) ? `in ${incidentShort(e.windowSeconds)}` : '');
            else if (incidentIsNumber(e.value)) add(INCIDENT_VALUE_LABEL[e.metric] || 'Times seen', incidentNumber(e.value));
            if (incidentIsNumber(e.baseline)) add('Usually', `about ${incidentNumber(e.baseline)}`);
            if (e.process) add('Logged by', INCIDENT_PROCESS_LABEL[e.process] || e.process);
            if (e.firstSeen) add('First seen', incidentStamp(e.firstSeen));
            break;
        case 'path':
            add(INCIDENT_PATH_STEP_LABEL[incident.subject] || incidentWords(incident.subject || 'step'), e.state === 'warn' ? 'Warning' : e.state === 'silent' ? 'Leaves not loading' : 'Down', '', e.state === 'warn' ? '' : 'bad');
            if (incidentIsNumber(e.runs)) add('Failed checks', `${e.runs} in a row`);
            if (e.since) add('Since', incidentClock(e.since));
            if (e.summary) add('Last answer', incidentText(e.summary));
            break;
        case 'test':
            // a test incident's numbers are made up, and the tiles say so
            if (incidentIsNumber(e.value)) add('Reading (made up)', incidentWithUnit(e.value, unit));
            if (incidentIsNumber(e.baseline)) add('Usual (made up)', incidentWithUnit(e.baseline, unit));
            break;
        default: break;
    }
    return tiles.slice(0, 4);
}

// ---- who to call ----

// Detection settings can name who to call. A part of a page that tells staff to ask IT shows it once, on a line of its own under
// the first sentence that does so. The words of a page only: a tag, with the texts in it, is stepped over
const IT_ASKED = /<[^>]*>|\b(?:[Aa]sk|[Cc]all|[Tt]ell|[Cc]heck with|[Hh]and it to|[Gg]ive it to) IT\b/g;
const IT_NUMBER = /^\+?[\d\s\p{Pd}]+$/u; // a number copied from a document can carry another kind of space or dash
let itContact = null; // from the newest status, kept apart so that it is there while the list of incidents cannot be read

function keepItContact(answer) {
    const before = JSON.stringify(itContact);
    itContact = (answer.status || {}).itSupport || null;
    if (JSON.stringify(itContact) !== before) renderIncidents(); // a panel that is open does not wait for the list
    return answer;
}

function itSupportLine(contact, test) {
    const { name, reach } = contact || {};
    if (!name && !reach) return '';
    // only a number alone is a link, so a phone calls it with one tap. 15 digits are the longest number there is
    const digits = IT_NUMBER.test(reach) ? reach.replace(/\D/g, '').length : 0;
    // data-act: a panel that is drawn again gives the keyboard back to it (miSet)
    const how = digits > 2 && digits < 16 ? `<a href="tel:${reach.replace(/[^\d+]/g, '')}" data-act="call-it">${reach}</a>` : escapeHtmlSafe(reach || '');
    return `<span class="mt-it"><b>IT support:</b> ${[escapeHtmlSafe(name || ''), how].filter(Boolean).join(', ')}${test ? '. This is a test incident, so do not call.' : ''}</span>`;
}

// html: a part of a page as it is about to be drawn. contact: from the answer it is drawn from, else from the last status
function withItSupport(html, contact = itContact, test = false) {
    const line = itSupportLine(contact, test);
    if (!line || html.includes('class="mt-it"')) return html;
    const asked = [...html.matchAll(IT_ASKED)].find((found) => found[0][0] !== '<');
    const end = asked ? html.slice(asked.index).search(/<\/(?:p|li|div)>/) : -1;
    return end < 0 ? html : html.slice(0, asked.index + end) + line + html.slice(asked.index + end);
}

// ---- what to do ----

// **bold**, [[Key]] and {busiest} in the steps written by the server (playbooks.js); the text is escaped first
function incidentStepHtml(text, busiest) {
    let html = escapeHtmlSafe(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\[\[(.+?)\]\]/g, '<kbd>$1</kbd>');
    if (busiest !== undefined) html = html.replace('{busiest}', () => busiest); // a programme name may hold $&
    return html;
}

function incidentBusiestList(list, kind) {
    return incidentJoin(list.map((p) => {
        const amount = kind === 'memory' ? incidentMb(p.memoryMb) : `${p.cpu} %`;
        const name = `<strong>${escapeHtmlSafe(p.name)}</strong>`;
        // the kiosk entry says what it is in its own name
        const keep = p.kiosk ? 'leave it running' : p.keep ? `${escapeHtmlSafe(p.keep)}: leave it running` : '';
        return `${name} (${escapeHtmlSafe(amount)}${keep ? `, ${keep}` : ''})`;
    }));
}

// One ordered list; the step with the busiest programmes is left out when they cannot be read (and on a resolved
// incident, where "right now" means nothing). What to say to visitors who wait (tell) stands above the list, and what
// only a technician can use (team) is folded under it. id: the incident, for a card that keeps its lines open
function incidentStepsList(steps, live = true, id = '') {
    if (Array.isArray(steps) && steps.some((step) => step && Array.isArray(step.cases))) return incidentCard(steps, id);
    const items = [], team = [];
    let tell = '';
    for (const step of Array.isArray(steps) ? steps : []) {
        if (!step || typeof step.text !== 'string') continue;
        if (step.tell) { tell += `<p class="inc-tell"><b>Tell visitors who wait</b>${incidentStepHtml(step.text)}</p>`; continue; }
        if (step.team) { team.push(`<li>${incidentStepHtml(step.text)}</li>`); continue; }
        if (!step.live) {
            items.push(`<li>${incidentStepHtml(step.text)}</li>`);
            continue;
        }
        if (!live) continue;
        const state = incidentsBusiest.get(step.live);
        if (state && state.list && state.list.length) {
            items.push(`<li>${incidentStepHtml(step.text, incidentBusiestList(state.list, step.live))} <button type="button" class="health-card-link inc-step-refresh" data-act="busiest" data-kind="${step.live}"${state.loading ? ' disabled' : ''}>${state.loading ? 'Checking' : 'Check again'}</button></li>`);
        } else if (!state || state.loading) {
            items.push(`<li><span class="inc-checking">Checking which programmes ${step.live === 'memory' ? 'use the most memory' : 'are the busiest'} right now</span></li>`);
        }
    }
    const folded = team.length ? `<details class="mt-proc inc-team"><summary>For the technical team</summary><ul>${team.join('')}</ul></details>` : '';
    return items.length || tell || folded ? `${tell}${items.length ? `<ol class="inc-steps">${items.join('')}</ol>` : ''}${folded}` : '';
}

// The card of a silent tablet (backend/features/aiops/tabletCard.js): what its screen shows and what to do then. A line shows
// the short words, and opens to its whole sentences
function incidentCard(steps, id) {
    const fold = (key, name, title, soft, inner) => `<details class="${name}" data-k="card:${escapeHtmlSafe(id)}:${escapeHtmlSafe(key)}"><summary data-act="fold" data-h="card-${escapeHtmlSafe(key)}"><b>${incidentStepHtml(title)}</b> <span>${incidentStepHtml(soft)}</span></summary>${inner}</details>`;
    const said = (text) => `<p>${incidentStepHtml(text)}</p>`;
    const part = (step) => {
        // without a network no tablet can work, so the way begins at the server PC. Both sentences stand in one place, and the
        // one that does not count is hidden, so the lines under it do not move when the answer comes
        if (step.lead) return `<p class="mt-go-q inc-lead"><span${!step.test && incidentAddressNow() === 'none' ? ' data-off' : ''}>${incidentStepHtml(step.text)}</span>${step.test ? '' : `<span${incidentAddressNow() === 'none' ? '' : ' data-off'}>Go to the server PC first: it is on no network now.</span>`}</p>`;
        if (step.all) return `<p>${incidentStepHtml(step.text)} <button type="button" class="ui-link inc-card-all" data-act="card-all"><span>Open all lines</span><span>Close all lines</span></button></p>`;
        if (step.address) return incidentAddressHtml(step.text);
        if (!step.cases) return said(step.text);
        const rows = step.cases.map((row) => fold(row.key, 'inc-case', row.sees, row.short, `<ul>${row.lines.map((line) => `<li>${incidentStepHtml(line.text)}</li>`).join('')}</ul>`)).join('');
        const inner = `<div class="inc-cases">${rows}</div>${step.more.map(said).join('')}`;
        return step.fold ? fold('more', 'inc-more', step.title, step.soft, inner) : `<h5>${incidentStepHtml(step.title)}</h5>${inner}`;
    };
    // its lines are folded, so who to call stands under them, in one place that is always open
    const who = itSupportLine(itContact, steps.some((step) => step.test));
    return `<div class="inc-card">${steps.map((step) => part(step) + (step.fold && who ? `<p>${who}</p>` : '')).join('')}</div>`;
}

// The address of the kiosk page and its code on that card. The PC can lose its network, or get another address, while the
// card is open, so it is asked again with the repaint every 30 seconds, and an answer that fails takes the old address away
const INCIDENT_ADDRESS_FRESH_MS = 25000;
const incidentAddress = { at: 0, asking: false, url: '', code: '', state: 'wait' };
const INCIDENT_ADDRESS_NOT = {
    wait: ['Asking the server PC for its address.', ''],
    none: ['The server PC is on no network now, so no tablet can reach it.', 'Is its network cable in, or is its Wi-Fi on? If both are fine, look whether the Wi-Fi router has power, then call IT support. The address comes back here by itself. Until then, do not go past a warning on a tablet.'],
    unsure: ['It is not known which address the tablets can use now.', 'Look at the server PC: is its network cable in, or is its Wi-Fi on? If both are fine, call IT support: the kiosk has to be told its address (SERVER_IP). Until an address stands here, do not go past a warning on a tablet.'],
    unread: ['The address could not be read just now.', 'The page asks again by itself. Until an address stands here, do not go past a warning on a tablet.']
};

// an answer from long ago (another page was open meanwhile) is not shown as the address of now. The clock can be set back too
const incidentAddressAge = () => Math.abs(Date.now() - incidentAddress.at);
const incidentAddressNow = () => (incidentAddressAge() > 90000 ? 'wait' : incidentAddress.state);

function incidentAddressHtml(words) {
    void loadIncidentAddress();
    const { url, code } = incidentAddress, state = incidentAddressNow(), [title, more] = INCIDENT_ADDRESS_NOT[state] || [];
    if (title) return `<div class="inc-address" data-s="${state}"><div><b>${title}</b>${more ? `<p>${more}</p>` : ''}</div></div>`;
    return `<div class="inc-address" data-s="yes"><img src="${code}" width="112" height="112" alt="The code of the kiosk page"><div><b class="inc-url">${escapeHtmlSafe(url).replace('/feedback', '<wbr>/feedback')}</b><p>${incidentStepHtml(words)}</p></div></div>`;
}

async function loadIncidentAddress() {
    const kept = incidentAddress;
    if (kept.asking || incidentAddressAge() < INCIDENT_ADDRESS_FRESH_MS) return;
    kept.asking = true;
    let next = { state: 'unread', url: '', code: '' }, timer = null;
    try {
        const stop = new AbortController();
        timer = setTimeout(() => stop.abort(), 10000);
        const data = await incidentsFetch('/api/generate-qr', { cache: 'no-store', signal: stop.signal });
        const whole = /^https?:\/\/\d{1,3}(\.\d{1,3}){3}:\d{1,5}\/feedback$/.test(data.url) && /^<svg[\s>]/.test(data.qrSvg);
        // only an answer that says so is an address for the tablets
        if (data.forTablets === 'yes' && whole) next = { state: 'yes', url: data.url, code: `data:image/svg+xml,${encodeURIComponent(data.qrSvg)}` };
        else if (data.forTablets === 'none' || data.forTablets === 'unsure') next = { state: data.forTablets, url: '', code: '' };
    } catch { /* it stays "could not be read" */ }
    clearTimeout(timer);
    Object.assign(kept, next, { asking: false, at: Date.now() });
    renderIncidents();
}

// Under the local AI's own words wherever they are drawn (maintenanceIncidents.js), because nothing checks what a model
// writes. Fixed text, so advice saved earlier has it too; the advice of the built in rules never does
function incidentAiNote(advice) {
    return advice && advice.source === 'llm' ? '<p class="mt-soft mt-gap">These are the AI\'s own words. Do not close, stop or restart anything because of them.</p>' : '';
}

function incidentLiveKind(help) {
    const steps = help ? (help.steps || []).concat(help.fallback ? help.fallback.steps || [] : []) : [];
    const live = steps.find((s) => s && s.live);
    return live ? live.live : null;
}

// The Maintenance and Diagnostics page draws the incidents (maintenanceIncidents.js). This repaints them after a load or an action.
function renderIncidents() {
    if (typeof mtIncidentsRepaint === 'function') mtIncidentsRepaint();
}

// ---- loading ----

async function loadIncidentDetail(id) {
    const key = String(id);
    if (incidentsDetailLoading.has(key)) return;
    incidentsDetailLoading.add(key);
    try {
        // <Jun Kai start>
        // without an end a request that hangs would keep the panel from ever asking again
        const limit = typeof AbortSignal === 'function' && AbortSignal.timeout ? { cache: 'no-store', signal: AbortSignal.timeout(30000) } : undefined;
        const data = await incidentsFetch(`/api/admin/aiops/incidents/${encodeURIComponent(key)}`, limit);
        // <Jun Kai end>
        incidentsDetail.set(key, { data });
    } catch (error) {
        // a refresh that fails keeps the story already shown
        const before = incidentsDetail.get(key);
        if (!before || before.error) incidentsDetail.set(key, { error: error.message });
        else incidentsDetail.set(key, { ...before, late: (before.late || 0) + 1, lateAt: performance.now() }); // <Jun Kai/> maintenanceBurst.js says that it is old
    } finally {
        incidentsDetailLoading.delete(key);
        incidentsDetailStale.delete(key);
        if (key === incidentsSelected) {
            renderIncidents();
            incidentsAfterDetail(key);
        }
    }
}

// After the story arrives: the busiest programmes (once per choice) and, while a fix is starting, a closer watch
function incidentsAfterDetail(key) {
    const entry = incidentsDetail.get(key);
    const data = entry && entry.data;
    if (!data) return;
    const kind = incidentLiveKind(data.help);
    if (kind && data.incident && incidentIsOpen(data.incident) && !incidentsBusiestFor.has(key)) {
        incidentsBusiestFor.add(key);
        const cached = incidentsBusiest.get(kind);
        if (!cached || !cached.at || Date.now() - cached.at > INCIDENT_BUSIEST_FRESH_MS) loadIncidentBusiest(kind);
    }
    if (incidentsFixBusy(data.fix)) incidentsWatchFix(key);
}

// a fix that runs now, or whose checks after it still run (verifyFix.js), so the story is read again until it ends
function incidentsFixBusy(fix) {
    const status = fix && fix.status;
    return !!status && (status.state === 'running' || (status.state === 'started' && !!status.check && status.check.state === 'checking'));
}

// One PowerShell read on the server PC, so only on a choice or "Check again", never on the 30-second refresh
async function loadIncidentBusiest(kind) {
    const before = incidentsBusiest.get(kind) || {};
    incidentsBusiest.set(kind, { ...before, loading: true });
    renderIncidents();
    try {
        const data = await incidentsFetch(`/api/admin/aiops/processes?by=${kind === 'memory' ? 'memory' : 'cpu'}`);
        incidentsBusiest.set(kind, { at: Date.now(), list: Array.isArray(data.programmes) ? data.programmes : [] });
    } catch (error) {
        incidentsBusiest.set(kind, { at: Date.now(), error: error.message });
    }
    renderIncidents();
}

// Forget what belongs to incidents the server no longer lists
function incidentsForgetGone() {
    const ids = new Set(incidentsList.map((i) => String(i.id)));
    for (const map of [incidentsJson, incidentsDetail]) for (const id of [...map.keys()]) if (!ids.has(id)) map.delete(id);
    for (const id of [...incidentsDetailStale]) if (!ids.has(id)) incidentsDetailStale.delete(id);
}

// Status and list in parallel; called when the Maintenance page opens, on its 30-second cycle and after every action (force)
// anew: the server was silent and is back, so a question from before gives up its turn
async function loadIncidents(force, anew) {
    if (!incidentsPageOpen()) return;
    if (incidentsLoading && !anew) {
        incidentsReloadQueued = incidentsReloadQueued || force === true;
        return;
    }
    if (force !== true && Date.now() - incidentsLoadedAt < INCIDENT_FRESH_MS) return;
    const ask = incidentsLoading = ++incidentsAsked;
    // a request that hangs is given up like the others (mtAsk in maintenance.js), and soon while the server gives no answer at
    // all. Otherwise it gets a minute: with a slow database the list may need long, and a short limit would never let it come
    const waitMs = typeof mt === 'object' && mt.silent ? 8000 : 60000;
    const read = (url) => (typeof mtAsk === 'function' ? mtAsk(url, waitMs) : incidentsFetch(url));
    try {
        const [status, list] = await Promise.all([
            read('/api/admin/aiops/status').then(keepItContact),
            read(incidentsListUrl(Date.now()))
        ]);
        if (incidentsLoading !== ask) return;
        incidentsStatus = status.status || {};
        // whether the local AI may be asked now: the adviser's own switch and the AI Settings switches
        if (incidentsStatus.advisor) incidentsAdvisorOn = incidentsStatus.advisor.on === true && incidentsStatus.advisor.mayAsk === true;
        incidentsList = Array.isArray(list.incidents) ? list.incidents : [];
        incidentsError = null;
        incidentsErrorStatus = null;
        incidentsForgetGone();
        // a changed list entry means its story changed too (new events, a fix result)
        for (const incident of incidentsList) {
            const key = String(incident.id);
            const json = JSON.stringify(incident);
            if (incidentsJson.has(key) && incidentsJson.get(key) !== json) incidentsDetailStale.add(key);
            incidentsJson.set(key, json);
        }
    } catch (error) {
        if (incidentsLoading !== ask) return;
        console.warn('[aiops] Could not load the incidents:', error.message);
        incidentsError = error.message;
        incidentsErrorStatus = error.status || null;
    }
    incidentsLoadedAt = Date.now();
    incidentsLoading = 0;
    renderIncidents();
    if (!incidentsError) incidentsSay(ask, incidentsStatus, incidentsList);
    if (incidentsSelected && (!incidentsDetail.has(incidentsSelected) || incidentsDetailStale.has(incidentsSelected))) loadIncidentDetail(incidentsSelected);
    if (incidentsList.some((i) => i.adviceBusy)) incidentsWatchAdvice();
    if (incidentsReloadQueued) {
        incidentsReloadQueued = false;
        loadIncidents(true);
    }
}

// while any advice is being prepared, the list refreshes every 5 seconds (for at most 3 minutes)
function incidentsWatchAdvice() {
    if (incidentsAdviceTimer) return;
    const until = Date.now() + 3 * 60 * 1000;
    incidentsAdviceTimer = setInterval(() => {
        if (Date.now() > until || !incidentsPageOpen() || !incidentsList.some((i) => i.adviceBusy)) {
            clearInterval(incidentsAdviceTimer);
            incidentsAdviceTimer = null;
            return;
        }
        loadIncidents(true);
    }, 5000);
}

// while a fix is starting, the incident is looked at every 4 seconds (for at most 150 seconds)
function incidentsWatchFix(key) {
    if (incidentsFixTimer) return;
    // about 30 seconds for the fix, then 3 checks 20 seconds apart and a test sign off of up to 45 seconds
    // (about 2 minutes at most)
    const until = Date.now() + 150 * 1000;
    incidentsFixTimer = setInterval(() => {
        const entry = incidentsDetail.get(key);
        if (Date.now() > until || !incidentsFixBusy(entry && entry.data && entry.data.fix) || incidentsSelected !== key || !incidentsPageOpen()) {
            clearInterval(incidentsFixTimer);
            incidentsFixTimer = null;
            loadIncidents(true);
            return;
        }
        loadIncidentDetail(key);
    }, 4000);
}

// ---- the page, the sidebar count, the System Health summary and the Hardware notice ----

let incidentsPageTimer = null;
let incidentsBadgeTimer = null;
let incidentsBadgeAt = 0;
let incidentsQuickData = null;      // { at, status, open, error }: what the summary and the Hardware notice show
let incidentsQuickLoading = null;
const INCIDENT_BADGE_MS = 60 * 1000;
const incidentIsHardware = (i) => i.detector === 'disk' || (['spike', 'timeOfDay', 'drift'].includes(i.detector) && ['cpu', 'memory', 'gpu', 'disk'].includes(String(i.subject)));

// showPage('maintenance') loads the list at once; then every 30 seconds while the page stays open
function loadIncidentsPage() {
    loadIncidents(true);
}

function startIncidentsPolling() {
    if (incidentsPageTimer) clearInterval(incidentsPageTimer);
    incidentsPageTimer = setInterval(() => {
        if (incidentsPageOpen() && sessionStorage.getItem('loggedUser')) loadIncidents();
    }, 30000);
}

// From the System Health summary, the Hardware notice, the header button, the dashboard or a link: the Maintenance
// page with that incident in its fault panel, or the worst open one when no incident is given
function openIncidentsPage(id) {
    showPage('maintenance');
    if (id === 'emails-left') { // the row about visitor emails in "Needs you": its list (maintenanceFind.js). A narrow window has no button in the head
        rfFindOpen(['mt-find', 'mt-sign-find'].map((one) => document.getElementById(one)).find((button) => button && button.offsetWidth), 'left', {});
        return;
    }
    if (typeof mtShowIncident === 'function') mtShowIncident(id !== undefined && id !== null && id !== '' ? String(id) : null);
}

// Whether an open incident needs nobody any more, because its fault is over: the one answer of miMenu for every page
const incidentIsOver = (incident) => (typeof miMenu === 'function' ? !miMenu(incident) : incident.look === 'gone');

// The count in the sidebar: the incidents that need a look (miMenu in maintenanceIncidents.js), red while a critical fault is there
// now. Hidden while anomaly detection is off: nothing resolves itself then, so it would never go away.
// list: the open incidents. Without it all the open ones of the status count
function renderIncidentsBadge(status, list) {
    const badge = document.getElementById('incidents-nav-badge');
    if (!badge) return;
    if (!status) { // it could not be read: neither the number of before nor none
        badge.hidden = false;
        badge.textContent = '?';
        badge.classList.remove('is-critical');
        badge.setAttribute('aria-label', 'the open incidents could not be read');
        return;
    }
    const counts = status.counts || {}, tones = Array.isArray(list) && typeof miMenu === 'function' ? list.filter((i) => i.status === 'open').map(miMenu).filter(Boolean) : null;
    const open = tones ? tones.length : Number(counts.open) || 0;
    const show = status.enabled !== false && open > 0;
    badge.hidden = !show;
    if (!show) return;
    const text = open > 99 ? '99+' : String(open);
    if (badge.textContent !== text) badge.textContent = text;
    badge.classList.toggle('is-critical', tones ? tones.includes('red') : Number(counts.critical) > 0);
    badge.setAttribute('aria-label', `${open} incident${open === 1 ? ' needs' : 's need'} a look`);
}

// The newest status and list of open incidents. The number in the menu goes by them, and the header button on the other pages
// ask: the number of the question (incidentsAsked), so an older one that is answered late replaces nothing
let incidentsSaid = null, incidentsAsked = 0;
function incidentsSay(ask, status, list) {
    if (incidentsSaid && ask < incidentsSaid.ask) return;
    incidentsSaid = { ask, status, list };
    incidentsBadgeAgain();
    // a list that could not be read is no news: in a silence the old state would turn the header green again
    if (!status || typeof mtPaintHeader !== 'function' || incidentsPageOpen()) return;
    // the state could not be read and the server answers again: it is asked now, because it can be another one since then
    if (mt.failed) refreshMaintenanceDot(true);
    else mtPaintHeader();
}

// The number once more. It also goes by the state of the server, which is read more often than the list
function incidentsBadgeAgain() {
    if (incidentsSaid) renderIncidentsBadge(incidentsSaid.status, incidentsSaid.list);
}

// On every page change (navigation.js) and every minute after the first: GET /status, and the open incidents while there are some
async function refreshIncidentsBadge(force) {
    if (!sessionStorage.getItem('loggedUser')) return;
    if (!incidentsBadgeTimer) incidentsBadgeTimer = setInterval(() => refreshIncidentsBadge(true), INCIDENT_BADGE_MS);
    if (force !== true && Date.now() - incidentsBadgeAt < 15000) return;
    incidentsBadgeAt = Date.now();
    const ask = ++incidentsAsked, open = '/api/admin/aiops/incidents?status=open&limit=100';
    try {
        const { status } = await incidentsFetch('/api/admin/aiops/status');
        const some = !!status && !!status.counts && Number(status.counts.open) > 0;
        // a list that does not come in 8 seconds (2 while there is no number yet) could not be read, and the count of the status stands there
        incidentsSay(ask, status, some && (await (typeof mtAsk === 'function' ? mtAsk(open, incidentsSaid ? 8000 : 2000) : incidentsFetch(open)).catch(() => ({}))).incidents);
    } catch { incidentsSay(ask, null); }
}

// The status and the open incidents, asked once for the System Health summary and the Hardware notice together
async function incidentsQuick() {
    if (incidentsQuickData && Date.now() - incidentsQuickData.at < INCIDENT_FRESH_MS) return incidentsQuickData;
    if (incidentsQuickLoading) return incidentsQuickLoading;
    incidentsQuickLoading = (async () => {
        const ask = ++incidentsAsked;
        try {
            const [status, list] = await Promise.all([
                incidentsFetch('/api/admin/aiops/status'),
                incidentsFetch('/api/admin/aiops/incidents?status=open&limit=100')
            ]);
            incidentsQuickData = { at: Date.now(), status: status.status || {}, open: Array.isArray(list.incidents) ? list.incidents : [], error: null };
            incidentsSay(ask, incidentsQuickData.status, list.incidents);
        } catch (error) {
            incidentsQuickData = { at: Date.now(), status: null, open: [], error: error.message };
        }
        incidentsQuickLoading = null;
        return incidentsQuickData;
    })();
    return incidentsQuickLoading;
}

// One line per incident in the System Health summary; a click opens it in the incidents on the Maintenance & Diagnostics page
function incidentSummaryRow(incident, nowMs) {
    const tone = INCIDENT_SEVERITY[incident.severity] ? incident.severity : 'warn';
    const meta = [escapeHtmlSafe(incidentDetectorLabel(incident.detector)), escapeHtmlSafe(incidentAge(incident.opened_at, nowMs))];
    if (incident.status === 'acknowledged') meta.push('being handled');
    else if (incidentIsOver(incident)) meta.push('not found any more');
    else if (incident.fix && incident.fix.state === 'offer') meta.push('<span class="inc-tag-fix">Fix available</span>');
    const testTag = incident.test ? '<span class="inc-tag-test">Test</span>' : '';
    return `<button type="button" class="inc-sum-row is-${tone}" data-open-incident="${incident.id}"><span class="inc-dot" aria-hidden="true"></span><span class="inc-num">#${incident.id}</span><span class="inc-sum-text">${escapeHtmlSafe(incidentText(incident.title || 'Incident'))}</span><span class="inc-sum-meta">${testTag}${meta.join(' · ')}</span></button>`;
}

// System Health: the open incidents in short under the status line, those that need a look first; health.js calls it
// on its own 30-second cycle. The Customise option "Incidents summary" shows or hides it.
async function loadIncidentsSummary() {
    const card = document.getElementById('health-incidents-summary');
    if (!card || card.hidden) return;
    renderHealthIncidentsSummary(await incidentsQuick());
}

function renderHealthIncidentsSummary(data) {
    const chips = document.getElementById('incidents-summary-chips');
    const rows = document.getElementById('incidents-summary-rows');
    if (!chips || !rows || !data) return;
    let chipsHtml = '';
    let rowsHtml;
    if (data.error) rowsHtml = `<div class="inc-sum-empty">Could not reach the anomaly detection: ${escapeHtmlSafe(data.error)}</div>`;
    else {
        const off = !!data.status && data.status.enabled === false;
        // one the newest check did not find any more needs nobody now, so it is counted apart and stands below the rest
        const gone = data.open.filter((i) => i.status === 'open' && incidentIsOver(i)).sort(incidentOrder);
        const open = data.open.filter((i) => i.status === 'open' && !incidentIsOver(i)).sort(incidentOrder);
        const handled = data.open.filter((i) => i.status === 'acknowledged').sort(incidentOrder);
        if (open.length) chipsHtml += `<span class="inc-chip is-${open.some((i) => i.severity === 'critical') ? 'down' : 'warn'}">${open.length} need${open.length === 1 ? 's' : ''} a look</span>`;
        if (handled.length) chipsHtml += `<span class="inc-chip is-muted">${handled.length} being handled</span>`;
        if (gone.length) chipsHtml += `<span class="inc-chip is-muted">${gone.length} not found any more</span>`;
        const all = open.concat(handled, gone);
        const nowMs = Date.now();
        rowsHtml = (off ? `<div class="inc-sum-empty">Anomaly detection is off: nothing is compared and no incident is opened.${all.length ? ' These were open before that, and nothing checks them now:' : ''}</div>` : '') + (all.length
            ? all.slice(0, 3).map((i) => incidentSummaryRow(i, nowMs)).join('') + (all.length > 3 ? `<div class="inc-sum-more">and ${all.length - 3} more under All incidents</div>` : '')
            : off ? '' : `<div class="inc-sum-empty">No open incidents. ${escapeHtmlSafe(incidentsWatchingText(data.status || {}, incidentsNamedTablets(data.status || {})))}</div>`);
    }
    incidentsPut(chips, chipsHtml);
    incidentsPut(rows, rowsHtml);
}

// Hardware: the most urgent open CPU, memory, GPU or disk incident with a link to it, or a quiet line in the same
// place, so the page does not jump when one opens; hardware.js calls it with every refresh of the graphs
async function loadHardwareIncidentNote() {
    if (!document.getElementById('hardware-incidents-note')) return;
    renderHardwareIncidentNote(await incidentsQuick());
}

function renderHardwareIncidentNote(data) {
    const box = document.getElementById('hardware-incidents-note');
    if (!box || !data) return;
    let html = '';
    let tone = 'quiet';
    if (data.error) html = '';
    else if (data.status && data.status.enabled === false && !data.open.some(incidentIsHardware)) html = '<span>Anomaly detection is off</span> · <button type="button" class="health-card-link" data-open-incident="">Incidents</button>';
    else {
        const hardware = data.open.filter(incidentIsHardware).sort((a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || incidentOrder(a, b));
        if (hardware.length) {
            const i = hardware[0];
            const age = incidentAge(i.opened_at, Date.now());
            tone = INCIDENT_SEVERITY[i.severity] ? i.severity : 'warn';
            const when = i.status === 'acknowledged' ? 'being handled' : age === 'just now' ? 'started just now' : `started ${age} ago`;
            html = `<span class="inc-dot" aria-hidden="true"></span><strong>Incident #${i.id}</strong><span class="hw-inc-title">${escapeHtmlSafe(incidentText(i.title || 'Incident'))}</span>`
                + `${i.test ? '<span class="inc-tag-test">Test</span>' : ''}<span class="hw-inc-meta">${escapeHtmlSafe(when)}${hardware.length > 1 ? ` · and ${hardware.length - 1} more` : ''}</span>`
                + `<button type="button" class="health-card-link hw-inc-open" data-open-incident="${i.id}">View incident</button>`;
        } else {
            html = '<span>No open CPU, memory, GPU or disk incidents</span> · <button type="button" class="health-card-link" data-open-incident="">All incidents</button>';
        }
    }
    const cls = `hw-inc is-${tone}`;
    if (box.className !== cls) box.className = cls;
    box.hidden = !html;
    incidentsPut(box, html);
}

// a click on a summary row or on the Hardware notice opens that incident on the Maintenance & Diagnostics page
document.addEventListener('click', (event) => {
    const el = event.target && event.target.closest ? event.target.closest('[data-open-incident]') : null;
    if (!el || !el.closest('#health-incidents-summary, #hardware-incidents-note')) return;
    openIncidentsPage(el.dataset.openIncident || null);
});

// ---- actions ----

async function incidentAction(id, action, button, body) {
    const key = encodeURIComponent(String(id));
    const url = action === 'acknowledge' ? `/api/admin/aiops/incidents/${key}/acknowledge`
        : action === 'resolve' ? `/api/admin/aiops/incidents/${key}/resolve`
            : `/api/admin/aiops/incidents/${key}/verdict`;
    if (button) button.disabled = true;
    try {
        await incidentsFetch(url, { method: 'POST', body: JSON.stringify(body || {}) });
        incidentsDetailStale.add(String(id));
    } catch (error) {
        if (error.status !== 404) showNotification(error.message, 'error');
    } finally {
        if (button) button.disabled = false;
        await loadIncidents(true);
    }
}

async function askIncidentAdvice(id, button) {
    if (button) button.disabled = true;
    try {
        await incidentsFetch(`/api/admin/aiops/incidents/${encodeURIComponent(String(id))}/advice`, { method: 'POST', body: '{}' });
    } catch (error) {
        showNotification(error.message, 'error');
    }
    await loadIncidents(true);
    incidentsWatchAdvice();
}

// ---- the approve dialog ----

function openIncidentApprove(id) {
    const dialog = document.getElementById('incidents-approve-dialog');
    const entry = incidentsDetail.get(String(id));
    const fix = entry && entry.data ? entry.data.fix : null;
    if (!dialog || typeof dialog.showModal !== 'function' || !fix || !incidentsIsAdmin()) return;
    if (!dialog.dataset.bound) {
        dialog.dataset.bound = '1';
        dialog.addEventListener('close', () => { dialog.classList.remove('is-closing'); incidentsApproveFor = null; });
        dialog.addEventListener('cancel', (event) => { event.preventDefault(); closeIncidentApprove(); });
    }
    incidentsApproveFor = { id: String(id), fix: fix.key, test: !!fix.test };
    document.getElementById('incidents-approve-title').textContent = `Approve the fix for incident #${id}?`;
    document.getElementById('incidents-approve-sub').innerHTML = fix.test
        ? `<strong>Test incident.</strong> Nothing is started: the approval is only written to this test incident's history.`
        : `<strong>${escapeHtmlSafe(fix.label)}.</strong> ${escapeHtmlSafe(fix.describe || '')} Nothing else is changed.`;
    const rows = [
        ['Approved by', `${incidentsUsername()} (System Admin)`],
        ['Written to', "the incident's history and Audit Logs"],
        ['Afterwards', fix.test ? 'nothing changes: it is a test incident' : 'the incident closes by itself once the next checks see the kiosk']
    ];
    document.getElementById('incidents-approve-kv').innerHTML = rows.map(([k, v]) => `<dt>${escapeHtmlSafe(k)}</dt><dd>${escapeHtmlSafe(v)}</dd>`).join('');
    const error = document.getElementById('incidents-approve-error');
    error.hidden = true;
    error.textContent = '';
    const go = document.getElementById('incidents-approve-go');
    go.disabled = false;
    go.textContent = fix.test ? 'Approve' : 'Approve and start';
    dialog.classList.remove('is-closing');
    if (!dialog.open) dialog.showModal();
    if (typeof miPanelShows === 'function') uiAskAbout(dialog, () => miPanelShows(id), () => { if (!go.disabled) dialog.close(); }); // not while the server is asked
    document.getElementById('incidents-approve-cancel').focus();
}

function closeIncidentApprove() {
    const dialog = document.getElementById('incidents-approve-dialog');
    if (!dialog || !dialog.open) return;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        dialog.close();
        return;
    }
    dialog.classList.add('is-closing');
    setTimeout(() => { if (dialog.open) dialog.close(); }, 150);
}

async function confirmIncidentApprove() {
    const pending = incidentsApproveFor;
    if (!pending) return;
    const go = document.getElementById('incidents-approve-go');
    const error = document.getElementById('incidents-approve-error');
    // after Cancel the window is gone, on its way out, or asks about another incident by now
    const box = document.getElementById('incidents-approve-dialog'), own = () => (incidentsApproveFor || {}).id === pending.id, seen = () => own() && box.open && !box.classList.contains('is-closing');
    go.disabled = true;
    try {
        const result = await incidentsFetch(`/api/admin/aiops/incidents/${encodeURIComponent(pending.id)}/fix`, { method: 'POST', body: JSON.stringify({ fix: pending.fix }) });
        if (seen()) closeIncidentApprove();
        incidentsDetailStale.add(pending.id);
        await loadIncidentDetail(pending.id);
        loadIncidents(true);
        if (result && result.done === false) incidentsWatchFix(pending.id);
    } catch (failure) {
        if (own()) {
            // shown in the dialog itself: a toast would sit under it
            error.textContent = failure.message;
            error.hidden = false;
            go.disabled = false;
            uiDropQuestions(); // the panel can show another incident by now
        }
        if (!seen()) showNotification(`Incident #${pending.id}: ${failure.message}`, 'error');
    }
}

// ---- the settings drawer ----

function incidentsSettingsStatus(text, tone) {
    const help = document.getElementById('incidents-settings-help');
    if (!help) return;
    help.textContent = text;
    help.classList.toggle('is-error', tone === 'error');
    help.classList.toggle('is-dirty', tone === 'dirty');
    help.classList.toggle('is-saved', tone === 'saved');
    if (tone === 'error') help.setAttribute('role', 'alert');
    else help.setAttribute('role', 'status');
}

// Save works only while something differs from the saved values
function incidentsSaveButtonState() {
    const save = document.getElementById('incidents-settings-save');
    // a broken settings file (not a held one) is made good again by a save, also without a change
    const needsSave = incidentsSettingsData && incidentsSettingsData.problem && !incidentsSettingsData.held;
    if (save) save.disabled = incidentsSettingsBusy || !incidentsIsAdmin() || !(incidentsDrawerDirty || needsSave);
}

// unsaved only while the values differ from the loaded ones, so changing one back clears it
function incidentsUpdateDirty() {
    if (!incidentsSettingsData || !incidentsDrawerSnapshot) return;
    incidentsDrawerDirty = JSON.stringify(readIncidentSettings()) !== incidentsDrawerSnapshot;
    const help = document.getElementById('incidents-settings-help');
    if (incidentsDrawerDirty) incidentsSettingsStatus('Unsaved changes', 'dirty');
    else if (help && (help.classList.contains('is-dirty') || help.classList.contains('is-saved'))) incidentsSettingsStatus('', '');
    incidentsSaveButtonState();
}

function incidentLevelSentence(level, sensitivity) {
    if (!level || !Array.isArray(level.short)) return '';
    const i = Math.min(5, Math.max(1, Number(sensitivity) || 3)) - 1;
    const value = (Array.isArray(level.long) ? level.long : level.short)[i];
    return String(level.sentence || '').replace('{v}', value);
}

function renderIncidentFixes(data, settings) {
    const box = document.getElementById('incidents-fixes');
    if (!box) return;
    const modes = settings.fixes || {};
    const wait = settings.fixDelayMinutes;
    box.innerHTML = (Array.isArray(data.fixes) ? data.fixes : []).map((fix) => {
        const key = escapeHtmlSafe(fix.key);
        const mode = modes[fix.key] || 'ask';
        const options = (fix.modes || []).map((m) => `<label class="inc-mode"><input type="radio" name="inc-fix-${key}" value="${escapeHtmlSafe(m.key)}" data-fix="${key}"${m.key === mode ? ' checked' : ''}><span title="${escapeHtmlSafe(m.label)}">${escapeHtmlSafe(INCIDENT_MODE_SHORT[m.key] ? incidentModeText(INCIDENT_MODE_SHORT, m.key, wait) : m.label)}</span></label>`).join('');
        return `<div class="inc-fixrow" data-fix="${key}">
                    <div class="inc-fixrow-name">${escapeHtmlSafe(fix.label)}</div>
                    <div class="inc-fixrow-for">For: ${escapeHtmlSafe(fix.forIncident || 'its incident')}</div>
                    <div class="inc-modes" role="radiogroup" aria-label="${escapeHtmlSafe(fix.label)}: when it runs">${options}</div>
                    <div class="inc-fixrow-note" data-note="${key}">${escapeHtmlSafe(incidentModeText(INCIDENT_MODE_SENTENCE, mode, wait))}</div>
                </div>`;
    }).join('');
}

// the texts that follow the Advanced values on screen: the Learn sentence, the "Ask, then automatic" labels and the
// fold's summary (how many values differ from the defaults)
function incidentsAdvancedTexts() {
    const value = (id, fallback) => { const el = document.getElementById(id); const n = el ? Number(el.value) : NaN; return Number.isFinite(n) && n > 0 ? n : fallback; };
    const streak = value('incidents-learn-streak', 3);
    const steps = value('incidents-learn-steps', 2);
    const days = value('incidents-learn-window', 30);
    const learn = document.getElementById('incidents-learn-text');
    if (learn) learn.textContent = `${streak} false alarms in a row make a detector one step less sensitive (at most ${steps} step${steps === 1 ? '' : 's'}); each step wears off after ${days} days with no false alarm.`;
    const wait = value('incidents-fix-delay', 5);
    document.querySelectorAll('#incidents-fixes input[value="delayed"]').forEach((input) => {
        const label = input.nextElementSibling;
        if (label) {
            label.textContent = incidentModeText(INCIDENT_MODE_SHORT, 'delayed', wait);
            label.title = `Ask, then automatic after ${incidentWait(wait)}`;
        }
        const note = input.checked ? document.querySelector(`#incidents-fixes [data-note="${input.dataset.fix}"]`) : null;
        if (note) note.textContent = incidentModeText(INCIDENT_MODE_SENTENCE, 'delayed', wait);
    });
    const defaults = (incidentsSettingsData && incidentsSettingsData.defaults) || {};
    // only the values inside the fold count (the visitor path interval sits in Detection)
    const differ = INCIDENT_ADVANCED.filter(([key, id]) => {
        const el = document.getElementById(id);
        return el && el.closest('#incidents-advanced') && defaults[key] !== undefined && Number(el.value) !== Number(defaults[key]);
    }).length;
    const state = document.getElementById('incidents-advanced-state');
    if (state) {
        state.textContent = differ ? `${differ} differ${differ === 1 ? 's' : ''} from the defaults` : 'Defaults';
        state.classList.toggle('is-changed', differ > 0);
    }
    const reset = document.getElementById('incidents-advanced-defaults');
    if (reset) reset.disabled = !incidentsIsAdmin() || !differ;
}

// "Use the defaults" in the fold: only the lists change, nothing is saved until Save
function useIncidentAdvancedDefaults() {
    const defaults = (incidentsSettingsData && incidentsSettingsData.defaults) || {};
    if (!incidentsIsAdmin() || !incidentsSettingsData) return;
    INCIDENT_ADVANCED.forEach(([key, id, show]) => {
        const el = document.getElementById(id);
        if (el && el.closest('#incidents-advanced') && defaults[key] !== undefined) incidentsSelectValue(id, defaults[key], show(defaults[key]));
    });
    incidentsAdvancedTexts();
    incidentsUpdateDirty();
    // the button greys out now, so the focus goes back to the fold's title
    const summary = document.querySelector('#incidents-advanced > summary');
    if (summary) summary.focus();
}

function renderIncidentDetectors(data, settings) {
    const box = document.getElementById('incidents-detectors');
    if (!box) return;
    const learned = settings.learnFromVerdicts === false ? {} : data.learned || {};
    const levels = data.levels || {};
    const list = Array.isArray(data.detectors) && data.detectors.length
        ? data.detectors
        : Object.keys(INCIDENT_DETECTOR_LABEL).filter((key) => key !== 'test').map((key) => ({ key, label: INCIDENT_DETECTOR_LABEL[key], description: '' }));
    // the visitor path check comes first: it is the check this page is built around
    const detectors = [...list].sort((a, b) => (b.key === 'path') - (a.key === 'path'));
    box.innerHTML = detectors.map((d) => {
        const conf = (settings.detectors && settings.detectors[d.key]) || {};
        const on = conf.enabled !== false;
        const sensitivity = Math.min(5, Math.max(1, Number(conf.sensitivity) || 3));
        const key = escapeHtmlSafe(d.key);
        const label = escapeHtmlSafe(d.label || incidentWords(d.key));
        const level = levels[d.key] || null;
        // never more steps down than "At most" allows (the server caps it the same way)
        const offset = learned[d.key] ? Math.max(-(Number(settings.learnMaxSteps) || 2), Math.min(0, Number(learned[d.key].offset) || 0)) : 0;
        const tuned = offset ? Math.min(5, Math.max(1, sensitivity + offset)) : null;
        const steps = INCIDENT_SENSITIVITY.map((name, i) => {
            const value = i + 1;
            const number = level && Array.isArray(level.short) ? level.short[i] : '';
            return `<label class="inc-level${tuned === value ? ' is-tuned' : ''}"><input type="radio" name="inc-level-${key}" value="${value}" data-detector="${key}" data-field="sensitivity"${value === sensitivity ? ' checked' : ''}><span><b>${name}</b>${number ? `<small>${escapeHtmlSafe(number)}</small>` : ''}</span></label>`;
        }).join('');
        const tunedNote = tuned ? `<div class="inc-det-tuned">Tuned to ${INCIDENT_SENSITIVITY[tuned - 1]} by your answers${learned[d.key].reason ? `: ${escapeHtmlSafe(learned[d.key].reason)}` : ''}. Saving a level resets it.</div>` : '';
        return `<div class="inc-det${on ? '' : ' is-off'}" data-key="${key}">
                    <label class="inc-det-head">
                        <span class="ui-switch"><input type="checkbox" data-detector="${key}" data-field="enabled" aria-label="${label}"${on ? ' checked' : ''}><span class="ui-switch-track"></span></span>
                        <span class="inc-toggle-text"><strong>${label}</strong><small>${escapeHtmlSafe(d.description || '')}</small></span>
                    </label>
                    <div class="inc-levels" role="radiogroup" aria-label="Sensitivity of ${label}">${steps}</div>
                    <div class="inc-det-sentence" data-sentence="${key}">${escapeHtmlSafe(incidentLevelSentence(level, sensitivity))}</div>
                    ${tunedNote}
                </div>`;
    }).join('');
}

// A saved value outside the preset list (a hand-edited file) gets its own option instead of being lost
function incidentsSelectValue(id, value, label) {
    const select = document.getElementById(id);
    if (!select) return;
    const text = String(value);
    if (![...select.options].some((option) => option.value === text)) select.add(new Option(label, text));
    select.value = text;
}

// Send a test incident: the kinds come with the settings (GET /settings testKinds); any admin who is signed in may send one
function renderIncidentTestBox() {
    const select = document.getElementById('incidents-test-kind');
    const button = document.getElementById('incidents-test-btn');
    if (!select || !button) return;
    const kinds = (incidentsSettingsData && Array.isArray(incidentsSettingsData.testKinds)) ? incidentsSettingsData.testKinds : [];
    const chosen = select.value || 'cpu';
    select.innerHTML = kinds.map((k) => `<option value="${escapeHtmlSafe(k.key)}">${escapeHtmlSafe(k.label)}</option>`).join('');
    if (kinds.some((k) => k.key === chosen)) select.value = chosen;
    // only a System Admin may send one (the server refuses the others)
    const admin = incidentsIsAdmin();
    select.disabled = !admin || !kinds.length;
    button.disabled = !admin || !kinds.length;
}

function incidentsApplyFixesState() {
    const offer = document.getElementById('incidents-offer-fixes');
    const box = document.getElementById('incidents-fixes');
    const note = document.getElementById('incidents-fixes-note');
    const automation = incidentsSettingsData ? incidentsSettingsData.automation : 'on';
    const admin = incidentsIsAdmin();
    const on = !!(offer && offer.checked);
    if (box) {
        box.classList.toggle('is-off', !on);
        box.querySelectorAll('input').forEach((input) => { input.disabled = !admin || !on || automation === 'off'; });
    }
    if (note) {
        const text = automation === 'off'
            ? 'This PC does not start programmes by itself (KIOSK_AUTOMATION=off in backend/.env), so a fix waits for an approval whatever is chosen here. An approval on the incident still runs, like Start kiosk on Operating Hours.'
            : automation === 'dry-run' ? 'KIOSK_AUTOMATION=dry-run in backend/.env: what would run by itself is only recorded. An approval on the incident still runs.' : '';
        note.textContent = text;
        note.hidden = !text;
    }
}

async function fillIncidentSettings() {
    const admin = incidentsIsAdmin();
    const loading = document.getElementById('incidents-drawer-loading');
    const body = document.getElementById('incidents-drawer-body');
    if (loading) { loading.hidden = false; loading.textContent = 'Loading the saved settings'; }
    if (body) body.querySelectorAll('section').forEach((s) => { s.hidden = true; });
    document.getElementById('incidents-drawer-admin').hidden = admin;
    document.getElementById('incidents-settings-save').disabled = true;
    incidentsSettingsData = null;
    incidentsDrawerDirty = false;
    incidentsDrawerSnapshot = '';
    incidentsSettingsStatus('', '');
    const result = document.getElementById('incidents-test-result');
    if (result) { result.textContent = ''; result.classList.remove('is-error'); }
    try {
        const data = await incidentsFetch('/api/admin/aiops/settings');
        const settings = data.settings || {};
        uiFileProblem('incidents-problem', data.problem);
        document.getElementById('incidents-enabled').checked = settings.enabled !== false;
        document.getElementById('incidents-learn').checked = settings.learnFromVerdicts !== false;
        document.getElementById('incidents-offer-fixes').checked = settings.offerFixes !== false;
        document.getElementById('incidents-fault-emails').checked = settings.faultEmails === true;
        document.getElementById('incidents-quiet').checked = settings.quietHours !== false;
        INCIDENT_TEXTS.forEach((key) => { const el = document.getElementById(INCIDENT_FIELD_ID[key]); if (el) el.value = settings[key] || ''; });
        document.getElementById('incidents-advisor').checked = Boolean(settings.advisor && settings.advisor.enabled === true);
        await incidentsLoadAiAll(); // <Jun Kai/> the switch for all AI features (AI Settings page)
        renderIncidentFixes(data, settings);
        renderIncidentDetectors(data, settings);
        const interval = Number(settings.intervalSeconds) || 60;
        const retention = Number(settings.retentionDays) || 30;
        const keep = Number(settings.keepIncidentsDays) || 90;
        incidentsSelectValue('incidents-interval', interval, `${incidentDuration(interval)} (current)`);
        incidentsSelectValue('incidents-retention', retention, `${retention} days (current)`);
        incidentsSelectValue('incidents-keep', keep, `${keep} days (current)`);
        const defaults = data.defaults || {};
        INCIDENT_ADVANCED.forEach(([key, id, show]) => {
            const saved = Number(settings[key]);
            const v = Number.isFinite(saved) ? saved : Number(defaults[key]);
            if (Number.isFinite(v)) incidentsSelectValue(id, v, `${show(v)} (current)`);
        });
        const advanced = document.getElementById('incidents-advanced');
        if (advanced) advanced.open = false;
        // only the saved model until Ollama lists the rest, so the snapshot holds the saved values
        const model = (settings.advisor && settings.advisor.model) || 'qwen2.5:3b';
        const modelSelect = document.getElementById('incidents-advisor-model');
        if (modelSelect) modelSelect.innerHTML = `<option value="${escapeHtmlSafe(model)}" selected>${escapeHtmlSafe(model)}</option>`;
        incidentsDrawerSnapshot = JSON.stringify(readIncidentSettings());
        incidentsSettingsData = data;
        if (body) {
            body.querySelectorAll('section').forEach((s) => { s.hidden = false; });
            body.querySelectorAll('input, select').forEach((el) => { el.disabled = !admin; el.removeAttribute('aria-invalid'); });
        }
        incidentsApplyFixesState();
        incidentsAdvancedTexts();
        incidentsAiState();
        renderIncidentTestBox();
        incidentsSaveButtonState();
        if (loading) loading.hidden = true;
        await fillIncidentAdvisorModels(model);
        document.getElementById('incidents-advisor-model').disabled = !admin;
    } catch (error) {
        if (loading) loading.textContent = `Could not load the settings: ${error.message}`;
    }
}

let incidentsModelsHelp = '';     // what Ollama said about its models when the drawer opened
let incidentsModelsAsked = true;  // false: Local AI models was saved as off, so Ollama was not asked

async function fillIncidentAdvisorModels(saved) {
    const select = document.getElementById('incidents-advisor-model');
    if (!select) return;
    let models = [];
    let help = '';
    incidentsModelsAsked = true;
    try {
        const data = await incidentsFetch('/api/admin/aiops/advisor');
        models = Array.isArray(data.models) ? data.models : [];
        // with Local AI models saved as off the server does not ask Ollama, so the list says nothing about it
        incidentsModelsAsked = !(data.advisor && data.advisor.localAi === false);
        if (!models.length) help = 'Ollama is not running or has no models: the advisor gives rule-based advice until it is.';
    } catch (error) {
        help = `Could not ask Ollama for its models: ${error.message}`;
    }
    const names = [...new Set([saved, ...models])];
    select.innerHTML = names.map((name) => `<option value="${escapeHtmlSafe(name)}"${name === saved ? ' selected' : ''}>${escapeHtmlSafe(name)}${models.includes(name) || !incidentsModelsAsked ? '' : ' (not on this PC)'}</option>`).join('');
    incidentsModelsHelp = help;
    incidentsAiState();
}

// <Jun Kai start> the switch for all AI features lives on the AI Settings page; read when the drawer opens
let incidentsAiAllOn = true;
async function incidentsLoadAiAll() {
    incidentsAiAllOn = false; // not read: the drawer offers no AI either
    try {
        const response = await fetch('/api/admin/ai-settings', { cache: 'no-store' });
        const data = await response.json();
        if (response.ok && data.success && data.settings) incidentsAiAllOn = data.settings.all !== false;
    } catch { /* stays off */ }
}
// <Jun Kai end>

// The model hint and the note under the AI switch follow the switch as it is on screen, saved or not
function incidentsAiState() {
    const localAi = incidentsAiAllOn; // <Jun Kai/> the AI Settings switch for all AI features
    const note = document.getElementById('incidents-advisor-help');
    if (note) note.textContent = !localAi ? 'Not used while AI is switched off on the AI Settings page.' : incidentsModelsAsked ? incidentsModelsHelp : 'Ollama is asked for its models once this is saved.';
    // with every AI feature off the switch and the model change nothing, so one line stands in their place
    const allOff = document.getElementById('incidents-ai-all-off'), rows = document.getElementById('incidents-ai-rows');
    if (allOff) allOff.hidden = localAi;
    if (rows) rows.hidden = !localAi;
}

function bindIncidentsDrawer(drawer) {
    if (drawer.dataset.bound) return;
    drawer.dataset.bound = '1';
    // Esc closes it like Close: the unsaved changes are discarded
    drawer.addEventListener('cancel', (event) => { event.preventDefault(); closeIncidentSettings(); });
    // a click on the dimmed page beside the drawer closes it too, but not a text that was selected with the mouse and let go there
    let downOut = false;
    drawer.addEventListener('pointerdown', (event) => { downOut = event.target === drawer; });
    drawer.addEventListener('click', (event) => { if (event.target === drawer && downOut) closeIncidentSettings(); });
    drawer.addEventListener('close', () => { drawer.classList.remove('is-closing'); });
    // a text counts while it is typed: "change" comes only after the field is left, and Save would still be off then
    drawer.addEventListener('input', (event) => { if (event.target.type === 'text') incidentsUpdateDirty(); });
    drawer.addEventListener('change', (event) => {
        const input = event.target;
        if (input.dataset.field === 'sensitivity') {
            const card = input.closest('.inc-det');
            const sentence = card && card.querySelector('.inc-det-sentence');
            const levels = (incidentsSettingsData && incidentsSettingsData.levels) || {};
            if (sentence) sentence.textContent = incidentLevelSentence(levels[input.dataset.detector], input.value);
        } else if (input.dataset.field === 'enabled') {
            const card = input.closest('.inc-det');
            if (card) card.classList.toggle('is-off', !input.checked);
        } else if (input.dataset.fix) {
            const row = input.closest('.inc-fixrow');
            const note = row && row.querySelector('.inc-fixrow-note');
            const wait = document.getElementById('incidents-fix-delay');
            if (note) note.textContent = incidentModeText(INCIDENT_MODE_SENTENCE, input.value, wait ? wait.value : 5);
        } else if (input.id === 'incidents-offer-fixes') {
            incidentsApplyFixesState();
        } else if (input.id === 'incidents-advisor') {
            incidentsAiState();
        } else if (INCIDENT_ADVANCED.some(([, id]) => id === input.id)) {
            incidentsAdvancedTexts();
        }
        if (input.closest('.inc-drawer-body') && !input.closest('.inc-test')) incidentsUpdateDirty();
    });
}

async function openIncidentSettings() {
    const drawer = document.getElementById('incidents-drawer');
    if (!drawer || typeof drawer.showModal !== 'function') return;
    bindIncidentsDrawer(drawer);
    drawer.classList.remove('is-closing');
    if (!drawer.open) drawer.showModal();
    await fillIncidentSettings();
}

function closeIncidentSettings() {
    const drawer = document.getElementById('incidents-drawer');
    if (!drawer || !drawer.open || drawer.classList.contains('is-closing')) return;
    incidentsDrawerDirty = false;
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
        drawer.close();
        return;
    }
    drawer.classList.add('is-closing');
    setTimeout(() => { if (drawer.open) drawer.close(); }, 180);
}

function readIncidentSettings() {
    const checked = (id) => { const el = document.getElementById(id); return !!(el && el.checked); };
    const number = (id) => { const el = document.getElementById(id); return el ? Number(el.value) : null; };
    const detectors = {};
    document.querySelectorAll('#incidents-detectors .inc-det').forEach((card) => {
        const on = card.querySelector('[data-field="enabled"]');
        const level = card.querySelector('[data-field="sensitivity"]:checked');
        detectors[card.dataset.key] = { enabled: !!(on && on.checked), sensitivity: level ? Number(level.value) : 3 };
    });
    const fixes = {};
    document.querySelectorAll('#incidents-fixes .inc-fixrow').forEach((row) => {
        const mode = row.querySelector('input[data-fix]:checked');
        if (mode) fixes[row.dataset.fix] = mode.value;
    });
    // a page without the fold (an old copy in the browser cache) sends none of its keys, so they keep their values
    const advanced = {};
    INCIDENT_ADVANCED.forEach(([key, id]) => {
        const el = document.getElementById(id);
        if (el) advanced[key] = Number(el.value);
    });
    INCIDENT_TEXTS.forEach((key) => { const el = document.getElementById(INCIDENT_FIELD_ID[key]); if (el) advanced[key] = el.value.trim(); });
    return {
        ...advanced,
        enabled: checked('incidents-enabled'),
        learnFromVerdicts: checked('incidents-learn'),
        offerFixes: checked('incidents-offer-fixes'),
        faultEmails: checked('incidents-fault-emails'),
        fixes,
        detectors,
        advisor: { enabled: checked('incidents-advisor'), model: (document.getElementById('incidents-advisor-model') || {}).value || 'qwen2.5:3b' },
        quietHours: checked('incidents-quiet'),
        intervalSeconds: number('incidents-interval'),
        retentionDays: number('incidents-retention'),
        keepIncidentsDays: number('incidents-keep')
    };
}

// The control behind a dotted field name from a 400 answer ('intervalSeconds', 'detectors.spike.sensitivity', 'fixes.start-kiosk')
function incidentsFieldControl(field) {
    const parts = String(field || '').split('.');
    if (parts[0] === 'detectors' && parts.length === 3 && /^[A-Za-z]+$/.test(parts[1])) {
        return parts[2] === 'sensitivity'
            ? document.querySelector(`#incidents-detectors [data-detector="${parts[1]}"][data-field="sensitivity"]:checked`)
            : document.querySelector(`#incidents-detectors [data-detector="${parts[1]}"][data-field="enabled"]`);
    }
    if (parts[0] === 'fixes' && /^[a-z-]+$/.test(parts[1] || '')) return document.querySelector(`#incidents-fixes input[data-fix="${parts[1]}"]:checked`);
    if (parts[0] === 'advisor') return document.getElementById(parts[1] === 'model' ? 'incidents-advisor-model' : 'incidents-advisor');
    return INCIDENT_FIELD_ID[parts[0]] ? document.getElementById(INCIDENT_FIELD_ID[parts[0]]) : null;
}

const incidentsChangeLine = (c) => `${c.label} ${c.before} → ${c.after}`;

// "Saved: Check every 1 min → 2 min", so the admin sees what really changed
function incidentsSavedText(changes) {
    const list = changes || [];
    if (!list.length) return 'Saved';
    const more = list.length > 2 ? `; and ${list.length - 2} more` : '';
    return `Saved: ${list.slice(0, 2).map(incidentsChangeLine).join('; ')}${more}`;
}

function incidentsConfirmRisk(check) {
    const lines = ['This save changes:', ...(check.changes || []).map((c) => `• ${incidentsChangeLine(c)}`), ''];
    (check.warnings || []).forEach((w) => lines.push(w.text));
    return uiConfirm({ title: 'Save settings that watch the kiosk less?', message: lines.join('\n'), confirmText: 'Save anyway', cancelText: 'Keep editing' });
}

async function saveIncidentSettings() {
    if (incidentsSettingsBusy || !incidentsIsAdmin() || !incidentsSettingsData) return;
    const form = readIncidentSettings();
    const buttons = [document.getElementById('incidents-settings-save'), document.getElementById('incidents-settings-cancel')].filter(Boolean);
    // a text typed while the save runs would count as saved, so the two fields wait for the answer
    const texts = [...document.querySelectorAll('#incidents-drawer input[type="text"]')];
    incidentsSettingsBusy = true;
    texts.forEach((el) => { el.readOnly = true; });
    buttons.forEach((b) => { b.disabled = true; });
    document.querySelectorAll('#incidents-drawer [aria-invalid]').forEach((el) => el.removeAttribute('aria-invalid'));
    incidentsSettingsStatus('Saving', '');
    let saved = false;
    try {
        const back = await uiFileIsBack('incidents-problem', '/api/admin/aiops/settings', fillIncidentSettings);
        if (back) {
            incidentsSettingsStatus(back, 'error');
            return;
        }
        const { builtIn } = await incidentsFetch('/api/admin/aiops/settings'); // the file was damaged after this window was opened: every setting is saved, as it shows them
        const payload = incidentsSettingsData.problem || builtIn ? form : uiOnlyChanged(JSON.parse(incidentsDrawerSnapshot), form, incidentsSettingsData.settings);
        // who to call and the number are one setting: the name from here never stands beside a number that somebody else saved
        const pair = ['itName', 'itReach'];
        if (payload.seen && pair.some((key) => key in payload)) pair.forEach((key) => { payload[key] = form[key]; payload.seen[key] = incidentsSettingsData.settings[key]; });
        // what this save changes; an allowed value that leaves the kiosk less watched is confirmed first
        const check = await incidentsFetch('/api/admin/aiops/settings/review', { method: 'POST', body: JSON.stringify(payload) });
        if ((check.warnings || []).length && !(await incidentsConfirmRisk(check))) {
            incidentsSettingsStatus('Unsaved changes', 'dirty');
            return;
        }
        await incidentsFetch('/api/admin/aiops/settings', { method: 'PUT', body: JSON.stringify(payload) });
        uiFileProblem('incidents-problem', null);
        // the drawer stays open; a saved level resets what was learned, so the detector cards are drawn again
        const fresh = await incidentsFetch('/api/admin/aiops/settings').catch(() => null);
        if (fresh) {
            incidentsSettingsData = { ...fresh, settings: { ...incidentsSettingsData.settings, ...Object.fromEntries(['detectors', ...Object.keys(payload)].map((key) => [key, fresh.settings[key]])) } }; // the other fields still show what the window was opened with
            renderIncidentDetectors(fresh, fresh.settings || {});
        }
        incidentsDrawerSnapshot = JSON.stringify(readIncidentSettings());
        incidentsDrawerDirty = false;
        incidentsSettingsStatus(incidentsSavedText(check.changes), 'saved');
        loadIncidents(true);
        saved = true;
    } catch (error) {
        // shown in the drawer itself: a toast would sit under it
        incidentsSettingsStatus(error.message, 'error');
        const control = incidentsFieldControl(error.field);
        if (control) {
            // a field in the folded Advanced part is shown first
            const fold = control.closest('details');
            if (fold) fold.open = true;
            control.setAttribute('aria-invalid', 'true');
            control.focus();
        }
    } finally {
        incidentsSettingsBusy = false;
        texts.forEach((el) => { el.readOnly = false; });
        const close = document.getElementById('incidents-settings-cancel');
        if (close) close.disabled = false;
        incidentsSaveButtonState();
    }
    // Save greys out after a save, so the keyboard moves on to Close
    if (saved) {
        const close = document.getElementById('incidents-settings-cancel');
        if (close) close.focus();
    }
}

async function raiseTestIncident() {
    const button = document.getElementById('incidents-test-btn');
    const select = document.getElementById('incidents-test-kind');
    const result = document.getElementById('incidents-test-result');
    if (button) button.disabled = true;
    if (result) { result.textContent = ''; result.classList.remove('is-error'); }
    try {
        const data = await incidentsFetch('/api/admin/aiops/test-incident', { method: 'POST', body: JSON.stringify({ kind: select ? select.value : 'cpu' }) });
        const id = data.incident && data.incident.id;
        if (result) result.textContent = id ? `Test incident #${id} opened. Close this panel to see it; it closes by itself in 10 minutes.` : 'Test incident opened.';
        if (id && typeof mtShowIncident === 'function') mtShowIncident(id);
        else if (id) incidentsSelected = String(id);
        await loadIncidents(true);
    } catch (error) {
        if (result) { result.textContent = error.message; result.classList.add('is-error'); }
    } finally {
        if (button) button.disabled = false;
    }
}
// <Jun Kai end>
