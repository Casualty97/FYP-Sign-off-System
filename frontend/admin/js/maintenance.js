// <Jun Kai start> The Maintenance & Diagnostics page (Role 3): the answer at the top, the five steps of a sign off, the
// map of the kiosk's parts, Check now, and the small status button in the admin header. The words and states come from
// maintenanceVerdict.js; this file only draws them. The panel under the steps, the "Recent activity" list and the incident
// file are in maintenanceIncidents.js, and the timeline and the forecasts are in maintenanceTimeline.js. Every role can open the page and press Check now. Each source loads and fails
// on its own: the check every 10 seconds, the PC readings every 5 seconds and System Health every minute.
const MT_NODES = {
    tablets: { name: 'Tablets', icon: 'tablet', col: 'a', row: 1, about: 'The feedback tablets in the centre. A visitor starts here.' },
    // the steps of each box come from the one table of parts and steps (maintenanceDependencies.js). The start screen comes from the
    // admin server, so it sits on the path row; the kiosk server only feeds the walls and sits above it
    admin: { name: 'Admin server', icon: 'server', col: 'k', row: 1, steps: maintenanceVerdict.stepsFor('admin'), about: 'Serves the tablets and these admin pages, and keeps every fault the kiosk finds and what was done about it.' },
    ai: { name: 'Local AI', icon: 'brain', col: 'd', row: 0, about: 'Runs on the server PC and gives the AI adviser its suggestions. It needs no internet.' },
    kiosk: { name: 'Kiosk server', icon: 'monitor', col: 'k', row: 0, about: 'Serves the tree wall and the pledgeboard on this PC. The tablets do not use it, so the visitor path does not check it. System Health checks it every minute.' },
    database: { name: 'Database', icon: 'database', col: 'd', row: 1, steps: maintenanceVerdict.stepsFor('database') },
    pc: { name: 'Server PC', col: 'k', row: 2, about: 'The PC that runs the kiosk. The readings are live, the same as on the Hardware page.' },
    archive: { name: 'Archive', icon: 'archive', col: 'd', row: 2, about: 'Old visitor data is saved to a zip file before it is deleted. The visitor path does not use it.' },
    email: { name: 'Email', icon: 'mail', col: 'o', row: 0, steps: maintenanceVerdict.stepsFor('email') },
    tree: { name: 'Tree wall', icon: 'tree', col: 'o', row: 1, about: 'Shows a leaf for each visitor. It reads the database, but the visitor path does not check it.' },
    pledge: { name: 'Pledgeboard', icon: 'heart', col: 'o', row: 2, about: 'The pledge screen. The visitor path does not check it.' }
};
const MT_COLS = { a: ['tablets'], k: ['kiosk', 'admin', 'pc'], d: ['ai', 'database', 'archive'], o: ['email', 'tree', 'pledge'] };
const MT_ROWS = [['kiosk', 'ai', 'email'], ['tablets', 'admin', 'database', 'tree'], ['pc', 'archive', 'pledge']];
// the same parts from top to bottom for a narrow card, [left, right]. The first and the last pair stand outside the frame
const MT_TALL = [['tablets', 'email'], ['admin', 'ai'], ['database', 'archive'], ['', 'pc'], ['', 'kiosk'], ['pledge', 'tree']];
// the lines between the boxes come from the same table, in the order they are painted
const MT_EDGES = maintenanceDependencies.drawnEdges();
// the line each step travels, to the box the step tries: a line is dashed when every step on it could not be checked
const MT_EDGE_STEPS = Object.fromEntries(maintenanceDependencies.EDGES.filter((e) => e.path).map((e) => [e.key, maintenanceDependencies.edgeSteps(e.key)]));
const MT_READ = [['cpu', 'CPU'], ['mem', 'Memory'], ['gpu', 'GPU'], ['disk', 'Disk']];
// how long one answer about the database shows that the server answers: the question goes out every 9 seconds and has 8 to be answered
const MT_HEARD_MS = 20000;
const MT_TWIN_KEYS = [['blue', 'Sign off as the server saw it'], ['green', 'Tablet heartbeat'], ['violet', 'Path check'], ['graphite', 'Health check'], ['cut', 'Cut off']];

const mt = { built: false, loaded: false, overview: null, failed: false, failText: '', health: null, live: null, checking: false, busy: {}, el: {}, G: { x: {}, y: {}, w: {}, h: {}, W: 0 }, snug: false,
    twin: null, twinIn: null, twinLoad: null, twinDead: false, twinStop: null, bars: null, barsKey: '',
    // the answer of GET /maintenance/local while the database is in doubt, when it was asked and the last question (on
    // mtNow's clock), the answers that decide the panel, its state and the timer of a question asked at once
    local: null, localAt: 0, localHeard: false, localAsked: -Infinity, localBusy: false, localHtml: '', localVotes: [], localMode: null, localSoon: 0,
    // when the overview request that is out started, when the last one that ended started, and the status of a failed one
    overviewSince: 0, overviewFrom: null, failStatus: null,
    // the number of the newest request of each source (mtLoad), whether the last overview request brought no answer, and
    // the PC's time of the last one that did
    asks: {}, overviewStale: false, overviewReadAt: null, stateReadAt: null,
    // whether the server gives the page no answer now (mtPaint), the last answer of System Health (health is empty while it
    // does not count), and whether the last request of System Health brought no answer
    silent: false, healthLast: null, healthStale: false };
let mtTimer = null, mtTick = 0, mtDotTimer = null, mtDotAsked = 0, mtDotSaid = 0; // the questions of the button in the header, and the newest one that ended

// a steady clock for the waits and ages of the database panel: a computer clock that is set back or forward moves
// Date.now(), but not this one
function mtNow() {
    return typeof performance === 'object' && performance && typeof performance.now === 'function' ? performance.now() : Date.now();
}
const mtClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mtQ = (sel, root) => (root || document).querySelector(sel);

function mtBuild() {
    if (mt.built) return;
    const band = document.getElementById('mt-band'), pathEl = document.getElementById('mt-path');
    if (!band || !pathEl) return;
    mt.built = true;
    band.innerHTML = '<span class="mt-band-ic"></span><div class="mt-band-text"><strong id="mt-verdict"></strong><span id="mt-verdict-sub"></span></div>' +
        '<span class="mt-pill" id="mt-pill" hidden><i></i><span id="mt-pill-word"></span></span><button type="button" class="mt-btn mt-band-act" id="mt-band-act" hidden></button>';
    // the five steps of a visitor's sign off, in the order a visitor meets them. A click opens the panel of the step
    const row = document.getElementById('mt-steps');
    row.innerHTML = maintenanceVerdict.cards(null).map((c) => '<button type="button" class="mt-step" data-step="' + c.key + '"><span class="mt-step-ic">' + uiIcon(c.icon, 20) + '<i></i></span>' +
        '<span class="mt-step-text"><strong>' + c.name + '</strong><span class="mt-step-line"></span></span></button>').join('');
    const nodeHtml = (id) => {
        const N = MT_NODES[id];
        if (id === 'pc') return '<div class="mt-node mt-tile" data-node="pc" tabindex="0" role="button" aria-label="Server PC: CPU, memory, GPU and disk">' + MT_READ.map((r) => '<span class="mt-hw" data-k="' + r[0] + '"><em>' + r[1] + '</em><b></b><i><u></u></i></span>').join('') + '</div>';
        return '<button type="button" class="mt-node" data-node="' + id + '"><span class="mt-n-ic">' + uiIcon(N.icon, 18) + '</span><strong>' + N.name + '</strong><span class="mt-n-line"></span></button>';
    };
    // one header row over both views: the title on the left and the Map | Live twin switch on the right. The live twin
    // covers the map, so the card keeps its height
    pathEl.innerHTML = '<div class="mt-views" id="mt-views"><div class="mt-head"><div class="mt-map-title"><h3>Visitor sign off</h3><span id="mt-path-when"></span></div>' +
        // Larger view stands in this row too, so the strip under the scene stays low and the scene gets the height
        '<button type="button" class="mt-play-open mt-twin-more" title="Show the live twin in a large window">Larger view</button>' +
        '<div class="mt-view" role="group" aria-label="Show the visitor sign off as"><button type="button" data-view="map" aria-pressed="true">Map</button><button type="button" data-view="twin" aria-pressed="false">Live twin</button></div></div>' +
        '<div class="mt-map" id="mt-map"><svg class="mt-lines" aria-hidden="true"><rect class="mt-frame" rx="16"/>' + MT_EDGES.map((k) => '<path data-e="' + k + '"/>').join('') + '</svg>' +
        '<span class="mt-pc-label">Server PC</span>' +
        Object.keys(MT_NODES).map(nodeHtml).join('') + '</div>' +
        '<div class="mt-twin" id="mt-twin" hidden><div class="mt-twin-stage" id="mt-twin-stage"><canvas id="mt-twin-canvas" aria-hidden="true"></canvas><div class="mt-twin-labels" id="mt-twin-labels"></div><p class="mt-twin-wait">Loading the live twin…</p><span class="mt-twin-turn">Drag to turn.</span></div>' +
        '<div class="mt-twin-foot"><span class="mt-twin-legend"><span class="mt-twin-legend-cap">Moves only on real events:</span>' + MT_TWIN_KEYS.map(([c, t]) => '<span class="mt-key" data-c="' + c + '"><i></i>' + t + '</span>').join('') + '</span>' +
        '<button type="button" class="mt-play-open" title="Show how the parts looked at a moment of the last 24 hours">Play back 24 h</button>' +
        '<div class="mt-play" hidden role="group" aria-label="Playback of the last 24 hours"><span class="mt-play-when"></span>' +
        '<span class="mt-play-track"><span class="mt-play-gaps" aria-hidden="true"></span><span class="mt-play-marks" aria-hidden="true"></span><input type="range" class="mt-play-range" step="any" aria-label="Moment to show"></span>' +
        '<span class="mt-play-say" role="status"></span><button type="button" class="mt-play-open mt-play-all" aria-haspopup="dialog" hidden></button><button type="button" class="mt-play-live">Back to live</button>' +
        '<span class="mt-play-inc" role="group" aria-label="Before, during and after the incident" hidden><span class="mt-play-inc-name"></span>' +
        MT_STOP_KEYS.map((k) => '<button type="button" data-stop="' + k + '" aria-pressed="false">' + MT_STOP_WORDS[k] + '</button>').join('') + '</span></div></div></div>' +
        // the larger view holds the same twin, moved into it while it is open, so there is only one 3D scene
        '<dialog class="va-dialog mt-twin-large" id="mt-twin-large" aria-labelledby="mt-twin-large-title"><div class="va-dialog-inner"><div class="va-dialog-head"><div><h3 id="mt-twin-large-title">Live twin</h3><p class="va-dialog-sub" id="mt-twin-large-say"></p></div>' +
        '<button type="button" class="ui-btn ui-btn-secondary" id="mt-twin-large-close">Close</button></div></div></dialog></div>' +
        '<p class="mt-twin-note" id="mt-twin-note" role="status" hidden></p><div id="mt-part-slot"></div>';
    const map = mtQ('#mt-map'), E = mt.el;
    Object.assign(E, { band, map, svg: mtQ('.mt-lines', map), frame: mtQ('.mt-frame', map), pcLabel: mtQ('.mt-pc-label', map), head: mtQ('.mt-head', pathEl), title: mtQ('.mt-map-title', pathEl), step: {}, stepLine: {}, switcher: mtQ('.mt-view', pathEl), turn: mtQ('.mt-twin-turn', pathEl), more: mtQ('.mt-twin-more', pathEl), when: mtQ('#mt-path-when'), views: mtQ('#mt-views'), twin: mtQ('#mt-twin'), note: mtQ('#mt-twin-note'), view: {}, node: {}, line: {}, edge: {}, hw: {} });
    const pb = mtQ('.mt-play', pathEl);
    E.play = { open: mtQ('.mt-twin-foot .mt-play-open', pathEl), box: pb, legend: mtQ('.mt-twin-legend', pathEl), when: mtQ('.mt-play-when', pb), gaps: mtQ('.mt-play-gaps', pb), marks: mtQ('.mt-play-marks', pb), range: mtQ('.mt-play-range', pb), say: mtQ('.mt-play-say', pb), all: mtQ('.mt-play-all', pb), live: mtQ('.mt-play-live', pb), inc: mtQ('.mt-play-inc', pb), incName: mtQ('.mt-play-inc-name', pb) };
    mtPlayWire();
    E.more.addEventListener('click', mtTwinLarger);
    mtQ('#mt-twin-large-close').addEventListener('click', mtTwinSmaller);
    // Escape closes the window without a click, so the twin goes back here for every way of closing
    mtQ('#mt-twin-large').addEventListener('close', () => {
        E.map.after(E.twin);
        mtTwinKeepOff();
        mtTwinMore();
        E.more.focus({ preventScroll: true });
    });
    pathEl.querySelectorAll('.mt-view button').forEach((b) => { E.view[b.dataset.view] = b; b.addEventListener('click', () => mtSetView(b.dataset.view)); });
    Object.keys(MT_NODES).forEach((id) => { E.node[id] = mtQ('[data-node="' + id + '"]', map); E.line[id] = mtQ('.mt-n-line', E.node[id]); });
    MT_EDGES.forEach((k) => { E.edge[k] = mtQ('[data-e="' + k + '"]', E.svg); });
    row.querySelectorAll('.mt-step').forEach((el) => { E.step[el.dataset.step] = el; E.stepLine[el.dataset.step] = mtQ('.mt-step-line', el); });
    MT_READ.forEach((r) => { const el = mtQ('.mt-hw[data-k="' + r[0] + '"]', map); E.hw[r[0]] = { b: mtQ('b', el), u: mtQ('u', el) }; });
    document.getElementById('mt-feed').innerHTML = '<div class="mt-feed-top"><h3>Recent activity</h3><button type="button" class="ui-link" id="mt-feed-all" data-act="feed-all" hidden>See all</button></div><div class="mt-feed-list" id="mt-feed-list"></div>';
    document.getElementById('mt-check').addEventListener('click', mtCheckNow);
    if (window.ResizeObserver) new ResizeObserver(mtLayout).observe(map);
}

function mtMeasure() {
    const E = mt.el, G = mt.G;
    Object.keys(MT_NODES).forEach((id) => { G.w[id] = E.node[id].offsetWidth; G.h[id] = E.node[id].offsetHeight; });
    // a readings box that stands into the edge of the frame (its margin in admin.css) needs no wider column
    G.w.pc += parseFloat(getComputedStyle(E.node.pc).marginLeft) || 0;
}
// where everything goes: measured from the boxes, so the map fits its card at any size
function mtLayout() {
    const E = mt.el, G = mt.G, ids = Object.keys(MT_NODES);
    E.map.classList.remove('is-tight', 'is-tall');
    const W = E.map.clientWidth;
    if (!W) return;
    G.W = W;
    ids.forEach((id) => { E.node[id].style.minWidth = ''; });
    const most = (a) => Math.max.apply(null, a), cw = {}, fx = 12, e0 = 1;
    // the width the four columns leave for the lines between them
    const room = () => {
        mtMeasure();
        Object.keys(MT_COLS).forEach((c) => { cw[c] = most(MT_COLS[c].map((id) => G.w[id])); });
        return W - (2 * e0 + cw.a + cw.k + cw.d + cw.o + 2 * fx);
    };
    let spare = room();
    // a card a little too narrow gets boxes as wide as their words, alike in each column. Below that the map runs from top
    // to bottom, so no part is ever cut off or out of sight
    mt.snug = spare < 14;
    if (mt.snug) {
        E.map.classList.add('is-tight');
        spare = room();
        if (spare < 14) return mtLayoutTall(W);
        Object.values(MT_COLS).forEach((col) => {
            const words = col.filter((id) => id !== 'pc'), wide = most(words.map((id) => G.w[id]));
            words.forEach((id) => { G.w[id] = wide; E.node[id].style.minWidth = wide + 'px'; });
        });
    }
    // the height of the narrow map goes only here: without it for a moment a page scrolled to its end would jump
    E.map.style.removeProperty('--mt-tall-h');
    const H0 = E.map.clientHeight, rh = MT_ROWS.map((r) => most(r.map((id) => G.h[id]))), lab = Math.ceil(E.pcLabel.offsetHeight / 2);
    const cx = { a: e0 + cw.a / 2 }, fl = e0 + cw.a + spare * 0.3;
    cx.k = fl + fx + cw.k / 2; cx.d = cx.k + cw.k / 2 + spare * 0.38 + cw.d / 2;
    const fr = cx.d + cw.d / 2 + fx; cx.o = W - e0 - cw.o / 2;
    // the rows never drift far apart on a tall map: the spare height goes above and below the frame instead
    const fpT = lab + 5, fpB = 7, used = rh[0] + rh[1] + rh[2], free = (H0 - lab - fpT - fpB - 1 - used) / 2;
    const g = mtClamp(free, 3, 76), ft = lab + Math.max(0, free - g);
    const cy = [ft + fpT + rh[0] / 2]; cy[1] = cy[0] + rh[0] / 2 + g + rh[1] / 2; cy[2] = cy[1] + rh[1] / 2 + g + rh[2] / 2;
    const fb = cy[2] + rh[2] / 2 + fpB;
    Object.keys(MT_NODES).forEach((id) => {
        const N = MT_NODES[id]; G.x[id] = cx[N.col]; G.y[id] = cy[N.row];
        E.node[id].style.left = Math.round(G.x[id] - G.w[id] / 2) + 'px'; E.node[id].style.top = Math.round(G.y[id] - G.h[id] / 2) + 'px';
    });
    // the lines run from the edge of one box to the edge of the next
    const R = (id) => Math.round(G.x[id] + G.w[id] / 2), L = (id) => Math.round(G.x[id] - G.w[id] / 2), Tp = (id) => Math.round(G.y[id] - G.h[id] / 2), Bt = (id) => Math.round(G.y[id] + G.h[id] / 2);
    const y0 = Math.round(cy[0]), y1 = Math.round(cy[1]), y2 = Math.round(cy[2]), mid = (a, b) => Math.round((a + b) / 2);
    // the gap between the top row and the path row holds two lanes: the admin server's lines to the AI and to Email in
    // the upper one, the kiosk server's line to the wall in the lower one. They stay at least 2 px apart however small
    // the gap gets
    const g0 = Math.max(Bt('kiosk'), Bt('ai')), g1 = Math.min(Tp('admin'), Tp('database')), lane = mtClamp(Math.floor((g1 - g0) / 4), 1, 6);
    const ym = mid(g0, g1) - lane, yk = mid(g0, g1) + lane;
    const xs = Math.round(G.x.admin + G.w.admin * 0.2), xk = Math.round(G.x.kiosk - G.w.kiosk * 0.2), xa = Math.round(fr - 8), xe = L('email'), xt = L('tree'), x0 = R('database'), x1 = L('pledge');
    const xi = Math.round(G.x.ai), ri = mtClamp(ym - Bt('ai'), 0, 10), up = 'M' + xs + ' ' + Tp('admin') + ' Q' + xs + ' ' + ym + ' ' + (xs + 22) + ' ' + ym;
    // the kiosk server's line meets the wall in the upper half of its left side, apart from the database line
    const yt = mid(Tp('tree'), y1);
    const D = {
        ta: 'M' + R('tablets') + ' ' + y1 + ' L' + L('admin') + ' ' + y1,
        ad: 'M' + R('admin') + ' ' + y1 + ' L' + L('database') + ' ' + y1,
        dt: 'M' + R('database') + ' ' + y1 + ' L' + L('tree') + ' ' + y1,
        dp: 'M' + x0 + ' ' + y1 + ' C' + (x0 + 13) + ' ' + y1 + ' ' + (x0 + 13) + ' ' + y2 + ' ' + Math.min(x1, x0 + 30) + ' ' + y2 + ' L' + x1 + ' ' + y2,
        ae: up + ' L' + xa + ' ' + ym + ' C' + mid(xa, xe) + ' ' + ym + ' ' + mid(xa, xe) + ' ' + y0 + ' ' + xe + ' ' + y0,
        da: 'M' + Math.round(G.x.database) + ' ' + Bt('database') + ' L' + Math.round(G.x.database) + ' ' + Tp('archive'),
        ia: up + ' L' + (xi - ri) + ' ' + ym + ' Q' + xi + ' ' + ym + ' ' + xi + ' ' + Bt('ai'),
        kt: 'M' + xk + ' ' + Bt('kiosk') + ' Q' + xk + ' ' + yk + ' ' + (xk + 22) + ' ' + yk + ' L' + xa + ' ' + yk + ' C' + mid(xa, xt) + ' ' + yk + ' ' + mid(xa, xt) + ' ' + yt + ' ' + xt + ' ' + yt
    };
    mtDraw(W, H0, D, [fl, ft, fr - fl, fb - ft], fl + 14);
}
function mtDraw(W, H, D, frame, labelX) {
    const E = mt.el;
    E.svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
    MT_EDGES.forEach((k) => E.edge[k].setAttribute('d', D[k]));
    ['x', 'y', 'width', 'height'].forEach((a, i) => E.frame.setAttribute(a, Math.round(frame[i])));
    E.pcLabel.style.transform = 'translate(' + Math.round(labelX) + 'px,' + Math.round(frame[1] - Math.ceil(E.pcLabel.offsetHeight / 2)) + 'px)';
    mtFitHead();
}
// The map of a phone: the same boxes, lines and frame from top to bottom. The path of a sign off runs down the left side,
// from icon to icon, and what hangs on a part stands at its right. Two parts that do not fit side by side stand under each
// other, the right one indented
function mtLayoutTall(W) {
    const E = mt.el, G = mt.G, wide = Math.min(W, 500), l = Math.round((W - wide) / 2) + 9, r = l + wide - 18, lab = Math.ceil(E.pcLabel.offsetHeight / 2), last = MT_TALL.length - 1;
    // inside the frame a line runs between the two
    const beside = ([a, b], i) => !a || G.w[a] + (i && i < last ? 14 : 8) + G.w[b] <= r - l;
    E.map.classList.replace('is-tight', 'is-tall');
    mtMeasure();
    if (!MT_TALL.every(beside)) { E.map.classList.add('is-tight'); mtMeasure(); }
    const at = {}, put = (id, x, y) => { at[id] = { l: x, r: x + G.w[id], t: y, b: y + G.h[id], y: y + Math.round(G.h[id] / 2) }; };
    let y = 1, ft = 0, fb = 0;
    MT_TALL.forEach((pair, i) => {
        if (i === 1) { ft = y + 14 + lab; y = ft + lab + 5; }
        if (i === last) { fb = y - 4; y = fb + 26; }
        const [a, b] = pair, row = beside(pair, i);
        // the tree wall comes before the pledgeboard then, so its line from the kiosk server stays free
        (i === last ? [b, a] : [a, b]).filter(Boolean).forEach((id, k, all) => {
            put(id, id === a ? l : r - G.w[id], y);
            if (!row || k === all.length - 1) y += Math.max(G.h[id], row && k ? G.h[a] : 0) + 12;
        });
    });
    Object.keys(at).forEach((id) => { E.node[id].style.left = at[id].l + 'px'; E.node[id].style.top = at[id].t + 'px'; });
    E.map.style.setProperty('--mt-tall-h', y - 11 + 'px');
    // down the left side through the middle of the icons
    const sx = l + 26, P = (...n) => n.join(' '), down = (from, to) => P('M', sx, at[from].b, 'L', sx, at[to].t);
    // to the box at the right, or a branch of the line that goes on down when that box stands lower
    const branch = (from, to) => at[from].t === at[to].t ? P('M', at[from].r, at[from].y, 'L', at[to].l, at[to].y) : P('M', sx, at[to].y - 10, 'Q', sx, at[to].y, sx + 10, at[to].y, 'L', at[to].l, at[to].y);
    const step = (x0, y0, x1, y1, m) => P('M', x0, y0, 'L', x0, m + Math.sign(y0 - m) * 8, 'Q', x0, m, x0 + 8, m, 'L', x1 - 8, m, 'Q', x1, m, x1, m + Math.sign(y1 - m) * 8, 'L', x1, y1);
    const ax = at.admin.r - 20, kx = r - 40;
    mtDraw(W, E.map.clientHeight, {
        ta: down('tablets', 'admin'), ad: down('admin', 'database'), dp: down('database', 'pledge'), ia: branch('admin', 'ai'), da: branch('database', 'archive'),
        dt: at.pledge.t === at.tree.t ? step(sx, fb, at.tree.l + 26, at.tree.t, fb + 11) : branch('database', 'tree'),
        // to Email above the name of the frame
        ae: step(ax, at.admin.t, Math.max(at.email.l + 26, ax + 16), at.email.b, at.email.b + 8),
        kt: P('M', kx, at.kiosk.b, 'L', kx, at.tree.t)
    }, [l - 8, ft, r - l + 16, fb - ft], sx + 8);
}
// the 3D stage lies behind the header row, so its far end uses the free middle of that row; the notes in its corner start
// under the row
function mtFitHead() {
    const E = mt.el;
    if (!E.head) return;
    E.views.style.setProperty('--mt-head-b', Math.ceil(E.head.offsetTop + E.head.offsetHeight + 8) + 'px');
}
// the five steps under the band. A step is only written when it changed, so a button keeps its focus
const MT_STEP_MARK = { ok: 'tick', fail: 'close', closed: 'pause', idle: 'minus' };
function mtPaintSteps(cards) {
    const E = mt.el;
    cards.forEach((c) => {
        const el = E.step[c.key], key = c.s + '|' + c.text;
        if (!el) return;
        if (el.title !== c.title) el.title = c.title;
        if (el.dataset.key === key) return;
        el.dataset.key = key;
        el.dataset.s = c.s;
        E.stepLine[c.key].textContent = c.text;
        mtQ('.mt-step-ic i', el).innerHTML = c.s === 'warn' ? '!' : uiIcon(MT_STEP_MARK[c.s], 11);
        el.setAttribute('aria-label', c.name + ': ' + c.text + '. Show details');
    });
}
// the steps as the page knows them now: the last check, an open incident and a database that stopped working since
function mtStepCards() {
    const cards = maintenanceVerdict.cards(mt.overview, { failed: mt.failed, readAt: mt.stateReadAt, faults: typeof miStepFaults === 'function' ? miStepFaults(mt.health) : null });
    maintenanceLocal.toneSteps(cards, mt.local, mt.localMode);
    return cards;
}
// the walk of a path check in the 3D view lights the steps one by one
function mtTwinStep(key, state) {
    const E = mt.el, all = Object.values(E.step);
    if (state === 'begin') all.forEach((el) => { el.classList.remove('is-now'); el.classList.add('is-wait'); });
    else if (state === 'end') all.forEach((el) => el.classList.remove('is-wait', 'is-now'));
    else if (E.step[key]) { E.step[key].classList.remove('is-wait'); E.step[key].classList.toggle('is-now', state === 'now'); }
}
function mtVerdict() {
    if (!mt.loaded) return { s: 'off', base: 'off', alone: true, pill: 'Loading', icon: 'clock', text: 'Reading the last check.', sub: '' };
    // once the incidents are read, the page knows where the fix of a kiosk server that is down stands
    const kiosk = typeof mtKioskDown === 'function' ? mtKioskDown() : undefined;
    const kioskUnread = typeof miListStale === 'function' && miListStale();
    // and what else is open
    const open = typeof mtOpenFault === 'function' ? mtOpenFault() : undefined;
    return maintenanceVerdict.verdict(mt.overview, { failed: mt.failed, failedText: mt.failText, checking: mt.checking, kiosk, kioskUnread, open, mayOpen: typeof incidentsIsAdmin !== 'function' || incidentsIsAdmin(), readAt: mt.stateReadAt });
}

// The one button at the end of the band (mtBandAct). It is worked out after the panel under the band is painted and again
// when the page was scrolled, because it goes away while the next step is on the screen. While somebody is about to press
// it, it does not turn into another button, except when a fault stops the sign off
function mtPaintBandAct() {
    const btn = document.getElementById('mt-band-act'), now = mt.band;
    if (!btn || !now) return;
    // the database panel under the band has its own buttons
    const act = now.down || typeof mtBandAct !== 'function' ? null : mtBandAct(now.v, now.said), urgent = now.v.s === 'fault';
    const key = act ? [act.act, act.inc, act.step, act.label].join('|') : '';
    if ((btn.dataset.now || '') === key || (key && !btn.hidden && !urgent && btn.matches(':hover, :focus'))) return;
    btn.dataset.now = key;
    btn.hidden = !act;
    if (!act) return;
    btn.textContent = act.label;
    Object.assign(btn.dataset, { act: act.act, inc: act.inc, step: act.step });
}

// An answer can come after the page was left. Nothing is painted then, because the button in the admin header (mtPaintDot)
// already shows a newer status on the other pages. Opening the page paints it again.
function mtPaint() {
    if (!mt.built || !incidentsPageOpen()) return;
    const E = mt.el, o = mt.failed ? null : mt.overview, v = mtVerdict(), wasSilent = mt.silent;
    // The server gives no answer: the line at the top has none and the PC readings, asked more often, got none either, or
    // the last answer is too old for that line (OLD_ANSWER_MS in maintenanceVerdict.js). Then no box is known, whatever
    // System Health said before. While the PC readings still come, or the question about the database, one lost request empties nothing
    const heard = mt.localHeard === true && mtNow() - mt.localAt < MT_HEARD_MS;
    const silent = mt.silent = mt.failed ? !mt.live && !heard : Number.isFinite(mt.stateReadAt) && Math.abs(Date.now() - mt.stateReadAt) > 3 * 60000;
    if (silent) {
        mt.health = null;
        // the list of the incidents cannot be read either, also while its own question still hangs. Its next good load clears this
        if (typeof incidentsError !== 'undefined' && !incidentsError) incidentsError = 'The server gives no answer.';
    } else if (mt.healthLast && !mt.healthStale) mt.health = mt.healthLast;
    // an answer with an error is an answer, also one to the PC readings, so then the admin server is not called "Not answering"
    const lost = silent && mt.failed && !mt.failStatus && !mt.liveStatus;
    maintenanceLocal.silence(silent, lost); // before anything is painted: the band and the steps follow it too
    // the band is read out when it changes, so it is only written when the words changed
    let said = typeof mtBandExtra === 'function' ? mtBandExtra(v) : { text: v.text, sub: escapeHtml(maintenanceVerdict.lineOf(v, v.sub, v.real)) };
    if (lost) said = { ...said, sub: said.sub + ' ' + MT_LOST_HELP };
    // a new overview can end the panel or change its state
    mt.localMode = maintenanceLocal.judge(mt.localMode, mt.localVotes, mtLocalSigns());
    // while the database does not work, a path check that passed before it stopped must not read as all working
    const down = maintenanceLocal.band(v, said, mt.local, mt.localMode);
    if (down) said = { text: down.text, sub: [escapeHtml(down.lead), said.beside || said.sub].filter(Boolean).join(' '), pill: down.pill, tone: down.s };
    E.band.dataset.s = down ? down.s : said.s || (v.grey && v.s === 'ok' ? 'off' : v.s);
    const icon = down ? down.icon : said.icon || v.icon;
    mtQ('.mt-band-ic', E.band).innerHTML = uiIcon(icon === 'check' ? 'tick' : icon, 27);
    // an open incident that the sentence does not name shows as a pill at the end of the band, in amber
    const pill = document.getElementById('mt-pill');
    pill.hidden = !said.pill;
    pill.dataset.s = said.tone || 'warn';
    document.getElementById('mt-pill-word').textContent = said.pill || '';
    const head = document.getElementById('mt-verdict');
    if (head.textContent !== said.text) { head.textContent = said.text; mtTwinLargeSay(); }
    if (mt.subHtml !== said.sub) {
        mt.subHtml = said.sub;
        const sub = document.getElementById('mt-verdict-sub');
        sub.innerHTML = said.sub;
        // a click on a link at its end can leave the old sentence scrolled
        sub.scrollTop = sub.scrollLeft = 0;
    }
    const btn = document.getElementById('mt-check');
    const turns = btn.disabled !== mt.checking;
    btn.disabled = mt.checking;
    btn.textContent = mt.checking ? 'Checking' : 'Check now';
    // for a screen reader: the band is read out by itself, but while it names a fault it does not say that a check started
    if (turns) document.getElementById('mt-check-say').textContent = mt.checking && !said.sub.includes('Checking the five steps') ? 'Checking the five steps now.' : '';
    btn.classList.toggle('is-busy', mt.checking);
    mtPaintSteps(mtStepCards());
    const nodes = silent ? maintenanceVerdict.nodes(null, null) : maintenanceVerdict.nodes(o, mt.health, undefined, v.kiosk);
    // a part that was switched off does not come back while System Health has no answer
    if (!mt.health) nodes.ai.gone = maintenanceVerdict.nodes(null, mt.healthLast).ai.gone;
    // an open incident colours its part too
    if (typeof mtIncidentTones === 'function') mtIncidentTones(nodes);
    // a server that is silent leaves no box known, and a database that does not work now is not left green by a check from before
    maintenanceLocal.tone(nodes, mt.local, mt.localMode);
    Object.keys(MT_NODES).forEach((id) => {
        const n = nodes[id], el = E.node[id];
        if (el.dataset.s !== n.s) el.dataset.s = n.s;
        // expected or unknown: a box no check watches, drawn apart from one a check saw
        if (n.k) el.dataset.k = n.k; else delete el.dataset.k;
        el.classList.toggle('is-gone', !!n.gone);
        if (id === 'pc') { el.title = (!n.title ? '' : n.own ? n.title + ' ' : 'Disk: ' + n.title + '. ') + 'Click to see the server PC.'; return; }
        if (E.line[id].textContent !== n.line) E.line[id].textContent = n.line;
        el.title = n.title;
        el.setAttribute('aria-label', MT_NODES[id].name + ': ' + n.line);
    });
    // boxes as wide as their words: new words can move the others
    if (mt.snug) mtLayout();
    const steps = o && o.lastRun ? o.lastRun.steps || [] : [];
    Object.keys(MT_EDGE_STEPS).forEach((k) => {
        const on = MT_EDGE_STEPS[k].map((key) => steps.find((x) => x.key === key)).filter(Boolean);
        E.edge[k].classList.toggle('is-off', on.length > 0 && on.every((x) => x.state === 'skipped'));
    });
    E.edge.ia.classList.toggle('is-gone', !!nodes.ai.gone);
    const run = o && o.lastRun;
    // one short line under the title, unless the band just said when it was; who started the check is in the tip
    E.when.textContent = mt.checking ? 'Checking now' : run && !said.sub.includes('Checked ') ? 'Last checked ' + maintenanceVerdict.when(Date.parse(run.at), Date.now()) : '';
    E.when.title = !mt.checking && run && run.trigger === 'button' ? 'Started by Check now' : '';
    if (typeof miPaintAll === 'function') miPaintAll();
    if (typeof mtPaintTimeline === 'function') mtPaintTimeline(o, mt.overviewStale, mt.overviewReadAt);
    if (typeof mtPaintReliability === 'function') mtPaintReliability();
    mtPaintLive();
    mt.twinIn = { silent, lost, o, nodes, chips: maintenanceVerdict.chips(o), kiosk: v.kiosk };
    mtTwinRepaint();
    mtLocalPaint();
    mt.band = { v, said, down };
    mtPaintBandAct();
    // the line of a warning belongs to its sentence, so beside the database the sign offs are told as a sentence of their own
    const told = down && v.warns ? { sub: '', real: maintenanceVerdict.signOffs(o, Date.now()).text } : {};
    if (mt.loaded) mtPaintDot(down ? { ...v, s: down.s, base: down.s, grey: false, came: '', dot: down.dot, pill: down.pill, text: down.text, ...told } : v);
    mtLocalSync();
    // The server answers again: what is still missing is asked now and not at its next round, which is up to a minute away
    // for System Health. A request that still hangs gives up its turn
    if (wasSilent && !silent) {
        (mt.failed ? ['overview', 'health'] : ['health']).forEach((source) => { mt.busy[source] = false; mtLoad(source); });
        if (typeof loadIncidents === 'function') loadIncidents(true, true);
    }
}

// what the page knows about the database, for the panel's state (maintenanceLocal.judge) and for whether to ask the route
function mtLocalSigns() {
    // Check now clears mt.failed but brings no week or timeline, so only a new overview answer counts as read
    return { local: mt.local, mode: mt.localMode, now: mtNow(), silent: mt.silent === true, overview: mt.overview, overviewFailed: mt.failed || mt.overviewStale === true, failStatus: mt.failStatus,
        overviewFrom: mt.overviewFrom, overviewWaitMs: mt.overviewSince ? mtNow() - mt.overviewSince : 0,
        incidentsStatus: typeof incidentsErrorStatus === 'undefined' ? null : incidentsErrorStatus };
}

// The database panel under the band. GET /maintenance/local needs no database, and it is asked only while a sign of a
// database fault is on the page: one request at a time and no more often than maintenanceLocal.due allows
function mtLocalPaint() {
    const box = document.getElementById('mt-local');
    if (!box) return;
    const when = typeof miAt === 'function' ? (ms) => miAt(new Date(ms).toISOString()) : null;
    const panel = maintenanceLocal.view(mt.local, { mode: mt.localMode, unread: maintenanceLocal.unread(mtLocalSigns()), passedMs: mtNow() - mt.localAt, when });
    const html = maintenanceLocal.html(panel, escapeHtml);
    // who to call comes with this answer, so it is there while the database is down
    const shown = typeof withItSupport === 'function' ? withItSupport(html, mt.local ? mt.local.itSupport : null) : html;
    if (mt.localHtml !== shown) {
        const held = document.activeElement, onIt = held && held.dataset && held.dataset.act === 'call-it' && box.contains(held);
        mt.localHtml = shown;
        box.innerHTML = shown;
        const again = onIt ? box.querySelector('[data-act="call-it"]') : null; // the number keeps the keyboard
        if (again) again.focus({ preventScroll: true });
    }
    if (panel && typeof box.setAttribute === 'function') box.setAttribute('aria-label', panel.title);
    if (box.style) box.style.borderColor = mt.silent ? 'var(--l3-card-edge)' : ''; // the amber edge says that the database does not work now
    box.hidden = !html;
}

// quick: asked by the timer that follows two answers that disagree, so no other sign is needed
async function mtLocalSync(quick) {
    const page = document.getElementById('maintenance-page');
    if (!mt.built || mt.localBusy || !page || !page.classList.contains('active') || !sessionStorage.getItem('loggedUser')) return;
    const soon = quick === true;
    // while nothing else answers, this answer also shows whether the server does (mtPaint), so it is asked as often as in a fault
    const alone = mt.failed && !mt.live;
    if (!(soon || (alone && Number.isFinite(mt.liveStatus)) || maintenanceLocal.hint(mtLocalSigns())) || !maintenanceLocal.due(alone && !soon ? null : mt.local, mtNow() - mt.localAsked, soon)) return;
    mt.localBusy = true;
    const asked = mtNow();
    mt.localAsked = asked;
    const last = mt.localVotes[mt.localVotes.length - 1];
    try {
        // the route answers in about 1.5 s; one that hangs is given up before the next question (every 9 s)
        const data = await mtAsk('/api/admin/maintenance/local', 8000);
        mt.local = data.local || null;
        // its ages count from the question, so a slow answer never reads newer than it is
        mt.localAt = asked; mt.localHeard = true;
        mt.localVotes = maintenanceLocal.vote(mt.localVotes, mt.local, mtNow());
    } catch (err) {
        mt.localHeard = false;
        // signed out: the sign in page takes over. Any other failure keeps the last answer, and the panel says how old it is
        if (err.status === 401) {
            mt.local = null; mt.localVotes = []; mt.localMode = null;
            clearTimeout(mt.localSoon); mt.localSoon = 0;
            mtLocalPaint();
            return;
        }
    } finally {
        mt.localBusy = false;
    }
    const was = mt.localMode;
    mt.localMode = maintenanceLocal.judge(was, mt.localVotes, mtLocalSigns());
    // the database answers again: what the page could not read is asked once more, without waiting for the next round
    if (mt.localMode === 'back' && was !== 'back') {
        mtLoad('overview');
        if (typeof loadIncidents === 'function') loadIncidents(true);
    }
    // a new answer that disagrees: the next question goes out at once, so one short blip neither shows nor ends the
    // panel. A request that failed brings no new answer, so it sets no quick question
    clearTimeout(mt.localSoon);
    const fresh = mt.localVotes[mt.localVotes.length - 1] !== last;
    mt.localSoon = fresh && maintenanceLocal.soon(mt.localMode, mt.localVotes) ? setTimeout(() => { mt.localSoon = 0; mtLocalSync(true); }, maintenanceLocal.againMs(mt.local)) : 0;
    mtPaint();
}

function mtPaintLive() {
    if (!incidentsPageOpen()) return;
    const l = mt.live, v = l ? { cpu: l.cpu, mem: l.memory && l.memory.percent, gpu: l.gpu && l.gpu.percent, disk: l.disk && l.disk.percent } : {};
    // the twin's bars move only when a reading changed, so a steady reading draws no frames
    mt.bars = v;
    const key = JSON.stringify(v);
    // a past moment in the playback shows the readings saved then (mtPlayGo), so the live ones wait until it ends
    if (mt.twin && key !== mt.barsKey && !mt.play) mt.twin.setBars(v);
    mt.barsKey = key;
    mtTwinMore();
    MT_READ.forEach(([k]) => {
        const el = mt.el.hw[k], x = Number.isFinite(v[k]) ? Math.round(mtClamp(v[k], 0, 100)) : null, text = x === null ? 'n/a' : x + '%';
        if (el.b.dataset.v === text) return;
        el.b.dataset.v = text;
        el.b.innerHTML = x === null ? 'n/a' : x + '<small>%</small>';
        el.u.style.width = (x || 0) + '%';
    });
}

// One request with a time limit. After waitMs it is stopped and ends as an error with late set, so an answer that comes
// after that is never used
function mtAsk(url, waitMs, options) {
    const stop = typeof AbortController === 'function' ? new AbortController() : null;
    let timer = 0;
    const late = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            reject(Object.assign(new Error('No answer in time'), { late: true }));
            if (stop) stop.abort();
        }, waitMs);
    });
    const answer = incidentsFetch(url, { cache: 'no-store', ...options, ...(stop ? { signal: stop.signal } : {}) });
    return Promise.race([answer, late]).finally(() => clearTimeout(timer));
}

// Nobody knows from here which PC is the one without a network, and the kiosk starts when somebody signs in to Windows on the server PC
const MT_LOST_HELP = 'If this lasts, look whether this PC is on the network, and whether the server PC is on, signed in to Windows and on the network. If they are, call IT support.';
// The state of the kiosk could not be read, and the page says so instead of the last state
function mtLost(err) {
    mt.failed = true; mt.failStatus = err.status || null;
    mt.failText = err.status ? err.message : err.late ? 'The Maintenance overview could not be read in time. The page tries again every 10 seconds.' : 'Cannot reach the server. The page tries again every 10 seconds.';
}

async function mtLoad(source) {
    if (mt.busy[source]) return;
    mt.busy[source] = true;
    const from = mtNow();
    // each request has a number. Check now takes the turn of an older overview request, whose end then changes nothing
    const ask = (mt.asks[source] || 0) + 1;
    mt.asks[source] = ask;
    const mine = () => mt.asks[source] === ask;
    const url = source === 'overview' ? '/api/admin/maintenance/overview' : source === 'health' ? '/api/admin/health?all=1' : '/api/admin/hardware/live';
    // how long an overview request has been waiting is one of the signs of a database fault (mtLocalSync)
    if (source === 'overview') mt.overviewSince = from;
    try {
        // the server answers the overview in about 1.5 s. Its slowest health check (mail) can take 15 s, and while the
        // database hangs the health checks may give no answer at all. A request that is given up frees the next round
        // (overview 10 s, health 60 s)
        const data = await mtAsk(url, source === 'health' ? 20000 : 8000);
        if (!mine()) return;
        if (source === 'overview') {
            // overviewFrom: the database panel ends only on an overview asked after the database answered again
            mt.overview = data.overview; mt.failed = false; mt.overviewStale = false; mt.failStatus = null; mt.overviewFrom = from; mt.overviewReadAt = mt.stateReadAt = Date.now();
            mt.header = { ...data.overview, readAt: mt.stateReadAt };
        } else if (source === 'health') {
            mt.health = mt.healthLast = data.health && data.health.checks;
            mt.healthStale = false;
            mt.healthAt = data.health ? data.health.checkedAt || null : null;
        } else { mt.live = data.live; mt.liveStatus = null; }
    } catch (err) {
        if (!mine() || err.status === 401) return;
        // no answer in time is not an answer: the overview counts as not read, never as read and empty
        if (source === 'overview') {
            mtLost(err);
            mt.overviewStale = true; mt.overviewFrom = from;
        } else if (source === 'health') { mt.health = null; mt.healthStale = true; } else { mt.live = null; mt.liveStatus = err.status || 0; }
    } finally {
        if (mine()) {
            mt.busy[source] = false;
            if (source === 'overview') { mt.loaded = true; mt.overviewSince = 0; }
        }
    }
    // while the overview has no answer, the PC readings show whether the server still answers (mtPaint)
    if (source === 'live' && !mt.failed) mtPaintLive(); else mtPaint();
    if (source === 'overview' && !mt.failed) mtDatabaseTurned(mt.overview);
}

function loadMaintenance() {
    mtBuild();
    mt.localHeard = false; // an answer from before the page was left does not show that the server answers now
    mtPaint();
    mtLoad('overview');
    mtLoad('health');
    mtLoad('live');
}

function startMaintenancePolling() {
    if (mtTimer) return;
    mtTimer = setInterval(() => {
        const page = document.getElementById('maintenance-page');
        if (!page || !page.classList.contains('active') || !sessionStorage.getItem('loggedUser')) return;
        mtTick++;
        mtLoad('live');
        if (mtTick % 2 === 0) mtLoad('overview');
        if (mtTick % 12 === 0) mtLoad('health');
        // the ages in the panel move on, and a request that hangs on the database is noticed without a repaint
        mtLocalPaint();
        mtLocalSync();
    }, 5000);
}

async function mtCheckNow() {
    if (mt.checking) return;
    mt.checking = true;
    mtPaint();
    let done = false;
    try {
        // the longest path check takes 39 s: four steps of at most 6 s (runner.js) and the test sign off of at most 15 s
        // (saveCheck.js)
        const data = await mtAsk('/api/admin/maintenance/check-now', 45000, { method: 'POST', body: '{}' });
        mt.overview = Object.assign({}, mt.overview || {}, data.status);
        mt.failed = false; mt.loaded = true; mt.stateReadAt = Date.now(); done = true;
    } catch (err) {
        if (err.status !== 401) showNotification(err.status ? err.message : err.late ? 'Check now gave no answer in 45 seconds. If the check still ends, the Maintenance page shows its result by itself.' : 'The check could not start: the server did not answer. Try again.', 'error');
    } finally {
        mt.checking = false;
        mtPaint();
    }
    if (done) {
        Object.keys(MT_NODES).filter((id) => MT_NODES[id].steps).forEach((id) => { const el = mt.el.node[id]; el.classList.remove('is-lit'); void el.offsetWidth; el.classList.add('is-lit'); });
        // the timeline's health checks, the disk prediction and the run count come with the overview only. An overview
        // request that is still out is older than this check, so a new one takes its turn
        mt.busy.overview = false;
        mtLoad('overview');
        if (typeof maintenanceBurst !== 'undefined') maintenanceBurst.follow(); // <Jun Kai/> the open fault panel says the same as the band above it
        // the page was left while the check ran: the header asks for the new state now and not up to a minute later
        if (!incidentsPageOpen()) refreshMaintenanceDot(true);
    }
}

// The database stopped answering, or answers again: the newest check shows it (backend databaseWatch.js runs one then). What the page
// read before that is asked again at once, or its parts would disagree until their next rounds. The incident of an outage is written
// a moment after the check that ends it, so the list is asked once more
function mtDatabaseTurned(o, onceMoreMs = 5000) {
    const step = ((o && o.lastRun && o.lastRun.steps) || []).find((x) => x && x.key === 'db');
    if (!step || !['ok', 'warn', 'down'].includes(step.state)) return;
    const down = step.state === 'down', turned = mt.dbDown !== undefined && mt.dbDown !== down;
    mt.dbDown = down;
    if (!turned) return;
    const again = () => {
        if (!sessionStorage.getItem('loggedUser')) return;
        if (incidentsPageOpen()) {
            mt.busy.health = false; // one that is still out is older than the change, so a new one takes its turn
            mtLoad('health');
            loadIncidents(true);
        } else {
            refreshIncidentsBadge(true);
            if (typeof dashboardBoard !== 'undefined') dashboardBoard.again();
        }
    };
    again();
    setTimeout(again, onceMoreMs);
}

// the small button in the admin header: the same verdict as the page, asked every 20 seconds on any page
const MT_DOT_MS = 20000;
function mtPaintDot(v) {
    const dot = document.getElementById('mt-status');
    if (!dot) return;
    // a fault stays red in the header while its fix runs, until the server answers again
    const was = dot.dataset.s, s = v.grey ? 'off' : v.base === 'fixing' ? (v.back ? 'warn' : 'fault') : v.base || v.s;
    dot.hidden = false;
    dot.dataset.s = s;
    document.getElementById('mt-status-word').textContent = v.dot || v.pill;
    document.getElementById('mt-status-tip').textContent = [v.text, v.came || v.real].filter(Boolean).join(' ') + ' Click to open Maintenance & Diagnostics.';
    dot.setAttribute('aria-label', 'Maintenance: ' + (v.dot || v.pill) + '. Open Maintenance & Diagnostics');
    if (typeof dashboardWidgets !== 'undefined') dashboardWidgets.signOff({ s, text: v.text, sub: v.sub || '', real: v.real || '', came: v.came || '', checks: v.checks || '', grey: !!v.grey, unsaved: !!v.warns });
    if (s === 'fault' && was && was !== 'fault') { dot.classList.remove('is-new'); void dot.offsetWidth; dot.classList.add('is-new'); }
}

// The same button on the other pages, painted again when the status or the list of open incidents there is new. The list tells
// where the fix of a kiosk server that is down stands
function mtPaintHeader() {
    if (typeof miHeader === 'function' && miHeader() !== mt.header) return; // no status, or one that is too old
    mtPaintDot(maintenanceVerdict.verdict(mt.header, { kiosk: typeof miHeaderKiosk === 'function' ? miHeaderKiosk(mt.header) : undefined }));
}

// land is 'sign-in' (also a kept sign-in in a new tab), or 'load' when the admin address is opened again in the same
// tab while still signed in: then an open fault takes every role to this page instead of the Dashboard (mtShouldLand)
async function refreshMaintenanceDot(force, land) {
    if (!sessionStorage.getItem('loggedUser')) return;
    if (!mtDotTimer) mtDotTimer = setInterval(() => refreshMaintenanceDot(), MT_DOT_MS);
    // while the page is open, its own poll keeps the dot up to date
    const page = document.getElementById('maintenance-page');
    if (force !== true && page && page.classList.contains('active')) return;
    const from = mtNow(), ask = ++mtDotAsked;
    // the open page reads the state itself, and an overview or a question here that was asked later knows more than this answer
    const old = () => ask < mtDotSaid || (incidentsPageOpen() && mt.loaded) || (mt.overviewFrom !== null && mt.overviewFrom > from);
    try {
        const data = await mtAsk('/api/admin/maintenance/status', 8000);
        if (!old()) {
            mtDotSaid = ask;
            mt.header = { ...data.status, readAt: Date.now() }; // the number in the menu goes by it too (miHeader in maintenanceIncidents.js)
            mtPaintHeader();
            if (typeof incidentsBadgeAgain === 'function') incidentsBadgeAgain();
            // the page opens with the overview it kept: a click on a red button must not show the old green one first
            if (mt.overview) { mt.overview = Object.assign({}, mt.overview, data.status); mt.stateReadAt = Date.now(); }
            mt.failed = false;
            mtDatabaseTurned(data.status);
        }
        if (land && mtShouldLand(data.status, land)) openIncidentsPage();
    } catch (err) {
        if (err.status === 401 || old()) return;
        mtDotSaid = ask;
        mt.header = null;
        mtPaintDot(maintenanceVerdict.verdict(null, { failed: true }));
        mtLost(err);
        // nobody asks for the PC readings while another page is open, so the old ones do not show that the server answers
        mt.live = mt.liveStatus = null; mt.localHeard = false;
    }
}

// only while the Dashboard is still showing and the address names no page, never on a refresh (a refreshed Dashboard
// stays), and a fault marked as a false alarm does not count. A kiosk server that is down counts: the path check
// cannot see it, so it comes with the status as kioskDown.
function mtShouldLand(o, land) {
    const visit = window.performance && performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
    if (land === 'load' && visit && visit.type === 'reload') return false;
    const dashboard = document.getElementById('dashboard-page');
    if (location.hash || !dashboard || !dashboard.classList.contains('active')) return false;
    return !!(o && ((o.kioskDown && !o.kioskDown.gone) || (Array.isArray(o.faults) && o.faults.some((f) => f && !f.quiet))));
}

// Map | Live twin. The map is the first view on every visit. The 3D view loads the first time it is asked for, and a
// browser that cannot draw it stays on the map with a note that says why.
function mtSetView(view) {
    const E = mt.el, twin = view === 'twin' && !mt.twinDead;
    E.view.map.setAttribute('aria-pressed', String(!twin));
    E.view.twin.setAttribute('aria-pressed', String(twin));
    E.views.classList.toggle('is-twin', twin);
    E.twin.hidden = !twin;
    if (!twin) { mtTwinSmaller(); mtPlayEnd(); }
    mtTwinStep(null, 'end');
    mtFitHead();
    if (twin && !mt.twinLoad) mt.twinLoad = mtTwinLoad();
}

// the larger view: the twin itself moves into the window, with its playback, and back when the window closes
function mtTwinLarger() {
    const box = document.getElementById('mt-twin-large');
    if (box.open || mt.el.twin.hidden) return;
    mtQ('.va-dialog-inner', box).append(mt.el.twin);
    box.showModal();
    mtTwinKeepOff();
    mtTwinMore();
}

function mtTwinIsLarge() {
    const box = document.getElementById('mt-twin-large');
    return !!box && box.open;
}

// the larger view has room for one more line of names and values on each label (maintenanceTwinPlan.details); in the card,
// where the labels stay small, there is none. During the playback it holds the values of that moment only
function mtTwinMore() {
    if (!mt.twin || !mt.twinIn) return;
    const p = mt.play, w = typeof rf === 'object' && rf ? rf : null;
    // while the server gives no answer, what was read before is old, so no value stands there (a playback keeps its saved ones)
    if (!mtTwinIsLarge() || (!p && (mt.failed || mt.twinIn.silent))) { mt.twin.setMore(null); return; }
    try {
        mt.twin.setMore(p ? (p.data && p.t !== null ? maintenancePlayback.details(p.data, p.t) : null) : maintenanceTwinPlan.details({ o: mt.twinIn.o, health: mt.health, healthAt: mt.healthAt, live: mt.live,
            walls: w && w.walls, display: w ? w.display : '', now: typeof rfNow === 'function' ? rfNow() : Date.now() }));
    } catch (err) {
        // the line is extra: the twin keeps working without it
        console.error('Live twin values:', err);
    }
}

// what the labels of the 3D view keep off: the note in the corner (the time of the moment during a playback) and, in the
// card, the title row that lies over the far end of the scene
function mtTwinKeepOff() {
    if (!mt.twin) return;
    const E = mt.el, tag = E.play.tag;
    mt.twin.setAvoid([tag.hidden ? E.turn : tag].concat(mtTwinIsLarge() ? [] : [E.title, E.more, E.switcher]));
}

// its title says what the picture is about. The sentence of the band is about now, also beside a past picture
function mtTwinLargeSay() {
    document.getElementById('mt-twin-large-title').textContent = mt.play ? 'Playback of a past moment' : 'Live twin';
    document.getElementById('mt-twin-large-say').textContent = (mt.play ? 'Now: ' : '') + document.getElementById('mt-verdict').textContent;
}

function mtTwinSmaller() {
    const box = document.getElementById('mt-twin-large');
    if (box && box.open) box.close();
}

// asked on a spare canvas first, so a browser with 3D graphics switched off never downloads three.js
function mtHasWebGL() {
    try {
        const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
        const spare = gl && gl.getExtension('WEBGL_lose_context');
        if (spare) spare.loseContext();
        return !!gl;
    } catch {
        return false;
    }
}

// the 3D view's part names against the map's box names
const MT_TWIN_PART = { admin: 'admin', kiosk: 'kiosk', db: 'database', ai: 'ai', archive: 'archive', hw: 'pc', tree: 'tree', pledge: 'pledge', email: 'email' };

async function mtTwinLoad() {
    if (!mtHasWebGL()) return mtTwinFail('The live twin needs 3D graphics (WebGL), and this browser has them switched off. The map shows the same parts.');
    let m;
    // the shared 3D runtime file also holds a mesh decoder that starts WebAssembly as soon as the file loads. The admin
    // page's security policy blocks WebAssembly and the twin never uses that decoder, so WebAssembly is hidden while the
    // file loads (the decoder then switches itself off) and put back straight after. Nothing else on this page uses it
    const wasm = window.WebAssembly;
    try {
        window.WebAssembly = undefined;
        m = await import('/admin/js/twin/maintenanceTwin.js');
    } catch {
        return mtTwinFail('The live twin could not load in this browser. The map shows the same parts. Reload the page to try again.');
    } finally {
        window.WebAssembly = wasm;
    }
    if (mt.twinDead) return;
    const stage = document.getElementById('mt-twin-stage'), canvas = document.getElementById('mt-twin-canvas');
    mt.twin = m;
    mtQ('.mt-twin-wait', stage).hidden = true;
    mtTwinKeepOff();
    // a click on a part in the 3D view opens the same card as its box on the map
    m.setPick((id) => {
        // the cards show what is true now, so a past moment in the playback opens none
        if (mt.play) return;
        const node = MT_TWIN_PART[id] || (/^t\d$/.test(id) ? 'tablets' : null);
        // the card opens on the page, so the larger view makes room for it
        if (node && typeof miShowPart === 'function') { mtTwinSmaller(); miShowPart(node); }
    });
    m.setBars(mt.bars || null, 0);
    mtTwinRepaint();
    // the graphics card can drop the 3D view (a driver update, too many tabs), so the map takes over until a reload
    canvas.addEventListener('webglcontextlost', () => mtTwinFail('The 3D view stopped because the graphics card reset. The map shows the same parts. Reload the page to open the live twin again.'));
    const theme = new MutationObserver(() => m.refreshTheme());
    theme.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    // the scene only draws while it is on screen: not behind the map, on another admin page or scrolled away
    // each time the 3D view comes on screen it plays the newest real events once, so a visitor sees the lines move
    const seen = new IntersectionObserver((list) => {
        if (list[list.length - 1].isIntersecting) { m.show(); mt.twinSeen = null; mtTwinEvents(); mtTwinReplayNow(); } else { m.hide(); mtTwinStep(null, 'end'); }
    });
    seen.observe(stage);
    mt.twinStop = () => { theme.disconnect(); seen.disconnect(); m.hide(); };
}

function mtTwinFail(text) {
    const E = mt.el;
    mt.twinDead = true;
    mt.twinReplay = null;
    mt.play = null;
    mtPlayShow(false);
    if (mt.twinStop) mt.twinStop();
    mt.twin = null;
    // a disabled button drops the keyboard focus, so it moves to Map
    if (document.activeElement === E.view.twin) E.view.map.focus();
    E.view.twin.disabled = true;
    E.note.textContent = text;
    E.note.hidden = false;
    mtSetView('map');
}

// the twin draws the same data as the map: the check, the open incidents and System Health, plus the wall screens from
// the Recent feedback card (maintenanceSubmissions.js), on the server's clock
// During the playback the twin draws the chosen past moment instead (maintenancePlayback.js). This is the only place that
// picks between the two, so a poll that repaints the page in the middle of the playback keeps the past moment
function mtTwinRepaint() {
    if (!mt.twin || !mt.twinIn) return;
    const w = typeof rf === 'object' && rf ? rf : null;
    try {
        if (mt.play) {
            const p = mt.play;
            if (p.data && p.t !== null) mt.twin.paint(maintenancePlayback.model(p.data, p.t, { tones: typeof mtIncidentTones === 'function' ? mtIncidentTones : null }).twin);
            else if (p.word) mt.twin.paint(maintenancePlayback.blank(p.word));
        } else {
            mt.twin.paint(maintenanceTwinPlan.model(Object.assign({}, mt.twinIn, {
                health: mt.health, last: mt.healthLast, failed: mt.twinIn.lost,
                walls: w && w.walls, display: w ? w.display : '', wallsLoaded: !!(w && w.loaded),
                now: typeof rfNow === 'function' ? rfNow() : Date.now()
            })));
        }
    } catch (err) {
        // the map and the Recent feedback card keep working whatever goes wrong in the 3D view
        console.error('Live twin:', err);
        mtTwinFail('The live twin stopped because of an error. The map shows the same parts. Reload the page to open the live twin again.');
        return;
    }
    mtTwinMore();
    mtTwinEvents();
}

// the coloured lines: a new path check walk, a new System Health round and each tablet heartbeat since the last look.
// What was seen moves on while the 3D view is hidden too, so coming back plays only what is new
function mtTwinEvents() {
    if (!mt.twin || !mt.twin.play || !mt.twinIn) return;
    try {
        const r = maintenanceTwinPlan.events(mt.twinSeen || null, { run: mt.twinIn.o && mt.twinIn.o.lastRun, checkedAt: mt.healthAt || null, checks: mt.health });
        // what was seen moves on during the playback too, so going back to live does not play what came in meanwhile
        mt.twinSeen = r.seen;
        if (r.list.length && !mt.el.twin.hidden && !mt.play) mt.twin.play(r.list, mtTwinStep);
    } catch (err) {
        // the lines are extra: the twin and the map keep working without them
        console.error('Live twin lines:', err);
    }
}

// a dot in the live twin for each new feedback from the Recent feedback card; a click on its chip opens that journey
function mtTwinSignoffs(items) {
    // a live dot would not belong to the past moment the playback shows
    if (!mt.twin || !mt.twin.pulse || !mt.twinIn || mt.play) return;
    try {
        const plans = maintenanceTwinPlan.signoffs(items, { now: typeof rfNow === 'function' ? rfNow() : Date.now(), busy: mt.twin.dotsBusy(), ids: mt.twin.dotIds() });
        if (plans.length) mt.twin.pulse(plans, (id) => { if (typeof rfOpen === 'function') { mtTwinSmaller(); rfOpen(id); } });
    } catch (err) {
        // a dot is extra: the twin and the card keep working without it
        console.error('Live twin dots:', err);
    }
}

// an email or a wall time the server added to a feedback after its row was written: each one is drawn once as a line in
// the live twin (maintenanceTwinPlan.stages). Like a dot, it is dropped while the playback shows a past moment
function mtTwinStages(plays) {
    if (!mt.twin || !mt.twin.play || !mt.twinIn || mt.play) return;
    try {
        mt.twin.play(maintenanceTwinPlan.stageEvents(plays, { ids: mt.twin.dotIds() }));
    } catch (err) {
        console.error('Live twin steps:', err);
    }
}

// "Replay in the twin" in a feedback's journey (maintenanceSubmissions.js): the Live twin view opens and scrolls on
// screen, and that one feedback runs again as a dot with its real step times. The dot waits until the view has loaded
// and is on screen, because a hidden view draws nothing, and is dropped if that takes longer than MT_REPLAY_WAIT_MS.
const MT_REPLAY_WAIT_MS = 15000;
function mtTwinCanReplay() { return !mt.twinDead && !!mt.el; }
function mtTwinReplay(item, label) {
    if (!mtTwinCanReplay()) return;
    // a replay is a live event, so it ends the playback first
    mtPlayEnd();
    mt.twinReplay = { item, label, at: Date.now() };
    mtSetView('twin');
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    mt.el.twin.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
    // the keyboard focus moves to the Live twin button, so Tab goes on from the view the dot runs in
    if (!mt.twinDead) mt.el.view.twin.focus({ preventScroll: true });
    mtTwinReplayNow();
}
function mtTwinReplayNow() {
    const r = mt.twinReplay;
    if (!r || !mt.twin || !mt.twin.isShown || !mt.twin.isShown()) return;
    mt.twinReplay = null;
    if (Date.now() - r.at > MT_REPLAY_WAIT_MS) return;
    try {
        const plans = maintenanceTwinPlan.replay(r.item, { busy: mt.twin.dotsBusy(), ids: mt.twin.dotIds(), label: r.label });
        if (plans.length) mt.twin.pulse(plans, (id) => { if (typeof rfOpen === 'function') { mtTwinSmaller(); rfOpen(id); } });
    } catch (err) {
        console.error('Live twin replay:', err);
    }
}

// "Play back 24 h" under the live twin: a slider over the saved history of the last 24 hours (System Health rounds,
// path walks and incidents, from /api/admin/maintenance/playback) shows how the parts looked at each saved moment.
// The slider stops only at saved moments, and the stretches with nothing saved are marked on its track. While it is
// open no live dot runs and the part cards stay shut; Back to live, the Map view or a replay ends it.
const MT_PLAY_SPAN_MS = 24 * 60 * 60 * 1000;
// a saved moment further than this from a clicked moment is not "that time" any more
const MT_PLAY_NEAR_MS = 15 * 60 * 1000;
// 8 days are kept, so a weekday can be there twice: the older one has its date
const mtPlayClock = (ms) => new Date(ms).toLocaleString('en-SG', { weekday: 'short', ...(mtPlayNow() - ms > 6 * 86400000 ? { day: 'numeric', month: 'short' } : {}), hour: 'numeric', minute: '2-digit' });
// The three stops of an incident (maintenancePlayback.incidentStops), for the incident open at the moment shown. The
// incident stays chosen while its stops are used, so the row does not vanish once "5 min before" lands outside it.
const MT_STOP_KEYS = ['before', 'worst', 'after'];
const MT_STOP_WORDS = { before: '5 min before', worst: 'Worst moment', after: '5 min after' };
const MT_STOP_WHY = { 'not-saved': 'not saved then', 'too-old': 'older than the 8 days kept', open: 'still open', 'not-yet': 'not reached yet' };
const MT_STOP_SAY = { before: '5 minutes before the incident opened. ', worst: 'The worst saved moment while the incident was open. ', opened: 'The first saved moment after the incident opened. ',
    lead: 'The failed check just before the incident opened. ', fine: 'No check that was saved while the incident was open found a fault. ',
    part: 'No saved check of these 24 hours found a fault, and the incident stayed open after them. ' };
const MT_PLAY_LOAD_MS = 1000; // a short load does not change the picture
const mtPlayNow = () => Math.floor(typeof rfNow === 'function' ? rfNow() : Date.now());

function mtPlayWire() {
    const P = mt.el.play, stage = mtQ('.mt-twin-stage', mt.el.twin);
    P.tag = document.createElement('span');
    P.tag.className = 'mt-play-tag';
    P.tag.hidden = true;
    stage.appendChild(P.tag);
    P.open.addEventListener('click', () => mtPlayStart());
    P.live.addEventListener('click', () => { mtPlayEnd(); P.open.focus(); });
    P.all.addEventListener('click', mtPlayAll);
    P.inc.addEventListener('click', (e) => { const b = e.target.closest('button[data-stop]'); if (b && !b.disabled) mtPlayStop(b.dataset.stop); });
    P.range.addEventListener('input', () => mtPlayGo(Number(P.range.value)));
    // the arrow keys step from one saved moment to the next, because a step of the slider itself is one millisecond
    P.range.addEventListener('keydown', (e) => {
        const p = mt.play;
        if (!p || !p.stops.length) return;
        const points = p.points || p.stops, i = points.indexOf(p.t), last = points.length - 1;
        const to = { ArrowLeft: i - 1, ArrowDown: i - 1, ArrowRight: i + 1, ArrowUp: i + 1, PageDown: i - 10, PageUp: i + 10, Home: 0, End: last }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        mtPlayGo(points[Math.max(0, Math.min(last, to))]);
    });
}

function mtPlayShow(on, text) {
    const P = mt.el && mt.el.play;
    if (!P) return;
    P.box.hidden = !on;
    P.open.hidden = on;
    // the legend is about the live dots and lines, which the playback does not show
    P.legend.hidden = on;
    P.say.textContent = text || '';
    mtTwinLargeSay();
    P.all.hidden = true;
    if (!on) {
        P.tag.hidden = true;
        P.gaps.textContent = '';
        P.marks.textContent = '';
        P.when.textContent = '';
        P.inc.hidden = true;
        mt.el.turn.hidden = false;
        mtTwinKeepOff();
    }
}

// at: a past moment to open at (a click on the Maintenance timeline), or nothing for the last 24 hours. block: the
// timeline block that was clicked ({ from, to }) when it had a warning or a failure, so the slider lands on its worst
// saved moment instead of the clicked spot. pin: { inc, stop } when an incident stop outside the loaded stretch asked
// for the stretch around it, so the playback lands on that stop and keeps the incident chosen. { id }: an incident that
// opened at that moment (mtPlayIncident). { sign }: the row of a sign off that was answered then (mtPlaySignOff)
async function mtPlayStart(at, block, pin) {
    if (mt.play || !mt.twin || mt.twinDead) return;
    const now = Math.max(mtPlayNow(), pin ? at : 0);
    const asked = Number.isFinite(at) ? maintenanceLanes.playWindow(Math.min(at, now), now) : null;
    if (Number.isFinite(at) && !asked) return;
    const to = asked ? asked.to : now, from = asked ? asked.from : to - MT_PLAY_SPAN_MS;
    const stretch = to < now ? 'the 24 hours around ' + mtPlayClock(at) : 'the last 24 hours';
    const my = mt.play = { data: null, from, to, t: null, stops: [], pin: pin && pin.inc ? pin.inc : null, sign: pin && pin.sign ? { row: pin.sign, at } : null };
    const P = mt.el.play;
    // the dots and lines in flight belong to now, so they stop, and a replay still waiting is dropped
    mt.twin.stopMotion();
    mt.twinReplay = null;
    mt.twin.setBars(null, 0, '');
    mtTwinMore();
    P.range.disabled = true;
    P.box.setAttribute('aria-label', 'Playback of ' + stretch);
    mtPlayShow(true, 'Loading ' + stretch + '...');
    P.range.focus({ preventScroll: true });
    // no past moment is drawn: the word stands at every part instead of the state of now
    const blank = (word) => { my.word = word; mtTwinRepaint(); };
    setTimeout(() => { if (!my.data && !my.word) blank('Loading'); }, MT_PLAY_LOAD_MS);
    try {
        const data = await incidentsFetch('/api/admin/maintenance/playback?from=' + from + '&to=' + to);
        if (mt.play !== my) return;
        my.data = data.playback;
        my.from = my.data.from;
        my.to = my.data.to;
        my.stops = maintenancePlayback.stops(my.data, my.from, my.to);
        if (my.sign) my.points = maintenancePlayback.withStop(my.stops, at);
        if (!(my.points || my.stops).length) { P.say.textContent = 'Nothing was saved in ' + stretch + '.'; blank(maintenancePlayback.NOT_SAVED); return; }
        P.range.min = String(my.from);
        P.range.max = String(my.to);
        const span = my.to - my.from;
        P.gaps.innerHTML = maintenancePlayback.gaps(my.stops, my.from, my.to)
            .map(([a, b]) => '<i style="left:' + ((a - my.from) / span * 100).toFixed(2) + '%;width:' + ((b - a) / span * 100).toFixed(2) + '%"></i>').join('');
        // one small mark above the track for each feedback received in the stretch
        P.marks.innerHTML = maintenancePlayback.journeyTimes(my.data, my.from, my.to)
            .map((t) => '<i style="left:' + ((t - my.from) / span * 100).toFixed(2) + '%"></i>').join('');
        P.range.disabled = false;
        P.range.focus({ preventScroll: true });
        if (pin && pin.stop) { mtPlayStop(pin.stop, true); return; }
        if (my.sign) { mtPlayGo(at); return; }
        if (pin) { mtPlayOpening(my, pin.id, at); return; }
        const worst = block ? maintenancePlayback.worst(my.data, block.from, block.to) : null;
        mtPlayGo(Number.isFinite(worst) ? worst : asked ? Math.min(at, now) : my.stops[my.stops.length - 1]);
        // the slider can only stop at saved moments, so a click on a stretch with nothing saved says where it landed
        if (Number.isFinite(worst)) {
            P.say.textContent = 'The worst saved moment of the block you clicked. ' + P.say.textContent;
        } else if (asked && Math.abs(my.t - Math.min(at, now)) > MT_PLAY_NEAR_MS) {
            P.say.textContent = 'Nothing was saved at ' + mtPlayClock(at) + '. This is the nearest saved moment.';
        }
    } catch (err) {
        if (mt.play !== my || err.status === 401) return;
        P.say.textContent = err.status ? err.message : 'Cannot reach the server. Go back to live and try again.';
        blank('Could not be read');
    }
}

// a moment clicked on the Maintenance timeline: the live twin opens and plays back the saved stretch around it. Only
// the newest click goes on, and a switch back to the map while the twin still loads drops it.
let mtPlayAtTurn = 0;
async function mtPlayAt(at, block, pin) {
    if (!mtTwinCanReplay() || !Number.isFinite(at)) return;
    const turn = ++mtPlayAtTurn;
    mtPlayEnd();
    mt.twinReplay = null;
    // the button that asked can be gone with its file, so the keyboard waits at the view until the slider can take it. Before the view
    // is changed: a browser that draws no twin moves it on to the map (mtTwinFail)
    if (pin) mt.el.view.twin.focus({ preventScroll: true });
    mtSetView('twin');
    // the button can stand far below the note that says why this browser draws no twin
    if (mt.twinDead) { if (pin) mt.el.note.scrollIntoView({ block: 'nearest' }); return; }
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
    mt.el.twin.scrollIntoView({ block: 'center', behavior: calm ? 'auto' : 'smooth' });
    try { await mt.twinLoad; } catch { return; }
    if (turn !== mtPlayAtTurn || !mt.twin || mt.twinDead || mt.el.twin.hidden) return;
    mtPlayEnd();
    await mtPlayStart(at, block, pin);
}

// Whether the playback can open at a time that the server wrote down: this browser draws the twin and the time is still kept.
// Such a time has come, also when the clock of the page is a little behind
const mtPlayCan = (at) => mtTwinCanReplay() && !!maintenanceLanes.playWindow(at, Math.max(at, mtPlayNow()));

// "Show in the live twin" of an incident (maintenanceIncidents.js). Only its number and the time of its newest opening come
// from the page of now. The incident itself is read out of the stretch, so its words are the ones of then
async function mtPlayIncident(id, at) {
    if (mtPlayCan(at)) await mtPlayAt(at, null, { id });
}
// the first saved moment at or after the opening, because the one before it does not know the fault yet
function mtPlayOpening(p, id, at) {
    const say = mt.el.play.say, t = p.stops.find((s) => s >= at), opened = 'The incident opened on ' + mtPlayClock(at) + '. ';
    p.pin = maintenancePlayback.openedAs(p.data, id, at);
    mtPlayGo(t || p.stops[p.stops.length - 1], 'opened');
    if (!t) say.textContent = opened + (p.to - at > MT_PLAY_NEAR_MS ? 'Nothing was saved from then to ' + mtPlayClock(p.to) : 'No saved moment after that is read yet') + '. This is the last saved moment before it.';
    else if (t - at > MT_PLAY_NEAR_MS) say.textContent = opened + 'The first saved moment after that is ' + mtPlayClock(t) + '.';
    if (!p.pin) say.textContent = 'What is saved of that time does not hold this incident. ' + say.textContent;
}

// "Show in the live twin" of a sign off. row: its row of submission_traces, at: when its answer went out, or its arrival when it
// got none. That moment becomes one more stop (p.points), where this sign off always plays. The saved moments (p.stops) stay as they
// are, so the count, the holes on the track and the stops of an incident do not know it. false: it cannot be played back, and
// nothing has changed
function mtPlaySignOff(row, at) {
    if (!mtPlayCan(at)) return false;
    mtPlayAt(at, null, { sign: row });
    return true;
}

// stop: the incident stop that asked for this moment, so its button shows as pressed and the incident stays chosen
function mtPlayGo(want, stop, how) {
    const p = mt.play, P = mt.el.play;
    if (!p || !Number.isFinite(want)) return;
    const points = p.points || p.stops, t = maintenancePlayback.nearest(stop ? p.stops : points, want);
    if (t === null) return;
    p.t = t;
    P.range.value = String(t);
    const when = mtPlayClock(t);
    P.range.setAttribute('aria-valuetext', when);
    P.when.textContent = when;
    P.tag.textContent = 'Playback · ' + when;
    // the tag takes the place of the Drag to turn hint, so the labels keep off it the same way
    if (P.tag.hidden) { P.tag.hidden = false; mt.el.turn.hidden = true; mtTwinKeepOff(); }
    const fb = maintenancePlayback.journeysAt(p.data, points, t, MT_PLAY_DOTS, p.sign), said = maintenancePlayback.journeysSay(p.data, fb);
    P.all.hidden = !fb.more;
    P.all.textContent = 'Show all ' + (fb.items.length + fb.more);
    p.all = { from: fb.from, to: fb.to };
    const st = maintenancePlayback.stateAt(p.data, t), alarms = maintenancePlayback.alarmsSay(st.o.alarms);
    // a moment picked on the slider chooses the incident open then, unless the chosen one is still open in the same
    // stretch (a reopened incident is a new stretch, with its own three stops)
    if (!stop && st.incidents.length && !(p.pin && st.incidents.some((inc) => inc.id === p.pin.id && inc.openedAt === p.pin.openedAt))) p.pin = st.incidents[0];
    if (p.pin) p.pin = maintenancePlayback.pinAt(p.data, p.pin, t); // its title can change while it is open
    mtPlayStopsShow(p, stop);
    const n = p.stops.indexOf(t) + 1, saved = n ? 'Saved moment ' + n + ' of ' + p.stops.length : p.stops.length ? '' : 'No check was saved in these 24 hours';
    const sign = p.sign && p.sign.at === t ? (rfTotal(p.sign.row) === null ? 'When this sign off arrived. ' : 'When the answer to this sign off went out. ') : '';
    P.say.textContent = (stop === 'after' ? miStopAfter(p.pin) : stop ? MT_STOP_SAY[how || stop] : sign) + (p.pin && p.pin.over && !p.pin.away ? 'The newest check then did not find the fault any more. ' : '') + [saved, said, alarms].filter(Boolean).join(' · ');
    // the bars show the server PC readings of that minute, saved by the Hardware page sampler
    const load = maintenancePlayback.loadAt(p.data, t);
    if (mt.twin) mt.twin.setBars(load, 300, load ? 'saved then' : 'not saved then');
    mtTwinRepaint();
    // the dots of the moment before stop at once, and this moment's feedback runs once the slider has stayed still
    clearTimeout(p.settle);
    if (mt.twin) mt.twin.stopMotion();
    p.settle = setTimeout(() => mtPlayDots(p, t), MT_PLAY_SETTLE_MS);
}

// More came in up to this moment than the ones that play: all of them in the sheet of "Find a sign off" (maintenanceFind.js)
function mtPlayAll() {
    mtTwinSmaller();
    rfFindOpen(mt.el.play.all, 'all', mt.play.all);
}

// The feedback received up to a saved moment (since the moment before) runs again as dots with their real step times, as
// far as each had come by that moment, the chip saying when it came. Only a slider that is still open on the same moment plays them. A chip opens the
// journey, by the number of its feedback, because the feedback can be older than the Recent feedback list. No amber
// "slow" step shows here (maintenanceTwinPlan.past): that needs each step's usual time, which the playback does not load.
const MT_PLAY_DOTS = 3;
const MT_PLAY_SETTLE_MS = 350;
function mtPlayDots(my, t) {
    if (mt.play !== my || my.t !== t || !mt.twin || !mt.twin.pulse || typeof rfDotItem !== 'function') return;
    // the view can still be on its way into the window, and dots that nobody sees are lost
    if (mt.twin.isShown && !mt.twin.isShown()) { my.settle = setTimeout(() => mtPlayDots(my, t), MT_PLAY_SETTLE_MS); return; }
    try {
        const fb = maintenancePlayback.journeysAt(my.data, my.points || my.stops, t, MT_PLAY_DOTS, my.sign);
        const rows = fb.own ? [fb.own].concat(fb.items.filter((j) => j !== fb.own)) : fb.items;
        const items = rows.map(rfDotItem).filter((it) => Number.isFinite(it.receivedAt));
        const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit' });
        const plans = maintenanceTwinPlan.past(items, (it) => 'Then · ' + clock(it.receivedAt), t);
        const row = (id) => rows.find((t) => String(t.id) === id);
        if (plans.length) mt.twin.pulse(plans, (id) => { if (mt.play === my) { mtTwinSmaller(); rfOpen(id, row(id)); } });
    } catch (err) {
        // a past dot is extra: the playback keeps working without it
        console.error('Playback dots:', err);
    }
}

// the row of the chosen incident's three stops: a stop with no saved moment says why and cannot be pressed
function mtPlayStopsShow(p, current) {
    const P = mt.el.play;
    P.inc.hidden = !p.pin;
    if (!p.pin) return;
    P.incName.textContent = P.incName.title = maintenancePlayback.faultName(p.pin);
    maintenancePlayback.incidentStops(p.data, p.pin, mtPlayNow()).forEach((s) => {
        const b = P.inc.querySelector('[data-stop="' + s.key + '"]'), why = MT_STOP_WHY[s.state];
        if (!b) return;
        b.disabled = !!why;
        b.textContent = MT_STOP_WORDS[s.key] + (why ? ': ' + why : '');
        b.title = s.state === 'elsewhere' ? 'Loads the 24 hours around it' : '';
        b.setAttribute('aria-pressed', String(current === s.key));
    });
}

// a press on an incident stop: the saved moment of that stop, or the 24 hours around it when it is outside the
// stretch loaded. again: the stretch was just loaded for this stop, so it never loads once more
function mtPlayStop(key, again) {
    const p = mt.play, P = mt.el.play;
    if (!p || !p.pin || !p.data) return;
    const s = maintenancePlayback.incidentStops(p.data, p.pin, mtPlayNow()).find((x) => x.key === key);
    if (!s) return;
    if (s.state === 'saved') { mtPlayGo(s.t, key, s.how); return; }
    if (s.state === 'elsewhere' && !again) {
        const pin = { inc: p.pin, stop: key };
        mtPlayEnd();
        mtPlayStart(s.want, null, pin);
        return;
    }
    // the stretch came but the stop still has no saved moment: the nearest saved one, and why
    mtPlayGo(Number.isFinite(s.want) ? s.want : p.stops[p.stops.length - 1], key);
    P.say.textContent = MT_STOP_WORDS[key] + ': ' + (MT_STOP_WHY[s.state] || 'not saved then') + '. This is the nearest saved moment.';
}

function mtPlayEnd() {
    if (!mt.play) return;
    clearTimeout(mt.play.settle);
    // a past dot still running does not belong to now
    if (mt.twin) mt.twin.stopMotion();
    mt.play = null;
    mtPlayShow(false);
    if (mt.twin) mt.twin.setBars(mt.bars || null);
    mtTwinRepaint();
}

(() => {
    const dot = document.getElementById('mt-status');
    if (dot) dot.addEventListener('click', () => openIncidentsPage());
})();
// <Jun Kai end>
