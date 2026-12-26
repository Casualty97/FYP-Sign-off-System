// <Jun Kai start> Tree Settings, Tree Adjustment B (admin redesign) on Wei Jie's page. His sections stay as they are and
// become folds on the left: a closed fold shows its current value, and says when it has changes that are not saved yet.
// On the right a preview shows the 2D or 3D tree with the fields as they are now, saved or not: the tree page in the
// frame reads them from treeAdjDraft (frontend/tree/preview-draft.js). Nothing here changes his functions. It reads his
// fields, calls his collectors (collectTree3dSettings, collectTree3dVisual, collectTreeTitleSettings and the shared
// collectParameterForm) and wraps his two delete functions so their question shows in the kit window.

const TREEADJ_FRAME_WIDTH = 1600; // the preview draws the tree screen this big, then scales it down to the card
const TREEADJ_FRAME_HEIGHT = 900;
const TREEADJ_TICK_MS = 800;
const TREEADJ_SAVED_CHECK_MS = 15000;
// the server's preview addresses show either tree, also the one not chosen for the wall yet (backend/server.js)
const TREEADJ_FRAME_SRC = { '2d': '/tree-preview/2d?draft=1', '3d': '/tree-preview/3d?viewEditor=1&draft=1' };
const TREEADJ_OPEN_TREE = { '2d': '/tree', '3d': '/3dtree' };
const TREEADJ_STYLE_NAMES = { painted: 'Painted', natural: 'Natural', digital: 'Digital' };

let treeAdjSaved = null;     // /api/parameters as the server last answered it
let treeAdjLeafCount = null; // this year's leaves, for the stage in Auto
let treeAdjTimer = null;
let treeAdjSavedTimer = null;
let treeAdjLastDraft = '';
let treeAdjOpened = false;
let treeAdjFoldsReady = false;
let treeAdjOpenedAt = 0;
let treeAdjLoaded = {};          // what his form showed after loading, for settings the server has no value for
const TREEADJ_SETTLE_MS = 3000;  // his loaders fill the fields within this time after the page opens

const treeAdjEl = (id) => document.getElementById(id);
const treeAdjChecked = (id) => Boolean(treeAdjEl(id)?.checked);
const treeAdjValue = (id) => treeAdjEl(id)?.value;
function treeAdjNumber(id) {
    const field = treeAdjEl(id);
    if (!field || field.value === '') return undefined;
    const number = Number(field.value);
    return Number.isFinite(number) ? number : undefined;
}
// <Jun Kai start> Tree Settings with tabs: the tree the admin edits is its own choice. The wall's tree (his
// param-treeDisplayMode, which both his 2D saves send) only changes through "Show ... on the wall", with a question.
let treeAdjEditing = null; // '2d' or '3d'; the wall's tree when the page first opens
const treeAdjWallMode = () => (treeAdjValue('param-treeDisplayMode') === '3d' ? '3d' : '2d');
const treeAdjMode = () => treeAdjEditing || treeAdjWallMode();
// <Jun Kai end>
const treeAdjChosenText = (id) => {
    const select = treeAdjEl(id);
    return select && select.selectedIndex >= 0 ? select.options[select.selectedIndex].text.trim() : '';
};

// The screen size the way the server keeps it (backend/features/parameters/screenSize.js): a preset with its own size
function treeAdjScreenSize(prefix) {
    if (typeof readScreenSizeFields !== 'function') return undefined;
    const chosen = readScreenSizeFields(prefix);
    if (!chosen) return undefined;
    if (chosen.preset === 'auto') return { preset: 'auto', width: null, height: null };
    if (chosen.preset === 'custom') {
        return chosen.width > 0 && chosen.height > 0 ? { preset: 'custom', width: Math.round(chosen.width * 1000) / 1000, height: Math.round(chosen.height * 1000) / 1000 } : undefined;
    }
    const preset = (typeof SCREEN_SIZE_PRESETS !== 'undefined' ? SCREEN_SIZE_PRESETS : []).find(([key]) => key === chosen.preset);
    return preset ? { preset: chosen.preset, width: preset[2], height: preset[3] } : undefined;
}

// The growth stage fields of the 2D Tree Display or of the 3D Tree Growth Stage (both are the tree's one stage)
function treeAdjStage(kind) {
    const auto = kind === '3d'
        ? document.querySelector('input[name="tree3dStageMode"]:checked')?.value !== 'manual'
        : document.querySelector('input[name="stageMode"]:checked')?.value !== 'manual';
    const prefix = kind === '3d' ? 'tree3d-thresholdStage' : 'threshold-stage';
    const thresholds = {};
    [1, 2, 3, 4].forEach((n) => { thresholds[`stage${n}`] = parseInt(treeAdjValue(prefix + n), 10) || 0; });
    let stage = Math.max(0, Math.min(4, Number(treeAdjValue(kind === '3d' ? 'tree3d-treeStage' : 'param-treeStage')) || 0));
    // In Auto the server works the stage out from its own leaf count. Only when Auto or its thresholds are not saved
    // yet does the preview work out a stage itself, from this year's leaves as the admin page counts them.
    const saved = treeAdjSaved?.treeParameters || {};
    const autoAsSaved = auto && saved.treeStageMode === 'auto' && treeAdjSame(thresholds, saved.leafThresholds) && Number.isFinite(Number(saved.treeStage));
    if (autoAsSaved) stage = Number(saved.treeStage);
    else if (auto && treeAdjLeafCount !== null && typeof getStageFromLeafCount === 'function') stage = getStageFromLeafCount(treeAdjLeafCount, thresholds);
    return { auto, stage, thresholds, autoAsSaved };
}

function treeAdjStageValues(kind) {
    const { auto, stage, thresholds, autoAsSaved } = treeAdjStage(kind);
    const values = { 'treeParameters.treeStageMode': auto ? 'auto' : 'manual', 'treeParameters.leafThresholds': thresholds };
    if (!auto || (!autoAsSaved && treeAdjLeafCount !== null)) values['treeParameters.treeStage'] = stage;
    return values;
}

// The picture chosen in one of his picture lists (the tile he marks with data-selected)
function treeAdjChosenTile(listId) {
    return treeAdjEl(listId)?.querySelector('[data-selected="true"]') || null;
}
const treeAdjTileName = (tile) => (tile?.querySelector('span')?.textContent || '').replace(/\s*\(default\)$/, '').trim();

function treeAdjBackground() {
    const tile = treeAdjChosenTile('param-treeBackgroundList');
    if (!tile?.dataset.backgroundFilename) return undefined;
    const path = `/assets/Tree/background/${tile.dataset.backgroundFilename}`;
    // no background saved, or a saved one whose file is gone, means the 2D tree shows its default one: the default tile
    // then stands for what is saved, so the fold does not say "Not saved" before anything was changed
    const saved = treeAdjSaved?.visualAssets?.treeBackground;
    const isDefault = typeof DEFAULT_TREE_BACKGROUND === 'string' && path === DEFAULT_TREE_BACKGROUND;
    if (isDefault && saved === '') return '';
    if (isDefault && treeAdjSavedMissing()) return saved;
    return path;
}

// true while the saved background is the picture his list found missing (tree.js marks it in data-saved-missing)
function treeAdjSavedMissing() {
    const missing = treeAdjEl('param-treeBackgroundList')?.dataset.savedMissing;
    let file = String(treeAdjSaved?.visualAssets?.treeBackground || '').split('/').pop();
    if (!missing || !file) return false;
    try { file = decodeURIComponent(file); } catch { /* keep the name as saved */ }
    return file === missing;
}

const TREEADJ_3D_KEYS = {
    visual3d: ['leafAreaWidth', 'leafAreaHeight', 'leafAreaOffset', 'leafRefreshMs', 'leafOpacity', 'leafAppearMs', 'leafShowcaseSeconds',
        'leafFloatMs', 'leafFallMs', 'leafBatchCount', 'leafBatchSize', 'leafBatchMode', 'badgeColours', 'badgeLeafColors'],
    leaf3d: ['showFeedbackLeaves', 'showLeafNames', 'leafNameScroll', 'leafNewColor', 'leafOldColor', 'leafSide', 'leafNewHours', 'leafScale',
        'leafNameFont', 'leafNameWeight', 'leafNameColor', 'leafNameSize'],
    vip3d: ['vipLeafColor', 'vipLeafScale', 'vipLeafBrightness', 'vipGlow', 'vipSparkle', 'vipTurn', 'vipNameOwnStyle', 'vipNameFont',
        'vipNameWeight', 'vipNameColor', 'vipNameSize'],
    title3d: ['titleBox']
};

// his 3D settings, split over the folds they are shown in; anything not listed belongs to 3D Scene Controls
function treeAdj3dValues(fold) {
    if (typeof collectTree3dSettings !== 'function' || !treeAdjEl('tree3d-glowLook')) return {};
    const all = collectTree3dSettings();
    if (all.screenSize) all.screenSize = treeAdjScreenSize('tree3d') || all.screenSize;
    const listed = Object.values(TREEADJ_3D_KEYS).flat();
    const keys = fold === 'scene3d' ? Object.keys(all).filter((key) => !listed.includes(key)) : TREEADJ_3D_KEYS[fold];
    const values = {};
    keys.forEach((key) => { if (all[key] !== undefined) values[`tree3dParameters.${key}`] = all[key]; });
    return values;
}

function treeAdjCanopyValues() {
    if (typeof collectParameterForm !== 'function') return {};
    const form = collectParameterForm();
    const tree = form.treeParameters || {};
    const values = {};
    ['ovalWidth', 'ovalHeight', 'ovalTopOffset', 'leafRefreshInterval', 'leafOpacity', 'leafAnimationDuration', 'leafShowcaseSeconds',
        'leafFallThreshold', 'leafFallDuration'].forEach((key) => { values[`treeParameters.${key}`] = tree[key]; });
    const badges = form.badgeLeafStyles || {};
    values['badgeLeafStyles.leafScale'] = badges.leafScale;
    values['badgeLeafStyles.colors'] = badges.colors;
    // read from the field itself. His form shows a saved 0 (not set) as 24 hours, so 24 then means "unchanged".
    const hours = treeAdjNumber('param-tintDurationHours');
    if (hours !== undefined) {
        const shown = Math.round((hours / (treeAdjValue('param-tintDurationUnit') === 'minutes' ? 60 : 1)) * 1000) / 1000;
        const saved = Number(treeAdjSaved?.badgeLeafStyles?.tintDurationHours);
        values['badgeLeafStyles.tintDurationHours'] = !(saved > 0) && shown === 24 ? saved : shown;
    }
    return values;
}

// Each fold: which tree it belongs to, the values it holds (as /api/parameters gives them back) and what a closed
// fold says. "display" is the Display 2D/3D Tree card on top, which stays open.
const TREEADJ_FOLDS = {
    display: {
        kinds: ['2d', '3d'],
        values: () => ({ 'treeParameters.treeDisplayMode': treeAdjWallMode() }), // <Jun Kai/> the wall's tree, saved at once
        summary: () => (treeAdjWallMode() === '3d' ? '3D tree' : '2D tree')
    },
    'tree-display': {
        kinds: ['2d'],
        values: () => ({ ...treeAdjStageValues('2d'), 'treeParameters.showTitleBox': treeAdjChecked('param-showTitleBox'),
            'treeParameters.treeStyle': treeAdjValue('param-treeStyle') || undefined, 'treeParameters.screenSize': treeAdjScreenSize('param') }),
        summary: () => {
            const { auto, stage } = treeAdjStage('2d');
            const style = TREEADJ_STYLE_NAMES[treeAdjValue('param-treeStyle')] || '';
            return `${auto ? 'Auto' : 'Manual'}, stage ${stage}${style ? `, ${style}` : ''}`;
        }
    },
    background: {
        kinds: ['2d'],
        values: () => ({ 'visualAssets.treeBackground': treeAdjBackground() }),
        summary: () => {
            const chosen = treeAdjTileName(treeAdjChosenTile('param-treeBackgroundList'));
            if (chosen && treeAdjSavedMissing() && treeAdjBackground() === treeAdjSaved.visualAssets.treeBackground) return `${chosen} (the saved picture is missing)`;
            if (chosen) return chosen;
            // the saved picture is not in the list (its file is gone): say which one is saved
            const saved = String(treeAdjSaved?.visualAssets?.treeBackground || '').split('/').pop().replace(/\.[a-z0-9]+$/i, '');
            return saved ? `${saved} (file not found)` : 'Default background';
        }
    },
    leaf: {
        kinds: ['2d'],
        values: () => ({ 'visualAssets.leafImage': treeAdjChosenTile('param-existingLeafList')?.dataset.leafPath,
            'treeParameters.leafDisplayScale': treeAdjNumber('param-leafDisplayScale') }),
        summary: () => [treeAdjTileName(treeAdjChosenTile('param-existingLeafList')), `scale ${treeAdjNumber('param-leafDisplayScale') ?? 1}`].filter(Boolean).join(', ')
    },
    'vip-leaf': {
        kinds: ['2d'],
        values: () => ({ 'visualAssets.vipLeafImage': treeAdjChosenTile('param-existingVipLeafList')?.dataset.leafPath,
            'treeParameters.vipLeafDisplayScale': treeAdjNumber('param-vipLeafDisplayScale') }),
        summary: () => [treeAdjTileName(treeAdjChosenTile('param-existingVipLeafList')), `scale ${treeAdjNumber('param-vipLeafDisplayScale') ?? 1}`].filter(Boolean).join(', ')
    },
    'title-box': {
        kinds: ['2d'],
        values: () => (typeof collectTreeTitleSettings === 'function' ? { 'treeParameters.treeTitleBox': collectTreeTitleSettings() } : {}),
        summary: () => (treeAdjChecked('param-showTitleBox') ? `Shown, ${treeAdjChosenText('param-titlePosition').toLowerCase()}` : 'Hidden')
    },
    canopy: {
        kinds: ['2d'],
        values: treeAdjCanopyValues,
        summary: () => `${treeAdjNumber('param-leafFallThreshold') ?? 15} leaves at most, ${document.querySelectorAll('#tree-parameters-tab input[type="color"]').length} badge colours`
    },
    stage3d: {
        kinds: ['3d'],
        values: () => treeAdjStageValues('3d'),
        summary: () => {
            const { auto, stage } = treeAdjStage('3d');
            return `${auto ? 'Auto' : 'Manual'}, stage ${stage}`;
        }
    },
    visual3d: {
        kinds: ['3d'],
        values: () => ({ ...treeAdj3dValues('visual3d'), 'treeParameters.leafFallThreshold': treeAdjNumber('tree3d-maxVisibleLeaves'),
            'treeParameters.leafShowcaseSeconds': treeAdjNumber('tree3d-leafShowcaseSeconds') }),
        summary: () => `${treeAdjNumber('tree3d-maxVisibleLeaves') ?? 15} leaves at most, opacity ${treeAdjNumber('tree3d-leafOpacity') ?? 1}`
    },
    scene3d: {
        kinds: ['3d'],
        values: () => treeAdj3dValues('scene3d'),
        summary: () => [treeAdjChecked('tree3d-glowLook') ? 'Glowing look' : 'Natural look', treeAdjChosenText('tree3d-weatherSource'),
            treeAdjChecked('tree3d-soundEnabled') ? 'sound on' : 'sound off'].filter(Boolean).join(', ')
    },
    view3d: {
        kinds: ['3d'],
        values: () => ({}), // a snapshot is saved by its own button at once
        summary: () => {
            const views = typeof tree3dViews !== 'undefined' ? tree3dViews : null;
            const inUse = views?.saved?.find((view) => view.id === views.inUse);
            return inUse ? `Screens show "${inUse.name}"` : 'Screens show the standard view';
        }
    },
    leaf3d: {
        kinds: ['3d'],
        values: () => treeAdj3dValues('leaf3d'),
        summary: () => [treeAdjChecked('tree3d-showFeedbackLeaves') ? 'Leaves shown' : 'Leaves hidden',
            treeAdjChecked('tree3d-showLeafNames') ? 'names on' : 'names off'].join(', ')
    },
    vip3d: {
        kinds: ['3d'],
        values: () => treeAdj3dValues('vip3d'),
        summary: () => {
            const effects = [['tree3d-vipGlow', 'glow'], ['tree3d-vipSparkle', 'star'], ['tree3d-vipTurn', 'turn']].filter(([id]) => treeAdjChecked(id)).map(([, name]) => name);
            return effects.length ? `Gold, ${effects.join(', ')}` : 'Gold, no effects';
        }
    },
    title3d: {
        kinds: ['3d'],
        values: () => treeAdj3dValues('title3d'),
        summary: () => (treeAdjChecked('tree3d-showTitleBox') ? `Shown: ${(treeAdjValue('tree3d-titleText') || '').trim()}` : 'Hidden')
    },
    // Ryan's Wall studio gets its own tab; it saves with its own Save layout button, so it adds no values here
    wall: {
        kinds: ['2d'],
        values: () => ({}),
        summary: () => {
            const boxes = document.querySelectorAll('#wall-selection option').length;
            return boxes === 1 ? '1 box' : `${boxes} boxes`;
        }
    }
};

function treeAdjValues(key) {
    try {
        const values = TREEADJ_FOLDS[key].values() || {};
        Object.keys(values).forEach((path) => { if (values[path] === undefined) delete values[path]; });
        return values;
    } catch (error) {
        console.warn(`Tree Settings preview: the fold ${key} could not be read.`, error);
        return {};
    }
}

function treeAdjSet(target, path, value) {
    const keys = path.split('.');
    let node = target;
    keys.slice(0, -1).forEach((key) => { if (!node[key] || typeof node[key] !== 'object') node[key] = {}; node = node[key]; });
    node[keys[keys.length - 1]] = value;
}

function treeAdjGet(source, path) {
    return path.split('.').reduce((node, key) => (node && typeof node === 'object' ? node[key] : undefined), source);
}

// The settings the preview frame shows: the saved ones with every field of that tree's folds on top. The frame's own
// kind is forced, so the 2D page never moves on to the 3D page (or back) because of the saved choice.
function treeAdjDraft(kind) {
    const draft = {};
    Object.keys(TREEADJ_FOLDS).forEach((key) => {
        if (!TREEADJ_FOLDS[key].kinds.includes(kind)) return;
        Object.entries(treeAdjValues(key)).forEach(([path, value]) => treeAdjSet(draft, path, value));
    });
    treeAdjSet(draft, 'treeParameters.treeDisplayMode', kind === '3d' ? '3d' : '2d');
    // the 3D tree uses the 2D badge colours for any badge it leaves at its built in colour
    if (kind === '3d') {
        const colours = treeAdjValues('canopy')['badgeLeafStyles.colors'];
        if (colours) treeAdjSet(draft, 'badgeLeafStyles.colors', colours);
    }
    return draft;
}

function treeAdjSame(now, saved) {
    if (saved === undefined || saved === null) return true; // nothing saved to compare with
    if (Array.isArray(now) || Array.isArray(saved)) return JSON.stringify(now) === JSON.stringify(saved);
    if (now && typeof now === 'object') return typeof saved === 'object' && Object.keys(now).every((key) => treeAdjSame(now[key], saved[key]));
    if (typeof now === 'boolean' || typeof saved === 'boolean') return Boolean(now) === Boolean(saved);
    if (typeof now === 'number' || typeof saved === 'number') {
        const a = Number(now);
        const b = Number(saved);
        if (Number.isFinite(a) && Number.isFinite(b)) return Math.abs(a - b) < 1e-6;
    }
    return [now, saved].map((text) => String(text ?? '').trim().replace(/^#[0-9a-f]+$/i, (colour) => colour.toLowerCase())).reduce((a, b) => a === b); // <Jun Kai/> a title in capitals is another title
}

// The paths of one fold that differ from what the server has. A setting the server has no value for yet (an older
// settings file) is compared with what his form showed once his loaders had filled it in.
function treeAdjChanges(key) {
    if (!treeAdjSaved) return [];
    const settled = Date.now() - treeAdjOpenedAt > TREEADJ_SETTLE_MS;
    return Object.entries(treeAdjValues(key)).filter(([path, value]) => {
        const saved = treeAdjGet(treeAdjSaved, path);
        if (saved !== undefined && saved !== null) return !treeAdjSame(value, saved);
        if (!settled) return false;
        const id = `${key}|${path}`;
        if (!(id in treeAdjLoaded)) treeAdjLoaded[id] = JSON.stringify(value);
        return treeAdjLoaded[id] !== JSON.stringify(value);
    }).map(([path]) => path);
}

const treeAdjFoldTitle = (section) => section.querySelector('.treeadj-fold-title')?.textContent.trim()
    || section.querySelector(':scope > .section-header h3')?.textContent.trim() || '';

function treeAdjSetOpen(section, open) {
    section.classList.toggle('is-open', open);
    section.querySelector('.treeadj-fold-toggle')?.setAttribute('aria-expanded', String(open));
}

// <Jun Kai start> his buttons in the kit look. His btn-primary / btn-secondary are painted by the theme (themes.js), so they
// showed as plain text or as the old blue. Each section's buttons from its heading go in one row on the right (Reset
// and the like first, Save last), and every button of his gets the kit classes: Save and the background's Apply in
// green, the rest plain, Delete in red. His onclick names and ids stay, so view only still hides the change buttons.
const TREEADJ_PRIMARY = /^(save|selectTreeBackground)/;
function treeAdjKitButton(button) {
    const action = (button.getAttribute('onclick') || '').trim().split('(')[0];
    button.classList.remove('btn', 'btn-primary', 'btn-secondary', 'btn-danger');
    button.classList.add('ui-btn', /^delete/i.test(action) ? 'ui-btn-danger' : TREEADJ_PRIMARY.test(action) ? 'ui-btn-primary' : 'ui-btn-secondary');
}
function treeAdjKitButtons(section) {
    const header = section.querySelector(':scope > .section-header');
    if (!header) return;
    const isPrimary = (button) => TREEADJ_PRIMARY.test((button.getAttribute('onclick') || '').trim());
    const buttons = [...header.querySelectorAll('button[onclick]')].filter((button) => !button.classList.contains('treeadj-fold-toggle'));
    if (buttons.length) {
        const row = document.createElement('div');
        row.className = 'treeadj-actions';
        buttons.sort((a, b) => Number(isPrimary(a)) - Number(isPrimary(b))).forEach((button) => row.appendChild(button));
        // the boxes they sat in are empty now
        [...header.children].forEach((child) => { if (child.tagName === 'DIV' && !child.textContent.trim() && !child.querySelector('input, select, button')) child.remove(); });
        header.appendChild(row);
    }
    section.querySelectorAll('button.btn-primary, button.btn-secondary, button.btn-danger').forEach(treeAdjKitButton);
    // with tabs, his Save and Apply buttons give way to the one Save bar (they stay in the page for his code and view
    // only), and his Reset becomes a small link at the end of the section, which asks first (it saves at once)
    section.querySelectorAll('button[onclick]').forEach((button) => {
        const action = (button.getAttribute('onclick') || '').trim().split('(')[0];
        if (TREEADJ_REPLACED.test(action)) button.classList.add('treeadj-replaced');
        if (/^reset/.test(action)) {
            button.className = 'treeadj-reset-link';
            button.textContent = 'Reset this section to the defaults...';
            section.querySelector(':scope > .section-body')?.appendChild(button);
        }
    });
}
const TREEADJ_REPLACED = /^(saveTreeParameters|saveTreeTitleSettings|saveParameters|saveTree3dStage|saveTree3dVisualization|saveTree3dSettings|selectTreeBackground|selectParameterLeaf|selectParameterVipLeaf|loadParameters)$/;
// <Jun Kai end>

// <Jun Kai start> his sections become tab panels (Tree Settings like Kiosk Settings). His heading text, buttons and
// fields stay; the section headings become plain titles, every section is open, and the tab bar shows one tab's
// sections at a time. The 2D/3D choice on top becomes "The wall shows" with the tree being edited beside it.
const TREEADJ_TABS = {
    '2d': [['tree', 'Tree', ['tree-display']], ['background', 'Background', ['background']], ['leaves', 'Leaves', ['leaf', 'vip-leaf']],
        ['title', 'Title box', ['title-box']], ['motion', 'Leaf motion', ['canopy']], ['wall', 'Wall', ['wall']]],
    '3d': [['growth', 'Growth', ['stage3d']], ['area', 'Leaf area', ['visual3d']], ['scene', 'Scene', ['scene3d']], ['view', 'View & zoom', ['view3d']],
        ['leaves3d', 'Leaves', ['leaf3d']], ['vip3d', 'VIP leaves', ['vip3d']], ['title3d', 'Title box', ['title3d']]]
};
const TREEADJ_TITLES = { 'tree-display': 'Tree', background: 'Background', leaf: 'Visitor leaf', 'vip-leaf': 'VIP leaf', 'title-box': 'Title box', canopy: 'Leaf motion and badge colours',
    stage3d: 'Growth stage', visual3d: 'Leaf area and motion', scene3d: 'Scene', view3d: 'View and zoom', leaf3d: 'Leaves', vip3d: 'VIP leaves', title3d: 'Title box', wall: 'Wall studio' };
let treeAdjTab = { '2d': null, '3d': null };
try { treeAdjTab = { ...treeAdjTab, ...(JSON.parse(localStorage.getItem('treeAdjTab') || '{}') || {}) }; } catch { /* the first tab then */ }

function treeAdjBuildFolds() {
    if (treeAdjFoldsReady) return;
    const page = treeAdjEl('tree-adjustment-page');
    page.classList.add('treeadj-tabbed');
    document.querySelectorAll('#tree-adjustment-page [data-treeadj-fold]').forEach((section) => {
        const key = section.dataset.treeadjFold;
        const heading = section.querySelector(':scope > .section-header h3');
        if (!heading) return;
        section.classList.add('treeadj-fold');
        const title = TREEADJ_TITLES[key] || heading.textContent.trim();
        heading.textContent = '';
        const toggle = document.createElement('span');
        toggle.className = 'treeadj-fold-toggle';
        toggle.innerHTML = '<span class="treeadj-fold-title"></span><span class="ui-tag is-amber treeadj-unsaved" hidden>Not saved</span><span class="treeadj-fold-sum"></span>';
        toggle.querySelector('.treeadj-fold-title').textContent = title;
        heading.appendChild(toggle);
        treeAdjKitButtons(section);
        treeAdjSetOpen(section, true);
    });
    treeAdjBuildBars();
    treeAdjBuildPick('param-treeBackgroundList', 'param-treeBackgroundUpload', 'uploadTreeBackground', 'background');
    treeAdjBuildPick('param-existingLeafList', 'param-leafUpload', 'uploadParameterLeaf', 'leaf');
    treeAdjBuildPick('param-existingVipLeafList', 'param-vipLeafUpload', 'uploadParameterVipLeaf', 'VIP leaf');
    // his labels that no longer fit the new layout, reworded here (his lines stay as they are)
    Object.entries(TREEADJ_LABELS).forEach(([id, text]) => { const label = document.querySelector(`#tree-adjustment-page label[for="${id}"]`); if (label) label.textContent = text; });
    treeAdjReword(page);
    new MutationObserver((changes) => changes.forEach((change) => treeAdjReword(change.target))).observe(page, { subtree: true, childList: true, characterData: true });
    treeAdjBuildUnits();
    treeAdjBuildHelp(page);
    treeAdjFoldsReady = true;
}

// A number's unit shows inside its field ("850 px", "500 ms"), so its label no longer repeats it in brackets. The unit
// is a small tag right after his field (the field itself stays as it is).
const TREEADJ_UNITS = {
    px: ['param-ovalWidth', 'param-ovalHeight', 'param-ovalTopOffset'],
    ms: ['param-leafRefreshInterval', 'param-leafAnimationDuration', 'param-leafFallDuration', 'tree3d-leafRefreshMs', 'tree3d-leafAppearMs', 'tree3d-leafFloatMs', 'tree3d-leafFallMs'],
    s: ['param-leafShowcaseSeconds', 'tree3d-leafShowcaseSeconds']
};
function treeAdjBuildUnits() {
    Object.entries(TREEADJ_UNITS).forEach(([unit, ids]) => ids.forEach((id) => {
        const field = treeAdjEl(id);
        if (!field || treeAdjEl(`${id}-unit`)) return;
        const tag = document.createElement('span');
        tag.className = 'treeadj-unit';
        tag.id = `${id}-unit`;
        tag.textContent = unit;
        field.classList.add('treeadj-has-unit');
        field.setAttribute('aria-describedby', [field.getAttribute('aria-describedby'), tag.id].filter(Boolean).join(' '));
        field.after(tag);
        const label = document.querySelector(`#tree-adjustment-page label[for="${id}"]`);
        if (label) label.textContent = label.textContent.replace(/\s*\((?:pixels|milliseconds|seconds|px)\)\s*$/i, '');
    }));
}

// A long explanation shows its first two lines with "More about this" under it; a short one stays as it is. Status
// lines (they have an id) and notes are left alone.
function treeAdjBuildHelp(root) {
    root.querySelectorAll('.treeadj-fold .section-body p, .treeadj-fold .section-body small').forEach((help) => {
        if (help.id || help.classList.contains('treeadj-help-long') || help.closest('button, label, .ui-note, .treeadj-pick-help, .treeadj-pick, [role="status"]')) return;
        if (help.querySelector('button, input, select, textarea, a')) return; // a line with a control in it stays whole
        if (help.textContent.trim().length < 170) return;
        help.classList.add('treeadj-help-long');
        const more = document.createElement('button');
        more.type = 'button';
        more.className = 'treeadj-more';
        more.textContent = 'More about this';
        more.setAttribute('aria-expanded', 'false');
        more.addEventListener('click', () => {
            const open = help.classList.toggle('is-open');
            more.textContent = open ? 'Show less' : 'More about this';
            more.setAttribute('aria-expanded', String(open));
        });
        help.after(more);
        if (treeAdjHelpWatch) treeAdjHelpWatch.observe(help);
    });
}

// "More about this" only shows where two lines really cut the explanation short. That depends on the width of the
// column, so each folded explanation is measured again whenever its own size changes: its tab shows, the window or
// the column changes width, or it is folded again. A browser without ResizeObserver keeps the link on every one.
const treeAdjHelpWatch = typeof ResizeObserver === 'function' ? new ResizeObserver((entries) => entries.forEach((entry) => treeAdjFitHelp(entry.target))) : null;
function treeAdjFitHelp(help) {
    if (help.classList.contains('is-open') || !help.getClientRects().length) return;
    help.classList.toggle('treeadj-help-fits', help.scrollHeight <= help.clientHeight + 1);
}

// His help lines and messages name his own Save and Apply buttons, which the one Save bar replaces. The names are
// reworded on the page as it shows them (his lines in the files stay as they are); what his scripts write later too.
const TREEADJ_REWORD = [
    [/\bclick Apply (?:Selected|Background)(?: to save(?: it)?)?/gi, (found) => `${found[0] === 'C' ? 'Press' : 'press'} Save changes`],
    [/\bSave (?:Display|Changes|All Changes|Stage|Visualization|3D Settings|3D Leaves|VIP Leaves|3D Title Box|Tree Title Box)\b/g, () => 'Save changes'],
    [/\bPress Save;/g, () => 'Press Save changes;'],
    [/\(then Save\)/g, () => '(then Save changes)'],
    [/\bSave to apply it\b/g, () => 'Save changes to apply it']
];
function treeAdjReword(root) {
    const start = root && root.nodeType === 3 ? root.parentNode : root;
    if (!start || start.nodeType !== 1) return;
    const walker = document.createTreeWalker(start, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (!parent || parent.closest('button, option, script, style') || !parent.closest('.section-body')) continue;
        let text = node.nodeValue;
        if (!/Save|Apply/.test(text)) continue;
        TREEADJ_REWORD.forEach(([find, put]) => { text = text.replace(find, put); });
        if (text !== node.nodeValue) node.nodeValue = text;
    }
}
const TREEADJ_LABELS = { 'param-treeBackgroundList': 'Background picture', 'param-existingLeafList': 'Leaf picture', 'param-existingVipLeafList': 'VIP leaf picture',
    'param-leafDisplayScale': 'Leaf size', 'param-vipLeafDisplayScale': 'VIP leaf size' };

// the bar on top (the wall's tree and the tree being edited), the tab bar and the Save bar at the bottom
function treeAdjBuildBars() {
    const settings = treeAdjEl('treeadj-settings');
    if (!settings || treeAdjEl('treeadj-tabs')) return;
    const wall = document.createElement('div');
    wall.className = 'ui-card treeadj-wall';
    wall.id = 'treeadj-wall';
    wall.innerHTML = `<div class="treeadj-wall-text"><strong id="treeadj-wall-now"></strong><span class="ui-help" id="treeadj-wall-help"></span></div>
        <div class="treeadj-seg" role="group" aria-label="The tree you are editing"><button type="button" data-treeadj-edit="2d">2D tree</button><button type="button" data-treeadj-edit="3d">3D tree</button></div>
        <button type="button" class="ui-btn ui-btn-primary" id="treeadj-wall-switch" data-tree-change hidden></button>`;
    const tabs = document.createElement('nav');
    tabs.className = 'pa-steps treeadj-tabs';
    tabs.id = 'treeadj-tabs';
    tabs.setAttribute('aria-label', 'Tree Settings sections');
    const bar = document.createElement('div');
    bar.className = 'pa-savebar treeadj-savebar';
    bar.id = 'treeadj-savebar';
    bar.dataset.treeChange = '';
    bar.innerHTML = `<span class="pa-changes" id="treeadj-bar-changes"><span class="ui-tag is-amber" id="treeadj-bar-tag" hidden>Not saved</span><span id="treeadj-bar-names"></span></span>
        <span class="treeadj-bar-status" id="treeadj-bar-status" role="status" aria-live="polite"></span>
        <span class="pa-savebar-spacer"></span>
        <button type="button" class="ui-btn ui-btn-secondary" id="treeadj-discard">Discard</button>
        <button type="button" class="ui-btn ui-btn-primary" id="treeadj-save">Save changes</button>`;
    // the wall bar and the tabs go across the whole page above the settings and the preview (as on Kiosk Settings)
    (treeAdjEl('treeadj-layout') || settings).before(wall, tabs);
    settings.appendChild(bar);
    wall.addEventListener('click', (event) => {
        const edit = event.target.closest('[data-treeadj-edit]');
        if (edit) treeAdjEdit(edit.dataset.treeadjEdit);
        if (event.target.closest('#treeadj-wall-switch')) treeAdjShowOnWall();
    });
    tabs.addEventListener('click', (event) => {
        const tab = event.target.closest('[data-treeadj-tab]');
        if (tab) treeAdjShowTab(tab.dataset.treeadjTab);
    });
    treeAdjEl('treeadj-save').addEventListener('click', treeAdjSaveAll);
    treeAdjEl('treeadj-discard').addEventListener('click', treeAdjDiscard);
}

// his picture list with an "Upload new" tile: the tile opens his file field and runs his upload at once (an upload is
// used on the wall straight away, as before); picking a tile is a change the Save bar saves (as his Apply did)
function treeAdjBuildPick(listId, inputId, upload, what) {
    const list = treeAdjEl(listId);
    const input = treeAdjEl(inputId);
    if (!list || !input || list.parentElement.classList.contains('treeadj-pick')) return;
    const pick = document.createElement('div');
    pick.className = 'treeadj-pick';
    list.before(pick);
    pick.appendChild(list);
    const tile = document.createElement('button');
    tile.type = 'button';
    tile.className = 'treeadj-upload-tile';
    tile.dataset.treeChange = '';
    tile.title = `Upload a new ${what} picture. It is used on the wall straight away.`;
    tile.innerHTML = '<span class="treeadj-upload-plus" aria-hidden="true">+</span><span>Upload new</span>';
    pick.appendChild(tile);
    const note = document.createElement('p');
    note.className = 'ui-help treeadj-pick-help';
    note.textContent = `Pick a ${what} to see it in the preview, then Save changes. Upload new puts a new picture on the wall straight away.`;
    pick.after(note);
    tile.addEventListener('click', () => input.click());
    input.addEventListener('change', () => {
        if (input.files && input.files.length && typeof window[upload] === 'function') window[upload]();
    });
}

function treeAdjRememberTab() {
    try { localStorage.setItem('treeAdjTab', JSON.stringify(treeAdjTab)); } catch { /* no storage: the first tab next time */ }
}

// the tab bar for the tree being edited, with each tab's sections' values and a dot when one has changes
function treeAdjRenderTabs() {
    const nav = treeAdjEl('treeadj-tabs');
    if (!nav) return;
    const mode = treeAdjMode();
    const tabs = TREEADJ_TABS[mode];
    if (nav.dataset.mode !== mode) {
        nav.dataset.mode = mode;
        nav.style.gridTemplateColumns = `repeat(${tabs.length}, minmax(0, 1fr))`;
        nav.innerHTML = tabs.map(([key, title], i) => `<button type="button" class="pa-step" data-treeadj-tab="${key}"><span class="pa-step-num">${i + 1}</span>`
            + `<span class="pa-step-text"><strong>${title}<span class="treeadj-tab-dot" title="Not saved" hidden></span></strong><small></small></span>`
            + '<span class="ui-sr-only treeadj-tab-flag" hidden>, not saved yet</span></button>').join('');
    }
    tabs.forEach(([key, , folds]) => {
        const button = nav.querySelector(`[data-treeadj-tab="${key}"]`);
        if (!button) return;
        const summary = folds.map((fold) => { try { return TREEADJ_FOLDS[fold].summary(); } catch { return ''; } }).filter(Boolean).join(' · ');
        const small = button.querySelector('small');
        if (small.textContent !== summary) small.textContent = summary;
        // the Wall tab: a moved box shows until Ryan's Save layout (his button is enabled while the layout is not saved)
        const changed = folds.some((fold) => treeAdjChangesNow[fold]) || (folds.includes('wall') && treeAdjEl('save-tree-position')?.disabled === false);
        button.querySelector('.treeadj-tab-dot').hidden = !changed;
        button.querySelector('.treeadj-tab-flag').hidden = !changed;
    });
}

function treeAdjShowTab(key) {
    const mode = treeAdjMode();
    const tabs = TREEADJ_TABS[mode];
    const tab = tabs.find(([k]) => k === key) || tabs.find(([k]) => k === treeAdjTab[mode]) || tabs[0];
    treeAdjTab[mode] = tab[0];
    treeAdjRememberTab();
    treeAdjRenderTabs();
    treeAdjEl('treeadj-tabs')?.querySelectorAll('[data-treeadj-tab]').forEach((button) => {
        const on = button.dataset.treeadjTab === tab[0];
        button.classList.toggle('is-active', on);
        if (on) button.setAttribute('aria-current', 'step'); else button.removeAttribute('aria-current');
    });
    document.querySelectorAll('#tree-adjustment-page [data-treeadj-fold]').forEach((section) => {
        section.classList.toggle('treeadj-off', section.dataset.treeadjFold === 'display' || !tab[2].includes(section.dataset.treeadjFold));
    });
    // the Wall studio has its own wall preview, so it takes the full width without the tree preview beside it
    treeAdjEl('tree-adjustment-page')?.classList.toggle('treeadj-on-wall', tab[0] === 'wall');
}

// the bar on top: which tree the wall shows, which one is being edited, and the way to put the edited one on the wall
function treeAdjRenderWall() {
    const wall = treeAdjWallMode();
    const editing = treeAdjMode();
    const name = (mode) => (mode === '3d' ? '3D tree' : '2D tree');
    const now = treeAdjEl('treeadj-wall-now');
    if (now) now.textContent = `The wall shows the ${name(wall)}`;
    const help = treeAdjEl('treeadj-wall-help');
    if (help) help.textContent = editing === wall ? `You are editing the ${name(editing)}.` : `You are editing the ${name(editing)}. The wall keeps the ${name(wall)} until you switch it.`;
    document.querySelectorAll('#treeadj-wall [data-treeadj-edit]').forEach((button) => button.setAttribute('aria-pressed', String(button.dataset.treeadjEdit === editing)));
    const switcher = treeAdjEl('treeadj-wall-switch');
    if (switcher) {
        switcher.hidden = editing === wall;
        switcher.textContent = `Show the ${name(editing)} on the wall`;
    }
}

// editing the other tree: its tabs, its preview; the wall stays as it is
function treeAdjEdit(mode) {
    treeAdjEditing = mode === '3d' ? '3d' : '2d';
    treeAdjEl('tree-adjustment-page')?.classList.toggle('tree-mode-3d', treeAdjEditing === '3d'); // his class that shows the 2D or the 3D sections
    treeAdjShowTab(treeAdjTab[treeAdjEditing]);
    treeAdjRenderWall();
    treeAdjShowPreview();
    treeAdjShowState();
}

async function treeAdjShowOnWall() {
    const mode = treeAdjMode();
    const name = mode === '3d' ? '3D tree' : '2D tree';
    const yes = await uiConfirm({ title: `Show the ${name} on the wall?`, message: `The tree screens switch to the ${name} within a few seconds. Changes you have not saved stay unsaved.`, confirmText: `Show the ${name}` });
    if (!yes) return;
    try {
        const back = await treeAdjFileIsBack();
        if (back) throw new Error(back);
        const response = await fetch('/api/admin/parameters/treeParameters', { method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ treeDisplayMode: mode }) });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || 'The wall could not be switched.');
        treeAdjEl('param-treeDisplayMode').value = mode;
        parameterSnapshot.set('param-treeDisplayMode', mode); // saved, so it is no change for the next save
        for (const held of [parameterForm, parameterLoaded]) if (held.treeParameters) held.treeParameters.treeDisplayMode = mode;
        await treeAdjFileNote();
        showNotification(`The wall now shows the ${name}.`, 'success');
    } catch (error) {
        showNotification(error.message || 'The wall could not be switched.', 'error');
    }
    await treeAdjReadSaved();
    treeAdjRenderWall();
}

// ---------- one Save for every change ----------
// His saves each cover a group of sections. A change goes to the save of its group; pictures picked in a list go to
// his Apply. Their order matters: his two leaf picture Applies and three of his saves (leaf motion, 3D leaf area and
// 3D settings) fill the form again from the server.
const TREEADJ_GROUPS = [
    { id: 'background', run: () => selectTreeBackground(), owns: (fold, path) => fold === 'background' },
    { id: 'leafPic', run: () => selectParameterLeaf(), owns: (fold, path) => path === 'visualAssets.leafImage' },
    { id: 'vipPic', run: () => selectParameterVipLeaf(), owns: (fold, path) => path === 'visualAssets.vipLeafImage' },
    { id: 'tree2d', run: () => saveTreeParameters(), owns: (fold, path) => ['tree-display', 'leaf', 'vip-leaf', 'title-box'].includes(fold) && path.startsWith('treeParameters.') },
    { id: 'canopy', run: () => saveParameters(), owns: (fold) => fold === 'canopy' },
    { id: 'stage3d', run: () => saveTree3dStage(), owns: (fold) => fold === 'stage3d' },
    { id: 'visual3d', run: () => saveTree3dVisualization(), owns: (fold) => fold === 'visual3d' },
    { id: 'settings3d', run: () => saveTree3dSettings(), owns: (fold) => ['scene3d', 'leaf3d', 'vip3d', 'title3d'].includes(fold) }
];
const treeAdjFoldName = (fold) => {
    const kind = TREEADJ_FOLDS[fold]?.kinds?.[0] === '3d' ? '3D' : '2D';
    return `${TREEADJ_TITLES[fold] || fold} (${kind})`;
};

// A setting both trees share (the stage, Maximum Visible Leaves) shows as changed in both forms. It is named once,
// under the tree being edited: a section of the other tree is left out when all its changes are shared ones.
function treeAdjNamed(folds, changes) {
    const mode = treeAdjMode();
    const isMine = (fold) => TREEADJ_FOLDS[fold].kinds.includes(mode);
    const mine = new Set(folds.filter(isMine).flatMap((fold) => changes[fold] || []));
    return folds.filter((fold) => isMine(fold) || !(changes[fold] || []).every((path) => mine.has(path)));
}

// the groups with changes, and the sections they come from
function treeAdjPending() {
    const groups = new Set();
    const folds = [];
    Object.keys(TREEADJ_FOLDS).forEach((fold) => {
        if (fold === 'display' || fold === 'view3d') return;
        const paths = treeAdjChanges(fold);
        if (!paths.length) return;
        folds.push(fold);
        paths.forEach((path) => TREEADJ_GROUPS.forEach((group) => { if (group.owns(fold, path)) groups.add(group.id); }));
    });
    return { groups: TREEADJ_GROUPS.filter((group) => groups.has(group.id)), folds };
}

// every field of the page as it is now, to put back between his saves (they fill the form from the server)
function treeAdjSnapshot() {
    return [...document.querySelectorAll('#tree-adjustment-page input, #tree-adjustment-page select, #tree-adjustment-page textarea')]
        .filter((field) => field.type !== 'file' && field.type !== 'button')
        .filter((field) => parameterSnapshot.get(parameterControlKey(field)) !== parameterControlValue(field)) // the 3D fields, which are not in it, and what was changed here: the rest stays as saved now
        .map((field) => [field, field.type === 'checkbox' || field.type === 'radio' ? field.checked : field.value]);
}
function treeAdjRestore(snapshot) {
    snapshot.forEach(([field, value]) => {
        if (field.type === 'checkbox' || field.type === 'radio') {
            if (field.checked !== value) field.checked = value;
        } else if (field.value !== value) {
            field.value = value;
            if (field.type === 'range') field.dispatchEvent(new Event('input', { bubbles: true })); // his value labels
        }
    });
}

let treeAdjSaving = false;
async function treeAdjSaveAll() {
    if (treeAdjSaving) return;
    const { groups, folds } = treeAdjPending();
    if (!groups.length) return;
    treeAdjSaving = true;
    treeAdjShowBar('Saving...');
    const snapshot = treeAdjSnapshot();
    let back = null;
    try {
        back = await treeAdjFileIsBack();
        for (const group of back ? [] : groups) {
            treeAdjRestore(snapshot);
            try { await group.run(); } catch (error) { console.warn(`Tree Settings: the ${group.id} save failed.`, error); }
            if (group.id === 'canopy') { // as picked in its question, also in the 3D field of the same setting. After Go back the 3D saves would save it
                if (Object.keys(changedParameters().seen).length) break;
                const shared = (field) => treeAdjEl(TREEADJ_TWINS.find(([own, twin]) => twin === field.id && own.startsWith('param-'))?.[0]) || field;
                snapshot.forEach((entry) => { if (!shared(entry[0]).id.startsWith('tree3d-')) entry[1] = parameterControlValue(shared(entry[0])); });
            }
            await treeAdjFileNote();
        }
        if (!back) treeAdjRestore(snapshot);
    } finally {
        treeAdjSaving = false;
    }
    // his saves show their own messages and catch their own errors: what the server now has decides what is saved
    await treeAdjReadSaved();
    if (back) return treeAdjShowBar(back);
    const map = treeAdjChangeMap(folds);
    const left = treeAdjNamed(folds.filter((fold) => map[fold].length > 0), map);
    treeAdjShowBar(left.length ? `Not saved: ${left.map(treeAdjFoldName).join(', ')}. See the message above.` : 'All changes saved.');
}
const treeAdjChangeMap = (folds) => Object.fromEntries(folds.map((fold) => [fold, treeAdjChanges(fold)]));

// The form can hold older or built in settings while the settings file cannot be read. His saves send a whole group of them, so
// this is asked before every save, reset and switch of the wall, as on Kiosk Settings (uiKit.js): the sentence for the
// admin when nothing may be sent, or null. loadParameters() takes the note away once the file can be read again. Then the
// whole admin page is loaded again, and not only the form: the wall layout is read once, when the admin page opens
async function treeAdjFileIsBack() {
    const before = treeAdjEl('treeadj-problem').textContent;
    const back = await uiFileIsBack('treeadj-problem', '/api/admin/parameters', loadParameters);
    if (back && treeAdjEl('treeadj-problem').textContent !== before) window.location.reload();
    return back;
}

// The same for Refresh and Discard, which save nothing: true while the admin page is loaded again
async function treeAdjFileCameBack() {
    const note = treeAdjEl('treeadj-problem');
    if (note.hidden) return false;
    const before = note.textContent;
    await loadParameters();
    if (note.textContent === before) return false;
    window.location.reload();
    return true;
}

// His saves write a new file over a damaged one and know nothing about that note, so it is asked again after each of them.
// Only after treeAdjFileIsBack() gave null: a file that is back by itself must be loaded before the note goes
async function treeAdjFileNote() {
    if (treeAdjEl('treeadj-problem').hidden) return;
    try {
        const { problem } = await (await fetch('/api/admin/parameters', { credentials: 'include' })).json();
        if (problem === null) ['pa-problem', 'treeadj-problem'].forEach((id) => uiFileProblem(id, null));
    } catch (error) {
        console.warn('Tree Settings: the settings file could not be checked.', error);
    }
}

async function treeAdjDiscard() {
    const { folds } = treeAdjPending();
    if (!folds.length) return;
    const named = treeAdjNamed(folds, treeAdjChangeMap(folds));
    const yes = await uiConfirm({ title: 'Discard your changes?', message: `These go back to the saved settings: ${named.map(treeAdjFoldName).join(', ')}.`, confirmText: 'Discard', danger: true });
    if (yes) unsavedDrop(); // <Jun Kai/> or the loads below would keep what was typed (unsaved.js)
    if (!yes || await treeAdjFileCameBack()) return;
    // his loaders, as when the page opens (navigation.js)
    ['initTreeStageMode', 'loadTreeStageSelection', 'loadTreeTitleSettings', 'updateAutoStagePreview', 'loadTree3dSettings', 'loadParameters', 'loadAvailableTreeBackgrounds']
        .forEach((name) => { try { if (typeof window[name] === 'function') window[name](); } catch (error) { console.warn(`Tree Settings: ${name} failed.`, error); } });
    treeAdjShowBar('Your changes were discarded.');
    window.setTimeout(treeAdjReadSaved, 1500);
}

// the Save bar's line: what is not saved, or the last result
let treeAdjBarNote = '';
function treeAdjShowBar(note) {
    if (note !== undefined) treeAdjBarNote = note;
    const folds = treeAdjNamed(Object.keys(treeAdjChangesNow).filter((fold) => fold !== 'display' && fold !== 'view3d'), treeAdjChangesNow);
    const tag = treeAdjEl('treeadj-bar-tag');
    const names = treeAdjEl('treeadj-bar-names');
    const status = treeAdjEl('treeadj-bar-status');
    if (!tag || !names || !status) return;
    tag.hidden = !folds.length;
    names.textContent = folds.length ? folds.map(treeAdjFoldName).join(', ') : (treeAdjSaved ? 'No unsaved changes' : 'Reading the saved settings');
    status.textContent = treeAdjSaving ? 'Saving...' : (folds.length && treeAdjBarNote === 'All changes saved.' ? '' : treeAdjBarNote);
    treeAdjEl('treeadj-save').disabled = treeAdjSaving || !folds.length;
    treeAdjEl('treeadj-discard').disabled = treeAdjSaving || !folds.length;
}

// his Reset saves its whole group at once (with whatever is in the form): it asks first, and waits while that group
// has other changes that are not saved
const TREEADJ_RESET_GROUP = { resetTreeTitleSettings: 'tree2d', resetTree3dVisualization: 'visual3d', resetTree3dSettings: 'settings3d',
    resetTree3dLeafSettings: 'settings3d', resetTree3dVipSettings: 'settings3d', resetTree3dTitleSettings: 'settings3d' };
async function treeAdjResetClick(event) {
    const button = event.target.closest('button.treeadj-reset-link[onclick]');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation(); // his onclick runs below, after the question
    const action = button.getAttribute('onclick').trim().split('(')[0];
    const group = TREEADJ_RESET_GROUP[action];
    const { groups, folds } = treeAdjPending();
    if (group && groups.some((g) => g.id === group)) {
        const owner = TREEADJ_GROUPS.find((g) => g.id === group);
        const names = folds.filter((fold) => treeAdjChanges(fold).some((path) => owner.owns(fold, path))).map(treeAdjFoldName);
        await uiAlert({ title: 'Save or discard first', message: `Reset saves straight away, together with the other changes in its group (${names.join(', ') || 'this tree'}). Save or discard those first.` });
        return;
    }
    const yes = await uiConfirm({ title: 'Reset this section to the defaults?', message: 'Its settings go back to the defaults and are saved straight away.', confirmText: 'Reset', danger: true });
    if (yes && typeof window[action] === 'function') {
        const back = await treeAdjFileIsBack();
        if (back) return treeAdjShowBar(back);
        await window[action]();
        await treeAdjFileNote();
        window.setTimeout(treeAdjReadSaved, 800);
    }
}

// His calls that show the 2D or 3D settings follow the tree being edited, not the wall's. His own function also read
// the stage from the server again when the 3D sections showed, which wiped a stage or threshold that was not saved
// yet: the two forms now stay in step by themselves (treeAdjTwin below), so only the sections are switched.
if (typeof showTreeSettingsForMode === 'function') {
    window.showTreeSettingsForMode = (mode) => {
        treeAdjEl('tree-adjustment-page')?.classList.toggle('tree-mode-3d', (treeAdjEditing || mode) === '3d');
    };
}

// The tree's stage, its thresholds, Maximum Visible Leaves and the time at the bottom middle are one setting each,
// shown in both trees' forms. A change in one form shows in the other at once, so both of his saves send the same
// value (before, the form saved last put its old value back over the new one).
const TREEADJ_TWINS = [['param-treeStage', 'tree3d-treeStage'], ['param-leafFallThreshold', 'tree3d-maxVisibleLeaves'], ['param-leafShowcaseSeconds', 'tree3d-leafShowcaseSeconds'],
    ...[1, 2, 3, 4].map((n) => [`threshold-stage${n}`, `tree3d-thresholdStage${n}`])];
let treeAdjTwinning = false;
function treeAdjTwin(event) {
    const field = event.target;
    if (treeAdjTwinning || !field) return;
    if (field.type === 'radio' && (field.name === 'stageMode' || field.name === 'tree3dStageMode')) {
        if (!field.checked) return;
        const twin = document.querySelector(`input[name="${field.name === 'stageMode' ? 'tree3dStageMode' : 'stageMode'}"][value="${field.value}"]`);
        if (!twin || twin.checked) return;
        treeAdjTwinning = true;
        try { twin.checked = true; twin.dispatchEvent(new Event('change', { bubbles: true })); } finally { treeAdjTwinning = false; } // his handlers grey out the stage list
        return;
    }
    const pair = TREEADJ_TWINS.find((ids) => ids.includes(field.id));
    if (!pair || field.value === '') return;
    const twin = treeAdjEl(pair[0] === field.id ? pair[1] : pair[0]);
    if (!twin || twin.value === field.value) return;
    treeAdjTwinning = true;
    try { twin.value = field.value; twin.dispatchEvent(new Event(event.type, { bubbles: true })); } finally { treeAdjTwinning = false; } // his previews follow
}
// <Jun Kai end>

// the sections' values, the "Not saved" marks, the tab dots, the Save bar and the line under the preview
let treeAdjChangesNow = {}; // the sections with changes, worked out once per check
function treeAdjShowState() {
    const mode = treeAdjMode();
    const unsaved = [];
    treeAdjChangesNow = {};
    document.querySelectorAll('#tree-adjustment-page [data-treeadj-fold]').forEach((section) => {
        const key = section.dataset.treeadjFold;
        const fold = TREEADJ_FOLDS[key];
        if (!fold) return;
        let summary = '';
        try { summary = fold.summary(); } catch { summary = ''; }
        const sum = section.querySelector('.treeadj-fold-sum');
        if (sum && sum.textContent !== summary) sum.textContent = summary;
        const paths = treeAdjChanges(key);
        const changed = paths.length > 0;
        if (changed) treeAdjChangesNow[key] = paths;
        const tag = section.querySelector('.treeadj-unsaved');
        if (tag) tag.hidden = !changed;
        section.classList.toggle('has-unsaved', changed);
        if (changed && fold.kinds.includes(mode)) unsaved.push(treeAdjFoldTitle(section));
    });
    treeAdjRenderTabs();
    treeAdjRenderWall();
    treeAdjShowBar();
    const note = treeAdjEl('treeadj-changes');
    if (note) {
        const text = !treeAdjSaved ? 'Reading the saved settings.'
            : unsaved.length ? `Not saved yet: ${unsaved.join(', ')}. The preview shows these changes; Save changes at the bottom saves them.`
                : 'No unsaved changes. The preview shows the saved settings.';
        if (note.textContent !== text) note.textContent = text;
        note.classList.toggle('ui-note-warn', unsaved.length > 0);
    }
}

function treeAdjFit() {
    const screen = treeAdjEl('treeadj-screen');
    if (!screen) return;
    const scale = screen.clientWidth / TREEADJ_FRAME_WIDTH;
    screen.querySelectorAll('.treeadj-frame, .view3d-frame').forEach((frame) => { frame.style.transform = `scale(${scale})`; });
}

function treeAdjFrames() {
    return { '2d': treeAdjEl('treeadj-frame-2d'), '3d': treeAdjEl('tree3d-viewFrame') };
}

// <Jun Kai start> A 3D tree preview loads once for the sign-in session (about 20 model files, and the browser cannot
// keep them for next time while the server's own HTTPS certificate is not trusted), so leaving its page no longer
// empties it. While it is out of sight it is told its page is hidden: the 3D page then draws nothing (scene.js skips
// every frame while document.hidden), and when it shows again it carries on at once. Signing out reloads the admin
// page, which drops it. Also used by the Tree Leaves card (tree.js).
function treeFramePause(frame, paused) {
    if (!frame) return;
    frame.dataset.treePaused = paused ? '1' : '';
    if (!frame.dataset.treePauseWatch) {
        // the 3D page reloads itself when the look changes: a paused frame stays paused
        frame.dataset.treePauseWatch = '1';
        frame.addEventListener('load', () => { if (frame.dataset.treePaused === '1') treeFramePause(frame, true); });
    }
    let doc = null;
    try { doc = frame.contentDocument; } catch { return; }
    if (!doc || !doc.defaultView || doc.location.href === 'about:blank') return;
    if (paused) {
        Object.defineProperty(doc, 'hidden', { configurable: true, get: () => true });
        Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => 'hidden' });
    } else {
        delete doc.hidden; // back to the browser's own answer
        delete doc.visibilityState;
    }
    doc.dispatchEvent(new Event('visibilitychange'));
}

// <Jun Kai start> a frame whose page did not load, for example while the server was restarting, shows the browser's own
// error page. That page is not ours, so contentDocument is null there, and the frame must load again instead of being kept.
function treeFrameShowsPage(frame) {
    let doc = null;
    try { doc = frame.contentDocument; } catch { return false; }
    return !!doc && doc.location.href !== 'about:blank';
}

// A frame's address is changed without a step in the browser's Back button. Setting src on a frame that already shows
// a page adds one, so each visit to Tree Settings added two (in and out). location.replace adds none. A frame's first
// page still goes in through src: a first page adds no step, and Wei Jie's 3D View & Zoom (tree3d.js) only loads its
// own page into an empty frame (if (!frame.src)). After that, what the frame shows is kept in data-tree-src
// (treeFrameSrc), and a src set by any other script drops that record, because the frame shows that page then.
function treeFrameSrc(frame) {
    return frame ? frame.dataset.treeSrc || frame.getAttribute('src') || '' : '';
}
function treeFrameGo(frame, src) {
    if (!frame) return;
    if (!frame.treeSrcWatch) {
        frame.treeSrcWatch = new MutationObserver(() => {
            if (frame.treeOwnSrc) { frame.treeOwnSrc = false; return; }
            delete frame.dataset.treeSrc;
        });
        frame.treeSrcWatch.observe(frame, { attributes: true, attributeFilter: ['src'] });
    }
    frame.dataset.treeSrc = src;
    const setSrc = () => { frame.treeOwnSrc = true; frame.setAttribute('src', src); };
    if (!frame.hasAttribute('src')) return setSrc();
    try {
        frame.contentWindow.location.replace(new URL(src, window.location.href).href);
    } catch {
        setSrc(); // a page from elsewhere in the frame (for example the browser's error page)
    }
}

// tries the address again after a few seconds while the frame is still the one shown (the server may be back by then)
function treeFrameRetry(frame, src, stillShown) {
    clearTimeout(frame.treeRetry);
    frame.treeRetry = setTimeout(() => {
        if (!stillShown() || treeFrameSrc(frame) !== src || treeFrameShowsPage(frame)) return;
        treeFrameGo(frame, src);
    }, 5000);
}
// <Jun Kai end>

const treeFrameLoaded = (frame, src) => !!frame && treeFrameSrc(frame) === src && treeFrameShowsPage(frame); // <Jun Kai/>

// only one 3D scene is kept at a time (one takes well over a gigabyte in the test browser): opening the 3D preview on
// Tree Settings empties the kept one on the Tree Leaves card, and the other way round
function treeKeepOnly(frame) {
    ['tree3d-viewFrame', 'dt-tree-frame'].map((id) => document.getElementById(id)).forEach((other) => {
        if (!other || other === frame) return;
        if (/3dTree|tree-preview\/3d/i.test(treeFrameSrc(other))) {
            other.dataset.treePaused = '';
            treeFrameGo(other, 'about:blank');
        }
    });
}
// <Jun Kai end>

// one frame shown at a time; the 3D one stays loaded but paused when the 2D one shows (the 2D one is light and has
// no scene to keep, so it is emptied: each frame holds a live connection to the server)
function treeAdjShowPreview() {
    const screen = treeAdjEl('treeadj-screen');
    const frames = treeAdjFrames();
    if (!screen || !frames['2d'] || !frames['3d']) return;
    const kind = treeAdjMode();
    const other = kind === '3d' ? '2d' : '3d';
    if (other === '3d') treeFramePause(frames['3d'], true); // <Jun Kai/> kept for the session
    else if (treeFrameSrc(frames['2d']) && treeFrameSrc(frames['2d']) !== 'about:blank') treeFrameGo(frames['2d'], 'about:blank'); // <Jun Kai/> no Back step
    frames[other].hidden = true;
    screen.dataset.kind = kind;
    const sub = treeAdjEl('treeadj-preview-sub');
    if (sub) sub.textContent = `The ${kind.toUpperCase()} tree with your changes, saved or not`;
    const open = treeAdjEl('treeadj-open-tree');
    if (open) open.setAttribute('href', TREEADJ_OPEN_TREE[kind]);
    const frame = frames[kind];
    if (kind === '3d') treeKeepOnly(frame); // <Jun Kai/>
    if (!treeFrameLoaded(frame, TREEADJ_FRAME_SRC[kind])) {
        screen.dataset.state = 'loading';
        const note = treeAdjEl('treeadj-screen-note');
        if (note) note.textContent = 'Loading the tree';
        frame.onload = () => {
            if (treeFrameSrc(frame) !== TREEADJ_FRAME_SRC[kind]) return; // <Jun Kai/> treeFrameSrc
            // <Jun Kai start> the browser's error page instead of the tree: say so and try again
            if (!treeFrameShowsPage(frame)) {
                screen.dataset.state = 'loading';
                if (note) note.textContent = 'The tree did not load. Trying again';
                treeFrameRetry(frame, TREEADJ_FRAME_SRC[kind], () => !frame.hidden && !!treeAdjEl('tree-adjustment-page')?.classList.contains('active'));
                return;
            }
            // <Jun Kai end>
            screen.dataset.state = 'ready';
        };
        treeAdjLastDraft = '';
        treeFrameGo(frame, TREEADJ_FRAME_SRC[kind]); // <Jun Kai/> no Back step
    } else {
        // <Jun Kai start> already loaded this session: it carries on where it was, with the latest unsaved changes
        screen.dataset.state = 'ready';
        treeAdjLastDraft = '';
        // <Jun Kai end>
    }
    treeFramePause(frame, false); // <Jun Kai/>
    frame.hidden = false;
    // his 3D View & Zoom: shows the frame and starts the zoom readout (the address set above is kept)
    if (kind === '3d' && typeof openTree3dViewEditor === 'function') openTree3dViewEditor();
    treeAdjFit();
}

// tells the frame to read its settings again when the fields changed since the last time
function treeAdjSendDraft() {
    const kind = treeAdjMode();
    const frame = treeAdjFrames()[kind];
    const draft = JSON.stringify(treeAdjDraft(kind));
    if (draft === treeAdjLastDraft) return;
    treeAdjLastDraft = draft;
    try { frame?.contentWindow?.treeAdjDraftChanged?.(); } catch { /* the frame is still loading: it reads the draft when it starts */ }
}

function treeAdjTick() {
    if (!treeAdjEl('tree-adjustment-page')?.classList.contains('active')) return;
    const screen = treeAdjEl('treeadj-screen');
    if (screen && screen.dataset.kind !== treeAdjMode()) treeAdjShowPreview();
    treeAdjSendDraft();
    treeAdjShowState();
}

async function treeAdjReadSaved() {
    try {
        const response = await fetch('/api/parameters', { cache: 'no-store' });
        const data = await response.json();
        if (response.ok && data.success && data.parameters) treeAdjSaved = data.parameters;
    } catch (error) {
        console.warn('Tree Settings: the saved settings could not be read.', error);
    }
    // <Jun Kai/> the first time: edit the tree the wall shows
    if (treeAdjEditing === null && treeAdjSaved?.treeParameters) { treeAdjEdit(treeAdjSaved.treeParameters.treeDisplayMode === '3d' ? '3d' : '2d'); return; }
    treeAdjShowState();
}

async function treeAdjReadLeafCount() {
    try {
        const response = await fetch('/api/tree', { credentials: 'include' });
        const data = await response.json();
        if (Array.isArray(data)) treeAdjLeafCount = data.length;
    } catch { /* the stage in Auto then shows as the field says */ }
}

function treeAdjOpen() {
    if (treeAdjOpened) return;
    treeAdjOpened = true;
    treeAdjOpenedAt = Date.now();
    treeAdjLoaded = {};
    treeAdjBuildFolds();
    treeAdjShowTab(treeAdjTab[treeAdjMode()]); // <Jun Kai/>
    treeAdjRenderWall(); // <Jun Kai/>
    treeAdjShowPreview();
    treeAdjReadSaved();
    treeAdjReadLeafCount();
    window.clearInterval(treeAdjTimer);
    treeAdjTimer = window.setInterval(treeAdjTick, TREEADJ_TICK_MS);
    window.clearInterval(treeAdjSavedTimer);
    treeAdjSavedTimer = window.setInterval(treeAdjReadSaved, TREEADJ_SAVED_CHECK_MS);
}

function treeAdjClose() {
    if (!treeAdjOpened) return;
    treeAdjOpened = false;
    window.clearInterval(treeAdjTimer);
    window.clearInterval(treeAdjSavedTimer);
    // <Jun Kai start> the 3D preview stays loaded but paused (no 0 to 18 again next time); the 2D one is emptied
    const frames = treeAdjFrames();
    treeFramePause(frames['3d'], true);
    if (frames['2d'] && treeFrameSrc(frames['2d']) && treeFrameSrc(frames['2d']) !== 'about:blank') treeFrameGo(frames['2d'], 'about:blank');
    if (typeof tree3dViewTimer !== 'undefined') window.clearInterval(tree3dViewTimer); // his zoom readout; it starts again with the preview
    // <Jun Kai end>
}

// his two delete questions, in the kit window: his function runs once with the browser question answered "no" to
// read the question, then again with "yes" once the admin agrees (both ask before they do anything else)
function treeAdjAskInKit(name, title) {
    const his = window[name];
    if (typeof his !== 'function') return;
    window[name] = async function (...args) {
        const realConfirm = window.confirm;
        let question = null;
        window.confirm = (message) => { question = String(message ?? ''); return false; };
        try { his.apply(this, args); } finally { window.confirm = realConfirm; }
        if (question === null || typeof uiConfirm !== 'function') return undefined;
        if (!(await uiConfirm({ title, message: question, confirmText: 'Delete', danger: true }))) return undefined;
        window.confirm = () => true;
        try { return his.apply(this, args); } finally { window.confirm = realConfirm; }
    };
}
treeAdjAskInKit('deleteTree3dMusic', 'Delete this music?');
treeAdjAskInKit('deleteTree3dView', 'Delete this view?');

// his picture lists build their tiles with inline styles; the tiles get the kit look through classes
function treeAdjTileClasses(list) {
    list.querySelectorAll(':scope > button').forEach((tile) => {
        if (tile.classList.contains('treeadj-tile')) return;
        tile.classList.add('treeadj-tile');
        tile.firstElementChild?.classList.add('treeadj-tile-pic');
        tile.querySelector('span')?.classList.add('treeadj-tile-name');
    });
}

function treeAdjWatchTiles() {
    ['param-treeBackgroundList', 'param-existingLeafList', 'param-existingVipLeafList'].forEach((id) => {
        const list = treeAdjEl(id);
        if (!list) return;
        list.classList.add('treeadj-tiles');
        treeAdjTileClasses(list);
        new MutationObserver(() => treeAdjTileClasses(list)).observe(list, { childList: true });
    });
}

let treeAdjSoon = null;
function treeAdjChangedSoon() {
    window.clearTimeout(treeAdjSoon);
    treeAdjSoon = window.setTimeout(treeAdjTick, 150);
}

document.addEventListener('DOMContentLoaded', () => {
    const page = treeAdjEl('tree-adjustment-page');
    if (!page || !treeAdjEl('treeadj-layout')) return;
    treeAdjWatchTiles();
    page.addEventListener('click', treeAdjResetClick, true); // <Jun Kai/> before his own onclick
    page.addEventListener('input', treeAdjTwin); // <Jun Kai/>
    page.addEventListener('change', treeAdjTwin); // <Jun Kai/>
    page.addEventListener('input', treeAdjChangedSoon);
    page.addEventListener('change', treeAdjChangedSoon);
    page.addEventListener('click', (event) => {
        treeAdjChangedSoon();
        // after one of his save buttons, read what the server now has
        const button = event.target.closest('button[onclick]');
        if (button && /^(save|select|upload|revert|reset|use|delete|turnOn)[A-Z]/.test(button.getAttribute('onclick').trim())) {
            window.setTimeout(treeAdjReadSaved, 1500);
            window.setTimeout(treeAdjReadSaved, 4000);
        }
    });
    if (typeof ResizeObserver === 'function') new ResizeObserver(treeAdjFit).observe(treeAdjEl('treeadj-screen'));
    window.addEventListener('resize', treeAdjFit);
    // the page opens and closes through its "active" class (navigation.js showPage)
    const follow = () => (page.classList.contains('active') ? treeAdjOpen() : treeAdjClose());
    new MutationObserver(follow).observe(page, { attributes: true, attributeFilter: ['class'] });
    follow();
});
// <Jun Kai end>

// <Jun Kai start> The Tree Animation Demo and "Open the tree" each open one tab and use it again: pressing the link
// again brings that tab to the front without loading the tree again (a new tab counts 0 to 18 once more). A tab that
// shows another tree (2D or 3D) is moved to the one asked for; the demo tab keeps the tree chosen in it.
function treeOpenInOneTab(event) {
    const link = event.target.closest && event.target.closest('a[data-tree-tab]');
    if (!link || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    let tab = null;
    try { tab = window.open('', link.dataset.treeTab); } catch { tab = null; }
    if (!tab) return; // pop-ups blocked: the link opens a new tab as usual
    event.preventDefault();
    const want = new URL(link.href, window.location.href);
    let now = '';
    try { now = tab.location.href; } catch { now = ''; } // another site in that tab
    const open = now && now !== 'about:blank';
    // the same address as last time counts as the same tree too: the server may have moved the tab on (for example
    // /3dTree to /tree while 2D is the saved choice), and pressing again must not load it again
    const same = open && (new URL(now).pathname.toLowerCase() === want.pathname.toLowerCase() || treeTabAsked[link.dataset.treeTab] === want.href);
    if (!same) tab.location.href = want.href;
    treeTabAsked[link.dataset.treeTab] = want.href;
    tab.focus();
}
const treeTabAsked = {};
document.addEventListener('click', treeOpenInOneTab);
// <Jun Kai end>
