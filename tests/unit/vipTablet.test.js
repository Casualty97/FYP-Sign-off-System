const assert = require('node:assert/strict');
const test = require('node:test');
const { normalizeVipTabletIp, isVipTabletSubmission } = require('../../backend/features/feedback/vipTablet');

test('only the configured tablet connection matches', () => {
    assert.equal(isVipTabletSubmission('10.0.0.24', '::ffff:10.0.0.24'), true);
    assert.equal(isVipTabletSubmission('10.0.0.24', '::ffff:a00:18'), true);
    assert.equal(isVipTabletSubmission('10.0.0.24', '10.0.0.25'), false);
    assert.equal(isVipTabletSubmission('  ', undefined), false);
});

test('equivalent IPv6 spellings match and non-address inputs are rejected', () => {
    assert.equal(isVipTabletSubmission('2001:0DB8:0:0:0:0:0:4', '2001:db8::4'), true);
    for (const value of ['192.168.1.10:3000', '192.168.1.0/24', '10.0.0.24, 10.0.0.25', 'fe80::1%WiFi', {}]) {
        assert.equal(normalizeVipTabletIp(value), '');
    }
});
