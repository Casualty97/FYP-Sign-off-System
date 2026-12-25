// Owner: Role 3, Jun Kai.
// Unit tests for where the widgets of the Dashboard board go (frontend/admin/js/dashboardPack.js). The page script
// needs nothing from a browser, so it runs here as it is. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const catalogue = require('../../backend/features/dashboard/catalogue');

const SCRIPT = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'dashboardPack.js'), 'utf8');
const board = vm.runInThisContext(`${SCRIPT}\ndashboardPack;`, { filename: 'dashboardPack.js' });

const items = (...list) => list.map((text) => { const [id, size] = text.split(':'); return { id, size }; });
// "id:column,row,width,height" for every widget, in the order given
const cells = (list, cols) => {
    const packed = board.pack(list, cols);
    return list.map((it) => { const s = packed.slots.get(it.id); return `${it.id}:${s.c},${s.r},${s.w},${s.h}`; });
};
const STANDARD = catalogue.STANDARD.map((item) => ({ id: item.type, size: item.size }));

test('the sizes are the ones the server checks a layout against', () => {
    assert.deepEqual(board.SIZES, catalogue.SIZES);
});

test('a board has 6 columns, 4 on a narrow screen and 2 on a phone, with a 16 px gap', () => {
    assert.deepEqual(board.metrics(1118), { W: 1118, cols: 6, cell: (1118 - 5 * 16) / 6 });
    assert.equal(board.metrics(2238).cols, 8);
    assert.equal(board.metrics(1900).cols, 8);
    assert.equal(board.metrics(1899).cols, 6);
    assert.equal(board.metrics(900).cols, 6);
    assert.equal(board.metrics(899).cols, 4);
    assert.equal(board.metrics(560).cols, 4);
    assert.equal(board.metrics(559).cols, 2);
    assert.equal(board.metrics(360).cell, (360 - 16) / 2);
});

test('the standard board on 6 columns: four small and the kiosk on top, the chart and Needs you under them', () => {
    assert.deepEqual(cells(STANDARD, 6), ['today:0,0,1,1', 'month:1,0,1,1', 'leaves:2,0,1,1', 'pledges:3,0,1,1', 'kiosk:4,0,2,1',
        'trends:0,1,4,2', 'needs:4,1,2,2', 'daily:0,3,2,1', 'breakdown:2,3,2,1', 'actions:4,3,2,1']);
    assert.equal(board.pack(STANDARD, 6).rows, 4);
});

test('the standard board of every role fills its rows on 6 columns with no empty cell', () => {
    for (const role of Object.keys(catalogue.STANDARDS)) {
        const list = catalogue.STANDARDS[role].map((item) => ({ id: item.type, size: item.size }));
        const packed = board.pack(list, 6);
        const used = list.reduce((sum, it) => { const s = packed.slots.get(it.id); return sum + s.w * s.h; }, 0);
        assert.equal(used, packed.rows * 6, `${role}: ${packed.rows} rows of 6 cells`);
    }
});

test('a widget takes the first free place, so a small one fills a gap an earlier wide one left', () => {
    assert.deepEqual(cells(items('a:XL', 'b:XL', 'c:S', 'd:S', 'e:M'), 6), ['a:0,0,4,2', 'b:0,2,4,2', 'c:4,0,1,1', 'd:5,0,1,1', 'e:4,1,2,1']);
    assert.deepEqual(cells(items('a:L', 'b:XL', 'c:S'), 6), ['a:0,0,2,2', 'b:2,0,4,2', 'c:0,2,1,1']);
    assert.deepEqual(cells(items('a:S', 'b:L', 'c:S', 'd:S'), 4), ['a:0,0,1,1', 'b:1,0,2,2', 'c:3,0,1,1', 'd:0,1,1,1']);
});

test('on 2 columns an extra large widget is cut to the board width and keeps its 2 rows', () => {
    assert.deepEqual(cells(items('a:S', 'b:XL', 'c:M', 'd:S'), 2), ['a:0,0,1,1', 'b:0,1,2,2', 'c:0,3,2,1', 'd:1,0,1,1']);
    assert.equal(board.pack(items('a:XL'), 4).slots.get('a').w, 4);
});

test('no two widgets share a cell and none leaves the board, whatever the order and the width', () => {
    const sizes = Object.keys(board.SIZES);
    for (const cols of [6, 4, 2]) {
        for (let seed = 1; seed <= 40; seed++) {
            const list = Array.from({ length: 15 }, (_, i) => ({ id: `w${i}`, size: sizes[(seed * 7 + i * (seed % 5 + 1)) % sizes.length] }));
            const packed = board.pack(list, cols);
            const used = new Set();
            let lowest = 0;
            for (const it of list) {
                const s = packed.slots.get(it.id);
                assert.ok(s.c >= 0 && s.c + s.w <= cols, `${it.id} inside ${cols} columns`);
                for (let r = s.r; r < s.r + s.h; r++) for (let c = s.c; c < s.c + s.w; c++) {
                    assert.ok(!used.has(`${r},${c}`), `cell ${r},${c} used twice (seed ${seed}, ${cols} columns)`);
                    used.add(`${r},${c}`);
                }
                lowest = Math.max(lowest, s.r + s.h);
            }
            assert.equal(packed.rows, lowest);
        }
    }
});

test('an empty board uses no rows, and a size nobody knows is drawn small', () => {
    assert.deepEqual(board.pack([], 6), { slots: new Map(), rows: 0 });
    assert.deepEqual(cells(items('a:HUGE', 'b:S'), 6), ['a:0,0,1,1', 'b:1,0,1,1']);
});

test('px gives a cell place in pixels with the gaps between the cells', () => {
    const m = { cols: 6, cell: 100 };
    assert.deepEqual(board.px({ c: 0, r: 0, w: 1, h: 1 }, m), { x: 0, y: 0, w: 100, h: 100 });
    assert.deepEqual(board.px({ c: 4, r: 1, w: 2, h: 2 }, m), { x: 464, y: 116, w: 216, h: 216 });
    assert.deepEqual(board.px({ c: 0, r: 3, w: 4, h: 2 }, m), { x: 0, y: 348, w: 448, h: 216 });
});

test('a held widget takes the place whose slot is nearest to where it is held', () => {
    const m = { cols: 6, cell: 100 };
    const list = items('a:S', 'b:S', 'c:S', 'd:S');
    const order = (cx, cy) => { const next = board.reorder(list, 'a', cx, cy, m); return next && next.map((it) => it.id).join(''); };
    assert.equal(order(50, 50), null, 'held over its own place');
    assert.equal(order(282, 50), 'bcad', 'held over the third place');
    assert.equal(order(900, 50), 'bcda', 'held far to the right: the last place');
    assert.equal(board.reorder(list, 'nobody', 50, 50, m), null);
    assert.deepEqual(list.map((it) => it.id), ['a', 'b', 'c', 'd'], 'the list handed in is not changed');
});

test('the place a held widget has now wins until another one is clearly nearer', () => {
    const m = { cols: 6, cell: 100 };
    const list = items('a:S', 'b:S', 'c:S');
    const moved = (cx) => board.reorder(list, 'a', cx, 50, m) !== null;
    // the middles of the first two places are at 50 and 166, so half way is 108; the place it has counts 20 px nearer
    assert.equal(moved(110), false, 'a little past half way is not enough');
    assert.equal(moved(117), false);
    assert.equal(moved(119), true, 'clearly nearer to the second place');
});

test('moving a wide widget up pushes the others down, never on top of them', () => {
    const m = { cols: 6, cell: 100 };
    const next = board.reorder(STANDARD, 'trends', 224, 108, m);
    assert.ok(next, 'held over the top row, the chart moves up');
    assert.equal(next[0].id, 'trends');
    const packed = board.pack(next, 6);
    assert.deepEqual(packed.slots.get('trends'), { c: 0, r: 0, w: 4, h: 2 });
    assert.equal(new Set(next.map((it) => it.id)).size, STANDARD.length, 'every widget is still there once');
});
// <Jun Kai end>
