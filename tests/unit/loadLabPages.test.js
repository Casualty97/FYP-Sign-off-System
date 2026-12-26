// Owner: Role 3, Jun Kai.
// Unit tests for what the long run lab puts into each page (scripts/load-lab/pages.js inPage), in a made up window whose
// clock only moves when the test says so. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { inPage, messages } = require('../../scripts/load-lab/pages');

test('the messages of the browser arrive whole, however the pipe cuts them', () => {
    const sent = ['{"id":1}', '{"text":"\u4e2d\u6587"}', '', 'x'.repeat(5000)], bytes = Buffer.from(sent.map((one) => `${one}\0`).join(''));
    for (const size of [1, 3, 7, 4096, bytes.length]) {
        const pipe = new (require('node:events'))(), got = [];
        messages(pipe, (text) => got.push(text));
        for (let at = 0; at < bytes.length; at += size) pipe.emit('data', bytes.subarray(at, at + size));
        assert.deepEqual(got, sent, `cut every ${size} bytes`);
        pipe.emit('data', Buffer.from('{"half":'));
        assert.equal(got.length, sent.length, 'a message without its end waits');
    }
});

// a window with a clock, timers and 60 frames a second
function madeUpWindow(t) {
    let time = 0, last = 0;
    const jobs = new Map(), listeners = [];
    const add = (job) => { jobs.set(++last, job); return last; };
    const window = {
        performance: { now: () => time },
        setTimeout: (run, ms = 0, ...args) => add({ at: time + ms, run: () => run(...args) }),
        setInterval: (run, ms, ...args) => add({ at: time + ms, every: ms, run: () => run(...args) }),
        clearTimeout: (id) => jobs.delete(id), clearInterval: (id) => jobs.delete(id),
        requestAnimationFrame: (run) => add({ at: (Math.floor(time / 16) + 1) * 16, run: () => run(time) }),
        cancelAnimationFrame: (id) => jobs.delete(id),
        addEventListener: (type) => listeners.push(type),
    };
    const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
    globalThis.window = window;
    t.after(() => { if (had) Object.defineProperty(globalThis, 'window', had); else delete globalThis.window; });
    const go = (ms) => {
        const end = time + ms;
        for (;;) {
            const [id, job] = [...jobs].filter(([, j]) => j.at <= end).sort((a, b) => a[1].at - b[1].at || a[0] - b[0])[0] || [];
            if (!job) break;
            time = Math.max(time, job.at);
            if (job.every) job.at += job.every; else jobs.delete(id);
            job.run();
        }
        time = end;
    };
    return { window, listeners, go, waiting: () => jobs.size };
}

test('a page that draws itself gets ten frames a second, and each frame is counted once', (t) => {
    const { window, go } = madeUpWindow(t);
    inPage(false, 100);
    let drawn = 0, both = 0;
    const loop = () => { drawn++; window.requestAnimationFrame(loop); };
    window.requestAnimationFrame(loop);
    const second = () => { both++; window.requestAnimationFrame(second); };
    window.requestAnimationFrame(second);
    go(10000);
    assert.ok(drawn > 80 && drawn <= 101, `${drawn} frames in 10 seconds`);
    assert.equal(both, drawn, 'two loops of a page share the frames');
    assert.equal(window.__lab.frames, drawn);
});

test('a frame that the page takes back is never drawn, before and after the wait for its turn', (t) => {
    const { window, go, waiting } = madeUpWindow(t);
    inPage(false, 100);
    let drawn = 0;
    const draw = () => { drawn++; };
    window.cancelAnimationFrame(window.requestAnimationFrame(draw)); // the first one waits for the browser
    window.requestAnimationFrame(draw);
    go(20);
    assert.equal(drawn, 1);
    window.cancelAnimationFrame(window.requestAnimationFrame(draw)); // this one still waits for its turn
    const late = window.requestAnimationFrame(draw);
    go(90);
    window.cancelAnimationFrame(late); // its turn came, the browser has not drawn it yet
    go(1000);
    assert.equal(drawn, 1);
    assert.equal(waiting(), 0);
});

test('timers of the page are counted while they wait, and run as the page asked', (t) => {
    const { window, go } = madeUpWindow(t);
    inPage(false, 100);
    const seen = [];
    window.setTimeout((a, b) => seen.push(a + b), 50, 1, 2);
    const every = window.setInterval((word) => seen.push(word), 100, 'tick');
    const never = window.setTimeout(() => seen.push('never'), 60);
    window.clearInterval(never); // the browser lets either call stop either kind
    assert.deepEqual([window.__lab.timeouts.size, window.__lab.intervals.size], [1, 1]);
    go(250);
    assert.deepEqual(seen, [3, 'tick', 'tick']);
    window.clearTimeout(every);
    assert.deepEqual([window.__lab.timeouts.size, window.__lab.intervals.size], [0, 0]);
    go(500);
    assert.equal(seen.length, 3);
});

test('a 3D page draws only while the lab wants to see it, and each call it leaves out is counted', (t) => {
    const { window } = madeUpWindow(t);
    const drawn = [];
    window.WebGL2RenderingContext = class { drawElements(...args) { drawn.push([this.name, ...args]); } clear() { drawn.push('clear'); } };
    inPage(false, 100);
    const gl = Object.assign(new window.WebGL2RenderingContext(), { name: 'wall' });
    gl.drawElements(4, 3);
    gl.clear();
    window.__lab.draw = true;
    gl.drawElements(4, 6);
    window.__lab.draw = false;
    gl.drawElements(4, 9);
    assert.deepEqual(drawn, ['clear', ['wall', 4, 6]]);
    assert.equal(window.__lab.skipped, 2);
});

test('live connections, observers and 3D objects are counted while they are there, those of a frame too', (t) => {
    const { window } = madeUpWindow(t);
    const live = new Set();
    const had = globalThis.WeakRef;
    globalThis.WeakRef = class { constructor(object) { if (!object) throw new TypeError('no object'); this.object = object; live.add(object); } deref() { return live.has(this.object) ? this.object : undefined; } };
    t.after(() => { globalThis.WeakRef = had; });
    class Source { constructor(route) { this.route = route; } }
    const kinds = () => ({ EventSource: Source, ResizeObserver: class {}, WebGL2RenderingContext: class { createTexture() { return {}; } createBuffer() { return null; } } });
    Object.assign(window, kinds(), { length: 1 });
    window.top = window;
    const frame = { ...window, ...kinds(), length: 0 };
    inPage(false, 100);
    // a frame of the same address, and next to it one that is closed to us
    globalThis.window = frame;
    inPage(false, 100);
    globalThis.window = window;
    window[0] = frame;
    window.length = 2;
    Object.defineProperty(window, 1, { get() { throw new Error('closed'); } });

    const stream = new window.EventSource('/events');
    assert.ok(stream instanceof Source && stream.route === '/events');
    const inFrame = [new frame.EventSource('/own'), new frame.ResizeObserver(), new frame.WebGL2RenderingContext().createTexture()];
    new frame.WebGL2RenderingContext().createBuffer(); // the browser had no room for it
    frame.setInterval(() => {}, 1000);
    window.setTimeout(() => {}, 1000);
    assert.deepEqual(window.__lab.count(), { windows: 2, intervals: 1, timeouts: 1, skipped: 0, eventSources: 2, observers: 1, textures: 1, buffers: 0, programs: 0 });
    // the browser lets go of what nobody holds
    live.delete(stream);
    live.delete(inFrame[2]);
    const { eventSources, observers, textures } = window.__lab.count();
    assert.deepEqual({ eventSources, observers, textures }, { eventSources: 1, observers: 1, textures: 0 });
});

test('only the leak on purpose adds listeners, elements, observers and timers', (t) => {
    const after5Seconds = (leak) => {
        const { window, listeners, go } = madeUpWindow(t);
        const made = [];
        Object.assign(window, { document: { createElement: (tag) => { made.push(tag); return {}; } }, MutationObserver: class { observe() {} } });
        inPage(leak, 100);
        go(5000);
        const { observers, intervals } = window.__lab.count();
        return { listeners: listeners.length, elements: made.length, observers, intervals };
    };
    assert.deepEqual(after5Seconds(false), { listeners: 0, elements: 0, observers: 0, intervals: 0 });
    assert.deepEqual(after5Seconds(true), { listeners: 5, elements: 5, observers: 5, intervals: 5 });
});
// <Jun Kai end>
