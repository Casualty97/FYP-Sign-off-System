// Owner: Role 3, Jun Kai.
// What the admin pages say when the server gave no answer: not known, never a default that looks like one. The real page
// files run here with a fake page whose every request fails, or answers what the test gives. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const admin = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin', name), 'utf8').split('\r\n').join('\n');
const html = admin('admin.html');
const settle = async () => { for (let i = 0; i < 40; i++) await new Promise(setImmediate); };

// answers: { 'part of the address': body }; an address that is not in it fails
function pageOf(files, answers = {}) {
    const parts = {}, heard = {};
    const element = (id) => ({ id, textContent: '', innerHTML: '', value: '', checked: true, disabled: false, hidden: false, style: {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} },
        setAttribute() {}, removeAttribute() {}, addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], contains: () => false });
    const document = { getElementById: (id) => (html.includes(`id="${id}"`) || /^(gmail|outlook|smtp)-/.test(id) ? (parts[id] ??= element(id)) : null), querySelector: () => null, querySelectorAll: () => [],
        addEventListener: (type, fn) => { (heard[type] = heard[type] || []).push(fn); } };
    const page = vm.createContext({
        document, answers, AbortSignal, console: { log() {}, warn() {}, error() {}, debug() {} }, setTimeout() {}, clearTimeout() {}, setInterval() {}, clearInterval() {}, localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => 'tester' },
        uiPill: (tone, words) => words, uiIcon: () => '', escapeHtml: String, escapeHtmlSafe: String, uiFileProblem() {}, showNotification() {},
        fetch: async (url) => {
            const key = Object.keys(answers).find((part) => url.includes(part));
            return { ok: !!key, status: key ? 200 : 500, json: async () => (key ? { success: true, ...answers[key] } : { success: false, error: 'x' }) };
        }
    });
    page.window = page;
    files.forEach((name) => vm.runInContext(admin(name), page, { filename: name }));
    return { page, parts, heard, answers, text: (id) => parts[id].textContent || parts[id].innerHTML };
}

test('Operating Hours: a mode that could not be read is not "Automatic mode: on", and it is asked for again', async () => {
    const p = pageOf(['js/historyLines.js', 'js/serverControl.js']);
    await p.page.loadAutomationStatus();
    assert.deepEqual([p.text('mode-status'), p.text('mode-description'), p.parts['auto-mode-toggle'].disabled, p.parts['manual-controls'].hidden, p.parts['now-controls'].hidden],
        ['Mode not known', 'The mode could not be read. The page tries again every minute.', true, true, true]);
    // the next refresh of the page reads it
    p.answers['/automation'] = { automation: { enabled: true, mode: 'manual', events: [] }, list: { unknown: false, key: 'k', schedules: [] }, plan: { error: 'x' } };
    p.page.renderAutomationStatus = () => {};
    await p.page.loadAutomationStatus();
    await settle();
    assert.deepEqual([p.text('mode-status'), p.parts['auto-mode-toggle'].disabled, p.parts['now-controls'].hidden], ['Automatic mode: off', false, false]);
    // before the first answer the page itself claims nothing either
    assert.match(html, /id="auto-mode-toggle"[^>]* disabled/);
    assert.match(html, /id="mode-status" class="ui-mode-label">Reading the mode</);
});

test('Operating Hours: an old "Kiosk open" does not stay when the kiosk can no longer be checked', async () => {
    const p = pageOf(['js/historyLines.js', 'js/serverControl.js'], { '/server/status': { kiosk_running: true, kiosk: { open: true } } });
    await p.page.checkServerStatus();
    assert.equal(p.text('policy-now'), 'Kiosk open');
    delete p.answers['/server/status'];
    await p.page.checkServerStatus();
    assert.deepEqual([p.text('policy-now'), p.text('server-status-indicator')], ['Not known', 'Status unknown']);
    p.answers['/server/status'] = { kiosk_running: true, kiosk: { open: true } };
    await p.page.checkServerStatus();
    p.page.fetch = async () => { throw new Error('no network'); };
    await p.page.checkServerStatus();
    assert.equal(p.text('policy-now'), 'Not known');
});

test('Operating Hours: a history that could not be read is not an empty one, and hours read like on every other page', async () => {
    const p = pageOf(['js/historyLines.js', 'js/serverControl.js']);
    await p.page.loadAutomationStatus();
    assert.match(p.text('automation-events'), /The history could not be read/);
    assert.deepEqual(['automation-next-stop-hint', 'automation-next-start-hint', 'policy-now-hint'].map(p.text), Array(3).fill('Could not be read'));
    const hours = (start_time, end_time) => p.page.policyHoursText({ start_time, end_time });
    assert.deepEqual([hours('09:00', '18:00'), hours('12:30', '00:15')], ['9:00 am to 6:00 pm', '12:30 pm to 12:15 am next day']);
});

test('Users: a list that did not load has no count, and Mail Account cannot save what it never read', async () => {
    const users = pageOf(['js/users.js']);
    users.page.usersSetCount('deleted', 3);
    users.page.showUsersLoadError('deleted', 'x');
    assert.equal(users.text('users-count-deleted'), '–');
    assert.doesNotMatch(html, /id="users-count-(active|deleted)">0</);

    const mail = pageOf(['js/email.js']);
    await mail.page.loadEmailConfig();
    await settle();
    assert.equal(mail.parts['email-save'].disabled, true);
    assert.match(mail.text('email-status'), /The saved settings could not be read: x\. Press Reset to try again\./);
    assert.equal(mail.text('email-health-line'), 'Status not available', 'it does not check for ever');
    assert.match(mail.text('email-preview-empty'), /^The preview could not be built/);
    mail.answers['/email-config'] = { config: { provider: 'gmail' } };
    await mail.page.loadEmailConfig();
    assert.equal(mail.parts['email-save'].disabled, false);
});

test('System Health: before any answer the cards and the tablets are not known, and a later failure keeps what was read', async () => {
    const source = admin('js/health.js'), failed = /if \(!healthLast\) \{[^}]*is-skeleton[\s\S]*?\n {8}\}/.exec(source)[0];
    const run = (healthLast) => {
        const side = { innerHTML: 'Checking' }, tablets = { innerHTML: 'Loading' };
        const page = vm.createContext({ healthLast, uiPill: (tone, words) => words, document: { getElementById: () => tablets, querySelectorAll: () => [{ removeAttribute() {}, querySelector: () => side }] } });
        vm.runInContext(failed, page);
        return [side.innerHTML, tablets.innerHTML.replace(/<[^>]*>/g, '')];
    };
    assert.deepEqual(run(null), ['Not known', 'The tablets could not be read.']);
    assert.deepEqual(run({ checks: [] }), ['Checking', 'Loading']);
});
// <Jun Kai end>
