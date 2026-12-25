// Owner: Role 3, Jun Kai.
// Unit tests for what the readings from inside the kiosk servers say about an incident
// (backend/features/maintenance/serverDiagnosis.js): which incident kinds use them, what counts for and against each
// cause, and what stays unknown when readings are missing or a server restarted. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { diagnose, forIncident, groupOf, windowOf, readRangeOf } = require('../../backend/features/maintenance/serverDiagnosis');
const { outageAnomaly } = require('../../backend/features/aiops/incidents');

const OPENED = '2026-12-17T04:00:00.000Z'; // 12:00 pm in Singapore
const O = Date.parse(OPENED);
const NOW = O + 60 * 60 * 1000;
const STARTED = '2026-12-17T01:00:00.000Z';
const slowDb = { detector: 'services', kind: 'slow', subject: 'database', opened_at: OPENED };
const memorySpike = { detector: 'spike', kind: 'high', subject: 'memory', opened_at: OPENED };
const cpuSpike = { detector: 'spike', kind: 'high', subject: 'cpu', opened_at: OPENED };

// one server's lines every 30 s from 10 minutes before the incident to 2 minutes after; change(s) edits the line at s seconds.
// Each line covers the 30 s before it (spanMs), with the CPU time it used then (cpuMs, from cpu unless change sets it), a
// clock that never jumps (mono, ms since the process started) and the pools watched all that time. old: a line saved
// before those were kept.
function series({ pid = 10, started = STARTED, skip = [], change = () => ({}), from = -600, to = 120, old = false } = {}) {
    const out = [];
    for (let s = from; s <= to; s += 30) {
        if (skip.some(([a, b]) => s >= a && s <= b)) continue;
        const line = {
            at: new Date(O + s * 1000).toISOString(), pid, started, cpu: 5, rssMb: 200, heapMb: 60, heapLimitMb: 4096,
            loopP99Ms: 2, loopMaxMs: 10, pcMemMb: 16384, cores: 8, queued: {}, limits: { main: 10 },
            // a process's first reading spans only the time since it started, as the real reader's does
            ...(old ? {} : { mono: O + s * 1000 - Date.parse(started), spanMs: Math.min(30000, O + s * 1000 - Date.parse(started)), watched: ['main'] }),
            ...change(s)
        };
        if (!old && !('cpuMs' in line)) line.cpuMs = Number.isFinite(line.cpu) ? Math.round(line.cpu * 300) : null;
        out.push(line);
    }
    return out;
}
const quiet = () => ({ admin: series(), kiosk: series({ pid: 20 }) });
const causeOf = (result, key) => result.causes.find((c) => c.key === key);
const verdicts = (result) => Object.fromEntries(result.causes.map((c) => [c.key, c.verdict]));

test('only incident kinds that a server\'s own state can explain use the readings', () => {
    assert.equal(groupOf(memorySpike), 'memory');
    assert.equal(groupOf({ detector: 'path', subject: 'save' }), 'requests');
    assert.equal(groupOf({ detector: 'path', subject: 'wall' }), null, 'the browser on the wall is not one of the servers');
    assert.equal(groupOf({ detector: 'drift', subject: 'memory' }), 'memory');
    assert.equal(groupOf({ detector: 'timeOfDay', subject: 'cpu' }), 'cpu');
    assert.equal(groupOf(slowDb), 'requests');
    assert.equal(groupOf({ detector: 'logs', kind: 'new' }), 'requests');
    for (const other of [
        { detector: 'services', kind: 'down', subject: 'email' }, { detector: 'tablets', kind: 'offline' },
        { detector: 'spike', kind: 'high', subject: 'gpu' },
        { detector: 'services', kind: 'put-back', subject: 'update' }, { detector: 'disk', kind: 'low' }
    ]) {
        assert.equal(groupOf(other), null, JSON.stringify(other));
        assert.deepEqual(diagnose({ ...other, opened_at: OPENED }, quiet(), NOW), { used: false });
    }
    assert.deepEqual(diagnose({ ...slowDb, opened_at: null }, quiet(), NOW), { used: false });
});

test('a test incident never gets the real readings, even with a real detector and a blocked server', async () => {
    const blocked = { admin: series({ change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0 } : {}) }), kiosk: series({ pid: 20 }) };
    assert.equal(causeOf(diagnose(slowDb, blocked, NOW), 'blocked').verdict, 'seen');
    for (const made of [
        { ...cpuSpike, fingerprint: 'test:spike:cpu' }, { ...slowDb, fingerprint: 'test:services:database' },
        { detector: 'test', kind: 'sample', opened_at: OPENED }
    ]) {
        assert.deepEqual(diagnose(made, blocked, NOW), { used: false, test: true }, JSON.stringify(made));
        assert.deepEqual(await forIncident(made, NOW, path.join(os.tmpdir(), 'no-such-readings-dir')), { used: false, test: true });
    }
});

test('a block of the admin server explains a database incident only when a slow check fits its time', () => {
    const at = (s) => new Date(O + s * 1000).toISOString();
    // the health checks at 11:55 and 12:00 were slow and opened the incident; the admin server was blocked in the 30 s up to blockAt
    const slow = (more = {}) => ({ ...slowDb, evidence: { since: at(-300), runs: 2, points: [{ t: O - 900000, v: 12 }, { t: O - 300000, v: 1900 }, { t: O, v: 1800 }], ...more } });
    const words = (incident, blockAt, more = {}) => {
        const result = diagnose(incident, { admin: series({ change: (s) => (s === blockAt ? { loopMaxMs: 1800, cpu: 0 } : {}) }), kiosk: series({ pid: 20 }), ...more }, NOW);
        assert.equal(causeOf(result, 'blocked').verdict, 'seen');
        return causeOf(result, 'blocked').for.slice(1).filter((line) => !line.startsWith('Its process used')).join(' ');
    };
    const fits = (time) => `The slow database check saved at ${time} ran at about that time. The admin server runs and times that check itself, so if it was blocked then, the check was slow even when MySQL was fine.`;
    const before = (kind) => `That was before the first ${kind} database check of this incident (11:55 am), so the block does not explain it.`;
    // a database that does not answer at all is never put down to the way it is timed
    const down = { ...slowDb, kind: 'down', evidence: { since: at(-300), runs: 2 } };
    for (const s of [0, -150, -300]) assert.equal(words(down, s), '', `down, blocked at ${s} s`);
    assert.equal(words(down, -540), before('failed'));
    assert.equal(words(slow(), -540), before('slow'));
    assert.equal(words(slow(), 0), fits('12:00 pm'));
    assert.equal(words(slow(), -300), fits('11:55 am'));
    // a round is saved when its last check is done, up to 20 s after the database answered. So a block in the 30 s
    // before it can still fit, one that ended 30 s before it was saved cannot, and one that came after it cannot
    assert.equal(words(slow(), -330), before('slow'));
    assert.equal(words(slow({ since: at(-290), points: [] }), -300), fits('11:55 am'));
    // the evidence of an older incident can lack the list of points: the time of the first slow check is still known
    for (const points of [undefined, 'x']) assert.deepEqual([words(slow({ points }), -300), words(slow({ points }), 0)], [fits('11:55 am'), ''], String(points));
    // a reading that gives no span is taken as 35 s long, and a check saved up to 20 s after it can still be of that time
    const noSpan = (since) => { const result = diagnose(slow({ since: at(since), points: [] }), { admin: series({ change: (s) => (s === -300 ? { loopMaxMs: 1800, cpu: 0, spanMs: null } : {}) }), kiosk: series({ pid: 20 }) }, NOW); return causeOf(result, 'blocked').for[1]; };
    assert.deepEqual([noSpan(-334), noSpan(-335), noSpan(-280)], [fits('11:54 am'), undefined, fits('11:55 am')]);
    assert.match(noSpan(-279), /^That was before the first slow database check/);
    // a check gives up after 5 s, so a block that long can make it fail while the database is fine. Only the first failed
    // check has a saved time, so nothing is said to fit a later one
    const held = (incident, blocks, ms = 6000, more = {}) => causeOf(diagnose(incident, { admin: series({ change: (s) => (blocks.includes(s) ? { loopMaxMs: ms, cpu: 100, ...more } : {}) }), kiosk: series({ pid: 20 }) }, NOW), 'blocked');
    const GIVES_UP = 'The admin server runs that check itself and gives up on it after 5 seconds, so ';
    const first = `The failed database check saved at 11:55 am ran at about that time. ${GIVES_UP}if it was blocked then, the check may have failed even though the database was fine.`;
    const others = 'Only the first failed check of this incident (11:55 am) has a saved time, so it is not known whether a later one ran during this block.';
    const NOT_ANSWER = (time) => `The admin server could not answer anything for 6.0 s (in the 30 s up to ${time}).`;
    assert.deepEqual(held(down, [-300, 0]).for, [NOT_ANSWER('11:55 am'), first, NOT_ANSWER('12:00 pm'), others]);
    assert.deepEqual([held(down, [-150]).for[1], held(down, [-300], 4950).for[1], held(down, [-300], 4949).for[1], held(down, [30]).for[1], held(down, [60]).for[1]], [others, first, undefined, undefined, undefined]);
    assert.deepEqual([held(down, [-540]).for[1], held(down, [-330]).for[1]], [before('failed'), before('failed')]);
    assert.equal(held(slow(), [-300]).for[1], fits('11:55 am'));
    // a clock that moved 40 s at the opening makes the times that far less certain
    const shifted = (ms, when = -330, incident = down) => causeOf(diagnose(incident, { admin: series({ from: -660, to: 180, change: (s) => ({ ...(s >= 0 ? { at: at(s + 40) } : {}), ...(s === when ? { loopMaxMs: ms, cpu: 100 } : {}) }) }), kiosk: series({ pid: 20, from: -660, to: 180 }) }, NOW), 'blocked').for[1];
    assert.deepEqual([shifted(6000), shifted(1800), shifted(6000, 0), shifted(6000, 60), shifted(1800, 0, slow())], [first, undefined, others, undefined, fits('12:00 pm')]);
    // the same when only the late reading shows it: a block that starts just before a reading is missed by the delay figure
    const lateAt = (by) => (s) => (s < -300 ? {} : { at: at(s + by), mono: O + (s + by) * 1000 - Date.parse(STARTED), spanMs: s === -300 ? 30000 + by * 1000 : 30000 });
    const heldUp = (incident, by) => causeOf(diagnose(incident, { admin: series({ change: lateAt(by), to: 90 }), kiosk: series({ pid: 20 }) }, NOW), 'blocked').unknown.filter((line) => /check saved/.test(line));
    assert.deepEqual([heldUp(down, 6), heldUp(down, 4), heldUp(slow(), 6)], [[first], [], [fits('11:55 am')]]);
    // an outage that the anomaly detection wrote afterwards failed its own reads, which do not give up after 5 s
    for (const endKnown of [true, false]) {
        const outage = outageAnomaly({ since: O, until: O + 600000, lastFailedAt: O + 540000, failures: 10, message: 'x', endKnown });
        assert.deepEqual(held({ ...outage, opened_at: OPENED }, [0]).for, [NOT_ANSWER('12:00 pm')]);
    }
    // the 5 s are the ones of the check itself
    assert.match(fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'features', 'health', 'checks.js'), 'utf8'), /SELECT VERSION\(\) AS version[^\n]*, 5000, 'MySQL'\)/);
    // early: every block seen was over before the first slow or failed check, so none of them is a cause to look into
    const early = (incident, blocks, kiosk = []) => {
        const blocked = (list) => (s) => (list.includes(s) ? { loopMaxMs: 1800, cpu: 0 } : {});
        return causeOf(diagnose(incident, { admin: series({ change: blocked(blocks) }), kiosk: series({ pid: 20, change: blocked(kiosk) }) }, NOW), 'blocked').early;
    };
    assert.deepEqual([early(down, [-540]), early(slow(), [-540, -330])], [true, true]);
    assert.deepEqual([early(down, [-540, -150]), early(down, [-540], [0]), early(down, [0]), early(down, []), early({ ...slow(), evidence: null }, [-540])], [undefined, undefined, undefined, undefined, undefined]);
    // but what cannot rule out a block at the check itself is still told, and then nothing is called early
    const with540 = (change = () => ({}), more = {}) => causeOf(diagnose(slow(), { admin: series({ change: (s) => ({ ...change(s), ...(s === -540 ? { loopMaxMs: 1800, cpu: 0 } : {}) }), ...more }), kiosk: series({ pid: 20 }) }, NOW), 'blocked');
    const alone = (change) => causeOf(diagnose(slow(), { admin: series({ change }), kiosk: series({ pid: 20 }) }, NOW), 'blocked');
    const near = (s) => (s === -300 ? { loopMaxMs: 980 } : {});
    const late = lateAt(1.4);
    for (const change of [near, late]) {
        assert.equal(alone(change).unknown.length, change === near ? 1 : 2);
        assert.deepEqual([with540(change).early, with540(change).against, with540(change).unknown], [undefined, [], alone(change).unknown]);
    }
    // the same two before the first check are no more a cause than the block there
    assert.deepEqual([with540((s) => (s === -480 ? { loopMaxMs: 980 } : {})).early, with540((s) => (s === -480 ? { loopMaxMs: 980 } : {})).unknown], [true, []]);
    const lateFirst = with540((s) => (s < -480 ? {} : { at: at(s + 1.4), mono: O + (s + 1.4) * 1000 - Date.parse(STARTED), spanMs: s === -480 ? 31400 : 30000 }));
    assert.deepEqual([lateFirst.early, lateFirst.unknown], [true, []]);
    // the kiosk server does not run the check, so a block of it is never explained away
    const kioskOnly = causeOf(diagnose(slow(), { admin: series(), kiosk: series({ pid: 20, change: (s) => (s === -540 ? { loopMaxMs: 1800, cpu: 0 } : {}) }) }, NOW), 'blocked');
    assert.deepEqual([kioskOnly.verdict, kioskOnly.early], ['seen', undefined]);
    // no usable reading at one of the checks up to the opening: what happened then is not known
    for (const more of [{ to: -390 }, { skip: [[-300, -300]] }, { skip: [[-30, 0]] }]) assert.equal(with540(undefined, more).early, undefined, JSON.stringify(more));
    assert.equal(with540((s) => (s === -300 ? { loopMaxMs: null } : {})).early, undefined);
    assert.equal(with540(undefined, { skip: [[-480, -420]] }).early, true, 'a hole before the first check does not matter');
    assert.equal(with540(undefined, { skip: [[60, 90]] }).early, true, 'nor one after the opening');
    // between the two checks: neither can be said
    for (const s of [-270, -150, -30]) assert.equal(words(slow(), s), '', `slow, blocked at ${s} s`);
    // the answers of another opening, or none that can be read, say nothing about this one
    for (const evidence of [undefined, null, {}, { since: at(60) }, { since: 'x', points: [{ t: O, v: 1800 }] }, { since: null, points: 'x' }]) assert.equal(words({ ...slowDb, evidence }, 0), '', JSON.stringify(evidence));
    assert.equal(words(slow({ points: [null, { t: 'x' }, { t: O }] }), 0), fits('12:00 pm'));
    // another kind of incident and the kiosk server's own block say nothing about the check
    assert.equal(words({ ...slow(), detector: 'logs', kind: 'new', subject: null }, 0), '');
    assert.equal(words({ ...slow(), subject: 'kiosk' }, 0), '');
    // the PC's clock moved 40 s ahead at 12:00, so a reading saved at 11:54:30 may be of the check saved at 11:55:00
    const moved = (more = {}) => series({ from: -660, to: 180, change: (s) => ({ ...(s >= 0 ? { at: at(s + 40) } : {}), ...(s === -330 ? more : {}) }), pid: 10 });
    const unsure = causeOf(diagnose(slow(), { admin: moved({ loopMaxMs: 1800, cpu: 0 }), kiosk: series({ pid: 20, from: -660, to: 180 }) }, NOW), 'blocked');
    assert.deepEqual([unsure.for.at(-1), unsure.early], [fits('11:55 am'), undefined]);
    assert.equal(words(slow(), 999, { kiosk: series({ pid: 20, change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0 } : {}) }) }), '');
});

test('a server that holds a large part of the memory all the time is said to be steady, one that rose is not', () => {
    const share = (change, kiosk = () => ({}), more = {}) => causeOf(diagnose({ ...memorySpike, ...more }, { admin: series({ change }), kiosk: series({ pid: 20, change: kiosk }) }, NOW), 'memoryShare');
    const steady = share(() => ({ rssMb: 4300 }));
    assert.equal(steady.trend, 'flat');
    assert.equal(steady.verdict, 'seen');
    assert.equal(steady.title, "The kiosk servers held a quarter or more of the PC's memory");
    assert.equal(steady.for[1], 'Its 25 readings in these minutes were all 4300 MB, so they do not show it rising.');
    assert.equal(share((s) => ({ rssMb: s % 60 ? 4300 : 4400 })).for[1], 'Its 25 readings in these minutes were 4300 to 4400 MB, so they do not show it rising.');
    // one whole percent of the PC's 16 GB is 164 MB: a server that gave back more than that was not steady either
    assert.deepEqual([share((s) => ({ rssMb: s < 0 ? 4463 : 4300 })).for.length, share((s) => ({ rssMb: s < 0 ? 4464 : 4300 })).for.length], [2, 1]);
    const flat = (change, kiosk, more) => { const c = share(change, kiosk, more); return [c.trend, ...c.for.slice(1)]; };
    const rose = (server, from, to) => `The ${server} server's memory went up in these minutes, from ${from} MB at 11:50 am to ${to} MB at 12:02 pm.`;
    // a rise is told with its size, in a slow climb incident too. The step only follows one of a whole percent of the PC
    const leak = (s) => ({ rssMb: 4300 + (s + 600) / 5 });
    for (const more of [{}, { detector: 'drift' }]) assert.deepEqual(flat(leak, undefined, more), [undefined, rose('admin', 4300, 4444)]);
    assert.deepEqual([163, 164].map((mb) => flat((s) => ({ rssMb: s < 0 ? 4300 : 4300 + mb }))[0]), [undefined, 'rose']);
    // risen early and level since: the end is still higher than the start, so it is not "not rising" as well
    assert.deepEqual(flat((s) => ({ rssMb: s < -540 ? 4300 : 4350 })), [undefined, rose('admin', 4300, 4350)]);
    // the server that holds the most is steady while the other one takes the memory, or both rise
    assert.deepEqual(flat(() => ({ rssMb: 4300 }), (s) => ({ rssMb: s < -60 ? 500 : 3900 })), ['rose', rose('kiosk', 500, 3900)]);
    assert.deepEqual(flat(leak, (s) => ({ rssMb: s < 60 ? 500 : 900 })), ['rose', rose('admin', 4300, 4444), rose('kiosk', 500, 900)]);
    // 12 minutes cannot show that a slow climb did not come from the servers
    assert.deepEqual(flat(() => ({ rssMb: 4300 }), undefined, { detector: 'drift' }), [undefined]);
    // neither can be said: up and back again, up and down with a climb under it, a climb after a high first reading, an end one step up
    const up = (by) => (s) => ({ rssMb: 4300 + by((s + 600) / 30) });
    for (const [name, by] of [['a hump', (i) => (i > 9 && i < 15 ? 90 : 0)], ['a saw with a climb', (i) => (i % 2 ? 0 : 60) + i - (i === 24 ? 70 : 0)], ['a high start', (i) => (i ? 2 * i : 60)]]) {
        assert.deepEqual(flat(up(by)), [undefined], name);
        assert.deepEqual(flat(() => ({ rssMb: 4300 }), (s) => ({ rssMb: up(by)(s).rssMb - 4000 })), [undefined], `${name} of the other server`);
    }
    // the other server gave memory back and took it again just before the opening: 163 MB is under a percent of the PC, 164 is not
    const dip = (mb) => (s) => ({ rssMb: s > -420 && s < -60 ? 3900 - mb : 3900 });
    assert.deepEqual([163, 164, 1300].map((mb) => flat(() => ({ rssMb: 4300 }), dip(mb))[0]), ['flat', undefined, undefined]);
    // the figures are whole MB, so one MB is no rise and two are
    assert.deepEqual([flat(up((i) => (i > 20 ? 1 : 0)))[0], flat(up((i) => (i > 20 ? 2 : 0)))], ['flat', [undefined, rose('admin', 4300, 4302)]]);
    // a reading without its memory figure can hide a rise
    const hole = (mb) => (s) => ({ rssMb: s === -300 ? null : mb });
    assert.deepEqual([flat(hole(4300)), flat(() => ({ rssMb: 4300 }), hole(200))], [[undefined], [undefined]]);
    // one reading has nothing to be compared with
    const single = causeOf(diagnose(memorySpike, { admin: series({ from: 0, to: 0, change: () => ({ rssMb: 4300 }) }), kiosk: series({ pid: 20 }) }, NOW), 'memoryShare');
    assert.deepEqual([single.verdict, single.trend, single.for.length], ['seen', undefined, 1]);
    // with a reading missing, or no reading of the other server, a rise may have gone unseen
    for (const readings of [{ admin: series({ skip: [[-300, -300]], change: () => ({ rssMb: 4300 }) }), kiosk: series({ pid: 20 }) }, { admin: series({ change: () => ({ rssMb: 4300 }) }), kiosk: [] }, { admin: series({ change: () => ({ rssMb: 4300 }) }), kiosk: series({ pid: 20, skip: [[-300, -240]] }) }]) {
        const c = causeOf(diagnose(memorySpike, readings, NOW), 'memoryShare');
        assert.deepEqual([c.verdict, c.trend, c.for.length], ['seen', undefined, 1]);
    }
    // with the PC's clock moved 40 s, the readings just outside these minutes are read as well, and are not counted
    const moved = (s) => ({ rssMb: s < -600 ? 600 : 4300, ...(s >= 0 ? { at: new Date(O + s * 1000 + 40000).toISOString() } : {}) });
    const cut = causeOf(diagnose(memorySpike, { admin: series({ from: -660, to: 180, change: moved }), kiosk: series({ pid: 20, from: -660, to: 180 }) }, NOW), 'memoryShare');
    assert.deepEqual([cut.for.length, cut.trend], [1, undefined]);
    // a CPU share says nothing about memory, also when one server alone made it
    for (const kiosk of [series({ pid: 20, change: () => ({ cores: 4 }) }), []]) {
        const cpu = causeOf(diagnose(cpuSpike, { admin: series({ change: (s) => ({ cores: 4, cpu: s === -90 ? 104 : 5 }) }), kiosk }, NOW), 'cpuShare');
        assert.deepEqual([cpu.verdict, cpu.title, cpu.for.length], ['seen', "The kiosk servers used a quarter or more of the PC's CPU in a reading", 1]);
    }
});

test('a start of the kiosk server that this incident\'s own fix made is said as that, and is nothing to find out', () => {
    const down = { detector: 'services', kind: 'down', subject: 'kiosk', opened_at: OPENED };
    const at = (s) => new Date(O + s * 1000).toISOString();
    const fix = (from, to, more = {}, done = {}) => [
        { id: 2, type: 'fix', at: at(from), detail: { fix: 'start-kiosk', by: 'automatic', automatic: true, attempt: `a${from}`, ...more } },
        ...(to === null ? [] : [{ id: 3, type: 'fix-done', at: at(to), detail: { fix: 'start-kiosk', ok: true, message: 'Server started successfully', attempt: `a${from}`, ...done } }])
    ];
    const restart = (events, starts = [45], server = 'kiosk') => {
        const readings = { admin: series(), kiosk: series({ pid: 20 }) };
        let lines = series({ pid: 20, to: starts[0] - 45 });
        starts.forEach((s, i) => { lines = lines.concat(series({ pid: 21 + i, started: at(s), from: s + 30 - (s % 30), to: (starts[i + 1] || 200) - 45 })); });
        readings[server] = lines;
        return causeOf(diagnose(down, readings, NOW, null, null, events), 'restart');
    };
    const OWN = 'The kiosk server started again at 12:00 pm. That was the fix of this incident starting it.';
    const own = restart(fix(40, 52));
    assert.deepEqual([own.verdict, own.for, own.byFix], ['seen', [OWN], true]);
    // a run that is not the one, started nothing or has no answer never stands for a start
    for (const [name, events] of [['none', []], ['before', fix(10, 20)], ['after', fix(60, 70)], ['a dry run', fix(40, 52, { dryRun: true })], ['a test', fix(40, 52, { test: true })],
        ['another fix', fix(40, 52, { fix: 'other' }, { fix: 'other' })], ['no answer', fix(40, null)], ['failed', fix(40, 52, {}, { ok: false })], ['it ran already', fix(40, 52, {}, { message: 'Server is already running' })]]) {
        const r = restart(events);
        assert.deepEqual([r.for, r.byFix], [['The kiosk server started again at 12:00 pm.'], undefined], name);
    }
    // the start time is saved to the whole second, so half a second beside the fix can still be its own start
    for (const [from, to, own] of [[45.5, 52, true], [45.6, 52, undefined], [40, 44.5, true], [40, 44.4, undefined]]) assert.equal(restart(fix(from, to)).byFix, own, `fix from ${from} to ${to} s`);
    const admin = restart(fix(40, 52), [45], 'admin');
    assert.deepEqual([admin.for, admin.byFix], [['The admin server started again at 12:00 pm.'], undefined]);
    // one start by the fix and one that was not: there is still something to find out
    const two = restart(fix(40, 52), [-315, 45]);
    assert.deepEqual([two.for, two.byFix], [['The kiosk server started again at 11:54 am.', OWN], undefined]);
});

test('a slow database with the admin server blocked for 1.8 s: blocked is seen, the rest is not seen', () => {
    const readings = quiet();
    readings.admin = series({ change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0 } : {}) });
    const result = diagnose({ ...slowDb, evidence: { since: new Date(O - 300000).toISOString(), points: [{ t: O, v: 1900 }] } }, readings, NOW);
    assert.equal(result.complete, true);
    assert.deepEqual(result.unknown, []);
    assert.deepEqual(result.readings, { admin: 25, kiosk: 25 });
    assert.deepEqual(verdicts(result), { pool: 'not seen', blocked: 'seen', busy: 'not seen', restart: 'not seen' });
    const blocked = causeOf(result, 'blocked');
    assert.equal(blocked.for[0], 'The admin server could not answer anything for 1.8 s (in the 30 s up to 12:00 pm).');
    // 0 ms of CPU time (under 0.5 ms before rounding) is at most 0.1 s, shown rounded up. The timer can read up to 50 ms
    // longer than the block, so the block was at least 1.75 s: 1.6 s of it is all that can be shown as waiting
    assert.equal(blocked.for[1], 'Its process used at most 0.1 s of CPU time in those 30 s (all its threads together), so of the 1.8 s it could not answer, ' +
        'its JavaScript ran for at most 0.1 s. For at least 1.6 s, more than half of it, it was waiting, not running: ' +
        'on a file or disk call that holds everything up, or for the PC to give it time (the PC busy, short of memory, saving power or asleep).');
    assert.match(blocked.for[2], /runs and times that check itself/);
    assert.equal(blocked.for.length, 3);
    assert.equal(causeOf(result, 'busy').against[0], "The highest was 5% of one core's worth (admin server), averaged over a reading. " +
        'Full is 90% or more; a shorter burst inside one reading would not reach it.');
});

test('a block gets no waiting line unless its whole length is inside the span its CPU time covers', () => {
    const waiting = (readings) => causeOf(diagnose(slowDb, readings, NOW), 'blocked').for.filter((t) => /^Its process used at most/.test(t)).length;
    const blockAt0 = (more = {}) => (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 0, ...more } : {});
    const busy = quiet();
    // 10% of one core for 30 s is 3 s of CPU time, more than the 1.8 s block
    busy.admin = series({ change: (s) => (s === 0 ? { loopMaxMs: 1800, cpu: 10 } : {}) });
    assert.equal(waiting(busy), 0);
    // the first reading kept for a process: a block that held up the reading before it can show only in this one
    const first = quiet();
    first.admin = series({ to: -30 }).concat(series({ pid: 11, from: 0, change: blockAt0() }));
    const blocked = causeOf(diagnose(slowDb, first, NOW), 'blocked');
    assert.equal(blocked.for[0], 'The admin server could not answer anything for 1.8 s (in the 30 s up to 12:00 pm).');
    assert.equal(waiting(first), 0);
    // the reading before it was not saved, or ran 1.5 s late, or the readings were saved before cpuMs was kept
    for (const readings of [
        { admin: series({ skip: [[-30, -30]], change: blockAt0() }), kiosk: series({ pid: 20 }) },
        { admin: series({ change: (s) => (s === -30 ? { spanMs: 31500 } : blockAt0()(s)) }), kiosk: series({ pid: 20 }) },
        { admin: series({ old: true, change: blockAt0() }), kiosk: series({ pid: 20, old: true }) }
    ]) assert.equal(waiting(readings), 0);
    // the reading before it on time, 0.4 s late: the block is inside this reading's span
    assert.equal(waiting({ admin: series({ change: (s) => (s === -30 ? { spanMs: 30400 } : blockAt0()(s)) }), kiosk: series({ pid: 20 }) }), 1);
});

test('a 1.4 s block with about 1.2 s of CPU time claims only the 0.1 s it can show, not "most of that time"', () => {
    const readings = quiet();
    // 1150 ms of CPU time is under 1.2 s before rounding, for every thread of the process; the block was at least 1.35 s
    readings.admin = series({ change: (s) => (s === 0 ? { loopMaxMs: 1400, cpu: 4, cpuMs: 1150 } : {}) });
    const waiting = causeOf(diagnose(slowDb, readings, NOW), 'blocked').for.filter((t) => /^Its process used/.test(t));
    assert.deepEqual(waiting, ['Its process used at most 1.2 s of CPU time in those 30 s (all its threads together), so of the 1.4 s it could not answer, ' +
        'its JavaScript ran for at most 1.2 s. For at least 0.1 s it was waiting, not running: ' +
        'on a file or disk call that holds everything up, or for the PC to give it time (the PC busy, short of memory, saving power or asleep).']);
    assert.equal(causeOf(diagnose(slowDb, readings, NOW), 'blocked').for.some((t) => /most of that time|more than half/.test(t)), false);
    // 1300 ms rounds up to the whole 1.4 s: nothing is left that it can show was waiting
    readings.admin = series({ change: (s) => (s === 0 ? { loopMaxMs: 1400, cpu: 4, cpuMs: 1300 } : {}) });
    assert.equal(causeOf(diagnose(slowDb, readings, NOW), 'blocked').for.filter((t) => /^Its process used/.test(t)).length, 0);
});

test('a blocked kiosk server is seen without blaming the database check', () => {
    const readings = quiet();
    readings.kiosk = series({ pid: 20, change: (s) => (s === -30 ? { loopMaxMs: 1000 } : {}) });
    const blocked = causeOf(diagnose(slowDb, readings, NOW), 'blocked');
    assert.deepEqual(blocked.for, ['The kiosk server could not answer anything for 1.0 s (in the 30 s up to 11:59 am).']);
});

test('requests that waited for a connection are added up per server and pool', () => {
    const readings = quiet();
    readings.admin = series({ change: (s) => (s === -60 ? { queued: { main: 4 } } : s === -30 ? { queued: { main: 2 } } : {}) });
    readings.kiosk = series({ pid: 20, change: (s) => (s === 0 ? { queued: { emailLookup: 1 }, limits: { main: 10, emailLookup: 1 }, watched: ['main', 'emailLookup'] } : {}) });
    const pool = causeOf(diagnose(slowDb, readings, NOW), 'pool');
    assert.equal(pool.verdict, 'seen');
    assert.deepEqual(pool.for, [
        '6 requests in the admin server had to wait because all 10 connections of its main database pool were in use.',
        '1 request in the kiosk server had to wait because the only connection of its "emailLookup" database pool was in use.'
    ]);
    // the same lines read twice are one set of readings: the waits are not counted twice
    readings.admin = [...readings.admin, ...readings.admin.map((l) => ({ ...l }))];
    assert.equal(causeOf(diagnose(slowDb, readings, NOW), 'pool').for[0], pool.for[0]);
});

test('missing readings with the same process are unknown, and "not seen" becomes "not seen in the readings kept"', () => {
    const readings = quiet();
    readings.admin = series({ skip: [[-300, -150]] });
    const result = diagnose(slowDb, readings, NOW);
    assert.equal(result.complete, false);
    // the reading after the hole covers only its own 30 s, so the hole ends where its span starts
    assert.deepEqual(result.unknown, ['No readings from the admin server from 11:54 am to 11:57 am: readings were taken then, but were not saved or could not be read.']);
    assert.deepEqual(verdicts(result), {
        pool: 'not seen in the readings kept', blocked: 'not seen in the readings kept',
        busy: 'not seen in the readings kept', restart: 'not seen in the readings kept'
    });
    // readings saved before spanMs was kept: only a gap of more than 75 s shows
    const old = diagnose(slowDb, { admin: series({ old: true, skip: [[-300, -150]] }), kiosk: series({ pid: 20, old: true }) }, NOW);
    assert.equal(old.unknown[0], 'No readings from the admin server from 11:54 am to 11:58 am: it was stopped, blocked, the PC was asleep, or a reading could not be saved.');
});

test('one reading that was taken but not saved is a hole, even with the readings either side on time', () => {
    const result = diagnose(slowDb, { admin: series({ skip: [[-300, -300]] }), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(result.complete, false);
    assert.deepEqual(result.unknown, ['No readings from the admin server from 11:54 am to 11:55 am: readings were taken then, but were not saved or could not be read.']);
    assert.deepEqual(verdicts(result), {
        pool: 'not seen in the readings kept', blocked: 'not seen in the readings kept',
        busy: 'not seen in the readings kept', restart: 'not seen in the readings kept'
    });
    // a reading that ran late covers the extra time itself: no hole
    const late = diagnose(slowDb, { admin: series({ change: (s) => (s === -300 ? { spanMs: 31000 } : {}) }), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(late.complete, true);
});

test('a clock change between two readings of one process is not covered, even when the gap looks normal', () => {
    // the PC's clock moved 40 s ahead just before the reading at 12:00 pm, while the process's own timer ran on as usual
    const shifted = (s) => (s >= 0 ? { at: new Date(O + s * 1000 + 40000).toISOString() } : {});
    // the readings go on past both ends of the window, as a real file's do: with the clock 40 s off, readings that stop at
    // the window's own edges would leave the 40 s past each edge open as well
    const past = { from: -660, to: 180 };
    const result = diagnose(slowDb, { admin: series({ change: shifted, ...past }), kiosk: series({ pid: 20, ...past }) }, NOW);
    assert.equal(result.complete, false);
    assert.deepEqual(result.unknown, ["The PC's clock and the admin server's own timer disagree between its readings at 11:59 am and 12:00 pm " +
        '(the clock was changed or the PC slept), so that time is not covered.']);
    assert.equal(causeOf(result, 'busy').verdict, 'not seen in the readings kept');
});

test('a restart inside the window is seen, and the readings it missed are unknown', () => {
    const readings = quiet();
    const restartedAt = new Date(O - 150 * 1000).toISOString();
    readings.kiosk = series({ pid: 20, to: -210 }).concat(series({ pid: 21, started: restartedAt, from: -120 }));
    const result = diagnose(slowDb, readings, NOW);
    assert.deepEqual(causeOf(result, 'restart').for, ['The kiosk server started again at 11:57 am.']);
    assert.deepEqual(result.unknown, ['No readings from the kiosk server from 11:56 am to 11:58 am, when it restarted.']);
    // a server that first started inside the window counts too, with the time before it as unknown
    readings.kiosk = series({ pid: 21, started: restartedAt, from: -120 });
    const fresh = diagnose(slowDb, readings, NOW);
    assert.deepEqual(causeOf(fresh, 'restart').for, ['The kiosk server started again at 11:57 am.']);
    assert.deepEqual(fresh.unknown, ['No readings from the kiosk server from 11:50 am to 11:58 am, when it restarted.']);
});

test('a quick restart with no reading missed still leaves the old process\'s last moments unknown', () => {
    const readings = quiet();
    readings.kiosk = series({ pid: 20, to: -180 }).concat(series({ pid: 21, started: new Date(O - 165 * 1000).toISOString(), from: -150 }));
    const result = diagnose(slowDb, readings, NOW);
    assert.deepEqual(result.unknown, ['No readings from the kiosk server for under a minute at 11:57 am, when it restarted.']);
    assert.deepEqual(verdicts(result), {
        pool: 'not seen in the readings kept', blocked: 'not seen in the readings kept',
        busy: 'not seen in the readings kept', restart: 'seen'
    });
});

test('no readings at all leave every cause not known; an unreadable file is said as such', () => {
    const none = diagnose(slowDb, { admin: [], kiosk: [] }, NOW);
    assert.deepEqual(verdicts(none), { pool: 'not known', blocked: 'not known', busy: 'not known', restart: 'not known' });
    assert.deepEqual(none.unknown, ['No readings from the admin server were kept for this time.', 'No readings from the kiosk server were kept for this time.']);
    const unreadable = diagnose(slowDb, { admin: null, kiosk: series({ pid: 20 }) }, NOW);
    assert.deepEqual(unreadable.unknown, ["The admin server's readings could not be read."]);
    assert.equal(causeOf(unreadable, 'busy').verdict, 'not seen in the readings kept');
});

test('readings outside the 10 minutes before to 2 minutes after are left out', () => {
    const readings = quiet();
    readings.admin = series({ from: -900, change: (s) => (s === -900 || s === 150 ? { loopMaxMs: 5000, cpu: 99 } : {}) }).concat(series({ from: 150, to: 150, change: () => ({ loopMaxMs: 5000 }) }));
    const result = diagnose(slowDb, readings, NOW);
    assert.equal(causeOf(result, 'blocked').verdict, 'not seen');
    assert.equal(result.readings.admin, 25);
});

test('a memory incident: the servers\' share of the PC and their own memory limit', () => {
    const small = diagnose(memorySpike, quiet(), NOW);
    // memory is read once per reading, so even with every reading kept a rise between two of them cannot be ruled out
    assert.equal(small.complete, true);
    assert.deepEqual(verdicts(small), { memoryShare: 'not seen in the readings kept', heap: 'not seen in the readings kept' });
    assert.equal(causeOf(small, 'memoryShare').against[0], 'Their highest readings were admin server 200 MB and kiosk server 200 MB. ' +
        "Even if those came at the same moment, together that is at most 3% of the PC's 16 GB. Memory is read once per reading, so a rise between readings would not show.");
    assert.match(causeOf(small, 'heap').against.at(-1), /Heap use is read once per reading, so a rise between readings would not show\.$/);
    const readings = quiet();
    readings.admin = series({ change: (s) => (s === 60 ? { rssMb: 5000, heapMb: 3900 } : {}) });
    const big = diagnose(memorySpike, readings, NOW);
    assert.deepEqual(verdicts(big), { memoryShare: 'seen', heap: 'seen' });
    assert.equal(causeOf(big, 'heap').for[0], 'The admin server used 3900 MB of its 4096 MB limit at 12:01 pm.');
    // one server's own reading is enough; the pair with the kiosk server's reading is not needed for it
    assert.deepEqual(causeOf(big, 'memoryShare').for, ["The admin server alone used 5000 MB at 12:01 pm: 30% of the PC's 16 GB."]);
    // between a tenth and a quarter is not called either way
    readings.admin = series({ change: (s) => (s === 60 ? { rssMb: 2500 } : {}) });
    const middle = causeOf(diagnose(memorySpike, readings, NOW), 'memoryShare');
    assert.equal(middle.verdict, 'not known');
    assert.match(middle.unknown[0], /at most 17% of the PC's 16 GB\. That is neither most nor a small part of it\.$/);
});

test('two highest readings from different moments are only an upper limit, never "seen"', () => {
    // memory: 3000 MB each, a minute apart, on a 16 GB PC. Added up that is 37%, but no moment had more than 3200 MB
    const memory = {
        admin: series({ change: (s) => (s === 0 ? { rssMb: 3000 } : {}) }),
        kiosk: series({ pid: 20, change: (s) => (s === 60 ? { rssMb: 3000 } : {}) })
    };
    const mem = causeOf(diagnose(memorySpike, memory, NOW), 'memoryShare');
    assert.equal(mem.verdict, 'not known');
    assert.deepEqual(mem.unknown, [
        'Their highest readings were admin server 3000 MB and kiosk server 3000 MB. ' +
        "Even if those came at the same moment, together that is at most 37% of the PC's 16 GB. That is only the most these readings can add up to: the most they show for certain is 18%."
    ]);
    // CPU: 60% of one core each, a minute apart, on 4 cores, and nothing the rest of the time
    const flat = (at) => (s) => ({ cores: 4, cpu: s === at ? 60 : 0 });
    const cpu = causeOf(diagnose(cpuSpike, { admin: series({ change: flat(0) }), kiosk: series({ pid: 20, change: flat(60) }) }, NOW), 'cpuShare');
    assert.equal(cpu.verdict, 'not known');
    assert.match(cpu.unknown[0], /at most 31% of the PC's 4 logical processors\. That is only the most these readings can add up to: the most they show for certain is 14%\.$/);
    // the two at 3000 MB, read 5 s apart: about 37% together, but memory read at two moments is close, not seen
    memory.kiosk = series({ pid: 20, change: (s) => ({ at: new Date(O + s * 1000 + 5000).toISOString(), rssMb: s === 0 ? 3000 : 200 }) });
    const together = causeOf(diagnose(memorySpike, memory, NOW), 'memoryShare');
    assert.equal(together.verdict, 'not known');
    assert.deepEqual(together.for, []);
    assert.equal(together.unknown[0], "In readings saved 5.0 s apart (up to 12:00 pm), the two servers used about 6000 MB together: about 37% of the PC's 16 GB. " +
        'The two were not read at the same moment, so this is close, not certain.');
    // the same at one saved moment is still two readings, each taken a little before it was saved
    memory.kiosk = series({ pid: 20, change: (s) => (s === 0 ? { rssMb: 3000 } : {}) });
    const sameAt = causeOf(diagnose(memorySpike, memory, NOW), 'memoryShare');
    assert.equal(sameAt.verdict, 'not known');
    assert.match(sameAt.unknown[0], /^In readings saved less than a second apart \(up to 12:00 pm\), the two servers used about 6000 MB together/);
    // with only one server's readings the other's share is unknown, so a small one is not ruled out
    const alone = causeOf(diagnose(memorySpike, { admin: series(), kiosk: [] }, NOW), 'memoryShare');
    assert.equal(alone.verdict, 'not known');
    assert.deepEqual(alone.unknown, ["Only the admin server has readings of this. Its highest was 200 MB: 1% of the PC's 16 GB."]);
});

test('readings on time that lack the numbers a cause needs leave it unproven and the readings not complete', () => {
    const readings = quiet();
    readings.admin = series({ change: () => ({ cpu: null, loopMaxMs: undefined }) });
    const result = diagnose(slowDb, readings, NOW);
    assert.equal(result.complete, false);
    assert.equal(causeOf(result, 'blocked').verdict, 'not seen in the readings kept');
    assert.equal(causeOf(result, 'busy').verdict, 'not seen in the readings kept');
    assert.deepEqual(causeOf(result, 'blocked').unknown, ["None of the admin server's readings kept has a usable figure for how late its timers ran."]);
    assert.deepEqual(causeOf(result, 'busy').unknown, ["None of the admin server's readings kept has a usable figure for CPU use."]);
    assert.equal(causeOf(result, 'pool').verdict, 'not seen');
    // a few lines without it are counted
    readings.admin = series({ change: (s) => (s >= 0 ? { cpu: null } : {}) });
    assert.deepEqual(causeOf(diagnose(slowDb, readings, NOW), 'busy').unknown, ["5 of the admin server's 25 readings kept have no usable figure for CPU use."]);
});

test('a CPU incident: a full core is counted per server, and the PC share needs the core count', () => {
    const readings = quiet();
    readings.admin = series({ change: (s) => (s >= 0 && s <= 60 ? { cpu: 95 } : {}) });
    const result = diagnose(cpuSpike, readings, NOW);
    assert.deepEqual(causeOf(result, 'busy').for, ["The admin server's process used 90% or more of one core's worth of CPU time " +
        '(all its threads together, averaged over each reading) in 3 of its readings.']);
    assert.equal(causeOf(result, 'cpuShare').verdict, 'not known'); // 100% of one core out of 8 cores is 13%
    readings.admin = series({ change: () => ({ cores: null }) });
    readings.kiosk = series({ pid: 20, change: () => ({ cores: null }) });
    const noSize = causeOf(diagnose(cpuSpike, readings, NOW), 'cpuShare');
    assert.deepEqual([noSize.for, noSize.against, noSize.verdict], [[], [], 'not known']);
    // a core count below one is no size either: it must not make every share look tiny
    readings.admin = series({ change: () => ({ cores: -8 }) });
    readings.kiosk = series({ pid: 20, change: () => ({ cores: 0 }) });
    const badSize = causeOf(diagnose(cpuSpike, readings, NOW), 'cpuShare');
    assert.deepEqual([badSize.for, badSize.against, badSize.verdict], [[], [], 'not known']);
});

test('an incident that opened a moment ago is read up to now, not 2 minutes ahead', () => {
    const result = diagnose(slowDb, { admin: series({ to: 0 }), kiosk: series({ pid: 20, to: 0 }) }, O + 20 * 1000);
    assert.equal(result.to, new Date(O + 20 * 1000).toISOString());
    // the 20 s since the last readings are not covered yet, but nothing is missing: the next readings are not due
    assert.equal(result.complete, false);
    assert.deepEqual(result.unknown, [
        "The admin server's next reading, for the time after 12:00 pm, had not come yet.",
        "The kiosk server's next reading, for the time after 12:00 pm, had not come yet."
    ]);
    assert.equal(causeOf(result, 'blocked').verdict, 'not seen in the readings kept');
    // 40 s after the admin server's last reading its next one (due after 30 s) is missing; the kiosk server's is not due
    const late = diagnose(slowDb, { admin: series({ to: 0 }), kiosk: series({ pid: 20, to: 30 }) }, O + 40 * 1000);
    assert.deepEqual(late.unknown, [
        'No readings from the admin server for under a minute at 12:00 pm: it was stopped, blocked, the PC was asleep, or a reading could not be saved.',
        "The kiosk server's next reading, for the time after 12:00 pm, had not come yet."
    ]);
});

test('a reading saved after the window covers its end, and a line saved before the change is read the old way', () => {
    // readings saved 20 s after each 30 s step: the one at 12:02:20 pm covers 12:01:50 to 12:02:20, past the window's
    // 12:02 pm end, so it is the window's last reading; the one at 12:02:50 pm starts after the end and is left out
    const shifted = (s) => ({ at: new Date(O + s * 1000 + 20000).toISOString() });
    const result = diagnose(slowDb, { admin: series({ from: -630, to: 150, change: shifted }), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(result.complete, true);
    assert.equal(result.readings.admin, 25);
    // without it the last 10 s of the window are not covered
    const cut = diagnose(slowDb, { admin: series({ from: -630, to: 90, change: shifted }), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(cut.complete, false);
    // old lines on a quiet PC: nothing pending and memory still only "not seen in the readings kept". Each old line only
    // covers the 30 s before it by its step, not by a measured span, so the window is never complete with them
    const old = diagnose(memorySpike, { admin: series({ old: true }), kiosk: series({ pid: 20, old: true }) }, NOW);
    assert.equal(old.complete, false);
    assert.deepEqual(old.unknown, [
        "25 of the admin server's readings kept were saved before readings kept the time each one measured, so they cannot show for certain that no time between them was missed.",
        "25 of the kiosk server's readings kept were saved before readings kept the time each one measured, so they cannot show for certain that no time between them was missed."
    ]);
    assert.equal(causeOf(old, 'memoryShare').verdict, 'not seen in the readings kept');
});

test('old lines 60 s apart leave a hole: each one covers only the 30 s step before it', () => {
    // up to 75 s between old lines used to count as covered, so a block in the 30 s with no reading read as not seen
    const gap = diagnose(slowDb, { admin: series({ old: true, skip: [[-30, -30]] }), kiosk: series({ pid: 20, old: true }) }, NOW);
    assert.equal(gap.complete, false);
    assert.match(gap.unknown[0], /^No readings from the admin server from 11:59 am to 12:00 pm/);
    assert.equal(causeOf(gap, 'blocked').verdict, 'not seen in the readings kept');
    // old lines that stop 60 s before the window ends leave its end uncovered
    const tail = diagnose(slowDb, { admin: series({ old: true, to: 60 }), kiosk: series({ pid: 20, old: true }) }, NOW);
    assert.match(tail.unknown[0], /^No readings from the admin server from 12:01 pm to 12:02 pm/);
    // old lines have no timer to check a start time against, so their saved start still shows a restart
    const restartedAt = new Date(O - 150 * 1000).toISOString();
    const restart = diagnose(slowDb, {
        admin: series({ old: true }),
        kiosk: series({ pid: 20, old: true, to: -210 }).concat(series({ pid: 21, old: true, started: restartedAt, from: -120 }))
    }, NOW);
    assert.deepEqual(causeOf(restart, 'restart').for, ['The kiosk server started again at 11:57 am.']);
    const fresh = diagnose(slowDb, { admin: series({ old: true }), kiosk: series({ pid: 21, old: true, started: restartedAt, from: -120 }) }, NOW);
    assert.deepEqual(causeOf(fresh, 'restart').for, ['The kiosk server started again at 11:57 am.']);
});

test('a PC clock set back inside the window pairs no readings, so readings minutes apart are never one moment', () => {
    // the admin server's readings after 11:55 am are saved 2 minutes early by the PC clock; read back in clock order as
    // readWindow does. Its busy reading of 11:57:30 am then has the same time as the kiosk server's busy one of 11:55:30 am
    const back = (s) => (s > -300 ? { at: new Date(O + (s - 120) * 1000).toISOString() } : {});
    const busy = (s) => ({ cpu: 150, cpuMs: 45000, ...(s > -300 ? back(s) : {}) });
    const byTime = (lines) => lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const readings = {
        admin: byTime(series({ change: (s) => (s === -150 ? busy(s) : back(s)) })),
        kiosk: series({ pid: 20, change: (s) => (s === -270 ? { cpu: 150, cpuMs: 45000 } : {}) })
    };
    const result = diagnose(cpuSpike, readings, NOW);
    assert.equal(result.unknown.some((t) => /clock/.test(t)), true);
    const share = causeOf(result, 'cpuShare');
    assert.notEqual(share.verdict, 'seen');
    assert.deepEqual(share.for, []);
});

test('a small clock change makes a pair of the two servers\' readings longer, never a higher share', () => {
    // the PC clock goes 4.5 s back just after 11:55 am, too little to count as a clock change. The admin server's busy
    // reading of 11:55:30 am is saved at 11:55:25.5 am, and the kiosk server's, taken 8 s before it, looks 3.5 s apart.
    // Each used 35.1 s of CPU time in its 30 s. Over the 38 s their two spans really cover, together that is 23% of
    // 8 logical processors, under the 25% a seen share needs; matched by the clock alone it looked like 26%
    const step = (s) => (s > -300 ? { at: new Date(O + s * 1000 - 4500).toISOString() } : {});
    const busy = (s) => (s === -270 ? { cpu: 117, cpuMs: 35100 } : {});
    const early = (s) => ({ at: new Date(O + (s - 8) * 1000).toISOString(), mono: O + (s - 8) * 1000 - Date.parse(STARTED) });
    const readings = {
        admin: series({ to: 150, change: (s) => ({ ...step(s), ...busy(s) }) }),
        kiosk: series({ pid: 20, to: 150, change: (s) => ({ ...early(s), ...busy(s) }) })
    };
    const result = diagnose(cpuSpike, readings, NOW);
    assert.equal(result.complete, true);
    const share = causeOf(result, 'cpuShare');
    assert.notEqual(share.verdict, 'seen');
    assert.deepEqual(share.for, []);
    assert.match(share.unknown[0], /the most they show for certain is 23%\.$/);
});

test('a server that started again inside the window pairs none of its readings with the other server\'s', () => {
    // the kiosk server's process stops after 11:54:30 am and a new one starts at 11:55:10 am. Across two processes the
    // PC's clock cannot be checked, so the new one's busy reading is not matched with the admin server's busy one
    const busy = { cpu: 117, cpuMs: 40000 };
    const fresh = series({ pid: 21, started: '2026-12-17T03:55:10.000Z', from: -265, to: 125, change: (s) => (s === -265 ? { ...busy, spanMs: 25000 } : {}) });
    const readings = {
        admin: series({ change: (s) => (s === -270 ? busy : {}) }),
        kiosk: [...series({ pid: 20, to: -330 }), ...fresh]
    };
    const result = diagnose(cpuSpike, readings, NOW);
    assert.equal(result.complete, false);
    const share = causeOf(result, 'cpuShare');
    assert.notEqual(share.verdict, 'seen');
    assert.deepEqual(share.for, []);
});

test('a reading taken 1.2 s late leaves a block not ruled out, even with every reading kept', () => {
    // the delay figure misses a block that starts just before a reading is due: the only sign is that the reading came
    // late, and the timer then runs that much later for every reading after it
    const lateBy = (ms) => (s) => (s >= -270 ? {
        at: new Date(O + s * 1000 + ms).toISOString(), mono: O + s * 1000 + ms - Date.parse(STARTED), ...(s === -270 ? { spanMs: 30000 + ms } : {})
    } : {});
    const held = diagnose(slowDb, { admin: series({ change: lateBy(1200) }), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(held.complete, true);
    const blocked = causeOf(held, 'blocked');
    assert.equal(blocked.verdict, 'not seen in the readings kept');
    assert.deepEqual(blocked.unknown, ["The admin server's reading up to 11:55 am came 1.2 s later than its usual 30 s, so something held the server up for about that long around then. " +
        'A block that starts just before a reading can be missed by the delay figure, so a block is not ruled out.']);
    // half a second late is a slow timer, too short to hide a block of a second
    assert.equal(causeOf(diagnose(slowDb, { admin: series({ change: lateBy(500) }), kiosk: series({ pid: 20 }) }, NOW), 'blocked').verdict, 'not seen');
});

test('a window whose end lies after the last reading is not covered there, however short the time', () => {
    // readings saved 2 s before each step: the last one, at 12:01:58 pm, leaves the 2 s up to the 12:02 pm end unread
    const early = (s) => ({ at: new Date(O + s * 1000 - 2000).toISOString() });
    const cut = diagnose(slowDb, { admin: series({ change: early }), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(cut.complete, false);
    assert.match(cut.unknown[0], /^No readings from the admin server from 12:01 pm to 12:02 pm/);
    // the first reading after the window's 11:50 am start must reach back to it: 1 s short is a hole too
    const late = (s) => (s === -570 ? { spanMs: 29000 } : {});
    const start = diagnose(slowDb, { admin: series({ from: -570, change: late }), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(start.complete, false);
    assert.match(start.unknown[0], /^No readings from the admin server for under a minute at 11:50 am/);
    // a first reading that reaches back to the start but for rounding (a few ms) leaves no hole
    const round = (s) => (s === -570 ? { spanMs: 29990 } : {});
    assert.equal(diagnose(slowDb, { admin: series({ from: -570, change: round }), kiosk: series({ pid: 20 }) }, NOW).complete, true);
});

test('a pool the readings did not watch for the whole time leaves pool waits not known', () => {
    // a pool made at 11:58 am is in limits from then on, but the readings watch it only from the reading after
    const late = (s) => (s >= -120 ? { limits: { main: 10, emailLookup: 1 }, watched: s === -120 ? ['main'] : ['main', 'emailLookup'] } : {});
    const result = diagnose(slowDb, { admin: series(), kiosk: series({ pid: 20, change: late }) }, NOW);
    const pool = causeOf(result, 'pool');
    assert.equal(pool.verdict, 'not seen in the readings kept');
    assert.deepEqual(pool.unknown, ["1 of the kiosk server's readings kept did not count the waits of every database pool for their whole time."]);
    assert.equal(diagnose(slowDb, quiet(), NOW).complete, true);
    // lines with no list of watched pools say nothing about any pool
    const none = diagnose(slowDb, { admin: series(), kiosk: series({ pid: 20, change: () => ({ watched: undefined }) }) }, NOW);
    assert.equal(causeOf(none, 'pool').verdict, 'not seen in the readings kept');
});

test('a figure from a reading that partly covers time outside the window is never seen for the incident', () => {
    // readings saved 29 s after each step: the last one kept, at 12:02:29 pm, covers 12:01:59 to 12:02:29 pm, so only its
    // first second lies inside the window. Its block, its CPU use and its memory may all come from after the window's end
    const shift = (ms, at, extra) => (s) => ({ at: new Date(O + s * 1000 + ms).toISOString(), ...(s === at ? extra : {}) });
    const late = { rssMb: 8000, loopMaxMs: 5000, cpu: 100, cpuMs: 30000 };
    const after = { admin: series({ change: shift(29000, 120, late) }), kiosk: series({ pid: 20 }) };
    const req = diagnose(slowDb, after, NOW);
    assert.equal(req.complete, true);
    assert.equal(req.readings.admin, 25);
    const blocked = causeOf(req, 'blocked');
    assert.deepEqual([blocked.for, blocked.against, blocked.verdict], [[], [], 'not known']);
    assert.equal(blocked.unknown[0], 'The admin server could not answer anything for 5.0 s (in the 30 s up to 12:02 pm), ' +
        "but part of that reading's time lies outside this window, so the block may have come before or after it.");
    const busy = causeOf(req, 'busy');
    assert.deepEqual([busy.for, busy.verdict], [[], 'not known']);
    assert.deepEqual(causeOf(diagnose(memorySpike, after, NOW), 'memoryShare').for, []);
    assert.deepEqual(causeOf(diagnose(cpuSpike, after, NOW), 'cpuShare').for, []);
    // the start: a reading 1 ms after 11:50 am covers 29.999 s before the window, so its block may be from then
    const start = diagnose(slowDb, { admin: series({ change: shift(1, -600, { loopMaxMs: 5000 }) }), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(start.complete, true);
    assert.deepEqual(causeOf(start, 'blocked').for, []);
    assert.equal(causeOf(start, 'blocked').verdict, 'not known');
    // a quiet reading at the edge still counts against: the part of its time inside the window had no block either
    assert.equal(causeOf(diagnose(slowDb, { admin: series({ change: shift(29000, 120, {}) }), kiosk: series({ pid: 20 }) }, NOW), 'blocked').verdict, 'not seen');
});

test('each reading is put against the PC size it read itself, and an upper limit against the smallest size read', () => {
    // the admin server used 3000 MB on a PC its readings call 16 GB, and the kiosk server's last reading says 8 GB
    const memory = {
        admin: series({ change: (s) => (s === 0 ? { rssMb: 3000 } : {}) }),
        kiosk: series({ pid: 20, change: (s) => (s === 120 ? { pcMemMb: 8192 } : {}) })
    };
    const mem = causeOf(diagnose(memorySpike, memory, NOW), 'memoryShare');
    assert.deepEqual([mem.for, mem.verdict], [[], 'not known']);
    assert.deepEqual(mem.unknown, ['Their highest readings were admin server 3000 MB and kiosk server 200 MB. ' +
        "Even if those came at the same moment, together that is at most 40% of the PC's 8 GB. That is only the most these readings can add up to: the most they show for certain is 18%."]);
    // CPU: the kiosk server's last reading says 16 logical processors and every other one 8
    const cpu = causeOf(diagnose(cpuSpike, {
        admin: series({ change: (s) => (s === 0 ? { cpu: 100 } : {}) }),
        kiosk: series({ pid: 20, change: (s) => (s === 120 ? { cores: 16 } : {}) })
    }, NOW), 'cpuShare');
    assert.deepEqual([cpu.against, cpu.verdict], [[], 'not known']);
    // true is not a size: read as 1 MB it made any memory use look like the whole PC
    const flag = () => ({ pcMemMb: true });
    const bool = causeOf(diagnose(memorySpike, { admin: series({ change: flag }), kiosk: series({ pid: 20, change: flag }) }, NOW), 'memoryShare');
    assert.deepEqual([bool.for, bool.verdict], [[], 'not known']);
});

test('a share said as "at least" is rounded down, and one said as "at most" is rounded up', () => {
    // on 2 logical processors each server used 7.684 s of CPU time in the same 30 s: together 25.6% of the PC
    const pair = (s) => ({ cores: 2, ...(s === 0 ? { cpu: 25.6, cpuMs: 7684 } : {}) });
    const share = causeOf(diagnose(cpuSpike, { admin: series({ change: pair }), kiosk: series({ pid: 20, change: pair }) }, NOW), 'cpuShare');
    assert.deepEqual(share.for, ["Over the 30 s up to 12:00 pm, the two servers together used at least 25% of the PC's 2 logical processors on average."]);
});

test('readings of two processes saved side by side, or one reading saved twice, are not counted as more', () => {
    // a second admin server sharing the same data folder saves its readings between the first one's
    const other = series({ pid: 11, started: '2026-12-17T02:00:00.000Z', change: (s) => ({ at: new Date(O + s * 1000 + 15000).toISOString() }) });
    const byTime = (lines) => lines.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const mixed = diagnose(slowDb, { admin: byTime([...series(), ...other]), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(mixed.complete, false);
    assert.deepEqual(causeOf(mixed, 'restart').for, []);
    assert.equal(causeOf(mixed, 'restart').verdict, 'not known');
    assert.equal(mixed.unknown[0], "The admin server's readings come from more than one of its processes saved side by side, so they cannot show what happened in order.");
    // the same reading saved again with its time written another way, or with its timer 1 ms on: its 3 waits count once
    const waits = series({ change: (s) => (s === 0 ? { queued: { main: 3 } } : {}) });
    const i = waits.findIndex((l) => l.at === OPENED);
    for (const copy of [{ ...waits[i], at: OPENED.replace('.000Z', 'Z') }, { ...waits[i], mono: waits[i].mono + 1 }]) {
        const pool = causeOf(diagnose(slowDb, { admin: [...waits.slice(0, i + 1), copy, ...waits.slice(i + 1)], kiosk: series({ pid: 20 }) }, NOW), 'pool');
        assert.match(pool.for[0], /^3 requests in the admin server had to wait/);
    }
    // a second copy of that reading with other figures: which copy is right is not known, so the window is not complete
    const differ = diagnose(slowDb, { admin: [...waits.slice(0, i + 1), { ...waits[i], queued: { main: 7 } }, ...waits.slice(i + 1)], kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(differ.complete, false);
    assert.deepEqual(differ.unknown, [
        'No readings from the admin server from 11:59 am to 12:00 pm: readings were taken then, but were not saved or could not be read.',
        "1 of the admin server's readings was saved again with different figures, so it is not known which copy is right; none of the copies is used, and what happened in the time they cover is not known."
    ]);
    assert.deepEqual(diagnose(slowDb, quiet(), NaN), { used: false });
});

test('a longest delay just under a second, or CPU use averaged over a long reading, rules nothing out', () => {
    // the delay figure can read a 1 s block up to 40 ms short, so 965 ms does not show there was none
    const delay = (ms) => causeOf(diagnose(slowDb, { admin: series({ change: (s) => (s === 0 ? { loopMaxMs: ms } : {}) }), kiosk: series({ pid: 20 }) }, NOW), 'blocked');
    assert.deepEqual([delay(965).against, delay(965).verdict], [[], 'not known']);
    assert.equal(delay(965).unknown[0], 'The longest delay was 965 ms (admin server). The delay figure can read a block up to 50 ms short, so a block of 1.0 s is not ruled out.');
    assert.equal(delay(940).verdict, 'not seen');
    // no reading saved for 4.5 minutes and then one covering 5 minutes (clocks agree): its CPU use is a 5 minute average
    const long = series({ skip: [[-270, -30]], change: (s) => (s === 0 ? { spanMs: 300000 } : {}) });
    const cpu = diagnose(cpuSpike, { admin: long, kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(cpu.complete, true);
    for (const key of ['busy', 'cpuShare']) {
        assert.equal(causeOf(cpu, key).verdict, 'not seen in the readings kept');
        assert.equal(causeOf(cpu, key).unknown.at(-1), "1 of the admin server's readings kept averaged CPU use over more than 35 s, so a busy stretch inside it would barely show.");
    }
});

test('forIncident reads the day files, takes a database Date, and skips kinds the readings cannot explain', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-diagnosis-'));
    try {
        const lines = series({ change: (s) => (s === 30 ? { loopMaxMs: 2500 } : {}) });
        fs.writeFileSync(path.join(dir, 'admin-2026-12-17.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
        const result = await forIncident({ ...slowDb, opened_at: new Date(OPENED) }, NOW, dir);
        assert.equal(result.used, true);
        assert.equal(causeOf(result, 'blocked').verdict, 'seen');
        assert.deepEqual(result.unknown, ['No readings from the kiosk server were kept for this time.']);
        assert.deepEqual(await forIncident({ detector: 'tablets', kind: 'offline', opened_at: OPENED }, NOW, dir), { used: false });
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
});

test('a reopened incident is read around its latest opening, not its first', async () => {
    // opened 12:00, resolved 12:05, opened again 12:25 and looked at 12:30. The row keeps opened_at 12:00 and has no resolved_at.
    const min = 60 * 1000;
    const incident = { ...slowDb, id: 7, resolved_at: null };
    const events = [
        { id: 1, type: 'opened', at: new Date(O).toISOString() },
        { id: 2, type: 'resolved', at: new Date(O + 5 * min).toISOString() },
        { id: 3, type: 'reopened', at: new Date(O + 25 * min).toISOString() }
    ];
    const at = O + 30 * min;
    const lines = series({ from: -600, to: 1800, change: (s) => (s === 1500 ? { loopMaxMs: 2500 } : {}) });
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-diagnosis-'));
    try {
        fs.writeFileSync(path.join(dir, 'admin-2026-12-17.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
        fs.writeFileSync(path.join(dir, 'kiosk-2026-12-17.jsonl'), series({ pid: 20, from: -600, to: 1800 }).map((l) => JSON.stringify(l)).join('\n') + '\n');
        const result = await forIncident(incident, at, dir, async (id) => (id === 7 ? events : []));
        assert.equal(result.reopened, true);
        assert.equal(result.started, new Date(O + 25 * min).toISOString());
        assert.deepEqual([result.from, result.to], [new Date(O + 15 * min).toISOString(), new Date(O + 27 * min).toISOString()]);
        assert.equal(causeOf(result, 'blocked').verdict, 'seen');
        assert.deepEqual([result.readings.admin, result.readings.kiosk], [25, 25]);
        // the fix is on the same history: its own start of the kiosk server is told as that
        const ran = [...events, { id: 4, type: 'fix', at: new Date(O + 1540000).toISOString(), detail: { fix: 'start-kiosk', attempt: 'a' } },
            { id: 5, type: 'fix-done', at: new Date(O + 1552000).toISOString(), detail: { fix: 'start-kiosk', ok: true, attempt: 'a' } }];
        const both = [...series({ pid: 20, from: -600, to: 1500 }), ...series({ pid: 21, started: new Date(O + 1545000).toISOString(), from: 1575, to: 1800 })];
        fs.writeFileSync(path.join(dir, 'kiosk-2026-12-17.jsonl'), both.map((l) => JSON.stringify(l)).join('\n') + '\n');
        assert.equal(causeOf(await forIncident(incident, at, dir, async () => ran), 'restart').byFix, true);
        // events that cannot be read: nothing is claimed
        assert.equal(await forIncident(incident, at, dir, async () => { throw new Error('no database'); }), null);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    // a reopening before the first opening or after the incident ended is not its latest start
    const resolved = { ...slowDb, resolved_at: new Date(O + 5 * min).toISOString() };
    for (const wrong of [O - min, O + 25 * min]) {
        const r = diagnose(resolved, quiet(), NOW, new Date(wrong).toISOString());
        assert.deepEqual([r.reopened, r.started, r.from], [false, OPENED, new Date(O - 10 * min).toISOString()]);
    }
});

test('a process already running, a clock set back, unreadable wait counts, a late copy and an empty window claim nothing', () => {
    const kiosk = series({ pid: 20 });
    // a second process that had started at 9:00 am takes over at 11:55 am: the readings switched, it did not restart then
    const switched = diagnose(slowDb, { admin: series({ to: -300 }).concat(series({ pid: 11, started: '2026-12-17T01:00:05.000Z', from: -270 })), kiosk }, NOW);
    assert.deepEqual([causeOf(switched, 'restart').for, causeOf(switched, 'restart').verdict], [[], 'not known']);
    assert.match(switched.unknown[0], /switch there to another of its processes, one already running since 9:00 am, so whether it restarted then is not known/);
    // one that started after the reading before is a restart, at its own start time
    const restarted = diagnose(slowDb, { admin: series({ to: -300 }).concat(series({ pid: 11, started: new Date(O - 290000).toISOString(), from: -270 })), kiosk }, NOW);
    assert.deepEqual(causeOf(restarted, 'restart').for, ['The admin server started again at 11:55 am.']);
    // the PC's clock set back about 5 minutes at 12:01 pm: a 3 s block really at 12:05 pm is labelled about 12:00 pm, inside
    // the window. Set back exactly 300 s, its time is the same as an earlier reading's, which is not a copy of it
    const real = series({ to: 420, change: (s) => (s === 300 ? { loopMaxMs: 3000 } : {}) });
    for (const by of [295, 300]) {
        const moved = real.map((l) => {
            const s = (Date.parse(l.at) - O) / 1000;
            return s > 60 ? { ...l, at: new Date(O + (s - by) * 1000).toISOString() } : l;
        }).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
        const back = causeOf(diagnose(slowDb, { admin: moved, kiosk }, NOW), 'blocked');
        assert.deepEqual([back.for, back.verdict], [[], 'not known']);
    }
    // a wait count that cannot be read: that reading's waits are not known, so no wait is ruled out
    for (const bad of [{ main: 'x' }, { main: -2 }, { main: 1.5 }]) {
        const r = diagnose(slowDb, { admin: series({ change: (s) => (s === 0 ? { queued: bad } : {}) }), kiosk }, NOW);
        assert.deepEqual([r.complete, causeOf(r, 'pool').against, causeOf(r, 'pool').verdict], [false, [], 'not known']);
    }
    // a copy of the window's last reading saved 40 s after the window with other figures still counts as saved twice
    const lines = series();
    const late = diagnose(slowDb, { admin: [...lines, { ...lines[lines.length - 1], at: new Date(O + 160000).toISOString(), queued: { main: 9 } }], kiosk }, NOW);
    assert.equal(late.complete, false);
    assert.ok(late.unknown.includes("1 of the admin server's readings was saved again with different figures, so it is not known which copy is right; none of the copies is used, and what happened in the time they cover is not known."));
    // no time to look at: the incident's start lies 10 minutes after now
    assert.deepEqual(diagnose(slowDb, { admin: series(), kiosk }, O - 10 * 60 * 1000), { used: false });
});

test('a change of the PC\'s clock seen in either server\'s readings, or a figure that cannot be true, never shows a cause as seen or ruled out', () => {
    const at = (s) => new Date(O + s * 1000).toISOString();
    const byAt = (a, b) => Date.parse(a.at) - Date.parse(b.at);
    // one reading taken at real s seconds from the opening, written with the time label the PC's clock gave it
    const reading = (real, label, extra = {}, pid = 10, startReal = -3 * 3600, started = STARTED) => ({
        at: at(label), pid, started, mono: Math.round((real - startReal) * 1000), spanMs: 30000, cpu: 5, cpuMs: 1500, rssMb: 200,
        heapMb: 60, heapLimitMb: 4096, loopP99Ms: 2, loopMaxMs: 10, pcMemMb: 16384, cores: 8, queued: {}, limits: { main: 10 },
        watched: ['main'], ...extra
    });
    // the admin server read every 30 s while the PC's clock was set back 300 s at real +60 s
    const back = (to, extraAt = () => ({})) => {
        const out = [];
        for (let s = -600; s <= to; s += 30) out.push(reading(s, s <= 60 ? s : s - 300, extraAt(s)));
        return out.sort(byAt);
    };
    const kiosk = series({ pid: 20, to: 150 });
    // memory near the heap limit really read 5 minutes after the opening, written as the opening itself
    let r = diagnose(memorySpike, { admin: back(420, (s) => (s === 300 ? { heapMb: 3900, rssMb: 8000 } : {})), kiosk }, NOW);
    assert.deepEqual([causeOf(r, 'heap').verdict, causeOf(r, 'memoryShare').verdict], ['not known', 'not known']);
    assert.ok(causeOf(r, 'heap').unknown.some((u) => u.includes("because the PC's clock was changed")));
    // the admin server started again 6 minutes after the opening, written as 1 minute after it
    const a = back(360);
    const b = [390, 420, 450].map((s) => reading(s, s - 300, s === 390 ? { spanMs: 24000 } : {}, 11, 365, at(65)));
    r = diagnose(slowDb, { admin: [...a, ...b].sort(byAt), kiosk }, NOW);
    assert.deepEqual(causeOf(r, 'restart').for, []);
    assert.ok(causeOf(r, 'restart').unknown.some((u) => u.includes('may have been before or after this window')));
    // a block in a new kiosk process after the change: only the admin server's readings show the change, and both read one clock
    const kb = [370, 400, 430, 460].map((s) => reading(s, s - 300, s === 400 ? { loopMaxMs: 3000, cpu: 95, cpuMs: 28500, queued: { main: 4 } } : {}, 21, 340, at(40)));
    r = diagnose(slowDb, { admin: back(420), kiosk: [...series({ pid: 20, to: 30 }), ...kb] }, NOW);
    assert.deepEqual(verdicts(r), { pool: 'not known', blocked: 'not known', busy: 'not known', restart: 'not known' });
    // the clock moved 4.9 s before every reading, each move under the 5 s allowed alone: a block 11 minutes before the
    // opening is written inside the window (moved back), or one inside it is written before it (moved forward)
    for (const [step, j, verdict] of [[-4.9, 1, 'not known'], [4.9, 5, 'not known'], [0, 5, 'seen']]) {
        const each = (pid, block) => Array.from({ length: 33 }, (_, i) => {
            const real = 30 * i - 690;
            return reading(real, real + step * (i - 23), block && i === j ? { loopMaxMs: 3000 } : {}, pid);
        });
        r = diagnose(slowDb, { admin: each(10, true), kiosk: each(20, false) }, NOW);
        assert.equal(causeOf(r, 'blocked').verdict, verdict, `step ${step}`);
        assert.equal(r.complete, step === 0, `step ${step}`);
    }
    // older lines may each cover up to 35 s, so a block in the first one inside the window may lie wholly before it
    const old = [...series({ old: true, from: -604, to: -604 }), ...series({ old: true, from: -570, change: (s) => (s === -570 ? { loopMaxMs: 1500 } : {}) })];
    assert.equal(causeOf(diagnose(slowDb, { admin: old, kiosk }, NOW), 'blocked').verdict, 'not known');
    // a restart saved as the window's first second, whose first reading begins 300 ms inside the window: it may have come
    // just before or just inside the window. The same restart 2 s inside the window is seen
    for (const [into, verdict] of [[200, 'not known'], [2000, 'seen']]) {
        const startMs = O - 600000 + into;
        const fresh = series({ pid: 11, started: new Date(Math.round(startMs / 1000) * 1000).toISOString(), from: -570 })
            .map((l, i) => ({ ...l, mono: Date.parse(l.at) - startMs, spanMs: i ? 30000 : 30000 - into - 100 }));
        r = diagnose(slowDb, { admin: [...series({ to: -630 }), ...fresh], kiosk }, NOW);
        assert.equal(causeOf(r, 'restart').verdict, verdict, `${into} ms`);
        if (into === 200) assert.ok(causeOf(r, 'restart').unknown.some((u) => u.includes('saved to the nearest second')));
        // the missing start of the window is only put down to a restart when the restart is surely inside it
        assert.equal(r.unknown.some((u) => u.includes('when it restarted')), into === 2000, `${into} ms`);
    }
    // the line about the database check is for the database's own incident only
    const blocked = { admin: series({ change: (s) => (s === 0 ? { loopMaxMs: 3000 } : {}) }), kiosk };
    for (const other of [{ detector: 'logs', kind: 'new', opened_at: OPENED }, { detector: 'services', kind: 'down', subject: 'kiosk', opened_at: OPENED }]) {
        const cause = causeOf(diagnose(other, blocked, NOW), 'blocked');
        assert.equal(cause.verdict, 'seen');
        assert.ok(!cause.for.some((t) => t.includes('database check')), JSON.stringify(other));
    }
    // figures that cannot be true are read as missing, in every line or in one
    const every = (change) => ({ admin: series({ change: () => change }), kiosk: series({ pid: 20, change: () => change }) });
    const one = (change) => ({ admin: series({ change: (s) => (s === 0 ? change : {}) }), kiosk });
    for (const [incident, readings, key, verdict] of [
        [slowDb, every({ loopMaxMs: -1 }), 'blocked', 'not known'], [slowDb, every({ loopMaxMs: '-1' }), 'blocked', 'not known'],
        [slowDb, every({ queued: [] }), 'pool', 'not known'], [memorySpike, every({ heapMb: -1 }), 'heap', 'not known'],
        [cpuSpike, every({ cpu: -5 }), 'busy', 'not known'], [slowDb, one({ loopMaxMs: 1e9 }), 'blocked', 'not seen in the readings kept'],
        [memorySpike, one({ rssMb: 40000 }), 'memoryShare', 'not seen in the readings kept'],
        [cpuSpike, one({ cpu: 5000 }), 'cpuShare', 'not seen in the readings kept'], [cpuSpike, one({ cpu: 5000 }), 'busy', 'not seen in the readings kept'],
        [memorySpike, one({ heapLimitMb: 0 }), 'heap', 'not seen in the readings kept'], [memorySpike, one({ pcMemMb: 0 }), 'memoryShare', 'not seen in the readings kept'],
        [cpuSpike, one({ cores: 0 }), 'cpuShare', 'not seen in the readings kept']
    ]) {
        r = diagnose(incident, readings, NOW);
        assert.deepEqual([r.complete, causeOf(r, key).verdict], [false, verdict], `${key} ${JSON.stringify(readings.admin[20])}`);
    }
    assert.ok(causeOf(diagnose(slowDb, every({ loopMaxMs: -1 }), NOW), 'blocked').unknown.includes("None of the admin server's readings kept has a usable figure for how late its timers ran."));
    // more CPU time than all the PC's logical processors give in the reading's span is never paired into a share
    assert.notEqual(causeOf(diagnose(cpuSpike, one({ cpuMs: 1e9 }), NOW), 'cpuShare').verdict, 'seen');
    // one reading saved twice, its time and its process's start time both written another way, counts its wait once
    const q = quiet();
    q.admin = q.admin.map((l) => (Date.parse(l.at) === O ? { ...l, queued: { main: 1 } } : l));
    q.admin.push({ ...q.admin.find((l) => Date.parse(l.at) === O), at: '2026-12-17T12:00:00.000+08:00', started: '2026-12-17T09:00:00+08:00' });
    assert.deepEqual(causeOf(diagnose(slowDb, { ...q, admin: q.admin.sort(byAt) }, NOW), 'pool').for,
        ['1 request in the admin server had to wait because all 10 connections of its main database pool were in use.']);
});

test('the PC\'s clock and the timer differing by a few ms each reading, back and forth, does not add up to a changed clock', () => {
    // each reading between the first and the last is 150 ms early or late against the timer, in turn: 300 ms each step,
    // over 6 s if the steps were added up without their signs, while the clock is never more than 300 ms off
    const odd = (s) => ((s + 600) / 30) % 2 === 1;
    const jitter = (s) => (s > -600 && s < 120 ? (odd(s) ? 150 : -150) : 0);
    // both servers have the reading after the window's end too, as a real file does
    const admin = series({ to: 150, change: (s) => ({ at: new Date(O + s * 1000 + jitter(s)).toISOString(), ...(s === -300 ? { loopMaxMs: 3000 } : {}) }) });
    const r = diagnose(slowDb, { admin, kiosk: series({ pid: 20, to: 150 }) }, NOW);
    assert.equal(causeOf(r, 'blocked').verdict, 'seen');
    assert.equal(r.complete, true);
    // the same steps with the readings 3 s later: a block in the reading whose span starts 3 s inside the window is still
    // inside it, because the clock was never more than 300 ms off
    const step = (s) => Math.round((s + 597) / 30);
    const later = series({ from: -597, change: (s) => ({
        at: new Date(O + s * 1000 + (s > -597 && s < 123 ? (step(s) % 2 ? 150 : -150) : 0)).toISOString(), ...(s === -567 ? { loopMaxMs: 3000 } : {})
    }) });
    assert.equal(causeOf(diagnose(slowDb, { admin: later, kiosk: series({ pid: 20 }) }, NOW), 'blocked').verdict, 'seen');
});

test('a restart that gets the same process number again is still a restart, not a change of the clock', () => {
    const readings = quiet();
    const restartedAt = new Date(O - 150 * 1000).toISOString();
    readings.kiosk = series({ pid: 20, to: -210 }).concat(series({ pid: 20, started: restartedAt, from: -120 }));
    const result = diagnose(slowDb, readings, NOW);
    assert.deepEqual(causeOf(result, 'restart').for, ['The kiosk server started again at 11:57 am.']);
    assert.deepEqual(result.unknown, ['No readings from the kiosk server from 11:56 am to 11:58 am, when it restarted.']);
});

test('a reading that covers more time than its process had run, or none, cannot be true and leaves the window open', () => {
    const bad = (count) => `${count} of the admin server's readings kept covers more time than the server had been running, ` +
        'or none, so those figures cannot be true and the time they stand for is not known.';
    // one reading of a process that had run 100 s claims to cover far more: before, it covered the whole window and hid the
    // start. Its start time and timer are figures of that reading too, so they show neither a start nor that it ran before
    const end = O + 120 * 1000;
    const [line] = series({ started: new Date(end - 100 * 1000).toISOString(), from: 120, to: 120, change: () => ({ spanMs: 1e9 }) });
    const result = diagnose(slowDb, { admin: [line], kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(result.complete, false);
    assert.equal(verdicts(result).restart, 'not known');
    assert.deepEqual(causeOf(result, 'restart').unknown, ["Every reading of the admin server's first process holds figures that cannot be true, so whether it started inside this window is not known."]);
    assert.deepEqual(result.unknown, ['No readings from the admin server from 11:50 am to 12:01 pm: it was stopped, blocked, the PC was asleep, or a reading could not be saved.', bad(1)]);
    // a damaged first reading (its timer says the process ran for days) of a process that started inside the window: the
    // usable readings after it show the start
    const startAt = O - 300 * 1000;
    const late = diagnose(slowDb, {
        admin: series(),
        kiosk: series({ pid: 20, started: new Date(startAt).toISOString(), from: -270, change: (s) => (s === -270 ? { spanMs: 9e9, mono: 5e9 } : {}) })
    }, NOW);
    assert.deepEqual(causeOf(late, 'restart').for, ['The kiosk server started again at 11:55 am.']);
    // and one from a process that ran long before: the usable readings show that too, so no start is left open
    const before = diagnose(slowDb, { admin: series(), kiosk: series({ pid: 20, change: (s) => (s === -600 ? { spanMs: 9e9, mono: 1 } : {}) }) }, NOW);
    assert.equal(verdicts(before).restart, 'not seen in the readings kept');
    assert.deepEqual(causeOf(before, 'restart').unknown, []);
    // a first process with only damaged readings, then another process: the other one's readings say nothing about the first
    const switched = diagnose(slowDb, {
        admin: series(),
        kiosk: [...series({ pid: 20, to: -330, change: () => ({ spanMs: 9e9, mono: 5e9 }) }),
            ...series({ pid: 21, started: new Date(O - 280 * 1000).toISOString(), from: -270 })]
    }, NOW);
    assert.ok(causeOf(switched, 'restart').unknown.includes("Every reading of the kiosk server's first process holds figures that cannot be true, so whether it started inside this window is not known."));
    // a damaged first reading at the window's edge: the usable readings' timer agrees with the saved start, so the clock
    // was not changed, and only the rounding of the start leaves it open
    const fromMs = O - 600 * 1000;
    const edge = diagnose(slowDb, {
        admin: series(),
        kiosk: series({ pid: 20, started: new Date(fromMs - 600).toISOString(), from: -570,
            change: (s) => (s === -570 ? { spanMs: 9e9, mono: 5e9 } : { mono: O + s * 1000 - (fromMs + 300), spanMs: 30000 }) })
    }, NOW);
    assert.deepEqual(causeOf(edge, 'restart').unknown, ['The kiosk server started again at about 11:49 am, at the edge of this window, and its start ' +
        'time is saved to the nearest second, so that may have been just before or after it.']);
    // a span of nothing is not true either
    const none = diagnose(slowDb, { admin: series({ change: (s) => (s === 0 ? { spanMs: 0 } : {}) }), kiosk: series({ pid: 20 }) }, NOW);
    assert.equal(none.complete, false);
    assert.deepEqual(none.unknown, [bad(1)]);
});

test('readings of one process that leave even a fraction of a second between them uncovered are not complete', () => {
    const short = (spanMs) => diagnose(slowDb, { admin: series({ change: (s) => (s === -600 ? {} : { spanMs }) }), kiosk: series({ pid: 20 }) }, NOW);
    // the timer is kept to the ms, so a few ms either way is rounding
    assert.equal(short(29960).complete, true);
    for (const spanMs of [29900, 25100]) {
        const result = short(spanMs);
        assert.equal(result.complete, false, String(spanMs));
        assert.equal(result.unknown[0], 'No readings from the admin server for under a minute at 11:50 am: readings were taken then, but were not saved or could not be read.');
        // two holes in the same minute read the same, so each sentence shows once
        assert.equal(new Set(result.unknown).size, result.unknown.length);
    }
});

test('a start time that its own timer does not agree with cannot show a restart', () => {
    const startedAt = O - 570 * 1000;
    // the saved start is rounded to the second, so half a second either way is still a start inside the window
    const first = (by) => diagnose(slowDb, {
        admin: series({ started: new Date(startedAt).toISOString(), from: -510, change: (s) => ({ mono: O + s * 1000 - startedAt + by }) }),
        kiosk: series({ pid: 20 })
    }, NOW);
    for (const by of [499, -499]) assert.deepEqual(causeOf(first(by), 'restart').for, ['The admin server started again at 11:50 am.'], String(by));
    // further apart, the PC's clock was changed after the start
    const moved = (at, server = 'admin') => `The ${server} server's saved start time (${at}) and its own timer disagree, so the PC's clock was changed ` +
        'after it started, and whether it started inside this window is not known.';
    const result = first(1500);
    assert.equal(verdicts(result).restart, 'not known');
    assert.deepEqual(causeOf(result, 'restart').unknown, [moved('11:50 am')]);
    // a timer of an hour shows the process ran long before the window, whatever its saved start says
    const long = first(3600 * 1000);
    assert.equal(verdicts(long).restart, 'not seen in the readings kept');
    assert.deepEqual(causeOf(long, 'restart').unknown, []);
    // a saved start after the first reading (the clock was put back in that reading's span), or one that cannot be read,
    // while the timer puts the start inside the window
    for (const [started, line] of [[new Date(O + 300 * 1000).toISOString(), moved('12:05 pm', 'kiosk')],
        ['junk', "The kiosk server's first reading has no start time that can be read, so whether it started inside this window is not known."]]) {
        const boot = diagnose(slowDb, {
            admin: series(),
            kiosk: series({ pid: 20, started, from: -270, change: (s) => ({ mono: (s + 300) * 1000, spanMs: Math.min(30000, (s + 300) * 1000) }) })
        }, NOW);
        assert.equal(verdicts(boot).restart, 'not known', started);
        assert.deepEqual(causeOf(boot, 'restart').unknown, [line]);
    }
    // a reading saved before the timer was kept, with no start time that can be read, cannot rule out a start either
    const unread = diagnose(slowDb, { admin: series(), kiosk: series({ pid: 20, started: 'junk', old: true }) }, NOW);
    assert.equal(verdicts(unread).restart, 'not known');
    assert.deepEqual(causeOf(unread, 'restart').unknown, ["The kiosk server's first reading has no start time that can be read, so whether it started inside this window is not known."]);
    // a saved start 0.6 s before the window that agrees with the timer (0.9 s apart, a small time sync after the start),
    // while the timer puts the start 0.3 s inside it: the later of the two is used, so a start there is not ruled out
    const fromMs = O - 600 * 1000;
    const sync = diagnose(slowDb, {
        admin: series(),
        kiosk: series({ pid: 20, started: new Date(fromMs - 600).toISOString(), from: -570,
            change: (s) => ({ mono: O + s * 1000 - (fromMs + 300), spanMs: Math.min(30000, O + s * 1000 - (fromMs + 300)) }) })
    }, NOW);
    assert.equal(verdicts(sync).restart, 'not known');
    assert.deepEqual(causeOf(sync, 'restart').unknown, ['The kiosk server started again at about 11:49 am, at the edge of this window, and its start ' +
        'time is saved to the nearest second, so that may have been just before or after it.']);
    // a saved start long before the window, while the timer puts the start inside it (the clock was put back since)
    const back = diagnose(slowDb, {
        admin: series({ started: new Date(O - 2 * 3600 * 1000).toISOString(), from: -270, change: (s) => ({ mono: (s + 300) * 1000, spanMs: Math.min(30000, (s + 300) * 1000) }) }),
        kiosk: series({ pid: 20 })
    }, NOW);
    assert.equal(verdicts(back).restart, 'not known');
    assert.deepEqual(causeOf(back, 'restart').unknown, [moved('10:00 am')]);
    // a later process whose timer says it ran an hour before its saved start is not a restart that was seen
    const restartedAt = O - 150 * 1000;
    const later = diagnose(slowDb, {
        admin: series(),
        kiosk: series({ pid: 20, to: -210 }).concat(series({ pid: 21, started: new Date(restartedAt).toISOString(), from: -120,
            change: (s) => ({ mono: O + s * 1000 - restartedAt + 3600 * 1000 }) }))
    }, NOW);
    assert.equal(verdicts(later).restart, 'not known');
    assert.deepEqual(causeOf(later, 'restart').unknown,
        ['The kiosk server\'s readings switch to another of its processes whose saved start time and own timer disagree, so a restart there cannot be shown or ruled out.']);
    assert.deepEqual(later.unknown,
        ['No readings from the kiosk server from 11:56 am to 11:58 am: its readings switch there to another of its processes, whose saved start time and own timer disagree, so whether it restarted then is not known.']);
});

test('a reading whose span cannot be true gives no figures, and a span even 40 ms past its timer cannot be true', () => {
    const result = diagnose(slowDb, {
        admin: series(),
        kiosk: series({ pid: 20, change: (s) => (s === -480 ? { spanMs: 9e9, loopMaxMs: 5000, cpu: 95, queued: { main: 3 } } : {}) })
    }, NOW);
    assert.equal(verdicts(result).pool, 'not known');
    for (const key of ['pool', 'blocked', 'busy']) assert.deepEqual(causeOf(result, key).for, [], key);
    // a process that started 80 ms into the window: a first span reaching 40 ms before it began would hide that gap
    const startedAt = O - 600 * 1000 + 80;
    const edge = diagnose(slowDb, {
        admin: series(),
        kiosk: series({ pid: 20, started: new Date(startedAt).toISOString(), from: -570, change: (s) => (s === -570 ? { spanMs: 29960 } : {}) })
    }, NOW);
    assert.equal(edge.complete, false);
});

// the reading at s seconds saved as several copies, each with its own figures
const copies = (lines, s, ...figs) => lines.flatMap((l) => (Date.parse(l.at) === O + s * 1000 ? figs.map((f) => ({ ...l, ...f })) : [l]));
const savedAgain = (result) => result.unknown.filter((u) => u.includes('saved again with different figures'));
const BLOCK = { loopMaxMs: 1800, cpu: 0, cpuMs: 0 };

test('a reading saved again with other figures proves no cause and rules none out, whichever copy comes first', () => {
    const kiosk = series({ pid: 20 });
    const cpu = { cpu: 400, cpuMs: 120000 };
    const cases = [
        [slowDb, 'blocked', BLOCK],
        [slowDb, 'pool', { queued: { main: 3 } }],
        [cpuSpike, 'cpuShare', cpu],
        [cpuSpike, 'busy', cpu],
        [memorySpike, 'memoryShare', { rssMb: 9000 }],
        [memorySpike, 'heap', { heapMb: 3900 }]
    ];
    for (const [incident, key, fault] of cases) {
        // saved once, these figures do show the cause
        assert.equal(verdicts(diagnose(incident, { admin: copies(series(), 0, fault), kiosk }, NOW))[key], 'seen', key);
        for (const figs of [[fault, {}], [{}, fault]]) {
            // the other 24 readings are calm: they show nothing, and the time of the disputed one stays open
            const result = diagnose(incident, { admin: copies(series(), 0, ...figs), kiosk }, NOW);
            assert.deepEqual([causeOf(result, key).for, verdicts(result)[key], result.complete], [[], 'not seen in the readings kept', false], key);
            assert.equal(savedAgain(result).length, 1, key);
            // the disputed reading is the only one kept: then nothing is known, whichever copy was saved first
            const only = diagnose(incident, { admin: copies(series({ from: 0, to: 0 }), 0, ...figs), kiosk: [] }, NOW);
            assert.deepEqual([causeOf(only, key).for, verdicts(only)[key], only.complete], [[], 'not known', false], key);
            assert.equal(savedAgain(only).length, 1, key);
        }
    }
});

test('three copies where two agree, and a copy saved outside the window, still leave one disputed reading', () => {
    const kiosk = series({ pid: 20 });
    const disputed = (result) => [causeOf(result, 'blocked').for, verdicts(result).blocked, savedAgain(result).length, /^1 of the admin server's readings was saved again/.test(savedAgain(result)[0])];
    for (const figs of [[BLOCK, {}, BLOCK], [BLOCK, BLOCK, {}], [{}, BLOCK, BLOCK]]) {
        assert.deepEqual(disputed(diagnose(slowDb, { admin: copies(series(), 0, ...figs), kiosk }, NOW)), [[], 'not seen in the readings kept', 1, true]);
    }
    // the window's last reading shows the block, and a calm copy of it was saved 40 s after the window
    const calm = series();
    const late = { ...calm[calm.length - 1], at: new Date(O + 160000).toISOString() };
    assert.deepEqual(disputed(diagnose(slowDb, { admin: [...copies(calm, 120, BLOCK), late], kiosk }, NOW)), [[], 'not seen in the readings kept', 1, true]);
    // a copy saved before the window, with the other copy inside it: the block is in neither copy's place, first or second
    const early = { ...calm[1], at: new Date(O - 700000).toISOString() };
    for (const [first, second] of [[early, { ...calm[1], ...BLOCK }], [{ ...early, ...BLOCK }, calm[1]]]) {
        assert.deepEqual(disputed(diagnose(slowDb, { admin: [first, calm[0], second, ...calm.slice(2)], kiosk }, NOW)), [[], 'not seen in the readings kept', 1, true]);
    }
});

test('a restart shown only by a reading saved again with other figures is not seen, and later readings still show it', () => {
    const kiosk = series({ pid: 20 });
    const fresh = (to) => series({ pid: 11, started: new Date(O - 290000).toISOString(), from: -270, to });
    const twice = (lines) => copies(lines, -270, {}, { queued: { main: 2 } });
    // saved once, the new process's only reading shows the restart
    const once = diagnose(slowDb, { admin: [...series({ to: -300 }), ...fresh(-270)], kiosk }, NOW);
    assert.deepEqual(causeOf(once, 'restart').for, ['The admin server started again at 11:55 am.']);
    const only = diagnose(slowDb, { admin: [...series({ to: -300 }), ...twice(fresh(-270))], kiosk }, NOW);
    assert.deepEqual([causeOf(only, 'restart').for, verdicts(only).restart, only.complete], [[], 'not seen in the readings kept', false]);
    assert.equal(savedAgain(only).length, 1);
    // the new process's later readings were saved once: they show the restart on their own
    const later = diagnose(slowDb, { admin: [...series({ to: -300 }), ...twice(fresh(120))], kiosk }, NOW);
    assert.deepEqual([causeOf(later, 'restart').for, later.complete], [['The admin server started again at 11:55 am.'], false]);
    assert.equal(savedAgain(later).length, 1);
});

test('a reading saved again with other figures just outside the window counts once the clock had moved', () => {
    // each reading is 150 ms early or late against the timer, in turn, so the clock was up to 300 ms off: a reading
    // written 200 ms before the window may have been taken inside it
    const odd = (s) => ((s + 600) / 30) % 2 === 1;
    const jitter = (s) => (s > -600 && s < 150 ? (odd(s) ? 150 : -150) : 0);
    const admin = series({ to: 150, change: (s) => ({ at: new Date(O + s * 1000 + jitter(s)).toISOString() }) });
    const kiosk = series({ pid: 20, to: 150 });
    const incident = { ...slowDb, opened_at: new Date(O + 200).toISOString() };
    const once = diagnose(incident, { admin, kiosk }, NOW);
    assert.deepEqual([once.complete, verdicts(once).blocked, once.readings.admin], [true, 'not seen', 26]);
    for (const figs of [[{}, BLOCK], [BLOCK, {}]]) {
        const result = diagnose(incident, { admin: copies(admin, -600, ...figs), kiosk }, NOW);
        assert.deepEqual([result.complete, causeOf(result, 'blocked').for, verdicts(result).blocked], [false, [], 'not seen in the readings kept']);
        assert.equal(savedAgain(result).length, 1);
    }
});

test('the other server\'s own reading, saved once, still shows the cause while this one\'s reading is disputed', () => {
    // the admin server's reading at 12:00 pm was saved again with other figures. The kiosk server's reading of that time
    // was saved once and shows a block, so the block is seen, and from the kiosk server alone
    const kiosk = series({ pid: 20, change: (s) => (s === 0 ? BLOCK : {}) });
    for (const figs of [[BLOCK, {}], [{}, BLOCK]]) {
        const result = diagnose(slowDb, { admin: copies(series(), 0, ...figs), kiosk }, NOW);
        const proof = causeOf(result, 'blocked').for;
        assert.deepEqual([proof[0], verdicts(result).blocked, result.complete], ['The kiosk server could not answer anything for 1.8 s (in the 30 s up to 12:00 pm).', 'seen', false]);
        assert.equal(proof.some((line) => line.includes('admin server')), false);
        assert.equal(savedAgain(result).length, 1);
    }
});

test('copies of a reading that differ in one figure only still leave the whole reading unused', () => {
    // both copies show the same 1.8 s block and differ only in the memory figure: no figure of that reading is used
    const result = diagnose(slowDb, { admin: copies(series(), 0, BLOCK, { ...BLOCK, rssMb: 250 }), kiosk: series({ pid: 20 }) }, NOW);
    assert.deepEqual([causeOf(result, 'blocked').for, verdicts(result).blocked, result.readings.admin, savedAgain(result).length], [[], 'not seen in the readings kept', 24, 1]);
});

// every admin reading watches two pools, and the one at 12:00 pm shows a block
const twoPools = () => series({ change: (s) => ({ queued: { main: 0, kiosk: 0 }, limits: { main: 10, kiosk: 5 }, watched: ['main', 'kiosk'], ...(s === 0 ? BLOCK : {}) }) });
// what the diagnosis says when the 12:00 pm reading has these copies, in this order and the other way round
const withCopies = (...figs) => [figs, [...figs].reverse()].map((order) => {
    const admin = twoPools().flatMap((l) => (l.at === OPENED ? order.map((remake) => remake(l)) : [l]));
    const result = diagnose(slowDb, { admin, kiosk: series({ pid: 20 }) }, NOW);
    return [verdicts(result).blocked, result.complete, result.readings.admin, savedAgain(result).length];
});
const asSaved = (l) => l;
const ONE_READING = [['seen', true, 25, 0], ['seen', true, 25, 0]];
const DISPUTED = [['not seen in the readings kept', false, 24, 1], ['not seen in the readings kept', false, 24, 1]];

for (const [how, remake] of [
    ['its figures in another order', (l) => Object.fromEntries(Object.entries(l).reverse())],
    ['its pools in another order', (l) => ({ ...l, queued: { kiosk: 0, main: 0 }, limits: { kiosk: 5, main: 10 } })],
    ['an empty figure that the other copy leaves out', (l) => ({ ...l, note: null })],
    // only which pools were watched is ever read, never their order, so the two orders are one reading
    ['the pools it watched in another order', (l) => ({ ...l, watched: ['kiosk', 'main'] })]
]) {
    test(`a copy of a reading with ${how} is the same reading, not a disputed one`, () => {
        assert.deepEqual(withCopies(asSaved, remake), ONE_READING);
    });
}

test('a copy with one more figure, a number as text, or an empty count for a pool is still disputed, on purpose', () => {
    // a figure this code does not know may matter, and calling a reading disputed can only take a claim away
    assert.deepEqual(withCopies(asSaved, (l) => ({ ...l, note: 'copied' })), DISPUTED);
    assert.deepEqual(withCopies(asSaved, (l) => ({ ...l, loopMaxMs: '1800' })), DISPUTED);
    // a pool left out of the counts had no waits to count, and an empty count for it is a count that could not be read:
    // saved once, the first rules waiting out and the second cannot, so the two are not the same reading
    const [without, empty] = [(l) => ({ ...l, queued: { main: 0 } }), (l) => ({ ...l, queued: { main: 0, kiosk: null } })];
    const pool = (remake) => verdicts(diagnose(slowDb, { admin: twoPools().map((l) => (l.at === OPENED ? remake(l) : l)), kiosk: series({ pid: 20 }) }, NOW)).pool;
    assert.deepEqual([pool(without), pool(empty)], ['not seen', 'not known']);
    assert.deepEqual(withCopies(without, empty), DISPUTED);
});

// what forIncident says when a folder holds these lines as the day's files
async function fromFiles(incident, files, now = NOW) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'server-diagnosis-'));
    try {
        for (const [server, lines] of Object.entries(files)) {
            fs.writeFileSync(path.join(dir, `${server}-2026-12-17.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
        }
        return await forIncident(incident, now, dir);
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}
// admin readings saved by ms late and by ms early in turn against the server's own timer, so the PC's clock moved by up
// to twice that between them
const swung = (by, extra = () => ({}), to = 150) => series({
    to,
    change: (s) => ({ at: new Date(O + s * 1000 + (s > -600 && s <= 120 ? (((s + 600) / 30) % 2 ? by : -by) : 0)).toISOString(), ...extra(s) })
});
const openedAt = (ms) => ({ ...slowDb, opened_at: new Date(O + ms).toISOString() });
const UNREAD = 'The PC\'s clock moved by as much as 40 s against the servers\' own timers, so a reading saved up to 40 s before or after this time ' +
    'may belong to it. The readings were not read that far out, so what such a reading shows is not known.';

test('forIncident reads the reading saved just before the window that a small clock change brings into it', async () => {
    // the admin server's reading at 11:50 am shows a block and lies before the window by less than the clock moved (200 ms
    // against 300 ms), then by exactly as much as it moved (5 s, the most a window with no hole can have)
    for (const [by, late] of [[150, 200], [2500, 5000]]) {
        const files = { admin: swung(by, (s) => (s === -600 ? BLOCK : {})), kiosk: series({ pid: 20, to: 150 }) };
        const all = diagnose(openedAt(late), files, NOW);
        assert.deepEqual([verdicts(all).blocked, all.complete, all.readings.admin], ['not known', true, 26], `${late} ms`);
        assert.deepEqual(await fromFiles(openedAt(late), files), all, `${late} ms`);
    }
});

test('forIncident reads the long reading saved after the window that a small clock change brings into it', async () => {
    // the clock moved by up to 5 s, so the window may end up to 5 s later than the readings' times say. The admin server's
    // next reading was saved 75.5 s after the window's end and covers 75 s, so it starts inside those 5 s
    const base = swung(2500, undefined, 120);
    const last = base[base.length - 1];
    const long = { ...last, ...BLOCK, at: new Date(O + 192500).toISOString(), mono: last.mono + 75000, spanMs: 75000, loopMaxMs: 60000 };
    const files = { admin: [...base, long], kiosk: series({ pid: 20, to: 150 }) };
    const all = diagnose(openedAt(-3000), files, NOW);
    assert.deepEqual([verdicts(all).blocked, all.complete, all.readings.admin], ['not known', true, 26]);
    assert.deepEqual(await fromFiles(openedAt(-3000), files), all);
});

test('a clock change that reaches past the readings read is said once, and what was read is not taken as all there is', async () => {
    // the PC's clock was put 40 s forward at 11:55 am, so a reading saved up to 40 s outside the window may belong to it.
    // The admin server's block at 11:49:30 am is such a reading, and forIncident reads only 5 s before the window
    const forward = (s) => (s > -300 ? { at: new Date(O + s * 1000 + 40000).toISOString() } : {});
    const files = {
        admin: series({ from: -660, to: 150, change: (s) => ({ ...forward(s), ...(s === -630 ? BLOCK : {}) }) }),
        kiosk: series({ pid: 20, from: -660, to: 150, change: forward })
    };
    const moved = (name) => `The PC's clock and the ${name} server's own timer disagree between its readings at 11:55 am and 11:56 am (the clock was changed or the PC slept), so that time is not covered.`;
    const all = diagnose(slowDb, files, NOW);
    assert.deepEqual([verdicts(all).blocked, all.complete, all.unknown], ['not known', false, [moved('admin'), moved('kiosk')]]);
    const read = await fromFiles(slowDb, files);
    assert.deepEqual([verdicts(read).blocked, read.complete, read.unknown], ['not seen in the readings kept', false, [moved('admin'), UNREAD, moved('kiosk')]]);
    // given by hand with the range that was read: too short before the window, too short after it, just far enough, and
    // no range at all (the readings given are all there are)
    const [from, to] = [O - 600000, O + 120000];
    const told = (range) => diagnose(slowDb, files, NOW, null, range).unknown.filter((line) => line === UNREAD).length;
    assert.deepEqual([told([from - 5000, to + 60000]), told([from - 60000, to + 5000]), told([from - 40000, to + 40000]), told(null)], [1, 1, 0, 0]);
    // a server whose file could not be read keeps its own line
    assert.deepEqual(diagnose(slowDb, { ...files, kiosk: null }, NOW, null, [from - 5000, to + 5000]).unknown,
        [moved('admin'), UNREAD, 'The kiosk server\'s readings could not be read.']);
});

test('readings whose times wobble by a millisecond add no line and stay complete through forIncident', async () => {
    const files = { admin: swung(1), kiosk: series({ pid: 20, to: 150 }) };
    const read = await fromFiles(openedAt(10000), files);
    assert.deepEqual([read.complete, read.unknown, verdicts(read).blocked], [true, [], 'not seen']);
    assert.deepEqual(read, diagnose(openedAt(10000), files, NOW));
    // the clock did move here (2 ms): read over the window alone, the same readings would not be complete
    assert.equal(diagnose(openedAt(10000), files, NOW, null, windowOf(openedAt(10000), NOW)).complete, false);
});

// the PC's clock was put 3 s forward just before the readings of 12:01 pm: from then on each timer is 3 s behind the clock.
// A change this small leaves no hole by itself, but every reading's time may be 3 s off
const stepped = (s) => (s >= 60 ? { mono: O + s * 1000 - Date.parse(STARTED) - 3000 } : {});
const none = (name, span) => `No readings from the ${name} server ${span}: it was stopped, blocked, the PC was asleep, or a reading could not be saved.`;
const noneAt = (name, time) => none(name, `for under a minute at ${time}`);

test('with the clock moved, readings that stop before the latest moment the window may end leave that end not known', async () => {
    // the window ends at 12:01:59 pm on the clock, so as late as 12:02:02 pm. The admin server's last reading that
    // forIncident reads was saved at 12:02:00 pm. Its next one was saved 81 s after the window's end, 1 s past what is
    // read, and covers 80 s with a block in them: it starts inside those 3 s
    const kiosk = series({ pid: 20, from: -660, to: 150, change: stepped });
    const files = (change) => {
        const base = series({ from: -660, change });
        const last = base[base.length - 1];
        return { admin: [...base, { ...last, ...BLOCK, at: new Date(O + 200000).toISOString(), mono: last.mono + 80000, spanMs: 80000, loopMaxMs: 50000 }], kiosk };
    };
    const read = await fromFiles(openedAt(-1000), files(stepped));
    assert.deepEqual([verdicts(read).blocked, read.complete, read.unknown], ['not seen in the readings kept', false, [noneAt('admin', '12:01 pm')]]);
    // given whole, the long reading is there and is used
    const all = diagnose(openedAt(-1000), files(stepped), NOW);
    assert.deepEqual([verdicts(all).blocked, all.complete, all.unknown], ['not known', true, []]);
    // with no change of the clock the window ends before that reading starts, so the block is not in it
    const steady = await fromFiles(openedAt(-1000), { ...files(), kiosk: series({ pid: 20, from: -660, to: 150 }) });
    assert.deepEqual([verdicts(steady).blocked, steady.complete, steady.unknown], ['not seen', true, []]);
    // a last reading saved at the latest moment the window may end covers it, and one saved 1 ms before does not
    const short = { admin: series({ from: -660, change: stepped }), kiosk };
    assert.deepEqual([-3000, -2999].map((ms) => diagnose(openedAt(ms), short, NOW).complete), [true, false]);
    // while the next reading can still come, the end is waiting for it, not missing
    const soon = diagnose(openedAt(-1000), { admin: short.admin, kiosk: series({ pid: 20, from: -660, change: stepped }) }, O + 125000);
    assert.deepEqual(soon.unknown, ['admin', 'kiosk'].map((name) => `The ${name} server's next reading, for the time after 12:01 pm, had not come yet.`));
});

test('with the clock moved, readings that start after the earliest moment the window may start leave that start not known', async () => {
    // the window starts at 11:50:02 am on the clock, so as early as 11:49:59 am. The admin server's reading of 11:50:00 am
    // was never saved, so its first reading kept covers the time from 11:50:00 am only
    const files = (change) => ({
        admin: series({ from: -660, to: 150, skip: [[-600, -600]], change }),
        kiosk: series({ pid: 20, from: -660, to: 150, change })
    });
    const read = await fromFiles(openedAt(2000), files(stepped));
    assert.deepEqual([read.complete, read.unknown], [false, [noneAt('admin', '11:50 am')]]);
    assert.deepEqual(Object.values(verdicts(read)), Array(4).fill('not seen in the readings kept'));
    assert.deepEqual(read, diagnose(openedAt(2000), files(stepped), NOW));
    // with no change of the clock the reading that was never saved is not part of the window
    const steady = await fromFiles(openedAt(2000), files());
    assert.deepEqual([steady.complete, steady.unknown], [true, []]);
    // the first reading may start up to 50 ms after that earliest moment, as it may after the window's start on the clock
    const from0 = { admin: series({ to: 150, change: stepped }), kiosk: series({ pid: 20, from: -660, to: 150, change: stepped }) };
    assert.deepEqual([-27050, -27051].map((ms) => diagnose(openedAt(ms), from0, NOW).complete), [true, false]);
});

test('an edge of the window that is already told as open, or that was not read past, gets no second line', async () => {
    // the clock went 40 s forward at 12:00 pm and the admin server's first reading covers the time from 11:51:20 am
    const forward = (s) => (s >= 0 ? { at: new Date(O + s * 1000 + 40000).toISOString() } : {});
    const late = { admin: series({ from: -490, to: 170, change: forward }), kiosk: series({ pid: 20, from: -660, to: 180, change: forward }) };
    const gaps = (files, name = 'admin') => diagnose(slowDb, files, NOW).unknown.filter((line) => line.startsWith(`No readings from the ${name} server`));
    assert.deepEqual(gaps(late), [none('admin', 'from 11:50 am to 11:51 am')]);
    // the admin server's last reading was saved at 12:01:10 pm, 50 s before the window's end
    assert.deepEqual(gaps({ admin: series({ from: -660, to: 30, change: forward }), kiosk: late.kiosk }), [none('admin', 'from 12:01 pm to 12:02 pm')]);
    // the files were read to 15 s after the window's end and the last reading in them was saved 10 s after it: the 40 s
    // after the end are told as not read, once
    const [from, to] = [O - 600000, O + 120000];
    const cut = (lines) => lines.filter((l) => Date.parse(l.at) <= to + 15000);
    const both = { admin: cut(series({ from: -660, to: 180, change: forward })), kiosk: cut(late.kiosk) };
    const lines = diagnose(slowDb, both, NOW, null, [from - 60000, to + 15000]).unknown;
    assert.deepEqual([lines.filter((line) => line === UNREAD).length, lines.filter((line) => line.startsWith('No readings')).length], [1, 0]);
    // the kiosk server's readings come from two processes saved side by side, which is told in its own line: the admin
    // server's clock change adds no line about the kiosk server's edges
    const other = series({ pid: 21, started: '2026-12-17T02:00:00.000Z', change: (s) => ({ at: new Date(O + s * 1000 + 15000).toISOString() }) });
    const sideBySide = [...series({ pid: 20 }), ...other].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const mixed = diagnose(slowDb, { admin: series({ from: -660, to: 180, change: forward }), kiosk: sideBySide }, NOW);
    assert.deepEqual(mixed.unknown.filter((line) => line.includes('kiosk server')),
        ["The kiosk server's readings come from more than one of its processes saved side by side, so they cannot show what happened in order."]);
});

test('older readings at an edge of the window keep their wider allowance when the clock moved', () => {
    // the kiosk server's readings are from before readings kept their span and timer: each covers the 30 s before it, may
    // start up to 5 s late and its next one may be up to 35 s away. The admin server shows the clock 3 s off
    const files = (to = 120) => ({ admin: series({ from: -660, to: 150, change: stepped }), kiosk: series({ pid: 20, old: true, to }) });
    const gaps = (ms, to) => diagnose(openedAt(ms), files(to), NOW).unknown.filter((line) => line.startsWith('No readings from the kiosk server'));
    // the window may start as early as 11:49:28 am, and the kiosk server's first reading covers the time from 11:49:30 am
    assert.deepEqual(gaps(-29000), []);
    // it may start as early as 11:49:24 am, 6 s before the time that first reading covers
    assert.deepEqual(gaps(-33000), [noneAt('kiosk', '11:49 am')]);
    // the window may end as late as 12:02:03 pm, and the kiosk server's last reading was saved at 12:02:00 pm
    assert.deepEqual(gaps(0), []);
    // it may end as late as 12:02:06 pm, 36 s after the kiosk server's last reading of 12:01:30 pm
    assert.deepEqual(gaps(3000, 90), [none('kiosk', 'from 12:01 pm to 12:02 pm')]);
});

test('with the clock set back by more than 12 minutes, the time told as without readings stays inside the window', () => {
    const kiosk = series({ pid: 20, from: -660, to: 240 });
    const gaps = (incident, admin) => diagnose(incident, { admin, kiosk }, NOW).unknown.filter((line) => line.startsWith('No readings from the admin server')).sort();
    // the window runs from 11:50:50 am to 12:02:50 pm. The clock was set back 12 min 20 s before the admin server's last
    // reading: the readings end early (from 11:51 am), and the window's start may lie up to 12 min 20 s before 11:50:50 am
    const back = (s) => (s === 200 ? { at: new Date(O + (s - 740) * 1000).toISOString() } : {});
    assert.deepEqual(gaps(openedAt(50000), series({ from: -520, to: 200, change: back })), [none('admin', 'from 11:50 am to 12:02 pm'), none('admin', 'from 11:51 am to 12:02 pm')]);
    // the window runs from 11:50 am to 12:02 pm. The admin server's first reading was saved at 12:02:29 pm and the clock was
    // then set back 12 min 29 s: the readings start late (until 12:01 pm), and the window's end may lie that much later
    const first = (s) => (s === -600 ? { at: new Date(O + 149000).toISOString() } : {});
    assert.deepEqual(gaps(slowDb, series({ change: first })), [none('admin', 'from 11:50 am to 12:01 pm'), none('admin', 'from 11:50 am to 12:02 pm')]);
});

test('forIncident reads the files over exactly the range readRangeOf gives', async () => {
    const readings = require('../../backend/features/aiops/serverReadings');
    const real = readings.readWindow;
    const asked = [];
    readings.readWindow = (fromMs, toMs, dir) => { asked.push([fromMs, toMs]); return real(fromMs, toMs, dir); };
    try {
        await fromFiles(slowDb, quiet());
    } finally {
        readings.readWindow = real;
    }
    assert.deepEqual(asked, [readRangeOf(windowOf(slowDb, NOW))]);
    // 5 s before the window, and 75 s and 5 s more after it
    assert.deepEqual(readRangeOf([O - 600000, O + 120000]), [O - 605000, O + 200000]);
});
// <Jun Kai end>
