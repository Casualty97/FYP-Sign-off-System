// Owner: Role 3, Jun Kai.
// Unit tests for who to call: the two texts in the detection settings, the answers that carry them, the line on every part of
// a page that tells staff to ask IT, and the fault emails. The real settings and routes on a temp folder, the real page
// scripts on a stand in for the browser, and no mail is sent. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'it-support-'));
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
Object.assign(require('../../backend/core/paths'), { dataFile: (name) => path.join(DIR, name), DATA: DIR });
const requireAuth = (req, res, next) => next(), requireAdmin = (req, res, next) => next(), audits = [];
const stub = (file, exports) => { const name = require.resolve(`../../backend/${file}`); require.cache[name] = { id: name, filename: name, loaded: true, exports }; };
stub('core/db', {});
stub('core/auth', { requireAuth, requireAdmin });
stub('core/audit', { logAudit: (...row) => audits.push(row.slice(0, 4)) });
stub('features/aiops/engine', { getStatus: () => ({ detectors: [] }), counts: async () => ({ open: 0 }), applySettings() {}, advisor: {}, store: {} });
stub('features/health/checks', { runAll: async () => ({ checks: [] }) });
stub('features/maintenance/localView', { build: async () => ({ at: 'now' }) });
const settings = require('../../backend/features/aiops/settings');
const { review } = require('../../backend/features/aiops/settingsReview');
const playbooks = require('../../backend/features/aiops/playbooks');
const incidents = require('../../backend/features/aiops/incidents');
const { createFaultMail } = require('../../backend/features/aiops/faultMail');
const { incidentPage } = require('./helpers/incidentPage');
const diskAnswer = require('./helpers/diskAnswer');

const NOW = Date.parse('2026-12-26T02:00:00Z'), ROLE = { role: 'system_admin', username: 'staff', id: 1 };
const DESK = { name: 'RP Service Desk', reach: '+65 6510-3000' }, LINE = 'IT support: RP Service Desk, +65 6510-3000';
const file = path.join(DIR, settings.FILE_NAME);
const put = (saved) => fs.writeFileSync(file, typeof saved === 'string' ? saved : JSON.stringify(saved));
async function send(router, method, url, body) {
    const { route } = router.stack.find((layer) => layer.route && layer.route.path === url && layer.route.methods[method]);
    let status = 200, answer = null;
    const res = { status(code) { status = code; return res; }, set() {}, json(sent) { answer = JSON.parse(JSON.stringify(sent)); } };
    await route.stack[route.stack.length - 1].handle({ body, query: {}, params: {}, session: { user: ROLE } }, res);
    return { status, ...answer };
}

test('the two texts are plain, trimmed and not too long, and a page that does not send them leaves them alone', () => {
    const before = { ...settings.DEFAULTS, itName: DESK.name, itReach: DESK.reach };
    const saved = (body) => { const got = settings.validate(body, before); return got.error ? got.field : [got.settings.itName, got.settings.itReach]; };
    assert.deepEqual(saved({ intervalSeconds: 120 }), [DESK.name, DESK.reach]);
    assert.deepEqual(saved({ itName: '  Mr Tan  ', itReach: '\u202A6510 3000\u202C' }), ['Mr Tan', '6510 3000'], 'spaces around it and marks that nobody sees go');
    assert.deepEqual(saved({ itName: '', itReach: ' ' }), ['', '']);
    assert.deepEqual(saved({ itName: `  ${'n'.repeat(60)}  `, itReach: 'r'.repeat(80) }), ['n'.repeat(60), 'r'.repeat(80)]);
    for (const bad of ['n'.repeat(61), 'a\nb', 'a\tb', 'a\u0000b', 'a\u2028b', 'a\u2029b', '\ud800', 7, null, ['x'], { a: 1 }, true]) assert.equal(saved({ itName: bad }), 'itName', JSON.stringify(bad));
    assert.equal(saved({ itReach: 'r'.repeat(81) }), 'itReach');
    assert.match(settings.validate({ itName: 'a\nb' }, before).error, /plain text on one line, at most 60 characters/);
    const now = review(before, { ...before, itName: '', itReach: '' }).changes;
    assert.deepEqual(now.map((change) => [change.label, change.before, change.after]), [['Who to call', DESK.name, 'nobody'], ['Phone or how to reach them', DESK.reach, 'none']]);
});

test('a file that cannot be used, or a text in it that is none, names nobody or who was read last', () => {
    put({});
    assert.equal(settings.contact(), null);
    for (const [saved, want] of [[{ itName: ' Desk ' }, { name: 'Desk', reach: '' }], [{ itReach: '6510 3000' }, { name: '', reach: '6510 3000' }]]) { put(saved); assert.deepEqual(settings.contact(), want); }
    // a name that cannot be used takes the new number with it: the name of one never stands beside the number of another
    for (const broken of ['{"cut', { itName: 7, itReach: 'x'.repeat(200) }, { itName: 'n'.repeat(61), itReach: '9999 9999' }]) {
        put({ itName: DESK.name, itReach: DESK.reach });
        settings.read();
        put(broken);
        assert.deepEqual(settings.contact(), DESK, JSON.stringify(broken));
        assert.match(settings.note().problem, /detection settings file/);
    }
    assert.deepEqual([settings.repair({ itName: 7, itReach: 'a\nb' }).itName, settings.repair({ itReach: 'a\nb' }).itReach, settings.contact({})], ['', '', null]);
});

test('each answer that a page is drawn from carries it, a save writes no text of it into the audit log or the terminal', async (t) => {
    put({});
    const said = [];
    for (const how of ['log', 'warn', 'error', 'info']) t.mock.method(console, how, (...words) => said.push(words.join(' ')));
    const [aiops, health, maintenance] = ['aiops', 'health', 'maintenance'].map((name) => require(`../../backend/features/${name}/routes`));
    const carried = async () => {
        const { route } = aiops.stack.find((layer) => layer.route && layer.route.path === '/status');
        let status = null;
        await route.stack[1].handle({}, { json: (sent) => { status = sent.status; } });
        return [status.itSupport, (await send(health, 'get', '/')).health.itSupport, (await send(maintenance, 'get', '/local')).local.itSupport];
    };
    assert.deepEqual(await carried(), [null, null, null]);
    assert.equal((await send(aiops, 'put', '/settings', { itName: DESK.name, itReach: DESK.reach })).success, true);
    assert.deepEqual(await carried(), [DESK, DESK, DESK]);
    assert.equal((await send(aiops, 'put', '/settings', { itName: 'a\nb' })).field, 'itName');
    assert.deepEqual(audits, [['AIOPS_SETTINGS_UPDATE', 'staff', 'aiops', null]]);
    // the whole number: a file name with a time in it can hold 6510 by chance
    assert.doesNotMatch(said.join('\n'), /Service Desk|6510[^0-9]?3000/);
    const gate = (router, method, url) => router.stack.find((layer) => layer.route && layer.route.path === url && layer.route.methods[method]).route.stack.slice(0, -1).map((step) => step.handle);
    for (const [router, url] of [[aiops, '/status'], [health, '/'], [maintenance, '/local']]) assert.ok(gate(router, 'get', url).includes(requireAuth), url);
    assert.ok(gate(aiops, 'put', '/settings').includes(requireAdmin));
});

const page = incidentPage(NOW);
page.run('document.querySelectorAll = () => []');
page.parts['mt-fault'].scrollIntoView = () => {};
const withLine = (html, contact = DESK, isTest = false) => { page.set({ html, contact, isTest }); return page.run('withItSupport(html, contact, isTest)'); };
const named = (contact) => { page.set({ answer: { status: { itSupport: contact } } }); page.run('keepItContact(answer)'); };
const lineOf = (contact, isTest) => { page.set({ contact, isTest }); return page.run('itSupportLine(contact, isTest)'); };
const words = (html) => html.replace(/<[^>]+>/g, '');
const count = (html) => html.split('class="mt-it"').length - 1;

test('the line stands once, under the first sentence that tells to ask IT, and only there', () => {
    const line = lineOf(DESK);
    assert.equal(words(line), LINE);
    assert.equal(withLine('<ol><li>Wait.</li><li>For anything else, ask IT.</li><li>Call IT support.</li></ol>'), `<ol><li>Wait.</li><li>For anything else, ask IT.${line}</li><li>Call IT support.</li></ol>`);
    assert.equal(withLine('<p>Ask IT: was a <b>backup</b> planned?</p><p>x</p>'), `<p>Ask IT: was a <b>backup</b> planned?${line}</p><p>x</p>`);
    for (const none of ['<p>Open it and call it a day.</p>', '<p>IT knows the times.</p>', '<p>Tell an IT admin.</p>', '<p title="ask IT">x</p>', '<p>ask ITEM</p>', '<p>Task IT.</p>', '', 'ask IT']) assert.equal(withLine(none), none);
    for (const nobody of [null, {}, { name: '', reach: '' }]) assert.equal(withLine('<p>Ask IT.</p>', nobody), '<p>Ask IT.</p>');
    assert.equal(count(withLine(withLine('<p>Ask IT.</p>'))), 1);
    assert.match(words(withLine('<p>Ask IT.</p>', DESK, true)), /3000\. This is a test incident, so do not call\.$/);
    const css = fs.readFileSync(path.join(ROOT, 'frontend/admin/admin.css'), 'utf8');
    assert.match(css, /\.mt-it \{ display: block;/);
    assert.match(css, /#incidents-settings-help \{ min-width: 0; overflow-wrap: anywhere; \}/, 'a long word stays inside the drawer after a save');
});

test('a text is never taken for HTML, and only a number alone is a link', () => {
    const drawn = (name, reach) => lineOf({ name, reach });
    assert.equal(drawn('<img src=x onerror=alert(1)>', '"><b>$&'), '<span class="mt-it"><b>IT support:</b> &lt;img src=x onerror=alert(1)&gt;, &quot;&gt;&lt;b&gt;$&amp;</span>');
    assert.equal(drawn('', '6510 3000'), '<span class="mt-it"><b>IT support:</b> <a href="tel:65103000" data-act="call-it">6510 3000</a></span>');
    assert.equal(drawn('Desk', ''), '<span class="mt-it"><b>IT support:</b> Desk</span>');
    assert.match(drawn('Desk', '+65 6510-3000'), /<a href="tel:\+6565103000" data-act="call-it">\+65 6510-3000<\/a>/);
    assert.match(drawn('Desk', '6510\u00a03000\u201112'), /href="tel:6510300012"/, 'the space and the dash of a document');
    for (const text of ['6510 3000 (office hours)', 'ext. 12', '6510 3000 / 6510 3001', '6510 3000 9123 4567', '+', '- 1', '65+10', '12']) assert.doesNotMatch(drawn('Desk', text), /<a/, text);
});

test('the settings page sends the two texts as they are typed, and an old page without the fields sends none', () => {
    const sent = () => { const all = page.run('readIncidentSettings()'); return ['itName', 'itReach'].map((key) => (key in all ? all[key] : 'not sent')); };
    assert.deepEqual(sent(), ['not sent', 'not sent']);
    Object.assign(page.parts, { 'incidents-it-name': { value: ' Desk ' }, 'incidents-it-reach': { value: '' } });
    assert.deepEqual(sent(), ['Desk', '']);
    const html = fs.readFileSync(path.join(ROOT, 'frontend/admin/admin.html'), 'utf8');
    for (const [key, id] of [['itName', 'incidents-it-name'], ['itReach', 'incidents-it-reach']]) assert.match(html, new RegExp(`<input type="text" class="ui-input" id="${id}" maxlength="${settings.TEXTS[key]}"`));
});

// The drawer of the real page on stand in fields, with the real routes behind it
test('the drawer shows who is named, a save of another setting keeps it, and nothing that is typed gets lost', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'frontend/admin/admin.html'), 'utf8').split('id="incidents-drawer"')[1].split('</dialog>')[0], on = {}, els = page.parts;
    let during = null;
    const field = (id, tag) => ({ ...els['mt-f-tag'], id, type: (/type="(\w+)"/.exec(tag) || [])[1], value: '', dataset: {}, options: [], add() {}, appendChild() {}, removeAttribute() {}, toggleAttribute() {}, scrollIntoView() {}, showModal() { this.open = true; }, close() { this.open = false; }, closest: () => null, addEventListener: (type, run) => (on[type] = on[type] || []).push(run) });
    for (const [tag, id] of html.matchAll(/<[a-z]+\b[^>]*?\bid="([^"]+)"[^>]*>/g)) els[id] = field(id, tag);
    els['incidents-drawer'] = field('incidents-drawer', '');
    page.set({ Option: class {}, uiFileProblem() {}, uiFileIsBack: async () => null, uiConfirm: async () => true, matchMedia: () => ({ matches: true }), ask: async (url, options = {}) => {
        if (during) during();
        const at = url.replace('/api/admin/aiops', '').split('?')[0], method = (options.method || 'GET').toLowerCase();
        const answer = /^\/settings/.test(at) ? await send(require('../../backend/features/aiops/routes'), method, at, options.body && JSON.parse(options.body)) : {};
        if (answer.status >= 400) throw new Error(answer.error);
        return answer;
    }, byType: (query) => (query === '#incidents-drawer input[type="text"]' ? Object.values(els).filter((el) => el.type === 'text') : []) });
    const kit = fs.readFileSync(path.join(ROOT, 'frontend/admin/js/uiKit.js'), 'utf8');
    page.run(kit.slice(kit.indexOf('function uiOnlyChanged('), kit.indexOf('async function uiKeepWhich(')));
    page.run('waiting = incidentsFetch; incidentsFetch = ask; window.matchMedia = matchMedia; document.querySelectorAll = byType');
    const fire = (type, target) => (on[type] || []).forEach((run) => run({ target, preventDefault() {} })), name = els['incidents-it-name'], reach = els['incidents-it-reach'], save = els['incidents-settings-save'];
    const kept = () => { const now = JSON.parse(fs.readFileSync(file, 'utf8')); return [now.itName, now.itReach, now.quietHours]; };
    put({ ...settings.DEFAULTS, itName: DESK.name, itReach: DESK.reach });
    await page.run('openIncidentSettings()');
    assert.deepEqual([name.value, reach.value, save.disabled], [DESK.name, DESK.reach, true]);
    els['incidents-quiet'].checked = !els['incidents-quiet'].checked;
    fire('change', els['incidents-quiet']);
    await page.run('saveIncidentSettings()');
    assert.deepEqual(kept(), [DESK.name, DESK.reach, !settings.DEFAULTS.quietHours]);
    name.value = 'Night desk';
    fire('input', name);
    assert.equal(save.disabled, false, 'Save works while a text is typed');
    const locked = [];
    during = () => locked.push(name.readOnly === true && reach.readOnly === true);
    await page.run('saveIncidentSettings()');
    during = null;
    assert.deepEqual([locked.length > 1 && locked.every(Boolean), name.readOnly, reach.readOnly, kept()[0]], [true, false, false, 'Night desk'], 'no typing while a save runs');
    // two admins at the same time: the name and the number are one setting, and what is typed stays in the window
    const other = (change) => put({ ...JSON.parse(fs.readFileSync(file, 'utf8')), ...change }), said = els['incidents-settings-help'];
    for (const [mine, theirs] of [[name, { itReach: '6510 9999' }], [reach, { itName: 'Day desk' }], [name, { itName: 'Day desk 2' }]]) {
        await page.run('openIncidentSettings()');
        mine.value = '6510 1234';
        fire('input', mine);
        other(theirs);
        const before = kept();
        await page.run('saveIncidentSettings()');
        assert.deepEqual([kept(), mine.value, save.disabled], [before, '6510 1234', false], Object.keys(theirs).join());
        assert.match(said.textContent, /^This was changed somewhere else after the page was opened, so your change was not saved\./);
    }
    await page.run('openIncidentSettings()');
    other({ itName: 'Late desk', itReach: '6510 7777' });
    els['incidents-quiet'].checked = !els['incidents-quiet'].checked;
    fire('change', els['incidents-quiet']);
    await page.run('saveIncidentSettings()');
    assert.deepEqual(kept(), ['Late desk', '6510 7777', els['incidents-quiet'].checked], 'another setting leaves what somebody else named');
    await page.run('openIncidentSettings()');
    for (const [first, second] of [['Desk 1', '1111'], ['Desk 2', '1111'], ['Desk 2', '']]) {
        [name.value, reach.value] = [first, second];
        fire('input', name);
        await page.run('saveIncidentSettings()');
        assert.deepEqual(kept().slice(0, 2), [first, second], 'save after save in one window');
    }
    // a text selected with the mouse and let go beside the drawer ends in a click on the dimmed page
    const drawer = els['incidents-drawer'], open = (from) => { page.run('closed = 0; closeIncidentSettings = () => { closed += 1; }'); fire('pointerdown', from); fire('click', drawer); return page.run('closed') === 0; };
    assert.deepEqual([open(name), open(drawer)], [true, false]);
    page.run('incidentsFetch = waiting; document.querySelectorAll = () => []');
});

test('the line does not wait for the list of incidents, and a panel that is drawn again keeps the keyboard on the number', async () => {
    page.set({ ask: async (url) => { if (/status$/.test(url)) return { status: { itSupport: DESK } }; throw new Error('no list'); } });
    page.run('waiting = incidentsFetch; incidentsFetch = ask; draws = 0; drawAll = renderIncidents; renderIncidents = () => { draws += 1; }');
    named(null);
    page.parts['maintenance-page'] = { classList: { contains: () => true } };
    page.run('draws = 0');
    await page.run('loadIncidents(true)');
    assert.deepEqual([page.run('draws'), count(page.run("withItSupport('<p>Ask IT.</p>')"))], [2, 1], 'once for the contact and once for the list');
    await page.run('loadIncidents(true)');
    assert.equal(page.run('draws'), 3, 'the same contact draws nothing again');
    delete page.parts['maintenance-page'];
    page.run('incidentsFetch = waiting; renderIncidents = drawAll');
});

// Every sentence of the code that names IT either tells to ask them, or is listed here with what it is
const NOT_ASKED = [/department: .*'IT'/, /and IT knows the times of the backups/, /somebody from IT is working on this PC, ask them first/, /Leave the start to IT: another/, /If IT has told you since/, /^\s*'For IT support: tell them/, /inc-drawer-title">IT support</, /const CALL_IT|\$\{CALL_IT\}/];
test('a new sentence that names IT is found by the page, or it is known why not', () => {
    const lines = [], walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach((entry) => {
        const at = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (!['node_modules', 'data'].includes(entry.name)) walk(at); } else if (/\.(js|html)$/.test(entry.name)) lines.push(...fs.readFileSync(at, 'utf8').split(/\r?\n/));
    });
    ['backend', 'frontend/admin'].forEach((dir) => walk(path.join(ROOT, dir)));
    const naming = lines.filter((line) => !/^\s*(\/\/|<!--)/.test(line) && /\bIT\b(?! ?(admin|staff|roles))/i.test(line.replace(/\s\/\/ .*$/, '')) && /\bIT\b(?! ?([Aa]dmin|[Ss]taff|roles))/.test(line.replace(/\s\/\/ .*$/, '')));
    const asks = page.run('IT_ASKED');
    // what is left of a line without the sentences that are found names IT no more
    const unknown = naming.filter((line) => /\bIT\b(?! ?([Aa]dmin|[Ss]taff|roles))/.test(line.replace(asks, (found) => (found[0] === '<' ? found : '')).replace(/\s\/\/ .*$/, '')) && !NOT_ASKED.some((known) => known.test(line)) && !/IT_ASKED|IT support:/.test(line));
    assert.ok(naming.length > 30, `${naming.length} lines name IT`);
    assert.deepEqual(unknown.map((line) => line.trim().slice(0, 200)), []);
});

const row = (over) => ({ id: 7, detector: 'disk', kind: 'full', subject: null, severity: 'warn', status: 'open', title: 'T', opened_at: '2026-12-26T01:30:00Z', last_seen_at: '2026-12-26T01:59:00Z', look: 'found', evidence: {}, ...over });
function panelOf(over, contact = DESK, more = {}) {
    const incident = row(over);
    named(contact);
    page.show(incident, { incident, events: [], fix: null, help: playbooks.helpFor(incident, null, {}), ...more });
    page.run("mi.faultId = id; miFaultView(document.getElementById('mt-fault'))"); // show() ends on another part of the page for some kinds
    return page.parts['mt-f-body'].innerHTML;
}

test('the panel of each kind of incident has the line when its steps tell to ask IT, never in a fold, and none without a contact', () => {
    const kinds = [{ detector: 'spike', kind: 'high', subject: 'cpu' }, { detector: 'drift', kind: 'up', subject: 'memory' }, { detector: 'drift', kind: 'up', subject: 'disk' }, {}, { detector: 'services', kind: 'down', subject: 'database' }, { detector: 'services', kind: 'slow', subject: 'database' },
        { detector: 'services', kind: 'down', subject: 'kiosk' }, { detector: 'services', kind: 'down', subject: 'email', evidence: { summary: 'Cannot reach it' } }, { detector: 'services', kind: 'down', subject: 'email', evidence: { summary: 'Cannot log in' } }, { detector: 'logs', kind: 'burst' },
        ...['start', 'db', 'questions', 'save', 'wall', 'x'].map((subject) => ({ detector: 'path', kind: 'fault', subject })), { detector: 'tablets', kind: 'offline', subject: 'dev-1' }, { detector: 'tablets', kind: 'all-offline' }];
    const seen = kinds.map((over) => {
        const html = panelOf(over), steps = html.slice(html.indexOf('<div class="mt-todo">'), html.indexOf('<div class="mt-known">')), open = steps.replace(/<details.*?<\/details>/gs, '');
        const asks = /\b(ask|call|tell|check with) IT\b/i.test(words(over.detector === 'tablets' ? steps : open)) && /\bIT\b/.test(words(steps));
        assert.equal(count(open), asks ? 1 : 0, JSON.stringify(over));
        assert.equal(count(html), asks ? 1 : 0, JSON.stringify(over));
        assert.equal(panelOf(over, null), html.replace(/<p><span class="mt-it">.*?<\/span><\/p>|<span class="mt-it">.*?<\/span>/g, ''));
        return asks;
    });
    assert.deepEqual([seen.filter(Boolean).length, seen.length], [15, 18]);
});

test('no line for the steps of a closed incident or the words of the AI, every admin sees it, and a test says not to call', () => {
    const path0 = { detector: 'path', kind: 'fault', subject: 'start' };
    assert.equal(count(panelOf({ ...path0, status: 'resolved', resolved_at: '2026-12-26T01:59:30Z', resolved_by: 'auto' })), 0);
    const advice = { source: 'llm', summary: 'Please ask IT about it.', causes: [], at: '2026-12-26T01:59:00Z' };
    assert.equal(count(panelOf({ advice })), 0);
    assert.match(panelOf({ advice }), /Please ask IT about it/);
    assert.match(words(panelOf({ ...path0, test: true })), /3000\. This is a test incident, so do not call\./);
    assert.doesNotMatch(panelOf(path0), /do not call/);
    page.run("sessionStorage.getItem = () => 'IT_staff'");
    for (const over of [path0, { detector: 'tablets', kind: 'offline', subject: 'dev-1' }]) assert.equal(count(panelOf(over).replace(/<details.*?<\/details>/gs, '')), 1, 'not only a System Admin');
    page.run("sessionStorage.getItem = () => 'system_admin'; maintenanceGuide = { parts: () => ({ next: '<p>Ask IT: was a backup planned?</p>', found: '', all: '', note: '' }), file: () => '' }");
    assert.match(words(panelOf({ detector: 'services', kind: 'slow', subject: 'database' })), /backup planned\?IT support: RP/, 'the step by step help too');
    page.run('maintenanceGuide = undefined');
    // the card of a silent tablet has it under its folds, in the panel and in the incident file
    const card = panelOf({ detector: 'tablets', kind: 'offline', subject: 'dev-1', evidence: { test: true } });
    for (const html of [card, page.parts['mt-file'].innerHTML]) assert.match(html, /<\/details><p><span class="mt-it">.*?This is a test incident, so do not call\.<\/span><\/p><p>It works again/);
});

test('the panel of a dead database, the MySQL card and the disk forecast carry the line of their own answer', () => {
    const read = (name) => fs.readFileSync(path.join(ROOT, 'frontend/admin/js', name), 'utf8'), cut = (name, start) => new RegExp(`${start}[\\s\\S]*?\\n\\}`).exec(read(name))[0];
    const link = { dataset: { act: 'call-it' }, focus: (how) => focused.push(how.preventScroll) }, focused = [];
    const box = { setAttribute() {}, contains: (el) => el === link, querySelector: () => link }, blank = () => '', other = { name: 'Old', reach: '' };
    const ctx = vm.createContext({ document: { getElementById: () => box }, escapeHtml: String, escapeHtmlSafe: String, uiIcon: blank, uiPill: blank, healthNote: blank, healthHistoryStrip: blank, HEALTH_STATUS_TONE: {}, HEALTH_ICON_NAME: {}, HEALTH_STATUS_LABEL: {},
        healthDetailLines: () => ['Service stopped.', 'Ask IT how it is started.'], maintenanceLocal: { view: () => null, unread: () => null, html: () => '<p>Ask IT to look at it.</p>' }, mt: { local: { itSupport: DESK }, localAt: 0 }, mtNow: () => 0, mtLocalSigns: blank,
        healthLast: { itSupport: DESK }, other, renderIncidents: blank, sessionStorage: { getItem: () => 'system_admin' }, mtClamp: (v) => v, INCIDENTS_LIST_LIMIT: 500 });
    vm.runInContext(`${/const IT_ASKED[\s\S]*?\nfunction withItSupport[\s\S]*?\n\}/.exec(read('incidents.js'))[0]}\n${cut('maintenance.js', 'function mtLocalPaint')}\n${/const healthWarnings = .*/.exec(read('health.js'))[0]}\n${cut('health.js', 'function renderHealthCard')}\n${read('maintenanceTimeline.js')}\nitContact = other;`, ctx);
    vm.runInContext('mtLocalPaint()', ctx);
    assert.equal(words(box.innerHTML), `Ask IT to look at it.${LINE}`);
    ctx.document.activeElement = link;
    vm.runInContext("mt.localHtml = 'older'; mtLocalPaint()", ctx);
    assert.deepEqual(focused, [true], 'the number keeps the keyboard');
    ctx.document.activeElement = null;
    vm.runInContext('mt.local = null; mtLocalPaint()', ctx);
    assert.equal(box.innerHTML, '<p>Ask IT to look at it.</p>');
    assert.match(words(vm.runInContext("renderHealthCard({ key: 'mysql', label: 'MySQL', status: 'fail' })", ctx)), new RegExp(`stopped\\.Ask IT how it is started\\.${LINE.replace('+', '\\+')}`));
    const disk = (state) => { Object.assign(ctx, { state, given: diskAnswer({ state: 'filling', days: 10, daysLow: 8, daysHigh: 13, fullAt: '2026-12-26T04:00:00Z', earliestAt: '2026-12-24T04:00:00Z', latestAt: '2026-12-29T04:00:00Z', spanDays: 8, totalGb: 240, freeGb: 40, usedGb: 200, gbPerDay: 4, aheadDays: 14 }) }); return words(vm.runInContext('mtlRoomState.data = { state }; mtlDisk(given)', ctx)); };
    assert.match(disk('none'), /Ask IT to free space on the server PC\.IT support: Old/);
    assert.doesNotMatch(disk('off'), /IT support/);
});

test('the emails about a fault name who to call, and the ones about its end do not', async () => {
    for (const [conf, line] of [[{ itName: DESK.name, itReach: DESK.reach }, LINE], [{ itReach: '6510 3000' }, 'IT support: 6510 3000'], [{}, '']]) {
        const w = { t: NOW, sent: [] }, store = incidents.memoryStore(), iso = () => new Date(w.t).toISOString(), at = (name) => path.join(DIR, `${line.length}-${name}`);
        fs.writeFileSync(at('to.json'), JSON.stringify({ emails: ['a@example.com'] }));
        const mail = createFaultMail({
            store, settings: () => ({ ...settings.DEFAULTS, faultEmails: true, ...conf }), now: () => new Date(w.t), stateFile: () => at('mail.json'), recipientsFile: () => at('to.json'),
            recipients: async () => ['a@example.com'], ready: async () => true, send: async (one) => { w.sent.push(one); return { success: true }; }, health: () => ({ latest: () => ({ status: w.check, at: iso() }), maxAgeMs: () => 660000 }), pathRuns: () => ({ runs: [] })
        });
        await mail.sweep();
        const id = await store.insert({ fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open', title: 'Kiosk server down', opened_at: iso(), last_seen_at: iso() });
        await store.addEvent(id, 'opened', {}, iso());
        await mail.sweep();
        w.t += 31 * 60000;
        await mail.sweep();
        await mail.outageDown({ since: w.t - 60000, lastFailedAt: w.t });
        w.check = 'ok';
        await store.update(id, { status: 'resolved', resolved_at: iso(), resolved_by: 'auto' });
        await store.addEvent(id, 'resolved', { auto: true }, iso());
        w.t += 40 * 60000;
        await mail.sweep();
        await mail.outageBack({ since: w.t - 60 * 60000, lastFailedAt: w.t - 21 * 60000, until: w.t - 20 * 60000 });
        w.t += 11 * 60000;
        await mail.sweep();
        const lines = (text) => text.split(/\n|<[^>]+>/).filter((part) => /IT support/.test(part)).join();
        assert.deepEqual(w.sent.map((one) => [one.subject.split(/:| \(/)[0], lines(one.text), lines(one.html)]), [['Fault', line, line], ['Still open', line, line], ['Fault', line, line], ['Closed', '', ''], ['Database answering again', '', '']]);
    }
});
// <Jun Kai end>
