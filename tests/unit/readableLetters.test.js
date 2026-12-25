// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The admin pages of Role 3 use no letters below 12 px, so staff can read them from a normal distance. This reads the
// style sheet, so a rule that makes them smaller again fails here with its line number.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ADMIN = path.join(__dirname, '..', '..', 'frontend', 'admin');
const css = fs.readFileSync(path.join(ADMIN, 'admin.css'), 'utf8').split(/\r?\n/);
const LEAST = 12;
// the first part of the class names: dashboard cards, System Health, Operating Hours and Visitor Data Archive
const PARTS = ['wg-', 'health-', 'policy-', 'va-'];

// every font size in the sheet with its line and the rule it stands in
function fontSizes(lines) {
    const found = [];
    let rule = '';
    // the rule that the last opening bracket of this text belongs to: a line can hold a condition and several rules
    const ruleOf = (text) => text.slice(0, text.lastIndexOf('{')).split(/[{}]/).pop().trim();
    lines.forEach((line, i) => {
        for (const m of line.matchAll(/font(?:-size)?:[^;{}]*?(\d+(?:\.\d+)?)px/g)) {
            const before = line.slice(0, m.index);
            found.push({ line: i + 1, rule: before.includes('{') ? ruleOf(before) : rule, size: Number(m[1]) });
        }
        if (line.includes('{')) rule = ruleOf(line);
    });
    return found;
}
const ownPart = (rule) => PARTS.some((part) => rule.includes('.' + part));

test('no rule of these parts uses letters below 12 px', () => {
    const rules = fontSizes(css).filter((f) => ownPart(f.rule));
    for (const part of PARTS) assert.ok(rules.some((f) => f.rule.includes('.' + part)), `rules of .${part} were read`);
    assert.deepEqual(rules.filter((f) => f.size < LEAST), []);
});

test('the reader finds a small size in every form the sheet uses', () => {
    const small = fontSizes(['.wg-a { color: red; font-size: 11.5px; }', '.va-b kbd {', '    font: 600 10px/1 sans-serif;', '}', '.policy-c { padding: 9px; font-size: 14px; }', '@media (max-width: 9px) { .x { font-size: 9px; } .health-d { font-size: 8px; } }']);
    assert.deepEqual(small.map((f) => [f.line, f.size, ownPart(f.rule)]), [[1, 11.5, true], [3, 10, true], [5, 14, true], [6, 9, false], [6, 8, true]]);
});

test('shared labels are 12 px on every page of Role 3 and keep their own size on the other pages', () => {
    const rule = css.find((line) => line.includes('--r3-small:'));
    const pages = [...rule.matchAll(/#([a-z0-9-]+-page)/g)].map((m) => m[1]);
    const html = fs.readFileSync(path.join(ADMIN, 'admin.html'), 'utf8');
    assert.equal(pages.length, 12);
    for (const id of pages) assert.ok(html.includes(`id="${id}"`), `${id} is a page`);
    assert.ok(rule.includes(`--r3-small: ${LEAST}px`));
    for (const label of ['.ui-tag', '.ui-avatar']) {
        const own = css.find((line) => line.startsWith(label + ' { '));
        assert.ok(own.includes('font-size: var(--r3-small, 11px)'), `${label} reads the size of the page`);
    }
});
// <Jun Kai end>
