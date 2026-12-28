// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The real feedback and pledge board routes for the unit tests, without a server, a database, the network or real mail:
// - MySQL is a stand in under the real backend/core/db.js. It writes every value into the statement with the driver's own
//   code, at the same moment as the driver, so a value the driver cannot write fails here in the same place;
// - mail is only collected, uploads and settings files go to a temp folder;
// - a request goes through the real JSON reader and the real router.
// create() loads everything again from the start, so a test that broke the line of saves does not touch the next one.
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const Module = require('module');
const { PassThrough, Writable } = require('stream');

process.env.DB_HOST = '127.0.0.1';
process.env.DB_PORT = '1';
process.env.EMAIL_LOOKUP_FILL = 'off';
process.env.PLEDGE_SENTIMENT_MODE = 'rules';
net.Socket.prototype.connect = () => { throw new Error('no network in this test'); };

const BACKEND = path.join(__dirname, '..', '..', '..', 'backend');
const { format } = require('mysql2');

const QUESTIONS = [{ id: 1, question_type: 'rating' }, { id: 2, question_type: 'text' }, { id: 3, question_type: 'text' }];

function standInMysql(kiosk) {
    const rowsFor = (sql, params) => {
        const own = kiosk.answer && kiosk.answer(sql, params);
        if (own !== undefined && own !== null) return own;
        if (/^\s*INSERT INTO feedback /i.test(sql)) {
            kiosk.metadata.set(kiosk.nextId, params[2]);
            kiosk.records.set(kiosk.nextId, { photo_path: params[3], processed_photo_path: params[4], email_sent: 0 });
        }
        if (/^SELECT email_sent, photo_path/.test(sql)) return [kiosk.records.get(params[0])].filter(Boolean);
        if (/^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER)/i.test(sql)) return { insertId: kiosk.nextId++, affectedRows: 1 };
        if (/information_schema\.COLUMNS/i.test(sql)) return [{ n: 3 }];
        if (/FROM questions/i.test(sql)) return QUESTIONS;
        if (/FROM users/i.test(sql)) return kiosk.users;
        if (/like_count/i.test(sql)) return [{ like_count: 1 }];
        if (/COUNT\(/i.test(sql)) return [{ count: 0, n: 0 }];
        return [];
    };
    const ask = (sql, params) => {
        format(sql, params); // throws for a value that cannot be written into a statement, like the driver does
        kiosk.queries.push({ sql: sql.replace(/\s+/g, ' ').trim(), params: params || [] });
        return rowsFor(sql, params || []);
    };
    const reply = (callback, rows) => setImmediate(() => {
        if (kiosk.throwInCallback) { kiosk.throwInCallback = false; throw new Error('thrown on purpose in a database callback'); }
        if (rows instanceof Error) return callback(rows, null);
        return callback(null, rows);
    });
    const connection = () => ({
        query(sql, params, callback) { reply(callback, ask(sql, params)); },
        beginTransaction(callback) { reply(callback); },
        commit(callback) {
            kiosk.commits++;
            const answer = (error) => reply(callback, error);
            if (kiosk.onCommit) kiosk.onCommit(answer); else answer();
        },
        rollback(callback) { kiosk.rollbacks++; reply(callback); },
        release() {}, destroy() {}, stream: { bytesRead: 0, destroy() {} }
    });
    return {
        // a connection outside the pool only asks how a commit without an answer ended (core/commitCheck.js):
        // kiosk.look(id, metadata of that save, callback) gives the rows, an error or null (no answer, or the test gives it
        // later to callback), and without it MySQL is away. kiosk.away: look() has no answer for the newest save, so the
        // time of the visitor ends
        createConnection: () => ({
            on() {}, stream: { destroy() {} },
            query(sql, [id], callback) {
                kiosk.looks.push(id);
                const rows = kiosk.look ? kiosk.look(id, kiosk.metadata.get(id), callback) : new Error('connect ECONNREFUSED');
                if (rows) reply(callback, rows);
            }
        }),
        on() {},
        getConnection(callback) { if (kiosk.ready) setImmediate(() => callback(null, connection())); },
        query(sql, params, callback) {
            setImmediate(() => {
                let rows;
                try { rows = ask(sql, params); } catch (error) { rows = error; }
                reply(callback, rows);
            });
        },
        promise: () => {
            const query = async (sql, params) => {
                if (/^SELECT GET_LOCK|IS_USED_LOCK|AS pressed_at$/.test(sql.sql || sql)) return [[{ got: 1, mine: 1, pressed_at: new Date() }]]; // nobody else deletes anything here
                const rows = ask(sql.sql || sql, params); // { sql, timeout } is a statement too
                if (rows instanceof Error) throw rows;
                return [rows];
            };
            return { query, getConnection: async () => ({ query, release() {}, destroy() {} }) };
        }
    };
}

// settings(config) may change the parameters the routes read; answer(sql, params) may give the rows of a statement;
// kiosk.onCommit(answer) may answer a commit later or with an error; users are the rows of the users table; mysql is a driver of its own in place of the stand in (memoryMysql.js)
function create({ settings, answer, users = [], mysql } = {}) {
    for (const file of Object.keys(require.cache)) {
        if (file.startsWith(BACKEND + path.sep)) delete require.cache[file];
    }
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-routes-'));
    const kiosk = { folder, uploads: path.join(folder, 'uploads'), answer, users, nextId: 41, queries: [], metadata: new Map(), records: new Map(), looks: [], mails: [], commits: 0, rollbacks: 0, ready: false, throwInCallback: false };

    const paths = require('../../../backend/core/paths');
    fs.mkdirSync(path.join(folder, 'data'));
    paths.UPLOADS = kiosk.uploads;
    paths.dataFile = (name) => path.join(folder, 'data', name);
    fs.writeFileSync(paths.dataFile('emailConfig.json'), JSON.stringify({ provider: 'custom', senderEmail: 'kiosk@example.com', custom: { host: 'mail.invalid', port: 587, user: 'nobody', pass: 'none' } }));

    const transport = { sendMail: async (mail) => { kiosk.mails.push(mail); await kiosk.mailing?.(mail); return { messageId: 'test', accepted: [mail.to] }; }, verify: async () => { if (kiosk.verify) await kiosk.verify(); return true; } }; // kiosk.verify may refuse or hold a login
    const load = Module._load;
    Module._load = function (request, ...rest) {
        if (request === 'mysql2') return mysql || { createPool: () => standInMysql(kiosk), createConnection: () => standInMysql(kiosk).createConnection(), format };
        if (request === 'nodemailer') return { createTransport: () => transport };
        return load.call(this, request, ...rest);
    };
    try {
        // only while MySQL is away somebody waits for the end of the time. An answer is waited for as long as this computer needs
        const patient = (ms) => (kiosk.look && !kiosk.away ? 60000 : ms);
        Object.assign(require('../../../backend/core/commitCheck').LIMITS, {
            visitor: { get forMs() { return patient(40); }, everyMs: 5, get askMs() { return patient(20); } },
            later: { forMs: 60000, everyMs: 5, get askMs() { return patient(40); } }
        });
        const parameters = require('../../../backend/features/parameters/store');
        const config = parameters.readParametersConfig();
        if (settings) settings(config);
        parameters.readParametersConfig = () => config;
        kiosk.config = config;
        kiosk.auth = require('../../../backend/core/auth');
        kiosk.feedback = require('../../../backend/features/feedback/routes');
        kiosk.pledgeboard = require('../../../backend/features/pledgeboard/routes');
    } finally {
        Module._load = load;
    }
    // the 2D tree's screens are told after a sign off; that part belongs to the tree
    const tree = path.join(BACKEND, 'features', 'tree', 'routes.js');
    require.cache[tree] = Object.assign(new Module(tree), { filename: tree, loaded: true, exports: { nudgeTreeScreens() {} } });

    const express = require('express');
    const app = express();
    app.use(express.json({ limit: '50mb' }));
    app.use((req, res, next) => { req.session = req.socket.testSession; next(); });
    app.use('/api/feedback', (req, res, next) => (kiosk.recorder ? kiosk.recorder(req, res, next) : next())); // a test may put the recorder of the live twin here
    app.use('/api/feedback', require('../../../backend/core/requestAddress').watch); // as in both servers
    app.use('/api/feedback', kiosk.feedback);
    app.use('/api/pledgeboard', kiosk.pledgeboard);
    app.use((error, req, res, next) => {
        res.status(error.status || 500).type('text').send(`no answer from the route: ${error.message}`);
    });
    kiosk.app = app;
    kiosk.ready = true;
    kiosk.remove = () => fs.rmSync(folder, { recursive: true, force: true });
    return kiosk;
}

// One request. text is the exact body, for values JSON.stringify cannot make. Gives { status, body, text } or { hung: true }
let address = 0;
function request(kiosk, method, url, { body, text, session = {}, ip, waitMs = 15000 } = {}) {
    address++;
    const bytes = Buffer.from(text !== undefined ? text : (body === undefined ? '' : JSON.stringify(body)));
    const socket = Object.assign(new PassThrough(), {
        testSession: session,
        remoteAddress: ip || `10.${(address >> 16) & 255}.${(address >> 8) & 255}.${address & 255}`, // the routes count requests per address
        encrypted: false, setTimeout() {}, setKeepAlive() {}, setNoDelay() {}, destroySoon() {}
    });
    const req = new http.IncomingMessage(socket);
    Object.assign(req, { method, url, httpVersion: '1.1', httpVersionMajor: 1, httpVersionMinor: 1 });
    req.headers = bytes.length ? { 'content-type': 'application/json', 'content-length': String(bytes.length) } : {};
    if (bytes.length) req.push(bytes);
    req.push(null);
    const res = new http.ServerResponse(req);
    const chunks = [];
    const sink = Object.assign(new Writable({ write(chunk, encoding, done) { chunks.push(chunk); done(); } }), { setTimeout() {}, destroySoon() {} });
    res.assignSocket(sink);
    return new Promise((resolve) => {
        const timer = setTimeout(() => resolve({ hung: true }), waitMs);
        res.on('finish', () => {
            clearTimeout(timer);
            const raw = Buffer.concat(chunks).toString('utf8');
            const answer = raw.slice(raw.indexOf('\r\n\r\n') + 4);
            let json = null;
            try { json = JSON.parse(answer); } catch { /* not JSON: the test looks at the text */ }
            resolve({ status: res.statusCode, body: json, text: answer });
        });
        kiosk.app(req, res);
    });
}

// Waits until the work a route does after its answer (the mail, the sent flag) is done
async function settle(rounds = 25) {
    for (let i = 0; i < rounds; i++) await new Promise((resolve) => setImmediate(resolve));
}

// The rows a sign off saved, as named values
function savedFeedback(kiosk) {
    return kiosk.queries.filter((q) => /^INSERT INTO feedback \(/.test(q.sql)).map(({ params }) => ({
        userId: params[0], comment: params[1], metadata: JSON.parse(params[2]), metadataBytes: Buffer.byteLength(params[2]), photoPath: params[3], processedPhotoPath: params[4]
    }));
}
const savedAnswers = (kiosk) => kiosk.queries.filter((q) => /^INSERT INTO feedback_answers/.test(q.sql)).map(({ params }) => [params[1], params[2]]);
const savedUsers = (kiosk) => kiosk.queries.filter((q) => /^INSERT INTO users/.test(q.sql)).map(({ params }) => ({ name: params[0], email: params[1] && kiosk.auth.decryptEmail(params[1]) }));

module.exports = { create, request, settle, savedFeedback, savedAnswers, savedUsers, QUESTIONS };
// <Jun Kai end>
