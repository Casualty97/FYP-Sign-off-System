// Valid submissions enter in arrival order. A failed save must release the next one.
let tail = Promise.resolve();

function enqueueFeedbackSubmission(save) {
    const result = tail.then(save);
    tail = result.catch(() => {});
    return result;
}

module.exports = { enqueueFeedbackSubmission };
