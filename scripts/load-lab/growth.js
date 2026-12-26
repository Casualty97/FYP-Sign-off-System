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
//  6. One jump with a level line before and after it is a step, not growth.
//  7. Everything else is "none seen", always with the growth that this run would have missed. When what it would have missed
//     could fill the kiosk within 14 days, the answer is "not measurable" and not "none seen".
// Memory is read after a forced collection, so memory that only waits for the collector never counts.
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
    return level(points.slice(0, at)) && level(points.slice(at)) ? { atHours: (points[at - 1][0] + points[at][0]) / 2, jump } : null;
}

// readings: [{ t, v, start }], one for each row after the warm up. v is null when the row has no reading; start names the
// process or page the reading came from (another one: it started again). smallest: the least change that can be told apart
// from rounding; matters: how much more in 14 days would be a problem
function judge(readings, { smallest = 0, matters = Infinity } = {}) {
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
    if (starts) out.note = `started again ${starts} time${starts === 1 ? '' : 's'}, the longest stretch counts`;
    const good = best.filter((r) => Number.isFinite(r.v));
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
    // a change smaller than what can be told apart could hide in a level line
    const hidden = Math.max(all.slope + all.within, smallest / out.hours, 0);
    Object.assign(out, { perHour: all.slope, within: all.within, middleThird: median(middle), lastThird: median(end), hiddenPerHour: hidden });
    const step = stepIn(points);
    const rises = all.slope - all.within > 0, higher = out.lastThird - out.middleThird > swing, still = late.slope > all.slope / 3;
    const big = all.slope * out.hours > smallest;
    if (rises && big && !step && higher && still) return say('grows', '', { inDay: all.slope * 24, inDays: all.slope * 24 * DAYS });
    // it changed in the beginning and the second half is level: then the second half says what could still be hidden
    const change = out.lastThird - points[0][1], noise = Math.sqrt(late.sse / Math.max(1, points.length / 2 - 2));
    const settled = !step && Math.abs(change) > Math.max(smallest, 3 * noise) && Math.abs(late.slope) * out.hours / 2 < 0.25 * Math.abs(change);
    if (step) say('', `one step of ${step.jump > 0 ? '+' : ''}${Math.round(step.jump * 100) / 100} and level before and after it`);
    else if (settled) say('', `it ${change > 0 ? 'rose' : 'fell'} at first and then stayed level`);
    // what a level line could still hide, over 14 days
    const couldHide = step || settled ? Math.max(late.slope + late.within, smallest / out.hours, 0) : hidden;
    out.hiddenPerHour = couldHide;
    if (couldHide * 24 * DAYS > matters) return say('not measurable', `${swing < smallest / 4 ? 'level all the time, but the run is too short' : 'the readings swing too much'} to rule out a growth that matters`);
    return say('none seen');
}

// ---------------------------------------------------------------- the things that are measured
// [name, how to read it from a row, which start it belongs to, unit, smallest, matters]
const GB = 1024;
function things(rows) {
    const last = rows.at(-1) || {};
    const out = [];
    const add = (name, get, start, unit, smallest, matters) => { if (rows.some((r) => Number.isFinite(get(r)))) out.push({ name, get, start, unit, smallest, matters }); };
    for (const server of ['main', 'kiosk']) {
        const s = (r) => (r.server && r.server[server]) || {}, os = (r) => (r.os && r.os[server]) || {};
        const start = (r) => (Number.isFinite(s(r).upSeconds) ? Math.round((r.t / 1000 - s(r).upSeconds) / 90) : undefined);
        const label = `${server} server`;
        add(`${label}: heap after a collection`, (r) => (s(r).after || {}).heapMb, start, 'MB', 0.5, 2 * GB);
        add(`${label}: memory outside the heap`, (r) => (s(r).after || {}).externalMb, start, 'MB', 0.5, 2 * GB);
        add(`${label}: whole memory (rss)`, (r) => (s(r).before || {}).rssMb, start, 'MB', 3, 4 * GB);
        add(`${label}: own memory in Windows`, (r) => os(r).privateMb, start, 'MB', 3, 4 * GB);
        add(`${label}: handles in Windows`, (r) => os(r).handles, start, '', 5, 10000);
        add(`${label}: threads`, (r) => os(r).threads, start, '', 1.5, 500);
        add(`${label}: timers`, (r) => ((s(r).kinds || {}).Timeout), start, '', 1.5, 10000);
        add(`${label}: open network handles`, (r) => (s(r).kinds ? Object.entries(s(r).kinds).filter(([k]) => /TCP|TLS|Pipe/.test(k)).reduce((n, [, c]) => n + c, 0) : undefined), start, '', 2, 5000);
        add(`${label}: other open handles`, (r) => (s(r).kinds ? Object.entries(s(r).kinds).filter(([k]) => !/TCP|TLS|Pipe|Timeout|Immediate/.test(k)).reduce((n, [, c]) => n + c, 0) : undefined), start, '', 2, 5000);
        add(`${label}: sessions kept`, (r) => s(r).sessions, start, '', 1.5, 1e6);
        for (const pool of Object.keys(((last.server || {})[server] || {}).pools || {})) {
            add(`${label}: ${pool} pool, connections in use`, (r) => ((s(r).pools || {})[pool] || {}).inUse, start, '', 0.8, 10);
            add(`${label}: ${pool} pool, connections open`, (r) => ((s(r).pools || {})[pool] || {}).open, start, '', 1.5, Infinity);
        }
        add(`${label}: event loop, latest 1%`, (r) => (s(r).loop || {}).p99Ms, start, 'ms', 5, 2000);
    }
    const db = (key) => (r) => (r.db || {})[key];
    add('database: connections', db('connected'), () => 0, '', 1.5, 60);
    add('database: prepared statements', db('prepared'), () => 0, '', 3, 16000);
    add('database: own memory in Windows', (r) => ((r.os || {}).mysqld || {}).privateMb, () => 0, 'MB', 3, 4 * GB);
    add('database: handles in Windows', (r) => ((r.os || {}).mysqld || {}).handles, () => 0, '', 5, 10000);
    for (const key of ['logs', 'data', 'cache', 'output', 'uploads']) add(`files: ${{ logs: 'logs folder', data: 'backend/data', cache: 'backend/cache', output: 'what the servers print', uploads: 'visitor photos' }[key]}`, (r) => ((r.files || {})[key] || {}).mb, () => 0, 'MB', 0.02, 20 * GB);
    add('files: number in backend/data', (r) => ((r.files || {}).data || {}).files, () => 0, '', 1.5, 1e5);
    add('one sign off, typical time', (r) => (r.signOff && r.signOff.n ? r.signOff.typicalMs : undefined), () => 0, 'ms', 100, 20000);
    const pages = [...new Set(rows.flatMap((r) => Object.keys(r.page || {})))];
    for (const page of pages) {
        const p = (r) => (r.page || {})[page] || {}, start = (r) => p(r).started;
        add(`page ${page}: heap after a collection`, (r) => p(r).heapMb, start, 'MB', 0.5, 2 * GB);
        add(`page ${page}: DOM nodes`, (r) => p(r).nodes, start, '', 20, 1e6);
        add(`page ${page}: listeners`, (r) => p(r).listeners, start, '', 5, 1e5);
        add(`page ${page}: timers`, (r) => (Number.isFinite(p(r).intervals) ? p(r).intervals + p(r).timeouts : undefined), start, '', 2, 1e4);
        add(`page ${page}: live connections`, (r) => p(r).eventSources, start, '', 0.8, 20);
        add(`page ${page}: observers`, (r) => p(r).observers, start, '', 2, 1e4);
        add(`page ${page}: canvases and pictures`, (r) => (Number.isFinite(p(r).canvases) ? p(r).canvases + p(r).images : undefined), start, '', 3, 1e4);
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
    return things(own).map(({ name, get, start, unit, smallest, matters }) => ({
        name, unit, ...judge(own.map((r) => ({ t: r.t, v: get(r), start: start(r) })), { smallest, matters }),
    }));
}

const round = (v) => (v === null || v === undefined || !Number.isFinite(v) ? '-' : Math.abs(v) >= 100 ? String(Math.round(v)) : Math.abs(v) >= 10 ? String(Math.round(v * 10) / 10) : String(Math.round(v * 100) / 100));
function report(rows, meta = {}) {
    const judged = judgeRun(rows), own = rows.filter((r) => !r.warm);
    const count = (v) => judged.filter((j) => j.verdict === v).length;
    const end = (rows.at(-1) || {});
    const lines = [`### Long run: ${meta.leg || '?'}${meta.leak ? ` (with a leak on purpose: ${meta.leak}${meta.pageLeak ? `, a listener on each repaint of ${meta.pageLeak.join(', ')}` : ''})` : ''}`, '',
        `${own.length} rows over ${own.length > 1 ? round((own.at(-1).t - own[0].t) / HOUR) : 0} hours after a warm up of ${meta.warmUpMinutes} minutes, ${(end.db || {}).signOffs ?? '?'} sign offs in the database at the end. ${count('grows')} things grow, ${count('none seen')} show no growth, ${count('not measurable')} could not be judged.`, '',
        '| Measured | Start | End | Change an hour | Verdict | Note |', '| --- | --- | --- | --- | --- | --- |'];
    const order = { grows: 0, 'not measurable': 1, 'none seen': 2 };
    for (const j of judged.sort((a, b) => order[a.verdict] - order[b.verdict])) {
        const unit = j.unit ? ` ${j.unit}` : '';
        const note = j.verdict === 'grows' ? `if it goes on like this: ${round(j.inDay)}${unit} in a day, ${round(j.inDays)}${unit} in ${DAYS} days${j.note ? `; ${j.note}` : ''}`
            : `${j.note}${Number.isFinite(j.hiddenPerHour) ? `${j.note ? '; ' : ''}less than ${round(j.hiddenPerHour)}${unit} an hour would not show` : ''}`;
        lines.push(`| ${j.name} | ${round(j.first)}${unit} | ${round(j.last)}${unit} | ${Number.isFinite(j.perHour) ? `${j.perHour > 0 ? '+' : ''}${round(j.perHour)} ± ${round(j.within)}` : '-'} | ${j.verdict} | ${note} |`);
    }
    return lines.join('\n');
}

module.exports = { judge, judgeRun, report, line, median, things, BLOCKS, MIN_READINGS };
if (require.main === module) {
    for (const file of process.argv.slice(2)) {
        let rows = [];
        try { rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch (e) { console.log(`${file}: ${e.message}`); }
        let meta = {};
        try { meta = JSON.parse(fs.readFileSync(file.replace(/\.jsonl$/, '-meta.json'), 'utf8')); } catch { /* the run was cut before it was written */ }
        // a run that broke off fails its job; a thing that grows never does
        if (!rows.length || meta.error) process.exitCode = 1;
        if (meta.error) console.log(`The run stopped before its end: ${meta.error}\n`);
        if (rows.length) console.log(report(rows, meta) + '\n');
    }
}
// <Jun Kai end>
