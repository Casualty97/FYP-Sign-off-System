// Owner: Role 3, Jun Kai.
// Settings that were typed on an admin page and not saved: nobody loses one without being asked, and nobody is asked when
// nothing differs. The real page files run with a stand in for the browser (helpers/unsavedPage.js).
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { open, settle } = require('./helpers/unsavedPage');
const theme = require('./helpers/themePage');

const read = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin', name), 'utf8');
const TEXTS = { 'form-ui': { background: 'sky', landingTitle: 'Welcome', landingSubtitle: 'Sign off here', showLandingPageQRCode: true } };
const COUNTDOWN = { 'countdown-management': { countdown_seconds: 5 } };
// one function of a page file by itself
const part = (file, name) => read(`js/${file}.js`).split('\r\n').join('\n').match(new RegExp(`^(?:async )?function ${name}\\(.*?^}$`, 'ms'))[0];
const FIELDS = ['fm-bg', 'fm-title', 'fm-subtitle'];

async function texts(typed = 'Typed title') {
    const p = open(TEXTS);
    await p.show('form-management');
    if (typed) p.type('fm-title', typed);
    return p;
}

test('leaving with a typed value asks once and names it: Stay keeps all, Leave goes to the page that was clicked', async () => {
    const p = await texts();
    await p.show('audit');
    assert.equal(p.asked.length, 1);
    const { title, message, cancelText, confirmText } = p.asked[0];
    assert.deepEqual([title, message, cancelText, confirmText], ['Leave without saving?', 'Not saved yet: fm-title. Press Stay to go back and save.', 'Stay', 'Leave without saving']);
    assert.deepEqual([p.page(), p.value('fm-title'), p.steps[p.at]], ['form-management', 'Typed title', '#form-management']);
    p.answer = true;
    await p.show('audit');
    assert.deepEqual([p.asked.length, p.page(), p.steps[p.at]], [2, 'audit', '#audit']);
    await p.show('form-management');
    assert.deepEqual([p.value('fm-title'), p.names()], ['Welcome', []]);
    await p.show('dashboard');
    assert.equal(p.asked.length, 2, 'a page that holds nothing typed any more does not ask');
});

test('the page that is open already just stays when its menu link is clicked again', async () => {
    const p = await texts();
    await p.show('form-management');
    assert.deepEqual([p.asked.length, p.value('fm-title'), p.names()], [0, 'Typed title', ['fm-title']]);
});

test('the keyboard goes back to the field after Stay, and to the heading of the new page after Leave with the keyboard', async () => {
    const p = await texts(), link = p.element('link');
    p.fire('pointerdown', {});
    link.focus();
    await p.show('audit');
    assert.equal(p.focused.id, 'fm-title');
    p.answer = true;
    p.fire('keydown', {});
    await p.show('audit');
    assert.equal(p.heading, true);
});

test('the keyboard after Stay: the menu button when no field had it, and never a field that went away', async () => {
    const p = await texts(''), button = p.element('nav-menu-btn');
    p.ctx.navMenuButton = () => button;
    p.type('fm-title', 'Typed title');
    p.run('unsavedField = null');
    p.focused = null; // the link of the narrow menu was hidden with it
    await p.show('audit');
    assert.equal(p.focused?.id, 'nav-menu-btn');
    p.get('fm-title').isConnected = false;
    p.run("unsavedField = document.getElementById('fm-title')");
    p.focused = null;
    await p.show('audit');
    assert.deepEqual([p.focused?.id, p.page()], ['nav-menu-btn', 'form-management']);
});

test('the keyboard goes back to the field after Stay when the page search had it, because the search closes', async () => {
    const p = await texts();
    p.fire('keydown', {});
    p.focused = null;
    await p.show('audit');
    assert.equal(p.focused?.id, 'fm-title');
    const link = p.element('link'), button = p.element('nav-menu-btn');
    p.ctx.navMenuButton = () => button;
    link.focus();
    await p.show('audit');
    assert.equal(p.focused.id, 'link', 'a link of the menu keeps the keyboard');
    // the search itself and a field in a window are no fields of the page
    for (const box of [null, p.element('a-window')]) {
        const other = p.field('other', { closest: (selector) => (box && selector === '.page.active' ? {} : null) });
        p.window = box;
        p.fire('focusin', { target: other });
        p.window = null;
        p.fire('focusin', { target: p.element('no-field', { closest: () => ({}) }) });
        p.fire('pointerdown', {});
        link.focus();
        await p.show('audit');
        assert.equal(p.focused.id, 'fm-title');
    }
});

test('Stay keeps the place of the page, also when the links of the narrow menu above it were scrolled to', async () => {
    const p = await texts(), at = (id) => ({ target: { closest: (selector) => (selector === id || (id === '#nav-menu-btn' && selector === '#admin-sidebar') ? {} : null) } });
    const places = [];
    p.ctx.scrollTo = (x, y) => places.push(y);
    const stay = async (...steps) => { for (const [id, top] of steps) { p.ctx.scrollY = top; p.fire('pointerdown', at(id)); } await p.show('audit'); };
    await stay(['#nav-menu-btn', 40], ['#admin-sidebar', 700]);
    await stay(['#admin-sidebar', 300]);
    await stay(['#nav-menu-btn', 40], ['.page', 90]);
    assert.deepEqual(places, [40, 300, 90]);
});

test('nothing is asked when the values are the same as before', async () => {
    const p = await texts();
    p.type('fm-title', 'Welcome');
    assert.deepEqual(p.names(), [], 'typed and changed back');
    await p.show('audit');
    assert.deepEqual([p.asked.length, p.page(), p.closing()], [0, 'audit', false]);
    const c = open(COUNTDOWN);
    Object.assign(c.get('timer-countdown-seconds'), { inputMode: 'numeric' });
    await c.show('timer-countdown');
    c.type('timer-countdown-seconds', '05');
    assert.deepEqual(c.names(), [], '05 is 5');
    c.type('timer-countdown-seconds', '');
    assert.deepEqual(c.names(), ['timer-countdown-seconds'], 'an emptied field is a change');
});

test('values that come late are no change, also when the page is left before they are there', async () => {
    const p = open(TEXTS);
    p.late = 1;
    await p.show('form-management');
    assert.deepEqual(p.names(), []);
    await p.show('audit');
    assert.deepEqual([p.asked.length, p.page()], [0, 'audit']);
    await p.answers();
    p.late = 1;
    await p.show('form-management');
    await p.answers();
    assert.deepEqual([FIELDS.map(p.value), p.names()], [['sky', 'Welcome', 'Sign off here'], []]);
});

test('a load that ends late does not write over what somebody typed meanwhile, and the caret stays', async () => {
    const p = open(TEXTS);
    p.late = 1;
    await p.show('form-management');
    p.type('fm-title', 'Early', 2);
    await p.answers();
    assert.deepEqual(FIELDS.map(p.value), ['sky', 'Early', 'Sign off here']);
    assert.deepEqual([p.names(), p.get('fm-title').selectionStart], [['fm-title'], 2]);
    p.type('fm-title', 'Welcome');
    assert.deepEqual(p.names(), [], 'the value that came is the one to compare with');
    const c = open(COUNTDOWN); // a number field has no caret to set
    c.late = 1;
    await c.show('timer-countdown');
    c.type('timer-countdown-seconds', '9');
    await c.answers();
    assert.deepEqual([c.value('timer-countdown-seconds'), c.names()], ['9', ['timer-countdown-seconds']]);
    // the switch and the choice are fields too
    const q = open(TEXTS);
    q.late = 1;
    await q.show('Feedback-page-QR');
    q.type('qr-code-toggle', false);
    q.type('qr-code-toggle', true);
    q.type('qr-code-toggle', false);
    await q.answers();
    assert.equal(q.get('qr-code-toggle').checked, true, 'off is what the switch showed before the answer, so nothing was typed');
});

test('a load that fails keeps what was typed', async () => {
    const p = await texts();
    p.ctx.fetch = async () => { throw new TypeError('Failed to fetch'); };
    await p.run('loadFormUISettings()');
    assert.deepEqual([p.value('fm-title'), p.names()], ['Typed title', ['fm-title']]);
});

test('after a save that worked nothing is asked, after one that failed it is', async () => {
    const p = await texts();
    p.fail = true;
    await p.run('saveFormUISettings()');
    assert.deepEqual([p.sent.length, p.names()], [1, ['fm-title']]);
    p.fail = false;
    await p.run('saveFormUISettings()');
    assert.deepEqual([p.sent[1].landingTitle, p.names()], ['Typed title', []]);
    await p.show('audit');
    assert.deepEqual([p.asked.length, p.page()], [0, 'audit']);
});

test('the saves of the mail account, the QR code and the AI cache choice: no question after a yes, one after a no', async () => {
    for (const [page, id, before, after, save] of [
        ['email-management', 'sender-email', '', 'kiosk@example.com', 'saveEmailConfig()'],
        ['Feedback-page-QR', 'qr-code-toggle', true, false, 'saveLandingPageQR()'],
        ['feedback-report', 'ai-cache-storage-mode', 'both', 'file', 'saveCacheStorageMode()']]) {
        const p = open(TEXTS, { loadCacheStorageMode: async () => {}, setCacheStorageStatus() {} });
        if (page === 'feedback-report') { p.element('feedback-report-page'); p.field(id, { value: before, options: ['both', 'file'] }); p.run(`unsavedOpened('${page}')`); } else await p.show(page);
        assert.deepEqual(p.names(), [], page);
        p.type(id, after);
        assert.deepEqual(p.names(), [id]);
        p.fail = true;
        await p.run(save);
        assert.deepEqual(p.names(), [id], `${page}: refused`);
        p.fail = false;
        await p.run(save);
        assert.deepEqual([p.names(), p.closing()], [[], false], `${page}: saved`);
    }
});

test('while a save is on its way it is not saved yet, and what is typed then stays a change', async () => {
    const c = open(COUNTDOWN);
    await c.show('timer-countdown');
    c.type('timer-countdown-seconds', '9');
    c.late = 1;
    const saving = c.run('saveTimerCountdownSetting()');
    await c.show('audit');
    assert.deepEqual([c.asked.length, c.page()], [1, 'timer-countdown']);
    c.type('timer-countdown-seconds', '7');
    await c.answers();
    await saving;
    assert.deepEqual([c.sent[0].countdown_seconds, c.value('timer-countdown-seconds'), c.names()], [9, '7', ['timer-countdown-seconds']]);
    c.type('timer-countdown-seconds', '9');
    assert.deepEqual(c.names(), []);
});

test('a save that ends after its page was left changes nothing on the next visit', async () => {
    const c = open(COUNTDOWN);
    await c.show('timer-countdown');
    c.type('timer-countdown-seconds', '9');
    c.late = 1;
    const saving = c.run('saveTimerCountdownSetting()');
    c.answer = true;
    await c.show('audit');
    c.late = 0;
    await c.show('timer-countdown');
    c.type('timer-countdown-seconds', '9');
    await c.answers();
    await saving;
    assert.deepEqual(c.names(), ['timer-countdown-seconds'], 'the page shows 5 as saved until it is loaded again');
});

test('Back, Forward and an address ask as well: Stay goes back to the step of the open page, Leave opens the address', async () => {
    const p = open(TEXTS);
    await p.address('#audit');
    await p.address('#form-management');
    p.type('fm-title', 'Typed title');
    await p.address('', -1);
    assert.deepEqual([p.asked.length, p.page(), p.went, p.at, p.steps], [1, 'form-management', 1, 2, ['', '#audit', '#form-management']]);
    assert.equal(p.value('fm-title'), 'Typed title');
    p.answer = true;
    await p.address('', -1);
    assert.deepEqual([p.asked.length, p.page(), p.at], [2, 'audit', 1]);
});

test('the listeners that open an incident from the address wait for the answer too', async () => {
    const p = await texts(), heard = [];
    p.ctx.addEventListener('hashchange', () => heard.push(p.steps[p.at]));
    await p.address('#incident=4');
    assert.deepEqual([p.asked.length, heard, p.page()], [1, [], 'form-management']);
    p.answer = true;
    await p.address('#incident=4');
    assert.deepEqual([heard, p.names()], [['#incident=4'], []]);
});

test('a refresh and a closed tab use the question of the browser, only with a change and while somebody is signed in', async () => {
    const p = await texts('');
    assert.equal(p.closing(), false);
    p.type('fm-title', 'Typed title');
    assert.equal(p.closing(), true);
    p.session.delete('loggedUser');
    assert.equal(p.closing(), false, 'a session that ended never waits');
    assert.doesNotMatch(read('js/visitorArchive.js'), /beforeunload/, 'one way for every page');
});

test('the two sign out buttons ask, the end of a session does not', async () => {
    const p = await texts();
    await p.press('handleLogout()');
    assert.deepEqual([p.signedOut, p.asked[0].title, p.asked[0].confirmText], [0, 'Sign out without saving?', 'Sign out without saving']);
    p.answer = true;
    await p.press('handleLogout()');
    assert.deepEqual([p.signedOut, p.asked.length], [1, 2]);
    const q = await texts();
    q.ctx.handleLogout();
    assert.deepEqual([q.signedOut, q.asked.length], [1, 0]);
    assert.equal(read('admin.html').match(/<button[^>]*onclick="handleLogout\(\)"/g).length, 2, 'Logout, and Sign out now in the warning');
});

test('the small print of the questions', async () => {
    const p = await texts();
    await p.press('handleLogout()');
    assert.equal(p.asked[0].message, 'Not saved yet: fm-title. Press Stay to go back and save.', 'no window is open');
    assert.equal(p.fire('beforeunload', {}).returnValue, '', 'for browsers that read only this');
    p.type('fm-title', 'Welcome');
    await p.press('handleLogout()');
    assert.deepEqual([p.asked.length, p.signedOut], [1, 1], 'nothing changed: it signs out at once');

    const q = open({}, { questionEditIsDirty: () => true, questionAddIsDirty: () => false });
    q.run("unsavedOpened('questions')");
    q.fire('click', { target: { closest: () => null } }); // a page without a button that loads it again
    await q.settle();
    assert.equal(q.asked.length, 0);

    const t = open();
    t.run("themeUnsaved = true; unsavedOpened('theme-settings')");
    assert.deepEqual(t.names(), ['your colour changes']);
    t.run('themeUnsaved = false');
    assert.deepEqual(t.names(), []);
});

test('Leave opens the new page at its top, and gives its heading the keyboard only when the keyboard was used', async () => {
    const p = await texts(), places = [];
    p.ctx.scrollTo = (x, y) => places.push(y);
    p.ctx.scrollY = 300;
    p.answer = true;
    p.fire('pointerdown', {});
    await p.show('audit');
    assert.deepEqual([places.at(-1), p.heading, p.page()], [0, undefined, 'audit']);
});

test('a link of the menu: the page goes to its top at once only when nothing is asked', async () => {
    const p = await texts(), places = [];
    p.ctx.scrollTo = (x, y) => places.push(y);
    p.ctx.Element = Object;
    const click = () => p.fire('click', { target: { closest: (selector) => (selector.startsWith('a[href="#"]') ? {} : null) } });
    click();
    assert.deepEqual(places, []);
    p.type('fm-title', 'Welcome');
    click();
    assert.deepEqual(places, [0]);
});

test('the address changes again while the question is open: Leave opens the one that was asked about, Stay names the open page', async () => {
    const p = await texts();
    let say;
    p.ctx.uiConfirm = () => new Promise((go) => { say = go; });
    await p.address('#audit');
    p.steps[p.at] = '#timer-countdown'; // the browser went on, its event was held as well
    say(false);
    await p.settle();
    assert.deepEqual([p.page(), p.steps[p.at], p.went], ['form-management', '#form-management', undefined]);
    await p.address('#audit');
    p.steps[p.at] = '#timer-countdown';
    say(true);
    await p.settle();
    assert.deepEqual([p.steps[p.at], p.page()], ['#audit', 'audit']);
});

test('an address that was written over the step of the open page: Stay writes its name back and loads nothing again', async () => {
    const p = await texts();
    p.run("unsavedStep = unsavedPlace()");
    p.steps[p.at] = '#audit';
    p.fire('hashchange', { oldURL: 'http://x/admin#form-management', newURL: 'http://x/admin#audit' });
    await p.settle();
    assert.deepEqual([p.asked.length, p.went, p.steps[p.at], p.value('fm-title')], [1, undefined, '#form-management', 'Typed title'], 'a step of 0 would be a refresh');
});

test('the step back after Stay asks nothing more', async () => {
    const p = await texts();
    await p.address('#audit');
    assert.equal(p.asked.length, 1);
    p.fire('hashchange', { oldURL: 'http://x/admin#audit', newURL: 'http://x/admin#form-management' });
    await p.settle();
    assert.deepEqual([p.steps[p.at], p.asked.length, p.page()], ['#form-management', 1, 'form-management']);
});

test('fields that are drawn later compare with how they were drawn, and a number by its worth', () => {
    const p = open(TEXTS);
    p.element('email-fields', { querySelectorAll: () => [] });
    const all = p.ctx.document.querySelectorAll, drawn = [];
    p.ctx.document.querySelectorAll = (selector) => (selector.includes('#email-fields :is(') ? drawn : all(selector));
    p.run("unsavedOpened('email-management')");
    drawn.push(p.field('one-tick', { type: 'checkbox', checked: true }), p.field('one-choice', { value: 'ssl', options: ['starttls', 'ssl'] }), p.field('one-text', { value: 'a' }), p.field('one-number', { type: 'number', value: '03' }), p.field('one-code', { inputMode: 'numeric', value: '7' }));
    drawn[1].options.push({ value: 'none' });
    const first = p.field('first-choice', { value: 'x', options: ['x', 'y'] });
    first.options.forEach((option) => { option.defaultSelected = false; });
    drawn.push(first);
    p.run("unsavedBase.set('one-number', '3')");
    assert.deepEqual(p.names(), []);
    for (const [field, value, was] of [[drawn[1], 'none', 'ssl'], [drawn[2], 'b', 'a'], [drawn[3], '', '3'], [drawn[4], '08', '7'], [first, 'y', 'x']]) {
        field.value = value;
        assert.deepEqual(p.names(), [field.id]);
        field.value = was;
    }
    drawn[4].value = '07';
    assert.deepEqual(p.names(), [], '07 is 7');
    p.run("unsavedBase.set('one-code', '0')");
    drawn[4].value = '';
    assert.deepEqual(p.names(), ['one-code'], 'empty is not 0');
    p.run("unsavedBase.set('one-code', '7')");
    drawn[4].value = '7';
    drawn[0].checked = false;
    assert.deepEqual(p.names(), ['one-tick']);
});

test('a tick that was typed before a late load stays, and the previews hear of what is put back', async () => {
    const p = open({ 'form-ui': { ...TEXTS['form-ui'], showLandingPageQRCode: false } }), heard = [];
    p.late = 1;
    await p.show('Feedback-page-QR');
    p.type('qr-code-toggle', true);
    p.ctx.addEventListener('change', ({ target }) => heard.push(target.id));
    await p.answers();
    assert.deepEqual([p.get('qr-code-toggle').checked, p.names(), heard], [true, ['qr-code-toggle'], ['qr-code-toggle']]);

    const k = kiosk();
    await k.show('parameter-adjustment');
    const file = k.field('param-picture', { type: 'file', inside: { '[data-pa-group]': { dataset: { paName: 'Photo' } } } });
    k.kiosk.push(file);
    k.type('param-title', 'Typed');
    file.value = 'C:/fakepath/sky.png';
    assert.deepEqual(k.names(), ['Start screen step'], 'a chosen file has its own button');
    const seen = [];
    for (const type of ['input', 'change']) k.ctx.addEventListener(type, ({ target }) => seen.push(`${type} ${target.id} ${target.value}`));
    k.run("populateParameterForm({ 'param-title': 'Now' })");
    assert.deepEqual(seen, ['input param-title Typed'], 'not of the value that is set aside for a moment');
});

test('a button that loads the saved settings again asks first', async () => {
    const p = await texts();
    await p.press('loadFormUISettings()');
    assert.deepEqual([p.asked[0].title, p.asked[0].confirmText, p.value('fm-title')], ['Discard your changes?', 'Discard', 'Typed title']);
    p.answer = true;
    await p.press('loadFormUISettings()');
    assert.deepEqual([p.value('fm-title'), p.names()], ['Welcome', []]);
    await p.press('loadFormUISettings()');
    assert.equal(p.asked.length, 2, 'nothing typed, nothing asked');
    // the page has these buttons, written just so
    for (const name of ['loadFormUISettings', 'loadEmailConfig', 'loadBadgeEmailTemplates', 'loadParameters', 'loadTimerCountdownSetting', 'loadCacheStorageMode']) assert.match(read('admin.html'), new RegExp(`<button[^>]*onclick="${name}\\(\\)"`), name);
});

test('Mail Account: a browser with a saved login does not fill the password by itself', () => {
    const p = open();
    for (const provider of ['gmail', 'outlook', 'custom']) {
        p.get('email-provider').value = provider;
        p.run('renderEmailFields()');
        const passwords = p.get('email-fields').innerHTML.match(/<input[^>]*type="password"[^>]*>/g);
        assert.deepEqual([passwords.length, passwords.every((one) => one.includes('autocomplete="new-password"'))], [1, true], provider);
    }
});

test('Mail Account: another provider that was chosen before the late answer stays, with what was typed in its fields', async () => {
    const p = open({ 'email-config': { config: { provider: 'gmail', senderEmail: 'centre@example.com', gmail: { user: 'saved@example.com', pass: '' } } } });
    p.ctx.addEventListener('change', ({ target }) => { if (p.draws && target.id === 'email-provider') p.run('renderEmailFields()'); }); // its onchange
    p.late = 1;
    await p.show('email-management');
    p.draws = true;
    p.type('email-provider', 'custom');
    p.type('smtp-host', 'mail.example.com');
    await p.answers();
    assert.deepEqual([p.value('email-provider'), p.value('smtp-host'), p.value('sender-email'), p.names()], ['custom', 'mail.example.com', 'centre@example.com', ['email-provider', 'smtp-host']]);
    p.draws = false; // without its fields nothing breaks
    p.run('loadEmailConfig()');
    await p.settle();
    assert.equal(p.value('email-provider'), 'custom');
});

test('Mail Account: another provider and back loses nothing, and is no change', async () => {
    const p = open({ 'email-config': { config: { provider: 'gmail', senderEmail: 'centre@example.com', gmail: { user: 'saved@example.com', pass: '' } } } });
    await p.show('email-management');
    p.type('gmail-user', 'typed@example.com');
    const choose = (name) => { p.type('email-provider', name); p.run('renderEmailFields()'); };
    choose('custom');
    assert.deepEqual(p.names(), ['email-provider'], 'the empty fields of the other account are no change');
    p.type('smtp-host', 'mail.example.com');
    assert.deepEqual(p.names(), ['email-provider', 'smtp-host']);
    choose('gmail');
    assert.deepEqual([p.value('gmail-user'), p.names()], ['typed@example.com', ['gmail-user']]);
    p.type('gmail-user', 'saved@example.com');
    assert.deepEqual(p.names(), []);
    p.answer = true;
    p.type('gmail-user', 'typed@example.com');
    await p.press('loadEmailConfig()');
    choose('custom');
    assert.equal(p.value('smtp-host'), '', 'Reset gives up the fields of the other account too');
});

const [A, B] = ['feedback-completer', 'climate-champion'];
const BADGES = { 'badge-email-templates': { badges: [{ key: A, name: 'Climate' }, { key: B, name: 'Ocean' }], templates: { [A]: { subject: 'One', message: 'Hello', highlights: ['x', 'y'] }, [B]: { subject: 'Two', message: 'Hi', highlights: [] } } } };

test('Badge Emails: the texts of every badge count, not only the ones on the screen', async () => {
    const p = open(BADGES);
    await p.show('badge-email-templates');
    assert.deepEqual([p.names(), p.value('badge-template-highlights')], [[], 'x\ny']);
    p.type('badge-template-subject', 'One, typed');
    p.run(`chooseBadgeEmailTemplate('${B}')`);
    assert.deepEqual([p.names(), p.value('badge-template-subject')], [['Climate'], 'Two']);
    p.type('badge-template-message', 'Hi, typed');
    assert.deepEqual(p.names(), ['Climate', 'Ocean']);
    p.type('badge-template-message', 'Hi');
    assert.deepEqual(p.names(), ['Climate']);
    p.answer = true;
    await p.show('audit');
    await p.show('badge-email-templates');
    p.run(`chooseBadgeEmailTemplate('${A}')`);
    assert.deepEqual([p.value('badge-template-subject'), p.names()], ['One', []], 'Leave gives up all of them');
    p.type('badge-template-subject', 'Typed again');
    p.late = 1;
    await p.show('audit');
    await p.show('badge-email-templates');
    assert.deepEqual([p.value('badge-template-subject'), p.names()], ['One', []], 'also the one that is open, before the texts are loaded again');
});

test('Badge Emails: a text that the server cut is shown as it was saved, and an empty line is no change', async () => {
    const p = open(BADGES), server = p.ctx.fetch, cut = structuredClone(BADGES['badge-email-templates'].templates);
    await p.show('badge-email-templates');
    p.type('badge-template-highlights', 'x\n\ny\n');
    assert.deepEqual(p.names(), []);
    p.type('badge-template-subject', 'A very long subject');
    cut[A].subject = 'A very';
    p.ctx.fetch = async (url, options) => (options?.method === 'PUT' ? { ok: true, json: async () => ({ success: true, templates: cut }) } : server(url, options));
    await p.run('saveBadgeEmailTemplates()');
    assert.deepEqual([p.value('badge-template-subject'), p.names()], ['A very', []]);
});

test('Badge Emails and Questions: a saved text with the line breaks of Windows is no change', async () => {
    const p = open({ 'badge-email-templates': { badges: BADGES['badge-email-templates'].badges, templates: { [A]: { subject: 'One', message: 'Dear\r\nvisitor', highlights: ['x'] } } } });
    await p.show('badge-email-templates');
    assert.deepEqual([p.value('badge-template-message'), p.names()], ['Dear\nvisitor', []]);
    p.type('badge-template-message', 'Dear\n\nvisitor');
    assert.deepEqual(p.names(), ['Climate']);

    const fields = { 'edit-question-form': { dataset: { questionId: '7' } }, 'edit-question-text': { value: 'One\ntwo' }, 'edit-display-order': { value: '1' }, 'edit-is-required': { value: '1' }, 'edit-is-active': { checked: true } };
    const ctx = vm.createContext({ questionsSaving: new Set(), document: { getElementById: (id) => fields[id] }, window: { questionsDataMap: new Map([[7, { id: 7, question_text: 'One\r\ntwo', display_order: 1, is_required: 1, is_active: 1 }]]) } });
    vm.runInContext(part('questions', 'questionEditIsDirty'), ctx);
    assert.equal(ctx.questionEditIsDirty(), false);
    for (const [id, part, value] of [['edit-question-text', 'value', 'One two'], ['edit-display-order', 'value', '2'], ['edit-is-required', 'value', '0'], ['edit-is-active', 'checked', false]]) {
        const was = fields[id][part];
        fields[id][part] = value;
        assert.equal(ctx.questionEditIsDirty(), true, id);
        fields[id][part] = was;
    }
    assert.equal(ctx.questionEditIsDirty(), false);
});

test('Badge Emails: a late load and a save keep what is typed meanwhile', async () => {
    const p = open(BADGES);
    p.late = 1;
    await p.show('badge-email-templates');
    p.type('badge-template-subject', 'Early', 2);
    await p.answers();
    assert.equal(p.value('badge-template-message'), 'Hello');
    assert.deepEqual([p.value('badge-template-subject'), p.get('badge-template-subject').selectionStart, p.names()], ['Early', 2, ['Climate']]);
    p.late = 1;
    const saving = p.run('saveBadgeEmailTemplates()');
    await settle();
    p.type('badge-template-message', 'While it saves');
    await p.answers();
    await saving;
    assert.equal(p.sent[0].templates[A].subject, 'Early');
    assert.deepEqual([p.value('badge-template-message'), p.names()], ['While it saves', ['Climate']]);
});

test('Badge Emails: left while a save runs and opened again: the old text does not come back as a change', async () => {
    const p = open(BADGES);
    await p.show('badge-email-templates');
    p.type('badge-template-subject', 'New');
    p.late = 1;
    const saving = p.run('saveBadgeEmailTemplates()');
    await settle();
    p.late = 0;
    p.answer = true;
    await p.show('audit');
    await p.show('badge-email-templates');
    p.type('badge-template-message', 'Typed on the second visit');
    await p.answers();
    await saving;
    assert.deepEqual([p.value('badge-template-subject'), p.value('badge-template-message'), p.names()], ['New', 'Typed on the second visit', ['Climate']]);
    p.type('badge-template-message', 'Hello');
    assert.deepEqual(p.names(), []);
});

test('Tree Leaves: the next VIP name, typed while the first one is saved, stays in the box', async () => {
    const p = open({}, { signalTreeVipRefresh() {}, loadVipData() {}, setVipStatus() {}, vipAddedText: () => [] });
    await p.show('digital-tree');
    p.type('vip-name-input', 'Ada Tan');
    assert.deepEqual(p.names(), ['vip-name-input']);
    p.ctx.saveVipName = async () => { p.type('vip-name-input', 'Ben Lim'); return { ok: true }; };
    await p.run('addVip()');
    assert.deepEqual([p.value('vip-name-input'), p.names()], ['Ben Lim', ['vip-name-input']]);
    p.ctx.saveVipName = async () => ({ ok: true });
    await p.run('addVip()');
    assert.deepEqual([p.value('vip-name-input'), p.names()], ['', []]);
});

test('Tree Leaves: a name that is on the VIP list already stays in the box and is no change, another spelling is one', async () => {
    const p = open({}, { loadVipData() {}, setVipStatus() {}, signalTreeVipRefresh() {}, vipAddedText: () => [], vipAlready() {}, saveVipName: async () => ({ existing: 'Ada Tan' }) });
    await p.show('digital-tree');
    p.run("vipData = [{ name: 'Ada Tan' }]");
    for (const [name, asks] of [['ADA TAN', []], ['Adá Tan', ['vip-name-input']]]) {
        p.type('vip-name-input', name);
        await p.run('addVip()');
        assert.deepEqual([p.value('vip-name-input'), p.names()], [name, asks]);
    }
    p.answer = true;
    p.type('vip-name-input', 'Ada Tan');
    await p.show('audit');
    await p.show('digital-tree');
    assert.deepEqual([p.asked.length, p.value('vip-name-input')], [0, 'Ada Tan']);
    for (const empty of ['', '  ']) {
        p.type('vip-name-input', empty);
        assert.deepEqual([p.names(), p.closing()], [[], false], 'an empty box holds nothing to save');
    }
    p.type('vip-name-input', 'Ben Lim');
    assert.deepEqual(p.names(), ['vip-name-input']);
    p.ctx.saveVipName = async () => ({ ok: true });
    await p.run('addVip()');
    assert.deepEqual([p.value('vip-name-input'), p.names()], ['', []], 'another name was added');
});

// Kiosk Settings and Tree Settings share functions that fill many fields at once
function kiosk(more) {
    const p = open({}, { loadParameters: async () => { await settle(); if (p.server) p.ctx.populateParameterForm(p.server); }, populateParameterForm(values) { for (const [id, value] of Object.entries(values)) p.get(id).value = value; }, takeSavedParameters: async (go) => go, ...more });
    const step = (name) => ({ inside: { '[data-pa-group]': { dataset: { paName: name } } } });
    p.kiosk = [p.field('param-title', step('Start screen')), p.field('param-thanks', step('Thank you')), p.field('param-photo', step('Photo'))];
    return p;
}

test('Kiosk Settings: filling the form again keeps what was typed, and the question names the steps', async () => {
    const p = kiosk();
    await p.show('parameter-adjustment');
    p.run("populateParameterForm({ 'param-title': 'A', 'param-thanks': 'B', 'param-photo': 'C' })");
    assert.deepEqual(p.names(), []);
    p.type('param-thanks', 'Typed');
    p.run("populateParameterForm({ 'param-title': 'A2', 'param-thanks': 'B2', 'param-photo': 'C2' })");
    assert.deepEqual([p.kiosk.map((one) => one.value), p.names()], [['A2', 'Typed', 'C2'], ['Thank you step']]);
    p.type('param-thanks', 'B2');
    assert.deepEqual(p.names(), []);
    // saved, and then changed on another PC: the next load shows that one
    p.type('param-title', 'Mine');
    await p.run('takeSavedParameters(true)');
    p.server = { 'param-title': 'From another PC' };
    await p.run('loadParameters()');
    assert.deepEqual([p.value('param-title'), p.names()], ['From another PC', []]);
    assert.throws(() => p.run("populateParameterForm({ 'param-gone': 1 })"), /null|undefined/, 'an error of the page is not swallowed');
});

test('Kiosk Settings: the values of a save count as saved once it is through, "Go back" leaves them as they were', async () => {
    const p = kiosk();
    await p.show('parameter-adjustment');
    p.type('param-title', 'Typed');
    assert.equal(await p.run('takeSavedParameters(false)'), false);
    assert.deepEqual(p.names(), ['Start screen step']);
    assert.equal(await p.run('takeSavedParameters(true)'), true);
    assert.deepEqual(p.names(), []);
});

test('Kiosk Settings: a save that ends after the page was left touches no value of the page that is open now', async () => {
    const p = kiosk();
    await p.show('parameter-adjustment');
    p.type('param-title', 'Typed');
    p.answer = true;
    await p.show('timer-countdown');
    p.type('timer-countdown-seconds', '4');
    await p.run('takeSavedParameters(true)');
    assert.deepEqual(p.names(), ['timer-countdown-seconds']);
});

test('Kiosk Settings: a save compares with what it sent only while its page stays open', async () => {
    const before = [];
    const p = kiosk({ changedParameters: () => ({ seen: { a: 1 } }), setParameterStatus() {}, takeSavedParameters: async (now, sent) => { before.push(sent); return []; } });
    p.element('pa-problem', { hidden: true });
    await p.show('parameter-adjustment');
    p.ctx.parameterControls = () => [];
    for (const leave of [false, true]) {
        p.type('param-title', 'Typed');
        p.late = 1;
        const saving = p.run('saveParameters()');
        await settle();
        p.answer = true;
        if (leave) await p.show('audit');
        await p.answers();
        await saving;
    }
    assert.deepEqual(before.map((one) => one !== undefined), [true, false]);
});

test('Kiosk Settings: when a save finds no change, the field goes back and nothing is asked', async () => {
    const p = kiosk({ changedParameters: () => ({ seen: {} }), parameterValues: () => ({}), setParameterStatus: (text) => { p.status = text; } });
    p.element('pa-problem', { hidden: true });
    p.server = { 'param-title': 'Thanks' };
    await p.show('parameter-adjustment');
    p.type('param-title', 'Thanks ');
    assert.deepEqual(p.names(), ['Start screen step']);
    await p.run('saveParameters()');
    assert.match(p.status, /no change on this page/);
    assert.deepEqual([p.value('param-title'), p.names()], ['Thanks', []]);
});

test('Tree Settings: a save of the shared settings without a change leaves the other sections alone', async () => {
    const p = tree({ changedParameters: () => ({ seen: {} }), parameterValues: () => ({}), setParameterStatus() {} });
    p.element('pa-problem', { hidden: true });
    await p.show('tree-adjustment');
    p.type('tree3d-speed', '9');
    await p.run('saveParameters()');
    assert.deepEqual([p.value('tree3d-speed'), p.names()], ['9', ['Section visual3d']]);
});

test('a settings file that is good again after its page was left changes nothing on the page that is open now', async () => {
    let good;
    const p = open(COUNTDOWN, { uiFileIsBack: (id, url, load) => { good = load; } });
    await p.show('form-management');
    p.run("uiFileIsBack('x', '/x', () => 'loaded')");
    await p.show('timer-countdown');
    p.type('timer-countdown-seconds', '9');
    assert.equal(good(), 'loaded');
    assert.deepEqual([p.value('timer-countdown-seconds'), p.names()], ['9', ['timer-countdown-seconds']]);
    p.run("uiFileIsBack('x', '/x', () => 'loaded')");
    good();
    assert.deepEqual([p.value('timer-countdown-seconds'), p.names()], ['5', []], 'the page that asked shows the file, as its message says');
});

test('the question uses the words on the page for a field', async () => {
    const p = kiosk();
    p.kiosk = [p.field('param-long', { labels: [{ textContent: 'Seconds and a long help', querySelector: () => ({ textContent: ' Seconds\n   to wait ' }) }] }), p.field('param-none', { labels: [] })];
    await p.show('parameter-adjustment');
    for (const { id } of p.kiosk) p.type(id, 'x');
    assert.deepEqual(p.names(), ['Seconds to wait', 'a setting']);
});

test('two loads, the first one without an answer: what was typed is still there', async () => {
    let answer = false;
    const p = tree({ loadTreeTitleSettings: async () => { await settle(); if (answer) p.get('param-size').value = '1'; } });
    await p.show('tree-adjustment');
    p.type('param-size', '1.5');
    await p.run('loadTreeTitleSettings()');
    answer = true;
    await p.run('loadTreeTitleSettings()');
    assert.deepEqual([p.value('param-size'), p.names()], ['1.5', ['Section canopy']]);
});

test('a long list of names is cut in the question', async () => {
    const p = kiosk();
    p.kiosk = [...'abcdefgh'].map((name) => p.field(`param-${name}`, { inside: { '[data-pa-group]': { dataset: { paName: name } } } }));
    await p.show('parameter-adjustment');
    for (const { id } of p.kiosk) p.type(id, 'x');
    await p.show('audit');
    assert.equal(p.asked[0].message, 'Not saved yet: a step, b step, c step, d step, e step, 3 more. Press Stay to go back and save.');
});

// Tree Settings: the functions of the tree are watched from outside. saved: what the server holds
function tree(more = {}) {
    const saved = { 'param-size': '1', 'tree3d-speed': '2' };
    const fold = (id) => (id === 'param-size' ? 'canopy' : 'visual3d');
    const p = open({}, {
        TREEADJ_SETTLE_MS: 0, treeAdjOpenedAt: 0, treeAdjSaved: saved, loadParameters: async () => {},
        treeAdjPending: () => ({ folds: [...new Set(p.tree.filter((one) => one.value !== saved[one.id]).map((one) => fold(one.id)))].concat(p.tile ? ['leaf'] : []) }),
        treeAdjChangeMap: () => ({}), treeAdjNamed: (folds) => folds, treeAdjFoldName: (name) => `Section ${name}`, treeAdjReadSaved: async () => {}, treeAdjSnapshot: () => p.tree.map((one) => [one, one.value]),
        fillTree3dForm(value) { p.get('tree3d-speed').value = value; }, showTree3dStage() {}, showTree3dShowcase() {}, showTree3dMaxLeaves(value) { p.get('tree3d-maxVisibleLeaves').value = value; }, refreshTreeData() { p.refreshed = (p.refreshed || 0) + 1; },
        async loadTreeTitleSettings() { await settle(); p.get('param-size').value = saved['param-size']; }, ...more
    });
    p.tree = Object.keys(saved).map((id) => p.field(id, { value: saved[id], inside: { '[data-treeadj-fold]': { dataset: { treeadjFold: fold(id) } } } }));
    p.saved = saved;
    p.field('tree3d-maxVisibleLeaves', { value: '24' });
    return p;
}

test('Tree Settings: a save or a load that fills one form again does not wipe the other fields', async () => {
    const p = tree();
    await p.show('tree-adjustment');
    p.type('param-size', '1.5');
    p.type('tree3d-speed', '9');
    p.saved['tree3d-speed'] = '3';
    p.run("fillTree3dForm('3')");
    assert.deepEqual(p.tree.map((one) => one.value), ['1.5', '9']);
    await p.run('loadTreeTitleSettings()');
    assert.deepEqual([p.value('param-size'), p.names()], ['1.5', ['Section canopy', 'Section visual3d']]);
    p.type('param-size', '1');
    p.type('tree3d-speed', '2');
    assert.deepEqual(p.names(), ['Section visual3d'], '3 is the saved value now, so 2 is a change');
    p.type('tree3d-speed', '3');
    assert.deepEqual(p.names(), []);
});

test('Tree Settings: a name for a view counts until it is used, also when a section is saved in between', async () => {
    const p = tree();
    p.tree.push(p.field('tree3d-viewName'));
    p.ctx.treeAdjPending = () => ({ folds: [] }); // no section of the Save bar knows it
    await p.show('tree-adjustment');
    p.type('tree3d-viewName', 'Evening');
    assert.deepEqual(p.names(), ['the name of a view']);
    await p.run('treeAdjReadSaved()');
    assert.deepEqual(p.names(), ['the name of a view']);
    p.type('tree3d-viewName', '');
    assert.deepEqual(p.names(), []);
});

test('Tree Settings: a title in capitals is another title, a colour in capitals is the same colour', () => {
    const ctx = vm.createContext({});
    vm.runInContext(part('treeAdjustment', 'treeAdjSame'), ctx);
    assert.deepEqual([['Our tree', 'our tree'], ['#A1B2C3', '#a1b2c3'], [' Our tree ', 'Our tree'], [1, '1.0'], ['', undefined]].map(([now, saved]) => ctx.treeAdjSame(now, saved)), [false, true, true, true, true]);
});

test('System Hardware: lines that somebody else saved while the drawer is open are no change of this page', async () => {
    const shown = { cpu: 80 }, now = { cpu: 90 }, field = { cpu: 80 };
    const p = open({}, { hardwareShown: { alerts: shown }, hardwareSamplingDirty: () => false, hardwareAlertsDirty: () => now.cpu !== field.cpu, hardwareAlertsDiffer: (lines) => lines.cpu !== field.cpu });
    p.element('hardware-drawer', { open: true });
    p.run("unsavedOpened('hardware')");
    assert.deepEqual(p.names(), []);
    field.cpu = 85;
    assert.deepEqual(p.names(), ['the hardware settings']);
});

// Style & Theme: the cards of the saved themes, each with a foot that can hold the form of a new name
function themes() {
    const p = open(), cards = new Map();
    let list = [{ id: 1, theme_name: 'Alpha' }, { id: 2, theme_name: 'Beta' }];
    const draw = () => { if (p.focused === p.get('rename-theme-input')) p.focused = null; p.byId.delete('rename-theme-input'); cards.clear(); for (const { id } of list) cards.set(id, { replaceChildren: ({ box }) => p.byId.set(box.id, box) }); };
    Object.assign(p.ctx, { savedThemesCache: list, updateSavedThemesUI: draw, closeRenameModal() {}, fetch: async (url, { method }) => {
        if (method === 'PUT') { list = list.map((one) => (url.endsWith(`/${one.id}`) ? { ...one, theme_name: 'New' } : one)); return { ok: true, status: 200, json: async () => ({}) }; }
        return { ok: true, status: 200, json: async () => ({ themes: list }) };
    } });
    const search = p.ctx.document.querySelector;
    p.ctx.document.querySelector = (selector) => {
        const id = Number(/^(?:#saved-themes-list )?\.theme-saved-card\[data-theme-id="(\d+)"\]/.exec(selector)?.[1]);
        if (!id) return search(selector);
        if (selector.endsWith('.theme-saved-foot')) return cards.get(id) || null;
        const parts = { '#rename-theme-input': () => p.get('rename-theme-input'), form: () => ({ addEventListener() {} }) };
        return { querySelector: () => ({ set innerHTML(text) { const box = p.field('rename-theme-input', { inside: { '[data-theme-id]': { dataset: { themeId: String(id) } } } }); Object.assign(box, { form: { box }, select() {} }); }, querySelector: (one) => parts[one]?.() || { addEventListener() {} } }) };
    };
    for (const name of ['renameSavedTheme', 'performRename', 'loadSavedThemes']) vm.runInContext(part('themes', name), p.ctx);
    vm.runInContext('var themeUnsaved = false;', p.ctx);
    draw();
    return p;
}

test('Style & Theme: a rename that was only opened is no change, for any theme', async () => {
    const p = themes();
    await p.show('theme-settings');
    await p.run('renameSavedTheme(1)');
    await p.show('audit');
    await p.show('theme-settings');
    await p.run('renameSavedTheme(2)');
    assert.deepEqual([p.value('rename-theme-input'), p.names()], ['Beta', []]);
});

test('Style & Theme: a list of themes that comes late leaves a new name open, a saved name closes', async () => {
    const p = themes();
    await p.show('theme-settings');
    await p.run('renameSavedTheme(1)');
    await p.run('loadSavedThemes()');
    assert.equal(p.get('rename-theme-input'), undefined, 'nothing typed: the cards are drawn new');
    await p.run('renameSavedTheme(1)');
    p.type('rename-theme-input', 'New');
    await p.run('loadSavedThemes()');
    assert.deepEqual([p.value('rename-theme-input'), p.names(), p.focused.id], ['New', ['rename-theme-input'], 'rename-theme-input']);
    await p.run('performRename(1)');
    assert.deepEqual([p.get('rename-theme-input'), p.names()], [undefined, []]);
    assert.ok(await p.run('loadSavedThemes()'), 'no name is open');
    await p.run('renameSavedTheme(1)');
    p.type('rename-theme-input', 'Newer');
    p.get('fm-title').focus();
    await p.run('loadSavedThemes()');
    assert.deepEqual([p.value('rename-theme-input'), p.focused.id], ['Newer', 'fm-title'], 'the keyboard is somewhere else');
});

test('Tree Settings: a section that somebody else saved is no change of this page', async () => {
    const p = tree();
    await p.show('tree-adjustment');
    p.saved['param-size'] = '4';
    assert.deepEqual(p.names(), []);
    p.type('tree3d-speed', '9');
    assert.deepEqual(p.names(), ['Section canopy', 'Section visual3d'], 'as the Save bar names them');
    p.saved['tree3d-speed'] = '9';
    await p.run('treeAdjReadSaved()');
    assert.deepEqual(p.names(), [], 'a section that equals the server is saved');
    p.type('tree3d-speed', '10');
    p.type('param-size', '5');
    p.saved['param-size'] = '5';
    await p.run('treeAdjReadSaved()');
    p.type('param-size', '5');
    assert.deepEqual(p.names(), ['Section visual3d'], 'one section is saved, the other one is not');
    p.type('tree3d-speed', '9');
    assert.deepEqual(p.names(), []);
    p.type('tree3d-speed', '10');
    p.ctx.treeAdjSaved = null;
    assert.deepEqual(p.names(), ['tree3d-speed'], 'without the saved settings the names of the fields');
});

test('Tree Settings: what the server has is not compared with a form that still loads, or with another page', async () => {
    const p = tree({ TREEADJ_SETTLE_MS: 3000, treeAdjOpenedAt: Date.now() });
    await p.show('tree-adjustment');
    p.type('tree3d-speed', '9');
    p.ctx.treeAdjPending = () => ({ folds: [] });
    await p.run('treeAdjReadSaved()');
    p.type('tree3d-speed', '9');
    assert.equal(p.run('unsavedTyped().length'), 1, 'the form still loads');
    p.ctx.treeAdjOpenedAt = 0;
    p.ctx.treeAdjSaved = null;
    await p.run('treeAdjReadSaved()');
    assert.equal(p.run('unsavedTyped().length'), 1, 'the server did not answer');
    p.ctx.treeAdjSaved = p.saved;
    let answer;
    const q = tree({ treeAdjReadSaved: () => new Promise((go) => { answer = go; }) });
    await q.show('tree-adjustment');
    const asking = q.run('treeAdjReadSaved()');
    await q.show('form-management');
    q.type('fm-title', 'Typed title');
    answer();
    await asking;
    assert.deepEqual(q.names(), ['fm-title'], 'the answer came after its page was left');
});

test('Tree Settings: the title is loaded once when the page is read, and keeps what is typed before it is there', async () => {
    let loads = 0;
    const p = tree({ loadTreeTitleSettings: async () => { loads += 1; await settle(); p.get('param-size').value = '1'; } });
    p.field('wall-engine-id');
    for (const id of ['wall-preview', 'wall-library', 'save-tree-position']) p.element(id, { children: [], disabled: true });
    p.run("unsavedOpened('tree-adjustment')");
    p.fire('DOMContentLoaded', {});
    p.type('param-size', '1.5');
    await settle();
    await settle();
    assert.deepEqual([loads, p.value('param-size'), p.names()], [1, '1.5', ['Section canopy']]);
});

test('Tree Settings: a picked picture counts, and Refresh Data asks before it draws them new', async () => {
    const p = tree();
    await p.show('tree-adjustment');
    p.run('refreshTreeData()');
    assert.deepEqual([p.refreshed, p.asked.length], [1, 0]);
    p.tile = true;
    assert.deepEqual(p.names(), [], 'a picture that nobody picked here');
    p.fire('click', { target: { closest: () => null } });
    assert.deepEqual(p.names(), [], 'a click somewhere else');
    p.type('param-size', '1.5');
    p.run('refreshTreeData()');
    assert.deepEqual([p.refreshed, p.asked.length], [2, 0], 'Refresh Data keeps what was typed, so it does not ask');
    p.type('param-size', '1');
    p.fire('click', { target: { closest: (selector) => (selector.includes('#param-existingLeafList') ? {} : null) } });
    assert.deepEqual(p.names(), ['Section leaf']);
    await p.run('refreshTreeData()');
    assert.deepEqual([p.refreshed, p.asked[0].title], [2, 'Discard your changes?']);
    await p.run('treeAdjReadSaved()');
    assert.deepEqual(p.names(), ['Section leaf'], 'the server does not have it yet');
    p.tile = false;
    assert.deepEqual(p.names(), [], 'the first picture is picked again');
    await p.run('treeAdjReadSaved()');
    p.tile = true;
    assert.deepEqual(p.names(), [], 'it was saved, and then somebody else saved another one');
});

test('Tree Settings: what is typed while Save all runs is part of what it puts back', async () => {
    const p = tree();
    await p.show('tree-adjustment');
    p.type('param-size', '1.5');
    const kept = p.run('treeAdjSnapshot()');
    p.ctx.treeAdjSaving = true;
    p.type('tree3d-speed', '9');
    assert.deepEqual([...kept].map(([field, value]) => [field.id, value]), [['param-size', '1.5'], ['tree3d-speed', '9']]);
    p.get('tree3d-speed').value = '3';
    p.fire('input', { target: p.get('tree3d-speed'), isTrusted: false });
    assert.equal(kept[1][1], '9', 'a value that the page writes is not typed');
    p.get('tree3d-speed').value = '9';
    p.ctx.treeAdjSaving = false;
    p.type('tree3d-speed', '8');
    assert.equal(kept[1][1], '9');
});

test('Tree Settings: picking a box of the wall is no change, also when somebody else saved a section', async () => {
    const p = tree(), pick = p.field('wall-selection', { value: 'Clock', options: ['Clock', 'Tree'] });
    p.tree.push(pick);
    p.saved['wall-selection'] = 'Clock';
    await p.show('tree-adjustment');
    p.saved['tree3d-speed'] = '5';
    p.type('wall-selection', 'Tree');
    assert.deepEqual(p.names(), []);
});

test('Tree Settings: a list of music without the saved file is no change, and a choice that is gone is not put back', async () => {
    const p = tree({ showTree3dMusicTracks(names) {
        const field = p.get('tree3d-musicStyle'), chosen = field.value;
        field.options = ['kalimba', 'rain', ...names].map((value) => ({ value }));
        if (!field.options.some(({ value }) => value === chosen)) field.value = 'kalimba';
    } });
    p.tree.push(p.field('tree3d-musicStyle', { value: 'upload:gone.mp3', options: ['kalimba', 'rain', 'upload:gone.mp3'], inside: { '[data-treeadj-fold]': { dataset: { treeadjFold: 'scene3d' } } } }));
    p.saved['tree3d-musicStyle'] = 'upload:gone.mp3';
    await p.show('tree-adjustment');
    p.run("showTree3dMusicTracks(['upload:other.mp3'])");
    assert.deepEqual([p.value('tree3d-musicStyle'), p.names()], ['kalimba', []]);
    p.type('tree3d-musicStyle', 'rain');
    p.run("showTree3dMusicTracks(['upload:other.mp3'])");
    assert.equal(p.value('tree3d-musicStyle'), 'rain', 'a choice that was not saved stays');
    p.type('tree3d-musicStyle', 'upload:other.mp3');
    p.run('showTree3dMusicTracks([])');
    assert.equal(p.value('tree3d-musicStyle'), 'kalimba', 'its file was deleted');
});

// The real saves of the 3D tree and the real limits of the server. hold: a save waits for go(). refuse: the server says no
const { normalizeTree3dParameters } = require('../../backend/features/parameters/tree3d');
const { normalizeLeafThresholds } = require('../../backend/features/parameters/treeStage');
const STAGES = [1, 2, 3, 4], stageIds = (prefix) => STAGES.map((n) => `${prefix}${n}`);
async function savingTree(more = {}) {
    const code = [...['tree3dStageThresholds', 'tree3dStageIsAuto', 'showTree3dStage', 'loadTree3dStage', 'saveTree3dStage', 'putTree3dSettings', 'saveTree3dSettings', 'saveTree3dVisualization', 'showTree3dMaxLeaves', 'showTree3dMaxLeavesExample', 'showTree3dShowcase', 'turnOnTree3dSound'].map((name) => part('tree3d', name)),
        ...['treeAdjSnapshot', 'treeAdjRestore', 'treeAdjSaveAll'].map((name) => part('treeAdjustment', name))].join('\n');
    const server = { stages: { stage1: 1, stage2: 10, stage3: 25, stage4: 50 }, three: { leafFallMs: 4200, leafShowcaseSeconds: 12, leafNewHours: 24, soundEnabled: false, titleBox: { titleText: 'Tree', paddingX: 22 } }, shared: { leafFallThreshold: 15, leafShowcaseSeconds: 12 }, size: '1' };
    server.treeParameters = server.shared;
    const p = open({}, {
        TREEADJ_SETTLE_MS: 0, treeAdjOpenedAt: 0, treeAdjSaved: server, treeAdjReadSaved: async () => { p.read = (p.read || 0) + 1; }, loadParameters: async () => {}, treeAdjFileIsBack: async () => null, treeAdjFileNote: async () => {}, treeAdjShowBar: (text) => { p.bar = text; },
        TREEADJ_TWINS: [], treeAdjEl: () => null, tree3dField: (id) => p.get(`tree3d-${id}`), TREE3D_STAGE_NAMES: [], updateTree3dAutoStage: async () => 1, updateTree3dStageMode() {}, updateTree3dSoundOffNote() {}, setTree3dMusicStatus() {},
        collectTree3dSettings: () => ({ leafFallMs: p.value('tree3d-leafFallMs') === '' ? 4200 : Number(p.value('tree3d-leafFallMs')), leafShowcaseSeconds: Number(p.value('tree3d-leafShowcaseSeconds')), leafNewHours: Number(p.value('tree3d-leafNewHours')) / (p.value('tree3d-leafNewUnit') === 'minutes' ? 60 : 1), soundEnabled: p.get('tree3d-soundEnabled').checked, titleBox: { titleText: p.value('tree3d-titleText'), paddingX: Number(p.value('tree3d-titlePaddingX')) } }),
        fillTree3dForm({ leafFallMs, leafShowcaseSeconds, leafNewHours, soundEnabled, titleBox }) { // a light of whole hours shows as hours, any other as minutes
            const whole = leafNewHours >= 1 && Number.isInteger(leafNewHours);
            p.get('tree3d-leafNewHours').value = whole ? leafNewHours : Math.round(leafNewHours * 60); p.get('tree3d-leafNewUnit').value = whole ? 'hours' : 'minutes';
            p.get('tree3d-leafFallMs').value = leafFallMs; p.get('tree3d-leafShowcaseSeconds').value = leafShowcaseSeconds; p.get('tree3d-soundEnabled').checked = soundEnabled; p.get('tree3d-titleText').value = titleBox.titleText; p.get('tree3d-titlePaddingX').value = titleBox.paddingX;
        },
        loadTree3dSettings: async () => { const old = structuredClone(server.three); await new Promise((go) => { p.loaded = go; }); p.run('fillTree3dForm')(old); p.run('showTree3dMaxLeaves')(server.shared.leafFallThreshold); p.run('showTree3dShowcase')(server.shared.leafShowcaseSeconds); },
        treeAdjPending() {
            const now = p.run('collectTree3dSettings()'), folds = [];
            if (stageIds('tree3d-thresholdStage').some((id, i) => p.value(id) !== String(server.stages[`stage${i + 1}`]))) folds.push('stage3d');
            if (now.leafFallMs !== server.three.leafFallMs || now.leafShowcaseSeconds !== server.three.leafShowcaseSeconds || p.value('tree3d-maxVisibleLeaves') !== String(server.shared.leafFallThreshold) || p.value('tree3d-leafShowcaseSeconds') !== String(server.shared.leafShowcaseSeconds)) folds.push('visual3d');
            if (now.soundEnabled !== server.three.soundEnabled || now.leafNewHours !== server.three.leafNewHours || JSON.stringify(now.titleBox) !== JSON.stringify(server.three.titleBox)) folds.push('settings3d');
            if (p.value('param-size') !== server.size || p.value('param-leafFallThreshold') !== String(server.shared.leafFallThreshold) || p.value('param-leafShowcaseSeconds') !== String(server.shared.leafShowcaseSeconds)) folds.push('canopy');
            return { folds, groups: folds.map((id) => ({ id, run: () => p.run({ stage3d: 'saveTree3dStage()', visual3d: 'saveTree3dVisualization()', settings3d: 'saveTree3dSettings()' }[id] || 'null') })) };
        },
        treeAdjChangeMap: (folds) => Object.fromEntries(folds.map((fold) => [fold, p.ctx.treeAdjPending().folds.includes(fold) ? [fold] : []])), treeAdjNamed: (folds) => folds, treeAdjFoldName: (name) => `Section ${name}`, ...more
    }, code);
    p.ctx.fetch = async (url, { body, method } = {}) => {
        const sent = JSON.parse(body || '{}'), old = { treeStage: 1, leafThresholds: { ...server.stages } };
        if (p.hold) await new Promise((go) => { p.go = go; });
        if (method === 'PUT' && p.refuse) return { ok: false, json: async () => ({ success: false, error: 'refused' }) };
        if (method === 'PUT' && p.refuseShared && sent.leafFallThreshold) return { ok: false, json: async () => ({ success: false, error: 'refused' }) };
        if (method === 'PUT' && sent.leafThresholds) server.stages = normalizeLeafThresholds(sent.leafThresholds);
        else if (method === 'PUT' && url.includes('/treeParameters')) Object.assign(server.shared, sent);
        else if (method === 'PUT') { const next = normalizeTree3dParameters(sent); server.three = { ...server.three, ...next, titleBox: { ...server.three.titleBox, ...next.titleBox } }; }
        return { ok: true, json: async () => ({ success: true, parameters: method === 'PUT' ? { treeParameters: { treeStage: 1, leafThresholds: { ...server.stages } }, tree3dParameters: structuredClone(server.three) } : old }) };
    };
    const put = (id, fold, own) => p.tree.push(p.field(id, { inside: { '[data-treeadj-fold]': { dataset: { treeadjFold: fold } } }, ...own }));
    for (const [prefix, fold] of [['tree3d-thresholdStage', 'stage3d'], ['threshold-stage', 'tree-display']]) stageIds(prefix).forEach((id, i) => put(id, fold, { type: 'number', value: server.stages[`stage${i + 1}`] }));
    put('tree3d-treeStage', 'stage3d', { value: '1', options: ['0', '1', '2', '3', '4'] });
    put('tree3d-leafFallMs', 'visual3d', { type: 'number', value: 4200 });
    put('tree3d-maxVisibleLeaves', 'visual3d', { type: 'number', value: 15 });
    put('tree3d-leafShowcaseSeconds', 'visual3d', { type: 'number', value: 12 });
    put('param-leafFallThreshold', 'canopy', { type: 'number', value: 15 }); // the 2D form shows the same two
    put('param-leafShowcaseSeconds', 'canopy', { type: 'number', value: 12 });
    put('tree3d-titlePaddingX', 'settings3d', { type: 'number', value: 22 });
    put('tree3d-leafNewHours', 'settings3d', { type: 'number', value: 24 });
    put('tree3d-leafNewUnit', 'settings3d', { value: 'hours', options: ['hours', 'minutes'] });
    put('tree3d-titleText', 'settings3d', { value: 'Tree' });
    put('tree3d-soundEnabled', 'settings3d', { type: 'checkbox' });
    put('param-size', 'canopy', { type: 'number', value: '1' });
    p.server = server;
    p.light = () => `${p.value('tree3d-leafNewHours')} ${p.value('tree3d-leafNewUnit')}`;
    p.stage = (n, value) => { p.type(`threshold-stage${n}`, value); p.type(`tree3d-thresholdStage${n}`, value); }; // both forms hold it
    p.stages = () => ['tree3d-thresholdStage', 'threshold-stage'].map((prefix) => stageIds(prefix).map(p.value).join('/')).join(' ');
    await p.show('tree-adjustment');
    p.loaded(); // the load of the page itself has ended
    await p.settle();
    return p;
}

test('Tree Settings: the stages that the server moved along show what it kept', async () => {
    const p = await savingTree();
    p.stage(1, '30');
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([p.stages(), p.names(), p.bar], ['30/30/30/50 30/30/30/50', [], 'All changes saved.'], 'nobody touched the fields of stage 2 and 3');
    p.stage(2, '10');
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([p.stages(), p.names()], ['30/30/30/50 30/30/30/50', []], 'below stage 1: the server keeps the 30 it had');
    const load = p.run('loadTree3dSettings()'); // Refresh Data, still without an answer
    p.stage(1, '40');
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([p.stages(), p.names()], ['40/40/40/50 40/40/40/50', []], 'Save all puts back what was typed, not the rest of the form');
    p.loaded();
    await load;
    assert.deepEqual(p.names(), []);
});

test('Tree Settings: a stage that is typed while the save is on its way stays, and is not saved yet', async () => {
    const p = await savingTree();
    p.stage(1, '30');
    p.hold = true;
    const save = p.run('treeAdjSaveAll()');
    await p.settle();
    assert.deepEqual(p.names(), ['Section stage3d'], 'the save has no answer yet');
    p.stage(3, '40');
    p.stage(1, '20');
    p.hold = false;
    p.go();
    await save;
    assert.deepEqual([p.stages(), p.names()], ['20/30/40/50 20/30/40/50', ['Section stage3d']]);
    assert.equal(JSON.stringify(p.server.stages), '{"stage1":30,"stage2":30,"stage3":30,"stage4":50}');
    p.stage(1, '30');
    p.stage(3, '30');
    assert.deepEqual(p.names(), [], 'as the server has it');
});

test('Tree Settings: a 3D number above its limit shows what the server kept, also when that is the value from before', async () => {
    const p = await savingTree();
    for (const [typed, shown] of [['20007', '10000'], ['20007', '10000'], ['4200.6', '4201'], ['', '4200']]) {
        p.type('tree3d-leafFallMs', typed);
        await p.run('treeAdjSaveAll()');
        assert.deepEqual([p.value('tree3d-leafFallMs'), p.names(), p.bar], [shown, [], 'All changes saved.'], `typed ${typed}`);
    }
    p.type('tree3d-leafFallMs', '300');
    p.type('tree3d-titlePaddingX', '30');
    p.type('tree3d-titleText', 'A tree');
    p.type('tree3d-soundEnabled', true);
    p.type('param-size', '3'); // its save is not one of these, so it says nothing about this field
    p.type('threshold-stage4', '60');
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.value('tree3d-titlePaddingX'), p.value('tree3d-titleText'), p.get('tree3d-soundEnabled').checked, p.value('param-size'), p.value('threshold-stage4')], ['500', '30', 'A tree', true, '3', '60']);
    assert.deepEqual(p.names(), ['Section canopy']);
});

test('Tree Settings: the save of the leaf area has two steps, and only what both kept is saved', async () => {
    const p = await savingTree(), three = () => ['leafFallMs', 'maxVisibleLeaves', 'leafShowcaseSeconds'].map((id) => p.value(`tree3d-${id}`)).join('/');
    const fill = async (...values) => { [['tree3d-leafFallMs'], ['tree3d-maxVisibleLeaves', 'param-leafFallThreshold'], ['tree3d-leafShowcaseSeconds', 'param-leafShowcaseSeconds']].forEach((ids, i) => values[i] && ids.forEach((id) => p.type(id, values[i]))); await p.run('treeAdjSaveAll()'); return [three(), p.names()]; };
    assert.deepEqual([await fill('20007', '600', '40'), p.bar], [['10000/500/30', []], 'All changes saved.']);
    const later = p.run('loadTree3dSettings()');
    p.loaded();
    await later;
    assert.deepEqual([three(), p.names()], ['10000/500/30', []], 'a later load does not bring the typed numbers back');
    p.refuseShared = true;
    for (const [values, shown] of [[['', '40'], '10000/40/30'], [['', '30', '45'], '10000/30/30'], [['300', '500', '20'], '500/500/20']]) {
        assert.deepEqual(await fill(...values), [shown, ['Section visual3d', 'Section canopy']], `the second step was refused: ${shown}`);
        const [, leaves, seconds] = shown.split('/'), typed = ['tree3d-maxVisibleLeaves', 'param-leafFallThreshold'].filter(() => leaves !== '500').concat(['tree3d-leafShowcaseSeconds', 'param-leafShowcaseSeconds'].filter(() => seconds !== '30'));
        assert.deepEqual([...p.run('unsavedTyped().map(({ id }) => id)')].sort(), typed.sort(), 'in both forms');
    }
    p.refuseShared = false;
    assert.deepEqual(await fill('', '', '45'), ['500/500/30', []], 'the number that was saved already');
    for (const id of ['tree3d-leafShowcaseSeconds', 'param-leafShowcaseSeconds']) p.type(id, '10');
    p.hold = true;
    const save = p.run('treeAdjSaveAll()');
    await p.settle();
    for (const id of ['tree3d-leafShowcaseSeconds', 'param-leafShowcaseSeconds']) p.type(id, '15');
    for (const id of ['tree3d-maxVisibleLeaves', 'param-leafFallThreshold']) p.type(id, '60');
    p.hold = false;
    p.go();
    await save;
    assert.deepEqual([three(), JSON.stringify(p.server.shared), p.names()], ['500/60/15', '{"leafFallThreshold":60,"leafShowcaseSeconds":10}', ['Section visual3d', 'Section canopy']], 'typed while the save was on its way');
});

test('Tree Settings: a field that the answer of a 3D save does not hold keeps its value, and compares with the same saved one as before', async () => {
    const p = await savingTree(), others = [['param-size', '3', '1'], ['param-showTitleBox', true, false], ['param-treeStyle', 'natural', 'painted'], ['param-treeTitle', 'Typed', 'Tree']];
    p.field('param-showTitleBox', { type: 'checkbox' });
    p.field('param-treeStyle', { value: 'painted', options: ['painted', 'natural'] });
    p.field('param-treeTitle', { value: 'Tree' });
    for (const [id] of others.slice(1)) p.tree.push(p.get(id));
    p.run("unsavedOpened('tree-adjustment')");
    const held = (id) => (p.get(id).type === 'checkbox' ? p.get(id).checked : p.value(id)), typed = () => p.run('unsavedTyped().map(({ id }) => id).join()');
    for (const later of [false, true]) { // typed before the click on Save, and while the save is on its way
        p.type('tree3d-leafFallMs', later ? '6000' : '5000');
        if (!later) for (const [id, value] of others) p.type(id, value);
        p.hold = true;
        const save = p.run('saveTree3dSettings()');
        await p.settle();
        if (later) for (const [id, value] of others) p.type(id, value);
        p.hold = false;
        p.go();
        p.run('treeAdjReadSaved = async () => {}'); // the answer of the save alone
        await save;
        assert.deepEqual([others.map(([id]) => held(id)), typed()], [['3', true, 'natural', 'Typed'], 'param-size,param-showTitleBox,param-treeStyle,param-treeTitle'], later ? 'typed later' : 'typed before');
        for (const [id, , was] of others) p.type(id, was);
        assert.equal(typed(), '', 'changed back');
    }
});

test('Tree Settings: after a 3D save that failed the typed value stays, and so it does when an older load answers while a save runs', async () => {
    const p = await savingTree();
    p.type('tree3d-leafFallMs', '20007');
    p.refuse = true;
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.names(), p.bar], ['20007', ['Section visual3d'], 'Not saved: Section visual3d. See the message above.']);
    p.run('fillTree3dForm')(p.server.three);
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.names()], ['20007', ['Section visual3d']], 'what fills the form later is no answer of that save');
    const load = p.run('loadTree3dSettings()');
    p.hold = true;
    const save = p.run('treeAdjSaveAll()');
    await p.settle();
    p.loaded();
    await load;
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.names()], ['20007', ['Section visual3d']], 'the load holds the 4200 from before, and the save can still fail');
    p.hold = false;
    p.go();
    await save;
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.names()], ['20007', ['Section visual3d']]);
    p.stage(2, '12');
    p.refuse = false;
    p.hold = true;
    const stages = p.run('loadTree3dStage()'), first = p.go;
    p.go = null;
    const again = p.run('saveTree3dStage()');
    await p.settle();
    assert.ok(p.go && p.go !== first, 'both are on their way');
    first();
    await stages;
    assert.equal(p.stages(), '1/12/25/50 1/12/25/50', 'the load holds the 10 from before');
    p.hold = false;
    p.go();
    await again;
    assert.deepEqual([p.stages(), p.names().includes('Section stage3d')], ['1/12/25/50 1/12/25/50', false]);
});

test('Tree Settings: a save by itself, as Reset does it, reads at once what the server has now', async () => {
    const p = await savingTree();
    p.run('unsavedPicked = true');
    p.type('tree3d-leafFallMs', '5000');
    await p.run('saveTree3dSettings()');
    await p.settle();
    assert.deepEqual([p.read, p.run('unsavedPicked'), p.names(), p.said], [1, false, [], '3D tree settings saved. The 3D screen updates within a few seconds.']);
    p.type('tree3d-leafFallMs', '6000');
    await p.run('treeAdjSaveAll()');
    assert.equal(p.read, 2, 'Save all reads by itself when all its parts have ended');
});

test('Tree Settings: "Turn on sound" is saved at once, when the server took it', async () => {
    const p = await savingTree();
    await p.run('putTree3dSettings({ leafFallMs: 5000 })');
    assert.equal(p.run('unsavedTyped().length'), 0, 'another setting says nothing about the sound');
    p.server.three.leafFallMs = 4200;
    await p.press('turnOnTree3dSound()');
    assert.deepEqual([p.get('tree3d-soundEnabled').checked, p.run('unsavedTyped().length'), p.names()], [true, 0, []]);
    p.ctx.loadTreeTitleSettings();
    await p.run('unsavedAfter(async () => {}, [])');
    assert.equal(p.get('tree3d-soundEnabled').checked, true, 'a load that ends later does not switch it off again');
    p.type('tree3d-soundEnabled', false);
    assert.deepEqual(p.names(), ['Section settings3d']);
    p.refuse = true;
    await p.press('turnOnTree3dSound()');
    assert.deepEqual([p.get('tree3d-soundEnabled').checked, p.names()], [false, ['Section settings3d']], 'the server said no: switching it off is still not saved');
});

test('Tree Settings: a leaf colour, a field without a label, is named also when the saved settings could not be read', async () => {
    const p = tree();
    p.tree.push(p.field('tree3d-leafNewColor', { type: 'hidden', labels: null, value: '#8bc34a' }));
    await p.show('tree-adjustment');
    p.ctx.treeAdjSaved = null;
    p.type('tree3d-leafNewColor', '#7cb342');
    assert.deepEqual([p.names(), p.warned, p.closing()], [['a setting'], undefined, true]);
});

test('the wheel over a number scrolls the page and leaves the number alone', async () => {
    const p = open(COUNTDOWN), seconds = p.get('timer-countdown-seconds'), turn = (target) => { p.fire('wheel', { target }); return Boolean(target.readOnly); };
    Object.assign(seconds, { type: 'number', readOnly: false });
    await p.show('timer-countdown');
    assert.equal(turn(seconds), false, 'without the keyboard the browser scrolls by itself');
    seconds.focus();
    assert.equal(turn(seconds), true, 'the browser counts only in a field that can be written');
    assert.equal(p.focused, seconds, 'the keyboard stays');
    await settle();
    assert.equal(seconds.readOnly, false);
    turn(seconds);
    p.fire('keydown', { target: seconds });
    assert.equal(seconds.readOnly, false, 'a digit that is typed at that moment counts');
    seconds.readOnly = true;
    p.fire('keydown', { target: seconds });
    assert.equal(seconds.readOnly, true, 'the next key does not open a field that was locked meanwhile');
    await settle();
    seconds.readOnly = false;
    const text = p.get('fm-title');
    text.focus();
    assert.equal(turn(text), false, 'only numbers count');
    const locked = p.field('locked', { type: 'number', readOnly: true });
    locked.focus();
    turn(locked);
    await settle();
    assert.equal(locked.readOnly, true, 'a field that is read only stays so');
    await p.show('dashboard');
    seconds.focus();
    assert.equal(turn(seconds), false, 'a page that this file does not watch');
});

test('Tree Settings: music that is uploaded or picked with Use is saved at once, so it is no change', async () => {
    const p = tree({ tree3dMusicTracks: [], useTree3dMusicNow(value) { p.get('tree3d-musicStyle').value = value; } });
    p.tree.push(p.field('tree3d-musicStyle', { value: 'kalimba', options: ['kalimba', 'rain'] }));
    p.saved['tree3d-musicStyle'] = 'kalimba';
    await p.show('tree-adjustment');
    p.type('tree3d-speed', '9');
    p.run("useTree3dMusicNow('rain')");
    assert.deepEqual([p.run('unsavedTyped().length'), p.value('tree3d-musicStyle')], [1, 'rain']);
    await p.run('loadTreeTitleSettings()');
    assert.deepEqual([p.value('tree3d-musicStyle'), p.value('tree3d-speed')], ['rain', '9'], 'a load that ends later does not bring the old choice back');
    p.run("unsavedOpened('audit'); useTree3dMusicNow('kalimba')"); // its answer came after the page was left
    assert.equal(p.run("unsavedBase.has('tree3d-musicStyle')"), false);
});

test('Tree Settings: another choice of music stays when a file is deleted, unless it was that file', async () => {
    const p = tree({ tree3dMusicTracks: ['a.mp3', 'b.mp3'], useTree3dMusicNow(playing, files) {
        p.ctx.tree3dMusicTracks = files;
        p.get('tree3d-musicStyle').options = ['kalimba', 'piano', ...files].map((value) => ({ value }));
        p.get('tree3d-musicStyle').value = playing;
    } });
    p.tree.push(p.field('tree3d-musicStyle', { value: 'kalimba', options: ['kalimba', 'piano', 'a.mp3', 'b.mp3'] }));
    p.saved['tree3d-musicStyle'] = 'kalimba';
    await p.show('tree-adjustment');
    const choice = () => [p.value('tree3d-musicStyle'), p.run('unsavedTyped().length')];
    p.type('tree3d-musicStyle', 'piano');
    p.run("useTree3dMusicNow('kalimba', ['a.mp3'])");
    assert.deepEqual(choice(), ['piano', 1], 'b was deleted');
    p.type('tree3d-musicStyle', 'a.mp3');
    p.run("useTree3dMusicNow('kalimba', [])");
    assert.deepEqual(choice(), ['kalimba', 0], 'a was chosen and is gone');
    p.type('tree3d-musicStyle', 'piano');
    p.run("useTree3dMusicNow('c.mp3', ['c.mp3'])");
    assert.deepEqual(choice(), ['c.mp3', 0], 'an upload plays at once');
    p.type('tree3d-musicStyle', 'piano');
    p.run("unsavedBase.set('tree3d-musicStyle', 'gone.mp3'); unsavedDrop()");
    p.run("useTree3dMusicNow('kalimba', [])");
    assert.deepEqual(choice(), ['kalimba', 0], 'given up: the saved file is gone, so only the next answer can take the choice back');
});

// what a person does while Save all is on its way
async function during(p, act) {
    p.hold = true;
    const save = p.run('treeAdjSaveAll()');
    await p.settle();
    act();
    p.hold = false;
    p.go();
    await save;
    await p.settle();
}

test('Tree Settings: a time and its unit are one setting, 60 minutes come back as 1 hour', async () => {
    const p = await savingTree(), light = (number, unit) => { p.type('tree3d-leafNewHours', number); p.type('tree3d-leafNewUnit', unit); };
    light('60', 'minutes');
    p.type('tree3d-leafFallMs', '5000'); // its save fills the form too, and then the next one reads it
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([p.light(), p.server.three.leafNewHours, p.names(), p.bar], ['1 hours', 1, [], 'All changes saved.']);
    p.type('tree3d-leafNewUnit', 'minutes');
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([p.light(), p.names()], ['1 minutes', []], 'only the unit');
    light('60', 'minutes');
    await during(p, () => p.type('tree3d-leafNewHours', '90'));
    assert.deepEqual([p.light(), p.server.three.leafNewHours, p.names()], ['90 minutes', 1, ['Section settings3d']], 'the number is typed again while the save runs');
    p.type('tree3d-leafNewHours', '120');
    await during(p, () => p.type('tree3d-leafNewUnit', 'hours'));
    assert.deepEqual([p.light(), p.server.three.leafNewHours, p.names()], ['120 hours', 2, ['Section settings3d']], 'the unit is chosen again while the save runs');
    p.type('tree3d-leafNewUnit', 'minutes');
    p.run('fillTree3dForm')({ ...p.server.three, leafNewHours: 3 });
    assert.equal(p.light(), '120 minutes', 'a load keeps both of them too');
});

test('Tree Settings: the time of a turn with its unit, and Screen size with its width and height, are one setting each', async () => {
    const turn = ['tree3d-orbitTime', 'tree3d-orbitUnit'], size = ['param-screenPreset', 'param-screenWidth', 'param-screenHeight'], area = ['param-ovalWidth', 'param-ovalHeight'];
    const p = tree({ populateParameterForm(values) { for (const [id, value] of Object.entries(values)) p.get(id).value = value; } }), shows = (ids) => ids.map(p.value).join(' ');
    const fill = (ids, values) => p.run('populateParameterForm')(Object.fromEntries(ids.map((id, i) => [id, values[i]])));
    for (const [id, value, options] of [[turn[0], '24'], [turn[1], 'hours', ['minutes', 'hours']], [size[0], 'custom', ['auto', 'custom']], [size[1], '4'], [size[2], '3'], [area[0], '850'], [area[1], '300']]) p.tree.push(p.field(id, options ? { value, options } : { value, type: 'number' }));
    await p.show('tree-adjustment');
    p.type(turn[0], '60');
    fill(turn, ['90', 'minutes']); // a load that ends late, with what somebody else saved
    assert.equal(shows(turn), '60 hours', 'never 60 minutes');
    p.type(size[1], '16');
    fill(size, ['custom', '7', '2']);
    assert.equal(shows(size), 'custom 16 3', 'never 16 and 2');
    fill(size.slice(0, 1), ['auto']);
    assert.equal(shows(size), 'custom 16 3', 'the typed width is not hidden behind Auto');
    p.type(area[0], '900');
    fill(area, ['700', '350']);
    assert.equal(shows(area), '900 350', 'the width and the height of the leaf area are two settings');
});

test('Tree Settings: times that the server rounds are saved after one press', async () => {
    const p = await savingTree();
    p.type('tree3d-leafNewHours', '50');
    p.type('tree3d-leafNewUnit', 'minutes');
    for (const id of ['tree3d-leafShowcaseSeconds', 'param-leafShowcaseSeconds']) p.type(id, '12.4');
    p.type('tree3d-leafFallMs', '5000');
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([p.light(), p.server.three.leafNewHours, p.server.three.leafShowcaseSeconds, p.names(), p.bar], ['50 minutes', 0.833, 12, [], 'All changes saved.']);
    p.type('tree3d-leafFallMs', '6000');
    assert.deepEqual(p.names(), ['Section visual3d'], 'and no other section is named with the next change');
    for (const id of ['tree3d-leafShowcaseSeconds', 'param-leafShowcaseSeconds']) p.type(id, '9.6');
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([p.server.three.leafShowcaseSeconds, p.names()], [10, []], 'in a save of one part');
    const small = tree({ collectTree3dSettings: () => ({ speed: 1.5 }) });
    assert.equal(JSON.stringify(small.run('collectTree3dSettings()')), '{"speed":1.5}', 'nothing is added that the form does not have');
});

test('Tree Settings: what the 3D save cut of a number that both trees share was not changed by somebody else', async () => {
    const p = await savingTree(), held = () => p.run('[parameterForm, parameterLoaded].map((one) => one.treeParameters).map((one) => `${one.leafFallThreshold}/${one.leafShowcaseSeconds}`).join()');
    p.run('parameterForm = { treeParameters: { leafFallThreshold: 600, leafShowcaseSeconds: 45 } }; parameterLoaded = structuredClone(parameterForm)'); // as the 2D save had sent them
    for (const [id, value] of [['leafFallThreshold', '600'], ['leafShowcaseSeconds', '45']]) p.type(`param-${id}`, value);
    p.type('tree3d-maxVisibleLeaves', '600');
    p.type('tree3d-leafShowcaseSeconds', '45');
    await p.run('treeAdjSaveAll()');
    assert.deepEqual([held(), p.names()], ['500/30,500/30', []]);
    p.server.shared.leafFallThreshold = 40; // now somebody else did
    await p.run('treeAdjReadSaved()');
    assert.equal(held(), '500/30,500/30', 'the next save has to ask');
    p.run('parameterForm = {}; parameterLoaded = {}'); // the form could not be loaded
    p.type('param-leafFallThreshold', '40');
    await p.run('treeAdjReadSaved()');
    assert.equal(p.run('Object.keys(parameterLoaded).length'), 0);
});

test('Tree Settings: a half typed number and a marked text stay as they are when an answer comes', async () => {
    const p = await savingTree(), size = p.get('param-size'), title = p.get('tree3d-titleText');
    p.type('tree3d-leafFallMs', '5000');
    await during(p, () => p.type('param-size', '0.0'));
    assert.equal(p.value('param-size'), '0.0', 'a 5 makes 0.05 of it');
    p.type('param-size', ''); // a lone minus: the browser shows it and gives no value
    size.validity = { badInput: true };
    size.written = 0;
    p.run('fillTree3dForm')(p.server.three);
    assert.deepEqual([size.written, p.names()], [0, ['Section canopy']], 'nothing was written over the minus, and it is still no saved value');
    size.validity = { badInput: false };
    p.type('param-size', '1');
    p.type('tree3d-titleText', 'Our tree');
    await during(p, () => { p.type('tree3d-titleText', 'Our tree'); [title.selectionStart, title.selectionEnd] = [0, 8]; });
    assert.deepEqual([title.value, title.selectionStart, title.selectionEnd, p.names()], ['Our tree', 0, 8, []], 'the next letter replaces the marked text');
});

test('Tree Settings: a value that is set back while its save runs is a change again', async () => {
    const p = await savingTree();
    p.type('tree3d-leafFallMs', '5000');
    await during(p, () => p.type('tree3d-leafFallMs', '4200'));
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.server.three.leafFallMs, p.names()], ['4200', 5000, ['Section visual3d']]);
    const pick = (value) => { p.get('tree3d-leafFallMs').value = value; p.fire('click', { target: p.element('pick', { closest: () => null }) }); }; // a quick pick fills the field without a word
    p.type('tree3d-leafFallMs', '6000');
    await during(p, () => pick('4400'));
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.server.three.leafFallMs, p.names()], ['4400', 6000, ['Section visual3d']]);
    p.type('tree3d-titleText', 'A tree');
    await during(p, () => pick('4500'));
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.server.three.leafFallMs, p.names()], ['4500', 4500, []], 'the save has a second part, which takes it along');
    const pending = p.ctx.treeAdjPending; // a 2D part comes first and fills nothing
    p.ctx.treeAdjPending = () => { const all = pending(); return { ...all, groups: [{ id: 'tree2d', run: () => new Promise((go) => { p.go = go; }) }, ...all.groups] }; };
    p.type('tree3d-leafFallMs', '6000');
    const save = p.run('treeAdjSaveAll()');
    await p.settle();
    pick('4600');
    p.go();
    await save;
    p.ctx.treeAdjPending = pending;
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.server.three.leafFallMs], ['4600', 4600], 'the next part does not put the 6000 back');
    p.type('tree3d-leafFallMs', '6000');
    await during(p, () => pick('4600'));
    p.type('tree3d-leafFallMs', String(p.server.three.leafFallMs));
    assert.deepEqual([p.run('unsavedPicked'), p.names()], [false, []], 'a click alone is no change');
    // his 2D save fills nothing, so the field holds the old value and the page would call that saved
    p.type('param-size', '3');
    p.type('tree3d-leafFallMs', '7000');
    await during(p, () => { p.server.size = '3'; p.type('param-size', '1'); });
    assert.deepEqual([p.value('param-size'), p.names()], ['1', ['Section canopy']]);
    p.type('param-size', '3');
    await p.run('treeAdjReadSaved()');
    assert.equal(p.run('unsavedPicked'), false);
});

test('Tree Settings: the answer of a save that comes after the page was left and opened again is no change', async () => {
    const p = await savingTree();
    p.type('tree3d-leafFallMs', '5000');
    p.hold = true;
    const save = p.run('saveTree3dSettings()');
    await p.settle();
    p.run('unsavedDrop()');
    await p.show('dashboard');
    await p.show('tree-adjustment');
    p.loaded();
    await p.settle();
    p.run('treeAdjReadSaved = async () => {}'); // the answer of the save alone
    p.hold = false;
    p.go();
    await save;
    assert.deepEqual([p.value('tree3d-leafFallMs'), p.run('unsavedTyped().length')], ['5000', 0]);
});

test('Tree Settings: a leaf picture that was picked stays picked when the lists are drawn again, until it is saved', async () => {
    const lists = {}, chosen = (id) => lists[id].find((tile) => tile.on) || null, page = {};
    const draw = (id) => async (saved) => { await settle(); lists[id] = ['a', 'b', 'c'].map((name) => { const tile = { dataset: { leafPath: name }, on: name === saved, click() { lists[id].forEach((one) => { one.on = one === tile; }); page.run('unsavedPicked = true'); } }; return tile; }); };
    const p = Object.assign(page, tree({ treeAdjChosenTile: chosen, loadAvailableLeafImages: draw('param-existingLeafList'), loadAvailableVipLeafImages: draw('param-existingVipLeafList') }));
    const all = p.ctx.document.querySelectorAll;
    p.ctx.document.querySelectorAll = (selector) => { const id = Object.keys(lists).find((one) => selector === `#${one} [data-leaf-path]`); return id ? lists[id] : all(selector); };
    p.saved.visualAssets = { leafImage: 'a' };
    await p.show('tree-adjustment');
    const both = async (leaf, vip) => { await Promise.all([p.run('loadAvailableLeafImages')(leaf), p.run('loadAvailableVipLeafImages')(vip)]); return [chosen('param-existingLeafList')?.dataset.leafPath, chosen('param-existingVipLeafList')?.dataset.leafPath]; };
    assert.deepEqual([await both('a', ''), p.run('unsavedPicked')], [['a', undefined], false], 'as the page opens');
    lists['param-existingLeafList'][1].click();
    lists['param-existingVipLeafList'][2].click();
    const again = both('a', '');
    p.run('unsavedPicked = false'); // another section was saved and read before the lists were drawn
    assert.deepEqual([await again, p.run('unsavedPicked')], [['b', 'c'], true], 'the server refused them, or another section was saved');
    assert.deepEqual(await both('b', ''), ['b', 'c'], 'the first one is saved');
    assert.deepEqual(await both('c', ''), ['c', 'c'], 'an upload takes the place of what was picked');
    p.run('unsavedDrop()');
    assert.deepEqual(await both('a', ''), ['a', undefined], 'Discard');
    lists['param-existingLeafList'][1].click();
    const late = both('a', '');
    p.run('unsavedDrop()');
    assert.deepEqual(await late, ['a', undefined], 'the page was left before the list came');
});

test('the caret stays in the field with the keyboard when several fields are put back', async () => {
    const p = open(TEXTS);
    p.late = 1;
    await p.show('form-management');
    p.type('fm-title', 'A long new title', 3);
    p.type('fm-subtitle', 'Another text', 7);
    await p.answers();
    assert.deepEqual([p.value('fm-title'), p.value('fm-subtitle'), p.get('fm-subtitle').selectionStart], ['A long new title', 'Another text', 7]);
});

test('Tree Settings: a number that only a load gives is shown and is no change', async () => {
    const p = await savingTree();
    p.type('tree3d-titleText', 'A tree');
    p.run("showTree3dMaxLeaves('30')");
    p.run("showTree3dShowcase('7')");
    assert.deepEqual([p.value('tree3d-maxVisibleLeaves'), p.value('tree3d-leafShowcaseSeconds'), p.run('unsavedTyped().map(({ id }) => id).join()')], ['30', '7', 'tree3d-titleText']);
    p.type('tree3d-maxVisibleLeaves', '600');
    p.run("showTree3dMaxLeaves('500')");
    assert.deepEqual([p.value('tree3d-maxVisibleLeaves'), p.names().includes('Section visual3d')], ['600', true], 'no save runs, so 600 is typed and not saved');
});

test('Tree Settings: the wall layout asks when a box stands somewhere else, not when it is put back', async () => {
    const p = tree(), box = { dataset: { kind: 'clock' }, style: { left: '1%', top: '2%', width: '3%', height: '4%' } };
    p.field('wall-engine-id');
    p.element('wall-preview', { children: [box] });
    const library = p.element('wall-library', { disabled: true }), save = p.element('save-tree-position', { disabled: true });
    if (p.ready) p.ready();
    await p.show('tree-adjustment');
    library.disabled = false;
    save.disabled = false; // no layout was ever saved, so its button waits
    if (p.library) p.library();
    assert.deepEqual(p.names(), []);
    box.style.left = '9%';
    if (p.library) p.library();
    assert.deepEqual(p.names(), ['Wall layout'], 'a save that failed leaves Save open, so it still counts');
    box.style.left = '1%';
    assert.deepEqual(p.names(), []);
    box.style.left = '9%';
    save.disabled = true;
    if (p.library) p.library();
    assert.deepEqual(p.names(), [], 'saved');
    library.disabled = true; // a save runs
    box.style.left = '20%';
    if (p.library) p.library();
    assert.deepEqual(p.names(), ['Wall layout'], 'not before the save has ended');
    box.style.left = '9%';
    assert.deepEqual(p.names(), []);
    p.get('wall-preview').lines['wall-item-change']?.();
    assert.deepEqual(p.names(), ['Wall layout'], 'another video in a box shows in no place of it');
});

test('the fields of a form that is filled again after its save are locked until then', async () => {
    let end, failing = false;
    const p = open({}, { hardwareSaveAll: async () => { await new Promise((go) => { end = go; }); if (failing) throw new Error('refused'); return 'done'; } });
    const [warn, off] = [p.field('hw-warn'), p.field('hw-off', { disabled: true })];
    p.locked = { box: '#hardware-drawer', fields: [warn, off] };
    p.type('hw-warn', '60');
    const saving = p.run('hardwareSaveAll()');
    assert.deepEqual([warn.disabled, off.disabled], [true, true]);
    p.focused = null; // the browser takes the keyboard from a field that is locked
    end();
    await saving;
    assert.deepEqual([warn.disabled, off.disabled, p.focused?.id], [false, true, 'hw-warn']);
    const third = p.run('hardwareSaveAll()'), other = p.element('other-button');
    other.focus();
    end();
    await third;
    assert.equal(p.focused.id, 'other-button', 'the keyboard that went on stays where it is');
    const search = p.ctx.document.querySelector;
    p.ctx.document.querySelector = (selector) => (selector === '#hardware-drawer [aria-invalid="true"]' ? warn : search(selector));
    const fourth = p.run('hardwareSaveAll()');
    end();
    await fourth;
    assert.equal(p.focused.id, 'hw-warn', 'a value that is not allowed gets it');
    failing = true;
    const again = p.run('hardwareSaveAll()');
    end();
    await assert.rejects(again, /refused/);
    assert.equal(warn.disabled, false);
});

test('a window with a form: a choice that was changed back is no change', () => {
    const p = open(TEXTS), inside = { closest: (selector) => (selector.includes('.users-dialog') ? {} : null), type: 'radio', name: 'role' };
    const [staff, admin] = [p.field('role-staff', { ...inside, checked: true }), p.field('role-admin', inside)];
    p.window = p.element('users-window');
    const choose = (one) => { p.fire('focusin', { target: one }); for (const other of [staff, admin]) other.checked = other === one; };
    choose(admin);
    assert.equal(p.closing(), true);
    choose(staff);
    assert.equal(p.closing(), false);
});

test('Questions: a new question with only another number or choice counts too', () => {
    const p = open(TEXTS, { questionEditIsDirty: () => false, questionAddIsDirty: () => false });
    const order = p.field('display-order', { type: 'number', value: '4' }), required = p.field('is-required', { value: '1', options: ['1', '0'] });
    const all = p.ctx.document.querySelectorAll;
    p.ctx.document.querySelectorAll = (selector) => (selector.startsWith('#add-question-form :is(') ? [order, required] : all(selector));
    p.run("unsavedOpened('questions')");
    assert.deepEqual(p.names(), []);
    order.value = '9';
    assert.deepEqual(p.names(), ['the new question']);
    order.value = '4';
    required.value = '0';
    assert.deepEqual(p.names(), ['the new question']);
    required.value = '1';
    assert.deepEqual(p.names(), []);
    p.ctx.questionAddIsDirty = () => true;
    assert.deepEqual(p.names(), ['the new question'], 'its text or type');
});

test('Visitor Data Archive: a custom number that is not in use is no change', () => {
    const box = { hidden: true }, field = (value, inside) => ({ type: 'text', value, closest: () => (inside && box.hidden ? box : null) });
    const [keep, custom, tick, dot] = [field('12 months'), field('5', true), { ...field('on'), type: 'checkbox', checked: true }, { ...field('keep'), type: 'radio', checked: false }];
    const ctx = vm.createContext({ document: { getElementById: () => ({ querySelectorAll: () => [keep, custom, tick, dot] }) } });
    vm.runInContext(part('visitorArchive', 'vaSnapshot'), ctx);
    const first = ctx.vaSnapshot();
    Object.assign(box, { hidden: false });
    Object.assign(keep, { value: 'custom' });
    custom.value = '7';
    const seven = ctx.vaSnapshot();
    assert.notEqual(seven, first);
    custom.value = '8';
    assert.notEqual(ctx.vaSnapshot(), seven);
    keep.value = '12 months';
    box.hidden = true;
    assert.equal(ctx.vaSnapshot(), first);
    for (const one of [tick, dot]) {
        one.checked = !one.checked;
        assert.notEqual(ctx.vaSnapshot(), first, one.type);
        one.checked = !one.checked;
    }
});

test('Style & Theme: the name of the next theme, typed while the first one is saved, stays in the box', async () => {
    for (const next of ['', 'Second']) {
        let closed = 0;
        const box = { value: 'First', focus() {} };
        const ctx = vm.createContext({ document: { getElementById: (id) => (id === 'new-theme-name' ? box : null) }, savedThemesCache: [], captureCurrentThemeData: () => ({}), themeSay() {}, console: { log() {}, error() {} }, closeSaveThemeForm: () => { closed += 1; }, loadSavedThemes: async () => {},
            fetch: async () => { if (next) box.value = next; return { ok: true, json: async () => ({ theme_id: 1 }) }; } });
        vm.runInContext(part('themes', 'saveCurrentTheme'), ctx);
        await ctx.saveCurrentTheme();
        assert.equal(closed, next ? 0 : 1);
    }
});

test('a window with a form asks on a refresh, a closed tab and Sign out now', async () => {
    const p = open(TEXTS), name = p.field('user-name', { value: 'ada', closest: (selector) => (selector.includes('.users-dialog') ? {} : null) });
    p.window = p.element('users-window');
    p.fire('focusin', { target: name });
    assert.equal(p.closing(), false);
    name.value = 'ada tan';
    assert.equal(p.closing(), true);
    await p.press('handleLogout()');
    assert.match(p.asked[0]?.message || '', /^Not saved yet: the open window\./);
    name.value = 'ada';
    assert.equal(p.closing(), false);
    name.value = 'ada tan';
    name.getClientRects = () => [];
    assert.equal(p.closing(), false, 'the window is hidden');
    name.getClientRects = () => [1];
    p.window = null;
    p.fire('focusin', { target: p.get('fm-title') });
    assert.equal(p.closing(), false, 'the window was closed');
    for (const box of [null, p.element('a-list')]) { // the search of the menu, and one in a window without a form
        const search = p.field(`search-${box?.id}`, { closest: () => null });
        p.window = box;
        p.fire('focusin', { target: search });
        search.value = 'mail';
        assert.equal(p.closing(), false, 'a search is no setting');
    }
});

test('a role that was taken away: the text of an open window does not stop the page', () => {
    const p = open(TEXTS), name = p.field('user-name', { closest: (selector) => (selector.includes('.users-dialog') ? {} : null) });
    let asked = null;
    Object.assign(p.ctx, { updateUIForUser() {}, formatRoleName: String, adminPageStays: () => false, adminPageAccount: () => ({ name: 'ada', role: 'system_admin' }) });
    p.ctx.location.reload = () => { asked = p.closing(); };
    vm.runInContext(part('signedInAs', 'adminAccountIs'), p.ctx);
    p.window = p.element('users-window');
    p.fire('focusin', { target: name });
    name.value = 'Ann';
    assert.equal(p.closing(), true);
    p.run("adminAccountIs('ada', 'IT_staff')");
    assert.equal(asked, false);
});

test('"Leave without saving" gives up what a page would keep by itself, Stay and an unchanged page do not', async () => {
    const calls = [], note = (name) => (...own) => { calls.push([name, ...own].join(' ')); };
    const drops = { closeAddOverlayModal: note('overlay'), closeEditQuestionModal: note('edited question'), closeAddQuestionModal: note('new question'), vaDiscardSettings: note('archive'), resetAssetSettingsForm: note('asset'), stopHealthRename: note('tablet') };
    for (const [page, change, name, given] of [
        ['overlay', (p, on) => { p.overlay = [{ value: on ? 'My overlay' : '' }]; }, 'the new overlay', ['overlay true']],
        ['questions', (p, on) => { p.ctx.questionEditIsDirty = () => on; }, 'the question you are editing', ['edited question', 'new question']],
        ['visitor-archive', (p, on) => { p.ctx.vaIsDirty = () => on; }, 'the archive settings', ['archive']],
        ['asset', (p, on) => { p.asset.threshold.value = on ? '-60' : '-75'; }, 'the asset settings', ['asset']],
        ['health', (p, on) => { p.type('tablet-name', on ? 'Desk 7' : 'Desk 1'); }, 'the tablet name', ['tablet']]]) {
        const p = open({}, { questionEditIsDirty: () => false, questionAddIsDirty: () => false, vaIsDirty: () => false });
        p.asset = { threshold: { value: '-75' }, timeout: { value: '30' }, alertEnabled: { checked: true } };
        const tablet = p.field('tablet-name', { value: 'Desk 1' }), all = p.ctx.document.querySelectorAll;
        p.ctx.document.querySelectorAll = (selector) => (selector === '#ov-add-form input' ? p.overlay || [] : selector === '#health-tablets .health-rename input' ? [tablet] : all(selector));
        Object.assign(p.ctx, drops, { getAssetSettingsElements: () => p.asset });
        p.run(`assetSettingsSaved = { threshold: -75, timeoutSeconds: 30, alertEnabled: true }; unsavedOpened('${page}')`);
        calls.length = 0;
        assert.deepEqual(p.names(), [], page);
        change(p, true);
        assert.deepEqual(p.names(), [name]);
        await p.show('audit');
        assert.deepEqual([p.asked.length, calls], [1, []], `${page}: Stay`);
        p.answer = true;
        await p.show('audit');
        assert.deepEqual([p.page(), calls], ['audit', given], `${page}: Leave`);
        change(p, false);
        p.run(`unsavedOpened('${page}')`);
        await p.show('timer-countdown');
        assert.equal(p.asked.length, 2, `${page}: nothing changed`);
    }
});

test('the drawers of Maintenance and System Hardware count only while they are open', () => {
    const p = open({}, { incidentsDrawerDirty: true, hardwareShown: { alerts: {} }, hardwareSamplingDirty: () => p.sampling, hardwareAlertsDiffer: () => p.alerts });
    p.sampling = true;
    for (const [page, id, name] of [['maintenance', 'incidents-drawer', 'the incident settings'], ['hardware', 'hardware-drawer', 'the hardware settings']]) {
        const drawer = p.element(id, { open: true });
        p.run(`unsavedOpened('${page}')`);
        assert.deepEqual([p.names(), p.closing()], [[name], true]);
        drawer.open = false;
        assert.deepEqual([p.names(), p.closing()], [[], false]);
        drawer.open = true;
    }
    [p.sampling, p.alerts] = [false, true];
    assert.deepEqual(p.names(), ['the hardware settings'], 'the lines of the alerts count as well as the sampling');
    p.alerts = false;
    assert.deepEqual(p.names(), []);
    p.run("incidentsDrawerDirty = false; unsavedOpened('maintenance')");
    assert.deepEqual(p.names(), [], 'open and nothing changed');
});

test('the incident drawer asks when its link to AI Settings is clicked, and closes with its page', async () => {
    const p = open({}, { incidentsDrawerDirty: true, closeIncidentSettings: () => { p.closed = (p.closed || 0) + 1; } });
    p.element('incidents-drawer', { open: true });
    await p.show('maintenance');
    const before = p.closed || 0;
    await p.show('ai-settings');
    assert.deepEqual([p.asked[0]?.message, p.page(), p.closed || 0], ['Not saved yet: the incident settings. Press Stay to go back and save.', 'maintenance', before]);
    p.answer = true;
    await p.show('ai-settings');
    assert.deepEqual([p.page(), p.closed], ['ai-settings', before + 1]);
    assert.doesNotMatch(read('admin.html'), /closeIncidentSettings\(\); showPage/, 'the link itself throws nothing away');
});

test('Asset settings are compared by value, because their own mark stays after a value was changed back', async () => {
    const els = { threshold: { value: '-75' }, timeout: { value: '30' }, alertEnabled: { checked: true } };
    const p = open({}, { getAssetSettingsElements: () => els });
    p.run("assetSettingsSaved = { threshold: -75, timeoutSeconds: 30, alertEnabled: true }; unsavedOpen = 'asset'");
    assert.deepEqual(p.names(), []);
    els.threshold.value = '-60';
    assert.deepEqual(p.names(), ['the asset settings']);
    els.threshold.value = '-75.0';
    assert.deepEqual(p.names(), []);
    els.timeout.value = '31';
    assert.deepEqual(p.names(), ['the asset settings']);
    els.timeout.value = '30';
    els.alertEnabled.checked = false;
    assert.deepEqual(p.names(), ['the asset settings']);
    p.run('assetSettingsSaved = null');
    assert.deepEqual([p.names(), p.warned], [[], undefined], 'nothing is loaded yet');
});

test('a value that a button fills in is typed too: a late load does not take back a quick pick', async () => {
    const c = open(COUNTDOWN);
    c.late = 1;
    await c.show('timer-countdown');
    await c.press('pickTimerCountdown(8)');
    await c.answers();
    assert.deepEqual([c.value('timer-countdown-seconds'), c.names()], ['8', ['timer-countdown-seconds']]);
    await c.press('pickTimerCountdown(5)');
    assert.deepEqual(c.names(), []);
});

test('after a save a load shows what the server has, however often it is asked', async () => {
    const p = await texts();
    await p.run('saveFormUISettings()');
    TEXTS['form-ui'].landingTitle = 'From another PC';
    for (let i = 0; i < 2; i += 1) {
        await p.run('loadFormUISettings()');
        assert.deepEqual([p.value('fm-title'), p.names()], ['From another PC', []]);
    }
    TEXTS['form-ui'].landingTitle = 'Welcome';
});

test('after Reset a new change counts again, also before the saved values are there', async () => {
    const c = open(COUNTDOWN);
    await c.show('timer-countdown');
    c.type('timer-countdown-seconds', '9');
    c.answer = true;
    c.late = 1;
    await c.press('loadTimerCountdownSetting()');
    assert.deepEqual(c.names(), []);
    c.type('timer-countdown-seconds', '7');
    assert.deepEqual(c.names(), ['timer-countdown-seconds']);
    await c.press('loadTimerCountdownSetting()');
    await c.answers();
    assert.deepEqual([c.value('timer-countdown-seconds'), c.names()], ['5', []]);
    await c.press('pickTimerCountdown(8)');
    assert.deepEqual(c.names(), ['timer-countdown-seconds']);
});

test('Leave empties a field that no load fills again', async () => {
    const p = open();
    await p.show('digital-tree');
    p.type('vip-name-input', 'Ada Tan');
    p.answer = true;
    await p.show('audit');
    await p.show('digital-tree');
    assert.deepEqual([p.value('vip-name-input'), p.names()], ['', []]);
});

test('Tree Settings: Discard gives the typed values up before the saved ones are loaded', async () => {
    const order = [], word = (name) => () => { order.push(name); };
    const ctx = vm.createContext({ treeAdjPending: () => ({ folds: ['leaf'] }), treeAdjNamed: (folds) => folds, treeAdjChangeMap() {}, treeAdjFoldName: String, uiConfirm: async () => true, unsavedDrop: word('drop'), treeAdjFileCameBack: async () => false, loadParameters: word('load'), treeAdjShowBar() {}, treeAdjReadSaved() {}, setTimeout() {}, console });
    ctx.window = ctx;
    vm.runInContext(part('treeAdjustment', 'treeAdjDiscard'), ctx);
    await ctx.treeAdjDiscard();
    assert.deepEqual(order, ['drop', 'load']);
    ctx.uiConfirm = async () => false;
    await ctx.treeAdjDiscard();
    assert.deepEqual(order, ['drop', 'load'], 'Cancel gives nothing up');
});

test('a page that a role may not open any more is left without a question', () => {
    const order = [], own = { showPage: (name) => order.push(name), unsavedDrop: () => order.push('drop') };
    const lines = read('js/core.js').split('\r\n').join('\n').match(/^    if \(!stay && currentPage && .*?^    }$/ms)[0];
    vm.runInNewContext(lines, { stay: false, currentPage: { id: 'users-page' }, role: 'admin', ...own });
    assert.deepEqual(order, ['drop', 'dashboard']);
});

test('Overlays: "Add overlay" pressed again goes back to the open form and empties nothing', () => {
    const name = { value: 'My overlay', focus() { this.focused = true; } };
    const ctx = vm.createContext({ overlayAdding: true, overlayAddOpener: null, overlayList: [], overlayOpenId: null, sessionStorage: { getItem: () => 'system_admin' }, showNotification() {}, document: { activeElement: null, getElementById: (id) => (id === 'ov-add-name' ? name : { set innerHTML(text) { name.value = ''; } }) } });
    vm.runInContext(part('overlays', 'showAddOverlayModal'), ctx);
    ctx.showAddOverlayModal();
    assert.deepEqual([name.value, name.focused], ['My overlay', true]);
    Object.assign(name, { value: 'old' });
    ctx.overlayAdding = false;
    try { ctx.showAddOverlayModal(); } catch { /* the rest of the form is not here */ }
    assert.equal(ctx.overlayAdding, true, 'pressed the first time it opens the form');
});

test('a comparison that breaks never locks somebody in', async () => {
    const p = open({}, { vaIsDirty: () => { throw new Error('broken'); } });
    await p.show('visitor-archive');
    await p.show('audit');
    assert.deepEqual([p.page(), p.asked.length], ['audit', 0]);
    assert.match(p.warned || '', /could not be compared/);
});

test('Style & Theme: a colour that was changed back is no change, and a starter theme asks first', async () => {
    const [NAVY, TEAL] = ['#0F172A', '#0F766E'], tab = await theme.open(new Map(), theme.server());
    tab.run('initThemeSettings()');
    const first = tab.colour('button-color'), unsaved = () => tab.run('themeUnsaved');
    tab.pick('button-color', TEAL);
    assert.equal(unsaved(), true);
    assert.match(tab.says().textContent, /not saved yet/);
    tab.pick('button-color', first.slice(0, 7).toLowerCase());
    assert.deepEqual([unsaved(), tab.says().textContent], [false, ''], `${first} and its short form are one colour`);
    tab.pick('button-color', NAVY);
    let asked = 0;
    tab.run('globalThis').uiConfirm = async () => { asked += 1; return false; };
    await tab.run('useStarterTheme(0)');
    assert.deepEqual([asked, tab.colour('button-color')], [1, NAVY]);
    tab.run('globalThis').uiConfirm = async () => true;
    tab.run("themeSettings['pulse-page'].useGlobal = false");
    tab.pick('button-color', TEAL, 'pulse-page');
    assert.equal(tab.colour('button-color', 'pulse-page'), TEAL);
    await tab.run('useStarterTheme(0)');
    assert.deepEqual([unsaved(), tab.colour('button-color')], [false, '#047857']);
    assert.notEqual(tab.colour('button-color', 'pulse-page'), TEAL, 'the colour of one page that was not saved is gone too, as the question said');
});

test('Style & Theme: the own colours of one page count, and Apply asks like a starter theme', async () => {
    const [NAVY, TEAL] = ['#0F172A', '#0F766E'], tab = await theme.open(new Map(), theme.server()), unsaved = () => tab.run('themeUnsaved');
    let asked = 0;
    tab.run('initThemeSettings()');
    await tab.run('useStarterTheme(0)');
    tab.run("themeSettings['pulse-page'].useGlobal = false");
    tab.pick('button-color', NAVY, 'pulse-page');
    assert.equal(unsaved(), true);
    tab.run("themeSettings['pulse-page'].useGlobal = true; themeMarkUnsaved(true)");
    assert.equal(unsaved(), false, 'a page that follows the overall colours again shows the same as before');
    tab.pick('button-color', NAVY);
    tab.run('globalThis').uiConfirm = async () => { asked += 1; return false; };
    await tab.run('activateSavedTheme(1)');
    assert.deepEqual([asked, unsaved(), tab.colour('button-color')], [1, true, NAVY], 'Apply asks in the same way');
    tab.pick('button-color', '#047857');
    await tab.run('activateSavedTheme(1)');
    assert.equal(asked, 1, 'nothing would be lost');
    tab.run("themeSettings['pulse-page'].useGlobal = false");
    tab.pick('button-color', NAVY, 'pulse-page');
    await tab.save();
    assert.equal(unsaved(), false);
    tab.pick('button-color', TEAL, 'pulse-page');
    assert.equal(unsaved(), true, 'a page with its own colours');
});

test('the functions of other files that are watched are there under these names, and every one is watched', () => {
    const files = [...read('admin.html').matchAll(/<script src="\/admin\/(js\/[\w-]+\.js)/g)].map(([, name]) => name).filter((name) => fs.existsSync(path.join(__dirname, '../../frontend/admin', name))).map(read).join('\n');
    const names = ['populateParameterForm', 'fillTree3dForm', 'showTree3dStage', 'showTree3dMusicTracks', 'showTree3dMaxLeaves', 'showTree3dShowcase', 'useTree3dMusicNow', 'refreshTreeData', 'treeAdjSnapshot', 'treeAdjReadSaved', 'sendParameters', 'takeSavedParameters', 'uiFileIsBack',
        'vaSaveSettings', 'saveIncidentSettings', 'hardwareSaveAll', 'saveHealthRename', 'loadTimerCountdownSetting', 'loadFormUISettings', 'loadLandingPageQR', 'loadCacheStorageMode', 'loadEmailConfig', 'loadBadgeEmailTemplates', 'loadParameters', 'loadTreeTitleSettings', 'loadTreeStageSelection'];
    const own = Object.fromEntries(names.map((name) => [name, () => {}])), p = open({}, own);
    for (const name of names) {
        assert.match(files, new RegExp(`^(async )?function ${name}\\(`, 'm'), name);
        assert.notEqual(p.ctx[name], own[name], `${name} is watched`);
    }
});

test('the fields of each page and the boxes of the locked forms are in the page', () => {
    const html = read('admin.html'), lists = open().run('Object.values(UNSAVED_PAGES).map(({ fields }) => fields || "")').join();
    for (const id of [...new Set([...lists.matchAll(/#([\w-]+)/g)].map(([, one]) => one).concat('va-settings-fields', 'incidents-drawer', 'hardware-drawer', 'tree3d-musicStyle', 'tree3d-viewName', 'wall-source'))]) assert.ok(html.includes(`id="${id}"`) || id === 'rename-theme-input', id); // themes.js draws that one
});

test('the page loads this file after all the files it watches', () => {
    const scripts = [...read('admin.html').matchAll(/<script src="[^"]*\/js\/([\w-]+)\.js/g)].map(([, name]) => name);
    assert.equal(scripts.at(-1), 'unsaved');
});
// <Jun Kai end>
