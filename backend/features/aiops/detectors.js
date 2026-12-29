// Owner: Role 3, Jun Kai.
// Anomaly detectors behind the Incidents panel of the System Health page: plain statistics on the PC's own
// samples, health checks, tablet heartbeats and server logs (median/MAD z-scores, CUSUM, the disk forecast, counts).
// Pure functions with no clock, database or network, unit-tested in tests/unit/aiopsDetectors.test.js.
// <Jun Kai start>
const crypto = require('crypto');
const { clock } = require('../../core/clock');
const forecast = require('../hardware/forecast');
const { NOW_HOURS, NOW_DAYS, newestOf } = require('../hardware/diskTrend');
const { diskOutlook, atNow, risen, timeWords } = require('../maintenance/predict');
const mailAccount = require('../email/state');
const { withoutVisitor, withoutEmails } = require('../../core/log'), { kindsOf } = require('./errorParts');

const K = { 1: 6, 2: 4.5, 3: 3.5, 4: 2.8, 5: 2.2 };          // robust z threshold
const H = { 1: 8, 2: 6.5, 3: 5, 4: 4, 5: 3 };                // CUSUM limit, in sigmas
const D = { 1: 3, 2: 7, 3: 14, 4: 21, 5: 30 };               // disk: days until full
const M = { 1: 30, 2: 20, 3: 10, 4: 5, 5: 3 };               // tablets: minutes without a heartbeat
const B = { 1: 15, 2: 10, 3: 6, 4: 4, 5: 3 };                // logs: errors in 5 minutes
const FLOORS = { cpu: 60, memory: 80, gpu: 60 };
const DRIFT_FLOORS = { cpu: 60, memory: 80, gpu: 60, disk: 70 };
const SEVERITY_ORDER = ['info', 'warn', 'critical'];
const DETECTOR_KEYS = ['spike', 'timeOfDay', 'drift', 'disk', 'services', 'tablets', 'logs', 'path'];
const SERVICES = {
    database: { severity: 'critical', title: 'Database down', what: 'the MySQL database' },
    kiosk: { severity: 'critical', title: 'Kiosk server down', what: 'the kiosk server' },
    email: { severity: 'warn', title: 'Mail login failing', what: 'the mail account', afterWake: true }
};
const LABEL = { cpu: 'CPU', memory: 'Memory', gpu: 'GPU', disk: 'Disk' };
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const SGT_OFFSET = 8 * HOUR;
const MAX_POINTS = 60;
const MIN_BASELINE_HOURS = 2;
const MIN_BASELINE_DAYS = 3;
const HOUR_DAYS = 22; // days that are read for the usual level of an hour: three earlier Mondays, today is not one of them
const WEEKDAY_SPAN_DAYS = HOUR_DAYS - 1.5;
const LEAD_MINUTES = 15; // of the hour before are read too: a window that begins there is held against the same minutes of earlier days
const ROOM = 0.25; // a rise needs somebody when it takes a quarter of the room that was left up to 100 %
const FULL = 95; // critical, so close to the limit every alarm counts unless such a level is usual here
const CLIMB_FROM = 85; // a climb over weeks is told from here: early enough before 100 %, and a level that settles before it is no news
const MIN_DRIFT_POINTS = 12;
const SHAPE_GAPS = 7; // averages: a shorter rise can be a jump or a climb
const JUMP_TIMES = 6; // a jump is more than this many times the usual change between two averages
const MAX_JUMPS = 4;
const MOST = 0.85; // of a rise: nearly all of it
const SIGMA_FLOOR = 1;
const LATENCY_FLOOR_MS = 500;
const MIN_LATENCY_HISTORY = 6;
const USUAL_ROUNDS = 288; // what is usual for the database: 24 hours of rounds at the default interval
const WAKE_GAP_MS = 15 * MINUTE;
const WARM_UP_MS = 4.5 * MINUTE; // just under the default 5 minute interval: the stored rounds show normal answers from then on
const LOG_BUCKET_MS = 5 * MINUTE;
const NOVELTY_WINDOW_MS = 10 * MINUTE;
const SETTLE_SECONDS = 15 * 60; // after a start or a wake-up from hibernation the hardware readings settle first

const round1 = (n) => Math.round(n * 10) / 10;
const pct = (n) => `${Math.round(n)} %`;
const saidPct = (n) => pct(round1(n)); // the evidence keeps one decimal, so the title and the advice round the same number
const sens = (s) => Math.min(5, Math.max(1, Math.round(Number(s) || 3)));
const cut = (text, max) => (text.length > max ? `${text.slice(0, max - 3).trimEnd()}...` : text);
const label = (metric) => LABEL[metric] || metric;
const isAnomaly = (result) => Boolean(result && result.detector);
const learning = (note) => ({ state: 'learning', learning: true, note });
const noData = (note) => ({ state: 'no-data', learning: false, note });

// Date, ms number or ISO string -> ms (NaN when unreadable)
function toMs(t) {
    if (t instanceof Date) return t.getTime();
    if (typeof t === 'number') return t;
    return Date.parse(t);
}

// finite { t, v } points only, oldest first
function clean(series) {
    return series.filter((p) => p && Number.isFinite(p.v) && Number.isFinite(p.t)).sort((a, b) => a.t - b.t);
}

// at most max points, picked evenly; the first and the last are always kept
function thin(points, max = MAX_POINTS) {
    const list = points.map((p) => ({ t: p.t, v: round1(p.v) }));
    if (list.length <= max) return list;
    const out = [];
    for (let i = 0; i < max; i++) out.push(list[Math.round((i * (list.length - 1)) / (max - 1))]);
    return out;
}

const mean = (values) => values.reduce((sum, v) => sum + v, 0) / values.length;
const stdDev = (values) => {
    const m = mean(values);
    return Math.sqrt(values.reduce((sum, v) => sum + (v - m) ** 2, 0) / values.length);
};

function median(values) {
    if (!values.length) return null;
    const sorted = Float64Array.from(values).sort(); // a typed array sorts by number, and far faster than a comparator
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// median absolute deviation: the typical distance from the median (m: the median, when the caller already has it)
function mad(values, m = median(values)) {
    if (m === null) return null;
    return median(values.map((v) => Math.abs(v - m)));
}

// z = (value - median) / MAD; a MAD of 0 (flat baseline) counts as a spread of 1
function robustZ(value, values) {
    const m = median(values);
    if (m === null) return { z: null, median: null, mad: null };
    const spread = mad(values, m);
    return { z: (value - m) / (spread || 1), median: m, mad: spread };
}

// mean of the samples with fromMs <= t <= toMs (null values skipped)
function windowMean(series, fromMs, toMs) {
    let sum = 0;
    let count = 0;
    for (const p of series) {
        if (!p || !Number.isFinite(p.v) || p.t < fromMs || p.t > toMs) continue;
        sum += p.v;
        count++;
    }
    return { mean: count ? sum / count : null, count };
}

const sgtHour = (t) => new Date(toMs(t) + SGT_OFFSET).getUTCHours();
const sgtWeekday = (t) => new Date(toMs(t) + SGT_OFFSET).getUTCDay();
const sgtDayKey = (t) => Math.floor((toMs(t) + SGT_OFFSET) / DAY);
const sgtTime = (t) => clock(toMs(t));
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
// the time in Singapore, with the date when it is not today
function sgtStamp(t, now) {
    const d = new Date(toMs(t) + SGT_OFFSET);
    return sgtDayKey(t) === sgtDayKey(now) ? sgtTime(t) : `${sgtTime(t)} on ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}

const dayText = (t) => { const d = new Date(toMs(t) + SGT_OFFSET); return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`; };
const gapOf = (points) => median(points.slice(1).map((p, i) => p.t - points[i].t)); // the usual time between two averages
const hoursText = (h) => (h < 1 ? 'under an hour' : h < 1.5 ? 'about an hour' : `${h < 3 ? round1(h) : Math.round(h)} hours`);
const daysText = (d) => (d < 1 ? 'less than a day' : d === 1 ? '1 day' : `${d} days`);
const minutesText = (seconds) => `${Math.round(seconds / 60)} minutes`;
const times = (n) => (n === 1 ? 'once' : n === 2 ? 'twice' : `${n} times`);
function durationText(seconds) {
    const minutes = seconds / 60;
    if (minutes < 60) return `${Math.round(minutes)} min`;
    if (minutes < 24 * 60) {
        const h = Math.floor(minutes / 60);
        const m = Math.round(minutes % 60);
        return m ? `${h} h ${m} min` : `${h} h`;
    }
    const days = Math.floor(minutes / (24 * 60));
    const h = Math.round((minutes % (24 * 60)) / 60);
    return h ? `${days} d ${h} h` : `${days} d`;
}
function listText(names) {
    const shown = names.slice(0, 5);
    const rest = names.length - shown.length;
    const text = shown.length > 1 ? `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}` : shown.join('');
    return rest > 0 ? `${text} and ${rest} more` : text;
}

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// old console messages start with an emoji; incident texts quote the words only
const EMOJI = /[\p{Extended_Pictographic}\u{FE0F}\u{200D}]+\s*/gu;
// A value can hold the sign that ends it ("Mary O'Brien", a comment of a visitor): the quote goes on over a sign with a letter on both sides, or when the next one can only be an end. MySQL writes known words behind a value. One that never ends was cut off: it goes on to the end of the line
const inside = (sign, or = '') => `(?:[^${sign}\\n]|${sign}(?=[^"${sign}\\n]*[^\\s"'([{=:,@]${sign}(?!\\w)${or})){0,300}`, MYSQL = "'(?<=(?:Duplicate entry|value:|near) ').*";
const QUOTED = new RegExp(`(?:${MYSQL}'(?= for (?:key|column|function)\\b| at line\\b|(?<=value: '.*)(?:\\n|$))|"${inside('"')}"|'(?<!\\w')${inside("'", "|(?<=\\w')\\w")}'(?!\\w))(?:(?:[^"'\\n]|(?<=\\w)'(?=\\w)){0,100} …$)?|${MYSQL}|["'](?<=^(?:.*\\W)?.)(?:.{100,}|.* …)$`, 'g');
const MAY_NAME = /^(?=[^]*(?:@|%40|uploads|\.(?:png|jpe?g|gif|webp)\b))[^]*$/i; // the whole text, when it can hold an email address or a photo. Most have none, and the search takes long
const BAD_JSON = /(?<=^.{0,300}, )(?:\.{3})?".*"(?:\.{3})?(?= is not valid JSON)/; // a piece of the text that was read, whose quotes can be cut in two
const WIN_PATH = /(?<![A-Za-z])[A-Za-z]:[\\/][^\s"'`<>|()[\]{},;:]*/g;
const POSIX_PATH = /(?<![\w.:/\\])\/(?:[\w.@%+-]+\/)+[\w.@%+-]*/g;
// The lines of the kiosk that print a login name or a whole path, each up to the end that its kind has. Windows has the name of a person in a path, also with a blank in it, so any other path goes on up to its last \
const LOGIN = /^(\W*(?:(?:User not found or inactive|IT_staff user attempted to delete feedback|Non-admin user attempted to decrypt email):|Could not keep(?=.* signed in: )) ).+?(?= signed in: | \( \S* \)|[\r\n]|$)/;
const PLACE = /^(\W*(?:Could not (?:read|write)|Uploads directory not found at:|Error deleting file:|[\w ]+ does not exist:) )(?:[A-Za-z]:)?[\\/].*?(?=: | \w*Error: |[\r\n]|$)/;
const ANSWER = /(\bInvalid login: \d{3}(?:[ -]\d\.\d+\.\d+)?|\brecipients were rejected: 5\d\d[ -]5\.1\.\d+|^\W*Invalid email address:) .*/; // the words of a mail server behind a refused login or address can hold a name. The code says enough
const SIGN = '[^"<>|:*?\\r\\n\\\\/]', FOLDERS = `(?:(?<![A-Za-z])[A-Za-z]:(?:\\\\(?:${SIGN}*\\\\)*|/(?:Users/(?:${SIGN}*/)?)?)|(?<![\\w.:\\\\/])/(?:home|Users)/(?:${SIGN}*/)?)`;
const PATH = new RegExp(`(?<=(["']))${FOLDERS}${SIGN}*?(?=\\1(?!\\w))|${FOLDERS}(?:${SIGN}{0,100} …$|(?:(?!\\.\\w{2,5}\\s)${SIGN}){1,255}?\\.(?:png|jpe?g|gif|webp)\\b|[^\\s"'\`<>|()[\\]{},;:]*)`, 'g');
// Takes them out, and the email addresses and photo names of visitors. A line longer than core/log.js keeps (400 signs) is cut first, because the rules take time. The mark behind a line that was cut, here or there, says that its last value can be cut in two
const cutOf = (text) => (text.length > 600 ? `${text.slice(0, 600).replace(/\S{0,254}$/, '')} …` : text.length >= 390 && text.length <= 400 ? `${text} …` : text);
const withoutPerson = (text) => cutOf(text).replace(MAY_NAME, (all) => {
    const clean = /uploads|\.(?:png|jpe?g|gif|webp)\b/i.test(all) ? withoutVisitor(all).replace(/(?<=photo-of-a-visitor)[^"<>|:*?\r\n\\/]{1,100} …$/, ' …') : withoutEmails(all); return clean.includes('@') ? clean.replace(EMAIL, '<email>') : clean;
}).replace(ANSWER, '$1').replace(LOGIN, '$1<name>').replace(PLACE, '$1<path>').replace(PATH, '<path>');
const UUID = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const HEX_ID = /\b(?:0x[0-9a-f]+|(?=[0-9a-f]*[a-f])[0-9a-f]{8,})\b/gi;
const ISO_TIME = /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?\b|\b\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?\b/g;
const NUMBER = /\d+(?:\.\d+)?/g;

// what withoutPerson or firstLine gives, also without the quoted values, which can be of a visitor
const withoutNames = (text) => text.replace(BAD_JSON, '"..."').replace(QUOTED, '"..."');

// "Cannot open 'C:\x\y.txt' (code 42)" -> 'Cannot open "..." (code #)': the same kind of message always gives
// the same template, so the log detector can count and recognise it
function templateOf(message) {
    return withoutNames(withoutPerson(String(message === undefined || message === null ? '' : message)).replace(EMOJI, ''))
        .replace(WIN_PATH, '<path>')
        .replace(POSIX_PATH, '<path>')
        .replace(UUID, '<id>')
        .replace(HEX_ID, '<id>')
        .replace(ISO_TIME, '#')
        .replace(NUMBER, '#')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160);
}

const templateHash = (template) => crypto.createHash('sha1').update(template).digest('hex').slice(0, 10);

// A logged error goes on in the next lines with the places in the code and its fields, the SQL statement included. The
// whole entry tells two kinds apart, but an admin only gets its first line to read, here and in the incident file
const firstLine = (message) => withoutPerson(String(message || '').trim().split(/[\r\n]/, 1)[0].trim());

function anomaly(detector, kind, subject, severity, title, explanation, evidence) {
    const id = subject === undefined || subject === null ? null : String(subject);
    return {
        detector, kind, subject: id,
        fingerprint: `${detector}:${kind}:${id || '-'}`,
        severity, title: cut(title, 90), explanation, evidence: evidence || {}
    };
}

// "(usual swing ± 4 %), so this is 19 times its usual swing above normal" for the explanations; the Incidents panel and
// its settings say "usual swing" for the same number (the median absolute deviation)
function spreadText(stats, unit = '%') {
    if (!stats.mad) return '(it almost never moves), so this is far above normal';
    return `(usual swing ± ${round1(stats.mad)} ${unit}), so this is ${Math.round(stats.z)} times its usual swing above normal`;
}

// Shared by the spike and time-of-day detectors: the window mean must be over the floor and K spreads over the
// baseline, and at least 60 % of the window's samples (3 or more) must be over that line themselves.
function compare(recent, baselineValues, metric, sensitivity) {
    const k = K[sens(sensitivity)];
    const floor = FLOORS[metric] === undefined ? 0 : FLOORS[metric];
    const value = mean(recent.map((p) => p.v));
    const stats = robustZ(value, baselineValues);
    const line = Math.max(floor, stats.median + k * (stats.mad || 1));
    const above = recent.filter((p) => p.v > line).length;
    const sustained = recent.length >= 3 && above >= 0.6 * recent.length;
    const fires = value >= floor && stats.z >= k && sustained;
    const severity = stats.z >= 2 * k || value >= FULL ? 'critical' : 'warn';
    return { value, stats, fires, severity, above };
}

// series: 24 h of raw samples. The last window (max 5 min, 3 x the sampler interval) against the median/MAD of
// the 24 h before it.
function detectSpike({ series, metric, now, sensitivity, intervalSeconds }) {
    const nowMs = toMs(now);
    const points = clean(series || []);
    if (!points.length) return noData(`No ${label(metric)} samples yet`);
    const windowSeconds = Math.max(300, 3 * (Number(intervalSeconds) || 60));
    const windowMs = windowSeconds * 1000;
    const baseline = points.filter((p) => p.t >= nowMs - DAY && p.t < nowMs - windowMs);
    const spanHours = baseline.length ? (baseline[baseline.length - 1].t - baseline[0].t) / HOUR : 0;
    if (spanHours < MIN_BASELINE_HOURS || baseline.length < 6) {
        return learning(`Needs ${MIN_BASELINE_HOURS} hours of samples (has ${round1(spanHours)} h)`);
    }
    const recent = points.filter((p) => p.t >= nowMs - windowMs && p.t <= nowMs);
    if (!recent.length) return noData(`No ${label(metric)} samples in the last ${minutesText(windowSeconds)}`);
    const result = compare(recent, baseline.map((p) => p.v), metric, sensitivity);
    if (!result.fires) return null;
    const { value, stats } = result;
    return anomaly('spike', 'high', metric, result.severity,
        `${label(metric)} at ${pct(value)}, far above the usual ${pct(stats.median)}`,
        `${label(metric)} use averaged ${pct(value)} over the last ${minutesText(windowSeconds)}. Over the past 24 hours the typical level was ${pct(stats.median)} ${spreadText(stats)}.`,
        {
            metric, value: round1(value), baseline: round1(stats.median), spread: round1(stats.mad), z: round1(stats.z), unit: '%',
            windowSeconds, samples: recent.length, above: result.above, usual: round1(stats.median),
            points: thin(points.filter((p) => p.t >= nowMs - 2 * HOUR))
        });
}

// Memory: earlier days that climb all the way up to now are no usual level: the middle one climbs with them, so a slow leak would never be
// far above it. From CLIMB_FROM % on the oldest third of them counts then. Each third has to bring a part of the rise, so one busy
// week is no climb. Gives the samples of the oldest third and the level of each third with its middle day, or null. least: days that are needed
function climbOf(list, value, least) {
    const keys = [...new Set(list.map((p) => sgtDayKey(p.t)))], size = Math.floor(keys.length / 3);
    if (value < CLIMB_FROM || keys.length < least) return null;
    const thirds = [0, Math.floor((keys.length - size) / 2), keys.length - size].map((from) => {
        const some = keys.slice(from, from + size), points = list.filter((p) => some.includes(sgtDayKey(p.t)));
        return { points, level: median(points.map((p) => p.v)), t: points[points.length >> 1].t };
    });
    const [a, b, c] = thirds.map((one) => one.level), part = (value - a) / 6;
    return part > 0 && b - a >= part && c - b >= part && value >= c ? thirds : null;
}

// series: up to 22 days of samples of the same Singapore hour as now. The last 15 minutes against the earlier days
// of that hour; once 3 earlier days of the same weekday are in, against that weekday only.
function detectTimeOfDay({ series, metric, now, sensitivity, intervalSeconds }) {
    const nowMs = toMs(now);
    const points = clean(series || []);
    if (!points.length) return noData(`No ${label(metric)} samples for this hour yet`);
    const today = sgtDayKey(nowMs);
    const earlier = points.filter((p) => sgtDayKey(p.t) < today);
    const days = new Set(earlier.map((p) => sgtDayKey(p.t)));
    if (days.size < MIN_BASELINE_DAYS) return learning(`Needs ${MIN_BASELINE_DAYS} days of samples for this hour (has ${days.size})`);
    const weekday = sgtWeekday(nowMs);
    const spanDays = (nowMs - points[0].t) / DAY;
    const sameWeekday = earlier.filter((p) => sgtWeekday(p.t) === weekday);
    const weekdayDays = new Set(sameWeekday.map((p) => sgtDayKey(p.t)));
    const useWeekday = spanDays >= WEEKDAY_SPAN_DAYS && weekdayDays.size >= MIN_BASELINE_DAYS;
    const baseline = useWeekday ? sameWeekday : earlier;
    const windowSeconds = Math.max(900, 3 * (Number(intervalSeconds) || 60));
    const recent = points.filter((p) => p.t >= nowMs - windowSeconds * 1000 && p.t <= nowMs);
    if (!recent.length) return noData(`No new ${label(metric)} samples for this hour`);
    const climb = metric === 'memory' && climbOf(baseline, mean(recent.map((p) => p.v)), useWeekday ? MIN_BASELINE_DAYS : 2 * MIN_BASELINE_DAYS);
    const result = compare(recent, (climb ? climb[0].points : baseline).map((p) => p.v), metric, sensitivity);
    if (!result.fires) return null;
    const { value, stats } = result;
    const hour = sgtHour(nowMs);
    const hourStart = nowMs - (nowMs % HOUR), hourText = clock(hourStart);
    const baselineDays = useWeekday ? weekdayDays.size : days.size;
    const when = useWeekday ? `On the ${baselineDays} earlier ${WEEKDAYS[weekday]}s` : `On the ${baselineDays} earlier days`;
    const byDay = new Map();
    for (const p of earlier) {
        const b = byDay.get(sgtDayKey(p.t)) || { t: p.t, sum: 0, n: 0 };
        b.sum += p.v;
        b.n++;
        byDay.set(sgtDayKey(p.t), b);
    }
    const dayPoints = [...byDay.values()].map((b) => ({ t: b.t, v: b.sum / b.n })).concat([{ t: recent[0].t, v: value }]);
    const numbers = {
        metric, value: round1(value), baseline: round1(stats.median), spread: round1(stats.mad), z: round1(stats.z), unit: '%',
        windowSeconds, samples: recent.length, above: result.above, hour, baselineKind: useWeekday ? 'weekday' : 'hour',
        baselineDays, usual: round1(stats.median), points: thin(dayPoints)
    };
    // a climb is red from FULL % on, so a level that stays under it is not red for good, and a leak gives a second sign
    if (climb) {
        const [first, second, third] = climb.map((one) => `${pct(one.level)} on ${dayText(one.t)}`);
        return anomaly('timeOfDay', 'unusual', metric, value < FULL ? 'warn' : result.severity,
            `${label(metric)} at ${pct(value)}, up from about ${first}`,
            `${label(metric)} use averaged ${pct(value)} over the last ${minutesText(windowSeconds)}. At this hour (${hourText} to ${clock(hourStart + HOUR)} Singapore time) it was about ${first}, ${second} and ${third}.`,
            { ...numbers, baselineKind: 'climb', since: dayText(climb[0].t) });
    }
    return anomaly('timeOfDay', 'unusual', metric, result.severity,
        useWeekday
            ? `${label(metric)} at ${pct(value)}, usually ${pct(stats.median)} on ${WEEKDAYS[weekday]}s at ${hourText}`
            : `${label(metric)} at ${pct(value)}, usually ${pct(stats.median)} at ${hourText}`,
        `${label(metric)} use averaged ${pct(value)} over the last ${minutesText(windowSeconds)}. ${when} with samples, this hour (${hourText} to ${clock(hourStart + HOUR)} Singapore time) usually ran at ${pct(stats.median)} ${spreadText(stats)}.`,
        numbers);
}

// How a level rose, from its averages (start: the first one above its usual level), so the words fit what was measured:
//   level   it ended a while ago, or fell back since
//   step    one jump holds nearly all of the rise
//   jumps   up to MAX_JUMPS separate jumps do, and none of them more than half of it
//   climb   the rise is spread out and still goes on
//   unsure  not clearly one of these. why: short (fewer than SHAPE_GAPS averages), hole (much of it came while readings
//           are missing), mixed (a jump, and more at other times) or uneven
// Only a rise that lasted counts: low[i] is the lowest average from i to the newest, so a peak that fell back adds nothing
function riseOf(points, start) {
    const changes = (list) => median(list.slice(1).map((p, i) => Math.abs(p.v - list[i].v)));
    // the last average before the rise. One that is already well above the average before it is a part of the rise
    let before = Math.max(0, start - 1);
    const more = Math.max(1, 3 * changes(points));
    while (before && points[before].v - points[before - 1].v > more) before--;
    // it starts after the last fall that took away more than half of the rise until then: a restart, a clean up
    let from = before, top = points[before].v;
    for (let i = before + 1; i < points.length; i++) {
        if (top - points[i].v > (top - points[from].v) / 2) [from, top] = [i, points[i].v];
        else top = Math.max(top, points[i].v);
    }
    const seg = points.slice(from);
    const end = seg.length - 1;
    const low = seg.map((p) => p.v);
    for (let i = end - 1; i >= 0; i--) low[i] = Math.min(low[i], low[i + 1]);
    const rise = low[end] - low[0];
    // little came since that fall, against the whole rise or against what went away, or the level is falling back again
    const run = points.slice(before).map((p) => p.v);
    const earlier = points.slice(0, before + 1).map((p) => p.v).sort((a, b) => a - b)[before >> 1]; // the middle one, always a real average
    const level = { shape: 'level', base: Math.min(points[before].v, earlier) };
    if (rise <= Math.max((low[end] - Math.min(...run)) / 2, (Math.max(...run) - low[end]) / 4) || top - low[end] > rise / 2) return level;
    const usualGap = gapOf(points);
    const stretch = (i, j) => ({ i, j, from: seg[i], to: seg[j], part: low[j] - low[i], missing: seg.slice(i + 1, j + 1).some((p, k) => p.t - seg[i + k].t > 2 * usualGap) });
    // an unsteady level before the rise, or a flat one after it, is no part of it
    const ends = (part) => [low.findLastIndex((v) => v <= low[0] + part * rise), low.findIndex((v) => v >= low[end] - part * rise)];
    const [begun, done] = ends(0.1), [first, last] = ends(0.03);
    if (end - begun < SHAPE_GAPS) return { shape: 'unsure', why: 'short', ...stretch(begun, end) };
    // a jump stands out from the usual change between two averages, and from readings in whole percent. One in the middle
    // of an average shows in two gaps. alone: the averages around it hardly rose, and it goes clearly over the ones before
    const biggest = (list) => list.reduce((best, one) => (one.part > best.part ? one : best), { part: 0 });
    const gaps = seg.slice(1).map((p, i) => stretch(i, i + 1));
    const least = Math.max(1, JUMP_TIMES * changes(seg));
    const isJump = (i) => i < end && gaps[i].part > least && !gaps[i].missing;
    const jumps = [];
    for (let i = 0; i < end; i++) {
        if (!isJump(i)) continue;
        let to = i + 1;
        while (isJump(to)) to++;
        const one = biggest(gaps.slice(i, to)), two = biggest(gaps.slice(i, to - 1).map((gap) => stretch(gap.i, gap.i + 2)));
        const jump = one.part >= 0.9 * two.part ? one : two;
        const topBefore = Math.max(...seg.slice(Math.max(0, jump.i - 3), jump.i + 1).map((p) => p.v));
        jumps.push({ ...jump, alone: jump.part > MOST * (low[Math.min(end, jump.j + 3)] - low[Math.max(0, jump.i - 3)]) && low[jump.j] - topBefore > 0.7 * jump.part });
        i = to - 1;
    }
    jumps.sort((a, b) => b.part - a.part);
    const [big] = jumps, sure = jumps.filter((jump) => jump.alone && jump.part > rise / 10 && end - jump.i >= SHAPE_GAPS);
    const span = stretch(first, last), hole = biggest(gaps.filter((gap) => gap.missing));
    const unsure = { shape: 'unsure', why: sure.length ? 'mixed' : hole.part > rise / 4 ? 'hole' : 'uneven', ...span };
    if (hole.part > rise / 2) return { ...unsure, why: 'hole', ...(hole.part >= MOST * rise ? hole : {}) };
    // a jump near the first reading can be the end of a climb from before it
    if (big && big.part >= MOST * rise) {
        if (from + big.i < SHAPE_GAPS || end - big.i < SHAPE_GAPS) return { shape: 'unsure', why: 'short', ...stretch(big.i, end) };
        return { shape: 'step', ...big };
    }
    const few = sure.slice(0, MAX_JUMPS).reduce((sum, jump) => sum + jump.part, 0);
    if (few >= MOST * rise && sure[0].part <= rise / 2) return { shape: 'jumps', ...span, biggest: sure[0] };
    if (big && big.alone && big.part > rise / 4) return unsure;
    // spread out: no part of the time it rose in holds a third more of the rise than its share, or a third less, and no
    // two gaps hold a quarter more, or half of the rise. A slow start may be left out
    const even = (at) => {
        const off = seg.slice(at, last + 1).map((p, i) => (low[at + i] - low[at]) / (low[last] - low[at]) - (p.t - seg[at].t) / (seg[last].t - seg[at].t));
        return off.every((v, i) => v - Math.min(...off.slice(0, i + 1)) <= 1 / 3 && Math.max(...off.slice(0, i + 1)) - v <= 1 / 3 && v - Math.min(...off.slice(Math.max(0, i - 2), i + 1)) <= 1 / 4)
            && low.every((v, i) => i < at + 2 || v - low[i - 2] <= (low[end] - low[at]) / 2);
    };
    const climb = [first, begun].find(even);
    if (seg[end].t - seg[done].t > (seg[end].t - seg[climb === undefined ? first : climb].t) / 3) return { ...level, over: top < Math.max(...run) ? null : seg[done] }; // no time when the top came before that fall
    return climb === undefined ? unsure : { shape: 'climb', ...stretch(climb, end) };
}

// Two levels in whole percent, or with a decimal when they would read the same
function levelsText(a, b) {
    return saidPct(a) === saidPct(b) ? [`${round1(a)} %`, `${round1(b)} %`] : [saidPct(a), saidPct(b)];
}

// What the level did in the 6 hours before the newest average. Nothing when an average is missing in them, or when the
// whole rise lies in them, because the text has those numbers already (so it is when the averages are fewer hours)
function lastHoursText(points, from) {
    const newest = points[points.length - 1];
    const part = points.slice(Math.max(0, points.findLastIndex((p) => p.t <= newest.t - 6 * HOUR)));
    if (from.t >= part[0].t || part.some((p, i) => i && p.t - part[i - 1].t > 1.5 * gapOf(points))) return '';
    const values = part.map((p) => p.v), min = Math.min(...values), max = Math.max(...values);
    const moved = Math.abs(newest.v - part[0].v) >= (max - min) / 2;
    const [a, b] = moved ? levelsText(part[0].v, newest.v) : levelsText(min, max);
    const did = max - min < 1 ? `stayed at about ${saidPct(newest.v)}` : moved ? `went from ${a} to ${b}` : `was between ${a} and ${b}`;
    return ` In the 6 hours before ${sgtStamp(newest.t, 0)} it ${did}.`;
}

// The words and the numbers of a rise, by its shape. Each average is named by the time it starts at, and the time the
// level went up in ends with the last of its averages. The text is saved and read hours or days later, so it never says
// "now", and the newest time in it carries its day
function riseText(metric, rise, { points, start, now }) {
    const name = label(metric);
    const newest = points[points.length - 1];
    const at = (p) => sgtStamp(p.t, now);
    const newestAt = sgtStamp(newest.t, 0);
    const newestText = (text = saidPct(newest.v)) => `The newest average, from ${newestAt}, is ${text}.`;
    if (rise.shape === 'level') {
        const top = Math.max(...points.slice(start).map((p) => p.v));
        const [low, high] = levelsText(rise.base, top);
        const last = saidPct(top) === saidPct(newest.v) ? high : saidPct(newest.v);
        return {
            title: `${name} went up to ${high} from about ${low} earlier${last === high ? '' : `, ${last} at ${newestAt}`}`,
            text: `The averages of ${name.toLowerCase()} use reached ${high} since ${at(points[start])}, Singapore time. Earlier in these readings the level was about ${low}. ${newestText(last)}${rise.over ? ` Most of that rise was over by ${at(rise.over)}.` : ''}`,
            facts: { before: round1(rise.base), after: round1(top) }
        };
    }
    const [low, high] = levelsText(rise.from.v, rise.to.v);
    let lastHours = lastHoursText(points, rise.from);
    if (rise.shape === 'climb') {
        const hours = (newest.t - rise.from.t) / HOUR;
        // from the two levels the text names, so the three numbers always fit each other. A slow rise lasts for days, and
        // with one decimal its rate could be twice the real one
        const speed = (newest.v - rise.from.v) / hours;
        const perHour = speed < 0.3 ? Math.round(speed * 100) / 100 : round1(speed);
        if (perHour < 0.2 && /stayed/.test(lastHours)) lastHours = ''; // the rate says as much
        const rate = `about ${perHour} % per hour for ${hoursText(hours)}`;
        const old = now - newest.t > 3 * gapOf(points); // the newest average ended more than two averages ago
        return {
            title: old ? `${name} crept up to ${high} by ${newestAt}, ${rate.split(' for ')[0]}` : `${name} creeping up: ${high}, ${rate}`,
            text: `${name} has risen ${rate}, from about ${low} to ${high} in the average from ${newestAt}, Singapore time. No sudden rise makes up most of it.${rise.missing ? ' There are no readings for part of that time.' : ''}${lastHours}`,
            facts: { baseline: round1(rise.from.v), slopePerHour: perHour, hours: round1(hours), riseFrom: sgtStamp(rise.from.t, newest.t), riseTo: newestAt }
        };
    }
    const until = Math.max(rise.to.t, Math.min(rise.to.t + gapOf(points), now)); // now can lie before it when the clock was set back
    const facts = { before: round1(rise.from.v), after: round1(rise.to.v), riseFrom: sgtStamp(rise.from.t, until), riseTo: sgtStamp(until, 0) };
    const between = `between ${facts.riseFrom} and ${facts.riseTo}`;
    const averages = (part) => { const [a, b] = levelsText(part.from.v, part.to.v); return `from about ${a} (average from ${at(part.from)}) to about ${b} (average from ${at(part.to)})`; };
    const rest = saidPct(rise.to.v) === saidPct(newest.v) ? high : saidPct(newest.v);
    if (rise.shape === 'unsure') {
        const hole = 'There are no readings for part of that time';
        const why = rise.why === 'mixed' ? 'Part of it came at once and part of it at other times.' : rise.why === 'uneven' ? 'It did not go up evenly.'
            : rise.missing ? `${hole}, so nobody can tell how fast it went up.` : 'These averages do not show whether it went up at once or bit by bit.';
        const also = rise.missing && ['mixed', 'uneven'].includes(rise.why) ? ` ${hole}.` : '';
        return { title: `${name} went up from ${low} to ${high} ${between}`, text: `${name} went up from about ${low} to about ${high} ${between}, Singapore time. ${why}${also} ${newestText(rest)}${lastHours}`, facts };
    }
    if (rise.shape === 'jumps') {
        return {
            title: `${name} went up from about ${low} to ${high} in more than one jump`,
            text: `${name} went up from about ${low} to about ${high} ${between}, Singapore time, and most of it came in separate jumps. The biggest was ${averages(rise.biggest)}. ${newestText(rest)}${lastHours}`,
            facts
        };
    }
    return {
        title: `${name} went up suddenly from about ${low} to ${high}${rest === high ? '' : `, ${rest} at ${newestAt}`}`,
        text: `${name} went up ${averages(rise)}, Singapore time. ${newestText(rest)} This is a sudden rise, not a steady one.${lastHours}`,
        facts
    };
}

// The two ends of the time a level went up in, as they are saved on the incident (older ones say 09:48); null when they do
// not read like times
const RISE_TIME = /^\d\d?:\d\d(?: [ap]m)?(?: on \d{1,2} [A-Z][a-z]{2})?$/;
const riseSpan = ({ riseFrom, riseTo }) => (RISE_TIME.test(String(riseFrom)) && RISE_TIME.test(String(riseTo)) ? [riseFrom, riseTo] : null);

// The shape saved on a drift incident, for its help (advisor.js, playbooks.js): null when it was saved before the shape
// was kept, and then nothing may be said about how it rose
function shapeOf(incident) {
    let evidence = incident && incident.evidence;
    if (typeof evidence === 'string') { try { evidence = JSON.parse(evidence); } catch { evidence = null; } }
    return (evidence && evidence.shape) || null;
}

// Whether a rise of the disk needs somebody. The rise itself says nothing about that: a disk that grows 0.5 GB a day rises
// for months. { soon, text, calm, stale }:
// soon: the disk would be full within the days of this level (D, as in detectDisk) by the forecast of the Maintenance page or at
//   the speed of the newest 24 hours, or within 3 days at the speed of the newest 3. text says which of them
// calm: none of these at any hour of the last day, also with a margin and at the speed since the last clean up, so an open one closes.
//   Between soon and calm nothing opens and nothing closes, or a disk that wobbles around the limit opens one after the other.
//   It is never calm on a full disk, right after a start or a clean up (newestOf), or without a new reading for 26 hours (stale)
// text: the answer that the pages give while this incident is open, also when it is not soon. full: only its time, or came: what
//   the newest 24 hours brought, when only their speed is the reason and the pages do not go by it (a copy that is over)
// disk: what detectDisk reads. Without it the averages themselves are read, on a disk of 100 %
const MARGIN = 1.25;
const CALM_HOURS = 24;
const FULL_SHARE = 0.99;
function diskRise({ disk, series, now, sensitivity }) {
    const nowMs = toMs(now), limit = D[sens(sensitivity)], total = Number(disk && disk.totalGb);
    const used = total > 0 ? clean(disk.points || []).filter((p) => !(p.t > nowMs)) : [];
    const [points, size] = used.length ? [used, total] : [clean(series || []), 100];
    const last = points[points.length - 1];
    if (!last) return { soon: false, calm: false, none: true };
    const card = atNow(diskOutlook(points, size, nowMs), nowMs);
    if (card.stale) return { soon: false, calm: false, stale: true };
    const full = (gain, hours) => (gain > 0 ? (Math.max(0, size - last.v) / gain) * (hours / 24) : Infinity); // days
    // a disk that is cleaned as a habit is not soon full by the speed of one day while it is no fuller than at its usual clean up
    const habit = card.cleanedAt > 0 && last.v <= card.cleanedAt + size / 100;
    const newest = newestOf(points), hours = Math.min(24, (last.t - points[0].t) / HOUR), day = full(newest.gb, hours), soon = !habit && full(newest.sure, hours) <= limit, now3 = full(newest.gbNow, NOW_HOURS);
    const forecastDays = card.state === 'filling' || card.state === 'far' ? card.days : Infinity;
    // the speeds at each hour of the last day, since the clean up before it, so freed space does not hide what goes on
    const paces = points.flatMap((p, i) => (p.t > last.t - CALM_HOURS * HOUR ? [newestOf(points.slice(0, i + 1), size / 100)] : []));
    const lately = paces.some((p) => p.known && (full(p.gbNow, NOW_HOURS) <= MARGIN * NOW_DAYS || (!habit && full(p.gb, p.hours) <= MARGIN * limit)));
    // and the forecast at every third hour of that day, with the space that is free now: one hour can leave out a jump that another one counts
    const wasSoon = () => points.some((p, i) => p.t > last.t - CALM_HOURS * HOUR && Math.floor(p.t / HOUR) % 3 === 0 && full(diskOutlook(points.slice(0, i + 1), size, p.t + HOUR).gbPerDay, 24) <= MARGIN * limit);
    const inTime = (days) => timeWords(days * 24).text, { left } = card; // the words of every page
    const bySpeed = (hours, time) => ` At the speed of the newest ${hoursText(hours)} of these readings the disk would be full in ${time}.`;
    const text = !left ? '' : left.kind === 'now' ? bySpeed(card.lately.hours, left.text)
        : left.kind === 'before' ? ` At the speed before the break in the readings the disk would be full in ${left.text}.`
            : left.rise ? `${bySpeed(24, left.rise.text)} The disk forecast goes by whole days, so it can still give a later date.`
                : `${card.newestGb > 0 && !card.newestOn ? ' The newest 3 hours of these readings brought little more.' : ''} The disk forecast said then that the disk ${left.kind === 'none' ? 'is not growing' : left.kind === 'days' ? `may be full in ${left.text}` : 'may be full by now'}.`;
    const no = { soon: false, text, calm: paces[paces.length - 1].known && !lately && (habit || !card.lately) && last.v < FULL_SHARE * size && forecastDays > MARGIN * limit && !wasSoon() };
    // from before the PC was off ('before'): nothing opens for it before a new hour says that it goes on, and nothing closes either
    if (card.state !== 'learning') {
        const far = !left.rise && (left.kind === 'none' || (left.kind === 'days' && card.days > D[5]));
        return left.kind === 'now' || soon || forecastDays <= limit ? { soon: true, text, ...(far ? { came: `${Math.round(newest.gb) || 'less than 1'} ${used.length ? 'GB' : '%'}` } : { full: (left.rise || left).text }) } : no;
    }
    if (soon) return { soon: true, text: bySpeed(hours, inTime(day)) };
    return now3 <= NOW_DAYS ? { soon: true, text: bySpeed(NOW_HOURS, inTime(now3)) } : no;
}

// series: evenly spaced means (memory: 10-minute means over 24 h; disk: hourly % over 7 days). CUSUM against the
// mean of the first third; fires when the cumulative rise passes H sigmas, the fitted slope is up and the level
// is over the floor. A sudden rise fires too, so riseOf decides what the incident says. A rise of the disk also has to
// need somebody (diskRise). While that is not over, an open incident stays (still), also when the sum falls under its limit for
// an hour, and says is how it is told then. Without a new reading it is held, as in detectDisk
function detectDrift({ series, metric, now, sensitivity, disk }) {
    const points = clean(series || []);
    const need = metric === 'disk' ? diskRise({ disk, series: points, now, sensitivity }) : { soon: true };
    // how an open rise of the disk is told while the averages do not show it: the time of the pages, and after a long break that they are too few
    const few = !points.length || points.length < MIN_DRIFT_POINTS || points[points.length - 1].t - points[0].t < DAY;
    const told = () => ({ 'drift:rising:disk': !points.length || !need.text || (need.soon && !need.full && !need.came) ? undefined : { value: round1(points[points.length - 1].v),
        title: need.full ? `Disk may be full in ${need.full}` : need.came ? `Disk use went up by ${need.came} in 24 hours` : 'Disk use went up before a break in the readings',
        explanation: `${few ? 'The averages since the break in the readings are too few to show whether the rise goes on.' : 'The averages of disk use show no clear rise any more.'} The newest one is ${saidPct(points[points.length - 1].v)}.${need.text}` } });
    // the first hours after a long time with the PC off: an open rise of the disk is only closed by what these hours show
    const early = metric === 'disk' && !need.calm && !need.none ? { held: ['drift:rising:disk'], says: told() } : {};
    if (!points.length) return { ...noData(`No ${label(metric)} averages yet`), ...early };
    if (points.length < MIN_DRIFT_POINTS) return { ...learning(`Needs ${MIN_DRIFT_POINTS} averages to see a trend (has ${points.length})`), ...early };
    const values = points.map((p) => p.v);
    const third = values.slice(0, Math.max(2, Math.floor(values.length / 3)));
    const mu0 = mean(third);
    const sigma = Math.max(SIGMA_FLOOR, stdDev(third));
    const k = 0.5 * sigma;
    const h = H[sens(sensitivity)] * sigma;
    let s = 0;
    let runStart = 0;
    for (let i = 0; i < values.length; i++) {
        s = Math.max(0, s + values[i] - mu0 - k);
        if (s === 0) runStart = i + 1;
    }
    const start = Math.min(runStart, points.length - 1);
    const run = points.slice(start);
    const fit = forecast.linearTrend(run.length >= 3 ? run : points);
    const slopePerHour = fit ? fit.slope * HOUR : 0;
    const last = values[values.length - 1];
    const floor = DRIFT_FLOORS[metric] === undefined ? 70 : DRIFT_FLOORS[metric];
    const stays = (says) => ({ state: 'ok', still: ['drift:rising:disk'], says });
    // averages of less than a day are too short for this sum to show a slow rise
    if (s <= h || slopePerHour <= 0 || last < floor) {
        return metric === 'disk' && (need.soon || (!need.calm && few)) ? stays(told()) : null;
    }
    if (!need.soon && need.calm) return null;
    if (need.stale) return { ...noData('No disk sample for more than a day'), held: ['drift:rising:disk'] };
    const rise = riseOf(points, start);
    const said = riseText(metric, rise, { points, start, now: toMs(now) });
    const found = anomaly('drift', 'rising', metric, 'warn', said.title, said.text + (need.text || ''), {
        metric, value: round1(last), shape: rise.shape, ...said.facts,
        cusum: round1(s), limit: round1(h), unit: '%', ...(metric === 'disk' ? {} : { usual: round1(mu0), sigmas: round1(s / sigma) }), points: thin(points)
    });
    return need.soon ? found : stays({ 'drift:rising:disk': found });
}

// What the disk text says about the growth: the last week against the days before it, the jumps that count as growth, and
// what is no part of it (forecast.diskForecast)
function diskGrowthText(fit) {
    const day = (iso) => sgtStamp(Date.parse(iso), 0).split(' on ')[1];
    const faster = fit.faster ? ` In the days before it was ${fit.faster.before > 0 ? `${fit.faster.before} GB per day` : 'not growing'}.` : '';
    const left = fit.leftOut.map((e) => (e.gb > 0 ? `a single jump of ${Math.round(e.gb)} GB on ${day(e.at)}` : `${Math.round(-e.gb)} GB freed on ${day(e.at)}`))
        .concat(fit.files.map((e) => `${Math.round(e.gb)} GB that came on ${day(e.at)} and went on ${day(e.goneAt)}`));
    const jumps = fit.jumps.slice(-3).map((e) => `${Math.round(e.gb)} GB on ${day(e.at)}`);
    return faster + (jumps.length ? ` Big jumps are counted as growth: ${jumps.join(', ')}.` : '') + (left.length ? ` Left out of this: ${left.join(', ')}.` : '');
}

const diskRange = ({ range }) => (!range ? '' : range.startsWith('not') ? ` (${range})` : ` (rough range ${range})`);

// points: 30 days of hourly used GB; percent: disk_percent now. The time until full is the one of every page
// (predict.leftOf), trusted once there are readings on forecast.DISK_READY_DAYS days (6; a day was enough before 16 Dec
// 2026); the percent rules need no history. readAt: when percent was read. When the newest
// reading is too old for the pages that show a full date (forecast.ageOf, 26 hours), nothing is known about the disk now,
// however full it was then. An open incident is held, or it would be closed as if the disk had recovered.
// rising: "Slow creep" of the disk is open, so the pages go by the speed of the newest 24 hours when that is sooner
function detectDisk({ points, totalGb, percent, readAt, sensitivity, now, rising = false }) {
    const nowMs = toMs(now);
    const list = clean(points || []).filter((p) => !(p.t > nowMs)); // none from a time still to come (the clock was ahead)
    const total = Number(totalGb) > 0 ? Number(totalGb) : null;
    const last = list.length ? list[list.length - 1] : null;
    const unknown = (note) => ({ ...noData(note), held: ['disk:'] });
    const newest = last ? last.t : toMs(readAt);
    if (Number.isFinite(nowMs) && Number.isFinite(newest) && forecast.ageOf({ measuredAt: new Date(newest).toISOString() }, nowMs).stale) return unknown('No disk sample for more than a day');
    const given = percent === null || percent === undefined || percent === '' ? NaN : Number(percent);
    const percentNow = Number.isFinite(given) ? given : last && total ? (last.v / total) * 100 : null;
    if (percentNow === null) return last ? unknown('The newest disk sample has no value') : noData('No disk samples yet');
    const fit = list.length >= 2 && total ? forecast.diskForecast(list, total) : null;
    const ready = forecast.diskReady(fit);
    const usedGb = last ? last.v : total ? (percentNow / 100) * total : null;
    const usedText = usedGb !== null && total ? ` (${Math.round(usedGb)} of ${Math.round(total)} GB)` : '';
    const answer = ready ? atNow(diskOutlook(list, total, nowMs), Number.isFinite(nowMs) ? nowMs : last.t) : null;
    const left = answer && (rising ? risen(answer) : answer).left, fast = Boolean(left && ['now', 'before', 'rise'].includes(left.kind));
    const growth = !ready ? ''
        : fast ? ` It would be full in ${left.text} ${left.basis}.`
            : fit.daysUntilFull !== null ? ` At the current growth of ${fit.gbPerDay} GB per day it will be full in ${left.text}${diskRange(left)}.${diskGrowthText(fit)}`
            : ` Disk use has not been growing over the last ${Math.round(fit.spanDays)} days.${diskGrowthText(fit)}`;
    const came = left && left.came && !answer.lately.told ? ` ${left.came}. That is not counted yet.` : ''; // a copy that is over
    const evidence = {
        metric: 'disk', value: usedGb === null ? null : round1(usedGb), unit: 'GB', percent: round1(percentNow), totalGb: total,
        gbPerDay: ready ? fit.gbPerDay : null, daysUntilFull: ready ? fit.daysUntilFull : null, fullIn: left && left.basis ? left.text : null, spanDays: fit ? (ready ? fit.rateDays : fit.spanDays) : 0,
        points: thin(list)
    };
    if (percentNow >= 90) {
        return anomaly('disk', 'full', null, percentNow >= 95 ? 'critical' : 'warn', `Disk ${pct(percentNow)} full`,
            `The disk is ${pct(percentNow)} full${usedText}.${growth}${came}`, evidence);
    }
    if (!ready) {
        const span = list.length >= 2 ? round1((last.t - list[0].t) / (24 * HOUR)) : 0;
        const days = fit && span >= forecast.DISK_READY_DAYS ? fit.recordedDays : span; // enough time, but readings on too few days
        return learning(`Needs ${forecast.DISK_READY_DAYS} days of disk samples to forecast (has ${days} ${days === 1 ? 'day' : 'days'})`);
    }
    if (fit.daysUntilFull !== null && fit.daysUntilFull <= D[sens(sensitivity)]) {
        return anomaly('disk', 'filling', null, 'warn',
            `Disk full in ${left.text} at ${left.gbPerDay} GB per day`,
            fast ? `The disk is ${pct(percentNow)} full now${usedText}. It would be full in ${left.text} ${left.basis}, which is about ${left.gbPerDay} GB per day. Over the last ${daysText(fit.rateDays)} it was ${fit.gbPerDay} GB per day.${diskGrowthText(fit)}`
                : `Disk use grew by about ${fit.gbPerDay} GB per day over the last ${daysText(fit.rateDays)}.${diskGrowthText(fit)} It is ${pct(percentNow)} full now${usedText}, so at that rate it will be full in ${left.text}${diskRange(left)}.${came}`,
            evidence);
    }
    return null;
}

// The health rounds, oldest first, each marked as a wake round or not. A wake round is the first round the list has,
// or one that comes after a gap of several missed rounds: the server just started or the PC just woke up, and its
// first database answer and mail login are often slow or fail once. A follow-up is a database reading on its own
// that the recorder takes a minute after a slow answer. The gap is measured between full rounds, and a follow-up
// shares the mark of the round before it: the database may still be warming up a minute after a wake round. With a
// health interval shorter than the default, the full rounds of the first WARM_UP_MS after a wake round get its mark too.
const wakeGapMs = (everySeconds) => Math.max(WAKE_GAP_MS, 3 * (Number(everySeconds) > 0 ? Number(everySeconds) : 0) * 1000);
function markRounds(runs, everySeconds) {
    const gap = wakeGapMs(everySeconds);
    let round = null;
    let wokeAt = 0;
    return (runs || [])
        .map((run) => ({ at: toMs(run.at), results: Array.isArray(run.results) ? run.results : [], followUp: run.followUp === true }))
        .filter((run) => Number.isFinite(run.at))
        .sort((a, b) => a.at - b.at)
        .map((run) => {
            if (run.followUp) return { ...run, wake: round ? round.wake : true };
            const woke = !round || run.at - round.at > gap;
            if (woke) wokeAt = run.at;
            round = { ...run, wake: woke || run.at - wokeAt < WARM_UP_MS };
            return round;
        });
}

// The newest entries that are all bad, newest first. A good entry ends the streak, also one from a wake round. With
// afterWake a bad entry from a wake round, or from a follow-up to one, stays in the streak (so an open incident
// stays open) but is not counted.
function streakOf(history, bad, afterWake) {
    const all = [];
    for (let i = history.length - 1; i >= 0 && bad(history[i]); i--) all.push(history[i]);
    return { all, counted: afterWake ? all.filter((entry) => !entry.wake) : all };
}

// runs: health check runs, oldest first. A service is down when its last two results say so (one run alone is not
// enough; for the mail login a wake round is not one of the two). The database is also slow when its last two answers
// in a row, not counting a wake round, took 500 ms or more and were far above the newest regular rounds before them.
// before: the rounds before those in runs, also from before this start of the server. Only the slow rule reads them
function detectServices({ runs, before, now, sensitivity, quiet, everySeconds }) {
    const nowMs = toMs(now);
    const list = markRounds(runs, everySeconds);
    const out = [];
    const historyOf = (key, rounds = list) => rounds
        .map((run) => ({ at: run.at, wake: run.wake, followUp: run.followUp, result: run.results.find((r) => r && r.key === key) }))
        .filter((entry) => entry.result);
    for (const key of Object.keys(SERVICES)) {
        if (key === 'kiosk' && quiet) continue;
        // a follow-up only times the database again, so the down rule keeps reading the full rounds
        const history = historyOf(key).filter((entry) => !entry.followUp);
        const failed = streakOf(history, (entry) => entry.result.status === 'down', SERVICES[key].afterWake === true);
        if (failed.counted.length < 2) continue;
        const n = failed.all.length;
        const since = failed.all[n - 1].at;
        const latest = history[history.length - 1].result;
        const summary = cut(String(latest.summary || ''), 140);
        const service = SERVICES[key];
        // an account that is gone or that cannot be used: no login failed and no mail server was out of reach
        const mail = key === 'email' ? mailAccount.ofRow(latest) : null, account = mail && mailAccount.FILE_FAULTS.includes(mail.code) ? mail.words : null;
        // A database check that got no answer in time (checks.js marks it) proves no more than that: the database may be
        // running and too slow. With one of those in the row the words hold for both, and say neither down nor reach.
        const late = key === 'database' ? failed.all.filter((entry) => entry.result.detail && entry.result.detail.noAnswer === true).length : 0;
        const found = late
            ? `The health check got no answer from ${service.what} in the last ${n} runs, since ${sgtTime(since)} Singapore time: ${late === n ? 'each time' : `in ${late} of them`} no answer came in time${late === n ? '' : ', in the others the connection failed'}.`
            : `${account ? 'The mail check failed' : `The health check could not reach ${service.what}`} in the last ${n} runs, since ${sgtTime(since)} Singapore time.`;
        out.push(anomaly('services', 'down', key, service.severity, account || `${late ? 'Database not answering' : service.title} (${n} checks in a row)`,
            `${found}${summary ? ` Last message: ${summary}` : ''}`,
            { metric: key, status: 'down', runs: n, since: new Date(since).toISOString(), summary, ...(late ? { noAnswer: late } : {}), ...(service.afterWake === true ? { rule: 2 } : {}) }));
    }
    // A check that found the database down has no answer time, so it is left out here; while the newest check says
    // down, the down rule above speaks for the database
    const past = markRounds(before, everySeconds).filter((run) => !list.length || run.at < list[0].at);
    const database = historyOf('database', [...past, ...list]);
    const latency = database
        .filter((entry) => entry.result.status !== 'down' && entry.result.latencyMs !== null && Number.isFinite(Number(entry.result.latencyMs)))
        .map((entry) => ({ t: entry.at, v: Number(entry.result.latencyMs), wake: entry.wake, followUp: entry.followUp }));
    const newestDown = database.length > 0 && database[database.length - 1].result.status === 'down';
    const slow = streakOf(latency, (p) => p.v >= LATENCY_FLOOR_MS, true);
    if (!newestDown && slow.counted.length >= 2 && slow.all[0].t >= nowMs - DAY) {
        // usual: the regular rounds before the slow answers began
        const usual = latency.slice(0, latency.length - slow.all.length).filter((p) => !p.wake && !p.followUp).slice(-USUAL_ROUNDS).map((p) => p.v);
        const limit = K[sens(sensitivity)];
        const stats = robustZ(slow.all[0].v, usual);
        if (usual.length >= MIN_LATENCY_HISTORY && slow.counted.slice(0, 2).every((p) => robustZ(p.v, usual).z >= limit)) {
            const [latest, before] = slow.all;
            const n = slow.all.length;
            const since = slow.all[n - 1].t;
            out.push(anomaly('services', 'slow', 'database', 'warn',
                `Database slow: ${Math.round(latest.v)} ms, usually ${Math.round(stats.median)} ms`,
                `The last ${n} database checks in a row were slow, since ${sgtStamp(since, nowMs)} Singapore time: the latest took ${Math.round(latest.v)} ms and the one before it ${Math.round(before.v)} ms. Before that the checks usually took ${Math.round(stats.median)} ms ${spreadText(stats, 'ms')}.`,
                {
                    metric: 'database_latency', value: round1(latest.v), baseline: round1(stats.median), spread: round1(stats.mad),
                    z: round1(stats.z), unit: 'ms', runs: n, since: new Date(since).toISOString(), points: thin(latency.filter((p) => p.t >= nowMs - DAY)),
                    // rule 2: the first check after a wake-up is not counted; the incident file's investigation keeps older incidents apart
                    rule: 2
                }));
        }
    }
    return out;
}

// What the newest check still finds, also when that is not enough for an alarm: the first round after a start, a slow
// answer with nothing to compare it with, or a slow database that does not answer any more. An incident of one of these
// is not over, so it stays open and counts as seen. In quiet hours the kiosk server is meant to be off
function stillBad(rounds, quiet) {
    const newest = (key, fits = () => true) => rounds.flatMap((run) => run.results.filter((r) => r && r.key === key && fits(r))).pop();
    const down = (r) => !!r && r.status === 'down', timed = (r) => r.latencyMs !== null && r.latencyMs !== undefined && Number.isFinite(Number(r.latencyMs));
    const failing = Object.keys(SERVICES).filter((key) => !(key === 'kiosk' && quiet) && (down(newest(key)) || (key === 'email' && down(mailAccount.current())))); // a page can know it before the next round
    const last = newest('database', (r) => down(r) || timed(r));
    const slow = down(last) || (last && Number(last.latencyMs) >= LATENCY_FLOOR_MS);
    return [...failing.map((key) => `services:down:${key}`), ...(slow ? ['services:slow:database'] : [])];
}

const namedTablets = (devices) => (devices || []).filter((d) => d && typeof d.name === 'string' && d.name.trim() !== '');

// devices: [{ device_id, name, seconds_ago }] from the heartbeats. Only named tablets count; all of them silent
// (2 or more) is one critical incident, otherwise one warning per tablet. Nothing while the kiosk should be off.
// watchSeconds: how long the PC has been awake with the kiosk meant to be on and the database answering. A tablet
// only counts as offline once it has been quiet for the limit within that time, so a night in hibernation does not
// turn every tablet into "offline for 15 hours" the moment the PC wakes up. Unknown (null) means no such cap.
function detectTablets({ devices, now, sensitivity, quiet, watchSeconds }) {
    if (quiet) return [];
    const limitMinutes = M[sens(sensitivity)];
    const watched = watchSeconds === null || watchSeconds === undefined || !Number.isFinite(Number(watchSeconds)) ? Infinity : Number(watchSeconds);
    const named = namedTablets(devices);
    const offline = named.filter((d) => Number.isFinite(Number(d.seconds_ago)) && Math.min(Number(d.seconds_ago), watched) > limitMinutes * 60);
    if (!offline.length) return [];
    if (named.length >= 2 && offline.length === named.length) {
        const newest = Math.min(...offline.map((d) => Number(d.seconds_ago)));
        const names = offline.map((d) => d.name.trim());
        return [anomaly('tablets', 'all-offline', null, 'critical', `All ${named.length} named tablets offline`,
            `None of the ${named.length} named tablets (${listText(names)}) has reported for more than ${limitMinutes} minutes. The most recent report was ${durationText(newest)} ago.`,
            { metric: 'seconds_ago', value: round1(newest / 60), unit: 'min', limitMinutes, count: named.length, names })];
    }
    return offline.map((d) => {
        const seconds = Number(d.seconds_ago);
        const name = d.name.trim();
        // a name such as "Tablet 9" already says what it is
        const shown = /^tablet\b/i.test(name) ? cut(name, 36) : `Tablet ${cut(name, 30)}`;
        return anomaly('tablets', 'offline', d.device_id, 'warn', `${shown} offline for ${durationText(seconds)}`,
            `${/^tablet\b/i.test(name) ? name : `The tablet ${name}`} last reported ${durationText(seconds)} ago. A named tablet that is quiet for more than ${limitMinutes} minutes counts as offline at this sensitivity.`,
            { metric: 'seconds_ago', value: round1(seconds / 60), unit: 'min', limitMinutes, name, device_id: d.device_id });
    });
}

const processText = (name) => (name === 'kiosk' ? 'The kiosk server' : name === 'server' ? 'The admin server' : 'The server');

// events: warn/error lines of the last 24 h from both processes. Burst: errors in the last 5 minutes against the
// median 5-minute count. Novelty: a template first seen in the last 10 minutes (not in `known`, the 7 days before
// this window, and not earlier in it), once 24 h of log history exist.
function detectLogs({ events, now, sensitivity, known, historyHours }) {
    const nowMs = toMs(now);
    const s = sens(sensitivity);
    const list = (events || [])
        .map((e) => ({ ...e, t: toMs(e.at) }))
        .filter((e) => Number.isFinite(e.t) && e.t <= nowMs && (e.level === 'error' || e.level === 'warn'));
    const templates = new Set();
    for (const e of list) {
        e.template = templateOf(e.message);
        templates.add(e.template);
    }
    const lines = new Map(); // worked out once for each kind, because a flood of errors holds up to 50,000 entries
    const shown = (e) => {
        if (!lines.has(e.template)) lines.set(e.template, /[\r\n]/.test(String(e.message).trim()) ? templateOf(firstLine(e.message)) : e.template);
        return lines.get(e.template);
    };
    const anomalies = [];
    const history = Number(historyHours);
    const hours = Number.isFinite(history) && history > 0 ? Math.min(24, history) : 24;
    const bucketCount = Math.max(1, Math.ceil(hours * (HOUR / LOG_BUCKET_MS)));
    const counts = new Array(bucketCount).fill(0); // index 0 = the last 5 minutes
    const recentErrors = [];
    for (const e of list) {
        if (e.level !== 'error') continue;
        const i = Math.floor((nowMs - e.t) / LOG_BUCKET_MS);
        if (i < 0 || i >= bucketCount) continue;
        counts[i]++;
        if (i === 0) recentErrors.push(e);
    }
    const others = counts.slice(1);
    const typical = others.length ? median(others) : 0;
    if (counts[0] >= B[s] && counts[0] >= 3 * typical) {
        const byTemplate = new Map();
        const kinds = kindsOf(recentErrors);
        for (const { line, count } of kinds) byTemplate.set(line, (byTemplate.get(line) || 0) + count); // one text can stand for two parts
        const top = [...byTemplate.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2);
        const points = counts.map((v, i) => ({ t: nowMs - (i + 1) * LOG_BUCKET_MS, v })).reverse();
        const span = hours < 1 ? 'so far' : hours < 1.5 ? 'of the last hour' : `of the last ${Math.round(hours)} hours`;
        anomalies.push(anomaly('logs', 'burst', null, counts[0] >= 3 * B[s] ? 'critical' : 'warn',
            `${counts[0]} server errors in 5 minutes`,
            `The servers logged ${counts[0]} errors in the last 5 minutes; a normal 5-minute slice ${span} has ${typical}. Most common: ${top.map(([template, n]) => `"${cut(template, 80)}" (${n})`).join(', ')}.`,
            {
                metric: 'errors', value: counts[0], baseline: typical, unit: 'errors', windowSeconds: LOG_BUCKET_MS / 1000,
                top: kinds.slice(0, 5).map(({ line, count, part }) => ({ template: line, count, part })), points: thin(points)
            }));
    }
    let note = null;
    if (!(Number.isFinite(history) && history >= 24)) {
        note = `Learning the usual log messages: needs 24 hours of log history (has ${round1(Number.isFinite(history) ? history : 0)} h)`;
    } else {
        const seen = new Set(known || []);
        const since = nowMs - NOVELTY_WINDOW_MS;
        for (const e of list) if (e.t <= since) seen.add(e.template);
        const fresh = new Map();
        for (const e of list) {
            if (e.t <= since || seen.has(e.template)) continue;
            const f = fresh.get(e.template) || { template: shown(e), level: e.level, process: e.process, count: 0, first: e.t };
            f.count++;
            if (e.level === 'error') f.level = 'error';
            fresh.set(e.template, f);
        }
        for (const [template, f] of fresh) {
            const kind = f.level === 'error' ? 'error' : 'warning';
            anomalies.push(anomaly('logs', 'new', templateHash(template), 'info', `New ${kind}: ${cut(f.template, 60)}`,
                `${processText(f.process)} logged a kind of ${kind} not seen in the last 7 days: "${f.template}". It appeared ${times(f.count)} in the last 10 minutes.`,
                { metric: 'template', value: f.count, template: f.template, level: f.level, process: f.process || null, firstSeen: new Date(f.first).toISOString() }));
        }
    }
    return { anomalies, templates, learning: note !== null, note };
}

// 'ok' when any metric was fully checked, else 'learning' when any is learning, else 'no-data'. fault: how the fingerprints
// of this detector begin ('spike:high:'). unread: the metrics this check could not judge, so it says nothing about their incidents
function combine(results, fault) {
    const anomalies = results.map((r) => r.result).filter(isAnomaly);
    const states = results.map((r) => (isAnomaly(r.result) || r.result === null ? 'ok' : r.result.state));
    const state = states.includes('ok') ? 'ok' : states.includes('learning') ? 'learning' : 'no-data';
    const pending = results.find((r) => r.result && !isAnomaly(r.result) && r.result.state === state);
    const unread = fault ? results.filter((r) => r.result && !isAnomaly(r.result)).map((r) => fault + r.metric) : null;
    const [held, still] = ['held', 'still'].map((key) => results.flatMap((r) => (r.result && r.result[key]) || []));
    const says = Object.assign({}, ...results.map((r) => r.result && r.result.says));
    return { anomalies, unread, held, still, says, state, note: state === 'ok' || !pending ? null : `${label(pending.metric)}: ${pending.result.note}` };
}

// Does a CPU, memory or GPU level need somebody? 82 % after 81.6 % does not, however still the memory usually is, and neither
// does what this hour usually reaches. From FULL on only the usual level that the alarm names counts, so no alarm is lost there
const matters = (value, usual, reached, room = ROOM) => {
    const most = Math.max(usual, reached);
    return value - most >= room * (100 - most) || (value >= FULL && usual < FULL);
};

// The level that this hour of the day usually reaches: on a third of the earlier days (3 or more), or on 3 earlier days of this
// weekday. A fault of some days is less than that, so the same fault is found again a week later. Of each day the highest mean
// over windowMs counts. A job that ends every day at 10:00 is still in the window at 10:02, so that window may begin in the hour
// before on the other days as well. series: samples of this hour and of the minutes before it. before: only days before the day
// of that moment count
function hourLevel(series, windowMs, now, { before = now, weekdayOnly = false } = {}) {
    const days = new Map(), start = now - (now % HOUR), begin = Math.min(start, now - windowMs);
    const ago = (t) => Math.floor((start + HOUR - 1 - t) / DAY);
    let from = 0, sum = 0;
    const list = clean(series || []).filter((p) => ago(p.t) > 0 && p.t >= begin - ago(p.t) * DAY && sgtDayKey(p.t) < sgtDayKey(before));
    list.forEach((p, i) => {
        sum += p.v;
        while (list[from].t <= p.t - windowMs) sum -= list[from++].v;
        const day = ago(p.t);
        if (!days.has(day)) days.set(day, { day, first: p.t, top: -Infinity });
        const one = days.get(day);
        if (p.t - one.first >= 0.7 * windowMs) one.top = Math.max(one.top, sum / (i - from + 1));
    });
    const tops = [...days.values()].filter((one) => Number.isFinite(one.top)).sort((a, b) => b.top - a.top);
    const reached = (some, n) => (some.length < n ? -Infinity : some[n - 1].top);
    const weekday = reached(tops.filter((one) => one.day % 7 === 0), MIN_BASELINE_DAYS);
    return weekdayOnly ? weekday : Math.max(weekday, reached(tops, Math.max(MIN_BASELINE_DAYS, Math.ceil(tops.length / 3))));
}

// the samples of this hour on earlier days, with the minutes before it for a window that can begin there
const hoursOf = (data, metric) => ['leadSeries', 'hourSeries'].flatMap((key) => (Array.isArray((data[key] || {})[metric]) ? data[key][metric] : []));

// what the detectors of a CPU, memory or GPU level found, or null when it needs nobody. Only the window of a
// spike can begin in the hour before. A rise of the disk has its own rule (diskRise)
function weigh(result, data, now, sensitivity) {
    if (!isAnomaly(result) || result.evidence.usual === undefined) return result;
    result.evidence.sensitivity = sensitivity;
    const { metric, value, usual, windowSeconds = 600, baselineKind } = result.evidence, hours = result.detector === 'spike' ? hoursOf(data, metric) : (data.hourSeries || {})[metric];
    return matters(value, usual, baselineKind === 'climb' ? usual : hourLevel(hours, windowSeconds * 1000, now, { weekdayOnly: baselineKind === 'weekday' })) ? result : null;
}

// The level that was usual when the incident opened. One from before that level was saved has only the numbers of its words
const usualOf = (evidence) => (evidence ? [evidence.usual, evidence.baseline, evidence.before].find(Number.isFinite) : undefined);

// After half a day a fault is a part of its own readings, so a later find names the fault as the usual level. The incident goes on
// with the level from its opening then: in its title, in its text and in its numbers. A climb goes on as a climb, with the day of
// that level. A rise in memory within a day names its own two levels
function asOpened({ evidence: old }, found) {
    const was = usualOf(old), { metric, value, usual, windowSeconds, z } = found.evidence || {};
    if (was === undefined || !Number.isFinite(usual) || usual <= was) return found;
    if (!Number.isFinite(z)) return { ...found, evidence: { ...found.evidence, usual: was } };
    const { spread = 0, baselineKind, since } = old, climb = baselineKind === 'climb', far = round1(Math.max(old.z || 0, (value - was) / (spread || 1)));
    return {
        ...found,
        severity: climb && value < FULL ? 'warn' : found.severity,
        title: `${label(metric)} at ${pct(value)}, ${climb ? `up from about ${pct(was)} on ${since}` : `far above the usual ${pct(was)}`}`,
        explanation: `${label(metric)} use averaged ${pct(value)} over the last ${minutesText(windowSeconds)}. ${climb ? `It was about ${pct(was)} on ${since} and has climbed since.`
            : `When this incident opened, the usual level was ${pct(was)} ${spreadText({ mad: spread, z: far })}.`}`,
        evidence: { ...found.evidence, baseline: was, spread, z: far, usual: was, baselineKind, since, sinceOpening: true }
    };
}

// An open incident about such a level stays while it still matters against the usual one from when it opened, because after
// half a day a fault looks usual. It is over at half of the rise that opens one. What this hour reached on days before the opening
// is usual too. When the detector was made less sensitive since, the rise has to be far enough for that as well. Without any
// reading nobody knows; when only this one is gone (a graphics card that was taken out), nothing keeps the incident
function stillHigh(open, data, now, intervalSeconds, config) {
    const still = [], held = [], windowMs = Math.max(300, 3 * intervalSeconds) * 1000;
    const recent = (metric) => { const list = (data.samples || {})[metric]; return clean(Array.isArray(list) ? list : []).filter((p) => p.t >= now - windowMs && p.t <= now); };
    const awake = Object.keys(FLOORS).some((metric) => recent(metric).length);
    for (const { fingerprint, evidence, opened_at: openedAt } of open || []) {
        const [detector, , metric] = String(fingerprint).split(':'), was = usualOf(evidence), level = sens((config[detector] || {}).sensitivity);
        if (!FLOORS[metric] || was === undefined) continue;
        const list = recent(metric), value = list.length ? mean(list.map((p) => p.v)) : null;
        const enough = !(level < evidence.sensitivity) || (Number.isFinite(evidence.sigmas) ? evidence.sigmas >= H[level] : (value - was) / (evidence.spread || 1) >= K[level]);
        if (value === null) { if (!awake) held.push(fingerprint); }
        else if (enough && value >= FLOORS[metric] && matters(value, was, evidence.baselineKind === 'climb' ? was : hourLevel(hoursOf(data, metric), windowMs, now, { before: toMs(openedAt) }), ROOM / 2)) still.push(fingerprint);
    }
    return { still, held };
}

// input: see the Interfaces section of the design (now, intervalSeconds, samples, hourSeries, driftSeries, disk,
// health, tablets, logs, quiet); settings.detectors[key] = { enabled, sensitivity }. Never throws: a detector that
// crashes gets state 'error' and its message in notes.
function runAll(input, settings) {
    const data = input || {};
    const now = Number.isFinite(toMs(data.now)) ? toMs(data.now) : Date.now();
    const config = (settings && settings.detectors) || {};
    const intervalSeconds = Number(data.intervalSeconds) || Number(settings && settings.intervalSeconds) || 60;
    const quiet = data.quiet === true;
    // awakeSeconds: time since the server started or the PC woke up (null when unknown)
    const awake = data.awakeSeconds === null || data.awakeSeconds === undefined ? NaN : Number(data.awakeSeconds);
    const settling = Number.isFinite(awake) && awake < SETTLE_SECONDS;
    const settleNote = `The PC started or woke up ${Math.max(0, Math.round(awake / 60))} min ago; hardware readings are left to settle for ${SETTLE_SECONDS / 60} minutes`;
    const anomalies = [];
    const states = {};
    const notes = {};
    const held = [];   // fingerprint prefixes nothing looked at in this check: their open incidents stay as they are
    const closed = []; // prefixes of detectors that are switched off: their open incidents are closed
    const still = [];  // fingerprints the newest check still finds: their open incidents stay open and count as seen
    const unread = []; // prefixes this check did not judge and does not keep open either: nothing says that their fault is gone
    const calm = [];   // fingerprints of a rise that needs nobody at the speed of now: an open incident closes with that reason
    const says = {};   // how an open incident is told while it only stays (still): fingerprint -> { title, explanation, evidence }
    const metrics = (group, keys, detect, sensitivity, fault) => combine(keys.map((metric) => ({
        metric, result: weigh(detect({ series: (group || {})[metric], metric, now, sensitivity, intervalSeconds, disk: data.disk }), data, now, sensitivity)
    })), fault);
    const runners = {
        spike: (sensitivity) => (settling
            ? { anomalies: [], state: 'muted', note: settleNote, held: ['spike:'] }
            : metrics(data.samples, ['cpu', 'memory', 'gpu'], detectSpike, sensitivity, 'spike:high:')),
        timeOfDay: (sensitivity) => (settling
            ? { anomalies: [], state: 'muted', note: settleNote, held: ['timeOfDay:'] }
            : metrics(data.hourSeries, ['cpu', 'memory', 'gpu'], detectTimeOfDay, sensitivity, 'timeOfDay:unusual:')),
        drift: (sensitivity) => {
            const need = diskRise({ disk: data.disk, series: (data.driftSeries || {}).disk, now, sensitivity });
            return { ...metrics(data.driftSeries, ['memory', 'disk'], detectDrift, sensitivity, 'drift:rising:'), calm: need.calm ? ['drift:rising:disk'] : null };
        },
        disk: (sensitivity) => {
            const rising = (data.open || []).some((incident) => incident.fingerprint === 'drift:rising:disk');
            const result = detectDisk({ ...(data.disk || {}), sensitivity, now, rising });
            return combine([{ metric: 'disk', result }]);
        },
        services: (sensitivity) => {
            const runs = (data.health && data.health.runs) || [];
            const everySeconds = data.health && data.health.everySeconds;
            // rounds from before the PC slept show only how it was then: their incidents stay open and do not count as seen
            const rounds = markRounds(runs, everySeconds), last = rounds[rounds.length - 1];
            const old = !last || toMs(now) - last.at > wakeGapMs(everySeconds);
            const found = old ? [] : detectServices({ runs, before: data.health && data.health.before, now, sensitivity, quiet, everySeconds });
            if (data.outage) found.unshift(data.outage); // the database comes and goes (engine.js)
            if (!old) still.push(...stillBad(rounds, quiet));
            // a follow-up reading holds the database only, so it is not a run
            const full = runs.filter((entry) => !(entry && entry.followUp === true)).length;
            if (!full || !last) return { anomalies: found, state: 'no-data', note: 'No health check runs yet', held: ['services:'] };
            if (old) return { anomalies: found, state: 'no-data', note: `The last health check ran at ${sgtTime(last.at)}`, held: ['services:'] };
            if (full < 2) return { anomalies: found, state: 'learning', note: 'Needs 2 health check runs (has 1)', held: ['services:'] };
            const kept = quiet ? ['services:down:kiosk'] : [];
            if (quiet && !found.length) return { anomalies: found, state: 'muted', note: 'Kiosk server check muted in quiet hours; database and mail still watched', held: kept };
            return { anomalies: found, state: 'ok', note: null, held: kept };
        },
        tablets: (sensitivity) => {
            const devices = (data.tablets && data.tablets.devices) || [];
            const found = detectTablets({ devices, now, sensitivity, quiet, watchSeconds: data.watchSeconds });
            if (quiet) return { anomalies: found, state: 'muted', note: 'Muted in quiet hours: the kiosk is meant to be off', held: ['tablets:'] };
            // right after a wake-up or the end of quiet hours no tablet can have been quiet long enough yet
            const watch = data.watchSeconds === null || data.watchSeconds === undefined ? NaN : Number(data.watchSeconds);
            if (Number.isFinite(watch) && watch <= M[sensitivity] * 60 && namedTablets(devices).length) {
                return { anomalies: found, state: 'ok', note: `Watching again for ${Math.max(0, Math.round(watch / 60))} min: a tablet counts as offline after ${M[sensitivity]} quiet minutes`, held: ['tablets:'] };
            }
            if (!namedTablets(devices).length) return { anomalies: found, state: 'no-data', note: 'No named tablets yet', unread: ['tablets:'] };
            return { anomalies: found, state: 'ok', note: null };
        },
        logs: (sensitivity) => {
            const logs = data.logs || {};
            const found = detectLogs({ events: logs.events, now, sensitivity, known: logs.known, historyHours: logs.historyHours });
            if (!(logs.events || []).length && !(Number(logs.historyHours) > 0)) return { anomalies: found.anomalies, state: 'no-data', note: 'No log history yet', unread: ['logs:'] };
            // without a day of history no message can be called new, so nothing is said about the incidents of new ones
            if (found.learning) return { anomalies: found.anomalies, state: 'learning', note: found.note, unread: ['logs:new:'] };
            return { anomalies: found.anomalies, state: 'ok', note: null };
        },
        // the visitor path check of the Maintenance page; required here so that file never needs this one
        path: (sensitivity) => {
            const runs = (data.health && data.health.runs) || [];
            const found = require('../maintenance/detector').detectPath({ path: data.path, health: runs, now, sensitivity });
            const list = found.findings.map((f) => anomaly('path', 'fault', f.step, f.severity, f.title, f.explanation, f.evidence));
            return { anomalies: list, state: found.state, note: found.note, held: found.held, still: found.still, unread: found.unread };
        }
    };
    for (const key of DETECTOR_KEYS) {
        const conf = config[key] || {};
        if (conf.enabled === false) {
            states[key] = 'off';
            notes[key] = 'Switched off';
            closed.push(`${key}:`);
            continue;
        }
        try {
            const result = runners[key](sens(conf.sensitivity));
            anomalies.push(...result.anomalies);
            states[key] = result.state;
            if (result.note) notes[key] = result.note;
            if (result.held) held.push(...result.held);
            if (result.still) still.push(...result.still);
            if (result.unread) unread.push(...result.unread);
            if (result.calm) calm.push(...result.calm);
            if (result.says) Object.assign(says, result.says);
        } catch (error) {
            states[key] = 'error';
            notes[key] = `Detector failed: ${error && error.message ? error.message : String(error)}`;
            held.push(`${key}:`);
        }
    }
    const high = stillHigh(data.open, data, now, intervalSeconds, config);
    return { anomalies, states, notes, held: held.concat(high.held), closed, still: still.concat(high.still), unread, calm, says };
}

// What each sensitivity level means for each detector, in numbers, for the settings drawer of the Incidents panel. Built
// from the tables above, so the page can never show other numbers than the detectors use. short: under each step of
// the 5-step bar; long: the same value in the sentence (short when missing); sentence: the chosen level in words, where
// {v} is that level's value.
function levels() {
    const steps = [1, 2, 3, 4, 5];
    const times = (table) => steps.map((s) => `${table[s]}×`);
    const floors = `CPU or GPU over ${FLOORS.cpu} %, memory over ${FLOORS.memory} %`;
    const { STREAK, SPAN } = require('../maintenance/detector');
    return {
        spike: { short: times(K), sentence: `Alarms when a reading is {v} its usual swing above normal, and a quarter of the way to 100 % or at ${FULL} % (${floors}).` },
        timeOfDay: { short: times(K), sentence: `Alarms when this hour is {v} its usual swing above the same hour on earlier days, and a quarter of the way to 100 % or at ${FULL} % (${floors}).` },
        drift: {
            short: times(H), long: steps.map((s) => `${H[s]}× its usual swing, added up over the averages (memory over ${DRIFT_FLOORS.memory} %, disk over ${DRIFT_FLOORS.disk} %). A rise of the memory only counts when it is a quarter of the way to 100 % or at ${FULL} %, and one of the disk while it could fill the disk within ${D[s]} days`),
            sentence: 'Alarms when memory or disk use stays above its usual level after a slow climb or a sudden rise: {v}.'
        },
        disk: { short: steps.map((s) => `${D[s]} d`), long: steps.map((s) => `${D[s]} days`), sentence: 'Alarms when the disk will be full within {v} at the current growth, and always at 90 % full.' },
        services: { short: times(K), sentence: `Down after 2 failed checks in a row at any level. Slow when 2 database checks in a row answer {v} its usual swing slower than normal and take at least ${LATENCY_FLOOR_MS} ms. The first check after the PC wakes up or the server starts is not counted for the slow alarm or the mail login.` },
        tablets: { short: steps.map((s) => `${M[s]} min`), long: steps.map((s) => `${M[s]} minutes`), sentence: 'Alarms when a named tablet has not reported for {v}.' },
        logs: { short: steps.map((s) => String(B[s])), long: steps.map((s) => `${B[s]} errors`), sentence: 'Alarms at {v} in 5 minutes (and 3 times the usual), and at any kind of error never seen before.' },
        path: {
            short: steps.map((s) => (STREAK[s] === 1 ? '1 check' : SPAN[s] ? `${STREAK[s]} in ${SPAN[s] / 60} min` : `${STREAK[s]} in a row`)),
            long: steps.map((s) => (STREAK[s] === 1 ? 'once (the first failed check)' : SPAN[s]
                ? `${STREAK[s]} checks in a row over at least ${SPAN[s] === 60 ? '1 minute' : `${SPAN[s] / 60} minutes`}`
                : `${STREAK[s]} checks in a row, even when Check again runs the second one at once`)),
            sentence: 'Alarms when the start screen, the questions, saving feedback or saving a test sign off fails {v}. Mail is shown on the Maintenance page but never opens an incident.'
        }
    };
}

module.exports = {
    levels, K, H, D, M, B, FLOORS, DRIFT_FLOORS, SEVERITY_ORDER, DETECTOR_KEYS, SETTLE_SECONDS, LATENCY_FLOOR_MS, HOUR_DAYS, LEAD_MINUTES,
    median, mad, robustZ, windowMean, sgtHour, sgtWeekday, sgtDayKey, templateOf, templateHash, firstLine, thin, withoutNames, namedTablets, markRounds, hoursText, shapeOf, levelsText, riseSpan,
    asOpened, detectSpike, detectTimeOfDay, detectDrift, detectDisk, detectServices, detectTablets, detectLogs, runAll
};
// <Jun Kai end>
