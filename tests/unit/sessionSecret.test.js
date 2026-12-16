// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ensure } = require('../../backend/core/sessionSecret');

const PUBLIC = 'your-secret-key-change-in-production';

function tempFile() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-secret-'));
    return path.join(dir, 'data', 'session-secret');
}

test('a SESSION_SECRET in .env is used as it is', () => {
    const env = { SESSION_SECRET: 'from-env' };
    const file = tempFile();
    assert.strictEqual(ensure({ env, file }), 'env');
    assert.strictEqual(env.SESSION_SECRET, 'from-env');
    assert.ok(!fs.existsSync(file));
});

test('a SESSION_SECRET shorter than 32 characters is still used but warns once, without showing it', () => {
    const warned = [];
    const realWarn = console.warn;
    console.warn = (...args) => warned.push(args.join(' '));
    try {
        const short = { SESSION_SECRET: 'typed-by-hand-123' };
        assert.strictEqual(ensure({ env: short, file: tempFile() }), 'env');
        assert.strictEqual(short.SESSION_SECRET, 'typed-by-hand-123');
        assert.strictEqual(warned.length, 1);
        assert.match(warned[0], /shorter than 32 characters/);
        assert.ok(!warned[0].includes('typed-by-hand-123'));
        assert.ok(!warned[0].includes(String('typed-by-hand-123'.length)));
        warned.length = 0;
        assert.strictEqual(ensure({ env: { SESSION_SECRET: 'x'.repeat(32) }, file: tempFile() }), 'env');
        assert.strictEqual(warned.length, 0);
    } finally {
        console.warn = realWarn;
    }
});

test('without one, a random secret is saved and the next start reads the same one', () => {
    const file = tempFile();
    const first = {};
    assert.strictEqual(ensure({ env: first, file }), 'new');
    assert.match(first.SESSION_SECRET, /^[0-9a-f]{64}$/);
    assert.notStrictEqual(first.SESSION_SECRET, PUBLIC);
    const second = {};
    assert.strictEqual(ensure({ env: second, file }), 'file');
    assert.strictEqual(second.SESSION_SECRET, first.SESSION_SECRET);
});

test('two servers starting together end up with the same secret', () => {
    const file = tempFile();
    const a = {};
    const b = {};
    // b decides to create the file after a already has: the "wx" write fails and b reads a's value
    ensure({ env: a, file });
    const realRead = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = (...args) => {
        if (args[0] === file && reads++ === 0) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
        return realRead(...args);
    };
    try {
        assert.strictEqual(ensure({ env: b, file, random: () => 'b'.repeat(64) }), 'file');
    } finally {
        fs.readFileSync = realRead;
    }
    assert.strictEqual(b.SESSION_SECRET, a.SESSION_SECRET);
});

test('a file the other server created but has not written yet is waited for, not replaced', async () => {
    const file = tempFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    // a second process says it is ready, then writes its value 200 ms later, while ensure() waits
    const writer = require('child_process').spawn(process.execPath, ['-e',
        `console.log('ready'); setTimeout(() => require('fs').writeFileSync(process.argv[1], 'd'.repeat(64)), 200)`, file]);
    const exited = new Promise((resolve) => writer.once('exit', resolve));
    const env = {};
    await new Promise((resolve) => writer.stdout.once('data', resolve)); // a slow start of the process does not count against the 2 s
    assert.strictEqual(ensure({ env, file, random: () => 'e'.repeat(64) }), 'file');
    await exited;
    assert.strictEqual(env.SESSION_SECRET, 'd'.repeat(64));
    assert.strictEqual(fs.readFileSync(file, 'utf8'), 'd'.repeat(64));
});

test('an empty file left by a crash is replaced', () => {
    const file = tempFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '');
    const env = {};
    assert.strictEqual(ensure({ env, file, random: () => 'c'.repeat(64) }), 'file');
    assert.strictEqual(env.SESSION_SECRET, 'c'.repeat(64));
    assert.strictEqual(fs.readFileSync(file, 'utf8').trim(), 'c'.repeat(64));
});

test('when nothing can be saved, the secret is still random, never the public string', () => {
    const blocker = tempFile();
    fs.mkdirSync(path.dirname(path.dirname(blocker)), { recursive: true });
    fs.writeFileSync(path.dirname(blocker), 'a file where the folder should be');
    const env = {};
    assert.strictEqual(ensure({ env, file: blocker }), 'memory');
    assert.match(env.SESSION_SECRET, /^[0-9a-f]{64}$/);
});
// <Jun Kai end>
