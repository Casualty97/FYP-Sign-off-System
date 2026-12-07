const assert = require('node:assert/strict');
const test = require('node:test');
const { enqueueFeedbackSubmission } = require('../../backend/features/feedback/submissionQueue');

test('simultaneous feedback saves run in FIFO order and continue after a failed save', async () => {
    const started = [];
    const finished = [];
    let releaseFirst;
    const firstCanFinish = new Promise(resolve => { releaseFirst = resolve; });

    const submissions = Array.from({ length: 30 }, (_, index) =>
        enqueueFeedbackSubmission(async () => {
            started.push(index);
            if (index === 0) await firstCanFinish;
            if (index === 1) throw new Error('Database save failed');
            finished.push(index);
            return index;
        })
    );
    const resultsPromise = Promise.allSettled(submissions);

    await Promise.resolve();
    assert.deepEqual(started, [0]);
    assert.deepEqual(finished, []);
    releaseFirst();

    const results = await resultsPromise;
    assert.deepEqual(started, Array.from({ length: 30 }, (_, index) => index));
    assert.deepEqual(finished, started.filter(index => index !== 1));
    assert.equal(results[1].status, 'rejected');
    assert.equal(results[29].value, 29);
});
