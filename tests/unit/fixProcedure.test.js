// Owner: Role 3, Jun Kai.
// Unit tests for what the incident card says about a fix (backend/features/aiops/fixes.js): the tries left and the
// earliest next run by itself (fixLimits), and the "How this fix works" text (fixProcedure), whose numbers must follow
// the constants the code really runs on. Pure functions only, nothing is started. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fixes = require('../../backend/features/aiops/fixes');
const { START_GAP_MS } = require('../../backend/features/serverControl/control');
const { ROUNDS, GAP_MS } = require('../../backend/features/aiops/verifyFix');
const { REMIND_AFTER_MS } = require('../../backend/features/aiops/faultMail');

const MINUTE = 60 * 1000;
const T0 = Date.parse('2026-12-16T02:00:00Z');
const at = (min) => new Date(T0 + min * MINUTE).toISOString();
const open = (over = {}) => ({ id: 7, fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', status: 'open', opened_at: at(0), ...over });
const start = (min, detail = {}) => ({ type: 'fix', at: at(min), detail: { fix: 'start-kiosk', ...detail } });
const auto = { mode: 'auto', automation: 'on', gapMs: START_GAP_MS };

test('triesOf counts only real starts by itself since the incident last opened', () => {
    const events = [
        start(1, { automatic: true }), // an earlier episode
        { type: 'reopened', at: at(20), detail: {} },
        start(21, { automatic: true, test: true }),
        start(22, { automatic: true, dryRun: true }),
        start(23, { by: 'admin' }),
        start(30, { automatic: true }),
        { type: 'fix-result', at: at(31), detail: { automatic: true } }
    ];
    const { newest, runs } = fixes.triesOf(events, Date.parse(at(20)));
    assert.equal(runs, 1);
    assert.equal(newest.at, at(30));
    assert.deepEqual(fixes.triesOf(null), { newest: null, runs: 0 });
});

test('fixLimits: tries left and the earliest next run for each mode', () => {
    // auto with no start yet: due at the next check, so no time to show
    assert.deepEqual(fixes.fixLimits(open(), [], auto), { max: fixes.MAX_AUTO_TRIES, used: 0, left: fixes.MAX_AUTO_TRIES, notBefore: null });
    // delayed: opened time plus the delay
    const delayed = fixes.fixLimits(open(), [], { ...auto, mode: 'delayed', delayMs: 5 * MINUTE });
    assert.equal(delayed.notBefore, at(5));
    // delayed after a reopen counts from the reopen
    assert.equal(fixes.fixLimits(open(), [], { ...auto, mode: 'delayed', delayMs: 5 * MINUTE, sinceMs: Date.parse(at(40)) }).notBefore, at(45));
    // after a start by itself: RETRY_MS later, one try used
    const afterAuto = fixes.fixLimits(open(), [start(6, { automatic: true })], auto);
    assert.equal(afterAuto.used, 1);
    assert.equal(afterAuto.left, fixes.MAX_AUTO_TRIES - 1);
    assert.equal(afterAuto.notBefore, at(6 + fixes.RETRY_MS / MINUTE));
    // after an approved start: the shared start gap, and no try used
    const afterApproval = fixes.fixLimits(open(), [start(6, { by: 'admin' })], auto);
    assert.equal(afterApproval.used, 0);
    assert.equal(afterApproval.notBefore, at(6 + START_GAP_MS / MINUTE));
});

test('fixLimits shows no next run when nothing can run by itself', () => {
    const used = [start(1, { automatic: true }), start(12, { automatic: true })];
    const none = (incident, events, opts) => fixes.fixLimits(incident, events, opts).notBefore;
    assert.equal(fixes.fixLimits(open(), used, auto).left, 0);
    assert.equal(none(open(), used, auto), null);
    assert.equal(none(open({ status: 'acknowledged' }), [start(1, { automatic: true })], auto), null);
    assert.equal(none(open({ status: 'resolved' }), [start(1, { automatic: true })], auto), null);
    assert.equal(none(open({ detector: 'test' }), [start(1, { automatic: true })], auto), null);
    assert.equal(none(open(), [start(1, { automatic: true })], { ...auto, automation: 'dry-run' }), null);
    assert.equal(none(open(), [start(1, { automatic: true })], { ...auto, automation: 'off' }), null);
    assert.equal(none(open(), [start(1, { automatic: true })], { ...auto, mode: 'ask' }), null);
});

test('the procedure text carries the numbers the code runs on', () => {
    const n = { delayMinutes: 7, gapMinutes: START_GAP_MS / MINUTE, confirmMinutes: 15, rounds: ROUNDS, roundGapSeconds: GAP_MS / 1000, remindMinutes: REMIND_AFTER_MS / MINUTE };
    const p = fixes.fixProcedure('start-kiosk', n);
    assert.match(p.tries, new RegExp('at most ' + fixes.MAX_AUTO_TRIES + ' times'));
    assert.match(p.wait, new RegExp('At least ' + fixes.RETRY_MS / MINUTE + ' minutes'));
    assert.match(p.timeLimit, new RegExp('after ' + fixes.NO_ANSWER_MS / MINUTE + ' minutes'));
    assert.match(p.check, new RegExp(ROUNDS + ' times, ' + GAP_MS / 1000 + ' seconds apart'));
    assert.match(p.check, /within 15 minutes/);
    assert.match(p.givesUp, new RegExp('After ' + fixes.MAX_AUTO_TRIES + ' runs by itself'));
    assert.match(p.givesUp, new RegExp(REMIND_AFTER_MS / MINUTE + ' minutes later'));
    assert.ok(p.byItself.some((line) => line.includes('waits 7 minutes')));
    assert.ok(p.byItself.some((line) => line.includes('last ' + START_GAP_MS / MINUTE + ' minutes')));
    for (const key of ['runsOn', 'who', 'check', 'timeLimit', 'tries', 'wait', 'givesUp', 'undo']) assert.equal(typeof p[key], 'string', key);
    for (const key of ['byHand', 'byItself', 'steps']) assert.ok(Array.isArray(p[key]) && p[key].length > 0, key);
    assert.equal(fixes.fixProcedure('no-such-fix', n), null);
});

test('only the kiosk start can run by itself, and every fix has a procedure', () => {
    assert.deepEqual(Object.keys(fixes.FIXES), ['start-kiosk']);
    for (const [key, fix] of Object.entries(fixes.FIXES)) {
        const self = fix.modes.filter((m) => m === 'auto' || m === 'delayed');
        if (key !== 'start-kiosk') assert.deepEqual(self, [], key + ' must not run by itself');
        assert.ok(fixes.fixProcedure(key, {}), key + ' has no procedure');
    }
});
// <Jun Kai end>
