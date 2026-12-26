// Owner: Role 3, Jun Kai.
// Unit tests for two accounts in the tabs of one browser: the server half (backend/core/signedInAs.js) in a small Express
// app, and the page half (frontend/admin/js/signedInAs.js) against that same app. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const express = require('express');
const { watch } = require('../../backend/core/signedInAs');

const read = (file) => fs.readFileSync(path.join(__dirname, '../..', file), 'utf8').replace(/\r\n/g, '\n');
const PAGE = read('frontend/admin/js/signedInAs.js');
const ANNA = { id: 7, username: 'anna', role: 'system_admin' };
const BEN = { id: 9, username: 'ben', role: 'it_staff' };
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise(setImmediate); };

// one browser: one session on the server, any number of tabs
async function browser(t, user) {
    const here = { user, done: [], slow: null };
    const app = express();
    app.use((req, res, next) => { req.session = { user: here.user }; next(); });
    app.use('/api', watch, express.json(), async (req, res) => {
        if (req.path === '/slow') await here.slow;
        if (req.method !== 'GET') here.done.push(`${req.method} ${req.path} as ${here.user && here.user.username}, ${req.get('content-type') || 'no type'}, ${JSON.stringify(req.body)}`);
        res.status(req.path === '/conflict' ? 409 : 200).json({ success: true });
    });
    const server = app.listen(0, '127.0.0.1');
    await new Promise((resolve) => server.once('listening', resolve));
    t.after(() => server.close());
    const origin = here.origin = `http://127.0.0.1:${server.address().port}`;

    here.tab = (store, { kept = null, answer = false, active = true, elsewhere = null } = {}) => {
        const page = { store: { ...store }, dialogs: [], notes: [], shown: [], reloads: 0, answer };
        const asked = [];
        const window = {
            location: { href: `${origin}/admin`, origin, reload: () => { page.reloads++; } },
            fetch: (input, options) => {
                asked.push(new Headers(options && options.headers).get('X-Page-Account'));
                if (elsewhere) return Promise.resolve(elsewhere);
                return fetch(input instanceof Request ? input : new URL(input, origin), options);
            }
        };
        const ctx = vm.createContext({
            window, Request, Headers, URL, Promise, navigator: { userActivation: { isActive: active } },
            sessionStorage: { getItem: (key) => (key in page.store ? page.store[key] : null), setItem: (key, value) => { page.store[key] = String(value); }, clear: () => { page.store = {}; } },
            uiConfirm: async (options) => { page.dialogs.push(options); return page.answer; },
            updateUIForUser: (name, role) => page.shown.push(`${name}/${role}`), showNotification: (text) => page.notes.push(text),
            formatRoleName: (role) => role.toUpperCase(), adminRememberHint: () => kept
        });
        vm.runInContext(PAGE, ctx);
        page.ask = async (url, options) => { const answered = await window.fetch(url, options); await settle(); return answered; };
        page.change = (url = '/api/save') => page.ask(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' });
        page.other = () => vm.runInContext('adminOtherAccount', ctx);
        page.accountIs = (name, role) => vm.runInContext('adminAccountIs', ctx)(name, role);
        page.asked = asked;
        return page;
    };
    return here;
}
const annas = { loggedUser: 'anna', userRole: 'system_admin', accountId: '7' };

test('a tab of the signed in account changes things as before, and the request keeps its own headers and body', async (t) => {
    const b = await browser(t, ANNA), tab = b.tab(annas);
    assert.equal((await tab.change()).status, 200);
    assert.deepEqual(b.done, ['POST /save as anna, application/json, {"a":1}']);
    assert.deepEqual([tab.asked, tab.dialogs, tab.shown], [['7'], [], []]);
});

test('after another tab signed in as somebody else nothing is changed, and the page says who the browser is now', async (t) => {
    const b = await browser(t, ANNA), tab = b.tab(annas);
    b.user = BEN;
    const refused = await tab.change();
    assert.equal(refused.status, 409);
    assert.match((await refused.json()).error, /^Nothing was changed: this browser is now signed in as ben\.$/);
    assert.deepEqual(b.done, [], 'the route never ran');
    assert.equal(tab.dialogs.length, 1);
    assert.match(tab.dialogs[0].title, /now signed in as ben/);
    assert.match(tab.dialogs[0].message, /ben \(IT_STAFF\)\. This page was opened as anna/);
    assert.deepEqual([tab.reloads, tab.store.loggedUser], [0, 'anna'], 'staying keeps the page and what was typed');
});

test('a list that reloads by itself is enough to notice it, once and not every time', async (t) => {
    const b = await browser(t, ANNA), tab = b.tab(annas);
    b.user = BEN;
    for (let i = 0; i < 3; i++) assert.equal((await tab.ask('/api/list')).status, 200, 'reading goes on');
    assert.equal((await fetch(`${b.origin}/api/list`, { headers: { 'X-Page-Account': '7' } })).status, 200, 'also when a reading page sends its mark');
    assert.equal(tab.dialogs.length, 1);
    await tab.change();
    assert.equal(tab.dialogs.length, 2, 'said again after a press that was refused');
    b.user = { id: 11, username: 'cleo', role: 'it_admin' };
    await tab.ask('/api/list');
    assert.match(tab.dialogs[2].title, /cleo/, 'a third account is news');
});

test('while the dialog is open a second refusal does not open another one', async (t) => {
    const b = await browser(t, BEN), tab = b.tab(annas, { answer: new Promise(() => {}) });
    await tab.change();
    await tab.change();
    assert.equal(tab.dialogs.length, 1);
});

test('a refusal nobody pressed for, such as a page that saves by itself, does not open the dialog again', async (t) => {
    const b = await browser(t, BEN), tab = b.tab(annas, { active: false });
    await tab.change();
    await tab.change();
    assert.equal(tab.dialogs.length, 1);
});

test('going on takes the new account over whole, with nothing left of the old one', async (t) => {
    const b = await browser(t, BEN), tab = b.tab({ ...annas, rememberedUntil: 'of anna', draft: 'x' }, { answer: true });
    await tab.ask('/api/list');
    assert.equal(tab.reloads, 1);
    assert.deepEqual(tab.store, { loggedUser: 'ben', userRole: 'it_staff', accountId: '9' });
});

test('an account that is kept signed in stays so in the tab that goes on with it, and only that account', async (t) => {
    const b = await browser(t, BEN);
    const his = b.tab(annas, { answer: true, kept: { username: 'ben', until: '2027-01-01' } });
    await his.ask('/api/list');
    assert.equal(his.store.rememberedUntil, '2027-01-01');
    const hers = b.tab(annas, { answer: true, kept: { username: 'anna', until: '2027-01-01' } });
    await hers.ask('/api/list');
    assert.equal(hers.store.rememberedUntil, undefined);
});

test('the own account with a new name or role: the header and the menu follow, without a dialog', async (t) => {
    const b = await browser(t, { ...ANNA, username: 'anna.tan', role: 'it_admin' }), tab = b.tab(annas);
    await tab.ask('/api/list');
    assert.deepEqual([tab.shown, tab.dialogs.length], [['anna.tan/it_admin'], 0]);
    assert.deepEqual(tab.notes, ['Your account is now called anna.tan.', 'Your role is now IT_ADMIN. The menu shows the pages it can open.']);
    await tab.ask('/api/list');
    assert.equal(tab.shown.length, 1, 'said once');
});

test('an answer that was on its way while the own role changed does not bring the old one back', async (t) => {
    const b = await browser(t, ANNA), tab = b.tab(annas);
    let go;
    b.slow = new Promise((resolve) => { go = resolve; });
    const waiting = tab.ask('/api/slow');
    await settle();
    tab.accountIs('anna', 'it_admin');
    go();
    await waiting;
    assert.deepEqual([tab.shown, tab.store.userRole], [['anna/it_admin'], 'it_admin']);
});

test('names with letters outside of English and with dots arrive as they are', async (t) => {
    const b = await browser(t, { id: 9, username: 'zoë.陈 \ud800', role: 'it_staff' }), tab = b.tab(annas, { answer: true });
    await tab.ask('/api/list');
    assert.equal(tab.store.loggedUser, 'zoë.陈 \ufffd');
});

test('a page that was open before the server named accounts learns its own, and still notices another one', async (t) => {
    const b = await browser(t, ANNA), tab = b.tab({ loggedUser: 'anna', userRole: 'system_admin' });
    await tab.ask('/api/list');
    assert.deepEqual([tab.store.accountId, tab.dialogs.length], ['7', 0]);
    const old = b.tab({ loggedUser: 'ben', userRole: 'it_staff' });
    await old.ask('/api/list');
    assert.equal(old.dialogs.length, 1);
});

test('back to the first account: the page works again and a sign out ends its own sign in', async (t) => {
    const b = await browser(t, BEN), tab = b.tab(annas);
    await tab.ask('/api/list');
    assert.equal(tab.other(), '9');
    b.user = ANNA;
    assert.equal((await tab.change()).status, 200);
    assert.equal(tab.other(), null);
});

test('the login page, another website and a conflict with another reason are left alone', async (t) => {
    const b = await browser(t, BEN);
    const login = b.tab({});
    await login.change();
    assert.deepEqual([login.asked, login.dialogs.length], [[null], 0]);
    b.user = ANNA;
    const tab = b.tab(annas);
    assert.equal((await tab.change('/api/conflict')).status, 409);
    assert.equal(tab.dialogs.length, 0);
    const far = b.tab(annas, { elsewhere: new Response('{}', { headers: { 'X-Signed-In-As': '9.it_staff.ben' } }) });
    await far.change('https://example.com/api');
    assert.deepEqual([far.asked, far.dialogs.length], [[null], 0]);
});

test('a request object keeps its method and headers', async (t) => {
    const b = await browser(t, ANNA), tab = b.tab(annas);
    await tab.ask(new Request(`${b.origin}/api/save`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"b":2}' }));
    assert.deepEqual([b.done, tab.asked], [['PUT /save as anna, application/json, {"b":2}'], ['7']]);
});

test('nobody signed in: no name goes out and nothing is refused', () => {
    const sent = [];
    let went = 0;
    watch({ method: 'POST', session: {}, get: () => '7' }, { setHeader: (...h) => sent.push(h) }, () => { went++; });
    assert.deepEqual([sent, went], [[], 1]);
});

test('a request without the mark of a page is served: a script, or a page of an older version', async (t) => {
    const b = await browser(t, BEN);
    const answered = await fetch(`${b.origin}/api/save`, { method: 'POST' });
    assert.deepEqual([answered.status, answered.headers.get('x-signed-in-as')], [200, '9.it_staff.ben']);
});

test('the check stands after the kept sign in is restored, and before the audit rows and the routes', () => {
    const server = read('backend/server.js');
    const at = (text) => { const i = server.indexOf(text); assert.ok(i > 0, text); return i; };
    const mine = at("core/signedInAs').watch");
    assert.ok(at('app.use(adminSessions.dropEnded)') < mine && at("app.use('/api/pledgeboard/admin', rememberRestore)") < mine);
    assert.ok(mine < at("core/auditActions').watch") && mine < at("app.use('/api/admin', adminRoutes)"));
    const html = read('frontend/admin/admin.html');
    assert.ok(html.indexOf('js/core.js') < html.indexOf('js/signedInAs.js'), 'it stands around the fetch of core.js');
});
// <Jun Kai end>
