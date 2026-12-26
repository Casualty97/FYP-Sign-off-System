// Owner: Role 3, Jun Kai.
// Unit tests for the one-at-a-time kiosk start (backend/features/serverControl/control.js sharedStart): a second
// start while one is running gets that start's answer and never starts a second kiosk server. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const control = require('../../backend/features/serverControl/control');

// a fake start that answers only when the test says so
function fakeRun() {
    const runs = [];
    const run = (done) => runs.push(done);
    return { runs, run };
}

test('a second start while the first is still running does not start again and gets the same answer, marked as joined', () => {
    const f = fakeRun();
    const start = control.sharedStart(f.run);
    const answers = [];
    start((r) => answers.push(['button', r]));
    start((r) => answers.push(['policy', r]));
    start((r) => answers.push(['fix', r]));
    assert.equal(f.runs.length, 1, 'only one real start');
    assert.deepEqual(answers, [], 'nobody is answered before the start finishes');
    const result = { success: true, message: 'Server started successfully' };
    f.runs[0](result);
    const joined = { ...result, joined: true };
    assert.deepEqual(answers, [['button', result], ['policy', joined], ['fix', joined]]);
    assert.equal(answers[0][1], result, 'the one that began the start gets its answer as it is');
});

test('a start after the first one finished runs again', () => {
    const f = fakeRun();
    const start = control.sharedStart(f.run);
    const answers = [];
    start((r) => answers.push(r.n));
    f.runs[0]({ n: 1 });
    start((r) => answers.push(r.n));
    assert.equal(f.runs.length, 2);
    f.runs[1]({ n: 2 });
    assert.deepEqual(answers, [1, 2]);
});

test('a failed start lets the next start try again', () => {
    const f = fakeRun();
    const start = control.sharedStart(f.run);
    const answers = [];
    start((r) => answers.push(r.success));
    f.runs[0]({ success: false, error: 'did not become reachable' });
    start((r) => answers.push(r.success));
    assert.equal(f.runs.length, 2);
    f.runs[1]({ success: true });
    assert.deepEqual(answers, [false, true]);
});

test('the exported kiosk start is the shared one', () => {
    assert.equal(typeof control.startKiosk, 'function');
    assert.equal(control.startKiosk.length, 1);
    assert.equal(control.startKiosk.name, '', 'startKiosk is the wrapper made by sharedStart, not the raw start');
});

test('how long ago the last start attempt was does not change when the clock of the PC is set', (t) => {
    const MIN = 60 * 1000;
    let now = Date.parse('2026-12-26T09:00:00Z'), running = 7000.25;
    t.mock.method(Date, 'now', () => now);
    t.mock.method(performance, 'now', () => running);
    const minutesAgo = () => (now - control.lastStartAttempt()) / MIN;
    assert.equal(control.lastStartAttempt(), 0, 'none yet');
    control.noteStartAttempt(now - 2 * MIN);
    assert.equal(minutesAgo(), 2);
    now -= 8 * 60 * MIN;
    assert.equal(minutesAgo(), 2, 'set back: or the policies would start no kiosk server for 8 hours, or a second one at once');
    now += 16 * 60 * MIN;
    assert.equal(minutesAgo(), 2, 'set forward: the kiosk server that still starts gets no second one next to it');
    now += 4 * MIN; running += 4 * MIN;
    assert.equal(minutesAgo(), 6);
    control.noteStartAttempt();
    assert.equal(minutesAgo(), 0);
});
// <Jun Kai end>
