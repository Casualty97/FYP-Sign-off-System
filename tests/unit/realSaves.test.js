// Owner: Role 3, Jun Kai.
// Unit tests for the sentence "Visitors can sign off" while the sign offs of real visitors are not saved
// (backend/features/maintenance/realSaves.js, readiness.js and the words of maintenanceVerdict.js). The new test save after
// such a sign off: maintenanceSaveCheck.test.js. The button of the band: statusClaims.test.js.
// Run: npm run test:unit
// <Jun Kai start>
process.env.TZ = 'Asia/Singapore';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { read, count, createRealSaves, NEWEST, NEWEST_SQL } = require('../../backend/features/maintenance/realSaves');
const { decide, tabletsOf } = require('../../backend/features/maintenance/readiness');
const { createRunner } = require('../../backend/features/maintenance/runner');
const { tabletsCheck, SAVES } = require('./helpers/readiness');

globalThis.maintenanceDependencies = require('../../backend/features/maintenance/dependencies');
const mv = vm.runInThisContext(`${fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/maintenanceVerdict.js'), 'utf8')}\nmaintenanceVerdict;`, { filename: 'maintenanceVerdict.js' });

const MIN = 60000, DAY = 24 * 60 * MIN, NOW = Date.parse('2026-12-15T06:00:00Z'); // 2 pm in Singapore, a Tuesday
const iso = (ms) => new Date(ms).toISOString();
const SAVED = { outcome: 'saved', feedback_id: 7, save_ms: 30 }, ERROR = { outcome: 'error', feedback_id: null, save_ms: 12 };
const LEFT = { outcome: 'client_gone', feedback_id: null, save_ms: null }, UNSURE = { outcome: 'save_unknown', feedback_id: null, save_ms: 15000 };
// kinds: oldest first, one a minute, the newest one a minute ago. The database gives them newest first
const rowsOf = (kinds, now = NOW) => kinds.map((kind, i) => ({ ...kind, received_at: new Date(now - (kinds.length - i) * MIN) })).reverse();
const reading = (kinds, { alone = [], cut = null, now = NOW } = {}) => {
    const asked = [];
    return read({ run: async () => rowsOf(kinds).slice(0, NEWEST), savedAlone: async (from, to) => { asked.push([from, to]); return { rows: alone, cut }; }, now }).then((got) => { const { savedAt, again, ...said } = count(got); return { got, asked, said, savedAt, again }; });
};
const minutesAgo = (got) => got.missed.map((row) => (NOW - row.t) / MIN);

// the real statement in a real SQL engine. kinds: { received_at: minutes ago, outcome, ... }
test('the statement gives the newest 200 sign offs, without the ones over the daily limit and the rows of a wall screen', () => {
    const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE submission_traces (id INTEGER PRIMARY KEY, received_at TEXT, outcome TEXT, feedback_id INTEGER, save_ms INTEGER, wall2d_at TEXT, server TEXT, visit TEXT)');
    const add = db.prepare('INSERT INTO submission_traces (received_at, outcome, feedback_id, save_ms, wall2d_at) VALUES (?, ?, ?, ?, ?)');
    for (let ago = 300; ago > 10; ago--) add.run(iso(NOW - ago * MIN), 'saved', 100 - ago, 30, null);
    add.run(iso(NOW - 3 * MIN), 'error', null, 12, null);
    add.run(iso(NOW - 2 * MIN), 'daily_limit', null, null, null);
    add.run(null, null, 77, null, iso(NOW - MIN));
    add.run(iso(NOW - 4 * MIN), null, null, null, null);
    add.run(iso(NOW - 4 * MIN), 'error', null, 8, null);
    const rows = db.prepare(NEWEST_SQL).all(), ago = rows.map((row) => (NOW - Date.parse(row.received_at)) / MIN);
    assert.deepEqual(ago, [3, 4, 4, ...Array.from({ length: NEWEST - 3 }, (_, i) => 11 + i)]);
    assert.deepEqual(rows.slice(0, 3).map((row) => row.save_ms), [12, 8, null], 'of two in the same moment the later row is the newer one');
    assert.deepEqual({ ...rows[0] }, { received_at: iso(NOW - 3 * MIN), outcome: 'error', feedback_id: null, save_ms: 12, server: null, visit: null });
    db.exec("DELETE FROM submission_traces WHERE outcome = 'saved'");
    assert.equal(db.prepare(NEWEST_SQL).all().length, 3, 'also when there are fewer than 200');
});

test('the one answer: saved, none on record, or how many of the newest have no save. From three on it warns', async () => {
    const three = (await reading([SAVED, ERROR, ERROR, ERROR])).said;
    assert.deepEqual(three, { state: 'unsaved', why: null, n: 3, tries: 3, visitors: false, unknown: 0, warns: true, first: iso(NOW - 3 * MIN), last: iso(NOW - MIN), readAt: null, failedAt: NOW - MIN });
    assert.deepEqual((await reading([SAVED, ERROR, ERROR])).said, { ...three, n: 2, tries: 2, warns: false, first: iso(NOW - 2 * MIN) });
    assert.deepEqual((await reading([SAVED, ERROR])).said, { ...three, n: 1, tries: 1, warns: false, first: iso(NOW - MIN) });
    const saved = { state: 'saved', why: null, n: 0, tries: 0, visitors: false, unknown: 0, warns: false, first: null, last: null, readAt: null };
    assert.deepEqual((await reading([ERROR, ERROR, ERROR, SAVED])).said, { ...saved, failedAt: NOW - 2 * MIN });
    assert.deepEqual((await reading([SAVED, SAVED])).said, { ...saved, failedAt: null });
    assert.deepEqual((await reading([])).said, { ...saved, state: 'none', failedAt: null });
    // when the newest saved one came: by its journey, or by feedback without one. Never the moment where a list was cut
    const times = [[[SAVED, ERROR, ERROR]], [[ERROR, SAVED]], [[SAVED, ERROR], { alone: [{ id: 9, t: NOW - 30000 }] }], [[ERROR, ERROR, ERROR], { cut: NOW - 7 * MIN }], [[]]];
    assert.deepEqual(await Promise.all(times.map(async (given) => (await reading(...given)).savedAt)), [NOW - 3 * MIN, NOW - MIN, NOW - 30000, null, null]); // and whether one was saved between two that were not, in 5 minutes. One whose end nobody saw may be saved after all
    assert.deepEqual(await Promise.all([[ERROR, SAVED, ERROR], [SAVED, ERROR, ERROR], [ERROR, ERROR, SAVED], [ERROR, SAVED, SAVED, SAVED, SAVED, ERROR, SAVED], [SAVED, SAVED, ERROR, SAVED, SAVED, ERROR, SAVED], [ERROR, SAVED, ERROR, { outcome: null, feedback_id: null, save_ms: null }], [{ outcome: null, feedback_id: null, save_ms: null }, SAVED, ERROR], [SAVED]].map(async (kinds) => { const { again } = await reading(kinds); return again && [(NOW - again.from) / MIN, (NOW - again.to) / MIN, again.saved]; })), [[3, 1, true], [2, 1, false], [3, 2, false], [2, 2, false], [5, 2, true], [4, 2, true], [1, 1, false], null]);
    // nobody was ever saved: the same by the number that failed
    assert.deepEqual([(await reading([ERROR])).said, (await reading([ERROR, ERROR, ERROR])).said].map((said) => [said.state, said.n, said.warns]), [['unsaved', 1, false], ['unsaved', 3, true]]);
    assert.equal((await reading(Array(NEWEST).fill(ERROR))).said.n, NEWEST);
    assert.deepEqual((({ n, unknown }) => [n, unknown])((await reading([SAVED, ERROR, LEFT, UNSURE])).said), [3, 2], 'the ones whose end nobody saw are counted apart');
});

test('a saved feedback without a journey only takes back the ones before it', async () => {
    const { got, asked } = await reading([ERROR, ERROR, ERROR], { alone: [{ id: 9, t: NOW - MIN }] });
    assert.deepEqual(got.missed, [], 'it was saved in the second in which the newest one came, so it can be that one');
    assert.equal(count(got).state, 'saved');
    assert.ok(asked[0][0] < NOW - 5 * 365 * DAY && asked[0][0] > Date.parse('1980-01-01'), 'no journey of a saved one is left, so every saved feedback counts');
    assert.equal((await reading([SAVED, ERROR, ERROR, ERROR])).asked[0][0], NOW - 3 * MIN - 1000);
    // also for one or two, because "the newest sign off was not saved" would be wrong
    assert.equal((await reading([SAVED, ERROR], { alone: [{ id: 9, t: NOW - MIN }] })).said.state, 'saved');
    assert.equal((await reading([SAVED, ERROR, ERROR], { alone: [{ id: 9, t: NOW - 2 * MIN }] })).said.n, 1);
    assert.equal((await reading([], { alone: [{ id: 9, t: NOW - 2 * DAY }] })).said.state, 'saved', 'saved while nothing was recorded');
    assert.ok(asked[0][1] >= NOW + 60000, 'a database whose clock is ahead is read to its end');
    // thirteen fail in a row, and one was saved near the beginning: the eleven after it still count
    const alone = [{ id: 9, t: NOW - 12 * MIN }, { id: 8, t: NOW - 13 * MIN }];
    const long = await reading([SAVED, ...Array(13).fill(ERROR)], { alone });
    assert.deepEqual(minutesAgo(long.got), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    assert.equal(long.said.first, iso(NOW - 11 * MIN));
    assert.deepEqual((({ n, warns }) => [n, warns])((await reading(Array(5).fill(ERROR), { alone: [{ id: 9, t: NOW - 3 * MIN }] })).said), [2, false], 'two after it are too few');
    // two clocks that are 5 seconds apart
    assert.equal((await reading(Array(4).fill(ERROR), { alone: [{ id: 9, t: NOW - 3 * MIN - 5000 }] })).said.n, 2);
    assert.equal((await reading(Array(4).fill(ERROR), { alone: [{ id: 9, t: NOW - 3 * MIN - 6000 }] })).said.n, 3);
    assert.deepEqual((await reading([ERROR, ERROR, SAVED])).asked, [], 'nothing is looked up when the newest one was saved');
});

test('when the clean up took the journeys the answer is not known, and the ones that are there are told', async () => {
    const said = async (kinds, ago) => (({ state, why, n, warns }) => [state, why, n, warns])((await reading(kinds, { alone: ago === undefined ? [] : [{ id: 9, t: NOW - ago }] })).said);
    const OLD = ['unread', 'old', 0, false];
    assert.deepEqual(await said([ERROR, ERROR, ERROR], 31 * DAY), ['unsaved', null, 3, true], 'all three are still there');
    assert.deepEqual(await said([ERROR, ERROR], 31 * DAY), ['unsaved', null, 2, false], 'a third one can be gone, and these two were not saved for sure');
    assert.deepEqual(await said([ERROR], 31 * DAY), ['unsaved', null, 1, false]);
    assert.deepEqual(await said([], 31 * DAY), OLD);
    assert.deepEqual(await said([], 30 * DAY - MIN), ['saved', null, 0, false], 'its journey would still be there, so it was saved without one');
    assert.deepEqual(await said([ERROR], 29 * DAY), ['unsaved', null, 1, false]);
    assert.deepEqual(await said([], undefined), ['none', null, 0, false], 'a new kiosk');
    // the journeys of before are still there, so nothing was taken: the last one was saved, although it has no journey
    const kept = [{ ...ERROR, received_at: new Date(NOW - 32 * DAY) }, { ...SAVED, received_at: new Date(NOW - 33 * DAY) }];
    assert.equal(count(await read({ run: async () => kept, savedAlone: async () => ({ rows: [{ id: 9, t: NOW - 31 * DAY }], cut: null }), now: NOW })).state, 'saved');
    // a full list of other feedback that reaches back further than the journeys
    assert.equal((await reading([], { cut: NOW - 40 * DAY })).said.why, 'old');
    assert.equal((await reading([ERROR, ERROR], { cut: NOW - 40 * DAY })).said.n, 2);
    assert.equal((await reading([], { cut: NOW - 4 * DAY })).said.why, 'read');
});

test('a list that was cut only proves the time it reaches back to', async () => {
    assert.equal((await reading(Array(8).fill(ERROR), { cut: NOW - 5 * MIN })).said.n, 4);
    const short = (await reading(Array(8).fill(ERROR), { cut: NOW - 3 * MIN })).said;
    assert.deepEqual([short.state, short.n], ['unread', 0], 'the earlier ones can all be saved, or none of them');
    // with a saved visitor in it the cut does not matter
    assert.deepEqual((({ state, n }) => [state, n])((await reading(Array(8).fill(ERROR), { cut: NOW - 7 * MIN, alone: [{ id: 9, t: NOW - 3 * MIN }] })).said), ['unsaved', 2]);
});

test('a row whose time cannot be read is left out, and does not break the answer', async () => {
    const run = async () => [{ ...ERROR, received_at: new Date(NaN) }, ...rowsOf([SAVED, ERROR, ERROR, ERROR])];
    const said = count(await read({ run, savedAlone: async () => ({ rows: [], cut: null }), now: NOW }));
    assert.deepEqual([said.state, said.n, said.last], ['unsaved', 3, iso(NOW - MIN)]);
});

test('newer sign offs whose journeys the table did not take are not known, and never "none"', async () => {
    // waiting: when the sign offs came in that are only in memory (trace/traceStore.js unrecorded)
    const said = async (kinds, waiting) => (({ state, why, n }) => [state, why || n])(count(await read({ run: async () => rowsOf(kinds), savedAlone: async () => ({ rows: [], cut: null }), now: NOW,
        held: (from, to) => waiting.filter((t) => t >= from && t <= to).length })));
    assert.deepEqual(await said([SAVED, SAVED], [NOW - 40000]), ['unread', 'waiting']);
    assert.deepEqual(await said([], [NOW - 40000]), ['unread', 'waiting'], 'also when nothing is in the table yet');
    assert.deepEqual(await said([SAVED, SAVED], [NOW - 20000]), ['saved', 0], 'one that is being saved right now');
    assert.deepEqual(await said([SAVED, SAVED], [NOW - MIN, NOW - 5 * MIN]), ['saved', 0], 'a newer one is in the table');
    assert.deepEqual(await said([ERROR, ERROR, ERROR], [NOW - 40000]), ['unsaved', 3], 'the warning stays');
    assert.deepEqual(await said([SAVED, ERROR], [NOW - 40000]), ['unread', 'waiting'], 'the one in the table is not the newest');
});

test('a time in the future means that the clock was set back, so nothing is known', async () => {
    assert.deepEqual((({ state, why }) => [state, why])((await reading([SAVED, SAVED, SAVED], { now: NOW - 10 * MIN })).said), ['unread', 'clock']);
    assert.equal((await reading([ERROR, ERROR, ERROR], { now: NOW - MIN - 30000 })).said.n, 3, 'half a minute is no clock change');
});

test('sign offs that failed while the check failed as well do not warn until another one fails, all others do, and all are told', async () => {
    const got = (...ago) => ({ state: 'read', failedAt: NOW - ago[0] * MIN, missed: ago.map((m) => ({ t: NOW - m * MIN, unknown: false })) });
    const fault = [{ from: NOW - 30 * MIN, to: NOW - 20 * MIN }];
    const said = (list, faults) => { const { state, n, warns } = count(list, faults); return [state, n, warns]; };
    assert.deepEqual(said(got(21, 25, 30)), ['unsaved', 3, true], 'without a fault of the check they warn');
    assert.deepEqual(said(got(21, 25, 30), fault), ['unsaved', 3, false], 'nobody was saved since, so they are still told');
    assert.deepEqual(said(got(20, 21, 25), fault), ['unsaved', 3, true], 'one after it: the fault is still there, so all of them count');
    assert.deepEqual(said(got(5, 25), fault), ['unsaved', 2, false], 'and still 3 are needed');
    assert.deepEqual(said(got(21, 25, 40), fault), ['unsaved', 3, false], 'the one before it had two after it that the check explains');
    assert.deepEqual(said(got(5, 10, 20, 25), fault), ['unsaved', 4, true], 'three after it');
    assert.deepEqual(said(got(25, 31, 40, 50), fault), ['unsaved', 4, true], 'three before it, which the check did not see');
    // two outages with one between them that failed as well, and without one
    const two = [{ from: NOW - 60 * MIN, to: NOW - 50 * MIN }, ...fault];
    assert.deepEqual([got(25, 40, 55, 58), got(21, 25, 55, 58)].map((list) => said(list, two)[2]), [true, false]);
    assert.deepEqual(said(got(28, 30, 31, 32), fault), ['unsaved', 4, false], 'one in the moment of the last pass belongs to it');
    assert.equal(count(got(21, 25, 30), fault).failedAt, NOW - 21 * MIN);
    // a long outage does not push the ones before it out of the newest ones that are read
    assert.equal(count((await reading([SAVED, ERROR, ERROR, ERROR, ...Array(150).fill(ERROR)])).got, [{ from: NOW - 150 * MIN, to: NOW }]).warns, true);
});

test('a warning that stood when the check first failed goes on after it. Sign offs that no read had found by then start none', () => {
    // each sign off: [minutes ago it came, minutes ago a read first found it], the newest first. The check passed 30 minutes ago, had failed 25 and passed again 20 minutes ago
    const FAULT = { from: 30, failed: 25, to: 20 }, warns = (list, ...faults) => count({ state: 'read', failedAt: NOW, missed: list.map(([ago, seen]) => ({ t: NOW - ago * MIN, unknown: false, seen: NOW - seen * MIN })) },
        faults.map((f) => Object.fromEntries(Object.entries(f).map(([key, ago]) => [key, NOW - ago * MIN])))).warns;
    assert.equal(warns([[26, 25], [27, 25], [28, 25]], FAULT), true, 'the three were known when it failed');
    assert.equal(warns([[26, 19], [27, 19], [28, 19]], FAULT), false, 'the database was away and took the journeys later');
    assert.equal(warns([[24, 23], [26, 25], [27, 25]], FAULT), false, 'two were known, the third came in the outage');
    assert.equal(warns([[26, 19], [27, 25], [28, 25]], FAULT), false, 'two were known, the third was found later');
    assert.equal(warns([[22, 21], [26, 25], [27, 25], [28, 25]], FAULT), true, 'one more in the outage ends nothing');
    assert.equal(warns([[26, 25], [27, 25], [40, 39]], FAULT), true, 'one from before the last pass belongs to the three');
    // an earlier outage that was over: its sign offs only count again with one that failed between the two
    const EARLIER = { from: 60, failed: 55, to: 50 };
    assert.equal(warns([[26, 25], [57, 49], [58, 49]], EARLIER, FAULT), true);
    assert.equal(warns([[57, 49], [58, 49], [59, 49]], EARLIER, FAULT), false);
    assert.equal(warns([[57, 56], [58, 56], [59, 56]], EARLIER, FAULT), true, 'the warning stood before both');
    assert.equal(warns([[26, 19], [57, 49], [58, 49], [59, 49]], EARLIER, FAULT), false, 'the database was away twice, and no warning stood in between');
});

test('each read keeps when a sign off without a save was first found', async () => {
    const at = (minutes) => NOW + minutes * MIN, fault = (from, failed, to) => [{ from: at(from), failed: at(failed), to: at(to) }];
    const { db, now } = page();
    db.slow = 1000; // the read ends a second later, and that is when they are known
    assert.equal((await now()).warns, true);
    db.clock = at(9);
    for (const [failed, warns] of [[0, false], [1, true]]) assert.equal((await now(fault(-5, failed, 8))).warns, warns, 'also after a second read');
    db.mode = 'fail';
    assert.deepEqual((({ n, warns }) => [n, warns])(await now(fault(-5, 1, 8))), [3, true], 'and in an answer that is told again');
});

// realSaves.now() with a database that can fail, or answer late
function page({ kinds = [ERROR, ERROR, ERROR], recording = () => true } = {}) {
    const db = { kinds, mode: 'ok', reads: 0, clock: NOW, late: [] };
    const saves = createRealSaves({
        recording, waitMs: 20, clock: () => db.clock,
        run: async () => {
            db.reads += 1;
            if (db.mode === 'fail') throw new Error('no answer');
            const rows = rowsOf(db.kinds);
            if (db.mode === 'late') await new Promise((resolve) => db.late.push(resolve));
            db.clock += db.slow || 0;
            return rows;
        },
        savedAlone: async () => ({ rows: db.alone ? [{ id: 9, t: db.alone }] : [], cut: null }), held: () => db.held || 0
    });
    return { db, now: saves.now };
}
const brief = ({ state, why, n, readAt }) => [state, why || n, readAt];

test('the check and the answer together, with no page open: one step without an answer ends no warning, a database that was away does', async () => {
    for (const [away, warns] of [[false, true], [true, false]]) {
        const { db, now } = page({ kinds: [] }), ok = { state: 'ok', ms: 5, summary: 'fine', detail: null };
        let failing = false;
        const steps = Object.fromEntries(['start', 'db', 'questions', 'save', 'mail'].map((key) => [key, async () => (key === 'db' && failing ? { ...ok, state: 'down' } : ok)]));
        const runner = createRunner({ steps, now: () => db.clock, onFault: () => now() });
        db.clock = NOW - 5 * MIN;
        await runner.runNow();
        // three fail, then the check does. While the database is away their journeys wait, and nobody can read
        Object.assign(db, { clock: NOW, kinds: [ERROR, ERROR, ERROR], mode: away ? 'fail' : 'ok' });
        failing = true;
        await runner.runNow();
        Object.assign(db, { clock: NOW + 5 * MIN, mode: 'ok' });
        failing = false;
        await runner.runNow();
        for (const later of [0, 3 * 60 * MIN]) {
            db.clock += later;
            assert.deepEqual((({ n, warns: told }) => [n, told])(await now(runner.endedFaults())), [3, warns], away ? 'the database was away' : 'nobody was saved since');
        }
    }
});

test('the page asks the server which journeys wait in memory', async () => {
    const db = require.resolve('../../backend/core/db'), was = require.cache[db], off = process.env.SIGNOFF_TRACE;
    require.cache[db] = { id: db, filename: db, loaded: true, exports: { sidePool: () => ({ promise: () => ({ query: async () => [[{ ...SAVED, received_at: new Date(Date.now() - 5 * MIN) }]] }) }) } };
    delete process.env.SIGNOFF_TRACE;
    try {
        const { now } = require('../../backend/features/maintenance/realSaves');
        assert.equal((await now()).state, 'saved');
        // one that nobody has answered: a second is nothing, more than 30 seconds is not known until it is answered
        const { newTrace } = require('../../backend/features/trace/submissionTrace').createTracer({}, { now: () => Date.now() - ago });
        let ago = 1000;
        newTrace('main', null);
        assert.equal((await now()).state, 'saved');
        ago = 40000;
        const hangs = newTrace('main', null);
        assert.equal((await now()).why, 'waiting');
        hangs.finish(400, false);
        assert.equal((await now()).state, 'saved');
        require('../../backend/features/trace/traceStore').rowFor(new Date(Date.now() - 2 * MIN)); // it never gets a row
        assert.equal((await now()).why, 'waiting');
    } finally {
        if (was) require.cache[db] = was; else delete require.cache[db];
        if (off !== undefined) process.env.SIGNOFF_TRACE = off;
    }
});

test('the page waits 1.5 s for a database that does not answer, and not longer', async (t) => {
    const db = require.resolve('../../backend/core/db'), was = require.cache[db], own = require.resolve('../../backend/features/maintenance/realSaves'), real = require.cache[own];
    require.cache[db] = { id: db, filename: db, loaded: true, exports: { sidePool: () => ({ promise: () => ({ query: () => new Promise(() => {}) }) }) } };
    delete require.cache[own];
    t.mock.timers.enable({ apis: ['setTimeout'] });
    try {
        let said = null;
        require(own).now().then((got) => { said = got; });
        const settle = () => new Promise((resolve) => setImmediate(resolve));
        t.mock.timers.tick(1499);
        await settle();
        assert.equal(said, null);
        t.mock.timers.tick(1);
        await settle();
        assert.deepEqual([said.state, said.why], ['unread', 'read']);
    } finally {
        require.cache[own] = real;
        if (was) require.cache[db] = was; else delete require.cache[db];
    }
});

test('a read that fails or comes late is not known, and never looks like none', async () => {
    const { db, now } = page({ kinds: [SAVED] });
    db.mode = 'fail';
    assert.deepEqual(brief(await now()), ['unread', 'read', null]);
    db.mode = 'late';
    assert.deepEqual(brief(await now()), ['unread', 'read', null]);
    assert.deepEqual(brief(await now()), ['unread', 'read', null], 'while that read is still out');
    assert.equal(db.reads, 2, 'no second one is sent beside it');
    db.late.forEach((done) => done());
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(brief(await Promise.all([now(), now()]).then(([a, b]) => { db.late.forEach((done) => done()); assert.deepEqual(a, b); return a; })), ['unread', 'read', null]);
    db.mode = 'ok';
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(brief(await now()), ['saved', 0, null]);
});

test('sign offs that were not saved are still told when the next read gives no answer, until one is read', async () => {
    const { db, now } = page();
    assert.deepEqual(brief(await now()), ['unsaved', 3, null]);
    db.mode = 'fail';
    db.clock += 5 * MIN;
    assert.deepEqual([brief(await now()), (await now()).warns], [['unsaved', 3, iso(NOW)], true], 'with the time of the read');
    assert.equal((await now([{ from: NOW - 5 * MIN, to: NOW }])).warns, false, 'they belong to a fault that is over');
    db.clock = NOW - 60 * MIN;
    assert.deepEqual(brief(await now()), ['unread', 'read', null], 'the clock was set back since that read');
    db.clock = NOW + 6 * MIN;
    db.mode = 'ok';
    db.kinds = [ERROR, ERROR, SAVED];
    assert.deepEqual(brief(await now()), ['saved', 0, null]);
    db.mode = 'fail';
    assert.deepEqual(brief(await now()), ['unread', 'read', null]);
    // a later read that worked takes the place of the earlier answer, also when it only shows that nothing is known
    for (const [change, why] of [[(given) => { given.db.kinds = [ERROR, ERROR, SAVED]; given.db.held = 1; }, 'waiting'], [(given) => { given.db.kinds = []; given.db.alone = NOW - 40 * DAY; }, 'old']]) {
        const given = page();
        assert.equal((await given.now()).warns, true);
        change(given);
        assert.deepEqual(brief(await given.now()), ['unread', why, null]);
        given.db.mode = 'fail';
        assert.deepEqual(brief(await given.now()), ['unread', 'read', null], why);
    }
    // an answer that came too late for the page still counts for the next one
    const slow = page();
    slow.db.mode = 'late';
    assert.deepEqual(brief(await slow.now()), ['unread', 'read', null]);
    slow.db.clock += 5000;
    slow.db.late.forEach((done) => done());
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(brief(await slow.now()), ['unsaved', 3, iso(NOW)]);
    slow.db.late.forEach((done) => done());
});

test('with the recording switched off nothing is read, and that is said', async () => {
    let on = true;
    const { db, now } = page({ recording: () => on });
    assert.equal((await now()).n, 3);
    on = false;
    assert.deepEqual(brief(await now()), ['off', 0, null]);
    assert.equal(db.reads, 1);
});

const steps = (change) => ['start', 'db', 'questions', 'save', 'mail'].map((key) => ({ key, label: key, state: 'ok', ms: 5, summary: 'fine', detail: key === 'start' ? { open: true, opensAt: null } : null, ...change[key] }));
function answer({ saves = SAVES, open = { open: true }, change = {}, at = NOW - 2 * MIN, tablets = tabletsCheck([20]), more = {} } = {}) {
    const list = steps(change), state = list.some((s) => s.state === 'down') ? 'down' : list.some((s) => s.state === 'warn') ? 'warn' : 'ok';
    const status = { state, note: null, checking: false, alarms: 'on', faults: [], everySeconds: 300, nextRunAt: iso(NOW + 3 * MIN), lastRun: { at: iso(at), trigger: 'timer', state, steps: list }, ...more };
    return { ...status, readiness: decide({ status, open, tablets, saves, now: NOW }) };
}
const FAILED = { state: 'unsaved', n: 3, unknown: 0, warns: true, first: iso(NOW - 9 * MIN), last: iso(NOW - MIN), readAt: null, failedAt: NOW - MIN };
const verdict = (o, more) => mv.verdict(o, { now: NOW, readAt: NOW, ...more });
const said = (o, more) => { const v = verdict(o, more); return [v.s, v.text, v.sub]; };

test('the page does not say that visitors can sign off while the newest real ones were not saved', () => {
    const before = verdict(answer()), v = verdict(answer({ saves: FAILED }));
    assert.deepEqual([before.s, before.text], ['ok', 'Visitors can sign off.']);
    assert.deepEqual([v.s, v.pill, v.text, v.dot, v.link, v.mayNot], ['warn', 'Needs a look', 'Visitors may not be able to sign off: the newest 3 sign offs were not saved.', 'Newest 3 sign offs not saved', 'signoffs', true]);
    assert.match(v.sub, /^They came from 1:51 pm to 1:59 pm\. Sign off once on a tablet: a saved one ends this warning\.$/i);
    assert.equal(v.real, '', 'the sentence itself says it');
    const open = verdict(answer({ saves: { ...FAILED, unknown: 1 } }));
    assert.equal(open.text, 'Visitors may not be able to sign off: the newest 3 sign offs have no save on record.');
    assert.equal(open.dot, 'No save on record');
    assert.deepEqual(mv.bandAct({ signoffs: true }), { act: 'signoffs', label: 'View the sign offs', inc: '', step: '' });
    // an open fault keeps the button, one that is over needs nobody
    assert.deepEqual([null, 'offer', 'over'].map((fix) => mv.bandAct({ signoffs: true, fault: { id: 4, fix } }).act), ['show-fault', 'show-fault', 'signoffs']);
    assert.equal(mv.bandAct({ fault: { id: 4, fix: 'over' } }).label, 'See what happened');
    assert.match(verdict(answer({ saves: { ...FAILED, first: FAILED.last } })).sub, /^They came at 1:59 pm\./i);
    assert.match(verdict(answer({ saves: { ...FAILED, readAt: iso(NOW - 4 * MIN) } })).sub, /This was last read at 1:56 pm\./i);
    // three on Friday evening, seen on Tuesday
    const friday = verdict(answer({ saves: { ...FAILED, first: iso(NOW - 4 * DAY), last: iso(NOW - 4 * DAY + 3 * MIN) } }));
    assert.match(friday.sub, /^They came from Fri 2:00 pm to Fri 2:03 pm\./i);
    // the list behind the button goes back 7 days
    const old = verdict(answer({ saves: { ...FAILED, first: iso(NOW - 8 * DAY), last: iso(NOW - 7 * DAY) } }));
    assert.deepEqual([friday.link, old.link, old.s, old.warns], ['signoffs', undefined, 'warn', true]);
});

test('sign offs that could not be read, or are not recorded, never look like none', () => {
    const noMail = { mail: { state: 'warn', summary: 'x' } };
    assert.match(verdict(answer({ change: noMail })).text, /^Visitors can sign off, but emails/);
    const at = { last: iso(NOW - MIN) }, NOTREAD = 'The newest sign offs could not be read.';
    for (const [saves, words, chip, head = 'The sign off checks passed.', came] of [
        [{ state: 'unread', why: 'read' }, NOTREAD, 'Sign offs not known'], [{ state: 'unread' }, NOTREAD, 'Sign offs not known'],
        [{ state: 'unread', why: 'waiting' }, 'It is not on record yet if the newest sign off was saved.', 'Sign offs not known'],
        [{ state: 'unread', why: 'clock' }, 'The clock of the server PC was set back, so the newest sign offs are not known.', 'Sign offs not known'],
        [{ state: 'unread', why: 'old' }, 'No sign off was saved in the last 30 days.', 'Sign offs not known'],
        [{ state: 'off' }, 'The server keeps no record of sign offs.', 'Sign offs not recorded'],
        // one or two are the headline as in the header button, without a warning
        [{ state: 'unsaved', n: 1, ...at }, 'The newest sign off at 1:59 pm was not saved.', 'Newest sign off not saved', 'The newest sign off was not saved.', 'It was at 1:59 pm.'],
        [{ state: 'unsaved', n: 2, ...at }, 'The newest 2 sign offs were not saved, the last one at 1:59 pm.', 'Newest 2 sign offs not saved', 'The newest 2 sign offs were not saved.', 'The last one was at 1:59 pm.'],
        [{ state: 'unsaved', n: 1, unknown: 1, ...at }, 'The newest sign off at 1:59 pm has no save on record.', 'No save on record', 'The newest sign off has no save on record.', 'It was at 1:59 pm.'],
        [{ state: 'unsaved', n: 2, unknown: 1, ...at }, 'The newest 2 sign offs have no save on record, the last one at 1:59 pm.', 'No save on record', 'The newest 2 sign offs have no save on record.', 'The last one was at 1:59 pm.'],
        [{ state: 'unsaved', n: 1, ...at, readAt: iso(NOW - MIN) }, 'The newest sign off at 1:59 pm was not saved. This was last read at 1:59 pm.', 'Newest sign off not saved', 'The newest sign off was not saved.', 'It was at 1:59 pm. This was last read at 1:59 pm.']
    ]) {
        const o = answer({ saves }), v = verdict(o), mail = verdict(answer({ saves, change: noMail }));
        assert.deepEqual([o.readiness.level, v.base, v.grey, v.icon, v.text, v.real.toLowerCase(), v.dot], ['passed', 'ok', true, 'clock', head, words.toLowerCase(), chip]);
        assert.deepEqual([v.came, v.checks], came ? [came, 'The sign off checks passed.'] : [undefined, undefined]);
        assert.equal(v.sub, '1 tablet is online. Checked 2 min ago.', 'the time gets shorter, because there is more to say');
        assert.deepEqual([v.link, !!v.mayNot, !!v.warns], [saves.n ? 'signoffs' : undefined, false, false]);
        assert.match(mail.text, /^The sign off checks passed, but emails/);
        assert.deepEqual([mail.s, mail.grey, mail.real, mail.came], ['warn', false, v.real, undefined]);
    }
    // an answer without them claims nothing about them
    const bare = answer();
    assert.equal(decide({ status: bare, open: { open: true }, tablets: tabletsCheck([20]), now: NOW }).level, 'passed');
    for (const state of ['saved', 'none']) assert.deepEqual((({ text, real, grey }) => [text, real, grey])(verdict(answer({ saves: { state } }))), ['Visitors can sign off.', '', false]);
});

test('what stands before it: a fault and a closed kiosk. A check that is missing or too old does not', () => {
    const level = (o) => answer(o).readiness.level;
    assert.equal(level({ saves: FAILED, change: { save: { state: 'down', summary: 'x' } } }), 'fault');
    // only a saved sign off ends the warning: not a restart of the server, a check that is too old, or a clock that was set back
    const first = { state: 'unknown', note: 'The first check has not run yet', lastRun: null }, stopped = { state: 'unknown', note: 'The visitor path check is not running' };
    for (const o of [{ at: NOW + 5 * MIN }, { more: { state: 'unknown' } }, { more: stopped }, { more: first }]) {
        assert.equal(level({ saves: FAILED, ...o }), 'not-saving');
        assert.deepEqual(said(answer({ saves: FAILED, ...o })), said(answer({ saves: FAILED })));
        assert.equal(level({ saves: { ...FAILED, n: 2, warns: false }, ...o }), 'unchecked');
    }
    assert.equal(level({ saves: FAILED, open: { open: false } }), 'closed');
    assert.equal(level({ saves: { ...FAILED, n: 1, warns: false } }), 'passed', 'one that failed is no fault of the kiosk, and no proof that visitors can sign off');
    // the sentence stays, and the line under it tells of the sign offs
    const SAYS = 'The newest 3 sign offs were not saved, the last one at 1:59 pm.', real = (v) => v.real.replace('PM', 'pm');
    const shut = verdict(answer({ saves: FAILED, open: { open: false, opensAt: iso(NOW + 60 * MIN) } }));
    assert.deepEqual([shut.s, shut.text, shut.link], ['meant', 'The kiosk is closed by Operating Hours.', 'signoffs']);
    assert.deepEqual([real(shut), !!shut.warns, shut.dot], [SAYS, false, 'Closed'], 'nobody can sign off now, so it is no fault of now');
    const TWO = { ...FAILED, n: 2, warns: false }, old = answer({ saves: TWO, more: stopped });
    assert.deepEqual(said(old).slice(0, 2), ['off', 'It is not known if visitors can sign off: the visitor path check is not running.']);
    for (const o of [{ more: stopped }, { more: first }, { at: NOW + 5 * MIN }]) assert.match(verdict(answer({ saves: TWO, ...o })).real, /^The newest 2 sign offs were not saved/);
    // the check fails too: the sign offs of visitors show the same
    const down = verdict(answer({ saves: FAILED, change: { save: { state: 'down', summary: 'x' } } }));
    assert.deepEqual([down.s, real(down), down.step], ['fault', SAYS, 'save']);
    // "not known" is not said beside a sentence that already says so, or beside a step that failed
    const blind = { state: 'unread', why: 'read' };
    for (const o of [{ change: { save: { state: 'down', summary: 'x' } } }, { more: { state: 'unknown' } }, { change: { questions: { state: 'unknown', summary: 'x' } } }]) assert.equal(verdict(answer({ saves: blind, ...o })).real, '');
    // an answer that is too old itself, or none, says nothing
    assert.equal(mv.cards(answer({ saves: FAILED }), { now: NOW, readAt: NOW - 10 * MIN }).find((card) => card.key === 'save').text, 'Not known');
    for (const more of [{ readAt: NOW - 10 * MIN }, { failed: true }]) assert.deepEqual((({ real: said, link }) => [said, link])(verdict(answer({ saves: FAILED, open: { open: false } }), more)), ['', undefined]);
});

test('a step that needs a look is named with it, because it can be the reason', () => {
    const photo = verdict(answer({ saves: FAILED, change: { save: { state: 'warn', summary: 'x', detail: { photo: 'full', testedAt: iso(NOW - 2 * MIN) } } } }));
    assert.deepEqual([photo.s, photo.step, photo.link], ['warn', 'save', 'signoffs']);
    assert.match(photo.text, /the newest 3 sign offs were not saved\.$/);
    assert.match(photo.sub, /^The check could not save a photo\. They came from /);
    const form = verdict(answer({ saves: FAILED, change: { questions: { state: 'warn', summary: 'x' } } }));
    assert.deepEqual([form.step, form.sub.startsWith('The feedback form has no questions to show. ')], ['questions', true]);
    // email is not needed for a sign off, so its warning must not hide the sign offs that fail
    const mail = verdict(answer({ saves: FAILED, change: { mail: { state: 'warn', summary: 'x' } } }));
    assert.deepEqual([mail.step, /the newest 3 sign offs were not saved/.test(mail.text)], [undefined, true]);
});

test('a kiosk server that is down as well stands beside it, and the button stays with the sign offs', () => {
    const o = answer({ saves: FAILED });
    const down = verdict({ ...o, kioskDown: { id: 7 } });
    assert.equal(down.text, 'Visitors may not be able to sign off: the newest 3 sign offs were not saved, and the kiosk server does not answer.');
    assert.deepEqual([down.s, down.link, down.incidentId, down.dot], ['fault', 'signoffs', undefined, 'Newest 3 sign offs not saved']);
    const fixing = verdict(o, { kiosk: { id: 7, fixing: true, sub: 'A fix runs.' } });
    assert.equal(fixing.s, 'fault', 'a fix of the kiosk server does not repair the sign offs');
    const quiet = verdict({ ...o, kioskServer: { answers: false, checkedAt: iso(NOW - MIN) } });
    assert.deepEqual([quiet.s, quiet.link, quiet.dot], ['warn', 'signoffs', 'Newest 3 sign offs not saved']);
    assert.match(quiet.text, /were not saved, and the kiosk server is not answering\.$/);
    assert.equal(verdict({ ...answer(), kioskServer: { answers: false, checkedAt: iso(NOW - MIN) } }).link, undefined);
    // the Dashboard has to know that visitors are concerned (maintenance.js mtPaintDot)
    assert.deepEqual([down.warns, fixing.warns, quiet.warns], [true, true, true]);
    // also when they are older than the list behind the button
    const older = verdict({ ...answer({ saves: { ...FAILED, last: iso(NOW - 9 * DAY) } }), kioskDown: { id: 7 } });
    assert.deepEqual([older.warns, older.link, older.incidentId, older.s], [true, undefined, undefined, 'fault']);
    // the line under it says what ends the warning about the sign offs, and no more
    for (const v of [down, quiet]) assert.equal(v.sub, 'Sign off once on a tablet: a saved one ends this warning.');
    // closed, or 1 or 2 without a check: the kiosk server takes the sentence, and the line under it still tells of the sign offs
    const also = { kioskDown: { id: 7 } }, silent = { kioskServer: { answers: false, checkedAt: iso(NOW - MIN) } }, none = { state: 'unknown', note: 'The visitor path check is not running' };
    const shutDown = verdict({ ...answer({ saves: FAILED, open: { open: false } }), ...also });
    assert.deepEqual([shutDown.text, shutDown.link, !!shutDown.mayNot], ['The kiosk is closed, and the kiosk server does not answer.', undefined, false]);
    assert.match(shutDown.real, /^The newest 3 sign offs were not saved, the last one at 1:59 pm\.$/i);
    const two = { ...FAILED, n: 2, warns: false };
    for (const more of [also, silent]) {
        assert.match(verdict({ ...answer({ saves: two, more: none }), ...more }).real, /^The newest 2 sign offs were not saved, the last one at 1:59 pm\.$/i);
        assert.match(verdict({ ...answer({ saves: FAILED, more: none }), ...more }).text, /^Visitors may not be able to sign off: the newest 3 sign offs were not saved, and the kiosk server /);
    }
    assert.deepEqual((({ link, warns, mayNot }) => [link, !!warns, !!mayNot])(verdict({ ...answer({ saves: two }), ...silent })), ['signoffs', false, false], 'the button stays without a warning too');
    // an earlier read says from when it is, in each of them
    const kept = { ...FAILED, readAt: iso(NOW - 3 * MIN) };
    for (const v of [verdict({ ...answer({ saves: kept }), ...also }), verdict({ ...answer({ saves: kept }), ...silent }), verdict(answer({ saves: kept, open: { open: false } }))]) assert.match(v.real + ' ' + v.sub, /This was last read at 1:57 pm\. /i);
    // closed: both facts stay
    const shut = verdict({ ...answer({ saves: FAILED, open: { open: false } }), kioskServer: { answers: false, open: false, checkedAt: iso(NOW - MIN) } });
    assert.equal(shut.note, 'The kiosk server is not running now.');
    assert.ok(shut.sub.startsWith(shut.note + ' Visitors see the closed screen') && shut.real, shut.sub);
    // the line has room for one fact more, so the time of the check makes way
    const timed = (saves, byAdmin) => verdict({ ...answer({ saves, open: { open: false, byAdmin } }), nextRunAt: iso(NOW + 3 * MIN) }).sub;
    assert.deepEqual([timed(FAILED), timed()], ['Visitors see the closed screen.', 'Visitors see the closed screen. Checked 2 min ago, next check in 3 minutes.']);
    assert.deepEqual([timed(FAILED, true), timed(undefined, true)], ['Start kiosk on Operating Hours opens it.', 'Visitors see the closed screen. Start kiosk on Operating Hours opens it. Checked 2 min ago.']);
});

test('once a tablet has a name, the phone of a visitor does not count as a tablet, in the sentence and on the map', () => {
    const check = (list, status = 'ok') => ({ key: 'tablets', status, summary: 'x', detail: { onlineWindowSeconds: 180, devices: list.map(([name, age]) => ({ device_id: 'x', name, seconds_ago: age, online: age !== null && age <= 180 })) } });
    const state = (list) => { const t = tabletsOf(check(list), NOW); return [t.state, t.online]; };
    assert.deepEqual(state([[null, 20], [null, 30]]), ['online', 2], 'without any name every device counts, as before');
    assert.deepEqual(state([['Lobby', 20], [null, 30]]), ['online', 1]);
    assert.deepEqual(state([['Lobby', 3600], [null, 30]]), ['other', 0]);
    assert.deepEqual(state([['Lobby', 3600], [null, 7200]]), ['stopped', 0]);
    assert.deepEqual(state([['Lobby', 3600], [null, null]]), ['stopped', 0], 'a device without a time is no tablet that reports');
    const o = answer({ tablets: check([['Lobby', 3600], [null, 30]]) }), v = verdict(o);
    assert.equal(o.readiness.level, 'passed');
    assert.match(v.sub, /^Only a device without a name is reporting\./);
    assert.equal(o.readiness.tablets.gone, false, 'a tablet that nobody named yet looks the same, so nothing is called missing');
    const both = check([['Lobby', 20], [null, 30], [null, 40]]), box = (c) => mv.nodes(answer({ tablets: c }), [c], NOW).tablets.line;
    assert.match(verdict(answer({ tablets: both })).sub, /^1 tablet is online\./);
    assert.equal(box(both), '1 online');
    assert.equal(box(check([[null, 20], [null, 30]])), '2 online');
});
// <Jun Kai end>
