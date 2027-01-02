// Owner: Role 3, Jun Kai.
// Unit tests for "Delete by date" of the archive, which deletes for good. The day is a day in Singapore and is not deleted
// itself, and the number in the last window is the number that goes: the page never keeps the count of another day, and the
// server deletes nothing when the number has changed since it was counted. The real page script and the real routes run
// here. MySQL is a list in memory, and each condition is read from the statement itself. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

for (const say of ['log', 'debug', 'warn', 'error']) console[say] = () => {}; // the routes print a line for each step
const { create, request, settle } = require('./helpers/kioskRoutes');

const STAFF = { user: { id: 1, username: 'staff', role: 'system_admin' } };
const zone = (text) => (text[0] === '-' ? -1 : 1) * (Number(text.slice(1, 3)) * 60 + Number(text.slice(4, 6))) * 60000;

function archiveOf(rows, vips = []) {
    const table = new Map(rows.map(([id, at, more]) => [id, { id, user_id: id, name: `Visitor ${id}`, is_active: 1, archive_status: 'archived', data_retention: 'longterm', photo_path: null, processed_photo_path: null, created_at: new Date(at), ...more }]));
    const kiosk = create({ answer(sql, params) {
        const text = sql.replace(/\s+/g, ' ').trim();
        const day = /created_at (<=|<) CONVERT_TZ\(\?, '([^']+)', '([^']+)'\)/.exec(text);
        const picked = () => [...table.values()].filter((row) => {
            if (/archive_status = 'archived'/.test(text) && row.archive_status !== 'archived') return false;
            if (/is_active = 1/.test(text) && !row.is_active) return false;
            if (/\bid IN \(/.test(text) && !params.flat(3).map(Number).includes(row.id)) return false;
            if (!day) return true;
            const limit = Date.parse(`${params[0]}T00:00:00Z`) - zone(day[2]) + zone(day[3]);
            return day[1] === '<' ? row.created_at.getTime() < limit : row.created_at.getTime() <= limit;
        });
        if (/^SELECT COUNT\(\*\) as count FROM feedback/.test(text)) return [{ count: picked().length }];
        if (/^SELECT name FROM vip_management/.test(text)) return vips.map((name) => ({ name }));
        if (/^SELECT f\.id, f\.data_retention, u\.name/.test(text)) return picked().filter((row) => vips.includes(row.name));
        if (/^SELECT f\.id, f\.user_id, f\.photo_path/.test(text) || /^SELECT id.* FROM feedback WHERE id IN/.test(text)) return picked();
        if (/^DELETE FROM feedback WHERE/.test(text)) { const gone = picked(); gone.forEach((row) => table.delete(row.id)); return { affectedRows: gone.length }; }
        if (/FROM users/.test(text)) return [];
        return undefined;
    } });
    kiosk.auth.loginUser = (username, typed, done) => done(null, { id: 1, username, role: 'system_admin' });
    kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
    const post = (route, body) => request(kiosk, 'POST', `/api/admin/archive/${route}`, { session: structuredClone(STAFF), body, waitMs: 8000 });
    return { table, left: () => [...table.keys()], post, end: async () => { await settle(); kiosk.remove(); } };
}
const TYPED = { password: 'made up' };

test('the day is a day in Singapore: 23:59:59 before it goes, 00:00:00 of it stays', async () => {
    const archive = archiveOf([
        [1, '2026-09-29T23:59:59+08:00'], [2, '2026-09-30T00:00:00+08:00'], [3, '2026-09-30T07:59:59+08:00'], [4, '2020-01-01T12:00:00+08:00'],
        [5, '2020-01-01T12:00:00+08:00', { archive_status: 'not_archived' }], [6, '2020-01-01T12:00:00+08:00', { is_active: 0 }]
    ]);
    const counted = await archive.post('preview-deletion', { dateRange: { before: '2026-09-30' } });
    assert.equal(counted.body.count, 2);
    const answer = await archive.post('delete-by-date', { beforeDate: '2026-09-30', expected: 2, ...TYPED });
    assert.deepEqual([answer.status, answer.body.deletedCount], [200, 2]);
    assert.deepEqual(archive.left(), [2, 3, 5, 6]);
    await archive.end();
});

test('another number than the one in the last window: nothing is deleted, and the answer says the new number', async () => {
    const archive = archiveOf([[1, '2020-01-01T12:00:00+08:00'], [2, '2020-01-02T12:00:00+08:00'], [3, '2020-01-03T12:00:00+08:00']]);
    for (const expected of [2, 4, 0, null, 'damaged']) {
        const answer = await archive.post('delete-by-date', { beforeDate: '2026-09-30', expected, ...TYPED });
        assert.deepEqual([answer.status, answer.body.success, answer.body.count], [409, false, 3], String(expected));
        assert.match(answer.body.error, /^Nothing was deleted\. The number has changed to 3 /);
    }
    assert.deepEqual(archive.left(), [1, 2, 3]);
    const old = await archive.post('delete-by-date', { beforeDate: '2020-01-02', ...TYPED });
    assert.deepEqual([old.status, old.body.deletedCount], [200, 1], 'a page from before this check, which sends no number');
    await archive.end();
});

test('a VIP leaf is not in the number and stays', async () => {
    const archive = archiveOf([[1, '2020-01-01T12:00:00+08:00', { name: 'Tan' }], [2, '2020-01-02T12:00:00+08:00']], ['Tan']);
    const counted = await archive.post('preview-deletion', { dateRange: { before: '2026-09-30' } });
    assert.equal(counted.body.count, 1);
    const answer = await archive.post('delete-by-date', { beforeDate: '2026-09-30', expected: 1, ...TYPED });
    assert.deepEqual([answer.status, answer.body.deletedCount, archive.left()], [200, 1, [1]]);
    await archive.end();
});

// ---------------------------------------------------------------- the page
const script = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'archiveDeletion.js'), 'utf8').replace(/\r\n/g, '\n');
const part = (name) => { const from = script.indexOf(`\nasync function ${name}(`); assert.notEqual(from, -1, name); return script.slice(from, script.indexOf('\n}\n', from) + 3); };

function panel() {
    const parts = { 'bulk-delete-date': { value: '' }, 'preview-count': { hidden: true }, 'preview-number': { textContent: '0' }, 'bulk-delete-btn': { disabled: true } };
    const waiting = [], notices = [], windows = [], sent = [];
    const page = vm.createContext({
        document: { getElementById: (id) => parts[id] || null }, sessionStorage: { getItem: () => 'staff' }, console: { log() {}, error() {} },
        archiveView: { say() {} }, closeArchiveDeletePanel() {}, loadArchiveData: async () => {}, archiveCopies: async () => '',
        showNotification: (text) => notices.push(text),
        showDeletionConfirmationModal: (count, type, day) => { const dialog = { count, day }; windows.push(dialog); return dialog; },
        fetch: (url, options) => {
            const body = JSON.parse(options.body);
            sent.push([url, body]);
            return new Promise((resolve) => waiting.push((status, answer) => { resolve({ ok: status === 200, status, json: async () => answer }); return settle(3); }));
        }
    });
    vm.runInContext(part('previewBulkDelete') + part('bulkDeleteByDate'), page);
    return {
        parts, waiting, notices, windows, sent,
        ask: (day) => { parts['bulk-delete-date'].value = day; page.previewBulkDelete(); },
        shown: () => [!parts['preview-count'].hidden, !parts['bulk-delete-btn'].disabled, String(parts['preview-number'].textContent)],
        press: () => page.bulkDeleteByDate()
    };
}

test('while a day is counted, and when that fails, the count of the day before it is gone and Delete is off', async () => {
    const p = panel();
    p.ask('2023-12-31');
    await p.waiting[0](200, { success: true, count: 5 });
    assert.deepEqual(p.shown(), [true, true, '5']);
    p.ask('2026-09-30');
    assert.deepEqual(p.shown().slice(0, 2), [false, false], 'while it is counted');
    await p.waiting[1](500, { success: false, error: 'Database error' });
    assert.deepEqual(p.shown().slice(0, 2), [false, false], 'after it failed');
    assert.equal(p.notices.length, 1);
});

test('an answer for a day that is no longer in the field is left out, in any order', async () => {
    const p = panel();
    p.ask('2023-12-31');
    p.ask('2026-09-30');
    await p.waiting[1](200, { success: true, count: 500 });
    await p.waiting[0](200, { success: true, count: 5 });
    assert.deepEqual(p.shown(), [true, true, '500']);
    p.ask('2025-12-31');
    p.parts['bulk-delete-date'].value = '2026-12-31'; // typed by hand before the answer
    await p.waiting[2](200, { success: true, count: 90 });
    assert.deepEqual(p.shown().slice(0, 2), [false, false]);
});

test('the day and the number of the last window are the ones that are sent', async () => {
    const p = panel();
    p.ask('2026-09-30');
    assert.deepEqual(p.sent[0], ['/api/admin/archive/preview-deletion', { dateRange: { before: '2026-09-30' } }]);
    await p.waiting[0](200, { success: true, count: 1500 });
    await p.press();
    assert.deepEqual([p.windows[0].count, p.windows[0].day], [1500, '2026-09-30']);
    p.parts['bulk-delete-date'].value = '2026-12-31';
    const refused = assert.rejects(p.windows[0].onconfirm('made up'), /Nothing was deleted\./);
    assert.deepEqual(p.sent[1], ['/api/admin/archive/delete-by-date', { beforeDate: '2026-09-30', expected: 1500, password: 'made up' }]);
    await p.waiting[1](409, { success: false, error: 'Nothing was deleted.' });
    await refused;
});

test('no records before the day: Delete stays off', async () => {
    const p = panel();
    p.ask('2010-01-01');
    await p.waiting[0](200, { success: true, count: 0 });
    assert.deepEqual(p.shown(), [true, false, '0']);
});
// <Jun Kai end>
