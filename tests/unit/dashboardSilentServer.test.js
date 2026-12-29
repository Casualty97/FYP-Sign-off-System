// Owner: Role 3, Jun Kai.
// Unit tests for the Dashboard while the server gives no answer (frontend/admin/js/dashboardWidgets.js): the Kiosk and the
// System status card say "Not known" like the map of the Maintenance page, a request that hangs is given up, and the button in
// the header asks at the same moment. The real file runs here with a fake page.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const FILE = fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/dashboardWidgets.js'), 'utf8');
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
const GOOD = { 'server/status': { kiosk_running: true, kiosk: { open: true } }, 'test-db': { message: 'Database is working' }, 'admin/dashboard': { stats: { today: 3 } } };

// how: '' the server answers, 'lost' the request ends without an answer, 'hangs' it never ends by itself, or a status like 500.
// It can be one word for every address or an object with a word for a part of the address
function board() {
    const p = { how: '', drawn: [], header: 0, waits: [], limits: [], unlimited: [], asked: 0 };
    class Signal { constructor() { this.aborted = false; this.ends = []; } end() { this.aborted = true; this.ends.forEach((f) => f()); } }
    const context = vm.createContext({
        window: { matchMedia: () => ({ matches: true }) }, console: { error() {}, debug() {} }, setTimeout, performance, uiIcon: () => '', formatPlannedTime: String,
        escapeHtmlSafe: String, incidentAgoText: () => '', document: { createElement: () => ({ getContext: () => null }) }, refreshMaintenanceDot: (force) => { assert.equal(force, true); p.header += 1; },
        AbortSignal: Object.assign(function () {}, { timeout: (ms) => { const s = new Signal(); p.waits.push(ms); p.limits.push(s); return s; } }),
        fetch: (url, { signal }) => {
            p.asked += 1;
            const how = typeof p.how === 'string' || typeof p.how === 'number' ? p.how : p.how[Object.keys(p.how).find((k) => url.includes(k))] || '';
            if (how === 'lost') return Promise.reject(new TypeError('Failed to fetch'));
            if (!signal) p.unlimited.push(url);
            if (how === 'hangs') return new Promise((resolve, reject) => signal.ends.push(() => reject(new Error('timed out'))));
            // the head of the answer comes and the rest of it does not
            if (how === 'half') return Promise.resolve({ ok: true, status: 200, json: () => new Promise((resolve, reject) => signal.ends.push(() => reject(new Error('timed out')))) });
            if (how === 'cut') return Promise.resolve({ ok: true, status: 200, json: async () => { throw new TypeError('network error'); } });
            if (how === 'no JSON') return Promise.resolve({ ok: true, status: 200, json: async () => JSON.parse('<html>') });
            const body = GOOD[Object.keys(GOOD).find((k) => url.includes(k))];
            return Promise.resolve({ ok: !how, status: how || 200, json: async () => (how ? { success: false, error: 'x' } : { success: true, ...body }) });
        }
    });
    vm.runInContext(FILE + '\nthis.widgets = dashboardWidgets;', context);
    const widgets = p.widgets = context.widgets, NAMES = ['kiosk', 'database', 'stats'];
    widgets.onChange((name) => p.drawn.push(name));
    p.first = () => widgets.load(NAMES);
    // the refresh every 30 seconds; with again() the time limit of what still hangs is over too
    p.quiet = () => widgets.load(NAMES, true, true);
    p.again = async (how) => {
        p.how = how;
        const done = p.quiet();
        await new Promise((r) => setImmediate(r));
        p.limits.filter((s) => s.ends.length).forEach((s) => s.end());
        await done;
    };
    p.html = (type, size) => widgets.html({ type, size }, { w: 400, h: 200 }, 'Card');
    p.said = (type, size) => words(p.html(type, size)).replace(/^Card /, '');
    return p;
}
const NOT_KNOWN = /^Not known the server gave no answer, the kiosk was open at \d+:\d\d/;

test('the Kiosk card and the System status card are not known while the server gives no answer, and nothing on them is green', async () => {
    for (const how of ['lost', 'hangs', 'half']) {
        const p = board();
        await p.first();
        assert.match(p.said('kiosk', 'M'), /^Open the kiosk page is open Kiosk server Online Kiosk page Open$/);
        assert.match(p.said('status', 'M'), /^Both are working Kiosk server Online Database Connected$/);
        // it stays so in every later round, and it is told once
        for (let round = 0; round < 3; round++) {
            await p.again(how);
            for (const size of ['S', 'M']) {
                assert.match(p.said('kiosk', size), NOT_KNOWN, how);
                assert.match(p.html('kiosk', size), /at \d+:\d\d\u00a0[ap]m</, 'a time is never split over two lines');
                assert.equal(p.said('status', size), 'The server gave no answer Kiosk server Not known Database Not known', how);
                assert.doesNotMatch(p.html('kiosk', size) + p.html('status', size), /is-on|green|Online|Connected/, how);
            }
        }
        assert.deepEqual(p.drawn.filter((name) => name === 'kiosk').length, 2, how + ': the first answer and the silence');
        await p.again('');
        assert.match(p.said('kiosk', 'M'), /^Open the kiosk page is open/, how);
        assert.match(p.said('status', 'M'), /^Both are working/, how);
    }
});

test('a request that hangs is given up, so the old numbers of every card say from when they are and the next round asks again', async () => {
    const p = board();
    await p.first();
    const asked = p.asked;
    p.how = 'hangs';
    const hanging = p.quiet();
    p.quiet();
    assert.equal(p.asked, asked + 3, 'one request of each kind at a time');
    await new Promise((r) => setImmediate(r));
    p.limits.forEach((s) => s.end());
    assert.equal(await hanging, false);
    assert.match(p.html('today', 'M'), /The newest numbers could not be read">From \d/);
    await p.again('');
    assert.equal(p.asked, asked + 6);
    assert.doesNotMatch(p.html('today', 'M'), /From \d/);
    assert.deepEqual(p.unlimited, [], 'a request without a limit would hang for ever');
    // the state of the kiosk is given up as fast as on the Maintenance page
    assert.deepEqual([...new Set(p.waits)].sort((a, b) => a - b), [8000, 20000]);
});

test('the button in the header asks at once when the server stops to answer and when it answers again, and not in every round', async () => {
    const p = board();
    await p.first();
    assert.equal(p.header, 0);
    await p.again('lost');
    await p.again('lost');
    assert.equal(p.header, 1);
    await p.again('');
    await p.again('');
    assert.equal(p.header, 2);
});

test('an answer with an error is an answer: the card keeps its state with its time, and a later silence is still told', async () => {
    const p = board();
    await p.first();
    await p.again(500);
    assert.match(p.said('kiosk', 'M'), /^From \d+:\d\d.* Open the kiosk page is open/);
    assert.equal(p.header, 0);
    p.drawn.length = 0;
    await p.again('lost');
    assert.ok(p.drawn.includes('kiosk'), 'drawn again, because it says something else now');
    assert.match(p.said('kiosk', 'M'), NOT_KNOWN);
});

test('a first load that is answered with an error names no state either', async () => {
    const p = board();
    p.how = 500;
    await p.first();
    assert.equal(p.said('kiosk', 'M'), 'Not known the status could not be read');
});

test('one of the two parts that gives no answer is not known, and the other one keeps what it said', async () => {
    const p = board();
    await p.first();
    await p.again({ 'test-db': 'hangs' });
    assert.equal(p.said('status', 'M'), 'Something is not known Kiosk server Online Database Not known');
    assert.match(p.said('kiosk', 'M'), /^Open/);
});

test('a board whose first load gets no answer says "Not known" and names no old state', async () => {
    const p = board();
    p.how = 'lost';
    await p.first();
    assert.equal(p.said('kiosk', 'M'), 'Not known the server gave no answer');
    assert.equal(p.said('status', 'M'), 'The server gave no answer Kiosk server Not known Database Not known');
});
test('an answer that breaks off half way is none, and one that came whole and cannot be read is one', async () => {
    const p = board();
    await p.first();
    await p.again('cut');
    assert.match(p.said('kiosk', 'M'), NOT_KNOWN);
    assert.equal(p.said('status', 'M'), 'The server gave no answer Kiosk server Not known Database Not known');
    await p.again('');
    await p.again('no JSON');
    assert.match(p.said('kiosk', 'M'), /^From \d+:\d\d.* Open the kiosk page is open/);
});

test('Refresh in the silence forgets the state from before, so the card gives no time for it', async () => {
    const p = board();
    await p.first();
    p.how = 'lost';
    await p.widgets.load(['kiosk', 'database', 'stats'], true);
    assert.equal(p.said('kiosk', 'M'), 'Not known the server gave no answer');
    await p.quiet();
    assert.equal(p.said('kiosk', 'M'), 'Not known the server gave no answer');
    await p.again('');
    assert.match(p.said('kiosk', 'M'), /^Open the kiosk page is open/);
});
// <Jun Kai end>
