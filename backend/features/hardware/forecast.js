// Owner: Role 3, Jun Kai.
// Usage forecasting for the Hardware page, statistics only (no AI, as agreed with the supervisor):
// Holt's damped trend (double exponential smoothing) for CPU, memory and GPU, the dates of the disk forecast
// (its growth is worked out in diskTrend.js), daily averages for forecasts more than 2 days ahead, the check of how far
// back the history goes, and the replay check that decides whether a forecast line is drawn at all. Pure functions, unit-tested in tests/unit/forecast.test.js.
// <Jun Kai start>
const diskTrend = require('./diskTrend');

const MIN_HISTORY = 6; // values before a forecast is made (an hour of 10 minute averages, or 6 days)
const ALPHAS = [0.2, 0.35, 0.5, 0.65, 0.8];
const BETAS = [0.02, 0.05, 0.1, 0.2, 0.3];
// An undamped trend runs on for the whole horizon, so two hours of the PC settling after a wake-up became
// "memory 0 % tomorrow". A trend is now trusted for about as long as it has been seen: it fades by half over
// half the unbroken run (at least 6 steps), and a run shorter than TRUST_STEPS (6 hours of 10-minute steps)
// counts for less. Since 18 Nov 2026 it also fades by half within TRUST_STEPS at the latest: on a PC that ran for
// days without a break, half the run was days, so a small trend of the last hour carried on for days (on the test
// data memory 7 days ahead came out at 92.7 % instead of 81.6 %). The forecast still continues from the current
// level, so a steep fall in the last hour can still reach 0 % within hours. For the daily forecast the cap is 36 days.
const MIN_HALF_LIFE_STEPS = 6;
const TRUST_STEPS = 36;
const MAX_HALF_LIFE_STEPS = TRUST_STEPS;
const dampingFor = (steps) => 0.5 ** (1 / Math.min(MAX_HALF_LIFE_STEPS, Math.max(MIN_HALF_LIFE_STEPS, steps / 2)));
const DAMPING = dampingFor(24);

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// A disk full date needs readings on this many days (diskTrend.js), on every page that shows one and in the detector
const DISK_READY_DAYS = diskTrend.READY_DAYS;
const diskReady = (fit) => Boolean(fit && fit.ready);

// One pass of Holt's damped method. Returns the final level and trend plus the one-step-ahead error.
function holt(values, alpha, beta, phi = DAMPING) {
    let level = values[0];
    let trend = 0; // learned from the data: one noisy first difference must not steer the whole forecast
    let squaredError = 0;
    for (let t = 1; t < values.length; t++) {
        const predicted = level + phi * trend;
        squaredError += (values[t] - predicted) ** 2;
        const previousLevel = level;
        level = alpha * values[t] + (1 - alpha) * predicted;
        trend = beta * (level - previousLevel) + (1 - beta) * phi * trend;
    }
    return { level, trend, rmse: values.length > 1 ? Math.sqrt(squaredError / (values.length - 1)) : 0 };
}

// Tries a small grid of smoothing factors and keeps the pair with the smallest one-step error
function fitHolt(values, phi = DAMPING) {
    let best = null;
    for (const alpha of ALPHAS) {
        for (const beta of BETAS) {
            const fit = holt(values, alpha, beta, phi);
            if (!best || fit.rmse < best.rmse) best = { ...fit, alpha, beta };
        }
    }
    return best;
}

// values: evenly spaced readings, oldest first; steps: how many future points to produce.
// Only the unbroken run of readings up to the latest one is used (a gap such as a night in hibernation is
// not a step). Returns null with fewer than 6 readings.
// - The trend is damped (see TRUST_STEPS above) and never carries the forecast further from the last level
//   than the readings moved within the run: CPU, memory and GPU swing around a level, they do not drift forever.
// - The band (about 80 %) starts at the typical one-step error and widens with sqrt(h), up to twice the usual
//   spread of the readings.
function holtForecast(values, steps, { min = 0, max = 100, phi } = {}) {
    let start = values.length;
    while (start > 0 && Number.isFinite(values[start - 1])) start--;
    const clean = values.slice(start);
    if (clean.length < MIN_HISTORY || steps < 1) return null;
    const damping = phi === undefined ? dampingFor(clean.length) : phi;
    const fit = fitHolt(clean, damping);
    const trend = fit.trend * Math.min(1, clean.length / TRUST_STEPS);
    const range = Math.max(...clean) - Math.min(...clean);
    const mean = clean.reduce((sum, v) => sum + v, 0) / clean.length;
    const spread = Math.sqrt(clean.reduce((sum, v) => sum + (v - mean) ** 2, 0) / clean.length);
    const bandCap = 2 * Math.max(fit.rmse, spread);
    const points = [];
    let carried = 0; // damping + damping^2 + ... + damping^h
    for (let h = 1; h <= steps; h++) {
        carried += damping ** h;
        const value = clamp(fit.level + clamp(carried * trend, -range, range), min, max);
        const halfBand = 1.28 * Math.min(fit.rmse * Math.sqrt(h), bandCap);
        points.push({ value: round1(value), low: round1(clamp(value - halfBand, min, max)), high: round1(clamp(value + halfBand, min, max)) });
    }
    return { points, rmse: round1(fit.rmse), trendPerStep: round1(trend), alpha: fit.alpha, beta: fit.beta, damping: Math.round(damping * 1000) / 1000 };
}

// Least-squares line through { t (ms), v } points: slope in value per ms
function linearTrend(points) {
    const clean = points.filter((p) => Number.isFinite(p.v) && Number.isFinite(p.t));
    if (clean.length < 2) return null;
    const n = clean.length;
    const t0 = clean[0].t;
    let sumT = 0; let sumV = 0; let sumTT = 0; let sumTV = 0;
    for (const p of clean) {
        const t = p.t - t0;
        sumT += t; sumV += p.v; sumTT += t * t; sumTV += t * p.v;
    }
    const denominator = n * sumTT - sumT * sumT;
    if (denominator === 0) return null;
    const slope = (n * sumTV - sumT * sumV) / denominator;
    const intercept = (sumV - slope * sumT) / n;
    return { slope, intercept, t0, n };
}

// The disk forecast of the whole product: the growth, the days left with their range (diskTrend.js) and their dates.
// points: the hourly used GB of at most 30 days (diskPoints.js); null without readings or a disk size
function diskForecast(points, totalGb, now) {
    const fit = diskTrend.diskForecast(points, totalGb, now);
    if (!fit) return null;
    const date = (days) => dateAfter(fit.measuredAt, days);
    return { ...fit, fullAt: date(fit.daysUntilFull), earliestAt: date(fit.daysLow), latestAt: date(fit.daysHigh) };
}

// The dates of a disk forecast are counted from its newest reading, so they never move without a new one. Every page
// that shows one (Maintenance, its window and archive rows, Hardware, the dashboard) uses these two limits.
const STALE_MS = 26 * 3600000;       // the readings are hourly averages, and one night without any is normal
const UNUSABLE_MS = 3 * 86400000;    // longer than a weekend: too much can have changed on the disk to plan by it
const MAX_DAYS = 1000000;            // a growth of almost zero gives more days than a date can hold

const msOf = (at) => (at ? Date.parse(at) : NaN);
const dateAfter = (measuredAt, days) => (days === null || !Number.isFinite(msOf(measuredAt)) ? null : new Date(msOf(measuredAt) + Math.min(days, MAX_DAYS) * 86400000).toISOString());

// whole days from now to that date, never below 0. A clock that was set back adds no days to the forecast
function daysUntil(date, measuredAt, now) {
    if (!Number.isFinite(msOf(date)) || !Number.isFinite(msOf(measuredAt))) return null;
    return Math.max(0, Math.round((msOf(date) - Math.max(now, msOf(measuredAt))) / 86400000));
}

// The end of an estimate: the last date of its range. A range whose growth is too uneven for a last date has no end. An
// estimate without a range ends half a day after its full date, because its days are rounded to whole ones
const endOf = (disk) => (disk && disk.latestAt ? msOf(disk.latestAt) : disk && disk.earliestAt ? NaN : msOf(disk && disk.fullAt) + 12 * 3600000);

// stale: the page says from when the estimate is; usable: it may still support a recommendation; due: the full date of an
// old estimate is over; passed: its whole range is over. No time of a reading means stale and not usable
function ageOf(disk, now) {
    const age = now - msOf(disk && disk.measuredAt);
    const stale = !(age < STALE_MS);
    return { stale, usable: age < UNUSABLE_MS, due: stale && msOf(disk && disk.fullAt) <= now, passed: stale && endOf(disk) <= now };
}

// Averages rows into fixed buckets: rows [{ t, ...numbers }] -> [{ t, n, ...averages }]
function bucketAverage(rows, bucketMs, keys) {
    const buckets = new Map();
    for (const row of rows) {
        const t = Math.floor(row.t / bucketMs) * bucketMs;
        let b = buckets.get(t);
        if (!b) { b = { t, n: 0, sums: {}, counts: {} }; buckets.set(t, b); }
        b.n++;
        for (const key of keys) {
            if (!Number.isFinite(row[key])) continue;
            b.sums[key] = (b.sums[key] || 0) + row[key];
            b.counts[key] = (b.counts[key] || 0) + 1;
        }
    }
    return [...buckets.values()].sort((a, b) => a.t - b.t).map((b) => {
        const out = { t: b.t, n: b.n };
        for (const key of keys) out[key] = b.counts[key] ? round1(b.sums[key] / b.counts[key]) : null;
        return out;
    });
}

// Forecasts more than DAILY_AFTER_HOURS (2 days) ahead work on one average per day instead of 10 minute steps. Until
// 18 Nov 2026 the steps went up to 7 days, but they carry on from the current level: a forecast 7 days ahead made at
// night showed tonight's low CPU, while 30 days ahead on the daily averages showed the usual level.
const DAILY_AFTER_HOURS = 48;
const usesDailyAverages = (hours) => Number(hours) > DAILY_AFTER_HOURS;

// values: daily averages, oldest first, only the days that have samples; days: how far ahead.
// Returns the Holt result with at most maxPoints points, each { day (1 = tomorrow), value, low, high }, or null
// with fewer than 6 days. The damped trend fades within weeks, so far ahead this is the usual level and range.
function dailyForecast(values, days, maxPoints = 200) {
    const result = holtForecast(values, days);
    if (!result) return null;
    const stepDays = Math.max(1, Math.ceil(days / maxPoints));
    const points = [];
    result.points.forEach((p, i) => { if ((i + 1) % stepDays === 0 || i === result.points.length - 1) points.push({ day: i + 1, ...p }); });
    return { ...result, points, stepDays };
}

// The history is long enough once the stored samples go back as far as the forecast looks ahead (5 % short counts: the
// hourly clean-up keeps the oldest sample hovering around the keep period).
// rough: the history is shorter than the horizon. reason 'history': it gets there by waiting (waitHours);
// reason 'retention': samples are deleted before it can (neededRetentionDays is the keep period that would do).
const HISTORY_TOLERANCE = 0.95;
// keptForGood: a forecast more than 2 days ahead reads the daily summaries, which are never deleted (no 'retention' reason)
function horizonCheck({ horizonHours, historyHours, retentionDays, keptForGood = false }) {
    const keptHours = keptForGood ? Infinity : retentionDays * 24;
    const history = Math.max(0, Math.min(Number(historyHours) || 0, keptHours));
    const base = { horizonHours, historyHours: Math.round(history), retentionDays, keptForGood };
    if (history >= horizonHours * HISTORY_TOLERANCE) return { ...base, rough: false, reason: null, waitHours: 0 };
    if (keptHours < horizonHours * HISTORY_TOLERANCE) return { ...base, rough: true, reason: 'retention', waitHours: null, neededRetentionDays: Math.ceil(horizonHours / 24) };
    return { ...base, rough: true, reason: 'history', waitHours: Math.ceil(horizonHours - history) };
}

// The unbroken run of buckets [{ t (ms) }] that ends at index end: a gap of more than one and a half buckets (the PC
// was hibernated) is not a step. Used by the live forecast and by the replay check, so both see the same history.
function unbrokenRun(buckets, bucketMs, end = buckets.length - 1) {
    let cut = end;
    while (cut > 0 && buckets[cut].t - buckets[cut - 1].t <= bucketMs * 1.5) cut--;
    return buckets.slice(Math.max(0, cut), end + 1);
}

function median(values) {
    const s = values.slice().sort((a, b) => a - b);
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// value at fraction q of the sorted list, straight line between neighbours
function quantile(sorted, q) {
    const at = (sorted.length - 1) * q;
    const low = Math.floor(at);
    return sorted[low] + (sorted[Math.min(sorted.length - 1, low + 1)] - sorted[low]) * (at - low);
}

// The replay check (17 Dec 2026). A line is only drawn for a part whose forecast beat two simple guesses on this PC's
// own past samples: the last reading held flat, and the median of the same time on up to 7 earlier days. The forecast
// is made again from past starting points as if it were then, each starting point one horizon apart so the checked
// stretches do not overlap and every one counts once. Too few starting points means it cannot be checked yet, which
// is not the same as a forecast that lost: both draw no line, and the page says which. The band of a forecast that
// wins is kept only when it held often enough (it aims at about 80 %); BAND_MIN_COVERAGE is the floor.
const CHECK_MIN_STARTS = 48;
const CHECK_MAX_STARTS = 96;
const BAND_MIN_COVERAGE = 0.7;
const SAME_TIME_DAYS = 7;
const SAME_TIME_MIN_DAYS = 3;
const DAY_MS = 86400000;

// The rule every "beats the simple guess" check uses, here and on the Maintenance page (maintenance/outlook.js).
// enoughChecks: enough separate checks to say anything. beatsGuess: the forecast's total miss must be at least
// BEAT_MARGIN smaller than the guess's, so a near tie on a noisy history is not called a win (a tie is a loss).
// BEAT_MARGIN is a fixed rule of this project for "clearly better", not a probability.
const BEAT_MARGIN = 0.1;
const enoughChecks = (n, needed = CHECK_MIN_STARTS) => n >= needed;
const beatsGuess = (miss, guessMiss) => Number.isFinite(miss) && Number.isFinite(guessMiss) && miss < guessMiss * (1 - BEAT_MARGIN);

// The stretches lie side by side, so how many fit is decided by how long samples are kept: 30 days hold at most 29
// stretches of 24 hours, however long one waits. Null when enough fit. Otherwise { keptDays, most, keepDays (the
// shortest keep period that would do), maxHours (the furthest whole hours ahead that could be checked now, or 0) }
function replayRoom({ horizonHours, retentionDays, bucketMs, needed = CHECK_MIN_STARTS }) {
    const kept = (retentionDays * DAY_MS) / bucketMs - MIN_HISTORY; // the oldest stretch needs an hour of samples before it
    const steps = Math.round((horizonHours * 3600000) / bucketMs);
    const most = Math.max(0, Math.floor(kept / steps));
    if (enoughChecks(most, needed)) return null;
    return { keptDays: retentionDays, most, keepDays: Math.ceil(((needed * steps + MIN_HISTORY) * bucketMs) / DAY_MS), maxHours: Math.max(0, Math.floor((kept / needed) * (bucketMs / 3600000))) };
}

// buckets: [{ t (ms), [key]: number|null }] oldest first, bucketMs apart with gaps where the PC slept.
// steps: the horizon in buckets; windowMs: how much history the live forecast reads (the same here).
// Returns { verdict: 'beats' | 'loses' | 'unchecked', starts, needed, errors: { forecast, last, sameTime }, band }
// where errors are the mean absolute error in percentage points and band is the share of readings inside the band.
function replayCheck(buckets, key, steps, { bucketMs, windowMs, minStarts = CHECK_MIN_STARTS, maxStarts = CHECK_MAX_STARTS } = {}) {
    const index = new Map(buckets.map((b, i) => [b.t, i]));
    const valueAt = (t) => { const i = index.get(t); return i === undefined ? null : buckets[i][key]; };
    const sums = { forecast: 0, last: 0, sameTime: 0 };
    let starts = 0; let inBand = 0; let banded = 0;
    const lastT = buckets.length ? buckets[buckets.length - 1].t : 0;
    for (let origin = lastT - steps * bucketMs; buckets.length && origin >= buckets[0].t && starts < maxStarts; origin -= steps * bucketMs) {
        const at = index.get(origin);
        if (at === undefined) continue;
        const history = unbrokenRun(buckets, bucketMs, at).filter((b) => b.t > origin - windowMs).map((b) => b[key]);
        const result = holtForecast(history, steps);
        if (!result) continue;
        const last = history[history.length - 1];
        const errors = { forecast: 0, last: 0, sameTime: 0 };
        let seen = 0; let hits = 0;
        for (let h = 1; h <= steps; h++) {
            const t = origin + h * bucketMs;
            const actual = valueAt(t);
            if (!Number.isFinite(actual)) continue;
            const earlier = [];
            for (let d = 1; d <= SAME_TIME_DAYS; d++) {
                const v = t - d * DAY_MS <= origin ? valueAt(t - d * DAY_MS) : null;
                if (Number.isFinite(v)) earlier.push(v);
            }
            const sameTime = earlier.length >= SAME_TIME_MIN_DAYS ? median(earlier) : last;
            const p = result.points[h - 1];
            errors.forecast += Math.abs(p.value - actual);
            errors.last += Math.abs(last - actual);
            errors.sameTime += Math.abs(sameTime - actual);
            if (actual >= p.low && actual <= p.high) hits++;
            seen++;
        }
        // a starting point counts only when most of what followed it was measured (the PC was not asleep)
        if (seen < steps * 0.8) continue;
        for (const k of Object.keys(sums)) sums[k] += errors[k] / seen;
        inBand += hits; banded += seen; starts++;
    }
    const out = { starts, needed: minStarts, errors: null, band: banded ? Math.round((100 * inBand) / banded) / 100 : null };
    if (!enoughChecks(starts, minStarts)) return { ...out, verdict: 'unchecked' };
    // compared before rounding, so two close errors cannot tie or swap; it must win by BEAT_MARGIN
    const verdict = beatsGuess(sums.forecast, Math.min(sums.last, sums.sameTime)) ? 'beats' : 'loses';
    const errors = { forecast: round1(sums.forecast / starts), last: round1(sums.last / starts), sameTime: round1(sums.sameTime / starts) };
    return { ...out, errors, verdict };
}

// A part's forecast series is only sent when it beat the simple guesses (check from replayCheck); its band (low and
// high on every point) only when the band held at least BAND_MIN_COVERAGE of the time. band: false tells the page.
function keepIfChecked(series, check) {
    if (!series || !check || check.verdict !== 'beats') return null;
    if (check.band !== null && check.band >= BAND_MIN_COVERAGE) return { ...series, band: true };
    return { ...series, band: false, points: series.points.map((p) => ({ t: p.t, value: p.value })) };
}

// What past days showed at one time of day: every bucket within half an hour of atT's clock time on the days before
// it (up to `days`), as { median, low (10th percentile), high (90th percentile), days }. Null with fewer than 3 days.
// This describes the past, it is never a forecast.
function pastRange(buckets, key, atT, { days = 14, halfWindowMs = 1800000 } = {}) {
    const clock = ((atT % DAY_MS) + DAY_MS) % DAY_MS;
    const values = []; const seenDays = new Set();
    for (const b of buckets) {
        if (b.t >= atT - halfWindowMs || b.t < atT - days * DAY_MS - halfWindowMs || !Number.isFinite(b[key])) continue;
        const diff = Math.abs((((b.t % DAY_MS) + DAY_MS) % DAY_MS) - clock);
        if (Math.min(diff, DAY_MS - diff) > halfWindowMs) continue;
        values.push(b[key]);
        seenDays.add(Math.round((atT - b.t) / DAY_MS));
    }
    if (seenDays.size < SAME_TIME_MIN_DAYS) return null;
    const sorted = values.sort((a, b) => a - b);
    return { median: round1(median(sorted)), low: round1(quantile(sorted, 0.1)), high: round1(quantile(sorted, 0.9)), days: seenDays.size };
}

// The same for daily averages: the spread of the days themselves
function pastDailyRange(values) {
    const clean = values.filter(Number.isFinite);
    if (clean.length < SAME_TIME_MIN_DAYS) return null;
    const sorted = clean.slice().sort((a, b) => a - b);
    return { median: round1(median(sorted)), low: round1(quantile(sorted, 0.1)), high: round1(quantile(sorted, 0.9)), days: clean.length };
}

function round1(n) { return Math.round(n * 10) / 10; }

module.exports = {
    holt, fitHolt, holtForecast, dailyForecast, horizonCheck, linearTrend, diskForecast, diskReady, DISK_READY_DAYS, dateAfter, daysUntil, ageOf, STALE_MS, UNUSABLE_MS, bucketAverage, clamp, dampingFor, DAILY_AFTER_HOURS, usesDailyAverages,
    unbrokenRun, replayCheck, replayRoom, keepIfChecked, pastRange, pastDailyRange, enoughChecks, beatsGuess, BEAT_MARGIN, CHECK_MIN_STARTS, BAND_MIN_COVERAGE
};
// <Jun Kai end>
