// Owner: Role 3, Jun Kai.
// Admin anomaly detection API, mounted at /api/admin/aiops (session required; the settings, run-now and the fixes need a
// system_admin): the engine status with the incident counts, the incidents with their timeline and step-by-step help,
// acknowledge / resolve / verdict, a fix approved on an incident, the busiest programmes, the settings with what each
// sensitivity level means, one check now and a test incident of a chosen kind.
// <Jun Kai start>
const express = require('express');
const auth = require('../../core/auth');
const { logAudit } = require('../../core/audit');
const { changedMeanwhile } = require('../../core/olderPage');
const settings = require('./settings');
const engine = require('./engine');
const { ACTIONS, shownAdvice } = require('./advisor');
const learning = require('./learning');
const detectors = require('./detectors');
const playbooks = require('./playbooks');
const fixes = require('./fixes');
const { touchesSignOff } = require('./incidents');
const { fixRun, closingOf, shownEvents, newestStarted, inOrder } = require('./fixRuns');
const processes = require('./processes');
const testIncidents = require('./testIncidents');
const reliability = require('./reliability');
const settingsReview = require('./settingsReview');
const { startedAt } = require('../maintenance/serverDiagnosis');
const guide = require('../maintenance/guide');

const router = express.Router();
const STATUSES = ['open', 'resolved', 'all'];
const NO_COUNTS = { open: 0, critical: 0, acknowledged: 0, resolvedToday: 0 };

const who = (req) => req.session.user.username;
const idOf = (value) => (/^\d{1,9}$/.test(String(value)) ? Number(value) : null);
const notFound = (res) => res.status(404).json({ success: false, error: 'No incident with that id' });

// a known status wins (the verdict check), a missing table is 503, anything else a plain 500 (the detail goes to the log)
function fail(res, error, what) {
    if (error && error.status) return res.status(error.status).json({ success: false, error: error.message, ...(error.field ? { field: error.field } : {}) });
    if (error && error.missingTable) return res.status(503).json({ success: false, error: engine.MISSING_TABLES });
    if (error && error.forStaff) return res.status(500).json({ success: false, error: error.forStaff }); // the settings file could not be saved
    console.error(`[aiops] could not ${what}: ${error && error.message ? error.message : 'unknown error'}`);
    return res.status(500).json({ success: false, error: `Could not ${what}` });
}

// After a good start the incident closes once a health check sees the kiosk and it has stayed clear for clearAfterMinutes
const confirmMs = (conf) => (Number(conf.healthEverySeconds) || 300) * 1000 + (Number(conf.clearAfterMinutes) || 10) * 60 * 1000;

// The fix on offer for this incident and where it stands (fixes.fixStatus), or null: not on a resolved one and not while
// fixes are switched off. An approval runs whatever KIOSK_AUTOMATION says (a test incident's fix is only recorded).
// runs: its newest 'fix', 'fix-done', 'fix-verified' and 'reopened' events (a run from before the reopening does not count).
function fixOn(incident, conf, runs = {}) {
    if (!incident || incident.status === 'resolved') return null;
    const fix = fixes.describeFix(incident, conf, engine.fixer);
    if (!fix || !fix.offered) return null;
    const status = fixes.fixStatus({ running: fix.running, verifying: fix.verifying, lastFix: runs.fix || null, lastDone: runs.done || null, lastVerified: runs.verified || null, nowMs: Date.now(), confirmMs: confirmMs(conf), sinceMs: runs.reopened ? Date.parse(runs.reopened.at) || 0 : 0 });
    return { ...fix, status, confirmMinutes: Math.round(confirmMs(conf) / 60000) };
}

// <Jun Kai start>
// How far the runs by itself of a fix are on this incident (fixes.fixLimits, from the whole timeline). Read only: the
// fixer checks its own rules.
function limitsOf(incident, fix, events, reopened, conf) {
    const control = require('../serverControl/control');
    return fixes.fixLimits(incident, events, {
        mode: fix.mode, automation: fix.automation, sinceMs: reopened ? Date.parse(reopened.at) || 0 : 0, delayMs: fix.delayMinutes * 60000,
        gapMs: control.START_GAP_MS, lastStartMs: control.lastStartAttempt(), checking: conf.enabled !== false, wanted: engine.kioskWanted()
    });
}
// The same for the list, only for a fix that may run by itself, or null: a timeline that cannot be read says nothing about
// the next run, and the rest of the list still comes
async function listLimits(incident, fix, reopened, conf) {
    if (fix.test || fix.automation !== 'on' || fix.mode === 'ask') return null;
    try { return limitsOf(incident, fix, await engine.store.events(incident.id), reopened, conf); } catch { return null; }
}
// The newest events of a fix for the list. When the newest answer is of a run that was called off (fixes.js), the runs
// that did start are read from the whole timeline, so the run before it stays the newest one. A timeline that cannot be
// read leaves them as they are, and the rest of the list still comes
async function startedOf(id, newest) {
    if (!(newest.done && newest.done.detail && newest.done.detail.notStarted === true)) return newest;
    try { return { ...newest, ...newestStarted(await engine.store.events(id)) }; } catch { return newest; }
}

// For the incident card: the rules the fix runs under (fixes.fixProcedure, plain text) and limitsOf
function fixRules(incident, fix, events, reopened, conf) {
    const gapMs = require('../serverControl/control').START_GAP_MS;
    const { ROUNDS, GAP_MS } = require('./verifyFix');
    const { REMIND_AFTER_MS } = require('./faultMail');
    const procedure = fixes.fixProcedure(fix.key, {
        delayMinutes: fix.delayMinutes, gapMinutes: Math.round(gapMs / 60000), confirmMinutes: fix.confirmMinutes,
        rounds: ROUNDS, roundGapSeconds: Math.round(GAP_MS / 1000), remindMinutes: Math.round(REMIND_AFTER_MS / 60000)
    });
    return { procedure, limits: limitsOf(incident, fix, events, reopened, conf) };
}
// <Jun Kai end>

// The limit line on the chart of a CPU, memory, GPU or disk incident: below it that detector never alarms
function chartFloor(incident) {
    const e = incident && incident.evidence && typeof incident.evidence === 'object' ? incident.evidence : {};
    const table = incident.detector === 'spike' || incident.detector === 'timeOfDay' ? detectors.FLOORS : incident.detector === 'drift' ? detectors.DRIFT_FLOORS : null;
    return table && typeof table[e.metric] === 'number' ? table[e.metric] : null;
}

// GET /api/admin/aiops/status  engine state, detectors, data window and the incident counts (zero only while the table of
// the incidents is not made yet: then there can be none). Any other count that could not be read is an error, so the
// sidebar keeps its number of open incidents and does not say that there are none
router.get('/status', auth.requireAuth, async (req, res) => {
    try {
        const status = engine.getStatus();
        const counts = await engine.counts().catch((error) => {
            if (error.code === 'ER_NO_SUCH_TABLE') return NO_COUNTS;
            throw error;
        });
        res.json({ success: true, status: { ...status, counts, itSupport: settings.contact() } });
    } catch (error) { fail(res, error, 'load the status'); }
});

// GET /api/admin/aiops/incidents?status=open|resolved|all&limit=50&since=<ISO time>  open first, newest first.
// since leaves out the incidents that closed before that time (the open ones are always listed), so a page that
// draws a time window gets every incident of that window instead of only the newest ones
router.get('/incidents', auth.requireAuth, async (req, res) => {
    const status = req.query.status === undefined ? 'open' : String(req.query.status);
    if (!STATUSES.includes(status)) return res.status(400).json({ success: false, error: 'status must be open, resolved or all' });
    const since = req.query.since === undefined ? null : Date.parse(String(req.query.since));
    if (Number.isNaN(since)) return res.status(400).json({ success: false, error: 'since must be a date and time' });
    try {
        const incidents = await engine.store.list({ status, limit: req.query.limit, since });
        // the newest advice, fix and closing of each incident ride along, so the page sees them arrive (the incident row
        // itself does not change). Only a closed incident is asked how it closed
        const ids = incidents.map((i) => i.id);
        const closedIds = incidents.filter((i) => i.status === 'resolved').map((i) => i.id);
        const [advice, fixEvents, doneEvents, verifiedEvents, reopenedEvents, resolvedEvents] = await Promise.all(['advice', 'fix', 'fix-done', 'fix-verified', 'reopened', 'resolved'].map((type) => engine.store.latestEvents(type === 'resolved' ? closedIds : ids, type, true)));
        const conf = settings.read();
        res.json({
            success: true,
            incidents: await Promise.all(incidents.map(async (i) => {
                const newest = await startedOf(i.id, { fix: fixEvents[i.id], done: doneEvents[i.id], verified: verifiedEvents[i.id], reopened: reopenedEvents[i.id], resolved: resolvedEvents[i.id] });
                const fix = fixOn(i, conf, newest);
                return {
                    ...i,
                    test: fixes.isTest(i),
                    signOff: touchesSignOff(i), look: i.status === 'resolved' ? null : engine.lookOf(i),
                    fix: fix ? { key: fix.key, label: fix.label, state: fix.status.state, at: fix.status.at || null, dryRun: !!fix.status.dryRun, check: fix.status.check || null, mode: fix.mode, delayMinutes: fix.delayMinutes, automation: fix.automation, confirmMinutes: fix.confirmMinutes, limits: await listLimits(i, fix, newest.reopened, conf) } : null,
                    fixRun: fixRun(newest),
                    closing: closingOf(i, newest, conf),
                    advice: advice[i.id] ? { at: advice[i.id].at, ...shownAdvice(advice[i.id].detail, i) } : null, // <Jun Kai/> saved rule advice never says "high"
                    adviceBusy: engine.advisor.isBusy(i.id),
                    ...guide.inList(i)
                };
            }))
        });
    } catch (error) { fail(res, error, 'list the incidents'); }
});

// GET /api/admin/aiops/incidents/:id  one incident with its timeline, the step-by-step help and the fix on offer
router.get('/incidents/:id', auth.requireAuth, async (req, res) => {
    const id = idOf(req.params.id);
    if (!id) return notFound(res);
    try {
        const incident = await engine.store.get(id);
        if (!incident) return notFound(res);
        const events = (await engine.store.events(id)).map((e) => (e.type === 'advice' ? { ...e, detail: shownAdvice(e.detail, incident) } : e)); // <Jun Kai/>
        const conf = settings.read();
        const last = (type) => inOrder(events).filter((e) => e.type === type).pop() || null; // <Jun Kai/> as they were written, like the list
        const lastAdvice = last('advice');
        const newest = { ...newestStarted(events), reopened: last('reopened'), resolved: last('resolved') };
        const fix = fixOn(incident, conf, newest);
        if (fix) Object.assign(fix, fixRules(incident, fix, events, newest.reopened, conf)); // <Jun Kai/>
        // burst: for a burst of server errors the part they come from and the one next step (maintenance/burst.js), else null
        const burst = fixes.isTest(incident) ? null : await require('../maintenance/burst').forIncident(incident, events); // <Jun Kai/>
        const help = playbooks.helpFor(incident, lastAdvice ? lastAdvice.detail : null, { fixKey: fix ? fix.key : null, localAi: settings.localAiOn(conf), burst });
        // started: when its newest opening began. The incident file is read for that opening, so the page can compare the two
        // fixKind: a fix exists for this kind of incident even when it is not on offer (switched off, or resolved)
        // guide: the step by step help for a slow database, with its saved steps. They are left out of events for that
        const shown = guide.forIncident(incident, events);
        res.json({ success: true, incident: { ...incident, test: fixes.isTest(incident), fixRun: fixRun(newest), closing: closingOf(incident, newest, conf) }, started: startedAt(incident, events), events: shownEvents(shown.events), guide: shown.guide, burst, help, fix, fixKind: fixes.fixFor(incident), floor: chartFloor(incident) });
    } catch (error) { fail(res, error, 'load the incident'); }
});

// The three admin actions share one shape; the engine answers null for an unknown id
function action(what, run) {
    return async (req, res) => {
        const id = idOf(req.params.id);
        if (!id) return notFound(res);
        try {
            const incident = await run(id, req);
            if (!incident) return notFound(res);
            res.json({ success: true, incident });
        } catch (error) { fail(res, error, what); }
    };
}

// POST /api/admin/aiops/incidents/:id/acknowledge
router.post('/incidents/:id/acknowledge', auth.requireAuth, action('acknowledge the incident', (id, req) => engine.acknowledge(id, who(req))));
// POST /api/admin/aiops/incidents/:id/resolve  { note }
router.post('/incidents/:id/resolve', auth.requireAuth, action('resolve the incident', (id, req) => engine.resolve(id, who(req), (req.body || {}).note)));
// POST /api/admin/aiops/incidents/:id/verdict  (system_admin) { verdict: 'correct' | 'not-useful' | 'false-alarm' }  a verdict
// tunes the detectors, and a false alarm keeps its fault quiet
router.post('/incidents/:id/verdict', auth.requireAdmin, action('save the verdict', (id, req) => engine.setVerdict(id, (req.body || {}).verdict, who(req))));

// POST /api/admin/aiops/incidents/:id/fix  (system_admin) { fix }  starts the fix and answers at once; the result shows
// on the timeline ('fix-done') within about 30 seconds
router.post('/incidents/:id/fix', auth.requireAdmin, async (req, res) => {
    const id = idOf(req.params.id);
    if (!id) return notFound(res);
    try {
        const result = await engine.runFix(id, String((req.body || {}).fix || ''), who(req));
        if (!result) return notFound(res);
        res.json({ success: true, ...result });
    } catch (error) { fail(res, error, 'run the fix'); }
});

// POST /api/admin/aiops/incidents/:id/advice  ask the advisor again (at most every 30 s per incident); it answers in
// the background and the advice shows on the next list
router.post('/incidents/:id/advice', auth.requireAuth, async (req, res) => {
    const id = idOf(req.params.id);
    if (!id) return notFound(res);
    try {
        const incident = await engine.store.get(id);
        if (!incident) return notFound(res);
        if (incident.status === 'resolved') return res.status(400).json({ success: false, error: 'This incident is resolved: there is nothing to advise on' });
        // with AI off the built in rules answer, so the advisor never refuses here
        const result = engine.advisor.request(id, { force: true });
        if (!result.queued && result.reason === 'soon') return res.status(429).json({ success: false, error: 'The advisor was asked a moment ago: wait half a minute' });
        res.json({ success: true, queued: true });
    } catch (error) { fail(res, error, 'ask the advisor'); }
});

// GET /api/admin/aiops/processes?by=cpu|memory  the busiest programmes on this PC right now (empty when they cannot be read)
router.get('/processes', auth.requireAuth, async (req, res) => {
    const by = req.query.by === 'memory' ? 'memory' : 'cpu';
    try {
        const programmes = await processes.top(by);
        res.json({ success: true, by, programmes: settings.localAiOn() ? programmes : processes.withoutAiKeep(programmes) });
    } catch (error) { fail(res, error, 'read the busiest programmes'); }
});

// GET /api/admin/aiops/reliability?days=30  the stored reliability numbers of each UTC day (reliability.js), oldest first,
// with the rules version they were worked out by. Nothing is worked out here: the recorder does that once an hour
router.get('/reliability', auth.requireAuth, async (req, res) => {
    try {
        res.json({ success: true, rulesVersion: reliability.RULES_VERSION, days: await reliability.listDays(req.query.days), recorder: reliability.getState() });
    } catch (error) {
        if (reliability.notMigrated(error)) return res.status(503).json({ success: false, error: 'The reliability tables are missing or old: run npm run db:migrate' });
        fail(res, error, 'read the reliability numbers');
    }
});

// GET /api/admin/aiops/advisor  the advisor's state, its step list and the models Ollama has (empty when it is not
// running, and Ollama is not asked at all while the Local AI models switch is off)
router.get('/advisor', auth.requireAuth, async (req, res) => {
    const status = engine.advisor.getStatus();
    let models = [];
    if (status.localAi) {
        try {
            const response = await fetch(`${status.url}/api/tags`, { signal: AbortSignal.timeout(3000) });
            if (response.ok) models = ((await response.json()).models || []).map((m) => m && m.name).filter((name) => typeof name === 'string');
        } catch { /* Ollama not running: the page offers the saved model only */ }
    }
    res.json({ success: true, advisor: status, actions: ACTIONS, models });
});

// GET /api/admin/aiops/settings  the settings, their defaults and limits, the detector list, what each sensitivity level means, the
// fixes with their modes and how this PC runs programmes (KIOSK_AUTOMATION)
router.get('/settings', auth.requireAuth, (req, res) => {
    const conf = settings.read();
    res.json({
        success: true, settings: conf,
        ...settings.note(), // problem: why these may not be the saved settings, or null
        defaults: settings.DEFAULTS, limits: settings.LIMITS, detectors: settings.DETECTORS, learned: learning.read(),
        levels: detectors.levels(),
        testKinds: testIncidents.testKinds(),
        fixes: Object.entries(fixes.FIXES).map(([key, fix]) => ({ key, label: fix.label, forIncident: fix.forIncident, describe: fix.describe, modes: fix.modes.map((mode) => ({ key: mode, label: fixes.modeLabel(mode, conf) })) })),
        automation: fixes.automationSetting()
    });
});

// POST /api/admin/aiops/settings/review  (system_admin) what a save of this body would change, and the warnings for
// allowed values that leave the kiosk less watched. Saves nothing: the page shows it before the PUT
router.post('/settings/review', auth.requireAdmin, (req, res) => {
    const result = settings.validate(req.body);
    if (result.error) return res.status(400).json({ success: false, error: result.error, field: result.field });
    try {
        res.json({ success: true, ...settingsReview.review(settings.read(), result.settings) });
    } catch (error) { fail(res, error, 'check the settings'); }
});

// PUT /api/admin/aiops/settings  (system_admin) the whole settings object, or only the keys that change
router.put('/settings', auth.requireAdmin, (req, res) => {
    const result = settings.validate(req.body);
    if (result.error) return res.status(400).json({ success: false, error: result.error, field: result.field });
    try {
        // a level the admin saves wins over what the verdicts taught that detector
        const before = settings.read();
        if (changedMeanwhile(res, req.body, before)) return;
        // the same warnings the page showed first, also for a save that did not come from the page
        const { warnings } = settingsReview.review(before, result.settings);
        const changed = settings.DETECTORS.map((x) => x.key).filter((key) => before.detectors[key].sensitivity !== result.settings.detectors[key].sensitivity);
        // both or none: when the levels learned cannot be reset, the file goes back to the bytes it had
        const undo = settings.write(result.settings, { part: Boolean(req.body.seen) });
        let stays = null; // it could not go back, so the new settings count
        try { if (changed.length) learning.resetFor(changed); } catch (error) {
            try { undo(); } catch (stuck) { stays = stuck; }
            if (!stays) throw error;
        }
        engine.applySettings(result.settings);
        logAudit('AIOPS_SETTINGS_UPDATE', who(req), 'aiops', null, req);
        // approving a fix ahead (or taking that back) gets its own Audit Logs line
        for (const [key, mode] of Object.entries(result.settings.fixes)) {
            if (before.fixes[key] !== mode) logAudit(`AIOPS_FIX_MODE_${mode.toUpperCase()}`, who(req), 'aiops', key, req);
        }
        if (before.offerFixes !== result.settings.offerFixes) logAudit(result.settings.offerFixes ? 'AIOPS_FIXES_ON' : 'AIOPS_FIXES_OFF', who(req), 'aiops', null, req);
        // the local AI models switched on or off for the whole app (the advisor, Feedback Reports, System Health)
        if (before.localAi !== result.settings.localAi) logAudit(result.settings.localAi ? 'AIOPS_LOCAL_AI_ON' : 'AIOPS_LOCAL_AI_OFF', who(req), 'aiops', null, req);
        if (stays) return res.status(500).json({ success: false, error: `${stays.message} The detectors you changed are still tuned by your earlier answers.` });
        res.json({ success: true, settings: result.settings, warnings });
    } catch (error) { fail(res, error, 'save the settings'); }
});

// POST /api/admin/aiops/run-now  (system_admin) one check now; result.skipped is 'disabled' while the master switch is off
router.post('/run-now', auth.requireAdmin, async (req, res) => {
    try {
        res.json({ success: true, result: await engine.runNow() });
    } catch (error) { fail(res, error, 'run the check'); }
});

// POST /api/admin/aiops/test-incident  { kind }  one incident with made up numbers, of that kind (GET /settings lists the kinds; no
// kind means CPU), so an admin sees how the page handles it; it closes by itself after 10 minutes (system_admin)
router.post('/test-incident', auth.requireAdmin, async (req, res) => {
    try {
        res.json({ success: true, incident: await engine.openTest(who(req), (req.body || {}).kind) });
    } catch (error) { fail(res, error, 'open the test incident'); }
});

module.exports = router;
// <Jun Kai end>
