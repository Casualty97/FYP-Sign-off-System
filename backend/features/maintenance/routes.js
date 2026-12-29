// Owner: Role 3, Jun Kai.
// Maintenance & Diagnostics API, mounted at /api/admin/maintenance (session required): the visitor path check's state
// for the header dot, the page overview with the timeline's health checks, the disk prediction and the visitor outlook, the timeline's
// CPU, Memory, GPU and Disk lanes, the incident file, and Check now.
// <Jun Kai start>
const express = require('express');
const auth = require('../../core/auth');
const requestLimit = require('../../core/requestLimit');
const runner = require('./runner');
const checksLog = require('./checksLog');
const predict = require('./predict');
const outlook = require('./outlook');
const incidentFile = require('./incidentFile');
const investigation = require('./investigation');
const impact = require('./impact');
const serverDiagnosis = require('./serverDiagnosis');
const incidentEvidence = require('./incidentEvidence');
const staffGuidance = require('./staffGuidance');
const playback = require('./playback');
const resources = require('./resources');
// the newest kiosk server check and the opening hours: the page names a kiosk server that does not answer even when no
// incident is open
const { kioskServer } = require('./kioskStatus');
const readiness = require('./readiness');
const wallPresence = require('./wallPresence');
const { logAudit } = require('../../core/audit');
const windows = require('./windows'); // <Jun Kai/>
const archiveRoom = require('./archiveRoom');
const localView = require('./localView');
const { createOneRead } = require('./oneRead');
const policyChanges = require('../serverControl/policyChanges');

const router = express.Router();

// The kiosk server only feeds the wall screen of this PC. The tablets use the main server, so the visitor path check
// keeps passing while the kiosk server is stopped. Its open incident therefore rides along with the status, and the
// page, the header button and the sign-in landing count it as a fault. null when there is none, when it is a test
// incident, or when the incidents cannot be read within KIOSK_DOWN_WAIT_MS (the status must never wait on a database
// that hangs).
// One look at a time, shared by the requests that come while it is out: during a hang every new one would hold one more
// connection of the main pool.
// The same look counts the other open incidents that concern the sign off and are still found (openFaults), so the header
// button on every page can say so while the sign off itself works. null when they could not be read, which is not the same
// as none: the page then says that it could not be read.
const KIOSK_DOWN_WAIT_MS = 1500;
const oneRead = createOneRead({ waitMs: KIOSK_DOWN_WAIT_MS });
const openIncidents = async () => {
    const seen = await oneRead('open incidents', async () => {
        const engine = require('../aiops/engine');
        const { isTest } = require('../aiops/fixes'), { touchesSignOff } = require('../aiops/incidents');
        const open = (await engine.store.list({ status: 'open', limit: 100 })).filter((i) => !isTest(i));
        const incident = open.find((i) => i.detector === 'services' && i.kind === 'down' && i.subject === 'kiosk');
        const wall = open.find((i) => i.fingerprint === 'path:fault:wall');
        const others = open.filter((i) => i !== incident && touchesSignOff(i) && engine.lookOf(i) === 'found');
        // nobody looks for this fault now (quiet hours, detection off): then the newest System Health check decides
        const look = incident && engine.lookOf(incident), known = look && (look !== 'old' || kioskServer().answers === false);
        // gone: the detection did not find it any more, and no newer System Health check found it down again
        return { kioskDown: known ? { id: incident.id, since: incident.opened_at, gone: look === 'gone' && kioskServer().answers !== false } : null, openFaults: others.length, wallId: wall ? wall.id : null };
    });
    return seen || { kioskDown: null, openFaults: null, wallId: null };
};

// A "Kiosk server down" incident that was marked as a false alarm stays closed while the kiosk server keeps failing
// (the detection keeps that fault quiet). The page then still says that the kiosk server is down and who marked it.
// { id, by, at } of that incident, or null.
function quietMark(fingerprint) {
    try {
        const marked = require('../aiops/engine').quiet()[fingerprint];
        return marked ? { id: marked.id, by: marked.by || null, at: marked.at || null } : null;
    } catch {
        return null;
    }
}
const kioskQuiet = () => quietMark('services:down:kiosk');

// what is known about the page on the wall, its open incident and its false alarm mark
const wallNow = (open) => ({ ...wallPresence.state(), incidentId: open.wallId, quiet: quietMark('path:fault:wall') });

const openNow = () => { try { return require('../serverControl/openState').current(); } catch { return null; } };
// whether a System Admin said that the kiosk stays closed (Keep it closed). Only asked while no policy opens it again
const closedMeant = (open) => { if (!open || open.open || open.opensAt) return null; try { return Boolean((policyChanges.pending() || {}).kept); } catch { return false; } };

// The tablets as they are now: the newest round of System Health can be minutes old, and the band must not say that
// visitors can sign off while the map beside it shows every tablet offline. null when the database does not answer in time
const tabletsNow = () => oneRead('tablets', () => require('../health/checks').checkTablets());

// what this state of the path check may claim (readiness.js)
async function withReadiness(status) {
    const [tablets, saves] = await Promise.all([tabletsNow(), require('./realSaves').now(runner.endedFaults())]), now = Date.now();
    let hours = null;
    try { hours = readiness.hoursOf(require('../serverControl/openState').policiesInForce(), now); } catch { /* no hours are known */ }
    const open = openNow();
    return { ...status, readiness: readiness.decide({ status, open, meant: closedMeant(open), hours, tablets, saves, now }) };
}

// GET /api/admin/maintenance/status  ok, warn, down or unknown, the last run, when the next one is due and readiness
router.get('/status', auth.requireAuth, async (req, res) => {
    const [status, open] = await Promise.all([withReadiness(runner.status()), openIncidents()]);
    res.json({ success: true, status: { ...status, kioskDown: open.kioskDown, openFaults: open.openFaults, wall: wallNow(open), kioskQuiet: kioskQuiet(), kioskServer: kioskServer() } });
});

// GET /api/admin/maintenance/overview  the status plus the steps, the checks of the past 7 days (week), the same 7 days
// in 3 hour blocks for the timeline (line), the disk prediction (disk) and the sign off time, visitors and answer time
// outlook (outlook). Each is null while the database cannot
// answer, so the page shows no made-up number. While the kiosk is closed now, visitors says 'closed' (outlook.closedNow)
router.get('/overview', auth.requireAuth, async (req, res) => {
    const [now, week, line, disk, ahead, open] = await Promise.all([
        withReadiness(runner.overview()),
        checksLog.week().catch(() => null),
        checksLog.line().catch(() => null),
        predict.current().catch(() => null),
        outlook.current().catch(() => null),
        openIncidents()
    ]);
    const shown = ahead ? { ...ahead, visitors: outlook.closedNow(ahead.visitors, openNow(), Date.now()) } : ahead;
    res.json({ success: true, overview: { ...now, week, line, disk, outlook: shown, kioskDown: open.kioskDown, openFaults: open.openFaults, wall: wallNow(open), kioskQuiet: kioskQuiet(), kioskServer: kioskServer() } });
});

// GET /api/admin/maintenance/local  what can still be shown while the database does not answer (localView.js): the
// newest server readings from disk, the path check and the kiosk server check from memory, whether the database
// answers now, the names of what cannot be read without it, and how many audit entries wait on this PC. Read only.
// Nothing of the request is used, so the request cannot choose what is read.
router.get('/local', auth.requireAuth, async (req, res) => {
    res.json({ success: true, local: { ...await localView.build(), itSupport: require('../aiops/settings').contact() } });
});

// <Jun Kai start>
// GET /api/admin/maintenance/windows?hours=1|2|4  the recommended maintenance window of the next 7 days
// (windows.js). Recommends only. fill (the fields of a dated Stop policy for the quiet slot) is only sent to a System
// Admin while the policies set the opening hours; saving it is the normal Operating Hours save
router.get('/windows', auth.requireAuth, async (req, res) => {
    const hours = Number(req.query.hours || 2);
    if (!windows.SIZES.includes(hours)) return res.status(400).json({ success: false, error: 'hours must be 1, 2 or 4' });
    const now = Date.now();
    let list = null;
    let hoursKnown = false;
    try {
        const openState = require('../serverControl/openState');
        list = openState.policiesInForce();
        hoursKnown = openState.hoursKnown();
    } catch { list = null; }
    let archiveRuns = null;
    let archiveOn = false;
    try {
        const settingsReview = require('../archive/settingsReview');
        const { settings, problem } = require('../archive/visitorSettings').forRun();
        if (problem) throw new Error(problem); // the runs are not known then
        const auto = settings.automatic;
        archiveOn = !!(auto && auto.enabled);
        archiveRuns = archiveOn ? settingsReview.nextRuns(auto, require('../archive/visitorRunner').readAutomationState(), new Date(now)) : [];
    } catch { archiveRuns = null; }
    const [rows, disk] = await Promise.all([windows.rows().catch(() => null), predict.current().catch(() => null)]);
    const evidence = rows ? windows.evidenceByHour({ ...rows, now: rows.at }) : null;
    const answer = windows.recommend({ now, hours, list, hoursKnown, evidence: rows && rows.snaps ? evidence : null, archiveRuns, archiveOn, disk, tickMs: require('../archive/settingsReview').TICK_MINUTES * 60 * 1000 });
    const admin = !!(req.session && req.session.user && req.session.user.role === 'system_admin');
    if (!admin) answer.quiet = answer.quiet.map((q) => ({ ...q, fill: null }));
    res.json({ success: true, windows: { ...answer, records: rows ? 'read' : 'unreadable' } });
});
// GET /api/admin/maintenance/archive-room  what an archive with the Archive page's current settings would change on
// the project drive the disk forecast measures (archiveRoom.js): measured photo and zip sizes and the full date
// before and after. System Admin only, like the archive preview. Reads only, never starts a run.
router.get('/archive-room', auth.requireAuth, auth.requireAdmin, async (req, res) => {
    const room = await archiveRoom.current().catch(() => null);
    if (!room) return res.status(503).json({ success: false, error: 'The archive sizes could not be read just now.' });
    res.json({ success: true, room });
});
// <Jun Kai end>

// GET /api/admin/maintenance/playback?from=&to=  what was saved in a stretch of up to 24 hours (times in epoch
// milliseconds), for the playback of the live twin
router.get('/playback', auth.requireAuth, async (req, res) => {
    const want = playback.span(req.query);
    if (want.error) return res.status(400).json({ success: false, error: want.error });
    try {
        res.json({ success: true, playback: await playback.load(want.from, want.to) });
    } catch (err) {
        console.error('Playback history could not be read:', err.message);
        res.status(500).json({ success: false, error: 'The saved history could not be read. Try again.' });
    }
});

// GET /api/admin/maintenance/resources  the server PC readings of the past 7 days as one average and one peak per
// hour, for the timeline's CPU, Memory, GPU and Disk lanes
router.get('/resources', auth.requireAuth, async (req, res) => {
    try {
        res.json({ success: true, resources: await resources.load() });
    } catch (err) {
        console.error('Timeline readings could not be read:', err.message);
        res.status(500).json({ success: false, error: 'The saved readings could not be read. Try again.' });
    }
});

// GET /api/admin/maintenance/incident-file/:id  for the incident file: the admin actions and server log lines of the
// 30 minutes before the incident last opened, the hardware reading at that moment, and what the incident affected
router.get('/incident-file/:id', auth.requireAuth, async (req, res) => {
    const id = /^\d{1,10}$/.test(String(req.params.id)) ? Number(req.params.id) : 0;
    if (!id) return res.status(404).json({ success: false, error: 'Incident not found' });
    try {
        const engine = require('../aiops/engine');
        const incident = await engine.store.get(id);
        if (!incident) return res.status(404).json({ success: false, error: 'Incident not found' });
        // one read of the history and one start for every part, so an opening written in between never splits the file.
        // Only the investigation takes the first opening: it compares whole incidents, each by its own first opening
        const now = Date.now(), history = await engine.store.events(id), events = async () => history;
        const started = serverDiagnosis.startedAt(incident, history, now);
        const fromMs = new Date(started).getTime() - incidentFile.BEFORE_MS;
        // the engine keeps 7 days of log lines, so asking for more hours than that changes nothing
        const hours = Math.min(7 * 24, Math.max(1, Math.ceil((now - fromMs) / 3600000) + 1));
        const file = await incidentFile.fileFor(started, engine.logs(hours));
        // which recorded conditions came before incidents of this kind more often than at normal moments (null when it cannot be read)
        // what visitors met while it was open and the first proof it worked again (null when it cannot be read)
        // what the readings from inside the admin and kiosk servers say about this incident (serverDiagnosis.js)
        // the copies of those readings saved for each time this incident opened (incidentEvidence.js). They are only
        // read from disk here, never made, and null means the folder could not be read
        [file.investigation, file.impact, file.servers, file.evidence] = await Promise.all([
            investigation.forIncident(incident), impact.forIncident(incident, { events, now }), serverDiagnosis.forIncident(incident, now, undefined, events),
            incidentEvidence.forIncident(incident)
        ]);
        // advice in plain words that follows those findings: fixed rules, no AI, and nothing in it can be run (staffGuidance.js).
        // It follows the result the page shows, which is the saved copy once that holds more readings than are still kept
        file.guidance = staffGuidance.guidanceFor(incidentEvidence.shownFor(file.servers, file.evidence), incident);
        res.json({ success: true, file });
    } catch (error) {
        console.error('[maintenance] incident file failed:', error.message);
        res.status(500).json({ success: false, error: 'The incident file could not be loaded. Try again.' });
    }
});

// POST /api/admin/maintenance/check-now  one run now (a run already going is joined, not started again)
router.post('/check-now', auth.requireAuth, requestLimit.manualChecks, async (req, res) => {
    if (!runner.isStarted()) return res.status(503).json({ success: false, error: 'The visitor path check has not started yet. Try again in a minute.' });
    const run = await runner.runNow({ trigger: 'button', by: req.session.user.username });
    if (!run) return res.status(500).json({ success: false, error: 'The check could not run. Try again.' });
    res.json({ success: true, run, status: await withReadiness(runner.status()) });
});

// An Operating Hours save that closed the kiosk. The page offers Undo and Keep to a System Admin; the kiosk itself
// changes nothing, because it cannot know whether the close was meant.
const changeId = (req) => (/^\d{1,10}$/.test(String(req.params.id)) ? Number(req.params.id) : 0);

// GET /api/admin/maintenance/policy-change  change: the newest save while the kiosk is closed by it (policyChanges.pending), or
// null; undone: { at, who, open, opensAt } for 10 minutes after an Undo, or null
router.get('/policy-change', auth.requireAuth, (req, res) => {
    try {
        res.json({ success: true, change: policyChanges.pending(), undone: policyChanges.lastUndo() });
    } catch (error) {
        console.error('[maintenance] policy change failed:', error.message);
        res.json({ success: true, change: null, undone: null });
    }
});

// POST /api/admin/maintenance/policy-change/:id/undo  puts the policies back as they were before that save
router.post('/policy-change/:id/undo', auth.requireAdmin, (req, res) => {
    const who = req.session.user.username;
    const result = policyChanges.undo(changeId(req), who);
    if (result.status !== 200) return res.status(result.status).json({ success: false, error: result.error });
    logAudit('UNDO_POLICY_CHANGE', who, 'policy_change', changeId(req), req);
    console.log(`↩️ Operating Hours change ${changeId(req)} undone by ${who}`);
    // the visitor path is checked again, so the page shows the open kiosk straight away
    if (runner.isStarted()) runner.runNow({ trigger: 'undo', by: who }).catch(() => {});
    res.json({ success: true, change: result.change, undone: policyChanges.lastUndo(), note: result.note });
});

// POST /api/admin/maintenance/policy-change/:id/keep  the close was meant: nothing changes, the page stops asking
router.post('/policy-change/:id/keep', auth.requireAdmin, (req, res) => {
    const who = req.session.user.username;
    const result = policyChanges.keep(changeId(req), who);
    if (result.status !== 200) return res.status(result.status).json({ success: false, error: result.error });
    logAudit('KEEP_POLICY_CHANGE', who, 'policy_change', changeId(req), req);
    res.json({ success: true, kept: result.kept });
});

// The step by step help for a "Database slow" incident (guide.js). Any signed in admin may press, as for acknowledge and
// resolve. A press reads the incident, its saved steps and the records, and saves one step on the incident. The first
// press of an open incident and every recheck also time the database once with checkDatabase(), the check of the health
// rounds. As in a health round, that check can start the read only lookup of the MySQL service on this PC (a PowerShell
// command, at most every 4 minutes). The sample of stored emails that a health round can take is left out. A press
// changes nothing on the kiosk, and it never closes or marks an incident. The audit row is written for every press that
// was carried out, also when its step could not be saved, and never for a refusal.
const guide = require('./guide');
const guidePress = (route, audit) => async (req, res) => {
    const out = await guide.press(route, req.params.id, req.body);
    if (out.status === 200) audit(req, Number(req.params.id));
    res.status(out.status).json(out.body);
};
// POST /api/admin/maintenance/guide/:id/checks  { opening }  "Start the checks", or the record checks that could not be read once more
router.post('/guide/:id/checks', auth.requireAuth, requestLimit.manualChecks, guidePress('checks', (req, id) => logAudit('AIOPS_INCIDENT_GUIDE_CHECKS', req.session.user.username, 'incident', id, req)));
// POST /api/admin/maintenance/guide/:id/answer  { opening, key, answer }  one answer to the step that is on offer
router.post('/guide/:id/answer', auth.requireAuth, guidePress('answer', (req, id) => logAudit('AIOPS_INCIDENT_GUIDE_ANSWER', req.session.user.username, 'incident', id, req)));
// POST /api/admin/maintenance/guide/:id/recheck  { opening }  "Check the database again"
router.post('/guide/:id/recheck', auth.requireAuth, requestLimit.manualChecks, guidePress('recheck', (req, id) => logAudit('AIOPS_INCIDENT_GUIDE_RECHECK', req.session.user.username, 'incident', id, req)));

module.exports = router;
// <Jun Kai end>
