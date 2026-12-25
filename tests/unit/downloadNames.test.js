// Owner: Role 3, Jun Kai.
// Unit tests for the day in the names of the downloaded files, and for "Pledges This Month" of the school impact report:
// both follow the calendar of Singapore, also from midnight to 8 am, when the day in UTC is still the one before. The
// real routes run in a small app. MySQL and the password check are stand ins. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const vm = require('node:vm');
const express = require('express');

for (const say of ['log', 'debug', 'warn', 'error']) console[say] = () => {}; // the routes print a line for each step

const paths = require('../../backend/core/paths');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-download-names-'));
test.after(() => fs.rmSync(HOME, { recursive: true, force: true }));
paths.UPLOADS = path.join(HOME, 'uploads');
paths.dataFile = (name) => path.join(HOME, name);
fs.mkdirSync(path.join(paths.UPLOADS, 'photos'), { recursive: true });
fs.writeFileSync(path.join(paths.UPLOADS, 'photos', 'one.png'), 'photo');
fs.copyFileSync(path.join(paths.DEFAULTS, 'parametersConfig.json'), paths.dataFile('parametersConfig.json'));

const standIn = (name, exports) => {
    const file = require.resolve(name);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
let rows = []; // what the report reads
const ask = (sql, params, callback) => setImmediate(() => typeof callback === 'function' && callback.call({ lastID: 1, changes: 1 }, null, /like_counts/.test(sql) ? rows : []));
const pool = { on() {}, query: ask, promise: () => ({ query: async () => [[]] }), getConnection() {} };
standIn('../../backend/core/db', { pool, get: ask, all: ask, run: ask, query: ask, withTransaction() {}, sidePool: () => pool, pools: () => [['main', pool]], onNewPool() {} });
const auth = require('../../backend/core/auth');
auth.loginUser = (name, typed, done) => done(null, { username: name, role: 'system_admin' });

const NOW = Date.parse('2027-01-01T07:59:00+08:00');
const app = express();
app.use(express.json());
app.use((req, res, next) => {
    req.session = { user: { id: 1, username: 'staff', role: 'system_admin' }, data_export_unlocked: true, data_export_unlock_time: new Date() };
    next();
});
app.use('/api/admin/data-export', require('../../backend/features/archive/exportRoutes'));
app.use('/api/admin', require('../../backend/features/admin/routes'));
const server = http.createServer(app);
test.before(() => new Promise((resolve) => server.listen(0, '127.0.0.1', resolve)));
test.after(() => new Promise((resolve) => server.close(resolve)));

const download = async (t, now, route, body) => {
    t.mock.timers.enable({ apis: ['Date'], now });
    try {
        const res = await fetch(`http://127.0.0.1:${server.address().port}/api/admin/${route}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : undefined);
        return { status: res.status, name: (/filename=(\S+)/.exec(res.headers.get('content-disposition')) || [])[1], text: await res.text() };
    } finally {
        t.mock.timers.reset();
    }
};

test('the files of Data Export are named by the day in Singapore', async (t) => {
    rows = [];
    for (const [route, name] of [
        ['data-export/feedback/full', 'feedback_full_2027-01-01.csv'], ['data-export/feedback/not-archived', 'feedback_not_archived_2027-01-01.csv'],
        ['data-export/feedback/archived', 'feedback_archived_2027-01-01.csv'], ['data-export/audit-log', 'audit_log_2027-01-01.csv'],
        ['data-export/school-impact/csv', 'school_impact_report_2027-01-01.csv'], ['data-export/school-impact/pdf', 'school_impact_report_2027-01-01.pdf']
    ]) {
        const got = await download(t, NOW, route);
        assert.deepEqual([got.status, got.name], [200, name], route);
    }
    assert.equal((await download(t, Date.parse('2026-12-31T23:59:59+08:00'), 'data-export/audit-log')).name, 'audit_log_2026-12-31.csv');
    assert.equal((await download(t, Date.parse('2027-01-01T00:00:00+08:00'), 'data-export/audit-log')).name, 'audit_log_2027-01-01.csv');
});

test('the zip of all photos is named by the day in Singapore', async (t) => {
    const got = await download(t, NOW, 'download-photos', { password: 'made up' });
    assert.deepEqual([got.status, got.name], [200, 'uploads_backup_2027-01-01.zip']);
});

test('the school impact report counts the pledges of this month in Singapore', async (t) => {
    const pledge = (id, at) => ({ id, name: 'A', comment: 'I pledge to walk', metadata: '{}', created_at: new Date(at), like_count: 0 });
    rows = [pledge(3, '2027-01-01T00:00:00+08:00'), pledge(2, '2026-12-31T23:59:59+08:00'), pledge(1, '2026-01-01T12:00:00+08:00'), { ...pledge(4, 0), created_at: null }, { ...pledge(5, 0), created_at: 'damaged' }];
    const month = async (now) => /Pledges This Month"?,"?(\d+)/.exec((await download(t, Date.parse(now), 'data-export/school-impact/csv')).text)[1];
    assert.equal(await month('2027-01-01T07:59:00+08:00'), '1');
    assert.equal(await month('2026-12-31T23:59:59+08:00'), '1');
    assert.equal(await month('2027-01-31T23:59:59+08:00'), '1');
    assert.equal(await month('2027-02-01T00:00:00+08:00'), '0');
});

test('the two files that the page makes itself are named by the day in Singapore', () => {
    const read = (name) => fs.readFileSync(path.join(paths.ROOT, 'frontend', 'admin', 'js', name), 'utf8').replace(/\r\n/g, '\n');
    const feedback = read('feedback.js'), lost = read('lostFound.js');
    const part = (name) => { const from = feedback.indexOf(`\nfunction ${name}(`); return feedback.slice(from, feedback.indexOf('\n}\n', from) + 3); };
    class PageDate extends Date {
        constructor(...given) { super(...(given.length ? given : [NOW])); }
        static now() { return NOW; }
    }
    const page = vm.createContext({ Date: PageDate });
    const names = [...lost.matchAll(/`(?:lost_found_reports|audit_logs)_\$\{[^`]*\}\.csv`/g)].map((m) => m[0]);
    assert.equal(names.length, 2);
    const made = vm.runInContext(`const SGT_OFFSET_MS = 8 * 60 * 60 * 1000;\n${part('formatDateToSGTString')}${part('todaySGT')}[${names.join(', ')}]`, page);
    assert.deepEqual([...made], ['lost_found_reports_2027-01-01.csv', 'audit_logs_2027-01-01.csv']);
});
// <Jun Kai end>
