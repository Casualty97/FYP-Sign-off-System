// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The small words of the widget gallery and the time of old numbers on the Dashboard can be read: at least 4.5 to 1. The colours come from the style sheet
// and are mixed here, without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const DARK = 'html[data-theme="dark"]', LIGHT = 'html:not([data-theme="dark"])';

// the variables of each theme: a block of :root for light, a block of the dark page on top of it for dark
const VARS = { light: {}, dark: {} };
for (const [, names, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const theme = names.trim() === ':root' ? 'light' : names.trim() === DARK ? 'dark' : '';
    if (theme) for (const [, name, value] of body.matchAll(/(--[\w-]+): ([^;]+);/g)) VARS[theme][name] = value;
}
// the last value of a property for a selector
function value(selector, name) {
    let found;
    for (const [, names, body] of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        if (names.trim() === selector) for (const [, prop, set] of body.matchAll(/([a-z-]+): ([^;]+);/g)) if (prop === name) found = set;
    }
    return found;
}
// a colour as red, green, blue and how solid it is
function paint(text, theme) {
    const name = /^var\((--[\w-]+)\)$/.exec(text);
    if (name) return paint((theme === 'dark' && VARS.dark[name[1]]) || VARS.light[name[1]], theme);
    if (/^#[0-9a-f]{6}$/.test(text)) return [1, 3, 5].map((at) => parseInt(text.slice(at, at + 2), 16)).concat(1);
    if (text.startsWith('rgba(')) return text.slice(5, -1).split(',').map(Number);
    const [, one, share, two] = /^color-mix\(in srgb, (var\([\w-]+\)) (\d+)%, (var\([\w-]+\)|transparent)\)$/.exec(text), part = Number(share) / 100;
    if (two === 'transparent') return paint(one, theme).slice(0, 3).concat(part);
    const [a, b] = [paint(one, theme), paint(two, theme)];
    return a.slice(0, 3).map((v, i) => v * part + b[i] * (1 - part)).concat(1);
}
const over = (top, under, solid = top[3]) => under.slice(0, 3).map((v, i) => top[i] * solid + v * (1 - solid)).concat(1);
const light = (c) => c.slice(0, 3).map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
// what the browser takes: the rule of one theme only, or else the rule for both
const themed = (selector, name, theme) => value(`${theme === 'dark' ? DARK : LIGHT} ${selector}`, name) || value(selector, name);

for (const theme of ['light', 'dark']) {
    const of = (text) => paint(text, theme), page = of('var(--theme-bg-color)');
    const panel = over(of('var(--wg-panel)'), page), tile = over(of(value('.wg-tile', 'background')), panel);
    const readable = (words, behind, what) => { const found = contrast(words, behind); assert.ok(found >= 4.5, `${what} in ${theme}: ${found.toFixed(2)}`); };

    test(`"Added" and the numbers beside the groups of the gallery can be read in ${theme}`, () => {
        readable(of(themed('.wg-add.is-on', 'color', theme)), over(of(value('.wg-add.is-on', 'background')), tile), 'Added');
        const solid = Number(value(`${theme === 'dark' ? DARK : LIGHT} .wg-cats button:not(.is-on) em`, 'opacity') || value('.wg-cats button em', 'opacity'));
        readable(over(of(value('.wg-cats button', 'color')), panel, solid), panel, 'the number of a group');
        const chosen = over(of(value('.wg-cats button.is-on', 'background')), panel);
        readable(over(of(value('.wg-cats button.is-on', 'color')), chosen, Number(value('.wg-cats button em', 'opacity'))), chosen, 'the number of the chosen group');
    });

    test(`"From 3:37 am" on the card of an old number can be read in ${theme}`, () => {
        const card = over(of('var(--l3-card)'), page);
        readable(of(themed('.wg-tag.is-amber', 'color', theme)), over(of(value('.wg-tag.is-amber', 'background')), card), 'the time of old numbers');
    });

    test(`"No urgent alerts" and "2 active" of the Intervention alerts can be read in ${theme}`, () => {
        const card = over(of('var(--l3-card)'), page), plain = (name) => value('.wg-tag', name);
        for (const [tone, what] of [['green', 'No urgent alerts'], ['red', '2 active']]) {
            const words = themed(`.wg-tag.is-${tone}`, 'color', theme) || plain('color');
            readable(of(words), over(of(value(`.wg-tag.is-${tone}`, 'background') || plain('background')), card), what);
        }
    });

    test(`"Search widgets" in the empty field of the gallery can be read in ${theme}`, () => {
        // without a rule the browser takes a grey of its own, #757575
        const words = themed('.wg-gallery-head input::placeholder', 'color', theme) || '#757575';
        readable(of(words), over(of(value('.wg-gallery-head input', 'background')), panel), 'the words of the empty field');
    });
}

test('the green and the red of the alerts are the ones of the pills on every other page', () => {
    for (const [tag, pill] of [['green', 'ok'], ['red', 'down']]) assert.equal(value(`${LIGHT} .wg-tag.is-${tag}`, 'color'), value(`.ui-pill-${pill}`, 'color'));
});

test('the darker "Added" keeps more than half of the green of the page, and the darker time more than half of its amber', () => {
    const share = /^color-mix\(in srgb, var\(--wg-green\) (\d+)%, var\(--wg-ink\)\)$/.exec(value(`${LIGHT} .wg-add.is-on`, 'color'));
    assert.ok(share && Number(share[1]) > 50);
    const amber = /^color-mix\(in srgb, var\(--wg-amber\) (\d+)%, var\(--wg-ink\)\)$/.exec(value(`${LIGHT} .wg-tag.is-amber`, 'color'));
    assert.ok(amber && Number(amber[1]) > 50);
});
// <Jun Kai end>
