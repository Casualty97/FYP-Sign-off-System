// Owner: Role 3, Jun Kai.
// Unit tests for DELETE /api/admin/feedback/:id: the server deletes a feedback only with the own password of the admin who
// asks, also when the request does not come from the window of the page. The real route runs here, with a stand in for MySQL.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

for (const name of ['log', 'debug', 'warn', 'error']) console[name] = () => {};
const { create, request, settle } = require('./helpers/kioskRoutes');
const HASH = require('bcrypt').hashSync('made up', 4);

// The answers to some requests for one feedback. role: what the account is, hash: what its row holds (an error of MySQL too)
async function asked(bodies, { role = 'IT_admin', hash = [{ password_hash: HASH }], route = ['DELETE', '/api/admin/feedback/5'] } = {}) {
    const kiosk = create({ answer(sql, params) {
        const text = sql.replace(/\s+/g, ' ').trim();
        if (/^SELECT role FROM admin_users/.test(text)) return [{ role }];
        if (/^SELECT password_hash FROM admin_users WHERE username = \? AND is_active = 1$/.test(text)) { assert.deepEqual(params, ['mei']); return hash; }
        if (/^SELECT .* FROM feedback/.test(text) && !/COUNT/.test(text)) return [{ id: 5, user_id: 7, name: 'Visitor', photo_path: null, processed_photo_path: null }];
        return undefined;
    } });
    require('../../backend/core/paths').DATA = path.join(kiosk.folder, 'data');
    kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
    const answers = [];
    for (const body of bodies) answers.push(await request(kiosk, ...route, { session: { user: { id: 1, username: 'mei', role } }, body, waitMs: 8000 }));
    await settle();
    return {
        status: answers.map((one) => one.status), error: answers.at(-1).body && answers.at(-1).body.error,
        deletes: kiosk.queries.filter(({ sql }) => /^DELETE FROM feedback\b/.test(sql)).length,
        audit: kiosk.queries.filter(({ sql }) => /^INSERT INTO audit_logs/.test(sql)).map(({ params }) => params.find((one) => /^[A-Z]+_[A-Z_]+$/.test(one)))
    };
}

test('without the right password the server deletes nothing', async () => {
    for (const body of [undefined, {}, { password: '' }, { password: null }]) {
        assert.deepEqual(await asked([body]), { status: [400], error: 'Password required. If you typed one, load the page again and try once more.', deletes: 0, audit: [] }, JSON.stringify(body));
    }
    for (const password of ['wrong', 'made up ', HASH, ['made up'], { made: 'up' }, true, 12345]) {
        assert.deepEqual(await asked([{ password }]), { status: [403], error: 'Invalid password', deletes: 0, audit: ['PASSWORD_VERIFY_FAILED'] }, JSON.stringify(password));
    }
});

test('the right password deletes the feedback', async () => {
    for (const role of ['IT_admin', 'system_admin']) {
        assert.deepEqual(await asked([{ password: 'made up' }], { role }), { status: [200], error: undefined, deletes: 1, audit: ['DELETE_FEEDBACK'] }, role);
    }
});

test('IT Staff is refused before the password is looked at, and an account that cannot be checked deletes nothing', async () => {
    const staff = await asked([{ password: 'made up' }, {}], { role: 'IT_staff' });
    assert.deepEqual([staff.status, staff.deletes, staff.audit], [[403, 403], 0, ['DELETE_FEEDBACK_DENIED', 'DELETE_FEEDBACK_DENIED']]);
    for (const [hash, status, error] of [[[], 403, 'Account is not active'], [[{ password_hash: null }], 403, 'Invalid password'],
        [Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }), 500, 'Database error']]) {
        const p = await asked([{ password: 'made up' }], { hash });
        assert.deepEqual([p.status, p.error, p.deletes], [[status], error, 0]);
    }
});

test('the check before the window closes still answers as before', async () => {
    const route = ['POST', '/api/admin/verify-password'];
    assert.deepEqual((await asked([{ password: 'made up' }, { password: 'wrong' }, {}], { route })).status, [200, 403, 400]);
});
// <Jun Kai end>
