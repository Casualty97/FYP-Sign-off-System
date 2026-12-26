// Owner: Role 3, Jun Kai.
// Unit tests for the usual time of each step of a feedback submission (backend/features/trace/usualTimes.js) and the
// rule that calls one step slower than usual (maintenanceTwinPlan.usual on the Maintenance page). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const usual = require('../../backend/features/trace/usualTimes');
const page = fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', 'maintenanceTwinPlan.js'), 'utf8');
// the page loads the one table of parts and steps before these scripts (admin.html)
globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const plan = vm.runInThisContext(`${page}\nmaintenanceTwinPlan;`, { filename: 'maintenanceTwinPlan.js' });

// a saved submission with these step times
const saved = (ms, extra = {}) => Object.assign({ feedback_id: 1, outcome: 'saved', line_ms: ms, gate_ms: ms, save_ms: ms, reply_ms: ms,
    email_state: null, email_ms: null, wall2d_ms: null, wall3d_ms: null }, extra);
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

test('the percentile is the nearest rank: 9 in 10 of the times are equal to it or below', () => {
    const ten = range(1, 10);
    assert.equal(usual.percentile(ten, 0.5), 5);
    assert.equal(usual.percentile(ten, 0.9), 9);
    assert.equal(usual.percentile([7], 0.9), 7);
    const hundred = range(1, 100);
    assert.equal(usual.percentile(hundred, 0.9), 90);
    assert.equal(hundred.filter((ms) => ms <= usual.percentile(hundred, 0.9)).length, 90);
});

test('a feedback id means the save went through, whatever went wrong after it', () => {
    const all = [saved(10), { ...saved(20), outcome: 'error' }, { ...saved(30), outcome: 'client_gone' }, { ...saved(40), outcome: 'saved_late' }, { ...saved(50), outcome: 'error', feedback_id: null }, { ...saved(60), outcome: 'client_gone', feedback_id: null }, { ...saved(70), outcome: 'daily_limit', feedback_id: null }];
    assert.deepEqual(all.map(usual.saved), [true, true, true, true, false, false, false]);
    assert.deepEqual([usual.summarise(all).save.n, usual.summarise(all).reply.n], [4, 1], 'an answer time only when the answer was a success');
});

test('below the minimum number of past times a step has no usual time yet', () => {
    const steps = usual.summarise(range(1, usual.MIN_TIMES - 1).map((ms) => saved(ms)));
    assert.deepEqual(steps.line, { n: usual.MIN_TIMES - 1, median: null, p90: null, floor: 25 });
    const enough = usual.summarise(range(1, usual.MIN_TIMES).map((ms) => saved(ms)));
    assert.equal(enough.line.n, usual.MIN_TIMES);
    assert.equal(enough.line.median, 10);
    assert.equal(enough.line.p90, 18);
});

test('one day of a load test does not say what is usual, unless there is nearly nothing else', () => {
    // newest first, as they are read: 12 days of 5 sign offs at 2 ms, and on the third one 200 more that waited 450 ms
    const on = (day, i, ms) => saved(ms, { received_at: new Date(Date.UTC(2026, 11, 20 - day, 4, 0) - i * 1000) });
    const rows = range(0, 11).flatMap((day) => [...(day === 2 ? range(1, 200).map((i) => on(day, i, 450)) : []), ...range(201, 205).map((i) => on(day, i, 2))]);
    assert.deepEqual(usual.summarise(rows).line, { n: 65, median: 2, p90: 450, floor: 25 });
    // the newest 10 of a day in Singapore: 1 am there is still the day before in UTC
    const night = [...range(1, 10).map((i) => on(0, i, 7)), ...range(1, 10).map((i) => saved(300, { received_at: new Date(Date.UTC(2026, 11, 19, 17, 0) - i * 1000) })), ...range(1, 20).map((i) => on(1, i, 9))];
    assert.deepEqual([usual.summarise(night).line.n, usual.summarise(night).line.p90], [20, 9]);
    // a history of one long day: all of it, or there would be no usual time at all
    assert.equal(usual.summarise(range(1, 60).map((i) => on(0, i, 5))).line.n, 60);
});

test('each step only counts the past submissions where that step really happened', () => {
    const rows = [
        saved(10, { email_state: 'sent', email_ms: 900, wall2d_ms: 1500, wall3d_ms: -40 }),
        saved(10, { outcome: 'daily_limit', feedback_id: null, email_state: null }),
        saved(10, { outcome: 'error', feedback_id: null, save_ms: null, reply_ms: 5 }),
        saved(10, { outcome: 'client_gone', feedback_id: 7, reply_ms: null }),
        saved(10, { outcome: 'client_gone', feedback_id: null, save_ms: 400, reply_ms: null }),
        saved(10, { email_state: 'failed', email_ms: 30000 })
    ];
    const steps = usual.summarise(rows);
    assert.equal(steps.line.n, 6, 'every submission waited in the line');
    assert.equal(steps.gate.n, 6);
    assert.equal(steps.save.n, 3, 'two saved and one whose save finished after the screen left; not the daily limit stop, not the error');
    assert.equal(steps.reply.n, 2, 'only the saved ones got a reply');
    assert.equal(steps.email.n, 1, 'only emails that were sent; the failed one spent its time trying');
    assert.equal(steps.wall2d.n, 1);
    assert.equal(steps.wall3d.n, 1, 'a wall time below 0 counts as 0');
    assert.equal(usual.summarise(rows.concat(range(1, 19).map(() => saved(1, { wall3d_ms: 0 })))).wall3d.median, 0);
});

test('a save that ended late counts for the save step but has no reply', () => {
    const steps = usual.summarise([saved(10), saved(10, { outcome: 'saved_late', feedback_id: 7, save_ms: 70000, reply_ms: null })]);
    assert.equal(steps.save.n, 2);
    assert.equal(steps.reply.n, 1);
});

test('summarise takes numbers as text, skips missing and broken ones, and copes with no rows', () => {
    const steps = usual.summarise([saved('12'), saved(''), saved('x'), saved(undefined)]);
    assert.equal(steps.line.n, 1);
    assert.equal(usual.summarise(null).line.n, 0);
    assert.equal(usual.summarise([]).email.n, 0);
});

test('the time asked for is used when it is a real time no later than now; anything else means now', () => {
    const now = Date.parse('2026-12-14T10:00:00Z');
    assert.equal(usual.beforeTime('2026-12-14T09:00:00.000Z', now).toISOString(), '2026-12-14T09:00:00.000Z');
    assert.equal(usual.beforeTime('2027-01-01T00:00:00Z', now).getTime(), now);
    assert.equal(usual.beforeTime('soon', now).getTime(), now);
    assert.equal(usual.beforeTime(undefined, now).getTime(), now);
    assert.equal(usual.beforeTime(['2026-12-14T09:00:00Z'], now).getTime(), now, 'a repeated query parameter is not a time');
    assert.equal(usual.beforeTime('2026-12-14T09:00:00Z' + ' '.repeat(40), now).getTime(), now, 'a very long value is not read');
});

test('usualTimes asks for the 30 days before the time asked for, newest first, capped', async () => {
    const asked = [];
    const run = async (sql, params) => { asked.push({ sql, params }); return range(1, 30).map((ms) => saved(ms)); };
    const now = () => Date.parse('2026-12-14T10:00:00Z');
    const answer = await usual.usualTimes('2026-12-14T09:00:00.000Z', { run, now });
    assert.equal(asked.length, 1);
    assert.match(asked[0].sql, /received_at < \? AND received_at >= \? - INTERVAL 30 DAY/);
    assert.match(asked[0].sql, /WHERE k <= 100 ORDER BY received_at DESC, id DESC$/, 'summarise takes the newest ones first');
    assert.match(asked[0].sql, /^SELECT received_at, feedback_id, outcome, /, 'without its time a sign off has no day, and a load test day would count in full');
    assert.deepEqual(asked[0].params.map((d) => d.toISOString()), ['2026-12-14T09:00:00.000Z', '2026-12-14T09:00:00.000Z']);
    assert.equal(answer.before, '2026-12-14T09:00:00.000Z');
    assert.equal(answer.days, 30);
    assert.equal(answer.min, usual.MIN_TIMES);
    assert.equal(answer.steps.line.median, 15);
    assert.equal(answer.steps.line.p90, 27);
});

test('a load test of thousands does not push the other days out of the read', async () => {
    const { DatabaseSync } = require('node:sqlite');
    const lite = new DatabaseSync(':memory:'), HOUR = 3600000, DAY = 24 * HOUR, NOW = Date.parse('2026-12-20T10:00:00Z');
    lite.function('CONVERT_TZ', { varargs: true }, (ms) => new Date(Number(ms) + 8 * HOUR).toISOString());
    lite.exec('CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, received_at INTEGER, feedback_id INTEGER, outcome TEXT, line_ms INTEGER, gate_ms INTEGER, save_ms INTEGER, reply_ms INTEGER, email_state TEXT, email_ms INTEGER, committed_at INTEGER, wall2d_at INTEGER, wall3d_at INTEGER)');
    const put = lite.prepare("INSERT INTO submission_traces (received_at, feedback_id, outcome, line_ms, gate_ms, save_ms, reply_ms, committed_at, wall2d_at) VALUES (?, ?, 'saved', ?, 1, 20, 2, 0, ?)");
    let id = 0;
    for (let day = 1; day <= 20; day++) for (let i = 0; i < 8; i++) put.run(NOW - day * DAY + i * 60000, ++id, 2, day === 20 ? 700 : null);
    for (let i = 0; i < 2300; i++) put.run(NOW - HOUR - i * 1000, ++id, 450, null); // from noon to 5 pm of today
    for (let i = 0; i < 150; i++) put.run(NOW - 5 * DAY - HOUR + i * 1000, ++id, 900, null); // earlier on one day, before its 8 usual ones
    const run = async (sql, params) => lite.prepare(sql.replace(/INTERVAL (\d+) DAY/g, (_, n) => String(n * DAY)).replace(/TIMESTAMPDIFF\(MICROSECOND, (\w+), (\w+)\) DIV 1000/g, '$2 - $1')).all(...params.map(Number));
    const { steps } = await usual.usualTimes(undefined, { run, now: () => NOW });
    assert.deepEqual([steps.line.n, steps.line.median, steps.line.p90], [172, 2, 2], '8 of each of the 20 days before, 2 more of the one with 158, and 10 of today');
    assert.equal(steps.wall2d.n, 8, 'the oldest day is read as well');
});

// the page's rule, with 100 past times of 1 to 100 ms for each step and the given floor
const steps = (floor) => ({ n: 100, median: 50, p90: 90, floor });

test('the longest step of a submission is not slower than usual when it took its usual time', () => {
    // line 150, gate 100, save 40: the line took longest, but each step is compared with its own past
    const line = { n: 100, median: 140, p90: 170, floor: 25 };
    const gate = { n: 100, median: 95, p90: 120, floor: 25 };
    const save = { n: 100, median: 38, p90: 60, floor: 25 };
    assert.equal(plan.usual(150, line, 20).state, 'usual');
    assert.equal(plan.usual(100, gate, 20).state, 'usual');
    assert.equal(plan.usual(40, save, 20).state, 'usual');
});

test('a short step is slower than usual when it is far over its own past times', () => {
    const save = { n: 100, median: 4, p90: 8, floor: 25 };
    const j = plan.usual(60, save, 20);
    assert.equal(j.state, 'slow');
    assert.equal(j.diff, 56);
    assert.equal(j.median, 4);
    assert.equal(j.p90, 8);
});

test('a time over the 9 in 10 time but less than the floor over the median is still usual', () => {
    // a quiet server: the gate usually takes 1 ms and 9 in 10 take 2 ms or less, so a 3 ms wait is not news
    assert.equal(plan.usual(3, { n: 100, median: 1, p90: 2, floor: 25 }, 20).state, 'usual');
    assert.equal(plan.usual(26, { n: 100, median: 1, p90: 2, floor: 25 }, 20).state, 'slow');
    assert.equal(plan.usual(91, steps(0), 20).state, 'slow');
    assert.equal(plan.usual(90, steps(0), 20).state, 'usual', 'equal to the 9 in 10 time is still usual');
});

test('too few past times, no time, or no usual time at all is never called slow', () => {
    assert.deepEqual(plan.usual(500, { n: 3, median: null, p90: null, floor: 25 }, 20), { state: 'few', n: 3, min: 20 });
    assert.deepEqual(plan.usual(500, undefined, 20), { state: 'few', n: 0, min: 20 });
    assert.deepEqual(plan.usual(null, steps(25), 20), { state: 'none' });
    assert.deepEqual(plan.usual(NaN, steps(25), 20), { state: 'none' });
    assert.equal(plan.usual(30, steps(25), 20).diff, -20, 'a faster time is below the median');
});

test('the server floor of each step: a few tens of ms on the server, about 1 s for the email and 2 s for the walls', () => {
    assert.deepEqual(Object.fromEntries(Object.entries(usual.STEPS).map(([k, s]) => [k, s.floor])),
        { line: 25, gate: 25, save: 25, reply: 25, email: 1000, wall2d: 2000, wall3d: 2000 });
});
// <Jun Kai end>
