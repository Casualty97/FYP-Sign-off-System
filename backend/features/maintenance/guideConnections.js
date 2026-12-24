// Owner: Role 3, Jun Kai.
// The database connections of the step by step help for a "Database slow" incident: at most 5, in a small pool of their
// own. On a slow database it takes as long to connect, and again to set the time zone of a connection, as it takes to
// answer a question. A read that has to do all three is three times as slow as one on a connection that is open. So
// prepare() opens READY of them when an admin looks at the box of an open incident, and they stay open for KEEP_MS after
// the last look or press. Nothing is opened or asked while nobody has such a box open.
// Nothing piles up here on a database that is slow: with 5 connections in use a question is refused at once, no question
// is asked a second time by itself, and MySQL ends a question that nobody waits for any more. The unit tests are in
// tests/unit/guideConnections.test.js, against a small MySQL of their own that answers as slowly as they say.
// <Jun Kai start>
const { performance } = require('perf_hooks');

const SETUP_MS = 5000; // to connect and to set the time zone
const QUESTION_MS = 3000; // for one question, from the moment it is sent on a connection that is ready
const LEAST_MS = 1000; // with less time than this left a question is not sent: its connection would be lost for nothing
const READY = 3; // the archives, the audit rows and the PC samples are asked for at the same time
const KEEP_MS = 5 * 60 * 1000;
const RETRY_MS = 60 * 1000; // after a connection that failed, looking at the box opens none for this long
// With no place free a question is refused at once. It must not wait for one, because serverReadings.js would count that
// as a request that had to wait for a connection, which is what the check of the servers looks for
const POOL = ['guide-records', 5, { connectTimeout: SETUP_MS, keepAliveInitialDelay: 10000, waitForConnections: false }];

// given can replace the pool, the clock and every limit (the unit tests)
function createConnections(given) {
    const d = {
        setupMs: SETUP_MS, questionMs: QUESTION_MS, leastMs: LEAST_MS, keepMs: KEEP_MS, retryMs: RETRY_MS, steady: () => performance.now(),
        // loaded on first use, so the unit tests run without a database
        pool: () => require('../../core/db').sidePool(...POOL), ...given
    };
    const open = new Set();
    const waiting = []; // the questions that wait for a connection that prepare() is making
    let pool = null;
    let busy = 0; // how many of the open ones are in use
    let making = 0;
    let coming = 0; // how many of those prepare() is making
    let notBefore = -Infinity;
    let closing = null;

    // destroy() alone only says goodbye and waits for the other side, which a MySQL that hangs never answers
    function throwAway(connection) {
        open.delete(connection);
        connection.destroy();
        connection.stream.destroy();
    }
    function giveBack(connection) {
        busy -= 1;
        connection.release();
    }

    // They are kept from now on for keepMs. By then no question is out: each one is over long before
    function keep() {
        clearTimeout(closing);
        closing = setTimeout(() => open.forEach(throwAway), d.keepMs);
        closing.unref();
    }

    // A connection that is free, or a new one. It goes back with giveBack(). early: prepare() asks, not a question
    function take(done, early = false) {
        keep();
        if (!pool) {
            pool = d.pool();
            pool.on('connection', (connection) => {
                open.add(connection);
                for (const sign of ['end', 'error']) connection.on(sign, () => open.delete(connection));
            });
        }
        const free = open.size > busy;
        // a press can come right after the box was opened. Its questions take the connections that are on their way: new
        // ones beside them would be more than the pool may have, and a question would be refused
        if (!free && !early && waiting.length < coming) return waiting.push(done);
        const made = free ? 0 : 1;
        busy += 1 - made;
        making += made;
        if (early) coming += made;
        const came = (error, connection) => {
            making -= made;
            if (early) coming -= made;
            busy += made - (error ? 1 : 0);
            if (error) notBefore = d.steady() + d.retryMs;
            done(error, connection);
        };
        // also when the driver throws: a question must never wait for a connection that nobody makes
        try { pool.getConnection(came); } catch (error) { came(error); }
    }
    // one that prepare() asked for goes to the question that waits longest. An error does only when no other one is coming
    function arrived(error, connection) {
        const next = (connection || waiting.length > coming) && waiting.shift();
        if (next) next(error, connection);
        else if (connection) giveBack(connection);
    }

    // Opens the connections that a press needs, without a question. Never waits and never throws
    function prepare() {
        keep();
        if (open.size + making >= READY || d.steady() < notBefore) return;
        try {
            // the ones that are free come back at once, and the rest is new
            for (let i = READY - busy - making; i > 0; i--) take(arrived, true);
        } catch (error) {
            console.debug(`[maintenance] guide: no connection could be prepared: ${error.code || error.message}`);
        }
    }

    // The rows of one SELECT, or an error. endsAt: the time on the steady clock by which it is over in any case
    const query = (sql, params, endsAt = Infinity) => new Promise((resolve, reject) => {
        const tooLate = () => Object.assign(new Error('No answer in time'), { code: 'GUIDE_TOO_LATE' });
        const enough = () => endsAt - d.steady() >= d.leastMs;
        if (!enough()) return reject(tooLate());
        let mine = null;
        let over = false;
        let timer = null;
        const end = (error, rows) => {
            if (over) return;
            over = true;
            clearTimeout(timer);
            // an error with a state came from MySQL itself, so its connection still works. After any other one an answer
            // could still be on its way, and it would pass for the answer of the next question
            if (mine && error && !error.sqlState) {
                busy -= 1;
                throwAway(mine);
            } else if (mine) giveBack(mine);
            if (error) reject(error);
            else resolve(rows);
        };
        // the read ends here also when the driver never says a word
        timer = setTimeout(() => end(tooLate()), Math.min(d.setupMs + d.questionMs, endsAt - d.steady()));
        take((error, connection) => {
            if (error) return end(error);
            // it came too late for this question, and is ready for the next press
            if (over || !enough()) { giveBack(connection); return end(tooLate()); }
            mine = connection;
            // the driver counts timeout from the moment it sends the question, so not while the time zone is still being set
            connection.query({ sql: `SELECT /*+ MAX_EXECUTION_TIME(${d.questionMs}) */${sql.slice('SELECT'.length)}`, values: params, timeout: d.questionMs }, end);
        });
    });
    return { query, prepare };
}

module.exports = { ...createConnections(), createConnections, SETUP_MS, QUESTION_MS, READY, POOL };
// <Jun Kai end>
