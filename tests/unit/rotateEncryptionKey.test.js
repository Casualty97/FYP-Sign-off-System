// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');

// core/db and the bluetooth reader are replaced before auth loads, so no MySQL connection is ever opened
function stub(name, exports) {
    const file = require.resolve(name);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
}
stub('../../backend/core/db', {});
stub('../../backend/features/assets/bluetooth', { isDeviceNearby: () => false });

const tool = require('../../database/rotate-encryption-key');
const KEY = crypto.randomBytes(32).toString('hex');
const OTHER = crypto.randomBytes(32).toString('hex');

function loadAuth(key) {
    if (key) process.env.ENCRYPTION_KEY = key;
    else delete process.env.ENCRYPTION_KEY;
    delete require.cache[require.resolve('../../backend/core/auth')];
    return require('../../backend/core/auth');
}

test('values the tool writes open in the server, and the other way round', () => {
    const auth = loadAuth(KEY);
    assert.strictEqual(auth.tryDecryptEmail(tool.encrypt(KEY, 'Visitor@Example.com')), 'Visitor@Example.com');
    assert.strictEqual(tool.decrypt(KEY, auth.encryptEmail('+65 9123 4567')), '+65 9123 4567');
    assert.strictEqual(tool.fingerprint(KEY), auth.keyFingerprint());
    assert.strictEqual(tool.decrypt(OTHER, auth.encryptEmail('a@b.c')), null);
});

test('without ENCRYPTION_KEY the tool uses the same development key as the server', () => {
    const auth = loadAuth(null);
    assert.ok(auth.usesDevelopmentKey());
    assert.strictEqual(tool.fingerprint(tool.DEV_KEY), auth.keyFingerprint());
    assert.strictEqual(auth.tryDecryptEmail(tool.encrypt(tool.DEV_KEY, 'x@y.z')), 'x@y.z');
});

test('each value is moved, skipped or reported as unreadable', () => {
    const onOld = tool.encrypt(KEY, 'old@x.y');
    const onNew = tool.encrypt(OTHER, 'new@x.y');
    assert.deepStrictEqual(tool.plan(onOld, KEY, OTHER), { action: 'move', text: 'old@x.y' });
    assert.deepStrictEqual(tool.plan(onNew, KEY, OTHER), { action: 'done' });
    // a first run has no new key yet, so a value on another key is unreadable, not "done"
    assert.deepStrictEqual(tool.plan(onNew, KEY, null), { action: 'unreadable' });
    assert.deepStrictEqual(tool.plan('not:a:value', KEY, OTHER), { action: 'unreadable' });
    assert.deepStrictEqual(tool.plan('plain text', KEY, OTHER), { action: 'unreadable' });
    // a cut value fails the GCM check instead of giving wrong text
    assert.deepStrictEqual(tool.plan(onOld.slice(0, -2), KEY, OTHER), { action: 'unreadable' });
});

test('the .env text gets the new key in place, and keeps everything else', () => {
    const text = 'SMTP_USER=a\r\nENCRYPTION_KEY=abc\r\nSESSION_SECRET=s\r\n';
    assert.strictEqual(tool.withKey(text, 'f'.repeat(64)), `SMTP_USER=a\r\nENCRYPTION_KEY=${'f'.repeat(64)}\r\nSESSION_SECRET=s\r\n`);
    // with two ENCRYPTION_KEY lines the servers read the last one, so that is the one replaced
    const twice = tool.withKey('ENCRYPTION_KEY=one\nENCRYPTION_KEY=two\n', 'e'.repeat(64));
    assert.strictEqual(require('dotenv').parse(twice).ENCRYPTION_KEY, 'e'.repeat(64));
    assert.strictEqual(tool.withKey('export ENCRYPTION_KEY=abc\n', 'e'), 'ENCRYPTION_KEY=e\n');
    assert.strictEqual(tool.withKey('A=1\n\n', 'e'), 'A=1\nENCRYPTION_KEY=e\n');
    assert.strictEqual(tool.withKey('', 'e'), 'ENCRYPTION_KEY=e\n');
});
// <Jun Kai end>
