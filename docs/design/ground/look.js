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

    // Heights in px from the top of the drawing: the middle of the walls, of the line and of the email, the ground, the
    // blocks, the row of the PC, and the whole drawing. An open fault takes the short one, so its help stands on the screen too
    const FORMS = {
        normal: { wall: 78, line: 118, mail: 178, ground: 224, block: 292, pc: 384, high: 460 },
        short: { wall: 74, line: 106, mail: 154, ground: 192, block: 236, pc: 312, high: 380 }
    };
    const R = 22, AIR = 4, BLOCK = 56, PAIR = 5;

    function plan(width, form) {
        const f = FORMS[form], left = 32, w = width - 64, right = left + w, at = (part) => Math.round(left + w * part);
        const x = { start: left + 132, db: at(0.577), mail: at(0.722), tree: at(0.81), pledge: right - 66 };
        const step = (x.db - x.start) / 3;
        x.questions = Math.round(x.start + step);
        x.save = Math.round(x.start + 2 * step);
        const y = { start: f.line, questions: f.line, save: f.line, db: f.line, mail: f.mail, tree: f.wall, pledge: f.wall };
        const box = {
            admin: { x: left, w: x.questions - 14 - left },
            database: { x: x.questions + 14, w: x.db + 80 - x.questions - 14 },
            kiosk: { x: x.tree - 60, w: right - x.tree + 60 }
        };
        // the broken block's line to the help starts under its mark, the small parts stand under its name
        return { f, x, y, box, left, right, width, rest: box.kiosk.x + 58 };
    }

    // ---- the lines ----

    // a fault has the larger mark, so its lines end earlier
    const edge = (id) => (S.state[id] === 'fault' ? R * 1.3 : R) + AIR;
    const down = (P, id) => P.y[id] + edge(id);
    // a root straight up from its block
    const rise = (P, id, dx) => 'M' + (P.x[id] + dx) + ' ' + P.f.block + ' V' + down(P, id);
    // a root that leans from the end of its block to a station between two blocks
    const lean = (P, id, from, dx) => {
        const a = P.f.block, b = P.f.ground - 14, m = (a - b) * 0.56, to = P.x[id] + dx;
        return 'M' + from + ' ' + a + ' C' + from + ' ' + (a - m) + ' ' + to + ' ' + (b + m) + ' ' + to + ' ' + b + ' V' + down(P, id);
    };
    // a root that runs along under the ground first, then turns up. Both bends are wide and low, like the bands of the crest
    const run = (P, id, from, dx) => {
        const to = P.x[id] + dx, a = P.f.block, m = P.runY, b = P.f.ground - 26, w = 104, k = 0.6;
        return 'M' + from + ' ' + a + ' C' + from + ' ' + (a - (a - m) * k) + ' ' + (from + w * (1 - k)) + ' ' + m + ' ' + (from + w) + ' ' + m +
            ' H' + (to - w) + ' C' + (to - w * (1 - k)) + ' ' + m + ' ' + to + ' ' + (m - (m - b) * (1 - k)) + ' ' + to + ' ' + b + ' V' + down(P, id);
    };
    // the fork behind Saving: both twigs leave in the direction of the line and arrive level
    const twig = (P, from, to, share, k) => {
        const x0 = P.x[from] + edge(from), x1 = P.x[to] - edge(to), y0 = P.y[from], y1 = P.y[to], end = x0 + (x1 - x0) * share, d = end - x0;
        return 'M' + x0 + ' ' + y0 + ' C' + (x0 + d * k) + ' ' + y0 + ' ' + (end - d * k) + ' ' + y1 + ' ' + end + ' ' + y1 + ' H' + x1;
    };
    const level = (P, from, to) => 'M' + (from ? P.x[from] + edge(from) : 0) + ' ' + P.y[to] + ' H' + (P.x[to] - edge(to));

    const NS = 'http://www.w3.org/2000/svg';
    const drawn = new Map(), broken = new Set();
    function line(group, key, cls, d, state) {
        let p = drawn.get(key);
        if (!p) {
            p = document.createElementNS(NS, 'path');
            p.setAttribute('class', cls);
            group.append(p);
            drawn.set(key, p);
        }
        const moved = p.getAttribute('d') !== d, was = p.dataset.gl;
        if (moved) p.setAttribute('d', d);
        if (state !== undefined && was !== state) p.dataset.gl = state;
        const cut = state === 'broken' || state === 'expected' || (state === 'fault' && cls === 'gl-stem'), turned = was !== undefined && cut !== broken.has(p);
        if (cut) broken.add(p); else broken.delete(p);
        if (moved || turned || was === undefined) dash(p, cut, cls === 'gl-root', turned);
        return p;
    }

    // A broken line has a gap of 24 px in its middle, and a root is dashed on both sides of it. Whole and broken use the same
    // list of dashes, so the gaps can open together and close one after the other, from the block up
    function dash(p, cut, dashed, moves) {
        const len = p.getTotalLength(), list = [];
        const side = (a, b) => {
            const n = dashed ? Math.max(1, Math.round((b - a) / 14)) : 1, one = (b - a) / n;
            for (let i = 0; i < n; i++) list.push([one - (i < n - 1 ? 6 : 0), i < n - 1 ? 6 : 0]);
        };
        const mid = dashed ? len * 0.42 : len - Math.min(46, len / 2);
        side(0, mid - 12);
        list[list.length - 1][1] = 24;
        side(mid + 12, len);
        const at = (closed) => list.map(([d, g], i) => (i < closed ? (d + g) + ' 0' : d + ' ' + g)).join(' ');
        const open = at(0), whole = at(list.length);
        p.getAnimations().forEach((a) => a.cancel());
        p.style.strokeDasharray = cut ? open : '';
        if (!moves || calm()) return;
        if (cut) p.animate([{ strokeDasharray: whole }, { strokeDasharray: open }], { duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
        else p.animate(list.map((_, i) => ({ strokeDasharray: at(i) })).concat({ strokeDasharray: whole }), { duration: 600, easing: 'linear' });
    }

    // ---- the drawing ----

    const S = { built: false, el: {}, state: {}, closed: new Set(), from: null };

    function build() {
        const page = q('#maintenance-page'), band = q('#mt-band'), steps = q('#mt-steps'), path = q('#mt-path');
        const mark = '<i class="gl-mark" aria-hidden="true"></i>';
        const name = (id) => maintenanceDependencies.PARTS[id].name;
        const wall = (id) => '<button type="button" class="gl-wall" data-part="' + id + '">' + uiIcon(MT_NODES[id].icon, 17) + '<strong>' + name(id) + '</strong><span class="gl-say"></span>' + mark + '</button>';
        const block = (id) => '<button type="button" class="gl-block gl-part" data-part="' + id + '">' + mark + '<span><strong>' + name(id) + '</strong><span class="gl-say"></span></span></button>';
        const small = (id) => '<button type="button" class="gl-part" data-part="' + id + '">' + mark + '<strong>' + name(id) + '</strong><span class="gl-say"></span></button>';
        const scene = make('<section class="gl-scene" id="gl-scene" aria-label="Visitor sign off"><div class="gl-soil"></div>' +
            '<svg class="gl-art" aria-hidden="true"><g></g><g></g></svg><p class="gl-cap is-up">What visitors meet</p>' +
            '<div class="gl-walls">' + WALLS.map(wall).join('') + '</div><p class="gl-cap is-low">What carries it</p>' +
            '<div class="gl-low">' + BLOCKS.map(block).join('') +
            '<button type="button" class="gl-pc gl-part" data-part="pc">' + mark + '<strong>' + name('pc') + '</strong>' +
            MT_READ.map(([k, word]) => '<span class="gl-hw" data-k="' + k + '"><em>' + word + '</em><b><span></span></b><i><u></u></i></span>').join('') + '</button>' +
            '<div class="gl-rest">' + REST.map(small).join('') + '</div></div></section>');
        const view = make('<div class="gl-view" role="group" aria-label="Show the visitor sign off as"><button type="button" data-view="map">Drawing</button><button type="button" data-view="twin">Live twin</button></div>');
        band.after(view, make('<p class="gl-note" id="gl-note"></p>'), scene);
        q('.gl-cap.is-up', scene).after(steps);
        scene.after(q('#mt-fault-slot'), q('#mt-part-slot'), q('#mt-local'));
        // the map stays in the page unseen: it gives the states and takes the clicks
        path.classList.add('gl-hidden');
        scene.append(path);
        const E = S.el;
        Object.assign(E, { page, scene, view, note: q('#gl-note'), art: q('svg', scene), low: q('svg g', scene), up: q('svg g + g', scene), rest: q('.gl-rest', scene), pc: q('.gl-pc', scene), part: {}, hw: {} });
        scene.querySelectorAll('[data-part]').forEach((el) => { E.part[el.dataset.part] = el; });
        MT_READ.forEach(([k]) => { E.hw[k] = q('.gl-hw[data-k="' + k + '"]', scene); });
        scene.addEventListener('click', (event) => {
            const el = event.target.closest('[data-part]');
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
    function faultOpen() {
        const box = q('#mt-fault');
        if (!box || box.hidden || !mi.faultId) return null;
        const inc = miIncident(mi.faultId);
        return inc && !miDone(inc) && !miOver(inc) ? inc : null;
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
        [...WALLS, ...BLOCKS, ...REST].forEach((id) => paintPart(id, partState(id, over.parts)));
        paintPart('pc', paintReadings(partState('pc', over.parts)));
        const band = q('#mt-band'), tone = { ok: 'ok', warn: 'warn', fault: 'fault', fixing: mt.band && mt.band.v.back ? 'back' : 'fault', meant: 'closed', checking: 'checking', off: 'idle' };
        setAttr(band, 'data-gl', tone[band.dataset.s] || 'idle');
        E.view.querySelectorAll('button').forEach((b) => {
            const own = mt.el.view[b.dataset.view];
            setAttr(b, 'aria-pressed', own.getAttribute('aria-pressed'));
            b.disabled = own.disabled;
        });
        setText(E.note, mt.el.note.hidden ? '' : mt.el.note.textContent);
        headerState();
        layout();
    }

    function layout() {
        const E = S.el, width = E.scene.clientWidth;
        if (!width) return;
        const fault = faultOpen(), form = fault ? 'short' : 'normal', P = plan(width, form), f = P.f;
        P.runY = Math.round(f.ground + (f.block - f.ground) * 0.6);
        setAttr(E.scene, 'data-form', form);
        setVar(E.scene, '--h', f.high + 'px');
        setVar(E.scene, '--ground', f.ground + 'px');
        const put = (el, x, y, w) => { setVar(el, '--x', x + 'px'); setVar(el, '--y', y + 'px'); if (w) setVar(el, '--w', w + 'px'); };
        PATH.forEach((id) => put(mt.el.step[id], P.x[id], P.y[id] - R - 48));
        WALLS.forEach((id) => put(E.part[id], P.x[id], P.y[id] - R - 48));
        BLOCKS.forEach((id) => put(E.part[id], P.box[id].x, f.block, P.box[id].w));
        // the readings begin under the name of the database and end with its block. The lane under its mark stays free for a fault
        const db = P.box.database, first = db.x + 58 - P.left, gap = 24, col = (db.w - 58 + gap) / 4;
        put(E.pc, P.left, f.pc, db.x + db.w - P.left);
        MT_READ.forEach(([k], i) => { const el = E.hw[k]; setVar(el, '--x', first + i * col + 'px'); setVar(el, '--w', col - gap + 'px'); });
        put(E.rest, P.rest, f.pc);
        art(P, fault);
    }

    function art(P, fault) {
        const { low, up } = S.el, st = S.state, box = P.box;
        const needs = (id) => (PATH.includes(id) ? maintenanceDependencies.stepOf(id).needs : maintenanceDependencies.EDGES.filter((e) => e.user === id && e.kind === 'required').map((e) => e.provider));
        // a root is broken when its block is down and what it carries feels it
        const hold = (id, by) => (st[by] === 'fault' && st[id] !== 'ok' ? 'broken' : 'whole');
        const has = (id, by) => needs(id).includes(by);
        const root = (id, by, d) => { if (has(id, by)) line(low, by + '-' + id, 'gl-root', d, hold(id, by)); };
        const end = box.database.x + box.database.w;
        root('start', 'admin', rise(P, 'start', 0));
        root('questions', 'admin', lean(P, 'questions', P.x.questions - 58, -PAIR));
        root('questions', 'database', lean(P, 'questions', P.x.questions + 58, PAIR));
        root('save', 'database', rise(P, 'save', 0));
        root('db', 'database', rise(P, 'db', 0));
        WALLS.forEach((id) => root(id, 'kiosk', rise(P, id, PAIR)));
        // the long root passes in front of the short one, with air around it
        line(low, 'air', 'gl-air', 'M' + (P.x.tree + PAIR - 12) + ' ' + P.runY + ' h24');
        WALLS.forEach((id) => root(id, 'database', run(P, id, end - 34, -PAIR)));

        line(up, 'tree', 'gl-twig', twig(P, 'db', 'tree', 0.62, 0.5), st.tree);
        line(up, 'pledge', 'gl-twig', level(P, 'tree', 'pledge'), st.pledge);
        line(up, 'mail', 'gl-stem', twig(P, 'db', 'mail', 0.8, 0.55), st.mail);
        PATH.slice(0, 4).forEach((id, i) => line(up, 'to-' + id, 'gl-stem', level(P, PATH[i - 1], id), st[id]));

        // from the broken block, or from the row of the PC, down to its help
        const part = fault ? miPartOf(fault) : null, hurt = st[part] === 'fault' || st[part] === 'warn';
        const from = !hurt ? null : part === 'admin' ? [P.box.admin.x + P.box.admin.w - 32, P.f.block + BLOCK] : BLOCKS.includes(part) ? [P.box[part].x + 32, P.f.block + BLOCK] : part === 'pc' ? [P.left + 32, P.f.pc + 46] : null;
        const lead = line(low, 'lead', 'gl-lead', from ? 'M' + from[0] + ' ' + from[1] + ' V' + P.f.high : 'M0 0', from ? st[part] : 'none');
        setAttr(lead, 'display', from ? null : 'none');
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
        watch.observe(q('#mt-fault'), { attributes: true, attributeFilter: ['hidden', 'data-tone'] });
        watch.observe(q('#mt-f-title'), { childList: true, characterData: true, subtree: true });
        watch.observe(q('#mt-twin-note'), { attributes: true, attributeFilter: ['hidden'] });
        mt.el.switcher.querySelectorAll('button').forEach((b) => watch.observe(b, { attributes: true, attributeFilter: ['aria-pressed', 'disabled'] }));
        new ResizeObserver(soon).observe(S.el.scene);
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
