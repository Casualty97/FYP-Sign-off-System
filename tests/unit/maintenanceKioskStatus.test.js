// Owner: Role 3, Jun Kai.
// Unit tests for the kiosk server's own state that the status and the overview of the Maintenance page carry
// (backend/features/maintenance/kioskStatus.js). The health check and the opening hours are given here, so nothing
// reads the database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { kioskServer } = require('../../backend/features/maintenance/kioskStatus');

const check = (status) => () => (status ? { key: 'kiosk', status, summary: '' } : null);
const hours = (open) => () => ({ open });

test('answers follows the newest kiosk health check, and is null when there is none', () => {
    assert.deepEqual(kioskServer({ latest: check('ok'), current: hours(true) }), { answers: true, open: true });
    assert.deepEqual(kioskServer({ latest: check('down'), current: hours(true) }), { answers: false, open: true });
    assert.deepEqual(kioskServer({ latest: check(null), current: hours(true) }), { answers: null, open: true });
    assert.deepEqual(kioskServer({ latest: check('warn'), current: hours(true) }), { answers: null, open: true });
});

test('the check asked for is the kiosk server check', () => {
    const asked = [];
    kioskServer({ latest: (key) => { asked.push(key); return null; }, current: hours(true) });
    assert.deepEqual(asked, ['kiosk']);
});

test('open is the answer of the opening hours, and null when it cannot be read', () => {
    assert.equal(kioskServer({ latest: check('ok'), current: hours(false) }).open, false);
    assert.equal(kioskServer({ latest: check('ok'), current: () => ({}) }).open, null);
    assert.equal(kioskServer({ latest: check('ok'), current: () => { throw new Error('policies unreadable'); } }).open, null);
});

test('the field is always there, even when nothing can be read', () => {
    const broken = () => { throw new Error('not started'); };
    assert.deepEqual(kioskServer({ latest: broken, current: broken }), { answers: null, open: null });
});
// <Jun Kai end>
