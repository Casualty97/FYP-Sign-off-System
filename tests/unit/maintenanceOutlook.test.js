// Owner: Role 3, Jun Kai.
// Unit tests for the visitor side of the Predicted box (backend/features/maintenance/outlook.js): when each part is
// ready, when a rising sign off time is shown, the visitors an hour and the usual answer time range.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const o = require('../../backend/features/maintenance/outlook');

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// 1 Dec 2026, 10 am in Singapore
const T0 = Date.parse('2026-12-01T02:00:00.000Z');
// a saved sign off whose four steps add up to ms
const row = (t, ms) => ({ received_at: new Date(t), line_ms: 2, gate_ms: 1, save_ms: ms - 13, reply_ms: 10 });
// n sign offs a day for the given days, each day's times from dayMs(d) with a small fixed wobble
const days = (count, n, dayMs) => Array.from({ length: count }, (_, d) =>
    Array.from({ length: n }, (_, i) => row(T0 + d * DAY + i * 60000, dayMs(d) + [0, 8, -8, 4, -4][i % 5]))).flat();

test('a sign off time is the four steps added up, and a missing step gives nothing', () => {
    assert.equal(o.signoffMs({ line_ms: 2, gate_ms: 1, save_ms: 40, reply_ms: 7 }), 50);
    assert.equal(o.signoffMs({ line_ms: 2, gate_ms: null, save_ms: 40, reply_ms: 7 }), null);
    assert.equal(o.signoffMs({ line_ms: 2, gate_ms: 1, save_ms: -1, reply_ms: 7 }), null);
});

test('sign off time: not ready below 20 sign offs or 3 days', () => {
    const none = o.signoffOutlook([]);
    assert.deepEqual([none.state, none.n, none.need, none.days], ['learning', 0, 20, 0]);
    assert.equal(o.signoffOutlook(days(2, 15, () => 100)).state, 'learning', '30 sign offs on 2 days are not enough');
    assert.equal(o.signoffOutlook(days(3, 6, () => 100)).state, 'learning', '18 sign offs on 3 days are not enough');
    assert.equal(o.signoffOutlook(days(3, 7, () => 100)).state, 'steady');
});

test('sign off time: a flat history is steady, with its median and 9 in 10 time', () => {
    const out = o.signoffOutlook(days(8, 5, () => 100));
    assert.equal(out.state, 'steady');
    assert.equal(out.median, 100);
    assert.equal(out.p90, 108);
});

test('sign off time: a steady rise is shown, with a range that holds the true rise', () => {
    const out = o.signoffOutlook(days(10, 5, (d) => 100 + 20 * d));
    assert.equal(out.state, 'rising');
    assert.equal(out.msPerDay, 20);
    assert.ok(out.lowPerDay > 0 && out.lowPerDay <= 20 && out.highPerDay >= 20, `range ${out.lowPerDay} to ${out.highPerDay}`);
    assert.equal(out.inAhead, 100 + 20 * 9 + 20 * 14, 'the line 14 days after the last day');
    assert.ok(out.lineMiss < out.flatMiss, `line ${out.lineMiss} beats flat ${out.flatMiss}`);
    assert.equal(out.tried, 7);
});

test('sign off time: a clean rise over too few replayed days is not called a rise yet', () => {
    // 9 days: 3 to fit the line and only 6 replayed, one short of the 7 needed
    const out = o.signoffOutlook(days(9, 5, (d) => 100 + 20 * d));
    assert.equal(out.state, 'steady');
    assert.equal(o.TREND_MIN_REPLAYED, 7);
});

test('sign off time: one slow day at the end is not called a rise', () => {
    // flat for 9 days, then one bad day: the line guesses the past no better than the median
    const out = o.signoffOutlook(days(10, 5, (d) => (d === 9 ? 400 : 100)));
    assert.equal(out.state, 'steady');
});

test('sign off time: a rise that swings up and down too much is not called a rise', () => {
    const out = o.signoffOutlook(days(8, 5, (d) => 100 + 3 * d + (d % 2 ? 150 : -150)));
    assert.equal(out.state, 'steady');
});

test('sign off time: days with under 3 sign offs do not count toward the trend', () => {
    // 3 flat days of 5 sign offs pass the gate, then 8 days of only 2 sign offs that rise fast: counted, they would
    // be a clear rise
    const flat = days(3, 5, () => 100);
    const thin = days(8, 2, (d) => 150 + 60 * d).map((r) => ({ ...r, received_at: new Date(r.received_at.getTime() + 3 * DAY) }));
    const out = o.signoffOutlook([...flat, ...thin]);
    assert.deepEqual([out.state, out.n, out.days], ['steady', 31, 11]);
});

// sign offs at the given Singapore hours on each of count days
const arrivals = (count, hours) => Array.from({ length: count }, (_, d) =>
    hours.map((h, i) => new Date(Date.parse('2026-12-01T00:00:00.000Z') - 8 * HOUR + d * DAY + h * HOUR + i * 1000))).flat();

test('visitors: not ready below 5 days or 30 sign offs', () => {
    const now = T0;
    assert.equal(o.visitorOutlook(arrivals(4, Array(10).fill(10)), now).state, 'learning', '40 sign offs on 4 days');
    assert.equal(o.visitorOutlook(arrivals(5, [10, 11, 12, 13, 14]), now).state, 'learning', '25 sign offs on 5 days');
    const none = o.visitorOutlook([], now);
    assert.deepEqual([none.state, none.n, none.days, none.need, none.needDays], ['learning', 0, 0, 30, 5]);
});

// health rounds every 5 minutes over count days from the first arrival day, minus the ones skip names; down marks a
// round that saw the kiosk or the database down
const START = Date.parse('2026-12-01T00:00:00.000Z') - 8 * HOUR;
const at = (d, h, m = 0) => START + d * DAY + h * HOUR + m * 60000;
const rounds = (count, { skip = () => false, down = () => false } = {}) => {
    const out = [];
    for (let t = START; t < START + count * DAY; t += 5 * 60000) if (!skip(t)) out.push({ t, down: down(t) });
    return out;
};
// is t inside day d's hour h, from minute from to minute to
const within = (t, d, h, from = 0, to = 60) => t >= at(d, h, from) && t < at(d, h, to);

test('visitors: the usual count for this hour in Singapore, and the busiest hour', () => {
    // 6 days: four at 10 am, one at 3 pm
    const out = o.visitorOutlook(arrivals(6, [10, 10, 10, 10, 15]), T0, rounds(6));
    assert.equal(out.hour, 10, 'T0 is 10 am in Singapore');
    assert.equal(out.state, 'ready');
    assert.deepEqual([out.usual, out.low, out.high, out.watchedDays, out.leftDays], [4, 4, 4, 6, 0]);
    assert.deepEqual([out.busiestHour, out.busiestUsual], [10, 4]);
    const later = o.visitorOutlook(arrivals(6, [10, 10, 10, 10, 15]), T0 + 2 * HOUR, rounds(6));
    assert.deepEqual([later.hour, later.usual], [12, 0], 'a watched quiet hour is 0, not left out');
});

test('visitors: an hour the health rounds did not watch is left out, not counted as 0', () => {
    const times = arrivals(6, [10, 10, 10, 10, 15]);
    const noon = T0 + 2 * HOUR;
    const gap = (days) => rounds(6, { skip: (t) => days.some((d) => within(t, d, 12)) });
    const two = o.visitorOutlook(times, noon, gap([0, 1]));
    assert.deepEqual([two.state, two.watchedDays, two.leftDays, two.usual], ['unwatched', 4, 2, undefined], 'only 4 watched days: no count at all');
    const one = o.visitorOutlook(times, noon, gap([0]));
    assert.deepEqual([one.state, one.watchedDays, one.leftDays, one.usual], ['ready', 5, 1, 0]);
    const none = o.visitorOutlook(times, noon, []);
    assert.deepEqual([none.state, none.watchedDays, none.leftDays], ['unwatched', 0, 6], 'no rounds at all: nothing was watched');
    assert.equal(o.visitorOutlook(times, noon).state, 'unwatched', 'no rounds given is not watched either');
});

test('visitors: an hour with down time or under 45 watched minutes is left out', () => {
    const times = arrivals(6, [10, 10, 10, 10, 15]);
    const noon = T0 + 2 * HOUR;
    const downed = o.visitorOutlook(times, noon, rounds(6, { down: (t) => [0, 1].some((d) => within(t, d, 12, 30, 35)) }));
    assert.deepEqual([downed.state, downed.watchedDays], ['unwatched', 4], 'one down round leaves its hour out');
    // the round at 11:55 counts until 12:10, so 12:00 to 12:30 missing leaves 40 minutes and 12:00 to 12:20 leaves 50
    const forty = o.visitorOutlook(times, noon, rounds(6, { skip: (t) => [0, 1].some((d) => within(t, d, 12, 0, 30)) }));
    assert.deepEqual([forty.state, forty.watchedDays], ['unwatched', 4]);
    const fifty = o.visitorOutlook(times, noon, rounds(6, { skip: (t) => [0, 1].some((d) => within(t, d, 12, 0, 20)) }));
    assert.deepEqual([fifty.state, fifty.watchedDays], ['ready', 6]);
});

test('visitors: days older than the System Health keep time are not counted, not left out', () => {
    const times = arrivals(6, [10, 10, 10, 10, 15]);
    const noon = at(6, 12);
    const short = o.visitorOutlook(times, noon, rounds(7), 3);
    assert.deepEqual([short.state, short.watchedDays, short.leftDays, short.oldDays, short.keptDays], ['unwatched', 3, 0, 3, 3], 'kept 3 days: days 0 to 2 are too old');
    const full = o.visitorOutlook(times, noon, rounds(7), 30);
    assert.deepEqual([full.state, full.watchedDays, full.leftDays, full.oldDays, full.keptDays], ['ready', 6, 0, 0, 30]);
    assert.equal(o.visitorOutlook(times, noon, rounds(7), 90).keptDays, 30, 'never more than the 30 days read');
    assert.equal(o.visitorOutlook(times, noon, rounds(7)).keptDays, 30, 'no keep time given is the full window');
    assert.equal(o.visitorOutlook(times, noon, rounds(7), 'x').keptDays, 30);
});

test('visitors: the busiest hour only counts hours with 5 watched days', () => {
    // 6 days: two at 10 am, six at 3 pm
    const times = arrivals(6, [10, 10, 15, 15, 15, 15, 15, 15]);
    const all = o.visitorOutlook(times, T0, rounds(6));
    assert.deepEqual([all.busiestHour, all.busiestUsual], [15, 6]);
    const thin = o.visitorOutlook(times, T0, rounds(6, { skip: (t) => [0, 1].some((d) => within(t, d, 15)) }));
    assert.deepEqual([thin.state, thin.usual, thin.busiestHour, thin.busiestUsual], ['ready', 2, 10, 2], '3 pm was watched on 4 days only');
});

// hourly check rows for both checks: perHour readings an hour for hours, with ms from msOf(hourIndex)
const checks = (hours, msOf, now = T0) => Array.from({ length: hours }, (_, i) => ['database', 'kiosk'].map((key) =>
    ({ check_key: key, checked_at: new Date(now - (i + 0.5) * HOUR), latency_ms: msOf(i) }))).flat();

test('answer times: not ready below 48 hours of checks in the past 7 days', () => {
    const out = o.serviceOutlook(checks(47, () => 20), T0);
    assert.equal(out.state, 'learning');
    assert.equal(out.checks.database.hours, 47);
    assert.equal(o.serviceOutlook(checks(48, () => 20), T0).state, 'ready');
});

test('answer times: the range of the hourly medians, and how often the range held', () => {
    // 14 days of hours that cycle through 10 to 19 ms
    const out = o.serviceOutlook(checks(14 * 24, (i) => 10 + (i % 10)), T0);
    assert.equal(out.state, 'ready');
    assert.deepEqual([out.checks.database.low, out.checks.database.usual, out.checks.database.high], [10, 14, 18]);
    for (const c of [out.checks.database, out.checks.kiosk]) {
        assert.ok(c.tried > 0 && c.held <= c.tried && c.held / c.tried > 0.7, `held ${c.held} of ${c.tried}`);
    }
    // a spike reading does not move the hour's median
    const spiky = checks(7 * 24, () => 20).concat([{ check_key: 'database', checked_at: new Date(T0 - 1.2 * HOUR), latency_ms: 9000 },
        { check_key: 'database', checked_at: new Date(T0 - 1.4 * HOUR), latency_ms: 21 }]);
    assert.equal(o.serviceOutlook(spiky, T0).checks.database.high, 20);
    // rows of other checks and unreadable rows are left out
    const odd = checks(48, () => 20).concat([{ check_key: 'email', checked_at: new Date(T0), latency_ms: 5 }, { check_key: 'database', checked_at: 'x', latency_ms: 5 }]);
    assert.equal(o.serviceOutlook(odd, T0).checks.database.usual, 20);
});

test('answer times: the replay counts held and tried for each check, and beats the hour before only when it guessed closer', () => {
    // 14 days of hourly rows. The database is a flat 20 ms with one 50 ms hour at the end; the kiosk swings 10, 30, 10, 30
    const rows = Array.from({ length: 14 * 24 }, (_, i) => [
        { check_key: 'database', checked_at: new Date(T0 - (i + 0.5) * HOUR), latency_ms: i === 0 ? 50 : 20 },
        { check_key: 'kiosk', checked_at: new Date(T0 - (i + 0.5) * HOUR), latency_ms: i % 2 ? 30 : 10 }]).flat();
    const out = o.serviceOutlook(rows, T0);
    assert.equal(out.state, 'ready');
    assert.equal(out.held, undefined, 'the two checks are not added up');
    // the 167 hours of the past 7 days each have a full 7 days before them, and the hour before them
    const db = out.checks.database;
    assert.deepEqual([db.held, db.tried, db.compared], [166, 167, 167], 'only the 50 ms hour fell outside 20 to 20 ms');
    assert.deepEqual([db.usualMiss, db.lastMiss, db.beats], [0.2, 0.2, false], 'a tie goes to the simplest guess');
    const kiosk = out.checks.kiosk;
    assert.deepEqual([kiosk.held, kiosk.tried, kiosk.compared], [167, 167, 167]);
    assert.equal(kiosk.lastMiss, 20, 'the hour before is always 20 ms off');
    assert.ok(kiosk.usualMiss < 20 && kiosk.beats === true, `the middle was off by ${kiosk.usualMiss} ms`);
    // a smooth climb is guessed better by the hour before, so the range is not a forecast
    const climb = Array.from({ length: 14 * 24 }, (_, i) => ['database', 'kiosk'].map((key) =>
        ({ check_key: key, checked_at: new Date(T0 - (i + 0.5) * HOUR), latency_ms: 400 - i }))).flat();
    const up = o.serviceOutlook(climb, T0).checks.database;
    assert.deepEqual([up.lastMiss, up.beats], [1, false]);
    assert.ok(up.usualMiss > 1);
});

test('answer times: a middle that guessed closer over too few compared hours does not beat the hour before', () => {
    // only every other hour has a row, except the newest 12 hours, so only 12 hours have the hour before them
    const rows = [];
    for (let i = 0; i < 14 * 24; i++) {
        if (i >= 12 && i % 2) continue;
        for (const key of ['database', 'kiosk']) rows.push({ check_key: key, checked_at: new Date(T0 - (i + 0.5) * HOUR), latency_ms: i % 2 ? 30 : 10 });
    }
    const out = o.serviceOutlook(rows, T0);
    assert.equal(out.needCompared, 48);
    const k = out.checks.kiosk;
    assert.equal(k.compared, 12);
    assert.ok(k.usualMiss < k.lastMiss, `the middle was off by ${k.usualMiss} ms against ${k.lastMiss} ms`);
    assert.equal(k.beats, false, '12 compared hours are fewer than the 48 needed');
});

test('load reads the three tables with the time asked for', async () => {
    const seen = [];
    const run = async (sql, params) => {
        seen.push([sql.split(/\s+/).slice(0, 8).join(' '), params[0].getTime()]);
        if (/submission_traces/.test(sql)) return [];
        if (/FROM feedback/.test(sql)) return [{ created_at: new Date(T0) }];
        if (/checked_at AS at/.test(sql)) return [];
        return checks(48, () => 20);
    };
    const out = await o.load({ run, now: T0 });
    assert.equal(seen.length, 4);
    assert.ok(seen.some(([sql]) => /checked_at AS at/.test(sql)), 'the health rounds are read for the visitors part');
    assert.ok(seen.every(([, t]) => t === T0));
    assert.deepEqual([out.signoff.state, out.visitors.n, out.service.state], ['learning', 1, 'ready']);
});

test('the newest answer is kept 10 minutes, a slow read gives the last answer and a failed read is tried again', async () => {
    let now = 0;
    let reads = 0;
    let fail = false;
    const read = async () => {
        reads++;
        if (fail) throw new Error('down');
        return { n: reads };
    };
    const current = o.outlooker({ read, clock: () => now, waitMs: 50 });
    assert.deepEqual(await current(), { n: 1 });
    now = o.CACHE_MS - 1;
    assert.deepEqual(await current(), { n: 1 });
    assert.equal(reads, 1);
    now = o.CACHE_MS + 1;
    fail = true;
    assert.deepEqual(await current(), { n: 1 }, 'a failed read keeps the last answer');
    now += 1000;
    assert.equal(reads, 2, 'and is not read again at once');
    const slow = o.outlooker({ read: () => new Promise(() => {}), clock: () => 0, waitMs: 20 });
    assert.equal(await slow(), null, 'a read that never ends gives the last answer, none yet');
});
// <Jun Kai end>
