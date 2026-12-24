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
const run = (change = {}) => ({ at: iso(NOW - 2 * MIN), trigger: 'timer', state: 'ok', steps: ['start', 'db', 'questions', 'save', 'mail'].map((key) => Object.assign(
    { key, label: key, state: 'ok', ms: 5, summary: '', detail: key === 'start' ? { open: true, opensAt: null } : null }, change[key])) });
const status = (change, more) => Object.assign({ state: 'ok', note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: iso(NOW + 3 * MIN), lastRun: run(change) }, more);
const ready = (more) => Object.assign({ level: 'passed', runAt: iso(NOW - 2 * MIN), open: true, opensAt: null, noAnswer: [], tablets: { state: 'none-today', online: 0, lastAt: null } }, more);

test('a passed path check without a tablet, and one whose email step gave no answer, claim no more than that', () => {
    const none = mv.verdict(status({}, { readiness: ready() }), { now: NOW });
    assert.deepEqual([none.text, none.dot], ['The sign off checks passed.', 'Checks passed']);
    const mail = mv.verdict(status({ mail: { state: 'unknown', summary: 'Mail is not set up' } }, { readiness: ready({ noAnswer: [{ step: 'mail', why: 'not-set-up' }] }) }), { now: NOW });
    assert.equal(mail.text, 'The sign off checks passed.');
    assert.match(mail.sub, /^No tablet has reported today\. Email is not set up\. /);
});

test('after a fault the page says that the sign off checks pass again, not that everything works', () => {
    const page = vm.createContext({ document: { getElementById: () => null }, maintenanceDependencies: globalThis.maintenanceDependencies, escapeHtml: String, incidentText: String, mt: {}, incidentsList: [], incidentsLoadedAt: 1 });
    vm.runInContext(read('maintenanceIncidents.js'), page, { filename: 'maintenanceIncidents.js' });
    vm.runInContext(`miAutoShow = miPolicyLoad = () => {}; miOpen = () => []; miAt = () => 'at 1:55 pm'; miRecentFalse = () => null; miEnding = () => ['', 'Closed at 1:55 pm']; miShowLink = (first, sub) => sub;`, page);
    const said = (code) => { vm.runInContext(code, page); return vm.runInContext(`mtBandExtra({ s: 'ok', base: 'ok', text: 'x', sub: 'y' }).text`, page); };
    assert.equal(said('miRecentEnd = () => ({});'), 'The sign off checks pass again.');
    assert.equal(said(`miRecentEnd = () => null; mi.policy.undone = { at: '2026-12-05T05:55:00Z', who: 'systemadmin' };`), 'The sign off checks pass again.');
});

// the status line of System Health for these check states; keys: the cards this admin shows
function health(states, { keys = Object.keys(states), files = [], readAt = NOW, now = NOW } = {}) {
    const page = vm.createContext({ Date: class extends Date { static now() { return now; } }, healthError: null, document: { getElementById: () => null }, healthCardKeys: () => keys,
        healthLast: { checkedAt: iso(readAt), readAt, settingsFiles: files, checks: Object.entries(states).map(([key, state]) => ({ key, status: state })) },
        setHealthStatus: (...args) => { page.said = args; } });
    vm.runInContext(`${/function renderHealthSummary[\s\S]*?\n\}/.exec(read('health.js'))[0]}\nrenderHealthSummary();`, page);
    return page.said.slice(0, 3);
}

test('System Health says "All checks healthy" only when every shown check that is on was healthy', () => {
    assert.deepEqual(health({ disk: 'ok', server: 'ok' }), ['ok', 'All checks healthy', 'All 2 checks on this page are healthy.']);
    assert.deepEqual(health({ disk: 'ok', tablets: 'unknown' }).slice(0, 2), ['muted', 'No faults found, 1 check gave no result']);
    assert.deepEqual(health({ tablets: 'unknown' }).slice(0, 2), ['muted', 'No check has a result yet']);
    assert.deepEqual(health({ ollama: 'off' }).slice(0, 2), ['muted', 'Every check here is switched off']);
});
// <Jun Kai end>
