// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The Hardware card of the Dashboard with its four tiles side by side: "Memory" is whole beside its dot and "No reading" does
// not end in "...". The room is worked out from the style sheet, without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.css'), 'utf8').split(/\r?\n/).filter((line) => line.includes('.wg-hw'));
// measured in Inter, which is wider than Segoe UI, in letters of 12 px
const MEMORY = 48.94, READING = 44.7;

// the last value of a property for a selector on a card this wide: a later rule of the same weight wins
function value(selector, name, card) {
    let found = '';
    for (const line of css) {
        const query = /^@container wg-hw \(max-width: (\d+)px\) \{ (.*) \}$/.exec(line);
        if (query && card > Number(query[1])) continue;
        for (const [, names, body] of (query ? query[2] : line).matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            if (!names.split(',').some((s) => s.trim() === selector)) continue;
            for (const [, prop, set] of body.matchAll(/([a-z-]+): ([^;]+);/g)) if (prop === name) found = set;
        }
    }
    return found;
}
const px = (text) => Number.parseFloat(text);
const side = (card) => px(value('.wg-hw-M .wg-hw-tile', 'padding', card).split(' ').pop());
const inTile = (card) => (card - 3 * px(value('.wg-hw-M', 'gap', card))) / 4 - 2 - 2 * side(card);

test('"Memory" fits beside its dot on every card of a window from 1280 px up', () => {
    // 275 px is the card of a 1280 px window, 328 px that of 1440 px and 488 px that of 1920 px
    for (let card = 275; card <= 488; card++) {
        const dot = value('.wg-hw-dot', 'display', card) === 'none' ? 0 : px(value('.wg-hw-dot', 'width', card)) + px(value('.wg-hw-M .wg-hw-top', 'gap', card));
        assert.ok(inTile(card) - dot >= MEMORY, `card of ${card} px: ${(inTile(card) - dot).toFixed(2)} px for the name`);
    }
});

test('"No reading" may take two lines, and its longer word fits on one', () => {
    assert.equal(value('.wg-hw-M .wg-hw-none', 'white-space', 328), 'normal');
    assert.ok(inTile(275) >= READING);
});

test('a card with more room keeps the wider edge of its tiles', () => {
    assert.equal(side(360), 8);
    assert.equal(px(value('.wg-hw-name', 'font-size', 328)), 12);
});
// <Jun Kai end>
