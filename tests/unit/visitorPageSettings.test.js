// Owner: Role 3, Jun Kai.
// Unit tests for Kiosk Settings that would stop visitors (backend/features/parameters/visitorPage.js): refused at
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

const LENGTHS = builtIn.contentSettings.pledgePresets.map(({ text }) => text.length);
const [SHORTEST, LONGEST] = [Math.min(...LENGTHS), Math.max(...LENGTHS)];
// [what is saved, the start of the sentence, the settings that go back to the built in ones]
const STOPS = [
    [{ allowedPhotoFormats: [] }, /photo formats .*could not upload a usual photo/, ['allowedPhotoFormats']],
    [{ allowedPhotoFormats: ' , .' }, /photo formats/, ['allowedPhotoFormats']],
    [{ allowedPhotoFormats: null }, /photo formats/, ['allowedPhotoFormats']],
    [{ allowedPhotoFormats: ['pdf', 'gif'] }, /photo formats/, ['allowedPhotoFormats']],
    [{ allowedPhotoFormats: [{ toString: 1 }] }, /photo formats/, ['allowedPhotoFormats']],
    [{ maxPhotoFileSizeMb: -1 }, /largest photo size .*would refuse its own photos/, ['maxPhotoFileSizeMb']],
    [{ maxPhotoFileSizeMb: 4 }, /Enter 5 or more/, ['maxPhotoFileSizeMb']],
    [{ nameMinLength: 90 }, /shortest name allowed .*no name would be accepted/, ['nameMinLength', 'nameMaxLength']],
    // the server takes no name above 255 characters, whatever the settings say
    [{ nameMinLength: 256, nameMaxLength: 300 }, /255 characters at most/, ['nameMinLength', 'nameMaxLength']],
    [{ nameMinLength: 256, nameMaxLength: 0 }, /255 characters at most/, ['nameMinLength', 'nameMaxLength']],
    [{ nameMinLength: -10, nameMaxLength: -5 }, /shortest name allowed/, ['nameMinLength', 'nameMaxLength']],
    [{ pledgeMinLength: 200 }, /15 of the 15 listed pledges .*could not finish\. The listed pledges have \d+ to \d+ characters/, ['pledgeMinLength', 'pledgeMaxLength']],
    [{ pledgeMinLength: SHORTEST + 1 }, /[1-9]\d* of the 15 listed pledges/, ['pledgeMinLength', 'pledgeMaxLength']],
    [{ pledgeMaxLength: LONGEST - 1 }, /[1-9]\d* of the 15 listed pledges/, ['pledgeMinLength', 'pledgeMaxLength']]
];

test('a setting that would stop visitors is refused with a sentence, and nothing is saved', async () => {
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

test('staff are told of such a value in the file, a save of one part waits, and the file is copied before it is replaced', async () => {
    const broken = JSON.stringify({ validationRules: { pledgeMinLength: 300 } });
    fs.writeFileSync(SAVED, broken);
    assert.equal(visitors().validationRules.pledgeMinLength, builtIn.validationRules.pledgeMinLength);
    const { problem } = store.readNote();
    assert.match(problem, /has no usable value for validationRules\.pledgeMinLength and validationRules\.pledgeMaxLength/);
    const [status, sentence] = await put('/parameters/layoutSettings', { step1Columns: 2 });
    assert.equal(status, 409, sentence);
    assert.match(sentence, /Open Kiosk Settings, check every setting and save there first/);
    assert.equal(fs.readFileSync(SAVED, 'utf8'), broken, 'nothing was saved over it');
    // the whole page is saved again
    assert.equal(store.writeParametersConfig(store.readParametersConfig()), true);
    assert.equal(store.readParametersConfig() && store.readNote().problem, null);
    const copies = fs.readdirSync(DIR).filter((name) => name.startsWith('parametersConfig.damaged-'));
    assert.ok(copies.some((name) => fs.readFileSync(at(name), 'utf8') === broken), 'a copy of the file from before');
});

test('a pledge text or a list that is no text or no list breaks nothing, and the listed pledges are there', () => {
    for (const contentSettings of [{ pledgePresets: [] }, { pledgePresets: [{ id: 'x', text: { toString: 1 } }] }, { pledgePresets: 'x' }, { pledgePresets: null }, null, 'x']) {
        fs.writeFileSync(SAVED, JSON.stringify({ contentSettings, validationRules: { nameMinLength: { toString: 1 } } }));
        assert.ok(visitors().contentSettings.pledgePresets.length >= LENGTHS.length, JSON.stringify(contentSettings));
        if (contentSettings?.pledgePresets?.length !== 1) assert.match(store.readNote().problem, /contentSettings/, JSON.stringify(contentSettings));
    }
});

test('rules that let visitors through are saved as they are', async () => {
    for (const save of WAYS) {
        for (const rules of [
            // 0 is no limit for a length, and the usual 5 MB for a photo
            { allowedPhotoFormats: ['png'] }, { maxPhotoFileSizeMb: 5 }, { maxPhotoFileSizeMb: 0 }, { nameMinLength: 3, nameMaxLength: 3 },
            { nameMinLength: 3, nameMaxLength: 0 }, { nameMinLength: 255, nameMaxLength: 300 }, { pledgeMinLength: SHORTEST, pledgeMaxLength: LONGEST }, { pledgeMinLength: 0, pledgeMaxLength: 0 }
        ]) {
            assert.deepEqual(await save(rules), [200, undefined], JSON.stringify(rules));
            for (const [key, value] of Object.entries(rules)) assert.deepEqual([saved().validationRules[key], visitors().validationRules[key]], [value, value]);
        }
    }
    // the spaces around a pledge do not count, for the server neither
    fs.writeFileSync(SAVED, JSON.stringify({ contentSettings: { pledgePresets: [{ ...builtIn.contentSettings.pledgePresets[0], text: `${builtIn.contentSettings.pledgePresets[0].text}${' '.repeat(90)}` }] } }));
    assert.deepEqual(await put('/parameters/validationRules', { pledgeMaxLength: LONGEST }), [200, undefined]);
    // the page compares the ending of the file name, in small letters and without the dot
    assert.deepEqual(await put('/parameters/validationRules', { allowedPhotoFormats: ['.JPG', ' png ', 'jpg'] }), [200, undefined]);
    assert.deepEqual([saved(), visitors()].map((settings) => settings.validationRules.allowedPhotoFormats), [['jpg', 'png'], ['jpg', 'png']]);
    assert.deepEqual(await put('/parameters/validationRules', { allowedPhotoFormats: 'png, webp' }), [200, undefined]); // one text with commas, as the box has it
    assert.deepEqual(visitors().validationRules.allowedPhotoFormats, ['png', 'webp']);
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

test('the message of the thank you screen may be empty while there is a subtitle, which the page takes then', async () => {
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
    const look = () => { vm.runInContext('updateParameterPreview()', page); return ['details', 'questions', 'pledge', 'thanks-title', 'thanks-footer'].map((key) => shown[key]); };
    assert.deepEqual(look(), ['own param-detailsPrompt', 'own param-feedbackPrompt', 'own param-pledgePrompt', 'own param-thankYouTitle', 'own param-thankYouFooter']);
    Object.assign(typed, { 'param-detailsPrompt': 'Hello', 'param-thankYouFooter': 'See you again' });
    assert.deepEqual(look().filter((text) => !text.startsWith('own')), ['Hello', 'See you again']);
    // the page writes the earned badge over the message, so the sketch promises neither the message nor the subtitle
    const html = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.html'), 'utf8');
    assert.doesNotMatch(html, /data-pa-(text|show)="thanks-(message|subtitle)"/);
    assert.equal(Object.keys(shown).some((key) => /message|subtitle/.test(key)), false);
});
// <Jun Kai end>
