// Owner: Role 1, Zihan and Role 3, Jun Kai. Previous team: Nick (6), Caeden (5), Yu Kang (4).
// Part 26/30 of the admin page: parameter adjustment (load order in admin.html).
// ==================== PARAMETER ADJUSTMENT MANAGEMENT ====================

const DEFAULT_LANDING_LAYOUT_SETTINGS = {
    landingTextScale: 1,
    landingPanelWidth: 600,
    landingPanelMinHeight: 0,
    landingPanelPadding: 60,
    landingPanelOffsetX: 0,
    landingPanelOffsetY: 0,
    startButtonOffsetX: 0,
    startButtonOffsetY: 0,
    startButtonWidth: 280,
    startButtonHeight: 64,
    pledgeboardButtonOffsetX: 0,
    pledgeboardButtonOffsetY: 0,
    pledgeboardButtonWidth: 600,
    pledgeboardButtonHeight: 64
};

// <Jun Kai start>
// The page is grouped by kiosk screen now. Each old tab opens the step that holds most of its settings.
const PARAMETER_TAB_STEPS = {
    'feedback-tab': 'thanks',
    'landing-layout-tab': 'start',
    'content-tab': 'pledge',
    'email-tab': 'email',
    'features-tab': 'photo',
    'validation-tab': 'details',
    'photo-tab': 'photo',
    'assets-tab': 'look',
    'archive-tab': 'archive'
};

// shows one step (or one "Behind the scenes" group); jump scrolls to it, for the buttons below the steps
function showParameterStep(step, jump = false) {
    const page = document.getElementById('parameter-adjustment-page');
    const target = page?.querySelector(`[data-pa-group="${step}"]`);
    if (!target) return;
    page.querySelectorAll('[data-pa-group]').forEach((group) => { group.hidden = group !== target; });
    page.querySelectorAll('button[data-pa-step]').forEach((button) => {
        const on = button.dataset.paStep === step;
        button.classList.toggle('is-active', on);
        if (on) button.setAttribute('aria-current', 'step');
        else button.removeAttribute('aria-current');
    });
    page.dataset.paCurrent = step;
    updateParameterPreview();
    if (jump) target.scrollIntoView({ block: 'start' });
}

function switchParameterTab(tabId) {
    showParameterStep(PARAMETER_TAB_STEPS[tabId] || 'start');
}

// Unsaved changes: the values right after a load or a save are kept, and every edit is compared with them, so the
// save bar can say how many settings changed and in which steps, and those steps get a small dot.
let parameterSnapshot = new Map();

function parameterControls() {
    return [...document.querySelectorAll('#parameter-adjustment-page [data-pa-group] :is(input, select, textarea), #tree-adjustment-page :is(input, select, textarea)[id]:not([id^="tree3d-"])')] // the 2D fields of Tree Settings share the save
        .filter((control) => control.type !== 'file');
}

function parameterControlKey(control) {
    return control.id || `${control.name}:${control.value}`;
}
// the setting that a field belongs to: a time and its unit are one, and so are Screen size and its width and height
const parameterSettingKey = (control) => parameterControlKey(control).replace(/(Time|Hours|Unit)$|(screen)(Preset|Width|Height)$/, '$2');

function parameterControlValue(control) {
    return control.type === 'checkbox' || control.type === 'radio' ? control.checked : control.value;
}

const parameterValues = () => new Map(parameterControls().map((control) => [parameterControlKey(control), parameterControlValue(control)]));
let parameterLoaded = {}, parameterSaving = null; // the settings as the server gave them, and the save on its way
let parameterForm = {}; // what the form made of parameterLoaded
function takeParameterSnapshot(config) {
    parameterSnapshot = parameterValues();
    parameterLoaded = config;
    parameterForm = collectParameterForm();
    parameterForm.badgeLeafStyles.leafScale = config.badgeLeafStyles?.leafScale; // one slider, saved in two places: a save makes them equal again
    updateParameterChanges();
}

// what this page changed, for the save (uiOnlyChanged in uiKit.js)
function changedParameters() {
    const flat = (groups) => Object.fromEntries(Object.entries(groups).flatMap(([group, values]) => Object.entries(values || {}).map(([key, value]) => [`${group}.${key}`, value])));
    const { seen, ...changed } = uiOnlyChanged(flat(parameterForm), flat(collectParameterForm()), flat(parameterLoaded));
    const groups = { seen };
    for (const [name, value] of Object.entries(changed)) (groups[name.split('.')[0]] ||= {})[name.split('.')[1]] = value;
    return groups;
}

function setParameterControl(control, values) {
    const value = values.get(parameterControlKey(control));
    if (value === undefined || value === parameterControlValue(control)) return;
    control[control.type === 'checkbox' || control.type === 'radio' ? 'checked' : 'value'] = value;
    control.dispatchEvent(new Event('input', { bubbles: true })); // the previews and the numbers beside a slider
}

// a setting in the words of the page: step, heading, label
function parameterControlName(control) {
    let heading = control.closest('.ui-field');
    while (heading && !heading.matches('.pa-subhead')) heading = heading.previousElementSibling;
    return [control.closest('[data-pa-group]')?.dataset.paName, heading?.textContent, control.labels[0]?.textContent || control.getAttribute('aria-label')].filter(Boolean).map((text) => text.trim()).join(', ');
}

// Somebody else saved in between: the form takes what is saved now and keeps the changes of this page. The admin is asked about
// what both changed. Gives null when the admin goes back: then the form and what it was opened with are as before.
// Settings are compared and not fields: 60 minutes here and 2 hours there never become 2 minutes
async function takeSavedParameters(saved, before = parameterSnapshot) {
    const older = [parameterSnapshot, parameterLoaded, parameterForm], mine = parameterValues();
    populateParameterForm(saved);
    const now = parameterSnapshot, controls = parameterControls(), at = (values, control) => values.get(parameterControlKey(control));
    const settings = new Map(controls.map((control) => [parameterSettingKey(control), []])), parts = (control) => settings.get(parameterSettingKey(control));
    controls.forEach((control) => parts(control).push(control)); // the fields of each setting
    const words = (control, values) => { // a setting in words: 60 minutes, or Custom width and height 7 × 2. Another screen size has no sides of its own
        const fields = parts(control), [first, ...rest] = fields.map((one) => [...(one.options || [])].find((option) => option.value === at(values, one))?.textContent.trim() ?? at(values, one));
        return first && rest.length && (!fields[0].options || at(values, fields[0]) === 'custom') ? `${first} ${rest.join(' × ')}` : first;
    };
    const changed = controls.filter((control) => words(control, mine) !== words(control, before));
    const both = changed.filter((control) => control === parts(control)[0] && words(control, before) === words(control, older[0]) && ![words(control, before), words(control, mine)].includes(words(control, now)));
    changed.forEach((control) => setParameterControl(control, mine));
    const yours = both.length ? await uiKeepWhich(both.map((control) => ({ name: parameterControlName(control), before: words(control, before), now: words(control, now), mine: words(control, mine) }))) : [];
    if (!yours) [parameterSnapshot, parameterLoaded, parameterForm] = older;
    (yours ? both.filter((control, i) => !yours[i]).flatMap(parts) : controls).forEach((control) => setParameterControl(control, yours ? now : mine));
    return yours;
}

function updateParameterChanges() {
    const page = document.getElementById('parameter-adjustment-page');
    const text = document.getElementById('pa-changes');
    if (!page || !text) return;
    const changed = new Map();
    parameterControls().forEach((control) => {
        const key = parameterControlKey(control);
        if (!parameterSnapshot.has(key) || parameterSnapshot.get(key) === parameterControlValue(control)) return;
        if (control.type === 'radio' && !control.checked) return; // a radio pair counts once
        const group = control.closest('[data-pa-group]');
        if (!group) return; // Tree Settings has its own line
        changed.set(group, (changed.get(group) || 0) + 1);
    });
    page.querySelectorAll('button[data-pa-step]').forEach((button) => {
        const has = [...changed.keys()].some((group) => group.dataset.paGroup === button.dataset.paStep);
        button.classList.toggle('has-changes', has);
        const flag = button.querySelector('.pa-step-flag');
        if (flag) flag.hidden = !has;
    });
    const count = [...changed.values()].reduce((sum, n) => sum + n, 0);
    const wasEmpty = text.hidden;
    text.hidden = count === 0;
    if (!count) return;
    // groups in page order, so the steps read the way a visitor meets them
    const names = [...page.querySelectorAll('[data-pa-group]')].filter((group) => changed.has(group)).map((group) => group.dataset.paName);
    const where = names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0];
    text.textContent = `${count} ${count === 1 ? 'change' : 'changes'} not saved yet, in ${where}`;
    // the first edit after a load or save makes the old "loaded" or "saved" message out of date
    if (wasEmpty) {
        const status = document.getElementById('parameter-status');
        if (status) status.innerHTML = '';
    }
}

function bindParameterChanges() {
    const page = document.getElementById('parameter-adjustment-page');
    if (!page || page.dataset.changesBound) return;
    page.addEventListener('input', updateParameterChanges);
    page.addEventListener('change', updateParameterChanges);
    page.dataset.changesBound = 'true';
}

// Live preview: a sketch of the chosen kiosk screen, built from the values on the page, saved or not. It follows
// the kiosk's own rules: the thank you screen shows the subtitle only when the message is empty, the pledge coach
// title carries the campaign title while Smart campaign is on, the beauty filter needs both of its switches, and the
// email uses the same default texts as backend/features/email/service.js when a box is empty.
const PARAMETER_EMAIL_DEFAULTS = {
    subject: 'Thank you for visiting RP Xperience Centre, {name}!',
    intro: 'Thank you for taking the time to visit our RP Xperience Centre and sharing your feedback. Attached below is your commemorative photo from your visit.',
    closing: 'We hope your experience has inspired you to take meaningful steps towards sustainability. Your feedback helps us improve and create better experiences for future visitors.',
    sender: 'RP Xperience Centre Team',
    footer: 'This is an automated email sent from the RP Xperience Centre kiosk system. Please do not reply to this message.'
};

function setPreviewText(preview, key, text) {
    preview.querySelectorAll(`[data-pa-text="${key}"]`).forEach((el) => { el.textContent = text; });
}

function showPreviewPart(preview, key, on) {
    preview.querySelectorAll(`[data-pa-show="${key}"]`).forEach((el) => { el.hidden = !on; });
}

// an emptied text is the kiosk's own one again (backend/features/parameters/visitorPage.js), which the box shows in grey
const textOrOwn = (id) => getInputValue(id) || document.getElementById(id)?.placeholder || '';

function updateParameterPreview() {
    const page = document.getElementById('parameter-adjustment-page');
    const preview = document.getElementById('pa-preview');
    if (!page || !preview) return;
    const block = preview.querySelector(`[data-pa-preview="${page.dataset.paCurrent || 'start'}"]`);
    preview.querySelectorAll('[data-pa-preview]').forEach((part) => { part.hidden = part !== block; });
    preview.hidden = !block;
    page.querySelector('.pa-work')?.classList.toggle('has-preview', Boolean(block));
    if (!block) return;
    // <Jun Kai start> step 1 shows the real kiosk page (kioskPreview.js), the other steps a sketch
    const about = document.getElementById('pa-preview-about');
    if (about) {
        about.textContent = block.dataset.paPreview === 'start'
            ? 'The real start screen, small, with the sizes and positions of this step before you save.'
            : 'A sketch of this screen with your unsaved changes.';
    }
    // <Jun Kai end>

    // the look every feedback screen shares
    preview.style.setProperty('--pa-accent', normalizeHexColor(getInputValue('param-feedbackAccentColor'), '#4a7c59'));
    preview.style.setProperty('--pa-card-alpha', String(clampNumber(getInputValue('param-feedbackCardOpacity'), 0.55, 1, 0.9)));
    const background = getInputValue('param-feedbackBackground');
    // a custom property, so dark mode leaves the typed background as it is
    preview.querySelectorAll('.pa-screen').forEach((screen) => {
        if (background) screen.style.setProperty('--pa-screen-bg', background);
        else screen.style.removeProperty('--pa-screen-bg');
    });
    showPreviewPart(preview, 'languages', getCheckedValue('flag-floatingLanguageSelectorEnabled'));

    const nameMin = getInputValue('rule-nameMinLength') || '0';
    const nameMax = getInputValue('rule-nameMaxLength') || '80';
    setPreviewText(preview, 'details', textOrOwn('param-detailsPrompt'));
    setPreviewText(preview, 'name-need', getCheckedValue('rule-nameRequired') ? '(required)' : '(optional)');
    setPreviewText(preview, 'name-rule', `${nameMin} to ${nameMax} letters`);
    setPreviewText(preview, 'email-need', getCheckedValue('rule-emailRequired') ? '(required)' : '(optional)');

    setPreviewText(preview, 'questions', textOrOwn('param-feedbackPrompt'));
    showPreviewPart(preview, 'questions-required', getCheckedValue('rule-requiredQuestionsEnabled'));

    // <Jun Kai start> Zihan's work takes the pledge switch out of Kiosk Settings, so the pledge step is always on
    const pledgeOn = true;
    // <Jun Kai end>
    setPreviewText(preview, 'pledge', textOrOwn('param-pledgePrompt'));
    setPreviewText(preview, 'pledge-need', '(required)'); // <Jun Kai/> a pledge is always required with Zihan's work
    setPreviewText(preview, 'pledge-rule', `${getInputValue('rule-pledgeMinLength') || '0'} to ${getInputValue('rule-pledgeMaxLength') || '500'} characters`);
    showPreviewPart(preview, 'pledge-topic', getCheckedValue('rule-pledgeTopicRequired'));
    showPreviewPart(preview, 'pledge-off', !pledgeOn);
    preview.querySelector('[data-pa-preview="pledge"] .pa-device')?.classList.toggle('is-off', !pledgeOn);

    const camera = getCheckedValue('flag-cameraCaptureEnabled');
    const upload = getCheckedValue('flag-photoUploadEnabled');
    const beauty = getCheckedValue('flag-beautyFilterEnabled') && getRadioBoolean('beauty-filter');
    const overlay = getInputValue('param-defaultOverlayTheme');
    showPreviewPart(preview, 'camera', camera);
    showPreviewPart(preview, 'upload', upload);
    showPreviewPart(preview, 'photo-none', !camera && !upload);
    showPreviewPart(preview, 'beauty', beauty);
    setPreviewText(preview, 'beauty', `Beauty filter: ${getInputValue('param-beautyFilterStrength') || 'medium'}`);
    setPreviewText(preview, 'overlay', overlay ? `Overlay picked first: ${overlay}` : 'No overlay picked first');

    setPreviewText(preview, 'thanks-title', textOrOwn('param-thankYouTitle'));
    setPreviewText(preview, 'thanks-footer', textOrOwn('param-thankYouFooter'));

    const name = 'Alex';
    const personal = (value, fallback) => (value || fallback).replace(/\{name\}/g, name);
    // the rule of the email itself (sendThankYouEmail in backend/features/email/service.js)
    const mailPhoto = getCheckedValue('flag-thankYouEmailEnabled');
    const mailOn = mailPhoto || getCheckedValue('flag-badgeEmailEnabled');
    const intro = personal(getInputValue('param-thankYouIntro'), PARAMETER_EMAIL_DEFAULTS.intro);
    setPreviewText(preview, 'mail-subject', personal(getInputValue('param-thankYouSubject'), PARAMETER_EMAIL_DEFAULTS.subject));
    setPreviewText(preview, 'mail-from', personal(getInputValue('param-senderName'), PARAMETER_EMAIL_DEFAULTS.sender));
    setPreviewText(preview, 'mail-greeting', `Dear ${name},`);
    setPreviewText(preview, 'mail-intro', mailPhoto ? intro : intro.replace(/\s*Attached below is your commemorative photo from your visit\./i, ''));
    setPreviewText(preview, 'mail-closing', personal(getInputValue('param-thankYouClosing'), PARAMETER_EMAIL_DEFAULTS.closing));
    setPreviewText(preview, 'mail-footer', personal(getInputValue('param-footerNote'), PARAMETER_EMAIL_DEFAULTS.footer));
    showPreviewPart(preview, 'mail-badge', getCheckedValue('flag-badgeEmailEnabled'));
    showPreviewPart(preview, 'mail-photo', mailPhoto);
    showPreviewPart(preview, 'mail-off', !mailOn);
    showPreviewPart(preview, 'mail-no-photo', mailOn && !mailPhoto);
    showPreviewPart(preview, 'mail-on', mailOn);
    preview.querySelector('[data-pa-preview="email"] .pa-device')?.classList.toggle('is-off', !mailOn);
}

function bindParameterPreview() {
    const page = document.getElementById('parameter-adjustment-page');
    if (!page || page.dataset.previewBound) return;
    page.addEventListener('input', updateParameterPreview);
    page.addEventListener('change', updateParameterPreview);
    page.dataset.previewBound = 'true';
}
// <Jun Kai end>

// <Jun Kai start>
// the page's icons are drawn once, the first time it opens
function fillParameterIcons() {
    document.querySelectorAll('#parameter-adjustment-page [data-fb-icon]').forEach((slot) => {
        if (!slot.firstChild) slot.innerHTML = uiIcon(slot.dataset.fbIcon, slot.closest('button') ? 15 : 16);
    });
}

// the status sits in the save bar as a small coloured pill
function setParameterStatus(message, type = 'info') {
    const status = document.getElementById('parameter-status');
    if (!status) return;
    const tone = type === 'success' ? 'ok' : type === 'error' ? 'down' : 'info';
    status.innerHTML = `<span class="ui-pill ui-pill-${tone}"><span class="ui-dot"></span>${escapeHtmlSafe(message)}</span>`;
}
// <Jun Kai end>

function setInputValue(id, value) {
    const input = document.getElementById(id);
    if (input) input.value = value ?? '';
}

let bearVoicePreview;

async function playBearVoicePreview() {
    const status = document.getElementById('param-bearVoiceStatus');
    const voice = getInputValue('param-guideCharacter') === 'beary' ? 'chutki' : 'lutz';
    bearVoicePreview?.pause();
    const audio = new Audio('/feedback/audio/' + voice + '/preview.mp3');
    bearVoicePreview = audio;
    status.textContent = '';
    try {
        await audio.play();
    } catch {
        if (bearVoicePreview === audio) status.textContent = 'Could not play the voice preview.';
    }
}

const DEFAULT_PLEDGE_CATEGORY_COLOURS = {
    environmental: '#15803d',
    social: '#b45309',
    governance: '#2563eb'
};

function getInputValue(id) {
    return document.getElementById(id)?.value.trim() || '';
}

function setCheckedValue(id, value) {
    const input = document.getElementById(id);
    if (input) input.checked = value !== false;
}

function getCheckedValue(id) {
    return Boolean(document.getElementById(id)?.checked);
}

function setRadioValue(name, value) {
    const selected = document.querySelector(`input[name="${name}"][value="${String(Boolean(value))}"]`);
    if (selected) selected.checked = true;
}

function getRadioBoolean(name) {
    const selected = document.querySelector(`input[name="${name}"]:checked`);
    return selected ? selected.value === 'true' : false;
}

// An empty box gives the fallback (the default), not 0: an empty "Time at the Bottom Middle" used to save 0 and
// make new leaves skip the bottom middle.
function getNumberValue(id, fallback) {
    const raw = getInputValue(id);
    if (raw === '') return fallback;
    const number = Number(raw);
    return Number.isFinite(number) ? number : fallback;
}

function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    const safeNumber = Number.isFinite(number) ? number : fallback;
    return Math.min(max, Math.max(min, safeNumber));
}

function getDefaultBadgeLeafColors() {
    return { ...DEFAULT_BADGE_LEAF_COLORS };
}

// The leaf colours under Badge Leaf Styling: every badge (as the badge emails), and Multiple pledges, for a
// visitor who chose several pledge topics (a leaf colour only, no email of its own; Owner: Role 2, Wei Jie).
const BADGE_LEAF_STYLE_BADGES = [...DEFAULT_BADGE_EMAIL_BADGES, { key: 'multi-pledge', name: 'Multiple pledges' }];

function normalizeHexColor(value, fallback = '#4a7c59') {
    const color = String(value || '').trim();
    return /^#[0-9a-fA-F]{6}$/.test(color) ? color : fallback;
}

function getBadgeLeafColorInputId(key) {
    return `badge-leaf-color-${key}`;
}

function getBadgeLeafStyleColors(configColors = {}) {
    return {
        ...getDefaultBadgeLeafColors(),
        ...(configColors || {})
    };
}

function collectSharedLeafScale() {
    const rawValue = getInputValue('param-sharedLeafScale') || getInputValue('param-leafDisplayScale');
    return clampNumber(rawValue, 0.4, 2, 1);
}

function setSharedLeafScale(value) {
    const scale = clampNumber(value, 0.4, 2, 1);
    const normalized = Number(scale.toFixed(2));
    setInputValue('param-sharedLeafScale', normalized);
    setInputValue('param-leafDisplayScale', normalized);

    const sharedOutput = document.getElementById('param-sharedLeafScaleValue');
    if (sharedOutput) sharedOutput.textContent = `${normalized.toFixed(2)}x`;

    const oldOutput = document.getElementById('param-leafDisplayScaleValue');
    if (oldOutput) oldOutput.textContent = String(normalized);

    document.querySelectorAll('.badge-leaf-preview').forEach(preview => {
        preview.style.setProperty('--badge-preview-scale', normalized);
    });

    const previewBox = document.getElementById('previewLeafBox');
    if (previewBox) {
        previewBox.style.transform = `scale(${normalized})`;
    }
}

function collectBadgeLeafStyleColors() {
    const defaults = getDefaultBadgeLeafColors();
    return BADGE_LEAF_STYLE_BADGES.reduce((colors, badge) => {
        colors[badge.key] = normalizeHexColor(getInputValue(getBadgeLeafColorInputId(badge.key)), defaults[badge.key]);
        return colors;
    }, {});
}

function updateBadgeLeafPreviews() {
    const colors = collectBadgeLeafStyleColors();
    BADGE_LEAF_STYLE_BADGES.forEach((badge) => {
        const preview = document.querySelector(`[data-preview-badge-leaf="${badge.key}"]`);
        if (preview) {
            preview.style.setProperty('--badge-preview-color', colors[badge.key]);
        }
    });
    setSharedLeafScale(collectSharedLeafScale());
}

function updateFeedbackStylePreview() {
    const opacity = clampNumber(getInputValue('param-feedbackCardOpacity'), 0.55, 1, 0.9);
    const accentColor = normalizeHexColor(getInputValue('param-feedbackAccentColor'), '#4a7c59');

    const opacityOutput = document.getElementById('param-feedbackCardOpacityValue');
    if (opacityOutput) opacityOutput.textContent = opacity.toFixed(2);

    const preview = document.getElementById('feedback-style-preview');
    if (preview) {
        preview.style.setProperty('--feedback-preview-color', accentColor);
        preview.textContent = `Card opacity ${opacity.toFixed(2)}`;
    }
}

function bindFeedbackAndLeafStyleControls() {
    [
        'param-feedbackCardOpacity',
        'param-feedbackAccentColor'
    ].forEach((id) => {
        const input = document.getElementById(id);
        if (input && !input.dataset.feedbackStyleBound) {
            input.addEventListener('input', updateFeedbackStylePreview);
            input.dataset.feedbackStyleBound = 'true';
        }
    });

    [
        'param-sharedLeafScale',
        'param-leafDisplayScale'
    ].forEach((id) => {
        const input = document.getElementById(id);
        if (input && !input.dataset.sharedLeafBound) {
            input.addEventListener('input', () => {
                setSharedLeafScale(input.value);
                updateBadgeLeafPreviews();
            });
            input.dataset.sharedLeafBound = 'true';
        }
    });

    BADGE_LEAF_STYLE_BADGES.forEach((badge) => {
        const input = document.getElementById(getBadgeLeafColorInputId(badge.key));
        if (input && !input.dataset.badgeLeafBound) {
            input.addEventListener('input', updateBadgeLeafPreviews);
            input.dataset.badgeLeafBound = 'true';
        }
    });
}

function getLandingLayoutValues() {
    return {
        landingTextScale: clampNumber(getInputValue('layout-landingTextScale'), 0.75, 1.4, 1),
        landingPanelWidth: clampNumber(getInputValue('layout-landingPanelWidth'), 360, 1000, 600),
        landingPanelMinHeight: clampNumber(getInputValue('layout-landingPanelMinHeight'), 0, 900, 0),
        landingPanelPadding: clampNumber(getInputValue('layout-landingPanelPadding'), 20, 120, 60),
        landingPanelOffsetX: clampNumber(getInputValue('layout-landingPanelOffsetX'), -360, 360, 0),
        landingPanelOffsetY: clampNumber(getInputValue('layout-landingPanelOffsetY'), -220, 220, 0),
        startButtonOffsetX: clampNumber(getInputValue('layout-startButtonOffsetX'), -220, 220, 0),
        startButtonOffsetY: clampNumber(getInputValue('layout-startButtonOffsetY'), -160, 160, 0),
        startButtonWidth: clampNumber(getInputValue('layout-startButtonWidth'), 180, 600, 280),
        startButtonHeight: clampNumber(getInputValue('layout-startButtonHeight'), 44, 120, 64),
        pledgeboardButtonOffsetX: clampNumber(getInputValue('layout-pledgeboardButtonOffsetX'), -220, 220, 0),
        pledgeboardButtonOffsetY: clampNumber(getInputValue('layout-pledgeboardButtonOffsetY'), -160, 160, 0),
        pledgeboardButtonWidth: clampNumber(getInputValue('layout-pledgeboardButtonWidth'), 180, 900, 600),
        pledgeboardButtonHeight: clampNumber(getInputValue('layout-pledgeboardButtonHeight'), 44, 140, 64)
    };
}

function withLandingLayoutDefaults(config = {}) {
    return {
        ...config,
        layoutSettings: {
            ...DEFAULT_LANDING_LAYOUT_SETTINGS,
            ...(config.layoutSettings || {})
        }
    };
}

function updateLandingLayoutPreview() {
    const layout = getLandingLayoutValues();
    const scaleOutput = document.getElementById('layout-landingTextScaleValue');

    if (scaleOutput) {
        scaleOutput.textContent = `${layout.landingTextScale.toFixed(2)}x`;
    }

    // <Jun Kai/> the preview is the real kiosk page, small: it lays itself out with these numbers (kioskPreview.js)
    kioskPreviewDraft('pa-start-preview', { layout });
}

function resetLandingLayoutPreview() {
    setInputValue('layout-landingTextScale', 1);
    setInputValue('layout-landingPanelWidth', 600);
    setInputValue('layout-landingPanelMinHeight', 0);
    setInputValue('layout-landingPanelPadding', 60);
    setInputValue('layout-landingPanelOffsetX', 0);
    setInputValue('layout-landingPanelOffsetY', 0);
    setInputValue('layout-startButtonOffsetX', 0);
    setInputValue('layout-startButtonOffsetY', 0);
    setInputValue('layout-startButtonWidth', 280);
    setInputValue('layout-startButtonHeight', 64);
    setInputValue('layout-pledgeboardButtonOffsetX', 0);
    setInputValue('layout-pledgeboardButtonOffsetY', 0);
    setInputValue('layout-pledgeboardButtonWidth', 600);
    setInputValue('layout-pledgeboardButtonHeight', 64);
    updateLandingLayoutPreview();
    // <Jun Kai start>
    updateParameterChanges();
    updateParameterPreview();
    // <Jun Kai end>
}

function bindLandingLayoutPreview() {
    [
        'layout-landingTextScale',
        'layout-landingPanelWidth',
        'layout-landingPanelMinHeight',
        'layout-landingPanelPadding',
        'layout-landingPanelOffsetX',
        'layout-landingPanelOffsetY',
        'layout-startButtonOffsetX',
        'layout-startButtonOffsetY',
        'layout-startButtonWidth',
        'layout-startButtonHeight',
        'layout-pledgeboardButtonOffsetX',
        'layout-pledgeboardButtonOffsetY',
        'layout-pledgeboardButtonWidth',
        'layout-pledgeboardButtonHeight'
    ].forEach(id => {
        const input = document.getElementById(id);
        if (input && !input.dataset.previewBound) {
            input.addEventListener('input', updateLandingLayoutPreview);
            input.dataset.previewBound = 'true';
        }
    });
}

// <Jun Kai start> the photo and overlay settings as they were loaded. Their size and type limits are used by nothing, so the
// page has no fields for them; a save sends them back the way they came
let parametersWithoutField = {};
// <Jun Kai end>

function populateParameterForm(config) {
    const feedback = config.feedbackMessages || {};
    const content = config.contentSettings || {};
    const campaign = config.campaignSettings || {};
    const email = config.emailContent || {};
    // Feature flags and centralized validation rules loaded into admin controls (DONE BY CAEDEN)
    const flags = config.featureFlags || {};
    const rules = config.validationRules || {};
    const tree = config.treeParameters || {};
    const feedbackStyle = config.feedbackPageStyle || {};
    const badgeLeafStyles = config.badgeLeafStyles || {};
    const photo = config.photoSettings || {};
    const overlay = config.overlaySettings || {};
    parametersWithoutField = { photo, overlay }; // <Jun Kai/>
    const assets = config.visualAssets || {};
    const layout = { ...DEFAULT_LANDING_LAYOUT_SETTINGS, ...(config.layoutSettings || {}) };
    const archive = config.archiveSettings || {}; // Auto-archive settings loaded into admin controls (Done by Caeden)

    setInputValue('param-thankYouTitle', feedback.thankYouTitle);
    setInputValue('param-thankYouSubtitle', feedback.thankYouSubtitle);
    setInputValue('param-thankYouMessage', feedback.thankYouMessage);
    setInputValue('param-thankYouFooter', feedback.thankYouFooter);
    setInputValue('param-consentPrompt', feedback.consentPrompt);
    setInputValue('param-detailsPrompt', feedback.detailsPrompt);
    setInputValue('param-feedbackPrompt', feedback.feedbackPrompt);
    setInputValue('param-pledgePrompt', feedback.pledgePrompt);

    setInputValue('param-vipTabletIp', content.vipTabletIp || '');
    setInputValue('param-guideCharacter', content.guideCharacter === 'beary' ? 'beary' : 'student');
    for (const [category, colour] of Object.entries(DEFAULT_PLEDGE_CATEGORY_COLOURS)) {
        setInputValue('param-pledgeColour-' + category, content.pledgeCategoryColours?.[category] || colour);
    }
    setInputValue('param-allowMultiplePledges', String(content.allowMultiplePledges === true));
    const pledgeExamples = Array.isArray(content.pledgeExamples) ? content.pledgeExamples : [];
    setInputValue('param-temporaryRetentionDays', content.temporaryRetentionDays || 7);
    setInputValue('param-pledgeExample1', pledgeExamples[0] || 'Carry a reusable bottle and cutlery every day');
    setInputValue('param-pledgeExample2', pledgeExamples[1] || 'Sort waste properly and recycle whenever possible');
    setInputValue('param-pledgeExample3', pledgeExamples[2] || 'Reduce food waste by taking only what I can finish');

    const campaignExamples = Array.isArray(campaign.pledgeExamples) ? campaign.pledgeExamples : [];
    setCheckedValue('campaign-enabled', campaign.enabled === true);
    setInputValue('campaign-title', campaign.title || 'Food Waste Week');
    setInputValue('campaign-cadence', campaign.cadence || 'weekly');
    setInputValue('campaign-treeSubtitle', campaign.treeSubtitle || "This week's focus: reduce food waste through mindful choices.");
    setInputValue('campaign-pulseGoal', campaign.pulseGoal || 100);
    setInputValue('campaign-badgeEmphasis', campaign.badgeEmphasis || 'sustainable-living');
    setInputValue('campaign-focusKeywords', (campaign.focusKeywords || []).join(','));
    setInputValue('campaign-pledgeExample1', campaignExamples[0] || 'Take only what I can finish during meals');
    setInputValue('campaign-pledgeExample2', campaignExamples[1] || 'Share food waste tips with one friend this week');
    setInputValue('campaign-pledgeExample3', campaignExamples[2] || 'Choose reusable containers for takeaway food');

    setInputValue('param-thankYouSubject', email.thankYouSubject);
    setInputValue('param-thankYouIntro', email.thankYouIntro);
    setInputValue('param-thankYouClosing', email.thankYouClosing);
    setInputValue('param-senderName', email.senderName);
    setInputValue('param-footerNote', email.footerNote);

    setCheckedValue('flag-cameraCaptureEnabled', flags.cameraCaptureEnabled);
    setCheckedValue('flag-photoUploadEnabled', flags.photoUploadEnabled);
    setCheckedValue('flag-beautyFilterEnabled', flags.beautyFilterEnabled);
    //pledge enabled checkbox removed (zihan)
    setCheckedValue('flag-badgeEmailEnabled', flags.badgeEmailEnabled);
    setCheckedValue('flag-thankYouEmailEnabled', flags.thankYouEmailEnabled);
    setCheckedValue('flag-floatingLanguageSelectorEnabled', flags.floatingLanguageSelectorEnabled === true);

    setCheckedValue('rule-nameRequired', rules.nameRequired);
    setInputValue('rule-nameMinLength', rules.nameMinLength);
    setInputValue('rule-nameMaxLength', rules.nameMaxLength);
    setCheckedValue('rule-emailRequired', rules.emailRequired);
    setInputValue('rule-dailySubmissionLimitPerEmail', typeof rules.dailySubmissionLimitPerEmail === 'undefined' ? 1 : rules.dailySubmissionLimitPerEmail);
    setCheckedValue('rule-requiredQuestionsEnabled', rules.requiredQuestionsEnabled);
    //pledge required set checked value removed (zihan)
    setInputValue('rule-pledgeMinLength', rules.pledgeMinLength);
    setInputValue('rule-pledgeMaxLength', rules.pledgeMaxLength);
    setCheckedValue('rule-pledgeTopicRequired', rules.pledgeTopicRequired);
    setCheckedValue('rule-photoRequired', rules.photoRequired);
    setInputValue('rule-maxPhotoFileSizeMb', rules.maxPhotoFileSizeMb);
    setInputValue('rule-allowedPhotoFormats', (rules.allowedPhotoFormats || []).join(','));
    setInputValue('param-ovalWidth', tree.ovalWidth);
    setInputValue('param-ovalHeight', tree.ovalHeight);
    setInputValue('param-ovalTopOffset', tree.ovalTopOffset);
    setInputValue('param-leafRefreshInterval', tree.leafRefreshInterval);
    setInputValue('param-leafOpacity', tree.leafOpacity);
    setInputValue('param-leafAnimationDuration', tree.leafAnimationDuration);
    setInputValue('param-leafShowcaseSeconds', tree.leafShowcaseSeconds ?? 12);
    setInputValue('tree3d-leafShowcaseSeconds', tree.leafShowcaseSeconds ?? 12); // the same setting in the 3D panel
    setInputValue('param-leafFallThreshold', tree.leafFallThreshold);
    setInputValue('param-leafFallDuration', tree.leafFallDuration);
    const normalizedTreeStage = Number.isInteger(Number(tree.treeStage))
        ? Math.max(0, Math.min(4, Number(tree.treeStage)))
        : 0;
    setInputValue('param-treeStage', normalizedTreeStage);
    const treeStageStatus = document.getElementById('tree-stage-status');
    if (treeStageStatus) {
        treeStageStatus.textContent = `Current: stage ${normalizedTreeStage}. Shown on /tree after apply.`;
    }
    setInputValue('param-treeDisplayMode', tree.treeDisplayMode || '2d');
    // The 2D tree's picture style (js/tree.js): painted, or captured from the 3D tree.
    setInputValue('param-treeStyle', ['natural', 'digital'].includes(tree.treeStyle) ? tree.treeStyle : 'painted');
    if (typeof setScreenSizeFields === 'function') setScreenSizeFields('param', tree.screenSize); // js/tree.js
    if (typeof loadTreeStylePreviews === 'function') loadTreeStylePreviews();
    setCheckedValue('param-showTitleBox', tree.showTitleBox !== false);
    // Leaf display scale (new) - Done by Yu Kang
    const badgeLeafScale = Number(badgeLeafStyles.leafScale);
    const leafScale = typeof tree.leafDisplayScale !== 'undefined'
        ? tree.leafDisplayScale
        : (Number.isFinite(badgeLeafScale) ? badgeLeafScale : 1);
    const vipLeafScale = typeof tree.vipLeafDisplayScale !== 'undefined'
        ? tree.vipLeafDisplayScale
        : leafScale;
    const leafScaleEl = document.getElementById('param-leafDisplayScale');
    if (leafScaleEl) {
        leafScaleEl.value = leafScale;
        const valEl = document.getElementById('param-leafDisplayScaleValue');
        if (valEl) valEl.textContent = String(leafScale);
    }
    const vipLeafScaleEl = document.getElementById('param-vipLeafDisplayScale');
    if (vipLeafScaleEl) {
        vipLeafScaleEl.value = vipLeafScale;
        const vipValEl = document.getElementById('param-vipLeafDisplayScaleValue');
        if (vipValEl) vipValEl.textContent = String(vipLeafScale);
    }
    setSharedLeafScale(leafScale);
    // "A leaf stays light for", in hours (24 when unset or 0, as the 2D tree takes it), shown in minutes when it
    // is not a whole number of hours (so 1 minute shows as 1 minute).
    const tintHours = Number(badgeLeafStyles.tintDurationHours) > 0 ? Number(badgeLeafStyles.tintDurationHours) : 24;
    badgeTintSavedAsDefault = !(Number(badgeLeafStyles.tintDurationHours) > 0); // <Jun Kai/> a saved 0 is the 24 h default
    const tintInHours = Number.isInteger(tintHours);
    setInputValue('param-tintDurationHours', tintInHours ? tintHours : Math.max(1, Math.round(tintHours * 60)));
    setInputValue('param-tintDurationUnit', tintInHours ? 'hours' : 'minutes');

    const badgeLeafColors = getBadgeLeafStyleColors(badgeLeafStyles.colors);
    const defaultBadgeLeafColors = getDefaultBadgeLeafColors();
    BADGE_LEAF_STYLE_BADGES.forEach((badge) => {
        setInputValue(
            getBadgeLeafColorInputId(badge.key),
            normalizeHexColor(badgeLeafColors[badge.key], defaultBadgeLeafColors[badge.key])
        );
    });
    setRadioValue('beauty-filter', photo.beautyFilterEnabled);
    setInputValue('param-beautyFilterStrength', photo.beautyFilterStrength || 'medium');
    setInputValue('param-boomerangFrameDelayMs', photo.boomerangFrameDelayMs || 90); // changes made by nick
    setInputValue('param-boomerangQuality', photo.boomerangQuality || 'medium'); // Boomerang quality preset (DONE BY NICK)
    setInputValue('param-gifOverlaySpeed', overlay.gifOverlaySpeed || 1); // changes made by nick
    setInputValue('param-backgroundDescription', feedbackStyle.backgroundDescription || '');
    setInputValue('param-feedbackBackground', feedbackStyle.backgroundCss || assets.feedbackBackground);
    setInputValue('param-feedbackCardOpacity', clampNumber(feedbackStyle.cardOpacity, 0.55, 1, 0.9).toFixed(2));
    setInputValue('param-feedbackAccentColor', normalizeHexColor(feedbackStyle.accentColor, '#4a7c59'));
    setInputValue('param-treeBackground', assets.treeBackground);
    setInputValue('param-defaultOverlayTheme', assets.defaultOverlayTheme);
    setInputValue('layout-landingTextScale', layout.landingTextScale ?? 1);
    setInputValue('layout-landingPanelWidth', layout.landingPanelWidth ?? 600);
    setInputValue('layout-landingPanelMinHeight', layout.landingPanelMinHeight ?? 0);
    setInputValue('layout-landingPanelPadding', layout.landingPanelPadding ?? 60);
    setInputValue('layout-landingPanelOffsetX', layout.landingPanelOffsetX ?? 0);
    setInputValue('layout-landingPanelOffsetY', layout.landingPanelOffsetY ?? 0);
    setInputValue('layout-startButtonOffsetX', layout.startButtonOffsetX ?? 0);
    setInputValue('layout-startButtonOffsetY', layout.startButtonOffsetY ?? 0);
    setInputValue('layout-startButtonWidth', layout.startButtonWidth ?? 280);
    setInputValue('layout-startButtonHeight', layout.startButtonHeight ?? 64);
    setInputValue('layout-pledgeboardButtonOffsetX', layout.pledgeboardButtonOffsetX ?? 0);
    setInputValue('layout-pledgeboardButtonOffsetY', layout.pledgeboardButtonOffsetY ?? 0);
    setInputValue('layout-pledgeboardButtonWidth', layout.pledgeboardButtonWidth ?? 600);
    setInputValue('layout-pledgeboardButtonHeight', layout.pledgeboardButtonHeight ?? 64);
    bindLandingLayoutPreview();
    updateLandingLayoutPreview();
    bindFeedbackAndLeafStyleControls();
    updateFeedbackStylePreview();
    updateBadgeLeafPreviews();
    // Leaf image preview - Done by Yu Kang
    const previewBox = document.getElementById('previewLeafBox');
    if (previewBox) {
        if (assets.leafImage) {
            const leafPreviewPath = assets.leafImage.startsWith('/')
                ? assets.leafImage
                : `/assets/Tree/leaf/${assets.leafImage}`;
            previewBox.style.backgroundImage = `url('${leafPreviewPath}')`;
        } else {
            // None chosen: the 2D tree's own leaf pictures from /assets/Tree/leaf (New/Old Left/Right Leaf).
            previewBox.style.backgroundImage = "url('/assets/Tree/leaf/NewLeftLeaf.png')";
        }
        // apply scale to preview
        previewBox.style.transform = `scale(${leafScale})`;
    }
    const vipPreviewBox = document.getElementById('previewVipLeafBox');
    if (vipPreviewBox) {
        if (assets.vipLeafImage) {
            const vipLeafPreviewPath = assets.vipLeafImage.startsWith('/')
                ? assets.vipLeafImage
                : `/assets/Tree/vip-leaf/${assets.vipLeafImage}`;
            vipPreviewBox.style.backgroundImage = `url('${vipLeafPreviewPath}')`;
        } else {
            // None chosen: the 2D tree's own VIP leaf pictures from /assets/Tree/vip-leaf (Gold Left/Right Leaf).
            vipPreviewBox.style.backgroundImage = "url('/assets/Tree/vip-leaf/GoldLeftLeaf.png')";
        }
        vipPreviewBox.style.transform = `scale(${vipLeafScale})`;
    }
    // Show/hide revert button based on previous leaf image - Done by Yu Kang
    const revertBtn = document.getElementById('revert-leaf-btn');
    if (revertBtn) {
        revertBtn.style.display = assets.previousLeafImage ? 'block' : 'none';
    }
    const revertVipBtn = document.getElementById('revert-vip-leaf-btn');
    if (revertVipBtn) {
        revertVipBtn.style.display = assets.previousVipLeafImage ? 'block' : 'none';
    }
    // The pickers hide Revert again if that previous picture has since been deleted (loadAvailableLeafImages).
    window.previousLeafImagePath = assets.previousLeafImage || '';
    window.previousVipLeafImagePath = assets.previousVipLeafImage || '';
    // Load available leaf images from server - Done by Yu Kang
    window.currentLeafImagePath = assets.leafImage || '';
    loadAvailableLeafImages(window.currentLeafImagePath);
    window.currentVipLeafImagePath = assets.vipLeafImage || '';
    loadAvailableVipLeafImages(window.currentVipLeafImagePath);
    setCheckedValue('archive-autoArchiveEnabled', archive.autoArchiveEnabled);
    setInputValue('archive-archiveAfterDays', archive.archiveAfterDays || 90);
    setInputValue('archive-keepRecentFeedbackCount', archive.keepRecentFeedbackCount || 0);
    // <Jun Kai start>
    takeParameterSnapshot(config);
    updateParameterPreview();
    // <Jun Kai end>
}

// <Jun Kai start> A saved tint time of 0 means the 24 h default (the 2D tree only uses it when it is above 0). The field
// shows it as 24 hours, and while it still does, 0 is saved back, so saving another setting does not change it.
let badgeTintSavedAsDefault = false;
function keepTintDefault(hours) {
    return badgeTintSavedAsDefault && hours === 24 ? 0 : hours;
}
// <Jun Kai end>

// <Jun Kai/> a number as it was typed: the server refuses an empty field or one that cannot be right, and this page never makes another number of it
const parameterNumber = (id) => { const typed = getInputValue(id); return typed === '' ? '' : Number(typed); };

function collectParameterForm() {
    const sharedLeafScale = collectSharedLeafScale();
    const feedbackBackground = getInputValue('param-feedbackBackground');

    return {
        feedbackMessages: {
            thankYouTitle: getInputValue('param-thankYouTitle'),
            thankYouSubtitle: getInputValue('param-thankYouSubtitle'),
            thankYouMessage: getInputValue('param-thankYouMessage'),
            thankYouFooter: getInputValue('param-thankYouFooter'),
            consentPrompt: getInputValue('param-consentPrompt'),
            detailsPrompt: getInputValue('param-detailsPrompt'),
            feedbackPrompt: getInputValue('param-feedbackPrompt'),
            pledgePrompt: getInputValue('param-pledgePrompt')
        },
        contentSettings: {
            vipTabletIp: getInputValue('param-vipTabletIp').trim(),
            guideCharacter: getInputValue('param-guideCharacter') === 'beary' ? 'beary' : 'student',
            pledgeCategoryColours: Object.fromEntries(Object.keys(DEFAULT_PLEDGE_CATEGORY_COLOURS).map(category =>
                [category, getInputValue('param-pledgeColour-' + category)]
            )),
            allowMultiplePledges: getInputValue('param-allowMultiplePledges') === 'true',
            temporaryRetentionDays: parameterNumber('param-temporaryRetentionDays'), // <Jun Kai/>
            pledgeExamples: [
                getInputValue('param-pledgeExample1'),
                getInputValue('param-pledgeExample2'),
                getInputValue('param-pledgeExample3')
            ].filter(Boolean)
        },
        campaignSettings: {
            enabled: getCheckedValue('campaign-enabled'),
            title: getInputValue('campaign-title') || 'RP Xperience Centre Campaign',
            cadence: getInputValue('campaign-cadence') || 'weekly',
            treeSubtitle: getInputValue('campaign-treeSubtitle'),
            pulseGoal: Number(getInputValue('campaign-pulseGoal')) || 100,
            badgeEmphasis: getInputValue('campaign-badgeEmphasis') || 'sustainable-living',
            focusKeywords: getInputValue('campaign-focusKeywords').split(',').map(keyword => keyword.trim()).filter(Boolean),
            pledgeExamples: [
                getInputValue('campaign-pledgeExample1'),
                getInputValue('campaign-pledgeExample2'),
                getInputValue('campaign-pledgeExample3')
            ].filter(Boolean)
        },
        emailContent: {
            thankYouSubject: getInputValue('param-thankYouSubject'),
            thankYouIntro: getInputValue('param-thankYouIntro'),
            thankYouClosing: getInputValue('param-thankYouClosing'),
            senderName: getInputValue('param-senderName'),
            footerNote: getInputValue('param-footerNote')
        },
        // Feature toggles controlled by admin configuration (DONE BY CAEDEN)
        featureFlags: {
            cameraCaptureEnabled: getCheckedValue('flag-cameraCaptureEnabled'),
            photoUploadEnabled: getCheckedValue('flag-photoUploadEnabled'),
            beautyFilterEnabled: getCheckedValue('flag-beautyFilterEnabled'),
            //pledge enabled get checked value removed (zihan)
            badgeEmailEnabled: getCheckedValue('flag-badgeEmailEnabled'),
            thankYouEmailEnabled: getCheckedValue('flag-thankYouEmailEnabled'),
            floatingLanguageSelectorEnabled: getCheckedValue('flag-floatingLanguageSelectorEnabled')
        },
        // Centralized validation rules controlled by admin configuration (DONE BY CAEDEN)
        validationRules: {
            nameRequired: getCheckedValue('rule-nameRequired'),
            nameMinLength: Number(getInputValue('rule-nameMinLength')) || 0,
            nameMaxLength: Number(getInputValue('rule-nameMaxLength')) || 80,
            emailRequired: getCheckedValue('rule-emailRequired'),
            dailySubmissionLimitPerEmail: Math.max(0, Number(getInputValue('rule-dailySubmissionLimitPerEmail')) || 0),
            requiredQuestionsEnabled: getCheckedValue('rule-requiredQuestionsEnabled'),
            // pledge required  get checked removed (zihan)
            pledgeMinLength: Number(getInputValue('rule-pledgeMinLength')) || 0,
            pledgeMaxLength: Number(getInputValue('rule-pledgeMaxLength')) || 500,
            pledgeTopicRequired: getCheckedValue('rule-pledgeTopicRequired'),
            photoRequired: getCheckedValue('rule-photoRequired'),
            maxPhotoFileSizeMb: Number(getInputValue('rule-maxPhotoFileSizeMb')) || 5,
            allowedPhotoFormats: getInputValue('rule-allowedPhotoFormats').split(',').map(format => format.trim().toLowerCase()).filter(Boolean)
        },
        treeParameters: {
            ovalWidth: Number(getInputValue('param-ovalWidth')) || 850,
            ovalHeight: Number(getInputValue('param-ovalHeight')) || 300,
            ovalTopOffset: getNumberValue('param-ovalTopOffset', -100),
            leafRefreshInterval: getNumberValue('param-leafRefreshInterval', 30000),
            leafOpacity: getNumberValue('param-leafOpacity', 0.9),
            leafAnimationDuration: getNumberValue('param-leafAnimationDuration', 500),
            // A new leaf's time at the bottom middle before it flies to the 2D tree (frontend/tree/tree.js).
            leafShowcaseSeconds: Math.min(30, Math.max(0, getNumberValue('param-leafShowcaseSeconds', 12))),
            leafFallThreshold: getNumberValue('param-leafFallThreshold', 15),
            leafFallDuration: getNumberValue('param-leafFallDuration', 4200),
            treeStage: Math.max(0, Math.min(4, Number(getInputValue('param-treeStage')) || 0)),
            treeDisplayMode: getInputValue('param-treeDisplayMode') === '3d' ? '3d' : '2d',
            treeStyle: ['natural', 'digital'].includes(getInputValue('param-treeStyle')) ? getInputValue('param-treeStyle') : 'painted',
            screenSize: typeof readScreenSizeFields === 'function' ? readScreenSizeFields('param') : undefined,
            leafDisplayScale: sharedLeafScale,
            vipLeafDisplayScale: clampNumber(getInputValue('param-vipLeafDisplayScale') || 1, 0.4, 2, 1), // VIP Leaf Adjustments
            showTitleBox: getCheckedValue('param-showTitleBox')
        },
        feedbackPageStyle: {
            backgroundCss: feedbackBackground,
            backgroundDescription: getInputValue('param-backgroundDescription').trim(),
            cardOpacity: clampNumber(getInputValue('param-feedbackCardOpacity'), 0.55, 1, 0.9),
            accentColor: normalizeHexColor(getInputValue('param-feedbackAccentColor'), '#4a7c59')
        },
        badgeLeafStyles: {
            leafScale: sharedLeafScale,
            tintDurationHours: keepTintDefault(Math.round(clampNumber( // <Jun Kai/> keepTintDefault
                (Number(getInputValue('param-tintDurationHours')) || 24) / (getInputValue('param-tintDurationUnit') === 'minutes' ? 60 : 1),
                0, 168, 24) * 1000) / 1000),
            colors: collectBadgeLeafStyleColors()
        },
        photoSettings: {
            ...parametersWithoutField.photo, // <Jun Kai/>
            beautyFilterEnabled: getRadioBoolean('beauty-filter'),
            beautyFilterStrength: getInputValue('param-beautyFilterStrength') || 'medium',
            boomerangFrameDelayMs: Math.max(40, Math.min(300, Number(getInputValue('param-boomerangFrameDelayMs')) || 90)), // changes made by nick
            boomerangQuality: ['compact', 'medium', 'high'].includes(getInputValue('param-boomerangQuality')) ? getInputValue('param-boomerangQuality') : 'medium' // Boomerang quality preset (DONE BY NICK)
        },
        overlaySettings: {
            ...parametersWithoutField.overlay, // <Jun Kai/>
            gifOverlaySpeed: Math.max(0.25, Math.min(4, Number(getInputValue('param-gifOverlaySpeed')) || 1)) // changes made by nick
        },
        visualAssets: {
            feedbackBackground: feedbackBackground,
            treeBackground: getInputValue('param-treeBackground'),
            defaultOverlayTheme: getInputValue('param-defaultOverlayTheme')
        },
        layoutSettings: getLandingLayoutValues(),
        archiveSettings: {
            autoArchiveEnabled: getCheckedValue('archive-autoArchiveEnabled'),
            archiveAfterDays: Number(getInputValue('archive-archiveAfterDays')) || 90,
            keepRecentFeedbackCount: parameterNumber('archive-keepRecentFeedbackCount') // <Jun Kai/>
        }
    };
}

async function loadParameters() {
    try {
        // <Jun Kai start>
        fillParameterIcons();
        bindParameterChanges();
        bindParameterPreview();
        // <Jun Kai end>
        setParameterStatus('Loading parameters...', 'info');
        loadParameterOverlayOptions();
        const response = await fetch('/api/admin/parameters', { credentials: 'include' });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || 'Failed to load parameters');
        populateParameterForm(data.parameters || {});
        for (const id of ['pa-problem', 'treeadj-problem']) uiFileProblem(id, data.problem); // <Jun Kai/> Tree Settings too: the same file
        setParameterStatus('Parameters loaded.', 'success');
    } catch (error) {
        console.error('Error loading parameters:', error);
        setParameterStatus(error.message || 'Failed to load parameters.', 'error');
    }
}

async function loadParameterOverlayOptions() {
    const list = document.getElementById('param-overlay-options');
    if (!list) return;

    try {
        const response = await fetch('/api/admin/overlays', { credentials: 'include' });
        const data = await response.json();
        const overlays = data.overlays || data.data || [];
        list.innerHTML = overlays.map(overlay => {
            const id = escapeHtmlSafe(overlay.theme_id || '');
            const label = escapeHtmlSafe(overlay.display_name || overlay.theme_id || '');
            return `<option value="${id}" label="${label}"></option>`;
        }).join('');
    } catch (error) {
        console.warn('Unable to load overlay choices:', error);
    }
}

async function uploadParameterBackground() {
    const fileInput = document.getElementById('param-backgroundUpload');
    const file = fileInput?.files?.[0];
    if (!file) {
        setParameterStatus('Choose a background image first.', 'error');
        return;
    }

    try {
        setParameterStatus('Uploading background...', 'info');
        const formData = new FormData();
        formData.append('background', file);
        formData.append('backgroundDescription', getInputValue('param-backgroundDescription').trim());

        const response = await fetch('/api/admin/parameters/background', {
            method: 'POST',
            credentials: 'include',
            body: formData
        });
        const data = await response.json();

        if (!response.ok || !data.success) {
            throw new Error(data.error || 'Failed to upload background');
        }

        setInputValue('param-feedbackBackground', data.backgroundCss);
        populateParameterForm(data.parameters || {});
        if (fileInput) fileInput.value = '';
        setParameterStatus(data.message || 'Background uploaded.', 'success');
    } catch (error) {
        console.error('Error uploading parameter background:', error);
        setParameterStatus(error.message || 'Failed to upload background.', 'error');
    }
}

function saveParameters() { return (parameterSaving ||= sendParameters().finally(() => { parameterSaving = null; })); } // <Jun Kai/> a double click saves once
async function sendParameters(tries = 0, all = false) { // <Jun Kai/>
    try {
        setParameterStatus('Saving parameters...', 'info');
        // <Jun Kai start>
        const back = await uiFileIsBack('pa-problem', '/api/admin/parameters', loadParameters);
        if (back) return setParameterStatus(back, 'error');
        const whole = all || !document.getElementById('pa-problem').hidden; // a damaged file is written new, with every setting
        const payload = whole ? collectParameterForm() : changedParameters(), sent = parameterValues();
        if (!whole && !Object.keys(payload.seen).length) {
            if (unsavedOpen === 'parameter-adjustment') unsavedDrop(); // <Jun Kai/> a space at the end, an emptied number: no change, so the field goes back
            await loadParameters();
            return setParameterStatus(tries ? 'The settings that were saved before stay.' : 'Nothing was saved, because there is no change on this page.', 'info');
        }
        // <Jun Kai end>
        const response = await fetch('/api/admin/parameters', {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify(payload)
        });
        const data = await response.json();
        if (data.changed && !(await takeSavedParameters(data.parameters))) return setParameterStatus('Nothing was saved. Your changes are still on this page.', 'info'); // <Jun Kai/>
        if ((data.changed || data.builtIn) && tries < 3) return await sendParameters(tries + 1, data.builtIn); // <Jun Kai/> builtIn: the file was damaged after this page was opened
        if (!response.ok || !data.success) throw new Error(data.error || 'Failed to save parameters');

        for (const id of ['pa-problem', 'treeadj-problem']) uiFileProblem(id, null); // <Jun Kai/> the file is new now
        if ((await takeSavedParameters(data.parameters || {}, sent))?.some(Boolean)) return await sendParameters(tries + 1); // <Jun Kai/> what was typed since the click stays
        setParameterStatus('Parameters and start screen layout saved successfully.', 'success');
    } catch (error) {
        console.error('Error saving parameters:', error);
        setParameterStatus(error.message || 'Failed to save parameters.', 'error');
    }
}

/*async function resetParametersToDefaults() {
    if (!confirm('Reset all parameter adjustments to their default values?')) return;
    try {
        setParameterStatus('Resetting parameters...', 'info');
        const response = await fetch('/api/admin/parameters/reset', { method: 'POST', credentials: 'include' });
        const data = await response.json();
        if (!response.ok || !data.success) throw new Error(data.error || 'Failed to reset parameters');
        populateParameterForm(withLandingLayoutDefaults(data.parameters || {}));
        setParameterStatus(data.message || 'Parameters reset to defaults.', 'success');
    } catch (error) {
        console.error('Error resetting parameters:', error);
        setParameterStatus(error.message || 'Failed to reset parameters.', 'error');
    }
}*/

// <Jun Kai start>
// "Run archive update now" (Auto move to Archived Feedback): the window says what moves, and only that moves after a yes. When the records or the saved
// settings changed in between, nothing moves and the window comes again with the new number
let archiveUpdateOpen = false; // a second click while it counts opens no second window
async function runConfiguredArchiveNow() {
    if (archiveUpdateOpen) return;
    archiveUpdateOpen = true;
    try {
        for (let again = false; ; again = true) {
            setParameterStatus('Counting the records...', 'info');
            const counted = await archiveUpdateAnswer('The records could not be counted, because no answer came. Nothing was moved.');
            if (!counted.moving) {
                setParameterStatus('Nothing to move.', 'info');
                return await uiAlert({ title: 'No record moves now', content: archiveUpdateText(counted, again) });
            }
            setParameterStatus('Nothing moves before you say yes.', 'info');
            if (!(await uiConfirm({ title: 'Run the archive update now?', content: archiveUpdateText(counted, again), confirmText: `Move ${vaPlural(counted.moving, 'record')}`, danger: true, wait: 500 }))) {
                return setParameterStatus('No record was moved.', 'info');
            }
            setParameterStatus(`Moving ${vaPlural(counted.moving, 'record')}...`, 'info');
            const { moving, from, to, archiveAfterDays, keepRecentFeedbackCount } = counted;
            const done = await archiveUpdateAnswer('It is not known whether the records moved, because no answer came. Look at Archived Feedback before you run it again.',
                { shown: { moving, from, to, archiveAfterDays, keepRecentFeedbackCount } });
            if (!done.changed) return setParameterStatus(`${vaPlural(done.archivedNow, 'record')} moved to Archived Feedback. ${vaPlural(done.staying, 'record')} ${done.staying === 1 ? 'stays' : 'stay'} in Feedback.`, 'success');
        }
    } catch (error) {
        console.error('Archive update:', error);
        setParameterStatus(error.message, 'error');
    } finally { archiveUpdateOpen = false; }
}

// the answer of the server, also the one that says that something changed. silent: what is said when none came
async function archiveUpdateAnswer(silent, body = null) {
    const options = body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {};
    const data = await fetch('/api/admin/archive/update-status', { credentials: 'include', ...options }).then((response) => response.json()).catch(() => { throw new Error(silent); });
    if (!data.success && !data.changed) throw new Error(data.error || silent);
    return data;
}

// The inside of the window, in the look of the window of Visitor Data Archive
function archiveUpdateText(counted, again) {
    const { moving, staying, younger, archiveAfterDays, keepRecentFeedbackCount: keep } = counted;
    const age = document.querySelector(`#archive-archiveAfterDays option[value="${Number(archiveAfterDays)}"]`)?.textContent || vaPlural(archiveAfterDays, 'day');
    const day = (time) => vaDayText(vaSgt(time)?.iso), days = [...new Set([day(counted.from), day(counted.to)])];
    const content = document.createElement('div');
    content.className = 'va-dialog-body';
    const add = (parent, tag, name, text) => { const part = document.createElement(tag); part.className = name; part.textContent = text; parent.append(part); return part; };
    const warn = (text) => { add(content, 'p', 'ui-note ui-note-warn', text).style.margin = '0 0 16px'; };
    if (again) warn('No record was moved, because the records or the saved settings changed since the last window. This is the new number.');
    if (changedParameters().archiveSettings) warn('Your changes of the archive settings are not saved, so they do not count here. The saved settings are used.');
    const box = add(content, 'div', 'va-preview', '');
    add(box, 'div', 'va-preview-lead', moving ? `${vaNum(moving)} of ${vaPlural(moving + staying, 'record')} ${moving === 1 ? 'moves' : 'move'} from Feedback to Archived Feedback`
        : staying > 1 ? `All ${vaNum(staying)} records stay in Feedback` : staying ? 'The only record stays in Feedback' : 'There is no record in Feedback');
    const rows = add(box, 'dl', 'va-summary', ''), row = (name, text) => { const line = add(rows, 'div', 'va-summary-row', ''); add(line, 'dt', '', name); add(line, 'dd', '', text); };
    if (moving) row('Submitted', days.length === 1 ? `On ${days[0]}` : `From ${days[0]} to ${days[1]}`);
    row('Rule', keep ? `The newest ${keep === 1 ? 'one stays, however old it is' : `${vaNum(keep)} stay, however old they are`}, and all others move${younger ? `, also the ${vaNum(younger)} younger than ${age}` : ''}.` : `Older than ${age}`);
    if (moving) {
        row('What changes', 'These records leave Feedback Reports, the Pledgeboard, Pulse, the School impact report and, on the Dashboard, Feedback breakdown, the Journey Passport numbers and the alerts. Feedback today, This month, Feedback trends, the leaves on the tree and the total of all pledges stay.');
        row('Way back', 'None: no page can move a record back. The records are not deleted, and Archived Feedback still shows them.');
    }
    row('Auto move', counted.automatic ? 'On: the same happens by itself once a day.' : 'Off: records only move when somebody presses this button.');
    return content;
}
// <Jun Kai end>

function updateBeautyFilterOption() {}

