// Owner: Role 3, Jun Kai.
// The disk prediction on the Maintenance page: when the disk will be full, and a rough range around it (not a probability).
// The growth, the days left and the range are the one forecast of the whole product (hardware/diskTrend.js, from the
// hourly points of hardware/diskPoints.js), so the Hardware page and the dashboard show the same date. Here come the
// states the page words, and the kept answer. Statistics only, no AI.
// slopeRange, diskOutlook and predictor are unit-tested in tests/unit/maintenancePredict.test.js.
// <Jun Kai start>
const forecast = require('../hardware/forecast');
const { newestOf, tOf } = require('../hardware/diskTrend'); // the sign off time uses tOf with slopeRange
const { hourlyDisk } = require('../hardware/diskPoints');

const DAY_MS = 24 * 60 * 60 * 1000;
// a prediction needs 6 days of readings (the same wait as the Hardware page and the dashboard) and looks 14 days ahead
const READY_DAYS = forecast.DISK_READY_DAYS;
const AHEAD_DAYS = 14;
const CACHE_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
// the overview never waits longer than this for the readings
const WAIT_MS = 1500;

const round1 = (x) => Math.round(x * 10) / 10;
const cleanOf = (points) => (Array.isArray(points) ? points : []).filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.v));

// a straight line through the points: the growth a day and the standard error of that growth, or null. Only the sign off
// time uses it; a disk keeps what was written to it, so its growth is the average step (diskTrend.js)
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

// points [{ t, v: GB used }] and the disk size -> numbers and dates, the page writes the words. The dates (fullAt,
// earliestAt, latestAt) are counted from the newest reading (measuredAt, the start of its hour), and so are the days
// here; atNow counts the days from now each time the answer is given out.
// state: learning (readings on fewer than 6 days), steady (not growing), filling (the range reaches into the next 14
// days), far (the whole range is after them).
// spanDays: all the readings; rateDays: the days the growth was measured over (7 when the last week grew faster);
// netGb: the change over all the readings without the events in leftOut (one jump, up to three clean ups), without the files
// that came and went, and without what only came today (lately)
function diskOutlook(points, totalGb) {
    const list = cleanOf(points);
    const total = Number(totalGb) > 0 ? Number(totalGb) : null;
    const span = list.length >= 2 ? (list[list.length - 1].t - list[0].t) / DAY_MS : 0;
    const base = { readyDays: READY_DAYS, aheadDays: AHEAD_DAYS, spanDays: round1(span), totalGb: total, measuredAt: list.length ? new Date(list[list.length - 1].t).toISOString() : null };
    const fit = forecast.diskForecast(list, total);
    if (!forecast.diskReady(fit)) return { ...base, state: 'learning', recorded: fit ? fit.recordedDays : 0 };
    const out = {
        ...base, gbPerDay: fit.gbPerDay, usedGb: fit.lastUsedGb, freeGb: round1(Math.max(0, total - fit.lastUsedGb)),
        netGb: round1(fit.lastUsedGb - list[0].v - fit.leftOut.reduce((s, e) => s + e.gb, 0) - (fit.lately && !fit.lately.told ? fit.lately.gb : 0)), rateDays: fit.rateDays, faster: fit.faster,
        leftOut: fit.leftOut, files: fit.files, jumps: fit.jumps, lately: fit.lately, newestGb: round1(newestOf(list).gb), cleanUps: fit.cleanUps, days: fit.daysUntilFull, daysLow: fit.daysLow, daysHigh: fit.daysHigh,
        fullAt: fit.fullAt, earliestAt: fit.earliestAt, latestAt: fit.latestAt
    };
    return { ...out, state: fit.daysUntilFull === null ? 'steady' : growing(out) };
}

const growing = ({ days, daysLow }) => ((daysLow === null ? days : daysLow) <= AHEAD_DAYS ? 'filling' : 'far');

// The kept answer as it is given out at the time now: its dates stay, the days are counted from now to them.
// stale and usable: forecast.ageOf; refreshFailed: the last try to read the disk again brought nothing
function atNow(value, now, refreshFailed = false) {
    if (!value) return value;
    const out = { ...value, ...forecast.ageOf(value, now), refreshFailed };
    // what filled the disk hours ago says nothing about this moment
    if (value.lately && value.lately.days !== null && now - Date.parse(value.measuredAt) > value.lately.hours * 3600000) out.lately = { ...value.lately, days: null };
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

module.exports = { current, predictor, slopeRange, diskOutlook, atNow, daysWithExtra, tOf, READY_DAYS, AHEAD_DAYS, CACHE_MS };
// <Jun Kai end>
