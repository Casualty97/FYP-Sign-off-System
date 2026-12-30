// Owner: Role 3, Jun Kai.
// When the pages hear of a database outage (backend/features/maintenance/databaseWatch.js), and the visitor path check that
// runs then (runner.js). No database, no real waiting.
// <Jun Kai start>
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createDatabaseWatch, EVERY_MS, SOONEST_MS, AGAIN_MS, SURE_MS, PAUSE_MS, QUIET_MS, REPEAT_MS, LONG_MS, KEEP_STRETCHES } = require('../../backend/features/maintenance/databaseWatch');
const { createRunner } = require('../../backend/features/maintenance/runner');
const { REUSE_MS, createLocalView } = require('../../backend/features/maintenance/localView');

const DAY = Date.parse('2026-12-29T02:00:00Z');
// A watch on a clock of its own. works(t): whether the database answers a question asked at t; no answer takes takesMs, a good one slowMs
// jumped(t): how far somebody has moved the clock of the PC by then. chance(): the length of the next pause, the longest one unless a test says so
function lab({ works, takesMs = 0, slowMs = 0, delayMs = 0, onDown, onBack, onAnswer, jumped = () => 0, chance = () => 0 } = {}) {
    let clock = 0, due = null;
    const asked = [], told = [];
    const timers = { setTimeout: (fn, ms) => { due = { fn, at: clock + ms }; return due; }, clearTimeout: () => { due = null; } };
    const watch = createDatabaseWatch({
        ask: async () => { const at = clock; asked.push(at); clock += works(at) === true ? slowMs : takesMs; const answer = works(at); if (answer === 'throws') throw new Error('no pool'); return { answers: answer, reason: answer === true ? null : takesMs ? 'no-answer-in-time' : 'ECONNREFUSED' }; },
        onDown: () => { told.push(['down', clock]); return onDown && onDown(); }, onBack: () => { told.push(['back', clock]); return onBack && onBack(); },
        ...(onAnswer && { onAnswer: () => onAnswer(clock) }),
        now: () => clock, clock: () => DAY + clock + jumped(clock), timers, chance
    });
    const settle = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
    // everything that is due up to that moment. jump: the PC slept, so the timer fires that much late
    const until = async (to, jump = 0) => { while (due && due.at <= to) { const next = due; due = null; clock = Math.max(clock, next.at) + jump; jump = 0; next.fn(); await settle(); } clock = Math.max(clock, to); };
    watch.start(delayMs);
    return { watch, asked, told, until };
}

test('a database that answers is asked every 6 to 10 seconds and starts nothing', async () => {
    const { asked, told, until, watch } = lab({ works: () => true });
    await until(60000);
    assert.deepEqual(asked, [0, 10000, 20000, 30000, 40000, 50000, 60000]);
    assert.deepEqual([told, watch.isDown()], [[], false]);
});

test('an outage is told within 20 seconds, once, and its end within 10', async () => {
    for (const cut of [1, 5000, 9999]) {
        const back = cut + 120000, { told, until, watch } = lab({ works: (t) => t < cut || t >= back });
        await until(cut + 60000);
        assert.equal(told.length, 1);
        assert.equal(watch.isDown(), true);
        assert.ok(told[0][0] === 'down' && told[0][1] - cut >= SURE_MS && told[0][1] - cut <= 20000, `told after ${told[0][1] - cut} ms`);
        await until(back + 60000);
        assert.equal(told.length, 2);
        assert.equal(watch.isDown(), false);
        assert.ok(told[1][0] === 'back' && told[1][1] - back <= 10000, `over after ${told[1][1] - back} ms`);
    }
});

test('a hiccup of up to 6 seconds is no outage, wherever it falls between two questions', async () => {
    for (let cut = 10000; cut < 20000; cut += 500) {
        const { told, until } = lab({ works: (t) => t < cut || t >= cut + SURE_MS });
        await until(90000);
        assert.deepEqual(told, [], `from ${cut}`);
    }
});

test('a database that hangs is told too, and a slow answer to one question is not', async () => {
    const hangs = lab({ works: (t) => t < 10000, takesMs: 1500 });
    await hangs.until(40000);
    assert.equal(hangs.told.length, 1);
    assert.ok(hangs.told[0][1] - 10000 <= 20000);
    const slow = lab({ works: (t) => t < 10000 || t > 10500, takesMs: 20000 });
    await slow.until(90000);
    assert.deepEqual(slow.told, []);
});

test('one good answer in the middle starts the count again, on the way down and on the way back', async () => {
    const bad = new Set([10000, 13500, 27000, 30500]), down = lab({ works: (t) => !bad.has(t) });
    await down.until(60000);
    assert.deepEqual([down.told, down.asked.includes(30500)], [[], true]);
    // down from 10 s on; one good answer at 20.5 s, then down again until 31 s
    const back = lab({ works: (t) => t < 10000 || t === 20500 || t >= 31000 });
    await back.until(60000);
    assert.deepEqual(back.told.map((x) => x[0]), ['down', 'back']);
    assert.ok(back.told[1][1] > 31000);
    assert.deepEqual(back.watch.outage().stretches, [[DAY + 10000, DAY + 20500], [DAY + 24000, DAY + 31000]], 'it worked in between, so that is no time away');
});

test('a database that is back for only a few seconds each time: each return ends a time, and together they are what it was away', async () => {
    for (const [away, back] of [[20000, 5000], [15000, 4000], [30000, 8000]]) for (const first of [10000, 13000, 17700]) {
        const end = first + 600000, { until, watch } = lab({ works: flapping(first, end, away, back), onDown: () => watch.pathFailed() });
        let real = 0;
        for (let at = first; at < end; at += 100) if (!flapping(first, end, away, back)(at)) real += 100;
        await until(end - 1000);
        assert.equal(watch.outage().repeats, true, 'also when each time is long enough to be told alone');
        await until(end + 100000);
        const o = watch.outage(), name = `${away}/${back} from ${first}: ${o.awayMs} of ${real} ms, ${o.times} times`;
        assert.ok(o.awayMs > 0.85 * real && o.awayMs < real + 60000, name);
        assert.ok(Math.abs(o.times - 600000 / (away + back)) <= 1, name);
    }
});

test('it goes on coming and going after a long time away in it, and an outage that is over keeps its times to itself', async () => {
    // over at about 60 s, away again from 300 s on for more than 5 minutes after that, with one good answer in it
    const long = lab({ works: (t) => t < 10000 || (t >= 60000 && t < 300000) || (t >= 420000 && t < 423500) || t >= 460000 });
    await long.until(30000);
    long.watch.pathFailed();
    await long.until(310000);
    long.watch.pathFailed();
    await long.until(440000);
    assert.deepEqual([long.watch.outage().repeats, long.watch.outage().times], [true, 2]);
    await long.until(500000);
    assert.equal(long.watch.isDown(), true, 'a minute of good answers ends it, not two answers');
    // one good answer in a first outage, and the third time comes 20 s after that one was over
    const next = lab({ works: (t) => t < 10000 || (t >= 20000 && t < 23500) || (t >= 40000 && t < 70000) || t >= 90000 });
    await next.until(65000);
    const [first, second] = next.watch.outage().stretches;
    assert.ok(next.told.length === 2 && first[0] === DAY + 10000 && second[1] < DAY + 50000);
    await next.until(85000);
    assert.ok(next.watch.outage().since >= DAY + 70000, 'the new one begins with its own first failed question');
});

test('a time that a slow answer ends lasts until that answer came', async () => {
    const { until, watch } = lab({ works: (t) => t < 10000 || t >= 30000, slowMs: 1200 });
    await until(60000);
    assert.deepEqual(watch.outage().stretches, [[DAY + 11200, DAY + 33400]], 'asked at 32.2 s');
});

test('a PC that slept between two failed questions is not an outage of that length', async () => {
    const { told, until } = lab({ works: (t) => t < 10000 || t > 200000 });
    await until(10000);
    await until(13500, 100000); // the next question comes 100 s late and fails too, because MySQL starts after the PC
    assert.deepEqual(told, []);
    assert.ok(100000 > PAUSE_MS);
    await until(150000);
    assert.equal(told.length, 1, 'it still fails 6 seconds later, so it is down');
});

test('a question that throws counts as no answer, and a listener that fails stops nothing', async () => {
    const { told, until } = lab({ works: (t) => (t < 10000 || t >= 40000 ? true : 'throws'), onDown: () => { throw new Error('the check failed'); } });
    await until(80000);
    assert.deepEqual(told.map((x) => x[0]), ['down', 'back']);
});

test('the outage has the time of its first failed question and of the first answer after it, and what the questions met', async () => {
    const { until, watch } = lab({ works: (t) => t < 15000 || t >= 60000 });
    await until(10000);
    assert.equal(watch.outage(), null);
    await until(30000);
    assert.deepEqual(watch.outage(), { since: DAY + 20000, until: null, failures: 3, timedOut: 0, message: 'ECONNREFUSED', lastFailedAt: DAY + 27000, pathFailures: 0, times: 1, awayMs: 0, stretches: [[DAY + 20000, null]], repeats: false });
    await until(90000);
    const o = watch.outage();
    assert.deepEqual([o.since - DAY, o.until - DAY, o.failures], [20000, 62000, 12]);
    assert.ok(o.lastFailedAt < DAY + 60000);
    // a second one is a new one, and a hiccup is none
    const two = lab({ works: (t) => !(t >= 15000 && t < 40000) && !(t >= 70000 && t < 73000) && !(t >= 100000 && t < 130000), takesMs: 1500 });
    await two.until(99000);
    assert.ok(two.watch.outage().since < DAY + 25000);
    await two.until(125000);
    assert.ok(two.watch.outage().since >= DAY + 100000 && two.watch.outage().until === null);
    assert.equal(two.watch.outage().timedOut, two.watch.outage().failures);
});

// away for down ms and back for up ms, from from to to
const flapping = (from, to, down, up) => (t) => !(t >= from && t < to && (t - from) % (down + up) < down);

test('the third stretch of failed questions within a minute of the one before it is an outage, from the first one on', async () => {
    const failsAt = (...bad) => lab({ works: (t) => !bad.includes(t) });
    const { told, until, watch } = failsAt(10000, 23500, 37000);
    await until(35000);
    assert.deepEqual([told, watch.outage()], [[], null], 'two of them are no outage');
    await until(60000);
    assert.deepEqual(told, [['down', 37000]], 'its first failed question tells it');
    const o = watch.outage();
    assert.deepEqual([o.since - DAY, o.times, o.repeats, o.stretches.length, o.until], [10000, 3, false, 3, null]);
    watch.pathFailed();
    assert.equal(watch.outage().repeats, true);
    assert.deepEqual([o.stretches[0], o.failures], [[DAY + 10000, DAY + 13500], 3]);
    await until(120000);
    assert.deepEqual([watch.isDown(), watch.shaky(), watch.outage().repeats], [false, null, false], 'it is over after a minute');
    // the same three with more than a minute in between are three hiccups
    const apart = failsAt(10000, 83500, 157000, 230500);
    await apart.until(400000);
    assert.deepEqual([apart.told, apart.watch.outage(), apart.asked.includes(234000)], [[], null, true]);
});

test('a database that comes and goes is one outage, over after a minute of good answers, with one check a minute until then', async () => {
    const end = 80000 + 8 * 80000, { told, until, watch } = lab({ works: flapping(10000, end, 40000, 40000), onDown: () => watch.pathFailed() });
    await until(end + 200000);
    const kinds = told.map((x) => x[0]), of = (kind) => told.filter((x) => x[0] === kind).map((x) => x[1]);
    assert.deepEqual(kinds.filter((k, i) => k !== kinds[i - 1]), ['down', 'back', 'down', 'back'], 'the first outage and its end at once, then one more');
    assert.ok(of('back')[0] < 60000, 'the first return is told at once');
    const again = of('down').slice(1), last = end - 30000; // the database is there from then on
    assert.ok(again[0] - 90000 <= EVERY_MS, 'the second time at its first failed question');
    for (let i = 1; i < again.length; i++) assert.ok(again[i] - again[i - 1] >= QUIET_MS, `${again[i] - again[i - 1]} ms between two checks`);
    assert.ok(again.length > 4 && of('back')[1] - last >= QUIET_MS && of('back')[1] - last < QUIET_MS + 3 * AGAIN_MS, `over ${of('back')[1] - last} ms after the last time`);
    const o = watch.outage(), away = o.stretches.reduce((sum, [from, to]) => sum + to - from, 0);
    assert.deepEqual([o.times, o.awayMs, o.repeats], [o.stretches.length, away, false]);
    assert.ok(o.times === 8 && o.until === o.stretches[7][1] && Math.abs(o.until - DAY - last) <= AGAIN_MS && away < 0.6 * (o.until - o.since));
});

test('while it comes and goes the first good answer each time asks the detection to look, and no hiccup or slow answer does', async () => {
    const run = async (works, more = {}) => { const looks = [], l = lab({ works, onDown: () => l.watch.pathFailed(), onAnswer: (at) => looks.push(at), ...more }); await l.until(400000); return { looks, asked: l.asked, works }; };
    const away = (t) => t >= 10000 && t < 250000 && (t - 10000) % 30000 < 12000, goes = await run((t) => !away(t));
    assert.ok(goes.looks.length >= 4, goes.looks.join());
    for (const at of goes.looks) { const before = goes.asked.filter((t) => t < at).pop(); assert.ok(!away(at) && away(before), `${at}: the first good one after a failed one`); }
    assert.ok(goes.looks.every((at) => at < 260000), 'not while it stays');
    for (const [name, works] of [['healthy', () => true], ['one hiccup', (t) => t < 10000 || t >= 14000], ['down and back', (t) => t < 10000 || t >= 70000]]) assert.deepEqual((await run(works)).looks, [], name);
    assert.deepEqual((await run((t) => t < 10000 || t > 10500, { takesMs: 20000 })).looks, [], 'one slow answer');
    assert.deepEqual((await run((t) => !away(t), { onDown: null })).looks, [], 'no path check failed: only the question does');
});

test('a failed question within 5 minutes after an outage is told at once, and one after that is a hiccup again', async () => {
    for (const [later, tells] of [[REPEAT_MS - 30000, true], [REPEAT_MS + 30000, false]]) {
        let one = null; // the first question from then on
        const { told, until, watch } = lab({ works: (t) => { if (one === null && t >= 50000 + later) one = t; return t !== one && (t < 10000 || t >= 50000); }, onDown: () => watch.pathFailed() });
        await until(50000 + later + 40000);
        assert.ok(one !== null);
        assert.deepEqual(told.map((x) => x[0]), tells ? ['down', 'back', 'down'] : ['down', 'back'], `${later}`);
        if (tells) assert.equal(told[2][1], one);
    }
});

test('the length of an outage does not follow a clock that is set in the middle of it', async () => {
    for (const minutes of [60, -60, 0]) {
        const { until, watch } = lab({ works: (t) => t < 15000 || t >= 60000, jumped: (t) => (t > 30000 ? minutes * 60000 : 0) });
        await until(90000);
        const o = watch.outage();
        assert.deepEqual([o.since - DAY, o.until - DAY, o.lastFailedAt - DAY], [20000, 62000, 58500], `${minutes} minutes`);
        assert.deepEqual([o.stretches, o.awayMs], [[[DAY + 20000, DAY + 62000]], 42000]);
    }
});

test('a failed path check counts for the outage it falls into, and for no other', async () => {
    const { until, watch } = lab({ works: (t) => t < 10000 || (t >= 60000 && t < 600000) || t >= 640000 });
    watch.pathFailed();
    await until(13500);
    watch.pathFailed(); // a regular check, before the outage is told
    await until(30000);
    assert.equal(watch.outage().pathFailures, 1);
    watch.pathFailed();
    await until(100000);
    watch.pathFailed(); // after the end: it is no fault of that outage
    assert.equal(watch.outage().pathFailures, 2);
    await until(630000);
    assert.equal(watch.outage().pathFailures, 0);
});

test('one good answer turns nothing green while the database comes and goes, once a path check failed too', async () => {
    const { until, watch } = lab({ works: flapping(10000, 900000, 40000, 40000) });
    await until(30000);
    watch.pathFailed();
    assert.equal(watch.shaky(), null, 'the first outage is told and ended at once');
    await until(110000);
    assert.equal(watch.shaky(), null, 'no path check failed in it yet');
    watch.pathFailed();
    await until(150000);
    const ago = watch.shaky();
    assert.ok(ago >= 18 && ago <= 24, `${ago} s ago`);
    // from then on every path check passes, so only this question still fails
    await until(110000 + REPEAT_MS - 1000);
    assert.deepEqual([watch.shaky() !== null, watch.outage().repeats], [true, true]);
    await until(110000 + REPEAT_MS + 1000);
    assert.deepEqual([watch.shaky(), watch.outage().repeats, watch.outage().until, watch.isDown()], [null, false, null, true]);
    await until(5000000);
    assert.deepEqual([watch.shaky(), watch.isDown()], [null, false]);
});

test('a database that comes and goes for hours keeps the times of 500 stretches, and the count and the time of all', async () => {
    const { until, watch } = lab({ works: flapping(10000, 24010000, 20000, 20000) });
    await until(24200000);
    const o = watch.outage();
    assert.ok(o.times > 580 && o.stretches.length === KEEP_STRETCHES, `${o.times} times`);
    assert.equal(o.stretches.reduce((ms, [from, to]) => ms + to - from, 0), o.awayMs, 'the last one holds the time of the ones after it, and no more');
    assert.ok(o.awayMs > 10500000 && o.awayMs < 13500000 && o.stretches[KEEP_STRETCHES - 1][1] < o.until, `${o.awayMs} ms`);
});

// ---------- what proves that the database worked ----------
test('while the question fails and the path check passes there is no outage, and one that follows begins at most a minute early', async () => {
    let broken = false;
    const { told, until, watch } = lab({ works: (t) => t < 10000, onDown: () => (broken ? watch.pathFailed() : watch.worked()) });
    await until(600000);
    assert.equal(watch.outage().pathFailures, 0, 'nothing of it is written');
    const downs = told.map((x) => x[1]);
    const gaps = downs.slice(1).map((at, i) => at - downs[i]), long = gaps.filter((ms) => ms < QUIET_MS);
    assert.ok(downs.length >= 9 && gaps.every((ms) => ms >= LONG_MS && ms < QUIET_MS + AGAIN_MS) && long.length === 2, `one more look a minute, and a second one in 5 minutes: ${gaps}`);
    broken = true;
    await until(680000);
    const o = watch.outage();
    assert.deepEqual([o.pathFailures > 0, o.times, o.failures < 45], [true, 1, true], 'the failed questions of before are not in it either');
    assert.ok(o.since - DAY > 600000 - QUIET_MS - AGAIN_MS, `it begins ${600000 - (o.since - DAY)} ms early`);
});

test('a path check that passes ends the time before it at the last one that failed, or at the good answer in between', async () => {
    const { until, watch } = lab({ works: (t) => t < 10000 || (t >= 62000 && t < 63000) });
    await until(16500);
    watch.pathFailed();
    await until(40000);
    watch.worked();
    assert.equal(watch.outage().stretches[0][1], null, 'the next question tells whether it goes on');
    await until(45000);
    let o = watch.outage();
    assert.deepEqual(o.stretches, [[DAY + 10000, DAY + 16500], [DAY + 41500, null]]);
    await until(63000);
    watch.worked();
    await until(70000);
    o = watch.outage();
    assert.deepEqual([o.stretches[1], o.stretches.length, o.awayMs], [[DAY + 41500, DAY + 59000 + 3500], 3, 27500], 'one good answer and a check that passed say the same');
});

test('a path check that failed in an earlier time says nothing about this one', async () => {
    const { until, watch } = lab({ works: (t) => t < 10000 || (t >= 30000 && t < 600000) });
    await until(16500);
    watch.pathFailed();
    await until(610000);
    watch.worked();
    await until(620000);
    const o = watch.outage();
    assert.deepEqual([o.times, o.since - DAY > 610000], [1, true]);
});

test('an outage ends with its last stretch, and a check that passed right after it changes nothing', async () => {
    const { until, watch } = lab({ works: (t) => t < 10000 || t >= 60000 });
    await until(16500);
    watch.pathFailed();
    await until(60500);
    watch.worked();
    await until(90000);
    assert.deepEqual([watch.outage().stretches, watch.outage().until - DAY], [[[DAY + 10000, DAY + 62500]], 62500]);
});

test('a trouble that no page showed is no outage that was told: a hiccup soon after it is one', async () => {
    for (const [failed, tells] of [[false, 2], [true, 3]]) {
        const { told, until, watch } = lab({ works: (t) => (t < 10000 || t >= 25000) && !(t >= 140000 && t < 144000), onDown: () => (failed ? watch.pathFailed() : watch.worked()) });
        await until(200000);
        assert.deepEqual(told.map((x) => x[0]).slice(0, 3), ['down', 'back', 'down'].slice(0, tells), `path check failed: ${failed}`);
    }
});

test('no answer for 15 seconds gets a path check although one ran less than a minute ago, once more a minute at most', async () => {
    // an outage, then one failed question whose path check passes, and 9 seconds after it no answer for 2 minutes
    const make = (first) => { let one = null; return lab({ works: (t) => { if (one === null && t >= 100000) one = t; return t < 10000 || (t >= 50000 && t !== one && !(one !== null && t >= one + 9000 && t < one + 129000)); }, onDown: first }); };
    const { told, until, watch } = make(() => (told.length === 1 ? watch.pathFailed() : watch.worked()));
    const downs = () => told.filter((x) => x[0] === 'down').map((x) => x[1]);
    await until(220000);
    const from = downs()[1] + 3 * AGAIN_MS, long = downs()[2] - from;
    assert.ok(long >= LONG_MS && long < LONG_MS + AGAIN_MS, `${long} ms after it began`);
    assert.ok(downs().length === 5 && downs().slice(1, -2).every((at, i) => downs()[i + 3] - at >= QUIET_MS), `never more than two in a minute: ${downs()}`);
    // one that a path check saw needs no other
    const seen = make(() => seen.watch.pathFailed());
    await seen.until(from);
    seen.watch.pathFailed();
    await seen.until(from + 40000);
    assert.equal(seen.told.filter((x) => x[0] === 'down').length, 2);
});

test('an outage that comes and goes begins at the first of its own stretches', async () => {
    const failsAt = (...bad) => lab({ works: (t) => !bad.includes(t) });
    // a hiccup long before, then three near ones
    const long = failsAt(10000, 503500, 517000, 530500);
    await long.until(540000);
    assert.deepEqual([long.told, long.watch.outage().since - DAY, long.watch.outage().times], [[['down', 530500]], 503500, 3]);
    // a hiccup, then an outage that was told, then it fails again: the outage that was told is not in the new one
    const after = failsAt(10000, 23500, 27000, 30500, 47500);
    await after.until(37500);
    assert.deepEqual([after.told.map((x) => x[0]), after.watch.outage().since - DAY, after.watch.outage().times], [['down', 'back'], 23500, 1]);
    await after.until(47500);
    assert.deepEqual([after.told.length, after.watch.outage().since - DAY, after.watch.outage().times], [3, 47500, 1]);
    // a path check that failed in one of its first stretches counts for it
    const checked = failsAt(10000, 23500, 37000);
    await checked.until(24000);
    checked.watch.pathFailed();
    await checked.until(37000);
    assert.equal(checked.watch.outage().pathFailures, 1);
    // the PC slept in the first one: what was asked before that is not in it
    const slept = failsAt(10000, 53500, 67000);
    await slept.until(10000);
    await slept.until(53500, 40000);
    await slept.until(67000);
    assert.deepEqual([slept.told, slept.watch.outage().since - DAY, slept.watch.outage().awayMs], [[['down', 67000]], 53500, 3500]);
});

test('no outage is kept of a database that was not there since the start, nor of one in which the PC slept', async () => {
    const late = lab({ works: (t) => t >= 60000 });
    await late.until(90000);
    assert.deepEqual([late.told.map((x) => x[0]), late.watch.outage()], [['down', 'back'], null]);
    const slept = lab({ works: (t) => t < 5000 || t > 3600000 });
    await slept.until(40000);
    assert.equal(slept.watch.outage().until, null);
    await slept.until(45000, 3600000);
    await slept.until(3680000);
    assert.deepEqual([slept.watch.isDown(), slept.watch.outage()], [false, null]);
    // the PC slept after the first failed questions: the outage begins after the sleep
    const early = lab({ works: (t) => t < 15000 });
    await early.until(24000);
    await early.until(3640000, 3600000);
    assert.ok(early.watch.outage().since > DAY + 3600000);
});

test('nothing is asked before its first question is due, nor after it was stopped, and a second start changes nothing', async () => {
    const { asked, until, watch } = lab({ works: () => true, delayMs: 60000 });
    await until(59999);
    assert.deepEqual(asked, []);
    watch.start(0);
    await until(60000);
    assert.deepEqual(asked, [60000]);
    watch.stop();
    await until(200000);
    assert.equal(asked.length, 1);
});

test('each pause has another length, so a database that goes away in the rhythm of the question is told', async () => {
    const turns = (list) => { let i = 0; return () => list[i++ % list.length]; };
    const steady = lab({ works: () => true, chance: turns([0, 0.5, 0.999]) });
    await steady.until(30000);
    assert.deepEqual(steady.asked, [0, 10000, 18000, 24004, 34004].filter((at) => at <= 30000));
    assert.deepEqual([EVERY_MS, SOONEST_MS], [10000, 6000]);
    // away for 6 of every 10 seconds, for 10 minutes. The steady pause finds it well each time: that is the case
    const away = (from) => ({ works: (t) => t < from || (t - from) % 10000 >= 6000 || t > from + 600000 });
    for (const from of [11000, 12000, 13000]) {
        const same = lab(away(from));
        await same.until(from + 600000);
        assert.deepEqual([same.told, same.watch.isDown()], [[], false], `steady, from ${from}`);
        for (const list of [[0.3, 0.8, 0.1, 0.6], [0.9, 0.2, 0.5], [0.1, 0.35, 0.7, 0.95, 0.5]]) {
            const other = lab({ ...away(from), chance: turns(list) });
            await other.until(from + 600000);
            assert.ok(other.told[0] && other.told[0][1] - from <= 90000, `${list} from ${from}: ${other.told[0]}`);
        }
    }
    // while it is down the pause is the short one, whatever chance says
    const down = lab({ works: (t) => t < 10000, chance: () => 0.999 });
    await down.until(30000);
    assert.deepEqual(down.asked.map((at, i, all) => at - (all[i - 1] ?? at)).slice(3), down.asked.slice(3).map(() => AGAIN_MS));
});

test('without another source each pause is drawn at random', async () => {
    const real = Math.random, waits = [];
    Math.random = () => 0.5;
    try {
        const watch = createDatabaseWatch({ ask: async () => ({ answers: true }), onDown() {}, onBack() {}, now: () => 0, timers: { setTimeout: (fn, ms) => { waits.push([fn, ms]); return {}; }, clearTimeout() {} } });
        watch.start();
        waits[0][0]();
        for (let i = 0; i < 8; i++) await Promise.resolve();
        assert.deepEqual(waits.map((wait) => wait[1]), [0, 8000]);
    } finally { Math.random = real; }
});

test('an answer that comes after the watch was stopped starts nothing', async () => {
    let answer;
    const asked = [], told = [];
    const timers = { setTimeout: (fn) => { asked.push(fn); return {}; }, clearTimeout() {} };
    const watch = createDatabaseWatch({ ask: () => new Promise((resolve) => { answer = resolve; }), onDown: () => told.push('down'), onBack: () => told.push('back'), now: () => 0, timers });
    watch.start();
    asked[0]();
    await Promise.resolve();
    watch.stop();
    answer({ answers: true });
    await new Promise(setImmediate);
    assert.deepEqual([asked.length, told], [1, []]);
});

test('a question that hung is followed 3.5 seconds after it began, and half a second after its end at the earliest', async () => {
    for (const [takesMs, gap] of [[0, 3500], [2500, 3500], [3400, 3900], [6000, 6500]]) {
        const { asked, until } = lab({ works: (t) => t < 10000, takesMs });
        await until(60000);
        assert.deepEqual([asked[2] - asked[1], asked[3] - asked[2]], [gap, gap], `${takesMs} ms`);
    }
    // so a return of 3 seconds is seen between questions that hang for 2.5 s
    const { until, watch } = lab({ works: flapping(10000, 310000, 15000, 3000), takesMs: 2500, onDown: () => watch.pathFailed() });
    await until(309000);
    assert.ok(watch.outage().times >= 15, `${watch.outage().times} of 17`);
});

test('the watch counts every answer, so it never gets the one that the pages share', async () => {
    let asked = 0;
    const view = createLocalView({ pool: () => ({ getConnection: (done) => { asked += 1; done(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })); } }) });
    await view.ping();
    await view.ping();
    assert.equal(asked, 1);
    assert.equal((await view.ping({ fresh: true })).answers, false);
    assert.equal(asked, 2);
    assert.ok(REUSE_MS > 0);
});

// ---------- the check that runs then ----------
const ok = { state: 'ok', ms: 5, summary: 'fine' }, down = { state: 'down', ms: 1, summary: 'The database did not answer: ECONNREFUSED' };
function checks({ db, isDown, saves = [], questions = ok }) {
    const calls = { db: 0, questions: 0 }, waited = [], steps = {};
    for (const key of ['start', 'mail']) steps[key] = async () => ok;
    steps.questions = async () => { calls.questions += 1; return questions; };
    steps.db = async () => db(++calls.db);
    steps.save = async ({ trigger }) => { saves.push(trigger); return ok; };
    return { calls, waited, runner: createRunner({ steps, isDown, wait: async (ms) => { waited.push(ms); }, stepGuardMs: 50 }) };
}

test('a planned check that falls into a hiccup asks the database once more, about 6 seconds later, and passes', async () => {
    const { runner, calls, waited } = checks({ db: (n) => (n === 1 ? down : ok) });
    const run = await runner.runNow({ trigger: 'timer' });
    assert.deepEqual([run.state, calls.db, waited.length], ['ok', 2, 1]);
    assert.ok(waited[0] > 5000 && waited[0] <= 6000);
});

test('a database that fails twice is down, and while it is known to be down it is asked once', async () => {
    const twice = checks({ db: () => down }), run = await twice.runner.runNow({ trigger: 'timer' });
    assert.deepEqual([run.state, twice.calls.db, run.steps.map((s) => s.state).join()], ['down', 2, 'ok,down,skipped,skipped,ok']);
    const known = checks({ db: () => down, isDown: () => true });
    assert.equal((await known.runner.runNow({ trigger: 'button' })).state, 'down');
    assert.deepEqual([known.calls.db, known.waited], [1, []]);
    // only the database has hiccups: another step that failed is told as it is
    const other = checks({ db: () => ok, questions: { ...down, summary: 'No question set' } });
    assert.equal((await other.runner.runNow({ trigger: 'timer' })).state, 'down');
    assert.deepEqual([other.calls.questions, other.waited], [1, []]);
});

test('a check that an outage started leaves the time of the next regular one as it is', async () => {
    let clock = 0;
    const ok3 = async () => ok, runner = createRunner({ steps: { start: ok3, db: ok3, questions: ok3, save: ok3, mail: ok3 }, now: () => clock, stepGuardMs: 50 });
    const next = () => Date.parse(runner.status().nextRunAt);
    runner.start();
    clock = 60000;
    await runner.runNow({ trigger: 'timer' });
    clock = 200000;
    await runner.runNow({ trigger: 'database' });
    assert.equal(next(), 360000);
    await runner.runNow({ trigger: 'button' });
    assert.equal(next(), 500000, 'Check now moves it, as before');
    runner.stop();
});

test('the database step says at once that it failed, and one good answer is no pass while the database comes and goes', async () => {
    const seen = [], look = (answer, ago, asked = []) => createRunner({
        steps: { start: async () => ok, db: async () => { seen.push('db'); return answer; }, questions: async () => { seen.push('questions'); return ok; }, save: async () => ok, mail: async () => { seen.push('mail'); return ok; } },
        isDown: () => true, onNoDatabase: () => seen.push('failed'), shaky: () => { asked.push(1); return ago; }, stepGuardMs: 50
    }).runNow({ trigger: 'database' });
    const db = (run) => run.steps.find((s) => s.key === 'db'), asked = [];
    assert.deepEqual([(await look(down, 12, asked)).state, seen.splice(0), asked], ['down', ['db', 'failed', 'mail'], []]);
    const run = await look(ok, 12);
    assert.deepEqual([run.state, db(run).state, db(run).summary, seen.splice(0)], ['warn', 'warn', 'It answers now, but it comes and goes: 12 s ago it did not answer', ['db', 'questions', 'mail']]);
    assert.deepEqual([(await look(ok, null)).state, seen.splice(0)], ['ok', ['db', 'questions', 'mail']]);
    // a missing table is an answer too, and both are said, the database first
    const missing = { state: 'warn', ms: 1, summary: 'Table maintenance_probe is missing' };
    assert.equal(db(await look(missing, 12)).summary, 'It answers now, but it comes and goes: 12 s ago it did not answer. Table maintenance_probe is missing');
    assert.equal(db(await look(missing, null)).summary, 'Table maintenance_probe is missing');
});

test('the open connection is asked once at a time, and no answer in 1.5 seconds is none', async () => {
    let free = null, asked = 0;
    const { runner } = checks({ db: () => { asked += 1; return new Promise((resolve) => { free = resolve; }); } });
    const began = Date.now(), first = runner.stillAnswers();
    assert.equal(await runner.stillAnswers(), false, 'one question is out already');
    assert.deepEqual([await first, asked], [false, 1]);
    assert.ok(Date.now() - began >= 1400 && Date.now() - began < 5000);
    free(ok);
    await new Promise(setImmediate);
    const next = runner.stillAnswers();
    await new Promise(setImmediate);
    free(ok);
    assert.deepEqual([await next, asked], [true, 2]);
    for (const [answer, still] of [[{ ...ok, state: 'warn' }, true], [down, false]]) assert.equal(await checks({ db: () => answer }).runner.stillAnswers(), still, answer.state);
    assert.equal(await checks({ db: () => { throw new Error('no pool'); } }).runner.stillAnswers(), false);
    assert.equal(await createRunner({}).stillAnswers(), false, 'the path check has not started');
});

test('a run that is still going counts for the change only when it shows it', async () => {
    const shows = (run) => run.steps.some((s) => s.key === 'db' && s.state === 'down');
    const old = checks({ db: (n) => (n === 1 ? ok : down), isDown: () => true });
    const going = old.runner.runNow({ trigger: 'timer' }), fresh = await old.runner.runFresh({ trigger: 'database' }, shows);
    assert.deepEqual([(await going).state, fresh.state, fresh.trigger], ['ok', 'down', 'database']);
    const seen = checks({ db: () => down, isDown: () => true });
    const first = seen.runner.runNow({ trigger: 'timer' });
    assert.equal(await seen.runner.runFresh({ trigger: 'database' }, shows), await first, 'no second run that says the same');
    assert.equal(seen.calls.db, 1);
});

test('the admin server runs a check at the change, and the anomaly detection after the one that ends it', async (t) => {
    const feature = (name) => require.resolve('../../backend/features/' + name);
    const told = [], use = {}, world = { answers: false, down: true, outage: null, shaky: null };
    const stub = (name, exports) => {
        const file = feature(name), before = require.cache[file];
        require.cache[file] = { id: file, filename: file, loaded: true, exports };
        t.after(() => { if (before) require.cache[file] = before; else delete require.cache[file]; });
    };
    const real = feature('maintenance/runner'), before = require.cache[real];
    delete require.cache[real];
    t.after(() => { require.cache[real] = before; });
    stub('maintenance/databaseWatch', { createDatabaseWatch: (o) => Object.assign(use, o) && { start: (ms) => told.push('asks after ' + ms), isDown: () => world.down, pathFailed: () => told.push('path check failed'), worked: () => { world.worked = (world.worked || 0) + 1; }, shaky: () => world.shaky, outage: () => world.outage } });
    stub('maintenance/localView', { ping: async (how) => { assert.deepEqual(how, { fresh: true }); return { answers: world.answers }; } });
    stub('maintenance/wallPresence', { start() {}, state: () => null });
    stub('maintenance/checksLog', { warm() {}, save: (entry) => told.push(entry.trigger + ' ' + entry.steps.map((s) => s.key + ' ' + s.state).slice(0, 2).join(', ')) });
    stub('maintenance/realSaves', { now: async () => null });
    stub('maintenance/saveCheck', { GUARD_MS: 1000, createSaveCheck: () => ({ run: async () => ({ state: 'ok', summary: '' }) }) });
    stub('aiops/engine', { quiet: () => ({}), runNow: async (options) => { told.push('detection ' + JSON.stringify(options)); }, lookAgain: () => { told.push('detection looks again'); } });
    let asked = 0;
    const good = async () => ({ state: 'ok', summary: '' });
    stub('maintenance/probes', { makeRequester: () => null, startScreen: good, questions: good, mail: good, database: async () => { asked += 1; return world.answers || world.open ? good() : { state: 'down', summary: 'no answer' }; } });
    const runner = require(real);
    runner.startOnServer({ port: 1, host: '127.0.0.1' });
    t.after(() => runner.stop());
    assert.deepEqual(told.splice(0), ['asks after 60000'], 'the first question comes with the first check');
    assert.equal((await use.ask()).answers, false);
    assert.equal('outage' in runner.pathInput(), false);
    await use.onDown();
    assert.deepEqual(told.splice(0), ['path check failed', 'database start ok, db down']);
    assert.equal(asked, 2, 'once for the question on the open connection, and once for the check: the watch knows it already, so the step is not tried twice');
    // only new connections fail: the open one still answers, so that is no failed question
    world.open = true;
    assert.deepEqual(await use.ask(), { answers: true });
    Object.assign(world, { answers: true, down: false, open: false });
    asked = 0;
    assert.deepEqual([(await use.ask()).answers, asked], [true, 0], 'an answer needs no second question');
    world.outage = { since: 1, until: 2 };
    assert.deepEqual(runner.pathInput().outage, { since: 1, until: 2 }, 'the anomaly detection reads it here');
    await use.onBack();
    assert.deepEqual(told.splice(0), ['database start ok, db ok', 'detection {"extra":true}']);
    assert.equal(world.worked, 1, 'a check that passed tells the watch');
    use.onAnswer();
    assert.deepEqual(told.splice(0), ['detection looks again'], 'a good answer while it comes and goes');
    // the regular check that is going when a database that came and went has stayed for a minute still says so: one more follows
    world.shaky = 40;
    const going = runner.runNow({ trigger: 'timer' });
    const back = use.onBack();
    await going;
    world.shaky = null;
    await back;
    assert.deepEqual(told.splice(0), ['timer start ok, db warn', 'database start ok, db ok', 'detection {"extra":true}']);
});
// <Jun Kai end>
