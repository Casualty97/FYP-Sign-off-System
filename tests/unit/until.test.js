// Owner: Role 3, Jun Kai.
// Unit tests for the wait that other tests use (helpers/until.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { until, LOOKS } = require('./helpers/until');

const step = () => new Promise(setImmediate);
// the whole process stands still, as on a computer that has no time for it
const standStill = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

test('a computer that stands still for longer than the limit does not end the wait, early or late in it', async () => {
    for (const at of [1, LOOKS - 50]) {
        let looks = 0;
        await until(() => { if (++looks === at) standStill(300); return looks === at + 40; }, { ms: 100, step });
        assert.equal(looks, at + 40);
    }
});

test('something that never happens ends the wait with its name', async () => {
    let looks = 0;
    const never = () => { looks++; return false; };
    await assert.rejects(until(never, { ms: 60, step }), (error) => error.message.startsWith(`waited too long: ${never} (looked ${looks} times`));
    assert.ok(looks > LOOKS, `${looks} looks`);
});

test('an answer that comes later counts, and a look that fails is told at once', async () => {
    let looks = 0;
    await until(async () => ++looks === 3);
    assert.equal(looks, 3);
    await assert.rejects(until(() => { throw new Error('the table is gone'); }), /^Error: the table is gone$/);
});
// <Jun Kai end>
