// Owner: Role 3, Jun Kai.
// Unit tests for the kiosk server's own state that the status and the overview of the Maintenance page carry
// (backend/features/maintenance/kioskStatus.js). The health check and the opening hours are given here, so nothing
// reads the database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { kioskServer } = require('../../backend/features/maintenance/kioskStatus');

const NOW = Date.parse('2026-12-16T06:00:00Z');
const MIN = 60 * 1000;
// two rounds of 300 s and a minute, the limit at the default health interval
const LIMIT = 11 * MIN;
const atAgo = (ms) => new Date(NOW - ms).toISOString();
const check = (status, ageMs = 2 * MIN) => () => (status ? { key: 'kiosk', status, summary: '', at: atAgo(ageMs) } : null);
const hours = (open) => () => ({ open });
const read = (opts) => kioskServer({ maxAgeMs: LIMIT, now: NOW, ...opts });

test('answers follows the newest kiosk health check, and is null when there is none', () => {
    assert.deepEqual(read({ latest: check('ok'), current: hours(true) }), { answers: true, open: true, checkedAt: atAgo(2 * MIN), stale: false });
    assert.deepEqual(read({ latest: check('down'), current: hours(true) }), { answers: false, open: true, checkedAt: atAgo(2 * MIN), stale: false });
    assert.deepEqual(read({ latest: check(null), current: hours(true) }), { answers: null, open: true, checkedAt: null, stale: false });
    assert.deepEqual(read({ latest: check('warn'), current: hours(true) }), { answers: null, open: true, checkedAt: atAgo(2 * MIN), stale: false });
});

test('a check older than two health rounds and a minute says nothing about the server now', () => {
    for (const status of ['ok', 'down']) {
        const old = read({ latest: check(status, 20 * MIN), current: hours(true) });
        assert.deepEqual(old, { answers: null, open: true, checkedAt: atAgo(20 * MIN), stale: true }, status);
        // at the limit it still counts, just over it does not
        assert.equal(read({ latest: check(status, LIMIT), current: hours(true) }).stale, false, status);
        assert.equal(read({ latest: check(status, LIMIT + 1000), current: hours(true) }).answers, null, status);
    }
    // a check with no readable time cannot show the current state
    const noTime = read({ latest: () => ({ key: 'kiosk', status: 'ok', summary: '' }), current: hours(true) });
    assert.deepEqual([noTime.answers, noTime.checkedAt, noTime.stale], [null, null, true]);
});

test('with no limit given, the limit of the health recorder is used', () => {
    const recorder = require('../../backend/features/aiops/healthRecorder');
    const limit = recorder.maxAgeMs('kiosk');
    assert.ok(limit >= 2 * 60 * 1000 + 60 * 1000, 'two rounds of at least a minute and a minute more');
    const at = (ageMs) => () => ({ key: 'kiosk', status: 'ok', summary: '', at: new Date(NOW - ageMs).toISOString() });
    assert.equal(kioskServer({ latest: at(limit - 1000), current: hours(true), now: NOW }).answers, true);
    assert.equal(kioskServer({ latest: at(limit + 1000), current: hours(true), now: NOW }).answers, null);
});

test('the check asked for is the kiosk server check', () => {
    const asked = [];
    read({ latest: (key) => { asked.push(key); return null; }, current: hours(true) });
    assert.deepEqual(asked, ['kiosk']);
});

test('open is the answer of the opening hours, and null when it cannot be read', () => {
    assert.equal(read({ latest: check('ok'), current: hours(false) }).open, false);
    assert.equal(read({ latest: check('ok'), current: () => ({}) }).open, null);
    assert.equal(read({ latest: check('ok'), current: () => { throw new Error('policies unreadable'); } }).open, null);
});

test('the field is always there, even when nothing can be read', () => {
    const broken = () => { throw new Error('not started'); };
    assert.deepEqual(read({ latest: broken, current: broken }), { answers: null, open: null, checkedAt: null, stale: false });
});
// <Jun Kai end>
