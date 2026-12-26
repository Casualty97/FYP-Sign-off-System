// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The look "room". This script moves the parts of the Maintenance page into the room, follows the states the product
// paints and shows them as one shape and one word. It asks the server nothing and changes no text of the product: the
// drawing comes from roomScene (scene.js), the numbers from the elements and lists the page already has.
(() => {
    if (window.roomLook) return;
    const q = (sel, root) => (root || document).querySelector(sel), qa = (sel, root) => Array.from((root || document).querySelectorAll(sel));
    const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
    const put = (el, key, value) => { if (value === null || value === undefined || value === false) { if (key in el.dataset) delete el.dataset[key]; } else if (el.dataset[key] !== String(value)) el.dataset[key] = value; };
    const write = (el, html) => { if (el.rmHtml !== html) { el.rmHtml = html; el.innerHTML = html; } };
    const esc = (text) => String(text === null || text === undefined ? '' : text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    // a part of the product that is missing or fails must never stop the page
    const safe = (fn, other) => { try { const v = fn(); return v === undefined ? other : v; } catch { return other; } };
    const mark = (state) => '<i class="room-mark" data-mark="' + state + '" aria-hidden="true"></i>';
    const HOUR = 3600000, DAY = 24 * HOUR;

    const WORD = { ok: 'Working', look: 'Needs a look', fault: 'Fault', back: 'Working again', check: 'Checking', unknown: 'Not checked', closed: 'Closed', off: 'Switched off', unwatched: 'Not monitored', expect: 'Not known' };
    const E = {};

    // ---- the states -------------------------------------------------------------------------------------------------
    // the parts whose newest check passed while their incident is still open
    const backParts = () => safe(() => new Set(miOpen().filter((i) => !i.test).map(miPartOf)), new Set());
    function partState(id, el, back) {
        const s = el.dataset.s, k = el.dataset.k, line = (q('.mt-n-line', el) || {}).textContent || '';
        if (el.classList.contains('is-busy')) return ['check', WORD.check];
        if (k === 'expected') return ['expect', line || WORD.expect];
        if (k === 'unknown') return ['unwatched', WORD.unwatched];
        if (s === 'fail') return ['fault', WORD.fault];
        if (s === 'warn') return ['look', WORD.look];
        if (s === 'closed') return ['closed', WORD.closed];
        if (s !== 'ok') return line === 'Not set up' || line === WORD.off ? ['off', line] : ['unknown', WORD.unknown];
        if (back.has(id)) return ['back', WORD.back];
        return ['ok', id === 'tablets' && /^\d+ online$/.test(line) ? line : WORD.ok];
    }
    const TOP = { ok: 'ok', warn: 'look', fault: 'fault', fixing: 'check', checking: 'check', meant: 'closed', off: 'unknown' };
    const STEP = { ok: 'ok', warn: 'look', fail: 'fault', closed: 'closed', idle: 'unknown' };
    const ROW = { ok: 'ok', person: 'ok', fix: 'back', look: 'look', bad: 'fault', test: 'unwatched' };

    function paintStates() {
        const back = backParts(), band = q('#mt-band'), dot = q('#mt-status');
        const again = safe(() => mt.band.v.back === true, false);
        if (band) put(band, 'mark', again && band.dataset.s === 'ok' ? 'back' : TOP[band.dataset.s] || 'unknown');
        if (dot) { const s = TOP[dot.dataset.s] || 'unknown'; put(dot, 'mark', s); put(dot, 'word', WORD[s]); }
        qa('#mt-steps .mt-step').forEach((el) => {
            const none = el.dataset.s === 'idle' && /not set up/i.test((q('.mt-step-line', el) || {}).textContent || '');
            put(el, 'mark', el.classList.contains('is-busy') ? 'check' : none ? 'off' : STEP[el.dataset.s] || 'unknown');
        });
        qa('#mt-feed-list .mt-row').forEach((el) => put(el, 'mark', ROW[el.dataset.kind] || 'unwatched'));
        E.state = {};
        qa('#mt-map .mt-node').forEach((el) => {
            const id = el.dataset.node, [s, word] = partState(id, el, back);
            E.state[id] = s;
            put(el, 'mark', s); put(el, 'word', word);
            const part = q('.rs-part[data-part="' + id + '"]', E.scene);
            if (!part) return;
            put(part, 's', el.dataset.s); put(part, 'k', el.dataset.k); put(part, 'state', s);
            part.toggleAttribute('hidden', el.classList.contains('is-gone'));
            // a wall that is expected to load nothing goes dark, and a tablet that reports shows its form
            part.classList.toggle('is-dark', s === 'expect' || s === 'fault');
            if (id === 'tablets') put(part, 'online', Math.min(3, Number((/^(\d+) online/.exec(word) || [])[1]) || 0));
        });
        safe(() => maintenanceDependencies.EDGES, []).forEach((e) => {
            const rail = q('.rs-rail[data-e="' + e.key + '"]', E.scene), own = q('.mt-lines [data-e="' + e.key + '"]');
            if (!rail) return;
            // a rail is cut when the part at its end gets nothing, or when no step could travel it
            const cut = E.state[e.user] === 'expect' || (own && own.classList.contains('is-off'));
            rail.classList.toggle('is-cut', !!cut);
            rail.toggleAttribute('hidden', !!(own && own.classList.contains('is-gone')));
        });
    }

    // the part everything is about now: of the open incident, or the part somebody clicked
    function focusPart() {
        const part = safe(() => mi.part, null);
        if (part) return part;
        const own = safe(() => (mi.faultId ? miPartOf(miIncident(mi.faultId)) : mi.step ? maintenanceVerdict.PART[mi.step] : null), null);
        return own && E.state[own] ? own : null;
    }

    // ---- the page ---------------------------------------------------------------------------------------------------
    function build() {
        const page = q('#maintenance-page'), path = q('#mt-path'), band = q('#mt-band');
        if (E.room || !page || !path || !q('#mt-map') || !band || !q('#mt-side')) return !!E.room;
        E.room = make('<section class="rm-room is-first" id="room" aria-label="The centre now"><div class="rm-scene" aria-hidden="true"></div><svg class="rm-leads" aria-hidden="true" width="100%" height="100%"></svg></section>');
        E.dock = make('<div class="rm-dock" id="room-dock"><div class="rm-dock-in"></div></div>');
        E.strip = make('<div class="rm-strip" id="room-strip" role="img"><b>24 hours</b><div class="rm-line"></div></div>');
        E.sign = make('<span class="rm-sign" aria-hidden="true" hidden>' + mark('fault') + '</span>');
        // this element of the product hears the clicks of the feed and the forecasts, so it stays around them
        E.under = q('#mt-side');
        E.under.classList.add('rm-under');
        E.pc = make('<section class="rm-pc" aria-labelledby="rm-pc-h"><h3 id="rm-pc-h">Server PC</h3><dl class="rm-pc-row"></dl></section>');
        E.below = make('<div class="rm-below"></div>');
        E.scene = q('.rm-scene', E.room);
        E.leads = q('.rm-leads', E.room);
        page.prepend(E.room);
        E.room.append(q('.mt-header', page), band, E.dock, path, E.sign, E.strip);
        E.dock.firstElementChild.append(...['#mt-fault-slot', '#mt-local', '#mt-part-slot'].map((id) => q(id)).filter(Boolean));
        E.room.after(E.under, E.below);
        q('#mt-feed').after(E.pc);
        E.below.append(...['#mt-steps', '#mt-time', '#mt-rel', '#mt-sign'].map((id) => q(id)).filter(Boolean));
        const grid = q('.mt-grid', page);
        if (grid) grid.hidden = true;
        q('.rm-line', E.strip).addEventListener('click', (event) => {
            if (!('play' in event.currentTarget.dataset)) return;
            const r = event.currentTarget.getBoundingClientRect();
            safe(() => mtPlayAt(Date.now() - DAY + ((event.clientX - r.left) / r.width) * DAY));
        });
        // a click on the drawing is a click on the name of the part
        E.scene.addEventListener('click', (event) => { const part = event.target.closest('.rs-part'), node = part && q('.mt-node[data-node="' + part.dataset.part + '"]'); if (node) node.click(); });
        draw();
        const again = () => { cancelAnimationFrame(E.frame); E.frame = requestAnimationFrame(paint); };
        const watch = new MutationObserver(again);
        const see = { attributes: true, subtree: true, childList: true, characterData: true, attributeFilter: ['data-s', 'data-k', 'data-v', 'data-kind', 'hidden', 'class', 'aria-pressed', 'disabled'] };
        ['#mt-band', '#mt-steps', '#mt-map', '#mt-fault-slot', '#mt-local', '#mt-part-slot', '#mt-feed-list', '#mt-sign-list', '#mt-status', '#mt-check', '#mt-gear'].forEach((id) => { const el = q(id); if (el) watch.observe(el, see); });
        watch.observe(q('#mt-views'), { attributes: true, attributeFilter: ['class'] });
        new ResizeObserver(again).observe(E.room);
        // the strip and the state "Working again" also change with the clock and with lists that paint nothing here
        setInterval(() => { if (page.classList.contains('active')) again(); }, 5000);
        return true;
    }
    const drawing = () => (typeof roomScene === 'object' && roomScene ? roomScene : null);
    function draw() {
        const scene = drawing();
        if (!scene) return;
        const html = safe(() => scene.svg(), '');
        if (html) E.scene.innerHTML = html;
    }

    function paint() {
        if (!E.room || !E.room.offsetParent) return;
        paintStates();
        const fault = q('#mt-fault'), local = q('#mt-local');
        const open = !!(fault && !fault.hidden && E.dock.contains(fault)) || !!(local && !local.hidden);
        put(E.room, 'dock', open ? '' : null);
        // one lime button on the page: the fix, else the way to the fix, else Check now
        const act = q('#mt-band-act');
        put(E.room, 'main', (open && q('.mt-btn.is-main', E.dock)) || (act && !act.hidden && q('#mt-band').dataset.s === 'fault') ? '' : null);
        E.focus = open ? focusPart() : null;
        put(E.room, 'focus', E.focus);
        const bad = E.focus && E.state[E.focus] === 'fault' ? E.focus : Object.keys(E.state).find((id) => E.state[id] === 'fault');
        E.bad = bad || null;
        // while a part has a fault, the rest of the room steps back
        const loud = E.focus && E.state[E.focus] === 'fault' ? E.focus : null;
        put(E.room, 'fault', loud ? '' : null);
        qa('.rs-part, .rs-rail', E.scene).forEach((el) => el.classList.toggle('is-dim', !!loud && el.dataset.part !== loud));
        const picked = open ? safe(() => mi.part, null) : null;
        qa('#mt-map .mt-node').forEach((el) => { put(el, 'dim', loud && el.dataset.node !== loud ? '' : null); put(el, 'picked', picked === el.dataset.node ? '' : null); });
        E.room.classList.toggle('is-3d', !!q('#mt-views.is-twin'));
        E.room.style.setProperty('--rm-acts', q('.mt-head-actions', E.room).offsetWidth + 'px');
        place();
        paintStrip();
        paintPc();
        if (E.room.classList.contains('is-first')) requestAnimationFrame(() => requestAnimationFrame(() => E.room.classList.remove('is-first')));
    }

    // ---- the camera, the names and the fault sign -------------------------------------------------------------------
    function place() {
        const w = E.scene.clientWidth, h = E.scene.clientHeight, room = E.room.getBoundingClientRect();
        if (!w || !h) return;
        // the box of the text that the drawing and the names keep out of
        const text = [q('.mt-title', E.room), q('#mt-band')].map((el) => el.getBoundingClientRect());
        const up = (v, n) => Math.ceil(v / n) * n; // so a word more or less moves nothing
        const keepOut = { l: 0, t: 0, r: up(Math.max(...text.map((r) => r.right)) - room.left, 40), b: up(Math.max(...text.map((r) => r.bottom)) - room.top, 6) };
        const nodes = qa('#mt-map .mt-node').filter((el) => !el.classList.contains('is-gone'));
        const sizes = Object.fromEntries(nodes.map((el) => [el.dataset.node, { w: el.offsetWidth, h: el.offsetHeight }]));
        // the row of buttons stands at the top of the drawing while no dock is under it
        const top = 'dock' in E.room.dataset ? 0 : 52, area = { w, h: h - top, keepOut: { ...keepOut, b: keepOut.b - top }, small: w < 600 };
        const key = JSON.stringify([area, sizes, top, E.focus, E.bad, E.room.dataset.fault]);
        if (E.key === key) return;
        E.key = key;
        const shot = look(area, sizes), cam = shot && { k: shot.cam.k, x: shot.cam.x, y: shot.cam.y + top };
        if (cam) q('.rs-cam', E.scene).style.transform = 'translate(' + cam.x.toFixed(1) + 'px,' + cam.y.toFixed(1) + 'px) scale(' + cam.k.toFixed(4) + ')';
        const at = shot ? { ...shot.at } : plain(sizes, { w, h, keepOut });
        const sign = cam && E.bad ? safe(() => drawing().sign(cam, E.bad), null) : null;
        if (sign) clear(at, sizes, { l: sign.x - 26, r: sign.x + 26, t: sign.y - top - 60, b: sign.y - top + 2 }, area);
        nodes.forEach((el) => {
            const p = at[el.dataset.node];
            // a name without a free place steps aside: it is still a button, and its part is still in the drawing
            put(el, 'lost', p ? null : '');
            if (!p) return;
            el.style.setProperty('--rx', Math.round(p.x));
            el.style.setProperty('--ry', Math.round(p.y + (shot ? top : 0)));
        });
        write(E.leads, cam ? nodes.map((el) => lead(el.dataset.node, at[el.dataset.node], sizes, cam, top, 'dim' in el.dataset)).join('') : '');
        E.sign.hidden = !sign;
        if (sign) E.sign.style.transform = 'translate(' + Math.round(sign.x) + 'px,' + Math.round(sign.y) + 'px)';
        E.at = { cam, area, at, sizes, sign };
    }
    // the camera goes near the part in focus, but never so near that a name has no place or that text stands on a part
    function look(area, sizes) {
        const scene = drawing();
        if (!scene || !q('.rs-cam', E.scene)) return null;
        const K = area.keepOut, over = (b) => b.x < K.r && b.y < K.b && b.x + b.w > K.l && b.y + b.h > K.t;
        const shoot = (focus) => { const box = { ...area, focus }, cam = scene.fit(box); return { cam, at: scene.place(cam, sizes, box) }; };
        return safe(() => {
            const near = E.focus ? shoot(E.focus) : null;
            const clean = near && Object.keys(sizes).every((id) => near.at[id] && !over(scene.box(near.cam, id)));
            return clean ? near : shoot(null);
        }, null);
    }
    // a name that the fault sign would cover moves to the nearest free place beside, under or over the sign
    function clear(at, sizes, S, area) {
        const box = (id, p) => ({ l: p.x, t: p.y, r: p.x + sizes[id].w, b: p.y + sizes[id].h }), hit = (a, b, air) => a.l < b.r + air && b.l < a.r + air && a.t < b.b + air && b.t < a.b + air;
        Object.keys(at).filter((id) => at[id] && sizes[id] && hit(box(id, at[id]), S, 0)).forEach((id) => {
            const p = at[id], s = sizes[id];
            const spots = [{ x: S.r, y: p.y }, { x: S.l - s.w, y: p.y }, { x: p.x, y: S.t - s.h }, { x: p.x, y: S.b }, { x: S.r, y: S.t - s.h / 2 }, { x: S.l - s.w, y: S.t - s.h / 2 }]
                .filter((n) => n.x >= 8 && n.y >= 0 && n.x + s.w <= area.w - 8 && n.y + s.h <= area.h - 4 && !(n.x < area.keepOut.r && n.y < area.keepOut.b))
                .filter((n) => Object.keys(at).every((o) => o === id || !at[o] || !sizes[o] || !hit(box(id, n), box(o, at[o]), 4)))
                .sort((a, b) => Math.hypot(a.x - p.x, a.y - p.y) - Math.hypot(b.x - p.x, b.y - p.y));
            at[id] = spots[0] || null;
        });
    }
    // straight from the edge of the name to the edge of the part, only when there is air between them
    function lead(id, p, sizes, cam, top, dim) {
        if (!p || id === 'pc' || typeof drawing().box !== 'function') return '';
        const b = drawing().box(cam, id), s = sizes[id], l = p.x, t = p.y + top, r = l + s.w, m = t + s.h, near = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        const x2 = near((l + r) / 2, b.x + b.w * 0.3, b.x + b.w * 0.7), x1 = near(x2, l + 14, r - 14), y2 = near((t + m) / 2, b.y + b.h * 0.3, b.y + b.h * 0.7);
        const up = b.y - m, down = t - b.y - b.h;
        if (up > 14) return `<path${dim ? ' data-dim' : ''} d="M${x1.toFixed(1)} ${m}L${x2.toFixed(1)} ${(b.y + 4).toFixed(1)}"/>`;
        if (down > 14) return `<path${dim ? ' data-dim' : ''} d="M${x1.toFixed(1)} ${t}L${x2.toFixed(1)} ${(b.y + b.h - 4).toFixed(1)}"/>`;
        const side = b.x > r ? [r, b.x + 4] : b.x + b.w < l ? [l, b.x + b.w - 4] : null;
        return side && Math.abs(side[1] - side[0]) > 18 ? `<path${dim ? ' data-dim' : ''} d="M${side[0]} ${((t + m) / 2).toFixed(1)}L${side[1].toFixed(1)} ${y2.toFixed(1)}"/>` : '';
    }
    // without the drawing the names still stand apart from each other, in the columns and rows of the product
    function plain(sizes, { w, h, keepOut }) {
        const cols = safe(() => MT_COLS, {}), rows = safe(() => MT_ROWS, []), out = {}, top = keepOut.b + 40, X = { a: 0.02, k: 0.26, d: 0.5, o: 0.74 };
        Object.keys(cols).forEach((c) => cols[c].forEach((id) => { const r = rows.findIndex((x) => x.includes(id)); out[id] = { x: Math.min(32 + X[c] * w, w - (sizes[id] ? sizes[id].w : 150) - 12), y: top + (r * (h - top - 20)) / 3 }; }));
        return out;
    }

    // ---- the strip: only what the page has: the line of the checks, the incidents and the feedback of the past days ---
    const hour = (ms) => { const h = new Date(ms).getHours(); return (h % 12 || 12) + (h < 12 ? ' am' : ' pm'); };
    const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });
    function paintStrip() {
        const box = q('.rm-line', E.strip), W = box.clientWidth, now = Date.now(), from = now - DAY;
        if (!W) return;
        const at = (t) => ((t - from) / DAY) * 100, px = (t) => ((t - from) / DAY) * W, out = [], said = [];
        const line = safe(() => (mt.overview && typeof mt.overview.line.blocks === 'string' ? mt.overview.line : null), null);
        const begin = line ? Date.parse(line.from) : NaN, since = line && line.since ? Date.parse(line.since) : NaN;
        // one stretch for each run of blocks with the same answer. A block with no answer stays "nothing recorded"
        const parts = [];
        const add = (k, a, b) => { a = Math.max(a, from); b = Math.min(b, now); if (b <= a) return; const last = parts[parts.length - 1]; if (last && last.k === k && a - last.b < 1000) last.b = b; else parts.push({ k, a, b }); };
        if (Number.isFinite(begin) && line.blockMs > 0) {
            const first = Number.isFinite(since) ? since : now;
            Array.from(line.blocks).forEach((c, i) => {
                const a = begin + i * line.blockMs, b = a + line.blockMs, k = { o: 'ok', w: 'warn', d: 'bad' }[c] || 'none';
                if (k === 'none' || first >= b) add('none', a, b);
                else { add('none', a, Math.max(a, first)); add(k, Math.max(a, first), b); }
            });
        } else add('none', from, now);
        parts.forEach((p) => out.push('<i class="rm-seg" data-k="' + p.k + '" style="left:' + at(p.a).toFixed(3) + '%;width:' + (((p.b - p.a) / DAY) * 100).toFixed(3) + '%"></i>'));
        // the hours under the line
        for (let t = new Date(from).setMinutes(0, 0, 0) + HOUR; t < now; t += HOUR) {
            if (new Date(t).getHours() % (W < 420 ? 6 : 3) || px(t) < 14 || W - px(t) < 44) continue;
            out.push('<i class="rm-notch" style="left:' + at(t).toFixed(3) + '%"></i><span class="rm-hour" style="left:' + at(t).toFixed(3) + '%">' + hour(t) + '</span>');
        }
        out.push('<span class="rm-hour" data-now>now</span>');
        // the incidents, each from its start to its end or to now, with its name beside it
        const list = safe(() => incidentsList, []).filter((i) => i && !i.test && i.verdict !== 'false-alarm').map((i) => {
            const a = Date.parse(i.opened_at), over = i.status === 'resolved', b = over ? Date.parse(i.resolved_at) : now;
            return { a, b: Number.isFinite(b) ? b : a, over, k: i.severity === 'critical' ? 'bad' : 'look', name: safe(() => incidentText(String(i.title || '')), String(i.title || '')).replace(/\s*\([^)]*\)\s*$/, '') };
        }).filter((i) => Number.isFinite(i.a) && i.b >= from).sort((x, y) => x.a - y.a);
        const taken = [];
        const free = (a, b) => a >= 0 && b <= W && taken.every(([c, d]) => b + 16 < c || a > d + 16);
        const wide = (text, weight) => { const c = E.pen || (E.pen = document.createElement('canvas').getContext('2d')); c.font = weight + ' 13px ' + getComputedStyle(box).fontFamily; return Math.ceil(c.measureText(text).width) + 2; };
        list.slice().reverse().forEach((i) => {
            const a = Math.max(i.a, from), text = i.name + (i.over ? '' : i.a < from ? ' since before' : ' since ' + clock(i.a)), w = wide(text, 600), x = px(a), end = Math.max(px(i.b), x + 6);
            out.push('<i class="rm-block" data-k="' + i.k + '" style="left:min(' + at(a).toFixed(3) + '%,calc(100% - 6px));width:' + (((i.b - a) / DAY) * 100).toFixed(3) + '%"></i>');
            if (i.over) out.push('<i class="rm-tick" style="left:' + at(i.b).toFixed(3) + '%"></i>');
            const spot = [x, end - w, W - w].find((s) => free(s, s + w));
            if (spot !== undefined) { taken.push([spot, spot + w]); out.push('<span class="rm-say" data-k="' + i.k + '" style="' + (spot + w > W - 2 ? 'right:0' : 'left:' + ((spot / W) * 100).toFixed(3) + '%') + '">' + esc(text) + '</span>'); }
            said.push(text + (i.over ? ', ended ' + clock(i.b) : ''));
        });
        // lime is a real event: one dot for each feedback
        const dots = safe(() => Array.from(rf.traces.values()).map((t) => Date.parse(t.received_at)), []).filter((t) => t >= from && t <= now);
        dots.forEach((t) => out.push('<i class="rm-dot" style="left:' + at(t).toFixed(3) + '%"></i>'));
        // the stretch with nothing in it says so once, in words
        const none = parts.filter((p) => p.k === 'none').sort((x, y) => y.b - y.a - (x.b - x.a))[0];
        if (none) {
            const last = none.b >= now - 1000, text = !line ? 'Not known: the checks could not be read' : none.a > from + 1000 ? 'Nothing recorded from ' + clock(none.a) + ' to ' + clock(none.b) : last ? 'Nothing recorded in these 24 hours' : 'Nothing recorded before ' + clock(none.b);
            const w = wide(text, 400), x = Math.max(px(none.a), 0);
            if (free(x, x + w)) out.push('<span class="rm-say" style="left:' + ((x / W) * 100).toFixed(3) + '%">' + esc(text) + '</span>');
            said.unshift(text);
        }
        if (dots.length) said.push(dots.length + ' feedback');
        write(box, out.join(''));
        const label = 'The last 24 hours. ' + said.join('. ') + '.';
        if (E.strip.getAttribute('aria-label') !== label) E.strip.setAttribute('aria-label', label);
        put(box, 'play', safe(() => mtTwinCanReplay() && mtHasGl(), false) ? '' : null);
    }
    // the playback of the product needs its 3D view
    const mtHasGl = () => { if (E.gl === undefined) E.gl = safe(() => mtHasWebGL(), false); return E.gl; };

    // ---- the server PC: the readings that the page shows on its map --------------------------------------------------
    function paintPc() {
        const NAME = { cpu: 'CPU', mem: 'Memory', gpu: 'GPU', disk: 'Disk' };
        write(q('.rm-pc-row', E.pc), Object.keys(NAME).map((k) => {
            const b = q('#mt-map .mt-hw[data-k="' + k + '"] b'), n = b ? parseInt(b.dataset.v || b.textContent, 10) : NaN, known = Number.isFinite(n);
            const s = !known ? null : n >= 95 ? 'fault' : n >= 85 ? 'look' : null;
            return '<div data-k="' + k + '"' + (s ? ' data-mark="' + s + '"' : '') + '><dt>' + NAME[k] + '</dt><dd' + (known ? '' : ' data-none') + '>' + (known ? n + '%' : 'Not known') + '</dd>' +
                '<span class="rm-bar" aria-hidden="true"><u style="width:' + (known ? n : 0) + '%"></u></span>' + (s ? '<span class="rm-word">' + mark(s) + WORD[s] + '</span>' : '') + '</div>';
        }).join(''));
    }

    // the header has its state on every page, the room only once the Maintenance page was built by the product
    function start() {
        const dot = q('#mt-status');
        // the usual colours of the product come as a style with "important" on every text. The look brings its own
        const own = q('#dynamic-theme-styles');
        if (own) own.media = 'not all';
        if (dot) new MutationObserver(paintStates).observe(dot, { attributes: true, attributeFilter: ['data-s', 'hidden'] });
        E.scene = document.createElement('div');
        paintStates();
        if (build()) return paint();
        const page = q('#maintenance-page');
        if (page) new MutationObserver((list, self) => { if (build()) { self.disconnect(); paint(); } }).observe(page, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
    }
    window.roomLook = { paint: () => paint(), E };
    start();
})();
// <Jun Kai end>
