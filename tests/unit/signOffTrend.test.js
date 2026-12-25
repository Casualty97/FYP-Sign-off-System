// Owner: Role 3, Jun Kai.
// Unit tests for "does a sign off take longer than it used to" (backend/features/maintenance/signOffTrend.js): when there
// is a usual time, when a slower or a quicker time is told and since which day, when only some sign offs are slow, when a
// steady rise is one, and what must not raise an alarm.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { signoffOutlook, signoffMs, shuffled, groupsOf, TREND_DAYS } = require('../../backend/features/maintenance/signOffTrend');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// 1 Dec 2026, 10 am in Singapore
const T0 = Date.parse('2026-12-01T02:00:00.000Z');
// a saved sign off that took ms from the tablet's request to the save
const row = (t, ms) => ({ received_at: new Date(t), outcome: 'saved', feedback_id: 1, line_ms: 2, gate_ms: 1, save_ms: ms - 3, reply_ms: 10 });
// n sign offs a day (a number, or one for each day) for the given days, each day's times from dayMs(d, i) with a small wobble
const days = (count, n, dayMs, first = 0) => Array.from({ length: count }, (_, d) =>
    Array.from({ length: typeof n === 'function' ? n(d) : n }, (__, i) => row(T0 + (first + d) * DAY + i * 60000, dayMs(d, i) + [0, 8, -8, 4, -4][i % 5]))).flat();
// 20 days of 10 sign offs; from the 13th day on more and more saves take 20 seconds, 1 of 10 on that day and then one
// more each day up to most. Their visitors had left, or got an error although the save had gone through
const lateSaves = (most) => Array.from({ length: 20 }, (_, d) => Array.from({ length: 10 }, (__, i) => (d >= 12 && i < Math.min(most, d - 11)
    ? { ...row(T0 + d * DAY + i * 60000, 20000), outcome: ['saved_late', 'error', 'client_gone'][i % 3], reply_ms: null }
    : row(T0 + d * DAY + i * 60000, 60 + i)))).flat();
const firstDays = (rows, count) => rows.filter((r) => r.received_at.getTime() < T0 + count * DAY);

test('a sign off time is the three steps up to the save added up, and a missing step gives nothing', () => {
    assert.equal(signoffMs({ line_ms: 2, gate_ms: 1, save_ms: 40, reply_ms: 7 }), 43);
    assert.equal(signoffMs({ line_ms: 2, gate_ms: 1, save_ms: 40, reply_ms: null }), 43, 'a late save has no answer time');
    assert.equal(signoffMs({ line_ms: 2, gate_ms: null, save_ms: 40, reply_ms: 7 }), null);
    assert.equal(signoffMs({ line_ms: 2, gate_ms: 1, save_ms: -1, reply_ms: 7 }), null);
});

test('not ready below 20 sign offs or 3 days, and one that was not saved has no time but is counted', () => {
    const none = signoffOutlook([]);
    assert.deepEqual([none.state, none.n, none.need, none.days, none.unsaved], ['learning', 0, 20, 0, null]);
    assert.equal(signoffOutlook(days(2, 15, () => 100)).state, 'learning', '30 sign offs on 2 days are not enough');
    assert.equal(signoffOutlook(days(3, 6, () => 100)).state, 'learning', '18 sign offs on 3 days are not enough');
    assert.equal(signoffOutlook(days(3, 7, () => 100)).state, 'untested');
    const extra = [{ outcome: 'error', feedback_id: null }, { outcome: 'client_gone', feedback_id: null, save_ms: null }, { outcome: 'daily_limit', feedback_id: null }];
    const out = signoffOutlook([...days(10, 5, () => 100), ...extra.map((more) => ({ ...row(T0, 9000), ...more }))]);
    assert.deepEqual([out.state, out.n, out.leftOut, out.p90], ['steady', 50, 2, 108], 'one over the daily limit got its answer');
});

test('a flat history is steady, and before there are 10 days it is not called steady yet', () => {
    const early = signoffOutlook(days(9, 5, () => 100));
    assert.deepEqual([early.state, early.median, early.trendDays, early.needTrendDays, early.dayMin], ['untested', 100, 9, TREND_DAYS, 3]);
    const out = signoffOutlook(days(10, 5, () => 100));
    assert.deepEqual([out.state, out.median, out.p90, out.counted, out.n], ['steady', 100, 108, 50, 50]);
});

test('a slower time is told with its first day, on that day and as long as nobody repaired it', () => {
    // 60 ms, and 900 ms since so many days: half of the 30 days or more, and it is still no usual time
    for (const since of [1, 2, 5, 14, 16, 20, 26]) {
        const out = signoffOutlook(days(30, 5, (d) => (d >= 30 - since ? 900 : 60)));
        assert.deepEqual([out.state, out.newDays, out.newN, out.count, out.newTime, out.oldTime, out.slower, out.tail], ['changed', since, 5 * since, 5 * since, 900, 60, true, null], since + ' days');
        assert.equal(out.since, new Date(T0 + (30 - since) * DAY - 10 * HOUR).toISOString(), 'midnight in Singapore');
    }
    // a kiosk that is new: 4 days are enough to see it
    assert.deepEqual([signoffOutlook(days(4, 7, (d) => (d === 3 ? 900 : 60))).state, signoffOutlook(days(9, 5, (d) => 100 + 20 * d)).state], ['changed', 'changed']);
    const faster = signoffOutlook(days(30, 5, (d) => (d < 10 ? 900 : 200)));
    assert.deepEqual([faster.state, faster.newDays, faster.newTime, faster.oldTime, faster.slower], ['changed', 20, 200, 900, false]);
});

test('ups and downs, a few ms, and a day or two that are over are no change', () => {
    const state = (rows) => signoffOutlook(rows).state;
    assert.equal(state(days(20, 5, (d) => (d === 19 ? 16 : 10))), 'steady', '6 ms on a very even kiosk');
    assert.equal(state(days(20, 5, (d) => (d === 19 ? 46 : 10))), 'changed', '36 ms');
    assert.equal(state(days(12, 5, (d) => (d === 11 ? 120 : 100))), 'steady', '20 ms more');
    assert.equal(state(days(12, 5, (d) => (d === 11 ? 1200 : 1000))), 'steady', 'a fifth more');
    assert.equal(state(days(12, 5, (d) => 300 + 60 * (d % 3))), 'steady');
    assert.equal(state(days(12, 5, (d) => 300 + 3 * d + (d % 2 ? 150 : -150))), 'steady');
    // 900 ms on 5 days, and since 3 days as before
    assert.equal(state(days(30, 5, (d) => (d >= 22 && d < 27 ? 900 : 60))), 'steady');
    // still going on after one quick sign off
    assert.equal(state([...days(30, 5, (d) => (d >= 22 ? 900 : 60)), row(T0 + 30 * DAY, 60)]), 'changed');
});

test('one slow sign off at the start of each day is how this kiosk is, also early in the day', () => {
    const cold = (today) => signoffOutlook(days(30, (d) => (d === 29 ? today : 12), (d, i) => (i === 0 ? 800 : 60)));
    for (const today of [1, 2, 3, 5, 8]) assert.equal(cold(today).state, 'steady', today + ' sign offs today');
    // 2 in 10 are always slow
    assert.equal(signoffOutlook(days(30, 10, (d, i) => (i < 2 ? 20000 : 60))).state, 'steady');
});

test('some very slow sign offs are told while the middle time is still as before', () => {
    const at = (count) => signoffOutlook(firstDays(lateSaves(4), count));
    assert.deepEqual([at(13).state, at(14).state], ['steady', 'steady'], 'three in two days can still be chance');
    const third = at(15);
    assert.deepEqual([third.state, third.newDays, third.newN, third.count, third.newTime, third.oldTime], ['tail', 3, 30, 6, 20000, 68]);
    const later = at(18);
    assert.deepEqual([later.state, later.newDays, later.newN, later.count], ['tail', 6, 60, 18]);
    assert.ok(later.median < 100, 'the middle time says nothing yet');
    // slowest sign offs that got quicker are no news of their own
    const quicker = days(20, 10, () => 100).map((r, i) => (i < 150 && i % 10 < 2 ? { ...r, save_ms: 5000 } : r));
    assert.equal(signoffOutlook(quicker).state, 'steady');
});

test('a slow middle time keeps the days before on which some were slow already', () => {
    const day = signoffOutlook(firstDays(lateSaves(8), 18));
    assert.deepEqual([day.state, day.newDays, day.tail && day.tail.newDays, day.tail && day.tail.count, day.tail && day.tail.newN], ['changed', 2, 5, 20, 50]);
    const step = signoffOutlook(days(20, 5, (d) => (d === 19 ? 400 : 60)));
    assert.deepEqual([step.state, step.newDays, step.tail], ['changed', 1, null], 'every sign off of one day');
});

test('most sign offs got quicker and some very slow is told as the slow ones', () => {
    const out = signoffOutlook(days(20, 10, (d, i) => (d < 16 ? 400 : i < 2 ? 20000 : 60)));
    assert.deepEqual([out.state, out.slower, out.newDays, out.count, out.newN], ['tail', true, 4, 8, 40]);
    assert.equal(signoffOutlook(days(20, 10, (d) => (d < 16 ? 400 : 60))).slower, false, 'quicker without slow ones stays quicker');
});

test('one day of a load test does not decide what is usual', () => {
    // 5 sign offs a day at 60 ms, and 400 at 900 ms on one day two weeks ago
    const test1 = days(30, (d) => (d === 15 ? 400 : 5), (d) => (d === 15 ? 900 : 60));
    const out = signoffOutlook(test1);
    assert.deepEqual([out.state, out.median, out.n, out.counted, out.dayShare], ['steady', 60, 545, 155, 10]);
    // and a kiosk that got slow today is still told against its real usual time
    const slow = signoffOutlook([...test1, ...days(1, 6, () => 900, 30)]);
    assert.deepEqual([slow.state, slow.newDays, slow.oldTime], ['changed', 1, 60]);
    // the 10 of a day are spread over it: the second half of this day was slow, and that shows
    const half = signoffOutlook(days(12, 40, (d, i) => (i < 20 ? 60 : 400)));
    assert.equal(half.p90, 404);
});

test('days with one or two sign offs are taken together, and none is dropped', () => {
    const thin = days(12, (d) => [2, 1, 3, 2, 2][d % 5], () => 100);
    const groups = groupsOf(thin.map((r) => ({ t: r.received_at.getTime(), ms: 100 })));
    assert.equal(groups.reduce((n, g) => n + g.list.length, 0), thin.length);
    assert.ok(groups.every((g) => g.list.length >= 3), JSON.stringify(groups.map((g) => g.list.length)));
    // 2 a day, and slow since 5 days: such days were once left out, and the slow days with them
    const out = signoffOutlook([...days(10, 5, () => 60), ...days(5, 2, () => 900, 10)]);
    assert.deepEqual([out.state, out.newDays, out.newN], ['changed', 5, 10]);
});

test('a steady rise is shown, with a range that holds the true rise', () => {
    const out = signoffOutlook(days(10, 5, (d) => 100 + 20 * d));
    assert.equal(out.state, 'rising');
    assert.equal(out.msPerDay, 20);
    assert.ok(out.lowPerDay > 0 && out.lowPerDay <= 20 && out.highPerDay >= 20, `range ${out.lowPerDay} to ${out.highPerDay}`);
    assert.equal(out.inAhead, 100 + 20 * 9 + 20 * 14, 'the line 14 days after the last day');
    assert.ok(out.lineMiss < out.flatMiss, `line ${out.lineMiss} beats flat ${out.flatMiss}`);
    assert.equal(out.tried, 7);
});

test('a step is no rise of so many ms a day, and neither is a rise of nothing', () => {
    for (const slow of [2, 5, 8, 12]) assert.equal(signoffOutlook(days(20, 5, (d) => (d >= 20 - slow ? 900 : 200))).state, 'changed', slow + ' slow days');
    // 0.4 ms a day more: 12 ms in a month, and "by 0 ms a day" on the page
    assert.equal(signoffOutlook(days(30, 5, (d) => 60 + 0.4 * d)).state, 'steady');
    // a rise that a step explains better: slow in the middle of a day, then flat
    const settled = signoffOutlook(days(20, 5, (d) => (d < 9 ? 60 : d === 9 ? 85 : 110)));
    assert.equal(settled.state, 'changed');
});

test('the newest sign offs without a save are named, whatever the earlier ones say', () => {
    const failed = (n, outcome = 'error') => Array.from({ length: n }, (_, i) => ({ ...row(T0 + 10 * DAY + i * 60000, 0), outcome, feedback_id: null, save_ms: null }));
    const rows = days(10, 5, () => 100);
    assert.deepEqual(signoffOutlook([...rows, ...failed(3)]).unsaved, { n: 3, unknown: 0, since: '2026-12-11T02:00:00.000Z' });
    // the visitor's screen left: with a time for the save step it ended without a save, without one nobody saw the end
    const left = (n, saveMs) => failed(n, 'client_gone').map((r) => ({ ...r, save_ms: saveMs }));
    assert.deepEqual([signoffOutlook([...rows, ...left(3, 40)]).unsaved.unknown, signoffOutlook([...rows, ...failed(1), ...left(2, null)]).unsaved.unknown], [0, 2]);
    assert.equal(signoffOutlook([...rows, ...failed(2)]).unsaved, null, 'two can be chance');
    assert.equal(signoffOutlook([...rows, ...failed(5), row(T0 + 11 * DAY, 100)]).unsaved, null, 'the newest one was saved');
    assert.equal(signoffOutlook([...rows, ...failed(5, 'daily_limit')]).unsaved, null, 'over the daily limit is no failed save');
    assert.equal(signoffOutlook(failed(4)).unsaved.n, 4, 'also before there is a usual time');
});

test('one or two sign offs of the newest day are taken together with the day before', () => {
    const rows = [...days(4, 6, () => 60), row(T0 + 4 * DAY, 61), row(T0 + 4 * DAY + HOUR, 62)];
    const groups = groupsOf(rows.map((r) => ({ t: r.received_at.getTime(), ms: signoffMs(r) })));
    assert.deepEqual(groups.map((g) => [g.list.length, g.days.size]), [[6, 1], [6, 1], [6, 1], [8, 2]]);
});

test('a change needs 3 days and 20 sign offs before it, and more than the usual change from day to day', () => {
    const state = (list) => signoffOutlook(list.flatMap(([n, ms], d) => days(1, n, () => ms, d))).state;
    // 15 or 18 usual ones and 2 days are too few to say what is usual, whatever comes after them
    assert.deepEqual([state([[10, 60], [10, 60], [10, 900]]), state([[10, 60], [10, 60], [10, 60], [10, 900]])], ['untested', 'changed']);
    assert.deepEqual([state([[5, 60], [5, 60], [5, 60], [10, 900]]), state([[7, 60], [7, 60], [7, 60], [10, 900]])], ['untested', 'changed']);
    // days that go from 60 to 120 ms and back: 200 ms is one more of these ups and downs, on an even kiosk it is a change
    const then200 = (low, high) => state([...Array.from({ length: 12 }, (_, d) => [10, d % 2 ? high : low]), [10, 200], [10, 200]]);
    assert.deepEqual([then200(60, 120), then200(90, 90)], ['steady', 'changed']);
});

test('daily times that wander, that rose in one step, or that a line guesses hardly better are no steady rise', () => {
    const state = (mids) => signoffOutlook(days(mids.length, 10, (d, i) => mids[d] + (i % 3) - 1)).state;
    // it wanders up: the day before is the better guess for the next day than a line
    assert.notEqual(state([106, 112, 122, 116, 126, 128, 134, 137, 130, 133]), 'rising');
    // two levels with ups and downs
    assert.notEqual(state([247, 224, 230, 254, 229, 244, 273, 253, 295, 293]), 'rising');
    // the plain middle of the days before misses nearly as little as the line
    assert.notEqual(state([93, 95, 85, 110, 115, 102, 95, 103, 113, 124, 102, 122, 142]), 'rising');
    assert.equal(state(Array.from({ length: 12 }, (_, d) => 100 + 12 * d)), 'rising', 'a rise of 12 ms on each day is one');
});

test('the chance of shuffled cards is the known one', () => {
    // 3 marked cards among the first 5 of 20, with 4 marked: (C(4,3) C(16,2) + C(4,4) C(16,1)) / C(20,5) = 496 / 15504
    assert.ok(Math.abs(Math.exp(shuffled(3, 5, 4, 20)) - 496 / 15504) < 1e-12);
    assert.ok(Math.abs(shuffled(0, 5, 4, 20)) < 1e-12, 'at least none is certain');
    assert.ok(Math.abs(Math.exp(shuffled(5, 5, 18, 20)) - 8568 / 15504) < 1e-12, 'more marked cards than places');
    assert.ok(Number.isFinite(shuffled(900, 1000, 1000, 3000)));
});
// <Jun Kai end>
