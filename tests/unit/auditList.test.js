// Owner: Role 3, Jun Kai.
// The Audit Logs page shows the whole log, not the newest 10,000 entries: the database filters, sorts and counts, and the
// page gets the 50 entries it shows. The real module runs on a stand in pool that keeps the questions, and the real page
// script on a stand in page. The answers of a real database are checked in tests/smoke.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { EventEmitter } = require('node:events');
const Module = require('node:module');

let asked = [];
let entries = []; // the log of the stand in database, in the order of the ids
let fail = null; // (sql, number) -> an error code
let slow = () => {};
let lost = []; // deleted between the search and the question for the found entries
const at = (time) => new Date(`${time}+08:00`);
const entry = (id, action, more = {}) => ({ id, action, admin_username: 'amy', target_type: null, target_id: null, ip_address: '10.0.0.5', user_agent: 'Chrome', created_at: at('2026-12-26T17:00:00'), ...more });
function reply(sql, params) {
    if (/MAX\(id\)/.test(sql)) return [{ everything: entries.length, newest: entries.length ? entries.at(-1).id : null }];
    if (/DISTINCT action/.test(sql)) return [...new Set(entries.map((e) => e.action))].map((action) => ({ action }));
    if (/DISTINCT admin_username/.test(sql)) return [{ name: 'zoe' }, { name: 'amy' }, { name: '' }];
    if (/id > \? ORDER BY id LIMIT 5000/.test(sql)) return entries.filter((e) => e.id <= params[0] && e.id > params.at(-1)).slice(0, 5000);
    if (/id IN \(\?\)/.test(sql)) return entries.filter((e) => params[0].includes(e.id) && !lost.includes(e.id));
    if (/created_at IS NULL OR created_at < '1971-01-01'/.test(sql)) return [{ entries: 3 }];
    if (/GROUP BY day/.test(sql)) return [{ day: '2026-12-26', entries: 80 }];
    if (/COUNT\(\*\) AS total/.test(sql)) return [{ total: 7 }];
    if (/LIMIT \? OFFSET \?/.test(sql)) return entries.slice(0, params.at(-2));
    throw new Error(`no answer for ${sql}`);
}
const pool = { on() {}, getConnection() {}, promise: () => ({ query: async (sql, params) => {
    asked.push({ sql: sql.replace(/\s+/g, ' ').trim(), params });
    const code = fail && fail(sql, asked.length);
    if (code) throw Object.assign(new Error('stand in'), { code });
    slow();
    return [reply(sql, params)];
} }) };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'mysql2' ? { createPool: () => pool } : load.call(this, request, ...rest); };
const { handler, actionsOf, GROUPS } = require('../../backend/features/admin/auditList');
Module._load = load;

const listeners = (res) => res.listenerCount('close');
async function ask(query, leave) {
    asked = [];
    const answers = [];
    const res = Object.assign(new EventEmitter(), { code: 200, status(code) { res.code = code; return res; }, json(body) { answers.push({ status: res.code, body }); } });
    slow = () => { if (leave && asked.length === leave) res.emit('close'); };
    await handler({ query }, res);
    assert.ok(listeners(res) > 0);
    return answers;
}
const only = async (query) => { const answers = await ask(query); assert.equal(answers.length, 1, 'one answer'); return answers[0]; };
test.beforeEach(() => { entries = []; fail = null; lost = []; });

test('every filter goes to the database as a value, never as a part of the question', async () => {
    entries = [entry(3, 'DOWNLOAD_EXCEL'), entry(9, 'LOGIN')];
    const typed = "10.%_' OR 1=1 --";
    const { status, body } = await only({ list: '1', limit: '50', offset: '100', order: 'asc', action: 'DOWNLOAD', user: typed, target: 'visitor_archive', ip: typed, from: '2026-12-01', to: '2026-12-26', upTo: '9' });
    assert.equal(status, 200);
    const rows = asked.find(({ sql }) => /LIMIT \? OFFSET \?/.test(sql));
    assert.equal(rows.sql, 'SELECT * FROM audit_logs WHERE id <= ? AND action IN (?) AND admin_username = ? AND (target_type = ? OR LEFT(target_type, CHAR_LENGTH(?)) = ?) AND INSTR(ip_address, ?) > 0 AND created_at >= ? AND created_at < ? ORDER BY created_at ASC, id ASC LIMIT ? OFFSET ?');
    // the days are days of Singapore, the last one up to its end, and one more entry in front tells the day before this page
    assert.deepEqual(rows.params, [9, ['DOWNLOAD_EXCEL'], typed, 'visitor_archive', 'visitor_archive:', 'visitor_archive:', typed, at('2026-12-01T00:00:00'), at('2026-12-27T00:00:00'), 51, 99]);
    const count = asked.find(({ sql }) => /AS total/.test(sql));
    assert.deepEqual([count.params, body.total], [rows.params.slice(0, 9), 7], 'counted with the same filters');
    assert.deepEqual([body.all, body.upTo, body.users, body.days], [2, 9, ['amy', 'zoe'], { '2026-12-26': 80 }]);
    assert.deepEqual([asked[0].sql, asked[0].params], ['SELECT COUNT(*) AS everything, MAX(id) AS newest FROM audit_logs WHERE id <= ?', [9]], 'the whole log of that moment');
    assert.match(asked.find(({ sql }) => /GROUP BY day/.test(sql)).sql, /^SELECT DATE_FORMAT\(CONVERT_TZ\(created_at, '\+00:00', '\+08:00'\), '%Y-%m-%d'\) AS day/);
    assert.ok(asked.every(({ sql }) => !sql.includes('OR 1=1')));
});

test('without a filter the newest entry stands first, by the id inside one second, and the number is the whole log', async () => {
    entries = [entry(1, 'LOGIN'), entry(2, 'LOGOUT')];
    const { body } = await only({ limit: '8' }); // the Dashboard
    assert.deepEqual(Object.keys(body).sort(), ['limit', 'logs', 'offset', 'success', 'total']);
    assert.deepEqual([body.total, body.limit, body.offset, asked.length], [2, 8, 0, 2]);
    assert.match(asked[1].sql, /ORDER BY created_at DESC, id DESC LIMIT \? OFFSET \?$/);
    await only({});
    assert.deepEqual(asked[1].params, [2, 100, 0]);
});

test('a typed word is looked for in what the page shows of an entry: its columns, the sentence of the page and the time, in the whole log', async () => {
    entries = [entry(1, 'LOGIN', { created_at: at('2026-01-02T09:05:07') }), entry(2, 'DELETE_FEEDBACK', { target_type: 'feedback', target_id: 77, created_at: at('2026-06-30T23:59:59') }),
        entry(3, 'EDIT_POLICY', { target_type: 'policy:50%_off', admin_username: 'Zoe', ip_address: null, user_agent: 'Firefox', created_at: at('2026-07-01T00:00:00') })];
    for (const [word, ids] of [['signed in', [1]], ['deleted feedback #77', [2]], ['ZOE', [3]], ['50%_off', [3]], ['50%', [3]], ['5_', []], ['10.0.0.5', [2, 1]], ['login', [1]], ['nobody', []],
        ['02/01/2026', [1]], ['30/06/2026, 11:59:59 pm', [2]], ['11:59:59\u202fpm', [2]], ['  signed in ', [1]], ['null', []]]) {
        const { body } = await only({ list: '1', search: word });
        assert.deepEqual(body.logs.map((e) => e.id), ids, `"${word}"`);
        assert.ok(asked.every(({ sql, params }) => !word.trim() || (!sql.includes(word.trim()) && !JSON.stringify(params).includes(word.trim()))), 'the word stays on the server');
    }
});

test('a typed date is one day: the day first, as it is written here', async () => {
    entries = [entry(1, 'LOGIN', { created_at: at('2026-06-12T10:00:00') }), entry(2, 'LOGIN', { created_at: at('2026-11-12T10:00:00') }), entry(3, 'LOGIN', { created_at: at('2026-12-06T10:00:00') }), entry(4, 'LOGIN', { created_at: at('2026-12-11T10:00:00') }), entry(5, 'LOGIN', { created_at: at('2026-12-16T10:00:00') })];
    for (const [word, ids] of [['12/11/2026', [2]], ['6/12/2026', [3]], ['12/06/2026', [1]], ['06/12/2026', [3]], ['6/12', [3]], ['12/6/2026', [1]], ['16/12/2026', [5]], ['6/12/2026, 10:00', [3]]]) assert.deepEqual((await only({ search: word })).body.logs.map((e) => e.id), ids, word);
});

test('an entry is found by its target, which the search box names', async () => {
    entries = [entry(1, 'NEW_THING', { target_type: 'gadget', target_id: 4711 }), entry(2, 'LOGIN'), entry(3, 'LOGOUT', { target_type: 'gadget', target_id: 4711 })];
    for (const [word, ids] of [['gadget', [3, 1]], ['4711', [3, 1]], ['new_thing', [1]]]) assert.deepEqual((await only({ search: word })).body.logs.map((e) => e.id), ids, word);
});

test('an entry without a time, or with a damaged one, stands under "unknown" and stops no search and no page', async () => {
    entries = [entry(1, 'LOGIN', { created_at: null }), entry(2, 'LOGIN', { created_at: new Date(NaN) }), entry(3, 'LOGIN'), entry(4, 'LOGIN')];
    let { body } = await only({ list: '1', search: 'signed in' });
    assert.deepEqual([body.logs.map((e) => e.id), body.days], [[4, 3, 2, 1], { '2026-12-26': 2, unknown: 2 }]);
    assert.deepEqual([(await only({ search: '26/12/2026' })).body.total, (await only({ search: 'invalid' })).body.total], [2, 0], 'the search goes on to the time of each');
    ({ body } = await only({ list: '1', search: 'signed in', offset: '3', limit: '1' }));
    assert.deepEqual([body.logs.map((e) => e.id), body.dayBefore, body.days], [[1], 'unknown', { unknown: 2 }]);
    ({ body } = await only({ list: '1' }));
    assert.deepEqual([body.days, asked.filter(({ sql }) => /IS NULL/.test(sql)).map(({ sql, params }) => [sql.split(' WHERE ')[1], params])], [{ '2026-12-26': 80, unknown: 3 }, [["id <= ? AND (created_at IS NULL OR created_at < '1971-01-01')", [4]]]]);
    entries = [entry(1, 'LOGIN')];
    ({ body } = await only({ list: '1' }));
    assert.deepEqual([body.days, asked.some(({ sql }) => /IS NULL/.test(sql))], [{ '2026-12-26': 80 }, false], 'every entry has its time');
});

test('an entry that the clean up deletes during a search is left out, and no other entry with it', async () => {
    entries = Array.from({ length: 6 }, (_, i) => entry(i + 1, 'LOGIN'));
    const page = async () => (await only({ list: '1', search: 'signed in', order: 'asc', limit: '2', offset: '2' })).body;
    for (const [gone, ids, before] of [[[], [3, 4], '2026-12-26'], [[1, 2], [3, 4], null], [[3], [4], '2026-12-26']]) {
        lost = gone;
        const { logs, dayBefore } = await page();
        assert.deepEqual([logs.map((e) => e.id), dayBefore], [ids, before], `deleted: ${gone}`);
    }
});

test('a search never finds an entry by its browser, which no row shows', async () => {
    const user_agent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
    entries = Array.from({ length: 200 }, (_, i) => entry(i + 1, 'LOGIN', { user_agent, ip_address: '192.0.2.5' }));
    Object.assign(entries[7], { action: 'DELETE_FEEDBACK', target_type: 'feedback', target_id: 143 });
    entries[9].ip_address = '10.0.4.7';
    for (const [word, ids] of [['143', [8]], ['#143', [8]], ['10.0', [10]], ['chrome', []], ['win', []]]) {
        const { body } = await only({ list: '1', search: word });
        assert.deepEqual([body.logs.map((e) => e.id), body.total], [ids, ids.length], `"${word}"`);
    }
});

test('the search reads the log block by block to its end, sorts both ways and counts each day of the page', async () => {
    entries = Array.from({ length: 12001 }, (_, i) => entry(i + 1, i % 4000 ? 'LOGOUT' : 'LOGIN', { created_at: new Date(at('2026-12-01T00:00:00').getTime() + Math.floor(i / 8000) * 86400000) }));
    entries[0].created_at = at('2026-12-02T00:00:00'); // written late: the time decides, not the number
    let { body } = await only({ list: '1', search: 'signed in' });
    assert.equal(asked.filter(({ sql }) => /LIMIT 5000/.test(sql)).length, 3);
    assert.deepEqual([body.logs.map((e) => e.id), body.total, body.all, body.days], [[12001, 8001, 1, 4001], 4, 12001, { '2026-12-01': 1, '2026-12-02': 3 }]);
    ({ body } = await only({ list: '1', search: 'signed in', order: 'asc', limit: '2', offset: '2' }));
    assert.deepEqual([body.logs.map((e) => e.id), body.total, body.dayBefore, body.days], [[8001, 12001], 4, '2026-12-02', { '2026-12-02': 3 }]);
});

test('entries of the same second stand in the order they were written, in both directions', async () => {
    // the time of an entry has whole seconds, so a delete that started and the same delete when it was done can have the same time
    entries = [[5, 0], [6, 0], [7, 0], [8, 1], [9, 2]].map(([id, second]) => entry(id, 'LOGIN', { created_at: at(`2026-12-24T04:20:0${second}`) }));
    const order = async (query) => (await only({ search: 'signed in', ...query })).body.logs.map((e) => e.id);
    assert.deepEqual([await order({}), await order({ order: 'asc' })], [[9, 8, 7, 6, 5], [5, 6, 7, 8, 9]]);
    const sorted = async (query) => { await only(query); return /ORDER BY .*? LIMIT/.exec(asked.find(({ sql }) => /OFFSET/.test(sql)).sql)[0]; };
    assert.deepEqual([await sorted({}), await sorted({ order: 'asc' })], ['ORDER BY created_at DESC, id DESC LIMIT', 'ORDER BY created_at ASC, id ASC LIMIT']);
});

test('a search that nobody waits for any more stops at the next block', async () => {
    entries = Array.from({ length: 20000 }, (_, i) => entry(i + 1, 'LOGIN'));
    assert.deepEqual([await ask({ search: 'signed' }, 3), asked.length], [[], 3]);
});

test('any question that fails makes the answer an error with one line in the log, never a short list or a wrong number', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    entries = [entry(1, 'LOGIN'), entry(2, 'LOGIN')];
    for (const query of [{}, { list: '1' }, { list: '1', action: 'LOGIN' }, { list: '1', search: 'signed' }, { limit: '8' }]) {
        fail = null; await only(query);
        const questions = asked.length;
        assert.ok(questions >= 2);
        for (let bad = 1; bad <= questions; bad += 1) {
            fail = (sql, number) => number === bad && 'ER_LOCK_WAIT_TIMEOUT';
            log.mock.resetCalls();
            const { status, body } = await only(query);
            assert.deepEqual([status, body.success, 'logs' in body, 'total' in body, log.mock.callCount()], [500, false, false, false, 1], `${JSON.stringify(query)}, question ${bad}`);
        }
    }
});

test('a day, an order or an action that does not exist is refused, and a number that is none gets its default', async () => {
    for (const query of [{ from: '2026-13-01' }, { from: '2026-02-30' }, { to: '2026-1-5' }, { to: 'yesterday' }, { search: ['a', 'b'] }, { user: { name: 'amy' } }, { from: ['2026-12-01', '2026-12-02'] }, { order: 'id; DROP' }, { action: 'constructor' }, { action: 'x' }]) assert.equal((await only(query)).status, 400, JSON.stringify(query));
    entries = [entry(1, 'LOGIN')];
    const { body } = await only({ limit: 'many', offset: '-5', upTo: 'x' });
    assert.deepEqual([body.limit, body.offset], [100, 0]);
    assert.deepEqual([(await only({ limit: '999999' })).body.limit], [10000]);
    await only({ action: 'ARCHIVE' });
    assert.ok(asked.some(({ sql }) => /AND FALSE/.test(sql)), 'no action of the log is in this group');
});

// ---- the groups of the Action filter

const script = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
const NAMES = Object.keys(vm.runInNewContext(`${/const AUDIT_SENTENCES = \{[^]*?\n\};/.exec(script('audit.js'))[0]} AUDIT_SENTENCES`));

test('Download holds every file that leaves the kiosk, and each group holds what its name says', () => {
    const said = vm.runInNewContext(`${/const AUDIT_SENTENCES = \{[^]*?\n\};/.exec(script('audit.js'))[0]} AUDIT_SENTENCES`);
    const downloads = NAMES.filter((name) => /^(downloaded|exported|asked for (all|the) (archived )?(feedback|visitor photos|photos|audit log|school impact report)) ?/.test(said[name]));
    assert.ok(downloads.length >= 12, `${downloads.length} kinds of download`);
    assert.deepEqual(actionsOf('DOWNLOAD', NAMES).sort(), downloads.sort());
    const starts = (words) => NAMES.filter((name) => new RegExp(`^(${words}) `).test(said[name]));
    for (const [group, words] of [['DELETE', 'deleted|removed|started to delete|permanently deleted'], ['EDIT', 'changed|edited|switched|saved|updated|renamed'], ['VIEW', 'viewed|decrypted|looked at'], ['ADD', 'added|restored|uploaded|created']]) {
        const wanted = starts(words), has = actionsOf(group, NAMES);
        const missing = wanted.filter((name) => !has.includes(name) && !GROUPS.some((other) => other !== group && actionsOf(other, [name]).length));
        assert.deepEqual(missing, [], `${group}: these are in no group at all`);
    }
    const holds = (group, pattern) => { const names = NAMES.filter((name) => pattern.test(name)); assert.ok(names.length, String(pattern)); assert.deepEqual(actionsOf(group, names), names, group); };
    holds('DELETE', /CLEANUP/); holds('DELETE', /EXPIRE/); holds('ADD', /UPLOADED/);
    assert.deepEqual(actionsOf('EDIT', ['ADD_POLICY', 'DELETE_POLICY', 'EDIT_POLICY']), ['EDIT_POLICY'], 'what was added or deleted was not edited');
    assert.deepEqual(actionsOf('DOWNLOAD', ['DATA_EXPORT_UNLOCKED', 'DATA_EXPORT_UNLOCK_FAILED', 'EXPORT_DATA', 'DATA_EXPORT_AUDIT_LOG', 'DATA_EXPORT_AUDIT_LOG_FAILED', 'VISITOR_ARCHIVE_DOWNLOAD']), ['EXPORT_DATA', 'DATA_EXPORT_AUDIT_LOG', 'DATA_EXPORT_AUDIT_LOG_FAILED', 'VISITOR_ARCHIVE_DOWNLOAD']);
    assert.deepEqual(actionsOf('VIEW', ['VIEW_LAYOUT_HEALTH', 'VIEW_ENCRYPTED_EMAIL', 'ARCHIVE_BULK_DECRYPT']), ['VIEW_ENCRYPTED_EMAIL', 'ARCHIVE_BULK_DECRYPT']);
    assert.deepEqual(actionsOf('ARCHIVE', ['DATA_EXPORT_PHOTOS_NOT_ARCHIVED', 'DATA_EXPORT_PHOTOS_ARCHIVED', 'UPDATE_ARCHIVE_STATUS']), ['DATA_EXPORT_PHOTOS_ARCHIVED', 'UPDATE_ARCHIVE_STATUS']);
});

test('the choices of the filter on the page are the groups of the server', () => {
    const html = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'admin.html'), 'utf8');
    const select = /<select id="filter-action"[^]*?<\/select>/.exec(html)[0];
    assert.deepEqual([...select.matchAll(/value="([A-Z]+)"/g)].map((m) => m[1]).sort(), [...GROUPS].sort());
});

// ---- the page: the real script on a stand in page

// The page writes the year behind a day of another year, so its clock stands still here: these tests must say the same in every year.
const PAGE_NOW = at('2026-12-26T17:00:00').getTime();
function openPage(now = PAGE_NOW) {
    class PageDate extends Date { constructor(...given) { super(...(given.length ? given : [now])); } static now() { return now; } }
    const elements = {}, timers = [], calls = [];
    const make = (id) => ({ id, value: '', textContent: '', innerHTML: '', attributes: {}, children: [], classList: { toggle() {} }, setAttribute(name, value) { this.attributes[name] = value; }, removeAttribute(name) { delete this.attributes[name]; }, appendChild(child) { this.children.push(child); }, addEventListener() {} });
    const el = (id) => (elements[id] ||= make(id));
    const context = vm.createContext({
        URLSearchParams, AbortController, Intl, Date: PageDate, setTimeout: (run) => timers.push(run), clearTimeout: (id) => { if (id) timers[id - 1] = null; }, uiIcon: () => '', uiPlaceUnder() {},
        escapeHtml: (text) => String(text), document: { getElementById: el, querySelectorAll: () => [], createElement: () => make('') },
        fetch: (url, { signal }) => new Promise((resolve, reject) => calls.push({ signal, url: decodeURIComponent(url.replace(/\+/g, ' ')), answer: (body, status = 200) => resolve({ ok: status < 400, status, json: async () => body }), fail: () => reject(new TypeError('Failed to fetch')) }))
    });
    vm.runInContext(`let currentAuditPage = 1, auditLogsPerPage = 50, currentSortDirection = 'desc';\n${script('audit.js')}`, context, { filename: 'audit.js' });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    return { calls, el, settle, run: (code) => vm.runInContext(code, context), tick: () => { const due = timers.splice(0, timers.length, ...timers.map(() => null)); due.forEach((fn) => fn && fn()); },
        body: () => el('audit-logs-body').innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(), info: () => el('audit-page-info').textContent, busy: () => el('audit-logs-body').attributes['aria-busy'] === 'true' };
}
const pageOf = (count, more = {}) => ({ success: true, logs: Array.from({ length: count }, (_, i) => ({ ...entry(500 - i, 'LOGIN'), created_at: '2026-11-03T01:00:00.000Z' })), total: 120, all: 15000, offset: 0, upTo: 15007, users: ['amy'], days: { '2026-11-03': 90 }, dayBefore: null, ...more });

test('the page asks for 50 entries, says how many there are in all, and turns the page inside the same list', async () => {
    const page = openPage();
    page.run('loadAuditLogs()');
    assert.deepEqual([page.body(), page.info()], ['Loading the audit log', 'Loading']);
    assert.equal(page.calls[0].url, '/api/admin/audit-logs?list=1&limit=50&offset=0&order=desc');
    page.calls[0].answer(pageOf(50)); await page.settle();
    assert.equal(page.info(), 'Showing 1 to 50 of 120 (15000 in total)');
    assert.match(page.body(), /3 November · 90 events/, 'the day counts all its entries, not the 50 of this page');
    page.run('nextAuditPage()');
    assert.equal(page.calls[1].url, '/api/admin/audit-logs?list=1&limit=50&offset=50&order=desc&upTo=15007');
    assert.deepEqual([page.info(), page.busy()], ['Loading', true]);
    page.calls[1].answer(pageOf(50, { offset: 50, dayBefore: '2026-11-03' })); await page.settle();
    assert.match(page.body(), /90 events, continued from the last page/);
    page.run('nextAuditPage()'); page.calls[2].answer(pageOf(20, { offset: 100 })); await page.settle();
    assert.deepEqual([page.info(), page.el('next-audit-btn').disabled, page.el('prev-audit-btn').disabled, page.busy()], ['Showing 101 to 120 of 120 (15000 in total)', true, false, false]);
    page.run('nextAuditPage()');
    assert.equal(page.calls.length, 3, 'no page after the last one');
});

test('from 1 January on a day of the year before carries its year, and the last day of December is yesterday', async () => {
    const page = openPage(at('2027-01-01T00:01:00').getTime()), answer = pageOf(3, { total: 3, all: 3, days: { '2027-01-01': 1, '2026-12-31': 1, '2026-11-03': 1 } });
    answer.logs[0].created_at = at('2027-01-01T00:00:30').toISOString(); answer.logs[1].created_at = at('2026-12-31T23:59:30').toISOString();
    page.run('loadAuditLogs()'); page.calls[0].answer(answer); await page.settle();
    assert.match(page.body(), /Today · Friday, 1 January · 1 event .* Yesterday · Thursday, 31 December 2026 · 1 event .* Tuesday, 3 November 2026 · 1 event /);
});

test('a filter asks the server once the typing stops, and until the answer the page never says that nothing matches', async () => {
    const page = openPage();
    page.run('loadAuditLogs()'); page.calls[0].answer(pageOf(50)); await page.settle();
    for (const word of ['s', 'si', 'signed in']) { page.el('audit-search-input').value = word; page.run('filterAuditLogs()'); }
    assert.deepEqual([page.calls.length, page.info(), page.busy(), page.el('next-audit-btn').disabled], [1, 'Loading', true, true]);
    page.el('filter-action').value = 'DOWNLOAD'; page.run("setAuditOrder('asc')");
    page.tick();
    assert.equal(page.calls.length, 2);
    assert.equal(page.calls[1].url, '/api/admin/audit-logs?list=1&limit=50&offset=0&order=asc&search=signed in&action=DOWNLOAD');
    page.el('filter-ip').value = '10.'; page.run('filterAuditLogs()');
    assert.deepEqual(page.calls.map(({ signal }) => signal.aborted), [true, true], 'the server need not search on for the filters before');
    page.calls[1].answer(pageOf(0, { total: 0 })); await page.settle();
    assert.deepEqual([page.info(), page.busy()], ['Loading', true], 'an answer to the filters before changes nothing');
    assert.doesNotMatch(page.body(), /No audit logs/);
    page.tick(); page.calls[2].answer(pageOf(0, { total: 0, days: {} })); await page.settle();
    assert.match(page.body(), /^No audit logs match these filters/);
    page.run('filterAuditLogs()'); page.tick(); page.calls[3].answer(pageOf(0, { total: 0, all: 0, days: {} })); await page.settle();
    assert.match(page.body(), /^No audit logs have been recorded yet/);
});

test('the filters that stand on the page are the ones that are asked for, also after a refresh', async () => {
    const page = openPage(), admin = page.el('filter-user');
    page.el('filter-action').value = 'LOGIN'; admin.value = 'amy'; page.el('audit-clear-filters').hidden = true; // as some browsers put them back
    Object.defineProperty(admin, 'innerHTML', { set() { this.value = ''; } }); // new choices: nothing is chosen
    page.run('loadAuditLogs()');
    assert.deepEqual([page.calls[0].url, page.el('audit-clear-filters').hidden], ['/api/admin/audit-logs?list=1&limit=50&offset=0&order=desc&action=LOGIN&user=amy', false]);
    page.calls[0].answer(pageOf(50)); await page.settle();
    assert.equal(admin.value, 'amy', 'still chosen');
    page.run('filterAuditLogs()'); page.run('loadAuditLogs()'); page.tick();
    assert.equal(page.calls.length, 2, 'Refresh asks at once, and the timer of the typing does not ask again');
});

test('a slow answer to an older question never takes the place of the newer one', async () => {
    const page = openPage();
    page.run('loadAuditLogs()'); page.run('loadAuditLogs()');
    page.calls[1].answer(pageOf(50, { total: 90 })); await page.settle();
    page.calls[0].answer({ success: false, error: 'late' }, 500); await page.settle();
    assert.equal(page.info(), 'Showing 1 to 50 of 90 (15000 in total)');
});

test('entries without a time stand under Unknown date with their number, not in 1970', async () => {
    const page = openPage(), answer = pageOf(3, { total: 3, all: 3, days: { '2026-11-03': 2, unknown: 1 } });
    answer.logs[2].created_at = null;
    page.run('loadAuditLogs()'); page.calls[0].answer(answer); await page.settle();
    assert.match(page.body(), /3 November · 2 events .* Unknown date · 1 event /);
    assert.doesNotMatch(page.body(), /1970/);
});

test('a page that could not be read says so and keeps the filters, and Try again asks for the same page', async () => {
    const page = openPage();
    page.run('loadAuditLogs()'); page.calls[0].answer(pageOf(50)); await page.settle();
    page.run('nextAuditPage()'); page.calls[1].answer({ success: false, error: 'The database did not give the audit log' }, 500); await page.settle();
    assert.match(page.body(), /^Could not load the audit log: The database did not give the audit log\. Try again/);
    assert.deepEqual([page.info(), page.busy(), page.el('next-audit-btn').disabled], ['Not loaded', false, true]);
    assert.match(page.el('audit-logs-body').innerHTML, /loadAuditPage\(2\)/);
    page.run('loadAuditPage(2)');
    assert.equal(page.body(), 'Loading the audit log');
    page.calls[2].fail(); await page.settle();
    assert.match(page.body(), /the server does not answer/);
    page.run('loadAuditPage(2)'); page.calls[3].answer(pageOf(0, { offset: 50, total: 30 })); await page.settle();
    assert.match(page.calls[4].url, /offset=0/, 'that page does not exist any more: the first one');
});
// <Jun Kai end>
