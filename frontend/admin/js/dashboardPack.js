// Owner: Role 3, Jun Kai.
// Where each widget of the Dashboard board goes. The board is a grid of square cells (6 columns, 4 or 2 on a narrow
// screen) and every widget takes the first free place, row by row, in the order the admin gave them. Nothing here
// touches the page, so the unit tests load this file too (tests/unit/dashboardPack.test.js).
// <Jun Kai start>
const dashboardPack = (function () {
    'use strict';
    // columns and rows of each size, the same as backend/features/dashboard/catalogue.js
    const SIZES = { S: [1, 1], M: [2, 1], L: [2, 2], XL: [4, 2] };
    const GAP = 16;

    // how many columns a board this wide has, and the side of one cell
    function metrics(width) {
        // 8 on a very wide screen, where 6 square cells of 360 px would be mostly empty
        const cols = width >= 1900 ? 8 : width >= 900 ? 6 : width >= 560 ? 4 : 2;
        return { W: width, cols: cols, cell: (width - GAP * (cols - 1)) / cols };
    }

    // list: [{ id, size }] in the admin's order. Gives the cell of each widget ({ c, r, w, h }) and the rows used.
    // A widget wider than the board (Extra large on 2 columns) is cut to the board's width.
    function pack(list, cols) {
        const taken = [];
        const slots = new Map();
        let rows = 0;
        const free = (r, c, w, h) => {
            for (let y = r; y < r + h; y++) for (let x = c; x < c + w; x++) if (taken[y] && taken[y][x]) return false;
            return true;
        };
        list.forEach((it) => {
            const size = SIZES[it.size] || SIZES.S;
            const w = Math.min(size[0], cols), h = size[1];
            for (let r = 0; ; r++) {
                let c = 0;
                while (c <= cols - w && !free(r, c, w, h)) c++;
                if (c > cols - w) continue;
                for (let y = r; y < r + h; y++) {
                    taken[y] = taken[y] || [];
                    for (let x = c; x < c + w; x++) taken[y][x] = 1;
                }
                slots.set(it.id, { c: c, r: r, w: w, h: h });
                rows = Math.max(rows, r + h);
                break;
            }
        });
        return { slots: slots, rows: rows };
    }

    // a cell place in pixels on the board
    function px(slot, m) {
        const step = m.cell + GAP;
        return { x: slot.c * step, y: slot.r * step, w: slot.w * m.cell + (slot.w - 1) * GAP, h: slot.h * m.cell + (slot.h - 1) * GAP };
    }

    // While a widget is held: it takes the place in the order whose slot is nearest to where it is held (cx, cy is
    // the middle of the held widget). Gives the new order, or null when it stays where it is. The place it has now
    // counts as a fifth of a cell nearer than it is, so the order does not flip between two places that are about
    // as near.
    function reorder(list, id, cx, cy, m) {
        const at = list.findIndex((it) => it.id === id);
        if (at < 0) return null;
        const held = list[at], rest = list.filter((it) => it.id !== id);
        const far = (order) => {
            const slot = px(pack(order, m.cols).slots.get(id), m);
            return Math.hypot(slot.x + slot.w / 2 - cx, slot.y + slot.h / 2 - cy);
        };
        let best = -1, bestFar = far(list) - m.cell * 0.2;
        for (let k = 0; k <= rest.length; k++) {
            if (k === at) continue;
            const d = far(rest.slice(0, k).concat(held, rest.slice(k)));
            if (d < bestFar) { bestFar = d; best = k; }
        }
        return best < 0 ? null : rest.slice(0, best).concat(held, rest.slice(best));
    }

    // One place to the left, right, up or down with an arrow key: the nearest place in that direction that another place in
    // the order gives. Beside a widget only a place in the same rows counts, above and under it one in the same columns comes
    // first. The new order is the one of a drag to there (reorder), or null when there is none.
    function step(list, id, way, m) {
        const at = list.findIndex((it) => it.id === id);
        if (at < 0) return null;
        const held = list[at], rest = list.filter((it) => it.id !== id), here = pack(list, m.cols).slots.get(id);
        const flat = way === 'left' || way === 'right', on = way === 'right' || way === 'down' ? 1 : -1;
        // how far two places are apart along one side, 0 when they share a column or a row
        const apart = (a, long, b, wide) => Math.max(0, b - (a + long - 1), a - (b + wide - 1));
        let best = null, bestFar = Infinity;
        for (let k = 0; k <= rest.length; k++) {
            const slot = pack(rest.slice(0, k).concat(held, rest.slice(k)), m.cols).slots.get(id);
            const ahead = on * (flat ? slot.c - here.c : slot.r - here.r), aside = flat ? apart(here.r, here.h, slot.r, slot.h) : apart(here.c, here.w, slot.c, slot.w);
            if (ahead <= 0 || (flat && aside)) continue;
            const shift = Math.abs(flat ? slot.r - here.r : slot.c - here.c), far = (aside ? 10000 : 0) + ahead * 100 + shift;
            if (far < bestFar) { bestFar = far; best = slot; }
        }
        if (!best) return null;
        const to = px(best, m);
        return reorder(list, id, to.x + to.w / 2, to.y + to.h / 2, m);
    }

    return { SIZES: SIZES, GAP: GAP, metrics: metrics, pack: pack, px: px, reorder: reorder, step: step };
}());
// <Jun Kai end>
