// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Starts the real backend/server.js or backend/kioskServer.js in a process of its own, up to the moment it would open its
// port, and says what it did: which ports it asked for and which parts of the start it reached. Nothing real is touched:
// MySQL is a stand in, no port is opened, no program is started, nothing is connected and what the start writes goes nowhere. The process
// ends by itself once the start is over.
//   const { ports, started, text } = startServer('kioskServer.js', { env: { KIOSK_PORT: '3193' }, watch: ['./core/auditSince'] });
// watch: modules whose start() is only counted. started: { './core/auditSince': 1 }
// refused: addresses that cannot be opened, with the error: { '::1': 'EAFNOSUPPORT' }. ended: the exit code of a server that
// then stopped by itself, or null
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const BACKEND = path.join(__dirname, '..', '..', '..', 'backend');

function inside(file, watch, refused, core, data) {
    const Module = require('module'), fs = require('fs'), os = require('os'), http = require('http'), https = require('https'), net = require('net'), child = require('child_process');
    const ports = [], started = {};
    let told = false, broke = '', ended = null;
    const tell = () => { if (!told) { told = true; fs.writeSync(1, `\nSTART ${JSON.stringify({ ports, started, ended, broke })}\n`); } process.exit(0); };
    if (Object.keys(refused).length) process.on('exit', (code) => { if (!told) { ended = code; tell(); } });
    const connection = { stream: {}, query: (...a) => a.pop()(null, []), release() {} };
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
    const listen = function (port, host, done) {
        const code = refused[host];
        ports.push({ port, host });
        setImmediate(() => (code ? this.emit('error', Object.assign(new Error(`listen ${code}: ${host}:${port}`), { code })) : done()));
        return this;
    };
    http.Server.prototype.listen = listen;
    https.Server.prototype.listen = listen;
    process.on('uncaughtException', (e) => { broke = String((e && e.stack) || e).slice(0, 600); tell(); });
    // the data folder of this copy can hold files of a server that runs or was killed, so the start gets an empty one
    Object.assign(require(core), { DATA: data, dataFile: (name) => `${data}/${name}` });
    require(file);
    setTimeout(tell, 100);
}

function startServer(name, { env = {}, watch = [], refused = {} } = {}) {
    const own = { ...process.env, DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'dp_kiosk_db_citest', KIOSK_AUTOMATION: 'off', PLEDGE_SENTIMENT_MODE: 'rules', EMAIL_LOOKUP_FILL: 'off', SESSION_SECRET: 'only-for-this-test', ...env };
    // the runner of the unit tests marks its own children with this name, and this process is none of them
    delete own.NODE_TEST_CONTEXT;
    const data = fs.mkdtempSync(path.join(os.tmpdir(), 'server-start-'));
    const given = [path.resolve(BACKEND, name), watch, refused, path.join(BACKEND, 'core', 'paths'), data].map((value) => JSON.stringify(value)).join(', ');
    let run;
    try { run = spawnSync(process.execPath, ['-e', `(${inside})(${given})`], { encoding: 'utf8', timeout: 60000, env: own, cwd: BACKEND }); }
    finally { fs.rmSync(data, { recursive: true, force: true }); }
    const text = `${run.stdout}${run.stderr}`, found = /^START (.*)$/m.exec(run.stdout || '');
    const { broke, ...rest } = found ? JSON.parse(found[1]) : { broke: text.slice(-600) || 'it said nothing' };
    if (broke) throw new Error(`${name} did not get through its start: ${broke}`);
    return { ...rest, text };
}
module.exports = { startServer };
// <Jun Kai end>
