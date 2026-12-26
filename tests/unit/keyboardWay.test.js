// Owner: Role 3, Jun Kai. <Jun Kai start>
// The way of the keyboard through the admin page: past the menu, onto the page a link opened, and never behind a Save bar.
// It runs sidebar.js with stand ins for the parts of the page it touches, and reads the style sheet.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '../../frontend/admin', file), 'utf8').replace(/\r\n/g, '\n');

// narrow: the menu is folded behind its button. opens: whether showPage opened the page of the link
function admin({ narrow = false, opens = true, heading = true } = {}) {
    const on = {}, focused = [], names = new Set();
    const thing = (name, more) => ({ name, attributes: {}, setAttribute(key, value) { this.attributes[key] = value; }, hasAttribute(key) { return key in this.attributes; }, checkVisibility: () => true, focus(options) { focused.push(name + (options && options.preventScroll ? ' where it is' : '')); }, addEventListener(type, run) { on[name + ' ' + type] = run; }, ...more });
    const title = thing('title'), hidden = thing('hidden title', { checkVisibility: () => false });
    const page = thing('page', { querySelectorAll: () => (heading ? [hidden, title] : [hidden]) });
    const link = thing('link', { classList: { contains: (cls) => cls === 'active' && opens, toggle() {}, remove() {}, add() {} }, hidden: false, style: {}, dataset: {}, querySelector: () => null, closest: () => null, textContent: 'Users' });
    link.click = () => press('link', 0);
    const input = thing('search', { value: '', blur() { focused.push('left the search'); } });
    const sidebar = thing('sidebar', { classList: { toggle(cls, want) { if (want) names.add(cls); else names.delete(cls); }, contains: (cls) => names.has(cls), add() {} }, contains: () => false, querySelector: () => null, querySelectorAll: (selector) => (selector === '.nav-item' ? [link] : []) });
    const parts = { 'admin-sidebar': sidebar, 'nav-menu-btn': thing('menu button', { checkVisibility: () => narrow }), 'nav-search': input, 'nav-skip': thing('skip') };
    const world = vm.createContext({
        document: { getElementById: (id) => parts[id] || null, addEventListener() {}, querySelector: (selector) => (selector === '.page.active' ? page : null), activeElement: null },
        window: { matchMedia: () => ({ addEventListener() {} }) }, sessionStorage: { getItem: () => 'system_admin' }, localStorage: { getItem: () => null, setItem() {} }, requestAnimationFrame() {}, MutationObserver: class { observe() {} }
    });
    vm.runInContext(read('js/sidebar.js'), world, { filename: 'sidebar.js' });
    // detail: how many mouse clicks the browser counted, 0 for Enter and for a click by a script
    const press = (name, detail) => on['sidebar click']({ detail, target: { closest: (asked) => (asked === '.nav-item' && name === 'link' ? link : null) } });
    return { press, focused, title, page, skip: () => on['skip click'] && on['skip click']({ detail: 0 }), search(word) { input.value = word; on['search keydown']({ key: 'Enter', currentTarget: input, preventDefault() {} }); } };
}

test('Enter on a menu link puts the keyboard on the heading of the page, a mouse click leaves it alone', () => {
    const wide = admin();
    wide.press('link', 1);
    assert.deepEqual(wide.focused, []);
    wide.press('link', 0);
    wide.press('link', 0);
    assert.deepEqual([wide.focused, wide.title.attributes.tabindex], [['title', 'title'], '-1']);
    const narrow = admin({ narrow: true });
    narrow.press('link', 1);
    assert.deepEqual(narrow.focused, ['menu button where it is'], 'the link is folded away, so the mouse gives the keyboard to the button');
    narrow.press('link', 0);
    assert.equal(narrow.focused.at(-1), 'title');
});

test('the page search ends on the heading too', () => {
    const it = admin();
    it.search('users');
    assert.deepEqual(it.focused, ['left the search', 'title']);
});

test('a page that did not open takes nothing away, and a page without a heading is used itself', () => {
    const refused = admin({ opens: false });
    refused.press('link', 0);
    assert.deepEqual(refused.focused, []);
    const bare = admin({ heading: false });
    bare.press('link', 0);
    assert.deepEqual([bare.focused, bare.page.attributes.tabindex], [['page'], '-1']);
});

test('the first stop of the admin page leads past the menu', () => {
    const html = read('admin.html'), start = html.indexOf('<div id="admin-dashboard"');
    const first = /<(?:button|a|input|select)\b[^>]*>[^<]*/.exec(html.slice(start))[0];
    assert.match(first, /id="nav-skip"[^>]*>Skip to the page$/);
    const it = admin();
    it.skip();
    assert.deepEqual(it.focused, ['title']);
    const css = read('admin.css');
    assert.match(css, /\.nav-skip:not\(:focus\) \{[^}]*clip-path: inset\(50%\)/, 'out of sight until the keyboard is on it');
    // the browser knows whether a key or the mouse led there (focus-visible)
    assert.match(css, /\n\.page\.active:focus, [^{]*\[tabindex="-1"\]:focus \{ outline: none; \}/);
    assert.match(css, /\n\.page\.active:focus-visible, [^{]*\[tabindex="-1"\]:focus-visible \{ outline: 2px solid/);
});

test('a page or a window with a bar at its lower edge keeps a focused field above it', () => {
    const css = read('admin.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const bars = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /position: sticky/.test(body) && /(?:^|[\s;])bottom: \d/.test(body)).map(([, name, body]) => [name.trim(), Number(/bottom: (\d+)/.exec(body)[1])]);
    assert.deepEqual(bars.map(([name]) => name), ['.pa-savebar', '.policy-modal-footer', '.va-savebar', '.users-dialog-error'], 'a new bar needs its room below');
    const narrow = /@media \(max-width: 640px\) \{ html:has\([^{]*\{ scroll-padding-bottom: (\d+)px; \} \}/.exec(css);
    assert.ok(narrow, 'a narrow window has its own room');
    const room = [...css.replace(narrow[0], '').matchAll(/([^{}]+)\{ scroll-padding-bottom: (\d+)px; \}/g)].map(([, name, px]) => [name, Number(px)]);
    for (const [bar, edge] of bars) assert.ok(room.some(([name, px]) => name.includes(bar) && !name.includes('-confirm') && px >= edge + 70), bar);
    // what the bars were measured at, with 16 px under them
    assert.ok(Number(narrow[1]) > 168 && narrow[0].includes('.va-savebar'), 'a narrow window, where the buttons stand under the text');
    assert.ok(room.some(([name, px]) => name.includes('.va-savebar-confirm') && px > 225), 'the bar that asks for the password');
    const own = /\n:is\(([^)]*)\) :is\(button, input\) \{ scroll-margin-bottom: -(\d+)px; \}/.exec(css);
    assert.ok(own && bars.every(([bar]) => own[1].includes(bar) || bar === '.users-dialog-error') && room.every(([, px]) => px <= Number(own[2])), 'a button on a bar does not move the page (an error line has none)');
});

test('a bar that comes up with the first change does not cover the changed field', () => {
    const source = /\nfunction vaUpdateDirty\(\) \{[\s\S]*?\n\}/.exec(read('js/visitorArchive.js'))[0], seen = [];
    const bar = { hidden: true, contains: () => false }, field = { scrollIntoView: (how) => { seen.push([bar.hidden, how.block]); } };
    const world = vm.createContext({ dirty: true, vaIsDirty: () => world.dirty, vaFileNeedsSave: () => false, vaSetText() {}, vaAnnounce() {}, vaRenderNextRun() {}, vaRenderExpiring() {}, vaEndConfirm() {}, vaSaveConfirm: null, document: { activeElement: field, getElementById: (id) => (id === 'va-savebar' ? bar : {}) } });
    vm.runInContext(source, world);
    for (const dirty of [true, true, false]) { world.dirty = dirty; world.vaUpdateDirty(); }
    assert.deepEqual(seen, [[false, 'nearest']], 'once, when the bar is there');
});
// <Jun Kai end>
