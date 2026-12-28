// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Settings that were typed and not saved: one way for every admin page. Leaving the page and signing out ask in a window of the kit, a refresh and a closed tab ask with the question of the browser (docs/features/admin.md)
// Values are compared, events are not counted. unsavedBase holds what the page itself wrote into its fields last: when it was opened, after each load, after a save that worked. A field that holds something else was changed by a person
let unsavedOpen = ''; // only the open page can have changes
let unsavedBase = new Map();
let unsavedSeen = new Map(); // what the fields held after the last click or key press of a person; a new one for each visit
let unsavedDropped = false, unsavedPicked = false; // the person gave the changes up. Tree Settings: a picture was picked or a section was reset, which no field shows
// load fills the fields. names: what is not saved, if the labels do not say it. drop gives up what the page would keep itself
const UNSAVED_PAGES = {
    'timer-countdown': { fields: '#timer-countdown-seconds', load: 'loadTimerCountdownSetting' },
    'form-management': { fields: '#fm-bg, #fm-title, #fm-subtitle', load: 'loadFormUISettings' },
    'Feedback-page-QR': { fields: '#qr-code-toggle', load: 'loadLandingPageQR' },
    'feedback-report': { fields: '#ai-cache-storage-mode', load: 'loadCacheStorageMode' },
    'digital-tree': { fields: '#vip-name-input', names: (typed) => typed.filter((field) => field.value.trim() && !vipData.some(({ name }) => vipSameName(name, field.value))).map(unsavedLabel) }, // no name, or one that is on the list: nothing to save
    'email-management': { fields: '#email-provider, #sender-email, #email-fields :is(input, select)', load: 'loadEmailConfig' },
    'badge-email-templates': { load: 'loadBadgeEmailTemplates', names: () => badgeTemplatesChanged(), drop: () => { badgeTemplateState.templates = { ...badgeTemplateState.loaded }; renderBadgeTemplateForm(badgeTemplateState.selectedKey); } },
    'parameter-adjustment': { fields: '#parameter-adjustment-page [data-pa-group] :is(input, select, textarea)', load: 'loadParameters' },
    'tree-adjustment': { fields: '#tree-adjustment-page :is(input, select, textarea):not(#wall-selection)', load: 'loadTreeTitleSettings loadTreeStageSelection', names: (typed) => unsavedTree(typed) },
    'theme-settings': { fields: '#new-theme-name, #rename-theme-input', names: (typed) => [themeUnsaved && 'your colour changes', ...typed.map(unsavedLabel)] },
    health: { fields: '#health-tablets .health-rename input', names: (typed) => [typed.length && 'the tablet name'], drop: () => stopHealthRename() },
    overlay: { names: () => [[...document.querySelectorAll('#ov-add-form input')].some((field) => field.value) && 'the new overlay'], drop: () => closeAddOverlayModal(true) },
    questions: { names: () => [questionEditIsDirty() && 'the question you are editing', (questionAddIsDirty() || [...document.querySelectorAll('#add-question-form :is(input, select)')].some((field) => unsavedValue(field) !== unsavedDrawn(field))) && 'the new question'], drop: () => { closeEditQuestionModal(); closeAddQuestionModal(); } },
    'visitor-archive': { names: () => [vaIsDirty() && 'the archive settings'], drop: () => vaDiscardSettings() },
    asset: { names: () => [unsavedAsset() && 'the asset settings'], drop: () => resetAssetSettingsForm() },
    maintenance: { names: () => [document.getElementById('incidents-drawer').open && incidentsDrawerDirty && 'the incident settings'] },
    hardware: { names: () => [document.getElementById('hardware-drawer').open && (hardwareSamplingDirty() || hardwareAlertsDiffer(hardwareShown.alerts)) && 'the hardware settings'] }
};
const unsavedFields = () => { const { fields } = UNSAVED_PAGES[unsavedOpen] || {}; return fields ? [...document.querySelectorAll(fields)].filter((field) => field.type !== 'file') : []; };
const unsavedTick = (field) => field.type === 'checkbox' || field.type === 'radio';
// a number field that says 03 holds 3
const unsavedValue = (field) => (unsavedTick(field) ? field.checked : (field.type === 'number' || field.inputMode === 'numeric') && field.value !== '' ? String(Number(field.value)) : field.value);
const unsavedValues = () => new Map(unsavedFields().map((field) => [parameterControlKey(field), unsavedValue(field)]));
// without a base (the fields of the other mail account are drawn later): what the field was drawn with
const unsavedDrawn = (field) => (unsavedTick(field) ? field.defaultChecked : field.options ? ([...field.options].find((option) => option.defaultSelected) || field.options[0])?.value : field.defaultValue);
const unsavedWas = (field) => { const key = parameterControlKey(field); return unsavedBase.has(key) ? unsavedBase.get(key) : unsavedDrawn(field); };
const unsavedTyped = () => (unsavedDropped ? [] : unsavedFields().filter((field) => unsavedValue(field) !== unsavedWas(field)));
function unsavedLabel(field) {
    const step = field.closest('[data-pa-group]'), label = field.labels?.[0];
    return step ? `${step.dataset.paName} step` : ((label?.querySelector('strong') || label)?.textContent || 'a setting').replace(/\s+/g, ' ').trim();
}
const unsavedTake = (field) => { const key = parameterControlKey(field); unsavedBase.set(key, unsavedValue(field)); unsavedSeen.delete(key); }; // what it holds is saved
function unsavedPut(key, value, quiet) { // by its key and not by the field, because the mail account draws its fields new
    const field = unsavedFields().find((one) => parameterControlKey(one) === key);
    if (!field || unsavedValue(field) === value || (!quiet && field.options && ![...field.options].some((option) => option.value === value))) return; // or a choice that is gone
    field[unsavedTick(field) ? 'checked' : 'value'] = value;
    if (quiet) return;
    if (field === document.activeElement && Number.isInteger(field.selectionStart)) field.setSelectionRange(unsavedCaret, unsavedCaret);
    field.dispatchEvent(new Event(unsavedTick(field) || field.options ? 'change' : 'input', { bubbles: true })); // the previews follow
}
const UNSAVED_SECOND = ['tree3d-maxVisibleLeaves', 'tree3d-leafShowcaseSeconds', 'param-leafFallThreshold', 'param-leafShowcaseSeconds']; // a second step of the save sends these, so its first answer does not count for them
const unsavedPair = (field) => parameterControlKey(field).replace(/(Time|Hours|Unit)$/, ''); // a number and its unit are one setting: 60 minutes come back as 1 hour
// A function that writes loaded settings into the fields at once. What was typed in the meantime is set aside, so the page writes over its own values only, and is put back afterwards letter by letter, with its place: 0.0 and a lone minus are the start of a number
// sent: what a save read from the form. Its answer then shows what the server kept, 10000 for 20007. A number and a choice are emptied first: when they stay empty, the answer does not hold them. What differs from sent was typed since the click
function unsavedFill(inner, args, sent) {
    if (!['parameter-adjustment', 'tree-adjustment'].includes(unsavedOpen)) return inner(...args);
    const older = unsavedBase, at = document.activeElement, place = [at?.selectionStart, at?.selectionEnd], fields = unsavedDropped ? [] : unsavedFields();
    const differs = (from) => new Set(fields.filter((field) => unsavedValue(field) !== from(field)).map(unsavedPair)), changed = differs(unsavedWas), later = sent ? differs((field) => sent.get(parameterControlKey(field))) : changed;
    const typed = fields.filter((field) => changed.has(unsavedPair(field)) || later.has(unsavedPair(field))).map((field) => { const mine = later.has(unsavedPair(field)), was = unsavedWas(field); return { key: parameterControlKey(field), value: unsavedTick(field) ? field.checked : field.value, was, mine, empty: field.validity?.badInput || (!mine && (field.type === 'number' || field.options)) ? '' : was }; });
    typed.forEach(({ key, empty }) => unsavedPut(key, empty, true));
    try { return inner(...args); } finally {
        unsavedBase = unsavedValues(); unsavedSeen.clear();
        for (const { key, value, was, mine, empty } of typed) { const left = unsavedBase.get(key) === empty; if (left) unsavedBase.set(key, was); if (left || mine) unsavedPut(key, value); }
        if (Number.isInteger(place[0])) at.setSelectionRange(...place);
        if (sent) UNSAVED_SECOND.forEach((key) => unsavedBase.set(key, older.get(key)));
        if (sent && treeAdjSaving) unsavedAgain();
    }
}
// A function that asks the server and fills the fields in one go: nobody can type between the answer and the filled fields. So a field that lost what a person typed was written over, and gets it back. After a load that failed it still holds it
async function unsavedAfter(inner, args) {
    await inner(...args);
    const typed = [...unsavedSeen].filter(([key, value]) => unsavedBase.get(key) !== value), kept = new Map(typed);
    unsavedValues().forEach((value, key) => { if (kept.get(key) !== value) unsavedBase.set(key, value); });
    unsavedDropped = false; unsavedSeen.clear();
    typed.forEach(([key, value]) => { unsavedSeen.set(key, value); unsavedPut(key, value); });
}
// Where a save reads the fields. Its answer is called once the server said yes: until then, and after a no, they count as not saved, and what was typed after the click stays a change. A save that ends after its page was left changes nothing here
function unsavedSent() {
    const sent = unsavedValues(), visit = unsavedSeen;
    return () => { if (visit === unsavedSeen) unsavedBase = new Map([...unsavedBase, ...sent]); };
}
// what is not saved on the open page, in words
function unsavedNames() {
    const page = UNSAVED_PAGES[unsavedOpen];
    if (!page || unsavedDropped) return [];
    try {
        const typed = unsavedTyped();
        return [...new Set((page.names ? page.names(typed) : typed.map(unsavedLabel)).filter(Boolean))];
    } catch (error) { // the way out of a page must not depend on it
        console.warn('The changes of this page could not be compared.', error);
        return [];
    }
}
function unsavedDrop() {
    unsavedTyped().forEach((field) => unsavedPut(parameterControlKey(field), unsavedWas(field)));
    if (!unsavedDropped) UNSAVED_PAGES[unsavedOpen]?.drop?.();
    [unsavedDropped, unsavedPicked, unsavedSeen] = [true, false, new Map()]; unsavedHeld.clear();
}
// showPage has opened a page: what its fields hold now is no change, also when the browser put it back after a refresh
function unsavedOpened(page) {
    [unsavedOpen, unsavedDropped, unsavedPicked, unsavedSeen, unsavedGiven] = [page, false, false, new Map(), null];
    unsavedBase = unsavedValues(); window.closeIncidentSettings?.(); // the link to AI Settings in that drawer
}
// the mouse or the keyboard, the last field with the keyboard, the place in it, and where the page stood when the narrow menu above it was opened
let unsavedPointer = false, unsavedField = null, unsavedCaret = 0, unsavedTop = null;
async function unsavedAsk(names, what = 'Leave') {
    const field = (unsavedPointer || document.activeElement === document.body) && unsavedField, top = unsavedTop ?? window.scrollY; // body: the page search has closed
    const list = names.length > 6 ? [...names.slice(0, 5), `${names.length - 5} more`] : names;
    if (await uiConfirm({ title: `${what} without saving?`, message: `Not saved yet: ${list.join(', ')}. Press Stay to go back and save.`, confirmText: `${what} without saving`, cancelText: 'Stay', danger: true })) return true;
    window.scrollTo(0, top); unsavedTop = null;
    if (field && field.isConnected) field.focus({ preventScroll: true }); // the click on the menu had taken the keyboard along
    else if (document.activeElement === document.body) navMenuButton()?.focus({ preventScroll: true }); // the link went away with the narrow menu
    return false;
}
// true: the caller stops here, and leave() runs after "Leave without saving". The page that is open already just stays
function unsavedHold(leave, page, stay) {
    const names = unsavedNames();
    if (!names.length) return false;
    if (page !== unsavedOpen) unsavedAsk(names).then((yes) => { if (yes) { unsavedDrop(); window.scrollTo(0, 0); leave(); if (page && !unsavedPointer) navToPage(); } else if (stay) stay(); });
    return true;
}
// Back, Forward and a typed address: the browser is at the other step already. Leaving opens what the address names, Stay goes back to the step of the open page. Not before the answer: the frames of a preview are still on their way back until then, and a step that is made meanwhile gets lost
const unsavedPlace = () => window.navigation?.currentEntry?.index;
let unsavedStep = unsavedPlace();
window.addEventListener('hashchange', () => { unsavedStep = unsavedPlace(); });
function unsavedHoldAddress(event) {
    const { hash } = location, { oldURL, newURL } = event;
    const held = unsavedHold(() => {
        if (location.hash === hash) window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL }));
        else location.hash = hash || '#dashboard';
    }, '', () => {
        const by = unsavedStep - unsavedPlace();
        if (by && location.hash === hash) history.go(by);
        else rememberAdminPage(unsavedOpen);
    });
    if (held) event.stopImmediatePropagation(); // maintenanceIncidents.js waits too
    return held;
}
// These go back to the saved settings: it asks as Discard on Tree Settings does
async function unsavedReload(load) {
    const names = unsavedNames();
    if (names.length && !(await uiConfirm({ title: 'Discard your changes?', message: `These go back to the saved settings: ${names.join(', ')}.`, confirmText: 'Discard', danger: true }))) return;
    unsavedDrop(); load();
}
// The button that loads the page again (Reset, Refresh, Reload) and the two that sign out. The end of a session and a sign out that the server asks for call handleLogout themselves, so they never wait
document.addEventListener('click', (event) => {
    const action = event.target.closest('button[onclick]')?.getAttribute('onclick').replace('()', ''), out = action === 'handleLogout';
    if (!out && (!action || action !== UNSAVED_PAGES[unsavedOpen]?.load)) return;
    const names = [...unsavedNames(), ...(out && unsavedInWindow() ? ['the open window'] : [])];
    if (!names.length) return;
    event.stopImmediatePropagation(); // its onclick runs below, after the question
    if (out) unsavedAsk(names, 'Sign out').then((yes) => { if (yes) handleLogout(); });
    else unsavedReload(window[action]);
}, true);
// a sign out empties the session storage first, so it never stops here
window.addEventListener('beforeunload', (event) => { if (sessionStorage.getItem('loggedUser') && (unsavedNames().length || unsavedInWindow())) { event.preventDefault(); event.returnValue = ''; } });
for (const type of ['pointerdown', 'keydown']) document.addEventListener(type, ({ target }) => { unsavedPointer = type === 'pointerdown'; if (target.closest?.('#nav-menu-btn')) unsavedTop = window.scrollY; else if (!target.closest?.('#admin-sidebar')) unsavedTop = null; }, true);
for (const type of ['input', 'change', 'click']) window.addEventListener(type, ({ target }) => { // a click too: the quick picks and the colour samples fill a field without a word
    for (const field of unsavedFields()) unsavedSeen.set(parameterControlKey(field), unsavedValue(field));
    if (target === document.activeElement) unsavedCaret = target.selectionStart ?? 0;
    if (type !== 'click' && target.closest('.page.active')) unsavedDropped = false;
});
// Chrome counts a number up and down when the wheel turns over the field that has the keyboard. That is no change a person wants to make, so the field is read only for that moment, or until the next key, and the page scrolls
document.addEventListener('wheel', ({ target }) => { if (UNSAVED_PAGES[unsavedOpen] && target.type === 'number' && target === document.activeElement && !target.readOnly) { const end = () => { target.readOnly = false; document.removeEventListener('keydown', end, true); }; target.readOnly = true; setTimeout(end); document.addEventListener('keydown', end, true); } }, { capture: true, passive: true });
// Windows with a form: the menu is out of reach while one is open, so only a refresh, a closed tab and "Sign out now" can lose its text. The first visit of a field, or of its radio buttons, notes what the window had put into it
const unsavedHeld = new Map();
document.addEventListener('focusin', ({ target }) => {
    const box = adminWindow(), field = target.matches('input, select, textarea');
    if (!box) unsavedHeld.clear();
    if (field && !box && target.closest('.page.active')) unsavedField = target;
    if (field && target.closest('#schedule-modal, .users-dialog, .asset-dialog')) for (const one of target.type === 'radio' ? document.getElementsByName(target.name) : [target]) if (!unsavedHeld.has(one)) unsavedHeld.set(one, unsavedValue(one));
});
const unsavedInWindow = () => [...unsavedHeld].some(([field, was]) => field.getClientRects().length && unsavedValue(field) !== was);
// The asset settings are Ryan's: his mark stays after a value was changed back, so the values are compared
function unsavedAsset() {
    const { threshold, timeout, alertEnabled } = getAssetSettingsElements(), saved = assetSettingsSaved;
    return Boolean(saved) && (Number(threshold.value) !== Number(saved.threshold) || Number(timeout.value) !== Number(saved.timeoutSeconds) || alertEnabled.checked !== (saved.alertEnabled === true));
}
// Tree Settings names its sections as its Save bar does. That bar compares with the server, so it also shows a section that somebody else saved in the meantime: this page asks only when something was changed here
const UNSAVED_BOXES = { 'tree3d-viewName': 'the name of a view', 'wall-source': 'a file address' }; // no section counts these two
function unsavedTree(typed) {
    const { folds } = treeAdjPending(), mine = !treeAdjSaved ? typed.map(unsavedLabel) : typed.length || unsavedPicked ? treeAdjNamed(folds, treeAdjChangeMap(folds)).map(treeAdjFoldName) : [];
    return [...mine, ...typed.map(({ id }) => UNSAVED_BOXES[id]), unsavedWall && unsavedWallNow() !== unsavedWall && 'Wall layout'];
}
document.addEventListener('click', ({ target }) => { if (target.closest('#param-treeBackgroundList, #param-existingLeafList, #param-existingVipLeafList, .treeadj-reset-link')) unsavedPicked = true; }, true);
// Ryan's wall layout: his mark is an event too, so the places of the boxes are compared. A new video link always counts
let unsavedWall = '', unsavedWallLinks = 0;
const unsavedWallNow = () => JSON.stringify([unsavedWallLinks, document.getElementById('wall-engine-id').value.trim(), [...document.getElementById('wall-preview').children].map(({ dataset, style }) => [dataset.kind, style.left, style.top, style.width, style.height])]);
document.addEventListener('DOMContentLoaded', () => {
    loadTreeTitleSettings(); // its own listener is taken off below, so that this load is watched too
    const library = document.getElementById('wall-library'), save = document.getElementById('save-tree-position');
    document.getElementById('wall-preview').addEventListener('wall-item-change', () => { unsavedWallLinks++; });
    // the library opens once the layout is loaded, and again after each save. Save stays grey only when that save worked
    new MutationObserver(() => { if (!library.disabled && (save.disabled || !unsavedWall)) unsavedWall = unsavedWallNow(); }).observe(library, { attributes: true, attributeFilter: ['disabled'] });
});
// ---------- loads and saves of other files, watched from outside ----------
function unsavedAround(name, around) {
    const inner = window[name];
    if (typeof inner === 'function') window[name] = (...args) => around(inner, args);
}
for (const name of ['populateParameterForm', 'showTree3dMusicTracks']) unsavedAround(name, (inner, args) => unsavedFill(inner, args));
// these show the answer of a save as well as a load. While a load is on its way nobody can tell which one it is, so then what was typed stays
let unsavedGiven = null, unsavedLoads = 0, unsavedAgain, unsavedVisit;
for (const name of ['fillTree3dForm', 'showTree3dStage', 'showTree3dMaxLeaves', 'showTree3dShowcase']) unsavedAround(name, (inner, args) => unsavedFill(inner, args, unsavedLoads ? null : unsavedGiven));
for (const name of ['loadTree3dSettings', 'loadTree3dStage']) unsavedAround(name, async (inner, args) => { unsavedLoads++; try { await inner(...args); } finally { unsavedLoads--; } });
for (const name of ['saveTree3dStage', 'saveTree3dVisualization', 'saveTree3dSettings']) unsavedAround(name, async (inner, args) => { unsavedGiven = unsavedValues(); try { await inner(...args); } finally { unsavedGiven = null; if (!treeAdjSaving) treeAdjReadSaved(); } }); // a reset saves at once
unsavedAround('refreshTreeData', (inner) => (unsavedPicked && unsavedNames().length ? unsavedReload(inner) : inner())); // it keeps what was typed, but it draws the pictures new
document.removeEventListener('DOMContentLoaded', window.loadTreeTitleSettings);
for (const { load = '' } of Object.values(UNSAVED_PAGES)) for (const name of load.split(' ')) unsavedAround(name, unsavedAfter);
// The lists of leaf pictures are drawn again after each save and upload: what was picked and not saved is picked again
for (const [name, list, key] of [['loadAvailableLeafImages', 'param-existingLeafList', 'leafImage'], ['loadAvailableVipLeafImages', 'param-existingVipLeafList', 'vipLeafImage']]) unsavedAround(name, async (inner, args) => {
    const was = treeAdjSaved?.visualAssets?.[key] || '', picked = unsavedPicked && args[0] === was && treeAdjChosenTile(list)?.dataset.leafPath, visit = unsavedSeen;
    await inner(...args);
    if (picked && visit === unsavedSeen) [...document.querySelectorAll(`#${list} [data-leaf-path]`)].find((tile) => tile.dataset.leafPath === picked)?.click();
});
// Between its parts a save of Tree Settings puts back what the form held at the click: only what was typed, also since then. The other fields show what the server made of it
unsavedAround('treeAdjSnapshot', (inner) => { const typed = () => inner().filter(([field]) => unsavedValue(field) !== unsavedWas(field)), kept = typed(); unsavedAgain = () => kept.splice(0, kept.length, ...typed()); return kept; });
for (const type of ['input', 'click']) window.addEventListener(type, ({ isTrusted }) => { if (isTrusted && treeAdjSaving) { unsavedAgain(); if (type === 'input') unsavedPicked = true; } }); // a value that is set back meanwhile differs in no field
// These saves fill their form again when they end, so its fields are locked until then
for (const [name, box] of [['vaSaveSettings', '#va-settings-fields'], ['saveIncidentSettings', '#incidents-drawer'], ['hardwareSaveAll', '#hardware-drawer'], ['saveHealthRename', '.health-rename']]) unsavedAround(name, async (inner, args) => {
    const at = document.activeElement, running = inner(...args), fields = document.querySelectorAll(`${box} :is(input, select, textarea):enabled`);
    fields.forEach((field) => { field.disabled = true; });
    try { await running; } finally {
        fields.forEach((field) => { field.disabled = false; });
        (document.querySelector(`${box} [aria-invalid="true"]`) || (document.activeElement === document.body ? at : document.activeElement)).focus();
    }
});
unsavedAround('collectTree3dSettings', (inner) => { const all = inner(); for (const [key, parts] of [['leafNewHours', 1000], ['leafShowcaseSeconds', 1]]) if (all[key]) all[key] = Math.round(all[key] * parts) / parts; return all; }); // as the server rounds them, or the Save bar names them for ever
unsavedAround('treeAdjReadSaved', async (inner, args) => { // Tree Settings heard what the server has now: a section that equals it is saved
    await inner(...args);
    for (const key of ['leafFallThreshold', 'leafShowcaseSeconds']) if (Number(getInputValue(`param-${key}`)) === treeAdjSaved?.treeParameters?.[key]) for (const held of [parameterForm, parameterLoaded]) if (held.treeParameters) held.treeParameters[key] = treeAdjSaved.treeParameters[key]; // the 3D save made 500 of 600, or the next save says that somebody else did
    if (unsavedOpen !== 'tree-adjustment' || !treeAdjSaved || Date.now() - treeAdjOpenedAt < TREEADJ_SETTLE_MS) return;
    const { folds } = treeAdjPending();
    if (!folds.length) unsavedPicked = false;
    for (const field of unsavedFields()) if (!UNSAVED_BOXES[field.id] && !folds.includes(field.closest('[data-treeadj-fold]')?.dataset.treeadjFold)) unsavedTake(field);
});
unsavedAround('useTree3dMusicNow', (inner, args) => { if (args[1]?.length < tree3dMusicTracks.length) return unsavedFill(inner, args); inner(...args); if (unsavedOpen === 'tree-adjustment') unsavedTake(document.getElementById('tree3d-musicStyle')); }); // a music file that is uploaded, picked with Use or deleted is saved at once. After a delete another choice stays
unsavedAround('putTree3dSettings', async (inner, [changes]) => { const saved = await inner(changes); if (changes.soundEnabled) { unsavedBase.set('tree3d-soundEnabled', true); unsavedSeen.delete('tree3d-soundEnabled'); } return saved; }); // and so is "Turn on sound", but only when the server took it
// Kiosk Settings puts back by itself what was typed after the click on Save. "Go back" in its question leaves all as before
unsavedAround('sendParameters', (inner, args) => { unsavedVisit = unsavedSeen; return inner(...args); });
unsavedAround('takeSavedParameters', async (inner, [now, sent]) => {
    const older = unsavedBase; unsavedBase = new Map(older);
    for (const field of unsavedFields()) if (field.closest('[data-pa-group], [data-treeadj-fold="canopy"]')) unsavedBase.set(parameterControlKey(field), unsavedValue(field));
    const yours = await inner(now, unsavedVisit === unsavedSeen ? sent : undefined); // the page was left since the click: then it goes by what it loaded last
    if (!yours) unsavedBase = older;
    return yours;
});
// The settings file is good again: the page shows it and says "make your change again" (uiKit.js)
unsavedAround('uiFileIsBack', (inner, [id, url, load], visit = unsavedSeen) => inner(id, url, () => { if (visit === unsavedSeen) unsavedDrop(); return load(); }));
// <Jun Kai end>
