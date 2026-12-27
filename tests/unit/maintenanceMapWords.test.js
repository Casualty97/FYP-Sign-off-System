// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The map on the Maintenance page: the line under the name of a part is whole and does not end in "...". The room of each
// box is worked out from the style sheet, without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ADMIN = path.join(__dirname, '..', '..', 'frontend', 'admin');
const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8');
const verdict = fs.readFileSync(path.join(ADMIN, 'js', 'maintenanceVerdict.js'), 'utf8');

// the widest lines of the parts no check watches, in letter heights: measured in Inter, which is wider than Segoe UI
const LINES = [['archive', 'Not monitored', 6.73], ['archive', 'Cannot open', 5.99], ['tree', 'Leaves cannot load', 9.18], ['pledge', 'Pledges cannot load', 9.62]];

const vars = (text) => Object.fromEntries([...text.matchAll(/(--mt-[a-z-]+): (\d+)px/g)].map((m) => [m[1], Number(m[2])]));
const from = css.indexOf('Maintenance & Diagnostics (maintenance.js)');
const wide = vars(css.slice(from, css.indexOf('\n}', from)));
const small = { ...wide, ...vars(/@media \(min-width: 1341px\) and \(max-width: 1420px\) \{\s*:root \{([^}]*)\}/.exec(css)[1]) };

// the value of a property in the first rule with this selector, and its size in px
const rule = (selector, name) => {
    const at = css.split(/\r?\n/).find((line) => line.startsWith('.mt-n') && line.slice(0, line.indexOf('{')).split(',').some((s) => s.trim() === selector));
    const found = new RegExp(`[{;] ?${name}: ([^;]+);`).exec(at);
    return found ? found[1] : '';
};
const px = (value, size) => {
    const sum = value.replace(/var\((--mt-[a-z-]+)\)/g, (all, name) => String(size[name])).replace(/^calc\((.+)\)$/, '$1').replace(/px/g, '');
    return sum.split(' + ').reduce((total, part) => total + Number(part), 0);
};
const boxOf = (id, size) => px(rule(`.mt-node[data-node="${id}"]`, '--w'), size);

for (const [name, size] of [['a wide window', wide], ['a window of 1341 to 1420 px', small]]) {
    test(`the lines of the parts no check watches are whole in ${name}`, () => {
        const side = px(rule('.mt-node', 'padding').split(' ')[1], size), gap = px(rule('.mt-node', 'gap').split(' ')[1], size), past = -Number.parseFloat(rule('.mt-n-line', 'margin-right') || '0');
        for (const [id, words, letters] of LINES) {
            assert.ok(verdict.includes(`'${words}'`), `"${words}" is still a line of the map`);
            const room = boxOf(id, size) - 2 - 2 * side - size['--mt-n-ic'] - gap + past, need = letters * size['--mt-l-f'];
            assert.ok(room >= need, `${words}: ${need.toFixed(1)} px of letters in ${room} px`);
        }
        assert.ok(past <= side / 2, 'a line stays clear of the edge of its box');
    });
}

test('the four columns fit in the map of a 1440 px window, so its boxes keep their width', () => {
    const boxes = 2 + boxOf('tablets', wide) + Math.max(boxOf('kiosk', wide), wide['--mt-wt']) + boxOf('archive', wide) + boxOf('tree', wide) + 24;
    assert.ok(boxes + 24 <= 706, `${boxes} px of boxes and 24 px for the lines in 706 px`); // below that mtLayout makes the boxes as wide as their words
});

test('a box that is as wide as its words keeps the whole empty edge beside them', () => {
    const rules = css.split(/\r?\n/), at = (start) => rules.findIndex((line) => line.startsWith(start));
    // on a narrow card (is-tight) and on a phone (is-tall). Heavier than the rule of the line, so its place does not matter
    assert.ok(at('.mt-map:is(.is-tight, .is-tall) .mt-n-line { margin-right: 0; }') > 0);
    assert.ok(at('.mt-map.is-tight .mt-node:not(.mt-tile), .mt-map.is-tall .mt-node:not(.mt-tile) { width: max-content; }') > 0);
});
// <Jun Kai end>
