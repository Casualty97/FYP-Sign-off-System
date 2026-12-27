// Owner: Role 3, Jun Kai.
// The look "room" in three parts: the drawing of the centre, the Maintenance page, every other page.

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
    const PC = { x: 0, y: 0, z: 0, w: 606, h: 16, d: 384 }, T = PC.h;
    const AT = {
        admin: { x: 48, y: T, z: 72, w: 80, h: 92, d: 52 },
        kiosk: { x: 328, y: T, z: 102, w: 92, h: 82, d: 52 },
        ai: { x: 164, y: T, z: 72, w: 54, h: 8, d: 54 },
        database: { x: 234, y: T, z: 282, r: 45, h: 80 },
        archive: { x: 54, y: T, z: 286, w: 88, h: 38, d: 52 },
        email: { x: -150, y: 0, z: 446, w: 60, h: 58, d: 34 },
        tree: { x: 348, y: 0, z: 560, w: 482, h: 184, d: 15, foot: 12 },
        pledge: { x: 708, y: 0, z: 88, w: 180, h: 106, d: 9, foot: 36 }
    };
    // the third stand is the last to come: the page says how many tablets it knows
    const TABS = [{ n: 3, x: -104, z: 190 }, { n: 2, x: -156, z: 86 }, { n: 1, x: -208, z: -26 }];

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

    const TREE = 'data:image/webp;base64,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', CANOPY = 'M533 43Q533 43 540 43 547 43 551 48 555 53 562 53 569 53 574 50 579 48 585 48 591 48 597 52 603 55 602 60 602 64 604 68 607 71 612 69 617 67 622 70 626 74 627 73 628 72 632 73 636 74 637 76 638 78 637 80 636 83 643 88 650 93 660 92 671 90 677 98 683 105 686 106 690 107 690 112 691 117 694 120 697 122 700 122 702 122 706 125 709 128 709 130 709 131 706 132 702 134 700 137 698 140 700 142 703 145 705 145 707 145 713 152 719 159 718 162 717 164 719 166 721 167 725 166 729 166 731 164 733 162 736 163 738 164 736 170 734 176 736 178 738 181 742 182 747 184 746 187 745 190 746 194 747 197 742 198 738 200 740 208 741 216 738 222 734 228 729 228 724 228 720 232 716 236 692 235 667 234 666 236 664 238 660 238 655 238 652 240 648 241 640 236 633 231 626 232 619 233 618 228 616 224 613 222 610 219 604 220 598 222 596 216 593 210 582 204 572 197 572 194 572 191 575 188 578 186 577 184 576 181 574 181 571 181 563 187 555 193 558 196 560 198 560 200 559 203 554 203 548 203 544 202 541 200 537 204 533 207 528 204 524 200 525 196 526 193 524 190 522 188 520 188 519 188 516 192 514 197 510 195 505 193 502 198 500 203 492 208 483 214 478 213 474 212 464 213 455 214 452 212 450 210 446 210 441 210 436 206 431 202 430 204 428 205 424 205 419 205 413 200 407 195 404 198 402 200 400 205 398 210 394 210 390 209 386 214 381 219 376 220 372 221 370 224 367 226 367 230 367 233 364 234 362 236 361 232 360 228 355 225 350 222 339 222 328 222 318 228 307 233 304 231 300 229 295 229 290 229 281 224 272 219 269 214 266 210 258 206 250 202 250 200 250 197 254 190 259 184 257 179 255 174 260 169 266 164 272 163 279 162 278 158 276 153 276 146 276 138 284 134 293 129 292 126 291 122 292 120 293 119 304 108 314 98 320 98 326 97 328 98 329 100 334 101 338 102 342 100 347 98 354 92 360 86 367 85 374 84 376 84 378 84 381 88 384 91 387 90 390 90 396 86 402 81 400 76 398 71 404 60 410 50 416 50 421 50 424 54 426 59 433 60 440 60 445 60 450 59 458 53 466 47 482 47 498 47 499 48 500 48 507 48 514 47 518 48 521 50 527 46 533 43 533 43Z', TRUNK = 'M386 217C431 214 472 221 478 248C481 276 459 290 425 293C455 296 459 310 438 321C466 314 483 307 486 301C488 314 491 321 494 328C497 321 501 310 503 301C516 307 534 316 554 321C545 307 528 300 521 292C538 294 548 293 562 292C531 286 517 279 513 255C514 224 552 213 600 218';
    const many = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join('');
    const line = (d, cls = 'rs-line') => path(d, cls);

    const draw = {
        pc: () => shade(plan(PC, 16), 0, PC.h) + block(PC, 16, STAGE, 'rs-stage') + line(poly(plan(PC, 16, -9).map(([x, z]) => P(x, T, z))), 'rs-rim') +
            // the front of a PC: the button, the slot and the grille
            front(0, T, 0, many(26, (i) => rect(424 + i * 5.6, 4.5, 2, 7.5, 1, 'rs-slot')) + rect(372, 7.5, 30, 2, 1, 'rs-slot') + rect(360, 6, 5, 5, 2.5, 'rs-slot')),
        admin: () => { const b = AT.admin; return shade(plan(b, 5), T, b.h) + seat(b, 5, T) + block(b, 5) + front(b.x, b.y + b.h, b.z, many(4, (i) => rect(8, 8 + i * 20, b.w - 16, 16, 2, 'rs-in') + rect(13, 15 + i * 20, 18, 2, 1, 'rs-soft') + rect(b.w - 27, 14 + i * 20, 14, 4, 1.5, 'rs-mark'))); },
        kiosk: () => { const b = AT.kiosk; return shade(plan(b, 5), T, b.h) + seat(b, 5, T) + block(b, 5) + front(b.x, b.y + b.h, b.z, rect(8, 9, b.w - 16, 39, 2, 'rs-in') + many(13, (i) => rect(14 + i * 5.2, 14, 2, 29, 1, 'rs-fin')) + rect(8, 53, b.w - 16, 17, 2, 'rs-in') + rect(13, 60.5, 18, 2, 1, 'rs-soft') + rect(b.w - 27, 59.5, 14, 4, 1.5, 'rs-mark')); },
        ai: () => { const b = AT.ai, pins = many(5, (i) => rect(14 + i * 7, 5, 3, 5, 1, 'rs-mark') + rect(14 + i * 7, b.d - 10, 3, 5, 1, 'rs-mark') + rect(5, 14 + i * 7, 5, 3, 1, 'rs-mark') + rect(b.w - 10, 14 + i * 7, 5, 3, 1, 'rs-mark')); return shade(plan(b, 5), T, b.h) + seat(b, 5, T) + block(b, 5) + topOf(b.x, b.y + b.h, b.z + b.d, pins) + block({ x: b.x + 11, y: b.y + b.h, z: b.z + 11, w: b.w - 22, h: 6, d: b.d - 22 }, 3, CASE) + topOf(b.x + 11, b.y + b.h + 6, b.z + b.d - 11, rect(11, 11, b.w - 44, b.d - 44, 2, 'rs-die')); },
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
    const A = AT.admin, K = AT.kiosk, D = AT.database;
    const RAILS = {
        ta: [[[-52, 0, 86], [-6, 0, 86]], [[0, T, 86], [A.x, T, 86]],
            [[TABS[2].x + 21, 0, TABS[2].z], [-52, 0, TABS[2].z], [-52, 0, 86], [-30, 0, 86]],
            [[TABS[0].x + 21, 0, TABS[0].z], [-52, 0, TABS[0].z], [-52, 0, 86], [-30, 0, 86]],
            [[TABS[1].x + 21, 0, 86], [-50, 0, 86]]],
        ia: [[[A.x + A.w, T, 98], [AT.ai.x, T, 98]]],
        ae: [[[A.x, T, 112], [18, T, 112], [18, T, 336], [0, T, 336]], [[-6, 0, 336], [-120, 0, 336], [-120, 0, 446]]],
        ad: [[[100, T, A.z + A.d], [100, T, 186], [216, T, 186], [216, T, 250]]],
        da: [[[D.x - 30, T, 310], [AT.archive.x + AT.archive.w, T, 310]]],
        dt: [[[D.x + 30, T, 262], [482, T, 262], [482, T, PC.d]], [[485, 0, 414], [485, 0, 560]]],
        kt: [[[390, T, K.z + K.d], [390, T, 212], [550, T, 212], [550, T, PC.d]], [[553, 0, 414], [553, 0, 560]]],
        kp: [[[K.x + K.w, T, 110], [PC.w, T, 110], [PC.w, 0, 110], [764, 0, 110]]],
        dp: [[[246, T, 244], [246, T, 34], [PC.w, T, 34], [PC.w, 0, 34], [800, 0, 34], [800, 0, 72]]]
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
    const rail = (k) => `<g class="rs-rail" data-e="${k}">${['rs-bed', 'rs-band'].map((c) => RAILS[k].map((ps, i) => path(bend(ps), c, k === 'ta' && i > 1 ? ` data-n="${[1, 3, 2][i - 2]}"` : '')).join('')).join('')}</g>`;

    // ---- measuring ----
    const ids = ['tablets', 'admin', 'ai', 'kiosk', 'database', 'pc', 'archive', 'email', 'tree', 'pledge'];
    const ORDER = ['tree', 'email', 'ai', 'database', 'archive', 'tablets', 'admin', 'kiosk', 'pledge'];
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
    const boxes = (k) => (!k ? [] : Array.isArray(k) ? k : [k]);
    // a box around several lines of text reaches only as far as its longest line
    const trim = (ks) => ks.map((k) => { const lines = ks.filter((o) => o !== k && o.r - o.l < k.r - k.l && (o.l + o.r) / 2 > k.l && (o.l + o.r) / 2 < k.r && o.b > k.t + 4 && o.t < k.b - 4); return lines.length ? { ...k, r: Math.min(k.r, Math.max(...lines.map((o) => o.r))) } : k; });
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

    // ---- the names ----
    // every name has one home at its part: the side, and where along that side (0 = left or top, 1 = right or bottom).
    // It slides along this side when it must, and takes another side only when nothing else is left
    const HOME = { tablets: ['b', 0], admin: ['b', 0], kiosk: ['a', 0.05], ai: ['b', 0], database: ['a', 0], pc: ['b', 0.62], archive: ['a', 1], email: ['a', 1], tree: ['l', 0.14], pledge: ['a', 1] };
    // what it costs to leave a name out. When there is no room, the archive goes first, then the email and the PC
    // a very low room has only place for the broken part and what suffers from it
    const tiny = (area) => !!area.focus && area.h < 280, NONE = { archive: 90, email: 195, pc: 120, ai: 120 }, AIR = 12, GAP = 8;
    // parts keep 24 px from the left and right edge of the picture, a phone has no room for that. Names keep 24 px from the buttons at the right
    const edge = (area) => (area.w < 600 || area.small ? 8 : 24), TOP = 12, off = (r, k, area) => (k.l > area.w * 0.55 ? meet(r, k, 24) : meet(r, { ...k, r: k.r + 30 }, 10));
    // close to a fault only this counts: the part itself, what gets nothing because of it, and another part with a loud name
    const counts = (id, area, sizes) => id === area.focus || needed(area.focus, area.must).includes(id) || !!(sizes && sizes[id] && sizes[id].h > 34);
    const none = (id, area, sizes) => (id === (area.sign || area.focus) ? 5000 : area.focus ? (counts(id, area, sizes) ? 2000 : 60) : (area.must || []).includes(id) ? 2000 : NONE[id] || 600);
    // what gets nothing when a part is down, or what it lives from: the camera keeps it in the picture
    const NEEDS = { kiosk: ['tree', 'pledge'], database: ['admin', 'tree', 'pledge', 'archive'], admin: ['tablets', 'database'], tablets: ['admin'], email: ['admin'], archive: ['database'], ai: ['admin'], tree: ['kiosk', 'database'], pledge: ['kiosk', 'database'], pc: ['admin', 'kiosk', 'database'] };
    // how far down (or up) the parts reach between two upright lines
    const reach = (hs, l, r, down) => {
        let y = null;
        for (const h of hs) for (let i = 0; i < h.length; i++) {
            const a = h[i], b = h[(i + 1) % h.length], lo = Math.max(l, Math.min(a[0], b[0])), hi = Math.min(r, Math.max(a[0], b[0]));
            if (lo > hi) continue;
            for (const x of [lo, hi]) { const v = a[0] === b[0] ? (down ? Math.max(a[1], b[1]) : Math.min(a[1], b[1])) : a[1] + (b[1] - a[1]) * (x - a[0]) / (b[0] - a[0]); if (y === null || (down ? v > y : v < y)) y = v; }
        }
        return y;
    };
    const SLIDE = [0, 0.06, -0.06, 0.13, -0.13, 0.21, -0.21, 0.3, -0.3, 0.42, -0.42, 0.56, -0.56, 0.72, -0.72, 0.95, -0.95, 1.2];
    // the camera looks only at the home side (one), so that the homes decide where it stands.
    // Close to a fault the two screens may also have their name at the right, where the drawing ends
    function spots(id, hs, b, s, W, H, one) {
        const out = [], w = s.w, h = s.h, wall = id === 'tree', own = wall ? [hs[0]] : hs, air = wall ? 6 : id === 'pc' ? 4 : id === 'pledge' ? 5 : GAP, [home, best] = HOME[id];
        for (const way of one ? (one === 'near' && (wall || id === 'pledge') ? [home, 'r'] : [home]) : [home, ...'arbl'.replace(home, '')]) for (const far of one ? [0, 8] : [0, 6, 14, 26]) for (const d of SLIDE) {
            const flat = way === 'a' || way === 'b', f = (way === home ? best : 0.5) + d, c = (way === home ? 0 : wall && way === 'r' ? 40 : 110) + far * 1.2 + Math.abs(d) * 26;
            let x, y;
            if (flat) { x = Math.max(AIR, Math.min(W - AIR - w, b.l + (b.r - b.l - w) * f)); const e = reach(own, x, x + w, way === 'b'); if (e === null) continue; y = way === 'b' ? e + air + far : e - air - h - far; } else { x = way === 'r' ? b.r + air + far : b.l - air - far - w; y = Math.max(AIR, Math.min(H - AIR - h, b.t + (b.b - b.t - h) * f)); }
            out.push({ l: x, t: y, r: x + w, b: y + h, c });
        }
        return out.sort((p, q) => p.c - q.c);
    }
    const railPts = RAIL_KEYS.flatMap((k) => RAILS[k].flatMap((ps) => ps.slice(1).flatMap((b, i) => { const a = ps[i], n = Math.max(1, Math.ceil(Math.hypot(...a.map((v, j) => b[j] - v)) / 16)); return Array.from({ length: n }, (_, j) => Object.assign(P(...a.map((v, q) => v + (b[q] - v) * j / n)), { k })); })));
    // the rails that a fault of a part cuts: no name covers them
    const CUTS = { kiosk: ['kt', 'kp'], database: ['dt', 'dp', 'da', 'ad'], admin: ['ta', 'ae', 'ad'], tablets: ['ta'], email: ['ae'] };
    const USER = { kt: 'tree', kp: 'pledge', dt: 'tree', dp: 'pledge', da: 'archive', ad: 'admin', ta: 'tablets', ae: 'admin' }, FROM = { kt: 'kiosk', kp: 'kiosk', dt: 'database', dp: 'database', da: 'database', ad: 'database', ta: 'admin', ae: 'email' };
    const STAGED = new Set(['admin', 'kiosk', 'ai', 'database', 'archive', 'pc']);
    // on the tablets the pole stands on the stand in front, which is always drawn
    const onTop = (cam, id) => { const s = AT[id], b = at(cam, BOX[id]); if (id === 'tablets') { const p = P(TABS[2].x, 113, TABS[2].z + 17); return { x: p[0] * cam.k + cam.x, y: p[1] * cam.k + cam.y }; } if (!s) return { x: (b.l + b.r) / 2, y: b.t + 4 * cam.k }; const p = s.w ? P(s.x + s.w / 2, s.y + s.h + (s.foot || 0), s.z + s.d / 2) : P(s.x, s.y + s.h, s.z); return { x: p[0] * cam.k + cam.x, y: p[1] * cam.k + cam.y }; };
    // the sign of a fault: a plate of 40 px on a pole of 16 px. The name of the part stands beside the plate, at the same height
    const signBox = (cam, id) => { const p = onTop(cam, id); return { l: p.x - 20, t: p.y - 56, r: p.x + 20, b: p.y }; };
    // Without a plate the name itself is the sign: it stands on the part, its own mark above the middle of the part
    const LOWER = [...Array.from({ length: 16 }, (_, i) => i * 2), 36, 41, 46];
    const beside = (sign, s, plate, b) => (plate ? [0, 1].flatMap((left) => LOWER.flatMap((down) => (down > 30 ? [0, 1] : [0]).map((out) => { const x = left ? (out ? Math.min(sign.l, b.l) : sign.l) - 6 - s.w : (out ? Math.max(sign.r, b.r) : sign.r) + 6, y = sign.t + 20 - s.h / 2 + down; return { l: x, t: y, r: x + s.w, b: y + s.h, c: left * 30 + down + (down > 30 ? 40 : 0) + out * 20 }; })))
        : [0, 1, 2].flatMap((way) => [0, 8, 16].map((up) => { const x = [sign.l, sign.r - s.w, (sign.l + sign.r - s.w) / 2][way], y = sign.b - 12 - s.h - up; return { l: x, t: y, r: x + s.w, b: y + s.h, c: way * 12 + up }; })));
    const seenPart = (b, w, h) => Math.max(0, Math.min(b.r, w) - Math.max(b.l, 0)) * Math.max(0, Math.min(b.b, h) - Math.max(b.t, 0)) / ((b.r - b.l) * (b.b - b.t));

    function solve(cam, sizes, area, deep = 260, one = true) {
        const { w, h } = area, keep = trim([...boxes(area.keepOut), ...boxes(area.names)]), plate = !!area.sign, live = ids.filter((id) => (id !== 'ai' || sizes.ai) && !(cam.out && cam.out.includes(id))), hs = {}, bx = {}, marked = area.sign || area.focus, sign = marked ? signBox(cam, marked) : null, post = plate ? sign : null;
        for (const id of live) { hs[id] = seen(id === 'tablets' ? STANDS.filter((_, i) => TABS[i].n <= Math.max(1, area.known === undefined ? 3 : area.known)).flat() : shown(id, area.known), cam); bx[id] = at(cam, BOX[id]); }
        const cuts = (marked && CUTS[marked]) || [], rails = railPts.map((p) => [p[0] * cam.k + cam.x, p[1] * cam.k + cam.y, cuts.includes(p.k) ? 14 : 2.2]), solid = live.filter((id) => id !== 'pc');
        const clear = (r, id, line) => {
            if (r.l < AIR || r.t < AIR || r.r > w - AIR || r.b > h - AIR || keep.some((k) => off(r, k, area)) || (post && id !== marked && meet(r, post, 24))) return false;
            // the loud name may lie 4 px over the foot of the wall, that is a dark bar
            const grow = (e) => ({ l: r.l - e, t: r.t - e, r: r.r + e, b: r.b + e }), wide = grow(id === marked ? 1 : 3), low = id === marked ? grow(-4) : wide;
            for (const o of solid) if (meet(r, bx[o], 3) && (o === id ? (id === marked && plate && r.b <= bx[o].t + (bx[o].b - bx[o].t) * 0.34 ? false : id === 'tree' ? touch(r, hs[o][0]) : hs[o].some((q) => touch(r, q))) : hs[o].some((q) => touch(o === 'tree' ? low : wide, q)))) return false;
            // a name that stands nearer to another part is read as the name of that part
            if (line) return !solid.some((o) => o !== id && meet(r, bx[o], 14) && hs[o].some((q) => gap(r, q) < 14));
            if (id === marked) return true;
            const by = solid.filter((o) => o !== id && away(r, bx[o]) < 60); if (!by.length) return true;
            const own = Math.min(...hs[id].map((q) => gap(r, q)));
            for (const o of by) { const far = id === 'pledge' && o === 'tree' ? own + 24 : own + 3; if (away(r, bx[o]) <= far && hs[o].some((q) => gap(r, q) <= far)) return false; }
            return true;
        };
        const list = [];
        for (const id of live) {
            // a part that the camera has left, or almost left, has no name
            if (!sizes[id] || ((area.few || tiny(area)) && !counts(id, area, sizes)) || seenPart(bx[id], w, h) < 0.6) continue;
            let ok = [];
            for (const r of id === marked ? beside(sign, sizes[id], plate, bx[id]) : spots(id, hs[id], bx[id], sizes[id], w, h, one)) { if (clear(r, id)) ok.push(r); if (ok.length === 40) break; }
            // the name of the broken part is never missing: rather it covers a quiet part
            if (id === marked && !ok.length) for (const all of [false, true]) if (!ok.length) ok = beside(sign, sizes[id], plate, bx[id]).filter((r) => r.l >= AIR && r.r <= w - AIR && !keep.some((k) => off(r, k, area)) && (all || !(NEEDS[id] || []).some((o) => (hs[o] || []).some((q) => touch(r, q))))).map((r) => ({ ...r, c: r.c + (all ? 2600 : 2000) }));
            for (const r of ok) {
                for (const p of rails) if (p[0] > r.l - 2 && p[0] < r.r + 2 && p[1] > r.t - 2 && p[1] < r.b + 2) r.c += p[2];
                if (!STAGED.has(id) && hs.pc.some((q) => touch(r, q))) r.c += 25;
                // the place above a part belongs to the sign of a fault
                for (const o of solid) if (o !== id && o !== 'tree') { const q = bx[o], m = (q.l + q.r) / 2; if (r.l < m + 22 && r.r > m - 22 && r.t < q.t && r.b > q.t - 44) r.c += 9; }
                
            }
            list.push({ id, no: none(id, area, sizes), ok: ok.sort((p, q) => p.c - q.c) });
        }
        list.sort((p, q) => (q.id === marked) - (p.id === marked) || p.ok.length - q.ok.length);
        // what the names that are still to come cost at least: a branch that cannot win is left at once
        const rest = list.map((l) => (l.ok.length ? Math.min(l.no, l.ok[0].c) : l.no)); for (let i = rest.length - 2; i >= 0; i--) rest[i] += rest[i + 1];
        rest.push(0);
        // depth first, the best places first; the quick look of the camera stops earlier than the real placing
        const taken = [], pick = []; let best = null, steps = 0;
        const walk = (i, cost) => {
            if ((best && cost + rest[i] >= best.cost - 0.5) || steps++ > deep) return;
            if (i === list.length) { best = { cost, pick: pick.slice() }; return; }
            for (const r of list[i].ok) {
                let hit = r.c >= list[i].no; for (let j = 0; j < taken.length && !hit; j++) hit = meet(r, taken[j], j === 0 && marked && list[0].id === marked ? 24 : 6);
                if (hit) continue;
                taken.push(r); pick[i] = r; walk(i + 1, cost + r.c); taken.pop();
            }
            pick[i] = null; walk(i + 1, cost + list[i].no);
        };
        walk(0, 0);
        const got = {}; if (best) best.pick.forEach((r, i) => { if (r) got[list[i].id] = r; });
        return { cost: best ? best.cost : 1e6, got, list, clear, bx, marked };
    }
    const kept = new Map();
    // the top left corner of each name, null for a name that has no place: its part is outside of the picture, or all is full
    function place(cam, sizes, area) {
        const key = JSON.stringify([cam.k, cam.x, cam.y, cam.out, sizes, area]);
        if (kept.has(key)) return kept.get(key);
        const s = solve(cam, sizes, area, 6000, false), got = { ...s.got };
        // nothing is free right beside a part that matters: the nearest free place that is still nearer to it than to any other.
        // Last of all a place that stands apart from every part, with line: true, because the page has to draw a line to the part
        for (const { id, no } of s.list.slice().sort((p, q) => q.no - p.no)) for (const line of area.focus ? [false] : [false, true]) if (!got[id] && no > 200) {
            const b = s.bx[id], z = sizes[id]; let best = null;
            for (let y = AIR; y <= area.h - AIR - z.h; y += 5) for (let x = AIR; x <= area.w - AIR - z.w; x += 6) { const r = { l: x, t: y, r: x + z.w, b: y + z.h }, far = Math.hypot(Math.max(0, b.l - r.r, r.l - b.r), Math.max(0, b.t - r.b, r.t - b.b)); if (id === s.marked || far > (line ? 240 : area.focus ? 40 : 90) || (best && far >= best.far) || Object.entries(got).some(([o, q]) => meet(r, q, o === s.marked ? 24 : 6)) || !s.clear(r, id, line)) continue; best = { ...r, far, line }; }
            if (best) got[id] = best;
        }
        const out = Object.fromEntries(Object.keys(sizes).map((id) => [id, got[id] ? { x: Math.round(got[id].l), y: Math.round(got[id].t), ...(got[id].line ? { line: true } : {}) } : null]));
        if (kept.size > 60) kept.clear();
        kept.set(key, out);
        return out;
    }

    // ---- the camera ----
// the usual widths of the names, for a call without sizes
    const USUAL = Object.fromEntries(Object.entries({ tablets: 172, admin: 195, kiosk: 190, database: 168, pc: 84, archive: 193, email: 153, tree: 202, pledge: 228 }).map(([id, w]) => [id, { w, h: 28 }])), LOST = { ...USUAL, kiosk: { w: 172, h: 28 }, tree: { w: 233, h: 28 }, pledge: { w: 262, h: 28 } };
    const memo = new Map();
    function fit({ w, h, focus = null, keepOut = null, small = false, sizes = focus ? LOST : USUAL, must = null, sign, names = null, known = 3 }) {
        const key = JSON.stringify([w, h, focus, keepOut, small, sizes, must, sign, names, known]), area = { w, h, focus, must, sign, names, known, keepOut: small ? null : keepOut };
        if (memo.size > 60) memo.clear();
        if (!memo.has(key)) memo.set(key, (!small && focus && near(area, sizes)) || whole(area, small, sizes));
        const cam = memo.get(key), spot = [w, h, focus, small, sign, known].join('|'), was = views.get(spot);
        // other words in the answer are no reason to move the room: the camera stays as long as its view is still good
        if (was && was !== cam && !small && stays(was, cam, area, sizes)) return { ...was };
        if (views.size > 20) views.clear();
        views.set(spot, cam);
        return { ...cam };
    }
    const views = new Map();
    const needed = (id, must) => NEEDS[id].filter((o) => !must || must.includes(o));
    function stays(was, cam, area, sizes) {
        const { focus: id, must } = area, keep = boxes(area.keepOut), free = (id ? [id, ...needed(id, must)] : ids).flatMap((o) => shown(o, area.known));
        return was.k > cam.k * 0.88 && !free.some((q) => under(was, q, keep, 4)) && solve(was, sizes, area, 260, 'near').cost < solve(cam, sizes, area, 260, 'near').cost + 130;
    }
    const full = boxOf(Object.values(HULLS).flat());
    // is a part under one of the text boxes? The text goes into the units of the drawing, that is less work
    const under = (cam, h, keep, air) => keep.some((r) => touch({ l: (r.l - air - cam.x) / cam.k, t: (r.t - air - cam.y) / cam.k, r: (r.r + air - cam.x) / cam.k, b: (r.b + air - cam.y) / cam.k }, h));
    const parts = Object.values(HULLS).flat();
    // all parts in the picture, as large as possible
    function whole(area, small, sizes) {
        const { w, h } = area, keep = boxes(area.keepOut), E = small ? 8 : edge(area); let top = null, best = null;
        for (let k = Math.min((w - 2 * E) / (full.r - full.l), (h - 2 * TOP) / (full.b - full.t), 1.6); k > 0.16; k *= top ? 0.975 : 0.985) {
            const tries = [], x0 = E - full.l * k, x1 = w - E - full.r * k, y0 = TOP - full.t * k, y1 = h - TOP - full.b * k, dx = Math.max(6, (x1 - x0) / 16), dy = Math.max(4, (y1 - y0) / 12);
            for (let x = x0; x <= x1 + 0.01; x += dx) for (let y = y0; y <= y1 + 0.01; y += dy) {
                const cam = { k, x, y };
                if (!parts.some((p) => under(cam, p, keep, 8))) tries.push({ cam, off: Math.abs((x - x0) - (x1 - x)) + Math.abs((y - y0) - (y1 - y)) });
            }
            if (!tries.length) continue;
            tries.sort((a, b) => a.off - b.off);
            top = top || tries[0].cam;
            if (small || !sizes) return top;
            // a little smaller is better when the names then stand at their parts
            for (const t of tries.filter((_, i) => i % Math.ceil(tries.length / 10) === 0)) { const c = solve(t.cam, sizes, area).cost + t.off * 0.1 + (1 - k / top.k) * 320; if (!best || c < best.c) best = { c, cam: { ...t.cam, short: c > 260 } }; }
            if (k < top.k * 0.8) break;
        }
        return best ? best.cam : top || { k: 0.3, x: 0, y: 0 };
    }
    // how much of the free height the broken part takes, at best
    const SHARE = { tree: 0.62, pledge: 0.45, tablets: 0.66 };
    // the camera moves in on one part. The part, its sign and what gets nothing because of it stay in the picture.
    // The rest may leave it: at best it is all in or all out. A quiet part that would lie behind the words is
    // listed in out, with its rails, and the page takes it out of the picture
    function near(area, sizes) {
        const { w, h, focus: id, known } = area, keep = boxes(area.keepOut), me = shown(id, known), b = boxOf(me), k0 = whole({ ...area, focus: null, sign: null }, false, null).k, users = needed(id, area.must);
        const need = users.flatMap((o) => (o === 'tablets' ? SCREENS.filter((_, i) => TABS[i].n <= Math.max(1, known)) : [HULLS[o][0]])), rest = ids.filter((o) => o !== id && o !== 'pc' && !users.includes(o));
        const low = tiny(area), foot = low ? 4 : TOP, E = edge(area), inside = (q) => q.l >= E && q.t >= TOP && q.r <= w - E && q.b <= h - foot, top = low ? TOP : Math.max(0, ...keep.map((r) => r.b)), room = Math.max(60, h - top);
        const ends = (CUTS[id] || []).filter((k) => users.includes(USER[k])).flatMap((k) => RAILS[k].flat().map((p) => P(...p)));
        const gone = (o) => [o, ...RAIL_KEYS.filter((e) => USER[e] === o || FROM[e] === o)], leave = low ? ['tablets', 'email', 'archive'].filter((o) => rest.includes(o) && !counts(o, area, sizes)) : [], stay = rest.filter((o) => !leave.includes(o));
        const best0 = (SHARE[id] || 0.42) * room / (b.b - b.t); let best = null;
        const level = (k) => {
            const x0 = E - b.l * k, x1 = w - E - b.r * k, y0 = TOP - b.t * k, y1 = h - foot - b.b * k, dx = low ? 8 : 10, dy = low ? 3 : 8, found = [];
            for (let x = x0; x <= x1; x += dx) for (let yy = y0; yy < y1 + dy; yy += dy) {
                const y = Math.min(yy, y1), cam = { k, x, y }, m = at(cam, b), sign = signBox(cam, id), out = leave.flatMap(gone);
                if (!inside(sign) || !need.every((n) => inside(at(cam, n.box))) || keep.some((r) => meet(sign, r, 4)) || me.some((q) => under(cam, q, keep, 6)) || need.some((q) => under(cam, q, keep, 6))) continue;
                let c = Math.abs((m.l + m.r) / 2 / w - 0.5) * (users.length ? 260 : 420) + Math.abs(((m.t + m.b) / 2 - top) / room - 0.6) * (users.length ? 40 : 150) + (k > best0 ? (k / best0 - 1) * 240 : (1 - k / best0) * (users.length ? 420 : 520));
                for (const o of stay) {
                    const q = at(cam, BOX[o]), part = seenPart(q, w, h);
                    c += (NEEDS[id].includes(o) ? 50 : 0) * (1 - part) + (part > 0.04 && part < 0.96 ? (o === 'tree' ? 45 : 12) : 0);
                    if (shown(o, known).some((g) => under(cam, g, keep, 4))) { c += counts(o, area, sizes) ? 600 : o === 'tree' ? 300 : 80; out.push(...gone(o)); }
                }
                // the edge of the plate is a quiet line, but behind words it is still one line too many
                if (id !== 'pc' && under(cam, HULLS.pc[0], keep, 2)) c += 60;
                for (const [x2, y2] of ends) if (x2 * k + x < 6 || x2 * k + x > w - 6 || y2 * k + y > h - 9) c += 30;
                if (out.length) cam.out = out;
                found.push({ c, cam });
            }
            // the best view of each lane from left to right, and a few more: the names may stand better there
            found.sort((p, q) => p.c - q.c);
            const lanes = new Map(); for (const v of found) if (!lanes.has(v.cam.x)) lanes.set(v.cam.x, v);
            return found.length < 90 ? found : [...new Set([...[...lanes.values()].slice(0, 14), ...found.filter((_, i) => i % 7 === 3).slice(0, 4)])];
        };
        // best first over all sizes, so a view that cannot win is never looked at in detail
        const few = { ...area, few: true }, light = ['email', 'archive', 'tablets'].filter((o) => rest.includes(o) && !counts(o, area, sizes));
        const search = (sizesOf) => {
            let tried = 0;
            const look = sizesOf.flatMap(level).sort((p, q) => p.c - q.c);
            for (const v of look) {
                if ((best && v.c >= best.c) || tried++ > 260) break;
                // first only the names that matter: when they do not fit well, the quiet ones need no look
                if (best && !low && v.c + solve({ ...v.cam, out: [...(v.cam.out || []), ...light] }, sizes, few, 60, 'near').cost * 0.25 >= best.c) continue;
                let got = solve(v.cam, sizes, area, 260, 'near'), c = v.c + got.cost * 0.25;
                // when only quiet parts are in the way of a name that matters, they step out as well: first the letter box, then the tablets
                const all = v.cam.out || [], name = got.got[id], free = (o) => light.includes(o) && !all.includes(o);
                const block = name && name.c >= 2000 ? [rest.filter((o) => !all.includes(o) && shown(o, known).some((g) => touch(name, seen([g], v.cam)[0])))] : users.some((o) => sizes[o] && !got.got[o]) ? [['email'].filter(free), ['email', 'tablets'].filter(free)] : [];
                const start = v.cam;
                for (const b of block) if (b.length && b.every(free) && got.cost > 1000) {
                    const cam = { ...start, out: [...all, ...b.flatMap(gone)] }, again = solve(cam, sizes, area, 260, 'near'), c2 = v.c + 70 * b.length + again.cost * 0.25;
                    if (c2 < c) { c = c2; got = again; v.cam = cam; }
                }
                const n = got.cost; if (!best || c < best.c) best = { c, cam: { ...v.cam, short: n > 800 } };
            }
        };
        const steps = []; for (let k = Math.min(1.6, best0 * 1.6); k >= k0 * 0.8; k *= low ? 0.975 : 0.95) steps.push(k);
        search(steps);
        if (best) search([1.03, 1.015].map((f) => best.cam.k * f));
        return best && best.cam;
    }

    const far = 3000, BACK = 586;
    // the hall: the floor, the wall behind it and a skirting between them
    // At the left, under the words, floor and wall are one tone; towards the wall screen they part in one line along its foot
    const room = () => {
        const id = `rs${uid}floor`, a = P(60, 0, BACK), b = P(470, 0, BACK);
        defs.push(`<linearGradient id="${id}" gradientUnits="userSpaceOnUse" x1="${n1(a[0])}" y1="0" x2="${n1(b[0])}" y2="0"><stop offset="0" stop-color="#174538" stop-opacity="0"/><stop offset="1" stop-color="#174538"/></linearGradient>`);
        return path(poly([P(-far, 0, BACK), P(far, 0, BACK), P(far, 0, -far), P(-far, 0, -far)]), 'rs-floor', ` fill="url(#${id})"`) + spill();
    };
    const part = (id) => `<g class="rs-part" data-part="${id}"${id === 'tablets' ? ' data-known="3" data-online="0"' : ''}>${draw[id]()}</g>`;
    const inside = () => { uid += 1; defs = []; const drawn = room() + part('pc') + RAIL_KEYS.map(rail).join('') + ORDER.map(part).join(''); return `<defs>${defs.join('')}</defs>${drawn}`; };
    // the low picture of the Dashboard: words at the left, so the room stands at the right. The front edge of the PC may leave it
    const still = (w, h) => { const k = Math.min((h - 6) / 436, (w - 80) / (full.r - full.l)); return { k, x: w - 36 - full.r * k, y: 12 - full.t * k }; };
    const move = (cam) => `translate(${n1(cam.x)} ${n1(cam.y)}) scale(${n4(cam.k)})`;

    return {
        svg: () => `<svg class="rs" aria-hidden="true"><g class="rs-cam">${inside()}</g></svg>`,
        still: (w, h) => `<svg class="rs" aria-hidden="true"><g class="rs-cam" transform="${move(still(w, h))}">${inside()}</g></svg>`,
        fit, place, move,
        box: (cam, id) => { const b = at(cam, BOX[id]); return { x: b.l, y: b.t, w: b.r - b.l, h: b.b - b.t }; },
        // the point on top of a part where the pole of a fault sign stands, and the box { l, t, r, b } that sign needs
        sign: onTop, signBox,
        // only for the test page
        test: { HULLS, shown, seen, touch, ids, solve, gap }
    };
})();

// The look "room". This script moves the parts of the Maintenance page into the room, follows the states the product
// paints and shows them as one shape and one word. It asks the server nothing and changes no text of the product: the
// drawing comes from roomScene (part one), the numbers from the elements and lists the page already has.
(() => {
    if (window.roomLook) return;
    const q = (sel, root) => (root || document).querySelector(sel), qa = (sel, root) => Array.from((root || document).querySelectorAll(sel));
    const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
    const put = (el, key, value) => { if (value === null || value === undefined || value === false) { if (key in el.dataset) delete el.dataset[key]; } else if (el.dataset[key] !== String(value)) el.dataset[key] = value; };
    const write = (el, html) => { if (el.rmHtml !== html) { el.rmHtml = html; el.innerHTML = html; } };
    const esc = (text) => String(text === null || text === undefined ? '' : text).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
    // a part of the product that is missing or fails must never stop the page
    const safe = (fn, other) => { try { const v = fn(); return v === undefined ? other : v; } catch { return other; } };
    const mark = (state) => '<i class="room-mark" data-mark="' + state + '" aria-hidden="true"></i>';
    const HOUR = 3600000, DAY = 24 * HOUR;

    const WORD = { ok: 'Working', look: 'Needs a look', fault: 'Fault', back: 'Working again', check: 'Checking', unknown: 'Not checked', closed: 'Closed', off: 'Switched off', unwatched: 'Not monitored', expect: 'Not known' };
    const E = {};
    const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });

    // ---- the states -------------------------------------------------------------------------------------------------
    // what the newest check says about an open incident: '' it is there, 'gone' or 'fixed' it was not found any more, 'old'
    const over = (inc) => safe(() => miOver(inc), '');
    // The parts with an open incident of this kind. On another page the list can be from an older visit: a menu that counts no
    // open incident is newer
    const openOn = (...kinds) => safe(() => new Set(incidentsPageOpen() || incidentsStatus.enabled === false || !q('#incidents-nav-badge').hidden ? miOpen().filter((i) => !i.test && kinds.includes(over(i))).map(miPartOf) : []), new Set());
    // What is too old to count as now, by the limits of the product. steps: its five steps say "Not checked lately" or "Not
    // known". health: a round of System Health counts for 15 minutes (maintenancePlayback.js). tablets: a tablet reports every
    // minute, so what is older than three says nothing about now
    function ages() {
        const steps = safe(() => maintenanceVerdict.cards(mt.overview, { failed: mt.failed, readAt: mt.stateReadAt }).every((c) => /^Not (known|checked (yet|lately))$/.test(c.text)), false);
        const age = safe(() => rfNow() - Date.parse(mt.healthAt), 0), health = age > safe(() => maintenancePlayback.HEALTH_FOR_MS, Infinity), server = safe(() => mt.health.find((c) => c.key === 'server').status === 'ok', false);
        return { database: steps, email: steps, admin: steps && (health || !server), tablets: age > 180000, other: health };
    }
    // One state and one word for a part. n: what the product says about it ({ s, k, line, title }), now or at a saved moment
    function stateOf(id, n, { back, old, late }) {
        const { s, k, line } = n;
        if (n.busy) return ['check', WORD.check];
        if (line === 'Not recorded then') return ['unknown', line];
        if (k === 'expected') return ['expect', line || WORD.expect];
        if (s === 'fail') return ['fault', WORD.fault];
        // the reason in the words of the product, when it has a short one: "Slow, 611 ms", "CPU 91%, memory 24%"
        if (s === 'warn') return ['look', [line, n.title].find((t) => t && t.length < 27 && t !== WORD.look && !/^(\d+ )?faults? open$/i.test(t)) || WORD.look];
        // a fault that is still open and that nobody looked for lately: a check of something else does not end it
        if (old.has(id)) return ['unknown', 'Not checked lately'];
        // the tree wall is watched by its own page, so it keeps the line of the product. "Not monitored" is only what no check watches
        if (k === 'unknown') return line && line !== WORD.unwatched ? ['unknown', line] : ['unwatched', WORD.unwatched];
        if (s === 'closed') return ['closed', WORD.closed];
        // nobody can sign off without a tablet, also when the product stays calm about it because no hours are set
        if (id === 'tablets' && line === 'None online') return ['look', line];
        if (s !== 'ok') return line === 'Not set up' || line === WORD.off ? ['off', line] : ['unknown', WORD.unknown];
        if (id in late ? late[id] : late.other) return ['unknown', WORD.unknown];
        if (back.has(id)) return ['back', WORD.back];
        return ['ok', (id === 'tablets' && /^\d+ online$/.test(line)) || id === 'tree' ? line : WORD.ok];
    }
    const TOP = { ok: 'ok', warn: 'look', fault: 'fault', checking: 'check', meant: 'closed', off: 'unknown' };
    const STEP = { ok: 'ok', warn: 'look', fail: 'fault', closed: 'closed', idle: 'unknown' };
    const ROW = { ok: 'ok', fix: 'back', look: 'look', bad: 'fault', test: 'unwatched' };

    // The state of the answer and of the button in the header. s: the tone of the product, said: its few words. A calm tone
    // gets the tick only when a tablet reports and no open incident is left out of the sentence
    function topState(s, said) {
        if (/is back up$/.test(said)) return 'back';
        // while a fix runs the fault is still there. The ring stands for "Checking", so it needs that word beside it
        if (s === 'fixing') return /\bchecking\b/i.test((q('#mt-verdict-sub') || {}).textContent || '') ? 'check' : 'fault';
        const mark = TOP[s] || 'unknown';
        if (!['ok', 'unknown'].includes(mark)) return mark;
        if (/^No tablet is reporting/.test(said)) return 'look';
        if (mark === 'unknown') return mark;
        if (/^Checks passed/.test(said)) { const tab = safe(() => mt.overview.readiness.tablets.state, ''); if (tab !== 'online') return tab === 'unknown' ? 'unknown' : 'look'; }
        return openOn('old').size ? 'unknown' : openOn('gone', 'fixed').size ? 'back' : mark;
    }

    // The shape of a row follows its incident: an open one that is critical is a fault, any other open one needs a look. One
    // that a person closed has no tick: nobody knows that the fault is gone, only a fix whose checks passed shows it
    function rowState(el, inc) {
        if (el.dataset.kind === 'bad') return !inc || inc.severity === 'critical' ? 'fault' : 'look';
        if (el.dataset.kind === 'look' && inc) return ['gone', 'fixed'].includes(over(inc)) ? 'back' : 'unknown';
        if (el.dataset.kind === 'person') return inc && inc.verdict !== 'false-alarm' && safe(() => miFixEnded(inc), false) ? 'back' : safe(() => miIsRestart(inc) && !miRestartHeld(inc), false) ? 'look' : 'unknown';
        // "4 of 5 checks passed", and the missing one is needed for a sign off
        if (el.dataset.kind === 'ok' && !inc && missing().some((m) => m.step !== 'mail')) return 'unknown';
        return ROW[el.dataset.kind] || 'unwatched';
    }
    // the steps of the newest check that gave no answer: [{ step, why }]
    const missing = () => safe(() => (mt.overview.readiness.runAt === mt.overview.lastRun.at ? mt.overview.readiness.noAnswer : []), []);

    // a rail is cut when the broken part brings nothing to the part at its end. edge: { user, provider }, state: the marks by
    // part, bad: the broken part or null. Also for other pages: roomLook.isCut
    const isCut = (edge, state, bad) => state[edge.user] === 'expect' && (!bad || edge.provider === bad);

    function paintStates() {
        const now = { back: openOn('gone', 'fixed'), old: openOn('old'), late: ages() }, band = q('#mt-band'), dot = q('#mt-status');
        if (band) put(band, 'mark', topState(band.dataset.s, safe(() => mt.band.v.dot, '')));
        // the word of the state stands in the header and at the part, so the answer does not say it a third time
        const pill = q('#mt-pill');
        if (pill && band) put(pill, 'told', ((q('#mt-pill-word') || {}).textContent || '').trim().toLowerCase() === (WORD[band.dataset.mark] || '').toLowerCase() ? '' : null);
        if (dot) {
            // the header speaks for the whole kiosk: with a fault open beside the sign off (the CPU, the archive) it is not "Working"
            const said = topState(dot.dataset.s, (q('#mt-status-word') || {}).textContent || ''), s = ['ok', 'back'].includes(said) && openOn('').size ? 'look' : said;
            put(dot, 'mark', s); put(dot, 'word', WORD[s]);
        }
        qa('#mt-steps .mt-step').forEach((el) => {
            const none = el.dataset.s === 'idle' && /not set up/i.test((q('.mt-step-line', el) || {}).textContent || '');
            put(el, 'mark', el.classList.contains('is-busy') ? 'check' : none ? 'off' : STEP[el.dataset.s] || 'unknown');
        });
        qa('#mt-feed-list .mt-row').forEach((el) => {
            put(el, 'mark', rowState(el, el.dataset.inc ? safe(() => miIncident(el.dataset.inc), null) : null));
        });
        E.state = {};
        qa('#mt-map .mt-node').forEach((el) => {
            const id = el.dataset.node, [s, word] = stateOf(id, { s: el.dataset.s, k: el.dataset.k, line: (q('.mt-n-line', el) || {}).textContent || '', title: el.title, busy: el.classList.contains('is-busy') }, now);
            E.state[id] = s;
            put(el, 'mark', s); put(el, 'word', word);
            // "Working" and "Not monitored" have a shape of their own: the word comes when somebody points at the name. The
            // same for "Not set up", which the row of the last check says as a sentence
            const calm = (s === 'ok' && word === WORD.ok) || s === 'unwatched' || (s === 'off' && word === 'Not set up');
            put(el, 'calm', calm ? '' : null);
            if (calm && !el.title) el.title = word;
            const part = q('.rs-part[data-part="' + id + '"]', E.scene);
            if (!part) return;
            put(part, 's', el.dataset.s); put(part, 'k', el.dataset.k); put(part, 'state', s);
            part.toggleAttribute('hidden', el.classList.contains('is-gone'));
            // a wall that is expected to load nothing goes dark, and a tablet that reports shows its form
            part.classList.toggle('is-dark', s === 'expect' || s === 'fault');
            if (id === 'tablets') {
                // only a list that was read comes with its window. Without one the stands are a dashed outline: a dark tablet
                // would say that it is off
                const known = safe(() => { const d = mt.health.find((c) => c.key === 'tablets').detail; return d.onlineWindowSeconds && !now.late.tablets ? d.devices.length : null; }, null);
                put(part, 'blank', known === null ? '' : null);
                put(part, 'online', Math.min(3, Number((/^(\d+) online/.exec(word) || [])[1]) || 0));
                put(part, 'known', known);
            }
        });
        const on = focusPart();
        E.old = now.old;
        E.bad = on && E.state[on] === 'fault' ? on : Object.keys(E.state).find((k) => E.state[k] === 'fault') || null;
        safe(() => maintenanceDependencies.EDGES, []).forEach((e) => {
            const rail = q('.rs-rail[data-e="' + e.key + '"]', E.scene), own = q('.mt-lines [data-e="' + e.key + '"]');
            if (!rail) return;
            // also cut: a rail that no step could travel
            const cut = isCut(e, E.state, E.bad) || (own && own.classList.contains('is-off'));
            rail.classList.toggle('is-cut', !!cut);
            rail.toggleAttribute('hidden', !!(own && own.classList.contains('is-gone')));
        });
    }

    // the part everything is about now: of the open incident, or the part somebody clicked
    function focusPart() {
        const part = safe(() => mi.part, null);
        if (part) return part;
        const own = safe(() => (mi.faultId ? miPartOf(miIncident(mi.faultId)) : mi.step ? maintenanceVerdict.PART[mi.step] : null), null);
        return own && E.state[own] ? own : null;
    }

    // ---- the page ---------------------------------------------------------------------------------------------------
    function build() {
        if (E.room) return true;
        const page = q('#maintenance-page'), path = q('#mt-path'), band = q('#mt-band');
        // Everything that moves is there, or nothing moves: a half built room would be worse than the page of the product
        const needs = ['.mt-header', '.mt-head-actions', '#mt-side', '#mt-steps', '#mt-feed', '#mt-fault-slot', '#mt-part-slot', '#mt-map .mt-node', '#mt-views', '.mt-head', '#mt-band .mt-band-text'];
        if (!page || !path || !band || needs.some((sel) => !q(sel, page))) return false;
        E.room = make('<section class="rm-room is-first" id="room" aria-label="The centre now"></section>');
        E.text = make('<div class="rm-text"></div>');
        E.stage = make('<div class="rm-stage"><div class="rm-scene" aria-hidden="true"></div><svg class="rm-leads" aria-hidden="true" width="100%" height="100%"></svg></div>');
        E.dock = make('<div class="rm-dock" id="room-dock"><div class="rm-dock-in"></div></div>');
        E.strip = make('<div class="rm-strip" id="room-strip"><b>24 hours</b><div class="rm-line" role="img"></div></div>');
        E.sign = make('<span class="rm-sign" aria-hidden="true" hidden>' + mark('fault') + '</span>');
        E.past = make('<div class="rm-past" hidden><b></b><button type="button">Back to now</button></div>');
        E.facts = make('<p class="rm-facts"></p>');
        E.also = make('<div class="rm-also"></div>');
        E.parts = make('<ul class="rm-parts" aria-label="The parts"></ul>');
        E.tools = make('<div class="rm-tools"></div>');
        E.pc = make('<section class="rm-pc" aria-labelledby="rm-pc-h"><h3 id="rm-pc-h">Server PC</h3><dl class="rm-pc-row"></dl></section>');
        E.moreLocal = make('<button type="button" class="rm-more" aria-expanded="false">What can still be read</button>');
        E.causes = make('<button type="button" class="rm-causes" aria-expanded="false">Possible causes</button>');
        E.below = make('<div class="rm-below"></div>');
        E.scene = q('.rm-scene', E.stage);
        E.leads = q('.rm-leads', E.stage);
        page.prepend(E.room);
        E.acts = q('.mt-head-actions', page);
        E.text.append(q('.mt-header', page), E.past, band);
        // Map and Live twin stand in one row with the gear and Check now
        E.acts.prepend(q('.mt-head', path));
        E.dock.firstElementChild.append(...['#mt-local', '#mt-fault-slot', '#mt-part-slot'].map((id) => q(id)).filter(Boolean));
        E.stage.append(path, E.sign);
        // this element of the product hears the clicks of the feed and the forecasts, so it stays around them
        E.under = q('#mt-side');
        E.under.classList.add('rm-under');
        E.room.after(E.under, E.below);
        E.below.append(...['#mt-steps', '#mt-time', '#mt-rel', '#mt-sign'].map((id) => q(id)).filter(Boolean));
        const grid = q('.mt-grid', page);
        if (grid) grid.hidden = true;
        arrange();
        listen(page);
        draw();
        const again = () => { cancelAnimationFrame(E.frame); E.frame = requestAnimationFrame(paint); };
        E.again = again;
        const watch = new MutationObserver(again);
        const see = { attributes: true, subtree: true, childList: true, characterData: true, attributeFilter: ['data-s', 'data-k', 'data-v', 'data-kind', 'hidden', 'class', 'aria-pressed', 'disabled'] };
        ['#mt-band', '#mt-steps', '#mt-map', '#mt-fault-slot', '#mt-local', '#mt-part-slot', '#mt-feed-list', '#mt-sign-list', '#mt-status', '#mt-check', '#mt-gear', '.mt-play'].forEach((id) => { const el = q(id); if (el) watch.observe(el, see); });
        watch.observe(q('#mt-views'), { attributes: true, attributeFilter: ['class'] });
        if (q('#mt-twin-large')) watch.observe(q('#mt-twin-large'), { attributes: true, attributeFilter: ['open'] });
        const size = new ResizeObserver(again);
        [E.room, q('#mt-feed'), q('#mt-ahead')].forEach((el) => { if (el) size.observe(el); });
        window.addEventListener('resize', () => { arrange(); again(); });
        // the strip and the state "Working again" also change with the clock and with lists that paint nothing here
        setInterval(() => { if (page.classList.contains('active')) again(); }, 5000);
        return true;
    }

    // Four shapes of the page. The order in the page is the order on the screen, so the keyboard and a screen reader go
    // the same way as the eye. wide: the dock beside the picture; mid: under it; low: the next step before the picture
    const modeNow = () => (innerWidth < 640 ? 'phone' : innerHeight < 640 ? 'low' : innerWidth <= 1024 ? 'mid' : 'wide');
    function arrange() {
        const mode = modeNow();
        phoneFrame(mode === 'phone');
        if (!E.room || E.mode === mode) return;
        E.mode = mode;
        put(E.room, 'mode', mode);
        const ORDER = {
            wide: [E.text, E.dock, E.stage, E.strip], low: [E.text, E.dock, E.stage, E.strip], mid: [E.text, E.stage, E.dock, E.strip],
            phone: [E.text, E.stage, E.dock, E.parts, E.pc, E.strip, E.tools]
        }[mode];
        [E.parts, E.tools].forEach((el) => { if (!ORDER.includes(el)) el.remove(); });
        move(() => {
            E.room.append(...ORDER);
            if (mode === 'phone') E.tools.append(E.acts);
            else { q('.mt-header', E.text).append(E.acts); E.under.prepend(E.pc); }
        });
        E.key = '';
    }
    // The keyboard stays where it is. Only when this script moved the very element that had it, that element gets it back
    function move(fn) {
        const had = document.activeElement;
        fn();
        if (had && had !== document.body && had.isConnected && document.activeElement !== had) had.focus({ preventScroll: true });
    }
    // on a phone the menu button stands in the header, and Logout stands at the end of the open menu
    function phoneFrame(on) {
        const out = q('.admin-header .logout-btn, .rm-nav-end .logout-btn'), menu = q('#admin-sidebar'), right = q('.admin-header .header-right');
        if (!out || !menu || !right) return;
        if (!E.end) E.end = make('<div class="rm-nav-end sidebar-section"></div>');
        if (on && out.parentElement !== E.end) { E.end.append(out); menu.append(E.end); } else if (!on && out.parentElement === E.end) { right.append(out); E.end.remove(); }
    }

    function listen(page) {
        const line = q('.rm-line', E.strip);
        const at = (event) => { const r = line.getBoundingClientRect(); return Date.now() - DAY + Math.max(0, Math.min(1, (event.clientX - r.left) / r.width)) * DAY; };
        // in the 3D view a press or a drag on the strip shows that moment. From the map the click opens the 3D view there
        const show = (t) => {
            E.want = t;
            if (safe(() => mt.play && mt.play.stops.length, 0)) { safe(() => mtPlayGo(t)); return; }
            if (E.asks || safe(() => !!mt.play, false)) return;
            E.asks = true;
            Promise.resolve(safe(() => mtPlayStart(), null)).finally(() => { E.asks = false; if (E.want !== null) safe(() => mtPlayGo(E.want)); });
        };
        line.addEventListener('pointerdown', (event) => {
            if (!('play' in line.dataset) || !E.room.classList.contains('is-3d')) return;
            line.setPointerCapture(event.pointerId);
            E.drag = true;
            show(at(event));
        });
        line.addEventListener('pointermove', (event) => { if (E.drag) show(at(event)); });
        ['pointerup', 'pointercancel'].forEach((k) => line.addEventListener(k, () => { E.drag = false; }));
        line.addEventListener('click', (event) => { if ('play' in line.dataset && !E.room.classList.contains('is-3d')) safe(() => mtPlayAt(at(event))); });
        q('button', E.past).addEventListener('click', () => { const b = q('.mt-play-live'); if (b) b.click(); });
        // a click on the drawing or on the list of a phone is a click on the name of the part
        const press = (id) => { const node = id && q('.mt-node[data-node="' + id + '"]'); if (node) node.click(); };
        E.scene.addEventListener('click', (event) => { const part = event.target.closest('.rs-part'); if (part) press(part.dataset.part); });
        [E.parts, E.also].forEach((el) => el.addEventListener('click', (event) => { const b = event.target.closest('button'); if (b) press(b.dataset.part); }));
        // the product writes its panel new and our button in it goes: it only gets the keyboard back when nobody went elsewhere
        document.addEventListener('focusin', (event) => { E.held = event.target === E.causes; });
        document.addEventListener('pointerdown', (event) => { if (event.target !== E.causes) E.held = false; }, true);
        E.moreLocal.addEventListener('click', () => { const on = !('local' in E.dock.dataset); put(E.dock, 'local', on ? '' : null); E.moreLocal.setAttribute('aria-expanded', String(on)); fitDock(); });
        E.dock.addEventListener('click', (event) => { const b = event.target.closest('.rm-rest-b'); if (b) { b.parentElement.dataset.open = ''; fitDock(); } });
        E.dock.firstElementChild.addEventListener('scroll', edge, { passive: true });
        E.causes.addEventListener('click', () => { E.open = !('causes' in E.dock.dataset); fitDock(); setTimeout(showCauses, 300); });
        // an incident that is over opens its panel only for somebody who asked for it
        page.addEventListener('click', (event) => { const at = event.target.closest('.mt-node, .mt-step, [data-act], .rm-also button'); if (at) setTimeout(() => { if (at.id !== 'mt-feed-all') E.ask = safe(() => mi.faultId, null); E.again(); }); });
        qa('#mt-map .mt-node').forEach((el) => ['pointerleave', 'blur'].forEach((k) => el.addEventListener(k, () => E.again())));
    }

    const drawing = () => (typeof roomScene === 'object' && roomScene ? roomScene : null);
    function draw() {
        const scene = drawing();
        if (!scene) return;
        const html = safe(() => scene.svg(), '');
        if (html) E.scene.innerHTML = html;
    }

    function paint() {
        if (!E.room || !E.room.offsetParent) return;
        paintStates();
        const three = !!q('#mt-views.is-twin');
        E.then = three ? saved() : null;
        put(E.room, 'past', E.then ? '' : null);
        const fault = q('#mt-fault'), local = q('#mt-local'), id = safe(() => mi.faultId, null), inc = id ? safe(() => miIncident(id), null) : null;
        // only a fault that the newest check did not find any more waits for a click. One nobody looks for stays open here
        const rests = !!inc && ['gone', 'fixed'].includes(over(inc)) && String(E.ask) !== String(id);
        const own = !!(fault && !fault.hidden && E.dock.contains(fault)) && !rests, away = !!(local && !local.hidden), open = own || away;
        put(E.room, 'dock', open ? '' : null);
        put(E.dock, 'rests', rests ? '' : null);
        put(E.dock, 'two', own && away ? '' : null);
        paintDock(own ? inc : null);
        // one lime button on the page: the fix, else the way to the fix, else Check now
        const act = q('#mt-band-act');
        put(E.room, 'main', (open && q('.mt-btn.is-main', E.dock)) || (act && !act.hidden && q('#mt-band').dataset.s === 'fault') ? '' : null);
        E.focus = open ? focusPart() : null;
        put(E.room, 'focus', E.focus);
        // while a part has a fault or needs a look, the rest of the room steps back
        const loud = E.focus && (['fault', 'look'].includes(E.state[E.focus]) || (E.state[E.focus] === 'unknown' && E.old.has(E.focus))) ? E.focus : null;
        E.loud = loud;
        // the part that gets the plate on its pole
        E.plate = E.bad || (loud && E.state[loud] !== 'fault' ? loud : null);
        put(E.room, 'fault', loud ? '' : null);
        qa('.rs-part, .rs-rail', E.scene).forEach((el) => { el.classList.toggle('is-dim', !!loud && el.dataset.part !== loud); if (el.dataset.part) el.classList.toggle('is-bad', el.dataset.part === E.bad); });
        const picked = open ? safe(() => mi.part, null) : null;
        qa('#mt-map .mt-node').forEach((el) => { const n = el.dataset.node; put(el, 'dim', loud && n !== loud ? '' : null); put(el, 'loud', n === loud || n === E.bad ? '' : null); put(el, 'signed', n === E.plate && q('.rs-cam', E.scene) ? '' : null); put(el, 'picked', picked === n ? '' : null); });
        E.room.classList.toggle('is-3d', three);
        paintSay(open);
        paintFacts(own, open);
        fitDock();
        place();
        paintTwin(three);
        paintAlso(own, open, three);
        paintStrip();
        paintFeed();
        paintPc();
        paintParts();
        foldSteps();
        if (E.room.classList.contains('is-first')) requestAnimationFrame(() => requestAnimationFrame(() => E.room.classList.remove('is-first')));
    }

    // ---- the dock ---------------------------------------------------------------------------------------------------
    function paintDock(inc) {
        const said = safe(() => mt.band.v, null) || {};
        // The answer beside the dock already names this incident, so the head of the dock only stays for a screen reader. While
        // the strip shows a past moment the answer is small, and the dock says itself that it is about now
        put(E.room, 'told', inc && !E.then && !over(inc) && String(said.incidentId) === String(inc.id) ? '' : null);
        // "Check now" stands above, so its twin is a small round arrow with the same words for the mouse and a screen reader
        qa('.mt-flag .mt-btn[data-act="again"]', E.dock).forEach((b) => {
            const text = b.textContent.trim();
            if (b.title !== text) { b.title = text; b.setAttribute('aria-label', text); }
        });
        // the causes are folded behind a button of ours. The product writes its panel new, so the button comes back each time
        const adv = q('.mt-known .mt-adv', E.dock);
        if (!adv) { E.held = false; if (E.causes.isConnected) E.causes.remove(); return; }
        if (adv.previousElementSibling === E.causes) return;
        const held = E.held && !E.causes.isConnected && [document.body, null].includes(document.activeElement);
        move(() => adv.before(E.causes));
        if (held) E.causes.focus({ preventScroll: true });
    }
    // How old the answer is and how often the fault was found: two lines of the product, together in the facts of the dock.
    // Without a dock the time stands under the answer, when the answer does not say it itself
    function paintFacts(own, open) {
        const known = own && q('.mt-known', E.dock), flag = known && q('.mt-flag', known), sub = (q('#mt-f-sub') || {}).textContent || '', at = (q('#mt-path-when') || {}).textContent || '';
        const host = known || (open ? q('#mt-local .mt-local-top') : E.text);
        // the answer can name the time itself: "the last check ran at 3:11 am"
        const time = (/\d+:\d+/.exec(at) || [''])[0], double = known ? /Last checked/.test(sub) : host === E.text && !!time && q('#mt-band').textContent.includes(time);
        const text = [known && 'told' in E.room.dataset ? sub : '', at && !double ? at + '.' : ''].filter(Boolean).join(' ');
        if (!text || !host) { E.facts.remove(); return; }
        if (E.facts.textContent !== text) E.facts.textContent = text;
        if (flag ? flag.nextElementSibling !== E.facts : E.facts.parentElement !== host) { if (flag) flag.after(E.facts); else host.append(E.facts); }
    }
    const notFine = () => qa('#mt-map .mt-node:not(.is-gone)').map((el) => el.dataset.node).filter((id) => ['fault', 'look', 'expect'].includes(E.state[id]) || E.old.has(id));
    // The names of such parts that the picture (lost) or the 3D view (far) does not show. Under the answer their line takes room
    // itself, so there a name stays missing until a state or the window changes, and nothing jumps to and fro
    function miss(key, ids) {
        const same = JSON.stringify([E.mode, innerWidth, innerHeight, E.state, E.focus]), was = E[key];
        E[key] = { same, ids: was && was.same === same && E.also.parentElement === E.text ? Array.from(new Set([...was.ids, ...ids])) : ids };
    }
    // A part that is not fine always has its name on the page. When the picture has no place for it, or shows another corner of
    // the centre, the name stands in the dock, without a dock under the answer
    function paintAlso(own, open, three) {
        const out = (E[three ? 'far' : 'lost'] || { ids: [] }).ids, list = E.mode === 'phone' || E.then ? [] : qa('#mt-map .mt-node').filter((el) => out.includes(el.dataset.node));
        const known = own && q('.mt-known', E.dock), host = known || (open ? E.dock.firstElementChild : E.text), was = E.also.isConnected && E.also.rmHtml;
        write(E.also, list.map((el) => '<button type="button" data-part="' + el.dataset.node + '" data-mark="' + el.dataset.mark + '">' + mark(el.dataset.mark) + '<b>' + esc(nameOf(el)) + '</b><span>' + esc(el.dataset.word) + '</span></button>').join(''));
        if (!list.length) E.also.remove(); else if (E.also.parentElement !== host) move(() => host.append(E.also));
        if (open && (E.also.isConnected && E.also.rmHtml) !== was) fitDock();
    }
    const nameOf = (el) => (el.dataset.node === 'pc' ? 'Server PC' : (q('strong', el) || {}).textContent || '');

    // A long reason: its first sentence stays, the rest opens. The words are the product's, they are only put in two pieces
    function pieces() {
        qa('.mt-go-why', E.dock).forEach((p) => {
            if (q('.rm-rest', p) || p.firstElementChild) return;
            const cut = /^(.+?[.!?])\s+(?=[A-Z])/.exec(p.textContent.trim());
            if (!cut || p.textContent.length < 120) return;
            const rest = document.createElement('span');
            rest.className = 'rm-rest';
            rest.textContent = ' ' + p.textContent.trim().slice(cut[0].length);
            p.replaceChildren(cut[1], rest, make('<button type="button" class="rm-rest-b">More</button>'));
        });
    }
    // a dock that still has more than it can show gets a soft edge above its foot
    function edge() {
        const box = E.dock.firstElementChild;
        put(E.dock, 'over', E.mode === 'wide' && box.scrollHeight - box.scrollTop - box.clientHeight > 4 ? '' : null);
    }
    // in a low window the opened causes would stand behind the foot of the dock
    function showCauses() {
        const adv = q('.mt-known .mt-adv', E.dock), box = E.dock.firstElementChild;
        if (E.open && adv && E.mode === 'wide') box.scrollTop += Math.max(0, adv.getBoundingClientRect().bottom + 60 - box.getBoundingClientRect().bottom);
        edge();
    }

    // The dock beside the picture has a fixed height. Too much in it: long reasons fold. Room left: a little more air, and
    // with a lot of room the possible causes open by themselves, as long as nobody closed them
    function fitDock() { fill(); edge(); }
    function fill() {
        const box = E.dock.firstElementChild, local = q('#mt-local'), causes = (on) => { put(E.dock, 'causes', on ? '' : null); if (E.causes.getAttribute('aria-expanded') !== String(on)) E.causes.setAttribute('aria-expanded', String(on)); };
        const step = local && !local.hidden ? q('.mt-local-do', local) || q('.mt-local-top', local) : null;
        if (step) { if (step.nextElementSibling !== E.moreLocal && step.nextElementSibling) step.after(E.moreLocal); } else E.moreLocal.remove();
        pieces();
        put(E.dock, 'tight', E.mode === 'phone' ? '1' : null);
        put(E.dock, 'air', null);
        if (E.mode !== 'wide' || !box.clientHeight) return causes(E.open === true);
        const foot = q('.mt-fault:not([hidden]) .mt-fault-foot', box), last = foot && foot.offsetParent && foot.previousElementSibling, adv = q('.mt-known .mt-adv', box), full = () => box.scrollHeight > box.clientHeight + 1;
        if (full()) { ['1', '1 2', '1 2 3', '1 2 3 4', '1 2 3 4 5'].some((level) => { put(E.dock, 'tight', level); return !full(); }); return causes(E.open === true); }
        const free = () => (last ? foot.getBoundingClientRect().top - last.getBoundingClientRect().bottom + (adv ? adv.offsetHeight : 0) : 0);
        if (free() > 130 + (E.open && adv ? adv.scrollHeight : 0)) put(E.dock, 'air', '');
        // not while the incident is still being read: its next step may need the room
        causes(E.open === undefined ? !!adv && !!q('.mt-go-q', box) && free() > 150 && free() > adv.scrollHeight + 24 : E.open);
    }

    // ---- the line under the answer: only the sentences that stand nowhere else on the page --------------------------
    const flat = (text) => String(text || '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.]$/, '');
    function paintSay(open) {
        const box = q('#mt-band .mt-band-text'), own = box && q('span', box);
        if (!own) return;
        const dock = open ? flat(q('.mt-fault', E.dock) ? q('.mt-fault', E.dock).textContent : '') : '', words = Object.fromEntries(qa('#mt-map .mt-node').map((el) => [el.dataset.node, el.dataset.word]));
        const told = (t) => {
            const fix = /^the fix "(.+?)" waits/i.exec(t);
            if (fix) return dock.includes(flat(fix[1]));
            if (dock && dock.includes(flat(t))) return true;
            const n = /^(\d+) tablets? (is|are) online\.$/i.exec(t);
            if (n) return words.tablets === n[1] + ' online';
            return /^email is not set up\.$/i.test(t) && words.email === 'Not set up';
        };
        const all = own.textContent.trim().split(/(?<=[.!?])\s+(?=[A-Z0-9"])/).filter(Boolean), left = all.filter((t) => !told(t));
        // a link in the line stays the product's own
        put(box, 'say', own.firstElementChild || left.length === all.length ? null : left.join(' '));
        if (box.dataset.say === undefined && !own.firstElementChild && left.length !== all.length) box.dataset.say = '';
    }

    // ---- the camera, the names and the fault sign -------------------------------------------------------------------
    // one box for each line of text, so the picture may come up beside a short line
    function textBoxes(room) {
        const out = [], up = (v, n) => Math.ceil(v / n) * n, add = (r, wide) => { if (r.width > 1 && r.height > 1) out.push({ l: Math.floor(r.left - room.left), t: Math.floor(r.top - room.top), r: up(r.right - room.left, wide || 1), b: Math.ceil(r.bottom - room.top) }); };
        const lines = (el, wide) => { if (!el || !el.offsetParent) return; const range = document.createRange(); range.selectNodeContents(el); Array.from(range.getClientRects()).forEach((r) => add(r, wide)); };
        const text = q('#mt-band .mt-band-text'), strong = text && q('strong', text), own = text && q('span', text);
        lines(q('.mt-tagline', E.text)); lines(q('.mt-title h2', E.text)); lines(strong);
        if (text && text.dataset.say) { const r = text.getBoundingClientRect(), s = strong.getBoundingClientRect(); add({ left: r.left, right: Math.min(r.right, r.left + wide(text.dataset.say, 400, 15)), top: s.bottom + 8, bottom: r.bottom, width: 9, height: r.bottom - s.bottom }, 40); } else if (text && text.dataset.say === undefined) lines(own, 40);
        if (E.facts.parentElement === E.text) lines(E.facts);
        [q('.mt-band-ic', E.text), q('#mt-band-act'), q('#mt-pill'), E.also.parentElement === E.text && E.also].forEach((el) => { if (el && el.offsetParent) add(el.getBoundingClientRect()); });
        if (E.acts.isConnected && !('dock' in E.room.dataset && E.mode === 'wide')) add(E.acts.getBoundingClientRect(), 8);
        return out.filter((b) => b.b > 0 && b.t < E.stage.clientHeight && b.l < E.stage.clientWidth).map((b) => ({ l: Math.max(0, b.l), t: Math.max(0, b.t), r: b.r, b: b.b }));
    }
    function wide(text, weight, size) {
        const c = E.pen || (E.pen = document.createElement('canvas').getContext('2d'));
        c.font = weight + ' ' + size + 'px ' + getComputedStyle(E.room).fontFamily;
        return Math.ceil(c.measureText(text).width) + 2;
    }

    // the answer is as wide as its longest line, not as wide as the room would allow
    function snug() {
        const strong = q('#mt-band .mt-band-text strong'), range = document.createRange();
        if (!strong || !strong.offsetParent) return;
        strong.style.maxWidth = '';
        range.selectNodeContents(strong);
        const r = Array.from(range.getClientRects());
        if (r.length) strong.style.maxWidth = Math.ceil(Math.max(...r.map((x) => x.right)) - Math.min(...r.map((x) => x.left))) + 1 + 'px';
    }

    function place() {
        const w = E.scene.clientWidth, h = E.scene.clientHeight;
        if (!w || !h) return;
        snug();
        const phone = E.mode === 'phone', room = E.stage.getBoundingClientRect(), keepOut = textBoxes(room);
        const nodes = phone ? [] : qa('#mt-map .mt-node').filter((el) => !el.classList.contains('is-gone'));
        // a name that somebody points at shows its word and is wider for a moment: that moves nothing
        E.size = E.size || {};
        const sizes = {};
        nodes.forEach((el) => {
            const id = el.dataset.node, key = [el.dataset.mark, el.dataset.word, 'dim' in el.dataset, 'loud' in el.dataset, 'signed' in el.dataset, E.mode].join('|'), has = E.size[id];
            if (!has || has.key !== key || !el.matches(':hover, :focus-visible')) E.size[id] = { key, w: el.offsetWidth, h: el.offsetHeight };
            // beside the plate of 40 px the name is a little lower than the plate, so it keeps air to the parts around it
            sizes[id] = { w: E.size[id].w, h: E.size[id].h + ('signed' in el.dataset ? 8 : 0) };
        });
        // the row under the room has the title "Server PC" and its numbers, so a server PC that works needs no second one
        if (E.state.pc === 'ok') delete sizes.pc;
        const key = JSON.stringify([w, h, keepOut, sizes, E.focus, E.plate, E.state]);
        if (E.key === key) return;
        E.key = key;
        const scene = q('.rs-cam', E.scene) ? drawing() : null, plate = E.plate, gets = Object.keys(sizes).filter((id) => E.state[id] === 'expect');
        // Another set of parts that get nothing is another picture: the drawing keeps its camera for the same width and height,
        // so a hundredth of a pixel makes it look again
        const shot = scene && safe(() => shoot(scene, { w, h: h + gets.length / 100, keepOut, focus: E.focus, must: Object.keys(sizes).filter((id) => !['ok', 'unwatched', 'off', 'closed'].includes(E.state[id])), sign: plate || undefined }, sizes, phone), null), cam = shot && shot.cam;
        if (cam) q('.rs-cam', E.scene).style.transform = 'translate(' + cam.x.toFixed(1) + 'px,' + cam.y.toFixed(1) + 'px) scale(' + cam.k.toFixed(4) + ')';
        // quiet parts that would lie behind the words step out of the picture, and so does a part of which only a thin edge would show
        const edge = (id) => { const b = id && id !== 'pc' && id !== E.bad && id !== E.focus && safe(() => scene.box(cam, id), null); return !!b && Math.max(0, Math.min(w, b.x + b.w) - Math.max(0, b.x)) * Math.max(0, Math.min(h, b.y + b.h) - Math.max(0, b.y)) < b.w * b.h * 0.12; };
        if (cam) qa('.rs-cam [data-part], .rs-cam [data-e]', E.scene).forEach((el) => el.classList.toggle('is-out', (!!cam.out && cam.out.includes(el.dataset.part || el.dataset.e)) || edge(el.dataset.part)));
        const at = shot ? shot.at : phone ? {} : plain(sizes, { w, h, keepOut });
        // A quiet name that stands closer to another part would name the wrong one, and in a low picture its line across
        // the drawing covers more than it says: such a name is left out
        if (cam && !phone) Object.keys(at).forEach((id) => {
            if (!at[id] || !['ok', 'unwatched', 'off'].includes(E.state[id])) return;
            const p = at[id], s = sizes[id], far = (o) => { const b = safe(() => scene.box(cam, o), null); return b ? Math.hypot(Math.max(0, b.x - p.x - s.w, p.x - b.x - b.w), Math.max(0, b.y - p.y - s.h, p.y - b.y - b.h)) : Infinity; };
            const own = far(id);
            if ((p.line && h < 380) || (own > 16 && Object.keys(sizes).some((o) => o !== id && far(o) + 4 < own))) delete at[id];
        });
        nodes.forEach((el) => {
            const id = el.dataset.node, b = !at[id] && cam ? scene.box(cam, id) : null;
            // a name without a free place steps aside: it is still a button, and its part is still in the drawing
            put(el, 'lost', at[id] ? null : '');
            const near = (v, max) => Math.max(4, Math.min(max - 4, v)), p = at[id] || (b && { x: near(b.x, w - E.size[id].w), y: near(b.y, h - E.size[id].h) });
            if (!p) return;
            el.style.setProperty('--rx', Math.round(p.x));
            el.style.setProperty('--ry', Math.round(p.y) + (at[id] && 'signed' in el.dataset ? 4 : 0));
        });
        write(E.leads, cam ? nodes.map((el) => lead(el.dataset.node, at[el.dataset.node], sizes, cam, 'dim' in el.dataset)).join('') : '');
        const sign = cam && plate ? safe(() => scene.sign(cam, plate), null) : null;
        if (sign) q('.room-mark', E.sign).dataset.mark = E.state[plate];
        E.sign.hidden = !sign;
        if (sign) E.sign.style.transform = 'translate(' + Math.round(sign.x) + 'px,' + Math.round(sign.y) + 'px)';
        miss('lost', phone ? [] : notFine().filter((id) => !at[id]));
    }

    // the camera, then the names. The drawing keeps the sign of a fault and the name of its part together as one unit
    function shoot(scene, area, sizes, phone) {
        // the picture may come up beside a short line of the answer, the names keep off the whole answer
        const r = q('#mt-band').getBoundingClientRect(), o = E.stage.getBoundingClientRect(), band = { l: Math.max(0, r.left - o.left), t: Math.max(0, r.top - o.top), r: r.right - o.left, b: r.bottom - o.top };
        const names = band.b > 0 && band.t < area.h ? [band] : null, cam = scene.fit({ ...area, sizes, names, small: phone && !area.focus });
        // a name right beside a line reads as its next word, so the names keep a little more distance than the picture
        const air = area.keepOut.map((b) => ({ l: Math.max(0, b.l - 16), t: Math.max(0, b.t - 4), r: b.r + 16, b: b.b + 4 }));
        return { cam, at: phone ? {} : scene.place(cam, sizes, { ...area, names, keepOut: air }) };
    }
    // a line to the part, only for a name that found no place at its part
    function lead(id, p, sizes, cam, dim) {
        if (!p || !p.line) return '';
        const b = drawing().box(cam, id), s = sizes[id], l = p.x, t = p.y, r = l + s.w, m = t + s.h, near = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        const x2 = near((l + r) / 2, b.x + b.w * 0.3, b.x + b.w * 0.7), y2 = near((t + m) / 2, b.y + b.h * 0.3, b.y + b.h * 0.7), x1 = near(x2, l, r), y1 = near(y2, t, m);
        return `<path${dim ? ' data-dim' : ''} d="M${x1.toFixed(1)} ${y1.toFixed(1)}L${x2.toFixed(1)} ${y2.toFixed(1)}"/>`;
    }
    // without the drawing the names still stand apart from each other, in the columns and rows of the product
    function plain(sizes, { w, h, keepOut }) {
        const cols = safe(() => MT_COLS, {}), rows = safe(() => MT_ROWS, []), out = {}, top = Math.max(0, ...keepOut.map((k) => k.b)) + 24, X = { a: 0.02, k: 0.26, d: 0.5, o: 0.74 };
        Object.keys(cols).forEach((c) => cols[c].forEach((id) => { const r = rows.findIndex((x) => x.includes(id)); out[id] = { x: Math.min(32 + X[c] * w, w - (sizes[id] ? sizes[id].w : 150) - 12), y: top + (r * (h - top - 20)) / 3 }; }));
        return out;
    }

    // ---- the parts as a list, on a phone: the same buttons, the one with the fault first -----------------------------
    function paintParts() {
        if (E.mode !== 'phone') return;
        const FIRST = ['fault', 'look', 'expect', 'back'], rank = (s) => (FIRST.indexOf(s) + 1 || 9);
        const list = qa('#mt-map .mt-node').filter((el) => !el.classList.contains('is-gone') && (el.dataset.node !== 'pc' || E.state.pc === 'fault' || E.state.pc === 'look')).map((el) => { const id = el.dataset.node, [s, word] = (E.then && E.then.parts[id]) || [el.dataset.mark, el.dataset.word]; return { id, s, word, name: nameOf(el) }; });
        list.sort((a, b) => rank(a.s) - rank(b.s));
        write(E.parts, list.map((p) => '<li><button type="button" data-part="' + p.id + '" data-mark="' + p.s + '">' + mark(p.s) + '<span><b>' + esc(p.name) + '</b>' + esc(p.word) + '</span></button></li>').join(''));
    }

    // ---- the strip: only what the page has: the line of the checks, the incidents and the feedback of the past days ---
    function paintStrip() {
        const box = q('.rm-line', E.strip), W = box.clientWidth, past = safe(() => (mt.play && mt.play.to ? mt.play.to : null), null), now = past || Date.now(), from = now - DAY;
        if (!W) return;
        const at = (t) => ((t - from) / DAY) * 100, px = (t) => ((t - from) / DAY) * W, out = [], said = [];
        const line = safe(() => (mt.overview && typeof mt.overview.line.blocks === 'string' ? mt.overview.line : null), null);
        // A block of 3 hours has one colour, also when its newest check is long ago. The line stops at that check: nothing is
        // known about the time after it
        const newest = safe(() => Date.parse(mt.overview.lastRun.at), NaN), until = Number.isFinite(newest) && px(now) - px(newest) > 2 ? newest : now;
        const begin = line ? Date.parse(line.from) : NaN, since = line && line.since ? Date.parse(line.since) : NaN;
        // one stretch for each run of blocks with the same answer. A block with no answer stays "nothing recorded"
        const parts = [];
        const add = (k, a, b) => { a = Math.max(a, from); b = Math.min(b, now); if (b <= a) return; const last = parts[parts.length - 1]; if (last && last.k === k && a - last.b < 1000) last.b = b; else parts.push({ k, a, b }); };
        if (Number.isFinite(begin) && line.blockMs > 0) {
            const first = Number.isFinite(since) ? since : now;
            Array.from(line.blocks).forEach((c, i) => {
                const a = begin + i * line.blockMs, b = a + line.blockMs, k = { o: 'ok', w: 'warn', d: 'bad' }[c] || 'none';
                if (k === 'none' || first >= b) add('none', a, b);
                else { add('none', a, Math.max(a, first)); add(k, Math.max(a, first), Math.min(b, until)); add('none', Math.max(a, until), b); }
            });
        } else add('none', from, now);
        parts.forEach((p) => out.push('<i class="rm-seg" data-k="' + p.k + '" style="left:' + at(p.a).toFixed(3) + '%;width:' + (((p.b - p.a) / DAY) * 100).toFixed(3) + '%"></i>'));
        // a small line every 3 hours, and one word where the day changes
        for (let t = new Date(from).setMinutes(0, 0, 0) + HOUR; t < now; t += HOUR) {
            const h = new Date(t).getHours();
            if (h % 3 || px(t) < 14 || W - px(t) < 8) continue;
            out.push('<i class="rm-notch" style="left:' + at(t).toFixed(3) + '%"></i>');
            if (h === 0 && W - px(t) > 60) out.push('<span class="rm-hour" style="left:' + at(t).toFixed(3) + '%">midnight</span>');
        }
        out.push('<span class="rm-hour" data-now>now</span>');
        // The incidents, each from its start to its end or to now. The one the answer and the dock are about only says
        // since when. One that the newest check did not find any more ends at the last time it was found
        const main = safe(() => String(mi.faultId || mt.band.v.incidentId || ''), ''), beside = 'dock' in E.room.dataset && E.mode === 'wide';
        const list = safe(() => incidentsList, []).filter((i) => i && !i.test && i.verdict !== 'false-alarm').map((i) => {
            const a = Date.parse(i.opened_at), done = i.status === 'resolved', lost = done && safe(() => miEndUnknown(i), false), gone = !done && !!over(i), b = done ? Date.parse(i.resolved_at) : gone ? Date.parse(i.last_seen_at) : now;
            return { id: String(i.id), a, b: Number.isFinite(b) ? b : a, done, lost, gone, me: beside && !gone && String(i.id) === main, k: i.severity === 'critical' ? 'bad' : 'look', name: safe(() => incidentText(String(i.title || '')), String(i.title || '')).replace(/\s*\([^)]*\)\s*$/, '') };
        }).filter((i) => Number.isFinite(i.a) && i.b >= from).sort((x, y) => x.a - y.a);
        const taken = [];
        E.since = new Set();
        const free = (a, b) => a >= 0 && b <= W && taken.every(([c, d]) => b + 16 < c || a > d + 16);
        // The red blocks come last, so a fault is never under something smaller. The words go first to the incident of the
        // answer, then to what is still open, then to the newest
        const draw = (i) => out.push('<i class="rm-block" data-k="' + i.k + '" style="left:min(' + at(Math.max(i.a, from)).toFixed(3) + '%,calc(100% - 6px));width:' + (((i.b - Math.max(i.a, from)) / DAY) * 100).toFixed(3) + '%"></i>');
        ['look', 'bad'].forEach((k) => list.filter((i) => i.k === k).forEach(draw));
        const first = (i) => (i.id === main ? 2 : 0) + (i.done || i.gone ? 0 : 1);
        list.slice().reverse().sort((x, y) => first(y) - first(x)).forEach((i) => {
            const a = Math.max(i.a, from), when = i.a < from ? 'since before' : 'since ' + clock(i.a), full = i.name + (i.gone ? ' from ' + clock(i.a) + ', last found ' + clock(i.b) : i.done ? '' : ' ' + when);
            const text = i.me ? when : i.gone ? i.name + ', last found ' + clock(i.b) : i.lost ? i.name + ', end not known' : full, w = wide(text, 600, 13), x = px(a), end = Math.max(px(i.b), x + 6);
            // the upright line is the end, so an end that nobody knows gets none
            if ((i.done && !i.lost) || i.gone) out.push('<i class="rm-tick" style="left:' + at(i.b).toFixed(3) + '%"></i>');
            const spot = [x, end - w, W - w].find((s) => free(s, s + w));
            if (spot !== undefined) { taken.push([spot, spot + w]); if (!i.done && !i.gone && i.a >= from) E.since.add(i.id); out.push('<span class="rm-say" data-k="' + i.k + '" style="' + (spot + w > W - 2 ? 'right:0' : 'left:' + ((spot / W) * 100).toFixed(3) + '%') + '">' + esc(text) + '</span>'); }
            said.push(full + (i.lost ? ', last failed check ' + clock(i.b) + ', its end is not known' : i.done ? ', ended ' + clock(i.b) : ''));
        });
        // Lime is a real event: one dot for each feedback. The page holds only the newest ones (RF_LIMIT), so a full list says
        // where it begins. The playback has the feedback of its own 24 hours
        const old = E.then && safe(() => mt.play.data, null), read = old ? Array.isArray(old.journeys) : safe(() => rf.loaded && !rf.failed, false);
        const all = !read ? [] : old ? safe(() => maintenancePlayback.journeyTimes(old, from, now), []) : safe(() => Array.from(rf.traces.values()).map((t) => Date.parse(t.received_at)), []);
        const dots = all.filter((t) => t >= from && t <= now), full = !old && dots.length > 0 && dots.length === all.length && all.length >= safe(() => RF_LIMIT, Infinity), part = 'newest ' + dots.length + ' feedback';
        dots.forEach((t) => out.push('<i class="rm-dot" style="left:' + at(t).toFixed(3) + '%"></i>'));
        // the stretch with nothing in it says so once, in words
        const none = parts.filter((p) => p.k === 'none').sort((x, y) => y.b - y.a - (x.b - x.a))[0];
        if (none) {
            const last = none.b >= now - 1000, texts = !line ? ['Not known: the checks could not be read', 'Not known'] : none.a > from + 1000 ? ['Nothing recorded from ' + clock(none.a) + ' to ' + clock(none.b), 'Nothing recorded'] : last ? ['Nothing recorded in these 24 hours', 'Nothing recorded'] : ['Recorded since ' + clock(none.b)];
            const x = Math.max(px(none.a), 0), text = texts.find((t) => free(x, x + wide(t, 400, 13)));
            if (text) { taken.push([x, x + wide(text, 400, 13)]); out.push('<span class="rm-say" style="left:' + ((x / W) * 100).toFixed(3) + '%">' + esc(text) + '</span>'); }
            said.unshift(texts[0]);
        }
        const gap = parts[parts.length - 1];
        if (line && gap && gap.k === 'none' && gap !== none && until < now) said.push('No check since ' + clock(until));
        if (full) { const x = px(Math.min(...dots)), w = wide(part, 400, 13), spot = [x, W - w].find((l) => free(l, l + w)); if (spot !== undefined) out.push('<span class="rm-say" style="left:' + ((spot / W) * 100).toFixed(3) + '%">' + part + '</span>'); }
        if (dots.length) said.push(full ? 'Only the ' + part + ', older ones are not drawn' : dots.length + ' feedback'); else if (!read) said.push('The feedback could not be read');
        write(box, out.join(''));
        const label = 'The last 24 hours. ' + said.join('. ') + '.';
        if (box.getAttribute('aria-label') !== label) box.setAttribute('aria-label', label);
        put(box, 'play', safe(() => mtTwinCanReplay() && mtHasGl(), false) ? '' : null);
    }
    // The rows of the feed. An open incident tells its fix in the dock and its time on the strip, so its row is only its name.
    // The checks of today say which one is missing, in the sentence the product has for it
    function paintFeed() {
        const gaps = missing(), named = (why) => gaps.filter((m) => (m.why === 'not-set-up') === why).map((m) => safe(() => maintenanceVerdict.NAME[m.step], m.step)), rest = [named(false).join(' and ') + ' could not be checked', named(true).join(' and ') + ' is not set up'].filter((t) => !t.startsWith(' ')).join('. ');
        qa('#mt-feed-list .mt-row').forEach((el) => {
            const tx = q('.mt-row-tx', el), at = q('time', el);
            if (!tx) return;
            const sum = /^(\d+) of (\d+) checks passed$/.exec((q('b', tx) || {}).textContent || ''), own = el.dataset.kind === 'bad' && el.dataset.inc && at, told = own && E.since.has(String(el.dataset.inc));
            const less = sum && !el.dataset.inc && at && /could not be checked[.]?$/.test(tx.textContent.trim()) && gaps.length === sum[2] - sum[1];
            put(tx, 'when', less ? at.textContent + '. ' + rest : own && !told ? 'Since ' + at.textContent : null);
            put(tx, 'only', told ? '' : null);
            // "(2 checks in a row)" stands under "What was found"
            put(tx, 'name', told && q('.mt-known .mt-flag', E.dock) ? q('b', tx).textContent.replace(/\s*\([^)]*\)\s*$/, '') : null);
        });
    }

    // The lower edge of the window cuts no line. A row of the feed that would be cut waits behind the product's own
    // "See all". The five steps stand in the first window completely, or they begin right below it
    function foldSteps() {
        const steps = q('#mt-steps'), rows = qa('#mt-feed-list .mt-row'), edge = innerHeight - 8, y = (el) => el.getBoundingClientRect().top + scrollY;
        E.under.style.minHeight = '';
        rows.forEach((el) => { put(el, 'later', null); el.style.marginTop = ''; });
        const all = q('#mt-feed-all'), wide = E.mode !== 'phone', open = safe(() => mi.feedAll, false), at = wide ? rows.findIndex((el) => y(el) < innerHeight && y(el) + el.offsetHeight > edge) : -1, cut = open ? -1 : at;
        if (all) put(all, 'more', cut > 0 ? '' : null);
        // the whole list is open: the row at the edge begins right below it
        if (open && at > 0) rows[at].style.marginTop = innerHeight - y(rows[at]) + 4 + 'px';
        if (cut > 0) rows.slice(cut).forEach((el) => put(el, 'later', ''));
        if (!wide || !steps) return;
        const top = y(E.under), end = top + E.under.offsetHeight;
        if (end < innerHeight && end + steps.offsetHeight + 16 > innerHeight) E.under.style.minHeight = innerHeight - top + 'px';
    }

    // The menu beside the page ends after a whole line too. An arrow at its foot says that it goes on
    function fitMenu() {
        const menu = q('#admin-sidebar');
        if (!menu) return;
        menu.style.maxHeight = '';
        put(menu, 'more', null);
        if (innerWidth <= 1024 || menu.scrollHeight <= menu.clientHeight + 1) return;
        const top = menu.getBoundingClientRect().top - menu.scrollTop, room = menu.clientHeight - 28;
        const ends = qa('.nav-item, .nav-group-toggle', menu).filter((el) => el.offsetParent).map((el) => el.getBoundingClientRect().bottom - top).filter((v) => v <= room);
        if (!ends.length) return;
        put(menu, 'more', '');
        menu.style.maxHeight = Math.ceil(Math.max(...ends)) + 28 + 'px';
    }

    // the playback of the product needs its 3D view
    const mtHasGl = () => { if (E.gl === undefined) E.gl = safe(() => mtHasWebGL(), false); return E.gl; };

    // A saved moment: the states that the product paints for it, for the list of the phone. The 3D view reads the same moment
    // itself. null while the page shows now
    function saved() {
        const p = safe(() => mt.play, null);
        if (!p || !p.data || !Number.isFinite(p.t)) return null;
        if (E.then && E.then.data === p.data && E.then.t === p.t) return E.then;
        const m = safe(() => maintenancePlayback.model(p.data, p.t, { tones: typeof mtIncidentTones === 'function' ? mtIncidentTones : null }), null);
        if (!m) return null;
        const none = { back: new Set(), old: new Set(), late: {} }, parts = Object.fromEntries(Object.keys(m.nodes).map((id) => [id, stateOf(id, m.nodes[id], none)])), wall = m.twin.parts.tree;
        // the wall has its saved words in the 3D part of the model only: "Not recorded then", "No screen seen yet"
        if (wall && wall.s === 'off' && !/^not monitored/i.test(wall.sub)) parts.tree = ['unknown', wall.sub];
        return { data: p.data, t: p.t, parts };
    }

    // ---- the 3D view in the place of the drawing, and the playback of the product in the strip ------------------------
    function paintTwin(three) {
        const twin = safe(() => mt.twin, null), box = q('.mt-play'), large = q('#mt-twin-large'), foot = q('.mt-twin-foot');
        // A past moment: a dashed frame around the room and a plain sentence in the place of the answer, so nobody reads it as
        // now. Without a saved moment the picture is of now, and the line says why
        const p = three ? safe(() => mt.play, null) : null;
        if (p) {
            const t = E.then && E.then.t, why = ((q('.mt-play-say') || {}).textContent || '').trim();
            const text = t ? 'You are looking at ' + (Date.now() - t > DAY - HOUR ? safe(() => mtPlayClock(t), clock(t)) : clock(t)) : why && !/^Loading/.test(why) ? why : 'Reading the saved moments';
            if (q('b', E.past).textContent !== text) q('b', E.past).textContent = text;
        } else if (!E.asks) E.want = null;
        E.past.hidden = !p;
        if (three && twin) {
            const keep = [q('.mt-tagline', E.text), q('.mt-title h2', E.text), q('#mt-band .mt-band-ic'), q('#mt-band .mt-band-text'), q('#mt-band-act'), foot, E.past, E.facts, E.also, E.acts, q('.mt-play-inc')].filter((el) => el && el.offsetParent && E.room.contains(el) && !E.dock.contains(el));
            safe(() => twin.setAvoid(keep));
            // The 3D view paints the same states as the names here, "Working again" too. At a saved moment it drops these signs
            // and paints the moment itself, so all of them are sent each time, and the camera leaves the fault of today
            Object.keys(E.state).forEach((id) => safe(() => twin.setSign(id, E.state[id])));
            const near = (!E.then && E.focus) || '';
            if (E.near !== near) { E.near = near; safe(() => twin.focus(near || null)); }
            // which names the camera shows is known when it has arrived
            if (!E.seen) { E.seen = true; safe(() => twin.onView(E.again)); }
            const shown = new Set(qa('#mt-twin .lab[data-part]:not([hidden], .is-out)').map((el) => safe(() => MT_TWIN_PART[el.dataset.part], '') || 'tablets'));
            miss('far', notFine().filter((id) => !shown.has(id)));
        } else E.near = undefined;
        if (box && large && foot) { const home = large.open ? foot : E.strip; if (box.parentElement !== home) move(() => home.append(box)); }
    }

    // ---- the server PC: the readings that the page shows on its map --------------------------------------------------
    // One high reading is no fault: how high and how long is decided by the detectors and by the disk check of the product,
    // with the limits that a System Admin set. So the sign comes from them and never from the number
    function paintPc() {
        const NAME = { cpu: 'CPU', mem: 'Memory', gpu: 'GPU', disk: 'Disk' }, KEY = { cpu: 'cpu', memory: 'mem', gpu: 'gpu' }, sign = {};
        const flag = (k, bad) => { if (k && sign[k] !== 'fault') sign[k] = bad ? 'fault' : 'look'; };
        const disk = safe(() => mt.health.find((c) => c.key === 'disk').status, '');
        if (['warn', 'down'].includes(disk)) flag('disk', disk === 'down');
        safe(() => miOpen(), []).forEach((i) => { if (!i.test && !over(i) && safe(() => MI_PC.includes(i.detector), false)) flag(i.detector === 'disk' ? 'disk' : KEY[i.subject], i.severity === 'critical'); });
        write(q('.rm-pc-row', E.pc), Object.keys(NAME).map((k) => {
            const b = q('#mt-map .mt-hw[data-k="' + k + '"] b'), n = b ? parseInt(b.dataset.v || b.textContent, 10) : NaN, known = Number.isFinite(n), s = sign[k];
            return '<div' + (s ? ' data-mark="' + s + '"' : '') + '><dt>' + NAME[k] + '</dt><dd' + (known ? '' : ' data-none') + '>' + (known ? n + '%' : 'Not known') + '</dd>' +
                (known ? '<span class="rm-bar" aria-hidden="true"><u style="width:' + n + '%"></u></span>' : '<span class="rm-bar" data-none aria-hidden="true"></span>') + (s ? '<span class="rm-word" title="' + WORD[s] + '">' + mark(s) + WORD[s] + '</span>' : '') + '</div>';
        }).join(''));
    }

    // The colours of Style & Theme Settings come as a style with "important" on many texts. The look brings its own, so that
    // style rests. The product switches it on again after a change in <head> or of the mode: the watch puts it back to rest
    // before anything is drawn
    function hush() {
        const own = q('#dynamic-theme-styles');
        if (!own) return;
        if (own.media !== 'not all') own.media = 'not all';
        if (own === E.theme) return;
        E.theme = own;
        E.rest = E.rest || new MutationObserver(hush);
        E.rest.observe(own, { attributes: true, attributeFilter: ['media'] });
    }

    // The header has its state on every page, the room only once the Maintenance page was built by the product. That may be
    // long before or long after this script comes, so it looks at once and then at every change inside that page, until the
    // room stands. One step that fails is written to the console and stops no other step
    const step = (fn) => { try { return fn(); } catch (error) { console.error('room:', error); return undefined; } };
    function start() {
        const dot = q('#mt-status'), page = q('#maintenance-page');
        E.scene = document.createElement('div');
        step(hush);
        new MutationObserver(hush).observe(document.head, { childList: true });
        if (dot) new MutationObserver(() => step(paintStates)).observe(dot, { attributes: true, subtree: true, childList: true, characterData: true, attributeFilter: ['data-s', 'hidden'] });
        if (dot && q('#incidents-nav-badge')) new MutationObserver(() => step(paintStates)).observe(q('#incidents-nav-badge'), { attributes: true, attributeFilter: ['hidden'] });
        step(arrange);
        window.addEventListener('resize', () => arrange());
        // the shortcut is not printed in the field any more, so the field says it to the mouse
        const find = q('#nav-search'), menu = q('#admin-sidebar');
        if (find && !find.title) find.title = 'Ctrl K';
        if (menu) {
            step(fitMenu);
            menu.addEventListener('click', () => requestAnimationFrame(fitMenu));
            window.addEventListener('resize', fitMenu);
            new MutationObserver(fitMenu).observe(menu, { subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
        }
        step(paintStates);
        let watch = null;
        const look = () => {
            if (!step(build)) return;
            if (watch) watch.disconnect();
            step(paint);
        };
        watch = new MutationObserver(look);
        watch.observe(page || document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        look();
    }
    window.roomLook = { paint: () => paint(), isCut, E };
    start();
})();

// The look "room" on every page but Maintenance. The Dashboard gets a lower room over its board, with the numbers of its
// own tiles at the places they come from, and its counts per day become bars. The Hardware graph gets calm lines. This
// script asks the server nothing: a number the page does not have is left out, one it could not read says "Not known".
(() => {
    if (window.roomPages) return;
    const q = (sel, root) => (root || document).querySelector(sel), qa = (sel, root) => Array.from((root || document).querySelectorAll(sel));
    const make = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
    const put = (el, key, value) => { if (value === null || value === undefined || value === false) { if (key in el.dataset) delete el.dataset[key]; } else if (el.dataset[key] !== String(value)) el.dataset[key] = value; };
    const safe = (fn, other) => { try { const v = fn(); return v === undefined ? other : v; } catch { return other; } };
    const mark = (state) => '<i class="room-mark" data-mark="' + state + '" aria-hidden="true"></i>';
    const isDark = () => document.documentElement.dataset.theme === 'dark';
    const R = {};

    // ---- dark mode -------------------------------------------------------------------------------------------------
    // The dark colours of the product are built by its own script when dark mode is switched on. A page that only got the
    // attribute has light boxes with pale text, so the product is asked to do its part first
    const darkStyles = () => { if (isDark() && !q('#admin-dark-styles')) safe(() => adminApplyScheme('dark')); };

    // ---- the room over the board ------------------------------------------------------------------------------------
    const FACTS = [['tablets', 'today'], ['tablets', 'online'], ['pc', 'cpu'], ['pc', 'memory'], ['pc', 'gpu'], ['pc', 'disk'], ['tree', 'leaves'], ['pledge', 'pledges']];
    const PAGES = { today: 'feedback-data', cpu: 'hardware', memory: 'hardware', gpu: 'hardware', disk: 'hardware', leaves: 'digital-tree', pledges: 'pledgeboard' };

    function build() {
        const page = q('#dashboard-page'), head = page && q('.wg-header', page), answer = q('#wg-answer');
        if (R.room || !head || !answer || !q('#wg-board') || typeof roomScene !== 'object') return;
        R.room = make('<section class="pg-room is-first" id="pg-room" aria-label="The centre now"><div class="pg-scene" aria-hidden="true"></div><span class="rm-sign" aria-hidden="true" hidden>' + mark('fault') + '</span><div class="pg-facts" role="group" aria-label="Numbers of the tiles below"></div></section>');
        [R.scene, R.sign, R.facts] = Array.from(R.room.children);
        R.scene.innerHTML = safe(() => roomScene.svg(), '');
        page.prepend(R.room);
        R.scene.before(head, answer);
        answer.prepend(make(mark('unknown')));
        R.facts.innerHTML = ['tablets', 'pc', 'tree', 'pledge'].map((at) => '<div class="pg-spot" data-at="' + at + '">' + FACTS.filter((f) => f[0] === at).map((f) => '<a href="#" data-fact="' + f[1] + '" hidden></a>').join('') + '</div>').join('');
        R.facts.addEventListener('click', (event) => {
            const a = event.target.closest('a');
            if (!a) return;
            event.preventDefault();
            if (a.dataset.fact === 'online') showHealthTablets(); else showPage(PAGES[a.dataset.fact]);
        });
        const again = () => { cancelAnimationFrame(R.frame); R.frame = requestAnimationFrame(paint); };
        const see = { attributes: true, subtree: true, childList: true, characterData: true, attributeFilter: ['data-s', 'data-mark', 'data-count', 'hidden', 'class'] };
        const watch = new MutationObserver(again);
        [answer, q('#mt-status'), q('#dashboard-updated')].forEach((el) => el && watch.observe(el, see));
        watch.observe(page, { attributes: true, attributeFilter: ['class'] });
        new MutationObserver(() => { dress(q('#wg-board')); again(); }).observe(q('#wg-board'), { childList: true, subtree: true });
        new MutationObserver(() => dress(q('#wg-tiles'))).observe(q('#wg-tiles'), { childList: true });
        new ResizeObserver(again).observe(R.room);
        // the minute check of the header knows how many tablets report. It tells the Dashboard, and this listens too
        const tell = safe(() => dashboardWidgets.signOff);
        if (tell) dashboardWidgets.signOff = (said) => { R.said = said; R.saidAt = Date.now(); tell(said); again(); };
        // the numbers stand still when they arrive
        safe(() => { dashboardWidgets.countUp = () => {}; });
        dress(q('#wg-board'));
        paint();
    }

    // The part the answer is about and how bad it is there, by the rules of Maintenance (mtIncidentTones): a fault of one
    // function, such as the questions, only asks for a look at its part. The page does not know the part: null, and no sign
    function trouble() {
        const answer = q('#wg-answer'), s = answer.dataset.s, id = (q('button', answer) || { dataset: {} }).dataset.incident;
        if (s !== 'fault' && s !== 'warn') return null;
        const inc = id && [...safe(() => incidentsList, []), ...safe(() => incidentsQuickData.open, [])].find((i) => i && String(i.id) === id), at = inc ? safe(() => miPartOf(inc), null) : null;
        const own = at && { at, s: inc.severity === 'critical' && safe(() => miPartDown(inc), null) ? 'fault' : 'look' };
        // a kiosk server that its own tile shows stopped is a fault on Maintenance too
        return (!own || own.s !== 'fault') && s === 'fault' && q('#wg-board .wg[data-type="kiosk"] .wg-dot.is-down') ? { at: 'kiosk', s: 'fault' } : own;
    }
    // what loads nothing while this part is down: the walk of the product, from the two parts Maintenance starts it at
    const lostBy = (bad) => (bad && bad.s === 'fault' && ['kiosk', 'database'].includes(bad.at) ? ['tree', 'pledge', 'archive'].filter((id) => safe(() => maintenanceDependencies.walk({ [bad.at]: 'down' })[id].state === 'expected', false)) : []);
    // The AI part and its line, in every picture by the one rule of Maintenance: not there while the AI is off, or while the
    // page has not asked yet
    function paintAi(root) {
        const gone = safe(() => !mt.health || !!maintenanceVerdict.nodes(mt.failed ? null : mt.overview, mt.health).ai.gone, true);
        qa('.rs-part[data-part="ai"], .rs-rail[data-e="ia"]', root).forEach((el) => el.toggleAttribute('hidden', gone));
    }
    const MARK = { ok: 'ok', warn: 'look', fault: 'fault' };
    function paint() {
        if (!R.room || !R.room.offsetParent) return;
        const answer = q('#wg-answer'), s = answer.dataset.s, dot = (q('#mt-status') || { dataset: {} }).dataset.mark;
        // "calm" is more than one state: a check that still runs, a kiosk that is closed, or nothing known
        put(answer, 'mark', MARK[s] || (/^Checking/.test(q('strong', answer).textContent) ? 'check' : dot === 'closed' ? 'closed' : 'unknown'));
        put(answer.firstElementChild, 'mark', answer.dataset.mark);
        const bad = trouble(), lost = lostBy(bad), expect = Object.fromEntries(lost.map((id) => [id, 'expect'])), quiet = silent();
        const tablets = quiet ? null : tabletsOnline(), list = safe(() => mt.health.find((c) => c.key === 'tablets').detail.devices.length, null), none = tablets === null || (tablets === undefined && list === null);
        qa('.rs-part', R.scene).forEach((el) => {
            const id = el.dataset.part;
            el.classList.toggle('is-dark', (!!bad && bad.s === 'fault' && id === bad.at) || lost.includes(id));
            el.classList.toggle('is-dim', !!bad && id !== bad.at);
            if (id !== 'tablets') return;
            put(el, 'online', Math.min(3, tablets || 0));
            // a stand for each tablet the page knows: the list of the health check, else the ones that report. A dark third
            // stand beside "2 tablets online" would claim a silent tablet that nobody knows about
            put(el, 'known', list === null && !tablets ? null : Math.max(list || 0, tablets || 0));
            // not known is no dark tablet: only a dashed outline
            put(el, 'blank', none ? '' : null);
        });
        qa('.rs-rail', R.scene).forEach((el) => {
            const edge = safe(() => maintenanceDependencies.EDGES.find((e) => e.key === el.dataset.e), null);
            // the rule of the Maintenance room: only the lines of the broken part itself are cut, its neighbours still send
            el.classList.toggle('is-cut', !!edge && !!bad && safe(() => roomLook.isCut(edge, expect, bad.at), false));
            el.classList.toggle('is-dim', !!bad);
        });
        paintAi(R.scene);
        R.bad = bad && bad.at;
        if (bad) q('.room-mark', R.sign).dataset.mark = bad.s;
        paintFacts(tablets, quiet);
        place();
        if (R.room.classList.contains('is-first')) requestAnimationFrame(() => requestAnimationFrame(() => R.room.classList.remove('is-first')));
    }

    // ---- the numbers in the room: read from the tiles, so both always say the same ------------------------------------
    const tile = (type) => q('#wg-board .wg[data-type="' + type + '"]');
    // undefined: the page does not have the number. null: it could not be read
    const unread = (type) => { const el = tile(type); return el && q('.wg-state.is-error', el) ? null : undefined; };
    // a tile that keeps its last numbers says from when they are. The room is about now, so there they are not known
    const old = (el) => !!q('.wg-tag[title^="The newest numbers could not"]', el);
    // The server does not answer: the check of the header got nothing, or the board could not read what is open
    function silent() {
        const said = R.said || { text: '' };
        return safe(() => mt.failed && !!mt.overview, false) || (said.s === 'off' && /the server did not answer/.test(said.text)) || /(incidents and the alerts|newer ones) could not be read/.test(q('#wg-answer').textContent);
    }
    function today(type) {
        const el = tile(type), n = el && q('.wg-value[data-count]', el);
        return n ? (old(el) ? null : Number(n.dataset.count)) : unread(type);
    }
    // the last bar of a tile, when its day is today
    function lastDay(type, word) {
        const now = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'Asia/Singapore' });
        for (const from of [type, 'daily']) {
            const el = tile(from), all = el ? qa('.wg-bars > div[data-tip]', el) : [], [text, day = ''] = all.length ? all[all.length - 1].dataset.tip.split('|') : [''];
            const m = new RegExp('([\\d,]+) ' + word).exec(text);
            if (m && day.endsWith(now)) return old(el) ? null : Number(m[1].replace(/,/g, ''));
        }
        return unread(type);
    }
    // null: a check that could not be read, or one that is older than three of the header's minutes. That is never 0
    function tabletsOnline() {
        const o = safe(() => mt.overview, null), fresh = (at) => Date.now() - at < 180000;
        if (o) {
            const t = fresh(mt.stateReadAt) && o.readiness && o.lastRun && o.readiness.runAt === o.lastRun.at ? o.readiness.tablets : null;
            return t && t.state !== 'unknown' && Number.isFinite(t.online) ? t.online : null;
        }
        // Maintenance was not opened yet: then only the sentence of the header knows them
        const words = R.said ? R.said.text + ' ' + R.said.sub : '', m = /(\d+) tablets? (?:is|are) online/.exec(words) || (/no tablet (?:is reporting|has reported)|a tablet last reported/i.test(words) ? [0, 0] : null);
        return !R.said ? undefined : m && fresh(R.saidAt) ? Number(m[1]) : null;
    }
    function reading(key) {
        const el = tile('hardware'), num = el && q('.hw-key-' + key + ' .wg-hw-num', el);
        if (num) return { v: q('.wg-hw-none', num) || old(el) ? null : parseInt(num.textContent, 10), s: num.parentElement.dataset.s };
        return { v: unread('hardware') };
    }
    function paintFacts(tablets, quiet) {
        const many = (n, one, more) => (n === 1 ? one : more), NAME = { cpu: 'CPU', memory: 'Memory', gpu: 'GPU', disk: 'Disk' };
        const none = (name) => name + ': <b data-none>not known</b>', value = (n, unit) => '<b>' + n.toLocaleString() + (unit || '') + '</b>';
        const show = (key, n, name, html) => {
            const a = q('[data-fact="' + key + '"]', R.facts), text = n === undefined ? '' : n === null ? none(name) : html(n);
            a.hidden = !text;
            if (a.rmHtml !== text) { a.rmHtml = text; a.innerHTML = text; }
        };
        const now = (n) => (quiet ? null : n), read = Object.keys(NAME).map((k) => { const r = reading(k); return { k, v: now(r.v), s: r.s }; }), all = read.every((r) => r.v === null);
        show('today', now(today('today')), 'Sign offs', (n) => value(n) + ' ' + many(n, 'sign off', 'sign offs') + ' today');
        show('online', tablets, mark('unknown') + ' Tablets', (n) => value(n) + ' ' + many(n, 'tablet', 'tablets') + ' online');
        // nothing known of the PC is one line, not four
        read.forEach((r, i) => show(r.k, all && i ? undefined : r.v, all ? Object.values(NAME).join(', ') : NAME[r.k], (n) => NAME[r.k] + ' ' + (r.s === 'warn' ? mark('look') : r.s === 'down' ? mark('fault') : '') + value(n, '%')));
        put(R.facts, 'none', all ? '' : null);
        show('leaves', now(lastDay('leaves', 'lea(?:f|ves)')), 'Leaves', (n) => value(n) + ' new ' + many(n, 'leaf', 'leaves') + ' today');
        show('pledges', now(lastDay('pledges', 'pledges?')), 'Pledges', (n) => value(n) + ' ' + many(n, 'pledge', 'pledges') + ' today');
    }

    // too little room beside a long answer: the picture goes under it, as on a phone
    function place() {
        const w = R.room.clientWidth, text = q('#wg-answer > div'), key = [w, text.textContent, R.bad, q('#wg-head-actions').childElementCount].join('|');
        if (!w) return;
        if (R.key !== key) {
            const cam = (w >= 900 && camera(w, true)) || camera(w, false);
            if (!cam) return;
            Object.assign(R, { key, cam });
        }
        const cam = R.cam, h = R.scene.clientHeight, wide = 'wide' in R.room.dataset;
        q('.rs-cam', R.scene).style.transform = 'translate(' + cam.x.toFixed(1) + 'px,' + cam.y.toFixed(1) + 'px) scale(' + cam.k.toFixed(4) + ')';
        const box = (id) => roomScene.box(cam, id), move = (at, x, y) => { q('[data-at="' + at + '"]', R.facts).style.transform = wide ? 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)' : ''; };
        const t = box('tablets'), pc = box('pc'), tree = box('tree'), pledge = box('pledge');
        move('tablets', Math.max(32, t.x - 148), t.y + t.h - 60);
        move('pc', pc.x, h - 34);
        move('tree', tree.x + tree.w + 16, tree.y + tree.h / 2 - 6);
        move('pledge', pledge.x + pledge.w + 16, pledge.y + pledge.h / 2 - 24);
        const sign = R.bad ? safe(() => roomScene.sign(cam, R.bad), null) : null;
        R.sign.hidden = !sign;
        if (sign) R.sign.style.transform = 'translate(' + Math.round(sign.x) + 'px,' + Math.round(sign.y + R.scene.offsetTop) + 'px)';
    }

    // the camera keeps out of the answer and leaves air at both sides for the numbers. On a narrow page they stand under it
    function camera(w, wide) {
        put(R.room, 'wide', wide ? '' : null);
        const h = R.scene.clientHeight, room = R.room.getBoundingClientRect(), l = wide ? 176 : 0, r = wide ? 172 : 0, range = document.createRange(), text = q('#wg-answer > div');
        if (!h) return null;
        range.selectNodeContents(text);
        const to = (box, right = box.right, left = room.left) => ({ l: left - room.left - l, t: 0, r: right - room.left - l, b: box.bottom - room.top });
        const next = q('#wg-answer .ui-btn'), acts = q('#wg-head-actions').getBoundingClientRect();
        const keepOut = wide ? [to(text.getBoundingClientRect(), Math.max(...Array.from(range.getClientRects(), (b) => b.right), room.left)), to(next.getBoundingClientRect()), to(acts, room.right, acts.left)] : null;
        const fit = () => { const cam = safe(() => roomScene.fit({ w: w - l - r, h: h - (wide ? 34 : 0), keepOut, sizes: null }), null); if (cam) cam.x += l; return cam; };
        // the words beside the tablets (148 px, two lines) need free ground too, so a long answer moves the picture further
        const free = (cam) => { const t = roomScene.box(cam, 'tablets'); return keepOut.slice(0, 2).every((b) => !b.r || t.y + t.h - 60 > b.b || t.x - 160 > b.r + l); };
        let cam = fit();
        if (wide && cam && !free(cam)) { keepOut.slice(0, 2).forEach((b) => { if (b.r) b.r += 160; }); cam = fit(); }
        return !cam || (wide && (cam.k < 0.36 || !free(cam))) ? null : cam;
    }

    // ---- Hardware: the dark band of the centre holds the readings themselves -------------------------------------------
    // The name of the page, its live line, the open incident and the buttons of the parts are moved into it, not copied
    function buildBand() {
        const page = q('#hardware-page'), head = page && q('.ui-page-header', page), keys = page && q('.hw-keys', page), main = page && q('.hw-main', page);
        if (R.band || !head || !keys || !main) return;
        const band = R.band = make('<section class="pg-room pg-band" aria-label="The server PC now"></section>'), live = q('#hardware-live-note'), note = q('#hardware-incidents-note');
        page.prepend(band);
        band.append(head, ...(note ? [note] : []), keys);
        if (live) head.firstElementChild.append(live);
        qa('.hw-key:not(.hw-key-all) .hw-key-side', keys).forEach((el) => el.after(make('<span class="pg-meter" aria-hidden="true"><i></i></span>')));
        // the controls of the graph in one row, and what it shows in one line under them
        const bar = q('.hw-toolbar', main), table = q('#hardware-table-btn'), words = q('.ui-card-header', main), says = q('#hardware-series-note'), line = make('<div class="pg-line"></div>');
        if (bar && table && words && says) { bar.append(table); bar.after(line); line.append(words.firstElementChild, says); words.hidden = true; }
        // "Last" belongs to the ranges, also when the row breaks
        const word = q('#hardware-range-word'), ranges = q('#hardware-range-wrap');
        if (word && ranges) { const row = make('<div class="pg-last"></div>'); word.before(row); row.append(word, ranges); }
        const again = () => { cancelAnimationFrame(R.bandFrame); R.bandFrame = requestAnimationFrame(paintBand); };
        new MutationObserver(again).observe(keys, { childList: true, characterData: true, subtree: true });
        const mode = q('#hardware-mode');
        if (mode) new MutationObserver(again).observe(mode, { attributes: true, subtree: true, attributeFilter: ['aria-pressed'] });
        paintBand();
        // the parts stand above the graph now, and the marked button says already that every part is on it
        const own = window.hardwarePartWords;
        if (typeof own !== 'function') return;
        window.hardwarePartWords = () => {
            own();
            const el = q('#hardware-main-text');
            if (el) el.textContent = el.textContent.replace(/ ?Click a part on the left to see it on its own\./, '').replace(/^Every part on one graph\.$/, '').replace('a part on the left', 'a part above');
        };
        window.hardwarePartWords();
    }
    function paintBand() {
        const ahead = !!q('#hardware-mode [data-mode="forecast"][aria-pressed="true"]');
        qa('.hw-key', R.band).forEach((el) => {
            const bar = q('.pg-meter', el), side = q('.hw-key-side', el), n = bar ? parseInt(q('.hw-key-value', el).textContent, 10) : NaN;
            // that there is no forecast is said where somebody asks for one
            put(side, 'none', !ahead && /^(no forecast line|forecast not ready)$/.test(side.textContent) ? '' : null);
            if (!bar) return;
            put(bar, 'none', Number.isFinite(n) ? null : '');
            bar.firstElementChild.style.width = (Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0) + '%';
        });
    }

    // ---- the charts of the board: a count per day is a bar from zero, everything else a straight line -----------------
    const DAYS = ['today', 'month', 'trends'];
    function dress(root) {
        qa('.wg-chart', root).forEach((chart) => {
            if (chart.rmDone) return;
            chart.rmDone = true;
            const type = chart.closest('[data-type]')?.dataset.type, vals = chart.dataset.vals ? chart.dataset.vals.split(',').map(Number) : [];
            if (DAYS.includes(type) && vals.length > 1) return days(chart, vals);
            qa('.wg-stroke', chart).forEach((path) => {
                // only the points stay of each curve: M x y C a b c d x y
                const n = path.getAttribute('d').match(/-?[\d.]+/g).map(Number), pts = [n.slice(0, 2)];
                if (!/C/.test(path.getAttribute('d'))) return;
                for (let i = 2; i + 5 < n.length; i += 6) pts.push(n.slice(i + 4, i + 6));
                path.setAttribute('d', 'M' + pts.map((p) => p.join(' ')).join(' L'));
            });
        });
        // the ring of the breakdown becomes one bar with the same two parts
        qa('.wg-rings', root).forEach((ring) => {
            if (q('.pg-share', ring)) return;
            const arc = q('.wg-ring-fg', ring), share = arc ? 100 - (Number(arc.getAttribute('stroke-dashoffset')) / Number(arc.getAttribute('stroke-dasharray'))) * 100 : 0;
            ring.append(make('<span class="pg-share" aria-hidden="true"' + (arc ? '' : ' data-none') + '><i style="width:' + share.toFixed(1) + '%"></i></span>'));
        });
    }
    function days(chart, vals) {
        const n = vals.length, high = Math.max(...vals), at = (v) => ((v / (high || 1)) * 90).toFixed(2) + '%';
        chart.classList.add('pg-days');
        chart.classList.toggle('is-year', n > 62);
        chart.closest('.wg-body').style.setProperty('--n', n);
        qa('svg', chart).forEach((el) => el.remove());
        chart.insertAdjacentHTML('afterbegin', vals.map((v, i) => '<i class="pg-bar' + (i === n - 1 ? ' is-last' : '') + '" style="--x:' + ((i / (n - 1)) * 100).toFixed(2) + '%;height:' + at(v) + '"></i>').join(''));
        const plot = chart.closest('.wg-plot'), xs = q('.wg-xs', chart.closest('.wg-body'));
        if (xs && xs.children.length === n) xs.classList.add('pg-each');
        // the days stand over the bars: the lower edge of a large tile is often under the edge of the window
        if (xs && plot) { xs.classList.add('pg-over'); plot.before(xs); }
        if (!plot || !high) return;
        // one quiet line for the highest day, and the last number over its own bar
        plot.insertAdjacentHTML('afterbegin', '<i class="pg-top" style="height:' + at(high) + '"><span>Highest day ' + high.toLocaleString() + '</span></i>');
        const last = q('.wg-last', chart);
        if (last) last.style.cssText = 'top:auto;bottom:calc(2% + ' + at(vals[n - 1]) + ')';
    }

    // ---- the graphs of Hardware and Feedback Reports ------------------------------------------------------------------
    const PART = { light: { cpu: '#1f6fd0', memory: '#0f8a71', gpu: '#a0408f', disk: '#33463d' }, dark: { cpu: '#6ba6ff', memory: '#3cc9a7', gpu: '#d58bc9', disk: '#c3d2c9' } };
    const ink = () => (isDark() ? { text: '#e9f1ec', muted: '#a6b8ae', grid: 'rgba(163, 181, 170, 0.2)', card: '#0a1511', count: '#c4ee83' } : { text: '#16271f', muted: '#50625a', grid: 'rgba(22, 39, 31, 0.12)', card: '#f6f8f4', count: '#10392d' });
    const font = (weight = 400) => weight + ' 12px ' + getComputedStyle(document.body).fontFamily;
    const lastOf = (set) => { const d = (set && set.data) || []; for (let i = d.length - 1; i >= 0; i--) if (d[i] && Number.isFinite(d[i].y)) return d[i]; return null; };
    function hardware() {
        if (typeof hardwareGuidePlugin !== 'object') return;
        const calm = (chart) => {
            // the product may still be drawing its lines in. That movement would carry every point back to its old place after
            // our change, outside of the graph, so it ends first
            chart.stop();
            const o = chart.options, c = ink();
            chart.data.datasets.forEach((d) => { d.tension = 0; if (!d.isBand) { d.borderWidth = 2; d.pointHoverBorderColor = c.card; } });
            o.scales.x.ticks.font = o.scales.y.ticks.font = { size: 12 };
            o.scales.x.border.color = c.grid;
            o.scales.y.ticks.stepSize = 50;
            o.layout.padding.right = chart.$hardwareKey === 'all' ? 84 : 4;
        };
        const paintAll = () => {
            Object.assign(HARDWARE_COLORS, PART[isDark() ? 'dark' : 'light']);
            Object.values(hardwareCharts).forEach(calm);
        };
        // the range is the marked word over the graph, so the line under it does not say it again
        const shorter = () => { const el = q('#hardware-series-note'); if (el) el.textContent = el.textContent.replace(/^(Averages per [^,.]+), last (?:hour|1 hour|6 hours|24 hours|7 days|30 days)$/, '$1'); };
        shorter();
        const config = window.hardwareChartConfig, render = window.renderHardwareSeries;
        // the product has a fixed grey for the disk in dark mode; the line takes the colour of its square beside the name
        const colour = (key) => PART[isDark() ? 'dark' : 'light'][key], own = window.hardwarePaint;
        window.hardwarePaint = (sets, key) => { own(sets, key); sets.slice(0, 2).forEach((d) => { d.borderColor = d.pointHoverBackgroundColor = colour(key); }); sets.slice(2).forEach((d) => { d.backgroundColor = colour(key) + '1f'; }); };
        window.hardwareTheme = ink;
        window.hardwareChartConfig = (key) => { Object.assign(HARDWARE_COLORS, PART[isDark() ? 'dark' : 'light']); return config(key); };
        window.renderHardwareSeries = (data) => {
            paintAll();
            render(data);
            shorter();
        };
        // Where nothing was measured the lines of the graph stop and its foot is dashed, like the hours without a record on
        // Maintenance. The two alert lines are thin and say their number once
        hardwareGuidePlugin.beforeDatasetsDraw = (chart) => {
            const { ctx, chartArea: a, scales } = chart, c = ink();
            if (!a || !scales.x || !scales.y) return;
            const legend = q('#hardware-page .hw-legend'), why = legend && q('.hw-legend-gap', legend), words = why ? why.parentElement.textContent.trim() : 'No samples';
            let told = false;
            ctx.save();
            (chart.$hardwareSpans || []).forEach(([from, to]) => {
                const l = Math.max(a.left, scales.x.getPixelForValue(from)), r = Math.min(a.right, scales.x.getPixelForValue(to)), y = Math.round(a.bottom) + 0.5;
                if (r - l < 3) return;
                ctx.fillStyle = c.card; ctx.fillRect(l, y - 2, r - l, 4);
                ctx.strokeStyle = c.muted; ctx.lineWidth = 1; ctx.setLineDash([5, 4]);
                ctx.beginPath(); ctx.moveTo(l, y); ctx.lineTo(r, y); ctx.stroke();
                ctx.font = font();
                if (told || r - l < ctx.measureText(words).width + 40) return;
                told = true;
                ctx.fillStyle = c.muted; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.fillText(words, (l + r) / 2, y - 10);
            });
            if (legend) put(legend, 'gap', told || !(chart.$hardwareSpans || []).length ? '' : null);
            ctx.font = font();
            ctx.textBaseline = 'middle';
            const lines = hardwareLinesFor(chart);
            // the two lines say their limit. The legend says it only when they are not drawn, because the parts have different ones
            if (legend) put(legend, 'told', lines.length > 1 ? '' : null);
            lines.forEach(([value, color, label]) => {
                const y = Math.round(scales.y.getPixelForValue(value)) + 0.5, w = ctx.measureText(label).width;
                ctx.globalAlpha = 0.6; ctx.strokeStyle = color; ctx.lineWidth = 1; ctx.setLineDash([4, 4]);
                ctx.beginPath(); ctx.moveTo(a.left + w + 14, y); ctx.lineTo(a.right, y); ctx.stroke();
                ctx.globalAlpha = 1; ctx.fillStyle = c.muted; ctx.textAlign = 'left';
                ctx.fillText(label, a.left + 6, y);
            });
            ctx.restore();
        };
        // the name of each line stands at its end, spread apart when they would touch. Its number stands in the band
        const ends = (chart) => {
            const { ctx, chartArea: a, scales } = chart, c = ink();
            if (!a || !scales.y) return;
            const all = HARDWARE_METRICS.map((key, i) => {
                const [own, ahead] = chart.data.datasets.slice(i * 4, i * 4 + 2), last = lastOf(own), end = lastOf(ahead) || last;
                return end && { key, y: Math.min(a.bottom - 6, Math.max(a.top + 6, scales.y.getPixelForValue(end.y))) };
            }).filter(Boolean).sort((p, r) => p.y - r.y);
            for (let i = 1; i < all.length; i++) all[i].y = Math.max(all[i].y, all[i - 1].y + 18);
            const over = all.length ? all[all.length - 1].y - (a.bottom - 6) : 0;
            if (over > 0) { all[all.length - 1].y -= over; for (let i = all.length - 2; i >= 0; i--) all[i].y = Math.min(all[i].y, all[i + 1].y - 18); }
            ctx.save();
            ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
            all.forEach(({ key, y }) => {
                const x = a.right + 10;
                ctx.fillStyle = colour(key); ctx.fillRect(x, y - 1, 10, 2.5);
                ctx.fillStyle = c.text; ctx.font = font(600); ctx.fillText(HARDWARE_NAMES[key], x + 16, y);
            });
            ctx.restore();
        };
        hardwareEndLabelPlugin.afterDatasetsDraw = ends;
        // graphs that were drawn before this script came
        R.graphs = () => {
            paintAll();
            Object.values(hardwareCharts).forEach((chart) => {
                const keys = chart.$hardwareKey === 'all' ? HARDWARE_METRICS : [chart.$hardwareKey], c = ink(), s = chart.options.scales;
                keys.forEach((key, i) => hardwarePaint(chart.data.datasets.slice(i * 4, i * 4 + 4), key));
                chart.$hardwareTheme = c;
                s.x.ticks.color = s.y.ticks.color = c.muted; s.y.grid.color = c.grid;
                chart.update('none');
            });
        };
        R.graphs();
    }
    function reports() {
        const own = window.createVisitorTrendsChart;
        if (typeof own !== 'function') return;
        const bars = () => {
            const chart = safe(() => visitorTrendsChart, null), c = ink();
            if (!chart) return;
            chart.stop();
            chart.config.type = 'bar';
            Object.assign(chart.data.datasets[0], { backgroundColor: c.count, borderWidth: 0, maxBarThickness: 40, categoryPercentage: 0.8, barPercentage: 0.75 });
            chart.options.plugins.legend.display = false;
            Object.assign(chart.options.scales.y.grid, { color: c.grid });
            chart.options.scales.y.ticks.maxTicksLimit = 3;
            ['x', 'y'].forEach((k) => { chart.options.scales[k].ticks.color = c.muted; chart.options.scales[k].ticks.font = { size: 12 }; });
            chart.update('none');
        };
        window.createVisitorTrendsChart = (labels, data) => { own(labels, data); bars(); };
        R.bars = bars;
        bars();
    }

    // ---- a grey pill of the product is more than one state: its word tells which --------------------------------------
    function pills() {
        qa('.page.active .ui-pill-muted').forEach((el) => {
            const text = el.textContent.trim();
            put(el, 'mark', !q('.ui-dot', el) ? null : /\boff\b|stopped|paused|disabled/i.test(text) ? 'off' : /closed/i.test(text) ? 'closed' : 'unknown');
        });
    }

    function start() {
        darkStyles();
        safe(hardware);
        safe(reports);
        build();
        safe(buildBand);
        pills();
        const main = q('.page-content');
        if (main) new MutationObserver(() => { cancelAnimationFrame(R.next); R.next = requestAnimationFrame(pills); }).observe(main, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
        window.addEventListener('admin-color-scheme', () => { if (R.graphs) safe(R.graphs); if (R.bars) safe(R.bars); });
        new MutationObserver(darkStyles).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
    window.roomPages = { R, paint };
    start();
})();
