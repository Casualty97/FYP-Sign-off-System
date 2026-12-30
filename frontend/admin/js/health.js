// Owner: Role 3, Jun Kai.
// System health page: GET /api/admin/health, a status line, the open incidents in short under it (incidents.js; the
// full list is on the Maintenance & Diagnostics page), one card per check (the ones that need a look first, each with its last 24 hours
// from GET /api/admin/health/history) and the tablets table.
// <Jun Kai start>
// Since supervisor meeting 03 (4 Nov 2026) each admin chooses which checks the page shows and runs
// (GET/PUT /api/admin/health/layout). Placeholder cards hold the layout while the checks run, so nothing jumps.
let healthRefreshTimer = null;
let tabletRefreshTimer = null;
let tabletRefreshInFlight = false;
let liveTabletCheck = null;
let healthLoading = false;
let healthReloadQueued = false;
let healthLayout = null;   // { options: [{ key, label, description }], hidden: [keys] }
let healthLast = null;     // the last answer from GET /api/admin/health
let healthError = null;    // the message of the last failed check run, cleared by the next good one
let healthCardMarkup = []; // the HTML of each card as last drawn, in page order
let healthHistory = null;  // GET /api/admin/health/history: { from, slotMs, slots, checks: { key: 'oow-...' } }
let healthHistoryAt = 0;
let healthHistoryNote = '';

// off: switched off on purpose (Ollama while Local AI models is off), never counted as a problem
const HEALTH_STATUS_LABEL = { ok: 'Healthy', warn: 'Needs a look', down: 'Down', unknown: 'Unknown', off: 'Off' };
const HEALTH_STATUS_TONE = { ok: 'ok', warn: 'warn', down: 'down', unknown: 'muted', off: 'muted' };
const HEALTH_ICON_NAME = { database: 'database', kiosk: 'monitor', disk: 'disk', server: 'server', ollama: 'brain', email: 'mail', tablets: 'tablet', automation: 'clock', incidents: 'alert' };
const HEALTH_ORDER = ['database', 'kiosk', 'ollama', 'email', 'disk', 'server', 'automation', 'tablets', 'incidents'];
const HEALTH_LABEL = {
    database: 'MySQL database', kiosk: 'Kiosk server (:3003)', ollama: 'Local AI (Ollama)', email: 'Email (SMTP)',
    disk: 'Disk space', server: 'Server PC', automation: 'Schedules', tablets: 'Tablets', incidents: 'Incidents summary'
};
// 'incidents' is the incidents summary under the status line (incidents.js), never a card
const HEALTH_PANEL_KEYS = ['incidents'];
const HEALTH_BLOCK_WORD = { o: 'Healthy', w: 'Needs a look', d: 'Down', u: 'Unknown', '-': 'Not checked' };
// <Jun Kai end>

function healthRelativeTime(secondsAgo) {
    if (secondsAgo === null || secondsAgo === undefined) return '–';
    if (secondsAgo < 90) return `${Math.max(0, Math.round(secondsAgo))} s ago`;
    if (secondsAgo < 3600) return `${Math.round(secondsAgo / 60)} min ago`;
    if (secondsAgo < 86400) return `${Math.round(secondsAgo / 3600)} h ago`;
    return `${Math.round(secondsAgo / 86400)} d ago`;
}

function healthDetailLines(check) {
    const d = check.detail || {};
    switch (check.key) {
        case 'database': return [d.database ? `Database ${d.database} on ${d.host}` : null, d.hint];
        case 'ollama': return [d.models && d.models.length ? `Models: ${d.models.join(', ')}` : null, d.url ? `Endpoint ${d.url}` : null, d.hint];
        // <Jun Kai start>
        // the full folder path is long, so the card names the drive and the path sits in the tooltip
        case 'disk': return [d.path ? { text: `Project drive ${healthDriveName(d.path)}`, title: d.path } : null];
        // <Jun Kai end>
        case 'kiosk': return [d.status ? `Probe: ${d.status}` : null, d.hint];
        case 'email': return [check.limited ? 'Check now was pressed 5 times in 5 minutes, so this is the kept result. Try again in a few minutes.' : null,
            d.code !== 'not-set-up' ? null : healthIsSystemAdmin() ? { link: 'Enter an account on the Mail Account page', page: 'email-management' } : 'A System Admin can enter an account on the Mail Account page.', // <Jun Kai/>
            d.sender ? `Sender ${d.sender}` : null, d.error ? `Error: ${d.error}` : null, d.hint];
        // <Jun Kai start>
        // CPU and memory are the summary; the graphs and the forecast live on the Hardware page
        case 'server': return [
            d.uptime ? `PC up ${d.uptime}, app up ${d.processUptime} using ${d.processMemoryMb} MB` : null,
            { link: 'Graphs and forecast on the Hardware page', page: 'hardware' }
        ];
        // <Jun Kai end>
        case 'tablets': return [d.devices && d.devices.length ? `Online means a report in the last ${Math.round((d.onlineWindowSeconds || 180) / 60)} minutes` : 'Tablets report from the feedback page once a minute'];
        case 'automation': return [d.nextStop ? `Next stop ${formatPlannedTime(d.nextStop)}` : null, d.nextStart ? `Next start ${formatPlannedTime(d.nextStart)}` : null];
        default: return [];
    }
}

// <Jun Kai start>
function healthDriveName(path) {
    const drive = /^([A-Za-z]:)[\\/]/.exec(String(path));
    return drive ? drive[1] : String(path);
}

function healthCacheKey() {
    try { return `healthHidden:${sessionStorage.getItem('loggedUser') || ''}`; } catch { return 'healthHidden:'; }
}

// The last choice is kept in this browser only to draw the right placeholders before the server answers
function healthCachedHidden() {
    try {
        const value = JSON.parse(localStorage.getItem(healthCacheKey()) || '[]');
        return Array.isArray(value) ? value.filter((key) => HEALTH_ORDER.includes(key)) : [];
    } catch {
        return [];
    }
}

function healthRememberHidden(hidden) {
    try { localStorage.setItem(healthCacheKey(), JSON.stringify(hidden)); } catch { /* private window: fine */ }
}

const healthHidden = () => (healthLayout ? healthLayout.hidden : healthCachedHidden());
const healthVisibleKeys = () => HEALTH_ORDER.filter((key) => !healthHidden().includes(key));
const healthCardKeys = () => healthVisibleKeys().filter((key) => !HEALTH_PANEL_KEYS.includes(key));

// <Jun Kai start>
// The note behind the "i" on each card: how that check decides between healthy, needs a look and down. Fixed text; the
// numbers are the ones in backend/features/health/checks.js.
const HEALTH_NOTES = {
    database: ['MySQL database', '<div>Sends the database one small question and times the answer. Slower than 1 second is amber. No answer within 5 seconds is red.</div>'],
    kiosk: ['Kiosk server', '<div>Asks for the kiosk\'s feedback page on port 3003. Any answer except a server error counts as running.</div><div>The kiosk server is the second program that npm start runs, beside the admin server. It gives the wall screen on this PC its pages. The tablets load theirs from the admin server, so they keep working while the kiosk server is down.</div>'],
    ollama: ['Local AI (Ollama)', '<div>Asks Ollama on this PC which AI models are installed. No model is amber, no answer within 4 seconds is red. When the features that use it are switched off on the AI Settings page, this card is grey and Ollama is not asked.</div><div>It has no 24 hour strip, because it is checked only while this page is open.</div>'],
    email: ['Email', '<div>Tries the mail login. The result is kept for 5 minutes and marked "cached", because every try talks to the mail provider. Check now tries again when the last try is a minute old. After the same answer again it waits 5 and then 15 minutes, because many logins can lock the account. Until then it shows the kept result.</div>'],
    disk: ['Disk space', '<div>The used share of the drive the project is on. It turns amber and red at the alert lines set on the Hardware page (85 % and 95 % unless changed).</div>'],
    server: ['Server PC', '<div>CPU use measured over 0.4 seconds and the memory in use. Amber and red follow the alert lines of the Hardware page, where the graphs and the forecast are.</div>'],
    tablets: ['Tablets', '<div>Counts the devices that have the feedback page open and reported in time. Once a tablet has a name, only the named ones decide: amber when none of them reported within Offline after. Grey when no device has reported yet.</div><div>Any browser with the feedback page open counts, also one on a PC, because the page cannot tell a tablet from another device. Give each real tablet a name in the table under the cards: it then stays in the list, however many phones of visitors come after it.</div>'],
    automation: ['Schedules', '<div>Grey when automation is switched off on this machine. Amber in manual mode, or when automatic mode has no policy that is enabled and Active. Green otherwise, with the next stop and start.</div>']
};
const healthNote = (key) => (HEALTH_NOTES[key] ? uiInfo(HEALTH_NOTES[key][0], HEALTH_NOTES[key][1]) : '');
// <Jun Kai end>

// the warnings on a card whose check itself is fine: each is a note of its own, not a part of the small grey text
const healthWarnings = (check) => (check && check.detail && Array.isArray(check.detail.warnings) ? check.detail.warnings.filter(Boolean) : []);

function renderHealthCard(check) {
    const tone = HEALTH_STATUS_TONE[check.status] || 'muted';
    const word = check.key === 'email' && check.status === 'off' ? 'Not set up' : HEALTH_STATUS_LABEL[check.status] || check.status; // <Jun Kai/>
    const lines = healthDetailLines(check).filter(Boolean).map((line) => {
        if (typeof line === 'string') return `<div>${escapeHtmlSafe(line)}</div>`;
        if (line.link) return `<div><button type="button" class="health-card-link" data-page="${escapeHtmlSafe(line.page)}">${escapeHtmlSafe(line.link)}</button></div>`;
        return `<div title="${escapeHtmlSafe(line.title)}">${escapeHtmlSafe(line.text)}</div>`;
    }).join('');
    const label = escapeHtmlSafe(check.label);
    return `
        <div class="health-card health-${check.status}" data-key="${escapeHtmlSafe(check.key)}">
            <div class="health-card-top">
                <div class="health-card-icon">${uiIcon(HEALTH_ICON_NAME[check.key] || 'server', 18)}</div>
                <div class="health-card-heading">
                    <div class="health-card-title">${label}${healthNote(check.key)}</div>
                    <div class="health-card-side">${uiPill(tone, word)}</div>
                </div>
            </div>
            <div class="health-card-summary">${escapeHtmlSafe(check.summary || '')}${check.cached ? '<span class="health-cached">cached</span>' : ''}</div>
            ${healthWarnings(check).map((text) => `<p class="ui-note ui-note-warn health-card-warn">${escapeHtmlSafe(text)}</p>`).join('')}
            ${lines ? `<div class="health-card-detail">${typeof withItSupport === 'function' ? withItSupport(lines, healthLast ? healthLast.itSupport : null) : lines}</div>` : ''}
            ${healthHistoryStrip(check.key, check.status)}
        </div>`;
}

// The last 24 hours of one check: a block per half hour, the worst result in it (empty until the history has loaded)
function healthHistoryStrip(key, status) {
    if (!healthHistory || !Object.keys(healthHistory.checks).length) return '';
    const blocks = healthHistory.checks[key];
    if (!blocks) return `<div class="health-hist-none">${key === 'ollama' ? 'No 24-hour history: Ollama is checked only while this page is open.' : 'No result recorded in the last 24 hours.'}</div>`;
    const counts = {}, now = Date.now();
    const spans = [...blocks].map((letter, i) => {
        counts[letter] = (counts[letter] || 0) + 1;
        const start = healthHistory.from + i * healthHistory.slotMs;
        const worst = 'dwu'.includes(letter) ? 'worst result ' : '';
        return `<span class="health-h-${letter === '-' ? 'n' : letter}" title="${healthDay(start, now)}${healthClock(start)} to ${healthClock(start + healthHistory.slotMs)}: ${worst}${HEALTH_BLOCK_WORD[letter]}"></span>`;
    }).join('');
    const others = ['d', 'w', 'u', '-'].filter((letter) => counts[letter]).map((letter) => `${counts[letter]} ${HEALTH_BLOCK_WORD[letter].toLowerCase()}`);
    const label = `Last 24 hours, the worst result of each half hour: ${counts.o || 0} healthy${others.length ? `, ${others.join(', ')}` : ''}`;
    return `<div class="health-hist" role="img" aria-label="${escapeHtmlSafe(label)}">${spans}</div><div class="health-hist-cap"><span>24 h ago</span><span>now</span></div>${healthTimes(key, blocks, status)}`;
}

// A time of a check in the time zone of the kiosk, and the day before it when that is not today
const healthClock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { timeZone: 'Asia/Singapore', hour: 'numeric', minute: '2-digit' });
function healthDay(ms, now) {
    const day = (t) => Math.floor((t + 8 * 3600000) / 86400000), back = day(now) - day(ms);
    return back === 0 ? '' : back === 1 ? 'yesterday ' : `${new Date(ms).toLocaleDateString('en-SG', { timeZone: 'Asia/Singapore', day: 'numeric', month: 'short' })} `;
}

// Results in a row with the same state, in words: the time of the first and of the last such result. Nothing is said about the
// time after the last one. "since" stands only while the check still has that state, and when the oldest result of the 24 hours
// had it already, nobody knows when it began: "in every check". after: a time of yesterday stands right before it, so today is named
function healthStretchWords({ from, to, first }, now, still, after = false) {
    const day = healthDay(from, now) || (after ? 'today ' : ''), last = healthDay(to, now) || (day ? 'today ' : ''), start = healthClock(from), end = healthClock(to), half = (text) => text.split(/\s/).pop();
    if (still) return `${first ? 'in every check since' : 'since'} ${day}${start}`;
    if (day === last && start === end) return `${day || 'at '}${start}`;
    // "6:32 to 7:02 am": am or pm once, when both times have the same
    return `${first ? 'in every check from ' : ''}${day}${day === last && half(start) === half(end) ? start.split(/\s/)[0] : start} to ${day === last ? '' : last}${end}`;
}

// The times of the checks that were not healthy, because a tip shows only under a mouse. The newest three stand on the card, those
// of a check that was down before the others, and a button shows the rest. The server sends the newest ten of each state (history.js).
// An older server sends no times: then none stand here
const HEALTH_TIMES_SHOWN = 3;
const healthTimesOpen = new Set(); // the cards on which the button was pressed
function healthTimes(key, blocks, status) {
    const found = healthHistory.stretches && healthHistory.stretches[key];
    if (!found) return '';
    const now = Date.now(), states = { d: 'down', w: 'warn', u: 'unknown' }, of = (list, state) => list.filter((one) => one.state === state).reverse();
    const sent = Object.keys(states).flatMap((state) => of(found.list, state)), total = Object.values(found.total).reduce((sum, n) => sum + n, 0);
    const more = total - HEALTH_TIMES_SHOWN, open = healthTimesOpen.has(key), shown = open ? sent : sent.slice(0, HEALTH_TIMES_SHOWN);
    const said = Object.keys(states).filter((state) => of(shown, state).length)
        .map((state) => `<b>${HEALTH_BLOCK_WORD[state]}</b> ${of(shown, state).map((one, i, all) => healthStretchWords(one, now, one.still && states[state] === status, i > 0 && healthDay(all[i - 1].to, now) !== '')).join(', ').replace(/, at /g, ', ')}`).join('. ');
    const rest = open && total > sent.length ? ` These are the newest ${sent.length} of ${total} times. The blocks above show every half hour that had one.` : '';
    // two greys side by side: the line names the faint one too (it is the light one on a light page and the dark one on a dark page)
    const faint = blocks.includes('u') && blocks.includes('-') ? ' Faintest blocks: not checked.' : '';
    return `<p class="health-hist-when">${said}.${faint}${rest}${more > 0 ? ` <button type="button" class="ui-link" data-times="${escapeHtmlSafe(key)}" aria-expanded="${open}">${open ? 'Show fewer times' : `${more} more ${more === 1 ? 'time' : 'times'}`}</button>` : ''}</p>`;
}

// Refreshed at most once a minute: the background checks run every few minutes
async function loadHealthHistory() {
    if (Date.now() - healthHistoryAt < 60000) return;
    healthHistoryAt = Date.now();
    try {
        const response = await fetch('/api/admin/health/history', { cache: 'no-store' });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || 'History failed');
        healthHistory = data.history;
        healthHistoryNote = data.missing || '';
    } catch (error) {
        healthHistory = null;
        healthHistoryNote = '';
        console.error('❌ Could not load the health history:', error);
    }
    renderHealthCards();
    renderHealthLegend();
}

function renderHealthLegend() {
    const legend = document.getElementById('health-history-legend');
    const note = document.getElementById('health-history-note');
    if (!legend) return;
    const hasData = !!healthHistory && Object.keys(healthHistory.checks).length > 0;
    legend.hidden = !hasData && !healthHistoryNote && !healthHistory;
    legend.querySelectorAll('.health-legend-key').forEach((key) => { key.hidden = !hasData; });
    if (note) note.textContent = healthHistoryNote || (hasData ? 'One block is half an hour and shows the worst result in it.' : 'The 24-hour history fills in while the server runs: the background checks run every few minutes.');
}

function renderHealthPlaceholder(key) {
    return `
        <div class="health-card is-skeleton" data-key="${key}" aria-busy="true">
            <div class="health-card-top">
                <div class="health-card-icon">${uiIcon(HEALTH_ICON_NAME[key] || 'server', 18)}</div>
                <div class="health-card-heading">
                    <div class="health-card-title">${escapeHtmlSafe(HEALTH_LABEL[key] || key)}</div>
                    <div class="health-card-side">${uiPill('muted', 'Checking')}</div>
                </div>
            </div>
            <span class="health-skel" style="width: 64%"></span>
            <span class="health-skel" style="width: 42%"></span>
        </div>`;
}

// Cards for the checks this admin shows: the last result when there is one, a placeholder otherwise.
// Checks are hidden and shown again under Customise only (the cards have no cross since 9 Nov 2026).
function renderHealthCards() {
    const cards = document.getElementById('health-cards');
    if (!cards) return;
    bindHealthControls();
    const visible = healthCardKeys();
    if (!visible.length) {
        const text = healthVisibleKeys().length ? 'No checks are shown on this page. The incidents summary above still runs.' : 'Nothing is monitored on this page.';
        cards.innerHTML = `<div class="health-empty">${text}<br><button type="button" class="ui-btn ui-btn-secondary" onclick="showAllHealthOptions()">Show all</button></div>`;
        healthCardMarkup = [];
    } else {
        const byKey = new Map(((healthLast && healthLast.checks) || []).map((check) => [check.key, check]));
        // the checks that need a look come first, under their own heading (12 Nov 2026 design); the ones switched off
        // on purpose go last, under theirs
        const statusOf = (key) => (byKey.has(key) ? byKey.get(key).status : null);
        const look = visible.filter((key) => byKey.has(key) && !['ok', 'off'].includes(statusOf(key)));
        const off = visible.filter((key) => statusOf(key) === 'off');
        const rest = visible.filter((key) => !look.includes(key) && !off.includes(key));
        const items = [];
        const heading = (key, title) => items.push({ key, html: `<div class="health-group" data-key="${key}">${title}</div>` });
        const cardsOf = (keys) => keys.forEach((key) => items.push({ key, html: (byKey.has(key) ? renderHealthCard(byKey.get(key)) : renderHealthPlaceholder(key)).trim() }));
        if (look.length) heading('#look', 'Needs a look');
        cardsOf(look);
        if (look.length && rest.length) heading('#fine', 'Healthy');
        cardsOf(rest);
        if (off.length && (look.length || rest.length)) heading('#off', off.includes('email') ? 'Switched off or not set up' : 'Switched off');
        cardsOf(off);
        const keys = items.map((item) => item.key);
        const markup = items.map((item) => item.html);
        // the 30-second refresh swaps only the cards whose text changed, so hover and the rest of the grid stay still
        const sameCards = [...cards.children].map((el) => el.dataset.key).join(',') === keys.join(',');
        if (sameCards) {
            markup.forEach((html, i) => {
                if (healthCardMarkup[i] === html) return;
                // a button of this card that has the keyboard keeps it
                const buttons = () => [...cards.children[i].querySelectorAll('button')], at = buttons().indexOf(document.activeElement);
                cards.children[i].outerHTML = html;
                if (at >= 0) (buttons()[at] || buttons()[0])?.focus({ preventScroll: true });
            });
        } else {
            cards.innerHTML = markup.join('');
        }
        healthCardMarkup = markup;
    }
}

// The Tablets list is the one panel under the cards; it follows the Tablets check in Customise
function renderHealthPanels() {
    const showTablets = healthVisibleKeys().includes('tablets');
    const tablets = document.getElementById('health-tablets-card');
    if (tablets) tablets.hidden = !showTablets;
    const tabletCheck = healthTabletCheck();
    if (showTablets && tabletCheck) renderHealthTablets(tabletCheck);
    // the incidents summary (incidents.js) follows the Incidents summary option and refreshes with every health cycle
    const incidents = document.getElementById('health-incidents-summary');
    const showIncidents = healthVisibleKeys().includes('incidents');
    if (incidents) incidents.hidden = !showIncidents;
    if (showIncidents && typeof loadIncidentsSummary === 'function') loadIncidentsSummary();
}

// The status line at the top: one sentence, the counts, and a tint for the worst state. It counts only the checks
// on the page.
let healthStatusDrawn = {};
// A line is written only when its words changed: a screen reader says a line again each time it is written
// names: which checks are not healthy, only for a screen reader. The cards show it, but when one check gets well while another one fails,
// the sentence stays the same and nothing would be said
function setHealthStatus(tone, line, sub, counts, names = '') {
    const card = document.getElementById('health-status');
    if (!card) return;
    const write = (id, key, value, put) => {
        const element = document.getElementById(id);
        if (!element || healthStatusDrawn[key] === value) return;
        put(element);
        healthStatusDrawn[key] = value;
    };
    write('health-status', 'tone', tone, (el) => { el.className = `ui-card health-status health-status-${tone}`; });
    write('health-status-mark', 'mark', tone, (el) => { el.innerHTML = uiIcon({ ok: 'check', warn: 'alert', down: 'cross', muted: 'clock' }[tone] || 'info', 22); });
    write('health-status-line', 'line', line, (el) => { el.textContent = line; });
    write('health-summary-text', 'sub', sub, (el) => { el.textContent = sub; });
    write('health-status-names', 'names', names, (el) => { el.textContent = names; });
    const words = (counts || []).map(([n, word]) => `<span><b>${n}</b>${escapeHtmlSafe(word)}</span>`).join('');
    write('health-status-counts', 'counts', words, (el) => { el.innerHTML = words; });
}

function renderHealthSummary() {
    const at = document.getElementById('health-checked-at');
    const visible = healthCardKeys();
    if (!visible.length) {
        setHealthStatus('muted', 'Nothing selected', 'Open Customise to choose what this page monitors.');
        if (at) at.textContent = '';
        return;
    }
    if (healthError) {
        setHealthStatus('down', 'Checks unavailable', `Could not run the checks: ${healthError}`);
        return;
    }
    if (!healthLast) return;
    const checks = healthLast.checks.filter((check) => visible.includes(check.key));
    const counts = { ok: 0, warn: 0, down: 0, unknown: 0 };
    for (const check of checks) counts[check.status] = (counts[check.status] || 0) + 1;
    counts.unknown += Math.max(0, visible.length - checks.length); // a card that was switched on just now has no result either
    const offWords = checks.some((check) => check.key === 'email' && check.status === 'off') ? 'switched off or not set up' : 'switched off'; // a mail account
    // only a check that was healthy counts as healthy: one without a result or switched off never does
    const calm = counts.unknown ? (counts.ok ? `No faults found, ${counts.unknown === 1 ? '1 check' : `${counts.unknown} checks`} gave no result` : 'No check has a result yet')
        : counts.ok ? 'All checks healthy' : `Every check here is ${offWords}`;
    const time = new Date(healthLast.checkedAt).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
    const old = Math.abs(Date.now() - healthLast.readAt) > 90000; // three rounds of this page (startHealthPolling)
    // settings files that need a look (backend/core/settingsFile.js) are told here, because a card can be hidden
    const files = Array.isArray(healthLast.settingsFiles) ? healthLast.settingsFiles : [];
    const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    // a healthy check can carry warnings (stored emails that do not open): the check answers, and somebody has to read them
    const notes = healthLast.checks.reduce((n, check) => n + healthWarnings(check).length, 0);
    const state = counts.down ? 'down' : counts.warn || files.length || (notes && !old) ? 'warn' : counts.unknown || !counts.ok || old ? 'muted' : 'ok';
    const line = state === 'down' ? `${plural(counts.down, 'check is', 'checks are')} down`
        : counts.warn ? `${plural(counts.warn, 'check needs', 'checks need')} a look`
            : files.length ? `${plural(files.length, 'settings file needs', 'settings files need')} a look` : old ? `Last checked at ${time}` : notes ? `${counts.unknown ? 'No faults found' : counts.ok ? 'All checks answer' : `Every check here is ${offWords}`}, ${plural(notes, 'warning', 'warnings')} to read` : calm;
    const parts = [];
    if (counts.down) parts.push(`${counts.down} down`);
    if (counts.warn) parts.push(`${counts.warn} need${counts.warn === 1 ? 's' : ''} a look`);
    if (counts.unknown) parts.push(`${counts.unknown} unknown`);
    if (counts.off) parts.push(`${counts.off} ${offWords}`);
    const lookAt = counts.down || counts.warn || counts.unknown;
    const sub = parts.length ? `${counts.ok} healthy, ${parts.join(', ')}.${lookAt ? ' The ones to look at are listed first.' : ''}` : `All ${counts.ok} checks on this page are healthy.`;
    // the top of the page names the cards that carry the warnings
    const warned = healthLast.checks.filter((check) => healthWarnings(check).length).map((check) => `${plural(healthWarnings(check).length, 'warning', 'warnings')} on the ${check.label} card${visible.includes(check.key) ? '' : ', which is hidden under Customise'}.`);
    const named = [['down', 'Down'], ['warn', 'Needs a look'], ['unknown', 'Unknown']].map(([status, word]) => [word, checks.filter((check) => check.status === status).map((check) => check.label)])
        .filter(([, list]) => list.length).map(([word, list]) => `${word}: ${list.join(', ')}.`);
    const shown = [[counts.ok, 'healthy']];
    if (counts.warn) shown.push([counts.warn, counts.warn === 1 ? 'needs a look' : 'need a look']);
    if (counts.down) shown.push([counts.down, 'down']);
    if (counts.unknown) shown.push([counts.unknown, 'unknown']);
    if (counts.off) shown.push([counts.off, 'off']);
    setHealthStatus(state, line, [...files.map((file) => file.text), old ? `These results are from ${time}, no newer ones came since.` : '', sub, ...warned].filter(Boolean).join(' '), shown, named.join(' '));
    if (at) at.textContent = `Checked at ${time}`;
}
// <Jun Kai end>

// <Jun Kai start>
let healthRenaming = null; // the tablet whose name is being typed
let healthRenameError = '';
let healthSwipedTablet = null;
const HEALTH_NAME_ORDER = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

function healthTabletCheck() {
    return liveTabletCheck || ((healthLast && healthLast.checks) || []).find((c) => c.key === 'tablets') || null;
}

// same order as the server: named tablets first in number order, the rest as they came
function healthSortDevices(devices) {
    return devices.slice().sort((a, b) => {
        if (!a.name || !b.name) return (a.name ? 0 : 1) - (b.name ? 0 : 1);
        return HEALTH_NAME_ORDER.compare(a.name, b.name);
    });
}

function healthDeviceCell(d) {
    const agent = String(d.user_agent || '');
    const kind = /android/i.test(agent) ? 'Android tablet' : /iphone|ipad/i.test(agent) ? 'iOS device' : /windows/i.test(agent) ? 'Windows PC' : 'Browser';
    const deviceName = d.label || d.device_id;
    const id = escapeHtmlSafe(d.device_id);
    if (healthRenaming === d.device_id) {
        return `<form class="health-rename" data-device="${id}" novalidate>
                    <input class="ui-input" type="text" maxlength="40" autocomplete="off" value="${escapeHtmlSafe(d.name || '')}" placeholder="${escapeHtmlSafe(deviceName)}" aria-label="Name for ${escapeHtmlSafe(deviceName)}" aria-describedby="health-rename-help"${healthRenameError ? ' aria-invalid="true"' : ''}>
                    <div class="ui-help${healthRenameError ? ' is-error' : ''}" id="health-rename-help"${healthRenameError ? ' role="alert"' : ''}>${escapeHtmlSafe(healthRenameError || 'A name or a number. Leave it empty to use the device name.')}</div>
                    <button type="submit" class="ui-btn ui-btn-primary">Save</button>
                    <button type="button" class="ui-btn ui-btn-secondary" data-rename-cancel>Cancel</button>
                </form>`;
    }
    const shown = d.name || deviceName;
    return `<div class="health-device-cell">
                <div class="health-device-text">
                    <div class="health-device">${escapeHtmlSafe(shown)}</div>
                    <div class="ui-muted">${d.name ? `<span class="health-nowrap">${escapeHtmlSafe(deviceName)}</span> · ` : ''}<span class="health-nowrap">${escapeHtmlSafe(kind)}</span></div>
                </div>
                <button type="button" class="ui-btn ui-btn-icon health-rename-btn" data-rename="${id}" aria-label="Rename ${escapeHtmlSafe(shown)}" title="Rename">${uiIcon('edit', 15)}</button>
            </div>`;
}

function healthBatteryCell(device) {
    const level = device.battery_level;
    if (!Number.isInteger(level) || level < 0 || level > 100) {
        return '<span class="ui-muted">No battery reading</span>';
    }

    if (!device.online) {
        return `<span class="ui-muted">Last reported <strong>${level}%</strong> · ${escapeHtmlSafe(healthRelativeTime(device.seconds_ago))}</span>`;
    }

    const state = device.charging === 1 || device.charging === true
        ? 'Charging'
        : device.charging === 0 || device.charging === false ? 'On battery' : '';
    const warning = level < 30 ? uiPill('warn', 'Low battery') : '';
    return `<div class="health-battery">
                <div class="health-battery-label"><strong>${level}%</strong>${state ? `<span class="ui-muted">${state}</span>` : ''}${warning}</div>
                <meter class="health-battery-meter" min="0" max="100" low="30" high="60" optimum="100" value="${level}" aria-label="Battery level"></meter>
            </div>`;
}

function healthTabletStatus(device) {
    return device.online ? uiPill('ok', 'Online')
        : `${uiPill('muted', 'Offline')}<div class="ui-muted health-ago">${escapeHtmlSafe(healthRelativeTime(device.seconds_ago))}</div>`;
}

// <Jun Kai start>
// ---- Offline after: when a quiet tablet counts as offline, for every admin (a System Admin changes it) ----
let healthOfflineBusy = false;
const healthIsSystemAdmin = () => { try { return sessionStorage.getItem('userRole') === 'system_admin'; } catch { return false; } };

// The list shows the minutes the server used for this answer; not while it is being changed
function renderHealthOfflineAfter(check) {
    const select = document.getElementById('health-offline-after');
    if (!select) return;
    const admin = healthIsSystemAdmin();
    select.disabled = !admin || healthOfflineBusy;
    select.title = admin ? '' : 'Only a System Admin can change this';
    const seconds = check && check.detail && check.detail.onlineWindowSeconds;
    if (!seconds || healthOfflineBusy || document.activeElement === select) return;
    const minutes = String(Math.round(seconds / 60));
    if (![...select.options].some((option) => option.value === minutes)) select.add(new Option(`${minutes} min`, minutes));
    // <Jun Kai start> while the file with the minutes cannot be used, a first line, so that the same minutes can be chosen again
    const again = [...select.options].find((option) => !option.value);
    if (again) again.remove();
    const broken = Boolean(healthLast && healthLast.offlineAfterBroken);
    if (broken) select.add(new Option(`${minutes} min, choose again`, ''), 0);
    select.value = broken ? '' : minutes;
    // <Jun Kai end>
    select.dataset.saved = minutes;
}

async function saveHealthOfflineAfter() {
    const select = document.getElementById('health-offline-after');
    if (!select || healthOfflineBusy || !healthIsSystemAdmin()) return;
    const minutes = Number(select.value);
    if (!minutes) return;
    healthOfflineBusy = true;
    select.disabled = true;
    try {
        const response = await fetch('/api/admin/health/settings', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ tabletOfflineMinutes: minutes }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || 'Save failed');
        select.dataset.saved = String(minutes);
        showNotification(`A tablet now counts as offline after ${minutes} minutes without a report`, 'success');
    } catch (error) {
        if (select.dataset.saved) select.value = select.dataset.saved;
        showNotification(`Could not save: ${error.message}`, 'error');
    } finally {
        healthOfflineBusy = false;
        select.disabled = !healthIsSystemAdmin();
    }
    loadHealth();
}
// <Jun Kai end>

function renderHealthTablets(check, force) {
    const body = document.getElementById('health-tablets');
    if (!body) return;
    bindHealthTablets();
    renderHealthOfflineAfter(check); // <Jun Kai/>
    // the 30-second refresh must not wipe a name that is being typed; the table catches up when it closes
    if (!force && healthRenaming && body.querySelector('.health-rename')) return;
    const devices = (check && check.detail && check.detail.devices) || [];
    if (!devices.length) {
        body.innerHTML = `<tr><td colspan="5" class="ui-empty">${escapeHtmlSafe(check && check.summary ? check.summary : 'No tablet has reported yet')}</td></tr>`;
        return;
    }
    const canRemove = sessionStorage.getItem('userRole') === 'system_admin';
    body.innerHTML = devices.map((d) => {
        const id = escapeHtmlSafe(d.device_id);
        const revealed = canRemove && healthSwipedTablet === d.device_id;
        return `<tr class="${d.online ? '' : 'health-row-offline'}${revealed ? ' health-device-swiped' : ''}"${canRemove ? ` data-tablet-swipe="${id}" tabindex="0"` : ''}>
                    <td>${healthDeviceCell(d)}</td>
                    <td>${escapeHtmlSafe(d.page || '–')}</td>
                    <td data-tablet-status>${healthTabletStatus(d)}</td>
                    <td data-battery-device="${id}">${healthBatteryCell(d)}</td>
                    <td class="ui-muted">${escapeHtmlSafe(d.ip || '–')}${canRemove ? `<button type="button" class="health-row-remove" data-remove-tablet="${id}" aria-label="Remove ${escapeHtmlSafe(d.name || d.label || d.device_id)}">${uiIcon('trash', 15)} Remove</button>` : ''}</td>
                </tr>`;
    }).join('');
}

function bindHealthTablets() {
    const body = document.getElementById('health-tablets');
    if (!body || body.dataset.bound) return;
    body.dataset.bound = '1';
    let swipe = null;
    function revealDevice(id) {
        healthSwipedTablet = id;
        for (const row of body.querySelectorAll('[data-tablet-swipe]')) {
            row.classList.toggle('health-device-swiped', row.dataset.tabletSwipe === id);
        }
    }
    body.addEventListener('pointerdown', (event) => {
        const cell = event.target.closest('[data-tablet-swipe]');
        if (!cell || !event.isPrimary || event.button !== 0 || event.target.closest('button, input, form')) return;
        swipe = { id: cell.dataset.tabletSwipe, pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        body.setPointerCapture(event.pointerId);
        if (event.pointerType === 'mouse') event.preventDefault();
    });
    body.addEventListener('lostpointercapture', (event) => {
        if (swipe?.pointerId === event.pointerId) swipe = null;
    });
    body.addEventListener('pointerup', (event) => {
        if (swipe?.pointerId !== event.pointerId) return;
        const start = swipe;
        swipe = null;
        const dx = event.clientX - start.x;
        const dy = event.clientY - start.y;
        if (Math.abs(dx) < 55 || Math.abs(dx) < Math.abs(dy) * 1.5) return;
        revealDevice(dx < 0 ? start.id : null);
    });
    body.addEventListener('click', (event) => {
        const open = event.target.closest('[data-rename]');
        const remove = event.target.closest('[data-remove-tablet]');
        if (remove) void removeHealthTablet(remove.dataset.removeTablet);
        else if (open) startHealthRename(open.dataset.rename);
        else if (event.target.closest('[data-rename-cancel]')) stopHealthRename();
    });
    body.addEventListener('submit', (event) => {
        const form = event.target.closest('.health-rename');
        if (!form) return;
        event.preventDefault();
        saveHealthRename(form);
    });
    body.addEventListener('keydown', (event) => {
        if (event.target.matches('[data-tablet-swipe]') && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
            event.preventDefault();
            revealDevice(event.key === 'ArrowLeft' ? event.target.dataset.tabletSwipe : null);
            return;
        }
        if (event.key === 'Escape' && event.target.closest('.health-rename')) {
            event.preventDefault();
            stopHealthRename();
        }
    });
}

async function removeHealthTablet(deviceId) {
    const check = healthTabletCheck();
    const device = check?.detail?.devices.find(item => item.device_id === deviceId);
    if (!device) return;
    const name = device.name || device.label || deviceId;
    const dialog = document.getElementById('health-remove-dialog');
    if (!dialog || dialog.open) return;
    document.getElementById('health-remove-name').textContent = name;
    dialog.returnValue = '';
    const confirmed = await new Promise(resolve => {
        dialog.addEventListener('close', () => resolve(dialog.returnValue === 'remove'), { once: true });
        dialog.showModal();
    });
    if (!confirmed) return;

    try {
        const response = await fetch(`/api/admin/health/tablets/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || 'Could not remove the device entry');
        const currentCheck = healthTabletCheck();
        if (currentCheck?.detail?.devices) {
            currentCheck.detail.devices = currentCheck.detail.devices.filter(item => item.device_id !== deviceId);
            if (!currentCheck.detail.devices.length) currentCheck.summary = 'No tablet has reported yet';
            renderHealthTablets(currentCheck);
        }
        if (healthSwipedTablet === deviceId) healthSwipedTablet = null;
        showNotification('Device removed', 'success');
        void loadHealth();
    } catch (error) {
        showNotification(error.message, 'error');
    }
}

function startHealthRename(deviceId) {
    healthRenaming = deviceId;
    healthRenameError = '';
    renderHealthTablets(healthTabletCheck(), true);
    const input = document.querySelector('#health-tablets .health-rename input');
    if (input) {
        input.focus();
        input.select();
    }
}

function stopHealthRename() {
    const deviceId = healthRenaming;
    healthRenaming = null;
    healthRenameError = '';
    renderHealthTablets(healthTabletCheck(), true);
    const button = deviceId && document.querySelector(`#health-tablets [data-rename="${deviceId}"]`);
    if (button) button.focus();
}

async function saveHealthRename(form) {
    const deviceId = form.dataset.device;
    const typed = form.querySelector('input').value;
    form.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
        const response = await fetch(`/api/admin/health/tablets/${encodeURIComponent(deviceId)}/name`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: typed })
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || 'Could not save the name');
        const check = healthTabletCheck();
        const devices = (check && check.detail && check.detail.devices) || [];
        const device = devices.find((d) => d.device_id === deviceId);
        if (device) {
            device.name = data.name;
            check.detail.devices = healthSortDevices(devices);
        }
        showNotification(data.name ? `Tablet renamed to "${data.name}"` : 'The tablet shows its device name again', 'success');
        stopHealthRename();
    } catch (error) {
        healthRenameError = error.message;
        renderHealthTablets(healthTabletCheck(), true);
        const input = document.querySelector('#health-tablets .health-rename input');
        if (input) {
            input.value = typed;
            input.focus();
            input.select();
        }
    }
}
// <Jun Kai end>

// <Jun Kai start>
function renderHealth(health) {
    healthLast = { ...health, readAt: Date.now() };
    healthError = null;
    // another tab or admin session may have changed the saved choice: the server's list wins
    if (Array.isArray(health.hidden) && healthLayout && health.hidden.join(',') !== healthLayout.hidden.join(',')) {
        healthLayout.hidden = HEALTH_ORDER.filter((key) => health.hidden.includes(key));
        healthRememberHidden(healthLayout.hidden);
        renderHealthOptions();
    }
    renderHealthCards();
    renderHealthPanels();
    renderHealthSummary();
    if (healthToTablets) showHealthTablets();
}

// opens this page at the Tablets list. The cards above the list only have their height once the first answer is drawn
let healthToTablets = false;
function showHealthTablets() {
    if (!healthToTablets) showPage('health');
    healthToTablets = !healthLast;
    if (healthLast) document.getElementById('health-tablets-card')?.scrollIntoView({ block: 'start' });
}

async function loadHealthLayout() {
    try {
        const response = await fetch('/api/admin/health/layout', { cache: 'no-store' });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || 'Could not load the monitoring options');
        healthLayout = { options: data.options, hidden: data.hidden || [] };
        healthRememberHidden(healthLayout.hidden);
    } catch (error) {
        console.error('❌ Could not load the health layout:', error);
        healthLayout = { options: HEALTH_ORDER.map((key) => ({ key, label: HEALTH_LABEL[key], description: '' })), hidden: healthCachedHidden() };
    }
    renderHealthOptions();
}

async function loadHealth(refresh) {
    if (!document.getElementById('health-page')) return;
    if (healthLoading) {
        healthReloadQueued = true;
        return;
    }
    healthLoading = true;
    const button = document.getElementById('health-refresh-btn');
    if (button) button.disabled = true;
    try {
        if (!healthLast) {
            renderHealthCards();
            renderHealthPanels();
        }
        if (!healthLayout) {
            const before = healthHidden().join(',');
            await loadHealthLayout();
            if (!healthLast && healthHidden().join(',') !== before) {
                renderHealthCards();
                renderHealthPanels();
            }
        }
        // the incidents summary answers at once, so it is asked before the slow checks
        if (healthVisibleKeys().includes('incidents') && typeof loadIncidentsSummary === 'function') loadIncidentsSummary();
        if (!healthCardKeys().length) {
            renderHealthSummary();
            return;
        }
        const response = await fetch('/api/admin/health' + (refresh === 'email' ? '?refresh=email' : ''), { cache: 'no-store' });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || 'Health checks failed');
        renderHealth(data.health);
        loadHealthHistory();
    } catch (error) {
        console.error('❌ Error loading health:', error);
        healthError = error.message;
        setHealthStatus('down', 'Checks unavailable', `Could not run the checks: ${error.message}`);
        // <Jun Kai start> nothing was read yet: the cards stop saying Checking, and the list of tablets does not say "none"
        if (!healthLast) {
            document.querySelectorAll('#health-cards .is-skeleton').forEach((card) => { card.removeAttribute('aria-busy'); card.querySelector('.health-card-side').innerHTML = uiPill('muted', 'Not known'); });
            const tablets = document.getElementById('health-tablets');
            if (tablets) tablets.innerHTML = '<tr><td colspan="5" class="ui-empty">The tablets could not be read.</td></tr>';
        }
        // <Jun Kai end>
        const at = document.getElementById('health-checked-at');
        if (at && at.textContent.startsWith('Checked at')) at.textContent = at.textContent.replace('Checked at', 'Cards show the last good check at');
    } finally {
        healthLoading = false;
        if (button) button.disabled = false;
        if (healthReloadQueued) {
            healthReloadQueued = false;
            loadHealth();
        }
    }
}

// Customise: which checks this admin keeps on the page
function toggleHealthCustomise(force) {
    const panel = document.getElementById('health-customise');
    const button = document.getElementById('health-customise-btn');
    if (!panel) return;
    const open = typeof force === 'boolean' ? force : panel.hidden;
    const hadFocus = panel.contains(document.activeElement);
    panel.hidden = !open;
    if (button) button.setAttribute('aria-expanded', String(open));
    if (open) renderHealthOptions();
    else if (hadFocus && button) button.focus();
}

function renderHealthOptions() {
    const hidden = healthHidden();
    const count = document.getElementById('health-hidden-count');
    if (count) {
        count.hidden = !hidden.length;
        count.textContent = `${hidden.length} hidden`;
    }
    const box = document.getElementById('health-options');
    if (!box || !healthLayout) return;
    bindHealthControls();
    // already drawn: update the switches in place, so a keyboard user keeps focus on the one they changed
    const drawn = [...box.querySelectorAll('input[data-key]')];
    if (drawn.length === healthLayout.options.length && drawn.every((input, i) => input.dataset.key === healthLayout.options[i].key)) {
        drawn.forEach((input) => {
            const on = !hidden.includes(input.dataset.key);
            input.checked = on;
            input.closest('.health-option').classList.toggle('is-off', !on);
        });
        return;
    }
    box.innerHTML = healthLayout.options.map((option) => {
        const on = !hidden.includes(option.key);
        const label = escapeHtmlSafe(option.label);
        return `<label class="health-option${on ? '' : ' is-off'}">
                    <span class="health-option-icon">${uiIcon(HEALTH_ICON_NAME[option.key] || 'server', 16)}</span>
                    <span class="health-option-text"><strong>${label}</strong><small>${escapeHtmlSafe(option.description || '')}</small></span>
                    <span class="ui-switch"><input type="checkbox" data-key="${escapeHtmlSafe(option.key)}" ${on ? 'checked' : ''} aria-label="Show ${label}"><span class="ui-switch-track"></span></span>
                </label>`;
    }).join('');
}

function bindHealthControls() {
    const cards = document.getElementById('health-cards');
    if (cards && !cards.dataset.bound) {
        cards.dataset.bound = '1';
        cards.addEventListener('click', (event) => {
            const link = event.target.closest('[data-page]');
            if (link) showPage(link.dataset.page);
            const times = event.target.closest('[data-times]');
            if (!times) return;
            const key = times.dataset.times;
            if (!healthTimesOpen.delete(key)) healthTimesOpen.add(key);
            renderHealthCards();
        });
    }
    const panel = document.getElementById('health-customise');
    if (panel && !panel.dataset.bound) {
        panel.dataset.bound = '1';
        panel.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') toggleHealthCustomise(false);
        });
    }
    const options = document.getElementById('health-options');
    if (options && !options.dataset.bound) {
        options.dataset.bound = '1';
        options.addEventListener('change', (event) => {
            const box = event.target.closest('input[data-key]');
            if (box) setHealthOption(box.dataset.key, box.checked);
        });
    }
}

function setHealthOption(key, show) {
    const hidden = healthHidden().filter((k) => k !== key);
    if (!show) hidden.push(key);
    saveHealthHidden(hidden);
}

function showAllHealthOptions() {
    saveHealthHidden([]);
}

async function saveHealthHidden(hidden) {
    const previous = healthHidden().slice();
    if (!healthLayout) healthLayout = { options: HEALTH_ORDER.map((key) => ({ key, label: HEALTH_LABEL[key], description: '' })), hidden: previous };
    healthLayout.hidden = HEALTH_ORDER.filter((key) => hidden.includes(key));
    healthRememberHidden(healthLayout.hidden);
    renderHealthCards();
    renderHealthPanels();
    renderHealthSummary();
    renderHealthOptions();
    try {
        const response = await fetch('/api/admin/health/layout', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ hidden: healthLayout.hidden })
        });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || 'Could not save your choice');
        // checks that were switched off did not run, so fetch them now
        if (previous.some((key) => !healthLayout.hidden.includes(key))) loadHealth();
    } catch (error) {
        console.error('❌ Could not save the health layout:', error);
        showNotification(error.message, 'error');
        // show what the server really kept (another save may have gone through in between)
        healthLayout = null;
        await loadHealthLayout();
        renderHealthCards();
        renderHealthPanels();
        renderHealthSummary();
    }
}
// <Jun Kai end>

function tabletHealthVisible() {
    const page = document.getElementById('health-page');
    return !document.hidden && page?.classList.contains('active') &&
        sessionStorage.getItem('loggedUser') && healthVisibleKeys().includes('tablets');
}

async function refreshTabletBattery() {
    if (tabletRefreshInFlight || !tabletHealthVisible()) return;
    tabletRefreshInFlight = true;
    try {
        const response = await fetch('/api/admin/health?only=tablets', { cache: 'no-store' });
        if (!response.ok || !tabletHealthVisible()) return;
        const { tablets } = await response.json();
        if (!tablets || tablets.status === 'unknown' || !tabletHealthVisible()) return;
        liveTabletCheck = tablets;
        renderHealthOfflineAfter(tablets);

        // Updating just the battery cells preserves the rename form and its focus.
        const devices = new Map(tablets.detail.devices.map(device => [device.device_id, device]));
        const cells = document.querySelectorAll('#health-tablets [data-battery-device]');
        if (cells.length !== devices.size || [...cells].some(cell => !devices.has(cell.dataset.batteryDevice))) {
            renderHealthTablets(tablets);
            return;
        }
        for (const cell of cells) {
            const device = devices.get(cell.dataset.batteryDevice);
            const row = cell.closest('tr');
            const status = row.querySelector('[data-tablet-status]');
            const statusMarkup = healthTabletStatus(device);
            if (status.tabletMarkup !== statusMarkup) {
                status.innerHTML = statusMarkup;
                status.tabletMarkup = statusMarkup;
                row.classList.toggle('health-row-offline', !device.online);
            }
            const markup = healthBatteryCell(device);
            if (cell.batteryMarkup !== markup) {
                cell.innerHTML = markup;
                cell.batteryMarkup = markup;
            }
        }
    } catch {
        // Keep the last reading during a brief disconnect.
    } finally {
        tabletRefreshInFlight = false;
    }
}

// <Jun Kai start> the page is open, signed in and in a tab that can be seen
function healthLookedAt() {
    const page = document.getElementById('health-page');
    return Boolean(!document.hidden && page && page.classList.contains('active') && sessionStorage.getItem('loggedUser'));
}

// back in the tab: the line on top says at once how old its results are, and new ones are asked without waiting for the next round
document.addEventListener('visibilitychange', () => {
    if (!healthLookedAt()) return;
    renderHealthSummary();
    loadHealth();
});
// <Jun Kai end>

function startHealthPolling() {
    liveTabletCheck = null;
    if (healthRefreshTimer) clearInterval(healthRefreshTimer);
    if (tabletRefreshTimer) clearInterval(tabletRefreshTimer);
    tabletRefreshTimer = setInterval(refreshTabletBattery, 1000);
    healthRefreshTimer = setInterval(() => {
        if (healthLookedAt()) { // <Jun Kai/> a tab that nobody looks at asks for nothing
            // <Jun Kai start> a request that hangs keeps the next one from starting, so the line on top says by itself that its results are old
            renderHealthSummary();
            // <Jun Kai end>
            loadHealth();
        }
    }, 30000);
}
