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
    assert.match(says([NORMAL], onDate('2026-12-30', { action: 'stop', start_time: '08:00', end_time: '12:00' })), /This closes the kiosk now\.$/);
});

test('a policy over midnight is followed to its end, on the last day of the year too', () => {
    const party = onDate('2026-12-31', { start_time: '20:00', end_time: '02:00' });
    assert.equal(says([NORMAL], party), 'On Thu, 31 Dec the kiosk is then open from 6:00 am to 6:00 pm and from 8:00 pm to 2:00 am the next day. "Normal hours" also covers this day. For shorter hours that day, add a Stop policy for the rest.');
    assert.equal(says([policy({ id: 1, schedule_type: 'weekly', days_of_week: '2' })], party), FORM);
    // the hours of the day after it are not part of that day
    assert.deepEqual(check([policy({ id: 1, schedule_name: 'Early', start_time: '01:00', end_time: '09:00' })], party).said.day, { open: [{ from: '01:00', to: '09:00' }, { from: '20:00', to: '02:00', next: true }], also: ['Early'], as: false });
    // a Stop at midnight cuts it, and what comes after that is the next day
    const clean = policy({ id: 2, schedule_name: 'Clean', action: 'stop', start_time: '23:00', end_time: '01:00' });
    assert.deepEqual(draftCheck.check({ kind: 'save', id: 3, policy: party }, { now: NOW, work: { env: {}, readMode: () => 'auto', readClosed: () => null }, saved: [clean, { ...party, id: 3 }] }).said.day.open, [{ from: '20:00', to: '23:00' }]);
    // every night: the hours after midnight are its own, and not those of somebody else
    assert.deepEqual(check([], policy({ start_time: '20:00', end_time: '02:00' })).said.wider, []);
    // yesterday, and still running at 1:00 am
    const night = { ...party, specific_date: '2026-12-29' };
    assert.equal(check([NORMAL], night, { now: new Date(2026, 11, 30, 1) }).said.over, undefined);
    assert.deepEqual(check([NORMAL], night, { now: new Date(2026, 11, 30, 2) }).said.over, { again: '2027-12-29' });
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
    assert.match(asks([NORMAL, old], { ...past, specific_date: '2026-01-02' }, { id: 7, was: old }), /^2 Jan 2026 is over/);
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

test('a kiosk that is closed for more than 7 days in a row is said and asked once, with the day it opens again', () => {
    const january = stop({ schedule_type: 'monthly', months: '1' }), words = 'The kiosk is then closed for 31 days in a row, from tomorrow 6:00 pm to Mon, 1 Feb 6:00 am.';
    assert.deepEqual([says([NORMAL], january), asks([NORMAL], january)], [`${FORM} Changed in the next 7 days: Fri, 1 Jan 2027 to Tue, 5 Jan 2027 closed all day. ${words}`, words]);
    // a single date as the first policy leaves the kiosk closed after it
    assert.equal(asks([], onDate('2026-12-31')), 'The kiosk is then closed from tomorrow 6:00 pm, and no policy opens it again within a year.');
    // the hours were moved to another month by mistake
    const typed = policy({ schedule_type: 'monthly', months: '11' });
    assert.equal(asks([NORMAL], typed, { id: 1, was: NORMAL }), 'The kiosk is then closed for 305 days in a row, from today 9:00 am to Mon, 1 Nov 2027 8:00 am.');
    // the only Active policy is switched off in the form, and a Stop is left
    assert.match(asks([stop({ id: 2, schedule_name: 'Night' }), NORMAL], { ...NORMAL, is_active: false }, { id: 1, was: { ...NORMAL, start_time: '07:00' } }), /^$/, 'it was closed as long before');
    const night = policy({ id: 2, schedule_name: 'Night', action: 'stop', start_time: '22:00', end_time: '23:00' });
    assert.equal(asks([night, NORMAL], { ...NORMAL, is_active: false }, { id: 1, was: NORMAL }), 'The kiosk is then closed from today 9:00 am, and no policy opens it again within a year.');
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
});

test('the long closed time is the one that the whole calendar shows, for many made up lists', () => {
    let seed = 7, found = 0;
    const pick = (n) => { seed = (seed + 0x6D2B79F5) | 0; let v = Math.imul(seed ^ (seed >>> 15), 1 | seed); v = (v + Math.imul(v ^ (v >>> 7), 61 | v)) ^ v; return ((v ^ (v >>> 14)) >>> 0) % n; }, policies = require('../../backend/features/serverControl/policies');
    const some = (id) => { const from = pick(20), type = ['daily', 'weekly', 'monthly', 'specific_date'][pick(4)]; return policy({ id, schedule_name: `P${id}`, action: pick(3) ? 'active' : 'stop', schedule_type: type, days_of_week: `${1 + pick(7)}`, months: `${1 + pick(12)},${1 + pick(12)}`, specific_date: type === 'specific_date' ? `2027-0${1 + pick(3)}-1${pick(10)}` : null, start_time: `${String(from).padStart(2, '0')}:00`, end_time: `${String((from + 1 + pick(22)) % 24).padStart(2, '0')}:30` }); };
    const horizon = new Date(NOW.getFullYear(), NOW.getMonth(), NOW.getDate() + 400);
    const stretches = (list) => { const out = []; for (const s of list.some(policies.isEnabled) ? policies.timeline(list, NOW, horizon) : [{ start: NOW, end: horizon, on: true }]) { if (s.on) continue; if (out.length && +out.at(-1)[1] === +s.start) out.at(-1)[1] = s.end; else out.push([s.start, s.end]); } return out; };
    for (let round = 0; round < 200; round++) {
        const saved = Array.from({ length: pick(4) }, (_, i) => some(i + 1)), added = some(9), got = check(saved, added).said, list = policies.place(saved, { ...added, id: -1 }).list;
        const before = stretches(saved), want = stretches(list).find(([a, b]) => (b - a > 7 * 86400000 || +b === +horizon) && !before.some(([c, d]) => Math.min(d, b) - Math.max(c, a) > b - a - 86400000));
        if (want && +want[1] === +horizon && want[1] - want[0] <= 7 * 86400000) continue;
        found += want ? 1 : 0;
        assert.deepEqual(got.shut, want ? { from: want[0].toISOString(), until: +want[1] === +horizon ? null : want[1].toISOString() } : null, JSON.stringify([saved, added]));
    }
    assert.ok(found > 15 && found < 185, `${found} of them have one`);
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
