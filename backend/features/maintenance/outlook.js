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
//   visitors  how many sign offs were usually recorded at this hour (deleted ones too) over the past 8 days. It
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
const { signoffOutlook } = require('./signOffTrend');
const usual = require('../trace/usualTimes');
const reliability = require('../aiops/reliability');
const { enoughChecks, beatsGuess } = require('../hardware/forecast');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SGT_MS = 8 * HOUR_MS;     // the kiosk's days and hours are Singapore time
const DAYS = 30;                // the 30 days submission_traces keeps
const MIN_VISITOR_DAYS = 5;
const MIN_VISITORS = 30;
const WATCHED_MIN_MS = 45 * 60 * 1000; // a day's hour counts only with 45 minutes of it watched and none of it down
const EVIDENCE_DAYS = 9;        // the snapshots are kept 8 days (snapshots.js); one more so the oldest full day is read
const SERVICE_DAYS = 7;
const MIN_SERVICE_HOURS = 48;
const MIN_COMPARED_HOURS = 48;  // hours compared with the hour before, needed before the range can beat that guess
const SLOW_HOURS = 3;           // so many newest hours in a row slower than the hours before them, before it is told
const SLOW_TIMES = 1.5;         // half as long again as 9 in 10 of the hours before
const SAME_HOURS = 5;           // with so many earlier hours of the same time of day, these are looked at too
const SLOW_FLOOR_MS = 25;       // and so many ms more, the floor of the journey sheet's steps (usualTimes.js)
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
// and the ones that were archived or deleted since: their row in submission_traces stays 30 days, with the time and the
// feedback id and nothing about the visitor. One question for both, so a row deleted meanwhile is not counted twice
const SIGN_OFFS_SQL = `${FEEDBACK_SQL}
    UNION ALL SELECT t.received_at FROM submission_traces t WHERE t.feedback_id IS NOT NULL
    AND t.received_at >= ? - INTERVAL ${EVIDENCE_DAYS} DAY AND t.received_at <= ?
    AND NOT EXISTS (SELECT 1 FROM feedback f WHERE f.id = t.feedback_id)`;
const SNAP_SQL = `SELECT taken_at AS at, meant_open FROM maintenance_snapshots WHERE taken_at >= ? - INTERVAL ${EVIDENCE_DAYS} DAY - INTERVAL 1 HOUR AND taken_at <= ?`;
const SERVICE_SQL = `SELECT check_key, checked_at, latency_ms FROM health_check_results
    WHERE check_key IN ('database', 'kiosk') AND latency_ms IS NOT NULL AND status <> 'down' AND checked_at >= ? - INTERVAL ${SERVICE_DAYS * 2} DAY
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
    const here = asc(byHour[hour].slice(1 - EVIDENCE_DAYS)); // the newest ones, no more days than the row names
    if (here.length < MIN_VISITOR_DAYS) return { ...base, watchedDays: here.length, state: 'unwatched' };
    // the busiest hour: the highest mean count of the hours with at least 5 watched days, without the fullest day of each
    // hour, so one afternoon of a load test does not name it (the earliest hour on a tie)
    let top = hour;
    let best = -1;
    byHour.forEach((counts, h) => {
        if (counts.length < MIN_VISITOR_DAYS) return;
        const mean = (counts.reduce((s, c) => s + c, 0) - Math.max(...counts)) / (counts.length - 1);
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

// medians: Map of hour -> its median time. The longest run of newest hours that were all slower than 9 in 10 of the hours
// before that run in the 14 days, or null: { hours, since, ms (their median), high (9 in 10 of the hours before) }. The
// hours before the run and not the past week: once a slow spell is part of the usual range it is no longer told. Null too
// when the newest hour is not of now, because an old one says nothing about how it answers now, and when it is as slow at
// these hours of the day on most days
function slowLately(medians, now) {
    const hour = Math.floor(now / HOUR_MS);
    const list = Array.from(medians).filter(([h]) => h > hour - 2 * SERVICE_DAYS * 24 && h <= hour).sort((a, b) => b[0] - a[0]);
    if (!list.length || list[0][0] < hour - 1) return null;
    const far = (ms, usually) => ms >= SLOW_TIMES * usually && ms - usually >= SLOW_FLOOR_MS;
    for (let n = list.length - MIN_SERVICE_HOURS; n >= SLOW_HOURS; n--) {
        const slow = list.slice(0, n), before = list.slice(n);
        const high = pct(asc(before.map(([, v]) => v)), 0.9), ms = median(slow.map(([, v]) => v));
        if (!far(ms, high) || slow.some(([, v]) => v <= high)) continue;
        const clock = new Set(slow.map(([h]) => h % 24)), then = before.filter(([h]) => clock.has(h % 24)).map(([, v]) => v);
        if (then.length >= SAME_HOURS && !far(ms, median(then))) continue;
        return { hours: n, since: new Date(slow[n - 1][0] * HOUR_MS).toISOString(), ms, high };
    }
    return null;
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

// when each sign off of the past EVIDENCE_DAYS was made, the deleted ones too; windows.js counts with the same read.
// Without the traces table (migration not run yet) only the ones that are left are known; any other failure is thrown
async function signOffTimes(run, at) {
    const rows = await run(SIGN_OFFS_SQL, [at, at, at, at]).catch((error) => {
        if (reliability.notMigrated(error)) return run(FEEDBACK_SQL, [at, at]);
        throw error;
    });
    return rows.map((r) => r.created_at);
}

// all three from the database at time now (the visitors part also reads the health rounds that watched each hour and
// the snapshots that say whether the kiosk was meant to be open then). A snapshots table that is not there yet
// (migration 018) gives snaps null, so no hour has a known open state; any other failure fails the whole read
async function load({ run = query, now = Date.now() } = {}) {
    const at = new Date(now);
    const [traces, times, service, watch, snaps] = await Promise.all([
        run(TRACE_SQL, [at, at]),
        signOffTimes(run, at),
        run(SERVICE_SQL, [at, at]),
        run(WATCH_SQL, [at, at]),
        run(SNAP_SQL, [at, at]).catch((error) => {
            if (reliability.notMigrated(error)) return null;
            throw error;
        })
    ]);
    return {
        signoff: signoffOutlook(traces),
        visitors: visitorOutlook(times, now, reliability.roundsOf(watch), snaps),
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
    current, outlooker, load, signOffTimes, visitorOutlook, evidenceByHour, closedNow, serviceOutlook, slowLately, sgHour, median,
    MIN_VISITOR_DAYS, MIN_VISITORS, MIN_SERVICE_HOURS, MIN_COMPARED_HOURS, WATCHED_MIN_MS, EVIDENCE_DAYS, CACHE_MS
};
// <Jun Kai end>
