// Owner: Role 3, Jun Kai.
// Unit test for a new sign-in while the database does not answer: the login route answers 503 with a plain sentence,
// and the text of the database error (it names the database's address and port) is not sent to the login page.
// The admin routes run in their own process with DB_PORT=1, so every database question fails to connect and no
// database is opened. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');

test('a sign-in while the database does not answer gets a plain 503 sentence and no database error text', () => {
    const script = `
        const express = require('express');
        const http = require('http');
        const router = require(${JSON.stringify(path.join(ROOT, 'backend', 'features', 'admin', 'routes.js'))});
        const app = express();
        app.use(express.json());
        app.use('/api/admin', router);
        const server = app.listen(0, '127.0.0.1', () => {
            const body = JSON.stringify({ username: 'outage-check', password: 'x' });
            const req = http.request({ host: '127.0.0.1', port: server.address().port, path: '/api/admin/login', method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
                let text = '';
                res.on('data', (c) => { text += c; });
                res.on('end', () => { console.log('RESULT ' + JSON.stringify({ status: res.statusCode, body: text })); process.exit(0); });
            });
            req.on('error', (e) => { console.log('RESULT ' + JSON.stringify({ error: e.message })); process.exit(1); });
            req.end(body);
        });
    `;
    const result = spawnSync(process.execPath, ['-e', script], {
        cwd: ROOT,
        encoding: 'utf8',
        timeout: 60000,
        env: { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: '1' },
    });
    const line = (result.stdout || '').split(/\r?\n/).find((l) => l.startsWith('RESULT '));
    assert.ok(line, `the route answered (exit ${result.status}, stderr ${(result.stderr || '').slice(-300)})`);
    const answer = JSON.parse(line.slice('RESULT '.length));
    assert.equal(answer.status, 503, 'a database that does not answer is not a wrong password');
    const said = JSON.parse(answer.body);
    assert.equal(said.success, false);
    assert.match(said.error, /database is not answering/);
    for (const raw of ['ECONN', 'connect ', '127.0.0.1', 'mysql', 'ER_']) {
        assert.ok(!said.error.includes(raw), `the login page is not told "${raw}"`);
    }
});
// <Jun Kai end>
