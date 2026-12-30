// Owner: Role 3, Jun Kai.
// Unit tests for "is the kiosk open now?" (backend/features/serverControl/openState.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const openState = require('../../backend/features/serverControl/openState');

// Thursday 19 Nov 2026, 14:00 in Singapore
const NOW = new Date(2026, 10, 19, 14, 0, 0);
const policy = (over = {}) => ({
    id: 1, schedule_name: 'Every day', action: 'active', is_active: true, schedule_type: 'daily',
    start_time: '09:00', end_time: '18:00', ...over
});
const ask = (over = {}) => openState.work({ now: NOW, env: {}, readMode: () => 'auto', readPolicies: () => [policy()], readClosed: () => null, ...over });

test('open while a policy says the kiosk runs', () => {
    assert.deepEqual(ask(), { open: true });
});

test('closed in off hours, with the time it opens again', () => {
    const evening = ask({ now: new Date(2026, 10, 19, 20, 0, 0) });
    assert.equal(evening.open, false);
    assert.equal(new Date(evening.opensAt).getTime(), new Date(2026, 10, 20, 9, 0, 0).getTime(), 'tomorrow at 9');
    const early = ask({ now: new Date(2026, 10, 19, 7, 30, 0) });
    assert.equal(early.open, false);
    assert.equal(new Date(early.opensAt).getTime(), new Date(2026, 10, 19, 9, 0, 0).getTime(), 'today at 9');
});

test('a policy that is switched off does not close the kiosk, and neither does a PC without policies', () => {
    assert.deepEqual(ask({ now: new Date(2026, 10, 19, 20, 0, 0), readPolicies: () => [policy({ is_active: false })] }), { open: true });
    assert.deepEqual(ask({ readPolicies: () => [] }), { open: true });
    assert.deepEqual(ask({ readPolicies: () => null }), { open: true });
});

test('not opened yet today: only when it is sure for the whole day since midnight in Singapore', () => {
    const first = new Date(Math.floor((NOW.getTime() + 8 * 3600000) / 86400000) * 86400000 - 8 * 3600000); // midnight in Singapore
    const time = (ms) => { const d = new Date(first.getTime() + ms); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
    const HOUR = 3600000, day = policy({ start_time: time(9 * HOUR), end_time: time(18 * HOUR) });
    const said = (ms, over = {}) => openState.notOpenedYet({ now: new Date(first.getTime() + ms), env: {}, readMode: () => 'auto', readPolicies: () => [day], readClosed: () => null, readEvents: () => [], historyKnown: () => true, readSaved: () => null, ...over });
    assert.deepEqual([0, 60000, 8 * HOUR, 9 * HOUR - 1, 9 * HOUR, 12 * HOUR, 19 * HOUR].map((ms) => said(ms)), [true, true, true, true, false, false, false]);
    // no hours decide: open
    assert.deepEqual([said(HOUR, { readPolicies: () => [] }), said(HOUR, { env: { KIOSK_AUTOMATION: 'dry-run' } }), said(HOUR, { readMode: () => 'manual' }), said(HOUR, { readMode: () => 'unknown' })], [false, false, false, false]);
    // a change today that opened or closed the page: the policies of now do not say what it was before
    const event = (type, ms) => ({ readEvents: () => [{ type, at: new Date(first.getTime() + ms).toISOString() }] });
    for (const type of ['on', 'opened', 'closed', 'mode']) assert.deepEqual([said(8 * HOUR, event(type, HOUR)), said(8 * HOUR, event(type, 0)), said(8 * HOUR, event(type, -1))], [false, false, true], type);
    assert.equal(said(8 * HOUR, event('start-ok', HOUR)), true, 'the kiosk server started, the page stayed closed');
    assert.equal(said(8 * HOUR, { readEvents: () => [{ type: 'mode', at: 'x' }] }), false, 'a time that cannot be read');
    // the server was started again in the open hours, which writes no line, and the policies were saved after closing: nobody can know
    const saved = (ms) => ({ readSaved: () => new Date(first.getTime() + ms).toLocaleString('sv-SE') });
    assert.deepEqual([said(8 * HOUR, saved(HOUR)), said(8 * HOUR, saved(-60000))], [false, true]);
    // closed by hand: since before midnight, or only since this morning
    const byHand = (ms) => ({ readMode: () => 'manual', readClosed: () => ({ by: 'x', at: new Date(first.getTime() + ms).toISOString() }) });
    assert.deepEqual([said(12 * HOUR, byHand(-1)), said(12 * HOUR, byHand(8 * HOUR)), said(12 * HOUR, { readMode: () => 'manual', readClosed: () => ({ by: 'x' }) })], [true, false, false]);
    assert.equal(said(8 * HOUR, { readEvents: () => { throw new Error('not read'); } }), false);
});

test('manual mode keeps the kiosk open, and so does a machine where the automation is off or only logs', () => {
    const evening = new Date(2026, 10, 19, 20, 0, 0);
    assert.deepEqual(ask({ now: evening, readMode: () => 'manual' }), { open: true });
    assert.deepEqual(ask({ now: evening, env: { KIOSK_AUTOMATION: 'off' } }), { open: true });
    assert.deepEqual(ask({ now: evening, env: { KIOSK_AUTOMATION: 'dry-run' } }), { open: true });
    assert.equal(ask({ now: evening, env: { KIOSK_AUTOMATION: 'on' } }).open, false);
});

test('Close kiosk in manual mode closes the kiosk with no opening time, says it was an admin, and never names them', () => {
    const closed = { by: 'systemadmin', at: '2026-12-01T11:00:00.000Z' };
    const state = ask({ readMode: () => 'manual', readClosed: () => closed });
    assert.deepEqual(state, { open: false, opensAt: null, closedBy: null, byAdmin: true });
    assert.ok(!JSON.stringify(state).includes('systemadmin'), 'GET /api/status is public, so no admin name');
    // it holds whatever the automation setting is: it is an admin's choice, not the automation's
    assert.equal(ask({ readMode: () => 'manual', readClosed: () => closed, env: { KIOSK_AUTOMATION: 'off' } }).open, false);
    // without the mark, manual mode stays open as before
    assert.deepEqual(ask({ readMode: () => 'manual', readClosed: () => null }), { open: true });
});

test('a Close kiosk mark left in the file does nothing in automatic mode, where the policies decide', () => {
    const closed = { by: 'systemadmin', at: '2026-12-01T11:00:00.000Z' };
    assert.deepEqual(ask({ readClosed: () => closed }), { open: true }, 'a policy keeps it open at 14:00');
    assert.equal(ask({ readClosed: () => closed, now: new Date(2026, 10, 19, 20, 0, 0) }).byAdmin, undefined, 'off hours: closed by the policies, not by an admin');
});

test('the answer is kept for a few seconds, so many kiosk pages do not make the files be read again and again', () => {
    openState.reset();
    const first = openState.current(1000);
    assert.equal(typeof first.open, 'boolean');
    assert.equal(openState.current(1000 + openState.CACHE_MS - 1), first, 'the same answer inside the time');
    assert.notEqual(openState.current(1000 + openState.CACHE_MS + 1), undefined);
    openState.reset();
});
// <Jun Kai end>
