// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The drawing of the centre for the look "room": one hall, drawn by hand in numbers. 1 unit = 1 px at 1208 x 548.
// It only draws and measures. The page moves the camera, sets the classes and writes the names.
window.roomScene = (() => {
    // the camera: turned 10 degrees to the left, looking down 29 degrees, no perspective, so every edge stays parallel
    const YAW = 10 * Math.PI / 180, DOWN = 29 * Math.PI / 180, OX = 286, OY = 456;
    const cy = Math.cos(YAW), sy = Math.sin(YAW), cd = Math.cos(DOWN), sd = Math.sin(DOWN);
    // one step to the right, up and to the back, in px
    const VX = [cy, sy * sd], VY = [0, -cd], VZ = [sy, -cy * sd];
    const P = (x, y, z) => [OX + x * VX[0] + z * VZ[0], OY + x * VX[1] + y * VY[1] + z * VZ[1]];
    const n1 = (v) => Math.round(v * 100) / 100, n4 = (v) => Math.round(v * 1e4) / 1e4;
    const pt = (p) => n1(p[0]) + ' ' + n1(p[1]);
    const poly = (ps) => 'M' + ps.map(pt).join('L') + 'Z';
    const path = (d, cls, more = '') => `<path d="${d}" class="${cls}"${more}/>`;
    // a flat sheet in the room: what is inside is drawn in the units of the sheet, to the right and down
    const sheet = (at, u, v, inner) => { const o = P(...at); return `<g transform="matrix(${[...u, ...v, ...o].map(n4).join(' ')})">${inner}</g>`; };
    const front = (x, y, z, inner) => sheet([x, y, z], VX, [0, cd], inner);
    const topOf = (x, y, z, inner) => sheet([x, y, z], VX, [-VZ[0], -VZ[1]], inner);
    const side = (x, y, z, inner) => sheet([x, y, z], VZ, [0, cd], inner);
    const rect = (x, y, w, h, r, cls, more = '') => `<rect x="${n1(x)}" y="${n1(y)}" width="${n1(w)}" height="${n1(h)}"${r ? ` rx="${r}"` : ''} class="${cls}"${more}/>`;

    // where everything stands. The server PC is a stage of 16 with its front left corner at 0, 0
    const PC = { x: 0, y: 0, z: 0, w: 392, h: 16, d: 276 }, T = PC.h;
    const AT = {
        archive: { x: 22, y: T, z: 14, w: 88, h: 38, d: 52 },
        database: { x: 88, y: T, z: 208, r: 45, h: 80 },
        kiosk: { x: 154, y: T, z: 104, w: 92, h: 82, d: 52 },
        admin: { x: 290, y: T, z: 104, w: 80, h: 92, d: 52 },
        ai: { x: 308, y: T + 92, z: 108, w: 44, h: 6, d: 44 },
        email: { x: 624, y: 0, z: 36, w: 60, h: 58, d: 34 },
        tree: { x: 344, y: 0, z: 420, w: 482, h: 184, d: 15, foot: 12 },
        pledge: { x: 709, y: 0, z: 36, w: 180, h: 106, d: 9, foot: 36 }
    };
    // the third stand is the last to come: the page says how many tablets it knows
    const TABS = [{ n: 3, x: 568, z: 96 }, { n: 2, x: 504, z: 48 }, { n: 1, x: 440, z: 0 }];

    // the tones of the matt faces: the light comes from the upper left, so the top is the lightest and the right side the darkest
    const BODY = { top: '#3d7d68', lit: '#33705b', front: '#2a6350', side: '#1c4a3b' }, STAGE = { top: '#1a4a3b', lit: '#1c4f3f', front: '#174235', side: '#113429' };
    const CASE = { top: '#3d7d68', lit: '#2a6350', front: '#1f5141', side: '#174033' }, FOOT = { top: '#1c4a3b', lit: '#16392e', front: '#143529', side: '#0f2b22' };
    let uid = 0, defs = [];

    // the outside line of a set of points, for the bodies, the shadows and the measuring
    const hull = (ps) => {
        const s = ps.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]), half = (list) => { const out = []; for (const p of list) { while (out.length > 1 && (out.at(-1)[0] - out.at(-2)[0]) * (p[1] - out.at(-2)[1]) - (out.at(-1)[1] - out.at(-2)[1]) * (p[0] - out.at(-2)[0]) <= 0) out.pop(); out.push(p); } return out.slice(0, -1); };
        return half(s).concat(half(s.reverse()));
    };
    const corners = (b) => [0, 1].flatMap((i) => [0, 1].flatMap((j) => [0, 1].map((k) => [b.x + i * b.w, b.y + j * b.h, b.z + k * b.d])));
    // the ground plan of a body: a rectangle with round corners, as [x, z]
    const plan = (b, r, grow = 0) => {
        const x = b.x - grow, z = b.z - grow, w = b.w + 2 * grow, d = b.d + 2 * grow, out = [], n = r > 8 ? 8 : 5; r = Math.max(0.01, r + grow);
        for (const [px, pz, a0] of [[x + w - r, z + d - r, 0], [x + r, z + d - r, 1], [x + r, z + r, 2], [x + w - r, z + r, 3]]) for (let i = 0; i <= n; i++) { const a = (a0 + i / n) * Math.PI / 2; out.push([px + r * Math.cos(a), pz + r * Math.sin(a)]); }
        return out;
    };
    const ring = (cx, cz, r) => Array.from({ length: 32 }, (_, i) => [cx + r * Math.cos(i * Math.PI / 16), cz + r * Math.sin(i * Math.PI / 16)]);
    // a shadow falls to the right and a little to the back; under each body lies a thin dark line, so that it stands
    const LX = 0.36, LZ = 0.16;
    const shade = (foot, floor, h, from = 0) => path(poly(hull(foot.flatMap(([x, z]) => [from, h].map((y) => P(x + y * LX, floor, z + y * LZ))))), 'rs-shade');
    const seat = (b, r, floor) => path(poly(plan(b, r, 2.5).map(([x, z]) => P(x, floor, z))), 'rs-seat');

    // all upright faces of a body are one shape. Upright edges stay upright on the paper, so its tone depends on x alone
    const stand = (foot, y, h, tone, turns, cls = '') => {
        const low = foot.map(([x, z]) => P(x, y, z)), high = foot.map(([x, z]) => P(x, y + h, z)), id = 'rs' + uid + 'g' + defs.length;
        const x0 = Math.min(...low.map((p) => p[0])), x1 = Math.max(...low.map((p) => p[0]));
        defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n1(x0)}" y1="0" x2="${n1(x1)}" y2="0">` + turns(x0, x1).map(([at, c]) => `<stop offset="${n4(Math.max(0, Math.min(1, (at - x0) / (x1 - x0))))}" stop-color="${tone[c]}"/>`).join('') + '</linearGradient>');
        return path(poly(hull(low.concat(high))), 'rs-body ' + cls, ` fill="url(#${id})"`) + path(poly(high), 'rs-lid ' + cls, ` fill="${tone.top}"`);
    };
    const block = (b, r = 3, tone = BODY, cls = '') => {
        const fl = P(b.x + r, 0, b.z)[0], fr = P(b.x + b.w - r, 0, b.z)[0], sr = P(b.x + b.w, 0, b.z + r)[0];
        return stand(plan(b, r), b.y, b.h, tone, (x0) => [[x0, 'lit'], [fl, 'lit'], [fl + 1, 'front'], [fr, 'front'], [sr, 'side']], cls);
    };
    const disc = (cx, cz, r, y, h, tone = BODY, cls = '') => stand(ring(cx, cz, r), y, h, tone, (x0, x1) => { const w = x1 - x0; return [[x0, 'front'], [x0 + w * 0.26, 'lit'], [x0 + w * 0.5, 'front'], [x0 + w * 0.92, 'side']]; }, cls);
    const oval = (cx, cz, r, y, cls) => { const p = P(cx, y, cz); return `<ellipse cx="${n1(p[0])}" cy="${n1(p[1])}" rx="${n1(r)}" ry="${n1(r * sd)}" class="${cls}"/>`; };

    const TREE = '%%TREE%%', CANOPY = '%%CANOPY%%', TRUNK = '%%TRUNK%%';
    const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
    const line = (d, cls = 'rs-line') => path(d, cls);

    const draw = {
        pc: () => shade(plan(PC, 16), 0, PC.h) + block(PC, 16, STAGE, 'rs-stage') + line(poly(plan(PC, 16, -9).map(([x, z]) => P(x, T, z))), 'rs-rim') +
            // the front of a PC: the button, the slot and the grille
            front(0, T, 0, many(22, (i) => rect(PC.w - 144 + i * 5.6, 4.5, 2, 7.5, 1, 'rs-slot')) + rect(PC.w - 196, 7.5, 30, 2, 1, 'rs-slot') + rect(PC.w - 208, 6, 5, 5, 2.5, 'rs-slot')),
        admin: () => { const b = AT.admin; return shade(plan(b, 5), T, b.h) + seat(b, 5, T) + block(b, 5) + front(b.x, b.y + b.h, b.z, many(4, (i) => rect(8, 8 + i * 20, b.w - 16, 16, 2, 'rs-in') + rect(13, 15 + i * 20, 18, 2, 1, 'rs-soft') + rect(b.w - 27, 14 + i * 20, 14, 4, 1.5, 'rs-mark'))); },
        kiosk: () => { const b = AT.kiosk; return shade(plan(b, 5), T, b.h) + seat(b, 5, T) + block(b, 5) + front(b.x, b.y + b.h, b.z, rect(8, 9, b.w - 16, 39, 2, 'rs-in') + many(13, (i) => rect(14 + i * 5.2, 14, 2, 29, 1, 'rs-fin')) + rect(8, 53, b.w - 16, 17, 2, 'rs-in') + rect(13, 60.5, 18, 2, 1, 'rs-soft') + rect(b.w - 27, 59.5, 14, 4, 1.5, 'rs-mark')); },
        ai: () => { const b = AT.ai, pins = many(4, (i) => rect(12 + i * 6, 4, 2.6, 4, 1, 'rs-mark') + rect(12 + i * 6, b.d - 8, 2.6, 4, 1, 'rs-mark') + rect(4, 12 + i * 6, 4, 2.6, 1, 'rs-mark') + rect(b.w - 8, 12 + i * 6, 4, 2.6, 1, 'rs-mark')); return seat(b, 5, b.y) + block(b, 5) + topOf(b.x, b.y + b.h, b.z + b.d, pins) + block({ x: b.x + 11, y: b.y + b.h, z: b.z + 11, w: b.w - 22, h: 6, d: b.d - 22 }, 3, CASE) + topOf(b.x + 11, b.y + b.h + 6, b.z + b.d - 11, rect(11, 11, b.w - 44, b.d - 44, 2, 'rs-die')); },
        database: () => { const b = AT.database; return shade(ring(b.x, b.z, b.r), T, b.h) + path(poly(ring(b.x, b.z, b.r + 2.5).map(([x, z]) => P(x, T, z))), 'rs-seat') + [0, 1, 2].map((i) => (i ? disc(b.x, b.z, b.r - 4, b.y + i * 28 - 6, 6, FOOT, 'rs-bare') : '') + disc(b.x, b.z, b.r, b.y + i * 28, 23)).join('') + oval(b.x, b.z, b.r - 9, b.y + b.h - 1, 'rs-line rs-faint') + oval(b.x, b.z, 6, b.y + b.h - 1, 'rs-line rs-faint'); },
        archive: () => { const b = AT.archive, l = { ...b, y: b.y + 4, h: b.h - 8 }; return shade(plan(b, 3), T, b.h) + seat(b, 3, T) + block({ x: b.x + 4, y: b.y, z: b.z + 4, w: b.w - 8, h: 4, d: b.d - 8 }, 2, FOOT, 'rs-quiet') + block(l, 3) + block({ x: b.x - 2, y: b.y + b.h - 4, z: b.z - 2, w: b.w + 4, h: 4, d: b.d + 4 }, 3) + front(b.x, l.y + l.h, b.z, many(3, (i) => rect(6, 4 + i * 9, b.w - 12, 6.5, 1.5, 'rs-in') + rect(b.w / 2 - 9, 6 + i * 9, 18, 2.4, 1.2, 'rs-mark'))); },
        email: () => {
            // a letter box, built like the racks, with a letter half in its slot
            const b = AT.email, top = b.h - 17, l = { ...b, y: 4, h: top - 4 }, w = 38, x = (b.w - w) / 2;
            return shade(plan(b, 4), 0, top) + seat(b, 4, 0) + block({ x: b.x + 4, y: 0, z: b.z + 4, w: b.w - 8, h: 4, d: b.d - 8 }, 2, FOOT, 'rs-quiet') + block(l, 4) +
                topOf(b.x, top, b.z + b.d, rect(x - 4, b.d / 2 - 4, w + 8, 8, 2, 'rs-hole')) + front(b.x + x, b.h, b.z + b.d / 2, rect(0, 0, w, 17, 1.5, 'rs-letter') + line(`M1 1L${w / 2} 13L${w - 1} 1`, 'rs-fold')) +
                front(b.x, top, b.z, rect(8, 8, b.w - 16, 20, 2, 'rs-in') + rect(b.w / 2 - 9, 12, 18, 3, 1.5, 'rs-mark'));
        },
        tree: () => {
            const b = AT.tree, y = b.foot, f = 5;
            return shade(plan(b, 3), 0, b.h + y) + block({ x: b.x + 26, y: 0, z: b.z, w: b.w - 52, h: y, d: b.d }, 2, FOOT, 'rs-quiet') + block({ ...b, y }, 3, CASE) +
                front(b.x + f, y + b.h - f, b.z, screenOf(b.w - 2 * f, b.h - 2 * f));
        },
        pledge: () => {
            const b = AT.pledge, mid = b.x + b.w / 2, y = b.foot, g = { x: b.x, y, z: b.z, w: b.w, h: b.h, d: b.d }, base = { x: mid - 36, y: 0, z: b.z - 18, w: 72, h: 5, d: 44 };
            const notes = [[0, 0, -2], [1, 0, 1], [2, 0, -1], [3, 0, 2], [0, 1, 2], [1, 1, -2], [2, 1, 2], [0, 2, -1], [1, 2, 1]];
            const inner = notes.map(([i, j, a]) => { const x = 13 + i * 38.5, yy = 12 + j * 29; return `<g transform="rotate(${a} ${x + 16} ${yy + 12})">` + rect(x, yy, 32, 23, 1.5, 'rs-note rs-n' + (i + j * 2) % 3) + rect(x + 5, yy + 7, 19 - (i + j) % 2 * 4, 2, 1, 'rs-pen') + rect(x + 5, yy + 12, 13 + (i * 3 + j) % 3 * 3, 2, 1, 'rs-pen') + '</g>'; }).join('');
            return shade(plan({ ...g, x: g.x + 30, w: g.w - 60 }, 3), 0, b.h + y, y + 30).replace('rs-shade', 'rs-shade rs-soft-shade') + shade(plan(base, 5), 0, 5) + seat(base, 5, 0) + block(base, 5) + disc(mid, b.z + 7, 5, 5, y - 4) + block(g, 3, CASE) +
                front(b.x + 5, y + b.h - 5, b.z, rect(0, 0, b.w - 10, b.h - 10, 1, 'rs-screen') + `<g class="rs-on">${rect(0, 0, b.w - 10, b.h - 10, 1, 'rs-board')}${inner}</g>`);
        },
        tablets: () => TABS.map((t) => {
            // the tablet leans back, so that a visitor who stands in front of it can read it
            const w = 72, h = 52, r = 6, lean = 52 * Math.PI / 180, up = Math.sin(lean), back = Math.cos(lean), y = 76, thick = 6;
            const spot = (a, b, off) => P(t.x - w / 2 + a, y + b * up - off * back, t.z - h * back / 2 + b * back + off * up);
            const v = [-VY[0] * up - VZ[0] * back, -VY[1] * up - VZ[1] * back], o = [t.x - w / 2, y + h * up, t.z + h * back / 2];
            const edge = plan({ x: 0, z: 0, w, d: h }, r);
            return `<g class="rs-tab" data-n="${t.n}">` + shade(ring(t.x, t.z, 21), 0, 3) + shade(plan({ x: t.x - w / 2, z: t.z - 16, w, d: 32 }, 5), 0, y + 18, y + 14) + path(poly(ring(t.x, t.z, 23.5).map(([x, z]) => P(x, 0, z))), 'rs-seat') +
                disc(t.x, t.z, 21, 0, 4) + disc(t.x, t.z + 3, 3.6, 4, y + 16) +
                path(poly(hull(edge.flatMap(([a, b]) => [spot(a, b, 0), spot(a, b, thick)]))), 'rs-body', ` fill="${BODY.side}"`) +
                sheet(o, VX, v, rect(0, 0, w, h, r, 'rs-lid', ` fill="${BODY.top}"`) + rect(4.5, 4.5, w - 9, h - 9, 2.5, 'rs-screen') + '<g class="rs-form">' + rect(4.5, 4.5, w - 9, h - 9, 2.5, 'rs-lit') + rect(11, 11, 30, 4.5, 1.5, 'rs-ink') + many(3, (n) => rect(11 + n * 17, 20, 14, 10, 2, 'rs-ink2')) + rect(11, 35, 22, 7, 2, 'rs-ink') + '</g>') + '</g>';
        }).join('')
    };
    function screenOf(w, h) {
        const s = w / 1000, dy = (h - 372.4 * s) / 2;
        return rect(0, 0, w, h, 1, 'rs-screen') + `<g class="rs-ghost" transform="translate(0 ${n1(dy)}) scale(${n4(s)})"><path d="${CANOPY}"/><path d="${TRUNK}"/></g>` +
            `<image class="rs-on" href="${TREE}" width="${n1(w)}" height="${n1(h)}" preserveAspectRatio="xMidYMid slice"/>`;
    }
    // the light of the tree wall on the floor in front of it. It goes out with the picture
    const spill = () => { const b = AT.tree, f = (a, d) => path(poly([P(b.x + 6, 0, b.z), P(b.x + b.w - 6, 0, b.z), P(b.x + b.w - 6 - a, 0, b.z - d), P(b.x + 6 - a, 0, b.z - d)]), 'rs-spill'); return f(32, 132) + f(18, 76); };

    // the rails: points on the floor or on the stage, round corners. [x, height, z]
    // Lines that cross do so behind the kiosk server or behind the admin server, where nobody sees it
    const A = AT.admin, K = AT.kiosk, D = AT.database, E = AT.email, L = AT.pledge, W = AT.tree, EDGE = PC.w;
    const lane = (from, z, x, end) => [[...from.map(([a, c]) => [a, T, c]), [EDGE, T, z]], [[EDGE + 4, 0, z], [x, 0, z], [x, 0, end]]];
    const RAILS = {
        ta: [[[A.x + A.w, T, 130], [EDGE, T, 130]], ...TABS.slice().reverse().map((t, i) => [[i ? t.x - 64 : EDGE + 4, 0, 130], [t.x, 0, 130], [t.x, 0, t.z + 21]])],
        ae: lane([[A.x + A.w, 146]], 146, E.x + E.w / 2, E.z + E.d),
        ia: [[[AT.ai.x + 22, AT.ai.y, 120], [AT.ai.x + 22, AT.ai.y, 130]]],
        ad: [[[A.x + 36, T, A.z + A.d], [A.x + 36, T, 208], [D.x + 40, T, 208]]],
        da: [[[66, T, AT.archive.z + AT.archive.d], [66, T, D.z - 30]]],
        kp: lane([[K.x + 70, K.z + K.d], [K.x + 70, 174]], 174, L.x + 90, L.z + 20),
        dp: lane([[D.x + 40, 190]], 190, L.x + 108, L.z + 20),
        dt: lane([[D.x + 36, 228]], 228, 432, W.z),
        kt: lane([[K.x + 40, K.z + K.d], [K.x + 40, 244]], 244, 414, W.z)
    };
    const RAIL_KEYS = ['ia', 'ae', 'ta', 'ad', 'da', 'dt', 'dp', 'kt', 'kp'];
    // the camera is flat, so a curve bent in the room is the same curve bent on the paper
    const bend = (ps, r = 14) => {
        const v = (a, b, l) => a.map((n, i) => n + (b[i] - n) * l), len = (a, b) => Math.hypot(...a.map((n, i) => b[i] - n));
        let d = 'M' + pt(P(...ps[0]));
        for (let i = 1; i < ps.length - 1; i++) {
            const a = ps[i - 1], c = ps[i], b = ps[i + 1], climb = a[1] !== c[1] || b[1] !== c[1], q = climb ? 2 : Math.min(r, len(a, c) / 2, len(c, b) / 2);
            d += 'L' + pt(P(...v(c, a, q / len(a, c)))) + 'Q' + pt(P(...c)) + ' ' + pt(P(...v(c, b, q / len(c, b))));
        }
        return d + 'L' + pt(P(...ps.at(-1)));
    };
    const rail = (k) => `<g class="rs-rail" data-e="${k}">${['rs-bed', 'rs-band'].map((c) => RAILS[k].map((ps, i) => path(bend(ps), c, k === 'ta' && i ? ` data-n="${i}"` : '')).join('')).join('')}</g>`;

    // ---- measuring ----
    const ids = ['tablets', 'admin', 'ai', 'kiosk', 'database', 'pc', 'archive', 'email', 'tree', 'pledge'];
    const ORDER = ['tree', 'database', 'admin', 'ai', 'kiosk', 'archive', 'tablets', 'email', 'pledge'];
    const flat = (b) => corners(b).map((p) => P(...p));
    const HULLS = {
        pc: [hull(flat(PC))], admin: [hull(flat(AT.admin))], kiosk: [hull(flat(AT.kiosk))], ai: [hull(flat(AT.ai))], archive: [hull(flat({ ...AT.archive, x: AT.archive.x - 2, z: AT.archive.z - 2, w: AT.archive.w + 4, d: AT.archive.d + 4 }))], email: [hull(flat(AT.email))],
        database: [(() => { const b = AT.database, a = P(b.x, b.y, b.z), t = P(b.x, b.y + b.h, b.z), ry = b.r * sd; return hull(Array.from({ length: 24 }, (_, i) => [a, t].map((c) => [c[0] + b.r * Math.cos(i * Math.PI / 12), c[1] + ry * Math.sin(i * Math.PI / 12)])).flat()); })()],
        tree: [hull(flat({ ...AT.tree, y: AT.tree.foot })), hull(flat({ ...AT.tree, x: AT.tree.x + 26, w: AT.tree.w - 52, h: AT.tree.foot }))],
        pledge: [hull(flat({ ...AT.pledge, y: AT.pledge.foot })), hull(flat({ x: AT.pledge.x + AT.pledge.w / 2 - 36, y: 0, z: AT.pledge.z - 18, w: 72, h: AT.pledge.foot, d: 44 }))],
        tablets: TABS.map((t) => { const b = P(t.x, 0, t.z), f = (y, z) => [P(t.x - 36, y, t.z + z), P(t.x + 36, y, t.z + z)]; return hull([...f(76, -16), ...f(72, -11), ...f(117, 16), ...f(113, 21), [b[0] - 21, b[1]], [b[0] + 21, b[1]], [b[0], b[1] + 10]]); })
    };
    // the screens of the stands alone: a foot may be cut off, a screen that matters may not
    const SCREENS = TABS.map((t) => { const f = (y, z) => [P(t.x - 36, y, t.z + z), P(t.x + 36, y, t.z + z)]; return hull([...f(76, -16), ...f(72, -11), ...f(117, 16), ...f(113, 21)]); });
    // for the names a stand is its screen, its pole and its foot: beside the pole there is room
    const STANDS = TABS.map((t, i) => { const b = P(t.x, 0, t.z), p = P(t.x, 92, t.z), up = (o, dx) => [o[0] + dx, o[1]]; return [SCREENS[i], hull([up(b, -4), up(b, 4), up(p, -4), up(p, 4)]), hull([up(b, -21), up(b, 21), [b[0], b[1] - 10], [b[0], b[1] + 10]])]; });
    // only the stands that the page knows are drawn, so only these count
    const shown = (id, known = 3) => (id === 'tablets' ? HULLS.tablets.filter((_, i) => TABS[i].n <= Math.max(1, known)) : HULLS[id]);
    const boxOf = (hs) => { const ps = hs.flat(), xs = ps.map((p) => p[0]), ys = ps.map((p) => p[1]); return { l: Math.min(...xs), t: Math.min(...ys), r: Math.max(...xs), b: Math.max(...ys) }; };
    const BOX = Object.fromEntries(ids.map((id) => [id, boxOf(HULLS[id])]));
    const at = (cam, b) => ({ l: b.l * cam.k + cam.x, t: b.t * cam.k + cam.y, r: b.r * cam.k + cam.x, b: b.b * cam.k + cam.y });
    const meet = (a, b, air = 0) => a.l < b.r + air && b.l < a.r + air && a.t < b.b + air && b.t < a.b + air;
    // does a box touch a part? The parts are lying a little askew, so their real outline counts and not the box around it
    const touch = (r, h) => {
        const hb = h.box, s = h.side; if (r.l >= hb.r || r.r <= hb.l || r.t >= hb.b || r.b <= hb.t) return false;
        for (let i = 0; i < h.length; i++) {
            const a = h[i], b = h[(i + 1) % h.length], nx = b[1] - a[1], ny = a[0] - b[0], lim = nx * a[0] + ny * a[1];
            const lo = Math.min(nx * r.l, nx * r.r) + Math.min(ny * r.t, ny * r.b), hi = Math.max(nx * r.l, nx * r.r) + Math.max(ny * r.t, ny * r.b);
            if (s ? lo >= lim : hi <= lim) return false;
        }
        return true;
    };
    const seen = (hs, cam) => hs.map((h) => { const o = h.map((p) => [p[0] * cam.k + cam.x, p[1] * cam.k + cam.y]); o.box = boxOf([o]); o.side = h.side; return o; });

    for (const h of [...ids.flatMap((id) => HULLS[id]), ...STANDS.flat()]) { h.box = boxOf([h]); h.side = h.reduce((a, p, i) => { const q = h[(i + 1) % h.length]; return a + p[0] * q[1] - q[0] * p[1]; }, 0) > 0; }
    // how far a box is from an outline
    const gap = (r, h) => {
        if (touch(r, h)) return 0;
        let d = Infinity;
        for (let i = 0; i < h.length; i++) {
            const a = h[i], b = h[(i + 1) % h.length], ux = b[0] - a[0], uy = b[1] - a[1], uu = ux * ux + uy * uy || 1;
            d = Math.min(d, Math.hypot(Math.max(r.l - a[0], 0, a[0] - r.r), Math.max(r.t - a[1], 0, a[1] - r.b)));
            for (const [x, y] of [[r.l, r.t], [r.r, r.t], [r.l, r.b], [r.r, r.b]]) { const t = Math.max(0, Math.min(1, ((x - a[0]) * ux + (y - a[1]) * uy) / uu)); d = Math.min(d, Math.hypot(x - a[0] - t * ux, y - a[1] - t * uy)); }
        }
        return d;
    };
    const away = (r, b) => Math.max(0, b.l - r.r, r.l - b.r, b.t - r.b, r.t - b.b);

    // ---- the frame: the camera and the names together ----
    // One rule for every size: what is in the picture is complete and has its name at its own part. No name lies on a line,
    // on another part or on another name. What does not fit steps out with its lines and stands in cam.out
    const PARTS = ['tree', 'pledge', 'kiosk', 'database', 'admin', 'archive', 'tablets', 'email', 'pc'], STAGED = new Set(['admin', 'kiosk', 'ai', 'database', 'archive', 'pc']);
    // who gets nothing over a line, and where the line comes from
    const USER = { kt: 'tree', kp: 'pledge', dt: 'tree', dp: 'pledge', da: 'archive', ad: 'database', ta: 'tablets', ae: 'email', ia: 'ai' }, FROM = { kt: 'kiosk', kp: 'kiosk', dt: 'database', dp: 'database', da: 'database', ad: 'admin', ta: 'admin', ae: 'admin', ia: 'admin' };
    // the lines that a fault cuts are dashed: the sign never stands on them
    const CUTS = { kiosk: ['kt', 'kp'], database: ['dt', 'dp', 'da', 'ad'], admin: ['ta', 'ae', 'ad'], tablets: ['ta'], email: ['ae'], archive: ['da'], tree: ['kt', 'dt'], pledge: ['kp', 'dp'] };
    // the side of a part where its name likes to stand (b under it, a above it, l left, r right) and where along this side
    const HOME = { tablets: ['b', 0.5], admin: ['b', 0.5], kiosk: ['b', 0.5], ai: ['a', 0.5], database: ['a', 0.5], pc: ['b', 0.8], archive: ['b', 0], email: ['b', 0.5], tree: ['l', 0], pledge: ['a', 1] };
    const reach = (hs, l, r, down) => {
        let y = null;
        for (const h of hs) for (let i = 0; i < h.length; i++) {
            const a = h[i], b = h[(i + 1) % h.length], lo = Math.max(l, Math.min(a[0], b[0])), hi = Math.min(r, Math.max(a[0], b[0]));
            if (lo > hi) continue;
            for (const x of [lo, hi]) { const v = a[0] === b[0] ? (down ? Math.max(a[1], b[1]) : Math.min(a[1], b[1])) : a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); if (y === null || (down ? v > y : v < y)) y = v; }
        }
        return y;
    };
    // a line and a box: how far is the line from the middle of the box, with the box grown by m
    const cross = (r, a, b, m) => {
        let t0 = 0, t1 = 1;
        for (const [p, d, lo, hi] of [[a[0], b[0] - a[0], r.l - m, r.r + m], [a[1], b[1] - a[1], r.t - m, r.b + m]]) {
            if (Math.abs(d) < 1e-6) { if (p <= lo || p >= hi) return false; continue; }
            const u = (lo - p) / d, v = (hi - p) / d; t0 = Math.max(t0, Math.min(u, v)); t1 = Math.min(t1, Math.max(u, v));
        }
        return t0 < t1;
    };
    // the lines as the eye sees them: a piece behind a body counts as well, that is the safe side
    const LINES = RAIL_KEYS.filter((k) => k !== 'ia').flatMap((k) => RAILS[k].flatMap((ps, n) => ps.slice(1).map((p, i) => ({ k, n: k === 'ta' ? n : 0, a: P(...ps[i]), b: P(...p) }))));
    const topOfPart = (id) => { const s = AT[id]; if (id === 'tablets') return P(TABS[2].x, 113, TABS[2].z + 17); if (id === 'pc') return P(PC.w * 0.5, T, PC.d * 0.5); return s.w ? P(s.x + s.w / 2, s.y + s.h + (s.foot || 0), s.z + s.d / 2) : P(s.x, s.y + s.h, s.z); };
    const TOPS = Object.fromEntries(ids.map((id) => [id, topOfPart(id)]));
    // the sign of a fault: a plate of 40 px on a pole of 16 px. It may step a little to the side on the lid of its part
    const onTop = (cam, id) => { const p = TOPS[id], d = cam.sign && cam.sign.id === id ? cam.sign.d : 0; return { x: p[0] * cam.k + cam.x + d, y: p[1] * cam.k + cam.y + d * VX[1] / VX[0] }; };
    const signBox = (cam, id) => { const p = onTop(cam, id); return { l: p.x - 20, t: p.y - 56, r: p.x + 20, b: p.y }; };
    const grown = (r, x, y = x) => ({ l: r.l - x, t: r.t - y, r: r.r + x, b: r.b + y });
    const list = (k) => (!k ? [] : Array.isArray(k) ? k : [k]);
    const goneWith = (out) => [...out, ...RAIL_KEYS.filter((e) => out.includes(USER[e]) || out.includes(FROM[e]))];

    // all places of the names for one set of parts and one size, in px, as if the camera stood at 0, 0
    function lay(k, set, sizes, area) {
        const cam = { k, x: 0, y: 0 }, bad = area.focus, cuts = CUTS[bad] || [], solid = set.filter((id) => id !== 'pc'), hs = {}, bx = {}, known = Math.max(1, area.known === undefined ? 3 : area.known);
        for (const id of set) { hs[id] = seen(id === 'tablets' ? STANDS.filter((_, i) => TABS[i].n <= known).flat() : HULLS[id], cam); bx[id] = boxOf(hs[id]); }
        const lines = LINES.filter((l) => set.includes(USER[l.k]) && set.includes(FROM[l.k]) && l.n <= known).map((l) => ({ a: l.a.map((v) => v * k), b: l.b.map((v) => v * k), m: cuts.includes(l.k) ? 6 : 1.8 * k + 3.5, cut: cuts.includes(l.k) }));
        const all = boxOf(Object.values(hs).flat()), signs = [];
        if (area.sign) for (const d of [0, 10, -10, 20, -20, 30, -30]) {
            const half = (AT[bad] && AT[bad].w ? AT[bad].w / 2 : bad === 'tablets' ? 30 : 38) * k - 6; if (d && Math.abs(d) > half) continue;
            const s = signBox({ ...cam, sign: { id: bad, d } }, bad), plate = { ...s, b: s.b - 16 };
            if (lines.some((l) => l.cut && cross(plate, l.a, l.b, l.m - 2))) continue;
            // the plate may stand before a quiet part when there is no other place, but not before one that the fault concerns
            let c = Math.abs(d) * 0.4; for (const o of solid) if (o !== bad && hs[o].some((q) => touch(plate, q))) c += (area.must || []).includes(o) ? 60 : 24;
            signs.push({ d, c, ...s });
        }
        const names = [];
        for (const id of set) {
            const s = sizes && sizes[id]; if (!s) continue;
            const b = bx[id], own = id === 'tree' ? [hs[id][0]] : hs[id], [home, best] = HOME[id], out = [], loud = id === bad && !!area.sign, near = loud ? 4 : 6;
            const add = (x, y, c) => {
                const r = { l: x, t: y, r: x + s.w, b: y + s.h }, g = grown(r, 4);
                for (const l of lines) if (cross(r, l.a, l.b, l.m)) return;
                for (const o of solid) if (o === id ? hs[o].some((q) => touch(r, q)) : meet(g, bx[o]) && hs[o].some((q) => touch(g, q))) return;
                if (id !== 'pc' && hs.pc) {
                    // a name lies on the plate of the PC or beside it, not over its edge
                    const on = hs.pc[0], hit = touch(r, on);
                    if (hit && !STAGED.has(id)) return;
                    if (hit && ![[r.l, r.t], [r.r, r.t], [r.l, r.b], [r.r, r.b]].every(([px, py]) => touch({ l: px, t: py, r: px + 0.01, b: py + 0.01 }, on))) c += 34;
                }
                const mine = Math.min(...own.map((q) => gap(r, q)));
                if (!loud) for (const o of solid) if (o !== id && away(r, bx[o]) < mine + 3 && hs[o].some((q) => gap(r, q) < mine + 3)) return;
                out.push({ ...r, c: c + mine * 0.5 });
            };
            if (loud) signs.forEach((g, n) => [0, 1].forEach((left) => [0, 4, 8, 13, 18].forEach((down) => { const m = out.length; add(left ? g.l - 6 - s.w : g.r + 6, g.t + 20 - s.h / 2 + down, g.c + left * 6 + down * 0.8); for (let i = m; i < out.length; i++) out[i].sign = n; })));
            for (const way of [home, ...'balr'.replace(home, '')]) {
                const base = (way === home ? 0 : id === 'tree' || id === 'pledge' ? 14 : 20) + (loud ? 40 : 0), flat = way === 'a' || way === 'b';
                for (const far of flat ? [0, 5, 11, 18, 26] : [2, 10, 22]) {
                    const span = flat ? [b.l - s.w * 0.62, b.r - s.w * 0.38] : [b.t - s.h * 0.3, b.b - s.h * 0.7], want = flat ? b.l + (b.r - b.l - s.w) * best : way === home ? b.t + (b.b - b.t - s.h) * best + 4 : (b.t + b.b - s.h) / 2;
                    const n = Math.max(1, Math.ceil((span[1] - span[0]) / (flat ? 12 : 9)));
                    for (const v of [want, ...Array.from({ length: n + 1 }, (_, i) => span[0] + (span[1] - span[0]) * i / n)]) {
                        const c = base + far * 0.7 + Math.abs(v - want) * (flat ? 0.12 : 0.16);
                        if (!flat) { add(way === 'r' ? b.r + near + far : b.l - near - far - s.w, v, c); continue; }
                        const e = reach(own, Math.max(v, b.l), Math.min(v + s.w, b.r), way === 'b'); if (e !== null) add(v, way === 'b' ? e + near + far : e - near - far - s.h, c);
                    }
                }
            }
            if (!out.length) return null;
            names.push({ id, loud, w: s.w, h: s.h, at: out.sort((p, q) => p.c - q.c) });
        }
        if (area.sign && !signs.length) return null;
        return { k, set, hs, lines, all, signs, names, pc: hs.pc };
    }
    const edgeOf = (area) => (area.small || area.w < 600 ? { x: 10, t: 8, b: 8 } : { x: 24, t: 12, b: 12 });
    // may this picture stand at x, y? Then the best places of its names there, else null
    function pose(p, x, y, area) {
        const { w, h } = area, E = edgeOf(area), keep = area.keep.map((r) => ({ l: r.l - x, t: r.t - y, r: r.r - x, b: r.b - y })), wide = keep.map((r) => grown(r, 16, 6)), body = keep.map((r) => grown(r, 12, 8)), b = p.all;
        if (b.l + x < E.x - 0.5 || b.r + x > w - E.x + 0.5 || b.t + y < E.t - 0.5 || b.b + y > h - E.b + 0.5) return null;
        for (const id of p.set) if (p.hs[id].some((q) => body.some((r) => touch(r, q)))) return null;
        if (p.lines.some((l) => body.some((r) => cross(r, l.a, l.b, l.m)))) return null;
        const fits = (r, m) => r.l + x >= m && r.r + x <= w - m && r.t + y >= Math.min(m, 10) && r.b + y <= h - Math.min(m, 10) && !wide.some((q) => meet(r, q));
        const signs = p.signs.map((s) => fits(s, 8)); if (p.signs.length && !signs.some(Boolean)) return null;
        const m = Math.min(E.x, 16), order = [];
        for (const n of p.names) {
            const ok = []; for (const r of n.at) { if (fits(r, m) && (r.sign === undefined || signs[r.sign])) { ok.push(r); if (ok.length === 46) break; } }
            if (!ok.length) return null;
            order.push({ ...n, ok });
        }
        order.sort((a, c) => (c.loud - a.loud) || a.ok.length - c.ok.length);
        let best = null, steps = 0; const pick = [], rest = order.map((n) => n.ok[0].c); for (let i = rest.length - 2; i >= 0; i--) rest[i] += rest[i + 1]; rest.push(0);
        const walk = (i, cost, sign) => {
            if ((best && cost + rest[i] >= best.cost - 0.5) || steps++ > 500) return;
            if (i === order.length) { best = { cost, sign, pick: pick.slice() }; return; }
            for (const r of order[i].ok) {
                if (best && cost + r.c + rest[i + 1] >= best.cost - 0.5) return;
                if (!order[i].loud && ((sign >= 0 && meet(r, p.signs[sign], 9)) || pick.some((q, j) => meet(r, q, order[j].loud ? 9 : 6)))) continue;
                if (order[i].loud && r.sign === undefined) { for (let n = 0; n < signs.length; n++) if (signs[n] && !meet(r, p.signs[n], 6)) { pick.push(r); walk(i + 1, cost + r.c + p.signs[n].c, n); pick.pop(); break; } continue; }
                pick.push(r); walk(i + 1, cost + r.c, order[i].loud ? r.sign : sign); pick.pop();
            }
        };
        const first = !p.signs.length ? -1 : order.length && order[0].loud ? -1 : signs.indexOf(true);
        walk(0, 0, first);
        if (!best) return null;
        const names = Object.fromEntries(order.map((n, i) => [n.id, { x: best.pick[i].l + x, y: best.pick[i].t + y }]));
        return { cost: best.cost, names, sign: best.sign >= 0 ? p.signs[best.sign].d : 0 };
    }
    // the best place for the camera with this set and size
    function shot(k, set, sizes, area) {
        const p = lay(k, set, sizes, area); if (!p) return null;
        const { w, h } = area, E = edgeOf(area), x0 = E.x - p.all.l, x1 = w - E.x - p.all.r, y0 = E.t - p.all.t, y1 = h - E.b - p.all.b; if (x1 < x0 - 0.5 || y1 < y0 - 0.5) return null;
        const nx = Math.min(14, Math.ceil((x1 - x0) / 9)), ny = Math.min(12, Math.ceil((y1 - y0) / 8)), top = Math.max(0, ...area.keep.filter((r) => r.l < w * 0.5 && r.b < h * 0.7).map((r) => r.b)); let best = null;
        for (let i = 0; i <= nx; i++) for (let j = 0; j <= ny; j++) {
            const x = nx ? x0 + (x1 - x0) * i / nx : (x0 + x1) / 2, y = ny ? y0 + (y1 - y0) * j / ny : (y0 + y1) / 2, got = pose(p, x, y, area);
            if (!got) continue;
            // the same air at the left and at the right, a little more above than below
            const c = got.cost + Math.abs((p.all.l + p.all.r) / 2 + x - w / 2) * 0.12 + Math.abs((p.all.t + p.all.b) / 2 + y - (top + (h - top) * 0.52)) * 0.1;
            if (!best || c < best.c) best = { c, cam: { k, x, y, set, at: got.names, sign: area.sign ? { id: area.focus, d: got.sign } : null } };
        }
        return best;
    }
    // how large may a set of parts be at most, from the room alone
    const limit = (set, area) => { const b = boxOf(set.flatMap((id) => shown(id, area.known))), E = edgeOf(area); return Math.min(area.small ? 1.2 : 1.9, (area.w - 2 * E.x) / (b.r - b.l), (area.h - E.t - E.b) / (b.b - b.t)); };
    function largest(set, sizes, area, least = 0.2) {
        const step = (from, f, to) => { for (let k = from; k >= to; k *= f) { const s = shot(k, set, sizes, area); if (s) return s; } return null; };
        const a = step(limit(set, area), 0.93, least); if (!a) return null;
        for (const f of [1.05, 1.025]) { const s = shot(a.cam.k * f, set, sizes, area); if (s && f > 1) return s; }
        return a;
    }
    // the sets of parts, the richest first. With a fault the part itself and what gets nothing because of it always stay
    const sets = (area) => {
        const must = new Set([area.focus, ...list(area.must)].filter(Boolean)), out = [], have = PARTS.concat(area.ai ? ['ai'] : []);
        let set = have.slice(); out.push(set);
        for (const id of ['ai', 'email', 'archive', 'tablets', 'database', 'admin', 'pc', 'kiosk', 'pledge']) if (set.includes(id) && !must.has(id) && set.length > 2) { set = set.filter((o) => o !== id); out.push(set); }
        return out;
    };
    // from here on a picture is large enough to be read; a smaller one leaves a part out
    const READ = 0.6;
    let last = null; const memo = new Map();
    function fit({ w, h, focus = null, keepOut = null, small = false, sizes = null, must = null, sign, known = 3 }) {
        const area = { w, h, focus: sign || focus, keep: list(keepOut), small, must, sign: sign || null, known, ai: !!(sizes && sizes.ai) }, key = JSON.stringify([area, sizes]);
        if (memo.has(key)) return (last = memo.get(key));
        const given = sizes && Object.keys(sizes).length ? sizes : null; let best = null;
        for (const set of given || area.sign ? sets(area) : [PARTS]) {
            const s = largest(set, given, area, best ? Math.max(0.2, best.cam.k * 1.08) : 0.2); if (!s) continue;
            if (!best || s.cam.k > best.cam.k * (best.cam.k > READ * 0.8 ? 1.15 : 1.08)) best = s;
            if (best.cam.k >= READ || !given) break;
        }
        let cam = best && best.cam;
        if (!cam) { const k = limit(PARTS, area), b = at({ k, x: 0, y: 0 }, full); cam = { k, x: (w - b.l - b.r) / 2, y: h - 8 - b.b, set: PARTS, at: {}, sign: null, short: true }; }
        // a small change of the words does not move the room
        if (last && last.w === w && Math.floor(last.h) === Math.floor(h) && last.set.join() === cam.set.join() && last.k <= cam.k * 1.001 && last.k > cam.k * 0.94 && !cam.short) { const p = lay(last.k, cam.set, given, area), got = p && pose(p, last.x, last.y, area); if (got) cam = { ...last, at: got.names, sign: area.sign ? { id: area.focus, d: got.sign } : null }; }
        Object.assign(cam, { w, h, out: goneWith(ids.filter((id) => id !== 'ai' && !cam.set.includes(id)).concat(area.ai && !cam.set.includes('ai') ? ['ai'] : [])) });
        if (memo.size > 60) memo.clear(); memo.set(key, cam);
        return (last = cam);
    }
    // the places of the names were found together with the camera
    function place(cam, sizes) { const out = {}; for (const id of Object.keys(sizes || {})) if (cam.at && cam.at[id]) out[id] = cam.at[id]; return out; }
    const full = boxOf(Object.values(HULLS).flat());

    const far = 3000, BACK = W.z + 26;
    // the hall: the floor, the wall behind it and a skirting between them
    // At the left, under the words, floor and wall are one tone; towards the wall screen they part in one line along its foot
    const room = () => {
        const id = `rs${uid}floor`, a = P(60, 0, BACK), b = P(470, 0, BACK);
        defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n1(a[0])}" y1="0" x2="${n1(b[0])}" y2="0"><stop offset="0" stop-color="#174538" stop-opacity="0"/><stop offset="1" stop-color="#174538"/></linearGradient>`);
        return path(poly([P(-far, 0, BACK), P(far, 0, BACK), P(far, 0, -far), P(-far, 0, -far)]), 'rs-floor', ` fill="url(#${id})"`) + spill();
    };
    const part = (id) => `<g class="rs-part" data-part="${id}"${id === 'tablets' ? ' data-known="3" data-online="0"' : ''}>${draw[id]()}</g>`;
    const inside = () => { uid += 1; defs = []; const drawn = room() + part('pc') + RAIL_KEYS.map(rail).join('') + ORDER.map(part).join(''); return `<defs>${defs.join('')}</defs>${drawn}`; };
    const move = (cam) => `translate(${n1(cam.x)} ${n1(cam.y)}) scale(${n4(cam.k)})`;

    return {
        svg: () => `<svg class="rs" aria-hidden="true"><g class="rs-cam">${inside()}</g></svg>`,
        fit, place, move,
        box: (cam, id) => { const b = at(cam, BOX[id]); return { x: b.l, y: b.t, w: b.r - b.l, h: b.b - b.t }; },
        // the point on top of a part where the pole of a fault sign stands, and the box { l, t, r, b } that sign needs
        sign: onTop, signBox,
        // only for the test page
        test: { HULLS, STANDS, TABS, LINES, USER, FROM, CUTS, shown, seen, touch, cross, ids, gap, lay, pose }
    };
})();
// <Jun Kai end>
