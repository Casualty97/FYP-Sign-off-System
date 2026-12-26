// Owner: Role 3, Jun Kai.
// Unit tests for a sign off whose saved details (feedback.metadata) are damaged: they can hold the word null, a number or a
// cut off text. One such row used to end the whole server, because the code read a field of null inside a database callback.
// Every page that reads all sign offs has to go on, with the other rows right. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'debug', 'error']) console[name] = () => {};

const DAMAGED = ['null', '5', '"text"', '[]', '{"pledgeTopic":'];
const row = (id, metadata) => ({
    id, feedback_id: id, user_id: id, name: `Visitor ${id}`, email: `v${id}@example.com`, visit_count: 1, comment: 'I pledge to walk more', metadata, answer_values: '', data_retention: 'longterm',
    photo_path: null, processed_photo_path: null, email_sent: 1, created_at: '2026-12-20T02:00:00.000Z', timestamp: '2026-12-20T02:00:00.000Z', pledge: 'I pledge to walk more', like_count: 0
});
const ROWS = [row(1, '{"pledgeTopic":"walking","captureMode":"photo"}'), ...DAMAGED.map((text, i) => row(i + 2, text))];
const kiosk = create({ answer: (sql, params) => {
    if (!/FROM (feedback|users u)\b/.test(sql) || /^\s*SELECT COUNT/.test(sql)) return undefined;
    return ROWS.filter((one) => !/WHERE f\.id = \?/.test(sql) || String(one.id) === String(params[0])).map((one) => ({ ...one, email_encrypted: 'stored' }));
} });
kiosk.users.push({ id: 1, email_encrypted: 'stored', visit_count: 1 });
kiosk.auth.tryDecryptEmail = kiosk.auth.decryptEmail = () => 'v1@example.com';
require('../../backend/features/feedback/recentSignOff').signedOffHere = () => true; // this device signed off a moment ago
delete require.cache[require.resolve('../../backend/features/tree/routes')]; // the helper has a stand in there
const tree = require('../../backend/features/tree/routes');
tree.setDatabase(require('../../backend/core/db'));
kiosk.app.use('/api/tree', tree.router);
kiosk.app.use('/api/admin/data-export', require('../../backend/features/archive/exportRoutes'));
kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
test.after(async () => { await settle(); kiosk.remove(); });

const ask = (method, url, body) => request(kiosk, method, url, { body, waitMs: 3000, session: { user: { id: 1, username: 'staff', role: 'system_admin' }, data_export_unlocked: true, data_export_unlock_time: new Date() } });

test('the tree shows every leaf, also the ones with damaged details', async () => {
    const { status, body } = await ask('GET', '/api/tree');
    assert.deepEqual([status, body.map((leaf) => leaf.name)], [200, ROWS.map((one) => one.name)]);
});

test('the usage numbers and the summary for the school count every sign off', async () => {
    const usage = await ask('GET', '/api/admin/nick-usage-analytics');
    assert.deepEqual([usage.status, usage.body.analytics?.submissionsAnalyzed, usage.body.analytics?.captures.photo], [200, ROWS.length, 1], usage.text.slice(0, 300));
    const school = await ask('GET', '/api/admin/school-summary');
    assert.deepEqual([school.status, JSON.stringify(school.body).includes(`"feedbackCount":${ROWS.length}`)], [200, true]);
});

test('the journey passport of staff and the one of a visitor answer', async () => {
    const staff = await ask('GET', '/api/admin/journey-passport?email=v1@example.com');
    assert.deepEqual([staff.status, staff.body.passport?.summary.passportHolders], [200, ROWS.length], staff.text.slice(0, 300));
    const own = await ask('POST', '/api/feedback/visitor-passport', { email: 'v1@example.com' });
    assert.deepEqual([own.status, own.body.passport?.feedbackCount], [200, ROWS.length], own.text.slice(0, 300));
});

test('the school impact report counts every pledge', async () => {
    const csv = await ask('GET', '/api/admin/data-export/school-impact/csv');
    assert.deepEqual([csv.status, /error/i.test(csv.text)], [200, false], csv.text.slice(0, 300));
    assert.match(csv.text, /"Feedback Submissions","6"\r?\n"Feedback With Pledge Added","6"/);
});

test('the thank you email can be sent again', async () => {
    for (const { id } of ROWS) { const again = await ask('POST', `/api/feedback/feedback/${id}/retry-email`); assert.deepEqual([again.status, again.body.emailSent], [200, true], ROWS[id - 1].metadata); }
});
// <Jun Kai end>
