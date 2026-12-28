// Owner: Role 3, Jun Kai.
// Fixes the app can do itself on an incident, always with a System Admin's approval: on the incident (Approve), or once in
// the settings ("Automatic", or "Ask, then automatic" after fixDelayMinutes when nobody approved first). Only what is safe and
// already exists elsewhere in the app: starting the kiosk server the way Start kiosk on Server Schedule does.
// KIOSK_AUTOMATION governs what runs by itself, like the policies: off = nothing runs by itself, dry-run = only
// recorded. An approval by hand always runs, like the Start kiosk button on Server Schedule (that setting does not
// stop the button either). A test incident's fix is only recorded, never run. Every run goes on the incident's timeline
// ('fix' when it starts, 'fix-done' with the result) and into Audit Logs. A fix runs by itself at most MAX_AUTO_TRIES times
// on one incident ('fix-stopped' after that), so a fix that does not help never loops.
// <Jun Kai start>
const FIXES = {
    'start-kiosk': {
        label: 'Start the kiosk server',
        forIncident: 'Kiosk server down',
        describe: 'Starts the kiosk server program again, the same start as Start kiosk on Operating Hours. The wall screen gets its pages back in about 30 seconds.',
        modes: ['ask', 'delayed', 'auto'],
        appliesTo: (incident) => incident.detector === 'services' && incident.kind === 'down' && incident.subject === 'kiosk'
    }
};
const MODE_LABELS = { ask: 'Ask first', delayed: 'Ask, then automatic after 5 min', auto: 'Automatic' };
const DELAY_MS = 5 * 60 * 1000;   // "delayed" by default: runs by itself once the incident is this old and nobody approved
const RETRY_MS = 10 * 60 * 1000;  // an automatic run is not tried again on the same incident sooner than this
const MAX_AUTO_TRIES = 2;          // after this many runs by itself on one incident (since it last opened) a person takes over
// test incidents (Send a test incident) start with this; detector 'test' is the single test incident of before 17 Nov 2026
const TEST_PREFIX = 'test:';

const isTest = (incident) => !!incident && (String(incident.fingerprint || '').startsWith(TEST_PREFIX) || incident.detector === 'test');
const fail = (status, message) => Object.assign(new Error(message), { status });

function fixFor(incident) {
    if (!incident) return null;
    for (const [fixKey, fix] of Object.entries(FIXES)) if (fix.appliesTo(incident)) return fixKey;
    return null;
}

function modeOf(settings, fixKey) {
    const fix = FIXES[fixKey];
    const mode = settings && settings.fixes ? settings.fixes[fixKey] : null;
    return fix && fix.modes.includes(mode) ? mode : 'ask';
}

function automationSetting(value = process.env.KIOSK_AUTOMATION) {
    const v = String(value || 'on').toLowerCase();
    return ['off', 'dry-run'].includes(v) ? v : 'on';
}

// the "Ask, then automatic" wait from the settings, in minutes
function delayMinutes(settings) {
    const n = Number(settings && settings.fixDelayMinutes);
    return Number.isFinite(n) && n >= 1 ? n : DELAY_MS / 60000;
}

const modeLabel = (mode, settings) => (mode === 'delayed' ? `Ask, then automatic after ${delayMinutes(settings)} min` : MODE_LABELS[mode]);

// Whether an automatic run is due now: "auto" at once, "delayed" once the incident has been open for delayMs since it
// opened or last opened again (sinceMs); never twice within RETRY_MS on one incident, never on a test incident, and only
// while the incident is open (Acknowledge = someone is on it, so nothing runs by itself)
function autoDue(incident, mode, nowMs, lastTriedMs, { delayMs = DELAY_MS, sinceMs = 0 } = {}) {
    if (!incident || isTest(incident) || incident.status !== 'open') return false;
    if (mode !== 'auto' && mode !== 'delayed') return false;
    if (lastTriedMs && nowMs - lastTriedMs < RETRY_MS) return false;
    if (mode === 'delayed') return nowMs - Math.max(Date.parse(incident.opened_at) || 0, sinceMs || 0) >= delayMs;
    return true;
}

// A run whose 'fix' event the read guard gave up (core/readGuard.js) starts nothing, but MySQL had got the event, so
// it can land on the timeline later. The fixer then adds a 'fix-done' with notStarted: true and these words. Such a
// run was never started: it is no try and no start, here, in fixRuns.js, on the page and in the emails.
const NOT_STARTED = 'Not started: the database did not save the record of the start in time';
const calledOff = (events) => new Set((events || []).filter((e) => e && e.type === 'fix-done' && e.detail && e.detail.notStarted === true && e.detail.attempt).map((e) => e.detail.attempt));

// The real starts on an incident's timeline since it last opened (sinceMs): a test or a dry run started nothing, and
// neither did a run that was called off. runs counts the ones that ran by itself. The fixer and the incident card both
// count with this, so they agree.
function triesOf(events, sinceMs = 0) {
    const off = calledOff(events);
    const starts = (events || []).filter((e) => e && e.type === 'fix' && (Date.parse(e.at) || 0) >= sinceMs && e.detail && !e.detail.test && !e.detail.dryRun && !off.has(e.detail.attempt));
    return { newest: starts[starts.length - 1] || null, runs: starts.filter((e) => e.detail.automatic).length };
}

// How far the runs by itself on one incident are, from its full timeline, for the incident card. Read only: the fixer
// decides with its own checks (above), and these add to them, so notBefore is the earliest time, never a promise.
// tries left, and notBefore only while a run by itself can still come: automation on, an automatic mode, and not a test.
// stop says what holds such runs back: 'acknowledged', 'tries' (none left), 'off' (checking: no checks run, so no fix
// either) or 'closed' (wanted: Operating Hours keep the kiosk closed). lastStartMs: the last kiosk start of any kind.
function fixLimits(incident, events, { mode, automation, sinceMs = 0, delayMs = DELAY_MS, gapMs = 5 * 60 * 1000, lastStartMs = 0, checking = true, wanted = true } = {}) {
    const { newest, runs } = triesOf(events, sinceMs);
    const left = Math.max(0, MAX_AUTO_TRIES - runs);
    const out = { max: MAX_AUTO_TRIES, used: Math.min(runs, MAX_AUTO_TRIES), left, notBefore: null };
    if (automation !== 'on' || (mode !== 'auto' && mode !== 'delayed') || !incident || isTest(incident)) return out;
    const stop = incident.status !== 'open' ? 'acknowledged' : !left ? 'tries' : !checking ? 'off' : !wanted ? 'closed' : null;
    if (stop) return { ...out, stop };
    let at = lastStartMs ? lastStartMs + gapMs : 0;
    if (mode === 'delayed') at = Math.max(at, Math.max(Date.parse(incident.opened_at) || 0, sinceMs || 0) + delayMs);
    if (newest) at = Math.max(at, (Date.parse(newest.at) || 0) + (newest.detail.automatic ? RETRY_MS : gapMs));
    out.notBefore = at ? new Date(at).toISOString() : null;
    return out;
}

// What a fix does and the rules it runs under, as plain text for the incident card ("How this fix works"). Plain data:
// nothing reads it to decide anything, and every rule in it is one the code above or the module named already checks.
// n: the numbers that live elsewhere, passed in by the route so the text follows them: delayMinutes (settings),
// gapMinutes (serverControl START_GAP_MS), confirmMinutes (the routes' confirmMs), rounds and roundGapSeconds
// (verifyFix.js), remindMinutes (faultMail.js).
const PROCEDURES = {
    'start-kiosk': (n) => ({
        runsOn: 'Kiosk server down: the health checks cannot reach the kiosk server.',
        who: 'A System Admin, with Approve and start on the incident. It runs by itself only when a System Admin chose "Automatic" or "Ask, then automatic" for it in Detection settings.',
        byHand: [
            'The incident is not resolved, and Offer fixes is on in Detection settings.',
            'The same fix is not already running or being checked on this incident.',
            'A test incident only records the approval. Nothing is started.'
        ],
        byItself: [
            'KIOSK_AUTOMATION is on on this PC (dry-run only records what would run, off runs nothing by itself).',
            '"Automatic" runs at the next check. "Ask, then automatic" waits ' + n.delayMinutes + ' minutes after the incident opened (or opened again) for an approval first.',
            'The incident is open. Acknowledge means someone is on it, so nothing runs by itself after that.',
            'Operating Hours do not keep the kiosk closed now. Close kiosk still counts as wanted, because the kiosk server keeps running then.',
            'The kiosk server is still not running when the run is due.',
            'No kiosk server start in the last ' + n.gapMinutes + ' minutes, from this fix, an approval or Operating Hours.',
            'Not a test incident.'
        ],
        steps: [
            'Checks the kiosk server once, so the record shows what was broken.',
            'Starts the kiosk server program, the same start as Start kiosk on Operating Hours.',
            'Writes the start and its result on the incident timeline, and the start in Audit Logs.'
        ],
        check: 'After a good start it asks the kiosk server ' + n.rounds + ' times, ' + n.roundGapSeconds + ' seconds apart, whether it answers and serves the wall page and its data, then makes one test sign off that is undone and sends no email. It counts as worked once the wall page and its data load. The incident closes once the health checks see the kiosk too, usually within ' + n.confirmMinutes + ' minutes.',
        timeLimit: 'A start with no answer after ' + (NO_ANSWER_MS / 60000) + ' minutes counts as failed.',
        tries: 'Runs by itself at most ' + MAX_AUTO_TRIES + ' times on one incident, counted since it last opened. Approvals do not count.',
        wait: 'At least ' + (RETRY_MS / 60000) + ' minutes between two runs by itself on the same incident.',
        givesUp: 'After ' + MAX_AUTO_TRIES + ' runs by itself that did not fix it, the timeline and Audit Logs say a person has to take over. Approve and start still works. When Fault emails is on, every active admin with an email address got an email when the fault opened, and a reminder follows ' + n.remindMinutes + ' minutes later unless someone acknowledges the incident.',
        undo: 'None. Starting a kiosk server that is down changes no visitor data and no setting, so there is nothing to undo.'
    })
};

function fixProcedure(fixKey, numbers) {
    return PROCEDURES[fixKey] ? PROCEDURES[fixKey](numbers) : null;
}

// store: the incident store; settings(): the aiops settings; actions: { fixKey: async () => ({ success, message|error }) };
// lastAttempt() / noteAttempt(): the kiosk start record shared with the policies (serverControl/control.js); gapMs (a
// number or a function): no automatic start sooner than this after any start; automation(): 'on' | 'off' | 'dry-run';
// stillNeeded: { fixKey: async () => boolean }, asked before an automatic run (the kiosk may be up again before its
// incident closes); allowAuto(): false while automatic runs must wait (the policies keep the kiosk off); audit(action, by, id).
// verifiers: for a fix key, { before, after } of verifyFix.js. A fix that has one is checked once before it starts and,
// after a good start, in rounds against the fixed server ('fix-verified' on the timeline and in Audit Logs).
function createFixer({ store, settings, actions, lastAttempt = () => 0, noteAttempt = () => {}, gapMs = 5 * 60 * 1000, automation = automationSetting, stillNeeded = {}, allowAuto = () => true, audit = () => {}, now = () => new Date(), verifiers = {} }) {
    const running = new Map(); // incident id -> fix key while its start is being checked (up to 30 s)
    const verifying = new Set(); // incident ids whose fixed server is being checked (about 40 s)
    const tried = new Map();   // incident id -> ms of the last automatic run
    const unsettled = new Map(); // incident id -> the runs that were called off and are not on the timeline as that yet
    let attempts = 0;          // with the start time, the attempt id that ties a run's events together
    const iso = () => now().toISOString();
    const gap = () => (typeof gapMs === 'function' ? gapMs() : gapMs);
    const record = (action, by, id) => {
        try { audit(action, by, id); } catch (error) { console.warn(`[aiops] audit ${action} failed: ${error.message}`); }
    };

    // Starts the fix and answers at once; the result arrives on the timeline as 'fix-done'
    async function run(id, fixKey, by, { automatic = false } = {}) {
        const incident = await store.get(id);
        if (!incident) return null;
        if (incident.status === 'resolved') throw fail(400, 'This incident is resolved: there is nothing to fix');
        if (!FIXES[fixKey] || fixFor(incident) !== fixKey) throw fail(400, 'This fix does not apply to this incident');
        // a test incident follows the Offer fixes switch like a real one, but its fix only goes on its history
        const test = isTest(incident);
        if ((settings() || {}).offerFixes === false) throw fail(409, 'Fixes are switched off in the incident settings');
        if (running.has(incident.id)) throw fail(409, 'This fix is already running');
        // a second start now would restart the server the checks are reading, from another tab or a direct request
        if (verifying.has(incident.id)) throw fail(409, 'A fix is still being checked');
        // only a run by itself asks KIOSK_AUTOMATION; an admin's approval is a press of Start kiosk
        const mode = automatic ? automation() : 'on';
        if (!test && mode === 'off') throw fail(409, 'This PC does not start programmes by itself (KIOSK_AUTOMATION=off in backend/.env), so nothing runs without an approval');
        if (automatic) tried.set(incident.id, now().getTime());
        const dryRun = !test && mode === 'dry-run';
        // the lock goes on before the first await, so a second call that arrives meanwhile gets "already running"
        running.set(incident.id, fixKey);
        const attempt = `${now().getTime().toString(36)}-${(++attempts).toString(36)}`;
        let saved = false;
        try {
            await store.addEvent(incident.id, 'fix', { fix: fixKey, by, automatic, test, dryRun, attempt }, iso());
            saved = true;
            record(automatic ? 'AIOPS_INCIDENT_FIX_AUTO' : 'AIOPS_INCIDENT_FIX', by, incident.id);
            if (test || dryRun) {
                const message = test ? 'Test incident: nothing was run' : 'Dry run: nothing was started (KIOSK_AUTOMATION=dry-run)';
                await store.addEvent(incident.id, 'fix-done', { fix: fixKey, ok: true, message, test, dryRun, attempt }, iso());
                running.delete(incident.id);
                return { started: true, done: true, test, dryRun };
            }
        } catch (error) {
            running.delete(incident.id);
            // The 'fix' event was given up after MySQL had got it (sent), so it can still land. Nothing is started
            // without it, and the run is kept as called off until settle() finds the event.
            if (!saved && error && error.sent === true) {
                unsettled.set(incident.id, [...(unsettled.get(incident.id) || []), { attempt, fix: fixKey, triedAt: automatic ? tried.get(incident.id) : null, at: iso() }]);
            }
            throw error;
        }
        noteAttempt(now().getTime());
        const verifier = verifiers[fixKey] || null;
        let before = null;
        let started = false;
        Promise.resolve()
            .then(async () => { if (verifier) before = await verifier.before().catch(() => null); })
            .then(() => actions[fixKey]())
            .then((result) => {
                started = !!(result && result.success);
                return store.addEvent(incident.id, 'fix-done', { fix: fixKey, ok: started, message: String((result && (result.message || result.error)) || '').slice(0, 300), attempt, ...(result && result.joined ? { joined: true } : {}) }, iso());
            })
            // sent: the result itself was given up while the check still ran, and MySQL has got it, so it still lands. A
            // second line would call a start that went through a failed one
            .catch((error) => (error && error.sent === true ? null : store.addEvent(incident.id, 'fix-done', { fix: fixKey, ok: false, message: String(error && error.message ? error.message : error).slice(0, 300), attempt }, iso())))
            .catch((error) => console.warn(`[aiops] could not record the fix result of incident ${incident.id}: ${error.message}`))
            .finally(() => {
                running.delete(incident.id);
                if (verifier && started) verify(incident.id, fixKey, by, verifier, before, attempt);
            });
        return { started: true, done: false };
    }

    // After a good start: the rounds against the fixed server, then one 'fix-verified' event with the before round,
    // the rounds and the three outcomes (action, service, wall)
    async function verify(id, fixKey, by, verifier, before, attempt) {
        verifying.add(id);
        try {
            const outcome = await verifier.after(true);
            await store.addEvent(id, 'fix-verified', { fix: fixKey, before, ...outcome, attempt }, iso());
            record(outcome.ok ? 'AIOPS_INCIDENT_FIX_VERIFIED' : 'AIOPS_INCIDENT_FIX_NOT_VERIFIED', by, id);
        } catch (error) {
            console.warn(`[aiops] could not check the fix of incident ${id}: ${error.message}`);
        } finally {
            verifying.delete(id);
        }
    }

    // True when the runs by itself on this incident since it last opened reached MAX_AUTO_TRIES. The count comes from the
    // timeline, so a restart of the admin server does not start it again. The first time, one 'fix-stopped' event and an
    // audit line say that a person has to take over (Approve still works, and the fault email's reminder still goes out).
    // A timeline that cannot be read counts as used up, so a broken read never means endless runs.
    // Also true while a start on the timeline is too recent to run again: an automatic one within RETRY_MS, an approved
    // one within the shared gap. That record outlives a restart of the admin server in the middle of a fix, when this
    // process has no lock, no `tried` entry and no start record of its own.
    async function triesUsed(id, fixKey, sinceMs) {
        if (typeof store.events !== 'function') return false;
        let events;
        try { events = await store.events(id); } catch (error) { console.warn(`[aiops] could not read the fix tries of incident ${id}: ${error.message}`); return true; }
        const since = (e) => (Date.parse(e && e.at) || 0) >= sinceMs;
        const { newest, runs } = triesOf(events, sinceMs);
        if (newest && now().getTime() - (Date.parse(newest.at) || 0) < (newest.detail.automatic ? RETRY_MS : gap())) return true;
        // a dry run starts nothing, so it is written down once for each time the incident opened, in the order of the events
        if (automation() === 'dry-run' && [...events].sort((a, b) => a.id - b.id).reduce((ran, e) => e.type !== 'reopened' && (ran || !!(e.detail && e.detail.dryRun)), false)) return true;
        if (runs < MAX_AUTO_TRIES) return false;
        if (!(events || []).some((e) => e && e.type === 'fix-stopped' && since(e))) {
            await store.addEvent(id, 'fix-stopped', { fix: fixKey, tries: runs }, iso());
            record('AIOPS_INCIDENT_FIX_STOPPED', 'automatic (approved in Settings)', id);
            console.warn(`[aiops] incident ${id}: ${FIXES[fixKey].label} ran by itself ${runs} times and did not fix it, so a person has to take over`);
        }
        return true;
    }

    // The runs that were called off, once a check reaches the database again. One whose 'fix' event did land gets a
    // 'fix-done' that says nothing was started, dated when it was called off, and no audit line, because there was no
    // start. Its time is then no longer held against the next run by itself (the run before it was 10 minutes or more
    // earlier, or it would not have been due), so the real start can come in the same sweep. A run stays here until
    // its event is found or its incident is closed, and when the 'fix-done' cannot be written it is tried again at the
    // next check.
    async function settle() {
        if (typeof store.events !== 'function') return;
        const open = new Set((await store.listOpen()).map((incident) => incident.id));
        for (const [id, runs] of [...unsettled]) {
            const events = await store.events(id);
            const has = (type, attempt) => events.some((e) => e && e.type === type && e.detail && e.detail.attempt === attempt);
            for (const run of [...runs]) {
                if (!has('fix', run.attempt)) continue;
                if (!has('fix-done', run.attempt)) await store.addEvent(id, 'fix-done', { fix: run.fix, ok: false, notStarted: true, message: NOT_STARTED, attempt: run.attempt }, run.at);
                runs.splice(runs.indexOf(run), 1);
                // only while no later run by itself has been tried on this incident
                if (run.triedAt !== null && tried.get(id) === run.triedAt) tried.delete(id);
            }
            if (!runs.length || !open.has(id)) unsettled.delete(id);
        }
    }

    // After every check: the fixes an admin made automatic in the settings. The policies' own start counts too, so the
    // two never start the kiosk within gapMs of each other.
    async function sweep() {
        if (unsettled.size) await settle();
        const conf = settings() || {};
        if (conf.offerFixes === false || automation() === 'off' || !allowAuto()) return 0;
        const nowMs = now().getTime();
        let started = 0;
        const candidates = (await store.listOpen()).filter((incident) => fixFor(incident) && !running.has(incident.id) && !verifying.has(incident.id));
        if (!candidates.length) return 0;
        // a reopened incident waits again and gets its tries again: both count from its newest reopening
        const reopened = typeof store.latestEvents === 'function'
            ? await store.latestEvents(candidates.map((incident) => incident.id), 'reopened').catch(() => ({}))
            : {};
        const delayMs = delayMinutes(conf) * 60000;
        for (const incident of candidates) {
            const fixKey = fixFor(incident);
            const sinceMs = reopened[incident.id] ? Date.parse(reopened[incident.id].at) || 0 : 0;
            if (!autoDue(incident, modeOf(conf, fixKey), nowMs, tried.get(incident.id), { delayMs, sinceMs })) continue;
            if (nowMs - lastAttempt() < gap()) continue;
            // already better (the incident closes at the next checks): nothing to run, nothing to record
            if (stillNeeded[fixKey] && !(await Promise.resolve().then(stillNeeded[fixKey]).catch(() => false))) continue;
            if (await triesUsed(incident.id, fixKey, sinceMs)) continue;
            try {
                await run(incident.id, fixKey, 'automatic (approved in Settings)', { automatic: true });
                started++;
            } catch (error) {
                console.warn(`[aiops] automatic fix on incident ${incident.id} did not start: ${error.message}`);
            }
        }
        return started;
    }

    return { run, sweep, isRunning: (id) => running.has(Number(id)), isVerifying: (id) => verifying.has(Number(id)) };
}

// Where the fix of one incident stands, from its newest 'fix' and 'fix-done' events ({ at, detail }):
// offer   nothing ran yet (or a start long enough ago that did not close the incident: `last` says when)
// running started, the answer is not in yet (up to 30 s; a start with no answer after 2 minutes counts as failed)
// started the start went through; the incident closes by itself once the next health checks see the kiosk (confirmMs)
// failed  the start is recorded as failed, with the reason, or no answer to it was recorded
// After a good start, check says what the rounds against the fixed server found (verifyFix.js): checking while they run,
// then verified or not-verified with the three outcomes. It is null when no check ran (a fix without one, or the admin
// server restarted during it), and the page then waits for the health checks as before.
// sinceMs: when the incident last reopened. A run from before it belongs to the earlier episode, so it does not count
// here (the timeline still shows it), and a reopened incident is on offer again instead of showing the old result.
const NO_ANSWER_MS = 2 * 60 * 1000;
function fixStatus({ running = false, lastFix = null, lastDone = null, lastVerified = null, verifying = false, nowMs = Date.now(), confirmMs = 15 * 60 * 1000, sinceMs = 0 } = {}) {
    const ms = (event) => (event ? Date.parse(event.at) || 0 : 0);
    if (ms(lastFix) < sinceMs) lastFix = null;
    if (ms(lastDone) < sinceMs) lastDone = null;
    if (ms(lastVerified) < sinceMs) lastVerified = null;
    // a run that was called off before anything started is no run: without a newer one the fix is on offer
    if (lastDone && lastDone.detail && lastDone.detail.notStarted === true) {
        if (lastFix && lastFix.detail && lastFix.detail.attempt === lastDone.detail.attempt) lastFix = null;
        lastDone = null;
    }
    const check = () => fixCheck(lastDone, lastVerified, verifying);
    const fixDetail = (lastFix && lastFix.detail) || {};
    const who = { by: fixDetail.by || null, automatic: !!fixDetail.automatic };
    const pending = lastFix && ms(lastFix) > ms(lastDone);
    if (running || (pending && nowMs - ms(lastFix) < NO_ANSWER_MS)) return { state: 'running', at: lastFix ? lastFix.at : null, ...who };
    if (pending) return { state: 'failed', at: lastFix.at, ...who, message: 'No answer was recorded: the server may have restarted during the start', test: false, dryRun: false };
    if (!lastDone) return { state: 'offer' };
    const done = lastDone.detail || {};
    const result = { at: lastDone.at, ...who, message: String(done.message || ''), test: !!done.test, dryRun: !!done.dryRun };
    if (!done.ok) return { state: 'failed', ...result };
    // the last thing that is known about the wall page is that it does not load. Nothing looks at it again while the kiosk is closed,
    // so this stays the result, however long ago the start was
    const c = check(), wallBroken = !!c && c.state === 'not-verified' && c.service === true && c.wall === false;
    if (nowMs - ms(lastDone) < confirmMs || wallBroken) return c ? { state: 'started', ...result, check: c } : { state: 'started', ...result };
    // a test or a dry run started nothing, so there is no start that "did not bring it back"
    return result.test || result.dryRun ? { state: 'offer' } : { state: 'offer', last: result };
}

// The level of proof a 'fix-verified' record reached (verifyFix.js): worked out from its outcomes, so a record from
// before the levels gets one too, and level 4 only with the passed test sign off that backs it
function fixLevel(v) {
    const base = v.wall ? 3 : v.service ? 2 : v.action ? 1 : 0;
    return base === 3 && Number(v.level) === 4 && v.path && v.path.ok === true ? 4 : base;
}

// What the check after the fix lastDone found, from its 'fix-verified' event, as described above fixStatus
function fixCheck(lastDone, lastVerified, verifying = false) {
    const ms = (event) => (event ? Date.parse(event.at) || 0 : 0);
    if (verifying) return { state: 'checking' };
    if (!lastDone || !lastVerified || ms(lastVerified) < ms(lastDone)) return null;
    // the checks count only for the run they followed; records from before attempt ids go by time alone
    const run = (lastDone.detail || {}).attempt;
    const v = lastVerified.detail || {};
    if (run && v.attempt && run !== v.attempt) return null;
    if (typeof v.ok !== 'boolean') return null; // a damaged result is no result
    const path = v.path && typeof v.path === 'object' ? { ok: v.path.ok === true, reason: v.path.reason ? String(v.path.reason) : null } : null;
    return { state: v.ok ? 'verified' : 'not-verified', action: !!v.action, service: !!v.service, wall: !!v.wall, level: fixLevel(v), path, rounds: Array.isArray(v.rounds) ? v.rounds.length : 0, wanted: Number(v.wanted) || 0, at: lastVerified.at };
}

// What the page needs to show a fix on one incident
function describeFix(incident, settings, fixer) {
    const fixKey = fixFor(incident);
    if (!fixKey) return null;
    const fix = FIXES[fixKey];
    return {
        key: fixKey, label: fix.label, describe: fix.describe, mode: modeOf(settings, fixKey), delayMinutes: delayMinutes(settings),
        offered: (settings || {}).offerFixes !== false,
        running: fixer ? fixer.isRunning(incident.id) : false,
        verifying: fixer && fixer.isVerifying ? fixer.isVerifying(incident.id) : false,
        test: isTest(incident), automation: automationSetting()
    };
}

module.exports = { FIXES, MODE_LABELS, DELAY_MS, RETRY_MS, MAX_AUTO_TRIES, TEST_PREFIX, isTest, fixFor, modeOf, automationSetting, delayMinutes, modeLabel, autoDue, createFixer, fixStatus, fixCheck, describeFix, triesOf, fixLimits, fixProcedure, NO_ANSWER_MS, NOT_STARTED, calledOff };
// <Jun Kai end>
