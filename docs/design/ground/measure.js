// Owner: Role 3, Jun Kai.
// Measures the points 5 to 10 of the design task that need no people.
//   node measure.js [state,state | live] [only=5,6,7,8,9,10] [look=0] [size=1440x900]
// GROUND_SNAPS is a folder with recorded answers (snap-<state>.json). Without it, or with "live", the running copy is used.
// look=0 measures the page as it is today. The points 9 and 10 always use the running copy.
const fs = require('fs');
const path = require('path');
const sharp = require('sharp');
const s = require('./shots.js');

const SNAPS = process.env.GROUND_SNAPS || '';
const args = process.argv.slice(2);
const opt = Object.fromEntries(args.filter((a) => a.includes('=')).map((a) => a.split('=')));
const word = args.find((a) => !a.includes('='));
const LIVE = !SNAPS || word === 'live';
const LOOK = opt.look !== '0';
const only = (opt.only || '5,6,7,8,9,10').split(',');

// where the parts of the page are found; the first five are looked up in this order
const PARTS = {
    header: '.admin-header',
    menu: '#admin-sidebar',
    help: '#mt-fault-slot, #mt-part-slot, #mt-local',
    title: '.mt-header, #mt-band, .ui-page-header, #wg-answer',
    drawing: '#gl-scene, .gl-scene, #mt-steps, #mt-path',
    marks: '.gl-mark, .mt-step-ic > i, #mt-status > i, .mt-band-ic',
    blocks: '.gl-part, .gl-wall, .mt-step, .mt-node'
};
const SIZES = {
    '1440x900': { w: 1440, h: 900 }, '390x844': { w: 390, h: 844, phone: true },
    '1920x1080': { w: 1920, h: 1080 }, '1366x768': { w: 1366, h: 768 }, '1280x720': { w: 1280, h: 720 }, '1024x700': { w: 1024, h: 700 }, '960x600': { w: 960, h: 600 },
    'zoom1.25': { w: 1152, h: 720, scale: 1.25 }, 'zoom1.5': { w: 960, h: 600, scale: 1.5 }, zoom2: { w: 720, h: 450, scale: 2 }
};
const MAIN = opt.size || '1440x900';
if (!SIZES[MAIN]) { const [w, h] = MAIN.split('x').map(Number); SIZES[MAIN] = { w, h, phone: w < 500 }; }

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const table = (rows) => {
    const wide = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i] ?? '').length)));
    rows.forEach((r) => console.log('  ' + r.map((c, i) => String(c ?? '').padEnd(wide[i])).join('  ').trimEnd()));
};
// at most six at once
async function side(list, work, most = 6) {
    const out = [], queue = list.map((x, i) => [x, i]);
    await Promise.all(Array.from({ length: Math.min(most, queue.length) }, async () => {
        for (let n = queue.shift(); n; n = queue.shift()) out[n[1]] = await work(n[0]);
    }));
    return out;
}

// ---------- the page ----------
async function page(browser, { state, size, theme = 'light', look = LOOK, name = 'maintenance', still = false }) {
    const ctx = await s.open(browser, { ...SIZES[size], dark: theme === 'dark', still });
    const p = await ctx.newPage();
    if (LIVE) await s.room(ctx);
    else {
        const snap = JSON.parse(fs.readFileSync(path.join(SNAPS, 'snap-' + state + '.json'), 'utf8'));
        await p.clock.install({ time: snap.at });
        await p.route('**/api/**', (r) => {
            const u = new URL(r.request().url()), got = snap.got;
            const a = got[u.pathname + u.search] || got[Object.keys(got).find((k) => k.split('?')[0] === u.pathname)];
            if (!a) return r.abort();
            if (r.request().method() !== 'GET') return r.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true}' });
            return r.fulfill({ status: a.status, contentType: a.type || 'application/json', body: Buffer.from(a.body, 'base64') });
        });
    }
    await p.goto(s.ADMIN + '/admin#' + name);
    await s.ready(p, name);
    if (state === 'kioskdown') await p.waitForSelector('#mt-fault .mt-go-q', { timeout: 8000 }).catch(() => console.log('  note: the help is not open in "kioskdown"'));
    if (look) await s.putLook(p);
    await pause(900);
    await s.calm(p);
    await p.evaluate(tools, PARTS);
    return p;
}

// ---------- runs in the page ----------
function tools(PARTS) {
    const force = document.createElement('style');
    force.textContent = 'html:not(#a#b#c#d) *, html:not(#a#b#c#d) *::before { pointer-events: auto !important; }';
    const alpha = (c) => { const m = c.match(/rgba?\([^)]*[,/]\s*([\d.]+%?)\)$/); return !m || (c.startsWith('rgb(') && !c.includes('/')) ? 1 : m[1].endsWith('%') ? parseFloat(m[1]) / 100 : Number(m[1]); };
    const opaque = (e) => {
        if (/^(IMG|CANVAS|VIDEO|IFRAME)$/i.test(e.tagName)) return true;
        if (e instanceof SVGGeometryElement) return true;
        const c = getComputedStyle(e);
        return c.backgroundColor !== 'rgba(0, 0, 0, 0)' && alpha(c.backgroundColor) * Number(c.opacity) > 0.5 && c.maskImage === 'none';
    };
    const seen = (e) => e.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    // the point belongs to this element and nothing solid lies over it; clipped and covered places are not in the list
    const shownAt = (e, x, y) => {
        if (x < 0 || y < 0 || x >= innerWidth || y >= innerHeight) return false;
        for (const h of document.elementsFromPoint(x, y)) {
            if (h === e || e.contains(h)) return true;
            if (!h.contains(e) && opaque(h)) return false;
        }
        return false;
    };
    const partOf = (e) => ['header', 'menu', 'help', 'title', 'drawing'].find((k) => e.closest(PARTS[k])) || 'rest';
    const chain = (e) => { let o = 1; for (let n = e; n && n.nodeType === 1; n = n.parentElement) o *= Number(getComputedStyle(n).opacity); return o; };
    const name = (e) => e.tagName.toLowerCase() + (e.id ? '#' + e.id : '') + (typeof e.className === 'string' && e.className ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : '');
    const scale = (e) => {
        if (e instanceof SVGElement && e.getScreenCTM) { const m = e.getScreenCTM(); return m ? Math.hypot(m.b, m.d) : 1; }
        let k = 1;
        for (let n = e; n; n = n.parentElement) { const c = getComputedStyle(n); if (c.transform !== 'none') { const m = new DOMMatrix(c.transform); k *= Math.hypot(m.c, m.d); } }
        return k * (e.currentCSSZoom || 1);
    };
    const box = (r) => ({ x: r.left, y: r.top, w: r.width, h: r.height });
    const items = new WeakMap();
    let count = 0;
    const id = (n) => { if (!items.has(n)) items.set(n, ++count); return items.get(n); };

    // every text the eye can see now: its words, one box for each line, size and colour
    function texts() {
        document.head.append(force);
        const out = [];
        const add = (e, key, text, words, rects, style, extra) => out.push(Object.assign({
            id: key, text: text.trim().replace(/\s+/g, ' ').slice(0, 70), words, rects, part: partOf(e), at: name(e),
            size: parseFloat(style.fontSize) * scale(e), color: e instanceof SVGElement ? style.fill : style.webkitTextFillColor || style.color, opacity: chain(e),
            off: !!e.closest('[disabled], [aria-disabled="true"]')
        }, extra));
        const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
        for (let n = walk.nextNode(); n; n = walk.nextNode()) {
            const e = n.parentElement;
            if (!n.data.trim() || !e || /^(SCRIPT|STYLE|TEMPLATE|NOSCRIPT|OPTION)$/i.test(e.tagName) || !seen(e)) continue;
            const lines = [];
            let words = 0;
            for (const m of n.data.matchAll(/\S+/g)) {
                const range = document.createRange();
                range.setStart(n, m.index); range.setEnd(n, m.index + m[0].length);
                const r = range.getClientRects()[0];
                if (!r || !r.width || !/[\p{L}\p{N}]/u.test(m[0]) || !shownAt(e, r.left + r.width / 2, r.top + r.height / 2)) continue;
                words++;
                const last = lines.find((l) => Math.abs(l.top - r.top) < 3);
                if (last) { last.right = Math.max(last.right, r.right); last.left = Math.min(last.left, r.left); last.bottom = Math.max(last.bottom, r.bottom); }
                else lines.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
            }
            if (words) add(e, id(n), n.data, words, lines.map((l) => ({ x: l.left, y: l.top, w: l.right - l.left, h: l.bottom - l.top })), getComputedStyle(e));
        }
        for (const e of document.body.querySelectorAll('*')) {
            if (/^(SCRIPT|STYLE|TEMPLATE)$/i.test(e.tagName)) continue;
            // words a stylesheet writes
            for (const p of ['::before', '::after']) {
                const c = getComputedStyle(e, p), t = (c.content.match(/"((?:[^"\\]|\\.)*)"/g) || []).map((x) => x.slice(1, -1)).join(' ');
                if (!/[\p{L}\p{N}]/u.test(t) || c.display === 'none' || !seen(e)) continue;
                const r = e.getBoundingClientRect();
                if (r.width && shownAt(e, r.left + r.width / 2, r.top + r.height / 2)) add(e, id(e) + p, t, t.trim().split(/\s+/).length, [box(r)], c, { css: true });
            }
            // the words in a field
            if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.tagName) && !/^(checkbox|radio|range|color|hidden|file)$/.test(e.type) && seen(e)) {
                const v = e.tagName === 'SELECT' ? (e.selectedOptions[0] || {}).textContent : e.value, t = v || e.placeholder || '', r = e.getBoundingClientRect();
                if (t.trim() && r.width && shownAt(e, r.left + r.width / 2, r.top + r.height / 2)) add(e, id(e), t, t.trim().split(/\s+/).length, [box(r)], getComputedStyle(e, v ? null : '::placeholder'));
            }
        }
        force.remove();
        return out;
    }

    function marks() {
        document.head.append(force);
        const out = [...document.querySelectorAll(PARTS.marks)].filter(seen).map((e) => {
            const r = e.getBoundingClientRect(), up = e.closest('[data-step], [data-node], [data-id], button') || e.parentElement;
            return { at: name(e) + ' in ' + name(up) + (up.dataset.step || up.dataset.node ? '[' + (up.dataset.step || up.dataset.node) + ']' : ''), state: e.dataset.gl || (e.closest('[data-gl]') || { dataset: {} }).dataset.gl || (e.closest('[data-s]') || { dataset: {} }).dataset.s || '', part: partOf(e), rect: box(r), on: r.width > 3 && shownAt(e, r.left + r.width / 2, r.top + r.height / 2) };
        }).filter((m) => m.on);
        force.remove();
        return out;
    }

    // the drawn lines of the picture as points on the screen
    function lines() {
        document.head.append(force);
        const out = [];
        for (const e of document.querySelectorAll('svg :is(path, line, polyline, circle, ellipse, rect)')) {
            const svg = e.ownerSVGElement, c = getComputedStyle(e), r = svg.getBoundingClientRect();
            // .gl-air is the gap around a line, in the colour of the ground
            if (!e.closest(PARTS.drawing) || e.matches('.gl-air') || r.width < 120 || c.stroke === 'none' || !parseFloat(c.strokeWidth) || !seen(e) || e.closest('defs, mask, clipPath')) continue;
            const m = e.getScreenCTM(), long = e.getTotalLength(), pts = [];
            const wide = parseFloat(c.strokeWidth) * (c.vectorEffect === 'non-scaling-stroke' ? 1 : Math.hypot(m.a, m.b));
            for (let k = 0; k <= long; k += 3) {
                const a = e.getPointAtLength(k), b = e.getPointAtLength(Math.min(long, k + 1)), p = new DOMPoint(a.x, a.y).matrixTransform(m), q = new DOMPoint(b.x, b.y).matrixTransform(m);
                const d = Math.hypot(q.x - p.x, q.y - p.y) || 1;
                pts.push({ x: p.x, y: p.y, nx: -(q.y - p.y) / d, ny: (q.x - p.x) / d, on: shownAt(e, p.x, p.y) });
            }
            out.push({ at: name(e) + (e.getAttribute('class') ? '.' + e.getAttribute('class').split(' ').join('.') : '') + (e.dataset.gl ? '[' + e.dataset.gl + ']' : ''), color: c.stroke, opacity: chain(e) * Number(c.strokeOpacity), wide, pts });
        }
        // the ground itself is the edge of a box
        for (const e of document.querySelectorAll('.gl-soil')) {
            const c = getComputedStyle(e), r = e.getBoundingClientRect(), wide = parseFloat(c.borderTopWidth), pts = [];
            for (let x = r.left + 2; wide && x < r.right; x += 6) pts.push({ x, y: r.top + wide / 2, nx: 0, ny: 1, on: shownAt(e, x, r.top + wide / 2) });
            if (pts.length) out.push({ at: 'the ground line', color: c.borderTopColor, opacity: chain(e), wide, pts });
        }
        force.remove();
        return out;
    }

    function covers() {
        const hits = [], all = texts(), rects = [];
        // the letters fill about 70 % of the height of their line
        all.filter((t) => t.part === 'drawing').forEach((t) => t.rects.forEach((r) => rects.push({ t, x: r.x, y: r.y + r.h * 0.15, w: r.w, h: r.h * 0.7 })));
        const over = (a, b) => Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > 1;
        const hit = (kind, a, b) => { const x = kind + ': "' + a + '" and ' + b; if (!hits.includes(x)) hits.push(x); };
        rects.forEach((a, i) => rects.slice(i + 1).forEach((b) => { if (a.t.id !== b.t.id && over(a, b)) hit('name on name', a.t.text, '"' + b.t.text + '"'); }));
        const ms = marks().filter((m) => m.part === 'drawing');
        rects.forEach((a) => ms.forEach((m) => { if (over(a, m.rect)) hit('name on mark', a.t.text, m.at); }));
        lines().forEach((l) => rects.forEach((a) => { if (l.pts.some((p) => p.on && p.x > a.x - l.wide / 2 + 0.5 && p.x < a.x + a.w + l.wide / 2 - 0.5 && p.y > a.y - l.wide / 2 + 0.5 && p.y < a.y + a.h + l.wide / 2 - 0.5)) hit('name on line', a.t.text, l.at); }));
        const blocks = [...document.querySelectorAll(PARTS.blocks)].filter((e) => e.closest(PARTS.drawing) && seen(e) && getComputedStyle(e).display !== 'contents' && opaque(e));
        blocks.forEach((e) => {
            const r = box(e.getBoundingClientRect());
            if (!r.w || r.x > innerWidth || r.y > innerHeight) return;
            rects.forEach((a) => { if (over(a, r) && !(a.x >= r.x - 1 && a.y >= r.y - 1 && a.x + a.w <= r.x + r.w + 1 && a.y + a.h <= r.y + r.h + 1)) hit('name over the edge of a block', a.t.text, name(e)); });
        });
        blocks.forEach((a, i) => blocks.slice(i + 1).forEach((b) => { if (!a.contains(b) && !b.contains(a) && over(box(a.getBoundingClientRect()), box(b.getBoundingClientRect()))) hit('block on block', name(a), name(b)); }));
        return hits;
    }

    // boxes past the sides of the window and text that is cut, on the whole page
    function cut() {
        const hits = [], add = (x) => { if (!hits.includes(x)) hits.push(x); };
        for (const e of document.body.querySelectorAll('*')) {
            if (!seen(e) || e.closest('svg, dialog:not([open]), .mt-twin-labels')) continue;
            const c = getComputedStyle(e), r = e.getBoundingClientRect();
            const own = [...e.childNodes].some((n) => n.nodeType === 3 && n.data.trim());
            if (r.width <= 2 || r.height <= 2 || c.clipPath !== 'none' || /rect/.test(c.clip)) continue;
            const text = (e.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 50);
            if (own || /^(BUTTON|INPUT|SELECT|IMG|CANVAS)$/.test(e.tagName) || e.matches(PARTS.marks) || e.matches(PARTS.blocks)) {
                let held = false;
                for (let n = e.parentElement; n && n !== document.body; n = n.parentElement) if (/hidden|clip|auto|scroll/.test(getComputedStyle(n).overflowX)) held = true;
                if (!held && (r.right > document.documentElement.clientWidth + 1 || r.left < -1)) add('past the window: ' + name(e) + ' "' + text + '" ' + Math.round(r.left) + ' to ' + Math.round(r.right));
            }
            if (!text) continue;
            if (/hidden|clip/.test(c.overflowX) && e.scrollWidth > e.clientWidth + 1 && e.clientWidth > 4) add('cut at the side: ' + name(e) + ' "' + text + '" ' + e.scrollWidth + ' in ' + e.clientWidth);
            if (/hidden|clip/.test(c.overflowY) && e.scrollHeight > e.clientHeight + 3 && e.clientHeight > 4) add('cut below: ' + name(e) + ' "' + text + '" ' + e.scrollHeight + ' in ' + e.clientHeight);
        }
        const root = document.documentElement, y = scrollY;
        window.scrollTo(500, y);
        if (scrollX > 0) add('the page scrolls sideways by ' + (root.scrollWidth - root.clientWidth) + ' px');
        window.scrollTo(0, y);
        return hits;
    }

    // the lower edges of the four parts a member of staff needs together
    function four() {
        const of = (list) => { const r = list.flatMap((q) => [...document.querySelectorAll(q)]).filter((e) => seen(e) && e.getBoundingClientRect().height > 2).map((e) => e.getBoundingClientRect()); return r.length ? { low: Math.round(Math.max(...r.map((x) => x.bottom)) + scrollY), wide: Math.round(Math.max(...r.map((x) => x.right)) - Math.min(...r.map((x) => x.left))) } : null; };
        const scene = document.querySelector('#gl-scene, .gl-scene');
        return { picture: of([scene ? '#gl-scene, .gl-scene' : '#mt-map']), step: of(['.mt-go-q', '.mt-go-why', '.mt-go .mt-btns']), button: of(['.mt-go .mt-btns']), facts: of(['.mt-eff', '.mt-known .mt-flag']), time: of(['#mt-f-sub']) };
    }
    window.ground = { texts, marks, lines, covers, cut, four };
}

// ---------- colours ----------
async function pixels(p) {
    const png = await p.screenshot(), { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const k = info.width / p.viewportSize().width;
    return { data, w: info.width, h: info.height, k };
}
// the colours of some places, the most frequent first; near colours count as one
function colours(img, places) {
    const bins = new Map();
    let all = 0;
    for (const at of places) {
        const i = (at[1] * img.w + at[0]) * 3;
        if (at[0] < 0 || at[1] < 0 || at[0] >= img.w || at[1] >= img.h) continue;
        const c = [img.data[i], img.data[i + 1], img.data[i + 2]], key = (c[0] >> 2) * 4096 + (c[1] >> 2) * 64 + (c[2] >> 2), b = bins.get(key) || { n: 0, c: [0, 0, 0] };
        b.n++; b.c = b.c.map((v, j) => v + c[j]); bins.set(key, b); all++;
    }
    return [...bins.values()].sort((a, b) => b.n - a.n).map((b) => ({ share: b.n / all, n: b.n, c: b.c.map((v) => v / b.n) }));
}
const inside = (img, r, grow = 0) => {
    const out = [], k = img.k;
    for (let y = Math.floor((r.y - grow) * k); y < Math.ceil((r.y + r.h + grow) * k); y++) for (let x = Math.floor((r.x - grow) * k); x < Math.ceil((r.x + r.w + grow) * k); x++) out.push([x, y]);
    return out;
};
const light = (c) => { const [r, g, b] = c.map((v) => { const x = v / 255; return x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((m, n) => n - m); return (x + 0.05) / (y + 0.05); };
const read = (c) => { const n = (c.match(/[\d.]+%?/g) || []).map(parseFloat); return /^rgb/.test(c) ? { c: n.slice(0, 3), a: n[3] === undefined ? 1 : n[3] } : null; };
const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const cut2 = (v) => (Math.floor(v * 100) / 100).toFixed(2); // 4.499 is not 4.50
const mix = (top, a, under) => top.map((v, i) => v * a + under[i] * (1 - a));

// ---------- the points ----------
const browsers = [];
async function launch() { const b = await s.chromium.launch({ args: s.NO3D }); browsers.push(b); return b; }
const what = () => (LOOK ? 'with the look' : 'the page as today') + ', ' + (LIVE ? 'running copy ' + s.ADMIN : 'recorded answers');

async function point5(b, states) {
    const rows = [['state', 'picture', 'width', 'next step', 'its button', 'facts', 'time', 'all above 900']];
    (await side(states, async (state) => { const p = await page(b, { state, size: MAIN }), r = await p.evaluate(() => ground.four()); await p.context().close(); return [state, r]; })).forEach(([state, r]) => {
        const low = (x) => (x ? x.low : 'none');
        const need = [r.picture, r.step, r.facts, r.time];
        rows.push([state, low(r.picture), r.picture ? r.picture.wide : '', low(r.step), low(r.button), low(r.facts), low(r.time), need.every((x) => x && x.low <= 900) && r.picture.wide >= 700 ? 'yes' : need.some((x) => !x) ? 'no help open' : 'NO']);
    });
    console.log('\n5. Lower edges in px, ' + MAIN);
    table(rows);
}

async function point6(b, states) {
    const kinds = ['header', 'menu', 'title', 'drawing', 'help', 'rest'], rows = [['state', 'words', ...kinds]];
    (await side(states, async (state) => { const p = await page(b, { state, size: MAIN }), t = await p.evaluate(() => ground.texts()); await p.context().close(); return [state, t]; })).forEach(([state, t]) => {
        const sum = (l) => l.reduce((n, x) => n + x.words, 0);
        rows.push([state, sum(t), ...kinds.map((k) => sum(t.filter((x) => x.part === k)))]);
        if (opt.list) t.forEach((x) => console.log('   ', state, x.part, x.words, x.text));
    });
    console.log('\n6. Words in the window, ' + MAIN + ' (title: title and answer)');
    table(rows);
}

async function point7(b, states) {
    console.log('\n7. Size and contrast of every text of the whole page, marks and lines');
    const jobs = states.flatMap((state) => ['light', 'dark'].map((theme) => ({ state, theme, size: MAIN }))).concat(states.map((state) => ({ state, theme: 'light', size: '390x844' })));
    const rows = [['state', 'theme', 'size', 'texts', 'smallest', 'under 12', 'lowest', 'under 4.5', 'marks', 'under 3', 'lines', 'under 3']], bad = [];
    const got = await side(jobs, async (j) => {
        const p = await page(b, j), done = new Map(), marks = new Map();
        let lines = [];
        const tall = await p.evaluate(() => document.documentElement.scrollHeight), step = Math.round(SIZES[j.size].h * 0.8);
        for (let y = 0; y < Math.min(tall, 12000); y += step) {
            await p.evaluate((v) => window.scrollTo(0, v), y);
            await pause(120);
            const [t, m, l] = await p.evaluate(() => [ground.texts(), ground.marks(), ground.lines()]), img = await pixels(p);
            for (const x of t) {
                if (done.has(x.id)) continue;
                const seen = colours(img, x.rects.flatMap((r) => inside(img, r))), fg = read(x.color);
                if (!seen.length) continue;
                // over a gradient the letters can be the most frequent colour; then the next one is the ground
                const over = fg ? seen.find((q) => q.share > 0.5 || contrast(q.c, fg.c) > 1.15) : null, ground = (over || seen[0]).c, ink = fg && fg.a * x.opacity > 0 ? mix(fg.c, fg.a * x.opacity, ground) : seen.map((q) => q.c).sort((q, w) => contrast(w, ground) - contrast(q, ground))[0];
                done.set(x.id, { ...x, ratio: contrast(ink, ground), ink: hex(ink), ground: hex(ground), first: y === 0 });
            }
            for (const x of m) {
                const key = x.at + '|' + x.state;
                if (marks.has(key)) continue;
                const r = x.rect, ring = inside(img, r, 4).filter(([a, c]) => a < (r.x - 1) * img.k || a > (r.x + r.w + 1) * img.k || c < (r.y - 1) * img.k || c > (r.y + r.h + 1) * img.k);
                const ground = colours(img, ring)[0];
                if (!ground) continue;
                // the strongest 3 % of its pixels: a ring of small dots has no even colour
                const own = inside(img, r).map(([a, c]) => (c * img.w + a) * 3).filter((i) => i >= 0 && i < img.data.length).map((i) => { const c = [img.data[i], img.data[i + 1], img.data[i + 2]]; return { c, r: contrast(c, ground.c) }; }).sort((q, w) => w.r - q.r);
                const best = own[Math.max(3, Math.floor(own.length * 0.03))];
                if (best) marks.set(key, { ...x, ratio: best.r, ink: hex(best.c), ground: hex(ground.c) });
            }
            // a line is compared with the ground on each side, in the middle value along its way; the weaker side counts
            if (y === 0) lines = l.flatMap((x) => {
                const fg = read(x.color);
                if (!fg) return [];
                const sides = [1, -1].map((d) => {
                    const near = x.pts.filter((q) => q.on).flatMap((q) => {
                        const far = d * (x.wide / 2 + 3), c = colours(img, [[Math.round((q.x + q.nx * far) * img.k), Math.round((q.y + q.ny * far) * img.k)]])[0];
                        return c ? [{ g: c.c, r: contrast(mix(fg.c, fg.a * x.opacity, c.c), c.c) }] : [];
                    }).sort((q, w) => q.r - w.r);
                    return near[Math.floor(near.length / 2)];
                }).filter(Boolean).sort((q, w) => q.r - w.r);
                return sides.length ? [{ at: x.at, ratio: sides[0].r, ink: hex(mix(fg.c, fg.a * x.opacity, sides[0].g)), ground: hex(sides[0].g) }] : [];
            });
        }
        await p.context().close();
        return { j, t: [...done.values()], m: [...marks.values()], l: lines };
    });
    got.forEach(({ j, t, m, l }) => {
        const small = t.filter((x) => x.size < 11.95), low = t.filter((x) => x.ratio < 4.5), mark = m.filter((x) => x.ratio < 3), line = l.filter((x) => x.ratio < 3);
        const first = (list) => list.length + (list.length ? ' (' + list.filter((x) => x.first).length + ' first)' : '');
        rows.push([j.state, j.theme, j.size, t.length, Math.min(...t.map((x) => x.size)).toFixed(1), first(small), cut2(Math.min(...t.map((x) => x.ratio))), first(low), m.length, mark.length, l.length, line.length]);
        const where = [j.state, j.theme, j.size].join(' ');
        small.forEach((x) => bad.push([where, 'size ' + x.size.toFixed(1), x.part, x.at, '"' + x.text.slice(0, 44) + '"']));
        low.forEach((x) => bad.push([where, 'contrast ' + cut2(x.ratio), x.part, x.at + ' ' + x.ink + ' on ' + x.ground + (x.off ? ' (button switched off)' : ''), '"' + x.text.slice(0, 44) + '"']));
        mark.forEach((x) => bad.push([where, 'mark ' + cut2(x.ratio), x.part, x.at + ' ' + x.ink + ' on ' + x.ground, x.state]));
        line.forEach((x) => bad.push([where, 'line ' + cut2(x.ratio), 'drawing', x.at + ' ' + x.ink + ' on ' + x.ground, '']));
    });
    table(rows);
    console.log('  "first": on the first screen, without scrolling');
    if (bad.length) { const most = opt.all ? bad.length : 60; table(bad.slice(0, most)); if (bad.length > most) console.log('  and ' + (bad.length - most) + ' more (all=1 shows them)'); }
}

async function point8(b, states) {
    console.log('\n8. Cut or covered');
    const jobs = states.flatMap((state) => (state === 'kioskdown' || states.length === 1 ? Object.keys(SIZES) : ['1440x900', '390x844']).map((size) => ({ state, size })));
    const rows = [['state', 'window', 'names covered', 'cut or past the window', 'scrolls sideways']], more = [];
    (await side(jobs, async (j) => {
        const p = await page(b, j), cover = new Set(), h = SIZES[j.size].h;
        // the drawing is looked at in every part of the page where it stands
        const tall = await p.evaluate(() => document.documentElement.scrollHeight);
        for (let y = 0; y < Math.min(tall, 6000); y += Math.round(h * 0.7)) {
            await p.evaluate((v) => window.scrollTo(0, v), y);
            (await p.evaluate(() => ground.covers())).forEach((x) => cover.add(x));
        }
        await p.evaluate(() => window.scrollTo(0, 0));
        const cut = await p.evaluate(() => ground.cut());
        await p.context().close();
        return { j, cover: [...cover], cut };
    })).forEach(({ j, cover, cut }) => {
        const sideways = cut.filter((x) => /sideways/.test(x));
        rows.push([j.state, j.size, cover.length, cut.length - sideways.length, sideways.length ? 'YES' : 'no']);
        cover.concat(cut).forEach((x) => more.push([j.state, j.size, x]));
    });
    table(rows);
    if (more.length) { const most = opt.all ? more.length : 60; table(more.slice(0, most)); if (more.length > most) console.log('  and ' + (more.length - most) + ' more (all=1 shows them)'); }
}

// Frames are the "Display::DrawAndSwap" events of the browser's own trace: one for each picture that goes to the screen
async function trace(b, p, ms) {
    const cdp = await b.newBrowserCDPSession(), ev = [], take = (e) => ev.push(...e.value);
    cdp.on('Tracing.dataCollected', take);
    await cdp.send('Tracing.start', { traceConfig: { includedCategories: ['viz', 'devtools.timeline'], excludedCategories: ['*'] } });
    await pause(ms);
    const end = new Promise((r) => { cdp.once('Tracing.tracingComplete', r); });
    await cdp.send('Tracing.end'); await end;
    await cdp.detach();
    const at = (re) => ev.filter((e) => re.test(e.name) && e.ph !== 'E').map((e) => e.ts / 1000);
    const frames = at(/^Display::DrawAndSwap$/), answers = at(/^ResourceFinish$/);
    // an answer of the server is an event: it may change a number and move a bar for 0.6 s
    const quiet = frames.filter((t) => !answers.some((a) => t >= a - 50 && t < a + 1000));
    let calm = ms, last = -Infinity;
    const start = Math.min(...ev.filter((e) => e.ts > 0 && e.name !== 'thread_name').map((e) => e.ts / 1000));
    answers.sort((a, c) => a - c).forEach((a) => { const from = Math.max(a - 50, last, start), to = Math.min(a + 1000, start + ms); if (to > from) calm -= to - from; last = Math.max(last, a + 1000); });
    return { frames: frames.length, quiet: quiet.length, calm: (calm / 1000).toFixed(1), answers: answers.length, asked: at(/^FireAnimationFrame$/).length };
}

async function point9() {
    const rows = [['page', 'window', 'frames a second', 'frames without an event', 'seconds without an event', 'answers', 'frames the script asked for', 'endless animations']], secs = 10;
    // one after the other: a second browser would disturb the count
    for (const look of LOOK ? [false, true] : [false]) {
        const b = await launch();
        await s.needSession(b);
        const ctx = await s.open(b, SIZES[MAIN]), p = await ctx.newPage();
        await p.goto(s.ADMIN + '/admin#maintenance');
        await s.ready(p, 'maintenance');
        if (look) await s.putLook(p);
        await pause(1500); await s.calm(p); await pause(3000);
        const endless = () => p.evaluate(() => {
            const all = document.getAnimations().filter((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations === Infinity);
            const seen = all.filter((a) => { const e = a.effect.target, r = e.getBoundingClientRect(); return e.checkVisibility() && r.width && r.bottom > 0 && r.top < innerHeight; });
            return all.length + (all.length ? ' (' + seen.length + ' in the window): ' + [...new Set(all.map((a) => a.animationName || a.id || 'script'))].join(', ') : '');
        });
        const add = async (how) => { const r = await trace(b, p, secs * 1000); rows.push([look ? 'with the look' : 'as today', how, (r.frames / secs).toFixed(1), r.quiet, r.calm, r.answers, r.asked, await endless()]); };
        await add('at rest');
        await p.evaluate(() => {
            Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
            Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
            document.dispatchEvent(new Event('visibilitychange'));
        });
        await pause(1500);
        await add('hidden');
        await b.close();
    }
    console.log('\n9. Frames at rest, ' + secs + ' s each, running copy ' + s.ADMIN + ', no 3D');
    table(rows);
    console.log('  Counted: pictures the browser really drew (its trace). "Hidden": the page is told that it is hidden, the browser goes on drawing,\n  so an endless animation would still count here. An event is an answer of the server and the second after it.');
}

// a comment with a row of === starts each part of look.css; the shared one says "shared"
function sharedPart(css) {
    const heads = [...css.matchAll(/\/\*\s*={4,}[\s\S]*?\*\//g)], i = heads.findIndex((m) => /shared/i.test(m[0]));
    if (i < 0) return null;
    return { css: css.slice(heads[i].index, heads[i + 1] ? heads[i + 1].index : css.length), sure: !!heads[i + 1] };
}

async function point10() {
    console.log('\n10. Cost for all pages');
    const css = s.lookFile('look.css'), js = s.lookFile('look.js'), n = (t) => (t ? t.trimEnd().split('\n').length : 0), part = sharedPart(css);
    console.log('  look.css ' + n(css) + ' lines, look.js ' + n(js) + ' lines, shared part of look.css ' + (part ? n(part.css) + ' lines' + (part.sure ? '' : ' (its end was not found, so all that follows counts)') : 'not found: no /* ==== comment says "shared"'));
    if (!part) return;
    const b = await launch();
    await s.needSession(b);
    const first = await (await s.open(b, SIZES['1440x900'])).newPage();
    await first.goto(s.ADMIN + '/admin#dashboard');
    await s.ready(first, 'dashboard');
    const menu = await first.evaluate(() => [...document.querySelectorAll('#admin-sidebar .nav-item')].map((a) => ({ id: ((a.getAttribute('onclick') || '').match(/showPage\('([^']+)'/) || [])[1] || '', href: a.getAttribute('href'), label: a.querySelector('.nav-label').textContent.trim() })));
    await first.context().close();
    const head = await side(menu, async (m) => {
        // a page of its own, outside the admin page: the stylesheet is not on it
        if (!m.id) return { ...m, own: true };
        const ctx = await s.open(b, { ...SIZES['1440x900'], still: true });
        await s.room(ctx);
        const p = await ctx.newPage();
        try {
            await p.goto(s.ADMIN + '/admin#' + m.id);
            await s.ready(p, m.id);
            await pause(1200);
            await p.evaluate(() => { window.scrollTo(0, 0); const a = document.createElement('style'); a.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; caret-color: transparent !important; }'; document.head.append(a); });
            await pause(200);
            const zero = await pixels(p); await pause(500);
            const before = await pixels(p);
            await p.evaluate(() => { document.documentElement.dataset.look = 'ground'; });
            await p.addStyleTag({ content: part.css });
            await pause(500);
            const after = await pixels(p);
            const frame = await p.evaluate(() => ['.admin-header', '#admin-sidebar'].map((q) => { const r = document.querySelector(q).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom]; }));
            // places that changed by themselves (a clock, a live number) do not count
            let all = 0, allOn = 0, body = 0, bodyOn = 0, soft = 0;
            for (let y = 0; y < after.h; y++) for (let x = 0; x < after.w; x++) {
                const i = (y * after.w + x) * 3, far = (q, w) => Math.max(Math.abs(q[i] - w[i]), Math.abs(q[i + 1] - w[i + 1]), Math.abs(q[i + 2] - w[i + 2]));
                if (far(zero.data, before.data) > 8) continue;
                const d = far(before.data, after.data), out = !frame.some((f) => x >= f[0] && x < f[2] && y >= f[1] && y < f[3]);
                all++; if (d > 24) allOn++;
                if (out) { body++; if (d > 24) bodyOn++; if (d > 3) soft++; }
            }
            return { ...m, all: allOn / all, body: bodyOn / body, soft: soft / body };
        } catch (e) { return { ...m, error: e.message.split('\n')[0] }; } finally { await p.context().close(); }
    });
    await b.close();
    const pc = (v) => (v * 100).toFixed(1) + ' %', on = (m) => m.body >= 0.01;
    table([['page', 'name in the menu', 'page area changed', 'with header and menu', 'any change of tone', 'visible']].concat(head.map((m) => (m.own ? [m.href, m.label, 'page of its own', '', '', 'no'] : m.error ? [m.id, m.label, 'not measured: ' + m.error] : [m.id, m.label, pc(m.body), pc(m.all), pc(m.soft), on(m) ? 'YES' : 'no']))));
    console.log('  ' + head.filter((m) => !m.own && !m.error && on(m)).length + ' of ' + menu.length + ' pages change visibly in the page area, ' + head.filter((m) => !m.own && !m.error && m.all >= 0.01).length + ' with header and menu, ' + head.filter((m) => m.error).length + ' not measured.');
    console.log('  Visible: 1 % of the pixels or more differ by more than 24 of 255 in one colour. "Any change of tone": by more than 3.');
}

async function main() {
    const states = LIVE ? ['live'] : (word || 'normal,kioskdown').split(',');
    console.log('Measured ' + what());
    const b = await launch();
    await s.needSession(b);
    const run = { 5: point5, 6: point6, 7: point7, 8: point8 };
    for (const k of only) {
        const t = Date.now();
        try { if (run[k]) await run[k](b, states); else if (k === '9') await point9(); else if (k === '10') await point10(); } catch (e) { console.log('\n' + k + '. NOT MEASURED: ' + e.message.split('\n')[0]); process.exitCode = 1; }
        console.log('  (' + Math.round((Date.now() - t) / 1000) + ' s)');
    }
}

main().catch((e) => { console.error(e.message); process.exitCode = 1; }).finally(() => Promise.all(browsers.map((b) => b.close().catch(() => {}))));
