// Owner: Role 3, Jun Kai.
// Unit tests for the two switches of the visitor email under Kiosk Settings, "Photo thank you email" and "Badge details in
// the email" (sendThankYouEmail in backend/features/email/service.js), and for the sketch of the email on that page. The
// settings file and the photo lie in a temp folder and a stand in takes the emails. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('node:vm');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'mail-switches-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const at = (name) => path.join(DIR, name);
Object.assign(require('../../backend/core/paths'), { dataFile: at, DATA: DIR, UPLOADS: at('uploads') });
fs.mkdirSync(at('uploads/photos'), { recursive: true });
fs.writeFileSync(at('uploads/photos/made-up.jpg'), 'a picture');
const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
let count = (done) => setImmediate(done, null, { n: 0 }); // the count every visitor email waits for
stub('../../backend/core/db', { get: (sql, params, done) => count(done), all: (sql, params, done) => setImmediate(done, null, []) });
const ACCOUNT = { provider: 'custom', custom: { host: 'mail.example.test', port: 587, user: 'made-up', pass: 'made up' } };
let saved = ACCOUNT;
stub('../../backend/features/email/configStore', { getEmailConfig: () => saved, emailConfigProblem: () => null, emailConfigState: () => 'ok', emailConfigMark: () => (saved === ACCOUNT ? 'one' : saved.mark || 'two') });
let mails = [];
require('nodemailer').createTransport = () => ({ sendMail: async (mail) => { mails.push(mail); return { messageId: 'x', accepted: [mail.to] }; } });
for (const level of ['log', 'debug', 'warn', 'error']) console[level] = () => {};

const { onPurpose } = require('../../backend/core/log');
const traceContext = require('../../backend/core/traceContext');
const service = require('../../backend/features/email/service');
const switches = (flags) => fs.writeFileSync(at('parametersConfig.json'), JSON.stringify({ featureFlags: flags }));
const ON = { thankYouEmailEnabled: true, badgeEmailEnabled: true };
const PHOTO_SENTENCE = /Attached below is your commemorative photo/;
const send = (options = {}) => service.sendThankYouEmail('Alex', 'alex@example.test', 'made-up.jpg', 'I pledge to refill my bottle.', { pledgeTopics: ['climate-change'], ...options });
// what the visitor finds in the email: [photo, badge]
const inIt = ({ attachments, html, text }) => {
    const photo = attachments.length === 1;
    for (const body of [html, text]) assert.equal(PHOTO_SENTENCE.test(body), photo, 'the text speaks of a photo only when there is one');
    assert.equal(/cid:visit_photo/.test(html), photo);
    const badge = /Visitor passport badge/.test(html);
    for (const body of [html, text]) assert.equal(/Badge earned|Climate Champion/.test(body), badge, 'the text names a badge only when there is one');
    return [photo, badge];
};
test.beforeEach(() => { mails = []; });

test('each switch takes its own part out of the email, and with both off no email goes out', async () => {
    for (const [flags, expected] of [
        [ON, [true, true]], [{}, [true, true]], // a settings file from before the switches
        [{ ...ON, thankYouEmailEnabled: false }, [false, true]], [{ thankYouEmailEnabled: false }, [false, true]], [{ ...ON, badgeEmailEnabled: false }, [true, false]]
    ]) {
        switches(flags);
        assert.equal((await send()).success, true);
        assert.deepEqual(inIt(mails.pop()), expected, JSON.stringify(flags));
    }
    switches({ thankYouEmailEnabled: false, badgeEmailEnabled: false });
    const { success, error } = await send();
    assert.deepEqual([success, mails.length], [false, 0]);
    assert.match(error, /^Both visitor emails are switched off in Kiosk Settings/);
    assert.ok(onPurpose.has(error), 'the line in the log is no server error');
});

test('an email that was asked for without the badge stays without it', async () => {
    switches(ON);
    await send({ includeBadge: false });
    assert.deepEqual(inIt(mails[0]), [true, false]);
});

test('an email that waits follows the switches of the moment it goes out', async () => {
    const waits = async (after) => {
        switches(ON);
        const counted = new Promise((resolve) => { count = (done) => { switches(after); setImmediate(done, null, { n: 0 }); resolve(); }; });
        const notes = [];
        const sending = traceContext.runWith({ mark: (step, detail) => notes.push([step, detail]) }, () => send({ badges: [{ badgeName: 'Climate Champion' }], badgeName: 'Climate Champion', badgeNames: 'Climate Champion' })); // as the sign off sends it
        await counted;
        await sending;
        count = (done) => setImmediate(done, null, { n: 0 });
        return notes.pop();
    };
    assert.deepEqual(await waits({ ...ON, thankYouEmailEnabled: false }), ['email_done', { success: true }]);
    assert.deepEqual(inIt(mails.pop()), [false, true]);
    assert.deepEqual(await waits({ ...ON, badgeEmailEnabled: false }), ['email_done', { success: true }]);
    assert.deepEqual(inIt(mails.pop()), [true, false]);
    assert.deepEqual(await waits({ thankYouEmailEnabled: false, badgeEmailEnabled: false }), ['email_done', { success: false, none: true, why: 'off' }]);
    assert.equal(mails.length, 0);
});

test('why an email did not go out reaches the record of the sign off as one word, and never as a text', async () => {
    switches(ON);
    let files = 0, watched = null;
    const { createTransport } = require('nodemailer'), notes = [], refused = Object.assign(new Error("Can't send mail - all recipients were rejected: 550 5.1.1 <alex@example.test>"), { code: 'EENVELOPE', responseCode: 550 });
    const sent = async (fail, email = 'alex@example.test') => {
        saved = { ...ACCOUNT, mark: `file ${files += 1}` }; // another file, so the next email makes its login again
        require('nodemailer').createTransport = () => ({ use: (step) => { watched = step; }, sendMail: async (mail) => { fail(mail.stages); return { messageId: 'x', accepted: [] }; } });
        const { why } = await traceContext.runWith({ mark: (step, detail) => notes.push([step, detail]) }, () => service.sendThankYouEmail('Alex', email, 'made-up.jpg', 'x', {}));
        return [why, notes.pop()[1]];
    };
    try {
        assert.deepEqual(await sent(() => { throw refused; }), ['address', { success: false, why: 'address' }]);
        assert.deepEqual(await sent((stages) => { stages.whole = true; throw Object.assign(new Error('x'), { code: 'ECONNECTION' }); }), ['unsure', { success: false, why: 'unsure' }]);
        assert.deepEqual(await sent(() => { throw Object.assign(new Error('x'), { code: 'ECONNECTION' }); }), ['unreachable', { success: false, why: 'unreachable' }], 'nothing of the email before counts');
        assert.deepEqual(await sent(() => { throw new Error('odd'); }), [null, { success: false }]);
        assert.deepEqual(await sent(() => {}, 'no address'), ['own', { success: false, why: 'own' }]);
        assert.deepEqual(await sent(() => {}), [undefined, { success: true }]);
        assert.equal(watched, 'stream', 'every login is watched, else "unsure" would never be said');
    } finally { require('nodemailer').createTransport = createTransport; saved = ACCOUNT; }
});

test('without a mail account no email is tried, whatever the switches say, and the line in the log is no server error', async () => {
    saved = { provider: 'gmail' };
    test.after(() => { saved = ACCOUNT; });
    for (const flags of [ON, { ...ON, badgeEmailEnabled: false }]) {
        switches(flags);
        const answer = await send();
        assert.deepEqual([answer, mails.length], [{ success: false, refused: true, why: 'account', error: 'The kiosk has no mail account, so no email was sent. It is entered on the Mail Account page.' }, 0]);
        assert.ok(onPurpose.has(answer.error));
    }
    saved = ACCOUNT;
    assert.equal((await send()).success, true, 'an account that is entered counts at once');
});

test('the preview of the Mail Account page can still be built with both switches off, and without a mail account', async () => {
    const preview = async () => {
        const kept = [];
        await service.sendThankYouEmail('Alex', 'alex@example.test', null, 'x', { previewTransport: { sendMail: async (mail) => { kept.push(mail); return { messageId: 'x', accepted: [] }; } } });
        return inIt(kept[0]);
    };
    switches({ thankYouEmailEnabled: false, badgeEmailEnabled: false });
    assert.deepEqual(await preview(), [false, false]);
    switches(ON);
    saved = { provider: 'gmail' };
    try { assert.equal((await preview()).length, 2); } finally { saved = ACCOUNT; }
});

test('Kiosk Settings shows the email a visitor gets for each pair of switches', () => {
    const js = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/parameters.js'), 'utf8').replace(/\r\n/g, '\n');
    const html = fs.readFileSync(path.join(__dirname, '../../frontend/admin/admin.html'), 'utf8');
    const checked = {};
    const texts = {};
    const shown = {};
    const element = () => ({ dataset: { paPreview: 'email' }, style: { setProperty() {}, removeProperty() {} }, classList: { toggle() {} } });
    const preview = {
        ...element(), querySelector: element,
        querySelectorAll: (selector) => {
            const [, kind, key] = /^\[data-pa-(text|show)="(.*)"\]$/.exec(selector) || [];
            if (!kind) return [];
            if (key.startsWith('mail')) assert.ok(html.includes(`data-pa-${kind}="${key}"`), `${key} is on the page`);
            return [{ set textContent(value) { texts[key] = value; }, set hidden(value) { shown[key] = !value; } }];
        }
    };
    const page = vm.createContext({
        document: { getElementById: (id) => (id === 'pa-preview' ? preview : { ...element(), querySelector: element }) },
        getInputValue: () => '', getCheckedValue: (id) => checked[id] === true, getRadioBoolean: () => false, normalizeHexColor: (value, other) => other, clampNumber: (value, a, b, other) => other
    });
    vm.runInContext(js.slice(js.indexOf('const PARAMETER_EMAIL_DEFAULTS'), js.indexOf('\nfunction bindParameterPreview')), page);
    const look = (photo, badge) => {
        checked['flag-thankYouEmailEnabled'] = photo;
        checked['flag-badgeEmailEnabled'] = badge;
        vm.runInContext('updateParameterPreview()', page);
        return [shown['mail-photo'], shown['mail-badge'], shown['mail-off'], shown['mail-no-photo'], shown['mail-on'], PHOTO_SENTENCE.test(texts['mail-intro'])];
    };
    assert.deepEqual(look(true, true), [true, true, false, false, true, true]);
    assert.deepEqual(look(false, true), [false, true, false, true, true, false]);
    assert.deepEqual(look(true, false), [true, false, false, false, true, true]);
    assert.deepEqual(look(false, false), [false, false, true, false, false, false]);
});
// <Jun Kai end>
