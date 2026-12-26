// Owner: Role 3, Jun Kai.
// Reads the rows of a long run (scripts/long-run.js) and says for each measured thing whether it grows. No database and no
// server here, so the unit tests can run it with made up rows.
//   node scripts/load-lab/growth.js <long-day.jsonl> [...]     prints one table for each run
//
// How it decides, in this order:
//  1. The warm up is left out. A process or page that started again begins a new stretch, and only its longest one counts.
//  2. Fewer than 24 readings, or more than a fifth of them missing: "not measurable".
//  3. The time is cut into 12 equal blocks and each block counts with its middle value, so one odd reading moves nothing.
//  4. A straight line through the 12 values gives the growth an hour and how far that can be wrong (95%, made wider when
//     neighbouring blocks hang together).
//  5. "grows" needs all four: the whole range of the line is above zero, the last third lies above the middle third by more
//     than the blocks swing, it still rises in the second half, and the rise is big enough to be told from rounding.
//  6. "look again" is a rise that is no steady growth: it is over (the last four blocks are level), it is one step up, it goes on
//     behind a step, or only the second half or the last two blocks climb. Such a run is too short to say which one it is.
//  7. Everything else is "none seen". The smallest growth that would have shown is found by trying: a slope is laid on top of the
//     real readings until the answer is "grows". When a growth too small for that could fill the kiosk within 14 days, the
//     answer is "not measurable" and not "none seen".
// The heap is read after a forced collection, so memory that only waits for the collector never counts there. The memory that
// Windows shows for a process follows the collector and proves nothing alone.
// <Jun Kai start>
const fs = require('fs');

const BLOCKS = 12;
const MIN_READINGS = 24;
const MAX_MISSING = 0.2;
const HOUR = 3600000;
const DAYS = 14;
// the two sided 95% values of Student's t for 1 to 30 degrees of freedom
const T95 = [12.71, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11, 2.101, 2.093, 2.086,
    2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045, 2.042];
const t95 = (df) => { const d = Math.max(1, df), low = Math.min(30, Math.floor(d)); const a = T95[low - 1], b = T95[Math.min(29, low)]; return a + (b - a) * Math.min(1, d - low); };

const median = (values) => {
    const s = values.slice().sort((a, b) => a - b), half = Math.floor(s.length / 2);
    return !s.length ? null : s.length % 2 ? s[half] : (s[half - 1] + s[half]) / 2;
};

// a straight line through the points [[hours, value]]: the slope and how far it can be wrong on either side
function line(points) {
    const n = points.length;
    const mx = points.reduce((s, p) => s + p[0], 0) / n, my = points.reduce((s, p) => s + p[1], 0) / n;
    const sxx = points.reduce((s, p) => s + (p[0] - mx) ** 2, 0);
    const slope = points.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / sxx;
    const left = points.map((p) => p[1] - my - slope * (p[0] - mx));
    const sse = left.reduce((s, e) => s + e * e, 0);
    // neighbours that hang together carry less than n answers
    const together = sse > 0 ? left.slice(1).reduce((s, e, i) => s + e * left[i], 0) / sse : 0;
    const worth = Math.max(4, n * (1 - Math.max(0, together)) / (1 + Math.max(0, together)));
    const error = Math.sqrt(sse / Math.max(1, n - 2) / sxx) * Math.sqrt(n / worth);
    return { slope, within: t95(worth - 2) * error, sse };
}

// the biggest jump between two neighbouring blocks, when the line is level on both sides of it
function stepIn(points) {
    const values = points.map((p) => p[1]);
    const range = Math.max(...values) - Math.min(...values);
    let at = 1;
    for (let i = 2; i < values.length; i++) if (Math.abs(values[i] - values[i - 1]) > Math.abs(values[at] - values[at - 1])) at = i;
    const jump = values[at] - values[at - 1];
    if (!range || Math.abs(jump) < 0.6 * range || at < 3 || at > values.length - 3) return null;
    const level = (side) => { const l = line(side); return Math.abs(l.slope) * (side.at(-1)[0] - side[0][0]) < 0.25 * Math.abs(jump); };
    return level(points.slice(0, at)) && level(points.slice(at)) ? { atHours: (points[at - 1][0] + points[at][0]) / 2, jump, at, noise: Math.sqrt((line(points.slice(0, at)).sse + line(points.slice(at)).sse) / Math.max(1, points.length - 4)) } : null;
}

// readings: [{ t, v, start }], one for each row after the warm up. v is null when the row has no reading; start names the
// process or page the reading came from (another one: it started again). smallest: the least change that can be told apart
// from rounding; matters: how much more in 14 days would be a problem
function judge(readings, { smallest = 0, matters = Infinity } = {}) {
    const { good, level, ...out } = look(readings, smallest);
    if (out.verdict !== 'none seen') return out;
    out.showsFrom = showsFrom(good, smallest);
    if (out.showsFrom * 24 * DAYS > matters) {
        out.verdict = 'not measurable';
        out.note = [out.note, `${level ? 'level all the time, but the run is too short' : 'the readings swing too much'} to rule out a growth that matters`].filter(Boolean).join('; ');
    }
    return out;
}

// the smallest growth an hour that would have been called "grows", had it come on top of these readings
function showsFrom(good, smallest) {
    const from = good[0].t, hours = (good.at(-1).t - from) / HOUR;
    let found = null;
    for (let i = 0, more = Math.max(smallest, 1e-3) / hours; i < 70; i++, more *= 1.25) {
        if (look(good.map((r) => ({ t: r.t, v: r.v + more * (r.t - from) / HOUR })), smallest).verdict !== 'grows') found = null;
        else if (found === null) found = more;
        else if (more > 2 * found) return found; // and every bigger one that was tried
    }
    return Infinity;
}

function look(readings, smallest) {
    const out = { readings: readings.filter((r) => Number.isFinite(r.v)).length, of: readings.length, note: '' };
    const say = (verdict, note = '', more = {}) => Object.assign(out, { verdict, note: [out.note, note].filter(Boolean).join('; ') }, more);
    if (!out.readings) return say('not measurable', 'never read');
    // the longest stretch without a new start
    const stretches = [];
    let starts = 0;
    for (const r of readings) {
        const last = stretches.at(-1);
        const again = last && last.start !== undefined && r.start !== undefined && r.start !== last.start;
        if (again) starts++;
        if (!last || again) stretches.push({ start: r.start, rows: [r] });
        else { last.rows.push(r); if (last.start === undefined) last.start = r.start; }
    }
    const best = stretches.reduce((a, b) => (b.rows.length > a.rows.length ? b : a)).rows;
    out.good = [];
    if (starts) out.note = `started again ${starts} time${starts === 1 ? '' : 's'}, the longest stretch counts`;
    const good = out.good = best.filter((r) => Number.isFinite(r.v));
    if (!good.length) return say('not measurable', 'never read in the longest stretch');
    Object.assign(out, { first: good[0].v, last: good.at(-1).v, hours: Math.round((best.at(-1).t - best[0].t) / HOUR * 100) / 100 });
    // the end is missing: a page that died says nothing about the time after it
    const silent = best.length - 1 - best.lastIndexOf(good.at(-1));
    if (silent > Math.max(3, best.length * 0.05)) return say('not measurable', `the readings end ${Math.round((best.at(-1).t - good.at(-1).t) / 60000)} minutes before the run does`);
    if (good.length < MIN_READINGS) return say('not measurable', `only ${good.length} readings, ${MIN_READINGS} are needed`);
    // the usual time between two rows says how many there should be: a lab that stood still wrote no empty rows either
    const steps = best.slice(1).map((r, i) => r.t - best[i].t);
    const wanted = Math.max(best.length, Math.round((best.at(-1).t - best[0].t) / median(steps)) + 1);
    if (good.length < wanted * (1 - MAX_MISSING)) return say('not measurable', `${wanted - good.length} of ${wanted} readings are missing`);

    const from = best[0].t, wide = (best.at(-1).t - from) / BLOCKS;
    const points = [];
    for (let i = 0; i < BLOCKS; i++) {
        const own = good.filter((r) => Math.min(BLOCKS - 1, Math.floor((r.t - from) / wide)) === i);
        if (own.length) points.push([(from + (i + 0.5) * wide) / HOUR, median(own.map((r) => r.v))]);
    }
    const all = line(points), late = line(points.slice(Math.floor(points.length / 2)));
    const third = Math.floor(points.length / 3);
    const middle = points.slice(third, 2 * third).map((p) => p[1]), end = points.slice(-third).map((p) => p[1]);
    // how far the blocks swing around the line
    const swing = Math.sqrt(all.sse / Math.max(1, points.length - 2));
    // first and last are the middle values of the first and the last block, not two single readings
    Object.assign(out, { perHour: all.slope, within: all.within, middleThird: median(middle), lastThird: median(end), first: points[0][1], last: points.at(-1)[1], level: swing < smallest / 4 });
    const step = stepIn(points), short = (v) => `${v > 0 ? '+' : ''}${round(v)}`;
    const rises = all.slope - all.within > 0, higher = out.lastThird - out.middleThird > swing, still = late.slope > all.slope / 3;
    const big = all.slope * out.hours > smallest;
    const four = points.slice(-4), end4 = line(four);
    if (rises && big && !step && higher && still) {
        if (end4.slope + end4.within < all.slope / 3) return say('look again', `it rose by ${round(out.last - out.first)}, and the last ${Math.round((four.at(-1)[0] - four[0][0]) * 60)} minutes are level`);
        return say('grows', '', { inDay: all.slope * 24, inDays: all.slope * 24 * DAYS });
    }
    // what lies behind a step, or else the second half, has a line of its own
    const part = step ? points.slice(step.at) : points.slice(Math.floor(points.length / 2)), behind = line(part);
    const climbs = behind.slope - behind.within > 0 && behind.slope * (part.at(-1)[0] - part[0][0]) > smallest;    // it changed in the beginning and the second half is level: then the second half says what could still be hidden
    const change = out.lastThird - points[0][1], noise = Math.sqrt(late.sse / Math.max(1, points.length / 2 - 2));
    const settled = !step && Math.abs(change) > Math.max(smallest, 3 * noise) && Math.abs(late.slope) * out.hours / 2 < 0.25 * Math.abs(change);
    if (climbs && (step || Math.abs(change) > Math.max(smallest, 3 * noise)))
        return say('look again', `${step ? `one step of ${short(step.jump)}, and behind it` : 'the second half'} climbs by ${short(behind.slope)} ± ${round(behind.within)} an hour`);
    const before = points.slice(0, -2).map((p) => p[1]), top = Math.max(...before);
    if (Math.min(points.at(-1)[1], points.at(-2)[1]) - top > Math.max(2 * smallest, top - Math.min(...before)))
        return say('look again', 'the last two of the 12 blocks lie far above everything before them');
    if (step && step.jump > Math.max(smallest, 6 * step.noise)) return say('look again', `one step of ${short(step.jump)} and level before and after it, which can be the first of many`);
    // what came before a step or before it settled says nothing about a growth that comes after it
    if (step || settled) out.good = good.filter((r) => r.t / HOUR >= (step ? step.atHours + wide / HOUR : (points[0][0] + points.at(-1)[0]) / 2));
    if (step) say('', `one step of ${short(step.jump)} and level before and after it`);
    else if (settled) say('', `it ${change > 0 ? 'rose' : 'fell'} at first and then stayed level`);
    return say('none seen');
}

// ---------------------------------------------------------------- the things that are measured
// [name, how to read it from a row, which start it belongs to, unit, smallest, matters]. rare: only in some rows on purpose
const GB = 1024;
function things(rows) {
    const out = [];
    const add = (name, get, start, unit, smallest, matters, rare = false) => { if (rows.some((r) => Number.isFinite(get(r)))) out.push({ name, get, start, unit, smallest, matters, rare }); };
    for (const server of ['main', 'kiosk']) {
        const s = (r) => (r.server && r.server[server]) || {}, os = (r) => (r.os && r.os[server]) || {};
        const start = (r) => s(r).started;
        const label = `${server} server`;
        add(`${label}: heap after a collection`, (r) => (s(r).after || {}).heapMb, start, 'MB', 0.5, 2 * GB);
        add(`${label}: memory outside the heap`, (r) => (s(r).after || {}).externalMb, start, 'MB', 0.5, 2 * GB);
        add(`${label}: whole memory (rss)`, (r) => (s(r).before || {}).rssMb, start, 'MB', 3, 4 * GB);
        add(`${label}: own memory in Windows`, (r) => os(r).privateMb, start, 'MB', 3, 4 * GB);
        add(`${label}: handles in Windows`, (r) => os(r).handles, start, '', 5, 10000);
        add(`${label}: threads`, (r) => os(r).threads, start, '', 1.5, 500);
        add(`${label}: timers`, (r) => s(r).timers, start, '', 1.5, 10000);
        add(`${label}: open network handles`, (r) => (s(r).kinds ? Object.entries(s(r).kinds).filter(([k]) => /TCP|TLS|Pipe/.test(k)).reduce((n, [, c]) => n + c, 0) : undefined), start, '', 2, 5000);
        add(`${label}: other open handles`, (r) => (s(r).kinds ? Object.entries(s(r).kinds).filter(([k]) => !/TCP|TLS|Pipe|Timeout|Immediate/.test(k)).reduce((n, [, c]) => n + c, 0) : undefined), start, '', 2, 5000);
        add(`${label}: sessions kept`, (r) => s(r).sessions, start, '', 1.5, 1e6);
        for (const pool of new Set(rows.flatMap((r) => Object.keys(s(r).pools || {})))) {
            add(`${label}: ${pool} pool, connections in use`, (r) => ((s(r).pools || {})[pool] || {}).inUse, start, '', 0.8, 10);
            add(`${label}: ${pool} pool, connections open`, (r) => ((s(r).pools || {})[pool] || {}).open, start, '', 1.5, Infinity);
        }
        add(`${label}: event loop, latest 1%`, (r) => (s(r).loop || {}).p99Ms, start, 'ms', 5, 2000);
    }
    const db = (key) => (r) => (r.db || {})[key];
    add('database: connections', db('connected'), () => 0, '', 1.5, 60);
    add('database: prepared statements', db('prepared'), () => 0, '', 3, 16000);
    add('database: size of its tables', db('mb'), () => 0, 'MB', 1, 20 * GB, true);
    add('database: own memory in Windows', (r) => ((r.os || {}).mysqld || {}).privateMb, () => 0, 'MB', 3, 4 * GB);
    add('database: handles in Windows', (r) => ((r.os || {}).mysqld || {}).handles, () => 0, '', 5, 10000);
    for (const key of ['logs', 'data', 'cache', 'output', 'uploads']) add(`files: ${{ logs: 'logs folder', data: 'backend/data', cache: 'backend/cache', output: 'what the servers print', uploads: 'visitor photos' }[key]}`, (r) => ((r.files || {})[key] || {}).mb, () => 0, 'MB', 0.02, 20 * GB);
    add('files: number in backend/data', (r) => ((r.files || {}).data || {}).files, () => 0, '', 1.5, 1e5);
    add('one sign off, typical time', (r) => (r.signOff && r.signOff.n ? r.signOff.typicalMs : undefined), () => 0, 'ms', 100, 20000);
    const pages = [...new Set(rows.flatMap((r) => Object.keys(r.page || {})))];
    for (const page of pages) {
        // a page whose admin was signed out shows the sign in card and is another page from then on
        const p = (r) => (r.page || {})[page] || {}, start = (r) => (p(r).started === undefined ? undefined : `${p(r).started} ${p(r).signedIn}`);
        add(`page ${page}: heap after a collection`, (r) => p(r).heapMb, start, 'MB', 0.5, 2 * GB);
        add(`page ${page}: DOM nodes`, (r) => p(r).nodes, start, '', 20, 1e6);
        add(`page ${page}: listeners`, (r) => p(r).listeners, start, '', 5, 1e5);
        add(`page ${page}: timers`, (r) => (Number.isFinite(p(r).intervals) ? p(r).intervals + p(r).timeouts : undefined), start, '', 2, 1e4);
        add(`page ${page}: live connections`, (r) => p(r).eventSources, start, '', 0.8, 20);
        add(`page ${page}: observers`, (r) => p(r).observers, start, '', 2, 1e4);
        add(`page ${page}: canvases and pictures, without its frames`, (r) => (Number.isFinite(p(r).canvases) ? p(r).canvases + p(r).images : undefined), start, '', 3, 1e4);
        add(`page ${page}: 3D textures`, (r) => p(r).textures, start, '', 1.5, 2000);
        add(`page ${page}: 3D buffers`, (r) => p(r).buffers, start, '', 3, 5e4);
        add(`page ${page}: memory of the page's process`, (r) => p(r).rendererMb, start, 'MB', 5, 4 * GB);
        add(`page ${page}: memory of the drawing process`, (r) => p(r).gpuMb, start, 'MB', 5, 4 * GB);
        add(`page ${page}: handles in Windows`, (r) => p(r).handles, start, '', 10, 50000);
    }
    return out;
}

// every thing of a run with its verdict
function judgeRun(rows) {
    const own = rows.filter((r) => !r.warm);
    return things(own).map(({ name, get, start, unit, smallest, matters, rare }) => ({
        name, unit, ...judge(own.filter((r) => !rare || Number.isFinite(get(r))).map((r) => ({ t: r.t, v: get(r), start: start(r) })), { smallest, matters }),
    }));
}

const round = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '-' : Math.abs(v) >= 100 ? String(Math.round(v)) : Math.abs(v) >= 10 ? String(Math.round(v * 10) / 10) : String(Math.round(v * 100) / 100));
// what is missing or went wrong in a run: a table alone would look complete
function gaps(rows, meta) {
    const lines = [], say = (text) => lines.push(`- ${text}`);
    for (const kind of ['server', 'page']) {
        for (const name of new Set(rows.flatMap((r) => Object.keys(r[kind] || {})))) {
            const at = rows.find((r) => ((r[kind] || {})[name] || {}).gone);
            if (at) say(`${kind} ${name} was gone from minute ${at.minute} on: ${at[kind][name].gone}`);
            const late = rows.filter((r) => ((r[kind] || {})[name] || {}).late).length;
            if (late) say(`${kind} ${name} did not answer in ${late} of ${rows.length} rows`);
            const out = rows.filter((r) => !r.warm && ((r[kind] || {})[name] || {}).signedIn === false).length;
            if (out && /dashboard|maintenance|twin|walk/.test(name)) say(`page ${name} was signed out in ${out} rows`);
        }
    }
    const signOff = (rows.at(-1) || {}).signOff;
    if (signOff && signOff.failed) say(`${signOff.failed} of ${signOff.failed + signOff.ok} sign offs were not saved${meta.visitors ? `: ${Object.entries(meta.visitors.kinds || {}).map(([why, n]) => `${n} times ${why}`).join(', ')}` : ''}`);
    for (const note of meta.notes || []) say(note);
    return lines;
}

// how many frames a second each page drew, from the count in its rows
function pace(rows) {
    const out = [];
    for (const name of new Set(rows.flatMap((r) => Object.keys(r.page || {})))) {
        const own = rows.filter((r) => Number.isFinite(((r.page || {})[name] || {}).frames)), last = own.at(-1);
        const first = last && own.find((r) => r.page[name].started === last.page[name].started);
        if (first && last.t > first.t) out.push(`${name} ${round((last.page[name].frames - first.page[name].frames) / ((last.t - first.t) / 1000))}`);
    }
    return out;
}

function report(rows, meta = {}) {
    const judged = judgeRun(rows), own = rows.filter((r) => !r.warm);
    const count = (v) => judged.filter((j) => j.verdict === v).length;
    const end = (rows.at(-1) || {});
    const lines = [`### Long run: ${meta.leg || '?'}${meta.leak ? ` (with a leak on purpose: ${meta.leak}${meta.pageLeak ? `, a listener, an element, an observer and a timer every second on ${meta.pageLeak.join(', ')}` : ''})` : ''}`, '',
        `${own.length} rows over ${own.length > 1 ? round((own.at(-1).t - own[0].t) / HOUR) : 0} hours after a warm up of ${meta.warmUpMinutes} minutes, ${(end.db || {}).signOffs ?? '?'} sign offs in the database at the end. ${count('grows')} things grow, ${count('look again')} need another look, ${count('none seen')} show no growth, ${count('not measurable')} could not be judged.`, '',
        ...(pace(own).length ? [`Frames a second: ${pace(own).join(', ')}. A page that draws less often also does less of what it does for each frame.`, ''] : []),
        ...(gaps(rows, meta).length ? ['Missing in this run or gone wrong:', ...gaps(rows, meta), ''] : []),
        `With ${judged.length} things judged, a few are called "grows" or "look again" by chance alone. One counts when the comparison of the snapshots or a second run shows it too. Start and end are the middle values of the first and the last twelfth of the time.`, '',
        '| Measured | Start | End | Change an hour | Verdict | Note |', '| --- | --- | --- | --- | --- | --- |'];
    const order = { grows: 0, 'look again': 1, 'not measurable': 2, 'none seen': 3 };
    for (const j of judged.sort((a, b) => order[a.verdict] - order[b.verdict])) {
        const unit = j.unit ? ` ${j.unit}` : '';
        const note = j.verdict === 'grows' ? `if it goes on like this: ${round(j.inDay)}${unit} in a day, ${round(j.inDays)}${unit} in ${DAYS} days${j.note ? `; ${j.note}` : ''}`
            : `${j.note}${Number.isFinite(j.showsFrom) ? `${j.note ? '; ' : ''}${round(j.showsFrom)}${unit} an hour or more would have shown` : ''}`;
        lines.push(`| ${j.name} | ${round(j.first)}${unit} | ${round(j.last)}${unit} | ${Number.isFinite(j.perHour) ? `${j.perHour > 0 ? '+' : ''}${round(j.perHour)} ± ${round(j.within)}` : '-'} | ${j.verdict} | ${note} |`);
    }
    return lines.join('\n');
}

// The text for one run and whether it is whole. A run that broke off fails its job; a thing that grows never does
function printed(text, meta) {
    const rows = [], lines = [];
    let broken = 0;
    for (const one of text.split('\n').filter((l) => l.trim())) { try { rows.push(JSON.parse(one)); } catch { broken++; } }
    const measured = rows.filter((r) => !r.warm).length;
    if (meta.error) lines.push(`The run stopped before its end: ${meta.error}`, '');
    else if (!meta.endedAt) lines.push('The run is not at its end: it still goes on, or it was cut off. This is only what it wrote until then.', '');
    if (broken) lines.push(`${broken} rows could not be read.`, '');
    if (!measured) lines.push(`Nothing was measured: ${rows.length} rows, all from the warm up.`);
    else lines.push(report(rows, meta));
    return { text: lines.join('\n'), whole: !meta.error && !!meta.endedAt && measured > 0 };
}

module.exports = { judge, judgeRun, report, printed, line, median, things, BLOCKS, MIN_READINGS };
if (require.main === module) {
    for (const file of process.argv.slice(2)) {
        const read = (name) => { try { return fs.readFileSync(name, 'utf8'); } catch { return ''; } };
        let meta = {};
        try { meta = JSON.parse(read(file.replace(/\.jsonl$/, '-meta.json'))); } catch { /* the run was cut before it was written */ }
        const out = printed(read(file), meta);
        if (!out.whole) process.exitCode = 1;
        console.log(out.text + '\n');
    }
}
// <Jun Kai end>
