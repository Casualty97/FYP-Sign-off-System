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

    const D = { all: false, fit: '', map: '', rows: '', hw: {}, shut: new Set(), hand: -9999, part: null };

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
    const STATE = { ok: 'Working', warn: 'Needs a look', fault: 'Fault', gone: 'Working again', checking: 'Checking', unchecked: 'Not checked', closed: 'Closed' };
    function paintStatus() {
        const el = byId('mt-status'), word = byId('mt-status-word');
        if (!el) return;
        const day = /back up$/.test(word.textContent) ? 'gone' : answer(el.dataset.s);
        put(el, 'data-day', day);
        if (!D.state) { D.state = make('span', 'day-state'); D.state.setAttribute('aria-hidden', 'true'); word.after(D.state); }
        say(D.state, STATE[day]);
    }

    // ---- the parts of the page ----
    let page = null;

    function build() {
        page = byId('maintenance-page');
        D.block = make('div', 'day-block');
        D.block.setAttribute('aria-hidden', 'true');
        D.said = make('p', 'day-said', '<span></span> <span aria-hidden="true"></span>');
        D.said.hidden = true;
        D.found = make('p', 'day-found');
        D.found.setAttribute('aria-hidden', 'true');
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
        D.at = make('p', 'day-at');
        D.now.after(D.at);
        D.fig = make('div', 'day-fig');
        // on a phone the picture waits behind this button
        D.show = make('button', 'day-show', 'Show the map');
        D.show.type = 'button';
        D.show.addEventListener('click', () => { const open = !D.show.hasAttribute('data-open'); put(D.show, 'data-open', open ? '' : null); say(D.show, open ? 'Hide the map' : 'Show the map'); });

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
        D.cap = make('div', 'day-cap', '<span></span><button type="button" class="day-wider"></button><span role="group" aria-label="Show the visitor sign off as"><button type="button" data-view="map">Map</button><button type="button" data-view="twin">Live twin</button></span>');
        D.when = D.cap.firstElementChild;
        D.view = [...D.cap.querySelectorAll('[data-view]')];
        D.wider = $('.day-wider', D.cap);
        D.wider.addEventListener('click', widen);
        D.view.forEach((b) => b.addEventListener('click', () => mtSetView(b.dataset.view)));

        const header = $('.mt-header', page), slot = byId('mt-fault-slot');
        header.before(D.block);
        byId('mt-band').after(D.said, D.found, slot, byId('mt-local'), D.col, D.fig);
        D.now.append(byId('mt-steps'), D.load);
        D.next.append(D.fold, byId('mt-ahead'));
        D.fig.append(D.show, byId('mt-path'), D.cap);
        // a click on an empty place of the map does the same as the small button
        mt.el.map.addEventListener('click', (e) => { if (!e.target.closest('button') && D.wider.offsetParent) widen(); });
        D.now.parentElement.after(byId('mt-part-slot'));

        // the cross of a cut line lives in the drawing of the lines
        D.cross = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        D.cross.setAttribute('class', 'day-cross');
        // the pledgeboard needs the kiosk server too. The product's table of parts says so, its map does not draw that line yet
        D.lines = { ...mt.el.edge };
        if (!D.lines.kp && maintenanceDependencies.EDGES.some((e) => e.key === 'kp')) {
            D.lines.kp = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            D.lines.kp.dataset.e = 'kp';
            mt.el.svg.append(D.lines.kp);
        }
        mt.el.svg.append(D.cross);

        // what was found folds behind its heading
        const isHead = (e) => e.target.closest('.mt-known > h4[role="button"]');
        byId('mt-fault').addEventListener('click', (e) => { if (isHead(e)) unfold(); });
        byId('mt-fault').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && isHead(e)) { e.preventDefault(); unfold(); } });
        ['pointerdown', 'keydown'].forEach((k) => page.addEventListener(k, () => { D.hand = performance.now(); }, true));
        D.today.addEventListener('click', openRow);
    }
    // where the picture stands in the document, so the keyboard meets it where the eye does: on a phone behind Now, in one
    // column and as the wide figure over the day, else beside it
    const PHONE = matchMedia('(max-width: 560px)'), COLUMN = matchMedia('(max-width: 975px), (min-width: 1025px) and (max-width: 1199px)');
    function settleFigure() {
        const by = PHONE.matches ? byId('mt-part-slot') : D.col, over = !PHONE.matches && (COLUMN.matches || page.hasAttribute('data-day-wide'));
        if ((over ? D.fig.nextElementSibling : D.fig.previousElementSibling) === by) return;
        const held = D.fig.contains(document.activeElement) ? document.activeElement : null;
        if (over) by.before(D.fig); else by.after(D.fig);
        if (held) held.focus({ preventScroll: true });
    }
    function unfold() {
        put(page, 'data-day-open', page.hasAttribute('data-day-open') ? null : '');
        sync();
    }

    // the picture over the whole width of the page, the day moves under it
    function widen() {
        put(page, 'data-day-wide', page.hasAttribute('data-day-wide') ? null : '');
        sync();
        D.wider.focus({ preventScroll: true });
    }

    // ---- which form the page has now ----
    // tone: the block is there in this colour. panel: the panel of the product stands in the block, in the day, or is shut.
    // The panel belongs to the block only when it is about the fault that the sentence names
    function form() {
        const band = byId('mt-band'), fault = byId('mt-fault'), s = band.dataset.s, go = (mt.band && mt.band.said.go) || {};
        const back = s === 'fixing' && !!mt.band && !!mt.band.v.back;
        const tone = s === 'fault' || s === 'warn' ? s : back ? 'gone' : null, inc = go.first || null;
        const open = !fault.hidden && fault.dataset.built === '1';
        const panel = !open ? null : tone && !back && inc && mi.faultId === String(inc.id) ? 'block' : 'day';
        put(band, 'data-day', answer(s, back));
        put(page, 'data-day-block', tone);
        put(page, 'data-day-panel', panel);
        // the simple next step is one row: the button and the words beside it. Every other help keeps its own form
        put(page, 'data-day-step', panel === 'block' && $('.mt-do > .mt-go-q + .mt-go-why + .mt-btns .is-main, .mt-walk > .mt-go-q + .mt-go-why + .mt-btns:last-child > [data-act="guide-checks"]:only-child', fault) ? 'one' : null);
        const slot = byId('mt-fault-slot'), before = panel === 'block' ? D.found : D.now.parentElement;
        if (slot.previousElementSibling !== before) before.after(slot);
        const head = $('.mt-known > h4', fault);
        if (head) [['role', 'button'], ['tabindex', '0'], ['aria-expanded', String(page.hasAttribute('data-day-open'))]].forEach(([k, v]) => put(head, k, panel === 'block' ? v : null));
        say(D.found, panel === 'block' ? clock(inc.opened_at) : '');
        // the panel of the server PC has no box in the picture any more, so the keyboard goes back to the row of its numbers
        if (D.part === 'pc' && !mi.part && document.activeElement === document.body) D.load.focus({ preventScroll: true });
        D.part = mi.part;
        return { tone, inc };
    }

    // a fault that the newest check did not find any more needs nobody: the panel that opened by itself closes once.
    // Whoever opens it by hand keeps it open
    function settle() {
        const back = byId('mt-band').dataset.s === 'fixing' && mt.band && mt.band.v.back, id = mi.faultId, inc = back && id ? miIncident(id) : null;
        if (!inc || miDone(inc) || byId('mt-fault').hidden || D.shut.has(id)) return;
        D.shut.add(id);
        if (performance.now() - D.hand > 1500) miHideFault();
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
    // an open fault lasts until now. One that the newest check did not find any more lasted until it was last seen
    function lasted(inc) {
        const done = miDone(inc), over = !done && ['gone', 'fixed'].includes(miOver(inc));
        return { from: ms(inc.opened_at), to: done ? ms(inc.resolved_at) : over ? ms(inc.last_seen_at) : Date.now(), past: done || over };
    }
    // the incidents, newest first by their end. named: the one that the headline speaks about, so its row does not explain it again
    function paintDay(rows, above, named) {
        const part = D.today.parentElement, none = !rows.length && above;
        if (part.hidden !== none) part.hidden = none;
        const list = rows.map((r) => {
            const inc = miIncident(String(r.id));
            return { r, ...(inc ? lasted(inc) : { from: NaN, to: r.ms, past: r.done }) };
        }).sort((p, q) => q.to - p.to);
        const shown = D.all ? list : list.slice(0, 3);
        const html = !shown.length ? '<p class="day-none">' + (incidentsError ? 'Could not be read just now.' : incidentsLoadedAt ? 'No incidents in the past 7 days.' : 'Loading incidents') + '</p>' : shown.map(({ r, from, to, past }) => {
            const mins = (to - from) / 60000;
            // a fault lasted, so it has a bar in one of three lengths
            const bar = 'data-day="' + (past ? 'closed' : r.kind === 'bad' ? 'fault' : 'warn') + '" data-long="' + (mins > 30 ? 3 : mins >= 5 ? 2 : 1) + '"', how = r.how ? '<span' + (named === String(r.id) ? ' class="day-hide"' : '') + '>' + miEsc(r.how) + '</span>' : '';
            return '<button type="button" title="Open the incident file" data-inc="' + miEsc(r.id) + '" class="day-row"><time>' + miEsc(Number.isFinite(from) && Number.isFinite(to) && past ? span(from, to) : miClock(r.at)) + '</time><i ' + bar + '></i><b>' + miEsc(r.title) + '</b>' + how + '</button>';
        }).join('') + (list.length > shown.length ? '<button type="button" class="day-more">Show all of today</button>' : '');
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
        let worst = null;
        MT_READ.forEach(([k]) => {
            const from = mt.el.hw[k].b.dataset.v || '', v = parseInt(from, 10), el = D.hw[k], b = $('b', el), known = Number.isFinite(v);
            const state = known && v >= 95 ? 'fault' : known && v >= 85 ? 'warn' : null;
            say(b, from);
            b.classList.toggle('is-none', !known);
            vary($('u', el), 'width', (known ? v : 0) + '%');
            put(el, 'data-day', state);
            say($('small', el), state ? STATE[state] : '');
            if (state && worst !== 'fault') worst = state;
        });
        put(mt.el.pcLabel, 'data-day', worst);
    }
    function paintCaption() {
        const run = mt.overview && mt.overview.lastRun, past = mt.play && Number.isFinite(mt.play.t) ? mt.play.t : null;
        const at = past !== null ? past : Math.max(...[run && run.at, mt.healthAt].map((x) => (x ? ms(x) : NaN)).filter(Number.isFinite));
        say(D.when, Number.isFinite(at) ? 'The centre at ' + clock(at) + '.' : '');
        const wide = page.hasAttribute('data-day-wide');
        // the live twin has a larger view of its own
        say(D.wider, wide ? 'Smaller view' : 'Larger view');
        if (D.wider.hidden !== (!wide && !mt.el.twin.hidden)) D.wider.hidden = !wide && !mt.el.twin.hidden;
        D.view.forEach((b) => { const own = mt.el.view[b.dataset.view]; put(b, 'aria-pressed', own.getAttribute('aria-pressed')); if (b.disabled !== own.disabled) b.disabled = own.disabled; });
    }

    // ---- the headline: the short good news 72 px, else 52 px or the first smaller size that keeps it to two lines ----
    function fit() {
        const h = byId('mt-verdict'), wide = h.clientWidth, good = byId('mt-band').dataset.day === 'ok';
        if (!wide) return;
        const key = [h.textContent, good, wide, innerHeight].join('|');
        if (key === D.fit) return;
        D.fit = key;
        const most = innerWidth > 1024 ? 2 : innerWidth > 480 ? 3 : 4;
        for (const size of good ? ['72', null, '40', '32'] : [null, '40', '32']) {
            put(page, 'data-day-size', size);
            const css = getComputedStyle(h), lines = Math.round((h.offsetHeight - parseFloat(css.paddingTop)) / parseFloat(css.lineHeight));
            if (lines <= (size !== '72' ? most : PHONE.matches ? 2 : 1)) break;
        }
    }

    // ---- the picture of the centre ----
    // Where the drawn thing begins and ends in its own picture (left, top, right, bottom), so a line meets the thing itself
    // and not the empty edge of the picture. All pictures are 120 by 80, the tree wall is 176 by 80
    const DRAWN = { tablets: [12.7, 6.7, 112.3, 75.3], admin: [32.7, 4.7, 87.3, 75.3], kiosk: [12.7, 4.7, 113.3, 75.3], database: [28.7, 4.7, 91.3, 75.3], email: [20.7, 12.7, 99.3, 67.3], archive: [20.7, 10.7, 99.3, 74.3], ai: [24.7, 4.7, 95.3, 75.3], pledge: [4.7, 8.7, 115.3, 65.3], tree: [2.7, 2.7, 173.3, 67.3] };
    // The visitor's way is the middle row. What reaches the visitor (tablets, email) stands on the left, the server PC with
    // what runs on it in the middle, the two walls on the right. Placed for 700 px, x is the middle of a part
    // While the local AI is on it stands beside the kiosk server, else the kiosk server has the upper row for itself
    const PLACE = { email: [40, 0], ai: [200, 0], kiosk: [392, 0], tablets: [40, 1], admin: [200, 1], database: [392, 1], tree: [627, 1], archive: [296, 2], pledge: [627, 2] };
    const PC = [112, 482], RAIL = [136, 458];
    // both ends of a line, and which piece of it is cut when the first or the second end is broken. The kiosk server has one
    // trunk for its two lines, so the trunk is cut once, in the line to the tree wall
    const ENDS = { kt: ['kiosk', 'tree', 0, 1], kp: ['kiosk', 'pledge', null, 2], ia: ['ai', 'admin', 1, 1], ae: ['admin', 'email', 2, 2], dp: ['database', 'pledge', 1, 1], da: ['database', 'archive', 1, 1], ta: ['tablets', 'admin', 0, 0], ad: ['admin', 'database', 0, 0], dt: ['database', 'tree', 0, 0] };
    // the part that is broken: the one the open fault is about, else the first one in trouble. Only while the block is red
    function brokenPart(tone, inc) {
        if (tone !== 'fault') return null;
        const bad = (id) => !!id && !!mt.el.node[id] && mt.el.node[id].dataset.day === 'fault';
        const own = inc && (miPartDown(inc) || miPartOf(inc));
        return bad(own) ? own : ['database', 'admin', 'kiosk', 'email', 'tablets', 'tree', 'pledge', 'archive', 'ai'].find(bad) || null;
    }
    // how high the picture may be: from its top to the lower edge of the window, less the caption and some air
    const least = () => (innerHeight < 800 ? 344 : 424);
    function room() {
        const top = D.fig.getBoundingClientRect().top - page.getBoundingClientRect().top + $('.admin-header').offsetHeight;
        return Math.max(least(), innerHeight - top - 64);
    }
    // a line through the points, round at its corners
    function road(pts) {
        return pts.map(([x, y], i) => {
            const p = pts[i - 1], n = pts[i + 1];
            if (!p || !n) return (p ? 'L' : 'M') + x + ' ' + y;
            // two curves share a piece, an end piece has only one
            const r = Math.min(12, Math.hypot(x - p[0], y - p[1]) / (i > 1 ? 2 : 1), Math.hypot(x - n[0], y - n[1]) / (i < pts.length - 2 ? 2 : 1));
            const to = (q) => (x + Math.sign(q[0] - x) * r) + ' ' + (y + Math.sign(q[1] - y) * r);
            return 'L' + to(p) + 'Q' + x + ' ' + y + ' ' + to(n);
        }).join('');
    }
    function layout(big) {
        const E = mt.el, W = E.map.clientWidth;
        if (!W) return;
        if (W < 460) { column(big, W); return; }
        const s = W / 700, gone = E.node.ai.classList.contains('is-gone');
        const place = { ...PLACE, kiosk: gone ? [297, 0] : PLACE.kiosk };
        // the drawing is as large as the width and the height allow. 42 px stay for a name with its words, 24 px between rows
        const H = Math.round(Math.min(room(), Math.max(least(), 480 * Math.min(page.hasAttribute('data-day-wide') ? 1 : 1.2, s)))), row = big ? place[big][1] : -1, first = row === 0 ? 18 : 32;
        const parts = [60, 68, 60].map((h, r) => (row === r ? 90 : h)), sum = parts[0] + parts[1] + parts[2];
        const k = Math.max(0.7, Math.min(1.22 * s, (H - first - 3 * 42 - 14 - 48) / sum));
        const at = {}, high = parts.map((h) => h * k), tops = [first], air = (H - first - sum * k - 3 * 42 - 14) / 2;
        for (let r = 1; r < 3; r++) tops[r] = tops[r - 1] + high[r - 1] + 42 + air;
        Object.keys(place).forEach((id) => {
            const [px, r] = place[id], el = E.node[id], f = id === big ? 1.5 : 1, wide = (id === 'tree' ? 176 / 120 * (68 / 60) : 1) * 90 * k * f, tall = (r === 1 ? 68 : 60) * k * f;
            const y = tops[r] + high[r] / 2, d = DRAWN[id], z = id === 'tree' ? tall / 80 : wide / 120, half = id === 'tree' ? 88 : 60;
            // the outer parts keep their whole drawing and their words inside the picture, and the large octagon keeps off the name
            // of the server PC
            const x = Math.round(Math.max((half - d[0]) * z + 2, 40, Math.min(W - Math.max((d[2] - half) * z + 1, 64), id === big && r === 0 && id !== 'email' ? Math.max(px * s, PC[0] * s + 112 + wide / 2) : px * s)));
            el.classList.toggle('day-big', id === big);
            vary(el, '--pw', Math.round(wide) + 'px');
            vary(el, '--ph', Math.round(tall) + 'px');
            vary(el, '--x', Math.round(x - el.offsetWidth / 2) + 'px');
            vary(el, '--y', Math.round(y - tall / 2) + 'px');
            at[id] = { x, y, l: x + (d[0] - half) * z, r: x + (d[2] - half) * z, t: y + (d[1] - 40) * z, b: y + (d[3] - 40) * z };
        });
        const A = at, left = Math.round(PC[0] * s), right = Math.round(PC[1] * s), y1 = Math.round(A.admin.y) + 0.5, up = y1 - 16.5 * k, low = y1 + 16.5 * k, [xl, xr] = RAIL.map((v) => Math.round(v * s)), n = Math.round;
        // a line reaches 2 px into the drawing, which lies above it
        Object.values(A).forEach((q) => { q.l += 2; q.r -= 2; q.t += 2; });
        // the trunk of the kiosk server branches between the box and the tree wall. The branch down passes under the line of the
        // visitors, and it meets the pledgeboard over the line from the database
        const y0 = n(A.kiosk.y), y2 = n(A.pledge.y), bx = n((right + A.tree.l) / 2), y3 = y2 - n(12 * Math.min(1, k)), two = !!D.lines.kp;
        const way = {
            ta: [[n(A.tablets.r), y1], [n(A.admin.l), y1]], ad: [[n(A.admin.r), y1], [n(A.database.l), y1]], dt: [[n(A.database.r), y1], [n(A.tree.l), y1]],
            kt: [[n(A.kiosk.r), y0], ...(two ? [[bx, y0]] : []), [A.tree.x, y0], [A.tree.x, n(A.tree.t)]], kp: [[bx - 12, y0], [bx, y0], [bx, y3], [n(A.pledge.l), y3]],
            ae: [[n(A.admin.l), n(up)], [xl, n(up)], [xl, y0], [n(A.email.r), y0]], ia: [[n(A.admin.l), n(up)], [xl, n(up)], [xl, y0], [n(A.ai.l), y0]],
            dp: [[n(A.database.r), n(low)], [xr, n(low)], [xr, y2], [n(A.pledge.l), y2]], da: [[n(A.database.r), n(low)], [xr, n(low)], [xr, y2], [n(A.archive.r), y2]]
        };
        draw(way, big, { W, H, x: left, y: 0, r: right, b: H }, ENDS, { kp: [1, y1] });
    }
    // a phone: the visitor's way runs from top to bottom. A line leaves under the words of a part, so it never runs through them
    const ROWS = { email: [2, 0], tablets: [1, 0], ai: [0, 1], admin: [1, 1], kiosk: [0, 2], database: [1, 2], archive: [2, 2], pledge: [0, 3], tree: [1, 3] };
    const PIECE = { ...ENDS, kt: ['kiosk', 'tree', null, 2], kp: ['kiosk', 'pledge', 0, 1], ia: ['ai', 'admin', 0, 0], ae: ['admin', 'email', 1, 1], dp: ['database', 'pledge', null, 1], da: ['database', 'archive', 0, 0], dt: ['database', 'tree', 0, 1] };
    function column(big, W) {
        const E = mt.el, at = {}, n = Math.round, cols = [58, n(W / 2), W - 58], tops = [], highs = [], trunk = big === 'kiosk' || big === 'database' ? 36 : 0;
        let y = 0;
        // under the server PC there is room for the branches of two trunks, and for a cross when one of them is cut
        for (let r = 0; r < 4; r++) { tops[r] = y; highs[r] = big && ROWS[big][1] === r ? 74 : r === 3 ? 68 : 54; y += highs[r] + 42 + [56, 34, 52 + trunk, 0][r]; }
        Object.keys(ROWS).forEach((id) => {
            const [c, r] = ROWS[id], el = E.node[id], wall = id === 'tree', f = id === big ? 1.37 : 1, wide = wall ? 150 : 81 * f, high = wall ? 68 : 54 * f, x = wall ? cols[1] + 46 : Math.max(cols[c], wide / 2 + 12), half = wall ? 88 : 60, z = wide / half / 2, d = DRAWN[id], mid = tops[r] + highs[r] / 2;
            el.classList.toggle('day-big', id === big);
            [['--pw', wide], ['--ph', high], ['--x', x - el.offsetWidth / 2], ['--y', mid - high / 2]].forEach(([k, v]) => vary(el, k, n(v) + 'px'));
            at[id] = { x: n(x), y: n(mid), l: n(x + (d[0] - half) * z) + 2, r: n(x + (d[2] - half) * z) - 2, t: n(mid + (d[1] - 40) * z) + 2, under: n(mid - high / 2) + el.offsetHeight + 4 };
        });
        const A = at, M = cols[1], two = !!D.lines.kp, kx = 46, px = 76, low = tops[3] - 14, up = low - 24, by = A.tree.l - 28;
        draw({
            ta: [[M, A.tablets.under], [M, A.admin.t]], ad: [[M, A.admin.under], [M, A.database.t]], dt: [[M, A.database.under], [M, up], [M, A.tree.t]],
            dp: [[M, up - 12], [M, up], [px, up], [px, A.pledge.t]], kp: [[kx, A.kiosk.under], [kx, low], [kx, A.pledge.t]],
            kt: [[kx, two ? low - 12 : A.kiosk.under], [kx, low], [by, low], [by, A.tree.y], [A.tree.l, A.tree.y]], ia: [[A.ai.r, A.admin.y], [A.admin.l, A.admin.y]],
            ae: [[A.admin.r, A.admin.y], [A.email.x, A.admin.y], [A.email.x, A.email.under]], da: [[A.database.r, A.database.y], [A.archive.l, A.database.y]]
        }, big, { W, H: Math.max(y, A.tree.under, A.pledge.under), x: 0, y: tops[1] - 34, r: W, b: tops[2] + highs[2] + 48 }, two ? PIECE : { ...PIECE, kt: ['kiosk', 'tree', 0, 2] }, { dp: [2, low] });
    }
    // the lines and the box of the server PC. The piece of a line that is cut has a gap with a cross in its middle.
    // under: where a line passes under another one, as the number of its piece and the height of the other line
    function draw(way, big, box, ends, under) {
        const E = mt.el, n = Math.round, gone = E.node.ai.classList.contains('is-gone'), day = (id) => E.node[id].dataset.day;
        let cross = '';
        Object.keys(D.lines).forEach((e) => {
            const [a, b, segA, segB] = ends[e], pts = way[e], cut = !!big && (a === big || b === big) && !(gone && (a === 'ai' || b === 'ai')), seg = a === big ? segA : segB, holes = [];
            if (under[e]) holes.push([under[e][0], [pts[under[e][0]][0], under[e][1]], 6]);
            if (cut && seg !== null) {
                // a piece over the edge of the server PC has the cross on its longer side
                const p = [...pts[seg]], q = [...pts[seg + 1]], i = p[0] === q[0] ? 1 : 0, edge = (i ? [box.y, box.b] : [box.x, box.r]).find((v) => v > Math.min(p[i], q[i]) + 1 && v < Math.max(p[i], q[i]) - 1);
                if (edge) { if (Math.abs(edge - p[i]) > Math.abs(q[i] - edge)) q[i] = edge; else p[i] = edge; }
                const m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
                m[i] = n(m[i]);
                holes.push([seg, m, 15]);
                cross += 'M' + (m[0] - 6) + ' ' + (m[1] - 6) + 'l12 12m0 -12l-12 12';
            }
            // one road from hole to hole
            let d = '', run = [pts[0]];
            pts.slice(1).forEach((to, i) => {
                const from = pts[i], ux = Math.sign(to[0] - from[0]), uy = Math.sign(to[1] - from[1]);
                holes.filter((h) => h[0] === i).sort((g, h) => (g[1][0] - h[1][0]) * ux + (g[1][1] - h[1][1]) * uy).forEach(([, m, half]) => {
                    d += road([...run, [m[0] - ux * half, m[1] - uy * half]]);
                    run = [[m[0] + ux * half, m[1] + uy * half]];
                });
                run.push(to);
            });
            put(D.lines[e], 'd', d + road(run));
            const idle = !cut && [a, b].some((id) => day(id) === 'expected'), list = D.lines[e].classList;
            list.toggle('is-cut', cut);
            list.toggle('day-idle', idle);
            list.toggle('day-way', !cut && !idle && (e === 'ta' || e === 'ad' || (e === 'dt' && day('tree') === 'ok')));
        });
        put(D.cross, 'd', cross || 'M0 0');
        [['x', box.x], ['y', box.y], ['width', box.r - box.x], ['height', box.b - box.y], ['rx', 6]].forEach(([a, v]) => put(E.frame, a, v));
        vary(E.pcLabel, '--x', box.x + (box.x ? 16 : 12) + 'px');
        vary(E.pcLabel, '--y', box.y + 8 + 'px');
        put(E.svg, 'viewBox', '0 0 ' + box.W + ' ' + box.H);
        vary(E.map, '--day-map-h', box.H + 'px');
    }
    function paintMap(tone, inc, force) {
        const E = mt.el;
        Object.keys(MT_NODES).forEach((id) => put(E.node[id], 'data-day', thing(E.node[id], E.line[id] ? E.line[id].textContent : '')));
        const big = brokenPart(tone, inc), key = [big, E.map.clientWidth, room(), E.node.ai.classList.contains('is-gone'), ...Object.keys(PLACE).map((id) => E.node[id].dataset.day + (E.line[id] ? E.line[id].textContent : ''))].join('|');
        if (!force && key === D.map) return;
        D.map = key;
        layout(big);
    }

    // ---- the live twin ----
    // The scene of the product leaves room for its labels at both sides. Here the stage is wider than the frame and moved, so
    // the parts themselves reach both sides of the frame, always all of them
    const LABEL = { admin: 'admin', kiosk: 'kiosk', db: 'database', ai: 'ai', archive: 'archive', tree: 'tree', pledge: 'pledge', email: 'email' };
    const TWIN = { key: '', turns: 0, looks: null, x: 0, y: 0, w: 0, h: 0 };
    function twinLabels() {
        const E = mt.el, set = byId('mt-twin-labels'), lines = $('.links', set).children, W = E.views.clientWidth, H = E.views.clientHeight, inPage = E.twin.parentElement === E.views;
        [...set.querySelectorAll('.lab[data-part]')].forEach((el, i) => {
            const words = $('.sub', el).textContent, own = { ok: 'ok', warn: 'warn', bad: 'fault' }[el.dataset.s] || (OFF.includes(words) ? 'off' : words === 'Not monitored' ? 'unknown' : 'unchecked'), node = LABEL[el.dataset.part];
            // the map knows more about a part than the scene: not watched, switched off, or without what it needs. Not in the playback
            put(el, 'data-day', node && !mt.play ? E.node[node].dataset.day : own);
            const [x, y] = (el.style.translate || '0px 0px').split(' ').map(parseFloat), l = x + TWIN.x, r = l + el.offsetWidth, t = (y || 0) + TWIN.y;
            // a name a little over the edge of the frame comes back into it, one far outside goes
            const push = !inPage ? 0 : l < 0 ? -l : r > W ? W - r : 0, cut = inPage && (Math.abs(push) > 60 || t < -8 || t + el.offsetHeight > H + 8);
            vary(el, '--nx', Math.round(cut ? 0 : push) + 'px');
            el.classList.toggle('day-cut', cut);
            if (lines[i]) lines[i].classList.toggle('day-cut', cut || (inPage && el.dataset.part === 'hw'));
        });
    }
    function twinStage() {
        const E = mt.el;
        [['--tx', TWIN.x], ['--ty', TWIN.y], ['--tw', TWIN.w], ['--th', TWIN.h], ['--fw', E.views.clientWidth], ['--fh', E.views.clientHeight]].forEach(([k, v]) => vary(E.twin, k, Math.round(v) + 'px'));
    }
    function paintTwin() {
        const E = mt.el;
        if (!mt.twin || E.twin.hidden || E.twin.parentElement !== E.views) return;
        const W = E.views.clientWidth, H = E.views.clientHeight, key = [W, H].join('|');
        if (!TWIN.looks) {
            // the labels keep off the strip of the stage that lies left of the frame
            const strip = make('i', 'day-strip');
            E.twin.append(strip);
            mt.twin.setAvoid(strip);
            TWIN.looks = new MutationObserver(twinLabels);
            TWIN.looks.observe(byId('mt-twin-labels'), { attributes: true, attributeFilter: ['style', 'hidden', 'data-s'], childList: true, subtree: true });
            // the scene writes the size of its canvas each time it fits itself
            new MutationObserver(twinPlace).observe(byId('mt-twin-canvas'), { attributes: true, attributeFilter: ['width', 'height'] });
        }
        if (W && key !== TWIN.key) {
            Object.assign(TWIN, { key, turns: 0, w: W * 1.2, h: H, x: -W * 0.2, y: 0 });
            twinStage();
        }
        twinLabels();
    }
    function twinPlace() {
        const E = mt.el;
        if (!mt.twin || E.twin.hidden || E.twin.parentElement !== E.views || !TWIN.key) return;
        const W = E.views.clientWidth, H = E.views.clientHeight, list = Object.values(mt.twin.partRects());
        if (!list.length || !W) return;
        const l = Math.min(...list.map((r) => r.l)), r = Math.max(...list.map((q) => q.r)), t = Math.min(...list.map((q) => q.t)), b = Math.max(...list.map((q) => q.b));
        const keep = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        // wider until the parts reach both sides of the frame, at most four times
        if (TWIN.turns < 4 && Math.abs(r - l - (W - 12)) > 8) { TWIN.turns++; TWIN.w = keep(TWIN.w + (W - 12) - (r - l), W, W * 2); }
        TWIN.x = keep(W / 2 - (l + r) / 2, W - TWIN.w, 0);
        // as much air over the parts as under them
        TWIN.y = H / 2 - (t + b) / 2;
        twinStage();
        twinLabels();
        mt.twin.setAvoid($('.day-strip', E.twin));
    }

    // ---- after each paint of the product ----
    let watch = null, last = { tone: null, inc: null };
    function sync() {
        if (!page) return;
        settle();
        last = form();
        settleFigure();
        Object.values(mt.el.step).forEach((el) => put(el, 'data-day', thing(el, $('.mt-step-line', el).textContent)));
        const rows = miFeedRows(), check = rows.find((r) => r.done === undefined && r.kind === 'ok'), s = byId('mt-band').dataset.s, run = mt.overview && mt.overview.lastRun;
        // good news: the check and the sentence of the product in one line. The sentence itself is read aloud where it stands
        const more = check && !last.tone && s !== 'fixing' ? check.title + '.' : '';
        say(D.said.firstElementChild, more);
        say(D.said.lastElementChild, more ? byId('mt-verdict-sub').textContent : '');
        if (D.said.hidden !== !more) D.said.hidden = !more;
        put(page, 'data-day-said', more ? '' : null);
        // when the newest check was. Only while the page has a block, the good news says "just now" by itself
        say(D.at, last.tone && run && !mt.failed ? clock(run.at) : '');
        // Now shows the newest check, so it is no entry of today. Nor is the fault that has an entry of its own
        const fault = page.dataset.dayPanel ? mi.faultId : null, go = (last.tone === 'gone' && mt.band.said.go) || {}, named = go.first || go.back;
        paintDay(rows.filter((r) => r.done !== undefined && !(fault && String(r.id) === fault)), !!fault, named ? String(named.id) : '');
        paintLoad();
        paintCaption();
        fit();
        paintMap(last.tone, last.inc);
        paintTwin();
        // an incident that is open as an entry of the day has its time in the margin too
        const own = page.dataset.dayPanel === 'day' && mi.faultId ? miIncident(String(mi.faultId)) : null, t = own && lasted(own);
        put(byId('mt-fault'), 'data-day-at', t && Number.isFinite(t.from) && Number.isFinite(t.to) ? (t.past ? span(t.from, t.to) : clock(own.opened_at)) : null);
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
        on(mt.el.play.box, { attributes: true, attributeFilter: ['hidden'] });
        on(mt.el.twin, { attributes: true, attributeFilter: ['hidden'] });
        on($('.mt-twin-wait', mt.el.twin), { attributes: true, attributeFilter: ['hidden'] });
        sync();
        // the product lays its map out first, in an observer that is older than this one
        new ResizeObserver(() => { fit(); paintMap(last.tone, last.inc, true); paintTwin(); watch.takeRecords(); }).observe(mt.el.map);
        new ResizeObserver(fit).observe(byId('mt-verdict'));
        [PHONE, COLUMN].forEach((m) => m.addEventListener('change', sync));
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

// ==================== the other pages ====================
// The other pages of the look. The Dashboard gets its answer as a sentence, the bars of the last 30 days and, with
// a fault, the block of colour that Maintenance has. Hardware gets one state for each part. Everything runs after the
// product has painted and writes only what is different, so a paint that changes nothing moves nothing.
// One question goes to the server: the sign offs per day, when the Dashboard shows and when the product reads its own numbers again.
(() => {
    const root = document.documentElement;
    if (root.dataset.dayPages) return;
    root.dataset.dayPages = '1';

    const $ = (sel, from) => (from || document).querySelector(sel);
    const byId = (id) => document.getElementById(id);
    const put = (el, name, value) => {
        if (value === null || value === undefined) { if (el.hasAttribute(name)) el.removeAttribute(name); } else if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value);
    };
    const say = (el, words) => { if (el.textContent !== words) el.textContent = words; };
    const vary = (el, name, value) => { if (el.style.getPropertyValue(name) !== value) el.style.setProperty(name, value); };
    const make = (tag, name, html) => { const el = document.createElement(tag); if (name) el.className = name; if (html) el.innerHTML = html; return el; };
    const hide = (el, on) => { if (el.hidden !== on) el.hidden = on; };

    // ==================== the Dashboard ====================
    const page = byId('dashboard-page'), answer = byId('wg-answer'), board = byId('wg-board'), updated = byId('dashboard-updated');
    const B = { days: null, bad: false, busy: false, asked: 0, again: false, at: -1, fit: '' };

    // ---- its new parts ----
    const block = make('div', 'day-block');
    block.setAttribute('aria-hidden', 'true');
    const count = make('div', 'day-count');
    count.hidden = true;
    const bars = make('section', 'day-bars', '<h3 id="day-bars-name">Sign offs per day, the last 30 days</h3>' +
        '<div class="day-plot" tabindex="0" role="img"><i class="day-scale"><span></span></i><div class="day-days"></div></div><div class="day-see"></div>' +
        '<div class="ui-sr-only"><table><caption>Sign offs per day, the last 30 days</caption><tbody></tbody></table></div>');
    bars.setAttribute('aria-labelledby', 'day-bars-name');
    bars.hidden = true;
    const plot = $('.day-plot', bars), scale = $('.day-scale', bars), days = $('.day-days', bars), see = $('.day-see', bars), table = $('tbody', bars);
    const tip = make('div', 'day-tip', '<b></b><span></span>');
    tip.setAttribute('aria-hidden', 'true');
    plot.append(tip);
    $('.wg-header', page).before(block);
    answer.before(count);
    answer.after(bars);

    // ---- the numbers of the bars ----
    // The answer holds one label per day ("Fri", a new line, "Dec 4") and one count, the last day is today
    function read(data) {
        const names = data && data.labels, list = data && data.feedbackData;
        if (!Array.isArray(names) || !Array.isArray(list) || !names.length || names.length !== list.length) return null;
        const out = names.map((name, i) => { const [week, date = ''] = String(name).split('\n'); return { week, date, n: Number(list[i]) }; });
        // a count that is no number is not known, and what is not known is never drawn as nothing
        return list.every((v) => v !== null && v !== '') && out.every((d) => Number.isFinite(d.n) && d.n >= 0) ? out : null;
    }
    async function ask() {
        if (B.busy) { B.again = true; return; }
        B.busy = true;
        B.asked = Date.now();
        try {
            const reply = await fetch('/api/admin/visitor-trends?range=month', { cache: 'no-store' }), json = await reply.json();
            B.days = reply.ok && json.success ? read(json.data) : null;
        } catch { B.days = null; }
        B.bad = !B.days;
        B.busy = false;
        paint();
        if (B.again) { B.again = false; ask(); }
    }

    // ---- the words under the bars: only what the numbers show ----
    const WEEK = { Mon: 'Monday', Tue: 'Tuesday', Wed: 'Wednesday', Thu: 'Thursday', Fri: 'Friday', Sat: 'Saturday', Sun: 'Sunday' };
    const MONTH = { Jan: 'January', Feb: 'February', Mar: 'March', Apr: 'April', May: 'May', Jun: 'June', Jul: 'July', Aug: 'August', Sep: 'September', Oct: 'October', Nov: 'November', Dec: 'December' };
    const longDay = (d) => { const [month, day] = d.date.split(' '); return (WEEK[d.week] || d.week) + ', ' + day + ' ' + (MONTH[month] || month); };
    function whatToSee(list) {
        const most = Math.max(...list.map((d) => d.n)), best = list.filter((d) => d.n === most), some = list.filter((d) => d.n > 0);
        // the product's own words for an empty line
        if (!some.length) return 'No feedback in this period.';
        if (some.length < 3) return '';
        // a day of the week that had none each time, while the others had some
        const none = Object.keys(WEEK).filter((w) => { const mine = list.filter((d) => d.week === w); return mine.length > 2 && mine.every((d) => !d.n); }).map((w) => WEEK[w] + 's');
        const quiet = none.length && none.length < 4 ? none.join(', ').replace(/, ([^,]*)$/, ' and $1') + ' had none' : '';
        const top = best.length === 1 ? (list.at(-1) === best[0] ? 'Today' : longDay(best[0])) + (list.at(-1) === best[0] ? ' is' : ' was') + ' the busiest day, with ' + most.toLocaleString() + ' sign offs' : '';
        return top && quiet ? top + '. ' + quiet + '.' : top || quiet ? (top || quiet) + '.' : '';
    }
    // a round number at or under the highest day, for the one line across the bars
    const roundUnder = (n) => { const p = 10 ** Math.floor(Math.log10(n)); return [8, 6, 5, 4, 3, 2, 1].map((k) => k * p).find((v) => v <= n); };

    function paintBars() {
        const list = B.days, most = list ? Math.max(...list.map((d) => d.n)) : 0;
        hide(bars, !list && !B.bad);
        hide(plot, !list);
        put(bars, 'data-empty', list && !most ? '' : null);
        say(see, list ? whatToSee(list) : B.bad ? 'Could not be read just now.' : '');
        hide(see, !see.textContent);
        if (!list) { table.textContent = ''; return; }
        put(plot, 'aria-label', 'Sign offs per day, the last 30 days. ' + see.textContent);
        while (days.children.length > list.length) days.lastElementChild.remove();
        while (days.children.length < list.length) days.append(make('div', 'day-bar', '<b></b><i></i><span></span>'));
        const line = most >= 2 ? roundUnder(most) : 0, first = list.findIndex((d) => d.n === most);
        hide(scale, !line);
        if (line) { vary(scale, '--at', ((line / most) * 100).toFixed(2) + '%'); say(scale.firstElementChild, line.toLocaleString()); }
        list.forEach((d, i) => {
            const el = days.children[i], [number, bar, name] = el.children, last = i === list.length - 1;
            vary(bar, 'height', most ? ((d.n / most) * 100).toFixed(2) + '%' : '0%');
            vary(el, '--at', bar.style.height);
            put(el, 'data-today', last ? '' : null);
            // only the highest day has its number, the others show theirs under the pointer
            say(number, most && i === first ? most.toLocaleString() : '');
            // each Monday has its date, and today its name. A Monday too near to today leaves its place to it
            const words = last ? 'Today' : d.week === 'Mon' && list.length - 1 - i > 3 ? d.date : '';
            if (name.dataset.t !== words) { name.dataset.t = words; name.innerHTML = words && !last ? '<em>Mon, </em>' : ''; name.append(words); }
        });
        const html = list.map((d) => '<tr><th scope="row">' + longDay(d) + '</th><td>' + d.n.toLocaleString() + '</td></tr>').join('');
        if (table.dataset.k !== list.map((d) => d.date + d.n).join()) { table.dataset.k = list.map((d) => d.date + d.n).join(); table.innerHTML = html; }
        if (B.at >= 0) point(B.at);
    }

    // ---- the number of the day under the pointer, or of the day the arrow keys are on ----
    function point(i) {
        const list = B.days || [], d = list[i], was = $('.day-bar.is-on', days);
        B.at = d ? i : -1;
        if (was && was !== days.children[i]) was.classList.remove('is-on');
        plot.classList.toggle('is-read', !!d);
        if (!d) return;
        const el = days.children[i];
        el.classList.add('is-on');
        say(tip.firstElementChild, d.n.toLocaleString());
        say(tip.lastElementChild, d.week + ', ' + d.date);
        const box = plot.getBoundingClientRect(), bar = el.getBoundingClientRect(), half = tip.offsetWidth / 2;
        vary(tip, '--x', Math.round(Math.max(half, Math.min(box.width - half, bar.left + bar.width / 2 - box.left))) + 'px');
        vary(tip, '--y', Math.round($('i', el).getBoundingClientRect().top - box.top) + 'px');
    }
    function nearest(e) {
        let best = -1, far = Infinity;
        [...days.children].forEach((el, i) => { const r = el.getBoundingClientRect(), off = Math.abs(r.left + r.width / 2 - e.clientX); if (off < far) { far = off; best = i; } });
        return best;
    }
    plot.addEventListener('pointermove', (e) => point(nearest(e)));
    plot.addEventListener('pointerdown', (e) => point(nearest(e)));
    plot.addEventListener('pointerleave', () => point(-1));
    plot.addEventListener('blur', () => point(-1));
    plot.addEventListener('focus', () => { if (plot.matches(':focus-visible') && B.days) point(B.days.length - 1); });
    plot.addEventListener('keydown', (e) => {
        const by = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
        if (!by || !B.days) return;
        e.preventDefault();
        point(Math.max(0, Math.min(B.days.length - 1, (B.at < 0 ? B.days.length : B.at) + by)));
    });

    // ---- the answer ----
    // How many signed off today: the number the board shows, else today in the bars. null when neither is known
    function today() {
        const own = $('.wg[data-type="today"] .wg-value[data-count]', board);
        if (own) return Number(own.dataset.count);
        return B.days ? B.days.at(-1).n : null;
    }
    const MARK = { ok: 'ok', warn: 'warn', fault: 'fault' };
    function paint() {
        const tone = answer.dataset.s, n = answer.hidden ? null : today(), known = n !== null && Number.isFinite(n);
        const top = tone === 'fault' || tone === 'warn' ? tone : null, words = $('strong', answer).textContent;
        // a quiet answer takes the mark of the button in the header, which knows more. Old good news is not known to be good
        const head = byId('mt-status') ? byId('mt-status').dataset.day : '';
        put(answer, 'data-day', MARK[tone] || (/^Checking/.test(words) ? 'checking' : head && head !== 'ok' ? head : 'unchecked'));
        put(page, 'data-day-block', answer.hidden ? null : top);
        put(page, 'data-day-count', known ? 'yes' : null);
        hide(count, !known);
        say(count, known ? (n === 0 ? 'No visitor has' : n === 1 ? '1 visitor' : n.toLocaleString() + ' visitors') + ' signed off today.' : '');
        // the order on the screen is the order in the page: with a block the count stands under it
        const before = top ? answer : page.querySelector('.wg-header');
        if (count.previousElementSibling !== before) before.after(count);
        paintBars();
        fit();
        watch.takeRecords();
    }
    // the headline: the count in 72 px when it fits on one line (two on a phone), else 52 px, or the first smaller size
    // that keeps it to two lines
    function fit() {
        const wide = page.clientWidth;
        if (!wide || answer.hidden) return;
        const block = !!page.dataset.dayBlock, large = [block || count.hidden ? $('strong', answer) : count];
        const key = [wide, innerWidth, ...large.map((el) => el.textContent)].join('|');
        if (key === B.fit) return;
        B.fit = key;
        const most = innerWidth > 1024 ? 2 : innerWidth > 480 ? 3 : 4;
        for (const size of block || count.hidden ? [null, 40, 32] : [72, null, 40, 32]) {
            put(page, 'data-day-size', size);
            const lines = Math.max(...large.map((el) => Math.round(el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight))));
            if (lines <= (size === 72 ? (innerWidth > 480 ? 1 : 2) : most)) break;
        }
    }

    const watch = new MutationObserver(paint);
    watch.observe(answer, { attributes: true, attributeFilter: ['data-s', 'hidden'], childList: true, subtree: true });
    watch.observe(board, { attributes: true, attributeFilter: ['data-count'], childList: true, subtree: true });
    if (byId('mt-status')) watch.observe(byId('mt-status'), { attributes: true, attributeFilter: ['data-day'] });
    // The product writes the time of its last look here, so that is the moment to read the bars again
    const shown = () => page.classList.contains('active') && document.visibilityState === 'visible';
    let stamp = updated.textContent;
    new MutationObserver(() => {
        const now = updated.textContent;
        if (now === stamp || !/updated/.test(now)) return;
        stamp = now;
        if (shown() && Date.now() - B.asked > 2000) ask();
    }).observe(updated, { childList: true, characterData: true, subtree: true });
    new MutationObserver(() => { if (shown() && !B.asked) ask(); }).observe(page, { attributes: true, attributeFilter: ['class'] });
    // the widgets are squares of a grid: what is left over when the width is divided goes into the air at the right
    function whole() {
        const style = getComputedStyle(board), wide = board.clientWidth + (parseFloat(board.style.getPropertyValue('--day-r')) || 0);
        if (!board.clientWidth || style.position !== 'relative') return;
        const n = dashboardPack.metrics(wide).cols;
        vary(board, '--day-r', (wide - dashboardPack.GAP * (n - 1)) % n + 'px');
    }
    new ResizeObserver(() => { point(-1); whole(); fit(); }).observe(page);
    paint();
    if (shown()) ask();

    // ==================== Hardware ====================
    // Each part gets its state for the mark, the word that every page uses for it, and its number for the bar under it.
    // The product writes its own word again only when it differs, so that word stays in the page and only the look says ours
    const keys = $('#hardware-page .hw-keys');
    const TONE = { ok: ['ok', 'Working'], warn: ['warn', 'Needs a look'], down: ['fault', 'Fault'] };
    function parts() {
        for (const key of keys.children) {
            const pill = $('.ui-pill', key), value = $('.hw-key-value', key);
            if (!pill || !value) continue;
            const own = pill.textContent.trim(), tone = (/ui-pill-(ok|warn|down)/.exec(pill.className) || [])[1];
            const [state, word] = TONE[tone] || [/^Loading/.test(own) ? 'checking' : 'unknown', own];
            put(key, 'data-day', state);
            put(pill, 'data-word', word);
            put(pill, 'aria-label', word);
            const number = parseFloat(value.textContent);
            put(value, 'data-none', Number.isFinite(number) ? null : '');
            vary(key, '--v', Number.isFinite(number) ? Math.max(0, Math.min(100, number)) + '%' : '0%');
        }
    }
    if (keys) {
        new MutationObserver(parts).observe(keys, { attributes: true, attributeFilter: ['class'], childList: true, characterData: true, subtree: true });
        parts();
    }

    // ---- every graph on a canvas: no stylesheet reaches its letters and lines, so they take ours while they are drawn ----
    const ink = {};
    function mix() {
        const style = getComputedStyle(root);
        for (const name of ['ink', 'soft', 'line', 'edge', 'ok', 'warn', 'fault', 'busy', 'main', 'main-ink', 'page', 'cpu', 'mem', 'gpu', 'disk', 'font']) ink[name] = style.getPropertyValue('--day-' + name).trim();
    }
    // the colours that the product writes straight into its graphs, and ours for them
    const DRAWN = { 'rgba(148, 163, 184, 0.45)': 'line', '#b45309': 'warn', '#fbbf24': 'warn', '#b91c1c': 'fault', '#f87171': 'fault',
        '#10b981': 'ok', '#f59e0b': 'warn', '#ef4444': 'fault', 'rgb(16, 185, 129)': 'ok', 'rgb(245, 158, 11)': 'warn', 'rgb(239, 68, 68)': 'fault',
        'rgba(16, 185, 129, 0.8)': 'ok', 'rgba(245, 158, 11, 0.8)': 'warn', 'rgba(239, 68, 68, 0.8)': 'fault' };
    const colour = (c) => (typeof c === 'string' && DRAWN[c] && ink[DRAWN[c]]) || c;
    const letters = (font) => String(font).replace(/(\d+(?:\.\d+)?)px.*$/, (all, size) => Math.max(12, Math.round(size)) + 'px ' + (ink.font || 'sans-serif'));
    function dress(ctx, chart) {
        if (!ctx || ctx.dayDressed) return;
        ctx.dayDressed = true;
        // the names of the two limits stand at the start of their lines: the newest reading, always at the end, ran through them
        ctx.fillText = (text, x, y, ...more) => {
            const limit = /^\d+% (amber|red)$/.test(text) && chart.chartArea;
            if (limit) ctx.textAlign = 'left';
            CanvasRenderingContext2D.prototype.fillText.call(ctx, text, limit ? limit.left + 6 : x, y, ...more);
        };
        for (const [name, ours] of [['font', letters], ['strokeStyle', colour], ['fillStyle', colour]]) {
            const own = Object.getOwnPropertyDescriptor(CanvasRenderingContext2D.prototype, name);
            Object.defineProperty(ctx, name, { configurable: true, get() { return own.get.call(ctx); }, set(v) { own.set.call(ctx, ours(v)); } });
        }
    }
    // before each update, after the product has written its own colours: the lines of the graph, and its small window
    function tune(chart) {
        mix();
        const o = chart.options, hardware = chart.canvas && chart.canvas.closest('#hardware-page');
        for (const axis of Object.values(o.scales || {})) {
            if (axis.ticks) axis.ticks.color = ink.soft;
            if (axis.grid && !hardware) axis.grid.color = ink.line;
            if (axis.border) axis.border.color = ink.edge;
        }
        const tip = o.plugins && o.plugins.tooltip, legend = o.plugins && o.plugins.legend;
        if (tip) Object.assign(tip, { backgroundColor: ink.main, titleColor: ink['main-ink'], bodyColor: ink['main-ink'], cornerRadius: 6, borderWidth: 0 });
        if (legend && legend.labels) legend.labels.color = ink.ink;
        if (!hardware) return;
        chart.$hardwareTheme = hardwareTheme();
        // one quiet line at the top, the edge below, and nothing between them
        const { x, y } = o.scales;
        x.border.display = true;
        y.ticks.stepSize = 50;
        y.grid.color = (c) => (c.tick && c.tick.value === 100 ? ink.line : 'transparent');
        const key = chart.$hardwareKey, sets = chart.data.datasets;
        if (key === 'all') HARDWARE_METRICS.forEach((part, i) => hardwarePaint(sets.slice(i * 4, i * 4 + 4), part));
        else if (key) hardwarePaint(sets, key);
    }
    function take(chart) {
        if (chart.dayTaken) return;
        chart.dayTaken = true;
        dress(chart.ctx, chart);
        const own = chart.update.bind(chart);
        chart.update = (mode) => { tune(chart); own(mode); };
    }
    if (typeof Chart !== 'undefined') {
        mix();
        // the parts have the colours of their bars, light and dark
        if (typeof HARDWARE_COLORS !== 'undefined') for (const [part, name] of [['cpu', 'cpu'], ['memory', 'mem'], ['gpu', 'gpu'], ['disk', 'disk']]) Object.defineProperty(HARDWARE_COLORS, part, { configurable: true, enumerable: true, get: () => ink[name] });
        Chart.register({ id: 'day', beforeInit: take });
        for (const chart of Object.values(Chart.instances || {})) { take(chart); chart.update('none'); }
    }
})();
// <Jun Kai end>
