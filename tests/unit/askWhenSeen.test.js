// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The admin pages ask the server only for what somebody sees: Feedback Reports has no graph, so it asks for no trend, and System Health
// asks for nothing in a tab that is hidden, and at once when the tab is seen again.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (...file) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', ...file), 'utf8').replace(/\r\n/g, '\n');

test('Feedback Reports asks for no trend, and nothing of its old graph is left', () => {
    const page = /pageName === 'feedback-report'\) \{\n([\s\S]*?)\n {4}\} else if/.exec(read('js', 'navigation.js'))[1];
    assert.match(page, /loadFlaggedFeedback\(\);/);
    assert.match(page, /loadCacheStorageMode\(\);/);
    const calls = [...page.matchAll(/\b(\w+)\(/g)].map((m) => m[1]).filter((name) => /trend|chart/i.test(name));
    assert.deepEqual(calls, []);
    assert.doesNotMatch(read('js', 'dashboard.js'), /visitor-trends|VisitorTrends|currentChartRange|dashboardChartColors/);
    assert.doesNotMatch(read('admin.html'), /feedbackTrendChart|updateChartRange/);
});

// the clock and the tab of System Health, without a browser
function health() {
    const page = { hidden: false, active: true, user: 'x', asked: 0, told: 0, timers: [], listeners: {} };
    const source = read('js', 'health.js'), from = source.indexOf('// <Jun Kai start> the page is open, signed in'), at = source.indexOf('function startHealthPolling(');
    const context = vm.createContext({
        document: { get hidden() { return page.hidden; }, addEventListener: (type, run) => { page.listeners[type] = run; }, getElementById: (id) => (id === 'health-page' ? { classList: { contains: () => page.active } } : null) },
        sessionStorage: { getItem: () => page.user }, setInterval: (run, ms) => { page.timers.push([run, ms]); return page.timers.length; }, clearInterval() {},
        renderHealthSummary: () => { page.told++; }, loadHealth: () => { page.asked++; }, refreshTabletBattery() {}
    });
    vm.runInContext(`let liveTabletCheck, healthRefreshTimer, tabletRefreshTimer;\n${source.slice(from === -1 ? at : from)}\nstartHealthPolling();`, context);
    page.round = () => page.timers.find(([, ms]) => ms === 30000)[0]();
    page.look = () => page.listeners.visibilitychange && page.listeners.visibilitychange();
    return page;
}

test('System Health asks every 30 s while it is seen, and not in a hidden tab', () => {
    const page = health();
    page.round();
    assert.equal(page.asked, 1);
    page.hidden = true;
    page.look();
    for (let i = 0; i < 5; i++) page.round();
    assert.equal(page.asked, 1);
    assert.equal(page.told, 1);
});

test('seen again it asks at once, and first says how old its results are', () => {
    const page = health();
    page.hidden = true;
    page.look();
    page.hidden = false;
    page.look();
    assert.equal(page.asked, 1);
    assert.equal(page.told, 1);
    page.round();
    assert.equal(page.asked, 2);
});

test('on another page or signed out a tab that is seen again asks for nothing', () => {
    const page = health();
    page.active = false;
    page.look();
    page.active = true;
    page.user = null;
    page.look();
    page.round();
    assert.equal(page.asked, 0);
});
// <Jun Kai end>
