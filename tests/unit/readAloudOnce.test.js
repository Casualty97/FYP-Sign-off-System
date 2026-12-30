// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A screen reader says a place that is marked as "read aloud" again each time it is written, so a line is written only when its words
// changed, and a preview or a list that somebody looks through carries no such mark. A chart says its values and not only its title.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (...file) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', ...file), 'utf8').replace(/\r\n/g, '\n');
const html = read('admin.html').replace(/<!--[\s\S]*?-->/g, '');
const cut = (source, from, to) => { const a = source.indexOf(from); assert.notEqual(a, -1, from); return source.slice(a, source.indexOf(to, a)); };
const tag = (id) => new RegExp(`<[a-z]+[^>]*\\bid="${id}"[^>]*>`).exec(html)[0];

// parts of the page that count how often they are written
function parts(ids) {
    const made = {};
    for (const id of ids) {
        const part = made[id] = { writes: 0, shown: '' };
        for (const name of ['textContent', 'innerHTML', 'className']) Object.defineProperty(part, name, { get: () => part.shown, set: (v) => { part.writes++; part.shown = v; } });
    }
    return made;
}

test('System Health: the words are read aloud, the time that changes with every answer is not', () => {
    assert.doesNotMatch(tag('health-status'), /role=|aria-live/);
    const card = cut(html, 'id="health-status"', 'id="health-incidents-summary"');
    const spoken = /<div role="status">([\s\S]*?)\n {24}<\/div>/.exec(card);
    assert.ok(spoken);
    assert.match(spoken[1], /health-status-line/);
    assert.match(spoken[1], /health-summary-text/);
    assert.doesNotMatch(spoken[1], /health-checked-at/);
    assert.match(card, /health-checked-at/);
});

test('System Health writes its status only when it changed', () => {
    const ids = ['health-status', 'health-status-mark', 'health-status-line', 'health-summary-text', 'health-status-counts'], made = parts(ids);
    const box = vm.createContext({ document: { getElementById: (id) => made[id] || null }, uiIcon: (name) => `<svg>${name}</svg>`, escapeHtmlSafe: String });
    const source = read('js', 'health.js'), from = source.indexOf('let healthStatusDrawn') === -1 ? 'function setHealthStatus(' : 'let healthStatusDrawn';
    vm.runInContext(`${cut(source, from, 'function renderHealthSummary(')}\nthis.say = setHealthStatus;`, box);
    const writes = () => ids.map((id) => made[id].writes).join();
    box.say('ok', 'All checks healthy', 'All 7 checks', [[7, 'healthy']]);
    assert.equal(writes(), '1,1,1,1,1');
    for (let i = 0; i < 4; i++) box.say('ok', 'All checks healthy', 'All 7 checks', [[7, 'healthy']]);
    assert.equal(writes(), '1,1,1,1,1');
    // the same line with other words under it, then a fault, then well again
    box.say('ok', 'All checks healthy', 'All 6 checks', [[6, 'healthy']]);
    assert.equal(writes(), '1,1,1,2,2');
    box.say('down', '1 check is down', '5 healthy, 1 down.', [[5, 'healthy'], [1, 'down']]);
    box.say('ok', 'All checks healthy', 'All 6 checks', [[6, 'healthy']]);
    assert.equal(made['health-status-line'].shown, 'All checks healthy');
    assert.equal(made['health-status'].shown, 'ui-card health-status health-status-ok');
    assert.equal(writes(), '3,3,3,4,4');
    // no counts at all empties them
    box.say('down', 'Checks unavailable', 'Could not run the checks: x');
    assert.equal(made['health-status-counts'].shown, '');
});

test('one check gets well while another one fails: the sentence is the same, and which check it is now is still read aloud', () => {
    const ids = ['health-status', 'health-status-line', 'health-summary-text', 'health-status-names', 'health-status-counts'], made = parts(ids), source = read('js', 'health.js');
    const box = vm.createContext({ document: { getElementById: (id) => made[id] || null }, uiIcon: () => '', escapeHtmlSafe: String, HEALTH_STATUS_LABEL: { down: 'Down', warn: 'Needs a look', unknown: 'Unknown' }, healthError: '', healthLast: null, healthWarnings: () => [], healthCardKeys: () => ['kiosk', 'disk', 'server'] });
    vm.runInContext(`${cut(source, 'let healthStatusDrawn', '// <Jun Kai end>')}\nthis.draw = (kiosk, disk) => { healthLast = { checkedAt: Date.now(), readAt: Date.now(), checks: [{ key: 'kiosk', label: 'Kiosk server', status: kiosk }, { key: 'disk', label: 'Disk', status: disk }, { key: 'server', label: 'Server', status: 'ok' }] }; renderHealthSummary(); };`, box);
    const names = made['health-status-names'];
    box.draw('down', 'ok');
    const line = made['health-status-line'].writes;
    assert.equal(names.shown, 'Down: Kiosk server.');
    box.draw('ok', 'down');
    assert.equal(made['health-status-line'].writes, line);
    assert.equal(names.shown, 'Down: Disk.');
    const writes = names.writes;
    box.draw('ok', 'down');
    assert.equal(names.writes, writes);
    box.draw('ok', 'ok');
    assert.equal(names.shown, '');
    // it stands inside the part that is read aloud, and nobody sees it
    assert.match(/<div role="status">([\s\S]*?)\n {24}<\/div>/.exec(cut(html, 'id="health-status"', 'id="health-incidents-summary"'))[1], /<span class="ui-sr-only" id="health-status-names">/);
});

test('the preview of an email and the list of History are not read aloud at every change', () => {
    assert.doesNotMatch(tag('be-preview'), /aria-live|role=/);
    assert.doesNotMatch(tag('automation-events'), /aria-live|role=/);
});

test('History is written when a line changed, and a list that could not be read is replaced by the next answer', () => {
    const made = parts(['automation-events']), list = made['automation-events'], source = read('js', 'serverControl.js');
    const box = vm.createContext({ document: { getElementById: (id) => made[id] || null }, setAutomationText() {}, scheduleHistoryLine: () => ({ group: 'power' }), scheduleHistoryRow: (event) => `<li>${event.say}</li>` });
    vm.runInContext(`const scheduleHistory = { events: [], total: 0, filter: 'all', shown: 30 };\n${cut(source, source.includes('function writeScheduleHistory(') ? 'function writeScheduleHistory(' : 'function renderScheduleHistory(', 'function setScheduleHistoryFilter(')}\nthis.h = { scheduleHistory, renderScheduleHistory, writeScheduleHistory };`, box);
    const { h } = box;
    h.scheduleHistory.events = [{ say: 'one' }];
    h.renderScheduleHistory();
    h.renderScheduleHistory();
    assert.equal(list.writes, 1);
    h.scheduleHistory.events = [{ say: 'two' }, { say: 'one' }];
    h.renderScheduleHistory();
    assert.equal(list.shown, '<li>two</li><li>one</li>');
    // nothing yet, then an answer that failed, then again nothing: the line about the failure must not stay
    h.scheduleHistory.events = [];
    h.renderScheduleHistory();
    h.writeScheduleHistory(list, 'could not be read');
    h.renderScheduleHistory();
    assert.match(list.shown, /Nothing recorded yet/);
    // every place that fills the list goes through the same function, or the next answer could be left out
    assert.doesNotMatch(source, /list\.innerHTML = '<li class="ui-empty">The history could not/);
});

// ---------- the names of the charts ----------
async function board(sources, answers, kind, more = {}) {
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console: { error() {}, debug() {} }, setTimeout, performance, AbortSignal, uiIcon: () => '<svg></svg>', formatPlannedTime: String, escapeHtmlSafe: (t) => String(t).replace(/"/g, '&quot;'),
        fetch: async (url) => ({ ok: true, status: 200, json: async () => ({ success: true, ...answers(url) }) }), ...more
    });
    vm.runInContext(`${read('js', 'dashboardWidgets.js')}\nthis.widgets = dashboardWidgets;`, context);
    await context.widgets.load(sources);
    context.widgets.setDailyKind(kind);
    return (it) => [...context.widgets.html(it, { w: 520, h: 260 }, 'Name').matchAll(/role="img" aria-label="([^"]*)"/g)].map((m) => m[1]);
}
const days = (n, value) => ({ labels: Array.from({ length: n }, (_, i) => `Mon\nDec ${i + 1}`), feedbackData: Array.from({ length: n }, (_, i) => value(i)) });

test('the trend says every day of a week, and the sum, the highest and the newest day of a longer time', async () => {
    let data = days(7, (i) => i);
    let names = await board(['trends:week'], () => ({ data }));
    assert.deepEqual(names({ type: 'trends', size: 'M' }), [`Feedback per day: ${data.labels.map((l, i) => `${l.replace('\n', ', ')}: ${i}`).join('; ')}`]);
    data = days(30, (i) => (i === 4 ? 9 : 1));
    names = await board(['trends:month'], () => ({ data }));
    assert.deepEqual(names({ type: 'trends', size: 'L', range: 'month' }), ['Feedback per day, last 30 days: 38 in total, the highest 9 on Mon, Dec 5, the newest day 1']);
    data = days(30, () => 0);
    names = await board(['trends:month'], () => ({ data }));
    assert.deepEqual(names({ type: 'trends', size: 'L', range: 'month' }), ['Feedback per day, last 30 days: 0 in total, the newest day 0']);
    data = days(30, (i) => (i < 2 ? 3 : 0));
    names = await board(['trends:month'], () => ({ data }));
    assert.match(names({ type: 'trends', size: 'L', range: 'month' })[0], /the highest 3 on 2 days/);
});

test('the lines of leaves and pledges say both numbers of every day', async () => {
    const data = { labels: ['Mon\nDec 21', 'Tue\nDec 22'], leafData: [3, 1], pledgeData: [0, 2] };
    const names = await board(['days'], () => ({ data }), 'line');
    assert.deepEqual(names({ type: 'daily', size: 'L' }), ['Leaves and pledges per day: Mon, Dec 21: 3 leaves, 0 pledges; Tue, Dec 22: 1 leaf, 2 pledges']);
});

test('the strip of the health checks says how many blocks of each kind; the times are in statesWithoutColour.test.js', async () => {
    const from = Date.parse('2026-12-24T00:00:00Z'), slotMs = 1800000;
    // an answer without the times of the checks, as an older server sends it
    const answer = (kiosk, more = {}) => (url) => (url.includes('layout') ? { hidden: [], options: [{ key: 'kiosk', label: 'Kiosk server' }] } : { history: { from, slotMs, slots: 48, checks: { kiosk }, ...more } });
    let names = await board(['health', 'healthLayout'], answer(`${'o'.repeat(20)}dd${'o'.repeat(20)}w${'o'.repeat(5)}`));
    assert.deepEqual(names({ type: 'health', size: 'M' }), ['Health checks over the last 24 hours, the worst result of each half hour: 45 healthy, 1 needs a look, 2 down']);
    // hours in the small card; more than four times end in the page that has them and not in a long list
    const list = Array.from({ length: 6 }, (_, i) => ({ state: 'd', from: from + i * 4 * slotMs, to: from + i * 4 * slotMs, count: 1 }));
    names = await board(['health', 'healthLayout'], answer('dooo'.repeat(6) + 'o'.repeat(24), { stretches: { kiosk: { total: { d: 6 }, list } } }), undefined, { healthStretchWords: (one) => `at ${(one.from - from) / 3600000}` });
    assert.deepEqual(names({ type: 'health', size: 'S' }), ['Health checks over the last 24 hours, the worst result of each hour: 18 healthy, 6 down. Down at 4: Kiosk server. Down at 6: Kiosk server. Down at 8: Kiosk server. Down at 10: Kiosk server. More on the System Health page']);
    // blocks without a result are told as such and never as healthy
    names = await board(['health', 'healthLayout'], answer(`${'-'.repeat(40)}uu${'o'.repeat(6)}`));
    assert.deepEqual(names({ type: 'health', size: 'M' }), ['Health checks over the last 24 hours, the worst result of each half hour: 6 healthy, 2 unknown, 40 not checked']);
});
// <Jun Kai end>
