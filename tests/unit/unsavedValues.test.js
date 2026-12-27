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

test('the keyboard goes back to the field after Stay when the page search had it, because the search closes', async () => {
    const p = await texts();
    p.fire('keydown', {});
    p.focused = null;
    await p.show('audit');
    assert.equal(p.focused?.id, 'fm-title');
    const link = p.element('link');
    link.focus();
    await p.show('audit');
    assert.equal(p.focused.id, 'link', 'a link of the menu keeps the keyboard');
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

test('Tree Leaves: a name that is on the VIP list already leaves the box', async () => {
    const p = open({}, { loadVipData() {}, setVipStatus() {}, vipAlready() {}, saveVipName: async () => ({ existing: 'Ada Tan' }) });
    await p.show('digital-tree');
    p.type('vip-name-input', 'ADA TAN');
    await p.run('addVip()');
    assert.deepEqual([p.value('vip-name-input'), p.names()], ['', []]);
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
        treeAdjChangeMap: () => ({}), treeAdjNamed: (folds) => folds, treeAdjFoldName: (name) => `Section ${name}`, treeAdjReadSaved: async () => {}, treeAdjSnapshot: () => p.tree.map((one) => [one.id, one.value]),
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
});

test('Tree Settings: a picked picture counts, and Refresh Data asks before it draws them new', async () => {
    const p = tree();
    await p.show('tree-adjustment');
    p.run('refreshTreeData()');
    assert.deepEqual([p.refreshed, p.asked.length], [1, 0]);
    p.tile = true;
    assert.deepEqual(p.names(), [], 'a picture that nobody picked here');
    p.fire('click', { target: { closest: (selector) => (selector.includes('#param-existingLeafList') ? {} : null) } });
    assert.deepEqual(p.names(), ['Section leaf']);
    await p.run('refreshTreeData()');
    assert.deepEqual([p.refreshed, p.asked[0].title], [1, 'Discard your changes?']);
    p.tile = false;
    assert.deepEqual(p.names(), [], 'the first picture is picked again');
});

test('Tree Settings: what is typed while Save all runs is part of what it puts back', async () => {
    const p = tree();
    await p.show('tree-adjustment');
    p.type('param-size', '1.5');
    const kept = p.run('treeAdjSnapshot()');
    p.ctx.treeAdjSaving = true;
    p.type('tree3d-speed', '9');
    assert.deepEqual([...kept].map((one) => [...one]), [['param-size', '1.5'], ['tree3d-speed', '9']]);
    p.ctx.treeAdjSaving = false;
    p.type('tree3d-speed', '8');
    assert.equal(kept[1][1], '9');
});

test('Tree Settings: the wall layout asks when a box stands somewhere else, not when it is put back', async () => {
    const p = tree(), box = { dataset: { kind: 'clock' }, style: { left: '1%', top: '2%', width: '3%', height: '4%' } };
    p.field('wall-engine-id');
    p.element('wall-preview', { children: [box] });
    const library = p.element('wall-library', { disabled: true }), save = p.element('save-tree-position', { disabled: true });
    if (p.ready) p.ready();
    await p.show('tree-adjustment');
    library.disabled = false;
    if (p.library) p.library();
    assert.deepEqual(p.names(), []);
    box.style.left = '9%';
    save.disabled = false;
    if (p.library) p.library();
    assert.deepEqual(p.names(), ['Wall layout'], 'a save that failed leaves Save open, so it still counts');
    box.style.left = '1%';
    assert.deepEqual(p.names(), []);
    box.style.left = '9%';
    save.disabled = true;
    if (p.library) p.library();
    assert.deepEqual(p.names(), [], 'saved');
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
});

test('Visitor Data Archive: a custom number that is not in use is no change', () => {
    const box = { hidden: true }, field = (value, inside) => ({ type: 'text', value, closest: () => (inside && box.hidden ? box : null) });
    const [keep, custom] = [field('12 months'), field('5', true)];
    const ctx = vm.createContext({ document: { getElementById: () => ({ querySelectorAll: () => [keep, custom] }) } });
    vm.runInContext(part('visitorArchive', 'vaSnapshot'), ctx);
    const first = ctx.vaSnapshot();
    Object.assign(box, { hidden: false });
    Object.assign(keep, { value: 'custom' });
    custom.value = '7';
    assert.notEqual(ctx.vaSnapshot(), first);
    keep.value = '12 months';
    box.hidden = true;
    assert.equal(ctx.vaSnapshot(), first);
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
    p.window = null;
    p.fire('focusin', { target: p.get('fm-title') });
    assert.equal(p.closing(), false, 'the window was closed');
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
    tab.pick('button-color', first.slice(0, 7).toLowerCase());
    assert.equal(unsaved(), false, `${first} and its short form are one colour`);
    tab.pick('button-color', NAVY);
    let asked = 0;
    tab.run('globalThis').uiConfirm = async () => { asked += 1; return false; };
    await tab.run('useStarterTheme(0)');
    assert.deepEqual([asked, tab.colour('button-color')], [1, NAVY]);
    tab.run('globalThis').uiConfirm = async () => true;
    await tab.run('useStarterTheme(0)');
    assert.deepEqual([unsaved(), tab.colour('button-color')], [false, '#047857']);
});

test('the page loads this file after all the files it watches', () => {
    const scripts = [...read('admin.html').matchAll(/<script src="[^"]*\/js\/([\w-]+)\.js/g)].map(([, name]) => name);
    assert.equal(scripts.at(-1), 'unsaved');
});
// <Jun Kai end>
