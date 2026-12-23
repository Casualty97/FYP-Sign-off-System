// Owner: Role 3, Jun Kai.
// Unit tests for the limit on visitor emails through the real sign off route and the real backend/core/db.js
// (helpers/kioskRoutes.js: no server, no database and no real mail). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request, settle, savedFeedback } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const COUNT = /^\s*SELECT COUNT\(\*\) AS n FROM feedback\s+WHERE created_at/;

// one sign off on a kiosk whose sign offs of the last 24 hours say that so many emails went out
async function signOff(alreadySent) {
    const kiosk = create({ answer: (sql) => (COUNT.test(sql) ? [{ n: alreadySent }] : undefined) });
    test.after(() => kiosk.remove());
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const userData = { name: 'Ann', email: 'ann@example.com', pledge: preset.text, pledgeTopic: preset.topic, photoSkipped: true };
    const answer = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { body: { userData } });
    await settle();
    return {
        answer, saved: savedFeedback(kiosk).length, mails: kiosk.mails.length,
        counts: kiosk.queries.filter((query) => COUNT.test(query.sql)).length,
        marked: kiosk.queries.filter((query) => /^UPDATE feedback SET email_sent = 1/.test(query.sql)).length
    };
}

test('the 450th visitor gets the email, and after that a sign off is saved as always but sends none', async () => {
    const last = await signOff(449);
    assert.equal(last.answer.status, 200);
    assert.deepEqual([last.saved, last.counts, last.mails, last.marked], [1, 1, 1, 1], 'saved, counted, sent and marked as sent');
    const over = await signOff(450);
    assert.deepEqual([over.answer.status, over.answer.body.success], [200, true]);
    assert.deepEqual([over.saved, over.counts, over.mails, over.marked], [1, 1, 0, 0], 'saved and counted, but not sent and not marked');
});
// <Jun Kai end>
