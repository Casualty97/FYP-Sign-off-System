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
