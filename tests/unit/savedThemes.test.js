// Owner: Role 3, Jun Kai.
// Unit tests for the saved colour themes of the admin page (backend/features/admin/routes.js). A theme is an object of
// colours. Anything else is refused when it is saved, and one that is in the database already never stops the server: it
// comes back empty, so the page opens and the theme can be deleted. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle } = require('./helpers/kioskRoutes');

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
