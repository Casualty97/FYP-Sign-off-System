// Owner: Role 3, Jun Kai.
// Where the labels of the live twin stand, and how large the scene is drawn (frontend/admin/js/twin/maintenanceTwin.js).
// The scene itself needs a browser, so the real functions that place the labels run here on outlines made by hand.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (...name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', ...name), 'utf8').split('\r\n').join('\n');
const code = read('js', 'twin', 'maintenanceTwin.js'), css = read('admin.css');
const fn = (name) => new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`).exec(code)[0];
const row = (name) => new RegExp(`^const ${name} = .*;`, 'm').exec(code)[0];

const box = (l, t, r, b, word = false) => ({ l, t, r, b, word, pts: [[l, t], [r, t], [r, b], [l, b]], area: (r - l) * (b - t) });
const SIDES = ['N', 'S', 'W', 'E', 'NW', 'NE', 'SW', 'SE'];

// a stage with the outlines given, and one label for each entry of labels: { key: { dirs, w, h } }
function stageOf({ shapes, labels, notes = [], w = 900, h = 400, compact = false }) {
    const page = vm.createContext({ W: w, H: h, GAP: 11, LABELS: new Map(), outlines: () => shapes, noteBoxes: () => notes, isCompact: () => compact });
    const names = ['areaOf', 'cutAt', 'covered', 'edgeOf', 'labelBox', 'lineOf', 'meetsBox', 'slides', 'waysOf', 'placeAt', 'clash', 'arrangeOnce', 'arrange'];
    vm.runInContext([...['OUT', 'OUT_FAR', 'STEP', 'ORDER', 'BAD', 'TOUCH', 'CROSS', 'FINE', 'COVER', 'KIND', 'NEARER', 'STAY'].map(row), ...names.map(fn)].join('\n'), page);
    for (const [key, v] of Object.entries(labels)) {
        const s = shapes[key], L = { key, on: true, w: v.w || 90, h: v.h || 24, x: (s.l + s.r) / 2, y: s.t, dirs: v.dirs || ['N', 'S', 'W', 'E'] };
        L.ways = page.waysOf(L);
        page.LABELS.set(key, L);
    }
    return page;
}
const place = (page) => { const got = page.arrange(); return { got, at: (key) => page.LABELS.get(key).box, line: (key) => page.LABELS.get(key).route }; };
const over = (page, a, b) => page.covered(a, b, 0);

test('a label stands beside its own part on every side, never on it', () => {
    // a part that leans to the right, as the tablets and the walls do: its corners are not the corners of its box
    const pts = [[300, 180], [380, 150], [420, 250], [330, 270]], own = { l: 300, t: 150, r: 420, b: 270, pts };
    const page = stageOf({ shapes: { own }, labels: { own: {} } }), L = page.LABELS.get('own');
    // the point the label hangs on lies inside the outline, as it does in the scene
    L.x = 350; L.y = 175;
    for (const dir of SIDES) for (const s of page.slides(L, dir)) {
        assert.equal(over(page, page.labelBox(L, dir, s, own), own), 0, `${dir} ${s}`);
    }
});

test('a label goes another way when its first side is on a part, a word on the floor, a note or another label', () => {
    const own = box(400, 180, 460, 240), above = [410, 130, 450, 165];
    const alone = place(stageOf({ shapes: { own }, labels: { own: {} } })).at('own');
    assert.ok(alone.b < own.t && alone.t > 100, 'with nothing in the way it stands right above its part');
    for (const [what, more] of Object.entries({
        'a part': { shapes: { own, other: box(...above) } }, 'a word on the floor': { shapes: { own, word0: box(...above, true) } }, 'a note': { shapes: { own }, notes: [box(...above)] }
    })) {
        const page = stageOf({ labels: { own: {} }, ...more }), { got, at } = place(page);
        assert.equal(over(page, at('own'), box(...above)), 0, what);
        assert.equal(over(page, at('own'), own), 0, what);
        assert.equal(got.ok, true, what);
    }
    // two parts at one spot, and two so far apart that only the ends of their labels meet
    for (const x of [410, 470]) {
        const two = stageOf({ shapes: { a: box(400, 180, 460, 240), b: box(x, 180, x + 60, 240) }, labels: { a: { dirs: ['N', 'S'] }, b: { dirs: ['N', 'S'] } } }), { at } = place(two), [a, b] = [at('a'), at('b')];
        assert.ok(a.r <= b.l || b.r <= a.l || a.b <= b.t || b.b <= a.t, `parts ${x - 400} px apart`);
    }
});

// how many px of air there are between a label and an outline
const gap = (page, label, o) => { let g = 0; while (g < 500 && !page.covered(label, o, g)) g++; return g; };

test('a label never stands nearer to another tablet than to its own', () => {
    // three tablets so close above each other that a label between two of them is nearer to the wrong one
    const shapes = { t1: box(400, 60, 460, 120), t2: box(400, 160, 460, 220), t3: box(400, 260, 460, 320) }, dirs = ['N', 'S', 'W', 'E'];
    const page = stageOf({ shapes, labels: { t1: { dirs }, t2: { dirs }, t3: { dirs } } }), { at } = place(page);
    for (const key in shapes) for (const id in shapes) if (id !== key) {
        assert.ok(gap(page, at(key), shapes[key]) <= gap(page, at(key), shapes[id]), `the label of ${key} stands nearer to ${id}`);
    }
    // parts that can not be mixed up may stand as near as they like
    const other = stageOf({ shapes: { db: shapes.t1, t2: shapes.t2 }, labels: { t2: { dirs } } }), b = place(other).at('t2');
    assert.ok(b.b < shapes.t2.t && gap(other, b, shapes.t1) < gap(other, b, shapes.t2));
});

test('the labels of the tablets stand in one column when one of them has to leave the side they like best', () => {
    // the larger view at 1920x1080: the stage ends left of the tablets, and above the second one stands the first
    const lean = (...pts) => ({ l: Math.min(...pts.map((q) => q[0])), r: Math.max(...pts.map((q) => q[0])), t: Math.min(...pts.map((q) => q[1])), b: Math.max(...pts.map((q) => q[1])), pts, word: false, area: 15000 });
    const shapes = {
        t1: lean([161, 297], [275, 283], [308, 352], [306, 398], [182, 406]), t2: lean([144, 485], [268, 470], [304, 535], [302, 588], [168, 599]), t3: lean([124, 706], [260, 690], [299, 750], [297, 812], [150, 826])
    };
    const dirs = /mkLabel\('t' \+.*?'([A-Z ]+)', 'Tablet '/.exec(code)[1].split(' '), v = { dirs, w: 152, h: 59 };
    const page = stageOf({ shapes, labels: { t1: v, t2: v, t3: v }, w: 1846, h: 938 }), { at } = place(page);
    for (const key in shapes) assert.ok(at(key).l >= shapes[key].r && at(key).t < shapes[key].b && at(key).b > shapes[key].t, `${key} stands to the right`);
});

test('on the right a tablet label stays close to its tablet, also in a small stage where lines may be longer', () => {
    for (const compact of [false, true]) {
        const page = stageOf({ shapes: { t1: box(0, 0, 60, 60), db: box(0, 100, 60, 160) }, labels: { t1: { dirs: ['E', 'N'] }, db: { dirs: ['E', 'N'] } }, compact });
        const most = (key, dir) => Math.max(...page.LABELS.get(key).ways.filter((way) => way.dir === dir).map((way) => way.out));
        assert.equal(most('t1', 'E'), 32);
        assert.equal(most('db', 'E'), compact ? 98 : 50);
        assert.equal(most('t1', 'N'), compact ? 144 : 92);
    }
});

test('with no free place at all every label is still shown, inside the stage and where it covers least', () => {
    // the part fills the stage except for a strip that is too low for the label
    const own = box(0, 30, 200, 200), page = stageOf({ shapes: { own }, labels: { own: { w: 90, h: 24 } }, w: 200, h: 200 }), { got, at } = place(page), b = at('own');
    assert.ok(b && b.r > b.l);
    assert.ok(Number.isFinite(got.total));
    const free = SIDES.slice(0, 4).map((dir) => { const L = page.LABELS.get('own'), p = page.labelBox(L, dir, 0, own); return Math.max(0, 2 - p.l) + Math.max(0, p.r - 198) + Math.max(0, 2 - p.t) + Math.max(0, p.b - 198); });
    const out = Math.max(0, 2 - b.l) + Math.max(0, b.r - 198) + Math.max(0, 2 - b.t) + Math.max(0, b.b - 198);
    assert.ok(out <= Math.min(...free) + 0.01, 'no other side leaves the stage less');
});

test('the thin line runs from the edge of the part to the label and not over the part', () => {
    const own = box(400, 180, 460, 240), page = stageOf({ shapes: { own }, labels: { own: {} } }), L = page.LABELS.get('own');
    for (const dir of SIDES) {
        const b = page.labelBox(L, dir, 0, own), k = page.lineOf(L, dir, b, own);
        // it starts at most 3 px inside the outline and ends just under the label
        assert.ok(!page.meetsBox(k, { l: own.l + 4, t: own.t + 4, r: own.r - 4, b: own.b - 4 }), `${dir}: the line crosses its part`);
        assert.ok(k.ex >= b.l && k.ex <= b.r && k.ey >= b.t && k.ey <= b.b, `${dir}: the line ends at the label`);
    }
});

test('what a label keeps off can be one thing or a list', () => {
    const page = vm.createContext({ avoidEls: [], queueLayout() {} });
    vm.runInContext(fn('setAvoid'), page);
    page.setAvoid('tag');
    assert.deepEqual([...page.avoidEls], ['tag']);
    page.setAvoid(['tag', 'title']);
    assert.deepEqual([...page.avoidEls], ['tag', 'title']);
    page.setAvoid(null);
    assert.deepEqual([...page.avoidEls], []);
});

// the camera search with a fake scene: cost(n, lean) is what the labels cost n steps back from the closest view, good(n, lean)
// whether each found a good place. more: the labels have the extra line of the larger view, lean is set while it is left out
function fitOf(cost, { compact = true, fits = () => true, wrong = () => 0, good = () => true, more = '[]' } = {}) {
    let step = 0;
    const on = new Set(), lean = () => on.has('is-lean'), label = { on: true, more, w: 0, h: 0, stood: 'an old place' };
    const page = vm.createContext({
        LABELS: new Map([['db', label]]), CANDIDATES: [[-10, 48], [-14, 31]], CAM: null, measureSizes() { label.w = lean() ? 100 : 160; label.h = lean() ? 40 : 60; }, noteBoxes: () => [], isCompact: () => compact, placeOne() {}, place() {}, placeLabels() {}, invalidate() {},
        stage: { classList: { add: (c) => on.add(c), remove: (c) => on.delete(c) } },
        solve: () => ({ d: 20, t: 'middle' }), aim: (az, el, d) => { step = Math.round(Math.log(d / 20) / Math.log(1.05)); return fits(step) ? 'aimed' : null; },
        arrange: (notes, kinds = { t1: 'tablet' }) => ({ total: cost(step, lean()) + (kinds.t1 ? wrong(step) : 0) + (label.stood ? 7000 : 0), ok: good(step, lean()) }),
        controls: { target: { copy() {} }, update() {} }
    });
    vm.runInContext(`${row('BACK')}\n${row('ROOM')}\n${fn('search')}\n${fn('fit')}\nfit();`, page);
    return Object.assign(page.CAM, { lean: lean(), label, leanNow: lean, again: () => page.fit() });
}

test('the scene is drawn as large as its labels allow', () => {
    // the labels are fine at once: no step back
    assert.equal(fitOf(() => 50).n, 0);
    // two labels on top of each other until the third step back: it steps back exactly that far
    assert.equal(fitOf((n) => (n < 3 ? 5000 : 60)).n, 3);
    // a step back that saves next to nothing is not worth a smaller scene
    assert.equal(fitOf((n) => (n < 1 ? 200 : 100)).n, 0);
    // in a large stage the labels are small beside the parts, so there a step back has to save more
    assert.deepEqual([true, false].map((compact) => fitOf((n) => (n < 1 ? 200 : 20), { compact }).n), [1, 0]);
    // a label that seems to name another part is no reason to draw the scene smaller
    assert.equal(fitOf(() => 50, { wrong: (n) => (n < 3 ? 900 : 0) }).n, 0);
    // the scene itself is never cut off, whatever the labels cost
    assert.equal(fitOf(() => 50, { fits: (n) => n >= 2 }).n, 2);
    // and a stage with room for nothing still gets a view
    assert.equal(fitOf(() => 50, { fits: () => false }).d, 20);
});

test('the labels leave their extra line out where there is no room for it, so the scene stays large and nothing is covered', () => {
    const more = '[["Answer","9 ms"]]', all = (cost, o) => fitOf(cost, { compact: false, more, ...o });
    const roomy = all(() => 50);
    assert.deepEqual([roomy.lean, roomy.n, roomy.label.fw, roomy.label.fh], [false, 0, 160, 60], 'room for all');
    // with the line a label only finds a place on another part
    const low = all((n, lean) => (lean ? 50 : 900), { good: (n, lean) => lean });
    assert.deepEqual([low.lean, low.n, low.label.fw, low.label.fh], [true, 0, 100, 40]);
    // or the scene would be drawn much smaller; a little smaller is worth the values
    const far = (steps) => all((n, lean) => (lean || n >= steps ? 50 : 5000));
    assert.deepEqual([far(3).lean, far(3).n, far(4).lean, far(4).n], [false, 3, true, 0]);
    // and it comes back when there is room again
    let tight = true;
    const later = all(() => 50, { good: (n, lean) => lean || !tight }), seen = [later.lean];
    for (tight of [true, false]) { later.again(); seen.push(later.leanNow()); }
    assert.deepEqual(seen, [true, true, false]);
    // without the line, and in a small stage that never shows it, there is nothing to leave out
    assert.equal(all(() => 50, { more: '[]', good: () => false }).lean, false);
    assert.equal(all(() => 50, { compact: true, good: () => false }).lean, false);
    assert.match(css, /\.mt-twin-stage\.is-lean \.lab \.more \{ display: none; \}/);
    assert.match(css, /\.mt-twin-stage\.compact \.lab :is\(\.sub, \.more\) \{ display: none; \}/);
});

test('a label that gets a lot longer or shorter fits the scene again, a small change does not', () => {
    const pageOf = (w, h, fw = 100, fh = 40) => {
        const L = { on: true, w, h, fw, fh }, late = new Map();
        const page = vm.createContext({
            labelsEl: { getClientRects: () => [1] }, sizesDirty: true, measureSizes() { page.sizesDirty = false; }, CAM: {}, LABELS: new Map(), fitW: 500,
            setTimeout: (f, ms) => { late.set(late.size + 1, { f, ms }); return late.size; }, clearTimeout: (id) => { if (late.has(id)) late.get(id).off = true; }, refit() { page.asked = page.fitW; },
            arrange: () => ({ at: new Map(), ok: page.good }), placeDots() {}, asked: null, good: true, shown: true
        });
        page.LABELS.set('db', L);
        L.on = true; L.box = null; L.line = { style: {} };
        vm.runInContext(`${row('CALM')}\nlet rq = 0;\n${fn('layout')}`, page);
        page.LABELS.values().next().value.box = { l: 0, t: 0, r: 1, b: 1 };
        Object.assign(L, { el: { style: {} }, route: { x: 0, y: 0, ex: 0, ey: 0 }, line: { style: {}, setAttribute() {} } });
        return { page, L, waits: () => [...late.values()].filter((t) => !t.off), again: () => { page.sizesDirty = true; page.layout(); } };
    };
    const fits = (...sizes) => {
        const { page, waits } = pageOf(...sizes);
        page.layout();
        waits().forEach((t) => t.f());
        return page.asked === 0;
    };
    assert.equal(fits(110, 40), false, 'one more digit');
    assert.equal(fits(130, 40), true, 'longer');
    assert.equal(fits(70, 40), true, 'shorter');
    assert.equal(fits(100, 58), true, 'one more line');
    assert.equal(fits(100, 22), true, 'one line less');
    assert.equal(fits(100, 40, -1, -1), true, 'a tablet that came back');
    // while every label has a good place the scene waits until the labels rest, so a playback does not make it grow and shrink
    const p = pageOf(130, 40);
    p.again();
    p.again();
    assert.deepEqual(p.waits().map((t) => t.ms), [1000], 'each change starts the wait again');
    // a frame of a turn changes no label, so it leaves the wait alone
    const [wait] = p.waits();
    p.page.layout();
    assert.deepEqual(p.waits(), [wait]);
    assert.equal(p.waits()[0], wait);
    // no good place any more: at once
    p.page.good = false;
    p.again();
    assert.deepEqual(p.waits().map((t) => t.ms), [0]);
    // nobody sees a hidden scene grow, so it does not wait either
    Object.assign(p.page, { good: true, shown: false });
    p.again();
    assert.deepEqual(p.waits().map((t) => t.ms), [0]);
    // the label is as long as at the fit again: nothing to do
    p.L.w = 100;
    p.again();
    assert.equal(p.waits().length, 0);
});

test('a label stays where it stood until another place is a lot better', () => {
    const own = box(400, 180, 460, 240), stood = (more, notes) => {
        const page = stageOf({ shapes: { own, ...more }, labels: { own: { dirs: ['N', 'S'] } }, notes });
        return { page, L: page.LABELS.get('own') };
    };
    // its best place is above the part. It stands below since the view was turned, which costs only a little more
    const a = stood();
    a.L.stood = a.L.ways.find((way) => way.dir === 'S' && !way.s && !way.out);
    assert.ok(place(a.page).at('own').t > own.b, 'it stays below');
    // the next look starts from there too
    a.L.stood = null;
    assert.ok(place(a.page).at('own').b < own.t, 'with no place before it, above');
    // something comes under it there: it goes
    const b = stood({ other: box(400, 250, 460, 280) });
    b.L.stood = b.L.ways.find((way) => way.dir === 'S' && !way.s && !way.out);
    assert.ok(place(b.page).at('own').b < own.t, 'it leaves a part it would cover');
    // each layout keeps the places for the next one, and a view that is fitted or eased back starts without them
    assert.match(fn('layout'), /L\.stood = p\.way;/);
    assert.equal(code.match(/L\.stood = null/g).length, 4);
});

test('the labels choose again from where all of them stand, not as if the others were gone', () => {
    // two labels and two places. Each would like the left one, and b has it
    const page = stageOf({ shapes: {}, labels: {} }), left = { from: 0, out: 0, cost: 0 }, right = { from: 1, out: 0, cost: 130 };
    const boxes = [{ l: 0, t: 0, r: 40, b: 20 }, { l: 100, t: 0, r: 140, b: 20 }], line = { x: 0, y: 200, ex: 1, ey: 201 };
    const [a, b] = [['a', right], ['b', left]].map(([key, stood]) => ({ key, ways: [left, right], stood })), all = [left, right].map((way, i) => ({ box: boxes[i], line, cost: way.cost, cover: 0, side: null, way }));
    const spot = (r, L) => all.indexOf(r.at.get(L).p);
    const stay = page.arrangeOnce([a, b], (L, i) => all[i], true), anew = page.arrangeOnce([a, b], (L, i) => all[i]);
    assert.deepEqual([spot(stay, a), spot(stay, b)], [1, 0], 'both stay');
    assert.deepEqual([spot(anew, a), spot(anew, b)], [0, 1], 'one after the other they would change places');
    // a place that is no longer in the list (another size of the stage) is no place to start from
    a.stood = { from: 9, out: 9 };
    assert.equal(spot(page.arrangeOnce([a, b], (L, i) => all[i], true), b), 0);
    // the first look is that one, once the labels stand somewhere
    const own = box(400, 180, 460, 240), whole = stageOf({ shapes: { own }, labels: { own: {} } }), asked = [], once = whole.arrangeOnce;
    whole.arrangeOnce = (order, placeOf, from) => { asked.push(from === true); return once(order, placeOf, from); };
    whole.arrange();
    whole.LABELS.get('own').stood = whole.LABELS.get('own').ways[0];
    whole.arrange();
    assert.deepEqual(asked, [false, true, false]);
});

test('a line does not run under another label, and a label over a third of another part is no good place', () => {
    // the only free room for a's label is above b's label, so its line would cross that label
    const page = stageOf({ shapes: {}, labels: {} }), way = { from: 0, out: 0, cost: 0 };
    const L = (key, ways) => ({ key, ways });
    const p = (b, line, more) => ({ box: b, line, cost: 0, cover: 0, side: null, way, ...more });
    const far = { l: 0, t: 0, r: 40, b: 20 }, mid = { l: 0, t: 50, r: 40, b: 70 }, right = { l: 80, t: 50, r: 120, b: 70 };
    const A = L('a', [way, { ...way, from: 1, cost: 30 }]), B = L('b', [way]);
    const at = { a: [p(far, { x: 20, y: 100, ex: 20, ey: 19 }), p(right, { x: 60, y: 60, ex: 81, ey: 60 }, { cost: 30 })], b: [p(mid, { x: 20, y: 90, ex: 20, ey: 69 })] };
    assert.equal(page.arrangeOnce([B, A], (K, i) => at[K.key][i]).at.get(A).p, at.a[1]);
    // the first to choose looks again when the others stand
    assert.equal(page.arrangeOnce([A, B], (K, i) => at[K.key][i]).at.get(A).p, at.a[1]);
    for (const [cover, ok] of [[0.3, true], [0.4, false]]) assert.equal(page.arrangeOnce([B], () => p(mid, at.b[0].line, { cover })).ok, ok, `${cover} of a part`);
    // the ring at the foot of a part shows its state, so it belongs to the outline
    assert.match(fn('readBodies'), /PARTS\[id\]\.ring \? \[PARTS\[id\]\.ring\]/);
});

test('a finger that moves up or down scrolls the page over the card, and turns the scene in the larger view', () => {
    // the mouse controls take every touch for themselves, so their own setting is cleared after them and the style sheet decides
    assert.ok(code.indexOf("canvas.style.touchAction = '';") > code.indexOf('new OrbitControls(camera, canvas)'));
    const touch = (selector) => [...css.matchAll(/^([^{}\n]+) \{ touch-action: ([^;]+); \}$/gm)].filter((m) => m[1] === selector).map((m) => m[2]);
    assert.deepEqual([touch('#mt-twin-canvas'), touch('.mt-twin-large #mt-twin-canvas')], [['pan-y'], ['none']]);
});

test('the extra line is a name and its value, and no word on it is crossed out', () => {
    const make = (tag) => ({ tag, kids: [], append(...k) { this.kids.push(...k); }, replaceChildren(...k) { this.kids = k; } }), el = make('div'), label = { key: 'db', el, more: '[]' };
    let asked = 0;
    const page = vm.createContext({ LABELS: new Map([['db', label]]), document: { createElement: make }, queueLayout: () => { asked += 1; } });
    vm.runInContext(fn('setMore'), page);
    page.setMore({ db: [['Answer', '9 ms'], ['Checked', '3:36 am']] });
    const line = el.kids[0];
    assert.deepEqual([line.tag, line.className, line.kids.map((k) => [k.tag, k.kids[0], k.kids[1].tag, k.kids[1].textContent])], ['span', 'more', [['span', 'Answer ', 'b', '9 ms'], ['span', 'Checked ', 'b', '3:36 am']]]);
    // the same values again ask for no new places
    page.setMore({ db: [['Answer', '9 ms'], ['Checked', '3:36 am']] });
    assert.equal(asked, 1);
    page.setMore(null);
    assert.deepEqual([line.kids.length, asked], [0, 2]);
});

test('a hidden scene forgets the places of a turned view', () => {
    const label = { stood: 'beside the turned part' }, seen = [];
    const page = vm.createContext({
        shown: true, clearDots() {}, clearTraces() {}, raf: 0, lastT: 0, easeRaf: 0, cancelAnimationFrame() {}, anims: new Set(), LABELS: new Map([['db', label]]), CAM: { az: 1, el: 2, d: 3, t: 4 },
        place: () => seen.push(label.stood)
    });
    vm.runInContext(fn('hide'), page);
    page.hide();
    assert.deepEqual(seen, [null], 'before the view goes back to the fitted one');
});

test('what changed while the Map was shown does not make the scene jump after it is seen again', () => {
    const fitted = (sizesDirty) => {
        const seen = [], page = vm.createContext({ shown: false, sizesDirty, fitW: 625, refit: () => seen.push(page.shown, page.fitW), placeLabels: () => seen.push('labels') });
        vm.runInContext(fn('show'), page);
        page.show();
        return seen;
    };
    assert.deepEqual(fitted(true), [true, 0, 'labels'], 'fitted again first');
    assert.deepEqual(fitted(false), [true, 625, 'labels'], 'the page scrolled only: nothing to work out');
});

test('the scene has the whole card behind its title row, and the row keeps its buttons', () => {
    const rule = (selector) => (new RegExp(`^${selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`, 'm').exec(css) || [])[1] || '';
    assert.match(/^\.mt-twin \{[^}]*position: absolute;[^}]*\}/m.exec(css)[0], /inset: 0;/);
    assert.match(rule('.mt-views.is-twin > .mt-head'), /z-index: 3; pointer-events: none/);
    assert.match(rule('.mt-views.is-twin > .mt-head > *'), /pointer-events: auto/);
    // the button has no place on the map
    assert.match(rule('.mt-views:not(.is-twin) .mt-twin-more'), /display: none/);
    // the notes of the scene start under that row
    assert.match(css, /\.mt-views > \.mt-twin :is\(\.mt-twin-turn, \.mt-play-tag\) \{ top: calc\(var\(--mt-head-b/);
});

// the chip is a little see-through, so the grey words must stay readable over the darkest thing (light) and the
// lightest thing (dark) that can lie behind it
test('the grey words on the labels have a contrast of 4.5 or more, whatever lies behind the label', () => {
    const block = (selector, name) => { const all = [...css.matchAll(new RegExp(`(?:^|\\n)(?:[^\\n{}]*,\\s*)?${selector} \\{([^}]*)\\}`, 'g'))].map((m) => new RegExp(`${name}:\\s*([^;]+);`).exec(m[1])).filter(Boolean); return all.length ? all[0][1].trim() : null; };
    const rgb = (v) => (v[0] === '#' ? [1, 3, 5].map((i) => parseInt(v.slice(i, i + 2), 16)) : v.match(/[\d.]+/g).map(Number));
    const lum = ([r, g, b]) => [r, g, b].map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)).reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const contrast = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
    const over = (chip, back) => chip.slice(0, 3).map((c, i) => c * chip[3] + back[i] * (1 - chip[3]));
    const word = /\.mt-twin \.lab \.sub \{[^}]*color: var\((--[\w-]+)\)/.exec(css)[1];
    for (const part of [/\.mt-twin \.lab > b em \{[^}]*color: var\((--[\w-]+)\)/, /\.mt-twin \.lab \.hw \{[^}]*color: var\((--[\w-]+)\)/]) assert.equal(part.exec(css)[1], word);
    for (const [theme, back] of [['', rgb(block('\\.mt-twin', '--tw-screen-body'))], ['html\\[data-theme="dark"\\] ', [255, 255, 255]]]) {
        const find = (name) => block(`${theme}\\.mt-twin`, name) || (/^--wg/.test(name) ? new RegExp(theme ? 'data-theme="dark"[^{}]*\\{[^}]*--wg-soft: ([^;]+);' : `${name}: ([^;]+);`).exec(css)[1] : null);
        const got = contrast(rgb(find(word)), over(rgb(find('--tw-chip')), back));
        assert.ok(got >= 4.5, `${theme || 'light'}: ${got.toFixed(2)}`);
    }
});
// <Jun Kai end>
