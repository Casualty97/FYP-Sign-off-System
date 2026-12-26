// Owner: Role 3, Jun Kai.
// "Ground line": puts the parts of the Maintenance page into one drawing. The product keeps painting its own elements; this
// file only moves them, draws the lines between them and copies the states. It asks the server nothing.
(() => {
    const q = (sel, from) => (from || document).querySelector(sel);
    const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
    const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };
    const setAttr = (el, name, value) => {
        if (!el) return;
        if (value === null || value === undefined) { if (el.hasAttribute(name)) el.removeAttribute(name); } else if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value);
    };
    const setVar = (el, name, value) => { if (el.style.getPropertyValue(name) !== String(value)) el.style.setProperty(name, value); };
    const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

    // the one word of each state
    const WORD = { ok: 'Working', warn: 'Needs a look', fault: 'Fault', back: 'Working again', checking: 'Checking', idle: 'Not checked', closed: 'Closed', off: 'Switched off', unwatched: 'Not monitored', expected: 'Expected' };
    const TONE = { ok: 'ok', warn: 'warn', fail: 'fault', closed: 'closed', idle: 'idle' };
    const PATH = ['start', 'questions', 'save', 'db', 'mail'];
    const WALLS = ['tree', 'pledge'];
    const BLOCKS = ['admin', 'database', 'kiosk'];
    const REST = ['ai', 'archive'];

    // ---- the header, on every page ----

    function headerState() {
        const back = typeof mt !== 'undefined' && mt.band && mt.band.v && mt.band.v.back;
        setAttr(q('#mt-status'), 'data-gl', back ? 'back' : null);
    }

    // ---- where everything stands ----

    // Heights in px from the top of the drawing: the middle of the walls, of the line and of the email, the ground, the blocks
    // and their height, the layer of the PC and the end of the drawing. An open fault changes only what lies under the ground,
    // so the line stays where the eye left it. A low window gets the tighter set, a phone its own way (planDown)
    const FORMS = {
        tall: { wall: 78, line: 118, mail: 178, ground: 222, calm: { block: 334, size: 64, pc: 398, high: 548 }, fault: { block: 276, size: 56, pc: 332, high: 402 } },
        low: { wall: 74, line: 106, mail: 160, ground: 194, calm: { block: 242, size: 52, pc: 294, high: 382 }, fault: { block: 224, size: 48, pc: 272, high: 328 } }
    };
    const AIR = 4, PAIR = 5, WIDEST = 1400;
    const isPhone = () => innerWidth <= 760;
    const isTall = () => innerHeight >= 860;

    function plan(width, fault) {
        const form = FORMS[isTall() ? 'tall' : 'low'], f = { ...form, ...(fault ? form.fault : form.calm) };
        // a higher window gives its room to the roots
        const more = isTall() ? Math.max(0, Math.min(innerHeight - 900, fault ? 40 : 130)) : 0;
        ['block', 'pc', 'high'].forEach((k) => { f[k] += more; });
        // in a narrow window the walls need a larger share, so that their words stay on one line
        const left = 32, w = Math.min(width - 64, WIDEST), right = left + w, t = Math.max(0, Math.min(1, (w - 850) / 290)), at = (a, b) => Math.round(left + w * (a + (b - a) * t));
        const x = { tablets: left + 10, start: at(0.14, 0.152), db: at(0.535, 0.585), mail: at(0.656, 0.713), tree: at(0.747, 0.808), pledge: right - 69 };
        // very narrow: the names stand without their small picture and the walls move closer
        const tight = w < 850;
        if (tight) Object.assign(x, { mail: at(0.64, 0.64), tree: at(0.725, 0.725), pledge: right - 63 });
        const step = (x.db - x.start) / 3;
        x.questions = Math.round(x.start + step);
        x.save = Math.round(x.start + 2 * step);
        const y = { tablets: f.line, start: f.line, questions: f.line, save: f.line, db: f.line, mail: f.mail, tree: f.wall, pledge: f.wall };
        const box = {
            admin: { x: left, w: x.questions - 8 - left },
            database: { x: x.questions + 8, w: x.db + 68 - x.questions - 8 },
            kiosk: { x: x.tree - 58, w: right - x.tree + 58 }
        };
        // the four readings use the width up to the kiosk server. The gaps between them are the lanes for a fault's line
        const first = left + Math.max(168, Math.round(w * 0.165)), col = (box.kiosk.x - 8 - first) / 4, narrow = col < 150;
        const reads = [0, 1, 2, 3].map((i) => Math.round(first + i * col));
        const lane = { admin: first - 18, database: reads[2] - 18, kiosk: box.kiosk.x + 34, pc: first - 18 };
        return { f, x, y, box, reads, lane, narrow, tight, bend: Math.min(78, Math.floor((x.tree - PAIR - x.db - 38) / 2)), read: Math.round(col - (narrow ? 28 : 36)), left, right, width, rest: box.kiosk.x + 62 };
    }

    // On a phone the line runs from top to bottom, one row for each station, its words beside it. Under the ground stand the
    // servers: all three in one row, or with a fault only the broken one, with its help right under it
    const ROW = 44;
    function planDown(width, fault) {
        const left = 16, right = width - 16, x = {}, y = {}, folded = !!fault && S.fold && canFold();
        let at = 0;
        const row = (id, high) => { x[id] = left + 18; y[id] = at + high / 2; at += high; };
        if (folded) { ['tablets', ...PATH.slice(0, 4)].forEach((id) => { x[id] = left + 18; y[id] = ROW / 2; }); at = ROW; } else ['tablets', ...PATH.slice(0, 4)].forEach((id) => row(id, ROW));
        const half = Math.round((right - left - 28) / 2);
        x.tree = left + 41;
        x.pledge = x.tree + half;
        y.tree = y.pledge = at + 24;
        at += 48;
        row('mail', ROW);
        const ground = at + 6, hurt = BLOCKS.filter((id) => ['fault', 'warn'].includes(S.state[id])), own = fault && miPartOf(fault), shown = fault && hurt.length ? [...hurt.filter((id) => id !== own), ...hurt.filter((id) => id === own)] : BLOCKS;
        const block = ground + (shown === BLOCKS ? 34 : 12), size = shown === BLOCKS ? 48 : 52, box = {}, one = (right - left - 12) / 3;
        BLOCKS.forEach((id, i) => { box[id] = { x: left + Math.round(i * (one + 6)), w: Math.round(one) }; });
        if (shown !== BLOCKS) shown.forEach((id, i) => { box[id] = { x: left, w: right - left, y: block + i * (size + 6) }; });
        const end = block + (shown === BLOCKS ? size : shown.length * (size + 6) - 6);
        return { f: { ground, block, size, pc: end, high: end + (shown === BLOCKS ? 12 : 0) }, x, y, box, shown, folded, half, left, right, width, down: true };
    }
    const canFold = () => ['tablets', ...PATH.slice(0, 4)].every((id) => S.state[id] === 'ok');

    // The live twin takes the place of the drawing. The line of the visitors stays over it as a small row
    const HEAD = 56;
    function planRow(width, fault) {
        const left = 32, w = Math.min(width - 64, WIDEST), right = left + w, x = { tablets: left + 10 }, y = { tablets: 38 }, first = left + Math.round(w * 0.135), step = (right - 56 - first) / 6;
        [...PATH, ...WALLS].forEach((id, i) => { x[id] = Math.round(first + i * step); y[id] = 38; });
        const more = isTall() ? Math.max(0, Math.min(innerHeight - 900, fault ? 40 : 130)) : 0, high = (isTall() ? (fault ? 460 : 548) : fault ? 372 : 440) + more;
        return { f: { ground: HEAD, block: high, size: 0, pc: high, high }, x, y, left, right, width, row: true, tight: w < 850 };
    }
    // a phone has no room for the row, the answer stands over the twin anyway
    const planTwin = (width) => ({ f: { ground: 0, block: 420, size: 0, pc: 420, high: 420 }, x: {}, y: {}, left: 16, right: width - 16, width, down: true, row: true, shown: BLOCKS });
    const isTwin = () => mt.el.view.twin.getAttribute('aria-pressed') === 'true';

    // ---- the lines ----

    // the discs that work step back while something is broken
    const radius = (id) => { const s = S.state[id]; if (S.row) return s === 'fault' ? 13 : 10; if (S.phone) return id === 'tablets' ? 8 : s === 'fault' ? 17 : 13; return id === 'tablets' ? 10 : s === 'fault' ? 28.6 : S.hurt && !['warn', 'expected'].includes(s) ? 17 : 22; };
    const edge = (id) => radius(id) + (S.phone ? 3 : AIR);
    const down = (P, id) => P.y[id] + edge(id);
    // a root straight up from its block
    const rise = (P, id, dx) => 'M' + (P.x[id] + dx) + ' ' + P.f.block + ' V' + down(P, id);
    // a root that leans from the end of its block to a station between two blocks
    const lean = (P, id, from, dx) => {
        const a = P.f.block, b = P.f.ground - 16, m = (a - b) * 0.56, to = P.x[id] + dx;
        return 'M' + from + ' ' + a + ' C' + from + ' ' + (a - m) + ' ' + to + ' ' + (b + m) + ' ' + to + ' ' + b + ' V' + down(P, id);
    };
    // the end of a root that ran along under the ground and turns up, in a wide bend like the bands of the crest
    const turn = (P, to) => {
        const m = P.runY, b = P.f.ground - 30, w = P.bend, k = 0.6;
        return ' C' + (to - w * (1 - k)) + ' ' + m + ' ' + to + ' ' + (m - (m - b) * (1 - k)) + ' ' + to + ' ' + b;
    };
    const run = (P, id, from, dx) => {
        const to = P.x[id] + dx, a = P.f.block, m = P.runY, w = P.bend, k = 0.6;
        return 'M' + from + ' ' + a + ' C' + from + ' ' + (a - (a - m) * k) + ' ' + (from + w * (1 - k)) + ' ' + m + ' ' + (from + w) + ' ' + m + ' H' + (to - w) + turn(P, to) + ' V' + down(P, id);
    };
    const part = (P, id, dx) => 'M' + (P.x[id] + dx - P.bend) + ' ' + P.runY + turn(P, P.x[id] + dx) + ' V' + down(P, id);
    // the fork behind Saving: both twigs leave in the direction of the line and arrive level
    const twig = (P, from, to, share, k) => {
        const x0 = P.x[from] + edge(from), x1 = P.x[to] - edge(to), y0 = P.y[from], y1 = P.y[to], end = x0 + (x1 - x0) * share, d = end - x0;
        return 'M' + x0 + ' ' + y0 + ' C' + (x0 + d * k) + ' ' + y0 + ' ' + (end - d * k) + ' ' + y1 + ' ' + end + ' ' + y1 + ' H' + x1;
    };
    const level = (P, from, to) => 'M' + (from ? P.x[from] + edge(from) : 0) + ' ' + P.y[to] + ' H' + (P.x[to] - edge(to));

    const NS = 'http://www.w3.org/2000/svg';
    const drawn = new Map();
    // cut: 'dash' for a root, 'start' or 'end' for one gap in a line of the visitors, or nothing for a whole line
    function line(group, key, cls, d, state, cut, wide) {
        let p = drawn.get(key);
        if (!p) {
            p = document.createElementNS(NS, 'path');
            group.append(p);
            drawn.set(key, p);
        }
        p.used = true;
        const first = p.gl === undefined, was = first ? '' : p.gl, moved = p.getAttribute('d') !== d;
        p.gl = cut || '';
        setAttr(p, 'class', cls);
        if (wide) setVar(p, '--w', wide + 'px');
        if (moved) p.setAttribute('d', d);
        if (state !== undefined && p.dataset.gl !== state) p.dataset.gl = state;
        if (moved || first || was !== p.gl) dash(p, p.gl || was, !!cut, !first && was !== p.gl);
        return p;
    }

    // A broken root has one even row of dashes, a broken line of the visitors one gap. Whole and broken use the same
    // list of dashes, so the gaps can open together and close one after the other, from the block up
    function dash(p, kind, cut, moves) {
        const len = p.getTotalLength();
        if (!kind || !len) { p.style.strokeDasharray = ''; return; }
        const n = Math.max(2, Math.round(len / 17)), one = len / n, list = kind === 'dash' ? Array.from({ length: n }, () => [one * 0.6, one * 0.4]) : [kind === 'start' ? [0, 34] : [Math.max(8, len - 58), 24], [len, 0]];
        const at = (closed) => list.map(([d, g], i) => (i < closed ? (d + g) + ' 0' : d + ' ' + g)).join(' ');
        const open = at(0), whole = at(list.length);
        p.getAnimations().forEach((a) => a.cancel());
        p.style.strokeDasharray = cut ? open : '';
        if (!moves || calm()) return;
        if (cut) p.animate([{ strokeDasharray: whole }, { strokeDasharray: open }], { duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
        else p.animate(list.map((_, i) => ({ strokeDasharray: at(i) })).concat({ strokeDasharray: whole }), { duration: 600, easing: 'linear' });
    }

    // ---- the drawing ----

    const S = { built: false, el: {}, state: {}, closed: new Set(), from: null, hurt: false, phone: null, row: false, fold: true, where: '' };

    function build() {
        const page = q('#maintenance-page'), band = q('#mt-band'), steps = q('#mt-steps'), path = q('#mt-path');
        const mark = '<i class="gl-mark" aria-hidden="true"></i>';
        const name = (id) => maintenanceDependencies.PARTS[id].name;
        const wall = (id) => '<button type="button" class="gl-wall" data-part="' + id + '">' + uiIcon(MT_NODES[id].icon, 17) + '<strong>' + name(id) + '</strong><span class="gl-say"></span>' + mark + '</button>';
        const block = (id) => '<button type="button" class="gl-block gl-part" data-part="' + id + '">' + mark + '<span><strong>' + name(id) + '</strong><span class="gl-say"></span></span></button>';
        const small = (id) => '<button type="button" class="gl-part" data-part="' + id + '">' + mark + '<strong>' + name(id) + '</strong><span class="gl-say"></span></button>';
        const scene = make('<section class="gl-scene" id="gl-scene" aria-label="Visitor sign off"><div class="gl-soil"></div><div class="gl-rock"></div>' +
            '<svg class="gl-art" aria-hidden="true"><defs><clipPath id="gl-over"><rect x="-10" y="-10" width="4000"/></clipPath><clipPath id="gl-under"><rect x="-10" width="4000" height="4000"/></clipPath></defs>' +
            '<g clip-path="url(#gl-over)"></g><g class="gl-low" clip-path="url(#gl-under)"></g><g></g></svg><p class="gl-cap is-up">What visitors meet</p>' +
            '<button type="button" class="gl-fold" aria-expanded="false" hidden>' + mark + '<strong></strong><span class="gl-say">' + WORD.ok + '</span></button>' +
            '<button type="button" class="gl-entry" data-part="tablets"><strong>' + name('tablets') + '</strong><span class="gl-say"></span>' + mark + '</button>' +
            '<div class="gl-walls">' + WALLS.map(wall).join('') + '</div><p class="gl-cap is-low">What carries it</p>' +
            '<div class="gl-low">' + BLOCKS.map(block).join('') +
            '<button type="button" class="gl-pc gl-part" data-part="pc">' + mark + '<strong>' + name('pc') + '</strong>' +
            MT_READ.map(([k, word]) => '<span class="gl-hw" data-k="' + k + '"><em>' + word + '</em><b><span></span></b><i><u></u></i></span>').join('') + '</button>' +
            '<div class="gl-rest">' + REST.map(small).join('') + '</div></div><svg class="gl-lead" aria-hidden="true"></svg></section>');
        const view = make('<div class="gl-view" role="group" aria-label="Show the visitor sign off as"><button type="button" data-view="map">Drawing</button><button type="button" data-view="twin">Live twin</button></div>');
        band.after(view, make('<p class="gl-note" id="gl-note"></p>'), scene);
        q('.gl-entry', scene).after(steps);
        const foot = make('<div class="gl-foot gl-low" hidden></div>');
        scene.after(q('#mt-fault-slot'), q('#mt-part-slot'), foot, q('#mt-local'));
        // the map stays in the page unseen: it gives the states and takes the clicks
        path.classList.add('gl-hidden');
        scene.append(path);
        // the way to the next open fault stands in the head of the help
        const more = make('<button type="button" class="ui-link gl-more" hidden></button>');
        q('#mt-f-title').after(more);
        more.addEventListener('click', () => { const next = others()[0]; if (next) miShowFault(next.id); });
        const E = S.el, groups = scene.querySelectorAll('.gl-art > g');
        Object.assign(E, { page, scene, view, more, foot, band, slot: q('#mt-fault-slot'), fold: q('.gl-fold', scene), lows: q('.gl-scene > .gl-low', page), note: q('#gl-note'), over: groups[0], under: groups[1], up: groups[2], lead: q('.gl-lead', scene), clips: scene.querySelectorAll('clipPath rect'), walls: q('.gl-walls', scene), rest: q('.gl-rest', scene), pc: q('.gl-pc', scene), part: {}, hw: {} });
        scene.querySelectorAll('[data-part]').forEach((el) => { E.part[el.dataset.part] = el; });
        MT_READ.forEach(([k]) => { E.hw[k] = q('.gl-hw[data-k="' + k + '"]', scene); });
        E.path = path;
        path.querySelector('#mt-twin').classList.add('gl-low');
        // the larger view gets the line on top and the help at its side
        E.large = q('#mt-twin-large');
        E.row = make('<ol class="gl-row gl-low" aria-label="Visitor sign off">' + ['tablets', ...PATH, ...WALLS].map((id) => '<li data-id="' + id + '">' + mark + '<span>' + (PATH.includes(id) ? q('strong', mt.el.step[id]).textContent : name(id)) + '</span></li>').join('') + '</ol>');
        E.side = make('<div class="gl-side"></div>');
        q('.va-dialog-head', E.large).classList.add('gl-low');
        q('.va-dialog-head', E.large).after(E.row);
        E.fold.firstElementChild.dataset.gl = 'ok';
        E.fold.addEventListener('click', () => { S.fold = !S.fold; sync(); });
        page.addEventListener('click', (event) => {
            const el = event.target.closest('.gl-scene [data-part], .gl-foot [data-part]');
            if (!el) return;
            S.from = el;
            mt.el.node[el.dataset.part].click();
        });
        view.addEventListener('click', (event) => {
            const b = event.target.closest('button');
            if (b) mt.el.view[b.dataset.view].click();
        });
        S.built = true;
    }

    // what a box of the map says, in one of the ten states
    function partState(id, over) {
        const n = mt.el.node[id];
        if (n.classList.contains('is-gone')) return null;
        if (n.dataset.k === 'expected') return 'expected';
        const s = TONE[n.dataset.s] || 'idle';
        if (s === 'fault') return s;
        if (n.classList.contains('is-busy')) return 'checking';
        if (n.dataset.k === 'unknown') return 'unwatched';
        if (s === 'ok' && over.has(id)) return 'back';
        return s;
    }

    // the parts and steps with an open incident that the newest check did not find any more
    function overNow() {
        const parts = new Set(), steps = new Set();
        if (typeof miOpen !== 'function') return { parts, steps };
        const open = miOpen().filter((i) => !i.test);
        open.filter(miOver).forEach((i) => { parts.add(miPartOf(i)); if (miStepOf(i)) steps.add(miStepOf(i)); });
        return { parts, steps };
    }

    function paintPart(id, state) {
        const el = S.el.part[id], n = mt.el.node[id], own = mt.el.line[id];
        el.hidden = state === null;
        if (state === null) return;
        S.state[id] = state;
        setAttr(el, 'data-gl', state);
        const said = own ? own.textContent : '';
        // a part that works needs no word beside its tick, the others say what is wrong or not known
        const say = state === 'ok' && BLOCKS.includes(id) ? '' : ['back', 'checking', 'unwatched', 'off'].includes(state) || !said ? WORD[state] : said;
        setText(q('.gl-say', el), id === 'pc' ? '' : say);
        setAttr(el, 'title', n.title || null);
        const read = id === 'pc' ? MT_READ.map(([k, word]) => word + ' ' + mt.el.hw[k].b.textContent).join(', ') : said;
        setAttr(el, 'aria-label', q('strong', el).textContent + ': ' + WORD[state] + (read && read !== WORD[state] ? '. ' + read : '') + '. Show details');
        const inc = mi.faultId ? miIncident(mi.faultId) : null;
        setAttr(el, 'aria-expanded', String(!q('#mt-fault').hidden && (mi.part === id || (!!inc && miPartOf(inc) === id))));
    }

    function paintReadings(state) {
        let worst = state;
        MT_READ.forEach(([k]) => {
            const text = mt.el.hw[k].b.textContent, v = parseFloat(text), el = S.el.hw[k], known = Number.isFinite(v);
            setText(q('b span', el), text);
            setVar(el, '--v', known ? v + '%' : '0%');
            const s = !known ? null : v >= 95 ? 'fault' : v >= 85 ? 'warn' : null, m = q('.gl-mark', el);
            if (s && !m) q('b', el).append(make('<i class="gl-mark" aria-hidden="true"></i>'));
            if (!s && m) m.remove();
            setAttr(el, 'data-gl', s);
            if (s === 'fault' || (s === 'warn' && worst !== 'fault')) worst = s;
        });
        return worst;
    }

    // the open help belongs to a fault that is still there
    const isLive = (inc) => !!inc && !miDone(inc) && !miOver(inc);
    function faultOpen() {
        const box = q('#mt-fault');
        if (!box || box.hidden || !mi.faultId) return null;
        const inc = miIncident(mi.faultId);
        return isLive(inc) ? inc : null;
    }
    const others = () => miOpen().filter((i) => !i.test && isLive(i) && String(i.id) !== String(mi.faultId));

    // ---- the words ----

    // The answer has up to two halves, and each gets its own mark: what works must not stand behind a stop sign. The letters
    // stay the same, so the product sees no difference and does not write them again
    function paintAnswer(state) {
        const el = q('#mt-verdict'), text = el.textContent, cut = text.search(/, (but|and) /), can = /^(Visitors can sign off|The sign off checks)/.test(text);
        if (!q('.gl-half', el)) {
            const half = (t) => { const s = document.createElement('span'); s.className = 'gl-half'; s.textContent = t; return s; };
            el.replaceChildren(...(cut > 0 && can ? [half(text.slice(0, cut + 1)), ' ', half(text.slice(cut + 2))] : [half(text)]));
        }
        const halves = el.querySelectorAll('.gl-half');
        if (halves.length > 1) setAttr(halves[0], 'data-gl', 'ok');
        setAttr(halves[halves.length - 1], 'data-gl', state === 'ok' ? null : state);
    }

    // wraps the first text that fits in a box of its own, so that the style can put it away
    function wrap(el, find, cls) {
        if (!el || q('.' + cls, el)) return;
        for (const n of [...el.childNodes]) {
            const m = n.nodeType === 3 && n.data.match(find);
            if (!m || !m[0]) continue;
            const word = n.splitText(m.index), s = document.createElement('span');
            word.splitText(m[0].length);
            s.className = cls;
            word.replaceWith(s);
            s.append(word);
            return;
        }
    }

    // What the drawing says already is not said twice. It stays in the page for screen readers
    function paintSub(fault) {
        const sub = q('#mt-verdict-sub'), says = (el, re) => el && re.test(el.textContent);
        wrap(sub, /\d+ tablets? (is|are) online\. ?/, 'gl-same-a');
        wrap(sub, /Email is not set up\. ?/, 'gl-same-b');
        const a = q('.gl-same-a', sub), b = q('.gl-same-b', sub);
        if (a) a.classList.toggle('gl-quiet', says(q('.gl-say', S.el.part.tablets), /online/));
        if (b) b.classList.toggle('gl-quiet', says(mt.el.stepLine.mail, /Not set up/));
        // the help under the drawing is about the same fault and says more
        const v = mt.band && mt.band.v;
        sub.classList.toggle('gl-quiet', !!fault && !!v && String(v.incidentId) === String(mi.faultId));
    }

    // The step that could not be checked stands in the drawing with its reason, and the answer says when the check ran
    function paintFeed() {
        document.querySelectorAll('#mt-feed-list .mt-row-tx > span').forEach((el) => {
            wrap(el, /\. The rest could not be checked/, 'gl-rest-said');
            const said = q('.gl-rest-said', el);
            if (said) said.classList.toggle('gl-quiet', S.state.mail === 'idle');
        });
        const row = q('#mt-feed-list > .mt-row:first-child .mt-row-tx');
        if (!row || !/checks passed$/.test(q('b', row).textContent)) return;
        const when = q('time', row);
        if (when) when.classList.toggle('gl-quiet', isTall() && /Checked /.test(q('#mt-verdict-sub').textContent));
    }

    // every fact once in the help
    function paintHelp(fault) {
        const box = q('#mt-fault'), title = q('#mt-f-title'), sub = q('#mt-f-sub'), flag = q('.mt-flag', box);
        setAttr(box, 'data-live', fault ? '' : null);
        setAttr(box, 'data-fix', q('.mt-go', box) ? '' : null);
        wrap(title, / \(\d+ checks in a row\)$/, 'gl-count');
        wrap(sub, /, seen \d+ times/, 'gl-count');
        const n = (el) => { const c = q('.gl-count', el), m = c && c.textContent.match(/\d+/); return m ? m[0] : null; };
        if (n(title)) q('.gl-count', title).classList.add('gl-quiet');
        if (n(sub)) q('.gl-count', sub).classList.toggle('gl-quiet', n(sub) === n(title));
        if (flag) {
            // the line "Flagged" stays when it knows a number or a word the rest does not say
            const words = (t) => t.toLowerCase().match(/[a-z]{4,}|\d+/g) || [], known = new Set(words(title.textContent + ' ' + sub.textContent + ' ' + q('#mt-verdict').textContent + ' failed'));
            const span = q('span', flag), fresh = words(span ? span.textContent.replace('Flagged:', '') : '').filter((w) => !known.has(w));
            setAttr(flag, 'data-same', fault && !fresh.length ? '' : null);
        }
        const more = fault ? others().length : 0;
        S.el.more.hidden = !more;
        setText(S.el.more, more ? more + ' more fault' + (more > 1 ? 's' : '') : '');
        q('#mt-pill').classList.toggle('gl-quiet', !!more);
    }

    function sync() {
        if (!S.built || !mt.built) return;
        // the help of a fault that is over opened by itself: it goes once, a click on the part brings it back
        const shown = mi.faultId && !q('#mt-fault').hidden ? miIncident(mi.faultId) : null;
        if (shown && !miDone(shown) && miOver(shown) && !S.closed.has(shown.id) && !q('#mt-fault').contains(document.activeElement)) {
            S.closed.add(shown.id);
            miHideFault();
        }
        const over = overNow(), E = S.el;
        PATH.forEach((key) => {
            const el = mt.el.step[key], s = TONE[el.dataset.s] || 'idle';
            S.state[key] = s === 'fault' ? s : el.classList.contains('is-busy') ? 'checking' : s === 'ok' && over.steps.has(key) ? 'back' : s;
            setAttr(el, 'data-gl', S.state[key]);
        });
        ['tablets', ...WALLS, ...BLOCKS, ...REST].forEach((id) => paintPart(id, partState(id, over.parts)));
        paintPart('pc', paintReadings(partState('pc', over.parts)));
        const band = q('#mt-band'), tone = { ok: 'ok', warn: 'warn', fault: 'fault', fixing: mt.band && mt.band.v.back ? 'back' : 'fault', meant: 'closed', checking: 'checking', off: 'idle' };
        const state = tone[band.dataset.s] || 'idle', fault = faultOpen();
        setAttr(band, 'data-gl', state);
        paintAnswer(state);
        paintSub(fault);
        paintHelp(fault);
        paintFeed();
        E.view.querySelectorAll('button').forEach((b) => {
            const own = mt.el.view[b.dataset.view];
            setAttr(b, 'aria-pressed', own.getAttribute('aria-pressed'));
            b.disabled = own.disabled;
            setText(b, isPhone() ? { map: 'Back to the drawing', twin: 'See the live twin' }[b.dataset.view] : { map: 'Drawing', twin: 'Live twin' }[b.dataset.view]);
        });
        setText(E.note, mt.el.note.hidden ? '' : mt.el.note.textContent);
        headerState();
        layout(fault);
    }

    // On a phone the parts that only carry stand under the help, and so does the way to the live twin. The elements move, so the
    // order for the keyboard stays the order on the screen
    function place(phone, fault) {
        const E = S.el;
        if (S.phone !== phone) {
            S.phone = phone;
            setAttr(E.page, 'data-way', phone ? 'down' : null);
            E.foot.hidden = !phone;
            if (phone) E.foot.append(E.pc, E.rest, E.view); else { E.lows.append(...BLOCKS.map((id) => E.part[id]), E.pc, E.rest); E.band.after(E.view); }
        }
        // the larger view holds the help itself. A very low window: the answer, the next step, then the picture
        const where = E.large.open ? 'side' : innerHeight < 640 && fault ? 'first' : 'after';
        if (S.where !== where) {
            S.where = where;
            if (where === 'side') { E.large.firstElementChild.append(E.side); E.side.append(E.slot); } else if (where === 'first') E.band.after(E.slot); else E.scene.after(E.slot);
            setAttr(E.slot, 'data-first', where === 'after' ? null : '');
        }
        if (where === 'side') E.row.querySelectorAll('li').forEach((li) => setAttr(li, 'data-gl', S.state[li.dataset.id]));
    }

    function layout(fault) {
        const E = S.el, phone = isPhone();
        place(phone, fault);
        const width = E.scene.clientWidth;
        if (!width) return;
        S.hurt = !!fault;
        const twin = isTwin();
        S.row = twin;
        const P = twin ? (phone ? planTwin(width) : planRow(width, fault)) : phone ? planDown(width, fault) : plan(width, fault), f = P.f;
        E.path.classList.toggle('gl-hidden', !twin);
        setAttr(E.scene, 'data-view', twin ? 'twin' : null);
        setVar(E.scene, '--head', f.ground + 'px');
        P.runY = Math.round(f.ground + (f.block - f.ground) * 0.52);
        setAttr(E.scene, 'data-form', fault ? 'fault' : 'calm');
        setAttr(E.scene, 'data-tall', isTall() ? '' : null);
        setAttr(E.scene, 'data-narrow', P.narrow ? '' : null);
        setAttr(E.scene, 'data-tight', P.tight ? '' : null);
        // one word for both walls when both say the same, and the archive has the same ring
        const same = !phone && !twin && WALLS.every((id) => S.state[id] === 'unwatched');
        setAttr(E.walls, 'data-same', same ? '' : null);
        q('.gl-say', E.part.archive).classList.toggle('gl-quiet', same && S.state.archive === 'unwatched');
        setVar(E.walls, '--half', Math.round((P.x.pledge - P.x.tree) / 2) + 'px');
        [['--h', f.high], ['--ground', f.ground], ['--rock', f.pc], ['--size', f.size]].forEach(([k, v]) => setVar(E.scene, k, v + 'px'));
        E.clips[0].setAttribute('height', f.ground + 10);
        E.clips[1].setAttribute('y', f.ground);
        const put = (el, x, y, w) => { setVar(el, '--x', x + 'px'); setVar(el, '--y', y + 'px'); if (w) setVar(el, '--w', w + 'px'); };
        E.fold.hidden = twin || !phone || !fault || !canFold();
        if (twin) { if (!phone) ['tablets', ...PATH, ...WALLS].forEach((id) => put(E.part[id] || mt.el.step[id], id === 'tablets' ? P.left : P.x[id], 0)); } else if (phone) putRows(P, put); else {
            const top = (id) => P.y[id] - 70;
            put(E.part.tablets, P.left, top('tablets'));
            PATH.forEach((id) => put(mt.el.step[id], P.x[id], top(id)));
            WALLS.forEach((id) => put(E.part[id], P.x[id], top(id)));
            BLOCKS.forEach((id) => put(E.part[id], P.box[id].x, f.block, P.box[id].w));
            put(E.pc, P.left, f.pc, P.box.kiosk.x - 8 - P.left);
            MT_READ.forEach(([k], i) => { const el = E.hw[k]; setVar(el, '--x', P.reads[i] - P.left + 'px'); setVar(el, '--w', P.read + 'px'); });
            put(E.rest, P.rest, f.pc);
        }
        [E.part.tablets, ...PATH.slice(0, 4).map((id) => mt.el.step[id])].forEach((el) => el.classList.toggle('gl-folded', !!P.folded));
        drawn.forEach((p) => { p.used = false; });
        if (twin) { if (!phone) artRow(P); } else if (phone) artDown(P); else art(P);
        lead(P, fault);
        drawn.forEach((p) => { if (!p.used && p.style.display !== 'none') p.style.display = 'none'; else if (p.used && p.style.display) p.style.display = ''; });
    }

    // the rows of the phone
    function putRows(P, put) {
        const E = S.el, w = P.right - P.left;
        [E.part.tablets, ...PATH.map((id) => mt.el.step[id])].forEach((el, i) => put(el, P.left, P.y[i ? PATH[i - 1] : 'tablets'] - ROW / 2, w));
        WALLS.forEach((id) => put(E.part[id], P.x[id] - 14, P.y[id] - 24, P.half));
        const row = BLOCKS.filter((id) => !P.shown.includes(id));
        // the broken server stands over its help, the ones that work under it
        const stand = (box, ids) => { if ([...box.children].filter((el) => el.matches('.gl-block')).map((el) => el.dataset.part).join() !== ids.join()) box.prepend(...ids.map((id) => E.part[id])); };
        stand(E.lows, P.shown);
        stand(E.foot, row);
        BLOCKS.forEach((id) => put(E.part[id], P.box[id].x, P.box[id].y || P.f.block, P.box[id].w));
        setAttr(E.scene, 'data-few', P.shown === BLOCKS ? null : '');
        put(E.fold, P.left, 0, w);
        const open = !P.folded;
        setAttr(E.fold, 'aria-expanded', String(open));
        setText(q('strong', E.fold), open ? 'Show fewer' : maintenanceDependencies.PARTS.tablets.name + ' to ' + q('strong', mt.el.step.db).textContent);
    }

    // the drawing of the phone: the line down the left side, the walls on a twig, and roots that spread under the ground
    function artDown(P) {
        const { over, under, up } = S.el, st = S.state, X = P.x.start, Y = P.y, all = ['tablets', ...PATH.slice(0, 4)];
        const seg = (a, b) => 'M' + X + ' ' + a + ' V' + b;
        if (!P.folded) all.slice(1).forEach((id, i) => line(up, 'to-' + id, 'gl-stem', seg(Y[all[i]] + edge(all[i]), Y[id] - edge(id)), st[id], '', [9, 8, 7, 6][i]));
        const from = Y.db + edge('db'), T = Y.tree, to = P.x.tree - edge('tree');
        line(up, 'mail', 'gl-stem', seg(from, Y.mail - edge('mail')), st.mail, '', 4.5);
        line(up, 'tree', 'gl-twig', 'M' + X + ' ' + from + ' C' + X + ' ' + (T - 5) + ' ' + (X + 3) + ' ' + T + ' ' + to + ' ' + T, st.tree);
        // the line goes on under the ground and spreads to the servers
        const foot = Y.mail + edge('mail'), g = P.f.ground, b = P.f.block;
        [...P.shown].reverse().forEach((id) => {
            const broken = st[id] === 'fault', walls = id === 'kiosk' && P.shown !== BLOCKS, x = walls ? P.x.pledge : P.shown === BLOCKS ? P.box[id].x + 24 : X;
            const d = walls ? 'M' + x + ' ' + (P.box[id].y || b) + ' V' + (Y.pledge + edge('pledge') + 4) : x === X || id === 'admin' ? 'M' + X + ' ' + (P.box[id].y || b) + ' V' + foot : 'M' + x + ' ' + b + ' C' + x + ' ' + (g + 6) + ' ' + (x - 40) + ' ' + (g + 14) + ' ' + (x - 60) + ' ' + (g + 14) + ' H' + (X + 60) + ' C' + (X + 20) + ' ' + (g + 14) + ' ' + X + ' ' + (g + 8) + ' ' + X + ' ' + (g - 8) + ' V' + foot;
            const cls = 'gl-root' + (id === 'kiosk' && !broken ? ' is-quiet' : '');
            line(over, 'down-' + id, cls, d, broken ? 'broken' : 'whole', broken && 'dash');
            line(under, 'down_' + id, cls, d, broken ? 'broken' : 'whole', broken && 'dash');
        });
    }

    // the small row over the live twin: only the line, its marks and names
    function artRow(P) {
        const { up } = S.el, st = S.state;
        ['tablets', ...PATH].forEach((id, i, all) => line(up, 'to-' + id, 'gl-stem', level(P, i ? all[i - 1] : null, id), st[id], '', [8, 7, 6, 5.5, 5, 4.5][i]));
        line(up, 'pledge', 'gl-twig', level(P, 'tree', 'pledge'), st.pledge);
    }

    function art(P) {
        const { over, under, up } = S.el, st = S.state, box = P.box;
        const needs = (id) => (PATH.includes(id) ? maintenanceDependencies.stepOf(id).needs : maintenanceDependencies.EDGES.filter((e) => e.user === id && e.kind === 'required').map((e) => e.provider));
        const root = (id, by, d) => {
            if (!needs(id).includes(by)) return;
            // broken: its block is down and what it carries feels it. Quiet: no check watches what it carries
            const cut = st[by] === 'fault' && st[id] !== 'ok', cls = 'gl-root' + (!cut && ['unwatched', 'expected'].includes(st[id]) ? ' is-quiet' : ''), state = cut ? 'broken' : 'whole';
            // drawn once over and once under the ground, each half with the colour of its side
            line(over, by + '-' + id, cls, d, state, cut && 'dash');
            line(under, by + '_' + id, cls, d, state, cut && 'dash');
        };
        const end = box.database.x + box.database.w;
        root('start', 'admin', rise(P, 'start', 0));
        root('questions', 'admin', lean(P, 'questions', P.x.questions - 52, -PAIR));
        root('questions', 'database', lean(P, 'questions', P.x.questions + 52, PAIR));
        root('save', 'database', rise(P, 'save', 0));
        root('db', 'database', rise(P, 'db', 0));
        // one root of the database for both walls. It divides late, and the root of the kiosk server passes in front of it
        root('pledge', 'database', run(P, 'pledge', end - 30, -PAIR));
        root('tree', 'database', part(P, 'tree', -PAIR));
        line(under, 'air', 'gl-air', 'M' + (P.x.tree + PAIR) + ' ' + (P.runY - 6) + ' v12');
        WALLS.forEach((id) => root(id, 'kiosk', rise(P, id, PAIR)));

        // the line of the visitors is a trunk: thick where they come in, thin at the twigs
        line(up, 'to-tablets', 'gl-stem', level(P, null, 'tablets'), st.tablets, '', 11);
        PATH.slice(0, 4).forEach((id, i) => line(up, 'to-' + id, 'gl-stem', level(P, i ? PATH[i - 1] : 'tablets', id), st[id], st[id] === 'fault' && 'end', [10, 8.5, 7, 5.5][i]));
        line(up, 'mail', 'gl-stem', twig(P, 'db', 'mail', 0.8, 0.55), st.mail, st.mail === 'fault' && 'end', 4.5);
        line(up, 'tree', 'gl-twig', twig(P, 'db', 'tree', 0.6, 0.5), st.tree, st.tree === 'expected' && 'start');
        line(up, 'pledge', 'gl-twig', level(P, 'tree', 'pledge'), st.pledge);
    }

    // The thick line from the broken part to its help: down to the sheet, along its upper edge, round its corner and into the
    // button of the next step, so the eye ends where the hand has to go
    function lead(P, fault) {
        const E = S.el, st = S.state, id = fault ? miPartOf(fault) : null, sheet = q('#mt-fault');
        if (!fault || sheet.hidden || !sheet.offsetWidth) { setAttr(E.lead, 'data-gl', 'none'); return; }
        const zero = E.scene.getBoundingClientRect(), s = sheet.getBoundingClientRect(), aim = q('.mt-go .mt-btns .mt-btn:not(:disabled)', sheet) || q('.mt-go-k, .mt-todo h4', sheet);
        if (!aim) return;
        const a = aim.getBoundingClientRect(), L = Math.round(s.left - zero.left), T = Math.round(s.top - zero.top), r = 20, c = r * 0.45, y = Math.round(a.top - zero.top + a.height / 2), button = aim.matches('.mt-btn');
        const to = Math.round(a.left - zero.left) - (button ? 0 : 8), step = miStepOf(fault);
        if (S.where !== 'after') { setAttr(E.lead, 'data-gl', 'none'); return; }
        const hurt = !P.down && !P.row && ['fault', 'warn'].includes(st[id]) && P.lane[id], x = hurt ? P.lane[id] : Math.max(L + 70, P.x[step] || P.x[id] || P.right - 70);
        const from = !hurt ? 'M' + x + ' ' + T : 'M' + x + ' ' + (id === 'pc' ? T - 12 : P.f.block + P.f.size) + ' V' + (T - r) + ' C' + x + ' ' + (T - c) + ' ' + (x - c) + ' ' + T + ' ' + (x - r) + ' ' + T;
        // on a phone the block stands right over its sheet: the line leaves the mark and runs down their left edge
        const own = P.down && P.shown !== BLOCKS && P.shown.includes(id) ? P.box[id].y + P.f.size / 2 : 0, h = 11;
        const d = P.down || P.row ? (own ? 'M' + (L + 14) + ' ' + own + ' H' + (L + h) + ' C' + (L + h * 0.45) + ' ' + own + ' ' + L + ' ' + (own + h * 0.45) + ' ' + L + ' ' + (own + h) : 'M' + L + ' ' + T) + ' V' + (y - r) + ' C' + L + ' ' + (y - c) + ' ' + (L + c) + ' ' + y + ' ' + (L + r) + ' ' + y + ' H' + to : from + ' H' + (L + r) + ' C' + (L + c) + ' ' + T + ' ' + L + ' ' + (T + c) + ' ' + L + ' ' + (T + r) + ' V' + (y - r) + ' C' + L + ' ' + (y - c) + ' ' + (L + c) + ' ' + y + ' ' + (L + r) + ' ' + y + ' H' + to;
        const fresh = E.lead.dataset.gl === undefined || E.lead.dataset.gl === 'none', p = line(E.lead, 'lead', 'gl-lead-line', d);
        setAttr(E.lead, 'data-gl', sheet.dataset.tone === 'amber' ? 'warn' : 'fault');
        if (!fresh || calm()) return;
        const len = p.getTotalLength();
        p.animate([{ strokeDasharray: '0 ' + len }, { strokeDasharray: len + ' 0' }], { duration: 600, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
    }

    // ---- following the product ----

    // One look per frame, and only the product's own elements are watched, so nothing here can wake itself
    let asked = 0;
    const calls = { sync: 0 };
    const soon = () => { if (!asked) asked = requestAnimationFrame(() => { asked = 0; calls.sync++; sync(); }); };

    function follow() {
        const watch = new MutationObserver(soon), what = { subtree: true, childList: true, characterData: true, attributes: true };
        watch.observe(q('#mt-map'), { ...what, attributeFilter: ['data-s', 'data-k', 'class', 'title', 'hidden'] });
        watch.observe(q('#mt-steps'), { attributes: true, subtree: true, attributeFilter: ['data-s', 'class'] });
        watch.observe(q('#mt-band'), { attributes: true, attributeFilter: ['data-s'] });
        if (q('#mt-feed-list')) watch.observe(q('#mt-feed-list'), { childList: true });
        ['#mt-verdict', '#mt-verdict-sub', '#mt-f-title', '#mt-f-sub', '#mt-f-body'].forEach((id) => watch.observe(q(id), { childList: true }));
        watch.observe(q('#mt-fault'), { attributes: true, attributeFilter: ['hidden', 'data-tone'] });
        watch.observe(S.el.large, { attributes: true, attributeFilter: ['open'] });
        watch.observe(q('#mt-twin-note'), { attributes: true, attributeFilter: ['hidden'] });
        mt.el.switcher.querySelectorAll('button').forEach((b) => watch.observe(b, { attributes: true, attributeFilter: ['aria-pressed', 'disabled'] }));
        const size = new ResizeObserver(soon);
        size.observe(S.el.scene);
        size.observe(q('#mt-fault'));
        window.addEventListener('resize', soon);
        // the unseen map cannot take the keyboard back when the help closes, so the station or the block of the help does
        q('#mt-fault').addEventListener('click', (event) => {
            if (!event.target.closest('[data-act="hide-fault"]')) return;
            const inc = mi.faultId ? miIncident(mi.faultId) : null, to = S.el.part[inc ? miPartOf(inc) : mi.part] || S.from;
            setTimeout(() => { if (to && document.activeElement === document.body) to.focus({ preventScroll: true }); });
        }, true);
    }

    function start() {
        if (S.built || typeof mt === 'undefined' || !mt.built) return false;
        miPaintPanel();
        build();
        follow();
        sync();
        return true;
    }

    headerState();
    if (!start() && q('#mt-band')) {
        const wait = new MutationObserver(() => { if (start()) wait.disconnect(); });
        wait.observe(q('#mt-band'), { childList: true });
    }
    window.groundLook = { calls, sync };
})();
