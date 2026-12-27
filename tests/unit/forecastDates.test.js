// Owner: Role 3, Jun Kai.
// Unit tests for the dates of a forecast that is shown again without a new reading: the disk forecast keeps the dates
// it was made from (predict.js, windows.js, archiveRoom.js, hardware/routes.js) and says when it is old, and the sign
// offs of an hour are never called "this hour" once the hour is over (outlook.js). The words are read from the real
// page files. The clock is moved by the tests and nothing here reaches MySQL. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

process.env.TZ = 'Asia/Singapore';
const root = (name) => path.join(__dirname, '..', '..', name);
const feature = (name) => root('backend/features/' + name);
const predict = require(feature('maintenance/predict'));
const windows = require(feature('maintenance/windows'));
const outlook = require(feature('maintenance/outlook'));
const archiveRoom = require(feature('maintenance/archiveRoom'));
const forecast = require(feature('hardware/forecast'));
const diskAnswer = require('./helpers/diskAnswer');

const HOUR = 3600000;
const DAY = 24 * HOUR;
// 25 Dec 2026, 10 am in Singapore: 8 days of hourly readings end here, with 18 GB free and about 3 GB more a day
const LAST = Date.parse('2026-12-25T02:00:00.000Z');
const TOTAL = 141.8;
const readings = (end = LAST, perDay = 3) => Array.from({ length: 193 }, (_, i) => ({
    t: end - (192 - i) * HOUR, v: Math.round((100 + (perDay * i) / 24 + 0.2 * (Math.floor(i / 24) % 2 ? 1 : -1)) * 10) / 10
}));

const box = { mtClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)), uiIcon: () => '', INCIDENTS_LIST_LIMIT: 500, miEsc: String, sessionStorage: { getItem: () => 'system_admin' } };
const words = vm.runInNewContext(fs.readFileSync(root('frontend/admin/js/maintenanceTimeline.js'), 'utf8') +
    '\n;({ mtlDisk, mtlVisitors, mtlWindow, mtlRoom, mtlWin, mtlRoomState });', box, { filename: 'maintenanceTimeline.js' });
const plain = (html) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

// a predictor whose clock and database the test moves
function disk({ points = readings(), totalGb = TOTAL } = {}) {
    const f = { now: LAST, points, down: false, hang: false, reads: 0 };
    const current = predict.predictor({
        clock: () => f.now, waitMs: 10,
        load: () => { f.reads++; return f.hang ? new Promise(() => {}) : f.down ? Promise.reject(new Error('down')) : Promise.resolve({ points: f.points, totalGb }); }
    });
    f.at = (ms) => { f.now = LAST + ms; return current(); };
    f.card = (d) => plain(words.mtlDisk(d));
    return f;
}
const windowFor = (d, now, evidence = null) => windows.recommend({ now, hours: 2, list: null, evidence, archiveRuns: [], disk: d });

test('a disk forecast that could not be read again keeps its dates, and one day later it is one day shorter', async () => {
    const f = disk();
    const first = await f.at(0);
    assert.deepEqual([first.days, first.daysLow, first.daysHigh], [6, 5, 7]);
    assert.match(f.card(first), /Rough range 5 to 7 days , Wed 30 Dec to Fri 1 Jan/);
    const deadline = windowFor(first, f.now).fullAt;
    f.down = true;
    const later = await f.at(DAY);
    assert.deepEqual([later.days, later.daysLow, later.daysHigh], [5, 4, 6]);
    assert.match(f.card(later), /Rough range 4 to 6 days , Wed 30 Dec to Fri 1 Jan/);
    assert.equal(windowFor(later, f.now).fullAt, deadline, 'the maintenance window keeps its deadline too');
});

// sign offs at an hour as the review found them: 8 from 3 to 4 pm, 2 from 4 to 5 pm
const at = (h, m = 0, s = 0) => Date.parse('2026-12-25T00:00:00.000Z') + (h - 8) * HOUR + m * 60000 + s * 1000;
function signOffs(now, counts = { 15: 8, 16: 2 }) {
    const times = [], rounds = [], snaps = [];
    for (let d = 1; d <= 7; d++) {
        for (const [h, n] of Object.entries(counts)) for (let i = 0; i < n; i++) times.push(new Date(at(Number(h), i + 1) - d * DAY));
    }
    for (let t = now - 8 * DAY; t <= now; t += 5 * 60000) { rounds.push({ t, down: false }); snaps.push({ at: new Date(t), meant_open: 1 }); }
    return { visitors: outlook.visitorOutlook(times, now, rounds, snaps) };
}
function hours(counts) {
    const f = { now: 0, down: false, hang: false, reads: 0 };
    const current = outlook.outlooker({
        clock: () => f.now, waitMs: 10, hourly: true,
        read: ({ now }) => { f.reads++; return f.hang ? new Promise(() => {}) : f.down ? Promise.reject(new Error('down')) : Promise.resolve(signOffs(now, counts)); }
    });
    // what GET /overview sends and the row the page makes of it
    f.at = async (now, open = { open: true }) => {
        f.now = now;
        const got = await current();
        return words.mtlVisitors(outlook.closedNow(got && got.visitors, open, f.now), f.now);
    };
    return f;
}

test('the sign offs at this hour change with the hour, not up to ten minutes later', async () => {
    const f = hours();
    const before = await f.at(at(15, 59));
    assert.deepEqual([before.name, before.value], ['Sign offs at this hour', 'about 8']);
    const after = await f.at(at(16, 1));
    assert.deepEqual([after.name, after.value], ['Sign offs at this hour', 'about 2']);
});

test('without new readings the dates never move; an old estimate says so and after 3 days it supports no window', async () => {
    const f = disk();
    const first = await f.at(0);
    f.down = true;
    const seen = [];
    for (const h of [1, 25, 27, 48, 96]) {
        const d = await f.at(h * HOUR);
        assert.deepEqual([d.measuredAt, d.madeAt, d.fullAt, d.earliestAt, d.latestAt], [first.measuredAt, first.madeAt, first.fullAt, first.earliestAt, first.latestAt]);
        const w = windowFor(d, f.now);
        seen.push([h, d.days, d.daysLow, d.daysHigh, d.stale, d.usable, w.checks.disk, w.fullAt, w.diskFrom]);
        assert.equal(d.refreshFailed, true);
        assert.equal(/Last estimate from/.test(f.card(d)), h > 26, 'a failed read with fresh readings is no news');
    }
    const full = first.earliestAt, from = first.measuredAt;
    assert.deepEqual(seen, [
        [1, 6, 5, 7, false, true, 'checked', full, null],
        [25, 5, 4, 6, false, true, 'checked', full, null],
        [27, 5, 4, 6, true, true, 'checked', full, from],
        [48, 4, 3, 5, true, true, 'checked', full, from],
        [96, 2, 1, 3, true, false, 'unknown', null, null]
    ]);
    const old = await f.at(96 * HOUR);
    assert.match(f.card(old), /^18\.0 GB was free on Fri 25 Dec The disk may be full in about 2 days\. Last estimate from Fri 25 Dec, newer readings could not be read\. Rough range 1 to 3 days , Wed 30 Dec to Fri 1 Jan\. Show details/);
    assert.match(f.card(old), /Used 124 GB of 142 GB Daily growth 3\.1 GB \(last 7 days\) Readings used 8 days up to Fri 25 Dec Time left about 2 days Rough range 1 to 3 days Actual use can change\./);
    // the reads work again: new readings, new dates
    f.down = false;
    f.points = readings(LAST + 97 * HOUR);
    const back = await f.at(98 * HOUR);
    assert.deepEqual([back.days, back.stale, back.refreshFailed, back.measuredAt], [6, false, false, new Date(LAST + 97 * HOUR).toISOString()]);
});

test('the limits: stale from 26 hours, no longer usable from 3 days, and no reading time is neither fresh nor usable', () => {
    const age = (ms) => { const a = forecast.ageOf({ measuredAt: new Date(LAST).toISOString() }, LAST + ms); return [a.stale, a.usable]; };
    assert.deepEqual([age(26 * HOUR - 1), age(26 * HOUR), age(3 * DAY - 1), age(3 * DAY)], [[false, true], [true, true], [true, true], [true, false]]);
    assert.deepEqual(forecast.ageOf(null, LAST), { stale: true, usable: false, due: false, passed: false });
    const full = { measuredAt: new Date(LAST).toISOString(), fullAt: new Date(LAST).toISOString() };
    const fresh = forecast.ageOf(full, LAST + HOUR);
    assert.deepEqual([fresh.due, fresh.passed], [false, false], 'a disk that is full by fresh readings is full, not over');
    assert.equal(forecast.dateAfter(null, 3), null);
    assert.ok(Number.isFinite(Date.parse(forecast.dateAfter(new Date(LAST).toISOString(), 1e12))), 'a growth of almost zero still gives a date');
    assert.equal(windowFor({ state: 'filling', days: 2, daysLow: 1 }, LAST).checks.disk, 'unknown', 'days without dates are not counted from now');
    assert.equal(windowFor({ state: 'filling', days: 2, daysLow: 1, measuredAt: new Date(LAST).toISOString() }, LAST).checks.disk, 'unknown');
});

test('a read that works but brings only old readings is old too, and says that newer ones are not available', async () => {
    const f = disk();
    const d = await f.at(2 * DAY);
    assert.deepEqual([d.days, d.stale, d.refreshFailed], [4, true, false]);
    assert.match(f.card(d), /Last estimate from Fri 25 Dec, newer readings are not available\./);
    const steady = disk({ points: readings(LAST, -1), totalGb: 200 });
    assert.match(steady.card(await steady.at(2 * DAY)), /The disk is not growing\. Last estimate from Fri 25 Dec, newer readings are not available\. Used space went down by .* over the 8 days before that\.$/);
    assert.equal(windowFor(await steady.at(4 * DAY), steady.now).checks.disk, 'unknown', 'not growing four days ago is no clearance now');
});

test('an old estimate whose date is over says that it is over, never that the disk is full within a day', async () => {
    const f = disk();
    await f.at(0);
    f.down = true;
    const d = await f.at(7 * DAY);
    assert.deepEqual([d.days, d.daysLow, d.daysHigh, d.passed], [0, 0, 0, true]);
    assert.match(f.card(d), /was free on Fri 25 Dec The estimated full date has passed\. Last estimate from Fri 25 Dec, newer readings could not be read\. It was estimated to be full around Thu 31 Dec \./);
    assert.ok(!/within a day/.test(f.card(d)));
});

test('an old estimate is over only when its whole range is over', async () => {
    const day = (n) => new Date(LAST + n * DAY).toISOString();
    const age = (disk, ms) => { const a = forecast.ageOf({ measuredAt: day(0), ...disk }, LAST + ms); return [a.due, a.passed]; };
    const range = { fullAt: day(1), earliestAt: day(1), latestAt: day(2) };
    assert.deepEqual([age(range, 26 * HOUR), age(range, 2 * DAY - 1), age(range, 2 * DAY)], [[true, false], [true, false], [true, true]]);
    assert.deepEqual(age({ ...range, latestAt: null }, 30 * DAY), [true, false], 'the growth was too uneven for a last date');
    // without a range the days are rounded to whole ones, so the date can be half a day early
    assert.deepEqual([age({ fullAt: day(1) }, 36 * HOUR - 1), age({ fullAt: day(1) }, 36 * HOUR)], [[true, false], [true, true]]);
    // 4.2 GB free at 3 GB a day: 1.4 days, so 26 hours later it is not known whether the disk is full
    const f = disk({ totalGb: 123.5 + 4.2 });
    const first = await f.at(0);
    assert.deepEqual([first.days, first.daysHigh], [1, 2]);
    f.down = true;
    const card = f.card(await f.at(26 * HOUR));
    assert.match(card, /The disk may be full by now\. Last estimate from Fri 25 Dec, newer readings could not be read\. It was estimated to be full around Sat 26 Dec , at the latest Sun 27 Dec\./);
    assert.match(f.card(await f.at(2 * DAY)), /The estimated full date has passed\./);
    assert.match(f.card({ ...(await f.at(26 * HOUR)), latestAt: null, daysHigh: null }), /around Sat 26 Dec \. Show details/, 'no last date, so none is named');
});

test('a far date that comes near without new readings is no longer called far', async () => {
    const f = disk({ totalGb: 123.5 + 54 });
    const far = await f.at(0);
    assert.equal(far.state, 'far');
    f.down = true;
    const near = await f.at(4 * DAY);
    assert.ok(near.daysLow <= 14, String(near.daysLow));
    assert.equal(near.state, 'filling');
});

test('the speed of the newest 24 hours is the answer only while an incident about that rise is open', async () => {
    // 3 GB a day for a week and 5 GB in the last 24 hours, with 18 GB free
    const points = readings().map((p) => ({ ...p, v: p.v - 2 + 2 * Math.max(0, 1 - (LAST - p.t) / DAY) }));
    const ask = (rise) => predict.predictor({ clock: () => LAST, load: async () => ({ points, totalGb: TOTAL }), rise })().then((d) => [d.left.kind, d.left.text]);
    assert.deepEqual(await ask(async () => true), ['rise', 'about 4 days']);
    const days = await ask(async () => false);
    assert.equal(days[0], 'days');
    assert.deepEqual(await ask(async () => { throw new Error('the list could not be read'); }), days);
    // a day without a reading: nobody knows the speed of now
    assert.equal(predict.atNow(predict.diskOutlook(points, TOTAL, LAST), LAST + 27 * HOUR).left.rise, undefined);
});

test('a slow read gives the last answer with its own dates, and the late answer is used once it is there', async () => {
    const f = disk();
    const first = await f.at(0);
    f.hang = true;
    const slow = await f.at(DAY);
    assert.deepEqual([slow.days, slow.fullAt, slow.refreshFailed], [5, first.fullAt, true]);
    let answer;
    const late = predict.predictor({ clock: () => LAST + 5 * 60000, waitMs: 10, load: () => new Promise((resolve) => { answer = resolve; }) });
    assert.equal(await late(), null);
    answer({ points: readings(), totalGb: TOTAL });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([(await late()).days, (await late()).refreshFailed], [6, false]);
});

test('after a restart with a database that does not answer there is no forecast, not an old one', async () => {
    const f = disk();
    f.down = true;
    assert.equal(await f.at(0), null);
    assert.match(f.card(null), /^The disk forecast is not available\./);
    assert.equal(windowFor(null, LAST).checks.disk, 'unknown');
});

test('a clock that was set back adds no days and the readings are read again at once', async () => {
    const f = disk();
    await f.at(0);
    f.down = true;
    const d = await f.at(-3 * DAY);
    assert.deepEqual([d.days, d.daysLow, d.daysHigh, f.reads], [6, 5, 7, 2]);
});

test('the archive room keeps its two full dates and drops them after 3 days', async () => {
    const f = disk();
    const part = { enabled: true, keep: { amount: 12, unit: 'months' } };
    let down = false;
    const current = archiveRoom.reader({
        readSettings: () => ({ feedback: part, lostFound: part, deleteAfterArchive: true, folder: '' }),
        criteriaOf: () => ({ types: ['feedback'] }),
        runPreview: async () => { if (down) throw new Error('down'); return { counts: { feedback: 4 }, photoBytes: 7 * 1024 ** 3, estimatedBytes: 1024 ** 3 }; },
        defaultFolder: () => root(''), diskNow: () => f.at(f.now - LAST), uploads: async () => null, busy: () => false, clock: () => f.now
    });
    const row = async (ms) => {
        f.now = LAST + ms;
        const r = await current();
        Object.assign(words.mtlRoomState, { data: r, failed: false, denied: false });
        return [r.leftNow && r.leftNow.days, r.leftAfter && r.leftAfter.days, plain(words.mtlRoom().more)];
    };
    const first = await row(0);
    assert.deepEqual(first.slice(0, 2), [6, 8]);
    assert.match(first[2], /moves from full in about 6 days to about 8 days/);
    down = true;
    assert.deepEqual((await row(DAY)).slice(0, 2), [5, 7]);
    const stale = await row(2 * DAY);
    assert.deepEqual(stale.slice(0, 2), [4, 6]);
    assert.match(stale[2], /from full in about 4 days to about 6 days\. Last estimate from Fri 25 Dec, newer readings are not available\./);
    const gone = await row(4 * DAY);
    assert.deepEqual(gone.slice(0, 2), [null, null]);
    assert.match(gone[2], /There is no recent disk forecast, so no full date is shown\./);
    // the limit is also kept inside the 10 minutes in which nothing is read again
    down = false;
    assert.ok(!/Last estimate/.test((await row(26 * HOUR - 60000))[2]));
    assert.match((await row(26 * HOUR + 60000))[2], /Last estimate from Fri 25 Dec/);
    const learning = { state: 'learning', measuredAt: new Date(LAST).toISOString() };
    assert.equal(archiveRoom.withDisk({ state: 'off' }, learning, LAST + 9 * DAY).diskState, 'learning');
});

test('the maintenance window row says from when an old forecast is, and that a too old one was not checked', async () => {
    const f = disk();
    const watched = Array.from({ length: 24 }, () => [1, 1, 1, 1, 1]); // five past days for every hour, so a time is recommended
    const row = async (ms) => { const d = await f.at(ms); words.mtlWin.data = windowFor(d, f.now, watched); return plain(words.mtlWindow().more); };
    assert.match(await row(0), /it ends before the disk is forecast to fill \(Wed 30 Dec\)\./);
    assert.match(await row(2 * DAY), /forecast to fill \(Wed 30 Dec, from readings up to Fri 25 Dec\)\./);
    assert.match(await row(4 * DAY), /there is no recent disk forecast, so the disk was not checked\./);
});

test('when the disk may be full before any suitable time, the maintenance window says that and no other reason', async () => {
    const f = disk({ totalGb: 123.5 + 4.2 });
    const row = (more) => { words.mtlWin.data = more; return plain(words.mtlWindow().more); };
    const evidence = Array.from({ length: 24 }, () => []), list = [];
    await f.at(0);
    f.down = true;
    const w = windows.recommend({ now: LAST + 25 * HOUR, hours: 2, list, evidence, archiveRuns: [], disk: await f.at(25 * HOUR) });
    assert.deepEqual([w.closed, w.quiet, w.notEnough.slots, w.blocked.disk > 100], [null, [], 0, true]);
    const said = row(w);
    assert.match(said, /No quiet time is ranked, because the disk may be full from Sat 26 Dec on, and no suitable open time is left before that\./);
    assert.match(said, /at no time before the disk may be full\./);
    assert.match(said, /no time after the disk is forecast to fill is recommended \(Sat 26 Dec\)/);
    assert.ok(!/Each open hour needs|it ends before|in the next 7 days/.test(said), said);
    // some hours before that date are left and only lack past days: that stays the reason
    const some = windows.recommend({ now: LAST, hours: 2, list: null, evidence, archiveRuns: [], disk: await disk({ totalGb: 123.5 + 12 }).at(0) });
    assert.ok(some.notEnough.slots > 0 && some.blocked.disk > 0);
    assert.match(row(some), /No quiet time is ranked yet\. Each open hour needs 5 past days/);
    // nothing about the disk when it rules out nothing
    assert.match(row({ ...w, blocked: { archive: 0, disk: 0 }, fullAt: null }), /at no time in the next 7 days\. No quiet time is ranked yet\./);
    // a disk that did not grow, from old readings
    const steady = disk({ points: readings(LAST, -1) });
    await steady.at(0);
    steady.down = true;
    assert.match(row(windowFor(await steady.at(2 * DAY), steady.now)), /the disk is not forecast to fill \(readings up to Fri 25 Dec\)/);
});

test('the hour turns while the database is down: the row names the hour of its number, and is tried again each minute', async () => {
    const f = hours();
    await f.at(at(15, 55));
    f.down = true;
    const kept = await f.at(at(15, 59));
    assert.deepEqual([kept.name, kept.value], ['Sign offs at this hour', 'about 8']);
    const over = await f.at(at(16, 1));
    assert.deepEqual([over.name, over.value], ['Sign offs, 3 to 4 pm', 'about 8']);
    assert.match(plain(over.more), /^This is for 3 to 4 pm\. The hour now has no number yet\. About 8 sign offs were recorded from 3 to 4 pm/);
    const reads = f.reads;
    await f.at(at(16, 1, 30));
    assert.equal(f.reads, reads, 'not at every poll');
    // the same hour of the day before is still another hour
    assert.equal((await f.at(at(15, 30) + DAY)).name, 'Sign offs, 3 to 4 pm');
    f.down = false;
    assert.deepEqual([(await f.at(at(16, 3) + DAY)).name, f.reads > reads], ['Sign offs at this hour', true]);
});

test('an answer asked for at 3:59 that comes at 4:01 belongs to the old hour, and a page left open names it too', async () => {
    let answer, now = at(15, 59), reads = 0;
    const current = outlook.outlooker({ clock: () => now, waitMs: 10, hourly: true, read: (o) => { reads++; return new Promise((resolve) => { answer = () => resolve(signOffs(o.now)); }); } });
    assert.equal(await current(), null);
    now = at(16, 1);
    answer();
    await new Promise((resolve) => setImmediate(resolve));
    const got = await current();
    assert.equal(reads, 2, 'it is read again for the new hour');
    assert.equal(outlook.closedNow(got.visitors, { open: true }, now).old, true);
    assert.equal(words.mtlVisitors(got.visitors, at(15, 59, 59)).name, 'Sign offs at this hour');
    assert.equal(words.mtlVisitors(got.visitors, at(16)).name, 'Sign offs, 3 to 4 pm');
    assert.equal(words.mtlVisitors(outlook.closedNow(got.visitors, null, now), at(15, 58)).name, 'Sign offs, 3 to 4 pm', 'a page whose clock is behind');
});

test('the hour at midnight, at the opening time and at the closing time', async () => {
    const f = hours({ 23: 6, 0: 1, 10: 5, 18: 4 });
    assert.equal((await f.at(at(23, 59))).value, 'about 6');
    assert.deepEqual([(await f.at(at(24, 0))).name, (await f.at(at(24, 0))).value], ['Sign offs at this hour', 'about 1']);
    f.down = true;
    assert.deepEqual([(await f.at(at(25, 0))).name, (await f.at(at(25, 0))).value], ['Sign offs, 12 to 1 am', 'about 1']);
    f.down = false;
    const shut = { open: false, byAdmin: false };
    assert.equal((await f.at(at(33, 59), shut)).value, 'closed now');
    assert.deepEqual([(await f.at(at(34, 0))).name, (await f.at(at(34, 0))).value], ['Sign offs at this hour', 'about 5']);
    assert.equal((await f.at(at(42, 0))).value, 'about 4');
    f.down = true;
    const closed = await f.at(at(43, 0), shut);
    assert.deepEqual([closed.name, closed.value], ['Sign offs at this hour', 'closed now'], 'an old number is not shown while closed');
});

test('the answer that the overview asks for changes with the hour', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: at(15, 59) });
    let reads = 0;
    const current = fresh(t, 'maintenance/outlook', { sidePool: () => ({ promise: () => ({ query: async () => { reads++; return [[]]; } }) }) }).current;
    await current();
    const once = reads;
    await current();
    assert.equal(reads, once);
    t.mock.timers.setTime(at(16, 1));
    assert.equal((await current()).visitors.hour, 16);
    assert.equal(reads, 2 * once);
});

// a module loaded again with this database in the place of the real one, and the modules it asks (more) with it
function fresh(t, name, exports, more = []) {
    const db = require.resolve(root('backend/core/db')), file = require.resolve(feature(name)), again = [file, ...more.map((m) => require.resolve(feature(m)))];
    const kept = [db, ...again].map((f) => [f, require.cache[f]]);
    require.cache[db] = { id: db, filename: db, loaded: true, exports };
    for (const f of again) delete require.cache[f];
    t.after(() => { for (const [f, was] of kept) if (was) require.cache[f] = was; else delete require.cache[f]; });
    return require(file);
}

// the Hardware page and the dashboard: GET /series over made up samples, with the database replaced
function series(t, points) {
    let now = LAST;
    t.mock.timers.enable({ apis: ['Date'], now });
    const rows = (sql, p) => {
        if (/AS used/.test(sql)) return points.filter((x) => x.t >= now - p[0] * 1000).filter((x) => x.t <= now || !/sampled_at <= UTC_TIMESTAMP/.test(sql)).map((x) => ({ t: x.t / 1000, used: x.v, total: x.total || TOTAL }));
        if (/AS n,/.test(sql) && /hardware_samples/.test(sql)) {
            const sums = new Map();
            for (const x of points.filter((q) => q.t >= now - p[2] * 1000)) {
                const key = Math.floor(x.t / 1000 / p[0]) * p[0], s = sums.get(key) || { t: key, n: 0, sum: 0, k: 0 };
                s.n += x.n || 60; s.sum += x.v; s.k++; s.cpu = x.cpu; s.total = Math.max(s.total || 0, x.total || TOTAL);
                sums.set(key, s);
            }
            return [...sums.values()].map((s) => ({ t: s.t, n: s.n, cpu: s.cpu, disk: 50, diskUsedGb: s.sum / s.k, diskTotalGb: s.total }));
        }
        return [{ next: null, days: 0, oldest: null, newest: null }];
    };
    const router = fresh(t, 'hardware/routes', { all: (sql, p, done) => done(null, rows(sql, p)), get: () => {}, run: () => {} }, ['maintenance/predict', 'hardware/diskPoints']);
    const handler = router.stack.find((layer) => layer.route && layer.route.path === '/series').route.stack.slice(-1)[0].handle;
    return async (ms, horizon) => {
        now = LAST + ms;
        t.mock.timers.setTime(now);
        const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; } };
        await handler({ query: { range: '24h', horizon: String(horizon) } }, res);
        assert.equal(res.code, undefined, JSON.stringify(res.body));
        return res.body.forecast;
    };
}

test('the Hardware page: after two days without a new sample the full date stays, at a short and at a long forecast', async (t) => {
    const ask = series(t, readings());
    const fresh = (await ask(0, 24)).disk;
    assert.deepEqual([fresh.daysUntilFull, fresh.stale, fresh.fullAt], [6, false, '2026-12-31T02:00:00.000Z']);
    const old = await ask(2 * DAY + HOUR, 24);
    assert.ok(old.disk, 'not "0 of 6 days recorded": ' + JSON.stringify(old.diskWait));
    assert.deepEqual([old.disk.daysUntilFull, old.disk.stale, old.disk.fullAt], [4, true, fresh.fullAt]);
    const long = (await ask(0, 720)).disk, longOld = (await ask(2 * DAY, 720)).disk;
    assert.equal(long.measuredAt, new Date(LAST).toISOString(), 'the newest hour of the last day, not the start of that day');
    assert.deepEqual([longOld.fullAt, long.daysUntilFull - longOld.daysUntilFull, long.stale, longOld.stale], [long.fullAt, 2, false, true]);
    // the kept answer of the long forecast is counted again too
    assert.equal((await ask(2 * DAY + 5 * 60000, 720)).disk.fullAt, long.fullAt);
    assert.equal((await ask(9 * DAY, 24)).disk.passed, true);
    // the disk uses the same 30 days of hourly readings at every forecast length, so 40 days later both say the same: no date
    for (const horizon of [24, 720]) assert.equal((await ask(40 * DAY, horizon)).disk, null, 'horizon ' + horizon);
});

test('the Hardware page: after the clock was set back no kept answer from a time still to come is used', async (t) => {
    const points = readings().map((p, i) => ({ ...p, cpu: i }));
    const ask = series(t, points);
    const long = await ask(0, 720), short = await ask(0, 24);
    assert.equal(long.disk.measuredAt, new Date(LAST).toISOString());
    const back = await ask(-DAY, 720), shortBack = await ask(-DAY, 24);
    assert.equal(back.disk.measuredAt, new Date(LAST - DAY).toISOString());
    assert.notDeepEqual(shortBack.replay.cpu.usual, short.replay.cpu.usual, 'the past days are read again');
});

test('the Hardware page: the first samples after a break count at once, and a reading from a time still to come never does', async (t) => {
    const back = LAST + 3 * DAY;
    const ask = series(t, [...readings(), { t: back, v: 130, n: 10 }, { t: back + 9 * DAY, v: 140 }]);
    for (const horizon of [24, 720]) {
        const disk = (await ask(3 * DAY + 10 * 60000, horizon)).disk;
        assert.deepEqual([disk.measuredAt, disk.lastUsedGb, disk.stale], [new Date(back).toISOString(), 130, false], 'horizon ' + horizon);
    }
});

test('the Hardware page and the dashboard card say from when an old estimate is, and never give 0 days for a date that is over', async () => {
    const page = vm.runInNewContext(fs.readFileSync(root('frontend/admin/js/hardware.js'), 'utf8') + '\n;({ hardwareForecastInfo, hardwareForecastFacts, hardwareDiskNext });',
        { document: { addEventListener: () => {}, getElementById: () => null }, window: { addEventListener: () => {} }, localStorage: { getItem: () => null }, console });
    const card = async (disk) => {
        const context = vm.createContext({
            window: { matchMedia: () => ({ matches: true }) }, console, setTimeout, performance, escapeHtmlSafe: String, uiIcon: () => '',
            fetch: async () => ({ ok: true, status: 200, json: async () => ({ success: true, points: [], forecast: { disk } }) })
        });
        vm.runInContext(fs.readFileSync(root('frontend/admin/js/dashboardWidgets.js'), 'utf8') + '\nthis.widgets = dashboardWidgets;', context);
        const it = { type: 'forecast', size: 'M' };
        await context.widgets.load(context.widgets.needsOf(it));
        return plain(context.widgets.html(it, { w: 400, h: 170 }, 'Disk forecast'));
    };
    const fact = (disk) => page.hardwareForecastFacts('disk', page.hardwareForecastInfo({ disk, horizonHours: 24 }), 87)[1].join(' | ');
    const at = (more) => diskAnswer({ gbPerDay: 3, days: 6, spanDays: 8, totalGb: 141.5, lastUsedGb: 123.5, freeGb: 18, passed: false, ...more }, LAST), base = at({});
    assert.equal(fact(base), 'Disk full in | About 6 days | 18 of 142 GB free');
    assert.match(await card(base), /6 days until the disk is full 18 of 142 GB free/);
    const old = at({ days: 4, stale: true });
    assert.equal(fact(old), 'Disk full in | About 4 days | Last estimate from Fri 25 Dec, newer readings are not available');
    assert.match(await card(old), /4 days until the disk is full, last estimate from 25 Dec 2026/);
    assert.deepEqual([null, base, old, at({ days: null, stale: true })].map(page.hardwareDiskNext), ['forecast not ready', 'full in about 6 days', 'last estimate: full in about 4 days', 'last estimate: not growing']);
    const over = at({ days: 0, stale: true, passed: true });
    assert.equal(page.hardwareDiskNext(over), 'last estimate: date has passed');
    assert.match(fact(over), /\| Date has passed \| Last estimate from/);
    assert.match(await card(over), /Date has passed the estimated full date is over, last estimate from 25 Dec 2026/);
});

test('the Hardware page: with the first samples of a day on a larger disk, the size is the one of that disk', async (t) => {
    const midnight = Date.parse('2026-12-26T00:00:00.000Z');
    const ask = series(t, [...readings(midnight - HOUR), { t: midnight, v: 150, n: 5, total: 500 }]);
    const disk = (await ask(midnight + 10 * 60000 - LAST, 720)).disk;
    assert.equal(disk.totalGb, 500);
    assert.ok(disk.daysUntilFull > 30, '350 GB are free: ' + JSON.stringify(disk));
});
// <Jun Kai end>
