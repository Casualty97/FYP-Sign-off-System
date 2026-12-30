// Owner: Role 3, Jun Kai.
// A count that could not be read because the database does not answer is an error, never a 0. The Dashboard asks for its
// numbers every 30 seconds and the sidebar for the open incidents every minute. Both keep the number they have when the
// request fails, so an answer of 0 would say "no feedback today" and "no open incident" while nobody can know.
// The real db.js and the real incidents routes run on a stand in pool, so no database is asked. Loading the whole route
// file of the admin pages starts its jobs, so only its Dashboard part runs here. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

let reads = 0;
let answer = () => [null, []]; // (sql, number of the read) -> what the stand in pool calls back with
const pool = { on() {}, getConnection() {}, query(sql, params, callback) { reads += 1; setImmediate(callback, ...answer(sql, reads)); } };
pool.promise = () => ({ query: (sql, params) => new Promise((ok, no) => { pool.query(sql, params, (error, rows) => (error ? no(error) : ok([rows]))); }) });
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'mysql2' ? { createPool: () => pool } : load.call(this, request, ...rest); };
const db = require('../../backend/core/db');
const incidents = require('../../backend/features/aiops/routes');
Module._load = load;

const FILE = path.resolve(__dirname, '../../backend/features/admin/routes.js');
const source = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
const text = source.slice(source.indexOf('// ==================== 5. DASHBOARD ROUTES'), source.indexOf("\nrouter.get('/visitor-trends'"));
const routes = {};
new Function('router', 'auth', 'db', 'require', 'kioskOpenState', text)({ get: (url, ...handlers) => { routes[url] = handlers.at(-1); } }, {}, db, Module.createRequire(FILE), { notOpenedYet: () => false });
routes['/status'] = incidents.stack.find((layer) => layer.route && layer.route.path === '/status').route.stack.at(-1).handle;

// every answer one request got, a little after the first
async function ask(url) {
    const answers = [];
    reads = 0;
    await new Promise((resolve) => {
        const res = { code: 200, status(code) { res.code = code; return res; }, json(body) { answers.push({ status: res.code, body }); setTimeout(resolve, 50); } };
        routes[url]({ query: {}, session: { user: { username: 'x' } } }, res);
        setTimeout(resolve, 2000).unref();
    });
    assert.equal(answers.length, 1, `${url} answers exactly once`);
    return answers[0];
}
const failed = (code) => [Object.assign(new Error('stand in'), { code })];
const today = () => new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
const row = (sql) => [null, [/FROM incidents/.test(sql) ? { open_count: 2, critical_count: 1, acknowledged_count: 0 } : /record_day/.test(sql) ? { day: today(), feedback: 7, pledges: '5' } : { count: 7 }]];

test.beforeEach((t) => { for (const name of ['error', 'warn', 'debug']) t.mock.method(console, name, () => {}); });

test('the database answers: the counts are sent as they are', async () => {
    answer = row;
    const { status, body } = await ask('/dashboard');
    assert.deepEqual([status, body.success, body.stats.feedbackToday, body.stats.feedbackThisWeek, body.stats.feedbackThisMonth], [200, true, 7, 7, 7]);
    const stats = await ask('/feedback-stats');
    assert.ok(reads >= 5, 'one read for each count');
    assert.deepEqual([stats.status, stats.body.success, stats.body.stats.withEmail, stats.body.stats.longterm], [200, true, 7, 7]);
    const open = await ask('/status');
    assert.deepEqual([open.status, open.body.success, open.body.status.counts.open, open.body.status.counts.critical], [200, true, 2, 1]);
});

test('the number in the sidebar is a question mark when the open incidents could not be read', async () => {
    const page = fs.readFileSync(path.resolve(__dirname, '../../frontend/admin/js/incidents.js'), 'utf8').replace(/\r\n/g, '\n');
    const slice = page.slice(page.indexOf('\nfunction renderIncidentsBadge('), page.indexOf('\n// The status and the open incidents, asked once'));
    const classes = new Set(), badge = { hidden: true, textContent: '', classList: { toggle: (name, on) => (on ? classes.add(name) : classes.delete(name)), remove: (name) => classes.delete(name) }, setAttribute(name, value) { this.label = value; } };
    let read = null;
    const refresh = new Function('sessionStorage', 'setInterval', 'document', 'incidentsFetch', `let incidentsBadgeTimer = null, incidentsBadgeAt = 0; const INCIDENT_BADGE_MS = 60000;${slice}\nreturn refreshIncidentsBadge;`)(
        { getItem: () => 'x' }, () => 1, { getElementById: () => badge }, async () => { if (!read) throw new Error('the database did not answer'); return { status: { counts: read } }; });
    const shown = async (counts) => { read = counts; await refresh(true); return [badge.hidden, badge.hidden || badge.textContent, classes.has('is-critical')]; };
    assert.deepEqual([await shown(null), badge.label], [[false, '?', false], 'the open incidents could not be read']);
    assert.deepEqual([await shown({ open: 3, critical: 1 }), await shown(null), await shown({ open: 0 })], [[false, '3', true], [false, '?', false], [true, true, false]]);
});

test('the database does not answer: an error, and no 0 in it', async () => {
    const got = [];
    const wanted = [];
    for (const code of ['ETIMEDOUT', 'ECONNREFUSED', 'PROTOCOL_CONNECTION_LOST']) {
        for (const url of ['/dashboard', '/feedback-stats', '/status']) {
            answer = () => failed(code);
            const { status, body } = await ask(url);
            got.push(`${url} ${code}: ${status}, success ${body.success}, holds ${Object.keys(body).sort().join(' and ')}`);
            wanted.push(`${url} ${code}: 500, success false, holds error and success`);
        }
    }
    assert.deepEqual(got, wanted);
});

test('the database stops answering in the middle: one count that could not be read is enough for an error', async () => {
    for (const [url, count] of [['/dashboard', 1], ['/feedback-stats', 5]]) {
        for (let bad = 1; bad <= count; bad++) {
            answer = (sql, number) => (number === bad ? failed('ETIMEDOUT') : row(sql));
            assert.equal((await ask(url)).status, 500, `${url}, read ${bad}`);
        }
    }
});

test('any other error of one read is an error for the Dashboard too, with one line in the log', async () => {
    for (const [url, count] of [['/dashboard', 1], ['/feedback-stats', 6]]) for (const code of ['ER_LOCK_WAIT_TIMEOUT', 'ER_BAD_FIELD_ERROR']) {
        for (let bad = 1; bad <= count + 1; bad++) { // the last round: every read fails
            answer = (sql, number) => (number === bad || bad > count ? failed(code) : row(sql));
            console.error.mock.resetCalls();
            const { status, body } = await ask(url);
            assert.deepEqual([status, body.success, 'stats' in body, console.error.mock.callCount()], [500, false, false, 1], `${url}, ${code} at read ${bad}`);
        }
    }
    answer = (sql, number) => (number === 1 ? failed('ER_NO_SUCH_TABLE') : row(sql));
    const open = await ask('/status'); // the tables of the incidents are not made yet: none can be open
    assert.deepEqual([open.status, open.body.status.counts.open], [200, 0]);
    answer = () => failed('ER_LOCK_WAIT_TIMEOUT');
    assert.equal((await ask('/status')).status, 500, 'any other count that could not be read');
});
// <Jun Kai end>
