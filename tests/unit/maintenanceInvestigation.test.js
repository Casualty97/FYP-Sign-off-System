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
    family: 'services:slow:database@1', episodes: 25, normal: 2747, need: { episodes: 8, normal: 30 }, from: T - 30 * 24 * HOUR, to: T,
    splitAt: T - 10 * 24 * HOUR, limits: { cpu: 17, memory: 85, database: 37 }, tests: 9, at: T, inHistory: true, details: { other: [], admin: [] },
    supporting: [], against: [], notRecorded: [], ...extra
});

test('a test incident gets no section, and an unread history says so', () => {
    assert.equal(mi.report(base({ state: 'findings', factors: [] }), { ...ctx, test: true }), null);
    const r = mi.report(null, ctx);
    assert.equal(r.state, 'unread');
    assert.match(r.lead, /could not be read/);
});

test('not enough history names what is missing, and still shows what was measured', () => {
    const r = mi.report(base({ state: 'not-enough-history', episodes: 6, normal: 3105, limits: null, splitAt: null, details: { wake: { at: T + 1000, pause: 27 * HOUR, after: true }, other: [], admin: [] } }), ctx);
    assert.equal(r.lead, 'Not enough history yet to compare this incident with earlier ones: 6 of the 8 incidents of this kind it needs.');
    assert.equal(r.findings.length, 0);
    assert.equal(r.quality, '');
    assert.match(r.measured[0], /after a pause of 27 hours\. That was stored just after the incident opened, so the counts do not include it$/);
    const few = mi.report(base({ state: 'not-enough-history', episodes: 9, normal: 12 }), ctx);
    assert.match(few.lead, /12 of the 30 normal moments it needs\.$/);
    assert.doesNotMatch(few.lead, /incidents of this kind it needs/);
});

test('a finding missing at this incident speaks against it, with both halves and where to look next', () => {
    const wake = factor('wake', { pass: true, finding: true, held: true, p: 1e-12, guard: { result: 'holds' }, here: false });
    const r = mi.report(base({ state: 'findings', factors: [wake, factor('cpu', { here: true })], against: ['wake'] }), ctx);
    assert.equal(r.findings.length, 1);
    const f = r.findings[0];
    assert.equal(f.title, 'wake text');
    assert.equal(f.text, 'Seen more often before incidents of this kind than at normal moments: 11 of 18 incidents (61%), 7 not recorded, against 88 of 2747 normal moments (3%).');
    assert.match(f.halves, /^Older part of the history: 9 of 13 incidents \(69%\), 4 not recorded, .* Newer part: 2 of 5 incidents \(40%\)/);
    assert.equal(f.here, 'no');
    assert.match(f.verdict, /does not explain this one/);
    assert.equal(f.look, mi.LOOK.wake);
    assert.match(r.lead, /^1 condition came before incidents of this kind more often .* At this incident it was not there/);
    assert.match(r.quality, /less than 1 time in 180\. The time of day check left the pattern standing\.$/);
    assert.match(r.quality, /^Based on 25 incidents of this kind and 2747 normal moments from D-30 to D0, split into an older part before D-10/);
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
    const db = factor('database', { pass: true, held: true, guard: { result: 'follows-time' }, here: false });
    const morning = factor('morning', { time: true, text: 'It was between 6 am and noon', here: true });
    const r = mi.report(base({ state: 'no-cause-found', factors: [db, morning, factor('wake'), factor('other', { tested: false })] }), ctx);
    assert.match(r.lead, /^No pattern found in the history: none of the 9 conditions checked/);
    assert.deepEqual(r.tested.map((t) => t.text), ['wake text'], 'time bins, untested ones and the time of day one are not listed');
    assert.equal(r.timeOnly.length, 1);
    assert.match(r.timeOnly[0], /^Seen more often before these incidents: database text\. But that is only because both happen at the same times of day/);
    assert.match(r.quality, /took away 1 pattern that only followed the time of day\.$/);
});

test('a time of day finding is a single context line, not a condition to fix', () => {
    const noon = factor('afternoon', { time: true, text: 'It was between noon and 6 pm', pass: true, finding: true, guard: null });
    const r = mi.report(base({ state: 'findings', factors: [noon] }), ctx);
    assert.equal(r.findings.length, 0);
    assert.equal(r.context.length, 1);
    assert.match(r.context[0], /^Incidents of this kind came more often between noon and 6 pm: 11 of 18/);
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
    assert.deepEqual(lines[5], { pre: 'Admin action at T-2: ', text: 'changed a setting' });
    assert.equal(mi.measured({ database: { checks: 0, limit: 39, slowest: null } }, ctx.clock)[0], 'No database check was stored in the half hour before');
});

test('an incident outside the counts, or part of a longer run, says so', () => {
    const out = mi.report(base({ state: 'findings', factors: [], inHistory: false }), ctx);
    assert.match(out.notes[0], /before the stored history began/);
    const run = mi.report(base({ state: 'findings', factors: [], at: T - 20 * 60000 }), ctx);
    assert.match(run.notes[0], /part of a run of incidents of the same kind that started at T-20/);
    assert.equal(mi.report(base({ state: 'findings', factors: [], at: T - 30000 }), ctx).notes.length, 0, 'a few seconds apart is the same moment');
});

test('nothing in the wording calls a pattern a cause', () => {
    const all = [factor('wake', { pass: true, finding: true, guard: { result: 'holds' } }), factor('cpu', { pass: true, finding: true, guard: { result: 'holds' }, here: true })];
    const text = JSON.stringify(mi.report(base({ state: 'findings', factors: all }), ctx)) + JSON.stringify(mi.LOOK);
    assert.doesNotMatch(text, /\bcaused?\b|\bbecause of\b|\broot cause\b/i);
    assert.match(mi.CAVEAT, /does not show which one causes the other/);
});
// <Jun Kai end>
