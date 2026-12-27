// Owner: Role 3, Jun Kai.
// Proves that the picture of the centre holds: nothing cut, no name on a line, a part or another name, no part without a
// name, and one number for one thing. It reads the page of a running copy and changes nothing.
//
//   node names.js <state> [<shot> ...] [--dark] [--json <file>] [--pictures <folder>]
//        without a shot the ten views of the plan; a shot is written as for shoot.js, with :3d-twin for the live twin
//   node names.js proof <state> [<shot>]     plants one fault of each kind and says which ones were found
//
// The exit code is 1 when there is a hit. A view where a selector finds nothing is a hit too: "0 hits in 0 names" proves nothing.
//
// The shapes are the painted ones: for the drawing the browser is asked point by point (isPointInFill), a line is its real
// path with its real width. For the live twin the file that the browser gets has two more functions at its end (READ), which
// give the corners of the bodies and the lines of the scene as px of the window.
const fs = require('fs'), path = require('path');
const { open, dress, go } = require('./shoot.js');
const { WHERE: PAGE, look, drawn, picture } = require('./measure.js');

// the only place with selectors and ids
const WHERE = {
    flat: {
        scene: '.rm-scene', names: '.rm-room .mt-node', id: 'node',
        // the drawing: a group for each part, a group for each line with the painted path in it
        parts: '.rm-scene .rs-part[data-part]', lines: '.rm-scene .rs-rail[data-e]', band: '.rs-band',
        // light and shade on the floor are no part of the thing
        soft: '.rs-shade, .rs-seat, .rs-spill',
        leads: '.rm-leads > *', sign: '.rm-sign', pole: '.rm-sign::after'
    },
    twin: {
        scene: '#mt-twin-stage', names: '#mt-twin-labels [data-part]', id: 'part',
        leads: '#mt-twin-stage svg line', sign: '.mt-twin-sign', pole: '.mt-twin-sign::after'
    },
    // where a part that is not drawn may stand by name
    places: [['the visit line', '.rm-visit'], ['the list under the picture', '.rm-out'], ['the parts list of the phone', '.rm-parts']],
    // the row that may say how busy the PC is; every other place has to say the same number
    admin: '[data-node="admin"], [data-part="admin"]'
};
const PARTS = { tablets: 'Tablet', admin: 'Admin server', kiosk: 'Kiosk server', database: 'Database', archive: 'Archive', email: 'Email', tree: 'Tree wall', pledge: 'Pledgeboard' };
const EXTRA = { ai: 'Local AI', pc: 'Server PC' };
// these stand on the plate of the server PC, so their names may lie on it, but not across its edge
const ON_PLATE = ['admin', 'kiosk', 'database', 'archive', 'ai'];
const LINES = { ia: 'Local AI to Admin server', ae: 'Admin server to Email', ta: 'Tablets to Admin server', ad: 'Admin server to Database', da: 'Database to Archive', dt: 'Database to Tree wall', dp: 'Database to Pledgeboard', kt: 'Kiosk server to Tree wall', kp: 'Kiosk server to Pledgeboard' };
// the ids of the live twin against those of the page
const TWIN_ID = { db: 'database', hw: 'pc', t1: 'tablets', t2: 'tablets', t3: 'tablets' };
const VIEWS = ['1920x1080', '1440x900', '1366x768', '1280x720', '1024x700', '960x600', '390x844', '1440x900::zoom1.25', '1440x900::zoom1.5', '1440x900::zoom2'];
const AIR = 1;    // px that two things may share

// at the end of maintenanceTwin.js: only reading, in px of the stage. When the scene is built in another way they give null
const READ = `
export function namesLines() {
    try {
        const out = [];
        for (const k in LINKS) for (const [m, cut] of [[RAILS[k], false], [CUTS[k], true]]) {
            if (!m || !m.visible || m.material.opacity < 0.1) continue;
            const a = m.geometry.attributes.position, end = Math.min(a.count, m.geometry.drawRange.start + m.geometry.drawRange.count), pts = [];
            m.updateWorldMatrix(true, false);
            for (let i = 0; i + 2 < end; i += 6) {
                const p = [0, 1, 2].map((n) => toPx(new THREE.Vector3().fromBufferAttribute(a, i + n).applyMatrix4(m.matrixWorld)));
                const c = [(p[0][0] + p[1][0]) / 2, (p[0][1] + p[1][1]) / 2], along = [p[2][0] - p[0][0], p[2][1] - p[0][1]], len = Math.hypot(...along) || 1;
                const half = Math.abs((p[1][0] - p[0][0]) * along[1] - (p[1][1] - p[0][1]) * along[0]) / len / 2;
                for (let s = 0; s < 1; s += Math.min(1, 1 / len)) pts.push([c[0] + along[0] * s, c[1] + along[1] * s, half]);
            }
            if (pts.length) out.push({ id: k, dashed: cut, pts });
        }
        return out;
    } catch { return null; }
}
export function namesBodies() {
    try {
        const out = {};
        for (const [id, p] of Object.entries(PARTS)) {
            if (!p.g.visible) continue;
            const pts = [];
            p.g.updateWorldMatrix(true, true);
            p.g.traverseVisible((o) => {
                const m = Array.isArray(o.material) ? o.material[0] : o.material, a = o.geometry && o.geometry.attributes.position;
                // light and shade on the floor are thin and clear
                if (!a || !m || (m.transparent && m.opacity < 0.5)) return;
                for (let i = 0; i < a.count; i++) pts.push(toPx(new THREE.Vector3().fromBufferAttribute(a, i).applyMatrix4(o.matrixWorld)).slice(0, 2));
            });
            pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
            const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
            const half = (list) => { const h = []; for (const q of list) { while (h.length > 1 && cross(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); } h.pop(); return h; };
            if (pts.length) out[id] = [...half(pts), ...half(pts.reverse())];
        }
        return out;
    } catch { return null; }
}
`;

// ---------------------------------------------------------------- in the page

// words: the texts that measure.js found, because the title and the answer may not lie on the picture either
function scan({ W, T, twin, words, NAMES, ON_PLATE, LINES, TWIN_ID, AIR, below }) {
    const q = (s, r) => (r || document).querySelector(s), qa = (s, r) => [...(r || document).querySelectorAll(s)];
    const op = (e) => { let o = 1; for (let p = e; p; p = p.parentElement) o *= parseFloat(getComputedStyle(p).opacity); return o; };
    const seen = (e) => e.checkVisibility({ visibilityProperty: true }) && op(e) > 0.08;
    const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom }), wide = (b) => b.r - b.l > 0.5 && b.b - b.t > 0.5;
    const both = (a, b) => ({ l: Math.min(a.l, b.l), t: Math.min(a.t, b.t), r: Math.max(a.r, b.r), b: Math.max(a.b, b.b) });
    const meet = (a, b) => [Math.min(a.r, b.r) - Math.max(a.l, b.l), Math.min(a.b, b.b) - Math.max(a.t, b.t)];
    const px = (v) => Math.round(v * 10) / 10, hits = [], hit = (kind, text) => { if (!hits.some((h) => h.kind === kind && h.text === text)) hits.push({ kind, text }); };
    const at = (id) => TWIN_ID[id] || id, name = (id) => NAMES[id] || id, title = (k) => 'line ' + (LINES[k] || k.replace(/([A-Z])/, ' to $1').toLowerCase());

    const stage = qa(T.scene).find((e) => e.checkVisibility() && e.getBoundingClientRect().height > 1);
    if (!stage) return { picture: false, hits, names: 0, parts: 0, lines: 0, dashed: 0, drawnIds: [], named: {}, cannot: [] };
    const S = box(stage.getBoundingClientRect()), cannot = [];

    // ---- the names. With a plate behind it the plate counts, else the letters and the sign
    const ghost = (e, side) => { const g = (window.__drawn || new Map()).get(e), v = g && g[side], r = e.getBoundingClientRect(); return v ? { l: r.left + v.l, t: r.top + v.t, r: r.left + v.r, b: r.top + v.b } : null; };
    const inside = (e) => {
        let b = null;
        const add = (r) => { if (r && wide(r)) b = b ? both(b, r) : r; }, range = document.createRange();
        for (const x of [e, ...e.querySelectorAll('*')]) {
            if (x.closest('svg') && x.tagName !== 'svg') continue;
            const s = getComputedStyle(x);
            if (!x.checkVisibility({ visibilityProperty: true }) || /inset\((50|100)%/.test(s.clipPath) || /rect\(0/.test(s.clip) || x.getBoundingClientRect().width < 2) continue;
            for (const c of x.childNodes) if (c.nodeType === 3 && c.data.trim()) { range.selectNodeContents(c); for (const r of range.getClientRects()) add(box(r)); }
            if (/^(I|IMG|svg)$/.test(x.tagName)) add(box(x.getBoundingClientRect()));
            add(ghost(x, '::before')); add(ghost(x, '::after'));
        }
        return b;
    };
    const names = [];
    for (const e of qa(T.names)) {
        if (!seen(e)) continue;
        const bg = getComputedStyle(e).backgroundColor, plate = !/rgba\(.*, 0(\.0\d*)?\)|transparent/.test(bg), b = plate ? box(e.getBoundingClientRect()) : inside(e);
        if (!b || !wide(b)) continue;
        const id = at(e.dataset[T.id]), said = (e.innerText || e.textContent).replace(/\s+/g, ' ').trim();
        names.push({ id, own: true, text: 'name ' + (id === 'tablets' && twin ? (/Tablet \d/.exec(said) || ['Tablets'])[0] : name(id)), said, b });
    }
    for (const w of words) for (const b of w.boxes) if (meet(b, S).every((v) => v > 1)) names.push({ id: '', text: `text "${w.text.slice(0, 40)}"`, b });

    // ---- the parts: pts is the outline, on(x, y) says if a painted shape is there
    const parts = [];
    if (twin) {
        const bodies = mt.twin && mt.twin.namesBodies && mt.twin.namesBodies();
        if (!bodies) cannot.push('the parts of the live twin');
        const together = {};
        for (const [id, hull] of Object.entries(bodies || {})) {
            const list = hull.map(([x, y]) => [x + S.l, y + S.t]), pts = [];
            list.forEach((a, i) => { const b = list[(i + 1) % list.length], n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 3)); for (let k = 0; k < n; k++) pts.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]); });
            const on = (x, y) => { let c = false; for (let i = 0, j = list.length - 1; i < list.length; j = i++) if ((list[i][1] > y) !== (list[j][1] > y) && x < (list[j][0] - list[i][0]) * (y - list[i][1]) / (list[j][1] - list[i][1]) + list[i][0]) c = !c; return c; };
            (together[at(id)] = together[at(id)] || []).push({ pts, on });
        }
        for (const [id, l] of Object.entries(together)) parts.push({ id, pts: l.flatMap((p) => p.pts), on: (x, y) => l.some((p) => p.on(x, y)) });
    } else for (const g of qa(T.parts)) {
        if (!seen(g)) continue;
        const shapes = [], pts = [];
        for (const s of g.querySelectorAll('path, rect, circle, ellipse, polygon, image')) {
            if (s.closest(T.soft) || s.closest('defs, clipPath, mask') || !seen(s)) continue;
            const c = getComputedStyle(s), full = s.tagName === 'image' || c.fill !== 'none', line = c.stroke !== 'none' && parseFloat(c.strokeWidth) > 0;
            if (!full && !line) continue;
            const m = s.getScreenCTM(), r = box(s.getBoundingClientRect());
            if (!m || !(r.r - r.l + r.b - r.t > 0)) continue;
            shapes.push({ s, r, back: m.inverse(), full, image: s.tagName === 'image' });
            if (s.tagName === 'image') pts.push([r.l, r.t], [r.r, r.t], [r.l, r.b], [r.r, r.b]);
            else { const len = s.getTotalLength(), n = Math.min(240, Math.max(4, Math.ceil(len * Math.hypot(m.a, m.b) / 3))); for (let i = 0; i <= n; i++) { const p = s.getPointAtLength(len * i / n).matrixTransform(m); pts.push([p.x, p.y]); } }
        }
        if (!shapes.length) continue;
        const on = (x, y) => shapes.some((o) => x >= o.r.l && x <= o.r.r && y >= o.r.t && y <= o.r.b && (o.image || (o.full && o.s.isPointInFill(new DOMPoint(x, y).matrixTransform(o.back)))));
        parts.push({ id: at(g.dataset.part), pts, on });
    }
    for (const p of parts) { let l = 1e9, t = 1e9, r = -1e9, b = -1e9; for (const [x, y] of p.pts) { l = Math.min(l, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y); } p.b = { l, t, r, b }; }
    // a part that lies wholly outside of the picture is not drawn
    const live = parts.filter((p) => meet(p.b, S).every((v) => v > 0)), plate = live.find((p) => p.id === 'pc');

    // ---- the lines, each as points 1 px apart with half of their width
    const lines = [];
    if (twin) {
        const list = mt.twin && mt.twin.namesLines && mt.twin.namesLines();
        if (!list) cannot.push('the lines of the live twin');
        for (const l of list || []) lines.push({ ...l, pts: l.pts.map(([x, y, h]) => [x + S.l, y + S.t, h]) });
    } else for (const g of qa(T.lines)) for (const p of g.querySelectorAll(T.band)) {
        if (!seen(p)) continue;
        const c = getComputedStyle(p), m = p.getScreenCTM(), k = Math.hypot(m.a, m.b), len = p.getTotalLength(), n = Math.max(2, Math.ceil(len * k));
        const half = parseFloat(c.strokeWidth) * (c.vectorEffect === 'non-scaling-stroke' ? 1 : k) / 2, pts = [];
        for (let i = 0; i <= n; i++) { const o = p.getPointAtLength(len * i / n).matrixTransform(m); pts.push([o.x, o.y, half]); }
        lines.push({ id: g.dataset.e, dashed: c.strokeDasharray !== 'none', pts });
    }
    // a line runs behind the parts, so what lies under one of them is not seen
    const bare = (x, y) => !live.some((p) => p.id !== 'pc' && p.on(x, y));
    for (const l of lines) l.pts = l.pts.filter(([x, y]) => x > S.l && x < S.r && y > S.t && y < S.b);
    // one line can be drawn in several pieces
    const ways = [];
    for (const l of lines) { const w = ways.find((x) => x.id === l.id && x.dashed === l.dashed); if (w) w.pts = w.pts.concat(l.pts); else ways.push({ ...l }); }
    const covers = (b, l) => l.pts.filter(([x, y, h]) => { const e = h - AIR; return x > b.l - e && x < b.r + e && y > b.t - e && y < b.b + e && bare(x, y); }).length;

    // ---- 1. names against parts, lines, the sign and each other
    const signs = qa(T.sign).filter(seen).map((e) => ({ plate: box(e.getBoundingClientRect()), pole: ghost(e, '::after') })).filter((s) => wide(s.plate));
    // a sign belongs to the part its pole stands on. The name of that part stands beside the sign, so the sign is a piece of the part
    for (const s of signs) { const o = s.pole || s.plate, x = (o.l + o.r) / 2, far = (p) => Math.min(...p.pts.map((v) => Math.hypot(v[0] - x, v[1] - o.b))); s.of = (live.filter((p) => p.id !== 'pc').map((p) => [p.on(x, o.b) ? 0 : far(p), p.id]).sort((a, b) => a[0] - b[0])[0] || [])[1]; }
    for (const a of names) {
        const b = { l: a.b.l + AIR, t: a.b.t + AIR, r: a.b.r - AIR, b: a.b.b - AIR };
        for (const p of live) {
            if (p.id === a.id || !meet(b, p.b).every((v) => v > 0)) continue;
            let n = 0, all = 0;
            const sx = Math.max(1, (b.r - b.l) / Math.ceil((b.r - b.l) / 2)), sy = Math.max(1, (b.b - b.t) / Math.ceil((b.b - b.t) / 2));
            for (let x = b.l; x <= b.r + 0.01; x += sx) for (let y = b.t; y <= b.b + 0.01; y += sy) { all++; if (p.on(x, y)) n++; }
            if (!n) continue;
            if (p.id === 'pc') { if (ON_PLATE.includes(a.id) ? n < all : a.own) hit('name on a part', `${a.text} ${ON_PLATE.includes(a.id) ? 'across the edge of' : 'on'} the plate of the server PC (${Math.round(n / all * 100)} % of it)`); else if (!a.own) hit('text on a part', `${a.text} on the plate of the server PC (${Math.round(n / all * 100)} %)`); }
            else hit(a.own ? 'name on a part' : 'text on a part', `${a.text} on ${name(p.id)} (${Math.max(1, Math.round(n / all * 100))} %)`);
        }
        for (const l of ways) { const n = covers(a.b, l); if (n > 1) hit(a.own ? 'name on a line' : 'text on a line', `${a.text} on the ${l.dashed ? 'dashed ' : ''}${title(l.id)} (${n} px of it)`); }
        for (const s of signs) for (const [k, o] of [['plate', s.plate], ['pole', s.pole]]) { const m = o && meet(a.b, o); if (m && m.every((v) => v > AIR)) hit('name on the sign', `${a.text} on the ${k} of the fault sign (${m.map(px).join(' x ')} px)`); }
        if (a.own) for (const o of names.slice(names.indexOf(a) + 1)) { const m = meet(a.b, o.b); if (m.every((v) => v > AIR)) hit('name on a name', `${a.text} on ${o.text} (${m.map(px).join(' x ')} px)`); }
    }
    // ---- 2. the sign against the dashed lines
    for (const s of signs) for (const l of ways) if (l.dashed) { const n = covers(s.plate, l); if (n > 1) hit('sign on a line', `the plate of the fault sign on the dashed ${title(l.id)} (${n} px of it)`); }
    // a line from a name to its part is what the plan does not want any more
    const leads = qa(T.leads).filter((e) => seen(e) && e.getBoundingClientRect().width + e.getBoundingClientRect().height > 2);
    for (const e of leads) hit('leader line', 'a line leads from a name to its part' + (leads.length > 1 ? ' (' + leads.length + ' times)' : ''));

    // ---- 3. nothing cut
    const over = (b, e, high) => [['left', e.l - b.l], ['right', b.r - e.r], ...(high ? [['top', e.t - b.t], ['bottom', b.b - e.b]] : [])].filter(([, v]) => v > AIR).map(([k, v]) => `${px(v)} px at the ${k}`);
    const win = { l: 0, t: 0, r: W, b: innerHeight }, whole = {};
    for (const p of live) {
        const c = over(p.b, S, true), w = over(p.b, win, false);
        whole[p.id] = !c.length && !w.length;
        if (c.length) hit('cut by the picture', `${p.id === 'pc' ? 'the plate of the server PC' : name(p.id)}: ${c.join(', ')}`);
        if (w.length) hit('cut by the window', `${name(p.id)}: ${w.join(', ')}`);
    }
    for (const a of names) if (a.own) {
        const c = over(a.b, S, true), w = over(a.b, win, false);
        if (c.length) hit('cut by the picture', `${a.text}: ${c.join(', ')}`);
        if (w.length) hit('cut by the window', `${a.text}: ${w.join(', ')}`);
    }

    // ---- 4. every name nearest to its own part
    const away = (b, p) => { let d = 1e9; for (const [x, y] of p.pts) d = Math.min(d, Math.hypot(Math.max(0, b.l - x, x - b.r), Math.max(0, b.t - y, y - b.b))); return d; };
    const named = {};
    for (const a of names) if (a.own) {
        const own = live.find((p) => p.id === a.id);
        if (!own) { hit('name without its part', `${a.text} stands in the picture, the part does not`); continue; }
        const d = Math.min(away(a.b, own), ...signs.filter((s) => s.of === a.id).map((s) => Math.hypot(...meet(a.b, s.plate).map((v) => Math.max(0, -v))))), next = live.filter((p) => p !== own && (p !== plate || !ON_PLATE.includes(a.id)) && a.id !== 'pc').map((p) => [away(a.b, p), p.id]).sort((x, y) => x[0] - y[0])[0];
        const near = !next || d < next[0];
        named[a.id] = named[a.id] || near;
        if (!near) hit('name nearer to another part', `${a.text}: ${px(d)} px from its part, ${px(next[0])} px from ${name(next[1])}`);
        else if (!a.said.includes(a.id === 'tablets' ? 'Tablet' : name(a.id))) hit('name without its words', `${a.text}: only "${a.said.slice(0, 30)}"`);
    }
    return { picture: true, scene: S, hits, names: names.filter((a) => a.own).length, texts: names.filter((a) => !a.own).length, parts: live.length, lines: new Set(lines.filter((l) => l.pts.length).map((l) => l.id)).size, dashed: new Set(lines.filter((l) => l.dashed && l.pts.length).map((l) => l.id)).size,
        signs: signs.length, drawnIds: live.map((p) => p.id), whole, named, cannot };
}

// where a name stands outside of the picture, and every reading of the PC on the page
function read({ places, admin, NAMES }) {
    const op = (e) => { let o = 1; for (let p = e; p; p = p.parentElement) o *= parseFloat(getComputedStyle(p).opacity); return o; };
    const seen = (e) => e.checkVisibility({ visibilityProperty: true }) && op(e) > 0.08 && e.getBoundingClientRect().height > 0;
    const made = (e, side) => [...getComputedStyle(e, side).content.split(/" \/ "/)[0].matchAll(/"((?:[^"\\]|\\.)*)"/g)].map((m) => m[1]).join('');
    // every word of an element in the order of the page, also those the stylesheet writes and those for a screen reader
    const all = (root, list = []) => {
        const tell = (e, t) => { if (t && t.trim()) list.push([e, t.trim().replace(/\s+/g, ' ')]); };
        (function walk(e) {
            if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|IFRAME)$/i.test(e.tagName) || (getComputedStyle(e).display !== 'contents' && !e.checkVisibility({ visibilityProperty: true }))) return;
            tell(e, made(e, '::before'));
            for (const c of e.childNodes) if (c.nodeType === 3) tell(e, c.data); else if (c.nodeType === 1) walk(c);
            tell(e, made(e, '::after'));
        })(root);
        return list;
    };
    const name = (e) => { const own = (x) => (x.id ? '#' + x.id : x.tagName.toLowerCase() + [...x.classList].slice(0, 2).map((c) => '.' + c).join('')), up = e.id ? null : e.closest('[id]'); return (up ? '#' + up.id + ' ' : '') + own(e); };
    const stands = {}, found = {};
    for (const [where, sel] of places) for (const e of document.querySelectorAll(sel)) if (seen(e)) { found[where] = true; const said = all(e).map(([, t]) => t).join(' '); for (const [id, n] of Object.entries(NAMES)) if (said.includes(n)) (stands[id] = stands[id] || []).includes(where) || stands[id].push(where); }
    const readings = [], page = document.querySelector('.page.active') || document.body;
    // the words in one row, and which element each of them belongs to
    const rows = [all(page)];
    for (const e of page.querySelectorAll('[aria-label], [title], [aria-valuetext]')) if (seen(e)) rows.push(['aria-label', 'title', 'aria-valuetext'].filter((k) => e.getAttribute(k)).map((k) => [e, e.getAttribute(k)]));
    rows.forEach((list, i) => {
        let text = ''; const spot = [];
        for (const [e, t] of list) { spot.push([text.length, e]); text += t + (i ? ' | ' : ' '); }
        // "the disk is 90% full" is a limit in a sentence and no reading
        for (const m of text.matchAll(/\b(CPU|Memory|Disk)\b(?: load| use)?[\s:,]*(?:is at |at )?(\d{1,3}) ?%(?! full)/gi)) { const e = spot.filter(([p]) => p <= m.index).pop()[1]; readings.push({ what: m[1].toLowerCase(), value: +m[2], where: name(e) + (i ? ' (label)' : '') }); }
    });
    const load = [];
    const rowsOf = [...document.querySelectorAll(admin)].filter(seen).concat(places.flatMap(([, s]) => [...document.querySelectorAll(s)]).filter(seen).flatMap((l) => [...l.querySelectorAll('li, button, [role="listitem"]')].filter((e) => seen(e) && e.textContent.includes('Admin server'))));
    for (const e of new Set(rowsOf)) { const said = all(e).map(([, t]) => t).join(' ') + ' ' + (e.getAttribute('aria-label') || '') + ' ' + (e.title || ''); if (/\bCPU\b|\bmemory\b|\d ?%/i.test(said)) load.push(name(e) + ': "' + said.trim().slice(0, 80) + '"'); }
    return { stands, found, readings, load, admins: new Set(rowsOf).size };
}

// ---------------------------------------------------------------- one view

async function start(shot) {
    const [size, theme, extra = ''] = shot, [w, h] = size.split('x').map(Number), zoom = Number((/^zoom([\d.]+)/.exec(extra) || [])[1] || 1), three = extra.startsWith('3d');
    const W = Math.round(w / zoom), H = Math.round(h / zoom), { browser, page } = await open({ width: W, height: H, theme, scale: zoom, three, phone: w < 500 });
    try {
        if (three) {
            const file = [process.env.LOOK_DIR, __dirname].filter(Boolean).map((d) => path.join(d, 'maintenanceTwin.js')).find((f) => fs.existsSync(f));
            await page.route('**/admin/js/twin/maintenanceTwin.js*', (r) => r.fulfill({ contentType: 'text/javascript', body: fs.readFileSync(file, 'utf8') + READ }));
        }
        await go(page, 'maintenance');
        await dress(page);
        if (three) {
            await page.evaluate(() => mtSetView('twin'));
            await page.waitForFunction(() => mt.twin || mt.twinDead, null, { timeout: 60000 });
            await page.waitForTimeout(2500);
        }
        await page.waitForTimeout(1500);
        // a camera on its way is not the picture
        await page.waitForFunction(() => !document.getAnimations().some((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations !== Infinity), null, { timeout: 4000 }).catch(() => {});
        return { browser, page, W, H, three };
    } catch (e) { await browser.close(); throw e; }
}

async function view({ page, W, H, three }, keep) {
    const T = three ? WHERE.twin : WHERE.flat, L = PAGE.look, NAMES = { ...PARTS, ...EXTRA }, hits = [], add = (kind, text) => { if (!hits.some((h) => h.kind === kind && h.text === text)) hits.push({ kind, text }); };
    await page.evaluate(() => { window.__seen = new WeakSet(); });
    await drawn(page, { marks: [...L.marks, T.pole, '.rm-room .mt-node::before', '.rm-room .mt-node::after', '#mt-twin-labels *::before', '#mt-twin-labels *::after'] });
    const seen = await page.evaluate(look, { W: L, winW: W, first: true });
    if (keep) await picture(page, keep);
    const where = (sel) => page.evaluate((s) => { const e = [...document.querySelectorAll(s)].find((x) => x.checkVisibility() && x.getBoundingClientRect().height > 1), r = e && e.getBoundingClientRect(); return r && { t: r.top, b: r.bottom }; }, sel);
    const box = await where(T.scene), told = await page.evaluate(read, { places: WHERE.places, admin: WHERE.admin, NAMES: PARTS });
    if (box && box.t < H - 1 && box.b > H + 1) add('picture cut by the window', `${Math.round(H - box.t)} of ${Math.round(box.b - box.t)} px of the picture stand on the first screen`);
    let words = seen.texts;
    if (box && box.b > H + 1) {
        // the rest is judged with the picture in the window
        await page.evaluate((s) => [...document.querySelectorAll(s)].find((x) => x.checkVisibility()).scrollIntoView({ block: 'center', behavior: 'instant' }), T.scene);
        await page.waitForTimeout(250);
        await page.evaluate(() => { window.__seen = new WeakSet(); });
        words = (await page.evaluate(look, { W: L, winW: W, first: false })).texts;
    }
    const got = await page.evaluate(scan, { W, T, twin: three, words: words.filter((t) => !t.name).map((t) => ({ text: t.text, boxes: t.boxes })), NAMES, ON_PLATE, LINES, TWIN_ID, AIR });
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    for (const h of got.hits) add(h.kind, h.text);

    // 4. drawn with a name, or not drawn and named somewhere
    const parts = {}, must = { ...PARTS, ...(got.drawnIds.includes('ai') ? { ai: EXTRA.ai } : {}) };
    for (const [id, n] of Object.entries(must)) {
        const label = id === 'tablets' ? 'Tablets' : n, at = told.stands[id] || [], is = got.drawnIds.includes(id);
        parts[label] = is ? (got.named[id] ? 'picture' : 'drawn without its name') + (at.length ? ', ' + at.join(', ') : '') : at.join(', ') || 'nowhere';
        if (is && got.named[id] === undefined) add('part without a name', `${label} is drawn, its name is not in the picture` + (at.length ? ` (it stands in ${at.join(' and ')})` : ''));
        if (!is && !at.length) add('part nowhere', `${label} is not drawn and stands in no list`);
    }
    // 5. the words of the first screen
    for (const [a, b] of seen.cross) add('text on a text', `${a} with ${b}`);
    for (const t of seen.texts) {
        if (t.bad.length) add('text cut', `"${t.text}" ${t.sel}: ${t.bad.join('; ')}`);
        if (t.edge) add('text cut', `"${t.text}" ${t.sel}: by the lower edge of the window`);
        if (t.cover && t.coverSure) add('text covered', `"${t.text}" ${t.sel}: by ${t.coverBy}`);
    }
    // 7. one number for one thing
    for (const k of ['cpu', 'memory', 'disk']) {
        const l = told.readings.filter((r) => r.what === k);
        if (new Set(l.map((r) => r.value)).size > 1) add('two readings', `${k === 'cpu' ? 'CPU' : k[0].toUpperCase() + k.slice(1)}: ${l.map((r) => r.value + ' % in ' + r.where).join(', ')}`);
    }
    for (const l of told.load) add('load at Admin server', l);
    // a selector that finds nothing would look like a page without a fault
    if (got.picture) for (const [k, v] of [['names', got.names], ['parts', got.parts], ['lines', got.lines]]) if (!v && !got.cannot.some((c) => c.includes(k)) && !(k === 'names' && hits.some((h) => h.kind === 'part without a name'))) add('NOTHING FOUND', `no ${k} in a picture that is there`);
    if (!seen.texts.length) add('NOTHING FOUND', 'no text on the page');
    if (!told.readings.length) add('NOTHING FOUND', 'no reading of the PC on the page');
    return { picture: got.picture ? (box.t >= H - 1 ? 'below the first screen' : 'on the first screen') : 'none', names: got.names, parts: got.parts, lines: got.lines, dashed: got.dashed, signs: got.signs || 0, texts: seen.texts.length, readings: told.readings.length, places: Object.keys(told.found), where: parts, cannot: got.cannot, hits };
}

function show(label, r) {
    console.log(`${label.padEnd(26)} ${String(r.names).padStart(2)} names, ${r.parts} parts, ${r.lines} lines (${r.dashed} dashed), ${r.signs} fault sign${r.signs === 1 ? '' : 's'}, ${r.texts} texts, ${r.readings} readings, picture ${r.picture}: ${r.hits.length ? r.hits.length + ' HITS' : 'no hit'}`);
    for (const h of r.hits) console.log(`    ${h.kind}: ${h.text}`);
    const by = {};
    for (const [n, w] of Object.entries(r.where)) (by[w] = by[w] || []).push(n);
    console.log('    where they stand: ' + Object.entries(by).map(([w, l]) => `${w}: ${l.join(', ')}`).join('; '));
    if (r.cannot.length) console.log('    CANNOT BE READ: ' + r.cannot.join(', '));
}

// ---------------------------------------------------------------- the proof that it finds what is wrong

async function proof(shot) {
    const s = await start(shot), T = s.three ? WHERE.twin : WHERE.flat, { page } = s;
    try {
        const before = await view(s), had = new Set(before.hits.map((h) => h.kind + h.text)), rows = [];
        // each fault is planted with the style of one element and taken away again
        const plant = async (say, kinds, fn) => {
            const what = await page.evaluate(fn, { T, three: s.three });
            if (!what) { rows.push([say, null, 'could not be planted here']); return; }
            const now = await view(s), fresh = now.hits.filter((h) => !had.has(h.kind + h.text) && kinds.includes(h.kind));
            await page.evaluate(() => { window.__undo(); });
            rows.push([say + ': ' + what, fresh.length > 0, fresh.map((h) => h.kind + ': ' + h.text).slice(0, 2).join(' | ') || 'NOT FOUND']);
        };
        await page.evaluate(() => {
            window.__was = [];
            window.__set = (e, k, v) => { window.__was.push([e, k, e.style.getPropertyValue(k)]); e.style.setProperty(k, v, 'important'); };
            window.__undo = () => { for (const [e, k, v] of window.__was.reverse()) if (v) e.style.setProperty(k, v); else e.style.removeProperty(k); window.__was = []; };
            window.__names = (T) => [...document.querySelectorAll(T.names)].filter((e) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && e.getBoundingClientRect().width > 4);
            // moves an element so that its middle lies on a point. What the page does with "transform" stays
            window.__to = (e, x, y) => { const r = e.getBoundingClientRect(), now = getComputedStyle(e).translate.split(' ').map(parseFloat).map((v) => v || 0); window.__set(e, 'transition', 'none'); window.__set(e, 'translate', `${now[0] + x - (r.left + r.right) / 2}px ${(now[1] || 0) + y - (r.top + r.bottom) / 2}px`); };
            // the middle of the longest line that is really seen
            window.__mid = (T, three, dashed) => {
                if (three) { const s = document.querySelector(T.scene).getBoundingClientRect(), l = (mt.twin.namesLines() || []).filter((v) => !dashed || v.dashed).sort((a, b) => b.pts.length - a.pts.length)[0], p = l && l.pts[l.pts.length >> 1]; return p && [p[0] + s.left, p[1] + s.top, l.id]; }
                const list = [...document.querySelectorAll(T.lines)].filter((g) => g.checkVisibility({ opacityProperty: true })).flatMap((g) => [...g.querySelectorAll(T.band)].map((p) => [g.dataset.e, p])).filter(([, p]) => p.checkVisibility() && (!dashed || getComputedStyle(p).strokeDasharray !== 'none'));
                const s = document.querySelector(T.scene).getBoundingClientRect();
                for (const [id, p] of list.sort((a, b) => b[1].getTotalLength() - a[1].getTotalLength())) for (const f of [0.5, 0.35, 0.65, 0.2, 0.8]) { const o = p.getPointAtLength(p.getTotalLength() * f).matrixTransform(p.getScreenCTM()); if (o.x > s.left + 70 && o.x < s.right - 70 && o.y > s.top + 20 && o.y < s.bottom - 20) return [o.x, o.y, id]; }
                return null;
            };
        });
        await plant('a name moved onto a line', ['name on a line'], ({ T, three }) => { const e = __names(T)[0], p = __mid(T, three); if (!e || !p) return null; __to(e, p[0], p[1]); return (e.dataset.node || e.dataset.part) + ' on ' + p[2]; });
        await plant('two names on each other', ['name on a name'], ({ T }) => { const [a, b] = __names(T); if (!b) return null; const r = b.getBoundingClientRect(); __to(a, (r.left + r.right) / 2 + 6, (r.top + r.bottom) / 2 + 4); return (a.dataset.node || a.dataset.part) + ' on ' + (b.dataset.node || b.dataset.part); });
        await plant('a name moved onto a part', ['name on a part'], ({ T, three }) => { const e = __names(T).find((x) => !/pc|hw|kiosk/.test(x.dataset.node || x.dataset.part)); if (!e) return null; let r; if (three) { const s = document.querySelector(T.scene).getBoundingClientRect(), h = mt.twin.namesBodies().kiosk, m = (i) => (Math.min(...h.map((p) => p[i])) + Math.max(...h.map((p) => p[i]))) / 2; r = [m(0) + s.left, m(1) + s.top]; } else { const g = [...document.querySelectorAll(T.parts)].find((x) => x.dataset.part === 'kiosk' && x.checkVisibility({ opacityProperty: true }) && x.getBoundingClientRect().width > 4); if (!g) return null; const b = g.getBoundingClientRect(); r = [(b.left + b.right) / 2, (b.top + b.bottom) / 2]; } __to(e, ...r); return (e.dataset.node || e.dataset.part) + ' on kiosk'; });
        await plant('a name over the edge of the picture', ['cut by the picture'], ({ T }) => { const e = __names(T)[0], s = document.querySelector(T.scene).getBoundingClientRect(); __to(e, s.left + 10, s.top + s.height / 2); return e.dataset.node || e.dataset.part; });
        await plant('a name taken away', ['part without a name'], ({ T }) => { const e = __names(T).find((x) => !/pc|hw|^t\d/.test(x.dataset.node || x.dataset.part)); __set(e, 'visibility', 'hidden'); return e.dataset.node || e.dataset.part; });
        if (!s.three) {
            await plant('a part cut by the edge', ['cut by the picture'], ({ T }) => { const g = [...document.querySelectorAll(T.parts)].filter((e) => e.checkVisibility({ opacityProperty: true }) && e.dataset.part !== 'pc').pop(), s = document.querySelector(T.scene).getBoundingClientRect(), b = g.getBoundingClientRect(), k = g.getScreenCTM().a; __set(g, 'translate', `0px ${(s.bottom - b.bottom + b.height * 0.4) / k}px`); return g.dataset.part; });
            await plant('the plate of the sign on a dashed line', ['sign on a line'], ({ T, three }) => { const e = [...document.querySelectorAll(T.sign)].find((x) => x.checkVisibility()), p = __mid(T, three, true); if (!e || !p) return null; __to(e, p[0], p[1]); return 'sign on ' + p[2]; });
            await plant('the picture pushed over the lower edge', ['picture cut by the window'], ({ T }) => { const e = document.querySelector(T.scene), r = e.getBoundingClientRect(); __set(e, 'translate', `0px ${innerHeight - r.bottom + r.height * 0.3}px`); return 'a third of it'; });
        }
        await plant('two texts on each other', ['text on a text'], () => { const a = document.querySelector('.rm-room h2'), b = document.querySelector('#mt-verdict'); if (!a || !b) return null; const r = b.getBoundingClientRect(); __to(a, (r.left + r.right) / 2, r.top + 14); return 'title on the answer'; });
        await plant('a text cut by its box', ['text cut'], () => { const a = document.querySelector('.rm-room h2'); if (!a) return null; __set(a, 'width', '120px'); __set(a, 'white-space', 'nowrap'); __set(a, 'overflow', 'hidden'); return 'the title'; });
        await plant('another number for the CPU', ['two readings'], () => { const e = document.querySelector('.rm-room h2'); const i = document.createElement('i'); i.textContent = ' CPU 3%'; e.append(i); const u = window.__undo; window.__undo = () => { i.remove(); window.__undo = u; u(); }; return 'CPU 3% in the title'; });
        // the PC is a living one: its numbers move between two looks, and two readings can part or meet by themselves
        const calm = (h) => h.kind + h.text.replace(/\d+(\.\d+)?/g, '#'), old = new Set(before.hits.map(calm)), left = (await view(s)).hits.filter((h) => h.kind !== 'two readings' && !old.has(calm(h)));
        return { before: before.hits.length, rows, clean: !left.length, left };
    } finally { await s.browser.close(); }
}

// ----------------------------------------------------------------

module.exports = { WHERE, view, start, show };
if (require.main === module) (async () => {
    const argv = process.argv.slice(2), opt = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv.splice(i, 2)[1]; }, flag = (n) => { const i = argv.indexOf(n); return i >= 0 && !!argv.splice(i, 1); };
    const json = opt('--json'), keep = opt('--pictures'), dark = flag('--dark'), t0 = Date.now(), test = argv[0] === 'proof' && !!argv.shift(), [state, ...list] = argv;
    // "maintenance:" in front is allowed, so a shot can be copied from the other tools
    const shots = (list.length ? list : test ? ['1440x900'] : VIEWS).map((s) => s.replace(/^maintenance:/, '').split(':')).map(([size, theme, extra]) => [size, theme || (dark ? 'dark' : 'light'), extra || '']);
    const label = ([size, theme, extra]) => [size, theme, extra].filter(Boolean).join(' ');
    if (keep) fs.mkdirSync(keep, { recursive: true });
    if (test) {
        let bad = 0;
        for (const s of shots) {
            const r = await proof(s);
            console.log(`${label(s)}, ${state}: ${r.before} hits before anything was planted`);
            for (const [say, ok, what] of r.rows) { if (ok === false) bad++; console.log(`  ${ok === null ? 'left out' : ok ? 'found   ' : 'MISSED  '}  ${say}  ->  ${what}`); }
            console.log(r.clean ? '  after the last one was taken away: the same hits as before' : '  LEFT OVER: ' + r.left.map((h) => h.kind + ': ' + h.text).join(' | '));
        }
        process.exitCode = bad ? 1 : 0;
        return;
    }
    const out = shots.map(() => null), queue = shots.map((s, i) => i);
    await Promise.all(Array.from({ length: Math.min(4, shots.length) }, async () => {
        for (let i; (i = queue.shift()) !== undefined;) {
            const s = shots[i];
            try {
                const v = await start(s);
                try { out[i] = await view(v, keep && path.join(keep, `names-${state}-${s.filter(Boolean).join('-')}.png`)); } finally { await v.browser.close(); }
            } catch (e) { out[i] = { failed: e.message.split('\n')[0] }; }
        }
    }));
    out.forEach((r, i) => (r.failed ? console.log(label(shots[i]).padEnd(26) + ' FAILED ' + r.failed) : show(label(shots[i]), r)));
    const ok = out.filter((r) => !r.failed), sum = (k) => ok.reduce((a, r) => a + r[k], 0), kinds = {};
    for (const r of ok) for (const h of r.hits) kinds[h.kind] = (kinds[h.kind] || 0) + 1;
    const hits = ok.reduce((a, r) => a + r.hits.length, 0);
    console.log(`\n${state}: ${ok.length} of ${shots.length} views, ${sum('names')} names, ${sum('parts')} parts, ${sum('lines')} lines, ${sum('texts')} texts, ${sum('readings')} readings looked at. ${hits} hits` + (hits ? ' (' + Object.entries(kinds).sort((a, b) => b[1] - a[1]).map(([k, n]) => n + ' ' + k).join(', ') + ')' : '') + `, ${ok.filter((r) => !r.hits.length).length} views without a hit. Took ${Math.round((Date.now() - t0) / 1000)} s.`);
    // the incident of a copy opens some minutes after its start: until then a state with a fault shows the calm page
    const wrong = /^kiosk/.test(state) && ok.length && !sum('signs');
    if (wrong) console.log(`NOT THIS STATE: no view shows a fault sign, so this was not "${state}".`);
    if (json) fs.writeFileSync(json, JSON.stringify(shots.map((s, i) => ({ view: label(s), state, ...out[i] })), null, 1));
    process.exitCode = hits || wrong || ok.length < shots.length ? 1 : 0;
})();
