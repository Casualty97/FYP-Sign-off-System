// Owner: Role 3, Jun Kai.
// What the policy form says before a save: the real hours of the day (draftCheck.js said) and the words for it (serverControl.js).
// Every call gets the saved list, the mode, the environment and its own "now", so no real setting is read. Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'hours-before-'));
process.env.SCHEDULE_CONFIG_PATH = path.join(DIR, 'kiosk-schedules.json');
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));
const draftCheck = require('../../backend/features/serverControl/draftCheck');
const policies = require('../../backend/features/serverControl/policies');

// Wednesday 30 Dec 2026, 9:00 am in Singapore
const NOW = new Date(2026, 11, 30, 9, 0, 0);
const policy = (over = {}) => ({ schedule_name: 'New', action: 'active', is_active: true, schedule_type: 'daily', days_of_week: '', months: '', specific_date: null, all_day: false, start_time: '08:00', end_time: '18:00', ...over });
const NORMAL = policy({ id: 1, schedule_name: 'Normal hours', start_time: '06:00' });
const onDate = (specific_date, over) => policy({ schedule_type: 'specific_date', specific_date, ...over });
const stop = (over) => policy({ action: 'stop', all_day: true, start_time: '00:00', end_time: '00:00', ...over });
const check = (saved, p, { now = NOW, mode = 'auto', env = {}, id } = {}) => draftCheck.check({ kind: 'save', id, policy: p }, { now, work: { env, readMode: () => mode, readClosed: () => null }, saved });

const code = ['historyLines', 'serverControl'].map((name) => fs.readFileSync(path.join(__dirname, `../../frontend/admin/js/${name}.js`), 'utf8')).join('\n');
function pageAt(now) {
    class Then extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return +now; } }
    const page = vm.createContext({ console, Date: Then, setInterval() {}, setTimeout() {}, clearTimeout() {}, localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null }, uiIcon: () => '', escapeHtmlSafe: String, document: { addEventListener() {}, getElementById: () => null, querySelector: () => null, querySelectorAll: () => [] } });
    page.window = page;
    vm.runInContext(code, page);
    return page;
}
const FORM = 'The sentence of the form.';
const says = (saved, p, options = {}) => pageAt(options.now || NOW).policySaidText(p, check(saved, p, options), FORM);
const asks = (saved, p, { was = {}, ...options } = {}) => pageAt(options.now || NOW).policyOddText(p, was, check(saved, p, options));

test('one date: the form says the real hours of that day, who else covers it, and the way out', () => {
    const p = onDate('2026-12-30', { start_time: '13:00', end_time: '16:00' });
    assert.equal(says([NORMAL], p), 'On Wed, 30 Dec the kiosk is then open from 6:00 am to 6:00 pm. "Normal hours" also covers this day. For shorter hours that day, add a Stop policy for the rest.');
    assert.equal(asks([NORMAL], p), '', 'no question');
    // longer than 7 days away, with the year when it is another one
    assert.match(says([NORMAL], { ...p, specific_date: '2027-03-15' }), /^On Mon, 15 Mar 2027 the kiosk is then open from 6:00 am to 6:00 pm\. /);
    // a day with two other policies, and one that lies inside of the hours says nothing
    const late = policy({ id: 2, schedule_name: 'Late', start_time: '20:00', end_time: '21:00' }), noon = policy({ id: 3, schedule_name: 'Noon', start_time: '14:00', end_time: '15:00' });
    assert.equal(says([late, noon], p), 'On Wed, 30 Dec the kiosk is then open from 1:00 pm to 4:00 pm and from 8:00 pm to 9:00 pm. "Late" also covers this day. For shorter hours that day, add a Stop policy for the rest.');
    assert.match(says([NORMAL, late], p), /"Normal hours", "Late" also cover this day\./);
    // it only makes the day longer: the hours are more than the form says all the same
    assert.match(says([NORMAL], { ...p, end_time: '20:00' }), /open from 6:00 am to 8:00 pm\. "Normal hours" also covers/);
});

test('one date: a sentence that is true stays as it is', () => {
    const p = onDate('2027-01-02', { start_time: '13:00', end_time: '16:00' });
    const weekdays = policy({ id: 1, schedule_name: 'Weekdays', schedule_type: 'weekly', days_of_week: '2,3,4,5,6' }), inside = policy({ id: 2, start_time: '14:00', end_time: '15:00' });
    assert.equal(says([weekdays, inside], p), FORM, 'Saturday: only the new one and one within its hours');
    assert.equal(says([weekdays, NORMAL], { ...p, all_day: true, start_time: '00:00', end_time: '00:00' }), FORM);
});

test('a Stop policy of one date says what is left of the day, and a higher Active one that still wins', () => {
    assert.equal(says([NORMAL], stop({ schedule_type: 'specific_date', specific_date: '2026-12-31' })), 'On Thu, 31 Dec the kiosk is then closed all day.');
    const noon = onDate('2026-12-31', { action: 'stop', start_time: '12:00', end_time: '14:00' });
    assert.equal(says([NORMAL], noon), 'On Thu, 31 Dec the kiosk is then open from 6:00 am to 12:00 pm and from 2:00 pm to 6:00 pm.');
    const event = onDate('2026-12-31', { id: 4, schedule_name: 'Event', start_time: '10:00', end_time: '13:00' });
    const saved = [event, { ...NORMAL }], edited = draftCheck.check({ kind: 'save', id: 5, policy: noon }, { now: NOW, work: { env: {}, readMode: () => 'auto', readClosed: () => null }, saved: [saved[0], { ...noon, id: 5 }, saved[1]] });
    assert.equal(pageAt(NOW).policySaidText(noon, edited, FORM), 'On Thu, 31 Dec the kiosk is then open from 6:00 am to 1:00 pm and from 2:00 pm to 6:00 pm. Higher policies still win where they overlap: "Event".');
    // the other way round: a Stop of that day that stands above a new Active policy
    const exam = onDate('2026-12-31', { id: 6, schedule_name: 'Exam', action: 'stop', start_time: '14:00', end_time: '15:00' });
    assert.equal(says([exam], onDate('2026-12-31', { start_time: '13:00', end_time: '16:00' })).replace(/ The kiosk is then closed .*$/, ''), 'On Thu, 31 Dec the kiosk is then open from 1:00 pm to 2:00 pm and from 3:00 pm to 4:00 pm. Higher policies still win where they overlap: "Exam".');
    // a Stop that stands under an Active policy with the same hours closes nothing
    const under = { ...noon, id: 5 }, whole = { ...event, start_time: '12:00', end_time: '14:00' };
    assert.equal(says([whole, under], under, { id: 5 }).replace(/ The kiosk is then closed .*$/, ''), 'On Thu, 31 Dec the kiosk is then open from 12:00 pm to 2:00 pm. Higher policies still win where they overlap: "Event".');
    // it began at 8:00 am and closes the kiosk at once
    assert.match(says([NORMAL], onDate('2026-12-30', { action: 'stop', start_time: '08:00', end_time: '12:00' })), /^On Wed, 30 Dec the kiosk is then [^.]+\. This closes the kiosk now\./);
});

test('a policy over midnight is followed to its end, on the last day of the year too', () => {
    const party = onDate('2026-12-31', { start_time: '20:00', end_time: '02:00' });
    assert.equal(says([NORMAL], party), 'On Thu, 31 Dec the kiosk is then open from 6:00 am to 6:00 pm and from 8:00 pm to 2:00 am the next day. "Normal hours" also covers this day. For shorter hours that day, add a Stop policy for the rest.');
    assert.equal(says([policy({ id: 1, schedule_type: 'weekly', days_of_week: '2' })], party), FORM);
    // the other hours of the day after it are not part of that day
    assert.deepEqual(check([policy({ id: 1, schedule_name: 'Noon', start_time: '11:00', end_time: '12:00' })], party).said.day, { date: '2026-12-31', open: [{ from: '11:00', to: '12:00' }, { from: '20:00', to: '02:00', next: true }], also: ['Noon'], later: [], as: false });
    // a Stop at midnight cuts it, and what comes after that is told for the next day
    const clean = policy({ id: 2, schedule_name: 'Clean', action: 'stop', start_time: '23:00', end_time: '01:00' });
    assert.match(says([clean, { ...party, id: 3, start_time: '21:00', end_time: '22:00' }], party, { id: 3 }), /^On Thu, 31 Dec the kiosk is then open from 8:00 pm to 11:00 pm, and on Fri, 1 Jan 2027 open from 1:00 am to 2:00 am\. /);
    // every night: the hours after midnight are its own, and not those of somebody else
    assert.deepEqual(check([], policy({ start_time: '20:00', end_time: '02:00' })).said.wider, []);
    // nor the ones of the night before, in which another policy has a part
    assert.deepEqual(check([policy({ id: 1, schedule_name: 'Early', start_time: '01:00', end_time: '05:00' })], policy({ start_time: '10:00', end_time: '09:00' })).said.wider, []);
    // yesterday, and still running at 1:00 am
    const night = { ...party, specific_date: '2026-12-29' };
    assert.equal(check([NORMAL], night, { now: new Date(2026, 11, 30, 1) }).said.over, undefined);
    assert.deepEqual(check([NORMAL], night, { now: new Date(2026, 11, 30, 2) }).said.over, { again: '2027-12-29' });
});

test('a Stop of one date over midnight tells the morning after, and the day itself only when it changes', () => {
    const night = onDate('2026-12-31', { action: 'stop', start_time: '20:00', end_time: '10:00' }), late = policy({ id: 2, schedule_name: 'Late', start_time: '20:00', end_time: '22:00' });
    assert.equal(says([NORMAL], night), 'On Fri, 1 Jan 2027 the kiosk is then open from 10:00 am to 6:00 pm.');
    assert.equal(says([NORMAL, late], night), 'On Thu, 31 Dec the kiosk is then open from 6:00 am to 6:00 pm, and on Fri, 1 Jan 2027 open from 10:00 am to 6:00 pm and from 8:00 pm to 10:00 pm.');
    // only the evening changes: the next day is not told
    assert.equal(says([NORMAL, late], { ...night, end_time: '05:00' }), 'On Thu, 31 Dec the kiosk is then open from 6:00 am to 6:00 pm.');
    // it changes nothing at all: its own day
    assert.equal(says([NORMAL], { ...night, end_time: '05:00' }), 'On Thu, 31 Dec the kiosk is then open from 6:00 am to 6:00 pm.');
    // a day that is closed because of it
    assert.equal(says([policy({ id: 1, start_time: '06:00', end_time: '09:00' })], night), 'On Fri, 1 Jan 2027 the kiosk is then closed all day.');
    // the first policy of all, and both days are the same
    assert.match(says([], night), /^On Thu, 31 Dec and Fri, 1 Jan 2027 the kiosk is then closed all day\. /);
    // the event was on the next day before, and its own day is just what the form says
    const event = onDate('2027-01-01', { id: 5, start_time: '12:00', end_time: '15:00' });
    assert.equal(says([event, stop({ id: 6, schedule_name: 'Rest', schedule_type: 'monthly', months: '6' })], onDate('2026-12-31', { start_time: '20:00', end_time: '02:00' }), { id: 5 }).replace(/ The kiosk is then closed from .*$/, ''), `${FORM} On Fri, 1 Jan 2027 the kiosk is then open from 12:00 am to 2:00 am.`);
    // the policy began yesterday or earlier today: the hours that are over change nothing any more
    const from = (h) => ({ now: new Date(2027, 0, 1, h) });
    assert.equal(says([NORMAL, late], night, from(1)), 'On Fri, 1 Jan the kiosk is then open from 10:00 am to 6:00 pm and from 8:00 pm to 10:00 pm.');
    assert.equal(says([NORMAL, late], night, { now: new Date(2026, 11, 31, 22, 30) }), 'On Fri, 1 Jan 2027 the kiosk is then open from 10:00 am to 6:00 pm and from 8:00 pm to 10:00 pm.');
    assert.match(says([NORMAL], onDate('2026-12-31', { start_time: '20:00', end_time: '02:00' }), from(1)), /^On Fri, 1 Jan the kiosk is then open from 12:00 am to 2:00 am and from 6:00 am to 6:00 pm\. "Normal hours" also covers this day\. /);
    // the holiday was on the day after before: only a policy over midnight tells two days
    assert.equal(says([stop({ id: 7, schedule_type: 'specific_date', specific_date: '2027-01-01' }), NORMAL], stop({ schedule_type: 'specific_date', specific_date: '2026-12-31' }), { id: 7 }), 'On Thu, 31 Dec the kiosk is then closed all day.');
    // all day is not over midnight, and neither is a policy that ends at midnight
    assert.equal(says([NORMAL], onDate('2026-12-31', { action: 'stop', start_time: '20:00', end_time: '00:00' })), 'On Thu, 31 Dec the kiosk is then open from 6:00 am to 6:00 pm.');
});

test('a time over midnight is told to its real end, whoever keeps the kiosk open by then', () => {
    const party = onDate('2026-12-31', { start_time: '20:00', end_time: '10:00' }), fridays = policy({ id: 2, schedule_name: 'Fridays', schedule_type: 'weekly', days_of_week: '6', start_time: '06:00' });
    assert.equal(says([NORMAL], party), 'On Thu, 31 Dec the kiosk is then open from 6:00 am to 6:00 pm and from 8:00 pm to 6:00 pm the next day. "Normal hours" also covers this day. For shorter hours that day, add a Stop policy for the rest.');
    assert.equal(says([fridays], party), 'On Thu, 31 Dec the kiosk is then open from 8:00 pm to 6:00 pm the next day. "Fridays" also covers the next day. For shorter hours that day, add a Stop policy for the rest.');
    assert.match(says([NORMAL, fridays, policy({ id: 3, schedule_name: 'Fair', schedule_type: 'weekly', days_of_week: '6', start_time: '17:00', end_time: '19:00' })], party), /to 7:00 pm the next day\. "Normal hours" also covers this day\. "Fair" also covers the next day\. For shorter/);
    // the next day begins with other hours, but not where this one ends
    assert.equal(says([fridays], { ...party, end_time: '05:00' }), FORM);
    // it does not close before the end of the next day
    assert.match(says([policy({ id: 4, schedule_name: 'Open house', schedule_type: 'weekly', days_of_week: '6,7', all_day: true, start_time: '00:00', end_time: '00:00' })], party), /^On Thu, 31 Dec the kiosk is then open from 8:00 pm through all of the next day\. "Open house" also covers the next day\./);
    // every week the same
    assert.match(says([fridays], policy({ schedule_type: 'weekly', days_of_week: '5', start_time: '20:00', end_time: '10:00' })), /"Fridays" also covers these days\./);
});

test('a date that is over is said and asked once, with the next year in which that day comes', () => {
    const past = onDate('2026-01-01', { action: 'stop' }), words = '1 Jan 2026 is over, so it would do nothing. Did you mean 1 Jan 2027?';
    assert.deepEqual([says([NORMAL], past), asks([NORMAL], past)], [words, words]);
    // 29 February is only in a leap year
    assert.match(says([NORMAL], onDate('2024-02-29')), /^29 Feb 2024 is over, .* Did you mean 29 Feb 2028\?$/);
    // the day is still to come this year
    assert.match(says([NORMAL], onDate('2025-12-31')), /Did you mean 31 Dec 2026\?$/);
    // today, and its hours are over: next year is no guess to make
    assert.equal(says([NORMAL], onDate('2026-12-30', { start_time: '07:00', end_time: '08:30' })), 'The time of this policy is over, so it would do nothing.');
    assert.equal(asks([NORMAL], onDate('2026-12-30', { start_time: '07:00', end_time: '09:01' })), '');
    // an old policy whose colour or name is changed is not asked about, one whose hours change is
    const old = { ...past, id: 7 };
    assert.equal(asks([NORMAL, old], { ...past, schedule_name: 'New Year', color: 'rose' }, { id: 7, was: old }), '');
    assert.match(asks([NORMAL, old], { ...past, specific_date: '2026-01-02' }, { id: 7, was: old }), /^2 Jan 2026 is over, so it would do nothing\. Did you mean 2 Jan 2027\?$/);
    // a disabled one does nothing anyway
    assert.equal(says([NORMAL], { ...past, is_active: false }), FORM);
});

test('every day, weeks and months: only the days of the next 7 that change', () => {
    assert.equal(says([NORMAL], policy({ start_time: '13:00', end_time: '16:00' })), `${FORM} "Normal hours" also covers these days. For shorter hours, add a Stop policy for the rest. The open hours of the next 7 days stay as they are.`);
    assert.equal(says([NORMAL], policy({ schedule_type: 'weekly', days_of_week: '7,1', end_time: '20:00' })), `${FORM} "Normal hours" also covers these days. For shorter hours, add a Stop policy for the rest. Changed in the next 7 days: Sat, 2 Jan 2027 to Sun, 3 Jan 2027 open from 6:00 am to 8:00 pm.`);
    assert.equal(says([NORMAL], stop({ schedule_type: 'weekly', days_of_week: '5' })), `${FORM} Changed in the next 7 days: Thu, 31 Dec closed all day.`);
    assert.equal(says([NORMAL], policy({ schedule_type: 'monthly', months: '6' })), `${FORM} The open hours of the next 7 days stay as they are.`);
    // two days that are the same, with one between them that does not change
    assert.deepEqual(check([NORMAL], policy({ schedule_type: 'weekly', days_of_week: '5,7', end_time: '20:00' })).said.days.map((d) => [d.from, d.to]), [['2026-12-31', '2026-12-31'], ['2027-01-02', '2027-01-02']]);
    assert.equal(says([NORMAL], policy({ is_active: false, end_time: '20:00' })), FORM, 'a disabled one changes no day');
    // the first policy: until now the kiosk was open day and night
    assert.equal(says([], policy({ schedule_type: 'weekly', days_of_week: '4,2' })), `${FORM} Changed in the next 7 days: Wed, 30 Dec open from 8:00 am to 6:00 pm, then Thu, 31 Dec to Sun, 3 Jan 2027 closed all day, then Mon, 4 Jan 2027 open from 8:00 am to 6:00 pm, then Tue, 5 Jan 2027 closed all day.`);
    // hours of today that are over already change nothing today
    assert.deepEqual(check([NORMAL], policy({ start_time: '05:00', end_time: '08:00' })).said.days, [{ from: '2026-12-31', to: '2027-01-05', open: [{ from: '05:00', to: '18:00' }] }]);
});

// Thursday 31 Dec 2026. The Weekend policy stands beside the one that is changed
const WEEK = policy({ id: 1, schedule_name: 'Weekdays', schedule_type: 'weekly', days_of_week: '2,3,4,5,6', start_time: '09:00' }), WEEKEND = policy({ id: 2, schedule_name: 'Weekend', schedule_type: 'weekly', days_of_week: '1,7', start_time: '10:00', end_time: '14:00' });
const NEW_YEAR = { ...WEEK, schedule_type: 'specific_date', specific_date: '2027-01-01', start_time: '13:00', end_time: '16:00' };
const thursday = (h, m = 0) => ({ now: new Date(2026, 11, 31, h, m), id: 1 }), BOTH = 'To keep the old hours too, add a new policy instead of changing this one.';

test('weekdays that become one date: the form names the other days that lose their hours, and how both can stay', () => {
    const now = 'This closes the kiosk now.', later = 'Mon, 4 Jan 2027 to Wed, 6 Jan 2027 closed all day.', all = `Changed in the next 7 days: Thu, 31 Dec closed all day, then ${later} ${BOTH}`;
    assert.equal(says([WEEK, WEEKEND], NEW_YEAR, thursday(8)), `${FORM} ${all}`);
    assert.equal(says([WEEK, WEEKEND], NEW_YEAR, thursday(10)), `${FORM} ${now} ${all}`, 'the kiosk is open right now, and this stands before the days');
    assert.equal(says([WEEK, WEEKEND], NEW_YEAR, thursday(19)), `${FORM} Changed in the next 7 days: ${later} ${BOTH}`, 'today is over');
    // midnight: the first moment of the date itself, and a date over midnight that names the day after itself
    assert.equal(says([WEEK, WEEKEND], NEW_YEAR, { now: new Date(2027, 0, 1), id: 1 }), `${FORM} Changed in the next 7 days: Mon, 4 Jan to Thu, 7 Jan closed all day. ${BOTH}`);
    assert.equal(says([WEEK, WEEKEND], { ...NEW_YEAR, specific_date: '2027-01-04', start_time: '20:00', end_time: '02:00' }, thursday(19)), `${FORM} On Tue, 5 Jan 2027 the kiosk is then open from 12:00 am to 2:00 am. Changed in the next 7 days: Fri, 1 Jan 2027 closed all day, then Wed, 6 Jan 2027 closed all day. ${BOTH}`);
    assert.match(says([WEEK, WEEKEND], NEW_YEAR, { ...thursday(8), mode: 'manual' }), /instead of changing this one\. Manual mode is on, so this counts only once automatic mode is on\.$/);
    // the date itself is the only one of the next 7 days that changes, and the Fridays after it go all the same
    assert.equal(says([{ ...WEEK, days_of_week: '6' }, WEEKEND, { ...WEEK, id: 3, days_of_week: '2,3,4,5' }], NEW_YEAR, thursday(8)), `${FORM} ${BOTH}`);
    const fridays = { ...WEEK, days_of_week: '6' };
    assert.equal(says([fridays, WEEKEND], { ...NEW_YEAR, start_time: '09:00', end_time: '18:00' }, thursday(8)), `${FORM} ${BOTH}`, 'the date has the same hours, and only later Fridays go');
    // an event of this morning is over, so nothing of it can be kept
    const event = { ...NEW_YEAR, specific_date: '2026-12-31', start_time: '09:00', end_time: '12:00' };
    assert.equal(check([event, WEEKEND], { ...event, schedule_type: 'weekly', days_of_week: '3' }, thursday(19)).said.keep, undefined);
});

test('the advice to add a new policy is only given when nothing is lost that way', () => {
    const at = thursday(8), stops = stop({ ...NEW_YEAR, action: 'stop', all_day: true, start_time: '00:00', end_time: '00:00' });
    // the new one is a Stop: beside the saved one it would still take 1 January away
    assert.equal(says([WEEK, WEEKEND], stops, at), 'On Fri, 1 Jan 2027 the kiosk is then closed all day. Changed in the next 7 days: Thu, 31 Dec closed all day, then Mon, 4 Jan 2027 to Wed, 6 Jan 2027 closed all day.');
    // another kind that keeps every hour, the same kind on fewer days, and a policy that was disabled
    assert.equal(says([WEEK, WEEKEND], { ...WEEK, schedule_type: 'daily' }, at), `${FORM} Changed in the next 7 days: Sat, 2 Jan 2027 to Sun, 3 Jan 2027 open from 9:00 am to 6:00 pm.`);
    assert.equal(says([WEEK, WEEKEND], { ...WEEK, days_of_week: '2,3,4' }, at), `${FORM} Changed in the next 7 days: Thu, 31 Dec to Fri, 1 Jan 2027 closed all day.`);
    assert.equal(says([{ ...WEEK, is_active: false }, WEEKEND], NEW_YEAR, at), FORM);
    // every day, but shorter
    assert.equal(says([WEEK, WEEKEND], { ...WEEK, schedule_type: 'daily', start_time: '13:00', end_time: '14:00' }, at), `${FORM} "Weekend" also covers these days. For shorter hours, add a Stop policy for the rest. Changed in the next 7 days: Thu, 31 Dec to Fri, 1 Jan 2027 open from 1:00 pm to 2:00 pm, then Mon, 4 Jan 2027 to Wed, 6 Jan 2027 open from 1:00 pm to 2:00 pm. ${BOTH}`);
});

test('nothing more is said about other days when they lose nothing', () => {
    const at = thursday(8);
    assert.equal(says([WEEK, WEEKEND], NEW_YEAR, { now: at.now }), 'On Fri, 1 Jan 2027 the kiosk is then open from 9:00 am to 6:00 pm. "Weekdays" also covers this day. For shorter hours that day, add a Stop policy for the rest.', 'a new policy');
    const event = onDate('2027-01-02', { id: 3, start_time: '08:00', end_time: '09:00' });
    assert.equal(says([event, WEEK, WEEKEND], { ...event, end_time: '09:30' }, { ...at, id: 3 }), says([WEEK, WEEKEND], { ...event, end_time: '09:30' }, { now: at.now }), 'the date stays');
    assert.equal(says([WEEK, NORMAL], NEW_YEAR, at).includes('Changed in'), false, 'another policy covers every day');
    assert.equal(check([NORMAL], onDate('2026-01-01')).said.lost, undefined, 'a new one that is over');
    for (const mode of ['auto', 'manual']) assert.equal(says([], onDate('2026-01-01'), { mode }), '1 Jan 2026 is over, so it would do nothing. Did you mean 1 Jan 2027?', 'the first policy of all, and it is over: the question before the save says what it closes');
    assert.equal(says([], onDate('2027-01-02')), `${FORM} This closes the kiosk now. The kiosk is then closed from Sat, 2 Jan 6:00 pm, and no policy opens it again within a year.`, 'the first policy of all');
});

test('a saved policy that is switched off in the form or gets a date that is over says what goes', () => {
    const goes = 'Changed in the next 7 days: Thu, 31 Dec to Fri, 1 Jan 2027 closed all day, then Mon, 4 Jan 2027 to Wed, 6 Jan 2027 closed all day.', past = { ...NEW_YEAR, specific_date: '2026-01-01' };
    assert.equal(says([WEEK, WEEKEND], { ...WEEK, is_active: false }, thursday(8)), `${FORM} ${goes}`);
    const over = '1 Jan 2026 is over, so the policy would not count any more.', more = `Did you mean 1 Jan 2027? ${goes} ${BOTH}`, words = `${over} ${more}`;
    assert.deepEqual([says([WEEK, WEEKEND], past, thursday(8)), asks([WEEK, WEEKEND], past, { ...thursday(8), was: WEEK })], [words, words]);
    assert.deepEqual([says([WEEK, WEEKEND], past, thursday(10)), asks([WEEK, WEEKEND], past, { ...thursday(10), was: WEEK })], [`${over} This closes the kiosk now. ${more}`, words], 'the window before the save says it above this text already');
    const manual = { ...thursday(8), mode: 'manual' }, counts = 'Manual mode is on, so this counts only once automatic mode is on.';
    assert.deepEqual([says([WEEK, WEEKEND], past, manual), says([WEEK, WEEKEND], { ...WEEK, is_active: false }, manual)], [`${words} ${counts}`, `${FORM} ${goes} ${counts}`]);
});

test('every hour that a switch or a delete takes away in the next 7 days is on a day that is named, for many made up lists', () => {
    let seed = 11, named = 0;
    const pick = (n) => { seed = (seed + 0x6D2B79F5) | 0; let v = Math.imul(seed ^ (seed >>> 15), 1 | seed); v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v; return ((v ^ (v >>> 14)) >>> 0) % n; };
    const some = (id) => { const from = pick(24), type = ['daily', 'weekly', 'monthly', 'specific_date'][pick(4)]; return policy({ id, schedule_name: `P${id}`, action: pick(3) ? 'active' : 'stop', schedule_type: type, days_of_week: `${1 + pick(7)},${1 + pick(7)}`, months: `${pick(2) ? 12 : 1}`, specific_date: type === 'specific_date' ? `2027-01-0${1 + pick(6)}` : null, start_time: `${String(from).padStart(2, '0')}:00`, end_time: `${String((from + 1 + pick(22)) % 24).padStart(2, '0')}:30` }); };
    // minute by minute, without the check: who is on top decides, and without an enabled policy the kiosk is open
    const openAt = (list, at) => { const on = list.filter(policies.isEnabled); if (!on.length) return true; const first = on.find((p) => [0, -1].some((i) => { const w = policies.windowOn(p, new Date(at.getFullYear(), at.getMonth(), at.getDate() + i)); return w && w.startAt <= at && at < w.endAt; })); return Boolean(first) && first.action === 'active'; };
    for (let round = 0; round < 120; round++) {
        const saved = policies.defaultOrder(Array.from({ length: 1 + pick(4) }, (_, i) => some(i + 1))), id = 1 + pick(saved.length), change = pick(2) ? { kind: 'delete', id } : { kind: 'toggle', id, is_active: false }, left = saved.filter((p) => p.id !== id), now = new Date(2026, 11, 31, pick(24), 30);
        const want = new Set();
        for (let at = now, end = new Date(2027, 0, 7); at < end; at = new Date(+at + 30 * 60000)) if (openAt(saved, at) && !openAt(left, at)) want.add(policies.localYmd(at));
        const { lost } = draftCheck.check(change, { now, work: { env: {}, readMode: () => 'auto', readClosed: () => null }, saved }).said, got = [];
        for (const { from, to } of lost) for (let d = new Date(`${from}T00:00:00`); policies.localYmd(d) <= to; d.setDate(d.getDate() + 1)) got.push(policies.localYmd(d));
        named += got.length ? 1 : 0;
        assert.deepEqual(got, [...want], JSON.stringify([saved, change, now]));
    }
    assert.ok(named > 20 && named < 110, `${named} of 120 lose something`);
});

test('a kiosk that is closed for more than 7 days in a row is said and asked once, with the day it opens again', () => {
    const january = stop({ schedule_type: 'monthly', months: '1' }), words = 'The kiosk is then closed for 31 days in a row, from tomorrow 6:00 pm to Mon, 1 Feb 6:00 am.';
    assert.deepEqual([says([NORMAL], january), asks([NORMAL], january)], [`${FORM} Changed in the next 7 days: Fri, 1 Jan 2027 to Tue, 5 Jan 2027 closed all day. ${words}`, words]);
    // a single date as the first policy leaves the kiosk closed after it
    assert.equal(asks([], onDate('2026-12-31')), 'The kiosk is then closed from tomorrow 6:00 pm, and no policy opens it again within a year.');
    // the hours were moved to another month by mistake
    const typed = policy({ schedule_type: 'monthly', months: '11' });
    assert.equal(asks([NORMAL], typed, { id: 1, was: NORMAL }), 'The kiosk is then closed for 305 days in a row, from now to Mon, 1 Nov 2027 8:00 am.');
    // the only Active policy is switched off in the form, and a Stop is left
    assert.match(asks([stop({ id: 2, schedule_name: 'Night' }), NORMAL], { ...NORMAL, is_active: false }, { id: 1, was: { ...NORMAL, start_time: '07:00' } }), /^$/, 'it was closed as long before');
    const night = policy({ id: 2, schedule_name: 'Night', action: 'stop', start_time: '22:00', end_time: '23:00' });
    assert.equal(asks([night, NORMAL], { ...NORMAL, is_active: false }, { id: 1, was: NORMAL }), 'The kiosk is then closed from now, and no policy opens it again within a year.');
    // the same hours with another colour
    assert.equal(asks([], { ...onDate('2026-12-31'), id: 1 }, { was: { ...onDate('2026-12-31'), id: 1, schedule_name: 'Old' } }), '');
});

test('exactly 7 days are not more than 7 days, and a time that was closed before the change is not told', () => {
    const ALL = policy({ id: 1, all_day: true, start_time: '00:00', end_time: '00:00' }), day = (d) => stop({ id: 10 + d, schedule_name: `Day ${d}`, schedule_type: 'specific_date', specific_date: `2027-01-${String(d).padStart(2, '0')}` });
    const shut = (count) => check([...Array.from({ length: count - 1 }, (_, i) => day(i + 4)), ALL], day(count + 3)).said.shut;
    assert.equal(shut(7), null);
    assert.deepEqual(shut(8), { from: new Date(2027, 0, 4).toISOString(), until: new Date(2027, 0, 12).toISOString() });
    // 7 days and 2 hours hold only 6 whole days
    const two = [NORMAL, onDate('2027-01-13', { id: 2, start_time: '20:00', end_time: '21:00' })];
    assert.deepEqual(check(two, onDate('2027-01-06'), { id: 1 }).said.shut, { from: new Date(2027, 0, 6, 18).toISOString(), until: new Date(2027, 0, 13, 20).toISOString() });
    // January was closed already: other hours for the rest of the year change nothing about that
    const january = stop({ id: 2, schedule_type: 'monthly', months: '1' });
    for (const over of [{ end_time: '17:30' }, { end_time: '19:00' }, { start_time: '10:00', end_time: '12:00' }]) assert.equal(check([january, NORMAL], { ...NORMAL, ...over }, { id: 1 }).said.shut, null);
    // a second month is told, behind the one that is no news
    assert.deepEqual(check([january, NORMAL], stop({ schedule_type: 'monthly', months: '3' })).said.shut, { from: new Date(2027, 1, 28, 18).toISOString(), until: new Date(2027, 3, 1, 6).toISOString() });
    // one day more at its end, and one Monday of a kiosk that is only open on Mondays
    assert.equal(check([january, NORMAL], onDate('2027-02-01', { action: 'stop', all_day: true })).said.shut.until, new Date(2027, 1, 2, 6).toISOString());
    assert.deepEqual(check([policy({ id: 1, schedule_type: 'weekly', days_of_week: '2' })], onDate('2027-01-11', { action: 'stop', all_day: true })).said.shut, { from: new Date(2027, 0, 4, 18).toISOString(), until: new Date(2027, 0, 18, 8).toISOString() });
    assert.equal(check([january, NORMAL], onDate('2027-03-01', { start_time: '06:00', end_time: '20:00' })).said.shut, null);
    // it begins on the last of the 400 days that are looked at, and one day later
    const holiday = (d) => stop({ id: 20 + d, schedule_type: 'specific_date', specific_date: `2028-02-0${d}` }), far = (d) => check([...[1, 2, 3, 4, 5, 6, 7].map(holiday), NORMAL], holiday(8), { now: new Date(2026, 11, d, 9) }).said.shut;
    assert.deepEqual([far(28), far(27)], [{ from: new Date(2028, 0, 31, 18).toISOString(), until: new Date(2028, 1, 9, 6).toISOString() }, null]);
    // the visit in 410 days is moved to the next months: what comes after the other one is closed for longer than before
    const visits = [onDate('2027-07-18', { id: 1 }), onDate('2028-02-13', { id: 2 })];
    assert.deepEqual(check(visits, onDate('2027-04-09'), { id: 2 }).said.shut, { from: new Date(2027, 6, 18, 18).toISOString(), until: null });
});

// The whole calendar, without a limit that the check has: every closed time from `now` on, and the first long one in the next 400 days that is news
function closedIn(list, now, days = 900) {
    const out = [], end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + days);
    for (const s of list.some(policies.isEnabled) ? policies.timeline(list, now, end) : []) if (!s.on) { if (out.length && +out.at(-1)[1] === +s.start) out.at(-1)[1] = s.end; else out.push([s.start, s.end]); }
    if (out.length && +out.at(-1)[1] === +end) out.at(-1)[1] = Infinity;
    return out;
}
function longest(before, after, now) {
    const in400 = (at) => new Date(at.getFullYear(), at.getMonth(), at.getDate() + 400), day = 86400000;
    const ends = ([a, b]) => Math.min(b, in400(a)), want = after.find((s) => s[0] < in400(now) && ends(s) - s[0] > 7 * day && !before.some(([c, d]) => Math.min(d, ends(s)) - Math.max(c, s[0]) > ends(s) - s[0] - day));
    return want ? { from: want[0].toISOString(), until: want[1] > in400(want[0]) ? null : want[1].toISOString(), ...(+want[0] === +now && { begun: true }) } : null;
}

test('the long closed time is the one that the whole calendar shows, for many made up lists', () => {
    let seed = 7, found = 0;
    const pick = (n) => { seed = (seed + 0x6D2B79F5) | 0; let v = Math.imul(seed ^ (seed >>> 15), 1 | seed); v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v; return ((v ^ (v >>> 14)) >>> 0) % n; };
    const some = (id) => { const from = pick(20), type = ['daily', 'weekly', 'monthly', 'specific_date'][pick(4)]; return policy({ id, schedule_name: `P${id}`, action: pick(3) ? 'active' : 'stop', schedule_type: type, days_of_week: `${1 + pick(7)}`, months: `${1 + pick(12)},${1 + pick(12)}`, specific_date: type === 'specific_date' ? `2027-0${1 + pick(3)}-1${pick(10)}` : null, start_time: `${String(from).padStart(2, '0')}:00`, end_time: `${String((from + 1 + pick(22)) % 24).padStart(2, '0')}:30` }); };
    for (let round = 0; round < 200; round++) {
        const saved = Array.from({ length: pick(4) }, (_, i) => some(i + 1)), added = some(9), list = policies.place(saved, { ...added, id: -1 }).list;
        const want = longest(closedIn(saved, NOW), closedIn(list, NOW), NOW);
        found += want ? 1 : 0;
        assert.deepEqual(check(saved, added).said.shut, want, JSON.stringify([saved, added]));
    }
    assert.ok(found > 15 && found < 185, `${found} of them have one`);
});

test('the long closed time on every day of a year: "within a year" is only said when nothing opens the kiosk in 400 days', () => {
    const FIRST = new Date(2027, 0, 1, 10), normal = [NORMAL], bar = policy({ id: 2, start_time: '22:00', end_time: '02:00' });
    // [the list, the policy, how often a long closed time is told, how often without an end]. Every fifth day meets every day of the week at every
    // place of the look (one day in 6), and the first case takes every day
    const cases = {
        'Wednesday only': [normal, { ...NORMAL, schedule_type: 'weekly', days_of_week: '4' }, 0, 0], 'the first policy, Monday and Tuesday': [[], policy({ schedule_type: 'weekly', days_of_week: '2,3' }), 0, 0],
        'a Stop on four days of the week': [normal, stop({ schedule_type: 'weekly', days_of_week: '6,7,1,2' }), 0, 0], 'a Stop on six days, with nights': [[bar], stop({ schedule_type: 'weekly', days_of_week: '1,2,3,4,5,6' }), 0, 0],
        'a Stop in December': [normal, stop({ schedule_type: 'monthly', months: '12' }), 73, 0], 'only February': [normal, { ...NORMAL, schedule_type: 'monthly', months: '2' }, 73, 0], 'only every second month': [[], policy({ schedule_type: 'monthly', months: '1,3,5,7,8,10,12' }), 73, 0],
        'closed in October too': [[policy({ id: 1, schedule_type: 'monthly', months: '9,10' })], policy({ schedule_type: 'monthly', months: '9' }), 73, 0],
        'one date and nothing else': [[], onDate('2027-07-01'), 37, 2], 'one date is taken away': [[onDate('2027-07-01', { id: 1 }), stop({ id: 2, schedule_type: 'monthly', months: '1' })], onDate('2027-07-01', { is_active: false }), 37, 37]
    };
    for (const [name, [saved, p, told, endless]] of Object.entries(cases)) {
        const id = p.id || (name.endsWith('away') || name.endsWith('too') ? 1 : undefined), list = policies.place(saved, { ...p, id: id || -1 }, saved.findIndex((one) => one.id === id)).list, before = closedIn(saved, FIRST, 1200), after = closedIn(list, FIRST, 1200), count = [0, 0];
        for (let d = 0; d < 365; d += name === 'Wednesday only' ? 1 : 5) {
            const now = new Date(2027, 0, 1 + d, 10), { shut, over } = check(saved, p, { now, id }).said, from = (times) => times.filter(([, b]) => b > now).map(([a, b]) => [a < now ? now : a, b]);
            if (over) continue;
            assert.deepEqual(shut, longest(from(before), from(after), now), `${name}, ${now}`);
            if (shut) { count[0]++; if (!shut.until) count[1]++; }
        }
        assert.deepEqual(count, [told, endless], name);
    }
});

test('manual mode and an automation that is off are said, and an unknown mode is not called manual', () => {
    const p = onDate('2026-12-31', { start_time: '13:00', end_time: '16:00' });
    assert.match(says([NORMAL], p, { mode: 'manual' }), /^On Thu, 31 Dec the kiosk is then open from 6:00 am to 6:00 pm. .* Manual mode is on, so this counts only once automatic mode is on.$/);
    assert.match(says([NORMAL], p, { mode: 'unknown' }), /\. The mode is not known, so this counts only once automatic mode is on\.$/);
    for (const KIOSK_AUTOMATION of ['off', 'dry-run']) assert.equal(says([NORMAL], p, { env: { KIOSK_AUTOMATION } }), `${FORM} The automation is off or in a dry run on this PC, so no policy counts here now.`);
    // the question before the save too. A date that is over is over in any mode
    assert.match(asks([NORMAL], stop({ schedule_type: 'monthly', months: '1' }), { mode: 'manual' }), /^The kiosk is then closed for 31 days in a row, .* 6:00 am\. Manual mode is on, so this counts only once automatic mode is on\.$/);
    assert.match(asks([NORMAL], onDate('2026-01-01'), { mode: 'manual' }), /Did you mean 1 Jan 2027\?$/);
    // a disabled policy keeps its own sentence
    const higher = onDate('2026-12-31', { id: 8, schedule_name: 'Higher', action: 'stop', start_time: '14:00', end_time: '15:00' });
    assert.equal(says([higher, NORMAL], { ...p, is_active: false }), FORM);
    assert.equal(says([NORMAL], { ...p, is_active: false }, { mode: 'manual' }), FORM);
});
// <Jun Kai end>
