// Owner: Role 3, Jun Kai.
// Unit tests for the disk prediction on the Maintenance page (backend/features/maintenance/predict.js): when it is
// ready, the middle value, the range around it and how often the readings are read. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { slopeRange, dailyMeans, diskOutlook, predictor, tOf, READY_DAYS, AHEAD_DAYS, CACHE_MS } = require('../../backend/features/maintenance/predict');
const forecast = require('../../backend/features/hardware/forecast');

const T0 = Date.parse('2026-12-01T00:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
// one point an hour for the given days: start GB, growth a day, a small wobble from hour to hour and a bigger one from
// day to day (up on odd days, down on even days), so no random numbers
const hourly = (days, start, perDay, wobble = 0, dayWobble = 0) => Array.from({ length: Math.round(days * 24) + 1 }, (_, i) => ({
    t: T0 + i * HOUR,
    v: Math.round((start + (perDay * i) / 24 + wobble * Math.sin(i * 1.7) + dayWobble * (Math.floor(i / 24) % 2 ? 1 : -1)) * 10) / 10
}));

test('the growth line: an exact line has no spread, and too few points give nothing', () => {
    const line = slopeRange([{ t: T0, v: 10 }, { t: T0 + DAY, v: 12 }, { t: T0 + 2 * DAY, v: 14 }]);
    assert.equal(line.gbPerDay, 2);
    assert.equal(line.se, 0);
    assert.equal(line.n, 3);
    assert.equal(slopeRange([{ t: T0, v: 1 }, { t: T0 + HOUR, v: 2 }]), null);
    assert.equal(slopeRange([{ t: T0, v: 1 }, { t: T0, v: 2 }, { t: T0, v: 3 }]), null);
    assert.equal(slopeRange(null), null);
});

test('the range is worked out on one average a day, with the t value for the number of days', () => {
    assert.deepEqual(dailyMeans([{ t: T0, v: 10 }, { t: T0 + 2 * HOUR, v: 12 }, { t: T0 + DAY, v: 20 }, { t: T0 + DAY, v: null }]), [
        { t: T0 + HOUR, v: 11 },
        { t: T0 + DAY, v: 20 }
    ]);
    assert.deepEqual(dailyMeans(null), []);
    assert.equal(tOf(1), 3.078);
    assert.equal(tOf(6), 1.44);
    assert.equal(tOf(31), 1.282);
});

test('under 6 days of readings the prediction is not ready and says how many days are recorded', () => {
    assert.equal(READY_DAYS, 6);
    const early = diskOutlook(hourly(5.5, 100, 1), 500);
    assert.equal(early.state, 'learning');
    assert.equal(early.recorded, 5);
    assert.equal(diskOutlook([], 500).recorded, 0);
    assert.equal(diskOutlook(hourly(8, 100, 1), null).state, 'learning');
});

test('a disk that is not growing has no full date, and the net change over the readings is given', () => {
    const level = diskOutlook(hourly(7, 200, 0), 500);
    assert.equal(level.state, 'steady');
    assert.equal(level.days, null);
    assert.equal(level.freeGb, 300);
    assert.equal(level.netGb, 0);
    const shrinking = diskOutlook(hourly(7, 300, -3), 500);
    assert.equal(shrinking.state, 'steady');
    assert.equal(shrinking.days, null);
    assert.equal(shrinking.netGb, -21);
});

test('a disk that fills within 14 days: the middle value is the Hardware page number and sits inside its range', () => {
    const points = hourly(7, 400, 6, 1.5, 3);
    const out = diskOutlook(points, 480);
    assert.equal(out.state, 'filling');
    assert.equal(out.days, forecast.diskForecast(points, 480).daysUntilFull);
    assert.ok(out.days <= AHEAD_DAYS);
    assert.ok(out.daysLow <= out.days && out.days <= out.daysHigh);
    assert.ok(out.daysLow < out.days, 'readings that wobble from day to day give a range');
    assert.ok(Math.abs(out.gbPerDay - 6) < 0.5);
});

test('a disk whose whole range is after the 14 days is far', () => {
    const far = diskOutlook(hourly(10, 100, 1, 0, 1), 300);
    assert.equal(far.state, 'far');
    assert.ok(far.daysLow > AHEAD_DAYS);
    assert.ok(far.daysLow < far.days && far.days < far.daysHigh);
});

test('a growth that could be zero leaves the far end open, and a low end inside the 14 days is never called far', () => {
    const unsure = diskOutlook(hourly(7, 100, 0.1, 0, 2), 110);
    assert.equal(unsure.daysHigh, null);
    assert.ok(unsure.days > AHEAD_DAYS);
    assert.ok(unsure.daysLow <= AHEAD_DAYS);
    assert.equal(unsure.state, 'filling');
});

test('the readings are read again only every 10 minutes, a slow read never holds the page up, a failed read keeps the last answer', async () => {
    let now = T0;
    let calls = 0;
    let fail = false;
    const current = predictor({
        clock: () => now,
        waitMs: 20,
        load: async () => {
            calls++;
            if (fail) throw new Error('database down');
            return { points: hourly(7, 200, 0), totalGb: 500 };
        }
    });
    const first = await current();
    assert.equal(first.state, 'steady');
    now += 5 * 60 * 1000;
    await current();
    assert.equal(calls, 1);
    now = T0 + CACHE_MS + 1;
    fail = true;
    assert.deepEqual(await current(), { ...first, refreshFailed: true });
    assert.equal(calls, 2);
    now += 30 * 1000;
    await current();
    assert.equal(calls, 2, 'a failed read is tried again after a minute, not at every poll');
    const slow = predictor({ clock: () => now, waitMs: 20, load: () => new Promise(() => {}) });
    assert.equal(await slow(), null);
});
// <Jun Kai end>
