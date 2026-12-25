// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Starts the real backend/server.js or backend/kioskServer.js in a process of its own, up to the moment it would open its
// port, and says what it did: which ports it asked for and which parts of the start it reached. Nothing real is touched:
// MySQL is a stand in, no port is opened, no program is started, nothing is connected and no file is written. The process
// ends by itself once the start is over.
//   const { ports, started, text } = startServer('kioskServer.js', { env: { KIOSK_PORT: '3193' }, watch: ['./core/auditSince'] });
// watch: modules whose start() is only counted. started: { './core/auditSince': 1 }
const path = require('path');
const { spawnSync } = require('child_process');

const BACKEND = path.join(__dirname, '..', '..', '..', 'backend');

function inside(file, watch) {
    const Module = require('module'), fs = require('fs'), os = require('os'), http = require('http'), https = require('https'), net = require('net'), child = require('child_process');
    const ports = [], started = {};
    let told = false;
    const tell = () => { if (!told) { told = true; fs.writeSync(1, `\nSTART ${JSON.stringify({ ports, started })}\n`); } process.exit(0); };
    const connection = { query: (...a) => a.pop()(null, []), release() {} };
    const pool = { on() {}, getConnection: (done) => setImmediate(done, null, connection), query: (...a) => setImmediate(a.pop(), null, []), execute: (...a) => setImmediate(a.pop(), null, []), promise: () => ({ query: async () => [[]], execute: async () => [[]] }) };
    const load = Module._load;
    Module._load = function (request, ...rest) {
        if (request === 'mysql2') return { createPool: () => pool, createConnection: () => connection, format: (sql) => sql, escape: String };
        const real = load.call(this, request, ...rest);
        if (!watch.includes(request)) return real;
        return { ...real, start: () => { started[request] = (started[request] || 0) + 1; } };
    };
    const refuse = (what) => () => { throw Object.assign(new Error(`${what} is not done in this test`), { code: 'EPERM' }); };
    net.Socket.prototype.connect = refuse('a connection');
    for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) child[name] = refuse('starting a program');
    // a write says that it went well and does nothing
    for (const name of ['writeFile', 'appendFile', 'mkdir', 'rename', 'rm', 'unlink', 'copyFile']) { fs[`${name}Sync`] = () => {}; fs[name] = (...a) => setImmediate(a.pop(), null); fs.promises[name] = async () => {}; }
    const open = fs.openSync;
    fs.openSync = (at, flags = 'r', ...rest) => open(/[aw+]/.test(String(flags)) ? os.devNull : at, flags, ...rest);
    fs.createWriteStream = () => new (require('stream').Writable)({ write: (piece, encoding, done) => done() });
    // the callback of listen() is the second half of the start: it runs once everything of the file itself has run
    const listen = function (port, host, done) { ports.push({ port, host }); setImmediate(done); return this; };
    http.Server.prototype.listen = listen;
    https.Server.prototype.listen = listen;
    process.on('uncaughtException', (e) => { console.error(`the start broke: ${e.stack}`); tell(); });
    require(file);
    setTimeout(tell, 100);
}

function startServer(name, { env = {}, watch = [] } = {}) {
    const own = { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'dp_kiosk_db_citest', KIOSK_AUTOMATION: 'off', PLEDGE_SENTIMENT_MODE: 'rules', EMAIL_LOOKUP_FILL: 'off', SESSION_SECRET: 'only-for-this-test', ...env };
    // the runner of the unit tests marks its own children with this name, and this process is none of them
    delete own.NODE_TEST_CONTEXT;
    const run = spawnSync(process.execPath, ['-e', `(${inside})(${JSON.stringify(path.resolve(BACKEND, name))}, ${JSON.stringify(watch)})`], { encoding: 'utf8', timeout: 60000, env: own, cwd: BACKEND });
    const text = `${run.stdout}${run.stderr}`, found = /^START (.*)$/m.exec(run.stdout || '');
    const broke = (run.stderr || '').indexOf('the start broke: ');
    if (!found || broke >= 0) throw new Error(`${name} did not get through its start: ${broke >= 0 ? run.stderr.slice(broke, broke + 600) : text.slice(-600)}`);
    return { ...JSON.parse(found[1]), text };
}
module.exports = { startServer };
// <Jun Kai end>
