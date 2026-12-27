// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The words "Most likely", "Possible" and "Less likely" in front of a cause can be read on their own tint, in light and in
// dark: at least 4.5 to 1. The colours come from the style sheet and are mixed here, without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.css'), 'utf8');
const hex = (value) => [1, 3, 5].map((at) => parseInt(value.slice(at, at + 2), 16));
// the first value of a variable after a place in the sheet
const after = (place, name) => { const at = css.indexOf(place); assert.ok(at >= 0, place); return new RegExp(`${name}: (#[0-9a-f]{6})`).exec(css.slice(at))[1]; };
const NAMES = ['--wg-amber', '--wg-soft', '--wg-violet'];
const board = css.indexOf('Dashboard widgets: one board');
const colours = (start, dark) => {
    const text = css.slice(css.indexOf(start, board)), of = (name) => hex(new RegExp(`${name}: (#[0-9a-f]{6})`).exec(text)[1]);
    const page = dark ? '--theme-bg-color: #0b1120' : ':root {';
    return { ...Object.fromEntries(NAMES.map((name) => [name, of(name)])), '--wg-ink': hex(after(page, '--theme-text-color')), card: hex(after(page, '--theme-card-bg')) };
};
const SETS = { light: colours('--wg-blue: #2563eb', false), dark: colours('--wg-blue: #6ba6ff', true) };

const mix = (over, under, share) => over.map((v, i) => v * share + under[i] * (1 - share));
const light = (c) => c.map((v) => v / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((sum, v, i) => sum + v * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
const rule = (selector, name) => new RegExp(`[{;] ${name}: ([^;]+);`).exec(css.split(/\r?\n/).find((line) => line.startsWith(selector + ' {')))[1];
// "var(--a)", or a mix of a colour with another one or with what lies behind it
const paint = (value, set, behind) => {
    const m = /^color-mix\(in srgb, var\((--[a-z-]+)\) (\d+)%, (?:var\((--[a-z-]+)\)|transparent)\)$/.exec(value);
    return m ? mix(set[m[1]], m[3] ? set[m[3]] : behind, Number(m[2]) / 100) : set[/^var\((--[a-z-]+)\)$/.exec(value)[1]];
};

// the light page has a darker word of its own
const WORD = { light: 'html:not([data-theme="dark"]) .mt-likely:not(.is-low)', dark: '.mt-likely' };
for (const [theme, set] of Object.entries(SETS)) {
    test(`the words in front of a cause can be read in ${theme}`, () => {
        const box = paint(rule('.mt-adv', 'background'), set, set.card);
        const likely = contrast(paint(rule(WORD[theme], 'color'), set), paint(rule('.mt-likely', 'background'), set, box));
        // the tint of "Less likely" is 5% of the letters' colour (--wg-well)
        const low = contrast(paint(rule('.mt-likely.is-low', 'color'), set), mix(set['--wg-ink'], box, 0.05));
        assert.ok(likely >= 4.5, `Possible: ${likely.toFixed(2)}`);
        assert.ok(low >= 4.5, `Less likely: ${low.toFixed(2)}`);
    });
}

test('the word still reads as amber: red over green over blue, and more than half of it is the amber of the page', () => {
    const share = /var\(--wg-amber\) (\d+)%/.exec(rule(WORD.light, 'color'));
    assert.ok(share && Number(share[1]) > 50, 'mostly the amber of the page');
    const [r, g, b] = paint(rule(WORD.light, 'color'), SETS.light);
    assert.ok(r > g && g > b);
});
// <Jun Kai end>
