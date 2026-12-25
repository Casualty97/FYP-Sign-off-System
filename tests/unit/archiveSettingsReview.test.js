// Owner: Role 3, Jun Kai.
// Unit tests for the warnings before a save of the Visitor Data Archive settings (backend/features/archive/settingsReview.js).
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { DEFAULTS } = require('../../backend/features/archive/visitorSettings');
const openState = require('../../backend/features/serverControl/openState');
const { review, nextRuns, keepDays, KEEP_SHORT_DAYS, TICK_MINUTES } = require('../../backend/features/archive/settingsReview');

// Thursday 19 Nov 2026, 14:00 in Singapore
const NOW = new Date('2026-11-19T06:00:00Z');
const clone = (value) => JSON.parse(JSON.stringify(value));
const settings = (edit = () => {}) => {
    const s = clone(DEFAULTS);
    edit(s);
    return s;
};
const daily = (time) => (s) => {
    s.automatic = { ...s.automatic, enabled: true, frequency: 'daily', time, enabledAt: NOW.toISOString() };
};
// a policy reader is always given, so no test reads the real Operating Hours file
const noPolicies = () => null;
const ask = (before, after, over = {}) => review(before, after, { now: NOW, state: {}, readPolicyList: noPolicies, ...over }).warnings;

// policy times are in the PC's local time and the archive works in Singapore time, so the policies are built from
// the run's own instant and the tests pass in any time zone
const hhmm = (date, minutes) => {
    const t = new Date(date.getTime() + minutes * 60 * 1000);
    return `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
};
const policyAround = (at, fromMin, toMin) => [{
    id: 1, schedule_name: 'Opening hours', action: 'active', is_active: true, schedule_type: 'daily',
    start_time: hhmm(at, fromMin), end_time: hhmm(at, toMin)
}];
const firstRun = (time) => nextRuns(settings(daily(time)).automatic, {}, NOW)[0];

test('the keep period in days: days and weeks count, months and years are never short', () => {
    assert.equal(keepDays({ amount: 14, unit: 'days' }), 14);
    assert.equal(keepDays({ amount: 4, unit: 'weeks' }), 28);
    assert.equal(keepDays({ amount: 1, unit: 'months' }), null);
    assert.equal(keepDays({ amount: 1, unit: 'years' }), null);
    assert.equal(KEEP_SHORT_DAYS, 30);
});

test('a keep period under 30 days with delete on is warned about, per record type', () => {
    const after = settings((s) => { s.feedback.keep = { amount: 14, unit: 'days' }; });
    const warnings = ask(settings(), after);
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].field, 'feedback.keep');
    assert.match(warnings[0].text, /^Feedback kept 14 days, then archived and deleted/);
    assert.match(warnings[0].text, /the archive file keeps them/);
    assert.match(warnings[0].text, /only about the last 14 days\.$/, 'the forecasts look at 8 past days, so they lose nothing');

    const lost = ask(settings(), settings((s) => { s.lostFound.keep = { amount: 4, unit: 'weeks' }; }));
    assert.deepEqual(lost.map((w) => w.field), ['lostFound.keep']);
    assert.match(lost[0].text, /^Lost & found kept 28 days/);
    assert.doesNotMatch(lost[0].text, /forecast/);
});

test('a keep period shorter than the days the forecasts read says which forecasts lose days', () => {
    const text = (key, amount) => ask(settings(), settings((s) => { s[key].keep = { amount, unit: 'days' }; }))[0].text;
    const FORECASTS = /only about the last \d days\. The forecasts "Sign offs at this hour" and "Maintenance window" on Maintenance and Diagnostics look at the past 8 days of feedback, so they then have fewer days to work with\.$/;
    assert.match(text('feedback', 7), FORECASTS);
    assert.match(text('feedback', 8), FORECASTS, 'one more day is read, so that the oldest of the 8 is a full one');
    assert.doesNotMatch(text('feedback', 9), /forecast/);
    assert.doesNotMatch(text('lostFound', 7), /forecast/, 'they read feedback only');
});

test('no keep warning at 30 days and more, for export only, or for a type that is not archived', () => {
    assert.deepEqual(ask(settings(), settings((s) => { s.feedback.keep = { amount: 30, unit: 'days' }; })), []);
    assert.deepEqual(ask(settings(), settings((s) => { s.feedback.keep = { amount: 5, unit: 'weeks' }; })), []);
    assert.deepEqual(ask(settings(), settings((s) => { s.feedback.keep = { amount: 1, unit: 'months' }; })), []);
    assert.deepEqual(ask(settings(), settings((s) => { s.feedback.keep = { amount: 7, unit: 'days' }; s.deleteAfterArchive = false; })), []);
    assert.deepEqual(ask(settings(), settings((s) => { s.feedback.keep = { amount: 7, unit: 'days' }; s.feedback.enabled = false; })), []);
});

test('a short keep period saved earlier does not ask again, but a shorter one does', () => {
    const fourteen = settings((s) => { s.feedback.keep = { amount: 14, unit: 'days' }; });
    assert.deepEqual(ask(fourteen, clone(fourteen)), []);
    assert.deepEqual(ask(fourteen, settings((s) => { s.feedback.keep = { amount: 20, unit: 'days' }; })), []);
    assert.equal(ask(fourteen, settings((s) => { s.feedback.keep = { amount: 7, unit: 'days' }; })).length, 1);
    // switching delete on again makes the short period risky again
    const exportOnly = settings((s) => { s.feedback.keep = { amount: 14, unit: 'days' }; s.deleteAfterArchive = false; });
    assert.equal(ask(exportOnly, fourteen).length, 1);
});

test('the next runs are the times the scheduler works out, within 35 days', () => {
    const at = firstRun('10:00');
    assert.equal(at.toISOString(), '2026-11-20T02:00:00.000Z', 'tomorrow 10:00 in Singapore');
    const runs = nextRuns(settings(daily('10:00')).automatic, {}, NOW);
    assert.equal(runs.length, 8);
    assert.equal(runs[1].getTime() - runs[0].getTime(), 24 * 60 * 60 * 1000);
    const custom = settings((s) => { s.automatic = { ...s.automatic, enabled: true, frequency: 'custom', everyDays: 10, time: '', enabledAt: NOW.toISOString() }; }).automatic;
    assert.deepEqual(nextRuns(custom, {}, NOW).map((d) => d.toISOString()), [
        '2026-11-29T06:00:00.000Z', '2026-12-09T06:00:00.000Z', '2026-12-19T06:00:00.000Z'
    ]);
});

test('an automatic run inside the opening hours is warned about', () => {
    const at = firstRun('10:00');
    const warnings = ask(settings(), settings(daily('10:00')), { readPolicyList: () => policyAround(at, -60, 120) });
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].field, 'automatic.time');
    assert.match(warnings[0].text, /the run at 2026-11-20 10:00 \(8 of the next 8 runs\) falls inside the opening hours/);
    assert.match(warnings[0].text, /Visitor saves still go first/);
});

test('a run outside the opening hours is not, but one the 15 minute tick can push into them is', () => {
    const at = firstRun('10:00');
    assert.deepEqual(ask(settings(), settings(daily('10:00')), { readPolicyList: () => policyAround(at, 180, 360) }), []);
    assert.equal(TICK_MINUTES, 15);
    const edge = ask(settings(), settings(daily('10:00')), { readPolicyList: () => policyAround(at, 10, 240) });
    assert.equal(edge.length, 1, 'opens 10 minutes after the scheduled time');
    assert.deepEqual(ask(settings(), settings(daily('10:00')), { readPolicyList: () => policyAround(at, 20, 240) }), []);
});

test('the time is only checked when the save changes the schedule', () => {
    const at = firstRun('10:00');
    const readPolicyList = () => policyAround(at, -60, 120);
    const on = settings(daily('10:00'));
    assert.deepEqual(ask(on, clone(on), { readPolicyList }), [], 'nothing changed');
    assert.deepEqual(ask(on, settings((s) => { daily('10:00')(s); s.includePhotos = false; }), { readPolicyList }), [], 'another setting changed');
    assert.equal(ask(on, settings(daily('10:30')), { readPolicyList }).length, 1, 'a new time');
    assert.deepEqual(ask(on, settings(), { readPolicyList }), [], 'switched off');
});

test('no opening hours to compare with: no warning; policies that cannot be read: says so', () => {
    assert.deepEqual(ask(settings(), settings(daily('10:00')), { readPolicyList: () => null }), []);
    const failed = ask(settings(), settings(daily('10:00')), { readPolicyList: () => { throw new Error('bad file'); } });
    assert.equal(failed.length, 1);
    assert.match(failed[0].text, /^Could not check the automatic archive time against Operating Hours/);
});

test('the policies decide the opening hours only in Automatic mode, with the automation on and a policy enabled', () => {
    const list = [{ id: 1, is_active: true }];
    const ask2 = (over) => openState.policiesInForce({ env: {}, readMode: () => 'auto', readPolicies: () => list, ...over });
    assert.equal(ask2(), list);
    assert.equal(ask2({ readMode: () => 'manual' }), null);
    assert.equal(ask2({ env: { KIOSK_AUTOMATION: 'off' } }), null);
    assert.equal(ask2({ env: { KIOSK_AUTOMATION: 'dry-run' } }), null);
    assert.equal(ask2({ readPolicies: () => [{ id: 1, is_active: false }] }), null);
    assert.equal(ask2({ readPolicies: () => null }), null);
});
// <Jun Kai end>
