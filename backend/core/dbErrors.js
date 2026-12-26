// Owner: Role 3, Jun Kai.
// The MySQL error codes that mean the database is not answering at all (not running, still starting, being stopped, the
// connection dropped), as opposed to answering with an error. db.js waits for these at a start, and the anomaly
// detection counts a failed check with one of them as a database outage (aiops/outage.js).
// <Jun Kai start>
const NOT_ANSWERING = ['ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNRESET', 'PROTOCOL_CONNECTION_LOST',
    'ER_SERVER_SHUTDOWN'];

// The same faults, and the others that go away without anybody changing a setting: MySQL takes no more connections for now
// or is short of memory, or the network of this PC is not up yet or has no IPv6 (the first address of "localhost").
// A server that starts waits as long as it gets one of these (db.js).
const COMES_BACK = [...NOT_ANSWERING, 'ER_CON_COUNT_ERROR', 'ER_TOO_MANY_USER_CONNECTIONS', 'ER_USER_LIMIT_REACHED', 'ECONNABORTED', 'EPIPE', 'ENETDOWN',
    'ER_OUT_OF_RESOURCES', 'ER_CANT_CREATE_THREAD', 'ER_SERVER_OFFLINE_MODE', 'EADDRNOTAVAIL', 'ENOBUFS', 'EMFILE'];
const comesBack = (error) => !!error && COMES_BACK.includes(error.code);

// The words of a database error. A refused connection to "localhost" tries IPv6 and IPv4, and Node joins the two
// failures into one error with an empty message, so the first inner message is used, then the code.
function errorText(error) {
    if (!error) return '';
    if (error.message) return String(error.message);
    const inner = Array.isArray(error.errors) ? error.errors.find((e) => e && e.message) : null;
    return inner ? String(inner.message) : String(error.code || '');
}

// The second reason the read guard (readGuard.js) ends a statement of a round of the monitoring: the database answered
// a question on a connection of its own, and only this statement still waits, for a locked table or a free connection.
// Such an error has held: true and none of the codes above, because the database is not down.
const isHeld = (error) => !!error && error.held === true;

// The driver puts the whole statement with its values into the error of a failed question (error.sql), and MySQL quotes a
// value in some of its messages. Most of the code prints such an error as it is, so the name, the pledge and the answers
// of a visitor stood in the log. db.js gives every new connection to keepValuesOut, so no error brings a value along: the
// statement stays as the code wrote it, with a ? for each value, and so does the message, with '?' for the quoted part.

// messages that quote only names of tables, columns and settings: they show what is missing or too small
const NAMES_ONLY = ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR', 'ER_DUP_FIELDNAME', 'ER_BAD_NULL_ERROR', 'ER_NO_DEFAULT_FOR_FIELD',
    'ER_DATA_TOO_LONG', 'ER_WARN_DATA_OUT_OF_RANGE', 'WARN_DATA_TRUNCATED', 'ER_RECORD_FILE_FULL', 'ER_TABLEACCESS_DENIED_ERROR'];
// Any other message loses everything from the first quote on, because a value can hold quotes itself. Only these ends of
// a message stay: MySQL writes them after the value
const QUOTED_VALUE = /'[^]*?(?=(?: for key '[^']*'| for column '[^']*' at row \d+| at line \d+)?$)/;

function withoutValues(error, written) {
    if (!error || !('sql' in error)) return; // not an answer of MySQL, for example a lost connection
    error.sql = written;
    if (NAMES_ONLY.includes(error.code)) return;
    const { message } = error;
    error.message = error.sqlMessage = message.replace(QUOTED_VALUE, "'?'");
    error.stack = error.stack.replace(message, () => error.message);
}

const { errorMonitor } = require('events'); // hears an error without counting as somebody who handles it

function keepValuesOut(connection) {
    for (const ask of ['query', 'execute']) {
        const send = connection[ask];
        connection[ask] = (question, ...rest) => {
            const written = question?.sql ?? question; // read first: the driver writes the values into the same object
            const command = send.call(connection, question, ...rest);
            const { onResult } = command;
            if (onResult) command.onResult = (error, ...answer) => { withoutValues(error, written); onResult(error, ...answer); };
            else command.on(errorMonitor, (error) => withoutValues(error, written));
            return command;
        };
    }
}

module.exports = { NOT_ANSWERING, comesBack, errorText, isHeld, keepValuesOut };
// <Jun Kai end>
