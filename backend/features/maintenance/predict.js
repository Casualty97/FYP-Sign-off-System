// Owner: Role 3, Jun Kai.
// When the disk will be full, and a rough range around it (not a probability): the one answer of the whole product. The
// growth, the days left and the range come from hardware/diskTrend.js and the hourly points of hardware/diskPoints.js. Here
// come the states, the words (left) and the kept answer. Every place that shows a time until the disk is full takes it from
// here: the Maintenance page with its window and archive rows, the Hardware page, the dashboard and the incidents. The list
// of these places is in docs/features/disk-forecast.md. Statistics only, no AI.
// slopeRange, diskOutlook and predictor are unit-tested in tests/unit/maintenancePredict.test.js.
// <Jun Kai start>
const forecast = require('../hardware/forecast');
const { tOf } = require('../hardware/diskTrend'); // the sign off time uses it with slopeRange
const { hourlyDisk } = require('../hardware/diskPoints');
const { createOneRead } = require('./oneRead');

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
function diskOutlook(points, totalGb, now) {
    const list = cleanOf(points);
    const total = Number(totalGb) > 0 ? Number(totalGb) : null;
    const span = list.length >= 2 ? (list[list.length - 1].t - list[0].t) / DAY_MS : 0;
    const base = { readyDays: READY_DAYS, aheadDays: AHEAD_DAYS, spanDays: round1(span), totalGb: total, measuredAt: list.length ? new Date(list[list.length - 1].t).toISOString() : null };
    const fit = forecast.diskForecast(list, total, now);
    if (!forecast.diskReady(fit)) return { ...base, state: 'learning', recorded: fit ? fit.recordedDays : 0 };
    const out = {
        ...base, gbPerDay: fit.gbPerDay, usedGb: fit.lastUsedGb, freeGb: round1(Math.max(0, total - fit.lastUsedGb)),
        netGb: round1(fit.lastUsedGb - list[0].v - fit.leftOut.reduce((s, e) => s + e.gb, 0) - (fit.lately && !fit.lately.told ? fit.lately.gb : 0)), rateDays: fit.rateDays, faster: fit.faster,
        leftOut: fit.leftOut, files: fit.files, jumps: fit.jumps, lately: fit.lately, newestGb: fit.newestGb, newestOn: fit.newestOn, cleanUps: fit.cleanUps, cleanedAt: fit.cleanedAt, days: fit.daysUntilFull, daysLow: fit.daysLow, daysHigh: fit.daysHigh,
        fullAt: fit.fullAt, earliestAt: fit.earliestAt, latestAt: fit.latestAt
    };
    return { ...out, state: fit.daysUntilFull === null ? 'steady' : growing(out) };
}

// "about 18 hours", "about 6 days": one way to say a time until full. n and unit are the same as a big number
const YEARS = 3650;
const RISE_DAYS = 30; // as far as the widest alarm of a slow rise looks (D in aiops/detectors.js)
function timeWords(hours) {
    const word = (n, one) => ({ n, unit: n === 1 ? one : one + 's', text: `about ${n} ${n === 1 ? one : one + 's'}` });
    return hours < 36 ? word(Math.max(1, Math.round(hours)), 'hour') : daysWords(Math.round(hours / 24));
}
function daysWords(days) {
    const text = days < 1 ? 'less than a day' : days > YEARS ? 'more than 10 years' : `about ${days} ${days === 1 ? 'day' : 'days'}`;
    return { n: days < 1 || days > YEARS ? null : days, unit: days === 1 ? 'day' : 'days', text };
}
const rangeWords = (low, high) => (low === null || low === undefined || low === high || low > YEARS ? '' : high === null || high > YEARS ? (low < 1 ? 'not before today' : `not before ${low} ${low === 1 ? 'day' : 'days'}`) : `${low} to ${high} days`);

// The time until the disk is full in the words of every page, for an answer at the time now. kind: now (something fills the disk
// at this moment, sooner than the whole days say), before (it did when the readings stopped, and none after that says whether it
// goes on), days, none (not growing), due and over (the date, or the whole range, of an old estimate has passed). text and range
// go into a sentence, basis says at what speed (brief: the same for a small card, which has room for two short lines), gbPerDay is that speed. at: the full date, firstAt: the first day it may be full.
// rise: the answer at the speed of the newest 24 hours, when that is sooner and goes on. It counts while an incident about a rise is
// open. came: what these hours brought when it does not go on, for example a copy that is over. That is named beside the days
function leftOf(value, now) {
    const { days, daysLow, lately } = value, measured = Date.parse(value.measuredAt);
    const by = `at the growth of the last ${value.rateDays} ${value.rateDays === 1 ? 'day' : 'days'}`;
    const day = value.newestGb > 0 && value.newestOn && !value.stale ? (value.freeGb / value.newestGb) * 24 : Infinity;
    const fresh = Boolean(lately && lately.fresh) && now - measured <= lately.hours * 3600000;
    // whole days of 0 mean less than one. An old speed does not hide a date that is over
    if (lately && lately.days !== null && value.usable && (days === null || lately.days < Math.max(1, days)) && (fresh || !(value.due || value.passed))) {
        const start = Math.max(now, measured), at = (fresh ? measured : start) + lately.days * DAY_MS;
        const words = timeWords(Math.max(0, at - start) / 3600000), date = new Date(Math.max(start, at)).toISOString();
        return { kind: fresh ? 'now' : 'before', ...words, range: '', basis: fresh ? `at the speed of the newest ${lately.hours} hours of readings` : 'at the speed before the break in the readings', brief: fresh ? 'at this speed' : 'at its last speed', gbPerDay: lately.perDay, at: date, firstAt: date };
    }
    const came = lately && !value.stale ? `${Math.round(lately.gb)} GB came in ` : ''; // named beside the days
    const base = { n: null, unit: '', range: '', basis: '', gbPerDay: 0, at: value.fullAt, firstAt: value.earliestAt || value.fullAt, came: came && `${came}the ${lately.inDays > 1 ? 'newest 24 hours of readings' : 'last 24 hours'}`, brief: came && came + (lately.inDays > 1 ? `${Math.ceil(lately.inDays)} days` : '24 h') };
    if (day <= RISE_DAYS * 24 && !(days !== null && days * 24 <= day)) {
        const at = new Date(measured + day * 3600000).toISOString(), range = days === null ? '' : rangeWords(daysLow, value.daysHigh);
        base.rise = { ...base, came: '', kind: 'rise', ...timeWords(day), basis: 'at the speed of the newest 24 hours of readings', brief: 'at its 24 h speed', gbPerDay: value.newestGb, at, firstAt: at, byDays: days === null ? 'not growing' : daysWords(days).text + (range && ` (${range})`) };
    }
    if (days === null) return { ...base, kind: 'none', text: 'not growing' };
    if (value.passed) return { ...base, kind: 'over', text: 'date has passed', gbPerDay: value.gbPerDay };
    if (value.due) return { ...base, kind: 'due', text: 'may be full by now', gbPerDay: value.gbPerDay };
    return { ...base, kind: 'days', ...daysWords(days), range: rangeWords(daysLow, value.daysHigh), basis: by, gbPerDay: value.gbPerDay };
}

const growing = ({ days, daysLow }) => ((daysLow === null ? days : daysLow) <= AHEAD_DAYS ? 'filling' : 'far');

// The kept answer as it is given out at the time now: its dates stay, the days are counted from now to them.
// stale and usable: forecast.ageOf; refreshFailed: the last try to read the disk again brought nothing; left: leftOf
function atNow(value, now, refreshFailed = false) {
    if (!value) return value;
    const out = { ...value, ...forecast.ageOf(value, now), refreshFailed };
    if (value.state === 'learning') return out;
    if (value.fullAt) {
        const left = (date) => forecast.daysUntil(date, value.measuredAt, now);
        Object.assign(out, { days: left(value.fullAt), daysLow: left(value.earliestAt), daysHigh: left(value.latestAt) });
        out.state = growing(out);
    }
    out.left = leftOf(out, now);
    // what filled the disk hours ago, or before the PC was off, says nothing about this moment
    if (out.lately && out.lately.days !== null && out.left.kind !== 'now' && !(value.lately.fresh && now - Date.parse(value.measuredAt) <= value.lately.hours * 3600000)) out.lately = { ...value.lately, days: null };
    return out;
}

// The answer at the time now (atNow) if extraGb more space were free, less when it is negative: { days (whole ones, null at the
// speed of the newest hours), text, at }, worked out the same way, so extraGb 0 gives the words of left. Null when the disk is not
// growing, still learning, or its date is over
function leftWith(disk, extraGb, now) {
    const left = disk && disk.left;
    if (!left || !['now', 'before', 'rise', 'days'].includes(left.kind) || !(left.gbPerDay > 0) || !Number.isFinite(extraGb)) return null;
    const from = Date.parse(disk.measuredAt), date = (days) => forecast.dateAfter(disk.measuredAt, days);
    if (left.kind === 'days') {
        const at = extraGb ? date(Math.max(0, Math.round((disk.freeGb + extraGb) / disk.gbPerDay))) : disk.fullAt, days = forecast.daysUntil(at, disk.measuredAt, now);
        return { days, text: daysWords(days).text, at };
    }
    const start = left.kind === 'rise' ? from : Math.max(now, from), at = Math.max(start, Date.parse(left.at) + (extraGb / left.gbPerDay) * DAY_MS);
    return { days: null, text: timeWords((at - start) / 3600000).text, at: new Date(at).toISOString() };
}

// the answer while an incident about a rise of the disk is open: the newest 24 hours are that rise, so their speed counts
const risen = (disk) => (disk && disk.left && disk.left.rise ? { ...disk, left: disk.left.rise } : disk);

// whether such an incident is open ("Slow creep"). When that cannot be read in time, the last answer counts
const oneRead = createOneRead({ waitMs: WAIT_MS });
const riseOpen = () => oneRead('open rise of the disk', async () => (await require('../aiops/engine').store.listOpen()).some((i) => i.fingerprint === 'drift:rising:disk')); // null: not known

// the newest prediction: the readings are read again every 10 minutes, and a slow or failed read gives the last answer
// with the dates it had
function predictor({ load = hourlyDisk, clock = () => Date.now(), waitMs = WAIT_MS, rise = riseOpen } = {}) {
    let cache = { at: -Infinity, value: null, failed: false };
    let running = null, wasOpen = false;
    function refresh() {
        if (!running) {
            running = load()
                .then(({ points, totalGb }) => {
                    cache = { at: clock(), value: { ...diskOutlook(points, totalGb, clock()), madeAt: new Date(clock()).toISOString() }, failed: false };
                })
                .catch(() => { cache = { at: clock() - CACHE_MS + RETRY_MS, value: cache.value, failed: true }; })
                .finally(() => { running = null; });
        }
        return running;
    }
    return async function current() {
        const disk = await newest();
        if (!disk || !disk.left || !disk.left.rise) return disk;
        const open = await rise().catch(() => null);
        if (typeof open === 'boolean') wasOpen = open;
        return wasOpen ? risen(disk) : disk;
    };
    async function newest() {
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
    }
}

const current = predictor();

module.exports = { current, predictor, slopeRange, diskOutlook, atNow, leftOf, risen, leftWith, timeWords, tOf, READY_DAYS, AHEAD_DAYS, CACHE_MS };
// <Jun Kai end>
