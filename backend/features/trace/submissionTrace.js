// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The live twin's recorder. It follows each feedback submission (POST /api/feedback/submit-feedback) through the kiosk
// and, once the reply has gone out, writes one row to submission_traces (traceStore.js) with how long each step took.
// The code the submission passes through adds the steps, and finds this trace through backend/core/traceContext.js:
//   line_left     the submission left the line of saves and asked the save gate (backend/features/archive/saveGate.js)
//   gate_passed   the save gate let it through
//   committed     the save's database transaction committed (backend/core/db.js), with the new feedback id
//   commit_unknown  the database did not answer the commit (or the connection broke), and nobody could find out in time
//                 whether it was saved (db.js). The row waits until the server has found out or stops looking
//   same_again    the visitor sent a sign off again that commit_unknown is about (feedback/openSignOffs.js). It is the same
//                 sign off, so it gets no row of its own, and its email goes into the row of the first one
//   released      the save step ended, saved or not, and the gate was released
//   replied       the reply went out (the response's finish event, below)
//   email_start, email_done   the thank you email (backend/features/email/service.js), which ends after the reply
// The answer of the route also says whether a thank you email is due, which is kept until the email ends: 'none' or
// 'queued', then 'sent' or 'failed'. No email state at all means that it was not recorded.
// What the outcome says about the save is worked out in one place (saveState.js): a feedback id only comes from a
// confirmed commit, so a row that has one is a saved feedback, even when the answer was an error.
// Each row also gets the number of its sign off (visitNumbers.js), which the further taps of the same visitor share.
// Only the first time of each step counts. Recording never stops or slows a submission: the row is written after the
// reply, and one that cannot be written is tried again later (traceStore.js), also after a restart (waitingFile.js). Any problem is
// reported once.
const traceStore = require('./traceStore');
const traceContext = require('../../core/traceContext');
const { untilAnswered, AGAIN_MS } = require('../../core/untilAnswered');
const clockCheck = require('../../core/clockCheck');
const { createVisits } = require('./visitNumbers');
const { plain } = require('../../core/requestAddress');

const GONE_WAIT_MS = 60 * 1000;       // a submission whose tablet left is followed this long for its save to end
const CLEAN_UP_EVERY_MS = 6 * 60 * 60 * 1000;
const SUBMIT_PATH = /^\/submit-feedback\/?$/i;

// wraps a recording step so a mistake in it is reported once instead of reaching the submission
const guard = (step) => (...args) => {
    try {
        return step(...args);
    } catch (error) {
        traceStore.reportOnce(error);
        return undefined;
    }
};

// The outcome kept in the row, or null when the submission gets no row: it was turned away before it reached the line
// of saves (a bad form, too many requests), so nothing about the save can be learned from it
function outcomeFor(status, gone, reachedLine, commitUnknown = false) {
    if (commitUnknown) return 'save_unknown';
    // stopped by the daily limit, also when the visitor's screen left before it was told (the row then has no reply time)
    if (status === 429 && reachedLine) return 'daily_limit';
    let outcome = null;
    if (status >= 200 && status < 300) outcome = 'saved';
    else if (status >= 500) outcome = 'error';
    if (!gone) return outcome;
    // the tablet left before the reply reached it; feedback_id still shows whether the save went through
    // no answer at all: a bad form is answered at once, so it still waits in the line of saves or is being saved
    if (outcome || status === null) return 'client_gone';
    return null;
}

// store and the options are swapped in by the tests
function createTracer(store = traceStore.store, { now = Date.now, tracingOn = traceStore.tracingOn, goneWaitMs = GONE_WAIT_MS, visits = createVisits() } = {}) {
    let releases = 0; // how many saves have ended, to count how many submissions one waited behind

    // form: what the page sent, address: of the connection. Both are only for the number (visitNumbers.js), no row holds them
    function newTrace(server, source, form = null, address = null) {
        const steps = { received: now() };
        let tap = { visit: null, saved() {} };
        // The number is made when the form leaves the line of saves, or with its row when it has not come so far: a form that is
        // turned away before needs none. After that the form is let go, because openSignOffs.js keeps this trace for 15 minutes
        function numbered() {
            if (form) tap = visits.tap(form, traceStore.reportOnce, address);
            form = null;
            return tap;
        }
        const closed = traceStore.stillOpen(steps.received);
        const releasesBefore = releases;
        let feedbackId = null;
        let waitedBehind = null;
        let finished = false;
        let written = null;
        let row = null;
        let emailStartedAt = null;
        let email = null;
        let emailDue = null; // 'queued' or 'none', from the answer of the route
        let ended = null;    // { status, gone } once the answer went out or the visitor left
        let looking = false; // the end of the commit is still looked for
        let first = null;    // the trace of the first try, when this is the same sign off again
        let write = null;    // writes the row (traceStore.js rowFor)
        let kept = null;     // { row, late }: what the file holds while the row waits (waitingFile.js)

        const gap = (from, to) => (steps[from] === undefined || steps[to] === undefined ? null : Math.max(0, Math.round(steps[to] - steps[from])));

        function emailStep(step, detail) {
            if (step === 'email_start') {
                if (emailStartedAt === null) emailStartedAt = now();
                return;
            }
            if (emailStartedAt === null || email) return;
            // none: the emails were switched off after the route had promised one
            email = detail && detail.none ? { state: 'none', ms: null } : { state: detail && detail.success ? 'sent' : 'failed', ms: detail && detail.refused ? 0 : Math.max(1, Math.round(now() - emailStartedAt)) }; // 0: the kiosk held it back itself
            if (detail && !detail.success && detail.why) email.why = detail.why; // one word, email/mailWhy.js
            addEmail(email);
        }

        // before the row is written the email goes into it. After that it is added once the writes before it are done, and
        // tried again like the row
        function addEmail(result) {
            if (!finished || !written || !feedbackId) return;
            Object.assign(kept.row, { emailState: result.state, emailMs: result.ms, emailWhy: result.why });
            traceStore.saveSoon();
            const key = { feedbackId, receivedAt: new Date(steps.received) };
            written = written.then((ok) => ok && write(() => store.setEmail(key, result), true).then(() => ok));
        }

        // body: what the route answers. Only read here, never changed
        function answered(body) {
            if (first) return first.answered(body);
            if (!body || body.success !== true || !body.data || typeof body.data.emailQueued !== 'boolean') return;
            emailDue = body.data.emailQueued ? 'queued' : 'none';
            if (!email) addEmail({ state: emailDue, ms: null });
        }

        // The visitor's screen left and the save ended after the recorder stopped waiting (goneWaitMs), so the row went
        // in as client_gone without a feedback id. It is put right as saved_late, and a thank you email that ends
        // later is added after that write.
        function savedLate(id) {
            if (!written || !row || row.outcome !== 'client_gone' || row.feedbackId !== null) return;
            feedbackId = id;
            const late = {
                ...row, feedbackId: id, lineMs: gap('received', 'line_left'), gateMs: gap('line_left', 'gate_passed'),
                saveMs: gap('gate_passed', 'committed'), committedAt: new Date(steps.committed), outcome: 'saved_late', waitedBehind
            };
            // also when the first write failed: this one holds the whole row
            kept = { row: { ...late }, late: true };
            written = write(() => store.savedLate(late), false, kept);
        }

        // Nobody could check the commit in time. answer: 'saved', 'not-saved', or null when it stays not known
        function commitEnded({ feedbackId: id, waitedMs }, answer) {
            looking = false;
            if (answer === 'saved') {
                steps.committed = steps.commit_unknown - waitedMs; // saved when the commit was sent, not when it was found
                tap.saved();
                if (written) return savedLate(id);
                feedbackId = id;
            }
            if (answer !== null) delete steps.commit_unknown;
            if (ended && !written) addRow();
        }

        function addRow() {
            const { status, gone } = ended;
            const outcome = outcomeFor(status, gone, steps.line_left !== undefined, feedbackId === null && steps.commit_unknown !== undefined);
            if (!outcome) return;
            const known = {
                feedbackId,
                server,
                source,
                receivedAt: new Date(steps.received),
                lineMs: gap('received', 'line_left'),
                gateMs: gap('line_left', 'gate_passed'),
                saveMs: gap('gate_passed', steps.released === undefined ? 'committed' : 'released'),
                replyMs: gap('released', 'replied'),
                committedAt: steps.committed === undefined ? null : new Date(steps.committed),
                outcome,
                waitedBehind,
                visit: numbered().visit,
                emailState: email ? email.state : emailDue,
                emailMs: email ? email.ms : null,
                ...(email && email.why ? { emailWhy: email.why } : {})
            };
            kept = { row: { ...known } };
            write = write || traceStore.rowFor(new Date(steps.received), looking ? kept : null);
            if (looking) return;
            row = known;
            written = write((again) => store.addTrace(row, again), false, kept);
        }

        return {
            answered,
            mark(step, detail) {
                if (step === 'same_again') {
                    first = detail;
                    return;
                }
                if (step === 'email_start' || step === 'email_done') return first ? first.mark(step, detail) : emailStep(step, detail);
                if (steps[step] !== undefined) return;
                if (step === 'committed') {
                    const id = detail && detail.feedbackId;
                    if (!Number.isInteger(id) || id <= 0) return;
                    tap.saved();
                    if (!finished) feedbackId = id;
                }
                steps[step] = now();
                if (step === 'commit_unknown' && detail) {
                    looking = true;
                    detail.end.then(guard((answer) => commitEnded(detail, answer)));
                }
                if (step === 'committed' && finished) savedLate(detail.feedbackId);
                if (step === 'line_left') {
                    waitedBehind = releases - releasesBefore;
                    numbered();
                }
                if (step === 'released') releases += 1;
            },
            finish(status, gone) {
                closed();
                if (finished || first) return;
                finished = true;
                ended = { status, gone };
                addRow();
            }
        };
    }

    // Ends the trace when the reply has gone out. When the tablet leaves first, the save still runs, so the trace waits
    // for the reply to be ended (or for goneWaitMs) to learn whether the save went through.
    function follow(trace, res) {
        let gone = false;
        let timer = null;
        const json = res.json;
        res.json = function (body) {
            guard(trace.answered)(body);
            return json.call(this, body);
        };
        const end = res.end;
        res.end = function (...args) {
            guard(() => {
                if (!gone) return;
                clearTimeout(timer);
                trace.finish(res.statusCode, true);
            })();
            return end.apply(this, args);
        };
        res.on('finish', guard(() => {
            trace.mark('replied');
            trace.finish(res.statusCode, false);
        }));
        res.on('close', guard(() => {
            if (res.writableFinished) return;
            gone = true;
            if (res.writableEnded) return trace.finish(res.statusCode, true);
            timer = setTimeout(guard(() => trace.finish(null, true)), goneWaitMs);
            if (timer.unref) timer.unref();
        }));
    }

    // Mounted on /api/feedback by server.js ('main') and kioskServer.js ('kiosk'), after the body parsers
    function watchSubmissions(server) {
        return function submissionTrace(req, res, next) {
            if (req.method !== 'POST' || !SUBMIT_PATH.test(req.path) || !tracingOn()) return next();
            let trace;
            try {
                const device = req.body && req.body.device;
                trace = newTrace(server, typeof device === 'string' && device ? device.slice(0, 16) : null, req.body, plain(req.socket?.remoteAddress));
                follow(trace, res);
            } catch (error) {
                traceStore.reportOnce(error);
                return next();
            }
            return traceContext.runWith(trace, next);
        };
    }

    // Deletes rows older than traceStore.KEEP_DAYS days, and the numbers of deleted sign offs that are still there, a minute after
    // start and then every 6 hours (main server only)
    function startCleanup(everyMs = CLEAN_UP_EVERY_MS) {
        const run = untilAnswered(() => {
            let job;
            traceStore.safely(() => (job = store.cleanUp())); // tells about any fault once
            traceStore.forgetDeleted();
            return job;
        }, AGAIN_MS, clockCheck.waitMs);
        const first = setTimeout(run, 60 * 1000);
        const timer = setInterval(run, everyMs);
        if (first.unref) first.unref();
        if (timer.unref) timer.unref();
        return () => { clearTimeout(first); clearInterval(timer); };
    }

    return { watchSubmissions, startCleanup, newTrace };
}

const tracer = createTracer();

module.exports = {
    watchSubmissions(server) {
        guard(traceStore.keepOnDisk)(server);
        return tracer.watchSubmissions(server);
    },
    startCleanup: tracer.startCleanup,
    createTracer,
    outcomeFor,
    GONE_WAIT_MS
};
// <Jun Kai end>
