// Owner: Role 3, Jun Kai.
// Unit tests for the disk forecast every page and the detector use (backend/features/hardware/diskTrend.js, asked
// through forecast.diskForecast): growth that changes, one install, clean ups, the range and when it is ready.
// The words the two pages make of it are at the end. How often it is right over many made up disks is tests/unit/diskForecastReplay.test.js. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { diskForecast, diskReady } = require('../../backend/features/hardware/forecast');
const trend = require('../../backend/features/hardware/diskTrend');
const { diskOutlook, atNow, leftOf } = require('../../backend/features/maintenance/predict');
const { detectDisk } = require('../../backend/features/aiops/detectors');

process.env.TZ = 'Asia/Singapore';
const HOUR = 3600000;
const DAY = 24 * HOUR;
const END = Date.parse('2026-12-26T02:00:00.000Z');
// hourly readings of the last days, ending at END: of(d) is the used space d days after the first one
const disk = (days, of) => Array.from({ length: days * 24 + 1 }, (_, i) => ({ t: END - (days * 24 - i) * HOUR, v: Math.round(of(i / 24) * 10) / 10 }));
const wobble = (d, gb) => gb * (Math.floor(d) % 2 ? 1 : -1);
// one step a day from a level of 100 GB on; newest: how far the newest reading is over the last daily value
function eventsOf(gbs, newest = 0) {
    let v = 100;
    const steps = gbs.map((gb, i) => ({ gb, days: 1, from: { t: i * DAY, v }, to: { t: (i + 1) * DAY, v: v += gb } }));
    return trend.events(steps, 500, v + newest);
}
// the same with the days between the readings: [gb, days] for each step
function spacedOf(list) {
    let v = 100, t = 0;
    return trend.events(list.map(([gb, days]) => ({ gb, days, from: { t, v }, to: { t: t += days * DAY, v: v += gb } })), 500, v);
}
const usualDays = (n) => Array(n).fill([2, 1]);
const ago = (iso) => Math.round((END - Date.parse(iso)) / DAY);

test('growth that sped up four days ago is not averaged away: 255 GB left is about two weeks, not 100 days', () => {
    // 1 GB a day for 26 days, then 30 GB a day: the disk is really full 8.5 days from now
    const fit = diskForecast(disk(30, (d) => 300 + Math.min(d, 26) + 30 * Math.max(0, d - 26)), 701);
    assert.ok(fit.daysUntilFull <= 17 && fit.daysLow <= 12, JSON.stringify(fit));
    assert.equal(fit.rateDays, 7);
    assert.deepEqual(fit.faster, { days: 7, gbPerDay: fit.gbPerDay, before: 1 });
    // two days later nearly the whole week is the new speed
    const later = diskForecast(disk(32, (d) => 300 + Math.min(d, 26) + 30 * Math.max(0, d - 26)), 701);
    assert.ok(Math.abs(later.daysUntilFull - 6.5) <= 2, JSON.stringify(later));
});

test('growth that stays the same is measured over all days, and growth that slowed down keeps the sooner date', () => {
    const same = diskForecast(disk(30, (d) => 300 + 5 * d), 500);
    assert.deepEqual([same.gbPerDay, same.daysUntilFull, same.rateDays, same.faster], [5, 10, 30, null]);
    const slower = diskForecast(disk(30, (d) => 300 + 10 * Math.min(d, 20) + 2 * Math.max(0, d - 20)), 1000);
    assert.equal(slower.rateDays, 30);
    assert.ok(slower.gbPerDay > 7, JSON.stringify(slower));
});

test('after a clean up the growth goes on: the space that was freed is left out and named', () => {
    // 5 GB a day, 280 GB freed on the 12th day, 25 GB a day since: 180 GB free is 7 days
    const fit = diskForecast(disk(30, (d) => (d < 12 ? 620 + 5 * d : 400 + 25 * (d - 12))), 1030);
    assert.deepEqual([fit.gbPerDay, fit.daysUntilFull, fit.cleanUps], [25, 7, 1]);
    assert.equal(fit.leftOut.length, 1);
    assert.ok(fit.leftOut[0].gb < -250 && ago(fit.leftOut[0].at) === 18, JSON.stringify(fit.leftOut));
    // a clean up over two days is told as one
    const two = diskForecast(disk(30, (d) => 600 + 5 * d - (d >= 12 ? 100 : 0) - (d >= 13 ? 100 : 0)), 1030);
    assert.deepEqual([two.gbPerDay, two.cleanUps, two.leftOut.length], [5, 1, 1]);
    assert.ok(two.leftOut[0].gb < -180);
});

test('one install is no growth, a second one is', () => {
    const one = diskForecast(disk(7, (d) => (d < 3 ? 300 : 360)), 500);
    assert.deepEqual([one.gbPerDay, one.daysUntilFull, one.leftOut.map((e) => [e.gb, ago(e.at)])], [0, null, [[60, 4]]]);
    const two = diskForecast(disk(30, (d) => 300 + (d >= 10 ? 60 : 0) + (d >= 20 ? 60 : 0)), 500);
    assert.deepEqual([Math.round(two.gbPerDay), two.leftOut], [4, []]);
    // a jump on the way does not hide the growth beside it
    const beside = diskForecast(disk(30, (d) => 300 + 4 * d + (d >= 15 ? 80 : 0)), 600);
    assert.deepEqual([beside.gbPerDay, beside.daysUntilFull], [4, 25]);
});

test('files that are there for a few hours of a day change nothing', () => {
    const fit = diskForecast(disk(14, (d) => 300 + 2 * d + (d % 1 > 0.4 && d % 1 < 0.7 ? 90 : 0)), 500);
    assert.deepEqual([Math.round(fit.gbPerDay), fit.leftOut], [2, []]);
});

test('logs that are deleted every week belong to the disk: from four clean ups on they count, and no week counts alone', () => {
    const weekly = (d) => 300 + 5 * d - 33 * Math.floor(d / 7);
    const fit = diskForecast(disk(30, weekly), 400);
    assert.deepEqual([fit.cleanUps, fit.leftOut, fit.rateDays], [4, [], 30]);
    assert.ok(fit.gbPerDay < 1 && fit.daysUntilFull > 100, JSON.stringify(fit));
    // three clean ups are no habit yet, so the growth between them counts
    const by3 = diskForecast(disk(30, (d) => 300 + 25 * d - 150 * [6, 13, 21].filter((day) => d >= day).length), 900);
    assert.deepEqual([by3.gbPerDay, by3.cleanUps, by3.leftOut.length], [25, 3, 3]);
    const twice = diskForecast(disk(30, (d) => 300 + 25 * d - (d >= 10 ? 200 : 0) - (d >= 20 ? 200 : 0)), 900);
    assert.deepEqual([twice.gbPerDay, twice.daysUntilFull, twice.cleanUps], [25, 10, 2]);
});

test('a slow day on a fast disk is no clean up', () => {
    const fit = diskForecast(disk(30, (d) => 620 + 5 * Math.min(d, 12) + 25 * Math.max(0, d - 12)), 1310);
    assert.deepEqual([fit.cleanUps, fit.leftOut], [0, []]);
});

test('the range is wider when the days differ more, and open when the growth could be none', () => {
    const range = (gb) => { const f = diskForecast(disk(20, (d) => 300 + 3 * d + wobble(d, gb)), 400); return [f.daysLow, f.daysUntilFull, f.daysHigh]; };
    const even = range(0.2), uneven = range(2);
    assert.ok(even[0] <= even[1] && even[1] <= even[2]);
    assert.ok(uneven[0] < even[0] && uneven[2] > even[2], JSON.stringify([even, uneven]));
    const open = diskForecast(disk(20, (d) => 300 + 0.3 * d + wobble(d, 4)), 400);
    assert.equal(open.daysHigh, null);
    assert.equal(open.latestAt, null);
    assert.ok(open.daysLow < open.daysUntilFull);
    // no two days alike, but the same step each day: no range to speak of
    const exact = diskForecast(disk(20, (d) => 300 + 5 * d), 450);
    assert.ok(exact.daysHigh - exact.daysLow <= 2, JSON.stringify(exact));
});

test('a full disk is 0 days away, also when the readings say more than its size', () => {
    for (const total of [450, 440]) {
        const fit = diskForecast(disk(30, (d) => 300 + 5 * d), total);
        assert.deepEqual([fit.daysUntilFull, fit.daysLow], [0, 0]);
    }
});

test('ready takes readings on 6 different days, not only 6 days between the first and the last', () => {
    const points = disk(10, (d) => 300 + 5 * d);
    assert.equal(diskReady(diskForecast(points, 500)), true);
    const few = points.filter((p) => p.t <= END - 9 * DAY && p.t > END - 10 * DAY || p.t > END - DAY);
    const fit = diskForecast(few, 500);
    assert.deepEqual([diskReady(fit), fit.recordedDays], [false, 2]);
    assert.deepEqual([diskOutlook(few, 500).state, diskOutlook(few, 500).recorded], ['learning', 2]);
    assert.match(detectDisk({ points: few, totalGb: 500, sensitivity: 5 }).note, /has 2 days/);
    // days without readings in the middle: the growth over them still counts
    const gap = diskForecast(disk(30, (d) => 300 + 5 * d).filter((p) => p.t < END - 15 * DAY || p.t > END - 5 * DAY), 500);
    assert.deepEqual([gap.gbPerDay, gap.daysUntilFull, gap.ready], [5, 10, true]);
});

test('no readings, one reading, no size and damaged points give no forecast and no crash', () => {
    for (const [points, total] of [[[], 500], [null, 500], [[{ t: END, v: 1 }], 500], [disk(10, () => 1), 0], [disk(10, () => 1), null], [[{ t: NaN, v: 1 }, { t: END, v: null }], 500]]) {
        assert.equal(diskForecast(points, total), null);
    }
    assert.equal(diskForecast([{ t: END - HOUR, v: 1 }, { t: END, v: 2 }], 500), null, 'two hours of one day are no step from day to day');
    const damaged = disk(10, (d) => 300 + 5 * d);
    damaged[50] = { t: damaged[50].t, v: null };
    assert.equal(diskForecast(damaged, 500).gbPerDay, 5);
});

test('one forecast for the whole product: the pages and the detector give the same day, rounded averages or not', () => {
    const exact = Array.from({ length: 30 * 24 + 1 }, (_, i) => ({ t: END - (720 - i) * HOUR, v: 300 + Math.min(i / 24, 24) * 1.337 + Math.max(0, i / 24 - 24) * 11.119 + 0.77 * Math.sin(i) }));
    const rounded = exact.map((p) => ({ t: p.t, v: Math.round(p.v * 10) / 10 }));
    const hardware = diskForecast(rounded, 480), maintenance = diskOutlook(rounded, 480);
    const alarm = detectDisk({ points: exact, totalGb: 480, sensitivity: 5, now: END });
    assert.ok(hardware.daysUntilFull < 14, JSON.stringify(hardware));
    assert.deepEqual([maintenance.days, maintenance.daysLow, maintenance.daysHigh, maintenance.fullAt, maintenance.gbPerDay],
        [hardware.daysUntilFull, hardware.daysLow, hardware.daysHigh, hardware.fullAt, hardware.gbPerDay]);
    assert.deepEqual([alarm.evidence.daysUntilFull, alarm.evidence.gbPerDay, alarm.evidence.spanDays], [hardware.daysUntilFull, hardware.gbPerDay, hardware.rateDays]);
});

// what the Maintenance card and the Hardware page say about these readings
const read = (name) => fs.readFileSync(path.join(__dirname, '../../frontend/admin/js', name), 'utf8');
const card = vm.runInNewContext(read('maintenanceTimeline.js') + '\n;({ mtlDisk });', { mtClamp: (v, lo, hi) => Math.max(lo, Math.min(hi, v)), uiIcon: () => '', INCIDENTS_LIST_LIMIT: 500, miEsc: String, sessionStorage: { getItem: () => 'system_admin' } });
const page = vm.runInNewContext(read('hardware.js') + '\n;({ hardwareForecastInfo, hardwareForecastFacts, hardwareDiskLeftOut });',
    { document: { addEventListener: () => {}, getElementById: () => null }, window: { addEventListener: () => {} }, localStorage: { getItem: () => null }, console });
// the answer as the server gives it out right after the newest reading
const given = (points, total) => atNow(diskOutlook(points, total), points[points.length - 1].t);
const cardSays = (points, total) => card.mtlDisk(given(points, total)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
function pageSays(points, total) {
    const answer = given(points, total), fit = { ...answer, daysUntilFull: answer.days, lastUsedGb: answer.usedGb }; // as hardware/routes.js gives it out
    return page.hardwareForecastFacts('disk', page.hardwareForecastInfo({ disk: fit, horizonHours: 24 }, null), 50).map((f) => f.join(' ')).join(' | ') + page.hardwareDiskLeftOut(fit);
}

test('one install is one jump at whatever hour the page is opened, also when it took hours', () => {
    // 2 GB a day, one install of 60 GB from hour 298 on; the page is opened at each hour of 4 days, a week later
    const seen = (took, ends) => new Set(ends.map((end) => {
        const points = Array.from({ length: end }, (_, h) => ({ t: END + h * HOUR, v: 100 + h / 12 + 60 * (took ? Math.min(1, Math.max(0, (h - 298) / took)) : h >= 298 ? 1 : 0) }));
        const out = trend.diskForecast(points, 500);
        return `${Math.round(out.gbPerDay)} GB a day, ${out.leftOut.length} left out`;
    }));
    const later = Array.from({ length: 96 }, (_, i) => 480 + i);
    for (const took of [0, 1, 4, 10]) assert.deepEqual([...seen(took, later)], ['2 GB a day, 1 left out'], `an install of ${took} hours`);
    // two big days with nothing after them can be growth that has just sped up, so they count
    const start = [...Array(20).fill(2), 60, 60];
    assert.deepEqual(eventsOf(start, 40).leftOut, []);
    assert.equal(eventsOf(start, 1).leftOut.length, 2, 'the newest reading is no higher: it is over');
    assert.equal(eventsOf([...start, 2], 40).leftOut.length, 2, 'a usual day after them: it is over');
    assert.deepEqual(eventsOf([...start, 60, 2]).leftOut, [], 'three big days are no install');
    const second = eventsOf([...start, 2, 2, 60, 2]);
    assert.deepEqual([second.leftOut, second.jumps.length], [[], 3], 'a second jump days later is growth, and is named');
});

test('a week of its own needs three steps, and is not used on a disk that is cleaned again and again', () => {
    // 1 GB a day, no readings for a week, then two days of 6 GB: two steps do not show a new speed
    const gap = disk(30, (d) => 300 + Math.min(d, 28) + 6 * Math.max(0, d - 28)).filter((p) => p.t < END - 9 * DAY || p.t > END - 2.9 * DAY);
    assert.deepEqual([diskForecast(gap, 1000).rateDays, diskForecast(gap, 1000).faster], [30, null]);
    // 5 GB a day and 35 GB deleted every 7 days, the last time 8 days ago: the week is only the way up
    const logs = diskForecast(disk(30, (d) => 400 + 5 * d - 35 * [1.5, 8, 15, 22].filter((day) => d >= day).length), 600);
    assert.deepEqual([logs.cleanUps, logs.rateDays, logs.leftOut.length, logs.faster], [4, 30, 0, null]);
    assert.ok(logs.gbPerDay < 1.5, JSON.stringify(logs));
});

test('faster is only said from one and a half times on, and a day without change on a shrinking disk is no jump', () => {
    const speed = (after) => diskForecast(disk(30, (d) => 300 + 2 * Math.min(d, 22) + after * Math.max(0, d - 22)), 2000);
    assert.deepEqual([speed(2.6).rateDays, speed(2.6).faster], [7, null], 'the week counts, but nothing is said');
    assert.equal(speed(3.4).faster.gbPerDay, speed(3.4).gbPerDay);
    const shrinks = diskForecast(disk(20, (d) => 900 - 20 * (d < 10 ? d : Math.max(10, d - 1))), 1000);
    assert.deepEqual([shrinks.leftOut, shrinks.daysUntilFull], [[], null]);
});

test('the incident names what its number rests on: the range, the speed before and what was left out', () => {
    const says = (points, totalGb, more) => detectDisk({ points, totalGb, sensitivity: 3, now: END, ...more }).explanation;
    const faster = says(disk(30, (d) => 300 + Math.min(d, 26) + 30 * Math.max(0, d - 26)), 660);
    assert.match(faster, /grew by about 15\.5 GB per day over the last 7 days\. In the days before it was 1 GB per day\./);
    assert.match(faster, /full in about 14 days \(rough range 9 to 21 days\)/);
    const jump = says(disk(30, (d) => 300 + 6 * d + (d >= 15 ? 80 : 0)), 630);
    assert.match(jump, /Left out of this: a single jump of 80 GB on 11 Dec\./);
    const uneven = says(disk(20, (d) => 300 + d + wobble(d, 5)), 360, { sensitivity: 5 });
    assert.match(uneven, /full in about \d+ days \(not before \d+ days?\)/);
    const still = says(disk(20, (d) => 300 - (d >= 10 ? 60 : 0)), 260, { percent: 92 });
    assert.match(still, /has not been growing over the last 20 days\. Left out of this: 60 GB freed on 16 Dec\./);
});

test('a big file that comes and is gone again within ten days is no growth and no clean up, however often', () => {
    const points = Array.from({ length: 480 }, (_, h) => ({ t: END + h * HOUR, v: 100 + h / 12 + (h >= 250 && h < 274 ? 60 : 0) }));
    const out = trend.diskForecast(points, 500);
    assert.deepEqual([out.gbPerDay, out.leftOut, out.cleanUps], [2, [], 0]);
    assert.deepEqual(out.files.map((f) => [Math.round(f.gb / 10) * 10, ago(f.goneAt) - ago(f.at)]), [[60, -1]]);
    const stays = (days, back) => diskForecast(disk(30, (d) => 300 + 2 * d + [5, 17].reduce((s, at) => s + (d >= at ? 60 : 0) - (d >= at + days ? back : 0), 0)), 900);
    assert.deepEqual([stays(3, 60).gbPerDay, stays(3, 60).files.length, stays(3, 60).jumps], [2, 2, []]);
    // gone after eleven days, or only half of it: two jumps, and they count
    for (const fit of [stays(11, 60), stays(3, 30)]) assert.deepEqual([fit.files, fit.jumps.length, fit.gbPerDay > 4], [[], 2, true], JSON.stringify(fit));
});

test('the reading of exactly 30 days ago is no day of its own, or the answer changes for an hour of every hour', () => {
    const fit = diskForecast(disk(30, (d) => (d === 0 ? 220 : 300 + 2 * d)), 900);
    assert.deepEqual([fit.gbPerDay, fit.leftOut, fit.spanDays], [2, [], 30]);
    // with one install in the days a second one from that single reading would have made both of them growth
    const jump = diskForecast(disk(30, (d) => (d === 0 ? 220 : 300 + (d >= 15 ? 80 : 0))), 500);
    assert.deepEqual([jump.daysUntilFull, jump.leftOut.length], [null, 1]);
});

test('two weeks without readings do not make a disk fill slower, and nothing is told as freed that nobody freed', () => {
    // 10 GB a day, the PC off for 14 days, and 8 GB of temporary files gone at the first start
    const off = (total, freed) => diskForecast(disk(44, (d) => 300 + 10 * (d < 26 ? d : d < 40 ? 26 : d - 14) - (d >= 40 ? freed : 0)).filter((p) => p.t < END - 18 * DAY || p.t > END - 4 * DAY), total);
    const fit = off(1000, 8);
    assert.deepEqual([Math.round(fit.gbPerDay), fit.leftOut, fit.cleanUps], [10, [], 0], JSON.stringify(fit));
    // a real clean up of 120 GB in these days is one: 10 GB came and 120 GB went between the two readings
    assert.deepEqual(off(1000, 120).leftOut.map((e) => Math.round(e.gb / 10) * 10), [-110]);
    // a PC that is only on once a week is not off: its steps are all it has
    const weekly = diskForecast(disk(29, (d) => 300 + 10 * d).filter((p) => Math.floor((END - p.t) / DAY) % 7 === 0), 1000);
    assert.equal(Math.round(weekly.gbPerDay), 10);
    // and a fast disk with one day without growth had no clean up
    const pause = diskForecast(disk(20, (d) => 300 + 20 * (d < 10 ? d : Math.max(10, d - 1)) - (d >= 10.5 ? 2 : 0)), 1000);
    assert.deepEqual([pause.leftOut, pause.cleanUps], [[], 0]);
});

test('events are only left out while enough usual days remain', () => {
    const out = eventsOf([1, 1, 1, 60, -60, 1]);
    assert.deepEqual([out.files.length, eventsOf([1, 1, 60, -60, 1]).files.length], [1, 1]);
    assert.deepEqual(eventsOf([1, 60, -60, 1]).files, [], 'two steps would be all that is left');
    assert.deepEqual([eventsOf([1, 60, 1, 1]).leftOut.length, eventsOf([1, 60, 1]).leftOut.length], [1, 0], 'one jump among three steps stays');
});

test('one fall takes one jump back, and a day with hardly any growth on a fast disk is no clean up', () => {
    const out = eventsOf([1, 1, 1, 40, 1, 1, 40, 1, 1, -40, 1, 1, 1, 1]);
    assert.deepEqual([out.files.length, out.leftOut.map((s) => s.gb), out.cleanUps], [1, [40], 0], 'the other jump is still the one install');
    // an install, and a clean up of much more on the next day: two events, not one of the difference
    const fit = diskForecast(disk(30, (d) => 300 + 2 * d + (d >= 15 ? 40 : 0) - (d >= 16 ? 100 : 0)), 900);
    assert.deepEqual(fit.leftOut.map((e) => Math.round(e.gb)), [40, -100], JSON.stringify(fit));
    // 3 GB less on one day of a disk that gets 30 GB a day: far from usual, but nobody freed anything worth a name
    assert.deepEqual([eventsOf([30, 30, 30, 30, -3, 30, 30, 30]).cleanUps, eventsOf([30, 30, 30, 30, -60, 30, 30, 30]).cleanUps], [0, 1]);
});

test('only a long time without readings and with little growth is a time the PC was off', () => {
    const gaps = (list) => spacedOf(list).gaps.length;
    assert.equal(gaps([...usualDays(8), [3, 14], ...usualDays(3)]), 1, '14 days with 3 GB');
    assert.equal(gaps([...usualDays(8), [1, 3], ...usualDays(3)]), 0, 'a long weekend is part of the week');
    assert.equal(gaps([[20, 7], [10, 7], [20, 7], [12, 7], [20, 7]]), 0, 'a PC that is on once a week');
    assert.equal(gaps([...usualDays(8), [25, 10], ...usualDays(3)]), 0, 'it grew as always, so it was on');
    // a clean up, or the end of a big file, in that time is told as that and is left out once
    const freed = spacedOf([...usualDays(8), [-100, 10], ...usualDays(3)]), file = spacedOf([...usualDays(8), [60, 1], [-60, 6], ...usualDays(3)]);
    assert.deepEqual([freed.gaps.length, freed.leftOut.length, file.gaps.length, file.files.length], [0, 1, 0, 1]);
});

test('what is filling the disk now is known from the hours, long before a day of it is over', () => {
    // 1 GB a day, and for 5 hours 20 GB an hour
    const run = (d) => 300 + d + 20 * Math.max(0, d * 24 - 715);
    const fit = diskForecast(disk(30, run), 700);
    assert.deepEqual([fit.lately.hours, Math.round(fit.lately.gbNow), Math.round(fit.lately.gb), fit.lately.days, fit.lately.told], [3, 60, 101, 0.582, false], '270 GB left at 20 GB an hour is 13.5 hours, counted from the start of the newest hour');
    // it stopped: a day later it is only what came, and after two days it is the one jump
    const later = (hours) => diskForecast(disk(30 + hours / 24, (d) => run(Math.min(d, 30)) + Math.max(0, d - 30)), 700);
    assert.deepEqual([later(4).lately.days, Math.round(later(4).lately.gb), later(4).lately.told], [null, 101, false]);
    assert.deepEqual([later(12).lately.told, later(12).leftOut.length], [true, 1], 'as soon as the day value shows it, it is told as the one jump');
    assert.deepEqual([later(48).lately, later(48).leftOut.length], [null, 1]);
    // the same pace on a bigger disk leaves more than 3 days, and the days show it before that
    assert.equal(diskForecast(disk(30, run), 2300).lately.days, null);
    // the usual growth says nothing
    assert.equal(diskForecast(disk(30, (d) => 300 + 5 * d), 700).lately, null);
    // the PC was off for three days: what came since its first reading came in these hours for sure
    const alone = disk(30, run).filter((p) => p.t < END - 3 * DAY || p.t > END - 6 * HOUR);
    assert.deepEqual([Math.round(diskForecast(alone, 700).lately.gb), diskForecast(alone, 700).lately.days], [101, 0.582], 'and the 1 GB of the day before the break');
    assert.equal(diskForecast(alone.map((p) => ({ ...p, v: p.t > END - 6 * HOUR ? 400 : 300 })), 700).lately, null, 'what came while nobody looked may be days old');
    // counted from the end of a clean up a log that goes on is seen, and the hour of the clean up is a mean of before and after
    const freed = disk(30, (d) => 300 + 20 * Math.max(0, d * 24 - 700) - (d * 24 > 708 ? 160 : d * 24 > 707 ? 80 : 0));
    assert.deepEqual([trend.newestOf(freed, 7), trend.newestOf(freed)], [{ gb: 220, sure: 200, gbNow: 60, hours: 11, known: true }, { gb: 240, sure: 220, gbNow: 60, hours: 24, known: true }]);
    // the hour that is 24 hours old is missing: up to 2 hours before it are as good, and after a longer time it counts from the first reading
    const hole = (...missing) => { const all = disk(30, (d) => 300 + d * 24); return trend.newestOf(all.filter((p) => !missing.some((h) => p.t === END - h * HOUR))); };
    assert.deepEqual([hole().gb, hole(24).gb, hole(24, 25).gb, hole(3).gbNow, hole(3, 4).gbNow], [24, 25, 23, 4, 2]);
    assert.equal(trend.newestOf(disk(30, (d) => (d * 24 > 710 ? 300 : d * 24 > 709 ? 304 : 400)), 7).gb, 0, 'not 4 GB less');
    assert.deepEqual([2, 4].map((hours) => trend.newestOf(disk(30, (d) => (d * 24 > 720 - hours ? 300 : 400)), 7).known), [false, true], 'right after a clean up nobody knows');
    assert.deepEqual([2, 5].map((hours) => trend.newestOf(alone.filter((p) => p.t < END - DAY || p.t >= END - hours * HOUR), 7).known), [false, true], 'nor right after a start');
});

test('what came today is only called filling right now while the newest hours go on with it', () => {
    // of the last 24 hours: first GB came in 12 of them, and now GB in the newest 3
    const day = (level, first, now) => (d) => { const h = Math.max(0, (d - 29) * 24); return level(d) + first * Math.min(1, h / 12) + now * Math.max(0, h - 21) / 3; };
    const lately = (of, total) => diskForecast(disk(30, of), total).lately;
    // 200 GB came and only 5 in the newest hours: at that pace 100 GB would last 2.5 days, but the copy is over
    assert.deepEqual([lately(day(() => 700, 195, 5), 1000).days, lately(day(() => 700, 140, 60), 1000).days], [null, 0.229]);
    // 4 GB a day is an ordinary day on a disk of 500 GB, also when only 10 GB are left
    assert.deepEqual([lately(day(() => 478, 11.5, 0.5), 500).gb, lately(day(() => 478, 11.5, 0.5), 500).days], [12, null]);
    // the forecast from the days is as soon as that: one date, the one with a range
    const both = given(disk(30, day((d) => 300 + 40 * Math.min(29, d), 76.9, 3.1)), 1600);
    assert.ok(both.days >= 1 && !(both.lately && both.lately.days < both.days), JSON.stringify(both));
    assert.equal(both.left.kind, 'days');
    assert.ok(!/right now/.test(card.mtlDisk(both)));
    // and an old answer knows nothing of now
    const run = disk(30, (d) => 300 + d + 20 * Math.max(0, d * 24 - 715));
    assert.deepEqual([0, 27].map((hours) => /right now/.test(card.mtlDisk(atNow(diskOutlook(run, 700), END + hours * HOUR)))), [true, false]);
});

test('the pages say that something is filling the disk, that a full disk is full, and which jumps count', () => {
    const run = disk(30, (d) => 300 + d + 20 * Math.max(0, d * 24 - 715));
    assert.match(card.mtlDisk(given(run, 700)), /data-s="warn"/);
    assert.match(cardSays(run, 700), /The disk is filling up right now\. 60\.\d GB came in the newest 3 hours of readings\. At that speed the disk is full in about 14 hours ?\. A big copy or an install stops by itself\. If nobody is doing one, find out what writes to this disk\./);
    assert.ok(!/went up by only|not counted/.test(cardSays(run, 700)), 'one answer, not two');
    // four hours after the newest reading nobody knows whether it goes on
    const at = (hours) => atNow(diskOutlook(run, 700), END + hours * HOUR).lately.days;
    assert.deepEqual([at(3), at(4)], [0.582, null]);
    const left = (hours) => { const l = atNow(diskOutlook(run, 700), END + hours * HOUR).left; return [l.kind, l.text]; };
    assert.deepEqual([left(0), left(3), left(4), left(40)], [['now', 'about 14 hours'], ['now', 'about 11 hours'], ['before', 'about 14 hours'], ['before', 'about 14 hours']], 'nobody knows what the disk did since, so that is not counted down');
    assert.equal(left(73)[0], 'days', 'after 3 days it says nothing about today');
    // the PC was off so many hours after that, and this is the first reading: over a night and a weekend it counts, over 80 hours not
    const back = (hours, minutes, ...gb) => { const now = END + (hours + gb.length - 1) * HOUR + minutes * 60000; return atNow(diskOutlook([...run, ...gb.map((v, i) => ({ t: END + (hours + i) * HOUR, v }))], 700, now), now).left.kind; };
    assert.deepEqual([back(14, 0, 430), back(62, 0, 430), back(80, 0, 430)], ['before', 'before', 'days']);
    // what went away while it was off fills nothing any more, and neither does what is over: that is known in the second hour
    assert.deepEqual([back(14, 0, 370), back(62, 0, 370)], ['days', 'days'], 'cleared at the shutdown');
    assert.deepEqual([back(14, 10, 430, 430), back(14, 40, 430, 430), back(14, 10, 430, 430, 430)], ['before', 'days', 'days'], 'over');
    assert.deepEqual([back(14, 10, 430, 442), back(14, 40, 430, 447), back(14, 10, 430, 450, 462)], ['now', 'now', 'now'], 'goes on');
    const twice = END + 31 * HOUR + 40 * 60000, reads = [[14, 430], [15, 450], [30, 450], [31, 450]].map(([h, v]) => ({ t: END + h * HOUR, v }));
    assert.equal(atNow(diskOutlook([...run, ...reads], 700, twice), twice).left.kind, 'days', 'it went on after the first night and not after the second');
    // a forecast of less than a day by whole days still gives the hours
    const early = (daysLow, daysHigh) => leftOf({ days: 3, daysLow, daysHigh, freeGb: 10, usable: true, rateDays: 7, gbPerDay: 3, measuredAt: new Date(END).toISOString() }, END).range;
    assert.deepEqual([early(0, null), early(1, null), early(2, null), early(0, 9)], ['not before today', 'not before 1 day', 'not before 2 days', '0 to 9 days']);
    const both = leftOf({ days: 0, daysLow: 0, freeGb: 10, usable: true, measuredAt: new Date(END).toISOString(), lately: { days: 0.6, hours: 3, fresh: true } }, END);
    assert.deepEqual([both.kind, both.text], ['now', 'about 14 hours']);
    // an install that is done, before any day of it is over
    const done = cardSays(disk(30, (d) => 300 + (d * 24 > 712 ? 80 : 0)), 700);
    assert.match(done, /The disk is not growing\. Used space stayed the same over the last 30 days\. About 80 GB came in the newest 24 hours of readings\. That is not counted yet\./);
    assert.match(pageSays(disk(30, (d) => 300 + (d * 24 > 712 ? 80 : 0)), 700), /Not counted: 80 GB of the last 24 hours\./);
    // a disk that lost 10 GB every day and today none got nothing new
    assert.equal(diskForecast(disk(30, (d) => 500 - 10 * Math.min(d, 28.9)), 700).lately, null);
    assert.match(cardSays(disk(30, () => 471), 475), /The disk is 99 % full\. It is not growing\. Used space stayed the same/);
    assert.match(card.mtlDisk(given(disk(30, () => 471), 475)), /data-s="warn"/);
    assert.match(card.mtlDisk(given(disk(30, () => 400), 475)), /data-s="ok"/);
    const two = disk(30, (d) => 300 + (d >= 10.2 ? 60 : 0) + (d >= 20.2 ? 60 : 0));
    assert.match(cardSays(two, 500), /Big jumps are counted as growth here: 60 GB on Sun 6 Dec, 60 GB on Wed 16 Dec\. If these were installs that are done, the disk fills more slowly than this\./);
    assert.match(pageSays(two, 500), /Counted as growth: big jumps of 60 GB on 6 Dec, 60 GB on 16 Dec\./);
    assert.match(detectDisk({ points: two, totalGb: 470, sensitivity: 3, now: END }).explanation, /Big jumps are counted as growth: 60 GB on 6 Dec, 60 GB on 16 Dec\./);
    const file = disk(30, (d) => 300 + 5 * d + (d >= 10.2 && d < 13.2 ? 90 : 0));
    assert.match(cardSays(file, 500), /About \d+ GB came on Sun 6 Dec and were gone again on Wed 9 Dec\. That is not counted\./);
    assert.match(pageSays(file, 500), /Not counted: \d+ GB that came on 6 Dec and went on 9 Dec\./);
    assert.match(detectDisk({ points: file, totalGb: 500, sensitivity: 3, now: END }).explanation, /it will be full in about 10 days [(]rough range [^)]+[)][.] /);
    assert.match(detectDisk({ points: file, totalGb: 500, sensitivity: 3, now: END }).explanation, /Left out of this: \d+ GB that came on 6 Dec and went on 9 Dec\./);
    // three clean ups are named one by one, and from the fourth on they are part of the growth
    const cleaned = (times) => cardSays(disk(30, (d) => 300 + 6 * d - times.filter((t) => d >= t).length * 40), 520);
    assert.ok(!/Space was freed/.test(cleaned([5.2, 13.2, 21.2])), cleaned([5.2, 13.2, 21.2]));
    assert.match(cleaned([5.2, 11.2, 17.2, 23.2]), /Space was freed 4 times in the last 30 days, so the growth is the average with that included\./);
});

test('faster is not said for the ups and downs of the days', () => {
    // up to 9 GB more or less from day to day around the same growth
    const uneven = [3, -6, 9, 0, -8, 7, 2, -5, 8, -9, 4, 1, -7, 6, -3, 5, -2, 9, -8, 0, 4, -6, 3, 7, 2, 5, 6, -1, 7, 4];
    const level = uneven.map((x, i) => 300 + 2 * (i + 1) + uneven.slice(0, i + 1).reduce((s, y) => s + y, 0));
    const fit = diskForecast(disk(30, (d) => level[Math.min(29, Math.floor(d))]), 900);
    assert.equal(fit.rateDays, 7);
    assert.equal(fit.faster, null, JSON.stringify(fit));
});

test('the pages say that the disk fills faster, with both rates', () => {
    const points = disk(30, (d) => 300 + Math.min(d, 26) + 30 * Math.max(0, d - 26));
    assert.match(cardSays(points, 660), /The disk may be full in about 14 days\. Rough range 9 to 21 days , Mon 4 to Sat 16 Jan\. Show details It fills faster now: 15\.5 GB a day in the last 7 days, 1\.0 GB a day before that\./);
    assert.ok(!/not counted yet/.test(cardSays(points, 660)), 'the new speed is counted');
    assert.match(cardSays(points, 660), /Daily growth 15\.5 GB \(last 7 days\) Readings used the last 30 days/);
    assert.match(pageSays(points, 660), /Growth 15\.5 GB per day over the last 7 days, 1 GB before that/);
    assert.ok(!/[Bb]ig jumps/.test(cardSays(points, 660) + pageSays(points, 660)), 'big days one after the other are no jumps');
    const even = disk(30, (d) => 300 + 5 * d);
    assert.ok(!/faster now/.test(cardSays(even, 500)) && !/before that/.test(pageSays(even, 500)));
    assert.match(cardSays(disk(30, (d) => 300 + 30 * Math.max(0, d - 26)), 600), /15\.0 GB a day in the last 7 days, no growth before that\./);
});

test('the pages name the jump and the clean up that are left out, and say when it is too early to tell', () => {
    const early = cardSays(disk(30, (d) => 300 + (d >= 28.9 ? 80 : 0)), 530);
    assert.match(early, /The disk is not growing, apart from one jump\. Used space stayed the same over the last 30 days, apart from the jump\. About 80 GB came at once on Fri 25 Dec\. That one jump is not counted as growth, and it is too early to tell whether more will follow\./);
    const later = disk(30, (d) => 300 + (d >= 10 ? 80 : 0));
    assert.match(cardSays(later, 530), /About 80 GB came at once on Sun 6 Dec\. That one jump is not counted as growth\. /);
    assert.match(pageSays(later, 530), /Not counted: a single jump of 80 GB on 6 Dec\./);
    const cleaned = disk(30, (d) => 600 + 5 * d - (d >= 28 ? 230 : 0));
    assert.match(cardSays(cleaned, 800), /About 230 GB were freed on Thu 24 Dec\. That is not counted, and with 2 days of readings since then the date can still move\./);
    assert.match(pageSays(cleaned, 800), /Not counted: 230 GB freed on 24 Dec\./);
    assert.match(cardSays(disk(30, (d) => 300 - (d >= 10 ? 80 : 0)), 530), /The disk is not growing\. Used space stayed the same over the last 30 days, apart from the clean up\. About 80 GB were freed on Sun 6 Dec\. That is not counted\./);
    assert.match(cardSays(disk(30, (d) => 300 + 5 * d - 33 * Math.floor(d / 7)), 400), /Space was freed 4 times in the last 30 days, so the growth is the average with that included\./);
});
// <Jun Kai end>
