// Owner: Role 3, Jun Kai.
// The status lines of the Maintenance page and of System Health say only what a check has shown: a step without an
// answer, no tablet online or a check without a result never reads as "all working". Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8').split('\r\n').join('\n');
globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const mv = vm.runInThisContext(`${read('maintenanceVerdict.js')}\nmaintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });

const MIN = 60000;
const NOW = Date.parse('2026-12-05T06:00:00Z'); // 2 pm in Singapore
const iso = (ms) => new Date(ms).toISOString();
const LAST = new Date(NOW - MIN).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });
const run = (change = {}) => ({ at: iso(NOW - 2 * MIN), trigger: 'timer', state: 'ok', steps: ['start', 'db', 'questions', 'save', 'mail'].map((key) => Object.assign(
    { key, label: key, state: 'ok', ms: 5, summary: '', detail: key === 'start' ? { open: true, opensAt: null } : null }, change[key])) });
const status = (change, more) => Object.assign({ state: 'ok', note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: iso(NOW + 3 * MIN), lastRun: run(change) }, more);
const ready = (more) => Object.assign({ level: 'passed', runAt: iso(NOW - 2 * MIN), open: true, opensAt: null, noAnswer: [], tablets: { state: 'none-today', online: 0, lastAt: null } }, more);

test('a passed path check without a tablet, and one whose email step gave no answer, claim no more than that', () => {
    const none = mv.verdict(status({}, { readiness: ready() }), { now: NOW });
    assert.deepEqual([none.text, none.dot], ['The sign off checks passed.', 'Checks passed']);
    const mail = mv.verdict(status({ mail: { state: 'unknown', summary: 'Mail is not set up' } }, { readiness: ready({ noAnswer: [{ step: 'mail', why: 'not-set-up' }] }) }), { now: NOW });
    assert.equal(mail.text, 'The sign off checks passed.');
    assert.match(mail.sub, /^No tablet has reported today\. Mail is not set up\. /);
});

// the incident part of the page, with stand-ins for what it reads and draws
function incidentsPart() {
    const page = vm.createContext({ Date: class extends Date { static now() { return NOW; } }, document: { getElementById: () => null }, maintenanceDependencies: globalThis.maintenanceDependencies, escapeHtml: String, incidentText: String, mt: {}, incidentsList: [], incidentsError: null, incidentsLoadedAt: 1 });
    for (const name of ['maintenanceVerdict.js', 'maintenanceIncidents.js']) vm.runInContext(read(name), page, { filename: name });
    vm.runInContext(`miAutoShow = miPolicyLoad = () => {}; miOpen = () => []; miAt = () => 'at 1:55 pm'; miRecentFalse = () => null; miEnding = () => ['', 'Closed at 1:55 pm'];`, page);
    return page;
}

test('after a fault the page says that the sign off checks pass again, not that everything works', () => {
    const page = incidentsPart();
    const said = (code) => { vm.runInContext(code, page); return vm.runInContext(`mtBandExtra({ s: 'ok', base: 'ok', text: 'x', sub: 'y' }).text`, page); };
    assert.equal(said('miRecentEnd = () => ({});'), 'The sign off checks pass again.');
    const ended = (reason) => said(`miRecentEnd = () => ({ detector: 'services', kind: 'down', subject: 'kiosk', closing: { reason: '${reason}' } });`);
    assert.equal(ended('quiet'), 'The kiosk server answers again.', 'the sign off checks passed all the time');
    // a person who closes it, or a detector that is switched off, does not show that the server works
    for (const reason of ['person', 'false-alarm', 'detector-off', 'test']) assert.equal(ended(reason), 'x', reason);
    assert.equal(said(`miRecentEnd = () => null; mi.policy.undone = { at: '2026-12-05T05:55:00Z', who: 'systemadmin' };`), 'The sign off checks pass again.');
});

test('while no tablet reports, the button of the band opens the Tablets list, or the incident of the tablets', () => {
    const page = incidentsPart(), went = [];
    const band = (v) => { page.v = v; return vm.runInContext('mtBandExtra(v)', page); };
    page.incidentsDetail = new Map();
    const act = (v) => { band(v); return vm.runInContext('mtBandAct(v, mtBandExtra(v))', page); };
    const quiet = { s: 'warn', base: 'warn', level: 'quiet', text: 'No tablet is reporting.', sub: 'y', link: 'tablets' };
    assert.equal(band(quiet).sub, 'y');
    assert.deepEqual([act(quiet).act, act(quiet).label], ['tablets', 'View tablets']);
    assert.equal(act({ ...quiet, link: undefined }), null);
    assert.equal(band(quiet).pill, '');
    vm.runInContext('miOpen = () => [{ id: 3 }];', page);
    assert.equal(band(quiet).pill, 'Fault open');
    assert.deepEqual([act(quiet).act, act(quiet).inc], ['tablets', ''], 'the sentence is about the tablets, and the pill tells of the other fault');
    vm.runInContext('miOpen = () => [{ id: 3 }, { id: 4, detector: "tablets" }, { id: 5, detector: "tablets", test: true }];', page);
    assert.deepEqual([act(quiet).act, act(quiet).inc], ['show-fault', '4']);
    vm.runInContext('miOpen = () => [{ id: 4, detector: "tablets", look: "old" }, { id: 5, detector: "tablets", test: true }];', page);
    assert.equal(act(quiet).act, 'tablets', 'neither a fault that nobody looked for lately nor a test');
    page.showHealthTablets = () => went.push('tablets');
    page.press = { target: { closest: () => ({ dataset: { act: 'tablets' } }) } };
    vm.runInContext('miAct(press)', page);
    assert.deepEqual(went, ['tablets']);
    // System Health scrolls to the list at once, or after its first answer when it has none yet
    const health = vm.createContext({ showPage: () => went.push('open'), document: { getElementById: () => ({ scrollIntoView: () => went.push('scroll') }) }, healthLast: null });
    vm.runInContext(/let healthToTablets[\s\S]*?\n\}/.exec(read('health.js'))[0] + '\nshowHealthTablets();', health);
    assert.deepEqual(went.splice(0), ['tablets', 'open']);
    vm.runInContext('healthLast = {}; if (healthToTablets) showHealthTablets(); if (healthToTablets) showHealthTablets();', health);
    assert.deepEqual(went.splice(0), ['scroll']);
    vm.runInContext('showHealthTablets()', health);
    assert.deepEqual(went, ['open', 'scroll']);
    assert.match(/function renderHealth\([\s\S]*?\n\}/.exec(read('health.js'))[0], /if \(healthToTablets\) showHealthTablets\(\);/);
});

test('while sign offs are not saved, the button of the band leads to them, and never to an incident the sentence does not name', () => {
    const page = incidentsPart(), went = [];
    page.incidentsDetail = new Map();
    const act = (v) => { page.v = v; const got = vm.runInContext('mtBandAct(v, mtBandExtra(v))', page); return got && [got.act, got.inc, got.step]; };
    const failing = { s: 'warn', base: 'warn', level: 'not-saving', mayNot: true, warns: true, text: 'x', sub: 'y', link: 'signoffs' };
    const closed = { s: 'meant', base: 'meant', text: 'Closed.', sub: 'y', link: 'signoffs' };
    assert.deepEqual(act(failing), ['signoffs', '', '']);
    assert.deepEqual(act(closed), ['signoffs', '', '']);
    assert.deepEqual(act({ ...failing, step: 'save' }), ['show-step', '', 'save'], 'the step that needs a look can be the reason');
    vm.runInContext('miOpen = () => [{ id: 3 }];', page);
    assert.deepEqual(act(failing), ['signoffs', '', '']);
    assert.equal(vm.runInContext('mtBandExtra(v).pill', page), 'Fault open', 'the pill tells of the other fault');
    assert.deepEqual(act(closed).slice(0, 2), ['show-fault', '3'], 'a closed kiosk leads to the open fault first, as before');
    // one or two are no warning, so an open fault is the first thing that needs somebody
    assert.deepEqual(act({ s: 'ok', base: 'ok', grey: true, level: 'passed', text: 'x', sub: 'y', link: 'signoffs' }).slice(0, 2), ['show-fault', '3']);
    // the press brings the list to the screen, and the keyboard with it
    page.document.getElementById = (id) => ({ scrollIntoView: () => went.push('scroll ' + id), focus: (how) => went.push('focus ' + how.preventScroll) });
    page.press = { target: { closest: () => ({ dataset: { act: 'signoffs' } }) } };
    vm.runInContext('miAct(press)', page);
    assert.deepEqual(went, ['scroll mt-sign-title', 'focus true']);
});

test('the card of a closed kiosk says that the checks passed only when each of them did', () => {
    const page = incidentsPart();
    const card = (overview) => {
        page.mt = { overview, failed: false };
        page.fault = { dataset: {}, classList: { remove() {} } };
        vm.runInContext(`uiIcon = () => ''; sessionStorage = { getItem: () => 'staff' }; html = ''; miPanelParts = () => ({}); miText = () => {}; miSet = (el, text) => { html += text; };
            mi.policy.change = { id: 1, who: 'a', summary: 'b', at: '2026-12-05T05:55:00Z' }; miPolicyView(fault);`, page);
        return page.html.includes('The latest sign off checks passed.');
    };
    assert.equal(card(status({}, { readiness: ready() })), true);
    assert.equal(card(status({}, { readiness: ready({ noAnswer: [{ step: 'mail', why: 'too-old' }] }) })), true);
    assert.equal(card(status({}, { readiness: ready({ noAnswer: [{ step: 'save', why: 'skipped' }] }) })), false);
    for (const overview of [null, status(), status({}, { state: 'down', readiness: ready() })]) assert.equal(card(overview), false);
    // beside real sign offs that were not saved, or are not known, it says so in the same row, and that row is not green
    const row = (saves) => { card(status({}, { readiness: ready({ saves }) })); return /<li class="is-(\w+)">[^<]*<span>(The latest sign off checks passed[^<]*)/.exec(page.html).slice(1); };
    assert.deepEqual(row({ state: 'saved' }), ['ok', 'The latest sign off checks passed.']);
    assert.deepEqual(row({ state: 'unsaved', n: 3, last: iso(NOW - MIN) }), ['off', `The latest sign off checks passed. The newest 3 sign offs were not saved, the last one at ${LAST}.`]);
    assert.deepEqual(row({ state: 'off' }), ['off', 'The latest sign off checks passed. The server keeps no record of sign offs.']);
});

test('the card of another fault does not say that the checks passed beside real sign offs that were not saved', () => {
    const page = incidentsPart();
    const rows = (inc, saves, change = {}) => {
        page.mt = { overview: status(change, { readiness: ready({ level: 'not-saving', saves }) }), failed: false };
        page.inc = { id: 1, status: 'open', title: 'x', evidence: {}, ...inc };
        return [...vm.runInContext('miOver = () => null; miEffectRows(inc)', page)].slice(1).map((row) => row.join(': '));
    };
    const [disk, kiosk] = [{ detector: 'disk', kind: 'filling' }, { detector: 'services', kind: 'down', subject: 'kiosk' }];
    const last = iso(NOW - MIN), PASSED = 'The latest sign off checks passed.', WALL = ' The tablets use the main server, not the kiosk server.';
    assert.deepEqual(rows(disk, { state: 'saved' }), ['ok: ' + PASSED]);
    assert.deepEqual(rows(disk, { state: 'unsaved', n: 3, warns: true, last }), [`bad: The newest 3 sign offs were not saved, the last one at ${LAST}.`]);
    assert.deepEqual(rows(disk, { state: 'unsaved', n: 1, last }), ['off: ' + PASSED + ` The newest sign off at ${LAST} was not saved.`]);
    assert.deepEqual(rows(disk, { state: 'unread', why: 'read' }), ['off: ' + PASSED + ' The newest sign offs could not be read.']);
    assert.deepEqual(rows(kiosk, { state: 'none' }), ['ok: ' + PASSED + WALL]);
    assert.deepEqual(rows(kiosk, { state: 'unsaved', n: 4, unknown: 1, warns: true, last }), [`bad: The newest 4 sign offs have no save on record, the last one at ${LAST}.${WALL}`]);
    // the card of a step: what the check saved says nothing about the sign offs of visitors
    const photo = { detector: 'path', kind: 'fault', subject: 'save' }, start = { ...photo, subject: 'start' };
    const path = (inc, change, saves) => rows(inc, saves, change);
    assert.deepEqual(path(photo, { save: { state: 'warn' } }, { state: 'saved' }), ['ok: Still working: the start screen, the database, the questions and the mail login.']);
    assert.deepEqual(path(photo, { save: { state: 'warn' } }, { state: 'unsaved', n: 4, warns: true, last }), ['ok: Still working: the start screen, the database, the questions and the mail login.', `bad: The newest 4 sign offs were not saved, the last one at ${LAST}.`]);
    assert.deepEqual(path(start, { start: { state: 'warn' } }, { state: 'saved' }), ['ok: Still working: the database, the questions, saving a sign off and the mail login.']);
    assert.deepEqual(path(start, { start: { state: 'warn' } }, { state: 'off' }), ['ok: Still working: the database, the questions and the mail login.', 'off: The server keeps no record of sign offs.']);
    const down = { start: { state: 'down' }, questions: { state: 'skipped' }, save: { state: 'skipped' } };
    assert.deepEqual(path(start, down, { state: 'unread' }), ['off: The questions and saving a sign off cannot be checked while this step fails.']);
    assert.deepEqual(path(start, down, { state: 'unsaved', n: 1, last }).slice(1), [`off: The newest sign off at ${LAST} was not saved.`]);
});

// the status line of System Health for these check states; keys: the cards this admin shows
function health(states, { keys = Object.keys(states), files = [], readAt = NOW, now = NOW, warnings = {} } = {}) {
    const page = vm.createContext({ Date: class extends Date { static now() { return now; } }, healthError: null, document: { getElementById: () => null }, healthCardKeys: () => keys,
        healthLast: { checkedAt: iso(readAt), readAt, settingsFiles: files, checks: Object.entries(states).map(([key, state]) => ({ key, label: `The ${key}`, status: state, detail: { warnings: warnings[key] } })) },
        setHealthStatus: (...args) => { page.said = args; } });
    vm.runInContext(`${/const healthWarnings = .*/.exec(read('health.js'))[0]}\n${/function renderHealthSummary[\s\S]*?\n\}/.exec(read('health.js'))[0]}\nrenderHealthSummary();`, page);
    return page.said.slice(0, 3);
}

test('System Health says "All checks healthy" only when every shown check that is on was healthy', () => {
    assert.deepEqual(health({ disk: 'ok', server: 'ok' }), ['ok', 'All checks healthy', 'All 2 checks on this page are healthy.']);
    assert.deepEqual(health({ disk: 'ok', tablets: 'unknown' }).slice(0, 2), ['muted', 'No faults found, 1 check gave no result']);
    assert.deepEqual(health({ tablets: 'unknown' }).slice(0, 2), ['muted', 'No check has a result yet']);
    assert.deepEqual(health({ ollama: 'off' }).slice(0, 2), ['muted', 'Every check here is switched off']);
    assert.deepEqual(health({ disk: 'ok', server: 'ok', ollama: 'off' }), ['ok', 'All checks healthy', '2 healthy, 1 switched off.']);
    assert.equal(health({ disk: 'ok', tablets: 'unknown', email: 'unknown' })[1], 'No faults found, 2 checks gave no result');
    assert.equal(health({ ollama: 'off', tablets: 'unknown' })[1], 'No check has a result yet');
    assert.equal(health({}, { keys: ['disk', 'server'] })[1], 'No check has a result yet', 'an empty answer');
    // a hidden card does not count, and a card that was switched on just now has no result yet
    assert.equal(health({ disk: 'ok', tablets: 'unknown' }, { keys: ['disk'] })[1], 'All checks healthy');
    assert.equal(health({ disk: 'ok' }, { keys: ['disk', 'server'] })[1], 'No faults found, 1 check gave no result');
    // a fault or a warning comes first, as before
    assert.deepEqual(health({ disk: 'down', tablets: 'unknown', server: 'ok' }), ['down', '1 check is down', '1 healthy, 1 down, 1 unknown. The ones to look at are listed first.']);
    assert.deepEqual(health({ disk: 'warn', ollama: 'off' }).slice(0, 2), ['warn', '1 check needs a look']);
    assert.equal(health({ tablets: 'unknown' }, { files: [{ text: 'A file is damaged.' }] })[1], '1 settings file needs a look');
});

test('the warnings of a healthy check stand on their own and the top of System Health names them', () => {
    const two = { warnings: { database: ['The first <warning>.', 'The second.'] } };
    // somebody has to read them, so the line is amber and not green
    assert.deepEqual(health({ database: 'ok', disk: 'ok' }, two), ['warn', 'All checks answer, 2 warnings to read', 'All 2 checks on this page are healthy. 2 warnings on the The database card.']);
    assert.equal(health({ database: 'ok', disk: 'ok' }, { ...two, keys: ['disk'] })[2], 'All 1 checks on this page are healthy. 2 warnings on the The database card, which is hidden under Customise.');
    assert.equal(health({ database: 'ok' }, { warnings: { database: ['One.'] } })[2], 'All 1 checks on this page are healthy. 1 warning on the The database card.');
    assert.deepEqual(health({ database: 'ok' }, { warnings: { database: ['One.'] } }).slice(0, 2), ['warn', 'All checks answer, 1 warning to read']);
    assert.deepEqual(health({ database: 'ok', disk: 'unknown' }, { warnings: { database: ['One.'] } }).slice(0, 2), ['warn', 'No faults found, 1 warning to read'], 'a check with no result did not answer');
    assert.deepEqual(health({ database: 'ok', disk: 'warn' }, two).slice(0, 2), ['warn', '1 check needs a look']);
    assert.deepEqual(health({ database: 'ok' }, { warnings: { database: [] } }).slice(0, 2), ['ok', 'All checks healthy']);
    assert.equal(health({ database: 'ok' }, { warnings: { database: [] } })[2], 'All 1 checks on this page are healthy.');
    // the card: one note for each warning, above the small text and not in it
    const source = read('health.js'), page = vm.createContext({ HEALTH_STATUS_TONE: {}, HEALTH_ICON_NAME: {}, HEALTH_STATUS_LABEL: {}, uiIcon: () => '', uiPill: () => '', healthNote: () => '', healthHistoryStrip: () => '',
        escapeHtmlSafe: (text) => String(text).replace(/</g, '&lt;'), check: { key: 'database', label: 'MySQL database', status: 'ok', summary: 'Answered in 3 ms', detail: { database: 'x', host: 'y', warnings: two.warnings.database } } });
    vm.runInContext(`${/const healthWarnings = .*/.exec(source)[0]}\n${/function healthDetailLines[\s\S]*?\n\}/.exec(source)[0]}\n${/function renderHealthCard[\s\S]*?\n\}/.exec(source)[0]}\nhtml = renderHealthCard(check);`, page);
    const notes = page.html.match(/<p class="ui-note ui-note-warn health-card-warn">.*?<\/p>/g);
    assert.deepEqual([...notes], ['<p class="ui-note ui-note-warn health-card-warn">The first &lt;warning>.</p>', '<p class="ui-note ui-note-warn health-card-warn">The second.</p>']);
    assert.ok(page.html.indexOf('health-card-warn') < page.html.indexOf('health-card-detail'));
    assert.ok(!page.html.slice(page.html.indexOf('health-card-detail')).includes('The second.'));
    const lead = [true, false].map((systemAdmin) => { page.healthIsSystemAdmin = () => systemAdmin; return vm.runInContext("healthDetailLines({ key: 'email', detail: { code: 'not-set-up' } }).filter(Boolean)", page); });
    assert.deepEqual([lead[0][0].page, lead[1][0]], ['email-management', 'A System Admin can enter an account on the Mail Account page.'], 'no way to a page that the role cannot open');
});

test('System Health keeps the open incidents in sight while the detection is off, and counts the ones not found any more apart', () => {
    const parts = { 'incidents-summary-chips': {}, 'incidents-summary-rows': {} }, page = vm.createContext({ document: { getElementById: (id) => parts[id] || null, addEventListener() {} }, console, sessionStorage: { getItem: () => null }, localStorage: { getItem: () => null }, setInterval() {}, window: {} });
    vm.runInContext(read('incidents.js'), page, { filename: 'incidents.js' });
    vm.runInContext("escapeHtmlSafe = String; incidentText = String; incidentsPut = (el, html) => { el.html = html; }; incidentsWatchingText = () => 'Watching.'; incidentsNamedTablets = () => 0;", page);
    const said = (open, enabled = true) => {
        page.data = { open, status: { enabled } };
        vm.runInContext('renderHealthIncidentsSummary(data)', page);
        const text = (id) => parts[id].html.replace(/<[^>]*>/g, ' ').replace(/ +/g, ' ').trim();
        return [text('incidents-summary-chips'), text('incidents-summary-rows')];
    };
    const inc = (id, more) => ({ id, status: 'open', severity: 'critical', detector: 'services', title: 'Fault ' + id, opened_at: '2026-12-05T05:00:00Z', look: 'found', ...more });
    assert.match(said([], false)[1], /^Anomaly detection is off: nothing is compared and no incident is opened\.$/);
    assert.match(said([inc(1)], false)[1], /is opened\. These were open before that, and nothing checks them now: .*#1 Fault 1/);
    assert.equal(said([inc(1)], false)[0], '1 needs a look');
    assert.deepEqual(said([]), ['', 'No open incidents. Watching.']);
    const [chips, rows] = said([inc(1, { look: 'gone' }), inc(2, { severity: 'warn' }), inc(3, { look: 'old' })]);
    assert.equal(chips, '2 need a look 1 not found any more');
    // the line on the Hardware page follows the same rule
    const note = (open, enabled) => {
        page.data = { open, status: { enabled } };
        vm.runInContext("document.getElementById = (id) => (id === 'hardware-incidents-note' ? (box = { classList: { toggle() {}, add() {}, remove() {} }, setAttribute() {} }) : null); renderHardwareIncidentNote(data)", page);
        return vm.runInContext('box.html || box.innerHTML', page).replace(/<[^>]*>/g, ' ');
    };
    assert.match(note([], false), /Anomaly detection is off/);
    assert.match(note([inc(4, { detector: 'disk' })], false), /Fault 4/);
    assert.ok(rows.indexOf('Fault 1') > rows.indexOf('Fault 2') && /Fault 1.*not found any more/.test(rows), rows);
});

test('results of System Health older than three rounds are told as old, also when the clock was set back', () => {
    const time = new Date(NOW).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', second: '2-digit' }), said = (state, now) => health({ disk: state }, { now });
    assert.equal(said('ok', NOW + 90000)[0], 'ok');
    for (const now of [NOW + 90001, NOW - 90001]) assert.deepEqual(said('ok', now), ['muted', `Last checked at ${time}`, `These results are from ${time}, no newer ones came since. All 1 checks on this page are healthy.`]);
    const down = said('down', NOW + 90001);
    assert.deepEqual(down.slice(0, 2), ['down', '1 check is down']);
    assert.ok(down[2].startsWith(`These results are from ${time}`));
    // a warning of an old answer is old too, so the time stands at the top and not the warning
    assert.deepEqual(health({ disk: 'ok' }, { now: NOW + 90001, warnings: { disk: ['One.'] } }).slice(0, 2), ['muted', `Last checked at ${time}`]);
    // the answer is stamped when it comes, and the 30 second timer looks at its age even while a request hangs
    const page = read('health.js');
    assert.match(page, /healthLast = \{ \.\.\.health, readAt: Date\.now\(\) \};/);
    assert.match(/healthRefreshTimer = setInterval[\s\S]*?\}, 30000\)/.exec(page)[0], /renderHealthSummary\(\);/);
});

test('the Dashboard widgets say what was checked, not that all is well', async () => {
    const draw = async (type, answers) => {
        const page = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console, setTimeout, performance, escapeHtmlSafe: String, uiIcon: () => '', incidentAgoText: () => '',
            fetch: async (url) => ({ ok: true, status: 200, json: async () => ({ success: true, ...answers(url) }) }) });
        vm.runInContext(`${read('dashboardWidgets.js')}\nthis.widgets = dashboardWidgets;`, page);
        await page.widgets.load(page.widgets.needsOf({ type, size: 'S' }));
        return page.widgets.html({ type, size: 'S' }, { w: 200, h: 200 }, type).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
    };
    const checks = (blocks) => draw('health', (url) => (url.includes('layout') ? { options: [], hidden: [] } : { history: { from: 0, slotMs: 1800000, slots: 48, checks: blocks } }));
    const day = (end) => 'o'.repeat(48 - end.length) + end;
    assert.match(await checks({ disk: day('o'), server: day('o-') }), /2 of 2 checks passing(?!,)/);
    assert.match(await checks({ disk: day('o'), tablets: day('u'), email: day('----') }), /1 of 1 checks passing, 2 more gave no result/);
    assert.match(await checks({ disk: day('o'), tablets: day('w'), kiosk: day('d'), email: day('----') }), /1 of 3 checks passing, 2 need a look, 1 more gave no result/);
    assert.match(await checks({ disk: day('o'), tablets: day('w') }), /1 of 2 checks passing, 1 needs a look(?!,)/);
    assert.match(await checks({ disk: day('----') }), /No check gave a result lately\./);
    assert.match(await draw('incidents', () => ({ incidents: [] })), /0 open incidents/);
    assert.match(await draw('status', () => ({ kiosk_running: true, message: 'Database is working' })), /Both are working/);
});
// <Jun Kai end>
