// Owner: Role 3, Jun Kai.
// The visitor side of the Forecasts card on Maintenance and Diagnostics, next to the disk prediction (predict.js):
//   signoff   how long the kiosk takes to save a sign off (submission_traces: line, gate and save added up), and whether
//             that time is rising. Every saved sign off counts, also one that was saved late or whose visitor's screen
//             had left: those are the slowest. They have no answer time, so the few ms of the answer are in none. The
//             ones that were not saved, or whose end nobody saw, have no such time: the page says how many. "Rising" is said only when a straight line through the daily medians
//             would have guessed each past day clearly better than the plain median of the days before it, and better
//             than the day just before it (a replay over at least 7 days), and its slowest likely growth is still above
//             zero. When the newest days are far from the usual time without a rise a day, the state is 'changed', and
//             'tail' when only their slowest sign offs are: the 9 in 10 time shows a growing slow tail days before the
//             middle time does. Before there are enough
//             days for that replay the state is 'untested': the usual time is known, a rise was not looked for yet.
//   visitors  how many sign offs were usually recorded at this hour (feedback.created_at) over the past 8 days. It
//             counts saved sign offs only. A quiet hour and a stopped kiosk both save nothing, so it is never a
//             number of visitors a stop would turn away. A day's hour counts only when the snapshots saved with the
//             health rounds say the kiosk was meant to be open then (maintenance_snapshots.meant_open, kept 8 days)
//             and the rounds watched at least 45 minutes of it with no down time (evidenceByHour, the same hours the
//             quiet window ranking in windows.js uses). An open, watched hour with no sign off counts as 0; a closed
//             hour, an hour with no known open state, no rounds or the kiosk down is left out. While the kiosk is
//             closed right now the answer is 'closed' (closedNow).
//   service   the usual answer time of the database and the wall page checks (health_check_results): the range 8 in
//             10 hourly medians of the past 7 days fell in. For each check a replay over the past 7 days says how
//             often the range of the 7 days before an hour held for that hour, and whether the middle of that range
//             guessed the hour closer than the simplest guess, the hour before it. Only a check whose middle beat
//             that guess over at least 48 compared hours lets the page call the range a forecast; otherwise it is only
//             the usual range. Both replays use the rule of the Hardware forecast (hardware/forecast.js): enough
//             checks, and a miss at least 10 % smaller than the simple guess. A range of a week hardly moves when a
//             check has been slow for some hours, so the newest hours are looked at on their own (slowLately).
// Every part says how much history it has and says "not ready" below its minimum, so no number is made up from a
// few points. Statistics only, no AI. The pure functions are unit-tested in tests/unit/maintenanceOutlook.test.js.
// <Jun Kai start>
const { slopeRange, tOf } = require('./predict');
const usual = require('../trace/usualTimes');
const reliability = require('../aiops/reliability');
const { enoughChecks, beatsGuess } = require('../hardware/forecast');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SGT_MS = 8 * HOUR_MS;     // the kiosk's days and hours are Singapore time
const DAYS = 30;                // the 30 days submission_traces keeps
const MIN_SIGNOFFS = usual.MIN_TIMES; // the same 20 the journey sheet needs before it has a usual time
const MIN_SIGNOFF_DAYS = 3;
const DAY_MIN = 3;              // a day counts in the trend with at least 3 sign offs
const TREND_FIT_DAYS = 3;       // a line needs 3 such days to fit
const TREND_MIN_REPLAYED = 7;   // and at least 7 more days are replayed before "rising" can be said
const TREND_DAYS = TREND_FIT_DAYS + TREND_MIN_REPLAYED;
const CHANGED_SPREADS = 5;      // how many usual day to day changes away counts as far, as for a day's step of the disk (diskTrend.js)
const CHANGED_TIMES = 1.5;
const AHEAD_DAYS = 14;
const MIN_VISITOR_DAYS = 5;
const MIN_VISITORS = 30;
const WATCHED_MIN_MS = 45 * 60 * 1000; // a day's hour counts only with 45 minutes of it watched and none of it down
const EVIDENCE_DAYS = 9;        // the snapshots are kept 8 days (snapshots.js); one more so the oldest full day is read
const SERVICE_DAYS = 7;
const MIN_SERVICE_HOURS = 48;
const MIN_COMPARED_HOURS = 48;  // hours compared with the hour before, needed before the range can beat that guess
const LATELY_HOURS = 72;        // the newest hours are held against the hours before these
const SLOW_HOURS = 3;           // so many newest hours in a row over the range before it is told
const SLOW_FLOOR_MS = 25;       // and so many ms over it, the floor of the journey sheet's steps (usualTimes.js)
const SERVICES = ['database', 'kiosk'];
// the newest 200 saved sign offs of each day, so one load test day cannot hide the others, and 200 of the ones that were
// not saved, counted on their own: a day with many failed saves must not push the saved ones out
const DAY_TRACES = 200;
const CACHE_MS = 10 * 60 * 1000;
const RETRY_MS = 60 * 1000;
const WAIT_MS = 1500;

const TRACE_SQL = `SELECT received_at, outcome, feedback_id, line_ms, gate_ms, save_ms FROM (
    SELECT received_at, outcome, feedback_id, line_ms, gate_ms, save_ms,
        ROW_NUMBER() OVER (PARTITION BY DATE(CONVERT_TZ(received_at, '+00:00', '+08:00')), (feedback_id IS NOT NULL OR COALESCE(outcome, '') IN ('saved', 'saved_late'))
            ORDER BY received_at DESC, id DESC) AS k
    FROM submission_traces WHERE received_at >= ? - INTERVAL ${DAYS} DAY AND received_at <= ? AND COALESCE(outcome, '') <> 'daily_limit') t
    WHERE k <= ${DAY_TRACES}`;
const FEEDBACK_SQL = `SELECT created_at FROM feedback WHERE created_at >= ? - INTERVAL ${EVIDENCE_DAYS} DAY AND created_at <= ?`;
const SNAP_SQL = `SELECT taken_at AS at, meant_open FROM maintenance_snapshots WHERE taken_at >= ? - INTERVAL ${EVIDENCE_DAYS} DAY - INTERVAL 1 HOUR AND taken_at <= ?`;
const SERVICE_SQL = `SELECT check_key, checked_at, latency_ms FROM health_check_results
    WHERE check_key IN ('database', 'kiosk') AND latency_ms IS NOT NULL AND checked_at >= ? - INTERVAL ${SERVICE_DAYS * 2} DAY
    AND checked_at <= ?`;
// the health rounds of the same 30 days, and one more hour so the first hour's round before it is known
const WATCH_SQL = `SELECT checked_at AS at, check_key, status FROM health_check_results
    WHERE check_key IN ('database', 'kiosk') AND checked_at >= ? - INTERVAL ${EVIDENCE_DAYS} DAY - INTERVAL 1 HOUR AND checked_at <= ?`;

const msOf = (t) => (t instanceof Date ? t.getTime() : typeof t === 'string' ? Date.parse(t) : Number(t));
const sgDay = (ms) => Math.floor((ms + SGT_MS) / DAY_MS);
const hourOf = (ms) => Math.floor(ms / HOUR_MS); // Singapore is a whole number of hours from UTC, so its hour changes with this one
const sgHour = (ms) => Math.floor((ms + SGT_MS) / HOUR_MS) % 24;
// the nearest rank percentile of an ascending list (the same rule as the journey sheet, usualTimes.percentile)
const pct = (sorted, share) => usual.percentile(sorted, share);
const asc = (list) => [...list].sort((a, b) => a - b);
const median = (list) => pct(asc(list), 0.5);

// a saved sign off's time in ms: the three steps up to the save added up, or null when one is missing
function signoffMs(row) {
    const parts = [row.line_ms, row.gate_ms, row.save_ms].map((v) => (v === null || v === undefined || v === '' ? NaN : Number(v)));
    return parts.every((v) => Number.isFinite(v) && v >= 0) ? Math.round(parts.reduce((s, v) => s + v, 0)) : null;
}

// rows: saved submissions of the past 30 days -> learning, untested (a usual time, but too few days to look for a rise),
// steady (looked for, none is clear), changed (the newest days are far from the usual time) or rising, with the numbers
// behind it
function signoffOutlook(rows) {
    const seen = (Array.isArray(rows) ? rows : []).filter((r) => Number.isFinite(msOf(r.received_at)));
    const list = seen.filter(usual.saved).map((r) => ({ t: msOf(r.received_at), ms: signoffMs(r) })).filter((p) => p.ms !== null);
    // no time to save: not saved, or nobody saw the end. A sign off over the daily limit was answered as it should be
    const leftOut = seen.filter((r) => r.outcome !== 'daily_limit').length - list.length;
    const byDay = new Map();
    for (const p of list) {
        const key = sgDay(p.t);
        if (!byDay.has(key)) byDay.set(key, []);
        byDay.get(key).push(p.ms);
    }
    const base = { need: MIN_SIGNOFFS, needDays: MIN_SIGNOFF_DAYS, n: list.length, days: byDay.size, leftOut };
    if (list.length < MIN_SIGNOFFS || byDay.size < MIN_SIGNOFF_DAYS) return { ...base, state: 'learning' };
    const all = asc(list.map((p) => p.ms));
    const out = { ...base, state: 'steady', median: pct(all, 0.5), p90: pct(all, 0.9) };
    const days = trendDaysOf(byDay);
    if (days.length < TREND_DAYS) return { ...out, state: 'untested', trendDays: days.length, needTrendDays: TREND_DAYS, dayMin: DAY_MIN };
    const trend = signoffTrend(days);
    if (trend) return { ...out, ...trend, state: 'rising' };
    const changed = newestDays(days, 0.5), tail = newestDays(days, 0.9), slow = tail && tail.slower ? tail : null;
    // slow ones are told before a middle time that got quicker
    if (slow && !(changed && changed.slower)) return { ...out, ...slow, state: 'tail' };
    if (!changed) return out;
    // the slowest ones were slow for longer already: the first day of a slow middle time is then no single day
    const longer = slow && slow.newDays > changed.newDays ? slow : null;
    return { ...out, ...changed, state: 'changed', tail: longer && { since: longer.since, newDays: longer.newDays, newN: longer.newN, newTime: longer.newTime } };
}

// the days that can count in the trend: [day number, times], oldest first
const trendDaysOf = (byDay) => Array.from(byDay.entries()).filter(([, times]) => times.length >= DAY_MIN).sort((a, b) => a[0] - b[0]);

// The newest days whose time is far from that of the days before, or null when the last day is in line. share: which
// time of a day, 0.5 its middle one and 0.9 its 9 in 10 time. Far is
// CHANGED_SPREADS times the usual change from one day to the next, and at least the save step's floor (usualTimes.js)
// and CHANGED_TIMES times as long or as short. Without it the middle over 30 days calls a kiosk steady that got slow today
function newestDays(days, share) {
    const of = (list) => pct(asc(list), share);
    const mids = days.map(([, times]) => of(times)), was = median(mids);
    const limit = Math.max(usual.STEPS.save.floor, CHANGED_SPREADS * median(mids.slice(1).map((v, i) => Math.abs(v - mids[i]))));
    const slower = mids[mids.length - 1] > was;
    const far = (v) => (slower ? v - was > limit && v >= CHANGED_TIMES * was : was - v > limit && was >= CHANGED_TIMES * v);
    let i = mids.length;
    while (i > 0 && far(mids[i - 1])) i--;
    if (i === mids.length) return null;
    const times = days.slice(i).flatMap(([, list]) => list), before = days.slice(0, i).flatMap(([, list]) => list);
    return { since: new Date(days[i][0] * DAY_MS - SGT_MS).toISOString(), newDays: days.length - i, newN: times.length, newTime: of(times), oldTime: of(before), newMedian: median(times), slower };
}

// The rise of the daily median, or null when none is clear. days: from trendDaysOf, at least TREND_DAYS. They are
// replayed: each from the fourth on is guessed from the days before it, once by the median of all their sign offs
// and once by a straight line through their daily medians. At least 7 days must be replayed, the line must miss at
// least 10 % less (forecast.beatsGuess), and also less than repeating the day before (one step up is no rise a day), and the slowest likely growth (the line's 80% range) must still be above zero.
function signoffTrend(days) {
    const points = days.map(([day, times]) => ({ t: day * DAY_MS, v: median(times) }));
    let flatMiss = 0;
    let lineMiss = 0;
    let sameMiss = 0;
    let tried = 0;
    for (let i = TREND_FIT_DAYS; i < days.length; i++) {
        const before = days.slice(0, i).flatMap(([, times]) => times);
        const fit = slopeRange(points.slice(0, i));
        if (!fit) continue;
        const guess = lineAt(points.slice(0, i), fit, points[i].t);
        flatMiss += Math.abs(median(before) - points[i].v);
        lineMiss += Math.abs(guess - points[i].v);
        sameMiss += Math.abs(points[i - 1].v - points[i].v);
        tried++;
    }
    const fit = slopeRange(points);
    if (!fit || !enoughChecks(tried, TREND_MIN_REPLAYED) || !beatsGuess(lineMiss, flatMiss) || lineMiss >= sameMiss) return null;
    const spread = tOf(fit.n - 2) * fit.se;
    const low = fit.gbPerDay - spread;
    if (!(low > 0)) return null;
    const now = lineAt(points, fit, points[points.length - 1].t);
    return {
        msPerDay: Math.round(fit.gbPerDay), lowPerDay: Math.round(low), highPerDay: Math.round(fit.gbPerDay + spread),
        trendDays: days.length, tried, lineMiss: Math.round(lineMiss / tried), flatMiss: Math.round(flatMiss / tried),
        aheadDays: AHEAD_DAYS, inAhead: Math.round(now + fit.gbPerDay * AHEAD_DAYS),
        inAheadLow: Math.round(now + low * AHEAD_DAYS), inAheadHigh: Math.round(now + (fit.gbPerDay + spread) * AHEAD_DAYS)
    };
}

// the straight line through points (slopeRange's fit, x in days from the first point) at time t
function lineAt(points, fit, t) {
    const xs = points.map((p) => (p.t - points[0].t) / DAY_MS);
    const mx = xs.reduce((s, x) => s + x, 0) / xs.length;
    const my = points.reduce((s, p) => s + p.v, 0) / points.length;
    return my + fit.gbPerDay * ((t - points[0].t) / DAY_MS - mx);
}

// rows -> evidence per Singapore hour of the day: for every full past hour of the past EVIDENCE_DAYS with a known open
// state, watched for at least 45 minutes, every round's result known and nothing down, the sign offs in it. Answers 24 lists of counts. Shared by
// the visitors outlook and the quiet window ranking (windows.js), so both count the same hours
function evidenceByHour({ times, rounds, snaps, now }) {
    const byHour = Array.from({ length: 24 }, () => []);
    if (!Array.isArray(snaps)) return byHour;
    const sorted = (Array.isArray(rounds) ? rounds : []).filter((r) => Number.isFinite(r.t)).sort((a, b) => a.t - b.t);
    const segments = reliability.timeline(reliability.withOpen(sorted, snaps));
    const counts = new Map();
    for (const t of times || []) {
        const ms = msOf(t);
        if (!Number.isFinite(ms)) continue;
        const key = Math.floor(ms / HOUR_MS);
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    const last = Math.floor(now / HOUR_MS) * HOUR_MS; // the hour now is not over yet
    let first = 0;
    for (let from = last - EVIDENCE_DAYS * DAY_MS; from < last; from += HOUR_MS) {
        const to = from + HOUR_MS;
        let open = 0;
        let other = 0;
        let down = 0;
        while (first < segments.length && segments[first].to <= from) first++;
        for (let i = first; i < segments.length && segments[i].from < to; i++) {
            const s = segments[i];
            const part = Math.min(s.to, to) - Math.max(s.from, from);
            if (part <= 0) continue;
            if (s.down) down += part;
            // a round with no known result (reliability.roundsOf) leaves the hour out, like a closed or unknown open state
            if (s.open === true && s.known !== false) open += part;
            else other += part;
        }
        if (down === 0 && other === 0 && open >= WATCHED_MIN_MS) byHour[sgHour(from)].push(counts.get(from / HOUR_MS) || 0);
    }
    return byHour;
}

// times: when each sign off of the past 9 days arrived; rounds: the health rounds of those days [{ t, down }]
// (reliability.roundsOf); snaps: the snapshots saved with them [{ at, meant_open }], null when the table is not there.
// For the hour now (Singapore time): the median count in this hour over the past days the kiosk was meant to be open
// then and watched with no down time (evidenceByHour), and the low and high (the 10th and 90th percentile) of those
// counts. A day with no sign off in such an hour counts as 0. watchedDays: the days that counted. Fewer than 5 give
// 'unwatched', never a count. hourAt: when that hour began, so the answer is not taken for another hour later.
function visitorOutlook(times, now, rounds, snaps) {
    const list = (Array.isArray(times) ? times : []).map(msOf).filter((t) => Number.isFinite(t) && t >= now - EVIDENCE_DAYS * DAY_MS && t <= now);
    const days = new Set(list.map(sgDay)).size;
    const hour = sgHour(now);
    const base = { needDays: MIN_VISITOR_DAYS, need: MIN_VISITORS, n: list.length, days, hour, hourAt: new Date(hourOf(now) * HOUR_MS).toISOString(), spanDays: EVIDENCE_DAYS - 1 };
    if (days < MIN_VISITOR_DAYS || list.length < MIN_VISITORS) return { ...base, state: 'learning' };
    const byHour = evidenceByHour({ times: list, rounds, snaps, now });
    const here = asc(byHour[hour]);
    if (here.length < MIN_VISITOR_DAYS) return { ...base, watchedDays: here.length, state: 'unwatched' };
    // the busiest hour: the highest mean count of the hours with at least 5 watched days (the earliest on a tie)
    let top = hour;
    let best = -1;
    byHour.forEach((counts, h) => {
        if (counts.length < MIN_VISITOR_DAYS) return;
        const mean = counts.reduce((s, c) => s + c, 0) / counts.length;
        if (mean > best) [top, best] = [h, mean];
    });
    return { ...base, watchedDays: here.length, state: 'ready', usual: pct(here, 0.5), low: pct(here, 0.1), high: pct(here, 0.9), busiestHour: top, busiestUsual: median(byHour[top]) };
}

// visitors: the visitorOutlook answer (kept up to 10 minutes and within its hour); state: serverControl/openState.current(),
// read on every request. While the Operating Hours or an admin keep the kiosk closed now, no sign offs are expected, so the
// answer is 'closed' instead of a count or "not watched". An answer whose hour is over (the new one could not be read
// in time) is marked old, so the page names its hour
function closedNow(visitors, state, now) {
    if (!visitors) return visitors;
    if (state && state.open === false) return { state: 'closed', hour: sgHour(now), byAdmin: !!state.byAdmin };
    return visitors.hourAt && hourOf(Date.parse(visitors.hourAt)) !== hourOf(now) ? { ...visitors, old: true } : visitors;
}

// medians: Map of hour -> its median time. The newest hours of a check when they are all over the usual range of the
// hours before the newest 3 days, or null: { hours, since, ms (their median), high (9 in 10 of the hours before) }.
// Null too when the newest hour is not of now, because an old one says nothing about how it answers now
function slowLately(medians, now) {
    const hour = Math.floor(now / HOUR_MS);
    const list = Array.from(medians).filter(([h]) => h > hour - SERVICE_DAYS * 24 && h <= hour).sort((a, b) => b[0] - a[0]);
    const before = asc(list.filter(([h]) => h <= hour - LATELY_HOURS).map(([, v]) => v));
    if (!list.length || list[0][0] < hour - 1 || before.length < MIN_SERVICE_HOURS) return null;
    const high = pct(before, 0.9);
    const end = list.findIndex(([, v]) => v <= high);
    const slow = end < 0 ? list : list.slice(0, end);
    const ms = slow.length ? median(slow.map(([, v]) => v)) : 0;
    if (slow.length < SLOW_HOURS || ms < CHANGED_TIMES * high || ms - high < SLOW_FLOOR_MS) return null;
    return { hours: slow.length, since: new Date(slow[slow.length - 1][0] * HOUR_MS).toISOString(), ms, high };
}

// rows: the database and wall page check times of the past 14 days -> for each check the 10th, 50th and 90th
// percentile of the hourly medians of the past 7 days, and a replay over those 7 days' hours: how many fell inside the
// range of the 7 days before each of them (held of tried), and whether the middle of that range guessed them closer
// than the hour before each of them did (the mean miss of both, and beats)
function serviceOutlook(rows, now) {
    const hours = new Map(SERVICES.map((key) => [key, new Map()]));
    for (const r of Array.isArray(rows) ? rows : []) {
        const t = msOf(r.checked_at);
        const v = Number(r.latency_ms);
        const byHour = hours.get(r.check_key);
        if (!byHour || !Number.isFinite(t) || !Number.isFinite(v) || v < 0) continue;
        const h = Math.floor(t / HOUR_MS);
        if (!byHour.has(h)) byHour.set(h, []);
        byHour.get(h).push(v);
    }
    const from = Math.floor(now / HOUR_MS) - SERVICE_DAYS * 24;
    const checks = {};
    let ready = true;
    for (const [key, byHour] of hours) {
        const medians = new Map(Array.from(byHour, ([h, list]) => [h, median(list)]));
        const recent = asc(Array.from(medians).filter(([h]) => h > from).map(([, v]) => v));
        checks[key] = { hours: recent.length };
        if (recent.length < MIN_SERVICE_HOURS) {
            ready = false;
            continue;
        }
        let held = 0;
        let tried = 0;
        let compared = 0;
        let usualOff = 0;
        let lastOff = 0;
        for (const [h, v] of medians) {
            if (h <= from) continue;
            const before = asc(Array.from(medians).filter(([g]) => g < h && g >= h - SERVICE_DAYS * 24).map(([, w]) => w));
            if (before.length < MIN_SERVICE_HOURS) continue;
            tried++;
            if (v >= pct(before, 0.1) && v <= pct(before, 0.9)) held++;
            // the simplest guess for an hour is the hour before it, so the range's middle has to beat that
            if (!medians.has(h - 1)) continue;
            compared++;
            usualOff += Math.abs(v - pct(before, 0.5));
            lastOff += Math.abs(v - medians.get(h - 1));
        }
        const mean = (sum) => (compared ? Math.round((sum / compared) * 10) / 10 : null);
        checks[key] = { hours: recent.length, low: pct(recent, 0.1), usual: pct(recent, 0.5), high: pct(recent, 0.9),
            held, tried, compared, usualMiss: mean(usualOff), lastMiss: mean(lastOff), beats: enoughChecks(compared, MIN_COMPARED_HOURS) && beatsGuess(usualOff, lastOff), lately: slowLately(medians, now) };
    }
    return { state: ready ? 'ready' : 'learning', needHours: MIN_SERVICE_HOURS, needCompared: MIN_COMPARED_HOURS, days: SERVICE_DAYS, checks };
}

const query = async (sql, params) => (await require('../../core/db').sidePool('outlook', 1).promise().query(sql, params))[0];

// all three from the database at time now (the visitors part also reads the health rounds that watched each hour and
// the snapshots that say whether the kiosk was meant to be open then). A snapshots table that is not there yet
// (migration 018) gives snaps null, so no hour has a known open state; any other failure fails the whole read
async function load({ run = query, now = Date.now() } = {}) {
    const at = new Date(now);
    const [traces, feedback, service, watch, snaps] = await Promise.all([
        run(TRACE_SQL, [at, at]),
        run(FEEDBACK_SQL, [at, at]),
        run(SERVICE_SQL, [at, at]),
        run(WATCH_SQL, [at, at]),
        run(SNAP_SQL, [at, at]).catch((error) => {
            if (reliability.notMigrated(error)) return null;
            throw error;
        })
    ]);
    return {
        signoff: signoffOutlook(traces),
        visitors: visitorOutlook(feedback.map((r) => r.created_at), now, reliability.roundsOf(watch), snaps),
        service: serviceOutlook(service, now)
    };
}

// The newest answer: read again every 10 minutes; a slow read gives the last answer and a failed one is tried again
// after a minute, as the disk prediction does. hourly: the answer belongs to the hour it was asked in, so it is also
// read again when that hour is over
function outlooker({ read = load, clock = Date.now, waitMs = WAIT_MS, hourly = false } = {}) {
    let cache = { at: -Infinity, hour: null, value: null };
    let running = null;
    function refresh() {
        if (!running) {
            const now = clock();
            const hour = hourOf(now); // the hour it was asked in, also when the answer comes in the next one
            running = read({ now })
                .then((value) => {
                    cache = { at: clock(), hour, value };
                    return value;
                })
                .catch(() => {
                    cache = { at: clock() - CACHE_MS + RETRY_MS, hour, value: cache.value };
                    return cache.value;
                })
                .finally(() => { running = null; });
        }
        return running;
    }
    return async function current() {
        const kept = clock() - cache.at; // below 0: the clock was set back
        if (kept >= 0 && kept < CACHE_MS && (!hourly || cache.hour === hourOf(clock()))) return cache.value;
        let timer;
        const late = new Promise((resolve) => { timer = setTimeout(() => resolve(cache.value), waitMs); });
        try {
            return await Promise.race([refresh(), late]);
        } finally {
            clearTimeout(timer);
        }
    };
}

const current = outlooker({ hourly: true });

module.exports = {
    current, outlooker, load, signoffOutlook, signoffTrend, visitorOutlook, evidenceByHour, closedNow, serviceOutlook, signoffMs, sgHour, median,
    MIN_SIGNOFFS, MIN_SIGNOFF_DAYS, MIN_VISITOR_DAYS, MIN_VISITORS, MIN_SERVICE_HOURS, MIN_COMPARED_HOURS, TREND_MIN_REPLAYED, WATCHED_MIN_MS, EVIDENCE_DAYS, CACHE_MS
};
// <Jun Kai end>
