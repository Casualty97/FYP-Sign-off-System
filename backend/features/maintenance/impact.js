// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// The impact receipt of an incident (section 3 of the incident file, sent as file.impact by
// GET /api/admin/maintenance/incident-file/:id): what visitors met while the incident was open, and what proves the
// kiosk worked again after it closed. It only counts what was recorded, from the same saved rows the live twin plays
// back (playback.js): the feedback submissions (submission_traces), the snapshots of the opening state and the tablets
// (maintenance_snapshots) and the visitor path check walks (maintenance_checks). It never guesses how many visitors
// would have come: a quiet stretch and a broken one both save nothing, so a "missed visitors" number would be a guess.
// A saved feedback that has no such row is counted as well (trace/bothSides.js).
// The page words the result (frontend/admin/js/maintenanceImpact.js).
const playback = require('./playback');
const { signOffOf } = require('./dependencies');
const { saveState } = require('../trace/saveState');
const { savedAlone, savedQuery } = require('../trace/twinFeed');
const { aloneOf, stretch, STILL_MS } = require('../trace/bothSides');
const { tally, savedLater, each, addVisits } = require('../trace/visitors');
const { latestStart } = require('../aiops/episodes');
const { closingOf, inOrder } = require('../aiops/fixRuns');

const MIN = 60000;
// a snapshot is taken every health round (healthEverySeconds, 300 s by default, snapshots.js); one holds for two rounds
const SNAP_EVERY_MS = 5 * MIN;
const HOLD_MS = 2 * SNAP_EVERY_MS;
// how long after the end the receipt looks for a visitor and a passed path check
const AFTER_MS = 60 * MIN;
// the rows are read by the time they came in, so the read starts this much earlier: a sign off that came in shortly
// before and hung is saved after it. The server follows a save for that long
const HUNG_MS = STILL_MS;
// the same day the playback can show at once; a longer incident is counted over its first day only
const MAX_SPAN_MS = playback.MAX_SPAN_MS;
// what each part keeps: feedback submissions 30 days (traceStore.js), snapshots 8 days (snapshots.js), path check
// walks 8 days (checksLog.js)
const KEEP = { journeys: 30 * 24 * 60 * MIN, snaps: 8 * 24 * 60 * MIN, walks: 8 * 24 * 60 * MIN };

const msOf = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = new Date(v).getTime();
    return Number.isFinite(n) ? n : null;
};
const isNumber = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
// a sign off's time on the server; partial: a step was not timed (the visitor left before the reply), so ms is a floor
const totalOf = (r) => {
    const parts = [r.line_ms, r.gate_ms, r.save_ms, r.reply_ms];
    return { ms: parts.reduce((s, v) => s + (isNumber(v) ? Number(v) : 0), 0), partial: !parts.every(isNumber) };
};

// the save went through, whatever happened to the answer (saveState.js)
const savedRow = (r) => saveState(r) === 'saved';
// not saved because something went wrong. The daily limit stopping a sign off is no fault, and a save nobody saw end is
// not known, so neither counts here
const failedRow = (r) => saveState(r) === 'not-saved' && r.outcome !== 'daily_limit';
const unknownRow = (r) => saveState(r) === 'unknown';
// Saved, but the visitor did not get the answer in time: the server answered with an error, or the save ended over a
// minute after the visitor's screen left. It shows that the database saved, not that the kiosk worked for a visitor
const savedOnly = (r) => savedRow(r) && (r.outcome === 'error' || r.outcome === 'saved_late');

// The stretch the receipt covers. open: the incident has no end yet. cut: longer than a day, so only its first day
// is counted. afterTo: the end of the hour after the incident, or now when that hour has not passed. episodeAt: when
// the current episode began (episodes.latestStart), used when it lies inside the incident's own times; reopened: it was used.
function windowOf(incident, now = Date.now(), episodeAt = null) {
    const opened = msOf(incident && incident.opened_at);
    if (opened === null) return null;
    const end = msOf(incident.resolved_at);
    const episode = msOf(episodeAt);
    const reopened = episode !== null && episode > opened && episode <= (end === null ? now : end);
    const from = reopened ? episode : opened;
    const open = end === null;
    const realTo = Math.max(from, Math.min(open ? now : end, now));
    const to = Math.min(realTo, from + MAX_SPAN_MS);
    const afterTo = open ? null : Math.min(realTo + AFTER_MS, now);
    return { from, to, realTo, open, cut: realTo > to, afterTo, reopened };
}

// A reopen keeps the incident's first opened_at (aiops/incidents.js reopenIncident), so the current episode starts
// where episodes.latestStart puts it, the same way the fault email and the playback find it.

// The submissions received in the stretch: how many were saved (late: of those, how many ended over a minute after the
// visitor's screen left; answeredError: of those, how many got an error as the answer and have no email in the records. A
// second try that found the first one saved sends it, feedback/openSignOffs.js), stopped by the daily limit,
// failed (nothing was saved), unknown (nobody saw how the save ended), and what happened to their thank you emails
// (emailsUnknown: saved, and nothing says that no email was due or how it ended. After an error answer none is due).
// emailed_at: an email that went out later, for example when staff sent it (sentLater in findSignOffs.js). emailsLater: of the
// failed ones, emailsGone: of those, the ones whose record was deleted since, and emailsUnread: the ones for which it was not read
// (both only there when there are some). answeredLater: of answeredError, and answeredUnread: of those, the ones for which this is not known
function countJourneys(rows) {
    const out = { received: 0, saved: 0, late: 0, answeredError: 0, answeredLater: 0, answeredUnread: 0, limit: 0, failed: 0, unknown: 0, emailsSent: 0, emailsFailed: 0, emailsLater: 0, emailsUnknown: 0, slowestMs: null, slowestAtLeast: false };
    for (const r of rows) {
        out.received += 1;
        if (savedRow(r)) out.saved += 1;
        else if (r.outcome === 'daily_limit') out.limit += 1;
        else if (failedRow(r)) out.failed += 1;
        else out.unknown += 1;
        if (r.outcome === 'saved_late') out.late += 1;
        if (savedRow(r) && r.outcome === 'error' && !r.email_state) {
            out.answeredError += 1;
            if (r.emailed_at) out.answeredLater += 1;
            else if (r.emailed_at === undefined) out.answeredUnread += 1;
        }
        if (r.email_state === 'sent') out.emailsSent += 1;
        else if (r.email_state === 'failed') {
            out.emailsFailed += 1;
            if (r.emailed_at) out.emailsLater += 1;
            else if (r.no_record) out.emailsGone = (out.emailsGone || 0) + 1;
            else if (r.emailed_at === undefined) out.emailsUnread = (out.emailsUnread || 0) + 1;
        } else if (savedRow(r) && r.email_state !== 'none' && (r.outcome !== 'error' || r.email_state)) out[r.emailed_at ? 'emailsSent' : 'emailsUnknown'] += 1;
        if (savedRow(r)) {
            // the slowest is "at least" only when a row with a step missing is still slower than every complete one
            const total = totalOf(r);
            if (out.slowestMs === null || total.ms > out.slowestMs || (total.ms === out.slowestMs && !total.partial)) {
                out.slowestMs = total.ms;
                out.slowestAtLeast = total.partial;
            }
        }
    }
    return out;
}

// How long the kiosk was meant to be open in the stretch, from the snapshots. A snapshot holds until the next one, but
// for holdMs at most (two snapshot periods): after that the snapshots stopped, so the time is not recorded. The newest
// snapshot from before the stretch (the playback reads 90 minutes back) gives the start. Time with no snapshot in force,
// or with an unknown opening state, counts as unknown; tabletsUnknownMs is the time the tablets online are not known.
function openingOf(snaps, from, to, holdMs = HOLD_MS) {
    if (!Array.isArray(snaps)) return null;
    const list = snaps.filter((s) => Number.isFinite(s.t)).sort((a, b) => a.t - b.t);
    const out = { openMs: 0, closedMs: 0, unknownMs: 0, tabletsMin: null, tabletsMax: null, tabletsKnown: null, tabletsUnknownMs: 0 };
    let at = from, state = null;
    for (const s of list) {
        if (s.t <= from) { state = s; continue; }
        if (s.t > to) break;
        hold(out, state, at, s.t, holdMs);
        at = s.t;
        state = s;
    }
    hold(out, state, at, to, holdMs);
    // the tablets online in the stretch, from the snapshot in force at its start (unless it is too old) and every one
    // taken in it
    const start = firstBefore(list, from);
    const fresh = start && from < start.t + holdMs ? start : null;
    for (const s of list.filter((x) => x.t <= to && (x === fresh || x.t > from))) {
        if (!s.tablets) continue;
        out.tabletsMin = out.tabletsMin === null ? s.tablets.online : Math.min(out.tabletsMin, s.tablets.online);
        out.tabletsMax = out.tabletsMax === null ? s.tablets.online : Math.max(out.tabletsMax, s.tablets.online);
        out.tabletsKnown = s.tablets.known;
    }
    return out;
}
// the snapshot state from a to b: it holds until state.t + holdMs, and the rest of the span is not recorded
function hold(out, state, a, b, holdMs) {
    if (b <= a) return;
    const until = state ? Math.min(b, Math.max(a, state.t + holdMs)) : a;
    add(out, state, until - a);
    add(out, null, b - until);
    out.tabletsUnknownMs += (state && state.tablets ? 0 : until - a) + (b - until);
}
function add(out, state, span) {
    if (span <= 0) return;
    if (!state || state.open === null || state.open === undefined) out.unknownMs += span;
    else if (state.open) out.openMs += span;
    else out.closedMs += span;
}
function firstBefore(list, from) {
    let found = null;
    for (const s of list) if (s.t <= from) found = s;
    return found;
}

// Whether the sign offs of the stretch can be told: 'ok'; 'old' when the stretch started longer ago than the rows are
// kept; 'before' when it started before the oldest row kept (the timing of sign offs began with migration 017, and a
// kiosk that saved nothing since then has no rows at all); 'unread' when the table could not be read
function visitorsState(journeys, recordedFrom, from, now) {
    if (now - from > KEEP.journeys) return 'old';
    if (!journeys || recordedFrom === false) return 'unread';
    if (recordedFrom === null || recordedFrom === undefined || from < recordedFrom) return 'before';
    return 'ok';
}

// A sign off row is written to the database, so while the database is down none can be written. The server keeps the rows
// in memory and in a small file and writes them later (traceStore.js, waitingFile.js). A server that was killed meanwhile lost
// the newest ones, and the others are in the table only after its next start: no rows then means "not recorded", not "nobody
// came", and with rows there may have been more. The outage shows as a database incident (written already resolved once the database answers again, aiops/incidents.js) or as database rounds that
// were down. Its times: [from, to] in ms.
const isDatabaseOutage = (r) => !!r && r.detector === 'services' && r.kind === 'down' && r.subject === 'database';
// a reopened outage was down only in the stretches it was open (spans, playback.js), not in the gaps between them
const downStretches = (r) => (Array.isArray(r.spans) && r.spans.length ? r.spans : [[r.openedAt, r.closedAt]]);
function databaseDownIn(incident, data, a, b) {
    if (isDatabaseOutage(incident)) return true;
    const incidents = data && Array.isArray(data.incidents) ? data.incidents : [];
    const health = data && Array.isArray(data.health) ? data.health : [];
    return incidents.some((r) => isDatabaseOutage(r) && downStretches(r).some(([opened, closed]) => Number.isFinite(opened) && opened < b && (closed === null || closed === undefined || closed > a)))
        || health.some((h) => h.key === 'database' && h.status === 'down' && h.t >= a && h.t <= b);
}
// The tries that failed or are not known to be saved between the last saved sign off and the opening: the check that opened the
// incident finds a fault some seconds late, so these are lost to it too. null when there are none. The read goes HUNG_MS back.
// firstMs: how long before the opening the first of them came in
function justBefore(journeys, saved, from, others) {
    const last = Math.max(...journeys.filter((r) => savedRow(r) && savedAt(r) < from).map(savedAt), ...saved.filter((f) => f.t < from).map((f) => f.t), from - HUNG_MS);
    const lost = journeys.filter((r) => r.t < from && r.t > last && (failedRow(r) || unknownRow(r)));
    if (!lost.length) return null;
    return { failed: lost.filter(failedRow).length, unknown: lost.filter(unknownRow).length, firstMs: from - Math.min(...lost.map((r) => r.t)), each: each(tally(journeys.filter((r) => r.t >= from).concat(lost), { others })) };
}
// when the database was down again after an end, or null: when the first of these outages began, or the first round that found it
// down. Before the end when it was still down then
function downAgainAt(data, end, to) {
    const spans = ((data && data.incidents) || []).filter(isDatabaseOutage).flatMap(downStretches)
        .filter(([opened, closed]) => Number.isFinite(opened) && opened < to && (closed === null || closed === undefined || closed > end)).map(([opened]) => opened);
    const rounds = ((data && data.health) || []).filter((h) => h.key === 'database' && h.status === 'down' && h.t > end && h.t <= to).map((h) => h.t);
    const all = spans.concat(rounds);
    return all.length ? Math.min(...all) : null;
}

// The tablets sign off through the main server (port 3000), so a "Kiosk server down" incident does not stop them and
// their sign offs prove nothing about it. The kiosk server (port 3003) saves the sign offs sent to it, and the wall
// screens load their leaves from it (trace/wallWatch.js writes when a wall loaded a leaf). The proof of a saved row:
// { at, via, row }, or null. at is when the database confirmed the save, not when the sign off came in: one that came in
// during the incident and hung until the end is saved after it.
// anySave: only whether the database answered again is asked, so a save whose visitor got no answer in time counts too
const isKioskOutage = (r) => !!r && r.detector === 'services' && r.kind === 'down' && r.subject === 'kiosk';
const savedAt = (r) => msOf(r.committed_at) ?? r.t;
function proofOf(r, kioskOnly, anySave = false) {
    if (!savedRow(r)) return null;
    const answered = anySave || !savedOnly(r);
    if (!kioskOnly) return answered ? { at: savedAt(r), via: null, row: r } : null;
    const committed = msOf(r.committed_at);
    const walls = [r.wall2d_ms, r.wall3d_ms].filter(isNumber).map(Number).filter((v) => v >= 0);
    const wallAt = committed !== null && walls.length ? committed + Math.min(...walls) : null;
    const kioskAt = r.server === 'kiosk' && answered ? savedAt(r) : null;
    if (kioskAt === null && wallAt === null) return null;
    return kioskAt !== null && (wallAt === null || kioskAt <= wallAt) ? { at: kioskAt, via: 'kiosk', row: r } : { at: wallAt, via: 'wall', row: r };
}

// when the save test of a walk ran (saveCheck.js testedAt, carried by checksLog.js and playback.js); null for a walk
// saved before that was recorded
const testedAtOf = (walk) => {
    const save = (walk.steps || []).find((s) => s && s.key === 'save');
    return save ? msOf(save.testedAt) : null;
};
const savedAfter = (walk, end) => {
    const at = testedAtOf(walk);
    return at !== null && at > end;
};

// The receipt from what the playback read. data: playback.load(from, afterTo or to); recordedFrom: when the oldest
// sign off row kept was received; now: the time it was read; tracing: whether sign off timing is on now
// (SIGNOFF_TRACE, traceStore.js). Timing that is off now only hides a stretch that has no rows at all. snapEveryMs: how
// often a snapshot is taken (the health round). endKnown: false for a database outage whose end nobody saw (closingOf in
// aiops/fixRuns.js): its closing time is its last failed check, so a sign off or a check after it only shows that the
// database answered by then.
// missing(from, to): how many sign offs of a stretch this server knows of that are not in the table (traceStore.js unrecorded).
function receipt(incident, data, win, now = Date.now(), recordedFrom = null, { tracing = true, snapEveryMs = SNAP_EVERY_MS, endKnown = true, missing = () => 0 } = {}) {
    const inWindow = (t) => t >= win.from && t <= win.to;
    // a read that reached its limit before it got to this time says nothing about it. The saved side is read newest first
    const journeys = data && Array.isArray(data.journeys) && !(data.journeysCut && data.journeysCut < win.from) ? data.journeys : null;
    const kept = journeys && data.saved && !(data.saved.cut > win.to) ? data.saved : null;
    const walks = data && Array.isArray(data.walks) ? data.walks : [];
    const readable = visitorsState(journeys, recordedFrom, win.from, now);
    const noRows = (test) => !journeys.some((r) => test(r.t));
    const notRecorded = missing(win.from, win.to);
    const databaseDown = readable === 'ok' && databaseDownIn(incident, data, win.from, win.to);
    let unrecordedWhy = null;
    if (readable === 'ok' && noRows(inWindow) && !notRecorded) unrecordedWhy = databaseDown ? 'database' : tracing ? null : 'off';
    const visitors = unrecordedWhy ? 'unrecorded' : readable;
    const known = visitors === 'ok';
    const kioskOnly = isKioskOutage(incident);
    const { recorded = [], ...sides } = journeys ? stretch(journeys, kept ? kept.rows : [], win.from, win.to, { waiting: notRecorded, now: tracing ? now : null, ended: !win.open && !win.cut }) : {};
    // the records of how sign offs went began inside the stretch: what they hold of it counts, and the time before is not known
    const begun = readable === 'before' && isNumber(recordedFrom) && recordedFrom <= win.to;
    // tries: how many sign offs stand behind the rows (trace/visitors.js)
    const others = Boolean(sides.alone || sides.atStart || sides.atEnd), own = known || begun ? journeys.filter((r) => inWindow(r.t)) : [], counts = { ...countJourneys(own), tries: tally(own, { waiting: known ? notRecorded : 0, others }) };
    const out = {
        from: new Date(win.from).toISOString(),
        to: new Date(win.to).toISOString(),
        open: win.open,
        cut: win.cut,
        // set when the incident came back: the receipt covers this episode only, from its reopening
        reopenedAt: win.reopened ? new Date(win.from).toISOString() : null,
        visitors,
        // why the sign offs were not recorded when visitors is 'unrecorded': 'database' (it was down) or 'off'
        unrecordedWhy,
        // null unless the visitors state is 'ok'. early: came in before it and were saved in it, so they are in none of the other numbers
        during: known ? { ...counts, early: sides.early } : null,
        // the same for the part of the stretch since the first record there is (recordsFrom), when it is not the whole stretch
        since: begun ? { ...counts, recordsFrom: new Date(recordedFrom).toISOString() } : null,
        before: known ? justBefore(journeys, kept ? kept.rows : [], win.from, others) : null,
        // the same stretch counted from both tables (bothSides.stretch), whatever the visitors state is. null: one was not read.
        // recorded: what the journeys say about the ones that were saved in it
        both: kept && { ...sides, recorded: countJourneys(recorded),
            cut: Boolean((data.journeysCut && data.journeysCut <= win.to) || (kept.cut && kept.cut >= win.from)) },
        // sign offs on top of these that could not be recorded, and whether there may be more of them
        notRecorded: known ? notRecorded : 0,
        databaseDown: known && databaseDown,
        // the read keeps 2000 submissions: a busier stretch is counted up to then, so the page says "at least"
        journeysCut: Boolean(known && data.journeysCut && data.journeysCut <= win.to),
        // null when the snapshots are not kept any more or there are none (before migration 018)
        opening: now - win.from <= KEEP.snaps && data && Array.isArray(data.snaps) && data.snaps.length ? openingOf(data.snaps, win.from, win.to, 2 * snapEveryMs) : null,
        // 'kiosk' for a kiosk server incident: its proof must come through the kiosk server (proofOf)
        server: kioskOnly ? 'kiosk' : null,
        // for a kiosk server incident, the sign offs the tablets saved through the main server meanwhile, and that it answered
        tabletsSaved: kioskOnly && known ? journeys.filter((r) => inWindow(r.t) && savedRow(r) && !savedOnly(r) && r.server === 'main').length : null,
        after: null
    };
    if (!win.open && win.afterTo !== null) {
        const end = win.realTo;
        // A second outage inside this hour: rows of the time after its start can be missing, so the sign offs are read up to it. The
        // ones before it are on record all the same
        const downAt = downAgainAt(data, end, win.afterTo), signOffsTo = downAt === null ? win.afterTo : downAt;
        const later = (t) => t > end && t <= win.afterTo, soon = (t) => t > end && t <= signOffsTo;
        // the hour after has its own test: after a database outage its first saved sign off is the proof it works again
        const readableAfter = visitorsState(journeys, recordedFrom, end, now) === 'ok' && (tracing || !noRows(soon));
        const proofs = readableAfter ? journeys.map((r) => proofOf(r, kioskOnly, !endKnown)).filter((p) => p && soon(p.at)) : [];
        const firstSaved = proofs.sort((a, b) => a.at - b.at)[0] || null;
        const counted = (r) => !kioskOnly || r.server === 'kiosk';
        // saved without a journey after the end and before the first proof, oldest first. null: it was not read
        const late = data && (data.savedAfter === undefined ? data.saved : data.savedAfter);
        const lone = journeys && late && !(late.cut > end) ? aloneOf(journeys, late.rows) : null;
        const alone = lone && lone.filter((f) => soon(f.t) && !(firstSaved && f.t >= firstSaved.at)).sort((a, b) => a.t - b.t);
        // an hour with more sign offs than one read keeps: without a proof in the part that was read, nothing is known.
        // The same when one that came before the proof is not in the records: it may be the first
        const signOffsKnown = readableAfter && Boolean(firstSaved || (!data.afterCut && downAt === null)) && !missing(end + 1, firstSaved ? firstSaved.at : win.afterTo);
        // how many of these came after the end and before the first proof, or null when they were not recorded
        const when = (r) => (savedRow(r) ? savedAt(r) : r.t);
        const first = (test, elsewhere = false) => journeys.filter((r) => later(when(r)) && counted(r) !== elsewhere && test(r) && (!firstSaved || when(r) < firstSaved.at));
        const before = (...asked) => (signOffsKnown ? first(...asked).length : null);
        // the visitors who failed while it was open and were saved in the hour after. all: every save of that hour is on record
        if (out.during && !win.cut && readableAfter) {
            const came = journeys.filter((r) => r.t > end && soon(savedAt(r)));
            // saved without a row, in the second in which it ended, or nobody knows whether it was saved: each can be one of them
            const others = (lone ? lone.filter((f) => soon(f.t)).length : 0) + sides.atEnd + came.filter(unknownRow).length;
            out.during.later = { ...savedLater(own, came.filter(savedRow), { others, waiting: known ? notRecorded : 0 }), all: Boolean(lone && !data.afterCut && downAt === null && !missing(end + 1, win.afterTo)) };
        }
        const both = alone && signOffsKnown ? stretch(journeys.filter((r) => later(r.t) && counted(r) && (!firstSaved || r.t < firstSaved.at)), alone, end, win.afterTo, { ended: false }) : { pairs: 0, orFailed: false };
        const walksKnown = now - end <= KEEP.walks;
        // a timer check reuses a passed save test from the last hour (saveCheck.js), so a pass only proves the kiosk
        // works again when its save test ran after the end; passes before that one are oldSave
        // for an outage nobody saw end, only a check that reached the database counts. A save test it reuses is no proof
        const reached = (w) => endKnown || savedAfter(w, end) || (w.steps || []).some((s) => s && s.key === 'db' && s.state === 'ok');
        // passed as the line of the Timeline counts it: a mail login that needs a look stops no sign off. After a problem with email
        // itself the mail step counts too, or a check that still found it would say that it is over
        const ofMail = incident.detector === 'services' && incident.subject === 'email';
        const good = (w) => w.state === 'ok' || (!ofMail && signOffOf({ state: w.state, steps: (w.steps || []).map((s) => `${s.key}:${s.state}`).join(',') }) === 'passed');
        const passes = walksKnown ? walks.filter((w) => later(w.t) && good(w) && reached(w)).sort((a, b) => a.t - b.t) : [];
        const firstPass = walksKnown ? passes.find((w) => savedAfter(w, end)) || null : null;
        const oldSave = passes.find((w) => !savedAfter(w, end) && (!firstPass || w.t < firstPass.t)) || null;
        const saved = firstSaved ? msOf(firstSaved.row.committed_at) : null;
        out.after = {
            end: new Date(end).toISOString(),
            ...(endKnown ? {} : { endKnown: false, savedAt: saved === null ? null : new Date(saved).toISOString() }),
            lookedMs: win.afterTo - end,
            // whether the path check part was recorded at all, so "none passed" can be told from "not known"
            walksKnown,
            // whether the sign offs after the end were recorded, so "none saved" can be told from "not known"
            signOffsKnown,
            // the database was down again: without a saved sign off before that, the sign offs after the end are not known
            downAgain: downAt !== null && downAt > end ? { at: new Date(downAt).toISOString(), afterMs: downAt - end } : null,
            // for a kiosk server incident: saved after the end through the main server, so no proof
            savedElsewhere: before(savedRow, true),
            failedBefore: before(failedRow),
            unknownBefore: before(unknownRow),
            // whether each of these two, and the first saved one, is a sign off of its own (trace/visitors.js)
            each: !signOffsKnown || each(tally(first((r) => failedRow(r) || unknownRow(r)).concat(firstSaved ? firstSaved.row : []), { others: Boolean(alone && alone.length) })),
            // saved, but the visitor got an error or had left over a minute before: no proof, and no failed save either
            savedOnlyBefore: before((r) => savedOnly(r) && !(firstSaved && r === firstSaved.row)),
            alone: alone && alone.length,
            // of these, so many can be one of unknownBefore. orFailed: or of failedBefore (bothSides.js)
            pairs: both.pairs,
            orFailed: both.orFailed,
            // one was saved in the second of the end, and its row has whole seconds: it may have been the first one after it
            endSecond: Boolean(lone && lone.some((f) => f.t <= end && f.t + 1000 > end)),
            firstAlone: alone && alone.length ? { at: new Date(alone[0].t).toISOString(), afterMs: alone[0].t - end } : null,
            // via: for a kiosk server incident, 'kiosk' (saved through it) or 'wall' (its leaf reached a wall screen)
            firstSignOff: firstSaved ? { at: new Date(firstSaved.at).toISOString(), afterMs: firstSaved.at - end, email: firstSaved.row.email_state || null, emailLater: Boolean(firstSaved.row.emailed_at), via: firstSaved.via,
                // the same sign off had failed while it was open
                again: savedLater(own, [firstSaved.row]).sure === 1 } : null,
            firstPassedCheck: firstPass ? { at: new Date(firstPass.t).toISOString(), afterMs: firstPass.t - end } : null,
            // a pass before that one whose save test ran before the end (testedAt), or at a time not recorded (null)
            firstPassedOldSave: oldSave ? { at: new Date(oldSave.t).toISOString(), afterMs: oldSave.t - end, testedAt: testedAtOf(oldSave) === null ? null : new Date(testedAtOf(oldSave)).toISOString() } : null
        };
    }
    return out;
}

// when the oldest sign off row kept was received (null when there is none)
const oldestRow = () => new Promise((resolve, reject) => {
    require('../../core/db').all('SELECT UNIX_TIMESTAMP(MIN(received_at)) * 1000 AS t FROM submission_traces', [], (err, rows) => {
        if (err) return reject(err);
        const t = rows && rows[0] ? Number(rows[0].t) : NaN;
        resolve(rows && rows[0] && rows[0].t !== null && Number.isFinite(t) ? Math.round(t) : null);
    });
});

// the incident's events, oldest first (the same store the incident file route reads the incident from)
const eventsOf = (id) => require('../aiops/engine').store.events(id);
const tracingOn = () => require('../trace/traceStore').tracingOn();
const emailsOf = async (rows) => require('../trace/findSignOffs').sentLater(rows, savedQuery);
const visitsOf = (rows) => addVisits(rows, savedQuery);
const unrecorded = (from, to) => require('../trace/traceStore').unrecorded(from, to);
// When the main server, which takes the sign offs of the tablets, started again in a stretch, in ms or null. While the database does not
// take the rows of sign offs they wait in the server and in a file (trace/waitingFile.js), so a restart loses only the newest ones. The readings that it writes
// every 30 s name its start, and they are kept for 3 days
const mainStartedIn = async (from, to) => {
    const { admin } = await require('../aiops/serverReadings').readWindow(from, to + SNAP_EVERY_MS);
    const starts = (admin || []).map((r) => Date.parse(r.started)).concat(Date.now() - process.uptime() * 1000).filter((t) => t > from && t <= to);
    return starts.length ? Math.max(...starts) : null;
};
// the snapshot period from the health round setting. Never below the default: a round made shorter since then would
// otherwise turn snapshots of that time into "not recorded"
const snapEveryOf = () => {
    const seconds = Number(require('../aiops/settings').read().healthEverySeconds);
    return Math.max(Number.isFinite(seconds) ? seconds * 1000 : 0, SNAP_EVERY_MS);
};

// incident: the incidents row. A part that cannot be read gives null for that part, and a failed read gives null for
// the whole receipt, so the rest of the incident file still opens.
async function forIncident(incident, { load = playback.load, oldest = oldestRow, events = eventsOf, tracing = tracingOn, missing = unrecorded, snapEvery = snapEveryOf, now = Date.now(), timing, emails = load === playback.load ? emailsOf : null, visits = load === playback.load ? visitsOf : null, started = load === playback.load ? mainStartedIn : null } = {}) {
    if (!incident || msOf(incident.opened_at) === null) return null;
    try {
        const told = incident.id ? await events(incident.id) : [], win = windowOf(incident, now, latestStart(told));
        const last = (type) => inOrder(told).filter((e) => e.type === type).pop() || null;
        const closing = closingOf(incident, { resolved: last('resolved'), reopened: last('reopened') });
        // one read covers the incident and the hour after it. An incident cut at a day reads its last hour apart, and one
        // with more sign offs than a read keeps (journeysCut) too, so the row caps can never hide the visitors after it
        const [data, recordedFrom] = await Promise.all([load(win.from - HUNG_MS, win.open || win.cut ? win.to : win.afterTo, { saved: savedAlone }), oldest().catch(() => false)]);
        if (!win.open && (win.cut || data.journeysCut)) {
            // the first read holds the saved feedback of that hour, unless the incident is cut at a day. When that read got none,
            // this one does not wait for it again
            const after = await load(win.cut ? Math.max(win.to + 1, win.realTo - HUNG_MS) : win.realTo - HUNG_MS, win.afterTo, win.cut && data.saved ? { saved: savedAlone } : {});
            // only what came or was saved after the end, and nothing twice
            const read = new Set((data.journeys || []).map((r) => r.id)), late = (r) => Math.max(r.t, savedAt(r)) > win.realTo && !read.has(r.id);
            data.journeys = data.journeys && after.journeys ? data.journeys.concat(after.journeys.filter(late)) : null;
            data.afterCut = after.journeysCut;
            if (win.cut) data.savedAfter = after.saved || null;
            // the first read already holds the rest of that hour, unless the incident is cut at a day
            for (const part of win.cut ? ['walks', 'health', 'incidents'] : []) data[part] = (data[part] || []).concat(after[part] || []);
        }
        if (visits && data.journeys) await visits(data.journeys).catch(() => {});
        // not when the saved feedback could not be read a moment ago: it would only wait once more
        if (emails && data.saved) await emails(data.journeys).catch(() => {});
        let snapEveryMs = SNAP_EVERY_MS;
        try { snapEveryMs = snapEvery(); } catch { /* the default period */ }
        const out = receipt(incident, data, win, now, recordedFrom, { tracing: tracing(), missing, snapEveryMs, endKnown: !closing || closing.endKnown !== false });
        // only asked for when rows can be missing: the database was down, or its step or the save step of the path check failed and there is no row
        const missed = out.databaseDown || out.unrecordedWhy === 'database' || (out.during && !out.during.received && incident.detector === 'path' && ['db', 'save'].includes(incident.subject)), again = started && missed ? await started(win.from, win.to).catch(() => null) : null;
        out.startedAgain = again ? new Date(again).toISOString() : null;
        // where the sign offs spent their time (signOffTimes.js). It reads the usual times, so it runs only with the
        // real reader or when a test passes its own; a part that fails leaves timing null and the receipt as it is.
        const timer = timing !== undefined ? timing : load === playback.load ? require('./signOffTimes').forStretch : null;
        out.timing = null;
        if (timer) {
            try { out.timing = await timer(incident, out, data, win, { now }); } catch (error) {
                console.error('[maintenance] sign off times failed:', error.message);
            }
        }
        return out;
    } catch (error) {
        console.error('[maintenance] impact receipt failed:', error.message);
        return null;
    }
}

module.exports = { forIncident, mainStartedIn, receipt, windowOf, countJourneys, openingOf, visitorsState, AFTER_MS, KEEP };
// <Jun Kai end>
