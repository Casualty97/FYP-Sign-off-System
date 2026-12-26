// Owner: Role 3, Jun Kai.
// Draws the parts of the centre as small pictures, light and dark, and prints them as variables for look.css.
// node parts.js > parts.css     (also writes sheet.html to look at them)
const fs = require('fs');
const C = {
    light: { INK: '#18392b', BODY: '#e7eedb', DEEP: '#cddabd', FACE: '#10392d', LIME: '#c4ee83', LEAF: '#7cb342', OLD: '#1f5f2e', SOFT: '#8ea596', WHITE: '#fffefa', TRUNK: '#e9dcae', QUIET: '#9db892', QUIET2: '#bccdaa' },
    dark: { INK: '#c9dcc9', BODY: '#24332b', DEEP: '#33463b', FACE: '#0b241b', LIME: '#c4ee83', LEAF: '#8fcb4f', OLD: '#2f7d3f', SOFT: '#6f897a', WHITE: '#f1f4ee', TRUNK: '#e9dcae', QUIET: '#55705f', QUIET2: '#6f897a' }
};
let seed = 7;
const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
const n = (v) => String(Math.round(v * 10) / 10);
// a wide crown like the one on the wall: five round parts, filled with small leaves
function crown(cx, cy, k, c, dim) {
    seed = 7;
    const parts = [[-42, 5, 15], [-26, -3, 18], [-8, -10, 18], [12, -10, 18], [28, -3, 18], [43, 5, 14], [0, 3, 20], [-20, 4, 16], [22, 4, 16]], out = [];
    const inside = (x, y) => y < 13 && parts.some(([a, b, r]) => (x - a) ** 2 + ((y - b) * 1.25) ** 2 < r * r);
    for (let i = 0; out.length < 230 && i < 4000; i++) {
        const x = rnd() * 124 - 62, y = rnd() * 46 - 28;
        if (!inside(x, y)) continue;
        const pick = rnd(), col = dim ? (pick < 0.5 ? c.QUIET : c.QUIET2) : pick < 0.42 ? c.LEAF : pick < 0.72 ? c.LIME : pick < 0.9 ? '#4f9a45' : pick < 0.96 ? '#ffd27a' : '#9fd8ff';
        out.push(`<ellipse cx="${n(cx + x * k)}" cy="${n(cy + y * k)}" rx="${n(2.5 * k)}" ry="${n(1.35 * k)}" fill="${col}" transform="rotate(${Math.round(rnd() * 180)} ${n(cx + x * k)} ${n(cy + y * k)})"/>`);
    }
    return out.join('');
}
const trunk = (cx, cy, k, c, dim) => `<path d="M${n(cx - 2.6 * k)} ${n(cy + 27 * k)}Q${n(cx - 1.6 * k)} ${n(cy + 14 * k)} ${n(cx - 13 * k)} ${n(cy + 6 * k)}M${n(cx + 2.6 * k)} ${n(cy + 27 * k)}Q${n(cx + 1.6 * k)} ${n(cy + 14 * k)} ${n(cx + 14 * k)} ${n(cy + 6 * k)}M${n(cx)} ${n(cy + 27 * k)}V${n(cy + 2 * k)}M${n(cx - 8 * k)} ${n(cy + 29 * k)}Q${n(cx - 3 * k)} ${n(cy + 25 * k)} ${n(cx)} ${n(cy + 25 * k)}T${n(cx + 8 * k)} ${n(cy + 29 * k)}" fill="none" stroke="${dim ? c.SOFT : c.TRUNK}" stroke-width="${n(2.4 * k)}" stroke-linecap="round"/>`;
const svg = (w, h, inner) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}">${inner}</svg>`;
const S = (c, w = 2.5) => `stroke="${c.INK}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"`;
const tablet = (c, x, y, w, h) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="5" fill="${c.FACE}" ${S(c)}/>`;
const tower = (c, x, y, w, h, lamps) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="${c.BODY}" ${S(c)}/>` + [0, 1, 2].map((i) => { const yy = y + 7 + i * ((h - 10) / 3); return `<rect x="${x + 6}" y="${n(yy)}" width="${w - 12}" height="${n((h - 10) / 3 - 5)}" rx="2" fill="${c.DEEP}"/><circle cx="${x + w - 12}" cy="${n(yy + ((h - 10) / 3 - 5) / 2)}" r="2.4" fill="${lamps ? c.LEAF : c.SOFT}"/><path d="M${x + 10} ${n(yy + ((h - 10) / 3 - 5) / 2)}h${n(w * 0.36)}" stroke="${c.INK}" stroke-width="2" stroke-linecap="round"/>`; }).join('');
const P = {
    tablets: (c) => svg(120, 80, `<path d="M84 22h22a5 5 0 0 1 5 5v30a5 5 0 0 1-5 5H92" fill="${c.DEEP}" ${S(c)}/><path d="M46 62l-10 12h44l-10-12" fill="${c.BODY}" ${S(c)}/>` + tablet(c, 14, 8, 78, 54) +
        `<path d="M24 21h34M24 29h24" stroke="${c.WHITE}" stroke-width="4.4" stroke-linecap="round"/><rect x="22" y="42" width="62" height="11" rx="3" fill="${c.LIME}"/>`),
    admin: (c) => svg(120, 80, tower(c, 34, 6, 52, 68, true)),
    kiosk: (c) => svg(120, 80, tower(c, 14, 6, 44, 68, true) + `<rect x="66" y="16" width="46" height="34" rx="4" fill="${c.FACE}" ${S(c)}/><path d="M89 50v12M78 63h22" fill="none" ${S(c)}/>` + crown(89, 31, 0.36, c) + trunk(89, 31, 0.42, c)),
    kioskoff: (c) => svg(120, 80, tower(c, 14, 6, 44, 68, false) + `<rect x="66" y="16" width="46" height="34" rx="4" fill="${c.BODY}" ${S(c)} stroke-dasharray="5 5"/><path d="M89 50v12M78 63h22" fill="none" ${S(c)}/>`),
    database: (c) => svg(120, 80, `<path d="M30 16v48c0 6 13 10 30 10s30-4 30-10V16" fill="${c.BODY}" ${S(c)}/><path d="M30 32c0 6 13 10 30 10s30-4 30-10M30 48c0 6 13 10 30 10s30-4 30-10" fill="none" ${S(c)}/><ellipse cx="60" cy="16" rx="30" ry="10" fill="${c.LIME}" ${S(c)}/>`),
    email: (c) => svg(120, 80, `<rect x="22" y="14" width="76" height="52" rx="5" fill="${c.BODY}" ${S(c)}/><path d="M24 18l36 28 36-28M24 63l25-24M96 63L71 39" fill="none" ${S(c)}/>`),
    archive: (c) => svg(120, 80, `<path d="M28 30h64v38a5 5 0 0 1-5 5H33a5 5 0 0 1-5-5z" fill="${c.BODY}" ${S(c)}/><rect x="22" y="12" width="76" height="18" rx="4" fill="${c.DEEP}" ${S(c)}/><path d="M50 44h20" ${S(c, 4)}/>`),
    ai: (c) => svg(120, 80, `<path d="M46 6v8M60 6v8M74 6v8M46 66v8M60 66v8M74 66v8M26 26h8M26 40h8M26 54h8M86 26h8M86 40h8M86 54h8" ${S(c)}/><rect x="34" y="14" width="52" height="52" rx="6" fill="${c.BODY}" ${S(c)}/><rect x="47" y="27" width="26" height="26" rx="3" fill="${c.LIME}" ${S(c)}/>`),
    pledge: (c) => svg(120, 80, `<rect x="6" y="10" width="108" height="54" rx="5" fill="${c.FACE}" ${S(c)}/><path d="M42 74h36M60 64v9" ${S(c)}/>` +
        [[14, 18, c.LIME], [39, 18, c.WHITE], [64, 18, c.LEAF], [89, 18, c.WHITE], [14, 39, c.WHITE], [39, 39, c.LEAF], [64, 39, c.WHITE], [89, 39, c.LIME]].map(([x, y, f]) => `<rect x="${x}" y="${y}" width="18" height="15" rx="2" fill="${f}"/>`).join('')),
    pledgequiet: (c) => svg(120, 80, `<rect x="6" y="10" width="108" height="54" rx="5" fill="${c.BODY}" ${S(c)}/><path d="M42 74h36M60 64v9" ${S(c)}/>` +
        [[14, 18, c.QUIET2], [39, 18, c.DEEP], [64, 18, c.QUIET], [89, 18, c.DEEP], [14, 39, c.DEEP], [39, 39, c.QUIET], [64, 39, c.DEEP], [89, 39, c.QUIET2]].map(([x, y, f]) => `<rect x="${x}" y="${y}" width="18" height="15" rx="2" fill="${f}"/>`).join('')),
    pledgeoff: (c) => svg(120, 80, `<rect x="6" y="10" width="108" height="54" rx="5" fill="${c.BODY}" ${S(c)} stroke-dasharray="5 5"/><path d="M42 74h36M60 64v9" ${S(c)}/>`),
    tree: (c) => svg(176, 80, `<rect x="4" y="4" width="168" height="62" rx="5" fill="${c.FACE}" ${S(c)}/><path d="M6 53q34-8 62-2t60-1 42 1v10a4 4 0 0 1-4 4H10a4 4 0 0 1-4-4z" fill="${c.OLD}" opacity=".55"/><circle cx="150" cy="17" r="5" fill="${c.WHITE}" opacity=".85"/>` + trunk(88, 32, 1.05, c) + crown(88, 30, 1.0, c) + `<path d="M58 75h60M88 66v8" ${S(c)}/>`),
    treequiet: (c) => svg(176, 80, `<rect x="4" y="4" width="168" height="62" rx="5" fill="${c.BODY}" ${S(c)}/>` + trunk(88, 32, 1.05, c, true) + crown(88, 30, 1.0, c, true) + `<path d="M58 75h60M88 66v8" ${S(c)}/>`),
    treeoff: (c) => svg(176, 80, `<rect x="4" y="4" width="168" height="62" rx="5" fill="${c.BODY}" ${S(c)} stroke-dasharray="5 5"/>` + trunk(88, 32, 1.05, c, true) + `<path d="M58 75h60M88 66v8" ${S(c)}/>`)
};
const url = (s) => `url("data:image/svg+xml,${encodeURIComponent(s).replace(/%20/g, ' ').replace(/%3D/g, '=').replace(/%3A/g, ':').replace(/%2F/g, '/').replace(/%22/g, "'").replace(/%2C/g, ',')}")`;
for (const mode of ['light', 'dark']) {
    console.log(`html[data-look="day"][data-look]${mode === 'dark' ? '[data-theme="dark"]' : ''} {`);
    for (const k in P) console.log(`    --pic-${k}: ${url(P[k](C[mode]))};`);
    console.log('}');
}
fs.writeFileSync('sheet.html', ['light', 'dark'].map((m) => `<div style="background:${m === 'light' ? '#fffefa' : '#121815'};padding:20px;display:flex;flex-wrap:wrap;gap:18px;align-items:end">${Object.keys(P).map((k) => `<div>${P[k](C[m])}</div>`).join('')}${['tree', 'treequiet', 'kioskoff'].map((k) => `<div>${P[k](C[m]).replace(/width="(\d+)" height="(\d+)">/, (a, w, h) => `width="${w * 1.6}" height="${h * 1.6}">`)}</div>`).join('')}</div>`).join(''));
