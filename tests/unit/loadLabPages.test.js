// Owner: Role 3, Jun Kai.
// Unit tests for what the long run lab puts into each page (scripts/load-lab/pages.js inPage), in a made up window whose
// clock only moves when the test says so. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { inPage } = require('../../scripts/load-lab/pages');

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

test('only the leak on purpose adds listeners', (t) => {
    const clean = madeUpWindow(t);
    inPage(false, 100);
    clean.go(5000);
    assert.equal(clean.listeners.length, 0);
    const leaking = madeUpWindow(t);
    inPage(true, 100);
    leaking.go(5000);
    assert.equal(leaking.listeners.length, 5);
});
// <Jun Kai end>
