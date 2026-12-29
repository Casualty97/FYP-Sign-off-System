// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Edit mode of the Dashboard: the numbers go on every 30 seconds while widgets are arranged, and a click with a slip of the
// hand does not leave the board in edit mode. The three real files of the Dashboard run here in a small page made up for them.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { TYPES, GROUPS } = require('../../backend/features/dashboard/catalogue');

const js = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8');
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const LAYOUT = [{ type: 'today', size: 'S' }, { type: 'month', size: 'S' }, { type: 'kiosk', size: 'M' }];

// A part of the page. It keeps one element per selector, and rows: what querySelectorAll finds
class Part {
    constructor(name = '') { Object.assign(this, { name, dataset: {}, parts: {}, rows: {}, on: {}, marks: new Set(), attributes: {}, html: '', drawn: 0, hidden: false, scrollTop: 0, textContent: '', value: '', offsetWidth: 0, offsetHeight: 0, clientWidth: 1100 }); }
    style = { setProperty() {} };
    classList = { add: (c) => this.marks.add(c), remove: (c) => this.marks.delete(c), contains: (c) => this.marks.has(c), toggle: (c, on) => (on ? this.marks.add(c) : this.marks.delete(c)) };
    set innerHTML(html) { this.html = html; this.drawn += 1; this.onDraw?.(html); }
    get innerHTML() { return this.html; }
    addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); }
    setAttribute(name, value) { this.attributes[name] = value; }
    removeAttribute(name) { delete this.attributes[name]; }
    querySelector(sel) { return (this.parts[sel] = this.parts[sel] || new Part(sel)); }
    querySelectorAll(sel) { return this.rows[sel] || []; }
    appendChild(part) { (this.children = this.children || []).push(part); part.parent = this; }
    closest(sel) { return sel === '.wg' && this.isWidget ? this : null; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 1100, bottom: 900, width: 1100, height: 900 }; }
    contains() { return false; }
    remove() {} focus() {} setPointerCapture() {} releasePointerCapture() {}
}

async function dashboard() {
    const parts = {}, timers = [], p = { today: 12, kiosk: { kiosk_running: true, kiosk: { open: true } }, asked: [], saved: [], opened: [], now: 0 };
    const get = (id) => { if (!parts[id]) { parts[id] = new Part(id); if (id.endsWith('-page')) parts[id].marks.add('page'); } return parts[id]; }, windowOn = {}, listen = (on) => (type, fn) => (on[type] = on[type] || []).push(fn);
    get('dashboard-page').marks.add('active');
    // the tiles of the gallery stand in the text that is written
    get('wg-tiles').onDraw = (html) => {
        get('wg-tiles').rows['.wg-tile'] = [...html.matchAll(/class="wg-tile" data-type="(\w+)"/g)].map(([, type]) => Object.assign(new Part('tile'), { dataset: { type } }));
    };
    const context = vm.createContext({
        console: { error() {}, debug() {} }, performance, uiIcon: () => '', escapeHtmlSafe: String, formatPlannedTime: String, ADMIN_ONLY_PAGES: [], adminIdleMs: 0, innerHeight: 900, innerWidth: 1100,
        sessionStorage: { getItem: () => 'system_admin' }, matchMedia: () => ({ matches: true }), scrollBy() {}, ResizeObserver: class { observe() {} }, SVGElement: class {},
        setTimeout: (fn, ms = 0) => { timers.push({ fn, at: p.now + ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
        setInterval: (fn, ms) => { p.round = fn; p.every = ms; return 1; }, clearInterval() {},
        requestAnimationFrame: (fn) => { p.frame = fn; return 1; }, cancelAnimationFrame() {},
        showPage: (key) => p.opened.push(key), openIncidentsPage: (id) => p.opened.push('incident ' + id), showNotification() {},
        document: { visibilityState: 'visible', addEventListener() {}, body: new Part('body'), querySelector: (sel) => (sel === '#wg-answer button' ? get('wg-answer').querySelector('button') : null),
            getElementById: get, createElement: (tag) => Object.assign(new Part(tag), { isWidget: true, getContext: () => null }) },
        addEventListener: listen(windowOn),
        fetch: async (url, options = {}) => {
            if (options.method === 'PUT') { p.saved.push(JSON.parse(options.body).layout.map((w) => w.type).join()); return { ok: true, status: 200, json: async () => ({ success: true }) }; }
            p.asked.push(url);
            const body = url.endsWith('/layout') ? { layout: LAYOUT, standard: LAYOUT, catalogue: { types: TYPES, groups: GROUPS } } : url.includes('server/status') ? p.kiosk
                : url.endsWith('/api/admin/dashboard') ? { stats: { feedbackToday: p.today, feedbackThisMonth: 100 + p.today } } : url.includes('incidents') ? { incidents: [] } : url.includes('alerts') ? { alerts: [] } : null;
            return { ok: !!body, status: body ? 200 : 500, json: async () => ({ success: !!body, ...body }) };
        }
    });
    context.window = context;
    vm.runInContext(['dashboardPack.js', 'dashboardWidgets.js', 'dashboardBoard.js'].map(js).join('\n') + '\nthis.open = dashboardBoard.load; this.pack = dashboardPack;', context);
    await context.open();
    await settle();
    const board = get('wg-board'), widget = (type) => board.children.find((el) => el.dataset.type === type), m = context.pack.metrics(1100);
    const fire = (on, type, event) => (on[type] || []).forEach((fn) => fn(event));
    // the middle of a cell of the board
    const cell = (c) => ({ x: c * (m.cell + context.pack.GAP) + m.cell / 2, y: m.cell / 2 });
    return Object.assign(p, {
        widget, cell, tiles: get('wg-tiles'), board,
        said: (type) => words(widget(type).querySelector('.wg-inner').innerHTML),
        editing: () => board.marks.has('wg-editing'),
        // the timers that are due after ms
        pass(ms) { p.now += ms; for (const t of timers) if (t.fn && t.at <= p.now) { const fn = t.fn; t.fn = null; fn(); } },
        tick: async () => { p.round(); await settle(); },
        press: (id) => { const b = new Part(id); b.id = id; b.closest = () => b; fire(get('wg-head-actions').on, 'click', { target: b }); fire(get(id).on, 'click', { target: b }); },
        key: (key) => fire(windowOn, 'keydown', { key }),
        down(type, at, pointerType = 'mouse', target = null) { fire(board.on, 'pointerdown', { preventDefault() {}, button: 0, target: target || widget(type), clientX: at.x, clientY: at.y, pointerId: 1, pointerType }); },
        move(at, pointerType = 'mouse') { fire(windowOn, 'pointermove', { clientX: at.x, clientY: at.y, pointerId: 1, pointerType, target: board }); if (p.frame) { const f = p.frame; p.frame = null; f(performance.now()); } },
        up(type, target) {
            fire(windowOn, 'pointerup', { type: 'pointerup', clientX: 0, clientY: 0, pointerId: 1, pointerType: 'mouse', target: widget(type) });
            fire(board.on, 'click', { target: target || widget(type) }); // the browser sends the click straight after it
            p.pass(0);
        }
    });
}

test('the numbers go on every 30 seconds in edit mode, and in the open gallery', async () => {
    const p = await dashboard();
    assert.equal(p.every, 30000);
    assert.match(p.said('kiosk'), /Open the kiosk page is open/);
    p.press('wg-edit');
    assert.ok(p.editing());
    Object.assign(p, { today: 19, kiosk: { kiosk_running: false, kiosk: { open: true } } });
    await p.tick();
    assert.match(p.said('kiosk'), /Stopped the kiosk server is not answering/);
    assert.match(p.said('today'), /^Feedback today 19 /);
    // the blue Done of the gallery closes the gallery and leaves edit mode on
    p.press('wg-add');
    p.today = 23;
    await p.tick();
    assert.match(p.said('today'), /^Feedback today 23 /);
    p.press('wg-gallery-done');
    assert.ok(p.editing());
    p.today = 31;
    await p.tick();
    assert.match(p.said('today'), /^Feedback today 31 /);
});

test('the open gallery asks for its own numbers too, and only its pictures change', async () => {
    const p = await dashboard();
    p.press('wg-edit');
    p.press('wg-add');
    await settle();
    const drawn = p.tiles.drawn, row = p.tiles.rows['.wg-tile'], tile = (type) => row.find((t) => t.dataset.type === type);
    p.asked.length = 0;
    p.today = 47;
    await p.tick();
    assert.ok(p.asked.some((url) => url.includes('journey-passport')), 'a widget that is not on the board');
    assert.equal(p.tiles.drawn, drawn, 'the tiles with their buttons stay');
    assert.equal(p.tiles.rows['.wg-tile'], row);
    assert.match(words(tile('today').querySelector('.wg-inner').innerHTML), /^Feedback today 47 /);
    assert.equal(tile('actions').querySelector('.wg-inner').drawn, 0, 'a picture without new numbers is left alone');
});

test('while a widget is held nothing changes, and the round it missed is made up for when it is let go', async () => {
    const p = await dashboard(), corner = () => Object.assign(new Part('corner'), { closest: (sel) => (sel === '.wg' ? p.widget('today') : sel === '.wg-resize' ? {} : null) });
    p.press('wg-edit');
    let was = 12;
    for (const [how, target, dx] of [['pressed', null, 0], ['dragged', null, 30], ['pulled by its corner', corner(), 30]]) {
        p.down('today', p.cell(0), 'mouse', target);
        if (dx) p.move({ x: p.cell(0).x + dx, y: p.cell(0).y });
        p.asked.length = 0;
        p.today = was + 7;
        await p.tick();
        assert.deepEqual([p.asked.length, p.said('today').startsWith(`Feedback today ${was} `)], [0, true], how);
        p.up('today');
        await settle();
        was += 7;
        assert.ok(p.said('today').startsWith(`Feedback today ${was} `), `${how}: ${p.said('today')}`);
    }
    // nothing was missed any more, so the next release asks for nothing
    p.asked.length = 0;
    p.down('today', p.cell(0));
    p.up('today');
    await settle();
    assert.equal(p.asked.length, 0);
});

test('a click with a slip of the hand ends edit mode again, saves nothing and opens nothing', async () => {
    const p = await dashboard();
    for (const [dx, dy] of [[6, 0], [-9, 4], [0, 14]]) {
        p.down('month', p.cell(1));
        p.move({ x: p.cell(1).x + dx, y: p.cell(1).y + dy });
        assert.ok(p.editing(), 'the widget is picked up');
        // the click lands on an open incident
        p.up('month', Object.assign(new Part('row'), { closest: (sel) => (sel === '.wg' ? p.widget('month') : sel === '[data-open-incident]' ? { dataset: { openIncident: '31' } } : null) }));
        assert.equal(p.editing(), false, `${dx}, ${dy}`);
    }
    p.pass(1000);
    assert.deepEqual([p.saved, p.opened], [[], []]);
    // a click that stays where it is still opens the page
    p.down('month', p.cell(1));
    p.move({ x: p.cell(1).x + 5, y: p.cell(1).y });
    p.up('month');
    assert.deepEqual([p.editing(), p.opened], [false, ['feedback-data']]);
});

test('a widget that was moved stays in its new place, in edit mode, and is saved', async () => {
    const p = await dashboard();
    p.down('today', p.cell(0));
    p.move({ x: p.cell(0).x + 10, y: p.cell(0).y });
    p.move(p.cell(1));
    p.move(p.cell(1));
    p.up('today');
    assert.ok(p.editing());
    p.pass(1000);
    await settle();
    assert.deepEqual(p.saved, ['month,today,kiosk']);
});

test('a small movement in edit mode, and a long press, leave edit mode on', async () => {
    const p = await dashboard();
    p.press('wg-edit');
    p.down('today', p.cell(0));
    p.move({ x: p.cell(0).x + 9, y: p.cell(0).y });
    p.up('today');
    assert.ok(p.editing());
    p.key('Escape');
    assert.equal(p.editing(), false);
    p.down('today', p.cell(0));
    p.pass(480);
    p.up('today');
    assert.ok(p.editing());
    p.pass(1000);
    assert.deepEqual([p.saved, p.opened], [[], []]);
});
// <Jun Kai end>
