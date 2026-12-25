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
const { diskOutlook } = require('../../backend/features/maintenance/predict');
const { detectDisk } = require('../../backend/features/aiops/detectors');

process.env.TZ = 'Asia/Singapore';
const HOUR = 3600000;
const DAY = 24 * HOUR;
const END = Date.parse('2026-12-26T02:00:00.000Z');
// hourly readings of the last days, ending at END: of(d) is the used space d days after the first one
const disk = (days, of) => Array.from({ length: days * 24 + 1 }, (_, i) => ({ t: END - (days * 24 - i) * HOUR, v: Math.round(of(i / 24) * 10) / 10 }));
const wobble = (d, gb) => gb * (Math.floor(d) % 2 ? 1 : -1);
const stepList = (gbs) => gbs.map((gb) => ({ gb, days: 1 }));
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

test('logs that are deleted every week belong to the disk: from three clean ups on they count, and no week counts alone', () => {
    const weekly = (d) => 300 + 5 * d - 33 * Math.floor(d / 7);
    const fit = diskForecast(disk(30, weekly), 400);
    assert.deepEqual([fit.cleanUps, fit.leftOut, fit.rateDays], [4, [], 30]);
    assert.ok(fit.gbPerDay < 1 && fit.daysUntilFull > 100, JSON.stringify(fit));
    // two clean ups are no habit yet, so the growth between them counts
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
const cardSays = (points, total) => card.mtlDisk(diskOutlook(points, total)).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
function pageSays(points, total) {
    const fit = diskForecast(points, total);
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
    assert.deepEqual(trend.events(stepList(start), 500).leftOut, []);
    assert.equal(trend.events(stepList([...start, 2]), 500).leftOut.length, 2, 'a usual day after them: it is over');
    assert.deepEqual(trend.events(stepList([...start, 60, 2]), 500).leftOut, [], 'three big days are no install');
    assert.deepEqual(trend.events(stepList([...start, 2, 2, 60, 2]), 500).leftOut, [], 'a second jump days later is growth');
});

test('a week of its own needs three steps, and is not used on a disk that is cleaned again and again', () => {
    // 1 GB a day, no readings for a week, then two days of 6 GB: two steps do not show a new speed
    const gap = disk(30, (d) => 300 + Math.min(d, 28) + 6 * Math.max(0, d - 28)).filter((p) => p.t < END - 9 * DAY || p.t > END - 2.9 * DAY);
    assert.deepEqual([diskForecast(gap, 1000).rateDays, diskForecast(gap, 1000).faster], [30, null]);
    // 5 GB a day and 45 GB deleted every 9 days, the last time 8 days ago: the week is only the way up
    const logs = diskForecast(disk(30, (d) => 400 + 5 * d - 45 * [4, 13, 22].filter((day) => d >= day).length), 600);
    assert.deepEqual([logs.cleanUps, logs.rateDays, logs.leftOut.length, logs.faster], [3, 30, 0, null]);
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
    assert.match(faster, /full in about 14 days \(rough range 10 to 21 days\)/);
    const jump = says(disk(30, (d) => 300 + 6 * d + (d >= 15 ? 80 : 0)), 630);
    assert.match(jump, /Left out of this: a single jump of 80 GB on 11 Dec\./);
    const uneven = says(disk(20, (d) => 300 + d + wobble(d, 5)), 360, { sensitivity: 5 });
    assert.match(uneven, /full in about \d+ days \(not before \d+ days?\)/);
    const still = says(disk(20, (d) => 300 - (d >= 10 ? 60 : 0)), 260, { percent: 92 });
    assert.match(still, /has not been growing over the last 20 days\. Left out of this: 60 GB freed on 16 Dec\./);
});

test('an install that is taken off again a day later is told as both, not as one of 0 GB', () => {
    const points = Array.from({ length: 480 }, (_, h) => ({ t: END + h * HOUR, v: 100 + h / 12 + (h >= 250 && h < 274 ? 60 : 0) }));
    const out = trend.diskForecast(points, 500);
    assert.equal(out.gbPerDay, 2);
    assert.deepEqual(out.leftOut.map((e) => Math.round(e.gb / 10) * 10), [60, -60]);
});

test('the pages say that the disk fills faster, with both rates', () => {
    const points = disk(30, (d) => 300 + Math.min(d, 26) + 30 * Math.max(0, d - 26));
    assert.match(cardSays(points, 660), /The disk may be full in about 14 days\. Between 10 and 21 days , Tue 5 to Sat 16 Jan\. Show details It fills faster now: 15\.5 GB a day in the last 7 days, 1\.0 GB a day before that\./);
    assert.match(cardSays(points, 660), /Daily growth 15\.5 GB \(last 7 days\) Readings used the last 30 days/);
    assert.match(pageSays(points, 660), /Growth 15\.5 GB per day over the last 7 days, 1 GB before that/);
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
