// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The ring of "Feedback breakdown" on the Dashboard: the word "submissions" stands inside a large ring and beside a small one,
// never on it. The room is worked out from the style sheet, without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (...file) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', ...file), 'utf8');
const css = read('admin.css').replace(/\/\*[\s\S]*?\*\//g, '');
const [, most, small] = /@container wg-rings \(max-height: (\d+)px\) \{ (.*) \}/.exec(css) || [0, '0', ''];
const inSmall = (selector, name) => (new RegExp(`(?:^|\\} )${selector.replace(/[.+]/g, '\\$&')} \\{ (?:[^}]* )?${name}: ([^;]+);`).exec(small) || [])[1];

// measured in Inter, which is wider than Segoe UI: the word at 12 px, and how far its foot is below the middle of the ring
const WORD = 70.4, FOOT = 18.8;
// 277 px is the card of a 630 px window and 522 px that of 1920 px; its body is its height without the edge, the padding and the name
const CARDS = Array.from({ length: 246 }, (_, i) => 277 + i);
const body = (card) => (card - 16) / 2 - 64;
const ring = (card) => Math.min(body(card), Number(/\.wg-rings \{[^}]*max-height: (\d+)px/.exec(css)[1]));

test('the ring keeps its size, and the word is inside it only where it has room', () => {
    // the inner edge of the ring: 43 less half of the line of 9, of 100
    assert.match(read('js', 'dashboardWidgets.js'), /class="wg-ring-bg" cx="50" cy="50" r="43" stroke-width="9"/);
    for (const card of CARDS) {
        if (body(card) <= Number(most)) continue;
        const room = 2 * Math.sqrt((0.385 * ring(card)) ** 2 - FOOT ** 2);
        assert.ok(room > WORD, `card of ${card} px: the ring is ${ring(card)} px, ${room.toFixed(1)} px for the word`);
    }
    assert.equal(/\.wg-rings \{|\.wg-rings svg/.test(small), false);
});

test('beside a small ring the word is the first line of the list', () => {
    assert.match(css, /\.wg-row:has\(> \.wg-rings \+ \.wg-legend\) \{ container: wg-rings \/ size; \}/);
    const span = '.wg-rings-mid span', line = Number.parseFloat(inSmall(span, 'line-height')), gap = 7;
    assert.equal(inSmall(span, 'position'), 'absolute');
    assert.equal(inSmall(span, 'left'), 'calc(100% + 16px)');
    // the list is in the middle of the card: three lines with two gaps, and the word is the first of them
    const list = 3 * line + 2 * gap, top = Number(/calc\(50% - (\d+)px\)/.exec(inSmall(span, 'top'))[1]);
    assert.equal(Number.parseFloat(inSmall('.wg-rings + .wg-legend', 'padding-top')), line + gap);
    assert.ok(Math.abs(top - list / 2) <= 1, `${top} px over the middle, the list is ${list} px high`);
    for (const card of CARDS) assert.ok(list <= body(card), `card of ${card} px: ${body(card)} px for the list`);
});

test('the word is never smaller than in a large ring', () => {
    assert.ok(Number.parseFloat(inSmall('.wg-rings-mid span', 'font-size')) >= Number(/\.wg-rings-mid span \{ font-size: (\d+)px/.exec(css)[1]));
});

// a widget on the answers given, with the real rule for a share (maintenanceReliability.js)
async function drawn(type, size, answer) {
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console, setTimeout, performance, AbortSignal, uiIcon: () => '', escapeHtmlSafe: String,
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, ...answer }) })
    });
    vm.runInContext(read('js', 'dashboardWidgets.js') + '\n' + read('js', 'maintenanceReliability.js') + '\nthis.widgets = dashboardWidgets;', context);
    await context.widgets.load(['feedback', 'passport', 'alerts']);
    return context.widgets.html({ type, size }, { w: 540, h: 260 }, type);
}
const tipsOf = (html) => [...new Set([...html.matchAll(/data-tip="([^"]*)"/g)].map((m) => m[1]))];

test('a share that is not whole is never told as 100% or 0%, in the ring and in the bars of the Journey Passport', async () => {
    const ring = async (withEmail, withoutEmail) => tipsOf(await drawn('breakdown', 'S', { stats: { withEmail, withoutEmail } })).map((tip) => tip.split('|')[0]).sort().reverse();
    assert.deepEqual(await ring(299, 1), ['299 with email, 99.7%', '1 without email, 0.3%']);
    assert.deepEqual(await ring(1, 299), ['299 without email, 99.7%', '1 with email, 0.3%']);
    assert.deepEqual(await ring(5999, 1), ['5,999 with email, 99.9%', '1 without email, 0.1%']);
    assert.deepEqual(await ring(300, 0), ['300 with email, 100%', '0 without email, 0%']);
    assert.deepEqual(await ring(2, 1), ['2 with email, 66.7%', '1 without email, 33.3%']);
    // nobody yet, and an answer without the two numbers: no share of nothing
    for (const none of [[0, 0], [undefined, undefined], [null, null]]) assert.deepEqual(await ring(...none), ['0 without email, 0%'], String(none));
    const stamp = async (count, passportHolders) => tipsOf(await drawn('passport', 'M', { passport: { summary: { passportHolders }, stampBreakdown: [{ label: 'First', count }] } }))[0].split('|')[0];
    assert.deepEqual([await stamp(299, 300), await stamp(1, 300), await stamp(300, 300), await stamp(0, 300)], ['299 of 300 visitors, 99.7%', '1 of 300 visitors, 0.3%', '300 of 300 visitors, 100%', '0 of 300 visitors, 0%']);
});

test('the tag of the alerts counts what asks for somebody, and a calm one is low, never "no urgent alerts"', async () => {
    const tag = async (...alerts) => { const html = await drawn('alerts', 'M', { alerts: alerts.map(([id, severity, calm]) => ({ id, severity, calm, title: 'title of ' + id, message: 'x' })) }); assert.ok(alerts.every(([id]) => html.includes('title of ' + id))); return /class="wg-tag (is-\w+)">([^<]*)/.exec(html).slice(1); };
    const food = ['food-waste-complaints', 'low', true], left = ['visitor-emails-left', 'low', true];
    assert.deepEqual(await tag(food), ['is-green', '1 low']);
    assert.deepEqual(await tag(['food-waste-complaints', 'high']), ['is-red', '1 active']);
    assert.deepEqual(await tag(['low-pledge-rate-today', 'medium'], food), ['is-amber', '1 active']);
    // emails that wait count in no other place either (needsCount)
    assert.deepEqual([await tag(left), await tag(left, food), await tag(['monitoring-normal', 'low'])], [['is-green', '1 low'], ['is-green', '2 low'], ['is-green', 'No urgent alerts']]);
});

test('"Without email" does not say that the visitor left none: the clean up deletes emails too (retention.js)', async () => {
    const tips = tipsOf(await drawn('breakdown', 'M', { stats: { withEmail: 3, withoutEmail: 1 } })).sort();
    assert.deepEqual(tips, ['1 without email, 25%|No email address was left, or it was deleted at the end of its keep time', '3 with email, 75%|Feedback whose email address is still kept']);
});
// <Jun Kai end>
