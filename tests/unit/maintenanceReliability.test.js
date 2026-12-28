// Owner: Role 3, Jun Kai.
// Unit tests for the Reliability card of the Maintenance page (frontend/admin/js/maintenanceReliability.js): which days
// it shows, how each day's cells read and what the totals line says. The days are stored rows put through the server's
// own reliability.dayOut, so the card is tested against the shape the API really answers. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const rel = require('../../backend/features/aiops/reliability');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceReliability.js'), 'utf8');
const card = vm.runInThisContext(`${src}\nmaintenanceReliability;`, { filename: 'maintenanceReliability.js' });

const NOW = Date.parse('2026-12-16T12:00:00Z');
// one stored day as the recorder writes it; the defaults are a fully watched quiet day by the current rules
const stored = (day, x = {}) => rel.dayOut({
    day, rules_version: rel.RULES_VERSION, health_rounds: 288, watched_seconds: 86400, down_seconds: 0, uptime_pct: '100.000',
    closed_watched_seconds: null, closed_down_seconds: null, unknown_seconds: 0, path_checks: 96, path_down: 0, path_warn: 0,
    path_unknown: 0, path_uptime_pct: '100.000',
    faults_opened: 0, warnings_opened: 0, false_alarms: 0, detect_n: 0, detect_sum_seconds: null, detect_max_seconds: null,
    recover_n: 0, recover_sum_seconds: null, recover_max_seconds: null, ...x
});
const week = (over = {}) => ['09', '10', '11', '12', '13', '14', '15'].map((d) => stored(`2026-12-${d}`, over[d]));
const totals = (days) => card.summary(card.pick(days, NOW));

test('the card shows the 7 finished UTC days before today, oldest first, and marks a day not stored yet', () => {
    const days = card.pick([stored('2026-12-15'), stored('2026-12-16'), stored('2026-12-01')], NOW);
    assert.deepEqual(days.map((d) => d.day), ['2026-12-09', '2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14', '2026-12-15']);
    assert.equal(days[6].missing, undefined);
    assert.equal(days.filter((d) => d.missing).length, 6);
    assert.equal(card.cells(days[0]).watched.text, 'not counted yet');
});

test('a day label comes from the date itself, not from the browser time zone', () => {
    assert.equal(card.label('2026-12-15'), 'Tue 15 Dec');
    assert.equal(card.label('2027-01-01'), 'Fri 1 Jan');
});

test('durations switch unit where the rounded value would read wrong', () => {
    assert.equal(card.dur(59.4), '59 s');
    assert.equal(card.dur(59.6), '1 min');
    assert.equal(card.dur(3569), '59 min');
    assert.equal(card.dur(3570), '1 h');
    assert.equal(card.dur(5400), '1.5 h');
});

test('a share that is not whole never rounds to 100% or 0%', () => {
    assert.equal(card.pct(100), '100%');
    assert.equal(card.pct(99.96), '99.9%');
    assert.equal(card.pct(0.04), '0.1%');
    assert.equal(card.pct(0), '0%');
    assert.equal(card.pct(null), null);
});

test('watched time not kept, none watched and some watched read differently', () => {
    assert.equal(card.cells(stored('2026-12-15', { watched_seconds: null, down_seconds: null, uptime_pct: null })).watched.text, 'not kept');
    const none = card.cells(stored('2026-12-15', { health_rounds: 0, watched_seconds: 0, uptime_pct: null }));
    assert.equal(none.watched.text, 'none');
    assert.equal(none.uptime.text, '', 'a day with nothing watched has no uptime, not 100% or 0%');
    assert.equal(card.cells(stored('2026-12-15', { watched_seconds: 27095 })).watched.text, '7.5 h');
});

test('uptime is red only with down time, and then says how long', () => {
    const quiet = card.cells(stored('2026-12-15')).uptime;
    assert.deepEqual([quiet.text, quiet.s, quiet.sub], ['100%', '', undefined]);
    const down = card.cells(stored('2026-12-15', { watched_seconds: 27095, down_seconds: 1203, uptime_pct: '95.560' })).uptime;
    assert.deepEqual([down.text, down.s, down.sub], ['95.6%', 'bad', 'down 20 min']);
});

test('the visitor path keeps not kept apart from none ran', () => {
    assert.equal(card.cells(stored('2026-12-15', { path_checks: null, path_down: null, path_uptime_pct: null })).path.text, 'not kept');
    assert.equal(card.cells(stored('2026-12-15', { path_checks: 0, path_uptime_pct: null })).path.text, 'none ran');
    const down = card.cells(stored('2026-12-15', { path_checks: 11, path_down: 1, path_uptime_pct: '90.909' })).path;
    assert.deepEqual([down.text, down.s], ['1 of 11 failed', 'bad']);
});

test('time to recover says when only some faults of a day were measured', () => {
    assert.equal(card.cells(stored('2026-12-15')).recover.text, '', 'no fault, nothing to recover');
    const all = card.cells(stored('2026-12-15', { faults_opened: 2, recover_n: 2, recover_sum_seconds: 1684, recover_max_seconds: 842 })).recover;
    assert.deepEqual([all.text, all.sub], ['14 min', undefined]);
    const some = card.cells(stored('2026-12-15', { faults_opened: 2, recover_n: 1, recover_sum_seconds: 842, recover_max_seconds: 842 })).recover;
    assert.deepEqual([some.text, some.sub], ['14 min', '1 of 2']);
    assert.equal(card.cells(stored('2026-12-15', { faults_opened: 1 })).recover.text, 'not measured');
    assert.equal(card.cells(stored('2026-12-15', { faults_opened: null, warnings_opened: null, false_alarms: null, recover_n: null })).recover.text, 'not kept');
});

test('the totals add down time over watched time and count hours only for days whose watched time is known', () => {
    const t = totals(week({
        12: { watched_seconds: null, down_seconds: null, uptime_pct: null },
        13: { health_rounds: 0, watched_seconds: 0, uptime_pct: null },
        14: { watched_seconds: 43200, down_seconds: 1200, uptime_pct: '97.222' }
    }));
    assert.deepEqual([t.days, t.known, t.notKept, t.unwatched], [7, 6, 1, 1]);
    assert.equal(t.watched, 4 * 86400 + 43200);
    assert.equal(Math.round(t.uptime * 1000) / 1000, Math.round(((t.watched - 1200) / t.watched) * 100000) / 1000);
    assert.equal(card.line(t, '8 am today'), 'Up 99.7% of the time watched in the 7 days up to 8 am today (108 h of 144 h). No new faults.');
    assert.ok(card.notes(t).includes('Down for 20 min in all.'));
    const notes = card.notes(t);
    assert.ok(notes.some((s) => s.startsWith('1 day had no watched time kept')));
    assert.ok(notes.some((s) => s.startsWith('1 day had no health check saved')));
});

test('days worked out by older rules are shown but left out of the totals', () => {
    const t = totals(week({ '09': { rules_version: rel.RULES_VERSION - 1, down_seconds: 600, faults_opened: 1, recover_n: 1, recover_sum_seconds: 600 } }));
    assert.deepEqual([t.days, t.older, t.down, t.faults, t.recoverN], [6, 1, 0, 0, 0]);
    assert.ok(card.cells(card.pick(week({ '09': { rules_version: rel.RULES_VERSION - 1 } }), NOW)[0]).older);
    assert.ok(card.notes(t).some((s) => s.includes('older rules')));
});

test('the line never claims more than the stored days hold', () => {
    assert.equal(card.line(totals([])), 'No day counted by the current rules yet.');
    // days whose faults were not kept say nothing about faults, and never "No faults"
    assert.equal(card.line({ ...totals(week({})), faultsKnown: 0, faults: 0 }, '8 am today'), 'No down time seen in the time watched in the 7 days up to 8 am today (168 h of 168 h).');
    const unkept = { watched_seconds: null, down_seconds: null, uptime_pct: null };
    assert.equal(card.line(totals(week(Object.fromEntries(['09', '10', '11', '12', '13', '14', '15'].map((d) => [d, unkept]))))),
        'The watched time of these days was not kept.');
    const off = { health_rounds: 0, watched_seconds: 0, uptime_pct: null };
    assert.equal(card.line(totals(week(Object.fromEntries(['09', '10', '11', '12', '13', '14', '15'].map((d) => [d, off]))))),
        'No health check was saved on these days.');
});

test('the line says up to when it counts, that only new faults are in it, and which days are missing', () => {
    // a fault that began at 9 am today, or a tablet offline since before these days, is in none of them
    assert.equal(card.line(totals(week({}).slice(0, 6)), '8 am today'), 'No down time seen in the time watched in the 7 days up to 8 am today (144 h of 144 h). No new faults. 1 day is not counted yet.');
    const zone = process.env.TZ;
    process.env.TZ = 'Asia/Singapore';
    try {
        const at = (now) => card.upTo(card.pick(week({}), now), now);
        assert.equal(at(Date.parse('2026-12-16T02:00:00Z')), '8 am today', '10 am in Singapore');
        assert.equal(at(Date.parse('2026-12-16T17:00:00Z')), '8 am on Wed 16 Dec', '1 am the next day: the UTC day is not over yet');
        process.env.TZ = 'Asia/Kolkata';
        assert.equal(at(Date.parse('2026-12-16T02:00:00Z')), '5:30 am today');
    } finally { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; }
    assert.match(src, /R\.line\(t, R\.upTo\(days, Date\.now\(\)\)\)/);
});

test('the line says how many faults have a recover time and the notes say the same for detect', () => {
    const t = totals(week({
        11: { faults_opened: 1, detect_n: 1, detect_sum_seconds: 40, recover_n: 1, recover_sum_seconds: 900, recover_max_seconds: 900 },
        14: { faults_opened: 2, recover_n: 1, recover_sum_seconds: 842, recover_max_seconds: 842 }
    }));
    assert.equal(card.line(t, '8 am today'), 'No down time seen in the time watched in the 7 days up to 8 am today (168 h of 168 h). 3 new faults.');
    const notes = card.notes(t);
    assert.ok(notes.includes('It took 15 min of watched time on average until a fault counted as recovered, the longest 15 min.'));
    // most of that time can be the wait before an incident closes, so the wait is named
    assert.ok(card.notes(t, 10).includes('It took 15 min of watched time on average until a fault counted as recovered, the longest 15 min. That includes the wait at the end: an incident only closes once the fault has stayed away for 10 minutes (as it is set now).'));
    assert.ok(card.notes(t, 1).some((s) => s.includes('stayed away for 1 minute (as')));
    assert.equal(rel.getState().quietMinutes, require('../../backend/features/aiops/settings').DEFAULTS.clearAfterMinutes, 'the server names the wait');
    assert.match(src, /R\.notes\(t, mtr\.data\.recorder && mtr\.data\.recorder\.quietMinutes, mail\)/);
    assert.ok(notes.includes('Time to recover is known for 2 of 3 faults: a fault that is still open, or that was written after it was over, has none.'));
    assert.ok(notes.some((s) => s.startsWith('Time to detect is known for 1 of 3 faults (40 s on average)')));
});

test('a day says that all sign off checks passed only when every one of them did', () => {
    const cell = (x) => card.cells(stored('2026-12-15', { path_checks: 87, path_uptime_pct: '100.000', ...x })).path;
    const all = cell({});
    assert.deepEqual([all.text, all.s], ['all 87 passed', 'ok']);
    assert.equal(cell({ path_checks: 1 }).text, '1 passed');
    const warn = cell({ path_warn: 3 });
    assert.deepEqual([warn.text, warn.sub, warn.s], ['84 of 87 passed', '3 need a look', 'warn']);
    assert.match(warn.title, /84 of 87 passed, 3 needed a look\./);
    const partial = cell({ path_unknown: 2 });
    assert.deepEqual([partial.text, partial.sub, partial.s], ['85 of 87 passed', '2 left a step out', '']);
    const down = cell({ path_checks: 11, path_down: 1, path_warn: 1, path_uptime_pct: '90.909' });
    assert.deepEqual([down.text, down.sub, down.s], ['1 of 11 failed', '1 need a look', 'bad']);
    assert.match(down.title, /9 of 11 passed, 1 needed a look\./);
    // a day stored before migration 024 never counted the checks that needed a look
    const old = cell({ path_warn: null, path_unknown: null });
    assert.deepEqual([old.text, old.s], ['none of 87 failed', '']);
    assert.match(old.title, /not known whether every check passed\./);
    for (const c of [warn, partial, down, old]) assert.doesNotMatch(c.title, /Every sign off check passed/);
    for (const c of [all, warn, partial, down, old]) assert.match(c.title, /not the ones of Check now, and email is not part of it\.$/);
});

test('a day of the older rules, which looked at mail too, keeps its words', () => {
    const cell = (x) => card.cells(stored('2026-12-15', { path_checks: 288, path_uptime_pct: '100.000', older_rules: true, rules_version: 3, ...x })).path;
    const warn = cell({ path_warn: 288 }), partial = cell({ path_unknown: 2 }), all = cell({}), oldest = cell({ rules_version: 1, path_warn: null, path_unknown: null });
    assert.equal(warn.title, 'No sign off check failed. 0 of 288 passed in full, 288 needed a look.');
    assert.equal(partial.sub, '2 not fully known');
    assert.match(partial.title, /2 had a step whose result was not known \(mail not set up or not checked recently, for example\)\.$/);
    assert.equal(all.title, 'Every sign off check passed in full.');
    for (const c of [warn, partial, all, oldest]) assert.doesNotMatch(c.title, /email is not part/);
    // a day of version 4 stays right when a later version makes it an older one
    const later = card.cells({ ...stored('2026-12-15', { rules_version: 4 }), older_rules: true });
    assert.ok(later.older);
    assert.match(later.path.title, /email is not part of it\.$/);
});

test('the notes say that email is not in the table, only while the Timeline says that it needed a look', () => {
    const said = 'Email is not part of the sign off checks. The Timeline says in how many checks it needed a look.', of = (list, mail) => card.notes(totals(list), null, mail).filter((s) => /[Ee]mail/.test(s));
    assert.deepEqual(of(week(), true), [said]);
    assert.deepEqual(of(week(), false), []);
    assert.deepEqual(card.notes(totals(week())).filter((s) => /[Ee]mail/.test(s)), []);
    const older = { older_rules: true, rules_version: 3 };
    assert.deepEqual(of(week({ 11: older }), true), ['Email is not part of the sign off checks, except on the days worked out by older rules. The Timeline says in how many checks it needed a look.']);
    // right after the update every day is still one of the older rules
    assert.deepEqual(of(Array.from({ length: 7 }, (_, i) => stored(`2026-12-${11 + i}`, older)), true), []);
    // and the card is painted again when the answer about email comes after the days
    const vm = require('node:vm'), part = () => ({ classList: { toggle() {} }, setAttribute() {}, firstElementChild: {}, innerHTML: '' });
    const page = vm.createContext({ console, mails: 0, escapeHtml: String, now: Date.now() });
    vm.runInContext(src + '\nfunction mtWeekMail() { return mails; }', page);
    const days = Array.from({ length: 8 }, (_, i) => stored(new Date(Date.now() - i * 86400000).toISOString().slice(0, 10)));
    page.given = { el: { box: part(), tog: part(), sum: part(), body: part() }, data: { days } };
    vm.runInContext('Object.assign(mtr, given, { built: true, open: true }); mtrPaint(false)', page);
    assert.doesNotMatch(page.given.el.body.innerHTML, /Email/);
    vm.runInContext('mails = 5; mtrPaint(false)', page);
    assert.ok(page.given.el.body.innerHTML.includes(said));
});

test('the watched time says how long a health check ran with a result that was not known', () => {
    const plain = card.cells(stored('2026-12-15', {})).watched;
    assert.equal(plain.sub, undefined);
    const some = card.cells(stored('2026-12-15', { watched_seconds: 85800, unknown_seconds: 600 })).watched;
    assert.equal(some.sub, '10 min not known');
    assert.match(some.title, /For 10 min more a health check ran but its result was not known/);
});
// <Jun Kai end>
