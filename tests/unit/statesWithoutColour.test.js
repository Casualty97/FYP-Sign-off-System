// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Every state on the Dashboard, on System Health and on the time line of Maintenance can be told without its colour and without
// a mouse: a word on the Hardware tiles, a shape on the blocks and on the bars, and the times of a fault in words.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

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

test('a medium tile shows the word where it has room and the sign where it has none, never neither', () => {
    const wide = /@container wg-hw \(min-height: (\d+)px\) \{\n([\s\S]*?)\n\}/.exec(css);
    assert.match(css, /\.wg-hw-M \{ container: wg-hw \/ size; \}/);
    assert.match(wide[2], /\.wg-hw-word:is\(\.is-warn, \.is-down\) \{ position: static; width: auto; height: auto; clip: auto; \}/);
    assert.match(wide[2], /\.wg-hw-sign \{ display: none; \}/);
    assert.equal(css.split('.wg-hw-sign { display: none; }').length - 1, 1);
    // name 17, word 15, number 28, bar with its gap 11, padding 16 and edges 2
    assert.ok(Number(wide[1]) >= 17 + 15 + 28 + 11 + 16 + 2);
});

test('on a phone of 320 px the sign stands beside the row, so the name "Memory" stays whole', () => {
    const narrow = /@container wg-hw-small \(max-height: 106px\) and \(max-width: (\d+)px\) \{ (.*) \}/.exec(css);
    // the name 49, the number 27, the sign with its gap 16, padding 10 and edges 2 need 104 px in one row
    assert.ok(Number(narrow[1]) >= 104, narrow[1]);
    assert.match(narrow[2], /\.wg-hw-sign \{ position: absolute;[^}]*right: -14px; margin: 0; \}/);
    assert.match(narrow[2], /\.wg-hw-tile \{ position: relative; overflow: visible; \}/); // a tile cuts what stands outside of it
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
test('a block that needed a look is smaller than a healthy one, and one that was down is higher', () => {
    // the small block is drawn inside the whole one, which stays empty and keeps its height for the tip
    assert.match(rule('.health-h-w::before, .mt-track b.is-warn::before'), /content: ""; position: absolute; inset: 20% 0; border-radius: inherit;/);
    for (const [warn, colour, down] of [['.health-h-w', '#e8a23a', '.health-h-d'], ['.mt-track b.is-warn', 'var(--wg-amber)', '.mt-track b.is-bad']]) {
        assert.match(rule(warn), /background: none;/, warn);
        assert.ok(rule(`${warn}::before`).includes(`background: ${colour};`), warn);
        assert.match(rule(down), /box-shadow: 0 -3px 0 #dc4c4c, 0 3px 0 #dc4c4c|top: 0; bottom: 0/, down);
    }
    assert.match(rule('.health-h-w'), /position: relative;/);
    // the whole blocks: healthy, unknown and not checked
    for (const whole of ['.health-h-o', '.health-h-u', '.health-h-n']) assert.match(rule(whole), /^\.health-h-\w \{ background: #[0-9a-f]{6}; \}$/, whole);
});

test('an open incident, its band and a failed fix differ from the others by shape', () => {
    assert.match(rule('.mt-inc[data-s="open"]'), /radial-gradient\(circle at center/);
    assert.match(rule('.mt-res-band[data-s="open"]'), /top \/ 100% 2px no-repeat.*bottom \/ 100% 2px no-repeat/);
    assert.match(rule('.mt-inc[data-fix="failed"]::after'), /border-radius: 0/);
});

// ---------- the times in words ----------
const FROM = Date.parse('2026-12-24T10:30:00+08:00'), SLOT = 1800000;
const page = vm.createContext({ console, Intl, Map, Set, localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null }, document: { addEventListener() {}, getElementById: () => null }, window: { addEventListener() {} }, escapeHtmlSafe: String, setInterval, clearInterval });
vm.runInContext(`${read('js', 'health.js')}\nthis.say = (blocks, status, now) => { Date.now = () => now; healthHistory = { from: ${FROM}, slotMs: ${SLOT}, checks: { server: blocks } }; return healthHistoryStrip('server', status); };\nthis.open = healthTimesOpen;`, page);
const zone = process.env.TZ;
const say = (blocks, status = 'ok', now = FROM + 47.6 * SLOT) => {
    process.env.TZ = 'Asia/Singapore';
    try { return (/<p class="health-hist-when">(.*)<\/p>/.exec(page.say(blocks, status, now)) || [])[1]?.replace(/<\/?b>/g, '').replace(/\u202f/g, ' ') || ''; } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
};
const put = (...at) => { const all = Array(48).fill('o'); for (const [i, letters] of at) [...letters].forEach((l, k) => { all[i + k] = l; }); return all.join(''); };

test('a healthy day has no times, and neither has a time that was not checked', () => {
    assert.equal(say(put()), '');
    assert.equal(say(put([3, '---'])), '');
});
test('the time of a red half hour stands on the card, neighbours as one time', () => {
    assert.equal(say(put([32, 'dd'])), 'Down 2:30 to 3:30 am.');
    assert.equal(say(put([1, 'uuuu'])), 'Unknown 11:00 am to 1:00 pm.');
});
test('down comes first and the newest time first; more than three wait behind a button', () => {
    const blocks = put([0, 'w'], [8, 'w'], [30, 'w'], [36, 'd'], [40, 'www']);
    assert.equal(say(blocks), 'Down 4:30 to 5:00 am. Needs a look 6:30 to 8:00 am, 1:30 to 2:00 am. <button type="button" class="ui-link" data-times="server" aria-expanded="false">2 more times</button>');
    page.open.add('server');
    assert.match(say(blocks), /6:30 to 8:00 am, 1:30 to 2:00 am, 2:30 to 3:00 pm, 10:30 to 11:00 am\. <button[^>]*aria-expanded="true">Show fewer times<\/button>$/);
    page.open.clear();
});
test('every other half hour stays short, a whole day is one time', () => {
    const many = say('wo'.repeat(24));
    assert.match(many, />21 more times<\/button>$/);
    assert.equal(many.replace(/<[^>]*>/g, '').split(' to ').length - 1, 3);
    assert.equal(say('w'.repeat(48)), 'Needs a look in every half hour.');
});
test('a stretch that reaches the present half hour says "to now" only while the check has that state', () => {
    assert.equal(say(put([46, 'dd']), 'down'), 'Down 9:30 am to now.');
    assert.equal(say(put([46, 'dd']), 'ok'), 'Down after 9:30 am.');
    assert.equal(say(put([46, 'dd']), 'warn'), 'Down after 9:30 am.');
});
test('nearly a day long: am or pm stands at both ends', () => {
    assert.equal(say(put([0, 'd'.repeat(47)])), 'Down 10:30 am to 10:00 am.');
});
// <Jun Kai end>
