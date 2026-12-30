// Owner: Role 3, Jun Kai.
// The scripts of the Maintenance page run together here, with a small stand in for the browser and a clock, timers and
// requests that the test holds. So these tests see what the page and the button in the admin header really say when a
// request hangs, answers late or ends while another page is open. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { withReadiness } = require('./helpers/readiness');

const ROOT = path.join(__dirname, '..', '..');
// in the order of admin.html; the server hands out dependencies.js under the name maintenanceDependencies.js
const SCRIPTS = ['uiKit', 'incidents', 'maintenanceDependencies', 'maintenanceVerdict', 'maintenanceTwinPlan', 'maintenancePlayback', 'maintenanceLanes', 'maintenanceLocal',
    'maintenance', 'maintenanceInvestigation', 'maintenanceImpact', 'maintenanceIncidents', 'maintenanceTimeline', 'maintenanceReliability', 'signOffWords', 'maintenanceSubmissions', 'maintenanceSignOff', 'maintenanceFind']
    .map((name) => (name === 'maintenanceDependencies' ? path.join(ROOT, 'backend', 'features', 'maintenance', 'dependencies.js') : path.join(ROOT, 'frontend', 'admin', 'js', name + '.js')))
    .map((file) => new vm.Script(fs.readFileSync(file, 'utf8'), { filename: path.basename(file) }));
// showPage() of navigation.js
const SHOW_PAGE = new vm.Script(/\nfunction showPage\([\s\S]*?\n\}/.exec(fs.readFileSync(path.join(ROOT, 'frontend', 'admin', 'js', 'navigation.js'), 'utf8').split('\r\n').join('\n'))[0], { filename: 'navigation.js' });
const DASHBOARD = fs.readFileSync(path.join(ROOT, 'frontend', 'admin', 'js', 'dashboardWidgets.js'), 'utf8').replace('const dashboardWidgets =', () => 'var dashboardWidgets =');
const QUICK = { timeout: 20000 }, MIN = 60000;
const AT = Date.parse('2026-12-23T02:00:00.000Z');
const OVERVIEW = '/maintenance/overview', LOCAL = '/maintenance/local', HEALTH = '/health?all=1', STATUS = '/maintenance/status', CHECK = '/check-now', LIST = '/aiops/incidents';

// an element that keeps what is written to it; a selector always gives the same child
class El {
    constructor() {
        this.kids = new Map(); this.dataset = {}; this.said = {}; this.style = { setProperty() {}, removeProperty() {} }; this.html = ''; this.text = ''; this.hidden = false; this.isConnected = true;
        const names = new Set();
        this.classList = { add: (...a) => a.forEach((x) => names.add(x)), remove: (...a) => a.forEach((x) => names.delete(x)), contains: (x) => names.has(x),
            toggle: (x, on) => { const next = on === undefined ? !names.has(x) : !!on; if (next) names.add(x); else names.delete(x); return next; } };
        for (const k of ['clientWidth', 'clientHeight', 'offsetWidth', 'offsetHeight', 'offsetTop', 'offsetLeft', 'scrollTop', 'scrollLeft', 'scrollWidth', 'scrollHeight']) this[k] = 0;
    }
    kid(name) { if (!this.kids.has(name)) this.kids.set(name, new El()); return this.kids.get(name); }
    querySelector(name) { return this.kid(name); }
    querySelectorAll() { return []; }
    closest() { return null; }
    contains() { return false; }
    get firstChild() { return this.kid(':first'); }
    get lastChild() { return this.kid(':last'); }
    get firstElementChild() { return this.kid(':first'); }
    get lastElementChild() { return this.kid(':last'); }
    get parentElement() { return this.kid(':up'); }
    get innerHTML() { return this.html; }
    set innerHTML(v) { this.html = String(v); this.text = this.html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(); }
    get textContent() { return this.text; }
    set textContent(v) { this.text = String(v); this.html = this.text; }
    setAttribute(k, v) { this.said[k] = String(v); }
    getAttribute(k) { return k in this.said ? this.said[k] : null; }
    removeAttribute(k) { delete this.said[k]; }
    addEventListener() {}
    appendChild(x) { return x; }
    append() {}
    remove() {}
    focus() {}
    scrollIntoView() {}
    getBoundingClientRect() { return { top: 0, left: 0, bottom: 0, right: 0, width: 0, height: 0 }; }
    animate() { return { cancel() {}, finished: Promise.resolve() }; }
    getContext() { return null; }
}

function browser() {
    const p = { mono: 1000, t: AT, timers: new Map(), next: 0, asked: [], ids: new Map(), notes: [] };
    class Clock extends Date { constructor(...a) { if (a.length) super(...a); else super(p.t); } static now() { return p.t; } }
    p.id = (name) => { if (!p.ids.has(name)) p.ids.set(name, new El()); return p.ids.get(name); };
    const document = Object.assign(new El(), { getElementById: p.id, createElement: () => new El(), createElementNS: () => new El(), body: new El(), documentElement: new El(), visibilityState: 'visible', activeElement: null });
    const store = { loggedUser: 'staff', userRole: 'system_admin' };
    const timer = (every) => (run, ms = 0) => { p.next += 1; p.timers.set(p.next, { run, at: p.mono + ms, ms, every }); return p.next; };
    const ctx = vm.createContext({
        console, Date: Clock, performance: { now: () => p.mono, getEntriesByType: () => [] }, document, URL, URLSearchParams, AbortController, Intl,
        sessionStorage: { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } },
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        location: { hash: '', pathname: '/admin' }, history: { replaceState() {}, pushState() {} }, navigator: { userAgent: 'x' },
        setTimeout: timer(false), setInterval: timer(true), clearTimeout: (x) => p.timers.delete(x), clearInterval: (x) => p.timers.delete(x), requestAnimationFrame: () => 0, cancelAnimationFrame() {},
        matchMedia: () => ({ matches: false, addEventListener() {} }), getComputedStyle: () => ({ position: 'static', getPropertyValue: () => '' }), addEventListener() {}, removeEventListener() {}, innerHeight: 900, innerWidth: 1400,
        escapeHtml: (s) => String(s), showNotification: (text) => p.notes.push(text),
        ADMIN_ONLY_PAGES: [], event: undefined, stopAssetPolling() {}, rememberAdminPage() {}, unsavedHold: () => false, unsavedOpened() {}, // nothing is typed here
        fetch: (url, options) => {
            const ask = { url, options: options || {}, from: p.mono, done: false };
            p.asked.push(ask);
            return new Promise((resolve, reject) => {
                ask.answer = async (body, status = 200) => { ask.done = true; resolve({ ok: status < 400, status, json: async () => body }); await p.flush(); };
                ask.fail = async () => { ask.done = true; reject(new TypeError('Failed to fetch')); await p.flush(); };
                if (ask.options.signal) ask.options.signal.addEventListener('abort', () => { ask.stopped = true; if (!p.late) { ask.done = true; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); } });
            });
        }
    });
    ctx.window = ctx;
    p.flush = async () => { for (let i = 0; i < 8; i++) await new Promise((resolve) => setImmediate(resolve)); };
    for (const script of SCRIPTS) script.runInContext(ctx);
    p.run = (code) => vm.runInContext(code, ctx);
    p.asks = (part) => p.asked.filter((ask) => ask.url.includes(part));
    p.last = (part) => p.asks(part).slice(-1)[0];
    // the real way into the page, which marks it as open and then loads it
    SHOW_PAGE.runInContext(ctx);
    p.open = async () => { p.run("showPage('maintenance')"); await p.flush(); };
    p.leave = () => p.id('maintenance-page').classList.remove('active');
    // both clocks move on, and every timer that is due by then runs, in the order they are due
    p.pass = async (ms) => {
        const end = p.mono + ms;
        for (;;) {
            const due = [...p.timers.entries()].filter(([, x]) => x.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
            if (!due) break;
            const [key, x] = due, step = Math.max(0, x.at - p.mono);
            p.t += step;
            p.mono += step;
            if (x.every) x.at += x.ms; else p.timers.delete(key);
            x.run();
            await p.flush();
            if (p.server) await p.server();
        }
        p.t += end - p.mono;
        p.mono = end;
        await p.flush();
    };
    // answers each new request by the table, as [part of the address, what it answers]; a part that is left out hangs
    p.answers = (table) => {
        p.server = async () => {
            for (const ask of p.asked) {
                if (ask.done || ask.seen) continue;
                ask.seen = true;
                const row = table.find(([part]) => ask.url.includes(part));
                if (row) await ask.answer(row[1]());
            }
        };
        return p.server();
    };
    p.button = () => [p.id('mt-status').dataset.s, p.id('mt-status-word').textContent];
    p.head = () => p.id('mt-verdict').textContent;
    p.panel = () => (p.id('mt-local').hidden ? null : p.id('mt-local').textContent);
    p.map = (id) => p.run(`[mt.el.node.${id}.dataset.s, mt.el.line.${id}.textContent].join(': ')`);
    p.lane = () => [p.run('mtl.el.cap.textContent'), p.run("mtl.el.health.getAttribute('aria-label')")];
    return p;
}

const iso = (ms) => new Date(ms).toISOString();
const steps = (down) => ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, label: key, state: key === down ? 'down' : 'ok', ms: 5, summary: '' }));
const status = (at, down) => withReadiness({ state: down ? 'down' : 'ok', note: null, checking: false, everySeconds: 300, alarms: 'on', faults: [], lastRun: { at: iso(at), state: down ? 'down' : 'ok', trigger: 'timer', steps: steps(down), ms: 40 } }, { now: at });
const whole = (at, down) => ({ ...status(at, down), steps: steps(down), week: { from: iso(at - 7 * 86400000), passed: 950, checks: 960 }, line: { from: '2026-12-16T03:00:00.000Z', blockMs: 10800000, blocks: 'o'.repeat(56), since: '2026-12-16T03:00:00.000Z' },
    disk: null, outlook: null, kioskDown: null, kioskQuiet: null, kioskServer: { answers: true, open: true, checkedAt: iso(at), stale: false } });
const healthy = (at) => ({ success: true, health: { checkedAt: iso(at), checks: ['database', 'kiosk', 'ollama', 'email', 'tablets', 'disk', 'server'].map((key) => ({ key, status: 'ok', summary: 'fine' })) } });
const local = (at, answers) => ({ success: true, local: { at: iso(at), database: { answers, reason: answers ? null : 'no-answer-in-time', kind: answers ? null : 'unreachable', ms: 4, checkedAt: iso(at), waitMs: 1500, reuseMs: 3000, lastAnsweredAt: iso(at), lastAnsweredFrom: 'ping' },
    live: { everyMs: 30000, windowMs: 1800000, servers: [{ key: 'admin', name: 'the admin server', state: 'read', ageMs: 12000, cpu: 12, memoryMb: 180, loopMaxMs: 45, poolWaits: 0 }], path: { state: 'ok', checking: false, checkedAt: iso(at) }, kiosk: { answers: true, open: true, checkedAt: iso(at), stale: false } },
    unavailable: [], preserved: null } });
const FINE = 'Visitors can sign off.';

// the page is open and its first overview and health answers are good
async function goodPage() {
    const p = browser();
    await p.open();
    await p.last(OVERVIEW).answer({ success: true, overview: whole(p.t - 120000) });
    await p.last(HEALTH).answer(healthy(p.t));
    await p.last('/aiops/status').answer({ success: true, status: {} });
    await p.last(LIST).answer({ success: true, incidents: [] });
    assert.deepEqual([p.head(), p.button()[0]], [FINE, 'ok']);
    return p;
}
// another page is open, and the newest status there says that a step fails: the button in the header is red
async function leaveAndFail(p) {
    p.leave();
    const asked = p.run('refreshMaintenanceDot(true)');
    await p.last(STATUS).answer({ success: true, status: status(p.t, 'db') });
    await asked;
    assert.equal(p.button()[0], 'fault');
    return p.button();
}

test('a request that ends while another page is open never changes the button in the header', QUICK, async () => {
    const good = (p) => ({ success: true, overview: whole(p.t - 300000) });
    // what is asked right before the page is left, and how that request ends
    const cases = {
        'the health request runs out of time': ["mtLoad('health')", (p) => p.pass(25000)],
        'the health request answers late': ["mtLoad('health')", async (p) => { await p.pass(18000); await p.last(HEALTH).answer(healthy(p.t)); }],
        'the health request fails late': ["mtLoad('health')", async (p) => { await p.pass(18000); await p.last(HEALTH).answer({ error: 'x' }, 500); }],
        'the overview request runs out of time': ["mtLoad('overview')", (p) => p.pass(9000)],
        'the overview request answers late': ["mtLoad('overview')", async (p) => { await p.pass(3000); await p.last(OVERVIEW).answer(good(p)); }],
        'Check now answers late': ['mtCheckNow()', async (p) => { await p.pass(3000); await p.last(CHECK).answer({ success: true, run: {}, status: status(p.t - 60000) }); }],
        'the short check answers late': ['mt.overviewSince = mtNow() - 5000; mtLocalSync()', async (p) => { await p.pass(3000); await p.last(LOCAL).answer(local(p.t, true)); }],
        'the list of incidents answers late': ['loadIncidents(true)', async (p) => { await p.pass(3000); await p.last('/aiops/status').answer({ success: true, status: {} }); await p.last(LIST).answer({ success: true, incidents: [] }); }]
    };
    const changed = [];
    for (const [name, [ask, end]] of Object.entries(cases)) {
        const p = await goodPage(), before = p.asked.length;
        p.run(ask);
        await p.flush();
        assert.ok(p.asked.length > before, name + ': the request is out');
        const red = await leaveAndFail(p);
        await end(p);
        if (p.button().join() !== red.join()) changed.push(name + ': ' + p.button().join(', '));
        // the page paints again as soon as it is opened
        p.id('mt-verdict').textContent = '';
        await p.open();
        assert.notEqual(p.head(), '', name);
    }
    assert.deepEqual(changed, []);
});

test('an answer that nothing renewed for more than 3 minutes is told as old, and each kind of answer renews it', QUICK, async () => {
    const renew = {
        overview: async (p) => { p.run("mtLoad('overview')"); await p.last(OVERVIEW).answer({ success: true, overview: whole(p.t - 120000) }); },
        status: async (p) => { p.leave(); p.run('mt.overviewFrom = null; refreshMaintenanceDot(true)'); await p.last(STATUS).answer({ success: true, status: status(p.t - 120000) }); },
        'Check now': async (p) => { p.run('mtCheckNow()'); await p.last(CHECK).answer({ success: true, run: {}, status: status(p.t) }); }
    };
    for (const [name, answer] of Object.entries(renew)) {
        const p = await goodPage();
        p.t += 181000; // the PC slept: its clock moved on, but no timer ran
        p.run('mtPaint()');
        assert.match(p.head(), /^It is not known if visitors can sign off now: the last answer of the server is from /, name);
        await answer(p);
        p.id('maintenance-page').classList.add('active');
        p.run('mtPaint()');
        assert.equal(p.head(), FINE, name);
    }
});

test('a click on a button that is not green never opens an old green page first', QUICK, async () => {
    const p = await goodPage();
    const red = await leaveAndFail(p);
    await p.open();
    assert.deepEqual([p.head(), p.button()], ['Visitors may not be able to sign off: the database does not answer.', red], 'before the overview has answered');
    await p.last(OVERVIEW).answer({ success: true, overview: whole(p.t) });
    assert.equal(p.head(), FINE);
    // the same when the status could not be read at all, or in time
    for (const end of [() => p.last(STATUS).fail(), () => p.last(STATUS).answer({ error: 'x' }, 500), () => p.pass(8000)]) {
        p.leave();
        p.run('refreshMaintenanceDot(true)');
        await p.flush();
        await end();
        const said = p.button();
        assert.notEqual(said[0], 'ok');
        await p.open();
        assert.notEqual(p.head(), FINE, String(end));
        assert.deepEqual(p.button(), said, String(end));
        await p.last(OVERVIEW).answer({ success: true, overview: whole(p.t) });
        assert.equal(p.head(), FINE);
    }
});

test('after an overview that failed, a good status opens the page with that status and not with the old error', QUICK, async () => {
    const p = await goodPage();
    p.run("mtLoad('overview')");
    await p.last(OVERVIEW).answer({ error: 'x' }, 500);
    assert.notEqual(p.head(), FINE);
    p.leave();
    p.run('refreshMaintenanceDot(true)');
    await p.last(STATUS).answer({ success: true, status: status(p.t) });
    assert.equal(p.button()[0], 'ok');
    await p.open();
    assert.deepEqual([p.head(), p.button()[0]], [FINE, 'ok']);
});

test('on the other pages the number in the menu goes by the newest answer about the checks, and by none that is old', QUICK, async () => {
    const p = await goodPage(), knows = () => JSON.stringify(p.run('(miHeader().kioskServer || {}).answers'));
    const ask = async (answers) => { p.run('refreshMaintenanceDot(true)'); await p.last(STATUS).answer({ success: true, status: { ...status(p.t), kioskServer: { answers } } }); };
    assert.equal(knows(), 'true');
    p.leave();
    assert.equal(knows(), 'true', 'the overview the page read last');
    await ask(false);
    assert.equal(knows(), 'false');
    // one that was asked before the page read a newer overview does not count
    p.run('refreshMaintenanceDot(true)');
    const late = p.last(STATUS);
    await p.pass(1000);
    await p.open();
    await p.last(OVERVIEW).answer({ success: true, overview: whole(p.t) });
    p.leave();
    await late.answer({ success: true, status: { ...status(p.t), kioskServer: { answers: false } } });
    assert.equal(knows(), 'true');
    // the newest question got no answer
    p.run('refreshMaintenanceDot(true)');
    await p.last(STATUS).fail();
    assert.equal(knows(), undefined);
    await ask(true);
    p.t += 131000;
    assert.equal(knows(), undefined, 'older than two rounds, for example after the PC slept');
});

test('a status that was asked before the newest overview changes nothing', QUICK, async () => {
    for (const end of [(p) => p.last(STATUS).answer({ success: true, status: status(p.t - 60000) }), (p) => p.last(STATUS).fail()]) {
        const p = await goodPage();
        p.leave();
        p.run('refreshMaintenanceDot(true)');
        await p.pass(1000);
        await p.open();
        await p.last(OVERVIEW).answer({ success: true, overview: whole(p.t, 'db') });
        const said = [p.head(), p.button().join()];
        assert.deepEqual([said[0], p.button()[0]], ['Visitors may not be able to sign off: the database does not answer.', 'fault']);
        // also when the page was left again before the old answer came
        p.leave();
        await end(p);
        assert.equal(p.button().join(), said[1], String(end));
        await p.open();
        assert.deepEqual([p.head(), p.button().join()], said, String(end));
    }
});

test('a fault that Check now finds after the page was left reaches the header at once', QUICK, async () => {
    const p = await goodPage();
    p.run('mtCheckNow()');
    await p.flush();
    p.leave();
    const before = p.asks(STATUS).length;
    await p.pass(3000);
    await p.last(CHECK).answer({ success: true, run: {}, status: status(p.t, 'db') });
    assert.equal(p.asks(STATUS).length, before + 1);
    await p.last(STATUS).answer({ success: true, status: status(p.t, 'db') });
    assert.equal(p.button()[0], 'fault');
    // on the open page the page itself shows it, and nothing more is asked
    await p.open();
    await p.last(OVERVIEW).answer({ success: true, overview: whole(p.t, 'db') });
    const open = p.asks(STATUS).length;
    p.run('mtCheckNow()');
    await p.flush();
    await p.last(CHECK).answer({ success: true, run: {}, status: status(p.t, 'db') });
    assert.equal(p.asks(STATUS).length, open);
});

test('a status that was asked before the page was opened never replaces what Check now found there', QUICK, async () => {
    for (const end of [(p) => p.last(STATUS).answer({ success: true, status: status(p.t - 60000) }), (p) => p.last(STATUS).fail()]) {
        const p = await goodPage();
        p.leave();
        p.run('refreshMaintenanceDot(true)');
        await p.flush();
        await p.open();
        p.run('mtCheckNow()');
        await p.pass(2000);
        await p.last(CHECK).answer({ success: true, run: {}, status: status(p.t, 'db') });
        const said = [p.head(), p.button().join()];
        assert.deepEqual([said[0], p.button()[0]], ['Visitors may not be able to sign off: the database does not answer.', 'fault']);
        await end(p);
        p.run('mtPaint()');
        assert.deepEqual([p.head(), p.button().join()], said, String(end));
    }
});

test('a hardware reading that comes while another page is open is painted when the page is opened', QUICK, async () => {
    const p = await goodPage(), cpu = () => p.run('mt.el.hw.cpu.b.dataset.v');
    await p.last('/hardware/live').answer({ success: true, live: { cpu: 12 } });
    assert.equal(cpu(), '12%');
    p.run("mtLoad('live')");
    p.leave();
    await p.last('/hardware/live').answer({ success: true, live: { cpu: 55 } });
    assert.equal(cpu(), '12%');
    await p.open();
    assert.equal(cpu(), '55%');
});

// ---- the other admin pages ----

const KIOSK_FIX = { key: 'start-kiosk', label: 'Start the kiosk server', mode: 'approve', state: 'offer' };
const checked = (more) => ({ state: 'verified', action: true, service: true, wall: true, rounds: 3, wanted: 3, path: null, at: iso(AT - 5 * MIN), ...more });
const FIX_AT = { state: 'started', at: iso(AT - 6 * MIN), minutes: 15 };
const incident = (more) => ({ id: 7, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open', title: 'Kiosk server down', occurrences: 2, opened_at: iso(AT - 25 * MIN), last_seen_at: iso(AT - MIN), evidence: {}, test: false, look: 'gone', signOff: false, ...more });
const kioskFix = (more, inc) => incident({ fix: { ...KIOSK_FIX, ...FIX_AT, ...more }, ...inc });
const questions = (more) => incident({ detector: 'path', kind: 'fault', subject: 'questions', title: 'The questions do not load', signOff: true, ...more });
// the status of the checks with that incident open. answers: what the newest check of the kiosk server got
const state = (inc, answers = true, more = {}) => ({ ...status(AT - 60000), kioskServer: { answers, open: true, checkedAt: iso(AT - MIN), stale: false }, kioskDown: inc.subject === 'kiosk' ? { id: inc.id, since: inc.opened_at, gone: answers && inc.look === 'gone' } : null, ...more });
const counts = (inc) => ({ enabled: true, clearAfterMinutes: 10, counts: { open: inc.status === 'open' ? 1 : 0, critical: inc.status === 'open' && inc.severity === 'critical' ? 1 : 0 } });
// what each place says while another page than Maintenance is open: the header button, the number in the menu, System Health, the Dashboard
const number = (p) => { const badge = p.id('incidents-nav-badge'); return badge.hidden ? 'none' : badge.textContent + (badge.classList.contains('is-critical') ? ' red' : ' amber'); };
async function elsewhere(inc, now) {
    const p = await goodPage(), asked = [];
    // its story, read on the Maintenance page before the fix ran
    p.run(`incidentsDetail.set('7', { data: ${JSON.stringify({ incident: inc, fix: { ...KIOSK_FIX, status: { state: 'offer' } } })} })`);
    p.leave();
    p.run('escapeHtmlSafe = escapeHtml;' + DASHBOARD);
    asked.push(p.run('refreshMaintenanceDot(true)'), p.run('refreshIncidentsBadge(true)'), p.run('loadIncidentsSummary()'), p.run("dashboardWidgets.load(['incidents', 'alerts'])"));
    const table = [[STATUS, () => ({ success: true, status: now })], ['/aiops/status', () => ({ success: true, status: counts(inc) })], [LIST, () => ({ success: true, incidents: [inc] })], ['', () => ({ success: true, alerts: [] })]];
    for (let i = 0; i < 4; i++) { await p.answers(table); await p.flush(); }
    await Promise.all(asked);
    // the words beside the counts
    const over = [p.id('incidents-summary-chips').textContent, p.id('incidents-summary-rows').textContent, p.run("dashboardWidgets.html({ type: 'needs', size: 'M' }, { w: 400, h: 500 }, 'Card')")].map((text) => /not found any more/i.test(text));
    if (!inc.test) assert.equal(new Set(over).size, 1, over.join());
    return [p.id('mt-status-word').textContent, number(p), p.id('incidents-summary-chips').textContent, p.run('dashboardWidgets.needsCount()')];
}
const FAULT = 'Fault: kiosk server', IS_BACK = 'Kiosk server is back up', NEEDS = '1 needs a look', OVER = '1 not found any more', WELL = 'Visitors can sign off';

test('on the other pages the header button, the number, System Health and the Dashboard say the same about an incident', QUICK, async () => {
    const table = {
        'there now': [incident({ look: 'found', fix: KIOSK_FIX }), false, [FAULT, '1 red', NEEDS, 1]],
        'over': [incident({ fix: KIOSK_FIX }), true, [IS_BACK, 'none', OVER, 0]],
        'its fix runs': [kioskFix({ state: 'running' }), true, [FAULT, '1 red', NEEDS, 1]],
        'its fix is being checked': [kioskFix({ check: { state: 'checking' } }), true, [FAULT, '1 red', NEEDS, 1]],
        'the wall page does not load after its fix': [kioskFix({ check: checked({ state: 'not-verified', wall: false }) }), true, [FAULT, '1 red', NEEDS, 1]],
        'the checks after its fix failed later than the newest check': [kioskFix({ check: checked({ state: 'not-verified', service: false, wall: false, at: iso(AT - 30000) }) }), true, [FAULT, '1 red', NEEDS, 1]],
        'the checks after its fix passed, the look is older': [kioskFix({ check: checked() }, { look: 'found' }), true, [IS_BACK, 'none', OVER, 0]],
        'down again after that': [kioskFix({ check: checked() }), false, [FAULT, '1 red', NEEDS, 1]],
        'over, and a tablet needs a hand': [questions(), true, [WELL, '1 amber', NEEDS, 1]],
        'the newest check skipped that step': [questions({ subject: 'save', title: 'A sign off is not saved' }), true, ['Not checked', '1 amber', NEEDS, 1], { lastRun: { ...status(AT).lastRun, steps: steps().map((x) => (x.key === 'save' ? { ...x, state: 'skipped' } : x)) } }],
        'over, and somebody uses its step by step help': [incident({ kind: 'slow', subject: 'database', severity: 'warn', title: 'Database is slow', regularCheck: { since: iso(AT - 5 * MIN), was: 'quick' } }), true, [WELL, '1 amber', NEEDS, 1]],
        'a test': [incident({ test: true, look: null, fix: KIOSK_FIX }), true, [WELL, '1 red', NEEDS, 0], { kioskDown: null }],
        'questions there now': [questions({ look: 'found' }), true, [WELL, '1 red', NEEDS, 1]]
    };
    for (const [name, [inc, answers, expected, more]] of Object.entries(table)) assert.deepEqual(await elsewhere(inc, state(inc, answers, more)), expected, name);
});

test('the number is worked out again with every newer state of the server, and an older answer never replaces a newer one', QUICK, async () => {
    const p = await goodPage(), gone = incident({ fix: KIOSK_FIX }), said = {}, now = (answers) => ({ success: true, status: state(gone, answers) });
    const ask = async (inc) => { p.run('refreshIncidentsBadge(true)'); await p.last('/aiops/status').answer({ success: true, status: counts(inc) }); return p.last(LIST); };
    p.leave();
    p.run('refreshMaintenanceDot(true)');
    await p.last(STATUS).answer(now(true));
    await (await ask(gone)).answer({ success: true, incidents: [gone] });
    said.over = number(p);
    p.run('refreshMaintenanceDot(true)');
    await p.last(STATUS).answer(now(false));
    said.header = number(p);
    await p.open();
    await p.last(OVERVIEW).answer({ success: true, overview: { ...whole(p.t), ...state(gone) } });
    said.page = number(p);
    p.run("mtLoad('overview')");
    await p.last(OVERVIEW).answer({ success: true, overview: { ...whole(p.t), ...state(gone, false) } });
    said.again = number(p);
    assert.deepEqual(said, { over: 'none', header: '1 red', page: 'none', again: '1 red' });
    // the list of the first question hangs, the second question is answered in between
    p.leave();
    const mail = (look) => incident({ subject: 'email', severity: 'warn', title: 'Mail login fails', look }), late = await ask(mail('gone'));
    await (await ask(mail('found'))).answer({ success: true, incidents: [mail('found')] });
    await late.answer({ success: true, incidents: [mail('gone')] });
    assert.equal(number(p), '1 amber');
    // a list that never comes: after 8 seconds the count of the status stands there
    await ask(gone);
    await p.pass(8000);
    assert.equal(number(p), '1 red');
    // and after 2 seconds on a page that has no number yet
    const first = browser();
    first.run('refreshIncidentsBadge(true)');
    await first.last('/aiops/status').answer({ success: true, status: counts(gone) });
    await first.pass(2000);
    assert.equal(number(first), '1 red');
});

test('a new list says nothing in the header button on the open page, nor before the first status of another page', QUICK, async () => {
    const p = await goodPage(), first = browser();
    p.run("mtLoad('overview')");
    await p.last(OVERVIEW).answer({ error: 'x' }, 500);
    const unread = p.button().join();
    p.run('loadIncidents(true)');
    await p.last('/aiops/status').answer({ success: true, status: {} });
    await p.last(LIST).answer({ success: true, incidents: [] });
    assert.deepEqual([p.button().join(), p.button()[0]], [unread, 'off']);
    first.run('refreshIncidentsBadge(true)');
    await first.last('/aiops/status').answer({ success: true, status: { counts: { open: 0 } } });
    assert.equal(first.button()[1], '');
});

test('a health request that hangs or fails takes the green off its boxes at once', QUICK, async () => {
    for (const end of ['hangs', 'fails']) {
        const p = await goodPage();
        const before = p.map('ai');
        assert.match(before, /^ok: /);
        p.run("mtLoad('health')");
        if (end === 'fails') await p.last(HEALTH).answer({ error: 'x' }, 500);
        // only the health request runs, so nothing else paints the page
        else { p.timers.forEach((x, key) => { if (x.every) p.timers.delete(key); }); await p.pass(20000); }
        assert.doesNotMatch(p.map('ai'), /^ok: /, end);
        assert.match(p.map('ai'), /Not checked/, end);
    }
});

test('the result of Check now is not replaced by an older overview request', QUICK, async () => {
    for (const end of ['answers', 'runs out of time']) {
        const p = await goodPage();
        p.late = end === 'answers';
        p.run("mtLoad('overview')");
        const old = p.last(OVERVIEW);
        p.run('mtCheckNow()');
        await p.pass(3000);
        assert.equal(p.last(CHECK).options.method, 'POST');
        await p.last(CHECK).answer({ success: true, run: {}, status: status(p.t, 'db') });
        const found = p.head();
        assert.equal(found, 'Visitors may not be able to sign off: the database does not answer.');
        // the overview is asked again at once, also while the older request is still out
        assert.equal(p.asks(OVERVIEW).length, 3, end);
        assert.notEqual(p.last(OVERVIEW), old);
        if (end === 'answers') await old.answer({ success: true, overview: whole(p.t - 300000) });
        // the older request reaches its time limit 5 s after Check now
        else await p.pass(5100);
        assert.deepEqual([p.head(), p.button()[0]], [found, 'fault'], end);
        assert.equal(old.stopped, end === 'answers' ? undefined : true, 'it does not stay open');
        // the newer request is the one that counts
        assert.equal(p.run('mt.busy.overview'), true);
        await p.last(OVERVIEW).answer({ success: true, overview: whole(p.t) });
        assert.equal(p.head(), FINE);
    }
});

test('Check now ends after its time limit, and an answer that comes later is not shown', QUICK, async () => {
    const p = await goodPage();
    p.late = true;
    p.run('mtCheckNow()');
    await p.flush();
    const check = p.last(CHECK);
    assert.equal(p.id('mt-check').textContent, 'Checking');
    assert.equal(p.id('mt-check-say').textContent, '', 'the line at the top says it already');
    // newer overviews find a fault while the check is still out
    await p.answers([[OVERVIEW, () => ({ success: true, overview: whole(p.t, 'db') })]]);
    await p.pass(44900);
    assert.equal(p.id('mt-check').textContent, 'Checking');
    await p.pass(100);
    assert.deepEqual([p.id('mt-check').textContent, p.id('mt-check').disabled, p.head()], ['Check now', false, 'Visitors may not be able to sign off: the database does not answer.']);
    assert.deepEqual(p.notes, ['Check now gave no answer in 45 seconds. If the check still ends, the Maintenance page shows its result by itself.']);
    await check.answer({ success: true, run: {}, status: status(p.t - 44000) });
    assert.equal(p.head(), 'Visitors may not be able to sign off: the database does not answer.');
    // while the line at the top names a fault, a screen reader still hears once that a check runs
    p.run('mtCheckNow()');
    assert.deepEqual([p.id('mt-check-say').textContent, p.id('mt-check').textContent], ['Checking the five steps now.', 'Checking']);
    await p.last(CHECK).answer({ success: true, run: {}, status: status(p.t) });
    assert.deepEqual([p.id('mt-check-say').textContent, p.id('mt-check').textContent], ['', 'Check now']);
});

test('the time limit of Check now is longer than the longest path check', () => {
    const runner = require('../../backend/features/maintenance/runner');
    const { GUARD_MS } = require('../../backend/features/maintenance/saveCheck');
    const longest = runner.STEPS.reduce((sum, step) => sum + (step.guardMs || runner.STEP_GUARD_MS), 0);
    assert.equal(longest, 4 * 6000 + GUARD_MS, 'the comment at mtCheckNow gives these numbers');
    const limit = Number(/mtAsk\('\/api\/admin\/maintenance\/check-now', (\d+)/.exec(fs.readFileSync(path.join(ROOT, 'frontend', 'admin', 'js', 'maintenance.js'), 'utf8'))[1]);
    assert.ok(limit >= longest + 5000, limit + ' ms');
});

test('a short check that never answers is given up, and the page really keeps trying', QUICK, async () => {
    const p = await goodPage();
    // the overview cannot be read, so the page asks the short check, which hangs
    await p.answers([[OVERVIEW, () => ({ success: true, overview: { ...whole(p.t), week: null, line: null } })]]);
    await p.pass(60000);
    const asks = p.asks(LOCAL);
    assert.ok(asks.length >= 5, asks.length + ' questions in a minute');
    asks.slice(1).forEach((ask, i) => {
        const gap = ask.from - asks[i].from;
        assert.ok(gap >= 9000 && gap <= 10000, 'the usual wait of 9 s, then the next 5 s round: ' + gap);
        assert.equal(asks[i].stopped, true, 'one question at a time');
    });
});

test('the age of the short check counts from the question, so a slow answer never reads newer than it is', QUICK, async () => {
    const p = await goodPage();
    await p.answers([]);
    // the panel says that the database answers again, after one good answer
    p.run("mt.localMode = 'back'; mt.localVotes = [{ at: 1, seen: mtNow(), ok: true }]; mtLocalSync()");
    const ask = p.last(LOCAL), made = p.t;
    await p.pass(6000);
    await ask.answer(local(made, true));
    await p.pass(4500);
    assert.match(p.panel(), /Read 10 s ago from the admin server's own files and checks/);
});

test('the panel says that it could not be updated only when a question got no answer', QUICK, async () => {
    const p = await goodPage();
    await p.answers([[OVERVIEW, () => ({ success: true, overview: { ...whole(p.t), week: null, line: null } })]]);
    // a real 5 s round comes a little early or late, so the next question goes out 30 to 35 s after the last one
    let n = 0;
    p.timers.forEach((x) => { if (x.every) Object.defineProperty(x, 'ms', { get: () => 5000 + [0.4, -0.3, 0.2, -0.3][n++ % 4] }); });
    const said = [];
    const walk = async (ms, answering) => {
        for (let t = 0; t < ms; t += 100) {
            await p.pass(100);
            const ask = p.last(LOCAL);
            if (ask && /could not be updated/.test(p.panel() || '')) said.push(p.mono - ask.from);
            if (answering && ask && !ask.done && p.mono - ask.from >= 1500) await ask.answer(local(p.t, true));
        }
    };
    await walk(180000, true);
    assert.ok(p.asks(LOCAL).length >= 5, p.asks(LOCAL).length + ' questions');
    assert.deepEqual(said, [], 'every question was answered in 1.5 s');
    // now a question gets no answer
    await walk(60000, false);
    assert.match(p.panel(), /This panel could not be updated for (1 min|\d+ s)\. The page keeps trying\./);
    // a PC that was asleep: the answer on the page is old, and it says so at once
    await walk(40000, true);
    assert.doesNotMatch(p.panel(), /could not be updated/);
    p.mono += 7200000;
    p.run('mtLocalPaint()');
    assert.match(p.panel(), /could not be updated for 2 h/);
});

test('after the database is back an overview that keeps running out of time reads as parts not read, and the evidence stays', QUICK, async () => {
    const p = await goodPage();
    let answers = false;
    // the database hangs and then works again, but the overview never answers in this whole time
    await p.answers([[LOCAL, () => local(p.t, answers)]]);
    await p.pass(40000);
    assert.equal(p.run('mt.localMode'), 'down');
    answers = true;
    await p.pass(120000);
    assert.equal(p.run('mt.localMode'), 'partial');
    assert.equal(p.head(), 'The database answers, but parts of this page could not be read.');
    assert.match(p.panel(), /could not read the Maintenance overview\./);
    assert.match(p.panel(), /What the servers showed Read (just now|\d+ s ago) from the admin server's own files and checks, not from the database\. the admin server: /);
    assert.doesNotMatch(p.panel(), /is reading|has read the Maintenance overview again/);
    // a whole overview ends it
    await p.answers([[LOCAL, () => local(p.t, true)], [OVERVIEW, () => ({ success: true, overview: whole(p.t) })]]);
    await p.pass(20000);
    assert.deepEqual([p.run('mt.localMode'), p.panel(), p.head()], [null, null, FINE]);
});

test('while the overview could not be read the timeline says when its Health checks lane was read', QUICK, async () => {
    const p = await goodPage();
    const now = p.lane();
    assert.deepEqual(now, ['Past 7 days, recorded', 'Health checks of the past 7 days in 3 hour blocks: no failed check']);
    const clock = p.run("miAt(new Date().toISOString())");
    await p.pass(10000);
    assert.deepEqual(p.lane(), now, 'an overview request that is still out changes nothing');
    await p.pass(8000);
    assert.deepEqual(p.lane(), ['Health checks read ' + clock, now[1] + ', read ' + clock]);
    // Check now brings no new lane, so the words stay
    p.run('mtCheckNow()');
    await p.last(CHECK).answer({ success: true, run: {}, status: status(p.t) });
    assert.equal(p.head(), FINE);
    assert.equal(p.lane()[0], 'Health checks read ' + clock);
    // days later the words name the day
    const late = p.run('miAt(new Date(Date.now() - 18000).toISOString())');
    assert.equal(late, clock);
    p.t += 3 * 86400000;
    await p.pass(60000);
    assert.match(p.lane()[0], /^Health checks read on /);
    // the overview is read again: the lane is current
    await p.answers([[OVERVIEW, () => ({ success: true, overview: whole(p.t) })]]);
    await p.pass(10000);
    assert.doesNotMatch(p.lane().join(' '), /read (at|on) /);
});

test('a lane that was never read says that it could not be read, not that it is loading', QUICK, async () => {
    const p = browser();
    await p.open();
    assert.match(p.lane()[1], /: Loading$/);
    await p.pass(8000);
    assert.match(p.lane()[1], /: Could not be read just now$/);
    assert.doesNotMatch(p.lane()[0], /read (at|on)/);
});

test('the button in the header asks every 20 seconds, so an outage is on every page within that time', QUICK, async () => {
    const p = browser();
    p.run('refreshMaintenanceDot()');
    await p.last(STATUS).answer({ success: true, status: status(p.t - 60000) });
    let cut = false;
    await p.answers([[STATUS, () => ({ success: true, status: status(p.t - 1000, cut ? 'db' : undefined) })]]);
    const before = p.asks(STATUS).length;
    await p.pass(60000);
    assert.equal(p.asks(STATUS).length - before, 3);
    assert.equal(p.button()[0], 'ok');
    cut = true;
    await p.pass(20000);
    assert.equal(p.button()[0], 'fault');
    cut = false;
    await p.pass(20000);
    assert.equal(p.button()[0], 'ok');
});

test('when the database stops or comes back, the other pages read their lists at once and once more, and not without a change', QUICK, async () => {
    const p = browser();
    p.run('var dashboardBoard = { reads: 0, again() { this.reads += 1; } }; refreshMaintenanceDot()');
    await p.last(STATUS).answer({ success: true, status: status(p.t - 60000) });
    const reads = () => [p.run('dashboardBoard.reads'), p.asks('/aiops/status').length];
    assert.deepEqual(reads(), [0, 0], 'the first answer is no change');
    const say = async (down) => { p.run('refreshMaintenanceDot(true)'); await p.last(STATUS).answer({ success: true, status: status(p.t - 1000, down) }); };
    await say('questions');
    assert.deepEqual(reads(), [0, 0], 'another step that fails says nothing about the database');
    // these lists come from the database, so the server answers them with an error while it is down
    const refused = async () => { for (const part of ['/aiops/status', LIST]) for (const ask of p.asked) if (!ask.done && ask.url.includes(part)) await ask.answer({ error: 'x' }, 500); };
    await say('db');
    await refused();
    assert.deepEqual(reads(), [1, 1]);
    await p.pass(5000);
    await refused();
    assert.deepEqual(reads(), [2, 2]);
    await say('db');
    await p.pass(5000);
    assert.deepEqual(reads(), [2, 2], 'still down');
    const stopped = status(p.t - 1000, 'start');
    stopped.lastRun.steps[1].state = 'skipped';
    p.run('refreshMaintenanceDot(true)');
    await p.last(STATUS).answer({ success: true, status: stopped });
    await p.pass(5000);
    assert.deepEqual(reads(), [2, 2], 'a check that stopped before the database says nothing about it');
    await say();
    await p.pass(5000);
    assert.deepEqual(reads(), [4, 4]);
    // signed out meanwhile: nothing is asked
    await say('db');
    p.run("sessionStorage.removeItem('loggedUser')");
    await p.pass(5000);
    assert.deepEqual(reads(), [5, 5]);
});

test('on the open Maintenance page a database that stops or comes back renews the map and the incidents at once', QUICK, async () => {
    const p = await goodPage();
    const count = () => [p.asks(HEALTH).length, p.asks(LIST).length];
    const read = async (down) => { p.run("mtLoad('overview')"); await p.last(OVERVIEW).answer({ success: true, overview: whole(p.t - 1000, down) }); };
    const start = count();
    await read();
    assert.deepEqual(count(), start);
    // a health request from before the change is still out: it must not keep the new one back
    p.run("mtLoad('health')");
    await read('db');
    assert.deepEqual(count(), [start[0] + 2, start[1] + 1]);
    assert.match(p.map('database'), /^fail: /);
    await p.last(HEALTH).answer(healthy(p.t));
    // both come from the database, so the server answers them with an error now
    await p.last('/aiops/status').answer({ error: 'x' }, 500);
    await p.last(LIST).answer({ error: 'x' }, 500);
    const down = count();
    await read();
    assert.deepEqual(count(), [down[0] + 1, down[1] + 1]);
    assert.match(p.map('database'), /^ok: /);
    assert.equal(p.head(), FINE);
});

// ---- the server gives no answer at all ----

const LIVE = '/hardware/live', WATCHED = ['tablets', 'admin', 'kiosk', 'database', 'email', 'tree'];
// Every source of the page answers at once, until out(address) names how it does not: 'lost' (no connection), 'hangs' or an
// error status. more: other answers, by the part of the address
function serve(p, out = () => null, more = {}) {
    const table = { [OVERVIEW]: () => ({ success: true, overview: whole(p.t - 60000) }), [HEALTH]: () => healthy(p.t), [LIVE]: () => ({ success: true, live: { cpu: 12 } }),
        '/aiops/status': () => ({ success: true, status: {} }), [LIST]: () => ({ success: true, incidents: [] }), [STATUS]: () => ({ success: true, status: status(p.t - 60000) }), ...more };
    p.server = async () => {
        for (const ask of p.asked) {
            if (ask.done || ask.seen) continue;
            ask.seen = true;
            const how = out(ask.url), part = Object.keys(table).find((x) => ask.url.includes(x));
            if (how === 'lost') await ask.fail();
            else if (Number(how)) await ask.answer({ error: 'x' }, how);
            else if (!how && part) await ask.answer(table[part]());
        }
    };
    return p.server();
}
async function servedPage(more) {
    const p = browser();
    await p.open();
    await serve(p, undefined, more);
    await p.pass(1000);
    assert.deepEqual([p.head(), p.map('kiosk'), p.map('tablets')], [FINE, 'ok: Running', 'ok: Online']);
    return p;
}
const boxes = (p) => WATCHED.map((id) => p.map(id));
// what the boxes say in the silence: the admin server is the one that gives no answer. An answer with an error is an answer.
// None of them is red: whether the server or the network of the person who reads is down is not known
const silent = (how) => WATCHED.map((id) => (id === 'admin' && how !== 500 ? 'idle: Not answering' : 'idle: Not known'));
const NO_ANSWER = /: the server did not answer\.$/;

test('when the server gives no answer, every box that a check watches is not known, from the same moment as the line at the top', QUICK, async () => {
    for (const how of ['lost', 500, 'hangs']) {
        // the answers stop at another moment between two rounds of the page
        for (const wait of [0, 4000, 9000]) {
            const p = await servedPage(), before = boxes(p), name = how + ' after ' + wait;
            await p.pass(wait);
            await serve(p, () => how);
            let since = 0;
            for (let s = 0; s < 90; s++) {
                await p.pass(1000);
                if (!NO_ANSWER.test(p.head())) { assert.deepEqual(boxes(p), before, name + ': nothing is emptied before'); continue; }
                since += 1;
                assert.deepEqual(boxes(p), silent(how), name + ', second ' + s);
                assert.deepEqual([p.map('archive'), p.map('pledge')], ['idle: Not monitored', 'idle: Not monitored'], 'nothing watches these two');
                // the dashed frame says that no check watches a box: only these two have it
                assert.deepEqual(WATCHED.concat('archive', 'pledge').filter((id) => p.run('!!mt.el.node["' + id + '"].dataset.k')), ['archive', 'pledge'], name + ', second ' + s);
                assert.equal(p.run('mt.el.node.pc.dataset.s'), 'idle');
            }
            assert.ok(since > 70, name + ': ' + since + ' seconds');
        }
    }
});

test('the button in the header is red while the database is down and grey while the server is silent, in both orders, and so is the map until the page itself asked the database', QUICK, async () => {
    const down = () => ({ success: true, overview: whole(p.t - 1000, 'db') });
    const p = await servedPage();
    const page = () => [p.button()[0], p.map('database').split(':')[0]];
    const both = async (out, bad) => {
        await serve(p, out || undefined, bad ? { [OVERVIEW]: down, [STATUS]: () => ({ success: true, status: status(p.t - 1000, 'db') }) } : {});
        await p.pass(30000);
        return page();
    };
    assert.deepEqual(await both(null, true), ['fault', 'fail']);
    assert.deepEqual(await both(() => 'lost'), ['off', 'idle'], 'the server is silent while the database was down');
    assert.deepEqual(await both(null, true), ['fault', 'fail'], 'it answers again and the database is still down');
    assert.deepEqual(await both(() => 'lost'), ['off', 'idle']);
    assert.deepEqual(await both(), ['ok', 'ok']);
    // the same on another page, where only the button asks (from the sign in on, every 20 seconds)
    p.leave(); p.run('refreshMaintenanceDot()');
    assert.equal((await both(null, true))[0], 'fault');
    assert.equal((await both(() => 'lost'))[0], 'off');
    assert.equal((await both(null, true))[0], 'fault');
    assert.equal((await both())[0], 'ok');
});

test('a server that falls silent while the database was down is not known like in every other silence, and amber again with its first answer', QUICK, async () => {
    for (const how of ['lost', 500, 'hangs']) {
        const p = await servedPage(), away = { [LOCAL]: () => local(p.t, false), [OVERVIEW]: () => ({ success: true, overview: whole(p.t - 60000) }) };
        const page = () => [p.button()[0], p.map('database'), p.run('mt.el.band.dataset.s'), p.id('mt-pill').hidden ? null : p.id('mt-pill-word').textContent];
        const AMBER = ['warn', 'warn: Not reachable', 'warn', 'Needs a look'];
        // the check from before passed, so only the question of the page itself knows that the database is away
        await serve(p, (url) => (url.includes(LIST) ? 500 : null), away);
        await p.pass(70000);
        assert.deepEqual(page(), AMBER, how);
        assert.match(p.head(), /the database is not reachable/);
        assert.match(p.panel(), /Database not reachable/);
        await serve(p, () => how);
        let since = 0;
        for (let s = 0; s < 90; s++) {
            await p.pass(1000);
            if (!NO_ANSWER.test(p.head())) { assert.deepEqual(page(), AMBER, `${how}, second ${s}: nothing changes before`); continue; }
            since += 1;
            assert.deepEqual([boxes(p), page()[0], page()[2], page()[3]], [silent(how), 'off', 'off', null], `${how}, second ${s}`);
            assert.doesNotMatch(p.run('mtStepCards().map((c) => c.text).join()'), /reachable/i, `${how}, second ${s}`);
            // the panel tells its last answer as one from before
            assert.match(p.panel(), /The database was not reachable.*The page has no new answer from the server, so nobody knows how the database is now\./);
            assert.equal(p.id('mt-local').style.borderColor, 'var(--l3-card-edge)', 'no amber edge');
            assert.doesNotMatch(p.panel(), /Database not reachable|Your next step|show now|cannot be made now|until the database is back/);
        }
        assert.ok(since > 60, how + ': ' + since + ' seconds');
        // it answers again and the database is still away: amber with that answer, and never green before
        await serve(p, (url) => (url.includes(LIST) ? 500 : null), away);
        for (let ms = 0; ms < 12000; ms += 100) { await p.pass(100); if (!NO_ANSWER.test(p.head())) assert.deepEqual(page(), AMBER, `${how}, ${ms} ms after`); }
        assert.match(p.panel(), /Database not reachable/);
        assert.equal(p.id('mt-local').style.borderColor, '');
        await serve(p, undefined, { [LOCAL]: () => local(p.t, true) });
        await p.pass(45000);
        assert.deepEqual([page()[0], p.map('database'), p.panel()], ['ok', 'ok: Running', null], how);
    }
});

test('every silence says where to look, for a reader at the server PC and at another one, and an answer with an error does not', QUICK, async () => {
    const HELP = / If this lasts, look whether this PC is on the network, and whether the server PC is on, signed in to Windows and on the network\. If they are, call IT support\.$/;
    for (const how of ['lost', 500, 'hangs']) {
        for (const answers of [true, false]) { // the database before the silence
            const p = await servedPage(), sub = () => p.id('mt-verdict-sub').innerHTML, name = `${how}, database ${answers}`;
            await serve(p, undefined, { [LOCAL]: () => local(p.t, answers) });
            await p.pass(70000);
            assert.doesNotMatch(sub(), /call IT/, name);
            await serve(p, () => how);
            await p.pass(40000);
            assert.match(p.head(), NO_ANSWER, name);
            assert.equal(HELP.test(sub()), how !== 500, `${name}: ${sub()}`);
            await serve(p);
            await p.pass(20000);
            assert.doesNotMatch(sub(), /call IT/, `${name}, after it`);
        }
    }
    // the readings of the PC still come, so the server answers and only one page of it is late
    const p = await servedPage();
    await serve(p, (url) => (url.includes(OVERVIEW) ? 'hangs' : null));
    await p.pass(40000);
    assert.match(p.head(), NO_ANSWER);
    assert.doesNotMatch(p.id('mt-verdict-sub').innerHTML, /call IT/);
});

test('with the first answer after the silence the line at the top and the whole map are normal again, without waiting for their rounds', QUICK, async () => {
    for (const how of ['lost', 500, 'hangs']) {
        for (const wait of [19000, 61000, 78000]) {
            const p = await servedPage(), before = boxes(p), name = how + ' for ' + wait;
            await serve(p, () => how);
            await p.pass(wait);
            assert.match(p.head(), NO_ANSWER, name);
            await serve(p);
            let line = null, map = null;
            for (let ms = 0; ms < 20000; ms += 100) {
                await p.pass(100);
                if (line === null && p.head() === FINE) line = ms;
                if (map === null && boxes(p).join() === before.join()) map = ms;
            }
            assert.equal(map, line, name);
            // a request that hangs holds its turn for up to 8 s
            assert.ok(line <= (how === 'hangs' ? 10000 : 5000), name + ': ' + line + ' ms');
        }
    }
});

test('after a short silence the last System Health answer counts again while the new one is still out, and after a long one it does not', QUICK, async () => {
    const p = await servedPage();
    // the third time, the answer after the long silence is the one that counts
    for (const [wait, said] of [[19000, 'ok: Online'], [70000, 'idle: Not checked'], [19000, 'ok: Online']]) {
        await serve(p, () => 'lost');
        await p.pass(wait);
        assert.equal(p.map('tablets'), 'idle: Not known');
        await serve(p, (url) => (url.includes(HEALTH) ? 'hangs' : null));
        await p.pass(5000);
        assert.deepEqual([p.head(), p.map('tablets')], [FINE, said], wait + ' ms');
        await p.last(HEALTH).answer(healthy(p.t));
        assert.equal(p.map('tablets'), 'ok: Online');
    }
});

test('one lost request empties nothing on the map while the other sources answer', QUICK, async () => {
    for (const [part, how] of [[OVERVIEW, 'lost'], [OVERVIEW, 500], [LIVE, 'lost'], [LIST, 'lost']]) {
        const p = await servedPage();
        await serve(p, (url) => (url.includes(part) ? how : null));
        for (let s = 0; s < 45; s++) {
            await p.pass(1000);
            // System Health and the PC readings still answer
            assert.deepEqual([p.map('tablets'), p.map('ai')], ['ok: Online', 'ok: Ready'], part + ', second ' + s);
            assert.equal(p.map('kiosk'), 'ok: Running');
        }
        assert.equal(NO_ANSWER.test(p.head()), part === OVERVIEW);
    }
});

test('the map does not wait for the next round when the overview fails before the PC readings do', QUICK, async () => {
    const p = await servedPage();
    await serve(p, () => 'hangs');
    p.run("mtLoad('overview'); mtLoad('live')");
    await p.last(OVERVIEW).fail();
    assert.match(p.map('kiosk'), /^ok: /, 'the server may still answer the other question');
    await p.last(LIVE).fail();
    assert.equal(p.map('kiosk'), 'idle: Not known');
});

test('an old answer leaves no box green either, by the 3 minutes of the line at the top', QUICK, async () => {
    const p = await servedPage(), at = p.run('mt.stateReadAt'), before = boxes(p);
    for (const [ms, old] of [[179000, false], [181000, true], [-179000, false], [-181000, true]]) {
        p.t = at + ms;
        p.run('mtPaint()');
        assert.equal(/^It is not known if visitors can sign off now: the last answer/.test(p.head()), old, ms + ' ms');
        // the words of a box can name a time, so only "Not known" is compared
        assert.deepEqual(boxes(p).map((b) => b === 'idle: Not known'), before.map(() => old), ms + ' ms');
    }
});

test('an old answer with a fault also leaves the two boxes that no check watches as they are', QUICK, async () => {
    const p = await servedPage(), bad = () => { const o = whole(p.t); o.lastRun.steps.find((x) => x.key === 'db').state = 'down'; return { success: true, overview: o }; };
    await serve(p, undefined, { [OVERVIEW]: bad });
    await p.pass(12000);
    assert.match(p.map('pledge'), /^warn: /);
    p.t += 181000;
    p.run('mtPaint()');
    assert.deepEqual([p.map('pledge'), p.map('archive'), p.map('database')], ['idle: Not monitored', 'idle: Not monitored', 'idle: Not known']);
});

test('while the server is silent an open incident colours no box, a part that is switched off stays away, and the panel of a box says nothing good', QUICK, async () => {
    const off = (p) => { const h = healthy(p.t); h.health.checks.find((c) => c.key === 'ollama').status = 'off'; return h; };
    const down = { id: 7, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open', title: 'Kiosk server down', opened_at: iso(AT - 600000), last_seen_at: iso(AT) };
    const p = browser();
    await p.open();
    await serve(p, undefined, { [HEALTH]: () => off(p), [LIST]: () => ({ success: true, incidents: [down] }) });
    await p.pass(1000);
    const gone = () => p.run("mt.el.node.ai.classList.contains('is-gone')");
    assert.deepEqual([p.map('kiosk'), gone()], ['fail: Fault open', true]);
    p.run("miShowPart('tablets')");
    const tone = () => p.run("document.getElementById('mt-fault').dataset.tone");
    assert.equal(tone(), 'green');
    await serve(p, () => 'lost');
    // also after System Health itself was asked and gave no answer
    for (const ms of [15000, 60000]) {
        await p.pass(ms);
        assert.deepEqual([p.map('kiosk'), gone(), tone()], ['idle: Not known', true, 'grey'], ms + ' ms');
        assert.doesNotMatch(p.id('mt-f-body').textContent, /Its last check passed/);
    }
    // the first answers are there and System Health is still out
    await serve(p, (url) => (url.includes(HEALTH) ? 'hangs' : null), { [LIST]: () => ({ success: true, incidents: [down] }) });
    await p.pass(5000);
    assert.deepEqual([p.map('database'), p.map('tablets'), gone()], ['ok: Running', 'idle: Not checked', true]);
});

test('while the server is silent the panel of a box says "Not known" like its box, and never that nothing is flagged', QUICK, async () => {
    const NAMES = [...WATCHED, 'pc'];
    for (const how of ['lost', 500, 'hangs']) {
        const p = await servedPage(), text = (id) => p.id(id).textContent.replace(/<[^>]*>/g, '');
        const said = (part) => { p.run(`miShowPart('${part}')`); return [text('mt-f-tag'), text('mt-f-body')]; };
        assert.deepEqual(said('kiosk').map((t) => /Nothing flagged/.test(t)), [true, true]);
        await serve(p, () => how);
        await p.pass(30000);
        for (const part of NAMES) {
            const [tag, body] = said(part);
            const now = part === 'admin' && how !== 500 ? 'Not answering' : 'Not known';
            assert.equal(tag, now, how + ' ' + part);
            assert.ok(body.includes(now + '. The page has no new answer from the server.'), how + ' ' + part);
            assert.doesNotMatch(body, /Nothing flagged|Not checked|normal|passed/, how + ' ' + part);
        }
        // no check watches these two, and that is true also now
        for (const part of ['archive', 'pledge']) assert.equal(said(part)[0], 'Not monitored');
        await serve(p);
        await p.pass(20000);
        assert.deepEqual(said('kiosk').map((t) => /Nothing flagged/.test(t)), [true, true], how + ': it is known again');
    }
});

test('an empty list of faults does not say "Nothing yet" while the server gives no answer', QUICK, async () => {
    for (const how of ['lost', 500, 'hangs']) {
        const p = await servedPage(), feed = () => p.id('mt-feed-list').textContent;
        assert.match(feed(), /^All 5 checks passed/, 'the only row of the list');
        await serve(p, () => how);
        let since = 0;
        for (let s = 0; s < 60; s++) {
            await p.pass(1000);
            if (!NO_ANSWER.test(p.head())) continue;
            since += 1;
            assert.equal(feed(), 'Could not be read just now.', how + ', second ' + since);
        }
        assert.ok(since > 40, how);
        await serve(p);
        await p.pass(12000);
        assert.match(feed(), /^All 5 checks passed/, how);
        // the list was read again, so "nothing" would be true now
        assert.equal(p.run('miNoFeedRows()').startsWith('Nothing yet.'), true, how);
    }
});

test('the box of a database that was away before the silence says "Not known" on the map and in its panel', QUICK, async () => {
    const p = await servedPage();
    p.run("mt.local = { database: { answers: false, reason: 'ECONNREFUSED', kind: 'unreachable' } }; mt.localMode = 'down'");
    await serve(p, () => 'lost');
    await p.pass(15000);
    assert.deepEqual([p.map('database'), p.map('kiosk')], ['idle: Not known', 'idle: Not known']);
    p.run("miShowPart('database')");
    assert.match(p.id('mt-f-body').innerHTML, /<b>Not known\.<\/b> The page has no new answer from the server\./);
    p.run("mt.localMode = 'mixed'; mtPaint()");
    assert.match(p.panel(), /The database came and went.*The database came and went: some of its last checks/);
});

test('the live twin follows the map while the server is silent, and a past moment of the playback stays', QUICK, async () => {
    const devices = [{ device_id: 'a', name: 'Front desk', online: true, seconds_ago: 5, battery_level: 80 }, { device_id: 'b', name: 'Garden', online: false, seconds_ago: 900 }];
    const named = (p) => { const h = healthy(p.t); Object.assign(h.health.checks.find((c) => c.key === 'tablets'), { detail: { devices } }); return h; };
    const p = browser();
    await p.open();
    p.run("mt.twin = { paint: (m) => { mt.seen = m; }, setBars() {}, stopMotion() {}, play: (list) => { mt.lines = (mt.lines || 0) + list.length; }, dotsBusy: () => [], dotIds: () => [], setAvoid() {}, setMore() {} }");
    await serve(p, undefined, { [HEALTH]: () => named(p) });
    await p.pass(1000);
    const said = (id) => p.run(`[mt.seen.parts.${id}.s, mt.seen.parts.${id}.title || '', mt.seen.parts.${id}.sub].join(' | ')`);
    assert.deepEqual([said('t1'), said('t2'), said('kiosk'), said('admin')], ['ok | Front desk | Online · 80%', 'warn | Garden | Last seen 15 min ago', 'ok |  | Running', 'ok |  | Answering']);
    // only the overview has no answer: the admin server still answers the other questions
    await serve(p, (url) => (url.includes(OVERVIEW) ? 500 : null), { [HEALTH]: () => named(p) });
    await p.pass(15000);
    assert.deepEqual([said('t1'), said('kiosk'), said('admin')], ['ok | Front desk | Online · 80%', 'ok |  | Running', 'ok |  | Running']);
    await serve(p, () => 'lost');
    for (const ms of [15000, 60000]) {
        await p.pass(ms);
        assert.deepEqual([said('t1'), said('t2'), said('kiosk'), said('db'), said('tree')], ['off | Front desk | Not known', 'off | Garden | Not known', 'off |  | Not known', 'off |  | Not known', 'off |  | Not known'], ms + ' ms');
        assert.deepEqual([said('admin'), p.map('admin')], ['off |  | Not answering', 'idle: Not answering'], 'the one that does not answer');
        // a view that is opened now draws no coloured line for checks and heartbeats from before
        p.run('mt.twinSeen = null; mt.lines = 0; mtTwinRepaint()');
        assert.equal(p.run('mt.lines'), 0, ms + ' ms');
    }
    // an answer with an error: the map and the twin do not call it "Not answering"
    await serve(p, () => 500);
    await p.pass(15000);
    assert.deepEqual([said('admin'), p.map('admin')], ['off |  | Not known', 'idle: Not known']);
    // the first answers are there and System Health is still out: the tablets keep their stands
    await serve(p, (url) => (url.includes(HEALTH) ? 'hangs' : null));
    await p.pass(5000);
    assert.deepEqual([said('t1'), said('t2'), said('admin')], ['off | Front desk | Not checked', 'off | Garden | Not checked', 'ok |  | Answering']);
    await p.last(HEALTH).answer(named(p));
    assert.equal(said('t1'), 'ok | Front desk | Online · 80%');
    // the playback shows how it was then
    p.run("maintenancePlayback.model = () => ({ twin: 'then' }); mt.play = { data: {}, t: 1 }; mtTwinRepaint()");
    await p.pass(15000);
    assert.equal(p.run('mt.seen'), 'then');
});

test('a page that is opened after the status could not be read shows no green of before, although its PC readings are still there', QUICK, async () => {
    const p = await servedPage();
    p.leave();
    await serve(p, () => 'hangs');
    p.run('refreshMaintenanceDot(true)');
    await p.pass(8000);
    await p.open();
    assert.match(p.head(), NO_ANSWER);
    assert.deepEqual(boxes(p), silent('hangs'));
});
test('a second silence says that the server did not answer, and no old answer about the database says that it does', QUICK, async () => {
    const LOCALS = { [LOCAL]: () => local(p.t, true) };
    let p;
    for (const how of ['lost', 'hangs']) {
        for (let wait = 0; wait < 10; wait++) {
            p = await servedPage(LOCALS);
            await p.pass(wait * 1000);
            await serve(p, () => how, LOCALS);
            await p.pass(26000);
            assert.match(p.head(), NO_ANSWER);
            await serve(p, undefined, LOCALS);
            await p.pass(14000);
            await serve(p, () => how, LOCALS);
            await p.pass(30000);
            const name = how + ' after ' + wait + ' s';
            for (let s = 0; s < 30; s++) {
                await p.pass(1000);
                assert.match(p.head(), NO_ANSWER, name + ', second ' + s);
                assert.deepEqual([p.map('admin'), p.map('database')], ['idle: Not answering', 'idle: Not known'], name);
            }
        }
    }
});

test('while the question about the database is still answered, the server is not called silent', QUICK, async () => {
    const p = await servedPage(), LOCALS = { [LOCAL]: () => local(p.t, true) };
    // a database that hangs holds the overview and the readings back, and this one needs no database
    await serve(p, (url) => (url.includes(LOCAL) ? null : 'hangs'), LOCALS);
    await p.pass(30000);
    for (let s = 0; s < 40; s++) {
        await p.pass(1000);
        assert.notEqual(p.map('admin'), 'idle: Not answering', 'second ' + s);
        assert.equal(p.run('mt.silent'), false);
    }
    // and when that one stops too, it is, with the first of its questions that brings no answer
    await serve(p, () => 'lost');
    const at = p.mono;
    while (p.map('admin') !== 'idle: Not answering' && p.mono < at + 30000) await p.pass(100);
    assert.ok(p.mono - at <= 9100, p.mono - at + ' ms');
});

test('an answer about the database from long ago does not hold the map back when the server hangs', QUICK, async () => {
    const LOCALS = { [LOCAL]: () => local(p.t, true) };
    const p = await servedPage(LOCALS);
    // the overview fails for a moment, so the page asks about the database and gets its answer
    await serve(p, (url) => (url.includes(OVERVIEW) ? 500 : null), LOCALS);
    await p.pass(15000);
    await serve(p, undefined, LOCALS);
    await p.pass(45000);
    assert.equal(p.run('mt.localHeard'), true);
    assert.ok(p.mono - p.run('mt.localAt') > 20000);
    await serve(p, () => 'hangs', LOCALS);
    for (let s = 0; s < 20 && !NO_ANSWER.test(p.head()); s++) await p.pass(1000);
    assert.match(p.head(), NO_ANSWER);
    assert.deepEqual(boxes(p), silent('hangs'));
});

test('an error as the answer to the PC readings is an answer, so one lost overview does not call the admin server silent', QUICK, async () => {
    const p = await servedPage();
    await serve(p, (url) => (url.includes(LIVE) ? 500 : null));
    await p.pass(12000);
    await serve(p, (url) => (url.includes(LIVE) ? 500 : url.includes(OVERVIEW) ? 'lost' : null));
    await p.pass(12000);
    assert.equal(p.map('admin'), 'idle: Not known');
    assert.equal(p.run('mt.twinIn.lost'), false);
    // the other way round too: the overview answers with an error and the readings are lost
    await serve(p, (url) => (url.includes(LIVE) ? 'lost' : url.includes(OVERVIEW) ? 500 : null));
    await p.pass(12000);
    assert.deepEqual([p.map('admin'), p.run('mt.twinIn.lost')], ['idle: Not known', false]);
});

test('a list of faults that needs 12 seconds is still read, and in a silence it is asked again soon', QUICK, async () => {
    const down = { id: 7, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open', title: 'Kiosk server down', opened_at: iso(AT - 600000), last_seen_at: iso(AT) };
    const p = browser();
    await p.open();
    await serve(p, (url) => (url.includes(LIST) ? 'hangs' : null));
    await p.pass(12000);
    const ask = p.last(LIST);
    assert.equal(ask.stopped, undefined, 'the request is still out');
    await ask.answer({ success: true, incidents: [down] });
    assert.deepEqual([p.run('incidentsList.length'), p.run('incidentsError'), p.map('kiosk')], [1, null, 'fail: Fault open']);
    await serve(p, () => 'hangs');
    await p.pass(60000);
    const last = p.last(LIST);
    await p.pass(38000);
    assert.notEqual(p.last(LIST), last);
    assert.ok(p.asks(LIST).slice(-3, -1).every((x) => x.stopped && x.from > 0));
    p.run('loadIncidents(true)');
    const from = p.last(LIST);
    await p.pass(8500);
    assert.equal(from.stopped, true, 'given up after 8 seconds while nothing answers');
});

test('after the server went silent, a list that fails on another page does not paint the old green header again', QUICK, async () => {
    const p = await servedPage();
    assert.deepEqual(p.button().slice(0, 1), ['ok']);
    await serve(p, () => 'lost');
    await p.pass(12000);
    const away = p.button();
    assert.notEqual(away[0], 'ok');
    p.leave();
    p.run('refreshIncidentsBadge(true)');
    await p.flush();
    await p.server();
    assert.equal(p.last('/aiops/status').done, true);
    assert.deepEqual(p.button(), away);
});

test('after one lost overview the header on the next page is right with the first answer there', QUICK, async () => {
    const down = { id: 7, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open', title: 'Kiosk server down', opened_at: iso(AT - 600000), last_seen_at: iso(AT) };
    for (const how of ['lost', 500]) for (const [incidents, colour] of [[[], 'ok'], [[down], 'fault']]) {
        const p = await servedPage();
        await serve(p, (url) => (url.includes(OVERVIEW) ? how : null));
        await p.pass(11000);
        assert.notEqual(p.button()[0], 'ok');
        p.leave();
        await serve(p, undefined, { [LIST]: () => ({ success: true, incidents }), '/aiops/status': () => ({ success: true, status: { enabled: true, counts: { open: incidents.length, critical: incidents.length } } }) });
        p.run('refreshIncidentsBadge(true)');
        await p.server(); await p.flush(); await p.server(); await p.flush();
        assert.equal(p.button()[0], colour, how + ': the server answers and the state it kept is a few seconds old');
    }
});

test('after a silence on another page the header is asked for again with the first answer, not a minute later', QUICK, async () => {
    const p = await servedPage();
    p.leave();
    await serve(p, () => 'lost');
    p.run('refreshMaintenanceDot(true); refreshIncidentsBadge(true)');
    await p.server(); await p.flush();
    assert.notEqual(p.button()[0], 'ok');
    await serve(p);
    p.run('refreshIncidentsBadge(true)');
    await p.server(); await p.flush(); await p.server(); await p.flush();
    assert.equal(p.button()[0], 'ok');
});

test('a slow list of faults still comes, and one from before a silence does not hold the next one back', QUICK, async () => {
    const p = await servedPage(), asked = p.asks(LIST).length;
    await serve(p, (url) => (url.includes(LIST) ? 'hangs' : null));
    p.run('loadIncidents(true)');
    await p.pass(40000);
    assert.equal(p.asks(LIST).length, asked + 1);
    assert.equal(p.run('incidentsError'), null, 'a list that needs 40 seconds is not given up');
    const q = await servedPage(), named = (title) => ({ success: true, incidents: [{ id: 7, detector: 'errors', kind: 'burst', severity: 'warn', status: 'open', title, opened_at: iso(AT), last_seen_at: iso(AT) }] });
    await serve(q, (url) => (url.includes(LIST) ? 'hangs' : null));
    q.run('loadIncidents(true)');
    await q.server();
    const old = q.last(LIST);
    await serve(q, (url) => (url.includes(LIST) ? 'hangs' : 'lost'));
    await q.pass(11000);
    assert.equal(q.run('mt.silent'), true);
    await serve(q, undefined, { [LIST]: () => named('new') });
    old.done = true; // the server still holds the first question
    await q.pass(11000);
    assert.deepEqual([q.run('mt.silent'), q.run('incidentsLoading'), q.run('incidentsList.map((i) => i.title).join()')], [false, 0, 'new']);
    old.done = false;
    await old.answer(named('old'));
    await q.flush();
    assert.equal(q.run('incidentsList.map((i) => i.title).join()'), 'new', 'the old answer comes last and replaces nothing');
});

test('one overview that is refused or broken off while the PC readings fail does not empty the map', QUICK, async () => {
    for (const live of [500, 429, 'lost']) for (const how of [429, 404, 500, 'lost']) {
        const p = await servedPage(), LOCALS = { [LOCAL]: () => local(p.t, true) };
        await serve(p, (url) => (url.includes(LIVE) ? live : null), LOCALS);
        await p.pass(11000);
        assert.equal(p.asks(LOCAL).length, 0, 'the PC readings alone are no reason to ask about the database');
        await serve(p, (url) => (url.includes(LIVE) ? live : url.includes(OVERVIEW) ? how : null), LOCALS);
        for (let i = 0; i < 11 && p.run('mt.failed') !== true; i++) await p.pass(1000);
        assert.equal(p.run('mt.failed'), true);
        await serve(p, (url) => (url.includes(LIVE) ? live : null), LOCALS);
        await p.pass(1000);
        assert.equal(p.map('kiosk'), 'ok: Running', live + ', ' + how + ': the short check has answered, so the server does');
    }
});

test('what changed during a silence is never painted over with the state from before it', QUICK, async () => {
    const back = { [STATUS]: () => ({ success: true, status: status(AT, 'db') }) };
    const p = await servedPage();
    await serve(p, () => 'lost');
    await p.pass(26000);
    p.leave();
    const before = p.asks(STATUS).length;
    p.run('refreshIncidentsBadge(true)');
    await p.server(); await p.flush();
    assert.equal(p.asks(STATUS).length, before, 'no answer about the incidents is no sign that the server is back');
    // one lucky answer about the incidents, while the state still cannot be read
    await serve(p, (url) => (url.includes('/aiops/') ? null : 'lost'));
    p.run('refreshIncidentsBadge(true)');
    await p.server(); await p.flush();
    assert.notEqual(p.button()[0], 'ok');
    await serve(p, (url) => (url.includes(STATUS) ? 'hangs' : null));
    p.run('refreshIncidentsBadge(true)');
    await p.server(); await p.flush();
    assert.notEqual(p.button()[0], 'ok', 'the server is back, and the state is not here yet');
    await serve(p, undefined, back);
    await p.pass(8000); // the question that hangs is given up
    p.run('refreshIncidentsBadge(true)');
    await p.server(); await p.flush(); await p.server(); await p.flush();
    assert.equal(p.button()[0], 'fault');
    const asked = p.asks(STATUS).length;
    p.run('refreshIncidentsBadge(true)');
    await p.server(); await p.flush();
    assert.equal(p.asks(STATUS).length, asked, 'a state that was read is not asked for with every number in the menu');
});

test('while the new state is still on its way after a hang, the header does not show the old green in between', QUICK, async () => {
    for (let wait = 0; wait < 12; wait += 2) {
        const p = await servedPage();
        await p.pass(wait * 1000);
        await serve(p, () => 'hangs');
        await p.pass(26000);
        p.leave();
        // the server is back and answers about the incidents first
        await serve(p, (url) => (url.includes(STATUS) ? 'hangs' : null));
        p.run('refreshIncidentsBadge(true)');
        await p.server(); await p.flush();
        for (let s = 0; s < 8; s++) {
            assert.notEqual(p.button()[0], 'ok', `after ${wait} s, second ${s}`);
            await p.pass(1000);
        }
    }
});

test('of two questions of the header the older one changes nothing when it ends last', QUICK, async () => {
    const good = (p) => ({ success: true, status: status(p.t) }), bad = (p) => ({ success: true, status: status(p.t, 'db') });
    for (const [newer, colour, older] of [[bad, 'fault', (ask, p) => ask.answer(good(p))], [good, 'ok', (ask) => ask.fail()], [null, 'off', (ask, p) => ask.answer(good(p))]]) {
        const p = await goodPage();
        p.leave();
        const first = p.run('refreshMaintenanceDot(true)'), one = p.last(STATUS), second = p.run('refreshMaintenanceDot(true)');
        await (newer ? p.last(STATUS).answer(newer(p)) : p.last(STATUS).fail());
        await second;
        assert.equal(p.button()[0], colour);
        await older(one, p);
        await first;
        assert.equal(p.button()[0], colour);
    }
});

test('a page that was never opened: after one lost state the header is not asked for again and again', QUICK, async () => {
    const p = browser();
    await serve(p, (url) => (url.includes(STATUS) ? 'lost' : null));
    p.run('refreshMaintenanceDot(true)');
    await p.server(); await p.flush();
    await serve(p);
    p.run('refreshIncidentsBadge(true)');
    await p.server(); await p.flush(); await p.server(); await p.flush();
    const asked = p.asks(STATUS).length;
    p.run('refreshIncidentsBadge(true)');
    await p.server(); await p.flush();
    assert.deepEqual([asked, p.asks(STATUS).length], [2, 2]);
});

test('a button that waits for a new list of faults still gets it when a silence ends', QUICK, async () => {
    const p = await servedPage();
    await serve(p, (url) => (url.includes(LIST) ? 'hangs' : null));
    p.run('loadIncidents(true); loadIncidents(true)');
    await p.server();
    const asked = p.asks(LIST).length;
    p.asks(LIST).forEach((ask) => { ask.done = true; });
    await serve(p);
    p.run('loadIncidents(true, true)');
    await p.server(); await p.flush(); await p.server(); await p.flush();
    assert.equal(p.asks(LIST).length, asked + 2);
});

test('how long an answer about the database counts, and that a silence asks for the list of faults no more often', QUICK, async () => {
    const p = await servedPage();
    p.run('mt.failed = true; mt.failStatus = null; mt.live = null; mt.localHeard = true');
    for (const [ms, silentNow] of [[19000, false], [21000, true]]) {
        p.run('mt.localAt = mtNow() - ' + ms + '; mtPaint()');
        assert.equal(p.run('mt.silent'), silentNow, ms + ' ms');
    }
    const q = await servedPage();
    await serve(q, () => 'lost');
    const before = q.asks(LIST).length;
    await q.pass(60000);
    assert.ok(q.asks(LIST).length - before <= 2, 'its own round every 30 seconds');
    const during = q.asks(LIST).length;
    await serve(q);
    await q.pass(12000);
    assert.ok(q.asks(LIST).length > during, 'and at once when the server is back');
});

test('leaving the page in a hang and coming back shows no old green box, though the database was asked just before', QUICK, async () => {
    const p = await servedPage(), LOCALS = { [LOCAL]: () => local(p.t, true) };
    await serve(p, (url) => (url.includes(OVERVIEW) ? 500 : null), LOCALS);
    await p.pass(12000);
    assert.equal(p.run('mt.localHeard'), true);
    p.leave();
    await serve(p, () => 'lost', LOCALS);
    p.run('refreshMaintenanceDot(true)');
    await p.server();
    p.run("showPage('maintenance')");
    await p.flush();
    assert.deepEqual(boxes(p).filter((b) => b.startsWith('ok')), []);
    // left and opened again before anything noticed the hang: only until the first question is given up
    const q = await servedPage(), OLD = { [LOCAL]: () => local(q.t, true) };
    await serve(q, (url) => (url.includes(OVERVIEW) ? 500 : null), OLD);
    await q.pass(12000);
    await serve(q, undefined, OLD);
    await q.pass(1000);
    q.leave();
    await serve(q, () => 'hangs', OLD);
    q.run("showPage('maintenance')");
    await q.pass(8500);
    assert.deepEqual(boxes(q).filter((b) => b.startsWith('ok')), []);
});

test('the tip of the server PC is made of whole sentences, with and without an answer', QUICK, async () => {
    const p = await servedPage(), tip = () => p.run('mt.el.node.pc.title');
    assert.match(tip(), /Click to see the server PC\.$/);
    await serve(p, () => 'lost');
    await p.pass(15000);
    assert.equal(tip(), 'The page has no new answer from the server. Click to see the server PC.');
});
// <Jun Kai end>
