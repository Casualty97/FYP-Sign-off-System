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
// main() is run with a stand in for mysql2 that records where it would connect and then stops the run
function withFakeMysql(seen) {
    const file = require.resolve('mysql2/promise');
    const before = require.cache[file];
    require.cache[file] = { id: file, filename: file, loaded: true, exports: { createConnection: async (config) => { seen.push(config); throw new Error('stopped by the test'); } } };
    return () => { if (before) require.cache[file] = before; else delete require.cache[file]; };
}

async function runMain(shellDb) {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotate-key-'));
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, 'DB_HOST=127.0.0.1\nDB_PORT=3399\nDB_NAME=file_db\n');
    const saved = {};
    for (const name of tool.DB_SETTINGS || ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) { saved[name] = process.env[name]; delete process.env[name]; }
    Object.assign(process.env, shellDb);
    const seen = [];
    const restore = withFakeMysql(seen);
    let error = null;
    try {
        await tool.main(['--env', envFile, '--server-ports', '1']);
    } catch (e) {
        error = e;
    } finally {
        restore();
        for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
        fs.rmSync(dir, { recursive: true, force: true });
    }
    return { error, seen };
}

test('a database name set in the shell is refused, so the key cannot go to another install', async () => {
    const { error, seen } = await runMain({ DB_NAME: 'shell_db' });
    assert.deepStrictEqual(seen.map((c) => c.database), [], 'no connection may be opened');
    assert.match(String(error && error.message), /DB_NAME is set in this shell/);
});

test('without database settings in the shell the tool connects to the database of its own .env file', async () => {
    const { error, seen } = await runMain({});
    assert.strictEqual(seen.length, 1);
    assert.strictEqual(seen[0].database, 'file_db');
    assert.strictEqual(seen[0].port, 3399);
    assert.match(String(error && error.message), /stopped by the test/);
});

test('the running kiosk check also tries the PORT, KIOSK_PORT and BIND_HOST of the .env', () => {
    const shown = (list) => list.map((t) => `${t.host}:${t.port}`).sort();
    assert.deepStrictEqual(shown(tool.serverTargets({}, [3000, 3003], false)), ['127.0.0.1:3000', '127.0.0.1:3003']);
    assert.deepStrictEqual(shown(tool.serverTargets({ PORT: '4000', KIOSK_PORT: '4003' }, [3000, 3003], false)),
        ['127.0.0.1:3000', '127.0.0.1:3003', '127.0.0.1:4000', '127.0.0.1:4003']);
    // server.js listens only on a BIND_HOST that names one address, so 127.0.0.1 would never answer there
    assert.deepStrictEqual(shown(tool.serverTargets({ PORT: '4000', BIND_HOST: '192.168.1.20' }, [3000], false)),
        ['127.0.0.1:3000', '127.0.0.1:4000', '192.168.1.20:3000', '192.168.1.20:4000']);
    assert.deepStrictEqual(shown(tool.serverTargets({ PORT: '3000', BIND_HOST: '0.0.0.0' }, [3000, 3003], false)), ['127.0.0.1:3000', '127.0.0.1:3003']);
    assert.deepStrictEqual(shown(tool.serverTargets({ PORT: 'abc' }, [3000], false)), ['127.0.0.1:3000']);
    // --server-ports is the whole list, so a test run can leave the real kiosk's ports alone
    assert.deepStrictEqual(shown(tool.serverTargets({ PORT: '4000' }, [1], true)), ['127.0.0.1:1']);
});

test('answers() is true only while something listens on that host and port', async () => {
    const net = require('net');
    const server = net.createServer((socket) => socket.destroy());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    try {
        assert.strictEqual(await tool.answers('127.0.0.1', port), true);
    } finally {
        await new Promise((resolve) => server.close(resolve));
    }
    assert.strictEqual(await tool.answers('127.0.0.1', port), false);
});

test('--apply refuses while a kiosk answers on the PORT of its .env, before anything is written', async () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const net = require('net');
    const server = net.createServer((socket) => socket.destroy());
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address();
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotate-key-'));
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, `DB_NAME=file_db\nPORT=${port}\n`);
    const saved = {};
    for (const name of [...tool.DB_SETTINGS, 'ENCRYPTION_KEY']) { saved[name] = process.env[name]; delete process.env[name]; }
    // a stand in database with no encrypted columns, so the run reaches the running kiosk check
    const conn = {
        async query(sql) {
            if (/SELECT DATABASE\(\)/.test(sql)) return [[{ db: 'file_db', host: 'test', port: 3399 }]];
            if (/information_schema/.test(sql)) return [[]];
            throw new Error(`unexpected query: ${sql.slice(0, 40)}`);
        },
        async end() {},
    };
    const file = require.resolve('mysql2/promise');
    const before = require.cache[file];
    require.cache[file] = { id: file, filename: file, loaded: true, exports: { createConnection: async () => conn } };
    let error = null;
    try {
        await tool.main(['--env', envFile, '--apply', '--database', 'file_db']);
    } catch (e) {
        error = e;
    } finally {
        if (before) require.cache[file] = before; else delete require.cache[file];
        for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
        await new Promise((resolve) => server.close(resolve));
    }
    try {
        assert.match(String(error && error.message), new RegExp(`Something answers on 127\\.0\\.0\\.1:${port}:`));
        assert.ok(!fs.existsSync(path.join(dir, 'data', 'key-rotation')), 'nothing may be written');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('--backup must name a backup that is there, not empty and from the last 24 hours', () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-check-'));
    try {
        const file = path.join(dir, 'kiosk.sql');
        fs.writeFileSync(file, '-- dump');
        const empty = path.join(dir, 'empty.sql');
        fs.writeFileSync(empty, '');
        const folder = path.join(dir, 'update-backup');
        fs.mkdirSync(folder);
        const now = Date.now();
        assert.match(tool.backupProblem(undefined, now), /needs --backup/);
        assert.match(tool.backupProblem(path.join(dir, 'missing.sql'), now), /was not found/);
        assert.match(tool.backupProblem(empty, now), /is empty/);
        assert.match(tool.backupProblem(folder, now), /is empty/, 'a folder with no file in it is no backup');
        assert.equal(tool.backupProblem(file, now), null);
        fs.writeFileSync(path.join(folder, 'database.sql'), '-- dump');
        assert.equal(tool.backupProblem(folder, now), null, 'an update backup folder with a file in it counts');
        assert.match(tool.backupProblem(file, now + 25 * 60 * 60 * 1000), /more than 24 hours old/);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('--apply on the real database refuses without --real and a backup, before anything is written', async () => {
    const fs = require('fs');
    const os = require('os');
    const path = require('path');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rotate-real-'));
    const envFile = path.join(dir, '.env');
    fs.writeFileSync(envFile, 'DB_NAME=dp_kiosk_db\n');
    const saved = {};
    for (const name of [...tool.DB_SETTINGS, 'ENCRYPTION_KEY']) { saved[name] = process.env[name]; delete process.env[name]; }
    // a stand in for MySQL that answers as the real database with no encrypted columns; nothing real is opened
    const conn = {
        async query(sql) {
            if (/SELECT DATABASE\(\)/.test(sql)) return [[{ db: 'dp_kiosk_db', host: 'test', port: 3399 }]];
            if (/information_schema/.test(sql)) return [[]];
            throw new Error(`unexpected query: ${sql.slice(0, 40)}`);
        },
        async end() {},
    };
    const file = require.resolve('mysql2/promise');
    const before = require.cache[file];
    require.cache[file] = { id: file, filename: file, loaded: true, exports: { createConnection: async () => conn } };
    const run = async (extra) => {
        // a run loads the .env into process.env, and the next run would read that as a database set in the shell
        for (const name of tool.DB_SETTINGS) delete process.env[name];
        try {
            await tool.main(['--env', envFile, '--apply', '--database', 'dp_kiosk_db', '--server-ports', '1', ...extra]);
            return null;
        } catch (e) {
            return e;
        }
    };
    try {
        assert.match(String((await run([])).message), /make a backup first, then add --real --backup/);
        assert.match(String((await run(['--real'])).message), /needs --backup/);
        assert.match(String((await run(['--real', '--backup', path.join(dir, 'none.sql')])).message), /was not found/);
        assert.deepEqual(fs.readdirSync(dir), ['.env'], 'nothing is written before the backup check passes');
    } finally {
        if (before) require.cache[file] = before; else delete require.cache[file];
        for (const [name, value] of Object.entries(saved)) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

// <Jun Kai end>
