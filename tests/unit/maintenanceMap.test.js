// Owner: Role 3, Jun Kai.
// The map of the Maintenance page: the real mtLayout of maintenance.js runs here on boxes that get their sizes from the
// style sheet, for a window of any width.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { css, pageStyle, pageElement } = require('./helpers/pageStyle');

const code = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenance.js'), 'utf8').split('\r\n').join('\n');
const part = (name) => new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`).exec(code)[0];
const table = (name) => new RegExp(`const ${name} = [\\s\\S]*?;\\n`).exec(code)[0];

const styleOf = pageStyle([':root', '.mt-map', '.mt-node', '.mt-tile']), rulesOf = pageElement(['.mt-map', '.mt-node', '.mt-tile']);
const px = (say, name) => parseFloat(say(':root', name));

// how wide the words of a box are, measured in the browser at the sizes of the style sheet (14px names, 13px lines)
const WORDS = { tablets: 50.3, admin: 92.3, ai: 55, kiosk: 86.6, database: 64.8, archive: 87.5, email: 63.2, tree: 78.5, pledge: 87.5 };
// the readings box as wide as its words, while it says 15%, 9%, n/a and 77%
const READINGS = 162;
const PARTS_IN_PC = ['admin', 'ai', 'kiosk', 'database', 'pc', 'archive'];

// the map in a card that gives it `room` pixels. change: other sizes of a box, words: longer words in a box, gone: parts that
// are switched off, twin: the live twin is shown over it, from: the window was [width, room] before
function mapOf(width, room, { change = {}, words = {}, gone = [], twin = false, from } = {}) {
    let say, look, free;
    const names = new Set(), put = () => ({ at: {}, setAttribute(k, v) { this.at[k] = v; }, style: {} });
    const views = { is: twin ? ['mt-views', 'is-twin'] : ['mt-views'] }, mapNow = () => ({ is: ['mt-map', ...names] });
    // a box as the rules of the style sheet make it now
    const boxOf = (id) => {
        const chain = [views, mapNow(), { is: ['mt-node', ...(id === 'pc' ? ['mt-tile'] : []), ...(gone.includes(id) ? ['is-gone'] : [])], data: { node: id } }], rule = (name) => look(chain, name);
        // a length in px: a variable of the box or of the page, that with some px more, or the room without some px
        const length = (value) => {
            if (!value) return undefined;
            const more = /^calc\((var\(--[\w-]+\)) \+ (\d+)px\)$/.exec(value);
            if (more) return length(more[1]) + Number(more[2]);
            const name = /^var\((--[\w-]+)\)$/.exec(value), less = /^calc\(100% - (\d+)px\)$/.exec(value);
            return name ? length(rule(name[1]) || say(':root', name[1])) : less ? free - less[1] : parseFloat(value);
        };
        const chrome = 2 + 2 * length(rule('padding').split(' ')[1]) + length('var(--mt-n-ic)') + length(rule('gap').split(' ')[1]), own = ({ ...WORDS, ...words })[id];
        return {
            hidden: rule('display') === 'none', height: length(rule('height')), room: chrome, words: own,
            width(style) {
                const wish = rule('width') === 'max-content' ? (id === 'pc' ? READINGS : Math.ceil(own + chrome)) : length(rule('width'));
                return Math.max(Math.min(wish, length(rule('max-width')) || Infinity), length(style.minWidth || rule('min-width')) || 0);
            }
        };
    };
    const node = Object.fromEntries([...Object.keys(WORDS), 'pc'].map((id) => [id, {
        get offsetWidth() { const box = boxOf(id); return box.hidden ? 0 : box.width(this.style); },
        get offsetHeight() { const box = boxOf(id); return box.hidden ? 0 : box.height; },
        get margin() { return (id === 'pc' && say('.mt-tile', 'margin-left')) || '0px'; }, style: {}
    }]));
    for (const id in change) for (const k in change[id]) Object.defineProperty(node[id], k, { value: change[id][k] });
    const page = vm.createContext({ maintenanceVerdict: { stepsFor: () => [] }, maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), getComputedStyle: (el) => ({ marginLeft: el.margin }) });
    vm.runInContext([...['MT_NODES', 'MT_COLS', 'MT_ROWS', 'MT_TALL', 'MT_EDGES', 'mtClamp'].map(table), 'const mt = { el: {}, G: { x: {}, y: {}, w: {}, h: {} } };', ...['mtMeasure', 'mtLayout', 'mtDraw', 'mtLayoutTall', 'mtFitHead'].map(part)].join('\n'), page);
    const E = vm.runInContext('mt', page).el, edges = vm.runInContext('MT_EDGES', page), vars = {};
    // the height of the narrow map is a block before its boxes
    const tall = () => { const block = [views, { ...mapNow(), pseudo: 'before' }]; return look(block, 'display') === 'block' && /^var\(--mt-tall-h\b/.test(look(block, 'height')) ? parseFloat(vars['--mt-tall-h']) || 0 : 0; };
    const map = { get clientWidth() { return free; }, get clientHeight() { return Math.max(parseFloat(look([views, mapNow()], 'min-height')), tall()); }, style: { setProperty: (k, v) => { vars[k] = v; }, removeProperty: (k) => { delete vars[k]; } },
        classList: { add: (...all) => all.forEach((k) => names.add(k)), remove: (...all) => all.forEach((k) => names.delete(k)), replace(from, to) { names.delete(from); names.add(to); } } };
    Object.assign(E, { map, node, pcLabel: { offsetWidth: 88, offsetHeight: 18, style: {} }, svg: put(), frame: put(), edge: Object.fromEntries(edges.map((k) => [k, put()])) });
    for (const [w, r] of from ? [from, [width, room]] : [[width, room]]) {
        [say, look, free] = [styleOf(w), rulesOf(w), r];
        vm.runInContext('mtLayout()', page);
    }
    // the place a visitor of the page sees: with the margin of the box
    const place = Object.fromEntries(Object.entries(node).map(([id, el]) => { const left = parseFloat(el.style.left) + parseFloat(el.margin), top = parseFloat(el.style.top); return [id, { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight }]; }));
    const f = E.frame.at;
    // the boxes whose words do not fit and end in dots
    const cut = Object.keys(WORDS).filter((id) => { const box = boxOf(id); return !box.hidden && node[id].offsetWidth - box.room < box.words; });
    return { place, cut, gone, room, height: map.clientHeight, kind: [...names].sort().join(' '), snug: vm.runInContext('mt.snug', page), frame: { left: f.x, top: f.y, right: f.x + f.width, bottom: f.y + f.height }, line: Object.fromEntries(edges.map((k) => [k, E.edge[k].at.d])) };
}
// the room of the map in a window: the page and the card keep 51px free on each side, 12px less in a narrow window
const phone = (width) => width - 102 - 2 * (parseFloat((styleOf(width)('.mt-map', 'margin') || '0 0').split(' ')[1]) || 0);

// measured in the browser at the sizes of the style sheet (12px names, 13px values)
const NAMES = { CPU: 25.4, GPU: 25.6, Memory: 48.9, Disk: 25.6 }, VALUES = { 'n/a': 21.1, '9%': 21.1, '16%': 29.5, '100%': 37.9 };
const WINDOWS = [1920, 1440, 1420, 1366, 1341, 1280, 1024, 960, 720, 390, 320];

test('every reading of the server PC keeps a clear gap between its name and its value, also from 100%', () => {
    for (const width of WINDOWS) {
        const say = styleOf(width), tile = (name) => say('.mt-tile', name) || say('.mt-node', name);
        assert.deepEqual([px(say, '--mt-hw-e'), px(say, '--mt-hw-b'), px(say, '--mt-hw-s')], [12, 13, 12], 'the text is not smaller');
        const share = tile('grid-template-columns').split(' ').map(parseFloat), gap = parseFloat(tile('gap').split(' ')[1]);
        const inner = px(say, '--mt-wt') - 2 - 2 * parseFloat(tile('padding').split(' ')[1]) - gap;
        [['CPU', 0], ['Memory', 1], ['GPU', 0], ['Disk', 1]].forEach(([name, col]) => Object.keys(VALUES).forEach((value) => {
            const free = inner * share[col] / (share[0] + share[1]) - NAMES[name] - VALUES[value];
            assert.ok(free >= 6, `${width}: ${name} and ${value} are ${free.toFixed(1)} px apart`);
        }));
    }
});

test('the wider readings box of a small window moves no other box, and stays inside the frame', () => {
    const now = mapOf(1366, 666), before = mapOf(1366, 666, { change: { pc: { offsetWidth: 184, margin: '0px' } } });
    assert.equal(now.place.pc.right, before.place.pc.right);
    assert.ok(now.place.pc.left - now.frame.left >= 6 && now.place.pc.left < before.place.pc.left);
    delete now.place.pc;
    delete before.place.pc;
    assert.deepEqual(now, before);
});

// every box is on the map, apart from the others and on its side of the frame, and every line runs from its part to the next
function whole(m, about) {
    const all = Object.entries(m.place).filter(([id]) => !m.gone.includes(id)), touches = ([x, y], r) => x >= r.left - 1 && x <= r.right + 1 && y >= r.top - 1 && y <= r.bottom + 1;
    all.forEach(([id, r], i) => {
        assert.ok(r.left >= 0 && r.right <= m.room && r.top >= 0 && r.bottom <= m.height, `${about}: ${id} is cut off`);
        all.slice(i + 1).forEach(([other, o]) => assert.ok(r.right + 4 <= o.left || o.right + 4 <= r.left || r.bottom + 4 <= o.top || o.bottom + 4 <= r.top, `${about}: ${id} runs into ${other}`));
        const within = r.left > m.frame.left && r.right < m.frame.right && r.top > m.frame.top && r.bottom < m.frame.bottom, apart = r.right < m.frame.left || r.left > m.frame.right || r.bottom < m.frame.top || r.top > m.frame.bottom;
        assert.ok(PARTS_IN_PC.includes(id) ? within : apart, `${about}: ${id} and the frame of the server PC`);
    });
    const ENDS = { ta: ['tablets', 'admin'], ad: ['admin', 'database'], dt: ['database', 'tree'], dp: ['database', 'pledge'], ae: ['admin', 'email'], da: ['database', 'archive'], ia: ['admin', 'ai'], kt: ['kiosk', 'tree'] };
    assert.deepEqual(Object.keys(m.line).sort(), Object.keys(ENDS).sort());
    for (const k in ENDS) {
        // the page hides the line of a part that is switched off
        if (ENDS[k].some((id) => m.gone.includes(id))) continue;
        const n = m.line[k].match(/-?[\d.]+/g).map(Number), first = n.slice(0, 2), end = n.slice(-2);
        assert.ok(touches(end, m.place[ENDS[k][1]]), `${about}: the line ${k} ends at ${ENDS[k][1]}`);
        // a branch starts on the line that goes on down from the same part
        const down = m.line[ENDS[k][0] === 'admin' ? 'ad' : 'dp'].split(' ').map(Number);
        assert.ok(touches(first, m.place[ENDS[k][0]]) || (first[0] === down[1] && first[1] > down[2] && first[1] < down[5]), `${about}: the line ${k} starts at ${ENDS[k][0]}`);
        // from top to bottom the lines are straight pieces, and none of them passes behind another part
        if (m.kind.includes('is-tall')) for (let i = 0; i + 3 < n.length; i += 2) {
            const [x0, x1] = [n[i], n[i + 2]].sort((a, b) => a - b), [y0, y1] = [n[i + 1], n[i + 3]].sort((a, b) => a - b);
            const behind = all.find(([id, r]) => !ENDS[k].includes(id) && x1 > r.left && x0 < r.right && y1 > r.top && y0 < r.bottom);
            assert.ok(!behind, `${about}: the line ${k} passes behind ${behind && behind[0]}`);
        }
    }
}

test('the whole map is on the screen in every window from 320 px, with the usual text size', () => {
    const long = { words: { tablets: 77.8, email: 87.5, admin: 92.3, ai: 79.9, database: 130, tree: 110, pledge: 125, kiosk: 157 } };
    for (let width = 320; width <= 1024; width += 4) {
        const say = styleOf(width);
        assert.deepEqual([px(say, '--mt-n-f'), px(say, '--mt-l-f'), px(say, '--mt-n-ic')], [14, 13, 34], 'the boxes keep their text and icons');
        const usual = mapOf(width, phone(width)), more = mapOf(width, phone(width), long);
        whole(usual, width);
        whole(more, width + ' with long words');
        // the boxes that get their width from their words show them whole. Only the longest ones end in dots on a very small phone
        if (usual.kind) assert.deepEqual(usual.cut, [], `${width}: words that are cut`);
        if (more.kind && width >= 348) assert.deepEqual(more.cut, [], `${width}: long words that are cut`);
        // 190 px is what "Memory 100%" needs, so the box is never only as wide as its numbers of this moment
        assert.ok(usual.place.pc.right - usual.place.pc.left >= 190, `${width}: the readings box is ${usual.place.pc.right - usual.place.pc.left} px wide`);
    }
    for (const width of [1025, 1040, 1341, 1350, 1366, 1421, 1440]) whole(mapOf(width, width <= 1340 ? width - 364 : width - (width <= 1420 ? 700 : 734)), width);
});

test('a phone gets the map from top to bottom, a zoomed computer the usual four columns', () => {
    const p = mapOf(390, phone(390)), z = mapOf(720, phone(720));
    assert.equal(p.kind, 'is-tall is-tight');
    // the way of a sign off goes down, and Kiosk server stands above the Tree wall it feeds
    assert.deepEqual(['tablets', 'admin', 'database', 'pledge'].map((id) => p.place[id].left), Array(4).fill(p.place.admin.left));
    assert.ok(p.place.tablets.bottom < p.place.admin.top && p.place.admin.bottom < p.place.database.top && p.place.kiosk.bottom < p.place.tree.top);
    assert.ok(p.height < 600, `${p.height} px fit on the screen of a phone`);
    assert.equal(z.kind, 'is-tight');
    assert.equal(z.height, 330);
    assert.equal(z.place.tablets.top, z.place.admin.top);
    const w = mapOf(960, phone(960));
    assert.deepEqual([p.snug, z.snug, w.snug, w.kind], [true, true, false, ''], 'a window with enough room keeps the usual boxes');
});

test('words that are too long for a phone end in dots: the box stays in the card and beside the line down the left side', () => {
    for (const width of [320, 360, 390, 430]) for (const id of ['tablets', 'admin', 'ai', 'database', 'archive', 'kiosk', 'email', 'tree', 'pledge']) {
        const m = mapOf(width, phone(width), { words: { [id]: 400 } });
        assert.deepEqual([m.kind, m.cut], ['is-tall is-tight', [id]]);
        whole(m, `${width} with a very long line in ${id}`);
    }
});

test('a phone with room to spare shows the usual boxes, as wide as on a computer', () => {
    for (const width of [480, 540, 600, 660, 700]) {
        const m = mapOf(width, phone(width)), wide = (id) => m.place[id].right - m.place[id].left;
        assert.equal(m.kind, 'is-tall', String(width));
        const usual = mapOf(1440, 706);
        Object.keys(WORDS).forEach((id) => assert.ok(wide(id) >= usual.place[id].right - usual.place[id].left, `${width}: ${id} is ${wide(id)} px wide`));
    }
});

test('in four columns the boxes of one column stand in line, also when they are as wide as their words', () => {
    for (const width of [720, 740, 760, 1025]) {
        const m = mapOf(width, width > 1024 ? width - 364 : phone(width));
        assert.equal(m.kind, 'is-tight', String(width));
        for (const col of [['kiosk', 'admin'], ['ai', 'database', 'archive'], ['email', 'tree', 'pledge']]) for (const side of ['left', 'right']) assert.equal(new Set(col.map((id) => m.place[id][side])).size, 1, `${width}: the ${side} sides of ${col.join(', ')}`);
    }
});

test('a Local AI that is switched off leaves no empty place on a phone, and moves nothing in the four columns', () => {
    for (const width of [320, 360, 390, 430, 600]) {
        const m = mapOf(width, phone(width), { gone: ['ai'] });
        whole(m, width + ' without Local AI');
        assert.equal(m.place.database.top - m.place.admin.bottom, 12, width + ': the space under the admin server');
    }
    const on = mapOf(1440, 706), off = mapOf(1440, 706, { gone: ['ai'] });
    assert.deepEqual(off.place, on.place);
});

test('a window that changes its size ends with the same map as one that was opened at that size', () => {
    const sizes = [320, 390, 600, 720, 960].map((width) => [width, phone(width)]).concat([[1366, 666], [1440, 706]]);
    for (const from of sizes) for (const to of sizes) assert.deepEqual(mapOf(...to, { from }), mapOf(...to), `from ${from[0]} to ${to[0]}`);
});

test('the height of the map from top to bottom counts only while the map shows, and nothing scrolls sideways', () => {
    for (const [width, height] of [[390, 420], [600, 330]]) assert.equal(mapOf(width, phone(width), { twin: true }).height, height, 'the live twin keeps its own height');
    assert.ok(!/\.mt-map[^{}]*\{[^}]*overflow-x/.test(css), 'the map has no scroll bar of its own');
    // new words can make a box wider, so a paint lays the narrow map out again
    assert.match(code, /if \(mt\.snug\) mtLayout\(\);/);
});
// <Jun Kai end>
