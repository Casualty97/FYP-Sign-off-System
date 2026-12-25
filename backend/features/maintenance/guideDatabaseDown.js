// Owner: Role 3, Jun Kai.
// What to do first while the database does not answer, for the panel "Database not reachable" of the Maintenance page
// (localView.js). The step by step help of guide.js saves its steps in the database, so it cannot run then. This file
// gives one next step from what can be read without the database: how the last question to it failed, what Windows says
// about the MySQL service that was proven to be the kiosk's (health/mysqlService.js), how long the PC has been on and how
// much room its drive has. It starts, stops and saves nothing. The answers are codes, and the page has the words
// (maintenanceLocal.js). What could not be read is named, and never counts as "stopped" or "fine".
// The unit tests are in tests/unit/guideDatabaseDown.test.js.
// <Jun Kai start>
const os = require('os');
const { execFile } = require('child_process');
const { createOneRead } = require('./oneRead');

const READ_MS = 2500; // for all the reads together. The page waits 8 s for the whole answer
const JUST_ON_MS = 10 * 60 * 1000; // after a power cut MySQL can need minutes to start (core/db.js waits 5 for it)
const BOOTING_MS = 3 * 60 * 1000; // so soon after the PC came on, a service that is stopped may still be waiting its turn
const NO_ROOM_BYTES = 500 * 1024 * 1024;

// Every code needs words on the page (maintenanceLocal.js).
const CODES = ['other-pc', 'other-mysql', 'login', 'missing', 'connections', 'error', 'stopping', 'no-room', 'starting', 'start-service', 'look-service', 'running', 'no-answer', 'not-proven', 'other'];
const LOGIN = ['ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_NOT_SUPPORTED_AUTH_MODE', 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR', 'ER_MUST_CHANGE_PASSWORD', 'ER_ACCOUNT_HAS_BEEN_LOCKED', 'ER_HOST_NOT_PRIVILEGED'];
const FULL = ['ER_CON_COUNT_ERROR', 'ER_TOO_MANY_USER_CONNECTIONS', 'ER_USER_LIMIT_REACHED'];
const CUT = ['PROTOCOL_CONNECTION_LOST', 'ECONNRESET']; // a connection opened and ended again
const LATE = ['no-answer-in-time', 'ETIMEDOUT', ...CUT];
const amount = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

// reason: the reason of localView.ping(). mysql: mysqlService.current(). state: 'running', 'stopped', 'starting',
// 'stopping', or null when Windows did not say. upMs: how long the PC has been on. freeBytes: room on the kiosk's drive.
// Gives { code, service, state, upMs, freeBytes, lowRoom, unread }: service is the name as Windows shows it, only for one
// that is proven. unread: what could not be read, 'service' or 'room'
function stepFor({ reason, mysql, state = null, upMs = null, freeBytes = null }) {
    const kind = mysql && typeof mysql === 'object' ? mysql.kind : null, proven = kind === 'service';
    const now = proven ? state : null; // the state of a service that may belong to another program says nothing here
    const [up, free] = [amount(upMs), amount(freeBytes)];
    const answered = typeof reason === 'string' && reason.startsWith('ER_'); // a MySQL runs there
    const refused = reason === 'ECONNREFUSED', lowRoom = free !== null && free < NO_ROOM_BYTES;
    const here = kind !== 'elsewhere';
    let code = 'other';
    if (now === 'stopping' || reason === 'ER_SERVER_SHUTDOWN') code = 'stopping';
    // the kiosk's own service is stopped and something still takes the connection: that is another program
    else if ((answered || CUT.includes(reason)) && now === 'stopped') code = 'other-mysql';
    else if (LOGIN.includes(reason)) code = 'login';
    else if (reason === 'ER_BAD_DB_ERROR') code = 'missing';
    else if (FULL.includes(reason)) code = 'connections';
    else if (answered) code = 'error';
    else if (!here) code = 'other-pc';
    // Windows says it of the kiosk's own service, and that counts. Through the network address of this PC a closed port
    // gives no answer in time instead of a refusal, so the kind of failure is not asked for
    else if (now === 'stopped') code = up !== null && up < BOOTING_MS ? 'starting' : 'start-service';
    // MySQL stops, or does not start, when its drive is full. Which drive that is, is not known, so the words say so
    else if (lowRoom) code = 'no-room';
    else if (now === 'starting' || (refused && up !== null && up < JUST_ON_MS)) code = 'starting';
    else if (now === 'running' && refused) code = 'running';
    else if (LATE.includes(reason)) code = 'no-answer';
    else if (refused) code = proven ? 'look-service' : 'not-proven';
    const unread = !here ? [] : [...(proven && !now ? ['service'] : []), ...(free === null && !answered ? ['room'] : [])];
    return { code, service: proven ? { name: mysql.name, display: mysql.display } : null, state: now, upMs: up, freeBytes: free, lowRoom, unread };
}

// "STATE : 4 RUNNING": the word behind the number is the same in every language of Windows
const STATES = { 1: 'stopped', 2: 'starting', 3: 'stopping', 4: 'running' };
function stateIn(text) {
    const found = /:\s*([1-7])\s+(STOPPED|START_PENDING|STOP_PENDING|RUNNING)\b/.exec(String(text || ''));
    return found ? STATES[found[1]] || null : null;
}
const NAME = /^[A-Za-z0-9 _.$-]{1,80}$/;
// asks Windows for the state of one service, which needs no rights and changes nothing. null when it did not say
const askWindows = (name, waitMs) => new Promise((resolve) => {
    if (process.platform !== 'win32' || !NAME.test(String(name))) return resolve(null);
    return execFile('sc.exe', ['query', name], { windowsHide: true, timeout: waitMs, maxBuffer: 64 * 1024 }, (error, stdout) => resolve(error ? null : stateIn(stdout)));
});

// given can replace every reader and the time limit (the unit tests)
function createDatabaseDown(given = {}) {
    const d = {
        readMs: READ_MS, mysql: () => require('../health/mysqlService').current(), hint: (mysql) => require('../health/mysqlService').hint(mysql), state: askWindows, upMs: () => os.uptime() * 1000,
        free: async () => { const s = await require('fs').promises.statfs(require('../../core/paths').ROOT); return s.bavail * s.bsize; },
        ...given
    };
    const oneRead = createOneRead({ waitMs: d.readMs });
    const part = (kind, read) => oneRead(kind, async () => read());
    // db: the answer of localView.ping(). null while the database answers. Never throws, and never takes longer than READ_MS
    async function forPing(db) {
        if (!db || db.answers !== false) return null;
        let mysql = null, upMs = null;
        try { mysql = d.mysql(); } catch { mysql = null; }
        try { upMs = d.upMs(); } catch { upMs = null; }
        const local = Boolean(mysql) && mysql.kind !== 'elsewhere';
        const [state, freeBytes] = await Promise.all([
            local && mysql.kind === 'service' ? part(`service ${mysql.name}`, () => d.state(mysql.name, d.readMs)) : null,
            local ? part('room', () => d.free()) : null
        ]);
        const step = stepFor({ reason: db.reason, mysql, state, upMs, freeBytes });
        // without a proven service the words of the System Health card are used: they name what is known, and nothing to start
        let hint = null;
        if (['not-proven', 'other-pc'].includes(step.code)) { try { hint = d.hint(mysql || undefined); } catch { hint = null; } }
        return { ...step, hint };
    }
    return { forPing };
}

module.exports = { ...createDatabaseDown(), createDatabaseDown, stepFor, stateIn, CODES, NO_ROOM_BYTES, JUST_ON_MS, BOOTING_MS };
// <Jun Kai end>
