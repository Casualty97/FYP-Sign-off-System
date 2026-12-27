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
// <Jun Kai end>
