// Owner: Role 3, Jun Kai.
// Does a sign off take longer than it used to? It works on the saved sign offs of the past 30 days (submission_traces,
// read by outlook.js) and answers with one state for the Sign off row of the Forecasts card:
//   learning  fewer than 20 saved sign offs or 3 days, so there is no usual time yet
//   rising    a little more every day: a line through the days guessed better than the usual time, than the day before
//             and than one single step
//   changed   most sign offs since some day take far longer, or far less, than before that day
//   tail      only some of them take far longer
//   untested  none of these is seen, but there are too few days to call it steady
//   steady    looked for, and nothing is clear
// "Before that day" is the point of the method. Every day of the past 30 is tried as the day on which it began: the days
// before it are what was usual, and the sign offs since are counted. When the usual time was taken from all 30 days, a
// slow spell that nobody repaired became the usual time itself after two weeks and was called steady.
// A change is only said when chance explains it badly: if the far sign offs were spread over all days like shuffled cards,
// so many of them would fall into the newest days less than once in 1000 times. The same test tells when it is over: when so
// few of the far ones fall into the last days. Statistics only, no AI.
// The tests are in tests/unit/signOffTrend.test.js.
// <Jun Kai start>
const { slopeRange } = require('./predict');
const { tOf } = require('../hardware/diskTrend');
const usual = require('../trace/usualTimes');
const { saveState } = require('../trace/saveState');
const { enoughChecks, beatsGuess } = require('../hardware/forecast');

const DAY_MS = 24 * 60 * 60 * 1000;
const SGT_MS = 8 * 60 * 60 * 1000;    // the kiosk's days are Singapore days
const MIN_SIGNOFFS = usual.MIN_TIMES; // the same 20 the journey sheet needs before it has a usual time
const MIN_SIGNOFF_DAYS = 3;
const DAY_MIN = 3;              // a day with fewer sign offs is taken together with the day after it
const DAY_SHARE = 10;           // of one day at most 10 count in what is usual, or one load test day would decide it
const TREND_FIT_DAYS = 3;       // a line needs 3 days to fit
const TREND_MIN_REPLAYED = 7;   // and at least 7 more days are replayed before "rising" can be said
const TREND_DAYS = TREND_FIT_DAYS + TREND_MIN_REPLAYED;
const AHEAD_DAYS = 14;
const FLOOR_MS = usual.STEPS.save.floor; // 25 ms more is no news on any kiosk
const FAR_TIMES = 1.5;          // far from the usual middle time: half as long again
const FAR_CHANGES = 5;          // and 5 times the usual change from one day to the next
const SLOW_TIMES = 3;           // a very slow one: 3 times what 9 in 10 stayed under
const CHANCE = Math.log(1 / 1000);
const OVER_CHANCE = Math.log(1 / 50);
const NEWEST = [3, 5, 8];       // besides whole days, so many of the newest sign offs are looked at to see that it is over
const UNSAVED_IN_A_ROW = 3;

const msOf = (t) => (t instanceof Date ? t.getTime() : typeof t === 'string' ? Date.parse(t) : Number(t));
const sgDay = (ms) => Math.floor((ms + SGT_MS) / DAY_MS);
const asc = (list) => [...list].sort((a, b) => a - b);
const median = (list) => usual.percentile(asc(list), 0.5);
const sum = (list) => list.reduce((s, v) => s + v, 0);

// a saved sign off's time in ms: the three steps up to the save added up, or null when one is missing
function signoffMs(row) {
    const parts = [row.line_ms, row.gate_ms, row.save_ms].map((v) => (v === null || v === undefined || v === '' ? NaN : Number(v)));
    return parts.every((v) => Number.isFinite(v) && v >= 0) ? Math.round(sum(parts)) : null;
}

// rows: submissions of the past 30 days, in any order -> the state above with the numbers behind it
function signoffOutlook(rows) {
    const seen = (Array.isArray(rows) ? rows : []).map((r) => ({ t: msOf(r.received_at), r })).filter((p) => Number.isFinite(p.t)).sort((a, b) => a.t - b.t);
    const list = seen.filter((p) => usual.saved(p.r)).map((p) => ({ t: p.t, ms: signoffMs(p.r) })).filter((p) => p.ms !== null);
    // no time to save: not saved, or nobody saw the end. A sign off over the daily limit was answered as it should be
    const tried = seen.filter((p) => p.r.outcome !== 'daily_limit');
    const base = { need: MIN_SIGNOFFS, needDays: MIN_SIGNOFF_DAYS, n: list.length, days: new Set(list.map((p) => sgDay(p.t))).size, leftOut: tried.length - list.length, unsaved: unsavedNow(tried) };
    if (list.length < MIN_SIGNOFFS || base.days < MIN_SIGNOFF_DAYS) return { ...base, state: 'learning' };
    const groups = groupsOf(list), counted = asc(usualOf(groups));
    const out = { ...base, state: 'steady', median: usual.percentile(counted, 0.5), p90: usual.percentile(counted, 0.9), counted: counted.length, dayShare: DAY_SHARE };
    const slower = changeOf(groups, 'slower'), quicker = slower ? null : changeOf(groups, 'quicker'), tail = changeOf(groups, 'tail');
    const trend = signoffTrend(groups);
    if (trend) return { ...out, ...trend, state: 'rising' };
    // the slowest ones were slow for longer already: the first day of a slow middle time is then no single day
    if (slower) return { ...out, ...slower, state: 'changed', tail: tail && Date.parse(tail.since) < Date.parse(slower.since) ? tail : null };
    // very slow ones are told before a middle time that got quicker
    if (tail) return { ...out, ...tail, state: 'tail' };
    if (quicker) return { ...out, ...quicker, state: 'changed', tail: null };
    return groups.length < TREND_DAYS ? { ...out, state: 'untested', trendDays: groups.length, needTrendDays: TREND_DAYS, dayMin: DAY_MIN } : out;
}

// the newest sign offs without a save on record, when there are at least 3 in a row. unknown: how many of them may be saved
// after all, because nobody saw the end. tried: oldest first
function unsavedNow(tried) {
    let i = tried.length;
    while (i > 0 && !usual.saved(tried[i - 1].r)) i--;
    return tried.length - i >= UNSAVED_IN_A_ROW ? { n: tried.length - i, unknown: tried.slice(i).filter((p) => saveState(p.r) === 'unknown').length, since: new Date(tried[i].t).toISOString() } : null;
}

// the days, oldest first: { day (the first one), days, list }. A day with fewer than 3 sign offs is taken together with the
// day after it, and the newest rest with the day before, so no sign off is dropped
function groupsOf(list) {
    const groups = [];
    for (const p of list) {
        const day = sgDay(p.t), last = groups[groups.length - 1];
        if (last && (last.days.has(day) || last.list.length < DAY_MIN)) { last.list.push(p); last.days.add(day); } else groups.push({ day, days: new Set([day]), list: [p] });
    }
    const rest = groups[groups.length - 1];
    if (groups.length > 1 && rest.list.length < DAY_MIN) {
        groups.pop();
        const last = groups[groups.length - 1];
        last.list.push(...rest.list);
        for (const day of rest.days) last.days.add(day);
    }
    return groups;
}

// the times that say what is usual: at most 10 of a day, spread over that day
function usualOf(groups) {
    return groups.flatMap((g) => {
        const most = DAY_SHARE * g.days.size, step = Math.max(1, g.list.length / most);
        return Array.from({ length: Math.min(most, g.list.length) }, (_, i) => g.list[Math.floor(i * step)].ms);
    });
}

// Which times are far from the usual ones. slower and quicker: far from the middle time. tail: far over what 9 in 10
// stayed under
function farFrom(before, times, kind) {
    if (kind === 'tail') {
        const line = usual.percentile(times, 0.9), from = Math.max(line + FLOOR_MS, SLOW_TIMES * line);
        return { was: line, far: (ms) => ms >= from };
    }
    const mids = before.map((g) => median(g.list.map((p) => p.ms))), was = usual.percentile(times, 0.5);
    const changes = mids.slice(1).map((v, i) => Math.abs(v - mids[i]));
    const limit = Math.max(FLOOR_MS, changes.length ? FAR_CHANGES * median(changes) : 0);
    return { was, far: kind === 'slower' ? (ms) => ms >= Math.max(was + limit, FAR_TIMES * was) : (ms) => ms <= Math.min(was - limit, was / FAR_TIMES) };
}

// The change that chance explains worst, or null. Each day is tried as the first one of the change
function changeOf(groups, kind) {
    let best = null, least = CHANCE;
    for (let cut = 1; cut < groups.length; cut++) {
        const before = groups.slice(0, cut), times = asc(usualOf(before));
        if (sum(before.map((g) => g.days.size)) < MIN_SIGNOFF_DAYS || times.length < MIN_SIGNOFFS) continue;
        const { was, far } = farFrom(before, times, kind);
        const later = groups.slice(cut).flatMap((g) => g.list), first = later.find((p) => far(p.ms));
        if (!first) continue;
        const since = later.filter((p) => sgDay(p.t) >= sgDay(first.t)), hits = since.filter((p) => far(p.ms)), all = times.length + since.length;
        // most of them, or for the tail at least two
        if (kind === 'tail' ? hits.length < 2 : 2 * hits.length <= since.length) continue;
        const chance = shuffled(hits.length, since.length, hits.length + times.filter(far).length, all);
        if (chance >= least || isOver(since, far, hits.length)) continue;
        least = chance;
        best = {
            oldTime: was, slower: kind !== 'quicker', since: new Date(sgDay(first.t) * DAY_MS - SGT_MS).toISOString(), newDays: new Set(since.map((p) => sgDay(p.t))).size,
            newN: since.length, count: hits.length, newTime: median((kind === 'tail' ? hits : since).map((p) => p.ms))
        };
    }
    return best;
}

// Is it over? The newest days, and the newest few sign offs, are held against the rest of the stretch: over when so few far
// ones among them are chance less than once in 50 times
function isOver(since, far, hits) {
    const n = since.length, sizes = new Set(NEWEST);
    for (let i = 1; i < n; i++) if (sgDay(since[i].t) !== sgDay(since[i - 1].t)) sizes.add(n - i);
    return [...sizes].some((m) => m < n && shuffled(m - since.slice(n - m).filter((p) => far(p.ms)).length, m, n - hits, n) < OVER_CHANCE);
}

// The log of the chance that at least k of the marked cards are among the first n, when all cards, marked of them marked,
// are shuffled (the hypergeometric tail, also known as Fisher's exact test)
function shuffled(k, n, marked, all) {
    let log = 0, top = -Infinity, rest = 0;
    const from = Math.max(0, n + marked - all), to = Math.min(n, marked);
    // the chance of the smallest possible number, then of each next one from the one before
    for (let i = 0; i < n; i++) log += i < n - from ? Math.log(all - marked - i) : 0;
    for (let i = 0; i < from; i++) log += Math.log(marked - i) + Math.log(n - i) - Math.log(i + 1);
    for (let i = 0; i < n; i++) log -= Math.log(all - i);
    for (let i = from; i <= to; i++) {
        if (i > from) log += Math.log(marked - i + 1) + Math.log(n - i + 1) - Math.log(i) - Math.log(all - marked - n + i);
        if (i < k) continue;
        if (log > top) { rest = rest * Math.exp(top - log) + 1; top = log; } else rest += Math.exp(log - top);
    }
    return top + Math.log(rest);
}

// The rise of the daily median, or null when none is clear. groups: from groupsOf, and fewer than TREND_DAYS give null. They are replayed:
// each from the fourth on is guessed from the days before it, once by the median of all their sign offs and once by a
// straight line through their daily medians. At least 7 days must be replayed, the line must miss at least 10 % less
// (forecast.beatsGuess), and also less than repeating the day before, the slowest likely growth (the line's 80% range) must
// still be above zero, and the line must fit the days better than one single step does
function signoffTrend(groups) {
    const points = groups.map((g) => ({ t: g.day * DAY_MS, v: median(g.list.map((p) => p.ms)) }));
    let flatMiss = 0;
    let lineMiss = 0;
    let sameMiss = 0;
    let tried = 0;
    for (let i = TREND_FIT_DAYS; i < groups.length; i++) {
        const fit = slopeRange(points.slice(0, i));
        if (!fit) continue;
        flatMiss += Math.abs(median(usualOf(groups.slice(0, i))) - points[i].v);
        lineMiss += Math.abs(lineAt(points.slice(0, i), fit, points[i].t) - points[i].v);
        sameMiss += Math.abs(points[i - 1].v - points[i].v);
        tried++;
    }
    const fit = slopeRange(points);
    if (!fit || !enoughChecks(tried, TREND_MIN_REPLAYED) || !beatsGuess(lineMiss, flatMiss) || lineMiss >= sameMiss) return null;
    const spread = tOf(fit.n - 2) * fit.se;
    const low = fit.gbPerDay - spread;
    const first = lineAt(points, fit, points[0].t), now = lineAt(points, fit, points[points.length - 1].t);
    if (!(low > 0) || now - first < FLOOR_MS || !fitsBetterThanAStep(points, fit)) return null;
    return {
        msPerDay: Math.round(fit.gbPerDay), lowPerDay: Math.round(low), highPerDay: Math.round(fit.gbPerDay + spread),
        trendDays: groups.length, tried, lineMiss: Math.round(lineMiss / tried), flatMiss: Math.round(flatMiss / tried),
        aheadDays: AHEAD_DAYS, inAhead: Math.round(now + fit.gbPerDay * AHEAD_DAYS),
        inAheadLow: Math.round(now + low * AHEAD_DAYS), inAheadHigh: Math.round(now + (fit.gbPerDay + spread) * AHEAD_DAYS)
    };
}

// the straight line through points (slopeRange's fit, x in days from the first point) at time t
function lineAt(points, fit, t) {
    const xs = points.map((p) => (p.t - points[0].t) / DAY_MS);
    return sum(points.map((p) => p.v)) / points.length + fit.gbPerDay * ((t - points[0].t) / DAY_MS - sum(xs) / xs.length);
}

function fitsBetterThanAStep(points, fit) {
    const off = (list) => { const mean = sum(list.map((p) => p.v)) / list.length; return sum(list.map((p) => (p.v - mean) ** 2)); };
    const line = sum(points.map((p) => (p.v - lineAt(points, fit, p.t)) ** 2));
    return points.slice(1).every((_, i) => line < off(points.slice(0, i + 1)) + off(points.slice(i + 1)));
}

module.exports = { signoffOutlook, signoffMs, groupsOf, changeOf, signoffTrend, shuffled, TREND_DAYS };
// <Jun Kai end>
