// Owner: Role 3, Jun Kai.
// Unit tests for the heartbeat of the tablets (POST /api/health/heartbeat, backend/features/health/publicRoutes.js): nobody
// signs in for it, so a request can hold any value. Through the real route, without a database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { create, request } = require('./helpers/kioskRoutes');

for (const name of ['log', 'warn', 'error', 'debug']) console[name] = () => {};

const kiosk = create();
kiosk.app.use('/api/health', require('../../backend/features/health/publicRoutes'));
test.after(() => kiosk.remove());

const beat = async (body) => {
    kiosk.queries.length = 0;
    const answer = await request(kiosk, 'POST', '/api/health/heartbeat', { body });
    const saved = kiosk.queries.find((q) => /^INSERT INTO device_heartbeats/.test(q.sql));
    return [answer.status, answer.body ?? answer.text, saved ? saved.params.slice(0, 3) : null];
};

test('a value that is not text counts as not given, also one that cannot be turned into text', async () => {
    const refused = [400, { success: false, error: 'deviceId must be 6 to 64 letters, digits, - or _' }, null];
    for (const value of [{ toString: 1 }, { toString: 1, valueOf: 1 }, [{ toString: 1 }], {}, ['dev-abc123'], [], 1234567, true, null]) {
        assert.deepEqual(await beat({ deviceId: value, page: 'feedback' }), refused, JSON.stringify(value));
        assert.deepEqual(await beat({ deviceId: 'dev-abc123', page: value, label: value }), [200, { success: true }, ['dev-abc123', null, null]], JSON.stringify(value));
    }
    for (const body of [[], [{ toString: 1 }], {}]) assert.deepEqual(await beat(body), refused, JSON.stringify(body));
});

test('what the kiosk page sends is saved as before', async () => {
    assert.deepEqual(await beat({ deviceId: ' dev-abc123 ', page: 'feedback', batteryLevel: 80, charging: false }), [200, { success: true }, ['dev-abc123', null, 'feedback']]);
    assert.deepEqual(await beat({ deviceId: 'dev-abc123', page: 'x'.repeat(60), label: 'y'.repeat(100) }), [200, { success: true }, ['dev-abc123', 'y'.repeat(80), 'x'.repeat(40)]]);
});

// ---- visitors' phones report here too: the tablets must stay in the list, and get into it
const fs = require('fs');
const paths = require('../../backend/core/paths');
const nameThem = (names) => fs.writeFileSync(paths.dataFile('tablet-names.json'), JSON.stringify({ names }));
const device = (id, secondsAgo) => ({ device_id: id, seconds_ago: secondsAgo });
const phones = (n, secondsAgo) => Array.from({ length: n }, (_, i) => device(`phone-${i}`, secondsAgo));
async function card(names, rows) {
    nameThem(names);
    kiosk.answer = (sql) => (/FROM device_heartbeats/.test(sql) ? rows.slice(0, Number(/LIMIT (\d+)/.exec(sql)[1])) : null);
    try {
        const { status, summary, detail } = await require('../../backend/features/health/checks').checkTablets();
        return [status, summary, detail.devices.length, detail.devices.filter((d) => d.name).map((d) => d.name).join()];
    } finally { kiosk.answer = null; }
}
const TWO = { 'tablet-01': 'Tablet 1', 'tablet-02': 'Tablet 2' };
const both = (secondsAgo) => [device('tablet-01', secondsAgo), device('tablet-02', secondsAgo)];

test('the Tablets card is judged by the named tablets, and phones of visitors do not push them off the list', async () => {
    const DAY = 86400;
    assert.deepEqual(await card(TWO, both(20)), ['ok', '2 of 2 named tablets online', 2, 'Tablet 1,Tablet 2']);
    assert.deepEqual(await card(TWO, [device('tablet-02', 20), device('tablet-01', DAY)]), ['ok', '1 of 2 named tablets online', 2, 'Tablet 1,Tablet 2']);
    assert.deepEqual(await card(TWO, [...phones(1, 30), ...both(DAY)]), ['warn', 'None of the 2 named tablets reported in the last 3 minutes, and 1 other device online', 3, 'Tablet 1,Tablet 2']);
    assert.deepEqual(await card(TWO, [...phones(150, 30), ...both(DAY)]), ['warn', 'None of the 2 named tablets reported in the last 3 minutes, and 150 other devices online', 50, 'Tablet 1,Tablet 2']);
    assert.deepEqual(await card({ 'tablet-01': 'Entrance' }, [device('tablet-01', DAY)]), ['warn', 'The named tablet has not reported in the last 3 minutes', 1, 'Entrance']);
    assert.deepEqual(await card({ 'tablet-01': 'Entrance' }, [device('tablet-01', 5), ...phones(2, 9)]), ['ok', '1 of 1 named tablet online, and 2 other devices online', 3, 'Entrance']);
});

test('without a named tablet the Tablets card counts every device, as before', async () => {
    assert.deepEqual(await card({}, []), ['unknown', 'No tablet has reported yet', 0, '']);
    assert.deepEqual(await card({}, [...phones(2, 30), device('phone-old', 9000)]), ['ok', '2 online of 3 known', 3, '']);
    assert.deepEqual(await card({}, phones(120, 30)), ['ok', '120 online of 120 known', 50, '']);
    assert.deepEqual(await card({}, phones(4, 9000)), ['warn', 'None of the 4 known tablets reported in the last 3 minutes', 4, '']);
});

test('a full list makes room for a new device, and never by removing a tablet with a name', async () => {
    const full = async (names, left) => {
        nameThem(names);
        let removed = null;
        kiosk.answer = (sql, params) => {
            if (/COUNT\(\*\) AS n FROM device_heartbeats/.test(sql)) return [{ n: removed ? left : 200 }];
            if (/^DELETE FROM device_heartbeats/.test(sql)) removed = [sql.replace(/\?/g, '#'), params];
            return null;
        };
        try { return [...(await beat({ deviceId: 'dev-new-tablet' })).slice(0, 2), removed]; } finally { kiosk.answer = null; }
    };
    const quiet = 'DELETE FROM device_heartbeats WHERE last_seen < NOW() - INTERVAL 60 MINUTE';
    assert.deepEqual(await full(TWO, 9), [200, { success: true }, [`${quiet} AND device_id NOT IN (#, #)`, ['tablet-01', 'tablet-02']]]);
    assert.deepEqual(await full({}, 9), [200, { success: true }, [quiet, []]]);
    assert.deepEqual(await full(TWO, 200), [429, { success: false, error: 'The device list is full.' }, [`${quiet} AND device_id NOT IN (#, #)`, ['tablet-01', 'tablet-02']]], '200 devices in the last hour');
});
// <Jun Kai end>
