// Owner: Role 3, Jun Kai.
// The three presses of the step by step help for a "Database slow" incident, and the guide object that the page draws.
// guideRules.js says what the facts mean and guideRecords.js reads the records. This file adds what a route needs around
// them: one press at a time for one incident, one reading of the database started at a time for all incidents, one time
// limit for a whole press, and the limits that keep the saved steps small.
// A press reads records, may time the database once with the check that every health round runs (checkDatabase() in
// health/checks.js, without its sample of stored emails), and saves one event of the type 'guide' on the incident. It
// starts, stops and changes nothing else, and it never closes or marks an incident. Fixed rules only. Everything here is in the memory of the admin server, so a
// restart forgets it. The unit tests are in tests/unit/guide.test.js.
// <Jun Kai start>
const { performance } = require('perf_hooks');
const { isDeepStrictEqual } = require('util');
const { timeOf } = require('../aiops/episodes');
const { FOLLOW_UP_MS } = require('../aiops/healthRecorder');
const learning = require('../aiops/learning');
const { mysqlSlowStep } = require('../aiops/playbooks');
const { CLOCK_JUMP_MS } = require('./incidentEvidence');
const { createOneRead } = require('./oneRead');
const { recordsFor, refusalOf } = require('./guideRecords');
const { prepare } = require('./guideConnections');
const { readingOf, regularSince, compare, archiveThen, waitsSince, answerOutcome, mayAsk, askLater, unreadInRow, stateOf, nextStep, openingOf, summaryOf, RULES_VERSION, RECORDS, HOLDS } = require('./guideRules');

// One press, from its start to its answer. The page waits a little longer than that (maintenanceGuide.js). Each part of a
// press has a limit too, but together they never take more: the records get the time that the parts before them left,
// and the last SAVE_WAIT_MS belong to the save
const PRESS_MS = 15000;
const READ_WAIT_MS = 5000; // for the incident and its saved steps at the start
const SAVE_WAIT_MS = 5000; // after this the page is told that the save is not certain
const MAX_BYTES = 4096; // one saved step
const MAX_STEPS = 40; // of one opening
const MAX_INCIDENT_STEPS = 200; // of one incident, over all its openings
const MAX_READS = 2; // first reads, of two questions each, that may be out at once for all incidents together
// the start of this process, worked out once. Worked out at each press it would differ by some ms, and two readings of
// one process would then pass for readings of two
const STARTED = Math.round(Date.now() - process.uptime() * 1000);

// a refusal changes nothing and saves nothing. The page words it by its code
const REFUSALS = {
    'bad-request': [400, 'The request was not understood. Reload the page and try again.'],
    'not-found': [404, 'No incident with that id'],
    busy: [409, 'Another check for this incident is still running. Wait until it has finished.'],
    unreadable: [503, 'The saved steps could not be read, so nothing was done and nothing was saved. Try again.'],
    'no-guide': [409, 'This incident has no step by step help.'],
    'other-opening': [409, 'This incident opened again after the page was loaded. The page shows the new state now.'],
    full: [409, 'No more steps can be saved for this incident.'],
    'nothing-to-check': [409, 'Every record check already has its result.'],
    answered: [409, 'This question was already answered. The saved answer is shown.'],
    'not-offered': [409, 'This step is not offered right now.'],
    closed: [409, 'This incident is closed, so the database is not checked again for it.'],
    'not-started': [409, 'Start the checks first.'],
    wait: [409, 'The database cannot be checked right now. Try again in a minute.'],
    'nothing-new': [409, 'The records gave the same as the last time, so no new step was saved.'],
    failed: [500, 'The step could not be done. Nothing was saved. Try again.']
};
const refuse = (code, more) => ({ status: REFUSALS[code][0], body: { success: false, code, error: REFUSALS[code][1], ...more } });

const FIELDS = { checks: ['opening'], answer: ['answer', 'key', 'opening'], recheck: ['opening'] };
// Exactly the fields of its route, each of its own type. A key that is no text could pass for one by its text form
function bodyOk(route, body) {
    if (!FIELDS[route] || !body || Object.keys(body).sort().join() !== FIELDS[route].join()) return false;
    if (!Number.isSafeInteger(body.opening) || body.opening <= 0) return false;
    return route !== 'answer' || (typeof body.key === 'string' && typeof body.answer === 'string' && answerOutcome(body.key, body.answer) !== null);
}

const guideEvent = (event) => Boolean(event) && event.type === 'guide';
// how many more steps can be saved. The steps of this opening that cannot be read count too, or they could be made without end
const stepsLeft = (state, events) => Math.max(0, Math.min(MAX_STEPS - state.steps.length - state.unread, MAX_INCIDENT_STEPS - events.filter(guideEvent).length));

// The newest saved look at a record check. It is not always the one that counts: a look that failed after a lead is saved
// but does not undo the lead
const lookOf = (state, key) => state.steps.flatMap((step) => step.checks).filter((check) => check.key === key).pop();
// Whether a look found what the saved one found. The time asked about and the time of the look are left out, because
// they move with the clock
const found = (check) => ({ ...check, from: null, to: null, readAt: null });
const same = (check, look) => isDeepStrictEqual(found(check), found(look));

// given can replace every reader, the clock, the process and the time limits (the unit tests)
function createGuide(given) {
    const d = {
        pressMs: PRESS_MS, readWaitMs: READ_WAIT_MS, saveWaitMs: SAVE_WAIT_MS, followUpMs: FOLLOW_UP_MS,
        now: () => Date.now(), steady: () => performance.now(), pid: process.pid, started: STARTED,
        // loaded on first use, so the unit tests run without a database
        store: () => require('../aiops/engine').store,
        // without the key sample: a reading keeps only the status and the time, and the sample can take 5 s more
        check: () => require('../health/checks').checkDatabase({ keySample: false }),
        busy: () => require('../archive/visitorRunner').isBusy(),
        recorder: () => require('../aiops/healthRecorder'),
        settings: () => require('../aiops/settings').read(),
        mysql: () => require('../health/mysqlService').current(),
        learned: learning.read, records: recordsFor, prepare, ...given
    };
    const held = new Map(); // incident id -> { since, saving }: the press that works on it, or whose save is still out
    const timed = new Map(); // id of an open incident -> the last reading of its help, from the last time its steps were read
    let readingOut = false;
    let waitUntil = 0;
    let reads = 0;
    const oneRead = createOneRead({ waitMs: d.readWaitMs });

    // The incident and its events, { incident, events }: null when they could not be read, came too late or were not asked
    // for, and incident null when there is none. Both questions go out together: one after the other they would take 10
    // of the 15 s of a press on a database that needs 5 s for an answer, and nothing would be left for the save. They
    // keep the place of their incident until MySQL has ended both, so a press that comes in that time gets null at once,
    // and with MAX_READS incidents out nothing new is asked
    const firstRead = (id) => oneRead(`guide ${id}`, async () => {
        if (reads >= MAX_READS) return null;
        reads += 1;
        try {
            const store = d.store();
            const [incident, events] = await Promise.allSettled([store.get(id), store.events(id)]);
            // events that could not be read are missing here, and the press is refused for them
            return incident.status === 'fulfilled' ? { incident: incident.value, events: events.value } : null;
        } finally { reads -= 1; }
    });

    // What a promise gives, or late when it takes longer than ms
    async function within(ms, promise, late) {
        let timer;
        try {
            return await Promise.race([promise, new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, ms), late); })]);
        } finally { clearTimeout(timer); }
    }

    // From when the database may be timed again after a reading that failed, or null. A clock that was set back must not
    // make the wait longer than it is meant to be
    const readingAt = (now) => (waitUntil > now && waitUntil - now <= d.followUpMs ? waitUntil : null);

    // One reading, taken before anything else of the press is read, so the guide's own reads cannot slow it down. Only one
    // is started at a time for all incidents, and after one that failed the next one waits followUpMs. The check gives up
    // after 5 s, but its question can stay on a connection that the whole admin server shares. So the next reading can
    // start after that wait while the question of the one before is still out: one more question every 65 s at most.
    // Of the check only the status and the time go on: its detail holds the host and an error text. One without a usable
    // answer counts as failed here
    async function takeReading(facts, endsAt) {
        const time = { at: d.now(), steady: d.steady() };
        readingOut = true;
        const taken = Promise.resolve().then(() => d.check()).then(({ status, latencyMs }) => ({ status, latencyMs }), (error) => {
            console.debug(`[maintenance] guide: the database check failed: ${error.code || error.message}`);
            return null;
        }).finally(() => { readingOut = false; });
        const check = await within(endsAt - time.steady, taken, null);
        const reading = readingOf({ check, ...facts, runs: d.recorder().runs(), ...time, pid: d.pid, started: d.started });
        if (reading.failed !== false) waitUntil = d.now() + d.followUpMs;
        return reading;
    }

    // A closed incident is not timed again: what the database does now says nothing about a slowdown that is over. The
    // newest regular round from after the alarm was last seen stands in. It has no pid, so the page calls it a regular check.
    // It is taken once, while no reading is saved: the same round a second time has no steady time to put the two in order,
    // and what the first press said about an archive that ended would be lost
    function roundAfter(incident, runs, facts) {
        const newest = runs[runs.length - 1];
        const seen = timeOf(incident.last_seen_at);
        const check = newest && newest.results.find((r) => r && r.key === 'database');
        return check && seen !== null && timeOf(newest.at) > seen ? readingOf({ check, ...facts, runs, at: newest.at, started: d.started }) : null;
    }

    // 'yes', 'no', 'not-sure' or 'too-big', with the id of the event when it is known. A save that has not answered in
    // time keeps the lock of its incident until it has: a press in between could not know whether this step is there,
    // and would save it a second time
    async function save(id, detail, at, own) {
        const bytes = Buffer.byteLength(JSON.stringify(detail));
        if (bytes > MAX_BYTES) {
            console.error(`[maintenance] guide: a step of ${bytes} bytes (${detail.did}) was not saved, the limit is ${MAX_BYTES}`);
            return { saved: 'too-big' };
        }
        const insert = Promise.resolve().then(() => d.store().addEvent(id, 'guide', detail, new Date(at))).then((eventId) => ({ saved: 'yes', eventId }), (error) => {
            console.warn(`[maintenance] guide: a step of incident ${id} was not saved: ${error.code || error.name}`); // its message can hold values
            return { saved: 'no' };
        });
        const out = await within(Math.min(d.saveWaitMs, own.endsAt - d.steady()), insert, { saved: 'not-sure' });
        if (out.saved === 'not-sure') {
            own.saving = true;
            insert.then(() => held.delete(id));
        }
        return out;
    }

    // The guide object of an incident, the same for the page load and for every answer of a press: null for an incident
    // that gets no guide, and { v, refused } when its state cannot be told. pressing: the press that asks only counts
    // while its save is still out. Reads nothing from the database or the disk
    function guideOf(incident, events, pressing) {
        try {
            const refused = refusalOf(incident, events);
            timed.delete(Number(incident.id));
            if (refused === 'no-opening') return { v: RULES_VERSION, refused };
            if (refused === 'unreadable') throw new Error('the events are no list');
            if (refused) return null;
            const [now, closed, conf, mysql] = [d.now(), incident.status === 'resolved', d.settings(), d.mysql()];
            const { start: opening, end: closedAt } = openingOf(incident, events);
            const state = stateOf(events, opening);
            if (!closed) timed.set(Number(incident.id), state.newest);
            const world = { busy: d.busy(), now, maxAgeMs: d.recorder().maxAgeMs('database'), runs: d.recorder().runs() };
            // the page counts waitMs down on a clock that never jumps, because the PC of the admin can have another time
            const retryAt = readingAt(now);
            return {
                v: RULES_VERSION, refused: null, opening, closed, pressing: pressing === undefined ? held.has(Number(incident.id)) : pressing,
                stepsLeft: stepsLeft(state, events), readingAt: retryAt, waitMs: retryAt && retryAt - now, every: conf.healthEverySeconds, clearAfter: conf.clearAfterMinutes,
                mysql: mysql.kind, restartStep: mysqlSlowStep(mysql), next: nextStep(state, { closed, closedAt, ...world }), summary: summaryOf({ incident, events, ...world })
            };
        } catch (error) {
            console.error(`[maintenance] guide: the state of incident ${incident && incident.id} could not be worked out: ${error.code || error.message}`);
            return { v: RULES_VERSION, refused: 'error' };
        }
    }

    // For GET /api/admin/aiops/incidents/:id: the guide object, and the events without the saved steps, which the page
    // gets in guide.summary.steps. Somebody looks at the box now, so the connections of a press are opened. No question
    // is asked on them before a button is pressed, and nothing here waits for them
    function forIncident(incident, events) {
        const guide = guideOf(incident, events);
        if (guide && !guide.closed && guide.stepsLeft) d.prepare();
        return { guide, events: Array.isArray(events) ? events.filter((e) => !guideEvent(e)) : events };
    }

    // For the entry of an incident in the list, from memory alone: { regularCheck: { since, was } }. was: how the newest regular
    // check was since the last reading of the help, 'quick', 'slow' or null. The page loads an incident again when its entry
    // changed, so a page that stays open gets the new next step. since is the time of that reading: a check that is quick
    // once more after a slow reading has to show as a change too. {} for every other incident: closed, without a reading
    // of the help, or not looked at since the start of this server
    function inList(incident) {
        // when it opens again, the readings of the opening before say nothing about the new one
        if (incident.status === 'resolved') timed.delete(Number(incident.id));
        const reading = timed.get(Number(incident.id));
        if (!reading) return {};
        const later = regularSince(reading, d.recorder().runs(), { now: d.now(), maxAgeMs: d.recorder().maxAgeMs('database') });
        return { regularCheck: { since: reading.at, was: !later ? null : later.band === 'under' ? 'quick' : 'slow' } };
    }

    async function work(route, id, body, own) {
        const read = await firstRead(id);
        // without the saved steps nothing shows which checks were already answered
        if (!read || !Array.isArray(read.events)) return refuse('unreadable');
        const { incident, events } = read;
        if (!incident) return refuse('not-found');
        const back = (code, more) => refuse(code, { ...more, guide: guideOf(incident, events, false) });
        const reason = refusalOf(incident, events);
        if (reason) return back('no-guide', { reason });
        const { start: opening, end: closedAt } = openingOf(incident, events);
        if (opening !== body.opening) return back('other-opening');
        const state = stateOf(events, opening);
        if (!stepsLeft(state, events)) return back('full');
        const closed = incident.status === 'resolved';
        const maxAgeMs = d.recorder().maxAgeMs('database');
        // Without the regular rounds: a question that was open when the page was drawn can still be answered when a
        // regular check has been quick since then
        const next = nextStep(state, { closed, closedAt, busy: d.busy(), now: d.now(), maxAgeMs });

        let did = route === 'checks' ? 'start' : route;
        if (route === 'checks' && state.steps.length) {
            if (!next.again.length) return back('nothing-to-check');
            did = 'retry';
        }
        if (route === 'recheck' && !next.recheck) return back(closed ? 'closed' : 'not-started');
        // An answer is final, and only a question that is open can be answered. "Could not find out" makes way for a real
        // answer, so the same words again say nothing new
        if (route === 'answer') {
            const had = state.checks[body.key];
            if (!next.answers.includes(body.key) || (askLater(had) && had.answer === body.answer)) return back(had ? 'answered' : 'not-offered');
        }

        let [asked, checks, reading, result, archive, waits, now] = [null, [], null, null, null, null, 0];
        if (did === 'answer') [checks, now] = [[answerOutcome(body.key, body.answer)], d.now()];
        else {
            const conf = d.settings();
            const everySeconds = conf.healthEverySeconds;
            const recordsBy = own.endsAt - d.saveWaitMs;
            // the alarm line is the one of today's setting, with the learned steps applied
            const facts = { evidence: incident.evidence, sensitivity: learning.apply(conf, d.learned())?.detectors?.services?.sensitivity, everySeconds, maxAgeMs };
            if (!closed && did !== 'retry') {
                // a step without its reading would throw away the reading to compare with, so the whole press waits
                const retryAt = readingAt(d.now());
                if (readingOut || retryAt !== null) return back('wait', { retryAt });
                // the page may have been open for longer than the connections are kept: they are made while the reading runs
                d.prepare();
                reading = await takeReading(facts, recordsBy);
            }
            const got = await d.records(incident, events, RECORDS.filter((key) => mayAsk(state.checks[key])), recordsBy);
            ({ asked, checks } = got);
            const { runs, unread, lines } = got.serverOnly;
            if (closed && !state.readings.length) reading = roundAfter(incident, runs, facts);
            now = Math.max(d.now(), reading ? reading.at : 0);
            // the checks of this press together with the saved ones: a lead is not undone by a look that failed
            const merged = stateOf([...events, { id: Infinity, type: 'guide', detail: { v: RULES_VERSION, opening, did, checks } }], opening);
            const before = state.steps[state.steps.length - 1];
            const readings = reading ? [...state.readings, reading] : state.readings;
            // only two presses are compared: a regular round is taken while no reading is saved, so it never has one before it
            result = state.newest && reading ? compare(state.newest, reading, CLOCK_JUMP_MS) : null;
            // asked is the one of this press, never a saved one
            archive = archiveThen({ asked, archive: merged.checks.archive, runs, unread: unread || state.unread > 0, readings, everySeconds, maxAgeMs, clockJumpMs: CLOCK_JUMP_MS });
            waits = result ? waitsSince({ servers: merged.checks.servers, lines, since: before.at, clock: result.clock, now }) : null;
        }

        // as it is read back from the table
        const detail = JSON.parse(JSON.stringify({ v: RULES_VERSION, opening, did, asked, checks, reading, result, archive, waits }));
        // A second try that took no reading and found for each check what its newest saved look found brings nothing new.
        // It is not saved: tries on records that stay unreadable would use up the steps of this opening. The second time
        // that a check which holds the restart back cannot be read is saved, because the next step depends on it
        const second = (check) => HOLDS.includes(check.key) && check.reason === 'unreadable' && unreadInRow(state.steps, check.key) === 1;
        if (did === 'retry' && !detail.reading && detail.checks.every((check) => same(check, lookOf(state, check.key)) && !second(check))) return back('nothing-new');
        const { saved, eventId } = await save(id, detail, now, own);
        const kept = saved === 'yes' ? [...events, { id: eventId, type: 'guide', at: new Date(now).toISOString(), detail }] : events;
        const step = { at: now, did, checks: detail.checks, reading: detail.reading, result: detail.result, archive: detail.archive, waits: detail.waits };
        return { status: 200, body: { success: true, saved, step, guide: guideOf(incident, kept, saved === 'not-sure') } };
    }

    // One press: route is 'checks', 'answer' or 'recheck'. Gives { status, body } and never throws. The lock of the
    // incident is taken before anything is read, and given back when the press ends without a save that is still out
    async function press(route, idText, body) {
        const id = /^\d{1,9}$/.test(String(idText)) ? Number(idText) : 0;
        if (!id) return refuse('not-found');
        if (!bodyOk(route, body)) return refuse('bad-request');
        const holder = held.get(id);
        if (holder) return refuse('busy', { since: holder.since, saving: holder.saving });
        const own = { since: d.now(), endsAt: d.steady() + d.pressMs, saving: false };
        held.set(id, own);
        try {
            return await work(route, id, body, own);
        } catch (error) {
            console.error(`[maintenance] guide: the ${route} press for incident ${id} failed: ${error.code || error.message}`);
            return refuse('failed');
        } finally {
            if (!own.saving) held.delete(id);
        }
    }
    return { press, forIncident, inList };
}

module.exports = { ...createGuide(), createGuide, REFUSALS, PRESS_MS, READ_WAIT_MS, SAVE_WAIT_MS, MAX_BYTES, MAX_STEPS, MAX_INCIDENT_STEPS, MAX_READS };
// <Jun Kai end>
