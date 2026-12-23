// Owner: Role 3, Jun Kai.
// The MySQL error codes that mean the database is not answering at all (not running, still starting, being stopped, the
// connection dropped), as opposed to answering with an error. db.js waits longer for these at a start, and the anomaly
// detection counts a failed check with one of them as a database outage (aiops/outage.js).
// <Jun Kai start>
const NOT_ANSWERING = ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'PROTOCOL_CONNECTION_LOST',
    'ER_SERVER_SHUTDOWN'];

// The words of a database error. A refused connection to "localhost" tries IPv6 and IPv4, and Node joins the two
// failures into one error with an empty message, so the first inner message is used, then the code.
function errorText(error) {
    if (!error) return '';
    if (error.message) return String(error.message);
    const inner = Array.isArray(error.errors) ? error.errors.find((e) => e && e.message) : null;
    return inner ? String(inner.message) : String(error.code || '');
}

module.exports = { NOT_ANSWERING, errorText };
// <Jun Kai end>
