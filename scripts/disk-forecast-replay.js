#!/usr/bin/env node
// Owner: Role 3, Jun Kai.
// Compares ways to say when the disk will be full. It makes up disks whose future is known (28 kinds: steady growth,
// growth that speeds up, clean ups, installs, logs that rotate, days without readings and so on), makes the forecast
// again on every day of each disk from only what was recorded by then, and compares it with the day the disk was really
// full. This is how the method of backend/features/hardware/diskTrend.js was chosen; docs/features/disk-forecast.md
// tells the story.
//   node scripts/disk-forecast-replay.js                      seed 1, 30 disks of each kind (about 20 seconds)
//   node scripts/disk-forecast-replay.js --seed=5001 --disks=100
// Made up numbers only: no database, no running server, nothing saved. A small fixed run of it is a unit test.
// <Jun Kai start>
const { diskForecast, dailyValues, stepsOf, events, tOf } = require('../backend/features/hardware/diskTrend');

const HOUR = 3600000;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-01-05T00:00:00Z'); // a Monday
const LENGTH = 120;     // days of one made up disk
const ASKED = 75;       // the forecast is made on the first 75 of them, so what comes later is known
const SOON = 14;        // a disk that is full within so many days needs a warning
const CALM = 28;        // a warning is false when the disk still had more days than this

const mean = (list) => (list.length ? list.reduce((s, x) => s + x, 0) / list.length : NaN);
const middle = (list) => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

// ---- the made up disks ----

// random numbers from a seed, so every run with the same seed is the same
function random(seed) {
    let a = seed >>> 0;
    const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    return {
        next, between: (lo, hi) => lo + (hi - lo) * next(), whole: (lo, hi) => Math.floor(lo + (hi - lo + 1) * next()), pick: (list) => list[Math.floor(next() * list.length)],
        spread: (lo, hi) => Math.exp(Math.log(lo) + (Math.log(hi) - Math.log(lo)) * next()), // small and large sizes equally often
        normal: () => Math.sqrt(-2 * Math.log(1 - next())) * Math.cos(2 * Math.PI * next())
    };
}

// Growth and events in % of the disk. grow(d): what day d adds; events: [day, change]; off(d): no readings that day;
// never: this kind does not fill the disk; small: starts nearly full
const KINDS = {
    steady: (r) => { const g = r.spread(0.2, 3); return { grow: () => g }; },
    'speeds up at once': (r) => { const a = r.spread(0.05, 0.6), b = Math.min(6, a * r.between(3, 30)), s = r.whole(9, 45); return { grow: (d) => (d < s ? a : b) }; },
    'speeds up slowly': (r) => { const a = r.spread(0.05, 0.4), w = r.between(7, 16); return { grow: (d) => Math.min(6, a * 2 ** (d / w)) }; },
    'clean up, then growth': (r) => { const a = r.spread(0.2, 2), b = Math.min(6, a * r.spread(0.7, 5)), s = r.whole(8, 40); return { grow: (d) => (d < s ? a : b), events: [[s, -r.between(8, 50)]] }; },
    'cleaned twice, still growing': (r) => { const g = r.spread(0.8, 4), s = r.whole(6, 18), t = s + r.whole(5, 14); return { grow: () => g, events: [[s, -r.between(8, 40)], [t, -r.between(8, 40)]] }; },
    'one jump': (r) => { const a = r.between(0, 0.12), s = r.whole(1, 40); return { grow: () => a, events: [[s, r.between(4, 20)]], never: true }; },
    'jump on a growing disk': (r) => { const a = r.spread(0.2, 2), s = r.whole(1, 40); return { grow: () => a, events: [[s, r.between(4, 20)]] }; },
    'grows only in jumps': (r) => { const every = r.between(2.5, 9), list = []; for (let d = 1; d < LENGTH; d++) if (r.next() < 1 / every) list.push([d, r.between(0.8, 5)]); return { grow: () => 0, events: list }; },
    'weekly big file': (r) => { const size = r.between(0.8, 5), first = r.whole(0, 6), list = []; for (let d = first; d < LENGTH; d += 7) list.push([d, size * r.between(0.9, 1.1)]); return { grow: () => 0.02, events: list }; },
    'logs that rotate': (r) => {
        const g = r.spread(0.3, 3), every = r.pick([3, 7, 7, 14]), net = r.pick([0, 0, 0.3, 0.6]), first = r.whole(1, every), list = [];
        for (let d = first; d < LENGTH; d += every) list.push([d, -g * every + net * every]);
        return { grow: () => g, events: list, never: !net };
    },
    'quiet weekends': (r) => { const g = r.spread(0.3, 4), off = r.next() < 0.5; return { grow: (d) => (d % 7 >= 5 ? 0 : g), off: (d) => off && d % 7 >= 5 }; },
    'days without readings': (r) => {
        const g = r.spread(0.2, 3), still = r.next() < 0.5, gone = new Set();
        for (let d = 2; d < LENGTH; d += r.whole(3, 9)) for (let k = r.whole(1, 5); k > 0; k--, d++) gone.add(d);
        return { grow: (d) => (still && gone.has(d) ? 0 : g), off: (d) => gone.has(d) };
    },
    shrinks: (r) => { const g = -r.spread(0.05, 0.8); return { grow: () => g, small: true }; },
    'does not grow': () => ({ grow: () => 0, small: true }),
    'nearly full': (r) => { const g = r.pick([0, 0.02, 0.1, 0.3, 0.6, 1]); return { grow: () => g, small: true }; },
    'growth that stops': (r) => { const g = r.spread(0.4, 3), s = r.whole(8, 35); return { grow: (d) => (d < s ? g : 0) }; },
    'one busy week': (r) => { const a = r.spread(0.05, 0.5), b = Math.min(5, a * r.between(4, 12)), s = r.whole(6, 40), n = r.whole(4, 8); return { grow: (d) => (d >= s && d < s + n ? b : a) }; },
    // these never fill, so every warning is a false one
    'one long copy (5 to 20 h)': (r) => { const a = r.between(0, 0.12), s = r.whole(1, 40), size = r.between(4, 20), parts = 6; return { grow: () => a, events: Array.from({ length: parts }, () => [s, size / parts]), never: true }; },
    'installs on two evenings': (r) => { const a = r.between(0, 0.12), s = r.whole(1, 40); return { grow: () => a, events: [[s, r.between(3, 12)], [s + 1, r.between(3, 12)]], never: true }; },
    'two installs, 4 to 25 days apart': (r) => { const a = r.between(0, 0.12), s = r.whole(1, 30); return { grow: () => a, events: [[s, r.between(3, 12)], [s + r.whole(4, 25), r.between(3, 12)]], never: true }; },
    'set up in the first 4 days': (r) => { const a = r.between(0, 0.12); return { grow: () => a, events: [[1, r.between(3, 12)], [2, r.between(3, 12)], [3, r.between(3, 12)]], never: true }; },
    'a file that comes and goes': (r) => { const a = r.between(0, 0.12), size = r.between(5, 20), stay = r.whole(1, 3), every = r.whole(8, 16), list = []; for (let d = r.whole(1, every); d < LENGTH; d += every) list.push([d, size], [d + stay, -size]); return { grow: () => a, events: list, never: true }; },
    'logs deleted every 11 to 15 days': (r) => { const g = r.spread(0.3, 3), every = r.whole(11, 15), list = []; for (let d = r.whole(1, every); d < LENGTH; d += every) list.push([d, -g * every]); return { grow: () => g, events: list, never: true }; },
    'logs deleted every week': (r) => { const g = r.spread(0.3, 3), list = []; for (let d = r.whole(1, 7); d < LENGTH; d += 7) list.push([d, -g * 7]); return { grow: () => g, events: list, never: true }; },
    // and these fill, so silence is a miss
    'weekly logs, then it speeds up': (r) => { const g = r.spread(0.3, 2), b = r.between(1.5, 5), s = r.whole(25, 45), list = []; for (let d = r.whole(1, 7); d < LENGTH; d += 7) list.push([d, -g * 7]); return { grow: (d) => g + (d >= s ? b : 0), events: list }; },
    'weekly logs, then no clean up': (r) => { const g = r.spread(0.5, 4), stop = r.whole(25, 45), list = []; for (let d = r.whole(1, 7); d < stop; d += 7) list.push([d, -g * 7]); return { grow: () => g, events: list }; },
    'cleaned by hand 3 times, then not': (r) => { const g = r.spread(1, 4), first = r.whole(8, 20), gap = r.whole(6, 10), list = [0, 1, 2].map((i) => [first + i * gap, -g * gap * r.between(0.7, 1.1)]); return { grow: () => g, events: list }; },
    'off for two or three weeks': (r) => { const g = r.spread(0.5, 3), a = r.whole(12, 35), n = r.whole(12, 22), off = (d) => d >= a && d < a + n; return { grow: (d) => (off(d) ? 0 : g), off }; }
};
const NOISE = [0.04, 0.3, 0.9]; // how much one day's growth moves, in % of the disk (0.9 is what the kiosk PC showed)

// One made up disk: its hourly readings, its size and the time it is really full (null: not in these 120 days)
function makeDisk(kind, seed) {
    const r = random(seed);
    const total = r.pick([250, 475, 1000]);
    const f = KINDS[kind](r);
    const noise = r.pick(NOISE);
    const from = r.whole(0, 8), hoursOn = r.pick([10, 14, 24]); // the PC is off at night, or runs all day
    const changes = new Map();
    for (const [day, x] of f.events || []) {
        const h = day * 24 + from + r.whole(0, hoursOn - 4), n = r.whole(1, 4); // over 1 to 4 hours
        for (let k = 0; k < n; k++) changes.set(h + k, (changes.get(h + k) || 0) + x / n);
    }
    const path = [];
    let level = 0, passing = 0;
    for (let d = 0; d < LENGTH; d++) {
        const today = f.grow(d) + noise * r.normal() * 0.9;
        for (let h = 0; h < 24; h++) {
            const works = h >= from && h < from + hoursOn;
            if (works) level += today / hoursOn;
            level += changes.get(d * 24 + h) || 0;
            passing = 0.8 * passing + 0.6 * noise * 0.35 * r.normal(); // files that come and go
            path.push({ t: T0 + (d * 24 + h) * HOUR, on: works && !(f.off && f.off(d)), x: level + passing });
        }
    }
    // The free space at the start. About half of the disks fill between day 15 and day 75, the others keep room
    let top = -Infinity, free;
    const highest = path.map((p) => (top = Math.max(top, p.x)));
    if (f.small) free = r.between(3, 22);
    else if (!f.never && r.next() < 0.6) {
        let h = Math.round(r.between(15, 75) * 24);
        // never full in the hours around the one jump: nobody can see that coming, so it would only blur the comparison
        if (kind === 'jump on a growing disk') while (f.events.some(([day]) => Math.abs(day * 24 + 12 - h) < 30)) h += 24;
        free = highest[h];
    } else free = top + r.between(2, 30);
    free = Math.min(95, Math.max(3, free));
    // never under 1 % used: then the readings and the size are both lifted
    const lift = Math.max(0, 1 - Math.min(...path.map((p) => p.x)) - (100 - free));
    const size = total * (100 + lift) / 100, points = [];
    let fullAt = null;
    for (const p of path) {
        const used = (100 - free + lift + p.x) * total / 100;
        if (used >= size) { fullAt = p.t; break; }
        if (p.on) points.push({ t: p.t, v: Math.round(used * 10) / 10 });
    }
    return { kind, points, total: Math.round(size * 10) / 10, fullAt };
}

// ---- the ways to forecast: (hourly points, disk size) -> { days, low, high }, days null when it is not growing ----

const NONE = { days: null, low: null, high: null };
function straight(points) {
    const n = points.length, t0 = points[0].t, x = (p) => (p.t - t0) / DAY;
    const mx = mean(points.map(x)), my = mean(points.map((p) => p.v));
    const sxx = points.reduce((s, p) => s + (x(p) - mx) ** 2, 0);
    if (!sxx) return null;
    const slope = points.reduce((s, p) => s + (x(p) - mx) * (p.v - my), 0) / sxx;
    const miss = points.reduce((s, p) => s + (p.v - my - slope * (x(p) - mx)) ** 2, 0);
    return { slope, miss, n, se: n > 2 ? Math.sqrt(miss / (n - 2) / sxx) : 0 };
}
// the days to full at this growth, and at its slow and its fast end
function answer(points, totalGb, rate, slow, fast) {
    const free = totalGb - points[points.length - 1].v, growth = Math.round(rate * 100) / 100;
    if (growth < 0.01) return NONE;
    const days = Math.max(0, Math.round(free / growth));
    return { days, low: fast > 0 ? Math.min(days, Math.floor(free / fast)) : days, high: slow > 0 ? Math.max(days, Math.ceil(free / slow)) : null };
}
// the way until 26 Dec 2026: one straight line through the hours, its range from the averages of the days
function line(points, totalGb, back = 0) {
    const last = points[points.length - 1].t, list = back ? points.filter((p) => p.t > last - back * DAY) : points;
    const fit = list.length > 2 ? straight(list) : null;
    if (!fit) return NONE;
    const days = new Map();
    for (const p of list) { const k = Math.floor(p.t / DAY); if (!days.has(k)) days.set(k, []); days.get(k).push(p); }
    const d = days.size > 2 ? straight([...days.values()].map((l) => ({ t: mean(l.map((p) => p.t)), v: mean(l.map((p) => p.v)) }))) : null;
    const e = d ? tOf(d.n - 2) * d.se : 0;
    return answer(points, totalGb, fit.slope, d ? d.slope - e : 0, d ? d.slope + e : 0);
}
const soonerOf = (a, b) => (a.days === null || (b.days !== null && b.days < a.days) ? b : a);

// the middle one of the slopes between all pairs of days (Theil and Sen), without the one time jumps
function pairs(points, totalGb) {
    const days = dailyValues(points), steps = stepsOf(days);
    if (steps.length < 3) return NONE;
    const out = events(steps, totalGb).leftOut, slopes = [];
    let shift = 0;
    const list = days.map((d, i) => { if (i && out.includes(steps[i - 1])) shift += steps[i - 1].gb; return { t: d.t, v: d.v - shift }; });
    for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) slopes.push((list[j].v - list[i].v) / ((list[j].t - list[i].t) / DAY));
    slopes.sort((a, b) => a - b);
    const at = (q) => slopes[Math.floor(q * (slopes.length - 1))];
    return answer(points, totalGb, middle(slopes), at(0.1), at(0.9));
}

// two straight lines with one break where they fit clearly better than one; the second one goes on
function oneBreak(points, totalGb) {
    const days = dailyValues(points), one = days.length > 3 ? straight(days) : null;
    if (!one) return NONE;
    let best = null;
    for (let i = 3; i <= days.length - 3; i++) {
        const b = straight(days.slice(i)), miss = straight(days.slice(0, i)).miss + b.miss;
        if (!best || miss < best.miss) best = { miss, b };
    }
    const floor = days.length * (0.0005 * totalGb) ** 2;
    const fit = best && days.length > 5 && ((one.miss - best.miss) / 3) / ((best.miss + floor) / (days.length - 4)) > 10 ? best.b : one;
    const e = fit.n > 2 ? tOf(fit.n - 2) * fit.se : 0;
    return answer(points, totalGb, fit.slope, fit.slope - e, fit.slope + e);
}

const METHODS = {
    'one line, 30 days (before)': (p, n) => line(p, n),
    'one line, last 7 days': (p, n) => line(p, n, 7),
    'the sooner of these two': (p, n) => soonerOf(line(p, n), line(p, n, 7)),
    'middle slope (Theil Sen)': pairs,
    'two lines with one break': oneBreak,
    'chosen: average steps': (p, n) => { const f = diskForecast(p, n); return f ? { days: f.daysUntilFull, low: f.daysLow, high: f.daysHigh } : NONE; }
};

// ---- the comparison ----

// the forecast of every day of one disk, next to the days it really had left
function replay(disk, methods) {
    const out = Object.fromEntries(Object.keys(methods).map((m) => [m, []]));
    const { points, total, fullAt } = disk, first = points[0].t, end = T0 + LENGTH * DAY;
    let i = 0;
    for (let day = 1; day <= ASKED; day++) {
        const now = first + day * DAY + 5 * HOUR;
        while (i < points.length && points[i].t <= now) i++;
        const last = points[i - 1];
        if (fullAt !== null && now >= fullAt) break;
        if (now - last.t > 26 * HOUR || Math.round((last.t - first) / DAY * 10) / 10 < 6) continue; // old, or not ready yet
        const seen = points.slice(0, i).filter((p) => p.t >= now - 30 * DAY);
        const real = fullAt === null ? null : (fullAt - last.t) / DAY;
        for (const m of Object.keys(methods)) out[m].push({ real, atLeast: real === null ? (end - last.t) / DAY : real, silent: last.v < 0.9 * total, ...methods[m](seen, total) });
    }
    return out;
}

// One disk's numbers. missed and falseDays only count days on which the alarm at 90 % is still silent, so they say what
// the forecast adds to it
function score(list) {
    const share = (part, test) => (part.length ? mean(part.map((p) => (test(p) ? 1 : 0))) : null);
    const warns = (p) => p.days !== null && p.days <= SOON;
    const must = list.filter((p) => p.silent && p.real !== null && p.real <= SOON);
    const calm = list.filter((p) => p.silent && p.atLeast > CALM);
    const near = list.filter((p) => p.real !== null && p.real >= 2 && p.real <= 30).map((p) => Math.abs((p.days === null ? 60 : Math.min(60, p.days)) - p.real)).sort((a, b) => a - b);
    const dated = list.filter((p) => p.real !== null && p.real <= 60 && p.days !== null);
    const early = (p) => p.real < p.low - 0.5; // half a day, because the pages give whole days
    return {
        missed: share(must, (p) => !warns(p)), falseDays: share(calm, warns), falseEver: calm.length ? Number(calm.some(warns)) : null,
        daysOff: near.length ? near[Math.floor(near.length / 2)] : null,
        held: share(dated, (p) => !early(p) && (p.high === null || p.real <= p.high + 0.5)), before: share(dated, early)
    };
}

// every kind, every way: { kind: { method: { missed, falseDays, ... } } }; each disk counts once
function run({ seed = 1, disks = 30, methods = METHODS } = {}) {
    const result = {};
    for (const kind of Object.keys(KINDS)) {
        const rows = Object.fromEntries(Object.keys(methods).map((m) => [m, []]));
        for (let k = 0; k < disks; k++) {
            const seen = replay(makeDisk(kind, seed * 100003 + k * 7919 + kind.length * 613 + kind.charCodeAt(0) * 31 + kind.charCodeAt(kind.length - 1)), methods);
            for (const m of Object.keys(methods)) if (seen[m].length) rows[m].push(score(seen[m]));
        }
        result[kind] = Object.fromEntries(Object.entries(rows).map(([m, list]) => [m, Object.fromEntries(['missed', 'falseDays', 'falseEver', 'daysOff', 'held', 'before'].map((key) => [key, mean(list.map((s) => s[key]).filter((v) => v !== null))]))]));
    }
    return result;
}
// the average over the kinds that have this number (a kind that never fills has no missed warnings)
const overall = (result, method, key) => mean(Object.values(result).map((kind) => kind[method][key]).filter((v) => !Number.isNaN(v)));

function main() {
    const flag = (name, fallback) => { const arg = process.argv.find((a) => a.startsWith(`--${name}=`)); return arg ? Number(arg.split('=')[1]) : fallback; };
    const seed = flag('seed', 1), disks = flag('disks', 30), result = run({ seed, disks }), names = Object.keys(METHODS);
    const percent = (v) => (Number.isNaN(v) ? '-' : `${Math.round(100 * v)} %`);
    console.log(`${disks} made up disks of each of the ${Object.keys(KINDS).length} kinds, seed ${seed}\n`);
    names.forEach((name, i) => console.log(`  ${i + 1}  ${name}`));
    for (const [key, title, words] of [
        ['missed', `No warning on a day in the last ${SOON} days before the disk is full (90 % alarm still silent)`, percent],
        ['falseDays', `A warning although more than ${CALM} days were left, share of days`, percent], ['falseEver', 'The same, share of disks on which it ever happened', percent],
        ['daysOff', 'Days between the forecast and the real date, in the last 30 days', (v) => (Number.isNaN(v) ? '-' : v.toFixed(1))],
        ['held', 'The disk was full inside the range', percent], ['before', 'The disk was full before the first day of the range', percent]]) {
        console.log(`\n${title}\n${''.padEnd(32)}${names.map((n, i) => String(i + 1).padStart(8)).join('')}`);
        for (const kind of Object.keys(result)) console.log(`${kind.padEnd(32)}${names.map((m) => words(result[kind][m][key]).padStart(8)).join('')}`);
        console.log(`${'all kinds'.padEnd(32)}${names.map((m) => words(overall(result, m, key)).padStart(8)).join('')}`);
    }
}
if (require.main === module) main();

module.exports = { run, overall, METHODS, KINDS, makeDisk };
// <Jun Kai end>
