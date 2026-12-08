// Owner: Role 3, Jun Kai.
// Unit tests for the saved visitor path checks (backend/features/maintenance/checksLog.js): the row each run becomes
// and the 7 days the week count looks at. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { rowOf, weekFrom, WEEK_MS, lineFrom, blocksOf, BLOCK_MS, BLOCKS } = require('../../backend/features/maintenance/checksLog');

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

test('the Health checks lane is 56 blocks of 3 hours, starting on a 3 hour mark, and the last block holds now', () => {
    const now = Date.parse('2026-12-05T10:20:00.000Z');
    const from = lineFrom(now);
    assert.equal(BLOCKS, 56);
    assert.equal(BLOCK_MS, 3 * 60 * 60 * 1000);
    assert.equal(new Date(from).toISOString(), '2026-11-28T12:00:00.000Z');
    assert.ok(now >= from + (BLOCKS - 1) * BLOCK_MS && now < from + BLOCKS * BLOCK_MS);
    // exactly on a mark, now starts a new block
    assert.equal(new Date(lineFrom(Date.parse('2026-12-05T12:00:00.000Z'))).toISOString(), '2026-11-28T15:00:00.000Z');
});

test('each block shows its worst check, a block with no check stays empty, and blocks outside the 7 days are left out', () => {
    const from = lineFrom(Date.parse('2026-12-05T10:20:00.000Z'));
    const blocks = blocksOf([{ b: 0, w: 0 }, { b: 1, w: 1 }, { b: 3, w: 2 }, { b: 55, w: '0' }, { b: 56, w: 2 }, { b: -1, w: 2 }], from);
    assert.equal(blocks.length, 56);
    assert.equal(blocks.slice(0, 4), 'ow-d');
    assert.equal(blocks[55], 'o');
    assert.equal(blocks.slice(4, 55), '-'.repeat(51));
    assert.equal(blocksOf([], from), '-'.repeat(56));
    assert.equal(blocksOf(null, from), '-'.repeat(56));
});
// <Jun Kai end>
