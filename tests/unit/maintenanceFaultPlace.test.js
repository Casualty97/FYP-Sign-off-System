// Owner: Role 3, Jun Kai.
// Where the panel of a fault stands on the Maintenance page: beside the map on a wide page, so the answer, the next step
// and the map are on the first screen together, and over the map, as before, when that does not work. The real functions of
// maintenance.js run here with a fake page. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '../../frontend/admin', file), 'utf8').split('\r\n').join('\n');
const code = read('js/maintenance.js'), css = read('admin.css');
const part = (name) => new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`).exec(code)[0];

// bottom: where the next step ends when the panel stands beside the map; step: the middle of the step it is about
function pageOf(first = {}) {
    const at = { width: 1440, height: 900, bottom: 871, step: null, jump: 0, slot: 'mt-fault-slot', top: 355, now: 0, next: true, known: true, row: false, walk: false, local: false, fold: 0, open: true, scroll: 0, ...first }, names = new Set();
    const classList = { toggle: (x, on) => { if (on) names.add(x); else names.delete(x); }, remove: (x) => { if (names.delete(x)) at.scroll += at.jump; }, contains: (x) => names.has(x) };
    const todo = {
        querySelector: (sel) => (sel === '.mt-go' && at.next ? {} : null), getBoundingClientRect: () => ({ bottom: at.bottom - at.scroll }),
        querySelectorAll: () => (at.fold ? [{ offsetHeight: at.fold + 20, firstElementChild: { offsetHeight: 20 } }] : [])
    };
    const fault = {
        get hidden() { return !at.open; }, get parentElement() { return { id: at.slot }; }, getBoundingClientRect: () => ({ left: 292, right: 648, top: at.top - at.scroll }),
        querySelector: (sel) => (sel === '.mt-todo' ? todo : sel === '.mt-walk' && at.walk ? {} : null)
    };
    const ids = { 'maintenance-page': { classList }, 'mt-fault': fault, 'mt-local': { get hidden() { return !at.local; } } };
    const ctx = vm.createContext({
        document: { getElementById: (id) => ids[id] }, mtQ: (sel, root) => root.querySelector(sel), incidentsPageOpen: () => true, mi: { faultId: '1', pop: false }, mtNow: () => at.now,
        miData: () => (at.known ? {} : null), miIncident: (id) => ({ id }), miFix: () => (at.row ? {} : null),
        window: { get innerWidth() { return at.width; }, get innerHeight() { return at.height; }, get scrollY() { return at.scroll; }, scrollTo: (x, y) => { at.scroll = y; } },
        matchMedia: (q) => ({ matches: at.width >= Number(/min-width: (\d+)px/.exec(q)[1]) }), miPanelStep: () => (at.step === null ? null : 'x'),
        mt: { built: true, beside: { key: '', on: false }, el: { step: { x: { getBoundingClientRect: () => ({ left: at.step - 100, width: 200 }) } } } }
    });
    vm.runInContext(['mtPlaceFault', 'mtPanelOpens', 'mtPanelStays', 'mtFaultFits'].map(part).join('\n'), ctx);
    const place = (next = {}) => { Object.assign(at, next); ctx.mtPlaceFault(); return names.has('is-beside'); };
    return { ctx, place, at, beside: () => names.has('is-beside') };
}

test('on a wide page the panel stands beside the map when its whole next step is on the first screen', () => {
    assert.equal(pageOf().place(), true);
    assert.equal(pageOf({ bottom: 900 }).place(), true);
    assert.equal(pageOf({ scroll: 300 }).place(), true, 'also when the page is scrolled');
    assert.equal(pageOf({ bottom: 901 }).place(), false);
    assert.equal(pageOf({ bottom: 1300, scroll: 500 }).place(), false, 'a scrolled page does not make a long step short');
    assert.equal(pageOf({ width: 1340 }).place(), false, 'a narrow page stays as it was');
});

test('every other panel stays where it was', () => {
    assert.equal(pageOf({ open: false }).place(), false, 'closed');
    assert.equal(pageOf({ slot: 'mt-part-slot' }).place(), false, 'the words about a box of the map');
    assert.equal(pageOf({ next: false }).place(), false, 'a step without a fault has no next step');
    assert.equal(pageOf({ walk: true }).place(), false, 'the step by step help of a slow database');
    assert.equal(pageOf({ local: true }).place(), false, 'the panel of a database that does not answer is on the page');
});

test('the arrow of the panel still reaches the step it is about', () => {
    assert.equal(pageOf({ step: 395 }).place(), true, 'Start screen');
    assert.equal(pageOf({ step: 1307 }).place(), false, 'Email is far to the right of the column');
});

test('a panel that grew too long goes over the map once, and does not come back while it is read', () => {
    const p = pageOf();
    assert.equal(p.place(), true);
    assert.equal(p.place({ bottom: 1000 }), false);
    assert.equal(p.place({ bottom: 600 }), false, 'not to and fro');
    assert.equal(p.place({ height: 1080 }), true, 'another size of the window is looked at again');
    p.place({ height: 900, bottom: 1000 });
    assert.equal(p.place({ width: 1920, bottom: 600 }), true, 'also when only the width is another one');
    p.place({ width: 1440, bottom: 1000 });
    p.ctx.mi.faultId = '2';
    assert.equal(p.place({ bottom: 600 }), true, 'and so is another fault');
    assert.equal(p.place({ open: false }), false);
    assert.equal(p.place({ open: true }), true);
});

test('the page does not jump under the reader when the panel goes over the map', () => {
    const p = pageOf({ scroll: 300, jump: 120 });
    assert.equal(p.place(), true);
    assert.equal(p.place({ bottom: 1000 }), false);
    assert.equal(p.at.scroll, 300);
});

test('the panel waits over the map until its next step is known, and a late one moves nothing', () => {
    const p = pageOf({ known: false });
    assert.equal(p.place(), false, 'the details of the incident are not there yet');
    assert.equal(p.place({ now: 200, known: true }), true, 'they came a moment later');
    assert.equal(p.place({ now: 5000 }), true, 'and it stays there');
    const late = pageOf({ known: false });
    late.place();
    assert.equal(late.place({ now: 1600, known: true }), false, 'they took 1.6 seconds');
    assert.equal(late.place({ now: 1700 }), false);
    assert.equal(pageOf({ known: false, row: true }).place(), true, 'a fix that waits is known from the row of the incident');
    const policy = pageOf({ known: false });
    policy.ctx.mi.faultId = null;
    assert.equal(policy.place(), true, 'the panel of the closed kiosk reads nothing');
});

// one paint of the page, as in mtPaint; roll: how far the panel scrolls the page when it opens (miPaintPanel)
function open(p, id, roll, next) {
    Object.assign(p.ctx.mi, { faultId: id, pop: true });
    const y = p.ctx.mtPanelOpens(), measured = p.beside();
    p.ctx.mi.pop = false;
    p.at.scroll += roll;
    const on = p.place(next);
    p.ctx.mtPanelStays(y);
    return { on, measured };
}

test('a panel that opens is measured over the map, so the page does not jump away from the step that was clicked', () => {
    const p = pageOf();
    assert.equal(p.place(), true);
    assert.deepEqual(open(p, '2', 73, { bottom: 1000 }), { on: false, measured: false });
    assert.equal(p.at.scroll, 73, 'over the map it scrolls as before');
    const q = pageOf();
    q.place();
    assert.equal(q.ctx.mtPanelOpens(), null, 'a paint that opens nothing changes nothing');
    assert.equal(q.beside(), true);
});

test('beside the map the page stays where it is, unless the head of the panel is out of sight', () => {
    const p = pageOf({ scroll: 100 });
    assert.deepEqual(open(p, '2', 73), { on: true, measured: false });
    assert.equal(p.at.scroll, 100);
    const q = pageOf({ scroll: 600 });
    assert.equal(open(q, '2', -260).on, true);
    assert.equal(q.at.scroll, 340, 'it scrolls back up to the panel');
});

test('a line that somebody opened to read more moves nothing', () => {
    assert.equal(pageOf({ bottom: 2124, fold: 1429 }).place(), true);
    assert.equal(pageOf({ bottom: 2124, fold: 600 }).place(), false);
});

test('the page asks for the place each time it is painted and when the window changes, before the button of the band', () => {
    const paint = part('mtPaint');
    const order = ['mtPanelOpens();', 'miPaintAll();', 'mtLocalPaint();', 'mtPlaceFault();', 'mtPanelStays(openedAt);', 'mtPaintBandAct();'].map((call) => paint.indexOf(call));
    assert.ok(order[0] > 0 && order.every((at, i) => !i || at > order[i - 1]), String(order));
    assert.ok(part('mtBuild').includes("window.addEventListener('resize', mtPlaceFault);"));
});

// what each part has to say in the wide window, and what goes wrong on the page without it (seen in a browser)
const rules = /@media \(min-width: 1341px\) \{\n( {4}#maintenance-page\.mt-page\.active\.is-beside [\s\S]*?)\n\}/.exec(css)[1];
for (const [what, rule] of [
    ['the column of the panel is about as wide as the side was', '#maintenance-page.mt-page.active.is-beside { display: grid; grid-template-columns: clamp(var(--mt-side-w), 30%, 460px) minmax(0, 1fr); }'],
    ['the title and the five steps keep the full width', '.mt-page.is-beside > * { grid-column: 1 / -1; }'],
    ['the panel is on the left', '.mt-page.is-beside > #mt-fault-slot { grid-column: 1; }'],
    ['the map is on the right, with the side under it', '.mt-page.is-beside > .mt-grid { display: flex; flex-direction: column; grid-column: 2; }'],
    ['the map fills the height beside a long panel, never less than its own content and never more than the first screen', '.is-beside .mt-path { flex-grow: 1; min-height: min-content; max-height: calc(100vh - 375px); }'],
    ['the two cards of the side stand next to each other, each as high as its words', '.is-beside .mt-side { display: grid; grid-template-columns: 1fr 1fr; align-items: start; }'],
    ['the panel has one column', '.is-beside .mt-fault { grid-template-columns: minmax(0, 1fr); }'],
    ['its parts stand under each other and never on top of each other', '.is-beside .mt-fault :is(.mt-todo, .mt-known, .mt-fault-foot) { grid-column: 1; grid-row: auto; }'],
    ['the timeline keeps its height', '.is-beside .mt-time { height: 246px; transition-property: height, padding; }'],
    ['the closed timeline too, and it slides as before', '.is-beside .mt-time.is-shut { height: 60px; }']
]) test('in the wide window ' + what, () => assert.ok(rules.split('\n').includes('    ' + rule), rule));

const wider = /@media \(min-width: 1421px\) \{\n( {4}#maintenance-page\.mt-page\.active\.is-beside [\s\S]*?)\n\}/.exec(css)[1];
for (const [what, rule] of [
    ['the panel is 12 px wider, and the map still has room for its four columns', '#maintenance-page.mt-page.active.is-beside { grid-template-columns: clamp(calc(var(--mt-side-w) + 12px), 30%, 460px) minmax(0, 1fr); }'],
    ['the title may use the whole width of the panel', '.is-beside .mt-fault-head { padding-right: 0; }'],
    ['the words over the title have a line of their own beside the close button, and the title starts under it', '.is-beside .mt-fault-tag { flex-basis: 100%; margin-bottom: 6px; }']
]) test('from 1421 px ' + what, () => assert.ok(wider.split('\n').includes('    ' + rule), rule));

test('a long word in a title, for example an address, breaks at the edge of the panel', () => {
    assert.match(css, /\n\.mt-fault-head strong \{ overflow-wrap: anywhere;/);
});

test('no text gets smaller and nothing is hidden beside the map', () => {
    assert.doesNotMatch(rules + wider, /font-size|display: none|overflow/);
});
// <Jun Kai end>
