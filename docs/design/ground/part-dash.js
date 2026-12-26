// Owner: Role 3, Jun Kai.
// The Dashboard and the Hardware page in the look "Ground line". The numbers come only from answers the page gets anyway:
// this file reads a copy of them, draws them and writes a chart again as bars from its own values. It asks the server nothing.
(() => {
    if (window.groundDash) return;
    const q = (sel, from) => (from || document).querySelector(sel);
    const all = (sel, from) => Array.from((from || document).querySelectorAll(sel));
    const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
    const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };
    const setAttr = (el, name, value) => {
        if (value === null || value === undefined) { if (el.hasAttribute(name)) el.removeAttribute(name); } else if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value);
    };
    const setVar = (el, name, value) => { if (el.style.getPropertyValue(name) !== String(value)) el.style.setProperty(name, value); };
    const calls = { paint: 0, dress: 0, part: 0 };

    // ============ the answers ============

    const OLD = 3 * 60000; // the same age at which the product stops to trust an answer
    const got = {};        // name: { value, at, failed }
    const WANT = {
        '/api/admin/maintenance/status': ['status', (d) => d.status],
        '/api/admin/maintenance/overview': ['status', (d) => d.overview],
        '/api/admin/dashboard': ['stats', (d) => d.stats],
        '/api/admin/leaf-pledge-trends': ['days', (d) => d.data],
        '/api/admin/hardware/live': ['live', (d) => d.live],
        '/api/admin/hardware/settings': ['lines', (d) => d.alerts]
    };
    function keep(name, value) {
        if (value) got[name] = { value, at: Date.now(), failed: false };
        else if (got[name]) got[name].failed = true;
        else got[name] = { value: null, at: Date.now(), failed: true };
        soon();
    }
    const ask = window.fetch;
    window.fetch = function (input, init) {
        const sent = ask.apply(this, arguments);
        try {
            const url = new URL(typeof input === 'string' ? input : input.url || String(input), location.href), want = WANT[url.pathname];
            if (want && url.origin === location.origin && String((init && init.method) || input.method || 'GET').toUpperCase() === 'GET') {
                sent.then((r) => r.clone().json().then((d) => keep(want[0], r.ok && d.success ? want[1](d) : null)))
                    .catch((err) => { if (!err || err.name !== 'AbortError') keep(want[0], null); });
            }
        } catch { /* an address that cannot be read is none of ours */ }
        return sent;
    };
    const fresh = (name) => { const g = got[name]; return g && !g.failed && Date.now() - g.at < OLD ? g.value : null; };
    // the server counts its days in Singapore time
    const day = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

    // ============ the Dashboard: the drawing ============

    const WORD = { ok: 'Working', warn: 'Needs a look', fault: 'Fault', back: 'Working again', idle: 'Not checked', closed: 'Closed', unwatched: 'Not monitored', expected: 'Expected' };
    const TONE = { ok: 'ok', warn: 'warn', fail: 'fault', closed: 'closed', idle: 'idle' };
    const PATH = ['start', 'questions', 'save', 'db', 'mail'], WALLS = ['tree', 'pledge'], SERVERS = ['admin', 'database', 'kiosk'];
    const READ = [['cpu', 'CPU', 'cpu'], ['mem', 'Memory', 'memory'], ['gpu', 'GPU', 'gpu'], ['disk', 'Disk', 'disk']];
    const S = { el: null, last: '', timer: 0 };

    const amount = (n, one, more) => (Number.isFinite(n) ? { n, word: n === 1 ? one : more } : null);

    // What every station says: its state, and today's number or the words of the product. A number nobody knows is not there
    function model() {
        const now = Date.now(), o = fresh('status'), list = maintenanceVerdict.cards(o, { now, failed: !o });
        const server = o && o.kioskServer && !o.kioskServer.stale && typeof o.kioskServer.answers === 'boolean' ? [{ key: 'kiosk', status: o.kioskServer.answers ? 'ok' : 'down' }] : [];
        const nodes = maintenanceVerdict.nodes(o, server, now), out = { stop: {}, block: {} };
        list.forEach((c) => { out.stop[c.key] = { state: TONE[c.s] || 'idle', name: c.name, say: c.text, title: c.title }; });

        const ready = o && o.readiness && o.lastRun && o.readiness.runAt === o.lastRun.at ? o.readiness : {}, tab = ready.tablets || {}, start = out.stop.start;
        if (start.state === 'ok') {
            if (tab.state === 'online' && tab.online > 0) start.num = amount(tab.online, 'tablet online', 'tablets online');
            else if (['none-today', 'never', 'stopped'].includes(tab.state)) { start.say = 'No tablet online'; if (tab.gone && tab.expected) start.state = 'warn'; }
        }
        const ask3 = /^(\d+) questions? (loads?)$/.exec(out.stop.questions.say);
        if (ask3) out.stop.questions.num = { n: Number(ask3[1]), word: ask3[2] };
        const stats = fresh('stats'), days = fresh('days'), today = day(now), last = days && Array.isArray(days.dates) ? days.dates.lastIndexOf(today) : -1;
        const calm = (s) => !['warn', 'fault'].includes(s.state);
        if (stats && day(got.stats.at) === today && calm(out.stop.save) && typeof stats.feedbackToday === 'number') out.stop.save.num = amount(stats.feedbackToday, 'today', 'today');

        WALLS.forEach((id) => {
            const n = nodes[id], s = { state: n.k === 'expected' ? 'expected' : n.k === 'unknown' ? 'unwatched' : TONE[n.s] || 'idle', name: maintenanceDependencies.PARTS[id].name, say: n.line, title: n.title };
            const row = days && last >= 0 ? (id === 'tree' ? days.leafData : days.pledgeData) : null;
            if (row && typeof row[last] === 'number' && !['expected', 'warn', 'fault'].includes(s.state)) s.num = id === 'tree' ? amount(row[last], 'new leaf', 'new leaves') : amount(row[last], 'pledge', 'pledges');
            out.stop[id] = s;
        });
        // a server only stands in the ground when something is wrong with it
        SERVERS.forEach((id) => {
            const back = id === 'kiosk' && o && o.kioskDown && o.kioskDown.gone, state = back ? 'back' : TONE[nodes[id].s];
            if (o && ['warn', 'fault', 'back'].includes(state)) out.block[id] = { state, name: maintenanceDependencies.PARTS[id].name, say: back ? WORD.back : nodes[id].line };
        });

        out.hurt = [...Object.values(out.stop), ...Object.values(out.block)].some((s) => s.state === 'fault');
        const live = fresh('live'), lines = fresh('lines') || {}, part = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
        const value = live ? { cpu: part(live.cpu), mem: part(live.memory && live.memory.percent), gpu: part(live.gpu && live.gpu.percent), disk: part(live.disk && live.disk.percent) } : null;
        out.pc = { read: value, state: 'idle', level: {} };
        if (value) {
            const known = READ.filter(([k]) => value[k] !== null);
            known.forEach(([k, , key]) => { const line = lines[key] || { warn: 85, critical: 95 }; out.pc.level[k] = value[k] >= line.critical ? 'fault' : value[k] >= line.warn ? 'warn' : null; });
            const levels = Object.values(out.pc.level);
            out.pc.state = levels.includes('fault') ? 'fault' : levels.includes('warn') ? 'warn' : known.length ? 'ok' : 'idle';
        }
        return out;
    }

    // Where everything stands, in px. The places across are the ones of the Maintenance page
    const AIR = 4, WIDEST = 1400, BLOCK = 50;
    function plan(width, m) {
        const left = 32, w = Math.min(width - 64, WIDEST), right = left + w, t = Math.max(0, Math.min(1, (w - 850) / 290)), at = (a, b) => Math.round(left + w * (a + (b - a) * t));
        const x = { start: at(0.14, 0.152), db: at(0.545, 0.585), mail: at(0.665, 0.713), tree: at(0.76, 0.808), pledge: right - 69 }, step = (x.db - x.start) / 3;
        x.questions = Math.round(x.start + step);
        x.save = Math.round(x.start + 2 * step);
        // a broken server stands on the layer of the PC, as on the Maintenance page. The band under the line is as high as it needs
        const y = { start: 106, questions: 106, save: 106, db: 106, mail: 150, tree: 76, pledge: 76 }, ground = 186, some = Object.keys(m.block).length > 0;
        const two = !!(m.block.admin || m.block.database), block = ground + 24, rock = some ? block + BLOCK + (two ? 24 : 0) : ground + 40, rail = rock - (some && !two ? 24 : two ? 12 : 20);
        const box = {
            admin: { x: left, w: x.questions - 8 - left },
            database: { x: x.questions + 8, w: x.db + 68 - x.questions - 8 },
            kiosk: { x: x.tree - 58, w: right - x.tree + 58 }
        };
        const first = left + Math.max(168, Math.round(w * 0.165)), col = (box.kiosk.x - 8 - first) / 4, narrow = col < 150;
        return { x, y, ground, block, rail, rock, size: BLOCK, two, box, left, right, reads: [0, 1, 2, 3].map((i) => Math.round(first + i * col)), narrow, read: Math.round(col - (narrow ? 28 : 36)), high: rock + 68, r: 22 };
    }
    // the phone: the same line from top to bottom. The email leaves it to the side, because the leaf still grows without it
    function planTall(width, m) {
        const left = innerWidth <= 760 ? 16 : 32, right = Math.min(width - left, left + 520), line = left + 14, row = 46, y = {}, x = {};
        [...PATH, ...WALLS].forEach((id, i) => { x[id] = id === 'mail' ? line + 34 : line; y[id] = 28 + i * row; });
        const ground = y.pledge + 34, hurt = SERVERS.filter((id) => m.block[id]), block = ground + 22, rock = hurt.length ? block + hurt.length * (BLOCK + 4) - 4 : ground + 24, box = {}, col = (right - left + 12) / 4;
        hurt.forEach((id, i) => { box[id] = { x: left, w: right - left, y: block + i * (BLOCK + 4) }; });
        return { tall: true, x, y, ground, block, rock, size: BLOCK, box, left, right, reads: [0, 1, 2, 3].map((i) => Math.round(left + i * col)), read: Math.floor(col - 12), high: rock + (m.pc.read ? 118 : 56), r: 14 };
    }

    const f = (n) => Math.round(n * 10) / 10;
    // a disc that works steps back while something is broken, as on the Maintenance page
    const radius = (P, s, hurt) => (s === 'fault' ? P.r * 1.3 : hurt && !['warn', 'expected'].includes(s) ? P.r * 0.773 : P.r);

    // the paths in two lists: the roots, and the line of the visitors
    function art(P, m) {
        const st = m.stop, low = [], up = [];
        const path = (to, cls, d, state, cut, wide) => to.push('<path class="' + cls + '" d="' + d + '"' + (state ? ' data-gl="' + state + '"' : '') + (cut ? ' data-cut="' + cut + '"' : '') + (wide ? ' style="--w:' + wide + 'px"' : '') + '/>');
        const edge = (id) => radius(P, st[id].state, m.hurt) + AIR;
        const gap = (id) => (st[id].state === 'fault' ? 'end' : '');
        const needs = (id) => (PATH.includes(id) ? maintenanceDependencies.stepOf(id).needs : maintenanceDependencies.EDGES.filter((e) => e.user === id && e.kind === 'required').map((e) => e.provider));
        const hurt = (id) => needs(id).find((by) => m.block[by]);
        const broken = (id) => (m.block[hurt(id)].state === 'fault' && st[id].state !== 'ok' ? 'broken' : null);
        // no check watches the walls, so their roots are as thin and grey as their twig
        const kind = (id) => 'gl-root' + (['unwatched', 'expected', 'idle'].includes(st[id].state) ? ' is-quiet' : '');

        if (P.tall) {
            const X = P.x.start, top = (id) => f(P.y[id] - edge(id)), end = (id) => f(P.y[id] + edge(id));
            PATH.slice(0, 4).forEach((id, i) => path(up, 'gl-stem', 'M' + X + ' ' + (i ? end(PATH[i - 1]) : 0) + ' V' + top(id), st[id].state, '', 7 - i));
            const y0 = P.y.db + 20, d = P.x.mail - edge('mail') - X, by = hurt('pledge'), cut = by && broken('pledge');
            path(up, 'gl-twig', 'M' + X + ' ' + end('db') + ' V' + top('tree'), st.tree.state, st.tree.state === 'expected' ? 'end' : '');
            path(up, 'gl-stem', 'M' + X + ' ' + y0 + ' C' + X + ' ' + (P.y.mail - 9) + ' ' + f(X + d * 0.3) + ' ' + P.y.mail + ' ' + f(X + d) + ' ' + P.y.mail, st.mail.state, '', 4);
            path(up, 'gl-twig', 'M' + X + ' ' + end('tree') + ' V' + top('pledge'), st.pledge.state);
            path(low, cut ? 'gl-root' : kind('pledge'), 'M' + X + ' ' + (by ? P.box[by].y : P.rock + 32 - 18) + ' V' + end('pledge'), cut, cut ? 'root' : '');
            return { low: low.join(''), up: up.join('') };
        }
        // every root bends to the side of the PC and ends in one line that leads to it, like the roots of one tree
        const joint = (x) => x - 62;
        const root = (x, y0) => 'M' + joint(x) + ' ' + P.rail + ' C' + (joint(x) + 38) + ' ' + P.rail + ' ' + x + ' ' + (P.rail - 14) + ' ' + x + ' ' + (P.rail - 48) + ' V' + y0;
        const free = [...PATH, ...WALLS].filter((id) => id !== 'mail' && !hurt(id)), far = (list) => joint(Math.max(...list.map((id) => P.x[id])));
        const known = free.filter((id) => !kind(id).includes('quiet')), quiet = free.filter((id) => kind(id).includes('quiet'));
        const end = P.left + 34, foot = P.rock + 34 - (m.pc.state === 'fault' ? 18 : 14) - AIR, rise = 'M' + end + ' ' + foot + ' V' + (P.rail + 16) + ' C' + end + ' ' + (P.rail + 5) + ' ' + (end + 7) + ' ' + P.rail + ' ' + (end + 20) + ' ' + P.rail;
        if (quiet.length) path(low, 'gl-root is-quiet', (known.length ? 'M' + far(known) + ' ' + P.rail : rise) + ' H' + far(quiet));
        quiet.forEach((id) => path(low, 'gl-root is-quiet', root(P.x[id], f(P.y[id] + edge(id)))));
        if (known.length) path(low, 'gl-root', rise + ' H' + Math.max(far(known), end + 20));
        known.forEach((id) => path(low, 'gl-root', root(P.x[id], f(P.y[id] + edge(id)))));
        [...PATH, ...WALLS].filter(hurt).forEach((id) => {
            const x = P.x[id], y0 = f(P.y[id] + edge(id)), b = P.box[hurt(id)], from = Math.max(b.x + 34, Math.min(b.x + b.w - 34, x)), side = Math.sign(x - from), cut = broken(id), a = P.block, m1 = a - 9;
            const d = !side ? 'M' + x + ' ' + a + ' V' + y0
                : Math.abs(x - from) < 90 ? 'M' + from + ' ' + a + ' C' + from + ' ' + (a - 34) + ' ' + x + ' ' + (a - 26) + ' ' + x + ' ' + (a - 60) + ' V' + y0
                : 'M' + from + ' ' + a + ' C' + from + ' ' + (a - 6) + ' ' + (from + side * 4) + ' ' + m1 + ' ' + (from + side * 14) + ' ' + m1 + ' H' + (x - side * 62) + ' C' + (x - side * 24) + ' ' + m1 + ' ' + x + ' ' + (a - 22) + ' ' + x + ' ' + (a - 56) + ' V' + y0;
            path(low, cut ? 'gl-root' : kind(id), d, cut, cut ? 'root' : '');
        });
        const twig = (from, to, share, k) => {
            const x0 = P.x[from] + edge(from), x1 = P.x[to] - edge(to), y0 = P.y[from], y1 = P.y[to], end = x0 + (x1 - x0) * share, d = end - x0;
            return 'M' + f(x0) + ' ' + y0 + ' C' + f(x0 + d * k) + ' ' + y0 + ' ' + f(end - d * k) + ' ' + y1 + ' ' + f(end) + ' ' + y1 + ' H' + f(x1);
        };
        const level = (from, to) => 'M' + (from ? f(P.x[from] + edge(from)) : 0) + ' ' + P.y[to] + ' H' + f(P.x[to] - edge(to));
        path(up, 'gl-twig', twig('db', 'tree', 0.6, 0.5), st.tree.state, st.tree.state === 'expected' ? 'start' : '');
        path(up, 'gl-twig', level('tree', 'pledge'), st.pledge.state);
        // the line of the visitors is a trunk: thick where they come in, thin at the twigs
        path(up, 'gl-stem', twig('db', 'mail', 0.8, 0.55), st.mail.state, gap('mail'), 5);
        PATH.slice(0, 4).forEach((id, i) => path(up, 'gl-stem', level(PATH[i - 1], id), st[id].state, gap(id), 9 - i));
        return { low: low.join(''), up: up.join('') };
    }

    // A broken root has one even row of dashes, a broken line of the visitors one gap of 24 px, as on the Maintenance page
    function cutLine(p) {
        const len = p.getTotalLength(), kind = p.dataset.cut;
        if (kind === 'root') { const n = Math.max(2, Math.round(len / 17)), one = len / n; p.style.strokeDasharray = f(one * 0.6) + ' ' + f(one * 0.4); return; }
        p.style.strokeDasharray = (kind === 'start' ? 12 : f(Math.max(8, len - 58))) + ' 24 ' + f(len) + ' 0';
    }

    // The large sentence is the one of the Maintenance page, and each half of it gets the mark of what it says. The incident
    // with its time is the small line. The product writes its words only when they change, so they are changed here once
    function answer() {
        const box = q('#wg-answer'), big = q('strong', box), small = q('.wg-answer-sub', box), find = ' Open incident, opened ', at = small.textContent.indexOf(find);
        if (at > 0 && !small.dataset.gl) {
            const can = small.textContent.slice(0, at), when = small.textContent.slice(at);
            setText(small, big.textContent + '.' + when);
            big.textContent = can;
            small.dataset.gl = 'turned';
        }
        const text = big.textContent, cut = text.search(/, (but|and) /), split = cut > 0 && /^(Visitors can sign off|The sign off checks)/.test(text);
        if (split && !q('.gl-half', big)) {
            const half = (t) => { const s = document.createElement('span'); s.className = 'gl-half'; s.textContent = t; return s; };
            big.replaceChildren(half(text.slice(0, cut + 1)), ' ', half(text.slice(cut + 2)));
            big.firstChild.dataset.gl = 'ok';
        }
        const o = fresh('status');
        if (split) setAttr(big.lastChild, 'data-gl', o && o.kioskDown && o.kioskDown.gone && box.dataset.s === 'warn' ? 'back' : { fault: 'fault', warn: 'warn' }[box.dataset.s] || 'idle');
        setAttr(box, 'data-halves', split ? '' : null);
    }
    function followAnswer() {
        const box = q('#wg-answer'), small = q('.wg-answer-sub', box);
        const watch = new MutationObserver(() => { delete small.dataset.gl; answer(); watch.takeRecords(); });
        watch.observe(q('strong', box), { childList: true });
        watch.observe(small, { childList: true });
        answer();
        watch.takeRecords();
    }

    function build() {
        const answer = q('#wg-answer'), board = q('#wg-board');
        if (!answer || !board || typeof maintenanceVerdict === 'undefined') return;
        const mark = '<i class="gl-mark" aria-hidden="true"></i>';
        const icon = Object.fromEntries(maintenanceVerdict.cards(null, { failed: true }).map((c) => [c.key, c.icon]).concat(WALLS.map((id) => [id, id === 'tree' ? 'tree' : 'heart'])));
        const stop = (id) => '<button type="button" class="gl-wall" data-part="' + id + '">' + uiIcon(icon[id], 17) + '<strong></strong><span class="gl-now"><b></b><span class="gl-say"></span></span>' + mark + '</button>';
        const block = (id) => '<button type="button" class="gl-block gl-part" data-part="' + id + '" hidden>' + mark + '<span><strong></strong><span class="gl-say"></span></span></button>';
        const scene = make('<section class="gl-scene gl-day" id="gl-day" aria-label="Visitor sign off today"><div class="gl-soil"></div><div class="gl-rock"></div><svg class="gl-art" aria-hidden="true"><defs><clipPath id="gl-day-over"><rect x="-10" y="-10" width="4000"/></clipPath><clipPath id="gl-day-under"><rect x="-10" width="4000" height="4000"/></clipPath></defs>' +
            '<g clip-path="url(#gl-day-over)"></g><g class="gl-low" clip-path="url(#gl-day-under)"></g><g></g></svg>' +
            '<div class="gl-walls">' + [...PATH, ...WALLS].map(stop).join('') + '</div><div class="gl-low">' + SERVERS.map(block).join('') +
            '<button type="button" class="gl-pc gl-part" data-part="pc">' + mark + '<strong>' + maintenanceDependencies.PARTS.pc.name + '</strong><span class="gl-say"></span>' +
            READ.map(([k, word]) => '<span class="gl-hw" data-k="' + k + '"><em>' + word + '</em><b><span></span></b><i><u></u></i></span>').join('') + '</button>' +
            '<button type="button" class="gl-way" data-part="way">Open Maintenance<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></div></section>');
        answer.after(scene);
        const part = {};
        all('[data-part]', scene).forEach((el) => { part[el.dataset.part] = el; });
        S.el = { scene, part, art: all('.gl-art > g', scene), clips: all('clipPath rect', scene) };
        // every station is a way to the Maintenance page
        scene.addEventListener('click', (event) => { if (event.target.closest('[data-part]')) showPage('maintenance'); });
        new ResizeObserver(soon).observe(scene);
    }

    function paint() {
        const E = S.el, width = E ? E.scene.clientWidth : 0;
        if (!width) return;
        calls.paint++;
        answer();
        const m = model(), tall = width < 880, P = tall ? planTall(width, m) : plan(width, m);
        setAttr(E.scene, 'data-form', tall ? 'tall' : 'wide');
        setAttr(E.scene, 'data-hurt', m.hurt ? '' : null);
        setAttr(E.scene, 'data-narrow', P.narrow ? '' : null);
        setAttr(E.scene, 'data-two', P.two ? '' : null);
        [['--h', P.high], ['--ground', P.ground], ['--rock', P.rock], ['--size', P.size]].forEach(([k, v]) => setVar(E.scene, k, v + 'px'));
        const put = (el, x, y, w) => { setVar(el, '--x', x + 'px'); setVar(el, '--y', y + 'px'); if (w) setVar(el, '--w', w + 'px'); };
        const name = (el, s, say) => {
            setAttr(el, 'data-gl', s.state);
            setText(q('strong', el), s.name);
            setText(q('.gl-say', el), say);
            setAttr(el, 'title', s.title || null);
            setAttr(el, 'aria-label', s.name + ': ' + WORD[s.state] + '. ' + (s.num ? s.num.n + ' ' : '') + say + '. Open Maintenance');
        };
        Object.keys(m.stop).forEach((id) => {
            const el = E.part[id], s = m.stop[id], b = q('.gl-now b', el);
            name(el, s, s.num ? s.num.word : s.say);
            setText(b, s.num ? s.num.n.toLocaleString() : '');
            b.hidden = !s.num;
            put(el, P.x[id], P.y[id]);
        });
        SERVERS.forEach((id) => {
            const el = E.part[id], s = m.block[id];
            el.hidden = !s;
            if (s) { name(el, s, s.say); put(el, P.box[id].x, P.box[id].y || P.block, P.box[id].w); }
        });
        const pc = E.part.pc, read = m.pc.read;
        setAttr(pc, 'data-gl', m.pc.state);
        setText(q('.gl-say', pc), read ? '' : WORD.idle);
        setAttr(pc, 'aria-label', 'Server PC: ' + WORD[m.pc.state] + '. ' + (read ? READ.map(([k, word]) => word + ' ' + (read[k] === null ? 'not known' : Math.round(read[k]) + '%')).join(', ') + '. ' : '') + 'Open Maintenance');
        put(pc, P.left, P.rock, tall ? P.right - P.left : P.box.kiosk.x - 8 - P.left);
        READ.forEach(([k], i) => {
            const el = q('.gl-hw[data-k="' + k + '"]', pc), v = read ? read[k] : null, level = m.pc.level[k] || null, b = q('b', el), had = q('.gl-mark', b);
            el.hidden = !read;
            setText(q('span', b), v === null ? 'n/a' : Math.round(v) + '%');
            setVar(el, '--v', v === null ? '0%' : Math.max(0, Math.min(100, v)) + '%');
            setVar(el, '--x', P.reads[i] - P.left + 'px');
            setVar(el, '--w', P.read + 'px');
            setAttr(el, 'data-gl', level);
            if (level && !had) b.append(make('<i class="gl-mark" aria-hidden="true"></i>'));
            if (!level && had) had.remove();
        });
        const way = E.part.way;
        way.hidden = tall;
        put(way, P.right, P.rock);
        const lines = art(P, m), key = lines.low + lines.up;
        if (key !== S.last) {
            S.last = key;
            // a root is drawn once over and once under the ground, each half in the colour of its side
            [lines.low, lines.low, lines.up].forEach((html, i) => { E.art[i].innerHTML = html; });
            setAttr(E.clips[0], 'height', P.ground + 10);
            setAttr(E.clips[1], 'y', P.ground);
            all('[data-cut]', E.scene).forEach(cutLine);
        }
        // the moment the oldest answer is too old, the drawing has to say so, also when no new answer comes
        clearTimeout(S.timer);
        const next = Math.min(...Object.values(got).filter((g) => !g.failed).map((g) => g.at + OLD - Date.now()).filter((t) => t > 0));
        if (Number.isFinite(next)) S.timer = setTimeout(soon, next + 50);
    }
    let asked = 0;
    function soon() { if (!asked) asked = requestAnimationFrame(() => { asked = 0; paint(); }); }

    // ============ the Dashboard: the charts ============

    // The board paints its widgets again and again, so each new chart is changed once, before the browser shows it.
    // A count per day is a bar from zero, drawn from the values the chart carries for its own tips
    const COUNTS = ['today', 'month', 'trends'];
    // the product names three grades here, the look has one word for each state
    const SAYS = { Normal: WORD.ok, High: WORD.warn, Critical: WORD.fault };
    const typeOf = (el) => { const box = el.closest('[data-type]'); return box ? box.dataset.type : ''; };

    function bars(chart, vals) {
        const top = Math.max(1, ...vals), n = vals.length, body = chart.closest('.wg-body'), big = typeOf(chart) === 'trends', high = Math.max(...vals);
        // the product puts the ring of its tip by this number, so ring and bar stay together
        chart.dataset.top = top;
        // the part of the width one bar takes
        setVar(body, '--k', ((n > 60 ? 0.9 : n > 14 ? 0.62 : big ? 0.42 : 0.5) / n).toFixed(5));
        body.classList.toggle('is-many', n > 14);
        const at = (i) => (n < 2 ? 50 : f((i / (n - 1)) * 10000) / 100), up = (v) => f((v / top) * (90 / 98) * 1000) / 10;
        chart.classList.add('gl-count');
        chart.append(make('<span class="gl-bars">' + (big && high > 0 ? '<em class="gl-top" style="bottom:' + up(high) + '%"><span>' + high.toLocaleString() + '</span></em>' : '') +
            vals.map((v, i) => (v > 0 ? '<i style="left:' + at(i) + '%;height:' + up(v) + '%"></i>' : '')).join('') +
            (big && vals[n - 1] !== undefined && high > 0 ? '<b style="left:' + at(n - 1) + '%;bottom:' + up(vals[n - 1]) + '%">' + vals[n - 1].toLocaleString() + '</b>' : '') + '</span>'));
    }
    const straight = (pts) => 'M' + pts.map((p) => f(p[0]) + ' ' + f(p[1])).join(' L');
    function readings(chart, vals) {
        const top = Number(chart.dataset.top) || 100;
        q('.wg-stroke', chart).setAttribute('d', straight(vals.map((v, i) => [(i / (vals.length - 1)) * 100, 98 - (v / top) * 90])));
        chart.classList.add('gl-reading');
    }
    // two lines on wish of the staff: straight from point to point
    function twoLines(chart) {
        const lines = all('.wg-stroke', chart), of = (second) => all('.wg-point', chart).filter((p) => p.classList.contains('is-second') === second).map((p) => [parseFloat(p.style.left), parseFloat(p.style.top)]);
        lines.forEach((p) => { const pts = of(p.classList.contains('is-second')); if (pts.length > 1) p.setAttribute('d', straight(pts)); });
        chart.classList.add('gl-reading');
    }
    function dress(root) {
        calls.dress++;
        all('.wg-chart:not(.gl-count):not(.gl-reading)', root).forEach((chart) => {
            const vals = (chart.dataset.vals || '').split(',').filter((v) => v !== '').map(Number);
            if (!vals.length) { if (q('.wg-point', chart)) twoLines(chart); return; }
            if (!vals.every(Number.isFinite)) return;
            if (COUNTS.includes(typeOf(chart))) bars(chart, vals); else if (vals.length > 1) readings(chart, vals);
        });
        all('.wg-bars', root).forEach((box) => setVar(box, '--n', box.children.length));
        all(':is(.wg-hw-pill, .wg-hw-note, .wg-item em)', root).forEach((el) => { if (SAYS[el.textContent] !== undefined) el.textContent = SAYS[el.textContent]; });
        all('.wg-hw-tile :is([data-tip], [data-tips]), .wg-hw-tile:is([data-tip], [data-tips])', root).forEach((el) => ['data-tip', 'data-tips'].forEach((name) => {
            if (el.hasAttribute(name)) setAttr(el, name, el.getAttribute(name).replace(/· (Normal|High|Critical)\b/g, (all, word) => '· ' + SAYS[word]));
        }));
    }
    function followBoard() {
        ['#wg-board', '#wg-tiles'].forEach((sel) => {
            const box = q(sel);
            if (!box) return;
            const watch = new MutationObserver(() => { dress(box); watch.takeRecords(); });
            watch.observe(box, { childList: true, subtree: true });
            dress(box);
            watch.takeRecords();
        });
    }

    // ============ the Hardware page ============

    const token = (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
    const PARTS = ['cpu', 'memory', 'gpu', 'disk'];

    function hardwarePaints() {
        const dark = document.documentElement.dataset.theme === 'dark';
        ['cpu', 'mem', 'gpu', 'disk'].forEach((k, i) => { HARDWARE_COLORS[PARTS[i]] = token('--gl-' + k); });
        // the product takes one fixed colour for the disk in dark mode, and it is the same light grey green there
        return { ink: token('--gl-ink'), soft: token('--gl-soft'), hair: token('--gl-hair'), line: token('--gl-line'), tint: token('--gl-tint'), warn: token('--gl-warn'), bad: token('--gl-bad'), page: token('--gl-page'), sign: token('--gl-sign'), text: token('--gl-text'), dark };
    }

    // the words of the note and of the settings that name the state on a card. They are fixed text, so once is enough
    const SAID = [['Normal, High and Critical', 'Working, Needs a look and Fault'], ['when each part counts as high or critical', 'from when each part needs a look or is a fault'],
        ['When each part counts as high or critical', 'From when each part needs a look or is a fault'], ['card says High', 'card says Needs a look'], ['card says Critical', 'card says Fault'],
        ['<b>High</b>', '<b>Needs a look</b>'], ['<b>Critical</b>', '<b>Fault</b>']];
    function hardwareWords() {
        const put = (text) => SAID.reduce((t, [from, to]) => t.replaceAll(from, to), text), page = q('#hardware-page');
        all('.ui-info-btn', page).forEach((el) => setAttr(el, 'aria-label', put(el.getAttribute('aria-label') || '')));
        all('template.ui-info-body', page).forEach((el) => { el.dataset.title = put(el.dataset.title || ''); const now = put(el.innerHTML); if (now !== el.innerHTML) el.innerHTML = now; });
        all('.inc-drawer-sub, .hw-drawer-text, .hw-alerts-legend dd', page).forEach((el) => { if (!el.children.length) setText(el, put(el.textContent)); });
    }

    // the page draws these two parts of its graph itself: the quiet ground of a graph, and the words at the end of a line
    function hardwareLook() {
        if (typeof hardwareCharts === 'undefined' || typeof Chart === 'undefined' || typeof hardwareGuidePlugin === 'undefined') return;
        let C = hardwarePaints();
        hardwareGuidePlugin.beforeDatasetsDraw = (chart) => {
            const { ctx, chartArea: A, scales } = chart;
            if (!A || !scales.x || !scales.y) return;
            const y = (v) => Math.round(scales.y.getPixelForValue(v));
            ctx.save();
            ctx.lineWidth = 1;
            // no samples: an even tone with its words, nothing that looks like a value
            (chart.$hardwareSpans || []).forEach(([from, to]) => {
                const x1 = Math.max(A.left, scales.x.getPixelForValue(from)), x2 = Math.min(A.right, scales.x.getPixelForValue(to));
                if (x2 - x1 < 3) return;
                ctx.fillStyle = C.tint;
                ctx.fillRect(x1, y(100), x2 - x1, y(0) - y(100));
                if (x2 - x1 < 120) return;
                ctx.fillStyle = C.soft;
                ctx.font = '14px ' + C.text;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText('No samples', (x1 + x2) / 2, y(42));
            });
            // one quiet line for the top value, and the ground line
            ctx.strokeStyle = C.hair;
            ctx.beginPath();
            ctx.moveTo(A.left, y(100) + 0.5);
            ctx.lineTo(A.right, y(100) + 0.5);
            ctx.stroke();
            ctx.fillStyle = C.line;
            ctx.fillRect(A.left, y(0), A.right - A.left, 2);
            // from where a value needs a look, and from where it is a fault
            ctx.textAlign = 'left';
            ctx.textBaseline = 'alphabetic';
            ctx.font = '12px ' + C.text;
            hardwareLinesFor(chart).forEach(([value, , , kind]) => {
                ctx.strokeStyle = ctx.fillStyle = kind === 'warn' ? C.warn : C.bad;
                ctx.setLineDash([2, 5]);
                ctx.beginPath();
                ctx.moveTo(A.left, y(value) + 0.5);
                ctx.lineTo(A.right, y(value) + 0.5);
                ctx.stroke();
                ctx.setLineDash([]);
                ctx.fillText(value + '%, ' + (kind === 'warn' ? WORD.warn : WORD.fault), A.left + 8, y(value) - 4);
            });
            ctx.restore();
        };
        // where the measured values end, why a forecast is missing, and the line under the pointer
        hardwareGuidePlugin.afterDraw = (chart) => {
            const { ctx, chartArea: A, scales } = chart;
            if (!A || !scales.x) return;
            const down = (x, colour) => { ctx.strokeStyle = colour; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(Math.round(x) + 0.5, A.top); ctx.lineTo(Math.round(x) + 0.5, A.bottom); ctx.stroke(); };
            ctx.save();
            const x = chart.$hardwareNow ? scales.x.getPixelForValue(chart.$hardwareNow) : NaN;
            if (x >= A.left && x <= A.right) {
                down(x, C.line);
                ctx.fillStyle = C.soft;
                ctx.font = '12px ' + C.text;
                ctx.textAlign = 'left';
                ctx.fillText('now', x + 6, A.bottom - 8);
            }
            const from = Math.max(A.left, x) + 16, width = A.right - from - 16;
            if (chart.$hardwareWaiting && width > 80) {
                ctx.font = '14px ' + C.text;
                ctx.textAlign = 'center';
                ctx.textBaseline = 'middle';
                const lines = hardwareWrap(ctx, chart.$hardwareWaiting, Math.min(width - 24, 320)), top = (A.top + A.bottom) / 2 - (lines.length - 1) * 10, wide = Math.max(...lines.map((t) => ctx.measureText(t).width)) + 24;
                ctx.fillStyle = C.page;
                ctx.fillRect(from + width / 2 - wide / 2, top - 16, wide, (lines.length - 1) * 20 + 32);
                ctx.fillStyle = C.soft;
                lines.forEach((t, i) => ctx.fillText(t, from + width / 2, top + i * 20));
            }
            const active = chart.getActiveElements();
            if (active.length) down(active[0].element.x, C.soft);
            ctx.restore();
        };
        // The last value of each line at its end, with its name when there is more than one. When the samples end before the
        // graph does, the words stand at the last sample and not at the edge: there they would look like a forecast
        const lastOf = (set) => { const d = (set && set.data) || []; for (let i = d.length - 1; i >= 0; i--) if (d[i] && Number.isFinite(d[i].y)) return d[i]; return null; };
        const words = (chart, keys) => {
            const { ctx, chartArea: A, scales } = chart;
            if (!A || !scales.x || !scales.y) return;
            const ends = keys.map((key, i) => { const [now, next] = chart.data.datasets.slice(i * 4, i * 4 + 2), end = lastOf(next) || lastOf(now); return end && { key, end, x: Math.min(A.right, scales.x.getPixelForValue(end.x)), y: scales.y.getPixelForValue(end.y) }; }).filter(Boolean).sort((a, b) => a.y - b.y);
            const room = 22, low = A.bottom - 10, inside = ends.length && A.right - Math.max(...ends.map((e) => e.x)) > 40;
            ends.forEach((e, i) => { e.to = Math.max(inside ? e.y - 14 : e.y, A.top + 10, i ? ends[i - 1].to + room : 0); });
            for (let i = ends.length - 1; i >= 0; i--) ends[i].to = Math.min(ends[i].to, i < ends.length - 1 ? ends[i + 1].to - room : low);
            ctx.save();
            ctx.textBaseline = 'middle';
            ctx.textAlign = 'left';
            ends.forEach((e) => {
                ctx.fillStyle = ctx.strokeStyle = hardwareColor(e.key);
                ctx.beginPath();
                ctx.arc(e.x, e.y, 4, 0, Math.PI * 2);
                ctx.fill();
                const value = Math.round(e.end.y) + '%', name = keys.length > 1 ? HARDWARE_NAMES[e.key] : '', big = '600 17px ' + C.sign, small = '14px ' + C.text;
                ctx.font = small;
                const nameWide = name ? ctx.measureText(name).width + 7 : 0;
                ctx.font = big;
                const wide = ctx.measureText(value).width, left = inside ? e.x + 4 - wide - nameWide : A.right + (name ? 22 : 14);
                if (!inside && name) {
                    ctx.lineWidth = 1;
                    ctx.beginPath();
                    ctx.moveTo(e.x + 6, e.y);
                    ctx.lineTo(left - 5, e.to);
                    ctx.stroke();
                }
                const write = (text, x, font, colour) => {
                    ctx.font = font;
                    if (inside) { ctx.strokeStyle = C.page; ctx.lineWidth = 5; ctx.lineJoin = 'round'; ctx.strokeText(text, x, e.to + 1); }
                    ctx.fillStyle = colour;
                    ctx.fillText(text, x, e.to + 1);
                };
                write(value, left, big, C.ink);
                if (name) write(name, left + wide + 7, small, C.soft);
            });
            ctx.restore();
        };
        hardwareEndLabelPlugin.afterDatasetsDraw = (chart) => words(chart, PARTS);
        hardwareGuidePlugin.afterDatasetsDraw = (chart) => { if (PARTS.includes(chart.$groundPart)) words(chart, [chart.$groundPart]); };
        const style = (chart, key) => {
            chart.$groundPart = key;
            chart.data.datasets.forEach((d) => { d.tension = 0; d.borderWidth = d.isBand ? 0 : 2; d.borderJoinStyle = 'round'; });
            const o = chart.options;
            o.scales.y.grid.display = false;
            o.scales.x.border.display = false;
            o.scales.y.ticks.stepSize = 50;
            [o.scales.x, o.scales.y].forEach((s) => { s.ticks.font = { size: 12, family: C.text }; });
            o.layout.padding = { top: 12, right: key === 'all' ? 122 : 56 };
            Object.assign(o.plugins.tooltip, { backgroundColor: C.ink, titleColor: C.page, bodyColor: C.page, cornerRadius: 4 });
        };
        const dress = () => {
            Object.keys(hardwareCharts).forEach((key) => {
                const chart = hardwareCharts[key];
                if (chart.$ground === C) return;
                chart.$ground = C;
                style(chart, key);
                if (chart.$hardwareTheme) { hardwarePaintAll(chart, key); chart.$hardwareTheme = hardwareTheme(); chart.options.scales.x.ticks.color = chart.options.scales.y.ticks.color = C.soft; }
                chart.update('none');
            });
        };
        const hardwarePaintAll = (chart, key) => { if (key === 'all') PARTS.forEach((k, i) => hardwarePaint(chart.data.datasets.slice(i * 4, i * 4 + 4), k)); else hardwarePaint(chart.data.datasets, key); };
        // the page makes its charts at the first visit
        const make1 = ensureHardwareCharts;
        window.ensureHardwareCharts = function () { const done = make1.apply(this, arguments); dress(); return done; };
        dress();
        // a chart can miss the new height of its box when it is still drawing, so it is measured once more
        let look = null;
        const boxes = new ResizeObserver(() => {
            clearTimeout(look);
            look = setTimeout(() => document.querySelectorAll('#hardware-page .hw-chart-big canvas').forEach((canvas) => {
                const chart = Chart.getChart(canvas), box = canvas.parentElement;
                if (chart && box.clientHeight && (Math.abs(chart.height - box.clientHeight) > 1 || Math.abs(chart.width - box.clientWidth) > 1)) chart.resize();
            }), 300);
        });
        document.querySelectorAll('#hardware-page .hw-chart-big').forEach((box) => boxes.observe(box));
        new MutationObserver(() => { C = hardwarePaints(); dress(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

        // the parts stand under the lime line, because they carry the rest. Each gets a bar under its value
        q('.hw-side').classList.add('gl-low');
        PARTS.forEach((key) => {
            const value = q('#hardware-' + key + '-value'), card = value && value.closest('.hw-key');
            if (!card) return;
            const read = () => { calls.part++; const v = parseFloat(value.textContent); setVar(card, '--v', Number.isFinite(v) ? Math.max(0, Math.min(100, v)) + '%' : '0%'); setAttr(card, 'data-none', Number.isFinite(v) ? null : ''); };
            new MutationObserver(read).observe(value, { childList: true, characterData: true, subtree: true });
            read();
        });
    }

    // ============ start ============

    build();
    if (S.el) followAnswer();
    followBoard();
    hardwareLook();
    hardwareWords();
    window.groundDash = { calls, got, paint };
    if (S.el) paint();
    // on a page that is signed in already the first answers came before this file, so the page loads its own once more
    if (S.el && q('#admin-dashboard').style.display === 'block') {
        if (typeof refreshMaintenanceDot === 'function') refreshMaintenanceDot(true);
        if (q('#dashboard-page').classList.contains('active') && typeof loadDashboardData === 'function') loadDashboardData();
    }
})();
