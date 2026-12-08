// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Carries the trace of the feedback submission being handled (backend/features/trace/submissionTrace.js) through the
// awaits and callbacks of that request, so the save gate, the database transaction and the email can each add their
// step without being handed the trace.
const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();

// Read it once at the top of a function, before any callback: a pooled database connection can call back in the
// context of whichever request handed that connection over.
function current() {
    return storage.getStore() || null;
}

function runWith(trace, fn) {
    return storage.run(trace, fn);
}

// Adds a step to a trace and never throws, so a tracing problem can never stop a save or a reply.
function note(trace, step, detail) {
    if (!trace) return;
    try {
        trace.mark(step, detail);
    } catch (error) {
        // tracing only: the submission carries on
    }
}

module.exports = { current, runWith, note };
// <Jun Kai end>
