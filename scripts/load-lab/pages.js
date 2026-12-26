// Owner: Role 3, Jun Kai.
// The pages of the long run lab (scripts/long-run.js): the screens that stay open at the centre, each in its own headless
// Chrome, driven through the DevTools protocol over two pipes of its process. One browser for each page, because the
// memory is counted for each process and a page that dies must not take the others with it.
// What is read once a minute: the page's memory after a forced collection, its DOM nodes and listeners, its timers and live
// connections, the graphics objects of a 3D page, the frames it drew, its requests, and the memory of its processes.
// <Jun Kai start>
/* global window */ // inPage runs in the browser
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PROFILE_PREFIX = 'kiosk-long-run-';
const CALL_MS = 45000; // a 3D page without a graphics card answers only between two frames
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const mb = (bytes) => Math.round(bytes / 10485.76) / 100;

function findChrome() {
    const found = [process.env.CHROME_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe',
        'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium'].find((file) => file && fs.existsSync(file));
    if (!found) throw new Error('Chrome was not found; set CHROME_PATH.');
    return found;
}

// Runs in the page before its own scripts: counts what the browser does not count by itself. The page's own calls go
// through, but a page that draws itself gets ten frames a second instead of sixty, or the pages would take the whole
// processor of a runner from the servers. LEAK keeps a listener, an element, an observer and a timer every second, to prove that the lab sees them.
function inPage(LEAK, GAP) {
    const frame = window.requestAnimationFrame.bind(window), stopFrame = window.cancelAnimationFrame.bind(window);
    const { setInterval: every, clearInterval: stopEvery, setTimeout: later, clearTimeout: stopLater } = window;
    const lab = { frames: 0, last: 0, drawn: -GAP, asked: 0, intervals: new Set(), timeouts: new Set() };
    const waiting = new Map(); // the number the page got -> what stops it now
    Object.defineProperty(window, '__lab', { value: lab });
    window.requestAnimationFrame = (callback) => {
        const id = ++lab.asked;
        const draw = () => {
            const real = frame((time) => {
                waiting.delete(id);
                if (time !== lab.last) { lab.last = time; lab.frames++; lab.drawn = window.performance.now(); }
                callback(time);
            });
            waiting.set(id, () => stopFrame(real));
        };
        const wait = lab.drawn + GAP - window.performance.now();
        if (wait <= 0) draw();
        else { const timer = later(draw, wait); waiting.set(id, () => stopLater(timer)); }
        return id;
    };
    window.cancelAnimationFrame = (id) => { if (waiting.has(id)) waiting.get(id)(); waiting.delete(id); };
    window.setInterval = (...args) => { const id = every(...args); lab.intervals.add(id); return id; };
    window.setTimeout = (callback, ...rest) => {
        if (typeof callback !== 'function') return later(callback, ...rest);
        const id = later((...args) => { lab.timeouts.delete(id); callback(...args); }, ...rest);
        lab.timeouts.add(id);
        return id;
    };
    // the two clear calls stop either kind
    window.clearInterval = (id) => { lab.intervals.delete(id); lab.timeouts.delete(id); stopEvery(id); };
    window.clearTimeout = (id) => { lab.intervals.delete(id); lab.timeouts.delete(id); stopLater(id); };
    // the blur behind a panel is painted again with every frame that moves under it: without a graphics card that alone takes three
    // processors for the pulse page. It is a look only, no script of the pages asks for it
    try {
        const plain = new window.CSSStyleSheet();
        plain.replaceSync('*, *::before, *::after { backdrop-filter: none !important; }');
        window.document.adoptedStyleSheets = [...window.document.adoptedStyleSheets, plain];
    } catch { /* a page that takes no style sheet keeps its blur */ }
    // Live connections, observers and the objects of a 3D page: each one is noted when it is made, by a reference that does not
    // keep it, and counted later when it is still there. A frame of the same address notes its own in the page around it, in
    // the page's own realm, so that a frame that was taken out can still be let go
    lab.alive = { eventSources: [], observers: [], textures: [], buffers: [], programs: [] };
    lab.note = (kind, object) => { if (object) lab.alive[kind].push(new WeakRef(object)); return object; };
    lab.windows = () => {
        const all = [], look = (one) => { try { if (!one.__lab) return; all.push(one); for (let i = 0; i < one.length; i++) look(one[i]); } catch { /* a frame of another address */ } };
        look(window);
        return all;
    };
    lab.count = () => {
        const out = { intervals: 0, timeouts: 0, skipped: 0, windows: 0 };
        for (const one of lab.windows()) { out.windows++; out.intervals += one.__lab.intervals.size; out.timeouts += one.__lab.timeouts.size; out.skipped += one.__lab.skipped; }
        for (const kind of Object.keys(lab.alive)) { lab.alive[kind] = lab.alive[kind].filter((ref) => ref.deref()); out[kind] = lab.alive[kind].length; }
        return out;
    };
    let home = lab;
    try { home = window.top.__lab || lab; } catch { /* inside a page of another address */ }
    for (const [name, kind] of [['EventSource', 'eventSources'], ['MutationObserver', 'observers'], ['ResizeObserver', 'observers'], ['IntersectionObserver', 'observers']]) {
        if (window[name]) window[name] = new Proxy(window[name], { construct: (type, args, as) => home.note(kind, Reflect.construct(type, args, as)) });
    }
    // A 3D page does all of its own work for every frame, but the picture itself is only drawn when the lab wants to see it:
    // without a graphics card one frame of the 3D tree takes most of a minute, and a page that stands still shows no growth
    lab.draw = false;
    lab.skipped = 0;
    for (const kind of ['WebGLRenderingContext', 'WebGL2RenderingContext']) {
        const type = window[kind] && window[kind].prototype;
        for (const [name, kindOf] of [['createTexture', 'textures'], ['createBuffer', 'buffers'], ['createProgram', 'programs']]) {
            const own = type && type[name];
            if (own) type[name] = function made(...args) { return home.note(kindOf, own.apply(this, args)); };
        }
        for (const name of ['drawArrays', 'drawElements', 'drawRangeElements', 'drawArraysInstanced', 'drawElementsInstanced']) {
            const own = type && type[name];
            if (own) type[name] = function drawn(...args) { if (lab.draw) return own.apply(this, args); lab.skipped++; return undefined; };
        }
    }
    if (LEAK) every(() => {
        const rows = new Array(2000).fill(performance.now()), node = window.document.createElement('i');
        window.addEventListener('resize', () => [rows, node]);
        new window.MutationObserver(() => {}).observe(node, { childList: true });
        window.setInterval(() => {}, 3600000);
    }, 1000);
}

// every message of the browser ends with a zero byte, and a long one comes in many parts
function messages(stream, each) {
    let parts = [];
    stream.on('data', (part) => {
        let from = 0;
        for (let at = part.indexOf(0); at !== -1; at = part.indexOf(0, from)) {
            parts.push(part.subarray(from, at));
            each(Buffer.concat(parts).toString('utf8'));
            parts = [];
            from = at + 1;
        }
        if (from < part.length) parts.push(part.subarray(from));
    });
}

// One Chrome with one page. onGone is called once when the page or its browser ends by itself.
class Page {
    constructor(name) {
        this.name = name;
        this.next = 0;
        this.waiting = new Map();
        this.requests = 0;
        this.failed = 0;
        this.loads = 0;
        this.gone = null;
        this.trouble = [];
    }

    // scale: the page is laid out for its real size and painted with fewer pixels
    async start({ url, width, height, scale = 1, gapMs = 100, leak = false }) {
        this.profile = fs.mkdtempSync(path.join(os.tmpdir(), PROFILE_PREFIX));
        this.chrome = spawn(findChrome(), [
            '--headless=new', '--remote-debugging-pipe', `--user-data-dir=${this.profile}`, `--window-size=${width},${height}`,
            '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-component-update', '--disable-background-networking',
            '--disable-sync', '--mute-audio', '--hide-scrollbars',
            // the page is always the one in front, as on a real screen
            '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows',
            // a runner has no graphics card: 3D is drawn by the processor
            '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
            '--ignore-certificate-errors', // the kiosk makes its own certificate
            'about:blank',
        ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'], windowsHide: true });
        this.chrome.on('exit', (code) => { this.gone = this.gone || `its browser ended (code ${code})`; this.fail('the browser ended'); });
        this.chrome.on('error', (error) => { this.gone = this.gone || error.message; this.fail('the browser did not start'); });
        // the lab and its browser talk over two pipes of the process, so no port is opened for it
        const [, , , toChrome, fromChrome] = this.chrome.stdio;
        this.pipe = toChrome;
        for (const end of [toChrome, fromChrome]) end.on('error', () => { /* the browser ended: its exit says so */ });
        messages(fromChrome, (text) => this.heard(JSON.parse(text)));
        let first = null;
        for (let i = 0; i < 100 && !first; i++) {
            const { targetInfos } = await this.browser('Target.getTargets');
            first = targetInfos.find((t) => t.type === 'page') || (await sleep(200));
        }
        if (!first) throw new Error(`Chrome for ${this.name} opened no page`);
        const { targetId } = first;
        this.session = (await this.browser('Target.attachToTarget', { targetId, flatten: true })).sessionId;
        await this.send('Page.enable');
        await this.send('Inspector.enable');
        await this.countRequests();
        await this.send('Performance.enable');
        await this.send('Page.addScriptToEvaluateOnNewDocument', { source: `(${inPage})(${leak ? 'true' : 'false'}, ${Number(gapMs)});` });
        await this.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: scale, mobile: false });
        await this.send('Page.navigate', { url });
    }

    // only the count of requests is wanted. The browser keeps a line about each one until it is told to stop listening, so
    // every reading begins with a new list: the lab must not be the thing that grows
    async countRequests() {
        await this.send('Network.disable');
        await this.send('Network.enable', { maxTotalBufferSize: 1, maxResourceBufferSize: 1 });
    }

    heard(message) {
        if (message.id) {
            const wait = this.waiting.get(message.id);
            this.waiting.delete(message.id);
            if (typeof wait === 'function') wait(message);
            return;
        }
        const { method, params } = message;
        if (method === 'Network.requestWillBeSent') this.requests++;
        if (method === 'Network.loadingFailed' && !params.canceled) this.failed++;
        if (method === 'Page.frameNavigated' && !params.frame.parentId) this.loads++;
        if (method === 'Inspector.targetCrashed') this.gone = this.gone || 'the page crashed';
        if (method === 'HeapProfiler.addHeapSnapshotChunk' && this.chunks) fs.writeSync(this.chunks, params.chunk);
        if (method === 'Page.javascriptDialogOpening') this.send('Page.handleJavaScriptDialog', { accept: true }).catch(() => {});
    }

    fail(why) {
        for (const wait of this.waiting.values()) wait({ error: { message: why } });
        this.waiting.clear();
    }

    call(method, params, sessionId, waitMs = CALL_MS) {
        return new Promise((resolve, reject) => {
            if (!this.pipe || !this.pipe.writable) return reject(new Error(this.gone || 'no connection to the page'));
            const id = ++this.next;
            const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`${method} had no answer in ${waitMs / 1000} s`)); }, waitMs);
            this.waiting.set(id, (message) => {
                clearTimeout(timer);
                if (message.error) reject(new Error(`${method}: ${message.error.message}`)); else resolve(message.result);
            });
            this.pipe.write(`${JSON.stringify({ id, method, params, sessionId })}\0`);
        });
    }
    browser(method, params = {}) { return this.call(method, params); }
    send(method, params = {}, waitMs) { return this.call(method, params, this.session, waitMs); }

    async evaluate(expression) {
        const answer = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true, userGesture: true });
        if (answer.exceptionDetails) throw new Error((answer.exceptionDetails.exception && answer.exceptionDetails.exception.description) || 'page error');
        return answer.result.value;
    }
    // a function that runs in the page with these values: they travel beside the text of the function and never inside it
    async run(work, ...values) {
        const { result } = await this.send('Runtime.evaluate', { expression: 'globalThis', objectGroup: 'lab' });
        const answer = await this.send('Runtime.callFunctionOn', { objectId: result.objectId, functionDeclaration: String(work), arguments: values.map((value) => ({ value })), returnByValue: true, awaitPromise: true, userGesture: true });
        if (answer.exceptionDetails) throw new Error((answer.exceptionDetails.exception && answer.exceptionDetails.exception.description) || 'page error');
        return answer.result.value;
    }
    async until(expression, waitMs) {
        const end = Date.now() + waitMs;
        while (Date.now() < end) {
            try { if (await this.evaluate(expression)) return true; } catch { /* loading */ }
            await sleep(500);
        }
        return false;
    }

    // how many objects of these kinds are alive in the page itself, without its frames (a forced collection comes first)
    async living(names) {
        const out = {};
        for (const name of names) {
            const { result } = await this.send('Runtime.evaluate', { expression: `typeof ${name} === 'function' ? ${name}.prototype : null`, objectGroup: 'lab' });
            if (!result.objectId) { out[name] = 0; continue; }
            const { objects } = await this.send('Runtime.queryObjects', { prototypeObjectId: result.objectId, objectGroup: 'lab' });
            const { result: size } = await this.send('Runtime.callFunctionOn', { objectId: objects.objectId, functionDeclaration: 'function () { return this.length; }', returnByValue: true });
            out[name] = size.value;
        }
        await this.send('Runtime.releaseObjectGroup', { objectGroup: 'lab' });
        return out;
    }

    async reading() {
        if (this.gone) return { gone: this.gone };
        const out = { loads: this.loads, requests: this.requests, failedRequests: this.failed };
        await this.countRequests();
        await this.send('HeapProfiler.collectGarbage');
        const { metrics } = await this.send('Performance.getMetrics');
        const metric = (name) => (metrics.find((m) => m.name === name) || {}).value;
        out.heapMb = mb(metric('JSHeapUsedSize'));
        out.nodes = metric('Nodes');
        out.listeners = metric('JSEventListeners');
        out.documents = metric('Documents');
        out.scriptSeconds = Math.round(metric('ScriptDuration') * 10) / 10;
        out.layouts = metric('LayoutCount');
        Object.assign(out, await this.evaluate(`({ at: location.pathname + location.hash, started: Math.round(performance.timeOrigin), frames: __lab.frames, ...__lab.count(), elements: document.getElementsByTagName('*').length,
            inside: [...document.querySelectorAll('iframe')].map((f) => { try { return f.contentWindow.location.pathname; } catch { return 'closed to us'; } }).filter((at) => at !== 'blank'),
            signedIn: typeof sessionStorage === 'object' && !!sessionStorage.getItem('loggedUser') })`));
        const alive = await this.living(['HTMLCanvasElement', 'HTMLImageElement']);
        out.canvases = alive.HTMLCanvasElement;
        out.images = alive.HTMLImageElement;
        return out;
    }

    // the ids of the browser's processes by kind: { browser: [1], renderer: [2], GPU: [3], ... }, and their processor time
    async processes() {
        const { processInfo } = await this.browser('SystemInfo.getProcessInfo');
        const out = {};
        for (const p of processInfo) (out[p.type] = out[p.type] || []).push(p.id);
        this.cpuSeconds = Math.round(processInfo.reduce((n, p) => n + p.cpuTime, 0));
        return out;
    }

    async snapshot(file) {
        this.chunks = fs.openSync(file, 'w');
        try {
            await this.send('HeapProfiler.collectGarbage');
            await this.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false }, 180000);
        } finally { fs.closeSync(this.chunks); this.chunks = null; }
        return file;
    }

    // a press of the mouse on nothing, so an admin page is not signed out for being left alone
    stir() { return this.evaluate("document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))"); }

    async picture(file, waitMs = 60000) {
        const { frames, skipped } = await this.evaluate('__lab.draw = true, { frames: __lab.frames, skipped: __lab.skipped }');
        if (skipped) await this.until(`__lab.frames > ${frames} + 1`, waitMs);
        try {
            const { data } = await this.send('Page.captureScreenshot', { format: 'jpeg', quality: 60 }, waitMs);
            fs.writeFileSync(file, Buffer.from(data, 'base64'));
        } finally { await this.until('(__lab.draw = false, true)', 180000); }
    }

    async close() {
        const wasGone = this.gone;
        this.gone = this.gone || 'closed by the lab';
        try { await this.call('Browser.close', {}, undefined, 5000); } catch { /* it ends below */ }
        await sleep(500);
        if (this.chrome && this.chrome.exitCode === null) this.chrome.kill();
        for (let i = 0; i < 20; i++) {
            try { fs.rmSync(this.profile, { recursive: true, force: true }); break; } catch { await sleep(500); }
        }
        return wasGone;
    }
}

module.exports = { Page, inPage, messages, PROFILE_PREFIX };
// <Jun Kai end>
