// Owner: Role 3, Jun Kai.
// Part of the admin page: the AI Settings page (Monitoring group) and the AI state the other pages read.
// <Jun Kai start>
// One switch for every AI feature, and one switch per feature. The server keeps them (backend/features/aiSettings)
// and refuses a feature that is off; this page shows and changes them. A switch saves as soon as it is flipped.

// what the other pages ask: may this feature use AI now? (unknown, e.g. before the first answer: yes, the server
// still refuses a feature that is off)
let adminAiState = null;
function adminAiAllows(feature) {
    return !adminAiState || adminAiState[feature] !== false;
}
let aiSettingsSaves = 0; // saves answered so far: a read that was asked before the last one may hold the old switches
async function refreshAdminAiState() {
    const saves = aiSettingsSaves;
    let data = null;
    try {
        const response = await fetch('/api/admin/ai-settings', { cache: 'no-store' });
        const answer = await response.json();
        if (saves === aiSettingsSaves && response.ok && answer.success) adminAiState = answer.effective;
        data = answer;
    } catch { /* no answer, or one that cannot be read */ }
    return saves === aiSettingsSaves ? data : { old: true };
}

const AI_FEATURES = [
    { key: 'incidentAdvisor', name: 'Incident advisor', detail: 'Explains each incident and suggests one step', runs: () => 'Ollama on this PC', off: 'Each incident gets rule based advice instead.' },
    { key: 'reportModels', name: 'Feedback Reports AI modes', many: true, detail: 'Xenova AI, Qwen AI, Gemma AI and LocalGPT', runs: () => 'This PC (Xenova, and Ollama for the other three)', off: 'Only Rule-Based Analysis can be picked.' },
    { key: 'pledgeCheck', name: 'Pledge check at submission', detail: 'Decides if a pledge goes on the pledgeboard or to the review queue', runs: aiPledgeRuns, off: 'Only the word list checks each pledge, so a negative pledge without a listed word is not caught.' },
    { key: 'translate', name: 'Translate to English', detail: 'The Translate button on pledges and typed answers', runs: () => 'Google Translate (online)', off: 'The Translate buttons are left out.' },
];

// what the pledge check really uses, from backend/.env (the page is only told the mode and whether a key is set)
function aiPledgeRuns(pledge) {
    const p = pledge || {};
    const online = p.onlineKey ? `an online AI service (${p.provider === 'groq' ? 'Groq' : 'OpenAI'})` : null;
    if (p.mode === 'rules') return 'Word rules only: PLEDGE_SENTIMENT_MODE is rules in backend\\.env, so this switch changes nothing now.';
    if (p.mode === 'online') return online ? `Word rules, then ${online}` : 'Word rules: online mode is set but no online key is, so nothing is sent.';
    if (p.mode === 'local') return 'Word rules, then Xenova on this PC';
    return `Word rules first; an unclear pledge goes to ${online ? `${online}, then ` : ''}Xenova on this PC`;
}

let aiSettingsData = null; // null while nobody knows how the switches stand
let aiSettingsUnread = { text: 'Loading the AI settings', failed: false }; // what the page says then
let aiSettingsBusy = false;

function aiSettingsCanChange() {
    return sessionStorage.getItem('userRole') === 'system_admin';
}

function aiSettingsSay(text, tone) {
    const status = document.getElementById('ai-settings-status');
    if (!status) return;
    status.textContent = text;
    status.classList.toggle('is-error', tone === 'error');
}

function renderAiSettings() {
    const data = aiSettingsData;
    const rows = document.getElementById('ai-settings-rows');
    const master = document.getElementById('ai-settings-all');
    if (!rows || !master) return;
    const can = aiSettingsCanChange() && !aiSettingsBusy;
    if (!data) {
        aiSettingsNotKnown(rows, master, can);
        return;
    }
    const all = data.settings.all !== false;
    master.checked = all;
    master.disabled = !can;
    document.getElementById('ai-settings-all-state').innerHTML = all ? uiPill('ok', 'On') : uiPill('muted', 'Off');
    document.getElementById('ai-settings-page').classList.toggle('ai-all-off', !all);
    rows.innerHTML = AI_FEATURES.map((feature) => {
        const saved = data.settings[feature.key] !== false;
        const working = data.effective[feature.key] !== false;
        const pill = working ? uiPill('ok', 'On') : saved ? uiPill('muted', 'Off, all AI is off') : uiPill('muted', 'Off');
        return `<div class="ai-row${working ? '' : ' is-off'}">
            <div class="ai-row-text">
                <b>${escapeHtmlSafe(feature.name)}</b>
                <small>${escapeHtmlSafe(feature.detail)}</small>
                <dl class="ai-row-facts"><dt>Runs on</dt><dd>${escapeHtmlSafe(feature.runs(data.pledge))}</dd><dt>When off</dt><dd>${escapeHtmlSafe(feature.off)}</dd></dl>
            </div>
            <div class="ai-row-state">${pill}</div>
            <label class="ui-switch ai-row-switch" title="${saved ? 'Switch off' : 'Switch on'}: ${escapeHtmlSafe(feature.name)}">
                <input type="checkbox" data-ai-key="${feature.key}"${saved ? ' checked' : ''}${can && all ? '' : ' disabled'} aria-label="${escapeHtmlSafe(feature.name)}">
                <span class="ui-switch-track"></span>
            </label>
        </div>`;
    }).join('');
    const who = document.getElementById('ai-settings-who');
    if (who) who.hidden = aiSettingsCanChange();
    // AI is held off because the settings file could not be saved, or that file cannot be read: the server says what it means
    uiFileProblem('ai-settings-held', [data.held && data.held.text, data.fileNote].filter(Boolean).join(' '));
    uiFileProblem('ai-settings-problem', data.problem); // the file with the switch of the incident advisor
    // the main switch shows off already then, so a click on it would only ask for on
    const again = document.getElementById('ai-settings-off-again');
    if (again) {
        again.hidden = !data.offAgain || !aiSettingsCanChange();
        document.getElementById('ai-settings-off-btn').disabled = !can;
    }
}

// Before the first answer, and after an answer without the settings, nobody knows how the switches stand. The main
// switch would show off then, which may be wrong, so it is locked. After a failed read it says "Not known" beside it,
// and a System Admin can still ask for off.
function aiSettingsNotKnown(rows, master, can) {
    const { text, failed } = aiSettingsUnread;
    rows.innerHTML = `<p class="ui-empty">${escapeHtmlSafe(text)}</p>`;
    master.checked = false;
    master.disabled = true;
    document.getElementById('ai-settings-all-state').innerHTML = failed ? uiPill('muted', 'Not known') : '';
    document.getElementById('ai-settings-page').classList.toggle('ai-all-off', false);
    uiFileProblem('ai-settings-held', '');
    uiFileProblem('ai-settings-problem', '');
    document.getElementById('ai-settings-off-again').hidden = !failed || !aiSettingsCanChange();
    document.getElementById('ai-settings-off-btn').disabled = !can;
}

// what the page showed before may have changed since, so it does not stay
function aiSettingsForget(text, failed) {
    aiSettingsData = null;
    aiSettingsUnread = { text, failed };
    renderAiSettings();
}

const AI_UNREAD = 'Could not read the AI settings';
async function loadAiSettingsPage() {
    if (!aiSettingsBusy) aiSettingsSay(''); // the line is about the last visit
    if (!aiSettingsData) aiSettingsForget('Loading the AI settings', false);
    const data = await refreshAdminAiState();
    if (data && data.old) return; // a switch was saved in the meantime, and that save shows its own answer
    if (!data || !data.success) {
        const why = data && data.error ? String(data.error).replace(/[.]$/, '') : '';
        aiSettingsForget(why && !why.startsWith(AI_UNREAD) ? `${AI_UNREAD}: ${why}.` : `${AI_UNREAD}.`, true);
        return;
    }
    aiSettingsData = data;
    renderAiSettings();
}

// one switch flipped: saved at once. When the answer says it failed, or no answer comes, the server may still have
// saved it, so the page reads the settings again: the switches always show what is saved, with a line that says only
// what the page knows
async function saveAiSetting(key, value) {
    const feature = key === 'all' ? { name: 'All AI features', many: true } : AI_FEATURES.find((f) => f.key === key) || {};
    const label = feature.name || key;
    const [is, it, has] = feature.many ? ['are', 'they are', 'They'] : ['is', 'it is', 'It'];
    const asked = value ? 'on' : 'off';
    if (aiSettingsBusy) return;
    aiSettingsBusy = true;
    renderAiSettings();
    aiSettingsSay(`Saving: ${label} ${asked}`);
    let answer = null; // the server's answer when it says the save worked
    let told = null; // its answer when it failed and says all the page needs to know: the switch did not change, or all AI is held off
    let reason = 'No usable answer came back from the server.';
    try {
        const response = await fetch('/api/admin/ai-settings', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ [key]: value })
        });
        const data = await response.json();
        if (response.ok && data.success) answer = data;
        else reason = data.error || `The server answered ${response.status}`;
        if (!answer && data.settings && data.effective && ((key === 'all' && data.held) || !data.changed.includes(key))) told = data;
    } catch { /* no answer, or one that cannot be read */ }
    if (!/[.!?]$/.test(reason)) reason += '.';
    aiSettingsSaves += 1;
    try {
        const now = answer || told || await refreshAdminAiState();
        if (!now || !(now.success || told)) {
            aiSettingsSay(`Could not check whether this was saved. ${reason} Open this page again before changing a switch.`, 'error');
            if (!aiSettingsData) aiSettingsForget(`${AI_UNREAD}.`, true); // else the switches stay as they were before the press
            return;
        }
        aiSettingsData = now;
        adminAiState = now.effective;
        const matches = now.settings[key] === value;
        if (key === 'all' && matches && now.held) aiSettingsSay(`${label} ${is} ${asked} now, but not in the settings file. Read the note at the top of this page.`, 'error');
        else if (answer && matches) aiSettingsSay(`Saved: ${label} ${is} ${asked}.`);
        else if (matches && !told) aiSettingsSay(`${label} ${is} ${asked} now. The first answer of the server failed, so the page checked again.`);
        else if (answer) aiSettingsSay(`The server saved ${label} as ${asked}, but ${it} ${value ? 'off' : 'on'} now. ${has} may have been changed again.`, 'error');
        // here too when the server refused off: one that cannot read the switches shows them all off
        else aiSettingsSay(`Not saved. ${reason} ${now.held || now.fileNote || now.problem ? 'Read the note at the top of this page.' : 'The switches show what is saved now.'}`, 'error');
    } finally {
        aiSettingsBusy = false;
        renderAiSettings();
    }
}

document.addEventListener('change', (event) => {
    const input = event.target;
    if (input.id === 'ai-settings-all') return saveAiSetting('all', input.checked);
    if (input.dataset && input.dataset.aiKey && input.closest('#ai-settings-page')) saveAiSetting(input.dataset.aiKey, input.checked);
});
// <Jun Kai end>
