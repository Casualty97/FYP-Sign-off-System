// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The Kiosk card (kiosk stopped) and the System Health card of the Dashboard keep every word on the card when the card is low.
// The room is worked out from the style sheet, without a browser: a medium card is two square cells and a gap of 16 px wide.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
// measured in Inter, which is wider than Segoe UI
const DOT = 17, STOPPED = 119.1, SERVER = 73.7, OFFLINE = 41.1;
const TWO_LINES = 117.3, THREE_LINES = 95.6;
// the edge, the padding and the line with the name of the card, and the space above a note
const TOP = 49, NOTE = 5, LINE = 17;
// 277 px is the card of a 630 px window, 282 px that of 640 px, 289 px that of 960 px and 522 px that of 1920 px
const CARDS = Array.from({ length: 246 }, (_, i) => 277 + i);
const low = (card) => (card - 16) / 2;
const inside = (card) => card - 34;

// the last value of a property for a selector, outside of every @container
function value(selector, name) {
    let found = '';
    for (const line of css.split(/\r?\n/)) {
        if (line.startsWith('@')) continue;
        for (const [, names, body] of line.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
            if (names.trim() !== selector) continue;
            for (const [, prop, set] of body.matchAll(/([a-z-]+): ([^;]+);/g)) if (prop === name) found = set;
        }
    }
    return found;
}
// "max(36%, 118px)" or "42%" of a row this wide
const width = (text, row) => Math.max(...text.replace(/^max\(|\)$/g, '').split(',').map((part) => Number.parseFloat(part) * (part.includes('%') ? row / 100 : 1)));

const WORD = '.wg-col.is-lead:has(> .is-word)';
const share = value('.wg-col.is-lead', 'flex').split(' ').pop();
const whole = value('.wg-col.is-lead > .is-word', 'white-space') === 'nowrap';
const grows = value(WORD, 'min-width') === 'min-content';
const lead = (card) => Math.max(width(share, inside(card)), whole && grows ? DOT + STOPPED : 0);

test('the dot of the Kiosk card stays beside "Stopped", so the note under it is on the card', () => {
    for (const card of CARDS) {
        const lines = whole || lead(card) >= DOT + STOPPED ? 1 : 2;
        assert.ok(lead(card) >= STOPPED, `card of ${card} px: "Stopped" runs into the states beside it`);
        assert.ok(TOP + lines * 30.6 + NOTE + 2 * LINE <= low(card), `card of ${card} px: ${low(card)} px high, the note ends at ${(TOP + lines * 30.6 + NOTE + 2 * LINE).toFixed(1)} px`);
    }
});

test('"Kiosk server" and "Offline" are whole beside "Stopped", on one line or on two', () => {
    const [, name, most, rules] = /@container (wg-states) \(max-width: (\d+)px\) \{ (.*) \}/.exec(css) || [];
    assert.equal(value(WORD + ' + .wg-col', 'container'), name + ' / inline-size');
    assert.match(rules, /\.wg-legend div \{ flex-wrap: wrap; row-gap: 0; \}/);
    assert.match(rules, /\.wg-legend b \{ flex-basis: 100%; margin-left: 17px; \}/);
    // the name stays beside its dot on the few windows under 630 px that have no room for all of it
    assert.match(rules, /\.wg-legend span \{ flex: 1; \}/);
    // it has to come after the plain rules of the list, which weigh the same
    assert.ok(css.indexOf('@container wg-states') > css.indexOf('.wg-legend b { margin-left: auto;'));
    for (const card of CARDS) {
        const room = inside(card) - lead(card) - 16, under = room <= Number(most);
        assert.ok(room >= DOT + SERVER + (under ? 0 : 8 + OFFLINE), `card of ${card} px: ${room.toFixed(1)} px for the states`);
        if (under) assert.ok(TOP + 4 * LINE + 7 <= low(card), `card of ${card} px: the states are too high`);
    }
});

test('"checks passing, 3 more gave no result" is on the System Health card', () => {
    for (const card of CARDS) {
        const column = width(value('.wg-row.is-health > .wg-col.is-lead', 'flex-basis'), inside(card));
        const lines = column >= TWO_LINES ? 2 : column >= THREE_LINES ? 3 : 4, end = TOP + 40.8 + NOTE + lines * LINE;
        assert.ok(end <= low(card), `card of ${card} px: ${low(card)} px high, the note ends at ${end.toFixed(1)} px`);
    }
});
// <Jun Kai end>
