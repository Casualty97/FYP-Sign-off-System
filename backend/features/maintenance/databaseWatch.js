// Owner: Role 3, Jun Kai.
// Does the database answer? The visitor path check asks that every 5 minutes, so the pages told an outage up to 5 minutes
// late, and told it for up to 5 minutes after it was over. This asks one short question every 10 seconds
// (localView.ping, on a connection of its own, so no visitor waits for it). It says nothing itself: it starts a
// visitor path check as soon as the answer changed, and every page reads that check. The tests are in
// tests/unit/maintenanceDatabaseWatch.test.js.
// <Jun Kai start>
const EVERY_MS = 10 * 1000;
// after an answer that failed, and while the database is down. Longer than the time in which ping() gives the same answer again
const AGAIN_MS = 3500;
// A hiccup of a few seconds is no outage: every question must have failed for this long, from the first one to the last one
const SURE_MS = 6 * 1000;
// as many good answers in a row end it, so a database that comes and goes is not called back at its first answer
const BACK_AFTER = 2;
// a longer pause between two questions means that the PC slept, so what was asked before it proves nothing about now
const PAUSE_MS = 30 * 1000;
// A database that comes and goes: the third stretch of failed questions with less than a minute between them, or one within 5
// minutes after an outage that was told. That is told at its first failed question, and it is over only after a minute in which
// every question got an answer. Until then a path check follows a failed question at most once a minute
const HICCUPS = 3, QUIET_MS = 60 * 1000, REPEAT_MS = 5 * 60 * 1000;
// so many stretches are kept with their times. From then on the last one goes on to the end
const KEEP_STRETCHES = 50;

// ask() resolves to { answers, reason } (localView.ping). onDown() and onBack() are called once for each change.
// clock: the time of day of the first failed question. Every length comes from now(), because a clock that somebody sets jumps
function createDatabaseWatch({ ask, onDown, onBack, now = () => performance.now(), clock = () => Date.now(), timers = { setTimeout, clearTimeout } }) {
    // failing: the failed questions since the last good answer; it becomes the outage. known: the database has answered before,
    // because one that was never there since the start is no outage
    // missedAt: the newest failed question. near: stretches of failed questions with less than a minute between them, and chain: the
    // outage they become when it is the third one. repeats: it comes and goes. toldAt and backAt: when onDown and onBack were called last
    const state = {
        on: false, timer: null, down: false, failedAt: null, good: 0, askedAt: null, known: false, goodAt: null, failing: null, outage: null,
        missedAt: null, near: 0, chain: null, repeats: false, toldAt: null, backAt: null, pathFailedAt: null
    };

    const tell = (fn) => Promise.resolve().then(fn).catch((error) => console.debug(`[maintenance] after the database question: ${error.message}`));

    function schedule(ms) {
        state.timer = timers.setTimeout(look, ms);
        if (state.timer && state.timer.unref) state.timer.unref();
    }

    function tellDown(at) {
        state.toldAt = at;
        tell(onDown);
    }

    const begin = (at, time) => ({ since: time, began: at, until: null, failures: 0, timedOut: 0, pathFailures: 0, times: 0, awayMs: 0, stretches: [] });
    const both = () => [...new Set([state.failing, state.chain])].filter(Boolean);

    // the time of day at a moment of now(), counted from the first failed question
    const timeOf = (outage, at) => outage.since + Math.round(at - outage.began);

    // a failed question of an outage: the first one, or the first after it had answered again, begins a stretch
    function missed(outage, at, reason) {
        const last = outage.stretches[outage.stretches.length - 1];
        if (!last || last[1] !== null) {
            outage.times += 1;
            outage.from = at;
            if (outage.stretches.length < KEEP_STRETCHES) outage.stretches.push([timeOf(outage, at), null]);
            else last[1] = null;
        }
        outage.failures += 1;
        if (reason === 'no-answer-in-time') outage.timedOut += 1;
        else outage.message = reason;
        outage.lastFailedAt = timeOf(outage, at);
    }

    function answered(outage, at) {
        const last = outage.stretches[outage.stretches.length - 1];
        if (last[1] !== null) return;
        last[1] = timeOf(outage, at);
        outage.awayMs += Math.round(at - outage.from);
    }

    async function look() {
        const at = now();
        if (state.askedAt !== null && at - state.askedAt > PAUSE_MS) {
            Object.assign(state, { failedAt: null, good: 0, chain: null });
            if (state.down) state.outage = null; // nobody saw when it ended
        }
        state.askedAt = at;
        const time = clock();
        const said = await Promise.resolve().then(ask).catch((error) => ({ answers: false, reason: error.message }));
        if (!state.on) return;
        if (said.answers === true) {
            Object.assign(state, { failedAt: null, good: state.good + 1 });
            if (state.good === 1) state.goodAt = at;
            if (state.good === BACK_AFTER || !state.down) both().forEach((outage) => answered(outage, state.goodAt));
            const quiet = !state.repeats || at - state.missedAt >= QUIET_MS;
            if (state.down && state.good >= BACK_AFTER && quiet) {
                Object.assign(state, { down: false, backAt: at });
                if (state.outage) state.outage.until = timeOf(state.outage, state.goodAt);
                tell(onBack);
            }
            if (!state.down) Object.assign(state, { failing: null, known: true });
        } else {
            if (!state.down && state.failedAt === null) {
                state.near = state.missedAt !== null && at - state.missedAt < QUIET_MS ? state.near + 1 : 1;
                state.repeats = state.near >= HICCUPS || (state.backAt !== null && at - state.backAt < REPEAT_MS);
                state.failing = begin(at, time);
                if (state.near === 1 || !state.chain) state.chain = begin(at, time);
            }
            Object.assign(state, { good: 0, missedAt: at });
            if (state.failedAt === null) state.failedAt = at;
            both().forEach((outage) => missed(outage, at, said.reason));
            if (!state.down && (state.repeats || at - state.failedAt >= SURE_MS)) {
                if (state.near >= HICCUPS) state.failing = state.chain;
                Object.assign(state, { down: true, chain: null, outage: state.known ? state.failing : null });
                tellDown(at);
            } else if (state.down && state.repeats && at - state.toldAt >= QUIET_MS) tellDown(at);
        }
        schedule(state.down || state.failedAt !== null ? AGAIN_MS : EVERY_MS);
    }

    // the first question comes after delayMs, because a MySQL that starts later than the servers is no outage
    function start(delayMs = 0) {
        if (state.on) return;
        state.on = true;
        schedule(delayMs);
    }

    function stop() {
        state.on = false;
        timers.clearTimeout(state.timer);
    }

    // The path check found no database either. Only then an outage gets an incident: this question alone can fail while every sign
    // off is saved, because it needs a new connection each time (none is free, the password was changed, the line is slow)
    function pathFailed() {
        state.pathFailedAt = now();
        both().forEach((outage) => { outage.pathFailures += 1; });
    }

    // It comes and goes, and a path check of the last 5 minutes failed too. One runs every minute then, at a failed question, so
    // without one only this question still fails
    const goes = () => state.down && state.repeats && !!state.outage && state.outage.pathFailures > 0 && now() - state.pathFailedAt < REPEAT_MS;

    // the seconds since the newest failed question while the database comes and goes, or else null
    const shaky = () => (goes() ? Math.round((now() - state.missedAt) / 1000) : null);

    // the newest outage: { since, until, lastFailedAt, failures, timedOut, message, pathFailures, times, awayMs, stretches, repeats }, or
    // null when there was none. until is null while it goes on. times, awayMs and stretches: how often and how long it did not answer
    function outage() {
        if (!state.outage) return null;
        const told = { ...state.outage, stretches: state.outage.stretches.map((s) => [...s]), repeats: goes() };
        delete told.began; // a moment of now(), which means nothing outside
        delete told.from;
        return told;
    }
    return { start, stop, isDown: () => state.down, pathFailed, shaky, outage };
}

module.exports = { createDatabaseWatch, EVERY_MS, AGAIN_MS, SURE_MS, BACK_AFTER, PAUSE_MS, HICCUPS, QUIET_MS, REPEAT_MS, KEEP_STRETCHES };
// <Jun Kai end>
