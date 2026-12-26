// Owner: Role 3, Jun Kai.
// Unit tests for the judge of the long run lab (scripts/load-lab/growth.js) and for its comparison of two heap snapshots
// (scripts/load-lab/heap.js), all with made up numbers. No database, no server, no browser.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { judge, judgeRun, report, printed, line } = require('../../scripts/load-lab/growth');
const { compare } = require('../../scripts/load-lab/heap');
const lab = require('../../scripts/load-lab/lab');

const MINUTE = 60000;
// the same "random" numbers in every run: between -1 and 1
function chance(seed = 7) {
    let s = seed;
    return () => { s = (s * 1103515245 + 12345) % 2147483648; return (s / 2147483648) * 2 - 1; };
}
const series = (n, value, { start = () => 1 } = {}) => Array.from({ length: n }, (_, i) => ({ t: i * MINUTE, v: value(i), start: start(i) }));
const HEAP = { smallest: 0.5, matters: 2048 };

// with a slope of this many an hour on top
const sloped = (readings, more) => readings.map((r) => ({ ...r, v: r.v + more * r.t / 3600000 }));

test('a level line is not growth, and the answer says which growth would have shown', () => {
    const out = judge(series(280, () => 60), HEAP);
    assert.equal(out.verdict, 'none seen');
    assert.equal(out.perHour, 0);
    // half a megabyte over 4.65 hours cannot be told from rounding
    assert.ok(out.showsFrom > 0.1 && out.showsFrom < 0.15, String(out.showsFrom));
    const short = judge(series(280, () => 60), { smallest: 0.5, matters: 30 });
    assert.equal(short.verdict, 'not measurable');
    assert.match(short.note, /level all the time, but the run is too short/);
    const random = chance();
    assert.match(judge(series(280, () => 60 + 40 * random()), { smallest: 0.5, matters: 30 }).note, /the readings swing too much/);
});

test('a memory that swings is not growth', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
        const random = chance(seed);
        const out = judge(series(280, () => 60 + 4 * random()), HEAP);
        assert.equal(out.verdict, 'none seen', `seed ${seed}: ${JSON.stringify(out)}`);
        // the promise of this number: this growth on top of the same readings is found, and half of it is not
        const again = () => { const next = chance(seed); return series(280, () => 60 + 4 * next()); };
        assert.equal(judge(sloped(again(), out.showsFrom), HEAP).verdict, 'grows', `seed ${seed}: ${out.showsFrom}`);
        assert.notEqual(judge(sloped(again(), out.showsFrom / 2), HEAP).verdict, 'grows');
    }
    // a saw tooth, as a heap without a forced collection has it
    assert.equal(judge(series(280, (i) => 50 + (i % 37)), HEAP).verdict, 'none seen');
});

test('a real growth is found through the same swing, with its size and its uncertainty', () => {
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
        const random = chance(seed);
        const out = judge(series(280, (i) => 60 + i * 0.05 + 4 * random()), HEAP); // 3 MB an hour
        assert.equal(out.verdict, 'grows', `seed ${seed}: ${JSON.stringify(out)}`);
        assert.ok(Math.abs(out.perHour - 3) <= out.within, `${out.perHour} ± ${out.within}`);
        assert.ok(Math.abs(out.inDays - out.perHour * 336) < 1e-9);
    }
});

test('one odd reading moves nothing', () => {
    assert.equal(judge(series(280, (i) => (i > 270 && i < 274 ? 900 : 60)), HEAP).verdict, 'none seen');
    const out = judge(series(280, (i) => 60 + i * 0.05 + (i === 5 ? 900 : 0)), HEAP);
    assert.equal(out.verdict, 'grows');
    assert.ok(Math.abs(out.perHour - 3) < 0.2);
});

test('one step with a level line before and after it is no growth, and its size is said: up it needs another look', () => {
    const random = chance();
    const out = judge(series(280, (i) => (i < 150 ? 60 : 75) + 0.4 * random()), HEAP);
    assert.equal(out.verdict, 'look again');
    assert.match(out.note, /one step of \+1[45].* and level before and after it, which can be the first of many/);
    assert.equal(out.inDays, undefined, 'a step is not carried on over 14 days');
    // down: only what comes after it can say how small a growth would have shown
    const down = judge(series(280, (i) => (i < 150 ? 75 : 60) + 0.4 * random()), HEAP);
    assert.equal(down.verdict, 'none seen');
    assert.match(down.note, /one step of -1[45]/);
    assert.ok(down.showsFrom < 1, String(down.showsFrom));
    // a new step every half hour is growth again
    assert.equal(judge(series(280, (i) => 60 + 5 * Math.floor(i / 30)), HEAP).verdict, 'grows');
});

test('a rise that stops is told apart from one that goes on', () => {
    const out = judge(series(280, (i) => 60 + 20 * (1 - Math.exp(-i / 25))), HEAP);
    assert.equal(out.verdict, 'none seen');
    assert.match(out.note, /rose at first and then stayed level/);
});

test('a rise that is over, or that comes late, is neither growth nor nothing: look again', () => {
    const random = chance();
    const verdictOf = (value) => { const out = judge(series(280, (i) => 100 + value(i) + 0.3 * random()), HEAP); return `${out.verdict}: ${out.note}`; };
    // it climbs by 6 MB an hour and is level for the last 80 minutes: 14 days of it would be made up
    assert.match(verdictOf((i) => 0.1 * Math.min(i, 200)), /^look again: it rose by 1\d(\.\d)?, and the last 70 minutes are level$/);
    // 3 MB an hour all the time, and a step down hides it
    assert.match(verdictOf((i) => 0.05 * i - (i >= 150 ? 40 : 0)), /^look again: one step of -3\d(\.\d)?, and behind it climbs by \+[23]/);
    // 3 MB an hour all the time, under a rise that settles
    assert.match(verdictOf((i) => 40 * (1 - Math.exp(-i / 25)) + 0.05 * i), /^look again: the second half climbs by \+[23]/);
    // level until the middle, and level until the last hour
    assert.match(verdictOf((i) => 0.05 * Math.max(0, i - 140)), /^look again: the second half climbs by \+[23]/);
    assert.match(verdictOf((i) => 0.2 * Math.max(0, i - 220)), /^look again: the last two of the 12 blocks lie far above/);
});

test('each of the rules for "grows" is needed on its own', () => {
    // high, then low, then high again: the line goes up and could as well go down
    const valley = judge(series(280, (i) => (i < 93 ? 70 : i < 187 ? 60 : 72)), HEAP);
    assert.ok(valley.perHour > 0 && valley.within > valley.perHour, JSON.stringify(valley));
    assert.notEqual(valley.verdict, 'grows');
    // it rose for two and a half hours and is level since
    assert.equal(judge(series(280, (i) => 60 + 0.1 * Math.min(i, 140)), HEAP).verdict, 'none seen');
    // most of the rise was over before the middle of the run, and the last third is no higher than the blocks swing
    const blocks = [59, 58, 61, 61, 64, 65, 64, 64, 64, 65, 66, 65];
    const out = judge(series(280, (i) => blocks[Math.min(11, Math.floor(i / 23.25))]), HEAP);
    assert.ok(out.perHour > out.within, JSON.stringify(out));
    assert.equal(out.verdict, 'none seen');
});

test('a process that started again: only its longest stretch counts, and the note says it', () => {
    // it climbs, starts again at minute 80 and climbs again: over the whole run the two climbs would hide each other
    const out = judge(series(280, (i) => 60 + 0.05 * (i < 80 ? i + 120 : i - 80), { start: (i) => (i < 80 ? 1 : 2) }), HEAP);
    assert.equal(out.verdict, 'grows');
    assert.match(out.note, /started again 1 time/);
    assert.ok(Math.abs(out.perHour - 3) < 0.01, String(out.perHour));
    assert.ok(Math.abs(out.first - 60) < 0.5, String(out.first));
    // a row without a reading in between does not count as another start
    assert.doesNotMatch(judge(series(280, (i) => (i === 100 ? null : 60), { start: (i) => (i === 100 ? undefined : 1) }), HEAP).note, /started again/);
});

test('missing minutes: a few are fine, too many are "not measurable"', () => {
    assert.equal(judge(series(280, (i) => (i % 10 === 3 ? null : 60 + i * 0.05)), HEAP).verdict, 'grows');
    const out = judge(series(280, (i) => (i % 3 === 0 ? null : 60 + i * 0.05)), HEAP);
    assert.equal(out.verdict, 'not measurable');
    assert.match(out.note, /94 of 280 readings are missing/);
    assert.match(judge(series(20, () => 60), HEAP).note, /only 20 readings/);
    assert.match(judge(series(280, () => null), HEAP).note, /never read/);
    // it started again and was never read since then, for the longer part of the run
    assert.match(judge(series(280, (i) => (i < 100 ? 60 : null), { start: (i) => (i < 100 ? 1 : 2) }), HEAP).note, /never read in the longest stretch/);
    // the lab itself stood still for an hour and a half: no rows at all, so none of them is empty
    const hole = judge(series(280, () => 60).filter((r) => r.t < 100 * MINUTE || r.t > 190 * MINUTE), HEAP);
    assert.equal(hole.verdict, 'not measurable');
    assert.match(hole.note, /91 of 280 readings are missing/);
});

test('a page that died is never "none seen", even when it was level until then', () => {
    const out = judge(series(280, (i) => (i < 230 ? 60 : null)), HEAP);
    assert.equal(out.verdict, 'not measurable');
    assert.match(out.note, /the readings end 50 minutes before the run does/);
    // the last reading alone can be missing
    assert.equal(judge(series(280, (i) => (i < 278 ? 60 : null)), HEAP).verdict, 'none seen');
});

test('a small rise that rounding could make is not called growth', () => {
    const out = judge(series(280, (i) => 60 + i * 0.001), HEAP); // 0.28 MB in all
    assert.equal(out.verdict, 'none seen');
    assert.ok(out.showsFrom >= 0.06, String(out.showsFrom));
});

test('blocks that hang together make the line less sure of itself', () => {
    const loose = line([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((x) => [x, x % 2 ? 1 : -1]));
    const slow = line([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((x) => [x, Math.abs((x % 12) - 6)]));
    const size = (l) => l.within / Math.sqrt(l.sse);
    assert.ok(size(slow) > 1.5 * size(loose), `${size(slow)} against ${size(loose)}`);
});

// ---------------------------------------------------------------- a whole run
const rowOf = (i, more = {}) => ({
    t: i * MINUTE, minute: i, warm: i < 45,
    server: { main: { started: i < (more.again || 0) ? 900 : 901, upSeconds: i * 60 + 30, timers: 12, before: { rssMb: 180 }, after: { heapMb: 60 + (i < 45 ? 5 * i : 0) + (more.leak || 0) * i, externalMb: 5 }, kinds: { TCPSocketWrap: 3 },
        sessions: i, pools: { main: { open: 6, inUse: more.held ? Math.floor(i / 60) : 0 } }, loop: { p99Ms: 12 } } },
    page: { wall: i < (more.dies || Infinity) ? { heapMb: 40, nodes: 900, listeners: 50, intervals: 3, timeouts: 1, started: 5 } : { gone: 'the page crashed' } },
    db: { connected: 9, prepared: 30, signOffs: i }, files: { logs: { mb: 0.1 }, data: { mb: 0.2, files: 9 } }, signOff: { n: 1, typicalMs: 220 },
});
const find = (list, name) => list.find((j) => j.name === name) || assert.fail(`${name} was not judged`);

test('a whole run: the warm up does not count, a thing that grows is found, and a dead page is said', () => {
    const quiet = judgeRun(Array.from({ length: 325 }, (_, i) => rowOf(i)));
    // the heap rises by 225 MB in the warm up only
    assert.equal(find(quiet, 'main server: heap after a collection').verdict, 'none seen');
    assert.equal(find(quiet, 'main server: heap after a collection').first, 60);
    assert.deepEqual(quiet.filter((j) => j.verdict === 'grows').map((j) => j.name), ['main server: sessions kept']);
    assert.equal(find(quiet, 'page wall: listeners').verdict, 'none seen');

    const bad = judgeRun(Array.from({ length: 325 }, (_, i) => rowOf(i, { leak: 0.05, held: true, dies: 200 })));
    assert.equal(find(bad, 'main server: heap after a collection').verdict, 'grows');
    assert.equal(find(bad, 'main server: main pool, connections in use').verdict, 'grows');
    assert.equal(find(bad, 'page wall: heap after a collection').verdict, 'not measurable');
    // a server that started again after 80 minutes of the measurement: only the longer part after it counts
    const again = judgeRun(Array.from({ length: 325 }, (_, i) => rowOf(i, { again: 125 })));
    assert.ok(find(again, 'main server: timers').hours < 3.4 && find(again, 'main server: timers').hours > 3.2);
    assert.match(find(again, 'main server: timers').note, /started again 1 time, the longest stretch counts/);
    assert.ok(find(again, 'page wall: listeners').hours > 4.6);

    const text = report(Array.from({ length: 325 }, (_, i) => rowOf(i, { leak: 0.05 })), { leg: 'day', warmUpMinutes: 45 });
    // start and end are the middle values of the first and the last block
    assert.match(text, /\| main server: heap after a collection \| 62\.8 MB \| 75\.6 MB \| \+3 ± 0 \| grows \| if it goes on like this: 72 MB in a day, 1008 MB in 14 days/);
    assert.match(text, /280 rows over 4\.65 hours after a warm up of 45 minutes, 324 sign offs/);
    assert.match(text, /\| page wall: listeners \| 50 \| 50 \| 0 ± 0 \| none seen \| [\d.]+ an hour or more would have shown \|/);
});

test('every field of a row is judged under its own name', () => {
    // each number is there once, so a swapped field shows
    const server = (n) => ({ started: 1, timers: n + 1, before: { rssMb: n + 2 }, after: { heapMb: n + 3, externalMb: n + 4 }, kinds: { TCPSocketWrap: n + 5, FSEventWrap: n + 6, Timeout: 9999 }, sessions: n + 7,
        pools: { visitors: { inUse: n + 8, open: n + 9 } }, loop: { p99Ms: n + 10 } });
    const os = (n) => ({ privateMb: n + 11, handles: n + 12, threads: n + 13 });
    const row = (i) => ({ t: i * MINUTE, server: { main: server(1000), kiosk: server(2000) }, os: { main: os(1000), kiosk: os(2000), mysqld: { privateMb: 3001, handles: 3002, threads: 1 } },
        db: { connected: 3003, prepared: 3004, mb: i % 10 ? undefined : 3005 }, signOff: { n: 2, typicalMs: 3006 },
        files: { logs: { mb: 3007 }, data: { mb: 3008, files: 3009 }, cache: { mb: 3010 }, output: { mb: 3011 }, uploads: { mb: 3012 } },
        page: { pulse: { started: 5, heapMb: 4001, nodes: 4002, listeners: 4003, intervals: 4004, timeouts: 100, eventSources: 4005, observers: 4006, canvases: 4007, images: 200, textures: 4008, buffers: 4009, rendererMb: 4010, gpuMb: 4011, handles: 4012, privateMb: 1, frames: i, signedIn: false } } });
    const judged = judgeRun(Array.from({ length: 280 }, (_, i) => row(i)));
    assert.equal(find(judged, 'database: size of its tables').verdict, 'none seen', 'it is read in every tenth row on purpose');
    const seen = Object.fromEntries(judged.map((j) => [j.name, j.first]));
    const ofServer = (name, n) => Object.fromEntries([['timers', 1], ['whole memory (rss)', 2], ['heap after a collection', 3], ['memory outside the heap', 4], ['open network handles', 5], ['other open handles', 6], ['sessions kept', 7],
        ['visitors pool, connections in use', 8], ['visitors pool, connections open', 9], ['event loop, latest 1%', 10], ['own memory in Windows', 11], ['handles in Windows', 12], ['threads', 13]].map(([what, at]) => [`${name} server: ${what}`, n + at]));
    assert.deepEqual(seen, { ...ofServer('main', 1000), ...ofServer('kiosk', 2000),
        'database: own memory in Windows': 3001, 'database: handles in Windows': 3002, 'database: connections': 3003, 'database: prepared statements': 3004, 'database: size of its tables': 3005,
        'one sign off, typical time': 3006, 'files: logs folder': 3007, 'files: backend/data': 3008, 'files: number in backend/data': 3009, 'files: backend/cache': 3010, 'files: what the servers print': 3011, 'files: visitor photos': 3012,
        'page pulse: heap after a collection': 4001, 'page pulse: DOM nodes': 4002, 'page pulse: listeners': 4003, 'page pulse: timers': 4104, 'page pulse: live connections': 4005, 'page pulse: observers': 4006,
        'page pulse: canvases and pictures, without its frames': 4207, 'page pulse: 3D textures': 4008, 'page pulse: 3D buffers': 4009, 'page pulse: memory of the page\'s process': 4010, 'page pulse: memory of the drawing process': 4011, 'page pulse: handles in Windows': 4012 });
});

test('a table never looks complete when something is missing', () => {
    const text = (rows) => rows.map((r) => JSON.stringify(r)).join('\n') + '\n';
    const rows = Array.from({ length: 325 }, (_, i) => rowOf(i, { dies: 200 }));
    const meta = { leg: 'day', warmUpMinutes: 45, endedAt: '2026-12-26T10:00:00Z', notes: ['twin: it did not open: no answer'] };
    const whole = printed(text(rows), meta);
    assert.equal(whole.whole, true);
    assert.match(whole.text, /page wall was gone from minute 200 on: the page crashed/);
    assert.match(whole.text, /twin: it did not open: no answer/);
    // still running or cut off, an error, nothing but the warm up, no row at all
    for (const [some, its, said] of [[rows, { ...meta, endedAt: undefined }, /not at its end/], [rows, { ...meta, error: 'both servers ended' }, /stopped before its end: both servers ended/],
        [rows.slice(0, 40), meta, /Nothing was measured: 40 rows, all from the warm up/], [[], meta, /Nothing was measured: 0 rows/]]) {
        const out = printed(text(some), its);
        assert.equal(out.whole, false, out.text.slice(0, 80));
        assert.match(out.text, said);
    }
    // the last line was cut in the middle of writing it
    const cut = printed(text(rows).slice(0, -50), meta);
    assert.match(cut.text, /1 rows could not be read/);
    assert.match(cut.text, /main server: sessions kept/);
    // the main server gave no answer in the last row: what it said before still counts
    const late = rows.map((r, i) => (i < 324 ? { ...r, signOff: { ok: i, failed: 2, n: 1, typicalMs: 1 } } : { ...r, server: { main: { late: 'no answer in 60 s' } }, signOff: { ok: 324, failed: 2 } }));
    const out = printed(text(late), { ...meta, visitors: { kinds: { 'photo: too many requests': 2 } } }).text;
    assert.match(out, /main server: main pool, connections in use/);
    assert.match(out, /server main did not answer in 1 of 325 rows/);
    assert.match(out, /2 of 326 sign offs were not saved: 2 times photo: too many requests/);
});

test('a page whose admin was signed out is another page from then on', () => {
    const rows = Array.from({ length: 300 }, (_, i) => ({ t: i * MINUTE, minute: i, page: { dashboard: { started: 1, signedIn: i < 200, heapMb: i < 200 ? 20 + i * 0.05 : 5 } } }));
    const heap = find(judgeRun(rows), 'page dashboard: heap after a collection');
    assert.equal(heap.verdict, 'grows');
    assert.ok(heap.hours < 3.4, String(heap.hours));
    assert.match(report(rows), /page dashboard was signed out in 100 rows/);
});

test('what Windows says about the processes: the bigger mysqld counts, and a process that was not seen is no zero', () => {
    const seen = lab.processList('412 300 20 209715200 104857600\r\nmysqld 900 40 829423616 500000000\r\nmysqld 153 3 35441868 20000000\r\n\r\n');
    assert.deepEqual(seen, { 412: { handles: 300, threads: 20, privateMb: 200, rssMb: 100 }, mysqld: { handles: 900, threads: 40, privateMb: 791, rssMb: 476.8 } });
    assert.equal(lab.sumOver({ ...seen, 7: { handles: 5 } }, [412, 7], 'handles'), 305);
    assert.equal(lab.sumOver(seen, [412, 7], 'handles'), null);
    assert.equal(lab.sumOver(lab.processList(''), [412], 'privateMb'), null);
    assert.equal(lab.sumOver(seen, undefined, 'privateMb'), null);
});

// ---------------------------------------------------------------- two heap snapshots
// a tiny snapshot: nodes [type, name, id, self_size, edge_count] and edges [type, name, to]
function snapshot(nodes, edges) {
    const strings = [];
    const text = (s) => { if (!strings.includes(s)) strings.push(s); return strings.indexOf(s); };
    const nodeTypes = ['synthetic', 'object', 'string', 'closure'], edgeTypes = ['property', 'element', 'weak'];
    const of = nodes.map(([, , id]) => id);
    return {
        snapshot: { meta: { node_fields: ['type', 'name', 'id', 'self_size', 'edge_count'], node_types: [nodeTypes], edge_fields: ['type', 'name_or_index', 'to_node'], edge_types: [edgeTypes] } },
        nodes: nodes.flatMap(([type, name, id, size]) => [nodeTypes.indexOf(type), text(name), id, size, edges.filter((e) => e[0] === id).length]),
        edges: nodes.flatMap(([, , id]) => edges.filter((e) => e[0] === id).flatMap(([, type, name, to]) => [edgeTypes.indexOf(type), type === 'element' ? name : text(name), of.indexOf(to) * 5])),
        strings,
    };
}

test('two snapshots: what became more, and what was there before and holds it', () => {
    const before = snapshot([['synthetic', '', 1, 0], ['object', 'Store', 3, 100], ['object', 'Array', 5, 50]], [[1, 'property', 'store', 3], [3, 'property', 'visits', 5]]);
    const after = snapshot([['synthetic', '', 1, 0], ['object', 'Store', 3, 100], ['object', 'Array', 5, 50], ['object', 'Visit', 7, 4000], ['string', 'A visitor wrote someone@example.com', 9, 3000], ['string', 'An answer of a visitor', 13, 10], ['object', 'Free', 11, 9000]],
        [[1, 'property', 'store', 3], [3, 'property', 'visits', 5], [5, 'element', 0, 7], [7, 'property', 'text', 9], [3, 'property', 'name', 13], [1, 'weak', 'free', 11]]);
    const out = compare(before, after);
    assert.deepEqual(out.heldBy[0], { way: '.store <object Store> .visits <object Array> [] holds <object Visit>', objects: 2, kb: 6.8 });
    assert.equal(out.heldBy.length, 2);
    assert.equal(out.more.find((m) => m.name === 'object Visit').more, 1);
    // the text of a string never leaves the comparison
    assert.doesNotMatch(JSON.stringify(out), /someone|example|visitor|answer/);
});

test('the long run and the open ports are only for a computer that GitHub starts for one job', () => {
    const env = { DB_NAME: 'kiosk_loadlab', DB_USER: 'u', DB_PASSWORD: 'x', DB_HOST: '127.0.0.1' };
    assert.equal(lab.onHostedRunner({ GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' }), true);
    for (const other of [{}, { GITHUB_ACTIONS: 'true' }, { RUNNER_ENVIRONMENT: 'github-hosted' }, { GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'self-hosted' }]) {
        assert.equal(lab.onHostedRunner(other), false);
        assert.match(lab.refusals({ port: 3000, env: { ...env, ...other } }).join(' '), /belongs to the real kiosk/);
    }
    const hosted = { ...env, GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: 'github-hosted' };
    assert.deepEqual(lab.refusals({ port: 3000, env: hosted }), []);
    // the rules about the database hold there too
    assert.match(lab.refusals({ port: 3000, env: { ...hosted, DB_NAME: 'dp_kiosk_db' } }).join(' '), /real visitor database/);
});
// <Jun Kai end>
