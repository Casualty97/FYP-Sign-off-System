// Owner: Role 3, Jun Kai.
// Unit tests for the saved visitor path checks (backend/features/maintenance/checksLog.js): the row each run becomes
// and the 7 days the week count looks at. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { rowOf, weekFrom, WEEK_MS } = require('../../backend/features/maintenance/checksLog');

test('a run becomes one row: its time, its result, how it started and each step with its result', () => {
    const run = {
        at: '2026-12-05T02:00:00.000Z', trigger: 'button', state: 'warn',
        steps: [{ key: 'start', state: 'ok' }, { key: 'db', state: 'ok' }, { key: 'questions', state: 'ok' }, { key: 'mail', state: 'warn' }]
    };
    const [at, state, trigger, steps] = rowOf(run);
    assert.equal(at.toISOString(), run.at);
    assert.equal(state, 'warn');
    assert.equal(trigger, 'button');
    assert.equal(steps, 'start:ok,db:ok,questions:ok,mail:warn');
});

test('a run with missing parts still gives a row that fits the table', () => {
    const [, state, trigger, steps] = rowOf({ at: '2026-12-05T02:00:00.000Z', steps: [{ key: 'x'.repeat(300), state: 'ok' }] });
    assert.equal(state, 'unknown');
    assert.equal(trigger, 'timer');
    assert.equal(steps.length, 255);
});

test('the week count looks at the past 7 days, the same days as the time line', () => {
    const now = Date.parse('2026-12-05T10:00:00.000Z');
    assert.equal(WEEK_MS, 7 * 24 * 60 * 60 * 1000);
    assert.equal(new Date(weekFrom(now)).toISOString(), '2026-11-28T10:00:00.000Z');
});
// <Jun Kai end>
