// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// A MySQL in memory for the tests that need the real mysql2 driver, with its own pools, connections and errors. Both sides
// are joined by two streams, so no port is opened and no real database can be reached.
// answer(sql, tell) says what a statement gets: { code, message } is an error, a list gives rows, 'silent' is no answer (it
// can still come with tell(answer)), anything else means "done". answer gets the number of the connection too, as MySQL's own.
const { AsyncResource } = require('async_hooks');
const { Duplex } = require('stream');
const mysql = require('mysql2');

const PREPARED = Buffer.from([12, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]); // "the statement is ready and takes no values"
const column = (name, value) => ({ catalog: 'def', schema: 's', table: 't', orgTable: 't', name, orgName: name, characterSet: 45, columnLength: 4000, columnType: typeof value === 'number' ? 3 : 253, flags: 0, decimals: 0 });

// What is written at one end comes out of the other a moment later, as on a real connection
function joinedStreams() {
    // and, as there, everything that arrives belongs to the request that opened the connection, not to the one that asked
    const arrive = AsyncResource.bind((end, bytes) => { end.bytesRead += bytes.length; end.push(bytes); });
    const end = () => new Duplex({ read() {}, write(bytes, encoding, done) { setImmediate(() => arrive(this.other, bytes)); done(); } });
    const [driver, database] = [end(), end()].map((stream) => Object.assign(stream, { bytesRead: 0 }));
    driver.other = database;
    database.other = driver;
    return [driver, database];
}

function memoryMysql(answer) {
    const server = mysql.createServer();
    let connections = 0;
    server.on('connection', (connection) => {
        const id = ++connections;
        let prepared = '';
        const send = (write) => {
            connection.sequenceId = 1; // an answer is the second packet of a question
            write();
            connection.sequenceId = 0;
        };
        const reply = (sql) => {
            const told = answer(sql, tell, id);
            if (told !== 'silent') tell(told);
        };
        const tell = (told) => send(() => {
            if (told && told.code) connection.writeError(told);
            else if (Array.isArray(told)) connection.writeTextResult(told, Object.entries(told[0] || { none: 0 }).map(([name, value]) => column(name, value)));
            else connection.writeOk({ affectedRows: 1, insertId: 41 });
        });
        connection.on('error', () => {});
        connection.on('query', reply);
        connection.on('stmt_prepare', (sql) => { prepared = sql; send(() => connection.write(PREPARED)); }); // a SET comes in here too
        connection.on('stmt_execute', () => reply(prepared));
        connection.serverHandshake({
            protocolVersion: 10, serverVersion: '8.4.0', connectionId: id, statusFlags: 2, characterSet: 45, capabilityFlags: 0xffffff,
            authCallback: (login, done) => { done(null); connection.sequenceId = 0; }
        });
    });
    const stream = () => {
        const [driver, database] = joinedStreams();
        server._handleConnection(database);
        return driver;
    };
    return { ...mysql, createPool: (options) => mysql.createPool({ ...options, stream }), createConnection: (options) => mysql.createConnection({ ...options, stream }) };
}

module.exports = { memoryMysql };
// <Jun Kai end>
