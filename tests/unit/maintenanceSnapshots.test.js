// Owner: Role 3, Jun Kai.
// Unit tests for the snapshots the playback reads (backend/features/maintenance/snapshots.js), the reasons saved with
// each visitor path check (checksLog.detailOf and insert) and the snapshot hook of the health recorder.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { rowOf, tabletsOf, wallsOf, openOf, cleanReason, MAX_TABLETS } = require('../../backend/features/maintenance/snapshots');
const { rowOf: checkRow, detailOf, insert } = require('../../backend/features/maintenance/checksLog');
const { createRecorder } = require('../../backend/features/aiops/healthRecorder');

const AT = '2026-12-14T13:00:00.000Z';
const tabletCheck = (devices) => ({ key: 'tablets', status: 'ok', detail: { onlineWindowSeconds: 120, devices } });
const device = (extra) => ({
    device_id: 'abc-123', label: 'Front desk', page: '/feedback/', user_agent: 'Mozilla/5.0 (iPad)', ip: '10.0.0.9',
    first_seen: '2026-12-01T00:00:00.000Z', last_seen: '2026-12-14T12:59:30.000Z', battery_level: 81, charging: 1,
    seconds_ago: 30, name: 'Front desk', online: true, ...extra
});

test('a tablet keeps only its name, whether staff gave it that name, online, last heartbeat and battery: no id, address, browser or page', () => {
    const { online, known, list } = tabletsOf(tabletCheck([device(), device({ name: null, label: null, online: false, charging: 0 })]));
    assert.equal(online, 1);
    assert.equal(known, 2);
    assert.deepEqual(list[0], { name: 'Front desk', named: true, online: true, lastSeen: '2026-12-14T12:59:30.000Z', battery: 81, charging: true });
    assert.equal(list[1].name, 'Tablet 2');
    assert.deepEqual(tabletsOf(tabletCheck([device({ name: null })])).list.map((t) => [t.name, t.named]), [['Front desk', false]], 'a label of its own is no name');
    assert.equal(list[1].charging, false);
    const saved = JSON.stringify(list);
    for (const secret of ['abc-123', '10.0.0.9', 'Mozilla', '/feedback/']) assert.ok(!saved.includes(secret), secret);
});

test('the list stops at MAX_TABLETS and long names are cut, but the counts are of every tablet', () => {
    const many = Array.from({ length: 30 }, (_, i) => device({ name: 'A very long tablet name '.repeat(5) + i, online: i % 2 === 0 }));
    const { online, known, list } = tabletsOf(tabletCheck(many));
    assert.equal(list.length, MAX_TABLETS);
    assert.equal(known, 30);
    assert.equal(online, 15);
    assert.ok(list.every((t) => t.name.length <= 60));
});

test('online tablets are kept first, so one late in the name order is never cut from the list', () => {
    const many = Array.from({ length: 25 }, (_, i) => device({ name: 'Tablet ' + String(i).padStart(2, '0'), online: i === 23 }));
    const { list } = tabletsOf(tabletCheck(many));
    assert.equal(list[0].name, 'Tablet 23');
    assert.equal(list[0].online, true);
    assert.equal(list[1].name, 'Tablet 00');
});

test('a battery that was never reported stays unknown, not 0, and a reported 0 stays 0', () => {
    const { list } = tabletsOf(tabletCheck([device({ battery_level: null, charging: null }), device({ battery_level: 0 }), device({ battery_level: 140 })]));
    assert.equal(list[0].battery, null);
    assert.equal(list[0].charging, null);
    assert.equal(list[1].battery, 0);
    assert.equal(list[2].battery, 100);
});

test('tablets that could not be read save NULL, while no tablets at all save 0 of 0', () => {
    assert.equal(tabletsOf(undefined), null);
    assert.equal(tabletsOf({ key: 'tablets', status: 'unknown', detail: { error: 'ER_NO_SUCH_TABLE' } }), null);
    const none = rowOf({ at: AT, results: [tabletCheck([])] });
    assert.deepEqual(none.slice(1, 4), [0, 0, '[]']);
    const unread = rowOf({ at: AT, results: [] });
    assert.deepEqual(unread.slice(1, 4), [null, null, null]);
});

test('wall screens: a kind never seen is null, rows that could not be read are NULL', () => {
    assert.equal(wallsOf(null), null);
    assert.deepEqual(wallsOf([]), { '2d': null, '3d': null });
    assert.deepEqual(wallsOf([{ kind: '3d', watching_since: new Date('2026-12-14T10:00:00Z'), last_load_at: null }, { kind: 'x' }]),
        { '2d': null, '3d': { watching_since: '2026-12-14T10:00:00.000Z', last_load_at: null } });
});

test('meant to be open: open, closed by a policy, closed by an admin, or unknown', () => {
    assert.deepEqual(openOf({ open: true }), { open: 1, by: null, opensAt: null });
    const policy = openOf({ open: false, closedBy: 'Weekday hours', opensAt: '2026-12-15T00:30:00.000Z' });
    assert.equal(policy.by, 'Weekday hours');
    assert.equal(policy.opensAt.toISOString(), '2026-12-15T00:30:00.000Z');
    assert.deepEqual(openOf({ open: false, byAdmin: true, opensAt: null }), { open: 0, by: 'admin', opensAt: null });
    assert.equal(openOf({ open: false, opensAt: 'not a time' }).opensAt, null);
    assert.equal(openOf(null), null);
    assert.equal(openOf({}), null);
});

test('one round becomes one row in the order of the insert, with an unknown display saved as NULL', () => {
    const row = rowOf({ at: AT, results: [tabletCheck([device()])] }, { open: { open: 0, by: 'admin', opensAt: null }, walls: { '2d': null, '3d': null }, display: '3d' });
    assert.equal(row.length, 10);
    assert.equal(row[0].toISOString(), AT);
    assert.equal(row[4], 0);
    assert.equal(row[5], 'admin');
    assert.equal(row[6], null);
    assert.equal(row[7], '3d');
    assert.equal(row[8], '{"2d":null,"3d":null}');
    assert.equal(row[9], null, 'no alarm state given saves NULL');
    assert.equal(rowOf({ at: AT, results: [] }, { display: 'bad' })[7], null);
});

test('a reason never keeps a mail address or a database login, and is cut to its limit', () => {
    assert.equal(cleanReason('Not ready: Invalid login for kiosk.mail@gmail.com'), 'Not ready: Invalid login for (address)');
    assert.equal(cleanReason("The database did not answer: Access denied for user 'kiosk'@'localhost' (using password: YES)"),
        'The database did not answer: Access denied for user (address) (using password: YES)');
    assert.equal(cleanReason('No answer: getaddrinfo ENOTFOUND smtp.example.com'), 'No answer: getaddrinfo ENOTFOUND smtp.example.com');
    assert.equal(cleanReason('x'.repeat(500)).length, 120);
    assert.equal(cleanReason(null), '');
});

test('each step is saved with its time and its masked reason; a run with no steps saves NULL', () => {
    const detail = JSON.parse(detailOf({ steps: [
        { key: 'db', state: 'down', ms: 12.6, summary: "Access denied for user 'root'@'127.0.0.1'", detail: { big: 'x' } },
        { key: 'mail', state: 'warn', ms: null, summary: 'Not ready: Cannot log in to the mail server' }
    ] }));
    assert.deepEqual(detail, [
        { key: 'db', state: 'down', ms: 13, summary: 'Access denied for user (address)' },
        { key: 'mail', state: 'warn', ms: null, summary: 'Not ready: Cannot log in to the mail server' }
    ]);
    assert.equal(detailOf({ steps: [] }), null);
});

test('the save step keeps when its test sign off ran, also when it reused an earlier pass', () => {
    const at = '2026-12-14T15:30:00.000Z';
    const detail = JSON.parse(detailOf({ steps: [
        { key: 'save', state: 'ok', ms: null, summary: 'A test sign off was saved and undone at 23:30', detail: { reused: true, testedAt: at } },
        { key: 'db', state: 'ok', ms: 3, summary: 'Answered', detail: { testedAt: 'not a time' } }
    ] }));
    assert.equal(detail[0].testedAt, at);
    assert.equal('testedAt' in detail[1], false, 'a time that cannot be read is left out');
});

test('a database without the step_detail column still saves the check, without its reasons', async () => {
    const sent = [];
    const exec = async (sql, params) => {
        sent.push({ sql, params });
        if (sql.includes('step_detail')) throw Object.assign(new Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' });
    };
    const run = { at: AT, state: 'ok', steps: [{ key: 'db', state: 'ok', ms: 3, summary: 'fine' }] };
    await insert([...checkRow(run), detailOf(run)], exec);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1].params, [...checkRow(run), ...checkRow(run)], 'the four values, and once more to look whether the check is there already');
    assert.ok(!sent[1].sql.includes('step_detail'));
});

test('any other insert error is not hidden by the fallback', async () => {
    const exec = async () => { throw Object.assign(new Error('gone'), { code: 'ECONNREFUSED' }); };
    await assert.rejects(insert([...checkRow({ at: AT, steps: [] }), null], exec), { code: 'ECONNREFUSED' });
});

// the recorder with fakes: one round of two checks, every SQL statement recorded
function recorderWith(onRound) {
    const sql = [];
    const checks = { async runAll() { return { checkedAt: AT, checks: [{ key: 'database', status: 'ok', summary: 'ok', latencyMs: 5 }, tabletCheck([])] }; } };
    const db = { run(text, params, callback) { sql.push(text); callback(null); } };
    return { sql, recorder: createRecorder({ checks: () => checks, db: () => db, now: () => Date.parse(AT), onRound }) };
}

test('the recorder hands each stored round to the snapshot, with the tablet detail kept', async () => {
    let seen = null;
    const { recorder } = recorderWith((entry) => { seen = entry; });
    const entry = await recorder.runNow();
    assert.equal(seen, entry);
    assert.ok(seen.results.find((r) => r.key === 'tablets').detail.devices);
});

test('a snapshot that throws costs the round nothing: it is stored, pruned and returned', async () => {
    const { sql, recorder } = recorderWith(() => { throw new Error('snapshot broke'); });
    const original = { warn: console.warn, debug: console.debug };
    console.warn = () => {};
    console.debug = () => {};
    try {
        const entry = await recorder.runNow();
        assert.ok(entry && entry.results.length === 2);
        assert.ok(sql.some((s) => s.startsWith('INSERT INTO health_check_results')));
        assert.ok(sql.some((s) => s.startsWith('DELETE FROM health_check_results')));
        assert.equal(recorder.getStatus().runCount, 1);
    } finally {
        Object.assign(console, original);
    }
});
test('each snapshot saves whether a failed path check could open an incident, and nothing else there', () => {
    for (const alarms of ['on', 'detection-off', 'detector-off']) assert.equal(rowOf({ at: AT, results: [] }, { alarms })[9], alarms);
    for (const alarms of ['off', 'unknown', '', 1, null]) assert.equal(rowOf({ at: AT, results: [] }, { alarms })[9], null, String(alarms));
});

// save() with a fake database and a fake runner, so the alarm state of the live page is what is saved
async function saveWith({ failAlarms = false, otherError = null, alarms = 'detector-off' } = {}) {
    const dbPath = require.resolve('../../backend/core/db');
    const runnerPath = require.resolve('../../backend/features/maintenance/runner');
    const had = { db: require.cache[dbPath], runner: require.cache[runnerPath] };
    const inserts = [];
    const db = {
        all: (sql, params, cb) => (typeof params === 'function' ? params : cb)(null, []),
        run: (sql, params, cb) => {
            if (!sql.startsWith('INSERT')) return cb(null);
            inserts.push({ sql, params });
            if (otherError) return cb(Object.assign(new Error('gone'), { code: otherError }));
            if (failAlarms && sql.includes('alarms')) return cb(Object.assign(new Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }));
            return cb(null);
        }
    };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: db };
    require.cache[runnerPath] = { id: runnerPath, filename: runnerPath, loaded: true, exports: { alarms: () => alarms } };
    const original = { warn: console.warn, debug: console.debug };
    console.warn = () => {};
    console.debug = () => {};
    try {
        const ok = await require('../../backend/features/maintenance/snapshots').save({ at: AT, results: [] }, { now: () => 0 });
        return { ok, inserts };
    } finally {
        Object.assign(console, original);
        if (had.db) require.cache[dbPath] = had.db; else delete require.cache[dbPath];
        if (had.runner) require.cache[runnerPath] = had.runner; else delete require.cache[runnerPath];
    }
}

test('a snapshot saves the alarm state the live page shows (runner.js alarms())', async () => {
    const { ok, inserts } = await saveWith();
    assert.equal(ok, true);
    assert.equal(inserts.length, 1);
    assert.ok(inserts[0].sql.includes('alarms'));
    assert.equal(inserts[0].params.length, 10);
    assert.equal(inserts[0].params[9], 'detector-off');
});

test('a database without migration 022 still saves the snapshot, without the alarm state', async () => {
    const { ok, inserts } = await saveWith({ failAlarms: true });
    assert.equal(ok, true);
    assert.equal(inserts.length, 2);
    assert.ok(!inserts[1].sql.includes('alarms'));
    assert.equal(inserts[1].params.length, 9);
    assert.deepEqual(inserts[1].params, inserts[0].params.slice(0, 9));
});

test('any other snapshot insert error is not retried without the alarm state', async () => {
    const { ok, inserts } = await saveWith({ otherError: 'ECONNREFUSED' });
    assert.equal(ok, false);
    assert.equal(inserts.length, 1);
});

// <Jun Kai end>
