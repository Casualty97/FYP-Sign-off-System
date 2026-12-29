// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// What moves on the admin pages and what stands still, read from the style sheet and the scripts, without a browser.
const test = require('node:test');
const assert = require('node:assert/strict');
const { css } = require('./helpers/pageStyle');

// every rule of the style sheet: its selectors, what it says, and the blocks it stands in (@media, @starting-style)
const RULES = [];
(function cut(text, inside) {
    for (let at = 0; at < text.length;) {
        const open = text.indexOf('{', at);
        if (open < 0) return;
        const head = text.slice(at, open).trim();
        let end = open + 1;
        for (let depth = 1; depth; end += 1) { if (text[end] === '{') depth += 1; else if (text[end] === '}') depth -= 1; }
        const body = text.slice(open + 1, end - 1);
        if (head.startsWith('@') && !head.startsWith('@keyframes')) cut(body, inside + head + ' ');
        else RULES.push({ inside, head, on: head.split(',').map((s) => s.trim()), body });
        at = end;
    }
})(css, '');
const styles = RULES.filter((r) => !r.head.startsWith('@')), frames = new Map(RULES.filter((r) => r.head.startsWith('@keyframes')).map((r) => [r.head.slice(11).trim(), r.body]));
// the last value of a property for exactly this selector, outside of every block or in the named one
const says = (selector, name, inside = '') => styles.filter((r) => r.inside === inside && r.on.includes(selector))
    .flatMap((r) => r.body.split(';').map((p) => [p.slice(0, p.indexOf(':')).trim(), p.slice(p.indexOf(':') + 1).trim()])).filter(([k]) => k === name).map(([, v]) => v).pop();
const animated = (r) => /(^|;)\s*animation(-name)?:(?!\s*none)/.test(r.body);

test('every page opens in the same way: none of them slides in', () => {
    assert.ok(styles.some((r) => r.on.includes('#maintenance-page.mt-page.active')), 'the rule of an open page is found');
    assert.deepEqual(styles.filter((r) => animated(r) && r.on.some((s) => /(^|\s)[#.][\w-]*page(\.[\w-]+)*\.active$/.test(s))).map((r) => r.head), []);
});

test('an animation that is named has its keyframes, so nothing is left of one that was taken out', () => {
    const named = [...new Set(styles.filter(animated).flatMap((r) => [...r.body.matchAll(/animation(?:-name)?:\s*([\w-]+)/g)].map((m) => m[1])))];
    assert.ok(named.length > 20, named.length + ' names');
    assert.deepEqual(named.filter((n) => !frames.has(n) && n !== 'none' && n !== 'var'), []);
});

// What may go on for as long as it lasts: something that works at this moment, and the board while it is being arranged.
// The others are the parts of the old Dashboard and of the tree, which are not of these pages
const WORKING = /login-ring|skel|is-busy|is-active|"checking"|"fixing"|mt-looking|wg-editing|^#dashboard-page \.refresh-btn svg$|^\.status-|loading-spinner|name-scroll-track|leaf3d-/;
test('nothing pulses for as long as it is only fine', () => {
    const endless = styles.filter((r) => animated(r) && /infinite/.test(r.body));
    assert.ok(endless.length > 8, endless.length + ' endless ones');
    assert.deepEqual(endless.flatMap((r) => r.on).filter((s) => !WORKING.test(s)), []);
});

test('a mark of something that just happened stays, and it runs once', () => {
    for (const [selector, name] of [['.mt-node.is-lit::after', 'mt-ring'], ['.mt-status.is-new > i::after', 'mt-status-ping'], ['.mt-row.is-new', 'mt-new']]) {
        const rule = styles.find((r) => r.on.includes(selector) && animated(r));
        assert.ok(rule && rule.body.includes(name) && !rule.body.includes('infinite'), selector);
    }
});
// <Jun Kai end>
