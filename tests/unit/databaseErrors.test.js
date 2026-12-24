// Owner: Role 3, Jun Kai.
// Unit tests for the error of a failed database question (backend/core/dbErrors.js): the log and the answers get its code, its
// message and its statement, but never a value of it, such as the name of a visitor. With the real mysql2 driver, the real
// db.js and the real routes on a MySQL in memory. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const util = require('util');
const { EventEmitter } = require('events');
const { create, request, settle } = require('./helpers/kioskRoutes');
const { memoryMysql } = require('./helpers/memoryMysql');

const said = []; // all the servers print: they write to the terminal through console only, and leave debug lines out (log.js)
for (const name of ['log', 'warn', 'error']) console[name] = (...parts) => { said.push(util.format(...parts)); };
console.debug = () => {};

const SQL = 'INSERT INTO people (name, email, pledge) VALUES (?, ?, ?)';
const VALUES = ['Siti Nurhaliza', 'siti@example.com', 'I pledge to cycle to school'];
const fault = { at: /^INSERT INTO people/, error: null }; // the statement that fails, and what MySQL says to it
const kiosk = create({ mysql: memoryMysql((sql) => {
    if (fault.at.test(sql.trim())) return fault.error;
    if (/COUNT\(/.test(sql)) return [{ n: 3, count: 0 }];
    if (/FROM questions WHERE is_active/.test(sql)) return [{ id: 2, question_type: 'text' }];
    return /^\s*(SELECT|SHOW)/i.test(sql) ? [] : null;
}) });
const db = require('../../backend/core/db');
const { isDuplicateEmail } = require('../../backend/core/accountEmail');
const { keepValuesOut } = require('../../backend/core/dbErrors');
kiosk.app.use('/api/admin', require('../../backend/features/admin/routes'));
test.after(async () => { await settle(); kiosk.remove(); });

const failed = (ask) => new Promise((resolve) => ask((error) => resolve(error)));

test('the error of a failed question holds the statement without its values, whichever way it was asked', async () => {
    const message = "Data too long for column 'pledge' at row 1";
    fault.error = { code: 1406, message };
    const ways = {
        'db.get': (done) => db.get(SQL, VALUES, done),
        'db.all': (done) => db.all(SQL, VALUES, done),
        'db.run': (done) => db.run(SQL, VALUES, done),
        'db.query': (done) => db.query(SQL, VALUES, done),
        'the pool, with an object': (done) => db.pool.query({ sql: SQL, values: VALUES }, done),
        'the pool, without a callback': (done) => db.pool.query(SQL, VALUES).on('error', done),
        'a promise of the pool': (done) => db.pool.promise().query(SQL, VALUES).catch(done),
        'a side pool': (done) => db.sidePool('test', 1).query(SQL, VALUES, done),
        'a promise of a side pool': (done) => db.sidePool('test', 1).promise().query(SQL, VALUES).catch(done),
        'a transaction': (done) => db.withTransaction((tx, finish) => tx.run(SQL, VALUES, finish), done),
        'a connection taken by hand': (done) => db.pool.getConnection((none, connection) => connection.query(SQL, VALUES, (error) => { connection.release(); done(error); }))
    };
    for (const [way, ask] of Object.entries(ways)) {
        const error = await failed(ask);
        for (const text of [util.format('Error saving feedback:', error), JSON.stringify(error)]) {
            for (const value of VALUES) assert.ok(!text.includes(value), `${way}: ${text}`);
        }
        assert.deepEqual([error.code, error.errno, error.message, error.sqlMessage, error.sql], ['ER_DATA_TOO_LONG', 1406, message, message, SQL], way);
    }
});

test('a value that MySQL quotes in a message is taken out, and the names in it stay', async () => {
    const taken = (value, key = 'admin_users.username') => `Duplicate entry '${value}' for key '${key}'`;
    const wrong = (value) => `Incorrect string value: '${value}' for column 'pledge' at row 1`;
    const near = (value) => `You have an error in your SQL syntax; check the manual for the right syntax to use near '${value}' at line 3`;
    for (const [errno, message, left] of [
        [1062, taken('Siti Nurhaliza'), taken('?')],
        [1062, taken("O'Siti $& Nurhaliza"), taken('?')],
        [1062, taken("Siti' for key 'uq_admin_users_email"), taken('?')], // a name that looks like the end of the message
        [1062, taken('siti@example.com', 'admin_users.uq_admin_users_email'), taken('?', 'admin_users.uq_admin_users_email')],
        [1062, "Duplicate entry 'O'Siti Nurhal...", "Duplicate entry '?'"], // cut off, so the end is missing
        [1366, wrong('\\xF0\\x9F\\x98\\x80 Siti'), wrong('?')],
        [1064, near("'Siti Nurhaliza',\n'I pledge to cycle')"), near('?')],
        [1292, "Truncated incorrect DOUBLE value: 'Siti'", "Truncated incorrect DOUBLE value: '?'"],
        [9999, "Something new about 'Siti' and 'Nurhaliza'", "Something new about '?'"], // a number the driver does not know
        // nothing but names in these: what is missing, too small or not allowed
        [1146, "Table 'kiosk.tree_leaves' doesn't exist"],
        [1054, "Unknown column 'pledge' in 'field list'"],
        [1060, "Duplicate column name 'pledge'"],
        [1048, "Column 'pledge' cannot be null"],
        [1364, "Field 'pledge' doesn't have a default value"],
        [1264, "Out of range value for column 'rating' at row 1"],
        [1265, "Data truncated for column 'status' at row 1"],
        [1114, "The table 'feedback' is full"],
        [1142, "INSERT command denied to user 'kiosk'@'localhost' for table 'feedback'"],
        [1213, 'Deadlock found when trying to get lock; try restarting transaction']
    ]) {
        const wanted = left || message;
        fault.error = { code: errno, message };
        for (const ask of [(done) => db.run(SQL, VALUES, done), (done) => db.pool.promise().query(SQL, VALUES).catch(done), (done) => db.pool.execute('INSERT INTO people VALUES (1)', done)]) {
            const error = await failed(ask);
            assert.deepEqual([error.errno, error.message, error.sqlMessage], [errno, wanted, wanted]);
            assert.ok(error.stack.startsWith(`Error: ${wanted}\n    at `), error.stack);
            assert.doesNotMatch(util.inspect(error), /Siti|Nurhaliza/);
            // an account form tells a taken email from a taken username by the name of the key
            if (errno === 1062) assert.equal(isDuplicateEmail(error), wanted.endsWith("uq_admin_users_email'"), message);
        }
    }
});

test('a stack that was read before is cleaned too, an error nobody waits for is not hidden, and a lost connection keeps its error', () => {
    const connection = { query: (sql, values, onResult) => Object.assign(new EventEmitter(), { onResult }), execute() {} };
    keepValuesOut(connection);
    const answer = (key) => Object.assign(new Error(`Duplicate entry 'Siti' for key '${key}'`), { code: 'ER_DUP_ENTRY', sql: "INSERT INTO people VALUES ('Siti')" });

    const read = answer('people.a$&b');
    assert.match(read.stack, /Siti/); // from here on the stack no longer follows the message
    connection.query(SQL, VALUES, () => {}).onResult(read);
    assert.ok(read.stack.startsWith("Error: Duplicate entry '?' for key 'people.a$&b'"), read.stack);
    assert.doesNotMatch(util.inspect(read), /Siti/);

    const unheard = answer('people.name');
    assert.throws(() => connection.query(SQL, VALUES).emit('error', unheard), (thrown) => thrown === unheard);
    assert.deepEqual([unheard.message, unheard.sql], ["Duplicate entry '?' for key 'people.name'", SQL]);

    const lost = Object.assign(new Error("Can't read from the 'closed' connection"), { code: 'ECONNRESET' });
    connection.query(SQL, VALUES, () => {}).onResult(lost);
    assert.deepEqual({ message: lost.message, ...lost }, { message: "Can't read from the 'closed' connection", code: 'ECONNRESET' });
});

test('a save that fails prints nothing of the visitor and answers nothing of it', async () => {
    const [preset] = kiosk.config.contentSettings.pledgePresets;
    const userData = { name: 'Siti Nurhaliza', email: 'nurhaliza@example.com', pledge: preset.text, pledgeTopic: preset.topic, answers: { 2: 'Nurhaliza liked the wall' }, photoId: 'Siti_Nurhaliza_1.png' };
    const report = { type: 'lost', item: 'the bottle of Nurhaliza', location: 'Nurhaliza sat at the wall', contact: 'nurhaliza@example.com', details: 'Nurhaliza will come back' };
    const session = { user: { id: 1, username: 'admin7', role: 'system_admin' }, ownUploads: ['photos/Siti_Nurhaliza_1.png'] };
    for (const [at, line, method, url, body] of [
        [/^INSERT INTO users/, 'Error creating user:', 'POST', '/api/feedback/submit-feedback', { userData, device: 'desktop', theme: 'nature' }],
        [/^INSERT INTO feedback \(/, 'Error saving feedback:', 'POST', '/api/feedback/submit-feedback', { userData, device: 'desktop', theme: 'nature' }],
        [/^INSERT INTO feedback_answers/, 'Error in submit-feedback:', 'POST', '/api/feedback/submit-feedback', { userData, device: 'desktop', theme: 'nature' }],
        [/^INSERT INTO lost_found_reports/, 'Error saving Lost & Found report:', 'POST', '/api/feedback/lost-found', report],
        [/^INSERT INTO vip_management/, 'Error adding VIP:', 'POST', '/api/admin/vips', { name: 'Siti Nurhaliza' }],
        [/^UPDATE feedback SET comment/, 'Error updating feedback:', 'PUT', '/api/admin/feedback/5', { comment: 'Nurhaliza liked the wall', admin_notes: 'Call Nurhaliza' }]
    ]) {
        Object.assign(fault, { at, error: { code: 1366, message: "Incorrect string value: 'Siti Nurhaliza' for column 'name' at row 1" } });
        said.length = 0;
        const answer = await request(kiosk, method, url, { body: structuredClone(body), session: structuredClone(session) });
        await settle();
        const printed = said.join('\n');
        assert.ok(answer.status >= 400, `${line} ${answer.text}`);
        // the error is still there for whoever looks for the reason: its code, its message and its statement
        for (const part of [line, "code: 'ER_TRUNCATED_WRONG_VALUE_FOR_FIELD'", "Incorrect string value: '?' for column 'name' at row 1", 'sql: ']) assert.ok(printed.includes(part), `${part}\n${printed}`);
        for (const text of [printed, answer.text]) {
            assert.doesNotMatch(text, /nurhaliza/i, line);
            assert.ok(!text.includes(preset.text), line);
        }
    }
});
// <Jun Kai end>
