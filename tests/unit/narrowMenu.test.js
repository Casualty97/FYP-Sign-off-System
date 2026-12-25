// Owner: Role 3, Jun Kai. <Jun Kai start>
// The admin menu in a narrow window: folded behind one button that names the open page. It runs sidebar.js with stand-ins
// for the parts of the page it touches.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ADMIN = path.join(__dirname, '../../frontend/admin');
const read = (file) => fs.readFileSync(path.join(ADMIN, file), 'utf8').replace(/\r\n/g, '\n');

// narrow: whether the menu button is on the screen, which the style sheet decides in a browser
function menu({ narrow = true, page = 'Hardware' } = {}) {
    const names = new Set(), on = {}, seen = { focus: 0, options: null }, badges = [], inside = new Set();
    const mark = () => { const cls = new Set(), attributes = {}; return { hidden: true, textContent: '', attributes, classList: { toggle(name, want) { if (want) cls.add(name); else cls.delete(name); }, contains: (name) => cls.has(name) }, getAttribute: (name) => attributes[name] || null, setAttribute(name, value) { attributes[name] = value; } }; };
    const count = mark();
    let label = { textContent: ` ${page} ` };
    let active = { closest: () => null }; // the link of the open page
    const button = { attributes: {}, checkVisibility: () => narrow, setAttribute(name, value) { this.attributes[name] = value; }, focus(options) { seen.focus += 1; seen.options = options; } };
    const name = { textContent: '' };
    const input = { value: '', addEventListener() {} };
    const sidebar = {
        classList: { toggle(cls, want) { if (want) names.add(cls); else names.delete(cls); }, contains: (cls) => names.has(cls), add: (cls) => names.add(cls) },
        querySelector: (selector) => (selector === '.nav-item.active .nav-label' ? label : selector === '.nav-item.active' ? active : null), querySelectorAll: (selector) => (selector === '.nav-item .inc-nav-badge' ? badges : []),
        contains: (element) => inside.has(element),
        addEventListener: (type, handler) => { on[type] = handler; }
    };
    const parts = { 'admin-sidebar': sidebar, 'nav-menu-btn': button, 'nav-menu-page': name, 'nav-search': input, 'nav-menu-badge': count };
    let changed, zoomed;
    const doc = { getElementById: (id) => parts[id] || null, addEventListener() {}, querySelector: (selector) => (selector === '.page.active h2' ? { textContent: ' Live Pulse ' } : null), activeElement: null };
    const world = vm.createContext({
        console, document: doc, window: { matchMedia: (query) => { assert.equal(query, '(max-width: 1024px)'); return { addEventListener(type, tell) { zoomed = tell; } }; } }, sessionStorage: { getItem: () => 'system_admin' }, localStorage: { getItem: () => null, setItem() {} },
        requestAnimationFrame() {}, MutationObserver: class { constructor(tell) { changed = tell; } observe() {} }
    });
    vm.runInContext(read('js/sidebar.js'), world, { filename: 'sidebar.js' });
    const target = (selector) => ({ target: { closest: (asked) => (asked === selector ? {} : null) } });
    return {
        click: (selector) => on.click(target(selector)),
        key: (event) => on.keydown({ defaultPrevented: false, ...event }),
        open: () => names.has('is-menu-open'), says: () => button.attributes['aria-expanded'], name: () => name.textContent, input, seen,
        // the count of open incidents in the menu; allowed: whether the role of the person has that link
        incidents(text, critical, allowed = true) {
            const badge = mark();
            Object.assign(badge, { hidden: !text, textContent: text, closest: () => ({ hidden: !allowed, style: { display: allowed ? '' : 'none' }, hasAttribute: () => !allowed, classList: { contains: () => false }, dataset: {} }) });
            badge.classList.toggle('is-critical', critical);
            badge.setAttribute('aria-label', text + ' incidents need a look');
            badges.splice(0, 1, badge);
            changed([{ type: 'attributes', attributeName: 'hidden', target: { classList: { contains: (cls) => cls === 'inc-nav-badge' } } }]);
            return count.hidden ? null : [count.textContent, count.classList.contains('is-critical'), count.getAttribute('aria-label')];
        },
        // the window gets narrow or wide with the keyboard on an element; where: in the list, elsewhere in the menu, or on the page
        zoom(matches, where) {
            const element = { closest: (selector) => (where === 'list' && selector === '.sidebar-section' ? {} : null) };
            if (where !== 'page') inside.add(element);
            doc.activeElement = where ? element : null;
            zoomed({ matches });
        },
        // a page without a link in the menu opens
        leave() { active = null; label = null; changed([{ type: 'attributes', attributeName: 'class', target: { classList: { contains: (cls) => cls === 'nav-item' } } }]); },
        search(text) { input.value = text; world.navFilter(text); },
        // another page opens: its link gets the active class
        go(to) { label.textContent = to; active = { closest: () => null }; changed([{ type: 'attributes', attributeName: 'class', target: { classList: { contains: (cls) => cls === 'nav-item' } } }]); }
    };
}

test('the button opens and folds the menu, and names the open page', () => {
    const m = menu();
    assert.deepEqual([m.open(), m.name()], [false, 'Hardware']);
    m.click('#nav-menu-btn');
    assert.deepEqual([m.open(), m.says()], [true, 'true']);
    m.click('#nav-menu-btn');
    assert.deepEqual([m.open(), m.says()], [false, 'false']);
    m.go('Audit Logs');
    assert.equal(m.name(), 'Audit Logs');
});

test('a picked page folds the menu, empties the search and gives the keyboard back to the button', () => {
    const m = menu();
    m.click('#nav-menu-btn');
    m.input.value = 'aud';
    m.click('.nav-item');
    assert.deepEqual([m.open(), m.says(), m.input.value, m.seen.focus], [false, 'false', '', 1]);
    assert.equal(m.seen.options.preventScroll, true, 'the page stays where it is');
});

test('a page that opens from somewhere else folds the list too, and leaves the keyboard where it is', () => {
    const m = menu();
    m.click('#nav-menu-btn');
    m.input.value = 'aud';
    m.go('Audit Logs');
    assert.deepEqual([m.open(), m.says(), m.input.value, m.seen.focus, m.name()], [false, 'false', '', 0, 'Audit Logs']);
    // a wide window has no button, and a search there stays as it is
    const wide = menu({ narrow: false });
    wide.search('aud');
    wide.go('Audit Logs');
    assert.equal(wide.input.value, 'aud');
});

test('the button says that the list shows while a search runs, and then folds it', () => {
    const m = menu();
    m.search('aud');
    assert.deepEqual([m.open(), m.says()], [false, 'true']);
    m.click('#nav-menu-btn');
    assert.deepEqual([m.open(), m.says(), m.input.value], [false, 'false', '']);
    m.click('#nav-menu-btn');
    assert.deepEqual([m.open(), m.says()], [true, 'true']);
});

test('the button shows how many incidents need a look, like the headings of the menu', () => {
    const m = menu();
    assert.equal(m.incidents('', false), null);
    assert.deepEqual(m.incidents('2', false), ['2', false, '2 incidents need a look']);
    assert.deepEqual(m.incidents('3', true), ['3', true, '3 incidents need a look']);
    assert.equal(m.incidents('', false), null, 'none is open any more');
});

test('a page without a link in the menu goes by its own heading', () => {
    const m = menu();
    m.leave();
    assert.equal(m.name(), 'Live Pulse');
});

test('when the window gets narrow the menu opens only around the link the keyboard is on', () => {
    for (const [where, open] of [['list', true], ['menu', false], ['page', false], [null, false]]) {
        const m = menu();
        m.zoom(false, where);
        assert.equal(m.open(), false, 'a window that gets wide');
        m.zoom(true, where);
        assert.equal(m.open(), open, String(where));
    }
});

test('in a wide window a picked page changes nothing of the menu, the search or the keyboard', () => {
    const m = menu({ narrow: false });
    m.input.value = 'aud';
    m.click('.nav-item');
    assert.deepEqual([m.input.value, m.seen.focus], ['aud', 0]);
});

test('Escape folds an open menu, but not while the search box used it to empty itself', () => {
    const m = menu();
    m.key({ key: 'Escape' });
    assert.equal(m.seen.focus, 0, 'nothing is open');
    m.click('#nav-menu-btn');
    m.key({ key: 'Tab' });
    m.key({ key: 'Escape', defaultPrevented: true });
    assert.equal(m.open(), true);
    m.key({ key: 'Escape' });
    assert.deepEqual([m.open(), m.seen.focus], [false, 1]);
});

test('the style sheet folds every section of a narrow window unless the menu is open or a search runs', () => {
    const css = read('admin.css'), at = css.indexOf('.nav-menu-btn { display: none; }'), rule = css.slice(at, css.indexOf('\n}\n', at));
    assert.ok(at > 0 && rule.includes('@media (max-width: 1024px)'));
    // core.js sets the display of the first section on the element, so the rule has to win over that
    assert.ok(rule.includes('.sidebar:not(.is-menu-open, .is-searching) .sidebar-section { display: none !important; }'));
    assert.match(rule, /\.nav-menu-btn \{ display: flex;/);
    const html = read('admin.html');
    assert.equal(html.split('id="nav-menu-btn"').length, 2);
    assert.match(html, /id="nav-menu-btn" aria-expanded="false" aria-controls="admin-sidebar"/);
});
// <Jun Kai end>
