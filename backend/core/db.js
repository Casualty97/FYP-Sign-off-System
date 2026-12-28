// Owner: shared (lead: Role 3, Jun Kai). Previous team: Preti (11).
// ============================================================
// DB.JS - TABLE OF CONTENTS (CTRL+F SEARCHABLE)
// ============================================================
// 
// 1. DATABASE CONFIGURATION
//    const mysql = require('mysql2')      - MySQL database driver (DONE BY PRETI)
//    const path = require('path')         - Path utility module (DONE BY PRETI)
//    const pool = mysql.createPool()      - MySQL connection pool configuration (DONE BY PRETI)
//
// 2. DATABASE CONNECTION TEST
//    pool.getConnection()                 - Test database connection on startup (DONE BY PRETI)
//
// 3. SQLITE-COMPATIBLE WRAPPER FUNCTIONS 
//    function get()                       - Execute query and return single row (SQLite db.get) (DONE BY PRETI)
//    function all()                       - Execute query and return all rows (SQLite db.all) (DONE BY PRETI)
//    function run()                       - Execute INSERT/UPDATE/DELETE (SQLite db.run) (DONE BY PRETI)
//
// 4. TRANSACTION FUNCTIONS
//    function withTransaction()           - Run several statements on one connection inside a real transaction
//
// 5. MODULE EXPORTS
//    module.exports                       - Export pool and SQLite-compatible functions (DONE BY PRETI)
//
// ============================================================

// =================== 1. DATABASE CONFIGURATION =================== 
const mysql = require('mysql2');
const path = require('path');

// Create MySQL connection pool with default credentials
// <Jun Kai start>
const POOL_OPTIONS = {
// <Jun Kai end>
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 3306, // <Jun Kai/> the kiosk's own MySQL (install.cmd) runs on another port
    user: process.env.DB_USER || 'kiosk_user',
    password: process.env.DB_PASSWORD || 'kiosk123',
    database: process.env.DB_NAME || 'dp_kiosk_db',
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    enableKeepAlive: true,
    keepAliveInitialDelay: 0,
    connectTimeout: 30000, // a cold start takes longer than the 10 s default
    timezone: 'Z' // matches the UTC session below, so JS Dates round-trip as the right instant
// <Jun Kai start>
};
// mysql2 3.26 only fetches MySQL's login key when allowed: allowed for a database on this PC only (dbHost.js)
const { isLocalDbHost } = require('./dbHost');
POOL_OPTIONS.allowPublicKeyRetrieval = isLocalDbHost(POOL_OPTIONS.host);
const pool = mysql.createPool(POOL_OPTIONS);
// the error of a failed question never brings the values along, such as the name of a visitor (dbErrors.js)
const { keepValuesOut } = require('./dbErrors');
pool.on('connection', keepValuesOut);
// <Jun Kai end>

// Every session runs in UTC. The queries convert with CONVERT_TZ(col, '+00:00', '+08:00'), which only
// gives Singapore time when the session is UTC; on the wall PC (SGT) the unpinned session was 8 h off.
pool.on('connection', (connection) => {
    connection.query("SET time_zone = '+00:00'");
});

// <Jun Kai start>
// A small pool of its own (same settings, UTC session) for short bookkeeping that must never queue behind the main
// pool: the kiosk save gate is asked while a delete transaction holds row locks that main-pool queries may wait on
const sidePools = new Map();
const newPoolListeners = [];
// more: pool options of this pool alone, for example a shorter connectTimeout for a quick "does it answer" question
function sidePool(name, connectionLimit = 2, more = {}) {
    if (!sidePools.has(name)) {
        const side = mysql.createPool({ ...POOL_OPTIONS, connectionLimit, ...more });
        side.on('connection', keepValuesOut);
        side.on('connection', (connection) => connection.query("SET time_zone = '+00:00'"));
        sidePools.set(name, side);
        for (const fn of newPoolListeners) {
            try { fn(name, side); } catch { /* a listener's fault never stops the pool being made */ }
        }
    }
    return sidePools.get(name);
}
// every pool this process has made so far, as [name, pool], for the readings in features/aiops/serverReadings.js
const pools = () => [['main', pool], ...sidePools.entries()];
// fn(name, pool) runs for each pool made from now on, right after it is made, so the readings miss none of its waits
const onNewPool = (fn) => { newPoolListeners.push(fn); };
// one more connection, outside every pool, for a question about the database itself. The caller limits its time
const connect = () => mysql.createConnection({ ...POOL_OPTIONS, connectTimeout: 0 });
// The guard that keeps a server from waiting for ever on a MySQL that hangs (readGuard.js), made at its first use. It
// only acts on what is marked for it: the GET requests that pass the middleware guardReads() hands back, which only
// the admin server uses, and the rounds of the monitoring, which run inside round(). late() gives the error of a
// round's statement that is still out, or null. answers() asks whether the database answers a question now.
let readGuard = null;
const guardReads = (options) => readGuard || (readGuard = require('./readGuard').createReadGuard({
    pool, connect, ...options
}));
const round = (fn) => guardReads().round(fn);
const late = () => guardReads().late();
const answers = () => guardReads().answers();
// <Jun Kai end>

// =================== 2. DATABASE CONNECTION TEST =================== 
// Test connection on startup
// <Jun Kai start>
// A MySQL that does not answer yet is waited for without an end: after a power cut or a wake up Windows can sign in long
// before MySQL runs, and a server that ended here stayed off when MySQL came. Nobody asks here how long it has been,
// because a PC that slept or a clock that was set would give a wrong answer. A fault that somebody has to repair, such as
// a wrong login, ends the server after 6 tries in a row. Those tries begin again when MySQL goes away in between: what it
// said before says nothing about the one that comes back.
const TRY_EVERY_MS = 5000;
const { comesBack, errorText } = require('./dbErrors');
let reached = false; // the database has taken a connection since this server started
let refusals = 0; // told so far. A MySQL that changes between the two kinds of fault for hours does not fill the log
function testConnection(waited = 0, refused = 0) {
    pool.getConnection((err, connection) => {
        if (!err) {
            reached = true;
            const minutes = Math.round(performance.now() / 60000);
            console.log('✅ Connected to MySQL database:', process.env.DB_NAME || 'dp_kiosk_db',
                ...(waited ? [`(it answered ${minutes ? `${minutes} min` : 'less than a minute'} after this server started)`] : []));
            connection.release();
            return;
        }
        if (comesBack(err)) {
            // the first tries, then one line about every minute. Only the first ones are errors: a long wait is one fault
            if (waited < 3) console.error('❌ Error connecting to MySQL database (MySQL is not answering yet, it is tried until it answers):', errorText(err));
            else if (waited % 12 === 11) console.log(`⏳ Still waiting for MySQL (${errorText(err)}). Please check that MySQL Server is running.`);
            // a script that has nothing else to do may end meanwhile, a server has its port open
            return setTimeout(testConnection, TRY_EVERY_MS, waited + 1, 0).unref();
        }
        if (refused === 5 || refusals++ < 5) console.error(`❌ Error connecting to MySQL database (attempt ${refused + 1}/6):`, errorText(err));
        if (refused < 5) return setTimeout(testConnection, TRY_EVERY_MS, waited, refused + 1);
        // <Jun Kai end>
        console.error('   Please check:');
        console.error('   1. MySQL Server is running');
        console.error('   2. Database "dp_kiosk_db" exists');
        console.error('   3. User "kiosk_user" has proper permissions');
        process.exit(1);
    });
}
testConnection();

// =================== 3. SQLITE-COMPATIBLE WRAPPER FUNCTIONS =================== 
const requestFaults = require('./requestFaults'); // <Jun Kai/> an error in a callback ends its request, not the admin server
// Execute query and return single row (mimics SQLite db.get)
function get(sql, params, callback) {
    // Handle missing callback
    if (typeof callback !== 'function') {
        console.error('⚠️ db.get() called without callback');
        return;
    }
    callback = requestFaults.guard(callback); // <Jun Kai/>
    
    pool.query(sql, params, (error, results) => {
        if (error) {
            return callback(error, null);
        }
        // Return first row or null
        callback(null, results[0] || null);
    });
}

// Execute query and return all rows (mimics SQLite db.all)
function all(sql, params, callback) {
    // Handle missing callback
    if (typeof callback !== 'function') {
        console.error('⚠️ db.all() called without callback');
        return;
    }
    callback = requestFaults.guard(callback); // <Jun Kai/>
    
    pool.query(sql, params, (error, results) => {
        if (error) {
            return callback(error, null);
        }
        // Results is already an array
        callback(null, results);
    });
}

// Execute INSERT/UPDATE/DELETE queries (mimics SQLite db.run)
function run(sql, params, callback) {
    // Handle missing callback
    if (typeof callback !== 'function') {
        // If no callback, just execute the query
        pool.query(sql, params, (error) => {
            if (error) {
                console.error('❌ db.run() error (no callback):', error.message);
            }
        });
        return;
    }
    callback = requestFaults.guard(callback); // <Jun Kai/>
    
    pool.query(sql, params, function(error, results) {
        if (error) {
            return callback.call({ lastID: null, changes: 0 }, error);
        }
        
        // Mimic SQLite's 'this' context
        const context = {
            lastID: results.insertId || null,
            changes: results.affectedRows || 0
        };
        
        callback.call(context, null);
    });
}

// =================== 4. TRANSACTION FUNCTIONS ===================
// Runs work(tx, finish) on ONE pooled connection inside a real transaction (the old pool-level
// START TRANSACTION / COMMIT went to random connections, so nothing was atomic).
// tx.run/get/all behave like db.run/get/all; finish(err, result) commits, or rolls back when err is set.
const traceContext = require('./traceContext'); // <Jun Kai/> a feedback submission's trace (backend/features/trace/submissionTrace.js)
const commitCheck = require('./commitCheck'); // <Jun Kai/> what became of a sign off whose COMMIT got no answer
const answerLimit = require('./answerLimit'); // <Jun Kai/> how long a sign off waits for MySQL
function withTransaction(work, done) {
    const trace = traceContext.current(); // <Jun Kai/> read here: a pooled connection calls back in the context of another request
    // <Jun Kai start>
    const request = requestFaults.current(); // read here too
    done = requestFaults.guard(done);
    let answerMs = answerLimit.LIMITS.answerMs;
    answerLimit.connectionOf(pool, answerMs, (connErr, connection) => {
        if (connErr) return done(connErr);
        const limited = (callback) => (answerMs ? answerLimit.closeAfter(connection, answerMs, callback) : callback);
        const giveBack = (error) => answerLimit.giveBack(connection, error);
        // returns nothing: a mysql2 query object handed back into a promise chain throws and stops the server. The ROLLBACK
        // always has a limit: when the connection is closed instead, MySQL takes the work back too
        const takeBack = (then) => {
            connection.rollback(answerLimit.closeAfter(connection, answerMs || answerLimit.LIMITS.otherCommitMs, (error) => { giveBack(error); then(); }));
        };
        // <Jun Kai end>
        let finished = false;
        const finish = (err, result) => {
            if (finished) return;
            finished = true;
            // <Jun Kai start>
            // only a sign off can be looked for afterwards, because only it hands back a feedbackId and a saveId
            const canLook = Boolean(result?.feedbackId && result.saveId);
            if (err) return takeBack(() => done(err));
            const sentAt = performance.now();
            const { commitMs, otherCommitMs } = answerLimit.LIMITS;
            connection.commit(answerLimit.closeAfter(connection, canLook ? commitMs : otherCommitMs, (commitErr) => {
                if (commitErr) {
                    // An error that MySQL sent (it has an sqlState) says that nothing was saved. When the connection broke
                    // before an answer came, the work may be saved or not
                    const noAnswer = commitErr.fatal || !commitErr.sqlState;
                    return takeBack(() => { if (noAnswer) findOut(commitErr, result, sentAt, canLook); else done(commitErr); });
                }
                // <Jun Kai end>
                connection.release();
                traceContext.note(trace, 'committed', result); // <Jun Kai/> result.feedbackId is the saved feedback's id
                done(null, result);
            })); // <Jun Kai/>
        };
        // <Jun Kai start>
        // A sign off is looked for. Found: it goes on as after any other commit, or ends as not saved. Otherwise the error says
        // commitUnknown, and its later is what follow() of commitCheck.js gives: the server goes on looking for the end. It is
        // not printed with the error
        const findOut = async (commitErr, result, sentAt, canLook) => {
            const answer = canLook ? await commitCheck.find(connect, result) : null;
            if (answer === 'saved') {
                traceContext.note(trace, 'committed', result);
                return done(null, result);
            }
            if (answer === null) {
                commitErr.commitUnknown = true;
                const later = canLook ? commitCheck.follow(connect, result) : null;
                Object.defineProperty(commitErr, 'later', { value: later });
                traceContext.note(trace, 'commit_unknown', later && { feedbackId: later.feedbackId, end: later.end, waitedMs: performance.now() - sentAt });
            }
            done(commitErr);
        };
        // <Jun Kai end>
        // <Jun Kai start> an error in a callback of a page's transaction takes the transaction back, so its connection is free
        // again. It is told here, because not every caller prints the error it gets. Only for tx and work: an error in a callback of
        // db.get() or of a second transaction ends the request, and the transaction it was asked in stays open. Nothing does that
        const own = (callback) => requestFaults.guardFor(request, callback, (thrown) => {
            if (finished) return requestFaults.fail(request, thrown);
            requestFaults.tell(request, thrown);
            finish(thrown);
        });
        // answerWithin(ms): from now on each statement has a limit too. A sign off sets it. Other work can wait long for a lock
        // or delete many rows, so it has none
        const tx = {
            answerWithin: (ms) => { answerMs = ms; },
            run: (sql, params, callback) => connection.query(sql, params, limited((error, results) => {
                if (error) return own(callback).call({ lastID: null, changes: 0 }, error);
                own(callback).call({ lastID: results.insertId || null, changes: results.affectedRows || 0 }, null);
            })),
            get: (sql, params, callback) => connection.query(sql, params, limited((error, results) => own(callback)(error, error ? null : (results[0] || null)))),
            all: (sql, params, callback) => connection.query(sql, params, limited((error, results) => own(callback)(error, error ? null : results)))
        };
        connection.beginTransaction(limited((txErr) => {
            if (txErr) { giveBack(txErr); return done(txErr); }
            answerMs = 0;
            try { own(work)(tx, finish); } catch (thrown) { finish(requestFaults.asError(thrown)); }
        }));
        // <Jun Kai end>
    });
}

// =================== 5. MODULE EXPORTS =================== 
// Export both the pool and SQLite-compatible functions
module.exports = {
    pool,           // Raw MySQL pool for advanced usage
    get,            // SQLite-compatible get()
    all,            // SQLite-compatible all()
    run,            // SQLite-compatible run()
    // <Jun Kai/> the callback is the last value, with or without params
    query: (...args) => pool.query(...args.map((arg) => (typeof arg === 'function' ? requestFaults.guard(arg) : arg))),

    withTransaction,
    // <Jun Kai start>
    sidePool,
    pools,
    onNewPool,
    reached: () => reached,
    guardReads,
    round,
    late,
    answers,
    // the same questions as all() and get(), with the limit of a sign off (answerLimit.js)
    allInTime: (sql, params, callback) => answerLimit.ask(pool, sql, params, answerLimit.LIMITS.answerMs, requestFaults.guard(callback)),
    getInTime: (sql, params, callback) => answerLimit.ask(pool, sql, params, answerLimit.LIMITS.answerMs, requestFaults.guard((error, rows) => callback(error, error ? null : (rows[0] || null))))
    // <Jun Kai end>
};
