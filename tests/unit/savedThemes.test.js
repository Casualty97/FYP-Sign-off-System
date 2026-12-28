// Owner: Role 3, Jun Kai.
// Unit tests for the saved colour themes of the admin page (backend/features/admin/routes.js). A theme is an object of
// colours. Anything else is refused when it is saved, and one that is in the database already never stops the server: it
// comes back empty, so the page opens and the theme can be deleted. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle } = require('./helpers/kioskRoutes');
const themePage = require('./helpers/themePage');

for (const name of ['log', 'warn', 'debug', 'error']) console[name] = () => {};

const COLOURS = { global: { colors: { 'button-color': '#047857' } } };
// what the database gives back: it reads a JSON column itself, so a theme saved as a text comes back as a text
const DAMAGED = ['green', '', '{"global":', 'null', '5', '"green"', '[1]', 5, true, null, ['#047857']];
const rowOf = (theme_data, i = 0) => ({ id: i + 1, theme_name: `Theme ${i + 1}`, theme_data, is_active: 0, created_at: '2026-12-20T02:00:00.000Z', updated_at: '2026-12-20T02:00:00.000Z' });

let rows = [];
const kiosk = create({ answer: (sql) => {
    if (!/FROM saved_themes/.test(sql) || /COUNT/.test(sql) || /^\s*DELETE/.test(sql)) return undefined;
    return rows;
} });
kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
test.after(async () => { await settle(); kiosk.remove(); });

const session = { user: { id: 7, username: 'staff', role: 'admin' } };
const ask = (method, url, more) => request(kiosk, method, `/api/admin/saved-themes${url}`, { session, waitMs: 3000, ...more });
const saved = () => kiosk.queries.filter((q) => /^INSERT INTO saved_themes/.test(q.sql));

test('only an object of colours is saved as a theme', async () => {
    for (const theme_data of ['green', '{"global":{}}', 5, true, ['#047857'], [COLOURS]]) {
        for (const is_active of [false, true]) {
            const { status, body } = await ask('POST', '', { body: { theme_name: 'Ours', theme_data, is_active } });
            assert.deepEqual([status, body], [400, { success: false, error: 'The colours of this theme could not be read. Reload the page and save the theme again.' }], JSON.stringify(theme_data));
        }
    }
    assert.deepEqual(kiosk.queries.filter((q) => /saved_themes/.test(q.sql)), [], 'nothing was asked of the database, so the theme in use stays in use');
});

test('a theme nested too deep to be written is refused, and the server goes on', async () => {
    const deep = `${'{"a":'.repeat(20000)}1${'}'.repeat(20000)}`;
    const answer = await ask('POST', '', { text: `{"theme_name":"Ours","theme_data":${deep}}` });
    assert.deepEqual([answer.hung, answer.status, saved().length], [undefined, 400, 0]);
});

// the page only makes #hex colours. A number in the colour of the open or the pointed row of the menu stopped the page of its account
const NO_COLOUR = [5, true, null, '', 'green', 'red #047857', '#12345', '#047857;', 'constructor', { a: 1 }, ['#047857'], 'red;}body{display:none!important}x{'];
const themeWith = (value, page = 'global') => ({ ...COLOURS, [page]: { useGlobal: false, colors: { 'button-color': '#047857', 'navbar-hover': value, 'page-background': value } } });

test('a theme with a colour that is no #hex text is refused, for all pages and for one page', async () => {
    kiosk.queries.length = 0;
    for (const value of NO_COLOUR) {
        for (const page of ['global', 'users-page']) {
            const { status, body } = await ask('POST', '', { body: { theme_name: 'Ours', theme_data: themeWith(value, page), is_active: true } });
            assert.deepEqual([status, body.success], [400, false], `${JSON.stringify(value)} for ${page}`);
        }
    }
    assert.deepEqual(kiosk.queries.filter((q) => /saved_themes/.test(q.sql)), []);
    assert.equal((await ask('POST', '', { body: { theme_name: 'Ours', theme_data: { ...COLOURS, 'users-page': null } } })).status, 200, 'nothing for a page is no colour');
    for (const value of ['#fff', '#FFFFFF', '#04785780']) assert.equal((await ask('POST', '', { body: { theme_name: 'Ours', theme_data: themeWith(value) } })).status, 200, value);
});

test('spaces around a colour do not matter, as on the page', async () => {
    const spaced = themeWith(' #04785780\n');
    assert.equal((await ask('POST', '', { body: { theme_name: 'Ours', theme_data: spaced } })).status, 200);
    rows = [rowOf(spaced)];
    assert.deepEqual((await ask('GET', '/active')).body.theme.theme_data, themeWith('#04785780'), 'the page gets the colour without them');
    assert.deepEqual((await ask('GET', '')).body.themes[0].theme_data, themeWith('#04785780'));
});

test('what else a theme says about a page stays, with and without colours of its own', async () => {
    const theme = { ...COLOURS, 'users-page': { useGlobal: true, note: 'x' }, 'vip-page': { useGlobal: false, colors: { 'button-color': '#047857' } } };
    rows = [rowOf(theme)];
    assert.deepEqual((await ask('GET', '/active')).body.theme.theme_data, theme);
});

test('a theme that holds such a colour already comes back without it, and the page works with what comes back', async () => {
    for (const value of NO_COLOUR) {
        rows = [rowOf(themeWith(value))];
        const { body: { theme } } = await ask('GET', '/active');
        assert.deepEqual(theme.theme_data, { global: { useGlobal: false, colors: { 'button-color': '#047857' } } }, JSON.stringify(value));
        assert.deepEqual((await ask('GET', '')).body.themes[0].theme_data, theme.theme_data);
        const account = themePage.server(), browser = new Map();
        account.themes.push({ ...theme, is_active: true });
        const page = await themePage.open(browser, account);
        page.page(); // Style & Theme is opened
        await settle();
        assert.equal(page.run('savedThemesCache.length'), 1);
        await themePage.open(browser, account, { signIn: false }); // a refresh
    }
});

test('every colour the page makes can be saved', async () => {
    const page = await themePage.open(new Map(), themePage.server());
    const made = JSON.parse(page.run('JSON.stringify([captureCurrentThemeData(), { all: { colors: getDefaultThemeSettings().global.colors } }, ...THEME_STARTERS.map((starter) => ({ global: { colors: starter.colors } }))])'));
    assert.ok(made.length > 2);
    for (const theme_data of made) {
        const { status } = await ask('POST', '', { body: { theme_name: 'Ours', theme_data } });
        assert.deepEqual([status, saved().at(-1).params[2]], [200, JSON.stringify(theme_data)]);
        assert.ok(Object.values(Object.values(theme_data)[0].colors).length > 2);
    }
});

test('a real theme is saved as it was sent', async () => {
    const { status, body } = await ask('POST', '', { body: { theme_name: 'Ours', theme_data: COLOURS, is_active: true } });
    assert.deepEqual([status, body.success, saved().at(-1).params], [200, true, [7, 'Ours', JSON.stringify(COLOURS), 1]]);
});

test('the list shows every theme, a damaged one without colours', async () => {
    rows = [rowOf(COLOURS), ...DAMAGED.map((data, i) => rowOf(data, i + 1)), rowOf(JSON.stringify(COLOURS), 20)];
    const { status, body } = await ask('GET', '');
    assert.equal(status, 200);
    assert.deepEqual(body.themes.map((theme) => theme.id), rows.map((row) => row.id));
    assert.deepEqual(body.themes.map((theme) => theme.theme_data), [COLOURS, ...DAMAGED.map(() => ({})), COLOURS]);
});

test('a damaged theme in use is read at sign in like one without colours', async () => {
    for (const data of DAMAGED) {
        rows = [rowOf(data)];
        const { status, body } = await ask('GET', '/active');
        assert.deepEqual([status, body.theme?.id, body.theme?.theme_data], [200, 1, {}], JSON.stringify(data));
    }
    rows = [rowOf(COLOURS)];
    assert.deepEqual((await ask('GET', '/active')).body.theme.theme_data, COLOURS);
    rows = [];
    assert.equal((await ask('GET', '/active')).body.theme, null);
});

test('a damaged theme can be deleted', async () => {
    rows = [rowOf('green')];
    const { status } = await ask('DELETE', '/1');
    assert.deepEqual([status, kiosk.queries.filter((q) => /^DELETE/.test(q.sql))], [200, [{ sql: 'DELETE FROM saved_themes WHERE id = ?', params: ['1'] }]]);
});
// <Jun Kai end>
