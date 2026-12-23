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
// <Jun Kai end>
