// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// "Find a sign off" on Maintenance and Diagnostics (GET /api/admin/twin/find): the sign offs nearest to a moment, or all of a
// stretch, oldest first and page by page. A sign off can also have left no row, so the answer also tells what is known
// about the time itself: when the kiosk recorded nothing, and whether it was closed or had no tablet online. Each of these
// parts is null when it could not be read. Only the list itself has to be there.
const { OUTAGE_FINGERPRINT, PUTBACK_FINGERPRINT, RESTART_FINGERPRINT } = require('../aiops/incidents');
const { episodesOf } = require('../aiops/reliability');
const { EMAIL_TRY_MS } = require('../email/service');
const { sameSignOff } = require('./signOffNow');
const { KEEP_DAYS, tracingOn } = require('./traceStore');
const twinFeed = require('./twinFeed');

const MIN = 60 * 1000;
const DAY_MS = 24 * 60 * MIN;
const PAGE = 20;
const NEAR_MS = 15 * MIN;      // a visitor who says "about half past ten"
const WIDE_MS = DAY_MS / 2;    // so far around that moment the list can tell when nothing was recorded
const PART_MS = 3000;          // the wait for the parts once the list is there. The page gives up after 12 s, the list may take 8
const MAX_ROUNDS = 3000;       // a day has 1,440 rounds at the shortest distance that can be set
const MAX_CAME = 3000;         // sign offs that are read in the gaps of one answer
const SIDE = 5;                // the distances on each side of a gap that tell how far apart the rounds usually are
const WHY = { [OUTAGE_FINGERPRINT]: 'database', [RESTART_FINGERPRINT]: 'restart', [PUTBACK_FINGERPRINT]: 'update' };

// The same columns as the list of the card, so the page draws a row the same way. While a late save is written again both of
// its rows are there (traceStore.savedLate), and only the new one counts
const COLUMNS = twinFeed.LIST_SQL.split('FROM')[0];
const ONCE = `AND NOT (t.outcome <=> 'client_gone' AND t.feedback_id IS NULL AND EXISTS (SELECT 1 FROM submission_traces l
    WHERE l.received_at = t.received_at AND l.server <=> t.server AND l.outcome = 'saved_late'))`;
const WITHIN = 'FROM submission_traces t WHERE t.received_at >= ? AND t.received_at <= ?';
const ONWARDS_SQL = `${COLUMNS}${WITHIN} AND (t.received_at > ? OR t.id > ?) ${ONCE} ORDER BY t.received_at, t.id LIMIT ?`;
const BACK_SQL = `${COLUMNS}FROM submission_traces t WHERE t.received_at < ? ${ONCE} ORDER BY t.received_at DESC, t.id DESC LIMIT ?`;
const COUNT_SQL = `SELECT COUNT(*) AS n ${WITHIN} ${ONCE}`;
const CAME_SQL = (gaps) => `SELECT received_at FROM submission_traces WHERE ${gaps.map(() => '(received_at > ? AND received_at < ?)').join(' OR ')} LIMIT ?`;
// The kiosk check marks a full round. A slow database is checked again a minute later, alone (aiops/healthRecorder.js). With the
// rounds around the stretch, which tell how far apart they were
const round = (which) => `SELECT * FROM (SELECT id, checked_at FROM health_check_results WHERE check_key = 'kiosk' AND checked_at ${which} LIMIT ?)`;
const ROUNDS_SQL = `${round('< ? ORDER BY checked_at DESC')} AS b UNION ALL ${round('>= ? AND checked_at <= ? ORDER BY checked_at')} AS d
    UNION ALL ${round('> ? ORDER BY checked_at')} AS a`;
const AWAY_SQL = `SELECT i.id AS incident_id, i.fingerprint, i.evidence, e.id, e.type, e.at, e.detail FROM incidents i
    JOIN incident_events e ON e.incident_id = i.id AND e.type IN ('opened', 'reopened', 'resolved')
    WHERE i.fingerprint IN (?, ?, ?) AND (i.resolved_at IS NULL OR i.resolved_at >= ? OR i.opened_at >= ?)`;
const SNAPS_SQL = `SELECT taken_at, meant_open, opens_at, tablets_online, tablets_known, tablets FROM maintenance_snapshots
    WHERE taken_at >= ? AND taken_at <= ? ORDER BY taken_at`;

const json = (value) => (typeof value === 'string' ? JSON.parse(value) : value);
const roundsEvery = () => (Number(require('../aiops/settings').read().healthEverySeconds) || 300) * 1000;

// What was asked for: { at, from, to } or { from, to, last }, last being where the page before ended. error: why it cannot be looked up
function askedFor({ at, from, to, after }, now) {
    const ms = (text) => (typeof text === 'string' && /^\d{13}$/.test(text) ? Number(text) : NaN), error = 'This is not a time that can be looked up.';
    const near = at !== undefined, last = after === undefined ? null : /^(\d{13})-(\d{1,10})$/.exec(after);
    const moment = at === 'now' ? now : ms(at); // the clock of the PC in front of staff can be wrong
    const q = near ? { at: moment, from: moment - NEAR_MS, to: moment + NEAR_MS } : { from: ms(from), to: ms(to) };
    if (!(q.from <= q.to && q.to - q.from <= DAY_MS)) return { error };
    if ((near ? q.at : q.from) > now + MIN) return { error: 'This time has not come yet.' };
    if (after !== undefined && (near || !last || last[1] < q.from || last[1] > q.to)) return { error };
    return { ...q, to: Math.max(q.from, Math.min(q.to, now)), last: last && { at: Number(last[1]), id: Number(last[2]) } };
}

// The stretches between from and to in which a form can have left no row. away: { from, to, why } of each time that is written
// down (awayOf). When fault alarms were off, the missing rounds alone say it. rounds: when the health check ran, in the order it
// was written down: after the clock of the PC was set back the same hour comes twice, and read by their time alone two rounds
// would stand one minute apart. A distance to the next one counts as a gap when it is longer than one and a half times the usual
// one before it and after it. So a day is judged by its own rounds: a setting that was changed for good makes no gap, one that
// was changed for a few rounds can. every: the setting now, where there are no rounds. came: when sign offs came in. Each one proves
// that the kiosk was recording at that moment and not longer, so it cuts a gap in two
function holesOf({ rounds, came = [], every, away, now }, from, to) {
    const times = [...rounds, now], steps = times.slice(1).map((t, i) => t - times[i]), holes = [];
    const usual = (first, end) => { // a start of the server or a changed setting makes a round seconds after another one
        const near = steps.slice(Math.max(0, first), end).filter((ms) => ms >= MIN / 2).sort((a, b) => a - b);
        return near.length ? near[Math.floor((near.length - 1) / 2)] : every;
    };
    const limits = steps.map((_, i) => 1.5 * Math.max(usual(i - SIDE, i), usual(i + 1, Math.min(i + 1 + SIDE, steps.length - 1)))); // the last step ends now, not at a round
    // what is known about a time: the kiosk was recording then, or why it was not
    const told = steps.flatMap((ms, i) => (ms > 0 && ms <= limits[i] ? [[times[i], times[i + 1]]] : []));
    for (const t of came) told.push([t, t]);
    for (const { from: a, to: b, why } of away) { holes.push({ from: a, to: Math.min(b, now), why }); told.push([a, b]); }
    steps.forEach((ms, i) => {
        if (ms <= limits[i]) return;
        let start = times[i];
        const gap = (end) => { if (end - start > limits[i]) { holes.push({ from: start, to: end, why: 'nothing' }); told.push([start, end]); } };
        for (const [a, b] of [...told].sort((x, y) => x[0] - y[0])) if (a < times[i + 1] && b > start) { gap(a); start = b; }
        gap(times[i + 1]);
    });
    return holes.filter((h) => h.from < to && h.to > from).sort((a, b) => a.from - b.from);
}

// Each time the database was away, the admin server started again or an update was put back. The rule of outagesOf in
// aiops/reliability.js: a stretch that was written down when it was over tells its times. One that a check opened began earlier
// than that, so it only counts once the database is back and its evidence tells since when. The row of an incident alone would
// also count the time between two of its stretches. While its end is not written down to is null (0 ms), so holesOf leaves it out
function awayOf(rows) {
    const byId = new Map();
    for (const row of rows) byId.set(row.incident_id, [...(byId.get(row.incident_id) || []), row]);
    return [...byId.values()].flatMap((events) => episodesOf({ ...events[0], evidence: json(events[0].evidence) }, events.map((e) => ({ ...e, detail: json(e.detail) }))).filter((ep) => ep.past || ep.reason === 'database-back')
        .map((ep) => ({ from: ep.startedAt ?? ep.openedAt, to: ep.resolvedAt, why: WHY[events[0].fingerprint] })));
}

// What the snapshots tell about the time from from to to. A snapshot counts until the next one, for holdMs at most, and never
// into a stretch without a record (holes). closed: true, false, 'part', or null when it is not recorded. A kiosk that was closed
// is only known to be closed until the time it opens. tablets: the most devices that had the feedback page open at one check, of
// the ones with a name where staff gave names, because the phones of visitors are in the list too. null when it is not known for
// the whole time
function aroundOf(rows, holes, from, to, holdMs) {
    const known = (v) => v !== null && v !== undefined, sum = { open: 0, closed: 0, tablets: 0 };
    // the tablets with a name, null when there is none or when one of them can have been cut from the saved list
    const namedOf = (r) => {
        const all = json(r.tablets || '[]'), named = all.filter((d) => d.named), last = all[all.length - 1];
        return named.length && !(all.length < r.tablets_known && (last.named || last.online)) ? { online: named.filter((d) => d.online).length, of: named.length } : null;
    };
    const counts = [];
    rows.forEach((r, i) => {
        const t = +r.taken_at, start = Math.max(t, from);
        const end = Math.min(t + holdMs, to, rows[i + 1] ? +rows[i + 1].taken_at : to, ...holes.map((h) => (h.from >= t ? h.from : to)));
        if (end <= start) return;
        if (known(r.tablets_known)) { sum.tablets += end - start; counts.push({ online: Number(r.tablets_online), of: Number(r.tablets_known), named: namedOf(r) }); }
        if (Number(r.meant_open) === 1) sum.open += end - start;
        else if (known(r.meant_open)) sum.closed += Math.max(0, (+r.opens_at > t ? Math.min(end, r.opens_at) : end) - start);
    });
    const named = counts.every((c) => c.named), list = counts.map((c) => (named ? c.named : c));
    const whole = (ms) => ms > 0 && ms === to - from, of = whole(sum.tablets) ? list[list.length - 1].of : 0;
    return { closed: whole(sum.closed) || (sum.closed ? 'part' : whole(sum.open) ? false : null), tablets: of ? { online: Math.max(...list.map((c) => c.online)), of, named } : null };
}

// The row of a sign off only tells its first email. emailed_at: when the mail server took one after all, from the saved feedback, or
// null. It is missing when that is not known: it could not be read, or the record is gone. A number that was given again is another
// feedback
async function sentLater(rows, saved) {
    const open = rows.filter((t) => t.feedback_id && t.email_state !== 'sent');
    if (!open.length) return;
    const kept = await saved(`SELECT id, created_at, email_sent_at FROM feedback WHERE id IN (${open.map(() => '?')})`, open.map((t) => t.feedback_id));
    for (const t of open) {
        const own = kept.find((f) => f.id === t.feedback_id && sameSignOff(t, f));
        if (own) t.emailed_at = own.email_sent_at || null;
    }
}

// each part as it comes, and null for one that takes longer than PART_MS from now
async function inTime(parts) {
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(resolve, PART_MS, null); });
    try { return await Promise.all(parts.map((part) => Promise.race([part, late]))); } finally { clearTimeout(timer); }
}

// The answer for the page, or { error }. traces: the rows. count: how many there are between from and to. before, after: when the
// nearest ones around the moment came. next: where the next page begins, null at the end. recording: { holes, known }, known
// being false when no round from before that time is kept. off: new sign offs are not recorded now
async function find(query, { run = twinFeed.pageQuery, saved = twinFeed.savedQuery, now = Date.now, every = roundsEvery, recording = tracingOn } = {}) {
    const nowMs = now(), q = askedFor(query, nowMs), at = new Date(nowMs).toISOString(), near = q.at !== undefined, read = (sql, ...params) => run(sql, params);
    if (q.error) return q;
    const date = (ms) => new Date(ms), start = near ? q.at : q.last ? q.last.at : q.from;
    // a clock that was put back leaves rows that are later than now
    const list = Promise.all([read(ONWARDS_SQL, date(start), date(near ? nowMs + DAY_MS : q.to), date(start), q.last ? q.last.id : 0, PAGE + 1), near ? read(BACK_SQL, date(q.at), PAGE + 1) : []]);
    const pageOf = (rows) => ({ at, email_try_ms: EMAIL_TRY_MS, traces: rows.slice(0, PAGE), next: rows.length > PAGE ? `${+rows[PAGE - 1].received_at}-${rows[PAGE - 1].id}` : null });
    const apart = (row) => Math.abs(row.received_at - q.at), nearest = (later, earlier) => [...later, ...earlier].sort((a, b) => apart(a) - apart(b)).slice(0, PAGE);
    const shown = async () => { const [later, earlier] = await list; return near ? nearest(later, earlier) : later.slice(0, PAGE); };
    const part = (work) => work().catch((error) => { twinFeed.reportOnce(error); return null; }), emails = () => part(async () => sentLater(await shown(), saved));
    if (q.last) {
        const [rows] = await list;
        await inTime([emails()]);
        return pageOf(rows);
    }
    const from = near ? q.at - WIDE_MS : q.from, to = near ? Math.min(nowMs, q.at + WIDE_MS) : q.to;
    // the stretches without a record stand between the rows of the list, so none is told that lies outside of it. The sign offs in a
    // gap are read for the whole gap, listed or not
    const recorded = async ({ rounds, ...seen }) => {
        const times = near ? (await shown()).map((row) => +row.received_at) : [];
        const holes = (came) => holesOf({ rounds, came, ...seen, now: nowMs }, Math.max(from, Math.min(q.from, ...times)), Math.min(to, Math.max(q.to, ...times)));
        const gaps = holes([]).filter((h) => h.why === 'nothing'), came = gaps.length ? await read(CAME_SQL(gaps), ...gaps.flatMap((h) => [date(h.from), date(h.to)]), MAX_CAME + 1) : [];
        if (came.length > MAX_CAME) throw new Error('too many sign offs in the gaps');
        return { known: rounds.some((t) => t <= q.from), holes: holes(came.map((r) => +r.received_at)) };
    };
    const parts = [
        part(async () => Number((await read(COUNT_SQL, date(q.from), date(q.to)))[0].n)),
        part(async () => {
            const [rounds, away] = await Promise.all([read(ROUNDS_SQL, date(from), SIDE + 1, date(from), date(to), MAX_ROUNDS + 1, date(to), SIDE + 1), read(AWAY_SQL, ...Object.keys(WHY), date(from), date(from))]);
            if (rounds.length > MAX_ROUNDS) throw new Error('too many health rounds in one day');
            return await recorded({ rounds: rounds.sort((a, b) => a.id - b.id).map((r) => +r.checked_at), away: awayOf(away), every: every() });
        }),
        part(async () => {
            const holdMs = 2 * Math.max(every(), 5 * MIN); // as long as one snapshot counts in the impact of an incident
            return { holdMs, rows: await read(SNAPS_SQL, date(q.from - holdMs), date(q.to)) };
        }),
        emails()
    ];
    const [later, earlier] = await list, [count, seen, snaps] = await inTime(parts);
    const time = (row) => (row ? +row.received_at : null);
    const page = near ? { ...pageOf([]), traces: nearest(later, earlier), before: time(earlier[0]), after: time(later[0]) } : pageOf(later);
    return {
        ...page, from: q.from, to: q.to, count, kept_days: KEEP_DAYS, off: !recording(), recording: seen,
        around: seen && snaps && await part(async () => aroundOf(seen.known ? snaps.rows : [], seen.holes, q.from, q.to, snaps.holdMs))
    };
}

module.exports = { find, holesOf, sentLater };
// <Jun Kai end>
