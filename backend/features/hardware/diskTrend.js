// Owner: Role 3, Jun Kai.
// When the disk will be full: the one forecast behind Maintenance (with its window and archive rows), Hardware, the
// dashboard and the "Disk filling up" detector. All of them ask forecast.diskForecast, which adds the dates to this.
// 1. One value a day: the middle reading of each 24 hours, counted back from the newest reading.
// 2. The step from each day to the next. One jump, up to three clean ups and big files that came and went are events, so
//    they are left out. So is a long time without readings.
// 3. The growth is the average step, once over all days (at most 30) and once over the last 7. The faster one counts.
// 4. The range comes from how much the daily steps differ from each other.
// Until 26 Dec 2026 it was one straight line through all hourly points: growth that had just sped up was averaged away,
// and one big install read as steady growth. The comparison is scripts/disk-forecast-replay.js, the story is
// docs/features/disk-forecast.md. Pure functions, unit-tested in tests/unit/diskTrend.test.js. Statistics only, no AI.
// <Jun Kai start>
const DAY_MS = 86400000;
const HOUR_MS = DAY_MS / 24;
// A full date needs readings on 6 different days that also span 6 days, on every page that shows one and in the
// detector. A shorter run is mostly one day's ups and downs (logs written by day and cleared at night)
const READY_DAYS = 6;
const MAX_DAYS = 30;
const WEEK_DAYS = 7;          // a whole week, so quiet weekends are always part of it
const WEEK_MIN_STEPS = 3;     // a week with fewer steps (the PC was off) says nothing of its own
// a step is out of line when it is this many usual spreads away from the middle step, and at least 1 % of the disk
const OUT_OF_LINE = 5;
const OUT_OF_LINE_SHARE = 0.01;
// When in doubt the sooner date counts: a second jump already counts as growth, and a clean up only counts as
// something this disk does by itself (old logs deleted every week) from the fourth one in the 30 days on
const JUMPS_ARE_GROWTH = 2;
const CLEAN_UPS_ARE_USUAL = 4;
const FILE_DAYS = 10;         // a jump that a fall takes back within 10 days, to a quarter, is a big file that came and went
const FILE_SHARE = 0.25;
const GAP_DAYS = 4;           // more days than this without a reading, when that is twice the usual wait: the PC was off
const FASTER = 1.5;           // the pages say "it fills faster now" from this many times the growth before
const SURE = 2;               // and when the ups and downs of the days explain less than half of the difference
const NOW_HOURS = 3;          // the newest hours that show whether something is filling the disk at this moment
const NOW_DAYS = 3;           // and it is only told when the disk would be full so soon: a slower one the days show in time
const BREAK_HOURS = 2;        // readings further apart than this: the PC was off between them
const BREAK_DAYS = 3;         // after a longer break the speed before it says nothing any more (forecast.UNUSABLE_MS)
// t values for a range that would hold 8 in 10 times if the coming days were like the past ones, by degrees of
// freedom; 1.282 past 30. How often it really held is in docs/features/disk-forecast.md
const T80 = [NaN, 3.078, 1.886, 1.638, 1.533, 1.476, 1.44, 1.415, 1.397, 1.383, 1.372, 1.363, 1.356, 1.35, 1.345, 1.341,
    1.337, 1.333, 1.33, 1.328, 1.325, 1.323, 1.321, 1.319, 1.318, 1.316, 1.315, 1.314, 1.313, 1.311, 1.31];
const tOf = (df) => (df > 30 ? 1.282 : T80[df]);

const round = (x, digits) => Math.round(x * 10 ** digits) / 10 ** digits;
const sum = (list, of) => list.reduce((s, x) => s + of(x), 0);
function middle(values) {
    const s = values.slice().sort((a, b) => a - b);
    const mid = s.length >> 1;
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// [{ t, v }] hourly, oldest first -> one value for each 24 hours before the newest reading: { back: how many days
// before the newest one, t, v }. Days without a reading are missing. The middle one, so a file that is there for an
// hour changes nothing. Always a real reading, the lower of the two in the middle: half way between them would be a
// level the disk never had, and split a jump at noon into two
function dailyValues(points) {
    const last = points.length ? points[points.length - 1].t : 0;
    const days = new Map();
    for (const p of points) {
        const back = Math.floor((last - p.t) / DAY_MS);
        if (!days.has(back)) days.set(back, []);
        days.get(back).push(p);
    }
    const lower = (values) => values.sort((a, b) => a - b)[(values.length - 1) >> 1];
    return Array.from(days, ([back, list]) => ({ back, t: lower(list.map((p) => p.t)), v: lower(list.map((p) => p.v)) }));
}

// from each day to the next one that has readings: { gb, days, from, to }
const stepsOf = (days) => days.slice(1).map((to, i) => ({ gb: to.v - days[i].v, days: (to.t - days[i].t) / DAY_MS, from: days[i], to }));
const growthOf = (steps) => sum(steps, (s) => s.gb) / sum(steps, (s) => s.days);

// how far the steps lie from that growth, as GB for one day (the standard deviation of a day's step)
function spreadOf(steps, growth) {
    return Math.sqrt(sum(steps, (s) => (s.gb - growth * s.days) ** 2 / s.days) / (steps.length - 1));
}

// The steps far out of line. leftOut: the ones that are events and no growth. files: pairs of a jump and the fall that took
// it back, left out too. gaps: the PC was off, so little growth over many days does not say that the disk fills slower. They
// are left out as well. jumps: the ones that count as growth. cleanUps: how many clean ups there were (two big drops on
// neighbouring days are one), and cleanedAt how full the disk usually is at one, once they are a habit. Two big jumps on neighbouring days are one as well, a copy that took hours, but only once a
// usual day came after them or the newest reading shows that it has stopped: until then it can be growth that has just sped up
function events(steps, totalGb, newest) {
    const perDay = steps.map((s) => s.gb / s.days);
    const usual = middle(perDay);
    const limit = Math.max(OUT_OF_LINE * 1.4826 * middle(perDay.map((x) => Math.abs(x - usual))), OUT_OF_LINE_SHARE * totalGb);
    const over = (s) => (s.gb - usual * s.days) / Math.sqrt(s.days);
    let jumps = steps.filter((s) => s.gb > 0 && over(s) > limit);
    let drops = steps.filter((s) => s.gb < -OUT_OF_LINE_SHARE * totalGb && over(s) < -limit); // a slow day on a fast disk is no clean up
    const files = [], more = (s) => s.gb - usual * s.days; // the disk grew as usual beside the file
    for (const up of jumps) {
        const down = drops.find((s) => s.to.t > up.to.t && (s.to.t - up.to.t) / DAY_MS <= FILE_DAYS && Math.abs(more(s) + more(up)) <= FILE_SHARE * more(up) && !files.some((f) => f.down === s));
        if (down) files.push({ up, down });
    }
    jumps = jumps.filter((s) => !files.some((f) => f.up === s));
    drops = drops.filter((s) => !files.some((f) => f.down === s));
    const cleaned = drops.filter((s) => !drops.includes(steps[steps.indexOf(s) - 1])), cleanUps = cleaned.length;
    const cleanedAt = cleanUps < CLEAN_UPS_ARE_USUAL ? null : round(middle(cleaned.map((s) => s.from.v)) + Math.max(0, usual), 1); // the value of a day is its middle, so one step more
    const at = jumps.map((s) => steps.indexOf(s));
    const end = steps[steps.length - 1], stopped = newest - end.to.v < FILE_SHARE * end.gb;
    const isPair = (i) => !at.includes(i - 1) && at.includes(i + 1) && (i + 2 < steps.length || stopped);
    const growing = jumps.length - at.filter(isPair).length >= JUMPS_ARE_GROWTH;
    const leftOut = [...(growing ? [] : jumps), ...(cleanUps < CLEAN_UPS_ARE_USUAL ? drops : [])];
    const wait = Math.max(GAP_DAYS, 2 * middle(steps.map((s) => s.days)));
    const gaps = steps.filter((s) => s.days > wait && s.gb < usual * s.days && !leftOut.includes(s) && !files.some((f) => f.down === s));
    // nothing is left out when hardly a step would remain
    if (steps.length - leftOut.length - 2 * files.length - gaps.length < WEEK_MIN_STEPS) return { leftOut: [], files: [], gaps: [], cleanUps, cleanedAt, jumps: [], usual, limit };
    return { leftOut, files, gaps, cleanUps, cleanedAt, jumps: growing ? jumps : [], usual, limit };
}

// What the newest 24 hours and the newest 3 brought: { gb, gbNow }. The newest average is of an hour that still runs, and the
// hour a day before it is a whole one: on a disk that is cleaned at 3:30 am each night that one is half empty at 3:29. So the
// fuller one of the hours 24 and 25 before it counts. sure: the smaller one of gb and the gain of the last whole hour over the
// same hour a day before, so a file that is there for an hour each night is no growth. After a time without readings it counts
// from the first one after it, so that much came in these hours for sure. With fall it also counts from the end of the last
// clean up (fall GB or more at once). hours: how many of the 24 that leaves. known: there are readings of the 3 hours before
// the newest one and no clean up in them. Right after a start nobody knows whether a rise goes on
function newestOf(list, fall = Infinity) {
    const last = list[list.length - 1];
    let freed = Math.max(0, list.findLastIndex((x, i) => i > 0 && list[i - 1].v - x.v >= fall));
    while (freed > 0 && freed < list.length - 1 && list[freed + 1].v < list[freed].v) freed++; // the hour of a clean up is a mean of before and after
    const before = (hours, end = last) => list.findLastIndex((x) => x.t <= end.t - hours * HOUR_MS), near = (at, hours, end = last) => at >= 0 && list[at].t > end.t - (hours + 2) * HOUR_MS;
    const from = (hours, end = last) => { const at = before(hours, end); return list[Math.max(freed, near(at, hours, end) ? at : at + 1)]; };
    const whole = list[list.length - 2], start = whole && from(24, whole), gb = last.v - Math.max(from(24).v, from(25).v);
    return { gb, sure: whole && start.t < whole.t ? Math.min(gb, whole.v - start.v) : gb, gbNow: last.v - from(NOW_HOURS).v, hours: Math.min(24, (last.t - from(24).t) / HOUR_MS), known: near(before(NOW_HOURS), NOW_HOURS) && freed <= before(NOW_HOURS) };
}

// What the newest hours with the PC on brought: { gb, hours, since }. The step over a night with the PC off is left out, so a log
// that ran before it and runs on after it is seen at once. Only what went away meanwhile counts: files that were cleared at the
// shutdown fill nothing any more. A few hours that brought more than limit are no break: only the kiosk app was closed.
// since: the part of it after the newest break and the place of its first reading, null without one. days: how many days of the
// calendar these hours take. from: the place of the reading they begin with. end: the time of the question
function broughtIn(list, wanted, limit, end = list[list.length - 1].t) {
    let gb = 0, hours = 0, since = null, from = list.length - 1;
    for (let i = from; i > 0 && hours < wanted; i--) {
        const step = (list[i].t - list[i - 1].t) / HOUR_MS, more = list[i].v - list[i - 1].v;
        if (step > BREAK_DAYS * 24 || end - list[i - 1].t > (BREAK_DAYS * 24 + wanted) * HOUR_MS) break;
        if (step > BREAK_HOURS && !(step <= NOW_HOURS + BREAK_HOURS && more > limit)) {
            since = since || { gb, hours, at: i };
            gb += Math.min(0, more);
            continue;
        }
        gb += more;
        hours += step;
        from = i - 1;
    }
    return { gb, hours: Math.max(wanted, hours), since, days: Math.max(1, (end - list[from].t) / DAY_MS), from };
}

// Does a rise from before a break go on after it: 'yes' (also without a break), 'no', or null while nobody knows. The hour of the
// start and the one that still runs are averages of a part of an hour, so half of the second one has to be there for a no
const paceBefore = ({ gb, hours, since }) => (gb - since.gb) / (hours - since.hours);
function goesOnAfter(now, part) {
    const { since } = now;
    if (!since || (since.hours && since.gb / since.hours >= paceBefore(now) / 4)) return 'yes';
    return since.hours + part < 1.5 ? null : 'no';
}

// What the newest 24 hours with the PC on brought. After a weekend there is no reading of 24 hours ago, so what came before it
// counts too, but only while it goes on: from the third hour on the newest two averages have to be over the first two. A copy
// that ended on Friday is no rise of Monday, and averages that swing a little are none either.
// days: on a PC with office hours these 24 hours are two or three working days, and that is no more than usual. perDay: the same as
// a speed per day of the calendar, by the part of the time that this PC was on
function dayGain(list, limit, now) {
    const day = newestOf(list), alone = { gb: day.gb, days: 1, perDay: day.gb };
    if (day.hours >= 24) return alone;
    const all = broughtIn(list, 24, limit);
    if (all.since && !now.since) {
        const run = list.slice(all.since.at), [first, second] = run, [older, last] = run.slice(-2);
        const gain = Math.min(older.v, last.v) - Math.max(first.v, second.v), hours = (last.t - first.t) / HOUR_MS - 1;
        if (gain / hours < paceBefore(all) / 4) return alone;
    }
    if (day.gb >= all.gb) return alone;
    const on = list.length / ((list[list.length - 1].t - list[0].t) / HOUR_MS + 1);
    return { gb: all.gb, days: all.days, perDay: Math.max(day.gb, all.gb * on) };
}

// Whether the speed of the newest 24 hours goes on: the newest 3 still bring at least half of it, or the 24 hours before them
// brought half of it too. A copy that is over does neither, and a job that only writes at night or by day does the second.
// A day later a copy that is over lies on the border and counts in both days, so together they have to bring clearly more than
// the fullest 24 hours among them
function dayGoesOn(list, gb, limit) {
    const day = (to) => broughtIn(list.slice(0, to + 1), 24, limit).gb, { from } = broughtIn(list, 24, limit), now = broughtIn(list, NOW_HOURS, limit);
    if (now.gb * 24 / now.hours >= gb / 2) return true;
    const before = day(from);
    return before >= gb / 2 && before + gb >= 1.5 * Math.max(gb, ...list.slice(from).map((_, i) => day(from + i)));
}

// what 24 hours changed at the end, when that is out of line: { gb, hours, gbNow (in the newest hours), perDay (that pace), fresh, days (until full at
// that pace, only while it goes on and when that is within NOW_DAYS) }. An install of today is in no daily value yet, and a log that runs away fills a disk
// long before a forecast from whole days can see it
// part: how much of the newest hour has passed. Its average is of that part only, so a steady speed would look slower at the start
// of each hour. The average belongs to the middle of that part, and the days are counted from its start
function latelyOf(list, limit, growth, freeGb, part = 1) {
    let now = broughtIn(list, NOW_HOURS, limit);
    const last = list[list.length - 1], { gb, days } = dayGain(list, limit, now), still = goesOnAfter(now, part), fresh = still === 'yes';
    if (gb <= 0 || gb - growth * days <= limit) return null; // a disk that shrinks less than usual got nothing
    // while nobody knows, it is the speed of the hours before the break, less what went away since. It may have stopped after an
    // older break already
    let over = still === 'no';
    if (!still) {
        const old = list.slice(0, now.since.at), was = broughtIn(old, NOW_HOURS, limit, last.t);
        over = goesOnAfter(was, 0.5) === 'no'; // of its last hour nobody knows how much was measured
        now = { ...was, gb: was.gb + Math.min(0, last.v - old[old.length - 1].v) };
    }
    const pace = now.gb * 24 / (now.hours - (fresh ? (1 - part) / 2 : 0));
    const goesOn = !over && pace > limit && pace >= gb / 4 && freeGb / pace <= NOW_DAYS;
    return { gb: round(gb, 1), inDays: round(days, 1), hours: NOW_HOURS, gbNow: round(now.gb, 1), perDay: round(pace, 1), fresh, days: goesOn ? round(freeGb / pace + (fresh ? part / 48 : 0), 3) : null };
}

// The events as the pages tell them: how many GB more or less than a usual day (the middle step) and the hour of the
// biggest change, [{ gb, at }], oldest first
function told(leftOut, points, usual) {
    const out = [];
    for (const s of leftOut.slice().sort((a, b) => a.to.t - b.to.t)) {
        const sign = Math.sign(s.gb);
        const near = points.filter((p) => p.t >= s.from.t - DAY_MS / 2 && p.t <= s.to.t + DAY_MS / 2);
        let best = null;
        for (let i = 1; i < near.length; i++) {
            const change = sign * (near[i].v - near[i - 1].v);
            if (!best || change > best.change) best = { change, t: near[i].t };
        }
        const before = out[out.length - 1], gb = s.days > GAP_DAYS ? s.gb : s.gb - usual * s.days;
        if (before && before.sign === sign && before.to === s.from) Object.assign(before, { gb: before.gb + gb, to: s.to }); // one event over two days
        else out.push({ gb, sign, t: best ? best.t : s.to.t, to: s.to });
    }
    return out.map((e) => ({ gb: round(e.gb, 1), at: new Date(e.t).toISOString() }));
}

// The first and the last day the disk may be full. After h days the used space is about h * growth more, give or take
// t * spread * sqrt(h + h * h / n): h days still to come that each miss by the spread, and a growth that is only known
// from n days. Set equal to the free space, that is a quadratic equation in h. No last day (null) when the slow end
// never gets there
function rangeOf(freeGb, growth, spread, n, t) {
    const z2 = (t * spread) ** 2;
    const b = 2 * freeGb * growth + z2;
    const root = Math.sqrt(z2 * (4 * freeGb * growth + z2 + (4 * freeGb * freeGb) / n));
    const a = growth * growth - z2 / n;
    return { first: b + root > 0 ? (2 * freeGb * freeGb) / (b + root) : 0, last: a > 0 ? (b + root) / (2 * a) : null };
}

// points: the hourly used GB of at most 30 days, oldest first. Null without readings or a disk size. Days are counted
// from the newest reading, and are null while the disk is not growing. rateDays: the last days the growth was
// measured over; spanDays: all the readings. faster: the last week against the days before it. ready: enough days for a date.
// now: the time of the question, for the hour that still runs
function diskForecast(points, totalGb, now = NaN) {
    // to 0.1 GB, so a caller with unrounded averages gets the same date
    const read = (Array.isArray(points) ? points : []).filter((p) => p && Number.isFinite(p.t) && Number.isFinite(p.v)).map((p) => ({ t: p.t, v: round(p.v, 1) }));
    // whole days only: the hour of exactly 30 days ago would be a day of its own, there for 59 minutes of each hour
    const list = read.filter((p) => p.t > read[read.length - 1].t - MAX_DAYS * DAY_MS);
    if (list.length < 2 || !(Number(totalGb) > 0)) return null;
    const last = list[list.length - 1];
    const days = dailyValues(list);
    const steps = stepsOf(days);
    if (!steps.length) return null;
    const spanDays = round((last.t - list[0].t) / DAY_MS, 1);
    const { leftOut, files, gaps, cleanUps, cleanedAt, jumps, usual, limit } = events(steps, totalGb, last.v);
    const all = steps.filter((s) => !leftOut.includes(s) && !gaps.includes(s) && !files.some((f) => f.up === s || f.down === s));
    const inWeek = (s) => s.from.back <= WEEK_DAYS;
    const week = all.filter(inWeek);
    const before = all.filter((s) => !inWeek(s));
    // a disk that is cleaned again and again is judged by all its days: its last week is only the way up to the next clean up
    const useWeek = cleanUps < CLEAN_UPS_ARE_USUAL && before.length > 0 && week.length >= WEEK_MIN_STEPS && round(growthOf(week), 2) > round(growthOf(all), 2);
    const used = useWeek ? week : all;
    const gbPerDay = round(growthOf(used), 2);
    const freeGb = Math.max(0, totalGb - last.v), newest = dayGain(list, limit, broughtIn(list, NOW_HOURS, limit));
    const out = {
        gbPerDay, daysUntilFull: null, daysLow: null, daysHigh: null, spanDays, rateDays: useWeek ? WEEK_DAYS : Math.max(1, Math.round(spanDays)),
        newestGb: round(newest.perDay, 1), newestOn: dayGoesOn(list, newest.gb, limit),
        ready: spanDays >= READY_DAYS && days.length >= READY_DAYS, recordedDays: Math.min(Math.floor(spanDays), days.length),
        totalGb, lastUsedGb: last.v, measuredAt: new Date(last.t).toISOString(),
        leftOut: told(leftOut, list, usual), files: files.map((f) => ({ gb: round(f.up.gb, 1), at: told([f.up], list, 0)[0].at, goneAt: told([f.down], list, 0)[0].at })),
        jumps: told(jumps, list, usual), cleanUps, cleanedAt, faster: null, lately: latelyOf(list, limit, growthOf(all), freeGb, Number.isFinite(now) ? Math.min(1, Math.max(0, (now - last.t) / HOUR_MS)) : 1)
    };
    // the value of the newest day already shows a good part of it: then the growth or the one jump tells it, and not this too
    if (out.lately) out.lately.told = last.v - days[days.length - 1].v < (1 - FILE_SHARE) * out.lately.gb;
    if (useWeek && before.length >= WEEK_MIN_STEPS) {
        const was = round(growthOf(before), 2);
        const spread = Math.min(spreadOf(before, growthOf(before)), spreadOf(all, growthOf(all)));
        const noise = spread * Math.sqrt(1 / sum(week, (s) => s.days) + 1 / sum(before, (s) => s.days));
        if (gbPerDay >= 0.01 && gbPerDay > FASTER * Math.max(0, was) && gbPerDay - was > SURE * noise) out.faster = { days: WEEK_DAYS, gbPerDay, before: was };
    }
    // named only when they are separate days: big days one after the other are a disk that fills faster, and that is said already
    if (out.faster || out.jumps.length < JUMPS_ARE_GROWTH) out.jumps = [];
    if (gbPerDay < 0.01) return out;
    const exact = freeGb / gbPerDay;
    const spread = all.length > 1 ? spreadOf(all, growthOf(all)) : 0;
    const range = rangeOf(freeGb, gbPerDay, spread, sum(used, (s) => s.days), tOf(Math.max(1, all.length - 1)));
    out.daysUntilFull = Math.max(0, Math.round(exact));
    out.daysLow = Math.min(out.daysUntilFull, Math.floor(range.first));
    out.daysHigh = range.last === null ? null : Math.max(out.daysUntilFull, Math.ceil(range.last));
    return out;
}

module.exports = { diskForecast, dailyValues, stepsOf, growthOf, spreadOf, events, rangeOf, tOf, READY_DAYS, WEEK_DAYS, JUMPS_ARE_GROWTH, CLEAN_UPS_ARE_USUAL, NOW_HOURS, NOW_DAYS, newestOf };
// <Jun Kai end>
