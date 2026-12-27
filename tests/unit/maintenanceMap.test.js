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

const ADMIN = path.join(__dirname, '../../frontend/admin');
const read = (file) => fs.readFileSync(path.join(ADMIN, file), 'utf8').split('\r\n').join('\n');
const code = read('js/maintenance.js'), css = read('admin.css').replace(/\/\*[\s\S]*?\*\//g, '');
const part = (name) => new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`).exec(code)[0];
const table = (name) => new RegExp(`const ${name} = [\\s\\S]*?;\\n`).exec(code)[0];

// the blocks that count in a window of this width: the plain style sheet and the @media blocks that fit it, in their order
function sheet(width) {
    let out = '', at = 0;
    for (const m of css.matchAll(/@media ([^{]*)\{/g)) {
        if (m.index < at) continue;
        out += css.slice(at, m.index);
        let depth = 1, end = m.index + m[0].length;
        const from = end;
        while (depth) { const c = css[end++]; if (c === '{') depth += 1; else if (c === '}') depth -= 1; }
        const fits = m[1].split(',').some((q) => /width/.test(q) && !/height|prefers|print/.test(q) && [...q.matchAll(/(min|max)-width: (\d+)px/g)].every(([, side, px]) => (side === 'min' ? width >= +px : width <= +px)));
        if (fits) out += css.slice(from, end - 1);
        at = end;
    }
    return out + css.slice(at);
}
// what a rule says in that window: the last value of a property under exactly this selector
function styleOf(width) {
    const text = sheet(width);
    return (selector, name) => {
        let found;
        for (const m of text.matchAll(/([^{}]+)\{([^{}]*)\}/g)) if (m[1].trim() === selector) for (const p of m[2].split(';')) { const i = p.indexOf(':'); if (p.slice(0, i).trim() === name) found = p.slice(i + 1).trim(); }
        return found;
    };
}
const px = (say, name) => parseFloat(say(':root', name));

// the map in a card that gives it `room` pixels
function mapOf(width, room, change = {}) {
    const say = styleOf(width), box = (w, h, margin = '0px') => ({ offsetWidth: w, offsetHeight: h, margin, style: {} }), put = () => ({ at: {}, setAttribute(k, v) { this.at[k] = v; }, style: {} });
    const wide = { tablets: 'wa', admin: 'wk', kiosk: 'wk', pc: 'wt', ai: 'wd', database: 'wd', archive: 'wd', email: 'wo', tree: 'wo', pledge: 'wo' };
    const node = Object.fromEntries(Object.keys(wide).map((id) => [id, box(px(say, '--mt-' + wide[id]), px(say, id === 'pc' ? '--mt-tile-h' : '--mt-n-h'), (id === 'pc' && say('.mt-tile', 'margin-left')) || undefined)]));
    for (const id in change) Object.assign(node[id], change[id]);
    const page = vm.createContext({ maintenanceVerdict: { stepsFor: () => [] }, maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), getComputedStyle: (el) => ({ marginLeft: el.margin }) });
    vm.runInContext([table('MT_NODES'), table('MT_COLS'), table('MT_ROWS'), table('MT_EDGES'), table('mtClamp'), 'const mt = { el: {}, G: { x: {}, y: {}, w: {}, h: {} } };', part('mtLayout'), part('mtFitHead')].join('\n'), page);
    const E = vm.runInContext('mt', page).el, edges = vm.runInContext('MT_EDGES', page);
    Object.assign(E, { map: { clientWidth: room, clientHeight: 330, classList: { toggle() {} } }, node, pcLabel: box(96, 18), svg: put(), frame: put(), edge: Object.fromEntries(edges.map((k) => [k, put()])) });
    vm.runInContext('mtLayout()', page);
    // the place a visitor of the page sees: with the margin of the box
    const place = Object.fromEntries(Object.entries(node).map(([id, el]) => { const left = parseFloat(el.style.left) + parseFloat(el.margin), top = parseFloat(el.style.top); return [id, { left, top, right: left + el.offsetWidth, bottom: top + el.offsetHeight }]; }));
    const f = E.frame.at;
    return { place, frame: { left: f.x, top: f.y, right: f.x + f.width, bottom: f.y + f.height }, line: Object.fromEntries(edges.map((k) => [k, E.edge[k].at.d])) };
}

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
    const now = mapOf(1366, 666), before = mapOf(1366, 666, { pc: { offsetWidth: 184, margin: '0px' } });
    assert.equal(now.place.pc.right, before.place.pc.right);
    assert.ok(now.place.pc.left - now.frame.left >= 6 && now.place.pc.left < before.place.pc.left);
    delete now.place.pc;
    delete before.place.pc;
    assert.deepEqual(now, before);
});
// <Jun Kai end>
