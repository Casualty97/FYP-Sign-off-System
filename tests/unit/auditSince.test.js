// Owner: Role 3, Jun Kai.
// Unit tests for the time from which every admin action has an audit row (backend/core/auditSince.js). Every test works
// in a temporary folder. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const auditSince = require('../../backend/core/auditSince');
const { startServer } = require('./helpers/serverProcess');

const FIRST = Date.UTC(2026, 11, 25, 0, 10);
const LATER = FIRST + 7 * 24 * 60 * 60 * 1000;
function setup(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-since-'));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const s = { file: path.join(root, 'data', 'audit-since.json'), said: [] };
    s.start = (now) => auditSince.start({ file: s.file, now, log: { warn: (line) => s.said.push(line) } });
    s.since = () => auditSince.allSince(s.file);
    return s;
}

test('the first start writes the time, and a later start never changes it', (t) => {
    const s = setup(t);
    assert.equal(s.since(), null, 'not known before the first start');
    s.start(FIRST);
    assert.equal(s.since(), FIRST);
    s.start(LATER);
    assert.deepEqual([s.since(), s.said], [FIRST, []]);
});

test('a damaged file gets the time of now', (t) => {
    const s = setup(t);
    s.start(FIRST);
    for (const text of ['', '{"since":', 'null', '[]', '{}', '{"since":null}', '{"since":"2026-12-25"}', '{"since":0}', '{"since":1.5}']) {
        fs.writeFileSync(s.file, text);
        assert.equal(s.since(), null, text);
        s.start(LATER);
        assert.equal(s.since(), LATER, text);
    }
});

test('a file that cannot be opened is left alone and counts as not known', (t) => {
    const s = setup(t);
    s.start(FIRST);
    for (const code of ['EBUSY', 'EPERM']) {
        const held = t.mock.method(fs, 'readFileSync', () => { throw Object.assign(new Error('held'), { code }); });
        s.start(LATER);
        assert.equal(s.since(), null, code);
        held.mock.restore();
        assert.equal(s.since(), FIRST, code);
    }
    assert.deepEqual(s.said, ['EBUSY', 'EPERM'].map((code) => `⚠️ backend/data/audit-since.json could not be read (${code})`));
});

test('a disk that is full does not stop the start', (t) => {
    const s = setup(t);
    t.mock.method(fs, 'writeFileSync', () => { throw Object.assign(new Error('full'), { code: 'ENOSPC' }); });
    s.start(FIRST);
    assert.deepEqual([s.since(), s.said], [null, ['⚠️ backend/data/audit-since.json could not be saved (ENOSPC)']]);
});

test('the admin server starts it, and the kiosk server, which writes no such rows, does not', () => {
    // both servers really start, with stand ins for MySQL and the ports (helpers/serverProcess.js)
    const starts = (name) => { const run = startServer(name, { watch: ['./core/auditSince'] }); assert.ok(run.ports.length, run.text.slice(-600)); return run.started['./core/auditSince'] || 0; };
    assert.deepEqual([starts('server.js'), starts('kioskServer.js')], [1, 0]);
});
// <Jun Kai end>
