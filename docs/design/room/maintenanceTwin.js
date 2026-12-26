// Owner: Role 3, Jun Kai.
// The live twin view of the Maintenance and Diagnostics page: the kiosk system as a small 3D scene. maintenance.js
// builds the stage first, loads this file only when the view is opened, and passes the real states in with paint().
// This is the copy for the look "room": the centre as one quiet, matt, dark green hall with the tree wall as the
// largest thing in it. It looks the same in the light and the dark theme, and the camera can go to one part (focus).
import { THREE, OrbitControls } from '/3dTree/vendor/three-runtime.js';

const root = document.documentElement;
const $ = (id) => document.getElementById(id);
const stage = $('mt-twin-stage');
const canvas = $('mt-twin-canvas');
const labelsEl = $('mt-twin-labels');

const KEYS = {
    green: '--tw-green', red: '--tw-red', amber: '--tw-amber', graphite: '--tw-graphite',
    glass: '--tw-glass', plate: '--tw-plate', rail: '--tw-rail-line', edge: '--tw-edge3d', screen: '--tw-screen-body', soft: '--tw-soft',
    blue: '--tw-blue', violet: '--tw-violet', card: '--tw-card-solid', ink: '--tw-ink',
    ground: '--tw-ground', floor: '--tw-floor', slot: '--tw-slot', shade: '--tw-shade', pic1: '--tw-pic-1', pic2: '--tw-pic-2', pic3: '--tw-pic-3', pic4: '--tw-pic-4'
};
// the colours only this look has, for a stage without them
const SPARE = { ground: '#0f3329', floor: '#143d31', slot: '#1d4c3d', shade: '#061d17', pic1: '#0b2a21', pic2: '#2f7a55', pic3: '#8fd6a0', pic4: '#f2fbe0' };
const P = {};
// the colours live on the stage; true when one of them changed
function readPalette() {
    const cs = getComputedStyle(stage), was = JSON.stringify(P);
    for (const k in KEYS) P[k] = cs.getPropertyValue(KEYS[k]).trim() || SPARE[k] || '';
    return JSON.stringify(P) !== was;
}
readPalette();
// the room has no light and dark of its own, so the theme only counts without the look
const inRoom = () => root.dataset.look === 'room';
const isDark = () => !inRoom() && root.dataset.theme === 'dark';

// renderer, scene, light. The lamp hangs at the upper left like in the flat picture: the tops are bright, the right sides
// dark, and the shadows fall to the right
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
// drawn at twice the size at least: a still picture costs one frame, and the thin edges stay clean
renderer.setPixelRatio(Math.min(Math.max(window.devicePixelRatio || 1, 2), 3));
renderer.setClearColor(0x000000, 0);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// nothing in the room moves by itself, so its shadows are drawn once and again only when a part comes or goes
renderer.shadowMap.autoUpdate = false;
const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(8, 1, 5, 600);
let W = 2, H = 2;
const hemi = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
const sun = new THREE.DirectionalLight(0xffffff, 1);
sun.position.set(-9 - 1.5, 25, 4 - 1.5);
sun.target.position.set(-1.5, 0, -1.5);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, { left: -13, right: 13, top: 9, bottom: -9, near: 1, far: 60 });
sun.shadow.radius = 4;
sun.shadow.normalBias = 0.03;
// a weak light from the front left without shadows, so the faces staff look at do not sink into the floor
const fill = new THREE.DirectionalLight(0xffffff, 1);
fill.position.set(-8, 1, 6);
scene.add(sun.target);
scene.add(hemi, sun, fill);

// matt materials. Every part has its own, so one part can be lit while the others step back (dim)
const tinted = [];
let making = null;    // the part that is built now
function tint(m, key) { m.userData.key = key; m.color.set(P[key]); tinted.push(m); if (making) making.mats.push(m); return m; }
const solidMat = (key) => tint(new THREE.MeshLambertMaterial(), key);
function edgeMat() {
    if (making && making.edge) return making.edge;
    const m = tint(new THREE.MeshBasicMaterial(), 'edge');
    if (making) making.edge = m;
    return m;
}
// the edges of a body as thin bars, because a line of the graphics card is never thicker than half a pixel here
function withEdges(mesh, thr = 25, wide = 0.02) {
    const at = new THREE.EdgesGeometry(mesh.geometry, thr).attributes.position, pos = [];
    const a = new THREE.Vector3(), b = new THREE.Vector3(), d = new THREE.Vector3(), n = new THREE.Vector3(), m = new THREE.Vector3(), c = new THREE.Vector3();
    for (let i = 0; i < at.count; i += 2) {
        a.fromBufferAttribute(at, i); b.fromBufferAttribute(at, i + 1);
        d.subVectors(b, a).normalize();
        n.set(Math.abs(d.y) > 0.9 ? 1 : 0, Math.abs(d.y) > 0.9 ? 0 : 1, 0).cross(d).normalize();
        m.crossVectors(d, n);
        const ring = [0, 1, 2, 3].map((k) => c.set(0, 0, 0).addScaledVector(n, Math.cos((k + 0.5) * Math.PI / 2) * wide * 0.7).addScaledVector(m, Math.sin((k + 0.5) * Math.PI / 2) * wide * 0.7).clone());
        for (let k = 0; k < 4; k++) {
            const p = ring[k], q = ring[(k + 1) % 4];
            for (const [e, o] of [[a, p], [b, p], [a, q], [b, p], [b, q], [a, q]]) pos.push(e.x + o.x, e.y + o.y, e.z + o.z);
        }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const e = new THREE.Mesh(geo, edgeMat());
    e.material.side = THREE.DoubleSide;
    e.userData.line = true;
    mesh.add(e);
    return mesh;
}
// The room has the measures of the flat picture (roomScene in look.js): 58 of its px are one unit here, its z goes to the back.
// So the map and the live twin show one place, seen from the same side
const S = 58;
const X = (x) => (x - 440) / S, Z = (z) => (215 - z) / S;
// Where everything stands: the table of roomScene, copied. When the drawing moves a part, copy it again
const T = 16;    // the height of the server PC
const PC = { x: 0, y: 0, z: 0, w: 606, h: T, d: 384 };
const AT = {
    admin: { x: 48, y: T, z: 72, w: 80, h: 92, d: 52 },
    kiosk: { x: 328, y: T, z: 102, w: 92, h: 82, d: 52 },
    ai: { x: 164, y: T, z: 72, w: 54, h: 8, d: 54 },
    database: { x: 234, y: T, z: 282, r: 45, h: 80 },
    archive: { x: 54, y: T, z: 286, w: 88, h: 38, d: 52 },
    email: { x: -150, y: 0, z: 446, w: 60, h: 58, d: 34 },
    tree: { x: 348, y: 0, z: 560, w: 482, h: 184, d: 15, foot: 12 },
    pledge: { x: 708, y: 0, z: 112, w: 180, h: 108, d: 9, foot: 36 }
};
const TABS = [{ n: 3, x: -104, z: 190 }, { n: 2, x: -156, z: 86 }, { n: 1, x: -208, z: -26 }];
const mid = (b) => (b.r ? [X(b.x), Z(b.z)] : [X(b.x + b.w / 2), Z(b.z + b.d / 2)]);
const box = (w, h, d, mat) => new THREE.Mesh(new THREE.BoxGeometry(w / S, h / S, d / S), mat);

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
// a flat round spot with a clean rim, for the head of a line and for the dots: nothing here glows
const SPOT = canvasTex(64, 64, (g, w) => { g.fillStyle = '#fff'; g.beginPath(); g.arc(w / 2, w / 2, w / 2 - 2, 0, Math.PI * 2); g.fill(); });
const HOOP = canvasTex(64, 64, (g, w) => { g.strokeStyle = '#fff'; g.lineWidth = 5; g.beginPath(); g.arc(w / 2, w / 2, w / 2 - 5, 0, Math.PI * 2); g.stroke(); });
const rrPath = (g, x, y, w, h, r) => { g.beginPath(); g.roundRect(x, y, w, h, r); };

// The tree wall shows the real picture of the digital tree, cropped around the tree and turned into the greens of the
// room, because orange, blue and red say something else here. It is the picture of the tree, not the leaves of today.
const TREE = { src: '/assets/Tree/2d-from-3d/digital/stage4.jpg', cx: 1920, y: 14, h: 960 };
const TW = 1416, TH = 522;
let treeLum = null;    // the brightness of the cropped picture, 0 to 1
const rgb = (hex) => { const c = new THREE.Color(hex).convertLinearToSRGB(); return [c.r * 255, c.g * 255, c.b * 255]; };
function duotone(g, w, h, stops) {
    const lut = new Uint8ClampedArray(256 * 3), cols = stops.map(([at, c]) => [at, rgb(c)]);
    for (let i = 0; i < 256; i++) {
        const v = i / 255;
        let k = 0;
        while (k < cols.length - 2 && v > cols[k + 1][0]) k++;
        const [a, ca] = cols[k], [b, cb] = cols[k + 1], f = Math.min(1, Math.max(0, (v - a) / (b - a)));
        for (let j = 0; j < 3; j++) lut[i * 3 + j] = ca[j] + (cb[j] - ca[j]) * f;
    }
    const img = g.createImageData(w, h);
    for (let i = 0; i < treeLum.length; i++) {
        const n = treeLum[i] * 3;
        img.data[i * 4] = lut[n]; img.data[i * 4 + 1] = lut[n + 1]; img.data[i * 4 + 2] = lut[n + 2]; img.data[i * 4 + 3] = 255;
    }
    g.putImageData(img, 0, 0);
}
const mix = (a, b, f) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), f).getHexString();
const treeTex = canvasTex(TW, TH, (g, w, h) => {
    if (treeLum) return duotone(g, w, h, [[0.09, P.pic1], [0.42, P.pic2], [0.7, P.pic3], [0.93, P.pic4]]);
    g.fillStyle = P.pic1;
    g.fillRect(0, 0, w, h);
}, true);
// the same wall when it gets nothing: the light is out and only a thin outline of the tree is there, as in the drawing
const OUTLINE = ['M533 43Q533 43 540 43 547 43 551 48 555 53 562 53 569 53 574 50 579 48 585 48 591 48 597 52 603 55 602 60 602 64 604 68 607 71 612 69 617 67 622 70 626 74 627 73 628 72 632 73 636 74 637 76 638 78 637 80 636 83 643 88 650 93 660 92 671 90 677 98 683 105 686 106 690 107 690 112 691 117 694 120 697 122 700 122 702 122 706 125 709 128 709 130 709 131 706 132 702 134 700 137 698 140 700 142 703 145 705 145 707 145 713 152 719 159 718 162 717 164 719 166 721 167 725 166 729 166 731 164 733 162 736 163 738 164 736 170 734 176 736 178 738 181 742 182 747 184 746 187 745 190 746 194 747 197 742 198 738 200 740 208 741 216 738 222 734 228 729 228 724 228 720 232 716 236 692 235 667 234 666 236 664 238 660 238 655 238 652 240 648 241 640 236 633 231 626 232 619 233 618 228 616 224 613 222 610 219 604 220 598 222 596 216 593 210 582 204 572 197 572 194 572 191 575 188 578 186 577 184 576 181 574 181 571 181 563 187 555 193 558 196 560 198 560 200 559 203 554 203 548 203 544 202 541 200 537 204 533 207 528 204 524 200 525 196 526 193 524 190 522 188 520 188 519 188 516 192 514 197 510 195 505 193 502 198 500 203 492 208 483 214 478 213 474 212 464 213 455 214 452 212 450 210 446 210 441 210 436 206 431 202 430 204 428 205 424 205 419 205 413 200 407 195 404 198 402 200 400 205 398 210 394 210 390 209 386 214 381 219 376 220 372 221 370 224 367 226 367 230 367 233 364 234 362 236 361 232 360 228 355 225 350 222 339 222 328 222 318 228 307 233 304 231 300 229 295 229 290 229 281 224 272 219 269 214 266 210 258 206 250 202 250 200 250 197 254 190 259 184 257 179 255 174 260 169 266 164 272 163 279 162 278 158 276 153 276 146 276 138 284 134 293 129 292 126 291 122 292 120 293 119 304 108 314 98 320 98 326 97 328 98 329 100 334 101 338 102 342 100 347 98 354 92 360 86 367 85 374 84 376 84 378 84 381 88 384 91 387 90 390 90 396 86 402 81 400 76 398 71 404 60 410 50 416 50 421 50 424 54 426 59 433 60 440 60 445 60 450 59 458 53 466 47 482 47 498 47 499 48 500 48 507 48 514 47 518 48 521 50 527 46 533 43 533 43Z', 'M386 217C431 214 472 221 478 248C481 276 459 290 425 293C455 296 459 310 438 321C466 314 483 307 486 301C488 314 491 321 494 328C497 321 501 310 503 301C516 307 534 316 554 321C545 307 528 300 521 292C538 294 548 293 562 292C531 286 517 279 513 255C514 224 552 213 600 218'];
const off = () => mix(P.pic1, P.shade, 0.35);
const treeOffTex = canvasTex(TW, TH, (g, w, h) => {
    const k = w / 1000;
    g.fillStyle = off();
    g.fillRect(0, 0, w, h);
    g.save();
    g.translate(0, (h - 372.4 * k) / 2);
    g.scale(k, k);
    g.strokeStyle = mix(P.pic1, P.rail, 0.34);
    g.lineWidth = 2.2;
    g.lineJoin = 'round';
    for (const d of OUTLINE) g.stroke(new Path2D(d));
    g.restore();
}, true);
function loadTree() {
    const img = new Image();
    img.onload = () => {
        const c = document.createElement('canvas');
        c.width = TW; c.height = TH;
        const g = c.getContext('2d', { willReadFrequently: true }), sw = TREE.h * TW / TH;
        g.drawImage(img, TREE.cx - sw / 2, TREE.y, sw, TREE.h, 0, 0, TW, TH);
        const px = g.getImageData(0, 0, TW, TH).data;
        treeLum = new Uint8Array(TW * TH);
        for (let i = 0; i < treeLum.length; i++) treeLum[i] = 0.3 * px[i * 4] + 0.59 * px[i * 4 + 1] + 0.11 * px[i * 4 + 2];
        treeTex.userData.redraw();
        invalidate();
    };
    img.src = TREE.src;
}

// The other pictures are drawn in the px of the flat picture, k times as large
const PX = 5;
function sheet(w, h, draw, themed = true) {
    return canvasTex(w * PX, h * PX, (g) => {
        g.save();
        g.scale(PX, PX);
        const rect = (x, y, rw, rh, r, col) => { g.fillStyle = col; rrPath(g, x, y, rw, rh, r); g.fill(); };
        draw(rect, g, w, h);
        g.restore();
    }, themed);
}
// the pledgeboard: a few notes, a little askew, like paper on a board
const NOTES = [[0, 0, -2], [1, 0, 1], [2, 0, -1], [3, 0, 2], [0, 1, 2], [1, 1, -2], [2, 1, 2], [0, 2, -1], [1, 2, 1]];
const board = (ground, cols, pen) => sheet(170, 98, (rect, g, w, h) => {
    rect(0, 0, w, h, 0, ground());
    for (const [i, j, a] of NOTES) {
        const x = 13 + i * 38.5, y = 12 + j * 29;
        g.save();
        g.translate(x + 16, y + 12); g.rotate(a * Math.PI / 180); g.translate(-x - 16, -y - 12);
        rect(x, y, 32, 23, 1.5, cols()[(i + j * 2) % 3]);
        rect(x + 5, y + 7, 19 - (i + j) % 2 * 4, 2, 1, pen());
        rect(x + 5, y + 12, 13 + (i * 3 + j) % 3 * 3, 2, 1, pen());
        g.restore();
    }
});
const pledgeTex = board(() => mix(P.ground, P.plate, 0.4), () => [mix(P.pic3, P.edge, 0.45), mix(P.pic2, P.pic3, 0.6), mix(P.pic3, P.pic4, 0.6)], () => P.pic2);
const pledgeOffTex = sheet(170, 98, (rect, g, w, h) => rect(0, 0, w, h, 0, off()));
// the page of the visitors on a tablet that reports, and the same screen without it
const tabletTex = sheet(63, 43, (rect, g, w, h) => {
    rect(0, 0, w, h, 0, mix(P.pic4, P.soft, 0.35));
    rect(6.5, 6.5, 30, 4.5, 1.5, P.glass);
    for (let n = 0; n < 3; n++) rect(6.5 + n * 17, 15.5, 14, 10, 2, mix(P.edge, P.soft, 0.5));
    rect(6.5, 30.5, 22, 7, 2, P.glass);
});
const tabletOffTex = sheet(63, 43, (rect, g, w, h) => rect(0, 0, w, h, 0, off()));
// the fronts of the bodies
const half = () => mix(P.slot, P.edge, 0.4);
const adminTex = sheet(80, 92, (rect) => {
    for (let i = 0; i < 4; i++) { rect(8, 8 + i * 20, 64, 16, 2, P.slot); rect(13, 15 + i * 20, 18, 2, 1, half()); rect(53, 14 + i * 20, 14, 4, 1.5, P.edge); }
});
const kioskTex = sheet(92, 82, (rect) => {
    rect(8, 9, 76, 39, 2, P.slot);
    for (let i = 0; i < 13; i++) rect(14 + i * 5.2, 14, 2, 29, 1, P.rail);
    rect(8, 53, 76, 17, 2, P.slot); rect(13, 60.5, 18, 2, 1, half()); rect(65, 59.5, 14, 4, 1.5, P.edge);
});
const boxTex = sheet(88, 30, (rect) => {
    for (let i = 0; i < 3; i++) { rect(6, 4 + i * 9, 76, 6.5, 1.5, P.slot); rect(35, 6 + i * 9, 18, 2.4, 1.2, P.edge); }
});
const pcTex = sheet(606, 16, (rect) => {
    rect(360, 6, 5, 5, 2.5, half()); rect(372, 7.5, 30, 2, 1, half());
    for (let i = 0; i < 26; i++) rect(424 + i * 5.6, 4.5, 2, 7.5, 1, half());
});
// the letter box: its front, and the letter that stands half in the slot
const mailTex = sheet(60, 41, (rect) => { rect(8, 8, 44, 20, 2, P.slot); rect(21, 12, 18, 3, 1.5, P.edge); });
const letterTex = sheet(38, 17, (rect, g, w) => {
    rect(0, 0, w, 17, 1.5, mix(P.pic3, P.pic4, 0.6));
    g.strokeStyle = P.rail;
    g.lineWidth = 1.3;
    g.lineJoin = g.lineCap = 'round';
    g.beginPath(); g.moveTo(1, 1); g.lineTo(w / 2, 13); g.lineTo(w - 1, 1); g.stroke();
});
const chipTex = sheet(54, 54, (rect) => {
    for (let i = 0; i < 5; i++) { const a = 14 + i * 7; rect(a, 4, 3, 5, 1, P.edge); rect(a, 45, 3, 5, 1, P.edge); rect(4, a, 5, 3, 1, P.edge); rect(45, a, 5, 3, 1, P.edge); }
});

// layout: the plate is the server PC, everything on it runs on that one PC. A rail that leaves it steps down at its edge
const PT = T / S;
const PLATE = { cx: mid(PC)[0], cz: mid(PC)[1], w: PC.w / S, d: PC.d / S };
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

// the hall: a floor a little lighter than the wall behind it (the wall is the ground of the page), and a low skirting
const BACK = Z(586);
const hall = new THREE.Group();
const floorCol = tint(new THREE.MeshBasicMaterial(), 'floor');
const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 80).rotateX(-Math.PI / 2), floorCol);
floor.position.set(0, -0.004, BACK + 40);
floor.renderOrder = -12;
const floorMat = new THREE.ShadowMaterial({ transparent: true, depthWrite: false });
const shadows = new THREE.Mesh(new THREE.PlaneGeometry(60, 40).rotateX(-Math.PI / 2), floorMat);
shadows.position.set(0, 0, BACK + 20);
shadows.receiveShadow = true;
shadows.renderOrder = -10;
const skirt = new THREE.Mesh(new THREE.PlaneGeometry(400, 6 / S), tint(new THREE.MeshBasicMaterial(), 'plate'));
skirt.position.set(0, 3 / S, BACK);
hall.add(floor, shadows, skirt);
scene.add(hall);

// parts
const PARTS = {};
function part(id, x, z) {
    const g = new THREE.Group();
    g.position.set(x, 0, z);
    scene.add(g);
    const p = { id, x, z, g, mats: [], screens: [], status: 'ok', kind: 'none', dim: 0 };
    PARTS[id] = p;
    making = p;
    return p;
}
// a picture on a part. It steps back by letting the body behind it through
function screenMat(p, map) {
    const m = new THREE.MeshBasicMaterial({ map, toneMapped: false, transparent: true });
    p.screens.push(m);
    return m;
}

// a flat picture on the front of a part, in px of the flat picture from its left, lower corner
function face(p, map, w, h, x, y, z) {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w / S, h / S), screenMat(p, map));
    m.position.set((x + w / 2) / S, (y + h / 2) / S, z / S + 0.006);
    p.g.add(m);
    return m;
}
// a body with its middle at 0, 0 of the part and its foot at the height y (px of the flat picture)
function body(p, w, h, d, y, key = 'glass', edges = true) {
    const m = box(w, h, d, solidMat(key));
    if (edges) withEdges(m);
    m.position.y = (y + h / 2) / S;
    p.g.add(m);
    return m;
}
function disc(p, radius, h, y, key = 'glass', edges = true) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(radius / S, radius / S, h / S, 64), solidMat(key));
    if (edges) withEdges(m);
    m.position.y = (y + h / 2) / S;
    p.g.add(m);
    return m;
}
function serverPc() {
    const p = part('hw', PLATE.cx, PLATE.cz);
    const geo = new THREE.ExtrudeGeometry(rrShape(PLATE.w, PLATE.d, 16 / S), { depth: PT, bevelEnabled: false, curveSegments: 8 });
    geo.rotateX(-Math.PI / 2);
    p.g.add(withEdges(new THREE.Mesh(geo, solidMat('plate'))));
    face(p, pcTex, 606, 16, -303, 0, 192);
    const rim = new THREE.Mesh(ringGeo(ringLine(PLATE.w - 18 / S, PLATE.d - 18 / S), 1, 0, 0.018), tint(new THREE.MeshBasicMaterial({ side: THREE.DoubleSide }), 'screen'));
    rim.userData.line = true;
    rim.position.y = PT + 0.004;
    p.g.add(rim);
}
function admin([x, z], b) {
    const p = part('admin', x, z);
    body(p, b.w, b.h, b.d, T);
    face(p, adminTex, b.w, b.h, -b.w / 2, T, b.d / 2);
}
function kiosk([x, z], b) {
    const p = part('kiosk', x, z);
    body(p, b.w, b.h, b.d, T);
    face(p, kioskTex, b.w, b.h, -b.w / 2, T, b.d / 2);
}
function database([x, z]) {
    const p = part('db', x, z);
    for (let i = 0; i < 3; i++) {
        disc(p, 45, 23, T + i * 28);
        if (i) disc(p, 41, 6, T + i * 28 - 5.5, 'slot', false);
    }
    for (const rr of [36, 6]) {
        const m = new THREE.Mesh(new THREE.RingGeometry((rr - 0.7) / S, (rr + 0.7) / S, 64).rotateX(-Math.PI / 2), tint(new THREE.MeshBasicMaterial(), 'rail'));
        m.userData.line = true;
        m.position.y = (T + 79) / S + 0.006;
        p.g.add(m);
    }
}
function aiChip([x, z], b) {
    const p = part('ai', x, z);
    body(p, b.w, b.h, b.d, T);
    const pins = face(p, chipTex, b.w, b.d, 0, 0, 0);
    pins.rotation.x = -Math.PI / 2;
    pins.position.set(0, (T + b.h) / S + 0.006, 0);
    body(p, b.w - 22, 6, b.d - 22, T + b.h, 'screen');
}
// a low cabinet with three drawers
function archive([x, z], b) {
    const p = part('archive', x, z);
    body(p, b.w - 8, 4, b.d - 8, T, 'plate', false);
    body(p, b.w, b.h - 8, b.d, T + 4);
    body(p, b.w + 4, 4, b.d + 4, T + b.h - 4);
    face(p, boxTex, b.w, 30, -b.w / 2, T + 4, b.d / 2);
}

// The four readings of the server PC stand in numbers on the page, so the scene draws no bars for them: four coloured
// columns without a name say nothing, and a scene that moves every 5 seconds is not quiet
const HW_KEYS = ['cpu', 'mem', 'gpu', 'disk'];
const HWV = { cpu: null, mem: null, gpu: null, disk: null };

function tablet(n, x, z) {
    const p = part('t' + n, x, z);
    disc(p, 21, 4, 0);
    disc(p, 3.6, 88, 4, 'glass', false);
    // the tablet leans back, so that a visitor who stands in front of it can read it
    const head = new THREE.Group();
    head.position.y = 98 / S;
    head.rotation.x = -38 * Math.PI / 180;
    p.g.add(head);
    head.add(withEdges(box(72, 52, 6, solidMat('screen'))));
    p.lit = new THREE.Mesh(new THREE.PlaneGeometry(63 / S, 43 / S), screenMat(p, tabletTex));
    p.lit.position.z = 3 / S + 0.006;
    const dark = new THREE.Mesh(p.lit.geometry, screenMat(p, tabletOffTex));
    dark.position.z = 3 / S + 0.003;
    p.lit.renderOrder = 2;
    dark.renderOrder = 1;
    head.add(dark, p.lit);
}

// a wall screen: the frame, its picture and the same screen with the light out
function wall(id, x, z, w, h, y, tex, offTex) {
    const p = part(id, x, z);
    body(p, w, h, id === 'tree' ? 15 : 9, y, 'screen');
    const front = id === 'tree' ? 7.5 : 4.5;
    face(p, tex, w - 10, h - 10, 5 - w / 2, y + 5, front);
    p.dark = face(p, offTex, w - 10, h - 10, 5 - w / 2, y + 5, front + 0.3);
    p.screens.pop();
    p.dark.material.opacity = 0;
    p.dark.visible = false;
    p.dark.renderOrder = 2;
    return p;
}
function treeWall([x, z]) {
    const p = wall('tree', x, z, 482, 184, 12, treeTex, treeOffTex);
    body(p, 430, 12, 15, 0, 'plate');
    // the light of the picture on the floor in front of it, two flat steps. It goes out with the picture
    p.spill = new THREE.MeshBasicMaterial({ color: P.pic2, transparent: true, opacity: 0.2, depthWrite: false });
    p.spill.userData.key = 'pic2';
    tinted.push(p.spill);
    for (const [aside, deep] of [[32, 132], [18, 76]]) {
        const at = [[-235, 7.5], [235, 7.5], [235 - aside, 7.5 + deep], [-235 - aside, 7.5 + deep]].map(([a, b]) => [a / S, 0.002, b / S]);
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute([...at[0], ...at[2], ...at[1], ...at[0], ...at[3], ...at[2]], 3));
        const m = new THREE.Mesh(geo, p.spill);
        m.position.set(x, 0, z);
        m.renderOrder = -9;
        scene.add(m);
    }
}
function pledgeWall([x, z], b) {
    const p = wall('pledge', x, z, b.w, b.h, b.foot, pledgeTex, pledgeOffTex);
    body(p, 72, 5, 44, 0);
    disc(p, 5, b.foot - 4, 5, 'glass', false);
}
// a letter box with a letter in its slot
function email([x, z], b) {
    const p = part('email', x, z), top = b.h - 17;
    body(p, b.w - 8, 4, b.d - 8, 0, 'plate', false);
    body(p, b.w, top - 4, b.d, 4);
    face(p, mailTex, b.w, 41, -b.w / 2, 0, b.d / 2);
    body(p, 46, 0.6, 8, top, 'shade', false);
    face(p, letterTex, 38, 17, -19, top, 0);
}

// status feet: a thin ring on the floor around each part in the colour of its state. A state a check saw is a closed
// line, a part that was not checked has dashes, and a part no check watches has dots, so a grey picture says it too
const SC = { ok: 'green', bad: 'red', warn: 'amber', off: 'graphite' };
const RING_W = 0.034;
function ringLine(w, d, round) {
    const pts = [];
    if (round) {
        for (let i = 0; i < 180; i++) { const a = i / 180 * Math.PI * 2; pts.push([Math.cos(a) * w / 2, Math.sin(a) * d / 2]); }
    } else {
        const r = Math.min(0.28, d / 3);
        [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]].forEach(([sx, sz, q]) => {
            for (let i = 0; i <= 10; i++) { const a = (q + i / 10) * Math.PI / 2; pts.push([sx * (w / 2 - r) + Math.cos(a) * r, sz * (d / 2 - r) + Math.sin(a) * r]); }
        });
    }
    // the same line in even steps, so dashes have one length all the way round
    const n = pts.length, at = [0];
    for (let i = 0; i < n; i++) at.push(at[i] + Math.hypot(pts[(i + 1) % n][0] - pts[i][0], pts[(i + 1) % n][1] - pts[i][1]));
    const steps = Math.round(at[n] / 0.02), out = [];
    for (let s = 0, i = 0; s < steps; s++) {
        const l = s / steps * at[n];
        while (at[i + 1] < l) i++;
        const f = (l - at[i]) / (at[i + 1] - at[i] || 1), a = pts[i], b = pts[(i + 1) % n];
        out.push([a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f]);
    }
    return out;
}
function ringGeo(line, on, off, wide = RING_W) {
    const n = line.length, reps = off ? Math.max(1, Math.round(n / (on + off))) : 1, pos = [];
    const side = (i, s) => {
        const a = line[(i - 1 + n) % n], b = line[(i + 1) % n], dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1, c = line[i % n];
        return [c[0] - dz / L * s * wide / 2, 0, c[1] + dx / L * s * wide / 2 * FLAT];
    };
    for (let i = 0; i < n; i++) {
        if (off && ((i * reps / n) % 1) >= on / (on + off)) continue;
        const a = side(i, 1), b = side(i, -1), c = side(i + 1, 1), d = side(i + 1, -1);
        pos.push(...a, ...b, ...c, ...b, ...d, ...c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return geo;
}
function feet(id, w, d, round = false) {
    const p = PARTS[id], line = ringLine(w, d, round);
    const mat = new THREE.MeshBasicMaterial({ color: P.green, transparent: true, side: THREE.DoubleSide, depthWrite: false });
    p.ring = new THREE.Group();
    p.rings = { solid: ringGeo(line, 1, 0), dash: ringGeo(line, 12, 9), dot: ringGeo(line, 2, 7) };
    for (const k in p.rings) {
        const m = new THREE.Mesh(p.rings[k], mat);
        m.renderOrder = -4;
        p.ring.add(m);
        p.rings[k] = m;
    }
    p.ring.position.set(p.x, yAt(p.x, p.z) + 0.012, p.z);
    p.ringMat = mat;
    scene.add(p.ring);
}

const STATUS_IDS = ['t1', 't2', 't3', 'admin', 'kiosk', 'db', 'ai', 'archive', 'tree', 'pledge', 'email'];
function buildParts() {
    serverPc();
    admin(mid(AT.admin), AT.admin);
    kiosk(mid(AT.kiosk), AT.kiosk);
    database(mid(AT.database));
    aiChip(mid(AT.ai), AT.ai);
    archive(mid(AT.archive), AT.archive);
    for (const t of TABS) tablet(t.n, X(t.x), Z(t.z));
    treeWall(mid(AT.tree));
    pledgeWall(mid(AT.pledge), AT.pledge);
    email(mid(AT.email), AT.email);
    making = null;
    for (const [id, w, d, round] of [['admin', 108, 80], ['kiosk', 120, 80], ['db', 116, 116, true], ['ai', 78, 78], ['archive', 118, 80], ['t1', 66, 66, true], ['t2', 66, 66, true], ['t3', 66, 66, true], ['tree', 506, 48], ['pledge', 98, 70], ['email', 88, 62]]) feet(id, w / S, d / S, round);
    for (const p of Object.values(PARTS)) p.g.traverse((o) => { if (o.isMesh && !o.material.map && !o.userData.line) { o.castShadow = true; o.receiveShadow = true; } });
}

// Links between parts, drawn as flat rails on the floor, in the px of the flat picture. A rail that leaves the server PC
// has a point on its edge and one just outside, so it steps down there
const L2 = {
    t1: [[-187, -26], [-52, -26], [-52, 86], [-0.6, 86], [0, 86], [48, 86]],
    t2: [[-135, 86], [-0.6, 86], [0, 86], [48, 86]],
    t3: [[-83, 190], [-52, 190], [-52, 86], [-0.6, 86], [0, 86], [48, 86]],
    adminDb: [[100, 124], [100, 186], [216, 186], [216, 250]],
    adminAi: [[128, 98], [164, 98]],
    adminEmail: [[48, 112], [18, 112], [18, 336], [0, 336], [-0.6, 336], [-120, 336], [-120, 446]],
    adminKiosk: [[116, 124], [116, 140], [328, 140]],
    kioskDb: [[352, 154], [352, 200], [250, 200], [250, 240]],
    dbArchive: [[204, 310], [142, 310]],
    kioskTree: [[390, 154], [390, 212], [550, 212], [550, 384], [550, 384.6], [550, 560]],
    kioskPledge: [[420, 126], [606, 126], [606.6, 126], [764, 126]]
};
// two rails of the tablets run into the first one, so only the way up to it is drawn
const JOIN = { t2: [[-135, 86], [-38, 86]], t3: [[-83, 190], [-52, 190], [-52, 100], [-38, 86]] };
// round corners, as points close together
function bend(list, r = 14) {
    const out = [list[0]], len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]), go = (a, b, l) => { const L = len(a, b) || 1; return [a[0] + (b[0] - a[0]) * l / L, a[1] + (b[1] - a[1]) * l / L]; };
    for (let i = 1; i < list.length - 1; i++) {
        const [a, c, b] = [list[i - 1], list[i], list[i + 1]];
        const straight = Math.abs((c[0] - a[0]) * (b[1] - c[1]) - (c[1] - a[1]) * (b[0] - c[0])) < 1e-6;
        const q = Math.min(r, len(a, c) / 2, len(c, b) / 2), p0 = go(c, a, q), p2 = go(c, b, q);
        if (straight) { out.push(c); continue; }
        for (let k = 0; k <= 6; k++) { const t = k / 6; out.push([0, 1].map((n) => (1 - t) * (1 - t) * p0[n] + 2 * t * (1 - t) * c[n] + t * t * p2[n])); }
    }
    out.push(list[list.length - 1]);
    return out.map(([x, z]) => [X(x), Z(z)]);
}
const LINKS = Object.fromEntries(Object.entries(L2).map(([k, list]) => [k, bend(list)]));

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
// The floor is seen at a slant, so a line across the room would look half as thick as one that runs to the back. It is
// drawn that much wider, and every rail and ring has one thickness for the eye
const FLAT = 1.9;
function ribbonMesh(pts, w, lift, key, op, opt = {}) {
    const pos = [], ends = [];
    let total = 0;
    for (let i = 0; i < pts.length - 1; i++) {
        const [ax, az] = pts[i], [bx, bz] = pts[i + 1];
        const L = Math.hypot(bx - ax, bz - az);
        if (L < 1e-6) continue;
        const ux = (bx - ax) / L, uz = (bz - az) / L, nx = -uz * w / 2, nz = ux * w / 2 * FLAT;
        const cnt = Math.max(1, Math.ceil(L / (opt.dash ? 0.03 : 0.08)));
        for (let j = 0; j < cnt; j++) {
            const s0 = (j / cnt) * L, s1 = ((j + 1) / cnt) * L;
            if (opt.dash && ((total + s0) / opt.dash) % 1 >= 0.6) continue;
            const x0 = ax + ux * s0, z0 = az + uz * s0, x1 = ax + ux * s1, z1 = az + uz * s1;
            const y0 = yAt(x0, z0) + lift, y1 = yAt(x1, z1) + lift;
            pos.push(x0 + nx, y0, z0 + nz, x0 - nx, y0, z0 - nz, x1 + nx, y1, z1 + nz, x0 - nx, y0, z0 - nz, x1 - nx, y1, z1 - nz, x1 + nx, y1, z1 + nz);
            ends.push(total + ((j + 1) / cnt) * L);
        }
        total += L;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    const mat = new THREE.MeshBasicMaterial({ color: P[key], transparent: true, opacity: op, side: THREE.DoubleSide, depthWrite: false });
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
    for (const k in LINKS) {
        // a dark bed under the rail, so it lies in the floor
        const line = JOIN[k] ? bend(JOIN[k]) : LINKS[k], m = ribbonMesh(line, 0.062, 0.004, 'rail', 1), bed = ribbonMesh(line, 0.11, 0.002, 'shade', 0.3);
        bed.renderOrder = -6;
        m.renderOrder = -5;
        tinted.push(m.material, bed.material);
        m.add(bed);
        scene.add(m);
        RAILS[k] = m;
    }
    cutLines(0.09, 0.3);
}
// The kiosk server is down: the ways to the two walls are strong dashes in the colour of the walls that get nothing, as
// in the flat picture. Only the broken part itself is red. The way to the database is only broken off: the database does not miss anything
let cutWide = 0;
function cutLines(wide, dash) {
    if (Math.abs(wide / cutWide - 1) < 0.08) return;
    cutWide = wide;
    for (const k of ['kioskDb', 'kioskTree', 'kioskPledge']) {
        const was = CUTS[k], loud = k !== 'kioskDb', m = ribbonMesh(LINKS[k], loud ? wide : wide * 0.6, 0.008, loud ? 'amber' : 'rail', was ? was.material.opacity : 1, { dash });
        m.renderOrder = -3;
        m.visible = !!was && was.visible;
        if (was) { scene.remove(was); was.geometry.dispose(); was.material.dispose(); tinted.splice(tinted.indexOf(was.material), 1); }
        tinted.push(m.material);
        scene.add(m);
        CUTS[k] = m;
    }
}
// A tablet that reports shows its page and one that is silent is dark. There is a stand for each tablet the page knows
// and no other, so nobody looks for a tablet that does not exist
function setTablets(parts) {
    let count = false, light = false;
    for (const id of ['t1', 't2', 't3']) {
        const v = parts[id], p = PARTS[id], here = !!v && !v.hidden, lit = here && v.s === 'ok';
        if (p.lit.visible !== lit) { p.lit.visible = lit; light = true; }
        if (p.g.visible === here) continue;
        p.g.visible = p.ring.visible = RAILS[id].visible = here;
        count = true;
    }
    // the rail of the first one is the way for all of them
    RAILS.t1.visible = ['t1', 't2', 't3'].some((id) => PARTS[id].g.visible);
    if (count) { renderer.shadowMap.needsUpdate = true; fitW = 0; }
    if (count || light) invalidate();
}
// The kiosk server is down, so the walls get nothing: dashed rails, and the picture on both walls goes out
let cutOn = false;
const SPILL = 0.2;
function cut(on) {
    if (on === cutOn) return;
    cutOn = on;
    for (const k in CUTS) { CUTS[k].visible = on; RAILS[k].visible = !on; }
    const walls = [PARTS.tree, PARTS.pledge], from = walls[0].dark.material.opacity;
    for (const p of walls) p.dark.visible = true;
    tween(600, (e, p) => {
        if (cutOn !== on) return;
        const now = from + ((on ? 1 : 0) - from) * bez(p);
        for (const w of walls) { w.dark.material.opacity = now; w.dark.visible = on || p < 1; }
        paintSpill();
    });
    invalidate();
}

// render on demand: a frame is drawn only while something moves, never while the tab or the view is hidden
let raf = 0, lastT = 0, clock = 0, shown = false, drawn = 0;
let fitW = 0, fitH = 0;    // the size of the stage the camera is fitted to, 0 to have it fitted again
const anims = new Set();
function invalidate() {
    if (!raf && !document.hidden && shown) raf = requestAnimationFrame(frame);
}
function frame(t) {
    raf = 0;
    // by the real time, also on a slow computer: a line that needs a second is gone after a second, and then all is still
    const dt = lastT ? Math.min(t - lastT, 250) : 16;
    lastT = t;
    clock += dt;
    for (const a of [...anims]) if (!a(clock)) anims.delete(a);
    renderer.render(scene, camera);
    drawn++;
    if (anims.size) invalidate();
    else lastT = 0;
}
// the number of pictures drawn so far. It stands still while nothing changes, so a test can measure the rest
export function frames() { return drawn; }
document.addEventListener('visibilitychange', () => {
    if (document.hidden) { if (raf) cancelAnimationFrame(raf); raf = 0; lastT = 0; } else invalidate();
});
const ease = (p) => (p < 0.5 ? 2 * p * p : 1 - Math.pow(-2 * p + 2, 2) / 2);
// cubic-bezier(0.2, 0, 0, 1), the curve of every movement in the room
function bez(x) {
    if (x <= 0 || x >= 1) return x <= 0 ? 0 : 1;
    let lo = 0, hi = 1, s = x;
    for (let i = 0; i < 22; i++) { s = (lo + hi) / 2; if (0.6 * s * (1 - s) * (1 - s) + s * s * s < x) lo = s; else hi = s; }
    return 3 * (1 - s) * s * s + s * s * s;
}
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
// with reduced motion, or while nothing is drawn, a change jumps to its end
// real: by the clock on the wall, so the camera arrives in time on a slow computer too
function tween(ms, fn, real = false) {
    if (ms <= 0 || calm() || !shown || document.hidden) { fn(1, 1); invalidate(); return Promise.resolve(); }
    return new Promise((res) => {
        let t0 = null;
        // end: the view was hidden, so the change jumps to its end
        anims.add((c, end) => {
            const now = real ? performance.now() : c;
            if (t0 === null) t0 = now;
            const p = end ? 1 : Math.min(1, (now - t0) / ms);
            fn(ease(p), p);
            if (p >= 1) { res(); return false; }
            return true;
        });
        invalidate();
    });
}

// The coloured lines: each real event (maintenanceTwinPlan.events) draws a line that grows along its links with a
// small round head and lights the ring of the part where it arrives, in the legend's colours, then fades. Every line belongs to the view's run
// number; hiding the view changes it, so an older run stops at its next step and all its lines go at once.
// where each link arrives, for its ring
const LINK_END = { t1: 'admin', t2: 'admin', t3: 'admin', adminDb: 'db', adminKiosk: 'kiosk', adminEmail: 'email' };
const TRACE_SPEED = 9;    // scene units a second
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
        // sprites share one geometry and a lit ring uses the one of its part, so only the lines free theirs
        if (!it.isSprite && !it.userData.lent) it.geometry.dispose();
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
// the ring of the part lights up in the colour of the event and fades. It does not grow: the room stays still
function ringPulse(id, key, ms = 900) {
    const n = PARTS[id];
    if (!n || !n.ring || calm()) return Promise.resolve();
    const my = traceRun;
    const m = new THREE.Mesh(n.rings.solid.geometry, new THREE.MeshBasicMaterial({ color: P[key], transparent: true, side: THREE.DoubleSide, depthWrite: false }));
    m.material.userData.key = key;
    m.userData.lent = true;
    m.position.copy(n.ring.position);
    m.position.y += 0.012;
    m.renderOrder = -2;
    const tr = { items: [m], key, path: 'ring:' + id, p: 0 };
    traces.add(tr);
    scene.add(m);
    return tween(ms, (e, p) => {
        if (my !== traceRun) return;
        m.material.opacity = 1 - p * p;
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
    const w = o.thin ? 0.08 : 0.11;
    return (async () => {
        for (const leg of legs) {
            if (my !== traceRun) return;
            let pts = LINKS[leg.path];
            if (!pts) continue;
            if (leg.rev) pts = [...pts].reverse();
            if (o.off) pts = offsetPts(pts, o.off);
            const core = ribbonMesh(pts, w, 0.014, key, 1);
            core.renderOrder = -2;
            core.userData.setProgress(0);
            const head = new THREE.Sprite(new THREE.SpriteMaterial({ map: SPOT, color: P[key], transparent: true, depthWrite: false }));
            head.material.userData.key = key;
            head.scale.setScalar(0.2);
            head.renderOrder = -1;
            head.visible = !calm();
            scene.add(core, head);
            tr.items.push(core, head);
            tr.path = leg.path;
            await tween(Math.max(220, core.userData.total / TRACE_SPEED * 1000), (e, p) => {
                if (my !== traceRun) return;
                core.userData.setProgress(e);
                const at = core.userData.at(e);
                head.position.set(at.x, at.y + 0.08, at.z);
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
    for (const one of list) {
        // the tablet stands by its name now, not by its place in the list of the product
        const ev = one.kind === 'beat' ? { ...one, stand: SEAT[one.stand] || one.stand } : one;
        wait(ev.delay || 0).then(() => { if (my === traceRun && shown) playEvent(ev, onStep); });
    }
}
// the lines drawn now: colour, link and how far along (for the checks)
export function tracesBusy() { return [...traces].map((tr) => ({ key: tr.key, path: tr.path, p: Math.round(tr.p * 100) / 100 })); }
export function traceMemory() { return { geometries: renderer.info.memory.geometries, traces: traces.size }; }

// labels: HTML chips pinned to points in the scene, tied to it by a thin line when they stand apart. A label
// has one side of its part. There it moves further out or slides along until it covers no other label, no other part
// and no text of the page; this runs again on every turn of the scene, so the labels never pile up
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
    // how far the part reaches to both sides of its point, for a name that stands beside it
    if (CORNERS[L.key]) { L.near = boxOf(CORNERS[L.key].body); L.wl = Math.max(0, L.x - L.near.l); L.wr = Math.max(0, L.near.r - L.x); L.wt = Math.max(0, L.y - L.near.t); }
}
function placeLabels() { for (const L of LABELS.values()) placeOne(L); layout(); }
// The corners of each part, once for its body and once with the ring on the floor. They change only when a part does
const CORNERS = {};
function collectFitPts() {
    scene.updateMatrixWorld();
    const b = new THREE.Box3();
    for (const [id, p] of Object.entries(PARTS)) {
        const body = [], all = [];
        b.setFromObject(p.g);
        for (let i = 0; i < 8; i++) body.push(new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
        all.push(...body);
        if (p.ring) {
            b.setFromObject(p.rings.solid);
            for (let i = 0; i < 4; i++) all.push(new THREE.Vector3(i & 1 ? b.max.x : b.min.x, b.min.y, i & 2 ? b.max.z : b.min.z));
        }
        CORNERS[id] = { body, all };
    }
}
// where each part sits on screen, as a box around its 3D body, so a label can stay off the parts it does not belong to
const _c = new THREE.Vector3();
function boxOf(pts) {
    let left = Infinity, t = Infinity, r = -Infinity, b = -Infinity, bad = false;
    for (const v of pts) {
        _c.copy(v).project(camera);
        if (_c.z > 1 || _c.z < -1) bad = true;
        const x = (_c.x + 1) / 2 * W, y = (1 - _c.y) / 2 * H;
        left = Math.min(left, x); r = Math.max(r, x); t = Math.min(t, y); b = Math.max(b, y);
    }
    return { l: left, t, r, b, bad, area: Math.max(1, (r - left) * (b - t)) };
}
// small: without the server PC, because the plate lies under half of the others and names and chips may stand on it
function partRects(small = false) {
    const out = {};
    for (const [id, p] of Object.entries(PARTS)) if (p.g.visible && CORNERS[id] && !(small && id === 'hw')) out[id] = boxOf(CORNERS[id].body);
    return out;
}
let GAP = 11, sizesDirty = true;
// The places the page keeps for itself, as boxes on the stage. The product names one element ("Drag to turn."), the look
// names a list (the text of the room). Both stay, so the product can name its element again without dropping the list
let avoidEl = null, avoidList = [];
function blocks() {
    const sr = stage.getBoundingClientRect(), out = [];
    for (const el of new Set([avoidEl, ...avoidList])) {
        const r = el && el.getBoundingClientRect();
        if (!r || !r.width || !r.height || r.right <= sr.left || r.left >= sr.right || r.bottom <= sr.top || r.top >= sr.bottom) continue;
        out.push({ l: r.left - sr.left, t: r.top - sr.top, r: r.right - sr.left, b: r.bottom - sr.top });
    }
    return out;
}
// a label's size changes only with its text or the compact style, so it is measured then and not on every frame of a turn
function measureSizes() {
    let first = null;
    for (const L of LABELS.values()) {
        L.on = !L.el.hidden && !L.out;
        if (!L.on) continue;
        L.w = L.el.offsetWidth;
        L.h = L.el.offsetHeight;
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
// the box of a label on one side of its point, relative to that point
function labelBox(L, dir, out, slide) {
    const w = L.w, h = L.h, g = GAP + out, d = g * 0.7;
    let x, y;
    if (dir === 'N') { x = slide - w / 2; y = -g - h - (L.wt || 0); }
    else if (dir === 'S') { x = slide - w / 2; y = g; }
    else if (dir === 'W') { x = -g - w - (L.wl || 0); y = slide - h / 2; }
    else if (dir === 'E') { x = g + (L.wr || 0); y = slide - h / 2; }
    else { x = dir[1] === 'W' ? -d - w : d; y = dir[0] === 'N' ? -d - h : d; }
    return { l: x, t: y, r: x + w, b: y + h };
}
// a slid label keeps its point under (or beside) it, so the line stays short and straight
function slides(L, dir) {
    if (dir === 'N' || dir === 'S') { const s = Math.max(0, L.w / 2 - 14); return [0, -s / 2, s / 2, -s, s]; }
    if (dir === 'W' || dir === 'E') { const s = Math.max(0, L.h / 2 - 8); return [0, -s, s]; }
    return [0];
}
// the parts in the crowded middle choose first, the tablets and walls at the edges have room to move
const ORDER = ['kiosk', 'admin', 'db', 'tree', 'pledge', 'hw', 'archive', 'email', 'ai', 't3', 't2', 't1'];
// a cost this high means a label could only find a place past the edge of the view or on top of another label
const BAD = 4000;
// a label over more than a third of another part's box hides that part's state, so that place is not good either
const COVER = 1 / 3;
const URGENT = ['fault', 'look', 'expect'];
let crowded = 0;    // how many names that somebody has to see found no free place
// one round: each label in turn takes its cheapest place; returns the summed cost and the label worst off
function arrangeOnce(vis, heads, rects) {
    const taken = heads.slice();
    const EDGE = isCompact() ? 2 : 8, PAD = 6, tight = W < 500, far = isCompact() ? OUT_FAR : OUT;
    let total = 0, worst = null, worstCost = 0;
    for (const L of vis) {
        // the name of a broken part stands beside its sign, always
        if (SIGNS.has(L.key)) { L.box = unitBox(L); L.cost = 0; taken.push(L.box); continue; }
        let best = null, bestCost = Infinity, bestCover = 0;
        L.dirs.forEach((dir, i) => {
            for (const out of far[dir]) {
                // on a phone most names are only a sign, and a sign far from its part says nothing
                if (tight && out > 16 && !URGENT.includes(PARTS[L.key].kind)) break;
                for (const s of slides(L, dir)) {
                    let c = i * 40 + out * (tight ? 4 : 0.8) + Math.abs(s) * 0.35;
                    if (c >= bestCost) continue;
                    const b = labelBox(L, dir, out, s);
                    b.l += L.x; b.r += L.x; b.t += L.y; b.b += L.y;
                    const ox = Math.max(0, EDGE - b.l) + Math.max(0, b.r - W + EDGE), oy = Math.max(0, EDGE - b.t) + Math.max(0, b.b - H + EDGE);
                    if (ox || oy) c += BAD + (ox + oy) * 40;
                    for (const o of taken) {
                        const ix = Math.min(b.r, o.r) - Math.max(b.l, o.l) + PAD, iy = Math.min(b.b, o.b) - Math.max(b.t, o.t) + PAD;
                        if (ix > 0 && iy > 0) c += BAD + 1000 + ix * iy;
                    }
                    // on a phone the signs are as large as the parts, so they may stand on them
                    if (!tight) for (const M of vis) if (M !== L && M.x > b.l && M.x < b.r && M.y > b.t && M.y < b.b) c += 300;
                    // covering another part hides its state, so the share of that part under the label costs too
                    let cover = 0;
                    for (const id in rects) {
                        const r = rects[id], ix = Math.min(b.r, r.r) - Math.max(b.l, r.l), iy = Math.min(b.b, r.b) - Math.max(b.t, r.t);
                        if (ix <= 0 || iy <= 0) continue;
                        const share = ix * iy / r.area, own = id === L.key;
                        c += (tight ? 0.1 : 1) * ((own ? 0 : 600 * share) + 200 * ix * iy / (L.w * L.h));
                        if (!own && !tight) cover = Math.max(cover, share);
                    }
                    if (c < bestCost) { bestCost = c; best = b; bestCover = cover; }
                }
            }
        });
        L.box = best;
        L.cost = bestCost;
        taken.push(best);
        total += bestCost;
        const bad = bestCost >= BAD ? bestCost : bestCover > COVER ? BAD - 1 : 0;
        if (bad && bad >= worstCost) { worst = L; worstCost = bad; }
    }
    return { total, worst };
}
// picks a place for every label; a label left without a good place chooses first in the next round, and the best of
// four rounds is kept. Returns true when every label found a good place
function arrange() {
    const heads = [...blocks(), ...plateBoxes()];
    let order = [...[...SIGNS.keys()].map((k) => LABELS.get(k)), ...ORDER.filter((k) => !SIGNS.has(k)).map((k) => LABELS.get(k))].filter((L) => L.on);
    let keep = null;
    const rects = partRects(true);
    for (let round = 0; round < 4; round++) {
        const r = arrangeOnce(order, heads, rects), ok = !r.worst;
        // a round where every label found a good place wins over one where some label did not, whatever the totals
        if (!keep || (ok && !keep.ok) || (ok === keep.ok && r.total < keep.total)) keep = { total: r.total, ok, boxes: order.map((L) => [L, L.box, L.cost]) };
        if (!r.worst) break;
        order = [...order.filter((L) => SIGNS.has(L.key)), r.worst, ...order.filter((L) => L !== r.worst && !SIGNS.has(L.key))];
    }
    // a name without a free place is left out. One whose part needs somebody may cover another, but never leaves the stage
    crowded = keep ? keep.boxes.filter(([L, , c]) => c >= BAD && URGENT.includes(PARTS[L.key].kind)).length : 0;
    if (keep) for (const [L, b, c] of keep.boxes) {
        const cut = b.l < 0 || b.t < 0 || b.r > W || b.b > H;
        L.box = c >= BAD && (cut || !URGENT.includes(PARTS[L.key].kind)) ? null : b;
        L.el.classList.toggle('is-out', !L.box);
    }
    return !keep || keep.ok;
}
// The sign of a fault: a white plate on a short pole over the part, like in the flat picture. It is the one white thing
const SIGNS = new Map();
function setPlate(id, on) {
    if (on === SIGNS.has(id)) return;
    LABELS.get(id).el.classList.toggle('is-unit', on);
    if (!on) { SIGNS.get(id).el.remove(); SIGNS.delete(id); queueLayout(); return; }
    const el = document.createElement('span'), i = document.createElement('i');
    el.className = 'mt-twin-sign';
    el.setAttribute('aria-hidden', 'true');
    i.className = 'room-mark';
    i.dataset.mark = 'fault';
    el.append(i);
    labelsEl.appendChild(el);
    const p = PARTS[id], b = new THREE.Box3().setFromObject(p.g);
    SIGNS.set(id, { el, anchor: new THREE.Vector3(p.x, b.max.y, p.z) });
    queueLayout();
}
// the box of a sign from its point: the plate and its pole
const plateBox = () => (isCompact() ? { l: -14, t: -38, r: 14, b: 0 } : { l: -20, t: -56, r: 20, b: 0 });
function plateBoxes() {
    const b = plateBox();
    return [...SIGNS.values()].map((s) => { const [x, y] = toPx(s.anchor); return { l: x + b.l, t: y + b.t, r: x + b.r, b: y + b.b }; });
}
// the sign and the name of the broken part are one thing: the plate, and right beside it the name at the same height
function unitBox(L) {
    const [x, y] = toPx(SIGNS.get(L.key).anchor), b = plateBox(), left = x + b.r + L.w > W - 8;
    L.el.classList.toggle('is-left', left);
    const l = left ? x + b.l - L.w : x + b.r;
    return { l, t: y + b.t, r: l + L.w, b: y + b.t + L.h };
}
let rq = 0;
function layout() {
    if (!labelsEl.getClientRects().length) { sizesDirty = true; return; }
    if (sizesDirty) {
        measureSizes();
        // a label that grew a lot since the fit (a longer state, a tablet that came back) fits the scene again
        if (CAM && [...LABELS.values()].some((L) => L.on && (L.fw < 0 || L.w > L.fw + 24 || L.h > L.fh + 4)) && !rq) {
            rq = setTimeout(() => { rq = 0; fitW = 0; refit(FOCUS_MS); }, 0);
        }
    }
    // while the camera goes to a part the names ride with it (see goTo)
    if (!moving) arrange();
    drawLabels();
}
function drawLabels() {
    for (const s of SIGNS.values()) { const [x, y] = toPx(s.anchor); s.el.style.translate = Math.round(x) + 'px ' + Math.round(y) + 'px'; }
    for (const L of LABELS.values()) {
        if (L.on && SIGNS.has(L.key)) L.box = unitBox(L);
        const b = L.on ? L.box : null;
        L.line.style.display = b ? '' : 'none';
        if (!b) continue;
        L.el.style.translate = Math.round(b.l) + 'px ' + Math.round(b.t) + 'px';
        L.at = [b.l - L.x, b.t - L.y];
        // a name right beside its part needs no line, and the server PC is too large to miss
        const n = L.near;
        if (L.key === 'hw' || SIGNS.has(L.key) || (b.l < n.r + GAP + 5 && b.r > n.l - GAP - 5 && b.t < Math.max(n.b, L.y) + GAP + 5 && b.b > n.t - GAP - 5)) { L.line.style.display = 'none'; continue; }
        // the line runs from the part to the nearest edge of its label, and ends just under the label
        const ex = Math.min(Math.max(L.x, b.l + 1), b.r - 1), ey = Math.min(Math.max(L.y, b.t + 1), b.b - 1);
        L.line.setAttribute('x1', L.x.toFixed(1));
        L.line.setAttribute('y1', L.y.toFixed(1));
        L.line.setAttribute('x2', ex.toFixed(1));
        L.line.setAttribute('y2', ey.toFixed(1));
    }
    // the feedback chips keep off the labels, so they move when a label moves
    placeDots();
}
let dq = 0;
function queueLayout() { sizesDirty = true; if (!dq) dq = setTimeout(() => { dq = 0; layout(); }, 0); }
// Keeps every name and every part off what the page writes over the scene: one element, or a list of them. The scene is
// fitted again when one of them appears, goes or changes its size
const avoidSeen = new ResizeObserver(() => avoidNow());
let avoidWas = '';    // the boxes the camera is fitted to
const avoidKey = () => JSON.stringify(blocks().map((b) => [b.l, b.t, b.r, b.b].map(Math.round)));
// a page may name its texts on every repaint: only a box that really changed moves the camera
function avoidNow() {
    if (!shown || avoidKey() === avoidWas) return;
    fitW = 0;
    refit(FOCUS_MS);
}
function setAvoid(el) {
    const many = el && typeof el !== 'string' && !(el instanceof Element) && typeof el[Symbol.iterator] === 'function';
    const before = [avoidEl, ...avoidList];
    if (many) avoidList = [...el].filter((e) => e instanceof Element);
    else avoidEl = el || null;
    const now = [avoidEl, ...avoidList];
    if (now.length === before.length && now.every((e, i) => e === before[i])) { avoidNow(); return; }
    avoidSeen.disconnect();
    for (const e of new Set([avoidEl, ...avoidList])) if (e) avoidSeen.observe(e);
    avoidNow();
}
// One sign for each state, with the names of the look (look.css draws them): the shape says it without the colour.
// line: the ring on the floor
const LINE = { ok: 'solid', back: 'solid', look: 'solid', fault: 'solid', unwatched: 'dot', expect: 'dot', check: 'dash', unknown: 'dash', closed: 'dash', off: 'dash' };
const TONE = { ok: 'green', back: 'green', look: 'amber', expect: 'amber', fault: 'red' };
const NEEDY = ['tree', 'pledge', 'archive'];    // they only need others
const OWN = { ok: 'ok', warn: 'look', fail: 'fault', closed: 'closed' };
// box: the box of this part on the map. The product watches the tree wall by its leaves: then the box has words of its
// own, and they count here too. "Not monitored" is only what the product itself calls so
function kindOf(id, v, s, box) {
    const said = v.sub || '';
    if (s === 'warn' && NEEDY.includes(id) && /cannot|server down/i.test(said)) return 'expect';
    if (box && box.own) return OWN[box.s] || 'unknown';
    if (s !== 'off') return { ok: 'ok', warn: 'look', bad: 'fault' }[s];
    if (/^(closed|opens)/i.test(said)) return 'closed';
    if (/^(switched off|not set up)/i.test(said)) return 'off';
    return /^not monitored/i.test(said) || (id === 'tree' && box && /^not monitored/i.test(box.line)) ? 'unwatched' : 'unknown';
}
// why a part needs a look, in the short words of the product and by the rule of the flat picture: "CPU 91%, memory 24%"
const whyOf = (v, box) => [box && box.line, box && box.title, v.sub].find((t) => t && t.length < 27 && !/^(needs a look|(\d+ )?faults? open)$/i.test(t)) || '';

// What the page keeps beside the drawing. Without it the scene goes by its model alone.
// A past moment only shows what was saved for it: the signs and the part in focus that the page names are the ones of now
const past = () => { try { return !!mt.play; } catch { return false; } };
const MAP = { db: 'database', hw: 'pc' };
// the boxes of the map at the moment that is painted, with their short lines
function boxesThen() {
    try {
        const p = mt.play;
        if (!p) return mt.twinIn.nodes;
        const boxes = { ...maintenancePlayback.model(p.data, p.t, { tones: mtIncidentTones }).nodes };
        delete boxes.tree;    // what a wall page showed is not in the saved walks, so its box knows nothing of then
        return boxes;
    } catch { return {}; }
}
function devices() {
    try { return mt.health.find((c) => c.key === 'tablets').detail.devices.filter((d) => d && d.device_id); } catch { return []; }
}
// The names on the stands. A real name stays. A tablet without one gets a number that belongs to the device, never to its
// place in the list, which changes when it goes silent. Once some tablet has a name the product calls the ones without
// "other devices": they are often the phones of visitors, so no such device is taken for a tablet of the centre
const NUMBERS = new Map();
const low = (t) => String(t || '').trim().toLowerCase();
const BY_NAME = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
function number(d) {
    if (!NUMBERS.has(d.device_id)) {
        const used = new Set(NUMBERS.values());
        let n = 1;
        while (used.has(n)) n++;
        NUMBERS.set(d.device_id, n);
    }
    return NUMBERS.get(d.device_id);
}
// the names for the stands in use, on: their ids. Each as [name, true when a person or the device gave it]
function tabletNames(on, parts) {
    const all = devices(), real = new Set(all.filter((d) => d.name).map((d) => low(d.name))), titles = on.map((id) => low(parts[id].title));
    if (past()) {
        // A saved moment keeps no device: one without a name was saved as "Tablet" and its place in the list of then.
        // Which one it was is not known, so it gets no number
        const made = on.map((id, i) => titles[i] === 'tablet ' + id[1] && (!real.has(titles[i]) || titles.indexOf(titles[i]) !== titles.lastIndexOf(titles[i])));
        const word = real.size || made.includes(false) ? 'Other device' : 'Tablet';
        return on.map((id, i) => (made[i] ? [word, false] : [parts[id].title, true]));
    }
    // the first one that ever reported is number 1, so a new load of the page counts the same way. A device that got a name
    // or left the list gives its number back
    const since = (d) => Date.parse(d.first_seen) || 0, bare = all.filter((d) => !d.name);
    if (all.length) for (const id of [...NUMBERS.keys()]) if (!bare.some((d) => d.device_id === id)) NUMBERS.delete(id);
    bare.sort((a, b) => since(a) - since(b) || (a.device_id < b.device_id ? -1 : 1)).forEach(number);
    const row = all.slice().sort((a, b) => (b.online ? 1 : 0) - (a.online ? 1 : 0));    // the order of the product
    return on.map((id) => {
        const title = parts[id].title, d = row[id[1] - 1] || {};
        // the name the device gives itself, when nothing else is called so
        const own = d.label && title === d.label && !/^(tablet|other)/i.test(title) && !real.has(low(title)) && all.filter((x) => low(x.label) === low(title)).length === 1;
        if (own || d.name === title || (title !== d.label && title !== d.device_id && !/^dev-/i.test(title))) return [title, true];
        const n = number({ device_id: d.device_id || title });
        return [!real.size ? 'Tablet ' + n : 'Other device' + (n > 1 ? ' ' + n : ''), false];
    });
}
// The product puts the ones that report first, so a tablet that goes silent would change its stand and its name would
// jump. Here the stands go by the names. SEAT: from the stand of the product to the one of the scene
const SEAT = {};
function seated(parts) {
    const on = ['t1', 't2', 't3'].filter((id) => parts[id] && !parts[id].hidden), names = tabletNames(on, parts), out = { ...parts };
    on.map((id, i) => ({ id, name: names[i][0], given: names[i][1] }))
        .sort((a, b) => b.given - a.given || BY_NAME.compare(a.name, b.name))
        .forEach((x, i) => { SEAT[x.id] = on[i]; out[on[i]] = { ...parts[x.id], title: x.name, em: parts[on[i]].em }; });
    return out;
}
// a label is the sign of the state and the name in one line. The state in words stays in it for a screen reader; every
// text goes in with textContent only, because a tablet names itself when it reports
function mkLabel(key, anchor, dirs, title) {
    const el = document.createElement('div');
    el.className = 'lab';
    el.dataset.part = key;
    const b = document.createElement('b');
    const i = document.createElement('i');
    i.className = 'room-mark';
    i.setAttribute('aria-hidden', 'true');
    const t = document.createElement('span');
    t.className = 'tt';
    t.textContent = title;
    // the reason beside the name is for the eye, the words below say it too
    const e = document.createElement('em');
    e.setAttribute('aria-hidden', 'true');
    if (key !== 'hw') b.append(i);
    b.append(t, e);
    const s = document.createElement('span');
    s.className = 'sub';
    el.append(b, s);
    labelsEl.appendChild(el);
    const line = linesEl.appendChild(document.createElementNS(NS, 'line'));
    const L = { key, el, i, t, e, s, words: [], line, anchor: new THREE.Vector3(anchor[0], anchor[1], anchor[2]), dirs: dirs.split(' '), x: 0, y: 0, on: false, out: false, w: 0, h: 0, fw: -1, fh: -1, box: null };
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
    // the scene shows a name and a sign, and the reason of a "Needs a look" (setWhy). What else is known goes to the
    // words for a screen reader
    L.words = [v.em, v.sub].filter(Boolean);
    if (L.el.hidden !== !!v.hidden) { L.el.hidden = !!v.hidden; changed = true; }
    return changed;
}
function buildLabels() {
    // Each name has one side of its part and keeps it in every view, so nobody has to look for it again. It may slide
    // along that side or go further out on it
    const at = (id, y, dz = 0) => [PARTS[id].x, y / S, PARTS[id].z + dz / S];
    for (const n of [1, 2, 3]) mkLabel('t' + n, at('t' + n, 0, 33), 'S', 'Tablet ' + n);
    mkLabel('admin', at('admin', T, 40), 'S', 'Admin server');
    mkLabel('kiosk', at('kiosk', T + AT.kiosk.h), 'N', 'Kiosk server');
    mkLabel('db', at('db', T + AT.database.h), 'N', 'Database');
    mkLabel('ai', at('ai', T + 14), 'N', 'Local AI');
    mkLabel('archive', at('archive', T + AT.archive.h), 'N', 'Archive');
    mkLabel('hw', [PLATE.cx, 0, PLATE.cz + PLATE.d / 2], 'S', 'Server PC');
    mkLabel('tree', at('tree', 0, 40), 'S', 'Tree wall');
    // above its board the name would stand on the tree wall and be read as the name of the wall
    mkLabel('pledge', at('pledge', 0, 35), 'S', 'Pledgeboard');
    mkLabel('email', at('email', AT.email.h), 'N', 'Email');
}

// kind: the sign, when it says more than the four states of the scene (a part no check watches, closed)
const forced = new Map();
let then = false;    // a past moment is painted
// "Not monitored" is not taken for a part that the product does watch (own)
const signOf = (id, kind) => { const k = then ? null : forced.get(id); return k && !(k === 'unwatched' && PARTS[id].own) ? k : kind; };
function setStatus(id, s, kind = 'unknown') {
    const p = PARTS[id];
    p.status = s;
    p.said = kind;
    const k = signOf(id, kind), was = p.kind;
    p.kind = k;
    const key = TONE[k] || 'graphite';
    for (const [name, m] of Object.entries(p.rings)) m.visible = name === LINE[k];
    p.ringMat.color.set(P[key]);
    setPlate(id, k === 'fault');
    if (was !== k && (was === 'fault' || k === 'fault')) paintDims();
    const L = LABELS.get(id);
    if (L) {
        L.el.dataset.s = s;
        if (was !== k) L.i.dataset.mark = L.el.dataset.k = k;
        L.el.style.setProperty('--c', 'var(--tw-' + key + ')');
        L.line.style.setProperty('--c', 'var(--tw-' + key + ')');
    }
    setWhy(id);
    invalidate();
}
// the reason stands beside the name only while the sign asks for a look
function setWhy(id) {
    const L = LABELS.get(id), text = PARTS[id].kind === 'look' && PARTS[id].why || '';
    if (!L) return;
    const words = (L.words.includes(text) ? L.words : [...L.words, text]).filter(Boolean).join(', ');
    if (L.s.textContent !== words) L.s.textContent = words;
    if (L.e.textContent === text) return;
    // a new one is shown, and the camera makes room for it. One that only changed stays as it is (see settle)
    if (!L.e.textContent) L.e.hidden = false;
    L.e.textContent = text;
    queueLayout();
}
function reasons(on) {
    let changed = false;
    for (const L of LABELS.values()) if (L.e.textContent && L.e.hidden === on) { L.e.hidden = !on; changed = true; }
    return changed;
}
// Where the signs that ask for somebody would cover each other, they go without their reasons, but only when that gives
// one of them a free place
function withReasons(place) {
    reasons(true);
    place();
    const n = crowded;
    if (!n || !reasons(false)) return;
    place();
    if (crowded < n) return;
    reasons(true);
    place();
}
// The page knows more than the scene: "Working again", or a wall nobody watches. It can name the sign of a part here, so
// the flat picture and this one always show the same one. null gives the part back to its own state.
// The page only knows signs of now, so none is taken during the playback. The ones from before it count again after it
export function setSign(id, kind) {
    if (past()) return;
    // the id may be the one of the map. The tablets have one box there and three stands here, each with its own state
    const p = id === 'tablets' ? null : PARTS[id] || PARTS[(FOCUS[id] || [])[0]];
    if (!p || !p.ring || (kind && !LINE[kind]) || (forced.get(p.id) || null) === (kind || null)) return;
    if (kind) forced.set(p.id, kind); else forced.delete(p.id);
    setStatus(p.id, p.status, p.said);
}

// the newest readings are kept for the page, nothing in the scene moves for them (see HW_KEYS)
function setBars(vals) {
    for (const k of HW_KEYS) {
        const v = vals ? vals[k] : null;
        HWV[k] = typeof v === 'number' && Number.isFinite(v) ? Math.max(0, Math.min(100, v)) : null;
    }
}

function applyLights() {
    const d = isDark() ? 0.8 : 1;
    // a top shows its colour as it is written, a left side about 75 % of it, a front 57 % and a right side 31 %
    hemi.color.setScalar(0.394);
    hemi.groundColor.setScalar(0.226);
    hemi.intensity = d * Math.PI;
    sun.intensity = 0.62 * d * Math.PI;
    fill.intensity = 0.29 * d * Math.PI;
    floorMat.color.set(P.shade);
    floorMat.opacity = 0.42;
}
// the colours changed: read them again and repaint every material and drawn screen. In the room both themes are the same,
// so a change of the theme alone draws nothing
function refreshTheme() {
    if (!readPalette()) return;
    for (const r of redraws) r();
    applyLights();
    for (const id of STATUS_IDS) setStatus(id, PARTS[id].status, PARTS[id].said);
    paintDims();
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
const DOT_HOOP = 0.9;
const DOT_ROUTE = { admin: 'adminDb', kiosk: 'kioskDb' };
const DOT_KEY = { go: 'blue', ok: 'green', warn: 'amber', bad: 'red', off: 'graphite' };
const DOTS = [];
const _d = new THREE.Vector3();
const dotMat = (map, opacity) => new THREE.SpriteMaterial({ map, transparent: true, opacity, depthTest: false, depthWrite: false });
for (let i = 0; i < 3; i++) {
    const halo = new THREE.Sprite(dotMat(HOOP, DOT_HOOP));
    const core = new THREE.Sprite(dotMat(SPOT, 1));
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
    const core = ribbonMesh(pts, 0.09, 0.014, 'blue', 1);
    core.renderOrder = -2;
    core.userData.setProgress(0);
    scene.add(core);
    d.trail = [core];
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
    signs.push(...blocks());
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
                        parts = parts || Object.values(partRects(true));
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
    d.halo.scale.setScalar(0.5);
    d.core.scale.setScalar(0.27);
    d.core.material.opacity = 1;
    d.halo.material.opacity = DOT_HOOP;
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
    await tween(400, (e) => { if (!on()) return; d.core.material.opacity = 1 - e; d.halo.material.opacity = DOT_HOOP * (1 - e); if (d.trail) d.trail[0].material.opacity = 1 - e; d.chip.style.opacity = String(1 - e); });
    if (!on()) return;
    dotOff(d);
    invalidate();
}


// camera: straight from the front, a little from the right and above like the flat picture. Each view in the list is fitted, names included and
// off the places the page keeps for itself (setAvoid), and the one with the largest picture wins
const CANDIDATES = [[10, 29], [12, 28], [8, 33], [8, 29]];
const BASE_T = new THREE.Vector3(-1.5, 0.6, -1.2);
const FOCUS_MS = 600;
const NEAR = [1.6, 1.3];    // how much closer the camera goes to one part, at best and at least
let HOME = null, CAM = null, view = null, camRun = 0, moving = false;
const _p = new THREE.Vector3(), _r = new THREE.Vector3(), _u = new THREE.Vector3();
function place(az, el, d, t) {
    const a = az * Math.PI / 180, e = el * Math.PI / 180;
    camera.position.set(t.x + d * Math.sin(a) * Math.cos(e), t.y + d * Math.sin(e), t.z + d * Math.cos(a) * Math.cos(e));
    camera.lookAt(t);
    camera.updateMatrixWorld(true);
    view = { az, el, d, t: t.clone() };
}
const placeAt = (v) => place(v.az, v.el, v.d, v.t);
function toPx(v) { _p.copy(v).project(camera); return [(_p.x + 1) / 2 * W, (1 - _p.y) / 2 * H, _p.z]; }
function pan(t, d, dx, dy) {
    const wpp = 2 * Math.tan(camera.fov * Math.PI / 360) * d / H;
    _r.setFromMatrixColumn(camera.matrixWorld, 0);
    _u.setFromMatrixColumn(camera.matrixWorld, 1);
    t.addScaledVector(_r, dx * wpp).addScaledVector(_u, -dy * wpp);
}
// the room each name needs beside its part: its first choice of side, at the size its text has now
function measureExtents() {
    measureSizes();
    const list = [];
    for (const L of LABELS.values()) {
        L.fw = L.on ? L.w : -1;
        L.fh = L.on ? L.h : -1;
        if (L.on && !SIGNS.has(L.key)) list.push({ key: L.key, anchor: L.anchor, name: L });
    }
    for (const [id, s] of SIGNS) { const b = plateBox(), L = LABELS.get(id); list.push({ key: id, anchor: s.anchor, box: { ...b, r: b.r + (L.on ? L.w : 0) } }); }
    return list;
}
// every part (with its ring) and every name as a box on the stage, for the camera as it stands now
function boxesNow(ext) {
    const out = [];
    for (const [id, p] of Object.entries(PARTS)) if (p.g.visible) out.push({ id, ...boxOf(CORNERS[id].all) });
    for (const e of ext) {
        const [x, y] = toPx(e.anchor);
        // a name keeps off its own part, so its place depends on how large the part is from here
        if (e.name) { placeOne(e.name); e.box = labelBox(e.name, e.name.dirs[0], 0, 0); }
        out.push({ id: e.key, name: true, l: x + e.box.l, t: y + e.box.t, r: x + e.box.r, b: y + e.box.b });
    }
    return out;
}
function around(list) {
    const u = { l: Infinity, t: Infinity, r: -Infinity, b: -Infinity };
    for (const o of list) { u.l = Math.min(u.l, o.l); u.t = Math.min(u.t, o.t); u.r = Math.max(u.r, o.r); u.b = Math.max(u.b, o.b); }
    return u;
}
// The smallest move, away from wanted, that brings the box u inside the area and every box off the blocks. null when no
// move does. One grid of places is enough: a few px more or less do not show
const AIR = 14;
function shiftFor(u, boxes, area, heads, want, keep = null) {
    const x0 = area.l - u.l, x1 = area.r - u.r, y0 = area.t - u.t, y1 = area.b - u.b;
    if (x1 < x0 - 0.6 || y1 < y0 - 0.6) return null;
    const inside = (v, a, b) => (b < a ? (a + b) / 2 : Math.min(b, Math.max(a, v)));
    const wx = inside(want.x - (u.l + u.r) / 2, x0, x1), wy = inside(want.y - (u.t + u.b) / 2, y0, y1);
    const line = (w, a, b) => { const out = [w], n = 26; if (b > a) for (let i = 0; i <= n; i++) out.push(a + (b - a) * i / n); return out; };
    const spots = [];
    for (const x of line(wx, x0, x1)) for (const y of line(wy, y0, y1)) spots.push([Math.hypot(x - wx, y - wy), x, y]);
    spots.sort((a, b) => a[0] - b[0]);
    if (keep) {
        const lost = (o, x, y) => 1 - Math.max(0, Math.min(o.r + x, W) - Math.max(o.l + x, 0)) * Math.max(0, Math.min(o.b + y, H) - Math.max(o.t + y, 0)) / ((o.r - o.l) * (o.b - o.t));
        for (const s of spots) s[0] = s[0] / 4 + keep.reduce((sum, o) => sum + lost(o, s[1], s[2]) * 60, 0);
        spots.sort((a, b) => a[0] - b[0]);
    }
    const free = ([, x, y]) => !heads.some((h) => boxes.some((o) => o.l + x < h.r + AIR && o.r + x > h.l - AIR && o.t + y < h.b + AIR && o.b + y > h.t - AIR));
    const at = heads.length ? spots.find(free) : spots[0];
    return at ? { x: at[1], y: at[2] } : null;
}
// the view from az, el at the distance d that shows what must be seen, or null
function viewAt(az, el, d, from, must, ext, area, heads, want, part = 1) {
    const t = from.clone();
    for (let i = 0; i < 5; i++) {
        place(az, el, d, t);
        const all = boxesNow(ext);
        if (all.some((o) => o.bad)) return null;
        const need = all.filter(must).map((o) => (part < 1 && o.id === 'tree' ? { ...o, r: o.l + (o.r - o.l) * part } : o));
        // in the whole room everything is seen. Near one part the place that cuts off the least of the others wins
        const whole = need.length === all.length;
        const s = shiftFor(around(need), all, area, heads, want, whole ? null : all.filter((o) => !o.name));
        if (!s) return null;
        if (Math.hypot(s.x, s.y) < 0.8 || (!whole && i > 2)) break;
        pan(t, d, -s.x, -s.y);
    }
    return { az, el, d, t };
}
const isCompact = () => W < 820 || H < 270;
const areaNow = () => { const pad = isCompact() ? 6 : 20; return { l: pad, t: pad, r: W - pad, b: H - pad }; };
function sizeStage() {
    const r = stage.getBoundingClientRect();
    W = Math.max(2, Math.round(r.width));
    H = Math.max(2, Math.round(r.height));
    renderer.setSize(W, H, false);
    camera.aspect = W / H;
    camera.updateProjectionMatrix();
    stage.classList.toggle('compact', isCompact());
    stage.classList.toggle('narrow', W < 500);
}
function fitHome(ext) {
    const area = areaNow(), heads = blocks(), all = () => true, want = { x: W / 2, y: H / 2 };
    const nearest = (blk) => {
        let best = null;
        for (const [az, el] of CANDIDATES) {
            let lo = 8, hi = 320, v = viewAt(az, el, hi, BASE_T, all, ext, area, blk, want);
            if (!v) continue;
            for (let i = 0; i < 15; i++) {
                const mid = Math.sqrt(lo * hi), m = viewAt(az, el, mid, v.t, all, ext, area, blk, want);
                if (m) { hi = mid; v = m; } else lo = mid;
            }
            placeAt(v);
            const u = around(boxesNow([]));
            v.size = (u.r - u.l) * (u.b - u.t);
            if (!best || v.size > best.size) best = v;
        }
        return best;
    };
    // a stage with no room left beside the text still shows the whole room
    return nearest(heads) || nearest([]) || { az: CANDIDATES[0][0], el: CANDIDATES[0][1], d: 60, t: BASE_T.clone() };
}

// One part in focus. The ids are the ones of the page's map; the kiosk server keeps both walls lit, because they get
// their pictures from it, and the tree wall stays in the picture
const FOCUS = { admin: ['admin'], kiosk: ['kiosk'], database: ['db'], db: ['db'], ai: ['ai'], archive: ['archive'], pc: ['hw'], hw: ['hw'], tree: ['tree'], pledge: ['pledge'], email: ['email'], tablets: ['t1', 't2', 't3'] };
const WITH = { kiosk: ['tree', 'pledge'] };
const SEEN = { kiosk: ['tree'] };
let chosen = null, dimOn = true, chosenBox = null;
const viewFns = new Set();
const chosenIds = () => (chosen ? FOCUS[chosen].filter((id) => PARTS[id].g.visible) : []);
function focusView() {
    const ids = chosenIds(), also = SEEN[chosen] || [], area = areaNow(), heads = blocks();
    // a name that was out of the picture until now needs its room too, and so does a reason
    for (const L of LABELS.values()) L.out = false;
    reasons(true);
    const ext = measureExtents().filter((e) => ids.includes(e.key));
    // the middle of the room that is left under a text as wide as the stage, else the middle of the stage
    const roof = Math.max(0, ...heads.filter((h) => h.t < H * 0.3 && h.r - h.l > W * 0.55).map((h) => h.b));
    const want = { x: W / 2, y: (roof + H) / 2 };
    const try1 = (k, el, part) => viewAt(HOME.az, el, HOME.d / k, HOME.t, (o) => ids.includes(o.id) || also.includes(o.id), ext, area, heads, want, part);
    // As near as it goes. A lower camera brings the back of the room closer to the front, so a part and the wall behind it
    // fit into one picture. part: how much of that wall must be seen, from its left edge
    // Only when the whole wall does not fit from as near as that, a part of it goes out of the picture at the right
    const lower = (k, part) => { for (const el of [HOME.el, 25, 21]) { const v = try1(k, Math.min(el, HOME.el), part); if (v) return v; } return null; };
    let cut = !also.length;
    for (let k = NEAR[0]; k > 1; k -= 0.05) {
        if (k < NEAR[1] - 0.01 && !cut) { cut = true; for (const c of [NEAR[1] + 0.04, NEAR[1]]) { const v = lower(c, 0.76); if (v) return v; } }
        const v = lower(k, 1);
        if (v) return v;
    }
    return HOME;
}
// the camera goes to one part (an id of the map, or null for the whole room). It resolves when the camera is there.
// dim: false leaves the light on, for a page that lays its own dark layer over the canvas (see focusRect)
// The part in focus is one of now. During the playback the camera shows the whole room, and goes there after it
let kept = null;
export function focus(id = null, { dim = true } = {}) {
    if (past()) { kept = { id, dim }; return Promise.resolve(); }
    kept = null;
    return aim(id, dim);
}
function aim(id, dim) {
    const next = id && FOCUS[id] && FOCUS[id].some((k) => PARTS[k].g.visible) ? id : null;
    if (next === chosen && dim === dimOn) return Promise.resolve();
    chosen = next;
    dimOn = dim;
    if (!HOME || !shown) { fitW = 0; paintDims(1); return Promise.resolve(); }
    return goTo(chosen ? focusView() : HOME, FOCUS_MS);
}
// the box of the part in focus on the stage, in px, as it is once the camera has arrived
export function focusRect() {
    const b = chosenBox;
    return b && { left: b.l, top: b.t, right: b.r, bottom: b.b, width: b.r - b.l, height: b.b - b.t };
}
// fn runs each time the camera has arrived: after focus(), after a resize and after a turn went back
export function onView(fn) {
    if (typeof fn !== 'function') return () => {};
    viewFns.add(fn);
    return () => viewFns.delete(fn);
}

// The other parts step back into the dark of the room and their names go to 40 %. Bodies, pictures, rings and rails all
// follow one number from 0 to 1 for each part
const DIM = 0.62;
// the broken part: white edges and a lighter body
const LOUD = { edge: () => P.ink, glass: () => mix(P.glass, P.edge, 0.55) };
const _col = new THREE.Color(), _dark = new THREE.Color();
const isLit = (id) => !chosen || chosenIds().includes(id) || (WITH[chosen] || []).includes(id);
function dimGoal(id) {
    if (!dimOn || isLit(id)) return 0;
    // the plate carries the part in focus, so it goes only half the way
    return id === 'hw' && chosenIds().some((k) => onPlate(PARTS[k].x, PARTS[k].z)) ? 0.45 : 1;
}
const ENDS = { t1: ['t1', 'admin'], t2: ['t2', 'admin'], t3: ['t3', 'admin'], adminDb: ['admin', 'db'], adminAi: ['admin', 'ai'], adminEmail: ['admin', 'email'], adminKiosk: ['admin', 'kiosk'], kioskDb: ['kiosk', 'db'], dbArchive: ['db', 'archive'], kioskTree: ['kiosk', 'tree'], kioskPledge: ['kiosk', 'pledge'] };
// p: how far the parts are on the way to their goal (1: there)
function paintDims(p = 1) {
    _dark.set(P.ground);
    for (const part of Object.values(PARTS)) {
        if (p >= 1) part.dimFrom = dimGoal(part.id);
        part.dim = part.dimFrom + (dimGoal(part.id) - part.dimFrom) * p;
        const f = part.dim * DIM;
        const loud = part.kind === 'fault' ? LOUD : null;
        for (const m of part.mats) m.color.copy(_col.set(loud && loud[m.userData.key] ? loud[m.userData.key]() : P[m.userData.key])).lerp(_dark, f);
        for (const m of part.screens) m.opacity = 1 - f;
        if (part.ringMat) part.ringMat.opacity = 1 - f;
    }
    for (const k in RAILS) {
        const f = Math.max(...ENDS[k].map((id) => PARTS[id].dim)) * DIM;
        RAILS[k].material.opacity = 1 - f;
        RAILS[k].children[0].material.opacity = 0.3 * (1 - f);
        if (CUTS[k]) CUTS[k].material.opacity = 1 - f;
    }
    paintSpill();
}
function paintCuts() { for (const k in CUTS) CUTS[k].material.opacity = 1 - Math.max(...ENDS[k].map((id) => PARTS[id].dim)) * DIM; }
function paintSpill() {
    const t = PARTS.tree;
    t.spill.opacity = SPILL * (1 - t.dark.material.opacity) * (1 - t.dim * DIM);
}
function markNames() {
    for (const L of LABELS.values()) L.el.classList.toggle('is-dim', !isLit(L.key));
}

// Every way of the camera: to a part, back, and back after a turn by hand. The names get their places at the end of the
// way first and slide there with the picture, so they never jump
function goTo(v, ms) {
    const my = ++camRun, from = view, goal = v;
    CAM = v;
    const px = H / (2 * Math.tan(camera.fov * Math.PI / 360) * v.d), tight = W < 500;    // px of one unit
    cutLines(Math.max(0.085, (tight ? 2.6 : 4.4) / px), Math.max(0.3, (tight ? 9 : 17) / px));
    paintCuts();
    const was = new Map();    // where each name stands now, from its part
    for (const L of LABELS.values()) was.set(L, L.on ? L.at : null);
    let still = !!from && Math.abs(from.az - v.az) + Math.abs(from.el - v.el) + Math.abs(from.d - v.d) + from.t.distanceTo(v.t) < 0.03;
    for (const p of Object.values(PARTS)) { p.dimFrom = p.dim; if (p.dim !== dimGoal(p.id)) still = false; }
    markNames();
    placeAt(goal);
    settle();
    const ids = chosenIds();
    chosenBox = ids.length ? around(ids.map((id) => boxOf(CORNERS[id].all))) : null;
    if (ms <= 0 || calm() || !from || still) { paintDims(1); return Promise.resolve(land()); }
    const to = new Map();
    for (const L of LABELS.values()) if (L.on && L.box) to.set(L, [L.box.l - L.x, L.box.t - L.y]);
    moving = true;
    const t = new THREE.Vector3();
    placeAt(from);
    return tween(ms, (e, p) => {
        if (my !== camRun) return;
        const k = bez(p), at = (a, b) => a + (b - a) * k;
        place(at(from.az, goal.az), at(from.el, goal.el), at(from.d, goal.d), t.lerpVectors(from.t, goal.t, k));
        paintDims(k);
        for (const [L, b] of to) {
            placeOne(L);
            const a = was.get(L) || b, x = L.x + at(a[0], b[0]), y = L.y + at(a[1], b[1]);
            L.box = { l: x, t: y, r: x + L.w, b: y + L.h };
        }
        drawLabels();
    }, true).then(() => { if (my === camRun) { placeAt(goal); paintDims(1); land(); } });
}
// the names for the camera as it stands: a part that is out of the picture, or mostly so, has none
function settle() {
    for (const L of LABELS.values()) {
        placeOne(L);
        const b = boxOf(CORNERS[L.key].body), w = Math.min(b.r, W) - Math.max(b.l, 0), h = Math.min(b.b, H) - Math.max(b.t, 0);
        L.out = !!chosen && (w <= 0 || h <= 0 || w * h < b.area * 0.55 || L.x < 0 || L.x > W || L.y < 0 || L.y > H);
        L.el.classList.toggle('is-out', L.out);
    }
    withReasons(() => { measureSizes(); arrange(); });
    for (const L of LABELS.values()) if (L.on) L.fw = Math.max(L.fw, L.w);
}
function land() {
    moving = false;
    controls.target.copy(CAM.t);
    const a = CAM.az * Math.PI / 180, pol = (90 - CAM.el) * Math.PI / 180;
    controls.minAzimuthAngle = a - 0.5;
    controls.maxAzimuthAngle = a + 0.5;
    controls.minPolarAngle = Math.max(0.1, pol - 0.25);
    controls.maxPolarAngle = Math.min(1.45, pol + 0.2);
    drawLabels();
    invalidate();
    for (const fn of viewFns) fn({ part: chosen, rect: focusRect() });
}
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = false;
controls.enableZoom = false;
controls.enablePan = false;
controls.rotateSpeed = 0.45;
// the camera's matrix is only brought up to date when the scene is drawn, so it is updated here first, or the labels
// and chips are placed from the view one drag step back and a chip can land on its own dot while the view turns
controls.addEventListener('change', () => { camera.updateMatrixWorld(); view = viewNow(); placeLabels(); invalidate(); });
// a turned view goes back to the fitted one on release, because only the fitted view is checked to fit every label
function viewNow() {
    _p.copy(camera.position).sub(controls.target);
    const d = _p.length();
    return { az: Math.atan2(_p.x, _p.z) * 180 / Math.PI, el: Math.asin(_p.y / d) * 180 / Math.PI, d, t: controls.target.clone() };
}
function easeBack() {
    if (!CAM) return;
    // a click without a turn has nothing to undo, so it costs no frames
    if (Math.abs(view.az - CAM.az) < 0.05 && Math.abs(view.el - CAM.el) < 0.05 && Math.abs(view.d - CAM.d) < 0.01 && view.t.distanceTo(CAM.t) < 0.01) return;
    goTo(CAM, FOCUS_MS);
}
// a hand on the scene stops the camera where it is
controls.addEventListener('start', () => { camRun++; moving = false; if (view) controls.target.copy(view.t); });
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
        if (!L.on || L.el.hidden || !L.box) continue;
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
collectFitPts();
buildLinks();
buildLabels();
setTablets({});
applyLights();
for (const id of STATUS_IDS) setStatus(id, 'off');
paintDims();
loadTree();
renderer.shadowMap.needsUpdate = true;

// the camera is fitted to the labels as they read now; a label that later grows a lot fits it again (see layout)
function fitAll(ms = 0) {
    const from = view;
    sizeStage();
    avoidWas = avoidKey();
    for (const L of LABELS.values()) L.out = false;
    withReasons(fitNames);
    const goal = chosen ? focusView() : HOME;
    if (ms && from) placeAt(from);
    goTo(goal, ms);
}
// the camera for the whole room
function fitNames() {
    HOME = fitHome(measureExtents());
    // when some name still finds no good place in that view, the camera steps back a little, at most three times
    const area = areaNow(), heads = blocks(), ext = measureExtents();
    for (let n = 0; n < 3; n++) {
        placeAt(HOME);
        for (const L of LABELS.values()) placeOne(L);
        if (arrange()) break;
        const v = viewAt(HOME.az, HOME.el, HOME.d * 1.04, HOME.t, () => true, ext, area, heads, { x: W / 2, y: H / 2 });
        if (!v) break;
        HOME = v;
    }
}
function refit(ms = 0) {
    const w = stage.clientWidth, h = stage.clientHeight;
    if (!shown || w < 2 || h < 2 || (w === fitW && h === fitH)) return;
    fitW = w;
    fitH = h;
    fitAll(ms);
}
new ResizeObserver(() => refit()).observe(stage);

// the labels are placed again here, because a hidden view cannot measure them to keep them apart
export function show() {
    shown = true;
    sizesDirty = true;
    refit();
    placeLabels();
    invalidate();
}
// nothing is drawn while the flat map is shown; a turned view and a running change jump to their end
export function hide() {
    shown = false;
    clearDots();
    clearTraces();
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
    lastT = 0;
    for (const a of anims) a(0, true);
    anims.clear();
    camRun++;
    moving = false;
    if (CAM) { placeAt(CAM); paintDims(1); }
}
// model comes from maintenanceTwinPlan.model(): one entry per part with its state and its label texts, and cut when
// the kiosk server is down
export function paint(model) {
    let changed = false;
    const was = then, boxes = boxesThen(), parts = seated(model.parts);
    then = past();
    setTablets(parts);
    for (const id of STATUS_IDS) {
        const v = parts[id];
        if (!v) continue;
        const s = SC[v.s] ? v.s : 'off', p = PARTS[id], box = boxes[MAP[id] || id], kind = kindOf(id, v, s, box);
        p.why = whyOf(v, box);
        p.own = !!box && !!box.own;
        if (p.status !== s || p.said !== kind || p.kind !== signOf(id, kind)) setStatus(id, s, kind);
        // the words of the map about the tree wall go before the ones of its screens
        if (setLabel(id, id === 'tree' && box && (box.own || kind === 'unwatched') && kind !== 'expect' ? { ...v, sub: box.line } : v)) changed = true;
        setWhy(id);
    }
    // the local AI is left out while it is switched off, its line too
    const ai = PARTS.ai, aiOn = !(model.parts.ai && model.parts.ai.hidden);
    if (ai.g.visible !== aiOn) {
        for (const thing of [ai.g, ai.ring, RAILS.adminAi]) thing.visible = aiOn;
        renderer.shadowMap.needsUpdate = true;
        fitW = 0;
        invalidate();
    }
    cut(!!model.cut);
    if (then && !was) { kept = kept || { id: chosen, dim: dimOn }; aim(null, true); }
    if (!then && kept) { const k = kept; kept = null; aim(k.id, k.dim); }
    if (changed) queueLayout();
    refit();
}
export { setBars, refreshTheme, setAvoid, partRects };
