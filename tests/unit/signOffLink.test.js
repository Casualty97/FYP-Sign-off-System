// Owner: Role 3, Jun Kai.
// A link to one sign off (#signoff=) on the admin page: the journey it opens, what the sheet says when there is none, and
// the way back. The real page scripts run here with a small stand in for the browser, its history and the server.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '../..');
const read = (name) => fs.readFileSync(path.join(ROOT, 'frontend/admin/js', name + '.js'), 'utf8').split('\r\n').join('\n');
const SCRIPTS = ['navigation', 'submissionList', 'maintenanceSubmissions', 'maintenanceSignOff'];
const NOW = Date.parse('2026-12-26T02:00:00.000Z'), DAY = 86400000, MIN = 60000;
const iso = (ms) => new Date(ms).toISOString();
const words = (html) => html.replace(/<[^>]*>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ').trim();
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

function browser(hash = '#feedback-data', role = 'admin') {
    const p = { asks: [], windows: [], lateMs: 1, waitMs: 12000, user: 'staff', loaded: [], smaller: 0, lists: [], usual: [], entries: [{ hash, state: null }], at: 0, hears: {}, link: null, went: [] };
    const here = () => p.entries[p.at];
    const el = (more) => {
        const names = new Set(), hears = {};
        const e = { dataset: {}, style: {}, hidden: false, innerHTML: '', scrollTop: 0, hears, classList: { add: (n) => names.add(n), remove: (n) => names.delete(n), contains: (n) => names.has(n), toggle() {} },
            addEventListener: (type, run) => { hears[type] = run; }, contains: () => false, querySelector: () => null, querySelectorAll: () => [], focus() { p.document.activeElement = e; }, ...more };
        return e;
    };
    const pages = Object.fromEntries(['dashboard', 'maintenance', 'feedback-data', 'users', 'server-schedule'].map((name) => [name + '-page', el({ id: name + '-page' })]));
    Object.values(pages).forEach((page) => page.classList.add('page'));
    // the link in the open side panel of the Feedback page
    pages['feedback-data-page'].querySelectorAll = () => (p.link ? [p.link] : []);
    const dialog = el({ open: false, shown: 0, showModal() { this.open = true; this.shown += 1; }, close() { this.open = false; setTimeout(() => dialog.hears.close(), p.lateMs); } }); // the close event comes later
    const rowEl = el(), range = el();
    const ids = { ...pages, 'mt-journey': dialog, 'mt-journey-in': el(), 'mt-sign-list': el(), 'asset-range-alert': el() };
    p.document = { activeElement: null, visibilityState: 'visible', addEventListener() {}, getElementById: (id) => ids[id] || null,
        querySelectorAll: (q) => (q === '.page' ? Object.values(pages) : q === 'dialog[open], .modal' ? p.windows : []), querySelector: (q) => (q === '.notification' ? p.note : q === '.page.active' ? Object.values(pages).find((page) => page.classList.contains('active')) : /mt-play-range/.test(q) ? range : /data-trace="1"/.test(q) ? rowEl : null) };
    const moved = async (to) => { const oldURL = 'http://x/admin' + here().hash; to(); await settle(); await p.hears.hashchange({ oldURL }); await settle(); };
    const none = () => {};
    const ctx = vm.createContext({
        console, setTimeout: (run, ms) => (ms === 12000 ? setTimeout(run, p.waitMs).unref() : setTimeout(run, ms)), clearTimeout, setInterval: none, AbortController, Date: class extends Date { static now() { return NOW; } }, document: p.document, CSS: { escape: String }, Element: class {},
        location: { pathname: '/admin', search: '', get hash() { return here().hash; } }, event: undefined,
        history: { get state() { return here().state; }, replaceState(state, title, url) { here().state = state; if (url) here().hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; }, pushState(state) { p.entries.splice(p.at + 1, Infinity, { hash: here().hash, state }); p.at += 1; }, back() { p.went.push(p.at); moved(() => { p.at -= 1; }); } },
        addEventListener: (type, run) => { p.hears[type] = run; }, matchMedia: () => ({ matches: true }), scrollTo: none,
        sessionStorage: { getItem: (k) => ({ loggedUser: p.user, userRole: role })[k] || null }, showNotification: (text) => { p.said = text; p.note = { text, on: 'page' }; },
        incidentsPageOpen: () => pages['maintenance-page'].classList.contains('active'),
        openAdminLinkTarget: () => { p.target = here().hash; }, mtTwinSmaller: () => { p.smaller += 1; }, mtTwinReplay: () => { p.replayed = true; },
        incidentsFetch: (url, options) => (url.includes('/usual') ? (p.usual.push(url), new Promise(none)) : new Promise((resolve, reject) => { if (options && options.signal) options.signal.addEventListener('abort', () => reject(new Error('stopped'))); (url.includes('/traces') ? p.lists : p.asks).push({ url, ok: async (data) => { resolve({ success: true, at: iso(NOW), kept_days: 30, saved_at: null, walls: { '2d': null, '3d': null }, display: '3d', ...data }); await settle(); }, no: async (status) => { reject(Object.assign(new Error('x'), { status })); await settle(); } }); })),
        maintenanceTwinPlan: { usual: () => null, stages: () => ({ seen: new Map(), plays: [] }) }, uiIcon: () => '', miEsc: String, miMs: (v) => { const ms = Date.parse(v); return Number.isFinite(ms) ? ms : null; }, miClock: String, miStamp: (v) => iso(Date.parse(v)).slice(0, 16).replace('T', ' '), MI_DAY: DAY,
        escapeHtmlSafe: String, getFeedbackAnswerPreview: () => '', adminAiAllows: () => false
    });
    ctx.window = ctx;
    for (const name of ['loadMaintenance', 'startMaintenancePolling', 'loadIncidentsPage', 'startIncidentsPolling', 'loadFeedbackData', 'loadUserManagementData', 'loadIdleSignOutCard', 'loadDashboardData']) ctx[name] = () => { p.loaded.push(name); };
    SCRIPTS.forEach((name) => vm.runInContext(read(name), ctx, { filename: name + '.js' }));
    p.run = (code) => vm.runInContext(code, ctx);
    p.run('stopAssetPolling = () => {}');
    p.on = () => Object.keys(pages).filter((name) => pages[name].classList.contains('active')).join();
    p.dialog = dialog;
    p.range = range;
    p.row = rowEl;
    p.sheet = () => words(ids['mt-journey-in'].innerHTML);
    p.html = () => ids['mt-journey-in'].innerHTML;
    p.hash = () => here().hash;
    // a click on a link, or an address that is pasted: a new step in the history. back: the browser's own button
    p.follow = (to) => moved(() => { p.entries.splice(p.at + 1, Infinity, { hash: to, state: null }); p.at += 1; });
    p.move = (by) => moved(() => { p.at += by; });
    p.start = async () => { p.run('reopenAdminPageFromAddress()'); await settle(); };
    return p;
}
const row = (more) => ({ id: 9, feedback_id: 7341, server: 'main', outcome: 'saved', received_at: iso(NOW - 3 * DAY), committed_at: iso(NOW - 3 * DAY + 50), line_ms: 1, gate_ms: 0, save_ms: 40, reply_ms: 5, email_state: 'sent', email_ms: 4000, ...more });

test('from the link on the Feedback page to the journey, and closing it goes back to that link', async () => {
    const p = browser();
    await p.start();
    p.link = { hash: '#signoff=7341', focus() { p.document.activeElement = p.link; } };
    await p.follow('#signoff=7341');
    assert.deepEqual([p.on(), p.dialog.open, p.sheet()], ['maintenance-page', true, 'Feedback journey Reading this sign off…']);
    assert.deepEqual(p.asks.map((a) => a.url), ['/api/admin/twin/signoff?of=7341']);
    await p.asks[0].ok({ trace: row() });
    assert.match(p.sheet(), /^Feedback journey Saved and answered in 46 ms .*Feedback 7341/);
    assert.equal(p.hash(), '#signoff=7341', 'a refresh opens the same journey');
    p.run('rfClose()');
    await settle();
    await settle();
    assert.deepEqual([p.dialog.open, p.on(), p.hash(), p.document.activeElement === p.link], [false, 'feedback-data-page', '#feedback-data', true]);
    // Forward opens it again, and the browser's Back does the same as closing it
    await p.move(1);
    assert.deepEqual([p.dialog.open, p.asks.length], [true, 2]);
    p.document.activeElement = null;
    await p.move(-1);
    assert.deepEqual([p.dialog.open, p.on(), p.document.activeElement === p.link], [false, 'feedback-data-page', true]);
    assert.deepEqual(p.went, [1], 'one step back for the one close');
    await p.asks[1].ok({ trace: row() });
    assert.deepEqual([p.dialog.open, p.run('rf.openId')], [false, null], 'an answer that comes after the sheet was closed opens nothing');
    // a page that was opened by its address is no link that somebody followed
    p.document.activeElement = null;
    await p.follow('#users');
    await p.move(-1);
    assert.deepEqual([p.on(), p.document.activeElement], ['feedback-data-page', null]);
});

test('a link pasted into a new tab opens after the sign in, and closing it stays on Maintenance', async () => {
    const p = browser('#signoff=t9-1766628372123');
    await p.start();
    assert.deepEqual([p.on(), p.hash(), p.asks[0].url], ['maintenance-page', '#signoff=t9-1766628372123', '/api/admin/twin/signoff?of=t9-1766628372123']);
    p.run('rfClose()');
    assert.deepEqual([p.went, p.hash(), p.dialog.open], [[], '#maintenance', false]);
    // pasted on Maintenance itself, then on top of an open journey, then another page by its address
    await p.follow('#signoff=5');
    const shown = p.dialog.shown;
    await p.follow('#signoff=6');
    assert.deepEqual([p.dialog.open, p.asks.at(-1).url.endsWith('=6'), p.dialog.shown - shown], [true, true, 0], 'the open sheet stays and changes its words');
    await p.follow('#users');
    assert.deepEqual([p.dialog.open, p.on(), p.hash(), p.said], [false, 'maintenance-page', '#maintenance', 'This address names no page that your account can open.']);
    // the way back never leaves this page, wherever the journey was opened
    await p.move(-1);
    p.run('rfClose()');
    assert.deepEqual([p.went, p.hash()], [[], '#maintenance']);
});

test('nothing opens over the sign in, and the address waits for it', async () => {
    const p = browser('#feedback-data');
    p.user = null;
    for (const to of ['#signoff=7341', '#nonsense', '#signoff=7341']) {
        await p.follow(to);
        assert.deepEqual([p.on(), p.dialog.open, p.asks.length, p.hash(), p.said], ['', false, 0, to, undefined]);
    }
    p.user = 'staff';
    await p.start();
    assert.deepEqual([p.on(), p.dialog.open, p.asks.length], ['maintenance-page', true, 1]);
});

test('Back, Forward and an address open the page they name, but never change the page under an open window', async () => {
    const p = browser('#feedback-data', 'system_admin');
    await p.start();
    await p.follow('#users');
    assert.equal(p.on(), 'users-page');
    // a drawer with typed text: hidden with its page it would still block the whole screen
    p.windows = [{ getClientRects: () => [{}], append: (note) => { note.on = 'window'; } }, { getClientRects: () => [] }];
    const drawer = p.windows;
    const stays = () => assert.deepEqual([p.on(), p.hash(), p.said, p.note.on, p.dialog.open], ['users-page', '#users', 'Close the open window first.', 'window', false]);
    for (let i = 0; i < 2; i += 1) {
        p.said = '';
        await p.move(-1);
        stays();
    }
    p.windows = [{ getClientRects: () => [] }];
    p.said = '';
    await p.move(-1);
    assert.deepEqual([p.on(), p.hash(), p.said], ['feedback-data-page', '#feedback-data', ''], 'closed: Back goes on as before');
    await p.follow('#users');
    p.windows = drawer;
    for (const to of ['#signoff=7341', '#incident=5', '#incidents', '#schedule-history']) {
        p.said = '';
        await p.follow(to);
        stays();
    }
    assert.equal(p.target, undefined);
    p.windows = [];
    // the Dashboard has a plain address, and a name that is no page leaves everything as it is
    await p.follow('#dashboard');
    assert.equal(p.on(), 'dashboard-page');
    let steps = p.entries.length;
    await p.follow('#nonsense');
    assert.deepEqual([p.on(), p.hash(), p.said, p.entries.length - steps], ['dashboard-page', '', 'This address names no page that your account can open.', 1]);
    steps = p.entries.length;
    await p.follow('#feedback-data');
    p.said = '';
    await p.move(-1);
    assert.deepEqual([p.on(), p.said, p.entries.length - steps], ['dashboard-page', '', 1], 'a plain address is the Dashboard, and a refused name adds no step');
    // these have a reader of their own: maintenanceIncidents.js, the login page, and the same one as after the sign in
    for (const own of ['#incident=5', '#reset=x', '#incidents', '#schedule-history']) {
        p.target = own;
        await p.follow(own);
        assert.deepEqual([p.on(), p.hash(), p.target], ['dashboard-page', own, own]);
    }
    assert.deepEqual([p.run("adminPageFromAddress('system_admin')")], ['server-schedule']);
});

test('on Maintenance itself a link opens over its own window, and Back closes it without loading the page again', async () => {
    const p = browser('#maintenance');
    await p.start();
    p.windows = [{ getClientRects: () => [{}] }];
    p.loaded.length = 0;
    p.smaller = 0;
    await p.follow('#signoff=7341');
    assert.deepEqual([p.dialog.open, p.said, p.smaller], [true, undefined, 1], 'the larger view of the twin is closed first');
    await p.move(-1);
    assert.deepEqual([p.dialog.open, p.on(), p.loaded], [false, 'maintenance-page', []]);
});

test('a refresh keeps the way back, and the end of the session does not go back', async () => {
    const p = browser();
    await p.start();
    await p.follow('#signoff=7341');
    for (const user of ['staff', null]) {
        const q = browser();
        Object.assign(q, { entries: p.entries.map((entry) => ({ ...entry })), at: p.at });
        await q.start();
        q.user = user;
        q.run('rfTick()');
        if (user) q.run('rfClose()');
        await settle();
        await settle();
        assert.deepEqual([q.dialog.open, q.hash(), q.went.length], user ? [false, '#feedback-data', 1] : [false, '#signoff=7341', 0]);
    }
    // Replay in the twin stays on Maintenance, where the twin is
    await p.asks[0].ok({ trace: row() });
    p.dialog.hears.click({ target: { closest: (q) => (q === '[data-rf="replay"]' ? {} : null) } });
    await settle();
    assert.deepEqual([p.replayed, p.on(), p.hash(), p.went], [true, 'maintenance-page', '#maintenance', []]);
    // the chip of that replay opens the journey again, although it is in no list
    p.run("rfOpen('9')");
    assert.equal(p.asks.at(-1).url, '/api/admin/twin/signoff?of=t9-' + (NOW - 3 * DAY));
});

test('a role that may not open the page gets no sheet over another page', async () => {
    const p = browser('#signoff=7341');
    p.run("ADMIN_ONLY_PAGES.push('maintenance')");
    await p.start();
    assert.deepEqual([p.dialog.open, p.asks.length, p.said], [false, 0, 'Access denied. System Administrator privileges required.']);
});

test('the newest click wins, whichever answer comes last', async () => {
    const p = browser('#maintenance');
    await p.start();
    // a dot has its row with it. A saved one goes by its feedback number, and one that was not saved by its arrival
    const at = NOW - 20 * DAY, dots = `rfOpen('21', ${JSON.stringify({ id: 21, feedback_id: 111, received_at: iso(at) })}); rfOpen('22', ${JSON.stringify({ id: 22, feedback_id: null, received_at: iso(at + 1000) })})`;
    p.run(dots);
    assert.deepEqual(p.asks.map((a) => a.url.split('=')[1]), ['111', `t22-${at + 1000}`]);
    await p.asks[1].ok({ trace: row({ id: 22, feedback_id: 222 }) });
    await p.asks[0].ok({ trace: row({ id: 21, feedback_id: 111 }) });
    assert.match(p.sheet(), /Feedback 222/);
    assert.equal(p.hash(), `#signoff=t22-${at + 1000}`, 'the address follows a journey that was opened with a click');
    // the first answer comes first, or fails, or a row of the card is opened meanwhile
    p.run(dots);
    await p.asks[2].no(500);
    assert.equal(p.sheet(), 'Feedback journey Reading this sign off…');
    p.run(`rfTake({ traces: [${JSON.stringify(row({ id: 1, feedback_id: 333 }))}] }); rfOpen('1')`);
    await p.asks[3].ok({ trace: row({ id: 22, feedback_id: 222 }) });
    assert.match(p.sheet(), /Feedback 333/);
    p.run('rfClose()');
    assert.equal(p.document.activeElement, p.row);
    // closing the journey of a past dot goes back to the slider
    p.run(dots + '; rfClose()');
    assert.deepEqual([p.document.activeElement === p.range, p.hash()], [true, '#maintenance']);
    // a link that was followed leaves the keyboard where it is
    p.document.activeElement = null;
    await p.follow('#signoff=333');
    await p.asks.at(-1).ok({ trace: row({ id: 1, feedback_id: 333 }) });
    p.run('rfClose()');
    assert.equal(p.document.activeElement, null);
});

test('a journey that opens before the close event of the last one has come is still answered', async () => {
    const p = browser('#maintenance');
    await p.start();
    await p.follow('#signoff=5');
    p.lateMs = 40;
    await p.follow('#maintenance');
    await p.follow('#signoff=7341');
    await new Promise((resolve) => setTimeout(resolve, 60));
    await p.asks[1].ok({ trace: row() });
    assert.match(p.sheet(), /Saved and answered in 46 ms/);
    // a sheet that the browser closed by itself is closed here too
    p.dialog.open = false;
    p.dialog.hears.close();
    assert.deepEqual([p.hash(), p.run('rf.openId')], ['#maintenance', null]);
});

test('a feedback number is never taken for a journey number of the list', async () => {
    const p = browser('#maintenance');
    await p.start();
    p.run(`rf.traces.set('7341', ${JSON.stringify(row({ id: 7341, feedback_id: 1 }))})`);
    await p.follow('#signoff=7341');
    p.run('rfPaintSheet()');
    assert.equal(p.sheet(), 'Feedback journey Reading this sign off…');
});

test('what could not be read, what is not kept and what is no link are different sentences', async () => {
    const say = async (key, answer) => { const p = browser('#signoff=' + key); await p.start(); await answer(p.asks[0]); return p.sheet().replace('Feedback journey ', ''); };
    const none = (saved) => (a) => a.ok({ trace: null, saved_at: saved === undefined ? null : iso(NOW - saved) });
    const old = NOW - 33 * DAY;
    const said = {
        failed: await say('7341', (a) => a.no(500)),
        away: await say('7341', (a) => a.no(undefined)),
        refused: await say('7341', (a) => a.no(403)),
        broken: await say('7341', (a) => a.no(200)),
        busy: await say('7341', (a) => a.no(503)),
        odd: await say('abc', (a) => a.no(400)),
        aged: await say('7341', none(33 * DAY)),
        edge: await say('7341', none(30 * DAY - MIN)),
        unwritten: await say('7341', none(3 * DAY)),
        young: await say('7341', none(20000)),
        unknown: await say('7341', none()),
        gone: await say('t9-' + old, none())
    };
    assert.deepEqual(said, {
        failed: 'This sign off could not be read The server could not read it from the database. It may still be kept. Try again',
        away: 'This sign off could not be read The server did not answer. It may still be kept. Try again',
        refused: 'You may not see this sign off Your account has no right to open it. Ask a system admin.',
        broken: 'This sign off could not be read The answer of the server broke off. It may still be kept. Try again',
        busy: 'This sign off could not be read The server answered with an error (503). It may still be kept. Try again',
        odd: 'This link names no sign off It was cut off or changed. Copy the whole link again, or open the sign off from the Feedback page, under the name of the visitor.',
        aged: 'No journey of this sign off is kept It was saved on 2026-11-23 02:00. Journeys are kept for 30 days.',
        edge: 'No journey of this sign off is kept It was saved on 2026-11-26 02:01. Journeys are kept for 30 days.',
        unwritten: 'No journey of this sign off is found It was saved on 2026-12-23 02:00, but its steps were not written down, or not under its number.',
        young: 'The steps of this sign off are not recorded yet It was saved on 2026-12-26 01:59. They are written down after the visitor has the answer. Try again',
        unknown: 'No sign off is kept under number 7341 No feedback has this number, and no journey with it is there. Journeys are kept for 30 days.',
        gone: 'No journey is kept under this link It names a sign off of 2026-11-23 02:00. Journeys are kept for 30 days.'
    });
});

test('a server that never answers is given up on, and odd characters stay in the question', async () => {
    const p = browser('#signoff=7341&x');
    p.waitMs = 20;
    await p.start();
    assert.equal(p.asks[0].url, '/api/admin/twin/signoff?of=7341%26x');
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.match(p.sheet(), /could not be read The server did not answer\./);
});

test('Try again keeps the sentence and the button until the new answer is there', async () => {
    const p = browser('#signoff=7341');
    await p.start();
    await p.asks[0].no(500);
    assert.deepEqual(p.usual, [], 'nothing to compare yet');
    // the button goes away with the answer, so the keyboard moves on to the X
    const x = { focus() { p.document.activeElement = x; }, closest: () => x }, find = p.document.querySelector;
    p.document.querySelector = (q) => (q === '#mt-journey .mt-x' ? x : find(q));
    const before = p.html(), press = () => p.dialog.hears.click({ target: { closest: (q) => (q === '[data-rf="again"]' ? {} : null) } });
    press();
    press();
    assert.equal(p.asks.length, 2, 'a second press waits for the first one');
    assert.equal(p.html(), before.replace('data-rf="again">Try again', 'data-rf="again" aria-disabled="true">Reading again…'));
    await p.asks[1].no(500);
    assert.equal(p.html(), before);
    press();
    await p.asks[2].ok({ trace: row() });
    assert.match(p.sheet(), /Feedback 7341/);
    assert.deepEqual([p.document.activeElement === x, p.usual.length], [true, 1]);
    // another link does not keep the sentence of the one before, and the keyboard stays where it is in the sheet
    await p.follow('#signoff=5');
    await p.asks[3].no(500);
    await p.follow('#signoff=6');
    assert.equal(p.sheet(), 'Feedback journey Reading this sign off…');
    await p.asks[4].no(500);
    press();
    const other = { closest: () => other };
    p.document.activeElement = other;
    await p.asks[5].ok({ trace: row() });
    assert.equal(p.document.activeElement, other);
});

test('an old sign off is told with the walls of its own reading, and never with "today"', async () => {
    const p = browser('#signoff=7341'), since = (ms) => ({ watching_since: iso(NOW - ms), last_load_at: iso(NOW) });
    await p.start();
    await p.asks[0].ok({ trace: row(), walls: { '2d': since(DAY), '3d': since(5 * DAY) } });
    // the wall was started again after this save, so nobody can say why the leaf has no time
    assert.match(p.sheet(), /2D wall No 2D wall load of this leaf is recorded\. The walls are set to show the 3D tree\./);
    assert.match(p.sheet(), /3D wall The 3D wall has loaded the leaves since the save, but this leaf was not in its list\./);
    const before = p.sheet();
    p.run(`rfTake({ at: '${iso(NOW)}', traces: [], walls: {}, display: '2d' }); rfPaintSheet()`);
    assert.equal(p.sheet(), before, 'the next list says nothing about a journey that is not in it');
    for (const outcome of ['saved', 'saved_late', 'daily_limit', 'error', 'client_gone', 'save_unknown', null]) {
        for (const email_state of ['sent', 'failed', 'none', 'queued', null]) {
            p.run(`rf.openTrace = ${JSON.stringify(row({ outcome, email_state, received_at: iso(NOW - 29 * DAY), committed_at: null, feedback_id: null }))}; rfPaintSheet()`);
            assert.doesNotMatch(p.sheet(), /today|on its way|Waiting|yet\b/, `${outcome} ${email_state}`);
        }
    }
});

test('a wall that loads a leaf long after the save is told with the day, not with thousands of minutes', async () => {
    const p = browser('#signoff=7341');
    await p.start();
    await p.asks[0].ok({ trace: row({ wall2d_ms: 2 * DAY, wall3d_ms: 3600000 }), walls: {} });
    assert.match(p.sheet(), /The 2D wall loaded it on 2026-12-25 02:00\. 3D wall The 3D wall loaded it 60 min 0 s after the save\./);
    // the chip of a past dot has no room for the day
    assert.deepEqual(p.run('rfDotItem(rf.openTrace).walls.map((w) => w.text).join()'), '2D wall loaded it,3D wall loaded it · 60 min 0 s');
});

test('the newest reading of a journey wins, from the list or from its own question', async () => {
    const at = (ms, email) => ({ at: iso(NOW + ms), trace: row({ id: 1, received_at: iso(NOW - 20000), committed_at: iso(NOW - 19000), email_state: email || 'queued', email_ms: email ? 4000 : null }) });
    const list = async (p, { at: when, trace }) => { p.run('rfLoad()'); await p.lists.at(-1).ok({ at: when, traces: [trace] }); };
    const mail = (p) => /Email (.*?)\. /.exec(p.sheet())[1];
    const ways = {
        'a list that was read later': async (p) => { await list(p, at(2000, 'sent')); await p.asks[0].ok(at(0)); },
        'an answer that was read later': async (p) => { await list(p, at(-5000)); await p.asks[0].ok(at(0, 'sent')); }
    };
    for (const [name, run] of Object.entries(ways)) {
        const p = browser('#signoff=7341');
        await p.start();
        await run(p);
        assert.equal(mail(p), 'The mail server took the thank you email after 4.0 s', name);
        assert.equal(p.run("rf.traces.get('1').email_state"), 'sent', name);
    }
    // the list is from 10 minutes before the answer: the sheet goes by the time of the answer, and by the next list again
    const p = browser('#signoff=7341');
    await p.start();
    await list(p, at(0));
    await p.asks[0].ok(at(10 * MIN));
    assert.match(mail(p), /was not recorded/);
    p.run('rfTick()');
    assert.match(mail(p), /was not recorded/);
    await list(p, at(11 * MIN, 'sent'));
    assert.match(mail(p), /took the thank you email/);
    // while the list cannot be read, a journey that can still change says from when it is
    const fine = browser('#signoff=7341');
    await fine.start();
    await list(fine, at(0));
    await fine.asks[0].ok(at(0));
    assert.match(fine.sheet(), /is not included\.$/, 'everything can be read');
    await list(p, at(12 * MIN));
    p.run('rfLoad()');
    await p.lists.at(-1).no(500);
    assert.doesNotMatch(p.sheet(), /Last read/, 'nothing changes any more after 2 minutes');
    p.run(`rf.openTrace = null; rf.traces.set('1', ${JSON.stringify(row({ id: 1, received_at: iso(NOW + 12 * MIN - 5000) }))}); rfPaintSheet()`);
    assert.match(p.sheet(), /is not included\. Last read at 2026-12-26T02:12:00\.000Z, newer readings could not be read\.$/);
});

test('a journey that newer ones push out of the list is read by itself while it can still change', async () => {
    const p = browser('#maintenance'), young = row({ id: 1, received_at: iso(NOW - 20000), committed_at: iso(NOW - 19000), email_state: 'queued', email_ms: null });
    const list = (at, ...traces) => p.run(`rfTake(${JSON.stringify({ at: iso(at), traces, walls: {}, display: '3d' })}); rfPaint(); rfFollow()`);
    await p.start();
    // the page asks for the journey itself after each list
    const q = browser('#signoff=7341');
    await q.start();
    await q.asks[0].ok({ trace: young });
    q.run('rfLoad()');
    await q.lists[0].ok({ traces: [] });
    assert.deepEqual(q.asks.map((a) => a.url.split('=')[1]), ['7341', '7341']);
    list(NOW, young);
    p.run("rfOpen('1')");
    assert.match(p.sheet(), /on its way to the mail server/);
    list(NOW + 1000, young);
    assert.equal(p.asks.length, 0, 'the list brings it');
    list(NOW + 5000);
    list(NOW + 60000);
    assert.equal(p.asks.length, 1, 'one question at a time');
    assert.match(p.sheet(), /on its way to the mail server/, 'the last reading of this row does not say more than it knew');
    await p.asks[0].no(500);
    assert.match(p.sheet(), /on its way to the mail server/, 'a reading that failed leaves what is there');
    list(NOW + 65000);
    await p.asks[1].ok({ trace: { ...young, email_state: 'sent', email_ms: 4000 } });
    assert.match(p.sheet(), /took the thank you email after 4\.0 s/);
    list(NOW + 3 * MIN);
    await p.asks[2].ok({ at: iso(NOW + 3 * MIN), trace: young });
    list(NOW + 4 * MIN);
    assert.equal(p.asks.length, 3, 'a reading from after 2 minutes stays');
    // an old journey is not asked for again, also when no list was ever read
    const old = browser('#signoff=7341');
    await old.start();
    await old.asks[0].ok({ trace: row() });
    old.run('rfFollow()');
    assert.equal(old.asks.length, 1);
    // a dot of the live twin whose row has left the list, and then a row of the list, told with the time of the list
    const unsaved = { ...young, id: 2, feedback_id: null };
    q.run(`rfClose(); rfTake(${JSON.stringify({ at: iso(NOW - 5000), traces: [young, unsaved], walls: {}, display: '3d' })}); rfTake(${JSON.stringify({ at: iso(NOW - 4000), traces: [young], walls: {}, display: '3d' })}); rfOpen('2')`);
    assert.equal(q.asks.at(-1).url.split('=')[1], 't2-' + (NOW - 20000));
    await q.asks.at(-1).ok({ at: iso(NOW + 10 * MIN), trace: unsaved });
    assert.match(q.sheet(), /was not recorded/);
    q.run("rfClose(); rfOpen('1')");
    assert.match(q.sheet(), /on its way to the mail server/);
    // a click while the sheet reads the same journey again by itself shows that it reads
    q.run(`rf.traces.delete('1'); rf.asked = null; rfAsk('7341', 'quiet'); rfOpen('1', ${JSON.stringify(young)})`);
    assert.equal(q.sheet(), 'Feedback journey Reading this sign off…');
});

test('the side panel of a visitor has the link, and keeps the keyboard on it when the list is drawn again', () => {
    const p = browser(), side = { hidden: false, innerHTML: '', querySelector: (q) => (q === '.fb-journey' ? p.link : null) };
    p.link = { focus() { p.back = true; } };
    p.run('document').getElementById = (id) => (id === 'feedback-panel' ? side : null);
    p.run("lists = { rows: [{ id: 7341, name: 'Siti' }] }; view = makeSubmissionList({ key: 'feedback', name: 'v', pageId: 'x', list: () => lists.rows, decrypted: () => ({}) }); view.openId = 7341; view.sync()");
    assert.match(side.innerHTML, /<h3[^>]*>Siti<\/h3>\s*<p>[^<]*<\/p>\s*<a class="ui-link fb-journey" href="#signoff=7341">What happened to this sign off<\/a>/);
    assert.equal(p.back, undefined, 'the keyboard was somewhere else');
    p.document.activeElement = p.link;
    p.run('view.sync()');
    assert.equal(p.back, true);
});

test('the email preview adds no step of its own to Back and Forward, and the newest one is shown', async () => {
    const made = (name) => { const frame = { name, hidden: true, cloneNode: () => made(name + ' copy'), replaceWith(next) { if (page.frame === frame) page.frame = next; } }; return frame; };
    const page = { frame: made('frame'), empty: {} }, first = page.frame, waits = [];
    let answer = () => ({ success: true, preview: { html: '<p>Hello</p>' } });
    const ctx = vm.createContext({ console: { ...console, error() {} }, fetch: async () => ({ ok: true, json: async () => answer() }),
        document: { addEventListener() {}, getElementById: (id) => ({ 'email-preview-frame': page.frame, 'email-preview-empty': page.empty }[id] || null) } });
    ctx.window = ctx;
    vm.runInContext(read('email') + ';globalThis.load = loadEmailPreview', ctx);
    await ctx.load();
    await ctx.load();
    assert.deepEqual([page.frame.name, page.frame.srcdoc, page.frame.hidden, 'srcdoc' in first], ['frame copy copy', '<p>Hello</p>', false, false]);
    // two at the same time, the answers in either order, and a newest one that fails hides the older one
    answer = () => new Promise((resolve) => { waits.push(resolve); });
    const text = (html) => ({ success: true, preview: { html } }), failed = Promise.reject(new Error('x'));
    failed.catch(() => {});
    for (const [order, older, newest, shown] of [[[0, 1], text('old'), text('new'), 'new'], [[1, 0], text('old'), text('new'), 'new'], [[0, 1], text('old'), failed, null], [[1, 0], text('old'), failed, null], [[1, 0], failed, text('new'), 'new']]) {
        waits.length = 0;
        const both = [ctx.load(), ctx.load()];
        await settle();
        for (const i of order) { waits[i]([older, newest][i]); await settle(); }
        await Promise.all(both);
        assert.deepEqual([page.frame.hidden ? null : page.frame.srcdoc, page.empty.hidden], [shown, shown !== null], order.join() + ' ' + shown);
    }
});

test('a past dot of the live twin opens its journey with its row', () => {
    const code = /function mtPlayDots\([\s\S]*?\n\}/.exec(read('maintenance'))[0], opened = [];
    const my = { t: 5, data: {}, stops: [] };
    const page = vm.createContext({ console, MT_PLAY_DOTS: 3, mt: { play: my, twin: { pulse: (plans, pick) => { page.pick = pick; } } }, maintenancePlayback: { journeysAt: () => ({ items: [{ id: 8, feedback_id: 80 }, { id: 9, feedback_id: 90 }] }) },
        rfDotItem: (t) => ({ id: String(t.id), receivedAt: 900 }), maintenanceTwinPlan: { past: (items) => items }, mtTwinSmaller: () => opened.push('smaller'), rfOpen: (...a) => opened.push(a) });
    vm.runInContext(code, page);
    page.mtPlayDots(my, 5);
    page.pick('9');
    assert.deepEqual(opened, ['smaller', ['9', { id: 9, feedback_id: 90 }]]);
    page.mt.play = null;
    page.pick('9');
    assert.equal(opened.length, 2, 'a chip of a playback that has ended opens nothing');
});

test('signing out forgets the way back of a journey, also when the page is kept for the next sign in', () => {
    const code = /\nfunction handleLogout\([\s\S]*?\n\}/.exec(read('core'))[0];
    for (const note of ['The session ended', null]) {
        const state = { hash: '#signoff=7341', state: { signOffAway: true } };
        const page = vm.createContext({ sessionStorage: { getItem: () => 'staff', clear() {} }, localStorage: { getItem: () => note }, fetch: async () => {}, clearAdminRememberHint() {}, ADMIN_SIGNOUT_NOTE_KEY: 'x', sessionExpiredHandled: !!note,
            location: { get hash() { return state.hash; }, pathname: '/admin', search: '', reload() {} }, history: { replaceState(next, title, url) { state.state = next; if (url) state.hash = ''; } } });
        page.window = page;
        vm.runInContext(code + '; handleLogout()', page);
        assert.deepEqual(state, { hash: note ? '#signoff=7341' : '', state: null });
    }
});
// <Jun Kai end>
