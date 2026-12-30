// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The mark that shows where the keyboard is: an outline that can be seen on the bars of the time line, on Operating Hours and in the
// small menus, also in Windows high contrast (forced colours), where backgrounds and shadows are taken away.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '');
const at = css.indexOf('@media (forced-colors: active) {'), high = css.slice(at, css.indexOf('\n}\n', at)), normal = css.slice(0, at);
const rule = (text, selector) => (text.split('\n').find((line) => line.trim().startsWith(`${selector} {`)) || '').trim();

test('no rule for the keyboard takes the outline away', () => {
    const without = normal.split('\n').filter((line) => /:focus-visible[^{]*\{[^}]*outline: ?(none|0)\b/.test(line));
    assert.deepEqual(without, []);
});

test('the bars, the bands and the lines of a menu get an outline in the colour of every other mark', () => {
    for (const [selector, offset] of [['.mt-inc:focus-visible', '2px'], ['.policy-seg:focus-visible', '2px'], ['.mt-res-band:focus-visible', '-2px'], ['.ui-menu button:focus-visible', '-2px']]) {
        assert.match(rule(normal, selector), new RegExp(`outline: 2px solid var\\(--l3-focus\\); outline-offset: ${offset};`), selector);
    }
    // the lane cuts what stands over its edge, so the mark of a band has to be inside it
    assert.match(normal, /\.mt-track \{[^}]*overflow: hidden/);
});

test('the edge of a field with the keyboard has that colour too, which dark mode makes lighter', () => {
    const fields = normal.split('\n').filter((line) => /:focus[ ,][^{]*\{ outline: none; border-color:/.test(line));
    assert.ok(fields.length >= 4, String(fields.length));
    for (const line of fields) assert.match(line, /border-color: var\(--l3-focus\)/, line.slice(0, 80));
    const colours = [...normal.matchAll(/--l3-focus: (#[0-9a-f]{6})/g)].map((m) => m[1]);
    assert.equal(new Set(colours).size, 2);
});

test('in high contrast every state keeps a shape, and a mark that was only a shadow becomes an outline', () => {
    const kept = /:is\(([^)]*)\) \{ forced-color-adjust: none; \}/.exec(high)[1].split(', ');
    for (const part of ['.health-hist span', '.wg-strip i', '.mt-track b', '.mt-res-band', '.mt-inc', '.mt-inc::after', '.policy-seg', '.policy-swatch', '.ui-switch-track']) assert.ok(kept.includes(part), part);
    assert.match(rule(high, ':is(input, select, textarea):focus-visible'), /outline: 2px solid Highlight/);
    assert.match(rule(high, '.mt-inc:focus-visible, .mt-res-band:focus-visible, .policy-seg:focus-visible'), /outline-color: Highlight/);
    assert.notEqual(rule(high, '.mt-inc'), '');
    // the chosen button is filled, and everything in it takes the other colour of the pair; a button that is a colour keeps it
    const chosen = 'button:is([aria-pressed="true"], [aria-selected="true"])';
    assert.match(rule(high, `${chosen}:not([data-colour])`), /forced-color-adjust: none; background: Highlight !important; color: HighlightText !important;/);
    assert.match(rule(high, `${chosen}:not([data-colour]) *`), /background: none !important; color: HighlightText !important;/);
    assert.match(rule(high, `${chosen} :is(.ui-dot, .hw-swatches span)`), /background: HighlightText !important;/);
    assert.match(rule(high, 'button[data-colour]'), /forced-color-adjust: none;/);
    assert.match(rule(high, 'button[data-colour][aria-pressed="true"]'), /box-shadow: 0 0 0 2px Canvas, 0 0 0 4px CanvasText;/);
    assert.match(rule(high, '.wg-pair i u'), /color: CanvasText;/); // as exact as the rule of the page, or it has no effect
    assert.match(rule(high, '.nav-item.active'), /outline: 2px solid CanvasText/);
    // the shapes stand in for the colours only here; without the greys of the page unknown needs an outline
    assert.match(rule(high, '.health-h-w::before, .mt-track b.is-warn::before'), /content: ""; position: absolute; inset: 20% 0; border-radius: inherit; background: CanvasText;/);
    assert.match(rule(high, '.mt-track b.is-bad'), /top: 0; bottom: 0; background: CanvasText;/);
    assert.match(rule(high, '.mt-inc[data-fix="failed"]::after'), /border-radius: 0;/);
    assert.match(rule(high, '.health-h-u'), /background: none; box-shadow: inset 0 0 0 1px CanvasText;/);
    assert.match(rule(high, '.mt-res-band[data-s="open"]'), /border-style: solid; background: linear-gradient\(CanvasText 0 0\) top[^;]*linear-gradient\(CanvasText 0 0\) bottom/);
    // two states never look the same
    for (const pair of [['.mt-inc', '.mt-inc[data-s="open"]'], ['.mt-res-band', '.mt-res-band[data-s="open"]'], ['.health-h-o, .mt-track b', '.health-h-w'], ['.health-h-o, .mt-track b', '.mt-track b.is-warn'], ['.health-h-u', '.health-h-n'], ['.wg-pair i, .wg-key i', '.wg-pair i + i, .wg-key span + span i'],
        ['.ui-switch-track', '.ui-switch input:checked + .ui-switch-track'], ['.policy-seg, .policy-swatch', '.policy-seg-stop, .policy-swatch-stop, .policy-swatch-grey']]) {
        const [a, b] = pair.map((selector) => { const found = rule(high, selector); assert.notEqual(found, '', selector); return /\{(.*)\}/.exec(found)[1]; });
        assert.notEqual(a, b, pair.join(' and '));
    }
    // a colour of the page itself has nothing to do here
    assert.doesNotMatch(high, /#[0-9a-f]{3,6}\b|var\(--wg|rgba?\(/);
});
// <Jun Kai end>
