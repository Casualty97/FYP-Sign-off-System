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

// the page's own functions, without a browser: only what one row of the History table needs
const vm = require('node:vm');
const page = vm.createContext({ console, Intl, Date, escapeHtmlSafe: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'), uiPill: (tone, word) => `<span>${word}</span>`, uiIcon: () => '', document: { getElementById: () => null, addEventListener() {} }, window: { addEventListener() {} } });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8'), page);
const row = (o) => { page.run = { id: 4, startedAt: '2026-12-26T14:55:34.000Z', startedBy: 'visitor.centre.duty_staff', status: 'done', counts: { feedback: 3775, lostFound: 128, leavesKept: 3775 }, file: { size: 1288490188 }, ...o }; return vm.runInContext('vaRunRow(run)', page); };

test('a date breaks only after its comma, so no line of it says just "pm" or "2026"', () => {
    assert.equal(vm.runInContext("vaWhole('26 Dec 2026, 10:55 pm')", page), '26\u00a0Dec\u00a02026, 10:55\u00a0pm');
    assert.match(row(), /<td class="ui-time">26\u00a0Dec\u00a02026, 10:55\u00a0pm<\/td>/);
    assert.match(row(), />3,775\u00a0feedback, 128\u00a0lost\u00a0&amp;\u00a0found</);
    assert.doesNotMatch(row(), /va-nowrap/, 'a cell that may not break makes the table wider than its card');
});

test('a long account name may break after a dot or a dash, and nothing of it is lost', () => {
    const cell = /<td class="va-who">(.*?)<\/td>/.exec(row())[1];
    assert.equal(cell, 'visitor.<wbr>centre.<wbr>duty_<wbr>staff');
    assert.equal(cell.replace(/<wbr>/g, ''), 'visitor.centre.duty_staff');
    assert.match(row({ startedBy: '<b>x</b>' }), /&lt;b&gt;x&lt;\/b&gt;/);
    assert.match(row({ trigger: 'automatic', startedBy: null }), /<td class="va-who">Automatic<\/td>/);
});

test('a note in the History table is read whole and is not cut with dots', () => {
    const note = says('.va-row-note');
    assert.doesNotMatch(note, /ellipsis|nowrap|overflow: hidden/);
    assert.match(note, /overflow-wrap: anywhere;/);
    assert.match(note, /[^-]min-width: 130px;/, 'a reason does not get one word a line');
});

test('a reason with a long folder stays inside its tile, and a long line of totals leaves room for the words beside it', () => {
    assert.match(says('.va-tile .ui-fact-hint'), /overflow-wrap: anywhere;/);
    assert.match(says('#va-history-totals'), /flex: 0 0 auto; max-width: 55%;/);
    assert.doesNotMatch(says('#va-history-totals'), /nowrap/);
    const phone = css.indexOf('    #va-history-totals { max-width: 100%; }');
    assert.ok(phone > css.indexOf('\n#va-history-totals {') && css.includes('\n#va-history-totals {'), 'the first rule stands in no @media block');
    assert.match(css.slice(phone - 300, phone), /    \.va-history-head \{ flex-wrap: wrap;/, 'on a phone it stands in a row of its own');
});

test('the row gets narrower with its card and not only with the window', () => {
    assert.match(says('#va-history-wrap'), /container-type: inline-size;/);
    const inCard = (px) => new RegExp('@container \\(max-width: ' + px + 'px\\) \\{((?:[^{}]*\\{[^{}]*\\})*)').exec(css)[1].split('}').map((r) => r.replace(/\s+/g, ' ').trim()).filter(Boolean);
    assert.deepEqual(inCard(920), ['.va-history:has(.va-who) :is(th, td) { padding-left: 8px; padding-right: 8px;', '.va-history:has(.va-who) tr > :first-child { padding-left: 16px;', '.va-history .va-who { min-width: 106px; overflow-wrap: anywhere;', '.va-who wbr { display: inline;']);
    assert.deepEqual(inCard(760), ['.va-history:has(.va-who) :is(th, td) { padding-left: 6px; padding-right: 6px;', '.va-history .ui-actions { gap: 0;', '.va-history:has(.va-who) .ui-th-actions { width: 0;']);
    // a wide card has the room, so a name is not split there
    assert.match(css, /\}\s*\.va-who wbr \{ display: none; \}\s*@container/);
});

test('the fade that says "there is more to the right" is there at every width', () => {
    const at = css.search(/\n#va-history-wrap\.has-more \{ [^}]*mask-image: linear-gradient/), before = css.slice(0, at);
    assert.ok(at > 0, 'the rule is there');
    assert.equal((before.match(/\{/g) || []).length, (before.match(/\}/g) || []).length, 'the rule stands in no @media block');
});

test('the date of the last archive keeps a whole line in its tile', () => {
    // both rules only stand between two widths: on a phone every tile keeps a row of its own
    assert.match(css, /@media \(min-width: 1101px\) and \(max-width: 1150px\) \{ \.va-tiles:has\(\.is-date\) \{ grid-template-columns: repeat\(2, minmax\(0, 1fr\)\); \} \}/);
    // without an archive there is no date, and the tiles keep their room at the sides
    assert.match(css, /@media \(min-width: 1151px\) and \(max-width: 1215px\) \{ \.va-tiles:has\(\.is-date\) \.va-tile \{ padding-left: 11px; padding-right: 11px; \} \}/);
    assert.equal((css.match(/\.va-tiles:has/g) || []).length, 2);
    const js = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'visitorArchive.js'), 'utf8');
    assert.match(js, /vaSetText\('va-last-value', vaWhole\(/);
    assert.match(js, /getElementById\('va-last-value'\)\.classList\.toggle\('is-date', !!last\)/);
});
// <Jun Kai end>
