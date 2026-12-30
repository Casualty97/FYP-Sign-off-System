// Owner: Role 3, Jun Kai.
// Unit tests for the Audit Logs rows that backend/core/auditActions.js writes from the outside. The real routers run
// behind it in a small express app, with a stand in for MySQL and for the mail. The database of the audit log never
// answers, so every row stays a file in a new temporary folder, where the tests read it. Only the three buttons that
// start, restart or hibernate the PC have a stand in with the same answer. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const express = require('express');

const printed = [];
for (const say of ['log', 'debug', 'warn', 'error']) console[say] = (...words) => { printed.push(words.join(' ')); };

const paths = require('../../backend/core/paths');
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kiosk-audit-actions-'));
paths.UPLOADS = path.join(HOME, 'uploads');
paths.ASSETS = path.join(HOME, 'assets');
paths.CACHE = path.join(HOME, 'cache');
paths.dataFile = (name) => path.join(HOME, name);
fs.copyFileSync(path.join(paths.DEFAULTS, 'parametersConfig.json'), paths.dataFile('parametersConfig.json'));

const standIn = (name, exports) => {
    const file = require.resolve(name);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
const DOWN = () => Object.assign(new Error('connect ECONNREFUSED 10.9.8.7:3307'), { code: 'ECONNREFUSED' });
const TABLET = '123e4567-e89b-42d3-a456-426614174000';
const world = { down: false, changes: 1, mail: true, why: undefined };
const QUESTION = { question_text: 'How was it?', question_type: 'text', display_order: 1, is_required: 0, is_active: 1 };
function rowsOf(sql, params) {
    if (/FROM admin_users WHERE (username|id) = \? AND is_active|WHERE username = \? AND is_active/.test(sql)) return [{ id: 1, username: params[0], role: 'system_admin' }];
    if (/FROM admin_users WHERE id = \?/.test(sql)) return [{ id: Number(params[0]), username: 'another', role: 'IT_staff', is_deleted: 1 }];
    if (/FROM admin_users/.test(sql)) return [];
    if (/(COUNT|MAX)\(/i.test(sql)) return [{ count: 0, answer_count: 0, archived: 4, active: 9 }];
    if (/AS is_old FROM feedback/.test(sql)) return [{ id: 7, created_at: new Date('2026-01-05T02:00:00Z'), is_old: 1 }]; // the archive update
    if (/FROM device_heartbeats/.test(sql)) return [{ device_id: TABLET }];
    if (/information_schema/.test(sql)) return [{ TABLE_NAME: 'overlays', table_name: 'overlays' }];
    if (/FROM questions (q WHERE q\.id|WHERE id)/.test(sql)) return world.changes ? [{ ...QUESTION, id: Number(params[0]) }] : [];
    if (/FROM overlays WHERE id/.test(sql)) return [{ id: 5, display_name: 'Frame' }];
    if (/JOIN users u/.test(sql)) return [{ id: Number(params[0]), name: 'Mei Lin', email_encrypted: 'x', metadata: '{}' }];
    return /FROM feedback WHERE id/.test(sql) ? [{ id: 7, metadata: '{}' }] : [];
}
const asks = (one) => (sql, params, callback) => {
    const done = typeof params === 'function' ? params : callback;
    if (!done) return;
    const rows = rowsOf(sql, Array.isArray(params) ? params : []);
    const answer = /^\s*(INSERT|UPDATE|DELETE)/i.test(sql) ? { affectedRows: world.changes } : one ? rows[0] : rows;
    setImmediate(() => (world.down ? done.call({}, DOWN()) : done.call({ lastID: 31, changes: world.changes }, null, answer)));
};
const db = { get: asks(true), all: asks(false), run: asks(false), query: asks(false) };
const pool = { on() {}, query: db.query, promise: () => ({ query: async () => [[]] }), getConnection: (done) => setImmediate(done, DOWN()) };
standIn('../../backend/core/db', {
    ...db, pool, sidePool: () => pool, pools: () => [['main', pool]], onNewPool() {},
    withTransaction: (work, done) => (world.down ? setImmediate(done, DOWN()) : work(db, (error, value) => done(error || null, value)))
});
standIn('nodemailer', { createTransport: () => ({ verify: (done) => done && done(null, true), sendMail() { throw new Error('no mail in a test'); } }) });
const email = require('../../backend/features/email/service');
for (const name of ['testEmailService', 'sendEmailAndUpdateFlag', 'sendThankYouEmail']) email[name] = async () => ({ success: world.mail, error: world.mail ? undefined : 'refused', why: world.why });
const auth = require('../../backend/core/auth');
auth.decryptEmail = () => 'mei@example.test';

const pendingAudit = require('../../backend/core/pendingAudit');
const { logAudit } = require('../../backend/core/audit');
const { watch } = require('../../backend/core/auditActions');
const FOLDER = path.join(HOME, 'pending-audit');
const START = { dir: FOLDER, pool: () => pool, log: { log() {}, warn: (text) => { printed.push(text); } } };
pendingAudit.start(START);

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => { req.session = { user: req.get('x-admin') ? { id: 1, username: req.get('x-admin'), role: req.get('x-role') || 'system_admin' } : undefined }; next(); });
app.use(watch);
let started = { status: 200, answer: { success: true, message: 'Server started successfully', opened: false } };
app.post('/api/admin/server/start', auth.requireAdmin, (req, res) => { const { status, answer, wait } = started; setTimeout(() => res.status(status).json(answer), wait || 0); });
app.post(['/api/admin/server/restart', '/api/admin/server/stop'], auth.requireAdmin, (req, res) => res.json({ success: true, message: 'Soon' }));
// routes for odd answers. They stand in front of the real one while odd is set
let odd = null;
app.use((req, res, next) => (odd ? odd(req, res, next) : next()));
app.use('/api/feedback', require('../../backend/features/feedback/routes'));
app.use('/api/admin/health', require('../../backend/features/health/routes'));
app.use('/api/admin/dashboard', require('../../backend/features/dashboard/routes'));
app.use('/api/admin/hardware', require('../../backend/features/hardware/routes'));
app.use('/api/admin', require('../../backend/features/assets/routes'));
app.use('/api/admin', require('../../backend/features/admin/routes'));
app.use('/api/pledgeboard', require('../../backend/features/pledgeboard/routes'));
app.use((error, req, res, next) => (res.headersSent ? next(error) : res.status(error.status || 500).json({ error: 'failed' })));
const server = http.createServer(app);
let base;
test.before(async () => {
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
    pendingAudit.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(HOME, { recursive: true, force: true });
});

const send = async (route, body = {}, headers = {}) => {
    const [method, url] = route.split(' ');
    const isForm = body instanceof FormData;
    const res = await fetch(base + url, { method, headers: { 'x-admin': 'staff', ...(isForm ? {} : { 'Content-Type': 'application/json' }), ...headers }, body: method === 'GET' ? undefined : isForm ? body : JSON.stringify(body), signal: AbortSignal.timeout(15000) }).catch((error) => { throw new Error(`${route}: ${error.message}`); });
    const text = await res.text();
    return { status: res.status, text, answer: text.startsWith('{') ? JSON.parse(text) : null };
};
// ten minutes pass every time the rows are read, so each step of a test may move the cards of a page once
let later = 0;
const elapsed = performance.now.bind(performance);
performance.now = () => elapsed() + later;
// the rows written since the last call, oldest first: "ACTION type number by whom"
const entries = () => {
    later += 10 * 60000;
    const files = fs.existsSync(FOLDER) ? fs.readdirSync(FOLDER).filter((file) => file.endsWith('.json')).sort() : [];
    return files.map((file) => {
        const entry = JSON.parse(fs.readFileSync(path.join(FOLDER, file), 'utf8'));
        fs.unlinkSync(path.join(FOLDER, file));
        return entry;
    });
};
const told = (e) => [e.action, e.targetType, e.targetId, 'by', e.username].filter((part) => part !== null).join(' ');
const rows = () => entries().map(told);
const pause = () => new Promise((resolve) => setTimeout(resolve, 2050)); // longer than the time of a double click
const fresh = () => { entries(); Object.assign(world, { down: false, changes: 1, mail: true }); odd = null; };
test.beforeEach(fresh);

const DAILY = { schedule_name: 'Weekend closed', action: 'stop', schedule_type: 'daily', start_time: '20:00', end_time: '22:00', is_active: true };
const USER = { username: 'newstaff', full_name: 'New Staff', role: 'IT_staff', password: 'Correct1horse!', email: 'new@example.test' };
const MAC = 'AA:BB:CC:DD:EE:FF';
const picture = () => new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')], { type: 'image/png' });
const overlay = () => {
    const form = new FormData();
    for (const [name, value] of [['display_name', 'Frame'], ['theme_id', 'frame']]) form.append(name, value);
    for (const name of ['desktop_file', 'mobile_file']) form.append(name, picture(), `${name}.png`);
    return form;
};

// each action through its real route: what is sent, and the row it leaves
test('each action leaves one row, with its text from the answer, the saved settings or the address', async (t) => {
    const saw = new Set();
    const leaves = async (route, body, row, more) => {
        // a change of a policy, or of the whole list, is sent with the key of what the page had read
        const { key, schedules: [one] } = require('../../backend/features/serverControl/policyChanges').forPage(require('../../backend/features/serverControl/control').readSchedulesConfig().schedules);
        const { status, text } = await send(route, route.includes('/server-schedules/') ? { ...body, seen: route.startsWith('POST') ? key : one.key } : body, more);
        const [entry, ...rest] = entries();
        assert.equal(status, 200, `${route}: ${text}`);
        assert.ok(entry, `${route}: no row`);
        assert.deepEqual([told(entry), rest], [`${row} by staff`, []], route);
        saw.add(entry.action);
    };
    await leaves('PUT /api/admin/feedback/7', { comment: 'x', admin_notes: '' }, 'EDIT_FEEDBACK feedback 7');
    const { status: counted, text } = await send('GET /api/admin/archive/update-status'); // the window first, and it leaves no row
    assert.deepEqual([counted, entries()], [200, []]);
    await leaves('POST /api/admin/archive/update-status', { shown: JSON.parse(text) }, 'UPDATE_ARCHIVE_STATUS feedback 1');
    await leaves('POST /api/admin/users', USER, 'ADD_USER user 31');
    await leaves('PUT /api/admin/users/5', { username: 'another', full_name: 'A', role: 'IT_staff' }, 'EDIT_USER user 5');
    await leaves('DELETE /api/admin/users/5', {}, 'DELETE_USER user 5');
    await leaves('POST /api/admin/users/5/restore', {}, 'RESTORE_USER user 5');
    await leaves('DELETE /api/admin/users/5/permanent', {}, 'PERMANENT_DELETE_USER user 5');
    await leaves('POST /api/admin/overlays', overlay(), 'ADD_OVERLAY overlay 31');
    await leaves('DELETE /api/admin/overlays/5', {}, 'DELETE_OVERLAY overlay 5');
    await leaves('POST /api/admin/questions', { question_text: 'How?', question_type: 'text' }, 'ADD_QUESTION question 31');
    await leaves('PUT /api/admin/questions/8', { question_text: 'How was it?', seen: QUESTION }, 'EDIT_QUESTION question 8');
    await leaves('PUT /api/admin/questions/9', { question_text: 'How?', seen: QUESTION }, 'EDIT_QUESTION question:new text is question 31 9');
    await leaves('PUT /api/admin/questions/10', { question_text: 'How?', same_question: true, seen: QUESTION }, 'EDIT_QUESTION question:same question in better words 10');
    await leaves('DELETE /api/admin/questions/8', { seen: QUESTION }, 'DELETE_QUESTION question 8');
    await leaves('PUT /api/admin/countdown-management', { countdown_seconds: 5 }, 'COUNTDOWN_UPDATED countdown_seconds 5');
    await leaves('PUT /api/admin/feedback-analysis-cache-storage', { storageMode: 'json' }, 'ANALYSIS_STORAGE_UPDATED analysis_storage:json');
    assert.ok(fs.existsSync(path.join(HOME, 'cache', 'feedback-analysis-cache-settings.json')), 'saved for this test only, not for the kiosk of this PC');
    await leaves('POST /api/admin/email-config/test', { to: 'mei@example.test' }, 'SEND_TEST_EMAIL');
    await leaves('POST /api/feedback/test-email', { email: 'mei@example.test' }, 'SEND_TEST_EMAIL');
    await leaves('POST /api/feedback/send-email', { name: 'Mei Lin', email: 'mei@example.test' }, 'SEND_VISITOR_EMAIL');
    await leaves('POST /api/feedback/feedback/7/retry-email', {}, 'RESEND_VISITOR_EMAIL feedback 7');
    world.mail = false;
    await leaves('POST /api/feedback/feedback/8/retry-email', {}, 'RESEND_VISITOR_EMAIL_FAILED feedback 8'); // another record: 7 has just had its email
    world.why = 'refused';
    await leaves('POST /api/feedback/feedback/8/retry-email', {}, 'RESEND_VISITOR_EMAIL_FAILED feedback 8');
    world.why = 'unsure'; // the answer of the mail server was lost, so this one can have arrived
    await leaves('POST /api/feedback/feedback/8/retry-email', {}, 'RESEND_VISITOR_EMAIL_UNSURE feedback 8');
    world.why = undefined;
    world.mail = true;

    await leaves('POST /api/admin/server-schedules', DAILY, 'ADD_POLICY policy:Weekend closed');
    const [{ id }] = require('../../backend/features/serverControl/control').readSchedulesConfig().schedules;
    await leaves(`PUT /api/admin/server-schedules/${id}/toggle`, { is_active: false }, 'SWITCH_OFF_POLICY policy:Weekend closed');
    await leaves(`PUT /api/admin/server-schedules/${id}/toggle`, { is_active: true }, 'SWITCH_ON_POLICY policy:Weekend closed');
    await leaves(`PUT /api/admin/server-schedules/${id}`, { schedule_name: 'Holiday' }, 'EDIT_POLICY policy:Holiday');
    await leaves('POST /api/admin/server-schedules/reorder', { ids: [id] }, 'REORDER_POLICIES policies 1');
    await leaves('POST /api/admin/server-schedules/disable-all', {}, 'DISABLE_ALL_POLICIES policies 1');
    await leaves('POST /api/admin/server-schedules/enable-all', {}, 'ENABLE_ALL_POLICIES policies 1');
    fs.writeFileSync(paths.dataFile('kiosk-schedules.json'), '{"cut');
    await leaves('POST /api/admin/server-schedules/again', { key: require('../../backend/features/serverControl/policyChanges').saveAgain().key }, 'POLICIES_SAVED_AGAIN policies 1');
    await leaves(`DELETE /api/admin/server-schedules/${id}`, {}, 'DELETE_POLICY policy:Holiday');

    await leaves('POST /api/admin/server/mode', { mode: 'manual' }, 'SERVER_MODE_UPDATED server_mode:manual');
    await leaves('POST /api/admin/server/close', {}, 'CLOSE_KIOSK server');
    await leaves('POST /api/admin/server/start', {}, 'START_KIOSK server');
    await leaves('POST /api/admin/server/stop', {}, 'HIBERNATE_PC server');
    await leaves('POST /api/admin/server/restart', {}, 'RESTART_SERVERS server');
    t.mock.method(require('../../backend/features/hardware/sampler'), 'applySettings', () => {});
    await leaves('PUT /api/admin/hardware/settings', {}, 'HARDWARE_SETTINGS_UPDATE hardware');
    await leaves('PUT /api/admin/hardware/settings', { alerts: {} }, 'HARDWARE_FILE_SAVED_AGAIN hardware');
    // express takes an address with capitals, a slash at the end or a question too, so these have their row as well
    await leaves('PUT /API/Admin/Dashboard/LAYOUT/', { layout: [], n: 2 }, 'VIEW_LAYOUT_DASHBOARD dashboard');
    await leaves('PUT /api/admin/dashboard/layout?x=1', { layout: [], n: 3 }, 'VIEW_LAYOUT_DASHBOARD dashboard');
    await leaves('PUT /api/admin/dashboard/layout', { layout: [] }, 'VIEW_LAYOUT_DASHBOARD dashboard');
    await leaves('PUT /api/admin/health/layout', { hidden: [] }, 'VIEW_LAYOUT_HEALTH health');
    await leaves(`PUT /api/admin/health/tablets/${TABLET}/name`, { name: 'Door' }, `RENAME_TABLET tablet:${TABLET}`);
    await leaves(`DELETE /api/admin/health/tablets/${TABLET}`, {}, `DELETE_TABLET tablet:${TABLET}`);
    await leaves('PUT /api/admin/assets/settings', { threshold: -70, timeoutSeconds: 30 }, 'ASSET_SETTINGS_UPDATE asset_settings');
    await leaves('POST /api/admin/assets', { bluetoothId: MAC.toLowerCase(), name: 'Laptop of Mei Lin' }, `SAVE_ASSET asset:${MAC}`);
    await leaves(`DELETE /api/admin/assets/${MAC.toLowerCase()}`, {}, `DELETE_ASSET asset:${MAC}`);
    for (const [status, action] of [['approved', 'APPROVE_PLEDGE'], ['rejected', 'REJECT_PLEDGE'], ['pending', 'HOLD_PLEDGE']]) {
        await leaves('PUT /api/pledgeboard/admin/pledges/7/status', { status }, `${action} pledge 7`);
    }
    await leaves('PUT /api/pledgeboard/admin/topics', { topics: [{ value: 'water', label: 'Water' }, { value: 'air', label: 'Air' }] }, 'PLEDGE_TOPICS_UPDATED pledge_topics 2');

    const { ACTIONS } = require('../../backend/core/auditActions');
    const left = Object.values(ACTIONS).flatMap((entry) => entry.actions).filter((action) => !saw.has(action));
    assert.deepEqual(left, [], 'every action of the table was tried through its route');
});

test('while the database is down nothing is claimed that needs it, and what is kept in files still has its row', async () => {
    world.down = true;
    const NEED = ['PUT /api/admin/feedback/7', 'POST /api/admin/archive/update-status', 'DELETE /api/admin/users/5', 'POST /api/admin/users/5/restore', 'DELETE /api/admin/users/5/permanent',
        'DELETE /api/admin/overlays/5', 'DELETE /api/admin/questions/8', 'POST /api/feedback/feedback/7/retry-email', `DELETE /api/admin/health/tablets/${TABLET}`,
        'DELETE /api/admin/feedback/7', 'POST /api/admin/saved-themes/deactivate-all', 'PUT /api/admin/saved-themes/3/activate', 'DELETE /api/admin/saved-themes/3', 'DELETE /api/admin/vips/Mei'];
    const calls = [...NEED.map((route) => [route, /archive\/update/.test(route) ? { shown: {} } : {}]), ['POST /api/admin/users', USER], ['PUT /api/admin/users/5', { username: 'another', full_name: 'A', role: 'IT_staff' }], ['POST /api/admin/overlays', overlay()],
        ['POST /api/admin/questions', { question_text: 'How?', question_type: 'text' }], ['PUT /api/admin/questions/8', { question_text: 'How?', seen: QUESTION }], ['PUT /api/admin/countdown-management', { countdown_seconds: 5 }],
        ['PUT /api/pledgeboard/admin/pledges/7/status', { status: 'approved' }], ['POST /api/admin/saved-themes', { theme_name: 'Ours', theme_data: { a: 1 } }], ['POST /api/admin/vips', { name: 'Mei' }]];
    calls.push(['PATCH /api/admin/lost-found-reports/3/status', { status: 'resolved', from: 'new' }], ['POST /api/admin/lost-found-reports/3/contact', { password: 'x' }], ['POST /api/admin/lost-found-reports/export.csv', { password: 'x' }], ['POST /api/admin/decrypt-email', { feedbackId: 7, password: 'x' }], ['POST /api/admin/verify-password', { password: 'x' }],
        ['POST /api/admin/download-excel', { password: 'x' }]);
    for (const [route, body] of calls) {
        const { status, text } = await send(route, body);
        // it came as far as the database: a few routes call that a wrong password, a missing row or a bad request
        assert.ok(status >= 500 || (status === 401 && body.password) || /ECONNREFUSED|Feedback not found/.test(text), `${route}: ${status} ${text}`);
        assert.deepEqual(rows(), [], route);
    }
    // these two write that the try failed, which is true
    await send('POST /api/admin/archive/delete-selected', { feedbackIds: [7], password: 'x' });
    await send('POST /api/admin/archive/delete-by-date', { beforeDate: '2026-02-01', password: 'x' });
    assert.deepEqual(rows(), ['DELETE_ARCHIVE_FAILED archived_feedback by staff', 'DELETE_ARCHIVE_BY_DATE_FAILED archived_feedback by staff']);
    for (const [route, body] of [['POST /api/admin/server/mode', { mode: 'auto' }], ['PUT /api/pledgeboard/admin/topics', { topics: [{ value: 'water', label: 'Water' }] }]]) assert.equal((await send(route, body)).status, 200);
    assert.deepEqual(rows(), ['SERVER_MODE_UPDATED server_mode:auto by staff', 'PLEDGE_TOPICS_UPDATED pledge_topics 1 by staff']);
});

test('a request that is refused, finds no record or changes nothing leaves no row', async () => {
    for (const [route, body, headers, status] of [
        ['PUT /api/admin/countdown-management', { countdown_seconds: 5 }, { 'x-admin': '' }, 403],
        ['PUT /api/admin/countdown-management', { countdown_seconds: 5 }, { 'x-role': 'IT_staff' }, 403],
        ['PUT /api/admin/countdown-management', { countdown_seconds: -1 }, {}, 400],
        ['POST /api/admin/server/mode', { mode: 'sometimes' }, {}, 400],
        ['PUT /api/admin/server-schedules/123/toggle', { is_active: true }, {}, 404],
        ['DELETE /api/admin/server-schedules/123', {}, {}, 404],
        ['POST /api/admin/users', { ...USER, password: 'x' }, {}, 400],
        ['DELETE /api/admin/users/%E0%A4%A', {}, {}, 400],
        ['PUT /api/pledgeboard/admin/topics', { topics: [] }, {}, 400],
        ['DELETE /api/admin/assets/11:22:33:44:55:66', {}, {}, 200],
        ['OPTIONS /api/admin/users/5', {}, {}, 200]
    ]) {
        assert.equal((await send(route, body, headers)).status, status, route);
        assert.deepEqual(rows(), [], route);
    }
    const asked = await fetch(`${base}/api/admin/questions`, { method: 'OPTIONS' });
    assert.match(asked.headers.get('allow'), /GET/, 'the routes themselves answer which methods they have');
    odd = (req, res) => res.json({ success: true }); // an open route by mistake: without a name there is no row
    await send('PUT /api/admin/health/layout', {}, { 'x-admin': '' });
    assert.deepEqual(rows(), []);
    odd = null;
    world.changes = 0; // the database found no such record
    for (const [route, body, status] of [['PUT /api/admin/feedback/7', { comment: 'x' }, 200], ['PUT /api/admin/questions/8', { question_text: 'How?', seen: QUESTION }, 404], ['DELETE /api/admin/questions/8', { seen: QUESTION }, 404]]) {
        assert.equal((await send(route, body)).status, status, route);
        assert.deepEqual(rows(), [], route);
    }
    world.mail = false; // these two answer 200 with success false. Only the second one is an email of a visitor, and the try is written down
    for (const [route, want] of [['POST /api/feedback/test-email', []], ['POST /api/feedback/feedback/8/retry-email', ['RESEND_VISITOR_EMAIL_FAILED feedback 8 by staff']]]) {
        const { status, answer } = await send(route, { email: 'mei@example.test' });
        assert.deepEqual([status, answer.success, rows()], [200, false, want], route);
    }
    require('../../backend/features/serverControl/control').setKioskClosed(null); // closed by a test above, and only Start kiosk ends that
    await send('POST /api/admin/server/mode', { mode: 'manual' });
    await send('POST /api/admin/server/close');
    assert.equal(rows().length, 2);
    await pause();
    assert.equal((await send('POST /api/admin/server/close')).answer.message, 'The kiosk is already closed');
    assert.deepEqual(rows(), []);
});

test('Start kiosk that failed has a row only when the closed screen went away', async () => {
    started = { status: 500, answer: { success: false, error: 'not reachable', opened: false } };
    await send('POST /api/admin/server/start');
    assert.deepEqual(rows(), []);
    started = { status: 500, answer: { success: false, error: 'not reachable', opened: true } };
    await send('POST /api/admin/server/start');
    assert.deepEqual(rows(), ['START_KIOSK server by staff']);
});

test('a double click is one row, and two actions that look the same are two', async () => {
    const topics = { topics: [{ value: 'water', label: 'Water' }] };
    const press = (route, body, who = 'staff') => send(route, body, { 'x-admin': who });
    await Promise.all([press('PUT /api/pledgeboard/admin/topics', topics), press('PUT /api/pledgeboard/admin/topics', topics), press('PUT /api/pledgeboard/admin/topics', topics)]);
    assert.equal(rows().length, 1, 'a double click');
    await press('PUT /api/pledgeboard/admin/topics', topics, 'other');
    await press('PUT /api/pledgeboard/admin/topics', topics);
    assert.deepEqual(rows().map((row) => row.split(' by ')[1]), ['other', 'staff'], 'two admins, or a save after one of somebody else');
    await press('PUT /api/pledgeboard/admin/topics', { topics: [{ value: 'air', label: 'Air' }] });
    await press('PUT /api/pledgeboard/admin/topics', topics);
    assert.equal(rows().length, 2, 'there and back again');
    await pause();
    await press('PUT /api/pledgeboard/admin/topics', topics);
    assert.equal(rows().length, 1, 'the same save again, later');
    await Promise.all([1, 2].map(() => press('POST /api/admin/questions', { question_text: 'How?', question_type: 'text' })));
    assert.equal(rows().length, 2, 'two new questions');
    // the time between the two requests counts, also when the answers take longer
    odd = (req, res) => setTimeout(() => res.json({ success: true, topics: [1] }), Number(req.get('x-wait')));
    await Promise.all([send('PUT /api/pledgeboard/admin/topics', topics, { 'x-wait': '10', 'x-admin': 'third' }), send('PUT /api/pledgeboard/admin/topics', topics, { 'x-wait': '2500', 'x-admin': 'third' })]);
    assert.equal(rows().length, 1, 'the second answer came late');
});

test('a double click is one row whichever of the two requests worked', async () => {
    const topics = { topics: [{ value: 'water', label: 'Water' }] };
    for (const [first, second, expected] of [[500, 200, 1], [200, 500, 1], [500, 500, 0]]) {
        let n = 0;
        odd = (req, res) => { const status = [first, second][n++]; res.status(status).json({ success: status === 200, topics: [1] }); };
        const before = `${first}-${second}`;
        await send('PUT /api/pledgeboard/admin/topics', topics, { 'x-admin': before });
        await send('PUT /api/pledgeboard/admin/topics', topics, { 'x-admin': before });
        assert.equal(rows().length, expected, before);
    }
});

test('presses are told in their order and with their time, also when Start kiosk answers last', async (t) => {
    t.mock.method(require('../../backend/features/serverControl/control'), 'readModeConfig', () => ({ kioskClosed: false }));
    odd = (req, res) => res.json({ success: true, message: 'Closed' });
    const close = () => send('POST /api/admin/server/close');
    const real = started;
    started = { status: 200, answer: { success: true, message: 'Started', opened: false }, wait: 1200 };
    const from = Date.now();
    await close();
    const start = send('POST /api/admin/server/start');
    await new Promise((resolve) => setTimeout(resolve, 200));
    await close();
    await start;
    started = real;
    const found = entries();
    assert.deepEqual(found.map((entry) => entry.action), ['CLOSE_KIOSK', 'START_KIOSK', 'CLOSE_KIOSK'], 'a close, a start and a close again are three presses');
    const pressed = found.find((entry) => entry.action === 'START_KIOSK').at;
    assert.ok(pressed - from < 1000, `the time of the press, not of the answer (${pressed - from} ms)`);
});

test('a policy name that does not fit ends with dots, so it never looks like a whole name', async () => {
    const add = async (name) => { await send('POST /api/admin/server-schedules', { ...DAILY, schedule_name: name }); return entries().at(-1)?.targetType; };
    assert.equal(await add('Closed for the public holiday of Chinese New Year day 1'), 'policy:Closed for the public holiday of Chinese...');
    assert.equal(await add('n'.repeat(43)), `policy:${'n'.repeat(43)}`, 'the longest name that fits');
    assert.equal(await add('n'.repeat(44)), `policy:${'n'.repeat(40)}...`);
    const emoji = await add(`${'n'.repeat(39)}\u{1F389} party time`);
    assert.equal(emoji, `policy:${'n'.repeat(39)}...`, 'an emoji is whole or not there');
});

test('moving the cards of a page gives one row in ten minutes for each admin and page', async () => {
    const move = (who, n, page = 'dashboard') => send(`PUT /api/admin/${page}/layout`, { layout: [n] }, { 'x-admin': who });
    odd = (req, res) => res.json({ success: true });
    const from = later;
    for (let n = 0; n < 4; n++) await move('mover', n);
    await move('mover', 5, 'health');
    await move('second', 6);
    assert.deepEqual(rows(), ['VIEW_LAYOUT_DASHBOARD dashboard by mover', 'VIEW_LAYOUT_HEALTH health by mover', 'VIEW_LAYOUT_DASHBOARD dashboard by second']);
    later = from + 9.5 * 60000;
    await move('mover', 7);
    assert.deepEqual(rows(), []);
    later = from + 10.5 * 60000;
    await move('mover', 8);
    assert.deepEqual(rows(), ['VIEW_LAYOUT_DASHBOARD dashboard by mover']);
});

test('a row of the route itself counts, before the answer, after it, and with another name', async () => {
    const route = 'PUT /api/admin/dashboard/layout';
    odd = (req, res) => { logAudit('LAYOUT_OF_ITS_OWN', 'staff', null, null, req); res.json({ success: true }); };
    await send(route, { n: 1 });
    assert.deepEqual(rows(), ['LAYOUT_OF_ITS_OWN by staff']);
    odd = (req, res) => { res.json({ success: true }); setTimeout(() => logAudit('VIEW_LAYOUT_DASHBOARD', 'staff', 'late', null, req), 20); };
    await send(route, { n: 2 });
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.deepEqual(rows(), ['VIEW_LAYOUT_DASHBOARD dashboard by staff'], 'the row that came later says the same');
});

test('the row is on the disk before the answer leaves, also when the client went away before it', async () => {
    let before = null;
    odd = (req, res) => { const { end } = res; res.end = function (...args) { before = rows(); return end.apply(this, args); }; res.json({ success: true, message: 'Soon' }); };
    await send('PUT /api/admin/health/layout', { n: 1 });
    assert.deepEqual(before, ['VIEW_LAYOUT_HEALTH health by staff'], 'a server that stops after its answer has the row');
    let gone;
    const answered = new Promise((resolve) => { odd = (req, res) => { gone.destroy(); res.once('close', () => { res.json({ success: true }); resolve(); }); }; });
    gone = http.request(`${base}/api/admin/health/layout`, { method: 'PUT', headers: { 'x-admin': 'staff' } });
    gone.on('error', () => {});
    gone.end();
    await answered;
    assert.deepEqual(rows(), ['VIEW_LAYOUT_HEALTH health by staff'], 'the action was done, whoever still listens');
});

test('no row holds a password, an address, a name of a visitor or more than its columns take', async () => {
    const SECRETS = /Correct1horse|mei@|Mei Lin|new@example|newstaff|How\?/;
    for (const [route, body] of [['POST /api/admin/users', USER], ['PUT /api/admin/users/5', { ...USER, username: 'another' }], ['POST /api/feedback/send-email', { name: 'Mei Lin', email: 'mei@example.test' }],
        ['POST /api/admin/email-config/test', { to: 'mei@example.test' }], ['POST /api/admin/questions', { question_text: 'How?', question_type: 'text' }],
        ['POST /api/admin/assets', { bluetoothId: MAC, name: 'Mei Lin', notes: 'mei@example.test' }]]) await send(route, body);
    const kept = entries();
    assert.equal(kept.length, 6);
    assert.doesNotMatch(JSON.stringify(kept), SECRETS);
    // odd values: a very long name with HTML in it, and answers of another shape than expected
    const long = `<img src=x onerror=alert(1)>${'😀'.repeat(5000)}`;
    const strange = [{ success: true, schedule: { schedule_name: long } }, { success: true, schedule: null }, { success: true }, { success: true, schedule: { schedule_name: { a: 1 } } }];
    for (const [n, answer] of strange.entries()) {
        odd = (req, res) => res.json(answer);
        assert.deepEqual((await send('PUT /api/admin/server-schedules/1', { n })).answer, JSON.parse(JSON.stringify(answer)), 'the answer is not touched');
    }
    const [first, ...rest] = entries();
    assert.ok(first.targetType.startsWith('policy:<img src=x') && first.targetType.length === 50);
    assert.deepEqual(rest.map((e) => [e.action, e.targetId]), [['EDIT_POLICY', null], ['EDIT_POLICY', null], ['EDIT_POLICY', null]], 'without its text, but there');
    // a route with more than one action, and an answer that does not say which one it was
    for (const [route, answer, row] of [['PUT /api/pledgeboard/admin/pledges/7/status', { success: true, feedbackId: 7 }, []], ['PUT /api/admin/server-schedules/404/toggle', { success: true }, ['EDIT_POLICY policy by staff']],
        ['PUT /api/pledgeboard/admin/pledges/7/status', { success: true, status: 'toString' }, []],
        ['DELETE /api/admin/server-schedules/404', { success: true }, ['DELETE_POLICY policy by staff']], ['POST /api/admin/assets', { success: true, assets: [] }, ['SAVE_ASSET asset by staff']],
        [`DELETE /api/admin/assets/${MAC}`, { success: true, assets: [{ bluetoothId: MAC }] }, []]]) {
        odd = (req, res) => res.json(answer);
        await send(route, { bluetoothId: 'mei@example.test' });
        assert.deepEqual(rows(), row, route);
    }
    for (const [url, id] of [['99999999999', null], ['5abc', null], ['2147483647', null], ['7', 7]]) {
        odd = (req, res) => res.json({ success: true, changes: 1 });
        await send(`PUT /api/admin/feedback/${url}`, {});
        assert.deepEqual(entries().map((e) => [e.targetType, e.targetId]), [['feedback', id]], url);
    }
    // the policies cannot be read again: the action still counts, and its row is there without the name
    const control = require('../../backend/features/serverControl/control');
    const { readSchedulesConfig } = control;
    control.readSchedulesConfig = () => { throw new Error('EBUSY'); };
    odd = (req, res) => res.json({ success: true });
    try {
        assert.deepEqual([(await send('PUT /api/admin/server-schedules/5/toggle')).status, rows()], [200, ['EDIT_POLICY policy by staff']]);
        assert.deepEqual([(await send('DELETE /api/admin/server-schedules/5')).status, rows()], [200, ['DELETE_POLICY policy by staff']]);
    } finally { control.readSchedulesConfig = readSchedulesConfig; }
    odd = null;
    logAudit('DELETE_FEEDBACK_DENIED', 'staff', 'feedback', '99999999999', null);
    assert.deepEqual(entries().map((e) => [e.targetType, e.targetId]), [['feedback:99999999999', null]], 'a number that the column cannot hold');
});

test('an answer that cannot be read as JSON, or none at all, does no harm', async () => {
    for (const [n, answer] of [null, undefined, 'done', [], 7].entries()) {
        odd = (req, res) => res.json(answer);
        assert.equal((await send('PUT /api/admin/hardware/settings', { n })).status, 200);
    }
    entries();
    odd = (req, res) => { const own = {}; own.own = own; res.json(own); };
    assert.equal((await send('PUT /api/admin/hardware/settings')).status, 500, 'the fault of the route stays its own');
});

test('a full or broken folder never holds up the action: its row goes straight to the database', async () => {
    const sent = [];
    const { run } = require('../../backend/core/db');
    require('../../backend/core/db').run = (sql, params, done) => { sent.push(params[0]); setImmediate(done, DOWN()); };
    try {
        pendingAudit.start({ ...START, waiting: 1 });
        for (const n of [1, 2]) assert.equal((await send('PUT /api/admin/health/layout', { hidden: [], n }, { 'x-admin': `staff ${n}` })).status, 200);
        assert.deepEqual([rows().length, sent], [1, ['VIEW_LAYOUT_HEALTH']]);
        pendingAudit.start({ ...START, waiting: 0 });
        const { run: works } = require('../../backend/core/db');
        require('../../backend/core/db').run = () => { throw new Error('the pool is closed'); };
        assert.equal((await send('PUT /api/admin/health/layout', { hidden: [], n: 5 }, { 'x-admin': 'another' })).status, 200, 'also when the database throws');
        require('../../backend/core/db').run = works;
        const silent = { on() {}, getConnection() {} }; // a database that hangs: it never answers
        pendingAudit.start({ ...START, pool: () => silent });
        const at = performance.now();
        assert.equal((await send('PUT /api/admin/health/layout', { hidden: [], n: 6 })).status, 200);
        assert.ok(performance.now() - at < 1500, 'nobody waits for it');
        assert.deepEqual(rows(), ['VIEW_LAYOUT_HEALTH health by staff']);
        fs.rmSync(FOLDER, { recursive: true, force: true });
        fs.writeFileSync(FOLDER, 'a file where the folder should be');
        assert.equal((await send('PUT /api/admin/health/layout', { hidden: [], n: 3 })).status, 200);
        assert.equal(sent.length, 2);
        fs.rmSync(FOLDER);
        fs.mkdirSync(FOLDER);
        fs.writeFileSync(path.join(FOLDER, '1766600000000-123e4567-e89b-42d3-a456-426614174000.json'), '{"cut": of');
        assert.equal((await send('PUT /api/admin/health/layout', { hidden: [], n: 4 })).status, 200);
    } finally {
        require('../../backend/core/db').run = run;
        fs.rmSync(FOLDER, { recursive: true, force: true });
        pendingAudit.start(START);
    }
});

test('a wrong password leaves no row that says a download was asked for, and a right one leaves it before the work', async (t) => {
    const right = { password: 'right' };
    t.mock.method(auth, 'loginUser', (name, password, done) => (password === 'right' ? done(null, { role: 'system_admin' }) : done(new Error('Invalid username or password'), null)));
    for (const [url, action] of [['download-excel', 'DOWNLOAD_EXCEL'], ['download-archive-excel', 'DOWNLOAD_ARCHIVE_EXCEL'], ['download-photos', 'DOWNLOAD_PHOTOS']]) {
        assert.equal((await send(`POST /api/admin/${url}`, {})).status, 400);
        assert.equal((await send(`POST /api/admin/${url}`, { password: 'wrong' })).status, 401);
        assert.deepEqual(rows(), ['PASSWORD_VERIFY_FAILED by staff'], url);
        await send(`POST /api/admin/${url}`, right);
        assert.deepEqual(rows(), [`${action} by staff`]);
    }
    // the other places that ask for it again
    for (const url of ['verify-photo-access', 'decrypt-email', 'lost-found-reports/3/contact', 'lost-found-reports/export.csv']) {
        assert.equal((await send(`POST /api/admin/${url}`, { password: 'wrong', email: 'x', encryptedEmail: 'x', feedbackId: 7 })).status, 401, url);
        assert.deepEqual(rows(), ['PASSWORD_VERIFY_FAILED by staff'], url);
    }
});

test('a database that does not answer is no wrong password, so none of these places says so', async (t) => {
    t.mock.method(auth, 'loginUser', (name, given, done) => done(DOWN(), null));
    for (const url of ['download-excel', 'download-archive-excel', 'download-photos', 'verify-photo-access', 'decrypt-email', 'lost-found-reports/3/contact', 'lost-found-reports/export.csv']) {
        const { status } = await send(`POST /api/admin/${url}`, { password: 'right', email: 'x', encryptedEmail: 'x', feedbackId: 7 });
        assert.ok(status >= 400, url);
        assert.deepEqual(rows(), [], url);
    }
});

test('a try to sign in while the database is down is no wrong password, so it leaves no row that says so', async () => {
    world.down = true;
    assert.equal((await send('POST /api/admin/login', { username: 'staff', password: 'x' }, { 'x-admin': '' })).status, 503);
    assert.deepEqual(rows(), []);
    world.down = false;
    assert.equal((await send('POST /api/admin/verify-password', { password: 'wrong' })).status, 403);
    assert.deepEqual(rows(), ['PASSWORD_VERIFY_FAILED by staff']);
});
// <Jun Kai end>
