// Owner: Role 3, Jun Kai.
// No screen asks a visitor for a consent or for how long the sign off is kept, so the leaf on the tree wall and the thank you
// email must not say that somebody gave or chose one. The real tree route and the real email run here, nothing is sent and no
// database is used. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

for (const name of ['log', 'debug', 'warn', 'error']) console[name] = () => {};
const dbPath = require.resolve('../../backend/core/db');
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { pool: { promise: () => ({ query: async () => [[]] }) } } };
const tree = require('../../backend/features/tree/routes');
const { sendThankYouEmail } = require('../../backend/features/email/service');

async function leafCards(kinds) {
    const at = `${new Date().getFullYear()}-03-01T00:00:00.000Z`;
    const rows = kinds.map((data_retention, i) => ({ feedback_id: i + 1, name: `Visitor ${i + 1}`, visit_count: 1, user_created_at: at, created_at: at, comment: 'I will bring my own bottle.', data_retention, metadata: '{}', answer_values: null }));
    const done = (params, callback) => (typeof params === 'function' ? params : callback);
    tree.setDatabase({ all: (sql, params, callback) => done(params, callback)(null, /vip/i.test(sql) ? [] : rows), get: (sql, params, callback) => done(params, callback)(null, {}) });
    const app = express().use('/api/tree', tree.router), server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
    try {
        const list = await (await fetch(`http://127.0.0.1:${server.address().port}/api/tree`)).json();
        return list.sort((a, b) => a.id - b.id).map((leaf) => [leaf.hasPublicName, leaf.privacyLabel]);
    } finally { server.close(); }
}

async function email(retention) {
    let mail;
    await sendThankYouEmail('Mei Lin', 'mei@example.com', null, 'I will bring my own bottle.', { retention, retentionDays: 7, previewTransport: { sendMail: async (one) => { mail = one; return { messageId: 'test' }; } } });
    return { line: /^Data retention: (.*)$/m.exec(mail.text)[1], cell: /Data retention<\/td>\s*<td[^>]*>([^<]*)</.exec(mail.html)[1], all: `${mail.subject} ${mail.text} ${mail.html}` };
}

test('the leaf card says why the name is there without a consent that nobody gave', async () => {
    const shown = [true, 'Name shown while the record is kept'], hidden = [false, 'Name hidden for privacy'];
    assert.deepEqual(await leafCards(['longterm', 'indefinite', 'temporary', null]), [shown, shown, hidden, hidden]);
});

test('the thank you email says how long the sign off is kept, and claims neither a consent nor a choice', async () => {
    const kept = 'Kept until the centre deletes it';
    // a kind that is not known never expires (features/archive/retention.js), so it is kept like a long term one
    for (const [retention, words] of [['longterm', kept], ['indefinite', kept], ['', kept], [undefined, kept], ['something else', kept], ['temporary', '7 days temporary retention'], ['7days', '7 days temporary retention']]) {
        const { line, cell, all } = await email(retention);
        assert.deepEqual([line, cell], [words, words], String(retention));
        assert.doesNotMatch(all, /consent|visitor.selected/i);
    }
});
// <Jun Kai end>
