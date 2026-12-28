// Owner: Role 3, Jun Kai.
// Unit tests for the rules for working through a slow database incident (backend/features/maintenance/guideRules.js):
// what each check may say, which step comes next, when a new reading counts as better, and the summary of the saved
// steps. Every test passes in its own fixed time. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const guideRules = require('../../backend/features/maintenance/guideRules');
const { diagnose } = require('../../backend/features/maintenance/serverDiagnosis');
const { detectServices, LATENCY_FLOOR_MS } = require('../../backend/features/aiops/detectors');

// The rules, watched: every code they return in this file is kept by the list of CODES it belongs to, for the last test.
const returned = {};
const saw = (list, ...codes) => codes.filter((code) => code && code !== 'ok').forEach((code) => (returned[list] = returned[list] || new Set()).add(code));
const sawCheck = (check) => {
    saw('check', check.key);
    saw('outcome', check.outcome);
    saw('reason', check.reason);
    for (const part of [...(check.runs || []), ...(check.jobs || [])]) { saw('ended', part.ended); saw('order', part.order); saw('kind', part.kind); }
    saw('cause', ...(check.seen || []), ...(check.notKnown || []));
    saw('over', ...(check.over || []));
    if (check.answer) saw(check.key, check.answer);
};
const WATCH = {
    readingOf: (out) => saw('rounds', out.rounds),
    bandOf: (out) => saw('band', out),
    compare: (out) => { saw('result', out.result); saw('pace', out.pace); saw('pair', out.reason); saw('band', out.before, out.after); saw('clock', out.clock); },
    timeAsked: (out) => saw('reason', out.reason),
    archiveOutcome: sawCheck, exportsOutcome: sawCheck, serversOutcome: sawCheck, pcOutcome: sawCheck, answerOutcome: sawCheck,
    nextStep: (out) => { saw('next', out.next); saw('leftOut', ...out.leftOut.map((step) => step.reason)); saw('check', ...out.leftOut.map((step) => step.key)); },
    archiveThen: (out) => saw('archive', out.code),
    waitsSince: (out) => saw('waits', out.code),
    summaryOf: (out) => {
        saw('closing', out.closing);
        saw('blindSpots', ...out.blindSpots);
        saw('did', ...out.steps.map((step) => step.did));
        [...out.leads, ...out.clear, ...out.notKnown].forEach(sawCheck);
    }
};
const rules = Object.fromEntries(Object.entries(guideRules).map(([name, rule]) => [name, !WATCH[name] ? rule : (...args) => {
    const out = rule(...args);
    if (out) WATCH[name](out);
    return out;
}]));

const MIN = 60 * 1000;
const T0 = Date.parse('2026-12-17T06:00:00.000Z'); // 2:00 pm in Singapore, so at(14) is 2:14 pm
const at = (min, sec = 0) => T0 + min * MIN + sec * 1000;
const iso = (ms) => new Date(ms).toISOString();
const EVERY = 300;            // seconds between two health rounds
const MAX_AGE = 11 * MIN;     // healthRecorder.maxAgeMs('database') with that setting
const JUMP = 5000;

// one health round as healthRecorder.runs() keeps it, with an empty entry in it; ms null means that the database check failed
const round = (time, ms, more = {}) => ({
    at: iso(time), ...more,
    results: [null, { key: 'kiosk', status: 'ok', latencyMs: 4 }, { key: 'database', status: ms === null ? 'down' : ms > 1000 ? 'warn' : 'ok', latencyMs: ms }]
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
// the same as readingOf() makes it
const take = (min, ms, more = {}) => rules.readingOf({
    check: { status: 'ok', latencyMs: ms }, evidence: EVIDENCE, sensitivity: 3, runs: [...HOUR, ...SLOW], everySeconds: EVERY, maxAgeMs: MAX_AGE,
    at: at(min), steady: at(min) - STARTED, pid: 4120, started: STARTED, ...more
});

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
    for (const bad of [undefined, null, '11', NaN, Infinity, -1, true]) assert.deepEqual([line({ baseline: bad }), line({ spread: bad })], [null, null], `${bad} as the usual answer time, and as its spread`);
    for (const bad of [undefined, null, 0, 6, 2.5, '3', 'constructor']) assert.equal(rules.alarmLine(EVIDENCE, bad), null, `sensitivity ${bad}`);
    assert.deepEqual([line({ metric: 'cpu' }), rules.alarmLine(null, 3)], [null, null], 'the usual CPU use is no answer time');
});

test('a reading is held against the line of the setting of today, and so is the one before it', () => {
    const with3 = take(18, 600, { evidence: { ...EVIDENCE, baseline: 400, spread: 60 }, started: iso(STARTED) });
    assert.deepEqual(with3, { ms: 600, failed: false, line: 610, usual: 400, at: at(18), steady: at(18) - STARTED, pid: 4120, started: STARTED, rounds: 'ok' });
    const with4 = take(18, 600, { evidence: { ...EVIDENCE, baseline: 400, spread: 60 }, sensitivity: 4 });
    assert.deepEqual([rules.bandOf(with3), rules.bandOf(with4)], ['under', 'slow'], 'the same answer time, a stricter setting');
    for (const [before, after] of [[520, 610], [610, 520]]) assert.equal(resultOf(reading(31, 560, { line: before }), reading(46, 560, { line: after })).result, 'same', 'a changed setting alone makes nothing better');
});

test('the three bands, none for a reading that is not one, and 480 ms under the line with the usual 11 ms beside it', () => {
    const now = take(20, 480);
    assert.deepEqual([rules.bandOf(now), now.ms, now.usual, now.line], ['under', 480, 11, 500]);
    assert.deepEqual([499, 500, 5000, null].map((ms) => rules.bandOf(reading(20, ms))), ['under', 'slow', 'slow', 'failed']);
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
    assert.equal(resultOf(reading(31, 1240), reading(46, 501)).result, 'same', 'both slow: one answer each is too little to call it better');
});

test('two slow answers of which one took twice as long or more are not simply the same', () => {
    const pace = (before, after, more) => { const { result, pace: said } = resultOf(reading(31, before), reading(46, after, more)); return [result, said]; };
    assert.deepEqual([pace(4900, 520), pace(1040, 520), pace(1039, 520)], [['same', 'faster'], ['same', 'faster'], ['same', undefined]]);
    assert.deepEqual([pace(520, 4900), pace(520, 1040), pace(520, 1039)], [['same', 'slower'], ['same', 'slower'], ['same', undefined]]);
    // only between two answers that are both slow and can be compared
    assert.deepEqual([pace(14, 300), pace(300, 14), pace(4900, 14), pace(null, 900), pace(null, null), pace(4900, 520, { rounds: 'woke-up' }), pace(4900, 520, { pid: 9 })].map(([, said]) => said), Array(7).fill(undefined));
});

test('the worst answer of the incident is never used as the reading before', () => {
    const evidence = { ...EVIDENCE };
    Object.defineProperty(evidence, 'value', { enumerable: true, get() { throw new Error('evidence.value was read'); } });
    // 1,310 ms was the worst answer, but the guide itself never saw a slow one
    assert.deepEqual(resultOf(take(18, 12, { evidence }), take(20, 14, { evidence })), { result: 'same', reason: null, before: 'under', after: 'under', clock: 'ok' });
});

test('a check that did not run, or gave no real figure, gives no result', () => {
    const facts = (check) => { const { ms, failed } = take(18, null, { check }); return [ms, failed]; };
    assert.deepEqual([facts({ status: 'warn', latencyMs: 1240 }), facts({ status: 'down', latencyMs: null }), facts(null)], [[1240, false], [null, true], [null, null]]);
    for (const check of [null, undefined, {}, { status: 'unknown', latencyMs: 14 }, { status: 'ok', latencyMs: null }, { status: 'ok', latencyMs: '14' }, { status: 'ok', latencyMs: -1 }]) {
        const out = resultOf(reading(16, 1240), take(18, null, { check }));
        assert.deepEqual([out.result, out.reason, out.before, out.after], ['unknown', 'no-reading', null, null], JSON.stringify(check));
    }
    assert.equal(take(18, '14').ms, null, 'text is not saved as a figure');
    const bare = take(18, 14, { evidence: null });
    assert.deepEqual([bare.ms, bare.line, bare.usual], [14, null, null], 'no evidence was passed in');
    assert.equal(resultOf(null, reading(46, 14)).reason, 'no-reading', 'the first reading has none before it');
    for (const none of [null, reading(46, 14, { failed: null })]) assert.equal(resultOf(reading(31, 1240), none).reason, 'no-reading');
});

test('with no alarm line there are figures but no result, unless both checks failed', () => {
    const none = { line: null, usual: null };
    const out = resultOf(reading(31, 1240, none), reading(46, 14, none));
    assert.deepEqual([out.result, out.reason, out.before, out.after], ['unknown', 'no-line', null, null]);
    assert.deepEqual(resultOf(reading(31, null, none), reading(46, 14, none)).reason, 'no-line');
    assert.equal(resultOf(reading(31, null, none), reading(46, null, none)).result, 'same', 'failed twice needs no line');
});

test('readings of two different server processes cannot be compared', () => {
    for (const more of [{ pid: 5230 }, { started: at(40) }, { pid: null }, { started: null }]) {
        const out = resultOf(reading(31, 1240), reading(46, 14, more));
        assert.deepEqual([out.result, out.reason, out.clock], ['unknown', 'restarted', 'unknown'], JSON.stringify(more));
    }
    // two readings that both lack the process are not shown to be of one server
    for (const none of [{ pid: null }, { started: null }]) assert.equal(resultOf(reading(31, 1240, none), reading(46, 14, none)).reason, 'restarted', JSON.stringify(none));
});

test('the same reading twice, or two in the wrong order, is no pair', () => {
    for (const [first, second] of [[31, 31], [46, 31]]) assert.equal(resultOf(reading(first, 1240), reading(second, 14)).reason, 'out-of-order');
    assert.equal(resultOf(reading(31, 1240, { steady: null }), reading(46, 14)).reason, 'out-of-order');
    assert.deepEqual(resultOf(reading(31, 1240), reading(46, 14, { steady: null })), { result: 'unknown', reason: 'out-of-order', before: 'slow', after: 'under', clock: 'unknown' });
});

test('no result while the health rounds have stopped or the PC has just woken up', () => {
    const state = (runs, min, more = {}) => take(min, 14, { runs, ...more }).rounds;
    const runs = [...HOUR, ...SLOW];
    assert.deepEqual([state(runs, 16 + 11), state(runs, 16 + 11.01)], ['ok', 'stopped'], 'as old as it may be, and a little older');
    for (const none of [[], null, undefined, 'text', [null], [{ at: iso(at(16)) }], [{ at: iso(at(16)), results: [{ key: 'kiosk', status: 'ok' }] }]]) assert.equal(state(none, 17), 'stopped');
    for (const maxAgeMs of [undefined, null]) assert.equal(state(runs, 16, { maxAgeMs }), 'stopped', 'no limit was passed in');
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
    for (const moved of [-60 * MIN, 60 * MIN]) assert.deepEqual([later(moved).result, later(moved).clock], ['better', 'changed']);
    assert.deepEqual([later(JUMP).clock, later(-JUMP).clock, later(JUMP + 1).clock, later(-JUMP - 1).clock], ['ok', 'ok', 'changed', 'changed']);
    assert.equal(rules.compare(reading(31, 1240), reading(46, 14), undefined).clock, 'unknown', 'no limit was passed in');
    assert.deepEqual([resultOf(reading(31, 1240), reading(46, 14, { at: null })).clock, resultOf(reading(31, 1240, { at: null }), reading(46, 14)).clock], ['unknown', 'unknown']);
});

// the slow answers began between 2:09 pm and 2:14 pm, the incident opened at 2:16 pm, and it is 2:31 pm now
const OPENED = at(16, 5);
const NOW = at(31);
const askedOf = (more = {}) => rules.timeAsked({ runs: [...HOUR, ...SLOW], openedAt: iso(OPENED), since: EVIDENCE.since, closed: false, maxAgeMs: MAX_AGE, now: NOW, ...more });
const ASKED = askedOf();
const short = (out) => [out.outcome, out.reason];

test('the slow answers began between the last normal check and the first slow one', () => {
    assert.deepEqual(ASKED, { firstSlow: at(14), lastNormal: at(9), exact: true, over: null, from: at(9), exportsFrom: at(-21), to: NOW, archiveTo: NOW, reason: null });
    // the check that raised the alarm can be dated a moment after the opening
    assert.equal(askedOf({ openedAt: at(15, 59) }).firstSlow, at(14));
    const once = askedOf({ openedAt: at(14), runs: [...HOUR, HOUR[13], round(at(14), 500), round(at(19), 14)] });
    assert.deepEqual([once.lastNormal, once.firstSlow, once.over], [at(9), at(14), at(19)], 'opened at the moment of its only slow check, and 500 ms is slow');
    // a check that failed has no answer time: the start is then only known to lie in the wider gap
    const failed = askedOf({ runs: [...HOUR.slice(0, -1), round(at(9), null), ...SLOW] });
    assert.deepEqual([failed.lastNormal, failed.firstSlow], [at(4), at(14)]);
    for (const result of [{ status: 'down', latencyMs: 5000 }, { status: 'down', latencyMs: 0 }, { status: 'ok' }, { status: 'ok', latencyMs: '1200' }]) {
        const runs = [...HOUR.slice(0, -1), { at: iso(at(9)), results: [{ key: 'database', ...result }] }, ...SLOW];
        assert.deepEqual([askedOf({ runs }).lastNormal, askedOf({ runs }).firstSlow], [at(4), at(14)], JSON.stringify(result));
    }
    assert.deepEqual([askedOf({ maxAgeMs: undefined }).exact, askedOf({ maxAgeMs: 5 * MIN }).exact, askedOf({ maxAgeMs: 5 * MIN - 1 }).exact], [false, true, false]);
});

test('a second slow stretch that replaced the evidence does not move the start', () => {
    const second = [...HOUR, ...SLOW, round(at(19), 14), round(at(24), 1400), round(at(25), 1500, { followUp: true })];
    const out = askedOf({ runs: second, since: iso(at(24)) });
    assert.deepEqual([out.lastNormal, out.firstSlow, out.over, out.to], [at(9), at(14), null, NOW]);
    const without = askedOf({ runs: null, since: iso(at(24)) });
    assert.deepEqual([without.firstSlow, without.from, without.to, without.reason], [null, null, null, 'unreadable'], 'later than the opening, so it is not the start');
    // with no rounds at all the evidence gives the first slow check, but never a last normal one
    assert.deepEqual(askedOf({ runs: null }), { firstSlow: at(14), lastNormal: null, exact: false, over: null, from: at(14), exportsFrom: at(-16), to: NOW, archiveTo: NOW, reason: 'unreadable' });
    assert.deepEqual([askedOf({ runs: [] }).reason, askedOf({ runs: [], unread: true }).reason, askedOf({ runs: [], since: 'soon' }).firstSlow], ['not-recorded', 'unreadable', null]);
    // the rounds go before the evidence. Where they miss the slow answers, an older stretch and its end do not count
    assert.equal(askedOf({ since: iso(at(15)) }).firstSlow, at(14));
    const missing = askedOf({ runs: [round(at(-31), 900), ...HOUR.slice(6), round(at(29), 14)], openedAt: at(14) });
    assert.deepEqual([missing.firstSlow, missing.lastNormal, missing.over], [at(14), null, null]);
});

test('with no round for 40 minutes before the first slow check the start is not known more exactly', () => {
    const asleep = askedOf({ runs: [...HOUR.filter((r) => Date.parse(r.at) <= at(-26)), ...SLOW] });
    assert.deepEqual([asleep.lastNormal, asleep.firstSlow, asleep.exact, asleep.from], [at(-26), at(14), false, at(-26)]);
    // the oldest round there is was slow already
    const first = askedOf({ runs: SLOW });
    assert.deepEqual([first.lastNormal, first.firstSlow, first.exact, first.reason], [null, at(14), false, 'not-recorded']);
    assert.equal(askedOf({ runs: SLOW, unread: true }).reason, 'unreadable');
});

test('the time asked about ends when the alarm was last seen, and the slow answers end at the first normal check', () => {
    const later = [...HOUR, ...SLOW, round(at(19), 1200), round(at(24), 14), round(at(29), 12), round(at(41), 900)];
    const open = askedOf({ runs: later });
    assert.deepEqual([open.over, open.to], [at(24), NOW]);
    const closed = askedOf({ runs: later, closed: true, lastSeenAt: iso(at(23)), now: at(90) });
    assert.deepEqual([closed.over, closed.to], [null, at(23)], 'a slow answer after the closing belongs to nothing here');
    assert.equal(askedOf({ runs: later, closed: true, lastSeenAt: at(24) }).over, at(24));
    assert.equal(askedOf({ closed: true, lastSeenAt: OPENED }).firstSlow, at(14), 'seen only once');
    assert.equal(askedOf({ closed: undefined }).firstSlow, null, 'open or closed was not passed in, and no last seen time either');
    // closed by a person while it was still slow: nothing shows an end before the closing, so everything up to it counts
    const byHand = askedOf({ closed: true, lastSeenAt: at(21), closedAt: at(28), now: at(90) });
    assert.deepEqual([byHand.over, byHand.to, byHand.archiveTo], [null, at(28), at(28)]);
    assert.deepEqual([[at(27), 'lead'], [at(28, 1), 'clear']].map(([time, outcome]) => exported([row(time, 'DATA_EXPORT_AUDIT_LOG')], { asked: byHand }).outcome === outcome), [true, true]);
    const recovered = askedOf({ runs: [...HOUR, ...SLOW, round(at(24), 14)], closed: true, lastSeenAt: at(21), closedAt: at(28), now: at(90) });
    assert.deepEqual([recovered.over, recovered.to], [at(24), at(21)], 'a normal check before the closing ends it as before');
});

test('a clock that was set back gives no start', () => {
    assert.deepEqual(askedOf({ now: at(10) }), { firstSlow: null, lastNormal: null, exact: false, over: null, from: null, exportsFrom: null, to: null, archiveTo: null, reason: 'not-recorded' }, 'opened later than now');
    const back = askedOf({ runs: [...HOUR, ...SLOW, round(at(-41), 1100), round(at(-36), 12)] });
    assert.deepEqual([back.lastNormal, back.firstSlow, back.reason], [null, at(14), 'not-recorded'], 'rounds out of order are not used');
    assert.equal(askedOf({ openedAt: null }).firstSlow, null);
    const lost = { at: 'soon', results: SLOW[0].results };
    for (const runs of [[...HOUR, lost, ...SLOW], [lost, ...HOUR, ...SLOW], [null, ...HOUR, ...SLOW], [...HOUR, ...SLOW, SLOW[1]]]) assert.equal(askedOf({ runs }).lastNormal, null, 'one round cannot be placed');
});

test('a clock that was set back in the morning does not matter, one set back around the opening or after it does', () => {
    // two rounds from before that: 1:00 and 1:05 pm, and then the clock said 1:04 pm again
    const older = (...times) => askedOf({ runs: [...times.map((time) => round(time, 900)), ...HOUR, ...SLOW] });
    assert.deepEqual(older(at(-60), at(-55)), ASKED);
    assert.deepEqual([older(at(5, 4)).lastNormal, older(at(5, 5)).lastNormal, older(at(600)).lastNormal], [at(9), null, null], 'more than 11 minutes before the opening');
    assert.deepEqual(older(at(-58), at(-59), at(-50)).lastNormal, at(9), 'set back twice');
    // half an hour back just after the opening. The rounds went on, and the clock has passed the opening time once more
    const after = [[-9, 12], [-4, 11], [1, 12], [6, 11], [11, 1500], [16, 1500]].map(([min, ms]) => round(at(min), ms));
    assert.deepEqual(askedOf({ runs: [...HOUR, ...SLOW, ...after], now: at(18) }), askedOf({ runs: [], now: at(18) }), 'its last normal check is not one from after the opening');
    // a round without a time among the older ones, and no limit passed in
    for (const more of [{ runs: [round(at(-60), 11), { at: null, results: [] }, round(at(-55), 11), ...HOUR, ...SLOW] }, { runs: [round(at(-55), 11), ...HOUR, ...SLOW], maxAgeMs: undefined }]) assert.equal(askedOf(more).lastNormal, null);
});

const run = (start, end, more = {}) => ({ startedAt: iso(start), finishedAt: end === null ? null : iso(end), status: end === null ? 'running' : 'done', live: end === null, restarted: false, ...more });
const archive = (rows, more = {}) => rules.archiveOutcome({ asked: ASKED, rows, busy: Array.isArray(rows) && rows.some((r) => r && r.live), now: NOW, ...more });

test('an archive that touches the slow time is a lead, with what can be told about the order', () => {
    const orders = [
        // a round may have timed the database up to 15 s before the time it is dated with
        [run(at(1), null), 'running', 'before'], [run(at(8, 45), at(24)), 'known', 'before'], [run(at(8, 46), at(24)), 'known', 'unclear'], [run(at(14), at(24)), 'known', 'unclear'],
        [run(at(14, 1), at(24)), 'known', 'after'], [run(at(10), at(13, 44)), 'known', 'ended'], [run(at(1), at(13, 45)), 'known', 'unclear'], [run(at(1), at(14)), 'known', 'before'], [run(at(31), null), 'running', 'after'],
        [run(at(11), at(11)), 'known', 'ended'], [run(at(15), NOW), 'known', 'after']
    ];
    for (const [row, ended, order] of orders) {
        const out = archive([row]);
        assert.deepEqual([...short(out), out.runs[0].ended, out.runs[0].order], ['lead', null, ended, order], `${row.startedAt} to ${row.finishedAt}`);
    }
    assert.deepEqual(archive([run(at(11), at(43))], { now: at(50), asked: askedOf({ now: at(50) }) }),
        { key: 'archive', outcome: 'lead', reason: null, from: at(9), to: at(50), runs: [{ start: at(11), end: at(43), ended: 'known', order: 'unclear' }], count: 1 });
});

test('an archive recorded after the slow answers had ended is still not ruled out', () => {
    // it reads the database for a while before its start is written down
    const asked = askedOf({ runs: [...HOUR, ...SLOW, round(at(19), 14)] });
    const out = archive([run(at(20), null)], { asked });
    assert.deepEqual([...short(out), out.runs[0].order], ['lead', null, 'after-end']);
    assert.equal(archive([run(at(19), null)], { asked }).runs[0].order, 'after');
});

test('what started more than half an hour after the first slow check is listed, and is no lead', () => {
    // slow since 2:14 pm, and it is 5:20 pm now
    const long = askedOf({ now: at(200) });
    const late = (rows, more = {}) => archive(rows, { asked: long, now: at(200), ...more });
    const out = late([run(at(180), at(190))]);
    assert.deepEqual([...short(out), out.count, out.runs[0].order], ['clear', null, 1, 'during']);
    assert.deepEqual([run(at(44), at(50)), run(at(44, 1), at(50))].map((one) => late([one]).outcome), ['lead', 'clear'], 'up to 30 minutes after the first slow check');
    // one that runs is still waited for
    const running = late([run(at(180), null)]);
    assert.deepEqual([...short(running), running.runs[0].order, rules.mayAsk(running)], ['clear', null, 'during', true]);
    const job = (time, action, asked = long) => { const { outcome, reason, jobs } = exported([row(time, action)], { asked }); return [outcome, reason, jobs[0].order]; };
    assert.deepEqual([job(at(44), 'DATA_EXPORT_AUDIT_LOG'), job(at(44, 1), 'DATA_EXPORT_AUDIT_LOG')], [['lead', null, 'after'], ['clear', null, 'during']]);
    assert.deepEqual([job(at(44), 'DELETE_ARCHIVE_BY_DATE'), job(at(80), 'DELETE_ARCHIVE_BY_DATE')], [['lead', null, null], ['clear', null, 'during']]);
    // a check was normal at 3:14 pm, and the incident was closed at 3:30 pm
    const over = askedOf({ runs: [...HOUR, ...SLOW, round(at(74), 12)], closed: true, lastSeenAt: at(69), closedAt: at(90), now: at(200) });
    const after = archive([run(at(80), at(85))], { asked: over, now: at(200) });
    assert.deepEqual([...short(after), after.runs[0].order, job(at(80), 'DELETE_ARCHIVE_BY_DATE', over)], ['clear', null, 'later', ['clear', null, 'later']]);
    // it does not take the place of what was there at the start, and the first of them come before the later ones
    const mixed = exported([row(at(-20), 'DATA_EXPORT_AUDIT_LOG'), ...[50, 60, 70, 80, 90].map((min) => row(at(min), 'DOWNLOAD_EXCEL'))], { asked: long });
    assert.deepEqual([mixed.outcome, mixed.count, mixed.jobs.map((one) => [one.at, one.order])], ['lead', 6, [[at(-20), 'before'], [at(50), 'during'], [at(60), 'during'], [at(70), 'during']]]);
    // a check that could not be made in full stays "not known" beside it
    assert.deepEqual(short(late([run(at(180), at(190)), null])), ['unknown', 'not-recorded']);
});

test('an archive that ended one second before the last normal check is no lead', () => {
    assert.deepEqual(archive([run(at(-30), at(8, 59))]), { key: 'archive', outcome: 'clear', reason: null, from: at(9), to: NOW, runs: [], count: 0 });
    assert.deepEqual([archive([run(at(-30), at(9))]).outcome, archive([run(at(-30), at(-30))]).outcome], ['lead', 'clear']);
    assert.equal(archive([run(at(31, 16), at(40))], { now: at(60) }).outcome, 'clear', 'started after the time asked about');
});

test('an archive whose row was written just after the alarm was last seen is still a lead', () => {
    // it read its records from 2:13 pm on and wrote its row then, at 2:18:40 pm. The first normal check came at 2:19 pm
    const closed = (...later) => askedOf({ runs: [...HOUR, ...SLOW, ...later.map(([min, ms]) => round(at(min), ms))], closed: true, lastSeenAt: at(18, 5), now: at(40) });
    const quick = closed([19, 12], [24, 11]);
    assert.deepEqual([quick.to, quick.archiveTo, quick.over], [at(18, 5), at(19), null]);
    const out = archive([run(at(18, 40), at(26))], { asked: quick, now: at(40) });
    assert.deepEqual([...short(out), out.to, out.runs[0].order], ['lead', null, at(19), 'after']);
    const last = (asked, start) => archive([run(start, at(39))], { asked, now: at(40) }).outcome;
    assert.deepEqual([last(quick, at(19, 15)), last(quick, at(19, 16))], ['lead', 'clear']);
    // slow once more after the closing, then a check that failed: up to the last check there is
    const failed = closed([20, 900], [25, null]);
    assert.deepEqual([failed.archiveTo, closed([20, 900], [25, null], [30, 11]).archiveTo, closed().archiveTo], [at(25), at(30), at(18, 5)]);
    assert.equal(last(failed, at(25)), 'lead');
    // a delete writes its audit row when it is done, so the same holds for it. An export started then belongs to nothing here
    const rows = (action, time = at(18, 40)) => short(exported([row(time, action)], { asked: quick }));
    assert.deepEqual([rows('DELETE_ARCHIVE_BY_DATE'), rows('DELETE_ARCHIVE_BY_DATE', at(19)), rows('DELETE_ARCHIVE_BY_DATE', at(19, 1)), rows('DATA_EXPORT_AUDIT_LOG')], [['lead', null], ['lead', null], ['clear', null], ['clear', null]]);
});

test('an archive that starts or ends in the seconds before its row is read counts', () => {
    // now is 2:31:00 pm, and the rows came a moment later
    const begun = archive([run(at(31, 2), null)]);
    assert.deepEqual([...short(begun), begun.runs[0].ended, begun.runs[0].order], ['lead', null, 'running', 'after']);
    const over = archive([run(at(11), at(31, 3))]);
    assert.deepEqual([...short(over), over.runs[0]], ['lead', null, { start: at(11), end: at(31, 3), ended: 'known', order: 'unclear' }]);
    assert.deepEqual([at(31, 15), at(31, 16)].map((end) => archive([run(at(11), end)]).runs[0].ended), ['known', 'not-known'], 'later than that, the clock was set back since');
});

test('the end of an archive is not known when the server restarted while it ran', () => {
    for (const row of [run(at(11), at(43), { restarted: true }), run(at(11), at(43), { restarted: null, status: 'interrupted' }), run(at(11), at(10)), run(at(11), at(8)), run(at(11), at(51))]) {
        const out = archive([row], { asked: askedOf({ now: at(50) }), now: at(50) });
        assert.deepEqual([...short(out), out.runs], ['lead', null, [{ start: at(11), end: null, ended: 'not-known', order: 'unclear' }]], JSON.stringify(row));
    }
    // no archive takes a day, so an older start shows only that its end was lost
    const old = (start) => { const out = archive([run(start, at(43), { status: 'interrupted' })], { now: at(50) }); return [...short(out), out.runs[0].order]; };
    assert.deepEqual([old(at(14 - 24 * 60)), old(at(14 - 24 * 60) - 1)], [['lead', null, 'before'], ['unknown', 'not-recorded', null]]);
    for (const restarted of [null, undefined]) assert.equal(archive([run(at(11), at(43), { restarted })], { now: at(50) }).runs[0].ended, 'record', 'the readings are gone, so only its record says so');
});

test('a row that says running while this server is not working on it proves nothing', () => {
    for (const [row, busy] of [[run(at(11), null, { live: false }), false], [run(at(11), null, { live: false }), true], [run(at(11), null), false]]) {
        const out = archive([row], { busy });
        // its end is still to come: from the run itself, or from the recovery after a restart. So it may be asked again
        assert.deepEqual([...short(out), out.runs[0].ended, out.waiting, rules.mayAsk(out)], ['lead', null, 'not-saved', true, true]);
    }
    const old = archive([run(at(-25 * 60), null, { live: false })], { busy: false });
    assert.deepEqual([...short(old), rules.mayAsk(old)], ['unknown', 'too-early', true], 'started more than a day before');
    const both = archive([run(at(2), null, { live: false }), run(at(11), at(24))], { busy: false });
    assert.deepEqual([both.outcome, both.runs.map((r) => r.ended)], ['lead', ['not-saved', 'known']], 'a sure run beside it is still a lead');
});

test('an end that was never saved is not waited for once nothing can write it any more', () => {
    const row = run(at(11), null, { live: false });
    const gone = archive([row], { busy: false, starting: false });
    assert.deepEqual([...short(gone), gone.runs, Object.hasOwn(gone, 'waiting'), rules.mayAsk(gone)], ['lead', null, [{ start: at(11), end: null, ended: 'not-recorded', order: 'unclear' }], false, false]);
    // another archive is worked on, the server has just started, or nobody said whether it has
    for (const more of [{ busy: true, starting: false }, { busy: false, starting: true }, { busy: false }]) assert.deepEqual([...short(archive([row], more)), archive([row], more).runs[0].ended], ['lead', null, 'not-saved'], JSON.stringify(more));
    // it proves no cause, and it does not hide the run beside it
    const both = archive([row, run(at(12), at(24))], { busy: false, starting: false });
    assert.deepEqual([...short(both), both.runs.map((r) => [r.ended, r.order]), rules.mayAsk(both)], ['lead', null, [['not-recorded', 'unclear'], ['known', 'unclear']], false]);
    // it was seen running, and its end did not reach the table. That its end is not recorded takes the place of "still running",
    // and with nothing running the last step is offered
    const events = [started(1240, { archive: archive([run(at(11), null)]) }), answered(33, 'backup', 'no'), answered(35, 'disk', 'nothing')];
    assert.deepEqual([next(events).next, left(next(events))], ['recheck', []]);
    events.push(rechecked(45, 1100, { checks: [gone] }));
    const { archive: kept } = rules.stateOf(events, OPENED).checks;
    assert.deepEqual([...short(kept), kept.runs[0].ended], ['lead', null, 'not-recorded'], 'the lead does not get lost with the end');
    assert.deepEqual([next(events).next, next(events).again, left(next(events))], ['restart', [], []]);
    assert.equal(next(events, { busy: true }).next, 'wait-archive', 'one that began since then still holds it back');
});

test('no archive is recorded only when the table was really read', () => {
    for (const rows of [null, undefined, {}, 'none', new Error('timed out')]) assert.deepEqual(short(archive(rows, { busy: true })), ['unknown', 'unreadable']);
    assert.deepEqual(short(archive([], { busy: undefined })), ['unknown', 'unreadable']);
    assert.deepEqual(short(archive([])), ['clear', null]);
    for (const rows of [[], [null, run(at(-30), at(-20))]]) assert.deepEqual(short(archive(rows, { busy: true })), ['unknown', 'too-early'], 'one is being prepared and has no row yet');
    const noStart = archive([{ finishedAt: iso(at(20)) }]);
    assert.deepEqual([...short(noStart), noStart.runs], ['unknown', 'not-recorded', [{ start: null, end: null, ended: 'not-known', order: null }]]);
    assert.deepEqual(short(archive([null])), ['unknown', 'not-recorded']);
    // without the last normal check nothing shows how far back the slow answers go, but a lead stays a lead
    const asked = askedOf({ runs: SLOW, unread: true });
    assert.deepEqual(short(archive([], { asked })), ['unknown', 'unreadable']);
    assert.deepEqual([...short(archive([run(at(11), null)], { asked })), archive([run(at(11), null)], { asked }).runs[0].order], ['lead', null, 'unclear']);
    assert.deepEqual(short(archive([run(at(11), null)], { asked: askedOf({ runs: null, since: null }) })), ['unknown', 'unreadable'], 'no time to ask about');
    const closed = askedOf({ closed: true, lastSeenAt: at(23) });
    assert.deepEqual(short(archive([run(at(40), null)], { asked: closed, now: at(50) })), ['clear', null], 'the one running now started after the incident');
});

const exported = (rows, more = {}) => rules.exportsOutcome({ asked: ASKED, rows, keptFrom: at(-365 * 24 * 60), ...more });
const row = (time, action, more = {}) => ({ at: iso(time), action, ...more });

test('an export is known by its start only', () => {
    assert.deepEqual(exported([row(at(12), 'DATA_EXPORT_FEEDBACK_FULL')]), {
        key: 'exports', outcome: 'lead', reason: null, from: at(-21), to: NOW,
        jobs: [{ at: at(12), kind: 'export-started', order: 'unclear' }], count: 1
    }, 'with the kind of the job, and without the name of its action');
    // one from before the last normal check comes with the time of that check
    assert.deepEqual([exported([row(at(-15), 'DATA_EXPORT_AUDIT_LOG')]).lastNormal, exported([row(at(9), 'DATA_EXPORT_AUDIT_LOG')]).lastNormal], [at(9), undefined]);
    assert.equal(exported([row(at(-15), 'DATA_EXPORT_AUDIT_LOG'), row(at(15), 'DATA_EXPORT_AUDIT_LOG')]).lastNormal, at(9), 'one of the two is from before it');
    for (const [time, order] of [[at(-21), 'before'], [at(8, 45), 'before'], [at(9), 'unclear'], [at(14), 'unclear'], [at(20), 'after']]) assert.equal(exported([row(time, 'DATA_EXPORT_AUDIT_LOG')]).jobs[0].order, order);
    assert.equal(exported([row(at(-21) - 1, 'DATA_EXPORT_AUDIT_LOG')]).outcome, 'clear', 'more than half an hour before the last normal check');
});

test('a damaged entry leaves the export check without a result for good, and hides no lead and no other reason', () => {
    const damaged = (rows, more) => { const out = exported(rows, { damaged: true, ...more }); return [out.outcome, out.reason, rules.mayAsk(out)]; };
    assert.deepEqual([damaged([]), damaged([row(at(12), 'DATA_EXPORT_FEEDBACK_FULL')])], [['unknown', 'damaged', false], ['lead', null, false]]);
    // a read that failed can be tried again, and without the start of the slow answers there is no time to ask about
    assert.deepEqual([damaged(null), damaged([row(at(12), null)])], [['unknown', 'unreadable', true], ['unknown', 'unreadable', true]]);
    assert.deepEqual(damaged([], { asked: { ...ASKED, lastNormal: null, reason: 'not-recorded' } }), ['unknown', 'not-recorded', false]);
    assert.equal(exported([], { damaged: false }).outcome, 'clear');
});

test('each audit row stands for the moment it is written at', () => {
    const kind = (action) => { const out = exported([row(at(15), action)]); return out.jobs.length ? [out.jobs[0].kind, out.jobs[0].order] : out.outcome; };
    for (const action of ['DOWNLOAD_EXCEL', 'DOWNLOAD_ARCHIVE_EXCEL', 'DOWNLOAD_PHOTOS']) assert.deepEqual(kind(action), ['download-asked', 'after']);
    assert.deepEqual(kind('RETENTION_CLEANUP_RUN'), ['cleanup-started', 'after']);
    // one minute after the first slow check, and none of the three has a recorded start
    assert.deepEqual(['DELETE_ARCHIVE_BY_DATE', 'DELETE_ARCHIVE_SELECTED', 'DOWNLOAD_LOST_FOUND_CSV'].map(kind), [['delete-done', null], ['delete-done', null], ['download-done', null]]);
    // the server stopped in the middle of these: the row has the time of the start
    const unended = (action) => { const [one] = exported([{ ...row(at(15), action), unended: true }]).jobs; return [one.kind, one.order]; };
    assert.deepEqual(['DELETE_ARCHIVE_BY_DATE', 'DELETE_ARCHIVE_SELECTED', 'DOWNLOAD_EXCEL'].map(unended), [['delete-started', 'after'], ['delete-started', 'after'], ['download-asked', 'after']]);
    for (const action of ['DATA_EXPORT_UNLOCK_FAILED', 'DATA_EXPORT_UNLOCK_DENIED', 'DATA_EXPORT_UNLOCKED', 'DATA_EXPORT_AUDIT_LOG_DENIED', 'DATA_EXPORT_PHOTOS_FAILED', 'VISITOR_ARCHIVE_RUN',
        'VISITOR_ARCHIVE_AUTO', 'VISITOR_ARCHIVE_EXPIRE', 'LOGIN', 'HEALTH_SETTINGS_UPDATE', 'constructor']) assert.equal(kind(action), 'clear', action);
});

const sourceOf = (...file) => fs.readFileSync(path.join(__dirname, '..', '..', 'backend', 'features', ...file), 'utf8');
test('every job and data export that the app writes down has a kind here, or is an archive action that the first check covers', () => {
    const jobs = [...sourceOf('maintenance', 'evidence.js').match(/const JOBS = new Set\(\[([^\]]+)/)[1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
    assert.ok(jobs.length >= 5, `found ${jobs.length}`);
    for (const name of jobs) assert.equal(exported([row(at(12), name)]).outcome, name.startsWith('VISITOR_ARCHIVE_') ? 'clear' : 'lead', name);
    const names = [...new Set([...sourceOf('archive', 'exportRoutes.js').matchAll(/'(DATA_EXPORT_[A-Z_]+)'/g)].map((m) => m[1]))].filter((name) => !name.includes('UNLOCK'));
    assert.ok(names.includes('DATA_EXPORT_FEEDBACK_FULL') && names.length >= 8, `found ${names.length}`);
    for (const name of names) assert.equal(exported([row(at(12), name)]).jobs[0].kind, 'export-started', name);
    const big = [...new Set([...sourceOf('admin', 'routes.js').matchAll(/'((?:DOWNLOAD|DELETE_ARCHIVE|RETENTION)_[A-Z_]+)'/g)].map((m) => m[1]))].filter((name) => !/_(DENIED|FAILED)$/.test(name));
    assert.ok(big.includes('DOWNLOAD_PHOTOS') && big.length >= 7, `found ${big}`);
    for (const name of big) assert.equal(exported([row(at(12), name)]).outcome, 'lead', name);
});

test('a row written at the end of a delete counts after the slow answers too, an export started then does not', () => {
    const asked = askedOf({ runs: [...HOUR, ...SLOW, round(at(19), 14)] });
    const upTo = [at(19), at(19, 1)].map((time) => exported([row(time, 'DATA_EXPORT_PHOTOS_ALL')], { asked }).outcome);
    assert.deepEqual([exported([], { asked }).to, ...upTo], [at(19), 'lead', 'clear'], 'up to the first normal check, which the answer names');
    for (const action of ['DELETE_ARCHIVE_BY_DATE', 'DOWNLOAD_LOST_FOUND_CSV']) assert.equal(exported([row(at(20), action)], { asked }).outcome, 'lead', action);
    assert.equal(exported([row(at(32), 'DELETE_ARCHIVE_BY_DATE')], { asked }).outcome, 'clear');
});

test('no export is recorded only when the audit rows were read and are still kept', () => {
    assert.deepEqual([...short(exported([])), exported([]).from], ['clear', null, at(-21)]);
    for (const rows of [null, undefined, {}, new Error('timed out')]) assert.deepEqual(short(exported(rows)), ['unknown', 'unreadable']);
    for (const keptFrom of [at(-20), undefined, 'soon']) assert.deepEqual(short(exported([], { keptFrom })), ['unknown', 'too-old']);
    assert.deepEqual(short(exported([], { keptFrom: at(-21) })), ['clear', null]);
    assert.deepEqual(short(exported([{ at: null, action: 'DATA_EXPORT_AUDIT_LOG' }])), ['unknown', 'unreadable'], 'an export without a time');
    for (const none of [null, {}, row(at(12), null)]) assert.deepEqual(short(exported([none])), ['unknown', 'unreadable'], 'a row that names no action may be an export');
    assert.deepEqual(short(exported([], { asked: askedOf({ runs: SLOW }) })), ['unknown', 'not-recorded']);
    for (const time of [at(12), null]) {
        const rows = [{ at: time, action: 'DATA_EXPORT_AUDIT_LOG' }];
        assert.deepEqual(short(exported(rows, { asked: askedOf({ runs: null, since: null }) })), ['unknown', 'unreadable'], 'no time to ask about');
    }
});

test('only the four rows nearest to the first slow check are kept, with how many there were', () => {
    const out = exported(Array.from({ length: 40 }, (_, i) => row(at(-20 + i), 'DOWNLOAD_EXCEL')));
    assert.deepEqual([out.count, out.jobs.map((job) => job.at)], [40, [at(12), at(13), at(14), at(15)]]);
    const { count, runs } = archive(Array.from({ length: 9 }, (_, i) => run(at(17 - i), at(25))));
    assert.deepEqual([count, runs.map((r) => r.start)], [9, [at(13), at(14), at(15), at(16)]]);
    // the one that still runs is always among them, because its end is still to come
    const five = archive([...[12, 13, 14, 15].map((min) => run(at(min), at(min, 20), { status: 'failed' })), run(at(29), null)]);
    assert.deepEqual([five.count, five.runs.map((r) => r.start), rules.mayAsk(five)], [5, [at(13), at(14), at(15), at(29)], true]);
    // also one that began long after the others
    const now = at(120), six = archive([...[12, 13, 14, 15, 50].map((min) => run(at(min), at(min, 20))), run(at(110), null)], { now, asked: askedOf({ now }) });
    assert.deepEqual(six.runs.map((r) => r.start), [at(13), at(14), at(15), at(110)]);
    // one that began long after the first slow check is no lead, so it never takes the place of one that can be
    const lead = archive([...[-170, -120, -60, -30].map((min) => run(at(min), at(14, 30))), run(at(50), at(55))], { now, asked: askedOf({ now }) });
    assert.deepEqual([lead.count, lead.runs.map((r) => r.start)], [5, [at(-170), at(-120), at(-60), at(-30)]]);
});

// the readings from inside both servers around the opening: one line every 30 s, 10 minutes before it to 3 minutes after
const lines = (pid, change = () => ({})) => Array.from({ length: 27 }, (_, i) => {
    const time = OPENED - 10 * MIN + i * 30000;
    return {
        at: iso(time), pid, started: iso(STARTED), mono: time - STARTED, spanMs: 30000, cpu: 4, cpuMs: 1200, cores: 8, loopP99Ms: 12, loopMaxMs: 30, rssMb: 200, pcMemMb: 16000,
        heapMb: 60, heapLimitMb: 4000, queued: {}, limits: { main: 10 }, watched: ['main'], ...change(i, time)
    };
}).filter((line) => !line.lost);
const slowDatabase = { detector: 'services', kind: 'slow', subject: 'database', opened_at: iso(OPENED) };
const servers = (readings, more = {}) => rules.serversOutcome({
    asked: ASKED, openedAt: iso(OPENED), keptFrom: at(-3 * 24 * 60), now: NOW,
    diagnosis: diagnose(slowDatabase, { admin: lines(4120), kiosk: lines(4200), ...readings }, more.now || NOW), ...more
});

test('the kiosk servers are cleared only when all four causes were looked at for the whole time', () => {
    assert.deepEqual(servers({}), {
        key: 'servers', outcome: 'clear', reason: null, from: OPENED - 10 * MIN, to: OPENED + 2 * MIN, seen: [], notKnown: [], retryAt: null, adminBlocked: false
    });
    const hole = servers({ kiosk: lines(4200, (i) => (i === 12 ? { lost: true } : {})) });
    assert.deepEqual([...short(hole), hole.notKnown], ['unknown', 'not-recorded', ['pool', 'blocked', 'busy', 'restart']], 'one reading is missing, so the causes are only "not seen in the readings kept"');
    // with a round every half hour the last normal check lies outside the readings that were looked at
    for (const asked of [{ ...ASKED, lastNormal: at(-16), from: at(-16) }, askedOf({ runs: SLOW })]) assert.deepEqual(short(servers({}, { asked })), ['unknown', 'not-recorded']);
});

test('waiting requests are a lead, and a blocked admin server is told apart from a blocked kiosk server', () => {
    const waits = servers({ kiosk: lines(4200, (i) => (i === 15 ? { queued: { main: 3 } } : {})) });
    assert.deepEqual([...short(waits), waits.seen, waits.notKnown, waits.adminBlocked], ['lead', null, ['pool'], [], false]);
    const stood = (i) => (i === 15 ? { loopMaxMs: 1800 } : {});
    assert.deepEqual([servers({ admin: lines(4120, stood) }).seen, servers({ admin: lines(4120, stood) }).adminBlocked], [['blocked'], true]);
    assert.deepEqual([servers({ kiosk: lines(4200, stood) }).seen, servers({ kiosk: lines(4200, stood) }).adminBlocked], [['blocked'], false]);
    assert.equal(servers({ admin: lines(4120, stood), kiosk: lines(4200, stood) }).adminBlocked, true);
    // seen, but nothing says which server: taken as the admin server, because that holds back the advice to restart MySQL
    const told = diagnose(slowDatabase, { admin: lines(4120), kiosk: lines(4200, stood) }, NOW);
    for (const words of [undefined, [], ['It stood still.']]) {
        const causes = told.causes.map((c) => (c.key === 'blocked' ? { ...c, for: words } : c));
        assert.equal(servers({}, { diagnosis: { ...told, causes } }).adminBlocked, true);
    }
});

test('30 seconds after the opening the readings are not saved yet, and the answer says when to try again', () => {
    const ready = OPENED + 200 * 1000;
    for (const now of [OPENED + 30000, ready - 1]) {
        const out = servers({}, { now });
        assert.deepEqual([...short(out), out.retryAt, out.seen, out.from, out.to], ['unknown', 'too-early', ready, [], null, null]);
    }
    // waits already seen are held back too: the lead would be final and hide what the next readings show
    const early = servers({ admin: lines(4120, (i) => (i === 15 ? { queued: { main: 3 } } : {})) }, { now: OPENED + 30000 });
    assert.deepEqual([...short(early), early.seen], ['unknown', 'too-early', []]);
    assert.equal(servers({}, { now: ready }).outcome, 'clear');
    assert.equal(servers({}, { now: undefined, diagnosis: diagnose(slowDatabase, { admin: lines(4120), kiosk: lines(4200) }, NOW) }).reason, 'too-early');
});

test('readings that could not be read, are gone or are about another opening clear nothing', () => {
    assert.deepEqual(short(servers({}, { diagnosis: null })), ['unknown', 'unreadable']);
    assert.deepEqual(short(servers({ kiosk: null })), ['unknown', 'unreadable'], 'the file of one server could not be read');
    assert.deepEqual(short(servers({ admin: [], kiosk: [] })), ['unknown', 'not-recorded']);
    assert.deepEqual(short(servers({ admin: [], kiosk: [] }, { keptFrom: at(20) })), ['unknown', 'too-old']);
    assert.deepEqual(short(servers({}, { openedAt: iso(at(40)), now: at(60) })), ['unknown', 'not-recorded'], 'it opened again since');
    for (const more of [{ openedAt: null }, { diagnosis: { used: false } }]) assert.deepEqual(short(servers({}, more)), ['unknown', 'not-recorded']);
    const whole = diagnose(slowDatabase, { admin: lines(4120), kiosk: lines(4200) }, NOW);
    const without = (change) => short(servers({}, { diagnosis: { ...whole, ...change } }));
    assert.deepEqual(without({}), ['clear', null]);
    const seen = [{ key: 'pool', verdict: 'seen' }];
    assert.equal(without({ causes: seen })[0], 'lead');
    assert.equal(without({ causes: seen, started: iso(at(-60)) })[0], 'unknown', 'waits of an earlier opening');
    assert.equal(servers({}, { openedAt: null, diagnosis: { ...whole, causes: seen, started: null } }).outcome, 'unknown');
    assert.deepEqual(without({ causes: [null, ...whole.causes], unknown: 'none', from: iso(at(9)) }), ['clear', null]);
    for (const change of [{ causes: whole.causes.slice(1) }, { causes: null }, { causes: 'none' }, { causes: whole.causes.map((c) => ({ ...c, verdict: 'fine' })) },
        { from: null }, { to: null }, { to: iso(OPENED + MIN) }, { used: 'yes' }]) assert.deepEqual(without(change), ['unknown', 'not-recorded'], JSON.stringify(Object.keys(change)));
});

const sample = (min, cpu = 20, memory = 60) => ({ at: iso(at(min)), cpu, memory });
const EACH_MINUTE = Array.from({ length: 23 }, (_, i) => sample(9 + i));
const pc = (rows, more = {}) => rules.pcOutcome({ asked: ASKED, rows, lines: { cpu: 70, memory: 80 }, stepSeconds: 60, keptFrom: at(-30 * 24 * 60), ...more });

test('the PC stayed under its amber lines only when samples cover the whole time', () => {
    assert.deepEqual(pc(EACH_MINUTE), {
        key: 'pc', outcome: 'clear', reason: null, from: at(9), to: NOW, over: [], highest: { cpu: 20, memory: 60 }, highestAt: { cpu: at(9), memory: at(9) }, lines: { cpu: 70, memory: 80 }, samples: 23
    });
    assert.deepEqual(pc([sample(8.9, 99, 99), null, ...EACH_MINUTE].reverse()), pc(EACH_MINUTE), 'in any order, and an earlier sample does not count');
    assert.equal(pc([sample(10)], { asked: { ...ASKED, to: at(11) } }).outcome, 'clear', 'one sample is enough for two minutes');
    assert.deepEqual(short(pc(EACH_MINUTE.slice(0, 11))), ['unknown', 'not-recorded'], 'samples for the first half only');
    assert.deepEqual(short(pc(EACH_MINUTE.slice(11))), ['unknown', 'not-recorded'], 'samples for the second half only');
    const gap = (minutes) => short(pc([...EACH_MINUTE.slice(0, 6), ...EACH_MINUTE.slice(5 + minutes)]));
    assert.deepEqual([gap(3), gap(4)], [['clear', null], ['unknown', 'not-recorded']]);
    assert.deepEqual([short(pc([])), short(pc([], { asked: { ...ASKED, to: at(10) } }))], [['unknown', 'not-recorded'], ['unknown', 'not-recorded']], 'no sample at all');
    assert.deepEqual(short(pc([], { keptFrom: at(20) })), ['unknown', 'too-old']);
    assert.deepEqual(short(pc(EACH_MINUTE, { stepSeconds: undefined })), ['unknown', 'not-recorded']);
    assert.deepEqual(short(pc(EACH_MINUTE, { asked: askedOf({ runs: SLOW }) })), ['unknown', 'not-recorded']);
    for (const more of [{ rows: null }, { lines: null }, { lines: { cpu: 70 } }, { lines: { cpu: '70', memory: 80 } }]) assert.deepEqual(short(pc(EACH_MINUTE, more)), ['unknown', 'unreadable']);
});

test('one sample at the amber line is a lead, and a sample without figures is a missing one', () => {
    const with10 = (cpu, memory) => EACH_MINUTE.map((s, i) => (i === 10 ? sample(19, cpu, memory) : s));
    const lead = pc(with10(70, 60));
    assert.deepEqual([...short(lead), lead.over, lead.highest, lead.highestAt], ['lead', null, ['cpu'], { cpu: 70, memory: 60 }, { cpu: at(19), memory: at(9) }], 'the first time that it was that high');
    assert.deepEqual([pc(with10(69.9, 79.9)).outcome, pc(with10(20, 80)).over, pc(with10(100, 100)).over], ['clear', ['memory'], ['cpu', 'memory']]);
    assert.deepEqual(pc(with10(null, 85)).over, ['memory'], 'its memory was read all the same');
    // figures as text, as a database can give them, and figures no PC can have are not taken for real ones
    for (const bad of [{ cpu: '20' }, { cpu: null }, { memory: null }, { cpu: NaN }, { memory: 101 }]) assert.deepEqual(short(pc(EACH_MINUTE.map((s) => ({ ...s, ...bad })))), ['unknown', 'not-recorded'], JSON.stringify(bad));
    const [zero, none] = [pc([sample(10, 0, null)]), pc([])];
    assert.deepEqual([zero.highest, zero.highestAt, none.highest, none.highestAt], [{ cpu: 0, memory: null }, { cpu: at(10), memory: null }, { cpu: null, memory: null }, { cpu: null, memory: null }]);
    assert.equal(pc([{ ...sample(12, 99, 99), at: null }], { asked: askedOf({ runs: null, since: null }) }).outcome, 'unknown', 'no time to ask about');
    // at or over its line in every sample, with no gap between them, is told apart from one high sample
    const always = (rows) => pc(rows).always;
    const full = EACH_MINUTE.map((s, i) => ({ ...s, memory: i === 4 ? 80 : 82, cpu: i === 7 ? 75 : 10 }));
    assert.deepEqual([always(full), pc(full).over], [['memory'], ['cpu', 'memory']]);
    assert.deepEqual([always(full.map((s, i) => (i === 9 ? { ...s, memory: 79.9 } : s))), always(full.map((s, i) => (i === 9 ? { ...s, memory: null } : s))), always(full.slice(0, 11)), always([])], Array(4).fill(undefined));
    // busy only after the database had answered fast again
    const asked = askedOf({ runs: [...HOUR, ...SLOW, round(at(19), 14)] });
    assert.deepEqual([pc(EACH_MINUTE.map((s, i) => (i > 11 ? { ...s, cpu: 95 } : s)), { asked }).outcome, pc(EACH_MINUTE, { asked }).to], ['clear', at(19)]);
});

test('without the time asked about nothing is clear, however empty the records are', () => {
    for (const asked of [{}, { ...ASKED, lastNormal: undefined }, { ...ASKED, firstSlow: 'soon' }, { ...ASKED, lastNormal: null, reason: '' }, { ...ASKED, archiveTo: undefined }]) {
        const outcomes = [archive([], { asked }), exported([], { asked }), servers({}, { asked }), pc(EACH_MINUTE, { asked })].map((check) => check.outcome);
        assert.deepEqual(outcomes, Array(4).fill('unknown'), JSON.stringify(asked));
    }
});

test('what staff answer is a lead, nothing found or not known, and never anything else', () => {
    const codes = (key, answers) => answers.map((answer) => { const out = rules.answerOutcome(key, answer); return [out.key, out.answer, out.outcome, out.reason]; });
    assert.deepEqual(codes('backup', ['yes', 'no', 'not-found-out']), [['backup', 'yes', 'lead', null], ['backup', 'no', 'clear', null], ['backup', 'not-found-out', 'unknown', 'staff']]);
    assert.deepEqual(codes('disk', ['mysql', 'other', 'nothing', 'not-checked']),
        [['disk', 'mysql', 'lead', null], ['disk', 'other', 'lead', null], ['disk', 'nothing', 'clear', null], ['disk', 'not-checked', 'unknown', 'staff']]);
    assert.deepEqual(codes('restart', ['done', 'not-done']), [['restart', 'done', 'done', null], ['restart', 'not-done', 'not-done', null]]);
    for (const [key, answer] of [['backup', 'maybe'], ['backup', undefined], ['backup', 'constructor'], ['disk', 'yes'], ['archive', 'yes'], ['toString', 'length'], [undefined, 'yes']]) {
        assert.equal(rules.answerOutcome(key, answer), null, `${key} ${answer}`);
    }
});

test('names, email addresses and file names in the records reach no result', () => {
    const person = { started_by: 'Tan Wei Ming', admin: 'Tan Wei Ming', email: 'weiming@example.com', fileName: 'visitors-2026-12.zip', details: 'weiming@example.com' };
    const out = JSON.stringify([
        archive([{ ...run(at(11), at(24)), ...person }]), exported([{ ...row(at(12), 'DATA_EXPORT_PHOTOS_ALL'), ...person }]), pc(EACH_MINUTE.map((s) => ({ ...s, ...person }))),
        rules.answerOutcome('backup', 'yes'),
        take(31, 14, { check: { status: 'ok', latencyMs: 14, detail: person, summary: 'weiming@example.com' }, evidence: { ...EVIDENCE, ...person } })
    ]);
    for (const text of ['Wei Ming', 'example.com', '.zip']) assert.ok(!out.includes(text), text);
    assert.ok(out.includes('export-started') && !out.includes('DATA_EXPORT'), 'the rows were used, and the name of the action stays on the server');
});

// saved steps as the incident store gives them back
let lastId = 100;
const guideEvent = (min, did, more = {}) => ({ id: ++lastId, type: 'guide', at: iso(at(min)), detail: JSON.parse(JSON.stringify({ v: 1, opening: iso(OPENED), did, checks: [], ...more })) });
const CLEAR = { archive: archive([]), exports: exported([]), servers: servers({}), pc: pc(EACH_MINUTE) };
const pressed = (more = {}) => Object.values({ ...CLEAR, ...more }).filter(Boolean);
const started = (ms = 1240, more = {}) => guideEvent(31, 'start', { asked: ASKED, checks: pressed(more), reading: reading(31, ms) });
const answered = (min, key, answer) => guideEvent(min, 'answer', { checks: [rules.answerOutcome(key, answer)] });
const rechecked = (min, ms, more = {}) => guideEvent(min, 'recheck', { reading: reading(min, ms), ...more });
// asked at the moment of the newest step, when nothing else is said
const newestAt = (events) => (Array.isArray(events) ? events : []).reduce((last, e) => Math.max(last, e ? Date.parse(e.at) : 0), at(31));
const next = (events, more = {}) => rules.nextStep(rules.stateOf(events, iso(OPENED)), { closed: false, busy: false, now: newestAt(events), maxAgeMs: MAX_AGE, ...more });
const left = (out) => out.leftOut.map((step) => [step.key, step.reason]);

test('nothing saved yet: the first step is to start the checks, but not when the saved steps could not be read', () => {
    assert.deepEqual(rules.stateOf([], OPENED), { steps: [], checks: {}, readings: [], newest: null, asked: null, others: {}, unread: 0 });
    assert.deepEqual(next([]), { next: 'start', again: [], leftOut: [], askFirst: [], answers: [], recheck: false });
    for (const events of [null, undefined, 'none']) assert.deepEqual([rules.stateOf(events, OPENED), next(events)], [null, null]);
});

test('while the database is slow the steps are Task Manager, the backup and the restart of MySQL, in that order', () => {
    const events = [started()], step = (more) => ({ again: [], leftOut: [], askFirst: [], recheck: true, ...more });
    assert.deepEqual(next(events), step({ next: 'disk', answers: ['disk'] }));
    events.push(answered(33, 'disk', 'nothing'));
    assert.deepEqual(next(events), step({ next: 'backup', answers: ['backup'] }));
    events.push(answered(35, 'backup', 'no'));
    assert.deepEqual(next(events), step({ next: 'restart', askFirst: ['exports', 'backup', 'archive'], answers: ['restart'] }));
    events.push(answered(36, 'restart', 'not-done'));
    assert.deepEqual(next(events), step({ next: 'to-it', answers: [] }), 'still slow, and nothing is left to try');
    assert.deepEqual(rules.stateOf(events, OPENED).readings, [reading(31, 1240)], 'an answer holds no reading');
});

const ASKED_ALL = [answered(33, 'disk', 'nothing'), answered(35, 'backup', 'no')];
const READ_AT = at(31);
const said = (events, more) => { const out = next(events, more); return [out.next, ...left(out).flat(), ...out.answers]; };

test('the restart can be answered for good once it was offered, also when the database is quick again or the last check is old', () => {
    const offered = [started(), ...ASKED_ALL];
    // a page that was loaded again 11 minutes later, and one that stayed open for an hour
    for (const now of [at(42, 1), at(95)]) assert.deepEqual(said(offered, { now }), ['check-old', 'restart']);
    const quick = [...offered, rechecked(96, 12)];
    assert.deepEqual(said(quick), ['asked-restart', 'restart']);
    assert.deepEqual(said(quick, { now: at(200) }), ['check-old', 'restart']);
    assert.deepEqual(said([...quick, answered(97, 'restart', 'done')]), [null]);
    assert.deepEqual(said([...offered, rechecked(96, null)]), ['database-panel', 'restart']);
    assert.deepEqual(said(offered, { busy: true }), ['wait-archive', 'restart']);
    // it closes by itself soon after a restart that helped
    assert.deepEqual([said(quick, { closed: true }), said([...quick, answered(97, 'restart', 'not-done')], { closed: true })], [['asked-restart', 'restart'], [null]]);
    // the last question was answered after the closing, so a restart was never offered
    const late = [started(), ASKED_ALL[0], answered(37, 'backup', 'no')];
    assert.deepEqual([at(36), at(37), at(38), null].map((closedAt) => next(late, { closed: true, closedAt }).next), [null, null, 'asked-restart', 'asked-restart']);
    // never offered: quick before both questions were answered, or something held it back all the time
    assert.deepEqual(said([started(), ASKED_ALL[0], rechecked(40, 12), answered(41, 'backup', 'no')]), [null]);
    const blocked = servers({ admin: lines(4120, (i) => (i === 15 ? { loopMaxMs: 1800 } : {})) });
    assert.deepEqual(said([started(1240, { servers: blocked }), ...ASKED_ALL, rechecked(40, 12)]), [null]);
    // the check before the last answer came back without a reading, so nobody knew whether it was still slow
    const unsure = [started(), ASKED_ALL[0], guideEvent(34, 'recheck'), answered(35, 'backup', 'no')];
    assert.deepEqual([said(unsure), said(unsure, { closed: true }), said([...unsure, rechecked(36, 12)])], [['check-unsure'], [null, 'restart', 'closed'], [null]]);
    assert.deepEqual(said([...unsure, rechecked(36, 1240), rechecked(37, 12)]), ['asked-restart', 'restart'], 'offered by the check after it');
    // an archive ran at the last answer. That is not saved, so staff are asked, and can say that it was not done
    assert.deepEqual([said([started(), ...ASKED_ALL], { busy: true })[0], said(quick)[0]], ['wait-archive', 'asked-restart']);
});

test('after a restart the database has to be checked again before anything is said about it', () => {
    const done = [started(), ...ASKED_ALL, answered(36, 'restart', 'done')];
    for (const now of [at(36), at(95)]) assert.deepEqual(said(done, { now }), ['check-restart']);
    assert.deepEqual([said([...done, rechecked(40, 1240)]), said([...done, rechecked(40, 12)])], [['to-it'], [null]]);
    // the check was made first, and then somebody pressed Done
    assert.deepEqual(said([started(), ...ASKED_ALL, rechecked(38, 1100), answered(39, 'restart', 'done')]), ['check-restart']);
});

test('a warning without a time is no usable answer, and says that the questions of the app waited', () => {
    const got = (check) => { const { ms, failed, waited } = take(31, 0, { check }); return [ms, failed, waited]; };
    const answers = [
        [{ status: 'ok', latencyMs: 12 }, 12, false], [{ status: 'warn', latencyMs: 1240 }, 1240, false],
        [{ status: 'warn', latencyMs: null }, null, null, true], [{ status: 'warn' }, null, null, true], [{ status: 'ok', latencyMs: null }, null, null],
        [{ status: 'down', latencyMs: null }, null, true], [{ status: 'down', latencyMs: 3 }, null, true], [{ status: 'off', latencyMs: 4 }, null, null], [null, null, null]
    ];
    for (const [check, ms, failed, waited] of answers) assert.deepEqual(got(check), [ms, failed, waited], JSON.stringify(check));
    const waits = guideEvent(31, 'start', { asked: ASKED, checks: pressed(), reading: take(31, 0, { check: { status: 'warn', latencyMs: null } }) });
    assert.deepEqual(said([waits]), ['check-unsure']);
});

test('a regular check only counts when it came clearly after the reading, is not dated later than now and is not too old', () => {
    const since = (time, now, ms = 12) => rules.regularSince(reading(31, 1240), [round(time, ms)], { now, maxAgeMs: MAX_AGE });
    // a round is dated when its slowest check is done, so one dated soon after the reading may have timed the database before it
    const first = READ_AT + rules.ROUND_MS + 1;
    assert.deepEqual([since(first - 1, first), since(first, first)], [null, { at: first, ms: 12, band: 'under' }]);
    // the clock was set back: the round still carries the time from before
    assert.deepEqual([since(at(34), at(34) - 1), since(at(34), at(34)).at], [null, at(34)]);
    // the regular checks stopped after it
    assert.deepEqual([since(at(34), at(34) + MAX_AGE).at, since(at(34), at(34) + MAX_AGE + 1)], [at(34), null]);
    assert.deepEqual([since(at(34), at(35), 499).band, since(at(34), at(35), 500).band, since(at(34), at(35), null)], ['under', 'slow', null]);
    // without a reading, a line, a list or a limit nothing is said
    const at35 = { now: at(35), maxAgeMs: MAX_AGE }, runs = [round(at(34), 12)];
    for (const [r, list, given] of [[null, runs, at35], [reading(31, 1240, { line: null }), runs, at35], [reading(31, 1240), undefined, at35], [reading(31, 1240), [], at35], [reading(31, 1240), runs, { now: at(35) }], [reading(31, 1240), runs, { maxAgeMs: MAX_AGE }]]) {
        assert.equal(rules.regularSince(r, list, given), null);
    }
    // in the steps: the help goes on, or says that its own check is too old
    const steps = [started(), ...ASKED_ALL], go = (time, now) => next(steps, { runs: [round(time, 12)], now }).next;
    assert.deepEqual([go(at(31, 3), at(35)), go(at(94), at(35)), go(at(34), at(271))], ['restart', 'restart', 'check-old']);
});

test('a regular check that was slow again after a quick reading asks for a new check, before every other step', () => {
    const quick = [started(12)], runs = [round(at(34), 1240)], all = [...quick, answered(33, 'backup', 'no')];
    assert.deepEqual([said(quick, { now: at(35) }), said(all, { now: at(35) })], [['backup', 'backup'], [null]]);
    for (const steps of [quick, all]) assert.deepEqual([said(steps, { runs, now: at(35) }), next(steps, { runs, now: at(35) }).regular], [['check-slow'], { at: at(34), ms: 1240 }]);
    // also when the reading is too old by now, and while an archive runs
    assert.deepEqual([said(all, { runs: [round(at(44), 1240)], now: at(45) }), said(all, { runs, now: at(35), busy: true })], [['check-slow'], ['check-slow']]);
    // the restart that was offered can still be answered
    assert.deepEqual(said([started(), ...ASKED_ALL, rechecked(36, 12)], { runs: [round(at(38), 1240)], now: at(39) }), ['check-slow', 'restart']);
    // it goes back and forth: only the newest check counts, and a new check of the help ends it
    assert.deepEqual(said(all, { runs: [...runs, round(at(36), 12)], now: at(37) }), [null]);
    assert.deepEqual([said([...all, rechecked(36, 12)], { runs, now: at(37) }), said([...all, rechecked(36, 1240)], { runs, now: at(37) })], [[null], ['disk', 'disk']]);
    // not when it closed, for a check without a time, or for one that has the clock of before
    assert.deepEqual([said(all, { runs, now: at(35), closed: true }), said(all, { runs: [round(at(34), null)], now: at(35) }), said(all, { runs, now: at(33, 30) })], [said(all, { closed: true }), [null], [null]]);
    assert.deepEqual(summary(quick, {}, { runs, now: at(35) }).leftOut, []);
});

test('when the regular checks had stopped at the reading and run again, a new check is asked for in the place of IT', () => {
    const steps = [guideEvent(31, 'start', { asked: ASKED, checks: pressed(), reading: reading(31, 1240, { rounds: 'stopped' }) }), ...ASKED_ALL];
    assert.deepEqual([said(steps), said(steps, { runs: [round(at(34), 1240)] }), said(steps, { runs: [round(at(34), 12)] })], [['to-it', 'restart', 'rounds-stopped'], ['check-slow'], ['check-quick']]);
});

test('after two checks in a row in which the app had to wait, the help goes on with its questions and ends at IT', () => {
    const waits = (min, did = 'recheck') => guideEvent(min, did, { ...(did === 'start' ? { asked: ASKED, checks: pressed() } : {}), reading: take(min, 0, { check: { status: 'warn', latencyMs: null } }) });
    const one = [waits(31, 'start')], two = [...one, waits(33)];
    assert.deepEqual([said(one), said(two)], [['check-unsure'], ['disk', 'disk']]);
    assert.deepEqual(said([...two, answered(34, 'disk', 'nothing')]), ['backup', 'backup']);
    const all = [...two, answered(34, 'disk', 'nothing'), answered(35, 'backup', 'no')];
    assert.deepEqual([said(all), said([...all, waits(37)])], [['to-it', 'restart', 'not-seen-slow'], ['to-it', 'restart', 'not-seen-slow']]);
    // a check in between that gave a time starts the count again, and so does one without any answer
    for (const between of [rechecked(32, 1240), guideEvent(32, 'recheck', { reading: reading(32, null, { failed: null }) })]) assert.deepEqual(said([...one, between, waits(33)]), ['check-unsure']);
    // the last one has to be such a check too, and has to say something about now
    assert.deepEqual([said([...two, guideEvent(34, 'recheck', { reading: reading(34, null, { failed: null }) })]), said([...two, guideEvent(34, 'recheck')])], [['check-unsure'], ['check-unsure']]);
    assert.deepEqual([said(two, { now: at(33) + MAX_AGE + 1 }), said(two, { runs: [round(at(34), 12)], now: at(35) })], [['check-old'], ['check-quick']]);
});

test('a regular check that was quick after the last reading comes before every step that needs a slow database', () => {
    const steps = [started(), ...ASKED_ALL], quick = round(at(34), 12), runs = [quick];
    assert.deepEqual([said(steps, { runs }), next(steps, { runs }).regular], [['check-quick', 'restart'], { at: at(34), ms: 12 }]);
    // the question about Task Manager is about right now, so it waits as well
    assert.deepEqual(said([started()], { runs, now: at(35) }), ['check-quick']);
    // it says more than that the reading is old, gave no answer or failed
    assert.deepEqual(said(steps, { runs, now: at(43) }), ['check-quick', 'restart']);
    for (const failed of [true, null]) assert.deepEqual(said([...steps, guideEvent(33, 'recheck', { reading: reading(33, null, { failed }) })], { runs }), ['check-quick', 'restart']);
    // only the newest round counts, when it came after the reading and gave a time under the line
    const db = (status, latencyMs) => ({ at: iso(at(34)), results: [{ key: 'database', status, latencyMs }] });
    assert.deepEqual(said(steps, { runs: [round(at(32), 1240), round(at(34), 499)] }), ['check-quick', 'restart']);
    for (const other of [undefined, [], [round(at(31), 12)], [round(at(30), 12)], [quick, round(at(35), 1240)], [round(at(34), 500)], [db('warn', null)], [db('down', 3)], [{ at: iso(at(34)), results: [] }]]) {
        const out = next(steps, { runs: other });
        assert.deepEqual([out.next, 'regular' in out], ['restart', false], JSON.stringify(other));
    }
    // what stood before the check of the database still does, and a quick or a closed one needs no other step
    assert.deepEqual(said([...steps, answered(36, 'restart', 'done')], { runs: [round(at(37), 12)], now: at(38) }), ['check-restart']);
    assert.equal(next(steps, { runs, busy: true }).next, 'wait-archive');
    assert.deepEqual([said([started(12)], { runs, now: at(35) }), said(steps, { runs, closed: true })], [['backup', 'backup'], said(steps, { closed: true })]);
    // the summary lists nothing as left out while that check is what comes next
    const blocked = [started(1240, { servers: servers({ admin: lines(4120, (i) => (i === 15 ? { loopMaxMs: 1800 } : {})) }) }), ...ASKED_ALL];
    assert.deepEqual([summary(blocked).leftOut, summary(blocked, {}, { runs }).leftOut], [[{ key: 'restart', reason: 'admin-blocked' }], []]);
});

test('work that IT planned gets its time: the database is checked after it before a restart is named', () => {
    const yes = [started(), ASKED_ALL[0], answered(35, 'backup', 'yes')];
    assert.deepEqual([said(yes), said([...yes, rechecked(40, 1240)]), said([...yes, rechecked(40, 12)])], [['wait-backup'], ['restart', 'restart'], [null]]);
    assert.deepEqual([said(yes, { now: at(43) }), said(yes, { closed: true })], [['check-old'], [null, 'restart', 'closed']]);
    // a check from after the answer is there already
    assert.deepEqual(said([started(12), answered(33, 'backup', 'yes'), rechecked(40, 1240), answered(41, 'disk', 'nothing')]), ['restart', 'restart']);
});

test('staff who could not find out about the backup can answer it later, and nothing else is asked twice', () => {
    const later = [started(), ASKED_ALL[0], answered(35, 'backup', 'not-found-out')];
    assert.deepEqual(said(later), ['restart', 'backup', 'restart']);
    assert.deepEqual([said([...later, rechecked(40, 12)]), said(later, { closed: true })], [['asked-restart', 'backup', 'restart'], ['asked-restart', 'backup', 'restart']]);
    const checks = (events) => rules.stateOf(events, OPENED).checks.backup.answer;
    assert.deepEqual([checks([...later, answered(41, 'backup', 'yes')]), checks([...later, answered(41, 'backup', 'yes'), answered(42, 'backup', 'no')])], ['yes', 'yes']);
    const yes = [...later, answered(41, 'backup', 'yes')];
    assert.deepEqual([said(yes), said([...yes, rechecked(45, 1240)])], [['wait-backup', 'restart'], ['restart', 'restart']]);
    // what uses the disk is about one moment, so that question is not kept open
    assert.deepEqual(said([started(), answered(33, 'disk', 'not-checked')]), ['backup', 'backup']);
});

test('a check of the archive that cannot be read holds the restart back once, and staff look themselves after the second time', () => {
    const none = { archive: archive(null, { busy: false }) }, more = (min) => guideEvent(min, 'retry', { checks: [none.archive] });
    const once = [started(1240, none), ...ASKED_ALL];
    assert.deepEqual([said(once), next(once).again], [['retry'], ['archive']]);
    assert.deepEqual([said([...once, more(36)]), next([...once, more(36)]).askFirst], [['restart', 'restart'], ['exports', 'backup', 'archive']]);
    assert.deepEqual(said([...once, more(36)], { busy: true }), ['wait-archive', 'restart'], 'the app itself knows that one runs now');
    // read in between: the count starts again
    const running = archive([run(at(11), null)]);
    assert.equal(said([started(1240, none), more(32), guideEvent(33, 'recheck', { reading: reading(33, 1240), checks: [running] }), ...ASKED_ALL, more(36)])[0], 'retry');
    // one that has no end yet, or that the servers have no result for, is waited for however often it is asked
    const waiting = { archive: archive([run(at(11), null, { live: false })]) };
    assert.deepEqual(said([started(1240, waiting), ...ASKED_ALL, guideEvent(36, 'retry', { checks: [waiting.archive] }), guideEvent(37, 'retry', { checks: [waiting.archive] })]), ['retry']);
    const unread = { servers: rules.serversOutcome({ asked: ASKED, openedAt: OPENED, keptFrom: at(-600), now: NOW }) };
    assert.deepEqual([said([started(1240, unread), ...ASKED_ALL]), said([started(1240, unread), ...ASKED_ALL, guideEvent(36, 'retry', { checks: [unread.servers] })])], [['retry'], ['to-it', 'restart', 'servers-not-checked']],
        'whether the admin server stood still is not known, and a restart of MySQL does not help it then');
});

test('a running archive comes first, and nothing is restarted while it runs', () => {
    const running = { archive: archive([run(at(11), null)]) };
    const events = [started(1240, running)];
    // the step says itself that nothing may be restarted, so no second line does
    assert.deepEqual([said(events, { busy: true }), next(events, { busy: true }).again], [['wait-archive'], ['archive']]);
    // it has ended since: the database has to be checked again before anything else is said
    assert.deepEqual(said(events), ['recheck']);
    assert.equal(next(events, { busy: undefined }).next, 'wait-archive', 'whether it still runs was not passed in');
    events.push(rechecked(50, 1100, { checks: [archive([run(at(11), at(43))], { now: at(50) })] }));
    assert.deepEqual([next(events).next, next(events).again], ['disk', []], 'it ended and the database is still slow');
    // the archive check was answered for good, but an archive started later
    assert.equal(next([started(), ...ASKED_ALL], { busy: true }).next, 'wait-archive');
});

test('an archive that has ended without a readable end asks for one new check and not for one after the other', () => {
    for (const rows of [null, [run(at(11), null, { live: false })]]) {
        const events = [started(1240, { archive: archive([run(at(11), null)]) }), rechecked(45, 1100, { checks: [archive(rows, { busy: false, now: at(45) })] })];
        assert.deepEqual([next(events).next, next(events).again, said([...events, answered(46, 'disk', 'nothing'), answered(47, 'backup', 'no')])], ['disk', ['archive'], ['retry']], 'the lead stays, and with it what holds the restart back');
        assert.equal(next(events, { busy: true }).next, 'wait-archive');
        // seen running once more, so its end is still to come
        events.push(rechecked(50, 1100, { checks: [archive([run(at(11), null)], { now: at(50) })] }));
        assert.equal(next(events).next, 'recheck');
    }
});

test('a reading older than two rounds and a minute says nothing about now, so the database is checked again first', () => {
    const slow = [started(), ...ASKED_ALL], old = ['check-old', 'restart'];
    assert.deepEqual([at(42), at(42, 1), at(186)].map((now) => said(slow, { now })), [['restart', 'restart'], old, old]);
    // the look at Task Manager needs a database that is slow now, and the question to IT does not
    assert.deepEqual([said([started()], { now: at(43) }), said([started(), ASKED_ALL[0]], { now: at(43) })], [['check-old'], ['backup', 'backup']]);
    // under the line at 2:46 pm. Whether it is slow again since is not known
    const quick = [started(), rechecked(46, 13)];
    assert.deepEqual([said(quick, { now: at(57) }), said(quick, { now: at(57, 1) })], [['backup', 'backup'], ['check-old']]);
    assert.deepEqual(said([started(), rechecked(46, null)], { now: at(70) }), ['check-old'], 'it did not answer then');
    assert.deepEqual(said(quick, { now: at(300), closed: true }), ['backup', 'disk', 'closed', 'restart', 'closed', 'backup'], 'once the incident has closed its last reading stays the last one');
    // Without the time now, no reading is new enough, and one dated later than now is from before the clock was set back.
    // Without the limit it is not known either whether the restart was offered
    for (const [more, out] of [[{ now: undefined }, old], [{ maxAgeMs: undefined }, ['check-old']], [{ now: at(30, 59) }, old]]) assert.deepEqual(said(slow, { now: at(35), ...more }), out, JSON.stringify(more));
    const undated = guideEvent(31, 'start', { asked: ASKED, checks: pressed(), reading: reading(31, 1240, { at: null }) });
    assert.deepEqual(said([undated, ...slow.slice(1)]), ['check-old']);
});

test('under the alarm line only the backup is asked, slow again later brings the steps back, and a failed check points to the database panel', () => {
    const events = [started(), rechecked(40, 480)];
    assert.deepEqual(next(events), { next: 'backup', again: [], leftOut: [], askFirst: [], answers: ['backup'], recheck: true });
    assert.deepEqual(said([...events, answered(41, 'backup', 'yes')]), [null]);
    events.push(rechecked(45, 900));
    assert.deepEqual(said(events), ['disk', 'disk']);
    const out = next([started(), rechecked(40, null)]);
    assert.deepEqual([out.next, left(out), out.recheck], ['database-panel', [], true]);
    // an archive that runs now is no reason to wait once the database is quick
    assert.equal(next([started(), rechecked(40, 480)], { busy: true }).next, 'backup');
});

test('once the incident has closed only the question about the backup is left', () => {
    const none = [guideEvent(80, 'start', { asked: ASKED, checks: pressed() })];
    assert.deepEqual(next(none, { closed: true }), { next: 'backup', again: [], leftOut: [{ key: 'disk', reason: 'closed' }, { key: 'restart', reason: 'closed' }], askFirst: [], answers: ['backup'], recheck: false });
    assert.equal(next([...none, answered(81, 'backup', 'yes')], { closed: true }).next, null);
    assert.equal(next([started(1240, { archive: archive([run(at(11), null)]) })], { closed: true, busy: true }).next, 'backup', 'nothing to wait for');
    assert.equal(next([started(), rechecked(40, null)], { closed: true }).next, 'backup');
    assert.deepEqual([next([started()], { closed: undefined }).recheck, left(next([started()], { closed: undefined }))], [false, [['disk', 'closed'], ['restart', 'closed']]], 'not passed in');
    // what was answered before it closed, or can still be answered, is not listed as left out
    assert.deepEqual(left(next([started(), answered(34, 'disk', 'mysql')], { closed: true })), [['restart', 'closed']]);
    assert.deepEqual(left(next([started(), ...ASKED_ALL], { closed: true })), []);
});

test('the restart of MySQL is held back whenever something speaks against it or is not known', () => {
    const done = ASKED_ALL;
    const reason = (first, more) => { const out = next([first, ...done], more); return [out.next, ...left(out).flat()]; };
    assert.deepEqual(reason(started()), ['restart']);
    assert.deepEqual(reason(started(), { busy: undefined }), ['to-it', 'restart', 'archive-not-known']);
    assert.deepEqual(reason(started(1240, { servers: servers({ admin: lines(4120, (i) => (i === 15 ? { loopMaxMs: 1800 } : {})) }) })), ['to-it', 'restart', 'admin-blocked']);
    // no result yet: it is looked at once more first
    for (const more of [{ archive: archive(null, { busy: false }) }, { archive: null }, { archive: archive([run(at(11), null, { live: false })]) }, { servers: servers({}, { now: OPENED + 30000 }) }, { servers: null }]) {
        assert.deepEqual(reason(started(1240, more)), ['retry'], JSON.stringify(more));
    }
    // no reading at all, one that is no answer, one taken while the PC was waking up, one without a line, and one from while no regular check ran
    const taken = (reading) => guideEvent(31, 'start', { asked: ASKED, checks: pressed(), reading });
    assert.deepEqual([null, reading(31, null, { failed: null }), reading(31, 1240, { rounds: 'woke-up' })].map((one) => reason(taken(one))), [['check-unsure'], ['check-unsure'], ['check-woke-up']]);
    assert.deepEqual(reason(taken(reading(31, 1240, { line: null }))), ['to-it', 'restart', 'not-seen-slow']);
    assert.deepEqual(reason(taken(reading(31, 1240, { rounds: 'stopped' }))), ['to-it', 'restart', 'rounds-stopped']);
    // a newer step that cannot be read or gave no reading: the slow one before it is not the newest any more
    const steps = [started(), ...done];
    for (const last of [rechecked(46, 14, { v: 2 }), guideEvent(46, 'recheck'), guideEvent(46, 'start')]) {
        assert.deepEqual([rules.stateOf([...steps, last], OPENED).newest, next([...steps, last]).next], [null, 'check-unsure']);
        assert.equal(next([...steps, last, guideEvent(50, 'retry', { reading: reading(50, 900) })]).next, 'restart', 'whichever step took it, a newer reading counts');
    }
    // an archive with an end does not stand in the way, not even when a restart cut it off: its end is written last, so nothing runs any more
    for (const more of [{}, { restarted: true }, { restarted: null, status: 'interrupted' }]) assert.deepEqual(reason(started(1240, { archive: archive([run(at(11), at(24), more)]) })), ['restart'], JSON.stringify(more));
});

test('before a restart staff always make sure that no export, no backup and no archive is running', () => {
    // both checks were about the slow time, and are answered for good
    const ask = (exportsCheck, backup) => { const out = next([started(1240, { exports: exportsCheck }), answered(33, 'backup', backup), answered(35, 'disk', 'mysql'), rechecked(40, 1240)]); return [out.next, ...out.askFirst]; };
    for (const out of [ask(exported([]), 'no'), ask(exported([row(at(15), 'DELETE_ARCHIVE_BY_DATE')]), 'yes'), ask(null, 'not-found-out')]) assert.deepEqual(out, ['restart', 'exports', 'backup', 'archive']);
    assert.deepEqual(next([started()]).askFirst, []);
});

test('a check that could not be read or was too early may be asked again, a final one may not', () => {
    const early = servers({}, { now: OPENED + 30000 });
    assert.deepEqual([undefined, archive(null, { busy: false }), early, archive([run(at(11), null)])].map(rules.mayAsk), [true, true, true, true]);
    const final = [archive([]), archive([run(at(11), at(24))]), exported([], { keptFrom: at(20) }), pc([]), rules.answerOutcome('backup', 'not-found-out'), rules.answerOutcome('restart', 'done')];
    assert.deepEqual(final.map(rules.mayAsk), final.map(() => false));
    assert.deepEqual(next([started(1240, { archive: archive(null, { busy: false }), servers: early })]).again, ['archive', 'servers']);
    assert.deepEqual(next([guideEvent(31, 'start', { checks: [CLEAR.archive] })]).again, ['exports', 'servers', 'pc'], 'three checks are missing from the saved step');
});

test('a sure archive beside one that has no row or no end yet is a lead that is asked again', () => {
    const failed = run(at(12), at(13), { status: 'failed' });
    const waiting = [archive([failed], { busy: true }), archive([failed, run(at(20), null, { live: false })], { busy: false })];
    for (const look of waiting) assert.deepEqual([...short(look), look.waiting, rules.mayAsk(look)], ['lead', null, true, true]);
    const sure = archive([failed]);
    assert.deepEqual([rules.mayAsk(sure), Object.hasOwn(sure, 'waiting')], [false, false]);
    const events = [started(1240, { archive: waiting[0] })];
    assert.deepEqual([next(events).again, said([...events, ...ASKED_ALL])], [['archive'], ['retry']]);
    // the second one had its row at 2:33 pm. The next look takes the place of the first, and is final
    events.push(guideEvent(52, 'recheck', { checks: [archive([failed, run(at(33), at(50))], { now: at(52), asked: askedOf({ now: at(52) }) })] }));
    const kept = rules.stateOf(events, OPENED).checks.archive;
    assert.deepEqual([kept.runs.map((r) => r.start), rules.mayAsk(kept)], [[at(12), at(33)], false]);
});

test('the first final answer to a check counts, and later ones change nothing', () => {
    const checks = (events) => rules.stateOf(events, OPENED).checks;
    assert.equal(checks([started(), answered(33, 'backup', 'no'), answered(34, 'backup', 'yes')]).backup.answer, 'no');
    assert.equal(checks([started(1240, { exports: exported(null) }), guideEvent(33, 'retry', { checks: [exported([])] })]).exports.outcome, 'clear', 'readable the second time');
    const events = [started(1240, { archive: archive(null, { busy: false }) }), guideEvent(33, 'retry', { checks: [archive([run(at(11), null)])] })];
    assert.deepEqual([checks(events).archive.outcome, checks(events).archive.runs[0].ended], ['lead', 'running']);
    events.push(guideEvent(35, 'recheck', { checks: [archive(null, { busy: false })] }));
    assert.equal(checks(events).archive.outcome, 'lead', 'seen running before, and only this try could not be read');
    // it began two days before, and its end was never recorded: that is final, or the archive would seem to run for ever
    const old = [started(1240, { archive: archive([run(at(-2900), null)]) }), guideEvent(35, 'recheck', { reading: reading(35, 1240), checks: [archive([run(at(-2900), null, { live: false, status: 'interrupted' })], { starting: false })] })];
    assert.deepEqual([checks(old.slice(0, 1)).archive.outcome, checks(old).archive.outcome, checks(old).archive.reason, rules.mayAsk(checks(old).archive)], ['lead', 'unknown', 'not-recorded', false]);
    assert.equal(checks([...events, guideEvent(36, 'recheck', { checks: [archive([])] })]).archive.outcome, 'lead', 'a missing row does not undo what was seen');
    // the server restarted during the run, so its end is not known: that is news and replaces "still running", and it stays a lead
    const restarted = [...events, guideEvent(40, 'recheck', { checks: [archive([run(at(11), at(38), { restarted: true })], { now: at(40) })] })];
    assert.deepEqual([...short(checks(restarted).archive), checks(restarted).archive.runs[0].ended], ['lead', null, 'not-known']);
    events.push(guideEvent(50, 'recheck', { checks: [archive([run(at(11), at(43))], { now: at(50) })] }), guideEvent(55, 'recheck', { checks: [archive([])] }));
    assert.deepEqual([checks(events).archive.outcome, checks(events).archive.runs[0].end], ['lead', at(43)]);
    // the time asked about stays as first saved, unless its last normal check was missing then
    const times = (...list) => rules.stateOf(list.map((asked, i) => guideEvent(31 + i, 'retry', { asked })), OPENED).asked;
    const partly = { ...ASKED, lastNormal: null };
    assert.deepEqual([times(ASKED, { ...ASKED, to: at(40) }).to, times(partly, ASKED).lastNormal, times(partly, undefined).to], [NOW, at(9), NOW]);
    // the order in which they were saved counts, not the order of the list or the times on them
    assert.equal(checks([answered(50, 'backup', 'yes'), answered(20, 'backup', 'no')].reverse()).backup.answer, 'yes');
});

test('steps of another opening, of newer rules and damaged ones are counted and not used', () => {
    const other = (more) => guideEvent(31, 'answer', { checks: [rules.answerOutcome('backup', 'yes')], ...more });
    const events = [
        other({ opening: iso(at(-600)) }), other({ opening: iso(at(-600)) }), other({ opening: iso(at(-600)), v: 2 }), other({ v: 2 }), other({ v: '1' }), other({ did: 'fix' }), other({ opening: 'soon' }),
        { id: 1, type: 'guide', at: iso(at(31)), detail: null }, { id: 2, type: 'note', at: iso(at(31)), detail: other().detail }, null
    ];
    assert.deepEqual(rules.stateOf(events, OPENED), { steps: [], checks: {}, readings: [], newest: null, asked: null, others: { [at(-600)]: 3 }, unread: 5 });
    // one damaged check makes the whole step unreadable
    const checks = ['none', null, [null], [CLEAR.archive, { key: 'fix', outcome: 'lead' }], [CLEAR.archive, { key: 'pc', outcome: 'fine' }], [CLEAR.archive, { key: 'pc' }]];
    const damaged = rules.stateOf(checks.map((list) => guideEvent(31, 'start', { checks: list })), OPENED);
    assert.deepEqual([damaged.steps, damaged.checks, damaged.unread], [[], {}, checks.length]);
    for (const runs of ['none', [null]]) assert.equal(next([started(1240, { archive: { ...CLEAR.archive, runs } })]).next, 'disk', 'runs that cannot be read');
});

// an archive that ran from 2:11 pm to 2:43 pm, slow rounds until 2:39 pm, and readings of the guide at 2:31 pm and 2:46 pm
const roundsWith = (...pairs) => [...HOUR, ...SLOW, ...pairs.map(([min, ms]) => round(at(min), ms))];
const STILL = [[19, 1200], [24, 1150], [29, 1180], [34, 1100], [39, 1210]];
const ended = (...rows) => archive(rows, { now: at(300), asked: askedOf({ now: at(300) }) });
const after = (more = {}) => rules.archiveThen({
    asked: askedOf({ now: at(46) }), archive: ended(run(at(11), at(43))), runs: roundsWith(...STILL, [44, 14]), readings: [reading(31, 1240), reading(46, 14)],
    everySeconds: EVERY, maxAgeMs: MAX_AGE, clockJumpMs: JUMP, ...more
});

test('slow up to the end of the archive and not after it fits the lead', () => {
    assert.deepEqual(after(), { code: 'fits', at: at(44) });
    assert.deepEqual(after({ runs: roundsWith(...STILL.slice(0, 3), STILL[4]) }), { code: 'fits', at: at(46) }, 'the reading of the guide can be the first check after the end');
    assert.equal(after({ runs: [round(at(-66), 11), round(at(-61), 900), ...roundsWith(...STILL, [44, 14])] }).code, 'fits', 'slow an hour before belongs to something else');
    // normal checks before the slow answers began say nothing against it, although it was running then
    assert.equal(after({ archive: ended(run(at(-10), at(43))) }).code, 'fits');
    // a round is dated when it is done, so one 15 seconds after the end may have been timed before it
    assert.equal(after({ runs: roundsWith(...STILL, [43.25, 1200], [48, 14]), readings: [reading(31, 1240), reading(49, 14)] }).code, 'fits');
    assert.equal(after({ runs: roundsWith(...STILL, [43.25, 14]) }).code, 'not-known');
    // slow since 2:14 pm without a pause, and an archive that began when nothing had changed for hours
    const all = Array.from({ length: 45 }, (_, i) => [19 + 5 * i, 1200]);
    const late = (start, end, quick) => after({ archive: ended(run(start, end)), runs: roundsWith(...all.filter(([min]) => min < quick), [quick, 12]), readings: [reading(quick + 2, 12)] })?.code ?? null;
    assert.deepEqual([late(at(44), at(63), 64), late(at(25), at(43), 44), late(at(25, 1), at(43), 44)], ['not-known', 'fits', 'not-known'], 'began at most 11 minutes after the first slow check');
    assert.equal(late(at(210), at(241), 244), null, 'one that began hours later is no lead, so nothing is said about its end');
});

test('slow until the row of the archive was written and quick from then on fits its reading', () => {
    // it read its records from 2:13 pm on, wrote its row at 2:18:40 pm, and then only its file until 2:43 pm
    const ran = (start, checks, more = {}) => after({ archive: ended(run(start, at(43))), runs: roundsWith(...checks), readings: [reading(17, 1280), reading(46, 12)], ...more });
    const quick = [19, 24, 29, 34, 39, 44].map((min) => [min, 12]);
    assert.deepEqual(ran(at(18, 40), quick), { code: 'fits-reading', at: at(19) });
    assert.deepEqual([ran(at(18, 45), quick).at, ran(at(18, 44), quick).at], [at(24), at(19)], 'a round dated 15 seconds after its row may have been timed before it');
    assert.equal(ran(at(18, 40), [...quick, [49, null]], { readings: [reading(17, 1280), reading(51, 12)] }).code, 'fits-reading', 'no answer later on, when it was long over');
    const once = { runs: [...HOUR, SLOW[0], ...quick.map(([min, ms]) => round(at(min), ms))], readings: [reading(46, 12)] };
    assert.deepEqual(ran(at(14), [], once), { code: 'fits-reading', at: at(19) }, 'one slow check, at the time of its row');
    // quick or without an answer once before its row, without an answer after it, or slow again after it
    const none = [[[17.5, 14], ...quick], [[17.5, null], ...quick], [quick[0], [24, null], ...quick.slice(2)], [...quick.slice(0, 5), [44, null]]].map((checks) => ran(at(18, 40), checks).code);
    assert.deepEqual(none, Array(4).fill('not-known'));
    assert.deepEqual(ran(at(18, 40), [quick[0], [24, 900], ...quick.slice(2)]), { code: 'against', at: at(29) });
    // a check near its row on both sides: 11 minutes at most
    const seen = (start) => ran(start, [], { readings: [reading(17, 1280), reading(29, 12), reading(46, 12)] });
    const near = [ran(at(28), quick.slice(2)), ran(at(28, 1), quick.slice(2)), seen(at(18)), seen(at(17, 59))].map((out) => out.code);
    assert.deepEqual(near, ['fits-reading', 'not-known', 'fits-reading', 'not-known']);
    // slow for more than half an hour before its row: longer than one archive is taken to read
    const long = (start) => ran(start, [...STILL, [49, 12]], { archive: ended(run(start, at(48))), readings: [reading(43, 1280), reading(51, 12)] })?.code ?? null;
    assert.deepEqual([long(at(44)), long(at(44, 1))], ['fits-reading', null]);
});

test('a check under the line while the archive was still running speaks against it', () => {
    assert.deepEqual(after({ runs: roundsWith(...STILL.slice(0, 3), [33, 14], [38, 12], [44, 14]) }), { code: 'against', at: at(33) });
    assert.deepEqual(after({ runs: roundsWith(...STILL.slice(0, 3)), readings: [reading(31, 14), reading(46, 14)] }), { code: 'against', at: at(31) }, 'seen by the guide itself');
    // with an alarm line above 500 ms the first slow answers can still be under it
    const line = { line: 1000 };
    const runs = [...HOUR, round(at(14), 700), round(at(15), 800, { followUp: true }), ...STILL.map(([min, ms]) => round(at(min), ms)), round(at(44), 14)];
    const over = [reading(31, 1240, line), reading(46, 14, line)];
    assert.deepEqual(after({ runs, readings: over }), { code: 'fits', at: at(44) });
    assert.deepEqual(after({ runs: [...HOUR, SLOW[0], round(at(19), 700), round(at(24), 12)], readings: over.slice(1) }), { code: 'against', at: at(19) }, 'only the first check was over it');
    // slow at 2:29 pm and quick later, but it ran only until 2:34 pm. Slow in the first seconds after its row may still be its reading
    const late = (start, quick) => after({ archive: ended(run(start, at(34))), runs: [...roundsWith(...STILL.slice(0, 3)), round(quick, 14), round(at(36), 14)], readings: [reading(20, 1240), reading(46, 14)] }).code;
    assert.deepEqual([late(at(28, 44), at(34)), late(at(28, 44), at(34, 1)), late(at(28, 45), at(34))], ['against', 'not-known', 'fits-reading']);
    // slow again in a round dated ten seconds after the end, so it may have been timed while the archive still ran
    const again = roundsWith(...STILL.slice(0, 2), [29, 14], [34, 12], [39, 13], [43 + 1 / 6, 1200], [48, 14]);
    assert.equal(after({ runs: again, readings: [reading(26, 1240), reading(49, 14)] }).code, 'not-known');
    // fast once and slow again while it ran shows neither
    assert.equal(after({ runs: roundsWith(...STILL.slice(0, 3), [34, 14], [39, 1210], [44, 14]) }).code, 'not-known');
});

test('a slow check five minutes after the archive ended shows that it alone does not explain the slow answers', () => {
    const slow = (ms, min = 50) => after({ runs: roundsWith(...STILL), readings: [reading(31, 1240), reading(min, ms)] });
    assert.deepEqual([slow(900), slow(500)], Array(2).fill({ code: 'still-slow', at: at(50) }), 'at the line is slow, as for the alarm');
    // sooner than that nothing is said yet, and when it is quick then, nothing can be told
    assert.deepEqual([slow(900, 43.5), slow(900, 48), slow(900, 48.1)], [{ code: 'too-early', at: at(43.5) }, { code: 'too-early', at: at(48) }, { code: 'still-slow', at: at(48.1) }]);
    assert.deepEqual(after({ runs: roundsWith(...STILL, [44, 1100], [45, 1050]) }), { code: 'not-known', at: null }, 'slow for two minutes after the end, and then not');
    assert.deepEqual(after({ runs: roundsWith(...STILL, [44, 1100], [49, 1050]), readings: [reading(31, 1240), reading(51, 14)] }), { code: 'still-slow', at: at(49) }, 'only the newest reading was fast again');
    assert.deepEqual(after({ runs: roundsWith(...STILL, [44, 1100], [46, 14], [51, 1200]), readings: [reading(31, 1240), reading(53, 1300)] }), { code: 'slow-again', at: at(51) });
    // quick after the end and slow later is told apart, with the time when the slow answers came back
    const later = [[49, 12], [54, 1200], [59, 1100]];
    const then = (first, last) => after({ runs: roundsWith(...STILL, first, ...later), readings: [reading(31, 1240), reading(61, last)] });
    assert.deepEqual([then([44, 14], 1150), then([44, 14], 12)], Array(2).fill({ code: 'slow-again', at: at(54) }));
    assert.deepEqual([then([44, 900], 1150), then([44, null], 1150)], Array(2).fill({ code: 'slow-again', at: at(54) }));
    assert.deepEqual(after({ runs: roundsWith(...STILL, [44, null]), readings: [reading(31, 1240), reading(50, 900)] }), { code: 'still-slow', at: at(50) }, 'a check that failed is not a fast one');
    const two = (...more) => after({ archive: ended(run(at(11), at(43)), run(...more)) });
    assert.deepEqual([two(at(1), at(12)), two(at(12), at(20))], [{ code: 'fits', at: at(44) }, { code: 'fits', at: at(44) }], 'of two archives the last end counts');
    assert.equal(two(at(12), at(20), { restarted: null }).code, 'end-not-known', 'one of the two ends is not sure');
    assert.equal(after({ archive: ended(...[11, 16, 21, 26, 31].map((min) => run(at(min), at(min + 4)))) }).code, 'not-all', 'only four of the five are saved');
    // when the ones that are not saved began long after the start, all that count are there
    assert.equal(after({ archive: ended(run(at(11), at(43)), ...[60, 70, 80, 90].map((min) => run(at(min), at(min + 4)))) }).code, 'fits');
});

test('times are put in order only when they are further apart than the check of the database may take', () => {
    const limits = [...sourceOf('health', 'checks.js').matchAll(/withTimeout\(.*, (\d+), 'MySQL'\)/g)].map((m) => Number(m[1]));
    assert.ok(limits.length > 0 && rules.ROUND_MS > Math.max(...limits), `${rules.ROUND_MS} ms against ${limits}`);
});

test('an answer from just after the PC woke up or the server started shows nothing about an archive', () => {
    const none = { code: 'not-known', at: null };
    // asleep from 2:40 pm to 3:30 pm, and slow once more only because it had just woken up
    const woke = [...roundsWith(...STILL), round(at(90), 1100), round(at(91), 900, { followUp: true }), round(at(95), 14)];
    assert.deepEqual(after({ runs: woke, readings: [reading(31, 1240), reading(97, 14)] }), none);
    // asleep while the archive ran, so the last slow answer before its end is no real one either
    assert.deepEqual(after({ runs: roundsWith([19, 1200], [39, 1210], [44, 14]), readings: [reading(20, 1240), reading(46, 14)] }), none);
    for (const rounds of ['woke-up', 'stopped']) {
        const readings = [reading(31, 1240), reading(92, 1100, { rounds })];
        assert.deepEqual(after({ runs: roundsWith(...STILL), readings }), none, rounds);
        assert.deepEqual(after({ runs: roundsWith(...STILL), readings: [reading(31, 1240), reading(46, 14, { rounds })] }), none, 'a fast one is not used either');
        assert.deepEqual(after({ runs: roundsWith(...STILL, [44, 14]), readings }), none, 'the newest answer was slow, so nothing is said to fit');
        assert.deepEqual(after({ runs: roundsWith(...STILL, [44, 1150], [49, 1150]), readings }), { code: 'still-slow', at: at(49) }, 'a normal round was slow after the end');
    }
    // the server started again at 2:50 pm, and only its first answer or another one was slow. The rounds before that start still count
    const again = (before, later) => after({ runs: [...before, round(at(50.5), 640), round(at(55.5), later)], readings: [reading(57, 14, { started: at(50) })] });
    const [all, two] = [roundsWith(...STILL, [44, 14]), [round(at(39), 1210), round(at(44), 1100), round(at(49), 1100)]];
    assert.deepEqual([again(all, 12), again(two, 12), again(all, 900)], [{ code: 'fits', at: at(44) }, { code: 'still-slow', at: at(49) }, { code: 'slow-again', at: at(55.5) }]);
});

test('whether the slow answers stopped before or after the end is not known without a check near it', () => {
    const none = { code: 'not-known', at: null };
    assert.deepEqual(after({ runs: roundsWith(...STILL.slice(0, 2), [44, 14]), readings: [reading(26, 1240), reading(46, 14)] }), none, 'no check in the 17 minutes before the end');
    assert.deepEqual(after({ runs: roundsWith(...STILL), readings: [reading(31, 1240), reading(55, 14)] }), none, 'the first one after it came 12 minutes later');
    assert.deepEqual(after({ runs: roundsWith(...STILL.slice(0, 4), [39, null], [44, 14]) }), none, 'one check failed, so not every check was slow');
    assert.deepEqual(after({ archive: ended(run(at(21), at(43))), runs: roundsWith([19, 14], ...STILL.slice(1), [44, 14]) }), none, 'fast once before the archive started');
    const close = [reading(26, 1240), reading(36, 1240), reading(42, 1240), reading(46, 14)];
    assert.deepEqual([after({ runs: [], readings: close }).code, after({ runs: null, readings: close }).code], ['fits', 'not-known'], 'rounds that could not be read may hold a fast one');
    assert.deepEqual(after({ runs: roundsWith(...STILL.slice(0, 3), [44, 14]) }), none, 'no check in the 12 minutes before the end');
    assert.deepEqual(after({ runs: roundsWith(...STILL, [44, null]) }), none, 'the first check after the end failed');
    // a saved reading that is no real answer never counts as a fast one, whatever figure it holds
    for (const more of [{ failed: true }, { failed: null }, { ms: undefined }, { ms: '14' }]) assert.deepEqual(after({ runs: roundsWith(...STILL), readings: [reading(41, 14, more), reading(46, 14)] }), none, JSON.stringify(more));
    assert.deepEqual(after({ readings: [reading(31, 1240, { line: 2000 }), reading(46, 14, { line: 2000 })] }), none, 'no check reached the line at all');
    assert.deepEqual(after({ unread: true }), none, 'older rounds could not be read, and one of them may have been fast');
    assert.equal(after({ unread: true, readings: [reading(31, 1240), reading(50, 900)] }).code, 'slow-again');
    assert.deepEqual(after({ runs: [...roundsWith(...STILL), round(at(-15), 14)] }), none, 'the clock was set back between two rounds');
    for (const more of [{ maxAgeMs: undefined }, { asked: askedOf({ runs: null, since: null }) }]) assert.deepEqual(after(more), none, Object.keys(more)[0]);
    // the slow answers of the evidence are in no round: nothing shows that a check before the end was slow
    assert.deepEqual(after({ runs: [round(at(44), 14)], readings: [reading(46, 14)] }), none);
});

test('a clock change or a restart between the readings leaves the order open', () => {
    const back = [reading(31, 1240), reading(46, 14, { at: at(-14) })];
    assert.deepEqual(after({ readings: back }), { code: 'order-not-known', at: null });
    assert.equal(after({ readings: [...back, reading(50, 14)] }).code, 'order-not-known', 'also when it changed two readings ago');
    const noStart = [null, undefined, 'soon'].map((started) => [reading(46, 14, { started })]);
    for (const readings of [[reading(31, 1240), reading(46, 14, { pid: 5230 })], ...noStart]) assert.equal(after({ readings }).code, 'order-not-known');
    assert.equal(after({ clockJumpMs: undefined }).code, 'order-not-known');
});

test('an archive that only ran after the slow answers were over is not the one that is judged', () => {
    const runs = roundsWith(...STILL, [44, 14], [49, 12], [54, 13], [59, 12]);
    const asked = askedOf({ runs, now: at(61) });
    const found = (...rows) => after({ asked, runs, archive: archive(rows, { asked, now: at(61) }), readings: [reading(31, 1240), reading(61, 14)] });
    const later = run(at(52), at(58));
    assert.deepEqual([found(run(at(11), at(43))), found(run(at(11), at(43)), later), found(later)], [{ code: 'fits', at: at(44) }, { code: 'fits', at: at(44) }, null]);
});

test('nothing is said about an archive that still runs, is no lead, or had not ended when the reading was taken', () => {
    assert.equal(after({ readings: [reading(31, 1240), reading(42, 14)] }), null);
    assert.equal(after({ readings: [reading(31, 1240), reading(43.25, 14)] }), null, 'within the seconds that a time of day can be off');
    assert.equal(after({ runs: roundsWith(...STILL), readings: [reading(31, 1240), reading(43.3, 900)] }).code, 'too-early');
    const others = [archive([run(at(11), null)]), archive([run(at(11), at(20))], { busy: true }), archive([]), undefined, { key: 'archive', outcome: 'lead' }];
    assert.deepEqual(others.map((check) => after({ archive: check })), Array(5).fill(null), 'still running, another one being prepared, clear, not checked, and a lead without its runs');
    for (const last of [reading(46, null), reading(46, 14, { line: null }), undefined]) assert.equal(after({ readings: [reading(31, 1240), last].filter(Boolean).slice(last ? 0 : 2) }), null);
    for (const more of [{ restarted: null }, { restarted: true }]) assert.deepEqual(after({ archive: ended(run(at(11), at(43), more)) }), { code: 'end-not-known', at: null }, 'its end is only known by its record, or not at all');
});

// the step before the recheck was at 2:33:10 pm, and the recheck at 2:36:05 pm. One reading a server every 30 s
const STEP = at(33, 10);
const recent = (pid, change = () => ({}), from = at(30), count = 13) => Array.from({ length: count }, (_, i) => {
    const time = from + i * 30000;
    return { at: iso(time), pid, started: iso(STARTED), mono: time - STARTED, spanMs: 30000, queued: {}, limits: { main: 10 }, watched: ['main'], ...change(time) };
}).filter((line) => !line.lost);
const waits = (own = {}, more = {}) => rules.waitsSince({ servers: { seen: ['pool'] }, lines: { admin: recent(4120), kiosk: recent(4200), ...own }, since: iso(STEP), clock: 'ok', now: at(36, 5), ...more });
const when = (time, change) => (t) => (t === time ? change : {});

test('no request has waited since the step before, when both servers counted all the time', () => {
    assert.deepEqual(waits(), { code: 'none-since', from: at(33, 30), to: at(36) });
    assert.deepEqual(waits({ kiosk: recent(4200, undefined, at(30, 10), 12) }), { code: 'none-since', from: at(33, 30), to: at(35, 40) }, 'only the time that both servers cover');
    assert.equal(waits({}, { since: at(33) }).from, at(33));
    const late = (since) => waits({ admin: recent(4120, when(at(33, 30), { lost: true })) }, { since }).code;
    assert.deepEqual([late(at(32, 55)), late(at(32, 54))], ['none-since', 'not-known'], 'the first whole reading began 35 or 36 seconds after the step');
    // a wait in a reading that began before the step may have come before it
    assert.equal(waits({ admin: recent(4120, when(at(33, 30), { queued: { main: 4 } })) }).code, 'none-since');
    const first = { admin: recent(4120, undefined, at(30), 9), kiosk: recent(4200, undefined, at(30), 9) };
    assert.deepEqual(waits(first, { now: at(34, 1) }), { code: 'none-since', from: at(33, 30), to: at(34) }, 'one whole reading of each is enough');
});

test('a wait in a whole reading after the step means that requests still wait, until two later readings of both servers count none', () => {
    const waited = (...times) => recent(4120, (t) => (times.includes(t) ? { queued: { main: 1 } } : {}));
    const [still, stopped] = [{ code: 'still', from: at(35), to: at(35, 30) }, { code: 'stopped', from: at(34, 30), to: at(35) }];
    assert.deepEqual([waits({ admin: waited(at(35, 30)) }), waits({ admin: waited(at(35)) })], [still, stopped]);
    // of two waits the newest counts, whichever server had it
    assert.deepEqual([waits({ admin: waited(at(34), at(35, 30)) }), waits({ admin: waited(at(34), at(35)) })], [still, stopped]);
    assert.deepEqual([waits({ admin: waited(at(34)), kiosk: waited(at(35, 30)) }), waits({ admin: waited(at(35, 30)), kiosk: waited(at(34)) })], [still, still]);
    // one server is enough to see a wait, but both have to show that it stopped, with readings that are whole up to now
    const kiosk = (more, ...rest) => waits({ admin: waited(at(34)), kiosk: recent(4200, more, ...rest) }).code;
    assert.deepEqual([kiosk(), kiosk(undefined, at(30), 12), kiosk(undefined, at(30), 11)], ['stopped', 'stopped', 'still']);
    for (const lost of [when(at(35), { lost: true }), when(at(36), { watched: [] }), when(at(35), { queued: null })]) assert.equal(kiosk(lost), 'still');
    assert.deepEqual([waits({ admin: null, kiosk: waited(at(34)) }).code, waits({ admin: [], kiosk: waited(at(34)) }).code], ['still', 'still']);
});

test('waits are left out when check 3 saw none before, and not known without a whole reading after the step', () => {
    for (const checked of [servers({}), servers({}, { diagnosis: null }), null, undefined, { seen: 'pool' }]) assert.equal(waits({}, { servers: checked }), null);
    assert.equal(waits({ admin: recent(4120, undefined, at(30), 7), kiosk: recent(4200, undefined, at(30), 7) }, { now: at(33, 40) }).code, 'not-yet', 'the only reading since began before the step');
    assert.deepEqual([at(34, 15), at(34, 16)].map((now) => waits({ kiosk: recent(4200, undefined, at(30), 7) }, { now }).code), ['not-yet', 'not-known'], 'by then one had to be there');
    assert.equal(waits({ admin: [], kiosk: [] }).code, 'not-known');
});

test('missing, damaged or uncounted readings never read as no waits', () => {
    const code = (change) => waits({ admin: recent(4120, change) }).code;
    for (const queued of [null, undefined, 5, { main: null }, { main: '0' }, { main: -1 }, { main: 0.5 }, [], 'none']) assert.equal(code(when(at(35), { queued })), 'not-known', JSON.stringify(queued));
    assert.equal(code(when(at(35), { queued: { main: 0 } })), 'none-since');
    for (const change of [{ watched: [] }, { watched: null }, { watched: ['other'] }, { limits: { main: 10, guide: 2 } }, { limits: {} }, { limits: null }, { lost: true }, { spanMs: null }, { spanMs: '30000' }, { spanMs: 12000 }]) {
        assert.equal(code(when(at(35), change)), 'not-known', JSON.stringify(change));
    }
    // the first whole reading after the step is missing, or the newest one, which had to be there one second later
    assert.equal(code(when(at(34), { lost: true })), 'not-known');
    const last = { admin: recent(4120, when(at(36), { lost: true })) };
    assert.deepEqual([waits(last), waits(last, { now: at(36, 6) }).code], [{ code: 'none-since', from: at(33, 30), to: at(35, 30) }, 'not-known']);
    for (const now of [at(33, 40), at(36, 5)]) assert.equal(waits({ kiosk: null }, { now }).code, 'not-known', 'its file could not be read');
    assert.deepEqual(waits({}, { lines: null }), { code: 'not-known', from: null, to: null });
    const restarted = [...recent(4120, undefined, at(30), 9), ...recent(5230, () => ({ started: iso(at(34, 10)) }), at(34, 40), 4).map((l) => ({ ...l, mono: Date.parse(l.at) - at(34, 10) }))];
    assert.equal(waits({ admin: restarted }).code, 'not-known', 'a server that restarted since');
    const waited = { admin: recent(4120, when(at(35), { queued: { main: 1 } })) };
    for (const more of [{ clock: 'changed' }, { clock: 'unknown' }, { clock: undefined }, { since: null }, { now: null }]) assert.equal(waits(waited, more).code, 'not-known', JSON.stringify(more));
});

// the incident row and its timeline as the store gives them
const INCIDENT = {
    id: 42, status: 'open', title: 'Database slow: 1310 ms, usually 11 ms', evidence: EVIDENCE, opened_at: iso(OPENED), last_seen_at: iso(at(31)),
    acknowledged_by: null, resolved_at: null, resolved_by: null, resolve_note: null
};
const CLOSED = { status: 'resolved', resolved_at: iso(at(56)), resolved_by: 'auto' };
const timeline = (time, type, detail = {}) => ({ id: ++lastId, type, at: iso(time), detail });
const summary = (events, row = {}, more = {}) => rules.summaryOf({ incident: { ...INCIDENT, ...row }, events, busy: false, now: Math.max(newestAt(events), Date.parse(row.last_seen_at) || 0), maxAgeMs: MAX_AGE, ...more });
const keys = (checks) => checks.map((check) => check.key);
const POOL = servers({ kiosk: lines(4200, (i) => (i === 15 ? { queued: { main: 3 } } : {})) });

test('the summary keeps what was measured, the leads and what is not known apart', () => {
    const out = summary([
        timeline(OPENED, 'opened'),
        started(1240, { archive: archive([run(at(11), null)]), exports: exported([row(at(12), 'DATA_EXPORT_PHOTOS_ALL')]), servers: POOL, pc: pc(null) }),
        guideEvent(33, 'retry', { checks: [pc([])] }),
        rechecked(46, 14, { checks: [archive([run(at(11), at(43))], { now: at(46) })], result: resultOf(reading(31, 1240), reading(46, 14)), archive: after(), waits: waits() }),
        guideEvent(48, 'retry'), timeline(at(56), 'resolved', { auto: true })
    ], CLOSED);
    assert.deepEqual([out.used, out.opening, out.closedAt, out.closing, out.worst, out.usual, out.slowInRow, out.asked.firstSlow], [true, OPENED, at(56), 'quiet', 1310, 11, 3, at(14)]);
    assert.deepEqual(out.confirmed, { seen: ['pool'], archives: [{ start: at(11), end: at(43) }] });
    assert.deepEqual([keys(out.leads), out.clear], [['archive', 'exports', 'servers'], []]);
    assert.deepEqual(out.notKnown.map((check) => [check.key, check.reason]), [['pc', 'not-recorded'], ['backup', 'not-asked']]);
    assert.deepEqual(left(out), [['disk', 'closed'], ['restart', 'closed']]);
    assert.deepEqual([out.archive.code, out.waits.code, out.last.ms, out.last.usual, out.last.line, out.band, out.alarmAfter], ['fits', 'none-since', 14, 11, 500, 'under', null]);
    assert.deepEqual(out.steps.map((step) => [step.at, step.did, step.result && step.result.result]), [[at(31), 'start', null], [at(33), 'retry', null], [at(46), 'recheck', 'better'], [at(48), 'retry', null]]);
});

test('what staff said, an export and an archive without a sure end are never confirmed', () => {
    const out = summary([
        timeline(OPENED, 'opened'), started(1240, { archive: archive([run(at(11), at(24), { restarted: null })]), exports: exported([row(at(12), 'DATA_EXPORT_PHOTOS_ALL')]) }),
        answered(33, 'backup', 'yes'), answered(35, 'disk', 'mysql'), answered(50, 'restart', 'done')
    ]);
    assert.deepEqual(out.confirmed, { seen: [], archives: [] });
    const both = archive([run(at(11), at(24)), run(at(25), at(28), { restarted: null })]);
    assert.deepEqual(summary([started(1240, { archive: both })]).confirmed.archives, [{ start: at(11), end: at(24) }]);
    assert.deepEqual([keys(out.leads), keys(out.clear), out.notKnown, out.leftOut], [['archive', 'exports', 'disk', 'backup'], ['servers', 'pc'], [], []]);
    assert.deepEqual(out.steps.slice(1).map((step) => step.checks[0].answer), ['yes', 'mysql', 'done'], 'every press with its choice');
    assert.deepEqual(out.steps[1], { at: at(33), did: 'answer', checks: [rules.answerOutcome('backup', 'yes')], reading: null, result: null, archive: null, waits: null });
});

test('what looked settled in the last reading is left out when the alarm was seen long after it', () => {
    // under the line at 2:46 pm, slow again from 2:49 pm on, and nobody pressed again before it closed
    const said = (lastSeen, more, row = CLOSED, limit = {}) => summary([timeline(OPENED, 'opened'), started(), rechecked(46, 13, more), ...(row === CLOSED ? [timeline(at(56), 'resolved', { auto: true })] : [])], { ...row, last_seen_at: iso(lastSeen) }, limit);
    const good = { archive: { code: 'fits', at: at(44) }, waits: { code: 'none-since', from: at(33), to: at(46) } };
    const facts = (out) => [out.alarmAfter, out.archive, out.waits, out.last.ms];
    assert.deepEqual([facts(said(at(57), good)), facts(said(at(57, 1), good))], [[null, good.archive, good.waits, 13], [at(57, 1), null, null, 13]], 'up to 11 minutes later it may still be the old alarm');
    assert.equal(said(at(83), good, {}, { now: at(84) }).alarmAfter, at(83), 'the same while the incident is still open');
    // the clock was set back since: an alarm that is later than now says nothing about the time after the check
    assert.deepEqual([at(82, 45), at(82, 44)].map((now) => said(at(83), good, {}, { now }).alarmAfter), [at(83), null]);
    // only what the later alarm contradicts goes. What speaks against a lead stays
    const gone = (part) => rules.CODES[part].filter((code) => said(at(83), { [part]: { code } })[part] === null);
    assert.deepEqual([gone('archive'), gone('waits')], [['fits', 'fits-reading'], ['none-since', 'stopped']]);
    assert.deepEqual([at(45), at(47)].map((time) => said(time, good, CLOSED, { maxAgeMs: undefined }).alarmAfter), [null, at(47)], 'without the limit every later alarm counts');
    const unread = summary([timeline(OPENED, 'opened'), answered(33, 'backup', 'no')], { last_seen_at: iso(at(83)) });
    assert.deepEqual([unread.last, unread.alarmAfter], [null, null], 'no reading to hold it against');
});

test('with nothing found, what the app keeps no record of is still named, archive previews among it', () => {
    const events = [timeline(OPENED, 'opened'), started(), answered(33, 'backup', 'no'), answered(35, 'disk', 'nothing')];
    const out = summary(events);
    assert.deepEqual([keys(out.clear), out.leads, out.notKnown, out.leftOut], [['archive', 'exports', 'servers', 'pc', 'disk', 'backup'], [], [], []]);
    assert.deepEqual(left(summary(events, {}, { busy: undefined })), [['restart', 'archive-not-known']]);
    assert.deepEqual(out.blindSpots, ['mysql-backup', 'disk-use', 'query-locks', 'connections-used', 'archive-previews', 'timed-clean-ups']);
});

test('how it closed: quiet, switched off, by a person, or not known', () => {
    const how = (detail, row = CLOSED) => summary([timeline(OPENED, 'opened'), started(), ...(detail === undefined ? [] : [timeline(at(56), 'resolved', detail)])], row);
    const ways = [{ auto: true }, { auto: true, reason: 'detector-off' }, { by: 'Tan Wei Ming', note: null }, { by: 'Tan Wei Ming', reason: 'false-alarm' }];
    assert.deepEqual([ways.map((detail) => how(detail).closing), left(how(ways[0]))], [['quiet', 'detector-off', 'person', 'person'], [['disk', 'closed'], ['restart', 'closed']]]);
    for (const detail of [{ auto: true, reason: 'database-back' }, {}, null, undefined]) assert.deepEqual([how(detail).closing, how(detail).closedAt], ['not-known', at(56)], JSON.stringify(detail));
    for (const out of [how(undefined, {}), how(undefined, { status: 'acknowledged' })]) assert.deepEqual([out.closing, out.closedAt, out.leftOut], ['open', null, []]);
    assert.equal(how(undefined, { status: undefined }).closing, 'not-known');
});

test('steps from before the incident opened again are only counted, under their own opening', () => {
    const first = [timeline(OPENED, 'opened'), started(), answered(33, 'backup', 'yes'), timeline(at(56), 'resolved', { auto: true })];
    const facts = (out) => [out.used, out.opening, out.closing, out.closedAt, out.leads, out.others];
    assert.deepEqual([summary(first).reopened, summary([...first, timeline(at(70), 'reopened')]).reopened], [false, true]);
    for (const before of [first, first.slice(0, 3)]) assert.deepEqual(facts(summary([null, ...before, timeline(at(70), 'reopened')])), [false, at(70), 'open', null, [], { [OPENED]: 2 }], 'also when the closing was not saved');
    // the row says open, but the event of the reopening could not be saved: which opening this is, is not known
    assert.deepEqual(facts(summary(first)), [false, null, 'open', null, [], { [OPENED]: 2 }]);
    // the row was read just before the incident opened again
    assert.deepEqual(facts(summary([...first, timeline(at(70), 'reopened')], CLOSED)), [false, at(70), 'not-known', null, [], { [OPENED]: 2 }]);
    assert.deepEqual(facts(summary(first, CLOSED)).slice(0, 4), [true, OPENED, 'quiet', at(56)]);
    // closed once more after its last event, so a reopening was not saved: the worst answer in the row belongs to that one
    for (const events of [first, [...first, timeline(at(90), 'resolved', { auto: true })]]) assert.deepEqual(facts(summary(events, { ...CLOSED, resolved_at: iso(at(90)) })), [false, null, 'not-known', null, [], { [OPENED]: 2 }]);
    // the events could not be read, or only the closing was saved: the opening in the row may be the one before
    const [closing, none] = [[null, ...first.slice(-1)], { start: null, end: null, endEvent: null }];
    for (const [row, events] of [[INCIDENT, null], [INCIDENT, 'none'], [null, []], [INCIDENT, closing]]) assert.deepEqual(rules.openingOf(row, events), none);
    assert.deepEqual(rules.openingOf(INCIDENT, []), { ...none, start: OPENED }, 'never opened again');
    assert.deepEqual(rules.openingOf({ ...INCIDENT, ...CLOSED }, closing), { ...none, start: OPENED, end: at(56) });
});

test('no summary without the events, and nothing made up when nobody worked through the checks', () => {
    for (const events of [null, undefined, 'none']) assert.equal(summary(events), null);
    assert.equal(rules.summaryOf({ incident: null, events: [], busy: false }), null);
    const out = summary([]);
    assert.deepEqual([out.used, out.opening, out.last, out.asked, out.confirmed, out.notKnown.map((check) => check.reason)], [false, OPENED, null, null, { seen: [], archives: [] }, Array(6).fill('not-asked')]);
    const newer = summary([timeline(OPENED, 'opened'), guideEvent(31, 'start', { v: 2, checks: pressed() })]);
    assert.deepEqual([newer.used, newer.unread, newer.clear], [false, 1, []], 'saved by newer rules');
    for (const evidence of [{ ...EVIDENCE, metric: 'memory' }, null]) {
        const without = summary([], { evidence });
        assert.deepEqual([without.worst, without.usual, without.slowInRow], [null, null, null]);
    }
});

test('who pressed, closed or wrote something never reaches the summary', () => {
    const person = { by: 'Tan Wei Ming', note: 'ask weiming@example.com' };
    const out = JSON.stringify(summary([
        timeline(OPENED, 'opened', person), guideEvent(31, 'start', { asked: ASKED, checks: pressed(), reading: reading(31, 1240), ...person }), timeline(at(33), 'acknowledged', person),
        timeline(at(56), 'resolved', person)
    ], { ...CLOSED, resolved_by: person.by, acknowledged_by: person.by, resolve_note: person.note }));
    assert.ok(out.includes('"closing":"person"') && out.includes('"used":true'));
    for (const text of ['Wei Ming', 'example.com']) assert.ok(!out.includes(text), text);
});

test('a step with as many facts as the rules keep is still a small one', () => {
    const size = (event) => Buffer.byteLength(JSON.stringify(event.detail));
    const archives = Array.from({ length: 9 }, (_, i) => run(at(9 + i), at(21 + i), { restarted: null }));
    const jobs = Array.from({ length: 9 }, (_, i) => row(at(9 + i), 'DATA_EXPORT_PHOTOS_BY_CHECKLIST_AND_DATE'));
    const all = servers({ admin: lines(4120, (i) => (i === 15 ? { queued: { main: 3 }, loopMaxMs: 1800 } : {})), kiosk: lines(4200, (i) => (i === 12 ? { lost: true } : {})) });
    const first = size(started(12345.6, { archive: archive(archives), exports: exported(jobs), servers: all, pc: pc(EACH_MINUTE.map((s) => ({ ...s, cpu: 91.25, memory: 88.75 }))) }));
    const again = size(rechecked(46, 12345.6, { checks: [archive(archives)], result: resultOf(reading(31, 1240), reading(46, 14, { rounds: 'stopped' })), archive: { code: 'order-not-known', at: at(46) }, waits: waits() }));
    assert.ok(first > 1000 && first < 2048 && again < 2048, `${first} and ${again} bytes`);
});

// Runs last, because it looks at what every test before it got back.
test('CODES holds every code that a rule returns, and no code that none returns', () => {
    const sorted = (lists) => Object.fromEntries(Object.entries(lists).map(([list, codes]) => [list, [...codes].sort()]).sort());
    assert.deepEqual(sorted(returned), sorted(rules.CODES));
});
// <Jun Kai end>
