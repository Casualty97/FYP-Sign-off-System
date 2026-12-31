// Owner: Role 3, Jun Kai. Previous team: Bernissa (2), Caeden (1).
// Part 28/30 of the admin page: server schedules and server control (load order in admin.html).
// ==================== 30. SERVER SCHEDULE MANAGEMENT (DONE BY BERNISSA) ====================

// <Jun Kai start>
// Policies since supervisor meeting 03 (4 Nov 2026): each one is Active (the kiosk runs) or Stop (the kiosk is off).
// The list order is the priority. The server places new policies and checks every save
// (backend/features/serverControl/policies.js); this page shows them, lets you drag them and previews the week.
let schedulesData = [];
let currentScheduleId = null;
let policyDrag = null;
let policyOrderSaving = false;
let policyFormTried = false;
let policyFormTimes = { start: '08:00', end: '18:00' };
let policyPendingList = null;
let policyPreviewKey = null;
let policyPreviewStart = null; // the first day of the preview when it is not today
let policyPreviewShown = null;

const POLICY_DAYS = [[2, 'Mon'], [3, 'Tue'], [4, 'Wed'], [5, 'Thu'], [6, 'Fri'], [7, 'Sat'], [1, 'Sun']];
const POLICY_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// <Jun Kai start>
// A colour per policy (12 Nov 2026 design): [name, solid for bars and dots, tint and text for calendar chips]. The same
// keys as COLORS in backend/features/serverControl/policies.js. Stop policies are always grey.
const POLICY_COLORS = {
    blue: ['Blue', '#1f6fd0', '#dbe9fd', '#1857a8'],
    green: ['Green', '#15803d', '#d6f1df', '#166534'],
    purple: ['Purple', '#8a3c8f', '#f2ddf2', '#7a2f7f'],
    orange: ['Orange', '#b45309', '#fde7d3', '#9a4a12'],
    teal: ['Teal', '#0f766e', '#d3f0ec', '#115e59'],
    rose: ['Rose', '#be3a5f', '#fbdde6', '#9f1d47'],
    indigo: ['Indigo', '#4f46e5', '#e2e1fc', '#3730a3'],
    amber: ['Amber', '#a16207', '#fbedc4', '#854d0e'],
    cyan: ['Cyan', '#0e7490', '#d2eef6', '#155e75'],
    brown: ['Brown', '#7c5a3c', '#efe6dd', '#5b4030']
};
const POLICY_COLOR_KEYS = Object.keys(POLICY_COLORS);
// a policy (or a preview segment, which carries id and color) without a saved colour gets one from its id
const policyColorKey = (p) => (POLICY_COLORS[p.color] ? p.color : POLICY_COLOR_KEYS[Math.abs(Number(p.id) || 0) % POLICY_COLOR_KEYS.length]);
const policyColor = (p) => POLICY_COLORS[policyColorKey(p)];
let policyView = policyStoredView(); // 'month' or 'week', remembered in this browser only
let policyMonth = null;              // 'YYYY-MM' when the month shown is not this month
let policyMonthKey = null;
// <Jun Kai end>

function startServerStatusPolling() {
    if (window.statusCheckInterval) clearInterval(window.statusCheckInterval);
    window.statusCheckInterval = setInterval(checkServerStatus, 10000);
    if (window.automationStatusInterval) clearInterval(window.automationStatusInterval);
    window.automationStatusInterval = setInterval(() => {
        loadAutomationStatus();
    }, 60000);
}

document.addEventListener('DOMContentLoaded', function() {
    // Only when a session was restored; a fresh login goes through showPage('server-schedule')
    if (document.getElementById('server-schedule-page') && sessionStorage.getItem('loggedUser')) {
        loadSchedules();
        checkServerStatus();
        startServerStatusPolling();
    }
});

// ---------------------------------------------------------------- wording
function policyNumbers(value) {
    return String(value === null || value === undefined ? '' : value).split(',').map((v) => Number(v.trim())).filter((n) => Number.isInteger(n) && n > 0);
}

const policyIsStop = (p) => p.action === 'stop';
const policyIsAllDay = (p) => p.all_day === true || (p.start_time === '00:00' && p.end_time === '00:00');

// Every weekday on its own, Monday first (meeting 03: no "Weekdays" group)
function policyDaysText(value) {
    const picked = policyNumbers(value);
    return POLICY_DAYS.filter(([n]) => picked.includes(n)).map(([, name]) => name).join(', ');
}

function policyMonthsText(value) {
    return policyNumbers(value).filter((n) => n <= 12).map((n) => POLICY_MONTHS[n - 1]).join(', ');
}

function policyDateText(ymd) {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd || ''));
    if (!m) return '';
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function policyRepeatText(p) {
    if (p.schedule_type === 'weekly') return policyDaysText(p.days_of_week) || 'No day picked';
    if (p.schedule_type === 'monthly') return `Every day in ${policyMonthsText(p.months) || 'no month'}`;
    if (p.schedule_type === 'specific_date') return policyDateText(p.specific_date) || 'No date picked';
    return 'Every day';
}

// "18:00" as staff read it on every other page: "6:00 pm"
function policyClock(time) {
    const [h, m] = String(time).split(':');
    return Number.isFinite(Number(h)) && m ? `${Number(h) % 12 || 12}:${m} ${Number(h) % 24 < 12 ? 'am' : 'pm'}` : String(time);
}

// one period of the calendar: "9:00 am to midnight"
const policySpan = (s) => `${policyClock(s.from)} to ${s.to === '24:00' ? 'midnight' : policyClock(s.to)}`;

function policyHoursText(p) {
    if (policyIsAllDay(p)) return 'All day';
    return `${policyClock(p.start_time)} to ${policyClock(p.end_time)}${String(p.end_time) <= String(p.start_time) ? ' next day' : ''}`;
}

// ---------------------------------------------------------------- list
let policiesUnknown = false; // <Jun Kai/> the policy file could not be read since the server started
// <Jun Kai start>
let policyListKey = null;   // the state of the list shown. It goes with every change, so the server can refuse a change of an older one
let policyListDrawn = null; // the state that is drawn, so a refresh leaves an unchanged list alone
// One change after the other, each on the list that came back with the one before: nobody is refused because of his own change
let policyTurn = Promise.resolve();
const policyInTurn = (change) => (policyTurn = policyTurn.then(change, change));
function policySwitch(id, on) { return policyInTurn(() => toggleScheduleStatus(id, on)); }
// the list comes with everything else on this page (loadAutomationStatus)
function loadSchedules(highlightId) {
    return loadAutomationStatus().then(() => { if (highlightId) flashPolicy(highlightId); });
}

// Draws a part again: the focus stays on the same control in it, and the page does not move
function policyRedraw(box, html) {
    const slot = document.activeElement && box.contains(document.activeElement) ? document.activeElement.dataset.slot : null;
    box.innerHTML = html;
    policyFocus(slot);
}

function policyFocus(slot) {
    const control = slot && document.querySelector(`[data-slot="${slot}"]`);
    if (control) control.focus({ preventScroll: true });
}
// <Jun Kai end>

function renderPolicies(list) {
    const ol = document.getElementById('policy-list');
    if (!ol) return;
    policyListDrawn = policyDrag || policiesUnknown ? null : policyListKey; // <Jun Kai/>
    if (policyDrag) {
        policyPendingList = list;
        return;
    }
    initPolicyDrag(ol);
    // Default order, Enable all and Disable all have nothing to act on in an empty list
    document.querySelectorAll('#policies-card .ui-card-header .ui-btn').forEach((btn) => { btn.disabled = !list || !list.length; });
    // <Jun Kai start>
    const add = document.getElementById('policy-new');
    if (add) add.disabled = policiesUnknown;
    if (policiesUnknown) {
        ol.innerHTML = '<li class="policy-empty"><p>The policies are not known, so nothing switches the kiosk on or off by itself. The note at the top of this page says what to do.</p></li>';
        return;
    }
    // <Jun Kai end>
    if (!list || !list.length) {
        ol.innerHTML = '<li class="policy-empty"><p>No policies yet, so nothing switches the kiosk on or off by itself.</p><button type="button" class="ui-btn ui-btn-secondary" onclick="showAddScheduleModal()">New policy</button></li>';
        return;
    }
    policyRedraw(ol, list.map((p, i) => policyRowHtml(p, i, list.length)).join('')); // <Jun Kai/>
}

function policyRowHtml(p, index, total) {
    const id = Number(p.id);
    const name = escapeHtmlSafe(p.schedule_name);
    const enabled = p.is_active !== false;
    return `<li class="policy-row${enabled ? '' : ' is-disabled'}" data-id="${id}">
            <button type="button" class="policy-handle" data-slot="move-${id}" aria-label="Move ${name}, priority ${index + 1} of ${total}. Use the up and down arrow keys." title="Drag to change the priority">${uiIcon('grip', 16)}</button>
            <span class="policy-rank">${index + 1}</span>
            <div><div class="policy-name"><span class="policy-dot" style="background:${policyIsStop(p) ? '#94a3b8' : policyColor(p)[1]}" aria-hidden="true"></span>${name}</div><div class="policy-meta">${escapeHtmlSafe(policyRepeatText(p))}</div></div>
            <div>${policyIsStop(p) ? uiPill('down', 'Stop') : uiPill('ok', 'Active')}</div>
            <div class="policy-hours">${escapeHtmlSafe(policyHoursText(p))}</div>
            <label class="ui-switch" title="${enabled ? 'Enabled' : 'Disabled'}"><input type="checkbox" data-slot="switch-${id}" ${enabled ? 'checked' : ''} onchange="policySwitch(${id}, this.checked)" aria-label="${name} enabled"><span class="ui-switch-track"></span></label>
            <div class="policy-actions">
                <button type="button" class="ui-btn ui-btn-icon" data-slot="edit-${id}" onclick="editSchedule(${id})" title="Edit" aria-label="Edit ${name}">${uiIcon('edit')}</button>
                <button type="button" class="ui-btn ui-btn-icon ui-danger" data-slot="delete-${id}" onclick="deleteSchedule(${id})" title="Delete" aria-label="Delete ${name}">${uiIcon('trash')}</button>
            </div>
        </li>`;
}

function flashPolicy(id) {
    const row = document.querySelector(`#policy-list .policy-row[data-id="${Number(id)}"]`);
    if (!row) return;
    row.classList.remove('is-new');
    row.getBoundingClientRect();
    row.classList.add('is-new');
    row.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}

function policyRows(ol) {
    return [...ol.querySelectorAll('.policy-row')];
}

function renumberPolicies(ol) {
    const rows = policyRows(ol);
    rows.forEach((row, i) => {
        const rank = row.querySelector('.policy-rank');
        if (rank) rank.textContent = String(i + 1);
        const handle = row.querySelector('.policy-handle');
        const name = row.querySelector('.policy-name');
        if (handle && name) handle.setAttribute('aria-label', `Move ${name.textContent}, priority ${i + 1} of ${rows.length}. Use the up and down arrow keys.`);
    });
}

// ---------------------------------------------------------------- form
let policyFormWas = null; // <Jun Kai/> the policy as this page had read it when its form was opened
function showAddScheduleModal() {
    currentScheduleId = null;
    policyFormWas = {}; // <Jun Kai/>
    fillPolicyForm({ schedule_name: '', action: 'active', schedule_type: 'daily', start_time: '08:00', end_time: '18:00', is_active: true, color: policyFreeColor() });
    openPolicyModal('New policy', 'Create policy');
}

function editSchedule(scheduleId) {
    const policy = schedulesData.find((s) => Number(s.id) === Number(scheduleId));
    if (!policy) return;
    currentScheduleId = policy.id;
    policyFormWas = policy; // <Jun Kai/>
    fillPolicyForm(policy);
    openPolicyModal('Edit policy', 'Save changes');
}

function openPolicyModal(title, submitText) {
    const modal = document.getElementById('schedule-modal');
    if (!modal) return;
    modal.querySelector('.modal-title').textContent = title;
    modal.querySelector('.modal-submit-btn').textContent = submitText;
    policyFormTried = false;
    policyFormSaid = null; // <Jun Kai/>
    updateFormFields();
    modal.style.display = 'block';
    setTimeout(() => {
        const name = document.getElementById('schedule-name');
        if (name) name.focus();
    }, 30);
}

function fillPolicyForm(p) {
    const allDay = policyIsAllDay(p);
    document.getElementById('schedule-name').value = p.schedule_name || '';
    document.querySelectorAll('#schedule-form input[name="policy-action"]').forEach((radio) => { radio.checked = radio.value === (policyIsStop(p) ? 'stop' : 'active'); });
    document.getElementById('schedule-type').value = p.schedule_type || 'daily';
    const days = policyNumbers(p.days_of_week);
    document.querySelectorAll('#schedule-form input[name="day"]').forEach((box) => { box.checked = days.includes(Number(box.value)); });
    const months = policyNumbers(p.months);
    document.querySelectorAll('#schedule-form input[name="month"]').forEach((box) => { box.checked = months.includes(Number(box.value)); });
    document.getElementById('specific-date').value = /^\d{4}-\d{2}-\d{2}/.test(String(p.specific_date || '')) ? String(p.specific_date).slice(0, 10) : '';
    const start = document.getElementById('start-time');
    const end = document.getElementById('end-time');
    start.disabled = false;
    end.disabled = false;
    start.value = allDay ? '08:00' : (p.start_time || '08:00');
    end.value = allDay ? '18:00' : (p.end_time || '18:00');
    policyFormTimes = { start: start.value, end: end.value };
    document.getElementById('policy-all-day').checked = allDay;
    document.getElementById('is-active').checked = p.is_active !== false;
    renderPolicyColorPicker();
    const color = policyColorKey(p);
    document.querySelectorAll('#schedule-form input[name="policy-color"]').forEach((radio) => { radio.checked = radio.value === color; });
}

// <Jun Kai start>
function renderPolicyColorPicker() {
    const box = document.getElementById('policy-colors');
    if (!box || box.children.length) return;
    box.innerHTML = POLICY_COLOR_KEYS.map((key) => {
        const [name, solid] = POLICY_COLORS[key];
        return `<label class="policy-color" title="${name}"><input type="radio" name="policy-color" value="${key}"><span style="background:${solid}"></span><span class="ui-sr-only">${name}</span></label>`;
    }).join('');
}

// a new policy takes the first colour no other Active policy has
function policyFreeColor() {
    const used = new Set(schedulesData.filter((s) => !policyIsStop(s)).map(policyColorKey));
    return POLICY_COLOR_KEYS.find((key) => !used.has(key)) || POLICY_COLOR_KEYS[schedulesData.length % POLICY_COLOR_KEYS.length];
}
// <Jun Kai end>

function readPolicyForm() {
    const type = document.getElementById('schedule-type').value;
    const ticked = (name) => [...document.querySelectorAll(`#schedule-form input[name="${name}"]:checked`)].map((box) => Number(box.value)).sort((a, b) => a - b);
    const action = document.querySelector('#schedule-form input[name="policy-action"]:checked');
    return {
        schedule_name: document.getElementById('schedule-name').value.trim(),
        action: action && action.value === 'stop' ? 'stop' : 'active',
        schedule_type: type,
        days_of_week: type === 'weekly' ? ticked('day').join(',') : '',
        months: type === 'monthly' ? ticked('month').join(',') : '',
        specific_date: type === 'specific_date' ? document.getElementById('specific-date').value : null,
        all_day: document.getElementById('policy-all-day').checked,
        start_time: document.getElementById('start-time').value,
        end_time: document.getElementById('end-time').value,
        is_active: document.getElementById('is-active').checked,
        color: (document.querySelector('#schedule-form input[name="policy-color"]:checked') || {}).value || null
    };
}

function policyFormProblem(p) {
    if (!p.schedule_name) return 'Give the policy a name.';
    if (p.schedule_type === 'weekly' && !p.days_of_week) return 'Pick at least one day.';
    if (p.schedule_type === 'monthly' && !p.months) return 'Pick at least one month.';
    if (p.schedule_type === 'specific_date' && !p.specific_date) return 'Pick the date.';
    if (!p.all_day && (!p.start_time || !p.end_time)) return 'Set both times, or tick All day.';
    if (!p.all_day && p.start_time === p.end_time) return 'Start and stop cannot be the same time. Tick All day for a whole day.';
    return null;
}

// <Jun Kai start>
// What the server says about the form as it is now: { key, name, check }, check null until the answer is there. The form of a policy that was
// only opened asks nothing
let policyFormSaid = null, policyFormWait = null;

// Asks a moment after the last change, and draws the sentence again when the answer comes. An answer to older hours is dropped, and nothing waits for it
function policyFormCheck(p) {
    const key = JSON.stringify([policyListKey, { ...p, schedule_name: null, color: null }]), was = policyFormSaid;
    if (was && was.key === key && (was.asked || was.name === p.schedule_name)) return was.check;
    clearTimeout(policyFormWait);
    const now = policyFormSaid = { key, name: p.schedule_name, asked: Boolean(was), check: null };
    if (!was || policyFormProblem({ ...p, schedule_name: 'any' })) return null;
    policyFormWait = setTimeout(async () => {
        const check = await policyCheck({ kind: 'save', id: currentScheduleId || null, policy: { ...p, schedule_name: p.schedule_name || 'This policy' } });
        if (!check || !check.said) return;
        now.check = check; // no answer to older hours or another form is drawn: these have their own
        updateFormFields();
    }, 400);
    return null;
}

// "open from 6:00 am to 6:00 pm", "open all day", "closed all day"
const policyIsWhole = (s) => s.from === '00:00' && s.to === '24:00';
const policyOpenText = (open) => (!open.length ? 'closed all day' : policyIsWhole(open[0]) ? 'open all day'
    : `open ${open.map((s) => (s.next && s.to === '24:00' ? `from ${policyClock(s.from)} through all of the next day` : `from ${policySpan(s)}${s.next ? ' the next day' : ''}`)).join(' and ')}`);
// "Fri, 1 Jan 2027", in this year without the year
const policyDayText = (ymd) => policyDateText(ymd).replace(` ${new Date().getFullYear()}`, '');

function policyShutText({ from, until, begun }) {
    const at = begun ? 'now' : formatPlannedTime(from).replace(/^To/, 'to');
    return until ? `The kiosk is then closed for ${Math.floor((Date.parse(until) - Date.parse(from)) / 86400000)} days in a row, from ${at} to ${formatPlannedTime(until)}.`
        : `The kiosk is then closed from ${at}, and no policy opens it again within a year.`;
}

function policyOverText(p, { over: { again }, lost, keep }, closing) {
    const day = (ymd) => policyDateText(ymd).replace(/^\w+, /, '');
    return [`${p.specific_date === policyYmd(new Date()) ? 'The time of this policy' : day(p.specific_date)} is over, so ${lost || keep ? 'the policy would not count any more' : 'it would do nothing'}.`, closing,
        again && `Did you mean ${day(again)}?`, policyLostText({ lost, keep })].filter(Boolean).join(' ');
}

const policyDaysChanged = (days) => `Changed in the next 7 days: ${days.map((d) => `${policyDayText(d.from)}${d.to === d.from ? '' : ` to ${policyDayText(d.to)}`} ${policyOpenText(d.open)}`).join(', then ')}.`;
// What a change takes away on other days than the one it is about, and how both can stay when the policy got another kind
const policyLostText = ({ lost, keep }) => [lost && lost.length && policyDaysChanged(lost), keep && 'To keep the old hours too, add a new policy instead of changing this one.'].filter(Boolean).join(' ');

const policyModeText = (mode) => (mode === 'auto' ? '' : `${mode === 'manual' ? 'Manual mode is on' : 'The mode is not known'}, so this counts only once automatic mode is on.`);

// The sentence of the form once the check has answered. sentence: what the form says without it, and it stays wherever it is true
function policySaidText(p, { said, beatenBy = [], mode, closesNow }, sentence) {
    const closing = closesNow && 'This closes the kiosk now.', takes = policyLostText(said);
    if (said.over) return [policyOverText(p, said, takes && closing), takes && policyModeText(mode)].filter(Boolean).join(' ');
    if (said.off) return `${sentence} The automation is off or in a dry run on this PC, so no policy counts here now.`;
    const { day, days, shut } = said, names = (list) => list.map((name) => `"${name}"`).join(', ');
    const on = day || days; // not for a disabled one
    const kioskOn = ({ open }, ...dates) => `On ${dates.map(policyDayText).join(' and ')} the kiosk is then ${policyOpenText(open)}`;
    const next = day && day.next, both = next && policyOpenText(next.open) === policyOpenText(day.open);
    const covers = (list, which) => list.length && `${names(list)} also cover${list.length === 1 ? 's' : ''} ${which}.`;
    const wider = policyIsStop(p) ? [] : (day ? [covers(day.also, 'this day'), covers(day.later, 'the next day')] : [covers(said.wider || [], 'these days')]).filter(Boolean);
    return [
        !day || day.as ? sentence : both ? `${kioskOn(day, day.date, next.date)}.` : `${kioskOn(day, day.date)}${next ? `, and on ${policyDayText(next.date)} ${policyOpenText(next.open)}` : ''}.`,
        closing, // the most important one, so it does not stand at the end of five lines
        next && day.as && `${kioskOn(next, next.date)}.`,
        ...wider,
        wider.length && `For shorter hours${day ? ' that day' : ''}, add a Stop policy for the rest.`,
        on && beatenBy.length && `Higher policies still win where they overlap: ${names(beatenBy)}.`,
        days && (days.length ? policyDaysChanged(days) : 'The open hours of the next 7 days stay as they are.'),
        takes,
        shut && policyShutText(shut),
        (on || shut || takes) && policyModeText(mode)
    ].filter(Boolean).join(' ');
}

// What is asked once before a save, beside the warning that every change has (policyWarning): a date that is over, or a kiosk that is
// closed for more than 7 days in a row. Not for an edit that leaves the hours as they were
function policyOddText(p, was, check) {
    const said = check && check.said, same = was && was.id && POLICY_PARTS.every(([part, , text]) => ['Name', 'Colour'].includes(part) || text(p) === text(was));
    return !said || same ? '' : said.over ? policyOverText(p, said) : said.shut ? [policyShutText(said.shut), policyModeText(check.mode)].filter(Boolean).join(' ') : '';
}
// <Jun Kai end>

// Keeps the form in step with the choices and says in words what the policy will do
function updateFormFields() {
    const type = document.getElementById('schedule-type');
    if (!type) return;
    document.getElementById('weekly-days-section').hidden = type.value !== 'weekly';
    document.getElementById('monthly-section').hidden = type.value !== 'monthly';
    document.getElementById('specific-date-section').hidden = type.value !== 'specific_date';
    const colorSection = document.getElementById('policy-color-section');
    if (colorSection) colorSection.hidden = (document.querySelector('#schedule-form input[name="policy-action"]:checked') || {}).value === 'stop';
    const allDay = document.getElementById('policy-all-day').checked;
    const start = document.getElementById('start-time');
    const end = document.getElementById('end-time');
    if (allDay && !start.disabled) {
        policyFormTimes = { start: start.value, end: end.value };
        start.value = '00:00';
        end.value = '00:00';
    } else if (!allDay && start.disabled) {
        const keep = policyFormTimes.start && policyFormTimes.start !== policyFormTimes.end;
        start.value = keep ? policyFormTimes.start : '08:00';
        end.value = keep ? policyFormTimes.end : '18:00';
    }
    start.disabled = allDay;
    end.disabled = allDay;
    start.closest('.ui-field').hidden = allDay;
    end.closest('.ui-field').hidden = allDay;

    const box = document.getElementById('policy-summary');
    if (!box) return;
    const p = readPolicyForm();
    const problem = policyFormProblem(p), check = policyFormCheck(p); // <Jun Kai/>
    if (policyFormTried && problem) {
        box.textContent = problem;
        box.classList.add('is-error');
        return;
    }
    box.classList.remove('is-error');
    const when = {
        daily: 'every day',
        weekly: `on ${policyDaysText(p.days_of_week) || 'the days you pick'}`,
        monthly: `every day in ${policyMonthsText(p.months) || 'the months you pick'}`,
        specific_date: `on ${policyDateText(p.specific_date) || 'the date you pick'}`
    }[p.schedule_type];
    const hours = p.all_day ? 'all day' : `from ${p.start_time ? policyClock(p.start_time) : '--:--'} to ${p.end_time ? policyClock(p.end_time) : '--:--'}${p.end_time && p.start_time && p.end_time <= p.start_time ? ' the next day' : ''}`;
    let text = p.action === 'stop'
        ? `The kiosk stays off ${when}, ${hours}, unless an Active policy higher in the list covers that time.`
        : `The kiosk runs ${when}, ${check && check.said.wider && check.said.wider.length ? 'at least ' : ''}${hours}.`; // <Jun Kai/>
    if (!p.is_active) text += ' It is saved as disabled, so it does nothing until you enable it.';
    box.textContent = check ? policySaidText(p, check, text) : text; // <Jun Kai/>
}

function policyPlacementMessage(data, created) {
    const name = data.schedule ? `"${data.schedule.schedule_name}"` : 'The policy';
    const above = (data.beatenBy || []).map((n) => `"${n}"`);
    const one = above.length === 1;
    const listed = above.length > 3 ? `${above.slice(0, 3).join(', ')} and others` : above.length > 1 ? `${above.slice(0, -1).join(', ')} and ${above[above.length - 1]}` : above[0];
    const beaten = above.length ? ` ${listed} ${one ? 'is' : 'are'} higher and still win${one ? 's' : ''} where ${one ? 'both apply' : 'they overlap'}: drag ${name} above ${one ? 'it' : 'them'} if it should win.` : '';
    if (!created && !data.moved) return `${name} saved.${beaten}`;
    if (data.placedAbove) return `${name} is priority ${data.position} of ${data.total}, above "${data.placedAbove}": ${data.reason}.${beaten}`;
    return `${name} is priority ${data.position} of ${data.total}.${beaten}`;
}

async function saveSchedule() { // <Jun Kai/> async for the check below
    const policy = readPolicyForm();
    const problem = policyFormProblem(policy);
    if (problem) {
        policyFormTried = true;
        updateFormFields();
        showNotification(problem, 'error');
        return;
    }
    const created = !currentScheduleId;
    const button = document.querySelector('#schedule-modal .modal-submit-btn');
    if (button) button.disabled = true;
    // <Jun Kai start>
    const id = currentScheduleId, was = policyFormWas;
    // the form can be closed, or opened for another policy, before the answer is there
    const formOpen = () => policyFormWas === was && document.getElementById('schedule-modal').style.display === 'block';
    if (!(await policyConfirmClose({ kind: 'save', id: id || null, policy }, { title: 'Save this policy?', confirmText: 'Save anyway', cancelText: 'Keep editing' },
        (check) => [policyWarning(check), policyOddText(policy, was, check)].filter(Boolean).join('\n\n')))) {
        if (button) button.disabled = false;
        return;
    }
    // <Jun Kai end>
    fetch(created ? '/api/admin/server-schedules' : `/api/admin/server-schedules/${id}`, {
        method: created ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...policy, seen: was ? was.key : null }) // <Jun Kai/> seen: the state the form was opened with
    })
        .then((response) => response.json().then((data) => ({ response, data })))
        .then(({ response, data }) => {
            if (!response.ok || !data.success) throw Object.assign(new Error(data.error || 'Could not save the policy'), { data });
            policyKeep(data); // <Jun Kai/>
            if (formOpen()) closeModal('schedule-modal');
            showNotification(policyPlacementMessage(data, created), data.beatenBy && data.beatenBy.length ? 'warning' : 'success');
            return loadSchedules(data.schedule && data.schedule.id);
        })
        .catch((error) => {
            console.error('❌ Error saving policy:', error);
            return was && formOpen() && policyIsOlder(error) ? policyFormOlder(error, policy) : policyRefused(error, was); // <Jun Kai/>
        })
        .finally(() => {
            if (button) button.disabled = false;
        });
}

function policyRequest(url, options, failure) {
    return fetch(url, { headers: { 'Content-Type': 'application/json' }, ...options })
        .then((response) => response.json().then((data) => ({ response, data })))
        .then(({ response, data }) => {
            if (!response.ok || !data.success) throw Object.assign(new Error(data.error || failure), { data, status: response.status });
            policyKeep(data); // <Jun Kai/>
            return data;
        });
}

// <Jun Kai start>
// the list right after a change of this page. It is drawn with the refresh that follows
function policyKeep(data) {
    if (data.key) [schedulesData, policyListKey] = [data.schedules, data.key];
}

// What staff read about a policy, part by part, with the fields each part is made of
const POLICY_PARTS = [
    ['Name', ['schedule_name'], (p) => p.schedule_name], ['Does', ['action'], (p) => (policyIsStop(p) ? 'Stop' : 'Active')],
    ['Repeats', ['schedule_type', 'days_of_week', 'months', 'specific_date'], policyRepeatText], ['Hours', ['all_day', 'start_time', 'end_time'], policyHoursText],
    ['Enabled', ['is_active'], (p) => (p.is_active !== false ? 'yes' : 'no')], ['Colour', ['color'], (p) => policyColor(p)[0]]
];

// 'Hours: now ..., before ...' for each part that somebody else changed; mine: what this admin typed in the form
function policyDifferences(was, now, mine = was) {
    return POLICY_PARTS.filter(([, , text]) => text(now) !== text(was)).map(([part, , text]) => `${part}: now ${text(now)}, before ${text(was)}.`
        + (text(mine) !== text(was) && text(mine) !== text(now) ? ` Yours stays in the form: ${text(mine)}.` : '')).join('\n');
}

// the server refused the change, because it was made on an older state than the list of now
const policyIsOlder = ({ data }) => Boolean(data && (data.changed || data.gone));

// The change was not made. When this page had an older state: who was faster and what is different now
function policyRefused(error, was) {
    loadSchedules();
    if (!policyIsOlder(error)) return showNotification(error.message, 'error');
    const { gone, policy } = error.data;
    return policyAsk({ title: 'Nothing was changed: the list is newer', message: [error.message, policy ? policyDifferences(was, policy) : '', gone ? '' : 'If you still want it, do it again on the newer list.'].filter(Boolean).join('\n\n') }, uiAlert);
}

// The same while the form of the policy is open: what was typed stays, every other part takes the newer value, and only a
// second press of the button saves it
async function policyFormOlder(error, typed) {
    const { gone, policy: now } = error.data;
    const was = policyFormWas, mine = { ...typed, id: was.id };
    const modal = document.getElementById('schedule-modal');
    const button = modal.querySelector('.modal-submit-btn');
    if (gone) {
        currentScheduleId = null;
        modal.querySelector('.modal-title').textContent = 'New policy';
        button.textContent = 'Create policy';
    } else {
        const kept = POLICY_PARTS.filter(([, , text]) => text(mine) !== text(was)).flatMap(([, fields]) => fields.map((field) => [field, mine[field]]));
        fillPolicyForm({ ...now, ...Object.fromEntries(kept) });
        updateFormFields();
    }
    policyFormWas = gone ? {} : now;
    loadSchedules();
    await uiAlert(gone ? { title: 'Not saved: this policy was deleted', message: `${error.message}\n\nWhat you typed is still in the form. "Create policy" makes a new policy from it.` }
        : { title: 'Not saved: this policy was changed', message: [error.message, policyDifferences(was, now, mine), 'The form has the newer values and keeps what you changed. Save again when it is right.'].filter(Boolean).join('\n\n') });
    button.disabled = false;
    button.focus();
}
// <Jun Kai end>

// <Jun Kai start>
// Before an Operating Hours change: what it would do. POST /server-schedules/check runs the rules the kiosk uses on a
// copy of the list and saves nothing. null when the check could not run; the window then says so. {} when the server will
// refuse the change itself, with a better sentence
function policyCheck(change) {
    return policyRequest('/api/admin/server-schedules/check', { method: 'POST', body: JSON.stringify(change) }, 'Could not check the change')
        .catch((error) => {
            console.warn('⚠️ Operating Hours check skipped:', error.message);
            return [400, 401, 403, 404, 409].includes(error.status) ? {} : null;
        });
}

// The text for a change that closes the kiosk now ('' for any other change): what decides it, when it opens again,
// which higher policies still win over the saved policy, and the open hours of the next 7 days
function policyCloseWarning(check) {
    if (!check || !check.closesNow) return '';
    const parts = [`This closes the kiosk now. ${check.closedBy ? `"${check.closedBy}" decides this moment.` : 'No Active policy covers this moment.'} ${check.opensAt ? `It opens again ${formatPlannedTime(check.opensAt)}.` : 'No policy opens it again in the coming weeks.'}`];
    if (check.beatenBy && check.beatenBy.length) parts.push(`Higher policies still win where they overlap: ${check.beatenBy.map((n) => `"${n}"`).join(', ')}.`);
    if (check.days) {
        const day = (d) => policyDateText(d.date).replace(/ \d{4}$/, '');
        parts.push(['Open hours in the next 7 days with this change:',
            ...check.days.map((d) => `${day(d)}: ${d.open.length ? d.open.map(policySpan).join(', ') : 'closed'}`)].join('\n'));
    }
    return parts.join('\n\n');
}

// What a change does to the kiosk now, when the next change comes, and whether there is one at all
function policyEffect(check) {
    if (!check) return 'What this does to the kiosk now could not be checked.';
    const auto = check.mode === 'auto';
    if (!auto && check.kind === 'mode' && !check.open) return `${check.closesNow ? 'This closes the kiosk now' : 'The kiosk stays closed now'}, until somebody presses Start kiosk.`;
    if (check.closesNow) return policyCloseWarning(check);
    if (!auto && check.kind !== 'mode') {
        return `${check.mode === 'manual' ? 'Manual mode is on' : 'The mode is not known'}, so nothing changes now. ${check.kind === 'disable-all' ? 'In automatic mode the kiosk is then open day and night, because no policy closes it.' : 'The policies count again in automatic mode.'}`;
    }
    if (!check.open) return `The kiosk stays closed now. ${check.opensAt ? `It opens again ${formatPlannedTime(check.opensAt)}.` : 'No policy opens it again in the coming weeks.'}`;
    const opens = check.opensNow ? 'This opens the kiosk now' : 'The kiosk stays open now';
    if (check.closesAt) return `${opens}. It closes again ${formatPlannedTime(check.closesAt)}.`;
    const why = { 'no-policy': 'with no enabled policy it is open day and night', 'no-change': 'no policy stops it within a year',
        'automation-off': 'the automation is off or in a dry run on this PC', manual: 'in manual mode you close it yourself' }[check.why];
    return `${opens}, and nothing closes it again: ${why}.`;
}

// '' for a change that neither opens nor closes the kiosk now and leaves something that closes it later
const policyWarning = (check) => (check && !check.closesNow && !check.opensNow && !check.newlyEndless ? '' : policyEffect(check));

// For a switch and a delete: the warning, or what the change takes away on the next days. The warning about closing now lists every day already
function policyTakes(check) {
    const said = check && !check.closesNow && check.said, takes = said ? [policyLostText(said), said.shut && policyShutText(said.shut)].filter(Boolean).join(' ') : '';
    return [policyWarning(check), takes && [takes, policyModeText(check.mode)].filter(Boolean).join(' ')].filter(Boolean).join('\n\n');
}

// a kit window, with the focus back in its row when the list was drawn again behind it
async function policyAsk(options, ask = uiConfirm) {
    // pressed twice while the check was on its way: one question. A refusal is always told
    if (ask === uiConfirm && document.querySelector('dialog.ui-dialog[open]')) return false;
    const { slot } = (document.activeElement && document.activeElement.dataset) || {};
    const yes = await ask(options);
    if (document.activeElement === document.body) policyFocus(slot);
    return yes;
}

// The same date that is over, or the same long closed time, looked at a little later: that time ends when it did, and it begins when it did or has begun since
const policySameOdd = (was, now) => Boolean(was.over ? now.over : was.shut && now.shut && was.shut.until === now.shut.until
    && (was.shut.from === now.shut.from || (now.shut.begun && was.shut.from <= now.shut.from)));

// Asks first when say has something to tell about the change; true when it should go ahead. After the answer it is worked out
// once more, and asked again when the change would do something else by then. The minutes that passed are nothing else
async function policyConfirmClose(change, dialog, say = policyWarning) {
    for (let told = null; ;) {
        const check = await policyCheck(change), warning = policyWarning(check), said = (check && check.said) || {}, same = told && told.warning === warning;
        const message = say(check) || (told && !same && check.kind ? policyEffect(check) : '');
        if (!message || (told && message === told.message) || (same && policySameOdd(told.said, said))) return true;
        if (!(await policyAsk({ danger: Boolean(warning || said.shut), ...dialog, message }))) return false;
        told = { message, warning, said };
    }
}
// <Jun Kai end>

async function deleteSchedule(scheduleId) {
    await policyTurn; // <Jun Kai/>
    const policy = schedulesData.find((s) => Number(s.id) === Number(scheduleId));
    // <Jun Kai start> the check's warning joins the kit window when deleting opens or closes the kiosk now or takes away open hours later
    if (!(await policyConfirmClose({ kind: 'delete', id: scheduleId }, { title: `Delete "${policy ? policy.schedule_name : 'this policy'}"?`, confirmText: 'Delete', danger: true },
        (check) => ['This cannot be undone.', policyTakes(check)].filter(Boolean).join('\n\n')))) return;
    // <Jun Kai end>
    policyTurn = policyRequest(`/api/admin/server-schedules/${scheduleId}`, { method: 'DELETE', body: JSON.stringify({ seen: policy && policy.key }) }, 'Could not delete the policy')
        .then(() => {
            showNotification('Policy deleted', 'success');
            loadSchedules();
        })
        .catch((error) => policyRefused(error, policy));
}

async function toggleScheduleStatus(scheduleId, newStatus) { // <Jun Kai/> async for the check below
    const policy = schedulesData.find((s) => Number(s.id) === Number(scheduleId));
    // <Jun Kai start> asks first when this switch opens or closes the kiosk now or takes away open hours later; No puts the switch back
    const name = policy ? `"${policy.schedule_name}"` : 'this policy';
    if (!(await policyConfirmClose({ kind: 'toggle', id: scheduleId, is_active: !!newStatus }, { title: `${newStatus ? 'Enable' : 'Disable'} ${name}?`, confirmText: newStatus ? 'Enable anyway' : 'Disable anyway' }, policyTakes))) {
        renderPolicies(schedulesData);
        return;
    }
    // <Jun Kai end>
    return policyRequest(`/api/admin/server-schedules/${scheduleId}/toggle`, { method: 'PUT', body: JSON.stringify({ is_active: !!newStatus, seen: policy && policy.key }) }, 'Could not change the policy')
        .then(() => {
            showNotification(`"${policy ? policy.schedule_name : 'Policy'}" ${newStatus ? 'enabled' : 'disabled'}`, 'success');
            loadSchedules();
        })
        .catch((error) => {
            renderPolicies(schedulesData);
            return policyRefused(error, policy);
        });
}

async function enableAllSchedules() {
    // <Jun Kai start> a kit window instead of the browser's box, with what it does to the kiosk now
    const seen = await policyTurn.then(() => policyListKey);
    if (!(await policyConfirmClose({ kind: 'enable-all' }, { title: 'Enable every policy?', confirmText: 'Enable all' }, policyEffect))) return;
    // <Jun Kai end>
    policyTurn = policyRequest('/api/admin/server-schedules/enable-all', { method: 'POST', body: JSON.stringify({ seen }) }, 'Could not enable the policies')
        .then((data) => {
            showNotification(`${data.enabled_count} polic${data.enabled_count === 1 ? 'y' : 'ies'} enabled`, 'success');
            loadSchedules();
        })
        .catch(policyRefused);
}

async function disableAllSchedules() {
    // <Jun Kai start> a kit window instead of the browser's box, with what it does to the kiosk now
    const seen = await policyTurn.then(() => policyListKey);
    if (!(await policyConfirmClose({ kind: 'disable-all' }, { title: 'Disable every policy?', confirmText: 'Disable all', danger: true }, policyEffect))) return;
    // <Jun Kai end>
    policyTurn = policyRequest('/api/admin/server-schedules/disable-all', { method: 'POST', body: JSON.stringify({ seen }) }, 'Could not disable the policies')
        .then((data) => {
            showNotification(`${data.disabled_count} polic${data.disabled_count === 1 ? 'y' : 'ies'} disabled`, 'success');
            loadSchedules();
        })
        .catch(policyRefused);
}

async function resetPolicyOrder() {
    // <Jun Kai start> a kit window instead of the browser's box, with the check's warning when it opens or closes the kiosk now
    const seen = await policyTurn.then(() => policyListKey);
    const about = 'Single dates go first, then days of the week, months and every day, with Stop above Active. Orders you dragged by hand are lost.';
    if (!(await policyConfirmClose({ kind: 'default-order' }, { title: 'Put every policy back in the default order?', confirmText: 'Use the default order' }, (check) => [about, policyWarning(check)].filter(Boolean).join('\n\n')))) return;
    // <Jun Kai end>
    policyTurn = policyRequest('/api/admin/server-schedules/reorder', { method: 'POST', body: JSON.stringify({ order: 'default', seen }) }, 'Could not reset the order')
        .then(() => {
            showNotification('Policies are back in the default order', 'success');
            loadAutomationStatus();
        })
        .catch(policyRefused);
}

// ---------------------------------------------------------------- drag and keyboard reordering
function initPolicyDrag(ol) {
    if (ol.dataset.dragReady) return;
    ol.dataset.dragReady = '1';
    ol.addEventListener('pointerdown', policyPointerDown);
    ol.addEventListener('keydown', policyKeyDown);
}

// Moves the rows around a dragged one with a short slide: measure, change the DOM, then animate each row from its old place
function policyFlip(ol, still, change) {
    const rows = policyRows(ol).filter((row) => row !== still);
    const before = new Map(rows.map((row) => [row, row.offsetTop]));
    change();
    for (const row of rows) {
        const delta = before.get(row) - row.offsetTop;
        if (!delta) continue;
        row.style.transition = 'none';
        row.style.transform = `translateY(${delta}px)`;
        row.getBoundingClientRect();
        row.style.transition = 'transform 160ms ease';
        row.style.transform = '';
    }
}

function policyPointerDown(event) {
    const handle = event.target.closest('.policy-handle');
    if (!handle || event.button !== 0 || policyOrderSaving || policyDrag) return;
    const row = handle.closest('.policy-row');
    const ol = row.parentElement;
    event.preventDefault();
    policyDrag = {
        row,
        ol,
        handle,
        pointerId: event.pointerId,
        grabOffset: event.clientY - row.getBoundingClientRect().top,
        before: policyRows(ol).map((r) => r.dataset.id),
        drop: document.createElement('li')
    };
    row.classList.add('is-dragging');
    ol.classList.add('is-sorting');
    // a grey slot shows where the row lands when it is let go
    policyDrag.drop.className = 'policy-drop';
    policyDrag.drop.setAttribute('aria-hidden', 'true');
    ol.insertBefore(policyDrag.drop, ol.firstChild);
    policyPlaceDrop(policyDrag);
    requestAnimationFrame(() => { if (policyDrag) policyDrag.drop.classList.add('is-live'); });
    // window listeners: moving the dragged row in the page would drop pointer capture on the handle
    window.addEventListener('pointermove', policyPointerMove);
    window.addEventListener('pointerup', policyPointerUp);
    window.addEventListener('pointercancel', policyPointerUp);
}

function policyPointerMove(event) {
    const drag = policyDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    const y = event.clientY - drag.ol.getBoundingClientRect().top;
    const middle = y - drag.grabOffset + drag.row.offsetHeight / 2;
    const target = policyRows(drag.ol).find((r) => r !== drag.row && r.offsetTop + r.offsetHeight / 2 > middle) || null;
    let next = drag.row.nextElementSibling;
    while (next && !next.classList.contains('policy-row')) next = next.nextElementSibling;
    if (target !== next) policyFlip(drag.ol, drag.row, () => drag.ol.insertBefore(drag.row, target));
    policyPlaceDrop(drag);
    drag.row.style.transform = `translateY(${y - drag.grabOffset - drag.row.offsetTop}px)`;
}

// the slot is where the row sits in the list; the row itself follows the pointer
function policyPlaceDrop(drag) {
    drag.drop.style.top = `${drag.row.offsetTop + 4}px`;
    drag.drop.style.height = `${Math.max(0, drag.row.offsetHeight - 8)}px`;
}

function policyPointerUp(event) {
    const drag = policyDrag;
    if (!drag || event.pointerId !== drag.pointerId) return;
    policyDrag = null;
    window.removeEventListener('pointermove', policyPointerMove);
    window.removeEventListener('pointerup', policyPointerUp);
    window.removeEventListener('pointercancel', policyPointerUp);
    drag.row.style.transition = 'transform 160ms ease';
    drag.row.style.transform = '';
    setTimeout(() => {
        drag.drop.remove();
        drag.row.style.transition = '';
        drag.row.classList.remove('is-dragging');
        drag.ol.classList.remove('is-sorting');
        policyRows(drag.ol).forEach((row) => { row.style.transition = ''; });
    }, 170);
    const after = policyRows(drag.ol).map((r) => r.dataset.id);
    const pending = policyPendingList;
    policyPendingList = null;
    if (event.type === 'pointercancel') {
        if (after.join(',') !== drag.before.join(',')) restorePolicyOrder(drag.ol, drag.before);
        if (pending) loadSchedules();
        return;
    }
    if (after.join(',') !== drag.before.join(',')) {
        savePolicyOrder(after, drag.before, drag.row).then(() => { if (pending) loadSchedules(); });
    } else if (pending) {
        loadSchedules(); // <Jun Kai/> the other parts of the page waited too
    }
}

function restorePolicyOrder(ol, ids) {
    const byId = new Map(policyRows(ol).map((row) => [row.dataset.id, row]));
    ids.forEach((id) => { if (byId.has(id)) ol.appendChild(byId.get(id)); });
    renumberPolicies(ol);
}

function policyKeyDown(event) {
    const handle = event.target.closest('.policy-handle');
    if (!handle || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
    event.preventDefault();
    if (policyOrderSaving) return;
    const row = handle.closest('.policy-row');
    const ol = row.parentElement;
    const rows = policyRows(ol);
    const index = rows.indexOf(row);
    const swapWith = rows[event.key === 'ArrowUp' ? index - 1 : index + 1];
    if (!swapWith) return;
    const before = rows.map((r) => r.dataset.id);
    ol.insertBefore(row, event.key === 'ArrowUp' ? swapWith : swapWith.nextElementSibling); // no slide: the keyboard never waits for one
    handle.focus();
    savePolicyOrder(policyRows(ol).map((r) => r.dataset.id), before, row);
}

function savePolicyOrder(ids, previous, movedRow) {
    const ol = document.getElementById('policy-list');
    policyOrderSaving = true;
    renumberPolicies(ol);
    // <Jun Kai start> asks first when the new order opens or closes the kiosk now; No puts the row back
    return policyInTurn(async () => {
        // moved on another order than the one of now: refused like any other older list
        const seen = schedulesData.every((p, i) => String(p.id) === previous[i]) ? policyListKey : 'older';
        if (!(await policyConfirmClose({ kind: 'order', ids }, { title: 'Save this order?', confirmText: 'Save anyway' }))) throw Object.assign(new Error('the old order stays'), { kept: true });
        return policyRequest('/api/admin/server-schedules/reorder', { method: 'POST', body: JSON.stringify({ ids: ids.map(Number), seen }) }, 'Could not save the order');
    })
        // <Jun Kai end>
        .then((data) => {
            schedulesData = data.schedules;
            policyListDrawn = policyListDrawn && data.key; // <Jun Kai/> the rows already stand like this
            const live = document.getElementById('policy-live');
            const name = movedRow && movedRow.querySelector('.policy-name');
            if (live && name) live.textContent = `${name.textContent} is now priority ${ids.indexOf(movedRow.dataset.id) + 1} of ${ids.length}.`;
            loadAutomationStatus();
        })
        .catch((error) => {
            const handle = movedRow && movedRow.querySelector('.policy-handle');
            const hadFocus = handle && document.activeElement === handle;
            restorePolicyOrder(ol, previous);
            if (hadFocus) handle.focus();
            const live = document.getElementById('policy-live');
            if (live) live.textContent = `The order was not saved: ${error.message}`;
            if (!error.kept) policyRefused(error); // <Jun Kai/>
        })
        .finally(() => {
            policyOrderSaving = false;
        });
}

// ---------------------------------------------------------------- next 7 days
// <Jun Kai start>
function policyStoredView() {
    try { return localStorage.getItem('policyView') === 'week' ? 'week' : 'month'; } catch { return 'month'; }
}

function setPolicyView(view) {
    policyView = view === 'week' ? 'week' : 'month';
    try { localStorage.setItem('policyView', policyView); } catch { /* private window: fine */ }
    loadPolicyPreview();
}

// a day clicked on the month calendar opens its week
function openPolicyWeek(ymd) {
    policyView = 'week';
    policyPreviewStart = ymd === policyYmd(new Date()) ? null : ymd;
    loadPolicyPreview();
}

function shiftPolicyView(step) {
    if (policyView === 'week') {
        shiftPolicyPreview(step * 7);
        return;
    }
    const first = policyMonthStart();
    setPolicyPreviewStart(policyYmd(new Date(first.getFullYear(), first.getMonth() + step, 1)));
}

function policyMonthStart() {
    const now = new Date();
    if (!policyMonth) return new Date(now.getFullYear(), now.getMonth(), 1);
    const [y, m] = policyMonth.split('-').map(Number);
    return new Date(y, m - 1, 1);
}

function renderPolicyViewButtons() {
    const month = policyView === 'month';
    for (const [id, on] of [['policy-view-month', month], ['policy-view-week', !month]]) {
        const btn = document.getElementById(id);
        if (btn) { btn.classList.toggle('active', on); btn.setAttribute('aria-pressed', String(on)); }
    }
    const calendar = document.getElementById('policy-calendar');
    const week = document.getElementById('policy-preview');
    if (calendar) calendar.hidden = !month;
    if (week) week.hidden = month;
    const unit = month ? 'month' : '7 days';
    for (const [id, word] of [['policy-prev', 'Previous'], ['policy-next', 'Next']]) {
        const btn = document.getElementById(id);
        if (btn) { btn.setAttribute('aria-label', `${word} ${unit}`); btn.title = `${word} ${unit}`; }
    }
    const text = document.getElementById('policy-preview-text');
    const past = (month ? policyYmd(policyMonthStart()) : policyPreviewStart || policyYmd(new Date())) < policyYmd(new Date()); // <Jun Kai/>
    if (text) text.textContent = `${past ? 'The policies of now, from today on.' : month ? 'The policy that decides each day.' : 'What the policies add up to.'} ${month ? 'Click a day to see its hours.' : 'Point at a bar to see which policy decides it.'}`; // <Jun Kai/>
}

function loadPolicyPreview() {
    policyDaysAsked = true; // <Jun Kai/> an admin pressed for these days
    renderPolicyViewButtons();
    return loadAutomationStatus();
}

// The days that came with the answer. month: the first day of the month shown, null for the 7 days
function renderPolicyPlan({ preview, error }, month) {
    renderPolicyViewButtons();
    const box = document.getElementById(month ? 'policy-calendar' : 'policy-preview');
    if (!preview) {
        if (box) box.innerHTML = `<p class="policy-empty">${escapeHtmlSafe(error)}</p>`;
        policyMonthKey = policyPreviewKey = null;
        return;
    }
    // the policies of now say nothing about a day that is over
    preview.days.forEach((day) => { if (day.date < preview.today) day.segments = []; });
    if (month) renderPolicyMonth(preview, month);
    else renderPolicyPreview(preview);
}

// Each policy that decides part of a day, in the order it first does, as a chip; the hours the kiosk runs under them
function policyCalendarDay(day, preview) {
    const [y, m, d] = day.date.split('-').map(Number);
    const isToday = day.date === preview.today;
    const segments = preview.manual ? [] : day.segments;
    const deciding = [...new Map(segments.map((s) => [s.id, s])).values()].reverse();
    const firstSeen = [...new Map(segments.map((s) => [s.id, s])).keys()];
    deciding.sort((a, b) => firstSeen.indexOf(a.id) - firstSeen.indexOf(b.id));
    const chip = (s) => (s.on
        ? `<span class="policy-chip" style="background:${policyColor(s)[2]};color:${policyColor(s)[3]}">${escapeHtmlSafe(s.name)}</span>`
        : `<span class="policy-chip policy-chip-stop">${escapeHtmlSafe(s.name)}</span>`);
    const periods = [];
    for (const s of segments.filter((x) => x.on)) {
        const last = periods[periods.length - 1];
        if (last && last.endMin === s.startMin) { last.endMin = s.endMin; last.to = s.to; } else periods.push({ ...s });
    }
    let hours = '';
    if (periods.length === 1) hours = policySpan(periods[0]);
    else if (periods.length === 2) hours = periods.map(policySpan).join(', ');
    else if (periods.length > 2) hours = `${periods.length} periods from ${policyClock(periods[0].from)}`;
    else if (segments.length) hours = segments.reduce((sum, s) => sum + s.endMin - s.startMin, 0) >= 1440 ? 'Off hours all day' : 'Off hours'; // <Jun Kai/> a Stop time is only recorded for now
    const long = new Date(y, m - 1, d).toLocaleDateString('en-SG', { weekday: 'long', day: 'numeric', month: 'long' });
    const words = day.date < preview.today ? 'a past day.' : deciding.length ? `${deciding.map((s) => s.name).join(', ')}. ${hours}.` : 'No policy decides this day.'; // <Jun Kai/>
    const more = deciding.length > 2 ? `<span class="policy-cal-more">+${deciding.length - 2} more</span>` : '';
    return `<button type="button" class="policy-cal-day${isToday ? ' is-today' : ''}${day.date < preview.today ? ' is-past' : ''}" data-slot="${day.date}" onclick="openPolicyWeek('${day.date}')" aria-label="${escapeHtmlSafe(`${long}: ${words} Open this week.`)}">
            <span class="policy-cal-n">${d}</span>${deciding.slice(0, 2).map(chip).join('')}${more}${hours ? `<span class="policy-cal-hours">${escapeHtmlSafe(hours)}</span>` : ''}
        </button>`;
}

const policyPausedNote = (preview) => (!preview.manual ? '' : `<p class="policy-preview-note">${preview.mode === 'unknown' ? 'The mode is not known, so no policy runs now. The note at the top of this page says what to do.'
    : 'Manual mode is on, so the policies are paused and nothing runs on its own. Switch back to automatic mode under Controls to see their plan.'}</p>`);

function renderPolicyMonth(preview, first) {
    const box = document.getElementById('policy-calendar');
    if (!box || !preview) return;
    const title = document.getElementById('policy-preview-title');
    if (title) title.textContent = first.toLocaleDateString('en-SG', { month: 'long', year: 'numeric' });
    const input = document.getElementById('policy-preview-date');
    if (input) {
        [input.min, input.max] = policyPreviewLimits();
        if (document.activeElement !== input) input.value = preview.today.slice(0, 7) === preview.start.slice(0, 7) ? preview.today : preview.start;
    }
    const today = document.getElementById('policy-preview-today');
    if (today) today.disabled = !policyMonth;
    renderPolicyLegend(preview);
    // the 60 s refresh redraws only when a day changed
    const key = JSON.stringify([preview.start, preview.today, preview.mode, preview.days]);
    if (key === policyMonthKey && box.children.length) return;
    policyMonthKey = key;
    const blank = '<div class="policy-cal-day is-out" aria-hidden="true"></div>';
    const cells = [...Array(first.getDay()).fill(blank), ...preview.days.map((day) => policyCalendarDay(day, preview))];
    while (cells.length % 7) cells.push(blank);
    const head = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((name) => `<span>${name}</span>`).join('');
    policyRedraw(box, `${policyPausedNote(preview)}<div class="policy-cal-head" aria-hidden="true">${head}</div><div class="policy-cal-grid">${cells.join('')}</div>`);
}

// Month: the policies on the calendar with their colours. 7 days: what the bars mean.
function renderPolicyLegend(preview) {
    const legend = document.getElementById('policy-legend');
    if (!legend) return;
    if (policyView === 'week') {
        legend.hidden = false;
        legend.innerHTML = '<span><i class="policy-swatch policy-swatch-on"></i>Kiosk runs, in the colour of its policy</span><span><i class="policy-swatch policy-swatch-stop"></i>Off hours (Stop policy)</span>';
        return;
    }
    const seen = new Map();
    if (!preview.manual) for (const day of preview.days) for (const s of day.segments) if (!seen.has(s.id)) seen.set(s.id, s);
    legend.innerHTML = [...seen.values()].map((s) => (s.on
        ? `<span><i class="policy-swatch" style="background:${policyColor(s)[1]}"></i>${escapeHtmlSafe(s.name)}</span>`
        : `<span><i class="policy-swatch policy-swatch-grey"></i>${escapeHtmlSafe(s.name)} (off hours)</span>`)).join('');
    legend.hidden = !seen.size;
}
// <Jun Kai end>

const policyYmd = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

// the calendar goes from 2 years back to 5 years ahead
function policyPreviewLimits() {
    const now = new Date();
    return [policyYmd(new Date(now.getFullYear() - 2, now.getMonth(), now.getDate())), policyYmd(new Date(now.getFullYear() + 5, now.getMonth(), now.getDate()))];
}

// '' or today goes back to "Next 7 days"
function setPolicyPreviewStart(value) {
    const today = policyYmd(new Date());
    const [min, max] = policyPreviewLimits();
    if (value && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < min || value > max)) {
        showNotification(`Pick a date from ${policyDateText(min)} to ${policyDateText(max)}.`, 'error');
        const input = document.getElementById('policy-preview-date');
        if (input) input.value = policyPreviewShown || today;
        return;
    }
    // <Jun Kai start>
    if (policyView === 'month') policyMonth = value && value.slice(0, 7) !== today.slice(0, 7) ? value.slice(0, 7) : null;
    else policyPreviewStart = value && value !== today ? value : null;
    // <Jun Kai end>
    loadPolicyPreview();
}

function shiftPolicyPreview(days) {
    const [y, m, d] = (policyPreviewShown || policyYmd(new Date())).split('-').map(Number);
    setPolicyPreviewStart(policyYmd(new Date(y, m - 1, d + days)));
}

// the title, the date box and the Today button follow the days shown
function renderPolicyPreviewNav(preview) {
    policyPreviewShown = preview.start;
    const isToday = preview.start === preview.today;
    const title = document.getElementById('policy-preview-title');
    if (title) title.textContent = isToday ? 'Next 7 days' : `7 days from ${policyDateText(preview.start)}`;
    const input = document.getElementById('policy-preview-date');
    if (input) {
        [input.min, input.max] = policyPreviewLimits();
        if (document.activeElement !== input) input.value = preview.start;
    }
    const today = document.getElementById('policy-preview-today');
    if (today) today.disabled = isToday;
}

function renderPolicyPreview(preview) {
    const box = document.getElementById('policy-preview');
    if (!box || !preview) return;
    renderPolicyPreviewNav(preview);
    // the 60 s refresh only moves the "now" line when the bars did not change, so keyboard focus stays put
    const key = JSON.stringify([preview.start, preview.today, preview.mode, preview.days]); // <Jun Kai/>
    const nowLine = box.querySelector('.policy-now');
    if (key === policyPreviewKey && box.children.length) { // <Jun Kai/> a later week has no such line
        if (nowLine) nowLine.style.left = `${(preview.nowMin / 14.4).toFixed(3)}%`;
        return;
    }
    policyPreviewKey = key;
    renderPolicyLegend(preview);
    const tip = document.getElementById('policy-tip');
    if (tip) tip.hidden = true; // <Jun Kai/> its bar goes away
    const focused = document.activeElement && box.contains(document.activeElement) ? document.activeElement.dataset.slot : null;
    const axis = ['midnight', '6 am', 'noon', '6 pm', 'midnight'].map((t, i) => `<span style="left:${i * 25}%">${t}</span>`).join('');
    const rows = preview.days.map((day) => {
        const [y, m, d] = day.date.split('-').map(Number);
        const isToday = day.date === preview.today;
        const label = isToday ? 'Today' : new Date(y, m - 1, d).toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short' });
        // manual mode pauses the policies, so nothing is drawn
        const segments = preview.manual ? '' : day.segments.map((s) => {
            const what = s.on ? 'Active: the kiosk runs' : 'Stop: off hours'; // <Jun Kai/> a Stop time is only recorded for now
            const when = `${policySpan(s)}, priority ${s.position}`;
            const words = `${label}, ${policySpan(s)}: ${s.name}, ${s.on ? 'kiosk runs' : 'off hours'}, priority ${s.position}`;
            return `<span class="policy-seg policy-seg-${s.on ? 'on' : 'stop'}" role="img" style="left:${(s.startMin / 14.4).toFixed(3)}%;width:${((s.endMin - s.startMin) / 14.4).toFixed(3)}%${s.on ? `;background:${policyColor(s)[1]}` : ''}" tabindex="0" data-slot="${day.date}-${s.startMin}" data-name="${escapeHtmlSafe(s.name)}" data-what="${escapeHtmlSafe(what)}" data-when="${escapeHtmlSafe(when)}" aria-label="${escapeHtmlSafe(words)}"><span class="policy-seg-label">${escapeHtmlSafe(s.name)}</span></span>`;
        }).join('');
        const now = isToday ? `<span class="policy-now" style="left:${(preview.nowMin / 14.4).toFixed(3)}%"></span>` : '';
        return `<div class="policy-day"><span class="policy-day-label${isToday ? ' is-today' : ''}">${escapeHtmlSafe(label)}</span><div class="policy-track">${segments}${now}</div></div>`;
    }).join('');
    box.innerHTML = `${policyPausedNote(preview)}<div class="policy-axis"><span></span><div class="policy-axis-track">${axis}</div></div>${rows}`;
    bindPolicyTips(box);
    if (focused) {
        const again = box.querySelector(`[data-slot="${focused}"]`);
        if (again) again.focus({ preventScroll: true }); // <Jun Kai/>
    }
}

function bindPolicyTips(box) {
    if (box.dataset.tipsReady) return;
    box.dataset.tipsReady = '1';
    const tip = document.getElementById('policy-tip');
    if (!tip) return;
    const show = (event) => {
        const seg = event.target.closest('.policy-seg');
        if (!seg) return;
        tip.innerHTML = `<strong>${escapeHtmlSafe(seg.dataset.name)}</strong>${escapeHtmlSafe(seg.dataset.what)}<br>${escapeHtmlSafe(seg.dataset.when)}`;
        tip.hidden = false;
        const r = seg.getBoundingClientRect();
        const w = tip.offsetWidth;
        const h = tip.offsetHeight;
        const left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), window.innerWidth - w - 8);
        const top = r.top - h - 8 < 8 ? r.bottom + 8 : r.top - h - 8;
        tip.style.left = `${left}px`;
        tip.style.top = `${top}px`;
    };
    const hide = (event) => {
        const seg = event.target.closest('.policy-seg');
        if (seg && event.relatedTarget && seg.contains(event.relatedTarget)) return;
        tip.hidden = true;
    };
    box.addEventListener('pointerover', show);
    box.addEventListener('focusin', show);
    box.addEventListener('pointerout', hide);
    box.addEventListener('focusout', hide);
}
// <Jun Kai end>

// ==================== SERVER CONTROL MODE FUNCTIONS (BERNISSA) ====================

// <Jun Kai start>
// Without an answer the page does not know the mode: the switch waits, and the refresh of the page asks again
let serverModeRead = false;
function serverModeUnread() {
    serverModeRead = false;
    const toggle = document.getElementById('auto-mode-toggle');
    if (toggle) toggle.disabled = true;
    updateModeUI(true, false, 'The mode could not be read. The page tries again every minute.');
}
// <Jun Kai end>

// <Jun Kai start> the mode comes with everything else on this page (loadAutomationStatus)
function showServerMode(mode) {
    const toggle = document.getElementById('auto-mode-toggle');
    if (!toggle) return;
    toggle.checked = mode === 'auto';
    // a mode that is not known is chosen with the buttons under its note
    toggle.disabled = mode === 'unknown';
    updateModeUI(toggle.checked, !toggle.disabled);
    serverModeRead = true;
}
// <Jun Kai end>

// Toggle between auto and manual mode
async function toggleServerMode() {
    const toggle = document.getElementById('auto-mode-toggle');
    if (!toggle) return;
    
    const isAuto = toggle.checked;
    const newMode = isAuto ? 'auto' : 'manual';
    // <Jun Kai start>
    // automatic mode hands the kiosk to the policies, so it is confirmed first; manual mode when the kiosk opens or closes by it
    const say = (check) => {
        const closed = check && check.closedByAdmin, at = closed && formatPlannedTime(closed.at);
        if (!isAuto && check && !closed && !check.opensNow && !check.closesNow) return '';
        return [closed ? `The kiosk was closed by ${closed.by || 'an admin'}${at === '–' ? '' : at.startsWith('Today') ? ` ${at.toLowerCase()}` : ` on ${at}`}${isAuto ? '' : ', and nobody has pressed Start kiosk since'}.` : '',
            isAuto && !(check && check.why === 'automation-off') ? 'The policies take over.' : '', policyEffect(check)].filter(Boolean).join(' ');
    };
    if (!(await policyConfirmClose({ kind: 'mode', mode: newMode }, { title: `Switch to ${isAuto ? 'automatic' : 'manual'} mode?`, confirmText: `Switch to ${isAuto ? 'automatic' : 'manual'}`, danger: false }, say))) {
        toggle.checked = !isAuto;
        loadAutomationStatus();
        return;
    }
    // <Jun Kai end>

    console.log(`🔄 Switching to ${newMode.toUpperCase()} mode...`);
    
    try {
        const response = await fetch('/api/admin/server/mode', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ mode: newMode })
        });
        
        const data = await response.json();
        
        if (data.success) {
            // <Jun Kai start> the same mode saved again is no switch, and while the mode is not known (the switch is greyed) nobody can say
            showNotification(data.again || toggle.disabled ? `${isAuto ? 'Automatic' : 'Manual'} mode is saved` : `Switched to ${newMode} mode`, 'success');
            // <Jun Kai end>
            // every part of the page changes with one answer
            loadAutomationStatus();

        } else {
            showNotification(data.error || 'Failed to change mode', 'error');
            loadAutomationStatus(); // <Jun Kai/> back to the mode the server has
        }
        
    } catch (error) {
        console.error('❌ Error changing mode:', error);
        showNotification('Error changing mode', 'error');
        toggle.checked = !isAuto; // the server does not answer
    }
}

// Update UI based on current mode
function updateModeUI(isAuto, known = true, unread = '') { // <Jun Kai/> known: false while the mode file could not be read; unread: the page got no answer
    const modeStatus = document.getElementById('mode-status');
    const modeDesc = document.getElementById('mode-description');
    const modeHint = document.getElementById('mode-hint');
    const startBtn = document.getElementById('start-btn');
    const restartBtn = document.getElementById('restart-btn');
    const stopBtn = document.getElementById('stop-btn');
    if (!modeStatus || !modeDesc) return;

    // <Jun Kai start>
    modeStatus.textContent = !known ? 'Mode not known' : 'Automatic mode: ' + (isAuto ? 'on' : 'off');
    modeDesc.textContent = unread ? unread : !known ? 'The kiosk stays open and no policy runs. The note at the top of this page says what to do'
        : isAuto
        ? 'Policies decide when the kiosk runs'
        : 'The policies are paused. Start kiosk and Close kiosk stand under Right now, at the top of this page';
    if (modeHint) {
        modeHint.textContent = isAuto
            ? 'Switch it off to start, close or restart by hand.'
            : 'Manual mode: the policies stay paused until automatic mode is switched back on.';
        // <Jun Kai end>
        modeHint.classList.toggle('ui-note-warn', !isAuto);
    }
    [startBtn, restartBtn, stopBtn, document.getElementById('close-btn')].forEach((btn) => { if (btn) btn.disabled = isAuto; }); // <Jun Kai/> close-btn
    // <Jun Kai start>
    // the manual buttons only show in manual mode, where they work
    const manualControls = document.getElementById('manual-controls');
    if (manualControls) manualControls.hidden = isAuto || !known;
    const nowControls = document.getElementById('now-controls'); // Start and Close, beside what the kiosk does now
    if (nowControls) nowControls.hidden = isAuto || !known;
    // in manual mode the line under the switch already says the policies are paused
    if (modeHint) modeHint.hidden = !isAuto || !!unread;
    // <Jun Kai end>
}

// <Jun Kai start>
// What the kiosk screens show now. The kiosk server answering on port 3003 is not enough: it keeps running in off
// hours and after Close kiosk, while the kiosk page shows its closed screen (data.kiosk, the kiosk pages' own answer)
let kioskServerName = '';
let kioskNow = null; // the last answer of GET /server/status
// whether an answer belongs to the mode, the policies and the open hours that the page shows
const kioskNowFits = (data) => Boolean(lastAutomationStatus) && data.mode === lastAutomationStatus.mode && data.list_key === policyListKey && JSON.stringify(data.kiosk) === JSON.stringify(lastAutomationStatus.kiosk);
function kioskStateOf(data) {
    if (!data.kiosk_running) return { tone: 'down', label: 'Kiosk stopped', tile: 'Kiosk stopped', open: false };
    const kiosk = data.kiosk || { open: true };
    if (kiosk.open) return { tone: 'ok', label: 'Kiosk open', tile: 'Kiosk open', open: true };
    if (kiosk.byAdmin) return { tone: 'warn', label: 'Kiosk closed by an admin', tile: 'Closed by an admin', open: false };
    const why = kiosk.closedBy ? 'Stop policy' : 'off hours';
    return { tone: 'warn', label: `Kiosk closed (${why})`, tile: `Closed (${why})`, open: false };
}
// <Jun Kai end>

// Check current kiosk service status
// <Jun Kai start> known: an answer that is there already, drawn again with the rest of the page (loadAutomationStatus)
async function checkServerStatus(known = null) {
    if (!sessionStorage.getItem('loggedUser')) return;
    try {
        const data = known || await (await fetch('/api/admin/server/status')).json();
        if (!known) kioskNow = data.success ? data : null;
        // another admin changed something, or off hours began or ended: the whole page is read again, so every part of it
        // changes together
        if (kioskNow && !known && !kioskNowFits(data)) {
            if (!policyReading) await loadAutomationStatus();
            return;
        }
        // <Jun Kai end>
        
        const statusIndicator = document.getElementById('server-status-indicator');
        
        if (!statusIndicator) return;
        
        if (data.success) {
            // <Jun Kai start> open, closed (off hours, Stop policy, an admin) or stopped, not only "running"
            const state = kioskStateOf(data);
            statusIndicator.innerHTML = uiPill(state.tone, state.label);
            setAutomationText('policy-now', state.tile);
            if (data.server_name) kioskServerName = data.server_name;
            // in manual mode: Start kiosk while the kiosk is stopped or closed, Close kiosk while it is open
            const toggle = document.getElementById('auto-mode-toggle');
            const startBtn = document.getElementById('start-btn');
            const closeBtn = document.getElementById('close-btn');
            if (toggle && !toggle.checked) {
                if (startBtn) startBtn.disabled = state.open;
                if (closeBtn) closeBtn.disabled = Boolean(data.kiosk && !data.kiosk.open);
            }
            // <Jun Kai end>
        } else {
            statusIndicator.innerHTML = uiPill('warn', 'Status unknown');
            setAutomationText('policy-now', 'Not known'); // <Jun Kai/> an old "Kiosk open" does not stay
        }
        
    } catch (error) {
        console.error('❌ Error checking status:', error);
        kioskNow = null; // <Jun Kai/>
        const statusIndicator = document.getElementById('server-status-indicator');
        if (statusIndicator) {
            statusIndicator.innerHTML = uiPill('warn', 'Cannot check status');
            setAutomationText('policy-now', 'Not known'); // <Jun Kai/>
        }
    }
}

// Start/stop server functions with manual mode check
function startServer() {
    // Check if in manual mode
    const toggle = document.getElementById('auto-mode-toggle');
    const isAuto = toggle ? toggle.checked : true;
    
    if (isAuto) {
        showNotification('Switch to manual mode first to control the kiosk by hand', 'warning');
        return;
    }
    
    console.log('▶️ Starting server manually...');
    
    fetch('/api/admin/server/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            showNotification(data.opened ? 'The kiosk is open again. The kiosk screens take the closed screen away within about 10 seconds.' : 'Server started successfully', 'success'); // <Jun Kai/> after Close kiosk
            // Wait a moment then check status
            setTimeout(() => { checkServerStatus(); loadAutomationStatus(); }, 2000); // <Jun Kai/> the Right now hint too
        } else {
            showNotification(data.error || 'Failed to start server', 'error');
        }
    })
    .catch(error => {
        console.error('❌ Error starting server:', error);
        showNotification('Error starting server', 'error');
    });
}

async function restartServer() {
    const toggle = document.getElementById('auto-mode-toggle');
    const isAuto = toggle ? toggle.checked : true;

    if (isAuto) {
        showNotification('Switch to manual mode first to restart the application', 'warning');
        return;
    }

    if (!(await uiConfirm({ title: 'Restart the kiosk application now?', message: 'Both servers stop and start again. Until they answer again, visitors cannot sign off, the wall screen stops and this page does not load.', confirmText: 'Restart' }))) return; // <Jun Kai/> a kit window instead of the browser's box

    console.log('🔄 Restarting server manually...');

    fetch('/api/admin/server/restart', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            showNotification('Restart initiated. The application will relaunch shortly.', 'success');
        } else {
            showNotification(data.error || 'Failed to restart server', 'error');
        }
    })
    .catch(error => {
        console.error('❌ Error restarting server:', error);
        showNotification('Error restarting server', 'error');
    });
}

// <Jun Kai start>
// The Close kiosk and Hibernate server PC dialogs: an icon beside the title, a few short points with their own icons,
// and an optional tip with a second button. uiConfirm (uiKit.js) only takes one block of text, so these two are built
// here on the same kit dialog classes. Resolves true (the main button), 'tip' (the tip's button) or false.
const CTL_ICONS = {
    moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
    door: '<path d="M18 20V6a2 2 0 0 0-2-2H8a2 2 0 0 0-2 2v14"/><path d="M2 20h20"/><path d="M14 12v.01"/>',
    monitor: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8"/><path d="M12 17v4"/>',
    power: '<path d="M12 2v10"/><path d="M18.4 6.6a9 9 0 1 1-12.77.04"/>',
    save: '<path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"/><path d="M17 21v-8H7v8"/><path d="M7 3v5h8"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    check: '<path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><path d="M22 4 12 14.01l-3-3"/>'
};
const ctlIcon = (name, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${CTL_ICONS[name]}</svg>`;

function controlDialog({ icon, title, sub, points, tip, confirmText, danger = false }) {
    return new Promise((resolve) => {
        const opener = document.activeElement;
        const id = `ctl-dialog-${Date.now()}`;
        const dialog = document.createElement('dialog');
        dialog.className = `va-dialog va-dialog-small ui-dialog ctl-dialog${danger ? ' ctl-dialog-danger' : ''}`;
        dialog.setAttribute('aria-labelledby', `${id}-title`);
        dialog.setAttribute('aria-describedby', `${id}-sub`);
        dialog.innerHTML = `<form class="va-dialog-inner" novalidate>
            <div class="va-dialog-head"><span class="ctl-dialog-badge">${ctlIcon(icon, 22)}</span><div><h3 id="${id}-title"></h3><div class="va-dialog-sub" id="${id}-sub"></div></div></div>
            <div class="va-dialog-body"><ul class="ctl-dialog-points"></ul>${tip ? '<div class="ctl-dialog-tip"><span></span><button type="button" class="ui-btn ui-btn-secondary" data-ctl-tip></button></div>' : ''}</div>
            <div class="va-dialog-foot"><button type="button" class="ui-btn ui-btn-secondary" data-ui-cancel>Cancel</button><button type="submit" class="ui-btn ${danger ? 'ui-btn-danger' : 'ui-btn-primary'}" data-ui-ok></button></div>
        </form>`;
        dialog.querySelector('h3').textContent = title;
        dialog.querySelector('.va-dialog-sub').textContent = sub;
        const list = dialog.querySelector('.ctl-dialog-points');
        points.forEach(([name, text]) => {
            const item = document.createElement('li');
            item.innerHTML = ctlIcon(name);
            const words = document.createElement('span');
            words.textContent = text;
            item.append(words);
            list.append(item);
        });
        if (tip) {
            dialog.querySelector('.ctl-dialog-tip span').textContent = tip[0];
            dialog.querySelector('[data-ctl-tip]').textContent = tip[1];
        }
        dialog.querySelector('[data-ui-ok]').textContent = confirmText;
        let answer = false;
        let done = false;
        const finish = (value) => {
            if (done) return;
            done = true;
            answer = value;
            if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) dialog.close();
            else { dialog.classList.add('is-closing'); setTimeout(() => { if (dialog.open) dialog.close(); }, 150); }
        };
        dialog.querySelector('form').addEventListener('submit', (event) => { event.preventDefault(); finish(true); });
        dialog.querySelector('[data-ui-cancel]').addEventListener('click', () => finish(false));
        if (tip) dialog.querySelector('[data-ctl-tip]').addEventListener('click', () => finish('tip'));
        dialog.addEventListener('cancel', (event) => { event.preventDefault(); finish(false); });
        dialog.addEventListener('close', () => {
            dialog.remove();
            if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus();
            resolve(answer);
        });
        document.body.appendChild(dialog);
        dialog.showModal();
        // a safe default: a dangerous step starts on Cancel
        dialog.querySelector(danger ? '[data-ui-cancel]' : '[data-ui-ok]').focus();
    });
}

// Close kiosk (manual mode): the kiosk screens show the closed screen until Start kiosk. Nothing is shut down.
// confirmed: already chosen in the hibernate dialog ("Close kiosk instead"), so it is not asked again
async function closeKiosk(confirmed = false) {
    const toggle = document.getElementById('auto-mode-toggle');
    if (!toggle || toggle.checked) {
        showNotification('Switch to manual mode first to control the kiosk by hand', 'warning');
        return;
    }
    if (confirmed !== true && !(await controlDialog({
        icon: 'door',
        title: 'Close the kiosk?',
        sub: 'Visitors see "The kiosk is closed" until you press Start kiosk.',
        points: [
            ['users', 'Anyone already filling in the form can finish first.'],
            ['check', 'Nothing is shut down. This admin page keeps working.']
        ],
        confirmText: 'Close kiosk'
    }))) return;
    try {
        const response = await fetch('/api/admin/server/close', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
        const data = await response.json();
        showNotification(data.success ? data.message : (data.error || 'The kiosk could not be closed'), data.success ? 'success' : 'error');
    } catch (error) {
        console.error('❌ Error closing the kiosk:', error);
        showNotification('The kiosk could not be closed', 'error');
    }
    checkServerStatus();
    loadAutomationStatus();
}
// <Jun Kai end>

async function stopServer() {
    // Check if in manual mode
    const toggle = document.getElementById('auto-mode-toggle');
    const isAuto = toggle ? toggle.checked : true;
    
    if (isAuto) {
        showNotification('Switch to manual mode first to control the kiosk by hand', 'warning');
        return;
    }
    
    // <Jun Kai start> what hibernating really does, said before it happens; Close kiosk is the gentle way
    const choice = await controlDialog({
        icon: 'moon',
        title: 'Hibernate the server PC?',
        sub: `${kioskServerName || 'The server PC'} goes to sleep 3 seconds after you confirm.`,
        points: [
            ['monitor', 'The kiosk screens and this admin page go offline.'],
            ['power', 'It stays off until someone presses its power button.'],
            ['save', 'Save any open work on that PC first.']
        ],
        tip: ['Only want to stop visitors?', 'Close kiosk instead'],
        confirmText: 'Hibernate server PC',
        danger: true
    });
    if (choice === 'tip') return closeKiosk(true);
    if (choice !== true) return;
    // <Jun Kai end>
    
    console.log('⏹️ Stopping server manually...');
    
    fetch('/api/admin/server/stop', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
    })
    .then(response => response.json())
    .then(data => {
        if (data.success) {
            showNotification(data.message || 'Server stopped successfully', 'success');
            // Wait a moment then check status
            setTimeout(() => checkServerStatus(), 2000);
        } else {
            showNotification(data.error || 'Failed to stop server', 'error');
        }
    })
    .catch(error => {
        console.error('❌ Error stopping server:', error);
        showNotification('Error stopping server', 'error');
    });
}

// Helper functions

function showNotification(message, type = 'info') {
    // Remove any existing notification
    const existingNotification = document.querySelector('.notification');
    if (existingNotification) {
        existingNotification.remove();
    }
    
    // Create notification element
    const notification = document.createElement('div');
    notification.className = `notification notification-${type}`;
    notification.innerHTML = `
        <div class="notification-content">
            <span class="notification-icon">${uiIcon(type === 'success' ? 'check' : type === 'error' ? 'cross' : type === 'warning' ? 'alert' : 'info', 18)}</span>
            <span>${escapeHtmlSafe(message)}</span>
        </div>
        <button class="notification-close" onclick="this.parentElement.remove()">×</button>
    `;
    
    // Add to page
    document.body.appendChild(notification);
    
    // Auto-remove after 5 seconds
    setTimeout(() => {
        if (notification.parentElement) {
            notification.remove();
        }
    }, 5000);
}

function showLoading(selector, message = 'Loading...') {
    const element = document.querySelector(selector);
    if (element) {
        element.classList.add('loading');
        element.setAttribute('data-loading-text', message);
    }
}

function hideLoading() {
    const loadingElements = document.querySelectorAll('.loading');
    loadingElements.forEach(element => {
        element.classList.remove('loading');
    });
}

function showError(selector, message) {
    const element = document.querySelector(selector);
    if (element) {
        element.classList.remove('loading');
        const safeMessage = escapeHtml(message);
        element.innerHTML = element.tagName === 'TBODY'
            ? `<tr><td colspan="10" class="table-error">${safeMessage}</td></tr>`
            : `<p class="table-error">${safeMessage}</p>`;
    }
    showNotification(message, 'error');
}

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        modal.style.display = 'none';
        delete modal.dataset.touched; // <Jun Kai/>
    }
}

// <Jun Kai start> Escape closes the policy window like Cancel, and asks first when something was typed
['input', 'change'].forEach((type) => document.addEventListener(type, (event) => {
    const modal = event.isTrusted && event.target.closest && event.target.closest('#schedule-modal');
    if (modal) modal.dataset.touched = 'yes';
}));
document.addEventListener('keydown', async (event) => {
    const modal = document.getElementById('schedule-modal');
    if (event.key !== 'Escape' || event.defaultPrevented || !modal || modal.style.display !== 'block' || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    if (modal.dataset.touched && !(await uiConfirm({ title: 'Close without saving?', message: 'What you changed in this policy is not kept.', confirmText: 'Close', cancelText: 'Keep editing' }))) return;
    closeModal('schedule-modal');
});
// <Jun Kai end>

// Initialisation

// Export functions for use in other modules
window.serverScheduleManager = {
    loadSchedules,
    showAddScheduleModal,
    editSchedule,
    saveSchedule,
    deleteSchedule,
    toggleScheduleStatus,
    enableAllSchedules,
    disableAllSchedules,
    resetPolicyOrder,
    loadPolicyPreview,
    startServer,
    stopServer,
    restartServer,
    toggleServerMode,
    checkServerStatus
};



// ==================== AUTOMATION OVERVIEW (Role 3) ====================
// What the scheduler will do next, from GET /api/admin/server/automation

function formatPlannedTime(iso) {
    if (!iso) return '–';
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return '–';
    const now = new Date();
    const startOfDay = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    const dayDiff = Math.round((startOfDay(date) - startOfDay(now)) / 86400000);
    const time = date.toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });
    if (dayDiff === 0) return `Today ${time}`;
    if (dayDiff === 1) return `Tomorrow ${time}`;
    return `${date.toLocaleDateString('en-SG', { weekday: 'short', day: 'numeric', month: 'short', ...(Math.abs(dayDiff) > 300 ? { year: 'numeric' } : {}) })} ${time}`;
}

// <Jun Kai start>
// "In 5 h 12 min", "In 3 days"
function policyIn(iso) {
    const minutes = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
    if (!Number.isFinite(minutes) || minutes < 1) return 'Now';
    if (minutes < 60) return `In ${minutes} min`;
    if (minutes < 48 * 60) return `In ${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ''}`;
    return `In ${Math.round(minutes / 1440)} days`;
}
// <Jun Kai end>

function setAutomationText(id, text) {
    const el = document.getElementById(id);
    if (el) el.textContent = text;
}

function setAutomationState(label, tone) {
    const pill = document.getElementById('automation-state');
    if (!pill) return;
    pill.className = `ui-pill ui-pill-${tone}`;
    pill.innerHTML = `<span class="ui-dot"></span>${escapeHtmlSafe(label)}`;
}

// <Jun Kai start>
let lastAutomationStatus = null;
let policyReads = 0;
let policyReading = false, policyDaysAsked = false;
// The one read of this page: mode, policies, tiles, calendar and History come in one answer that the server made in one
// moment, so no two parts say two things
// <Jun Kai end>
async function loadAutomationStatus() {
    if (!document.getElementById('automation-card')) return;
    const read = ++policyReads; // <Jun Kai/> an answer that a newer read has overtaken is dropped
    policyReading = true;
    try {
        // <Jun Kai start> the whole History list only while its drawer is open; the tiles need none of it
        const drawer = document.getElementById('schedule-history-drawer');
        const month = policyView === 'month' ? policyMonthStart() : null;
        const from = month ? policyYmd(month) : policyPreviewStart;
        const days = month ? new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate() : 7;
        const response = await fetch(`/api/admin/server/automation?limit=${drawer && drawer.open ? 500 : 1}&days=${days}${from ? `&from=${from}` : ''}`, { cache: 'no-store' });
        // <Jun Kai end>
        const data = await response.json();
        if (read !== policyReads) return;
        if (!response.ok || !data.success) throw new Error(data.error || 'Failed to load automation status');
        // <Jun Kai start>
        if (policyDrag || policyOrderSaving) { // the row under the pointer stays where it is
            policyPendingList = data.list;
            return;
        }
        const a = data.automation;
        const acting = a.enabled && !a.dryRun && a.mode === 'auto';
        if (acting && !a.policiesUnknown && lastAutomationStatus && lastAutomationStatus.currentWindow && !a.currentWindow && a.kiosk && !a.kiosk.open) {
            showNotification('Off hours have started. The kiosk page shows the closed screen; the kiosk server keeps running.', 'info');
        }
        lastAutomationStatus = a;
        // <Jun Kai end>
        renderAutomationStatus(data.automation);
        if (data.files) renderScheduleFiles(data.files); // <Jun Kai/>
        // <Jun Kai start>
        showServerMode(a.mode);
        policiesUnknown = data.list.unknown;
        schedulesData = data.list.schedules;
        policyListKey = data.list.key;
        if (policyListDrawn !== policyListKey || policiesUnknown) renderPolicies(schedulesData);
        renderPolicyPlan(data.plan, month);
        policyDaysAsked = false;
        if (kioskNow) checkServerStatus({ ...kioskNow, kiosk: a.kiosk });
        // <Jun Kai end>
    } catch (error) {
        console.error('❌ Error loading automation status:', error);
        if (read !== policyReads) return; // <Jun Kai/>
        setAutomationText('automation-summary', 'Automation status is not available right now.');
        setAutomationState('Unavailable', 'down');
        // <Jun Kai start> on the page too: the History drawer is closed most of the time
        setAutomationText('policy-mode-hint', 'Automation status is not available right now.');
        // nothing was read yet: no line of the page may look like an answer
        if (!lastAutomationStatus) {
            ['automation-next-stop-hint', 'automation-next-start-hint', 'policy-now-hint'].forEach((id) => setAutomationText(id, 'Could not be read'));
            const list = document.getElementById('automation-events');
            if (list) writeScheduleHistory(list, '<li class="ui-empty">The history could not be read. The page tries again every minute.</li>');
            serverModeUnread();
            const policies = document.getElementById('policy-list');
            if (policies) policies.innerHTML = '<li class="policy-empty">The policies could not be read. The page tries again every minute.</li>';
        }
        const days = document.getElementById(policyView === 'month' ? 'policy-calendar' : 'policy-preview');
        if (!lastAutomationStatus || (days && !days.innerHTML)) renderPolicyPlan({ error: 'The calendar could not be read. The page tries again every minute.' }, policyView === 'month');
        if (policyDaysAsked) showNotification('The calendar could not be read', 'error');
        policyDaysAsked = false;
        // the kiosk is checked by itself, but it is not shown beside a mode or hours that it does not belong to
        checkServerStatus(kioskNow && (!lastAutomationStatus || kioskNowFits(kioskNow)) ? kioskNow : { success: false });
        // <Jun Kai end>
    } finally {
        if (read === policyReads) policyReading = false; // <Jun Kai/>
    }
}

// <Jun Kai start>
// The notes while the policy file or the mode file cannot be used, with the buttons that save them again
let policiesAgain = null; // { label, ask, key } from the server; key says which list it is
function renderScheduleFiles(files) {
    const changed = (id, problem) => {
        const note = document.getElementById(id);
        if (!note || note.textContent === (problem || '')) return false;
        uiFileProblem(id, problem);
        return true;
    };
    policiesAgain = files.again;
    const again = document.getElementById('policies-again');
    if (again) {
        again.hidden = !policiesAgain;
        again.textContent = policiesAgain ? policiesAgain.label : '';
    }
    const mode = document.getElementById('mode-again');
    if (mode) mode.hidden = !files.mode.problem || files.mode.held;
    changed('mode-problem', files.mode.problem);
    if (!changed('policies-problem', files.policies.problem)) return;
    ['policy-calendar', 'policy-preview'].forEach((id) => { const box = document.getElementById(id); if (box) box.innerHTML = ''; });
}

async function savePoliciesAgain() {
    if (!policiesAgain) return;
    const { label, ask, key } = policiesAgain;
    if (ask && !(await uiConfirm({ title: `${label}?`, message: ask, confirmText: label }))) return;
    policyRequest('/api/admin/server-schedules/again', { method: 'POST', body: JSON.stringify({ key }) }, 'Could not save the policies')
        .then(() => showNotification('The policies are saved again', 'success'))
        .catch((error) => showNotification(error.message, 'error'))
        .finally(() => { loadSchedules(); checkServerStatus(); });
}

function saveModeAgain(mode) {
    const toggle = document.getElementById('auto-mode-toggle');
    if (!toggle) return;
    toggle.checked = mode === 'auto';
    toggleServerMode();
}
// <Jun Kai end>

function renderAutomationStatus(a) {
    const isAuto = a.mode === 'auto';
    const lost = a.mode === 'unknown' ? 'The mode is not known' : isAuto && a.policiesUnknown ? 'The policies are not known' : null; // <Jun Kai/>
    if (!a.enabled) {
        setAutomationState('Off on this machine', 'muted');
        // <Jun Kai start>
        setAutomationText('automation-summary', 'Automation is switched off here (KIOSK_AUTOMATION=off). Policies are saved but nothing runs them.');
    } else if (lost) {
        setAutomationState('Not known', 'warn');
        setAutomationText('automation-summary', `${lost}, because the file could not be read. The kiosk stays open and nothing runs by itself.`);
        // <Jun Kai end>
    } else if (!isAuto) {
        setAutomationState('Paused', 'warn');
        // <Jun Kai start>
        setAutomationText('automation-summary', 'Manual mode. Switch to automatic mode below and the policies decide when the kiosk runs.');
        // <Jun Kai end>
    // <Jun Kai start>
    } else if (!a.activeSchedules) {
        setAutomationState('No policies', 'warn');
        setAutomationText('automation-summary', 'Automatic mode is on but no policy is enabled. Add or enable one to automate the day.');
    } else if (a.dryRun) {
        setAutomationState('Dry run', 'warn');
        setAutomationText('automation-summary', 'Dry run: actions are only logged (KIOSK_AUTOMATION=dry-run).');
    } else {
        setAutomationState('On', 'ok');
        let summary = `${a.activeSchedules} enabled polic${a.activeSchedules === 1 ? 'y' : 'ies'} decide when the kiosk runs.`;
        if (a.currentWindow) {
            summary = a.currentWindow.until
                ? `The kiosk runs until ${formatPlannedTime(a.currentWindow.until)}. "${a.currentWindow.schedule}" is in force now.`
                : `The kiosk runs and no policy stops it within a year. "${a.currentWindow.schedule}" is in force now.`;
        } else if (a.stoppedBy) {
            summary = a.stoppedBy.until
                ? `Off hours until ${formatPlannedTime(a.stoppedBy.until)} (Stop policy "${a.stoppedBy.schedule}"). The kiosk page shows the closed screen; the kiosk server keeps running.`
                : `Off hours (Stop policy "${a.stoppedBy.schedule}"), and no policy starts the kiosk within a year. The kiosk page shows the closed screen; the kiosk server keeps running.`;
        } else if (a.kiosk && a.kiosk.open === false) {
            // no Active policy covers this moment, so the kiosk page shows its closed screen (openState.js)
            if (a.kiosk.opensAt) {
                summary = `Off hours until ${formatPlannedTime(a.kiosk.opensAt)}: no Active policy covers this moment. The kiosk page shows the closed screen; the kiosk server keeps running.`;
            } else {
                // nothing opens the kiosk again, for example when the only enabled policy was for a date that is over
                const day = (ymd) => new Date(`${ymd}T00:00`).toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
                const past = (a.pastDates || []).map((p) => `"${p.schedule}" was for ${day(p.date)} only`).join(', ');
                setAutomationState('Closed', 'warn');
                summary = `The kiosk stays closed: no enabled policy keeps it open now or opens it again${past ? ` (${past})` : ''}. The kiosk page shows the closed screen. Switch on or add an Active policy, or switch to Manual mode under Controls.`;
            }
        }
        setAutomationText('automation-summary', summary);
    }
    // <Jun Kai end>

    setAutomationText('automation-next-stop', isAuto && a.enabled ? formatPlannedTime(a.nextStop) : '–');
    setAutomationText('automation-next-start', isAuto && a.enabled ? formatPlannedTime(a.nextStart) : '–');
    // <Jun Kai start>
    const planned = isAuto && a.enabled && !lost;
    const off = !a.enabled ? 'Automation is off on this machine' : lost ? lost : !isAuto ? 'Manual mode: the policies are paused' : null;
    setAutomationText('automation-next-stop-hint', off || (a.nextStop ? `Off hours begin. ${policyIn(a.nextStop)}.` : 'No policy stops the kiosk soon'));
    setAutomationText('automation-next-start-hint', off || (a.nextStart ? 'The kiosk server starts if needed.' : 'No policy starts the kiosk soon'));
    setAutomationText('policy-mode', a.mode === 'unknown' ? 'Not known' : isAuto ? 'Automatic' : 'Manual');
    // a dry run is said here as well, since the History drawer that also says it is closed most of the time
    setAutomationText('policy-mode-hint', !a.enabled ? 'Automation is switched off on this machine, so nothing runs the policies.' : lost ? 'The note at the top of this page says what to do.' : !isAuto ? 'Policies are paused. Switch back under Controls.' : a.dryRun ? 'Dry run: the policies are followed, but their actions are only logged.' : 'Policies are followed.');
    setAutomationText('policy-now-hint', !planned ? (a.kiosk && a.kiosk.byAdmin && !isAuto ? 'Closed with Close kiosk: Start kiosk opens it' : off && (lost || !a.enabled) ? off : 'You start and close it yourself')
        : a.currentWindow ? `By the policy "${a.currentWindow.schedule}"` : a.stoppedBy ? `Off hours: "${a.stoppedBy.schedule}"`
            : a.kiosk && a.kiosk.open === false ? (a.kiosk.opensAt ? 'Off hours: the kiosk page shows the closed screen' : 'Closed screen: no policy opens the kiosk again')
            : a.activeSchedules ? 'No policy covers this moment' : 'No policy is enabled: open day and night');
    // <Jun Kai end>

    setAutomationText('automation-last-tick', a.lastTick ? `Checked ${formatPlannedTime(a.lastTick)}` : (a.enabled ? 'Starting' : 'Off'));
    // <Jun Kai start>
    setAutomationText('automation-mode-hint', lost ? lost : isAuto ? 'Automatic mode: policies apply' : 'Manual mode: policies paused');
    // <Jun Kai end>

    // <Jun Kai start>
    scheduleHistory.events = Array.isArray(a.events) ? a.events : [];
    scheduleHistory.total = Number(a.eventsTotal) || scheduleHistory.events.length;
    renderScheduleHistory();
    // <Jun Kai end>
}

// <Jun Kai start>
// History list (18 Nov 2026): when the kiosk stopped and started and why, beside what the schedule did.
// One line: the time, what happened (with a dot: green = running again, amber = stopped in a normal way, red = stopped
// in a way nobody asked for) and the sentence the server wrote. The filter and "Show more" work on the lines already here.
const scheduleHistory = { events: [], total: 0, filter: 'all', shown: 30 };
const HISTORY_STEP = 30;
// What a line is called, its dot and its row: historyLines.js (shared with the page that opens after the PC was off)

// The list is written only when a line changed, so what somebody marked or reads in it stays
function writeScheduleHistory(list, html) {
    if (scheduleHistory.drawn === html) return;
    list.innerHTML = html;
    scheduleHistory.drawn = html;
}

function renderScheduleHistory() {
    const list = document.getElementById('automation-events');
    if (!list) return;
    const lines = scheduleHistory.events.map((event) => ({ event, ...scheduleHistoryLine(event) }))
        .filter((line) => scheduleHistory.filter === 'all' || line.group === scheduleHistory.filter);
    const more = document.getElementById('schedule-history-more');
    if (!lines.length) {
        const none = { all: 'Nothing recorded yet', power: 'No start or stop recorded yet', schedule: 'Nothing recorded for the schedule yet' };
        writeScheduleHistory(list, `<li class="ui-empty">${none[scheduleHistory.filter]}</li>`);
        if (more) more.hidden = true;
        return;
    }
    writeScheduleHistory(list, lines.slice(0, scheduleHistory.shown).map(({ event }) => scheduleHistoryRow(event)).join(''));
    if (more) {
        const shown = Math.min(scheduleHistory.shown, lines.length);
        more.hidden = lines.length <= shown;
        setAutomationText('schedule-history-count', `Showing ${shown} of ${lines.length}`);
    }
}

function setScheduleHistoryFilter(filter) {
    scheduleHistory.filter = ['power', 'schedule'].includes(filter) ? filter : 'all';
    scheduleHistory.shown = HISTORY_STEP;
    document.querySelectorAll('#schedule-history-filter .hw-seg-btn').forEach((button) => {
        const active = button.dataset.filter === scheduleHistory.filter;
        button.classList.toggle('active', active);
        button.setAttribute('aria-pressed', active ? 'true' : 'false');
    });
    renderScheduleHistory();
}

function showMoreScheduleHistory() {
    scheduleHistory.shown += HISTORY_STEP;
    renderScheduleHistory();
}
// <Jun Kai end>

// <Jun Kai start>
// History (17 Nov 2026): the automation state and its recent actions in a drawer from the right, opened from the button
// at the top of the page (the same drawer as the incident and hardware settings). It is refreshed when it opens.
function bindScheduleHistory(drawer) {
    if (drawer.dataset.bound) return;
    drawer.dataset.bound = '1';
    drawer.addEventListener('cancel', (event) => { event.preventDefault(); closeScheduleHistory(); });
    drawer.addEventListener('click', (event) => { if (event.target === drawer) closeScheduleHistory(); });
}

function openScheduleHistory() {
    const drawer = document.getElementById('schedule-history-drawer');
    if (!drawer || typeof drawer.showModal !== 'function') return;
    bindScheduleHistory(drawer);
    if (!drawer.open) drawer.showModal();
    scheduleHistory.shown = HISTORY_STEP;
    loadAutomationStatus();
}

function closeScheduleHistory() {
    const drawer = document.getElementById('schedule-history-drawer');
    if (drawer && drawer.open) drawer.close();
}
// <Jun Kai end>
