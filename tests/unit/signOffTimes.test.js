// Owner: Role 3, Jun Kai.
// Unit tests for where the sign offs spent their time (backend/features/maintenance/signOffTimes.js) and its wording on
// the incident file (frontend/admin/js/maintenanceImpact.js timing). Every reader is a stand in: nothing here reaches a
// database. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const times = require('../../backend/features/maintenance/signOffTimes');
const impact = require('../../backend/features/maintenance/impact');
const usual = require('../../backend/features/trace/usualTimes');

const front = (name, value) => vm.runInThisContext(`${fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', name), 'utf8')}\n${value};`, { filename: name });
const plan = front('maintenanceTwinPlan.js', 'maintenanceTwinPlan');
const words = front('maintenanceImpact.js', 'maintenanceImpact');

const MIN = 60000;
const T0 = Date.UTC(2026, 11, 14, 2, 0);
const win = { from: T0, to: T0 + 30 * MIN };
const receipt = (extra) => ({ visitors: 'ok', journeysCut: false, from: new Date(win.from).toISOString(), to: new Date(win.to).toISOString(), ...extra });
const step = (median, p90) => ({ n: 40, median, p90, floor: 25 });
const PAST = { steps: { line: step(2, 6), gate: step(3, 8), save: step(40, 90), reply: step(4, 10) } };
// one saved sign off; usual times unless the test says otherwise
const sign = (i, extra = {}) => ({ t: T0 + (i + 1) * MIN, outcome: 'saved', feedback_id: i + 1, line_ms: 2, gate_ms: 3, save_ms: 40, reply_ms: 4, waited_behind: 0, ...extra });
const rows = (n, extra) => Array.from({ length: n }, (_, i) => sign(i, typeof extra === 'function' ? extra(i) : extra));
const INC = { id: 1, detector: 'services', kind: 'down', subject: 'kiosk' };
const DB_SLOW = { id: 2, detector: 'services', kind: 'slow', subject: 'database' };
const quick = () => ({ status: 'ok', latencyMs: 4, at: new Date(T0).toISOString() });

// every reader stubbed, with a count of how often each one was used
function readers(over = {}) {
    const used = { usual: 0, archives: 0, db: 0 };
    const opts = {
        now: T0 + 60 * MIN,
        dbCheck: () => { used.db += 1; return over.db === undefined ? quick() : over.db; },
        readUsual: async () => { used.usual += 1; if (over.usualFails) throw new Error('no usual'); return over.past || PAST; },
        archivesIn: async () => { used.archives += 1; if (over.archivesFail) throw new Error('no archives'); return over.archives || []; }
    };
    return { opts, used };
}
const run = (inc, data, over, extra) => {
    times.forget();
    const r = readers(over);
    return times.forStretch(inc, receipt(extra), data, win, r.opts).then((out) => ({ out, used: r.used }));
};
const cause = (out, key) => out.causes.find((c) => c.cause === key);

test('a slow save gate while an archive run was deleting supports the archive cause', async () => {
    const { out, used } = await run(INC, { journeys: rows(5, { gate_ms: 900 }), health: [] }, { archives: [{ s: T0 - MIN, f: T0 + 20 * MIN, status: 'done' }] });
    assert.equal(out.state, 'judged');
    assert.equal(out.anySlow, true);
    assert.deepEqual([out.signOffs, out.each], [5, true]);
    const tries = await run(INC, { journeys: rows(5, { gate_ms: 900, visit: 'a-1', outcome: 'error', feedback_id: null }), health: [] });
    assert.deepEqual([tries.out.signOffs, tries.out.each], [5, false], 'five tries of one visitor');
    assert.deepEqual(out.causes.map((c) => c.cause), times.CAUSES);
    assert.equal(cause(out, 'gate').verdict, 'supported');
    assert.match(cause(out, 'gate').because, /middle time of 900 ms, usually 3 ms/);
    assert.match(cause(out, 'gate').because, /archive run that deletes records was going from/);
    assert.equal(cause(out, 'queue').verdict, 'ruled-out');
    assert.equal(cause(out, 'save').verdict, 'ruled-out');
    assert.equal(cause(out, 'hidden').verdict, 'not-checked');
    assert.equal(used.archives, 1);
});

test('a slow gate with no archive run recorded is only weakened, and unreadable runs are not checked', async () => {
    const none = await run(INC, { journeys: rows(5, { gate_ms: 900 }), health: [] }, { archives: [] });
    assert.equal(cause(none.out, 'gate').verdict, 'weakened');
    assert.match(cause(none.out, 'gate').because, /no archive run was recorded.*slow database makes the gate slow too/);
    const failed = await run(INC, { journeys: rows(5, { gate_ms: 900 }), health: [] }, { archivesFail: true });
    assert.equal(cause(failed.out, 'gate').verdict, 'not-checked');
    assert.match(cause(failed.out, 'gate').because, /could not be read/);
    // the archive runs are only read when the gate is slow
    const other = await run(INC, { journeys: rows(5, { save_ms: 900 }), health: [] });
    assert.equal(other.used.archives, 0);
});

test('a slow queue is weakened when each save was slow too, and supported when the saves were usual', async () => {
    const health = [{ key: 'database', t: T0 + 5 * MIN, status: 'warn' }, { key: 'database', t: T0 + 10 * MIN, status: 'ok' }, { key: 'cpu', t: T0 + 5 * MIN, status: 'warn' }];
    const both = await run(INC, { journeys: rows(6, (i) => ({ line_ms: 400, save_ms: 700, waited_behind: i % 2 })), health });
    assert.equal(cause(both.out, 'queue').verdict, 'weakened');
    assert.match(cause(both.out, 'queue').because, /3 of 6 sign offs waited behind another save/);
    assert.equal(cause(both.out, 'save').verdict, 'supported');
    assert.match(cause(both.out, 'save').because, /cannot tell them apart/);
    assert.match(cause(both.out, 'save').because, /slow or down 1 of 2 times/);
    const line = await run(INC, { journeys: rows(4, { line_ms: 400, waited_behind: 1 }), health: [] });
    assert.equal(cause(line.out, 'queue').verdict, 'supported');
    assert.match(cause(line.out, 'queue').because, /4 of 4 sign offs waited/);
});

test('nothing is ruled out when the usual times are not known yet', async () => {
    const few = { steps: { line: { ...step(2, 6), n: 5 }, gate: { ...step(3, 8), n: 5 }, save: { n: 5, median: null, p90: null, floor: 25 }, reply: { ...step(4, 10), n: 19 } } };
    // nothing judged slow and not a slow database incident: nothing to explain
    assert.equal((await run(INC, { journeys: rows(5, { gate_ms: 900 }), health: [] }, { past: few })).out, null);
    const { out } = await run(DB_SLOW, { journeys: rows(5), health: [] }, { past: few });
    assert.equal(out.state, 'judged');
    assert.equal(out.anySlow, false);
    for (const c of out.causes) assert.equal(c.verdict, 'not-checked', c.cause);
    assert.match(cause(out, 'reply').because, /19 earlier sign offs were timed.*20 are needed/);
});

test('too few timed sign offs are never judged, and say so only for a slow database incident', async () => {
    assert.equal((await run(INC, { journeys: rows(2, { gate_ms: 900 }), health: [] })).out, null);
    const { out, used } = await run(DB_SLOW, { journeys: rows(2), health: [] });
    assert.deepEqual({ state: out.state, min: out.min, signOffs: out.signOffs }, { state: 'too-few', min: 3, signOffs: 2 });
    assert.deepEqual(used, { usual: 0, archives: 0, db: 0 });
    // an empty stretch is not "nobody was slowed"
    assert.equal((await run(DB_SLOW, { journeys: [], health: [] })).out.state, 'too-few');
    // three sign offs but only one with a save time: that step is not judged
    const { out: part } = await run(DB_SLOW, { journeys: rows(3, (i) => (i ? { outcome: 'error', feedback_id: null } : {})), health: [] });
    assert.equal(cause(part, 'save').verdict, 'not-checked');
    assert.match(cause(part, 'save').because, /Only 1 timed sign off in this stretch/);
});

test('while the database is slow or down nothing new is read', async () => {
    const at = new Date(T0 + 40 * MIN).toISOString();
    const slow = await run(DB_SLOW, { journeys: rows(5, { save_ms: 900 }), health: [] }, { db: { status: 'warn', latencyMs: 1800, at } });
    assert.deepEqual({ state: slow.out.state, reason: slow.out.reason, ms: slow.out.ms, at: slow.out.at }, { state: 'skipped', reason: 'database-slow', ms: 1800, at });
    assert.deepEqual(slow.used, { usual: 0, archives: 0, db: 1 });
    const down = await run(DB_SLOW, { journeys: rows(5, { save_ms: 900 }), health: [] }, { db: { status: 'down', latencyMs: null, at } });
    assert.equal(down.out.reason, 'database-down');
    // an unknown or quick database reads as normal
    const unknown = await run(DB_SLOW, { journeys: rows(5, { save_ms: 900 }), health: [] }, { db: null });
    assert.equal(unknown.out.state, 'judged');
});

test('a failed read of the usual times says so, and an unknown stretch gives nothing', async () => {
    assert.equal((await run(DB_SLOW, { journeys: rows(5), health: [] }, { usualFails: true })).out.state, 'failed');
    times.forget();
    assert.equal(await times.forStretch(DB_SLOW, receipt({ visitors: 'unrecorded' }), { journeys: rows(5) }, win, readers().opts), null);
    assert.equal(await times.forStretch(DB_SLOW, null, { journeys: rows(5) }, win, readers().opts), null);
    // sign offs outside the stretch are not counted
    const outside = rows(5).map((r) => ({ ...r, t: r.t + 2 * 30 * MIN }));
    assert.equal((await run(DB_SLOW, { journeys: outside, health: [] })).out.signOffs, 0);
});

test('sign offs that could not be recorded were not timed, so no cause is ruled out', async () => {
    const data = { journeys: rows(5, { gate_ms: 900 }), health: [] }, archives = { archives: [{ s: T0, f: null, status: 'deleting' }] };
    const verdicts = async (extra) => (await run(INC, data, archives, extra)).out.causes.map((c) => c.verdict);
    assert.ok((await verdicts({ notRecorded: 0 })).includes('ruled-out'));
    assert.ok(!(await verdicts({ notRecorded: 1 })).includes('ruled-out'));
    assert.ok(!(await verdicts({ both: { alone: 1 } })).includes('ruled-out'), 'a saved one without a journey was not timed either');
    assert.ok((await verdicts({ both: { alone: 0 } })).includes('ruled-out'));
    for (const both of [null, { alone: 0, cut: true }]) assert.ok(!(await verdicts({ both })).includes('ruled-out'), 'nor one that nobody could read');
    const { out } = await run(INC, data, archives, { notRecorded: 1 });
    assert.match(out.causes.find((c) => c.cause === 'queue').because, /Some sign offs are not in the records, so they were not timed\.$/);
    // rows that waited for the database are lost when the server is started again meanwhile, and nobody can count those
    assert.ok(!(await verdicts({ databaseDown: true })).includes('ruled-out'));
    const down = (await run(INC, data, archives, { databaseDown: true })).out;
    assert.match(cause(down, 'queue').because, /The database was down in this time, so some sign offs may be missing here, and those were not timed\.$/);
    assert.doesNotMatch(cause(down, 'gate').because, /missing here/, 'what the others show still stands');
});

test('a read cut at its row limit never rules a cause out', async () => {
    const { out } = await run(INC, { journeys: rows(5, { gate_ms: 900 }), health: [] }, { archives: [{ s: T0, f: null, status: 'deleting' }] }, { journeysCut: true });
    assert.equal(out.cut, true);
    assert.equal(cause(out, 'gate').verdict, 'supported');
    assert.match(cause(out, 'gate').because, /had not finished/);
    for (const key of ['queue', 'save', 'reply']) {
        assert.equal(cause(out, key).verdict, 'not-checked', key);
        assert.match(cause(out, key).because, /row limit/);
    }
});

test('a step is never ruled out while other sign offs ended in it', async () => {
    const failed = (extra) => ({ outcome: 'error', feedback_id: null, reply_ms: null, save_ms: null, ...extra });
    const gone = { outcome: 'client_gone', reply_ms: null };
    const causes = async (list, base = {}) => (await run(DB_SLOW, { journeys: [...rows(5, base), ...list.map((extra, i) => sign(5 + i, extra))], health: [] })).out;
    const verdicts = (out) => ['gate', 'queue', 'save', 'reply'].map((c) => cause(out, c).verdict).join(', ');
    // five usual saves: every step is ruled out. With three more that failed in the save, the save is not
    assert.equal(verdicts(await causes([])), 'ruled-out, ruled-out, ruled-out, ruled-out');
    const out = await causes([failed(), failed(), failed({ save_ms: 30000 })]);
    assert.equal(verdicts(out), 'ruled-out, ruled-out, not-checked, ruled-out');
    assert.match(cause(out, 'save').because, /for the 5 timed sign offs in this stretch\. 3 more sign offs were not seen to get through this step \(an error, or the visitor's screen left first\), so it is not ruled out for them\.$/);
    // only the step they ended in
    assert.equal(verdicts(await causes([failed({ gate_ms: null })])), 'not-checked, ruled-out, ruled-out, ruled-out');
    assert.equal(verdicts(await causes([failed({ line_ms: null, gate_ms: null })])), 'ruled-out, not-checked, ruled-out, ruled-out');
    // saved, but the visitor's screen had left or got an error: nobody knows how long the answer took
    const left = await causes([gone, { outcome: 'error', reply_ms: 3 }]);
    assert.equal(verdicts(left), 'ruled-out, ruled-out, ruled-out, not-checked');
    assert.match(cause(left, 'reply').because, /2 more sign offs were saved without a normal answer .* not ruled out for them\.$/);
    // a screen that left before the save went through, and one over the daily limit, which got its answer
    assert.match(cause(await causes([{ ...gone, feedback_id: null }]), 'save').because, /1 more sign off was not seen to get through this step .* not ruled out for it\.$/);
    assert.equal(verdicts(await causes([{ outcome: 'daily_limit', feedback_id: null, save_ms: null }])), 'ruled-out, ruled-out, ruled-out, ruled-out');
    // one very long save is no proof that the delay was not widespread when another one failed
    const far = (more) => run(DB_SLOW, { journeys: [...rows(28, (i) => (i === 0 ? { save_ms: 5000 } : {})), ...more], health: [] });
    assert.equal(cause((await far([])).out, 'save').verdict, 'not-widespread');
    assert.equal(cause((await far([sign(28, failed())])).out, 'save').verdict, 'not-checked');
    // a slow save stays supported and says how many more did not get through
    const slow = cause(await causes([failed()], { save_ms: 900 }), 'save');
    assert.equal(slow.verdict, 'supported');
    assert.match(slow.because, /1 more sign off was not seen to get through this step/);
});

test('the usual times before one stretch are read once and kept', async () => {
    times.forget();
    const r = readers();
    const data = { journeys: rows(5, { gate_ms: 900 }), health: [] };
    await times.forStretch(INC, receipt(), data, win, r.opts);
    await times.forStretch(INC, receipt(), data, win, r.opts);
    assert.equal(r.used.usual, 1);
    await times.forStretch(INC, receipt(), data, win, { ...r.opts, now: r.opts.now + 11 * MIN });
    assert.equal(r.used.usual, 2);
    times.forget();
});

test('a step is slow by the same rule as the journey sheet', () => {
    const steps = [step(40, 90), { n: 40, median: 3, p90: 8, floor: 25 }, { n: 19, median: 3, p90: 8, floor: 25 }, { n: 20, median: 100, p90: 100, floor: 0 }];
    for (const s of steps) {
        for (const ms of [0, 3, 8, 9, 27, 28, 40, 65, 90, 91, 114, 115, 116, 1000]) {
            const page = plan.usual(ms, s, usual.MIN_TIMES);
            const here = times.judge({ n: 5, median: ms }, s);
            assert.equal(here.state, page.state, `ms ${ms} step ${JSON.stringify(s)}`);
        }
    }
});

test('the incident receipt asks for the timing only with the real reader or a timer passed in', async () => {
    const inc = { id: 3, detector: 'services', kind: 'slow', subject: 'database', opened_at: new Date(T0).toISOString(), resolved_at: new Date(T0 + 30 * MIN).toISOString() };
    const load = async () => ({ journeys: rows(5, { gate_ms: 900 }), walks: [], snaps: [], health: [] });
    const base = { load, oldest: async () => T0 - 24 * 60 * MIN, events: async () => [], tracing: () => true, snapEvery: () => 60000, now: T0 + 60 * MIN };
    const plain = await impact.forIncident(inc, base);
    assert.equal(plain.visitors, 'ok');
    assert.equal(plain.timing, null);
    const seen = [];
    const given = await impact.forIncident(inc, { ...base, timing: async (i, rc, data, w, o) => { seen.push([i.id, rc.visitors, data.journeys.length, w.from, o.now]); return { state: 'judged', causes: [] }; } });
    assert.deepEqual(given.timing, { state: 'judged', causes: [] });
    assert.deepEqual(seen, [[3, 'ok', 5, T0, T0 + 60 * MIN]]);
    // a timer that fails leaves the receipt as it was
    const broken = await impact.forIncident(inc, { ...base, timing: async () => { throw new Error('boom'); } });
    assert.equal(broken.timing, null);
    assert.equal(broken.visitors, 'ok');
});

test('the incident file words every state without counting again', () => {
    const ctx = { clock: (ms) => 'T' + Math.round((ms - T0) / MIN) };
    assert.equal(words.timing(null, ctx), null);
    assert.match(words.timing({ state: 'too-few', min: 3, signOffs: 2 }, ctx).lead, /Too few sign offs.*At least 3/);
    assert.match(words.timing({ state: 'failed', signOffs: 5 }, ctx).lead, /could not be read.*\(5 sign offs in this stretch\)/);
    const slow = words.timing({ state: 'skipped', reason: 'database-slow', at: new Date(T0 + 40 * MIN).toISOString(), ms: 1800, signOffs: 5 }, ctx);
    assert.match(slow.lead, /^Not compared this time\. At its last check at T40 the database was slow \(1800 ms\)/);
    assert.deepEqual(slow.causes, []);
    assert.match(words.timing({ state: 'skipped', reason: 'database-down', at: 'bad' }, ctx).lead, /At its last check the database was not answering/);
    const judged = words.timing({ state: 'judged', anySlow: true, signOffs: 1, causes: [{ cause: 'gate', claim: 'c', verdict: 'ruled-out', because: 'b' }, { cause: 'hidden', claim: 'h', verdict: 'not-checked', because: 'n' }] }, ctx);
    assert.match(judged.lead, /\(1 sign off in this stretch\)/);
    assert.deepEqual(judged.causes.map((c) => c.tag), ['Ruled out', 'Not checked']);
    assert.match(words.timing({ state: 'judged', anySlow: false, causes: [] }, ctx).lead, /^No step of the sign offs was slower than usual\.$/);
    // a usual middle time with a slow tail or a very long wait does not read as "nothing was slow"
    const tail = words.timing({ state: 'judged', anySlow: false, anyTail: true, signOffs: 3, causes: [{ cause: 'save', claim: 's', verdict: 'not-widespread', because: 'b' }] }, ctx);
    assert.match(tail.lead, /^No step was slower than usual in its middle time, but some sign offs took much longer than usual \(3 sign offs in this stretch\)\.$/);
    assert.deepEqual(tail.causes.map((c) => c.tag), ['Not widespread']);
});

test('a delay in only some sign offs is not dropped when no middle time was slow (review finding c)', async () => {
    // 6 queue waits of 2 ms and 4 of 1000 ms while the kiosk was down: the middle wait is usual (2 ms), the tail is not
    const { out, used } = await run(INC, { journeys: rows(10, (i) => ({ line_ms: i < 4 ? 1000 : 2 })), health: [] });
    assert.ok(out, 'the stretch must be judged, not dropped');
    assert.equal(out.state, 'judged');
    assert.equal(out.anySlow, false);
    assert.equal(out.anyTail, true);
    assert.equal(cause(out, 'queue').verdict, 'weakened');
    assert.match(cause(out, 'queue').because, /4 of them took longer than the usual 9 in 10 time.*The longest took 1000 ms\./);
    assert.equal(used.archives, 0, 'a queue tail does not read the archive runs');
    // the same stretch with every sign off usual is still dropped: nothing to explain
    assert.equal((await run(INC, { journeys: rows(10), health: [] })).out, null);
});

test('one very long wait in a short stretch is not ruled out (review finding d)', async () => {
    // 3 sign offs, one save of 5000 ms: the count over is within chance, but the wait is far over the usual 90 ms
    const data = { journeys: rows(3, (i) => ({ save_ms: i === 0 ? 5000 : 40 })), health: [] };
    const db = await run(DB_SLOW, data);
    assert.equal(cause(db.out, 'save').verdict, 'not-widespread');
    assert.match(cause(db.out, 'save').because, /no widespread delay was shown here\. But one sign off took 5000 ms, at least 3 times the usual 9 in 10 time, so this cause may still explain that sign off\./);
    // the same sign offs during another kind of incident are shown too, not dropped
    const other = await run(INC, data);
    assert.ok(other.out);
    assert.equal(cause(other.out, 'save').verdict, 'not-widespread');
    // a row limit makes ruled out into not checked, but a very long wait that was seen stays shown
    const cut = await run(DB_SLOW, data, {}, { journeysCut: true });
    assert.equal(cause(cut.out, 'save').verdict, 'not-widespread');
    assert.match(cause(cut.out, 'save').because, / The read stopped at its row limit, so the later sign offs were not timed\.$/);
    // a long gate wait reads the archive runs and says what they show
    const gate = await run(INC, { journeys: rows(3, (i) => ({ gate_ms: i === 0 ? 900 : 3 })), health: [] }, { archives: [{ s: T0, f: T0 + 9 * MIN, status: 'done', delete_records: 1 }] });
    assert.equal(gate.used.archives, 1);
    assert.equal(cause(gate.out, 'gate').verdict, 'not-widespread');
    assert.match(cause(gate.out, 'gate').because, /An archive run that deletes records was going from .* which fits sign offs held at the gate\./);
    const unread = await run(INC, { journeys: rows(3, (i) => ({ gate_ms: i === 0 ? 900 : 3 })), health: [] }, { archivesFail: true });
    assert.match(cause(unread.out, 'gate').because, /archive runs could not be read/);
});

test('a slow queue with saves that could not be judged never says the saves were usual', async () => {
    const { out } = await run(INC, { journeys: rows(4, (i) => ({ line_ms: 400, waited_behind: 1, save_ms: i ? null : 40 })), health: [] });
    assert.equal(cause(out, 'save').verdict, 'not-checked');
    assert.equal(cause(out, 'queue').verdict, 'supported');
    assert.doesNotMatch(cause(out, 'queue').because, /usual middle time/);
    assert.match(cause(out, 'queue').because, /save time could not be judged/);
});

test('an archive run only supports the gate cause when it deletes records, and never claims its delete step overlapped', async () => {
    const gateSlow = { journeys: rows(5, { gate_ms: 900 }), health: [] };
    const keep = await run(INC, gateSlow, { archives: [{ s: T0 - MIN, f: T0 + 20 * MIN, status: 'done', delete_records: 0 }] });
    assert.equal(cause(keep.out, 'gate').verdict, 'weakened');
    assert.match(cause(keep.out, 'gate').because, /set to keep the records/);
    const del = await run(INC, gateSlow, { archives: [{ s: T0 - MIN, f: T0 + 20 * MIN, status: 'done', delete_records: 0 }, { s: T0, f: T0 + 9 * MIN, status: 'done', delete_records: 1 }] });
    assert.equal(cause(del.out, 'gate').verdict, 'supported');
    assert.match(cause(del.out, 'gate').because, /that deletes records was going from/);
    assert.match(cause(del.out, 'gate').because, /not that its delete step did/);
});

test('the same trouble earlier in the month does not hide the cause now', async () => {
    // 2 in 10 of the usual saves took 2.8 s already, so 9 in 10 took 2900 ms or less; now every save takes 2.8 s
    const past = { steps: { ...PAST.steps, save: step(60, 2900) } };
    const slow = await run(DB_SLOW, { journeys: rows(8, { save_ms: 2800 }), health: [] }, { past });
    assert.equal(cause(slow.out, 'save').verdict, 'supported');
    assert.match(cause(slow.out, 'save').because, /took a middle time of 2800 ms, usually 60 ms \(9 in 10 took 2900 ms or less\)/);
    // under five times the usual middle time, and still inside what 9 in 10 take
    assert.equal(times.judge({ n: 8, median: 290 }, step(60, 2900)).state, 'usual');
    assert.equal(times.judge({ n: 8, median: 300 }, step(60, 2900)).state, 'slow');
    assert.equal(times.judge({ n: 8, median: 20 }, step(2, 40)).state, 'usual', '18 ms more');
});

test('a few ms more in a step that takes nothing are no slow tail', async () => {
    const past = { steps: { ...PAST.steps, line: step(1, 2) } };
    const out = await run(DB_SLOW, { journeys: rows(10, (i) => ({ line_ms: i < 4 ? 3 : 1 })), health: [] }, { past });
    assert.equal(cause(out.out, 'queue').verdict, 'ruled-out', cause(out.out, 'queue').because);
    const one = await run(DB_SLOW, { journeys: rows(10, (i) => ({ line_ms: i < 3 ? 3 : i < 4 ? 30 : 1 })), health: [] }, { past });
    assert.equal(cause(one.out, 'queue').verdict, 'weakened');
});

test('a usual middle time with too many slow sign offs only weakens a cause', async () => {
    // 10 sign offs, the middle one usual, 4 over the usual 9 in 10 save time (90 ms)
    const tail = await run(DB_SLOW, { journeys: rows(10, (i) => ({ save_ms: i < 4 ? 400 : 40 })), health: [] });
    assert.equal(cause(tail.out, 'save').verdict, 'weakened');
    assert.match(cause(tail.out, 'save').because, /4 of them took longer than the usual 9 in 10 time/);
    // 1 of 10 a little over is what usual stretches give: still ruled out, and the count and the longest are shown
    // (150 ms is over the usual 90 ms but under 3 times it; a very long single wait is the next test)
    const one = await run(DB_SLOW, { journeys: rows(10, (i) => ({ save_ms: i < 1 ? 150 : 40 })), health: [] });
    assert.equal(cause(one.out, 'save').verdict, 'ruled-out');
    assert.match(cause(one.out, 'save').because, /1 of them took longer.*within what usual stretches give\. The longest took 150 ms\./);
    const none = await run(DB_SLOW, { journeys: rows(10), health: [] });
    assert.equal(cause(none.out, 'save').verdict, 'ruled-out');
    assert.doesNotMatch(cause(none.out, 'save').because, /took longer/);
});

test('the chance of a slow tail is the binomial tail with 1 in 10', () => {
    assert.ok(Math.abs(times.overChance(0, 10) - 1) < 1e-12);
    assert.ok(Math.abs(times.overChance(1, 10) - (1 - 0.9 ** 10)) < 1e-12);
    assert.ok(Math.abs(times.overChance(10, 10) - 0.1 ** 10) < 1e-20);
    assert.ok(times.overChance(2, 10) > 0.05 && times.overChance(4, 10) < 0.05);
    // a long stretch does not round to zero or above one
    const long = times.overChance(120, 1000);
    assert.ok(long > 0 && long < 0.05);
});

test('no test here loaded the database module', () => {
    const loaded = Object.keys(require.cache).filter((k) => /[\\/]core[\\/]db\.js$/.test(k));
    assert.deepEqual(loaded, []);
});
// <Jun Kai end>
