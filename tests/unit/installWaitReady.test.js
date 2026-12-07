// Owner: Role 3, Jun Kai.
// Unit tests for the installer's last check (scripts/install/wait-ready.js), run as the installer runs it, against small
// stand-in servers on free ports of this PC. Ports 3000 and 3003 are never used. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const path = require('path');
const { execFile } = require('child_process');

const SCRIPT = path.join(__dirname, '..', '..', 'scripts', 'install', 'wait-ready.js');

// async, because the stand-in servers answer from this same process
function waitReady(args) {
    return new Promise((resolve) => {
        execFile(process.execPath, [SCRIPT, ...args.map(String)], { timeout: 30000 }, (error, stdout) => {
            resolve({ code: error ? error.code : 0, lines: stdout.trim().split(/\r?\n/).filter(Boolean) });
        });
    });
}

// a plain http server that answers every request with status and notes the paths asked
function standIn(status) {
    const paths = [];
    const server = http.createServer((req, res) => { paths.push(req.url); res.writeHead(status); res.end(); });
    return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({
        port: server.address().port,
        paths,
        close: () => { server.closeAllConnections(); return new Promise((done) => server.close(done)); }
    })));
}

async function closedPort() {
    const gone = await standIn(200);
    await gone.close();
    return gone.port;
}

test('with a kiosk screen port the install waits for the admin page and the kiosk screen server, and says so', async () => {
    const admin = await standIn(200);
    const screen = await standIn(200);
    try {
        const run = await waitReady([admin.port, 10, screen.port]);
        assert.equal(run.code, 0);
        assert.deepEqual(run.lines, [`the admin page answers on port ${admin.port} (HTTP 200)`, `the kiosk screen server answers on port ${screen.port} (HTTP 200)`]);
        assert.ok(admin.paths.includes('/admin'));
        assert.deepEqual(screen.paths, ['/api/status']);
    } finally { await admin.close(); await screen.close(); }
});

test('with two arguments only the admin page is checked, as the package test calls it', async () => {
    const admin = await standIn(302);
    try {
        const run = await waitReady([admin.port, 10]);
        assert.equal(run.code, 0);
        assert.deepEqual(run.lines, [`the admin page answers on port ${admin.port} (HTTP 302)`]);
    } finally { await admin.close(); }
});

test('a kiosk screen server that only answers with a server error is not ready, so the install fails in time', async () => {
    const admin = await standIn(200);
    const screen = await standIn(503);
    try {
        const run = await waitReady([admin.port, 2, screen.port]);
        assert.equal(run.code, 1);
        assert.equal(run.lines.at(-1), `the kiosk screen server did not answer on port ${screen.port} in time`);
        assert.ok(screen.paths.length >= 1, 'it was asked');
    } finally { await admin.close(); await screen.close(); }
});

test('an admin page that does not answer fails the install before the kiosk screen server is asked', async () => {
    const port = await closedPort();
    const screen = await standIn(200);
    try {
        const run = await waitReady([port, 2, screen.port]);
        assert.equal(run.code, 1);
        assert.deepEqual(run.lines, [`the admin page did not answer on port ${port} in time`]);
        assert.deepEqual(screen.paths, []);
    } finally { await screen.close(); }
});
// <Jun Kai end>
