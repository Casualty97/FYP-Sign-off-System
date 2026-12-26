// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Measures the Maintenance page: node measure.js <state> [width height] [dark] [twin] [plain]
// It prints short lines of numbers. A line that starts with HIT breaks a rule, and then the script ends with 1.
//   plain  measures the page of the product without the new look, to see which hits were there before.
// The numbers in front of the parts are the numbers of the rules: 5 the first screen, 6 words, 7 size and contrast,
// 8 cut or covered, 9 rest. Settings: see pictures.js.
const zlib = require('zlib');
const { launch, session, open, mustBe, VERDICT } = require('./pictures.js');

const REST_MS = 5000, MIN_SIZE = 12, TEXT_CONTRAST = 4.5, MARK_CONTRAST = 3, MOST_LINES = 40;
let hits = 0;
const line = (t) => console.log(t);
const hit = (t) => { hits++; if (hits <= MOST_LINES) console.log('HIT ' + t); else if (hits === MOST_LINES + 1) console.log('... more hits, only counted from here'); };

// ---------- the picture as numbers ----------
// Chrome writes a PNG with 8 bits and 3 or 4 values a pixel, so a small reader is enough
function readPng(buf) {
    let at = 8, w = 0, h = 0, n = 0;
    const parts = [];
    while (at < buf.length) {
        const size = buf.readUInt32BE(at), type = buf.toString('latin1', at + 4, at + 8), data = buf.subarray(at + 8, at + 8 + size);
        if (type === 'IHDR') {
            w = data.readUInt32BE(0); h = data.readUInt32BE(4); n = { 2: 3, 6: 4 }[data[9]];
            if (data[8] !== 8 || !n || data[12]) throw new Error('This kind of PNG cannot be read');
        } else if (type === 'IDAT') parts.push(data);
        at += size + 12;
    }
    const raw = zlib.inflateSync(Buffer.concat(parts)), row = w * n, px = Buffer.alloc(row * h);
    for (let y = 0; y < h; y++) {
        const f = raw[y * (row + 1)], from = y * (row + 1) + 1, to = y * row;
        for (let i = 0; i < row; i++) {
            const a = i >= n ? px[to + i - n] : 0, b = y ? px[to + i - row] : 0, c = y && i >= n ? px[to + i - row - n] : 0;
            let add = 0;
            if (f === 1) add = a;
            else if (f === 2) add = b;
            else if (f === 3) add = (a + b) >> 1;
            else if (f === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
            px[to + i] = raw[from + i] + add;
        }
    }
    return { w, h, n, px };
}

const light = (c) => { const [r, g, b] = c.map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const x = light(a), y = light(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const over = (ink, ground) => ink.slice(0, 3).map((v, i) => v * ink[3] + ground[i] * (1 - ink[3]));
const hex = (c) => '#' + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const apart = (a, b) => Math.max(...[0, 1, 2].map((i) => Math.abs(a[i] - b[i])));

// the most common colour in some boxes, without the pixels of a hole. Near colours are counted together first, because a
// soft change of colour has no pixel twice. not: the colour of the letters, which can win in a tight box with large letters
function common(img, boxes, { hole, not } = {}) {
    const groups = new Map();
    let all = 0;
    for (const b of boxes) {
        for (let y = Math.max(0, Math.floor(b.t)); y < Math.min(img.h, Math.ceil(b.b)); y++) {
            for (let x = Math.max(0, Math.floor(b.l)); x < Math.min(img.w, Math.ceil(b.r)); x++) {
                if (hole && x >= hole.l && x < hole.r && y >= hole.t && y < hole.b) continue;
                const i = (y * img.w + x) * img.n, c = (img.px[i] << 16) | (img.px[i + 1] << 8) | img.px[i + 2], k = c & 0xf0f0f0;
                if (!groups.has(k)) groups.set(k, { n: 0, of: new Map() });
                const g = groups.get(k);
                g.n++; all++;
                g.of.set(c, (g.of.get(c) || 0) + 1);
            }
        }
    }
    if (!all) return null;
    const colour = (g) => { const c = [...g.of].sort((a, b) => b[1] - a[1])[0][0]; return [c >> 16, (c >> 8) & 255, c & 255]; };
    const best = [...groups.values()].sort((a, b) => b.n - a.n).slice(0, 4).map((g) => ({ c: colour(g), share: g.n / all }));
    if (not && best.length > 1 && apart(best[0].c, over(not, best[1].c)) < 24) { const next = best.slice(1).find((x) => x.share > 0.15 && apart(x.c, best[0].c) >= 24); if (next) return next.c; }
    return best[0].c;
}

// ---------- inside the page ----------
// Reads everything the rules need at one moment. All boxes are counted from the top left corner of the whole page
function inPage() {
    const X = scrollX, Y = scrollY, W = document.documentElement.clientWidth, H = innerHeight;
    const dot = document.createElement('canvas').getContext('2d', { willReadFrequently: true }), kept = {};
    const rgba = (c) => {
        if (kept[c]) return kept[c];
        dot.clearRect(0, 0, 1, 1); dot.fillStyle = '#000'; dot.fillStyle = c; dot.fillRect(0, 0, 1, 1);
        const d = dot.getImageData(0, 0, 1, 1).data;
        return (kept[c] = [d[0], d[1], d[2], d[3] / 255]);
    };
    const box = (r) => ({ l: r.left + X, t: r.top + Y, r: r.right + X, b: r.bottom + Y });
    const cross = (a, b) => ({ l: Math.max(a.l, b.l), t: Math.max(a.t, b.t), r: Math.min(a.r, b.r), b: Math.min(a.b, b.b) });
    const wide = (b) => b.r - b.l, high = (b) => b.b - b.t, there = (b) => wide(b) > 1 && high(b) > 1;
    const seen = (el) => el.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    const up = (el) => el.parentElement || (el.getRootNode().host || null);
    const name = (el) => {
        const one = (e) => e.id ? '#' + e.id : e.localName + [...e.classList].slice(0, 2).map((c) => '.' + c).join('') + (e.dataset.node ? `[${e.dataset.node}]` : e.dataset.step ? `[${e.dataset.step}]` : e.dataset.k ? `[${e.dataset.k}]` : '');
        const out = [one(el)];
        for (let e = up(el); e && e !== document.body && out.length < 3 && !out[0].startsWith('#'); e = up(e)) if (e.id || e.classList.length) out.unshift(one(e));
        return out.join(' ');
    };
    const faded = (el) => { let o = 1; for (let e = el; e; e = up(e)) o *= Number(getComputedStyle(e).opacity); return o; };
    const ink = (c, el) => { const v = rgba(c).slice(); v[3] *= faded(el); return v; };
    // the parents that cut what stands outside of them. moves: a parent that can be scrolled shows the rest later
    const clips = new Map();
    const cutters = (el) => {
        if (clips.has(el)) return clips.get(el);
        const s = getComputedStyle(el), mine = [];
        // an element without a box of its own (display: contents, a plain word in a line) cuts nothing
        if (el !== document.body && el !== document.documentElement && !/^(contents|inline)$/.test(s.display)) {
            const cx = s.overflowX !== 'visible', cy = s.overflowY !== 'visible', old = s.clip && s.clip !== 'auto', path = s.clipPath && s.clipPath !== 'none';
            if (cx || cy || old || path) {
                const b = box(el.getBoundingClientRect()), far = 1e6;
                mine.push({ el, l: cx || old || path ? b.l : -far, r: cx || old || path ? b.r : far, t: cy || old || path ? b.t : -far, b: cy || old || path ? b.b : far,
                    mx: /auto|scroll/.test(s.overflowX), my: /auto|scroll/.test(s.overflowY), tiny: old || (path && /inset\(5|inset\(100/.test(s.clipPath)) || wide(b) <= 2 || high(b) <= 2 });
            }
        }
        // a fixed element is not cut by the parents around it, a freely placed one only from the parent on that it is placed in
        let next = s.position === 'fixed' ? null : up(el);
        if (s.position === 'absolute') while (next) { const n = getComputedStyle(next); if (n.display !== 'contents' && (n.position !== 'static' || n.transform !== 'none')) break; next = up(next); }
        const rest = next ? cutters(next) : [];
        clips.set(el, mine.concat(rest));
        return clips.get(el);
    };

    // every text that is shown, also in fields and in front of or behind an element (::before, ::after)
    const texts = [], gone = [];
    const addText = (el, words, rects, colour, size, kind, count) => {
        const cut = cutters(el);
        if (cut.some((c) => c.tiny)) return;
        const whole = rects.map(box).filter(there), shown = whole.map((r) => cut.reduce(cross, r)).filter(there);
        if (!whole.length) return;
        const at = name(el);
        // out of sight inside a parent that hides it, and no scrolling can bring it back
        if (!shown.length) { if (cut.some((c) => !c.mx && !c.my) && !el.closest('.sidebar')) gone.push({ at, words }); return; }
        let lost = 0, by = '';
        whole.forEach((r) => cut.forEach((c) => {
            const dx = c.mx ? 0 : Math.max(c.l - r.l, r.r - c.r), dy = c.my ? 0 : Math.max(c.t - r.t, r.b - c.b) - size * 0.3;
            if (Math.max(dx, dy) > Math.max(lost, 1)) { lost = Math.max(dx, dy); by = name(c.el); }
        }));
        const moves = cut.some((c) => c.mx), outside = moves ? 0 : Math.max(0, ...shown.map((r) => Math.max(-r.l, r.r - W)));
        texts.push({ el, at, words, rects: shown, ink: ink(colour, el), size, kind, count, lost, by, outside, off: !!el.closest(':disabled, [aria-disabled="true"], [inert]') });
    };
    const scaleOf = (el) => {
        if (el instanceof SVGElement) { const m = el.getScreenCTM && el.getScreenCTM(); return m ? Math.hypot(m.b, m.d) : 1; }
        return el.offsetHeight > 4 ? el.getBoundingClientRect().height / el.offsetHeight : 1;
    };
    let withHidden = 0;
    const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
        const t = walk.currentNode, el = t.parentElement, words = t.textContent.trim().replace(/\s+/g, ' ');
        if (!words || /^(script|style|noscript|option|template)$/i.test(el.localName) || !seen(el)) continue;
        const s = getComputedStyle(el), r = document.createRange();
        r.selectNodeContents(t);
        const all = r.getBoundingClientRect(), count = (t.textContent.match(/\S*[\p{L}\p{N}]\S*/gu) || []).length;
        if (all.width >= 2 && all.height >= 2 && all.top < H && all.bottom > 0 && !el.closest('.sidebar')) withHidden += count;
        const colour = el instanceof SVGElement ? s.fill : s.webkitTextFillColor || s.color;
        addText(el, words, [...r.getClientRects()], colour, parseFloat(s.fontSize) * Math.min(1, scaleOf(el)), 'text', count);
    }
    document.querySelectorAll('input:not([type=checkbox], [type=radio], [type=range], [type=hidden], [type=color], [type=file]), textarea, select').forEach((el) => {
        const empty = !el.value, words = el.localName === 'select' ? (el.selectedOptions[0] || {}).text : el.value || el.placeholder;
        if (!words || !seen(el)) return;
        const s = getComputedStyle(el), own = empty && el.placeholder ? getComputedStyle(el, '::placeholder') : s, b = el.getBoundingClientRect();
        // the words of a password field are never read
        addText(el, el.type === 'password' ? 'password' : words, [new DOMRect(b.left + parseFloat(s.paddingLeft), b.top + 3, Math.max(4, b.width - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)), b.height - 6)], own.color, parseFloat(own.fontSize), 'field', 0);
    });

    // marks: shapes cut out of a colour (a mask), and the icons that say a state or are the whole of a button
    const marks = [], edges = [];
    const addMark = (el, r, colour, pseudo) => {
        const b = box(r), cut = cutters(el);
        if (wide(b) < 6 || high(b) < 6 || wide(b) > 120 || high(b) > 120 || cut.some((c) => c.tiny) || !there(cut.reduce(cross, b)) || el.closest(':disabled')) return;
        const v = ink(colour, el);
        if (v[3] > 0.02) marks.push({ at: name(el) + (pseudo || ''), box: b, ink: v });
    };
    document.body.querySelectorAll('*').forEach((el) => {
        if (el.closest('svg') && el.localName !== 'svg') return;
        if (!seen(el)) return;
        ['', '::before', '::after'].forEach((p) => {
            const s = getComputedStyle(el, p || null);
            if (p && (s.content === 'none' || s.content === 'normal' || s.display === 'none')) return;
            const mask = s.maskImage || s.webkitMaskImage;
            // the place of a ::before is not known to the page, so the box of its element stands for it
            if (mask && mask !== 'none' && /url\(/.test(mask)) addMark(el, el.getBoundingClientRect(), s.backgroundColor, p);
            const said = p && /^"(.*)"$/.exec(s.content);
            if (said && /[\p{L}\p{N}]/u.test(said[1])) addText(el, said[1], [el.getBoundingClientRect()], s.color, parseFloat(s.fontSize), p, 0);
        });
        const s = getComputedStyle(el);
        if (el.localName === 'svg') {
            const button = el.closest('button, a, summary');
            if (el.closest('.mt-band-ic, .mt-step-ic, .mt-n-ic') || (button && !button.innerText.trim())) addMark(el, el.getBoundingClientRect(), s.stroke !== 'none' ? s.stroke : s.fill === 'none' ? s.color : s.fill, '');
            return;
        }
        // a button or field with a line all around has to be seen as one. Without a line on all four sides it is plain text
        if (!el.matches('button, input, select, textarea, a[class], summary') || el.matches(':disabled')) return;
        const sides = ['Top', 'Right', 'Bottom', 'Left'], b = box(el.getBoundingClientRect()), cut = cutters(el);
        if (!sides.every((x) => parseFloat(s['border' + x + 'Width']) > 0 && s['border' + x + 'Style'] !== 'none') || !there(cut.reduce(cross, b)) || cut.some((c) => c.tiny)) return;
        const v = ink(s.borderLeftColor, el);
        if (v[3] > 0.02) edges.push({ at: name(el), words: (el.innerText || el.placeholder || el.getAttribute('aria-label') || '').trim().replace(/\s+/g, ' ').slice(0, 40), box: b, ink: v, width: parseFloat(s.borderLeftWidth) });
    });

    // ---------- 5: the first screen ----------
    const $ = (q) => { const el = document.querySelector(q); return el && seen(el) ? el : null; };
    // what is left of an element after its parents cut it
    const shown = (el, letter) => {
        if (!el) return null;
        const range = document.createRange();
        range.selectNodeContents(el);
        const b = cutters(el).filter((c) => c.el !== el).reduce(cross, box((letter ? range : el).getBoundingClientRect()));
        return there(b) ? b : null;
    };
    const twin = $('#mt-twin'), figure = shown(twin ? $('#mt-twin-stage') : $('#mt-map'));
    // letter: where the words end, because the box around them can be higher
    const place = (key, q, letter) => { const all = [...document.querySelectorAll(q)].filter(seen).map((e) => shown(e, letter)).filter(Boolean); return all.length ? { key, b: Math.max(...all.map((r) => r.b)), n: all.length } : { key, b: null, n: 0 }; };
    const first = [
        { key: 'picture', b: figure && figure.b, n: 1 }, place('headline', '#mt-verdict', true), place('next step', '#mt-fault .mt-go-q', true),
        place('its button', '#mt-fault .mt-btn.is-main'), place('found line', '#mt-f-title', true), place('flagged line', '#mt-fault .mt-flag, #mt-fault .mt-found', true), place('five steps', '#mt-steps .mt-step')
    ];
    // the times: when it was found, and the entries of today wherever the look puts them
    const rows = typeof miFeedRows === 'function' ? miFeedRows().slice(0, 3) : [];
    first.push(place('found time', '#mt-f-sub', true));
    const isTime = (t) => /\d{1,2}[:.]\d{2}\s*([ap]m)?/i.test(t.words);
    const titles = texts.filter((t) => rows.some((r) => r.title === t.words) && !t.el.closest('#mt-fault, #mt-time'));
    const clock = titles.map((t) => {
        // the nearest time beside or under the title
        const near = texts.filter((x) => isTime(x) && !x.el.closest('#mt-fault, #mt-time, #mt-band')).map((x) => ({ x, d: Math.abs(x.rects[0].t - t.rects[0].t) })).filter((x) => x.d < 60).sort((a, b) => a.d - b.d)[0];
        return near ? Math.max(...near.x.rects.map((r) => r.b)) : null;
    });
    first.push({ key: 'today, titles', b: titles.length ? Math.max(...titles.flatMap((t) => t.rects.map((r) => r.b))) : null, n: titles.length });
    first.push({ key: 'today, times', b: clock.some((v) => v !== null) ? Math.max(...clock.filter((v) => v !== null)) : null, n: clock.filter((v) => v !== null).length });

    // ---------- 6: words on the first screen ----------
    const words = { header: 0, headline: 0, day: 0, figure: 0, menu: 0 };
    texts.forEach((t) => {
        if (!t.count || !t.rects.some((r) => r.t < Y + H && r.b > Y)) return;
        const r = t.rects[0], mid = (r.t + r.b) / 2, el = t.el;
        const part = el.closest('.sidebar') ? 'menu' : el.closest('.admin-header') ? 'header' : el.closest('#mt-map, #mt-twin, #mt-path') || (figure && r.l >= figure.l - 4 && r.r <= figure.r + 4 && mid > figure.t - 48) ? 'figure'
            : el.closest('#mt-band, .mt-header, .mt-eff, .mt-go') || (figure && mid < figure.t) ? 'headline' : 'day';
        words[part] += t.count;
    });

    // ---------- 8: the map, covered texts ----------
    const say = [];
    const letters = (t, r) => ({ l: r.l + 0.5, r: r.r - 0.5, t: r.t + high(r) * 0.2, b: r.b - high(r) * 0.05 }); // the letters are lower than their line box
    const meet = (a, b, by) => { const c = cross(a, b); return wide(c) > by && high(c) > by; };
    let lines = 0;
    if (figure && !twin) {
        const map = $('#mt-map'), parts = [...map.querySelectorAll('.mt-node')].filter(seen);
        const names = texts.filter((t) => t.el.closest('#mt-map') && !t.el.closest('.mt-tile'));
        const pics = parts.map((n) => ({ id: n.dataset.node, b: box((n.querySelector('.mt-n-ic') || n).getBoundingClientRect()) }));
        names.forEach((t) => pics.forEach((p) => t.rects.some((r) => meet(letters(t, r), p.b, 1)) && say.push(`name "${t.words}" stands on the part ${p.id}`)));
        // the two ends of each line, so a line may touch only its own parts
        const ENDS = { ta: ['tablets', 'admin'], ad: ['admin', 'database'], dt: ['database', 'tree'], dp: ['database', 'pledge'], ae: ['admin', 'email'], da: ['database', 'archive'], ia: ['ai', 'admin'], kt: ['kiosk', 'tree'], kp: ['kiosk', 'pledge'] };
        map.querySelectorAll('path[data-e]').forEach((p) => {
            if (!seen(p) || !p.getAttribute('d') || getComputedStyle(p).stroke === 'none') return;
            lines++;
            const m = p.getScreenCTM(), long = p.getTotalLength(), found = new Set(), key = p.dataset.e;
            for (let d = 0; d <= long; d += 2) {
                const q = p.getPointAtLength(d).matrixTransform(m), x = q.x + X, y = q.y + Y, inside = (b, by) => x > b.l + by && x < b.r - by && y > b.t + by && y < b.b - by;
                names.forEach((t) => t.rects.some((r) => inside(letters(t, r), 0)) && found.add(`line ${key} crosses the name "${t.words}"`));
                pics.forEach((c) => !(ENDS[key] || []).includes(c.id) && inside(c.b, 3) && found.add(`line ${key} crosses the part ${c.id}`));
            }
            say.push(...found);
        });
    }
    for (let i = 0; i < texts.length; i++) {
        for (let j = i + 1; j < texts.length; j++) {
            const a = texts[i], b = texts[j];
            if (a.kind.startsWith('::') || b.kind.startsWith('::')) continue;
            if (a.rects.some((r) => b.rects.some((q) => meet(letters(a, r), letters(b, q), 2)))) say.push(`"${a.words.slice(0, 40)}" and "${b.words.slice(0, 40)}" overlap (${a.at})`);
        }
    }
    const width = Math.max(document.documentElement.scrollWidth, document.body.scrollWidth);
    const widest = width > W + 1 ? [...document.body.querySelectorAll('*')].filter((e) => seen(e) && e.getBoundingClientRect().right + X > W + 1 && !cutters(e).some((c) => c.mx)).slice(0, 3).map(name) : [];
    // a part inside the page that can be pushed sideways, and the first words that stand outside of it
    const slides = [...document.body.querySelectorAll('*')].filter((e) => e.clientWidth > 2 && e.scrollWidth > e.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(e).overflowX) && seen(e)).map((e) => {
        const edge = e.getBoundingClientRect().right + X, out = [];
        const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
        while (w.nextNode() && out.length < 3) { const q = document.createRange(); q.selectNodeContents(w.currentNode); if (w.currentNode.data.trim() && seen(w.currentNode.parentElement) && q.getBoundingClientRect().right + X > edge + 1) out.push('"' + w.currentNode.data.trim().slice(0, 30) + '"'); }
        return { at: name(e), by: e.scrollWidth - e.clientWidth, out };
    });
    // a parent that hides what is wider than itself, with words in it
    const tight = new Set(texts.flatMap((t) => { const out = []; for (let e = t.el; e && e !== document.body; e = up(e)) if (e.clientWidth > 2 && e.scrollWidth > e.clientWidth + 1 && /hidden|clip/.test(getComputedStyle(e).overflowX)) out.push(e); return out; }));

    // elements over a text, asked at the middle of each text. The page is scrolled for it and put back at the end
    const later = texts.map((t, i) => ({ i, x: (t.rects[0].l + t.rects[0].r) / 2, y: (t.rects[0].t + t.rects[0].b) / 2 }));
    window.__texts = texts;
    const flat = ({ el, ...t }) => t;
    return { W, H, height: document.documentElement.scrollHeight, texts: texts.map(flat), gone, marks, edges, first, figure, words, withHidden, say, lines, width, widest, slides, tight: [...tight].map((e) => ({ at: name(e), by: e.scrollWidth - e.clientWidth })), later };
}

// what lies on top of the middle of each text
function covered(later) {
    const out = [], H = innerHeight, back = scrollY, pages = Math.ceil(document.documentElement.scrollHeight / H);
    const paints = (e) => { if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: true })) return false; const s = getComputedStyle(e); return /^(img|canvas|svg|video)$/.test(e.localName) || s.backgroundImage !== 'none' || !/, 0\)$|transparent|\/ 0\)$/.test(s.backgroundColor); };
    const floats = (e) => { for (; e; e = e.parentElement) if (/fixed|sticky/.test(getComputedStyle(e).position)) return true; return false; };
    const done = new Set(), all = document.createElement('style');
    // an element that lets the pointer through still covers what is under it
    all.textContent = '*, html[data-look] * { pointer-events: auto !important; }';
    document.head.append(all);
    for (let k = 0; k < pages; k++) {
        window.scrollTo({ top: k * H, behavior: 'instant' });
        const from = scrollY;
        for (const q of later) {
            const el = window.__texts[q.i].el, y = q.y - from, x = q.x - scrollX;
            if (done.has(q.i) || y < 0 || y >= H || x < 0 || x >= innerWidth) continue;
            done.add(q.i);
            // from the top down to the text itself: the first one that paints something is the cover
            const stack = document.elementsFromPoint(x, y), own = stack.findIndex((e) => e.contains(el) || el.contains(e));
            const top = stack.slice(0, own < 0 ? undefined : own).find((e) => paints(e) && !(from > 0 && floats(e) && !floats(el)));
            if (!top) continue;
            out.push(`"${window.__texts[q.i].words.slice(0, 40)}" is covered by ${top.id ? '#' + top.id : top.localName + '.' + [...top.classList].slice(0, 2).join('.')}`);
        }
    }
    window.scrollTo({ top: back, behavior: 'instant' });
    return out;
}

// ---------- 9: counts what moves ----------
const COUNTER = () => {
    const own = window.requestAnimationFrame.bind(window), n = (window.__rest = { frames: 0, changes: [] });
    window.requestAnimationFrame = (f) => { n.frames++; return own(f); };
    new MutationObserver((list) => { const at = performance.now(); list.forEach((m) => { const e = m.target.nodeType === 1 ? m.target : m.target.parentElement; n.changes.push([at, e ? e.id || e.closest('[id]')?.id || e.localName : 'removed']); }); })
        .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
};
const moving = () => document.getAnimations().filter((a) => a.playState === 'running').map((a) => { const e = a.effect && a.effect.target; return (a.animationName || a.transitionProperty || 'script') + ' on ' + (e ? (e.id ? '#' + e.id : e.localName + [...e.classList].slice(0, 2).map((c) => '.' + c).join('')) + (a.effect.pseudoElement || '') : '?'); });
const startRest = () => { window.__rest.frames = 0; window.__rest.changes = []; };
const endRest = () => {
    const { frames, changes } = window.__rest;
    // changes that come together are one moment, for example one new reading
    let last = -1e9, moments = 0;
    const where = {};
    changes.forEach(([at, id]) => { if (at - last > 250) moments++; last = at; where[id] = (where[id] || 0) + 1; });
    return { frames, moments, changes: changes.length, where: Object.entries(where).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => k + ' ' + v).join(', ') };
};

async function main() {
    const args = process.argv.slice(2), state = args.shift(), nums = args.filter((a) => /^\d+$/.test(a)).map(Number), has = (w) => args.includes(w);
    const odd = args.filter((a) => !/^\d+$/.test(a) && !['dark', 'twin', 'plain'].includes(a));
    if (!VERDICT[state] || odd.length || ![0, 2].includes(nums.length)) throw new Error('Use: node measure.js <' + Object.keys(VERDICT).join('|') + '> [width height] [dark] [twin] [plain]');
    const [w, h] = nums.length ? nums : [1440, 900], shot = { page: 'maintenance', w, h, theme: has('dark') ? 'dark' : 'light', twin: has('twin') }, plain = has('plain');
    const fault = state === 'kioskdown' || state === 'slow', browser = await launch(shot.twin);
    try {
        const kept = await session(browser), { page, ctx, errors } = await open(browser, kept, shot, { plain });
        await mustBe(page, state);
        const m = await page.evaluate(inPage), png = await page.screenshot({ fullPage: true }), img = readPng(png), hidden = await page.evaluate(covered, m.later);
        line(`${state} ${w}x${h} ${shot.theme}${shot.twin ? ' twin' : ''}${plain ? ' plain' : ''}, page ${m.height} high, ${m.texts.length} texts`);
        await ctx.close();

        // 5. The rule holds beside each other from 1025 on. Below that only the answer and the next step have to be there at once
        const wide = w > 1024, must = wide ? null : ['headline', 'next step', 'its button'];
        line('5 lower edges, window ' + m.H + ': ' + m.first.map((f) => f.key + ' ' + (f.b === null ? 'not shown' : Math.round(f.b))).join(', '));
        if (m.figure) line(`5 picture ${Math.round(m.figure.r - m.figure.l)} x ${Math.round(m.figure.b - m.figure.t)}, from x ${Math.round(m.figure.l)}`);
        // a fault that is open already need not stand under today again, so a missing entry there is only printed
        if (fault) {
            m.first.filter((f) => !must || must.includes(f.key)).forEach((f) => {
                if (f.b === null) { if (!/^(flagged|today)/.test(f.key)) hit(`5 ${f.key} is not on the page`); } else if (f.b > m.H) hit(`5 ${f.key} ends at ${Math.round(f.b)}, the window at ${m.H}`);
            });
        }
        if (w === 1440 && (!m.figure || m.figure.r - m.figure.l < 699.5)) hit('5 the picture is less than 700 wide');

        // 6
        const { menu, ...parts } = m.words, sum = Object.values(parts).reduce((a, b) => a + b, 0), most = fault ? 160 : 120;
        line(`6 words on the first screen without the menu: ${sum} (${Object.entries(parts).map(([k, v]) => k + ' ' + v).join(', ')}), menu ${menu}. ${m.withHidden} with the texts only a screen reader reads`);
        if (w === 1440 && h === 900 && sum > most) hit(`6 ${sum} words, the most is ${most}`);

        // 7
        const about = (t) => `${t.at} "${t.words.slice(0, 50)}"`;
        let low = 99, small = 99, skipped = 0;
        m.texts.filter((t) => !t.off).forEach((t) => {
            small = Math.min(small, t.size);
            if (t.size < MIN_SIZE - 0.01) hit(`7 size ${t.size.toFixed(1)}: ${about(t)}`);
            // letters without a colour of their own (a picture behind the letters) cannot be measured
            const ground = t.ink[3] < 0.02 ? null : common(img, t.rects, { not: t.ink });
            if (!ground) { skipped++; return; }
            const c = contrast(over(t.ink, ground), ground);
            low = Math.min(low, c);
            if (c < TEXT_CONTRAST - 0.005) hit(`7 contrast ${c.toFixed(2)} (${hex(over(t.ink, ground))} on ${hex(ground)}): ${about(t)}`);
        });
        const grow = (b, by) => ({ l: b.l - by, t: b.t - by, r: b.r + by, b: b.b + by });
        let lowMark = 99, lowEdge = 99;
        m.marks.forEach((k) => {
            const ground = common(img, [grow(k.box, 2)], { not: k.ink });
            const c = ground ? contrast(over(k.ink, ground), ground) : 99;
            lowMark = Math.min(lowMark, c);
            if (c < MARK_CONTRAST - 0.005) hit(`7 mark ${c.toFixed(2)} (${hex(over(k.ink, ground))} on ${hex(ground)}): ${k.at}`);
        });
        m.edges.forEach((k) => {
            // the ground is what lies around the button. A filled button may stand out by its filling instead of its line
            const out = common(img, [grow(k.box, 5)], { hole: grow(k.box, 1) }), fill = common(img, [grow(k.box, -k.width - 1)]);
            if (!out) return;
            const c = Math.max(contrast(over(k.ink, out), out), fill ? contrast(fill, out) : 0);
            lowEdge = Math.min(lowEdge, c);
            if (c < MARK_CONTRAST - 0.005) hit(`7 edge ${c.toFixed(2)} (${hex(over(k.ink, out))} on ${hex(out)}): ${k.at} "${k.words}"`);
        });
        const show = (v) => (v === 99 ? 'none' : v.toFixed(2));
        line(`7 smallest text ${small.toFixed(1)}, lowest contrast: text ${show(low)}, marks ${show(lowMark)} (${m.marks.length}), edges ${show(lowEdge)} (${m.edges.length}), not measured ${skipped}`);

        // 8
        line(`8 page ${m.width} wide in a window of ${m.W}, ${m.lines} lines of the map followed, ${m.gone.length} texts out of sight${m.gone.length ? ': ' + m.gone.slice(0, 3).map(about).join(', ') : ''}`);
        if (m.width > m.W + 1) hit(`8 the page scrolls sideways by ${m.width - m.W}: ${m.widest.join(', ')}`);
        m.slides.forEach((x) => hit(`8 ${x.at} scrolls sideways by ${x.by}${x.out.length ? ', outside: ' + x.out.join(', ') : ''}`));
        m.texts.filter((t) => t.outside > 1).forEach((t) => hit(`8 ${Math.round(t.outside)} px outside the window: ${about(t)}`));
        m.texts.filter((t) => t.lost > 1).forEach((t) => hit(`8 ${Math.round(t.lost)} px cut by ${t.by}: ${about(t)}`));
        m.tight.filter((t) => !m.texts.some((x) => x.lost > 1 && x.by === t.at)).forEach((t) => hit(`8 ${t.by} px too wide for itself: ${t.at}`));
        [...new Set(m.say), ...hidden].forEach((t) => hit('8 ' + t));

        // 9. With movement allowed, beside the page of the product as it is, at the same time
        const both = [];
        for (const p of plain ? [true] : [false, true]) both.push(await open(browser, kept, shot, { plain: p, motion: true, init: COUNTER }));
        await both[0].page.waitForTimeout(3000);
        const early = await Promise.all(both.map((x) => x.page.evaluate(moving)));
        await Promise.all(both.map((x) => x.page.evaluate(startRest)));
        await both[0].page.waitForTimeout(REST_MS);
        // what runs at the start and at the end never stops. A short change after a new reading is no movement at rest
        const [mine, before = mine] = await Promise.all(both.map(async (x, i) => {
            const now = await x.page.evaluate(moving);
            return { ...await x.page.evaluate(endRest), moving: now.filter((a) => early[i].includes(a)) };
        }));
        const tell = (r) => `${r.changes} changes in ${r.moments} moments (${r.where || 'none'}), ${r.frames} frames asked, ${r.moving.length} running`;
        line('9 in 5 seconds: ' + tell(mine));
        if (!plain) line('9 the product alone: ' + tell(before));
        [...new Set(mine.moving)].forEach((a) => hit('9 runs at rest: ' + a + (!plain && before.moving.includes(a) ? ' (also in the product)' : '')));
        // the two pages ask for news at different times, so two moments more are no difference
        if (mine.moments > before.moments + 2) hit(`9 ${mine.moments} moments of change, the product alone has ${before.moments}`);
        if (mine.frames > before.frames + 10) hit(`9 ${mine.frames} frames asked, the product alone asks for ${before.frames}`);
        [...errors, ...both.flatMap((x) => x.errors)].forEach((e) => hit('error on the page: ' + e));
    } finally { await browser.close(); }
    line(hits ? hits + ' hits' : 'no hits');
    if (hits) process.exitCode = 1;
}

main().catch((e) => { console.error('FAILED: ' + e.message.split('\n')[0]); process.exit(1); });
// <Jun Kai end>
