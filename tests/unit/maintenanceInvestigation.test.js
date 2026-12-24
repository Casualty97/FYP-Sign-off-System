// Owner: Role 3, Jun Kai.
// Unit tests for section 6 of the incident file (frontend/admin/js/maintenanceInvestigation.js): the server's counts
// are worded without counting anything again, and a pattern is never called a cause. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceInvestigation.js'), 'utf8');
const mi = vm.runInThisContext(`${src}\nmaintenanceInvestigation;`, { filename: 'maintenanceInvestigation.js' });

const HOUR = 3600000;
const T = Date.UTC(2026, 11, 14, 2, 0);
const ctx = { test: false, openedAt: T, clock: (ms) => 'T' + Math.round((ms - T) / 60000), day: (ms) => 'D' + Math.round((ms - T) / (24 * HOUR)) };
const part = (iy, inn, iu, ny, nn) => ({ incidents: { yes: iy, no: inn, unknown: iu }, normal: { yes: ny, no: nn, unknown: 0 } });
const factor = (key, extra) => ({
    key, text: key + ' text', time: false, all: part(11, 7, 7, 88, 2659), older: part(9, 4, 4, 58, 1610), newer: part(2, 3, 3, 30, 1049),
    tested: true, held: false, more: true, p: 0.5, pass: false, finding: false, guard: null, here: false, ...extra
});
const base = (extra) => ({
    family: 'services:slow:database@1', episodes: 25, incidents: 31, groupMinutes: 30, normal: 2747, need: { episodes: 8, normal: 30 }, from: T - 30 * 24 * HOUR, to: T,
    splitAt: T - 10 * 24 * HOUR, limits: { cpu: 17, memory: 85, database: 37 }, tests: 9, at: T, inHistory: true, details: { other: [], admin: [] },
    supporting: [], against: [], notRecorded: [], ...extra
});

test('a test incident gets no section, and an unread history says so', () => {
    assert.equal(mi.report(base({ state: 'findings', factors: [] }), { ...ctx, test: true }), null);
    const r = mi.report(null, ctx);
    assert.equal(r.state, 'unread');
    assert.match(r.lead, /could not be read/);
});

test('a history left out while the database was slow or down says so, and does not read as a failure', () => {
    const slow = mi.report({ state: 'skipped', reason: 'database-slow', at: new Date(T).toISOString(), ms: 1800 }, ctx);
    assert.equal(slow.state, 'skipped');
    assert.match(slow.lead, /^Not compared with earlier incidents this time\. At its last check \(T0\) the database was slow \(1800 ms\)/);
    assert.doesNotMatch(slow.lead, /could not be read/);
    const down = mi.report({ state: 'skipped', reason: 'database-down', at: 'bad', ms: null }, ctx);
    assert.match(down.lead, /At its last check the database was not answering, and/);
});

test('an incident from before the days that are read says so, and shows no measurement as missing', () => {
    const r = mi.report({ state: 'too-old', days: 90 }, ctx);
    assert.deepEqual(r, { state: 'too-old', lead: 'Not compared with earlier incidents. This part reads the last 90 days, and this incident opened before them.' });
});

test('not enough history names what is missing, and still shows what was measured', () => {
    const r = mi.report(base({ state: 'not-enough-history', episodes: 6, incidents: 7, normal: 3105, limits: null, splitAt: null, details: { wake: { at: T + 1000, pause: 27 * HOUR, after: true }, other: [], admin: [] } }), ctx);
    assert.equal(r.lead, 'Not enough history yet to compare this incident with earlier ones: 6 of the 8 episodes of this kind it needs' +
        ' (incidents of this kind within 30 minutes of each other count as one episode, so 7 incidents made 6 episodes).');
    assert.equal(r.findings.length, 0);
    assert.equal(r.quality, '');
    assert.match(r.measured[0], /after a pause of 27 hours\. That was stored just after the incident opened, so the counts do not include it$/);
    // only the days that are read were looked at, so the count says so
    assert.match(mi.report(base({ state: 'not-enough-history', days: 90, episodes: 6, incidents: 7, normal: 3105 }), ctx).lead,
        /^Not enough history yet in the last 90 days to compare this incident with earlier ones: 6 of the 8 episodes of this kind it needs/);
    assert.match(mi.report(base({ state: 'not-enough-history', days: 1, episodes: 0, incidents: 0, normal: 90 }), ctx).lead, /^Not enough history yet in the last day to compare/);
    assert.match(mi.report(base({ state: 'not-enough-history', days: null, episodes: 0, incidents: 0, normal: 0 }), ctx).lead, /^Not enough history yet to compare/);
    const few = mi.report(base({ state: 'not-enough-history', episodes: 9, normal: 12 }), ctx);
    assert.match(few.lead, /12 of the 30 normal moments it needs\.$/);
    assert.doesNotMatch(few.lead, /episodes of this kind it needs|count as one episode/);
});

test('the grouping of incidents into episodes is explained with the server gap, and only counts both when they differ', () => {
    const same = mi.report(base({ state: 'not-enough-history', episodes: 5, incidents: 5, groupMinutes: 45, normal: 3105 }), ctx);
    assert.equal(same.lead, 'Not enough history yet to compare this incident with earlier ones: 5 of the 8 episodes of this kind it needs' +
        ' (incidents of this kind within 45 minutes of each other count as one episode).');
    const old = mi.report(base({ state: 'not-enough-history', episodes: 5, incidents: undefined, groupMinutes: undefined, normal: 3105 }), ctx);
    assert.match(old.lead, /\(incidents of this kind within 30 minutes of each other count as one episode\)\.$/, 'an older server answer without the new fields still reads right');
});

test('a finding missing at this incident speaks against it, with both halves and where to look next', () => {
    const wake = factor('wake', { pass: true, finding: true, held: true, p: 1e-12, guard: { result: 'holds' }, here: false });
    const r = mi.report(base({ state: 'findings', factors: [wake, factor('cpu', { here: true })], against: ['wake'] }), ctx);
    assert.equal(r.findings.length, 1);
    const f = r.findings[0];
    assert.equal(f.title, 'wake text');
    assert.equal(f.text, 'Seen more often before incidents of this kind than at normal moments: 11 of 18 episodes (61%), 7 not recorded, against 88 of 2747 normal moments (3%).');
    assert.match(f.halves, /^Older part of the history: 9 of 13 episodes \(69%\), 4 not recorded, .* Newer part: 2 of 5 episodes \(40%\)/);
    assert.equal(f.here, 'no');
    assert.match(f.verdict, /does not explain this one/);
    assert.equal(f.look, mi.LOOK.wake);
    assert.match(r.lead, /^1 condition came before incidents of this kind more often .* At this incident it was not there/);
    assert.match(f.halves, /Newer part: .*\. The pattern also shows inside every part of the day with enough history to check\.$/);
    assert.match(r.quality, /less than 1 time in 180\.$/);
    assert.match(r.quality, /^Based on 25 episodes of this kind \(incidents of this kind within 30 minutes of each other count as one episode, so 31 incidents made 25 episodes\) and 2747 normal moments from D-30 to D0, split into an older part before D-10/);
});

test('a finding that was there fits the pattern; one less often is worded so; one not recorded cannot be checked', () => {
    const yes = factor('cpu', { pass: true, finding: true, guard: { result: 'holds' }, here: true });
    const less = factor('admin', { pass: true, finding: true, guard: { result: 'holds' }, more: false, here: false });
    const unknown = factor('memory', { pass: true, finding: true, guard: { result: 'holds' }, here: null });
    const r = mi.report(base({ state: 'findings', factors: [yes, less, unknown] }), ctx);
    const [a, b, c] = r.findings;
    assert.match(a.verdict, /fits the pattern/);
    assert.match(b.text, /^Seen less often before/);
    assert.match(b.verdict, /fits the pattern/, 'less often before incidents and missing here fits');
    assert.equal(c.here, 'not recorded');
    assert.match(c.verdict, /cannot be checked/);
    assert.match(r.lead, /^3 conditions came before incidents of this kind more or less often/);
    assert.doesNotMatch(r.lead, /look further/);
});

test('no pattern found lists the conditions checked, and a time of day pattern gets its own line instead', () => {
    const db = factor('database', { pass: true, held: true, guard: { result: 'follows-time', bins: [{ key: 'night', usable: false, holds: null }, { key: 'afternoon', usable: true, holds: false }, { key: 'evening', usable: true, holds: true }] }, here: false });
    const morning = factor('morning', { time: true, text: 'It was between 6 am and noon', here: true });
    const r = mi.report(base({ state: 'no-cause-found', factors: [db, morning, factor('wake'), factor('other', { tested: false })] }), ctx);
    assert.equal(r.lead, 'No pattern found in the history: none of the 2 conditions checked passed every check. 1 condition showed the same difference in both the older and the newer part of the history, but did not pass a later check.');
    assert.deepEqual(r.tested.map((t) => t.text), ['wake text'], 'time bins, untested ones and the time of day one are not listed');
    assert.equal(r.timeOnly.length, 1);
    assert.match(r.timeOnly[0], /^Seen more often before these incidents: database text\. But inside the same part of the day the difference is under 20 points in 1 of the 2 parts of the day that could be checked/);
    assert.match(r.quality, /took away 1 pattern that only followed the time of day\.$/);
});

test('a time of day that passed is a single context line, not a condition to fix', () => {
    // the backend never makes a time of day a finding: it passes with finding false
    const noon = factor('afternoon', { time: true, text: 'It was between noon and 6 pm', pass: true, finding: false, guard: null });
    const r = mi.report(base({ state: 'findings', factors: [noon] }), ctx);
    assert.equal(r.findings.length, 0);
    assert.equal(r.context.length, 1);
    assert.match(r.context[0], /^Episodes of this kind came more often between noon and 6 pm: 11 of 18 episodes/);
});

test('the measured details name the reading behind each condition', () => {
    const details = {
        wake: { at: T - 5 * 60000, pause: 40 * 60000, after: false },
        cpu: { minutes: 30, above: 8, limit: 17.45, highest: 53.9 },
        memory: { minutes: 0, above: 0, limit: 85, highest: null },
        database: { checks: 6, limit: 39, slowest: { at: T - 600000, ms: 17.2 } },
        other: [{ id: 164, title: 'Memory at <91 %>', openedAt: T - 360000 }],
        admin: [{ at: T - 120000, action: 'changed a setting' }]
    };
    const lines = mi.measured(details, ctx.clock);
    assert.equal(lines[0], 'The PC woke up or the server started at T-5 after a pause of 40 minutes');
    assert.equal(lines[1], 'CPU use was above its usual 17% in 8 of the 30 recorded minutes before, at most 54%');
    assert.equal(lines[2], 'Memory use was not recorded in the half hour before');
    assert.equal(lines[3], 'The slowest database check in the half hour before took 17 ms at T-10 (usual: up to 39 ms, 6 checks)');
    assert.deepEqual(lines[4], { pre: 'Already open since T-6: incident #164, ', text: 'Memory at <91 %>' }, 'a title is kept apart, so the page escapes it');
    assert.deepEqual(lines[5], { pre: 'Setting changed at T-2: ', text: 'changed a setting' });
    assert.equal(mi.measured({ database: { checks: 0, limit: 39, slowest: null } }, ctx.clock)[0], 'No database check was stored in the half hour before');
});

test('an incident outside the counts, or part of a longer run, says so', () => {
    const out = mi.report(base({ state: 'findings', factors: [], inHistory: false }), ctx);
    assert.match(out.notes[0], /before the stored history began/);
    const run = mi.report(base({ state: 'findings', factors: [], at: T - 20 * 60000, inRun: true, fromOnset: false }), ctx);
    assert.match(run.notes[0], /part of a run of incidents of the same kind that started at T-20\. The checks/);
    const runOnset = mi.report(base({ state: 'findings', factors: [], at: T - 27 * 60000, inRun: true, fromOnset: true }), ctx);
    assert.match(runOnset.notes[0], /started at T-27, when the first failing check was seen\./);
    // the first incident of its episode with a stored onset: not a run, but the checks look before the onset
    const onset = mi.report(base({ state: 'findings', factors: [], at: T - 7 * 60000, inRun: false, fromOnset: true }), ctx);
    assert.equal(onset.notes.length, 1);
    assert.match(onset.notes[0], /^The first failing check was at T-7, before this incident opened\. .*leave out the minutes when the fault was already there/);
    assert.equal(mi.report(base({ state: 'findings', factors: [], at: T, inRun: false, fromOnset: false }), ctx).notes.length, 0, 'the first incident of its episode, no onset');
});

// The same history the backend counts (evidence.js), sent through JSON like the page gets it. Health rounds every 5
// minutes; each day the PC sleeps for an hour before wakeHourOf(day) (UTC) and an incident opens a minute after it wakes.
const ev = require('../../backend/features/maintenance/evidence');
const MIN = 60000;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-11-01T00:00:00.000Z');
function wakeData(wakeHourOf, { days = 30, episodes = 24, falseAlarms = [] } = {}) {
    const rounds = [];
    const incidents = [];
    for (let day = 0; day < days; day++) {
        const wake = T0 + day * DAY + wakeHourOf(day) * HOUR;
        for (let t = T0 + day * DAY; t < T0 + (day + 1) * DAY; t += 5 * MIN) {
            if (t > wake - HOUR && t < wake) continue;
            rounds.push({ at: t, dbMs: 4 });
        }
        if (day < episodes) incidents.push({ id: day + 1, detector: 'services', kind: 'slow', subject: 'database', evidence: { rule: 2 }, openedAt: wake + MIN, closedAt: wake + 20 * MIN, verdict: falseAlarms.includes(day + 1) ? 'false-alarm' : null });
    }
    return ev.prepare({ incidents, rounds, minutes: [], audits: [] });
}
const served = (data, index) => JSON.parse(JSON.stringify(ev.reportFor(data.incidents[index], data)));
const ctxAt = (inv) => ({ ...ctx, openedAt: inv.at });

test('a time of day check that could not be made says so, and never reads as passed', () => {
    // the wake-ups move round the clock: 6 incidents in each part of the day, fewer than the 8 one part needs
    const data = wakeData((day) => [1, 7, 13, 19][day % 4]);
    const inv = served(data, 20);
    const wake = inv.factors.find((f) => f.key === 'wake');
    assert.equal(wake.guard.result, 'not-checked');
    // a check that never ran leaves the condition preliminary, never a pattern
    assert.deepEqual([wake.finding, wake.grade, wake.gradeWhy], [false, 'preliminary', 'time-not-checked']);
    assert.equal(inv.state, 'no-cause-found');
    const r = mi.report(inv, ctxAt(inv));
    assert.doesNotMatch(JSON.stringify(r), /standing/, 'a check that never ran is not reported as passed');
    assert.deepEqual(r.findings, []);
    assert.deepEqual(r.preliminary.map((p) => p.key), ['wake']);
    assert.match(r.preliminary[0].missing, /^No part of the day had enough episodes and normal moments to check whether it only follows the time of day\./);
    assert.match(r.lead, /1 condition looks like a pattern, but the evidence is still preliminary\./);
    assert.ok(!r.tested.some((t) => t.text === wake.text), 'a preliminary condition is not listed again with the tested ones');
});

test('a time of day check that held gives the parts of the day it was made in', () => {
    // every incident opens at 1 pm Singapore time, so one part of the day holds all of them
    const data = wakeData(() => 5);
    const inv = served(data, 20);
    assert.equal(inv.factors.find((f) => f.key === 'wake').guard.result, 'holds');
    const r = mi.report(inv, ctxAt(inv));
    assert.match(r.findings[0].halves, /The pattern also shows inside the one part of the day with enough history to check\.$/);
    assert.doesNotMatch(r.quality, /standing/);
});

test('a time of day that passes is shown as context, never as a pattern', () => {
    const data = wakeData(() => 5);
    const inv = served(data, 20);
    const afternoon = inv.factors.find((f) => f.key === 'afternoon');
    assert.deepEqual([afternoon.pass, afternoon.finding], [true, false], 'the backend never makes a time of day a finding');
    const r = mi.report(inv, ctxAt(inv));
    assert.deepEqual(r.findings.map((f) => f.key), ['wake']);
    assert.equal(r.context.length, 1);
    assert.match(r.context[0], /^Episodes of this kind came more often between noon and 6 pm: 24 of 24 episodes \(100%\)/);
});

test('a condition that only follows the time of day gives the parts it was checked in, and the lead counts the conditions only', () => {
    // an admin saves a setting every 20 minutes each afternoon, and two in three incidents open in the afternoon
    const rounds = [];
    const audits = [];
    const incidents = [];
    for (let t = T0; t < T0 + 40 * DAY; t += 5 * MIN) rounds.push({ at: t, dbMs: 4 });
    for (let day = 0; day < 40; day++) {
        for (let t = T0 + day * DAY + 4 * HOUR; t < T0 + day * DAY + 10 * HOUR; t += 20 * MIN) audits.push({ at: t, action: 'HEALTH_SETTINGS_UPDATE' });
        const hourUtc = day % 3 === 2 ? 13 : 6;
        incidents.push({ id: day + 1, detector: 'spike', kind: 'high', subject: 'gpu', openedAt: T0 + day * DAY + hourUtc * HOUR + 7 * MIN, closedAt: T0 + day * DAY + hourUtc * HOUR + 9 * MIN });
    }
    const data = ev.prepare({ incidents, rounds, minutes: [], audits });
    const inv = served(data, 10);
    const admin = inv.factors.find((f) => f.key === 'admin');
    assert.equal(admin.guard.result, 'follows-time');
    const usable = admin.guard.bins.filter((b) => b.usable);
    const failed = usable.filter((b) => !b.holds);
    assert.ok(usable.length >= 1 && failed.length >= 1);
    const r = mi.report(inv, ctxAt(inv));
    assert.equal(r.timeOnly.length, 1);
    assert.equal(r.timeOnly[0], 'Seen more often before these incidents: ' + admin.text.charAt(0).toLowerCase() + admin.text.slice(1) +
        '. But inside the same part of the day the difference is under 20 points in ' + failed.length + ' of the ' + usable.length + ' parts of the day that could be checked, so this may only follow the time of day. It is not counted as a pattern.');
    assert.doesNotMatch(r.timeOnly[0], /only because/, 'the check shows less than that');
    // the lead counts the conditions without the parts of the day, and names the one that failed a later check
    const conditions = inv.factors.filter((f) => !f.time && f.tested).length;
    assert.ok(conditions < inv.tests, 'the parts of the day are tested too');
    assert.equal(r.lead, 'No pattern found in the history: none of the ' + conditions + ' conditions checked passed every check. 1 condition showed the same difference in both the older and the newer part of the history, but did not pass a later check.');
    assert.match(r.quality, new RegExp(inv.tests + ' checks were made \\(' + conditions + ' conditions and 4 parts of the day\\)'));
});

test('a down database and a job are measured lines of their own', () => {
    const down = mi.measured({ database: { checks: 1, down: 2, limit: null, slowest: { at: T - 600000, ms: 4 } } }, ctx.clock);
    assert.deepEqual(down, ['The database was found down in 2 checks in the half hour before', 'The slowest database check in the half hour before took 4 ms at T-10 (1 check)']);
    const onlyDown = mi.measured({ database: { checks: 0, down: 1, limit: 39, slowest: null } }, ctx.clock);
    assert.deepEqual(onlyDown, ['The database was found down in 1 check in the half hour before'], 'a down check is a stored check');
    const job = mi.measured({ job: [{ at: T - 120000, action: 'VISITOR_ARCHIVE_AUTO' }] }, ctx.clock);
    assert.deepEqual(job, [{ pre: 'Archive or clean up job at T-2: ', text: 'VISITOR_ARCHIVE_AUTO' }]);
    // every condition the server can find has a next place to look
    for (const f of ev.FACTORS.filter((x) => !x.time)) assert.ok(mi.LOOK[f.key], 'LOOK has ' + f.key);
});

test('an incident marked as a false alarm says so, and the ones left out are counted', () => {
    const data = wakeData(() => 5, { falseAlarms: [3, 4] });
    const own = JSON.parse(JSON.stringify(ev.reportFor(data.falseAlarms[0], data)));
    const r = mi.report(own, ctxAt(own));
    assert.equal(r.notes[0], 'An admin marked this incident as a false alarm, so it is not one of the incidents counted.');
    assert.ok(!r.notes.some((n) => /before the stored history began/.test(n)), 'a false alarm is not "before the history"');
    const other = served(data, 0);
    assert.deepEqual(mi.report(other, ctxAt(other)).notes, ['2 incidents of this kind that an admin marked as a false alarm are left out of the counts.']);
});

test('the control is one line with its count, its copies and its seed', () => {
    const inv = served(wakeData(() => 5), 20);
    const r = mi.report(inv, ctxAt(inv));
    assert.deepEqual([inv.control.repeats, inv.control.ran, inv.control.seed], [ev.CONTROL_REPEATS, ev.CONTROL_REPEATS, ev.CONTROL_SEED]);
    assert.ok(r.quality.endsWith('Control: the same checks were run on ' + ev.CONTROL_REPEATS + ' copies of this history with the incidents moved to random moments at the same times of day (seed ' + ev.CONTROL_SEED +
        ', so the same history always gives the same answer). A condition still passed in ' + inv.control.runsWithAPass + ' of the ' + ev.CONTROL_REPEATS + '. That is no more often than chance allows.'), r.quality);
    const shown = (control) => mi.report(base({ state: 'no-cause-found', factors: [factor('cpu')], control }), ctx).quality;
    assert.match(shown({ repeats: 20, seed: 1, ran: 20, runsWithAPass: 5, trusted: false }), /A condition still passed in 5 of the 20\. That is more often than chance allows, so no condition is counted as a pattern\.$/);
    assert.match(shown({ repeats: 20, seed: 1, ran: 12, runsWithAPass: 0, trusted: true }), /A condition still passed in 0 of the 12 copies that had enough normal moments to be checked\./);
    assert.match(shown({ repeats: 20, seed: 7, ran: 0, runsWithAPass: 0, trusted: null }), /\(seed 7\), but none of the copies had enough normal moments to be checked, so the control could not be made and no condition is counted as a pattern\.$/);
    assert.doesNotMatch(shown(null), /Control/, 'no control sent, no line');
});

test('nothing in the wording calls a pattern a cause', () => {
    const all = [factor('wake', { pass: true, finding: true, guard: { result: 'holds' } }), factor('cpu', { pass: true, finding: true, guard: { result: 'holds' }, here: true })];
    const text = JSON.stringify(mi.report(base({ state: 'findings', factors: all }), ctx)) + JSON.stringify(mi.LOOK);
    assert.doesNotMatch(text, /\bcaused?\b|\bbecause of\b|\broot cause\b/i);
    assert.match(mi.CAVEAT, /does not show which one causes the other/);
});

test('a preliminary condition says what is still missing, and never shows as a pattern', () => {
    // the newer part has 2 incidents with a value, fewer than the 4 it needs
    const thin = factor('wake', { pass: false, held: false, grade: 'preliminary', gradeWhy: 'newer-small', newer: part(1, 1, 0, 5, 15) });
    const r = mi.report(base({ state: 'no-cause-found', factors: [thin, factor('cpu', { grade: 'insufficient', gradeWhy: 'no-relationship' })] }), ctx);
    assert.deepEqual(r.findings, []);
    assert.equal(r.preliminary.length, 1);
    assert.equal(r.preliminary[0].missing, 'The newer part of the history has only 2 episodes with a recorded value (it needs 4) and 20 normal moments with a recorded value (it needs 30), so it cannot yet show whether the difference holds. More incidents of this kind will settle it.');
    assert.equal(r.lead, 'No pattern found in the history: none of the 2 conditions checked passed every check. 1 condition looks like a pattern, but the evidence is still preliminary.');
    assert.deepEqual(r.tested.map((t) => t.text), ['cpu text'], 'the preliminary one is not repeated with the tested ones');
});

test('older and newer parts that disagree are one line, and not a pattern', () => {
    const split = factor('memory', { grade: 'conflicting', gradeWhy: 'parts', older: part(9, 1, 0, 100, 900), newer: part(0, 8, 0, 300, 700) });
    const r = mi.report(base({ state: 'no-cause-found', factors: [split] }), ctx);
    assert.deepEqual([r.findings, r.preliminary, r.tested], [[], [], []]);
    assert.equal(r.conflicting.length, 1);
    assert.match(r.conflicting[0], /^The older and the newer part of the history disagree about memory text: older part .+, newer part .+\. It is not counted as a pattern\.$/);
});

test('a control that failed or could not be made leads the section, and each condition says why it is not trusted', () => {
    const demoted = (why) => factor('wake', { pass: true, held: true, p: 1e-12, guard: { result: 'holds' }, grade: 'preliminary', gradeWhy: why });
    const failed = mi.report(base({ state: 'no-cause-found', factors: [demoted('control')], control: { repeats: 20, seed: 1, ran: 20, runsWithAPass: 6, trusted: false } }), ctx);
    assert.equal(failed.lead, 'No pattern can be trusted in this history: the counting did not pass its own control check, which found patterns on random moments too often. The conditions below were seen, but they are not counted as patterns.');
    assert.match(failed.preliminary[0].missing, /^The control found patterns on random moments too often/);
    assert.deepEqual(failed.findings, []);
    const none = mi.report(base({ state: 'no-cause-found', factors: [demoted('control-not-made')], control: { repeats: 20, seed: 1, ran: 0, runsWithAPass: 0, trusted: null } }), ctx);
    assert.match(none.lead, /^No pattern can be trusted in this history: the control check of the counting could not be made\./);
    assert.equal(none.preliminary[0].missing, 'The control could not be made, so this one is not trusted yet.');
    assert.match(none.quality, /so the control could not be made and no condition is counted as a pattern\.$/);
});
// <Jun Kai end>
