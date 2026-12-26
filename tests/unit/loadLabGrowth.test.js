// Owner: Role 3, Jun Kai.
// Unit tests for the judge of the long run lab (scripts/load-lab/growth.js) and for its comparison of two heap snapshots
// (scripts/load-lab/heap.js), all with made up numbers. No database, no server, no browser.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { judge, judgeRun, report, line } = require('../../scripts/load-lab/growth');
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

test('a level line is not growth, and the answer says what it would have missed', () => {
    const out = judge(series(280, () => 60), HEAP);
    assert.equal(out.verdict, 'none seen');
    assert.equal(out.perHour, 0);
    // half a megabyte over 4.65 hours cannot be told from rounding
    assert.ok(out.hiddenPerHour > 0.1 && out.hiddenPerHour < 0.11, String(out.hiddenPerHour));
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
        assert.ok(out.hiddenPerHour > 0, 'it still says what it would have missed');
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

test('one step with a level line before and after it is no growth, and the size of the step is said', () => {
    const random = chance();
    const out = judge(series(280, (i) => (i < 150 ? 60 : 75) + 0.4 * random()), HEAP);
    assert.equal(out.verdict, 'none seen');
    assert.match(out.note, /one step of \+1[45]/);
    // a new step every half hour is growth again
    assert.equal(judge(series(280, (i) => 60 + 5 * Math.floor(i / 30)), HEAP).verdict, 'grows');
});

test('a rise that stops is told apart from one that goes on', () => {
    const out = judge(series(280, (i) => 60 + 20 * (1 - Math.exp(-i / 25))), HEAP);
    assert.equal(out.verdict, 'none seen');
    assert.match(out.note, /rose at first and then stayed level/);
});

test('each of the four rules for "grows" is needed on its own', () => {
    // high, then low, then high again: the line goes up and could as well go down
    const valley = judge(series(280, (i) => (i < 93 ? 70 : i < 187 ? 60 : 72)), HEAP);
    assert.ok(valley.perHour > 0 && valley.within > valley.perHour, JSON.stringify(valley));
    assert.notEqual(valley.verdict, 'grows');
    // it rose for three hours and is level since
    assert.equal(judge(series(280, (i) => 60 + 0.1 * Math.min(i, 180)), HEAP).verdict, 'none seen');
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
    assert.equal(out.first, 60);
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
    assert.ok(out.hiddenPerHour >= 0.06, String(out.hiddenPerHour));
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
    assert.match(text, /\| main server: heap after a collection \| 62\.3 MB \| 76\.2 MB \| \+3 ± 0 \| grows \| if it goes on like this: 72 MB in a day, 1008 MB in 14 days/);
    assert.match(text, /280 rows over 4\.65 hours after a warm up of 45 minutes, 324 sign offs/);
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
