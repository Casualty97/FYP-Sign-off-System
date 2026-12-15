// Owner: Role 3, Jun Kai.
// Unit tests for the time window of the incident list that feeds the Maintenance timeline: the server lists the open
// incidents and those that closed since a given time (backend/features/aiops/incidents.js), and the page asks for the
// past 8 days (frontend/admin/js/incidents.js), so a busy week is drawn whole instead of only its newest 100 incidents.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const incidents = require('../../backend/features/aiops/incidents');

const js = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8');
// loaded inside the test, so a page without the window fails only that test
const loadPage = () => vm.runInContext(`${js('incidents.js')}\n({ INCIDENTS_LIST_LIMIT, incidentsListUrl });`,
    vm.createContext({ document: { addEventListener() {} }, window: {}, console }));
const lanes = vm.runInThisContext(`${js('maintenanceLanes.js')}\nmaintenanceLanes;`, { filename: 'maintenanceLanes.js' });

const HOUR = 3600000;
const NOW = Date.parse('2026-12-16T12:00:00Z');
const iso = (t) => new Date(t).toISOString();
// a CPU spike incident that opened at a and closed an hour later (still open when closed is false)
const spike = (a, closed = true) => ({
    fingerprint: `spike:cpu:${a}`, detector: 'spike', kind: 'cpu', subject: 'cpu', severity: 'warn', title: 'CPU far above the last 24 hours',
    status: closed ? 'resolved' : 'open', opened_at: iso(a), last_seen_at: iso(a + HOUR), resolved_at: closed ? iso(a + HOUR) : null
});
const endOf = (inc, now) => (inc.resolved_at ? Date.parse(inc.resolved_at) : now);

test('a list with since keeps every open incident and drops only the ones that closed before it', async () => {
    const store = incidents.memoryStore();
    const since = NOW - 8 * 24 * HOUR;
    await store.insert(spike(NOW - 30 * 24 * HOUR, false)); // opened a month ago and still open
    await store.insert(spike(NOW - 20 * 24 * HOUR)); // closed long before the window
    await store.insert(spike(since - 2 * HOUR)); // opened before the window, closed an hour before it
    await store.insert(spike(since - 30 * 60000)); // opened before the window, closed inside it
    await store.insert(spike(NOW - HOUR));
    const all = await store.list({ status: 'all', limit: 500, since });
    assert.deepEqual(all.map((i) => i.opened_at), [iso(NOW - 30 * 24 * HOUR), iso(NOW - HOUR), iso(since - 30 * 60000)],
        'the open one first, then the closed ones of the window, newest first');
    const resolved = await store.list({ status: 'resolved', limit: 500, since: iso(since) });
    assert.equal(resolved.length, 2, 'since works for the closed list too, also as an ISO time');
    assert.equal((await store.list({ status: 'all', limit: 500 })).length, 5, 'without since nothing is dropped');
    assert.equal((await store.list({ status: 'all', limit: 500, since: 'not a time' })).length, 5, 'a since that cannot be read is no window');
});

test('the SQL store asks the database for the window and keeps the old query without it', async () => {
    const calls = [];
    const db = { all(sql, params, cb) { calls.push({ sql, params }); cb(null, []); } };
    const store = incidents.sqlStore(db);
    const since = NOW - 8 * 24 * HOUR;
    await store.list({ status: 'all', limit: 500, since });
    const closed = calls.find((c) => c.sql.includes("status = 'resolved'"));
    assert.ok(closed.sql.includes('resolved_at >= ?'), 'the closed incidents are cut by time in SQL');
    assert.ok(closed.params[0] instanceof Date && closed.params[0].getTime() === since, 'the window start goes in as a Date');
    assert.equal(closed.params[1], 500);
    const open = calls.find((c) => c.sql.includes("status IN ('open', 'acknowledged')"));
    assert.ok(!open.sql.includes('resolved_at >='), 'the open incidents are never cut by time');
    calls.length = 0;
    await store.list({ status: 'resolved', limit: 20 });
    assert.ok(!calls[0].sql.includes('resolved_at >='), 'no window without since');
    assert.deepEqual(calls[0].params, [20]);
});

test('the page asks for the past 8 days, and 150 incidents of a busy week all reach the CPU lane', async () => {
    const page = loadPage();
    const url = new URL(page.incidentsListUrl(NOW), 'https://kiosk.test');
    assert.equal(url.pathname, '/api/admin/aiops/incidents');
    assert.equal(url.searchParams.get('status'), 'all');
    assert.equal(Date.parse(url.searchParams.get('since')), NOW - 8 * 24 * HOUR, 'the window covers the 7 days drawn and the block edge before them');
    assert.equal(Number(url.searchParams.get('limit')), page.INCIDENTS_LIST_LIMIT);
    assert.equal(page.INCIDENTS_LIST_LIMIT, incidents.LIST_MAX, 'the page asks for the most the server gives');

    // 150 spikes an hour apart over the past week, the oldest in the first hours of the timeline
    const store = incidents.memoryStore();
    for (let i = 0; i < 150; i++) await store.insert(spike(NOW - (i + 2) * HOUR));
    const list = await store.list({ status: 'all', limit: url.searchParams.get('limit'), since: url.searchParams.get('since') });
    assert.equal(list.length, 150, 'the list is not cut at 100');
    const from = NOW - 7 * 24 * HOUR;
    const bands = lanes.marks(list, 'cpu', from, NOW, endOf);
    assert.equal(bands.length, 150, 'every incident of the week is marked on the lane');
    assert.equal(bands[0].inc.opened_at, iso(NOW - 151 * HOUR), 'the oldest incident is drawn too');
});
// <Jun Kai end>
