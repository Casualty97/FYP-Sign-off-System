// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The look "The day sheet" for the running admin page. look.css holds how it looks, this file puts the parts of the
// Maintenance page into their new places, writes the state of each thing into data-day and draws the picture of the centre.
// It asks the server nothing and changes no words of the product. Everything here runs after the product has painted and
// writes only what is different, so a paint that changes nothing moves nothing.
(() => {
    const root = document.documentElement;
    if (root.dataset.dayReady) return;
    root.dataset.dayReady = '1';

    const $ = (sel, from) => (from || document).querySelector(sel);
    const byId = (id) => document.getElementById(id);
    const put = (el, name, value) => {
        if (value === null || value === undefined) { if (el.hasAttribute(name)) el.removeAttribute(name); } else if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value);
    };
    const say = (el, words) => { if (el.textContent !== words) el.textContent = words; };
    const vary = (el, name, value) => { if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value); };
    const make = (tag, name, html) => { const el = document.createElement(tag); if (name) el.className = name; if (html) el.innerHTML = html; return el; };
    const ms = (at) => (Number.isFinite(at) ? at : Date.parse(at));

    // ---- one state, one word, one shape: what the product says about a thing, in the ten words of look.css ----
    const PLAIN = { ok: 'ok', warn: 'warn', fail: 'fault', fault: 'fault', closed: 'closed', meant: 'closed', checking: 'checking' };
    const OFF = ['Not set up', 'Switched off'];
    function thing(el, line) {
        if (el.classList.contains('is-busy')) return 'checking';
        if (el.dataset.k === 'expected') return 'expected';
        if (el.dataset.k === 'unknown') return 'unknown';
        return PLAIN[el.dataset.s] || (OFF.includes(line) ? 'off' : 'unchecked');
    }
    function answer(s, back) { return s === 'fixing' ? (back ? 'gone' : 'checking') : PLAIN[s] || 'unchecked'; }
    function paintStatus() {
        const el = byId('mt-status');
        if (el) put(el, 'data-day', /back up$/.test(byId('mt-status-word').textContent) ? 'gone' : answer(el.dataset.s));
    }

    // ---- the parts of the page ----
    const D = { all: false, fit: '', map: '', rows: '', hw: {} };
    let page = null;

    function build() {
        page = byId('maintenance-page');
        D.block = make('div', 'day-block');
        D.block.setAttribute('aria-hidden', 'true');
        D.said = make('p', 'day-said');
        D.said.hidden = true;
        D.col = make('div', 'day-col');
        const part = (name, word) => {
            const el = make('section', 'day-part day-' + name, '<h3 id="day-' + name + '">' + word + '</h3><div></div>');
            el.setAttribute('aria-labelledby', 'day-' + name);
            D.col.append(el);
            return el.lastElementChild;
        };
        D.now = part('now', 'Now');
        D.today = part('today', 'Today');
        D.next = part('next', 'Next');
        D.fig = make('div', 'day-fig');

        // CPU, Memory, GPU and Disk as a row: a click does what a click on their tile in the picture does
        D.load = make('button', 'day-hw', MT_READ.map(([k, name]) => '<span data-k="' + k + '"><em>' + name + '</em><b></b><i><u></u></i><small></small></span>').join(''));
        D.load.type = 'button';
        D.load.addEventListener('click', () => mt.el.node.pc.click());
        MT_READ.forEach(([k]) => { D.hw[k] = $('[data-k="' + k + '"]', D.load); });

        D.fold = make('button', 'day-fold');
        D.fold.type = 'button';
        D.fold.addEventListener('click', () => {
            const open = D.next.parentElement.classList.toggle('is-open');
            D.fold.setAttribute('aria-expanded', String(open));
            D.fold.setAttribute('aria-label', open ? 'Hide details' : 'Show details');
        });
        D.fold.setAttribute('aria-expanded', 'false');
        D.fold.setAttribute('aria-label', 'Show details');

        // the line under the picture. Its two words are the product's own switch, which stands in a row that is not shown
        D.cap = make('div', 'day-cap', '<span></span><span role="group" aria-label="Show the visitor sign off as"><button type="button" data-view="map">Map</button><button type="button" data-view="twin">Live twin</button></span>');
        D.when = D.cap.firstElementChild;
        D.view = [...D.cap.querySelectorAll('button')];
        D.view.forEach((b) => b.addEventListener('click', () => mtSetView(b.dataset.view)));

        const header = $('.mt-header', page), slot = byId('mt-fault-slot');
        header.before(D.block);
        byId('mt-band').after(D.said, slot, byId('mt-local'), D.col, D.fig);
        D.now.append(byId('mt-steps'), D.load);
        D.next.append(D.fold, byId('mt-ahead'));
        D.fig.append(byId('mt-path'), D.cap);
        D.now.parentElement.after(byId('mt-part-slot'));

        // the cross of a cut line lives in the drawing of the lines
        D.cross = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        D.cross.setAttribute('class', 'day-cross');
        mt.el.svg.append(D.cross);

        // the advice folds behind its one line
        byId('mt-fault').addEventListener('click', (e) => { if (e.target.closest('.mt-adv-head') && !e.target.closest('.ui-link')) advice(); });
        byId('mt-fault').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.mt-adv-head')) { e.preventDefault(); advice(); } });
        D.today.addEventListener('click', openRow);
    }
    function advice() {
        put(page, 'data-day-advice', page.hasAttribute('data-day-advice') ? null : '');
        sync();
    }

    // ---- which form the page has now ----
    // tone: the block is there in this colour. panel: the panel of the product stands in the block, in the day, or is shut.
    // The panel belongs to the block only when it is about the fault that the sentence names
    function form() {
        const band = byId('mt-band'), fault = byId('mt-fault'), s = band.dataset.s, go = (mt.band && mt.band.said.go) || {};
        const tone = s === 'fault' || s === 'warn' ? s : null, inc = go.first || null;
        const open = !fault.hidden && fault.dataset.built === '1';
        const panel = !open ? null : tone && inc && mi.faultId === String(inc.id) ? 'block' : 'day';
        put(band, 'data-day', answer(s, !!(mt.band && mt.band.v.back)));
        put(page, 'data-day-block', tone);
        put(page, 'data-day-panel', panel);
        // the simple next step is one row: the button and the words beside it. Every other help keeps its own form
        put(page, 'data-day-step', panel === 'block' && $('.mt-do > .mt-go-q + .mt-go-why + .mt-btns .is-main', fault) ? 'one' : null);
        const slot = byId('mt-fault-slot'), before = panel === 'block' ? D.said : D.now.parentElement;
        if (slot.previousElementSibling !== before) before.after(slot);
        const head = $('.mt-adv-head', fault);
        if (head) { put(head, 'role', 'button'); put(head, 'tabindex', '0'); put(head, 'aria-expanded', String(page.hasAttribute('data-day-advice'))); }
        return { tone, inc };
    }

    // ---- the day ----
    const clock = (at) => miClock(new Date(ms(at)).toISOString());
    // "1:29 to 1:33 am": the first am or pm goes when both are the same, and so does the second day
    function span(from, to) {
        const a = clock(from), b = clock(to), tail = b.slice(-3);
        if (a === b) return b;
        const day = b.replace(/\d+:\d+ [ap]m$/, '');
        return (a.endsWith(tail) ? a.slice(0, -3) : a) + ' to ' + (day && a.startsWith(day) ? b.slice(day.length) : b);
    }
    function paintDay(rows, all) {
        const part = D.today.parentElement, none = !rows.length && all > 0;
        if (part.hidden !== none) part.hidden = none;
        const shown = D.all ? rows : rows.slice(0, 3);
        const html = !shown.length ? '<p class="day-none">' + miEsc(miNoFeedRows()) + '</p>' : shown.map((r) => {
            const inc = r.id ? miIncident(String(r.id)) : null, from = inc ? ms(inc.opened_at) : NaN, to = inc && r.done ? ms(inc.resolved_at) : Date.now();
            const mins = (to - from) / 60000, tag = r.id ? 'button' : 'div';
            // a check is a moment and has a mark, a fault lasted and has a bar
            const mark = Number.isFinite(mins) ? ' data-day="' + (r.done ? 'closed' : r.kind === 'bad' ? 'fault' : 'warn') + '" data-long="' + (mins < 5 ? 1 : mins <= 30 ? 2 : 3) + '"' : ' data-day="' + ({ bad: 'fault', look: 'warn' }[r.kind] || 'ok') + '"';
            return '<' + tag + (r.id ? ' type="button" title="Open the incident file" data-inc="' + miEsc(r.id) + '"' : '') + ' class="day-row"><time>' + miEsc(Number.isFinite(from) && r.done ? span(from, to) : miClock(r.at)) + '</time><i' + mark + '></i><b>' + miEsc(r.title) + '</b>' + (r.how ? '<span>' + miEsc(r.how) + '</span>' : '') + '</' + tag + '>';
        }).join('') + (rows.length > shown.length ? '<button type="button" class="day-more">Show all of today</button>' : '');
        if (D.rows === html) return;
        const held = D.today.contains(document.activeElement) ? document.activeElement.dataset.inc : null;
        D.rows = html;
        D.today.innerHTML = html;
        if (held) { const again = $('[data-inc="' + CSS.escape(held) + '"]', D.today); if (again) again.focus({ preventScroll: true }); }
    }
    function openRow(e) {
        if (e.target.closest('.day-more')) {
            D.all = true;
            sync();
            const next = D.today.querySelectorAll('.day-row')[3];
            if (next && next.matches('button')) next.focus({ preventScroll: true });
            return;
        }
        const row = e.target.closest('[data-inc]');
        if (!row) return;
        // the product's own row opens the file. A row further down than its list shows goes the direct way
        const own = $('[data-inc="' + CSS.escape(row.dataset.inc) + '"]', byId('mt-feed-list'));
        if (own) own.click(); else miOpenFile(row.dataset.inc);
    }
    function paintLoad() {
        MT_READ.forEach(([k]) => {
            const from = mt.el.hw[k].b.dataset.v || '', v = parseInt(from, 10), el = D.hw[k], b = $('b', el), known = Number.isFinite(v);
            const state = known && v >= 95 ? 'fault' : known && v >= 85 ? 'warn' : null;
            say(b, from);
            b.classList.toggle('is-none', !known);
            vary($('u', el), 'width', (known ? v : 0) + '%');
            put(el, 'data-day', state);
            say($('small', el), state ? (state === 'fault' ? 'Fault' : 'Needs a look') : '');
        });
    }
    function paintCaption() {
        const run = mt.overview && mt.overview.lastRun, past = mt.play && Number.isFinite(mt.play.t) ? mt.play.t : null;
        const at = past !== null ? past : Math.max(...[run && run.at, mt.healthAt].map((x) => (x ? ms(x) : NaN)).filter(Number.isFinite));
        say(D.when, Number.isFinite(at) ? 'The centre at ' + clock(at) + '.' : '');
        D.view.forEach((b) => { const own = mt.el.view[b.dataset.view]; put(b, 'aria-pressed', own.getAttribute('aria-pressed')); if (b.disabled !== own.disabled) b.disabled = own.disabled; });
    }

    // ---- the headline: 52 px, or the first smaller size that keeps it to two lines ----
    function fit() {
        const h = byId('mt-verdict'), wide = h.clientWidth;
        if (!wide) return;
        const key = [h.textContent, D.said.hidden ? '' : D.said.textContent, wide].join('|');
        if (key === D.fit) return;
        D.fit = key;
        const most = innerWidth > 1024 ? 2 : innerWidth > 480 ? 3 : 4;
        for (const size of [null, 40, 32]) {
            put(page, 'data-day-size', size);
            const high = parseFloat(getComputedStyle(h).lineHeight), lines = Math.round(h.offsetHeight / high), more = Math.round(D.said.offsetHeight / high);
            if (lines <= most && lines + more <= most + 1) break;
        }
    }

    // ---- the picture of the centre ----
    // Where the drawn thing begins and ends in its own picture (left, top, right, bottom), so a line meets the thing itself
    // and not the empty edge of the picture. All pictures are 120 by 80, the tree wall is 176 by 80
    const DRAWN = { tablets: [12.7, 6.7, 112.3, 75.3], admin: [32.7, 4.7, 87.3, 75.3], kiosk: [12.7, 4.7, 113.3, 75.3], database: [28.7, 4.7, 91.3, 75.3], email: [20.7, 12.7, 99.3, 67.3], archive: [20.7, 10.7, 99.3, 74.3], ai: [24.7, 4.7, 95.3, 75.3], pledge: [4.7, 8.7, 115.3, 65.3], tree: [2.7, 2.7, 173.3, 67.3] };
    // The visitor's way is the middle row. What reaches the visitor (tablets, email) stands on the left, the server PC with
    // what runs on it in the middle, the two walls on the right. Placed for 700 px, x is the middle of a part
    const PLACE = { email: [40, 0], ai: [200, 0], kiosk: [392, 0], tablets: [40, 1], admin: [200, 1], database: [392, 1], tree: [627, 1], pc: [200, 2], archive: [392, 2], pledge: [627, 2] };
    const PC = [112, 482], RAIL = [136, 458];
    // both ends of a line, and which piece of it is cut when one end is broken
    const ENDS = { kt: ['kiosk', 'tree', 0], ia: ['ai', 'admin', 1], ae: ['admin', 'email', 2], dp: ['database', 'pledge', 1], da: ['database', 'archive', 1], ta: ['tablets', 'admin', 0], ad: ['admin', 'database', 0], dt: ['database', 'tree', 0] };
    // the part that is broken: the one the open fault is about, else the first one in trouble. Only while the block is red
    function brokenPart(tone, inc) {
        if (tone !== 'fault') return null;
        const bad = (id) => !!id && !!mt.el.node[id] && mt.el.node[id].dataset.day === 'fault';
        const own = inc && (miPartDown(inc) || miPartOf(inc));
        return bad(own) ? own : ['database', 'admin', 'kiosk', 'email', 'tablets', 'tree', 'pledge', 'archive', 'ai'].find(bad) || null;
    }
    // how high the picture may be: from its top to the lower edge of the window, less the caption and some air
    function room() {
        const top = D.fig.getBoundingClientRect().top - page.getBoundingClientRect().top + $('.admin-header').offsetHeight;
        return Math.max(424, innerHeight - top - 64);
    }
    // a line through the points, round at its corners
    function road(pts) {
        return pts.map(([x, y], i) => {
            const p = pts[i - 1], n = pts[i + 1];
            if (!p || !n) return (p ? 'L' : 'M') + x + ' ' + y;
            const r = Math.min(12, Math.hypot(x - p[0], y - p[1]) / 2, Math.hypot(x - n[0], y - n[1]) / 2);
            const to = (q) => (x + Math.sign(q[0] - x) * r) + ' ' + (y + Math.sign(q[1] - y) * r);
            return 'L' + to(p) + 'Q' + x + ' ' + y + ' ' + to(n);
        }).join('');
    }
    function layout(big) {
        const E = mt.el, W = E.map.clientWidth;
        if (!W) return;
        const s = W / 700, gone = E.node.ai.classList.contains('is-gone');
        // the picture fills the window as far as its caption, with a larger drawing when there is room
        const H = Math.round(Math.min(room(), 520 * s)), k = s * Math.min(1.22, Math.max(1, 1 + (H / s - 424) / 436));
        const at = {}, high = [60, 68, 60].map((h, r) => (big && PLACE[big][1] === r ? 90 : h) * k), tops = [big && PLACE[big][1] === 0 ? 18 : 32];
        // 42 px for a name with its words, and the same air between the rows
        const air = (H - tops[0] - high[0] - high[1] - high[2] - 3 * 42 - 14) / 2;
        for (let r = 1; r < 3; r++) tops[r] = tops[r - 1] + high[r - 1] + 42 + air;
        Object.keys(PLACE).forEach((id) => {
            const [px, r] = PLACE[id], el = E.node[id], f = id === big ? 1.5 : 1, wide = (id === 'tree' ? 176 / 120 * (68 / 60) : 1) * 90 * k * f, tall = (r === 1 ? 68 : 60) * k * f;
            const y = tops[r] + high[r] / 2, d = DRAWN[id], z = id === 'tree' ? tall / 80 : wide / 120, half = id === 'tree' ? 88 : 60;
            // the outer parts keep their whole drawing inside the picture
            const x = Math.round(d ? Math.max((half - d[0]) * z + 2, Math.min(W - (d[2] - half) * z - 1, px * s)) : px * s);
            el.classList.toggle('day-big', id === big);
            vary(el, '--pw', Math.round(wide) + 'px');
            vary(el, '--ph', Math.round(tall) + 'px');
            vary(el, '--x', Math.round(x - el.offsetWidth / 2) + 'px');
            vary(el, '--y', Math.round(y - (id === 'pc' ? 60 : tall) / 2) + 'px');
            if (d) at[id] = { x, y, l: x + (d[0] - half) * z, r: x + (d[2] - half) * z, t: y + (d[1] - 40) * z, b: y + (d[3] - 40) * z };
        });
        const A = at, y1 = Math.round(A.admin.y) + 0.5, up = y1 - 16.5 * k, low = y1 + 16.5 * k, [xl, xr] = RAIL.map((v) => Math.round(v * s)), n = Math.round;
        // a line reaches 2 px into the drawing, which lies above it
        Object.values(A).forEach((q) => { q.l += 2; q.r -= 2; q.t += 2; });
        const y0 = n(A.kiosk.y), y2 = n(A.pledge.y);
        const way = {
            ta: [[n(A.tablets.r), y1], [n(A.admin.l), y1]], ad: [[n(A.admin.r), y1], [n(A.database.l), y1]], dt: [[n(A.database.r), y1], [n(A.tree.l), y1]],
            kt: [[n(A.kiosk.r), y0], [A.tree.x, y0], [A.tree.x, n(A.tree.t)]],
            ae: [[n(A.admin.l), n(up)], [xl, n(up)], [xl, y0], [n(A.email.r), y0]], ia: [[n(A.admin.l), n(up)], [xl, n(up)], [xl, y0], [n(A.ai.l), y0]],
            dp: [[n(A.database.r), n(low)], [xr, n(low)], [xr, y2], [n(A.pledge.l), y2]], da: [[n(A.database.r), n(low)], [xr, n(low)], [xr, y2], [n(A.archive.r), y2]]
        };
        let cross = '';
        MT_EDGES.forEach((e) => {
            const [a, b, seg] = ENDS[e], pts = way[e], cut = !!big && (a === big || b === big) && !(gone && (a === 'ai' || b === 'ai'));
            let d = road(pts);
            if (cut) {
                // a gap in the middle of the piece, with a cross in it
                const p = pts[seg], q = pts[seg + 1], m = [n((p[0] + q[0]) / 2), (p[1] + q[1]) / 2], ux = Math.sign(q[0] - p[0]) * 15, uy = Math.sign(q[1] - p[1]) * 15;
                d = road([...pts.slice(0, seg + 1), [m[0] - ux, m[1] - uy]]) + road([[m[0] + ux, m[1] + uy], ...pts.slice(seg + 1)]);
                cross += 'M' + (m[0] - 6) + ' ' + (m[1] - 6) + 'l12 12m0 -12l-12 12';
            }
            put(E.edge[e], 'd', d);
            E.edge[e].classList.toggle('is-cut', cut);
        });
        put(D.cross, 'd', cross || 'M0 0');
        const left = n(PC[0] * s), right = n(PC[1] * s);
        [['x', left], ['y', 0], ['width', right - left], ['height', H], ['rx', 6]].forEach(([a, v]) => put(E.frame, a, v));
        vary(E.pcLabel, '--x', left + 16 + 'px');
        put(E.svg, 'viewBox', '0 0 ' + W + ' ' + H);
        vary(E.map, '--day-map-h', H + 'px');
    }
    function paintMap(tone, inc, force) {
        const E = mt.el;
        Object.keys(MT_NODES).forEach((id) => put(E.node[id], 'data-day', thing(E.node[id], E.line[id] ? E.line[id].textContent : '')));
        const big = brokenPart(tone, inc), key = [big, E.map.clientWidth, room(), E.node.ai.classList.contains('is-gone')].join('|');
        if (!force && key === D.map) return;
        D.map = key;
        layout(big);
    }

    // ---- after each paint of the product ----
    let watch = null, last = { tone: null, inc: null };
    function sync() {
        if (!page) return;
        last = form();
        Object.values(mt.el.step).forEach((el) => put(el, 'data-day', thing(el, $('.mt-step-line', el).textContent)));
        const rows = miFeedRows(), check = rows.find((r) => !r.id && r.kind === 'ok'), s = byId('mt-band').dataset.s;
        // the check of the day is the second sentence, only while the first one is good news
        const more = check && !last.tone && s !== 'fixing' ? check.title + ' at ' + miClock(check.at) + '.' : '';
        say(D.said, more);
        if (D.said.hidden !== !more) D.said.hidden = !more;
        // the fault that stands above as an entry of its own is not told a second time
        paintDay(page.dataset.dayPanel === 'block' ? rows.filter((r) => String(r.id) !== mi.faultId) : rows, rows.length);
        paintLoad();
        paintCaption();
        fit();
        paintMap(last.tone, last.inc);
        // what this function wrote itself is no news
        if (watch) watch.takeRecords();
    }
    function start() {
        build();
        watch = new MutationObserver(sync);
        const on = (el, what) => watch.observe(el, what), states = ['data-s', 'data-k', 'data-v', 'hidden', 'class', 'aria-pressed', 'disabled'];
        on(byId('mt-band'), { attributes: true, attributeFilter: states, childList: true, subtree: true });
        on(byId('mt-steps'), { attributes: true, attributeFilter: states, childList: true, subtree: true });
        on(mt.el.map, { attributes: true, attributeFilter: states, subtree: true });
        on(byId('mt-fault'), { attributes: true, attributeFilter: ['hidden'], childList: true, subtree: true });
        on(byId('mt-feed-list'), { childList: true });
        on(mt.el.switcher, { attributes: true, attributeFilter: states, subtree: true });
        on(mt.el.play.when, { childList: true });
        sync();
        // the product lays its map out first, in an observer that is older than this one
        new ResizeObserver(() => { fit(); paintMap(last.tone, last.inc, true); watch.takeRecords(); }).observe(mt.el.map);
        new ResizeObserver(fit).observe(byId('mt-verdict'));
    }

    paintStatus();
    if (byId('mt-status')) new MutationObserver(paintStatus).observe(byId('mt-status'), { attributes: true, attributeFilter: ['data-s', 'hidden'], childList: true, subtree: true });
    // the Maintenance page is built the first time it opens
    if (typeof mt === 'object' && mt.built) start();
    else if (byId('mt-band')) {
        const wait = new MutationObserver(() => { if (mt.built) { wait.disconnect(); start(); } });
        wait.observe(byId('mt-band'), { childList: true });
    }
})();
// <Jun Kai end>
