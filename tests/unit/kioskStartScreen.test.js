// Owner: Role 3, Jun Kai.
// Unit tests for two things in the kiosk page's settings script (frontend/feedback/js/config.js):
// 1. the title and subtitle of the admin page's Start Screen Text stay on the start page after the language code
//    writes the standard text again (they used to be wiped 100 ms after the page loaded, so they never showed);
// 2. the admin page's small preview of the start page: only a page inside a frame with ?preview=1 is a preview, and
//    only a preview takes values that are not saved yet.
// The script runs here in a small stand-in for the browser page (no browser). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'feedback', 'js', 'config.js'), 'utf8');
const STANDARD = {
    en: { 'form-landing-title': "Let's turn your ideas into reality", 'form-landing-subtitle': 'Share your thoughts.' },
    ms: { 'form-landing-title': 'Mari jadikan idea anda satu kenyataan', 'form-landing-subtitle': 'Kongsi pendapat anda.' },
};

// What config.js needs from the page and from the other kiosk scripts.
// texts: what setText wrote; shown: the display of each start page; saved: what GET /api/feedback/form-ui answers.
function kioskPage({ language = 'en', search = '', framed = false, saved = {} } = {}) {
    const texts = {};
    const shown = {};
    const classes = [];
    const bearPages = [];
    const page = {
        texts, shown, classes, bearPages,
        activeFlowPageId: null,
        updateRpBearCompanion: (pageId) => bearPages.push(pageId),
        currentLanguage: language,
        kioskParameters: {},
        kioskParametersLoadPromise: Promise.resolve(),
        URLSearchParams,
        console: { error() {}, warn() {}, log() {} },
        setText: (id, value) => { texts[id] = value; },
        fetch: async () => ({ ok: true, json: async () => saved }),
        document: {
            documentElement: { style: { setProperty() {} }, classList: { add: (name) => classes.push(name) } },
            getElementById: (id) => (id.startsWith('land-page-') ? { style: { set display(value) { shown[id] = value; } } } : null),
            querySelector: () => null,
            querySelectorAll: () => [],
        },
        // the other kiosk scripts
        buildPledgeDropdown() {},
        getConfiguredBadgeLeafStyles: () => ({ leafScale: 1 }),
        setBeautyFilterSetting() {},
        updateBeautyFilterSettings() {},
        BEAUTY_FILTER_PRESETS: {},
    };
    page.window = { location: { search } };
    page.window.self = page.window;
    page.window.top = framed ? {} : page.window;
    // language.js applyTranslations: the standard text of the language first, then applyParameterOverrides()
    page.applyTranslations = () => {
        Object.assign(texts, STANDARD[page.currentLanguage]);
        page.applyParameterOverrides();
    };
    vm.createContext(page);
    vm.runInContext(SCRIPT, page);
    return page;
}

const SAVED = { landingTitle: 'Welcome to the open house', landingSubtitle: 'One minute of your time.', showLandingPageQRCode: true };

test('the saved start screen title and subtitle stay after the language code writes its standard text again', async () => {
    const page = kioskPage({ saved: SAVED });
    await page.applyFormUIConfig();
    assert.equal(page.texts['form-landing-title'], 'Welcome to the open house');
    page.applyTranslations(); // what the kiosk page does 100 ms after it loads
    assert.equal(page.texts['form-landing-title'], 'Welcome to the open house');
    assert.equal(page.texts['form-landing-subtitle'], 'One minute of your time.');
    assert.ok(page.classes.includes('kiosk-settings-applied'));
    assert.deepEqual(page.bearPages, ['landing-page']);
});

test('the saved title shows in English only: another language keeps its translation, and English gets it back', async () => {
    const page = kioskPage({ saved: SAVED });
    await page.applyFormUIConfig();
    page.currentLanguage = 'ms';
    page.applyTranslations();
    assert.equal(page.texts['form-landing-title'], STANDARD.ms['form-landing-title']);
    page.currentLanguage = 'en';
    page.applyTranslations();
    assert.equal(page.texts['form-landing-title'], 'Welcome to the open house');
});

test("an empty saved title or subtitle leaves the kiosk's own text", async () => {
    const page = kioskPage({ saved: { landingTitle: '', landingSubtitle: '', showLandingPageQRCode: false } });
    await page.applyFormUIConfig();
    page.applyTranslations();
    assert.equal(page.texts['form-landing-title'], STANDARD.en['form-landing-title']);
    assert.equal(page.texts['form-landing-subtitle'], STANDARD.en['form-landing-subtitle']);
});

test('the QR setting picks the start page with or without the QR code', async () => {
    const withQr = kioskPage({ saved: SAVED });
    await withQr.applyFormUIConfig();
    assert.deepEqual(withQr.shown, { 'land-page-qrcode': 'block', 'land-page-no-qrcode': 'none' });
    const without = kioskPage({ saved: { showLandingPageQRCode: false } });
    await without.applyFormUIConfig();
    assert.deepEqual(without.shown, { 'land-page-qrcode': 'none', 'land-page-no-qrcode': 'block' });
});

test('only a page inside a frame with ?preview=1 is a preview', () => {
    assert.equal(kioskPage({ search: '?preview=1', framed: true }).isKioskPreview(), true);
    assert.equal(kioskPage({ search: '?preview=1', framed: false }).isKioskPreview(), false, 'a tablet that opens the address is a normal kiosk');
    assert.equal(kioskPage({ search: '', framed: true }).isKioskPreview(), false);
    assert.equal(kioskPage({ search: '?preview=0', framed: true }).isKioskPreview(), false);
});

test('a normal kiosk page takes no unsaved values', async () => {
    const page = kioskPage({ search: '?preview=1', framed: false, saved: SAVED });
    await page.applyFormUIConfig();
    assert.equal(await page.showKioskPreviewDraft({ landingTitle: 'Not saved', showLandingPageQRCode: false }), false);
    page.applyTranslations();
    assert.equal(page.texts['form-landing-title'], 'Welcome to the open house');
    assert.equal(page.shown['land-page-qrcode'], 'block');
});

test('a preview shows the values that are not saved yet, and an emptied title goes back to the own text', async () => {
    const page = kioskPage({ search: '?preview=1', framed: true, saved: SAVED });
    const read = page.applyFormUIConfig();
    // handed over before the page has read its saved settings: the unsaved values still win
    const sent = page.showKioskPreviewDraft({ landingTitle: 'Not saved yet', showLandingPageQRCode: false, layout: { landingPanelWidth: 800 } });
    await read;
    assert.equal(await sent, true);
    assert.deepEqual(page.bearPages, []);
    assert.equal(page.texts['form-landing-title'], 'Not saved yet');
    assert.equal(page.texts['form-landing-subtitle'], 'One minute of your time.', 'a part that is left out stays as saved');
    assert.equal(page.shown['land-page-qrcode'], 'none');
    assert.equal(page.kioskParameters.layoutSettings.landingPanelWidth, 800);

    await page.showKioskPreviewDraft({ landingTitle: '' });
    assert.equal(page.texts['form-landing-title'], STANDARD.en['form-landing-title']);
});
test('a late settings response does not reopen the landing page during feedback', async () => {
    const page = kioskPage({ saved: SAVED });
    const read = page.applyFormUIConfig();
    page.activeFlowPageId = 'feedback-page';
    await read;
    assert.deepEqual(page.shown, {});
    assert.deepEqual(page.bearPages, []);
});
// <Jun Kai end>
