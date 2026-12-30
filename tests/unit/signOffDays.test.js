// Owner: Role 3, Jun Kai.
// Unit tests for the sign offs per day behind the numbers and curves of the Dashboard (backend/features/admin/signOffDays.js):
// a sign off counts on its day in Singapore, also after its feedback was archived or deleted. The real routes run on a
// stand in pool that holds sign offs and answers the two questions of the file. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const Module = require('module');

let signOffs = [], deleted = [], asked = [], sent = [], closedSoFar = false, fail = () => null, hangs = false; // sign offs: { at, comment, archive_status, is_active }
const dayOf = (at) => new Date(at.getTime() + 8 * 3600000).toISOString().slice(0, 10);
const groups = (rows) => [...rows.reduce((map, r) => map.set(r.day, [...(map.get(r.day) || []), r]), new Map())];
const pool = { on() {}, getConnection() {}, promise: () => ({ query: async (sql, params) => {
    asked.push(sql); sent = params;
    const code = fail(sql);
    if (code) throw Object.assign(new Error('stand in'), { code });
    if (!/GROUP BY/.test(sql)) { // yesterday up to this time of day
        if (hangs) return new Promise(() => {});
        const [from, to, day] = params, n = signOffs.filter((r) => (r.is_active !== 0 || !/is_active = 1/.test(sql)) && r.at >= from && r.at < to).length;
        return [[/deleted_record_counts/.test(sql) ? { n, gone: String(deleted.filter((r) => r.day === day && (r.kind === 'feedback' || !/kind = 'feedback'/.test(sql))).reduce((sum, r) => sum + r.n, 0)) } : { n }]];
    }
    const [from, to, first, last] = params;
    const live = signOffs.filter((r) => r.is_active !== 0 && (!/archive_status/.test(sql) || r.archive_status !== 'archived') && r.at >= from && r.at < to).map((r) => ({ ...r, day: dayOf(r.at) }));
    const gone = /deleted_record_counts/.test(sql) ? deleted.filter((r) => r.day >= first && r.day <= last) : [];
    return [[...groups(live).map(([day, rows]) => ({ day, feedback: rows.length, pledges: String(rows.filter((r) => (r.comment || '').trim()).length) })),
        ...groups(gone).map(([day, rows]) => ({ day, ...Object.fromEntries(['feedback', 'pledge'].map((kind) => [kind === 'pledge' ? 'pledges' : kind, String(rows.filter((r) => r.kind === kind).reduce((n, r) => n + r.n, 0))])) }))]];
} }) };
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'mysql2' ? { createPool: () => pool } : load.call(this, request, ...rest); };
const FILE = path.resolve(__dirname, '../../backend/features/admin/routes.js');
const signOffDays = require('../../backend/features/admin/signOffDays');
Module._load = load;
const source = fs.readFileSync(FILE, 'utf8').replace(/\r\n/g, '\n');
const routes = {};
for (const part of [source.slice(source.indexOf('const sayNotRead ='), source.indexOf('\n// Staff-facing sustainability')), source.slice(source.indexOf("\nrouter.get('/visitor-trends'"), source.indexOf('\n// Database test endpoint'))]) {
    new Function('router', 'auth', 'require', 'signOffDays', 'kioskOpenState', 'sayNotRead', part.replace('const signOffDays = ', '').replace('const sayNotRead = ', 'sayNotRead = '))(
        { get: (url, ...handlers) => { routes[url] = handlers.at(-1); } }, {}, () => signOffDays, signOffDays, { notOpenedYet: () => closedSoFar }, (res) => res.status(500).json({ success: false }));
}
const ask = (url, query = {}) => new Promise((resolve) => {
    const res = { code: 200, status(code) { res.code = code; return res; }, json: (body) => resolve({ status: res.code, body }) };
    routes[url]({ query }, res);
});
const at = (text) => new Date(text + '+08:00');
const many = (n, text, more) => Array.from({ length: n }, () => ({ at: at(text), comment: 'I will walk', ...more }));

test.beforeEach((t) => {
    t.mock.timers.enable({ apis: ['Date'], now: at('2026-12-26T01:30:00').getTime() }); // Saturday in Singapore, still Friday in UTC
    signOffs = []; deleted = []; asked = []; fail = () => null;
});

test('one question reads what is there and what was deleted, by the days of Singapore', async () => {
    await signOffDays.lastDays(7);
    const [live, gone, ...more] = asked[0].replace(/\s+/g, ' ').split(' UNION ALL '); // ALL: two equal days are two rows
    assert.equal(more.length, 0);
    assert.equal(live, "SELECT DATE_FORMAT(CONVERT_TZ(created_at, '+00:00', '+08:00'), '%Y-%m-%d') AS day, COUNT(*) AS feedback, SUM(comment IS NOT NULL AND TRIM(comment) != '') AS pledges FROM feedback WHERE is_active = 1 AND created_at >= ? AND created_at < ? GROUP BY day");
    assert.equal(gone, "SELECT DATE_FORMAT(record_day, '%Y-%m-%d') AS day, SUM(IF(kind = 'feedback', record_count, 0)) AS feedback, SUM(IF(kind = 'pledge', record_count, 0)) AS pledges FROM deleted_record_counts WHERE kind IN ('feedback', 'pledge') AND record_day >= ? AND record_day <= ? GROUP BY day");
    assert.deepEqual(sent, [at('2026-12-20T00:00:00'), at('2026-12-27T00:00:00'), '2026-12-20', '2026-12-26']);
});

test('the words of a day are the same in every time zone', () => {
    const zone = process.env.TZ;
    try { for (const other of ['America/Los_Angeles', 'Pacific/Kiritimati', 'UTC']) { process.env.TZ = other; assert.equal(signOffDays.label('2026-12-26'), 'Sat\nDec 26', other); } } finally { process.env.TZ = zone || 'UTC'; }
});

test('archived feedback still counts on its day, in the curve of the year too', async () => {
    signOffs = many(30, '2026-08-12T10:00:00');
    const summer = async () => (await ask('/visitor-trends', { range: 'year' })).body.data.feedbackData.reduce((sum, n) => sum + n, 0);
    assert.equal(await summer(), 30);
    signOffs = many(30, '2026-08-12T10:00:00', { archive_status: 'archived' });
    assert.equal(await summer(), 30, 'archived');
    signOffs = []; deleted = [{ day: '2026-08-12', kind: 'feedback', n: 30 }, { day: '2026-08-12', kind: 'leaf', n: 30 }, { day: '2026-08-12', kind: 'visitor', n: 30 }];
    assert.equal(await summer(), 30, 'deleted for good');
});

test('the days are days in Singapore, from midnight to midnight, and the newest one is today', async () => {
    signOffs = [...many(1, '2026-12-19T23:59:59'), ...many(2, '2026-12-20T00:00:00'), ...many(4, '2026-12-25T23:59:59'), ...many(8, '2026-12-26T00:00:00')];
    const { labels, feedbackData } = (await ask('/visitor-trends')).body.data;
    assert.deepEqual(feedbackData, [2, 0, 0, 0, 0, 4, 8]);
    assert.deepEqual([labels[0], labels.at(-1)], ['Sun\nDec 20', 'Sat\nDec 26']);
    for (const [range, days] of [['month', 30], ['year', 365], ['constructor', 7], [['year', 'month'], 7]]) assert.equal((await ask('/visitor-trends', { range })).body.data.labels.length, days);
});

test('today, this week from Monday on and this month, each with what was archived or deleted', async () => {
    signOffs = [...many(1, '2026-11-30T23:00:00'), ...many(2, '2026-12-01T00:00:00'), ...many(4, '2026-12-20T23:59:59', { archive_status: 'archived' }), ...many(8, '2026-12-21T00:00:00'), ...many(16, '2026-12-26T01:00:00'), ...many(500, '2026-12-26T01:00:00', { is_active: 0 })];
    deleted = [{ day: '2026-12-26', kind: 'feedback', n: 32 }];
    const { stats } = (await ask('/dashboard')).body;
    assert.deepEqual([stats.feedbackToday, stats.feedbackThisWeek, stats.feedbackThisMonth], [48, 56, 62]);
    const of = async (now) => { const { today, week, month } = await signOffDays.totals(at(now).getTime()); return [today, week, month]; };
    assert.deepEqual([await of('2026-12-21T00:00:00'), await of('2026-12-20T23:59:59'), await of('2026-12-31T12:00:00')], [[8, 8, 14], [4, 4, 6], [0, 0, 62]], 'a Monday, a Sunday and the 31st');
});

test('yesterday is counted up to this time of day, from midnight in Singapore, beside the numbers there were', async () => {
    signOffs = [...many(1, '2026-12-24T23:59:59'), ...many(2, '2026-12-25T00:00:00'), ...many(4, '2026-12-25T01:29:59', { archive_status: 'archived' }), ...many(8, '2026-12-25T01:30:00'), ...many(16, '2026-12-25T23:00:00'), ...many(32, '2026-12-26T00:10:00'), ...many(64, '2026-12-25T01:00:00', { is_active: 0 })];
    const stats = async () => (await ask('/dashboard')).body.stats;
    assert.deepEqual(await stats(), { feedbackToday: 32, feedbackThisWeek: 63, feedbackThisMonth: 63, feedbackSubmissions: 63, timezone: 'Asia/Singapore (UTC+8)', feedbackYesterday: 30, feedbackYesterdayByNow: 6, kioskNotOpenedYet: false });
    // the first minute after midnight, and the first of a month
    const of = async (now) => { const { yesterday, yesterdayByNow } = await signOffDays.totals(at(now).getTime()); return [yesterday, yesterdayByNow]; };
    assert.deepEqual([await of('2026-12-26T00:00:00'), await of('2026-12-26T00:01:00'), await of('2026-12-27T00:30:00'), await of('2027-01-01T12:00:00')], [[30, 0], [30, 2], [32, 32], [0, 0]]);
});

test('yesterday up to this time is not known when feedback of yesterday was deleted, or when that question fails: the other numbers stay', async (t) => {
    t.mock.method(console, 'error', () => {});
    signOffs = [...many(3, '2026-12-25T01:00:00'), ...many(5, '2026-12-26T01:00:00')];
    const now = async () => { const { status, body } = await ask('/dashboard'); return [status, body.stats.feedbackToday, body.stats.feedbackYesterdayByNow]; };
    assert.deepEqual(await now(), [200, 5, 3]);
    deleted = [{ day: '2026-12-24', kind: 'feedback', n: 1 }, { day: '2026-12-26', kind: 'feedback', n: 1 }, { day: '2026-12-25', kind: 'pledge', n: 1 }];
    assert.deepEqual(await now(), [200, 6, 3], 'another day, or a pledge');
    deleted = [{ day: '2026-12-25', kind: 'feedback', n: 1 }];
    assert.deepEqual(await now(), [200, 5, null]);
    deleted = [];
    fail = (sql) => !/GROUP BY/.test(sql) && 'ETIMEDOUT';
    assert.deepEqual(await now(), [200, 5, null]);
    fail = (sql) => /deleted_record_counts/.test(sql) && 'ER_NO_SUCH_TABLE';
    assert.deepEqual(await now(), [200, 5, 3], 'before migration 005 nothing was deleted');
});

test('a count of yesterday that takes too long does not hold up the numbers of today', async (t) => {
    const waiting = () => process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length, before = waiting();
    signOffs = many(5, '2026-12-26T01:00:00');
    hangs = true;
    t.after(() => { hangs = false; });
    const { today, yesterdayByNow } = await signOffDays.totals(undefined, 20);
    assert.deepEqual([today, yesterdayByNow], [5, null], 'no comparison, like for any other count that is not known');
    hangs = false;
    assert.deepEqual([(await signOffDays.totals(undefined, 60000)).yesterdayByNow, waiting()], [0, before], 'no timer stays behind a count that came');
});

test('the leaves and pledges of the last days count the same way', async () => {
    signOffs = [...many(3, '2026-12-24T12:00:00', { archive_status: 'archived' }), ...many(1, '2026-12-24T12:00:00', { comment: '  ' }), ...many(2, '2026-12-26T01:00:00')];
    deleted = [{ day: '2026-12-24', kind: 'feedback', n: 5 }, { day: '2026-12-24', kind: 'pledge', n: 4 }];
    const { data } = (await ask('/leaf-pledge-trends', { days: '3' })).body;
    assert.deepEqual([data.dates, data.leafData, data.pledgeData, data.totalLeaves, data.totalPledges], [['2026-12-24', '2026-12-25', '2026-12-26'], [9, 0, 2], [7, 0, 2], 11, 9]);
    for (const [days, n] of [['6', 6], ['x', 6], ['0', 6], ['2.5', 2], ['-4', 1], ['400', 30]]) assert.equal((await ask('/leaf-pledge-trends', { days })).body.data.labels.length, n, days);
});

test('a question that fails is an error with one line in the log, never days of 0', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    for (const code of ['ETIMEDOUT', 'ER_LOCK_WAIT_TIMEOUT']) for (const url of ['/dashboard', '/visitor-trends', '/leaf-pledge-trends']) {
        fail = () => code; log.mock.resetCalls();
        const { status, body } = await ask(url);
        assert.deepEqual([status, body.success, 'data' in body, log.mock.callCount()], [500, false, false, 1], url + ' ' + code);
    }
    fail = (sql) => /deleted_record_counts/.test(sql) && 'ER_LOCK_WAIT_TIMEOUT'; // the deleted ones could not be counted: the days would be too low
    assert.equal((await ask('/dashboard')).status, 500);
    // before migration 005 no record can be deleted: the days are whole without that table
    signOffs = many(3, '2026-12-26T01:00:00'); asked = [];
    fail = (sql) => /deleted_record_counts/.test(sql) && 'ER_NO_SUCH_TABLE';
    assert.deepEqual([(await ask('/dashboard')).body.stats.feedbackToday, asked.length], [3, 4]); // each of the two questions once with the table and once without
});
// <Jun Kai end>
