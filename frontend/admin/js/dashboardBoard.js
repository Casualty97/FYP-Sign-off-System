// Owner: Role 3, Jun Kai.
// The Dashboard board: the widgets an admin put on the Dashboard, placed by script so that they can be dragged,
// resized, added and removed. The layout belongs to the signed in admin and is kept on the server
// (GET and PUT /api/admin/dashboard/layout). What a widget shows is dashboardWidgets.js, where it goes is
// dashboardPack.js. No library: every widget is moved with a transform and a small spring, so a move can be caught
// and changed half way.
// <Jun Kai start>
const dashboardBoard = (function () {
    'use strict';
    const P = dashboardPack, W = dashboardWidgets;
    const GAP = P.GAP, SIZES = P.SIZES;
    const SIZE_NAME = { S: 'Small', M: 'Medium', L: 'Large', XL: 'Extra large' };
    const KEYS = ['x', 'y', 'w', 'h', 's', 'o'];
    const LAYOUT_URL = '/api/admin/dashboard/layout';
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const esc = (value) => escapeHtmlSafe(value);
    const icon = (name, size) => uiIcon(name, size || 16);

    const page = document.getElementById('dashboard-page'), board = document.getElementById('wg-board');
    const head = document.getElementById('wg-head-actions'), sub = document.getElementById('dashboard-updated');
    const empty = document.getElementById('wg-empty'), failed = document.getElementById('wg-error');
    const gallery = document.getElementById('wg-gallery'), tiles = document.getElementById('wg-tiles');
    const cats = document.getElementById('wg-cats'), search = document.getElementById('wg-search');
    const toastEl = document.getElementById('wg-toast'), moveEl = document.getElementById('wg-move'), spoken = document.getElementById('wg-live');

    // ---------- state ----------
    const live = new Map();   // widget id -> its element, its springs and its place
    let items = [];           // the widgets on the board in the admin's order: { id, type, size, range }
    let types = Object.create(null); // type -> { name, group, sizes, defaultSize }: the server's list, for the types this page can draw
    let groups = [], standard = [];
    let ready = false, editing = false, galleryOpen = false, entered = false;
    let uid = 1, updated = '';
    const fresh = (type, size) => ({ id: 'w' + uid++, type: type, size: size || types[type].defaultSize });
    // a layout as the server sends it, with only what this page can draw
    function fromSaved(list) {
        const seen = new Set(), kept = [];
        (Array.isArray(list) ? list : []).forEach((r) => {
            if (!r || !types[r.type] || !types[r.type].sizes.includes(r.size) || seen.has(r.type)) return;
            seen.add(r.type);
            kept.push(Object.assign(fresh(r.type, r.size), r.range ? { range: r.range } : {}));
        });
        return kept;
    }

    // ---------- loading and saving the layout ----------
    let loading = null;
    // Called every time the Dashboard opens. The first call gets this admin's layout, later calls load the numbers again.
    function load() {
        if (ready) { restartPoll(); return numbers(true); }
        if (!loading) loading = getLayout().finally(() => { loading = null; });
        return loading;
    }
    async function getLayout() {
        failed.hidden = true;
        try {
            const response = await fetch(LAYOUT_URL, { cache: 'no-store' });
            const data = await response.json();
            if (!response.ok || !data.success) throw new Error(data.error || 'HTTP ' + response.status);
            types = Object.create(null);
            data.catalogue.types.forEach((entry) => {
                if (Object.hasOwn(W.types, entry.type) && Array.isArray(entry.sizes) && entry.sizes.length && entry.sizes.every((size) => SIZES[size])) types[entry.type] = entry;
            });
            groups = data.catalogue.groups || [];
            standard = data.standard || [];
            items = fromSaved(data.layout);
        } catch (error) {
            console.error('Dashboard: could not load the layout:', error);
            sub.textContent = 'The dashboard could not be loaded';
            failed.hidden = false;
            return;
        }
        ready = true;
        items.forEach(mount);
        header();
        gallery.setAttribute('inert', '');
        if (relayout(true)) enter();
        numbers(false);
        restartPoll();
    }

    // the numbers of the widgets on the board (and of the gallery while it is open), and the incidents and alerts for the header
    function shown() {
        const names = ['alerts', 'incidents'];
        items.forEach((it) => names.push(...W.needsOf(it)));
        if (galleryOpen) offered().forEach((type) => names.push(...W.needsOf(asOffered(type))));
        return names;
    }
    function numbers(again) {
        const names = shown();
        return W.load(names, again).then(() => {
            lastLoad = Date.now();
            // the time under the title is the time of a full load (the first one, Refresh, the Dashboard opened again)
            // or of the last refresh every 30 seconds that worked
            if (!again && updated) return;
            stamp();
        });
    }
    function stamp() {
        const now = new Date();
        updated = now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ' · updated ' +
            now.toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', second: '2-digit' });
        header();
    }
    // quiet: numbers from the refresh every 30 seconds
    W.onChange((name, quiet) => {
        live.forEach((st) => { if (W.needsOf(st.it).includes(name)) redraw(st, quiet); });
        if (name === 'alerts' || name === 'incidents' || name === 'signOff') header();
        if (galleryOpen) pictures(name);
    });

    // Every change is saved a moment later, one request at a time. A change made while a save is on its way is saved
    // right after it, so the server always ends with the newest layout.
    let saveTimer = 0, saving = false, saveAgain = false;
    const layoutNow = () => JSON.stringify({ layout: items.map((it) => (it.range ? { type: it.type, size: it.size, range: it.range } : { type: it.type, size: it.size })) });
    function saveSoon() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 500);
    }
    async function save() {
        clearTimeout(saveTimer);
        saveTimer = 0;
        if (saving) { saveAgain = true; return; }
        saving = true;
        try {
            const response = await fetch(LAYOUT_URL, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: layoutNow() });
            const data = await response.json();
            if (!response.ok || !data.success) throw new Error(data.error || 'HTTP ' + response.status);
        } catch (error) {
            console.error('Dashboard: could not save the layout:', error);
            showNotification('Your dashboard could not be saved. It stays as it is on this screen, and your next change tries to save it again.', 'error');
        }
        saving = false;
        if (saveAgain) { saveAgain = false; save(); }
    }
    // a change that is still waiting when the page is left (a refresh right after a move) is sent on the way out
    window.addEventListener('pagehide', () => {
        if (!saveTimer && !saveAgain) return;
        clearTimeout(saveTimer);
        saveTimer = 0;
        fetch(LAYOUT_URL, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: layoutNow(), keepalive: true }).catch(() => {});
    });

    // ---------- springs ----------
    const spring = (v) => ({ v: v, t: v, vel: 0 });
    let raf = 0, last = 0;
    function kick() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } }
    function frame(now) {
        raf = 0;
        const dt = Math.min(0.05, Math.max(0.001, (now - last) / 1000));
        last = now;
        let busy = false;
        live.forEach((st) => { if (step(st, dt)) busy = true; paint(st); });
        if (drag) { dragTick(); busy = true; }
        if (busy) raf = requestAnimationFrame(frame);
    }
    // st.r: how long one swing of the spring takes, in seconds. st.z: how fast it settles (1 = no bounce).
    function step(st, dt) {
        const k = Math.pow((2 * Math.PI) / st.r, 2), c = (4 * Math.PI * st.z) / st.r;
        let busy = false;
        for (let i = 0; i < KEYS.length; i++) {
            const key = KEYS[i], s = st.sp[key];
            if (st.hold && st.hold[key]) continue;
            const unit = key === 's' || key === 'o' ? 0.001 : 0.12;
            if (reduce || (Math.abs(s.t - s.v) < unit && Math.abs(s.vel) < unit * 25)) { s.v = s.t; s.vel = 0; continue; }
            for (let left = dt; left > 0; left -= 0.004) {
                const h = Math.min(0.004, left);
                s.vel += (-k * (s.v - s.t) - c * s.vel) * h;
                s.v += s.vel * h;
            }
            busy = true;
        }
        if (!busy && st.onRest) { const done = st.onRest; st.onRest = null; done(); }
        return busy;
    }
    function paint(st) {
        const p = st.sp, w = Math.max(24, p.w.v), h = Math.max(24, p.h.v);
        st.el.style.transform = 'translate3d(' + p.x.v.toFixed(2) + 'px,' + p.y.v.toFixed(2) + 'px,0) scale(' + p.s.v.toFixed(4) + ')';
        if (Math.abs(w - st.pw) > 0.2) { st.el.style.width = w.toFixed(1) + 'px'; st.pw = w; }
        if (Math.abs(h - st.ph) > 0.2) { st.el.style.height = h.toFixed(1) + 'px'; st.ph = h; }
        if (Math.abs(p.o.v - st.po) > 0.004) { st.el.style.opacity = p.o.v.toFixed(3); st.po = p.o.v; }
    }
    const feel = (st, r, z) => { st.r = r; st.z = z; };
    const snap = (st) => { ['x', 'y', 'w', 'h'].forEach((k) => { st.sp[k].v = st.sp[k].t; st.sp[k].vel = 0; }); };

    // ---------- layout ----------
    // null while the Dashboard is not on screen: a hidden board has no width to lay out
    function metrics() { const width = board.clientWidth; return width ? P.metrics(width) : null; }
    const sizeBox = (size, m) => { const w = Math.min(SIZES[size][0], m.cols), h = SIZES[size][1]; return { w: w * m.cell + (w - 1) * GAP, h: h * m.cell + (h - 1) * GAP }; };
    // Gives every widget its place. A widget is drawn again when its size on the board changed, because how many
    // rows of a list fit depends on it. Returns false while the board is hidden.
    function relayout(now) {
        empty.hidden = !ready || items.length > 0;
        const m = metrics();
        if (!m) return false;
        const p = P.pack(items, m.cols);
        items.forEach((it) => {
            const st = live.get(it.id);
            if (!st) return;
            st.cellSlot = p.slots.get(it.id);
            st.slot = P.px(st.cellSlot, m);
            if (!(st.hold && st.hold.x)) { st.sp.x.t = st.slot.x; st.sp.y.t = st.slot.y; }
            if (!(st.hold && st.hold.w)) { st.sp.w.t = st.slot.w; st.sp.h.t = st.slot.h; }
            if (now) snap(st);
            if (!st.box || st.box.w !== st.slot.w || st.box.h !== st.slot.h) { st.box = { w: st.slot.w, h: st.slot.h }; draw(st); }
        });
        board.style.height = (p.rows ? p.rows * (m.cell + GAP) - GAP : 0) + 'px';
        nameWidgets();
        kick();
        return true;
    }
    // in edit mode a screen reader hears how a widget moves. Its place is said after each step, so the name has none: a name that
    // changes under the keyboard is read out again
    function nameWidgets() {
        items.forEach((it) => {
            const st = live.get(it.id);
            if (st) st.el.setAttribute('aria-label', types[it.type].name + ' widget' + (editing ? '. Move it with the arrow keys.' : ''));
        });
    }
    // the widgets come in one after another the first time the board is on screen
    function enter() {
        if (entered) return;
        entered = true;
        if (reduce) return;
        Array.from(live.values()).forEach((st, i) => {
            st.sp.s.v = st.sp.s.t = 0.9;
            st.sp.o.v = st.sp.o.t = 0;
            paint(st);
            setTimeout(() => { st.sp.s.t = 1; st.sp.o.t = 1; kick(); }, 60 + i * 38);
        });
    }

    // ---------- one widget ----------
    function mount(it) {
        const T = types[it.type], el = document.createElement('div');
        el.className = 'wg';
        el.dataset.id = it.id;
        el.dataset.type = it.type;
        el.dataset.tone = W.types[it.type].tone;
        el.dataset.size = it.size;
        // a widget that opens no page for this admin does not look like a link
        if (!mayOpen(W.types[it.type].page)) el.dataset.still = '1';
        el.tabIndex = 0;
        el.setAttribute('role', 'group');
        el.setAttribute('aria-label', T.name + ' widget');
        el.innerHTML = '<div class="wg-shake"><div class="wg-inner"></div><button type="button" class="wg-remove" aria-label="Remove ' + esc(T.name) + '">' + icon('minus', 14) + '</button>' +
            '<button type="button" class="wg-resize" aria-label="Resize ' + esc(T.name) + '"' + (T.sizes.length < 2 ? ' hidden' : '') + '></button></div>';
        const st = { id: it.id, it: it, el: el, inner: el.querySelector('.wg-inner'), sp: {}, r: 0.42, z: 1, pw: -1, ph: -1, po: -1, box: null, came: false };
        KEYS.forEach((k) => { st.sp[k] = spring(k === 's' || k === 'o' ? 1 : 0); });
        board.appendChild(el);
        live.set(it.id, st);
        return st;
    }
    // fills a widget. Only its first numbers fade in: every later answer is simply there
    function draw(st) {
        if (!st.box) return;
        // the part the tip points at is about to be replaced
        if (st === tipOn) { later.delete(st); hideTip(); }
        st.el.dataset.size = st.it.size;
        const first = !st.came && W.answered(st.it);
        st.inner.classList.toggle('is-coming', first);
        if (first) { st.came = true; setTimeout(() => st.inner.classList.remove('is-coming'), 1500); }
        st.inner.innerHTML = W.html(st.it, st.box, types[st.it.type].name);
    }
    const leave = (st) => {
        st.sp.s.t = 0.6;
        st.sp.o.t = 0;
        feel(st, 0.3, 1);
        st.el.style.pointerEvents = 'none';
        st.onRest = () => { st.el.remove(); live.delete(st.id); };
    };
    // a widget that was just put on the board starts at its place, small and clear, and grows in
    const arrive = (st) => { snap(st); st.sp.s.v = 0.7; st.sp.o.v = 0; paint(st); };

    // ---------- move a widget ----------
    let press = null, drag = null, rs = null, tapped = null;
    const local = (e) => { const b = board.getBoundingClientRect(); return { x: e.clientX - b.left, y: e.clientY - b.top }; };
    // past an edge a held widget follows the pointer less and less, like a rubber band
    const band = (over, room) => (over * room * 0.55) / (room + 0.55 * Math.abs(over));
    board.addEventListener('pointerdown', (e) => {
        tapped = null;
        if (e.button !== 0 || drag || rs) return;
        const el = e.target.closest('.wg');
        if (!el) return;
        const st = live.get(el.dataset.id);
        if (!st || e.target.closest('.wg-remove')) return;
        if (e.target.closest('.wg-resize')) { startResize(e, st); return; }
        if (!editing && e.target.closest('button')) return;
        press = { st: st, x: e.clientX, y: e.clientY, pid: e.pointerId, e: e };
        el.classList.add('is-pressed');
        // a long press picks the widget up and starts edit mode
        if (!editing) press.timer = setTimeout(() => { if (!press) return; enterEdit(); beginDrag(press.e); }, 480);
    });
    window.addEventListener('pointermove', (e) => {
        if (rs) { moveResize(e); return; }
        if (drag) { drag.e = e; track(e); kick(); return; }
        if (!press) return;
        press.e = e;
        if (Math.hypot(e.clientX - press.x, e.clientY - press.y) < 6) return;
        press.st.el.classList.remove('is-pressed');
        clearTimeout(press.timer);
        // a mouse picks a widget up straight away (that also starts edit mode); a finger scrolls, so it needs the long press
        if (!editing && e.pointerType !== 'mouse') { press = null; return; }
        const began = !editing;
        enterEdit();
        beginDrag(e, began);
    });
    function release(e) {
        if (rs) { endResize(); return; }
        if (drag) { endDrag(); return; }
        if (!press) return;
        const st = press.st;
        clearTimeout(press.timer);
        st.el.classList.remove('is-pressed');
        press = null;
        if (!editing && e.type === 'pointerup') {
            // a finger opens the page on the click that follows, so that click cannot land on the page it opened
            if (e.pointerType === 'mouse') openPage(W.types[st.it.type].page); else tapped = st;
        }
    }
    // a round of the refresh that came while a widget was held is made up for
    const letGo = (e) => { release(e); drawLater(); if (missed) tick(); };
    window.addEventListener('pointerup', letGo);
    window.addEventListener('pointercancel', letGo);
    const order = () => items.map((it) => it.id).join();
    // began: this movement of the mouse itself started edit mode
    function beginDrag(e, began) {
        const st = press.st, p = local(e);
        clearTimeout(press.timer);
        st.el.classList.remove('is-pressed');
        // the grip is taken from where the widget is right now, so one that is still moving is caught in the air
        drag = { st: st, gx: p.x - st.sp.x.v, gy: p.y - st.sp.y.v, e: e, trail: [], pid: press.pid, began: began, order: order() };
        press = null;
        closeMenu();
        endMove();
        st.hold = { x: true, y: true };
        st.onRest = null;
        st.sp.s.t = 1.045;
        feel(st, 0.3, 1);
        st.el.classList.remove('is-dropping');
        st.el.classList.add('is-dragging');
        try { st.el.setPointerCapture(drag.pid); } catch { /* the pointer is already gone */ }
        track(e);
        kick();
    }
    // the last moments of the pointer's path give the widget its speed when it is let go
    function track(e) {
        const p = local(e), now = performance.now();
        drag.trail.push({ t: now, x: p.x, y: p.y });
        while (drag.trail.length > 2 && now - drag.trail[0].t > 110) drag.trail.shift();
    }
    function dragTick() {
        const st = drag.st, e = drag.e, m = metrics();
        if (!m) return;
        // near the top or the bottom of the window the page scrolls along
        const edge = 70, vh = window.innerHeight, roof = galleryOpen ? vh - gallery.offsetHeight - 14 : vh;
        if (e.clientY > roof - edge) window.scrollBy(0, Math.min(18, (e.clientY - (roof - edge)) / 4));
        else if (e.clientY < edge + 80) window.scrollBy(0, -Math.min(18, (edge + 80 - e.clientY) / 4));
        const p = local(e);
        let x = p.x - drag.gx, y = p.y - drag.gy;
        const maxX = m.W - st.sp.w.v;
        if (x < 0) x = -band(-x, 160); else if (x > maxX) x = maxX + band(x - maxX, 160);
        if (y < 0) y = -band(-y, 160);
        st.sp.x.v = st.sp.x.t = x;
        st.sp.y.v = st.sp.y.t = y;
        const next = P.reorder(items, st.id, x + st.sp.w.v / 2, y + st.sp.h.v / 2, m);
        if (next) { items = next; relayout(); }
    }
    function endDrag() {
        const st = drag.st, a = drag.trail[0], b = drag.trail[drag.trail.length - 1], dt = Math.max(0.016, (b.t - a.t) / 1000), moved = drag.order !== order(), began = drag.began;
        try { st.el.releasePointerCapture(drag.pid); } catch { /* already released */ }
        drag = null;
        st.hold = null;
        st.sp.x.vel = (b.x - a.x) / dt;
        st.sp.y.vel = (b.y - a.y) / dt;
        st.sp.s.t = 1;
        feel(st, 0.36, 0.8);
        st.el.classList.remove('is-dragging');
        st.el.classList.add('is-dropping');
        st.onRest = () => { st.el.classList.remove('is-dropping'); feel(st, 0.42, 1); };
        relayout();
        if (moved) { tabOrder(st); saveSoon(); }
        // A click with a slip of the hand moved nothing, so edit mode ends again. The click event that follows still finds edit mode on and opens nothing
        else if (began) setTimeout(exitEdit);
    }

    // ---------- move without dragging ----------
    // In edit mode the arrow keys move the widget that has the keyboard. "Move widget" in its menu opens a bar with the same
    // four arrows, for a finger or a mouse. A step gives the order that a drag to that place gives (dashboardPack.js)
    const WAYS = { left: 'to the left', right: 'to the right', up: 'up', down: 'down' }, BACK = { left: 'right', right: 'left', up: 'down', down: 'up' };
    let moving = null, trail = []; // moving: { st, began } while the bar is open. trail: the steps so far, the arrow back undoes the last one
    const nameOf = (st) => types[st.it.type].name;
    // what the places come from: the widgets in their order and their sizes, and the columns of the board
    const layoutKey = (list) => metrics().cols + ' ' + list.map((it) => it.id + it.size).join();
    const placeOf = (st) => 'place ' + (items.indexOf(st.it) + 1) + ' of ' + items.length;
    function nextOrder(st, way) {
        const m = metrics(), last = trail[trail.length - 1];
        if (!m) return null;
        return last && last.id === st.id && last.way === BACK[way] && last.after === layoutKey(items) ? last.before : P.step(items, st.id, way, m);
    }
    function stepTo(st, way) {
        if (drag || rs || !items.includes(st.it)) return;
        const next = nextOrder(st, way), last = trail[trail.length - 1];
        if (next) {
            if (last && next === last.before) trail.pop(); else trail.push({ id: st.id, way: way, before: items, after: layoutKey(next) });
            items = next;
            hideTip();
            relayout(true); // no slide: the keyboard never waits for one
            tabOrder(st);
            inView(st);
            saveSoon();
        }
        spoken.textContent = nameOf(st) + (next ? ' is now at ' + placeOf(st) + '.' : ' cannot go further ' + WAYS[way] + '.');
        if (moving) startMove(st);
    }
    // Tab goes through the widgets in the order they stand. The others are put around this one, because an element that is
    // moved in the page loses the keyboard
    function tabOrder(st) {
        const all = items.map((it) => live.get(it.id).el), at = all.indexOf(st.el);
        if (Array.from(board.children).filter((el) => all.includes(el)).every((el, i) => el === all[i])) return;
        st.el.before(...all.slice(0, at));
        board.append(...all.slice(at + 1));
    }
    function startMove(st, began) {
        const another = !moving || moving.st !== st;
        if (another) {
            began = moving ? moving.began : began;
            endMove();
            moving = { st: st, began: began };
            st.el.classList.add('is-moving');
            moveEl.setAttribute('aria-label', 'Move ' + nameOf(st));
            moveEl.innerHTML = '<span>Move ' + esc(nameOf(st)) + '</span>' + Object.keys(WAYS).map((way) => '<button type="button" data-way="' + way + '" aria-label="Move ' + WAYS[way] + '">' + icon('arrow', 18) + '</button>').join('') + '<button type="button" data-done="1">Done</button>';
            moveEl.classList.add('is-on');
        }
        moveEl.querySelectorAll('[data-way]').forEach((b) => b.setAttribute('aria-disabled', String(!nextOrder(st, b.dataset.way))));
        // room under the board, so that the last widget can stand above the bar (inView)
        board.style.marginBottom = moveEl.offsetHeight + 42 + 'px';
        if (another) inView(st);
    }
    // done: Done or Escape. Edit mode that was only started for this move ends with it
    function endMove(done) {
        if (!moving) return;
        const { st, began } = moving, had = moveEl.contains(document.activeElement);
        moving = null;
        st.el.classList.remove('is-moving');
        moveEl.classList.remove('is-on');
        board.style.marginBottom = '';
        if (had && live.has(st.id)) st.el.focus({ preventScroll: true });
        if (done && began) exitEdit();
    }
    moveEl.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b || !moving) return;
        if (b.dataset.way) stepTo(moving.st, b.dataset.way); else endMove(true);
    });
    // an arrow key on a widget, or on the bar. With Ctrl, Alt, Shift or Cmd it stays the browser's
    function arrowKey(e) {
        const way = /^Arrow(Left|Right|Up|Down)$/.test(e.key) && !(e.ctrlKey || e.altKey || e.shiftKey || e.metaKey) ? e.key.slice(5).toLowerCase() : '';
        if (!way || !editing) return;
        const own = e.target.classList && e.target.classList.contains('wg') ? live.get(e.target.dataset.id) : null, st = own || (moving && moveEl.contains(e.target) ? moving.st : null);
        if (!st) return;
        e.preventDefault(); // the page does not scroll, also not at the edge of the board
        stepTo(st, way);
    }
    board.addEventListener('keydown', arrowKey);
    moveEl.addEventListener('keydown', arrowKey);

    // ---------- resize by the corner ----------
    function startResize(e, st) {
        e.preventDefault();
        const m = metrics();
        if (!m) return;
        rs = { st: st, x: e.clientX, y: e.clientY, w: st.sp.w.v, h: st.sp.h.v, m: m, pid: e.pointerId, from: st.it.size };
        st.hold = { w: true, h: true };
        st.onRest = null;
        st.el.classList.add('is-resizing');
        closeMenu();
        endMove();
        try { st.el.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    }
    function moveResize(e) {
        const st = rs.st, m = rs.m, opts = types[st.it.type].sizes.map((size) => ({ size: size, box: sizeBox(size, m) }));
        const lim = (v, lo, hi) => (v < lo ? lo - band(lo - v, 120) : v > hi ? hi + band(v - hi, 120) : v);
        const w = lim(rs.w + e.clientX - rs.x, Math.min.apply(null, opts.map((o) => o.box.w)), Math.max.apply(null, opts.map((o) => o.box.w)));
        const h = lim(rs.h + e.clientY - rs.y, Math.min.apply(null, opts.map((o) => o.box.h)), Math.max.apply(null, opts.map((o) => o.box.h)));
        st.sp.w.v = st.sp.w.t = w;
        st.sp.h.v = st.sp.h.t = h;
        // the size whose frame is nearest to the pulled frame
        const near = opts.slice().sort((a, b) => Math.hypot(w - a.box.w, h - a.box.h) - Math.hypot(w - b.box.w, h - b.box.h))[0];
        if (near.size !== st.it.size) {
            st.it.size = near.size;
            st.box = near.box;
            draw(st);
            // the others make room at once when this widget stays where it is; if it has to move, they wait for the release
            const next = P.pack(items, m.cols).slots.get(st.id);
            if (next.c === st.cellSlot.c && next.r === st.cellSlot.r) relayout();
        }
        kick();
    }
    function endResize() {
        const st = rs.st, was = rs.from;
        try { st.el.releasePointerCapture(rs.pid); } catch { /* already released */ }
        rs = null;
        st.hold = null;
        st.el.classList.remove('is-resizing');
        st.el.classList.add('is-dropping');
        feel(st, 0.36, 0.82);
        st.onRest = () => { st.el.classList.remove('is-dropping'); feel(st, 0.42, 1); };
        relayout();
        if (st.it.size !== was) { numbers(false); saveSoon(); }
    }
    function setSize(st, size) {
        if (st.it.size === size) return;
        st.it.size = size;
        relayout();
        numbers(false);
        saveSoon();
    }

    // ---------- add and remove ----------
    // from: the frame of the gallery picture the widget flies out of
    function add(type, from) {
        const it = fresh(type);
        items = items.concat(it);
        const st = mount(it);
        relayout();
        const b = board.getBoundingClientRect();
        if (from) {
            st.sp.x.v = from.left - b.left;
            st.sp.y.v = from.top - b.top;
            st.sp.w.v = from.width;
            st.sp.h.v = from.height;
            paint(st);
        } else arrive(st);
        feel(st, 0.5, 0.86);
        st.el.classList.add('is-flying');
        st.onRest = () => { st.el.classList.remove('is-flying'); feel(st, 0.42, 1); };
        kick();
        numbers(false);
        saveSoon();
        sync();
        spoken.textContent = types[type].name + ' added, size ' + SIZE_NAME[it.size] + '. ' + onBoard();
        // the page scrolls so that the new widget's place is in view above the gallery
        const bottom = b.top + st.slot.y + st.slot.h, roof = window.innerHeight - (galleryOpen ? gallery.offsetHeight + 34 : 20);
        if (bottom > roof) window.scrollBy({ top: bottom - roof, behavior: reduce ? 'auto' : 'smooth' });
        return st;
    }
    const onBoard = () => items.length + (items.length === 1 ? ' widget is' : ' widgets are') + ' on your dashboard.';
    // the keyboard goes to a widget of the board, or to the button that adds one when it is empty
    function giveKeyboardTo(it) {
        const st = it && live.get(it.id);
        (st ? st.el : document.getElementById(editing ? 'wg-add' : 'wg-empty-add')).focus({ preventScroll: true });
        if (st) inView(st);
    }
    // the page jumps, without a slide, to where the place of a widget is in view above the gallery. The board takes its height at
    // once for that: while it still grows, the page is too short to scroll to a new last row
    function inView(st) {
        board.style.transition = 'none';
        const under = galleryOpen ? gallery.offsetHeight + 14 : moving ? moveEl.offsetHeight + 28 : 0;
        const top = board.getBoundingClientRect().top + st.slot.y - 14, low = top + st.slot.h + 28 - window.innerHeight + under;
        if (top < 0) window.scrollBy(0, top); else if (low > 0) window.scrollBy(0, Math.min(low, top));
        board.style.transition = '';
    }
    // quiet: no Undo message (the gallery's Added button puts the widget back just as fast). byKeys: the keyboard was on this
    // widget, so it goes on to the next one
    function remove(st, quiet, byKeys) {
        const at = items.indexOf(st.it);
        if (at < 0) return;
        const name = types[st.it.type].name;
        if (moving && moving.st === st) endMove();
        items = items.filter((it) => it !== st.it);
        leave(st);
        relayout();
        saveSoon();
        sync();
        if (byKeys) giveKeyboardTo(items[Math.min(at, items.length - 1)]);
        if (quiet) { spoken.textContent = name + ' removed. ' + onBoard(); return; }
        toast('Removed ' + name, 'Undo', (keys) => {
            if (items.some((i) => i.type === st.it.type)) return;
            items = items.slice(0, at).concat(st.it, items.slice(at));
            if (live.get(st.id) === st) {
                // still fading out: it turns around
                st.onRest = null;
                st.el.style.pointerEvents = '';
                st.sp.s.t = 1;
                st.sp.o.t = 1;
                feel(st, 0.42, 1);
                relayout();
            } else {
                const again = mount(st.it);
                relayout();
                arrive(again);
            }
            tabOrder(live.get(st.id));
            numbers(false);
            saveSoon();
            sync();
            if (keys) giveKeyboardTo(st.it);
        }, byKeys);
    }
    board.addEventListener('click', (e) => {
        const el = e.target.closest('.wg');
        if (!el) return;
        const st = live.get(el.dataset.id);
        if (!st) return;
        if (e.target.closest('.wg-remove')) { remove(st, false, e.detail === 0); return; } // detail 0: a press of a key
        if (editing) return;
        // an open incident of the Needs you card
        const incident = e.target.closest('[data-open-incident]');
        if (incident) { openNeed(incident.dataset.openIncident); return; }
        const range = e.target.closest('[data-range]'), kind = e.target.closest('[data-kind]'), go = e.target.closest('[data-go]');
        if (range) {
            // the period of Feedback trends is part of the layout
            st.it.range = range.dataset.range;
            draw(st);
            numbers(false);
            saveSoon();
        } else if (kind) {
            W.setDailyKind(kind.dataset.kind);
            draw(st);
        } else if (go) {
            // a quick action for a page this role may not open answers the way that page's sidebar link would
            if (mayOpen(go.dataset.go)) openPage(go.dataset.go);
            else showNotification('Access denied. System Administrator privileges required.', 'error');
        } else if (tapped === st) {
            tapped = null;
            openPage(W.types[st.it.type].page);
        }
        // the pressed button was drawn again: the focus goes to the new one
        const pressed = range ? '[data-range="' + st.it.range + '"]' : kind ? '[data-kind="' + kind.dataset.kind + '"]' : '';
        const again = pressed ? st.inner.querySelector(pressed) : null;
        if (again) again.focus({ preventScroll: true });
    });
    board.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.repeat || editing || !e.target.classList || !e.target.classList.contains('wg')) return;
        const st = live.get(e.target.dataset.id);
        if (st) openPage(W.types[st.it.type].page);
    });
    // May the signed in role open this admin page? The same rule the app uses for a page named in the address
    // (adminPageFromAddress in navigation.js): the page exists, and a page only a System Admin may open (the list
    // showPage refuses, or a sidebar link marked data-admin-only) is not for the other roles.
    // 'incidents' opens the Maintenance & Diagnostics page, so it follows that page's rule.
    function mayOpen(key) {
        if (key === 'incidents') key = 'maintenance';
        const target = key ? document.getElementById(key + '-page') : null;
        if (!target || !target.classList.contains('page')) return false;
        if (sessionStorage.getItem('userRole') === 'system_admin') return true;
        return !ADMIN_ONLY_PAGES.includes(key) && !document.querySelector('.nav-item[data-admin-only][onclick*="showPage(\'' + key + '\')"]');
    }
    W.setMayOpen(mayOpen);
    // a click on a widget opens its page; a widget whose page this role may not open stays where it is
    function openPage(key) {
        if (!mayOpen(key)) return;
        // the incidents open on Maintenance & Diagnostics with the worst open incident in the fault panel (incidents.js)
        if (key === 'incidents') openIncidentsPage();
        else showPage(key);
    }

    // what the button of a row in Needs you and of the line under the title opens: an incident, the visitor emails or the
    // answers about a topic (feedback:<word>, feedbackFilters.js), or a page (page:<key>)
    function openNeed(id) {
        if (id.startsWith('feedback:')) showFeedbackOfWeek(id.slice(9));
        else if (id.startsWith('page:')) openPage(id.slice(5));
        else openIncidentsPage(id);
    }

    // ---------- right click menu ----------
    let menu = null;
    function closeMenu() { if (menu) { menu.remove(); menu = null; drawLater(); } }
    board.addEventListener('contextmenu', (e) => {
        const el = e.target.closest('.wg');
        const st = el ? live.get(el.dataset.id) : null;
        if (!st) return;
        e.preventDefault();
        closeMenu();
        hideTip();
        const T = types[st.it.type];
        menu = document.createElement('div');
        menu.className = 'wg-menu';
        menu.setAttribute('role', 'menu');
        menu.innerHTML = T.sizes.map((size) => '<button type="button" role="menuitem" data-size="' + esc(size) + '"><span class="wg-menu-tick">' + (size === st.it.size ? icon('tick', 15) : '') + '</span>' + SIZE_NAME[size] + '</button>').join('') +
            '<hr><button type="button" role="menuitem" data-act="edit"><span class="wg-menu-tick">' + icon('grid', 15) + '</span>' + (editing ? 'Done' : 'Edit widgets') + '</button>' +
            (items.length > 1 ? '<button type="button" role="menuitem" data-act="move"><span class="wg-menu-tick">' + icon('grip', 15) + '</span>Move widget</button>' : '') +
            '<button type="button" role="menuitem" class="is-danger" data-act="remove"><span class="wg-menu-tick">' + icon('trash', 15) + '</span>Remove widget</button>';
        document.body.appendChild(menu);
        const w = menu.offsetWidth, h = menu.offsetHeight, right = e.clientX + w > window.innerWidth - 8, low = e.clientY + h > window.innerHeight - 8;
        menu.style.left = Math.max(8, right ? e.clientX - w : e.clientX) + 'px';
        menu.style.top = Math.max(8, low ? e.clientY - h : e.clientY) + 'px';
        menu.style.transformOrigin = (right ? 'right ' : 'left ') + (low ? 'bottom' : 'top');
        menu.addEventListener('click', (ev) => {
            const b = ev.target.closest('button');
            if (!b) return;
            const byKeys = ev.detail === 0;
            closeMenu();
            if (b.dataset.act === 'remove') { remove(st, false, byKeys); return; }
            if (b.dataset.act === 'move') {
                if (!items.includes(st.it)) return;
                const began = !editing;
                enterEdit();
                closeGallery();
                startMove(st, began);
                st.el.focus({ preventScroll: true }); // so the arrow keys work straight away
                spoken.textContent = 'Move ' + nameOf(st) + ' with the arrow keys. Escape ends it.';
                return;
            }
            if (b.dataset.size) setSize(st, b.dataset.size);
            else if (editing) exitEdit(); else enterEdit(byKeys);
            if (byKeys && items.includes(st.it)) giveKeyboardTo(st.it);
        });
        // the keyboard reaches the menu too (the menu key or Shift+F10 on a widget); Escape gives the focus back
        menu.dataset.widget = st.id;
        menu.querySelector('button').focus({ preventScroll: true });
    });
    window.addEventListener('pointerdown', (e) => { if (menu && !menu.contains(e.target)) closeMenu(); }, true);

    // ---------- edit mode and the page header ----------
    let headSig = '', answerSig = '', editKeys = false; // editKeys: the keyboard started edit mode, so the line under the title names the keys
    // what needs somebody now, in one line under the title, whatever widgets are on the board
    function drawAnswer() {
        const a = W.answer(), box = document.getElementById('wg-answer'), sig = JSON.stringify(a);
        if (sig === answerSig) return;
        answerSig = sig;
        box.hidden = false;
        box.dataset.s = a.tone;
        box.querySelector('.wg-answer-ic').innerHTML = icon(a.tone === 'ok' ? 'check' : a.tone === 'calm' ? 'clock' : 'alert', 20);
        box.querySelector('strong').textContent = a.text;
        box.querySelector('.wg-answer-sub').textContent = a.sub;
        const go = box.querySelector('button');
        go.hidden = a.id === undefined;
        go.dataset.incident = a.id === undefined ? '' : a.id;
        go.textContent = a.id === '' ? 'Open Maintenance' : String(a.id).startsWith('feedback:') ? 'Read the answers' : String(a.id).startsWith('page:') ? 'Open its page' : 'Show the next step';
    }
    document.querySelector('#wg-answer button').addEventListener('click', (e) => openNeed(e.currentTarget.dataset.incident));
    function header() {
        if (!ready) return;
        drawAnswer();
        const sig = editing ? 'edit' : 'view';
        if (sig !== headSig) {
            headSig = sig;
            head.innerHTML = editing
                ? '<button type="button" class="ui-btn ui-btn-secondary" id="wg-reset">Reset</button><button type="button" class="ui-btn ui-btn-secondary" id="wg-add">' + icon('plus') + 'Add widgets</button><button type="button" class="ui-btn ui-btn-primary" id="wg-done">Done</button>'
                : '<button type="button" class="ui-btn ui-btn-secondary wg-refresh" id="dashboard-refresh-btn">' + icon('refresh') + 'Refresh</button><button type="button" class="ui-btn ui-btn-secondary" id="wg-edit">' + icon('grid') + 'Edit widgets</button>';
        }
        sub.textContent = editing ? (editKeys ? 'Go to a widget with Tab and move it with the arrow keys. Shift F10 on it opens its menu.' : 'Drag a widget to move it, pull its corner to resize it, or right click it for more.') : updated || 'Loading...';
    }
    head.addEventListener('click', (e) => {
        const b = e.target.closest('button');
        if (!b) return;
        if (b.id === 'wg-edit') { enterEdit(e.detail === 0); document.getElementById('wg-done').focus({ preventScroll: true }); }
        else if (b.id === 'wg-done') { exitEdit(); document.getElementById('wg-edit').focus({ preventScroll: true }); }
        else if (b.id === 'wg-add') openGallery(e.detail === 0);
        else if (b.id === 'wg-reset') reset();
        else if (b.id === 'dashboard-refresh-btn') refreshDashboard();
    });
    function enterEdit(byKeys) {
        if (editing || !ready) return;
        hideTip();
        editing = true;
        editKeys = !!byKeys;
        nameWidgets();
        board.classList.add('wg-editing');
        header();
    }
    function exitEdit() {
        if (!editing) return;
        editing = false;
        trail = [];
        board.classList.remove('wg-editing');
        endMove();
        closeGallery();
        nameWidgets();
        // the buttons of edit mode go: the keyboard goes from one of them to its widget, or to "Edit widgets"
        const at = document.activeElement, own = at && board.contains(at) ? at.closest('.wg') : null, inHead = head.contains(at);
        header();
        if (own) own.focus({ preventScroll: true });
        else if (inHead) document.getElementById('wg-edit').focus({ preventScroll: true });
    }
    // back to the standard board: widgets that stay keep their element, the others leave or come in
    function reset() {
        const keep = {};
        endMove();
        live.forEach((st) => { if (items.includes(st.it)) keep[st.it.type] = st; });
        items = fromSaved(standard).map((it) => {
            const st = keep[it.type];
            if (!st) return it;
            delete keep[it.type];
            st.it.size = it.size;
            delete st.it.range;
            st.box = null;
            return st.it;
        });
        Object.keys(keep).forEach((type) => leave(keep[type]));
        const added = items.filter((it) => !live.has(it.id)).map(mount);
        relayout();
        added.forEach(arrive);
        if (items.length) tabOrder(live.get(items[0].id));
        kick();
        numbers(false);
        saveSoon();
        sync();
        toast('Back to the standard dashboard');
    }
    document.getElementById('wg-empty-add').addEventListener('click', (e) => { enterEdit(e.detail === 0); openGallery(e.detail === 0); });
    document.getElementById('wg-error-retry').addEventListener('click', load);

    // ---------- the gallery ----------
    let cat = 'all';
    // the gallery is as wide as the board and sits at the bottom of the window
    function place() { const b = board.getBoundingClientRect(); gallery.style.left = b.left - 8 + 'px'; gallery.style.width = b.width + 16 + 'px'; }
    // byKeys: opened with the keyboard, which then goes into the gallery. It would have to pass the whole board to get there
    function openGallery(byKeys) {
        if (galleryOpen || !ready) return;
        endMove();
        galleryOpen = true;
        place();
        fill();
        gallery.classList.add('is-open');
        page.classList.add('wg-gallery-open');
        toastEl.classList.add('is-high'); // a message that is still there does not cover the gallery
        gallery.removeAttribute('inert');
        if (byKeys) search.focus({ preventScroll: true });
        numbers(false);
    }
    function closeGallery() {
        if (!galleryOpen) return;
        const inside = gallery.contains(document.activeElement);
        galleryOpen = false;
        gallery.classList.remove('is-open');
        page.classList.remove('wg-gallery-open');
        toastEl.classList.remove('is-high');
        gallery.setAttribute('inert', '');
        if (inside) document.getElementById('wg-add').focus({ preventScroll: true });
    }
    // The widgets the gallery offers: the server sends only the types this role may have, and a widget made to open a
    // page is offered only when this role may open that page.
    function offered() {
        return Object.keys(types).filter((t) => !W.types[t].page || mayOpen(W.types[t].page));
    }
    const asOffered = (type) => ({ type: type, size: types[type].defaultSize });
    // the widget itself with its real numbers, small
    function picture(type) {
        const it = asOffered(type), w = SIZES[it.size][0] * 172 + (SIZES[it.size][0] - 1) * GAP, h = SIZES[it.size][1] * 172 + (SIZES[it.size][1] - 1) * GAP;
        return { w: w, h: h, html: W.html(it, { w: w, h: h }, types[type].name) };
    }
    // new numbers only change the pictures, so the button under the pointer or with the focus stays
    function pictures(name) {
        tiles.querySelectorAll('.wg-tile').forEach((tile) => {
            if (W.needsOf(asOffered(tile.dataset.type)).includes(name)) tile.querySelector('.wg-inner').innerHTML = picture(tile.dataset.type).html;
        });
    }
    function fill() {
        const q = search.value.trim().toLowerCase(), all = offered();
        const used = groups.filter((g) => all.some((t) => types[t].group === g.key));
        cats.innerHTML = [{ key: 'all', label: 'All widgets' }].concat(used).map((g) => '<button type="button" data-cat="' + esc(g.key) + '"' + (cat === g.key ? ' class="is-on" aria-pressed="true"' : ' aria-pressed="false"') + '>' + esc(g.label) +
            '<em>' + all.filter((t) => g.key === 'all' || types[t].group === g.key).length + '</em></button>').join('');
        const list = all.filter((t) => (cat === 'all' || types[t].group === cat) && (!q || String(types[t].name).toLowerCase().includes(q)));
        tiles.innerHTML = list.map((t) => {
            const T = types[t], size = T.defaultSize, p = picture(t), k = Math.min(208 / p.w, 108 / p.h);
            return '<div class="wg-tile" data-type="' + esc(t) + '"><div class="wg-prev" inert><div class="wg" data-tone="' + W.types[t].tone + '" data-size="' + esc(size) + '" style="width:' + p.w + 'px;height:' + p.h + 'px;transform:scale(' + k.toFixed(3) + ') translate(-50%,-50%)">' +
                '<div class="wg-shake"><div class="wg-inner">' + p.html + '</div></div></div></div>' +
                '<div class="wg-tile-foot"><div><strong>' + esc(T.name) + '</strong><span>' + T.sizes.map((s) => SIZE_NAME[s]).join(', ') + '</span></div><button type="button" class="wg-add"></button></div></div>';
        }).join('') || '<p class="wg-none">No widget matches. Try another word.</p>';
        marks();
    }
    // Add or Added on each tile. The board changed: the button itself stays, so the keyboard stays on it. It is a switch, so the
    // next press takes the same widget off again
    function marks() {
        tiles.querySelectorAll('.wg-tile').forEach((tile) => {
            const type = tile.dataset.type, on = items.some((i) => i.type === type), b = tile.querySelector('.wg-add');
            if (b.getAttribute('aria-pressed') === String(on)) return;
            b.classList.toggle('is-on', on);
            b.setAttribute('aria-pressed', String(on));
            b.setAttribute('aria-label', (on ? 'Remove ' : 'Add ') + types[type].name);
            b.innerHTML = on ? icon('tick', 14) + 'Added' : icon('plus', 14) + 'Add';
        });
    }
    function sync() { header(); if (galleryOpen) marks(); }
    cats.addEventListener('click', (e) => {
        const b = e.target.closest('[data-cat]');
        if (!b) return;
        cat = b.dataset.cat;
        fill();
        tiles.scrollTop = 0;
        // the pressed button was drawn again: the focus goes to the new one
        const again = Array.from(cats.querySelectorAll('[data-cat]')).find((one) => one.dataset.cat === cat);
        if (again) again.focus({ preventScroll: true });
    });
    search.addEventListener('input', fill);
    // a key that is held down adds once, it does not switch on and off
    tiles.addEventListener('keydown', (e) => { if (e.repeat && e.key === 'Enter') e.preventDefault(); });
    tiles.addEventListener('click', (e) => {
        const b = e.target.closest('.wg-add');
        if (!b) return;
        const tile = b.closest('.wg-tile'), type = tile.dataset.type, have = items.find((i) => i.type === type);
        if (!types[type]) return;
        if (have) remove(live.get(have.id), true); else add(type, tile.querySelector('.wg-prev .wg').getBoundingClientRect());
    });
    document.getElementById('wg-gallery-done').addEventListener('click', closeGallery);

    // ---------- the numbers refresh by themselves ----------
    // Every 30 seconds the widgets on the board (and in the open gallery) load their numbers again, also in edit mode, but only
    // while this tab is in front, the Dashboard is the page on screen, and the admin is not holding a widget. The slow
    // numbers (a year of feedback, 30 days of hardware, the archive, the audit log and two settings) load every 5
    // minutes, or at the next refresh when their last load failed. A refresh that fails keeps the numbers on screen, and a 401 (signed out) stops it.
    const EVERY = 30000, SLOW_EVERY = 300000;
    const SLOW = ['trends:year', 'hwSeries', 'overview', 'archive', 'audit', 'healthLayout', 'hwLines'];
    let poll = 0, ticking = false, lastLoad = 0, missed = false;
    // the next tick comes a full 30 seconds after a load the admin started
    function restartPoll() {
        clearInterval(poll);
        poll = W.signedOut() ? 0 : setInterval(tick, EVERY);
    }
    // No refresh in the last 30 seconds before the sign out after no activity (core.js), so no request runs into it.
    // With "Keep me signed in" that sign out waits until the 1 day is over, and the refresh goes on until then.
    function signOutSoon() {
        return adminIdleMs > 0 && Math.max(adminLatestActivity() + adminIdleMs, adminRememberedUntil() || 0) - Date.now() < EVERY;
    }
    function tick() {
        if (W.signedOut()) { clearInterval(poll); return; }
        missed = !!(press || drag || rs);
        if (missed || ticking || signOutSoon() || !ready || document.visibilityState !== 'visible' || !page.classList.contains('active')) return;
        const due = shown().filter((name) => !SLOW.includes(name) || W.age(name) > SLOW_EVERY - EVERY / 2);
        ticking = true;
        W.load(due, true, true).then((ok) => {
            ticking = false;
            lastLoad = Date.now();
            if (W.signedOut()) clearInterval(poll);
            else if (ok) stamp();
        });
    }
    // back in this tab after a while: the numbers catch up once
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState !== 'visible' || !ready || Date.now() - lastLoad < EVERY) return;
        tick();
        restartPoll();
    });
    // New numbers wait while the menu is open or a widget is held, so nothing changes under the pointer. They are
    // drawn when it closes or is let go. The widget with a tip open keeps its numbers until the tip closes.
    const later = new Set();
    const busy = () => !!(menu || press || drag || rs);
    function redraw(st, quiet) {
        if (quiet && (busy() || st === tipOn)) later.add(st); else draw(st);
    }
    function drawLater() {
        if (busy() || !later.size) return;
        later.forEach((st) => {
            if (st === tipOn) return;
            later.delete(st);
            if (live.get(st.id) === st) draw(st);
        });
    }

    // ---------- the number under the pointer ----------
    // A chart (data-tips) shows the point nearest the pointer; a bar, ring, strip block, row or tile (data-tip) shows
    // its own. The words are "number|what it is". A finger shows it while it presses and can slide along a chart.
    const tip = document.createElement('div');
    tip.className = 'wg-tip';
    tip.setAttribute('aria-hidden', 'true');
    document.body.appendChild(tip);
    let tipOn = null, scrub = null; // the widget the tip belongs to, and the chart that shows its guide line
    function showTip(st, text, x, y) {
        if (tipOn && tipOn !== st) { tipOn = st; drawLater(); }
        tipOn = st;
        const parts = String(text).split('|');
        tip.innerHTML = '<b>' + esc(parts[0]) + '</b>' + (parts[1] ? '<span>' + esc(parts[1]) + '</span>' : '');
        // it stays inside the board, and inside the window when the board is taller than the window
        const b = board.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
        const left = Math.max(b.left, 0) + 4, right = Math.min(b.right, window.innerWidth) - 4, top = Math.max(b.top, 0) + 4, bottom = Math.min(b.bottom, window.innerHeight) - 4;
        let ty = y - h - 12;
        if (ty < top) ty = y + 18;
        tip.style.transform = 'translate(' + Math.round(Math.max(left, Math.min(right - w, x - w / 2))) + 'px,' + Math.round(Math.max(top, Math.min(bottom - h, ty))) + 'px)';
        // a new tip appears where it is, it does not slide over from the last one
        if (!tip.classList.contains('is-on')) { void tip.offsetWidth; tip.classList.add('is-on'); }
    }
    function hideTip() {
        if (scrub) { scrub.classList.remove('is-scrub'); scrub = null; }
        if (!tipOn) return;
        tip.classList.remove('is-on');
        tipOn = null;
        drawLater();
    }
    function probe(e) {
        // a finger stays tied to what it first touched, so look under it to slide from bar to bar
        const at = e.pointerType === 'mouse' ? e.target : document.elementFromPoint(e.clientX, e.clientY) || e.target;
        if (editing || drag || rs || menu || galleryOpen || !at.closest) { hideTip(); return; }
        const el = at.closest('.wg'), st = el ? live.get(el.dataset.id) : null;
        const chart = at.closest('.wg-chart[data-tips]'), spot = chart ? null : at.closest('[data-tip]');
        if (scrub && scrub !== chart) { scrub.classList.remove('is-scrub'); scrub = null; }
        if (!st || (!chart && !spot)) { hideTip(); return; }
        if (chart) {
            const tips = chart.tipList || (chart.tipList = JSON.parse(chart.dataset.tips)), n = tips.length, r = chart.getBoundingClientRect();
            const i = n < 2 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left) / r.width) * (n - 1))));
            const xp = n < 2 ? 100 : (i / (n - 1)) * 100;
            let y = r.top;
            chart.querySelector('.wg-guide').style.left = xp + '%';
            const hit = chart.querySelector('.wg-hit');
            if (hit) {
                const yp = 98 - (Number(chart.dataset.vals.split(',')[i]) / Number(chart.dataset.top)) * 90;
                hit.style.left = xp + '%';
                hit.style.top = yp + '%';
                y = r.top + (r.height * yp) / 100;
            }
            chart.classList.add('is-scrub');
            scrub = chart;
            showTip(st, tips[i] || '', r.left + (r.width * xp) / 100, y);
        } else if (spot instanceof SVGElement) {
            showTip(st, spot.dataset.tip, e.clientX, e.clientY - 6);
        } else {
            // above the taller bar of a day, else above the part itself
            const r = spot.getBoundingClientRect(), tops = Array.from(spot.querySelectorAll('.wg-pair i'), (bar) => bar.getBoundingClientRect().top);
            showTip(st, spot.dataset.tip, r.left + r.width / 2, tops.length ? Math.min.apply(null, tops) : r.top);
        }
    }
    board.addEventListener('pointermove', probe);
    board.addEventListener('pointerdown', probe);
    board.addEventListener('pointerleave', hideTip);
    window.addEventListener('pointerup', (e) => { if (e.pointerType !== 'mouse') hideTip(); });
    window.addEventListener('pointercancel', hideTip);
    document.addEventListener('scroll', hideTip, { capture: true, passive: true });
    document.addEventListener('visibilitychange', hideTip);

    // ---------- small things ----------
    let toastTimer = 0, toastMs = 0, toastOver = false, toastFrom = null; // toastOver: the pointer is on it. toastFrom: what had the keyboard before it
    const toastHas = () => toastEl.contains(document.activeElement);
    // a short message at the bottom of the page; action and run give it one button (Undo). byKeys: it answers a press of a key,
    // so it names the key that leads to its button
    function toast(text, action, run, byKeys) {
        toastEl.innerHTML = '<span>' + esc(text) + '</span>' + (action ? '<button type="button" aria-keyshortcuts="F6">' + esc(action) + '</button>' + (byKeys ? '<kbd>F6</kbd>' : '') : '');
        toastEl.classList.toggle('is-high', galleryOpen);
        toastEl.classList.add('is-on');
        if (action) toastEl.querySelector('button').addEventListener('click', (e) => { run(e.detail === 0); toastAway(); });
        toastMs = action ? 10000 : 2200;
        toastWait();
    }
    // it goes after its time, counted from when the pointer and the keyboard have left it
    function toastWait() {
        clearTimeout(toastTimer);
        if (!toastOver && !toastHas()) toastTimer = setTimeout(toastAway, toastMs);
    }
    function toastAway() {
        clearTimeout(toastTimer);
        if (toastHas()) toastLeave();
        toastEl.classList.remove('is-on');
    }
    // the keyboard goes back to where it was before F6, or to the header when that is gone
    function toastLeave() {
        (toastFrom && toastFrom.isConnected ? toastFrom : document.getElementById(editing ? 'wg-done' : 'wg-edit')).focus({ preventScroll: true });
    }
    toastEl.addEventListener('pointerenter', () => { toastOver = true; toastWait(); });
    toastEl.addEventListener('pointerleave', () => { toastOver = false; toastWait(); });
    toastEl.addEventListener('focusin', (e) => { if (!toastEl.contains(e.relatedTarget)) toastFrom = e.relatedTarget; toastWait(); });
    toastEl.addEventListener('focusout', () => { if (toastEl.classList.contains('is-on')) setTimeout(toastWait); }); // the new place has the keyboard a moment later
    // F6 goes to the button of a message and back. Escape closes a tip, then the message with the keyboard on it, the menu, the
    // bar of a move, the gallery and edit mode (not while another page or a dialog is open)
    window.addEventListener('keydown', (e) => {
        if (!page.classList.contains('active') || document.querySelector('dialog[open]')) return;
        if (e.key === 'F6' && !(e.ctrlKey || e.altKey || e.metaKey || e.shiftKey)) {
            const b = toastEl.classList.contains('is-on') ? toastEl.querySelector('button') : null;
            if (!b) return;
            e.preventDefault();
            if (toastHas()) toastLeave(); else b.focus({ preventScroll: true });
            return;
        }
        if (e.key !== 'Escape') return;
        if (tipOn) hideTip();
        else if (toastHas()) toastAway();
        else if (menu) {
            const st = live.get(menu.dataset.widget);
            closeMenu();
            if (st) st.el.focus({ preventScroll: true });
        } else if (moving) endMove(true);
        else if (galleryOpen) closeGallery();
        else exitEdit();
    });
    // The board follows its own width: the window, the sidebar and the Dashboard being opened all change it.
    let seenWidth = 0;
    new ResizeObserver(() => {
        const width = board.clientWidth;
        if (width === seenWidth) return;
        seenWidth = width;
        if (!width || !ready) return;
        relayout(true);
        enter();
        if (galleryOpen) place();
    }).observe(board);
    window.addEventListener('resize', () => { if (galleryOpen) place(); });

    // the database stopped answering, or answers again (maintenance.js): the lists are read now and not at the next round
    const again = () => { if (ready && document.visibilityState === 'visible') { tick(); restartPoll(); } };

    return { load: load, again: again };
}());
// <Jun Kai end>
