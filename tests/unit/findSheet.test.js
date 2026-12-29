// Owner: Role 3, Jun Kai.
// "Find a sign off" in the sheet of Maintenance and Diagnostics (frontend/admin/js/maintenanceFind.js): the search, the list,
// the pages, what it says when something could not be read, and the way to a journey and back. The real page scripts run
// here with a small stand in for the browser, whose timers and answers the test holds. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'America/New_York'; // the fields and the times are Singapore time, wherever the browser is
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const SCRIPTS = ['maintenanceVerdict', 'maintenancePlayback', 'signOffWords', 'signOffPast', 'maintenanceSubmissions', 'maintenanceSignOff', 'maintenanceFind'].map((name) => new vm.Script(fs.readFileSync(path.join(ROOT, 'frontend/admin/js', name + '.js'), 'utf8'), { filename: name + '.js' }));
const MIN = 60000, T = (h, m, s = 0) => Date.parse('2026-12-25T16:00:00Z') + (h * 3600 + m * 60 + s) * 1000, NOW = T(10, 50); // times of 26 Dec in Singapore
const iso = (ms) => new Date(ms).toISOString();
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/\u00a0/g, ' ').replace(/\s+/g, ' ').replace(/ ([.,])/g, '$1').trim();
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };

function browser() {
    const p = { asks: [], timers: [], hears: {}, went: [], hash: '#maintenance', now: NOW };
    const doc = p.document = { activeElement: null, visibilityState: 'visible', addEventListener() {} };
    // a button or a heading in the HTML that is drawn now
    const child = (home, tag, key) => ({
        home, dataset: { ...(/data-trace="([^"]*)"/.exec(tag) && { trace: /data-trace="([^"]*)"/.exec(tag)[1] }), ...(/data-rf="([^"]*)"/.exec(tag) && { rf: /data-rf="([^"]*)"/.exec(tag)[1] }), ...(/data-to="([^"]*)"/.exec(tag) && { to: /data-to="([^"]*)"/.exec(tag)[1] }) },
        key, value: '', validity: { badInput: false }, focus() { doc.activeElement = this; }, getAttribute: (name) => (tag.includes(` ${name}="true"`) ? 'true' : null),
        closest(list) {
            return list.split(', ').some((one) => {
                const [, inFound, name, value] = /^(#rf-found )?(?:\[data-(\w+)(?:="(.*)")?\]|.*)$/.exec(one);
                if (one === '.rf-find') return key.startsWith('input');
                if (one === '#mt-journey') return true;
                return !!name && name in this.dataset && (!value || this.dataset[name] === value) && (!inFound || home.id === 'rf-found');
            }) ? this : null;
        }
    });
    const part = (id) => {
        let html = '', kids = new Map();
        const own = (key, pattern) => { if (!kids.has(key)) { const tag = pattern.exec(html); kids.set(key, tag ? child(e, tag[0], key) : null); } return kids.get(key); };
        const e = {
            id, scrollTop: 0, dataset: {}, hidden: false, said: {}, inside: null, setAttribute: (k, v) => { e.said[k] = v; }, classList: { add() {}, remove() {}, toggle() {}, contains: () => false }, addEventListener() {}, focus() { doc.activeElement = e; },
            get innerHTML() { return html; },
            set innerHTML(v) {
                if (e.contains(doc.activeElement)) doc.activeElement = null; // as in the browser: what is gone cannot have the keyboard
                html = v; kids = new Map(); [e.inside, e.note] = ['rf-found', 'rf-note'].map((name) => (v.includes(`id="${name}"`) ? part(name) : null));
            },
            contains: (x) => !!x && ([...kids.values()].includes(x) || !!(e.inside && e.inside.contains(x))),
            querySelector(q) {
                const after = /^\[data-trace="(.*)"\] ~ \[data-trace\]$/.exec(q);
                if (after) { const next = html.split('data-trace="').slice(1).map((s) => s.split('"')[0]); return e.querySelector(`[data-trace="${next[next.indexOf(after[1]) + 1]}"]`); }
                const found = own(q, q === 'h4' ? /<h4[^>]*>/ : q === '.mt-x' ? /<button[^>]*class="mt-x"[^>]*>/ : new RegExp(`<button[^>]*${q.slice(1, -1)}[^>]*>`));
                return found || (e.inside ? e.inside.querySelector(q) : null);
            },
            querySelectorAll: () => [own('input day', /<input type="date"[^>]*>/), own('input time', /<input type="time"[^>]*>/)]
        };
        return e;
    };
    const heard = p.hears, inner = part('mt-journey-in'), say = part('mt-journey-say'), list = part('mt-sign-list'), openers = {};
    for (const id of ['mt-find', 'mt-sign-find']) openers[id] = { id, focus() { doc.activeElement = this; }, addEventListener(type, run) { this.run = run; } };
    const dialog = p.dialog = { open: false, classList: inner.classList, addEventListener: (type, run) => { (heard[type] ||= []).push(run); }, showModal() { this.open = true; }, close() { this.open = false; setImmediate(() => heard.close.forEach((run) => run())); }, getBoundingClientRect: () => ({ left: 0, right: 9, top: 0, bottom: 9 }) };
    Object.defineProperties(inner, { offsetWidth: { get: () => (dialog.open ? 500 : 0) }, clientWidth: { get: () => (dialog.open ? 485 : 0) }, style: { value: { setProperty(name, value) { this[name] = value; } } } });
    const ids = { 'mt-journey': dialog, 'mt-journey-in': inner, 'mt-journey-say': say, 'mt-sign-list': list, ...openers };
    doc.getElementById = (id) => (id === 'mt-journey-title' ? { textContent: words(/<h3 id="mt-journey-title">(.*?)<\/h3>/.exec(inner.innerHTML)[1]) } : id === 'rf-found' ? inner.inside : id === 'rf-note' ? inner.note : ids[id] || null);
    doc.querySelectorAll = (q) => (q === '#mt-journey-in .rf-find input' ? inner.querySelectorAll() : []);
    doc.querySelector = (q) => (q.startsWith('#mt-sign-list ') ? list.querySelector(q.slice(14)) : q === '#mt-journey .mt-x' ? inner.querySelector('.mt-x') : null);
    const ctx = vm.createContext({ maintenanceDependencies: require('../../backend/features/maintenance/dependencies'),
        console, document: doc, AbortController, URLSearchParams, CSS: { escape: String }, setInterval() {}, matchMedia: () => ({ matches: true }), Date: class extends Date { static now() { return p.now; } },
        setTimeout: (run, ms) => p.timers.push({ run, at: p.now + ms }), clearTimeout: (id) => { if (p.timers[id - 1]) p.timers[id - 1].run = null; },
        location: { pathname: '/admin', search: '' }, history: { state: null, replaceState(state, title, url) { this.state = state; p.hash = url.slice(url.indexOf('#')); }, back() { p.went.push('back'); } },
        sessionStorage: { getItem: () => 'staff' }, incidentsPageOpen: () => true, showPage: (name) => p.went.push(name), mtTwinCanReplay: () => true, mtTwinReplay: () => p.went.push('replay'), mtTwinRepaint() {},
        maintenanceTwinPlan: { usual: () => null, signoffs: () => [], stages: () => ({ seen: new Map(), plays: [] }) }, MI_DAY: 1440 * MIN, uiIcon: () => '', miEsc: (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), miMs: (v) => { const ms = Date.parse(v); return Number.isFinite(ms) ? ms : null; }, miClock: String, miStamp: String,
        incidentsFetch: (url, options) => new Promise((resolve, reject) => {
            if (url.includes('/usual')) return;
            options.signal.addEventListener('abort', () => reject(new Error('stopped')));
            const ask = { url: decodeURIComponent(url), cache: options.cache, ok: async (data) => { resolve({ success: true, ...data }); await settle(); }, not: async (status, message = 'Request failed') => { reject(Object.assign(new Error(message), status && { status })); await settle(); } };
            (/\/twin\/(find\?|emails-left$)/.test(url) ? p.asks : url.includes('/twin/around?') ? (p.around ||= []) : (p.journeys ||= [])).push(ask);
        })
    });
    SCRIPTS.forEach((script) => script.runInContext(ctx));
    p.ctx = ctx;
    p.run = (code) => vm.runInContext(code, ctx);
    p.inner = inner;
    p.found = () => words(inner.inside.innerHTML);
    p.html = () => inner.inside.innerHTML;
    p.say = () => say.textContent;
    p.note = () => words(inner.note.innerHTML);
    p.fields = () => inner.querySelectorAll();
    p.focused = () => { const a = doc.activeElement; return a && (a.id || a.dataset.trace || a.dataset.rf || a.key); };
    p.open = (id = 'mt-find') => { openers[id].run({ currentTarget: openers[id] }); return p.asks[0]; };
    p.press = async (q) => { const target = inner.querySelector(q); assert.ok(target, 'there is no ' + q); target.focus(); heard.click.forEach((run) => run({ target })); await settle(); };
    p.type = (day, time) => { const [d, t] = p.fields(); d.value = day; t.value = time; t.focus(); heard.input.forEach((run) => run({ target: t })); };
    p.enter = (target) => heard.focusin.forEach((run) => run({ target }));
    p.key = (key, target = p.fields()[1]) => heard.keydown.forEach((run) => run({ key, target }));
    p.escape = async () => { heard.cancel.forEach((run) => run({ preventDefault() {} })); await settle(); };
    p.pass = async (ms) => { p.now += ms; for (const timer of p.timers) if (timer.run && timer.at <= p.now) { const { run } = timer; timer.run = null; run(); } await settle(); };
    p.last = () => p.asks[p.asks.length - 1];
    return p;
}

const row = (id, at, more) => ({ id, feedback_id: id + 1000, server: 'main', outcome: 'saved', received_at: iso(at), line_ms: 1, gate_ms: 0, save_ms: 46, reply_ms: 5, email_state: 'sent', wall2d_ms: null, wall3d_ms: 6000, ...more });
const known = { recording: { known: true, holes: [] }, around: { closed: false, tablets: { online: 1, of: 2, named: true } }, kept_days: 30, off: false, email_try_ms: 150000 };
const near = (at, times, more) => ({ ...known, at: iso(NOW), from: at - 15 * MIN, to: Math.min(NOW, at + 15 * MIN), traces: times.map((t, i) => row(i + 1, t)), count: times.filter((t) => Math.abs(t - at) <= 15 * MIN).length, before: times.filter((t) => t < at)[0] ?? null, after: times.filter((t) => t >= at)[0] ?? null, ...more });
const list = (n, one) => Array.from({ length: n }, (_, i) => one(i));
const SAVING = 'A sign off is listed once it is saved. If the visitor has only just signed off, search again in a minute.';
async function searched(at, answer) { // the sheet, open, after a search for a time of 26 Dec
    const p = browser();
    await p.open().ok(near(NOW, [T(10, 40)]));
    const { day, time } = p.run(`soFields(${at})`);
    p.type(day, time);
    await p.pass(500);
    if (answer) await p.last().ok(answer);
    return p;
}

test('the newest ones and their days go by the clock of the server, also when the one of this PC is wrong', async () => {
    const p = browser();
    p.now = NOW - 3 * 1440 * MIN;
    await p.open().ok(near(NOW, [T(10, 40), T(-1, 0)], { recording: { known: true, holes: [{ from: T(10, 42), to: T(10, 46), why: 'database' }] } }));
    assert.match(p.found(), /^The newest sign offs Read at 10:50 am 10:42 am to 10:46 am: the database was away, so .* 10:40:00 am Saved .* 25 Dec 11:00:00 pm Saved /);
});

test('it opens with the newest sign offs, and closing it gives the keyboard back to the button', async () => {
    for (const button of ['mt-find', 'mt-sign-find']) {
        const p = browser(), first = p.open(button);
        assert.equal(first.url, '/api/admin/twin/find?at=now', 'by the clock of the server');
        assert.deepEqual([p.dialog.open, p.found(), p.inner.inside.said['aria-busy'], p.focused()], [true, 'Looking for sign offs…', 'true', 'input time']);
        assert.equal(p.inner.style['--rf-bar'], '15px');
        assert.match(words(p.inner.innerHTML), /^Recent feedback Find a sign off When did the visitor sign off, about\? No name is shown here\. When the visitor gives a name, search for it on the Feedback page\.$/);
        assert.deepEqual([p.fields()[0].value, p.fields()[1].value], ['2026-12-26', '']);
        assert.match(p.inner.innerHTML, /type="date"[^>]* min="2026-11-26">/);
        await first.ok(near(NOW, [T(10, 40), T(-1, 0)], { count: 1 }));
        assert.equal(p.found(), 'The newest sign offs Read at 10:50 am 10:40:00 am Saved Loaded by the wall, emailed 52 ms 25 Dec 11:00:00 pm Saved Loaded by the wall, emailed 52 ms ' + SAVING);
        assert.deepEqual([p.say(), p.inner.inside.said['aria-busy']], ['The newest sign offs. Read at 10:50 am', 'false']);
        await p.escape();
        assert.deepEqual([p.dialog.open, p.focused(), p.run('rf.find'), p.hash], [false, button, null, '#maintenance']);
        // the next time it starts from the beginning again, and an answer for the time before changes nothing
        p.open(button);
        assert.deepEqual([p.found(), p.fields()[1].value], ['Looking for sign offs…', '']);
        p.type('2026-12-25', '09:00');
        await p.escape();
        p.open(button);
        assert.deepEqual(p.fields().map((field) => field.value), ['2026-12-26', '']);
        await p.asks[1].ok(near(NOW, [T(10, 40)]));
        assert.deepEqual([p.found(), p.say()], ['Looking for sign offs…', '']);
    }
    const none = browser(), quiet = browser();
    await quiet.open().ok(near(NOW, []));
    assert.equal(quiet.found(), 'No sign off is recorded in the last 30 days ' + SAVING);
    await none.open().ok(near(NOW, [], { off: true }));
    assert.equal(none.found(), 'No sign off is recorded in the last 30 days The steps of new sign offs are not written down now, because that is switched off on the server. The feedback itself is still saved.');
});

test('a list that goes up to now says that a sign off that is still being saved is not in it', async () => {
    const said = async (answer) => (await searched(T(10, 30), answer)).found().endsWith(' ' + SAVING);
    assert.deepEqual([await said(near(T(10, 34), [T(10, 31)])), await said(near(T(10, 30), [T(10, 31)])), await said(near(T(10, 34), [T(10, 31)], { off: true }))], [true, false, false]);
});

test('a list with rows also says when new sign offs are not recorded', async () => {
    const OFF = ' The steps of new sign offs are not written down now, because that is switched off on the server. The feedback itself is still saved.', at = T(9, 0), p = await searched(at, near(at, [T(8, 50)], { off: true }));
    assert.ok(p.found().startsWith('Nearest to 9:00 am 1 within') && p.found().endsWith(OFF), p.found());
    p.run(`rfFindAsk('all', { from: ${T(8, 45)}, to: ${T(9, 15)} })`);
    await p.last().ok({ ...known, off: true, at: iso(NOW), from: T(8, 45), to: T(9, 15), count: 40, next: 'n20', traces: list(20, (i) => row(i + 1, T(8, 50) + i)) });
    assert.ok(p.found().endsWith('Show 20 more' + OFF), p.found());
    assert.ok(!(await searched(at, near(at, [T(8, 50)]))).found().includes(OFF));
});

test('a chosen time is asked half a second after the last change or at once with Enter, and only the newest question counts', async () => {
    const p = browser();
    await p.open().ok(near(NOW, [T(10, 40)]));
    p.type('2026-12-26', '');
    await p.pass(5000);
    assert.equal(p.asks.length, 1, 'half a time is no question');
    p.type('2026-12-26', '09:00');
    await p.pass(400);
    p.type('2026-12-26', '10:06');
    await p.pass(499);
    assert.equal(p.asks.length, 1);
    await p.pass(1);
    assert.deepEqual(p.asks.slice(1).map((a) => a.url), ['/api/admin/twin/find?at=' + T(10, 6)]);
    p.type('2026-12-26', '00:05');
    p.key('Tab');
    await p.pass(0);
    assert.equal(p.asks.length, 2, 'another key asks nothing at once');
    p.key('Enter');
    await p.pass(0);
    assert.equal(p.asks[2].url, '/api/admin/twin/find?at=' + T(0, 5));
    assert.match(p.found(), /^The newest sign offs/, 'the list that is there stays until the answer comes');
    await p.asks[2].ok(near(T(0, 5), [T(0, 4), T(0, -3)], { at: iso(NOW) }));
    await p.asks[1].ok(near(T(10, 6), [T(10, 6, 12)]));
    assert.equal(p.found(), 'Nearest to 12:05 am 2 within 15 minutes 12:04:00 am Saved Loaded by the wall, emailed 52 ms 25 Dec 11:57:00 pm Saved Loaded by the wall, emailed 52 ms');
    assert.deepEqual([p.focused(), p.fields()[1].value], ['input time', '00:05'], 'the keyboard and what was typed stay');
    // the sheet is closed before the wait ends: nothing is asked any more, and a late answer changes nothing
    p.type('2026-12-26', '08:00');
    await p.escape();
    await p.pass(500);
    assert.deepEqual([p.asks.length, p.dialog.open], [3, false]);
});

test('half a time says what to do, and the list under it keeps its rows, each with its day', async () => {
    const HALF = 'Choose the day and the whole time, with AM or PM.', opened = async () => {
        const p = browser();
        await p.open().ok(near(NOW, [T(10, 40)], { recording: { known: true, holes: [{ from: T(10, 42), to: T(10, 46), why: 'database' }] } }));
        return p;
    };
    const p = await opened(), was = p.found();
    p.type('2026-12-24', '');
    await p.pass(499);
    assert.deepEqual([p.note(), p.found()], ['', was]);
    await p.pass(1);
    assert.deepEqual([p.note(), p.say()], [HALF, HALF]);
    assert.match(p.found(), /^The newest sign offs Read at 10:50 am 26 Dec, 10:42 am to 26 Dec, 10:46 am: .* 26 Dec 10:40:00 am Saved /);
    p.type('2026-12-23', '');
    assert.equal(p.note(), HALF, 'it stays while the time is still not whole');
    p.type('2026-12-26', '10:30');
    assert.deepEqual([p.note(), p.found()], ['', was]);
    await p.pass(500);
    assert.equal(p.asks.length, 2, 'half a time is no question');
    // at once with Enter: only a time, or a part of it that the browser gives no value for
    for (const [day, time, bad, want] of [['', '10:30', false, HALF], ['2026-12-26', '', false, HALF], ['', '', true, HALF], ['', '', false, '']]) {
        const q = await opened();
        q.type(day, time);
        q.fields()[1].validity.badInput = bad;
        q.key('Enter');
        await q.pass(0);
        assert.deepEqual([q.note(), q.asks.length], [want, 1], day + time + bad);
    }
    // a button that chooses a time fills both fields
    const q = await searched(T(7, 30), near(T(7, 30), [], { before: T(7, 0) }));
    for (const wait of [0, 500]) {
        q.type('2026-12-26', '');
        await q.pass(wait);
        await q.press('[data-rf="near"]');
        await q.last().ok(near(T(7, 0), [], { before: T(6, 0) }));
        const asked = q.asks.length;
        await q.pass(500);
        assert.deepEqual([q.note(), q.asks.length], ['', asked], String(wait));
    }
    // a journey that is opened before the half second is over is not talked over
    const r = await opened();
    r.type('2026-12-24', '');
    await r.press('[data-trace="1"]');
    await r.pass(500);
    assert.notEqual(r.say(), HALF);
});

test('a time without AM or PM that is typed into the empty field is noticed by its keys, because its value does not change', async () => {
    const p = browser();
    await p.open().ok(near(NOW, [T(10, 40)]));
    const time = p.fields()[1], keyup = () => p.hears.keyup.forEach((run) => run({ target: time }));
    keyup();
    await p.pass(500);
    assert.deepEqual([p.note(), p.asks.length], ['', 1], 'a key in a field that is empty or whole says nothing');
    time.validity.badInput = true;
    keyup();
    await p.pass(500);
    assert.deepEqual([p.note(), p.asks.length], ['Choose the day and the whole time, with AM or PM.', 1]);
});

test('"search again" asks the same again and goes back to the top, where a new one comes', async () => {
    const p = await searched(T(10, 45), near(T(10, 45), [T(10, 40)])), asked = p.last().url, n = p.asks.length;
    p.inner.scrollTop = 300;
    await p.press('[data-rf="fresh"]');
    assert.deepEqual([p.asks.length, p.last().url, p.inner.scrollTop, p.focused()], [n + 1, asked, 0, 'h4']);
    assert.match(p.html(), /data-rf="fresh" aria-disabled="true">/);
    await p.last().ok(near(T(10, 45), [T(10, 46), T(10, 40)]));
    assert.match(p.found(), /^Nearest to 10:45 am 2 within 15 minutes 10:46:00 am /);
    assert.equal(p.focused(), 'h4');
    // also when nothing is recorded yet
    const none = browser();
    await none.open().ok(near(NOW, []));
    await none.press('[data-rf="fresh"]');
    await none.press('[data-rf="fresh"]');
    assert.deepEqual([none.asks.length, none.last().url], [2, '/api/admin/twin/find?at=now'], 'once while it is being read');
});

test('a button that is pressed again while its answer is on its way does not start the question over', async () => {
    const p = await searched(T(10, 30), near(T(10, 30), list(20, (i) => T(10, 30) + i * 1000), { count: 40 })), n = p.asks.length;
    await p.press('[data-rf="all"]');
    await p.press('[data-rf="all"]');
    assert.equal(p.asks.length, n + 1);
});

test('a button of the list never takes the place of a time that was typed', async () => {
    const at = T(10, 30), many = near(at, list(20, (i) => at + i * 1000), { count: 72 }), all = { ...many, next: 'n20' }, typed = '/api/admin/twin/find?at=' + T(9, 5);
    const start = { all: async () => searched(at, many), near: async () => searched(at, near(at, [], { before: T(7, 0) })), retry: async () => { const p = await searched(at); await p.last().not(500); return p; } };
    start.more = async () => { const p = await start.all(); await p.press('[data-rf="all"]'); await p.last().ok(all); return p; };
    for (const key of Object.keys(start)) {
        // it still waits: the button asks for it at once, and only once
        const p = await start[key](), before = p.asks.length, urls = () => p.asks.slice(before).map((a) => a.url);
        p.type('2026-12-26', '09:05');
        await p.pass(100);
        await p.press(`[data-rf="${key}"]`);
        await p.pass(0);
        assert.deepEqual([urls(), p.fields()[1].value], [[typed], '09:05'], key + ' while it waits');
        // it is out: another press asks nothing
        await p.press(`[data-rf="${key}"]`);
        await p.pass(500);
        assert.deepEqual(urls(), [typed], key + ' while it is asked');
        if (key === 'more') assert.match(p.html(), /data-rf="more">Show 20 more/, 'only the next page is read by that button');
        await p.last().ok(near(T(9, 5), [T(9, 4)]));
        assert.match(p.found(), /^Nearest to 9:05 am 1 within/, key);
    }
});

test('while a new answer is on its way the old one is dimmed, and after a second it says so', async () => {
    const LOOKING = 'Looking for sign offs…', busy = (p) => p.inner.inside.said['aria-busy'];
    const first = browser();
    first.open();
    await first.pass(1000);
    assert.deepEqual([first.found(), first.note()], [LOOKING, ''], 'said once');
    const states = { rows: async (p) => p.last().ok(near(T(10, 30), [T(10, 31)])), none: async (p) => p.last().ok(near(T(10, 30), [])), 'not yet': async (p) => p.last().not(400, 'This time has not come yet.'), 'not read': async (p) => p.last().not(500) };
    for (const [name, answer] of Object.entries(states)) {
        const p = await searched(T(10, 30));
        await answer(p);
        const was = p.found().replace(/ Try again$/, '');
        p.type('2026-12-26', '08:02');
        await p.pass(500);
        await p.pass(999);
        assert.deepEqual([busy(p), p.note()], ['true', ''], name);
        await p.pass(1);
        assert.deepEqual([busy(p), p.note(), p.found().startsWith(was)], ['true', LOOKING, true], name);
        await p.last().ok(near(T(8, 2), [T(8, 1)]));
        assert.deepEqual([busy(p), p.note()], ['false', ''], name);
    }
    const css = fs.readFileSync(path.join(ROOT, 'frontend/admin/admin.css'), 'utf8');
    assert.match(css, /\.rf-found\[aria-busy="true"\] > :not\(\.mt-soft\) \{ opacity: 0\.6; \}/, 'every answer, not only the rows');
    assert.match(css, /\.rf-note \{ min-height: 22px; /, 'the line has its place already, so nothing moves under the pointer');
});

test('"Show all" is there while some of the 30 minutes are not in the list', async () => {
    const at = T(10, 45), ahead = [...list(15, (i) => T(10, 31 + i)), ...list(12, (i) => T(10, 51, i * 10))].sort((a, b) => Math.abs(a - at) - Math.abs(b - at)).slice(0, 20), full = list(20, (i) => at - i * 1000), button = (p) => (/Show all[^.]*$/.exec(p.found().replace(' ' + SAVING, '')) || [''])[0];
    const inside = ahead.filter((t) => t <= NOW).length;
    assert.ok(inside < 15 && ahead.length === 20, 'the clock was set back: later ones take places in the list');
    const p = await searched(at, near(at, ahead, { count: 15 }));
    assert.match(p.found(), new RegExp(`^Nearest to 10:45 am ${inside} of the 15 within 15 minutes are shown`));
    assert.equal(button(p), 'Show all 15 from 10:30 am to 10:50 am');
    // the count could not be read: a list that is full may not be all of them
    for (const [times, count, want] of [[full, null, 'Show all from 10:30 am to 10:50 am'], [full.slice(1), null, ''], [full, 20, ''], [full, 21, 'Show all 21 from 10:30 am to 10:50 am']]) {
        const q = await searched(at, near(at, times, { count }));
        assert.equal(button(q), want, times.length + ' of ' + count);
        if (!want) continue;
        await q.press('[data-rf="all"]');
        assert.equal(q.last().url, `/api/admin/twin/find?from=${T(10, 30)}&to=${NOW}`);
    }
});

test('how many of them are shown is always said, up to 200 rows', async () => {
    const at = T(10, 30), step = (i) => at + (i % 2 ? -1 : 1) * Math.ceil(i / 2) * 1000;
    for (const [n, note, button] of [[1, '1 within 15 minutes'], [20, '20 within 15 minutes'], [21, '20 of the 21 within 15 minutes are shown', 'Show all 21 from 10:15 am to 10:45 am'], [2340, '20 of the 2,340 within 15 minutes are shown', 'Show all 2,340 from 10:15 am to 10:45 am']]) {
        const p = await searched(at, near(at, list(Math.min(n, 20), step), { count: n }));
        assert.ok(p.found().startsWith('Nearest to 10:30 am ' + note + ' 10:30:00 am'), p.found().slice(0, 90));
        assert.equal(/Show .*$/.exec(p.found())?.[0], button);
        assert.equal(p.html().split('data-trace=').length - 1, Math.min(n, 20));
    }
    const far = await searched(at, near(at, [T(10, 31), T(9, 0)]));
    assert.match(far.found(), /^Nearest to 10:30 am 1 within 15 minutes 10:31:00 am .* 9:00:00 am /);
    // all of the 30 minutes: 20 more with each click, and the keyboard stays on the button or goes to the first new row
    const all = async (n) => {
        const p = await searched(at, near(at, list(20, step), { count: n })), page = (from, more) => ({ at: iso(NOW), traces: list(Math.min(20, n - from), (i) => row(from + i + 1, T(10, 15) + (from + i) * 700)), next: from + 20 < n ? 'n' + (from + 20) : null, ...more });
        p.inner.scrollTop = 900; // the button is under the list
        await p.press('[data-rf="all"]');
        assert.equal(p.last().url, `/api/admin/twin/find?from=${T(10, 15)}&to=${T(10, 45)}`);
        await p.last().ok(page(0, { ...known, from: T(10, 15), to: T(10, 45), count: n }));
        assert.deepEqual([p.focused(), p.inner.scrollTop], ['h4', 0], 'another list begins at its top');
        const heads = [p.found().split(' 10:15:00 am')[0]];
        for (let from = 20; p.html().includes('data-rf="more"'); from += 20) {
            p.inner.scrollTop = 700;
            assert.ok(p.found().endsWith('Show ' + Math.min(20, n - from) + ' more'), p.found().slice(-40));
            await p.press('[data-rf="more"]');
            assert.match(p.html(), /data-rf="more" aria-disabled="true">Reading…/);
            assert.equal(p.last().url, `/api/admin/twin/find?from=${T(10, 15)}&to=${T(10, 45)}&after=n${from}`);
            const asked = p.asks.length;
            await p.press('[data-rf="more"]');
            assert.equal(p.asks.length, asked, 'a second click asks nothing');
            await p.last().ok(page(from));
            assert.deepEqual([p.focused(), p.inner.scrollTop], [p.html().includes('data-rf="more"') ? 'more' : String(from + 1), 700]);
            heads.push(p.found().split(' 10:15:00 am')[0]);
        }
        return [heads[0], heads[heads.length - 1], heads.length, /Only 200.*$/.exec(p.found())?.[0], p.say()];
    };
    const span = '10:15 am to 10:45 am ';
    assert.deepEqual(await all(21), [span + '20 of 21 are shown', span + '21 sign offs', 2, undefined, '10:15 am to 10:45 am. 21 sign offs']);
    assert.deepEqual(await all(200), [span + '20 of 200 are shown', span + '200 sign offs', 10, undefined, '10:15 am to 10:45 am. 200 sign offs']);
    for (const [n, text] of [[201, '201'], [2340, '2,340']]) assert.deepEqual(await all(n), [span + `20 of ${text} are shown`, span + `200 of ${text} are shown`, 10, 'Only 200 are listed at once. Choose a time above to see the ones around it.', `10:15 am to 10:45 am. 200 of ${text} are shown`]);
});

test('closing a journey goes back to the same place in the list, and a second Escape closes the sheet', async () => {
    const p = await searched(T(10, 30), near(T(10, 30), [], { traces: [row(1, T(10, 31)), row(2, T(10, 28), { email_state: 'queued', emailed_at: null }), row(3, T(10, 40))], count: 3 }));
    p.inner.scrollTop = 340;
    await p.press('[data-trace="2"]');
    assert.deepEqual([p.journeys[0].url, p.hash], ['/api/admin/twin/signoff?of=1002', '#signoff=1002']);
    await p.journeys[0].ok({ at: iso(NOW), trace: row(2, T(10, 28), { email_state: 'failed' }), now: null });
    assert.match(words(p.inner.innerHTML), /^Back to the list /);
    p.inner.scrollTop = 0;
    await p.escape();
    assert.deepEqual([p.dialog.open, p.hash, p.inner.scrollTop, p.focused(), p.fields()[1].value], [true, '#maintenance', 340, '2', '10:30']);
    assert.match(p.found(), /^Nearest to 10:30 am 3 within 15 minutes .* 10:28:00 am Saved Loaded by the wall, email failed /, 'with what was read meanwhile');
    for (const way of ['[data-rf="back"]', '[data-rf="close"]']) {
        await p.press('[data-trace="3"]');
        await p.press(way);
        assert.deepEqual([p.dialog.open, p.focused()], [true, '3']);
    }
    await p.journeys.at(-1).ok({ at: iso(NOW), trace: row(3, T(10, 40)), now: null });
    assert.match(p.found(), /^Nearest to 10:30 am/, 'an answer for a journey that was closed opens nothing');
    // its late save replaced the row meanwhile, so it has another number now
    await p.press('[data-trace="1"]');
    await p.journeys.at(-1).ok({ at: iso(NOW), trace: row(71, T(10, 31)), now: null });
    await p.escape();
    assert.equal(p.focused(), '71');
    // another list came while the journey was open: the keyboard goes to its top
    p.type('2026-12-26', '09:00');
    await p.pass(500);
    await p.press('[data-trace="2"]');
    await p.last().ok(near(T(9, 0), [T(9, 1)], { traces: [row(77, T(9, 1))] }));
    assert.match(words(p.inner.innerHTML), /^Back to the list /, 'the open journey stays');
    assert.equal(p.say(), '', 'and nothing is said about the list under it');
    await p.escape();
    assert.deepEqual([p.focused(), p.found().slice(0, 18), p.inner.scrollTop], ['h4', 'Nearest to 9:00 am', 0], 'another list begins at its top');
    await p.escape();
    assert.deepEqual([p.dialog.open, p.focused(), p.run('rf.find')], [false, 'mt-find', null]);
    // a journey that is opened from the card has no list to go back to
    p.run(`rf.traces.set('9', ${JSON.stringify(row(9, T(10, 40)))}); rfOpen('9')`);
    assert.match(words(p.inner.innerHTML), /^Feedback journey /);
    await p.escape();
    assert.equal(p.dialog.open, false);
    // the browser closed it on its own and has not said so yet, and the search is opened already
    p.run("rfOpen('9')");
    p.dialog.open = false;
    p.open();
    assert.match(words(p.inner.innerHTML), /^Recent feedback Find a sign off /);
});

test('an email that was sent again from the journey is told in its row, and one that went out later stays told', async () => {
    const failed = { email_state: 'failed', emailed_at: null }, at = T(10, 31);
    for (const [was, email, want] of [[failed, { key: 'later', ok: true, text: 'x' }, 'ok emailed later'], [failed, { key: 'failed', ok: false, text: 'x' }, 'person email failed'], [{ ...failed, emailed_at: iso(NOW) }, undefined, 'ok emailed later']]) {
        const p = await searched(T(10, 30), near(T(10, 30), [], { traces: [row(1, at, was)], count: 1 }));
        await p.press('[data-trace="1"]');
        await p.journeys[0].ok({ at: iso(NOW), trace: row(1, at, { email_state: 'failed' }), now: email ? { email } : null });
        await p.escape();
        assert.equal(/data-kind="(\w+)"/.exec(p.html())[1] + /Loaded by the wall,( \D*) \d/.exec(p.found())[1], want);
    }
});

test('the checks were missing for hours while visitors came: that is told once above the list', async () => {
    const times = list(20, (i) => T(10, 48) - i * 12 * MIN), holes = [...list(19, (i) => ({ from: times[i + 1], to: times[i] + (i === 4 ? 1000 : 0), why: 'nothing' })), { from: T(9, 1), to: T(9, 3), why: 'database' }].sort((a, b) => a.from - b.from), more = { recording: { known: true, holes } };
    const TOLD = (from, n) => `${n} stretches between ${from} and 10:48 am have no record, the longest of 13 min. The kiosk may have been off`, drawn = (p) => p.html().split('class="rf-foot rf-hole">').slice(1).map((s) => words(s.split('</p>')[0]).split(':').slice(0, 3).join(':'));
    const p = await searched(T(10, 48), near(T(10, 48), times, more));
    assert.ok(words(p.html().split('<div class="rf-list">')[0]).includes(TOLD('7:00 am', 19)), p.found().slice(0, 200));
    assert.deepEqual(drawn(p), ['10:36 am to 10:48 am', '9:48 am to 10:00 am', '9:01 am to 9:03 am'], 'the one beside the moment, the longest one, and the one with its own reason');
    assert.deepEqual([p.found().split('The kiosk may have been off').length - 1, words(p.html().replace(/<.p>/g, '|')).includes('9:48 am to 10:00 am: nothing was recorded.|'), p.found().includes('9:01 am to 9:03 am: the database was away, so')], [1, true, true], 'the reason is said once, and the other one keeps its own');
    // only what is shown counts: the pages after it are not there yet
    p.run(`rfFindAsk('all', { from: ${T(7, 0)}, to: ${NOW} })`);
    const early = [...times].reverse().slice(0, 4).map((t, i) => row(i + 1, t));
    await p.last().ok({ ...known, ...more, at: iso(NOW), from: T(7, 0), to: NOW, count: 20, next: 'n4', traces: early.slice(0, 3) });
    assert.deepEqual([p.found().includes('have no record'), drawn(p).length, p.found().split('nothing was recorded. The kiosk may have been off').length - 1], [false, 3, 3]);
    await p.press('[data-rf="more"]');
    await p.last().ok({ at: iso(NOW), next: 'n5', traces: early.slice(3) });
    assert.deepEqual([/[0-9]+ stretches .*? min/.exec(p.found())[0], drawn(p).length], ['4 stretches between 7:00 am and 7:48 am have no record, the longest of 12 min', 1]);
    // a whole stretch has no moment that was asked about
    p.run(`rfFindAsk('all', { from: ${T(7, 0)}, to: ${NOW} })`);
    await p.last().ok({ ...known, ...more, at: iso(NOW), from: T(7, 0), to: NOW, count: 20, next: null, traces: [...times].reverse().map((t, i) => row(i + 1, t)) });
    assert.deepEqual(drawn(p), ['9:01 am to 9:03 am', '9:48 am to 10:00 am']);
    p.run(`rfFindAsk('all', { from: ${T(7, 0)}, to: ${NOW} })`);
    await p.last().ok({ ...known, ...more, at: iso(NOW), from: T(7, 0), to: NOW, count: 20, next: 'n5', traces: early });
    p.type('2026-12-24', '');
    await p.pass(500);
    assert.ok(p.found().includes('4 stretches between 26 Dec, 7:00 am and 26 Dec, 7:48 am have'), 'half a time stands there, so it tells its day like the rows');
});

test('a stretch without a record around the chosen moment stands before every row', async () => {
    const p = await searched(T(10, 30), near(T(10, 30), [T(10, 31), T(10, 18)], { recording: { known: true, holes: [{ from: T(10, 20), to: T(10, 40), why: 'database' }] } }));
    assert.match(p.found(), / 10:20 am to 10:40 am: .* 10:31:00 am Saved .* 10:18:00 am Saved /);
});

test('small things: a page that is refused, an answer that is kept, Enter on a row, and a sheet that opens again at once', async () => {
    const p = await searched(T(10, 30), near(T(10, 30), [T(10, 31)]));
    assert.deepEqual(p.asks.map((ask) => ask.cache), ['no-store', 'no-store'], 'never an old answer of the browser');
    p.type('2026-12-26', '09:00');
    p.key('Enter', p.inner.querySelector('[data-trace="1"]'));
    await p.pass(0);
    assert.equal(p.asks.length, 2, 'Enter on a row opens that row, the typed time waits');
    p.run(`rfFindAsk('all', { from: ${T(10, 15)}, to: ${T(10, 45)} })`);
    await p.last().ok({ ...near(T(10, 30), list(20, (i) => T(10, 16, i))), count: 21, next: 'x' });
    await p.press('[data-rf="more"]');
    await p.last().not(400, 'This page is not there.');
    assert.match(p.found(), / The next ones could not be read\. This page is not there\. Try again$/);
    // the browser tells that the sheet closed only later, and it is open again by then
    p.run("rfAloud('of before'); rfLeave()");
    p.open();
    assert.equal(p.say(), '', 'what was said before does not stay');
    await settle();
    await p.last().ok(near(NOW, [T(10, 40)]));
    await p.escape();
    assert.deepEqual([p.dialog.open, p.focused()], [false, 'mt-find'], 'the keyboard goes back to the button');
});

test('a sheet that stays open over midnight lets the new day be chosen', async () => {
    const p = browser(), enter = () => p.fields().map((field) => { p.enter(field); return field.max; });
    await p.open().ok(near(NOW, [T(10, 40)]));
    assert.deepEqual(enter(), ['2026-12-26', undefined], 'the time has no last day');
    p.now = T(24, 5);
    assert.deepEqual(enter(), ['2026-12-27', undefined]);
});

test('the two parts of a journey from the list: the way back works before and after they came, and the next journey asks for its own', async () => {
    const p = await searched(T(10, 30), near(T(10, 30), [T(10, 31), T(10, 28)])), at = T(10, 28) + 52;
    const open = async () => { await p.press('[data-trace="2"]'); await p.journeys.at(-1).ok({ at: iso(NOW), trace: row(2, T(10, 28)), now: null }); };
    const parts = { success: true, at: NOW, id: 2, moment: { at, kind: 'answered' }, data: { from: at - 75 * MIN, to: at + 60 * MIN, health: [], walks: [], snaps: [], incidents: [], oldest: { database: 0, kiosk: 0, walk: 0, snap: 0 }, starts: {} } };
    const html = () => p.inner.innerHTML.replace(/\s/g, ' ') + (p.inner.inside ? p.html() : '');
    p.inner.scrollTop = 340;
    await open();
    assert.deepEqual(p.around.map((a) => a.url), ['/api/admin/twin/around?of=1002']);
    await p.press('[data-rf="back"]');
    const list = html();
    p.inner.scrollTop = 200;
    await p.around[0].ok(parts); // it comes when the list is there again
    assert.deepEqual([html() === list, p.inner.scrollTop, p.focused(), p.say()], [true, 200, '2', '']);
    await open();
    assert.ok(!html().includes('Known at'), 'the answer of the one before is not used again');
    await p.around[1].ok(parts);
    assert.match(html(), /<summary data-rf="part-then">Known at 9:28 pm\b/, 'on the clock of this browser, as the whole journey');
    assert.deepEqual([p.around.length, p.focused()], [2, 'back']);
    await p.press('[data-rf="back"]');
    assert.deepEqual([html().includes('Known at'), p.focused(), p.inner.scrollTop], [false, '2', 200]);
});

test('a journey from the list begins at its top with the way back, and its title is said once it is there', async () => {
    const opened = async (card) => {
        const p = await searched(T(10, 30), near(T(10, 30), [T(10, 31), T(10, 28)]));
        if (card) p.run(`rf.traces.set('2', ${JSON.stringify(row(2, T(10, 28)))})`);
        p.inner.scrollTop = 340;
        await p.press('[data-trace="2"]');
        assert.deepEqual([p.focused(), p.inner.scrollTop, p.say()], ['back', 0, ''], 'not said before the answer is there');
        return p;
    };
    for (const card of [false, true]) {
        const p = await opened(card), answer = { at: iso(NOW), trace: row(2, T(10, 28)), now: { email: { key: 'sent', ok: true, text: 'x' } } };
        p.inner.scrollTop = 90;
        await p.journeys[0].ok(answer);
        assert.deepEqual([p.focused(), p.inner.scrollTop, p.say()], ['back', 90, card ? p.say() : 'Saved']);
        assert.match(p.say(), /^Saved/);
        // the parts about that time come later, or before the title
        const title = p.say();
        await p.around[0].not(500);
        assert.equal(p.say(), title + ' What is saved about the time around this sign off could not be read.');
        // only once: what is said later is not talked over
        p.run("rfAloud('The mail server took it.'); rfPaintSheet(); rfAsk('1002', 'quiet')");
        await p.journeys[1].ok(answer);
        assert.equal(p.say(), 'The mail server took it.');
        await p.press('[data-rf="back"]');
        assert.deepEqual([p.focused(), p.inner.scrollTop, p.say()], ['2', 340, '']);
    }
    const early = await opened(true), late = { at: iso(NOW), trace: row(2, T(10, 28)), now: null };
    await early.around[0].not(500);
    await early.journeys[0].ok(late);
    assert.match(early.say(), /^What is saved about the time around this sign off could not be read\. Saved, but/, 'neither is lost');
    const lost = await opened(false);
    await lost.journeys[0].not(500);
    assert.deepEqual([lost.focused(), lost.say()], ['back', 'This sign off could not be read']);
    await lost.press('[data-rf="again"]');
    await lost.journeys[1].ok({ at: iso(NOW), trace: row(2, T(10, 28)), now: null });
    assert.match(lost.say(), /^Saved, but its leaf and its email could not be read/, 'and what another try found');
    // a journey from the card has no list, so the sheet reads its title when it opens
    const card = browser();
    card.run(`rf.traces.set('9', ${JSON.stringify(row(9, T(10, 40)))}); rfOpen('9')`);
    await card.journeys[0].ok({ at: iso(NOW), trace: row(9, T(10, 40)), now: null });
    assert.equal(card.say(), '');
});

test('an older copy of the card never takes the place of a row of the list', async () => {
    const p = browser(), then = row(1, T(10, 45), { email_state: 'queued', wall3d_ms: null });
    p.run(`rf.traces.set('1', ${JSON.stringify(then)})`);
    await p.open().ok(near(NOW, [], { traces: [row(1, T(10, 45), { emailed_at: null })] }));
    const was = p.found();
    for (const read of [() => {}, () => p.journeys.at(-1).not(500)]) {
        await p.press('[data-trace="1"]');
        await read();
        await p.escape();
        assert.deepEqual([p.found(), p.focused()], [was, '1']);
    }
    // what the server answers does
    await p.press('[data-trace="1"]');
    await p.journeys.at(-1).ok({ at: iso(NOW), trace: row(1, T(10, 45), { email_state: 'failed' }), now: null });
    await p.escape();
    assert.match(p.found(), / 10:45:00 am Saved Loaded by the wall, email failed /);
});

test('a link to a sign off that is opened meanwhile ends the search', async () => {
    // before the first list is there, with a time that waits
    const p = browser();
    p.open();
    p.type('2026-12-26', '09:00');
    // from a list in which a row was opened and closed before: the journey of the link never comes into that list
    const q = await searched(T(10, 30), near(T(10, 30), [T(10, 31)]));
    await q.press('[data-trace="1"]');
    await q.escape();
    for (const s of [p, q]) {
        const asked = s.asks.length;
        s.run("openSignOff('1005', false)");
        await s.journeys.at(-1).ok({ at: iso(NOW), trace: row(5, T(6, 15)), now: null });
        await s.pass(500);
        await s.asks[0].ok(near(NOW, [T(10, 40)]));
        assert.match(words(s.inner.innerHTML), /^Feedback journey /, 'there is no list to go back to');
        assert.deepEqual([s.asks.length, s.run('rf.find'), s.hash], [asked, null, '#signoff=1005']);
        await s.escape();
        assert.deepEqual([s.dialog.open, s.hash], [false, '#maintenance']);
    }
});

test('closing the search stays on the page, also when a journey was opened from another page before', async () => {
    const p = browser();
    p.ctx.history.state = { signOffAway: true }; // the sidebar keeps it in the address
    await p.open().ok(near(NOW, [T(10, 40)]));
    await p.escape();
    assert.deepEqual([p.dialog.open, p.went, p.hash, p.focused()], [false, [], '#maintenance', 'mt-find']);
});

test('a feedback number that was used again opens neither of its two journeys', async () => {
    const old = row(5, T(9, 0), { feedback_id: 12, committed_at: iso(T(9, 0, 1)) }), fresh = row(5, T(10, 48), { feedback_id: 12 }), sheet = (p) => words(p.inner.innerHTML), ONLY = { trace: null, saved_at: iso(T(9, 0, 3) + 1) };
    const pressed = async (card, was = old) => {
        const p = browser();
        await p.open().ok(near(NOW, [], { traces: [was], count: 0 }));
        if (card) p.run(`rf.traces.set('5', ${JSON.stringify(card)})`);
        await p.press('[data-trace="5"]');
        assert.equal(p.journeys.at(-1).url, '/api/admin/twin/signoff?of=12');
        assert.ok(!sheet(p).includes(fresh.received_at));
        return p;
    }, answer = (p, more) => p.journeys.at(-1).ok({ at: iso(NOW), kept_days: 30, now: null, ...more });
    for (const [name, card, more] of [['the card has the new one already', fresh, { trace: fresh }], ['the row was written again', null, { trace: fresh }], ['the card had the old one', old, { trace: fresh }], ['only the record is another one', null, ONLY], ['the same, with the row in the card', old, ONLY]]) {
        const p = await pressed(card);
        await answer(p, more);
        assert.equal(sheet(p), 'Back to the list This number now belongs to another sign off The sign off of ' + old.received_at + ' had feedback number 12. The numbers started again since then, so its journey can no longer be opened.', name);
        await p.escape();
        assert.deepEqual([p.focused(), / 9:00:00 am Saved /.test(p.found())], ['5', true], name);
    }
    // its own journey opens, and one that is gone meanwhile is not told as another one
    const own = await pressed(null);
    await answer(own, { trace: old });
    assert.match(sheet(own), /How long each step took/);
    for (const was of [old, { ...old, committed_at: null }]) {
        const gone = await pressed(null, was);
        await answer(gone, { trace: null, saved_at: iso(T(9, 0, 3)) });
        assert.match(sheet(gone), /No journey of this sign off is found/);
    }
    // another try still knows which row was pressed
    const again = await pressed(null);
    await again.journeys.at(-1).not(500);
    await again.press('[data-rf="again"]');
    await answer(again, { trace: fresh });
    assert.match(sheet(again), /now belongs to another sign off/);
    // the list of the card brings the other one while this journey is open
    const open = await pressed(old);
    open.run(`rf.traces.set('5', ${JSON.stringify(fresh)}); rfPaintSheet()`);
    assert.ok(sheet(open).includes(old.received_at) && !sheet(open).includes(fresh.received_at));
});

test('a replay, and a link to another page, leave the sheet and the list behind', async () => {
    const p = await searched(T(10, 30), near(T(10, 30), [T(10, 31)]));
    await p.press('[data-trace="1"]');
    await p.journeys[0].ok({ at: iso(NOW), trace: row(1, T(10, 31)), now: null });
    await p.press('[data-rf="replay"]');
    assert.deepEqual([p.dialog.open, p.went, p.run('rf.find')], [false, ['replay'], null]);
    p.open();
    await p.press('[data-rf="go"]');
    assert.deepEqual([p.dialog.open, p.went, p.run('rf.find')], [false, ['replay', 'feedback-data'], null]);
    assert.notEqual(p.focused(), 'mt-find', 'the keyboard is not taken back to the page that was left');
});

test('what could not be read is said, with another try where one can help', async () => {
    const p = browser(), first = p.open();
    await first.not(0);
    assert.equal(p.found(), 'The sign offs could not be read The server did not answer. Try again');
    await p.press('[data-rf="retry"]');
    assert.deepEqual([p.found(), p.focused(), p.last().url], ['The sign offs could not be read The server did not answer. Reading again…', 'retry', first.url]);
    await p.pass(12000);
    assert.equal(p.found(), 'The sign offs could not be read The server did not answer. Try again', 'after 12 seconds the page waits no longer');
    await p.press('[data-rf="retry"]');
    await p.last().not(500);
    assert.equal(p.found(), 'The sign offs could not be read The server could not read them from the database. Try again');
    await p.press('[data-rf="retry"]');
    await p.last().ok(near(NOW, [T(10, 40)]));
    assert.deepEqual([p.found().slice(0, 20), p.focused()], ['The newest sign offs', 'h4']);
    p.type('2026-12-26', '09:00');
    await p.pass(500);
    await p.last().not(500);
    await p.press('[data-rf="retry"]');
    assert.equal(p.last().url, '/api/admin/twin/find?at=' + T(9, 0), 'the same question again');
    p.type('2026-12-27', '10:00');
    await p.pass(500);
    await p.last().not(400, 'This time has not come yet.');
    assert.deepEqual([p.found(), p.say()], ['This time has not come yet.', 'This time has not come yet.'], 'another try cannot help');
    // the next page fails: the rows stay
    const some = { ...known, at: iso(NOW), from: T(10, 15), to: T(10, 45), count: 40, next: 'n20', traces: list(20, (i) => row(i + 1, T(10, 15) + i)) };
    p.run(`rfFindAsk('all', { from: ${T(10, 15)}, to: ${T(10, 45)} })`);
    await p.last().ok(some);
    await p.press('[data-rf="more"]');
    await p.last().not(500);
    assert.match(p.found(), /^10:15 am to 10:45 am 20 of 40 are shown .* The next ones could not be read\. The server could not read them from the database\. Try again$/);
    assert.deepEqual([p.html().split('data-trace=').length - 1, p.focused()], [20, 'more']);
    await p.press('[data-rf="more"]');
    await p.last().ok({ at: iso(NOW), traces: list(20, (i) => row(i + 21, T(10, 16) + i)), next: 'n40' });
    assert.match(p.found(), /^10:15 am to 10:45 am 40 sign offs .* Show 20 more$/);
    assert.doesNotMatch(p.found(), /could not be read/);
    // an answer without a list, for the first question and for the next page
    const half = browser(), BROKE = 'The answer of the server broke off. Try again';
    await half.open().ok({ ...near(NOW, []), traces: undefined });
    assert.deepEqual([half.found(), half.inner.inside.said['aria-busy']], ['The sign offs could not be read ' + BROKE, 'false']);
    half.run(`rfFindAsk('all', { from: ${T(10, 15)}, to: ${T(10, 45)} })`);
    await half.last().ok(some);
    await half.press('[data-rf="more"]');
    await half.last().ok({ at: iso(NOW), next: null });
    assert.ok(half.found().endsWith('The next ones could not be read. ' + BROKE), half.found().slice(-120));
    // it comes while a journey is open: the way back is there
    half.type('2026-12-26', '09:00');
    await half.pass(500);
    await half.press('[data-trace="1"]');
    await half.last().ok({ at: iso(NOW) });
    await half.journeys[0].ok({ at: iso(NOW), trace: some.traces.find((t) => String(t.id) === '1'), now: null });
    await half.escape();
    assert.deepEqual([half.found(), half.focused()], ['The sign offs could not be read ' + BROKE, 'h4']);
    // the count or the rounds could not be read, or are not kept any more
    const no = 'Whether the kiosk was recording at that time ';
    for (const [more, head, foot] of [[{ count: null }, 'How many there were could not be counted', /52 ms$/], [{ recording: null }, '1 within 15 minutes', new RegExp(no + 'could not be read just now\\.$')], [{ recording: { known: false, holes: [] } }, '1 within 15 minutes', new RegExp(no + 'is not known\\.$')]]) {
        const q = await searched(T(10, 30), near(T(10, 30), [T(10, 31)], more));
        assert.ok(q.found().startsWith('Nearest to 10:30 am ' + head + ' 10:31:00 am'), q.found());
        assert.match(q.found(), foot);
    }
    const uncounted = await searched(T(10, 30), near(T(10, 30), [T(10, 31)]));
    uncounted.run(`rfFindAsk('all', { from: ${T(10, 15)}, to: ${T(10, 45)} })`);
    await uncounted.last().ok({ ...some, count: null });
    assert.match(uncounted.found(), /^10:15 am to 10:45 am 20 are shown /);
});

test('a time without a sign off: what is known about it, and the way to the nearest one', async () => {
    const hole = { recording: { known: true, holes: [{ from: T(7, 10), to: T(7, 52), why: 'database' }] } };
    const p = await searched(T(7, 30), near(T(7, 30), [T(7, 55, 20), T(7, 2)], hole));
    assert.equal(p.found(), 'No sign off is recorded between 7:15 am and 7:45 am The nearest ones came at 7:02 am and at 7:55 am. 7:10 am to 7:52 am: the database was away, so a form sent then may have left no record. Look for the name on the Feedback page first. If it is not there, ask the visitor to sign off again. Show 7:55 am');
    assert.equal(p.html().includes('data-trace'), false);
    await p.press('[data-rf="near"]');
    assert.deepEqual([p.last().url, p.fields()[0].value, p.fields()[1].value], ['/api/admin/twin/find?at=' + T(7, 55, 20), '2026-12-26', '07:55']);
    await p.last().ok(near(T(7, 55, 20), [T(7, 55, 20)]));
    assert.match(p.found(), /^Nearest to 7:55 am 1 within 15 minutes 7:55:20 am /);
    const button = async (more) => /Show .*$/.exec((await searched(T(7, 30), near(T(7, 30), [], more))).found())?.[0];
    assert.deepEqual([await button({ before: T(7, 10), after: T(7, 55) }), await button({ before: T(-6, 0) }), await button({ after: T(9, 12) }), await button({})], ['Show 7:10 am', 'Show 25 Dec, 6:00 pm', 'Show 9:12 am', undefined]);
    // the edge of the 15 minutes belongs to them
    for (const [at, from] of [[T(7, 45), 'Nearest'], [T(7, 15), 'Nearest'], [T(7, 45) + 1, 'No sign'], [T(7, 15) - 1, 'No sign']]) assert.ok((await searched(T(7, 30), near(T(7, 30), [at]))).found().startsWith(from), iso(at));
    p.run(`rfFindAsk('all', { from: ${T(7, 15)}, to: ${T(7, 45)} })`);
    await p.last().ok({ ...known, at: iso(NOW), from: T(7, 15), to: T(7, 45), count: 0, traces: [], next: null });
    assert.match(p.found(), /^No sign off is recorded between 7:15 am and 7:45 am A form leaves no record when .* its steps was off\. Look for the name .* sign off again\.$/);
});

test('a time is only too old when the moment that was chosen is, and not the 15 minutes before it', async () => {
    const old = NOW - 30 * 1440 * MIN, says = async (at) => (await searched(at, near(at, []))).found().split(' The steps of')[0];
    assert.deepEqual([await says(old), await says(old - MIN)], ['No sign off is recorded between 26 Nov, 10:35 am and 11:05 am', 'This time is more than 30 days ago']);
});

test('a stretch without a record stands between the rows, at its place', async () => {
    const holes = [{ from: T(9, 50), to: T(10, 5), why: 'nothing' }, { from: T(10, 34), to: T(10, 36), why: 'database' }, { from: T(10, 45), to: NOW, why: 'restart' }], more = { recording: { known: true, holes } };
    const order = (p) => p.html().match(/data-trace="\d+"|rf-hole">[^:]*:\d+\s[ap]m to/g).map((s) => s.replace(/^data-trace="|"$|^rf-hole">/g, ''));
    const p = await searched(T(10, 30), near(T(10, 30), [T(10, 31), T(10, 20), T(10, 44), T(9, 40)], more));
    assert.deepEqual(order(p), ['1', '10:34\u00a0am to', '2', '3', '10:45\u00a0am to', '9:50\u00a0am to', '4']);
    // in the order of the day, and none behind the last row while there are more
    const all = (next) => ({ ...known, ...more, at: iso(NOW), from: T(9, 30), to: NOW, count: 9, next, traces: [T(9, 40), T(10, 20), T(10, 31)].map((t, i) => row(i + 1, t)) });
    for (const [next, want] of [['n3', ['1', '9:50\u00a0am to', '2', '3']], [null, ['1', '9:50\u00a0am to', '2', '3', '10:34\u00a0am to', '10:45\u00a0am to']]]) {
        p.run(`rfFindAsk('all', { from: ${T(9, 30)}, to: ${NOW} })`);
        await p.last().ok(all(next));
        assert.deepEqual(order(p), want);
    }
    // a gap that was cut at a sign off stands behind it, seen from the moment that was chosen
    const cut = { recording: { known: true, holes: [[T(10, 0), T(10, 20)], [T(10, 31), T(10, 44)]].map(([from, to]) => ({ from, to, why: 'nothing' })) } };
    assert.deepEqual(order(await searched(T(10, 30), near(T(10, 30), [T(10, 31), T(10, 20), T(10, 44)], cut))), ['1', '10:31\u00a0am to', '2', '10:00\u00a0am to', '3']);
});

test('a row whose late save comes with the next page is there once', async () => {
    const p = browser(), gone = { outcome: 'client_gone', feedback_id: null, email_state: null, wall3d_ms: null };
    await p.open().ok(near(NOW, [T(10, 40)]));
    p.run(`rfFindAsk('all', { from: ${T(10, 0)}, to: ${NOW} })`);
    await p.last().ok({ ...known, at: iso(NOW), from: T(10, 0), to: NOW, count: 6, next: 'n5', traces: [row(1, T(10, 5), gone), row(2, T(10, 6), gone), row(3, T(10, 6), { ...gone, server: 'kiosk' }), row(4, T(10, 6)), row(5, T(10, 7), gone)] });
    await p.press('[data-rf="more"]');
    await p.last().ok({ at: iso(NOW), next: null, traces: [row(9, T(10, 6), { outcome: 'saved_late' }), row(10, T(10, 7))] });
    assert.deepEqual(p.html().match(/data-trace="\d+"/g).map((s) => s.slice(12, -1)), ['1', '3', '4', '9', '5', '10'], 'another sign off of the same moment stays');
    // the last row of the page was opened, and its late save took its place in the list already
    p.run(`rfFindAsk('all', { from: ${T(10, 0)}, to: ${NOW} })`);
    await p.last().ok({ ...known, at: iso(NOW), from: T(10, 0), to: NOW, count: 3, next: 'n2', traces: [row(1, T(10, 5)), row(2, T(10, 6), gone)] });
    await p.press('[data-trace="2"]');
    await p.journeys.at(-1).ok({ at: iso(NOW), trace: row(9, T(10, 6), { outcome: 'saved_late' }), now: null });
    await p.escape();
    await p.press('[data-rf="more"]');
    await p.last().ok({ at: iso(NOW), next: null, traces: [row(9, T(10, 6), { outcome: 'saved_late' }), row(10, T(10, 7))] });
    assert.deepEqual(p.html().match(/data-trace="\d+"/g).map((s) => s.slice(12, -1)), ['1', '9', '10']);
    assert.match(p.found(), /^10:00 am to 10:50 am 3 sign offs /);
});

test('a row is amber once the try of its email must be over by the clock of the server', async () => {
    const kinds = async (ago) => { const p = await searched(T(10, 30), near(T(10, 30), [], { traces: [row(1, T(10, 40), { email_state: 'queued', committed_at: iso(NOW - ago) })], count: 1 })); return /data-kind="(\w+)"/.exec(p.html())[1]; };
    assert.deepEqual([await kinds(149999), await kinds(150000)], ['ok', 'person']);
});

test('the playback of the live twin opens all sign offs of its moment, with exactly the stretch it counted', async () => {
    const p = browser(), code = fs.readFileSync(path.join(ROOT, 'frontend/admin/js/maintenance.js'), 'utf8').replace(/\r\n/g, '\n'), P = { range: { setAttribute() {} }, when: {}, tag: {}, say: {}, all: p.document.getElementById('mt-find') };
    const data = { from: T(9, 0), to: NOW, journeys: [T(9, 0), ...list(39, (i) => T(9, 1) + i), T(9, 5), T(9, 5) + 1, T(9, 10)].map((t) => ({ t })) };
    Object.assign(p.ctx, { mt: { play: { data, stops: [T(9, 5), T(9, 10), T(9, 15)] }, el: { play: P } }, mtPlayClock: String, MT_STOP_SAY: {}, MT_PLAY_DOTS: 3, MT_PLAY_SETTLE_MS: 0, mtPlayStopsShow() {}, mtTwinSmaller: () => p.went.push('smaller'), mtPlayDots() {} });
    p.run(['mtPlayGo', 'mtPlayAll'].map((name) => new RegExp(`function ${name}\\([\\s\\S]*?\\n\\}`).exec(code)[0]).join('\n'));
    const at = (t) => { p.run(`mtPlayGo(${t})`); return [P.all.hidden, P.all.textContent]; };
    assert.deepEqual(at(T(9, 5)), [false, 'Show all 41']);
    assert.deepEqual([at(T(9, 10))[0], at(T(9, 15))[0]], [true, true], 'up to three of them play in the twin');
    at(T(9, 5));
    p.run('mtPlayAll()');
    assert.deepEqual([p.went, p.dialog.open, p.asks.map((a) => a.url)], [['smaller'], true, [`/api/admin/twin/find?from=${T(9, 0)}&to=${T(9, 5)}`]]);
    await p.last().ok({ ...known, at: iso(NOW), from: T(9, 0), to: T(9, 5), count: 41, next: 'n20', traces: list(20, (i) => row(i + 1, T(9, 0) + i)) });
    assert.match(p.found(), /^9:00 am to 9:05 am 20 of 41 are shown /);
    assert.deepEqual(p.fields().map((field) => field.value), ['2026-12-26', '']);
    assert.match(code, /P\.all\.addEventListener\('click', mtPlayAll\);/);
    assert.match(/function mtPlayShow\([\s\S]*?\n\}/.exec(code)[0], /P\.all\.hidden = true;/, 'gone while another stretch loads, and with the playback');
    // the day of an older stretch stands in the field, because the next question is often about the same day
    const old = browser();
    old.run(`rfFindOpen(document.getElementById('mt-find'), 'all', { from: ${T(-40, 0)}, to: ${T(-39, 0)} })`);
    assert.equal(old.fields()[0].value, '2026-12-24');
});

test('the visitors without their email: opened from the Dashboard, what to do stands first, each row says why, and one that was sent leaves', async () => {
    const p = browser(), left = (id, at, more) => row(id, at, { email_state: 'failed', left: { do: 'send', text: 'The mail server refused the login.', tried: null, lost: false, waits: null, ...more } });
    const answer = (traces, more) => ({ at: iso(NOW), days: 7, count: traces.length, ask: 0, stop: null, off: false, traces, ...more });
    const source = fs.readFileSync(path.join(ROOT, 'frontend/admin/js/incidents.js'), 'utf8').replace(/\r\n/g, '\n');
    p.run(/\nfunction openIncidentsPage\(id\) \{[\s\S]*?\n\}/.exec(source)[0]);
    p.document.getElementById('mt-sign-find').offsetWidth = 90; // a narrow window hides the one in the head
    p.run("openIncidentsPage('emails-left')");
    assert.deepEqual([p.went, p.dialog.open, p.last().url], [['maintenance'], true, '/api/admin/twin/emails-left']);
    const three = [left(3, T(10, 12)), left(2, T(9, 40), { tried: T(10, 20) }), left(1, T(-1, 0), { do: 'ask', text: 'The whole email was on its way, but the answer of the mail server did not come.', tried: T(-1, 30), lost: true })];
    await p.last().ok(answer(three, { ask: 1 }));
    assert.equal(p.found().replace(/&quot;/g, '"'), 'Visitors still without their email 3 from the last 7 days Open one and press "Send the email again" there. The kiosk does not send them again by itself. Where it says "may not have gone out", ask the visitor first. Else the email can arrive twice. '
        + '10:12:00 am The email did not go out The mail server refused the login. 9:40:00 am The email did not go out The mail server refused the login. Staff tried to send it at 10:20 am, but nothing confirmed that it went out. '
        + '25 Dec 11:00:00 pm The email may not have gone out The whole email was on its way, but the answer of the mail server did not come. Staff sent it on 25 Dec, 11:30 pm, but the answer was lost.');
    assert.equal(p.html().split('data-kind="person"').length, 4, 'amber');
    await p.press('[data-trace="2"]');
    assert.match(words(p.inner.innerHTML), /^Back to the list /);
    await p.press('[data-rf="back"]');
    assert.equal(p.focused(), '2');
    assert.equal(p.asks.length, 2, 'the list is asked again');
    p.inner.scrollTop = 640;
    await p.last().ok(answer([three[0], three[2]]));
    assert.deepEqual([p.focused(), p.inner.scrollTop], ['1', 640], 'the keyboard goes on at the row that took its place, and the list does not jump');
    const back = async () => { await p.press('[data-trace="1"]'); await p.press('[data-rf="back"]'); };
    await back();
    await p.last().not(500);
    assert.match(p.document.getElementById('mt-journey-say').textContent, /^The list could not be read again\. Visitors still/);
    assert.match(p.found(), /^Visitors still without their email 2 from the last 7 days The list could not be read again\. .*Try again .*10:12:00 am .*11:00:00 pm /, 'the rows stay');
    await p.press('[data-rf="retry"]');
    const asked = p.asks.length;
    await back(); // while that one is still asked: it can be from before the email was sent
    assert.equal(p.asks.length, asked + 1);
    await p.last().ok(answer([three[0], three[2]]));
    assert.doesNotMatch(p.found(), /could not be read/);
    // it was sent in the journey: the row says so before the list is read again
    await p.press('[data-trace="1"]');
    await p.journeys.at(-1).ok({ at: iso(NOW), trace: row(1, T(-1, 0), { email_state: 'failed' }), now: { email: { key: 'later', ok: true, text: 'x' } } });
    await p.press('[data-rf="back"]');
    assert.match(p.found(), /10:12:00 am The email did not go out .* 25 Dec 11:00:00 pm An email went out$/);
    await p.last().ok(answer([three[0]]));
    assert.equal(p.focused(), 'h4', 'it was the last row and is gone, so the keyboard goes to the heading');
    // a time that was typed is asked, and the way back from a journey does not take its place
    p.type('2026-12-26', '09:00'); await p.pass(500);
    const typed = p.last().url, asks = p.asks.length;
    assert.match(typed, /find\?at=/);
    await p.press('[data-trace="3"]'); await p.press('[data-rf="back"]');
    assert.deepEqual([p.asks.length, p.last().url], [asks, typed]);
    p.run('rfFindAsk("left", {})');
    await p.last().ok(answer([three[0]]));
    assert.match(p.found(), /^Visitors still without their email 1 from the last 7 days /);
    await p.press('.mt-x');
    assert.equal(p.focused(), 'mt-sign-find');
});

test('the visitors without their email: none, too many, none can go out now, not recorded, not read', async () => {
    const open = async (answer) => { const p = browser(); p.run("rfFindOpen(document.getElementById('mt-find'), 'left', {})"); await (answer ? p.last().ok({ at: iso(NOW), days: 7, count: 0, ask: 0, stop: null, off: false, traces: [], ...answer }) : p.last().not(500)); return p; };
    const one = row(1, T(10, 0), { left: { do: 'ask', text: 'Whether it was sent is not recorded.', tried: null, waits: false } });
    assert.equal((await open({})).found(), 'No visitor email has to be sent again That goes for the sign offs of the last 7 days whose steps are recorded.');
    assert.match((await open({ off: true })).found(), /recorded\. The steps of new sign offs are not written down now/);
    assert.match((await open({ traces: [one], count: 1234, off: true })).found(), /^Visitors still without their email The newest 1 of 1,234 from the last 7 days .*recorded\. The steps of new sign offs are not written down now/);
    assert.match((await open({ traces: [one], count: 1, ask: 1, stop: 'Cannot log in to the mail server' })).found(), / None of them can go out now\. Cannot log in to the mail server\. Ask these visitors first whether the email arrived\. Else it can arrive twice\. 10:00:00 am /);
    const failed = await open(null);
    assert.match(failed.found(), /^The sign offs could not be read .*Try again$/);
    await failed.press('[data-rf="retry"]');
    assert.equal(failed.last().url, '/api/admin/twin/emails-left');
});

test('the search only says where things stand, their look comes from the classes the admin has', () => {
    const css = fs.readFileSync(path.join(ROOT, 'frontend/admin/admin.css'), 'utf8'), mine = css.split('\n').filter((line) => /^\s*(@media[^{]*\{\s*)?\.rf-(find|found|note|hole|back)/.test(line));
    assert.ok(mine.length > 5, 'the rules are there: ' + mine.length);
    for (const line of mine) assert.doesNotMatch(line, /color|font|background|shadow|radius|border(?!: 0)|outline/, line);
});

test('nothing about the visitor is in the list, and the page has the two buttons and the script once', async () => {
    const p = browser();
    await p.open().ok(near(NOW, [], { traces: [row(1, T(10, 40), { full_name: 'Jane Tan', email: 'jane@x.sg', comment: '<b>hello</b>' })], count: 1 }));
    assert.doesNotMatch(p.html(), /Jane|jane|hello/);
    const html = fs.readFileSync(path.join(ROOT, 'frontend/admin/admin.html'), 'utf8');
    for (const id of ['mt-find', 'mt-sign-find']) assert.match(html, new RegExp(`<button type="button" class="[^"]+" id="${id}" aria-haspopup="dialog">Find a sign off</button>`));
    // a narrow window has no room for the one in the head, and the one in the card is there at every width
    const css = fs.readFileSync(path.join(ROOT, 'frontend/admin/admin.css'), 'utf8').replace(/\r\n/g, '\n');
    assert.match(css, /\n@media \(max-width: 1340px\) \{\n(?: {4}.*\n)* {4}#mt-find \{ display: none; \}\n\}/);
    assert.doesNotMatch(css, /#mt-sign-find[^{]*\{[^}]*display/);
    assert.match(css, /\n@media \(max-width: 420px\) \{\n {4}\.mt-sign \.mt-feed-top \{ flex-wrap: wrap;/, 'a phone gives the two links a line of their own');
    const at = ['signOffWords', 'maintenanceSubmissions', 'maintenanceSignOff', 'maintenanceFind'].map((name) => html.indexOf(`/${name}.js"`));
    assert.ok(at.every((i) => i > 0) && at.join() === [...at].sort((a, b) => a - b).join(), 'in the order they need each other');
});
// <Jun Kai end>
