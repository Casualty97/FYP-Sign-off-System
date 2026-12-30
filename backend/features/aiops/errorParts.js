// Owner: Role 3, Jun Kai.
// Which part of the kiosk an error line of the log belongs to. The beginning of the line and the code of its error decide, or the words of the error right behind that beginning, never a word somewhere in the line, because a line can quote anything. null: no part that the kiosk knows. Tests: tests/unit/errorParts.test.js.
// <Jun Kai start>
const { NOT_ANSWERING } = require('../../core/dbErrors');
// How the lines about sending begin. The note that an email went out and a stored address that cannot be read are something else
const EMAIL_LINES = ['Failed to send email:', 'Error details:', 'Email transporter not initialized', 'Invalid email address:', 'Email service test failed:', 'Error sending Lost & Found alert email:', 'Error sending an admin account email:', 'Error sending badge email:', 'Thank-you email failed:', 'Thank-you email exception:', 'Error sending email:', 'Error testing email:', 'The email could not be sent again:', 'Password reset email to account'];
const ROOM = ['ENOSPC', 'ER_DISK_FULL', 'ER_DISK_FULL_NOWAIT', 'ER_RECORD_FILE_FULL', 'EE_DISK_FULL'], UPDATE = ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'];
// The same in words, because the codes 1026 and 1030 of MySQL stand for many faults: only the number 28 is a full drive. Never behind a quote, which can hold the text of a visitor, or the answer of a mail server
const FULL = new RegExp(`^(?!.*: [45]\\d\\d[ -])(?:(?:[^"'\`\\n]|(?<=\\w)'(?=\\w))*(?:: |\\] |\\())?(?:(?:${ROOM.join('|')})\\b|no space left on device|There is not enough space on the disk|Got error 28\\b|The table '[^'\\n]*' is full|Create table/tablespace '[^'\\n]*' failed, as disk is full|(?:Error|Can't) [^:"\`\\n]*'[^'\\n]*' \\((?:OS )?errno:? 28\\b)`, 'i');
// MySQL refuses the login or has no connection left (as in maintenance/guideDatabaseDown.js), stops, or needs too long for a question
// CONNECTION stops every question, WAITS only one: the others can work all the time
const CONNECTION = ['ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_NOT_SUPPORTED_AUTH_MODE', 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR', 'ER_MUST_CHANGE_PASSWORD', 'ER_ACCOUNT_HAS_BEEN_LOCKED', 'ER_HOST_NOT_PRIVILEGED', 'ER_CON_COUNT_ERROR', 'ER_TOO_MANY_USER_CONNECTIONS', 'ER_USER_LIMIT_REACHED', 'ER_BAD_DB_ERROR', 'ER_HOST_IS_BLOCKED', 'ER_OUT_OF_RESOURCES', 'ER_CANT_CREATE_THREAD', 'ER_SERVER_SHUTDOWN', 'ER_SERVER_OFFLINE_MODE', 'ER_CLIENT_INTERACTION_TIMEOUT'],
    WAITS = ['ER_SESSION_WAS_KILLED', 'ER_QUERY_INTERRUPTED', 'ER_LOCK_WAIT_TIMEOUT', 'ER_QUERY_TIMEOUT', 'PROTOCOL_SEQUENCE_TIMEOUT'], DATABASE = [...CONNECTION, ...WAITS];
// Many places print only the words of an error of the database, not the error itself ("Q5: Table 'kiosk.feedback_answers' doesn't exist"). The words right behind the beginning of the line then stand for the code. Quotes in front of them can hold the text of a visitor, and a number the answer of a mail server
const BEGINS = `^(?:(?:[^"'\`\\n]|(?<=\\w)'(?=\\w))*(?:: |\\] |\\())?`, WORDS = [["Table '[^'\\n]*' doesn't exist", 'ER_NO_SUCH_TABLE'], ["Unknown column '[^'\\n]*' in ", 'ER_BAD_FIELD_ERROR'], ['Too many connections$', 'ER_CON_COUNT_ERROR'], ["Access denied for user '", 'ER_ACCESS_DENIED_ERROR'], ["Unknown database '", 'ER_BAD_DB_ERROR'], ['Server shutdown in progress', 'ER_SERVER_SHUTDOWN'],
    ['Lock wait timeout exceeded', 'ER_LOCK_WAIT_TIMEOUT'], ['Query execution was interrupted, maximum statement execution time exceeded', 'ER_QUERY_TIMEOUT'], ['Query execution was interrupted', 'ER_QUERY_INTERRUPTED']].map(([words, code]) => [new RegExp(`${BEGINS}${words}`), code]), ALONE = new RegExp(`${BEGINS}((?:ER|PROTOCOL)_[A-Z_]+)(?:[ )]|$)`); // or the code stands there alone: "(ER_NO_SUCH_TABLE)"
const codeIn = (text) => (!/ER_|PROTOCOL_|exist|Unknown|connections|denied|shutdown|Lock wait|interrupted/.test(text) ? '' : WORDS.find(([words]) => words.test(text))?.[1] || ALONE.exec(text)?.[1] || '');
// The lines that only a question to the database can end with. So a lost connection in them, which has no words at all when "localhost" stands for two addresses, is the one to the database. In any other line only the port of the database tells that
const ASKS = /^(?:Heartbeat insert failed|Q\d+|Audit log failed|db\.run\(\) error|MySQL refuses the question|Email flag update failed|Error updating email_sent flag|Error (?:counting|deleting) audit logs|Failed to save cache entry to database|Could not (?:look up the tablet|remove tablet entry|count the sign offs|add the admin_users\.email column)|An email was not sent again, because the first try could not be read|Photos that belong to no sign off could not be counted|Playback history|Timeline readings|Tree: the |maintenance\] |Visitor archive |Auto archive |Deleted record counts: )/;
const LOST = new RegExp(`(?:: |\\()(?:(?:connect|read|write|getaddrinfo) )?(?:EPIPE|ECONNABORTED|${NOT_ANSWERING.join('|')})\\b`), ADDRESS = new RegExp(`${BEGINS}(?:E[A-Z]+ )?(?:connect|read|write) E[A-Z]+ \\S*:(\\d+)\\b`), portIn = (text) => (/ E[A-Z]+ \S*:\d/.test(text) ? ADDRESS.exec(text)?.[1] : null);
const lostDatabase = (event) => { const { text } = read(event), first = text.split(/[\r\n]/, 1)[0].trimEnd(); return portIn(first) === String(process.env.DB_PORT || 3306) || (ASKS.test(first) && (first.endsWith(':') || LOST.test(first))); };
// How the lines of a sign off that was not saved begin (feedback/routes.js), also of the test sign off. Another feature has the fourth one too, with a mark in front of it. One answer that is not saved (ANSWER) stops the whole sign off
const SIGN_OFF_LINES = ['❌ Error in submit-feedback:', 'Error fetching users:', 'Error creating user:', 'Error updating user:', 'Error saving feedback:'], ANSWER = /^❌ Q\d+: /;
// event: as core/log.js keeps it. An older line has no code of its own, but its text can begin with one ("ER_NO_SUCH_TABLE: ...")
const read = (event) => { const text = String(event.message || '').replace(/^[^A-Za-z]+/, ''); return { text, code: event.code || /^(?:Error: )?([A-Z][A-Z0-9_]{2,60}):/.exec(text)?.[1] || codeIn(text) }; };
// Whether a saved sign off shows that this error of the database is over: one of a sign off, or one that stops every question. A locked table of another feature stays locked
const ofSignOff = (event) => ANSWER.test(event.message) || SIGN_OFF_LINES.some((start) => String(event.message).startsWith(start)), endsWithSave = (event) => { const { text, code } = read(event); return ofSignOff(event) || !(WAITS.includes(code) || /(?:^|: )MySQL gave no answer/.test(text)); };
function partOf(event) {
    const { text, code } = read(event); if (ROOM.includes(code) || (/ENOSPC|full|space|28/i.test(text) && FULL.test(text))) return 'room'; // also while an email is sent: the full drive is the cause
    if (EMAIL_LINES.some((start) => text.startsWith(start))) return 'email'; if (UPDATE.includes(code)) return 'update';
    if (code === 'ETIMEDOUT' && /(?:^|: )(?:The database (?:does not answer|did not answer|has not yet answered)|MySQL gave no answer)/.test(text)) return 'database'; // the kiosk's own words for it (core/readGuard.js and answerLimit.js). The mail server and others have the same code
    if (/: (?:\d+ statements hang in MySQL, |Connection lost: The server closed the connection|Can't add new command when connection is in closed state)/.test(text)) return 'database';
    return code.startsWith('PROTOCOL_') || (event.fatal === true && !code.startsWith('ER_')) || DATABASE.includes(code) || text.startsWith('Error connecting to MySQL database') || lostDatabase(event) ? 'database' : null; // ECONNREFUSED and the like can come from the mail server, the kiosk server and the local AI too. Only the database driver calls a lost connection fatal
}
// The kinds of error lines, the biggest first: { line (cleaned), count, part, at (the newest one, ms), code (the newest one, "EMESSAGE 552", or null) }
function kindsOf(events) {
    const { templateOf } = require('./detectors'), seen = new Map(), kinds = new Map(); // here, because detectors.js uses this file too
    for (const event of [...events].sort((a, b) => (a.at > b.at) - (a.at < b.at))) {
        const text = String(event.message || '').trim(), first = text.split(/[\r\n]/, 1)[0], key = `${first.replace(/\d/g, '0')}\n${event.code} ${event.fatal} ${first.includes(' 28')} ${portIn(first)}`; // a flood has 50,000 lines: those that differ only in their digits are cleaned once, but the number 28 is a full drive, and a port says whose line it is
        if (!seen.has(key)) { const kind = { line: first === text && event.template !== undefined ? event.template : templateOf(first), count: 0, part: partOf(event), at: 0, code: null }, name = `${kind.part} ${kind.line}`; seen.set(key, kinds.get(name) || kinds.set(name, kind).get(name)); }
        const kind = Object.assign(seen.get(key), { at: new Date(event.at).getTime() }); kind.count++; if (event.code) kind.code = [event.code, event.responseCode].filter(Boolean).join(' ');
    }
    return [...kinds.values()].sort((a, b) => b.count - a.count);
}
module.exports = { partOf, kindsOf, lostDatabase, endsWithSave, ofSignOff, EMAIL_LINES, SIGN_OFF_LINES };
// <Jun Kai end>
