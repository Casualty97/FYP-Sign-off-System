// Owner: Role 3, Jun Kai.
// The search for earlier sign offs with the same email, through the real routes: the daily limit, a visitor who comes back
// and a visitor without an email (staff turned "email required" off). The routes run with a stand in for the database, and
// every question about the visitors runs on a real table in memory, in the way of before migration 027 and in the new one.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { create, request, settle, savedUsers } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'debug']) console[name] = () => {};

const lite = (sql) => sql.replace(/LEFT\(/g, 'start_of('); // LEFT is a word of its own in SQLite
const rule = fs.readFileSync(path.join(__dirname, '../../database/migrations/027_users_email_lookup_valid.sql'), 'utf8').match(/GENERATED ALWAYS AS (\(CASE[\s\S]*?END\)) VIRTUAL INVISIBLE/)[1].replace(/''/g, "'");

for (const [way, columns] of [['the search of before migration 027', 3], ['the search with migration 027', 4]]) {
    test(way, async (t) => {
        const table = new DatabaseSync(':memory:');
        table.function('start_of', { deterministic: true }, (text, n) => (text === null ? null : String(text).slice(0, n)));
        table.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email_encrypted TEXT, visit_count INTEGER DEFAULT 1, created_at TEXT, last_visit TEXT, email_lookup TEXT, email_lookup_iv TEXT, email_lookup_key TEXT${columns === 4 ? `, email_lookup_valid TEXT GENERATED ALWAYS AS ${lite(rule)} VIRTUAL` : ''})`);
        const asked = []; // each search: its text and the visitors it gave
        let today = [];
        const kiosk = create({
            settings: (config) => { config.validationRules.emailRequired = false; },
            answer: (sql, params) => {
                if (/information_schema\.COLUMNS/.test(sql)) return [{ n: columns }];
                if (/FROM feedback\s+WHERE user_id IN/.test(sql) && /COUNT/.test(sql)) { today = params; return [{ count: params.includes(3) ? 1 : 0 }]; }
                if (!/^\s*SELECT (\*|id, name, email_encrypted)[\s\S]*FROM users/.test(sql)) return undefined;
                const rows = table.prepare(lite(sql)).all(...params);
                asked.push({ sql, ids: rows.map((row) => row.id) });
                return rows;
            }
        });
        t.after(async () => { await settle(); kiosk.remove(); });
        const { auth } = kiosk;
        const add = table.prepare('INSERT INTO users (id, name, email_encrypted, email_lookup, email_lookup_iv, email_lookup_key) VALUES (?, ?, ?, ?, ?, ?)');
        const visitor = (id, name, email, filled) => {
            const encrypted = email && auth.encryptEmail(email);
            add.run(id, name, encrypted, ...(filled ? [auth.emailLookup(email), encrypted.slice(0, 32), auth.keyFingerprint()] : [null, null, null]));
        };
        visitor(1, 'Ana', 'ana@example.test', true);
        visitor(2, 'Ana', 'ana@example.test', false); // the same visitor once more, not filled yet: the older one counts
        visitor(3, 'Ben', 'ben@example.test', true);
        visitor(4, 'Dina', null, false);
        visitor(5, 'Eve', 'eve@example.test', true);
        await settle();

        const signOff = async (name, email) => {
            asked.length = 0;
            const preset = kiosk.config.contentSettings.pledgePresets[0];
            const answer = await request(kiosk, 'POST', '/api/feedback/submit-feedback', { body: { device: 'tablet', theme: 'nature', retention: 'longterm', userData: { name, email, pledge: preset.text, pledgePresetIds: [preset.id], pledgeTopics: [preset.topic], photoSkipped: true, answers: { 1: '5', 2: 'fun', 3: 'water' } } } });
            await settle();
            return answer;
        };
        const cameBack = () => kiosk.queries.filter(({ sql }) => /^UPDATE users SET visit_count = visit_count \+ 1/.test(sql)).map(({ params }) => params[0]);

        // a visitor who comes back: both searches find the two rows, and the save takes the oldest
        assert.equal((await signOff('ana', 'ANA@example.test')).status, 200);
        assert.deepEqual(asked.map(({ ids }) => ids), [[1, 2], [1, 2]], 'the limit asks, then the save, and nobody else is read');
        assert.ok(asked.every(({ sql }) => /email_lookup_valid/.test(sql) === (columns === 4)));
        if (columns === 4) for (const { sql } of asked) assert.match(sql, / ORDER BY id\s*$/, 'the search sorts, so nothing may stand behind it');
        assert.deepEqual(today, [1, 2], 'the daily limit counts every visitor with this email');
        assert.deepEqual(cameBack(), [1]);
        assert.deepEqual(savedUsers(kiosk), []);

        // the second sign off of a day is refused, whatever the name
        assert.equal((await signOff('Somebody', 'ben@example.test')).status, 429);
        assert.deepEqual(today, [3]);

        // another name with the same email is a visitor of its own
        assert.equal((await signOff('Carl', 'eve@example.test')).status, 200);
        assert.deepEqual(savedUsers(kiosk), [{ name: 'Carl', email: 'eve@example.test' }]);

        // without an email nobody is read, and the sign off makes a visitor of its own
        for (const email of ['', undefined, null]) {
            assert.equal((await signOff('Dina', email)).status, 200);
            assert.deepEqual(asked.map(({ ids }) => ids), [[]], `email ${email}`);
        }
        assert.deepEqual(savedUsers(kiosk).slice(1), Array(3).fill({ name: 'Dina', email: null }));
        assert.deepEqual(cameBack(), [1]);
    });
}
// <Jun Kai end>
