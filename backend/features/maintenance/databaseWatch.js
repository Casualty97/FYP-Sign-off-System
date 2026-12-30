// Owner: Role 3, Jun Kai.
// Does the database answer? The visitor path check asks that every 5 minutes, so the pages told an outage up to 5 minutes
// late, and told it for up to 5 minutes after it was over. This asks one short question every 6 to 10 seconds
// (localView.ping, on a connection of its own, so no visitor waits for it). It says nothing itself: it starts a
// visitor path check as soon as the answer changed, and every page reads that check. The tests are in
// tests/unit/maintenanceDatabaseWatch.test.js.
// <Jun Kai start>
// the longest and the shortest pause between two questions while it answers. Each pause has another length: with a steady one a
// database that goes away in the same rhythm would answer every question
const EVERY_MS = 10 * 1000, SOONEST_MS = 6 * 1000;
// from the beginning of one question to the next after an answer that failed, and while the database is down, with a short pause in any case
const AGAIN_MS = 3500, SHORTEST_MS = 500;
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
// A failed question whose path check was skipped, because one ran less than a minute ago, gets one all the same when no answer came
// for so long. That is at most one more a minute, and one in 5 minutes when the path checks pass while the question fails
const LONG_MS = 15 * 1000;
// so many stretches are told with their own times. The ones after that are put together behind the last one
const KEEP_STRETCHES = 500;

// ask() resolves to { answers, reason } (localView.ping). onDown() and onBack() are called once for each change.
// clock: the time of day of the first failed question. Every length comes from now(), because a clock that somebody sets jumps
// chance: a number from 0 up to 1 for the length of each pause, 0 for the longest one
// onAnswer: called for the first good answer after a failed one while the database comes and goes, so for no single hiccup and no slow answer
function createDatabaseWatch({ ask, onDown, onBack, onAnswer = null, now = () => performance.now(), clock = () => Date.now(), timers = { setTimeout, clearTimeout }, chance = Math.random }) {
    // failing: the failed questions since the last good answer; it becomes the outage. known: the database has answered before,
    // because one that was never there since the start is no outage. stretches: [from, to] in now() of each time it did not answer
    // missedAt: the newest failed question. near: stretches of failed questions with less than a minute between them, and chain: the
    // outage they become when it is the third one. repeats: it comes and goes. toldAt and backAt: when onDown and onBack were called last
    const state = {
        on: false, timer: null, down: false, failedAt: null, good: 0, askedAt: null, known: false, failing: null, outage: null,
        missedAt: null, near: 0, chain: null, repeats: false, toldAt: null, longAt: null, backAt: null, pathFailedAt: null, workedAt: null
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

    const begin = () => ({ since: 0, began: 0, until: null, failures: 0, timedOut: 0, pathFailures: 0, stretches: [] });
    const both = () => [...new Set([state.failing, state.chain])].filter(Boolean);
    const lastOf = (outage) => outage.stretches[outage.stretches.length - 1];
    const goesOn = (outage) => !!lastOf(outage) && lastOf(outage)[1] === null;

    // the time of day at a moment of now(), counted from the first failed question
    const timeOf = (outage, at) => outage.since + Math.round(at - outage.began);

    // a failed question of an outage: the first one, or the first after it had answered again, begins a stretch. time: the time of day
    function missed(outage, at, time, reason) {
        if (!outage.stretches.length) Object.assign(outage, { since: time, began: at, failures: 0, timedOut: 0 });
        if (!goesOn(outage)) outage.stretches.push([at, null]);
        outage.failures += 1;
        if (reason === 'no-answer-in-time') outage.timedOut += 1;
        else outage.message = reason;
        outage.lastFailedAt = timeOf(outage, at);
    }

    function answered(outage, at) {
        if (goesOn(outage)) lastOf(outage)[1] = at;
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
            both().forEach((outage) => answered(outage, now())); // it worked now, also when the next question fails again
            const quiet = !state.repeats || at - state.missedAt >= QUIET_MS;
            if (state.down && state.good >= BACK_AFTER && quiet) {
                state.down = false;
                if (state.outage && state.outage.pathFailures) state.backAt = at; // without a failed path check no page told it
                if (state.outage && lastOf(state.outage)) state.outage.until = timeOf(state.outage, lastOf(state.outage)[1]);
                tell(onBack);
            }
            if (!state.down) Object.assign(state, { failing: null, known: true });
            else if (onAnswer && state.good === 1 && goes()) tell(onAnswer);
        } else {
            if (state.failedAt === null) {
                state.near = state.missedAt !== null && at - state.missedAt < QUIET_MS ? state.near + 1 : 1;
                state.repeats = (state.down && state.repeats) || state.near >= HICCUPS || (state.backAt !== null && at - state.backAt < REPEAT_MS);
                if (!state.down) state.failing = begin();
                if (!state.down && (state.near === 1 || !state.chain)) state.chain = begin();
            }
            if (state.workedAt >= state.missedAt) both().filter(goesOn).forEach(doubt);
            Object.assign(state, { good: 0, missedAt: at });
            if (state.failedAt === null) state.failedAt = at;
            both().forEach((outage) => missed(outage, at, time, said.reason));
            if (!state.down && (state.repeats || at - state.failedAt >= SURE_MS)) {
                if (state.near >= HICCUPS) state.failing = state.chain;
                Object.assign(state, { down: true, chain: null, outage: state.known ? state.failing : null });
                tellDown(at);
            } else if (state.down && at - state.toldAt >= QUIET_MS && (state.repeats || state.workedAt >= state.toldAt)) tellDown(at);
            else if (state.down && untold(at)) {
                state.longAt = at;
                tellDown(at);
            }
        }
        // a question that hung is followed sooner, or the next one would miss a return of a few seconds
        schedule(state.down || state.failedAt !== null ? Math.max(SHORTEST_MS, AGAIN_MS - (now() - at)) : EVERY_MS - chance() * (EVERY_MS - SOONEST_MS));
    }

    // no answer for long, and no path check has seen it: the last one was skipped, or it passed before
    function untold(at) {
        const from = lastOf(state.failing)[0], skipped = state.repeats || state.workedAt >= state.toldAt;
        return skipped && at - from >= LONG_MS && !(state.pathFailedAt >= from) && (state.longAt === null || at - state.longAt >= (state.repeats ? QUIET_MS : REPEAT_MS));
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

    // The path check found no database either. Only then an outage gets an incident: a question can fail while every sign off is saved
    function pathFailed() {
        state.pathFailedAt = now();
        both().forEach((outage) => { outage.pathFailures += 1; });
    }

    // The path check wrote to the database and read it back, so it worked now, whatever the question says
    const worked = () => { state.workedAt = now(); };
    // The question fails again after that. So the time before it ends at the last failed path check in it, and without one it was no
    // outage. This failed question begins a new one. With a good answer in between the question said the same as the path check
    function doubt(outage) {
        const last = lastOf(outage);
        if (state.pathFailedAt > last[0]) last[1] = state.pathFailedAt;
        else outage.stretches.pop();
    }

    // It comes and goes, and a path check of the last 5 minutes failed too. One runs every minute then, at a failed question, so
    // without one only this question still fails
    const goes = () => state.down && state.repeats && !!state.outage && state.outage.pathFailures > 0 && now() - state.pathFailedAt < REPEAT_MS;

    // the seconds since the newest failed question while the database comes and goes, or else null
    const shaky = () => (goes() ? Math.round((now() - state.missedAt) / 1000) : null);

    // the newest outage: { since, until, lastFailedAt, failures, timedOut, message, pathFailures, times, awayMs, stretches, repeats }, or
    // null when there was none. until is null while it goes on. times, awayMs and stretches: how often and how long it did not answer
    function outage() {
        const { stretches = [], ...rest } = state.outage || {};
        if (!stretches.length) return null;
        const length = ([from, to]) => (to === null ? 0 : to - from), sum = (list) => list.reduce((ms, one) => ms + length(one), 0);
        const told = stretches.slice(0, KEEP_STRETCHES), more = sum(stretches.slice(KEEP_STRETCHES));
        if (more) told[told.length - 1] = [told[told.length - 1][0], told[told.length - 1][1] + more];
        delete rest.began; // a moment of now(), which means nothing outside
        return {
            ...rest, ...(more ? { folded: true } : {}), since: timeOf(state.outage, stretches[0][0]), times: stretches.length, awayMs: Math.round(sum(stretches)), repeats: goes(),
            stretches: told.map((stretch) => stretch.map((at) => (at === null ? null : timeOf(state.outage, at))))
        };
    }
    return { start, stop, isDown: () => state.down, pathFailed, worked, shaky, outage };
}

module.exports = { createDatabaseWatch, EVERY_MS, SOONEST_MS, AGAIN_MS, SURE_MS, BACK_AFTER, PAUSE_MS, HICCUPS, QUIET_MS, REPEAT_MS, LONG_MS, KEEP_STRETCHES };
// <Jun Kai end>
