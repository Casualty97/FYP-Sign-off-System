// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Numbers that could not be read again say from when they are ("From 3:37 am"). In a small card of the Dashboard that time
// pushed the name of the card away, so nobody could tell which number it was. The room is worked out without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', file), 'utf8');
const css = read('admin.css').split(/\r?\n/).filter((line) => line.startsWith('.wg'));
// measured in Inter, which is wider than Segoe UI: the longest time, the longest word in the name of a small card, and the
// longest name of the four small cards that stand on the first Dashboard
const TIME = 102.52, WORD = 68.25, NAME = 97.16;

// a board where one good answer came, and the next one failed
async function board(old = true) {
    let good = true;
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console: { error() {}, debug() {} }, setTimeout, performance, AbortSignal, uiIcon: () => '<svg></svg>', formatPlannedTime: String, escapeHtmlSafe: String,
        fetch: async () => ({ ok: good, status: good ? 200 : 500, json: async () => (good ? { success: true, stats: { feedbackToday: 7 } } : { success: false, error: 'x' }) })
    });
    vm.runInContext(read('js/dashboardWidgets.js') + '\nthis.widgets = dashboardWidgets;', context);
    await context.widgets.load(['stats']);
    good = !old;
    await context.widgets.load(['stats'], true, true);
    return (w, h = w, size = 'S') => context.widgets.html({ type: 'today', size }, { w, h }, 'Feedback today');
}
// the last value of a property for a selector: a later rule of the same weight wins
function value(selector, name) {
    let found = '';
    for (const [, names, body] of css.join('\n').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (!names.split(',').some((s) => s.trim() === selector)) continue;
        for (const [, prop, set] of body.matchAll(/([a-z-]+): ([^;]+);/g)) if (prop === name) found = set;
    }
    return found;
}
const px = (text) => Number.parseFloat(text), has = (html, name) => new RegExp('class="wg-top[^"]* ' + name + '[ "]').test(html);

test('the name and the time of old numbers both have room in a card of every width', async () => {
    const draw = await board(), sides = 2 * px(value('.wg-inner', 'padding').split(' ')[1]) + 2, icon = px(value('.wg-glyph', 'width')) + px(value('.wg-top', 'gap'));
    const small = px(value('.wg-top.is-small .wg-glyph', 'width')) + px(value('.wg-top.is-small', 'column-gap')), edge = -px(value('.wg-top.is-small', 'margin-right'));
    assert.ok(edge > 0 && edge < 12, 'the name stays 5 px or more away from the edge of the card');
    // 137 px is the small card of a 960 px window, 157 px that of a phone, 173 px that of 1440 px and 253 px that of 1920 px
    for (let w = 137; w <= 540; w++) {
        // under the small icon the time has the whole width
        const html = draw(w), row = w - sides, room = row - (has(html, 'is-bare') || has(html, 'is-small') ? 0 : icon);
        assert.match(html, /<span class="wg-label"[^>]*>Feedback today<\/span>/);
        assert.match(html, /<span class="wg-tag is-amber"[^>]*>From \d+:\d\d [ap]m<\/span>/);
        if (has(html, 'is-under')) {
            const name = has(html, 'is-small') ? row + edge - small : room;
            assert.ok(room >= TIME && name >= NAME, `card of ${w} px: ${room} px for the time, ${name} px for the name`);
        }
        else assert.ok(room - px(value('.wg-top', 'gap')) - TIME >= WORD, `card of ${w} px: ${(room - px(value('.wg-top', 'gap')) - TIME).toFixed(1)} px for the name`);
    }
});

test('only a small card with old numbers puts the time under the name, and only the narrowest leaves its icon out', async () => {
    const old = await board(), fresh = await board(false), head = (html) => /class="(wg-top[^"]*)"/.exec(html)[1];
    assert.deepEqual([137, 140, 141, 169, 170, 245, 246, 289].map((w) => head(old(w))), ['wg-top is-under is-bare', 'wg-top is-under is-bare', 'wg-top is-under is-small', 'wg-top is-under is-small', 'wg-top is-under', 'wg-top is-under', 'wg-top', 'wg-top']);
    for (const w of [137, 173, 253]) assert.equal(head(fresh(w)), 'wg-top');
    assert.doesNotMatch(fresh(173), /From /);
});

test('the time under the name moves nothing else in the card', () => {
    const under = (name) => value('.wg-top.is-under', name), tag = '.wg-top.is-under .wg-tag', gap = px(under('gap'));
    assert.deepEqual([under('display'), under('height'), under('grid-template-columns')], ['grid', 'auto', 'auto minmax(0, 1fr)']);
    // one line for the name, the gap, the time with its edge, the margin: as high as the row it replaces, give or take 2 px
    const line = px(value('.wg-label', 'font-size')) * px(value('.wg-label', 'line-height')), high = line + gap + px(value('.wg-top.is-under .wg-label', 'padding-bottom')) + px(value(tag, 'line-height')) + 2 * px(value('.wg-tag', 'padding')) + px(under('margin-bottom'));
    const before = px(value('.wg-top', 'height')) + px(value('.wg-top', 'margin-bottom'));
    assert.ok(high >= before - 2 && high <= before + 2, `${high} px, before ${before} px`);
    // the end of a "g" or "y" is not cut off
    assert.ok(px(value('.wg-top.is-under .wg-label', 'padding-bottom')) >= 2);
    // the icon keeps its place beside both lines, and the time starts where the name starts
    assert.equal(value('.wg-top.is-under .wg-glyph', 'grid-row'), '1 / 3');
    assert.equal(value('.wg-top.is-under .wg-glyph', 'align-self'), 'start');
    assert.equal(value('.wg-top.is-under .wg-top-end', 'margin-left'), '0');
    // the small icon stands beside the name only, on one line with it, and the time starts under it
    const icon = (name) => value('.wg-top.is-small .wg-glyph', name);
    assert.deepEqual([icon('grid-row'), value('.wg-top.is-small .wg-top-end', 'grid-column')], ['1', '1 / 3']);
    assert.ok(px(icon('height')) + px(icon('margin')) <= line + 2 && px(value('.wg-top.is-small .wg-glyph svg', 'width')) < px(icon('width')), 'it makes the row no higher');
    assert.equal(value('.wg-top.is-bare .wg-glyph', 'display'), 'none');
    assert.equal(value('.wg-top.is-bare', 'grid-template-columns'), 'minmax(0, 1fr)');
});
// <Jun Kai end>
