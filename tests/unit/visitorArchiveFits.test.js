// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The Visitor Data Archive. It stays inside the window: its content column may be narrower than the History table, which then
// scrolls in a box of its own. Without that "Archive now" stood outside the window at 125 % zoom. And its links can be read in the dark.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.html'), 'utf8');
const says = (selector) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter((m) => m[1].split(',').some((s) => s.trim() === selector)).map((m) => m[2]).join(' ');

test('the page of the archive is not wider than the window when the History table is', () => {
    const column = says('.page-content:has(> #visitor-archive-page.active)');
    // overflow: visible takes away the shrinking that a scroll container has by itself
    assert.match(column, /overflow: visible;/);
    assert.match(column, /(^|[ ;])min-width: 0;/);
});

test('the History table scrolls in a box of its own', () => {
    assert.match(html, /class="ui-table-wrap[^"]*"[^>]*>\s*<table class="[^"]*\bva-history\b/);
    assert.match(says('.ui-table-wrap'), /overflow-x: auto;/);
});

test('the links that open the answers have the link colour of the page, which is lighter in the dark', () => {
    const colour = (selector) => /(?:^|[ ;])color: ([^;]+);/.exec(says(selector))[1];
    assert.equal(colour('.va-answers summary'), 'var(--l3-link, var(--theme-btn-primary-bg))');
    assert.equal(colour('.va-answers summary'), colour('.va-link'));
    assert.match(css, /html\[data-theme="dark"\] \{ --l3-link: #60a5fa; \}/);
});
// <Jun Kai end>
