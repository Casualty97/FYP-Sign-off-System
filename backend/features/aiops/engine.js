// Owner: Role 3, Jun Kai.
// Runs the anomaly detection in backend/server.js: every intervalSeconds it loads the last day of hardware samples,
// the health recorder's runs, the named tablets and the new log lines, hands them to the incident engine
// (incidents.js over the SQL store) and keeps the status the System Health page shows. The master switch in the
// settings turns the detection off; the advisor keeps its own switch.
// <Jun Kai start>
const settings = require('./settings');
const detectors = require('./detectors');
const incidents = require('./incidents');
const input = require('./input');
const log = require('../../core/log');
const clockCheck = require('../../core/clockCheck');
const { createLogReader } = require('./logReader');
const { createAdvisor } = require('./advisor');
const learning = require('./learning');
const fixes = require('./fixes');
const verifyFix = require('./verifyFix');
const outageTracker = require('./outage');
const reliability = require('./reliability');
const { createFaultMail } = require('./faultMail');
const { errorText, isHeld } = require('../../core/dbErrors');
const { saveState } = require('../trace/saveState');
const processes = require('./processes');

const FIRST_TICK_DELAY_MS = 90 * 1000;
const SOON_MS = 5 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const RESUME_GAP_MS = 5 * 60 * 1000; // a longer pause between two checks means the PC was asleep
const MISSING_TABLES = 'Tables missing: run npm run db:migrate';
const SAMPLE_COLUMNS = 'UNIX_TIMESTAMP(sampled_at) * 1000 AS t, cpu_percent AS cpu, memory_percent AS memory, gpu_percent AS gpu, disk_percent AS disk';

const round1 = (n) => Math.round(n * 10) / 10;

// The modules that open the database or read files come in as loaders (like the health recorder), so requiring
// this file connects to nothing and a script can hand in fakes.
function createRunner(overrides = {}) {
    const d = {
        db: () => require('../../core/db'),
        tracing: () => require('../trace/traceStore').tracingOn(),
        recorder: () => require('./healthRecorder'),
        hardware: () => require('../hardware/settings'),
        control: () => require('../serverControl/control'),
        openState: () => require('../serverControl/openState'),
        env: () => process.env,
        tabletNames: () => require('../health/tabletNames'),
        settings: () => settings.read(),
        audit: (action, by, id) => require('../../core/audit').logAudit(action, by, 'incident', id, null),
        files: () => [log.eventFile('server'), log.eventFile('kiosk')],
        outage: () => outageTracker.createOutage(),
        restarts: () => require('./starterRestarts').createRestarts(),
        putBacks: () => require('./updatePutBacks').createPutBacks(),
        programmes: (by) => processes.top(by),
        localAiOn: () => settings.localAiOn(),
        now: () => new Date(),
        // the incident file's history check for the advisor; a script that hands in its own database gets none, so it
        // never reads the real one
        history: overrides.db ? null : (incident) => require('../maintenance/investigation').forIncident(incident),
        // one run of the visitor path check after a kiosk fix (verifyFix.js level 4); none in a script with its own
        // database, and none while the runner has not started (it runs in server.js only)
        pathCheck: overrides.db ? null : () => {
            const runner = require('../maintenance/runner');
            return runner.isStarted() ? runner.runNow({ trigger: 'fix' }) : null;
        },
        ...overrides
    };
    const state = {
        started: false, timer: null, intervalSeconds: settings.DEFAULTS.intervalSeconds,
        lastTickAt: null, nextTickAt: null, lastResult: null, lastError: null,
        states: {}, notes: {}, sampleHours: 0, namedTablets: 0, lastPrune: 0, logged: new Set(),
        // awakeSince: when the server started or the PC last woke up; quietEndedAt: when quiet hours last ended
        // aliveMs: when a check last ended (began, when the PC slept inside it), or the interval was last changed,
        // whichever came last
        awakeSince: d.now().getTime(), aliveMs: null, quietWas: false, quietEndedAt: 0,
        // databaseBackAt: when the database answered again after the last outage outage.js counted
        databaseBackAt: 0,
        // the newest outages with an incident, [{ from, to }] in ms, from the last check before each (outage.js withoutOutages)
        outages: [],
        // the ones from before this start are in the database. outagesRead: they were read, once. startedAt: when this server started
        outagesRead: false, startedAt: d.now().getTime(),
        // the newest checks that reached the database or found it away, [{ at, answered }] in ms: more than half a day of them
        checks: [],
        // since: of the newest outage saveSeen() looked at
        seenSince: null
    };
    const reader = createLogReader(d.files(), { now: () => d.now().getTime() });
    const current = () => d.settings();
    // database outages are counted while the checks fail and written as one incident once it answers (outage.js);
    // the tracker reads its file on first use only
    let outage = null;
    const tracker = () => outage || (outage = d.outage());
    // a longer pause between two checks means the PC was asleep or the server was off
    const gapMs = () => Math.max(RESUME_GAP_MS, 3 * state.intervalSeconds * 1000);
    // A check runs as a round of the read guard (core/readGuard.js): every statement sent while it runs is given up
    // when the database does not answer it in time, so a check always ends and the next one starts on time. What a
    // check leaves running after it ended is not limited, so the fault emails get a round of their own (mailLater).
    // late(): the error a check fails with while a statement of an earlier round still has no answer, or null. A stand
    // in database of a script has neither, and runs as before.
    const inRound = (fn) => { const db = d.db(); return typeof db.round === 'function' ? db.round(fn) : fn(); };
    const late = () => { const db = d.db(); return typeof db.late === 'function' ? db.late() : null; };

    // a missing table (before npm run db:migrate) is marked the way the SQL store marks its own
    const tag = (error) => {
        if (error && error.code === 'ER_NO_SUCH_TABLE') error.missingTable = true;
        return error;
    };
    const all = (sql, params) => new Promise((resolve, reject) => {
        d.db().all(sql, params, (error, rows) => (error ? reject(tag(error)) : resolve(rows || [])));
    });
    const store = d.store ? d.store() : incidents.sqlStore({
        get: (...args) => d.db().get(...args),
        all: (...args) => d.db().all(...args),
        run: (...args) => d.db().run(...args)
    });

    // AIOps part 2: explains each open incident in the background (local LLM, or rules when it is not there)
    const advisor = d.advisor ? d.advisor(store, current) : createAdvisor({ store, settings: current, history: d.history });

    // fault emails to every admin (faultMail.js); the link in them starts with the address server.js hands to start()
    let linkBase = () => '';
    const faultMail = d.faultMail ? d.faultMail(store, current) : createFaultMail({ store, settings: current, now: d.now, linkBase: () => linkBase() });
    const mailLater = (job) => Promise.resolve().then(() => inRound(job)).catch((error) => logOnce(`fault emails: ${error.message}`));

    // true while a policy keeps the kiosk closed, from the answer the kiosk page itself shows (openState.js): no enabled
    // policy, or the automation off or in dry run on this PC, means open. Close kiosk in manual mode is an admin's
    // closed screen, not a policy. Throws while the mode or the policies are not known (serverControl/control.js).
    function closedByPolicy(now) {
        const mode = d.control().readModeConfig();
        const { schedules, unknown } = d.control().readSchedulesConfig();
        if (mode.mode === 'unknown' || (mode.mode === 'auto' && unknown)) throw new Error('the operating hours are not known');
        const state = d.openState().work({
            now,
            env: d.env(),
            readMode: () => mode.mode,
            readClosed: () => mode.kioskClosed,
            readPolicies: () => schedules
        });
        return !state.open && !state.byAdmin;
    }

    // whether the kiosk server may be started by itself now: not while a policy keeps the kiosk closed (when this
    // cannot be read, nothing is started by itself). Close kiosk keeps the kiosk server running, so it still counts.
    function kioskWanted(now) {
        try {
            return !closedByPolicy(now);
        } catch {
            return false;
        }
    }

    // the fixes the app can do itself, behind an admin's approval (fixes.js); the start is the one Server Schedule uses,
    // and the last start attempt is shared with the policies so the two never start the kiosk twice in a row. An
    // automatic start first checks the kiosk is still down, and waits while the policies keep the kiosk off.
    let kioskProbe = null; // made on the first check, because the kiosk port is only known once control.js is loaded
    const fixer = d.fixer ? d.fixer(store, current) : fixes.createFixer({
        store,
        settings: current,
        actions: { 'start-kiosk': () => new Promise((resolve) => d.control().startKiosk(resolve)) },
        stillNeeded: { 'start-kiosk': () => new Promise((resolve) => d.control().resolveKioskStatus((status) => resolve(!(status && status.running)))) },
        allowAuto: () => kioskWanted(d.now()),
        lastAttempt: () => d.control().lastStartAttempt(),
        noteAttempt: (at) => d.control().noteStartAttempt(at),
        gapMs: () => d.control().START_GAP_MS,
        audit: d.audit,
        now: d.now,
        // after a good start, rounds against the started kiosk server prove it serves the wall page and its data, then
        // one visitor path check tries a test sign off (verifyFix.js)
        verifiers: {
            'start-kiosk': verifyFix.createVerifier({
                probe: () => {
                    kioskProbe = kioskProbe || verifyFix.makeProbe({ port: d.control().kioskControlConfig.kioskPort });
                    return kioskProbe();
                },
                pathCheck: d.pathCheck ? () => d.pathCheck() : null
            })
        }
    });

    // while a policy keeps the kiosk closed, the kiosk and tablet detectors are muted (manual mode never is)
    function quietNow(now, conf) {
        if (!conf.quietHours) return false;
        try {
            return closedByPolicy(now);
        } catch {
            return false;
        }
    }

    // every tablet that ever reported, with the name an admin gave it (only named ones are watched) and how long
    // ago it last reported; read fresh at every check. No heartbeat table yet (before db:migrate) means no tablets.
    async function loadDevices() {
        try {
            const rows = await all('SELECT device_id, TIMESTAMPDIFF(SECOND, last_seen, NOW()) AS seconds_ago FROM device_heartbeats ORDER BY last_seen DESC LIMIT 200', []);
            const names = d.tabletNames().all() || {};
            return rows.map((row) => ({ device_id: row.device_id, name: names[row.device_id] || null, seconds_ago: Number(row.seconds_ago) }));
        } catch (error) {
            if (error && error.missingTable) return [];
            throw error;
        }
    }

    // means per bucket, the same FLOOR(UNIX_TIMESTAMP / n) * n pattern as the Hardware graphs; t in ms
    const means = (column, bucketSeconds, secondsBack) => all(
        `SELECT FLOOR(UNIX_TIMESTAMP(sampled_at) / ?) * ? * 1000 AS t, AVG(${column}) AS v
         FROM hardware_samples
         WHERE sampled_at >= UTC_TIMESTAMP() - INTERVAL ? SECOND AND sampled_at <= UTC_TIMESTAMP()
         GROUP BY t ORDER BY t`,
        [bucketSeconds, bucketSeconds, secondsBack]
    );

    // everything one tick looks at; sampled_at is UTC and the hour filter converts to Singapore time
    async function loadInput() {
        const now = d.now();
        const conf = current();
        const [rows, hourRows, memoryBuckets, diskBuckets, diskPoints, latest, devices] = await Promise.all([
            all(`SELECT ${SAMPLE_COLUMNS} FROM hardware_samples WHERE sampled_at >= UTC_TIMESTAMP() - INTERVAL 1 DAY ORDER BY sampled_at`, []),
            all(`SELECT ${SAMPLE_COLUMNS} FROM hardware_samples WHERE sampled_at >= UTC_TIMESTAMP() - INTERVAL ? DAY AND (HOUR(CONVERT_TZ(sampled_at, '+00:00', '+08:00')) = ? OR (HOUR(CONVERT_TZ(sampled_at, '+00:00', '+08:00')) = ? AND MINUTE(sampled_at) >= ?)) ORDER BY sampled_at`, [detectors.HOUR_DAYS, detectors.sgtHour(now), (detectors.sgtHour(now) + 23) % 24, 60 - detectors.LEAD_MINUTES]),
            means('memory_percent', 600, DAY / 1000),
            means('disk_percent', 3600, (7 * DAY) / 1000),
            means('disk_used_gb', 3600, (30 * DAY) / 1000),
            all('SELECT disk_percent AS percent, disk_total_gb AS totalGb, UNIX_TIMESTAMP(sampled_at) * 1000 AS readAt FROM hardware_samples WHERE sampled_at <= UTC_TIMESTAMP() ORDER BY sampled_at DESC LIMIT 1', []),
            loadDevices()
        ]);
        reader.readNew();
        state.sampleHours = input.spanHours(rows);
        state.namedTablets = detectors.namedTablets(devices).length;
        const nowMs = now.getTime();
        const quiet = quietNow(now, conf);
        if (state.quietWas && !quiet) state.quietEndedAt = nowMs;
        state.quietWas = quiet;
        return input.assembleInput({
            now: nowMs,
            intervalSeconds: d.hardware().read().intervalSeconds,
            rows, hourRows, memoryBuckets, diskBuckets, diskPoints,
            totalGb: latest[0] ? latest[0].totalGb : null,
            percent: latest[0] ? latest[0].percent : null,
            readAt: latest[0] ? latest[0].readAt : null,
            runs: afterOutage(d.recorder().runs()),
            runsBefore: d.recorder().before ? d.recorder().before() : [],
            healthEverySeconds: conf && conf.healthEverySeconds,
            devices,
            events: outageTracker.withoutOutages(reader.events(24), outagesNow(nowMs), nowMs),
            outage: comesAndGoes()?.times > 1 ? incidents.outageAnomaly({ ...comesAndGoes(), until: nowMs, open: true }) : null,
            known: reader.known(nowMs - DAY),
            historyHours: reader.historyHours(),
            quiet,
            awakeSeconds: (nowMs - state.awakeSince) / 1000,
            // no tablet could report while the database was down, so the watch of the tablets starts again when it is back
            watchSeconds: (nowMs - Math.max(state.awakeSince, state.quietEndedAt, state.databaseBackAt)) / 1000,
            path: pathAfterOutage(pathRuns())
        });
    }

    // the visitor path check hands in its runs once server.js starts it; a failing read never stops the check
    function pathRuns() {
        if (typeof d.maintenance !== 'function') return null;
        try { return d.maintenance(); } catch { return null; }
    }

    // Between two questions of databaseWatch.js lie up to 10 seconds, so the first errors of an outage came up to that much earlier
    const SEEN_EARLIER_MS = 15 * 1000;
    // the outages whose error lines are told already, and the one that still goes on (or whose end nobody has confirmed yet)
    function outagesNow(nowMs) {
        const seen = seenOutage(), told = [...state.outages];
        // Until the outages from before this start are read, nobody knows whether an incident tells the older lines, so they do not count
        if (!state.outagesRead) told.push({ from: -Infinity, to: Math.min(state.startedAt, nowMs) });
        if (seen && !seen.until && seen.pathFailures) told.push({ from: seen.since - SEEN_EARLIER_MS, to: nowMs });
        return told;
    }
    // The log lines stay after a restart, and what this server knew of the outages does not. So their times are read from their
    // incidents, by the first check that reaches the database. One that is still open is in the file of outage.js
    async function readOutages(nowMs) {
        if (state.outagesRead) return;
        try {
            const rows = (await store.list({ status: 'all', limit: incidents.LIST_MAX, since: nowMs - DAY })).filter((row) => row.fingerprint === incidents.OUTAGE_FINGERPRINT), earlier = [];
            for (const row of rows) {
                for (const ep of reliability.episodesOf(row, await store.events(row.id))) {
                    if (ep.resolvedAt !== null) earlier.push({ from: Math.min(ep.startedAt ?? ep.openedAt, ep.openedAt) - state.intervalSeconds * 1000, to: ep.resolvedAt });
                }
            }
            state.outages = [...earlier, ...state.outages].sort((a, b) => a.to - b.to).slice(-outageTracker.KEEP_FINISHED);
            state.outagesRead = true;
        } catch (error) {
            if (outageTracker.notThrough(error)) throw error;
            logOnce(`earlier database outages not read: ${error.message}`);
        }
    }

    // Runs from before the database answered again belong to the outage incident, so a stale "database down" health
    // run or path run does not open a second incident (or reopen the first) on the next check
    const beforeBack = (run) => state.databaseBackAt > 0 && !!run && new Date(run.at).getTime() <= state.databaseBackAt;
    function afterOutage(runs) {
        if (!state.databaseBackAt || !Array.isArray(runs)) return runs;
        return runs.map((run) => (beforeBack(run) && Array.isArray(run.results)
            ? { ...run, results: run.results.filter((r) => !(r && r.key === 'database' && r.status === 'down')) }
            : run));
    }
    function pathAfterOutage(path) {
        if (!state.databaseBackAt || !path || !Array.isArray(path.runs)) return path;
        const skip = (step) => (step && step.key === 'db' && step.state === 'down' ? { ...step, state: 'skipped' } : step);
        return { ...path, runs: path.runs.map((run) => (beforeBack(run) && Array.isArray(run.steps) ? { ...run, steps: run.steps.map(skip) } : run)) };
    }

    // the path check runs whose database step failed during the outage (from a check before its first failed one)
    function pathFailures(record) {
        const path = pathRuns();
        const from = record.since - state.intervalSeconds * 1000;
        return (path && Array.isArray(path.runs) ? path.runs : []).filter((run) => {
            const at = new Date(run.at).getTime();
            const step = Array.isArray(run.steps) ? run.steps.find((x) => x && x.key === 'db') : null;
            return at >= from && at <= record.until && !!step && step.state === 'down';
        }).length;
    }

    // The outages counted while the database did not answer are written before the check runs. An outage ends only when a
    // query of this check got an answer, also when nothing is written: while the database is still down the check fails and
    // is counted for the same outage. Another error while saving one (a missing table) drops it with one log line, so the
    // detection is never stuck behind it. With the detection or its Services down or slow detector off, nothing is
    // written. A Run now during the timer's check waits for the same write.
    let writing = null;
    function writeOutages(nowMs, aliveMs) {
        if (!writing) writing = saveOutages(nowMs, aliveMs).then(() => saveSeen(nowMs)).then(() => saveRestarts(nowMs)).then(() => savePutBacks()).finally(() => { writing = null; });
        return writing;
    }
    // a query every check needs anyway. An error MySQL sent (it has an sqlState), for example about a table that is missing
    // or damaged, is an answer too; any other error proves nothing
    async function databaseAnswers() {
        try { await store.listOpen(); } catch (error) { if (!error.sqlState || outageTracker.unreachable(error)) throw error; }
    }
    // The first and the last moment of an outage come from the question every 6 to 10 seconds (maintenance/databaseWatch.js), because a
    // check of this engine notices both up to a minute late. When that question did not see the outage from its beginning to its
    // end (for example the admin server started again in the middle), the end of the checks stays and the incident says "about"
    const seenOutage = () => (pathRuns() || {}).outage || null;
    // The database comes and goes now, and a path check failed too. It is one outage with one open incident ("Database comes and
    // goes") until it has answered for a minute, so nothing is written or forgotten before that
    function comesAndGoes() {
        const seen = seenOutage();
        return seen && seen.repeats ? seen : null;
    }
    function seenSince() {
        const seen = seenOutage(), passed = state.lastResult ? Date.parse(state.lastResult.at) : 0; // a check that passed after it was an answer, but no end of one that comes and goes
        return seen && !seen.until && (seen.repeats || !(passed > seen.since)) ? seen.since : null;
    }
    function seenEnd(record) {
        const seen = seenOutage();
        const began = seen && seen.since <= record.lastFailedAt + FIRST_ASK_MS && (seen.since >= record.since || seen.times > 1); // one that came and went began before the checks counted it
        return began && seen.until > record.lastFailedAt && seen.until <= record.until ? seen : null;
    }
    const LEFT_MS = 30 * 1000;
    const FIRST_ASK_MS = 12 * 1000; // a check can fail so long before the first question does
    const LAST_ASK_MS = 6 * 1000; // the last failed question of a stretch came at most so long before the first good one
    const LONGEST_SAVE_MS = 15 * 1000; // a sign off that waits for the database ends by then
    const half = (a, b) => Math.round((a + b) / 2);
    const awayMsOf = (stretches) => stretches.reduce((ms, [from, to]) => ms + to - from, 0);
    // Part of an outage: only the stretches in left, [[from, to]] in ms. cut: how many failed checks lie in them nobody counted.
    // folded: the last stretch holds the time of all later ones (databaseWatch.js), so its end is no moment and that of the outage counts
    function partOf(record, left, cut = true) {
        const since = left[0][0], until = record.folded ? record.until : left[left.length - 1][1];
        return {
            ...record, since, until, lastFailedAt: Math.min(Math.max(record.lastFailedAt, since), until), cut, stretches: left,
            times: Math.max(left.length, (record.times || 1) - (record.stretches || left).length + left.length), awayMs: awayMsOf(left)
        };
    }
    // When the sign offs came in that were not saved because the database did not answer: the row says that it was not saved (the
    // kiosk server writes it once the database works again), and the error line that it wrote when it ended says why. null: nobody
    // can say, because the sign offs are not recorded or cannot be read
    async function lostBetween(from, to) {
        if (!d.tracing()) return null;
        try {
            const rows = await all("SELECT received_at, line_ms, gate_ms, outcome, feedback_id, save_ms FROM submission_traces WHERE received_at > ? AND received_at < ? AND feedback_id IS NULL AND outcome <> 'daily_limit' ORDER BY received_at", [new Date(from), new Date(to)]);
            reader.readNew();
            const lines = outageTracker.unansweredAt(reader.events((d.now().getTime() - from) / 3600000 + 1));
            const tookMs = (row) => (row.gate_ms === null || row.save_ms === null ? LONGEST_SAVE_MS : Number(row.line_ms) + Number(row.gate_ms) + Number(row.save_ms));
            return rows.filter((row) => saveState(row) === 'not-saved').map((row) => ({ at: new Date(row.received_at).getTime(), tookMs: tookMs(row) }))
                .filter((row) => lines.some((at) => at >= row.at && at <= row.at + row.tookMs + 1000)).map((row) => row.at);
        } catch (error) {
            if (outageTracker.notThrough(error)) throw error;
            return null;
        }
    }
    const checked = (answered) => { state.checks = [...state.checks, { at: d.now().getTime(), answered }].slice(-1000); };
    // A sign off that was saved, or a check of this engine that got an answer, proves that the database worked then: they use other
    // connections than the question does. The first one after the last failed question is the end of the outage. An earlier one cuts
    // it, and what is left then counts when a sign off in it got no answer. Nobody knows when the database went or came back between
    // a saved one and that one, so half of the time between them counts. Without one it does not count between saved sign offs: with
    // few visitors minutes can lie between two of them while the database works. Where only checks cut it, it needs one of this
    // engine that failed in it and half a minute. When nobody can say which sign offs were lost (lostKnown: false), half a minute
    // is enough, or in an outage that came and went both. When nothing is left there was no outage (null), and one that came and
    // went has no times.
    // savesKnown: false when the sign offs cannot be read, so nobody knows whether one was saved in that time
    // doubt: a check of this engine ended the last time and the question went on failing, so that time needs the same proof
    async function withoutSaves(record, doubt = false) {
        const { since, until } = record;
        let saved;
        try {
            saved = (await all('SELECT created_at FROM feedback WHERE created_at > ? AND created_at < ? ORDER BY created_at', [new Date(since), new Date(until)])).map((row) => new Date(row.created_at).getTime());
        } catch (error) {
            if (outageTracker.notThrough(error)) throw error;
            return { ...record, savesKnown: false };
        }
        const worked = [...saved, ...state.checks.filter((check) => check.answered).map((check) => check.at)].sort((a, b) => a - b);
        const stretches = record.stretches || [[since, until]];
        const pieces = stretches.map(([from, to], nr) => {
            if (record.folded && nr === stretches.length - 1) return [[from, to]]; // no answer can be placed in it
            const failed = to < until ? to - LAST_ASK_MS : record.lastFailedAt, inIt = worked.filter((at) => at > from && at < to);
            const end = inIt.find((at) => at + 1000 > failed) ?? to, before = inIt.filter((at) => at + 1000 <= failed); // created_at has whole seconds
            return [from, ...before.map((at) => at + 1000)].map((at, i) => [at, before[i] ?? end]);
        });
        const cut = pieces.some((parts) => parts.length > 1), lost = cut || doubt ? await lostBetween(since, until) : [];
        const long = ([from, to], alone) => to - from >= LEFT_MS && (alone || state.checks.some((check) => !check.answered && check.at >= from && check.at <= to));
        const bySave = (parts) => parts.some(([at]) => saved.includes(at - 1000));
        const counted = (part, i, parts) => {
            const [from, to] = part, inIt = (lost || []).filter((at) => at >= from && at <= to), saves = bySave(parts);
            if (!inIt.length) return !(lost && saves) && long(part, saves && !(record.times > 1)) ? [part] : [];
            return [[i ? half(from, inIt[0]) : from, i < parts.length - 1 ? half(inIt[inIt.length - 1], to) : to]];
        };
        const left = pieces.flatMap((parts, i) => (parts.length > 1 || (doubt && i === pieces.length - 1) ? parts.flatMap(counted) : parts));
        if (left.length === stretches.length && left.every((part, i) => part[0] === stretches[i][0] && part[1] === stretches[i][1])) return record;
        const known = lost || !pieces.some(bySave) ? {} : { lostKnown: false };
        if (!left.length) return record.times > 1 ? { ...record, ...known, stretches: [], awayMs: 0 } : null;
        return { ...partOf(record, left, cut), ...known };
    }
    async function saveOutages(nowMs, aliveMs) {
        const tracked = tracker();
        if (!tracked.pending() || comesAndGoes()) return;
        if (!tracked.ready({ nowMs, gapMs: gapMs() }).length) return;
        await databaseAnswers();
        const records = tracked.ready({ nowMs: d.now().getTime(), gapMs: gapMs(), aliveMs }); // the answer can take a while
        const conf = current() || {};
        const services = conf.detectors && conf.detectors.services;
        const on = conf.enabled !== false && !(services && services.enabled === false);
        for (const found of records) {
            // stretches: from before a restart of this server, with the times that were seen then
            const seen = seenEnd(found), record = found.stretches ? found : { ...found, ...(seen && seen.times > 1 ? seen : { until: seen ? seen.until : found.until, about: !seen }) };
            if (on) {
                try {
                    const left = await withoutSaves(found.stretches ? record : { ...record, pathFailures: pathFailures(record) });
                    if (left) await engine.recordOutage(left);
                    state.outages = [...state.outages, { from: record.since - state.intervalSeconds * 1000, to: found.until }].slice(-outageTracker.KEEP_FINISHED);
                } catch (error) {
                    if (outageTracker.notThrough(error)) throw error;
                    logOnce(`database outage not saved: ${error.message}`);
                }
            }
            tracked.written(found);
            state.databaseBackAt = Math.max(state.databaseBackAt, found.until);
            mailLater(() => faultMail.outageBack({ ...record, since: found.since })); // "the database answers again", in the background
        }
    }

    // An outage that was too short for 2 failed checks, but long enough for the visitor path check to tell it on the pages
    // (maintenance/databaseWatch.js asks every 6 to 10 seconds). Visitors lost their sign offs in it, so it gets the same incident. No
    // email: it is over, and the checks of this engine did not count it. Without a failed path check nothing is written: the
    // question alone needs a new connection, and it fails while every sign off is saved when only that is not to be had
    async function saveSeen(nowMs) {
        const seen = seenOutage();
        if (!seen || !seen.pathFailures || state.seenSince === seen.since) return;
        if (comesAndGoes()) {
            state.databaseBackAt = Math.max(state.databaseBackAt, nowMs); // the failed path checks before now belong to its incident
            return;
        }
        // This check got an answer. When the question goes on failing for longer than the outage, it ended here all the same. Not
        // when the question got an answer too and failed again after that: then the database went away once more
        const reached = state.reached && state.reached.since === seen.since && state.reached.times === seen.times ? state.reached.at : null;
        if (reached === null && !seen.until) state.reached = { since: seen.since, times: seen.times, at: nowMs };
        const early = reached !== null && reached > seen.since && (!seen.until || seen.until - reached > SEEN_EARLIER_MS);
        const until = early ? reached : seen.until;
        if (!until) return;
        const conf = current() || {};
        const services = conf.detectors && conf.detectors.services;
        const told = state.outages.some((o) => o.from <= until && o.to >= seen.since);
        if (!told && conf.enabled !== false && !(services && services.enabled === false)) {
            try {
                const stretches = seen.stretches.map(([from, to]) => [from, Math.min(to ?? until, until)]).filter(([from, to]) => from < to);
                const last = seen.stretches[stretches.length - 1] || [], end = last[1] ?? seen.until, doubt = !end || end - until > SEEN_EARLIER_MS;
                const whole = { ...seen, until, stretches, awayMs: awayMsOf(stretches), lastFailedAt: Math.min(seen.lastFailedAt, until), about: early, endKnown: true };
                const left = stretches.length && await withoutSaves(stretches.length === seen.stretches.length ? whole : partOf(whole, stretches), doubt);
                if (left) await engine.recordOutage(left);
                state.outages = [...state.outages, { from: seen.since - SEEN_EARLIER_MS, to: until }].slice(-outageTracker.KEEP_FINISHED);
            } catch (error) {
                if (outageTracker.notThrough(error)) throw error;
                logOnce(`database outage not saved: ${error.message}`);
            }
        }
        state.seenSince = seen.since;
        state.databaseBackAt = Math.max(state.databaseBackAt, Math.min(until, nowMs)); // never later than now, also when the clock was set back
    }

    // Restarts of the admin server by startAll.js that the run log kept (starterRestarts.js), written the same way after
    // the outages: the database not answering stops the check, another error drops the restart with one log line, and
    // with the detection or its Services down or slow detector off nothing is written
    async function saveRestarts(nowMs) {
        const restarts = d.restarts();
        if (!restarts.pending()) return;
        const conf = current() || {};
        const services = conf.detectors && conf.detectors.services;
        const on = conf.enabled !== false && !(services && services.enabled === false);
        for (const record of restarts.ready({ nowMs })) {
            if (on) {
                try {
                    await engine.recordRestart(record);
                } catch (error) {
                    if (outageTracker.notThrough(error)) throw error;
                    logOnce(`restart by startAll.js not saved: ${error.message}`);
                }
            }
            restarts.written(record);
        }
    }

    // Updates that the installer put back (updatePutBacks.js), written the same way after the restarts
    async function savePutBacks() {
        const putBacks = d.putBacks();
        if (!putBacks.pending()) return;
        const conf = current() || {};
        const services = conf.detectors && conf.detectors.services;
        const on = conf.enabled !== false && !(services && services.enabled === false);
        for (const record of putBacks.read()) {
            if (on) {
                try {
                    await engine.recordPutBack(record);
                } catch (error) {
                    if (outageTracker.notThrough(error)) throw error;
                    logOnce(`update put back not saved: ${error.message}`);
                }
            }
            putBacks.written(record);
        }
    }

    // the detectors run with the levels learned from the verdicts (learning.js); everything else reads the saved settings
    const learned = d.learning ? d.learning : { read: learning.read, write: learning.write };
    const effective = () => learning.apply(current(), learned.read());
    // the same list as GET /aiops/processes: with the Local AI models switch off, Ollama is not marked as one to keep
    const readProgrammes = async (by) => {
        const list = await d.programmes(by);
        return Array.isArray(list) && !d.localAiOn() ? processes.withoutAiKeep(list) : list;
    };
    const keepProgrammes = processes.keepOnOpen({ store, read: readProgrammes, now: d.now });
    const engine = incidents.createEngine({ store, settings: effective, load: loadInput, audit: d.audit, now: d.now, onOpen: keepProgrammes });

    // a verdict may make its detector one step less (or again more) sensitive
    async function learnFrom(detector) {
        if (!detector || !settings.DETECTORS.some((x) => x.key === detector) || current().learnFromVerdicts === false) return null;
        const nowMs = d.now().getTime();
        const rule = learning.ruleOf(current());
        const rows = await store.verdicts(detector, nowMs - rule.windowDays * DAY);
        const state = learned.read();
        const before = state[detector];
        const step = learning.learnStep(rows.map((r) => ({ verdict: r.verdict, at: Date.parse(r.verdict_at) })), before, nowMs, rule);
        if (!step.changed) return null;
        if (step.offset === 0) delete state[detector];
        else state[detector] = { offset: step.offset, countedAt: step.countedAt, reason: step.reason, at: new Date(nowMs).toISOString() };
        learned.write(state);
        const label = settings.DETECTORS.find((x) => x.key === detector).label;
        console.log(`[aiops] learning: "${label}" is now ${step.offset < ((before && before.offset) || 0) ? 'less' : 'more'} sensitive (${step.reason})`);
        return step;
    }

    // once an hour the detectors below the admin's level are looked at again, so a step can wear off without a new verdict
    let lastRelearn = 0;
    async function relearn(nowMs) {
        if (nowMs - lastRelearn < PRUNE_EVERY_MS || current().learnFromVerdicts === false) return;
        lastRelearn = nowMs;
        const saved = learned.read() || {};
        for (const detector of Object.keys(saved)) {
            if (saved[detector] && Number(saved[detector].offset) < 0) await learnFrom(detector);
        }
    }

    async function setVerdict(id, verdict, by) {
        const incident = await engine.setVerdict(id, verdict, by);
        // a test incident's verdict is only recorded on it: it never tunes a detector
        if (incident && !fixes.isTest(incident)) await learnFrom(incident.detector).catch((error) => logOnce(`learning: ${error.message}`));
        return incident;
    }

    const runFix = (id, fixKey, by) => fixer.run(id, fixKey, by);

    function logOnce(message) {
        if (state.logged.has(message)) return;
        state.logged.add(message);
        console.warn(`[aiops] check failed: ${message}`);
    }

    // once an hour: resolved incidents older than keepIncidentsDays go, with their timeline. Not while the settings file
    // cannot be used: the saved number of days may be longer than the one in use then
    async function prune(nowMs, conf) {
        if (settings.note().problem) return;
        if (!clockCheck.due(state.lastPrune, nowMs, PRUNE_EVERY_MS)) return;
        state.lastPrune = nowMs;
        await store.prune(nowMs - (Number(conf.keepIncidentsDays) || settings.DEFAULTS.keepIncidentsDays) * DAY);
    }

    // one check; the error stays in lastError for the status (and is thrown to run-now)
    // extra: the check right after the database answered again (maintenance/runner.js). It writes the outage and closes incidents,
    // but it is no regular check: it neither counts as a failed one nor clears the ones that were counted, or the email about a
    // database that keeps coming and going would never go out
    const runTick = ({ extra = false } = {}) => inRound(() => check(extra));
    // The regular checks come once a minute, and a database that comes and goes in such a rhythm can be away at every one of them.
    // Its incident then only opened after the trouble. So when the newest check found it away, one more looks at its next good answer
    // (maintenance/databaseWatch.js). Its answer is no end of the outage, so the emails tell one outage with its real beginning
    function lookAgain() {
        const last = state.checks[state.checks.length - 1];
        return last && !last.answered ? runTick({ extra: true }) : null;
    }
    async function check(extra) {
        const now = d.now();
        const nowMs = now.getTime();
        if (typeof tracker().goes === 'function') tracker().goes(comesAndGoes(), nowMs);
        // Timers stand still while the PC hibernates, so a long pause before this check means it just woke up. The pause
        // counts from the end of the last check, or from the last change of the interval when that came later. So a
        // check that took long, or a shorter interval set a while after the last check, is not taken for a wake up.
        const aliveMs = state.aliveMs;
        // A wake up later than now is from before the PC clock was set back. The start grace of the outage counter would
        // wait for that time, for up to as long as the clock went back, so it begins again now.
        if ((aliveMs !== null && nowMs - aliveMs > gapMs()) || state.awakeSince > nowMs) state.awakeSince = nowMs;
        if (state.databaseBackAt > nowMs) state.databaseBackAt = nowMs; // or an outage from before the clock was set back would hide the next one
        state.lastTickAt = now.toISOString();
        try {
            // a statement of an earlier round is still out: this check fails with what late() found by asking the
            // database (it is silent, or it answers and only that statement waits), and sends nothing after it
            const waiting = await late();
            if (waiting) throw waiting;
            await readOutages(nowMs);
            await writeOutages(nowMs, aliveMs);
            const result = await engine.tick();
            checked(true);
            // this check reached the database: failures too few to count are forgotten. Not while it comes and goes, because that is
            // one outage from its first failed check on, and its last email tells how long it was
            if (!comesAndGoes()) {
                if (extra) tracker().between();
                else tracker().clear();
            }
            if (!result.skipped) {
                state.states = result.states || {};
                state.notes = result.notes || {};
            }
            state.lastResult = { at: result.at, skipped: result.skipped, anomalies: result.anomalies, opened: result.opened, merged: result.merged, resolved: result.resolved };
            // new or changed incidents get advice; it runs in the background so the check does not wait for the model.
            // Also while Anomaly detection is off: the advisor has its own switch
            advisor.sweep().catch((error) => logOnce(`advisor: ${error.message}`));
            // fixes an admin made automatic in the settings (the kiosk start itself runs in the background)
            if (!result.skipped) await fixer.sweep().catch((error) => logOnce(`fixes: ${error.message}`));
            if (!result.skipped) await relearn(nowMs).catch((error) => logOnce(`learning: ${error.message}`));
            // fault emails in the background, also while the detection is off: reminders and fixed emails fall due by time. A sweep
            // takes this answer for the end of the outage. One more look while it comes and goes is no end, or the next failed
            // check would tell the same outage as a new one, every hour
            if (!(extra && comesAndGoes())) mailLater(() => faultMail.sweep());
            await prune(Math.min(nowMs, d.now().getTime()), current()); // the earlier one: the clock can have been set since the check began
            state.lastError = null;
            return result;
        } catch (error) {
            const tracked = tracker();
            if (outageTracker.notThrough(error)) checked(isHeld(error));
            if (outageTracker.unreachable(error)) state.reached = null; // no answer again, so the outage was not over
            if (isHeld(error)) {
                // The database answers, and only a statement of the monitoring waits (a locked table, no free
                // connection). That is no outage: nothing is counted, no email is asked for, and one that was being
                // counted ends here. The fault emails wait too, so nothing is sent after the statement that waits.
                if (!extra && typeof tracked.answered === 'function') tracked.answered({ nowMs, gapMs: gapMs(), aliveMs });
            } else {
                // a broken table stops every check, but the email about the end of an outage still goes out
                if (!(extra ? outageTracker.unreachable(error) : tracked.failed(error, { nowMs, awakeSince: state.awakeSince, gapMs: gapMs(), aliveMs, seenSince: seenSince() }))) mailLater(() => faultMail.sweep());
                // the database has stopped answering long enough to count: one email from the saved address list. With
                // the detection off no new fault email goes out (settingsReview.js tells the admin that)
                const outage = typeof tracked.read === 'function' ? tracked.read().current : null;
                if (outageTracker.counts(outage) && (current() || {}).enabled !== false) mailLater(() => faultMail.outageDown(outage));
            }
            state.lastError = error && error.missingTable ? MISSING_TABLES : errorText(error) || 'unknown error';
            logOnce(state.lastError);
            throw error;
        } finally {
            // A check that lasted longer than the pause of a wake up did not run all that time: the PC slept inside it.
            // Its start then stays the last sign of life, so the next check sees the pause. It notes the wake up, and
            // an outage does not go on through the sleep.
            const ended = d.now().getTime();
            state.aliveMs = ended - nowMs > gapMs() ? nowMs : ended;
        }
    }

    function schedule(ms) {
        if (state.timer) clearTimeout(state.timer);
        state.nextTickAt = new Date(d.now().getTime() + ms).toISOString();
        state.timer = setTimeout(tick, ms);
        if (state.timer.unref) state.timer.unref();
    }

    // the timer's tick never throws; the next one is set either way
    function tick() {
        const next = () => schedule(state.intervalSeconds * 1000);
        runTick().then(next, next);
    }

    // a new interval takes effect at once (a check within 5 s, then the new rhythm); the health checks' too
    function applySettings(next) {
        const interval = Number(next && next.intervalSeconds) || settings.DEFAULTS.intervalSeconds;
        const changed = interval !== state.intervalSeconds;
        state.intervalSeconds = interval;
        // the time since the last check was right for the old interval, so it is not judged by the new one
        if (state.started && changed) state.aliveMs = d.now().getTime();
        if (state.started && changed) schedule(Math.min(interval * 1000, SOON_MS));
        const recorder = state.started && d.recorder ? d.recorder() : null;
        if (recorder && typeof recorder.applySettings === 'function') recorder.applySettings(next);
    }

    // extra.maintenance: () => the visitor path check's runs (server.js hands it in, so this file never requires it)
    function start(extra = {}) {
        if (state.started) return;
        state.started = true;
        if (extra && typeof extra.maintenance === 'function') d.maintenance = extra.maintenance;
        if (extra && typeof extra.linkBase === 'function') linkBase = extra.linkBase;
        const conf = current();
        state.intervalSeconds = Number(conf.intervalSeconds) || settings.DEFAULTS.intervalSeconds;
        state.awakeSince = state.startedAt = d.now().getTime();
        d.recorder().start(current);
        reader.load();
        // the seven Example incidents were replaced by Send a test incident (17 Nov 2026): any left in the tables go once
        Promise.resolve().then(() => store.deleteByFingerprintPrefix('example:'))
            .then((removed) => { if (removed) console.log(`[aiops] removed ${removed} old example incident(s): test incidents replace them`); })
            .catch(() => { /* the tables may not exist yet (npm run db:migrate): nothing to remove */ });
        schedule(FIRST_TICK_DELAY_MS);
        console.log(conf.enabled
            ? `[aiops] anomaly detection on: a check every ${state.intervalSeconds} s, the first in ${FIRST_TICK_DELAY_MS / 1000} s`
            : '[aiops] anomaly detection is switched off in its settings; nothing is checked until it is turned on');
    }

    function getStatus() {
        const conf = current();
        const learnedState = conf.learnFromVerdicts !== false ? learned.read() : {};
        const detectorList = settings.DETECTORS.map(({ key, label, description }) => {
            const own = conf.detectors[key];
            const off = !conf.enabled || !own.enabled;
            const detectorState = off ? 'off' : state.states[key] || 'waiting';
            let note = state.notes[key] || null;
            if (!conf.enabled) note = 'Anomaly detection is off';
            else if (!own.enabled) note = 'Switched off';
            else if (detectorState === 'waiting') note = 'Waiting for the first check';
            const learnedStep = learnedState[key];
            const offset = learnedStep ? learning.clampOffset(learnedStep.offset, learning.ruleOf(conf)) : 0;
            const tuned = offset ? { offset, sensitivity: learning.effectiveSensitivity(own.sensitivity, offset), reason: learnedStep.reason, at: learnedStep.at } : null;
            return { key, label, description, enabled: own.enabled, sensitivity: own.sensitivity, state: detectorState, note, tuned };
        });
        return {
            enabled: conf.enabled,
            intervalSeconds: state.intervalSeconds,
            clearAfterMinutes: conf.clearAfterMinutes, // the panel says when the incident of a fault that is over closes
            learnFromVerdicts: conf.learnFromVerdicts !== false,
            lastTickAt: state.lastTickAt,
            nextTickAt: state.nextTickAt,
            lastResult: state.lastResult,
            lastError: state.lastError,
            detectors: detectorList,
            data: {
                sampleHours: state.sampleHours,
                healthRuns: d.recorder().runs().length,
                logHours: round1(reader.historyHours()),
                namedTablets: state.namedTablets
            },
            quietNow: quietNow(d.now(), conf),
            recorder: d.recorder().getStatus(),
            advisor: advisor.getStatus()
        };
    }

    // the numbers on the Incidents card; "today" is the Singapore date
    async function counts() {
        const rows = await all(
            `SELECT SUM(status = 'open') AS open_count, SUM(status = 'open' AND severity = 'critical') AS critical_count,
                    SUM(status = 'acknowledged') AS acknowledged_count,
                    SUM(status = 'resolved' AND DATE(CONVERT_TZ(resolved_at, '+00:00', '+08:00')) = DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', '+08:00'))) AS resolved_today
             FROM incidents`,
            []
        );
        const row = rows[0] || {};
        // critical: how many of the open ones are critical (the sidebar count turns red)
        return { open: Number(row.open_count) || 0, critical: Number(row.critical_count) || 0, acknowledged: Number(row.acknowledged_count) || 0, resolvedToday: Number(row.resolved_today) || 0 };
    }

    return {
        start, getStatus, runNow: runTick, lookAgain, applySettings, counts, store, advisor, fixer,
        acknowledge: engine.acknowledge, resolve: engine.resolve, setVerdict, openTest: engine.openTest, learnFrom,
        runFix, quiet: engine.quiet, lookOf: engine.lookOf,
        // whether the kiosk server may be started by itself now (the same answer the automatic fixes get)
        kioskWanted: () => kioskWanted(d.now()),
        // the saved warnings and errors of the past hours, for the incident file on the Maintenance page
        logs: (hours) => reader.events(hours),
        // the same with the lines of this moment and without the ones of an outage, as the checks count them for "server errors" (maintenance/burst.js)
        countedLogs: (hours) => { reader.readNew(); const nowMs = d.now().getTime(); return outageTracker.withoutOutages(reader.events(hours), outagesNow(nowMs), nowMs); }
    };
}

const runner = createRunner();

module.exports = { ...runner, createRunner, FIRST_TICK_DELAY_MS, MISSING_TABLES };
// <Jun Kai end>
