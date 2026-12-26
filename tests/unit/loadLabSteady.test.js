// Owner: Role 3, Jun Kai.
// What a longer load lab run says besides its speed (scripts/load-lab/steady.js): the rows against the answers, the
// first third against the last, the slowest 1% and the load of the whole PC.
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const lab = require('../../scripts/load-lab/lab');
const steady = require('../../scripts/load-lab/steady');
const { buildReport } = require('../../scripts/load-lab/report');

const visitors = (n, more = {}) => Array.from({ length: n }, (_, i) => ({ ok: true, name: `v${i + 1}`, ms: { total: 1000 }, ...more }));
const rowsOf = (list) => list.map((v, i) => ({ name: v.name, feedbackId: i + 1, answers: 5, photos: 1 }));
const check = (list, rows) => steady.rowsCheck({ visitors: list, rows, answersSent: 5 });

test('every accepted sign off with one whole row passes, and the sentence gives both numbers', () => {
    const list = visitors(3);
    const c = check(list, rowsOf(list));
    assert.equal(c.ok, true);
    assert.deepEqual([c.accepted, c.rows, c.lost, c.double, c.incomplete, c.strangers, c.savedButNotTold], [3, 3, 0, 0, 0, 0, 0]);
    assert.match(steady.rowsLine(c), /3 sign offs were accepted and 3 feedback rows/);
});

test('one lost and one doubled sign off are both found, although the two totals are equal', () => {
    const list = visitors(3);
    const rows = rowsOf(list).slice(0, 2).concat({ name: 'v1', feedbackId: 9, answers: 5, photos: 1 });
    const c = check(list, rows);
    assert.equal(c.accepted, c.rows, 'the totals alone would pass');
    assert.deepEqual([c.ok, c.lost, c.double], [false, 1, 1]);
    const onlyDouble = check(list, rowsOf(list).concat({ name: 'v1', feedbackId: 9, answers: 5, photos: 1 }));
    assert.deepEqual([onlyDouble.ok, onlyDouble.lost, onlyDouble.double, onlyDouble.rows], [false, 0, 1, 4]);
});

test('a visitor row without a feedback row counts as lost', () => {
    const list = visitors(2);
    const c = check(list, [rowsOf(list)[0], { name: 'v2', feedbackId: null, answers: 0, photos: null }]);
    assert.deepEqual([c.ok, c.lost, c.rows], [false, 1, 1]);
});

test('a row with a missing answer or a missing photo is incomplete', () => {
    const list = visitors(3);
    const rows = rowsOf(list);
    rows[0].answers = 4;
    rows[1].photos = 0;
    assert.deepEqual([check(list, rows).ok, check(list, rows).incomplete], [false, 2]);
});

test('a save whose answer never reached the tablet is told apart from a lost one, and an unknown row is found', () => {
    const list = visitors(2);
    list[1].ok = false;
    const c = check(list, rowsOf(list));
    assert.deepEqual([c.ok, c.savedButNotTold, c.lost], [true, 1, 0]);
    assert.match(steady.rowsLine(c), /1 more were saved although the tablet was not told so/);
    const strange = check(visitors(1), [...rowsOf(visitors(1)), { name: 'other', feedbackId: 7, answers: 5, photos: 1 }]);
    assert.deepEqual([strange.ok, strange.strangers], [false, 1]);
});

test('no accepted sign off, a failed read and a run that stopped never read as a pass', () => {
    assert.equal(check([], []).ok, false);
    assert.match(steady.rowsLine(check([], [])), /nothing to compare/);
    assert.match(steady.rowsLine({ error: 'connection lost' }), /could not be read \(connection lost\)/);
    assert.match(steady.rowsLine(undefined), /not checked/);
});

test('the slowest 1% needs 500 sign offs, and the slowest one is always given', () => {
    const totals = Array.from({ length: 500 }, (_, i) => i + 1);
    assert.deepEqual(steady.tail(totals), { n: 500, p99: 495, max: 500 });
    assert.deepEqual(steady.tail(totals.slice(0, 499)), { n: 499, p99: null, max: 499 });
    assert.deepEqual(steady.tail([]), { n: 0, p99: null, max: null });
});

test('the first and the last third show times and memory that climb while the load stays the same', () => {
    const list = Array.from({ length: 30 }, (_, i) => ({ ok: true, name: `v${i}`, doneAt: i * 1000 + 500, ms: { total: 1000 + i * 100 } }));
    list.push({ ok: false, name: 'failed', ms: {} });
    const samples = Array.from({ length: 30 }, (_, i) => ({ t: i * 1000 + 500, rssMb: 200 + i * 10 }));
    const o = steady.overTime({ visitors: list, samples, startedAt: 0, endedAt: 30000 });
    assert.deepEqual(o.first, { n: 10, p50: 1400, memoryMb: 240 });
    assert.deepEqual(o.last, { n: 10, p50: 3400, memoryMb: 440 });
    const few = steady.overTime({ visitors: list.slice(0, 9), samples: [], startedAt: 0, endedAt: 30000 });
    assert.deepEqual(few.first, { n: 9, p50: null, memoryMb: null });
});

test('the load of the whole PC comes from the difference between two readings of all cores', () => {
    const cores = (busy, idle) => [{ times: { user: busy, nice: 0, sys: 0, idle, irq: 0 } }, { times: { user: 0, nice: 0, sys: busy, idle, irq: 0 } }];
    assert.equal(steady.cpuShare(cores(100, 900), cores(175, 925)), 75);
    assert.equal(steady.cpuShare(cores(100, 900), cores(100, 900)), null, 'two readings of the same moment say nothing');
    const readings = [{ t: 1, cpu: 99, freeMb: 100 }, { t: 5, cpu: 40, freeMb: 900 }, { t: 6, cpu: 60, freeMb: 700 }, { t: 7, cpu: null, freeMb: 800 }];
    assert.deepEqual(steady.pcLoad(readings, 5, 7), { readings: 3, cpuTypical: 40, cpuPeak: 60, freeMbLowest: 700 });
    assert.deepEqual(steady.pcLoad([], 5, 7), { readings: 0, cpuTypical: null, cpuPeak: null, freeMbLowest: null });
});

test('the report shows the rows, the slowest 1%, both thirds and the whole PC, and an older result says not recorded', () => {
    const spread = (n) => ({ n, p50: 1500, p95: 2500, max: 4000 });
    const step = {
        tablets: 5, visitors: 500, signedOff: 500, failed: 0, perMinute: 80, ms: { total: spread(500) }, server: { lineMs: spread(500), saveMs: spread(500) },
        leafMs: spread(500), peak: { cpuPercent: 90, rssMb: 410 },
    };
    const run = { run: 'r1', startedAt: '2026-12-26T00:00:00.000Z', database: 'kiosk_loadlab', port: 3190, steps: [step] };
    const old = buildReport([run], { generatedAt: 'fixed' });
    assert.match(old, /At 5 tablets: the slowest 1%, both thirds and the load of the whole PC were not recorded/);
    assert.match(old, /Rows against answers: not checked/);
    step.tail = { n: 500, p99: 3900, max: 4000 };
    step.overTime = { first: { n: 160, p50: 1500, memoryMb: 300 }, last: { n: 170, p50: 1600, memoryMb: 390 } };
    step.pc = { readings: 300, cpuTypical: 55, cpuPeak: 98, freeMbLowest: 9000 };
    run.rows = { accepted: 500, rows: 500, lost: 0, double: 0, incomplete: 0, strangers: 0, savedButNotTold: 0, ok: true };
    const text = buildReport([run], { generatedAt: 'fixed' });
    assert.match(text, /At 5 tablets: the slowest 1% took 3\.9 s or longer, the slowest one 4\.0 s\. A typical sign off took 1\.5 s in the first third and 1\.6 s in the last third\. The main server used 300 MB, then 390 MB \(highest 410 MB\)\. The whole PC was typically 55% busy, at most 98%, with at least 9000 MB of memory free\./);
    assert.match(text, /500 sign offs were accepted and 500 feedback rows/);
    step.tail = { n: 104, p99: null, max: 4000 };
    assert.match(buildReport([run], { generatedAt: 'fixed' }), /too few sign offs \(104\) for a slowest 1%, the slowest one took 4\.0 s/);
});

test('a tablet of the lab changes its address before the kiosk stops that device, and no two tablets share one', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'core', 'requestLimit.js'), 'utf8');
    const limit = Number(/const kioskForms = rateLimit\(\{[\s\S]*?limit: (\d+)/.exec(source)[1]);
    assert.ok(lab.VISITORS_PER_ADDRESS * 3 < limit, `three saves for each visitor (two photos, the sign off) stay under the ${limit} of one device`);
    const count = new Map();
    for (const seq of [1, 2]) for (let index = 0; index < 60; index++) for (let visitor = 1; visitor <= lab.PER_TABLET.max; visitor++) {
        const address = lab.addressOf({ seq, index, visitor });
        assert.match(address, /^127\.(7[7-9]|[89]\d|1\d\d)\.\d+\.\d+$/);
        count.set(address, (count.get(address) || 0) + 1);
    }
    assert.equal(Math.max(...count.values()), lab.VISITORS_PER_ADDRESS);
    assert.equal(count.size, 2 * 60 * Math.ceil(lab.PER_TABLET.max / lab.VISITORS_PER_ADDRESS), 'nobody shares an address');
});
// <Jun Kai end>
