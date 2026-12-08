// Owner: Role 3, Jun Kai.
// Helper of the package install test (tests/install/package-flow.ps1), run with the Node.js inside an installed copy:
//   node kiosk-check.js login <port> <user> <ENV_NAME>   prints the HTTP status of an admin sign in (password from ENV_NAME)
//   node kiosk-check.js marker add <appDir>              adds the visitor "CI marker" to the installed database
//   node kiosk-check.js marker has <appDir>              exit 0 when the visitor "CI marker" is in the database
//   node kiosk-check.js scanner <port> <user> <ENV_NAME> prints the Bluetooth scanner's state and message, as the Assets page gets them
// <Jun Kai start>
const https = require('https');
const path = require('path');
const fs = require('fs');
// from this repo, not the installed copy: an older installed version has no dbHost.js
const { isLocalDbHost } = require('../../backend/core/dbHost');

function login(port, username, envName) {
    const body = JSON.stringify({ username, password: process.env[envName] || '' });
    return new Promise((resolve) => {
        const req = https.request({ host: '127.0.0.1', port, path: '/api/admin/login', method: 'POST', rejectUnauthorized: false, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } }, (res) => {
            res.resume();
            resolve(res.statusCode);
        });
        req.on('error', (e) => resolve(`error ${e.message}`));
        req.end(body);
    });
}

// Signs in, then asks for the assets the way the Assets page does: "<status> <message>" of the Bluetooth scanner
function scanner(port, username, envName) {
    const ask = (method, urlPath, body, cookie) => new Promise((resolve) => {
        const headers = body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {};
        if (cookie) headers.Cookie = cookie;
        const req = https.request({ host: '127.0.0.1', port, path: urlPath, method, rejectUnauthorized: false, headers }, (res) => {
            let text = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => { text += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, cookies: res.headers['set-cookie'] || [], text }));
        });
        req.on('error', (e) => resolve({ status: 0, cookies: [], text: e.message }));
        req.end(body || undefined);
    });
    return ask('POST', '/api/admin/login', JSON.stringify({ username, password: process.env[envName] || '' })).then((signIn) => {
        if (signIn.status !== 200) return `sign in failed (${signIn.status})`;
        const cookie = signIn.cookies.map((c) => c.split(';')[0]).join('; ');
        return ask('GET', '/api/admin/assets', null, cookie).then((res) => {
            try {
                const info = JSON.parse(res.text).scanner;
                return `${info.status} ${info.message}`;
            } catch {
                return `no scanner state (HTTP ${res.status})`;
            }
        });
    });
}

async function marker(action, appDir) {
    const mysql = require(path.join(appDir, 'node_modules', 'mysql2', 'promise'));
    const env = {};
    for (const line of fs.readFileSync(path.join(appDir, 'backend', '.env'), 'utf8').split(/\r?\n/)) {
        const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (m) env[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2');
    }
    const conn = await mysql.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME, allowPublicKeyRetrieval: isLocalDbHost(env.DB_HOST) });
    try {
        if (action === 'add') {
            await conn.query("INSERT INTO users (name, visit_count, last_visit) VALUES ('CI marker', 1, CURRENT_TIMESTAMP)");
            return 0;
        }
        const [[row]] = await conn.query("SELECT COUNT(*) AS n FROM users WHERE name = 'CI marker'");
        console.log(`CI marker rows: ${row.n}`);
        return Number(row.n) > 0 ? 0 : 1;
    } finally {
        await conn.end();
    }
}

(async () => {
    const [cmd, a, b, c] = process.argv.slice(2);
    if (cmd === 'login') { console.log(await login(Number(a), b, c)); process.exit(0); }
    if (cmd === 'marker') process.exit(await marker(a, b));
    if (cmd === 'scanner') { console.log(await scanner(Number(a), b, c)); process.exit(0); }
    console.log('usage: kiosk-check.js login <port> <user> <ENV_NAME> | marker add|has <appDir> | scanner <port> <user> <ENV_NAME>');
    process.exit(2);
})().catch((e) => { console.error(e.message); process.exit(1); });
// <Jun Kai end>
