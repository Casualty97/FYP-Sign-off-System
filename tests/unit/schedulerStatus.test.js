// Owner: Role 3, Jun Kai.
// Unit tests for the Server Schedule status (backend/features/serverControl/scheduler.js getStatus): it carries the
// kiosk page's own open answer and names enabled one date policies whose day is over. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const control = require('../../backend/features/serverControl/control');
const policies = require('../../backend/features/serverControl/policies');
const scheduler = require('../../backend/features/serverControl/scheduler');

const oneDate = (name, date) => ({ id: 1, schedule_name: name, action: 'active', is_active: true, schedule_type: 'specific_date', specific_date: date, all_day: true, start_time: '00:00', end_time: '00:00' });
const allDay = { id: 2, schedule_name: 'All day', action: 'active', is_active: true, schedule_type: 'daily', all_day: true, start_time: '00:00', end_time: '00:00' };

// the saved files and KIOSK_AUTOMATION are replaced for one call and put back after it
function statusWith({ schedules, mode = 'auto', automation }) {
    const real = { schedules: control.readSchedulesConfig, mode: control.readModeConfig, automation: control.readAutomation };
    const env = process.env.KIOSK_AUTOMATION;
    control.readSchedulesConfig = () => ({ schedules });
    control.readModeConfig = () => ({ mode });
    control.readAutomation = () => ({ events: [] });
    if (automation === undefined) delete process.env.KIOSK_AUTOMATION; else process.env.KIOSK_AUTOMATION = automation;
    try {
        let answer = null;
        scheduler.getStatus((a) => { answer = a; });
        return answer;
    } finally {
        control.readSchedulesConfig = real.schedules;
        control.readModeConfig = real.mode;
        control.readAutomation = real.automation;
        if (env === undefined) delete process.env.KIOSK_AUTOMATION; else process.env.KIOSK_AUTOMATION = env;
    }
}

test('an enabled policy for a date that is over leaves the kiosk closed with no opening time, and is named', () => {
    const a = statusWith({ schedules: [oneDate('test', '2020-01-01')] });
    assert.equal(a.kiosk.open, false);
    assert.equal(a.kiosk.opensAt, null);
    assert.deepEqual(a.pastDates, [{ schedule: 'test', date: '2020-01-01' }]);
    assert.equal(a.currentWindow, null);
    assert.equal(a.stoppedBy, null);
});

test('a policy that covers this moment keeps the kiosk open, and a later one date policy is not named', () => {
    const later = new Date();
    later.setDate(later.getDate() + 30);
    const a = statusWith({ schedules: [allDay, oneDate('Open day', policies.localYmd(later))] });
    assert.equal(a.kiosk.open, true);
    assert.deepEqual(a.pastDates, []);
});

test('manual mode and automation off keep the kiosk open, the same as the kiosk page says', () => {
    const past = [oneDate('test', '2020-01-01')];
    assert.equal(statusWith({ schedules: past, mode: 'manual' }).kiosk.open, true);
    assert.equal(statusWith({ schedules: past, automation: 'off' }).kiosk.open, true);
    assert.equal(statusWith({ schedules: past, automation: 'dry-run' }).kiosk.open, true);
});

test('a policy that is switched off or has no date is not named', () => {
    const a = statusWith({ schedules: [{ ...oneDate('off', '2020-01-01'), is_active: false }, oneDate('no date', '')] });
    assert.deepEqual(a.pastDates, []);
});
// <Jun Kai end>
