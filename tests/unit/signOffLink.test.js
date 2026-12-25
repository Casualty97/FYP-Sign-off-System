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
    const p = { asks: [], windows: [], lateMs: 1, user: 'staff', entries: [{ hash, state: null }], at: 0, hears: {}, link: null, went: [] };
    const here = () => p.entries[p.at];
    const el = (more) => {
        const names = new Set(), hears = {};
        const e = { dataset: {}, style: {}, hidden: false, innerHTML: '', scrollTop: 0, hears, classList: { add: (n) => names.add(n), remove: (n) => names.delete(n), contains: (n) => names.has(n), toggle() {} },
            addEventListener: (type, run) => { hears[type] = run; }, contains: () => false, querySelector: () => null, querySelectorAll: () => [], focus() { p.document.activeElement = e; }, ...more };
        return e;
    };
    const pages = Object.fromEntries(['dashboard', 'maintenance', 'feedback-data', 'users'].map((name) => [name + '-page', el({ id: name + '-page' })]));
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
        console, setTimeout, clearTimeout, setInterval: none, AbortController, Date: class extends Date { static now() { return NOW; } }, document: p.document, CSS: { escape: String }, Element: class {},
        location: { pathname: '/admin', search: '', get hash() { return here().hash; } }, event: undefined,
        history: { get state() { return here().state; }, replaceState(state, title, url) { here().state = state; if (url) here().hash = url.includes('#') ? url.slice(url.indexOf('#')) : ''; }, pushState(state) { p.entries.splice(p.at + 1, Infinity, { hash: here().hash, state }); p.at += 1; }, back() { p.went.push(p.at); moved(() => { p.at -= 1; }); } },
        addEventListener: (type, run) => { p.hears[type] = run; }, matchMedia: () => ({ matches: true }), scrollTo: none,
        sessionStorage: { getItem: (k) => ({ loggedUser: p.user, userRole: role })[k] || null }, showNotification: (text) => { p.said = text; p.note = { text, on: 'page' }; },
        incidentsPageOpen: () => pages['maintenance-page'].classList.contains('active'),
        incidentsFetch: (url) => (url.includes('/usual') || url.includes('/traces') ? new Promise(none) : new Promise((resolve, reject) => { p.asks.push({ url, ok: async (data) => { resolve({ success: true, at: iso(NOW), kept_days: 30, saved_at: null, walls: { '2d': null, '3d': null }, display: '3d', ...data }); await settle(); }, no: async (status) => { reject(Object.assign(new Error('x'), { status })); await settle(); } }); })),
        maintenanceTwinPlan: { usual: () => null, stages: () => ({ seen: new Map(), plays: [] }) }, uiIcon: () => '', miEsc: String, miMs: (v) => { const ms = Date.parse(v); return Number.isFinite(ms) ? ms : null; }, miClock: String, miStamp: (v) => iso(Date.parse(v)).slice(0, 16).replace('T', ' '), MI_DAY: DAY,
        escapeHtmlSafe: String, getFeedbackAnswerPreview: () => '', adminAiAllows: () => false
    });
    ctx.window = ctx;
    for (const name of ['loadMaintenance', 'startMaintenancePolling', 'loadIncidentsPage', 'startIncidentsPolling', 'loadFeedbackData', 'loadUserManagementData', 'loadIdleSignOutCard', 'loadDashboardData']) ctx[name] = none;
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
    assert.equal(p.dialog.open, false, 'an answer that comes after the sheet was closed opens nothing');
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
    await p.follow('#signoff=7341');
    stays();
    p.windows = [];
    // the Dashboard has a plain address, and a name that is no page leaves everything as it is
    await p.follow('#dashboard');
    assert.equal(p.on(), 'dashboard-page');
    await p.follow('#nonsense');
    assert.deepEqual([p.on(), p.hash(), p.said], ['dashboard-page', '', 'This address names no page that your account can open.']);
    // these three have a reader of their own
    for (const own of ['#incident=5', '#reset=x', '#schedule-history']) {
        await p.follow(own);
        assert.deepEqual([p.on(), p.hash()], ['dashboard-page', own]);
    }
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
    const at = NOW - 20 * DAY;
    p.run(`rfOpen('21', ${at}); rfOpen('22', ${at + 1000})`);
    assert.deepEqual(p.asks.map((a) => a.url.split('=')[1]), [`t21-${at}`, `t22-${at + 1000}`]);
    await p.asks[1].ok({ trace: row({ id: 22, feedback_id: 222 }) });
    await p.asks[0].ok({ trace: row({ id: 21, feedback_id: 111 }) });
    assert.match(p.sheet(), /Feedback 222/);
    assert.equal(p.hash(), `#signoff=t22-${at + 1000}`, 'the address follows a journey that was opened with a click');
    // the first answer comes first, or fails, or a row of the card is opened meanwhile
    p.run(`rfOpen('21', ${at}); rfOpen('22', ${at + 1000})`);
    await p.asks[2].no(500);
    assert.equal(p.sheet(), 'Feedback journey Reading this sign off…');
    p.run(`rfTake({ traces: [${JSON.stringify(row({ id: 1, feedback_id: 333 }))}] }); rfOpen('1')`);
    await p.asks[3].ok({ trace: row({ id: 22, feedback_id: 222 }) });
    assert.match(p.sheet(), /Feedback 333/);
    p.run('rfClose()');
    assert.equal(p.document.activeElement, p.row);
    // closing the journey of a past dot goes back to the slider
    p.run(`rfOpen('21', ${at}); rfClose()`);
    assert.deepEqual([p.document.activeElement === p.range, p.hash()], [true, '#maintenance']);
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
        odd: 'This link names no sign off It has to end with the number of a feedback, such as #signoff=7341. The Feedback page has the right link under the name of each visitor.',
        aged: 'The journey of this sign off is no longer kept It was saved on 2026-11-23 02:00. Journeys are kept for 30 days.',
        edge: 'The journey of this sign off is no longer kept It was saved on 2026-11-26 02:01. Journeys are kept for 30 days.',
        unwritten: 'The steps of this sign off were not recorded It was saved on 2026-12-23 02:00, but no journey was written down under its number.',
        young: 'The steps of this sign off are not recorded yet It was saved on 2026-12-26 01:59. They are written down after the visitor has the answer. Try again',
        unknown: 'No sign off is kept under number 7341 No feedback has this number, and no journey with it is there. Journeys are kept for 30 days.',
        gone: 'No journey is kept under this link It names a sign off of 2026-11-23 02:00. Journeys are kept for 30 days.'
    });
});

test('Try again keeps the sentence and the button until the new answer is there', async () => {
    const p = browser('#signoff=7341');
    await p.start();
    await p.asks[0].no(500);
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
});

test('a journey that newer ones push out of the list is read by itself while it can still change', async () => {
    const p = browser('#maintenance'), young = row({ id: 1, received_at: iso(NOW - 20000), committed_at: iso(NOW - 19000), email_state: 'queued', email_ms: null });
    const list = (at, ...traces) => p.run(`rfTake(${JSON.stringify({ at: iso(at), traces, walls: {}, display: '3d' })}); rfPaint(); rfFollow()`);
    await p.start();
    list(NOW, young);
    p.run("rfOpen('1')");
    assert.match(p.sheet(), /on its way to the mail server/);
    assert.equal(p.asks.length, 0);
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
    assert.equal(p.asks.length, 2, 'after that it stays as it was read');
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

test('the email preview adds no step of its own to Back and Forward', async () => {
    const made = (name) => ({ name, hidden: true, cloneNode: () => made(name + ' copy'), replaceWith(next) { page.frame = next; } });
    const page = { frame: made('frame') }, first = page.frame;
    const ctx = vm.createContext({ console, fetch: async () => ({ ok: true, json: async () => ({ success: true, preview: { html: '<p>Hello</p>' } }) }),
        document: { addEventListener() {}, getElementById: (id) => (id === 'email-preview-frame' ? page.frame : null) } });
    ctx.window = ctx;
    vm.runInContext(read('email') + ';globalThis.load = loadEmailPreview', ctx);
    await ctx.load();
    await ctx.load();
    assert.deepEqual([page.frame.name, page.frame.srcdoc, page.frame.hidden, 'srcdoc' in first], ['frame copy copy', '<p>Hello</p>', false, false]);
});

test('a past dot of the live twin opens its journey by its number and its arrival', () => {
    const code = /function mtPlayDots\([\s\S]*?\n\}/.exec(read('maintenance'))[0], opened = [];
    const my = { t: 5, data: {}, stops: [] };
    const page = vm.createContext({ console, MT_PLAY_DOTS: 3, mt: { play: my, twin: { pulse: (plans, pick) => { page.pick = pick; } } }, maintenancePlayback: { journeysAt: () => ({ items: [{ id: '8', receivedAt: 800 }, { id: '9', receivedAt: 900 }] }) },
        rfDotItem: (t) => t, maintenanceTwinPlan: { past: (items) => items }, mtTwinSmaller: () => opened.push('smaller'), rfOpen: (...a) => opened.push(a) });
    vm.runInContext(code, page);
    page.mtPlayDots(my, 5);
    page.pick('9');
    assert.deepEqual(opened, ['smaller', ['9', 900]]);
    page.mt.play = null;
    page.pick('9');
    assert.equal(opened.length, 2, 'a chip of a playback that has ended opens nothing');
});
// <Jun Kai end>
