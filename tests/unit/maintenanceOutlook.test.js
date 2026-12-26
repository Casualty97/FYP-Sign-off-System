// Owner: Role 3, Jun Kai.
// Unit tests for the visitor side of the Forecasts card (backend/features/maintenance/outlook.js): when each part is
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
// a saved sign off that took ms from the tablet's request to the save
const row = (t, ms) => ({ received_at: new Date(t), outcome: 'saved', feedback_id: 1, line_ms: 2, gate_ms: 1, save_ms: ms - 3, reply_ms: 10 });
// 20 days of 10 sign offs; from the 13th day on more and more saves take 20 seconds, 1 of 10 on that day and then one
// more each day up to 8. Their visitors had left, or got an error although the save had gone through
const lateSaves = () => Array.from({ length: 20 }, (_, d) => Array.from({ length: 10 }, (__, i) => (d >= 12 && i < Math.min(8, d - 11)
    ? { ...row(T0 + d * DAY + i * 60000, 20000), outcome: ['saved_late', 'error', 'client_gone'][i % 3], reply_ms: null }
    : row(T0 + d * DAY + i * 60000, 60 + i)))).flat();

test('sign off time: the slowest saves are the ones whose visitor had left, and they are counted', async () => {
    // through load(), with a database that keeps to the outcome the question asks for
    const rows = lateSaves();
    const run = async (sql) => (!/submission_traces/.test(sql) ? [] : /outcome = 'saved'/.test(sql) ? rows.filter((r) => r.outcome === 'saved') : rows);
    const { signoff } = await o.load({ run, now: T0 + 20 * DAY });
    assert.deepEqual([signoff.state, signoff.n, signoff.leftOut, signoff.newTime, signoff.slower], ['changed', 200, 0, 20000, true]);
});

test('sign off time: a day full of failed saves or of blocked repeats does not push the saved ones out of the read', async () => {
    const { DatabaseSync } = require('node:sqlite');
    const lite = new DatabaseSync(':memory:');
    lite.function('CONVERT_TZ', { varargs: true }, (ms) => new Date(Number(ms) + 8 * HOUR).toISOString());
    lite.exec('CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, received_at INTEGER, outcome TEXT, feedback_id INTEGER, line_ms INTEGER, gate_ms INTEGER, save_ms INTEGER)');
    const put = lite.prepare('INSERT INTO submission_traces (received_at, outcome, feedback_id, line_ms, gate_ms, save_ms) VALUES (?, ?, ?, 1, 1, ?)');
    const noon = T0 - 2 * DAY;
    for (let i = 0; i < 30; i++) put.run(noon + i * 1000, ['saved', 'saved_late', 'client_gone'][i % 3], i % 3 === 1 ? null : i + 1, 20000);
    for (let i = 0; i < 250; i++) put.run(noon + 1800000 + i * 1000, 'daily_limit', null, null);
    for (let i = 0; i < 250; i++) put.run(noon + 900000 + i * 1000, i % 2 ? 'error' : null, null, null);
    const run = async (sql, params) => {
        if (!sql.includes('submission_traces') || sql.includes('FROM feedback')) return []; // the sign offs of the visitors part
        return lite.prepare(sql.replace(/INTERVAL (\d+) DAY/g, (_, n) => String(n * DAY))).all(...params.map(Number));
    };
    const { signoff } = await o.load({ run, now: T0 });
    assert.deepEqual([signoff.n, signoff.leftOut], [30, 200], 'all 30 saved ones, and the 200 newest of the ones that were not saved');
});

// sign offs at the given Singapore hours on each of count days, from 1 Dec 2026
const START = Date.parse('2026-12-01T00:00:00.000Z') - 8 * HOUR;
const at = (d, h, m = 0) => START + d * DAY + h * HOUR + m * 60000;
const arrivals = (count, hours, first = 0) => Array.from({ length: count }, (_, d) =>
    hours.map((h, i) => new Date(at(first + d, h) + i * 1000))).flat();
// health rounds every 5 minutes over count days from START, minus the ones skip names; down marks a round that saw
// the kiosk or the database down
const rounds = (count, { skip = () => false, down = () => false } = {}) => {
    const out = [];
    for (let t = START; t < START + count * DAY; t += 5 * 60000) if (!skip(t)) out.push({ t, down: down(t) });
    return out;
};
// the snapshot saved with each of those rounds: meant to be open, except where closed or unknown names the time
const snaps = (count, { closed = () => false, unknown = () => false } = {}) => rounds(count)
    .map((r) => ({ at: new Date(r.t), meant_open: unknown(r.t) ? null : closed(r.t) ? 0 : 1 }));
// is t inside day d's hour h, from minute from to minute to
const within = (t, d, h, from = 0, to = 60) => t >= at(d, h, from) && t < at(d, h, to);
// 7 days of rounds and snapshots, and now on the 8th day at 10 am in Singapore
const NOW = at(7, 10);
const seven = { rounds: rounds(7), snaps: snaps(7) };

test('visitors: not ready below 5 days or 30 sign offs in the past 9 days', () => {
    assert.equal(o.visitorOutlook(arrivals(4, Array(10).fill(10)), NOW, seven.rounds, seven.snaps).state, 'learning', '40 sign offs on 4 days');
    assert.equal(o.visitorOutlook(arrivals(5, [10, 11, 12, 13, 14]), NOW, seven.rounds, seven.snaps).state, 'learning', '25 sign offs on 5 days');
    const none = o.visitorOutlook([], NOW);
    assert.deepEqual([none.state, none.n, none.days, none.need, none.needDays, none.spanDays], ['learning', 0, 0, 30, 5, 8]);
    const old = o.visitorOutlook(arrivals(6, [10, 10, 10, 10, 15], -10), NOW, seven.rounds, seven.snaps);
    assert.deepEqual([old.state, old.n], ['learning', 0], 'sign offs older than the 9 days read are not counted');
});

test('visitors: the usual count for this hour in Singapore, an open day with none counts as 0, and the busiest hour', () => {
    // 6 days: four at 10 am, one at 3 pm; the 7th day was open and watched with no sign off
    const times = arrivals(6, [10, 10, 10, 10, 15]);
    const out = o.visitorOutlook(times, NOW, seven.rounds, seven.snaps);
    assert.equal(out.hour, 10, 'NOW is 10 am in Singapore');
    assert.equal(out.state, 'ready');
    assert.deepEqual([out.usual, out.low, out.high, out.watchedDays], [4, 0, 4, 7]);
    assert.deepEqual([out.busiestHour, out.busiestUsual], [10, 4]);
    const later = o.visitorOutlook(times, NOW + 2 * HOUR, seven.rounds, seven.snaps);
    assert.deepEqual([later.hour, later.usual, later.watchedDays], [12, 0, 7], 'a watched open quiet hour is 0, not left out');
});

test('visitors: an hour the kiosk was meant to be closed is left out, never counted as 0', () => {
    const times = arrivals(6, [10, 10, 10, 10, 15]);
    const closedOn = (days) => snaps(7, { closed: (t) => days.some((d) => within(t, d, 10)) });
    const quietClosed = o.visitorOutlook(times, NOW, seven.rounds, closedOn([6]));
    assert.deepEqual([quietClosed.state, quietClosed.usual, quietClosed.low, quietClosed.watchedDays], ['ready', 4, 4, 6], 'the closed day with no sign off is not a 0');
    const three = o.visitorOutlook(times, NOW, seven.rounds, closedOn([0, 1, 2]));
    assert.deepEqual([three.state, three.watchedDays, three.usual], ['unwatched', 4, undefined], 'only 4 open days: no count at all');
    const two = o.visitorOutlook(times, NOW, seven.rounds, closedOn([0, 1]));
    assert.deepEqual([two.state, two.watchedDays, two.usual], ['ready', 5, 4]);
    const partly = o.visitorOutlook(times, NOW, seven.rounds, snaps(7, { closed: (t) => [0, 1, 2].some((d) => within(t, d, 10, 0, 10)) }));
    assert.deepEqual([partly.state, partly.watchedDays], ['unwatched', 4], 'an hour closed for its first 10 minutes is left out too, though 50 open minutes were watched');
});

test('visitors: an hour with no known open state is left out', () => {
    const times = arrivals(6, [10, 10, 10, 10, 15]);
    const unknown = o.visitorOutlook(times, NOW, seven.rounds, snaps(7, { unknown: (t) => [0, 1, 2].some((d) => within(t, d, 10)) }));
    assert.deepEqual([unknown.state, unknown.watchedDays], ['unwatched', 4], 'a snapshot that did not read the open state');
    const none = o.visitorOutlook(times, NOW, seven.rounds, []);
    assert.deepEqual([none.state, none.watchedDays], ['unwatched', 0], 'no snapshots at all');
    const table = o.visitorOutlook(times, NOW, seven.rounds, null);
    assert.deepEqual([table.state, table.watchedDays], ['unwatched', 0], 'no snapshots table yet');
});

test('visitors: an hour the health rounds did not watch, with down time or under 45 watched minutes is left out', () => {
    const times = arrivals(6, [10, 10, 10, 10, 15]);
    const skip = (days, from, to) => rounds(7, { skip: (t) => days.some((d) => within(t, d, 10, from, to)) });
    assert.deepEqual([o.visitorOutlook(times, NOW, skip([0, 1, 2]), seven.snaps)].map((x) => [x.state, x.watchedDays])[0], ['unwatched', 4], 'no rounds');
    assert.deepEqual([o.visitorOutlook(times, NOW, [], seven.snaps)].map((x) => [x.state, x.watchedDays])[0], ['unwatched', 0], 'no rounds at all');
    assert.equal(o.visitorOutlook(times, NOW, undefined, seven.snaps).state, 'unwatched', 'no rounds given is not watched either');
    const downed = o.visitorOutlook(times, NOW, rounds(7, { down: (t) => [0, 1, 2].some((d) => within(t, d, 10, 30, 35)) }), seven.snaps);
    assert.deepEqual([downed.state, downed.watchedDays], ['unwatched', 4], 'one down round leaves its hour out');
    // the round at 9:55 counts until 10:10, so 10:00 to 10:30 missing leaves 40 minutes and 10:00 to 10:20 leaves 50
    const forty = o.visitorOutlook(times, NOW, skip([0, 1, 2], 0, 30), seven.snaps);
    assert.deepEqual([forty.state, forty.watchedDays], ['unwatched', 4]);
    const fifty = o.visitorOutlook(times, NOW, skip([0, 1, 2], 0, 20), seven.snaps);
    assert.deepEqual([fifty.state, fifty.watchedDays], ['ready', 7]);
});

test('visitors: one afternoon of a load test does not name the busiest hour, and no more days are counted than the row names', () => {
    const usualDays = arrivals(7, [10, 10, 11, 11, 11, 11, 11, 14, 14]);
    const loaded = [...usualDays, ...Array.from({ length: 200 }, (_, i) => new Date(at(4, 14) + i * 1000))];
    const out = o.visitorOutlook(loaded, NOW, seven.rounds, seven.snaps);
    assert.deepEqual([out.busiestHour, out.busiestUsual, out.usual], [11, 5, 2]);
    // the snapshots of a ninth day are still there when the cleaning has not run for a day
    const late = o.visitorOutlook(arrivals(9, [10, 10, 11, 11]), at(9, 10, 30), rounds(9), snaps(9));
    assert.deepEqual([late.watchedDays, late.spanDays], [8, 8]);
});

test('visitors: the busiest hour only counts hours with 5 open, watched days', () => {
    // 6 days: two at 10 am, six at 3 pm
    const times = arrivals(6, [10, 10, 15, 15, 15, 15, 15, 15]);
    const all = o.visitorOutlook(times, NOW, seven.rounds, seven.snaps);
    assert.deepEqual([all.busiestHour, all.busiestUsual], [15, 6]);
    const thin = o.visitorOutlook(times, NOW, seven.rounds, snaps(7, { closed: (t) => [0, 1, 2].some((d) => within(t, d, 15)) }));
    assert.deepEqual([thin.state, thin.usual, thin.busiestHour, thin.busiestUsual], ['ready', 2, 10, 2], '3 pm was open on 4 days only');
});

test('visitors: while the kiosk is closed now the answer says closed instead of a count', () => {
    const ready = o.visitorOutlook(arrivals(6, [10, 10, 10, 10, 15]), NOW, seven.rounds, seven.snaps);
    assert.deepEqual(o.closedNow(ready, { open: false, opensAt: null, closedBy: 'Night' }, NOW), { state: 'closed', hour: 10, byAdmin: false });
    assert.deepEqual(o.closedNow(ready, { open: false, byAdmin: true }, NOW), { state: 'closed', hour: 10, byAdmin: true });
    assert.equal(o.closedNow(ready, { open: true }, NOW), ready, 'open: the answer as it was');
    assert.equal(o.closedNow(ready, null, NOW), ready, 'the open state could not be read: the answer as it was');
    assert.equal(o.closedNow(null, { open: false }, NOW), null, 'no answer stays no answer');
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

test('answer times: newest hours that are all slow are told, although the range of the week has not moved', () => {
    // 14 days at 10 to 19 ms, and the newest hours at 200 ms
    const lately = (slow, now = T0, ms = 200) => o.serviceOutlook(checks(14 * 24, (i) => (i < slow ? ms : 10 + (i % 10))), now).checks.database;
    const six = lately(6);
    assert.equal(six.high, 19, 'the range of the week hardly notices 6 hours');
    assert.deepEqual(six.lately, { hours: 6, since: new Date(T0 - 6 * HOUR).toISOString(), ms: 200, high: 19 });
    assert.deepEqual([0, 2, 3, 60, 7 * 24, 11 * 24].map((slow) => (lately(slow).lately || {}).hours), [undefined, undefined, 3, 60, 168, 264], 'three hours in a row, not two, and also after a week of it');
    assert.equal(lately(6, T0, 40).lately, null, 'only 21 ms over the range');
    assert.equal(lately(6, T0 + 3 * HOUR).lately, null, 'the checks stopped three hours ago: nothing is said about now');
    // one normal hour ends it, and a check that is usually slow is not slow lately
    assert.equal(o.serviceOutlook(checks(14 * 24, (i) => (i < 6 && i !== 1 ? 200 : 10)), T0).checks.database.lately, null);
    assert.equal(o.serviceOutlook(checks(14 * 24, (i) => (i % 4 ? 10 : 200)), T0).checks.database.lately, null);
    assert.equal(o.serviceOutlook(checks(14 * 24, (i) => (i < 6 ? 260 : i % 4 ? 180 : 200)), T0).checks.database.lately, null, 'not one and a half times the range');
    // fewer than 48 hours before them: there is no usual range to hold them against
    assert.equal(o.serviceOutlook(checks(50, (i) => (i < 3 ? 200 : 10)), T0).checks.database.lately, null);
    assert.equal(o.serviceOutlook(checks(52, (i) => (i < 3 ? 200 : 10)), T0).checks.database.lately.hours, 3);
    // a PC that runs on weekdays from 8 to 6 is told on the same day too
    const noon = T0 + 2 * HOUR, office = checks(14 * 24, (i) => (i < 3 ? 200 : 10), noon).filter((r) => { const d = new Date(r.checked_at.getTime() + 8 * HOUR); return d.getUTCDay() % 6 && d.getUTCHours() >= 8 && d.getUTCHours() < 18; });
    assert.equal(o.serviceOutlook(office, noon).checks.database.lately.hours, 3);
    // two of these three hours are slow every night: that is how this night always is
    assert.equal(o.serviceOutlook(checks(14 * 24, (i) => (i < 3 || [0, 1].includes(i % 24) ? 200 : 10)), T0).checks.database.lately, null);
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

test('load reads the four tables and the snapshots with the time asked for', async () => {
    const seen = [];
    const run = async (sql, params) => {
        seen.push([sql.split(/\s+/).slice(0, 8).join(' '), params[0].getTime()]);
        if (/FROM feedback/.test(sql)) return [{ created_at: new Date(T0) }];
        if (/submission_traces/.test(sql)) return [];
        if (/checked_at AS at/.test(sql)) return [];
        if (/maintenance_snapshots/.test(sql)) return [];
        return checks(48, () => 20);
    };
    const out = await o.load({ run, now: T0 });
    assert.equal(seen.length, 5);
    assert.ok(seen.some(([sql]) => /checked_at AS at/.test(sql)), 'the health rounds are read for the visitors part');
    assert.ok(seen.some(([sql]) => /maintenance_snapshots/.test(sql)), 'the snapshots are read for the visitors part');
    assert.ok(seen.every(([, t]) => t === T0));
    assert.deepEqual([out.signoff.state, out.visitors.n, out.service.state], ['learning', 1, 'ready']);
});

// the real questions about the sign offs, asked of a small SQLite database; every other table answers with no rows
function signOffDb({ traces = true } = {}) {
    const { DatabaseSync } = require('node:sqlite');
    const lite = new DatabaseSync(':memory:');
    lite.exec('CREATE TABLE feedback (id INTEGER PRIMARY KEY, created_at INTEGER)');
    if (traces) lite.exec('CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, feedback_id INTEGER UNIQUE, received_at INTEGER, outcome TEXT)');
    const run = async (sql, params) => {
        if (!/FROM feedback/.test(sql)) return [];
        if (!traces && /submission_traces/.test(sql)) throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' });
        const plain = sql.replace(/[?] - INTERVAL ([0-9]+) DAY/g, (_, days) => '? - ' + days * DAY);
        return lite.prepare(plain).all(...params.map(Number)).map((r) => ({ created_at: new Date(r.created_at) }));
    };
    return { lite, run };
}

test('a sign off that was deleted since still counts for the usual visitors, once, from its trace', async () => {
    const windows = require('../../backend/features/maintenance/windows');
    const times = arrivals(6, [10, 10, 10, 10, 15]).map(Number);
    const { lite, run } = signOffDb();
    times.forEach((t, i) => {
        lite.prepare('INSERT INTO feedback VALUES (?, ?)').run(i + 1, t + 400);
        lite.prepare('INSERT INTO submission_traces VALUES (?, ?, ?, ?)').run(i + 1, i + 1, t, 'saved');
    });
    // three rows that are no sign off of these days: not saved, seen by a wall screen only, and from before the 9 days
    lite.exec("INSERT INTO submission_traces VALUES (9001, NULL, " + (NOW - HOUR) + ", 'error'), (9002, 9002, NULL, NULL), (9003, 9003, " + (NOW - 12 * DAY) + ", 'saved')");
    const read = async () => [(await o.load({ run, now: NOW })).visitors.n, (await windows.loadRows({ run, now: NOW })).times.length];
    assert.deepEqual(await read(), [times.length, times.length], 'nothing deleted: each one counts once');
    lite.exec('DELETE FROM feedback WHERE id % 2 = 0');
    assert.equal(lite.prepare('SELECT COUNT(*) AS n FROM feedback').get().n, times.length / 2, 'half of the rows are gone');
    assert.deepEqual(await read(), [times.length, times.length], 'half of them deleted: the usual numbers stay');
    lite.exec('DELETE FROM feedback');
    assert.deepEqual(await read(), [times.length, times.length], 'all of them deleted');
});

test('without the traces table the sign offs that are left are counted, any other failure fails the read', async () => {
    const windows = require('../../backend/features/maintenance/windows');
    const { lite, run } = signOffDb({ traces: false });
    lite.exec('INSERT INTO feedback VALUES (1, ' + (NOW - HOUR) + '), (2, ' + (NOW - DAY) + ')');
    assert.equal((await windows.loadRows({ run, now: NOW })).times.length, 2);
    const gone = async (sql, params) => {
        if (/FROM feedback/.test(sql)) throw Object.assign(new Error('gone'), { code: 'PROTOCOL_CONNECTION_LOST' });
        return run(sql, params);
    };
    await assert.rejects(windows.loadRows({ run: gone, now: NOW }), /gone/);
    // the deleted ones could not be read, and the others could: a number without them would be too low and not say so
    const half = async (sql, params) => (/submission_traces/.test(sql) ? gone(sql, params) : run(sql, params));
    await assert.rejects(windows.loadRows({ run: half, now: NOW }), /gone/);
    await assert.rejects(o.load({ run: gone, now: NOW }), /gone/);
});

test('a check that found the service down has no answer time', async () => {
    const { DatabaseSync } = require('node:sqlite');
    const lite = new DatabaseSync(':memory:');
    lite.exec('CREATE TABLE health_check_results (check_key TEXT, checked_at INTEGER, latency_ms INTEGER, status TEXT)');
    const put = lite.prepare('INSERT INTO health_check_results VALUES (?, ?, ?, ?)');
    // 5 days of 20 ms, and in the last 4 hours the database is down: its checks give up after 5 seconds
    for (let i = 0; i < 120; i++) for (const key of ['database', 'kiosk']) put.run(key, NOW - (i + 0.5) * HOUR, i < 4 && key === 'database' ? 5000 : 20, i < 4 && key === 'database' ? 'down' : 'ok');
    const run = async (sql, params) => {
        if (!/latency_ms IS NOT NULL/.test(sql)) return [];
        return lite.prepare(sql.replace(/[?] - INTERVAL ([0-9]+) DAY/g, (_, n) => '? - ' + n * DAY)).all(...params.map(Number)).map((r) => ({ ...r, checked_at: new Date(r.checked_at) }));
    };
    const { database, kiosk } = (await o.load({ run, now: NOW })).service.checks;
    assert.deepEqual([database.hours, kiosk.hours, database.lately], [116, 120, null]);
});

test('load: a snapshots table that is not there yet leaves the hours unknown, any other snapshots failure fails the read', async () => {
    const runWith = (error) => async (sql) => {
        if (/maintenance_snapshots/.test(sql)) throw error;
        if (/FROM feedback/.test(sql)) return arrivals(6, [10, 10, 10, 10, 15]).map((t) => ({ created_at: t }));
        if (/checked_at AS at/.test(sql)) return [];
        return [];
    };
    const missing = await o.load({ run: runWith(Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' })), now: NOW });
    assert.deepEqual([missing.visitors.state, missing.visitors.watchedDays], ['unwatched', 0]);
    await assert.rejects(o.load({ run: runWith(Object.assign(new Error('gone'), { code: 'PROTOCOL_CONNECTION_LOST' })), now: NOW }), /gone/);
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
