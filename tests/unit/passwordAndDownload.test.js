// Owner: Role 3, Jun Kai.
// Unit tests for two things the admin page and the audit log said wrongly: a right password was called wrong while the
// database was away (and locked the admin out), and a download that failed looked like one that worked.
// The real routes run in a small server, MySQL is a stand in. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');

for (const say of ['log', 'debug', 'warn', 'error']) console[say] = () => {};
const paths = require('../../backend/core/paths');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'password-download-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
paths.UPLOADS = path.join(HOME, 'uploads');
paths.dataFile = (name) => path.join(HOME, name);
fs.mkdirSync(path.join(paths.UPLOADS, 'photos'), { recursive: true });
fs.writeFileSync(path.join(paths.UPLOADS, 'photos', 'a.png'), Buffer.alloc(3e6, 7));

const HASH = require('bcrypt').hashSync('the right one', 4);
const lines = []; // the audit log
let away = false, broken = false, rows = [], log = [];
const lost = () => Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED' });
const ask = (sql, params, callback) => setImmediate(() => {
    if (/INSERT INTO audit_logs/.test(sql)) lines.push(`${params[0]} ${params[2]}`);
    if (typeof callback !== 'function') return;
    if (away) return callback.call({}, lost());
    if (/FROM admin_users/.test(sql)) return callback.call({}, null, /^\s*SELECT \*/.test(sql) ? { id: 1, username: 'staff', role: 'system_admin', password_hash: HASH } : null);
    if (broken) return callback.call({}, lost());
    callback.call({ lastID: 1, changes: 1 }, null, /FROM feedback f/.test(sql) ? rows : /FROM audit_logs/.test(sql) ? log : []);
});
const ARCHIVE = { id: 8, status: 'done', folder: HOME, file_name: 'old.zip', file_state: 'present', started_at: new Date('2026-12-01') };
const pool = { on() {}, query: ask, promise: () => ({ query: async (sql) => [/FROM visitor_archives/.test(sql) ? [ARCHIVE] : /FROM admin_users/.test(sql) ? [{ password_hash: HASH }] : []] }), getConnection() {} };
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: { pool, get: ask, all: ask, run: ask, query: ask, withTransaction() {}, sidePool: () => pool, pools: () => [['main', pool]], onNewPool() {} } };
require('../../backend/core/requestLimit').heavyWork = (req, res, next) => next();

const app = express();
app.set('trust proxy', true); // each test has an address of its own, because wrong passwords are counted for each
app.use(express.json());
app.use((req, res, next) => {
    req.session = { user: { id: 1, username: 'staff', role: 'system_admin' }, data_export_unlocked: true, data_export_unlock_time: new Date(), save: (done) => done() };
    next();
});
app.use('/api/admin/visitor-archive', require('../../backend/features/archive/visitorRoutes'));
app.use('/api/admin/data-export', require('../../backend/features/archive/exportRoutes'));
app.use('/api/admin', require('../../backend/features/admin/routes'));
const server = http.createServer(app);
test.before(() => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)));
// Writing the 30 MB below took 9 s on a slow drive. Node ends an idle connection after 5 s, just when the next request uses it
server.keepAliveTimeout = 0;
test.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
const url = (route) => `http://127.0.0.1:${server.address().port}/api/admin/${route}`;
const post = async (route, ip, body) => {
    const res = await fetch(url(route), { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify(body) });
    const text = await res.text();
    return { status: res.status, text, error: /^\{/.test(text) ? JSON.parse(text).error : undefined };
};

const NOT_CHECKED = 'The password could not be checked, because the database did not answer. Nothing was done. Please try again in a few minutes.';
const ASKS = {
    'archive/delete-selected': { feedbackIds: [1] }, 'archive/delete-by-date': { beforeDate: '2026-09-30' }, 'verify-photo-access': {}, 'decrypt-email': { feedbackId: 1 },
    'download-excel': {}, 'download-archive-excel': {}, 'lost-found-reports/1/contact': {}, 'lost-found-reports/export.csv': {}, 'data-export/unlock': {}
};
Object.entries(ASKS).forEach(([route, more], n) => {
    test(`${route}: a right password is never called wrong while the database is away, and nobody is locked out`, async () => {
        const ip = `10.1.0.${n + 1}`, body = { ...more, password: 'the right one' };
        away = true;
        lines.length = 0;
        const answers = [];
        for (let i = 0; i < 21; i++) answers.push(await post(route, ip, body));
        away = false;
        assert.deepEqual([...new Set(answers.map(({ status, error }) => `${status} ${error}`))], [`503 ${NOT_CHECKED}`]);
        assert.deepEqual(lines.filter((line) => /PASSWORD_VERIFY_FAILED|UNLOCK_FAILED/.test(line)), [], 'nobody looked at the password, so no line says that it was wrong');
        assert.notEqual((await post(route, ip, body)).status, 429, 'the 22nd try, now with the database');

        // a wrong password is still wrong, and it still locks after 20
        const wrong = [];
        for (let i = 0; i < 21; i++) wrong.push(await post(route, ip, { ...more, password: 'a wrong one' }));
        assert.deepEqual([wrong[0].status, wrong[19].status, wrong[20].status], [401, 401, 429]);
        assert.match(wrong[0].error, /^Invalid password/);
    });
});

const EXPORTS = {
    'feedback/full': 'FEEDBACK_FULL', 'feedback/not-archived': 'FEEDBACK_NOT_ARCHIVED', 'feedback/archived': 'FEEDBACK_ARCHIVED', 'photos/all': 'PHOTOS_ALL', 'photos/not-archived': 'PHOTOS_NOT_ARCHIVED',
    'photos/archived': 'PHOTOS_ARCHIVED', 'audit-log': 'AUDIT_LOG', 'school-impact/csv': 'SCHOOL_IMPACT_CSV', 'school-impact/pdf': 'SCHOOL_IMPACT_PDF'
};
const until = async (done) => { for (const end = Date.now() + 8000; !done();) { if (Date.now() > end) throw new Error('it did not happen'); await new Promise((resolve) => { setTimeout(resolve, 5); }); } };
for (const [route, name] of Object.entries(EXPORTS)) {
    test(`data-export/${route}: a download that failed has a line that says so`, async () => {
        const action = `DATA_EXPORT_${name}`;
        lines.length = 0;
        rows = [];
        const good = await fetch(url(`data-export/${route}`));
        await good.arrayBuffer();
        broken = true;
        const bad = await fetch(url(`data-export/${route}`)).finally(() => { broken = false; });
        await bad.arrayBuffer();
        await until(() => lines.length > 2);
        assert.deepEqual([good.status, bad.status, lines], [200, 500, [`${action} data_export`, `${action} data_export`, `${action}_FAILED data_export`]], 'the good one has one line');
    });
}

for (const [route, name, held] of [['photos/all', 'PHOTOS_ALL', Array.from({ length: 40 }, (_, i) => ({ id: i + 1, photo_path: 'photos/a.png', processed_photo_path: null, archive_status: 'archived' }))],
    ['feedback/full', 'FEEDBACK_FULL', [{ id: 1, name: 'Mei', comment: 'x'.repeat(4e7), created_at: new Date('2026-12-01') }]]]) test(`data-export/${route}: a download that was cut off half way has the second line too`, async () => {
    lines.length = 0;
    rows = held;
    await new Promise((resolve, reject) => {
        http.get(url(`data-export/${route}`), (res) => { res.once('data', () => { res.destroy(); resolve(); }); }).on('error', reject);
    });
    await until(() => lines.length > 1);
    assert.deepEqual(lines, [`DATA_EXPORT_${name} data_export`, `DATA_EXPORT_${name}_FAILED data_export`]);
});

test('a text goes out in small pieces, because Windows takes a big one at once and nobody sees that the browser left', async (t) => {
    rows = [{ id: 1, comment: `Mei é${'x'.repeat(3e6)}`, created_at: new Date('2026-12-01') }];
    const sizes = [], write = http.ServerResponse.prototype.write;
    t.mock.method(http.ServerResponse.prototype, 'write', function (piece, ...more) { sizes.push(piece.length); return write.call(this, piece, ...more); });
    const got = await fetch(url('data-export/feedback/full')), body = Buffer.from(await got.arrayBuffer());
    assert.deepEqual([got.headers.get('content-type'), Number(got.headers.get('content-length')), sizes.reduce((sum, n) => sum + n, 0)], ['text/csv; charset=utf-8', body.length, body.length]);
    assert.ok(body.toString().includes(rows[0].comment));
    assert.ok(sizes.length > 45 && Math.max(...sizes) <= 65536, `${sizes.length} pieces`);
    log = [{ id: 1, action: 'x'.repeat(1e5), created_at: new Date('2026-12-01') }];
    const audit = await fetch(url('data-export/audit-log')).finally(() => { log = []; });
    assert.deepEqual([audit.headers.get('content-type'), (await audit.text()).length > 1e5], ['text/csv; charset=utf-8', true]);
    assert.equal((await fetch(url('data-export/school-impact/pdf'))).headers.get('content-type'), 'application/pdf');
});

test('the zip of an archive: a whole download has one line, one that was cut off has two', async () => {
    fs.writeFileSync(path.join(HOME, 'old.zip'), Buffer.alloc(3e7, 7));
    assert.equal((await post('visitor-archive/unlock', '10.1.1.1', { password: 'the right one' })).status, 200);
    lines.length = 0;
    const get = (cut) => new Promise((resolve, reject) => {
        http.get(url('visitor-archive/runs/8/download'), (res) => { res.on('data', () => { if (cut) res.destroy(); }).on('close', () => resolve(res.statusCode)).on('error', () => {}); }).on('error', reject);
    });
    assert.equal(await get(false), 200);
    assert.equal(await get(true), 200);
    await until(() => lines.length > 2);
    assert.deepEqual(lines, ['VISITOR_ARCHIVE_DOWNLOAD visitor_archive', 'VISITOR_ARCHIVE_DOWNLOAD visitor_archive', 'VISITOR_ARCHIVE_DOWNLOAD_FAILED visitor_archive']);
});
// <Jun Kai end>
