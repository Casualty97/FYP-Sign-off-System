// Owner: Role 3, Jun Kai.
// Unit tests for the part of the kiosk an error line belongs to (backend/features/aiops/errorParts.js). The refused login and the refused
// email are real: the mail library talks to a small mail server on 127.0.0.1, and nothing is ever sent. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('fs'), net = require('node:net'), os = require('os'), path = require('path');
const BACKEND = path.join(__dirname, '..', '..', 'backend'), read = (file) => fs.readFileSync(path.join(BACKEND, file), 'utf8'), { partOf, kindsOf, EMAIL_LINES } = require('../../backend/features/aiops/errorParts');
test('every line about sending an email is known by its beginning, and no other line about emails is', () => {
    // every error line of the backend that names an email, and all of the file that sends them, as they begin in the code
    const lines = fs.readdirSync(BACKEND, { recursive: true }).filter((file) => /\.js$/.test(file)).flatMap((file) => [...read(file).matchAll(/(?:console|log)\.error\(\s*(['"`])(.+?)\1/g)].map((found) => found[2].replace(/\$\{.*/, ''))
        .filter((text) => /mail/i.test(text) || /email.service\.js$/.test(file)));
    for (const start of EMAIL_LINES) assert.ok(lines.some((text) => text.replace(/^[^A-Za-z]+/, '').startsWith(start)), `"${start}" is not in the code any more`);
    const OTHER = ['❌ Error encrypting email:', '❌ Error decrypting email:', 'Could not add the admin_users.email column:', '🚫 Non-admin user attempted to decrypt email:', '❌ Error fetching encrypted email:', '⚠️ Email appears to be plain text, not encrypted',
        '❌ Email decryption failed:', '❌ Failed to decrypt email of feedback ', '❌ Failed to decrypt email for feedback ', '❌ Failed to decrypt email:', '❌ Email encryption failed:', '❌ Email status failed:', '❌ Email preview failed:', '❌ Failed to init email service:', '❌ Error checking file size:', '❌ Database connection not provided',
        '❌ Error updating email_sent flag:', '⚠️ Email flag update failed:', '❌ Error in sendEmailAndUpdateFlag:', 'No badge configuration found for user data:', 'Failed to read badge email templates:', '❌ An email was not sent again, because the first try could not be read:'];
    assert.deepEqual([...new Set(lines.filter((message) => partOf({ message }) !== 'email'))].sort(), OTHER.sort(), 'a new line about emails has to be put into one of the two lists');
});
test('a code names its part, and a connection that failed names none unless the database driver says so', () => {
    const codes = (file, lists) => read(file).match(lists).join().match(/ER_[A-Z_]+/g), part = (code, more) => partOf({ message: '❌ Error saving a visit: Error: words', code, ...more });
    const PARTS = { database: [...codes('features/maintenance/guideDatabaseDown.js', /^const (?:LOGIN|FULL) = .*$/gm), 'ER_SERVER_SHUTDOWN', 'ER_LOCK_WAIT_TIMEOUT', 'ER_QUERY_TIMEOUT', 'PROTOCOL_CONNECTION_LOST', 'PROTOCOL_SEQUENCE_TIMEOUT'], room: ['ENOSPC', 'ER_DISK_FULL', 'ER_RECORD_FILE_FULL'],
        update: ['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'], null: ['ER_DATA_TOO_LONG', 'ER_DUP_ENTRY', 'EAUTH', 'ENOENT', undefined] };
    for (const [name, list] of Object.entries(PARTS)) for (const code of list) assert.deepEqual([String(part(code)), part('ER_DUP_ENTRY', { fatal: true })], [name, null], code);
    for (const code of codes('features/aiops/errorParts.js', /^const (?:ROOM|DATABASE)[^;]*/gm)) assert.ok(require(path.join(BACKEND, '../node_modules/mysql2/lib/constants/errors.js'))[code], `${code} is one of MySQL`);
    for (const code of ['ECONNREFUSED', 'ETIMEDOUT', 'ECONNRESET']) assert.deepEqual([part(code), part(code, { fatal: true }), partOf({ message: '❌ Thank-you email failed: words', code })], [null, 'database', 'email'], code);
    const LINES = [['Error details: words', 'room', 'ENOSPC'], ['Error details: words', 'email', 'ER_NO_SUCH_TABLE'], ['⚠️ Email flag update failed: words', 'update', 'ER_BAD_FIELD_ERROR'], ['❌ ER_NO_SUCH_TABLE: words', 'update'], ['Error: ENOSPC: no space left', 'room'], ['Saving failed: ER_NO_SUCH_TABLE: words', null],
        ['Error fetching users: Failed to send email: words', null], ['', null], [/❌ Error connecting to MySQL database \(/.exec(read('core/db.js'))[0], 'database']];
    const own = ['does not answer', 'did not answer within', 'has not yet answered'].map((text) => new RegExp(`The database ${text}`).exec(read('core/readGuard.js'))[0]).concat(/MySQL gave no answer within/.exec(read('core/answerLimit.js'))[0]);
    LINES.push([`Error: 10 ${/statements hang in MySQL, so/.exec(read('core/answerLimit.js'))[0]} nothing more was sent`, 'database']);
    for (const words of [/Connection lost: The server closed the connection/, /Can't add new command when connection is in closed state/]) LINES.push([`❌ Heartbeat insert failed: ${words.exec(read('../node_modules/mysql2/lib/base/connection.js'))[0]}`, 'database']); // only its text was printed
    for (const text of own) LINES.push([`❌ Error fetching users: Error: ${text}`, 'database', 'ETIMEDOUT'], [`❌ Error fetching users: "${text}"`, null, 'ETIMEDOUT'], [text, null]);
    for (const [message, name, code] of LINES) assert.equal(partOf({ message, code }), name, message);
});
async function refused(login) { // by a mail server that gives this answer to the login, and then refuses the email
    const SAYS = [[/^EHLO/, '250-test\r\n250 AUTH PLAIN'], [/^AUTH/, login], [/^(?:MAIL|RCPT)/, '250 OK'], [/^DATA/, '354 go'], [/(?:^|\r\n)\.\r\n$/, '552 5.3.4 Message size exceeds fixed limit']];
    const server = net.createServer((socket) => socket.on('error', () => {}).on('data', (data) => SAYS.filter(([said]) => said.test(data)).forEach(([, answer]) => socket.write(`${answer}\r\n`))).write('220 test\r\n'));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const transport = require('nodemailer').createTransport({ host: '127.0.0.1', port: server.address().port, ignoreTLS: true, socketTimeout: 5000, auth: { user: 'made-up-login', pass: 'made-up-word' } });
    try { return await transport.sendMail({ from: 'a@kiosk.test', to: 'mary@visitor.test', text: 'words' }).then(assert.fail, (error) => error); } finally { transport.close(); server.close(); }
}
test('a refused login, a refused email and a database that is not there keep their code in the log, and nothing else of the error', async (t) => {
    const errors = [await refused('535 5.7.8 Username and Password not accepted'), await refused('235 2.7.0 Accepted'), await new Promise((resolve) => require('mysql2').createConnection({ host: '127.0.0.1', port: 1 }).on('error', resolve))];
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'error-parts-')), printed = t.mock.method(console, 'error', () => {}), capture = require('../../backend/core/log').captureEvents('server', { dir });
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const LINES = [['Error details:', errors[0]], ['Error details:', errors[1]], ['❌ Error fetching users:', errors[2]], ['❌ The email could not be sent again:', 'ENOENT'], ['Thank-you email failed:', errors[1].message], ['No admin:', 'MARY'], ['Made up:', { code: 'lower', responseCode: 99, fatal: 1 }]];
    try { LINES.forEach((args) => console.error(...args)); } finally { capture.stop(); }
    assert.deepEqual(printed.mock.calls.map((call) => call.arguments), LINES, 'what the terminal shows stays as it is');
    const kept = fs.readFileSync(capture.file, 'utf8').trim().split('\n').map((line) => JSON.parse(line)), reader = require('../../backend/features/aiops/logReader').createLogReader([capture.file]); reader.load();
    for (const events of [kept, reader.events(1)]) assert.deepEqual(events.map(({ at, process, level, message, ...rest }) => (at && process && level && message ? rest : null)), [{ code: 'EAUTH', responseCode: 535 }, { code: 'EMESSAGE', responseCode: 552 }, { code: 'ECONNREFUSED', fatal: true }, { code: 'ENOENT' }, {}, {}, {}]);
    assert.deepEqual(kindsOf(kept).map((kind) => [kind.part, kind.code]), [['email', 'EAUTH 535'], ['email', 'EMESSAGE 552'], ['database', 'ECONNREFUSED'], ['email', 'ENOENT'], ['email', null], [null, null], [null, null]]);
});
test('lines are counted by their text without its values and by their part, and an incident keeps five kinds', () => {
    const now = Date.parse('2026-12-28T04:00:00Z'), event = (ago, message, code, more) => ({ at: new Date(now - ago * 1000).toISOString(), level: 'error', message, code, ...more });
    const lost = (ago, fatal) => event(ago, `Saving ${ago} failed: Error: read ECONNRESET\n    at place${ago}`, 'ECONNRESET', { fatal }), line = 'Saving # failed: Error: read ECONNRESET';
    const events = [lost(1), lost(12), lost(4), lost(5), lost(3, true), lost(2, true), event(5, 'Error details: a'), event(6, 'Error details: a', 'EMESSAGE', { responseCode: 552 }), event(9, 'Error details: a', 'EAUTH'), ...['b', 'c', 'd'].map((text) => event(8, text))];
    const kinds = kindsOf(events), [burst] = require('../../backend/features/aiops/detectors').detectLogs({ events, now, sensitivity: 3, known: [], historyHours: 1 }).anomalies;
    assert.deepEqual([kinds.length, ...kinds.slice(0, 3)], [6, { line, count: 4, part: null, at: now - 1000, code: 'ECONNRESET' }, { line: 'Error details: a', count: 3, part: 'email', at: now - 5000, code: 'EMESSAGE 552' }, { line, count: 2, part: 'database', at: now - 2000, code: 'ECONNRESET' }]);
    assert.deepEqual([burst.title, burst.explanation.split('Most common: ')[1], burst.evidence.top], ['12 server errors in 5 minutes', `"${line}" (6), "Error details: a" (3).`, kinds.slice(0, 5).map((kind) => ({ template: kind.line, count: kind.count, part: kind.part }))], 'the sentence names two texts, whatever their part');
});
// <Jun Kai end>
