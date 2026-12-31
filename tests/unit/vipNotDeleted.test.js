// Owner: Role 3, Jun Kai.
// A VIP leaf is never deleted without a word: Permanent Data Deletion keeps it, and the bin of one record says that it is the leaf of
// a VIP and deletes it with the next press. The real routes and the real delete window run here, with a stand in for MySQL and for the
// browser. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const name of ['log', 'debug', 'warn', 'error']) console[name] = () => {};
const { create, request, settle } = require('./helpers/kioskRoutes');
const WORD = 'made up', HASH = require('bcrypt').hashSync(WORD, 4);
const KEPT = 'Nothing was deleted. 1 VIP leaf was kept: a VIP leaf stays on the tree. To delete one, use the bin in its row, or take the name off the VIP list first.';
const ASKS = 'This is the leaf of a VIP, so nothing is deleted yet. Deleting it takes the leaf off the tree for good.';
const ROW = { id: 5, user_id: 7, name: 'Mei Lin Tan', data_retention: 'longterm', photo_path: null, processed_photo_path: null, archive_status: 'archived', is_active: 1, created_at: new Date(2020, 0, 1) };
const BIN = ['DELETE', '/api/admin/feedback/5', {}], SURE = ['DELETE', '/api/admin/feedback/5', { vipConfirmed: true }];
const NO_LIST = Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
const WAYS = {
    'delete selected': ['POST', '/api/admin/archive/delete-selected', { feedbackIds: [5] }],
    'delete by date': ['POST', '/api/admin/archive/delete-by-date', { beforeDate: '2021-01-01' }]
};

// The admin routes with one record, `row`. vips: the names on the list, or the error that MySQL gives for it
function kioskWith({ vips = ['mei lin tan '], row = ROW, role = 'system_admin' } = {}) {
    let list = vips;
    const kiosk = create({ answer(sql, params) {
        const text = sql.replace(/\s+/g, ' ').trim();
        if (/^SELECT role FROM admin_users/.test(text)) return [{ role }];
        if (/password_hash/.test(text)) return [{ password_hash: HASH }];
        if (/FROM vip_management/.test(text) && /^SELECT/.test(text)) return list instanceof Error ? list : list.map((name) => ({ name }));
        if (/^DELETE FROM vip_management/.test(text)) { list = list.filter((name) => name.trim().toLowerCase() !== params[0].toLowerCase()); return { affectedRows: 1 }; }
        if (/^SELECT .* FROM feedback/.test(text) && !/COUNT\(/.test(text)) return [row];
        return undefined;
    } });
    require('../../backend/core/paths').DATA = path.join(kiosk.folder, 'data');
    kiosk.auth.loginUser = (username, typed, done) => (typed === WORD ? done(null, { id: 1, username, role }) : done(new Error('wrong')));
    kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
    const session = { user: { id: 1, username: 'mei', role } };
    const send = (method, address, body) => request(kiosk, method, address, { session, body, waitMs: 8000 });
    return { send, deletes: () => kiosk.queries.filter(({ sql }) => /^DELETE FROM (feedback|users)\b/.test(sql)).length };
}

// One request with the right word. off: take this name off the list first
async function asked([method, address, body], { off = null, ...has } = {}) {
    const kiosk = kioskWith(has);
    if (off) assert.equal((await kiosk.send('DELETE', `/api/admin/vips/${encodeURIComponent(off)}`, {})).status, 200);
    const answer = await kiosk.send(method, address, { ...body, password: WORD });
    await settle();
    return { status: answer.status, body: answer.body, deletes: kiosk.deletes() };
}

for (const [way, call] of Object.entries(WAYS)) {
    test(`${way}: a VIP stays and the answer says why, and goes once the name is off the list`, async () => {
        const kept = await asked(call);
        assert.deepEqual([kept.status, kept.body.success, kept.body.vipKept, kept.body.error, kept.deletes], [409, false, 1, KEPT, 0]);
        const sure = await asked([call[0], call[1], { ...call[2], vipConfirmed: true }]);
        assert.deepEqual([sure.status, sure.deletes], [409, 0], 'the word of the bin counts for one record only');
        const gone = await asked(call, { off: 'mei lin tan' });
        assert.deepEqual([gone.status, gone.body.success, gone.deletes > 0], [200, true, true], JSON.stringify(gone.body));
    });

}

for (const [way, call] of Object.entries({ ...WAYS, 'the bin of one record': BIN, 'the bin with the word for a VIP': SURE })) {
    test(`${way}: anybody else is deleted as before, also a VIP whose name the tree does not show`, async () => {
        for (const other of [{ vips: [] }, { vips: ['Mei Lin'] }, { row: { ...ROW, data_retention: 'temporary' } }]) {
            const gone = await asked(call, other);
            assert.deepEqual([gone.status, gone.body.success, gone.deletes > 0], [200, true, true], JSON.stringify([other, gone.body]));
        }
    });

    test(`${way}: nothing is deleted while the VIP list cannot be read`, async () => {
        const unread = await asked(call, { vips: NO_LIST });
        assert.deepEqual([unread.status, unread.body.success, unread.deletes], [500, false, 0]);
    });
}

test('the bin of one record: the first answer says that it is a VIP, and only the word for it deletes the leaf', async () => {
    for (const role of ['system_admin', 'IT_admin']) {
        for (const vipConfirmed of [undefined, false, 'true', 1, null]) {
            const first = await asked([BIN[0], BIN[1], { vipConfirmed }], { role });
            assert.deepEqual([first.status, first.body, first.deletes], [409, { success: false, vipLeaf: true, error: ASKS }, 0], `${role} ${vipConfirmed}`);
        }
        const gone = await asked(SURE, { role });
        assert.deepEqual([gone.status, gone.body.success, gone.deletes > 0], [200, true, true], role);
    }
    assert.equal((await asked(BIN, { off: 'mei lin tan' })).status, 200, 'the name is off the list: nothing to ask');
});

// ---------------------------------------------------------------- the delete window
const script = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8').replace(/\r\n/g, '\n');

// the page's own scripts on a stand in for the browser; every request goes to the routes above. clock: what performance.now() says
function pageWith(has) {
    const kiosk = kioskWith(has), windows = [], sent = [], shown = [];
    const part = () => ({ textContent: '', value: '', hidden: true, own: {}, marks: {}, focus() {}, select() {}, before() {}, setAttribute(name, value) { this.marks[name] = value; }, removeAttribute(name) { delete this.marks[name]; },
        addEventListener(kind, act) { this.own[kind] = act; } });
    const dialog = () => {
        const parts = {};
        return { ...part(), open: false, classList: { add() {} }, querySelector: (what) => (parts[what] ||= part()), showModal() { this.open = true; windows.push(this); }, remove() {}, close() { this.open = false; this.own.close(); } };
    };
    const opened = () => windows.filter((one) => one.open), page = vm.createContext({
        console, AbortSignal, performance: { now: () => page.clock }, clock: 0, setTimeout: (act) => act(), clearTimeout() {}, requestAnimationFrame() {}, localStorage: { getItem: () => null, setItem() {} }, sessionStorage: { getItem: () => 'mei' },
        document: { activeElement: null, documentElement: { getAttribute: () => null }, body: { appendChild() {} }, contains: () => false, getElementById: () => null, createElement: dialog, addEventListener() {},
            querySelectorAll: (what) => (/dialog/.test(what) ? opened() : []), querySelector: (what) => (/dialog/.test(what) ? opened().at(-1) || null : null) },
        window: { addEventListener() {}, matchMedia: () => ({ matches: true, addEventListener() {} }) }, dialogClosed: async () => {},
        feedbackDeleted: (id) => shown.push(id), archiveDeleted: (id) => shown.push(id),
        fetch: async (address, { method, body }) => {
            if (/copies$/.test(address)) return { ok: true, json: async () => ({ success: true, text: '' }) };
            if (method === 'DELETE') sent.push(JSON.parse(body));
            const answer = await kiosk.send(method, address.replace('feedback/6', 'feedback/5'), JSON.parse(body)); // record 6 is a VIP too
            return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
        }
    });
    for (const name of ['uiKit.js', 'emailPopup.js', 'feedbackDeletion.js']) vm.runInContext(script(name), page, { filename: name });
    const at = (what) => windows.at(-1).querySelector(what);
    return {
        page, kiosk, sent, shown, at,
        press: async (typed) => { if (typed !== undefined) at('input').value = typed; page.clock += 1000; await at('form').own.submit({ preventDefault() {} }); await settle(); },
        says: () => ({ text: at('.ui-dialog-error').hidden ? '' : at('.ui-dialog-error').textContent, button: at('[data-ui-ok]').textContent, typed: at('input').value, wrong: 'aria-invalid' in at('input').marks, open: windows.at(-1).open })
    };
}
const FIRST = { text: ASKS, button: 'Delete the VIP leaf', typed: WORD, wrong: false, open: true };

test('the window says it, keeps what was typed and asks once more: the second press deletes', async () => {
    for (const open of ['deleteFeedback', 'deleteArchiveFeedback']) {
        const p = pageWith();
        await p.page[open](5);
        assert.equal(p.says().button, 'Delete feedback');
        await p.press(WORD);
        assert.deepEqual([p.says(), p.sent, p.kiosk.deletes(), p.shown], [FIRST, [{ password: WORD }], 0, []]);
        await p.press();
        assert.deepEqual([p.says().open, p.sent.at(-1), p.kiosk.deletes() > 0, p.shown], [false, { password: WORD, vipConfirmed: true }, true, [5]]);
    }
});

test('the second press of a double click answers nothing, and a wrong word in between takes nothing back', async () => {
    const p = pageWith();
    await p.page.deleteFeedback(5);
    await p.press('something else');
    assert.deepEqual([p.says().text === ASKS, p.says().button, p.says().wrong, p.sent.length], [false, 'Delete feedback', true, 0], 'a wrong word hears nothing about a VIP');
    await p.press(WORD);
    assert.deepEqual(p.says(), FIRST);
    p.page.clock += 499 - 1000;
    await p.press();
    assert.deepEqual([p.says(), p.sent.length], [FIRST, 1], 'pressed again after 499 ms');
    await p.press('something else');
    assert.deepEqual([p.says().button, p.says().wrong, p.kiosk.deletes()], ['Delete the VIP leaf', true, 0]);
    await p.press(WORD);
    assert.deepEqual([p.says().open, p.shown], [false, [5]]);
});

test('closing the window forgets it, and so does another record', async () => {
    const p = pageWith();
    for (const id of [5, 5, 6]) {
        await p.page.deleteFeedback(id);
        assert.deepEqual([p.says().text, p.says().button], ['', 'Delete feedback'], String(id));
        await p.press(WORD);
        assert.deepEqual([p.says(), p.sent.at(-1)], [FIRST, { password: WORD }], String(id));
        p.at('[data-ui-cancel]').own.click();
        await settle();
        assert.equal(p.says().open, false);
    }
    assert.deepEqual([p.kiosk.deletes(), p.shown], [0, []]);
});

test('a record that is no VIP goes with the first press, and a VIP list that cannot be read is no question', async () => {
    const other = pageWith({ vips: [] });
    await other.page.deleteFeedback(5);
    await other.press(WORD);
    assert.deepEqual([other.says().open, other.sent, other.shown], [false, [{ password: WORD }], [5]]);
    const unread = pageWith({ vips: NO_LIST });
    await unread.page.deleteFeedback(5);
    await unread.press(WORD);
    assert.deepEqual([unread.says().button, unread.says().open, unread.kiosk.deletes()], ['Delete feedback', true, 0]);
    assert.match(unread.says().text, /^Database error: /);
});

test('the Archived Feedback page says after both deletes that a VIP leaf was kept, with one full stop', async () => {
    const kept = KEPT.replace('Nothing was deleted. ', '');
    for (const [work, done] of [['deleteSelectedArchive', 'Deleted 2 record(s)'], ['bulkDeleteByDate', 'Deleted 2 record(s) and 1 photo(s)']]) {
        for (const [more, end] of [[{ vipNote: kept }, `. ${kept}`], [{ vipNote: '' }, '.'], [{ vipNote: kept, photoNote: 'A photo is still there.' }, `. ${kept} A photo is still there.`]]) {
            const said = [], modal = {}, field = { value: '2021-01-01', textContent: '2' };
            const page = vm.createContext({ console, sessionStorage: { getItem: () => 'mei' }, archiveView: { say: (text) => said.push(text) }, archiveCopies: async () => '', closeArchiveDeletePanel() {}, loadArchiveData: async () => {},
                document: { getElementById: (id) => (/date$|number$/.test(id) ? field : null), querySelectorAll: () => [{ value: '5' }, { value: '6' }] },
                fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, deletedCount: 2, photosDeleted: 1, ...more }) }) });
            vm.runInContext(script('archiveDeletion.js'), page);
            page.showDeletionConfirmationModal = () => modal;
            await page[work]();
            await modal.onconfirm(WORD);
            assert.deepEqual(said, [done + end]);
        }
    }
});
// <Jun Kai end>
