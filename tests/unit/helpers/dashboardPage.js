// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The three real files of the Dashboard (dashboardPack.js, dashboardWidgets.js, dashboardBoard.js) in a small page made up for
// them, for the tests of edit mode, the gallery, the menu and the message. It knows what has the keyboard: what is drawn again or
// taken out of the page loses it, like in a browser. The numbers come from the object the test holds, and the clock is moved by hand.
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { TYPES, GROUPS } = require('../../../backend/features/dashboard/catalogue');

const js = (name) => fs.readFileSync(path.join(__dirname, '../../../frontend/admin/js', name), 'utf8');
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const settle = async () => { for (let i = 0; i < 12; i++) await new Promise((r) => setImmediate(r)); };
const LAYOUT = [{ type: 'today', size: 'S' }, { type: 'month', size: 'S' }, { type: 'kiosk', size: 'M' }];
const page = { focused: null }; // what has the keyboard

// A part of the page. It keeps one element per selector, and rows: what querySelectorAll finds
class Part {
    constructor(name = '') { Object.assign(this, { name, dataset: {}, parts: {}, rows: {}, on: {}, marks: new Set(), attributes: {}, html: '', drawn: 0, hidden: false, scrollTop: 0, textContent: '', value: '', offsetWidth: 0, offsetHeight: 0, clientWidth: 1100, isConnected: true, parent: null, children: [] }); }
    style = { setProperty() {} };
    classList = { add: (c) => this.marks.add(c), remove: (c) => this.marks.delete(c), contains: (c) => this.marks.has(c) || c === this.className, toggle: (c, on) => (on ? this.marks.add(c) : this.marks.delete(c)) };
    get isWidget() { return this.className === 'wg'; }
    // what stood in it before is gone, and with it the keyboard. The buttons of the new text can be pressed
    set innerHTML(html) {
        if (page.focused && page.focused !== this && this.contains(page.focused)) page.focused = null;
        Object.assign(this, { html, drawn: this.drawn + 1, parts: {}, rows: {} });
        this.rows.button = [...html.matchAll(/<button([^>]*)>(.*?)<\/button>/g)].map(([, tag, text]) => {
            const button = this.own(new Part('button'), 'button');
            button.html = text;
            for (const [, name, value] of tag.matchAll(/ ([\w-]+)="([^"]*)"/g)) { button.attributes[name] = value; if (name.startsWith('data-')) button.dataset[name.slice(5)] = value; }
            return button;
        });
        this.onDraw?.(html);
    }
    get innerHTML() { return this.html; }
    own(part) { part.parent = this; return part; }
    addEventListener(type, fn) { (this.on[type] = this.on[type] || []).push(fn); }
    setAttribute(name, value) { this.attributes[name] = value; }
    getAttribute(name) { return this.attributes[name] ?? null; }
    removeAttribute(name) { delete this.attributes[name]; }
    querySelector(sel) { return (this.rows[sel] || [])[0] || (this.parts[sel] = this.parts[sel] || this.own(new Part(sel))); }
    querySelectorAll(sel) { return this.rows[sel] || (/^\[data-(\w+)\]$/.test(sel) ? (this.rows.button || []).filter((b) => sel.slice(6, -1) in b.dataset) : []); }
    appendChild(part) { this.children = this.children.filter((one) => one !== part).concat(this.own(part)); part.isConnected = true; }
    append(...parts) { for (const part of parts) { if (page.focused && part.contains(page.focused)) page.focused = null; this.appendChild(part); } }
    before(...parts) {
        for (const part of parts) {
            if (page.focused && part.contains(page.focused)) page.focused = null;
            const all = this.parent.children.filter((one) => one !== part);
            all.splice(all.indexOf(this), 0, part);
            this.parent.children = all;
        }
    }
    matches(sel) { return sel === this.name || (sel === '.wg' ? this.isWidget : sel.startsWith('.') ? this.marks.has(sel.slice(1)) : sel.startsWith('[data-') && sel.slice(6, -1) in this.dataset); }
    closest(sel) { for (let part = this; part; part = part.parent) if (part.matches(sel)) return part; return null; }
    contains(part) { for (; part; part = part.parent) if (part === this) return true; return false; }
    getBoundingClientRect() { return { left: 0, top: 0, right: 1100, bottom: 900, width: 1100, height: 900 }; }
    remove() { if (page.focused && this.contains(page.focused)) page.focused = null; if (this.parent) this.parent.children = this.parent.children.filter((one) => one !== this); this.isConnected = false; }
    focus() {
        const from = page.focused;
        if (from === this) return;
        page.focused = null;
        if (from) send(from, 'focusout', { relatedTarget: this });
        page.focused = this;
        send(this, 'focusin', { relatedTarget: from });
    }
    setPointerCapture() {} releasePointerCapture() {}
}
// an event at a part of the page and at everything it stands in
function send(target, type, more = {}) {
    const event = { target, type, prevented: false, preventDefault() { event.prevented = true; }, stopPropagation() {}, ...more };
    for (let part = target; part; part = part.parent) (part.on[type] || []).slice().forEach((fn) => fn(Object.assign(event, { currentTarget: part })));
    return event;
}

// moves: the springs move, as without the setting for less motion
async function dashboard({ layout = LAYOUT, width = 1100, moves = false } = {}) {
    page.focused = null;
    const parts = {}, timers = [], p = { today: 12, alerts: [], kiosk: { kiosk_running: true, kiosk: { open: true } }, asked: [], saved: [], sizes: [], opened: [], now: 0, scrolled: 0 };
    const get = (id) => { if (!parts[id]) { parts[id] = new Part(id); if (id.endsWith('-page')) parts[id].marks.add('page'); } return parts[id]; }, windowOn = {}, listen = (on) => (type, fn) => (on[type] = on[type] || []).push(fn);
    get('dashboard-page').marks.add('active');
    get('wg-board').clientWidth = width;
    for (const id of ['wg-edit', 'wg-add', 'wg-done', 'wg-reset']) get(id).parent = get('wg-head-actions');
    for (const id of ['wg-search', 'wg-cats', 'wg-tiles', 'wg-gallery-done']) get(id).parent = get('wg-gallery');
    // the tiles of the gallery stand in the text that is written, each with its button
    get('wg-tiles').onDraw = (html) => {
        get('wg-tiles').rows['.wg-tile'] = [...html.matchAll(/class="wg-tile" data-type="(\w+)"/g)].map(([, type]) => get('wg-tiles').own(Object.assign(new Part('.wg-tile'), { dataset: { type } })));
    };
    const context = vm.createContext({
        console: { error() {}, debug() {} }, performance, uiIcon: () => '', escapeHtmlSafe: String, formatPlannedTime: String, ADMIN_ONLY_PAGES: [], adminIdleMs: 0, innerHeight: 900, innerWidth: 1100,
        sessionStorage: { getItem: () => 'system_admin' }, matchMedia: () => ({ matches: !moves }), scrollBy(x, y) { p.scrolled += typeof x === 'object' ? x.top : y; }, ResizeObserver: class { observe() {} }, SVGElement: class {},
        setTimeout: (fn, ms = 0) => { timers.push({ fn, at: p.now + ms }); return timers.length; }, clearTimeout: (id) => { if (timers[id - 1]) timers[id - 1].fn = null; },
        setInterval: (fn, ms) => { p.round = fn; p.every = ms; return 1; }, clearInterval() {},
        requestAnimationFrame: (fn) => { p.frame = fn; return 1; }, cancelAnimationFrame() {},
        showPage: (key) => p.opened.push(key), openIncidentsPage: (id) => p.opened.push('incident ' + id), showFeedbackOfWeek: (word) => p.opened.push(`feedback of the week with "${word}"`), showNotification() {},
        document: { visibilityState: 'visible', addEventListener() {}, body: new Part('body'), querySelector: (sel) => (sel === '#wg-answer button' ? get('wg-answer').querySelector('button') : null),
            getElementById: get, createElement: (tag) => Object.assign(new Part(tag), { getContext: () => null }), get activeElement() { return page.focused || context.document.body; } },
        addEventListener: listen(windowOn),
        fetch: async (url, options = {}) => {
            if (options.method === 'PUT') { const sent = JSON.parse(options.body).layout; p.saved.push(sent.map((w) => w.type).join()); p.sizes.push(sent.map((w) => w.size).join()); return { ok: true, status: 200, json: async () => ({ success: true }) }; }
            p.asked.push(url);
            const body = url.endsWith('/layout') ? { layout, standard: LAYOUT, catalogue: { types: TYPES, groups: GROUPS } } : url.includes('server/status') ? p.kiosk
                : url.endsWith('/api/admin/dashboard') ? { stats: { feedbackToday: p.today, feedbackThisMonth: 100 + p.today } } : url.includes('incidents') ? { incidents: [] } : url.includes('alerts') ? { alerts: p.alerts } : null;
            return { ok: !!body, status: body ? 200 : 500, json: async () => ({ success: !!body, ...body }) };
        }
    });
    context.window = context;
    vm.runInContext(['dashboardPack.js', 'dashboardWidgets.js', 'dashboardBoard.js'].map(js).join('\n') + '\nthis.open = dashboardBoard.load; this.pack = dashboardPack;', context);
    await context.open();
    await settle();
    const board = get('wg-board'), widget = (type) => board.children.find((el) => el.dataset.type === type && el.isConnected), m = context.pack.metrics(width);
    const fire = (on, type, event) => { (on[type] || []).forEach((fn) => fn(event)); return event; };
    // the middle of a cell of the board
    const cell = (c, r = 0) => ({ x: c * (m.cell + context.pack.GAP) + m.cell / 2, y: r * (m.cell + context.pack.GAP) + m.cell / 2 });
    const paint = () => { if (p.frame) { const f = p.frame; p.frame = null; f(performance.now()); } };
    return Object.assign(p, {
        widget, cell, get, send, paint, tiles: get('wg-tiles'), board, pack: context.pack, metrics: m, message: get('wg-toast'),
        said: (type) => words(widget(type).querySelector('.wg-inner').innerHTML),
        spoken: () => get('wg-live').textContent,
        editing: () => board.marks.has('wg-editing'),
        focused: () => page.focused,
        menu: () => context.document.body.children.find((part) => part.className === 'wg-menu' && part.isConnected),
        tileButton: (type) => get('wg-tiles').rows['.wg-tile'].find((tile) => tile.dataset.type === type).querySelector('.wg-add'),
        // the timers that are due after ms
        pass(ms) { p.now += ms; for (const t of timers) if (t.fn && t.at <= p.now) { const fn = t.fn; t.fn = null; fn(); } },
        tick: async () => { p.round(); await settle(); },
        press: (id) => { const b = new Part(id); b.id = id; b.closest = () => b; fire(get('wg-head-actions').on, 'click', { target: b }); fire(get(id).on, 'click', { target: b }); },
        // Enter on a part of the page: it has the keyboard, and the browser makes a click of the key. A button of the header carries its id
        enter(part) { if (part.focus) part.focus(); if (!part.id && /^wg-/.test(part.name)) part.id = part.name; const click = part.closest; part.closest = (sel) => (sel === 'button' ? part : click.call(part, sel)); const event = send(part, 'click', { detail: 0 }); part.closest = click; return event; },
        key: (key, more = {}) => { const event = page.focused ? send(page.focused, 'keydown', { key, ...more }) : { key, preventDefault() { this.prevented = true; }, target: context.document.body, ...more }; return fire(windowOn, 'keydown', event); },
        down(type, at, pointerType = 'mouse', target = null) { fire(board.on, 'pointerdown', { preventDefault() {}, button: 0, target: target || widget(type), clientX: at.x, clientY: at.y, pointerId: 1, pointerType }); },
        move(at, pointerType = 'mouse') { fire(windowOn, 'pointermove', { clientX: at.x, clientY: at.y, pointerId: 1, pointerType, target: board }); paint(); },
        up(type, target) {
            fire(windowOn, 'pointerup', { type: 'pointerup', clientX: 0, clientY: 0, pointerId: 1, pointerType: 'mouse', target: widget(type) });
            fire(board.on, 'click', { target: target || widget(type), detail: 1 }); // the browser sends the click straight after it
            p.pass(0);
        }
    });
}

module.exports = { dashboard, Part, words, settle };
// <Jun Kai end>
