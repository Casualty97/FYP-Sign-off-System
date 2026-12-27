// Owner: Role 3, Jun Kai.
// Unit test for "Send the email again" when two people press it at the same moment. Whether an email went out already is asked
// from the database, and that takes a while, so the second press comes while the first one still waits. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'debug', 'error']) console[name] = () => {};

const kiosk = create({ answer: (sql) => (/WHERE f\.id = \?/.test(sql) ? [{ id: 7, user_id: 1, name: 'Siti', email_encrypted: 'stored', comment: '', metadata: '{}', photo_path: null, processed_photo_path: null }] : undefined) });
kiosk.auth.decryptEmail = () => 'siti@example.com';
const trace = require('../../backend/features/trace/signOffNow');
test.after(async () => { await settle(); kiosk.remove(); });

const press = () => request(kiosk, 'POST', '/api/feedback/feedback/7/retry-email', { body: {}, waitMs: 3000, session: { user: { id: 1, username: 'staff', role: 'system_admin' } } });

test('two presses at the same moment send one email, and a stop frees the button again', async () => {
    let answer = [409, 'The first try may still be running'];
    trace.noResend = async () => { await new Promise((done) => setTimeout(done, 50)); return answer; };
    const stopped = await press();
    assert.deepEqual([stopped.status, stopped.body.error, kiosk.mails.length], [409, 'The first try may still be running, so nothing was sent.', 0]);
    answer = null;
    const both = await Promise.all([press(), press()]);
    assert.deepEqual([both.map((one) => one.status).sort(), kiosk.mails.length], [[200, 409], 1]);
    assert.match(both.find((one) => one.status === 409).body.error, /^Another try is running/);
});
// <Jun Kai end>
