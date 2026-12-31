// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Every state on the Dashboard, on System Health and on the time line of Maintenance can be told without its colour and without
// a mouse: a word on the Hardware tiles, a shape on the blocks and on the bars, and the times of a fault in words.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const history = require('../../backend/features/health/history');

const read = (...file) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', ...file), 'utf8').replace(/\r\n/g, '\n');
const css = read('admin.css').replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (selector) => css.split('\n').filter((line) => line.startsWith(`${selector} {`)).join(' ');

// ---------- the Hardware tiles ----------
async function tiles(size, live) {
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console, setTimeout, performance, AbortSignal, uiIcon: () => '', escapeHtmlSafe: String,
        fetch: async (url) => ({ ok: true, status: 200, json: async () => ({ success: true, live, alerts: Object.fromEntries(['cpu', 'memory', 'gpu', 'disk'].map((k) => [k, { warn: 85, critical: 95 }])), series: { points: [] }, url }) })
    });
    vm.runInContext(read('js', 'dashboardWidgets.js') + '\n' + read('js', 'maintenanceReliability.js') + '\nthis.widgets = dashboardWidgets;', context);
    await context.widgets.load(['hwLive', 'hwLines', 'hwHour']);
    const html = context.widgets.html({ type: 'hardware', size }, { w: 340, h: 170 }, 'hardware');
    return Object.fromEntries(html.split('<div class="wg-hw-tile hw-key-').slice(1).map((t) => [/^\w+/.exec(t)[0], t]));
}
const LIVE = { cpu: 18, memory: { percent: 88 }, gpu: { percent: 97 }, disk: { percent: null } };

for (const size of ['S', 'M']) test(`size ${size}: High and Critical stand on the tile as a word and as two different signs`, async () => {
    const drawn = await tiles(size, LIVE), word = (k) => (/<span class="wg-hw-word is-\w+">([^<]*)</.exec(drawn[k]) || [])[1], sign = (k) => (/<svg class="wg-hw-sign is-(\w+)"/.exec(drawn[k]) || [])[1];
    assert.deepEqual([word('cpu'), word('memory'), word('gpu')], ['Normal', 'High', 'Critical']);
    assert.deepEqual([sign('cpu'), sign('memory'), sign('gpu')], [undefined, 'warn', 'down']);
    assert.match(rule('.wg-hw-sign.is-down path:first-child'), /fill: currentColor/); // full, while the one for High is empty
    assert.match(rule('.wg-hw-sign'), /fill: none/);
    // a tile without a reading says so itself, once
    assert.equal(word('disk'), undefined);
    assert.equal(drawn.disk.split('No reading').length - 1, 2); // on the tile and in its tip
});

test('size L keeps its word and gets no second one', async () => {
    const drawn = await tiles('L', LIVE);
    assert.match(drawn.memory, /class="wg-hw-pill">High</);
    assert.doesNotMatch(drawn.memory, /wg-hw-word|wg-hw-sign/);
});

test('a medium tile shows the word where it has room and the sign where it has none', () => {
    const wide = /@container wg-hw \(min-height: (\d+)px\) \{\n([\s\S]*?)\n\}/.exec(css);
    assert.match(css, /\.wg-hw-M \{ container: wg-hw \/ size; \}/);
    assert.match(wide[2], /\.wg-hw-word:is\(\.is-warn, \.is-down\) \{ position: static; width: auto; height: auto; clip: auto; \}/);
    assert.match(wide[2], /\.wg-hw-sign \{ display: none; \}/);
    // name 17, word 15, number 28, bar with its gap 11, padding 16 and edges 2
    assert.ok(Number(wide[1]) >= 17 + 15 + 28 + 11 + 16 + 2);
});

test('a sign that would be cut is left out: beside "100%" in a narrow medium tile, and in the row of a phone of 320 px', async () => {
    const drawn = await tiles('M', { cpu: 100, memory: { percent: 99.4 }, gpu: { percent: 97 }, disk: { percent: null } });
    assert.match(drawn.cpu, /wg-hw-num hw-key-value is-full"/);
    assert.doesNotMatch(drawn.memory + drawn.gpu + drawn.disk, /is-full/);
    // four tiles with 3 gaps of 6 px; one needs 63 px for the number, the % and the sign
    const narrow = /@container wg-hw \(max-width: (\d+)px\) \{ \.wg-hw-M \.is-full \.wg-hw-sign \{ display: none; \} \}/.exec(css);
    assert.ok(Number(narrow[1]) >= 4 * 62 + 18, narrow[1]);
    assert.match(css, /@container wg-hw-small \(max-height: 106px\) and \(max-width: 106px\) \{ \.wg-hw-S \.wg-hw-sign \{ display: none; \} \}/);
    // the state still stands in the words for a screen reader and in the tip
    assert.match(drawn.cpu, /data-tip="100% in use · Critical\|/);
    assert.match(drawn.cpu, /<span class="wg-hw-word is-down">Critical</);
});

test('the sign of a small tile keeps clear of the %', () => {
    assert.match(rule('.wg-hw-S .wg-hw-sign'), /margin-left: 5px;/);
});

test('the button for more times is high enough for a finger and does not make its line higher', () => {
    const [, margin, padding] = /margin: -(\d+)px 0; padding: (\d+)px 0; font-size: 13px/.exec(rule('.health-hist-when .ui-link'));
    assert.ok(19 + 2 * Number(padding) >= 24); // a line of 13 px text is 19 px high
    assert.equal(margin, padding);
});

// ---------- the keyboard on a card ----------
test('a card that is drawn again gives the keyboard back to its button', () => {
    const source = read('js', 'health.js'), focused = [];
    const doc = { activeElement: null };
    // a card with one button; writing its outerHTML makes a new button, as the browser does
    const card = (key) => { const made = { dataset: { key }, buttons: [{ focus(how) { focused.push([key, how]); } }], querySelectorAll: () => made.buttons, set outerHTML(html) { made.buttons = [{ focus(how) { focused.push([key, how]); } }]; } }; return made; };
    const cards = { children: [card('server'), card('disk')] };
    const context = vm.createContext({ document: { getElementById: () => cards, get activeElement() { return doc.activeElement; } }, bindHealthControls() {}, healthCardKeys: () => ['server', 'disk'], healthVisibleKeys: () => [], renderHealthPlaceholder: () => '',
        healthLast: { checks: [{ key: 'server', status: 'ok' }, { key: 'disk', status: 'ok' }] }, healthCardMarkup: ['old', 'old'], renderHealthCard: (check) => `new ${check.key}` });
    vm.runInContext(`${source.slice(source.indexOf('function renderHealthCards('), source.indexOf('// The Tablets list is the one panel'))}\nthis.draw = renderHealthCards;`, context);
    doc.activeElement = cards.children[1].buttons[0];
    context.draw();
    assert.equal(JSON.stringify(focused), JSON.stringify([['disk', { preventScroll: true }]]));
    // nothing on a card has the keyboard: nothing takes it
    doc.activeElement = null;
    context.healthCardMarkup = ['old', 'old'];
    context.draw();
    assert.equal(focused.length, 1);
});

// ---------- the blocks and the bars ----------
test('the blocks are as high as each other, only one that was down is higher on System Health and the Dashboard', () => {
    for (const whole of ['.health-h-o', '.health-h-w', '.health-h-u', '.health-h-n']) assert.match(rule(whole), /^\.health-h-\w \{ background: #[0-9a-f]{6}; \}$/, whole);
    assert.match(rule('.health-h-d'), /box-shadow: 0 -3px 0 #dc4c4c, 0 3px 0 #dc4c4c/);
    // the time line of Maintenance keeps its look
    for (const [state, colour] of [['is-bad', 'red'], ['is-warn', 'amber']]) assert.equal(rule(`.mt-track b.${state}`), `.mt-track b.${state} { background: var(--wg-${colour}); opacity: 1; }`);
    assert.equal(rule('.mt-res-band[data-s="open"]'), '.mt-res-band[data-s="open"] { background: color-mix(in srgb, var(--wg-red) 26%, transparent); }');
});

test('an open incident has a light point in its bar', () => {
    assert.match(rule('.mt-inc[data-s="open"]'), /radial-gradient\(circle at center/);
});

// ---------- the times in words ----------
// from the results as the table has them, through the server's own module, to the words on the card. The checks run every 5
// minutes from 10:30 am yesterday, and now is 10:19 am. The words are those of Singapore wherever the test runs
const DAY = Date.parse('2026-12-24T00:00:00+08:00'), FROM = DAY + 10.5 * 3600000, MIN = 60000, NOW = DAY + 34 * 3600000 + 19 * MIN;
const page = vm.createContext({ console, Intl, Map, Set, localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null }, document: { addEventListener() {}, getElementById: () => null }, window: { addEventListener() {} }, escapeHtmlSafe: String, setInterval, clearInterval });
vm.runInContext(`${read('js', 'health.js')}\nthis.say = (history, key, status, now) => { Date.now = () => now; healthHistory = history; return healthHistoryStrip(key, status); };\nthis.open = healthTimesOpen;`, page);
const at = (text) => { const [, day, h, m, half] = /^(yesterday )?(\d+):(\d+) (am|pm)$/.exec(text); return DAY + (day ? 0 : 1440 * MIN) + ((Number(h) % 12) + (half === 'pm' ? 12 : 0)) * 60 * MIN + Number(m) * MIN; };
// a day of results: every 5 minutes one, healthy but for the times named here; off: no results between two times
function day(bad = {}, { key = 'server', every = 5, off = [] } = {}) {
    const rows = [];
    for (let t = FROM + 2 * MIN; t <= NOW; t += every * MIN) if (!off.some(([from, to]) => t > at(from) && t < at(to))) rows.push({ key, t, status: 'ok' });
    for (const [status, times] of Object.entries(bad)) for (const span of times) {
        const [first, last = first] = span.split(' to ');
        const hit = rows.filter((row) => row.t >= at(first) && row.t <= at(last));
        assert.ok(hit.length, span);
        for (const row of hit) row.status = status;
    }
    return rows;
}
const sent = (rows, now = NOW) => ({ from: FROM, slotMs: 30 * MIN, slots: 48, checks: history.slotsOf(rows, { from: FROM }), stretches: history.stretchesOf(rows, { from: FROM, now, everySeconds: 300 }) });
const strip = (rows, status = 'ok', now = NOW, key = 'server') => page.say(JSON.parse(JSON.stringify(sent(rows, now))), key, status, now).replace(/\u202f/g, ' ');
const say = (...of) => (/<p class="health-hist-when">(.*)<\/p>/.exec(strip(...of)) || [])[1]?.replace(/<\/?b>/g, '') || '';

test('a healthy day has no times, and neither has a time without a check', () => {
    assert.equal(say(day()), '');
    assert.equal(say(day({}, { off: [['yesterday 6:00 pm', '8:00 am']] })), '');
});
test('one failed check has its own time, and not the half hour around it', () => {
    assert.equal(say(day({ down: ['2:32 am'] })), 'Down at 2:32 am.');
    assert.equal(say(day({ unknown: ['yesterday 11:42 pm'] })), 'Unknown yesterday 11:42 pm.');
});
test('checks in a row go from the first to the last one that failed', () => {
    assert.equal(say(day({ down: ['2:32 am to 2:52 am'] })), 'Down 2:32 to 2:52 am.');
    assert.equal(say(day({ warn: ['11:32 am to 12:02 pm'].map((t) => t.replace(/(\d+:\d+ [ap]m)/g, 'yesterday $1')) })), 'Needs a look yesterday 11:32 am to 12:02 pm.');
});
test('a healthy check between two failed ones makes two times', () => {
    assert.equal(say(day({ down: ['2:32 am', '3:27 am'] })), 'Down at 2:32 am, 3:27 am.');
    // after a time of yesterday the next one says that it is of today
    assert.equal(say(day({ down: ['yesterday 9:42 pm', 'yesterday 11:42 pm', '2:32 am'] })), 'Down yesterday 9:42 pm, yesterday 11:42 pm, today 2:32 am.');
    assert.equal(say(day({ down: ['yesterday 11:42 pm', '2:32 am to 2:52 am', '3:27 am'] })), 'Down yesterday 11:42 pm, today 2:32 to 2:52 am, 3:27 am.');
});
test('two greys side by side: the line names the faint one too', () => {
    const off = { off: [['yesterday 6:00 pm', '8:00 am']] };
    assert.equal(say(day({ unknown: ['yesterday 10:32 am to 5:57 pm'].map((t) => t.replace('to ', 'to yesterday ')) }, off)), 'Unknown in every check from yesterday 10:32 am to 5:57 pm. Faintest blocks: not checked.');
    assert.equal(say(day({ down: ['8:12 am'] }, off)), 'Down at 8:12 am.');
});
test('nobody knows what was while the PC was off', () => {
    assert.equal(say(day({ down: ['yesterday 5:47 pm to 8:12 am'] }, { off: [['yesterday 6:00 pm', '8:00 am']] })), 'Down yesterday 5:47 to 5:57 pm, today 8:02 to 8:12 am.');
});
test('across midnight both days are named', () => {
    assert.equal(say(day({ down: ['yesterday 11:42 pm to 12:22 am'] })), 'Down yesterday 11:42 pm to today 12:22 am.');
    assert.equal(say(day({ down: ['yesterday 10:47 am to 10:07 am'] })), 'Down yesterday 10:47 am to today 10:07 am.');
});
test('"since" stands only while the newest check and the card both say so, and never "to now" or "after"', () => {
    const rows = day({ down: ['10:12 am to 10:17 am'] });
    assert.equal(say(rows, 'down'), 'Down since 10:12 am.');
    assert.equal(say(rows, 'ok'), 'Down 10:12 to 10:17 am.');
    assert.equal(say(rows, 'warn'), 'Down 10:12 to 10:17 am.');
    // healthy again since 10:07: the time is that of the failed checks
    assert.equal(say(day({ down: ['7:57 am to 10:02 am'] }), 'ok'), 'Down 7:57 to 10:02 am.');
    // the newest result is an hour old: nobody knows how it was in between, also when the card says down now
    assert.equal(say(day({ down: ['8:52 am to 9:17 am'] }, { off: [['9:18 am', '10:30 am']] }), 'down'), 'Down 8:52 to 9:17 am.');
});
test('the beginning is not known when the oldest result had that state already', () => {
    assert.equal(say(day({ down: ['yesterday 10:32 am to 10:17 am'] }), 'down'), 'Down in every check since yesterday 10:32 am.');
    assert.equal(say(day({ down: ['yesterday 10:32 am to 10:17 am'] }), 'ok'), 'Down in every check from yesterday 10:32 am to today 10:17 am.');
    assert.equal(say(day({ down: ['yesterday 10:32 am'] })), 'Down yesterday 10:32 am.');
});
test('down comes first, the newest three stand there from early to late, the others wait behind a button', () => {
    const rows = day({ warn: ['yesterday 10:42 am', 'yesterday 2:32 pm', '1:32 am to 1:52 am', '6:32 am to 7:47 am'], down: ['4:32 am'] });
    assert.equal(say(rows), 'Down at 4:32 am. Needs a look 1:32 to 1:52 am, 6:32 to 7:47 am. <button type="button" class="ui-link" data-times="server" aria-expanded="false">2 more times</button>');
    page.open.add('server');
    assert.match(say(rows), /^Down at 4:32 am\. Needs a look yesterday 10:42 am, yesterday 2:32 pm, today 1:32 to 1:52 am, 6:32 to 7:47 am\. <button[^>]*aria-expanded="true">Show fewer times<\/button>$/);
    page.open.clear();
});
test('a day with more than a hundred times: the card says how many and names the newest ten', () => {
    const rows = day().map((row, i) => ({ ...row, status: i % 2 ? 'ok' : 'down' })), all = rows.filter((row) => row.status === 'down').length;
    assert.ok(all > 100, String(all));
    assert.ok(say(rows).endsWith(`>${all - 3} more times</button>`), say(rows));
    page.open.add('server');
    const open = say(rows).replace(/<button.*/, '');
    page.open.clear();
    assert.equal(open.split(/ [ap]m[,.]/).length - 1, 10);
    assert.ok(open.endsWith(`These are the newest 10 of ${all} times. The blocks above show every half hour that had one. `), open);
    assert.ok(JSON.stringify(sent(rows).stretches).length < 1000);
});
test('the answer of an older server has no times and gives no error', () => {
    const old = sent(day({ down: ['2:32 am'] }));
    delete old.stretches;
    const drawn = page.say(old, 'server', 'ok', NOW);
    assert.match(drawn, /health-h-d/);
    assert.doesNotMatch(drawn, /health-hist-when/);
});
test('the tip and the spoken name of the strip say that a block is the worst result of its half hour', () => {
    const drawn = strip(day({ down: ['yesterday 11:42 pm'], warn: ['2:32 am'] }));
    assert.match(drawn, /title="yesterday 11:30 pm to 12:00 am: worst result Down"/);
    assert.match(drawn, /title="2:30 am to 3:00 am: worst result Needs a look"/);
    assert.match(drawn, /aria-label="Last 24 hours, the worst result of each half hour: 46 healthy, 1 down, 1 needs a look"/);
});

// ---------- the same times on the Dashboard ----------
test('the strip on the Dashboard says the same times, and checks with the same time stand together', () => {
    const words = (rows) => {
        const context = vm.createContext({ window: { matchMedia: () => ({ matches: true }) }, console, performance, AbortSignal, uiIcon: () => '', escapeHtmlSafe: String, localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null }, document: { addEventListener() {}, getElementById: () => null },
            fetch: async (url) => ({ ok: true, status: 200, json: async () => (url.includes('layout') ? { success: true, layout: { hidden: [] }, options: [] } : { success: true, history: JSON.parse(JSON.stringify(sent(rows))) }) }) });
        vm.runInContext(`Date.now = () => ${NOW};\n${read('js', 'health.js')}\n${read('js', 'dashboardWidgets.js')}\nthis.widgets = dashboardWidgets;`, context);
        return context.widgets.load(['health', 'healthLayout']).then(() => context.widgets.html({ type: 'health', size: 'M' }, { w: 400, h: 170 }, 'health').replace(/\u202f/g, ' '));
    };
    return words([...day({ down: ['2:32 am'] }), ...day({ down: ['2:32 am'], warn: ['10:12 am to 10:17 am'] }, { key: 'disk' })]).then((html) => {
        assert.match(html, /aria-label="Health checks over the last 24 hours, the worst result of each half hour: 46 healthy, 1 needs a look, 1 down\. Down at 2:32 am: server, disk\. Needs a look since 10:12 am: disk"/);
        assert.match(html, /data-tip="Down: server, disk\|the worst result from 2:30 am to 3:00 am"/);
    });
});
// <Jun Kai end>
