// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Keeps the address a sign off came from until its email is sent, so that the limit on visitor emails
// (backend/features/email/visitorLimit.js) can count them for each device. The email goes out after the answer, from code
// that has no request any more. Built like traceContext.js, but on its own: a trace can be switched off and is saved in the
// database, and an address is neither.
const { AsyncLocalStorage } = require('async_hooks');

const storage = new AsyncLocalStorage();
const SUBMIT_PATH = /^\/submit-feedback\/?$/i;

// the address of the connection, never one from a header. IPv4 written the IPv6 way is the same device
const plain = (address) => String(address || '').replace(/%.*$/, '').replace(/^::ffff:(?=\d+\.)/i, '');

// Mounted on /api/feedback by both servers, after the body parsers
function watch(req, res, next) {
    if (req.method !== 'POST' || !SUBMIT_PATH.test(req.path)) return next();
    const kept = { address: plain(req.socket.remoteAddress) };
    // The route starts the email right after its answer. After that the address is dropped: a pooled database connection
    // can call back in this context much later, for the email of somebody else. The answer is also made when the visitor
    // has left in the meantime, so leaving early does not hide the address.
    const end = res.end;
    res.end = function (...args) {
        setImmediate(() => setImmediate(() => { kept.address = null; }));
        return end.apply(this, args);
    };
    return storage.run(kept, next);
}

// The address behind the email that is being sent now, or null when no sign off is behind it. Each sign off sends one
// email, so an address is given out once. To be read before any wait.
function take() {
    const kept = storage.getStore();
    if (!kept) return null;
    const { address } = kept;
    kept.address = null;
    return address || null;
}

module.exports = { watch, take, plain };
// <Jun Kai end>
