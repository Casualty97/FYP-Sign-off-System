// Owner: Role 3, Jun Kai.
// The disk prediction on the Maintenance page: when the disk will be full, and a rough range around it (not a probability).
// It starts from the same hourly points as the Hardware page's disk forecast (hardware/diskPoints.js), so the middle
// value is the same number as "Disk full in" there while that page looks up to 48 hours ahead (its daily forecast
// further ahead uses daily averages). The range comes from one average a day and how far those spread around the
// straight line. Statistics only, no AI.
// slopeRange, dailyMeans, diskOutlook and predictor are unit-tested in tests/unit/maintenancePredict.test.js.
// <Jun Kai start>
const forecast = require('../hardware/forecast');
const { hourlyDisk } = require('../hardware/diskPoints');

const DAY_MS = 24 * 60 * 60 * 1000;
// a prediction needs 6 days of readings (the same wait as the Hardware page and the dashboard) and looks 14 days ahead
const READY_DAYS = forecast.DISK_READY_DAYS;
const AHEAD_DAYS = 14;
// t values for a range that holds 8 in 10 likely growth rates, by degrees of freedom (days - 2); 1.282 past 30
const T80 = [NaN, 3.078, 1.886, 1.638, 1.533, 1.476, 1.44, 1.415, 1.397, 1.383, 1.372, 1.363, 1.356, 1.35, 1.345, 1.341,
    1.337, 1.333, 1.33, 1.328, 1.325, 1.323, 1.321, 1.319, 1.318, 1.316, 1.315, 1.314, 1.313, 1.311, 1.31];
const tOf = (df) => (df > 30 ? 1.282 : T80[df]);
const CACHE_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
// the overview never waits longer than this for the readings
const WAIT_MS = 1500;

const round1 = (x) => Math.round(x * 10) / 10;
const cleanOf = (points) => (Array.isArray(points) ? points : []).filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.v));

// a straight line through the points: the growth in GB a day and the standard error of that growth, or null
function slopeRange(points) {
    const list = cleanOf(points);
    const n = list.length;
    if (n < 3) return null;
    const xs = list.map((p) => (p.t - list[0].t) / DAY_MS);
    const mx = xs.reduce((s, x) => s + x, 0) / n;
    const my = list.reduce((s, p) => s + p.v, 0) / n;
    let sxx = 0;
    let sxy = 0;
    for (let i = 0; i < n; i++) {
        sxx += (xs[i] - mx) ** 2;
        sxy += (xs[i] - mx) * (list[i].v - my);
    }
    if (sxx === 0) return null;
    const gbPerDay = sxy / sxx;
    let sse = 0;
    for (let i = 0; i < n; i++) sse += (list[i].v - my - gbPerDay * (xs[i] - mx)) ** 2;
    return { gbPerDay, se: Math.sqrt(sse / (n - 2) / sxx), n };
}

// one average a (UTC) day: an hourly reading leans on the hour before it, so the range is worked out on days
function dailyMeans(points) {
    const days = new Map();
    for (const p of cleanOf(points)) {
        const key = Math.floor(p.t / DAY_MS);
        const day = days.get(key) || { t: 0, v: 0, n: 0 };
        day.t += p.t;
        day.v += p.v;
        day.n += 1;
        days.set(key, day);
    }
    return Array.from(days.values(), (day) => ({ t: day.t / day.n, v: day.v / day.n }));
}

// points [{ t, v: GB used }] and the disk size -> numbers and dates, the page writes the words. The dates (fullAt,
// earliestAt, latestAt) are counted from the newest reading (measuredAt, the start of its hour), and so are the days
// here; atNow counts the days from now each time the answer is given out.
// state: learning (under 6 days of readings), steady (not growing), filling (the range reaches into the next 14 days),
// far (the whole range is after them)
function diskOutlook(points, totalGb) {
    const list = cleanOf(points);
    const total = Number(totalGb) > 0 ? Number(totalGb) : null;
    const span = list.length >= 2 ? (list[list.length - 1].t - list[0].t) / DAY_MS : 0;
    const base = { readyDays: READY_DAYS, aheadDays: AHEAD_DAYS, spanDays: round1(span), totalGb: total, measuredAt: list.length ? new Date(list[list.length - 1].t).toISOString() : null };
    if (!total || round1(span) < READY_DAYS) return { ...base, state: 'learning', recorded: total ? Math.floor(span) : 0 };
    const fit = forecast.diskForecast(list, total);
    if (!fit) return { ...base, state: 'learning', recorded: 0 };
    const free = Math.max(0, total - fit.lastUsedGb);
    const out = {
        ...base, gbPerDay: fit.gbPerDay, usedGb: fit.lastUsedGb, freeGb: round1(free),
        netGb: round1(fit.lastUsedGb - list[0].v), days: fit.daysUntilFull, daysLow: null, daysHigh: null, fullAt: null, earliestAt: null, latestAt: null
    };
    if (fit.daysUntilFull === null) return { ...out, state: 'steady' };
    // the range: the fastest and the slowest likely growth; a slowest growth of zero or less leaves the far end open
    const range = slopeRange(dailyMeans(list));
    const days = fit.daysUntilFull;
    if (range) {
        const fast = range.gbPerDay + tOf(range.n - 2) * range.se;
        const slow = range.gbPerDay - tOf(range.n - 2) * range.se;
        out.daysLow = fast > 0 ? Math.min(days, Math.floor(free / fast)) : days;
        out.daysHigh = slow > 0 ? Math.max(days, Math.ceil(free / slow)) : null;
    }
    const date = (d) => forecast.dateAfter(out.measuredAt, d);
    return { ...out, fullAt: date(days), earliestAt: date(out.daysLow), latestAt: date(out.daysHigh), state: growing(out) };
}

const growing = ({ days, daysLow }) => ((daysLow === null ? days : daysLow) <= AHEAD_DAYS ? 'filling' : 'far');

// The kept answer as it is given out at the time now: its dates stay, the days are counted from now to them.
// stale and usable: forecast.ageOf; refreshFailed: the last try to read the disk again brought nothing
function atNow(value, now, refreshFailed = false) {
    if (!value) return value;
    const out = { ...value, ...forecast.ageOf(value, now), refreshFailed };
    if (!value.fullAt) return out;
    const left = (date) => forecast.daysUntil(date, value.measuredAt, now);
    Object.assign(out, { days: left(value.fullAt), daysLow: left(value.earliestAt), daysHigh: left(value.latestAt) });
    return { ...out, state: growing(out) };
}

// days until full, counted from the newest reading, when extraGb more space were free (less when it is negative),
// worked out the same way as forecast.diskForecast, so extraGb 0 gives the days to disk.fullAt; null when the disk is
// not growing or still learning
function daysWithExtra(disk, extraGb) {
    if (!disk || !['filling', 'far'].includes(disk.state)) return null;
    const rate = Number(disk.gbPerDay);
    const total = Number(disk.totalGb);
    const used = Number(disk.usedGb);
    if (!(rate >= 0.01) || !Number.isFinite(total) || !Number.isFinite(used) || !Number.isFinite(extraGb)) return null;
    return Math.max(0, Math.round((total - used + extraGb) / rate));
}

// the newest prediction: the readings are read again every 10 minutes, and a slow or failed read gives the last answer
// with the dates it had
function predictor({ load = hourlyDisk, clock = Date.now, waitMs = WAIT_MS } = {}) {
    let cache = { at: -Infinity, value: null, failed: false };
    let running = null;
    function refresh() {
        if (!running) {
            running = load()
                .then(({ points, totalGb }) => {
                    cache = { at: clock(), value: { ...diskOutlook(points, totalGb), madeAt: new Date(clock()).toISOString() }, failed: false };
                })
                .catch(() => { cache = { at: clock() - CACHE_MS + RETRY_MS, value: cache.value, failed: true }; })
                .finally(() => { running = null; });
        }
        return running;
    }
    return async function current() {
        const kept = clock() - cache.at;
        if (kept >= 0 && kept < CACHE_MS) return atNow(cache.value, clock(), cache.failed); // below 0: the clock was set back
        let timer;
        const late = new Promise((resolve) => { timer = setTimeout(() => resolve('late'), waitMs); });
        try {
            const slow = (await Promise.race([refresh(), late])) === 'late';
            return atNow(cache.value, clock(), slow || cache.failed);
        } finally {
            clearTimeout(timer);
        }
    };
}

const current = predictor();

module.exports = { current, predictor, slopeRange, dailyMeans, diskOutlook, atNow, daysWithExtra, tOf, READY_DAYS, AHEAD_DAYS, CACHE_MS };
// <Jun Kai end>
