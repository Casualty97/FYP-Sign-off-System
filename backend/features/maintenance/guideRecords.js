// Owner: Role 3, Jun Kai.
// The reads behind the first four checks of a "Database slow" incident: did an archive run, did an export or a clean up
// start near it, were requests held up inside the kiosk's servers, and was the whole PC busy. What is read becomes facts
// here, and the rules in guideRules.js say what the facts mean. Nothing here saves, starts or changes anything.
// The database may be slow at that moment, so each question is about a known time, has a row limit, a time limit and a
// connection of the guide's own (guideConnections.js). A read that failed or came too late is handed on as not read,
// never as an empty list. The unit tests are in tests/unit/guideRecords.test.js.
// <Jun Kai start>
const { performance } = require('perf_hooks');
const { timeOf } = require('../aiops/episodes');
const { isTest } = require('../aiops/fixes');
const { readWindow, KEEP_DAYS } = require('../aiops/serverReadings');
const { forIncident: diagnose, coverOf } = require('./serverDiagnosis');
const { forIncident: savedCopies, shownFor } = require('./incidentEvidence');
const { createOneRead } = require('./oneRead');
const connections = require('./guideConnections');
const { timeAsked, archiveOutcome, exportsOutcome, serversOutcome, pcOutcome, openingOf, kindOf, RECORDS, ROUND_MS, JOB_ACTIONS } = require('./guideRules');

const TABLE_WAIT_MS = connections.SETUP_MS + connections.QUESTION_MS; // a read of a table, on a connection that is new
const FILE_WAIT_MS = 3000; // a read of the files on this PC: the server readings and the saved copies
const MOST = 10000; // rows of one question: a week of health rounds, or almost one of PC samples, with the default settings
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const AUDIT_KEEP_DAYS = 365; // archive/retention.js deletes audit rows after 1 year
// the server readings are read from this long before the time asked about. An archive that began even earlier is not
// covered by them, so its end is only "by its record"
const LINES_BEFORE_MS = 3 * HOUR_MS;
const WARM_UP_MS = 4.5 * 60 * 1000; // as in aiops/detectors.js: how long answers after a start can be slow for that alone
// The recovery of visitorScheduler.js writes the end of an archive run that a restart cut off: at the start of the server,
// 2 minutes later and then every 15 minutes. A row without an end after these three tries is one that nobody could end so far
const RECOVERY_MS = 20 * 60 * 1000;
const ROUNDING_MS = 500; // MySQL rounds the times that this app fills in to the nearest second

// All times are whole seconds in UTC. The rounds, the audit rows and the PC samples are found by the index on their time:
// idx_health_results_key_time, idx_created_at and idx_hardware_samples_sampled_at. The archives have one row for each run
// (idx_visitor_archives_started_at gives their order), so that whole table is small enough to look through
const ROUNDS_SQL = `SELECT id, checked_at, check_key, status, latency_ms FROM health_check_results
    WHERE check_key IN ('database', 'kiosk') AND checked_at >= ? AND checked_at <= ? ORDER BY checked_at DESC LIMIT ?`;
// A run that ended before its start, because the clock was set back, counts for a day. An active one has no end yet and
// always comes along, because it tells which archive this server is working on
const ARCHIVES_SQL = `SELECT id, started_at, finished_at, status FROM visitor_archives
    WHERE (started_at <= ? AND (finished_at >= ? OR (started_at >= ? AND finished_at < started_at)))
    OR status IN (?) ORDER BY started_at DESC LIMIT ?`;
// The rows that the second check counts. They go through core/audit.js, whose entries wait in files on this PC while the
// database does not answer, so exports() below asks for those too. The clean up that runs by itself
// (archive/retention.js) writes none. So an empty list only says that none is recorded. Sign
// ins and other actions are not asked for: many of them would fill the list and push out the one export that matters
const AUDIT_SQL = `SELECT created_at, action, target_type LIKE '%:not known if deleted' AS unended FROM audit_logs WHERE created_at >= ? AND created_at <= ?
    AND (action IN (?) OR action LIKE 'DATA_EXPORT%') ORDER BY created_at LIMIT ?`;
const SAMPLES_SQL = 'SELECT sampled_at, cpu_percent, memory_percent FROM hardware_samples WHERE sampled_at >= ? AND sampled_at <= ? ORDER BY sampled_at LIMIT ?';

// Why an incident gets no guide, or null. The guide is only for a real slow database incident, and its steps are kept
// under the start of an opening, so that start must be known. events: null when they could not be read
function refusalOf(incident, events) {
    if (isTest(incident)) return 'test';
    const { detector, kind, subject, verdict } = incident || {};
    if (detector !== 'services' || kind !== 'slow' || subject !== 'database') return 'other-kind';
    if (verdict === 'false-alarm') return 'false-alarm';
    if (!Array.isArray(events)) return 'unreadable';
    return openingOf(incident, events).start === null ? 'no-opening' : null;
}

// The rounds of healthRecorder.runs() with their database answer alone: the mail check keeps an address in its detail
const roundsInMemory = (runs) => runs.map((run) => ({
    at: timeOf(run.at), followUp: run.followUp === true,
    results: run.results.filter((r) => r.key === 'database').map(({ key, status, latencyMs }) => ({ key, status, latencyMs }))
}));

// The rounds of the table in the order they were written. Their times run backwards where the clock was set back, and
// the rules use none of them then. A follow up has no mark in the table, but it is a round without the kiosk check
function roundsInTable(rows) {
    const rounds = [];
    for (const row of [...rows].sort((a, b) => a.id - b.id)) {
        const at = timeOf(row.checked_at);
        if (!rounds.length || rounds[rounds.length - 1].at !== at) rounds.push({ at, followUp: true, results: [] });
        const round = rounds[rounds.length - 1];
        if (row.check_key === 'database') round.results.push({ key: 'database', status: row.status, latencyMs: row.latency_ms });
        else round.followUp = false;
    }
    return rounds;
}

// Memory has the rounds of this server since its start, the table those from before it. The table has the first ones
// as well, rounded to the second, so only its rounds from before the first one in memory are added
function joinRounds(table, memory) {
    const backwards = table.some((run, i) => i > 0 && run.at < table[i - 1].at);
    const first = memory.length ? memory[0].at - ROUNDING_MS : Infinity;
    return backwards ? table : [...table.filter((run) => run.at < first), ...memory];
}

const percentOf = (value) => (value === null ? null : Number(value)); // DECIMAL comes as text

// The seconds between two samples: today's setting, or less when the samples lie closer together. The setting can have
// been raised since, and a hole in the samples would pass for a normal step then
function stepOf(samples, setting) {
    const steps = samples.slice(1).map((sample, i) => (sample.at - samples[i].at) / 1000).sort((a, b) => a - b);
    return steps.length ? Math.min(setting, steps[Math.floor((steps.length - 1) / 2)]) : setting;
}

// given can replace every reader, the clocks and the time limits (the unit tests)
function createRecords(given) {
    const d = {
        tableWaitMs: TABLE_WAIT_MS, fileWaitMs: FILE_WAIT_MS,
        now: () => Date.now(), steady: () => performance.now(), pid: process.pid, upMs: () => process.uptime() * 1000,
        query: connections.query,
        // loaded on first use, so the unit tests run without a database
        recorder: () => require('../aiops/healthRecorder'),
        archive: () => require('../archive/visitorRunner'),
        hardware: () => require('../hardware/settings'),
        waiting: (from, to) => require('../../core/pendingAudit').between(from, to, { max: MOST, wanted: (action) => kindOf(action) !== null }),
        readings: readWindow, diagnose, saved: savedCopies, ...given
    };
    const oneRead = createOneRead({ waitMs: d.tableWaitMs });
    // one row more than is used is asked for, so that a list that was cut is known to be cut
    async function askBy(endsAt, sql, params, factOf) {
        const rows = await d.query(sql, [...params.map((p) => (Array.isArray(p) ? p : new Date(p))), MOST + 1], endsAt);
        return { cut: rows.length > MOST, rows: rows.slice(0, MOST).map(factOf) };
    }

    // What the admin server's readings show between two times. readings: [{ line, at }]. holes: the times in which they do
    // not show whether the server ran on. restarted: whether it started again, null when they cannot tell
    function coverIn(readings, from, to) {
        const now = d.now();
        const began = now - d.upMs(); // the start of this very process, which has no reading yet in its first 30 seconds
        // up to the first reading after those times, because the recovery writes the end of a run right after a start
        const near = readings.filter((r, i) => r.at >= from && (i === 0 || readings[i - 1].at < to));
        const cover = coverOf(near.map((r) => r.line), from, to, now);
        const last = near.at(-1);
        // a reading that was not saved between two of one process hides no start, and neither does the time since a
        // reading of this very process
        const own = Boolean(last) && last.line.pid === d.pid && last.at >= began;
        const holes = cover.missing.filter(([start, , kind]) => kind !== 'unsaved' && !(own && start >= last.at));
        const starts = [began, ...cover.restarts.filter((r) => !r.edge).map((r) => r.at)];
        return { holes, restarted: starts.some((at) => at > from && at <= to) || (holes.length || cover.restarts.length ? null : false) };
    }

    // The checks in keys for the newest opening of the incident, read now. incident and events: as the store gives them.
    // endsAt: the time on the steady clock by which every read is over. What was not read by then is told as not read.
    // Gives { refused } when the incident gets no guide, and nothing is read then, else
    // { refused: null, opening, asked, checks, serverOnly }:
    //   opening:    the start of the opening (openingOf()), under which a step is saved
    //   asked:      the time asked about (timeAsked())
    //   checks:     the outcomes of the rules in the order of RECORDS, each with readAt, the time it was asked. cut is true
    //               when there were too many rows, so its count is "at least"
    //   serverOnly: what archiveThen() and waitsSince() need of the same moment, { runs, unread, lines }. It is never saved
    //               and never sent to a page. The runs of a closed incident end with the first one after its closing, or
    //               after the end of its archive when that is later
    async function recordsFor(incident, events, keys = RECORDS, endsAt = Infinity) {
        const refused = refusalOf(incident, events);
        if (refused) return { refused };
        const { start: opening, end } = openingOf(incident, events);
        const closed = incident.status === 'resolved';
        const until = closed ? end : null; // null while it is open, or when nothing shows when it was closed
        const ask = (...question) => askBy(endsAt, ...question);
        // two calls for one opening at the same moment share a read. Nothing is kept once it has ended
        const once = (kind, read) => oneRead(`${incident.id} ${opening} ${kind}`, () => read().catch((error) => {
            console.debug(`[maintenance] guide: ${kind} could not be read: ${error.code || error.message}`);
            throw error;
        }), Math.max(0, Math.min(['lines', 'servers'].includes(kind) ? d.fileWaitMs : d.tableWaitMs, endsAt - d.steady())));

        // A closed incident needs its rounds up to the first normal check after the closing. They end where the clock was
        // set back after it, or the rounds from before that would be in doubt as well. They also end a day after it: the
        // table is read up to there, and memory can go on days later without showing what lies in between
        const own = (rounds) => {
            const next = until === null ? -1 : rounds.findIndex((run, i) => run.at > until + DAY_MS || (rounds[i - 1]?.at > until && run.at < rounds[i - 1].at));
            return next < 0 ? rounds : rounds.slice(0, next);
        };

        // 1. The time asked about. The table is only read when memory does not show the last normal check, or begins after
        // the earliest time asked about. The server started since then, and when the clock was set back at that start, only
        // the older rounds show it: the rows from before it carry times that were never true. A clock that was behind and
        // was set forward while no server ran leaves nothing that shows it
        const recorder = d.recorder();
        const askedOf = (rounds, unread) => timeAsked({
            runs: rounds, unread, openedAt: opening, since: incident.evidence && incident.evidence.since, closed, closedAt: until,
            lastSeenAt: incident.last_seen_at, maxAgeMs: recorder.maxAgeMs('database'), now: d.now()
        });
        const memory = roundsInMemory(recorder.runs());
        let runs = own(memory);
        let asked = askedOf(runs, false);
        let laterCut = false;
        if (asked.lastNormal === null || memory[0].at > asked.exportsFrom) {
            // The alarm compares with the day before, so the last normal check lies in it. The rounds since the opening are
            // asked for apart, or those of an incident that has been open for days would push that day out of the list. A
            // round dated later than now is read as well: it shows that the clock was set back
            const [before, after] = await Promise.all([
                once('rounds before', () => ask(ROUNDS_SQL, [opening - DAY_MS, opening], (row) => row)),
                once('rounds after', () => ask(ROUNDS_SQL, [opening + 1, (until ?? d.now()) + DAY_MS], (row) => row))
            ]);
            const both = Boolean(before && after);
            if (both) runs = own(joinRounds(roundsInTable([...before.rows, ...after.rows]), memory));
            asked = askedOf(runs, !both || before.cut);
            laterCut = both && after.cut;
        }

        // 2. The facts of each check, all read at the same time and each with its own time limit
        const { from, to, exportsFrom, archiveTo } = asked;
        const readAt = d.now();
        // without a time to ask about there is nothing to read
        const inTime = (...question) => (from === null ? { cut: false, rows: [] } : ask(...question));
        const factsOf = {
            async archive() {
                const runner = d.archive();
                const before = runner.isBusy();
                const { cut, rows } = await inTime(ARCHIVES_SQL, [archiveTo + ROUND_MS, from, from - DAY_MS, runner.ACTIVE_STATUSES], (row) => ({
                    startedAt: timeOf(row.started_at), finishedAt: timeOf(row.finished_at), status: row.status, live: Boolean(runner.progressFor(row.id))
                }));
                // busy before or after: an archive can end, or begin, while its row is read. Then the check is asked again
                return { cut, rows, busy: before || runner.isBusy(), starting: d.upMs() < RECOVERY_MS, now: d.now() };
            },
            async exports() {
                // The entries that still wait on this PC are read before the table, because one can arrive there in between:
                // then it is in both and counts once. One of that time that could not be read may be an export:
                // a row without an action. A damaged one may be an export too, but trying again does not help there. When there is no time to ask about, the check already says why it is
                // not known
                const kept = asked.reason ? null : d.waiting(exportsFrom, archiveTo);
                const { cut, rows } = await inTime(AUDIT_SQL, [exportsFrom, archiveTo, JOB_ACTIONS], (row) => ({ at: timeOf(row.created_at), action: row.action, unended: Number(row.unended) === 1 }));
                const late = (kept ? kept.entries : []).filter((one) => !rows.some((row) => row.action === one.action && row.at === one.at));
                const lost = kept && (!kept.readable || kept.unread > 0 || kept.more);
                return { cut, rows: [...rows, ...late.map(({ at, action }) => ({ at, action })), ...(lost ? [{ at: null, action: null }] : [])], damaged: Boolean(kept) && kept.damaged > 0, keptFrom: readAt - AUDIT_KEEP_DAYS * DAY_MS };
            },
            async servers() {
                // the events of this opening alone: a closing that was not saved would join it with the one before
                const own = events.filter((event) => timeOf(event.at) >= opening);
                const [servers, saved] = await Promise.all([d.diagnose(incident, readAt, undefined, async () => own), d.saved(incident)]);
                // a copy of this opening that is there but could not be read may hold what the readings no longer show
                const copyUnread = !saved || saved.episodes.some((e) => e.unreadable && timeOf(e.episodeStart) === opening);
                return { copyUnread, diagnosis: shownFor(servers, saved), keptFrom: readAt - KEEP_DAYS * DAY_MS };
            },
            async pc() {
                const { readAlerts, read } = d.hardware();
                const { cpu, memory } = readAlerts();
                const { intervalSeconds, retentionDays } = read();
                const { cut, rows } = await inTime(SAMPLES_SQL, [from, Math.max(to, asked.over)], (row) => ({
                    at: timeOf(row.sampled_at), cpu: percentOf(row.cpu_percent), memory: percentOf(row.memory_percent)
                }));
                return { cut, rows, lines: { cpu: cpu.warn, memory: memory.warn }, stepSeconds: stepOf(rows, intervalSeconds), keptFrom: readAt - retentionDays * DAY_MS };
            }
        };
        const wanted = RECORDS.filter((key) => keys.includes(key));
        const linesFrom = (from ?? opening) - LINES_BEFORE_MS;
        const linesTo = until === null ? readAt : Math.min(until + LINES_BEFORE_MS, readAt);
        const [lines, ...facts] = await Promise.all([
            // no day file is older than the days they are kept and the one that is running
            once('lines', () => d.readings(Math.max(linesFrom, readAt - (KEEP_DAYS + 1) * DAY_MS), linesTo)),
            // a call that shares a read gets the time it was read for with it, so it never says more than was read
            ...wanted.map((key) => once(key, async () => ({ asked, readAt, ...await factsOf[key]() })))
        ]);
        const admin = ((lines && lines.admin) || []).map((line) => ({ line, at: timeOf(line.at) }));

        // 3. What the rules say about them. This is the only place where facts are handed to a rule
        const rules = {
            // the recovery after a restart writes its own time as the end of a run (visitorRunner.js)
            archive: ({ rows, ...more }) => archiveOutcome({
                ...more, rows: rows && rows.map((row) => ({ ...row, restarted: coverIn(admin, row.startedAt, row.finishedAt).restarted }))
            }),
            exports: exportsOutcome, servers: serversOutcome, pc: pcOutcome
        };
        const checks = wanted.map((key, i) => {
            const { cut, copyUnread, ...read } = { asked, readAt, ...facts[i] };
            const say = (more) => ({ ...rules[key]({ asked: read.asked, openedAt: opening, now: read.readAt, ...more }), readAt: read.readAt });
            const out = say(read);
            // the row that is missing, or the copy, could be the one that shows something. Without facts a rule says
            // that the check could not be read
            if (cut ? out.outcome !== 'lead' : copyUnread && ['not-recorded', 'too-old'].includes(out.reason)) return say({});
            return cut ? { ...out, cut } : out;
        });

        // archiveThen() knows the newest start of the admin server only. An older one lies in a hole of its readings, and
        // the first answers after it are often slow for that alone. So a round from a hole, or from soon after one, stays
        // in the list as a check without an answer: leaving it out would hide that something was not known then
        const { holes } = coverIn(admin, linesFrom, d.now());
        const unsure = (at) => holes.some(([a, b]) => at >= a && at <= b + WARM_UP_MS);
        // what came later belongs to another incident. An archive can end long after the closing, because it only writes
        // files once it has read its records
        const archive = checks.find((check) => check.key === 'archive');
        const over = until === null ? Infinity : Math.max(until, ...((archive && archive.runs) || []).map((run) => run.end)) + ROUND_MS;
        return {
            refused: null, opening, asked, checks,
            serverOnly: {
                runs: runs.filter((run, i) => i === 0 || runs[i - 1].at <= over)
                    .map((run) => (unsure(run.at) ? { ...run, results: run.results.map((r) => ({ ...r, latencyMs: null })) } : run)),
                unread: laterCut || asked.reason === 'unreadable', lines
            }
        };
    }
    return { recordsFor };
}

module.exports = { ...createRecords(), createRecords, roundsInMemory, roundsInTable, refusalOf, MOST, RECOVERY_MS };
// <Jun Kai end>
