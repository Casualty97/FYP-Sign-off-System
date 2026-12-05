// <Jun Kai start> The Maintenance & Diagnostics page (Role 3): the visitor path check drawn on a map of the kiosk's
// parts, the faults it found, its last 24 hours, Check now, and the small status button in the admin header. The words
// and states come from maintenanceVerdict.js; this file only draws them. Every role can open the page and press
// Check now. Each source loads and fails on its own: the check every 10 seconds, the PC readings every 5 seconds,
// System Health every minute, and the incidents only when a fault is clicked.
const MT_NODES = {
    tablets: { name: 'Tablets', icon: 'tablet', col: 'a', row: 1, about: 'The feedback tablets in the centre. Step 1 starts here, the way a visitor starts.' },
    admin: { name: 'Admin server', icon: 'server', col: 'k', row: 0, about: 'Runs these admin pages and keeps every fault the kiosk finds and what was done about it.' },
    ai: { name: 'Local AI', icon: 'brain', col: 'd', row: 0, about: 'Runs on the server PC and gives the AI adviser its suggestions. It needs no internet.' },
    kiosk: { name: 'Kiosk server', icon: 'monitor', col: 'k', row: 1, steps: ['start'] },
    database: { name: 'Database', icon: 'database', col: 'd', row: 1, steps: ['db', 'questions'] },
    pc: { name: 'Server PC', col: 'k', row: 2, about: 'The PC that runs the kiosk. The readings are live, the same as on the Hardware page. Click to open it.' },
    archive: { name: 'Archive', icon: 'archive', col: 'd', row: 2, about: 'Old visitor data is saved to a zip file before it is deleted. The visitor path does not use it.' },
    email: { name: 'Email', icon: 'mail', col: 'o', row: 0, steps: ['mail'] },
    tree: { name: 'Tree wall', icon: 'tree', col: 'o', row: 1, about: 'Shows a leaf for each visitor. It reads the database, but the visitor path does not check it.' },
    pledge: { name: 'Pledgeboard', icon: 'heart', col: 'o', row: 2, about: 'The pledge screen. The visitor path does not check it.' }
};
const MT_COLS = { a: ['tablets'], k: ['admin', 'kiosk', 'pc'], d: ['ai', 'database', 'archive'], o: ['email', 'tree', 'pledge'] };
const MT_ROWS = [['admin', 'ai', 'email'], ['tablets', 'kiosk', 'database', 'tree'], ['pc', 'archive', 'pledge']];
const MT_EDGES = ['ia', 'ke', 'dp', 'da', 'tk', 'kd', 'dt'];
// the line each step travels: a line is dashed when every step on it could not be checked
const MT_EDGE_STEPS = { tk: ['start'], kd: ['db', 'questions'], ke: ['mail'] };
const MT_READ = [['cpu', 'CPU'], ['mem', 'Memory'], ['gpu', 'GPU'], ['disk', 'Disk']];
const MT_LANES = [['path', 'Whole path'], ['start', '1 Start screen'], ['db', '2 Saves'], ['questions', '3 Questions'], ['mail', '4 Mail']];
const MT_BLOCK_WORD = { o: 'Passed', w: 'Needed a look', d: 'Failed', u: 'Unknown', '-': 'Not checked' };

const mt = { built: false, loaded: false, overview: null, failed: false, failText: '', health: null, live: null, checking: false, hover: null, busy: {}, el: {}, G: { x: {}, y: {}, w: {}, h: {}, W: 0 } };
let mtTimer = null, mtTick = 0, mtDotTimer = null;
const mtClamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const mtQ = (sel, root) => (root || document).querySelector(sel);

function mtBuild() {
    if (mt.built) return;
    const band = document.getElementById('mt-band'), pathEl = document.getElementById('mt-path');
    if (!band || !pathEl) return;
    mt.built = true;
    band.innerHTML = '<span class="mt-band-ic"></span><div class="mt-band-text"><strong id="mt-verdict"></strong><span id="mt-verdict-sub"></span></div>';
    const chip = (key) => { const st = maintenanceVerdict.STEP[key]; return '<span class="mt-sc" data-step="' + key + '"><em>' + st.n + '</em><span>' + st.chip + '</span><b></b></span>'; };
    const nodeHtml = (id) => {
        const N = MT_NODES[id];
        if (id === 'pc') return '<div class="mt-node mt-tile" data-node="pc" tabindex="0" role="link" aria-label="Server PC: CPU, memory, GPU and disk. Open Hardware">' + MT_READ.map((r) => '<span class="mt-hw" data-k="' + r[0] + '"><em>' + r[1] + '</em><b></b><i><u></u></i></span>').join('') + '</div>';
        return '<button type="button" class="mt-node' + (N.steps ? ' has-steps' : '') + '" data-node="' + id + '"><span class="mt-n-ic">' + uiIcon(N.icon, 16) + '</span><strong>' + N.name + '</strong><span class="mt-n-line"></span>' +
            (N.steps ? '<span class="mt-chips">' + N.steps.map(chip).join('') + '</span>' : '') + '</button>';
    };
    pathEl.innerHTML = '<div class="mt-map" id="mt-map"><svg class="mt-lines" aria-hidden="true"><rect class="mt-frame" rx="16"/>' + MT_EDGES.map((k) => '<path data-e="' + k + '"/>').join('') + '</svg>' +
        '<span class="mt-pc-label">Server PC</span><div class="mt-map-title"><h3>The visitor path</h3><span id="mt-path-when"></span></div>' +
        Object.keys(MT_NODES).map(nodeHtml).join('') + '<div class="mt-total" id="mt-total"><b></b><span></span></div></div><p class="mt-caption" id="mt-caption"></p>';
    const map = mtQ('#mt-map'), E = mt.el;
    Object.assign(E, { band, map, svg: mtQ('.mt-lines', map), frame: mtQ('.mt-frame', map), pcLabel: mtQ('.mt-pc-label', map), title: mtQ('.mt-map-title', map), total: mtQ('#mt-total'), caption: mtQ('#mt-caption'), when: mtQ('#mt-path-when'), node: {}, line: {}, chips: {}, edge: {}, chip: {}, hw: {} });
    Object.keys(MT_NODES).forEach((id) => { E.node[id] = mtQ('[data-node="' + id + '"]', map); E.line[id] = mtQ('.mt-n-line', E.node[id]); E.chips[id] = mtQ('.mt-chips', E.node[id]); });
    MT_EDGES.forEach((k) => { E.edge[k] = mtQ('[data-e="' + k + '"]', E.svg); });
    Object.keys(maintenanceVerdict.STEP).forEach((k) => { E.chip[k] = mtQ('.mt-sc[data-step="' + k + '"]', map); });
    MT_READ.forEach((r) => { const el = mtQ('.mt-hw[data-k="' + r[0] + '"]', map); E.hw[r[0]] = { b: mtQ('b', el), u: mtQ('u', el) }; });
    document.getElementById('mt-feed').innerHTML = '<div class="mt-feed-top"><h3>Faults</h3><button type="button" class="ui-link" id="mt-all-incidents">All incidents</button></div><div class="mt-feed-list" id="mt-feed-list"></div>';
    document.getElementById('mt-strip').innerHTML = '<div class="mt-feed-top"><h3>Last 24 hours</h3></div><div id="mt-strip-list"></div>';
    document.getElementById('mt-check').addEventListener('click', mtCheckNow);
    document.getElementById('mt-all-incidents').addEventListener('click', () => openIncidentsPage());
    document.getElementById('mt-feed-list').addEventListener('click', (e) => {
        const row = e.target.closest('[data-step]');
        if (row && row.dataset.incident) openIncidentsPage(row.dataset.incident);
        else if (row) mtOpenFault(row.dataset.step);
    });
    const openHardware = () => showPage('hardware');
    E.node.pc.addEventListener('click', openHardware);
    E.node.pc.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openHardware(); } });
    const hoverOf = (t) => { const n = t.closest && t.closest('.mt-node'); return n ? n.dataset.node : null; };
    const setHover = (id) => { if (id !== mt.hover) { mt.hover = id; mtPaintCaption(); } };
    map.addEventListener('pointerover', (e) => setHover(hoverOf(e.target)));
    map.addEventListener('pointerleave', () => setHover(null));
    map.addEventListener('focusin', (e) => setHover(hoverOf(e.target)));
    map.addEventListener('focusout', () => setHover(null));
    if (window.ResizeObserver) new ResizeObserver(mtLayout).observe(map);
}

// where everything goes: measured from the boxes, so the map fits its card at any size
function mtLayout() {
    const E = mt.el, G = mt.G, W0 = E.map.clientWidth, H0 = E.map.clientHeight;
    if (!W0 || !H0) return;
    G.W = W0;
    Object.keys(MT_NODES).forEach((id) => { G.w[id] = E.node[id].offsetWidth; G.h[id] = E.node[id].offsetHeight; });
    const hang = (id) => (E.chips[id] ? Math.max(0, E.chips[id].offsetTop + E.chips[id].offsetHeight - G.h[id]) : 0), most = (a) => Math.max.apply(null, a);
    const cw = {}; Object.keys(MT_COLS).forEach((c) => { cw[c] = most(MT_COLS[c].map((id) => G.w[id])); });
    const rh = MT_ROWS.map((r) => most(r.map((id) => G.h[id]))), rb = MT_ROWS.map((r) => most(r.map(hang)));
    const lab = Math.ceil(E.pcLabel.offsetHeight / 2), fx = 12, e0 = 1, spare = Math.max(0, W0 - 2 * e0 - cw.a - cw.k - cw.d - cw.o - 2 * fx);
    const cx = { a: e0 + cw.a / 2 }, fl = e0 + cw.a + spare * 0.3;
    cx.k = fl + fx + cw.k / 2; cx.d = cx.k + cw.k / 2 + spare * 0.38 + cw.d / 2;
    const fr = cx.d + cw.d / 2 + fx; cx.o = W0 - e0 - cw.o / 2;
    // the rows never drift far apart on a tall map: the spare height goes above and below the frame instead
    const fpT = lab + 5, fpB = 7, used = rh[0] + rb[0] + rh[1] + rb[1] + rh[2], free = (H0 - lab - fpT - fpB - 1 - used) / 2, g = mtClamp(free, 3, 40), ft = lab + Math.max(0, free - g);
    const cy = [ft + fpT + rh[0] / 2]; cy[1] = cy[0] + rh[0] / 2 + rb[0] + g + rh[1] / 2; cy[2] = cy[1] + rh[1] / 2 + rb[1] + g + rh[2] / 2;
    const fb = cy[2] + rh[2] / 2 + fpB;
    Object.keys(MT_NODES).forEach((id) => {
        const N = MT_NODES[id]; G.x[id] = cx[N.col]; G.y[id] = cy[N.row];
        E.node[id].style.left = Math.round(G.x[id] - G.w[id] / 2) + 'px'; E.node[id].style.top = Math.round(G.y[id] - G.h[id] / 2) + 'px';
    });
    // the lines run from the edge of one box to the edge of the next
    const R = (id) => Math.round(G.x[id] + G.w[id] / 2), L = (id) => Math.round(G.x[id] - G.w[id] / 2), Tp = (id) => Math.round(G.y[id] - G.h[id] / 2), Bt = (id) => Math.round(G.y[id] + G.h[id] / 2);
    const y0 = Math.round(cy[0]), y1 = Math.round(cy[1]), y2 = Math.round(cy[2]), ym = Math.round((Bt('ai') + Tp('database')) / 2), mid = (a, b) => Math.round((a + b) / 2);
    const xs = Math.round(G.x.kiosk + G.w.kiosk * 0.2), xa = Math.round(fr - 8), xe = L('email'), x0 = R('database'), x1 = L('pledge');
    const D = {
        tk: 'M' + R('tablets') + ' ' + y1 + ' L' + L('kiosk') + ' ' + y1,
        kd: 'M' + R('kiosk') + ' ' + y1 + ' L' + L('database') + ' ' + y1,
        dt: 'M' + R('database') + ' ' + y1 + ' L' + L('tree') + ' ' + y1,
        dp: 'M' + x0 + ' ' + y1 + ' C' + (x0 + 13) + ' ' + y1 + ' ' + (x0 + 13) + ' ' + y2 + ' ' + Math.min(x1, x0 + 30) + ' ' + y2 + ' L' + x1 + ' ' + y2,
        ke: 'M' + xs + ' ' + Tp('kiosk') + ' Q' + xs + ' ' + ym + ' ' + (xs + 22) + ' ' + ym + ' L' + xa + ' ' + ym + ' C' + mid(xa, xe) + ' ' + ym + ' ' + mid(xa, xe) + ' ' + y0 + ' ' + xe + ' ' + y0,
        da: 'M' + Math.round(G.x.database) + ' ' + (Bt('database') + hang('database')) + ' L' + Math.round(G.x.database) + ' ' + Tp('archive'),
        ia: 'M' + R('admin') + ' ' + y0 + ' L' + L('ai') + ' ' + y0
    };
    E.svg.setAttribute('viewBox', '0 0 ' + W0 + ' ' + H0);
    MT_EDGES.forEach((k) => E.edge[k].setAttribute('d', D[k]));
    ['x', 'y', 'width', 'height'].forEach((a, i) => E.frame.setAttribute(a, Math.round([fl, ft, fr - fl, fb - ft][i])));
    E.pcLabel.style.transform = 'translate(' + Math.round(fl + 14) + 'px,' + Math.round(ft - lab) + 'px)';
    E.title.style.maxWidth = Math.max(80, Math.round(fl - 8)) + 'px';
    const tw = E.total.offsetWidth, th = E.total.offsetHeight;
    E.total.style.transform = 'translate(' + Math.round(mtClamp(G.x.tablets - tw / 2, 0, fl - tw - 6)) + 'px,' + Math.round(Math.min(H0 - th, (Bt('tablets') + Math.min(H0, fb + 1)) / 2 - th / 2)) + 'px)';
    mtPlaceChips();
}
// the chips hang under their box; at the edge of the map they move in so nothing is cut
function mtPlaceChips() {
    const G = mt.G;
    if (!G.W) return;
    Object.keys(mt.el.chips).forEach((id) => {
        const c = mt.el.chips[id]; if (!c) return;
        const cw = c.offsetWidth, left = G.x[id] - G.w[id] / 2, abs = mtClamp(left + (G.w[id] - cw) / 2, 1, G.W - 1 - cw);
        c.style.left = Math.round(abs - left) + 'px';
    });
}

function mtVerdict() {
    if (!mt.loaded) return { s: 'off', base: 'off', pill: 'Loading', icon: 'clock', text: 'Reading the last check.', sub: '' };
    return maintenanceVerdict.verdict(mt.overview, { failed: mt.failed, failedText: mt.failText, checking: mt.checking });
}

function mtPaint() {
    if (!mt.built) return;
    const E = mt.el, o = mt.failed ? null : mt.overview, v = mtVerdict();
    const pill = document.getElementById('mt-pill');
    pill.dataset.s = v.s;
    document.getElementById('mt-pill-word').textContent = v.pill;
    E.band.dataset.s = v.s;
    mtQ('.mt-band-ic', E.band).innerHTML = uiIcon(v.icon, 16);
    document.getElementById('mt-verdict').textContent = v.text;
    document.getElementById('mt-verdict-sub').textContent = v.sub;
    const btn = document.getElementById('mt-check');
    btn.disabled = mt.checking;
    btn.textContent = mt.checking ? 'Checking' : 'Check now';
    let moved = false;
    maintenanceVerdict.chips(o).forEach((c) => {
        const el = E.chip[c.key], key = c.s + '|' + c.b;
        if (el.dataset.key !== key) {
            el.dataset.key = key; el.dataset.s = c.s; moved = true;
            if (c.s === 'blocked') el.lastChild.innerHTML = uiIcon('minus', 9); else el.lastChild.textContent = c.b;
        }
        el.title = c.title;
        el.classList.toggle('is-busy', mt.checking);
    });
    const nodes = maintenanceVerdict.nodes(o, mt.health);
    Object.keys(MT_NODES).forEach((id) => {
        const n = nodes[id], el = E.node[id];
        if (el.dataset.s !== n.s) el.dataset.s = n.s;
        el.classList.toggle('is-busy', mt.checking && !!MT_NODES[id].steps);
        if (id === 'pc') { el.title = (n.title ? 'Disk: ' + n.title + '. ' : '') + 'Click to open Hardware.'; return; }
        if (E.line[id].textContent !== n.line) E.line[id].textContent = n.line;
        el.title = n.title;
        el.setAttribute('aria-label', MT_NODES[id].name + ': ' + n.line);
    });
    const steps = o && o.lastRun ? o.lastRun.steps || [] : [];
    Object.keys(MT_EDGE_STEPS).forEach((k) => {
        const on = MT_EDGE_STEPS[k].map((key) => steps.find((x) => x.key === key)).filter(Boolean);
        E.edge[k].classList.toggle('is-off', on.length > 0 && on.every((x) => x.state === 'skipped'));
    });
    const t = maintenanceVerdict.total(o, mt.checking);
    E.total.dataset.s = t.s;
    E.total.firstChild.textContent = t.b;
    E.total.lastChild.textContent = t.small;
    const run = o && o.lastRun;
    E.when.textContent = mt.checking ? 'Checking now' : run ? 'Last check ' + maintenanceVerdict.when(Date.parse(run.at), Date.now()) + (run.trigger === 'button' ? ', by Check now' : '') : '';
    if (moved) mtPlaceChips();
    mtPaintCaption();
    mtPaintFaults(o);
    mtPaintStrip(o);
    mtPaintLive();
    if (mt.loaded) mtPaintDot(v);
}

function mtPaintCaption() {
    if (!mt.built) return;
    const o = mt.failed ? null : mt.overview, N = mt.hover && MT_NODES[mt.hover];
    const html = maintenanceVerdict.caption(o && Object.assign({}, o, { checking: mt.checking || o.checking }), N ? { name: N.name, steps: N.steps || [] } : null, N ? N.about : '');
    if (mt.el.caption.innerHTML !== html) mt.el.caption.innerHTML = html;
}

function mtPaintFaults(o) {
    const list = document.getElementById('mt-feed-list');
    const faults = o && Array.isArray(o.faults) ? o.faults : [];
    let html;
    if (faults.length) {
        html = faults.map((f) => {
            const since = Date.parse(f.since), runs = Number.isFinite(f.runs) ? ', ' + f.runs + ' failed check' + (f.runs === 1 ? '' : 's') : '';
            // marked as a false alarm: grey, and a click opens the closed incident that keeps it quiet
            if (f.quiet) return '<button type="button" class="mt-row" data-kind="quiet" data-step="' + escapeHtml(f.step) + '" data-incident="' + escapeHtml(String(f.incidentId)) + '"><i></i><span>' + escapeHtml(f.title) + ' <em class="mt-tag">False alarm</em><time>No incident opens while it keeps failing' + runs + '. Click to see the closed incident.</time></span></button>';
            return '<button type="button" class="mt-row" data-kind="bad" data-step="' + escapeHtml(f.step) + '"><i></i><span>' + escapeHtml(f.title) + '<time>' + (Number.isFinite(since) ? 'Since ' + maintenanceVerdict.when(since, Date.now()) : 'Open') + runs + '. Click to open the incident.</time></span></button>';
        }).join('');
    } else {
        html = '<p class="mt-empty">' + maintenanceVerdict.faultsNote(o) + '</p>';
    }
    if (list.dataset.html !== html) { list.dataset.html = html; list.innerHTML = html; }
}

function mtPaintStrip(o) {
    const box = document.getElementById('mt-strip-list'), strip = o && o.strip;
    const key = strip ? strip.from + JSON.stringify(strip.checks) : 'none';
    if (box.dataset.key === key) return;
    box.dataset.key = key;
    if (!strip || !strip.checks || !Object.keys(strip.checks).length) { box.innerHTML = '<p class="mt-empty">No check recorded in the last 24 hours.</p>'; return; }
    const time = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: '2-digit', minute: '2-digit', hour12: false });
    box.innerHTML = MT_LANES.map(([k, label]) => {
        const blocks = strip.checks[k] || '-'.repeat(strip.slots);
        const spans = [...blocks].map((x, i) => {
            const start = strip.from + i * strip.slotMs, letter = MT_BLOCK_WORD[x] ? x : 'u';
            return '<span class="health-h-' + (letter === '-' ? 'n' : letter) + '" title="' + time(start) + ' to ' + time(start + strip.slotMs) + ': ' + MT_BLOCK_WORD[letter] + '"></span>';
        }).join('');
        const bad = [...blocks].filter((x) => x === 'd').length;
        return '<div class="mt-lane"><span>' + label + '</span><div class="health-hist" role="img" aria-label="' + label + ', last 24 hours in half hours: ' + (bad ? bad + ' with a failed check' : 'no failed check') + '">' + spans + '</div></div>';
    }).join('') + '<div class="health-hist-cap"><span>24 h ago</span><span>now</span></div>';
}

function mtPaintLive() {
    const l = mt.live, v = l ? { cpu: l.cpu, mem: l.memory && l.memory.percent, gpu: l.gpu && l.gpu.percent, disk: l.disk && l.disk.percent } : {};
    MT_READ.forEach(([k]) => {
        const el = mt.el.hw[k], x = Number.isFinite(v[k]) ? Math.round(mtClamp(v[k], 0, 100)) : null, text = x === null ? 'n/a' : x + '%';
        if (el.b.dataset.v === text) return;
        el.b.dataset.v = text;
        el.b.innerHTML = x === null ? 'n/a' : x + '<small>%</small>';
        el.u.style.width = (x || 0) + '%';
    });
}

async function mtLoad(source) {
    if (mt.busy[source]) return;
    mt.busy[source] = true;
    try {
        if (source === 'overview') {
            const data = await incidentsFetch('/api/admin/maintenance/overview');
            mt.overview = data.overview; mt.failed = false;
        } else if (source === 'health') {
            const data = await incidentsFetch('/api/admin/health?all=1');
            mt.health = data.health && data.health.checks;
        } else {
            const data = await incidentsFetch('/api/admin/hardware/live');
            mt.live = data.live;
        }
    } catch (err) {
        if (err.status === 401) return;
        if (source === 'overview') { mt.failed = true; mt.failText = err.status ? err.message : 'Cannot reach the server. The page tries again every 10 seconds.'; }
        else if (source === 'health') mt.health = null;
        else mt.live = null;
    } finally {
        mt.busy[source] = false;
        if (source === 'overview') mt.loaded = true;
    }
    if (source === 'live') mtPaintLive(); else mtPaint();
}

function loadMaintenance() {
    mtBuild();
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
    }, 5000);
}

async function mtCheckNow() {
    if (mt.checking) return;
    mt.checking = true;
    mtPaint();
    let done = false;
    try {
        const data = await incidentsFetch('/api/admin/maintenance/check-now', { method: 'POST', body: '{}' });
        mt.overview = Object.assign({}, mt.overview || {}, data.status);
        mt.failed = false; mt.loaded = true; done = true;
    } catch (err) {
        if (err.status !== 401) showNotification(err.status ? err.message : 'The check could not start: the server did not answer. Try again.', 'error');
    } finally {
        mt.checking = false;
        mtPaint();
    }
    if (done) {
        ['kiosk', 'database', 'email'].forEach((id) => { const el = mt.el.node[id]; el.classList.remove('is-lit'); void el.offsetWidth; el.classList.add('is-lit'); });
        // the 24 hour strip and the run count come with the overview only
        mtLoad('overview');
    }
}

// a fault opens its incident; when the incident cannot be found, the incidents below open on their list
async function mtOpenFault(step) {
    try {
        const data = await incidentsFetch('/api/admin/aiops/incidents?status=open&limit=100');
        const hit = (data.incidents || []).find((i) => i.fingerprint === 'path:fault:' + step);
        openIncidentsPage(hit ? hit.id : undefined);
    } catch {
        openIncidentsPage();
    }
}

// the small button in the admin header: the same verdict as the page, asked every minute on any page
function mtPaintDot(v) {
    const dot = document.getElementById('mt-status');
    if (!dot) return;
    const was = dot.dataset.s, s = v.base || v.s;
    dot.hidden = false;
    dot.dataset.s = s;
    document.getElementById('mt-status-word').textContent = v.dot || v.pill;
    document.getElementById('mt-status-tip').textContent = v.text + ' Click to open Maintenance & Diagnostics.';
    dot.setAttribute('aria-label', 'Visitor path: ' + (v.dot || v.pill) + '. Open Maintenance & Diagnostics');
    if (s === 'fault' && was && was !== 'fault') { dot.classList.remove('is-new'); void dot.offsetWidth; dot.classList.add('is-new'); }
}

// land is 'sign-in' (also a kept sign-in in a new tab), or 'load' when the admin address is opened again in the same
// tab while still signed in: then an open fault takes every role to this page instead of the Dashboard (mtShouldLand)
async function refreshMaintenanceDot(force, land) {
    if (!sessionStorage.getItem('loggedUser')) return;
    if (!mtDotTimer) mtDotTimer = setInterval(() => refreshMaintenanceDot(), 60000);
    // while the page is open, its own poll keeps the dot up to date
    const page = document.getElementById('maintenance-page');
    if (force !== true && page && page.classList.contains('active')) return;
    try {
        const data = await incidentsFetch('/api/admin/maintenance/status');
        mtPaintDot(maintenanceVerdict.verdict(data.status, {}));
        if (land && mtShouldLand(data.status, land)) showPage('maintenance');
    } catch (err) {
        if (err.status !== 401) mtPaintDot(maintenanceVerdict.verdict(null, { failed: true }));
    }
}

// only while the Dashboard is still showing and the address names no page, never on a refresh (a refreshed Dashboard
// stays), and a fault marked as a false alarm does not count
function mtShouldLand(o, land) {
    const visit = window.performance && performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
    if (land === 'load' && visit && visit.type === 'reload') return false;
    const dashboard = document.getElementById('dashboard-page');
    if (location.hash || !dashboard || !dashboard.classList.contains('active')) return false;
    return !!(o && Array.isArray(o.faults) && o.faults.some((f) => f && !f.quiet));
}

(() => {
    const dot = document.getElementById('mt-status');
    if (dot) dot.addEventListener('click', () => showPage('maintenance'));
})();
// <Jun Kai end>
