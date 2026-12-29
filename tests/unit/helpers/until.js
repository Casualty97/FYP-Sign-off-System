// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Waits until something has happened, and fails with its name when it never does.
//   await until(() => !runner.isBusy());
//   await until(() => lines.length > 2, { ms: 3000 });
// ms: how long it waits. step: what it does between two looks, 5 ms of real time when it is not given.
// A slow computer can stand still for some seconds in the middle of a wait, and the work that the test waits for stands
// still with it. So the time between two looks counts for a small part of the wait at most: it never gives up before it
// looked 300 times, wherever the computer stood still.
const { setTimeout: pause } = require('node:timers/promises'); // taken here: some tests put their own clock in place later

const LOOKS = 300;

async function until(came, { ms = 8000, step = () => pause(5) } = {}) {
    let waited = 0, looks = 1, last = process.hrtime.bigint();
    while (!await came()) {
        if (waited >= ms) throw new Error(`waited too long: ${came} (looked ${looks} times, limit ${ms} ms)`);
        await step();
        const now = process.hrtime.bigint();
        waited += Math.min(Number(now - last) / 1e6, ms / LOOKS);
        last = now;
        looks++;
    }
}

module.exports = { until, LOOKS };
// <Jun Kai end>
