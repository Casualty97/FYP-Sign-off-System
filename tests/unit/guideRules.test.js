// Owner: Role 3, Jun Kai.
// Unit tests for the rules for working through a slow database incident (backend/features/maintenance/guideRules.js):
// what each check may say, which step comes next, when a new reading counts as better, and the summary of the saved
// steps. Every test passes in its own fixed time. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const rules = require('../../backend/features/maintenance/guideRules');
const { detectServices, LATENCY_FLOOR_MS } = require('../../backend/features/aiops/detectors');

const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-17T06:00:00.000Z'); // 2:00 pm in Singapore, so at(14) is 2:14 pm
const at = (min, sec = 0) => T0 + min * MIN + sec * 1000;
const iso = (ms) => new Date(ms).toISOString();
const EVERY = 300;            // seconds between two health rounds
const MAX_AGE = 11 * MIN;     // healthRecorder.maxAgeMs('database') with that setting
const JUMP = 5000;

// one health round as healthRecorder.runs() keeps it; ms null means that the database check failed
const round = (time, ms, more = {}) => ({
    at: iso(time), ...more,
    results: [{ key: 'kiosk', status: 'ok', latencyMs: 4 }, { key: 'database', status: ms === null ? 'down' : ms > 1000 ? 'warn' : 'ok', latencyMs: ms }]
});
const EVIDENCE = { metric: 'database_latency', value: 1310, baseline: 11, spread: 1, z: 371.1, unit: 'ms', runs: 3, since: iso(at(14)), rule: 2 };
// normal rounds from 1:04 pm to 2:09 pm, slow ones from 2:14 pm on
const HOUR = Array.from({ length: 14 }, (_, i) => round(at(-56 + 5 * i), 11));
const SLOW = [round(at(14), 1240), round(at(15), 1310, { followUp: true }), round(at(16), 1190, { followUp: true })];

const STARTED = at(-300);
// a reading of the guide at a time of day, on a steady clock that ran along with it
const reading = (min, ms, more = {}) => ({
    ms, failed: ms === null, line: 500, usual: 11, at: at(min), steady: at(min) - STARTED, pid: 4120, started: STARTED, rounds: 'ok', ...more
});
const resultOf = (before, after) => rules.compare(before, after, JUMP);

test('the alarm line is the one the detector raises the incident at, for every sensitivity', () => {
    // the first round of the list counts as a wake up, so one more stands in front
    const usual = (values) => [round(at(-120), 11), ...Array.from({ length: 18 }, (_, i) => round(at(-90 + 5 * i), values[i % values.length]))];
    const alarmAt = (values, ms, sensitivity) => detectServices({
        runs: [...usual(values), round(at(0), ms), round(at(5), ms)], now: at(5), sensitivity, everySeconds: EVERY
    }).find((a) => a.kind === 'slow');
    const lowest = (values, sensitivity) => {
        for (let ms = LATENCY_FLOOR_MS; ms < 900; ms++) {
            const found = alarmAt(values, ms, sensitivity);
            if (found) return [ms, Math.ceil(rules.alarmLine(found.evidence, sensitivity))];
        }
        return null;
    };
    assert.deepEqual([1, 2, 3, 4, 5].map((s) => lowest([340, 400, 460], s)), [[760, 760], [670, 670], [610, 610], [568, 568], [532, 532]]);
    assert.deepEqual(lowest([11, 12, 13], 3), [500, 500], 'a fast database still needs half a second');
    // every usual answer the same: the detector takes the swing of 0 as 1 ms
    assert.deepEqual(lowest([499], 3), [503, 503]);
    assert.equal(rules.alarmLine({ metric: 'database_latency', baseline: 499, spread: 0 }, 3), 502.5);
});

test('no alarm line from evidence or a setting that is missing, text or not a real number', () => {
    const line = (more) => rules.alarmLine({ ...EVIDENCE, ...more }, 3);
    assert.equal(line({}), 500);
    for (const bad of [undefined, null, '11', NaN, Infinity, -1, true]) {
        assert.equal(line({ baseline: bad }), null, `baseline ${bad}`);
        assert.equal(line({ spread: bad }), null, `spread ${bad}`);
    }
    for (const bad of [undefined, null, 0, 6, 2.5, '3', 'constructor']) assert.equal(rules.alarmLine(EVIDENCE, bad), null, `sensitivity ${bad}`);
    assert.equal(line({ metric: 'cpu' }), null, 'the usual CPU use is no answer time');
    assert.equal(rules.alarmLine(null, 3), null);
});

test('a reading is held against the line of the setting of today', () => {
    const evidence = { ...EVIDENCE, baseline: 400, spread: 60 };
    const take = (sensitivity) => rules.readingOf({
        check: { status: 'ok', latencyMs: 600 }, evidence, sensitivity, runs: [...HOUR, ...SLOW], everySeconds: EVERY, maxAgeMs: MAX_AGE,
        at: at(18), steady: 1000, pid: 4120, started: iso(STARTED)
    });
    assert.deepEqual(take(3), { ms: 600, failed: false, line: 610, usual: 400, at: at(18), steady: 1000, pid: 4120, started: STARTED, rounds: 'ok' });
    assert.deepEqual([rules.bandOf(take(3)), rules.bandOf(take(4))], ['under', 'slow'], 'the same answer time, a stricter setting');
});

test('480 ms is under the line and keeps the usual 11 ms beside it', () => {
    const now = rules.readingOf({
        check: { status: 'ok', latencyMs: 480 }, evidence: EVIDENCE, sensitivity: 3, runs: [...HOUR, ...SLOW], everySeconds: EVERY, maxAgeMs: MAX_AGE,
        at: at(20), steady: 1000, pid: 4120, started: STARTED
    });
    assert.deepEqual([rules.bandOf(now), now.ms, now.usual, now.line], ['under', 480, 11, 500]);
});

test('the three bands, and none for a reading that is not one', () => {
    assert.deepEqual([499, 500, 5000].map((ms) => rules.bandOf(reading(20, ms))), ['under', 'slow', 'slow']);
    assert.equal(rules.bandOf(reading(20, null)), 'failed');
    const bad = [null, undefined, {}, reading(20, '14'), reading(20, NaN), reading(20, 14, { line: null }), reading(20, 14, { line: '500' }), reading(20, 14, { failed: undefined })];
    assert.deepEqual(bad.map((r) => rules.bandOf(r)), bad.map(() => null));
});

test('better, the same and worse for every pair of bands', () => {
    const ms = { under: 14, slow: 900, failed: null };
    const table = {
        slow: { under: 'better', slow: 'same', failed: 'worse' }, failed: { under: 'better', slow: 'better', failed: 'same' }, under: { under: 'same', slow: 'worse', failed: 'worse' }
    };
    for (const [before, row] of Object.entries(table)) for (const [after, result] of Object.entries(row)) {
        assert.deepEqual(resultOf(reading(31, ms[before]), reading(46, ms[after])), { result, reason: null, before, after, clock: 'ok' }, `${before} then ${after}`);
    }
    assert.equal(resultOf(reading(31, 1240), reading(46, 501)).result, 'same', 'both slow: one answer each is too little to call it faster');
});

test('the worst answer of the incident is never used as the reading before', () => {
    const evidence = { ...EVIDENCE };
    Object.defineProperty(evidence, 'value', { enumerable: true, get() { throw new Error('evidence.value was read'); } });
    const take = (min, ms) => rules.readingOf({
        check: { status: 'ok', latencyMs: ms }, evidence, sensitivity: 3, runs: [...HOUR, ...SLOW], everySeconds: EVERY, maxAgeMs: MAX_AGE,
        at: at(min), steady: at(min) - STARTED, pid: 4120, started: STARTED
    });
    // 1,310 ms was the worst answer, but the guide itself never saw a slow one
    assert.deepEqual(resultOf(take(18, 12), take(20, 14)), { result: 'same', reason: null, before: 'under', after: 'under', clock: 'ok' });
});

test('one line for both readings, so a changed setting alone makes nothing better', () => {
    assert.equal(resultOf(reading(31, 560, { line: 520 }), reading(46, 565, { line: 610 })).result, 'same');
    assert.equal(resultOf(reading(31, 560, { line: 610 }), reading(46, 555, { line: 520 })).result, 'same');
});

test('a check that did not run, or gave no real figure, gives no result', () => {
    const take = (check) => rules.readingOf({
        check, evidence: EVIDENCE, sensitivity: 3, runs: [...HOUR, ...SLOW], everySeconds: EVERY, maxAgeMs: MAX_AGE, at: at(18), steady: at(18) - STARTED, pid: 4120, started: STARTED
    });
    assert.equal(take({ status: 'down', latencyMs: null }).failed, true);
    for (const check of [null, undefined, {}, { status: 'unknown', latencyMs: 14 }, { status: 'ok', latencyMs: null }, { status: 'ok', latencyMs: '14' }, { status: 'ok', latencyMs: -1 }]) {
        const out = resultOf(reading(16, 1240), take(check));
        assert.deepEqual([out.result, out.reason, out.after], ['unknown', 'no-reading', null], JSON.stringify(check));
    }
    assert.equal(resultOf(null, reading(46, 14)).reason, 'no-reading', 'the first reading has none before it');
    assert.equal(resultOf(reading(31, 1240), null).reason, 'no-reading');
});

test('with no alarm line there are figures but no result, unless both checks failed', () => {
    const none = { line: null, usual: null };
    const out = resultOf(reading(31, 1240, none), reading(46, 14, none));
    assert.deepEqual([out.result, out.reason, out.before, out.after], ['unknown', 'no-line', null, null]);
    assert.deepEqual(resultOf(reading(31, null, none), reading(46, 14, none)).reason, 'no-line');
    assert.equal(resultOf(reading(31, null, none), reading(46, null, none)).result, 'same', 'failed twice needs no line');
});

test('readings of two different server processes cannot be compared', () => {
    const cases = [{ pid: 5230 }, { started: at(40) }, { pid: null }, { started: null }];
    for (const more of cases) {
        const out = resultOf(reading(31, 1240), reading(46, 14, more));
        assert.deepEqual([out.result, out.reason, out.clock], ['unknown', 'restarted', 'unknown'], JSON.stringify(more));
    }
    // two readings that both lack the process are not shown to be of one server
    assert.equal(resultOf(reading(31, 1240, { pid: null }), reading(46, 14, { pid: null })).reason, 'restarted');
    assert.equal(resultOf(reading(31, 1240, { started: null }), reading(46, 14, { started: null })).reason, 'restarted');
});

test('the same reading twice, or two in the wrong order, is no pair', () => {
    assert.equal(resultOf(reading(31, 1240), reading(31, 1240)).reason, 'out-of-order');
    assert.equal(resultOf(reading(46, 1240), reading(31, 14)).reason, 'out-of-order');
    assert.equal(resultOf(reading(31, 1240, { steady: null }), reading(46, 14)).reason, 'out-of-order');
    assert.equal(resultOf(reading(31, 1240), reading(46, 14, { steady: null })).reason, 'out-of-order');
});

test('no result while the health rounds have stopped or the PC has just woken up', () => {
    const state = (runs, min, more = {}) => rules.readingOf({
        check: { status: 'ok', latencyMs: 14 }, evidence: EVIDENCE, sensitivity: 3, runs, everySeconds: EVERY, maxAgeMs: MAX_AGE,
        at: at(min), steady: at(min) - STARTED, pid: 4120, started: STARTED, ...more
    }).rounds;
    const runs = [...HOUR, ...SLOW];
    assert.equal(state(runs, 16 + 11), 'ok', 'as old as it may be');
    assert.equal(state(runs, 16 + 11.01), 'stopped');
    for (const none of [[], null, undefined, 'text', [null], [{ at: iso(at(16)) }], [{ at: iso(at(16)), results: [{ key: 'kiosk', status: 'ok' }] }]]) assert.equal(state(none, 17), 'stopped');
    assert.equal(state(runs, 17, { maxAgeMs: undefined }), 'stopped', 'no limit was passed in');
    assert.equal(state(runs, 17, { at: null }), 'stopped');
    // the first round after three quarters of an hour of sleep, and the follow up a minute after it
    const woke = [...HOUR, round(at(54), 900), round(at(55), 700, { followUp: true })];
    assert.equal(state(woke, 56), 'woke-up');
    assert.equal(state([...woke, round(at(59), 13)], 60), 'ok', 'the next full round is a normal one');
    // the first round after the server started has none before it: nothing shows that the PC was awake
    assert.equal(state([round(at(14), 900)], 15), 'woke-up');
    for (const [rounds, reason] of [['stopped', 'rounds-stopped'], ['woke-up', 'woke-up'], [undefined, 'rounds-stopped']]) {
        const out = resultOf(reading(31, 1240), reading(46, 14, { rounds }));
        assert.deepEqual([out.result, out.reason, out.before, out.after], ['unknown', reason, 'slow', 'under'], `after ${rounds}`);
    }
    // slow only because the PC had just woken up: the fast answer later is no better database
    assert.deepEqual(resultOf(reading(31, 1240, { rounds: 'woke-up' }), reading(46, 14)).reason, 'before-not-sure');
});

test('a clock change between two readings keeps the result and says that times of day cannot be put in order', () => {
    const later = (movedMs, more = {}) => resultOf(reading(31, 1240), reading(46, 14, { at: at(46) + movedMs, ...more }));
    assert.deepEqual([later(-60 * MIN).result, later(-60 * MIN).clock], ['better', 'changed']);
    assert.deepEqual([later(60 * MIN).result, later(60 * MIN).clock], ['better', 'changed']);
    assert.deepEqual([later(JUMP).clock, later(-JUMP).clock, later(JUMP + 1).clock, later(-JUMP - 1).clock], ['ok', 'ok', 'changed', 'changed']);
    assert.equal(rules.compare(reading(31, 1240), reading(46, 14), undefined).clock, 'unknown', 'no limit was passed in');
    assert.deepEqual([resultOf(reading(31, 1240), reading(46, 14, { at: null })).clock, resultOf(reading(31, 1240, { at: null }), reading(46, 14)).clock], ['unknown', 'unknown']);
});
// <Jun Kai end>
