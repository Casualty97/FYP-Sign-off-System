// Owner: Role 3, Jun Kai.
// Unit tests for Kiosk Settings that would stop every visitor (backend/features/parameters/visitorPage.js): refused at
// Save, and harmless when the settings file holds them already. The real store and the real admin routes run on a settings
// file in a temp folder, with a stand in for the database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('node:vm');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'visitor-page-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });
const file = require.resolve('../../backend/core/db');
const ask = (sql, params, done) => { if (done) setImmediate(done, null, []); };
require.cache[file] = { id: file, filename: file, loaded: true, exports: { all: ask, get: ask, run: ask, query: ask, pool: { query: ask, promise: () => ({ query: async () => [[]] }), on() {} }, sidePool: () => ({ promise: () => ({ query: async () => [[]] }) }), onNewPool() {} } };
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = () => {};

const store = require('../../backend/features/parameters/store');
const { validateFeedbackSubmission } = require('../../backend/features/feedback/validationRules');
const adminRoutes = require('../../backend/features/admin/routes');
const builtIn = require('../../backend/config/defaults/parametersConfig.json');
const SAVED = at('parametersConfig.json');
const saved = () => JSON.parse(fs.readFileSync(SAVED, 'utf8'));
const visitors = () => store.readPublicParametersConfig(); // what GET /api/parameters answers

// a System Admin saves something on the Kiosk Settings page: [status, sentence]
const put = (url, body) => new Promise((resolve, reject) => {
    const req = { method: 'PUT', url, originalUrl: url, body, query: {}, headers: {}, ip: '127.0.0.1', connection: {}, session: { user: { id: 1, username: 'tester', role: 'system_admin' } }, get() {} };
    const res = { statusCode: 200, set() { return res; }, setHeader() {}, getHeader() {}, status(code) { res.statusCode = code; return res; }, json(value) { resolve([res.statusCode, value.error]); return res; } };
    adminRoutes.handle(req, res, (error) => reject(error || new Error('no route')));
});
const WAYS = [(rules) => put('/parameters', { validationRules: rules }), (rules) => put('/parameters/validationRules', rules)];
test.beforeEach(() => { fs.writeFileSync(SAVED, JSON.stringify({ validationRules: { dailySubmissionLimitPerEmail: 3 } })); });

// [what is saved, the start of the sentence, the settings that go back to the built in ones]
const STOPS = [
    [{ allowedPhotoFormats: [] }, /photo formats .*would refuse every photo/, ['allowedPhotoFormats']],
    [{ allowedPhotoFormats: ' , .' }, /photo formats/, ['allowedPhotoFormats']],
    [{ allowedPhotoFormats: null }, /photo formats/, ['allowedPhotoFormats']],
    [{ allowedPhotoFormats: ['pdf', 'gif'] }, /photo formats/, ['allowedPhotoFormats']],
    [{ maxPhotoFileSizeMb: -1 }, /largest photo size .*would refuse every photo/, ['maxPhotoFileSizeMb']],
    [{ nameMinLength: 90 }, /shortest name allowed .*no name would be accepted/, ['nameMinLength', 'nameMaxLength']],
    [{ pledgeMinLength: 200 }, /none of the listed pledges .*no visitor could finish/, ['pledgeMinLength', 'pledgeMaxLength']],
    [{ pledgeMaxLength: 60 }, /none of the listed pledges/, ['pledgeMinLength', 'pledgeMaxLength']]
];

test('a setting that would stop every visitor is refused with a sentence, and nothing is saved', async () => {
    for (const save of WAYS) {
        for (const [rules, sentence] of STOPS) {
            const [status, error] = await save(rules);
            assert.equal(status, 400, JSON.stringify(rules));
            assert.match(error, /^Not saved: /);
            assert.match(error, sentence);
            assert.deepEqual(saved(), { validationRules: { dailySubmissionLimitPerEmail: 3 } });
        }
    }
});

test('a file that already holds such a setting gives visitors, the server and the admin page the built in one', () => {
    const [{ text, topic }] = builtIn.contentSettings.pledgePresets;
    const signOff = { userData: { name: 'Ann', email: 'ann@example.test', pledge: text, pledgeTopic: topic, photoSkipped: true }, retention: 'longterm' };
    for (const [rules, , back] of STOPS) {
        fs.writeFileSync(SAVED, JSON.stringify({ validationRules: { dailySubmissionLimitPerEmail: 3, ...rules } }));
        const now = visitors().validationRules;
        for (const key of back) assert.deepEqual(now[key], builtIn.validationRules[key], JSON.stringify(rules));
        assert.equal(now.dailySubmissionLimitPerEmail, 3, 'the other rules stay');
        const { validationRules, featureFlags, contentSettings } = store.readParametersConfig(); // the server's own check, and the admin page
        assert.deepEqual(validationRules, now);
        assert.deepEqual(validateFeedbackSubmission(signOff, validationRules, featureFlags, contentSettings.pledgePresets), { valid: true, errors: [] });
    }
});

test('rules that let visitors through are saved as they are', async () => {
    for (const save of WAYS) {
        for (const rules of [
            // 0 is no limit for a length, and the usual 5 MB for a photo
            { allowedPhotoFormats: ['png'] }, { maxPhotoFileSizeMb: 1 }, { maxPhotoFileSizeMb: 0 }, { nameMinLength: 3, nameMaxLength: 3 },
            { nameMinLength: 3, nameMaxLength: 0 }, { pledgeMinLength: 100, pledgeMaxLength: 200 }, { pledgeMinLength: 0, pledgeMaxLength: 0 }
        ]) {
            assert.deepEqual(await save(rules), [200, undefined], JSON.stringify(rules));
            for (const [key, value] of Object.entries(rules)) assert.deepEqual([saved().validationRules[key], visitors().validationRules[key]], [value, value]);
        }
    }
    // without a listed pledge the visitor writes one, so any length can be met
    fs.writeFileSync(SAVED, JSON.stringify({ contentSettings: { pledgePresets: [] } }));
    assert.deepEqual(await put('/parameters/validationRules', { pledgeMinLength: 200 }), [200, undefined]);
    // the page compares the ending of the file name, in small letters and without the dot
    assert.deepEqual(await put('/parameters/validationRules', { allowedPhotoFormats: ['.JPG', ' png ', 'jpg'] }), [200, undefined]);
    assert.deepEqual(visitors().validationRules.allowedPhotoFormats, ['jpg', 'png']);
});

test('an emptied text is the built in one again, for visitors and on the admin page', async () => {
    const texts = builtIn.feedbackMessages;
    const nothing = Object.fromEntries(Object.keys(texts).map((key) => [key, '']));
    assert.deepEqual(await put('/parameters', { feedbackMessages: nothing }), [200, undefined]);
    assert.deepEqual(visitors().feedbackMessages, { ...texts, thankYouSubtitle: '' });
    assert.deepEqual(store.readParametersConfig().feedbackMessages, { ...texts, thankYouSubtitle: '' });
    // only spaces, or no text at all, out of a file that was changed by hand
    fs.writeFileSync(SAVED, JSON.stringify({ feedbackMessages: { ...nothing, thankYouTitle: '  ', detailsPrompt: null, pledgePrompt: 'Our own words' } }));
    assert.deepEqual(visitors().feedbackMessages, { ...texts, thankYouSubtitle: '', pledgePrompt: 'Our own words' });
});

test('the message of the thank you screen may be empty while there is a subtitle, which is shown in its place', async () => {
    assert.deepEqual(await put('/parameters/feedbackMessages', { thankYouMessage: '', thankYouSubtitle: 'See you again' }), [200, undefined]);
    const { thankYouMessage, thankYouSubtitle } = visitors().feedbackMessages;
    assert.deepEqual([thankYouMessage, thankYouSubtitle], ['', 'See you again']);
});

test('the boxes of Kiosk Settings show the built in text in grey, the one an emptied box gives', () => {
    const html = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.html'), 'utf8');
    for (const [key, text] of Object.entries(builtIn.feedbackMessages)) {
        if (key === 'thankYouSubtitle') continue;
        const [, grey] = new RegExp(`id="param-${key}"[^>]* placeholder="([^"]*)"`).exec(html);
        assert.equal(grey, text, key);
    }
});

test('the sketch of a screen shows the text a visitor gets, also for an emptied box', () => {
    const js = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/parameters.js'), 'utf8').replace(/\r\n/g, '\n');
    const typed = {};
    const shown = {};
    const element = (id) => ({ placeholder: `own ${id}`, dataset: {}, style: { setProperty() {}, removeProperty() {} }, classList: { toggle() {} }, querySelector: element, querySelectorAll: () => [] });
    const sketch = { ...element(), querySelectorAll: (selector) => { const [, key] = /^\[data-pa-text="(.*)"\]$/.exec(selector) || []; return key ? [{ set textContent(value) { shown[key] = value; } }] : []; } };
    const page = vm.createContext({
        document: { getElementById: (id) => (id === 'pa-preview' ? sketch : element(id)) },
        getInputValue: (id) => typed[id] || '', getCheckedValue: () => false, getRadioBoolean: () => false, normalizeHexColor: (value, other) => other, clampNumber: (value, a, b, other) => other
    });
    vm.runInContext(js.slice(js.indexOf('const PARAMETER_EMAIL_DEFAULTS'), js.indexOf('\nfunction bindParameterPreview')), page);
    const look = () => { vm.runInContext('updateParameterPreview()', page); return ['details', 'questions', 'pledge', 'thanks-title', 'thanks-message', 'thanks-footer'].map((key) => shown[key]); };
    assert.deepEqual(look(), ['own param-detailsPrompt', 'own param-feedbackPrompt', 'own param-pledgePrompt', 'own param-thankYouTitle', 'own param-thankYouMessage', 'own param-thankYouFooter']);
    Object.assign(typed, { 'param-detailsPrompt': 'Hello', 'param-thankYouSubtitle': 'See you again' });
    assert.deepEqual(look().filter((text) => !text.startsWith('own')), ['Hello', 'See you again']);
});
// <Jun Kai end>
