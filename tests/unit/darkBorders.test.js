// Owner: Role 3, Jun Kai. <Jun Kai start>
// Dark mode copies the colours of admin.css into rules that are stronger than the light ones (colorScheme.js). A line has to
// keep the width and the style of the light rules, so the copy holds nothing but its colour.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// the script runs when it loads, so it gets a page with nothing in it
const page = vm.createContext({
    console, CustomEvent: class {}, MutationObserver: class { observe() {} disconnect() {} }, localStorage: { getItem: () => null },
    matchMedia: () => ({ matches: false }), document: { documentElement: { getAttribute: () => 'light', setAttribute() {} }, addEventListener() {}, getElementById: () => null, querySelectorAll: () => [], styleSheets: [] }
});
page.window = { dispatchEvent() {}, matchMedia: page.matchMedia };
vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/colorScheme.js'), 'utf8'), page, { filename: 'colorScheme.js' });

// a style rule as the browser hands it over: a shorthand written with var() has no readable longhands
const twin = (css, { important = false } = {}) => {
    page.rule = { selectorText: '.row', style: { length: 0, getPropertyValue: (prop) => css[prop] || '', getPropertyPriority: () => (important ? 'important' : '') } };
    const said = vm.runInContext('adminDarkRule(rule)', page);
    return said && said.slice(said.lastIndexOf('{') + 1, said.lastIndexOf('}')).trim();
};

test('the dark copy of a line holds its colour, not its width or its style', () => {
    assert.equal(twin({ 'border-top': '1px solid var(--line)' }), 'border-top-color: var(--line);');
    assert.equal(twin({ border: '1.5px dashed var(--line)' }), 'border-color: var(--line);');
    assert.equal(twin({ outline: '2px solid var(--focus)' }), 'outline-color: var(--focus);');
    assert.equal(twin({ 'border-left': 'var(--line) thin solid' }), 'border-left-color: var(--line);', 'in any order');
    assert.equal(twin({ border: '1px solid var(--line)' }, { important: true }), 'border-color: var(--line) !important;');
    // a colour with spaces and brackets of its own stays in one piece
    assert.equal(twin({ border: '1px solid color-mix(in srgb, var(--c) 22%, var(--card))' }), 'border-color: color-mix(in srgb, var(--c) 22%, var(--card));');
    assert.equal(twin({ border: 'calc(1px * var(--wide)) solid var(--line)' }), 'border-color: var(--line);');
});

test('a line whose colour cannot be told apart is copied whole, and other shorthands as before', () => {
    assert.equal(twin({ border: 'var(--card-border)' }), 'border: var(--card-border);');
    assert.equal(twin({ border: 'var(--wide) solid var(--line)' }), 'border: var(--wide) solid var(--line);');
    assert.equal(twin({ 'border-color': 'var(--line) var(--line-2)' }), 'border-color: var(--line) var(--line-2);');
    assert.equal(twin({ background: 'var(--accent)' }), 'background: var(--accent);');
    assert.equal(twin({ border: '' }), '');
});
// <Jun Kai end>
