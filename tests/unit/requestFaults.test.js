// Owner: Role 3, Jun Kai.
// Unit tests for an error in a callback of the database (backend/core/requestFaults.js, used by backend/core/db.js): it ends
// the request of the admin page it belongs to and is told to the log, and the server goes on. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { AsyncResource } = require('async_hooks');
const { Readable, duplexPair } = require('stream');
const { create, request, settle } = require('./helpers/kioskRoutes');
const { memoryMysql } = require('./helpers/memoryMysql');
const { detectLogs } = require('../../backend/features/aiops/detectors');

const BACKEND = path.join(__dirname, '..', '..', 'backend');
const outside = AsyncResource.bind((fn) => setImmediate(fn)); // runs it later and for no request
const told = [];
for (const name of ['log', 'warn', 'debug']) console[name] = () => {};
console.error = (...args) => told.push(args);
const WORD = 'made-up-word-1';
const hash = require('bcrypt').hashSync(WORD, 4);
const USER = { id: 9, username: 'other', full_name: 'Other', email: 'other@example.com', role: 'IT_staff', is_active: 1, is_deleted: 0, password_hash: hash };

const kiosk = create({ answer: (sql) => {
    if (/^UPDATE broken/.test(sql)) return new Error('the table is not there');
    if (!/^\s*SELECT/i.test(sql)) return undefined;
    if (/SELECT id(, is_deleted)? FROM admin_users/.test(sql)) return [];
    if (/FROM admin_users/.test(sql)) return [/WHERE id/.test(sql) ? USER : { ...USER, id: 7, username: 'staff', role: 'system_admin' }];
    return /FROM feedback f/.test(sql) ? [{ id: 5, user_id: 9, name: 'Ann', photo_path: null, processed_photo_path: null, created_at: new Date('2026-12-20') }] : undefined;
} });
const faults = require('../../backend/core/requestFaults');
const db = require('../../backend/core/db');
kiosk.app.use('/api/admin', faults.watch, require('../../backend/features/admin/routes'));
const extra = require('express').Router(); // routes of this test
kiosk.app.use('/api/admin/extra', faults.watch, extra);
test.after(async () => { await settle(); kiosk.remove(); });
test.beforeEach(() => { told.length = 0; });

let people = 0; // each request comes from an admin of its own, because wrong passwords are counted
const ask = (method, url, body, text) => request(kiosk, method, `/api/admin${url}`, { body, text, session: { user: { id: 100 + people, username: `staff${people++}`, role: 'system_admin' } }, waitMs: 3000 });
const writes = () => kiosk.queries.filter((q) => /^(INSERT|UPDATE|DELETE)/.test(q.sql) && !/audit_logs|last_login/.test(q.sql));

const NO_TEXT = { toString: 1, valueOf: 1 };
const NEW_USER = { username: 'new1', full_name: 'New', email: 'new@example.com', role: 'IT_staff', password: 'Abcdefgh12' };
const CHOICE = { question_text: 'How?', question_type: 'choice', is_active: true, options: [{ option_label: 'A' }] };
const VALUES = [
    ['a new password that is a number', 'PUT', '/users/9', { password: 12345678 }],
    ['a username that is no text', 'PUT', '/users/9', { username: NO_TEXT, password: 'Abcdefgh12' }],
    ['a new user whose name is no text', 'POST', '/users', { ...NEW_USER, username: NO_TEXT }],
    ['a new user whose email is no text', 'POST', '/users', { ...NEW_USER, email: NO_TEXT }],
    ['a new user whose password is no text', 'POST', '/users', { ...NEW_USER, password: NO_TEXT }],
    ['an option that is a number', 'POST', '/questions', { ...CHOICE, options: [{ option_label: 5 }] }],
    ['an option that is nothing', 'POST', '/questions', { ...CHOICE, options: [null] }],
    ['a number of records that is no number', 'POST', '/archive/delete-by-date', { beforeDate: '2026-12-01', password: WORD, expected: NO_TEXT }]
];

test('a value of the wrong kind gets an answer, changes nothing, is told once, and the server goes on', async () => {
    for (const [name, method, url, body] of VALUES) {
        told.length = 0;
        kiosk.queries.length = 0;
        const answer = await ask(method, url, body);
        assert.deepEqual([answer.hung, answer.status, answer.body], [undefined, 500, { success: false, error: faults.SORRY }], name);
        assert.deepEqual(writes(), [], name);
        assert.equal(told.length, 1, name);
        const [line, error] = told[0];
        assert.equal(line, `❌ ${method} /api/admin${url.replace('9', ':id')} failed:`);
        assert.ok(error instanceof TypeError && /backend/.test(error.stack), `${name}: the log says where it happened`);
        assert.equal((await ask('POST', '/verify-password', { password: WORD })).status, 200, 'the next request is answered');
    }
});

test('an error in the middle of a transaction takes the transaction back', async () => {
    const before = [kiosk.commits, kiosk.rollbacks];
    const { hung, status, body } = await ask('POST', '/questions', { ...CHOICE, options: [{ option_label: 'A' }, { option_label: 'B', display_order: NO_TEXT }] });
    assert.deepEqual([hung, status, body.success], [undefined, 500, false]);
    assert.deepEqual([kiosk.commits, kiosk.rollbacks], [before[0], before[1] + 1]);
    assert.equal(told[0][0], '❌ POST /api/admin/questions failed:');

    // a route that answers an error without a word in the log
    told.length = 0;
    extra.post('/quiet', (req, res) => db.withTransaction((tx) => tx.all('SELECT 1', [], () => { throw new Error('in the middle'); }), (error) => res.status(500).json({ error: error.message })));
    const quiet = await ask('POST', '/extra/quiet', {});
    assert.deepEqual([quiet.status, quiet.body, kiosk.rollbacks], [500, { error: 'in the middle' }, before[1] + 2]);
    assert.deepEqual(told.map(([line, error]) => [line, error.message]), [['❌ POST /api/admin/extra/quiet failed:', 'in the middle']]);
});

test('an error without a value takes the transaction back too, and nothing is answered as saved', async () => {
    let value, way;
    const end = (res) => (error) => (error ? res.status(500).json({ success: false, error: error.message }) : res.json({ success: true }));
    const change = (tx, callback) => tx.run('UPDATE questions SET id = 1', [], callback);
    const ways = {
        'in a callback': (tx) => change(tx, () => { throw value; }),
        'in a callback, later': (tx) => change(tx, async () => { await null; throw value; }),
        'before the first question': () => { throw value; },
        'in the work, later': async (tx) => { await new Promise((done) => change(tx, done)); throw value; }
    };
    extra.post('/nothing', (req, res) => { db.withTransaction(way, end(res)); });
    for (value of [undefined, null, 0, '', false]) {
        for (const [name, work] of Object.entries(ways)) {
            const before = [kiosk.commits, kiosk.rollbacks];
            way = work;
            const { status, body } = await ask('POST', '/extra/nothing', {});
            assert.deepEqual([status, body.success, kiosk.commits, kiosk.rollbacks], [500, false, before[0], before[1] + 1], `${String(value)} ${name}`);
        }
        // work that no page asked for, a sign off for example
        const before = [kiosk.commits, kiosk.rollbacks];
        const error = await new Promise((done) => db.withTransaction(ways['before the first question'], done));
        assert.ok(error instanceof Error, String(value));
        assert.deepEqual([kiosk.commits, kiosk.rollbacks], [before[0], before[1] + 1], String(value));
    }
});

test('work that a request leaves behind goes on as before once the answer is out, but not after a 500 of this file', () => {
    const boom = () => { throw new Error('later'); };
    const res = { headersSent: false, writableEnded: false, status() { return this; }, json() { this.headersSent = this.writableEnded = true; this.end(); }, end() {} };
    faults.watch({ method: 'POST', baseUrl: '/api/admin' }, res, () => {
        const later = faults.guard(boom);
        res.json({});
        assert.throws(later, /later/);
    });
    assert.equal(told.length, 0);
    res.headersSent = res.writableEnded = false;
    faults.watch({ method: 'POST', baseUrl: '/api/admin' }, res, () => {
        const later = faults.guard(boom);
        later();
        later(); // a second question of the same request, with the same wrong value
    });
    assert.deepEqual([res.writableEnded, told.length], [true, 2]);
});

test('sign ins that wait for each other keep their own request, and so does the sign off of a visitor', async () => {
    const limit = require('../../backend/core/loginLimit'), { enqueueFeedbackSubmission } = require('../../backend/features/feedback/submissionQueue');
    const seen = [], res = { writableEnded: false };
    const look = (answer) => { seen.push(faults.current().req); setTimeout(() => answer(null, {}), 5); };
    await Promise.all(Array.from({ length: 12 }, (_, i) => faults.watch(i, res, () => limit.signIn('waits', '10.9.9.9', look))));
    assert.deepEqual(seen, Array.from({ length: 12 }, (_, i) => i));

    let visitor = 'not run';
    const first = faults.watch('an admin', res, () => enqueueFeedbackSubmission(() => new Promise((resolve) => { setTimeout(resolve, 5); })));
    await Promise.all([first, enqueueFeedbackSubmission(async () => { visitor = faults.current(); })]);
    assert.equal(visitor, undefined);
});

test('an error after the end of a transaction is told too, and the answer of the route stays', async () => {
    extra.post('/after', (req, res) => db.withTransaction((tx, finish) => {
        tx.run('UPDATE questions SET question_text = ?', ['x'], () => { finish(null, 1); throw new Error('after the end'); });
    }, () => res.headersSent || res.json({ success: true })));
    const { status } = await ask('POST', '/extra/after', {});
    assert.equal(status, 500);
    assert.deepEqual(told.map(([, error]) => error.message), ['after the end']);
    extra.post('/done', (req, res) => db.withTransaction((tx, finish) => finish(null, 1), () => { throw new Error('in the last step'); }));
    assert.equal((await ask('POST', '/extra/done', {})).status, 500);
    assert.equal(told.at(-1)[1].message, 'in the last step');
});

test('every helper of the database is covered, also when the callback fails later', async () => {
    const boom = () => { throw new Error('on purpose'); };
    const later = async () => { await null; boom(); };
    let res;
    const no = (error) => res.status(500).json({ error: error.message }); // the end of a transaction
    const ways = {
        get: (callback) => db.get('SELECT 1', [], callback), all: (callback) => db.all('SELECT 1', [], callback), run: (callback) => db.run('UPDATE questions SET id = 1', [], callback),
        query: (callback) => db.query('SELECT 1', [], callback),
        getInTime: (callback) => db.getInTime('SELECT 1', [], callback), allInTime: (callback) => db.allInTime('SELECT 1', [], callback),
        'tx.get': (callback) => db.withTransaction((tx) => tx.get('SELECT 1', [], callback), no),
        'tx.all': (callback) => db.withTransaction((tx) => tx.all('SELECT 1', [], callback), no),
        'tx.run': (callback) => db.withTransaction((tx) => tx.run('UPDATE questions SET id = 1', [], callback), no),
        'tx.run that failed': (callback) => db.withTransaction((tx) => tx.run('UPDATE broken SET id = 1', [], callback), no),
        'the start of a transaction': (callback) => db.withTransaction(callback, no),
        'a question in the answer of another': (callback) => db.get('SELECT 1', [], () => db.all('SELECT 1', [], callback))
    };
    let way;
    extra.post('/ways', (req, answer) => { res = answer; way(); });
    for (const [name, start] of Object.entries(ways)) {
        for (const callback of [boom, later]) {
            told.length = 0;
            way = () => { start(callback); };
            const { hung, status } = await ask('POST', '/extra/ways', {});
            assert.deepEqual([hung, status, told.map(([, error]) => error.message)], [undefined, 500, ['on purpose']], `${name}, ${callback === later ? 'later' : 'at once'}`);
        }
    }
});

test('a callback still gets what db.run() says about the change', async () => {
    extra.post('/this', (req, res) => db.run('INSERT INTO questions (id) VALUES (1)', [], function () { res.json({ lastID: this.lastID, changes: this.changes }); }));
    const { body } = await ask('POST', '/extra/this', {});
    assert.ok(body.lastID > 0 && body.changes > 0, JSON.stringify(body));
});

test('a request that brings a file is covered too: reading the file does not lose the request', async () => {
    const multer = require('multer')({ limits: { fileSize: 1000 } });
    extra.post('/picture', (req, res, next) => {
        const form = '--x\r\nContent-Disposition: form-data; name="picture"; filename="a.png"\r\nContent-Type: image/png\r\n\r\n12345\r\n--x--\r\n';
        const file = Object.assign(new Readable({ read() {} }), { headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(form.length) } });
        outside(() => file.push(form)); // the bytes of a request arrive in the context of its connection
        outside(() => file.push(null));
        multer.single('picture')(file, res, (error) => { req.file = file.file; next(error); });
    }, (req) => db.get('SELECT 1', [], () => { throw new Error(`${req.file.size} bytes`); }));
    const { hung, status } = await ask('POST', '/extra/picture', {});
    assert.deepEqual([hung, status, told.map(([, error]) => error.message)], [undefined, 500, ['5 bytes']]);
});

test('a request is told once, whatever its other callbacks find out, and half an answer is broken off', async () => {
    extra.post('/twice', (req, res) => {
        db.get('SELECT 1', [], () => { throw new Error('the first'); });
        db.get('SELECT 2', [], () => setImmediate(() => db.get('SELECT 3', [], () => res.status(200).json({ success: true }))));
    });
    assert.equal((await ask('POST', '/extra/twice', {})).status, 500);
    await settle();
    assert.deepEqual(told.map(([, error]) => error.message), ['the first'], 'the second callback only found an answer that was sent');

    for (const [done, broken] of [[false, 1], [true, 0]]) {
        told.length = 0;
        let destroyed = 0;
        const res = { headersSent: false, writableEnded: false, end() { this.writableEnded = true; }, destroy: () => { destroyed += 1; } };
        faults.watch({ method: 'GET', baseUrl: '/api/admin' }, res, () => faults.guard(() => { res.headersSent = true; if (done) res.end(); throw new Error('halfway'); })());
        assert.deepEqual([destroyed, told.length], [broken, 1]);
    }
});

// over a connection of its own, with the session module of the server: it holds the last byte of every answer back for a moment
test('an answer that was given arrives as a whole, whatever breaks behind it, and half an answer is broken off', async () => {
    const express = require('express'), app = express();
    app.use(require('express-session')({ secret: require('crypto').randomUUID(), store: require('../../backend/core/sessionStore').create(), resave: false, saveUninitialized: false, rolling: true }));
    app.get('/sign-in', (req, res) => { req.session.user = { id: 7 }; res.json({}); });
    app.use(faults.watch);
    const boom = (name) => { throw new Error(name); };
    const both = (first, second) => (req, res) => { db.get('SELECT 1', [], () => first(res)); db.get('SELECT 2', [], () => second(res)); };
    app.get('/both', both(() => boom('one'), () => boom('two')));
    app.get('/answers-late', both(() => boom('one'), (res) => res.json({ success: true })));
    app.get('/answered', both((res) => res.json({ success: true }), () => boom('two')));
    app.get('/itself', (req, res) => db.get('SELECT 1', [], () => { res.json({ success: true }); boom('one'); }));
    app.get('/empty', (req, res) => db.get('SELECT 1', [], () => { res.status(204).end(); boom('one'); }));
    app.get('/half', (req, res) => db.get('SELECT 1', [], () => { res.write('half'); setTimeout(faults.guard(() => boom('one')), 20); }));
    const server = http.createServer(app);
    try {
        const get = (url, cookie = '') => new Promise((done) => {
            const late = setTimeout(() => done({ status: 'no answer in time' }), 5000);
            const [person, machine] = duplexPair();
            machine.on('close', () => person.destroy());
            server.emit('connection', machine);
            const asked = http.get({ path: url, headers: { cookie }, createConnection: () => person }, (answer) => {
                let text = '';
                answer.on('data', (part) => { text += part; });
                answer.on('error', () => {});
                answer.on('close', () => { clearTimeout(late); done({ status: answer.statusCode, text: answer.complete ? text : 'broken off', headers: answer.headers }); });
            });
            asked.on('error', () => { clearTimeout(late); done({ status: 'no answer' }); });
        });
        const cookie = (await get('/sign-in')).headers['set-cookie'][0].split(';')[0];
        const seen = {};
        for (const url of ['/both', '/answers-late', '/answered', '/itself', '/empty', '/half']) {
            told.length = 0;
            const { status, text } = await get(url, cookie);
            seen[url] = [status, text, told.map(([, error]) => error.message)];
        }
        const sorry = JSON.stringify({ success: false, error: faults.SORRY }), saved = JSON.stringify({ success: true });
        assert.deepEqual(seen, {
            '/both': [500, sorry, ['one', 'two']],
            '/answers-late': [500, sorry, ['one']],
            '/answered': [200, saved, ['two']],
            '/itself': [200, saved, ['one']],
            '/empty': [204, '', ['one']],
            '/half': [200, 'broken off', ['one']]
        });
    } finally {
        server.close();
    }
});

test('the query object of the driver is not taken for a promise', () => {
    const query = { then() { throw new Error('You have tried to call .then()'); } };
    faults.watch({}, {}, () => faults.guard(() => query)());
    assert.deepEqual(told, []);
});

test('without a request of the admin page an error goes on as before, and it is never put on another request', async () => {
    assert.equal(faults.current(), undefined);
    assert.throws(() => faults.guard(() => { throw new Error('goes on'); })(), /goes on/);
    assert.deepEqual(told, []);

    // the real driver: the first request opens the only connection, and the work after it uses the same one
    const other = create({ mysql: memoryMysql(() => [{ a: 1 }]) });
    try {
        const own = require('../../backend/core/requestFaults'), pool = require('../../backend/core/db');
        const { fields } = await own.watch('columns', {}, () => new Promise((done) => pool.query('SELECT 1', (error, rows, fields) => done({ fields }))));
        assert.deepEqual(fields.map(({ name }) => name), ['a'], 'db.query() still tells the columns');
        const seen = [];
        const look = (name) => new Promise((resolve) => pool.get('SELECT 1', [], () => {
            seen.push([name, own.current()?.req]);
            pool.withTransaction((tx, finish) => {
                seen.push([name, own.current()?.req]);
                tx.get('SELECT 1', [], () => { seen.push([name, own.current()?.req]); finish(null); });
            }, () => { seen.push([name, own.current()?.req]); resolve(); });
        }));
        await own.watch('first', {}, () => look('first'));
        await look('background');
        await own.watch('second', {}, () => look('second'));
        await look('background');
        assert.equal(seen.length, 16);
        for (const [name, req] of seen) assert.equal(req, name === 'background' ? undefined : name);
    } finally {
        pool_end();
        other.remove();
    }
    function pool_end() { require('../../backend/core/db').pool.end(() => {}); }
});

test('the anomaly detection makes an incident of such an error, without the name in the address', async () => {
    const log = require('../../backend/core/log');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'request-faults-'));
    const kept = console.error;
    try {
        const { file, stop } = log.captureEvents('server', { dir });
        extra.delete('/vips/:name', () => db.get('SELECT 1', [], () => { throw new TypeError('it is not a function'); }));
        await ask('DELETE', '/extra/vips/Ann%20Tan');
        stop();
        const events = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse).filter((event) => event.level === 'error');
        assert.equal(events.length, 1);
        assert.ok(!/Ann|Tan/.test(JSON.stringify(events)), 'the name of a VIP stays out');
        const { anomalies } = detectLogs({ events, now: Date.now(), sensitivity: 'medium', known: [], historyHours: 48 });
        assert.equal(anomalies.length, 1);
        assert.match(anomalies[0].title, /^New error: DELETE .* failed: TypeError: it is not a function/);
        assert.match(anomalies[0].explanation, /The admin server logged a kind of error not seen in the last 7 days.*failed: TypeError: it is not a function/);
    } finally {
        console.error = kept;
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('the admin server watches the requests of its page before anything else reads the database for them', () => {
    const code = (file) => fs.readFileSync(path.join(BACKEND, file), 'utf8');
    const server = code('server.js');
    const at = server.search(/^app\.use\(\['\/api\/admin', '\/api\/pledgeboard\/admin'\], require\('\.\/core\/requestFaults'\)\.watch\);/m);
    assert.ok(at > server.indexOf('app.use(session('), 'it stands behind the readers of the body and the session, which lose what a request carries');
    for (const next of ['app.use(adminSessions.dropEnded)', "app.use('/api/admin', rememberRestore)", "app.use('/api/admin', adminRoutes)", "app.use('/api/pledgeboard', pledgeboardRoutes)"]) assert.ok(server.indexOf(next) > at, next);
    assert.ok(!code('kioskServer.js').includes('requestFaults'), 'the sign off of a visitor is not caught, see requestFaults.js');
});
// <Jun Kai end>
