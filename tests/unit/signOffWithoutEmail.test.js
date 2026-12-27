// Owner: Role 3, Jun Kai.
// A sign off without an email (staff turned "email required" off). Nobody is looked for then, so the search for an earlier
// visitor must not make MySQL read and send every visitor. The real route runs with a stand in for the database, and the
// search it asks runs on a real table in memory. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { create, request, settle, savedUsers } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'debug']) console[name] = () => {};

const table = new DatabaseSync(':memory:');
table.exec('CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email_encrypted TEXT, visit_count INTEGER, email_lookup TEXT, email_lookup_iv TEXT, email_lookup_key TEXT)');
table.function('start_of', { deterministic: true }, (text, n) => (text === null ? null : String(text).slice(0, n)));

const read = []; // how many visitors each search for the save gave
const kiosk = create({
    settings: (config) => { config.validationRules.emailRequired = false; },
    answer: (sql, params) => {
        if (!/^SELECT \* FROM users/.test(sql)) return undefined;
        const rows = table.prepare(sql.replace(/LEFT\(/g, 'start_of(')).all(...params);
        read.push(rows.length);
        return rows;
    }
});
test.after(async () => { await settle(); kiosk.remove(); });
for (const [name, email] of [['Ana', 'ana@example.test'], ['Ben', 'ben@example.test'], ['', 'nameless@example.test'], ['Dina', null]]) {
    table.prepare('INSERT INTO users (name, email_encrypted, visit_count) VALUES (?, ?, 1)').run(name, email && kiosk.auth.encryptEmail(email));
}

async function signOff(name, email) {
    const preset = kiosk.config.contentSettings.pledgePresets[0];
    const { status, text } = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { body: { device: 'tablet', theme: 'nature', retention: 'longterm', userData: { name, email, pledge: preset.text, pledgePresetIds: [preset.id], pledgeTopics: [preset.topic], photoSkipped: true, answers: { 1: '5', 2: 'fun', 3: 'water' } } } });
    assert.equal(status, 200, text);
    await settle();
    return read.pop();
}

test('without an email no visitor is read, and the sign off makes a visitor of its own', async () => {
    for (const email of ['', undefined, null]) assert.equal(await signOff('Dina', email), 0, `email ${email}`);
    assert.deepEqual(savedUsers(kiosk), Array(3).fill({ name: 'Dina', email: null }));
});

test('with an email the earlier visitor is still found', async () => {
    const before = savedUsers(kiosk).length;
    assert.ok(await signOff('ana', 'ANA@example.test') > 0);
    assert.equal(savedUsers(kiosk).length, before, 'the same email and name is the same visitor');
    assert.ok(kiosk.queries.some(({ sql, params }) => /^UPDATE users SET visit_count = visit_count \+ 1/.test(sql) && params[0] === 1));
    await signOff('Carl', 'ana@example.test');
    assert.equal(savedUsers(kiosk).length, before + 1, 'another name with the same email is a visitor of its own');
});
// <Jun Kai end>
