// Owner: Role 3, Jun Kai.
// Measures a page of a running copy, so nobody has to believe a picture by eye. It changes nothing.
//
//   node measure.js <state> <shot> [<shot> ...] [--today] [--json <file>] [--pictures <folder>]     the shots are written
//        as for shoot.js, --pictures keeps the pictures that were measured
//   node measure.js cost [--json <file>] [--only <page>,<page>] [--pictures <folder>]               the size of the look and the pages it reaches
//
//   Q5  what stands on the first screen of a fault, and how wide the picture of the system really is
//   Q6  the words on the first screen
//   Q7  size and contrast of every text, contrast of the state marks and of the edges of buttons
//   Q8  names over parts, cut text, covered text, sideways scrolling
//   Q9  what is still drawn while nothing happens
//
// It always says how much it looked at: "0 problems in 0 texts" proves nothing.
// What it cannot see: text inside a canvas or an iframe, numbers of ordered lists, letters over a moving picture.
const fs = require('fs'), path = require('path');
const sharp = require('sharp');
const { open, dress, go } = require('./shoot.js');

// the only place with selectors. "today" is the page of the product, "look" the page with look.css and look.js
const WHERE = {
    today: {
        picture: '#mt-map', pictureTwin: '#mt-twin-stage', strip: null, dock: null,
        next: '#mt-fault .mt-go', facts: '#mt-fault .mt-known', time: '#mt-time',
        // the first that holds a text gives its part of the word count; what is in none of them is "page"
        split: [['menu', '#admin-sidebar'], ['header', '.admin-header']],
        // the shapes that say a state, also those that only the stylesheet draws
        marks: ['.mt-step-ic i', '.mt-band-ic', '.mt-status > i', '.mt-fault-tag i', '.mt-flag i'],
        // only the names of the parts, without the title and the answer
        tags: '.mt-node, #mt-twin-labels [data-part]',
        names: '.mt-node strong, .mt-node .mt-n-line, .mt-pc-label, .mt-twin-labels > *', parts: '.mt-node'
    },
    look: {
        picture: '.rm-room', pictureTwin: '.rm-room', strip: '.rm-strip', dock: '.rm-dock',
        next: '#mt-fault .mt-go', facts: '#mt-fault .mt-known', time: '.rm-strip',
        split: [['menu', '#admin-sidebar'], ['header', '.admin-header'], ['line', '.rm-visit'], ['dock', '.rm-dock'], ['room', '.rm-room']],
        marks: ['.room-mark', '.mt-node[data-mark]::before', '.mt-status > i', '.mt-band-ic', '.mt-step-ic', '.mt-row > i', '.mt-step-ic i', '.mt-flag i'],
        // only the names of the parts, without the title and the answer
        tags: '.mt-node, #mt-twin-labels [data-part]',
        names: '.rm-room .mt-node, .rm-sign, .rm-room .mt-title, .rm-room .mt-band, .mt-twin-labels > *', parts: '.mt-node'
    }
};
const LIMIT = { edge: 900, picture: 700, words: { calm: 120, fault: 160 }, px: 12, text: 4.5, large: 3, mark: 3 };

// ---------------------------------------------------------------- in the page

// runs in the browser. Gives back every text that can be seen now, with its boxes in window px, and what is wrong with it
function look({ W, winW, first }) {
    // the browser's tools gave the boxes of what only the stylesheet draws (see drawn), measured from the box of its element
    const made = (e, side) => { const q = (window.__drawn || new Map()).get(e), v = q && q[side]; if (!v) return null; const r = e.getBoundingClientRect(); return { l: r.left + v.l, t: r.top + v.t, r: r.left + v.r, b: r.top + v.b }; };
    const seenEls = window.__seen || (window.__seen = new WeakSet());
    const ctx = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    const H = innerHeight, cache = new Map();
    // any way of writing a colour (color-mix gives "color(srgb ...)") becomes r g b a
    const rgba = (css) => {
        if (!cache.has(css)) {
            ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = '#000'; ctx.fillStyle = css; ctx.fillRect(0, 0, 1, 1);
            const d = ctx.getImageData(0, 0, 1, 1).data;
            cache.set(css, [d[0], d[1], d[2], d[3] / 255]);
        }
        return cache.get(css);
    };
    const styles = new Map(), cs = (e) => styles.get(e) || (styles.set(e, getComputedStyle(e)), styles.get(e));
    const cut = (a, b) => { const l = Math.max(a.l, b.l), t = Math.max(a.t, b.t), r = Math.min(a.r, b.r), m = Math.min(a.b, b.b); return { l, t, r: Math.max(l, r), b: Math.max(t, m) }; };
    const box = (r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom });
    const area = (b) => Math.max(0, b.r - b.l) * Math.max(0, b.b - b.t);
    const name = (e) => {
        const own = (x) => x.id ? '#' + x.id : x.tagName.toLowerCase() + [...x.classList].slice(0, 2).map((c) => '.' + c).join('');
        const up = e.parentElement && !e.id ? e.parentElement.closest('[id]') : null;
        return (up && up !== document.body ? '#' + up.id + ' ' : '') + own(e);
    };
    // opacity of the element with everything around it
    const op = new Map(), opacity = (e) => { if (!e) return 1; if (!op.has(e)) op.set(e, parseFloat(cs(e).opacity) * opacity(e.parentElement)); return op.get(e); };
    // the boxes that really cut an element: an absolute one is not cut by a parent that does not hold it
    const clips = new Map(), holds = (s) => s.transform !== 'none' || s.filter !== 'none' || s.perspective !== 'none' || /paint|strict|content|layout/.test(s.contain) || (s.backdropFilter && s.backdropFilter !== 'none');
    function clipOf(e) {
        if (clips.has(e)) return clips.get(e);
        const all = { l: -1e6, t: -1e6, r: 1e6, b: 1e6 }, out = { hard: { ...all }, soft: { ...all }, by: null, fixed: false };
        let pos = cs(e).position, at = e;
        out.fixed = pos === 'fixed';
        // the element's own overflow cuts its text too
        for (let p = e; p && p !== document.documentElement; p = p.parentElement) {
            const s = cs(p);
            if (p !== e) {
                if (pos === 'absolute' && s.position === 'static' && !holds(s)) continue;
                if (pos === 'fixed' && !holds(s)) continue;
                pos = s.position;
                if (pos === 'fixed') out.fixed = true;
            }
            if (s.display === 'inline' || s.display === 'contents' || p === document.body) continue;
            const r = p.getBoundingClientRect(), x = s.overflowX !== 'visible', y = s.overflowY !== 'visible';
            const part = { l: x ? r.left : -1e6, r: x ? r.right : 1e6, t: y ? r.top : -1e6, b: y ? r.bottom : 1e6 };
            if (x || y) {
                out.soft = cut(out.soft, part);
                const roll = (v) => v === 'auto' || v === 'scroll';
                const hard = { l: roll(s.overflowX) ? -1e6 : part.l, r: roll(s.overflowX) ? 1e6 : part.r, t: roll(s.overflowY) ? -1e6 : part.t, b: roll(s.overflowY) ? 1e6 : part.b };
                const next = cut(out.hard, hard);
                if (area(next) < area(out.hard)) out.by = out.by || name(p);
                out.hard = next;
            }
            // the usual way to keep a text for screen readers only
            const m = /inset\(([^)]*)\)/.exec(s.clipPath);
            if ((m && /^(50|100)%/.test(m[1])) || /rect\((0|1)px,? (0|1)px,? (0|1)px,? (0|1)px\)/.test(s.clip)) out.soft = { l: 0, t: 0, r: 0, b: 0 };
            at = p;
        }
        clips.set(e, out);
        return out;
    }
    const screen = { l: 0, t: 0, r: winW, b: H };

    // what is on top at a point, if it is not the text itself. Things that let the mouse through can cover too
    // The sheet hangs on the document and not in the head: the product watches the head and switches the styles of a theme
    // on again at every change there, and that would change the page that is measured
    const all = new CSSStyleSheet();
    all.replaceSync('* { pointer-events: auto !important; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, all];
    function over(x, y, e) {
        for (const o of document.elementsFromPoint(x, y)) {
            if (o === e || e.contains(o) || o.contains(e)) return null;
            if (opacity(o) < 0.5) continue;
            const s = cs(o);
            if (/^(img|canvas|video|iframe)$/i.test(o.tagName)) return { by: name(o), sure: o.tagName !== 'CANVAS' };
            if (o instanceof SVGGeometryElement) { if ((s.fill !== 'none' && rgba(s.fill)[3] * s.fillOpacity > 0.5) || (s.stroke !== 'none' && rgba(s.stroke)[3] * s.strokeOpacity > 0.5)) return { by: name(o), sure: true }; continue; }
            if (rgba(s.backgroundColor)[3] > 0.5) return { by: name(o), sure: true };
            if (s.backgroundImage !== 'none') return { by: name(o), sure: false };
            if ([...o.childNodes].some((n) => n.nodeType === 3 && n.data.trim()) && o.closest('svg') === null) return { by: name(o) + ' (text)', sure: false };
        }
        return null;
    }

    const texts = [], later = [], region = (e) => { for (const [k, s] of W.split) if (s && e.closest(s)) return k; return 'page'; };
    let canvases = 0;
    function add(e, kind, text, lines, words, style) {
        const s = style || cs(e), o = opacity(e) * (style ? parseFloat(style.opacity) : 1);
        if (o <= 0.1 || s.visibility !== 'visible') return;
        const c = clipOf(e), svg = e instanceof SVGElement;
        const fill = rgba(svg ? s.fill : s.webkitTextFillColor || s.color);
        const vis = lines.map((l) => cut(cut(l, c.soft), screen)).filter((b, i) => area(b) > 0.02 * area(lines[i]) && b.r - b.l > 1 && b.b - b.t > 2);
        const inPage = lines.some((l) => area(cut(l, c.soft)) > 1);
        if (!inPage) return;
        if (!vis.length) { later.push([e, text]); return; }
        const cover = [];
        for (const b of vis) for (const [fx, fy] of [[0.5, 0.5], [0.12, 0.3], [0.88, 0.3], [0.12, 0.7], [0.88, 0.7]]) {
            const v = over(b.l + (b.r - b.l) * fx, b.t + (b.b - b.t) * fy, e);
            if (v) cover.push(v);
        }
        const hits = words.filter((w) => { const v = cut(cut(w, c.soft), screen); if (area(v) < 0.6 * area(w) || !area(v)) return false; const q = over((v.l + v.r) / 2, (v.t + v.b) / 2, e); return !q || !q.sure; }).length;
        // cut: a line that is seen in part, and the rest is behind an edge nobody can scroll
        const bad = [];
        for (const l of lines) {
            const h = cut(l, c.hard);
            if (!area(h)) { if (lines.length > 1 || kind !== 'text') bad.push('a line is hidden by ' + c.by); continue; }
            if (l.l < h.l - 1.5 || l.r > h.r + 1.5) bad.push('cut at the side by ' + c.by);
            if (l.t < h.t - 0.25 * (l.b - l.t) || l.b > h.b + 0.25 * (l.b - l.t)) bad.push('cut above or below by ' + c.by);
            if (l.l < -1.5 || l.r > winW + 1.5) bad.push(area(cut(l, c.soft)) < area(l) - 2 ? 'must be scrolled sideways in its box' : 'outside the window at the side');
            if (c.fixed && (l.t < -1.5 || l.b > H + 1.5)) bad.push('outside the window above or below, and it does not scroll');
        }
        const whole = lines.every((l) => l.t >= -1 && l.b <= H + 1) || c.fixed;
        if (!first && (!whole || cover.length)) { if (!seenEls.has(e)) later.push([e, text, cover[0] && cover[0].by]); return; }
        const dis = e.closest(':disabled, [aria-disabled="true"], fieldset:disabled');
        texts.push({ e, kind, text: text.trim().replace(/\s+/g, ' ').slice(0, 90), sel: name(e) + (kind[0] === ':' ? kind : ''), region: region(e), px: parseFloat(s.fontSize), weight: +s.fontWeight || 400, color: fill, o,
            boxes: vis, words: words.length, onScreen: hits, cover: cover.length, coverBy: cover[0] && cover[0].by, coverSure: cover.some((x) => x.sure), hidden: vis.length > 0 && cover.filter((x) => x.sure).length >= vis.length * 5, points: vis.length * 5, bad: [...new Set(bad)], disabled: !!dis, again: seenEls.has(e), whole, name: !!e.closest(W.tags),
            // a line of letters that the lower edge of the window cuts through
            edge: !c.fixed && lines.some((l) => area(cut(l, c.soft)) > 1 && l.t < H - 2 && l.b > H + 2),
            shine: /text/.test(s.webkitBackgroundClip || '') });
        if (whole) mark.push(e);
        byEl.set(e, texts[texts.length - 1]);
    }
    const byEl = new Map(), mark = [], WORD = /[\p{L}\p{N}]+/gu, range = document.createRange();
    const strings = (c) => (c === 'none' || c === 'normal' ? '' : [...c.split(/" \/ "/)[0].matchAll(/"((?:[^"\\]|\\.)*)"?/g)].map((m) => m[1].replace(/\\(.)/g, '$1')).join(''));
    (function walk(e) {
        if (/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TITLE|DESC|IFRAME|OPTION|DATALIST|DEFS)$/i.test(e.tagName)) return;
        const s = cs(e);
        // checkVisibility also knows the closed part of a <details>, which still has boxes
        if (s.display === 'none' || (s.display !== 'contents' && !e.checkVisibility())) return;
        if (e.tagName === 'CANVAS' && s.visibility === 'visible') { const b = cut(cut(box(e.getBoundingClientRect()), clipOf(e).soft), screen); if (area(b) > 100) canvases++; }
        const own = [];
        for (const c of e.childNodes) {
            if (c.nodeType === 1) walk(c);
            if (c.nodeType !== 3 || !c.data.trim()) continue;
            range.selectNodeContents(c);
            // one box for each line of the text
            const lines = [];
            for (const r of range.getClientRects()) {
                if (r.width < 0.5) continue;
                const b = box(r), old = lines.find((l) => Math.abs(l.t - b.t) < 3);
                if (old) { old.l = Math.min(old.l, b.l); old.r = Math.max(old.r, b.r); old.b = Math.max(old.b, b.b); } else lines.push(b);
            }
            if (!lines.length) continue;
            own.push(...lines);
            const words = [...c.data.matchAll(WORD)].map((m) => { range.setStart(c, m.index); range.setEnd(c, m.index + m[0].length); return box(range.getClientRects()[0] || new DOMRect()); });
            add(e, 'text', c.data, lines, words, null);
        }
        const r = e.getBoundingClientRect(), px = (v) => parseFloat(v) || 0;
        const inside = { l: r.left + px(s.borderLeftWidth) + px(s.paddingLeft), t: r.top + px(s.borderTopWidth) + px(s.paddingTop), r: r.right - px(s.borderRightWidth) - px(s.paddingRight), b: r.bottom - px(s.borderBottomWidth) - px(s.paddingBottom) };
        // text that only the stylesheet writes
        for (const side of ['::before', '::after']) {
            const p = getComputedStyle(e, side), t = strings(p.content);
            if (!t.trim() || p.display === 'none') continue;
            const b = made(e, side) || { ...inside };
            add(e, side, t, [b], [...t.matchAll(WORD)].map(() => b), p);
        }
        if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) && !/^(hidden|checkbox|radio|range|color|file)$/.test(e.type)) {
            const v = e.tagName === 'SELECT' ? (e.selectedOptions[0] || {}).textContent || '' : e.type === 'password' ? '' : e.value, t = v || e.placeholder || '';
            if (t.trim()) {
                const lh = px(s.fontSize) * 1.3, mid = (inside.t + inside.b) / 2, b = e.tagName === 'TEXTAREA' ? inside : { ...inside, t: Math.max(inside.t, mid - lh / 2), b: Math.min(inside.b, mid + lh / 2) };
                // the grey words of an empty field have a colour of their own
                const st = v ? null : getComputedStyle(e, '::placeholder');
                add(e, v ? 'value' : '::placeholder', t, [b], [...t.matchAll(WORD)].map(() => b), st);
            }
        }
        // a text that is longer than its box: an ellipsis, or an edge that hides the rest
        // scrollWidth is a whole number, an ellipsis starts at a part of a px: so the letters are compared too
        const long = Math.max(0, ...own.map((l) => l.r)) - (r.right - px(s.borderRightWidth));
        if (own.length && /hidden|clip/.test(s.overflowX) && (e.scrollWidth > e.clientWidth || long > 0.3) && e.clientWidth > 1 && opacity(e) > 0.1 && s.visibility === 'visible') {
            const t = byEl.get(e);
            if (t) t.bad = [`${Math.max(e.scrollWidth, Math.ceil(e.clientWidth + long))} px of text in ${e.clientWidth} px${s.textOverflow === 'ellipsis' ? ', ends in ...' : ''}`];
        }
        if (own.length && s.webkitLineClamp !== 'none' && e.scrollHeight > e.clientHeight + 2) { const t = byEl.get(e); if (t) t.bad.push('more lines than it may show'); }
    })(document.body);

    // two texts over each other. The boxes of letters are a little higher than the letters
    // only a text that lies behind something as a whole is left out: a corner under an icon says nothing about the rest
    const twoNames = (a, b) => { const x = a.closest(W.tags), y = b.closest(W.tags); return x && y && x !== y; };    // counted below, with their plates
    const flat = texts.flatMap((t, i) => t.boxes.map((b) => ({ i, b: { l: b.l + 1, r: b.r - 1, t: b.t + (b.b - b.t) * 0.22, b: b.b - (b.b - b.t) * 0.22 } }))), cross = [];
    for (let i = 0; i < flat.length; i++) for (let k = i + 1; k < flat.length; k++) {
        const a = flat[i], b = flat[k], q = cut(a.b, b.b);
        if (a.i !== b.i && q.r - q.l > 2 && q.b - q.t > 2 && !texts[a.i].hidden && !texts[b.i].hidden && !twoNames(texts[a.i].e, texts[b.i].e)) cross.push([texts[a.i].text + ' [' + texts[a.i].sel + ']', texts[b.i].text + ' [' + texts[b.i].sel + ']']);
    }

    const shown = (e, of) => { if (!e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || opacity(e) <= 0.1) return null; const r = of || box(e.getBoundingClientRect()), b = cut(cut(r, clipOf(e).soft), screen); return area(b) > 0.8 * area(r) && area(b) > 4 && !(over((b.l + b.r) / 2, (b.t + b.b) / 2, e) || {}).sure ? b : null; };
    const marks = [], buttons = [];
    let plain = 0;
    const things = [], lost = [];
    for (const one of W.marks) {
        const [sel, side] = one.split(/(?=::)/);
        for (const e of document.querySelectorAll(sel)) {
            if (seenEls.has(e)) continue;
            const of = side && made(e, side), b = side && !of ? null : shown(e, of), raw = side ? of : box(e.getBoundingClientRect());
            // a mark with something on top of it is the worst kind of missing: nobody would know that a state stood there
            if (first && raw && area(cut(cut(raw, clipOf(e).soft), screen)) > 4 && e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && opacity(e) > 0.1) {
                const on = [[0.5, 0.5], [0.15, 0.5], [0.85, 0.5], [0.5, 0.15], [0.5, 0.85]].map(([x, y]) => over(raw.l + (raw.r - raw.l) * x, raw.t + (raw.b - raw.t) * y, e)).filter((q) => q && q.sure);
                if (on.length) lost.push({ text: 'mark of ' + ((e.closest('button, dt, h3, p') || e).textContent.trim().slice(0, 30) || name(e)), sel: name(e) + (side || ''), by: on[0].by, points: on.length + ' of 5' });
            }
            if (!b) continue;
            things.push([e, name(e) + (side || ''), b]);
            const at = e.closest('[data-mark], [data-s]') || e;
            marks.push({ sel: name(e) + (side || ''), state: (at.dataset.mark || at.dataset.s || '') + ' ' + (e.closest('button, dt, h3, p') || e).textContent.trim().slice(0, 30), box: b });
            mark.push(e);
        }
    }
    for (const e of document.querySelectorAll('button, input, select, textarea, [role="button"], a[class*="btn"], a[class*="button"]')) {
        if (/^(hidden|checkbox|radio|range|color|file)$/.test(e.type)) continue;
        const b = shown(e), s = cs(e);
        if (!b) continue;
        things.push([e, name(e), b]);
        if (seenEls.has(e)) continue;
        const edge = ['Top', 'Right', 'Bottom', 'Left'].some((k) => parseFloat(s['border' + k + 'Width']) > 0 && s['border' + k + 'Style'] !== 'none' && rgba(s['border' + k + 'Color'])[3] > 0.02);
        if (!edge && rgba(s.backgroundColor)[3] < 0.02 && s.backgroundImage === 'none') { plain++; continue; }
        buttons.push({ sel: name(e), plate: e.matches('.mt-node'), text: (e.innerText || e.getAttribute('aria-label') || e.placeholder || '').trim().replace(/\s+/g, ' ').slice(0, 40), box: { ...b, round: /%/.test(s.borderTopLeftRadius) ? 1e6 : parseFloat(s.borderTopLeftRadius) || 0 }, disabled: !!e.closest(':disabled, [aria-disabled="true"]') });
        mark.push(e);
    }

    // a text that runs into a button or a state mark next to it. A plate that hides the text is counted as covered
    for (const { i, b } of flat) for (const [e, sel, o] of things) {
        const t = texts[i], q = cut(b, o);
        // further down the page slides under the header, and that is no fault
        if (!first && region(e) !== t.region) continue;
        if (q.r - q.l > 2 && q.b - q.t > 2 && !t.coverSure && !e.contains(t.e) && !t.e.contains(e)) cross.push([t.text + ' [' + t.sel + ']', sel]);
    }

    // names against parts: a name may stand on its own part, never on another one
    const over8 = [], names = [], parts = [], round = Math.round;
    const key = (e) => { const p = e.closest('[data-node]'); return p ? p.dataset.node : ''; };
    const twin = typeof mt !== 'undefined' && mt.twin && mt.el.twin && !mt.el.twin.hidden;
    let from = '';
    for (const e of document.querySelectorAll(W.names)) {
        const b = shown(e), sign = e.matches('.rm-sign');
        if (!b || (!sign && !e.textContent.trim())) continue;
        // the sign of a fault belongs to the part with the fault
        if (sign) { const f = document.querySelector('.mt-node[data-mark="fault"]'); names.push({ e, id: f ? f.dataset.node : 'sign', text: 'the sign of the fault', b }); continue; }
        // a plate behind a name covers as much as the name, so the box counts and not the letters
        names.push({ e, id: key(e), text: e.textContent.trim().replace(/\s+/g, ' ').slice(0, 40), b });
    }
    const shapes = [...document.querySelectorAll('.rm-scene .rs-part[data-part]')].filter((g) => g.dataset.part !== 'pc' && g.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
    if (twin) from = 'the 3D view: names only against each other';
    else if (shapes.length) {
        // the drawing itself is asked: is there a painted shape of another part under the name? A shade or light on the
        // floor is no part, and the plate of the server PC is the floor of the names on it
        from = 'the shapes of the drawing, without the plate of the server PC';
        for (const g of shapes) {
            const b = box(g.getBoundingClientRect());
            if (!area(cut(b, screen))) continue;
            const body = [...g.querySelectorAll('path, rect, ellipse, circle, polygon')].filter((q) => !q.closest('.rs-shade, .rs-spill') && cs(q).fill !== 'none' && opacity(q) > 0.1).map((q) => [q, q.getScreenCTM().inverse(), box(q.getBoundingClientRect())]);
            parts.push({ id: g.dataset.part, b, hit: (x, y) => body.some(([q, m, f]) => x >= f.l && x <= f.r && y >= f.t && y <= f.b && q.isPointInFill(new DOMPoint(x, y).matrixTransform(m))) });
        }
    } else { for (const e of document.querySelectorAll(W.parts)) { const b = shown(e); if (b) parts.push({ e, id: key(e), b }); } from = W.parts; }
    for (const a of names) {
        for (const p of parts) {
            if ((a.id && a.id === p.id) || (p.e && p.e.contains(a.e))) continue;
            const q = cut(a.b, p.b);
            if (q.r - q.l < 2 || q.b - q.t < 2) continue;
            if (!p.hit) { over8.push([a.text, 'part ' + p.id, round(q.r - q.l) + 'x' + round(q.b - q.t) + ' px']); continue; }
            let n = 0, all = 0;
            for (let x = a.b.l + 2; x < a.b.r; x += 4) for (let y = a.b.t + 2; y < a.b.b; y += 4) { all++; if (p.hit(x, y)) n++; }
            if (n > 1) over8.push([a.text, 'part ' + p.id, round(n / all * 100) + '% of the name']);
        }
        for (const o of names.slice(names.indexOf(a) + 1)) { if (o.e.contains(a.e) || a.e.contains(o.e) || (a.id && a.id === o.id)) continue; const q = cut(a.b, o.b); if (q.r - q.l > 2 && q.b - q.t > 2) over8.push([a.text, 'name ' + o.text, round(q.r - q.l) + 'x' + round(q.b - q.t) + ' px']); }
    }
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((x) => x !== all);
    for (const e of mark) seenEls.add(e);
    for (const t of texts) delete t.e;
    return { texts, marks, buttons, plain, cross, names: names.length, parts: parts.length, partsFrom: from, over8, lost, canvases, later: later.map(([e, t, by]) => [t.trim().slice(0, 50), name(e), by || '']) };
}

// the boxes of ::before and ::after. No script in a page can ask for them, the browser's tools can
async function drawn(page, W) {
    const want = await page.evaluate((marks) => {
        const list = window.__ask = [], sides = marks.filter((m) => m.includes('::')).map((m) => m.split(/(?=::)/));
        for (const e of document.body.querySelectorAll('*')) for (const side of ['::before', '::after']) {
            const c = getComputedStyle(e, side).content;
            if (c === 'none' || c === 'normal' || !e.checkVisibility()) continue;
            if (/"[^"]*[^\s"][^"]*"|attr\(/.test(c) || sides.some(([s, d]) => d === side && e.matches(s))) list.push([e, side]);
        }
        window.__drawn = new Map();
        return list.length;
    }, W.marks);
    const cdp = page.__cdp || (page.__cdp = await page.context().newCDPSession(page));
    for (let i = 0; i < Math.min(want, 300); i++) {
        try {
            const { result } = await cdp.send('Runtime.evaluate', { expression: `__ask[${i}][0]` });
            const { node } = await cdp.send('DOM.describeNode', { objectId: result.objectId }), side = await page.evaluate((k) => __ask[k][1], i);
            const p = (node.pseudoElements || []).find((q) => '::' + q.pseudoType === side);
            if (!p) continue;
            const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: p.backendNodeId });
            await page.evaluate(([k, q]) => {
                const [e, side] = __ask[k], r = e.getBoundingClientRect(), o = __drawn.get(e) || {}, x = [q[0], q[2], q[4], q[6]], y = [q[1], q[3], q[5], q[7]];
                o[side] = { l: Math.min(...x) - r.left, r: Math.max(...x) - r.left, t: Math.min(...y) - r.top, b: Math.max(...y) - r.top };
                __drawn.set(e, o);
            }, [i, model.content]);
        } catch { /* it went away, or it has no box */ }
    }
    return want;
}

function firstScreen(W) {
    const one = (s) => s && [...document.querySelectorAll(s)].find((e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && e.getBoundingClientRect().height > 0);
    const twin = typeof mt !== 'undefined' && mt.el && mt.el.twin && !mt.el.twin.hidden, picture = twin ? W.pictureTwin : W.picture;
    const strip = one(W.strip), dock = one(W.dock), out = {};
    for (const [k, s] of [['picture', picture], ['next', W.next], ['facts', W.facts], ['time', W.time]]) {
        const e = one(s), r = e && e.getBoundingClientRect();
        if (!r) { out[k] = { sel: s, missing: true }; continue; }
        const v = { sel: s, top: r.top, bottom: r.bottom, left: r.left, right: r.right };
        if (k === 'picture') {
            if (strip && e.contains(strip)) v.bottom = Math.min(v.bottom, strip.getBoundingClientRect().top);
            v.left = Math.max(0, v.left); v.right = Math.min(innerWidth, v.right);
            // a dock at the side takes its width away, with the air between it and the edge
            if (dock) { const d = dock.getBoundingClientRect(); if (d.top < v.bottom && d.bottom > v.top && d.left < v.right && d.right > v.left) { if (d.left - v.left > v.right - d.right) v.right = d.left; else v.left = d.right; } }
            v.width = v.right - v.left;
        }
        out[k] = v;
    }
    return out;
}

// ---------------------------------------------------------------- colours of the picture

const lin = (v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2]);
const contrast = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const far = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const mix = (c, a, g) => [0, 1, 2].map((i) => c[i] * a + g[i] * (1 - a));
const hex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');

async function picture(page, file) {
    const png = await page.screenshot();
    if (file) fs.writeFileSync(file, png);
    const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    return { data, w: info.width, h: info.height, scale: info.width / page.viewportSize().width };
}
// the colours of some boxes, nearly equal ones together, the most common first: [colour, share]
function colours(pic, boxes, skip) {
    const bins = new Map();
    let all = 0;
    for (const b of boxes) {
        const x0 = Math.max(0, Math.round(b.l * pic.scale)), x1 = Math.min(pic.w, Math.round(b.r * pic.scale)), y0 = Math.max(0, Math.round(b.t * pic.scale)), y1 = Math.min(pic.h, Math.round(b.b * pic.scale));
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
            if (skip && skip(x / pic.scale, y / pic.scale)) continue;
            const i = (y * pic.w + x) * 3, r = pic.data[i], g = pic.data[i + 1], c = pic.data[i + 2], k = (r >> 3 << 10) | (g >> 3 << 5) | (c >> 3);
            const v = bins.get(k) || bins.set(k, [0, 0, 0, 0]).get(k);
            v[0] += r; v[1] += g; v[2] += c; v[3]++; all++;
        }
    }
    return [...bins.values()].sort((a, b) => b[3] - a[3]).map((v) => [[v[0] / v[3], v[1] / v[3], v[2] / v[3]], v[3] / all]);
}
function textContrast(pic, t) {
    let worst = null;
    for (const b of t.boxes) {
        const list = colours(pic, [b]);
        if (!list.length) continue;
        const a = t.color[3] * t.o;
        // the ground is the most common colour that is not the text itself. A box that is mostly the colour of the text
        // has no readable text in it: then that colour is the ground
        const top = list.find(([c, share]) => share > 0.55 || far(c, mix(t.color, a, list[0][0])) > 26) || list[0];
        const ink = mix(t.color, a, top[0]), near = Math.min(...list.map(([c]) => far(c, ink))), v = contrast(ink, top[0]);
        // does any pixel come near the colour of the text? Thin letters never reach it, they only go half the way
        const seen = far(ink, top[0]) < 20 || near < 0.62 * far(ink, top[0]);
        if (!worst || v < worst.v) worst = { v, ink: hex(ink), ground: hex(top[0]), share: top[1], seen };
    }
    return worst;
}
// a mark against the ring just outside its box. A dotted ring has few full pixels and many soft ones, so the value is the
// contrast that the strongest 4 % of the pixels reach
function markContrast(pic, b) {
    const w = 3 / Math.min(1, pic.scale), ring = colours(pic, [{ l: b.l - w - 1, t: b.t - w - 1, r: b.r + w + 1, b: b.b + w + 1 }], (x, y) => x > b.l - 1.5 && x < b.r + 1 && y > b.t - 1.5 && y < b.b + 1);
    if (!ring.length) return null;
    let sum = 0;
    const best = colours(pic, [b]).map(([c, share]) => [contrast(c, ring[0][0]), c, share]).sort((a, c) => c[0] - a[0]).find(([, , share]) => (sum += share) >= 0.04);
    return best && { v: best[0], ink: hex(best[1]), ground: hex(ring[0][0]) };
}
// a button is seen by its edge or by its fill, whichever is stronger. Corners can be round, so only the straight
// middle of each side counts, and in a pill or a circle the 4 px in the middle. A box may start at half a pixel, so the line is looked for one px outside and inside of it
function edgeContrast(pic, b) {
    const inner = (long) => long / 2 - Math.max(2, Math.min(long * 0.25, long / 2 - b.round)), w = inner(b.r - b.l), h = inner(b.b - b.t), one = 1 / pic.scale;
    const across = (y, z) => ({ l: b.l + w, r: b.r - w, t: y, b: z }), down = (x, z) => ({ l: x, r: z, t: b.t + h, b: b.b - h });
    const main = (x) => (colours(pic, [x])[0] || [])[0];
    let worst = null;
    // a side: its place, the way to the inside, and how a strip at that place is written
    for (const [at, to, strip] of [[b.t, 1, across], [b.b, -1, across], [b.l, 1, down], [b.r, -1, down]]) {
        const s = (from, long) => { const p = at + to * from, q = p + to * long; return main(strip(Math.min(p, q), Math.max(p, q))); };
        const out = s(-4, 2), inside = [s(-1, one), s(0, one), s(1, one), s(2, one), s(3, 2)].filter(Boolean);
        if (!out || !inside.length) continue;
        const best = inside.map((c) => [contrast(c, out), c]).sort((x, y) => y[0] - x[0])[0];
        if (!worst || best[0] < worst.v) worst = { v: best[0], ink: hex(best[1]), ground: hex(out) };
    }
    return worst;
}

// ---------------------------------------------------------------- one shot

async function rest(page, three) {
    // every new answer of the server is an event, so for these seconds no question gets one
    const hold = () => {};
    await page.route('**/api/**', hold);
    await page.waitForTimeout(three ? 3000 : 2000);
    const count = (ms, hidden) => page.evaluate(([ms, hidden]) => new Promise((done) => {
        const real = window.requestAnimationFrame, before = typeof mt !== 'undefined' && mt.twin && typeof mt.twin.frames === 'function' ? mt.twin.frames() : null;
        if (hidden) { for (const [k, v] of [['hidden', true], ['visibilityState', 'hidden']]) Object.defineProperty(document, k, { configurable: true, get: () => v }); document.dispatchEvent(new Event('visibilitychange')); }
        let calls = 0, last = 0;
        const t0 = performance.now();
        window.requestAnimationFrame = (f) => real.call(window, (t) => { calls++; last = performance.now() - t0; f(t); });
        const running = document.getAnimations().filter((a) => a.playState === 'running').map((a) => (a.animationName || a.transitionProperty || 'animation') + ' on ' + (a.effect && a.effect.target ? (a.effect.target.id ? '#' + a.effect.target.id : '.' + (a.effect.target.getAttribute('class') || a.effect.target.tagName)) : '?') + (a.effect && a.effect.getComputedTiming().iterations === Infinity ? ', never ends' : ''));
        setTimeout(() => {
            window.requestAnimationFrame = real;
            if (hidden) { delete document.hidden; delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); }
            done({ calls, last: Math.round(last / 100) / 10, frames: before === null ? null : mt.twin.frames() - before, running, seconds: ms / 1000 });
        }, ms);
    }), [ms, hidden]);
    const open = await count(three ? 5000 : 1500, false), hidden = three ? await count(3000, true) : null;
    await page.unroute('**/api/**', hold);
    return { open, hidden };
}

async function measure(state, shot, today, keep) {
    const [name, size, theme, extra = ''] = shot.split(':'), [w, h] = size.split('x').map(Number);
    const zoom = Number((/^zoom([\d.]+)/.exec(extra) || [])[1] || 1), three = extra.startsWith('3d'), W = WHERE[today ? 'today' : 'look'], winW = Math.round(w / zoom);
    const { browser, page } = await open({ width: winW, height: Math.round(h / zoom), theme, scale: zoom, three, look: !today, phone: w < 500 });
    try {
        if (extra === 'example') await require('./example.js')(page);
        await go(page, name);
        if (!today) await dress(page);
        if (three) {
            await page.evaluate(() => mtSetView('twin'));
            await page.waitForFunction(() => mt.twin || mt.twinDead, null, { timeout: 60000 });
        }
        // the sheets fade in, and a colour in the middle of a fade is nobody's colour
        await page.waitForTimeout(1500);
        await page.waitForFunction(() => !document.getAnimations().some((a) => a.playState === 'running' && a.effect && a.effect.getComputedTiming().iterations !== Infinity), null, { timeout: 4000 }).catch(() => {});
        const where = await page.evaluate(firstScreen, W);
        const wide = await page.evaluate((w) => ({ scroll: document.scrollingElement.scrollWidth, window: w, over: document.scrollingElement.scrollWidth > w, lang: innerWidth }), winW);
        const got = [], step = Math.round(h / zoom * 0.7);
        for (let i = 0; i < 14; i++) {
            await drawn(page, W);
            const seen = await page.evaluate(look, { W, winW, first: i === 0 });
            const pic = await picture(page, keep && path.join(keep, `measured-${state}-${shot.replace(/:/g, '-')}-${i + 1}.png`));
            for (const t of seen.texts) t.look = t.shine ? null : textContrast(pic, t);
            for (const m of seen.marks) m.look = markContrast(pic, m.box);
            for (const b of seen.buttons) b.look = edgeContrast(pic, b.box);
            got.push(seen);
            const more = await page.evaluate((s) => { const y = scrollY; window.scrollTo({ top: y + s, behavior: 'instant' }); return scrollY > y + 1; }, step);
            if (!more) break;
            await page.waitForTimeout(150);
        }
        await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
        const quiet = await rest(page, three && await page.evaluate(() => !!mt.twin));
        const font = await page.evaluate(() => getComputedStyle(document.body).fontFamily.split(',')[0]);
        return judge({ shot: `${name} ${state} ${size} ${theme}${extra ? ' ' + extra : ''}${today ? ' (today)' : ''}`, fault: /down|fault|slow/.test(state), name, w, h, three, where, wide, got, quiet, font, W });
    } finally { await browser.close(); }
}

const large = (t) => t.px >= 24 || (t.px >= 18.66 && t.weight >= 700), round = (v) => Math.floor(v * 100) / 100;
function judge(m) {
    // a text at the lower edge of a window is judged in the next one, where all of it stands
    const one = m.got[0], fresh = [], key = (t) => t.text + '|' + t.sel;
    // a list that the page paints again between two windows is a new element, but no second text
    m.got.forEach((g, i) => { const had = new Set(fresh.map(key)); fresh.push(...g.texts.filter((t) => !t.again && (t.whole || i === m.got.length - 1) && !had.has(key(t)))); });
    const texts = fresh.filter((t) => !t.disabled), off = fresh.filter((t) => t.disabled), read = new Set(fresh.map(key));
    const short = (t) => ({ text: t.text, sel: t.sel, px: round(t.px), ...(t.look ? { contrast: round(t.look.v), ink: t.look.ink, ground: t.look.ground } : {}) });
    const r = { shot: m.shot, font: m.font };
    const p = m.where, edge = (x) => (x.missing ? null : Math.round(x.bottom));
    // only a fault has a next step and facts, and the limit belongs to a window of 1440 x 900
    if (m.name === 'maintenance') r.Q5 = { picture: edge(p.picture), next: edge(p.next), facts: edge(p.facts), time: edge(p.time), width: p.picture.missing ? null : Math.round(p.picture.width), missing: Object.entries(p).filter(([k, x]) => x.missing && (m.fault || k === 'picture' || k === 'time')).map(([, x]) => x.sel), counts: m.fault && m.w === 1440 && m.h === 900 };
    if (r.Q5) r.Q5.ok = !r.Q5.missing.length && ['picture', 'next', 'facts', 'time'].every((k) => r.Q5[k] <= LIMIT.edge) && r.Q5.width >= LIMIT.picture;
    const split = Object.fromEntries([...m.W.split.map(([k]) => k), 'page'].map((k) => [k, 0]));
    for (const t of one.texts) split[t.region] += t.onScreen;
    const total = Object.values(split).reduce((a, b) => a + b, 0), max = LIMIT.words[m.fault ? 'fault' : 'calm'];
    r.Q6 = { total, max, ok: total > 0 && total <= max, split, byCss: one.texts.filter((t) => /^::(before|after)/.test(t.kind)).reduce((a, t) => a + t.onScreen, 0), list: one.texts.filter((t) => t.onScreen).map((t) => [t.region, t.onScreen, t.text]) };
    const low = (t) => t.look && t.look.v < (large(t) ? LIMIT.large : LIMIT.text), marks = m.got.flatMap((g) => g.marks), all = m.got.flatMap((g) => g.buttons).filter((b) => !b.disabled), buttons = all.filter((b) => !b.plate), plates = all.filter((b) => b.plate);
    const weak = (x) => ({ text: x.text || x.state, sel: x.sel, contrast: round(x.look.v), ink: x.look.ink, ground: x.look.ground });
    r.Q7 = { texts: texts.length, measured: texts.filter((t) => t.look).length, marks: marks.length, buttons: buttons.length, plain: m.got[0].plain,
        small: texts.filter((t) => t.px < LIMIT.px - 0.01).map(short), low: texts.filter(low).map(short),
        weakMarks: marks.filter((x) => x.look && x.look.v < LIMIT.mark).map(weak), weakButtons: buttons.filter((x) => x.look && x.look.v < LIMIT.mark).map(weak),
        weakPlates: plates.filter((x) => x.look && x.look.v < LIMIT.mark).map(weak), plates: plates.length, mixed: texts.filter((t) => t.look && t.look.share < 0.25).map(short), notMeasured: texts.filter((t) => !t.look).map(short), disabled: off.map(short), all: texts.map(short) };
    // a cover that may be clear (a canvas, a picture made by the stylesheet) only counts when the letters are not in the picture
    const hid = one.texts.filter((t) => t.cover && (t.coverSure || (t.look && !t.look.seen)));
    // the picture of the system can stand under the first screen: the window with the most names counts
    const map = m.got.reduce((a, g) => (g.names > a.names ? g : a));
    r.Q8 = { texts: fresh.length, names: map.names, parts: map.parts, partsFrom: map.partsFrom, nameOver: map.over8, cross: m.got.flatMap((g) => g.cross).filter((c, i, l) => l.findIndex((d) => d.join() === c.join()) === i),
        cut: fresh.filter((t) => t.bad.length).map((t) => ({ text: t.text, sel: t.sel, why: t.bad.join('; ') })), covered: hid.map((t) => ({ text: t.text, sel: t.sel, by: t.coverBy, points: t.cover + ' of ' + t.points })).concat(one.lost),
        notInPicture: fresh.filter((t) => t.look && !t.look.seen && !hid.includes(t)).map(short), never: m.got[m.got.length - 1].later.filter(([t, sel, by]) => by && ![...read].some((k) => k.endsWith('|' + sel) && k.startsWith(t.slice(0, 40).replace(/\s+/g, ' ')))), wide: m.wide };
    r.Q9 = m.quiet;
    r.canvases = one.canvases; r.steps = m.got.length;
    return r;
}

function show(r) {
    const yes = (ok) => (ok ? 'reached' : 'NOT reached'), line = (k, ...x) => console.log('  ' + k.padEnd(4), ...x), n = (v) => (v === null ? 'not there' : v);
    const list = (head, rows, f) => { if (rows.length) console.log(`       ${head}: ${rows.length}`); for (const x of rows.slice(0, 40)) console.log('         ' + f(x)); if (rows.length > 40) console.log('         ... the rest with --json'); };
    const item = (x) => `"${x.text}"  ${x.sel}  ${x.px ? x.px + ' px  ' : ''}${x.contrast ? `${x.contrast}  ${x.ink} on ${x.ground}` : 'not measured'}`;
    console.log('\n' + r.shot + '   font ' + r.font + ', ' + r.steps + ' windows from top to bottom');
    if (r.Q5) line('Q5', `lower edges: picture ${n(r.Q5.picture)}, next step ${n(r.Q5.next)}, facts ${n(r.Q5.facts)}, time ${n(r.Q5.time)}; free width of the picture ${n(r.Q5.width)}   ${r.Q5.counts ? yes(r.Q5.ok) : '(counts for a fault at 1440x900 only)'}${r.Q5.missing.length ? '   NOTHING FOUND FOR ' + r.Q5.missing.join(', ') : ''}`);
    line('Q6', `${r.Q6.total} words (${Object.entries(r.Q6.split).map(([k, v]) => k + ' ' + v).join(', ')}; ${r.Q6.byCss} of them from the stylesheet), at most ${r.Q6.max}   ${yes(r.Q6.ok)}${r.canvases ? `   words inside ${r.canvases} canvas not counted` : ''}`);
    const q = r.Q7;
    line('Q7', `${q.texts} texts looked at, ${q.measured} with contrast, ${q.marks} state marks${q.marks ? '' : ' (SELECTOR FOUND NOTHING)'}, ${q.buttons} buttons and fields with an edge   ${yes(q.texts && !q.small.length && !q.low.length && !q.weakMarks.length && !q.weakButtons.length && !q.notMeasured.length)}`);
    list('under 12 px', q.small, item); list('contrast too low', q.low, item); list('marks under 3', q.weakMarks, item); list('edges of buttons under 3', q.weakButtons, item);
    list(`plates of names in the picture under 3, of ${q.plates} (not judged, the letters carry them)`, q.weakPlates, item);
    list('ground is a mix of many colours, look at the picture', q.mixed, item); list('could not be measured', q.notMeasured, item); list('switched off, not judged', q.disabled, item);
    const e = r.Q8;
    line('Q8', `${e.texts} texts, ${e.names} names against ${e.parts} parts (${e.partsFrom || 'none'})${r.Q5 && !e.names ? ' (SELECTOR FOUND NO NAME)' : ''}   ${yes(e.texts && !e.nameOver.length && !e.cross.length && !e.cut.length && !e.covered.length && !e.wide.over)}`);
    list('name over something', e.nameOver, (x) => x.join('  ')); list('text over a text, a button or a mark', e.cross, (x) => x.join('  with  ')); list('cut', e.cut, (x) => `"${x.text}"  ${x.sel}  ${x.why}`);
    list('covered', e.covered, (x) => `"${x.text}"  ${x.sel}  by ${x.by}, ${x.points} points`); list('letters not found in the picture, look at it', e.notInPicture, item); list('covered in every window', e.never, (x) => x.join('  '));
    if (e.wide.over) console.log(`       the page scrolls sideways: ${e.wide.scroll} px in ${e.wide.window} px`);
    const a = r.Q9.open, b = r.Q9.hidden;
    line('Q9', `at rest: ${a.running.length} animations running, ${a.calls} frames in ${a.seconds} s${a.calls ? `, the last after ${a.last} s` : ''}${a.frames === null ? '' : ` (3D: ${a.frames})`}${b ? `; page hidden: ${b.calls} frames in ${b.seconds} s${b.frames === null ? '' : ` (3D: ${b.frames})`}` : ''}   ${yes(!a.running.length && !(b && ((a.frames ?? a.calls) || (b.frames ?? b.calls))))}`);
    list('still running', a.running, (x) => x);
}
// ---------------------------------------------------------------- what the look costs

// the rules every page gets end where the chapter of the room starts. The other chapters only fit the Maintenance page
const SHARED_ENDS = '/* 5. The room */';

// the colours of the sheets, headings and buttons of the page that is open, in the order of the page
function paints() {
    const page = document.querySelector('.page.active'), out = { sheet: [], heading: [], button: [] }, all = page.getBoundingClientRect();
    for (const e of page.querySelectorAll('*')) {
        if (e.closest('iframe, svg') || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const r = e.getBoundingClientRect(), s = getComputedStyle(e), what = [s.color, s.backgroundColor, s.backgroundImage, s.borderTopColor, s.boxShadow].join('|');
        if (r.width < 4 || r.height < 4 || r.top > innerHeight * 3) continue;
        if (/^H[1-4]$/.test(e.tagName)) out.heading.push(s.color);
        else if (e.matches('button, input[type="submit"], a[class*="btn"]')) out.button.push(what);
        else if (r.width * r.height > all.width * innerHeight * 0.02 && (s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.backgroundImage !== 'none') && !/^(IMG|CANVAS|VIDEO|TABLE|THEAD|TBODY|TR|INPUT|SELECT|TEXTAREA)$/.test(e.tagName)) out.sheet.push(what);
    }
    return out;
}

async function cost(only, keep) {
    const { execFileSync } = require('child_process'), LOOK = process.env.LOOK_DIR || __dirname;
    const file = (f) => [path.join(LOOK, f), path.join(__dirname, f)].find((p) => fs.existsSync(p)), lines = (t) => t.replace(/\n$/, '').split('\n').length;
    const out = { files: {}, pages: [] };
    for (const f of ['look.css', 'look.js', 'maintenanceTwin.js']) if (file(f)) out.files[f] = { lines: lines(fs.readFileSync(file(f), 'utf8')) };
    if (out.files['maintenanceTwin.js']) {
        // this one is a copy of a file of the product, so only what differs is ours
        let text = '';
        try { execFileSync('git', ['diff', '--no-index', '--numstat', '--ignore-space-at-eol', path.join(__dirname, '../../../frontend/admin/js/twin/maintenanceTwin.js'), file('maintenanceTwin.js')]); } catch (e) { text = String(e.stdout); }
        const [plus, minus] = text.split('\t');
        Object.assign(out.files['maintenanceTwin.js'], { added: +plus || 0, removed: +minus || 0 });
    }
    const css = fs.readFileSync(file('look.css'), 'utf8'), end = css.indexOf(SHARED_ENDS);
    if (end < 0) throw new Error('look.css has no line "' + SHARED_ENDS + '", so the shared part is not known');
    out.shared = lines(css.slice(0, end));

    const { browser, page } = await open({ width: 1440, height: 900, theme: 'light', look: false, calm: true });
    try {
        // no answer may change a page between its pictures, and nothing is saved here
        await page.evaluate((text) => {
            const sheet = new CSSStyleSheet();
            sheet.replaceSync(text);
            const still = new CSSStyleSheet();
            still.replaceSync('*, *::before, *::after { transition: none !important; animation: none !important; caret-color: transparent !important; }');
            document.adoptedStyleSheets = [still];
            window.__look = (on) => {
                document.adoptedStyleSheets = on ? [sheet, still] : [still];
                if (on) document.documentElement.dataset.look = 'room'; else delete document.documentElement.dataset.look;
                // look.js puts the usual theme of the product to sleep, so it sleeps here too
                const own = document.getElementById('dynamic-theme-styles');
                if (own) { if (window.__media === undefined) window.__media = own.media; own.media = on ? 'not all' : window.__media; }
            };
            return sheet.cssRules.length;
        }, css.slice(0, end)).then((n) => { out.rules = n; });
        const menu = await page.evaluate(() => {
            const inMenu = new Set([...document.querySelectorAll('#admin-sidebar .nav-item')].map((a) => (/showPage\('([^']+)'\)/.exec(a.getAttribute('onclick') || '') || [])[1]).filter(Boolean));
            const all = [...document.querySelectorAll('.page[id$="-page"]')].map((e) => e.id.replace(/-page$/, ''));
            return { inMenu: [...inMenu], other: all.filter((p) => !inMenu.has(p)) };
        });
        out.other = menu.other;
        for (const name of menu.inMenu.filter((p) => !only || only.includes(p))) {
            const row = { page: name };
            out.pages.push(row);
            try {
                await go(page, name);
                await page.waitForTimeout(700);
                if (!(await page.evaluate((n) => { const e = document.getElementById(n + '-page'); return !!e && e.classList.contains('active') && e.checkVisibility(); }, name))) { row.closed = true; continue; }
                await page.evaluate(() => window.scrollTo(0, 0));
                const before = await page.evaluate(paints), a = await picture(page, keep && path.join(keep, `cost-${name}-today.png`)), again = await picture(page);
                await page.evaluate(() => window.__look(true));
                await page.waitForTimeout(80);
                const after = await page.evaluate(paints), b = await picture(page, keep && path.join(keep, `cost-${name}-shared.png`));
                await page.evaluate(() => window.__look(false));
                // the content area: right of the menu and under the header, as it is without the look
                const box = await page.evaluate(() => { const r = document.querySelector('.page-content').getBoundingClientRect(); return { l: Math.max(0, r.left), t: Math.max(0, r.top), r: innerWidth, b: innerHeight }; });
                const differ = (x, y) => { let n = 0, all = 0; for (let v = Math.ceil(box.t); v < box.b; v++) for (let h = Math.ceil(box.l); h < box.r; h++) { const i = (v * x.w + h) * 3; all++; if (Math.max(Math.abs(x.data[i] - y.data[i]), Math.abs(x.data[i + 1] - y.data[i + 1]), Math.abs(x.data[i + 2] - y.data[i + 2])) > 6) n++; } return n / all; };
                row.changed = differ(a, b); row.noise = differ(a, again);
                // the ground is what shows at the right edge of the window, beside every sheet
                const edge = [{ l: box.r - 8, r: box.r - 1, t: box.t + 40, b: box.b - 4 }], g = [a, b].map((x) => colours(x, edge)[0][0]);
                row.ground = far(g[0], g[1]) > 4; row.groundWas = hex(g[0]); row.groundIs = hex(g[1]);
                for (const k of ['sheet', 'heading', 'button']) {
                    // the same elements stand in the same order. When a sheet starts or stops to have a colour, the lists differ in length
                    const same = before[k].length === after[k].length;
                    row[k] = { of: before[k].length, changed: same ? before[k].filter((v, i) => v !== after[k][i]).length : before[k].filter((v) => !after[k].includes(v)).length };
                }
                row.reached = row.ground || ['sheet', 'heading', 'button'].some((k) => row[k].changed > 0);
                // a part of the page that nothing reached still looks as it does today
                row.left = ['sheet', 'heading', 'button'].filter((k) => row[k].of && row[k].changed < row[k].of).map((k) => `${row[k].of - row[k].changed} ${k}${row[k].of - row[k].changed > 1 ? 's' : ''}`);
            } catch (e) { row.error = e.message.split('\n')[0].slice(0, 120); }
        }
    } finally { await browser.close(); }
    return out;
}

function showCost(r) {
    console.log('\nThe look in lines');
    for (const [f, v] of Object.entries(r.files)) console.log('  ' + f.padEnd(20), String(v.lines).padStart(5) + (v.added === undefined ? '' : `   a changed copy: ${v.added} lines added, ${v.removed} removed`));
    console.log(`  the shared part of look.css: ${r.shared} lines, ${r.rules} rules. Only these were used on the pages below, without look.js`);
    console.log('\n  page                     pixels   moved by itself  ground               sheets   headings  buttons   as today');
    for (const p of r.pages) console.log('  ' + p.page.padEnd(23), p.closed ? 'did not open, it asks for something first' : p.error ? 'FAILED ' + p.error : [(p.changed * 100).toFixed(0).padStart(5) + ' %', ((p.noise * 100).toFixed(1) + ' %').padStart(10), ('     ' + (p.ground ? p.groundWas + ' ' + p.groundIs : 'the same')).padEnd(26), ...['sheet', 'heading', 'button'].map((k) => (p[k].changed + '/' + p[k].of).padEnd(9)), (p.reached ? '' : 'NOT REACHED ') + p.left.join(', ')].join(' '));
    const seen = r.pages.filter((p) => !p.closed && !p.error);
    console.log(`  ${seen.filter((p) => p.reached).length} of ${seen.length} pages change with the shared part alone, ${seen.filter((p) => p.reached && !p.left.length).length} of them in every sheet, heading and button that was looked at.` + (r.pages.length > seen.length ? ` ${r.pages.length - seen.length} could not be looked at.` : '') + ` Not in the menu, left out: ${r.other.join(', ') || 'none'}.`);
}

module.exports = { WHERE, measure, show, cost, look, drawn, picture };
if (require.main === module) (async () => {
    const argv = process.argv.slice(2), opt = (n) => { const i = argv.indexOf(n); return i < 0 ? null : argv.splice(i, 2)[1]; }, flag = (n) => { const i = argv.indexOf(n); return i >= 0 && !!argv.splice(i, 1); };
    const json = opt('--json'), keep = opt('--pictures'), only = opt('--only'), today = flag('--today'), [state, ...shots] = argv, out = [];
    if (keep) fs.mkdirSync(keep, { recursive: true });
    if (state === 'cost') {
        const t = Date.now(), r = await cost(only && only.split(','), keep);
        showCost(r);
        console.log('  took ' + Math.round((Date.now() - t) / 1000) + ' s');
        if (json) fs.writeFileSync(json, JSON.stringify(r, null, 1));
        return;
    }
    for (const s of shots) {
        const t = Date.now();
        try { const r = await measure(state, s, today, keep); r.seconds = Math.round((Date.now() - t) / 100) / 10; show(r); console.log('       took ' + r.seconds + ' s'); out.push(r); } catch (e) { console.log('FAILED', s, e.stack.split('\n').slice(0, 3).join(' ')); process.exitCode = 1; }
    }
    if (json) fs.writeFileSync(json, JSON.stringify(out, null, 1));
})();
