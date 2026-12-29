// Owner: Role 3, Jun Kai.
// The incident engine behind anomaly detection on the System Health page: a tick runs the detectors and turns their
// anomalies into incidents (open, merge, reopen, auto-resolve); admins acknowledge, resolve and give a verdict. No SQL
// here: the engine talks to a store (memoryStore for the tests and the replay, sqlStore over the incidents tables).
// <Jun Kai start>
// Incident = { id, fingerprint, detector, kind, subject, severity info|warn|critical, status open|acknowledged|resolved,
//   title, explanation, evidence (object), opened_at, last_seen_at, acknowledged_at, acknowledged_by, resolved_at,
//   resolved_by ('auto' when it cleared by itself), resolve_note, verdict, verdict_by, verdict_at, occurrences }; dates are ISO strings.
const { clock: clockText } = require('../../core/clock');
const { TEST_PREFIX, isTest } = require('./fixes');
const { FAULTS } = require('../email/mailFault');
const { testIncident, testKinds, TEST_KIND_DEFAULT } = require('./testIncidents');

const SEVERITIES = ['info', 'warn', 'critical'];
const VERDICTS = ['correct', 'not-useful', 'false-alarm'];
const SEEN_EVERY_MS = 10 * 60 * 1000;      // a "seen" line every 10 minutes in the first hour of an incident
const SEEN_LATER_MS = 60 * 60 * 1000;      // then once an hour for a day
// after that one each time the incident became a 24th older, so 30 days give about 110 lines and a year about 175. Nothing
// is lost by it: the page takes the last time and the count from the incident's row, which every check updates
const DAY_MS = 24 * 60 * 60 * 1000;
const seenStep = (age) => Math.floor(Math.log(Math.max(1, age) / DAY_MS) / Math.log(25 / 24));
const LOOK_KEPT_MS = 5 * 60 * 1000; // how long the last look at an open incident counts as the state now, at least
const TEST_RESOLVE_MS = 10 * 60 * 1000;
// the "service down" faults of the two servers (detectors.js) whose false alarm stops keeping them quiet after this
const DOWN_QUIET_MS = 60 * 60 * 1000;
const DOWN_QUIET_KEYS = ['services:down:kiosk', 'services:down:database'];
const LIST_LIMIT = 50;
const LIST_MAX = 500;
const MAX = { fingerprint: 120, detector: 30, kind: 40, subject: 120, title: 200, note: 500, name: 50 };
const COLUMNS = ['fingerprint', 'detector', 'kind', 'subject', 'severity', 'status', 'title', 'explanation', 'evidence', 'opened_at', 'last_seen_at',
    'acknowledged_at', 'acknowledged_by', 'resolved_at', 'resolved_by', 'resolve_note', 'verdict', 'verdict_by', 'verdict_at', 'occurrences'];
const DATE_COLUMNS = ['opened_at', 'last_seen_at', 'acknowledged_at', 'resolved_at', 'verdict_at'];
const EMPTY_ROW = {
    fingerprint: '', detector: '', kind: '', subject: null, severity: 'warn', status: 'open', title: '', explanation: null, evidence: null,
    opened_at: null, last_seen_at: null, acknowledged_at: null, acknowledged_by: null, resolved_at: null, resolved_by: null, resolve_note: null,
    verdict: null, verdict_by: null, verdict_at: null, occurrences: 1
};

const cut = (value, max) => (value === null || value === undefined ? null : String(value).slice(0, max));
const toDate = (value) => {
    if (value === null || value === undefined || value === '') return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
};
const iso = (value) => { const date = toDate(value); return date ? date.toISOString() : null; };
const ms = (value) => { const date = toDate(value); return date ? date.getTime() : 0; };
const rank = (severity) => SEVERITIES.indexOf(severity);
const minutesToMs = (value, fallback) => (Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : fallback) * 60 * 1000;
const idOf = (id) => { const n = Number(id); return Number.isInteger(n) && n > 0 ? n : null; };
const clampLimit = (limit) => { const n = Math.floor(Number(limit)); return Number.isFinite(n) && n > 0 ? Math.min(n, LIST_MAX) : LIST_LIMIT; };
// the start of a time window for list() (ms, a Date or an ISO time); null when there is none or it cannot be read.
// The open incidents are always listed; the window only drops incidents that closed before it.
const sinceOf = (value) => { const date = value === null || value === undefined ? null : toDate(value); return date ? date.getTime() : null; };
const parseJson = (value) => {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value !== 'string') return value;
    try { return JSON.parse(value); } catch (error) { return null; }
};
// the same round trip MySQL gives a JSON column: strings are parsed, undefined keys and Dates become plain JSON
const jsonCopy = (value) => { const parsed = parseJson(value); return parsed === null ? null : JSON.parse(JSON.stringify(parsed)); };
const isOpen = (row) => row.status === 'open' || row.status === 'acknowledged';
const byOpen = (a, b) => (a.status === 'open' ? 0 : 1) - (b.status === 'open' ? 0 : 1) || ms(b.last_seen_at) - ms(a.last_seen_at) || b.id - a.id;
const byResolved = (a, b) => ms(b.resolved_at) - ms(a.resolved_at) || b.id - a.id;
// of closed incidents, newest first: the one whose facts begin at started, or else the newest
const beganAt = (rows, started) => rows.find((row) => started && row.evidence && row.evidence.since === started) || rows[0] || null;

// what a detector gave, trimmed to the table columns; an unknown severity counts as warn
function cleanAnomaly(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const detector = cut(raw.detector, MAX.detector);
    const kind = cut(raw.kind, MAX.kind);
    if (!detector || !kind) return null;
    const subject = raw.subject === null || raw.subject === undefined || raw.subject === '' ? null : cut(raw.subject, MAX.subject);
    return {
        detector, kind, subject,
        fingerprint: cut(raw.fingerprint || `${detector}:${kind}:${subject || '-'}`, MAX.fingerprint),
        severity: SEVERITIES.includes(raw.severity) ? raw.severity : 'warn',
        title: cut(raw.title || `${detector}: ${kind}`, MAX.title),
        explanation: raw.explanation === null || raw.explanation === undefined ? null : String(raw.explanation),
        evidence: raw.evidence && typeof raw.evidence === 'object' ? raw.evidence : null
    };
}

// A database outage that outage.js counted while nothing could be saved, as a services:down:database anomaly that is
// already over. record: { since, until, lastFailedAt, failures, message, endKnown, pathFailures, timedOut, waitedMs,
// about }, times in ms. timedOut: how many of the failed checks ended because no answer came in time (a database that hangs or
// is too slow, where a refused connection fails at once). With one of those the words say "not answering" and "got no
// answer", which is true for both kinds, and not "down" or "could not reach". about: only the checks that come once a minute
// saw its beginning and its end, so its length is not sure.
const OUTAGE_FINGERPRINT = 'services:down:database';
const SGT_OFFSET = 8 * 60 * 60 * 1000;
const clock = (value) => clockText(ms(value));
const dateOf = (value) => new Date(ms(value) + SGT_OFFSET).toLocaleDateString('en-SG', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
// two times of one text; both get their date when they are not on the same day in Singapore
const clocks = (a, b) => [a, b].map((value) => (dateOf(a) === dateOf(b) ? clock(value) : `${clock(value)} on ${dateOf(value)}`));
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
// over 2 hours, minutes are hard to read
const lengthOf = (minutes) => (minutes <= 120 ? plural(minutes, 'minute') : plural(Math.floor(minutes / 60), 'hour') + (minutes % 60 ? ` ${plural(minutes % 60, 'minute')}` : ''));
const count = (value) => Math.max(0, Math.floor(Number(value) || 0));

// sign offs were saved in that time, and nobody can say whether others were lost (engine.js withoutSaves)
const LOST_UNKNOWN = 'Which sign offs were lost could not be read, so a part of it between two saved sign offs counts only from half a minute on.';

function outageAnomaly(record) {
    const { since, until, lastFailedAt } = record;
    const endKnown = record.endKnown !== false;
    const failures = count(record.failures);
    const pathFailures = count(record.pathFailures);
    // between the two times as they are shown, which are cut to the minute
    const minutes = Math.max(1, Math.floor(until / 60000) - Math.floor(since / 60000));
    const message = String(record.message || '').trim().slice(0, 140);
    const timedOut = Math.min(failures, count(record.timedOut));
    const waited = Math.round(count(record.waitedMs) / 1000);
    // the only place that counts how long it was: the pages take it from the title (incidentLasted in frontend/admin/js/incidents.js)
    const length = until - since < 60000 ? 'less than a minute' : (record.about ? 'about ' : '') + lengthOf(minutes);
    if (count(record.times) > 1) return comingAndGoing(record, { length, message, failures, pathFailures, timedOut });
    const found = timedOut ? 'got no answer from' : 'could not reach';
    const [from, to] = clocks(since, endKnown ? until : lastFailedAt);
    const parts = [endKnown
        ? `The anomaly detection ${found} the MySQL database from ${from} to ${to} Singapore time${record.cut ? '' : ` (${plural(failures, 'failed check')})`}.`
        : `The anomaly detection ${found} the MySQL database from ${from} Singapore time. The last failed check was at ${to}, then the server stopped or the PC went to sleep, so the time the database answered again is not known.`];
    if (timedOut) {
        const which = timedOut < failures ? `${timedOut} of these checks` : failures === 1 ? 'That check' : 'Each of these checks';
        const longest = waited ? ` (the longest wait for an answer was ${waited < 120 ? plural(waited, 'second') : plural(Math.round(waited / 60), 'minute')})` : '';
        parts.push(`${which} ended because the database did not answer in time${longest}${timedOut < failures ? '; in the others the connection to the database failed.' : '.'}`);
    }
    parts.push(record.savesKnown === false ? 'This incident was written when the database answered again.' : 'Feedback, health results and incidents could not be saved in that time, so this incident was written when the database answered again.');
    if (record.lostKnown === false) parts.push(LOST_UNKNOWN);
    if (pathFailures) parts.push(`The visitor path check could not save its test row ${pathFailures === 1 ? 'once' : plural(pathFailures, 'time')} in that time.`);
    if (message) parts.push(`Last error: ${message}`);
    return {
        detector: 'services', kind: 'down', subject: 'database', fingerprint: OUTAGE_FINGERPRINT, severity: 'critical',
        title: `Database ${timedOut ? 'not answering' : 'down'} ${endKnown ? `for ${length}` : `(last failed check ${to})`}`,
        explanation: parts.join(' '),
        evidence: {
            metric: 'database', status: 'down', runs: failures, since: iso(since), until: iso(until), minutes, value: minutes, unit: 'minutes',
            summary: message, pathFailures, endKnown, ...(timedOut ? { timedOut } : {})
        }
    };
}

// A database that keeps coming and going (maintenance/databaseWatch.js) is one incident, however often it went: open while it
// lasts, closed once it has answered for a minute. stretches: [from, to] in ms of each time it did not answer. Only these are
// down time (reliability.js), because the sign offs in between were saved. An empty list: nothing proves how long it was away
function comingAndGoing(record, { length, message, failures, pathFailures, timedOut }) {
    const known = !(record.stretches && !record.stretches.length);
    const times = count(record.times), away = known ? Math.max(1, Math.round(count(record.awayMs) / 1000)) : 0;
    const open = record.open === true, [from, to] = clocks(record.since, record.until);
    const parts = [
        `The MySQL database did not answer ${times} separate times ${open ? `since ${from}` : `between ${from} and ${to}`} Singapore time${known ? `, together for about ${away < 120 ? plural(away, 'second') : lengthOf(Math.round(away / 60))}` : ''}.`,
        ...(open ? ['It counts as working again once it has answered for a minute.'] : record.cut ? [] : ['After that it answered for a minute.']),
        ...(!known ? ['The database answered in between, so how long it was away is not known.'] : record.savesKnown === false ? [] : [open ? 'A sign off can be lost each time it is away.' : 'Feedback and health results could not be saved each time it was away.'])
    ];
    if (record.lostKnown === false) parts.push(LOST_UNKNOWN);
    if (message) parts.push(`Last error: ${message}`);
    return {
        detector: 'services', kind: 'down', subject: 'database', fingerprint: OUTAGE_FINGERPRINT, severity: 'critical',
        title: open ? 'Database comes and goes' : `Database came and went for ${length}`,
        explanation: parts.join(' '),
        evidence: {
            metric: 'database', status: 'down', runs: failures, since: iso(record.since), value: times, unit: 'times', times, awaySeconds: away,
            summary: message, pathFailures, endKnown: true, ...(open ? {} : { until: iso(record.until), stretches: record.stretches }), ...(timedOut ? { timedOut } : {})
        }
    };
}

// A restart of the admin server by startAll.js (core/starter.js), handed over by the run log through
// starterRestarts.js, as a services:restarted:admin anomaly that is already over. record: { since, until, code, signal,
// attempts, stop, held }, times in ms; held: the admin server was still running a minute after that start
const RESTART_FINGERPRINT = 'services:restarted:admin';

function restartAnomaly(record) {
    const { since, until } = record;
    const seconds = Math.max(0, Math.round((until - since) / 1000));
    const attempts = Math.max(1, count(record.attempts));
    const code = Number.isInteger(record.code) ? record.code : null;
    const signal = typeof record.signal === 'string' && record.signal ? record.signal.slice(0, 12) : null;
    const how = signal ? `signal ${signal}` : code !== null ? `exit code ${code}` : 'no exit code';
    const held = record.held === true;
    const stop = String(record.stop || '').trim().slice(0, 300);
    const parts = [
        `The admin server stopped by itself at ${clock(since)} Singapore time (${how}).`,
        `startAll.js started it again ${plural(seconds, 'second')} later${attempts > 1 ? `, after ${attempts} tries` : ''}. In that time the tablets could not reach it, so visitors could not give feedback, and the admin pages and the health checks were not available.`,
        held
            ? 'The admin server was still running a minute after that start, so the restart worked.'
            : 'It stopped again before a check could see it running for a minute, so this restart is not counted as a fix.'
    ];
    if (stop) parts.push(`How it stopped: ${stop}`);
    return {
        detector: 'services', kind: 'restarted', subject: 'admin', fingerprint: RESTART_FINGERPRINT, severity: 'warn',
        title: held ? 'Admin server stopped and was started again by itself' : 'Admin server stopped, and its restart did not last',
        explanation: parts.join(' '),
        evidence: {
            metric: 'admin', status: 'restarted', since: iso(since), until: iso(until), seconds, value: seconds, unit: 'seconds',
            code, signal, attempts, held, summary: stop
        }
    };
}

// An update that the installer put back (Install-Kiosk.ps1), handed over through updatePutBacks.js, as a
// services:put-back:update anomaly that is already over. record: { since, until, from, to, check, summary, reason,
// tried, restored }, times in ms; check: what update-check.js found, where regression means the new version failed a
// visitor path step that worked before the update; tried: the database changes had started
const PUTBACK_FINGERPRINT = 'services:put-back:update';

function putBackAnomaly(record) {
    const { since, until } = record;
    const minutes = Math.max(1, Math.round((until - since) / 60000));
    const name = (value) => (value ? `build ${String(value).slice(0, 20)}` : null);
    const from = name(record.from) || 'the previous build';
    const to = name(record.to) || 'the new build';
    const regression = record.check === 'regression';
    const tried = record.tried === true;
    const restored = record.restored === true;
    const summary = String(record.summary || '').trim().replace(/\.$/, '').slice(0, 600);
    const reason = String(record.reason || '').trim().replace(/\.$/, '').slice(0, 300);
    const [began, ended] = clocks(since, until);
    const parts = [
        `An update from ${from} to ${to} started at ${began} Singapore time.`,
        regression
            ? `The new version failed a visitor path step that worked before the update, so the installer put ${from} back at ${ended}.`
            : `The update did not finish, so the installer put ${from} back at ${ended}.`
    ];
    if (regression && summary) parts.push(`${summary}.`);
    else if (!regression && reason) parts.push(`What stopped it: ${reason}.`);
    if (restored) parts.push('The database changes of the update were undone from the backup taken before it.');
    else if (tried) parts.push('The database was not changed.');
    parts.push('The kiosk was stopped while the update ran, so visitors could not give feedback in that time.');
    parts.push(tried
        ? `The nightly update (when it is on) does not try ${to} again. Run update.cmd on the server PC to try it by hand, or wait for a newer build.`
        : 'The nightly update (when it is on) tries it again.');
    return {
        detector: 'services', kind: 'put-back', subject: 'update', fingerprint: PUTBACK_FINGERPRINT, severity: 'warn',
        title: regression ? `Update to ${to} failed its check and was put back` : `Update to ${to} failed and was put back`,
        explanation: parts.join(' '),
        evidence: {
            metric: 'update', status: 'put-back', since: iso(since), until: iso(until), minutes,
            from: record.from ? String(record.from).slice(0, 20) : null, to: record.to ? String(record.to).slice(0, 20) : null,
            check: typeof record.check === 'string' ? record.check.slice(0, 20) : null, tried, restored
        }
    };
}

// store: memoryStore() or sqlStore(db); settings() is read on every tick; load() builds the detectors' input;
// audit(action, by, id) is the caller's logAudit; detect and settings default to the aiops modules, loaded on first use;
// onOpen(id, anomaly, at) runs after an incident opens or reopens, without holding up the check, and its errors are only logged
function createEngine({ store, detect, now = () => new Date(), settings, load, audit = () => {}, onOpen = null } = {}) {
    if (!store) throw new Error('createEngine needs a store');
    if (typeof load !== 'function') throw new Error('createEngine needs load()');
    const runDetect = detect || ((input, current) => require('./detectors').runAll(input, current));
    const readSettings = settings || (() => require('./settings').read());
    const seenAt = new Map(); // incident id -> ms of its last timeline entry, so 'seen' is written every 10 minutes at most
    let running = null;

    const record = (action, by, id) => {
        try {
            const result = audit(action, by, id);
            if (result && typeof result.catch === 'function') result.catch((error) => console.warn(`[aiops] audit ${action} failed: ${error.message}`));
        } catch (error) {
            console.warn(`[aiops] audit ${action} failed: ${error.message}`);
        }
    };

    const openIncident = async (anomaly, at) => {
        const id = await store.insert({ ...EMPTY_ROW, ...anomaly, status: 'open', opened_at: at, last_seen_at: at, occurrences: 1 });
        await store.addEvent(id, 'opened', { severity: anomaly.severity, title: anomaly.title }, at);
        seenAt.set(id, ms(at));
        return id;
    };

    const valueOf = (evidence) => (evidence && typeof evidence.value === 'number' ? evidence.value : null);

    // A disk gets emptier again, so its open incident is told anew at every check: the title, the text and the numbers are the ones
    // of now, as on the pages. most: the fullest level so far. The words of its first find stay in its 'opened' event, and the
    // severity never goes down. Nothing is written when nothing changed. value without evidence: the level of the words, and the
    // numbers of its first find stay
    const isDisk = ({ detector, subject }) => detector === 'disk' || (detector === 'drift' && subject === 'disk');
    const toldNow = (incident, { title, explanation, value = valueOf(incident.evidence), evidence = { ...incident.evidence, value } }) => {
        const old = incident.evidence;
        if (title === incident.title && explanation === incident.explanation && valueOf(evidence) === valueOf(old)) return {};
        return { title, explanation, evidence: { ...evidence, most: Math.max(...[old && old.most, valueOf(old), valueOf(evidence)].filter(Number.isFinite)) } };
    };

    // a CPU or memory level goes on with the usual level from its opening, also when the incident comes back (asOpened)
    const mergeIncident = async (incident, found, at) => {
        const anomaly = require('./detectors').asOpened(incident, found);
        const fields = { last_seen_at: at, occurrences: (Number(incident.occurrences) || 1) + 1 };
        const worse = rank(anomaly.severity) > rank(incident.severity);
        const higher = valueOf(anomaly.evidence) !== null && (valueOf(incident.evidence) === null || valueOf(anomaly.evidence) > valueOf(incident.evidence));
        // the incident shows the worst state seen so far (a fuller disk, a longer outage); the timeline keeps the steps
        // The help for a mail login follows what the check says now: a password that is refused after the network came back
        // needs other steps than a server that cannot be reached
        const summaryOf = (evidence) => (evidence && typeof evidence.summary === 'string' ? evidence.summary : null);
        const otherFault = anomaly.detector === 'services' && anomaly.subject === 'email' && summaryOf(anomaly.evidence) !== null && summaryOf(anomaly.evidence) !== summaryOf(incident.evidence);
        // once a sign in was refused, a later answer about the network does not make the password right again
        const refused = otherFault && ((incident.evidence && incident.evidence.refused === true) || summaryOf(incident.evidence) === FAULTS.refused);
        if (isDisk(anomaly)) Object.assign(fields, toldNow(incident, anomaly));
        else if (worse || higher || otherFault) Object.assign(fields, { title: anomaly.title, explanation: anomaly.explanation, evidence: refused ? { ...anomaly.evidence, refused: true } : anomaly.evidence });
        if (worse) {
            fields.severity = anomaly.severity;
            await store.addEvent(incident.id, 'severity', { from: incident.severity, to: anomaly.severity, title: anomaly.title }, at);
            seenAt.set(incident.id, ms(at));
        }
        const lastSeen = ms(incident.last_seen_at), age = ms(at) - ms(incident.opened_at);
        // after a server restart the last line is not known: counted from the last check that saw it, so a restart adds none
        if (!seenAt.has(incident.id)) seenAt.set(incident.id, lastSeen);
        const due = age < DAY_MS ? ms(at) - seenAt.get(incident.id) >= (age < SEEN_LATER_MS ? SEEN_EVERY_MS : SEEN_LATER_MS)
            : seenStep(age) > seenStep(lastSeen - ms(incident.opened_at));
        if (due) {
            const detail = { occurrences: fields.occurrences };
            if (anomaly.evidence && typeof anomaly.evidence.value === 'number') detail.value = anomaly.evidence.value;
            await store.addEvent(incident.id, 'seen', detail, at);
            seenAt.set(incident.id, ms(at));
        }
        await store.update(incident.id, fields);
    };

    // the same problem came back within the cooldown: the incident describes the new episode; the verdict stays
    const reopenIncident = async (incident, found, at) => {
        const anomaly = require('./detectors').asOpened(incident, found);
        await finishHistory(incident);
        const fields = {
            status: 'open', last_seen_at: at, occurrences: (Number(incident.occurrences) || 1) + 1,
            severity: anomaly.severity, title: anomaly.title, explanation: anomaly.explanation, evidence: anomaly.evidence,
            acknowledged_at: null, acknowledged_by: null, resolved_at: null, resolved_by: null, resolve_note: null
        };
        await store.update(incident.id, fields);
        await store.addEvent(incident.id, 'reopened', { severity: anomaly.severity, title: anomaly.title }, at);
        seenAt.set(incident.id, ms(at));
        return incident.id;
    };

    // the returned promise is only for tests; the check never waits for it
    const opened = (id, anomaly, at) => {
        if (typeof onOpen !== 'function') return null;
        return Promise.resolve()
            .then(() => onOpen(id, anomaly, at))
            .catch((error) => console.warn(`[aiops] after opening incident ${id}: ${error.message}`));
    };

    // reason: why it closed without the readings going back to normal ('detector-off', 'not-soon'); none for the normal case
    const autoResolve = async (incident, at, reason) => {
        await store.update(incident.id, { status: 'resolved', resolved_at: at, resolved_by: 'auto', resolve_note: null });
        await store.addEvent(incident.id, 'resolved', reason ? { auto: true, reason } : { auto: true }, at);
        seenAt.delete(incident.id);
    };

    const startsWithAny = (prefixes, fingerprint) => prefixes.some((prefix) => typeof prefix === 'string' && prefix !== '' && String(fingerprint).startsWith(prefix));

    // A false alarm stays quiet: while the same fault keeps coming back (seen within clearAfterMinutes plus two
    // checks), no incident opens for it. Worse than the marked severity, or after the quiet ends, a new one opens.
    const quiet = new Map(); // fingerprint -> { id, by, at } of the quiet incident, for the Maintenance page
    // id of an open incident -> when a check looked for its fault and did not find it any more (ms). The incident closes when
    // it stays that way for clearAfterMinutes
    let gone = new Map();
    let unlooked = -Infinity; // the last check that held the incident of a rising disk, because there was no reading
    let lookKeptMs = LOOK_KEPT_MS;
    const quietSince = (current, at) => ms(at) - minutesToMs(current.clearAfterMinutes, 10)
        - 2 * 1000 * (Number(current.intervalSeconds) > 0 ? Number(current.intervalSeconds) : 60);
    const quietEntry = (row) => ({ id: row.id, by: row.verdict_by || null, at: iso(row.verdict_at) });
    // a server that is still down DOWN_QUIET_MS after its false alarm was marked opens a new incident, so one wrong
    // click cannot leave it down for good; a mark with no saved time stays quiet as before
    const quietEnded = (row, at) => DOWN_QUIET_KEYS.includes(row.fingerprint) && !!toDate(row.verdict_at)
        && ms(at) - ms(row.verdict_at) >= DOWN_QUIET_MS;

    async function runTick() {
        const current = readSettings() || {};
        const at = iso(now());
        const result = { skipped: null, at, anomalies: 0, opened: 0, merged: 0, resolved: 0, quiet: 0, states: {}, notes: {} };
        if (current.enabled === false) return { ...result, skipped: 'disabled' };
        const input = await load();
        const open = await store.listOpen();
        const detected = (await runDetect({ ...input, open }, current)) || {};
        const anomalies = Array.isArray(detected.anomalies) ? detected.anomalies : [];
        const wanted = new Map(); // one anomaly per fingerprint this tick, the highest severity wins
        for (const raw of anomalies) {
            const anomaly = cleanAnomaly(raw);
            if (!anomaly) continue;
            const other = wanted.get(anomaly.fingerprint);
            if (!other || rank(anomaly.severity) > rank(other.severity)) wanted.set(anomaly.fingerprint, anomaly);
        }
        const openByFingerprint = new Map(open.map((incident) => [incident.fingerprint, incident]));
        const cooldownMs = minutesToMs(current.cooldownMinutes, 30);
        const quietByFingerprint = new Map(); // the newest quiet false alarm per fingerprint
        for (const row of await store.listQuiet(quietSince(current, at))) {
            if (!isTest(row) && !quietByFingerprint.has(row.fingerprint)) quietByFingerprint.set(row.fingerprint, row);
        }
        const openedNow = new Set();
        for (const anomaly of wanted.values()) {
            const existing = openByFingerprint.get(anomaly.fingerprint);
            if (existing) {
                await mergeIncident(existing, anomaly, at);
                result.merged++;
                continue;
            }
            const marked = quietByFingerprint.get(anomaly.fingerprint);
            if (marked && rank(anomaly.severity) <= rank(marked.severity) && !quietEnded(marked, at)) {
                await store.update(marked.id, { last_seen_at: at });
                result.quiet++;
                continue;
            }
            const earlier = cooldownMs > 0 ? await store.findResolvedSince(anomaly.fingerprint, ms(at) - cooldownMs) : null;
            // a false alarm is never reopened: its verdict would sit on a new problem
            const id = earlier && earlier.verdict !== 'false-alarm' ? await reopenIncident(earlier, anomaly, at) : await openIncident(anomaly, at);
            opened(id, anomaly, at);
            openedNow.add(anomaly.fingerprint);
            result.opened++;
        }
        const clearMs = minutesToMs(current.clearAfterMinutes, 10);
        // held: nothing looked at these in this check (quiet hours, a PC that just woke up, a detector that failed), so
        // they stay as they are; closed: their detector is switched off, so they are closed at once
        const held = Array.isArray(detected.held) ? detected.held : [];
        const closed = Array.isArray(detected.closed) ? detected.closed : [];
        // still: the newest check still finds the fault, but not enough of it for an alarm. It is not over, so its incident
        // stays open and counts as seen. says: how such a one is told now (toldNow), by its fingerprint
        const still = Array.isArray(detected.still) ? detected.still : [], says = detected.says || {};
        // calm: a rise that needs nobody at the speed of now, so its incident says that when it closes
        const calm = Array.isArray(detected.calm) ? detected.calm : [];
        // unread: this check did not judge these either, so they may close, but nobody may say that their fault is gone
        const unread = Array.isArray(detected.unread) ? detected.unread : [];
        quiet.clear();
        for (const [fingerprint, row] of quietByFingerprint) {
            if (openByFingerprint.has(fingerprint) || openedNow.has(fingerprint)) continue;
            // a held false alarm stays quiet, like a held incident stays open
            if (!wanted.has(fingerprint) && (startsWithAny(held, fingerprint) || still.includes(fingerprint))) await store.update(row.id, { last_seen_at: at });
            quiet.set(fingerprint, quietEntry(row));
        }
        // two checks can be up to 10 minutes apart, and the last one counts at least until the next one
        lookKeptMs = Math.max(LOOK_KEPT_MS, 1.5 * (Number(current.intervalSeconds) || 0) * 1000);
        const notFound = new Map(), asBefore = (incident) => { if (gone.has(incident.id)) notFound.set(incident.id, gone.get(incident.id)); };
        for (const incident of open) {
            if (wanted.has(incident.fingerprint)) continue;
            // a test incident closes 10 minutes after it opened, whatever its detector does
            const test = isTest(incident);
            if (!test && startsWithAny(closed, incident.fingerprint)) {
                await autoResolve(incident, at, 'detector-off');
                result.resolved++;
                continue;
            }
            if (still.includes(incident.fingerprint)) {
                await store.update(incident.id, { last_seen_at: at, ...(says[incident.fingerprint] ? toldNow(incident, says[incident.fingerprint]) : {}) });
                continue;
            }
            if (!test && startsWithAny(held, incident.fingerprint)) {
                asBefore(incident);
                const words = says[incident.fingerprint] ? toldNow(incident, says[incident.fingerprint]) : {};
                if (words.title) await store.update(incident.id, words);
                if (incident.fingerprint === 'drift:rising:disk') unlooked = ms(at);
                continue;
            }
            // a rise of the disk that was held had no reading for a day: the quiet minutes only count from the first one after it
            const age = ms(at) - Math.max(ms(test ? incident.opened_at : incident.last_seen_at), incident.fingerprint === 'drift:rising:disk' ? unlooked : -Infinity);
            if (age < (test ? TEST_RESOLVE_MS : clearMs)) {
                if (startsWithAny(unread, incident.fingerprint)) asBefore(incident);
                else notFound.set(incident.id, ms(at));
                continue;
            }
            await autoResolve(incident, at, calm.includes(incident.fingerprint) ? 'not-soon' : null);
            result.resolved++;
        }
        gone = notFound;
        return { ...result, anomalies: anomalies.length, states: detected.states || {}, notes: detected.notes || {} };
    }

    // a tick that starts while one runs (run-now during the timer's tick) just waits for that one
    function tick() {
        if (!running) running = runTick().finally(() => { running = null; });
        return running;
    }

    async function acknowledge(id, by) {
        const incident = await store.get(id);
        if (!incident || incident.status !== 'open') return incident;
        const at = iso(now());
        await store.update(incident.id, { status: 'acknowledged', acknowledged_at: at, acknowledged_by: cut(by, MAX.name) });
        await store.addEvent(incident.id, 'acknowledged', { by }, at);
        record('AIOPS_INCIDENT_ACKNOWLEDGE', by, incident.id);
        return store.get(incident.id);
    }

    async function resolve(id, by, note) {
        const incident = await store.get(id);
        if (!incident || incident.status === 'resolved') return incident;
        const at = iso(now());
        const cleanNote = typeof note === 'string' && note.trim() ? note.trim().slice(0, MAX.note) : null;
        await store.update(incident.id, { status: 'resolved', resolved_at: at, resolved_by: cut(by, MAX.name), resolve_note: cleanNote });
        await store.addEvent(incident.id, 'resolved', { by, note: cleanNote }, at);
        seenAt.delete(incident.id);
        record('AIOPS_INCIDENT_RESOLVE', by, incident.id);
        return store.get(incident.id);
    }

    async function setVerdict(id, verdict, by) {
        if (!VERDICTS.includes(verdict)) throw Object.assign(new Error('The verdict must be correct, not-useful or false-alarm'), { status: 400 });
        const incident = await store.get(id);
        if (!incident) return null;
        const at = iso(now());
        await store.update(incident.id, { verdict, verdict_by: cut(by, MAX.name), verdict_at: at });
        await store.addEvent(incident.id, 'verdict', { by, verdict }, at);
        record('AIOPS_INCIDENT_VERDICT', by, incident.id);
        // a false alarm on an open incident also closes it, so nobody has to press Resolve as well
        if (verdict === 'false-alarm' && isOpen(incident)) {
            await store.update(incident.id, { status: 'resolved', resolved_at: at, resolved_by: cut(by, MAX.name), resolve_note: null });
            await store.addEvent(incident.id, 'resolved', { by, reason: 'false-alarm' }, at);
            seenAt.delete(incident.id);
            record('AIOPS_INCIDENT_RESOLVE', by, incident.id);
        }
        const saved = await store.get(incident.id);
        if (verdict !== 'false-alarm') {
            if (quiet.has(saved.fingerprint) && quiet.get(saved.fingerprint).id === saved.id) quiet.delete(saved.fingerprint);
        } else if (!isTest(saved) && saved.status === 'resolved' && ms(saved.last_seen_at) >= quietSince(readSettings() || {}, at)) {
            quiet.set(saved.fingerprint, quietEntry(saved));
        }
        return saved;
    }

    // the false alarms that keep their fault quiet now, as { fingerprint: { id, by, at } }
    const quietList = () => Object.fromEntries(quiet);
    // What the last look at an open incident says about its fault: 'found', 'gone' (not found any more), or 'old' when that look
    // is older than lookKeptMs, so nobody knows how it is now: detection is off, quiet hours, no reading. The page says only
    // of a found fault that it is there now. null for a test incident, which nothing looks for
    function lookOf(incident) {
        if (isTest(incident)) return null;
        const missed = gone.has(incident.id) ? gone.get(incident.id) : -Infinity, seen = ms(incident.last_seen_at);
        if (!(Math.abs(ms(iso(now())) - Math.max(missed, seen)) <= lookKeptMs)) return 'old';
        return missed > seen ? 'gone' : 'found';
    }

    // Send test incident: one incident with made up numbers, of the kind the admin picked (testIncidents.js), with its real detector so
    // the page, the advisor and the steps treat it like the real thing; the tick closes it 10 minutes after it opened
    async function openTest(by, kind = TEST_KIND_DEFAULT) {
        const at = iso(now());
        const nowMs = ms(at);
        const row = testIncident(kind === undefined || kind === null || kind === '' ? TEST_KIND_DEFAULT : String(kind), nowMs, by);
        if (!row) throw Object.assign(new Error(`Choose a test incident: ${testKinds().map((k) => k.key).join(', ')}`), { status: 400 });
        const id = await store.insert({ ...EMPTY_ROW, ...row, status: 'open', opened_at: at, last_seen_at: at, occurrences: 1 });
        await store.addEvent(id, 'opened', { by, test: true, severity: row.severity }, at);
        seenAt.set(id, nowMs);
        record('AIOPS_TEST_INCIDENT', by, id);
        return store.get(id);
    }

    // An incident that is already over when it is saved (an outage, a restart, an update put back). The row is saved before
    // its events. When the database goes away or the server stops in between, the same record comes again: the row is found
    // by its start, also when another one of its kind closed later, and the history gets only what it does not have yet.
    // An outage can come again with another end. It only went on when a check failed at the saved end or later (lastSeen);
    // after a restart the end is worked out anew from older failed checks, and the saved one stays. cooldownMs: one closed
    // within that time opens and closes again (0: never), unless it was marked a false alarm: its verdict would sit on a
    // new problem. open: the incident of the same fault that is still open; it takes the times and closes
    async function savePast(anomaly, { since, until, lastSeen = until, reason, cooldownMs = 0, open = null }) {
        // An incident that a check opened after the last time the database was away closes at the earliest when it opened
        if (open) until = Math.max(until, ...(await store.events(open.id)).filter((event) => ['opened', 'reopened'].includes(event.type)).map((event) => ms(event.at)));
        // An outage whose end nobody saw (endKnown false) keeps when it was saved: the database answered then (answeredBy)
        const evidence = anomaly.evidence.endKnown === false ? { ...anomaly.evidence, answeredBy: iso(now()) } : anomaly.evidence;
        const closing = (from) => ({ auto: true, reason, ...(from && from.endKnown === false ? { endKnown: false, answeredBy: from.answeredBy || null } : {}), ...(from && from.stretches ? { stretches: from.stretches } : {}) });
        const facts = {
            severity: anomaly.severity, title: anomaly.title, explanation: anomaly.explanation, evidence, last_seen_at: iso(lastSeen),
            status: 'resolved', resolved_at: iso(until), resolved_by: 'auto', resolve_note: null
        };
        let back = closing(evidence);
        let row = open || await store.findResolvedSince(anomaly.fingerprint, since - cooldownMs, iso(since)), end = until;
        if (row && row.evidence && row.evidence.since === iso(since)) {
            const savedEnd = ms(row.resolved_at);
            if (lastSeen >= savedEnd && savedEnd < until) await store.update(row.id, facts);
            else back = closing(row.evidence);
            if (lastSeen < savedEnd) end = savedEnd;
        } else if (open || (row && cooldownMs > 0 && row.verdict !== 'false-alarm')) {
            if (!open) await finishHistory(row, closing(row.evidence));
            const fresh = open ? {} : { acknowledged_at: null, acknowledged_by: null };
            await store.update(row.id, { ...facts, ...fresh, occurrences: (Number(row.occurrences) || 1) + 1 });
        } else {
            row = { ...anomaly, ...facts, opened_at: iso(since), occurrences: 1 };
            row.id = await store.insert(row);
        }
        seenAt.delete(row.id);
        await addPastEvents(row, anomaly, since, end, back);
        return row.id;
    }

    // Before a closed incident opens again: a history that a drop cut short is finished, or the time between the two would
    // count as down as well. A start nobody knows counts no time
    async function finishHistory(row, back = { auto: true }) {
        const closedAt = ms(row.resolved_at);
        await addPastEvents(row, row, ms(row.evidence && row.evidence.since) || closedAt, closedAt, row.resolved_by === 'auto' ? back : { by: row.resolved_by });
    }

    // What the history of that incident still owes, in the order it is saved: how it opened, then that it closed. With an
    // end of its own already (an earlier outage, one that went on, a closing by hand in the middle) it opens again at the
    // start of this one. Times that overlap count once (episodes.js). An outage that began before the one before it was
    // saved (answeredBy) went on through a pause of the checks: no check found the database answering in between. Its
    // opening says so in stillDown: the first failed check, and each pause as [last failed check before it, first after it].
    // Its title then names the end and no length, because the length of the last part is not how long it was down
    async function addPastEvents(row, { severity, title }, since, until, closing) {
        const [last, before] = (await store.events(row.id)).filter((event) => ['opened', 'reopened', 'resolved'].includes(event.type)).sort((a, b) => b.id - a.id);
        const ended = last && last.type === 'resolved' ? ms(last.at) : null;
        if (ended === until) return;
        if (!last) await store.addEvent(row.id, 'opened', { severity, title, past: true }, iso(row.opened_at));
        else if (ended !== null) {
            const opening = (before && before.type !== 'resolved' && before.detail) || {};
            const earlier = { since: opening.past ? before.at : null, pauses: [], ...opening.stillDown };
            // the same outage again with a later end keeps what its opening said
            const still = since > ended && since < ms((last.detail || {}).answeredBy) ? { stillDown: { since: earlier.since, pauses: [].concat(earlier.pauses, [[iso(ended), iso(since)]]) } }
                : opening.stillDown && ms(before.at) === since ? { stillDown: opening.stillDown } : null;
            const name = still ? title.replace(/ for .+$/, () => ` until ${clock(until)}`) : title;
            if (still) await store.update(row.id, { title: name });
            await store.addEvent(row.id, 'reopened', { severity, title: name, past: true, ...still }, iso(since));
        }
        await store.addEvent(row.id, 'resolved', closing, iso(until));
    }

    // { since, until } of a record in whole ms, as the events keep them; null when it is not one
    const spanOf = (record) => {
        const [since, until] = [record && record.since, record && record.until].map((at) => ms(Number(at)));
        return since && until >= since ? { since, until } : null;
    };
    const cooldownNow = () => minutesToMs((readSettings() || {}).cooldownMinutes, 30);

    // the database answers again after an outage outage.js counted: one database incident with the times of the outage
    async function recordOutage(record) {
        const span = spanOf(record);
        if (!span) return null;
        const lastSeen = Math.min(span.until, Number(record.lastFailedAt) || span.until);
        const open = (await store.listOpen()).find((row) => row.fingerprint === OUTAGE_FINGERPRINT);
        if (!open && record.stretches && !record.stretches.length) return null; // nothing of it is left to tell, it only closes an open one
        const anomaly = outageAnomaly({ ...record, ...span, lastFailedAt: lastSeen });
        // an open one was opened by a later check, so its own times say nothing about how long the database was away
        const goes = open && open.evidence && count(open.evidence.times) > 0; // opened as "comes and goes", at the check that saw it
        if (open && record.stretches) anomaly.evidence.stretches = record.stretches;
        else if (goes && record.endKnown !== false) anomaly.evidence.stretches = [[span.since, span.until]];
        return savePast(anomaly, { ...span, lastSeen, reason: 'database-back', cooldownMs: cooldownNow(), open });
    }

    // startAll.js started the admin server again (starterRestarts.js): one incident, opened when the server ended and
    // resolved when the new run was up
    async function recordRestart(record) {
        const span = spanOf(record);
        return span && savePast(restartAnomaly({ ...record, ...span }), { ...span, reason: 'starter-restart', cooldownMs: cooldownNow() });
    }

    // the installer put an update back (updatePutBacks.js): one incident, opened when the update started and resolved
    // when the previous version was back. Each put back is its own incident, because it is a separate try of an update
    async function recordPutBack(record) {
        const span = spanOf(record);
        return span && savePast(putBackAnomaly({ ...record, ...span }), { ...span, reason: 'update-put-back' });
    }

    return { tick, acknowledge, resolve, setVerdict, openTest, recordOutage, recordRestart, recordPutBack, quiet: quietList, lookOf };
}

// Both stores: insert(incident) -> id, update(id, fields) -> boolean, get(id), list({ status: 'open' | 'resolved' | 'all',
// limit }), listOpen(), findResolvedSince(fingerprint, sinceMs, started) (the one that began at started, or else the one
// closed last), listQuiet(sinceMs) (resolved false alarms seen since, newest first), addEvent(id, type, detail, at) -> id, events(id),
// examples(detector, limit, exceptId) (resolved, no verdict or Correct, newest first: since 7 Dec 2026 the page only
// offers False alarm, so "not marked wrong" stands in for Correct), latestEvents(ids, type, byId) -> { id: event } (the one with the latest time, or with byId the one written last),
// verdicts(detector, sinceMs) -> [{ verdict, verdict_at }] newest first, deleteByFingerprintPrefix(prefix) -> count,
// countByFingerprintPrefix(prefix) -> count, prune(beforeMs) -> count. Test incidents (fingerprint "test:...", or the
// detector 'test' of before 17 Nov 2026) never count for examples() and verdicts(), so they never teach the advisor or tune a detector.
// The wall screen does not count for verdicts() either: a false alarm there must not make the sign off alarm less sensitive. Dates in can be Dates or ISO strings; dates out are ISO strings; evidence and detail are objects.
function memoryStore() {
    const incidents = [];
    const events = [];
    let nextId = 1;
    let nextEventId = 1;
    const find = (id) => incidents.find((row) => row.id === idOf(id)) || null;
    const copy = (row) => (row ? structuredClone(row) : null);
    const clean = (fields) => {
        const out = {};
        for (const key of Object.keys(fields)) {
            if (!COLUMNS.includes(key)) continue;
            if (DATE_COLUMNS.includes(key)) out[key] = iso(fields[key]);
            else if (key === 'evidence') out[key] = jsonCopy(fields[key]);
            else if (key === 'occurrences') out[key] = Number(fields[key]) || 1;
            else out[key] = fields[key] === undefined ? null : fields[key];
        }
        return out;
    };
    return {
        async insert(incident) {
            const row = { ...EMPTY_ROW, ...clean(incident), id: nextId++ };
            incidents.push(row);
            return row.id;
        },
        async update(id, fields) {
            const row = find(id);
            if (!row) return false;
            Object.assign(row, clean(fields));
            return true;
        },
        async get(id) {
            return copy(find(id));
        },
        async list({ status = 'open', limit, since } = {}) {
            const open = incidents.filter(isOpen).sort(byOpen);
            const from = sinceOf(since);
            const resolved = incidents.filter((row) => row.status === 'resolved' && (from === null || ms(row.resolved_at) >= from)).sort(byResolved);
            const rows = status === 'resolved' ? resolved : status === 'all' ? open.concat(resolved) : open;
            return rows.slice(0, clampLimit(limit)).map(copy);
        },
        async listOpen() {
            return incidents.filter(isOpen).sort(byOpen).map(copy);
        },
        async findResolvedSince(fingerprint, sinceMs, started) {
            const rows = incidents.filter((row) => row.fingerprint === fingerprint && row.status === 'resolved' && ms(row.resolved_at) >= sinceMs).sort(byResolved);
            return copy(beganAt(rows, started));
        },
        async listQuiet(sinceMs) {
            return incidents.filter((row) => row.status === 'resolved' && row.verdict === 'false-alarm' && ms(row.last_seen_at) >= sinceMs)
                .sort((a, b) => ms(b.last_seen_at) - ms(a.last_seen_at) || b.id - a.id).map(copy);
        },
        async addEvent(id, type, detail, at) {
            const incidentId = idOf(id);
            if (!incidentId) throw new Error('addEvent needs an incident id');
            const event = { id: nextEventId++, incident_id: incidentId, at: iso(at), type, detail: jsonCopy(detail) };
            events.push(event);
            return event.id;
        },
        async events(id) {
            return events.filter((event) => event.incident_id === idOf(id)).sort((a, b) => ms(a.at) - ms(b.at) || a.id - b.id).map(copy);
        },
        async examples(detector, limit = 3, exceptId = null) {
            return incidents.filter((row) => row.detector === detector && (row.verdict === null || row.verdict === 'correct') && row.status === 'resolved' && row.id !== idOf(exceptId) && !isTest(row))
                .sort(byResolved).slice(0, limit).map(copy);
        },
        async verdicts(detector, sinceMs) {
            return incidents.filter((row) => row.detector === detector && row.fingerprint !== WALL_FINGERPRINT && row.verdict && ms(row.verdict_at) >= sinceMs && !isTest(row))
                .sort((a, b) => ms(b.verdict_at) - ms(a.verdict_at)).slice(0, 20).map((row) => ({ verdict: row.verdict, verdict_at: row.verdict_at }));
        },
        async deleteByFingerprintPrefix(prefix) {
            if (!prefix) return 0;
            const gone = new Set(incidents.filter((row) => String(row.fingerprint).startsWith(prefix)).map((row) => row.id));
            for (let i = incidents.length - 1; i >= 0; i--) if (gone.has(incidents[i].id)) incidents.splice(i, 1);
            for (let i = events.length - 1; i >= 0; i--) if (gone.has(events[i].incident_id)) events.splice(i, 1);
            return gone.size;
        },
        async countByFingerprintPrefix(prefix) {
            return prefix ? incidents.filter((row) => String(row.fingerprint).startsWith(prefix)).length : 0;
        },
        async latestEvents(ids, type, byId = false) {
            const wanted = new Set((Array.isArray(ids) ? ids : []).map(idOf).filter(Boolean));
            const out = {};
            for (const event of [...events].sort((a, b) => (byId ? 0 : ms(b.at) - ms(a.at)) || b.id - a.id)) {
                if (event.type === type && wanted.has(event.incident_id) && !out[event.incident_id]) out[event.incident_id] = copy(event);
            }
            return out;
        },
        async prune(beforeMs) {
            const gone = new Set(incidents.filter((row) => row.status === 'resolved' && ms(row.resolved_at) < beforeMs).map((row) => row.id));
            for (let i = incidents.length - 1; i >= 0; i--) if (gone.has(incidents[i].id)) incidents.splice(i, 1);
            for (let i = events.length - 1; i >= 0; i--) if (gone.has(events[i].incident_id)) events.splice(i, 1);
            return gone.size;
        }
    };
}

// db is the callback module (backend/core/db: get/all/run); the session is UTC, so Dates go in as params and come back
// as Dates. A missing table (before npm run db:migrate) is rethrown with error.missingTable so the routes can say so.
function sqlStore(db) {
    const tag = (error) => {
        if (error && error.code === 'ER_NO_SUCH_TABLE') error.missingTable = true;
        return error;
    };
    const all = (sql, params) => new Promise((resolve, reject) => {
        db.all(sql, params, (error, rows) => (error ? reject(tag(error)) : resolve(rows || [])));
    });
    const get = (sql, params) => new Promise((resolve, reject) => {
        db.get(sql, params, (error, row) => (error ? reject(tag(error)) : resolve(row || null)));
    });
    const run = (sql, params) => new Promise((resolve, reject) => {
        db.run(sql, params, function (error) {
            if (error) reject(tag(error));
            else resolve({ lastID: this.lastID, changes: this.changes });
        });
    });
    const toJson = (value) => { const parsed = parseJson(value); return parsed === null ? null : JSON.stringify(parsed); };
    const param = (key, value) => {
        if (DATE_COLUMNS.includes(key)) return toDate(value);
        if (key === 'evidence') return toJson(value);
        return value === undefined ? null : value;
    };
    const fromRow = (row) => {
        if (!row) return null;
        const out = { ...row, id: Number(row.id), occurrences: Number(row.occurrences) || 1, evidence: parseJson(row.evidence) };
        for (const key of DATE_COLUMNS) out[key] = iso(row[key]);
        return out;
    };
    const fromEvent = (row) => ({ ...row, id: Number(row.id), incident_id: Number(row.incident_id), at: iso(row.at), detail: parseJson(row.detail) });
    const openRows = (limit) => all(
        "SELECT * FROM incidents WHERE status IN ('open', 'acknowledged') ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, last_seen_at DESC, id DESC" + (limit ? ' LIMIT ?' : ''),
        limit ? [limit] : []
    );
    const resolvedRows = (limit, from = null) => (from === null
        ? all("SELECT * FROM incidents WHERE status = 'resolved' ORDER BY resolved_at DESC, id DESC LIMIT ?", [limit])
        : all("SELECT * FROM incidents WHERE status = 'resolved' AND resolved_at >= ? ORDER BY resolved_at DESC, id DESC LIMIT ?", [new Date(from), limit]));
    return {
        async insert(incident) {
            const row = { ...EMPTY_ROW, ...incident };
            const result = await run(`INSERT INTO incidents (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})`, COLUMNS.map((key) => param(key, row[key])));
            return result.lastID;
        },
        async update(id, fields) {
            const incidentId = idOf(id);
            const keys = Object.keys(fields).filter((key) => COLUMNS.includes(key));
            if (!incidentId || !keys.length) return false;
            const result = await run(`UPDATE incidents SET ${keys.map((key) => `${key} = ?`).join(', ')} WHERE id = ?`, [...keys.map((key) => param(key, fields[key])), incidentId]);
            return result.changes > 0;
        },
        async get(id) {
            const incidentId = idOf(id);
            return incidentId ? fromRow(await get('SELECT * FROM incidents WHERE id = ?', [incidentId])) : null;
        },
        async list({ status = 'open', limit, since } = {}) {
            const max = clampLimit(limit), from = sinceOf(since);
            if (status === 'resolved') return (await resolvedRows(max, from)).map(fromRow);
            const open = (await openRows(max)).map(fromRow);
            if (status !== 'all' || open.length >= max) return open;
            return open.concat((await resolvedRows(max - open.length, from)).map(fromRow));
        },
        async listOpen() {
            return (await openRows(0)).map(fromRow);
        },
        async findResolvedSince(fingerprint, sinceMs, started) {
            const rows = await all("SELECT * FROM incidents WHERE fingerprint = ? AND status = 'resolved' AND resolved_at >= ? ORDER BY resolved_at DESC, id DESC LIMIT ?", [fingerprint, new Date(sinceMs), started ? LIST_MAX : 1]);
            return beganAt(rows.map(fromRow), started);
        },
        async listQuiet(sinceMs) {
            const rows = await all("SELECT * FROM incidents WHERE status = 'resolved' AND last_seen_at >= ? AND verdict = 'false-alarm' ORDER BY last_seen_at DESC, id DESC LIMIT ?", [new Date(sinceMs), LIST_MAX]);
            return rows.map(fromRow);
        },
        async addEvent(id, type, detail, at) {
            const incidentId = idOf(id);
            if (!incidentId) throw new Error('addEvent needs an incident id');
            const result = await run('INSERT INTO incident_events (incident_id, at, type, detail) VALUES (?, ?, ?, ?)', [incidentId, toDate(at), type, toJson(detail)]);
            return result.lastID;
        },
        async events(id) {
            const incidentId = idOf(id);
            if (!incidentId) return [];
            return (await all('SELECT id, incident_id, at, type, detail FROM incident_events WHERE incident_id = ? ORDER BY at ASC, id ASC', [incidentId])).map(fromEvent);
        },
        async examples(detector, limit = 3, exceptId = null) {
            const rows = await all("SELECT * FROM incidents WHERE detector = ? AND (verdict IS NULL OR verdict = 'correct') AND status = 'resolved' AND id <> ? AND fingerprint NOT LIKE ? ORDER BY resolved_at DESC, id DESC LIMIT ?",
                [String(detector || ''), idOf(exceptId) || 0, `${TEST_PREFIX}%`, Math.max(1, Math.min(10, Number(limit) || 3))]);
            return rows.map(fromRow);
        },
        async verdicts(detector, sinceMs) {
            const rows = await all('SELECT verdict, verdict_at FROM incidents WHERE detector = ? AND verdict IS NOT NULL AND verdict_at >= ? AND fingerprint NOT LIKE ? AND fingerprint <> ? ORDER BY verdict_at DESC LIMIT 20',
                [String(detector || ''), new Date(sinceMs), `${TEST_PREFIX}%`, WALL_FINGERPRINT]);
            return rows.map((row) => ({ verdict: row.verdict, verdict_at: iso(row.verdict_at) }));
        },
        // only by an exact prefix ("example:", the Example incidents removed on 17 Nov 2026), never a pattern a caller builds
        async deleteByFingerprintPrefix(prefix) {
            if (!prefix || /[%_\\]/.test(prefix)) return 0;
            await run('DELETE FROM incident_events WHERE incident_id IN (SELECT id FROM incidents WHERE fingerprint LIKE ?)', [`${prefix}%`]);
            const result = await run('DELETE FROM incidents WHERE fingerprint LIKE ?', [`${prefix}%`]);
            return result.changes;
        },
        async countByFingerprintPrefix(prefix) {
            if (!prefix || /[%_\\]/.test(prefix)) return 0;
            const row = await get('SELECT COUNT(*) AS n FROM incidents WHERE fingerprint LIKE ?', [`${prefix}%`]);
            return row ? Number(row.n) || 0 : 0;
        },
        async latestEvents(ids, type, byId = false) {
            const list = (Array.isArray(ids) ? ids : []).map(idOf).filter(Boolean);
            if (!list.length) return {};
            const rows = await all(`SELECT id, incident_id, at, type, detail FROM incident_events WHERE type = ? AND incident_id IN (?) ORDER BY ${byId ? '' : 'at DESC, '}id DESC`, [type, list]);
            const out = {};
            for (const row of rows.map(fromEvent)) if (!out[row.incident_id]) out[row.incident_id] = row;
            return out;
        },
        async prune(beforeMs) {
            const before = new Date(beforeMs);
            await run("DELETE FROM incident_events WHERE incident_id IN (SELECT id FROM incidents WHERE status = 'resolved' AND resolved_at < ?)", [before]);
            const result = await run("DELETE FROM incidents WHERE status = 'resolved' AND resolved_at < ?", [before]);
            return result.changes;
        }
    };
}

// Does an incident concern something a visitor's sign off needs, now or soon: a step of it, the database, the mail login, a
// tablet or the disk? Only these change the sentence at the top of the Maintenance page and the button in the header. A
// busy server PC or more log lines than usual do not
const SIGN_OFF_DETECTORS = ['path', 'tablets', 'disk'];
const WALL_FINGERPRINT = 'path:fault:wall'; // the page on the wall (maintenance/wallPresence.js): no part of a sign off
const touchesSignOff = (incident) => !!incident && incident.fingerprint !== WALL_FINGERPRINT && (SIGN_OFF_DETECTORS.includes(incident.detector)
    || (incident.detector === 'services' && ['down', 'slow'].includes(incident.kind)));

module.exports = { createEngine, touchesSignOff, memoryStore, sqlStore, outageAnomaly, OUTAGE_FINGERPRINT, restartAnomaly, RESTART_FINGERPRINT, putBackAnomaly, PUTBACK_FINGERPRINT, SEVERITIES, VERDICTS, SEEN_EVERY_MS, SEEN_LATER_MS, LOOK_KEPT_MS, TEST_RESOLVE_MS, DOWN_QUIET_MS, LIST_LIMIT, LIST_MAX };
// <Jun Kai end>
