// Owner: Role 3, Jun Kai.
// A sign off of a name on the VIP list stays, whichever way somebody asks to delete it, and every way says the same sentence.
// When the name is off the list it can be deleted. The real routes run here, with a stand in for MySQL. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

for (const name of ['log', 'debug', 'warn', 'error']) console[name] = () => {};
const { create, request, settle } = require('./helpers/kioskRoutes');
const WORD = 'made up', HASH = require('bcrypt').hashSync(WORD, 4);
const KEPT = 'Nothing was deleted. 1 VIP leaf was kept: a VIP leaf stays on the tree. To delete one, take the name off the VIP list first.';
const ROW = { id: 5, user_id: 7, name: 'Mei Lin Tan', data_retention: 'longterm', photo_path: null, processed_photo_path: null, archive_status: 'archived', is_active: 1, created_at: new Date(2020, 0, 1) };
const WAYS = {
    'the bin of one record': ['DELETE', '/api/admin/feedback/5', {}],
    'delete selected': ['POST', '/api/admin/archive/delete-selected', { feedbackIds: [5] }],
    'delete by date': ['POST', '/api/admin/archive/delete-by-date', { beforeDate: '2021-01-01' }]
};

// One request with the right word for `row`. vips: the names on the list, or the error that MySQL gives for it. off: take this name off the list first
async function asked([method, address, body], { vips = ['mei lin tan '], row = ROW, off = null, role = 'system_admin' } = {}) {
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
    if (off) assert.equal((await request(kiosk, 'DELETE', `/api/admin/vips/${encodeURIComponent(off)}`, { session, body: {}, waitMs: 8000 })).status, 200);
    const answer = await request(kiosk, method, address, { session, body: { ...body, password: WORD }, waitMs: 8000 });
    await settle();
    return { status: answer.status, body: answer.body, deletes: kiosk.queries.filter(({ sql }) => /^DELETE FROM (feedback|users)\b/.test(sql)).length };
}

for (const [way, call] of Object.entries(WAYS)) {
    test(`${way}: a VIP stays and the answer says why, and goes once the name is off the list`, async () => {
        const kept = await asked(call);
        assert.deepEqual([kept.status, kept.body.success, kept.body.vipKept, kept.body.error, kept.deletes], [409, false, 1, KEPT, 0]);
        const gone = await asked(call, { off: 'mei lin tan' });
        assert.deepEqual([gone.status, gone.body.success, gone.deletes > 0], [200, true, true], JSON.stringify(gone.body));
    });

    test(`${way}: anybody else is deleted as before, also a VIP whose name the tree does not show`, async () => {
        for (const other of [{ vips: [] }, { vips: ['Mei Lin'] }, { row: { ...ROW, data_retention: 'temporary' } }]) {
            const gone = await asked(call, other);
            assert.deepEqual([gone.status, gone.body.success, gone.deletes > 0], [200, true, true], JSON.stringify([other, gone.body]));
        }
    });

    test(`${way}: nothing is deleted while the VIP list cannot be read`, async () => {
        const unread = await asked(call, { vips: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) });
        assert.deepEqual([unread.status, unread.body.success, unread.deletes], [500, false, 0]);
    });
}

test('the bin of one record keeps a VIP for an IT admin too', async () => {
    const kept = await asked(WAYS['the bin of one record'], { role: 'IT_admin' });
    assert.deepEqual([kept.status, kept.body.error, kept.deletes], [409, KEPT, 0]);
});
// <Jun Kai end>
