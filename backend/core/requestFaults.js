// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// An error in a callback of the database ends the request it belongs to, not the whole admin server. Express answers an
// error of a route with a 500 when the route throws it, but it never sees one that is thrown in a callback. Such an error
// ended the server for everybody, for example after one value of the wrong kind in one request.
// Nothing is hidden: the error is printed like every other error of the server, so it is in the log and the anomaly
// detection (backend/features/aiops) makes an incident of it, "New error" for a kind it does not know or a burst.
// Only requests that pass watch() are caught, the ones of the admin page (server.js), until the last byte of their answer is out.
// One that had an error here, or whose browser left before the answer, stays caught. The rest ends the server as before and
// startAll.js starts it again: the sign off of a visitor, because the next ones wait for its end
// (features/feedback/submissionQueue.js), and work that nobody waits for. A timer that broke off would stay off without a
// word, and only a restart brings it back.
const { AsyncLocalStorage } = require('async_hooks');

const requests = new AsyncLocalStorage(); // { req, res, answered, failed } of the request that is handled now
const SORRY = 'Something went wrong on the server, so this was not finished. Reload the page to see what was saved.';

// answered: the route gave its whole answer. The session module sends the last byte of it a moment later (rolling in server.js)
function watch(req, res, next) {
    const request = { req, res, answered: false, failed: false }, { end } = res;
    res.end = function (...args) { request.answered = true; return end.apply(this, args); };
    return requests.run(request, next);
}
const current = () => requests.getStore();
// `throw undefined` is an error too, but for the end of a transaction nothing means "save it"
const asError = (thrown) => thrown || new Error('an error that says nothing');

// the route as it is written, because an address can hold the name of a VIP. Short, because the title of the incident is cut
const tell = ({ req }, error) => console.error(`❌ ${req.method} ${req.baseUrl}${req.route ? req.route.path : ''} failed:`, error);

function fail(request, error) {
    const { res } = request;
    // another callback of a request that has its 500 already: it can only find that out
    if (request.failed && error?.code === 'ERR_HTTP_HEADERS_SENT') return;
    request.failed = true;
    tell(request, error);
    if (request.answered) return; // it still arrives as a whole
    if (!res.headersSent) res.status(500).json({ success: false, error: SORRY });
    else res.destroy(); // half a file is a broken download, not one that never ends
}

// The callback as the database has to call it. It runs for the request that asked, because a connection of the pool calls
// back for the request that opened it. request: read when the question was asked, nothing for background work.
// onError: what a transaction does with the error (db.js)
function guardFor(request, callback, onError = (error) => fail(request, error)) {
    return function (...args) {
        return requests.run(request, () => {
            if (!request || (request.res.writableEnded && !request.failed)) return callback.apply(this, args);
            try {
                const result = callback.apply(this, args);
                // only a real promise: a query of the driver has a then() too, and that one throws
                if (result instanceof Promise) result.catch((error) => onError(asError(error)));
            } catch (error) {
                onError(asError(error));
            }
        });
    };
}

const guard = (callback) => guardFor(current(), callback);

module.exports = { watch, current, guard, guardFor, tell, fail, asError, SORRY };
// <Jun Kai end>
