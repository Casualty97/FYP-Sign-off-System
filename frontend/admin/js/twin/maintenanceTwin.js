// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The live twin view of the Maintenance and Diagnostics page: the kiosk system as a small 3D scene. maintenance.js
// builds the stage first, loads this file only when the view is opened, and passes the real states in with paint().
import { THREE, OrbitControls } from '/3dTree/vendor/three-runtime.js';

const root = document.documentElement;
const $ = (id) => document.getElementById(id);
const stage = $('mt-twin-stage');
const canvas = $('mt-twin-canvas');
const labelsEl = $('mt-twin-labels');

const KEYS = {
    green: '--tw-green', red: '--tw-red', amber: '--tw-amber', graphite: '--tw-graphite',
    glass: '--tw-glass', plate: '--tw-plate', rail: '--tw-rail-line', edge: '--tw-edge3d', screen: '--tw-screen-body', dot: '--tw-dot', soft: '--tw-soft',
    blue: '--tw-blue', violet: '--tw-violet', card: '--tw-card-solid', cpu: '--tw-hw-cpu', mem: '--tw-hw-mem', gpu: '--tw-hw-gpu', disk: '--tw-hw-disk', ink: '--tw-ink'
};
const P = {};
// the colours live on the stage, so they follow the admin theme
function readPalette() {
    const cs = getComputedStyle(stage);
    for (const k in KEYS) P[k] = cs.getPropertyValue(KEYS[k]).trim();
}
readPalette();
const isDark = () => root.dataset.theme === 'dark';

// renderer, scene, soft studio light
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setClearColor(0x000000, 0);
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(24, 1, 2, 400);
let W = 2, H = 2;

function buildEnv() {
    const env = new THREE.Scene();
    const sky = new THREE.SphereGeometry(60, 48, 24);
    const top = new THREE.Color('#ffffff'), mid = new THREE.Color('#e6edf6'), low = new THREE.Color('#7f8ea6');
    const pos = sky.attributes.position, cols = [];
    for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i) / 60;
        const c = y >= 0 ? mid.clone().lerp(top, y) : mid.clone().lerp(low, Math.min(1, -y * 1.6));
        cols.push(c.r, c.g, c.b);
    }
    sky.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    env.add(new THREE.Mesh(sky, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide })));
    const boxMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.2, 2.2, 2.2), side: THREE.DoubleSide });
    for (const [w, h, x, y, z] of [[34, 14, -14, 34, 16], [22, 10, 30, 18, -12]]) {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), boxMat);
        m.position.set(x, y, z);
        m.lookAt(0, 0, 0);
        env.add(m);
    }
    const pm = new THREE.PMREMGenerator(renderer);
    const tex = pm.fromScene(env, 0.035).texture;
    pm.dispose();
    env.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
    return tex;
}
scene.environment = buildEnv();
const hemi = new THREE.HemisphereLight(0xffffff, 0xaab6c8, 0.7);
const sun = new THREE.DirectionalLight(0xffffff, 1.1);
sun.position.set(-8, 16, 10);
scene.add(hemi, sun);

// materials that follow the light or dark theme
const tinted = [];
const glassMats = [];
const solidMats = [];
function tint(m, key) { m.userData.key = key; m.color.set(P[key]); tinted.push(m); return m; }
function glassMat(op = 0.5, key = 'glass') {
    const m = tint(new THREE.MeshPhysicalMaterial({ roughness: 0.16, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.1, transparent: true, opacity: op }), key);
    m.userData.op = op;
    glassMats.push(m);
    return m;
}
function solidMat(key, rough = 0.6, metal = 0.05, fades = true) {
    const m = tint(new THREE.MeshStandardMaterial({ roughness: rough, metalness: metal }), key);
    if (fades) solidMats.push(m);
    return m;
}
const EDGE = tint(new THREE.LineBasicMaterial({ transparent: true, opacity: 0.55 }), 'edge');
function withEdges(mesh, thr = 25) {
    const e = new THREE.LineSegments(new THREE.EdgesGeometry(mesh.geometry, thr), EDGE);
    e.renderOrder = 1;
    mesh.add(e);
    return mesh;
}
const box = (w, h, d, mat) => new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);

// canvas textures
const redraws = [];
function canvasTex(w, h, draw, themed = false) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    tex.userData.redraw = () => { g.clearRect(0, 0, w, h); draw(g, w, h); tex.needsUpdate = true; };
    tex.userData.redraw();
    if (themed) redraws.push(tex.userData.redraw);
    return tex;
}
function radial(stops) {
    const tex = canvasTex(128, 128, (g, w, h) => {
        const r = g.createRadialGradient(w / 2, h / 2, 0, w / 2, h / 2, w / 2);
        for (const [o, c] of stops) r.addColorStop(o, c);
        g.fillStyle = r;
        g.fillRect(0, 0, w, h);
    });
    // a soft spot has no detail to keep sharp, so the graphics card reads it the cheap way
    tex.anisotropy = 1;
    return tex;
}
// a flat oval on the floor. Its picture ends in nothing at the rim, so the empty corners of a rectangle are not drawn
const oval = (w, d) => new THREE.CircleGeometry(0.5, 48).rotateX(-Math.PI / 2).scale(w, 1, d);
const GLOW = radial([[0, 'rgba(255,255,255,1)'], [0.3, 'rgba(255,255,255,0.5)'], [1, 'rgba(255,255,255,0)']]);
const SOFT = radial([[0, 'rgba(255,255,255,1)'], [0.55, 'rgba(255,255,255,0.35)'], [1, 'rgba(255,255,255,0)']]);
const SHADOW_MAT = new THREE.MeshBasicMaterial({ map: SOFT, color: 0x0f172a, transparent: true, opacity: 0.3, depthWrite: false });
const rrPath = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };
function rng(seed) {
    return () => {
        seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// tree wall screen: a small picture of the tree, not the real leaves
const LEAF_COLS = ['#34d399', '#10b981', '#6ee7b7', '#22c55e', '#a7f3d0', '#4ade80'];
const LEAVES = (() => {
    const r = rng(7), out = [];
    for (let i = 0; i < 70; i++) {
        const a = r() * Math.PI * 2, d = Math.sqrt(r());
        out.push({ x: 0.5 + Math.cos(a) * d * 0.34, y: 0.4 + Math.sin(a) * d * 0.25, s: 0.011 + r() * 0.007, c: LEAF_COLS[Math.floor(r() * LEAF_COLS.length)] });
    }
    return out;
})();
const treeTex = canvasTex(640, 360, (g, w, h) => {
    const bg = g.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, '#11223d');
    bg.addColorStop(1, '#0b1626');
    g.fillStyle = bg;
    g.fillRect(0, 0, w, h);
    g.fillStyle = 'rgba(52,211,153,0.12)';
    g.fillRect(0, h * 0.86, w, h * 0.14);
    g.strokeStyle = '#8a6a52';
    g.lineCap = 'round';
    g.lineWidth = 14;
    g.beginPath(); g.moveTo(w * 0.5, h * 0.88); g.lineTo(w * 0.5, h * 0.52); g.stroke();
    g.lineWidth = 6;
    for (const [x, y] of [[0.36, 0.36], [0.64, 0.34], [0.43, 0.22], [0.58, 0.21], [0.3, 0.5], [0.7, 0.5]]) {
        g.beginPath(); g.moveTo(w * 0.5, h * 0.62); g.quadraticCurveTo(w * (0.5 + (x - 0.5) * 0.3), h * 0.45, w * x, h * y); g.stroke();
    }
    for (const L of LEAVES) {
        g.fillStyle = L.c;
        g.beginPath(); g.arc(L.x * w, L.y * h, L.s * w, 0, Math.PI * 2); g.fill();
    }
});

const pledgeTex = canvasTex(480, 277, (g, w, h) => {
    g.fillStyle = '#101b2f';
    g.fillRect(0, 0, w, h);
    const cols = ['#fde68a', '#bfdbfe', '#fbcfe8', '#bbf7d0', '#ddd6fe', '#fed7aa'];
    const cw = (w - 50) / 4, ch = (h - 40) / 3;
    let k = 0;
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 4; c++, k++) {
            const x = 10 + c * (cw + 10), y = 10 + r * (ch + 10);
            g.fillStyle = cols[(k * 5) % cols.length];
            rrPath(g, x, y, cw, ch, 8); g.fill();
            g.fillStyle = 'rgba(15,23,42,0.26)';
            for (let l = 0; l < 3; l++) g.fillRect(x + 10, y + 14 + l * 14, (cw - 20) * (l === 2 ? 0.55 : 0.9), 5);
        }
    }
});

const tabletTex = canvasTex(300, 190, (g, w, h) => {
    g.fillStyle = '#f8fafc';
    g.fillRect(0, 0, w, h);
    g.fillStyle = '#e2e8f0';
    g.fillRect(0, 0, w, 22);
    g.fillStyle = '#cbd5e1';
    rrPath(g, 70, 40, 160, 10, 5); g.fill();
    ['#ef4444', '#f97316', '#facc15', '#84cc16', '#22c55e'].forEach((c, i) => {
        const x = 46 + i * 52, y = 98;
        g.fillStyle = c;
        g.beginPath(); g.arc(x, y, 19, 0, Math.PI * 2); g.fill();
        g.fillStyle = 'rgba(15,23,42,0.7)';
        g.beginPath(); g.arc(x - 6, y - 4, 2.4, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(x + 6, y - 4, 2.4, 0, Math.PI * 2); g.fill();
        g.strokeStyle = 'rgba(15,23,42,0.7)';
        g.lineWidth = 2;
        const s = (i - 2) * 2.2;
        g.beginPath(); g.moveTo(x - 7, y + 7 - s * 0.5); g.quadraticCurveTo(x, y + 7 + s, x + 7, y + 7 - s * 0.5); g.stroke();
    });
    g.fillStyle = '#2563eb';
    rrPath(g, 100, 142, 100, 28, 14); g.fill();
});

const mailTex = canvasTex(200, 132, (g, w, h) => {
    g.fillStyle = '#ffffff';
    rrPath(g, 2, 2, w - 4, h - 4, 10); g.fill();
    g.strokeStyle = '#94a3b8';
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.beginPath(); g.moveTo(14, 16); g.lineTo(w / 2, h * 0.6); g.lineTo(w - 14, 16); g.stroke();
    g.fillStyle = '#2563eb';
    rrPath(g, w - 46, h - 40, 28, 24, 4); g.fill();
});

// the dots of the floor: each one's place in the picture, and how far it is from the rim, where they fade out
function eachDot(w, h, use) {
    const step = 16;
    for (let y = step / 2; y < h; y += step) {
        for (let x = step / 2; x < w; x += step) {
            const dx = (x - w / 2) / (w / 2), dy = (y - h / 2) / (h / 2);
            const f = 1 - Math.sqrt(dx * dx + dy * dy);
            if (f > 0) use(x, y, f);
        }
    }
}
const dotsTex = canvasTex(1024, 600, (g, w, h) => {
    g.fillStyle = P.dot;
    eachDot(w, h, (x, y, f) => {
        g.globalAlpha = Math.min(1, f * 1.6);
        g.beginPath(); g.arc(x, y, 1.4, 0, Math.PI * 2); g.fill();
    });
    g.globalAlpha = 1;
}, true);
// the floor is that picture lying flat, but only a small square around each dot is drawn, and none under the plate: the
// empty rest was a third of the work of a frame
const FLOOR = { x: 0.5, z: -0.8, w: 34, d: 20 };
function dotsGeo() {
    const { width: w, height: h } = dotsTex.image, { w: width, d: depth } = FLOOR, R = 3.5, pos = [], uv = [], at = [];
    eachDot(w, h, (x, y) => {
        const n = pos.length / 3, px = FLOOR.x + (x / w - 0.5) * width - PLATE.cx, pz = FLOOR.z + (y / h - 0.5) * depth - PLATE.cz;
        if (Math.abs(px) < PLATE.w / 2 - 0.4 && Math.abs(pz) < PLATE.d / 2 - 0.4) return;
        for (const [px, py] of [[x - R, y - R], [x + R, y - R], [x + R, y + R], [x - R, y + R]]) {
            pos.push((px / w - 0.5) * width, 0, (py / h - 0.5) * depth);
            uv.push(px / w, 1 - py / h);
        }
        at.push(n, n + 3, n + 1, n + 1, n + 3, n + 2);
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    geo.setIndex(at);
    return geo;
}

// layout: the plate is the server PC, everything on it runs on that one PC
const PT = 0.12;
const PLATE = { cx: 0, cz: -0.25, w: 8.6, d: 7.1 };
const onPlate = (x, z) => Math.abs(x - PLATE.cx) <= PLATE.w / 2 && Math.abs(z - PLATE.cz) <= PLATE.d / 2;
const yAt = (x, z) => (onPlate(x, z) ? PT : 0);
function rrShape(w, d, r) {
    const s = new THREE.Shape(), x = -w / 2, y = -d / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y); s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + d - r); s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
    s.lineTo(x + r, y + d); s.quadraticCurveTo(x, y + d, x, y + d - r);
    s.lineTo(x, y + r); s.quadraticCurveTo(x, y, x + r, y);
    return s;
}

const floor = new THREE.Mesh(dotsGeo(), new THREE.MeshBasicMaterial({ map: dotsTex, transparent: true, depthWrite: false }));
floor.position.set(FLOOR.x, 0, FLOOR.z);
floor.renderOrder = -10;
scene.add(floor);

const plateGeo = new THREE.ExtrudeGeometry(rrShape(PLATE.w, PLATE.d, 0.45), { depth: PT, bevelEnabled: false, curveSegments: 10 });
plateGeo.rotateX(-Math.PI / 2);
const plate = withEdges(new THREE.Mesh(plateGeo, solidMat('plate', 0.85, 0, false)));
plate.position.set(PLATE.cx, 0, PLATE.cz);
scene.add(plate);
const plateShadow = new THREE.Mesh(oval(PLATE.w + 2.4, PLATE.d + 2.4), SHADOW_MAT);
plateShadow.position.set(PLATE.cx, 0.002, PLATE.cz);
plateShadow.renderOrder = -7;
scene.add(plateShadow);

const floorTexts = [];
// len is the length of the written text on the floor, in scene units
function floorText(text, x, z, len) {
    const font = '700 64px "Segoe UI", system-ui, sans-serif', sp = 14, up = text.toUpperCase();
    const g0 = document.createElement('canvas').getContext('2d');
    g0.font = font;
    g0.letterSpacing = sp + 'px';
    const tw = Math.ceil(g0.measureText(up).width);
    const cw = tw + 24, ch = 96;
    const tex = canvasTex(cw, ch, (g) => {
        g.fillStyle = P.soft;
        g.font = font;
        g.letterSpacing = sp + 'px';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText(up, cw / 2 + sp / 2, ch / 2);
    }, true);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(len * cw / tw, len * ch / tw).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false }));
    m.position.set(x, yAt(x, z) + 0.003, z);
    m.renderOrder = -6;
    scene.add(m);
    floorTexts.push(m);
    return m;
}

// parts
const PARTS = {};
function part(id, x, z) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    scene.add(g);
    const p = { id, x, z, g, leds: [], status: 'ok', ledsDark: false };
    PARTS[id] = p;
    return p;
}
const ledMat = () => new THREE.MeshBasicMaterial({ color: P.green, toneMapped: false });

function blades(id, x, z, n, w, d, h) {
    const p = part(id, x, z), y0 = yAt(x, z);
    const plinth = box(w + 0.16, 0.08, d + 0.16, solidMat('screen', 0.5, 0.2));
    plinth.position.y = y0 + 0.04;
    p.g.add(plinth);
    const gap = 0.1, bw = (w - gap * (n - 1)) / n;
    const shell = glassMat(0.5), core = solidMat('edge', 0.45, 0.1), vent = solidMat('edge', 0.5, 0.1);
    for (let i = 0; i < n; i++) {
        const bx = -w / 2 + bw / 2 + i * (bw + gap), by = y0 + 0.08 + h / 2;
        const b = withEdges(box(bw, h, d, shell));
        b.position.set(bx, by, 0);
        p.g.add(b);
        const c = box(bw * 0.42, h * 0.72, d * 0.72, core);
        c.position.set(bx, by, 0);
        p.g.add(c);
        for (let v = 0; v < 2; v++) {
            const s = box(bw * 0.62, 0.014, 0.006, vent);
            s.position.set(bx, y0 + 0.08 + h * (0.42 - v * 0.12), d / 2 + 0.004);
            p.g.add(s);
        }
        const lm = ledMat();
        const led = box(bw * 0.5, 0.035, 0.012, lm);
        led.position.set(bx, y0 + 0.08 + h - 0.12, d / 2 + 0.007);
        p.g.add(led);
        p.leds.push(lm);
    }
    return p;
}

function database(x, z) {
    const p = part('db', x, z), y0 = yAt(x, z);
    const shell = glassMat(0.55), core = solidMat('edge', 0.45, 0.1);
    for (let i = 0; i < 3; i++) {
        const y = y0 + 0.15 + i * 0.31;
        const disc = withEdges(new THREE.Mesh(new THREE.CylinderGeometry(0.7, 0.7, 0.26, 48), shell));
        disc.position.y = y;
        p.g.add(disc);
        const inner = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.2, 32), core);
        inner.position.y = y;
        p.g.add(inner);
        const lm = ledMat();
        lm.side = THREE.DoubleSide;
        const band = new THREE.Mesh(new THREE.CylinderGeometry(0.705, 0.705, 0.035, 48, 1, true), lm);
        band.position.y = y + 0.05;
        p.g.add(band);
        p.leds.push(lm);
    }
    return p;
}

function aiChip(x, z) {
    const p = part('ai', x, z), y0 = yAt(x, z);
    const ped = withEdges(box(0.95, 0.12, 0.95, glassMat(0.5)));
    ped.position.y = y0 + 0.06;
    p.g.add(ped);
    const body = box(0.72, 0.1, 0.72, solidMat('screen', 0.4, 0.3));
    body.position.y = y0 + 0.17;
    p.g.add(body);
    const inlay = box(0.46, 0.012, 0.46, glassMat(0.75));
    inlay.position.y = y0 + 0.226;
    p.g.add(inlay);
    const pins = new THREE.InstancedMesh(new THREE.BoxGeometry(0.05, 0.03, 0.12), solidMat('edge', 0.35, 0.6), 20);
    const m4 = new THREE.Matrix4(), one = new THREE.Vector3(1, 1, 1), axis = new THREE.Vector3(0, 1, 0);
    let k = 0;
    for (let s = 0; s < 4; s++) {
        const q = new THREE.Quaternion().setFromAxisAngle(axis, s * Math.PI / 2);
        for (let i = 0; i < 5; i++) {
            const v = new THREE.Vector3(-0.24 + i * 0.12, y0 + 0.15, 0.41).applyQuaternion(q);
            m4.compose(v, q, one);
            pins.setMatrixAt(k++, m4);
        }
    }
    p.g.add(pins);
    const lm = ledMat();
    const led = new THREE.Mesh(new THREE.CircleGeometry(0.05, 20).rotateX(-Math.PI / 2), lm);
    led.position.set(0.24, y0 + 0.234, 0.24);
    p.g.add(led);
    p.leds.push(lm);
    return p;
}

function archive(x, z) {
    const p = part('archive', x, z), y0 = yAt(x, z);
    const w = 0.9, h = 0.95, d = 0.8;
    const shell = withEdges(box(w, h, d, glassMat(0.5)));
    shell.position.y = y0 + h / 2;
    p.g.add(shell);
    const front = solidMat('card', 0.5, 0), handle = solidMat('edge', 0.4, 0.3);
    for (let i = 0; i < 3; i++) {
        const y = y0 + 0.17 + i * 0.3;
        const f = withEdges(box(w * 0.82, 0.24, 0.02, front));
        f.position.set(0, y, d / 2 + 0.012);
        p.g.add(f);
        const hd = box(0.22, 0.035, 0.03, handle);
        hd.position.set(0, y + 0.03, d / 2 + 0.035);
        p.g.add(hd);
    }
    const lm = ledMat();
    const led = box(0.1, 0.03, 0.012, lm);
    led.position.set(w * 0.3, y0 + h - 0.03, d / 2 + 0.024);
    p.g.add(led);
    p.leds.push(lm);
    return p;
}

const HW_KEYS = ['cpu', 'mem', 'gpu', 'disk'];
// empty until the first live reading arrives
const HWV = { cpu: 0, mem: 0, gpu: 0, disk: 0 };
function hardware(x, z) {
    const p = part('hw', x, z), y0 = yAt(x, z);
    p.bars = {};
    HW_KEYS.forEach((k, i) => {
        const bx = -0.45 + i * 0.3;
        const tube = withEdges(box(0.2, 1.2, 0.2, glassMat(0.4)));
        tube.position.set(bx, y0 + 0.6, 0);
        p.g.add(tube);
        const geo = new THREE.BoxGeometry(0.13, 1, 0.13);
        geo.translate(0, 0.5, 0);
        const mat = tint(new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0, emissiveIntensity: 0.35 }), k);
        mat.userData.emit = true;
        mat.emissive.set(P[k]);
        const bar = new THREE.Mesh(geo, mat);
        bar.position.set(bx, y0 + 0.01, 0);
        bar.scale.y = 0.01;
        p.g.add(bar);
        p.bars[k] = bar;
    });
    return p;
}

function tablet(n, x, z) {
    const p = part('t' + n, x, z);
    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.3, 0.04, 32), solidMat('screen', 0.5, 0.3));
    base.position.y = 0.02;
    p.g.add(base);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.03, 0.56, 12), solidMat('edge', 0.4, 0.5));
    pole.position.y = 0.32;
    p.g.add(pole);
    const head = new THREE.Group();
    head.position.y = 0.98;
    head.rotation.x = -0.18;
    p.g.add(head);
    head.add(withEdges(box(1.3, 0.86, 0.06, solidMat('screen', 0.35, 0.2))));
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(1.2, 0.76), new THREE.MeshBasicMaterial({ map: tabletTex, toneMapped: false }));
    scr.position.z = 0.031;
    head.add(scr);
    return p;
}

function wall(id, x, z, w, h, legs, tex) {
    const p = part(id, x, z);
    const legMat = solidMat('edge', 0.4, 0.5);
    for (const sx of [-1, 1]) {
        const leg = box(0.07, legs, 0.07, legMat);
        leg.position.set(sx * (w / 2 - 0.4), legs / 2, 0);
        p.g.add(leg);
        const foot = box(0.08, 0.03, 0.5, legMat);
        foot.position.set(sx * (w / 2 - 0.4), 0.015, 0);
        p.g.add(foot);
    }
    const body = withEdges(box(w, h, 0.1, solidMat('screen', 0.35, 0.2)));
    body.position.y = legs + h / 2;
    p.g.add(body);
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(w - 0.16, h - 0.16), new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    scr.position.set(0, legs + h / 2, 0.051);
    p.g.add(scr);
    return p;
}

function email(x, z) {
    const p = part('email', x, z);
    const base = box(0.6, 0.04, 0.3, solidMat('screen', 0.5, 0.3));
    base.position.y = 0.02;
    p.g.add(base);
    const card = withEdges(box(1.0, 0.66, 0.03, solidMat('card', 0.4, 0)));
    card.position.y = 0.39;
    p.g.add(card);
    const face = new THREE.Mesh(new THREE.PlaneGeometry(0.96, 0.62), new THREE.MeshBasicMaterial({ map: mailTex, transparent: true, toneMapped: false }));
    face.position.set(0, 0.39, 0.016);
    p.g.add(face);
    return p;
}

// status feet: ring + soft glow + soft shadow, the ring colour is the part's state
const SC = { ok: 'green', bad: 'red', warn: 'amber', off: 'graphite' };
function ringGeo(w, d, r, t) {
    const s = rrShape(w, d, r);
    s.holes.push(rrShape(w - 2 * t, d - 2 * t, Math.max(0.01, r - t)));
    return new THREE.ShapeGeometry(s, 10).rotateX(-Math.PI / 2);
}
function feet(id, w, d, round = false, status = true) {
    const p = PARTS[id], y0 = yAt(p.x, p.z);
    const sh = new THREE.Mesh(oval(w * 1.25, d * 1.25 + 0.3), SHADOW_MAT);
    sh.position.set(p.x, y0 + 0.004, p.z);
    sh.renderOrder = -6;
    scene.add(sh);
    p.shadow = sh;
    if (!status) return;
    const geo = round ? new THREE.RingGeometry(w / 2 - 0.05, w / 2, 64).rotateX(-Math.PI / 2) : ringGeo(w, d, Math.min(0.2, d / 3), 0.05);
    p.ring = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ color: P.green, transparent: true, opacity: 0.9, depthWrite: false }));
    p.ring.position.set(p.x, y0 + 0.012, p.z);
    p.ring.renderOrder = -4;
    scene.add(p.ring);
    p.glow = new THREE.Mesh(oval(w * 1.7, d * 1.7), new THREE.MeshBasicMaterial({ map: GLOW, color: P.green, transparent: true, opacity: 0.22, depthWrite: false }));
    p.glow.position.set(p.x, y0 + 0.007, p.z);
    p.glow.renderOrder = -5;
    scene.add(p.glow);
}

const STATUS_IDS = ['t1', 't2', 't3', 'admin', 'kiosk', 'db', 'ai', 'archive', 'tree', 'pledge', 'email'];
function buildParts() {
    blades('admin', -2.0, 0.4, 4, 1.3, 1.25, 1.15);
    blades('kiosk', 2.0, 1.2, 3, 1.1, 1.15, 1.05);
    database(0.3, -1.9);
    aiChip(-3.0, -2.9);
    archive(2.9, -2.2);
    hardware(-2.85, 2.55);
    tablet(1, -8.0, -2.6);
    tablet(2, -8.0, 0.4);
    tablet(3, -8.0, 3.4);
    wall('tree', 7.9, -1.2, 3.6, 2.1, 0.6, treeTex);
    wall('pledge', 7.9, 3.6, 2.6, 1.5, 0.5, pledgeTex);
    email(6.6, -5.0);
    feet('admin', 1.9, 1.9);
    feet('kiosk', 1.8, 1.8);
    feet('db', 1.7, 1.7, true);
    feet('ai', 1.2, 1.2);
    feet('archive', 1.2, 1.1);
    feet('hw', 1.25, 0.5, false, false);
    for (const n of [1, 2, 3]) feet('t' + n, 1.5, 0.8);
    feet('tree', 3.9, 0.7);
    feet('pledge', 2.9, 0.7);
    feet('email', 1.3, 0.6);
    floorText('Visitor area', -7.0, 4.7, 2.5);
    floorText('Server PC', -0.95, 1.74, 2.1);
}

// links between parts, drawn as flat rails on the floor
const LINKS = {
    t1: [[-7.35, -2.6], [-5.9, -2.6], [-5.9, 0.0], [-2.95, 0.0]],
    t2: [[-7.35, 0.4], [-2.95, 0.4]],
    t3: [[-7.35, 3.4], [-5.9, 3.4], [-5.9, 0.8], [-2.95, 0.8]],
    adminDb: [[-1.6, -0.55], [-1.6, -1.9], [-0.55, -1.9]],
    adminAi: [[-2.5, -0.55], [-2.5, -1.5], [-3.0, -1.5], [-3.0, -2.3]],
    adminEmail: [[-1.25, -0.55], [-1.25, -3.35], [6.6, -3.35], [6.6, -4.6]],
    adminKiosk: [[-1.05, 1.0], [1.1, 1.0]],
    kioskDb: [[1.7, 0.3], [1.7, -0.6], [0.6, -0.6], [0.6, -1.1]],
    dbArchive: [[1.15, -2.0], [2.3, -2.0]],
    kioskTree: [[2.9, 1.0], [5.4, 1.0], [5.4, -1.2], [6.0, -1.2]],
    kioskPledge: [[2.9, 1.6], [5.4, 1.6], [5.4, 3.6], [6.5, 3.6]]
};

function pointAt(pts, s, lift) {
    for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const L = Math.hypot(bx - ax, bz - az);
        if (s <= L || i === pts.length - 2) {
            const f = L ? Math.min(1, Math.max(0, s / L)) : 0;
            const x = ax + (bx - ax) * f, z = az + (bz - az) * f;
            return new THREE.Vector3(x, yAt(x, z) + lift, z);
        }
        s -= L;
    }
    const [x, z] = pts[pts.length - 1];
    return new THREE.Vector3(x, yAt(x, z) + lift, z);
}
function ribbonMesh(pts, w, lift, key, op, opt = {}) {
    const pos = [], uv = [], ends = [];
    let total = 0, k = 0;
    for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const L = Math.hypot(bx - ax, bz - az);
        if (L < 1e-6) continue;
        const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz * w / 2, nz = ux * w / 2;
        const cnt = Math.max(1, Math.ceil(L / 0.08));
        for (let j = 0; j < cnt; j++, k++) {
            if (opt.dash && k % 5 >= 3) continue;
            const s0 = (j / cnt) * L - (j === 0 && i > 0 ? w / 2 : 0);
            const s1 = ((j + 1) / cnt) * L + (j === cnt - 1 && i < pts.length - 2 ? w / 2 : 0);
            const x0 = ax + ux * s0, z0 = az + uz * s0, x1 = ax + ux * s1, z1 = az + uz * s1;
            const y0 = yAt(x0, z0) + lift, y1 = yAt(x1, z1) + lift;
            pos.push(x0 + nx, y0, z0 + nz, x0 - nx, y0, z0 - nz, x1 + nx, y1, z1 + nz, x0 - nx, y0, z0 - nz, x1 - nx, y1, z1 - nz, x1 + nx, y1, z1 + nz);
            uv.push(0.5, 0, 0.5, 1, 0.5, 0, 0.5, 1, 0.5, 1, 0.5, 0);
            ends.push(total + ((j + 1) / cnt) * L);
        }
        total += L;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    const mat = new THREE.MeshBasicMaterial({ color: P[key], map: opt.map || null, transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false });
    mat.userData.key = key;
    const mesh = new THREE.Mesh(geo, mat);
    mesh.userData = {
        op, total, pts,
        setProgress(p) { const lim = p * total; let n = 0; while (n < ends.length && ends[n] <= lim + 1e-6) n++; geo.setDrawRange(0, n * 6); },
        at(p) { return pointAt(pts, p * total, lift); }
    };
    return mesh;
}

const RAILS = {};
const CUTS = {};
function buildLinks() {
    for (const [k, pts] of Object.entries(LINKS)) {
        const m = ribbonMesh(pts, 0.075, 0.004, 'rail', 1);
        m.renderOrder = -4;
        tinted.push(m.material);
        scene.add(m);
        RAILS[k] = m;
    }
    for (const k of ['kioskDb', 'kioskTree', 'kioskPledge']) {
        const m = ribbonMesh(LINKS[k], 0.1, 0.008, 'red', 0.95, { dash: true });
        m.renderOrder = -3;
        m.visible = false;
        tinted.push(m.material);
        scene.add(m);
        CUTS[k] = m;
    }
}
// the dashed red rails: the kiosk server is down, so the walls and its link to the database get nothing
let cutOn = false;
function cut(on) {
    if (on === cutOn) return;
    cutOn = on;
    for (const k in CUTS) { CUTS[k].visible = on; RAILS[k].material.opacity = on ? 0.35 : 1; }
    invalidate();
}

// render on demand: a frame is drawn only while something moves, never while the tab or the view is hidden
let raf = 0, lastT = 0, clock = 0, shown = false, turned = false;
const anims = new Set();
function invalidate() {
    if (!raf && !document.hidden && shown) raf = requestAnimationFrame(frame);
}
function frame(t) {
    raf = 0;
    const dt = lastT ? Math.min(t - lastT, 50) : 16;
    lastT = t;
    clock += dt;
    for (const a of [...anims]) if (!a(clock)) anims.delete(a);
    if (turned) { turned = false; placeLabels(); }
    renderer.render(scene, camera);
    if (anims.size) invalidate();
    else lastT = 0;
}
document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (raf) cancelAnimationFrame(raf); raf = 0; lastT = 0; } else invalidate();
});
const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// with reduced motion, or while nothing is drawn, a change jumps to its end
function tween(ms, fn) {
    if (ms <= 0 || calm() || !shown || document.hidden) { fn(1, 1); invalidate(); return Promise.resolve(); }
    return new Promise((res) => {
        let t0 = null;
        // end: the view was hidden, so the change jumps to its end
        anims.add((c, end) => {
            if (t0 === null) t0 = c;
            const p = end ? 1 : Math.min(1, (c - t0) / ms);
            fn(ease(p), p);
            if (p >= 1) { res(); return false; }
            return true;
        });
        invalidate();
    });
}

// The coloured lines: each real event (maintenanceTwinPlan.events) draws a line that grows along its links with a
// glowing head and a ring where it arrives, in the legend's colours, then fades. Every line belongs to the view's run
// number; hiding the view changes it, so an older run stops at its next step and all its lines go at once.
const NODE = {
    t1: { x: -8, z: -2.6, r: 0.75 }, t2: { x: -8, z: 0.4, r: 0.75 }, t3: { x: -8, z: 3.4, r: 0.75 },
    admin: { x: -2, z: 0.4, r: 1.05 }, kiosk: { x: 2, z: 1.2, r: 1 }, db: { x: 0.3, z: -1.9, r: 0.85 },
    tree: { x: 7.9, z: -1.2, r: 1 }, email: { x: 6.6, z: -5, r: 0.7 }
};
// where each link arrives, for its ring
const LINK_END = { t1: 'admin', t2: 'admin', t3: 'admin', adminDb: 'db', adminKiosk: 'kiosk', adminEmail: 'email' };
const TRACE_SPEED = 9;    // scene units a second
const BANDTEX = canvasTex(4, 64, (g, w, h) => {
    const r = g.createLinearGradient(0, 0, 0, h);
    r.addColorStop(0, 'rgba(255,255,255,0)');
    r.addColorStop(0.5, 'rgba(255,255,255,1)');
    r.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = r;
    g.fillRect(0, 0, w, h);
});
let traceRun = 0;
const traces = new Set();
function offsetPts(pts, off) {
    const n = pts.length, out = [];
    const norm = (a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1; return [-dz / L, dx / L]; };
    for (let i = 0; i < n; i++) {
        let nx, nz;
        if (i === 0) [nx, nz] = norm(pts[0], pts[1]);
        else if (i === n - 1) [nx, nz] = norm(pts[n - 2], pts[n - 1]);
        else { const a = norm(pts[i - 1], pts[i]), b = norm(pts[i], pts[i + 1]); nx = a[0] + b[0]; nz = a[1] + b[1]; }
        out.push([pts[i][0] + nx * off, pts[i][1] + nz * off]);
    }
    return out;
}
function dropTrace(tr) {
    if (!traces.has(tr)) return;
    for (const it of tr.items) {
        scene.remove(it);
        // sprites share one geometry, so only the meshes free theirs
        if (!it.isSprite) it.geometry.dispose();
        it.material.dispose();
    }
    tr.items.length = 0;
    traces.delete(tr);
    invalidate();
}
function clearTraces() {
    traceRun++;
    for (const tr of [...traces]) dropTrace(tr);
}
document.addEventListener('visibilitychange', () => { if (document.hidden) clearTraces(); });
function recolourTraces() { for (const tr of traces) for (const it of tr.items) it.material.color.set(P[it.material.userData.key]); }
function ringPulse(id, key, ms = 750) {
    const n = NODE[id];
    if (!n || calm()) return Promise.resolve();
    const my = traceRun;
    const m = new THREE.Mesh(new THREE.RingGeometry(n.r, n.r + 0.08, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: P[key], transparent: true, opacity: 0.9, depthWrite: false }));
    m.material.userData.key = key;
    m.position.set(n.x, yAt(n.x, n.z) + 0.02, n.z);
    m.renderOrder = -2;
    const tr = { items: [m], key, path: 'ring:' + id, p: 0 };
    traces.add(tr);
    scene.add(m);
    return tween(ms, (e, p) => {
        if (my !== traceRun) return;
        const s = 1 + 0.55 * p;
        m.scale.set(s, s, s);
        m.material.opacity = 0.9 * (1 - p);
        tr.p = p;
    }).then(() => dropTrace(tr));
}
// legs: [{ path, rev }] along LINKS, one after another. o.thin draws the narrow line, o.off moves it beside the rail
// (two lines on the same link), o.noRing leaves out the arrival ring, o.hold is how long the full line stays, o.ringAt
// rings that part when the last leg arrives (for a link with no arrival ring of its own)
function trace(legs, key, o = {}) {
    const my = traceRun;
    const tr = { items: [], key, path: '', p: 0 };
    traces.add(tr);
    const w = o.thin ? 0.085 : 0.13;
    return (async () => {
        for (const leg of legs) {
            if (my !== traceRun) return;
            let pts = LINKS[leg.path];
            if (!pts) continue;
            if (leg.rev) pts = [...pts].reverse();
            if (o.off) pts = offsetPts(pts, o.off);
            const halo = ribbonMesh(pts, w * 3.4, 0.01, key, isDark() ? 0.45 : 0.3, { map: BANDTEX });
            const core = ribbonMesh(pts, w, 0.014, key, 0.95);
            halo.renderOrder = -3;
            core.renderOrder = -2;
            halo.userData.setProgress(0);
            core.userData.setProgress(0);
            const head = new THREE.Sprite(new THREE.SpriteMaterial({ map: GLOW, color: P[key], transparent: true, depthWrite: false, blending: isDark() ? THREE.AdditiveBlending : THREE.NormalBlending }));
            head.material.userData.key = key;
            head.scale.setScalar(0.55);
            head.renderOrder = -1;
            head.visible = !calm();
            scene.add(halo, core, head);
            tr.items.push(halo, core, head);
            tr.path = leg.path;
            await tween(Math.max(220, core.userData.total / TRACE_SPEED * 1000), (e, p) => {
                if (my !== traceRun) return;
                core.userData.setProgress(e);
                halo.userData.setProgress(e);
                const at = core.userData.at(e);
                head.position.set(at.x, at.y + 0.14, at.z);
                tr.p = p;
            });
            if (my !== traceRun) return;
            scene.remove(head);
            head.material.dispose();
            tr.items.splice(tr.items.indexOf(head), 1);
            if (!o.noRing && LINK_END[leg.path]) ringPulse(leg.rev ? null : LINK_END[leg.path], key);
        }
        if (my !== traceRun) return;
        if (o.ringAt) ringPulse(o.ringAt, key);
        await wait(calm() ? 1500 : o.hold ?? 1500);
        if (my !== traceRun) return;
        const ops = tr.items.map((it) => it.material.opacity);
        await tween(420, (e) => { if (my === traceRun) tr.items.forEach((it, i) => { it.material.opacity = ops[i] * (1 - e); }); });
        dropTrace(tr);
    })();
}
// a path check walk, the way the mock walks it: a ring on the admin server for the start screen, a line to the
// database for the save, again for the questions and again for the test sign off, a ring on the admin server for the mail login. onStep tells the
// page which step runs now, so the header chips follow the walk
async function walk(steps, onStep) {
    const my = traceRun;
    if (onStep) onStep(null, 'begin');
    for (const s of steps) {
        if (my !== traceRun) return;
        if (onStep) onStep(s.key, 'now');
        if (s.key === 'db' || s.key === 'questions' || s.key === 'save') await trace([{ path: 'adminDb' }], s.tone, { thin: true, off: -0.2, hold: 150, noRing: true });
        else { ringPulse('admin', s.tone); await wait(calm() ? 0 : 650); }
        if (my !== traceRun) return;
        if (onStep) onStep(s.key, 'done');
    }
    if (onStep && my === traceRun) onStep(null, 'end');
}
// what came after a save (maintenanceTwinPlan legs): a sent email along the admin server's email link, or a ring on the
// email part when the kiosk server sent it, a red ring on the server for a failed email, and the walls loading the leaf
// from the database through the kiosk server. The line is the blue of a sign off, amber when the step was slow
function playLeg(leg) {
    const key = leg.tone === 'bad' ? 'red' : leg.tone === 'warn' ? 'amber' : 'blue';
    if (leg.kind === 'wall') return trace([{ path: 'kioskDb', rev: true }, { path: 'kioskTree' }], key, { thin: true, hold: 400, ringAt: 'tree' });
    if (leg.kind !== 'email') return Promise.resolve();
    if (leg.via) return trace([{ path: leg.via }], key, { thin: true, hold: 400 });
    return ringPulse(leg.at, key, 900);
}
function playEvent(ev, onStep) {
    if (ev.kind === 'leg') return playLeg(ev.leg);
    if (ev.kind === 'path') return walk(ev.steps, onStep);
    if (ev.kind === 'health') return Promise.all(ev.legs.map((l) => trace([{ path: l.path }], l.tone, { thin: true, hold: 400 })));
    if (ev.kind === 'beat') return trace([{ path: ev.stand }], 'green', { thin: true, hold: 500, noRing: true });
    return Promise.resolve();
}
// plays the events from maintenanceTwinPlan.events, each after its own delay. Nothing plays while the view is hidden
export function play(list, onStep) {
    if (!shown || document.hidden || !Array.isArray(list)) return;
    const my = traceRun;
    for (const ev of list) {
        wait(ev.delay || 0).then(() => { if (my === traceRun && shown) playEvent(ev, onStep); });
    }
}
// the lines drawn now: colour, link and how far along (for the checks)
export function tracesBusy() { return [...traces].map((tr) => ({ key: tr.key, path: tr.path, p: Math.round(tr.p * 100) / 100 })); }
export function traceMemory() { return { geometries: renderer.info.memory.geometries, traces: traces.size }; }

// labels: HTML chips pinned to points in the scene, each tied to its point by a thin line. A label tries the sides
// listed for it, best first, and moves further out or slides along until it covers no part (its own one neither), no
// word on the floor, no other label and no note; this runs again on every turn of the scene, so the labels never pile up
const LABELS = new Map();
const NS = 'http://www.w3.org/2000/svg';
const linesEl = document.createElementNS(NS, 'svg');
linesEl.setAttribute('class', 'links');
linesEl.setAttribute('aria-hidden', 'true');
labelsEl.appendChild(linesEl);
const _v = new THREE.Vector3();
function placeOne(L) {
    _v.copy(L.anchor).project(camera);
    L.x = (_v.x + 1) / 2 * W;
    L.y = (1 - _v.y) / 2 * H;
}
function placeLabels() { for (const L of LABELS.values()) placeOne(L); layout(); }
// The drawn body of each part, and each word on the floor, as the few points that make up its outline from any side.
// Nothing in the scene moves, so they are read once, and a frame of a turn only has to work out where they land on screen
const BODIES = new Map();
function readBodies() {
    const _q = new THREE.Vector3(), looks = [];
    for (let i = 0; i < 90; i++) {
        const y = 1 - (i + 0.5) / 45, r = Math.sqrt(1 - y * y), a = i * 2.399963;
        looks.push([Math.cos(a) * r, y, Math.sin(a) * r]);
    }
    scene.updateMatrixWorld(true);
    const read = (key, ...things) => {
        const all = [], keep = new Set();
        for (const thing of things) thing.traverse((o) => {
            const at = o.isMesh && !o.isInstancedMesh && o.geometry.attributes.position;
            for (let i = 0; at && i < at.count; i++) { _q.fromBufferAttribute(at, i).applyMatrix4(o.matrixWorld); all.push([_q.x, _q.y, _q.z]); }
        });
        for (const [x, y, z] of looks) {
            let far = -Infinity, best = null;
            for (const q of all) { const d = q[0] * x + q[1] * y + q[2] * z; if (d > far + 1e-9) { far = d; best = q; } }
            if (best) keep.add(best);
        }
        BODIES.set(key, [...keep]);
    };
    // with the ring at its foot, which shows its state
    for (const id in PARTS) read(id, PARTS[id].g, ...(PARTS[id].ring ? [PARTS[id].ring] : []));
    floorTexts.forEach((m, i) => read('word' + i, m));
}
// the outline of each body on screen: its corners in order (pts), the box around them and its area
const _m4 = new THREE.Matrix4();
const turnOf = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function outlines() {
    const e = _m4.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements;
    const out = {};
    for (const [key, body] of BODIES) {
        if (PARTS[key] && !PARTS[key].g.visible) continue;
        const px = body.map(([x, y, z]) => {
            const w = e[3] * x + e[7] * y + e[11] * z + e[15];
            return [((e[0] * x + e[4] * y + e[8] * z + e[12]) / w + 1) / 2 * W, (1 - (e[1] * x + e[5] * y + e[9] * z + e[13]) / w) / 2 * H];
        }).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
        const side = (list) => {
            const h = [];
            for (const q of list) { while (h.length > 1 && turnOf(h[h.length - 2], h[h.length - 1], q) <= 0) h.pop(); h.push(q); }
            h.pop();
            return h;
        };
        const pts = [...side(px), ...side(px.slice().reverse())], ys = pts.map((q) => q[1]);
        const s = { l: px[0][0], t: Math.min(...ys), r: px[px.length - 1][0], b: Math.max(...ys), pts, word: !PARTS[key] };
        s.area = Math.max(1, areaOf(pts));
        out[key] = s;
    }
    return out;
}
function areaOf(pts) {
    let a = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) a += pts[j][0] * pts[i][1] - pts[i][0] * pts[j][1];
    return Math.abs(a) / 2;
}
// the part of an outline on one side of a line along x (k 0) or y (k 1)
function cutAt(pts, k, at, up) {
    const next = [];
    for (let i = 0, p = pts[pts.length - 1]; i < pts.length; i++) {
        const q = pts[i], pin = (p[k] - at) * up >= 0, qin = (q[k] - at) * up >= 0;
        if (pin !== qin) { const f = (at - p[k]) / (q[k] - p[k]); next.push([p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]); }
        if (qin) next.push(q);
        p = q;
    }
    return next;
}
// how many px of an outline a box covers, with gap px of air around the box
function covered(b, s, gap) {
    if (b.r + gap <= s.l || b.l - gap >= s.r || b.b + gap <= s.t || b.t - gap >= s.b) return 0;
    let pts = cutAt(s.pts, 0, b.l - gap, 1);
    if (pts.length) pts = cutAt(pts, 0, b.r + gap, -1);
    if (pts.length) pts = cutAt(pts, 1, b.t - gap, 1);
    if (pts.length) pts = cutAt(pts, 1, b.b + gap, -1);
    return pts.length > 2 ? areaOf(pts) : 0;
}
// the outermost point of an outline on one side, looking only at the strip a label takes there: N and S look at x from lo
// to hi, W and E at y. null when the outline does not reach into the strip
function edgeOf(s, dir, lo, hi) {
    const k = dir === 'N' || dir === 'S' ? 0 : 1, sign = dir === 'N' || dir === 'W' ? -1 : 1;
    let best = null;
    for (let i = 0, j = s.pts.length - 1; i < s.pts.length; j = i++) {
        const p = s.pts[j], q = s.pts[i], a = p[k], b = q[k];
        if (Math.max(a, b) < lo || Math.min(a, b) > hi) continue;
        for (const u of [Math.min(Math.max(a, lo), hi), Math.min(Math.max(b, lo), hi)]) {
            const v = a === b ? q[1 - k] : p[1 - k] + (q[1 - k] - p[1 - k]) * (u - a) / (b - a);
            if (best === null || (v - best) * sign > 0) best = v;
        }
    }
    return best;
}
// the box around each part's outline, so the chip of a dot can stay off the parts it does not belong to
function partRects() {
    const all = outlines();
    return Object.fromEntries(Object.keys(all).filter((id) => PARTS[id]).map((id) => [id, all[id]]));
}
let GAP = 11, sizesDirty = true, avoidEls = [];
// a label's size changes only with its text or the compact style, so it is measured then and not on every frame of a turn
function measureSizes() {
    let first = null;
    for (const L of LABELS.values()) {
        L.on = !L.el.hidden;
        if (!L.on) continue;
        L.w = L.el.offsetWidth;
        L.h = L.el.offsetHeight;
        L.ways = waysOf(L);
        first = first || L;
    }
    if (first) GAP = parseFloat(getComputedStyle(first.el).getPropertyValue('--g')) || 10;
    sizesDirty = false;
}
// how far out a label may move on each side, in px past the normal gap
const OUT = { N: [0, 12, 24, 38, 54, 72, 92], S: [0, 12, 24, 38, 54], W: [0, 16, 32, 50], E: [0, 16, 32, 50], NW: [0, 14, 30], NE: [0, 14, 30], SW: [0, 14, 30], SE: [0, 14, 30] };
// on a phone the parts sit close together and the labels fill most of the view, so a label there may move further out
// to reach the free room; its line stays drawn to its part
const OUT_FAR = { N: [...OUT.N, 116, 144], S: [...OUT.S, 74, 98, 126], W: [...OUT.W, 72, 98], E: [...OUT.E, 72, 98], NW: [...OUT.NW, 50, 74, 100], NE: [...OUT.NE, 50, 74, 100], SW: [...OUT.SW, 50, 74, 100], SE: [...OUT.SE, 50, 74, 100] };
// the place of a label on one side of its part, slid along by slide: beside the outline of the part, so it never covers
// the thing it names. This is the box closest to the part; further out only moves it along that side
function labelBox(L, dir, slide, own) {
    const w = L.w, h = L.h, d = GAP * 0.7;
    if (dir === 'W' || dir === 'E') {
        // beside the middle of the part, not at its top edge
        const lift = (own.b - own.t) * 0.3, t = Math.min(Math.max(L.y, own.t + lift), own.b - lift) + slide - h / 2;
        const at = edgeOf(own, dir, t, t + h) ?? L.x, x = dir === 'W' ? at - GAP - w : at + GAP;
        return { l: x, t, r: x + w, b: t + h };
    }
    const l = L.x + (dir[1] === 'W' ? -d - w : dir[1] === 'E' ? d : slide - w / 2), gap = dir[1] ? d : GAP;
    const at = edgeOf(own, dir[0], l, l + w) ?? L.y, t = dir[0] === 'N' ? at - gap - h : at + gap;
    return { l, t, r: l + w, b: t + h };
}
const STEP = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0], NW: [-0.7, -0.7], NE: [0.7, -0.7], SW: [-0.7, 0.7], SE: [0.7, 0.7] };
// where the line of a label starts and ends: from just inside the outline of the part, on the side of the label, to the
// nearest edge of the label, just under it. So the line does not run over the part
function lineOf(L, dir, b, own) {
    let x = L.x, y = L.y;
    if (dir === 'W' || dir === 'E') {
        const lift = (own.b - own.t) * 0.3;
        y = Math.min(Math.max((b.t + b.b) / 2, own.t + lift), own.b - lift);
        x = (edgeOf(own, dir, y - 1, y + 1) ?? x) + (dir === 'W' ? 3 : -3);
    } else {
        x = Math.min(Math.max(x, own.l + 2), own.r - 2);
        y = (edgeOf(own, dir[0], x - 1, x + 1) ?? y) + (dir[0] === 'N' ? 3 : -3);
    }
    return { x, y, ex: Math.min(Math.max(x, b.l + 1), b.r - 1), ey: Math.min(Math.max(y, b.t + 1), b.b - 1) };
}
// whether the line k runs through the box b
function meetsBox(k, b) {
    if (Math.max(k.x, k.ex) <= b.l || Math.min(k.x, k.ex) >= b.r || Math.max(k.y, k.ey) <= b.t || Math.min(k.y, k.ey) >= b.b) return false;
    // all four corners on one side of the line: it passes the box
    const dx = k.ex - k.x, dy = k.ey - k.y, side = (x, y) => dx * (y - k.y) - dy * (x - k.x);
    const p = side(b.l, b.t), q = side(b.r, b.t), r = side(b.l, b.b), s = side(b.r, b.b);
    return !((p > 0 && q > 0 && r > 0 && s > 0) || (p < 0 && q < 0 && r < 0 && s < 0));
}
// a slid label keeps its point under (or beside) it, so the line stays short and straight
function slides(L, dir) {
    if (dir === 'N' || dir === 'S') { const s = Math.max(0, L.w / 2 - 14); return [0, -s / 2, s / 2, -s, s]; }
    if (dir === 'W' || dir === 'E') { const s = Math.max(0, L.h / 2 - 8); return [0, -s, s]; }
    return [0];
}
// the parts in the crowded middle choose first, the tablets and walls at the edges have room to move
const ORDER = ['kiosk', 'admin', 'db', 'hw', 'tree', 'pledge', 'archive', 'email', 'ai', 't3', 't2', 't1'];
// a cost this high means a label could only find a place past the edge of the view or on top of another label
const BAD = 4000;
// what a label pays for touching a body or a word at all, more than for any free place further out, and then for each px
const TOUCH = 600;
// for each line that runs under a label
const CROSS = 90;
// a label that pays more than this may find a better place when it chooses first
const FINE = 50;
// a label over more than a third of another part hides that part's state, so that place is not good either
const COVER = 1 / 3;
// parts that look the same: a label that stands nearer to another one of them than to its own part names the wrong one.
// The labels of the tablets are also easier to read when all stand on the same side
const KIND = { t1: 'tablet', t2: 'tablet', t3: 'tablet', admin: 'server', kiosk: 'server', tree: 'wall', pledge: 'wall' };
const NEARER = 300, SIDE = 60;
// a label that stands somewhere stays there until another place is better by more than this, so a new value or a small turn
// does not send the labels around. Each fit of the camera starts without it
const STAY = 120;
// every place a label may take, cheapest first: a side further down its list, a slide along that side and a longer line
// cost a little each. The list only changes with the size of the label, so it is kept between two frames
function waysOf(L) {
    // on the right a tablet label stays close to its tablet: further on it would stand at the servers
    const far = isCompact() ? OUT_FAR : OUT, list = [], near = (dir) => dir === 'E' && KIND[L.key] === 'tablet';
    let from = 0;
    L.dirs.forEach((dir, i) => {
        for (const s of slides(L, dir)) { for (const out of near(dir) ? [0, 16, 32] : far[dir]) list.push({ dir, s, out, from, cost: i * 40 + Math.abs(s) * 0.25 + out }); from++; }
    });
    return list.sort((p, q) => p.cost - q.cost);
}
// what one of these places costs in this view, whatever the other labels do: its box, its line and what lies under them.
// near holds the box at the part for each side and slide, which all the places further out there share
function placeAt(L, way, near, notes, shapes, kinds) {
    const EDGE = 2, AIR = 2, own = shapes[L.key], dx = STEP[way.dir][0] * way.out, dy = STEP[way.dir][1] * way.out;
    const at = near[way.from] || (near[way.from] = labelBox(L, way.dir, way.s, own));
    const b = { l: at.l + dx, t: at.t + dy, r: at.r + dx, b: at.b + dy };
    let c = way.cost, cover = 0;
    const ox = Math.max(0, EDGE - b.l) + Math.max(0, b.r - W + EDGE), oy = Math.max(0, EDGE - b.t) + Math.max(0, b.b - H + EDGE);
    if (ox || oy) c += BAD + (ox + oy) * 40;
    for (const o of notes) c += clash(b, o);
    const line = lineOf(L, way.dir, b, own), kind = kinds[L.key], gap = (GAP + way.out) * (way.dir[1] ? 0.7 : 1);
    for (const id in shapes) {
        const o = shapes[id], other = o !== own && !o.word;
        if (kind && other && kinds[id] === kind && covered(b, o, gap)) c += NEARER;
        if (way.out && other && meetsBox(line, o)) c += CROSS / 4;
        const px = covered(b, o, AIR);
        if (!px) continue;
        c += TOUCH + px;
        // covering another part hides its state, so the share of that part under the label costs too
        if (other) { const share = px / o.area; c += 600 * share; cover = Math.max(cover, share); }
    }
    return { box: b, line, cost: c, cover, side: kind === 'tablet' ? way.dir[0] : null, way };
}
// what two boxes on top of each other cost
function clash(a, b) {
    const PAD = 4, x = Math.min(a.r, b.r) - Math.max(a.l, b.l) + PAD, y = Math.min(a.b, b.b) - Math.max(a.t, b.t) + PAD;
    return x > 0 && y > 0 ? BAD + 1000 + x * y : 0;
}
// one round: each label in turn takes its cheapest place beside the ones before it, and then each one looks again with all
// the others in place. stay: it starts with all of them where they stand now. Returns the places, their summed cost and the
// label worst off
function arrangeOnce(vis, placeOf, stay) {
    const at = new Map(), same = (way, L) => way.from === L.stood.from && way.out === L.stood.out;
    if (stay) for (const L of vis) { const i = L.stood ? L.ways.findIndex((way) => same(way, L)) : -1; if (i >= 0) at.set(L, { p: placeOf(L, i), cost: 0 }); }
    const take = (L) => {
        let best = null, cost = Infinity;
        for (let i = 0; i < L.ways.length && L.ways[i].cost < cost; i++) {
            const p = placeOf(L, i);
            let c = p.cost;
            for (const [M, o] of at) {
                if (c >= cost) break;
                // no line runs under another label either
                if (M !== L) c += clash(p.box, o.p.box) + (meetsBox(p.line, o.p.box) ? CROSS : 0) + (meetsBox(o.p.line, p.box) ? CROSS : 0);
                if (p.side !== null && o.p.side !== null && p.side !== o.p.side) c += SIDE;
            }
            if (L.stood && !same(p.way, L)) c += STAY;
            if (c < cost) { cost = c; best = p; }
        }
        const moved = !at.has(L) || at.get(L).p !== best;
        at.set(L, { p: best, cost });
        return moved;
    };
    vis.forEach(take);
    for (let look = 0; look < 4 && vis.filter(take).length; look++);
    let total = 0, worst = null, worstCost = 0, ok = true;
    for (const [L, { p, cost }] of at) {
        total += cost;
        const bad = cost >= BAD ? cost : p.cover > COVER ? BAD - 1 : cost;
        if (bad >= BAD - 1) ok = false;
        if (bad > FINE && bad >= worstCost) { worst = L; worstCost = bad; }
    }
    return { at, total, worst, ok };
}
// the notes that lie over the scene (Drag to turn, the time of a playback, the title row of the card), as boxes
function noteBoxes() {
    const sr = stage.getBoundingClientRect(), out = [];
    for (const el of avoidEls) {
        const r = el.getBoundingClientRect();
        if (r.width) out.push({ l: r.left - sr.left, t: r.top - sr.top, r: r.right - sr.left, b: r.bottom - sr.top });
    }
    return out;
}
// picks a place for every label; a label left without a good place chooses first in the next round, and the best of
// four rounds is kept, or the places from before when they are still as good. Returns the summed cost and whether every label found a good place
function arrange(notes = noteBoxes(), kinds = KIND) {
    let order = [...ORDER.map((k) => LABELS.get(k)), ...[...LABELS.values()].filter((L) => !ORDER.includes(L.key))].filter((L) => L && L.on);
    // a place is worked out the first time a label looks at it, and most labels find a good one early in their list
    const shapes = outlines(), known = new Map(order.map((L) => [L, { near: [], at: [] }]));
    const placeOf = (L, i) => { const k = known.get(L); return k.at[i] || (k.at[i] = placeAt(L, L.ways[i], k.near, notes, shapes, kinds)); };
    let keep = order.some((L) => L.stood) ? arrangeOnce(order, placeOf, true) : null;
    for (let round = 0; round < 4; round++) {
        const r = arrangeOnce(order, placeOf);
        // a round where every label found a good place wins over one where some label did not, whatever the totals
        if (!keep || (r.ok && !keep.ok) || (r.ok === keep.ok && r.total < keep.total)) keep = r;
        if (!r.worst || r.worst === order[0]) break;
        order = [r.worst, ...order.filter((L) => L !== r.worst)];
    }
    for (const [L, { p }] of keep.at) { L.box = p.box; L.route = p.line; }
    return keep;
}
// how long the labels keep their sizes before the scene is fitted to them, in ms
const CALM = 1000;
let rq = 0;
function layout() {
    if (!labelsEl.getClientRects().length) { sizesDirty = true; return; }
    const measured = sizesDirty;
    if (measured) measureSizes();
    const got = arrange();
    for (const [L, { p }] of got.at) L.stood = p.way;
    // a label that is a lot longer or shorter than at the fit (another state, a tablet that came back) fits the scene again:
    // at once when a label has no good place now, else when they rest, or a playback would make the scene grow and shrink.
    // A hidden scene has nobody to disturb, so it does not wait
    if (measured && CAM) {
        clearTimeout(rq);
        const other = [...LABELS.values()].some((L) => L.on && (L.fw < 0 || Math.abs(L.w - L.fw) > 24 || Math.abs(L.h - L.fh) > 4));
        if (other) rq = setTimeout(() => { fitW = 0; refit(); }, got.ok && shown ? CALM : 0);
    }
    for (const L of LABELS.values()) {
        const b = L.on ? L.box : null;
        L.line.style.display = b ? '' : 'none';
        if (!b) continue;
        L.el.style.translate = Math.round(b.l) + 'px ' + Math.round(b.t) + 'px';
        const k = L.route;
        L.line.setAttribute('x1', k.x.toFixed(1));
        L.line.setAttribute('y1', k.y.toFixed(1));
        L.line.setAttribute('x2', k.ex.toFixed(1));
        L.line.setAttribute('y2', k.ey.toFixed(1));
    }
    // the feedback chips keep off the labels, so they move when a label moves
    placeDots();
}
let dq = 0;
function queueLayout() { sizesDirty = true; if (!dq) dq = setTimeout(() => { dq = 0; layout(); }, 0); }
// what lies over the scene, so no label may go under it: one element or a list of them
function setAvoid(els) { avoidEls = [els || []].flat(); queueLayout(); }
// in a turned view the sides listed for a label can all be taken, so the others come after them
const ANY = ['N', 'S', 'NW', 'NE', 'SW', 'SE', 'W', 'E'];
// a label is a name, a short grey note and one line of state; every text goes in with textContent only, because a
// tablet names itself when it reports
function mkLabel(key, anchor, dirs, title, em = '') {
    const el = document.createElement('div');
    el.className = 'lab';
    el.dataset.part = key;
    const b = document.createElement('b');
    b.append(document.createElement('i'));
    const t = document.createElement('span');
    t.className = 'tt';
    t.textContent = title;
    const e = document.createElement('em');
    e.textContent = em;
    b.append(t, e);
    const s = document.createElement('span');
    s.className = 'sub';
    el.append(b, s);
    labelsEl.appendChild(el);
    const line = linesEl.appendChild(document.createElementNS(NS, 'line'));
    const L = { key, el, t, e, s, line, anchor: new THREE.Vector3(anchor[0], anchor[1], anchor[2]), dirs: [...new Set([...dirs.split(' '), ...ANY])], x: 0, y: 0, on: false, w: 0, h: 0, fw: -1, fh: -1, box: null, route: null, ways: [], stood: null, m: null, more: '[]' };
    LABELS.set(key, L);
    placeOne(L);
    return L;
}
// true when something on the label changed
function setLabel(key, v) {
    const L = LABELS.get(key);
    let changed = false;
    const put = (node, text) => {
        const next = text === null || text === undefined ? '' : String(text);
        if (node.textContent !== next) { node.textContent = next; changed = true; }
    };
    if (v.title !== undefined) put(L.t, v.title);
    if (v.em !== undefined) put(L.e, v.em);
    put(L.s, v.sub);
    if (L.el.hidden !== !!v.hidden) { L.el.hidden = !!v.hidden; changed = true; }
    return changed;
}
// the line of names and values on each label in the larger view: { part: [[name, value]] }, or null for none
function setMore(all) {
    let changed = false;
    for (const L of LABELS.values()) {
        const list = (all && all[L.key]) || [], key = JSON.stringify(list);
        if (key === L.more) continue;
        changed = true;
        L.more = key;
        if (!L.m) { L.m = document.createElement('span'); L.m.className = 'more'; L.el.append(L.m); }
        L.m.replaceChildren(...list.map(([name, value]) => {
            const s = document.createElement('span'), b = document.createElement('b');
            b.textContent = value;
            s.append(name + ' ', b);
            return s;
        }));
    }
    if (changed) queueLayout();
}
const hwNums = {};
function buildLabels() {
    // the sides each label may use, best first: tablets look out to the left, the wall screens to the right. The floor on the
    // right of the tablets is free too, and there all three labels can stand in one column
    [-2.6, 0.4, 3.4].forEach((z, i) => mkLabel('t' + (i + 1), [-8.0, 1.42, z - 0.08], 'W NW E SW N S', 'Tablet ' + (i + 1)));
    mkLabel('admin', [-2.0, 1.36, 1.03], 'N NW NE W', 'Admin server');
    // below the kiosk server, so its links to the database and the wall screens stay in view
    mkLabel('kiosk', [2.0, PT, 2.12], 'S SE SW E', 'Kiosk server');
    mkLabel('db', [0.3, 1.08, -1.9], 'N NE NW', 'Database', 'MySQL');
    mkLabel('ai', [-3.0, PT + 0.26, -2.9], 'N W NW SW', 'Local AI');
    mkLabel('archive', [2.9, PT + 1.0, -2.2], 'N NE E', 'Archive');
    const hw = mkLabel('hw', [-2.85, PT, 2.95], 'S SW SE W', 'Server PC load', 'every 5 s');
    hw.el.querySelector('b i').remove();
    const row = document.createElement('span');
    row.className = 'hw';
    for (const [k, name] of [['cpu', 'CPU'], ['mem', 'Memory'], ['gpu', 'GPU'], ['disk', 'Disk']]) {
        const s = document.createElement('s');
        s.style.setProperty('--k', 'var(--tw-hw-' + k + ')');
        const b = document.createElement('b');
        s.append(name + ' ', b);
        row.append(s);
        hwNums[k] = b;
    }
    hw.el.insertBefore(row, hw.s);
    mkLabel('tree', [7.9, 2.76, -1.2], 'N E NE NW', 'Tree wall');
    mkLabel('pledge', [7.9, 0.02, 3.95], 'S E SE SW', 'Pledgeboard', '/pledgeboard');
    mkLabel('email', [6.6, 0.78, -5.0], 'N NE E NW', 'Email');
}

function setStatus(id, s) {
    const p = PARTS[id];
    p.status = s;
    const key = SC[s], col = P[key], dark = isDark();
    if (p.ring) p.ring.material.color.set(col);
    if (p.glow) {
        const m = p.glow.material, hi = s !== 'ok';
        m.color.set(col);
        m.opacity = dark ? (hi ? 0.6 : 0.35) : (hi ? 0.42 : 0.22);
        const blend = dark ? THREE.AdditiveBlending : THREE.NormalBlending;
        if (m.blending !== blend) { m.blending = blend; m.needsUpdate = true; }
    }
    for (const m of p.leds) m.color.set(p.ledsDark ? P.screen : col);
    const L = LABELS.get(id);
    if (L) {
        L.el.dataset.s = s;
        L.el.style.setProperty('--c', 'var(--tw-' + key + ')');
        L.line.style.setProperty('--c', 'var(--tw-' + key + ')');
    }
    invalidate();
}

// a missing reading shows n/a, like the flat map, and keeps its bar low
// note: the small text after "Server PC load" ("every 5 s" live, the time of the saved reading in the playback)
function setBars(vals, ms = 700, note = 'every 5 s') {
    const to = {};
    for (const k of HW_KEYS) {
        const v = vals ? vals[k] : null;
        to[k] = typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null;
    }
    const from = { ...HWV };
    for (const k of HW_KEYS) HWV[k] = to[k] === null ? 0 : to[k];
    const bars = PARTS.hw.bars;
    tween(ms, (e) => { for (const k of HW_KEYS) bars[k].scale.y = Math.max(0.01, (from[k] + (HWV[k] - from[k]) * e) / 100 * 1.18); });
    for (const k of HW_KEYS) hwNums[k].textContent = to[k] === null ? 'n/a' : Math.round(to[k]) + '%';
    const L = LABELS.get('hw');
    if (L && L.e.textContent !== note) L.e.textContent = note;
    queueLayout();
}

function applyLights() {
    const d = isDark();
    hemi.intensity = d ? 0.45 : 0.7;
    sun.intensity = d ? 0.7 : 1.1;
    scene.environmentIntensity = d ? 0.45 : 0.9;
    SHADOW_MAT.opacity = d ? 0.55 : 0.3;
}
// the admin theme changed: read the colours again and repaint every material and drawn screen
function refreshTheme() {
    readPalette();
    for (const m of tinted) { m.color.set(P[m.userData.key]); if (m.userData.emit) m.emissive.set(P[m.userData.key]); }
    for (const r of redraws) r();
    applyLights();
    for (const id of STATUS_IDS) setStatus(id, PARTS[id].status);
    recolourDots();
    recolourTraces();
    invalidate();
}

// New feedback: a dot from the server that took it to the database, with a chip that names each step and its real time
// (the steps come from maintenanceTwinPlan.signoffs). The three dots are made once and reused. Each run of a dot has a
// number; hiding the view, or a newer dot in the same slot, changes it, so the older run stops at its next step and its
// animation stops writing to the dot at once.
const DOT_LIFT = 0.16;
const DOT_HOLD_MS = 4000;     // the end chip stays this long, and longer while the pointer is on it
const DOT_HALO = 0.4;
const DOT_ROUTE = { admin: 'adminDb', kiosk: 'kioskDb' };
const DOT_KEY = { go: 'blue', ok: 'green', warn: 'amber', bad: 'red', off: 'graphite' };
const DOTS = [];
const _d = new THREE.Vector3();
const dotMat = (map, opacity) => new THREE.SpriteMaterial({ map, transparent: true, opacity, depthTest: false, depthWrite: false });
for (let i = 0; i < 3; i++) {
    const halo = new THREE.Sprite(dotMat(GLOW, DOT_HALO));
    const core = new THREE.Sprite(dotMat(SOFT, 1));
    halo.renderOrder = 30;
    core.renderOrder = 31;
    const g = new THREE.Group();
    g.add(halo, core);
    g.visible = false;
    scene.add(g);
    const chip = document.createElement('div');
    chip.className = 'lab sig';
    chip.hidden = true;
    // the rows of the Recent feedback card open the same journey from the keyboard
    chip.setAttribute('aria-hidden', 'true');
    const b = document.createElement('b');
    const text = document.createElement('span');
    text.className = 'tt';
    b.append(document.createElement('i'), text);
    chip.append(b);
    labelsEl.appendChild(chip);
    const d = { g, halo, core, chip, text, run: 0, since: null, tone: '', hover: false, moving: false, id: '', pick: null, w: 0, h: 0, l: null, t: null };
    chip.addEventListener('click', () => { if (d.id && d.pick) d.pick(d.id); });
    chip.addEventListener('pointerenter', () => { d.hover = true; });
    chip.addEventListener('pointerleave', () => { d.hover = false; placeDots(); });
    DOTS.push(d);
}
// a dot is for what happens while someone watches: with the tab hidden its run would only pause, then finish an old
// replay later, so the dots go at once
document.addEventListener('visibilitychange', () => { if (document.hidden) clearDots(); });
function dotTone(d, tone) {
    const key = DOT_KEY[tone] || 'ink';
    d.core.material.color.set(P[key]);
    d.halo.material.color.set(P[key]);
    d.chip.dataset.s = tone || '';
    d.chip.style.setProperty('--c', 'var(--tw-' + key + ')');
    d.tone = tone;
    invalidate();
}
function recolourDots() { for (const d of DOTS) { if (d.since !== null) dotTone(d, d.tone); if (d.trail) for (const m of d.trail) m.material.color.set(P.blue); } }
// the blue line a moving dot leaves on its link, like the sign off line of the legend
function dotTrail(d, pts) {
    trailOff(d);
    const halo = ribbonMesh(pts, 0.13 * 3.4, 0.01, 'blue', isDark() ? 0.45 : 0.3, { map: BANDTEX });
    const core = ribbonMesh(pts, 0.13, 0.014, 'blue', 0.95);
    halo.renderOrder = -3;
    core.renderOrder = -2;
    for (const m of [halo, core]) { m.userData.setProgress(0); scene.add(m); }
    d.trail = [halo, core];
}
function trailOff(d) {
    if (!d.trail) return;
    for (const m of d.trail) { scene.remove(m); m.geometry.dispose(); m.material.dispose(); }
    d.trail = null;
}
// a chip sits next to its dot and always inside the stage. While its dot runs, the chip rides straight above it, or
// below it when other running chips would push it out of reach. While
// its dot rests (waiting, or at its end) the chip takes the nearest free place within reach: above, beside or below
// the dot, moved on past any label or chip in the way. A place is free when it covers no part label, not the card title
// and no chip placed before it, so a held chip does not hide the state of a part. A place that also keeps off the other
// parts comes first, so a "Daily limit" chip is not drawn on the database it never reached, but only while every chip
// still finds a free place that way, because the labels show the state and the parts do not. When nothing within
// reach is free, the chip takes the place beside its dot that covers the least of the labels, rather than drift away
// from its dot. A chip under the pointer stays where it is, so a click does not miss, until a label moves under it.
const DOT_REACH = 96;
function placeDots() {
    const live = DOTS.filter((d) => d.since !== null && !d.chip.hidden).sort((a, b) => (b.hover - a.hover) || (a.since - b.since));
    if (!live.length) return;
    const signs = [...LABELS.values()].filter((L) => L.on && L.box).map((L) => L.box);
    signs.push(...noteBoxes());
    let parts = null;
    // in the way means closer than 3 px, and a move leaves 4 px, so rounding never finds the same box again
    const meets = (list, l, t, w, h, gap = 3) => list.find((p) => l < p.r + gap && p.l < l + w + gap && t < p.b + gap && p.t < t + h + gap);
    const under = (l, t, w, h) => signs.reduce((s, p) => s + Math.max(0, Math.min(l + w, p.r) - Math.max(l, p.l)) * Math.max(0, Math.min(t + h, p.b) - Math.max(t, p.t)), 0);
    // the closest place within reach of the dot at x, y that meets nothing in the list, on a 4 px grid (2 px with a smaller gap); null
    // when there is none. Only used when the 12 places all fail, so a chip covers a label only when no room is left within reach.
    // Like the 12 places it stays 14 px from the dot, so the chip never hides its own dot. A gap of 2 brings the chip close
    // to a label for a short stage where the 3 px gap leaves no room. A gap of 0 is only tried after that, because chips and
    // labels are drawn at whole pixels and their sizes are rounded too (a chip counts as 22 px tall but draws 22.13 px), so a
    // chip that only touches a label can cover it on screen by up to a third of a pixel. That still beats covering the label
    // properly when even 2 px is not free
    const nearestFree = (x, y, w, h, list, gap = 3) => {
        let best = null;
        const step = gap >= 3 ? 4 : 2;
        for (let t = Math.max(4, y - DOT_REACH - h); t <= Math.min(H - h - 4, y + DOT_REACH); t += step) {
            for (let l = Math.max(4, x - DOT_REACH - w); l <= Math.min(W - w - 4, x + DOT_REACH); l += step) {
                const far = Math.hypot(Math.max(l - x, 0, x - l - w), Math.max(t - y, 0, y - t - h));
                if (far < 14 || far > DOT_REACH || (best && far >= best.far) || meets(list, l, t, w, h, gap)) continue;
                best = { l, t, far };
            }
        }
        return best;
    };
    // lays out every chip in turn; with keepOff a resting chip first looks for a free place off the other parts too.
    // free turns false when a resting chip finds no free place within reach
    const lay = (keepOff) => {
        const chips = [];
        let free = true;
        for (const d of live) {
            let { l, t } = d;
            // a chip under the pointer keeps its place, unless a label has moved under it (the camera easing back
            // after a drag that ended on the chip)
            if (!d.hover || l === null || meets(signs, l, t, d.w, d.h, 0)) {
                _d.copy(d.g.position).project(camera);
                const x = (_d.x + 1) / 2 * W, y = (1 - _d.y) / 2 * H, w = d.w, h = d.h;
                // a place on one side of the dot, slid along by s, moved on past everything in the list; null when it
                // leaves the stage. far is the gap between the dot and the nearest edge of the chip
                const spot = (dir, s, list) => {
                    const side = dir === 'right' || dir === 'left';
                    let sl = dir === 'right' ? x + 14 : dir === 'left' ? x - w - 14 : Math.max(4, Math.min(x - w / 2 + s, W - w - 4));
                    let st = dir === 'up' ? y - h - 14 : dir === 'down' ? y + 14 : y - h / 2, p, n = list.length + 1;
                    while ((p = meets(list, sl, st, w, h)) && n-- > 0) {
                        if (dir === 'up') st = p.t - h - 4;
                        else if (dir === 'down') st = p.b + 4;
                        else if (dir === 'right') sl = p.r + 4;
                        else sl = p.l - w - 4;
                    }
                    if (p || st < 4 || st > H - h - 4 || (side && (sl < 4 || sl > W - w - 4))) return null;
                    return { l: sl, t: st, far: Math.hypot(Math.max(sl - x, 0, x - sl - w), Math.max(st - y, 0, y - st - h)) };
                };
                const tries = [['up', 0], ['up', w / 2], ['up', -w / 2], ['right', 0], ['left', 0], ['down', 0], ['down', w / 2], ['down', -w / 2], ['up', w], ['up', -w], ['down', w], ['down', -w]];
                let at = null;
                if (d.moving) {
                    // above the dot, else below it; when chips running beside it push both past the reach, the
                    // nearest of the other places that is still within reach
                    const near = (c) => c && c.far <= DOT_REACH;
                    at = [spot('up', 0, chips), spot('down', 0, chips)].find(near);
                    for (const [dir, s] of at ? [] : tries) {
                        const c = spot(dir, s, chips);
                        if (near(c) && (!at || c.far < at.far)) at = c;
                    }
                    at = at || nearestFree(x, y, w, h, chips) || spot('up', 0, chips) || spot('down', 0, chips);
                }
                else {
                    const all = chips.concat(signs);
                    const lists = [all];
                    if (keepOff) {
                        parts = parts || Object.values(partRects());
                        lists.unshift(all.concat(parts.filter((p) => x < p.l || x > p.r || y < p.t || y > p.b)));
                    }
                    for (const list of lists) {
                        for (const [dir, s] of tries) {
                            const c = spot(dir, s, list);
                            if (c && c.far <= DOT_REACH && (!at || c.far < at.far)) at = c;
                        }
                        if (at) break;
                    }
                    if (!at) at = nearestFree(x, y, w, h, all) || nearestFree(x, y, w, h, all, 2) || nearestFree(x, y, w, h, all, 0);
                    if (!at) {
                        free = false;
                        let least = Infinity;
                        for (const [dir, s] of tries) {
                            const c = spot(dir, s, chips);
                            const u = c && c.far <= DOT_REACH ? under(c.l, c.t, w, h) : Infinity;
                            if (u < least) { least = u; at = c; }
                        }
                    }
                }
                at = at || { l: Math.max(4, Math.min(x - w / 2, W - w - 4)), t: Math.max(4, Math.min(y - h - 14, H - h - 4)) };
                l = at.l;
                t = at.t;
            }
            chips.push({ l, t, r: l + d.w, b: t + d.h });
        }
        return { chips, free };
    };
    let res = lay(true);
    if (!res.free) res = lay(false);
    live.forEach((d, i) => {
        const c = res.chips[i];
        d.l = c.l;
        d.t = c.t;
        d.chip.style.translate = Math.round(c.l) + 'px ' + Math.round(c.t) + 'px';
    });
}
function dotText(d, text) {
    d.text.textContent = text;
    d.chip.hidden = false;
    d.w = d.chip.offsetWidth;
    d.h = d.chip.offsetHeight;
    placeDots();
}
function dotOff(d) {
    d.run++;
    d.since = null;
    d.id = '';
    d.pick = null;
    d.hover = false;
    d.moving = false;
    d.l = null;
    d.t = null;
    d.g.visible = false;
    trailOff(d);
    d.chip.hidden = true;
    d.chip.style.opacity = '';
}
function clearDots() {
    const any = DOTS.some((d) => d.since !== null);
    DOTS.forEach(dotOff);
    if (any) invalidate();
}
const wait = (ms) => new Promise((res) => setTimeout(res, ms));
// the start time of the dot in each slot, or null for a free slot
export function dotsBusy() { return DOTS.map((d) => d.since); }
// the feedback each slot's dot shows, or '' for a free slot, so a replay of the same feedback takes over its dot
export function dotIds() { return DOTS.map((d) => (d.since === null ? '' : d.id)); }
// stops every dot and coloured line at once, for the playback of a past moment, where nothing live may move
export function stopMotion() { clearDots(); clearTraces(); }
// whether the view is on screen now, so a dot sent from the journey can wait for it instead of being dropped
export function isShown() { return shown && !document.hidden; }
// where each shown dot sits on the stage now and how strongly its core shows (null for a slot with no dot in view), so
// a check can tell which part a dot is at, how far its chip is from it and whether it faded
export function dotSpots() {
    return DOTS.map((d) => {
        if (d.since === null || !d.g.visible) return null;
        const [x, y] = toPx(d.g.position);
        return { x, y, a: d.core.material.opacity };
    });
}
export function pulse(plans, onPick) {
    if (!shown || document.hidden || !Array.isArray(plans)) return;
    for (const p of plans) {
        const d = DOTS[p.slot];
        const pts = LINKS[DOT_ROUTE[p.from]];
        if (!d || !pts) continue;
        dotOff(d);
        d.since = performance.now() + p.delay;
        playDot(d, d.run, p, pts, onPick);
    }
}
async function playDot(d, run, p, pts, onPick) {
    const on = () => d.run === run;
    if (p.delay) await wait(p.delay);
    if (!on()) return;
    const len = pts.slice(1).reduce((s, [x, z], i) => s + Math.hypot(x - pts[i][0], z - pts[i][1]), 0);
    d.id = p.id;
    d.pick = onPick;
    d.g.position.copy(pointAt(pts, 0, DOT_LIFT));
    d.g.scale.setScalar(1);
    d.halo.scale.setScalar(0.95);
    d.core.scale.setScalar(0.34);
    d.core.material.opacity = 1;
    d.halo.material.opacity = DOT_HALO;
    d.g.visible = true;
    dotTone(d, 'go');
    if (calm()) {
        // reduced motion: only where it ended, for the same time. A dot with its own first text (a past feedback) shows
        // it first, so a past dot is never taken for a live one
        if (p.end.at === 'db') d.g.position.copy(pointAt(pts, len, DOT_LIFT));
        if (p.label) {
            dotText(d, p.label);
            await wait(1200);
            if (!on()) return;
        }
    } else {
        dotText(d, p.label || 'New feedback');
        await tween(350, (e) => { if (!on()) return; d.g.scale.setScalar(Math.max(0.01, e)); d.chip.style.opacity = String(e); });
        for (const s of p.steps) {
            if (!on()) return;
            d.moving = !!s.move;
            dotTone(d, s.tone || 'go');
            dotText(d, s.text);
            if (s.move) {
                dotTrail(d, pts);
                await tween(s.ms, (e) => { if (!on()) return; d.g.position.copy(pointAt(pts, e * len, DOT_LIFT)); for (const m of d.trail) m.userData.setProgress(e); placeDots(); });
            }
            else await wait(s.ms);
        }
        if (!on()) return;
        d.moving = false;
    }
    dotTone(d, p.end.tone);
    dotText(d, p.end.text);
    d.chip.style.opacity = '';
    // what the server recorded after the save (the email, the walls), one leg after another with its own text on the
    // chip, then the end again. The legs' lines follow the twin's own run, so a dot that is taken over stops starting
    // new legs but lets the one already drawing finish
    const after = Array.isArray(p.after) ? p.after : [];
    if (after.length) {
        await wait(calm() ? 0 : 700);
        for (const leg of after) {
            if (!on()) return;
            dotTone(d, leg.tone);
            dotText(d, leg.text);
            await playLeg(leg);
        }
        if (!on()) return;
        dotTone(d, p.end.tone);
        dotText(d, p.end.text);
    }
    await wait(DOT_HOLD_MS);
    while (on() && d.hover) await wait(250);
    if (!on()) return;
    await tween(400, (e) => { if (!on()) return; d.core.material.opacity = 1 - e; d.halo.material.opacity = DOT_HALO * (1 - e); if (d.trail) { d.trail[0].material.opacity = (isDark() ? 0.45 : 0.3) * (1 - e); d.trail[1].material.opacity = 0.95 * (1 - e); } d.chip.style.opacity = String(1 - e); });
    if (!on()) return;
    dotOff(d);
    invalidate();
}


// camera: a few left front three quarter views, from high above to lower ones that suit a wide, low stage
const CANDIDATES = [[-10, 48], [-10, 38], [-14, 31]];
const BASE_T = new THREE.Vector3(0.4, 0.4, -0.8);
const fitPts = [];
let CAM = null;
const _p = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
function collectFitPts() {
    fitPts.length = 0;
    const b = new THREE.Box3();
    const add = (o) => {
        b.setFromObject(o);
        for (let i = 0; i < 8; i++) fitPts.push(new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
    };
    for (const id in PARTS) add(PARTS[id].g);
    add(plate);
    for (const m of floorTexts) add(m);
}
function place(az, el, d, t) {
    const a = az * Math.PI / 180, e = el * Math.PI / 180;
    camera.position.set(t.x + d * Math.sin(a) * Math.cos(e), t.y + d * Math.sin(e), t.z + d * Math.cos(a) * Math.cos(e));
    camera.lookAt(t);
    camera.updateMatrixWorld(true);
}
function toPx(v) { _p.copy(v).project(camera); return [(_p.x + 1) / 2 * W, (1 - _p.y) / 2 * H, _p.z]; }
function sceneBox() {
    const b = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity, bad: false };
    for (const v of fitPts) {
        const [x, y, z] = toPx(v);
        if (z > 1 || z < -1) b.bad = true;
        b.x0 = Math.min(b.x0, x); b.x1 = Math.max(b.x1, x); b.y0 = Math.min(b.y0, y); b.y1 = Math.max(b.y1, y);
    }
    return b;
}
// the scene and every label at its first choice of side
function roomBox(S) {
    const U = { x0: S.x0, y0: S.y0, x1: S.x1, y1: S.y1 }, shapes = outlines();
    for (const L of LABELS.values()) {
        if (!L.on) continue;
        placeOne(L);
        const b = labelBox(L, L.dirs[0], 0, shapes[L.key]);
        U.x0 = Math.min(U.x0, b.l); U.x1 = Math.max(U.x1, b.r); U.y0 = Math.min(U.y0, b.t); U.y1 = Math.max(U.y1, b.b);
    }
    return U;
}
function pan(t, d, dx, dy) {
    const wpp = 2 * Math.tan(camera.fov * Math.PI / 360) * d / H;
    _r.setFromMatrixColumn(camera.matrixWorld, 0);
    _u.setFromMatrixColumn(camera.matrixWorld, 1);
    t.addScaledVector(_r, dx * wpp).addScaledVector(_u, -dy * wpp);
}
function solve(az, el) {
    const t = BASE_T.clone();
    let d = 40;
    for (let pass = 0; pass < 3; pass++) {
        let lo = 8, hi = 300;
        for (let i = 0; i < 32; i++) {
            const mid = (lo + hi) / 2;
            place(az, el, mid, t);
            const S = sceneBox();
            if (!S.bad && S.x0 >= 0 && S.y0 >= 0 && S.x1 <= W && S.y1 <= H) hi = mid; else lo = mid;
        }
        d = hi;
        place(az, el, d, t);
        const S = sceneBox();
        pan(t, d, (S.x0 + S.x1) / 2 - W / 2, (S.y0 + S.y1) / 2 - H / 2);
    }
    return { d, t };
}
// a narrow stage, and a short one, uses the smaller labels without the grey note, because the full size labels of the back
// parts (Database, Email) found no place inside a stage about 250 px tall
const isCompact = () => W < 820 || H < 270;
function sizeStage() {
    const r = stage.getBoundingClientRect();
    W = Math.max(2, Math.round(r.width));
    H = Math.max(2, Math.round(r.height));
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    stage.classList.toggle('compact', isCompact());
    // a phone stage (about 300 px wide) puts the four load values of Server PC load in two rows, because in one row
    // that label alone was almost as wide as the stage
    stage.classList.toggle('narrow', W < 340);
}
// looks at the scene from one side and distance, with the scene and the first places of its labels in the middle of the
// stage. The scene itself always stays inside; null when it does not fit from there
function aim(az, el, d, from) {
    const t = from.clone(), pad = isCompact() ? 5 : 9;
    const shift = (u0, u1, s0, s1, size) => Math.min(Math.max((u0 + u1 - size) / 2, s1 - size + pad), s0 - pad);
    for (let i = 0; i < 2; i++) {
        place(az, el, d, t);
        const S = sceneBox();
        if (S.bad || S.x1 - S.x0 > W - 2 * pad || S.y1 - S.y0 > H - 2 * pad) return null;
        const U = roomBox(S);
        pan(t, d, shift(U.x0, U.x1, S.x0, S.x1, W), shift(U.y0, U.y1, S.y0, S.y1, H));
    }
    place(az, el, d, t);
    return t;
}
// The labels need room too, so the camera starts where the scene alone fills the stage and steps back until every label
// has a good place. A step back makes the scene smaller, so it has to save more than this in the cost of the labels: less
// on a small stage, where the labels are large beside the parts
const BACK = 1.05, SMALLER = { compact: 130, full: 220 };
function search() {
    measureSizes();
    for (const L of LABELS.values()) L.stood = null;
    const notes = noteBoxes(), views = CANDIDATES.map(([az, el]) => ({ az, el, ...solve(az, el) }));
    const near = Math.min(...views.map((v) => v.d)), smaller = isCompact() ? SMALLER.compact : SMALLER.full;
    let best = null;
    // it stops when a smaller scene can not win any more, or has not for a while
    for (let n = 0; n < 60 && !(best && (n * smaller >= best.score || n > best.n + 8)); n++) {
        const d = near * BACK ** n;
        for (const v of views) {
            const t = d >= v.d && aim(v.az, v.el, d, v.t);
            if (!t) continue;
            for (const L of LABELS.values()) placeOne(L);
            // which part a label seems to name is left to the labels: it never makes the scene smaller
            const got = arrange(notes, {}), score = n * smaller + got.total;
            if (!best || score < best.score) best = { az: v.az, el: v.el, d, t, score, n, ok: got.ok };
        }
    }
    // a stage of a few px, while the window is being pulled small, has room for no view at all
    return best || { ...views[0], n: 0, ok: true };
}
// The extra line of the larger view is a gain only where there is room for it. In a low window it pushed labels over other
// parts or the scene far back, so there the labels go without it (is-lean) and the scene stays large
const ROOM = 3;
function fit() {
    stage.classList.remove('is-lean');
    let best = search();
    if (!isCompact() && [...LABELS.values()].some((L) => L.on && L.more !== '[]')) {
        stage.classList.add('is-lean');
        const lean = search();
        if (best.ok && best.n <= lean.n + ROOM) { stage.classList.remove('is-lean'); measureSizes(); } else best = lean;
    }
    for (const L of LABELS.values()) { L.fw = L.on ? L.w : -1; L.fh = L.on ? L.h : -1; }
    CAM = best;
    place(best.az, best.el, best.d, best.t);
    controls.target.copy(best.t);
    const a = best.az * Math.PI / 180, pol = (90 - best.el) * Math.PI / 180;
    controls.minAzimuthAngle = a - 0.5;
    controls.maxAzimuthAngle = a + 0.5;
    controls.minPolarAngle = Math.max(0.1, pol - 0.25);
    controls.maxPolarAngle = Math.min(1.45, pol + 0.2);
    controls.update();
    placeLabels();
    invalidate();
}
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = false;
controls.enableZoom = false;
controls.enablePan = false;
controls.rotateSpeed = 0.45;
// the controls keep every finger for the scene. In the card a finger that moves up or down scrolls the page, see admin.css
canvas.style.touchAction = '';
// the camera's matrix is only brought up to date when the scene is drawn, so it is updated here first, or the labels
// and chips are placed from the view one drag step back and a chip can land on its own dot while the view turns.
// A fast mouse sends several steps for one drawn frame, so the labels are placed once, just before that frame
controls.addEventListener('change', () => { camera.updateMatrixWorld(); turned = true; invalidate(); });
// a turned view eases back to the fitted one on release, because only the fitted view is checked to fit every label (also at 1280x650).
// It runs on its own frames, so a new state painted in the middle does not leave the view turned
let easeRaf = 0;
function viewNow() {
    _p.copy(camera.position).sub(controls.target);
    const d = _p.length();
    return { az: Math.atan2(_p.x, _p.z) * 180 / Math.PI, el: Math.asin(_p.y / d) * 180 / Math.PI, d };
}
function easeBack() {
    if (!CAM) return;
    cancelAnimationFrame(easeRaf);
    const from = viewNow(), t0 = performance.now();
    // a click without a turn has nothing to undo, so it costs no frames
    if (Math.abs(from.az - CAM.az) < 0.05 && Math.abs(from.el - CAM.el) < 0.05 && Math.abs(from.d - CAM.d) < 0.01) return;
    if (calm()) {
        place(CAM.az, CAM.el, CAM.d, CAM.t);
        for (const L of LABELS.values()) L.stood = null;
        placeLabels();
        invalidate();
        return;
    }
    const step = (now) => {
        const p = Math.min(1, (now - t0) / 650), e = ease(p);
        place(from.az + (CAM.az - from.az) * e, from.el + (CAM.el - from.el) * e, from.d + (CAM.d - from.d) * e, CAM.t);
        // back in the fitted view the labels take the places they had there
        if (p === 1) for (const L of LABELS.values()) L.stood = null;
        placeLabels();
        invalidate();
        easeRaf = p < 1 ? requestAnimationFrame(step) : 0;
    };
    easeRaf = requestAnimationFrame(step);
}
controls.addEventListener('start', () => { cancelAnimationFrame(easeRaf); easeRaf = 0; });
controls.addEventListener('end', easeBack);

// A click on a part or on its label (not a drag, which turns the view) asks the page to show that part's card, the same
// as a box on the map. The labels stay see-through to the pointer, so a drag that starts on a label still turns the view;
// the click is matched to a label by its box instead.
let pickFn = null;
export function setPick(fn) { pickFn = typeof fn === 'function' ? fn : null; }
const ray = new THREE.Raycaster(), ndc = new THREE.Vector2();
export function partAt(x, y) {
    // a label is drawn over the scene and can sit in front of another part, so the labels go first
    for (const L of LABELS.values()) {
        if (!L.on || L.el.hidden) continue;
        const r = L.el.getBoundingClientRect();
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return L.key;
    }
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height || x < r.left || x > r.right || y < r.top || y > r.bottom) return null;
    ndc.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, camera);
    const groups = new Map(Object.values(PARTS).filter((p) => p.g.visible).map((p) => [p.g, p.id]));
    const hit = ray.intersectObjects([...groups.keys()], true)[0];
    for (let o = hit && hit.object; o; o = o.parent) if (groups.has(o)) return groups.get(o);
    return null;
}
let pressed = null;
canvas.addEventListener('pointerdown', (e) => { pressed = e.isPrimary && e.button === 0 ? { x: e.clientX, y: e.clientY, t: performance.now() } : null; });
canvas.addEventListener('pointerup', (e) => {
    const p = pressed;
    pressed = null;
    if (!p || !pickFn || Math.hypot(e.clientX - p.x, e.clientY - p.y) > 5 || performance.now() - p.t > 700) return;
    const id = partAt(e.clientX, e.clientY);
    if (id) pickFn(id);
});
// the pointer shows a hand over anything that opens a card, checked once a frame at most
let hoverRaf = 0, hoverX = 0, hoverY = 0;
canvas.addEventListener('pointermove', (e) => {
    if (e.buttons || !pickFn || e.pointerType === 'touch') return;
    hoverX = e.clientX; hoverY = e.clientY;
    if (hoverRaf) return;
    hoverRaf = requestAnimationFrame(() => { hoverRaf = 0; canvas.style.cursor = partAt(hoverX, hoverY) ? 'pointer' : ''; });
});
canvas.addEventListener('pointerleave', () => { canvas.style.cursor = ''; });


// boot: every part stays grey until the first paint brings the real states
buildParts();
buildLinks();
buildLabels();
collectFitPts();
readBodies();
applyLights();
for (const id of STATUS_IDS) setStatus(id, 'off');

// the camera is fitted to the labels as they read now; a label that gets a lot longer or shorter fits it again (see layout)
function fitAll() {
    sizeStage();
    if (!CAM) place(CANDIDATES[0][0], CANDIDATES[0][1], 40, BASE_T);
    fit();
}
let fitW = 0, fitH = 0;
function refit() {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!shown || w < 2 || h < 2) return;
    if (w !== fitW || h !== fitH) {
        fitW = w;
        fitH = h;
        fitAll();
    }
    invalidate();
}
new ResizeObserver(refit).observe(stage);

// the labels are placed again here, because a hidden view cannot measure them to keep them apart
export function show() {
    shown = true;
    // a label that changed while the Map was shown: the scene is fitted before it is seen, not a second after
    if (sizesDirty) fitW = 0;
    refit();
    placeLabels();
}
// nothing is drawn while the flat map is shown; a turned view and a running change jump to their end
export function hide() {
    shown = false;
    clearDots();
    clearTraces();
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    lastT = 0;
    cancelAnimationFrame(easeRaf);
    easeRaf = 0;
    for (const a of anims) a(0, true);
    anims.clear();
    // the places in a turned view are none to start from in the fitted one
    for (const L of LABELS.values()) L.stood = null;
    if (CAM) place(CAM.az, CAM.el, CAM.d, CAM.t);
}
// model comes from maintenanceTwinPlan.model(): one entry per part with its state and its label texts, and cut when
// the kiosk server is down
export function paint(model) {
    let changed = false;
    for (const id of STATUS_IDS) {
        const v = model.parts[id];
        if (!v) continue;
        const s = SC[v.s] ? v.s : 'off';
        if (PARTS[id].status !== s) setStatus(id, s);
        if (setLabel(id, v)) changed = true;
    }
    // the server PC has bars and no light, so only its label tells that something is wrong with it
    const pc = model.parts.hw;
    if (pc) {
        if (setLabel('hw', pc)) changed = true;
        LABELS.get('hw').el.dataset.s = pc.s;
    }
    // a stand without a tablet keeps its place, faded
    for (const n of [1, 2, 3]) {
        const v = model.parts['t' + n];
        RAILS['t' + n].material.opacity = v && v.hidden ? 0.35 : 1;
    }
    // the local AI is left out while it is switched off, its line too
    const ai = PARTS.ai, aiOn = !(model.parts.ai && model.parts.ai.hidden);
    for (const thing of [ai.g, ai.ring, ai.glow, ai.shadow, RAILS.adminAi]) thing.visible = aiOn;
    cut(!!model.cut);
    if (changed) queueLayout();
    invalidate();
}
export { setBars, setMore, refreshTheme, setAvoid, partRects };
// <Jun Kai end>
