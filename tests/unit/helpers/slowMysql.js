// Owner: Role 3, Jun Kai.
// A MySQL for the unit tests that answers as slowly as a test says, with the real driver on both sides. It has no
// tables: a test says what a statement gives. It listens on this PC only, on a port that is free.
// <Jun Kai start>
const mysql = require('mysql2');

// roundTripMs: how long connecting, and each statement, takes. hang: 'connect' never answers a new connection,
// 'questions' never answers a SELECT, 'all' never answers a statement. answer(sql) gives [rows, columns] or an error
// { code, sqlState, message }. Counts connections (made, open) and keeps the statements that arrived
async function slowMysql({ roundTripMs = 0, hang = null, answer = () => [[], ['id']] } = {}) {
    const s = { roundTripMs, hang, answer, made: 0, open: 0, statements: [] };
    const sockets = new Set();
    const server = mysql.createServer();
    // each answer ends one command, and the next one is counted from 0 again
    const later = (connection, run) => setTimeout(() => { try { run(); connection.sequenceId = 0; } catch { /* the other side has gone */ } }, s.roundTripMs);
    server.on('connection', (connection) => {
        s.made += 1;
        s.open += 1;
        sockets.add(connection.stream);
        connection.on('error', () => {});
        connection.stream.on('close', () => { s.open -= 1; sockets.delete(connection.stream); });
        connection.stream.on('end', () => connection.stream.destroy());
        if (s.hang === 'connect') return;
        connection.serverHandshake({
            protocolVersion: 10, serverVersion: 'slow 8.4', connectionId: s.made, statusFlags: 2, characterSet: 45, capabilityFlags: 0xffffff & ~2048 & ~32,
            authCallback: (params, done) => later(connection, () => done(null))
        });
        const asked = (sql) => {
            s.statements.push(sql);
            const select = sql.startsWith('SELECT');
            if (s.hang === 'all' || (s.hang === 'questions' && select)) return;
            later(connection, () => {
                if (!select) return connection.writeOk();
                const out = s.answer(sql);
                if (!Array.isArray(out)) return connection.writeError(out);
                connection.writeTextResult(out[0], out[1].map((name) => ({ catalog: 'def', schema: '', table: '', orgTable: '', name, orgName: name, characterSet: 45, columnLength: 255, columnType: 253, flags: 0, decimals: 0 })));
            });
        };
        connection.on('query', asked);
        connection.on('stmt_prepare', asked); // the driver hands a SET over under this name
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    s.port = server._server.address().port;
    s.kill = () => sockets.forEach((socket) => socket.destroy());
    s.close = () => new Promise((resolve) => { s.kill(); server.close(resolve); });
    s.selects = () => s.statements.filter((sql) => sql.startsWith('SELECT')).length;
    return s;
}

module.exports = { slowMysql };
// <Jun Kai end>
