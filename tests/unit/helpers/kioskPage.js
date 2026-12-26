// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The kiosk page's own scripts (frontend/feedback/js) without a browser, so a test sends exactly what the page builds: the
// real submitDetails, submitFeedback, skipFeedback, submitPledge, skipPhoto and finalSubmit run on a small stand in for the
// page, and their requests go to the real routes (kioskRoutes.js). What only draws on the screen is left out.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { request } = require('./kioskRoutes');

const PAGE = path.join(__dirname, '..', '..', '..', 'frontend', 'feedback', 'js');
const SCRIPTS = ['core', 'config', 'questions', 'submit', 'photo', 'navigation'];
const DRAWING = ['showFlowPage', 'clearValidationMessages', 'resetInactivityTimer', 'startInactivityTimer', 'cheerRpBear', 'nudgeRpBear', 'setRpBearSpeech', 'setRpBearMood', 'stopBoomerangPreview',
    'stopFaceAccessoryPreview', 'updateConfirmationDetails', 'setupBadgeReward', 'setupCelebrationMoment', 'setupVisitorMilestone', 'setupJourneyPassport', 'signOffSent'];

// A browser with one cookie jar and the server's sessions the way express-session keeps them: a request without a cookie
// gets a new session, a session is only kept once something was put in it, and the browser keeps the last cookie it was given.
// cookies: false is a browser that takes none; loseAnswerOf is an address whose next answer never reaches the page
function createBrowser(kiosk, { ip, cookies = true } = {}) {
    const sessions = new Map();
    const browser = {
        cookie: null, sessions, sent: [], loseAnswerOf: null,
        session: () => sessions.get(browser.cookie) || {},
        async fetch(url, { method = 'GET', body } = {}) {
            const cookie = browser.cookie;
            const known = cookie && sessions.has(cookie);
            const session = known ? structuredClone(sessions.get(cookie)) : {}; // two requests at once each work on their own copy
            browser.sent.push({ url, body: body === undefined ? undefined : JSON.parse(body) });
            const answer = await request(kiosk, method, url, { text: body, session, ip });
            if (answer.hung) throw new Error('no answer');
            if (known) sessions.set(cookie, session);
            if (cookies && !known && Object.keys(session).length > 0) {
                const id = `s${sessions.size + 1}`;
                sessions.set(id, session);
                browser.cookie = id;
            }
            if (browser.loseAnswerOf === url) { browser.loseAnswerOf = null; throw new Error('the connection broke'); }
            return { ok: answer.status < 400, status: answer.status, json: async () => JSON.parse(answer.text), text: async () => answer.text };
        }
    };
    return browser;
}

// One question as the page draws it, with the visitor's answer in it
function questionElement({ id, type, answer }) {
    const inputs = { text: 'textarea', rating: 'input[type="hidden"]', choice: 'input[type="radio"]:checked' };
    return {
        getAttribute: () => String(id),
        querySelector: (selector) => {
            if (selector === inputs[type] && answer !== undefined) return { value: answer };
            if (type === 'rating' && selector === '.question-rating') return {};
            if (type === 'choice' && selector === 'input[type="radio"]') return {};
            return null;
        },
        querySelectorAll: () => []
    };
}

function openPage(kiosk, browser, { device = 'desktop' } = {}) {
    const alerts = [];
    const elements = new Map();
    const element = () => ({ value: '', style: {}, dataset: {}, classList: { add() {}, remove() {}, toggle() {} }, addEventListener() {}, innerHTML: '', disabled: false, hidden: false });
    const page = { questions: [], alerts, last: null };
    const document = {
        body: element(),
        addEventListener() {},
        getElementById: (id) => { if (!elements.has(id)) elements.set(id, element()); return elements.get(id); },
        querySelector: (selector) => document.getElementById(selector),
        querySelectorAll: (selector) => (selector.startsWith('#questions-container') ? page.questions.map(questionElement) : [])
    };
    const quiet = { log() {}, warn() {}, error() {}, debug() {} };
    const context = vm.createContext({
        document, console: quiet, navigator: {}, setTimeout, clearTimeout, setInterval: () => 0, clearInterval() {}, localStorage: { getItem: () => null, setItem() {} },
        fetch: (url, options) => browser.fetch(url, options),
        getSelectedPledgePresets: () => page.presets,
        getDynamicLanguageText: () => ({ requiredQuestion: '' }),
        showFormAlert: (id, message) => alerts.push(message),
        showFieldError: (id, message) => alerts.push(message),
        initializeCamera() {}
    });
    context.window = context;
    for (const name of SCRIPTS) vm.runInContext(fs.readFileSync(path.join(PAGE, `${name}.js`), 'utf8'), context, { filename: `${name}.js` });
    const run = (code) => vm.runInContext(code, context);
    for (const name of DRAWING) run(`${name} = () => {}`);
    run('validateRequiredQuestions = () => true');
    context.given = { config: kiosk.config, device };
    run('kioskParameters = JSON.parse(JSON.stringify(given.config)); currentDevice = given.device; userData.selectedFaceAccessory = "none"; updateBeautyFilterSettings();');
    // finalSubmit shows the thank you page or an alert at its end; the test waits for either
    run('setupKeepsakeDownload = (data) => { given.thanked = data; }; finalSubmitEnded = () => Boolean(given.thanked)');

    const event = { preventDefault() {} };
    context.event = event;
    return Object.assign(page, {
        browser,
        userData: () => JSON.parse(run('JSON.stringify(userData)')),
        // what the thank you page shows for this answer of /visitor-passport: the texts of its title and its three lists
        passport(answer, data) {
            context.given.passport = { answer, data };
            run('renderVisitorPassportHistory(given.passport.answer, given.passport.data)');
            const text = (id) => document.getElementById(id).innerHTML.replace(/<[^>]*>/g, '\n').split('\n').map((line) => line.trim()).filter(Boolean);
            return { title: document.getElementById('passport-title').textContent, summary: text('passport-summary'), badges: text('passport-collected-badges'), visits: text('passport-recent-visits'),
                colours: document.getElementById('passport-collected-badges').innerHTML.match(/#[0-9a-f]{6}/gi) };
        },
        details(name, email) {
            document.getElementById('user-name').value = name;
            document.getElementById('user-email').value = email;
            run('submitDetails(event)');
        },
        // questions: [{ id, type: 'text' | 'rating' | 'choice', answer }]; none means the visitor skips the feedback
        feedback(questions) {
            page.questions = questions || [];
            run(questions ? 'submitFeedback(event)' : 'skipFeedback()');
        },
        // presets of the settings; skipPhoto is the Skip Photo button of the pledge page
        pledge(presets, { skipPhoto = false } = {}) {
            page.presets = presets;
            run(skipPhoto ? 'submitPledgeAndSkipPhoto()' : 'submitPledge(event)');
        },
        // what the camera and the style page leave behind: the raw photo and the framed one (or the frames of a boomerang)
        photo({ raw, framed, frames }) {
            context.given.photo = { raw, framed, frames };
            run(`photoData = given.photo.raw; userData.photoSkipped = false; userData.captureMode = given.photo.frames ? 'boomerang' : 'photo';
                userData.boomerangQuality = given.photo.frames ? getBoomerangQualityPreset() : null;
                userData.processedBoomerangFrames = given.photo.frames ? [...given.photo.frames] : null; userData.boomerangFrameDelayMs = given.photo.frames ? 90 : null;
                userData.processedPhoto = given.photo.frames ? given.photo.frames[0] : given.photo.framed;`);
        },
        // the Submit button; gives the server's data, or null when the page showed an alert instead
        async submit() {
            const alertsBefore = alerts.length;
            context.given.thanked = null;
            run('finalSubmit()');
            for (let i = 0; i < 3000 && !context.given.thanked && alerts.length === alertsBefore; i++) await new Promise((resolve) => setTimeout(resolve, 1));
            return context.given.thanked ? JSON.parse(JSON.stringify(context.given.thanked)) : null;
        }
    });
}

module.exports = { createBrowser, openPage };
// <Jun Kai end>
