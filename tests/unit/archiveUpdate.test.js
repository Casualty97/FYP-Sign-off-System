// Owner: Role 3, Jun Kai.
// "Run archive update now" on Kiosk Settings and the daily automatic archive: the window says how many records move before anything
// happens, only exactly those move, "Keep the latest" counts, and a number that cannot be right is refused and never made another one.
// The real routes, settings and page functions; the database is a small SQLite file. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { archiveDb, errorOf, fasterClock } = require('./helpers/archiveDb');

for (const name of ['log', 'warn', 'debug', 'info', 'error']) console[name] = () => {};
const DAY = 24 * 60 * 60 * 1000, FRONTEND = path.join(__dirname, '../../frontend/admin');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'archive-update-'));
const db = archiveDb(DIR), realAll = db.all, at = (name) => path.join(DIR, name);
test.after(() => db.end());
const agesOf = (sql) => sql.replace(/DATE_SUB\(NOW\(\), INTERVAL (\d+) DAY\)/g, (all, days) => `datetime('now', '-${days} days')`);
db.all = (sql, params, done) => realAll(agesOf(sql), params, done);
Object.assign(db, { get: (sql, params, done) => db.all(sql, params, (error, rows) => done(error, rows && rows[0])), query: db.all, onNewPool() {} });
Object.assign(db.pool, { on() {}, query: db.all });
const dbFile = require.resolve('../../backend/core/db');
require.cache[dbFile] = { id: dbFile, filename: dbFile, loaded: true, exports: db };
Object.assign(require('../../backend/core/paths'), { DATA: DIR, dataFile: at, UPLOADS: at('uploads') });
const routes = require('../../backend/features/admin/routes');
const settings = require('../../backend/core/settingsFile').open('parametersConfig.json');
const BUILT_IN = require('../../backend/config/defaults/parametersConfig.json');

function send(method, url, body = {}, role = 'system_admin') {
    return new Promise((resolve, reject) => {
        const req = { method, url, originalUrl: `/api/admin${url}`, body: JSON.parse(JSON.stringify(body)), query: {}, headers: {}, ip: '127.0.0.1', connection: {}, session: role ? { user: { id: 1, username: 'jo', role } } : {}, get() {} };
        const res = { statusCode: 200, locals: {}, on() {}, once() {}, set: () => res, setHeader() {}, getHeader() {}, status(code) { res.statusCode = code; return res; }, json(value) { resolve({ status: res.statusCode, body: JSON.parse(JSON.stringify(value)) }); return res; }, redirect(to) { resolve({ status: 302, body: { to } }); } };
        routes.handle(req, res, (error) => reject(error || new Error(`no route for ${method} ${url}`)));
    });
}
const save = (archiveSettings, more = {}) => { fs.writeFileSync(at('parametersConfig.json'), JSON.stringify({ ...structuredClone(BUILT_IN), archiveSettings, ...more })); Object.assign(settings.entry, { last: null, told: null, seen: false, guessed: false, kept: null, filled: [], stale: false }); };
const saved = () => JSON.parse(fs.readFileSync(at('parametersConfig.json'), 'utf8'));
const add = (id, days, more = {}) => db.add('feedback', { id, user_id: 1, created_at: days === null ? null : new Date(Date.now() - days * DAY), ...more });
const inFeedback = () => db.rows("SELECT id FROM feedback WHERE archive_status = 'not_archived' ORDER BY id").map(({ id }) => id);
const inArchive = () => db.rows("SELECT id FROM feedback WHERE archive_status = 'archived' ORDER BY id").map(({ id }) => id);
const from = (first, last) => Array.from({ length: last - first + 1 }, (_, i) => first + i);
const counted = async () => (await send('GET', '/archive/update-status')).body;
const press = (shown) => send('POST', '/archive/update-status', shown && { shown: { moving: shown.moving, from: shown.from, to: shown.to, archiveAfterDays: shown.archiveAfterDays, keepRecentFeedbackCount: shown.keepRecentFeedbackCount } });
const updates = () => db.asked.filter(({ sql }) => /^UPDATE feedback/.test(sql));

test.beforeEach(() => {
    db.exec('DELETE FROM feedback; DELETE FROM users');
    db.add('users', { id: 1, name: 'A' });
    Object.assign(db, { asked: [], before: () => null, away: false, onCommit: null });
    fs.rmSync(at('auto-archive-state.json'), { force: true });
    save({ autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: 0 });
});
// 1 to 10 are 1 to 10 days old, 11 to 40 are 101 to 130 days old
const forty = () => { for (const id of from(1, 10)) add(id, id); for (const id of from(11, 40)) add(id, 90 + id); };

test('the window says what moves and changes nothing, and after a yes exactly that moves', async () => {
    forty();
    add(41, 200, { is_active: 0 });
    add(42, 200, { archive_status: 'archived' });
    const said = await counted();
    assert.deepEqual({ ...said, from: said.from.slice(0, 10), to: said.to.slice(0, 10) }, { success: true, moving: 30, staying: 10, younger: 0, archiveAfterDays: 90, keepRecentFeedbackCount: 0, automatic: false,
        from: new Date(Date.now() - 130 * DAY).toISOString().slice(0, 10), to: new Date(Date.now() - 101 * DAY).toISOString().slice(0, 10) });
    assert.deepEqual([updates().length, inArchive()], [0, [42]]);
    assert.deepEqual(await press(said), { status: 200, body: { success: true, archivedNow: 30, staying: 10 } });
    assert.deepEqual([inFeedback(), inArchive()], [[...from(1, 10), 41], [...from(11, 40), 42]], 'a deleted record is not touched');
    const after = await counted();
    assert.deepEqual([after.moving, after.staying, after.from, after.to], [0, 10, null, null]);
    assert.deepEqual((await press(after)).body, { success: true, archivedNow: 0, staying: 10 });
});

test('a page from before the update, which sends no number, moves nothing', async () => {
    forty();
    for (const body of [undefined, {}, { shown: null }, { shown: 'all' }, { shown: {} }]) {
        const { status, body: { error } } = await send('POST', '/archive/update-status', body);
        assert.ok(status === 400 || status === 409, JSON.stringify(body));
        assert.match(error, /[Nn]o record was moved/);
    }
    assert.match((await send('POST', '/archive/update-status', {})).body.error, /older than the last update of the kiosk.*F5/);
    assert.deepEqual([updates().length, inFeedback().length], [0, 40]);
});

test('only a system admin sees the number and moves records', async () => {
    forty();
    const shown = await counted();
    for (const [role, status] of [['IT_staff', 403], [null, 401]]) for (const method of ['GET', 'POST']) assert.equal((await send(method, '/archive/update-status', { shown }, role)).status, status, `${method} ${role}`);
    assert.equal(updates().length, 0);
});

test('another number by now means that nothing moves, and the window can count again', async () => {
    forty();
    for (const change of [
        () => add(43, 95), // one more is old enough
        () => db.exec('DELETE FROM feedback WHERE id = 20'),
        () => db.exec(`UPDATE feedback SET created_at = '2020-01-01 00:00:00' WHERE id = 40`), // the same number, from another day
        () => save({ autoArchiveEnabled: false, archiveAfterDays: 60, keepRecentFeedbackCount: 0 }),
        () => save({ autoArchiveEnabled: false, archiveAfterDays: 60, keepRecentFeedbackCount: 10 })
    ]) {
        const said = await counted(), before = inFeedback().length;
        change();
        const { status, body } = await press(said);
        assert.deepEqual([status, body.changed, updates().length], [409, true, 0], String(change));
        assert.match(body.error, /^No record was moved, because the records or the settings changed/);
        assert.ok(Math.abs(inFeedback().length - before) <= 1);
    }
    const said = await counted();
    assert.equal((await press(said)).body.archivedNow, said.moving);
});

test('a record that goes right before the move: none of the others moves', async () => {
    forty();
    const said = await counted();
    const real = db.withTransaction;
    db.withTransaction = (work, done) => { db.exec("UPDATE feedback SET is_active = 0 WHERE id = 20"); real(work, done); };
    const { status, body } = await press(said).finally(() => { db.withTransaction = real; });
    assert.deepEqual([status, body.changed, updates().length, inArchive()], [409, true, 1, []]);
});

test('"Keep the latest": the newest stay however old they are, and all others move', async () => {
    forty();
    for (const [keep, moving, younger, stay] of [[50, 0, 0, 40], [40, 0, 0, 40], [15, 25, 0, 15], [4, 36, 6, 4]]) {
        save({ autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: keep });
        const said = await counted();
        assert.deepEqual([said.moving, said.younger, said.staying, said.keepRecentFeedbackCount], [moving, younger, stay, keep]);
    }
    save({ autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: 15 });
    await press(await counted());
    assert.deepEqual(inFeedback(), from(1, 15), '11 to 15 are older than 3 months and stay');
});

test('records of the same moment: the later number is the newer one, and the window and the move agree', async () => {
    const time = new Date(Date.now() - 100 * DAY);
    for (const id of from(1, 6)) db.add('feedback', { id, user_id: 1, created_at: time });
    save({ autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: 2 });
    await press(await counted());
    assert.deepEqual(inFeedback(), [5, 6]);
});

test('a record without a usable date never moves', async () => {
    forty();
    add(50, null);
    db.add('feedback', { id: 51, user_id: 1, created_at: '0000-00-00 00:00:00' });
    for (const keep of [0, 5]) {
        save({ autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: keep });
        const said = await counted();
        assert.equal(said.moving + said.staying, inFeedback().length);
        await press(said);
        assert.ok(inFeedback().includes(50) && inFeedback().includes(51), `keep ${keep}`);
    }
    assert.deepEqual(inFeedback(), [...from(1, 5), 50, 51]);
});

test('more records than one statement takes', async () => {
    db.exec('BEGIN');
    for (const id of from(1, 2300)) add(id, 100 + id / 1000);
    db.exec('COMMIT');
    const said = await counted();
    assert.equal((await press(said)).body.archivedNow, 2300);
    assert.deepEqual([updates().map(({ params }) => params[0].length), inFeedback()], [[1000, 1000, 300], []]);
    db.exec("UPDATE feedback SET archive_status = 'not_archived'");
    db.onCommit = 'lost after';
    assert.deepEqual([(await press(said)).body.archivedNow, inFeedback()], [2300, []], 'the answer of the commit is lost, and every part is counted');
});

test('settings that are not sure move nothing, by hand and by itself', async () => {
    forty();
    const said = await counted();
    const { runByItself } = require('../../backend/features/archive/archiveUpdate');
    const normalize = (value) => value;
    const file = at('parametersConfig.json'), good = fs.readFileSync(file, 'utf8');
    for (const [name, spoil, why, own] of [
        ['cut off', () => { fs.writeFileSync(file, good.slice(0, 200)); }, /not sure.*could not be read/, true],
        ['the switch is a word', () => save({ autoArchiveEnabled: 'yes', archiveAfterDays: 90, keepRecentFeedbackCount: 0 }), /not sure/, true],
        ['the whole group is a word', () => save('off'), /not sure/, true],
        ['an age that the page does not offer', () => save({ autoArchiveEnabled: false, archiveAfterDays: 7, keepRecentFeedbackCount: 0 }), /cannot be used\. Archive timing/],
        ['a number in words', () => save({ autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: 'ten' }), /cannot be used\. "Keep the latest active feedback" has to be a whole number/],
        ['nothing in the place of the number', () => save({ autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: null }), /cannot be used|not sure/]
    ]) {
        spoil();
        for (const answer of [await send('GET', '/archive/update-status'), await press(said)]) {
            assert.equal(answer.status, 409, name);
            assert.match(answer.body.error, /^No record was moved/, name);
            assert.match(answer.body.error, why, name);
        }
        if (own) await assert.rejects(runByItself(normalize), /No record was moved/, name);
    }
    assert.deepEqual([updates().length, inFeedback().length], [0, 40]);
    save({ autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: 0 }, { campaignSettings: { ...BUILT_IN.campaignSettings, enabled: 'yes' } });
    assert.deepEqual([(await counted()).moving, settings.wrong()], [30, ['campaignSettings.enabled']], 'a wrong setting of another group stops nothing here');
});

test('the database does not answer: what is not known is not claimed', async () => {
    forty();
    const said = await counted();
    db.away = true;
    for (const answer of [await send('GET', '/archive/update-status'), await press(said)]) assert.deepEqual([answer.status, /^No record was moved/.test(answer.body.error)], [500, true]);
    db.away = false;
    db.onCommit = 'lost before';
    const lost = await press(said);
    assert.deepEqual([lost.status, inArchive().length], [503, 0]);
    assert.match(lost.body.error, /^It is not known whether the records moved.*Look at Archived Feedback/);
    db.onCommit = 'lost after';
    assert.deepEqual([(await press(said)).body.archivedNow, inArchive().length], [30, 30], 'the database says that they moved');
});

test('the database stays away after the move: the answer comes after 15 seconds, however many records it were', async () => {
    db.exec('BEGIN');
    for (const id of from(1, 3500)) add(id, 100 + id / 1000);
    db.exec('COMMIT');
    const said = await counted(), clock = [performance.now, global.setTimeout], asked = [];
    db.before = (sql) => { if (/COUNT\(\*\) AS n FROM feedback WHERE id IN/.test(sql)) { asked.push(performance.now()); return errorOf('ECONNREFUSED', { fatal: true }); } return null; };
    db.onCommit = 'lost after';
    fasterClock(200);
    try {
        const answer = await press(said);
        assert.match(answer.body.error, /^It is not known whether the records moved/);
        assert.equal(answer.status, 503);
        const seconds = (asked.at(-1) - asked[0]) / 1000;
        assert.ok(asked.length > 3 && seconds > 10 && seconds < 20, `asked ${asked.length} times in ${seconds.toFixed(1)} s`);
    } finally { [performance.now, global.setTimeout] = clock; }
});

// the daily automatic archive through its timer
async function day(t) {
    const file = require.resolve('../../backend/features/admin/routes');
    delete require.cache[file];
    t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
    require(file);
    t.mock.timers.tick(2 * 60 * 1000);
    t.mock.timers.reset();
    for (let i = 0; i < 40; i++) await new Promise((resolve) => setImmediate(resolve));
    return fs.existsSync(at('auto-archive-state.json')) ? JSON.parse(fs.readFileSync(at('auto-archive-state.json'), 'utf8')).archivedNow : null;
}
test('the daily automatic archive uses the same rule', async (t) => {
    forty();
    assert.equal(await day(t), null, 'the switch is off');
    assert.equal(updates().length, 0);
    save({ autoArchiveEnabled: true, archiveAfterDays: 90, keepRecentFeedbackCount: 15 });
    assert.deepEqual([await day(t), inFeedback()], [25, from(1, 15)]);
    // nobody agreed to a number here, so a record that goes in between keeps none of the others back
    db.exec("UPDATE feedback SET archive_status = 'not_archived'");
    fs.rmSync(at('auto-archive-state.json'));
    const real = db.withTransaction;
    db.withTransaction = (work, done) => { db.exec('UPDATE feedback SET is_active = 0 WHERE id = 20'); real(work, done); };
    assert.equal(await day(t).finally(() => { db.withTransaction = real; }), 24);
});
test('the daily automatic archive: an age that the page does not offer moves nothing, and the server goes on', async (t) => {
    forty();
    save({ autoArchiveEnabled: true, archiveAfterDays: 7, keepRecentFeedbackCount: 0 });
    assert.deepEqual([await day(t), inArchive()], [null, []], 'and the next check tries again');
    db.away = true;
    save({ autoArchiveEnabled: true, archiveAfterDays: 90, keepRecentFeedbackCount: 0 });
    assert.equal(await day(t), null);
    db.away = false;
    assert.equal(await day(t), 30);
});

test('a number that cannot be right is refused with a sentence, and the saved one stays', async () => {
    save({ autoArchiveEnabled: false, archiveAfterDays: 90, keepRecentFeedbackCount: 12 }, { contentSettings: { ...BUILT_IN.contentSettings, temporaryRetentionDays: 30 } });
    const now = () => [saved().contentSettings.temporaryRetentionDays, saved().archiveSettings.keepRecentFeedbackCount];
    for (const url of ['/parameters', '/parameters/group']) {
        const put = (group, values) => (url === '/parameters' ? send('PUT', url, { [group]: values, seen: {} }) : send('PUT', `/parameters/${group}`, values));
        for (const days of [0, '0', '', ' ', null, -5, 2.6, '2.6', 366, 'seven', true, [7]]) {
            const { status, body } = await put('contentSettings', { temporaryRetentionDays: days });
            assert.deepEqual([status, body.error, now()], [400, '"Temporary retention (days)" has to be a whole number from 1 to 365', [30, 12]], JSON.stringify(days));
        }
        for (const count of ['', ' ', null, -1, 2.5, 100001, 'ten']) {
            const { status, body } = await put('archiveSettings', { keepRecentFeedbackCount: count });
            assert.deepEqual([status, body.error, now()], [400, '"Keep the latest active feedback" has to be a whole number from 0 to 100000', [30, 12]], JSON.stringify(count));
        }
        for (const [days, count] of [[1, 0], ['365', '100000'], [30, 12]]) {
            assert.deepEqual([(await put('contentSettings', { temporaryRetentionDays: days })).status, (await put('archiveSettings', { keepRecentFeedbackCount: count })).status, now()], [200, 200, [Number(days), Number(count)]]);
        }
    }
});

// The page: its real functions, a document that keeps what is put in, and the real routes behind fetch
const html = fs.readFileSync(path.join(FRONTEND, 'admin.html'), 'utf8');
function openPage(answers, more = {}) {
    const element = (tag) => ({ tag, className: '', style: {}, own: '', children: [], append(...parts) { this.children.push(...parts); }, set textContent(text) { this.own = text; }, get textContent() { return this.own + this.children.map((child) => child.textContent).join(' | '); } });
    const fields = new Map([...html.matchAll(/<(?:input|select|textarea)\b[^>]*\bid="([^"]+)"/g)].map(([, id]) => [id, { id, value: '', checked: false, dataset: {}, style: {}, addEventListener() {}, classList: { toggle() {}, add() {}, remove() {} } }]));
    const said = [], windows = [], sent = [], left = [...answers];
    const document = {
        createElement: element, getElementById: (id) => fields.get(id) || null, querySelectorAll: () => [], addEventListener() {},
        querySelector: (selector) => { const [, value] = selector.match(/^#archive-archiveAfterDays option\[value="(\d+)"\]$/) || []; const text = value && new RegExp(`<option value="${value}">([^<]+)</option>`).exec(html.slice(html.indexOf('id="archive-archiveAfterDays"')))?.[1]; return text ? { textContent: text } : null; }
    };
    const fetch = async (url, { method = 'GET', body } = {}) => {
        sent.push(method);
        if (more.fails?.(method)) throw new Error('made up');
        const answer = await send(method, url.replace('/api/admin', ''), body ? JSON.parse(body) : {});
        return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
    };
    const ctx = vm.createContext({ document, fetch, window: { addEventListener() {} }, console, setTimeout: () => 0, clearTimeout() {}, localStorage: { getItem: () => null, setItem() {} }, loadAvailableLeafImages() {}, loadAvailableVipLeafImages() {} });
    for (const name of ['core.js', 'uiKit.js', 'kioskPreview.js', 'email.js', 'visitorArchive.js', 'parameters.js']) vm.runInContext(fs.readFileSync(path.join(FRONTEND, 'js', name), 'utf8'), ctx, { filename: name });
    const ask = (kind) => async (options) => { windows.push([kind, options.title, options.confirmText, options.content.textContent, options.wait > 0, options.danger === true]); const answer = kind === 'alert' ? undefined : left.shift(); return typeof answer === 'function' ? answer() : answer; };
    Object.assign(ctx, { uiConfirm: ask('confirm'), uiAlert: ask('alert'), setParameterStatus: (text, tone) => said.push([text, tone]), changedParameters: () => more.changes || { seen: {} } });
    return { ctx, fields, said, windows, sent, press: () => ctx.runConfiguredArchiveNow() };
}

test('the button moves nothing before the yes, and says how many, from when to when, and what changes', async () => {
    forty();
    const page = openPage([false, true]);
    await page.press();
    const [[kind, title, button, text, waits, startsOnCancel]] = page.windows;
    assert.deepEqual([kind, title, button, waits, startsOnCancel], ['confirm', 'Run the archive update now?', 'Move 30 records', true, true]);
    const day = (days) => { const time = new Date(Date.now() - days * DAY + 8 * 60 * 60 * 1000); return `${time.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][time.getUTCMonth()]} ${time.getUTCFullYear()}`; };
    for (const part of ['30 of 40 records move from Feedback to Archived Feedback', `Submitted | From ${day(130)} to ${day(101)}`, 'Rule | Older than 3 months', 'the School impact report and, on the Dashboard, Feedback breakdown, the Journey Passport numbers and the alerts. Feedback today, This month, Feedback trends, the leaves on the tree and the total of all pledges stay.', 'Way back | None: no page can move a record back', 'Auto move | Off: records only move when somebody presses this button']) assert.ok(text.includes(part), `${part} in ${text}`);
    assert.doesNotMatch(text, /not saved/);
    assert.deepEqual([page.sent, inFeedback().length, page.said.at(-1)], [['GET'], 40, ['No record was moved.', 'info']]);
    await page.press();
    assert.deepEqual([page.sent, inArchive(), page.said.at(-1)], [['GET', 'GET', 'POST'], from(11, 40), ['30 records moved to Archived Feedback. 10 records stay in Feedback.', 'success']]);
    await page.press();
    assert.deepEqual([page.windows.at(-1).slice(0, 2), page.sent.length], [['alert', 'No record moves now'], 4]);
    assert.match(page.windows.at(-1)[3], /^All 10 records stay in Feedback \| Rule \| Older than 3 months \| Auto move/);
});

test('the window comes again with the new number when something changed, and only its own yes moves records', async () => {
    forty();
    const page = openPage([() => { add(43, 95); return true; }, () => { save({ autoArchiveEnabled: true, archiveAfterDays: 90, keepRecentFeedbackCount: 5 }); return true; }, true]);
    await page.press();
    assert.deepEqual(page.windows.map(([, , button, text]) => [button, /because the records or the saved settings changed/.test(text)]), [['Move 30 records', false], ['Move 31 records', true], ['Move 36 records', true]]);
    assert.match(page.windows[2][3], /The newest 5 stay, however old they are, and all others move, also the 5 younger than 3 months\./);
    assert.match(page.windows[2][3], /Auto move \| On: the same happens by itself once a day/);
    assert.deepEqual([page.sent, inFeedback()], [['GET', 'POST', 'GET', 'POST', 'GET', 'POST'], from(1, 5)]);
});

test('the button: changes that are not saved are named, no answer is not called a success or a failure, and two clicks open one window', async () => {
    forty();
    const changed = openPage([false], { changes: { seen: {}, archiveSettings: { archiveAfterDays: 30 } } });
    await changed.press();
    assert.match(changed.windows[0][3], /^Your changes of the archive settings are not saved, so they do not count here/);
    const away = openPage([], { fails: () => true });
    await away.press();
    assert.deepEqual([away.windows, away.said.at(-1)], [[], ['The records could not be counted, because no answer came. Nothing was moved.', 'error']]);
    const lost = openPage([true], { fails: (method) => method === 'POST' });
    await lost.press();
    assert.deepEqual(lost.said.at(-1), ['It is not known whether the records moved, because no answer came. Look at Archived Feedback before you run it again.', 'error']);
    let answer;
    const twice = openPage([() => new Promise((resolve) => { answer = resolve; }), false]), first = twice.press();
    await twice.press();
    while (!answer) await new Promise((resolve) => setImmediate(resolve));
    await twice.press();
    answer(false);
    await first;
    assert.equal(twice.windows.length, 1);
    await twice.press();
    assert.equal(twice.windows.length, 2, 'and it works again afterwards');
    save({ autoArchiveEnabled: false, archiveAfterDays: 7, keepRecentFeedbackCount: 0 });
    const refused = openPage([]);
    await refused.press();
    assert.deepEqual([refused.windows, refused.said.at(-1)[1], /^No record was moved.*Archive timing/.test(refused.said.at(-1)[0])], [[], 'error', true]);
});

test('no help line says that the age alone decides: "Keep the latest" comes before it', () => {
    const own = html.slice(html.indexOf('id="pa-group-archive"'), html.indexOf('onclick="runConfiguredArchiveNow()"')), page = html.slice(html.indexOf('id="archive-page"'), html.indexOf('id="archive-search-input"'));
    const empty = fs.readFileSync(path.join(FRONTEND, 'js/archive.js'), 'utf8').match(/emptyText: '(Nothing is archived yet[^']*)'/)[1];
    for (const text of [own, page, empty]) assert.doesNotMatch(text, /after the chosen age|counted from each submission date|older than the auto-archive period|For example, 1 month archives/);
    assert.match(own, /for="archive-archiveAfterDays"[\s\S]*?<span class="ui-help">Counts only while &quot;Keep the latest&quot; is 0\./);
    for (const text of [page, empty]) assert.match(text, /Auto move to Archived Feedback in Kiosk Settings/);
});

test('the page sends a number as it was typed', () => {
    const page = openPage([]), type = (id, value) => { page.fields.get(id).value = value; };
    for (const [typed, sent] of [['30', 30], ['0', 0], ['', ''], [' ', ''], ['-5', -5], ['400', 400], ['2.6', 2.6]]) {
        type('param-temporaryRetentionDays', typed);
        type('archive-keepRecentFeedbackCount', typed);
        const form = page.ctx.collectParameterForm();
        assert.deepEqual([form.contentSettings.temporaryRetentionDays, form.archiveSettings.keepRecentFeedbackCount], [sent, sent], JSON.stringify(typed));
    }
});
// <Jun Kai end>
