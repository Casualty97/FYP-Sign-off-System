// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Playback of the live twin: how the parts looked at a past moment of the last 24 hours. The server sends what it
// saved (GET /api/admin/maintenance/playback): the System Health rows, the visitor path check walks and the incidents of
// that time. This file works out the state at one moment and feeds it to the same rules as the live map
// (maintenanceVerdict.js) and the live twin (maintenanceTwinPlan.js), so a past moment is never drawn by other rules.
// Only what was saved can be shown. The tablets, the wall screens, whether the kiosk was meant to be open and the
// reason of each step are kept from migration 018 on (maintenance/snapshots.js); a moment before that, or one with no
// snapshot, says "Not recorded then" for those parts instead of a guess.
const maintenancePlayback = (() => {
    const MIN = 60000;
    // a saved row counts for this long after it was taken; a longer gap means the server was not checking then.
    // System Health runs every 5 minutes and the mail login every 30 minutes (healthRecorder.js), the walk every 5
    const HEALTH_FOR_MS = 15 * MIN;
    const MAIL_FOR_MS = 90 * MIN;
    const WALK_FOR_MS = 15 * MIN;
    const forMs = (key) => (key === 'email' ? MAIL_FOR_MS : HEALTH_FOR_MS);
    // rows taken this close together belong to one round, so the slider stops once for them
    const ROUND_MS = 30000;
    // a stretch with no round for longer than this is drawn as a gap on the slider
    const GAP_MS = 15 * MIN;
    const NOT_SAVED = 'Not recorded then';
    const RANK = { ok: 0, warn: 1, down: 2 };
    // the server PC is sampled every 15 s to 10 minutes (the Hardware page setting), so a reading counts for 11 minutes
    const LOAD_FOR_MS = 11 * MIN;
    // the incident stops: 5 minutes before it opened and after it closed, landing on a snapshot at most 15 minutes from
    // that aim, from the 8 days of snapshots the server keeps (playback.js MAX_AGE_MS, snapshots.js KEEP_DAYS)
    const STOP_LEAD_MS = 5 * MIN;
    const STOP_NEAR_MS = 15 * MIN;
    const KEEP_MS = 8 * 24 * 60 * MIN;

    const num = (v) => (v === null || v === undefined || v === '' ? NaN : Number(v));
    const list = (v) => (Array.isArray(v) ? v : []);

    // when a saved row was known: a visitor path check when its last step had ended (known, from playback.js), others at their time
    const knownOf = (r) => (Number.isFinite(num(r && r.known)) ? num(r.known) : num(r && r.t));

    // What the kiosk had found out by t (stateAt with known) leaves out what only came in at about that moment: a time is kept
    // in whole seconds and its row is written a moment later. A health round and its snapshot have the time the round began, and are
    // written when its slowest check has answered. A fault has the time its check began, which can take LOOK_MS (trace/signOffPast.js)
    const SURE_MS = 1000;
    const WRITE_MS = 20000;
    const LOOK_MS = 90000;
    // a fault that ended this shortly before is still told
    const RECENT_MS = 15 * MIN;

    // the newest item known at t that is still fresh enough, or null. sure: it was known that long before
    function latest(items, t, maxMs, sure = 0) {
        let best = null;
        for (const it of items) {
            const at = num(it.t);
            if (!Number.isFinite(at) || knownOf(it) + sure > t || t - at > maxMs) continue;
            if (!best || at > best.t) best = it;
        }
        return best;
    }

    // the server PC readings at t for the twin's bars ({ cpu, mem, gpu, disk }), or null when none was saved then
    function loadAt(data, t) {
        const r = latest(list(data && data.load), t, LOAD_FOR_MS);
        if (!r) return null;
        const out = {};
        for (const k of ['cpu', 'mem', 'gpu', 'disk']) out[k] = Number.isFinite(num(r[k])) ? num(r[k]) : null;
        return out;
    }

    // an incident counts at t when it had opened and not yet closed. A false alarm only counts as one from the moment it
    // was marked, so a later answer never changes how an earlier moment looked.
    // episodeAt gives the stretch it was open in at t, as { from, to } (to is null while it is still open), or null. A
    // reopened incident has one stretch for each time it was open (spans, from its events), so the hours between a
    // resolve and the next reopening show it closed. Without spans the row's opening and closing times are used. An outage of
    // one failed check opened and closed in the same moment, and that moment counts
    function episodeAt(inc, t) {
        const spans = Array.isArray(inc.spans) && inc.spans.length ? inc.spans : [[inc.openedAt, inc.closedAt]];
        for (const s of spans) {
            const from = num(s && s[0]), to = num(s && s[1]);
            if (Number.isFinite(from) && from <= t && (from === t || !(Number.isFinite(to) && to <= t))) return { from, to: Number.isFinite(to) ? to : null };
        }
        return null;
    }
    // what the events said about an incident open at t: the title of its opening and how bad it had become by then (stretches,
    // from playback.js). Without them only the row is left, with the title and the severity of today (later). The state is
    // what miPartOf (maintenanceIncidents.js) reads to find the box of a sign off or a photo that is not saved
    const saidAt = (inc, t) => wordsAt(list(inc.stretches).filter((x) => x && num(x.from) <= t && (num(x.from) === t || !(num(x.to) <= t))).pop(), t);
    function wordsAt(s, t) {
        if (!s || !s.title || !s.severity) return { later: true };
        const worse = list(s.worse).filter((w) => num(w.at) <= t), { severity, state } = worse[worse.length - 1] || s;
        const named = worse.filter((w) => w.title).pop(); // an older event has no title
        return { title: (named || s).title, titleAt: named ? num(named.at) : null, severity, past: !!s.past, foundAt: s.foundAt, evidence: { state } };
    }
    // the words for an incident of a past moment (from stateAt). A title can hold a number that grew without an event (a tablet
    // offline for 11 min), so it always says from when it is. That stands first, where a long title does not push it out of the row
    function faultName(inc) {
        const title = ': ' + (inc.title || 'Incident');
        const at = (time) => (Number.isFinite(num(time)) ? maintenanceVerdict.when(num(time), num(inc.openedAt)).replace(/^(?=\d)/, 'at ') : '');
        if (inc.away) return 'Not open then' + title;
        if (inc.later) return 'Title as it is today' + title;
        if (inc.past) return 'Written down ' + (at(inc.foundAt) || 'later (time not recorded)') + title;
        return (at(inc.titleAt).replace(/^a/, 'A') || 'When it opened') + title;
    }
    // the chosen incident (pin, from stateAt) in the words of the stop t. away: it was not open then, and has the words of its nearer end
    function pinAt(data, pin, t) {
        const end = num(pin.closedAt), at = Math.max(num(pin.openedAt), Number.isFinite(end) ? Math.min(t, end - 1) : t);
        const inc = stateAt(data, at).incidents.find((x) => x.id === pin.id && x.openedAt === pin.openedAt) || pin;
        return Object.assign({}, inc, { away: !stateAt(data, t).incidents.some((x) => x.id === pin.id) });
    }
    // the incident with this number as it was at its opening at, out of the loaded stretch, or null when the stretch does not hold it
    const openedAs = (data, id, at) => stateAt(data, at).incidents.find((inc) => String(inc.id) === String(id)) || null;
    // The detection has limits of its own (detectors.js): the database is slow from 500 ms on and the disk is full from 90% on. Their System
    // Health checks can say "ok" above that, so the number in their words tells, and words without a number never say that it is over
    const SLOW_MS = 500, FULL_PERCENT = 90, inWords = (r, find) => { const m = find.exec((r && r.summary) || ''); return m ? Number(m[1]) : NaN; };
    const answerMs = (r) => inWords(r, /answered in (\d+) ms/), usedPercent = (r) => inWords(r, /\((\d+)% used\)/);
    // A check of its own part that began after the opening found it working. The incident stays open until that has lasted a while, but
    // the picture goes by the newest check, as on the live page. health and walk: the newest ones known at the moment (stateAt)
    function overAt(inc, health, walk) {
        const since = (at) => at > num(inc.openedAt), key = inc.detector === 'disk' ? 'disk' : inc.subject;
        const c = health.find((x) => x.key === key), s = list(walk && walk.steps).find((x) => x.key === inc.subject), fine = !!c && since(Date.parse(c.checkedAt));
        if (inc.detector === 'services' && inc.kind === 'slow') return fine && answerMs(c) < SLOW_MS;
        if (inc.detector === 'services') return fine && (c.status === 'ok' || c.status === 'warn');
        // a disk that only fills up is judged by its growth, which no check tells
        if (inc.detector === 'disk') return fine && inc.kind === 'full' && usedPercent(c) < FULL_PERCENT;
        return inc.detector === 'path' && !!s && s.state === 'ok' && since(num(walk.t));
    }
    const quietAt = (inc, t) => inc.verdict === 'false-alarm' && Number.isFinite(num(inc.verdictAt)) && num(inc.verdictAt) <= t;

    // the changes of a fault while it was open. grew: it got worse, and did not only turn into another fault of the same weight
    const changes = (s) => list(s.worse).map((w, i, all) => Object.assign({}, w, { grew: w.severity !== (i ? all[i - 1] : s).severity }));
    // What the kiosk had found out about an incident by t: one entry for each time it was open then or had just ended (over), with
    // the words of then. When its beginning and its end were known, and the answers about a false alarm (marks), come from the
    // server (trace/signOffPast.js). An outage or a restart is written down after it was over, so it is never told as open.
    // sure is false when it was found, changed (change: 'worse' or 'other') or ended at about the same moment
    function knownFaults(inc, t) {
        const had = (at, late = 0) => num(at) + late <= t, out = [];
        for (const s of list(inc.stretches)) {
            const closedAt = Number.isFinite(num(s.to)) ? num(s.to) : null, over = !!s.past || had(s.endToldAt);
            if (!had(s.toldAt) || (over && t - (closedAt === null ? num(s.from) : closedAt) > RECENT_MS)) continue;
            const mark = list(s.marks).filter((m) => had(m.at, SURE_MS)).pop();
            const near = changes(s).filter((w) => had(w.at) && !had(w.at, LOOK_MS)), change = !near.length ? null : near.some((w) => w.grew) ? 'worse' : 'other';
            const sure = had(s.from, LOOK_MS) && !had(s.answeredBy ?? s.to) && !change; // the end of an outage was written at answeredBy
            out.push(Object.assign({}, inc, { openedAt: num(s.from), closedAt, how: s.how, answeredBy: s.answeredBy, failedAt: s.failedAt, over, sure, change, quiet: !!(mark && mark.falseAlarm), severity: null }, wordsAt(s, t - LOOK_MS)));
        }
        return out;
    }

    // The state at t, in the shapes the live page uses: o (the overview: the last walk, the faults on the visitor path
    // and the "Kiosk server down" mark), health (the System Health checks) and incidents (the ones open then, for the
    // colours of their parts). missing names the System Health checks with no row then.
    // With known it is what the kiosk had found out by t, for the sheet of one sign off, and not what was there. open then holds
    // the faults known to be open, over the ones that had just ended, and reasons says why a part has no answer
    function stateAt(data, t, { known = false } = {}) {
        const d = data || {}, sure = known ? SURE_MS : 0, round = known ? WRITE_MS : 0;
        // a check that had begun by t, and nobody knows whether its answer was there. A row has whole seconds, rounded
        const running = (items, late) => items.some((it) => num(it.t) <= t + 500 && knownOf(it) + late > t);
        const byKey = {};
        list(d.health).forEach((r) => { if (r && r.key) (byKey[r.key] = byKey[r.key] || []).push(r); });
        const health = [], missing = [];
        Object.keys(byKey).sort().forEach((key) => {
            const r = latest(byKey[key], t, forMs(key), round);
            if (r) health.push({ key, status: r.status, summary: r.summary || '', checkedAt: new Date(num(r.t)).toISOString() });
            else missing.push(key);
        });
        // without the times of the steps nobody knows which path check was the newest one with an answer
        const walks = list(d.walks).filter(Boolean), untimed = known && d.stepTimes === false && running(walks, sure);
        const walk = untimed ? null : latest(walks, t, WALK_FOR_MS, sure);
        // each open incident as it was in that stretch: openedAt and closedAt are the stretch's own times, so "since"
        // and the three stops follow the time it was open then, not its first opening
        const open = [], over = [], quiet = (inc) => (known ? inc.quiet : quietAt(inc, t));
        list(d.incidents).forEach((inc) => {
            if (known) return knownFaults(inc, t).forEach((f) => (f.over ? over : open).push(f));
            const ep = inc && episodeAt(inc, t);
            if (ep) open.push(Object.assign({}, inc, { openedAt: ep.from, closedAt: ep.to }, saidAt(inc, t)));
        });
        if (!known) open.forEach((inc) => { inc.over = overAt(inc, health, walk); }); // what was known has its own rule for that (knownFaults)
        // the same rules as the live faults (runner.js faults()): path incidents that the newest check found, one for each step
        const faults = open.filter((inc) => inc.detector === 'path' && inc.kind === 'fault' && inc.subject !== 'wall' && !inc.over)
            .map((inc) => ({ step: inc.subject, severity: inc.severity, title: inc.title, since: new Date(num(inc.openedAt)).toISOString(), quiet: quiet(inc) }));
        const kiosk = open.find((inc) => inc.detector === 'services' && inc.kind === 'down' && inc.subject === 'kiosk' && !quiet(inc));
        const kioskDown = kiosk ? { id: kiosk.id, since: new Date(num(kiosk.openedAt)).toISOString(), gone: kiosk.over } : null;
        // the snapshot of the health round then: the tablets, the wall screens and whether the kiosk was meant to be open
        const snaps = list(d.snaps).filter(Boolean), snap = latest(snaps, t, HEALTH_FOR_MS, round);
        const openKnown = !!(snap && (snap.open === true || snap.open === false));
        // step 1 carries whether the kiosk was meant to be open, the same shape as the live walk (probes.js)
        const stepOf = (s) => {
            const out = { key: s.key, state: s.state, summary: s.summary || '' };
            if (s.detail) out.detail = s.detail;
            if (known && s.testedAt) out.testedAt = s.testedAt; // a save test that passed is used again for an hour
            if (s.key === 'start' && openKnown) out.detail = { open: snap.open, opensAt: Number.isFinite(num(snap.opensAt)) ? new Date(num(snap.opensAt)).toISOString() : null,
                byAdmin: snap.closedBy === 'admin' && !snap.opensAt }; // snapshots.js: 'admin', or the name of the policy
            return out;
        };
        // whether a failed check could open an incident then, as the snapshot saved it (migration 022); 'unknown' before
        // that, so the page promises nothing about incidents for that moment
        const alarms = snap && ['on', 'detection-off', 'detector-off'].includes(snap.alarms) ? snap.alarms : 'unknown';
        const o = walk ? {
            state: walk.state,
            // the step, its state and (from migration 018 on) its reason were saved, but no times
            lastRun: { at: new Date(num(walk.t)).toISOString(), trigger: walk.trigger, state: walk.state, steps: list(walk.steps).map(stepOf) },
            faults, kioskDown, alarms
        } : { state: 'unknown', lastRun: null, faults, kioskDown, alarms };
        const state = { at: t, o, health, missing, walk: !!walk, snap, openKnown, incidents: open.filter((inc) => !quiet(inc)) };
        if (!known) return state;
        // No answer: it could not be read, nothing was recorded then, or its rows of that time may be gone by now. oldest has the
        // oldest row that each part still holds, null for none, and nothing for one that could not be read. keptFrom has from when
        // on nothing is deleted, so a part whose rows only begin later never had one
        const next = { database: running(byKey.database || [], round), kiosk: running(byKey.kiosk || [], round), walk: running(walks, sure), snap: running(snaps, round) };
        const kept = (key, from) => !!d.keptFrom && num(d.keptFrom[key]) <= from;
        const why = (rows, key, forMs) => (rows === null || !d.oldest || d.oldest[key] === undefined ? 'unread' : next[key] ? 'running' : num(d.oldest[key]) <= t - forMs ? 'not-recorded' : kept(key, t - forMs) ? 'not-there' : 'no-longer-kept');
        // a fault without its history can have been written down later, so it is not told, and never as none. One that was closed
        // before keptFrom is deleted
        const untold = list(d.incidents).filter((inc) => !list(inc.stretches).length && num(inc.openedAt) <= t);
        const faultsWhy = d.incidents === null || untold.some((inc) => inc.history !== 'none') ? 'unread' : d.keptFrom && num(d.keptFrom.faults) > t ? 'no-longer-kept' : untold.length ? 'not-recorded' : null;
        const reasons = { database: why(d.health, 'database', HEALTH_FOR_MS), kiosk: why(d.health, 'kiosk', HEALTH_FOR_MS), walk: untimed ? 'unread' : why(d.walks, 'walk', WALK_FOR_MS), snap: why(d.snaps, 'snap', HEALTH_FOR_MS), faults: faultsWhy };
        // a fault that had begun by then, and nothing shows that anybody knew it. One that opened later without a start (null),
        // when no check was fine in between, or without its history can have begun by then too
        const untoldYet = list(d.incidents).some((inc) => (!list(inc.stretches).length && num(inc.openedAt) > t) || list(inc.stretches).some((s) => ((s.began === null && s.during !== false) || num(s.began ?? s.from) <= t) && !(num(s.toldAt) <= t) && !(num(s.to) <= t - RECENT_MS)));
        return Object.assign(state, { open, over, reasons, next, untoldYet });
    }

    // The moments the slider stops at: every round of System Health and every walk, oldest first. A free slider would
    // land mostly between rounds, where nothing was taken. A snapshot is saved just after the rows of its round, so it
    // counts too and the stop of the round lands on it. A walk counts when its answer was there, not when it began.
    function stops(data, from, to) {
        const d = data || {};
        const times = list(d.health).concat(list(d.walks), list(d.snaps)).map(knownOf)
            .filter((t) => Number.isFinite(t) && t >= from && t <= to).sort((a, b) => a - b);
        // a stop sits on the last row of its round, the moment the whole round is known
        const out = [];
        let start = -Infinity;
        for (const t of times) {
            if (t - start > ROUND_MS) { start = t; out.push(t); } else out[out.length - 1] = t;
        }
        return out;
    }

    // the saved stops with one more moment that is not saved (mtPlaySignOff in maintenance.js), for the slider and the arrow keys only
    const withStop = (points, t) => (points.includes(t) ? points : points.concat(t).sort((a, b) => a - b));

    // the stretches of [from, to] with no stop for longer than GAP_MS, as [start, end] pairs
    function gaps(points, from, to) {
        const out = [];
        let prev = from;
        for (const t of points.concat([to])) {
            if (t - prev > GAP_MS) out.push([prev, t]);
            prev = Math.max(prev, t);
        }
        return out;
    }

    // the stop nearest to t (the slider snaps to it), or null when there is none
    function nearest(points, t) {
        let best = null;
        for (const p of points) if (best === null || Math.abs(p - t) < Math.abs(best - t)) best = p;
        return best;
    }

    // the worst moment in [from, to): the first stop where a check or a walk was at its worst, for a click on a block of
    // the timeline. The state of a walk counts as much as a health check of the same colour. A block holds the walks that began in
    // it (checksLog.js); the answer is when the row was known. An incident asks by that time (timeOf)
    function worst(data, from, to, timeOf = (r) => num(r && r.t)) {
        const d = data || {};
        let best = null;
        list(d.health).concat(list(d.walks)).forEach((r) => {
            const at = timeOf(r), t = knownOf(r), rank = RANK[r && (r.status || r.state)];
            if (!Number.isFinite(at) || at < from || at >= to || rank === undefined) return;
            if (!best || rank > best.rank || (rank === best.rank && t < best.t)) best = { t, rank };
        });
        return best ? best.t : null;
    }

    // The worst moment of an incident: the worst saved check or walk while it was open (up to end). An alarm needs two failed checks or
    // more, so the only failed one can be from just before the opening: then that one counts, when it is of the incident's own part and that
    // part did not pass a check in between. how: 'lead' for such a one, 'fine' when no saved check of that time failed. null without any
    function peakOf(d, inc, from, end) {
        const opened = num(inc.openedAt), rows = list(d.health).concat(list(d.walks)).filter(Boolean);
        const rankOf = (r) => (inc.kind === 'slow' && r.key === inc.subject && r.status === 'ok' && answerMs(r) >= SLOW_MS ? RANK.warn : RANK[r.status || r.state]);
        // how its own part was in a row: 0 passed, more is a fault, undefined when the row says nothing about it
        const mine = (r) => {
            if (r.key) return inc.detector === 'services' && r.key === inc.subject ? rankOf(r) : undefined;
            const step = inc.detector === 'path' ? list(r.steps).find((s) => s.key === inc.subject) : null;
            return step ? RANK[step.state] : undefined;
        };
        const passed = Math.max(...rows.filter((r) => mine(r) === 0 && knownOf(r) < opened).map(knownOf), opened - STOP_NEAR_MS);
        let best = null;
        rows.forEach((r) => {
            const t = knownOf(r), state = rankOf(r), lead = t < opened, own = mine(r) > 0;
            if (!Number.isFinite(t) || state === undefined || t >= end || t < (own && lead ? passed : from)) return;
            const rank = state * 4 + (own ? 2 : 0) + (lead ? 0 : 1);
            // the first one while it was open, the last one before it
            if (!best || rank > best.rank || (rank === best.rank && (lead ? t > best.t : t < best.t))) best = { t, rank, how: lead ? 'lead' : state ? '' : 'fine' };
        });
        return best;
    }

    // The three fixed stops of an incident, to compare the time before, during and after it: 5 minutes before it
    // opened, its worst saved moment while it was open, and 5 minutes after it closed. Each one lands on a saved
    // snapshot on its own side of the incident, at most STOP_NEAR_MS from the time it aims at, so a gap in the saving
    // never moves "before" into the incident. state says why a stop has no moment: 'not-saved' (no snapshot near it),
    // 'too-old' (older than the 8 days kept), 'open' (the incident has not closed, for the after stop), 'not-yet'
    // (5 minutes after the close has not come yet) or 'elsewhere' (outside the stretch loaded, so the page loads the
    // stretch around want first).
    function incidentStops(data, inc, now) {
        const d = data || {}, opened = num(inc && inc.openedAt), closed = num(inc && inc.closedAt);
        const snaps = list(d.snaps).map((s) => num(s && s.t)).filter(Number.isFinite).sort((a, b) => a - b);
        const from = num(d.from), to = num(d.to);
        const stop = (key, want, pick) => {
            if (!Number.isFinite(want)) return { key, want: null, t: null, state: 'not-saved' };
            if (want < now - KEEP_MS) return { key, want, t: null, state: 'too-old' };
            if (want > now) return { key, want, t: null, state: 'not-yet' };
            if (!(want >= from && want <= to)) return { key, want, t: null, state: 'elsewhere' };
            const t = pick();
            return { key, want, t: Number.isFinite(t) ? t : null, state: Number.isFinite(t) ? 'saved' : 'not-saved' };
        };
        const before = opened - STOP_LEAD_MS;
        // the last snapshot at or before the aim, never a later one
        const out = [stop('before', before, () => snaps.filter((t) => t <= before && t >= before - STOP_NEAR_MS).pop())];
        // the worst saved check or walk while it was open (up to the end of the loaded stretch while it is still open),
        // when a snapshot near it says how the kiosk was. The stop is the failed check, because the nearest snapshot can be from before it
        const end = Number.isFinite(closed) ? closed : to;
        const peak = Number.isFinite(opened) && Number.isFinite(from) ? peakOf(d, inc, Math.max(opened, from), end) : null;
        // 'part': none failed, and the incident went on after the loaded stretch
        // the loaded stretch does not hold the beginning of the incident, and no saved check in it failed: the failed ones are earlier
        const part = opened < from && (!peak || peak.how === 'fine');
        if (peak && !part) {
            out.push({ ...stop('worst', peak.t, () => (snaps.some((t) => t >= Math.min(opened, peak.t) && t <= end && Math.abs(t - peak.t) <= STOP_NEAR_MS) ? peak.t : null)), how: peak.how === 'fine' && (Number.isFinite(closed) ? closed : now - STOP_NEAR_MS) > to ? 'part' : peak.how });
        } else {
            const gone = Number.isFinite(opened) && (part ? opened : Number.isFinite(closed) ? closed : now) < now - KEEP_MS;
            // an incident outside the loaded stretch, or one that began before it, is looked for in the stretch around its opening
            const away = !gone && Number.isFinite(opened) && (opened > to || part);
            out.push({ key: 'worst', want: away ? opened : null, t: null, state: gone ? 'too-old' : away ? 'elsewhere' : 'not-saved' });
        }
        if (!Number.isFinite(closed)) out.push({ key: 'after', want: null, t: null, state: 'open' });
        else {
            const after = closed + STOP_LEAD_MS;
            // the first snapshot at or after the aim, never one inside the incident
            out.push(stop('after', after, () => snaps.find((t) => t >= after && t <= after + STOP_NEAR_MS)));
        }
        return out;
    }

    // The twin model at t: the map's boxes from maintenanceVerdict.nodes with t as now, coloured by the incidents open
    // then (tones is the page's mtIncidentTones, given that list), then the same model as the live twin. The parts with
    // nothing saved say so.
    // the twin while there is no past moment to draw: every part grey with the same word, so the picture of now does not stand there
    // under the name of a past one
    function blank(word) {
        const parts = model({}, 0).twin.parts;
        Object.keys(parts).forEach((k) => { parts[k] = { ...parts[k], s: 'off', sub: word }; });
        return { parts, cut: false };
    }

    // the snapshot's tablets as the tablet check the live twin reads (health/checks.js), with "last seen" counted from t
    function snapTablets(tab, t) {
        const devices = list(tab.stands).filter((d) => d && typeof d === 'object').map((d) => {
            const seen = Date.parse(d.lastSeen);
            return { name: d.name, online: !!d.online, battery_level: d.battery, charging: d.charging, last_seen: d.lastSeen, seconds_ago: Number.isFinite(seen) ? Math.max(0, Math.round((t - seen) / 1000)) : null };
        });
        const status = !tab.known ? 'unknown' : tab.online ? 'ok' : 'warn';
        return { key: 'tablets', status, summary: tab.online + ' online of ' + tab.known + ' known', detail: { devices } };
    }

    function model(data, t, { tones } = {}) {
        const st = stateAt(data, t);
        const chips = maintenanceVerdict.chips(st.o);
        const nodes = maintenanceVerdict.nodes(st.o, st.health, t);
        Object.keys(nodes).forEach((k) => { const n = nodes[k]; if (n && n.s === 'idle' && n.line === 'Not checked') n.line = NOT_SAVED; });
        // with no snapshot, whether the kiosk was open is not known: the Kiosk server box then only says what its own
        // check saw (Running), and step 1 shows on the Admin server box
        const snap = st.snap;
        if (typeof tones === 'function') tones(nodes, st.incidents.map((inc) => Object.assign({}, inc, { title: faultName(inc) })));
        const tablets = snap && snap.tablets ? snapTablets(snap.tablets, t) : null;
        const health = tablets ? st.health.filter((c) => c.key !== 'tablets').concat([tablets]) : st.health;
        const walls = snap && snap.walls ? snap.walls : null;
        const out = maintenanceTwinPlan.model({ o: st.o, nodes, chips, health, walls, display: walls ? snap.display : '', wallsLoaded: true, now: snap ? num(snap.t) : t, failed: false }); // the walls are as old as the snapshot says
        const parts = out.parts;
        Object.keys(parts).forEach((k) => {
            if (!parts[k]) return;
            if (parts[k].sub === 'Not checked') parts[k].sub = NOT_SAVED;
            // the live words say "now", a past moment says "then"
            if (parts[k].sub === 'Closed now') parts[k].sub = 'Closed then';
        });
        if (nodes.kiosk && nodes.kiosk.line === 'Open now') nodes.kiosk.line = 'Open then';
        if (nodes.kiosk && nodes.kiosk.line === 'Closed now') nodes.kiosk.line = 'Closed then';
        // with no snapshot the wall screens are not known: only a fault that reached them from elsewhere is
        if (!walls && parts.tree && parts.tree.s !== 'warn' && parts.tree.s !== 'bad') Object.assign(parts.tree, { s: 'off', sub: NOT_SAVED });
        if (tablets) {
            // the snapshot keeps the first tablets only, so the ones without a stand are counted from its totals
            const shown = tablets.detail.devices, on = Math.max(0, snap.tablets.online - shown.filter((d) => d.online).length);
            const off = Math.max(0, snap.tablets.known - snap.tablets.online - shown.filter((d) => !d.online).length);
            if (parts.t3 && !parts.t3.hidden) parts.t3.em = on && off ? '+' + on + ' more, ' + off + ' offline' : on ? '+' + on + ' more' : off ? '+' + off + ' offline' : '';
        } else {
            // with no snapshot only the check's answer was saved, so one stand stands for all the tablets
            const tab = st.health.find((c) => c.key === 'tablets');
            const word = tab ? ({ ok: ['ok', 'Online'], warn: ['warn', 'None online'], down: ['bad', 'Offline'] }[tab.status] || ['off', NOT_SAVED]) : ['off', NOT_SAVED];
            ['t1', 't2', 't3'].forEach((k, i) => { if (parts[k]) parts[k] = i ? { s: 'off', title: 'Tablet ' + (i + 1), em: '', sub: '', hidden: true } : { s: word[0], title: 'Tablets', em: '', sub: word[1], hidden: false }; });
        }
        return { state: st, nodes, chips, twin: out };
    }

    // the names and values of the larger view at t (maintenanceTwinPlan.details), only from what was saved then. The times of
    // the steps and the memory in GB are not saved, so those names are left out
    function details(data, t) {
        const st = stateAt(data, t), snap = st.snap, walls = snap && snap.walls ? snap.walls : null;
        const health = st.health.filter((c) => c.key !== 'tablets').concat(snap && snap.tablets ? [snapTablets(snap.tablets, t)] : []);
        const out = maintenanceTwinPlan.details({ o: st.o, health, walls, display: walls ? snap.display : '', now: t }), parts = model(data, t).twin.parts;
        // a label that says its state was not saved shows no values of an older check beside it
        Object.keys(out).forEach((id) => { if (parts[id] && parts[id].sub === NOT_SAVED) delete out[id]; });
        return out;
    }

    // The feedback submissions that belong to the stop t: the ones received after the stop before it (at the first stop: from
    // the start of the loaded stretch), up to t. from and to are these bounds, both included, as the server reads a stretch
    // (twinFeed.js BETWEEN_SQL). At most max play, the ones received last, and more counts the rest. later: how many came in
    // after the last stop, null when the read stopped at its limit. known is false when the server could not read the
    // submissions, so the page never says "none" for something it does not know. sign: the sign off that the playback was opened
    // for, { row, at }. At its own stop it always plays (own), first of all, also when it came in before the stop before
    function journeysAt(data, points, t, max = 3, sign = null) {
        const d = data || {}, known = Array.isArray(d.journeys), row = sign && sign.row;
        // a late save has a new number, and an old number can be given again, so the arrival has to be the same as well
        const mine = (test) => d.journeys.find((j) => j.t === Date.parse(row.received_at) && test(j));
        const own = sign && sign.at === t ? { own: (known && (mine((j) => String(j.id) === String(row.id)) || mine((j) => j.outcome === 'saved_late' && j.server === row.server))) || row } : null;
        const i = list(points).indexOf(t);
        if (!known || i < 0) return { known, items: [], more: 0, ...own };
        // past the last feedback a too busy stretch kept, the count would be short, so it is not known
        if (Number.isFinite(d.journeysCut) && t > d.journeysCut) return { known: false, cut: true, items: [], more: 0, ...own };
        const from = i === 0 ? num(d.from) : points[i - 1] + 1, last = i === points.length - 1;
        const all = d.journeys.filter((j) => { const at = num(j && j.t); return at >= from && at <= t; })
            .sort((a, b) => num(a.t) - num(b.t));
        const rest = own ? all.filter((j) => j !== own.own) : all, last3 = rest.slice(Math.max(0, rest.length - (own ? max - 1 : max)));
        const items = rest.length < all.length ? [own.own].concat(last3) : last3;
        const later = !last ? 0 : Number.isFinite(d.journeysCut) ? null : d.journeys.filter((j) => num(j && j.t) > t).length;
        return { known, items, more: all.length - items.length, from, to: t, later, ...own };
    }

    // the words for them in the line under the twin (fb: from journeysAt), '' when there is nothing to say
    function journeysSay(data, fb) {
        if (!fb.known) return fb.cut ? 'Too much ' + (fb.own ? 'other ' : '') + 'feedback in these 24 hours to show it from here on' : fb.own ? 'The other feedback could not be read' : 'Feedback could not be read';
        if (!list(data.journeys).length) return 'No ' + (fb.own ? 'other ' : '') + 'feedback was recorded in this stretch';
        const n = fb.items.length + fb.more, others = fb.items.filter((j) => j !== fb.own).length, apart = fb.own && others === fb.items.length;
        const now = n ? n + (apart ? ' other' : '') + ' feedback since the ' + (fb.from === num(data.from) ? 'start of this stretch' : 'moment before') + (fb.more ? ', ' + (fb.own ? 'this one and ' : '') + 'the last ' + others + ' play' : '') : '';
        const after = fb.later === null ? 'what feedback came in after this moment was not counted' : fb.later ? fb.later + (n ? ' more' : ' feedback') + ' came in after this moment' : '';
        return [now, after].filter(Boolean).join(', ');
    }

    // the times of the feedback received in [from, to], for the marks on the slider's track
    const journeyTimes = (data, from, to) => list(data && data.journeys).map((j) => num(j && j.t))
        .filter((at) => Number.isFinite(at) && at >= from && at <= to).sort((a, b) => a - b);

    // one line for the playback status about the fault alarms at that moment: nothing when they were on, so the line
    // only speaks when an incident could not open then or nobody knows
    const alarmsSay = (alarms) => alarms === 'on' ? ''
        : alarms === 'detection-off' ? 'Fault alarms were off then (Anomaly detection switched off)'
            : alarms === 'detector-off' ? 'The Visitor path check alarm was off then'
                : 'Whether fault alarms were on was not saved then';

    return { stateAt, loadAt, blank, stops, withStop, gaps, nearest, worst, incidentStops, model, details, faultName, pinAt, openedAs, journeysAt, journeysSay, journeyTimes, alarmsSay, NOT_SAVED, LOAD_FOR_MS, HEALTH_FOR_MS, MAIL_FOR_MS, WALK_FOR_MS, GAP_MS, WRITE_MS, LOOK_MS, changes };
})();
// <Jun Kai end>
