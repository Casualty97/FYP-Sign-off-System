// Owner: Role 3, Jun Kai.
// "Ground line": puts the parts of the Maintenance page into one drawing and gives the Dashboard and the Hardware page the same
// look. The product keeps painting its own elements; this file only moves them, draws the lines between them and copies the
// states. The numbers come from answers the page gets anyway: it asks the server nothing.
(() => {
    if (window.groundLook) return;

    // ============ Part 1: shared by every page ============

    const q = (sel, from) => (from || document).querySelector(sel);
    const all = (sel, from) => Array.from((from || document).querySelectorAll(sel));
    const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
    const setText = (el, text) => { if (el && el.textContent !== text) el.textContent = text; };
    const setAttr = (el, name, value) => {
        if (!el) return;
        if (value === null || value === undefined) { if (el.hasAttribute(name)) el.removeAttribute(name); } else if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value);
    };
    const setVar = (el, name, value) => { if (el.style.getPropertyValue(name) !== String(value)) el.style.setProperty(name, value); };
    const put = (el, x, y, w) => { setVar(el, '--x', x + 'px'); setVar(el, '--y', y + 'px'); if (w) setVar(el, '--w', w + 'px'); };
    const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

    // the one word of each state
    const WORD = { ok: 'Working', warn: 'Needs a look', fault: 'Fault', back: 'Working again', checking: 'Checking', idle: 'Not checked', closed: 'Closed', off: 'Switched off', unwatched: 'Not monitored', expected: 'Expected' };
    const TONE = { ok: 'ok', warn: 'warn', fail: 'fault', closed: 'closed', idle: 'idle' };
    const PATH = ['start', 'questions', 'save', 'db', 'mail'];
    const WALLS = ['tree', 'pledge'];
    const BLOCKS = ['admin', 'database', 'kiosk'];
    const REST = ['ai', 'archive'];

    // a triangle says "Needs a look", the word "Fault" belongs to the stop sign. What was measured stays as it is
    const fair = (state, said) => (state === 'warn' && /^fault/i.test(said) ? WORD.warn : said);

    // the strongest sign of a list. Only a fault and "Needs a look" outdo another state, "Not checked" is no alarm
    const RANK = { warn: 1, fault: 2 };
    const strongest = (first, ...rest) => rest.reduce((a, b) => ((RANK[b] || 0) > (RANK[a] || 0) ? b : a), first);

    // The header says the same as the page under it: the state of its answer, or a stronger sign that stands on the page. On the
    // other pages it says what the product says
    const isBack = (text) => /the kiosk server is back up/.test(text);
    const signs = {}; // of the page that is open: [the state of its answer, or nothing, and the strongest sign on it]
    function headerState() {
        const el = q('#mt-status'), tip = q('#mt-status-tip'), badge = q('#incidents-nav-badge');
        if (!el || !tip) return;
        const back = el.dataset.s === 'warn' && isBack(tip.textContent), own = back ? 'back' : { ok: 'ok', warn: 'warn', fault: 'fault', meant: 'closed' }[el.dataset.s] || 'idle';
        const [answer, top] = signs.maintenance || signs.dashboard || signs.hardware || [], state = strongest(answer || own, top);
        setAttr(el, 'data-gl', state);
        // the checks passed and only no tablet reports: that is what is not known then
        setAttr(q('#mt-status-word'), 'data-say', state === 'idle' && /no tablet/i.test(tip.textContent) ? 'No tablet' : WORD[state]);
        // the count in the menu stays, but it is no alarm while its only fault is not found any more
        setAttr(q('#admin-dashboard'), 'data-calm', state === 'back' && badge && badge.textContent === '1' ? '' : null);
    }
    function sign(page, answer, marks) {
        const now = marks ? [answer, strongest('ok', ...marks)] : null;
        if (String(signs[page] || '') === String(now || '')) return;
        signs[page] = now;
        headerState();
    }
    function followHeader() {
        const el = q('#mt-status'), tip = q('#mt-status-tip'), badge = q('#incidents-nav-badge');
        headerState();
        if (!el || !tip) return;
        const watch = new MutationObserver(headerState);
        watch.observe(el, { attributes: true, attributeFilter: ['data-s'] });
        watch.observe(tip, { childList: true });
        if (badge) watch.observe(badge, { childList: true, characterData: true, subtree: true });
    }

    // The answer is read out when it changes, so the product's own lines stay as they are, unseen. What the eye gets is a copy
    // beside them that is not read out
    function copyOf(el, cls) {
        const p = make('<p class="' + cls + '" aria-hidden="true"></p>');
        el.classList.add('gl-quiet');
        el.after(p);
        return p;
    }
    // It has up to two halves, and each gets its own mark: what works must not stand behind a stop sign
    function halves(el, text) {
        if (el.said !== text) {
            el.said = text;
            const cut = text.search(/, (but|and) /), two = cut > 0 && /^(Visitors can sign off|The sign off checks)/.test(text);
            const half = (t) => { const s = document.createElement('span'); s.className = 'gl-half'; s.textContent = t; return s; };
            el.replaceChildren(...(two ? [half(text.slice(0, cut + 1)), ' ', half(text.slice(cut + 2))] : [half(text)]));
        }
        const list = el.querySelectorAll('.gl-half');
        if (list.length > 1) setAttr(list[0], 'data-gl', 'ok');
        return list;
    }

    // ---- the answers of the server ----

    // The numbers come only from answers the pages get anyway: a copy of each is kept here
    const OLD = 3 * 60000; // the same age at which the product stops to trust an answer
    const got = {};        // name: { value, at, failed }
    const heard = { at: 0, lost: 0, tell: new Set() }; // the last answer, and when the last question went out that got none
    const WANT = {
        '/api/admin/maintenance/status': ['status', (d) => d.status],
        '/api/admin/maintenance/overview': ['status', (d) => d.overview],
        '/api/admin/dashboard': ['stats', (d) => d.stats],
        '/api/admin/leaf-pledge-trends': ['days', (d) => d.data],
        '/api/admin/aiops/incidents?status=open': ['incidents', (d) => d.incidents],
        '/api/admin/hardware/live': ['live', (d) => d.live],
        '/api/admin/hardware/settings': ['lines', (d) => d.alerts],
        '/api/admin/hardware/overview': ['lines', (d) => d.overview && d.overview.alerts]
    };
    function keep(name, value) {
        if (value) got[name] = { value, at: Date.now(), failed: false };
        else if (got[name]) got[name].failed = true;
        else got[name] = { value: null, at: Date.now(), failed: true };
        heard.tell.forEach((fn) => fn(name));
    }
    function listen() {
        const ask = window.fetch;
        window.fetch = function (input, init) {
            const sent = ask.apply(this, arguments);
            try {
                const url = new URL(typeof input === 'string' ? input : input.url || String(input), location.href), open = url.searchParams.get('status') === 'open' ? '?status=open' : '', want = WANT[url.pathname + open], from = Date.now();
                if (want && url.origin === location.origin && String((init && init.method) || input.method || 'GET').toUpperCase() === 'GET') {
                    sent.then((r) => r.clone().json().then((d) => { heard.at = Date.now(); keep(want[0], r.ok && d.success ? want[1](d) : null); }))
                        // no answer, or the page gave up waiting for it: what came before says nothing about now
                        .catch(() => { heard.lost = Math.max(heard.lost, from); keep(want[0], null); });
                }
            } catch { /* an address that cannot be read is none of ours */ }
            return sent;
        };
    }
    const fresh = (name) => { const g = got[name], now = Date.now(); return g && !g.failed && now - g.at < OLD && (heard.at > heard.lost || g.at > heard.lost) ? g.value : null; };
    // From where a reading needs a look or is a fault: the lines the staff set. 85 and 95 only while the page has not read them
    function limits(key) {
        const all = (got.lines && got.lines.value) || (typeof hardwareAlerts !== 'undefined' ? hardwareAlerts : null), own = all && all[key];
        return own && Number.isFinite(own.warn) && Number.isFinite(own.critical) ? own : { warn: 85, critical: 95 };
    }
    // the newest check of the kiosk server, and not an old one, found it answering
    const answers = (o) => !!o && !!o.kioskServer && !o.kioskServer.stale && o.kioskServer.answers === true;
    const grade = (key, v) => { const line = limits(key); return v === null ? null : v >= line.critical ? 'fault' : v >= line.warn ? 'warn' : null; };

    // What the newest check says about the fault of an open incident, by the rule of the Maintenance page (miLook) and with the
    // status this page has: '' it is there, 'gone', or 'old' when nobody looked for it lately
    function lookOf(inc, o) {
        if (!['gone', 'old'].includes(inc.look)) return '';
        const ks = miIsKiosk(inc) && o && o.kioskServer ? o.kioskServer.answers : null, steps = (inc.detector === 'path' && o && o.lastRun && o.lastRun.steps) || [];
        if (ks === false || steps.some((x) => x.key === inc.subject && ['down', 'warn'].includes(x.state))) return '';
        return inc.look === 'old' && ks === true ? 'gone' : inc.look;
    }

    // The places across, the same for the Maintenance page and the Dashboard at every width. In a narrow window the walls need
    // a larger share, so that their words stay on one line
    const WIDEST = 1624;
    // a window wider than that shares the rest between both sides. The style gets the same number
    const side = (width) => Math.max(32, Math.round((width - WIDEST) / 2));
    function followWidth() {
        const box = q('#maintenance-page') && q('#maintenance-page').parentElement;
        if (!box) return;
        const set = () => { const s = side(box.clientWidth); if (s > 32) setVar(box, '--side', s + 'px'); else if (box.style.getPropertyValue('--side')) box.style.removeProperty('--side'); };
        new ResizeObserver(set).observe(box);
        set();
    }
    function places(width) {
        const left = side(width), w = Math.min(width - 64, WIDEST), right = left + w, t = Math.max(0, Math.min(1, (w - 850) / 290)), at = (a, b) => Math.round(left + w * (a + (b - a) * t));
        const x = { tablets: left + 10, start: at(0.14, 0.152), db: at(0.535, 0.585), mail: at(0.656, 0.713), tree: at(0.747, 0.808), pledge: right - 69 };
        // very narrow: the names stand without their small picture and the walls move closer
        const tight = w < 850;
        if (tight) Object.assign(x, { mail: at(0.64, 0.64), tree: at(0.725, 0.725), pledge: right - 63 });
        const step = (x.db - x.start) / 3;
        x.questions = Math.round(x.start + step);
        x.save = Math.round(x.start + 2 * step);
        const box = {
            admin: { x: left, w: x.questions - 8 - left },
            database: { x: x.questions + 8, w: x.db + 68 - x.questions - 8 },
            kiosk: { x: x.tree - 58, w: right - x.tree + 58 }
        };
        // the four readings use the width up to the kiosk server
        const first = left + Math.max(168, Math.round(w * 0.165)), col = (box.kiosk.x - 8 - first) / 4, narrow = col < 150;
        // where the one root of the database for both walls comes up: between the words of the email and the first ring
        const joint = Math.round((x.mail + x.tree + 8) / 2);
        return { x, box, joint, left, right, width, narrow, tight, reads: [0, 1, 2, 3].map((i) => Math.round(first + i * col)), read: Math.round(col - (narrow ? 28 : 36)) };
    }

    // what a part or a step needs, from the product's own list
    const needs = (id) => (PATH.includes(id) ? maintenanceDependencies.stepOf(id).needs : maintenanceDependencies.EDGES.filter((e) => e.user === id && e.kind === 'required').map((e) => e.provider));
    // A broken root has one even row of dashes, a broken line of the visitors one gap: near its end, or behind the fork as soon as
    // the twigs are clearly apart. A gap only reads as a break with an end on both sides
    const dashes = (kind, len) => {
        const n = Math.max(2, Math.round(len / 17)), one = len / n;
        return kind === 'dash' ? Array.from({ length: n }, () => [one * 0.6, one * 0.4]) : [kind === 'start' ? [Math.min(52, Math.max(8, (len - 24) / 2)), 24] : [Math.max(8, len - 58), 24], [len, 0]];
    };
    // the fork behind Saving: both twigs leave in the direction of the line and arrive level
    const fork = (x0, y0, x1, y1, share, k) => {
        const end = x0 + (x1 - x0) * share, d = end - x0;
        return 'M' + x0 + ' ' + y0 + ' C' + (x0 + d * k) + ' ' + y0 + ' ' + (end - d * k) + ' ' + y1 + ' ' + end + ' ' + y1 + ' H' + x1;
    };

    // ============ Part 2: the Maintenance page ============

    // ---- where everything stands ----

    // Heights in px from the top of the drawing: the middle of the walls, of the line and of the email, the ground, the blocks
    // and their height, the layer of the PC and the end of the drawing. An open fault changes only what lies under the ground,
    // so the line stays where the eye left it. A low window gets the tighter set, a phone its own way (planDown)
    const FORMS = {
        tall: { wall: 78, line: 118, mail: 178, ground: 222, calm: { block: 288, size: 60, pc: 348, high: 466 }, fault: { block: 268, size: 56, pc: 324, high: 394 } },
        low: { wall: 74, line: 106, mail: 160, ground: 194, calm: { block: 242, size: 52, pc: 294, high: 382 }, fault: { block: 224, size: 48, pc: 272, high: 328 } }
    };
    const AIR = 4, PAIR = 5;
    const isPhone = () => innerWidth <= 760;
    const isTall = () => innerHeight >= 860;

    function plan(width, fault) {
        const form = FORMS[isTall() ? 'tall' : 'low'], f = { ...form, ...(fault ? form.fault : form.calm) };
        // a higher window gives its room to the roots
        const more = isTall() ? Math.max(0, Math.min(innerHeight - 900, fault ? 40 : 130)) : 0;
        ['block', 'pc', 'high'].forEach((k) => { f[k] += more; });
        const at = places(width), { x, box, reads } = at;
        const y = { tablets: f.line, start: f.line, questions: f.line, save: f.line, db: f.line, mail: f.mail, tree: f.wall, pledge: f.wall };
        // the gaps between the readings are the lanes for a fault's line
        const lane = { admin: reads[0] - 18, database: reads[2] - 18, kiosk: box.kiosk.x + 34, pc: reads[0] - 18 };
        return { ...at, f, y, lane, bend: Math.min(78, Math.floor((at.joint - x.db - 38) / 2)), rest: box.kiosk.x + 62 };
    }

    // On a phone the line runs from top to bottom, one row for each station, its words beside it. Under the ground stand the
    // servers: all three in one row, or with a fault only the broken one, with its help right under it
    const ROW = 44;
    function planDown(width, fault) {
        const left = 16, right = width - 16, x = {}, y = {}, folded = !!fault && S.fold && canFold();
        let at = 0;
        const row = (id, high) => { x[id] = left + 18; y[id] = at + high / 2; at += high; };
        if (folded) { ['tablets', ...PATH.slice(0, 4)].forEach((id) => { x[id] = left + 18; y[id] = ROW / 2; }); at = ROW; } else ['tablets', ...PATH.slice(0, 4)].forEach((id) => row(id, ROW));
        // the email and the walls hang at the side of the line. The walls stand right over the ground, because their server is next
        row('mail', ROW);
        x.mail = x.tree = left + 48;
        // side by side where the words of both have room, and in a narrower window one under the other
        const thin = width < 388, half = Math.min(right - 144, Math.max(x.tree + 166, x.tree + Math.round((right - left - 38) / 2))) - x.tree;
        x.pledge = thin ? x.tree : x.tree + half;
        y.tree = at + 42;
        y.pledge = y.tree + (thin ? 52 : 0);
        const ground = y.pledge + 38, hurt = BLOCKS.filter((id) => ['fault', 'warn'].includes(S.state[id])), own = fault && miPartOf(fault), shown = fault && hurt.length ? [...hurt.filter((id) => id !== own), ...hurt.filter((id) => id === own)] : BLOCKS;
        const block = ground + (shown === BLOCKS ? 40 : 16), size = shown === BLOCKS ? 48 : 52, box = {}, one = (right - left - 12) / 3;
        BLOCKS.forEach((id, i) => { box[id] = { x: left + Math.round(i * (one + 6)), w: Math.round(one) }; });
        if (shown !== BLOCKS) shown.forEach((id, i) => { box[id] = { x: left, w: right - left, y: block + i * (size + 6) }; });
        const end = block + (shown === BLOCKS ? size : shown.length * (size + 6) - 6);
        return { f: { ground, block, size, pc: end, high: end + (shown === BLOCKS ? 12 : 0) }, x, y, box, shown, folded, thin, half: thin ? right - x.tree + 14 : half, left, right, width, down: true };
    }
    const canFold = () => ['tablets', ...PATH.slice(0, 4)].every((id) => S.state[id] === 'ok');

    // The live twin takes the place of the drawing. The line of the visitors stays over it as a small row
    const HEAD = 60, TAB = 22; // TAB: the room over the help for the name of the broken part
    function planRow(width, fault) {
        const left = side(width), w = Math.min(width - 64, WIDEST), right = left + w, x = { tablets: left + 10 }, y = { tablets: 42 }, first = left + Math.round(w * 0.135), step = (right - 60 - first) / 6;
        [...PATH, ...WALLS].forEach((id, i) => { x[id] = Math.round(first + i * step); y[id] = 42; });
        // the model fills its stage, so the stage gets the height: up to a strip under it, or with a fault up to the help, which is
        // measured with its details closed. In a low window the scene keeps its size and only the next step stands in the window
        const E = S.el, top = 56 + E.scene.getBoundingClientRect().top - E.page.getBoundingClientRect().top, sheet = q('#mt-fault');
        if (fault && S.where === 'after' && !q('details[open]', sheet)) S.sheet = sheet.offsetHeight;
        const rest = S.where === 'after' && fault ? S.sheet + 14 + (fault.test ? 0 : TAB) : 40, high = Math.round(Math.max(isTall() ? 424 : Math.min(400, innerHeight - top - 104), Math.min(innerHeight - top - rest, w * 0.75)));
        return { f: { ground: HEAD, block: high, size: 0, pc: high, high }, x, y, left, right, width, row: true, tight: w < 850, narrow: w < 1000 };
    }
    // a phone has no room for the row, the answer stands over the twin anyway
    const planTwin = (width) => ({ f: { ground: 0, block: 520, size: 0, pc: 520, high: 520 }, x: {}, y: {}, left: 16, right: width - 16, width, down: true, row: true, shown: BLOCKS });
    const isTwin = () => mt.el.view.twin.getAttribute('aria-pressed') === 'true';

    // ---- the lines ----

    // A root is broken when its block is down and what it carries feels it: a fault, or the database that the page itself found
    // not reachable. Quiet: no check watches what it carries, or nobody knows how it is
    const dbDown = () => !!mt.band && !!mt.band.down && mt.localMode === 'down';
    function rootState(id, by) {
        const st = S.line, cut = (st[by] === 'fault' || (by === 'database' && dbDown())) && !['ok', 'back'].includes(st[id]);
        return cut ? 'broken' : ['unwatched', 'expected', 'idle'].includes(st[id]) || st[by] === 'idle' ? 'quiet' : 'whole';
    }
    const rootClass = (s, by) => 'gl-root' + (s === 'quiet' ? ' is-quiet' : s === 'broken' && S.line[by] === 'warn' ? ' is-warn' : '');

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
    // a root that runs along under the ground and turns up, in wide bends like the bands of the crest
    const run = (P, from, to, top) => {
        const a = P.f.block, m = P.runY, b = P.f.ground - 30, w = P.bend, k = 0.6;
        return 'M' + from + ' ' + a + ' C' + from + ' ' + (a - (a - m) * k) + ' ' + (from + w * (1 - k)) + ' ' + m + ' ' + (from + w) + ' ' + m + ' H' + (to - w) + ' C' + (to - w * (1 - k)) + ' ' + m + ' ' + to + ' ' + (m - (m - b) * (1 - k)) + ' ' + to + ' ' + b + ' V' + top;
    };
    const twig = (P, from, to, share, k) => fork(P.x[from] + edge(from), P.y[from], P.x[to] - edge(to), P.y[to], share, k);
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

    // Both ends of a gap in a line of the visitors get a short bar across, like the ends of a cut cable
    function cutEnds(p, kind) {
        const len = p.getTotalLength(), [a, g] = dashes(kind, len)[0];
        return [[a, 1], [a + g, -1]].map(([at, way]) => {
            const one = p.getPointAtLength(at), two = p.getPointAtLength(at - way), x = one.x - two.x, y = one.y - two.y, n = Math.hypot(x, y) || 1, dx = -y / n * 6, dy = x / n * 6, r = (v) => Math.round(v * 10) / 10;
            return 'M' + r(one.x - dx) + ' ' + r(one.y - dy) + ' L' + r(one.x + dx) + ' ' + r(one.y + dy);
        }).join(' ');
    }

    // Whole and broken use the same list of dashes, so the gaps can open together and close one after the other, from the block up
    function dash(p, kind, cut, moves) {
        const len = p.getTotalLength();
        if (!kind || !len) { p.style.strokeDasharray = ''; return; }
        const list = dashes(kind, len);
        const at = (closed) => list.map(([d, g], i) => (i < closed ? (d + g) + ' 0' : d + ' ' + g)).join(' ');
        const open = at(0), whole = at(list.length);
        p.getAnimations().forEach((a) => a.cancel());
        p.style.strokeDasharray = cut ? open : '';
        if (!moves || calm()) return;
        if (cut) p.animate([{ strokeDasharray: whole }, { strokeDasharray: open }], { duration: 240, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
        else p.animate(list.map((_, i) => ({ strokeDasharray: at(i) })).concat({ strokeDasharray: whole }), { duration: 600, easing: 'linear' });
    }

    // ---- the drawing ----

    const S = { built: false, el: {}, state: {}, line: {}, trunk: {}, closed: new Set(), from: null, hurt: false, phone: null, row: false, fold: true, where: '' };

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
            '<button type="button" class="gl-entry" data-part="tablets">' + uiIcon('tablet', 17) + '<strong>' + name('tablets') + '</strong><span class="gl-say"></span>' + mark + '</button>' +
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
        E.knot = make('<span class="gl-knot" aria-hidden="true" hidden><i class="gl-mark"></i><b></b></span>');
        scene.append(E.knot);
        E.big = copyOf(q('#mt-verdict'), 'gl-big');
        E.little = copyOf(q('#mt-verdict-sub'), 'gl-little');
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
            if (!b) return;
            mt.el.view[b.dataset.view].click();
            // on a phone the button stands far under the picture it changes
            if (isPhone()) setTimeout(() => { E.scene.scrollIntoView({ block: 'center' }); q('button[aria-pressed="false"]', view).focus({ preventScroll: true }); }, 60);
        });
        S.built = true;
    }

    // The state of a part or a step: what the product says, and what is known beside it. A fault and "Needs a look" keep their
    // sign while a check runs. A tick turns into "Working again" or "Not checked" when an incident or the page itself says so
    const signOf = (s, el, more) => (s === 'fault' || s === 'warn' ? s : el.classList.contains('is-busy') ? 'checking' : s === 'ok' && more ? more : s);
    // what a box of the map says, in one of the ten states
    function partState(id, over) {
        const n = mt.el.node[id];
        if (n.classList.contains('is-gone')) return null;
        if (n.dataset.k === 'expected') return 'expected';
        return n.dataset.k === 'unknown' && !n.classList.contains('is-busy') ? 'unwatched' : signOf(TONE[n.dataset.s] || 'idle', n, over.get(id));
    }

    // What an open incident says about a part or a step whose own check passed. The newest check found it working: "Working
    // again". Nobody has looked for the fault lately: not known. The weaker one counts when there are two
    function overNow() {
        const parts = new Map(), steps = new Map(), add = (map, id, state) => { if (id && map.get(id) !== 'idle') map.set(id, state); };
        const none = { parts, steps };
        if (typeof miOpen !== 'function') return none;
        miOpen().filter((i) => !i.test && miOver(i)).forEach((i) => {
            const id = miPartOf(i), seen = miOver(i) !== 'old' && (id !== 'kiosk' || (!!mt.band && mt.band.v.kiosk === 'back') || answers(mt.overview));
            add(parts, id, seen ? 'back' : 'idle');
            add(steps, miStepOf(i), seen ? 'back' : 'idle');
        });
        // the five steps are not known all at once when the server does not answer or its last check is too old. The map keeps its
        // ticks from before that, so they go too
        const first = mt.el.stepLine.start.textContent, lost = PATH.every((key) => mt.el.step[key].dataset.s === 'idle') && /^Not (known|checked (yet|lately))$/.test(first);
        if (lost) [...BLOCKS, ...(mt.failed ? ['tablets'] : [])].forEach((id) => { add(parts, id, 'idle'); none.words = first; });
        if (mt.overview && mt.overview.kioskServer && mt.overview.kioskServer.stale) add(parts, 'kiosk', 'idle');
        return none;
    }

    function paintPart(id, state, words) {
        const el = S.el.part[id], n = mt.el.node[id], own = mt.el.line[id];
        el.hidden = state === null;
        if (state === null) return;
        S.state[id] = state;
        setAttr(el, 'data-gl', state);
        const said = !own ? '' : state === 'idle' && n.dataset.s !== 'idle' ? words || 'Not checked lately' : fair(state, own.textContent), busy = n.classList.contains('is-busy');
        // a part that works needs no word beside its tick, the others say what is wrong or not known
        const say = busy ? WORD.checking : state === 'ok' && BLOCKS.includes(id) ? '' : ['back', 'checking', 'unwatched', 'off'].includes(state) || !said ? WORD[state] : said;
        setText(q('.gl-say', el), id === 'pc' ? '' : say);
        setAttr(el, 'title', n.title || null);
        const read = id === 'pc' ? MT_READ.map(([k, word]) => word + ' ' + mt.el.hw[k].b.textContent).join(', ') : said + (busy && state !== 'checking' ? '. Checking' : '');
        setAttr(el, 'aria-label', q('strong', el).textContent + ': ' + WORD[state] + (read && read !== WORD[state] ? '. ' + read : '') + '. Show details');
        const inc = mi.faultId ? miIncident(mi.faultId) : null;
        setAttr(el, 'aria-expanded', String(!q('#mt-fault').hidden && (mi.part === id || (!!inc && miPartOf(inc) === id))));
    }

    function paintReadings(state) {
        let worst = state, some = false;
        MT_READ.forEach(([k]) => {
            const text = mt.el.hw[k].b.textContent, v = parseFloat(text), el = S.el.hw[k], known = Number.isFinite(v);
            setText(q('b span', el), text);
            setVar(el, '--v', known ? v + '%' : '0%');
            setAttr(el, 'data-none', known ? null : '');
            const s = grade(k === 'mem' ? 'memory' : k, known ? v : null), m = q('.gl-mark', el);
            some = some || known;
            if (s && !m) q('b', el).append(make('<i class="gl-mark" aria-hidden="true"></i>'));
            if (!s && m) m.remove();
            setAttr(el, 'data-gl', s);
            worst = strongest(worst, s);
        });
        // a PC that nobody can read has no tick
        return !some && (worst === 'ok' || worst === 'back') ? 'idle' : worst;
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

    function paintAnswer(state) {
        const list = halves(S.el.big, q('#mt-verdict').textContent);
        setAttr(list[list.length - 1], 'data-gl', state === 'ok' ? null : state);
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

    // The small line, without the sentences that stand somewhere else on the screen already. Every other one stays, also while
    // the help is open: that an alarm is off or a check is old is said nowhere else
    function paintSub(fault) {
        const sub = q('#mt-verdict-sub'), links = !!sub.firstElementChild, shows = (el) => !!el && el.getClientRects().length > 0;
        const plain = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(), help = fault ? plain(['#mt-f-title', '#mt-f-sub', '.mt-eff', '.mt-go'].map((sel) => (q(sel, q('#mt-fault')) || {}).textContent || '').join(' ')) : '';
        const more = shows(S.el.more) ? S.el.more.textContent.match(/\d+/)[0] : '';
        const twice = (t) => (/^\d+ tablets? (is|are) online\.$/.test(t) ? /online/.test(q('.gl-say', S.el.part.tablets).textContent)
            : t === 'Email is not set up.' ? mt.el.stepLine.mail.textContent === 'Not set up'
            : !fault ? false
            : /^\d+ more incidents? (is|are) open\.$/.test(t) ? parseInt(t, 10) === Number(more)
            : /^The fix ".*" waits for a System Admin/.test(t) ? /approval/.test(help)
            : t === 'This one needs a person.' ? /a person has to/.test(help)
            : help.includes(plain(t)));
        // a sentence ends at a stop with a capital letter or a number behind it
        setText(S.el.little, links ? '' : sub.textContent.split(/(?<=[.!?]) (?=[A-Z0-9])/).filter((t) => !twice(t.trim())).join(' '));
        // a line with something to press stays the product's own
        sub.classList.toggle('gl-quiet', !links);
    }

    // whether a check saw the part work again before the incident closed. Closed by a person, by a switch or at a time nobody
    // knows is only closed
    const sawEnd = (inc) => miEnding(inc)[0] === 'itself' && (miIsRestart(inc) ? miRestartHeld(inc) : miFixEnded(inc) || (!miEndUnknown(inc) && ['quiet', 'database-back'].includes((inc.closing || {}).reason)));

    // Each row gets the mark of what it says. A full tick stands only for "all is well"
    function rowState(row) {
        const inc = row.dataset.inc ? miIncident(row.dataset.inc) : null;
        if (inc && inc.test) return null;
        if (inc && miDone(inc)) return sawEnd(inc) ? 'back' : 'closed';
        if (inc) return ['gone', 'fixed'].includes(miOver(inc)) ? 'back' : miOver(inc) ? 'idle' : inc.severity === 'critical' ? 'fault' : 'warn';
        if (/^\d+ of \d+ checks passed/.test(q('b', row).textContent)) return 'idle';
        return { ok: 'ok', look: 'warn', bad: 'fault' }[row.dataset.kind] || null;
    }
    function paintFeed() {
        all('#mt-feed-list .mt-row').forEach((row) => {
            const inc = row.dataset.inc ? miIncident(row.dataset.inc) : null;
            setAttr(row, 'data-gl', rowState(row));
            // what is over is quiet, so its title does not read like a new fault
            setAttr(row, 'data-over', inc && miDone(inc) ? '' : null);
        });
    }

    // every fact once in the help
    function paintHelp(fault) {
        const box = q('#mt-fault'), title = q('#mt-f-title'), sub = q('#mt-f-sub'), flag = q('.mt-flag', box);
        setAttr(box, 'data-live', fault ? '' : null);
        setAttr(box, 'data-fix', q('.mt-go', box) ? '' : null);
        // what a broken server does to the walls has the mark the walls have, so the one stop sign is the server
        const inc = mi.faultId ? miIncident(mi.faultId) : null;
        setAttr(box, 'data-of', inc ? miPartOf(inc) : null);
        // a test says itself that nothing is wrong, so it gets no stop sign
        setAttr(box, 'data-test', inc && inc.test ? '' : null);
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
        // a low window shows the first sentence of a long step, the rest stands in the details of this help
        const why = q('.mt-go > .mt-go-why', box), low = q('.mt-all .mt-walk-all', box);
        if (why && low && !q('.gl-tail', box)) {
            wrap(why, /(?<=\.) [A-Z][^]*$/, 'gl-tail');
            const tail = q('.gl-tail', why);
            if (tail) low.prepend(make('<p class="mt-soft gl-tail-low"></p>'));
            if (tail) setText(q('.gl-tail-low', low), tail.textContent.trim());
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
            const el = mt.el.step[key];
            S.state[key] = signOf(TONE[el.dataset.s] || 'idle', el, over.steps.get(key));
            setAttr(el, 'data-gl', S.state[key]);
            // the product writes its line only when its own words change, so a line that says more stands over it
            const line = mt.el.stepLine[key], says = S.state[key] === 'idle' && el.dataset.s !== 'idle' ? 'Not checked lately' : el.classList.contains('is-busy') && RANK[S.state[key]] ? WORD.checking : null;
            setText(line, fair(S.state[key], line.textContent));
            setAttr(line, 'data-say', says);
            setAttr(el, 'aria-description', says);
        });
        ['tablets', ...WALLS, ...BLOCKS, ...REST].forEach((id) => paintPart(id, partState(id, over.parts), over.words));
        paintPart('pc', paintReadings(partState('pc', over.parts)));
        // a line between two parts keeps what was known before a check began
        // The line into Saving is not green while the database cannot be reached
        S.line = Object.fromEntries(Object.entries(S.state).map(([id, s]) => [id, s === 'checking' ? TONE[(mt.el.step[id] || mt.el.node[id]).dataset.s] || 'idle' : s]));
        S.trunk = { ...S.line, ...(dbDown() && S.line.db === 'warn' ? { db: 'idle' } : {}) };
        const band = q('#mt-band'), tone = { ok: 'ok', warn: 'warn', fault: 'fault', fixing: mt.band && mt.band.v.back ? 'back' : 'fault', meant: 'closed', checking: 'checking', off: 'idle' };
        const state = tone[band.dataset.s] || 'idle', fault = faultOpen();
        setAttr(band, 'data-gl', state);
        // while a check runs the header keeps the state from before it
        sign('maintenance', state === 'checking' ? null : state, E.scene.clientWidth ? Object.keys(S.state).filter((id) => !E.part[id] || !E.part[id].hidden).map((id) => S.state[id]) : null);
        // the sentence names a fault: it gets the mark this fault has everywhere else
        const v = mt.band && mt.band.v, named = v && v.incidentId ? miIncident(v.incidentId) : null;
        paintAnswer(state === 'warn' && isLive(named) && named.severity === 'critical' ? 'fault' : state);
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
        // in this view the help is one low row, and the line reaches it from above
        setAttr(E.slot, 'data-twin', twin && !phone && S.where === 'after' ? (width < 1160 || q('#mt-fault .mt-todo .mt-proc') ? 'row' : 'tall') : null);
        const P = twin ? (phone ? planTwin(width) : planRow(width, fault)) : phone ? planDown(width, fault) : plan(width, fault), f = P.f;
        E.path.classList.toggle('gl-hidden', !twin);
        setAttr(E.scene, 'data-view', twin ? 'twin' : null);
        setVar(E.scene, '--head', f.ground + 'px');
        P.runY = Math.round(f.ground + (f.block - f.ground) * 0.52);
        setAttr(E.scene, 'data-form', fault ? 'fault' : 'calm');
        setAttr(E.scene, 'data-tall', isTall() ? '' : null);
        setAttr(E.scene, 'data-narrow', P.narrow ? '' : null);
        setAttr(E.scene, 'data-tight', P.tight ? '' : null);
        [['--h', f.high], ['--ground', f.ground], ['--rock', f.pc], ['--size', f.size]].forEach(([k, v]) => setVar(E.scene, k, v + 'px'));
        E.clips[0].setAttribute('height', f.ground + 10);
        E.clips[1].setAttribute('y', f.ground);
        E.fold.hidden = twin || !phone || !fault || !canFold();
        if (twin) { if (!phone) ['tablets', ...PATH, ...WALLS].forEach((id) => put(E.part[id] || mt.el.step[id], id === 'tablets' ? P.left : P.x[id], 4)); } else if (phone) putRows(P, put); else {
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
        [E.part.tablets, ...PATH.map((id) => mt.el.step[id])].forEach((el, i) => { const id = i ? PATH[i - 1] : 'tablets', side = P.x[id] - P.left - 18; put(el, P.left + side, P.y[id] - ROW / 2, w - side); });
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
        setText(q('strong', E.fold), open ? 'Show fewer' : '5 steps to sign off');
    }

    // the drawing of the phone: the line runs down the left side to its servers, the email and the walls hang at its side
    function artDown(P) {
        const { over, under, up } = S.el, st = S.line, X = P.x.start, Y = P.y, all = ['tablets', ...PATH.slice(0, 4)], T = P.x.tree, W = P.x.pledge;
        const seg = (a, b) => 'M' + X + ' ' + a + ' V' + b;
        if (!P.folded) all.slice(1).forEach((id, i) => line(up, 'to-' + id, 'gl-stem', seg(Y[all[i]] + edge(all[i]), Y[id] - edge(id)), S.trunk[id], '', [9, 8, 7, 6][i]));
        // both walls hang on one twig that runs over their names. Where the line does not go on to a server, the twig is its end
        const foot = Y.db + edge('db'), hang = Y.tree - 34, trunk = P.shown.some((id) => id !== 'kiosk'), g = P.f.ground, b = P.f.block;
        const drop = (x) => ' H' + (x - 12) + ' C' + (x - 4) + ' ' + hang + ' ' + x + ' ' + (hang + 4) + ' ' + x + ' ' + (hang + 12) + ' V' + (Y.tree - edge('tree'));
        const near = P.x.mail - edge('mail') - X;
        line(up, 'mail', 'gl-stem', 'M' + X + ' ' + (Y.mail - 24) + ' C' + X + ' ' + (Y.mail - 8) + ' ' + (X + near * 0.3) + ' ' + Y.mail + ' ' + (X + near) + ' ' + Y.mail, st.mail, '', 4);
        line(up, 'pledge', 'gl-twig', P.thin ? 'M' + T + ' ' + (Y.tree + edge('tree')) + ' V' + (Y.pledge - edge('pledge')) : 'M' + (T - 12) + ' ' + hang + drop(W), st.pledge);
        line(up, 'tree', 'gl-twig', 'M' + X + ' ' + (trunk ? hang - 14 : foot) + ' V' + (hang - 14) + ' C' + X + ' ' + (hang - 5) + ' ' + (X + 5) + ' ' + hang + ' ' + (X + 14) + ' ' + hang + drop(T), st.tree);
        const root = (key, d, state, cls) => { line(over, key, cls, d, state, state === 'broken' && 'dash'); line(under, key + '_', cls, d, state, state === 'broken' && 'dash'); };
        [...P.shown].reverse().forEach((id) => {
            const top = P.box[id].y || b, x = P.box[id].x + 24, r = g + 24, h = g + 9;
            if (id !== 'kiosk') {
                // the one root of a server stands for all the steps it carries: the worst of them counts
                const all = PATH.filter((step) => step !== 'mail' && needs(step).includes(id)).map((step) => rootState(step, id)), state = all.includes('broken') ? 'broken' : all.every((s) => s === 'quiet') ? 'quiet' : 'whole';
                root('down-' + id, x - X < 30 || P.shown !== BLOCKS ? 'M' + X + ' ' + top + ' V' + foot : 'M' + x + ' ' + b + ' C' + x + ' ' + (r + 6) + ' ' + (x - 6) + ' ' + r + ' ' + (x - 18) + ' ' + r + ' H' + (X + 34) + ' C' + (X + 12) + ' ' + r + ' ' + X + ' ' + (r - 8) + ' ' + X + ' ' + (r - 24) + ' V' + foot, state, rootClass(state, id));
                return;
            }
            // alone under the walls it carries each of them straight. In the row of three its two roots run over the ones of the steps
            WALLS.forEach((w, i) => {
                // one under the other they share the root of the lower one
                if (P.thin && w === 'tree') return;
                const end = P.x[w] + ' ' + (Y[w] + edge(w) + 4), from = i ? 'M' + x + ' ' + b + ' C' + x + ' ' + (h + 8) + ' ' + (x - 6) + ' ' + h + ' ' + (x - 20) + ' ' + h : 'M' + (W + 16) + ' ' + h, u = P.x[w], state = rootState(w, 'kiosk');
                root('down-' + w, P.shown !== BLOCKS ? 'M' + u + ' ' + top + ' V' + end.split(' ')[1] : from + ' H' + (u + 16) + ' C' + (u + 5) + ' ' + h + ' ' + u + ' ' + (h - 5) + ' ' + u + ' ' + (h - 16) + ' V' + end.split(' ')[1], state, rootClass(state));
            });
        });
    }

    // the small row over the live twin: only the line, its marks and names
    function artRow(P) {
        const { up } = S.el, st = S.line;
        ['tablets', ...PATH].forEach((id, i, all) => line(up, 'to-' + id, 'gl-stem', level(P, i ? all[i - 1] : null, id), S.trunk[id], '', [8, 7, 6, 5.5, 5, 4.5][i]));
        line(up, 'pledge', 'gl-twig', level(P, 'tree', 'pledge'), st.pledge);
    }

    function art(P) {
        const { over, under, up } = S.el, st = S.line, box = P.box;
        const root = (id, by, d) => {
            if (!needs(id).includes(by)) return;
            const s = rootState(id, by), cut = s === 'broken' && 'dash';
            // drawn once over and once under the ground, each half with the colour of its side
            line(over, by + '-' + id, rootClass(s, by), d, s, cut);
            line(under, by + '_' + id, rootClass(s, by), d, s, cut);
        };
        const end = box.database.x + box.database.w;
        root('start', 'admin', rise(P, 'start', 0));
        root('questions', 'admin', lean(P, 'questions', P.x.questions - 52, -PAIR));
        root('questions', 'database', lean(P, 'questions', P.x.questions + 52, PAIR));
        root('save', 'database', rise(P, 'save', 0));
        root('db', 'database', rise(P, 'db', 0));
        // the kiosk server carries each wall straight, the database both with one root that ends in their twig
        root('tree', 'database', run(P, end - 30, P.joint, P.y.tree + 1));
        WALLS.forEach((id) => root(id, 'kiosk', rise(P, id, 0)));

        // the line of the visitors is a trunk: thick where they come in, thin at the twigs
        line(up, 'to-tablets', 'gl-stem', level(P, null, 'tablets'), st.tablets, '', 11);
        const open = (id, cut, p) => { if (cut) line(up, 'ends-' + id, 'gl-ends', cutEnds(p, cut), st[id]); };
        PATH.slice(0, 4).forEach((id, i) => { const cut = st[id] === 'fault' && 'end'; open(id, cut, line(up, 'to-' + id, 'gl-stem', level(P, i ? PATH[i - 1] : 'tablets', id), S.trunk[id], cut, [10, 8.5, 7, 5.5][i])); });
        const post = st.mail === 'fault' && 'end', wall = st.tree === 'expected' && 'start';
        open('mail', post, line(up, 'mail', 'gl-stem', twig(P, 'db', 'mail', 0.8, 0.55), st.mail, post, 4.5));
        open('tree', wall, line(up, 'tree', 'gl-twig', twig(P, 'db', 'tree', 0.6, 0.5), st.tree, wall));
        line(up, 'pledge', 'gl-twig', level(P, 'tree', 'pledge'), st.pledge);
    }

    // The thick line from the broken part to its help: down to the sheet, along its upper edge, round its corner and into the
    // button of the next step, so the eye ends where the hand has to go
    function lead(P, fault) {
        const E = S.el, st = S.state, id = fault ? miPartOf(fault) : null, sheet = q('#mt-fault');
        if (!P.row) S.spot = null;
        const knot = (on) => setAttr(E.knot, 'hidden', on ? null : '');
        if (!fault || fault.test || sheet.hidden || !sheet.offsetWidth) { knot(false); setAttr(E.lead, 'data-gl', 'none'); return; }
        const zero = E.scene.getBoundingClientRect(), s = sheet.getBoundingClientRect(), aim = q('.mt-go .mt-btns .mt-btn:not(:disabled)', sheet) || q('.mt-go-k, .mt-todo h4', sheet);
        if (!aim) { knot(false); return; }
        const a = aim.getBoundingClientRect(), L = Math.round(s.left - zero.left), T = Math.round(s.top - zero.top), y = Math.round(a.top - zero.top + a.height / 2), r = Math.min(20, (y - T) / 2), c = r * 0.45, button = aim.matches('.mt-btn');
        const to = Math.round(a.left - zero.left) - (button ? 0 : 8), step = miStepOf(fault);
        // along the upper edge of the help, round its corner and into the button
        const round = ' H' + (L + r) + ' C' + (L + c) + ' ' + T + ' ' + L + ' ' + (T + c) + ' ' + L + ' ' + (T + r) + ' V' + (y - r) + ' C' + L + ' ' + (y - c) + ' ' + (L + c) + ' ' + y + ' ' + (L + r) + ' ' + y + ' H' + to;
        const tone = sheet.dataset.tone === 'amber' ? 'warn' : 'fault', spot = P.row && !phoneRow(P) && S.where === 'after' ? spotOf(id) : null;
        // Over the live twin the line starts at a small tab with the name of the broken part, under its label in the model. A part
        // without a label has its tab right over the button. Where the help does not stand under the twin, its edge has the colour
        const tab = P.row && !phoneRow(P) && S.where === 'after' && spot !== 0;
        setAttr(E.slot, 'data-edge', P.row && !tab && spot !== 0 ? '' : null);
        knot(tab);
        if (S.where !== 'after' || (P.row && !tab)) { setAttr(E.lead, 'data-gl', 'none'); return; }
        if (P.row) {
            const goal = L + Math.round(a.left - s.left + (button ? a.width / 2 : 12)), top = Math.round(a.top - zero.top), name = q('b', E.knot);
            setText(name, maintenanceDependencies.PARTS[id] ? maintenanceDependencies.PARTS[id].name : '');
            setAttr(E.knot, 'data-gl', tone);
            const wide = E.knot.offsetWidth / 2, at = spot === null || Math.abs(spot - zero.left - goal) < wide + 24 ? goal : Math.round(Math.max(L + wide, Math.min(L + s.width - wide - 56, spot - zero.left)));
            const way = Math.sign(at - goal), b = Math.min(r, top - T), k = b * 0.45, low = top - T > 60, out = low ? at - wide + 2 : at - way * (wide - 2);
            put(E.knot, at, T);
            // the button stands under the words: the way of the drawing, else straight down into it
            if (low) draw('M' + out + ' ' + T + round); else draw('M' + out + ' ' + T + (way ? ' H' + (goal + way * b) + ' C' + (goal + way * k) + ' ' + T + ' ' + goal + ' ' + (T + k) + ' ' + goal + ' ' + (T + b) : '') + ' V' + top);
            return;
        }
        const hurt = !P.down && ['fault', 'warn'].includes(st[id]) && P.lane[id], x = hurt ? P.lane[id] : Math.max(L + 70, P.x[step] || P.x[id] || P.right - 70);
        const own1 = q('.gl-mark', E.pc).getBoundingClientRect(), pc = hurt && id === 'pc', x0 = pc ? Math.round(own1.left - zero.left + own1.width / 2) : x, y0 = pc ? Math.round(own1.bottom - zero.top) + 3 : P.f.block + P.f.size;
        const from = !hurt ? 'M' + x + ' ' + T : 'M' + x + ' ' + y0 + ' V' + (T - r) + ' C' + x + ' ' + (T - c) + ' ' + (x - c) + ' ' + T + ' ' + (x - r) + ' ' + T;
        // the Server PC stands right over the corner of its help, so its line goes straight down from the mark to the next step
        const near = Math.max(4, Math.min(r, to - x0)), straight = 'M' + x0 + ' ' + y0 + ' V' + (y - near) + ' C' + x0 + ' ' + (y - near * 0.45) + ' ' + (x0 + near * 0.45) + ' ' + y + ' ' + (x0 + near) + ' ' + y + ' H' + to;
        // on a phone the block stands right over its sheet: the line leaves the mark and runs down their left edge
        const own = P.down && P.shown !== BLOCKS && P.shown.includes(id) ? P.box[id].y + P.f.size / 2 : 0, h = 11;
        const d = P.down ? (own ? 'M' + (L + 14) + ' ' + own + ' H' + (L + h) + ' C' + (L + h * 0.45) + ' ' + own + ' ' + L + ' ' + (own + h * 0.45) + ' ' + L + ' ' + (own + h) : 'M' + L + ' ' + T) + ' V' + (y - r) + ' C' + L + ' ' + (y - c) + ' ' + (L + c) + ' ' + y + ' ' + (L + r) + ' ' + y + ' H' + to : pc ? straight : from + round;
        draw(d);
        function draw(path) {
            const fresh = E.lead.dataset.gl === undefined || E.lead.dataset.gl === 'none', p = line(E.lead, 'lead', 'gl-lead-line', path);
            setAttr(E.lead, 'data-gl', tone);
            if (!fresh || calm()) return;
            const len = p.getTotalLength();
            p.animate([{ strokeDasharray: '0 ' + len }, { strokeDasharray: len + ' 0' }], { duration: 600, easing: 'cubic-bezier(0.2, 0, 0, 1)' });
        }
    }

    // Where the label of a part stands in the live twin. It is measured once when the view opens, and again after a new size or a
    // new state, not while somebody turns the scene. 0: not measured yet, null: there is no label
    const phoneRow = (P) => !!P.down;
    let later = 0;
    function spotOf(id) {
        const stage = q('.mt-twin-stage'), key = [id, S.state[id], stage.clientWidth, stage.clientHeight].join(' ');
        if (S.spot && S.spot.key === key) return S.spot.x;
        S.spot = { key, x: 0 };
        let tries = 0, last = -1;
        const look = () => {
            const own = Object.keys(MT_TWIN_PART).find((k) => MT_TWIN_PART[k] === id), el = own && q('#mt-twin-labels .lab[data-part="' + own + '"]'), r = el && el.getBoundingClientRect();
            if (!isTwin()) { S.spot = null; return; }
            // the labels wait at the left edge until the first picture is there: two looks have to find the same place
            const x = r && r.width && q('.mt-twin-wait', stage).hidden && r.left >= stage.getBoundingClientRect().left ? Math.round(r.left + r.width / 2) : -1, sure = x >= 0 && Math.abs(x - last) < 3;
            last = x;
            if (!sure && own && ++tries < 20) { later = setTimeout(look, 300); return; }
            S.spot.x = sure ? x : null;
            soon();
        };
        clearTimeout(later);
        later = setTimeout(look, 300);
        return 0;
    }

    // ---- following the product ----

    // One look per frame, and only the product's own elements are watched, so nothing here can wake itself
    let asked = 0;
    const calls = { sync: 0, paint: 0, dress: 0, part: 0 };
    const soon = () => { if (!asked) asked = requestAnimationFrame(() => { asked = 0; calls.sync++; sync(); }); };

    function follow() {
        const watch = new MutationObserver(soon), what = { subtree: true, childList: true, characterData: true, attributes: true };
        watch.observe(q('#mt-map'), { ...what, attributeFilter: ['data-s', 'data-k', 'class', 'title', 'hidden'] });
        watch.observe(q('#mt-steps'), { attributes: true, childList: true, subtree: true, attributeFilter: ['data-s', 'class'] });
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

    // ============ Part 3: the Dashboard ============

    // Today in the same drawing, and the charts of the widgets as bars of their own values
    function dashboardPage() {
        // the server counts its days in Singapore time
        const day = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 10);

        // ---- the drawing ----

        const READ = [['cpu', 'CPU', 'cpu'], ['mem', 'Memory', 'memory'], ['gpu', 'GPU', 'gpu'], ['disk', 'Disk', 'disk']];
        const S = { el: null, last: '', timer: 0 };

        const amount = (n, one, more) => (Number.isFinite(n) ? { n, word: n === 1 ? one : more } : null);

        // What every station says: its state, and today's number or the words of the product. A number nobody knows is not there
        function model() {
            const now = Date.now(), o = fresh('status'), list = maintenanceVerdict.cards(o, { now, failed: !o });
            const server = o && o.kioskServer && !o.kioskServer.stale && typeof o.kioskServer.answers === 'boolean' ? [{ key: 'kiosk', status: o.kioskServer.answers ? 'ok' : 'down' }] : [];
            const nodes = maintenanceVerdict.nodes(o, server, now), out = { stop: {}, block: {}, old: [] };
            list.forEach((c) => { out.stop[c.key] = { state: TONE[c.s] || 'idle', name: c.name, say: fair(TONE[c.s], c.text), title: c.title }; });

            const ready = o && o.readiness && o.lastRun && o.readiness.runAt === o.lastRun.at ? o.readiness : {}, tab = ready.tablets || {}, start = out.stop.start;
            if (start.state === 'ok') {
                if (tab.state === 'online' && tab.online > 0) start.num = amount(tab.online, 'tablet online', 'tablets online');
                else if (['none-today', 'never', 'stopped'].includes(tab.state)) { start.say = 'No tablet online'; start.state = tab.gone && tab.expected ? 'warn' : 'idle'; }
            }
            const ask3 = /^(\d+) questions? (loads?)$/.exec(out.stop.questions.say);
            if (ask3) out.stop.questions.num = { n: Number(ask3[1]), word: ask3[2] };
            const stats = fresh('stats'), days = fresh('days'), today = day(now), last = days && Array.isArray(days.dates) ? days.dates.lastIndexOf(today) : -1;
            const calm = (s) => !['warn', 'fault', 'idle'].includes(s.state);
            if (stats && day(got.stats.at) === today && calm(out.stop.save) && typeof stats.feedbackToday === 'number') out.stop.save.num = amount(stats.feedbackToday, 'today', 'today');

            WALLS.forEach((id) => {
                const n = nodes[id], s = { state: n.k === 'expected' ? 'expected' : n.k === 'unknown' ? 'unwatched' : TONE[n.s] || 'idle', name: maintenanceDependencies.PARTS[id].name, say: fair(TONE[n.s], n.line), title: n.title };
                const row = days && last >= 0 ? (id === 'tree' ? days.leafData : days.pledgeData) : null;
                if (row && typeof row[last] === 'number' && !['expected', 'warn', 'fault'].includes(s.state)) s.num = id === 'tree' ? amount(row[last], 'new leaf', 'new leaves') : amount(row[last], 'pledge', 'pledges');
                out.stop[id] = s;
            });
            // a server only stands in the ground when something is wrong with it
            const block = (id, state, say) => { out.block[id] = { state, name: maintenanceDependencies.PARTS[id].name, say }; };
            BLOCKS.forEach((id) => {
                const back = id === 'kiosk' && o && o.kioskDown && o.kioskDown.gone, state = !back ? TONE[nodes[id].s] : answers(o) ? 'back' : 'idle';
                if (o && ['warn', 'fault', 'back'].includes(back ? 'back' : state)) block(id, state, back ? WORD[state] : fair(state, nodes[id].line));
            });

            const live = fresh('live'), part = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
            const value = live ? { cpu: part(live.cpu), mem: part(live.memory && live.memory.percent), gpu: part(live.gpu && live.gpu.percent), disk: part(live.disk && live.disk.percent) } : null;
            out.pc = { read: value, state: 'idle', level: {} };
            if (value) {
                const known = READ.filter(([k]) => value[k] !== null);
                known.forEach(([k, , key]) => { out.pc.level[k] = grade(key, value[k]); });
                out.pc.state = strongest(known.length ? 'ok' : 'idle', ...Object.values(out.pc.level));
            }
            incidents(out, o, block);
            out.hurt = [...Object.values(out.stop), ...Object.values(out.block)].some((s) => s.state === 'fault');
            out.sign = strongest('ok', out.pc.state, ...[...Object.values(out.stop), ...Object.values(out.block)].map((s) => s.state));
            return out;
        }

        // An open incident sets the sign of its step and of its server, like on the Maintenance page. The tablets stand at the
        // start screen here. One that belongs to no part goes to the Server PC, so no fault is without a sign
        function incidents(out, o, block) {
            const list = (got.incidents && got.incidents.value) || [];
            list.filter((i) => i && !i.test && i.status !== 'resolved').forEach((inc) => {
                const now = lookOf(inc, o), look = now === 'gone' && miIsKiosk(inc) && !answers(o) ? 'old' : now, step = miStepOf(inc), part = miPartOf(inc), bad = inc.severity === 'critical', title = String(inc.title || '');
                if (look === 'old') out.old.push(String(inc.id));
                const mark = (s, state) => {
                    if (look) { if (s.state === 'ok') Object.assign(s, look === 'old' ? { state: 'idle', say: 'Not checked lately', title, num: null } : { state: 'back', say: WORD.back, title, num: null }); return; }
                    if (strongest(s.state, state) !== s.state) Object.assign(s, { state, say: WORD[state], title, num: null });
                };
                const at = out.stop[step] || (part === 'tablets' ? out.stop.start : out.stop[part]);
                if (at) mark(at, bad && part !== 'tablets' ? 'fault' : 'warn');
                if (BLOCKS.includes(part)) {
                    if (!out.block[part] && (!look || o)) block(part, 'ok', '');
                    if (out.block[part]) mark(out.block[part], bad && miPartDown(inc) ? 'fault' : 'warn');
                } else if (!at) mark(out.pc, bad ? 'fault' : 'warn');
            });
        }

        // Where everything stands, in px. The places across are the ones of the Maintenance page
        const BLOCK = 50;
        function plan(width, m) {
            // a broken server stands on the layer of the PC, as on the Maintenance page. The band under the line is as high as it needs
            const y = { start: 106, questions: 106, save: 106, db: 106, mail: 150, tree: 76, pledge: 76 }, ground = 186, some = Object.keys(m.block).length > 0;
            const two = !!(m.block.admin || m.block.database), block = ground + 24, rock = some ? block + BLOCK + (two ? 24 : 0) : ground + 40, rail = rock - (some && !two ? 24 : two ? 12 : 20);
            return { ...places(width), y, ground, block, rail, rock, size: BLOCK, two, high: rock + 68, r: 22 };
        }
        // the phone: the same line from top to bottom. The email leaves it to the side, because the leaf still grows without it
        function planTall(width, m) {
            const left = innerWidth <= 760 ? 16 : 32, right = Math.min(width - left, left + 520), line = left + 14, row = 46, y = {}, x = {};
            [...PATH, ...WALLS].forEach((id, i) => { x[id] = id === 'mail' ? line + 34 : line; y[id] = 28 + i * row; });
            const ground = y.pledge + 34, hurt = BLOCKS.filter((id) => m.block[id]), block = ground + 22, rock = hurt.length ? block + hurt.length * (BLOCK + 4) - 4 : ground + 24, box = {}, col = (right - left + 12) / 4;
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
            // the server in the ground that a station feels most
            const hurt = (id) => needs(id).filter((by) => m.block[by]).sort((a, b) => (RANK[m.block[b].state] || 0) - (RANK[m.block[a].state] || 0))[0];
            const broken = (id) => (m.block[hurt(id)].state === 'fault' && st[id].state !== 'ok' ? 'broken' : null);
            // no check watches the walls, so their roots are as thin and grey as their twig, and so is one nobody knows about
            const kind = (id) => 'gl-root' + (['unwatched', 'expected', 'idle'].includes(st[id].state) || (hurt(id) && m.block[hurt(id)].state === 'idle') ? ' is-quiet' : '');

            if (P.tall) {
                const X = P.x.start, top = (id) => f(P.y[id] - edge(id)), end = (id) => f(P.y[id] + edge(id));
                PATH.slice(0, 4).forEach((id, i) => path(up, 'gl-stem', 'M' + X + ' ' + (i ? end(PATH[i - 1]) : 0) + ' V' + top(id), st[id].state, '', 7 - i));
                const y0 = P.y.db + 20, d = P.x.mail - edge('mail') - X, by = hurt('pledge'), cut = by && broken('pledge');
                path(up, 'gl-twig', 'M' + X + ' ' + end('db') + ' V' + top('tree'), st.tree.state, '');
                path(up, 'gl-stem', 'M' + X + ' ' + y0 + ' C' + X + ' ' + (P.y.mail - 9) + ' ' + f(X + d * 0.3) + ' ' + P.y.mail + ' ' + f(X + d) + ' ' + P.y.mail, st.mail.state, '', 4);
                path(up, 'gl-twig', 'M' + X + ' ' + end('tree') + ' V' + top('pledge'), st.pledge.state);
                path(low, cut ? 'gl-root' : kind('pledge'), 'M' + X + ' ' + (by ? P.box[by].y : P.rock + 32 - 18) + ' V' + end('pledge'), cut, cut ? 'dash' : '');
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
                path(low, cut ? 'gl-root' : kind(id), d, cut, cut ? 'dash' : '');
            });
            const twig = (from, to, share, k) => fork(f(P.x[from] + edge(from)), P.y[from], f(P.x[to] - edge(to)), P.y[to], share, k);
            const level = (from, to) => 'M' + (from ? f(P.x[from] + edge(from)) : 0) + ' ' + P.y[to] + ' H' + f(P.x[to] - edge(to));
            // the line of the visitors is a trunk: thick where they come in, thin at the twigs
            path(up, 'gl-stem', twig('db', 'mail', 0.8, 0.55), st.mail.state, gap('mail'), 4.5);
            path(up, 'gl-twig', twig('db', 'tree', 0.6, 0.5), st.tree.state, st.tree.state === 'expected' ? 'start' : '');
            path(up, 'gl-twig', level('tree', 'pledge'), st.pledge.state);
            PATH.slice(0, 4).forEach((id, i) => path(up, 'gl-stem', level(PATH[i - 1], id), st[id].state, gap(id), 9 - i));
            return { low: low.join(''), up: up.join('') };
        }

        const cutLine = (p) => {
            const kind = p.dataset.cut;
            p.style.strokeDasharray = dashes(kind, p.getTotalLength()).map(([d, g]) => f(d) + ' ' + f(g)).join(' ');
            if (kind === 'dash') return;
            const ends = document.createElementNS(NS, 'path');
            ends.setAttribute('class', 'gl-ends');
            ends.setAttribute('d', cutEnds(p, kind));
            ends.dataset.gl = p.dataset.gl;
            p.after(ends);
        };

        // The large sentence is the one of the Maintenance page when it names the fault, and the incident with its time is the small
        // line. While that sentence does not know the fault yet, the title of the incident stays large, as the product has it
        function answer(m) {
            const E = S.el, box = q('#wg-answer'), title = q('strong', box).textContent, line = q('.wg-answer-sub', box).textContent;
            const at = line.indexOf(' Open incident, opened '), can = at > 0 ? line.slice(0, at) : '', dot = q('#mt-status').dataset.s;
            const known = ['warn', 'fault'].includes(dot) && (/, but /.test(can) || /may not be able/.test(can)), text = known ? can : title, back = isBack(text);
            // an incident nobody looked for lately is not known, and a kiosk that is closed on purpose is only closed
            const old = !known && m.old.includes(q('button', box).dataset.incident), state = back ? 'back' : old ? 'idle' : { ok: 'ok', warn: 'warn', fault: 'fault' }[box.dataset.s] || (dot === 'meant' ? 'closed' : 'idle'), two = halves(E.big, text);
            setText(E.little, known ? title + '.' + line.slice(at) : line);
            if (two.length > 1) setAttr(two[1], 'data-gl', state);
            setAttr(box, 'data-halves', two.length > 1 ? '' : null);
            setAttr(box, 'data-gl', state);
            return /^Checking what needs you/.test(title) ? null : state;
        }

        function build() {
            const box = q('#wg-answer'), board = q('#wg-board');
            if (!box || !board || typeof maintenanceVerdict === 'undefined') return;
            const mark = '<i class="gl-mark" aria-hidden="true"></i>';
            const icon = Object.fromEntries(maintenanceVerdict.cards(null, { failed: true }).map((c) => [c.key, c.icon]).concat(WALLS.map((id) => [id, id === 'tree' ? 'tree' : 'heart'])));
            const stop = (id) => '<button type="button" class="gl-wall" data-part="' + id + '">' + uiIcon(icon[id], 17) + '<strong></strong><span class="gl-now"><b></b><span class="gl-say"></span></span>' + mark + '</button>';
            const block = (id) => '<button type="button" class="gl-block gl-part" data-part="' + id + '" hidden>' + mark + '<span><strong></strong><span class="gl-say"></span></span></button>';
            const scene = make('<section class="gl-scene gl-day" id="gl-day" aria-label="Visitor sign off today"><div class="gl-soil"></div><div class="gl-rock"></div><svg class="gl-art" aria-hidden="true"><defs><clipPath id="gl-day-over"><rect x="-10" y="-10" width="4000"/></clipPath><clipPath id="gl-day-under"><rect x="-10" width="4000" height="4000"/></clipPath></defs>' +
                '<g clip-path="url(#gl-day-over)"></g><g class="gl-low" clip-path="url(#gl-day-under)"></g><g></g></svg>' +
                '<div class="gl-walls">' + [...PATH, ...WALLS].map(stop).join('') + '</div><div class="gl-low">' + BLOCKS.map(block).join('') +
                '<button type="button" class="gl-pc gl-part" data-part="pc">' + mark + '<strong>' + maintenanceDependencies.PARTS.pc.name + '</strong><span class="gl-say"></span>' +
                READ.map(([k, word]) => '<span class="gl-hw" data-k="' + k + '"><em>' + word + '</em><b><span></span></b><i><u></u></i></span>').join('') + '</button>' +
                '<button type="button" class="gl-way" data-part="way">Open Maintenance<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></button></div></section>');
            box.after(scene);
            const part = {};
            all('[data-part]', scene).forEach((el) => { part[el.dataset.part] = el; });
            S.el = { scene, part, art: all('.gl-art > g', scene), clips: all('clipPath rect', scene), big: copyOf(q('strong', box), 'gl-big'), little: copyOf(q('.wg-answer-sub', box), 'gl-little') };
            const watch = new MutationObserver(soon);
            [q('strong', box), q('.wg-answer-sub', box)].forEach((el) => watch.observe(el, { childList: true }));
            // every station is a way to the Maintenance page
            scene.addEventListener('click', (event) => { if (event.target.closest('[data-part]')) showPage('maintenance'); });
            new ResizeObserver(soon).observe(scene);
        }

        function paint() {
            const E = S.el, width = E ? E.scene.clientWidth : 0;
            if (!width) { sign('dashboard'); return; }
            calls.paint++;
            // the server does not answer: the widgets keep their last numbers, but not the ticks
            setAttr(q('#dashboard-page'), 'data-lost', heard.lost > heard.at ? '' : null);
            const m = model(), said = answer(m), tall = width < 880, P = tall ? planTall(width, m) : plan(width, m);
            setAttr(E.scene, 'data-form', tall ? 'tall' : 'wide');
            setAttr(E.scene, 'data-hurt', m.hurt ? '' : null);
            setAttr(E.scene, 'data-narrow', P.narrow ? '' : null);
            setAttr(E.scene, 'data-tight', P.tight ? '' : null);
            setAttr(E.scene, 'data-two', P.two ? '' : null);
            [['--h', P.high], ['--ground', P.ground], ['--rock', P.rock], ['--size', P.size]].forEach(([k, v]) => setVar(E.scene, k, v + 'px'));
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
            BLOCKS.forEach((id) => {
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
                setAttr(el, 'data-none', v === null ? '' : null);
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
            sign('dashboard', said, [m.sign]);
            // the moment the oldest answer is too old, the drawing has to say so, also when no new answer comes
            clearTimeout(S.timer);
            const next = Math.min(...Object.values(got).filter((g) => !g.failed).map((g) => g.at + OLD - Date.now()).filter((t) => t > 0));
            if (Number.isFinite(next)) S.timer = setTimeout(soon, next + 50);
        }
        let asked = 0;
        function soon() { if (!asked) asked = requestAnimationFrame(() => { asked = 0; paint(); }); }

        // ---- the charts ----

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
            // not found any more by the newest check: the same mark as in the activity of the Maintenance page. The ones that are
            // closed keep the plain ring, because this list does not say how they ended
            all('.wg-item', root).forEach((el) => { const mark = q('i', el), said = q('span', el); if (mark && said && /^Not found any more/.test(said.textContent)) setAttr(mark, 'data-gl', 'back'); });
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

        build();
        followBoard();
        if (S.el) paint();
        return { got, paint, soon };
    }

    // ============ Part 4: the Hardware page ============

    function hardwarePage() {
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

        // Without a live answer for 30 seconds the cards show the last sample the server kept. That is a value and not a state of now
        function followLive() {
            const page = q('#hardware-page');
            let timer = 0;
            const wait = () => { clearTimeout(timer); setAttr(page, 'data-old', null); timer = setTimeout(() => setAttr(page, 'data-old', ''), 30000); };
            heard.tell.add((name) => { if (name === 'live' && !got.live.failed) wait(); });
            let open = page.classList.contains('active');
            if (open) wait();
            new MutationObserver(() => { const now = page.classList.contains('active'); if (now && !open) wait(); open = now; }).observe(page, { attributes: true, attributeFilter: ['class'] });
        }

        // The page's own sentence about its incidents is its answer, with the sign the incident has on the other pages. What is
        // measured here stands small under it
        function followAnswer() {
            const page = q('#hardware-page'), box = q('#hardware-incidents-note'), about = q('.ui-page-header p', page);
            if (!box || !about) return;
            box.after(about);
            const paint = () => {
                const b = q('[data-open-incident]', box), id = b && b.dataset.openIncident, inc = id && typeof incidentsQuickData !== 'undefined' && incidentsQuickData ? incidentsQuickData.open.find((i) => String(i.id) === id) : null;
                const own = !id ? null : box.classList.contains('is-critical') ? 'fault' : 'warn', look = inc ? lookOf(inc, null) : '';
                const state = box.hidden ? null : inc && inc.test ? 'none' : id ? (look === 'gone' ? 'back' : look ? 'idle' : own) : /^No open/.test(box.textContent) ? null : 'idle';
                setAttr(box, 'data-gl', state === 'none' ? null : state);
                const shown = all('.hw-key .ui-pill', page).map((p) => (p.classList.contains('ui-pill-down') ? 'fault' : p.classList.contains('ui-pill-warn') ? 'warn' : 'ok'));
                sign('hardware', null, page.classList.contains('active') ? [state, ...shown] : null);
            };
            const watch = new MutationObserver(paint);
            watch.observe(box, { childList: true, attributes: true, attributeFilter: ['class', 'hidden'] });
            all('.hw-key .ui-pill', page).forEach((p) => watch.observe(p, { attributes: true, attributeFilter: ['class'] }));
            watch.observe(page, { attributes: true, attributeFilter: ['class'] });
            paint();
        }

        hardwareLook();
        hardwareWords();
        if (q('#hardware-page')) { followLive(); followAnswer(); }
    }

    // ============ start ============

    followHeader();
    followWidth();
    if (!start() && q('#mt-band')) {
        const wait = new MutationObserver(() => { if (start()) wait.disconnect(); });
        wait.observe(q('#mt-band'), { childList: true });
    }
    listen();
    const day = dashboardPage();
    heard.tell.add(day.soon);
    window.groundLook = { calls, sync, got: day.got, paint: day.paint };
    hardwarePage();
    // on a page that is signed in already the first answers came before this file, so the page loads its own once more
    if (q('#admin-dashboard').style.display === 'block') {
        if (typeof refreshMaintenanceDot === 'function') refreshMaintenanceDot();
        if (q('#dashboard-page').classList.contains('active') && typeof loadDashboardData === 'function') loadDashboardData();
    }
})();
