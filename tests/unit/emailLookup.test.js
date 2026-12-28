// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

// core/db and the bluetooth reader are replaced before auth loads, so no MySQL connection is ever opened
let currentDb = null;
function stub(name, exports) {
    const file = require.resolve(name);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
stub('../../backend/core/db', { sidePool: (...args) => currentDb.sidePool(...args) });
stub('../../backend/features/assets/bluetooth', { isDeviceNearby: () => false });
const auth = require('../../backend/core/auth');

// a stand-in for core/db: sidePool().promise().query() answers from a small list of users rows
function fakeDb(users, { columns = 3 } = {}) {
    const updates = [];
    const notFilled = (u, fp) => !u.email_lookup || !u.email_lookup_key || u.email_lookup_key !== fp
        || !u.email_lookup_iv || u.email_lookup_iv !== String(u.email_encrypted).slice(0, 32);
    const conn = {
        async query(sql, params = []) {
            // like MySQL: an UPDATE that does not name last_visit moves it to now
            const moved = /last_visit = last_visit/.test(sql) ? {} : { last_visit: 'now' };
            if (/information_schema/.test(sql)) return [[{ n: columns }]];
            if (/^\s*UPDATE users SET email_lookup = NULL/.test(sql)) {
                for (const u of users) {
                    if (!u.email_encrypted && u.email_lookup) Object.assign(u, moved, { email_lookup: null, email_lookup_iv: null, email_lookup_key: null });
                }
                return [{ affectedRows: 0 }];
            }
            if (/^\s*SELECT id, email_encrypted FROM users/.test(sql)) {
                const [lastId, fp] = params;
                return [users.filter((u) => u.id > lastId && u.email_encrypted && notFilled(u, fp)).sort((a, b) => a.id - b.id).slice(0, 200)];
            }
            if (/^\s*UPDATE users SET email_lookup = \?/.test(sql)) {
                updates.push(params);
                const [value, fp, id, encrypted] = params;
                const u = users.find((x) => x.id === id && x.email_encrypted === encrypted);
                if (!u) return [{ affectedRows: 0 }];
                Object.assign(u, moved, { email_lookup: value, email_lookup_iv: u.email_encrypted.slice(0, 32), email_lookup_key: fp });
                return [{ affectedRows: 1 }];
            }
            throw new Error(`unexpected query: ${sql}`);
        },
    };
    return { exports: { sidePool: () => ({ promise: () => conn }) }, updates };
}

function loadWith(fake) {
    currentDb = fake.exports;
    const modPath = require.resolve('../../backend/features/feedback/emailLookup');
    delete require.cache[modPath];
    return require(modPath);
}

function encryptWithOtherKey(email) {
    const iv = crypto.randomBytes(16);
    const cipher = crypto.createCipheriv('aes-256-gcm', crypto.randomBytes(32), iv);
    const data = cipher.update(email, 'utf8', 'hex') + cipher.final('hex');
    return `${iv.toString('hex')}:${cipher.getAuthTag().toString('hex')}:${data}`;
}

test('the email hash ignores case, depends on the key and is 64 hex characters', () => {
    const a = auth.emailLookup('Visitor@Example.com');
    assert.match(a, /^[0-9a-f]{64}$/);
    assert.strictEqual(a, auth.emailLookup('visitor@example.com'));
    assert.notStrictEqual(a, auth.emailLookup(' visitor@example.com'), 'spaces are part of the hash, like the old compare');
    assert.notStrictEqual(a, auth.emailLookupWithKey('11'.repeat(32), 'visitor@example.com'));
    assert.strictEqual(auth.emailLookup(''), null);
    assert.strictEqual(auth.emailLookup(undefined), null);
});

test('before the columns exist, where() adds nothing so the old full decrypt runs', async () => {
    const mod = loadWith(fakeDb([], { columns: 2 }));
    await mod.checkColumns();
    assert.deepStrictEqual(mod.where('a@b.co'), { sql: '', params: [] });
});

test('with the columns, where() keeps rows not filled yet and rows whose hash matches', async () => {
    const mod = loadWith(fakeDb([]));
    await mod.checkColumns();
    const w = mod.where('A@b.co');
    assert.strictEqual(w.sql, ` AND (${mod.NOT_FILLED} OR email_lookup = ?)`);
    assert.deepStrictEqual(w.params, [auth.keyFingerprint(), auth.emailLookup('a@b.co')]);
    assert.deepStrictEqual(mod.where(''), { sql: '', params: [] });
    assert.deepStrictEqual(mod.where(undefined), { sql: '', params: [] });
});

test('the sweep fills every row once, marks emails this key cannot open and refills rewritten rows', async () => {
    const good = auth.encryptEmail('Mixed@Case.org');
    const users = [
        { id: 1, email_encrypted: good },
        { id: 2, email_encrypted: encryptWithOtherKey('x@y.z') },
        { id: 3, email_encrypted: 'not-an-encrypted-value' },
        { id: 4, email_encrypted: null, email_lookup: 'f'.repeat(64), email_lookup_iv: 'a'.repeat(32), email_lookup_key: 'k' },
    ];
    for (const u of users) u.last_visit = `visit ${u.id}`;
    const fake = fakeDb(users);
    const mod = loadWith(fake);
    assert.deepStrictEqual(await mod.sweep(), { filled: 1, undecryptable: 2 });
    assert.strictEqual(users[0].email_lookup, auth.emailLookup('mixed@case.org'));
    assert.strictEqual(users[0].email_lookup_key, auth.keyFingerprint());
    assert.deepStrictEqual(fake.updates[0].slice(2), [1, good], 'the fill only writes over the value it decrypted');
    assert.strictEqual(users[1].email_lookup, mod.UNDECRYPTABLE);
    assert.strictEqual(users[2].email_lookup, mod.UNDECRYPTABLE);
    assert.strictEqual(users[3].email_lookup, null, 'a cleared email clears its hash');

    // nothing left to do: the marked rows are not decrypted again
    assert.deepStrictEqual(await mod.sweep(), { filled: 0, undecryptable: 0 });

    // code that writes email_encrypted again (a returning visitor with a new email) leaves the old hash behind
    users[0].email_encrypted = auth.encryptEmail('new@case.org');
    assert.deepStrictEqual(await mod.sweep(), { filled: 1, undecryptable: 0 });
    assert.strictEqual(users[0].email_lookup, auth.emailLookup('new@case.org'));

    // rows filled under another key are filled again for this one
    for (const u of users) if (u.email_lookup_key) u.email_lookup_key = 'another-key-0000';
    assert.deepStrictEqual(await mod.sweep(), { filled: 1, undecryptable: 2 });
    assert.deepStrictEqual(users.map((u) => u.last_visit), ['visit 1', 'visit 2', 'visit 3', 'visit 4'], 'a fill is no visit');
});

test('each UPDATE of a visitor says what becomes of last_visit, because MySQL moves it to now else', () => {
    const { readdirSync, readFileSync } = require('fs'), path = require('path'), root = path.join(__dirname, '../..'), found = [];
    // not scripts/setup: an old database may not have the column yet
    for (const folder of ['backend', 'database']) for (const name of readdirSync(path.join(root, folder), { recursive: true })) {
        if (!name.endsWith('.js') || name.includes('node_modules')) continue;
        for (const [sql] of readFileSync(path.join(root, folder, name), 'utf8').matchAll(/UPDATE (?:users|\$\{table\}) SET[^`'"]*/g)) found.push([path.basename(name), /last_visit = |\$\{keep\}/.test(sql)]);
    }
    assert.ok(found.length > 5, String(found.length));
    assert.deepStrictEqual(found.filter(([, said]) => !said), []);
    assert.match(String(require('../../database/rotate-encryption-key').COLUMNS.find(({ table }) => table === 'users').keep), /last_visit = last_visit/);
});

test('a row changed between the read and the write is left for the next sweep', async () => {
    const users = [{ id: 7, email_encrypted: auth.encryptEmail('a@b.co') }];
    const fake = fakeDb(users);
    const mod = loadWith(fake);
    const realFind = Array.prototype.find;
    // the visitor's email is rewritten just before the fill writes
    users[0].email_encrypted_next = auth.encryptEmail('c@d.co');
    Array.prototype.find = function (fn) {
        if (this === users && users[0].email_encrypted_next) { users[0].email_encrypted = users[0].email_encrypted_next; delete users[0].email_encrypted_next; }
        return realFind.call(this, fn);
    };
    try {
        assert.deepStrictEqual(await mod.sweep(), { filled: 0, undecryptable: 0 });
    } finally {
        Array.prototype.find = realFind;
    }
    assert.strictEqual(users[0].email_lookup, undefined);
    assert.deepStrictEqual(await mod.sweep(), { filled: 1, undecryptable: 0 });
    assert.strictEqual(users[0].email_lookup, auth.emailLookup('c@d.co'));
});

test('the columns are looked for again a minute after MySQL did not answer, whatever the clock of the PC says', async (t) => {
    let away = true, asked = 0;
    const fake = fakeDb([]);
    const conn = fake.exports.sidePool().promise();
    const ask = conn.query;
    conn.query = async (...args) => { asked++; if (away) throw Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }); return ask(...args); };
    const steady = performance.now(), date = Date.now();
    let passed = 0;
    t.mock.method(performance, 'now', () => steady + passed);
    t.mock.method(Date, 'now', () => date - 8 * 60 * 60 * 1000); // set back by 8 hours right after the start
    const mod = loadWith({ exports: { sidePool: () => ({ promise: () => conn }) } });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    await settle();
    away = false;
    passed = 59 * 1000;
    mod.where('a@b.co');
    await settle();
    assert.strictEqual(asked, 1, 'not at every question');
    passed = 60 * 1000;
    mod.where('a@b.co');
    await settle();
    assert.strictEqual(asked, 2);
    assert.match(mod.where('a@b.co').sql, /email_lookup = \?/);
});

test('with EMAIL_LOOKUP_FILL=off (the load lab) start() writes no row, also not rows of other visitors', async () => {
    const users = [{ id: 3, email_encrypted: encryptWithOtherKey('other@b.co') }, { id: 4, email_encrypted: '', email_lookup: 'old' }];
    const fake = fakeDb(users);
    const mod = loadWith(fake);
    try {
        mod.start({ env: { EMAIL_LOOKUP_FILL: 'off' } });
        await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
        mod.stop();
    }
    assert.deepStrictEqual(fake.updates, []);
    assert.strictEqual(users[0].email_lookup, undefined);
    assert.strictEqual(users[1].email_lookup, 'old');
});

// ---- migration 027: MySQL keeps the answer "is this hash still good" itself, with an index

test('with migration 027 a search names the ranges of its index and never compares the start of each email', async () => {
    const mod = loadWith(fakeDb([], { columns: 4 }));
    await mod.checkColumns();
    const { sql, params } = mod.where('A@b.co');
    assert.strictEqual(sql, ` AND (${mod.NOT_FILLED_INDEXED} OR (email_lookup_valid = ? AND email_lookup = ?)) ORDER BY id`);
    assert.doesNotMatch(sql, /LEFT\(|email_lookup_iv|email_lookup_key|email_encrypted/, 'these make MySQL read every visitor');
    assert.ok(sql.includes(`email_lookup_valid <> '${mod.NO_EMAIL}'`), 'or every visitor without an email is read');
    assert.deepStrictEqual(params, [auth.keyFingerprint(), auth.keyFingerprint(), auth.emailLookup('a@b.co')]);
    assert.strictEqual((sql.match(/\?/g) || []).length, params.length);
    assert.deepStrictEqual(mod.where(''), { sql: '', params: [] });
});

test('a server that runs while migration 027 is applied, or while an older backup is loaded, searches the right way within a minute', async (t) => {
    const fake = fakeDb([]);
    const conn = fake.exports.sidePool().promise();
    let columns = 3, asked = 0;
    const steady = performance.now();
    let passed = 0;
    t.mock.method(performance, 'now', () => steady + passed);
    const mod = loadWith({ exports: { sidePool: () => ({ promise: () => ({ ...conn, query: async () => { asked++; if (columns === null) throw new Error('away'); return [[{ n: columns }]]; } }) }) } });
    const search = async () => { const { sql } = mod.where('a@b.co'); await new Promise((resolve) => setImmediate(resolve)); return sql; };
    await mod.checkColumns();
    assert.match(await search(), /LEFT\(email_encrypted, 32\)/);
    assert.strictEqual(asked, 1, 'not at every question');
    columns = null; // MySQL does not answer the question about the columns: the search goes on with what is known, and so does the fill
    passed = 61 * 1000;
    assert.strictEqual(await mod.checkColumns(), true);
    await search();
    assert.strictEqual(asked, 2);
    assert.match(await search(), /LEFT\(email_encrypted, 32\)/);
    columns = 4;
    passed = 122 * 1000;
    await search();
    assert.match(await search(), /email_lookup_valid = \?/);
    assert.strictEqual(asked, 3);
    // an older backup is loaded while the server runs: a search for a column it lacks would fail every sign off
    columns = 3;
    passed = 183 * 1000;
    await search();
    assert.match(await search(), /LEFT\(email_encrypted, 32\)/, 'a backup from before 027');
    columns = 0;
    passed = 244 * 1000;
    await search();
    assert.strictEqual(await search(), '', 'a backup from before 019');
    columns = 4;
    passed = 305 * 1000;
    await search();
    assert.match(await search(), /email_lookup_valid = \?/);
    assert.strictEqual(asked, 6, 'once a minute');
});

test('the search with migration 027 finds the same visitors in the same order as the one before, in every state a row can be in', async () => {
    const { DatabaseSync } = require('node:sqlite'), { readFileSync } = require('fs'), path = require('path');
    const migration = readFileSync(path.join(__dirname, '../../database/migrations/027_users_email_lookup_valid.sql'), 'utf8');
    const rule = migration.match(/GENERATED ALWAYS AS (\(CASE[\s\S]*?END\)) VIRTUAL INVISIBLE/)[1].replace(/''/g, "'");
    const lite = (sql) => sql.replace(/LEFT\(/g, 'start_of('); // LEFT is a word of its own in SQLite
    const db = new DatabaseSync(':memory:');
    db.function('start_of', { deterministic: true }, (text, n) => (text === null ? null : String(text).slice(0, n)));
    db.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, email_encrypted TEXT COLLATE NOCASE, email_lookup TEXT COLLATE NOCASE, email_lookup_iv TEXT COLLATE NOCASE, email_lookup_key TEXT COLLATE NOCASE,
        email_lookup_valid TEXT COLLATE NOCASE GENERATED ALWAYS AS ${lite(rule)} VIRTUAL)`);

    const [before, after] = [loadWith(fakeDb([], { columns: 3 })), loadWith(fakeDb([], { columns: 4 }))];
    await before.checkColumns(); await after.checkColumns();
    const mine = auth.encryptEmail('me@b.co'), iv = mine.slice(0, 32), hash = auth.emailLookup('me@b.co'), key = auth.keyFingerprint();
    const add = db.prepare('INSERT INTO users (email_encrypted, email_lookup, email_lookup_iv, email_lookup_key) VALUES (?, ?, ?, ?)');
    for (const encrypted of [mine, auth.encryptEmail('other@b.co'), 'not-an-encrypted-value', '', null]) {
        for (const lookup of [hash, hash.toUpperCase(), auth.emailLookup('other@b.co'), after.UNDECRYPTABLE, '', null]) {
            for (const start of [iv, iv.toUpperCase(), String(encrypted).slice(0, 32), 'f'.repeat(32), '', null]) {
                for (const madeWith of [key, key.toUpperCase(), '0'.repeat(16), 'z'.repeat(16), 'no email', '', null]) add.run(encrypted, lookup, start, madeWith);
            }
        }
    }
    const find = (mod, email, more = '') => {
        const { sql, params } = mod.where(email);
        // not sorted here: the save takes the first visitor that fits. SQLite walks through the table backwards on purpose, so
        // only a search that sorts by itself gives the oldest first
        db.exec(`PRAGMA reverse_unordered_selects = ${mod === after ? 'ON' : 'OFF'}`);
        return db.prepare(lite(`SELECT id FROM users WHERE email_encrypted IS NOT NULL${more}${sql}`)).all(...params).map((row) => row.id);
    };
    for (const email of ['me@b.co', 'ME@b.co', 'other@b.co', 'nobody@b.co']) for (const more of ['', " AND email_encrypted != ''"]) {
        const old = find(before, email, more);
        assert.ok(old.length > 100);
        assert.deepStrictEqual(find(after, email, more), old, `${email}${more}`);
    }
    assert.ok(find(after, 'me@b.co').length > find(after, 'nobody@b.co').length, 'the visitor with the right hash is found');
    assert.match(rule, new RegExp(after.NO_EMAIL), 'the migration and the search use the same text for a visitor without an email');
});

test('migration 027 does only what is missing, from every half state, so it can run twice', () => {
    const { DatabaseSync } = require('node:sqlite'), { readFileSync } = require('fs'), path = require('path');
    const migration = readFileSync(path.join(__dirname, '../../database/migrations/027_users_email_lookup_valid.sql'), 'utf8');
    const parts = migration.match(/SET @parts := ([\s\S]*?);\s+SET @statement := IF\(@parts = '', 'SELECT 1', CONCAT\('ALTER TABLE users ', @parts\)\);/)[1].replace(/\bIF\(/g, 'iif(');
    const db = new DatabaseSync(':memory:');
    db.function('DATABASE', () => 'kiosk');
    db.exec(`ATTACH ':memory:' AS information_schema;
        CREATE TABLE information_schema.COLUMNS (TABLE_SCHEMA TEXT, TABLE_NAME TEXT, COLUMN_NAME TEXT);
        CREATE TABLE information_schema.STATISTICS (TABLE_SCHEMA TEXT, TABLE_NAME TEXT, INDEX_NAME TEXT)`);
    for (const column of [0, 1]) for (const index of [0, 1]) for (const oldIndex of [0, 1]) {
        db.exec('DELETE FROM information_schema.COLUMNS; DELETE FROM information_schema.STATISTICS');
        // the names of another database and another table must not count
        for (const [schema, table, all] of [['kiosk', 'users', false], ['other', 'users', true], ['kiosk', 'users_old', true]]) {
            if (all || column) db.prepare('INSERT INTO information_schema.COLUMNS VALUES (?, ?, ?)').run(schema, table, 'email_lookup_valid');
            // MySQL has one row for each column of an index
            if (all ? !index : index) for (let i = 0; i < 2; i++) db.prepare('INSERT INTO information_schema.STATISTICS VALUES (?, ?, ?)').run(schema, table, 'idx_users_email_lookup_valid');
            if (all ? !oldIndex : oldIndex) db.prepare('INSERT INTO information_schema.STATISTICS VALUES (?, ?, ?)').run(schema, table, 'idx_users_email_lookup');
        }
        const done = db.prepare(`SELECT ${parts} AS parts`).get().parts;
        assert.deepStrictEqual(done.match(/(ADD COLUMN|ADD INDEX|DROP INDEX) \w+/g) || [],
            [...(column ? [] : ['ADD COLUMN email_lookup_valid']), ...(index ? [] : ['ADD INDEX idx_users_email_lookup_valid']), ...(oldIndex ? ['DROP INDEX idx_users_email_lookup'] : [])]);
        assert.match(done, column ? /^(?!.*CASE)/ : /VIRTUAL INVISIBLE/);
    }
});
// <Jun Kai end>
