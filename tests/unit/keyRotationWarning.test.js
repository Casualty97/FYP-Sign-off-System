// Owner: Role 3, Jun Kai.
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const keyRotation = require('../../backend/core/keyRotation');

test('a pending.key file left by the rotation tool counts as an unfinished rotation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'key-rotation-'));
    const file = path.join(dir, 'pending.key');
    try {
        assert.equal(keyRotation.unfinished(file), false, 'no file: nothing to finish');
        fs.writeFileSync(file, 'not read\n');
        assert.equal(keyRotation.unfinished(file), true, 'the file is there: a run stopped half way');
        fs.unlinkSync(file);
        assert.equal(keyRotation.unfinished(file), false, 'the tool removed it: the rotation finished');
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('the warning looks at the same file the rotation tool writes by default', () => {
    const root = path.join(__dirname, '..', '..');
    assert.equal(keyRotation.PENDING_FILE, path.join(root, 'backend', 'data', 'key-rotation', 'pending.key'));
    const tool = fs.readFileSync(path.join(root, 'database', 'rotate-encryption-key.js'), 'utf8');
    assert.match(tool, /path\.join\(ROOT, 'backend', '\.env'\)/, 'the tool keeps backend/.env as its default file');
    assert.match(tool, /path\.join\(path\.dirname\(envFile\), 'data', 'key-rotation'\)/, 'and puts its folder next to it');
    assert.match(tool, /path\.join\(folder, 'pending\.key'\)/);
    assert.match(keyRotation.MESSAGE, /npm run db:rotate-key/);
});

test('the database card shows the unfinished rotation as a line, and its status stays the database\'s own', async () => {
    const dbPath = require.resolve('../../backend/core/db');
    const checksPath = require.resolve('../../backend/features/health/checks');
    const hadDb = require.cache[dbPath];
    const hadChecks = require.cache[checksPath];
    const realUnfinished = keyRotation.unfinished;
    const hadKey = process.env.ENCRYPTION_KEY;
    process.env.ENCRYPTION_KEY = 'ab'.repeat(32); // a well formed key, so only the rotation can add a line
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { get: (sql, params, cb) => cb(null, { version: '8.4.0', name: 'test_db' }) } };
    delete require.cache[checksPath];
    try {
        const checks = require('../../backend/features/health/checks');
        keyRotation.unfinished = () => false;
        const normal = await checks.checkDatabase();
        assert.equal(normal.status, 'ok');
        assert.equal(normal.detail.warnings, undefined, 'no warning when no rotation is waiting');

        keyRotation.unfinished = () => true;
        const pending = await checks.checkDatabase();
        assert.equal(pending.status, 'ok', 'the status is not raised, so the incident engine does not see a database fault');
        assert.deepEqual(pending.detail.warnings, [keyRotation.MESSAGE]);
        // the summary carries the measured answer time, which differs between two calls
        const timeless = (text) => String(text).replace(/\d+ ms/g, 'N ms');
        assert.equal(timeless(pending.summary), timeless(normal.summary));
        assert.ok(!pending.summary.includes(keyRotation.MESSAGE), 'the line stays out of the summary');
        assert.equal(pending.detail.database, 'test_db');
    } finally {
        keyRotation.unfinished = realUnfinished;
        if (hadKey === undefined) delete process.env.ENCRYPTION_KEY; else process.env.ENCRYPTION_KEY = hadKey;
        delete require.cache[checksPath];
        if (hadChecks) require.cache[checksPath] = hadChecks;
        if (hadDb) require.cache[dbPath] = hadDb; else delete require.cache[dbPath];
    }
});
// <Jun Kai end>
