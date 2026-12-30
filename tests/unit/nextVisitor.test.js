// Owner: Role 3, Jun Kai.
// Unit tests for frontend/feedback/js/nextVisitor.js: nothing of one visitor of the kiosk page reaches the next one.
// The page's own scripts run here on a small stand in for the page (no browser), with a clock that the test moves.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const JS = path.join(__dirname, '..', '..', 'frontend', 'feedback', 'js');
const SCRIPTS = ['core', 'lostFound', 'flowPages', 'faceDetect', 'faceFilters', 'inactivity', 'questions', 'submit', 'photo', 'overlays', 'navigation', 'backNavigation', 'config', 'language', 'nextVisitor'];
const settle = async () => { for (let i = 0; i < 30; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

function openPage({ settings = {}, frames = [['nature', 'Nature Theme'], ['ocean', 'Ocean Theme']], random = () => 0.5, language = 'en', slow = null, crypto, kept = {} } = {}) {
    const elements = new Map();
    const listeners = {}, documentListeners = {};
    const makeElement = (id) => {
        const classes = new Set();
        const element = {
            id, value: '', textContent: '', innerHTML: '', src: '', disabled: false, hidden: false, files: [], style: {}, dataset: {}, width: 640, height: 480, className: '',
            classList: { add: (...names) => names.forEach((name) => classes.add(name)), remove: (...names) => names.forEach((name) => classes.delete(name)), contains: (name) => classes.has(name),
                toggle: (name, on = !classes.has(name)) => { if (on) classes.add(name); else classes.delete(name); } },
            addEventListener() {}, setAttribute() {}, scrollIntoView() {}, focus() {}, reset() {}, querySelector: () => null, querySelectorAll: () => [], appendChild() {}, children: [], append: (...parts) => element.children.push(...parts), remove() {}, replaceWith: (other) => elements.set(id, other), cloneNode: () => Object.assign(makeElement(id), { src: element.src }),
            drawn: [], getContext: () => ({ clearRect() {}, fillRect() {}, drawImage: (picture) => element.drawn.push(picture.src) }), toDataURL: () => `framed ${element.drawn.join(' in ')}`, removeAttribute: (name) => { element[name] = ''; }, replaceChildren: () => { element.textContent = ''; element.innerHTML = ''; }
        };
        return element;
    };
    const get = (id) => { if (!elements.has(id)) elements.set(id, makeElement(id)); return elements.get(id); };
    // what the page looks up by a selector
    const lists = { form: [], hidden: [get('q1'), get('pledge-topic')], texts: [], selected: [], frames: [], groups: [] };
    const field = (id) => get(id);
    lists.form.push(Object.assign(makeElement('details-form'), { reset() { field('user-name').value = ''; field('user-email').value = ''; } }));
    const document = {
        body: makeElement('body'), documentElement: Object.assign(makeElement('html'), { style: { setProperty() {} } }), addEventListener: (type, work, first) => { documentListeners[type] = work; page.hearsFirst = first; }, getElementById: get, createElement: (tag) => makeElement(tag),
        querySelector: (selector) => (selector === '#questions-container .question-group' ? lists.groups[0] || null : get(selector)),
        querySelectorAll: (selector) => {
            if (selector.startsWith('form')) return selector.includes('#photo-input') ? [...lists.form, get('photo-input')] : lists.form;
            if (selector.startsWith('#questions-container input')) return lists.hidden.slice(0, selector.includes('#pledge-topic') ? 2 : 1);
            if (selector.startsWith('#pledge-preview-category, ')) return selector.split(', ').map((part) => get(part.replace('#', '')));
            if (selector === '.selected') return lists.selected.concat(lists.frames).filter((element) => element.classList.contains('selected'));
            if (selector === '.theme-option') return lists.frames;
            if (selector === '.field-error, .form-alert') return [get('upload-form-alert'), get('photo-form-alert')];
            if (selector.includes('[data-text-target')) return [get(selector.slice(1, selector.indexOf(',')))]; // setText()
            return [];
        }
    };
    const timers = new Map();
    const clock = { now: 1000000, next: 1 };
    const later = (work, ms = 0, every = null) => { timers.set(clock.next, { at: clock.now + ms, work, every }); return clock.next++; };
    const requests = [];
    const page = { get, lists, clock, requests, kept, answer: async () => ({}), camera: async () => { throw new Error('no camera in this test'); }, face: { box: { x: 1, y: 1, width: 5, height: 5 } } };
    const context = vm.createContext({
        document, crypto, console: { log() {}, warn() {}, error() {}, debug() {} }, URLSearchParams, AbortController, AbortSignal: { timeout: (ms) => ({ ms }) },
        navigator: { mediaDevices: { getUserMedia: (wanted) => page.camera(wanted) } }, location: { search: '' },
        localStorage: { getItem: (key) => (key === 'kioskLanguage' ? language : null), setItem() {} },
        sessionStorage: { getItem: (key) => (key in page.kept ? page.kept[key] : null), setItem: (key, text) => { page.kept[key] = text; }, removeItem: (key) => { delete page.kept[key]; } }, performance: { now: () => clock.now - 1000000 },
        Date: class extends Date { constructor(...given) { super(...(given.length ? given : [clock.now])); } static now() { return clock.now; } },
        Math: Object.assign(Object.create(Math), { random }),
        setTimeout: (work, ms) => later(work, ms), setInterval: (work, ms) => later(work, ms, ms), clearTimeout: (id) => timers.delete(id), clearInterval: (id) => timers.delete(id), requestAnimationFrame: () => 0, cancelAnimationFrame() {},
        fetch: (url, options) => { requests.push({ url, options, at: clock.now }); return page.answer(url, options); },
        FileReader: class { readAsDataURL(file) { const read = (bad) => (bad ? this.onerror() : this.onload({ target: { result: file.data } })); if (page.reading) page.reading.push(read); else read(); } },
        // a picture is loaded at once, or when the test says so (page.pictures)
        Image: class { set src(src) { this.source = src; const picture = { src, load: () => this.onload(), fail: () => this.onerror() }; if (page.pictures) page.pictures.push(picture); else setImmediate(picture.load); } get src() { return this.source; } },
        // the parts of the page that only draw
        ...Object.fromEntries(['updateRpBearCompanion', 'loadLandingVisitorCount', 'cheerRpBear', 'nudgeRpBear', 'setRpBearSpeech', 'setRpBearMood', 'updateProgressIndicator', 'clearFlowSlideClasses',
            'buildPledgeDropdown', 'initializeProgressIndicators', 'updatePledgeCoach'].map((name) => [name, () => {}])), getPledgePresets: () => [], resetBackgroundSelection: () => { page.background = 'none'; },
        waitForBackgroundIfNeeded: async () => {}, getBackgroundCompositeCanvas: () => null, getVisibleFlowPageId: () => null, shouldSkipFlowSlideTransition: () => true, getFlowPageOrderIndex: () => 0, BACKGROUND_IN_BOOMERANG: true
    });
    context.window = context;
    context.getComputedStyle = (element) => ({ display: element.style.display || 'block' });
    context.self = context; context.top = context;
    context.addEventListener = (type, work) => { listeners[type] = work; };
    get('#feedback-page .consent-button').innerHTML = 'Continue to Pledge';
    const run = (code) => vm.runInContext(code, context);
    // `slow` names a step of the page that waits until the test lets it go on, from the moment page.holding is set
    page.held = [];
    context.holdStep = (step, given) => (page.holding ? new Promise((resolve, reject) => page.held.push({ go: () => step(...given).then(resolve, reject), fail: () => reject(new Error('too late')) })) : step(...given));
    for (const name of SCRIPTS) {
        if (name === 'nextVisitor' && slow) run(`{ const step = ${slow}; ${slow} = (...given) => holdStep(step, given); }`);
        run(fs.readFileSync(path.join(JS, `${name}.js`), 'utf8'));
    }
    page.context = context;
    page.run = run;
    page.event = (type, event) => listeners[type](event);
    page.documentEvent = (type, event) => documentListeners[type]?.(event);
    page.intervals = () => [...timers.values()].filter((timer) => timer.every !== null).length;
    context.given = page;
    run(`kioskParameters = given.settings; applyTranslations = () => {}; faceDetectionReady = true;
        detectFaceInCurrentFrameNow = async () => given.face; loadImageElement = async (src) => ({ src }); createBeautyFilteredPhotoDataUrl = (image) => image.src; captureVideoFrameDataUrl = () => 'a camera picture'; updatePreviewWithCutout = () => {};
        faceapi = { TinyFaceDetectorOptions: class {}, detectSingleFace: async () => (typeof given.face === 'function' ? given.face() : given.face) };`);
    page.settings = settings;
    run('kioskParameters = given.settings');
    Object.assign(get('video'), { readyState: 4, videoWidth: 640, videoHeight: 480, srcObject: null });
    // the photo frames the way loadOverlayOptions() builds them
    page.frames = Object.fromEntries(frames.map(([id, name]) => [id, { desktop_filename: `${id}.png`, mobile_filename: `${id}.png`, display_name: name }]));
    run('overlayData = given.frames');
    for (const [id, name] of frames) {
        const frame = Object.assign(makeElement(id), { dataset: { themeId: id }, querySelector: () => ({ textContent: name }) });
        frame.onclick = () => { context.given.picked = [id, frame]; run('selectTheme(given.picked[0], given.picked[1])'); };
        lists.frames.push(frame);
    }
    // moves the clock and lets everything that is due run, in its order
    page.pass = async (ms) => {
        const until = clock.now + ms;
        for (;;) {
            await settle();
            const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            const [id, timer] = due;
            clock.now = timer.at;
            if (timer.every === null) timers.delete(id); else timer.at += timer.every;
            timer.work();
        }
        clock.now = until;
        await settle();
    };
    page.shown = () => run('activeFlowPageId') || 'start';
    page.noFilter = run("FACE_ACCESSORY_OPTIONS.find((option) => option.id === 'none').label");
    page.camera1 = () => { const track = { readyState: 'live', stop() { track.readyState = 'ended'; } }; return { track, getTracks: () => [track] }; };
    return page;
}

// Visitor A does everything. Each value is one a visitor can really leave in the page.
function visitorA(page) {
    page.get('user-name').value = 'Visitor A'; page.get('user-email').value = 'a@example.com';
    page.get('q1').value = '1'; page.get('pledge-topic').value = 'climate-change';
    const rating = page.get('rating button'); rating.classList.add('selected'); page.lists.selected.push(rating);
    page.run(`userData.name = 'Visitor A'; userData.email = 'a@example.com'; userData.answers = { 1: '1' }; userData.pledge = 'A pledge'; userData.photoId = 'a.png'; photoData = 'photo of A'; captureMode = 'boomerang';
        boomerangFrames = ['1', '2']; selectedFaceAccessory = 'rp-tie'; userData.selectedFaceAccessory = 'rp-tie'; setBeautyFilterSetting('strong'); toggleMirror(); document.getElementById('video').srcObject = 'the last picture'; restorableBoomerangFrames = ['1', '2']; updateCaptureModeButtons(); updateFaceAccessoryButtons();
        showFormAlert('upload-form-alert', 'No face detected.');`);
    page.background = 'beach';
    page.run("openLostFoundModal(); lostFoundPhotoDataUrl = 'photo of an item'; closeLostFoundModal()");
    page.lists.frames[1].onclick();
    page.get('photo-input').value = 'a.jpg'; page.get('photo-preview').style.display = 'block'; page.get('uploaded-photo-preview').src = 'photo of A'; page.get('upload-continue-btn').disabled = false;
    page.get('preview-photo').src = 'photo of A'; page.get('celebration-photo').src = 'photo of A'; page.get('keepsake-download-btn').hidden = false; page.get('keepsake-download-btn').dataset.downloadUrl = '/uploads/a.png';
    for (const id of ['pledge-preview-text', 'confirm-name', 'confirm-email', 'confirm-pledge', 'confirm-questions', 'confirm-theme', 'passport-title', 'thankyou-message', 'visitor-milestone-panel', 'passport-recent-visits', 'passport-collected-badges', 'passport-summary']) page.get(id).textContent = 'Visitor A';
}

// everything of visitor A that can still be found, by name
function leftOf(page) {
    const value = (code) => page.run(code);
    const facts = {
        name: page.get('user-name').value, email: page.get('user-email').value, rating: page.get('q1').value, topic: page.get('pledge-topic').value,
        ratingButton: page.get('rating button').classList.contains('selected'), data: Object.keys(value('userData')).filter((key) => !['selectedFaceAccessory', 'beautyFilterStrength'].includes(key)).join(),
        photo: value('photoData'), mode: value('captureMode') !== 'photo', modeButton: page.get('capture-photo-text').textContent !== 'Capture Photo', frames: value('boomerangFrames.length'), restorable: value('restorableBoomerangFrames.length'), filter: value('selectedFaceAccessory') !== 'none' || value('userData.selectedFaceAccessory') !== 'none',
        filterLabel: page.get('face-filter-active').textContent !== page.noFilter, background: page.background !== 'none', lostFound: Object.keys(page.kept).join(), lostFoundPhoto: value('lostFoundPhotoDataUrl'), alert: page.get('upload-form-alert').textContent,
        beauty: value('beautyFilterStrength') !== 'medium' || value('userData.beautyFilterStrength') !== 'medium', mirror: value('isMirrored'), theme: value('selectedTheme') !== 'nature', frameLit: page.lists.frames[1].classList.contains('selected') || !page.lists.frames[0].classList.contains('selected'),
        file: page.get('photo-input').value, preview: page.get('photo-preview').style.display !== 'none', previewPicture: page.get('uploaded-photo-preview').src, continueOn: !page.get('upload-continue-btn').disabled, stylePicture: page.get('preview-photo').src,
        keepsake: page.get('celebration-photo').src, download: page.get('keepsake-download-btn').dataset.downloadUrl, video: page.get('video').srcObject, canvas: page.get('photo-canvas').width,
        texts: ['pledge-preview-text', 'confirm-name', 'confirm-email', 'confirm-pledge', 'confirm-questions', 'confirm-theme', 'passport-title', 'thankyou-message', 'visitor-milestone-panel', 'passport-recent-visits', 'passport-collected-badges', 'passport-summary'].filter((id) => page.get(id).textContent).join()
    };
    return Object.fromEntries(Object.entries(facts).filter(([, fact]) => fact));
}

const WAYS_BACK = ['submitAnother()', 'goHomeFromFeedbackForm()', 'returnToLandingPage()', 'goBackToConsent()', 'goBackToLanding()'];
for (const way of WAYS_BACK) {
    test(`${way}: the next visitor finds nothing of the visitor before`, () => {
        const page = openPage();
        page.run("showFlowPage('thankyou-page')");
        visitorA(page);
        assert.ok(Object.keys(leftOf(page)).length >= 22, `visitor A left ${Object.keys(leftOf(page)).length} things: ${Object.keys(leftOf(page))}`);
        page.run(way);
        assert.deepEqual(leftOf(page), {});
        assert.equal(page.shown(), 'start');
    });
}

test('every way back starts with the photo frame of the settings, on the screen and for the save', () => {
    for (const way of WAYS_BACK) {
        const page = openPage({ settings: { visualAssets: { defaultOverlayTheme: 'ocean' } } });
        page.run("showFlowPage('style-page')");
        page.lists.frames[0].onclick();
        page.run(way);
        assert.equal(page.run('selectedTheme'), 'ocean', way);
        assert.equal(page.lists.frames[1].classList.contains('selected'), true, way);
    }
});

test('a preview that is drawn late goes into a picture that is no longer on the page', () => {
    const page = openPage();
    const before = page.get('preview-photo');
    page.run('submitAnother()');
    before.src = 'photo of A';
    assert.equal(page.get('preview-photo').src, '');
});

test('every text that says who was here is emptied, and so is what the face check said', () => {
    const page = openPage();
    const texts = ['pledge-preview-category', 'pledge-preview-text', 'pledge-preview-focus', 'confirm-pledge', 'confirm-name', 'confirm-email', 'confirm-questions', 'confirm-theme', 'thankyou-message', 'visitor-milestone-panel', 'celebration-badge-name',
        'celebration-keepsake-copy', 'celebration-tree-leaves', 'passport-title', 'journey-passport small', 'passport-summary', 'passport-collected-badges', 'passport-recent-visits'];
    for (const id of [...texts, 'upload-face-detection-status']) page.get(id).textContent = 'of A';
    page.run('submitAnother()');
    assert.deepEqual(texts.filter((id) => page.get(id).textContent), []);
    assert.equal(page.get('upload-face-detection-status').textContent, 'Upload a photo to run face detection.');
});

test('Back inside the steps keeps everything of the visitor who is still here', () => {
    for (const [from, way, to] of [['feedback-page', 'goBackToDetails()', 'details-page'], ['pledge-page', 'goBackToFeedback()', 'feedback-page'], ['file-upload-page', 'goBackToPledge()', 'pledge-page'], ['style-page', "showFlowPage('confirmation-page')", 'confirmation-page'], ['confirmation-page', 'goBackToStyle()', 'style-page']]) {
        const page = openPage();
        page.run(`showFlowPage('${from}')`);
        visitorA(page);
        const before = JSON.stringify(leftOf(page));
        page.run(way);
        assert.equal(page.shown(), to);
        assert.equal(JSON.stringify(leftOf(page)), before);
    }
});

test('a Lost & Found report in the middle of a visit takes nothing out of the sign off', async () => {
    const page = openPage();
    page.run("showFlowPage('pledge-page')");
    visitorA(page);
    const { lostFound, lostFoundPhoto, ...before } = leftOf(page);
    assert.deepEqual([lostFound, lostFoundPhoto], ['rpLostFoundFeedbackProgress', 'photo of an item']);
    for (const id of ['lost-found-item', 'lost-found-location', 'lost-found-contact']) page.get(id).value = 'a bottle';
    page.answer = async () => ({ ok: true, text: async () => JSON.stringify({ success: true, trackingCode: 'LF1' }) });
    page.run('openLostFoundModal(); submitLostFoundReport({ preventDefault() {} })');
    await settle();
    page.run('closeLostFoundModal()');
    assert.match(page.get('lost-found-status').textContent, /LF1/);
    const after = leftOf(page);
    assert.equal(after.lostFoundPhoto, undefined); // the report took its own photo with it
    delete after.lostFound;
    assert.deepEqual(after, before);
});

test('the next visitor starts with the photo frame and the beauty filter of the settings', () => {
    const page = openPage({ settings: { visualAssets: { defaultOverlayTheme: 'ocean' }, photoSettings: { beautyFilterStrength: 'light' } } });
    page.lists.frames[0].onclick();
    page.run("setBeautyFilterSetting('strong'); submitAnother()");
    assert.equal(page.run('selectedTheme'), 'ocean');
    assert.equal(page.get('selected-overlay').src, 'ocean.png');
    assert.equal(page.get('selected-overlay-name').textContent, 'Ocean Theme');
    assert.equal(page.run('beautyFilterStrength'), 'light');
});

test('a beauty filter that the settings switch off stays off for the next visitor', () => {
    for (const [photoSettings, featureFlags, on] of [[{ beautyFilterEnabled: false }, {}, false], [{}, { beautyFilterEnabled: false }, false], [{}, {}, true], [{ beautyFilterStrength: 'not a strength' }, {}, true]]) {
        const page = openPage({ settings: { photoSettings, featureFlags } });
        page.run("setBeautyFilterSetting('strong'); submitAnother()");
        assert.deepEqual([page.run('beautyFilterEnabled'), page.run('beautyFilterStrength')], [on, 'medium']);
    }
});

test('two photo frames with the same name are told apart, in the list as the page builds it', async () => {
    for (const [wanted, first] of [['second', 'second'], ['gone', 'first'], [undefined, 'first']]) {
        const page = openPage({ frames: [], settings: { visualAssets: { defaultOverlayTheme: wanted } } });
        const overlays = ['first', 'second'].map((id) => ({ theme_id: id, display_name: 'RP Theme', desktop_filename: `${id}.png`, mobile_filename: `${id}.png` }));
        page.answer = async () => ({ ok: true, json: async () => ({ success: true, overlays }) });
        page.get('overlay-options').appendChild = (frame) => page.lists.frames.push(frame);
        page.run('kioskParametersLoadPromise = null; buildThemeThumbnail = () => ""; loadOverlayOptions()');
        await page.pass(200);
        assert.equal(page.run('selectedTheme'), first);
        page.lists.frames[wanted === 'second' ? 0 : 1].onclick();
        page.run('submitAnother()');
        assert.equal(page.run('selectedTheme'), first);
    }
});

test('a frame named with a number is found too, although such a name moves to the front of the list', () => {
    const page = openPage({ frames: [['nature', 'Nature Theme'], ['2026', 'Year Theme']], settings: { visualAssets: { defaultOverlayTheme: 'nature' } } });
    page.lists.frames[1].onclick();
    page.run('submitAnother()');
    assert.equal(page.run('selectedTheme'), 'nature');
});

test('without any photo frame the page still goes back to the start', () => {
    const page = openPage({ frames: [] });
    page.run("showFlowPage('style-page'); submitAnother()");
    assert.equal(page.shown(), 'start');
    assert.equal(page.run('selectedTheme'), 'nature');
});

test('the browser is told not to fill in the forms again', () => {
    const page = openPage();
    assert.deepEqual([page.lists.form[0].autocomplete, page.get('photo-input').autocomplete], ['off', 'off']);
});

test('Back from the pledge board: the thank you page of the visitor before does not come back', () => {
    const page = openPage();
    page.run("showFlowPage('thankyou-page')");
    visitorA(page);
    page.event('pageshow', { persisted: false });
    assert.equal(page.shown(), 'thankyou-page');
    page.event('pageshow', { persisted: true });
    assert.equal(page.shown(), 'start');
    assert.deepEqual(leftOf(page), {});
});

test('a page that comes back in the middle of a visit keeps the visit and starts its idle time again', async () => {
    const page = openPage();
    page.run("showFlowPage('pledge-page')");
    visitorA(page);
    const before = JSON.stringify(leftOf(page));
    page.run('clearTimeout(inactivityTimer); clearTimeout(idleWarningTimer)'); // events.js stops them when the page is left
    page.event('pageshow', { persisted: true });
    assert.equal(JSON.stringify(leftOf(page)), before);
    await page.pass(10 * 60000);
    assert.equal(page.shown(), 'start');
});

// ---------------------------------------------------------------- the thank you page
test('the thank you page warns after 9 and a half minutes and goes back to the start after 10', async () => {
    const page = openPage();
    page.run("showFlowPage('thankyou-page')");
    visitorA(page);
    page.run('signOffSent({})');
    await page.pass(9.5 * 60000 - 1);
    assert.notEqual(page.get('idle-timeout-modal').style.display, 'flex');
    await page.pass(1);
    assert.equal(page.get('idle-timeout-modal').style.display, 'flex');
    assert.equal(page.shown(), 'thankyou-page');
    await page.pass(30000);
    assert.equal(page.shown(), 'start');
    assert.equal(page.get('idle-timeout-modal').style.display, 'none');
    assert.deepEqual(leftOf(page), {});
});

test('a touch starts the idle time of the thank you page again', async () => {
    const page = openPage();
    page.run("showFlowPage('thankyou-page'); signOffSent({})");
    await page.pass(9 * 60000);
    page.run('resetInactivityTimer()');
    await page.pass(9 * 60000);
    assert.equal(page.shown(), 'thankyou-page');
    await page.pass(60000);
    assert.equal(page.shown(), 'start');
});

test('the visitor passport that comes late is not shown to the next visitor', async () => {
    const page = openPage();
    page.answer = async () => ({ ok: true, json: async () => ({ success: true, passport: { holderName: 'Visitor A' } }) });
    page.run("showFlowPage('thankyou-page'); userData.email = 'a@example.com'; refreshVisitorPassportHistory({})");
    page.run('submitAnother()');
    await page.pass(3000);
    assert.equal(page.requests.filter((request) => request.url.endsWith('visitor-passport')).length, 1);
    assert.equal(page.get('passport-title').textContent, '');
    page.run("showFlowPage('thankyou-page'); userData.email = 'b@example.com'; refreshVisitorPassportHistory({})");
    await page.pass(3000);
    assert.match(page.get('passport-title').textContent, /Visitor A/); // the same answer is shown to the visitor who asked for it
});

test('the thank you page speaks of a photo only when the email has one, and of an email only when one is sent', () => {
    for (const [photo, emailQueued, title, notice] of [["photoId: 'a.png'", true, '', ''], ["processedPhotoId: 'a.png'", true, '', ''], ['', true, 'none', ''], ["photoId: 'a.png'", false, '', 'none'], ['', false, 'none', 'none']]) {
        const page = openPage();
        page.run(`userData = { ${photo} }; signOffSent({ emailQueued: ${emailQueued} })`);
        assert.equal(page.get('email-sent-title').style.display, title, `photo "${photo}"`);
        assert.equal(page.get('.success-notice').style.display, notice, `email ${emailQueued}`);
    }
});

test('the email with the photo is announced in every language, not reported as sent', () => {
    const page = openPage();
    const ready = { en: 'will be sent to your email', ms: 'akan dihantar ke e-mel anda', zh: '将发送到您的电子邮件', ta: 'உங்கள் மின்னஞ்சலுக்கு அனுப்பப்படும்' };
    for (const [language, words] of Object.entries(ready)) {
        assert.ok(page.run(`translations.${language}.confirmEmailPhotoReady`).toLowerCase().includes(words), language); // the same words as on the last check
        assert.ok(page.run(`translations.${language}.emailSentTitle`).includes(words), language);
        assert.ok(page.run(`translations.${language}.emailSentTitle`).includes('RP'), language);
    }
});

test('a sign off that is saved starts the idle time of the thank you page, however long the save took', async () => {
    const page = openPage();
    page.answer = async (url) => (url.endsWith('/submit-feedback') && await new Promise((resolve) => { page.saved = resolve; }), { ok: true, json: async () => (url.endsWith('/submit-feedback') ? { success: true, data: { emailQueued: true } } : {}) });
    page.run("['setupBadgeReward', 'setupCelebrationMoment', 'setupVisitorMilestone', 'setupJourneyPassport'].forEach((name) => { window[name] = () => {}; }); showFlowPage('confirmation-page'); startInactivityTimer()");
    await page.pass(5 * 60000);
    page.run('finalSubmit()');
    await page.pass(2 * 60000);
    assert.equal(page.shown(), 'confirmation-page');
    page.saved();
    await settle();
    assert.equal(page.shown(), 'thankyou-page');
    await page.pass(9 * 60000);
    assert.equal(page.shown(), 'thankyou-page');
    await page.pass(60000);
    assert.equal(page.shown(), 'start');
});

test('a sign off that never got an answer ends with its visitor: the next one sends only the own one, by an own tap', async () => {
    for (const hangs of ['/save-photo', '/submit-feedback']) {
        for (const ends of ['answers', 'refuses', 'fails']) {
            const page = openPage();
            const ok = { ok: true, json: async () => ({ success: true, photoId: 'a photo', data: {} }) };
            let late = null;
            page.answer = (url) => (url.endsWith(hangs) && !late ? new Promise((resolve, reject) => { late = { answers: () => resolve(ok), refuses: () => resolve({ ok: true, json: async () => ({ success: false, message: 'no' }) }), fails: () => reject(new Error('gone')) }; }) : Promise.resolve(ok));
            const button = page.get('#confirmation-page .consent-button');
            button.innerHTML = 'Submit';
            const sent = () => page.requests.filter(({ url }) => url.endsWith('/submit-feedback')).map(({ options }) => JSON.parse(options.body).userData.name).join();
            page.run("['setupBadgeReward', 'setupCelebrationMoment', 'setupVisitorMilestone', 'setupJourneyPassport'].forEach((name) => { window[name] = () => {}; })");
            page.run("userData.name = 'Visitor A'; photoData = 'photo of A'; showFlowPage('confirmation-page'); finalSubmit()");
            await settle();
            const ofA = sent();
            page.run('returnToLandingPage()'); // "Reset Now" of the warning
            assert.deepEqual([button.innerHTML, button.disabled, page.run("document.body.classList.contains('submitting-feedback')")], ['Submit', false, false]);
            page.run("userData.name = 'Visitor B'; showFlowPage('confirmation-page')");
            late[ends]();
            await settle();
            assert.deepEqual([page.shown(), sent(), page.get('confirmation-form-alert').textContent], ['confirmation-page', ofA, ''], `${hangs} ${ends}`);
            page.run('finalSubmit()');
            await settle();
            assert.deepEqual([page.shown(), sent()], ['thankyou-page', [ofA, 'Visitor B'].filter(Boolean).join()], `${hangs} ${ends}`);
        }
    }
});

test('a sign off that gets no answer leaves the screen like every other page, with the name on it', async () => {
    for (const keepsGoing of [false, true]) {
        const page = openPage();
        const warning = () => page.get('idle-timeout-modal').style.display;
        page.answer = () => new Promise(() => {});
        page.run("userData.name = 'Visitor A'; showFlowPage('confirmation-page'); startInactivityTimer()");
        await page.pass(5 * 60000);
        page.run('finalSubmit()');
        await page.pass(9 * 60000);
        assert.deepEqual([page.shown(), warning()], ['confirmation-page', 'none']); // the time counts from Submit
        await page.pass(40000);
        assert.equal(warning(), 'flex');
        if (keepsGoing) {
            page.run('stayOnForm()');
            assert.equal(warning(), 'none');
            await page.pass(9 * 60000);
            assert.deepEqual([page.shown(), page.run('userData.name')], ['confirmation-page', 'Visitor A']);
            await page.pass(40000);
        }
        await page.pass(20000);
        assert.deepEqual([page.shown(), page.run('userData.name')], ['start', undefined]);
    }
});

test('a thank you page that cannot be drawn to its end still ends the sending and goes back by itself', async () => {
    const page = openPage();
    page.answer = async () => ({ ok: true, json: async () => ({ success: true, data: {} }) });
    page.run("setupBadgeReward = () => { throw new Error('odd answer'); }; showFlowPage('confirmation-page'); finalSubmit()");
    await settle();
    assert.deepEqual([page.shown(), page.run("document.body.classList.contains('submitting-feedback')"), page.get('#confirmation-page .consent-button').disabled], ['thankyou-page', false, false]);
    await page.pass(5 * 60000);
    page.run('resetInactivityTimer()'); // a touch
    await page.pass(9 * 60000);
    assert.equal(page.shown(), 'thankyou-page');
    await page.pass(60000);
    assert.equal(page.shown(), 'start');
});

test('once the sign off is saved, a part of the thank you page that fails is left out, and nothing asks to send it again', async () => {
    const PARTS = ['showFlowPage', 'setupBadgeReward', 'setupCelebrationMoment', 'setupVisitorMilestone', 'setupJourneyPassport', 'setupKeepsakeDownload', 'setRpBearMood', 'signOffSent'];
    const saves = (page) => page.requests.filter(({ url }) => url.endsWith('/submit-feedback')).map(({ options }) => JSON.parse(options.body).userData.name).join();
    for (const bad of [null, ...PARTS]) {
        for (const how of ['throw new Error("odd answer")', 'return Promise.reject(new Error("odd answer"))']) {
            const page = openPage(), button = page.get('#confirmation-page .consent-button');
            button.innerHTML = 'Submit';
            page.answer = async () => ({ ok: true, json: async () => ({ success: true, data: {} }) });
            // each part writes down that it ran. The bad one fails after the save only, as with an answer it cannot read
            page.ran = [];
            for (const name of PARTS) {
                page.run(`{ const step = ${name}; ${name} = (...given_) => { if (given.saving) { given.ran.push('${name}'); if ('${name}' === ${JSON.stringify(bad)}) { ${how} } } return ${['showFlowPage', 'signOffSent'].includes(name) ? 'step(...given_)' : 'undefined'}; }; }`);
            }
            page.run("userData.name = 'Visitor A'; showFlowPage('confirmation-page'); finalSubmit()");
            page.saving = true;
            await settle();
            const label = `${bad} ${how}`, opened = bad !== 'showFlowPage';
            assert.deepEqual([...new Set(page.ran)].sort(), [...PARTS].sort(), `${label}: every other part ran`);
            assert.deepEqual([page.get('confirmation-form-alert').textContent, page.shown()], ['', opened ? 'thankyou-page' : 'confirmation-page'], label);
            if (!opened) assert.deepEqual([button.disabled, button.innerHTML === 'Submit'], [true, false], 'the button of a sign off that is saved stays off');
            page.saving = false;
            page.run('finalSubmit()'); // a tap while the page slides away
            await settle();
            assert.equal(saves(page), 'Visitor A', `${label}: sent once`);
            // the page goes back to the start by itself, and the next visitor has a normal button
            await page.pass(10 * 60000 + 1000);
            assert.deepEqual([page.shown(), button.innerHTML, button.disabled, page.run("document.body.classList.contains('submitting-feedback')")], ['start', 'Submit', false, false], label);
            page.run("userData.name = 'Visitor B'; showFlowPage('confirmation-page'); finalSubmit()");
            await settle();
            assert.deepEqual([saves(page), page.shown()], ['Visitor A,Visitor B', 'thankyou-page'], label);
        }
    }
});

test('a sign off that is not saved gives the button back with its reason, as before', async () => {
    for (const [answer, reason] of [[{ success: false, message: 'The email is not right.' }, 'The email is not right.'], [{ success: false, errors: [{ message: 'one' }, { message: 'two' }] }, 'one\ntwo'], [null, 'the connection broke']]) {
        const page = openPage(), button = page.get('#confirmation-page .consent-button');
        button.innerHTML = 'Submit';
        page.answer = async (url) => { if (!answer && url.endsWith('/submit-feedback')) throw new Error('the connection broke'); return { ok: true, json: async () => answer || { success: true } }; };
        page.run("userData.name = 'Visitor A'; showFlowPage('confirmation-page'); finalSubmit()");
        await settle();
        assert.deepEqual([page.shown(), page.get('confirmation-form-alert').textContent, button.innerHTML, button.disabled], ['confirmation-page', reason, 'Submit', false]);
        page.answer = async () => ({ ok: true, json: async () => ({ success: true, data: {} }) });
        page.run("['setupCelebrationMoment', 'setupVisitorMilestone', 'setupJourneyPassport'].forEach((name) => { window[name] = () => {}; }); finalSubmit()");
        await settle();
        assert.equal(page.shown(), 'thankyou-page', 'and the next press sends it');
    }
});

test('the start page is there at once, also when the server does not answer, with or without the QR code as before', async () => {
    for (const [saved, shown, hidden] of [[true, 'land-page-qrcode', 'land-page-no-qrcode'], [false, 'land-page-no-qrcode', 'land-page-qrcode'], [null, 'land-page-no-qrcode', 'land-page-qrcode']]) {
        const page = openPage();
        page.answer = async () => { if (saved === null) throw new Error('no server'); return { ok: true, json: async () => ({ showLandingPageQRCode: saved }) }; };
        page.run('applyFormUIConfig()');
        await settle();
        for (const answer of [async () => { throw new Error('no server'); }, () => new Promise(() => {})]) {
            page.answer = answer;
            page.run("hideLandingPages(); showFlowPage('thankyou-page'); submitAnother()");
            await settle();
            assert.deepEqual([page.get(shown).style.display, page.get(hidden).style.display], ['block', 'none'], String(saved));
        }
    }
});

test('the closed screen ends the visit behind it, its camera too', async () => {
    const page = openPage();
    const camera = await atCamera(page);
    page.run("userData.name = 'Visitor A'");
    page.answer = async (url) => ({ ok: true, json: async () => (url === '/api/status' ? { online: true, open: false, startedAt: 'x' } : {}) });
    vm.runInContext(fs.readFileSync(path.join(JS, 'heartbeat.js'), 'utf8'), page.context, { filename: 'heartbeat.js' });
    await settle();
    assert.equal(camera.track.readyState, 'ended');
    assert.equal(page.run('userData.name'), undefined);
    assert.equal(page.shown(), 'start');
});

test('the closed screen at the start page clears nothing again and again, and the offline screen keeps the visit', async () => {
    for (const [open, screen] of [['start', 'closed'], ['pledge-page', 'offline']]) {
        const page = openPage();
        if (open !== 'start') page.run(`showFlowPage('${open}'); userData.name = 'Visitor A'`); else page.run('showLandingPages()');
        page.run('let cleared = 0; { const clear = clearVisitor; clearVisitor = () => { cleared += 1; clear(); }; }');
        let cover = null;
        page.context.document.body.appendChild = (element) => { cover = element; };
        page.answer = async (url) => { if (screen === 'offline') throw new Error('no server'); return { ok: true, json: async () => (url === '/api/status' ? { online: true, open: false, startedAt: 'x' } : {}) }; };
        vm.runInContext(fs.readFileSync(path.join(JS, 'heartbeat.js'), 'utf8'), page.context, { filename: 'heartbeat.js' });
        await page.pass(5 * 60000);
        assert.equal(cover?.dataset.kind, screen);
        assert.deepEqual([page.run('cleared'), page.shown(), page.run('userData.name')], [0, open, open === 'start' ? undefined : 'Visitor A']);
    }
});

test('the visitor number of the thank you page before does not come up on the one of the next visitor', async () => {
    const page = openPage();
    const waiting = [];
    page.wait = () => new Promise((resolve) => waiting.push(resolve));
    page.run("fetchCelebrationImpactSnapshot = () => given.wait(); showFlowPage('thankyou-page'); setupVisitorMilestone({ visitorNumber: 13 }); submitAnother(); showFlowPage('thankyou-page'); setupVisitorMilestone({ visitorNumber: 14 })");
    const text = () => page.get('visitor-milestone-panel').innerHTML;
    waiting[1]({ totalPledges: 5 });
    await settle();
    assert.match(text(), /#14!/);
    const own = text();
    waiting[0]({ totalPledges: 5 });
    await settle();
    assert.equal(text(), own);
});

// ---------------------------------------------------------------- the numbers of the thank you page
// A kiosk whose server counts like the real one: a sign off is counted before it is answered. `adds` is what one sign off adds.
const ADDRESS = { board: '/api/pledgeboard/pledges', leaves: '/api/tree', count: '/api/feedback/visitor-count' };
function countingKiosk({ visitors = 0, pledges = 0, month = 0, leaves = 0, adds = {}, number = (own) => own } = {}) {
    const page = openPage();
    const server = page.server = { visitors, pledges, month, leaves };
    page.save = (more = adds) => { for (const [what, by] of Object.entries({ visitors: 1, pledges: 1, month: 1, leaves: 1, ...more })) server[what] += by; return server.visitors; };
    const reads = {
        [ADDRESS.board]: () => ({ success: true, pledges: [...['1969-01-15', '1969-12-15', '1970-03-15'].map((day) => ({ created_at: day + 'T00:00:00.000Z' })), ...Array.from({ length: server.month }, () => ({ created_at: new Date(page.clock.now).toISOString() }))] }),
        [ADDRESS.leaves]: () => Array.from({ length: server.leaves }, (_, id) => ({ id, archived: id % 2 === 0 })),
        [ADDRESS.count]: () => ({ success: true, totalVisitors: server.visitors, totalPledges: server.pledges })
    };
    page.fault = () => null; // what a read gives instead: 'gone' (no connection), 'refused' (status 500) or an own answer
    page.wait = async () => {};
    page.answer = async (url) => {
        if (url.endsWith('/submit-feedback')) { const own = page.save(); return { ok: true, json: async () => ({ success: true, data: { visitorNumber: number(own) } }) }; }
        if (!reads[url]) return { ok: true, json: async () => ({}) };
        const fault = page.fault(url), body = fault === 'refused' ? { success: false, error: 'no database' } : fault && fault !== 'gone' ? fault : reads[url]();
        await page.wait(url);
        if (fault === 'gone') throw new Error('no connection');
        return { ok: fault !== 'refused', json: async () => body };
    };
    page.popups = [];
    page.get('celebration-moment').style.setProperty = () => {};
    page.run('document.body').appendChild = (popup) => page.popups.push(popup.innerHTML);
    page.run("['setupBadgeReward', 'setupJourneyPassport'].forEach((name) => { window[name] = () => {}; })");
    page.signOff = async (skipped = false) => { page.run(`userData.pledgeSkipped = ${skipped}; showFlowPage('confirmation-page'); finalSubmit()`); await settle(); assert.equal(page.shown(), 'thankyou-page'); };
    // "month / all / leaves", and the number and the sentence above them
    page.counters = () => ['month-pledges', 'total-pledges', 'tree-count'].map((id) => page.get(`celebration-${id}`).textContent).join(' / ');
    page.sentence = () => page.get('visitor-milestone-panel').innerHTML.replace(/<[^>]*>/g, ' ').split(' ').map((word) => word.trim()).filter(Boolean).join(' ').replace('Visitor milestone You are visitor ', '').replace('Thanks to you, our school has now ', '');
    return page;
}

test('the thank you page shows the numbers of the server, which has counted the visitor already', async () => {
    for (const [what, given, skipped, counters, sentence] of [
        ['the first visitor ever', {}, false, '1 / 1 / 1', '#1! reached 1 pledge.'],
        ['a later visitor', { visitors: 60, pledges: 40, month: 7, leaves: 30 }, false, '8 / 41 / 31', '#61! reached 41 pledges.'],
        ['the pledge before the 50th', { visitors: 48, pledges: 48, month: 48, leaves: 48 }, false, '49 / 49 / 49', '#49! reached 49 pledges.'],
        ['an archive that took old sign offs', { visitors: 1200, pledges: 1100, month: 3, leaves: 20 }, false, '4 / 1,101 / 21', '#1,201! crossed 1,100 pledges.'],
        ['no pledge made', { visitors: 60, pledges: 40, month: 7, leaves: 30, adds: { pledges: 0, month: 0 } }, true, '7 / 40 / 31', '#61! reached 40 pledges.'],
        ['a pledge that waits for approval', { visitors: 60, pledges: 40, month: 7, leaves: 30, adds: { month: 0 } }, false, '7 / 41 / 31', '#61! reached 41 pledges.'],
        ['a leaf that is kept away, on an empty tree', { adds: { month: 0, leaves: 0 } }, false, '0 / 1 / 0', '#1! reached 1 pledge.']
    ]) {
        const page = countingKiosk(given);
        await page.signOff(skipped);
        assert.deepEqual([page.counters(), page.sentence()], [counters, sentence], what);
        await page.pass(3000); // the second reading
        assert.deepEqual([page.counters(), page.sentence()], [counters, sentence], `${what}, after the second reading`);
    }
});

test('no number is made up while the answers are on their way or when they cannot be read', async () => {
    const before = { visitors: 60, pledges: 40, month: 7, leaves: 30 };
    const slow = countingKiosk(before);
    slow.wait = () => new Promise((resolve) => { setImmediate(() => slow.context.setTimeout(resolve, 1500)); });
    slow.run("['month-pledges', 'total-pledges', 'tree-count'].forEach((id) => { document.getElementById('celebration-' + id).textContent = '99'; })"); // of the visitor before
    await slow.signOff();
    assert.deepEqual([slow.counters(), slow.sentence()], ['-- / -- / --', '#61! reached -- pledges.']);
    await slow.pass(1500);
    assert.deepEqual([slow.counters(), slow.sentence()], ['8 / 41 / 31', '#61! reached 41 pledges.']);

    for (const fault of ['gone', 'refused']) {
        for (const [failing, counters, pledges] of [[Object.values(ADDRESS), '-- / -- / --', '--'], [[ADDRESS.board], '-- / 41 / 31', '41'], [[ADDRESS.leaves], '8 / 41 / --', '41'], [[ADDRESS.count], '8 / -- / 31', '--']]) {
            const page = countingKiosk(before);
            page.fault = (url) => (failing.includes(url) ? fault : null);
            await page.signOff();
            await page.pass(3000);
            assert.deepEqual([page.counters(), page.sentence()], [counters, `#61! reached ${pledges} pledges.`], `${fault} ${failing}`);
        }
    }
    // the total could not be counted by the server itself
    const uncounted = countingKiosk(before);
    uncounted.fault = (url) => (url === ADDRESS.count ? { success: true, totalVisitors: 61, totalPledges: null } : null);
    await uncounted.signOff();
    assert.deepEqual([uncounted.counters(), uncounted.sentence()], ['8 / -- / 31', '#61! reached -- pledges.']);
    // an answer that breaks the page's own counting
    const broken = countingKiosk(before);
    broken.fault = (url) => (url === ADDRESS.board ? { success: true, pledges: [null] } : null);
    await broken.signOff();
    assert.equal(broken.counters(), '-- / -- / --');
});

test('the second reading corrects the first one, up and down, and one that fails changes nothing', async () => {
    const page = countingKiosk({ visitors: 60, pledges: 40, month: 7, leaves: 30 });
    await page.signOff();
    page.save({ month: 0 }); // another visitor, whose pledge waits
    page.server.month = 0; // staff take the pledges off the board
    await page.pass(3000);
    assert.deepEqual([page.counters(), page.sentence()], ['0 / 42 / 32', '#61! reached 42 pledges.']);

    const back = countingKiosk({ visitors: 60, pledges: 40, month: 7, leaves: 30 });
    back.fault = () => 'gone';
    await back.signOff();
    assert.equal(back.counters(), '-- / -- / --');
    back.fault = () => null;
    await back.pass(3000);
    assert.deepEqual([back.counters(), back.sentence()], ['8 / 41 / 31', '#61! reached 41 pledges.']);

    // it is asked for after the answer of the first one, however long that takes
    const slow = countingKiosk({ visitors: 60, pledges: 40, month: 7, leaves: 30 });
    let first = 6;
    slow.wait = () => (first-- > 0 ? new Promise((resolve) => { slow.context.setTimeout(resolve, 5000); }) : null);
    await slow.signOff();
    slow.save(); // another visitor
    await slow.pass(5000);
    assert.equal(slow.counters(), '8 / 41 / 31');
    await slow.pass(2000);
    assert.deepEqual([slow.counters(), slow.sentence()], ['9 / 42 / 32', '#61! reached 42 pledges.']);

    // the sentence asks for itself at first. An answer that comes after the second reading is older than what is on the page
    for (const fault of [null, 'gone']) {
        const crossed = countingKiosk({ visitors: 60, pledges: 40, month: 7, leaves: 30 });
        const held = [];
        let asked = 0;
        const own = () => asked > 3 && asked <= 6;
        crossed.fault = () => { asked += 1; return own() ? fault : null; };
        crossed.wait = () => (own() ? new Promise((resolve) => held.push(resolve)) : null);
        await crossed.signOff();
        assert.deepEqual([held.length, crossed.counters(), crossed.sentence()], [3, '8 / 41 / 31', '#61! reached -- pledges.']);
        crossed.save(); // another visitor
        await crossed.pass(3000);
        held.forEach((letGo) => letGo());
        await settle();
        assert.deepEqual([crossed.counters(), crossed.sentence()], ['9 / 42 / 32', '#61! reached 42 pledges.'], `${fault}`);
    }

    const lost = countingKiosk({ visitors: 60, pledges: 40, month: 7, leaves: 30 });
    await lost.signOff();
    lost.fault = () => 'gone';
    await lost.pass(3000);
    assert.deepEqual([lost.counters(), lost.sentence()], ['8 / 41 / 31', '#61! reached 41 pledges.']);
});

test('numbers that were read for the visitor before never come up on the thank you page of the next one', async () => {
    for (const [late, fault] of [['first', null], ['second', null], ['first', 'gone'], ['second', 'gone'], ['first', { pledges: [null] }], ['second', { pledges: [null] }]]) {
        const page = countingKiosk();
        const held = [];
        let hold = late === 'first';
        page.wait = () => (hold ? new Promise((resolve) => held.push(resolve)) : null);
        page.fault = () => (hold ? fault : null);
        await page.signOff();
        hold = true;
        await page.pass(2000);
        hold = false;
        assert.ok(held.length >= 3, late);
        page.run('submitAnother()');
        await page.signOff();
        assert.equal(page.counters(), '2 / 2 / 2');
        held.forEach((letGo) => letGo());
        await settle();
        assert.deepEqual([page.counters(), page.sentence()], ['2 / 2 / 2', '#2! reached 2 pledges.'], late);
        page.save();
        await page.pass(3000); // this visitor has an own second reading
        assert.deepEqual([page.counters(), page.sentence()], ['3 / 3 / 3', '#2! reached 3 pledges.'], late);
    }
});

test('a visitor number the server could not give stays unknown and opens no milestone', async () => {
    const page = countingKiosk({ visitors: 60, pledges: 40, month: 7, leaves: 30, number: () => null });
    await page.signOff();
    await page.pass(3000);
    assert.deepEqual([page.sentence(), page.popups.length], ['#--! reached 41 pledges.', 0]);
    const fiftieth = countingKiosk({ visitors: 49, pledges: 49 });
    await fiftieth.signOff();
    await fiftieth.pass(3000);
    assert.deepEqual([fiftieth.sentence(), fiftieth.popups.length], ['#50! crossed 50 pledges.', 1]);
});

// ---------------------------------------------------------------- photos that end late
test('a photo that is saved late, after its visitor chose to go on without one, is not sent', async () => {
    const page = openPage();
    let late = null;
    page.answer = (url) => (url.endsWith('/save-photo') ? new Promise((resolve) => { late = () => resolve({ ok: true, json: async () => ({ success: true, photoId: 'late.jpg' }) }); }) : Promise.reject(new Error('gone')));
    page.run("photoData = 'a photo'; userData.processedPhoto = 'framed'; showFlowPage('confirmation-page'); finalSubmit()");
    await settle();
    assert.equal(page.get('confirmation-form-alert').textContent, 'gone');
    page.run("goBackToStyle(); currentDevice = 'mobile'; retakePhotoFromStyle(); goBackToPledge(); skipPhoto()");
    late();
    await settle();
    assert.deepEqual([page.shown(), page.run('userData.photoSkipped'), page.run('userData.photoId')], ['confirmation-page', true, null]);
});

test('a photo that is still being saved does not end in the sign off of the next visitor', async () => {
    for (const [save, key, before] of [['saveOriginalPhoto()', 'photoId', "photoData = 'photo of A'"], ['saveProcessedPhoto()', 'processedPhotoId', "userData.processedPhoto = 'photo of A'"]]) {
        for (const leaves of [true, false]) {
            const page = openPage();
            let answer = null;
            page.answer = () => new Promise((resolve) => { answer = () => resolve({ json: async () => ({ success: true, filename: 'a.png' }) }); });
            page.run(`showFlowPage('confirmation-page'); ${before}; ${save}`);
            const ask = answer;
            if (leaves) page.run('goHomeFromFeedbackForm()');
            ask();
            await settle();
            assert.equal(page.run(`userData.${key}`), leaves ? undefined : 'a.png', `${save} leaves ${leaves}`);
        }
    }
});

const picked = (name) => ({ name, type: 'image/jpeg', size: 1000, data: `photo ${name}` });
function pick(page, file) {
    const input = page.get('photo-input');
    input.files = file ? [file] : [];
    // an emptied file field has no file any more, like in a browser
    Object.defineProperty(input, 'value', { configurable: true, get: () => (input.files[0] ? input.files[0].name : ''), set: () => { input.files = []; } });
    page.context.given.change = { target: input };
    page.run('handlePhotoUpload(given.change)');
}
// a face check that ends when the test says so
function slowFace(page) {
    const waiting = [];
    page.face = () => new Promise((resolve) => waiting.push(() => resolve({ box: { x: 1, y: 1, width: 5, height: 5 } })));
    return waiting;
}

test('an upload whose check ends after its visitor has left is not the photo of the next one', async () => {
    const page = openPage();
    const waiting = slowFace(page);
    page.run("currentDevice = 'mobile'; showFlowPage('file-upload-page')");
    pick(page, picked('a.jpg'));
    await settle();
    page.run('goBackToPledge(); goHomeFromFeedbackForm()');
    waiting.forEach((end) => end());
    await settle();
    assert.equal(waiting.length, 1);
    assert.equal(page.run('photoData'), null);
    assert.equal(page.get('upload-continue-btn').disabled, true);
});

test('an upload keeps its photo when its visitor only goes Back, and the last picked photo counts', async () => {
    const page = openPage();
    const waiting = slowFace(page);
    page.run("currentDevice = 'mobile'; showFlowPage('file-upload-page')");
    pick(page, picked('a.jpg'));
    await settle();
    page.run("goBackToPledge(); showFlowPage('file-upload-page')");
    waiting[0]();
    await settle();
    assert.equal(page.run('photoData'), 'photo a.jpg');
    assert.equal(page.get('upload-continue-btn').disabled, false);
    pick(page, picked('b.jpg'));
    await settle();
    pick(page, picked('c.jpg'));
    await settle();
    waiting[2]();
    await settle();
    waiting[1]();
    await settle();
    assert.equal(page.run('photoData'), 'photo c.jpg');
});

test('a visitor who leaves while the picked photo is being prepared leaves no photo', async () => {
    const page = openPage();
    let prepared = null;
    page.context.given.prepare = (src) => new Promise((resolve) => { prepared = () => resolve({ src }); });
    page.run("currentDevice = 'mobile'; showFlowPage('file-upload-page'); detectFaceInImageData = async () => given.face; loadImageElement = (src) => given.prepare(src)");
    pick(page, picked('a.jpg'));
    await settle();
    page.run('goHomeFromFeedbackForm()');
    prepared();
    await settle();
    assert.equal(page.run('photoData'), null);
});

test('the late "no face" for the photo of the visitor before does not throw away the photo of the next one', async () => {
    const page = openPage();
    const waiting = [];
    page.face = () => new Promise((resolve) => waiting.push(resolve));
    page.run("currentDevice = 'mobile'; showFlowPage('file-upload-page')");
    pick(page, picked('a.jpg'));
    await settle();
    page.run("goHomeFromFeedbackForm(); showFlowPage('file-upload-page')");
    pick(page, picked('b.jpg'));
    await settle();
    waiting[1]({ box: { x: 1, y: 1, width: 5, height: 5 } });
    await settle();
    waiting[0](null);
    await settle();
    assert.equal(page.run('photoData'), 'photo b.jpg');
    assert.equal(page.get('photo-input').files.length, 1);
    assert.equal(page.get('upload-continue-btn').disabled, false);
    assert.equal(page.get('upload-form-alert').textContent, '');
});

test('a photo that is still being read when its visitor leaves says nothing to the next one', async () => {
    for (const leaves of [true, false]) {
        const page = openPage();
        page.face = null;
        page.reading = [];
        page.run("currentDevice = 'mobile'; showFlowPage('file-upload-page')");
        pick(page, picked('a.jpg'));
        if (leaves) page.run("goHomeFromFeedbackForm(); showFlowPage('file-upload-page')");
        page.reading.forEach((read) => read(false));
        await settle();
        assert.equal(/No face detected/.test(page.get('upload-form-alert').textContent), !leaves);
    }
});

test('a second look into the camera app that brings no photo, or one that is not allowed, does not throw the first one away', async () => {
    for (const second of [[], [{ name: 'a.txt', type: 'text/plain', size: 10, data: 'x' }]]) {
        const page = openPage();
        const waiting = slowFace(page);
        page.run("currentDevice = 'mobile'; showFlowPage('file-upload-page')");
        pick(page, picked('a.jpg'));
        await settle();
        Object.assign(page.get('photo-input'), { files: second, value: '' });
        page.run("handlePhotoUpload({ target: document.getElementById('photo-input') })");
        waiting[0]({ box: { x: 1, y: 1, width: 5, height: 5 } });
        await settle();
        assert.equal(page.run('photoData'), 'photo a.jpg');
        assert.equal(page.get('upload-continue-btn').disabled, false);
    }
});

test('Continue Without a Photo sends no photo, also when the picked photo is still being checked', async () => {
    const page = openPage();
    const waiting = slowFace(page);
    page.run("currentDevice = 'mobile'; showFlowPage('file-upload-page')");
    pick(page, picked('a.jpg'));
    await settle();
    page.run('goBackToPledge(); skipPhoto()');
    waiting.forEach((end) => end());
    await settle();
    assert.equal(page.run('photoData'), null);
    assert.equal(page.run('userData.photoSkipped'), true);
    assert.equal(page.get('upload-continue-btn').disabled, true);
});

// A and then B press "Use this style". page.pictures holds back what each of them loads.
async function twoStyles(mode, leaves = 'goHomeFromFeedbackForm()') {
    const page = openPage();
    page.pictures = [];
    const style = (who) => page.run(`showFlowPage('style-page'); photoData = 'photo of ${who}'; userData.captureMode = '${mode}'; boomerangFrames = '${mode}' === 'boomerang' ? ['${who}1', '${who}2'] : []; confirmStyle()`);
    page.run("loadImageElement = (src) => new Promise((resolve, reject) => given.pictures.push({ src, load: () => resolve({ src }), fail: () => reject(new Error('no picture')) }))");
    // ends the picture and everything that is loaded because of it
    page.end = async (picture, how = 'load') => { const known = page.pictures.length; picture[how](); await settle(); for (const next of page.pictures.slice(known)) await page.end(next, how === 'late fail' ? 'fail' : how); };
    style('A');
    if (mode === 'boomerang') { page.pictures[0].load(); await settle(); } // the frame is there, A's own pictures are being loaded
    page.ofA = page.pictures.at(-1);
    page.run(leaves);
    style('B');
    page.ofB = page.pictures.at(-1);
    return page;
}

test('a photo of the visitor before that is still being read does nothing to the one of the next visitor', async () => {
    for (const bad of [true, false]) {
        const page = openPage();
        page.reading = [];
        page.face = null; // no face on the photo of A
        const pick = (who) => { page.get('photo-input').files = [{ name: `${who}.jpg`, type: 'image/jpeg', size: 10, data: `photo of ${who}` }]; page.run("handlePhotoUpload({ target: document.getElementById('photo-input') })"); };
        page.run("showFlowPage('file-upload-page')");
        pick('A');
        page.get('photo-input').files = [];
        page.run("goHomeFromFeedbackForm(); showFlowPage('file-upload-page')");
        page.get('photo-input').value = 'B.jpg';
        pick('B');
        const status = page.get('upload-face-detection-status').textContent;
        page.reading[0](bad);
        await settle();
        assert.deepEqual([page.get('photo-input').value, page.get('upload-form-alert').textContent, page.get('upload-face-detection-status').textContent], ['B.jpg', '', status]);
    }
});

test('the framed picture of a visitor who has left is not the picture of the next one', async () => {
    for (const mode of ['photo', 'boomerang']) {
        const page = await twoStyles(mode);
        await page.end(page.ofB);
        assert.equal(page.shown(), 'confirmation-page', mode);
        const own = page.run('JSON.stringify([userData.processedPhoto, userData.processedBoomerangFrames])');
        assert.match(own, mode === 'photo' ? /framed photo of B in / : /framed B1 in /);
        await page.end(page.ofA);
        assert.equal(page.run('JSON.stringify([userData.processedPhoto, userData.processedBoomerangFrames])'), own, mode);
    }
});

test('a framed picture that is ready while the next visitor still fills in the form opens no page and leaves nothing', async () => {
    for (const mode of ['photo', 'boomerang']) {
        const page = await twoStyles(mode, "goHomeFromFeedbackForm(); showFlowPage('details-page')");
        page.run("goHomeFromFeedbackForm(); showFlowPage('details-page')"); // B has left too, C is on the details page
        await page.end(page.ofA);
        await page.end(page.ofB);
        assert.equal(page.shown(), 'details-page', mode);
        assert.equal(page.run('Object.keys(userData).join()'), 'selectedFaceAccessory,beautyFilterStrength', mode);
    }
});

test('a visitor who presses Use and then goes back stays there, and a photo that is not wanted any more is not sent', async () => {
    for (const mode of ['photo', 'boomerang']) {
        for (const [away, page, wanted] of [["currentDevice = 'mobile'; retakePhotoFromStyle()", 'file-upload-page', true], ["currentDevice = 'mobile'; retakePhotoFromStyle(); goBackToPledge(); skipPhoto()", 'confirmation-page', false]]) {
            const one = await twoStyles(mode, 'goHomeFromFeedbackForm()');
            await one.end(one.ofB); // B is on the last check with a framed photo
            one.run('goBackToStyle(); confirmStyle()');
            const again = one.pictures.at(-1);
            one.run(away);
            await one.end(again);
            assert.equal(one.shown(), page, mode);
            assert.equal(Boolean(one.run('userData.processedPhoto')), wanted, mode); // the framed photo of the first time stays until a new one is there
            assert.equal(one.run('Boolean(userData.photoSkipped)'), !wanted);
        }
    }
});

test('a photo frame that cannot be loaded for the visitor before changes nothing for the next one', async () => {
    for (const mode of ['photo', 'boomerang']) {
        const page = await twoStyles(mode);
        await page.end(page.ofB);
        const own = page.run('userData.processedPhoto');
        if (mode === 'photo') { const known = page.pictures.length; page.ofA.load(); await settle(); page.pictures[known].fail(); } else page.ofA.fail();
        await settle();
        assert.equal(page.run('userData.processedPhoto'), own, mode);
        assert.equal(page.get('photo-form-alert').textContent, '', mode);
    }
});

test('the moving preview of a boomerang ends with its page, and runs only once', async () => {
    const page = openPage();
    const drawn = [];
    page.draw = () => new Promise((resolve) => drawn.push(resolve));
    page.run("renderPreviewPhotoFrame = () => given.draw(); boomerangFrames = ['1', '2']; showFlowPage('style-page')");
    const before = page.intervals();
    const start = () => page.run("startBoomerangPreview(document.getElementById('preview-photo'))");
    start();
    start();
    drawn.splice(0).forEach((end) => end());
    await settle();
    assert.equal(page.intervals(), before + 1);
    page.run('showLandingPages()');
    assert.equal(page.intervals(), before);
    page.run("boomerangFrames = ['1', '2']; showFlowPage('style-page')");
    start();
    page.run('goHomeFromFeedbackForm()');
    drawn.splice(0).forEach((end) => end());
    await settle();
    assert.equal(page.intervals(), before);
});

test('a photo from the camera app that comes when the upload page is no longer open is nobody\'s photo', () => {
    const other = openPage();
    assert.equal(other.hearsFirst, true); // before the field itself, which starts handlePhotoUpload()
    other.run("showFlowPage('details-page')");
    const name = Object.assign(other.get('user-name'), { value: 'Visitor A' });
    other.documentEvent('change', { target: name, stopPropagation() {} });
    assert.equal(name.value, 'Visitor A'); // every other field stays as it is
    for (const open of [true, false]) {
        const page = openPage();
        page.run("currentDevice = 'mobile'; showFlowPage('file-upload-page')");
        if (!open) page.run('returnToLandingPage()');
        const input = Object.assign(page.get('photo-input'), { value: 'a.jpg' });
        let stopped = false;
        page.documentEvent('change', { target: input, stopPropagation: () => { stopped = true; } });
        assert.equal(stopped, !open);
        assert.equal(input.value, open ? 'a.jpg' : '');
    }
});

// ---------------------------------------------------------------- the camera
async function atCamera(page) {
    const camera = page.camera1();
    page.camera = async () => camera;
    page.run("showFlowPage('photo-page'); initializeCamera()");
    await settle();
    return camera;
}

test('the row of filters starts at its beginning for the next visitor, and stays where it is for a visitor who has a filter', async () => {
    for (const [chosen, place] of [['none', 0], ['rp-tie', 300]]) {
        const page = openPage();
        page.run(`selectedFaceAccessory = '${chosen}'`);
        page.get('face-filter-selector').scrollLeft = 300;
        await atCamera(page);
        assert.equal(page.get('face-filter-selector').scrollLeft, place, chosen);
    }
});

test('the camera closes when its page is left, on every way', async () => {
    for (const way of ['goBackToPledge()', 'submitAnother()', 'returnToLandingPage()', "showFlowPage('style-page')", 'showLandingPages()']) {
        const page = openPage();
        const camera = await atCamera(page);
        assert.equal(camera.track.readyState, 'live');
        page.run(way);
        assert.equal(camera.track.readyState, 'ended', way);
        assert.equal(page.run('stream'), null, way);
    }
});

test('a camera that opens after its visitor has left is closed at once', async () => {
    const page = openPage();
    const waiting = [];
    page.camera = () => new Promise((resolve, reject) => waiting.push({ resolve, reject }));
    page.run("showFlowPage('photo-page'); initializeCamera(); goBackToPledge(); showFlowPage('photo-page'); initializeCamera()");
    const [first, second] = [page.camera1(), page.camera1()];
    waiting[1].resolve(second);
    await settle();
    waiting[0].resolve(first); // the older one opens last
    await settle();
    assert.equal(first.track.readyState, 'ended');
    assert.equal(second.track.readyState, 'live');
    assert.equal(page.run('stream') === second, true);
    assert.equal(page.get('video').srcObject === second, true);
});

test('a camera that is refused is only told to the visitor who waits for it', async () => {
    for (const leaves of [true, false]) {
        const page = openPage();
        let refuse = null;
        page.camera = () => new Promise((resolve, reject) => { refuse = () => reject(Object.assign(new Error('refused'), { name: 'NotAllowedError' })); });
        page.run("showFlowPage('photo-page'); initializeCamera()");
        if (leaves) page.run('goBackToPledge()');
        refuse();
        await settle();
        assert.equal(/denied/.test(page.get('photo-form-alert').textContent), !leaves);
    }
});

test('the countdown ends when the camera page is left, and it takes no photo of the next visitor', async () => {
    const page = openPage();
    await atCamera(page);
    page.run('countdownSeconds = 5; capturePhoto()');
    await page.pass(2000);
    assert.equal(page.get('countdown-text').textContent, 3);
    page.run('goBackToPledge(); goHomeFromFeedbackForm()');
    assert.equal(page.get('countdown-overlay').style.display, 'none');
    assert.equal(page.get('capture-btn').disabled, false);
    await atCamera(page);
    await page.pass(10000);
    assert.equal(page.shown(), 'photo-page');
    assert.equal(page.run('photoData'), null);
    assert.equal(page.get('countdown-text').textContent, 3); // it did not go on either
    page.run('capturePhoto()');
    await page.pass(5000);
    assert.equal(page.run('photoData'), 'a camera picture');
    assert.equal(page.shown(), 'style-page');
});

test('a capture that still waits for one of its steps takes no photo of the next visitor', async () => {
    for (const mode of ['photo', 'boomerang']) {
        for (const slow of ['loadCountdownTimer', 'detectFaceInCurrentFrame', 'getCurrentFaceAccessoryLandmarks', 'waitForBackgroundIfNeeded', ...(mode === 'boomerang' ? ['wait'] : [])]) {
            for (const leaves of [true, false]) {
                const page = openPage({ slow });
                await atCamera(page);
                page.run(`countdownSeconds = ${slow === 'loadCountdownTimer' ? null : 0}; captureMode = '${mode}'`);
                page.holding = true;
                page.run('capturePhoto()');
                await page.pass(10);
                assert.equal(page.held.length, 1, `${mode} waits for ${slow}`);
                page.holding = false;
                if (leaves) { page.run('goBackToPledge(); goHomeFromFeedbackForm()'); await atCamera(page); }
                page.held[0].go();
                await page.pass(20000);
                assert.equal(page.run('photoData'), leaves ? null : 'a camera picture', `${mode} ${slow} leaves ${leaves}`);
                assert.equal(page.shown(), leaves ? 'photo-page' : 'style-page', `${mode} ${slow} leaves ${leaves}`);
                assert.equal(page.get('camera-container').classList.contains('boomerang-capturing'), false);
            }
        }
    }
});

test('a step that fails after its visitor has left says nothing to the next one', async () => {
    for (const leaves of [true, false]) {
        const page = openPage({ slow: 'detectFaceInCurrentFrame' });
        await atCamera(page);
        page.run('countdownSeconds = 0');
        page.holding = true;
        page.run('capturePhoto()');
        await page.pass(10);
        if (leaves) { page.run('goBackToPledge(); goHomeFromFeedbackForm()'); await atCamera(page); }
        page.held[0].fail();
        await settle();
        assert.equal(/too late/.test(page.get('photo-form-alert').textContent), !leaves);
    }
});

test('the filter preview does not start on a camera page that was left while the face check was loading', async () => {
    for (const leaves of [true, false]) {
        const page = openPage({ slow: 'ensureFaceDetectionReady' });
        page.started = 0;
        page.run('startFaceAccessoryPreview = () => { given.started += 1; }');
        page.holding = true;
        await atCamera(page);
        if (leaves) page.run('goBackToPledge()');
        page.held[0].go();
        await settle();
        assert.equal(page.started, leaves ? 0 : 1);
    }
});

test('what the face check said to the visitor before is not on the camera page any more', async () => {
    const page = openPage();
    page.face = null;
    await atCamera(page);
    page.run('countdownSeconds = 0; capturePhoto()');
    await page.pass(10);
    assert.match(page.get('face-detection-status').textContent, /No face detected/);
    page.run('goBackToPledge()');
    assert.equal(page.get('face-detection-status').textContent, 'Face detection ready.');
});

// ---------------------------------------------------------------- questions that could not be loaded
const QUESTIONS = { json: async () => ({ success: true, questions: [{ id: 1, is_active: true }] }) };
function withQuestions(options) {
    const page = openPage(options);
    // questions.js draws a question group for every question
    page.run("createQuestionElement = () => ({}); getDynamicLanguageText = () => ({ noQuestionsButton: 'No Questions' })");
    page.get('questions-container').appendChild = (element) => page.lists.groups.push(element);
    page.asked = () => page.requests.filter((request) => request.url === '/api/feedback/questions').map((request) => request.at);
    return page;
}

test('questions that could not be loaded are asked for again, with a pause that grows to 2 minutes', async () => {
    const page = withQuestions();
    page.answer = async () => { throw new Error('no server'); };
    const from = page.clock.now;
    page.run('loadFeedbackQuestions()');
    await page.pass(10 * 60000);
    assert.deepEqual(page.asked().map((at) => (at - from) / 1000), [0, 10, 30, 70, 150, 270, 390, 510]);
    assert.equal(page.requests[0].options.signal.ms, 30000); // a server that never answers counts as no answer
    assert.equal(page.get('#feedback-page .consent-button').disabled, true);
    page.answer = async () => QUESTIONS;
    await page.pass(2 * 60000);
    assert.equal(page.lists.groups.length, 1);
    assert.equal(page.get('#feedback-page .consent-button').disabled, false);
    assert.equal(page.get('#feedback-page .consent-button').innerHTML, 'Continue to Pledge');
    const asked = page.asked().length;
    await page.pass(60 * 60000);
    assert.equal(page.asked().length, asked); // never again once they are there
});

test('the button is written in the language of the visitor when the questions are there', async () => {
    const page = withQuestions({ language: 'ms' });
    page.answer = async () => { throw new Error('no server'); };
    page.run('loadFeedbackQuestions()');
    await settle();
    page.answer = async () => QUESTIONS;
    await page.pass(10000);
    assert.equal(page.get('continue-to-pledge-text').textContent, 'Teruskan ke Ikrar');
});

test('the next visitor does not wait for the pause, and two requests never run at once', async () => {
    const page = withQuestions();
    page.answer = async () => { throw new Error('no server'); };
    page.run('loadFeedbackQuestions()');
    await page.pass(85000); // the last request was at 70 s, the next one would come at 150 s
    assert.equal(page.asked().length, 4);
    let answer = null;
    page.answer = (url) => new Promise((resolve) => { if (url.endsWith('/questions')) answer = () => resolve(QUESTIONS); });
    page.run("showFlowPage('details-page')");
    await settle();
    assert.equal(page.asked().length, 5);
    page.run("showLandingPages(); showFlowPage('details-page')"); // within 10 s of the last request
    await page.pass(11000);
    page.run("showFlowPage('details-page')");
    await page.pass(200000);
    assert.equal(page.asked().length, 5);
    answer();
    await settle();
    assert.equal(page.lists.groups.length, 1);
    assert.equal(page.asked().length, 5);
});

test('only the first page of a visitor asks for the questions, the other steps do not', async () => {
    const page = withQuestions();
    page.answer = async () => { throw new Error('no server'); };
    page.run('loadFeedbackQuestions()');
    await page.pass(85000);
    page.run("showFlowPage('pledge-page'); showFlowPage('feedback-page')");
    await settle();
    assert.equal(page.asked().length, 4);
});

test('questions that are there are not asked for again, whoever starts', async () => {
    const page = withQuestions();
    page.answer = async () => QUESTIONS;
    page.run('loadFeedbackQuestions()');
    await page.pass(60000);
    page.run("showFlowPage('details-page')");
    await settle();
    assert.equal(page.asked().length, 1);
    assert.equal(page.lists.groups.length, 1);
});

test('many starts within 10 seconds do not ask more often, and a try in between starts no second row of tries', async () => {
    const page = withQuestions();
    page.answer = async () => { throw new Error('no server'); };
    const from = page.clock.now;
    page.run('loadFeedbackQuestions()');
    for (let i = 0; i < 8; i += 1) { await page.pass(1000); page.run("showFlowPage('details-page')"); }
    await settle();
    assert.equal(page.asked().length, 1);
    await page.pass(7000); // asked again at 10 s
    page.run("showFlowPage('details-page')"); // at 15 s, 5 s after the last try
    await page.pass(6000);
    page.run("showFlowPage('details-page')"); // at 21 s: this try takes the place of the one that was due at 30 s
    await page.pass(100000 - 21000);
    assert.deepEqual(page.asked().map((at) => (at - from) / 1000), [0, 10, 21, 61]);
});

test('40 tablets do not ask at the same moment', async () => {
    const times = [];
    for (let i = 0; i < 40; i += 1) {
        const page = withQuestions({ random: () => i / 40 });
        page.answer = async () => { throw new Error('no server'); };
        const from = page.clock.now;
        page.run('loadFeedbackQuestions()');
        await page.pass(13000);
        times.push(page.asked()[1] - from);
    }
    assert.ok(Math.min(...times) >= 7500 && Math.max(...times) <= 12500, `${Math.min(...times)} to ${Math.max(...times)} ms`);
    const busiest = Math.max(...times.map((at) => times.filter((other) => other >= at && other < at + 500).length));
    assert.ok(busiest <= 5, `${busiest} requests within half a second`);
});

test('a second tap on Submit carries the mark of the first one, and nothing else ever does', async () => {
    const page = openPage({ crypto: require('node:crypto').webcrypto });
    const sent = () => page.requests.filter(({ url }) => url.endsWith('/submit-feedback')).map(({ options }) => JSON.parse(options.body));
    const submit = async () => { page.run('finalSubmit()'); await settle(); return sent().at(-1).signOffMark; };
    page.answer = async (url) => { if (url.endsWith('/submit-feedback') && page.lost) throw new Error('the connection broke'); return { ok: true, json: async () => ({ success: true, data: {} }) }; };
    page.run("['setupBadgeReward', 'setupCelebrationMoment', 'setupVisitorMilestone', 'setupJourneyPassport'].forEach((name) => { window[name] = () => {}; })");
    page.lost = true;
    page.run("userData.name = 'Visitor A'; showFlowPage('confirmation-page')");
    const first = await submit();
    assert.match(first, /^[0-9a-f]{32}$/);
    assert.deepEqual([await submit(), await submit(), page.shown()], [first, first, 'confirmation-page']);
    assert.ok(sent().every(({ userData }) => !JSON.stringify(userData).includes(first)), 'it is no part of what is saved');
    page.run("openLostFoundModal(); closeLostFoundModal()");
    assert.equal(await submit(), first, 'a look at Lost & Found changes nothing of the sign off');
    // who goes Back can change something, so that is a sign off of its own
    page.run("showFlowPage('style-page'); showFlowPage('confirmation-page')");
    const afterBack = await submit();
    page.lost = false;
    assert.equal(await submit(), afterBack);
    assert.equal(page.shown(), 'thankyou-page');
    const marks = [first, afterBack];
    for (const way of WAYS_BACK) {
        page.run(`${way}; userData.name = 'The next one'; showFlowPage('confirmation-page')`);
        marks.push(await submit());
    }
    assert.equal(new Set(marks).size, 2 + WAYS_BACK.length);
    assert.ok(marks.every((mark) => /^[0-9a-f]{32}$/.test(mark)));
});

test('the mark of the visit stays the same from the start page until the page goes back there', async () => {
    const marks = [], open = () => {
        const page = openPage({ crypto: require('node:crypto').webcrypto });
        page.answer = async (url) => { if (url.endsWith('/submit-feedback')) throw new Error('the connection broke'); return { ok: true, json: async () => ({ success: true, data: {} }) }; };
        page.submit = async () => { page.run('finalSubmit()'); await settle(); return JSON.parse(page.requests.filter(({ url }) => url.endsWith('/submit-feedback')).at(-1).options.body); };
        return page;
    };
    const page = open();
    for (const way of ['', ...WAYS_BACK]) {
        page.run(`${way}; userData.name = 'Visitor'; showFlowPage('confirmation-page')`);
        const tries = [await page.submit(), await page.submit()];
        // back to correct the email, a look at Lost & Found, and a new photo
        page.run("showFlowPage('details-page'); userData.name = 'Visitor A'; showFlowPage('style-page'); showFlowPage('confirmation-page')"); tries.push(await page.submit());
        page.run('openLostFoundModal(); closeLostFoundModal()'); tries.push(await page.submit());
        assert.equal(new Set(tries.map(({ visitMark }) => visitMark)).size, 1, way);
        assert.ok(tries.every(({ visitMark, signOffMark, userData }) => visitMark !== signOffMark && !JSON.stringify(userData).includes(visitMark)), 'it is no part of what is saved');
        marks.push(tries[0].visitMark);
    }
    assert.deepEqual([new Set(marks).size, marks.every((mark) => /^[0-9a-f]{32}$/.test(mark))], [1 + WAYS_BACK.length, true]);
});

test('a page that is loaded again makes a new mark of the visit, and sends the one from before the load only while no answer came', async () => {
    const crypto = require('node:crypto').webcrypto, kept = {}, load = (more = {}) => {
        const page = openPage({ crypto, kept, ...more });
        page.answer = async (url) => { if (url.endsWith('/submit-feedback') && page.lost) throw new Error('the connection broke'); return { ok: true, json: async () => ({ success: true, data: {} }) }; };
        page.run("['setupBadgeReward', 'setupCelebrationMoment', 'setupVisitorMilestone', 'setupJourneyPassport'].forEach((name) => { window[name] = () => {}; })");
        page.submit = async () => { page.run("showFlowPage('confirmation-page'); finalSubmit()"); await settle(); return JSON.parse(page.requests.filter(({ url }) => url.endsWith('/submit-feedback')).at(-1).options.body); };
        return page;
    };
    const first = load();
    first.lost = true;
    first.run("userData.name = 'Visitor A'; showFlowPage('details-page')");
    assert.deepEqual(kept, {}, 'nothing is kept before the last check');
    const { visitMark: mark, visitBefore: none } = await first.submit(), marks = [mark];
    assert.deepEqual([mark, none, Object.values(kept)], [first.run('window.visitMark'), undefined, [mark]], 'only the random mark is kept');
    let again;
    for (let i = 0; i < 3; i++) {
        again = load();
        again.lost = i < 2;
        const { visitMark, visitBefore } = await again.submit();
        assert.equal(visitBefore, mark, 'every load sends the first one, so the server finds the sign off also after two loads');
        marks.push(visitMark);
    }
    assert.deepEqual([new Set(marks).size, again.shown(), kept], [4, 'thankyou-page', {}]);
    const next = await load().submit();
    assert.deepEqual([marks.includes(next.visitMark), next.visitBefore], [false, undefined], 'the answer came, so the next load is a new visit');
    for (const way of WAYS_BACK) {
        const left = load();
        left.lost = true;
        await left.submit();
        const page = load(), before = page.run('window.visitMark');
        page.lost = true;
        assert.match((await page.submit()).visitBefore, /^[0-9a-f]{32}$/);
        page.run(way);
        assert.deepEqual([kept, page.run('window.visitMark') !== before, page.run('window.visitBefore')], [{}, true, undefined], way);
    }
    for (const odd of ['x', '', 'A'.repeat(32), `${mark}0`]) assert.equal(load({ kept: { visitMark: odd } }).run('window.visitBefore'), undefined);
    // a browser that keeps nothing, or forbids it
    const blocked = new Proxy({}, { has() { throw new Error('forbidden'); }, set() { throw new Error('forbidden'); }, deleteProperty() { throw new Error('forbidden'); } });
    assert.match((await load({ kept: blocked }).submit()).visitMark, /^[0-9a-f]{32}$/);
});

test('a browser without random numbers signs off without a mark', async () => {
    const page = openPage();
    page.answer = async () => ({ ok: true, json: async () => ({ success: true, data: {} }) });
    page.run("['setupBadgeReward', 'setupCelebrationMoment', 'setupVisitorMilestone', 'setupJourneyPassport'].forEach((name) => { window[name] = () => {}; }); showFlowPage('confirmation-page'); finalSubmit()");
    await settle();
    const sent = JSON.parse(page.requests.find(({ url }) => url.endsWith('/submit-feedback')).options.body);
    assert.deepEqual([page.shown(), 'signOffMark' in sent, 'visitMark' in sent, 'visitBefore' in sent], ['thankyou-page', false, false, false]);
});
// <Jun Kai end>
