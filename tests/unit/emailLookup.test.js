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
function fakeDb(users, { columns = 2 } = {}) {
    const updates = [];
    const conn = {
        async query(sql, params = []) {
            if (/information_schema/.test(sql)) return [[{ n: columns }]];
            if (/^\s*UPDATE users SET email_lookup = NULL/.test(sql)) {
                let changed = 0;
                for (const u of users) {
                    if (!u.email_encrypted && (u.email_lookup || u.email_lookup_iv)) { u.email_lookup = null; u.email_lookup_iv = null; changed++; }
                }
                return [{ affectedRows: changed }];
            }
            if (/^\s*SELECT id, email_encrypted FROM users/.test(sql)) {
                const notFilled = (u) => !u.email_lookup || !u.email_lookup_iv || u.email_lookup_iv !== String(u.email_encrypted).slice(0, 32);
                return [users.filter((u) => u.id > params[0] && u.email_encrypted && notFilled(u)).sort((a, b) => a.id - b.id).slice(0, 200)];
            }
            if (/^\s*UPDATE users SET email_lookup = \?/.test(sql)) {
                updates.push(params);
                const u = users.find((x) => x.id === params[2] && x.email_encrypted === params[3]);
                if (!u) return [{ affectedRows: 0 }];
                u.email_lookup = params[0];
                u.email_lookup_iv = params[1];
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
    const mod = loadWith(fakeDb([], { columns: 0 }));
    await mod.checkColumns();
    assert.deepStrictEqual(mod.where('a@b.co'), { sql: '', params: [] });
});

test('with the columns, where() keeps rows not filled yet and rows whose hash matches', async () => {
    const mod = loadWith(fakeDb([]));
    await mod.checkColumns();
    const w = mod.where('A@b.co');
    assert.strictEqual(w.sql, ` AND (${mod.NOT_FILLED} OR email_lookup = ?)`);
    assert.deepStrictEqual(w.params, [auth.emailLookup('a@b.co')]);
    assert.deepStrictEqual(mod.where(''), { sql: '', params: [] });
    assert.deepStrictEqual(mod.where(undefined), { sql: '', params: [] });
});

test('the sweep fills decryptable rows, skips the rest and refills a row whose email was written again', async () => {
    const good = auth.encryptEmail('Mixed@Case.org');
    const users = [
        { id: 1, email_encrypted: good, email_lookup: null, email_lookup_iv: null },
        { id: 2, email_encrypted: encryptWithOtherKey('x@y.z'), email_lookup: null, email_lookup_iv: null },
        { id: 3, email_encrypted: 'not-an-encrypted-value', email_lookup: null, email_lookup_iv: null },
        { id: 4, email_encrypted: null, email_lookup: 'f'.repeat(64), email_lookup_iv: 'a'.repeat(32) },
    ];
    const fake = fakeDb(users);
    const mod = loadWith(fake);
    const first = await mod.sweep();
    assert.deepStrictEqual(first, { filled: 1, failed: 1 });
    assert.strictEqual(users[0].email_lookup, auth.emailLookup('mixed@case.org'));
    assert.strictEqual(users[0].email_lookup_iv, good.slice(0, 32));
    assert.deepStrictEqual(fake.updates[0].slice(2), [1, good], 'the fill only writes the value it decrypted');
    assert.strictEqual(users[1].email_lookup, null);
    assert.strictEqual(users[2].email_lookup, null);
    assert.strictEqual(users[3].email_lookup, null, 'a cleared email clears its hash');

    // a second sweep does not decrypt the failed row again
    assert.deepStrictEqual(await mod.sweep(), { filled: 0, failed: 0 });

    // code that writes email_encrypted again (a returning visitor with a new email) leaves the old hash behind
    users[0].email_encrypted = auth.encryptEmail('new@case.org');
    assert.deepStrictEqual(await mod.sweep(), { filled: 1, failed: 0 });
    assert.strictEqual(users[0].email_lookup, auth.emailLookup('new@case.org'));
});

test('ivOf reads only a 32 character hex IV', async () => {
    const mod = loadWith(fakeDb([]));
    assert.strictEqual(mod.ivOf(`${'ab'.repeat(16)}:x:y`), 'ab'.repeat(16));
    assert.strictEqual(mod.ivOf('short:x:y'), null);
    assert.strictEqual(mod.ivOf(null), null);
});
// <Jun Kai end>
