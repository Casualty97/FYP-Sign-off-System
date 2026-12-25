// Owner: Role 3, Jun Kai.
// Unit tests for the hardware forecast maths. Run: npm run test:unit  (node --test tests/unit)
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const forecast = require('../../backend/features/hardware/forecast');

test('holtForecast follows a straight upward line, then the damped trend flattens', () => {
    const values = Array.from({ length: 24 }, (_, i) => 10 + i * 2); // 10, 12, ... 56
    const result = forecast.holtForecast(values, 30);
    assert.equal(result.points.length, 30);
    assert.ok(Math.abs(result.points[0].value - 58) < 1.5, `first step ${result.points[0].value} should be close to 58`);
    assert.ok(result.points[9].value > result.points[0].value, 'keeps rising');
    const firstStep = result.points[1].value - result.points[0].value;
    const lastStep = result.points[29].value - result.points[28].value;
    assert.ok(lastStep < firstStep, `the rise slows down (${firstStep} then ${lastStep})`);
    assert.ok(result.points[0].low <= result.points[0].value && result.points[0].value <= result.points[0].high);
});

test('holtForecast never goes above 100', () => {
    const values = Array.from({ length: 36 }, (_, i) => 30 + i * 2); // 30 ... 100
    for (const p of forecast.holtForecast(values, 144).points) assert.ok(p.value <= 100 && p.high <= 100);
});

test('the PC settling after a wake-up does not run the forecast to zero', () => {
    // real 10-minute averages from the first two hours after a wake-up (9 Nov 2026)
    const cpu = [22.3, 19.0, 14.1, 9.4, 9.7, 11.0, 13.0, 6.7, 7.3, 9.3, 7.2, 7.7];
    const memory = [84.1, 79.7, 77.5, 78.1, 79.3, 75.7, 75.8, 74.7, 75.2, 73.0, 75.9, 76.8];
    const cpuDay = forecast.holtForecast(cpu, 144).points[143].value;
    const memoryDay = forecast.holtForecast(memory, 144).points[143].value;
    assert.ok(cpuDay >= 4 && cpuDay <= 10, `CPU in 24 h ${cpuDay} should stay near today's 7 %`);
    assert.ok(memoryDay >= 72 && memoryDay <= 78, `memory in 24 h ${memoryDay} should stay near today's 76 %`);
});

test('a trend seen all day is trusted for longer than one seen for two hours', () => {
    assert.ok(forecast.dampingFor(144) > forecast.dampingFor(12));
    assert.ok(Math.abs(forecast.dampingFor(12) ** 6 - 0.5) < 1e-9, 'two hours of steps: the trend halves in an hour');
});

test('holtForecast of a flat series stays flat with a zero band', () => {
    const result = forecast.holtForecast(Array(12).fill(42), 6);
    for (const p of result.points) assert.equal(p.value, 42);
    assert.equal(result.rmse, 0);
});

test('holtForecast needs at least 6 readings and ignores nulls', () => {
    assert.equal(forecast.holtForecast([1, 2, 3], 5), null);
    assert.equal(forecast.holtForecast([null, null, 1, 2, 3, 4, 5], 5), null);
    assert.ok(forecast.holtForecast([null, 1, 2, 3, 4, 5, 6], 5));
});

test('linearTrend recovers slope and intercept', () => {
    const points = Array.from({ length: 10 }, (_, i) => ({ t: 1000 + i * 60000, v: 5 + i * 3 }));
    const fit = forecast.linearTrend(points);
    assert.ok(Math.abs(fit.slope - 3 / 60000) < 1e-9);
    assert.ok(Math.abs(fit.intercept - 5) < 1e-6);
    assert.equal(forecast.linearTrend([{ t: 1, v: 1 }]), null);
});

test('diskForecast reports growth per day and days until full', () => {
    const day = 86400000;
    const points = Array.from({ length: 8 }, (_, i) => ({ t: i * day, v: 100 + i * 2 })); // +2 GB a day
    const result = forecast.diskForecast(points, 200);
    assert.equal(result.gbPerDay, 2);
    assert.equal(result.daysUntilFull, 43); // (200 - 114) / 2
    const flat = forecast.diskForecast(points.map((p) => ({ t: p.t, v: 100 })), 200);
    assert.equal(flat.daysUntilFull, null);
});

test('bucketAverage averages into fixed buckets and skips nulls', () => {
    const rows = [{ t: 0, cpu: 10 }, { t: 30000, cpu: 20 }, { t: 60000, cpu: null }, { t: 90000, cpu: 40 }];
    const out = forecast.bucketAverage(rows, 60000, ['cpu']);
    assert.deepEqual(out, [{ t: 0, n: 2, cpu: 15 }, { t: 60000, n: 2, cpu: 40 }]);
});

// deterministic noise so the test never flakes
function noise(seed) {
    let s = seed;
    return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296 - 0.5; };
}

test('a steady load with noise forecasts close to its average, with a band that widens', () => {
    const rnd = noise(7);
    const values = Array.from({ length: 144 }, () => 20 + rnd() * 6); // 20 % plus or minus 3
    const result = forecast.holtForecast(values, 144);
    const end = result.points[143];
    assert.ok(Math.abs(end.value - 20) < 5, `24 h ahead should stay near 20, got ${end.value}`);
    assert.ok(result.rmse > 0 && result.rmse < 4, `rmse ${result.rmse}`);
    assert.ok(end.high - end.low > result.points[0].high - result.points[0].low, 'band widens with the horizon');
    assert.ok(end.low < end.value && end.value < end.high);
});

test('a noisy rising line keeps its slope at first, then the rise halves within 6 hours', () => {
    const rnd = noise(11);
    const values = Array.from({ length: 144 }, (_, i) => 30 + i * 0.2 + rnd() * 2);
    const p = forecast.holtForecast(values, 60).points.map((point) => point.value);
    const early = (p[5] - p[0]) / 5;
    assert.ok(Math.abs(early - 0.2) < 0.05, `slope ${early} should be close to 0.2`);
    const later = (p[41] - p[35]) / 6;
    assert.ok(later > 0 && later / early > 0.3 && later / early < 0.7, `36 steps later the rise is about half (${early} then ${later})`);
});

test('a trend seen for days is still trusted for 6 hours at most', () => {
    // 12.5 days of 10-minute averages without a break, rising 0.01 per step: before the cap, half the run (6 days)
    // decided how long the trend lasted, and 7 days ahead came out about 7 points higher
    const values = Array.from({ length: 1800 }, (_, i) => 10 + i * 0.01);
    assert.ok(Math.abs(forecast.dampingFor(1800) ** 36 - 0.5) < 1e-9, 'the trend halves within 36 steps');
    const week = forecast.holtForecast(values, 1008).points.at(-1).value;
    assert.ok(week - values.at(-1) < 1.5, `7 days ahead ${week} should stay near the last reading ${values.at(-1)}`);
});

test('holtForecast uses only the unbroken run of readings after a gap', () => {
    const tail = [40, 41, 42, 43, 44, 45];
    const withGap = [10, 12, 14, 16, null, ...tail];
    assert.deepEqual(forecast.holtForecast(withGap, 3), forecast.holtForecast(tail, 3));
});

test('diskForecast reports a shrinking disk as not growing', () => {
    const day = 86400000;
    const points = Array.from({ length: 8 }, (_, i) => ({ t: i * day, v: 150 - i * 2 }));
    const result = forecast.diskForecast(points, 200);
    assert.equal(result.daysUntilFull, null);
    assert.equal(result.gbPerDay, -2);
    assert.equal(result.totalGb, 200);
});
test('dailyForecast needs 6 days and gives at most 200 points for a year', () => {
    assert.equal(forecast.dailyForecast([20, 21, 22, 21, 20], 30), null);
    const days = Array.from({ length: 30 }, (_, i) => 30 + (i % 5)); // 30 ... 34, a steady working week
    const year = forecast.dailyForecast(days, 365);
    assert.ok(year.points.length <= 200, `${year.points.length} points`);
    assert.equal(year.points[year.points.length - 1].day, 365);
    assert.equal(year.stepDays, 2);
    for (const p of year.points) assert.ok(p.value >= 0 && p.value <= 100 && p.low <= p.value && p.value <= p.high);
    const month = forecast.dailyForecast(days, 30);
    assert.equal(month.points.length, 30);
    assert.deepEqual(month.points.map((p) => p.day).slice(0, 3), [1, 2, 3]);
});

test('a forecast a year ahead of a steady load stays at its usual level', () => {
    const days = Array.from({ length: 40 }, (_, i) => 30 + (i % 5));
    const end = forecast.dailyForecast(days, 365).points.pop();
    assert.ok(end.value > 27 && end.value < 37, `${end.value} should stay near 32`);
    assert.ok(end.low < end.value && end.high > end.value, 'with a range around it');
});

test('up to 2 days ahead the forecast works on 10 minute steps, further ahead on daily averages', () => {
    assert.equal(forecast.DAILY_AFTER_HOURS, 48);
    for (const hours of [1, 6, 24, 48]) assert.equal(forecast.usesDailyAverages(hours), false, `${hours} h on steps`);
    for (const hours of [49, 72, 168, 720, 8760]) assert.equal(forecast.usesDailyAverages(hours), true, `${hours} h on daily averages`);
});

test('horizonCheck: not rough once the samples go back as far as the forecast looks ahead', () => {
    const week = forecast.horizonCheck({ horizonHours: 24, historyHours: 200, retentionDays: 30 });
    assert.deepEqual([week.rough, week.reason], [false, null]);
    // a month ahead with samples kept for 30 days: the oldest sample hovers around 720 hours, which still counts
    assert.equal(forecast.horizonCheck({ horizonHours: 720, historyHours: 719, retentionDays: 30 }).rough, false);
    assert.equal(forecast.horizonCheck({ horizonHours: 8760, historyHours: 9000, retentionDays: 365 }).rough, false);
});

test('horizonCheck: a short history is rough and says whether waiting or a longer keep period fixes it', () => {
    const waiting = forecast.horizonCheck({ horizonHours: 8760, historyHours: 200, retentionDays: 365 });
    assert.deepEqual([waiting.rough, waiting.reason, waiting.waitHours], [true, 'history', 8560]);
    const deleted = forecast.horizonCheck({ horizonHours: 8760, historyHours: 200, retentionDays: 30 });
    assert.deepEqual([deleted.rough, deleted.reason, deleted.neededRetentionDays], [true, 'retention', 365]);
    // samples older than the keep period are about to be deleted, so they do not count as history
    const capped = forecast.horizonCheck({ horizonHours: 2160, historyHours: 5000, retentionDays: 30 });
    assert.deepEqual([capped.rough, capped.reason, capped.historyHours], [true, 'retention', 720]);
    const fresh = forecast.horizonCheck({ horizonHours: 24, historyHours: 0, retentionDays: 30 });
    assert.deepEqual([fresh.rough, fresh.reason, fresh.waitHours], [true, 'history', 24]);
});

test('diskReady gives a full date only once the readings span 6 days', () => {
    const hour = 3600 * 1000;
    const run = (days) => Array.from({ length: Math.round(days * 24) + 1 }, (_, i) => ({ t: i * hour, v: 100 + i * 0.5 }));
    assert.equal(forecast.DISK_READY_DAYS, 6);
    assert.equal(forecast.diskReady(forecast.diskForecast(run(5.9), 200)), false);
    assert.equal(forecast.diskReady(forecast.diskForecast(run(6), 200)), true);
    assert.equal(forecast.diskReady(null), false);
});

// The replay check (17 Dec 2026): 10-minute buckets, a forecast an hour (6 buckets) ahead
const BUCKET = 600000;
const START = 1700000000000 - (1700000000000 % BUCKET);
function seeded(seed) { let s = seed; return () => { s = (s * 16807) % 2147483647; return (s - 1) / 2147483646; }; }
const series = (n, f) => Array.from({ length: n }, (_, i) => ({ t: START + i * BUCKET, cpu: f(i) }));
const hourAhead = (buckets, extra = {}) => forecast.replayCheck(buckets, 'cpu', 6, { bucketMs: BUCKET, windowMs: 24 * 3600000, ...extra });

test('replayCheck: a random walk loses to the last reading held flat, so no line is kept', () => {
    const rand = seeded(7);
    let v = 50;
    const check = hourAhead(series(144 * 10, () => { v = Math.min(95, Math.max(5, v + (rand() - 0.5) * 4)); return v; }));
    assert.equal(check.verdict, 'loses');
    assert.equal(check.starts, 96); // capped at the newest 96 starting points
    assert.ok(check.errors.forecast >= check.errors.last, JSON.stringify(check.errors));
    const line = { points: [{ t: 1, value: 50, low: 45, high: 55 }] };
    assert.equal(forecast.keepIfChecked(line, check), null);
});

test('replayCheck: a slow steady rise and fall beats both simple guesses, so the line is kept', () => {
    const rand = seeded(11);
    const check = hourAhead(series(144 * 10, (i) => { const p = i % 576; return 40 + (p < 288 ? p : 576 - p) * 0.05 + (rand() - 0.5) * 0.4; }));
    assert.equal(check.verdict, 'beats');
    assert.ok(check.errors.forecast <= Math.min(check.errors.last, check.errors.sameTime), JSON.stringify(check.errors));
    assert.ok(check.band >= forecast.BAND_MIN_COVERAGE, `band ${check.band}`);
    const line = { points: [{ t: 1, value: 50, low: 45, high: 55 }] };
    assert.deepEqual(forecast.keepIfChecked(line, check), { ...line, band: true });
});

test('keepIfChecked drops a band that held too rarely but keeps the line', () => {
    const line = { rmse: 1, points: [{ t: 1, value: 50, low: 45, high: 55 }, { t: 2, value: 51, low: 44, high: 58 }] };
    const kept = forecast.keepIfChecked(line, { verdict: 'beats', band: 0.6 });
    assert.equal(kept.band, false);
    assert.deepEqual(kept.points, [{ t: 1, value: 50 }, { t: 2, value: 51 }]);
    assert.equal(forecast.keepIfChecked(line, { verdict: 'unchecked', band: 0.9 }), null);
    assert.equal(forecast.keepIfChecked(null, { verdict: 'beats', band: 0.9 }), null);
});

test('replayCheck: too few separate starting points is unchecked, not a loss', () => {
    // 30 hours of a steady rise: at most 29 hour-long stretches, fewer than the 48 needed
    const check = hourAhead(series(180, (i) => 20 + i * 0.1));
    assert.equal(check.verdict, 'unchecked');
    assert.ok(check.starts < forecast.CHECK_MIN_STARTS);
    assert.equal(check.needed, 48);
    assert.equal(check.errors, null);
    assert.equal(forecast.enoughChecks(47), false);
    assert.equal(forecast.enoughChecks(48), true);
});

test('beatsGuess: the forecast must miss at least 10 % less than the simple guess', () => {
    assert.equal(forecast.BEAT_MARGIN, 0.1);
    assert.equal(forecast.beatsGuess(89, 100), true);
    assert.equal(forecast.beatsGuess(90, 100), false, 'exactly 10 % less is not enough');
    assert.equal(forecast.beatsGuess(95, 100), false, 'a near tie is not a win');
    assert.equal(forecast.beatsGuess(100, 100), false, 'a tie is a loss');
    assert.equal(forecast.beatsGuess(0, 0), false, 'two perfect guesses are a tie');
    assert.equal(forecast.beatsGuess(NaN, 100), false);
    assert.equal(forecast.beatsGuess(10, null), false);
});

test('replayCheck: starting points are one horizon apart and skip the stretches the PC slept through', () => {
    const rand = seeded(3);
    const full = series(144 * 10, () => 50 + rand());
    // the PC asleep for the last 2 days: those buckets are missing
    const slept = full.filter((b) => b.t < START + 144 * 8 * BUCKET);
    const a = hourAhead(full, { maxStarts: 1000 });
    const b = hourAhead(slept, { maxStarts: 1000 });
    // 10 days of hour-long stretches, less the first day that has too little history before it
    assert.ok(a.starts > 200 && a.starts <= 240, `starts ${a.starts}`);
    assert.ok(b.starts < a.starts - 40, `starts ${b.starts} against ${a.starts}`);
});

test('unbrokenRun keeps only the buckets after the last gap', () => {
    const buckets = [0, 1, 2, 5, 6, 7].map((i) => ({ t: i * BUCKET }));
    assert.deepEqual(forecast.unbrokenRun(buckets, BUCKET).map((b) => b.t / BUCKET), [5, 6, 7]);
    assert.deepEqual(forecast.unbrokenRun(buckets, BUCKET, 2).map((b) => b.t / BUCKET), [0, 1, 2]);
});

test('pastRange describes the same time of day on earlier days and needs 3 of them', () => {
    const day = 86400000;
    const at = START + 20 * day;
    // one reading at the same clock time on each of the 5 days before, and noise 6 hours away that must be left out
    const buckets = [1, 2, 3, 4, 5].flatMap((d) => [{ t: at - d * day, cpu: d * 10 }, { t: at - d * day + 6 * 3600000, cpu: 99 }]);
    const range = forecast.pastRange(buckets, 'cpu', at);
    assert.deepEqual(range, { median: 30, low: 14, high: 46, days: 5 });
    assert.equal(forecast.pastRange(buckets.slice(0, 4), 'cpu', at), null);
    assert.deepEqual(forecast.pastDailyRange([10, null, 20, 30]), { median: 20, low: 12, high: 28, days: 3 });
    assert.equal(forecast.pastDailyRange([10, 20]), null);
});

test('a check that can never finish with the present settings says so, and names the settings that would do', () => {
    const bucketMs = 600000, HOUR_MS = 3600000;
    // full samples for the whole keep period: how many stretches really fit
    const starts = (days, hours) => {
        const buckets = Array.from({ length: days * 144 }, (_, i) => ({ t: i * bucketMs, cpu: 40 + (i % 7) }));
        return forecast.replayCheck(buckets, 'cpu', hours * 6, { bucketMs, windowMs: 24 * HOUR_MS }).starts;
    };
    const room = (retentionDays, horizonHours) => forecast.replayRoom({ horizonHours, retentionDays, bucketMs });
    assert.deepEqual(room(30, 24), { keptDays: 30, most: 29, keepDays: 49, maxHours: 14 });
    assert.equal(starts(30, 24), 29);
    // the two ways out really give 48 stretches, and one step less does not
    assert.deepEqual([starts(49, 24), room(49, 24)], [48, null]);
    assert.ok(starts(48, 24) < 48 && room(48, 24));
    assert.ok(starts(30, 14) >= 48 && room(30, 14) === null);
    assert.ok(starts(30, 15) < 48 && room(30, 15));
    assert.deepEqual([room(1, 24).most, room(1, 24).maxHours], [0, 0]);
});

test('the Hardware page never says that a check only needs time when the settings make it impossible', () => {
    const page = require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname, '../../frontend/admin/js/hardware.js'), 'utf8') + '\n;({ hardwareReplayReason });',
        { document: { addEventListener: () => {}, getElementById: () => null }, window: { addEventListener: () => {} }, localStorage: { getItem: () => null }, console });
    const say = (retentionDays, hours, starts) => page.hardwareReplayReason({ verdict: 'unchecked', starts, needed: 48, room: forecast.replayRoom({ horizonHours: hours, retentionDays, bucketMs: 600000 }) }, hours);
    assert.equal(say(30, 24, 29), 'It cannot be checked with these settings: that takes 48 past stretches of 24 hours, and samples kept for 30 days hold at most 29. Keep samples for 49 days or longer, or look at most 14 hours ahead');
    assert.equal(say(1, 24, 0), 'It cannot be checked with these settings: that takes 48 past stretches of 24 hours, and samples kept for 1 day hold at most 0. Keep samples for 49 days or longer');
    assert.equal(say(60, 24, 12), 'It is checked once there are 48 past stretches of 24 hours in which the PC was mostly on (12 so far)');
});
// <Jun Kai end>
