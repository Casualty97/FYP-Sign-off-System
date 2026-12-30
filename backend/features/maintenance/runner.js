// Owner: Role 3, Jun Kai.
// The visitor path check (server.js only): every pathCheckEverySeconds (AIOps settings, 5 minutes by default) the server
// tries what a visitor's kiosk needs, in order: the start screen, a database write and read, the questions, saving a
// test sign off that is undone straight away (saveCheck.js), and mail.
// When the database stops answering, or answers again, a check runs at once (databaseWatch.js).
// The last 24 hours of runs stay in memory for the fault rules and the page's newest run, and every run is also saved
// in maintenance_checks (checksLog.js) for the week count and the Health checks lane of the timeline. A run prints
// nothing and writes no audit row.
// <Jun Kai start>
const probes = require('./probes');
const { detectPath } = require('./detector');
const saveCheck = require('./saveCheck');
const dependencies = require('./dependencies');
const { createDatabaseWatch } = require('./databaseWatch');

const FIRST_RUN_DELAY_MS = 60 * 1000;
const TIMER_MS = 30 * 1000;
const KEEP_RUNS_MS = 24 * 60 * 60 * 1000;
const DEFAULT_EVERY_SECONDS = 300;
const KEEP_FAULTS = 50;
// a step that has not finished well after its own 5 s limit counts as no answer
const STEP_GUARD_MS = probes.STEP_TIMEOUT_MS + 1000;
// A database step that failed is tried once more, this long after it began: a hiccup of a few seconds is no fault
const SECOND_LOOK_MS = 6 * 1000;
// how long the question to the open connection may take, as long as the one on a new connection (localView.js)
const OPEN_WAIT_MS = 1500;

// in this order, from the one table of parts and steps (dependencies.js, which the Maintenance page reads too); a step
// whose part is down is skipped ("needs the database"), so it adds no second problem. Only a part's own check marks the
// part down; a function step that failed marks only itself, so a step that uses it is skipped ("the questions did not load")
const STEPS = dependencies.STEPS.map((s) => (s.key === 'save' ? Object.assign({}, s, { guardMs: saveCheck.GUARD_MS }) : s));
const PART_NAME = Object.fromEntries(Object.entries(dependencies.PARTS).filter(([, p]) => p.need).map(([id, p]) => [id, p.need]));
const RANK = { ok: 0, unknown: 0, skipped: 0, warn: 1, down: 2 };

const worst = (states) => states.reduce((w, s) => ((RANK[s] || 0) > (RANK[w] || 0) ? s : w), 'ok');

// steps: { start, db, questions, save, mail }, each a function that answers a step result (probes.js); the tests hand in fakes
// onRun gets every finished run (checksLog.save on the server); a failure there never stops the check
// isDown: true while the database is known to be down (databaseWatch.js), so its step is not tried twice then
// onNoDatabase: called at once when the database step failed, and onDatabase when it answered. shaky: the seconds since the last failed question while the database
// comes and goes, else null
// onFault is called and waited for when nothing can be saved any more by the check, before the time of that is noted
function createRunner({ steps = null, now = () => Date.now(), getSettings = () => ({}), getQuiet = () => ({}), getWall = null, onRun = () => {}, onFault = () => {}, isDown = () => false, onNoDatabase = () => {}, onDatabase = () => {}, shaky = () => null, getOutage = () => null, wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }), firstRunDelayMs = FIRST_RUN_DELAY_MS, stepGuardMs = STEP_GUARD_MS } = {}) {
    const state = { started: false, timer: null, steps, runs: [], inFlight: null, firstAt: null, lastStartAt: null, passedAt: null, fault: null, endedFaults: [] };

    const everySeconds = () => {
        let value;
        try { value = Number((getSettings() || {}).pathCheckEverySeconds); } catch { value = NaN; }
        return Number.isFinite(value) && value > 0 ? value : DEFAULT_EVERY_SECONDS;
    };
    const dueAt = (at = now()) => {
        const due = state.lastStartAt === null ? state.firstAt : state.lastStartAt + everySeconds() * 1000;
        // further away than any wait is: the clock of the PC was set back since the last run, so the next one is due now
        return due - at > Math.max(everySeconds() * 1000, firstRunDelayMs) ? at : due;
    };

    function guarded(step, trigger) {
        const key = step.key, guardMs = step.guardMs || stepGuardMs;
        let timer;
        const late = new Promise((resolve) => {
            // not unref'd: it is cleared as soon as the step answers
            timer = setTimeout(() => resolve({ state: 'down', ms: null, summary: `No answer in ${guardMs / 1000} s`, detail: null }), guardMs);
        });
        const answer = Promise.resolve().then(() => state.steps[key]({ trigger }))
            .catch((error) => ({ state: 'down', ms: null, summary: `The check itself failed: ${error.message}`, detail: null }));
        return Promise.race([answer, late]).finally(() => clearTimeout(timer));
    }

    async function doRun({ trigger, by }) {
        const at = new Date(now()).toISOString();
        const down = new Set();
        const failed = new Set();
        const results = [];
        for (const step of STEPS) {
            const missing = step.needs.find((part) => down.has(part));
            const before = (step.uses || []).find((key) => failed.has(key));
            let r;
            if (missing) r = { state: 'skipped', ms: null, summary: `Not checked: needs ${PART_NAME[missing]}`, detail: null };
            else if (before) r = { state: 'skipped', ms: null, summary: `Not checked: the ${dependencies.stepOf(before).label.toLowerCase()} step failed`, detail: null };
            else {
                const began = performance.now();
                r = await guarded(step, trigger);
                if (step.key === 'db' && r.state === 'down' && !isDown()) {
                    await wait(Math.max(0, SECOND_LOOK_MS - (performance.now() - began)));
                    r = await guarded(step, trigger);
                }
                if (step.key === 'db') {
                    const ago = ['ok', 'warn'].includes(r.state) ? shaky() : null; // a warning is an answer too: the table is missing
                    (r.state === 'down' ? onNoDatabase : onDatabase)();
                    // one good answer in between does not turn the pages green: visitors still lose sign offs
                    if (ago !== null) r = { ...r, state: 'warn', summary: `It answers now, but it comes and goes: ${ago} s ago it did not answer${r.state === 'warn' ? `. ${r.summary}` : ''}` };
                }
            }
            if (r.state === 'down' && step.own) step.needs.forEach((part) => down.add(part));
            else if (r.state === 'down') failed.add(step.key);
            results.push({ key: step.key, label: step.label, state: r.state, ms: Number.isFinite(r.ms) ? r.ms : null, summary: String(r.summary || ''), detail: r.detail === undefined ? null : r.detail });
        }
        const totalMs = results.filter((r, i) => STEPS[i].timed && r.ms !== null).reduce((sum, r) => sum + r.ms, 0);
        const entry = { at, trigger, by: by || null, state: worst(results.map((r) => r.state)), totalMs, steps: results };
        state.runs.push(entry);
        await noteFault(entry);
        const cutoff = now() - KEEP_RUNS_MS;
        while (state.runs.length && Date.parse(state.runs[0].at) < cutoff) state.runs.shift();
        try { Promise.resolve(onRun(entry)).catch(() => {}); } catch { /* the run still counts */ }
        return entry;
    }

    // a run that is still going is handed back instead of started again
    function runNow({ trigger = 'button', by = null } = {}) {
        if (!state.steps) return Promise.reject(new Error('the visitor path check has not started'));
        if (!state.inFlight) {
            if (trigger !== 'database') state.lastStartAt = now(); // an extra check does not move the next regular one
            state.inFlight = doRun({ trigger, by })
                .catch((error) => {
                    console.debug(`[maintenance] path check failed: ${error.message}`);
                    return null;
                })
                .finally(() => { state.inFlight = null; });
        }
        return state.inFlight;
    }

    // A run that is still going can have asked the database before its answer changed. It is enough when its steps show the
    // change (shows), or else another run follows it
    async function runFresh(options, shows) {
        const going = state.inFlight && await state.inFlight;
        return going && shows(going) ? going : runNow(options);
    }

    // Does the connection that the database step keeps open still answer? One question at a time, and one that hangs is no answer
    let asking = null;
    function stillAnswers() {
        if (asking) return Promise.resolve(false);
        let timer;
        asking = Promise.resolve().then(() => state.steps.db({ trigger: 'database' })).then((r) => r.state !== 'down', () => false).finally(() => { asking = null; });
        return Promise.race([asking, new Promise((resolve) => { timer = setTimeout(resolve, OPEN_WAIT_MS, false); })]).finally(() => clearTimeout(timer));
    }

    // the timer looks every 30 s whether a run is due, so a new interval in the settings applies within 30 s
    function schedule() {
        if (state.timer) clearTimeout(state.timer);
        state.timer = setTimeout(tick, TIMER_MS);
        if (state.timer.unref) state.timer.unref();
    }
    function tick() {
        const at = now(); // one look at the clock: dueAt reads the settings, and a later look would never be due
        if (!state.inFlight && at >= dueAt(at)) runNow({ trigger: 'timer' }).finally(schedule);
        else schedule();
    }

    function start(nextSteps) {
        if (state.started) return;
        if (nextSteps) state.steps = nextSteps;
        if (!state.steps) throw new Error('the visitor path check needs its steps');
        state.started = true;
        state.firstAt = now() + firstRunDelayMs;
        schedule();
        console.log(`[maintenance] visitor path check on: every ${everySeconds()} s, the first in ${Math.round(firstRunDelayMs / 1000)} s`);
    }

    function stop() {
        if (state.timer) clearTimeout(state.timer);
        state.timer = null;
        state.started = false;
    }

    const lastRun = () => (state.runs.length ? state.runs[state.runs.length - 1] : null);

    // ok, warn, down, or unknown when nothing was checked yet or the last run is older than 3 intervals
    function status() {
        const last = lastRun();
        const every = everySeconds();
        let current = 'unknown';
        let note;
        if (!state.started) note = 'The visitor path check is not running';
        else if (!last) note = 'The first check has not run yet';
        else if (now() - Date.parse(last.at) > 3 * every * 1000 + TIMER_MS) note = `Not checked since ${last.at}`;
        else current = last.state;
        return {
            state: current,
            note: note || null,
            checking: !!state.inFlight,
            everySeconds: every,
            nextRunAt: state.started ? new Date(Math.max(dueAt(), now())).toISOString() : null,
            lastRun: last,
            alarms: alarms(),
            faults: faults()
        };
    }

    // the runs as the anomaly detection reads them (detector 'path'): only what the fault rules need
    function runsInput() {
        const last = lastRun();
        return {
            runs: state.runs.map((run) => ({ at: run.at, trigger: run.trigger, steps: run.steps.map((step) => ({ key: step.key, state: step.state, summary: step.summary })) })),
            intervalSeconds: everySeconds(),
            lastRunAt: last ? last.at : null
        };
    }

    // The times in which a check itself found that nothing can be saved, and that ended: [{ from, failed, to }] in ms, from the pass
    // before it (without one, the first failed check) to the first pass after it. failed: when the first failed check was over.
    // realSaves.js uses it: a sign off that was not saved then is part of a fault that is over. Only the database and the test sign
    // off show that. A start screen or questions that gave no answer once say nothing about saving. Kept until the server stops,
    // because these sign offs can stay the newest ones for days
    async function noteFault(run) {
        const at = Date.parse(run.at), save = run.steps.find((step) => step.key === 'save');
        if (run.steps.some((step) => step.state === 'down' && ['db', 'save'].includes(step.key))) {
            if (state.fault) return;
            try { await onFault(); } catch { /* the time counts without it */ }
            state.fault = { from: state.passedAt ?? at, failed: now() };
        } else if (['ok', 'warn'].includes(save.state)) {
            if (state.fault) state.endedFaults = [...state.endedFaults, { ...state.fault, to: at }].slice(-KEEP_FAULTS);
            state.fault = null;
            state.passedAt = at;
        }
    }

    // and with them what is known about the page on the wall (wallPresence.js). It rides along here only: a wall that stopped
    // is no fault of a step, so faults() below never counts it
    function pathInput() {
        if (!getWall) return runsInput();
        let wall;
        try { wall = getWall(); } catch { wall = null; }
        const outage = getOutage();
        return { ...runsInput(), wall, ...(outage ? { outage } : {}) };
    }

    // off when Anomaly detection or its visitor path detector is switched off: then no fault opens an incident either
    function alarms() {
        let settings;
        try { settings = getSettings() || {}; } catch { settings = {}; }
        if (settings.enabled === false) return 'detection-off';
        if ((((settings.detectors || {}).path) || {}).enabled === false) return 'detector-off';
        return 'on';
    }

    // the same rules as the incidents, worked out from memory, so the page shows them even while the database is down
    function faults() {
        if (alarms() !== 'on') return [];
        let sensitivity;
        try { sensitivity = (((getSettings() || {}).detectors || {}).path || {}).sensitivity; } catch { sensitivity = undefined; }
        let quiet;
        try { quiet = getQuiet() || {}; } catch { quiet = {}; }
        return detectPath({ path: runsInput(), health: null, now: now(), sensitivity }).findings
            .map((f) => {
                const fault = { step: f.step, severity: f.severity, title: f.title, since: f.evidence.since, runs: f.evidence.runs };
                // marked as a false alarm: the incidents keep it closed while it keeps failing
                const marked = quiet[`path:fault:${f.step}`];
                return marked ? { ...fault, quiet: true, incidentId: marked.id } : fault;
            });
    }

    // for the page: the steps and how many runs the last 24 hours hold (the timeline reads the saved runs, checksLog.js)
    function overview() {
        return {
            ...status(),
            steps: STEPS.map(({ key, label, needs, uses, blames, own, timed }) => ({ key, label, needs, uses: uses || [], blames, own, timed })),
            runCount: state.runs.length
        };
    }

    return { start, stop, runNow, runFresh, stillAnswers, status, overview, lastRun, pathInput, endedFaults: () => state.endedFaults, alarms, isStarted: () => state.started };
}

// The database stopped answering, or answers again: a check runs at once, so the pages say it now and not at the next regular
// check. Once it is back the anomaly detection looks too, so its incident says that the outage is over when the pages do
const checkAgain = (shows) => runner.runFresh({ trigger: 'database' }, shows);
const watch = createDatabaseWatch({
    // A new connection first, because an old one can be long dead. Without one the open connection is asked too: when only new ones fail
    // (none is free, the password was changed, the line is slow), the sign offs are saved all the time and that is no outage
    ask: async () => {
        const said = await require('./localView').ping({ fresh: true });
        return said.answers || !await runner.stillAnswers() ? said : { answers: true };
    },
    onDown: () => checkAgain((run) => run.steps.some((step) => step.key === 'db' && step.state === 'down')),
    onBack: () => checkAgain((run) => run.steps.every((step) => (step.key === 'db' ? step.state === 'ok' : step.state !== 'down'))).then(() => require('../aiops/engine').runNow({ extra: true })),
    // it comes and goes: the detection may have looked in the bad moments only
    onAnswer: () => require('../aiops/engine').lookAgain()
});

// with the level the detection learned from False alarm answers, the same one the incidents use (engine.js effective())
const runner = createRunner({
    getSettings: () => {
        const learning = require('../aiops/learning');
        return learning.apply(require('../aiops/settings').read(), learning.read());
    },
    getQuiet: () => require('../aiops/engine').quiet(),
    getWall: () => require('./wallPresence').state(),
    isDown: watch.isDown,
    onNoDatabase: watch.pathFailed,
    onDatabase: watch.worked,
    shaky: watch.shaky,
    getOutage: watch.outage,
    onRun: (entry) => require('./checksLog').save(entry),
    // a warning about sign offs that stands now goes on after the fault, so the ones that were not saved by now are read once more
    onFault: () => require('./realSaves').now()
});

const mail = () => probes.mail(require('../email/state').current({ maxAgeMs: require('../aiops/healthRecorder').maxAgeMs('email') })); // the newest login of all
const mailStep = async () => { let timer; await Promise.race([require('../health/checks').lookAgain(), new Promise((late) => { timer = setTimeout(late, probes.STEP_TIMEOUT_MS); })]).finally(() => clearTimeout(timer)); return mail(); }; // it can make a login of up to 15 seconds: then the last answer counts, and the step does not go down
// server.js passes in how it listens; the steps then ask this server the way a kiosk would
function startOnServer({ port, host, cert }) {
    const request = probes.makeRequester({ port, host, cert });
    const healthRecorder = require('../aiops/healthRecorder');
    const openState = require('../serverControl/openState');
    const db = require('../../core/db');
    const save = saveCheck.createSaveCheck({
        save: require('../feedback/routes').saveFeedbackToDatabase,
        withTransaction: db.withTransaction,
        pool: db.sidePool('maintenance', 1),
        readConfig: () => require('../parameters/store').readParametersConfig(),
        validate: require('../feedback/validationRules').validateFeedbackSubmission,
        score: require('../feedback/pledgeSentiment').detectPledgeSentimentRule,
        failedAt: () => require('./realSaves').now().then((saves) => saves.failedAt),
        photoFolders: ['photos', 'processed'].map((name) => require('path').join(require('../../core/paths').UPLOADS, name))
    });
    runner.start({
        start: () => probes.startScreen({ request, openState: () => openState.current(), kioskCheck: healthRecorder.latest('kiosk'), maxAgeMs: healthRecorder.maxAgeMs('kiosk') }),
        db: () => probes.database({ pool: db.sidePool('maintenance', 1) }),
        questions: () => probes.questions({ request }),
        save: ({ trigger }) => save.run({ trigger }),
        mail: mailStep
    });
    watch.start(FIRST_RUN_DELAY_MS);
    require('./wallPresence').start();
    // the first overview after a start then finds its two database connections open
    require('./checksLog').warm();
}

module.exports = { ...runner, startOnServer, mail, mailStep, createRunner, STEPS, FIRST_RUN_DELAY_MS, TIMER_MS, KEEP_RUNS_MS, DEFAULT_EVERY_SECONDS, STEP_GUARD_MS };
// <Jun Kai end>
