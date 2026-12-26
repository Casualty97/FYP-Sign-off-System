// Owner: Role 3, Jun Kai.
// Unit test for the helper that starts a server without opening its port (helpers/serverProcess.js): a start that breaks is
// never taken for a good one, and nothing is written. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { startServer } = require('./helpers/serverProcess');

test('a server that breaks after it asked for its port did not get through its start', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'server-process-'));
    try {
        const file = path.join(folder, 'server.js'), log = path.join(folder, 'a.log');
        const start = (end) => { fs.writeFileSync(file, `require('http').createServer().listen(3193, '127.0.0.1', () => {}); require('fs').closeSync(require('fs').openSync(${JSON.stringify(log)}, 'a')); ${end}`); return startServer(file); };
        assert.deepEqual(start('').ports, [{ port: 3193, host: '127.0.0.1' }]);
        assert.equal(fs.existsSync(log), false, 'a file that is opened for writing is not made');
        assert.throws(() => start("console.error = () => {}; throw new Error('too late');"), /did not get through its start: [\s\S]*too late/);
    } finally { fs.rmSync(folder, { recursive: true, force: true }); }
});
// <Jun Kai end>
