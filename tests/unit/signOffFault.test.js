// Owner: Role 3, Jun Kai.
// A fault that the sheet of a sign off names opens its incident file, and every way back leads to the same place in that sheet.
// The real scripts of the Maintenance page run here on a small stand in for the browser, with its history, its open dialog and
// its rules for the keyboard. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { memoryStore } = require('../../backend/features/aiops/incidents');
const { incidentRoutes } = require('./helpers/incidentPage');

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', `${name}.js`), 'utf8');
const MIN = 60000, T0 = Date.parse('2026-12-28T02:30:00Z'), NOW = T0 + 600 * MIN; // 10:30 am in Singapore
const iso = (ms) => new Date(ms).toISOString();
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const settle = async () => { for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const routes = incidentRoutes();

// A page of the admin in a browser. The elements know what holds them, so one that is hidden, closed or behind an open dialog
// takes no click and no keyboard, as in the browser
function browser(cards, { hash = '#maintenance' } = {}) {
    const p = { asks: [], hears: {}, keys: [], entries: [{ hash, state: null }], at: 0, plays: [], prints: 0, moved: [], late: [] };
    const doc = { visibilityState: 'visible', activeElement: null };
    const here = () => p.entries[p.at], ids = {};
    const chain = (e) => (e ? [e, ...chain(e.parentNode)] : []);
    const usable = (e) => { const up = chain(e), open = p.top(); return up.every((x) => !x.hidden && !x.inert && (x !== ids['mt-journey'] || x.open)) && (!open || up.includes(open)); };
    const child = (home, tag, text) => {
        const of = (name) => (new RegExp(` ${name}="([^"]*)"`).exec(tag) || [])[1];
        const e = { parentNode: home, tag, text, dataset: Object.fromEntries([...tag.matchAll(/ data-([a-z]+)="([^"]*)"/g)].map((m) => [m[1], m[2]])), href: of('href'), className: of('class') || '', style: {}, isConnected: true, disabled: / disabled/.test(tag),
            focus(options) { if (usable(e)) { doc.activeElement = e; e.how = options; } }, scrollIntoView(options) { p.moved.push(options.block); }, getAttribute: of,
            matches: (q) => q.split(',').some((one) => { const [, name, value] = /\[data-(\w+)(?:="(.*)")?\]/.exec(one) || []; return name ? name in e.dataset && (value === undefined || e.dataset[name] === value) : e.className.split(' ').includes(one.trim().slice(1)); }),
            closest: (q) => (q === 'details' ? { get open() { return new RegExp(`<details class="rf-steps" open><summary data-rf="${e.dataset.rf}"`).test(home.innerHTML); } } : e.matches(q) ? e : chain(home).find((x) => x.matches(q)) || null) };
        return e;
    };
    const make = (id, more) => {
        let html = '', kids = [];
        const hears = {}, names = new Set(), e = ids[id] = { id, parentNode: null, hidden: false, inert: false, dataset: {}, scrollTop: 0, offsetWidth: 500, clientWidth: 485, textContent: '', isConnected: true, hears, style: { setProperty() {} },
            classList: { add: (...n) => n.forEach((x) => names.add(x)), remove: (...n) => n.forEach((x) => names.delete(x)), contains: (n) => names.has(n), toggle(n, on) { names[on ? 'add' : 'delete'](n); } },
            addEventListener: (type, run) => (hears[type] ||= []).push(run), setAttribute() {}, getBoundingClientRect: () => ({ left: 900, right: 1400, top: 10, bottom: 890, width: 500, height: 880 }),
            matches: (q) => q.split(',').some((one) => one.trim() === '#' + id), closest: (q) => chain(e).find((x) => x.matches(q)) || null, contains: (x) => chain(x).includes(e), focus() { if (usable(e)) doc.activeElement = e; }, scrollIntoView() {},
            get innerHTML() { return html; }, set innerHTML(v) { if (kids.includes(doc.activeElement)) doc.activeElement = null; html = v; kids = [...v.matchAll(/(<(?:button|a|summary|h3|h4)\b[^>]*>)([^<]*)/g)].map((m) => child(e, m[1], m[2])); },
            kids: () => kids, querySelector: (q) => e.querySelectorAll(q)[0] || null,
            querySelectorAll: (q) => kids.concat(Object.values(ids).filter((x) => x !== e && chain(x).includes(e)).flatMap((x) => x.kids())).filter((x) => q.split(',').some((one) => x.matches(one.trim().split(' ').pop()))),
            append(x) { p.home = p.home || x.parentNode; if (chain(doc.activeElement).includes(x)) doc.activeElement = null; x.scrollTop = 0; x.parentNode = e; }, after(x) { if (chain(doc.activeElement).includes(x)) doc.activeElement = null; x.scrollTop = 0; x.parentNode = e.parentNode; p.homes = (p.homes || 0) + 1; }, ...more };
        return e;
    };
    for (const name of ['maintenance', 'dashboard']) make(name + '-page', { hidden: name === 'dashboard' }).classList.add('page');
    ids['maintenance-page'].classList.add('active');
    for (const id of ['mt-sign-list', 'mt-side', 'mt-band', 'mt-path', 'mt-steps', 'mt-fault', 'mt-shade', 'mt-file', 'mt-journey', 'mt-band-act', 'asset-range-alert']) make(id).parentNode = ids['maintenance-page'];
    for (const id of ['tag', 'title', 'sub', 'body', 'foot']) make('mt-f-' + id).parentNode = ids['mt-fault'];
    for (const id of ['mt-journey-in', 'mt-journey-say']) make(id).parentNode = ids['mt-journey'];
    for (const id of ['mt-file', 'mt-shade', 'mt-fault']) ids[id].hidden = true;
    const dialog = Object.assign(ids['mt-journey'], { open: false, showModal() { dialog.open = true; dialog.querySelector('.mt-x')?.focus(); }, close() { if (!dialog.open) return; dialog.open = false; if (chain(doc.activeElement).includes(dialog)) doc.activeElement = null; setImmediate(() => dialog.hears.close.forEach((run) => run())); } });
    p.other = null; // another dialog that is open on top
    p.top = () => p.other || (dialog.open ? dialog : null);
    const pages = () => [ids['maintenance-page'], ids['dashboard-page']];
    Object.assign(doc, { addEventListener: (type, run) => (p.hears[type] ||= []).push(run), removeEventListener() {}, body: make('body'), documentElement: make('html'), createElement: () => ({ setAttribute() {}, select() { p.selected = p.field.home.id; }, remove() {} }), execCommand: () => true,
        getElementById: (id) => ids[id] || (id === 'mt-journey-title' || id === 'mt-file-title' ? { textContent: '' } : null), querySelectorAll: (q) => (q === '.page' ? pages() : q.startsWith('dialog[open]') ? [dialog.open && dialog, p.other].filter(Boolean).map((e) => Object.assign(e, { getClientRects: () => [1] })) : []),
        querySelector: (q) => (q === '.page.active' ? pages().find((e) => e.classList.contains('active')) : q === 'dialog[open]' ? p.top() : q === '.notification' ? p.note : q.startsWith('#mt-journey ') ? ids['mt-journey-in'].querySelector(q.slice(12)) : null) });
    for (const id of ['body', 'mt-journey']) ids[id].appendChild = (x) => { x.home = ids[id]; p.field = x; };
    const change = async (to) => { const oldURL = 'http://x/admin' + here().hash; to(); await settle(); if ('http://x/admin' + here().hash !== oldURL) { const all = p.hears.hashchange; p.hears.hashchange = all.filter((x) => !x.once); for (const x of all) x.run({ oldURL }); } await settle(); };
    const push = (to, state = null) => { p.entries.splice(p.at + 1, Infinity, { hash: to, state }); p.at += 1; };
    const ctx = vm.createContext({
        console, document: doc, AbortController, CSS: { escape: String }, Element: class {}, setInterval() {}, clearTimeout() {}, setTimeout: () => 1, requestAnimationFrame() {}, cancelAnimationFrame() {}, scrollTo() {}, matchMedia: () => ({ matches: true }), EventSource: class { addEventListener() {} close() {} }, clock: { now: NOW },
        location: { origin: 'http://x', pathname: '/admin', search: '', get hash() { return here().hash; }, set hash(v) { p.late.push(change(() => push('#' + v.replace(/^#/, '')))); } },
        history: { get state() { return here().state; }, replaceState(state, title, url) { here().state = state && JSON.parse(JSON.stringify(state)); if (url) here().hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; }, pushState(state, title, url) { push(url ? url.slice(url.indexOf('#')) : here().hash, JSON.parse(JSON.stringify(state))); }, back() { p.late.push(new Promise((resolve) => setImmediate(resolve)).then(() => change(() => { p.at -= 1; }))); } },
        addEventListener: (type, run, options) => (p.hears[type] ||= []).push(type === 'hashchange' ? { run, once: !!(options && options.once) } : run), removeEventListener() {}, print: () => { p.prints += 1; p.printed = { home: ids['mt-file'].parentNode.id }; (p.hears.afterprint || []).splice(0).forEach((run) => run()); },
        event: undefined, navigation: { currentEntry: { get index() { return p.at; } } }, sessionStorage: { getItem: (k) => ({ loggedUser: 'staff', userRole: 'system_admin' })[k] || null }, localStorage: { getItem: () => null }, navigator: { clipboard: { writeText: async () => { throw new Error('no clipboard on http'); } } }, showNotification: (text) => { p.note = { text }; }, uiIcon: () => '',
        maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), maintenanceTwinPlan: { usual: () => null, signoffs: () => [], stages: () => ({ seen: new Map(), plays: [] }) }, MT_NODES: { kiosk: { name: 'Kiosk server', about: '' }, database: { name: 'Database', about: '' } }, mt: { failed: false, overview: { week: null, faults: [], wall: null }, health: [] },
        mtTwinSmaller() {}, mtPlayCan: () => true, mtPlayIncident: (id, at) => p.plays.push([String(id), at]), mtTwinCanReplay: () => true
    });
    ctx.window = ctx;
    const run = p.run = (code) => vm.runInContext(code, ctx);
    run('Date = class extends Date { constructor(...given) { super(...(given.length ? given : [clock.now])); } static now() { return clock.now; } };');
    run(read('analysis').slice(read('analysis').indexOf('function escapeHtml')).split('\n}')[0] + '\n} escapeHtmlSafe = escapeHtml;');
    for (const name of ['navigation', 'incidents', 'maintenanceVerdict', 'maintenanceImpact', 'maintenanceInvestigation', 'maintenanceIncidents', 'maintenancePlayback', 'signOffWords', 'signOffPast', 'maintenanceSubmissions', 'maintenanceSignOff', 'unsaved']) vm.runInContext(read(name), ctx, { filename: name + '.js' });
    ctx.fetched = (url, options) => new Promise((resolve, reject) => {
        const id = (/\/aiops\/incidents\/(\d+)$/.exec(url) || [])[1], send = async (data) => { resolve(JSON.parse(JSON.stringify({ success: true, ...data }))); await settle(); }, no = async (status) => { reject(Object.assign(new Error('x'), { status })); await settle(); };
        if (options && options.signal) options.signal.addEventListener('abort', () => reject(new Error('stopped')));
        const ask = { url: decodeURIComponent(url), send, no };
        p.asks.push(ask);
        if (p.hold && p.hold.test(url)) return;
        if (id) setImmediate(() => (cards[id] ? send(cards[id]) : no(404)));
        else if (/incident-file/.test(url)) setImmediate(() => no(500));
        else if (/\/twin\/signoff/.test(url)) setImmediate(() => send({ at: iso(NOW), kept_days: 30, saved_at: null, trace: p.trace, now: { email: p.email || { key: 'sent', ok: true, text: 'The mail server took it.' }, leaf: p.leaf || { key: 'on-tree', ok: true, text: 'On the tree.' } }, walls: { '2d': null, '3d': null }, display: '3d' }));
        else if (/\/twin\/around/.test(url)) setImmediate(() => send(p.around));
    });
    run('incidentsFetch = fetched; incidentsStatus = {}; incidentsLoadedAt = Date.now(); mtIncidentsRepaint = () => { document.getElementById("mt-fault").hidden = !mi.faultId; if (mi.faultId) miFaultView(document.getElementById("mt-fault")); };'
        + 'stopAssetPolling = loadMaintenance = startMaintenancePolling = loadIncidentsPage = startIncidentsPolling = loadDashboardData = () => {}; miBind(); rfBind();');
    Object.assign(p, { doc, ids, dialog, file: ids['mt-file'], inner: ids['mt-journey-in'], hash: () => here().hash, state: () => here().state, late: [] });
    const done = async () => { for (;;) { const all = p.late.splice(0); if (!all.length) break; await Promise.all(all); } await settle(); };
    p.follow = async (to) => { await change(() => push(to)); await done(); };
    p.move = async (by) => { await change(() => { p.at += by; }); await done(); };
    // the page is loaded again, with the history as it is
    p.reload = async () => { const q = browser(cards); Object.assign(q, { entries: p.entries.map((e) => ({ ...e })), at: p.at, trace: p.trace, around: p.around, leaf: p.leaf }); q.run('reopenAdminPageFromAddress()'); await settle(); return q; };
    p.find = (q) => [...ids['mt-journey-in'].kids(), ...p.file.kids(), ...ids['mt-f-foot'].kids(), ...ids['mt-f-body'].kids()].find((e) => e.matches(q) && usable(e)) || null;
    // a click of a person: only on what is on the screen, and a link is followed after everybody has heard the click
    p.press = async (q) => {
        const target = p.find(q);
        assert.ok(target, `${q} can be clicked`);
        for (const e of chain(target)) for (const type of ['pointerdown', 'click']) if (e.hears && e.hears[type] && type === 'pointerdown') e.hears[type].forEach((f) => f({ target, clientX: 1000, clientY: 200 }));
        target.focus();
        for (const e of chain(target)) if (e.hears && e.hears.click) e.hears.click.forEach((f) => f({ target, clientX: 1000, clientY: 200 }));
        if (target.href) await change(() => push(target.href.split('&amp;').join('&')));
        await done();
    };
    p.beside = async () => { for (const type of ['pointerdown', 'click']) dialog.hears[type].forEach((f) => f({ target: dialog, clientX: 60, clientY: 400 })); await done(); };
    // Escape as the browser does it: the page hears the key first. When it is not taken there, the open dialog is asked, but only when
    // somebody has pressed something since it opened (asks), and otherwise it closes at once
    p.escape = async (asks = true, repeat = false) => {
        const event = { key: 'Escape', repeat, target: doc.activeElement, defaultPrevented: false, preventDefault() { event.defaultPrevented = true; } };
        chain(doc.activeElement).forEach((e) => e.hears && e.hears.keydown && e.hears.keydown.forEach((f) => f(event)));
        (p.hears.keydown || []).forEach((f) => f(event));
        if (!event.defaultPrevented && dialog.open && !p.other) { let stay = false; if (asks) dialog.hears.cancel.forEach((f) => f({ preventDefault() { stay = true; } })); if (!stay) dialog.close(); }
        await done();
    };
    p.key = () => (doc.activeElement ? doc.activeElement.dataset.rf || doc.activeElement.dataset.act || doc.activeElement.id || 'x' : null);
    p.open = () => [...p.inner.innerHTML.matchAll(/<details class="rf-steps" open><summary data-rf="([\w-]+)"/g)].map((m) => m[1]);
    p.faults = () => p.inner.kids().filter((e) => /^fault-/.test(e.dataset.rf || ''));
    // what lies on the screen: the file over the sheet, the sheet, the panel of the page, or nothing of them
    p.seen = () => (usable(p.file) ? (dialog.open ? 'file over sheet' : 'file') : dialog.open ? 'sheet' : !ids['mt-fault'].hidden ? 'panel ' + p.run('mi.faultId') : 'page');
    return p;
}

// three incidents: 1 was open at the sign off and has ended, 2 came after it and is open, 3 was open and is open
async function world() {
    const store = memoryStore(), at = T0 + 75, cards = {}, list = [];
    const add = async (title, from, to, more) => {
        const id = await store.insert({ fingerprint: 'services:slow:' + title, detector: 'services', kind: 'slow', subject: 'database', severity: 'warn', title, explanation: '', evidence: {}, occurrences: 1, status: to === null ? 'open' : 'resolved', opened_at: iso(from), last_seen_at: iso(to || from), resolved_at: to === null ? null : iso(to), resolved_by: to === null ? null : 'auto', verdict: null });
        await store.addEvent(id, 'opened', {}, iso(from));
        if (to !== null) await store.addEvent(id, 'resolved', {}, iso(to));
        list.push({ id, detector: 'services', kind: 'slow', subject: 'database', openedAt: from, closedAt: to, lastSeen: null, stretches: [{ id, title, severity: 'warn', from, to, toldAt: from, endToldAt: to, answeredBy: null, how: to === null ? null : 'gone', marks: [], pauses: [], ...more }] });
        return id;
    };
    const clock = Date.now;
    Date.now = () => NOW;
    try {
        await add('Database slow: 640 ms', at - 20 * MIN, at + 20 * MIN);
        await add('Disk full soon', at + 10 * MIN, null, { began: at + 9 * MIN, good: null, by: at + 9 * MIN, last: null, during: false });
        await add('Mail login refused & <b>late</b>', at - 9 * MIN, null);
        for (const { id } of list) cards[id] = await routes.card(store, id);
    } finally { Date.now = clock; }
    const trace = { id: 9, feedback_id: 41, server: 'main', outcome: 'saved', received_at: iso(T0), committed_at: iso(T0 + 67), line_ms: 5, gate_ms: 2, save_ms: 60, reply_ms: 8, email_state: 'sent', email_ms: 3000, wall3d_at: null };
    const around = { at: NOW, id: 9, moment: { at, kind: 'answered' }, others: { before: { state: 'saved' }, after: { state: 'saved' } }, data: { from: at - 75 * MIN, to: at + 60 * MIN, health: [], walks: [], snaps: [], incidents: list, oldest: { database: 0, kiosk: 0, walk: 0, snap: 0 }, keptFrom: { faults: 0 }, stepTimes: true } };
    return { cards, trace, around };
}
// the sheet of that sign off, opened by its address on the page, with both past parts open and scrolled down
async function sheet(more = {}) {
    const w = await world(), p = Object.assign(browser(w.cards), { trace: w.trace, around: w.around }, more);
    await p.follow('#signoff=41');
    for (const key of ['part-after', 'part-then']) if (!p.open().includes(key)) { await p.press(`[data-rf="${key}"]`); p.run('rfPaintSheet()'); }
    p.inner.scrollTop = 480;
    return p;
}
const KEYS = { then: /^fault-then-1-/, after: /^fault-after-2-/ };
const keyOf = (p, re) => p.faults().map((e) => e.dataset.rf).find((k) => re.test(k));

test('every fault of both parts is a link with its name, and it names this sign off, the part and the incident', async () => {
    const p = await sheet(), faults = p.faults();
    assert.deepEqual(faults.filter((e) => /then/.test(e.dataset.rf)).map((e) => [e.href, e.text.replace(/\s/g, ' ')]), [['#signoff=41&amp;then=1', 'Database slow: 640 ms.'], ['#signoff=41&amp;then=3', 'Mail login refused &amp; &lt;b&gt;late&lt;/b&gt;.']]);
    assert.deepEqual(faults.filter((e) => /after/.test(e.dataset.rf)).map((e) => e.href), ['#signoff=41&amp;after=2', '#signoff=41&amp;after=1', '#signoff=41&amp;after=3']);
    for (const e of faults) assert.match(e.tag, /^<a class="ui-link" href="[^"]*" data-rf="[^"]*" title="Open the incident file">$/);
    assert.equal(new Set(faults.map((e) => e.dataset.rf)).size, faults.length, 'the keyboard finds each of them again after a repaint');
    assert.equal((p.inner.innerHTML.match(/<span><b>/g) || []).length, 0, 'no fault is left without its link');
});

test('a click opens the incident file over the sheet, and only from "Known at" it says that it tells what is known now', async () => {
    const p = await sheet(), entries = p.entries.length;
    await p.press(`[data-rf="${keyOf(p, KEYS.then)}"]`);
    assert.deepEqual([p.seen(), p.hash(), p.entries.length - entries, p.key(), p.inner.inert, p.ids['mt-shade'].hidden, p.dialog.classList.contains('is-still')], ['file over sheet', '#signoff=41&then=1', 1, 'close-file', true, true, true]);
    const NOT_THEN = 'This file tells what is known now, not what was known at that sign off.';
    assert.match(words(p.file.innerHTML), /^Back to the sign off Incident file Database slow: 640 ms 28 Dec 2026, .* This file tells what is known now, not what was known at that sign off\. What happened /);
    assert.match(p.file.innerHTML, /<div class="mt-file-meta">.*?<\/div><\/div><p class="mt-soft mt-file-ep mt-file-later">/, 'the line stands under the head of the file, and .mt-file > .mt-file-later gives it its room');
    // the file is drawn again while it is open: the keyboard stays on the X and does not go to the link before it
    p.run('mi.html = new WeakMap(); miPaintFile(); rfPaintSheet()');
    assert.deepEqual([p.key(), p.seen()], ['close-file', 'file over sheet']);
    await p.press('[data-act="back-file"]');
    await p.press(`[data-rf="${keyOf(p, KEYS.after)}"]`);
    assert.deepEqual([p.hash(), p.file.innerHTML.includes(NOT_THEN), /^Back to the sign off Incident file Disk full soon/.test(words(p.file.innerHTML))], ['#signoff=41&after=2', false, true]);
    // the file of today, opened on the page, is the one of before
    const q = browser((await world()).cards);
    q.run('miOpenFile(1)');
    await settle();
    assert.match(words(q.file.innerHTML), /^Incident file Database slow: 640 ms /);
    assert.deepEqual([q.seen(), q.file.innerHTML.includes(NOT_THEN), q.ids['mt-shade'].hidden, /^<div class="mt-file-head"><span class="mt-file-kicker">Incident file<\/span><button type="button" class="mt-x" data-act="close-file"/.test(q.file.innerHTML)], ['file', false, false, true]);
    q.run('document.querySelector = () => null; miAct({ target: document.getElementById("mt-file").querySelector(".mt-x") })');
    assert.deepEqual([q.seen(), q.hash()], ['page', '#maintenance'], 'and it closes as before');
});

const WAYS = { 'the link': (p) => p.press('[data-act="back-file"]'), 'the X': (p) => p.press('[data-act="close-file"]'), Escape: (p) => p.escape(), 'a click beside it': (p) => p.beside(), 'the Back key': (p) => p.move(-1) };
test('every way back leads to the same fault at the same place, also the second time', async () => {
    for (const [way, back] of Object.entries(WAYS)) {
        const p = await sheet(), entries = p.entries.length;
        for (const re of [KEYS.then, KEYS.after, KEYS.after]) {
            const key = keyOf(p, re);
            await p.press(`[data-rf="${key}"]`);
            p.run('rfPaintSheet()'); // the paint of every second goes on under the file
            await back(p);
            assert.deepEqual([way, p.seen(), p.hash(), p.key(), p.inner.scrollTop, p.open()], [way, 'sheet', '#signoff=41', key, 480, ['part-then', 'part-after']]);
            assert.deepEqual([p.inner.inert, p.file.hidden, p.file.parentNode.id, p.doc.activeElement.how.preventScroll, p.moved.at(-1)], [false, true, 'maintenance-page', true, 'nearest']);
        }
        assert.equal(p.entries.length - entries, 1, 'the history does not grow with every look');
        await p.escape();
        assert.deepEqual([p.seen(), p.hash()], ['page', '#maintenance'], 'the next Escape closes the sheet');
    }
});

test('Escape closes only the file, also when the browser would close the dialog by itself, and not under another window', async () => {
    const p = await sheet();
    await p.press(`[data-rf="${keyOf(p, KEYS.then)}"]`);
    p.other = { id: 'incidents-approve' };
    await p.escape();
    assert.equal(p.run('mi.fileId'), '1', 'the window on top has the key');
    p.other = null;
    p.run('rfEscape({ key: "Escape", defaultPrevented: true, preventDefault() {} }); rfEscape({ key: "Tab", preventDefault() {} })');
    assert.equal(p.run('rf.over.left'), undefined, 'a key that something else took, and another key');
    await p.escape(false);
    assert.deepEqual([p.seen(), p.key()], ['sheet', keyOf(p, KEYS.then)]);
    await p.press(`[data-rf="${keyOf(p, KEYS.then)}"]`);
    // two presses before the browser has gone back: only one step
    const { at } = p;
    p.run('rfOverClose(); rfOverClose()');
    await p.escape();
    assert.deepEqual([p.seen(), p.hash(), at - p.at], ['sheet', '#signoff=41', 1]);
    await p.escape();
    await settle();
    assert.deepEqual([p.seen(), p.dialog.classList.contains('is-still')], ['page', false], 'the next sheet slides in as always');
});

test('a refresh shows the file again, and the way back still knows the place', async () => {
    for (const [way, back] of Object.entries(WAYS)) {
        const p = await sheet(), key = keyOf(p, KEYS.after);
        await p.press(`[data-rf="${key}"]`);
        const q = await p.reload();
        assert.deepEqual([way, q.seen(), q.hash(), q.key()], [way, 'file over sheet', '#signoff=41&after=2', 'close-file']);
        assert.match(words(q.file.innerHTML), /^Back to the sign off Incident file Disk full soon/);
        assert.deepEqual([/What was known then/.test(p.ids['mt-journey-say'].textContent), /What was known then/.test(q.ids['mt-journey-say'].textContent)], [true, false], 'nothing is read out about the sheet under the file');
        await back(q);
        assert.deepEqual([way, q.seen(), q.hash(), q.key(), q.inner.scrollTop, q.open()], [way, 'sheet', '#signoff=41', key, 480, ['part-then', 'part-after']]);
        assert.equal(q.at, p.at - 1, 'one step back in the history, as in the page before the refresh');
    }
});

test('the address opened directly shows the file over its sheet, and the way back stays on this page', async () => {
    const w = await world();
    for (const [part, id, re] of [['after', 2, KEYS.after], ['then', 1, KEYS.then]]) {
        const p = Object.assign(browser(w.cards, { hash: `#signoff=41&${part}=${id}` }), { trace: w.trace, around: w.around });
        p.run('reopenAdminPageFromAddress()');
        await settle();
        assert.deepEqual([p.seen(), p.hash(), p.asks.filter((a) => /signoff/.test(a.url)).map((a) => a.url)[0]], ['file over sheet', `#signoff=41&${part}=${id}`, '/api/admin/twin/signoff?of=41']);
        await p.escape(false);
        assert.deepEqual([p.seen(), p.hash(), p.key(), p.open(), p.at, p.entries.length], ['sheet', '#signoff=41', keyOf(p, re), ['part-' + part], 0, 1]);
        assert.deepEqual(p.moved, ['center'], 'its line comes on the screen');
        await p.escape();
        assert.deepEqual([p.seen(), p.hash()], ['page', '#maintenance']);
    }
    // from another page of the admin: closing the sheet goes back there, as from a link without an incident
    const q = Object.assign(browser(w.cards, { hash: '#dashboard' }), { trace: w.trace, around: w.around });
    q.run('showPage("dashboard")');
    await q.follow('#signoff=41&then=1');
    await q.escape();
    await q.escape();
    assert.deepEqual([q.at, q.dialog.open], [0, false]);
    await q.follow('#signoff=41');
    if (!q.open().includes('part-then')) await q.press('[data-rf="part-then"]');
    q.run('rfPaintSheet()');
    await q.press(`[data-rf="${keyOf(q, KEYS.then)}"]`);
    await q.escape();
    await q.escape();
    assert.deepEqual([q.at, q.hash(), q.dialog.open], [0, '', false], 'the dashboard, also after a look at a fault');
    // what is no incident is no address of one
    for (const link of ['41&then=', '41&then=x', '41&since=1', '41&then=12345678901']) assert.deepEqual(JSON.parse(JSON.stringify(q.run(`rfParts(${JSON.stringify(link)})`))), { key: link });
});

test('an address of a fault that the sheet does not name still opens it, and leads back to the sheet', async () => {
    const w = await world(), p = Object.assign(browser(w.cards, { hash: '#signoff=41&then=2' }), { trace: w.trace, around: w.around });
    p.run('reopenAdminPageFromAddress()');
    await settle();
    assert.equal(p.seen(), 'file over sheet');
    await p.press('[data-act="back-file"]');
    assert.deepEqual([p.seen(), p.key(), p.open()], ['sheet', 'close', []]);
});

test('Forward opens the file again, and the way back finds the sign off also when the step before is another page by now', async () => {
    const p = await sheet(), key = keyOf(p, KEYS.then);
    await p.press(`[data-rf="${key}"]`);
    await p.escape();
    await p.move(1);
    assert.deepEqual([p.seen(), p.hash(), p.key()], ['file over sheet', '#signoff=41&then=1', 'close-file']);
    await p.escape();
    await p.escape();
    assert.deepEqual([p.seen(), p.hash()], ['page', '#maintenance']);
    await p.move(1);
    assert.equal(p.seen(), 'file over sheet');
    await p.press('[data-act="back-file"]');
    assert.deepEqual([p.seen(), p.hash(), p.key(), p.open()], ['sheet', '#signoff=41', key, ['part-then']]);
    // pressed while the sheet is still fading out: it is opened anew, and does not go away with the file
    const asked = () => p.asks.filter((a) => /signoff/.test(a.url)).length, before = asked();
    p.dialog.classList.add('is-closing');
    await p.follow('#signoff=41&then=1');
    assert.deepEqual([asked() - before, p.dialog.classList.contains('is-closing'), p.seen()], [1, false, 'file over sheet']);
    // and from the list of "Find a sign off", which has no journey open but still knows the last one
    await p.escape();
    p.run('rf.openId = null');
    await p.follow('#signoff=41&then=1');
    assert.deepEqual([asked() - before, p.seen()], [2, 'file over sheet']);
});

test('from the file on to the fault panel, and back from there to the fault in the sheet', async () => {
    const back = (p) => /^<div class="mt-foot-links"><button type="button" class="ui-link" data-act="to-signoff" data-key="41">Back to the sign off<\/button><button type="button" class="ui-link" data-act="file">/.test(p.ids['mt-f-foot'].innerHTML);
    const p = await sheet(), key = keyOf(p, KEYS.after);
    await p.press(`[data-rf="${key}"]`);
    await p.press('[data-act="to-panel"]');
    assert.deepEqual([p.seen(), p.hash(), p.file.parentNode.id, p.inner.inert, back(p), p.dialog.open], ['panel 2', '#incident=2', 'maintenance-page', false, true, false]);
    // another fault on the page was not opened from the sign off
    p.run('miShowFault(1)');
    await settle();
    assert.equal(p.ids['mt-f-foot'].innerHTML.includes('Back to the sign off'), false);
    p.run('miShowFault(2)');
    const q = await p.reload();
    assert.deepEqual([q.seen(), back(q), q.hash()], ['panel 2', true, '#incident=2'], 'also after a refresh, and after the next one');
    for (const page of [q, p]) {
        await page.press('[data-act="to-signoff"]');
        assert.deepEqual([page.seen(), page.hash(), page.key(), page.inner.scrollTop, page.open()], ['sheet', '#signoff=41', key, 480, ['part-then', 'part-after']]);
    }
    // left with the Back key the way is used too: the same incident opened from the list of the page later has no sign off behind it
    await p.press(`[data-rf="${key}"]`);
    await p.press('[data-act="to-panel"]');
    assert.equal(back(p), true);
    await p.move(-1);
    assert.deepEqual([p.seen(), p.key()], ['sheet', key]);
    await p.escape();
    p.run('miShowFault(2)');
    await settle();
    assert.deepEqual([p.seen(), p.ids['mt-f-foot'].innerHTML.includes('Back to the sign off')], ['panel 2', false]);
    // an incident link that somebody copied has no sign off behind it
    const r = browser((await world()).cards, { hash: '#incident=2' });
    r.run('reopenAdminPageFromAddress()');
    await settle();
    assert.deepEqual([r.seen(), r.ids['mt-f-foot'].innerHTML.includes('Back to the sign off')], ['panel 2', false]);
    // from an address that was opened directly there is no step of the sign off yet, so it gets one
    const w = await world(), d = Object.assign(browser(w.cards, { hash: '#signoff=41&after=2' }), { trace: w.trace, around: w.around });
    d.run('reopenAdminPageFromAddress()');
    await settle();
    await d.press('[data-act="to-panel"]');
    assert.deepEqual([d.seen(), d.entries.map((e) => e.hash)], ['panel 2', ['#signoff=41', '#incident=2']]);
    await d.move(-1);
    assert.deepEqual([d.seen(), d.key()], ['sheet', keyOf(d, KEYS.after)]);
});

test('a button at the top and one on the line of the leaf: the keyboard stays on its own one, and Back leads to it', async () => {
    const p = await sheet({ leaf: { key: 'wall-away', ok: false, text: 'No wall is asking for its leaves now.' } });
    p.email = { key: 'failed', ok: false, text: 'It did not go out.', again: true, why: 'address', next: 'Look at the address.' };
    p.run('mt.overview.wall = { incidentId: 2 }; rfAsk(rfLink(rf.openTrace), "quiet")');
    await settle();
    assert.deepEqual(['go', 'go-leaf'].map((key) => p.find(`[data-rf="${key}"]`).dataset.to), ['feedback-data', 'fault']);
    p.find('[data-rf="go-leaf"]').focus();
    p.run('rf.now.leaf.text += " Read again."; rfPaintSheet()');
    assert.equal(p.key(), 'go-leaf');
    await p.press('[data-rf="go-leaf"]');
    assert.equal(p.seen(), 'panel 2');
    await p.press('[data-act="to-signoff"]');
    assert.deepEqual([p.seen(), p.key()], ['sheet', 'go-leaf']);
});

test('"See how to fix the wall" is a step of its own, and leads back to that button', async () => {
    const p = await sheet({ leaf: { key: 'wall-away', ok: false, text: 'No wall is asking for its leaves now.' } });
    p.run('mt.overview.wall = { incidentId: 2 }; rfPaintSheet()');
    const at = p.at;
    await p.press('[data-rf="go"]');
    assert.deepEqual([p.seen(), p.hash(), p.at - at, p.entries[at].hash], ['panel 2', '#incident=2', 1, '#signoff=41']);
    await p.press('[data-act="to-signoff"]');
    assert.deepEqual([p.seen(), p.hash(), p.key(), p.inner.scrollTop], ['sheet', '#signoff=41', 'go', 480]);
    // Forward to the panel, and back once more
    await p.move(1);
    assert.equal(p.seen(), 'panel 2');
    await p.move(-1);
    assert.deepEqual([p.seen(), p.key(), p.inner.scrollTop, p.open()], ['sheet', 'go', 480, ['part-then', 'part-after']]);
    // one part folded, and an answer about the parts that takes longer than the journey
    await p.press('[data-rf="part-after"]');
    p.inner.scrollTop = 120;
    await p.press('[data-rf="go"]');
    assert.equal(p.run('unsavedStep'), p.at, 'Stay on a page with typed settings counts its steps from here');
    p.hold = /around/;
    await p.move(-1);
    assert.deepEqual([p.seen(), p.key()], ['sheet', 'close']);
    await p.asks.filter((a) => /around/.test(a.url)).at(-1).send(p.around);
    assert.deepEqual([p.key(), p.inner.scrollTop, p.open()], ['go', 120, ['part-then']]);
});

test('the way back holds when the sheet was read anew: parts that failed first, and another sheet in between', async () => {
    const p = await sheet(), key = keyOf(p, KEYS.after);
    await p.press('[data-rf="steps"]');
    p.run('rfPaintSheet()');
    p.inner.scrollTop = 480;
    await p.press(`[data-rf="${key}"]`);
    const q = await p.reload();
    await q.escape();
    assert.deepEqual([q.key(), q.inner.scrollTop, q.open()], [key, 480, ['steps', 'part-then', 'part-after']]);
    // the parts could not be read: nothing is lost while somebody presses "Try again"
    const r = browser((await world()).cards);
    Object.assign(r, { entries: p.entries.map((e) => ({ ...e })), at: p.at, trace: p.trace, around: p.around, hold: /around/ });
    r.run('reopenAdminPageFromAddress()');
    await settle();
    await r.escape();
    const last = () => r.asks.filter((a) => /around/.test(a.url)).at(-1);
    await last().no(500);
    assert.deepEqual([r.seen(), r.key()], ['sheet', 'close']);
    r.run('clock.now += 600');
    await r.press('[data-rf="past-again"]');
    r.dialog.hears.pointerdown.forEach((f) => f({ target: r.dialog, clientX: 1000, clientY: 200 }));
    await last().send(p.around);
    assert.deepEqual([r.key(), r.inner.scrollTop, r.open()], [key, 480, ['steps', 'part-then', 'part-after']]);
    // the panel was drawn with the way back, and then another sign off was looked at
    await r.press(`[data-rf="${key}"]`);
    await r.press('[data-act="to-panel"]');
    r.hold = null;
    r.run(`rfShow('10', ${JSON.stringify({ ...p.trace, id: 10, feedback_id: 42 })}, 'row', '42')`);
    await r.escape();
    r.run('mtIncidentsRepaint()');
    assert.deepEqual([r.seen(), r.hash()], ['panel 2', '#maintenance']);
    await r.press('[data-act="to-signoff"]');
    assert.deepEqual([r.seen(), r.hash(), r.key(), r.open()], ['sheet', '#signoff=41', key, ['part-after']]);
    // the panel under the sheet still shows the link until its next paint, and it still leads there
    await r.escape();
    await r.press('[data-act="to-signoff"]');
    assert.deepEqual([r.seen(), r.hash()], ['sheet', '#signoff=41']);
    // used once: the same panel opened from the list of the page has no sign off behind it
    await r.escape();
    r.run('miShowFault(2)');
    await settle();
    assert.equal(r.ids['mt-f-foot'].innerHTML.includes('Back to the sign off'), false);
    // another sign off that is opened by its address over the panel leaves the way back alone, the same one ends it
    const after = async (other) => {
        r.run('location.hash = "#signoff=41&after=2"');
        await settle();
        await r.press('[data-act="to-panel"]');
        r.run(`location.hash = '#signoff=${other}'`);
        await settle();
        const on = r.run('rf.key');
        await r.escape();
        r.run('mtIncidentsRepaint()');
        return [on, r.seen(), r.ids['mt-f-foot'].innerHTML.includes('Back to the sign off')];
    };
    assert.deepEqual([await after(42), await after(41)], [['42', 'panel 2', true], ['41', 'panel 2', false]]);
    // the button about the wall needs no past part: it has the keyboard also when they could not be read, and "Try again" opens the same folds
    const w = await sheet({ leaf: { key: 'wall-away', ok: false, text: 'No wall is asking for its leaves now.' } });
    w.run('mt.overview.wall = { incidentId: 2 }; rfPaintSheet()');
    await w.press('[data-rf="steps"]');
    await w.press('[data-rf="part-then"]');
    w.run('rfPaintSheet()');
    w.inner.scrollTop = 60;
    await w.press('[data-rf="go"]');
    w.hold = /around/;
    await w.move(-1);
    const ask = () => w.asks.filter((a) => /around/.test(a.url)).at(-1);
    await ask().no(500);
    assert.deepEqual([w.key(), w.inner.scrollTop, w.open()], ['go', 60, ['steps']]);
    await w.press('[data-rf="past-again"]');
    await ask().send(w.around);
    assert.deepEqual([w.key(), w.open()], ['part-then', ['steps', 'part-after']], 'the keyboard goes on from what came in place of the button');
    // the wall works again meanwhile, so its button is gone: the folds and the place are as before
    await w.press('[data-rf="go"]');
    w.leaf = undefined;
    w.hold = null;
    await w.move(-1);
    assert.deepEqual([w.key(), w.inner.scrollTop, w.open(), w.run('rf.place')], ['close', 60, ['steps', 'part-after'], null]);
    // from its panel over another sheet, and back to that button at the same place
    w.leaf = { key: 'wall-away', ok: false, text: 'No wall is asking for its leaves now.' };
    w.run('rf.now = { ...rf.now, leaf: { key: "wall-away", ok: false, text: "No wall." } }; rfPaintSheet()');
    await w.press('[data-rf="go"]');
    w.run(`rfShow('10', ${JSON.stringify({ ...p.trace, id: 10, feedback_id: 42 })}, 'row', '42')`);
    await w.escape();
    await w.press('[data-act="to-signoff"]');
    assert.deepEqual([w.seen(), w.hash(), w.key(), w.inner.scrollTop, w.open()], ['sheet', '#signoff=41', 'go', 60, ['steps', 'part-after']]);
});

test('the keyboard stays on a fault when the parts are read again, and each line of the same fault has its own way back', async () => {
    const p = await sheet(), open = 'fault-after-3-0', { data } = p.around;
    await p.press(`[data-rf="${open}"]`);
    await p.escape();
    assert.equal(p.key(), open);
    // the hour is still running, so the line of a fault that is open has the time of the newest reading
    const asked = () => p.asks.filter((a) => /around/.test(a.url)).length, before = asked(), was = p.inner.innerHTML;
    p.around = { ...p.around, data: { ...data, to: data.to - 5 * MIN } };
    p.run('rf.past.asked = 0; rfPaintSheet()');
    await settle();
    assert.deepEqual([asked() - before, p.inner.innerHTML === was, p.key(), p.inner.scrollTop], [1, false, open, 480]);
    // closed and opened again within the hour: two lines, one incident
    const twice = data.incidents.map((inc) => (inc.id === 2 ? { ...inc, stretches: [{ ...inc.stretches[0], to: data.from + 95 * MIN, endToldAt: data.from + 95 * MIN, how: 'gone' }, { ...inc.stretches[0], from: data.from + 110 * MIN, toldAt: data.from + 110 * MIN }] } : inc));
    const q = await sheet({ around: { ...p.around, data: { ...data, incidents: twice } } });
    const keys = q.faults().map((e) => e.dataset.rf).filter((k) => /after-2-/.test(k));
    assert.deepEqual(keys, ['fault-after-2-0', 'fault-after-2-1']);
    await q.press(`[data-rf="${keys[1]}"]`);
    await q.escape();
    assert.equal(q.key(), keys[1]);
});

test('a double click on a way back closes only the file, and a held Escape too', async () => {
    const click = async (p, target, x, detail) => { for (const type of ['pointerdown', 'click']) p.dialog.hears[type].forEach((f) => f({ target, detail, clientX: x, clientY: 30 })); await settle(); };
    for (const [act, second] of [['close-file', (p) => [p.find('[data-rf="close"]'), 1380]], ['back-file', (p) => [p.dialog, 800]]]) {
        const p = await sheet();
        await p.press(`[data-rf="${keyOf(p, KEYS.then)}"]`);
        await p.press(`[data-act="${act}"]`);
        await click(p, ...second(p), 2);
        await click(p, ...second(p), 1);
        assert.deepEqual([act, p.seen(), p.key()], [act, 'sheet', keyOf(p, KEYS.then)]);
        const taken = () => { let no = false; p.dialog.hears.mousedown.forEach((f) => f({ target: p.dialog, preventDefault() { no = true; } })); return no; };
        assert.equal(taken(), true, 'the browser does not take the keyboard to where the second press was');
        p.run('clock.now += 600');
        assert.equal(taken(), false);
        await click(p, ...second(p), 1);
        assert.deepEqual([act, p.seen()], [act, 'page'], 'a click of its own closes the sheet as before');
    }
    // the panel: the second press comes while the sheet is still being read, and the place is not forgotten for it
    const f = await sheet(), key = keyOf(f, KEYS.after);
    await f.press(`[data-rf="${key}"]`);
    await f.press('[data-act="to-panel"]');
    f.hold = /around/;
    await f.press('[data-act="to-signoff"]');
    await click(f, f.dialog, 800, 2);
    await f.asks.filter((a) => /around/.test(a.url)).at(-1).send(f.around);
    assert.deepEqual([f.seen(), f.key(), f.inner.scrollTop], ['sheet', key, 480]);
    // an address that was opened directly goes back without a step in the history
    const w = await world(), d = Object.assign(browser(w.cards, { hash: '#signoff=41&after=2' }), { trace: w.trace, around: w.around });
    d.run('reopenAdminPageFromAddress()');
    await settle();
    d.run('clock.now += 600');
    await d.press('[data-act="back-file"]');
    await click(d, d.dialog, 800, 2);
    assert.equal(d.seen(), 'sheet');
    // the X pressed with the keyboard has no second press
    const p = await sheet();
    await p.press(`[data-rf="${keyOf(p, KEYS.then)}"]`);
    await p.press('[data-act="close-file"]');
    await click(p, p.find('[data-rf="close"]'), 0, 0);
    assert.equal(p.seen(), 'page');
    const q = await sheet();
    await q.press(`[data-rf="${keyOf(q, KEYS.then)}"]`);
    await q.escape();
    await q.escape(true, true);
    assert.equal(q.seen(), 'sheet');
    await q.escape();
    assert.equal(q.seen(), 'page');
    q.run('rfEscape({ key: "Escape", repeat: true, preventDefault() { taken = true; } })');
    assert.equal(q.run('typeof taken'), 'undefined', 'without a sheet the key is not taken from anything else');
});

test('"Show in the live twin" in the file goes to the playback, and Back comes to the sign off', async () => {
    const p = await sheet(), key = keyOf(p, KEYS.then);
    await p.press(`[data-rf="${key}"]`);
    await p.press('[data-act="twin"]');
    assert.deepEqual([p.seen(), p.hash(), p.plays.map(([id]) => id), p.dialog.open, p.file.parentNode.id], ['page', '#maintenance', ['1'], false, 'maintenance-page']);
    await p.move(-1);
    assert.deepEqual([p.seen(), p.key(), p.inner.scrollTop], ['sheet', key, 480]);
});

test('an incident that is gone, not read, or still being read has its own sentence and the way back, never an empty file', async () => {
    const says = async (how) => { const p = await sheet(); await how(p); await p.press(`[data-rf="${keyOf(p, KEYS.then)}"]`); return p; };
    const gone = await says((p) => { p.hold = /incidents\/1$/; }), ask = () => gone.asks.filter((a) => /incidents\/1$/.test(a.url)).at(-1);
    assert.equal(words(gone.file.innerHTML), 'Back to the sign off Incident file Incident #1 Reading the incident file.');
    await ask().no(404);
    assert.equal(words(gone.file.innerHTML), 'Back to the sign off Incident file Incident #1 This incident could not be found. It may have been removed.');
    await gone.press('[data-act="back-file"]');
    assert.deepEqual([gone.seen(), gone.key()], ['sheet', keyOf(gone, KEYS.then)]);
    const lost = await says((p) => { p.hold = /incidents\/1$/; });
    await lost.asks.filter((a) => /incidents\/1$/.test(a.url)).at(-1).no(500);
    assert.equal(words(lost.file.innerHTML), 'Back to the sign off Incident file Incident #1 This incident could not be read.');
    // it is asked again the next time, and an answer that comes after the file was closed opens nothing
    await lost.escape();
    await lost.press(`[data-rf="${keyOf(lost, KEYS.then)}"]`);
    await lost.escape();
    await lost.asks.filter((a) => /incidents\/1$/.test(a.url)).at(-1).send(gone.cards || (await world()).cards[1]);
    assert.equal(lost.seen(), 'sheet');
});

test('somebody who goes on in the sheet before its lines are there is not moved', async () => {
    const p = await sheet();
    await p.press(`[data-rf="${keyOf(p, KEYS.after)}"]`);
    const slow = async () => { const q = browser((await world()).cards); Object.assign(q, { entries: p.entries.map((e) => ({ ...e })), at: p.at, trace: p.trace, around: p.around, hold: /around/ }); q.run('reopenAdminPageFromAddress()'); await settle(); await q.escape(); return q; };
    const waits = await slow(), goes = await slow(), next = await slow(), turns = await slow();
    turns.dialog.hears.wheel.forEach((f) => f({}));
    assert.deepEqual([waits.key(), goes.key()], ['close', 'close'], 'until then the keyboard is on the X of the sheet');
    goes.run('clock.now += 600');
    await goes.press('[data-rf="steps"]');
    for (const q of [waits, goes, turns]) await q.asks.filter((a) => /around/.test(a.url)).at(-1).send(p.around);
    assert.deepEqual([waits.key(), waits.inner.scrollTop], [keyOf(waits, KEYS.after), 480]);
    assert.deepEqual([goes.key(), goes.inner.scrollTop], ['steps', 0]);
    assert.deepEqual([turns.key(), turns.inner.scrollTop], ['close', 0], 'the wheel right after the file has closed counts too');
    // and the sheet that is opened next, from its row, starts at its top with its folds closed
    await next.follow('#maintenance');
    next.trace = p.trace;
    next.run(`rfShow('9', ${JSON.stringify(p.trace)}, 'row', '41')`);
    await settle();
    await next.asks.filter((a) => /around/.test(a.url)).at(-1).send(p.around);
    assert.deepEqual([next.seen(), next.key(), next.inner.scrollTop, next.open()], ['sheet', 'close', 0, []]);
});

test('another address, another page and the end of the session close the file with its sheet', async () => {
    for (const how of [(p) => p.follow('#dashboard'), (p) => p.follow('#maintenance'), (p) => { p.run('sessionStorage.getItem = () => null; rfTick()'); return settle(); }]) {
        const p = await sheet();
        await p.press(`[data-rf="${keyOf(p, KEYS.then)}"]`);
        await how(p);
        assert.deepEqual([p.dialog.open, p.file.hidden, p.file.parentNode.id, p.run('mi.fileId'), p.run('rf.over'), p.inner.inert], [false, true, 'maintenance-page', null, null, false]);
    }
    const p = await sheet();
    await p.press(`[data-rf="${keyOf(p, KEYS.then)}"]`);
    const q = await sheet();
    await q.press(`[data-rf="${keyOf(q, KEYS.then)}"]`);
    q.run('rfLeave(); miOpenFile(2)');
    await settle();
    assert.deepEqual([q.seen(), q.run('mi.fileId')], ['file', '2'], 'a file that is opened on the page at the same moment stays');
    p.trace = { ...p.trace, id: 10, feedback_id: 42 };
    await p.follow('#signoff=42');
    assert.deepEqual([p.seen(), p.run('rf.key'), p.inner.inert, p.file.parentNode.id], ['sheet', '42', false, 'maintenance-page']);
});

test('the report is printed from the page as always, and the copied link is told in the open window', async () => {
    const p = await sheet();
    await p.press(`[data-rf="${keyOf(p, KEYS.then)}"]`);
    p.file.scrollTop = 300;
    p.run('miPrint()');
    assert.deepEqual([p.prints, p.printed.home, p.seen(), p.file.scrollTop, p.key()], [1, 'maintenance-page', 'file over sheet', 300, 'print']);
    // left while it still prints
    const q = await sheet();
    await q.press(`[data-rf="${keyOf(q, KEYS.then)}"]`);
    q.run('print = () => {}; miPrint(); rfLeave()');
    q.hears.afterprint.splice(0).forEach((run) => run());
    await settle();
    assert.deepEqual([q.file.parentNode.id, q.seen()], ['maintenance-page', 'page']);
    await p.press('[data-act="to-incidents"]');
    await settle();
    assert.deepEqual([p.selected, p.note.text, p.note.parentNode && p.note.parentNode.id], ['mt-journey', 'Incident link copied', 'mt-journey']);
    const { css, pageStyle } = require('./helpers/pageStyle');
    assert.match(css, /html\.mt-print-file #mt-file :is\(\.mt-x, \.mt-file-back, \.mt-file-later\)[^{]*\{ display: none !important; \}/, 'the way back and the line about the sign off are not on the paper');
    const wide = pageStyle(['.rf-past a.ui-link:not(:hover)', '.mt-file > .mt-file-later'])(1440);
    assert.equal(wide('.mt-file > .mt-file-later', 'margin'), '9px 0 0');
    assert.equal(wide('.rf-past a.ui-link:not(:hover)', 'text-decoration'), 'none');
    assert.match(css, /\.rf-sheet > \.mt-file \{ animation-name: mt-over; \}[^@]*@keyframes mt-over \{ from \{ transform: translateX\(40px\); \} \}/, 'the words under it never show through');
    assert.match(css, /dialog\.rf-sheet\.is-still:not\(\.is-closing\) \{ animation: none; \}/);
});
// <Jun Kai end>
