// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The check before an Operating Hours change (draftCheck.js) and the shared save placement (policies.place).
// Every call gets the saved list, the mode and the environment, so no real setting is read.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'policy-draft-'));
process.env.SCHEDULE_CONFIG_PATH = path.join(DIR, 'kiosk-schedules.json');
const policies = require('../../backend/features/serverControl/policies');
const openState = require('../../backend/features/serverControl/openState');
const draftCheck = require('../../backend/features/serverControl/draftCheck');

test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

// Thursday 19 Nov 2026, 14:00 local time
const NOW = new Date(2026, 10, 19, 14, 0, 0);
const AUTO = { env: {}, readMode: () => 'auto', readClosed: () => null };
const policy = (over = {}) => ({
    id: 1, schedule_name: 'Every day', action: 'active', is_active: true, schedule_type: 'daily',
    start_time: '09:00', end_time: '18:00', ...over
});
const EVENING_STOP = policy({ id: 2, schedule_name: 'Evening clean', action: 'stop', start_time: '20:00', end_time: '22:00' });
const check = (saved, change, work = AUTO) => draftCheck.check(change, { now: NOW, work, saved });

test('switching off the only Active policy closes the kiosk now, the same answer openState.work gives', () => {
    const saved = [EVENING_STOP, policy()];
    const result = check(saved, { kind: 'toggle', id: 1, is_active: false });
    assert.equal(result.closesNow, true);
    assert.equal(result.opensAt, null, 'no Active policy is left to open it');
    assert.equal(result.closedBy, null);
    const draft = draftCheck.draft(saved, { kind: 'toggle', id: 1, is_active: false }).list;
    assert.equal(openState.work({ ...AUTO, now: NOW, readPolicies: () => draft }).open, false);
    assert.equal(openState.work({ ...AUTO, now: NOW, readPolicies: () => saved }).open, true);
    assert.equal(saved[1].is_active, true, 'the saved list is not changed');
    assert.deepEqual(result.days.map((d) => d.open), Array(7).fill([]));
});

test('switching off the only policy leaves the kiosk open: no policy holds it to hours', () => {
    const result = check([policy()], { kind: 'toggle', id: 1, is_active: false });
    assert.equal(result.closesNow, false);
    assert.equal(result.days, null);
});

test('an edit that starts the hours later closes now and says when it opens again', () => {
    const result = check([policy()], { kind: 'save', id: 1, policy: { ...policy(), start_time: '15:00' } });
    assert.equal(result.closesNow, true);
    assert.equal(new Date(result.opensAt).getTime(), new Date(2026, 10, 19, 15, 0).getTime());
    assert.equal(result.days.length, 7);
    assert.equal(result.days[0].date, '2026-11-19');
    assert.deepEqual(result.days[0].open, [{ from: '15:00', to: '18:00' }]);
});

test('a new Stop policy over this moment closes now and names itself', () => {
    const stop = { schedule_name: 'Fire drill', action: 'stop', schedule_type: 'specific_date', specific_date: '2026-11-19', start_time: '13:00', end_time: '16:00' };
    const result = check([policy()], { kind: 'save', policy: stop });
    assert.equal(result.closesNow, true);
    assert.equal(result.closedBy, 'Fire drill');
    assert.equal(new Date(result.opensAt).getTime(), new Date(2026, 10, 19, 16, 0).getTime());
    assert.deepEqual(result.days[0].open, [{ from: '09:00', to: '13:00' }, { from: '16:00', to: '18:00' }]);
    assert.deepEqual(result.days[1].open, [{ from: '09:00', to: '18:00' }], 'the next day keeps its hours');
});

test('a change that keeps the kiosk open does not warn; a higher Stop still shows as beating the saved policy', () => {
    const stop = policy({ id: 3, schedule_name: 'Exam day', action: 'stop', schedule_type: 'specific_date', specific_date: '2026-11-25', start_time: '08:00', end_time: '20:00' });
    const result = check([stop], { kind: 'save', policy: { schedule_name: 'Weekdays', schedule_type: 'daily', start_time: '08:00', end_time: '19:00' } });
    assert.equal(result.closesNow, false);
    assert.equal(result.opensNow, true);
    assert.deepEqual(result.beatenBy, ['Exam day']);
});

test('Manual mode and an automation that is off never warn', () => {
    const saved = [EVENING_STOP, policy()];
    const change = { kind: 'toggle', id: 1, is_active: false };
    const manual = check(saved, change, { ...AUTO, readMode: () => 'manual' });
    assert.equal(manual.closesNow, false);
    assert.equal(manual.mode, 'manual');
    assert.equal(manual.days, null);
    assert.equal(check(saved, change, { ...AUTO, env: { KIOSK_AUTOMATION: 'off' } }).closesNow, false);
});

test('delete, enable all and the default order are checked too', () => {
    assert.equal(check([EVENING_STOP, policy()], { kind: 'delete', id: 1 }).closesNow, true);
    const lunch = policy({ id: 4, schedule_name: 'Lunch', action: 'stop', is_active: false, start_time: '13:00', end_time: '15:00' });
    assert.equal(check([lunch, policy()], { kind: 'enable-all' }).closesNow, true);
    // dragged below the Active policy, the Lunch Stop loses; the default order puts Stop above Active
    const dragged = [policy(), { ...lunch, is_active: true }];
    assert.equal(check(dragged, { kind: 'default-order' }).closesNow, true);
});

test('a broken change answers an error, never a guess', () => {
    assert.equal(check([policy()], { kind: 'delete', id: 99 }).status, 404);
    assert.equal(check([policy()], { kind: 'toggle' }).status, 400);
    assert.equal(check([policy()], { kind: 'rename-all' }).status, 400);
    assert.equal(check([policy()], { kind: 'save', policy: { schedule_name: 'x', schedule_type: 'daily', start_time: '9', end_time: '18:00' } }).status, 400);
});

test('place: a new policy goes in at insertIndex, an edit stays unless its kind changed', () => {
    const daily = policy();
    const weekly = policy({ id: 5, schedule_name: 'Weekend', schedule_type: 'weekly', days_of_week: '6,7' });
    const list = [weekly, daily];
    const added = policies.place(list, policy({ id: 6, schedule_name: 'Exam', action: 'stop', schedule_type: 'specific_date', specific_date: '2026-11-25' }));
    assert.equal(added.list[0].id, 6);
    assert.equal(added.moved, true);
    assert.equal(list.length, 2, 'the list passed in is not changed');
    const renamed = policies.place(list, { ...daily, schedule_name: 'All week' }, 1);
    assert.equal(renamed.moved, false);
    assert.deepEqual(renamed.list.map((p) => p.schedule_name), ['Weekend', 'All week']);
    // a daily Stop still ranks below a weekly Active, a dated one goes above it
    const toStop = policies.place(list, { ...daily, action: 'stop' }, 1);
    assert.equal(toStop.moved, true);
    assert.deepEqual(toStop.list.map((p) => p.id), [5, 1]);
    const toDate = policies.place(list, { ...daily, schedule_type: 'specific_date', specific_date: '2026-11-25' }, 1);
    assert.equal(toDate.moved, true);
    assert.deepEqual(toDate.list.map((p) => p.id), [1, 5]);
});
// <Jun Kai end>
