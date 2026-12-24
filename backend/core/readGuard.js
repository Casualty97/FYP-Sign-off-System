// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Keeps the pages of the admin server from waiting for ever on a MySQL that hangs. When its process is frozen, Windows
// still takes connections for it, but no answer ever comes. A browser opens at most 6 connections to one address, so
// six GET requests that wait also hold back the ones that need no database, such as the view of the Maintenance page
// that is made for exactly this moment.
//
// A read of the main pool made for a GET request that has no answer after 5 s asks one question, SELECT 1 on a
// connection of its own: does the database answer at all?
//  - It does: the read waits on and asks again after another 5 s. So a slow report is never cut off, and a read of a
//    table that someone locked waits as it did before.
//  - Nothing within 3 s: the read ends with an error. Until anything comes from the database again, the reads of
//    pages are not sent at all and end with an error at once: the same one, or the one of the question when its
//    connection failed.
// The rounds of the monitoring (the anomaly check and the health round in features/aiops) run inside round(). Every
// statement they send to the main pool, a write too, is given up, so a round always ends and the next one starts on
// time. There are two reasons, and they are never mixed:
//  - silent: the question got no answer either. The database does not answer.
//  - held: the question was answered, but the statement still had no answer after 20 s. The database runs, and only
//    this statement waits, for a locked table or for a free connection of the pool. That is no outage.
// While a statement that was given up as held is still out, no other statement of a round is sent, and while a write
// that was given up is still out, no other write of a round.
// A round ends when its work ends: what is sent after that is no part of it and is never limited. A statement that was
// sent before is still given up.
// Everything else goes straight through: other requests, other background jobs, writes, transactions, and the side
// pools of db.js. db.js makes the guard. server.js switches it on for what the admin page asks.
const { AsyncLocalStorage } = require('async_hooks');
const { NOT_ANSWERING, errorText } = require('./dbErrors');

const WAIT_MS = 5000;  // a read waits this long before the question is asked, and again before the next one
const STEP_MS = 500;   // the question has 6 steps of half a second to connect and to be answered
const STEPS = 6;
const EVERY_MS = 3000; // while the database is silent: at most one question in this time, asked when a page reads
// a question that has been out this long makes room for a new one when a page reads: its connection can be dead
// without a word, when MySQL is on another PC that lost its power
const RENEW_MS = 10 * 60 * 1000;
// a statement of a round waits at most this many times, 20 s, so it ends before the shortest check interval (30 s)
const ROUND_WAITS = 4;

// Quoted text, quoted names and comments are taken out first, because words in them do nothing. A piece that is never
// closed goes up to the end of the text, so a long statement is looked through only once.
const NO_CODE = /'[^'\\]*(?:\\[^][^'\\]*)*'?|"[^"\\]*(?:\\[^][^"\\]*)*"?|`[^`]*`?|\/\*(?!!)[^]*?(?:\*\/|$)|(?:--(?=\s|$)|#).*/g;
const READS = /^[\s(]*(?:select|show|with)\b/i;
// a lock, a file, a variable, a change after WITH, a comment that MySQL runs, or a second statement
const DOES_MORE = /\b(?:into|update|delete|lock|for\s+share|get_lock|release_lock|release_all_locks)\b|:=|\/\*!|;\s*[^\s;]/i;

// true for a statement that only reads. When in doubt it is false, and the statement goes straight through
function isPlainRead(sql) {
    const text = typeof sql === 'string' ? sql : sql?.sql;
    if (typeof text !== 'string') return false;
    const code = text.replace(NO_CODE, ' ');
    return READS.test(code) && !DOES_MORE.test(code);
}

// The code is one the rest of the app already knows as "the database does not answer" (dbErrors.js). Older routes print the
// whole error, and its stack only names this file, so it is one line
const noAnswer = () => Object.assign(new Error('The database does not answer'), { code: 'ETIMEDOUT', stack: 'Error: The database does not answer' });
// For a round: waitedMs is how long its statement had no answer. The words hold no time that changes from check to
// check, because the anomaly detection logs each different error text once.
const notInTime = (waitedMs) => Object.assign(new Error(`The database did not answer within ${Math.round(waitedMs / 1000)} seconds`), { code: 'ETIMEDOUT', waitedMs });
const notYet = (waitedMs) => Object.assign(new Error('The database has not yet answered a statement of an earlier check'), { code: 'ETIMEDOUT', waitedMs });
// For a round, the reason held (dbErrors.js isHeld). It has no code, because the database is not down.
const heldBack = (seconds) => Object.assign(new Error(`The database answers, but a statement of the monitoring has waited ${seconds} seconds or longer for a locked table or a free connection, so this check did not finish`), { held: true });

// An error with a state was sent by the server itself, for example "too many connections", so the database answers.
// Any other error that is not in the list is a fault on this side and says nothing about the database.
const verdictOf = (error) => (typeof error.sqlState === 'string' ? 'answers' : NOT_ANSWERING.includes(error.code) ? 'silent' : 'unknown');

// pool: the main pool. connect() opens one more connection to the same database; its time limit is the steps below.
// Returns the middleware that marks the GET requests, with round(), late() and answers() on it for the monitoring. The
// times, the clock and the log are replaced in the tests.
function createReadGuard({
    pool, connect, waitMs = WAIT_MS, stepMs = STEP_MS, steps = STEPS, everyMs = EVERY_MS, renewMs = RENEW_MS,
    roundWaits = ROUND_WAITS,
    now = () => performance.now(), timers = { setTimeout, clearTimeout, setImmediate }, log = console.log
}) {
    // the response of the GET request being handled, or inside a round its mark: { round: true, over }
    const requests = new AsyncLocalStorage();
    const out = new Set();   // the statements a round gave up that have not come back, oldest first: { since, write, held }
    let silent = false;      // the database is known not to answer
    let question = null;     // the question that is out
    let askedAt = -Infinity; // when the last question was asked
    // The error that ended the last question when its connection failed, for example refused by a MySQL that is not
    // running. Null after an answer, and after a question that got no answer in time.
    let refusal = null;
    const held = () => heldBack(Math.round(roundWaits * waitMs / 1000));
    // A statement that is not sent because the last question's connection failed gets that error and its code, each one
    // a copy of its own with a stack of one line. So a MySQL that was stopped after a hang is told as "could not
    // connect", not "no answer", to a round and to a page (the database card of System Health reads it in its request).
    const refused = () => {
        if (!refusal) return null;
        const text = errorText(refusal);
        return Object.assign(new Error(text), { code: refusal.code, stack: `Error: ${text}` });
    };

    const later = (fn, ms) => {
        const timer = timers.setTimeout(fn, ms);
        timer.unref();
        return timer;
    };

    function learn(answers) {
        if (silent === !answers) return;
        silent = !answers;
        log(silent
            ? 'The database does not answer. Admin pages that read it show an error until it answers again.'
            : 'The database answers again. Admin pages read it as usual.');
    }

    // One question at a time, shared by every read that waits. Its verdict is 'answers', 'silent', or 'unknown' when it
    // could not be asked (for example no free socket on this PC): then nothing changes and the reads wait on.
    // A question that gets no answer in time stays out: its answer is then the first sign that the database is back.
    // Closing it for a new one each time would leave MySQL one broken connection after the other, and after 100 of them
    // in a row it blocks the PC they come from (max_connect_errors, for a MySQL on another PC).
    function ask() {
        askedAt = now();
        const { promise: firstStep, resolve: stepped } = Promise.withResolvers();
        const { promise: verdict, resolve: tell } = Promise.withResolvers();
        let connection = null;
        let timer = null;
        let left = steps;
        // afterFailure: the connection of the question before this one failed
        const asked = { firstStep, verdict, end, afterFailure: refusal !== null };
        function say(result, error) {
            refusal = result === 'silent' && error ? error : null;
            if (result !== 'unknown') learn(result === 'answers');
            stepped();
            tell(result);
        }
        function end(result, error) {
            if (question !== asked) return;
            question = null;
            timers.clearTimeout(timer);
            connection?.stream.destroy(); // connection.destroy() only says goodbye and waits for the other side
            say(result, error);
        }
        // The limit is counted in steps, each started when the one before it has run. So the hours a PC slept, or the
        // seconds this server was busy, use up one step and are not held against the database.
        function step() {
            timer = later(() => {
                stepped();
                left -= 1;
                if (left) step();
                else timers.setImmediate(() => { if (question === asked) say('silent'); }); // what has come in by now is read first
            }, stepMs);
        }
        question = asked;
        step();
        try {
            connection = connect();
            connection.on('error', (error) => end(verdictOf(error), error));
            connection.stream.unref();
            connection.query('SELECT 1', (error) => end(error ? verdictOf(error) : 'answers', error));
        } catch {
            end('unknown');
        }
        return asked;
    }

    // For a read that comes in while the database is known to be silent. When the connection of the last question broke,
    // for example because MySQL was started again, a new one is asked. The reads give it its first half second, so the
    // page that finds MySQL back works at once. After a question whose connection failed, they wait until the new one
    // has ended or its 3 seconds are over: a PC can take a second or two to refuse a connection, and a read that is
    // not sent then ends with what this question found, never with what the one before it found.
    async function stillSilent() {
        const since = now() - askedAt;
        if (question && since >= renewMs) question.end('silent');
        if (!question && since >= everyMs) ask();
        if (question) await (question.afterFailure ? question.verdict : question.firstStep);
        return silent;
    }

    // send(callback) sends the read to the pool
    function guard(send, res, callback) {
        let over = false;
        let timer = null;
        const end = (...answer) => {
            if (over) return; // the late rows of a read that was ended
            over = true;
            timers.clearTimeout(timer);
            requests.run(res, callback, ...answer);
        };
        const giveUp = () => end(noAnswer());
        const wait = () => {
            timer = later(async () => {
                const verdict = silent ? 'silent' : await (question || ask()).verdict;
                if (verdict === 'silent') timers.setImmediate(giveUp);
                else if (!over) wait();
            }, waitMs);
        };
        const start = () => {
            const command = send(end);
            if (!over) wait();
            return command;
        };
        if (!silent) return start();
        // On the next turn of the event loop, not in the promise: an error that the code of the page throws in its callback
        // is not swallowed, and a page that reads again as soon as it gets an error cannot hold up the whole server.
        stillSilent().then((still) => timers.setImmediate(still ? () => end(refused() || noAnswer()) : start));
        return undefined; // no command to hand back yet, as always with pool.execute()
    }

    // The oldest statement a round gave up that is still out and that wanted() picks. A read that was given up as
    // silent is forgotten after 10 minutes, like the question: its connection can be dead without a word, and a read
    // can be sent again. A read that was given up as held is on a connection that works, so it is never forgotten: the
    // reads sent after it would wait behind the same lock, each on one more connection, until the pool is used up. A
    // write is never forgotten either. Only its own answer or error ends it, because a second INSERT of the same row
    // cannot be taken back.
    function stillOut(wanted) {
        for (const entry of out) {
            if (!entry.held && !entry.write && now() - entry.since >= renewMs) out.delete(entry);
            else if (wanted(entry)) return entry;
        }
        return null;
    }

    // The verdict of the question, asked now. While the database is known to be silent it waits for the question as a
    // page does (stillSilent).
    async function askNow() {
        if (silent) return (await stillSilent()) ? 'silent' : 'answers';
        return (question || ask()).verdict;
    }

    // A statement of a round, read or write. Nothing can take a statement back that MySQL has got, so one that is given
    // up stays on its connection of the pool until MySQL answers it or the connection breaks. Its answer is then
    // dropped, but a write still takes effect. So while a write is out, no other write of a round is sent: the same row
    // would be saved a second time when the database goes on.
    function watch(send, sql, callback, mark) {
        const write = !isPlainRead(sql);
        let over = false;
        let timer = null;
        let waits = 0;
        let sentAt = 0;
        let given = null; // its entry in out, once it was given up
        const end = (...answer) => {
            if (over) return;
            over = true;
            timers.clearTimeout(timer);
            requests.run(mark, callback, ...answer);
        };
        const back = (...answer) => {
            if (given) out.delete(given);
            end(...answer);
        };
        // the time is the one on the clock, but never more than the waits that ran, so the hours a PC slept do not count.
        // answered: the question was answered, so the reason is held. sent: true on the error says that this statement
        // went to the pool, so MySQL has it or still gets it, and a write can still take effect later (an error of a
        // statement that was not sent has none)
        const giveUp = (mostMs, answered) => {
            if (over) return;
            given = { since: sentAt, write, held: answered };
            out.add(given);
            end(Object.assign(answered ? held() : notInTime(Math.min(now() - sentAt, mostMs)), { sent: true }));
        };
        const wait = () => {
            timer = later(async () => {
                waits += 1;
                const asks = !silent;
                const verdict = asks ? await (question || ask()).verdict : 'silent';
                if (verdict === 'silent') timers.setImmediate(giveUp, waits * waitMs + (asks ? steps * stepMs : 0), false);
                else if (over) return;
                else if (waits >= roundWaits) timers.setImmediate(giveUp, waits * waitMs, verdict === 'answers');
                else wait();
            }, waitMs);
        };
        const start = () => {
            // This point is only reached while the database answers, so a statement that is still out is held now,
            // whatever the reason it was given up for
            if (stillOut((entry) => entry.held || (write && entry.write))) {
                timers.setImmediate(end, held());
                return undefined;
            }
            sentAt = now();
            const command = send(back);
            if (!over) wait();
            return command;
        };
        if (!silent) return start();
        stillSilent().then((still) => timers.setImmediate(still ? () => end(refused() || noAnswer()) : start));
        return undefined;
    }

    for (const name of ['query', 'execute']) {
        const original = pool[name].bind(pool);
        pool[name] = (...args) => {
            const res = requests.getStore();
            const callback = typeof args[1] === 'function' ? args[1] : args[2];
            if (!res || typeof callback !== 'function') return original(...args);
            const send = (done) => original(...args.map((arg) => (arg === callback ? done : arg)));
            // a round that has ended limits nothing: a socket or a timer made in it can still call back with its mark
            if (res.round) return res.over ? original(...args) : watch(send, args[0], callback, res);
            // A read made after the answer has started is not one the page waits for: a live stream, or work that goes on
            // after the answer. The callback is still handed back to its own request, so a read made in it is judged right.
            if (res.headersSent || !isPlainRead(args[0])) return send((...answer) => requests.run(res, callback, ...answer));
            return guard(send, res, callback);
        };
    }

    // A connection of the pool calls back in the request it was opened in, whoever uses it later. So it is opened outside
    // any request, and a background read in such a callback is never taken for a read of a page.
    const getConnection = pool.getConnection.bind(pool);
    pool.getConnection = (callback) => requests.run(undefined, getConnection, callback);

    // anything that comes from the database, for whoever asked it, shows that it answers
    const heard = () => {
        if (question) question.end('answers');
        else if (silent) learn(true);
    };
    pool.on('connection', (connection) => connection.stream.on('data', heard));

    const page = (req, res, next) => (req.method === 'GET' ? requests.run(res, next) : next());
    // round(fn) runs fn as a round of the monitoring: every statement that it, or what it started, sends to the main
    // pool is watched as above, until fn has ended (for a promise: until it settled)
    page.round = (fn) => {
        const mark = { round: true, over: false };
        const close = () => { mark.over = true; };
        let result;
        try {
            result = requests.run(mark, fn);
        } catch (error) {
            close();
            throw error;
        }
        if (result && typeof result.then === 'function') result.then(close, close);
        else close();
        return result;
    };
    // For the start of a check: null, or the error the check fails with because a statement that a round gave up is
    // still out. Nothing is sent after the statement that waits. The question is asked each time, so the error says
    // which of the two reasons holds now: the database answers and only that statement waits (held, no outage), or
    // no answer came (counted as an outage). A question that could not be asked proves no answer.
    page.late = async () => {
        const earlier = stillOut(() => true);
        if (!earlier) return null;
        return (await askNow()) === 'answers' ? held() : refused() || notYet(now() - earlier.since);
    };
    // true when the database answers the question now, for a caller whose own statement has waited
    page.answers = async () => (await askNow()) === 'answers';
    return page;
}

module.exports = { createReadGuard, isPlainRead };
// <Jun Kai end>
