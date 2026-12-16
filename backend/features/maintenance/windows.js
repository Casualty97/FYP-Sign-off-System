// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Maintenance window recommendation (Maintenance page, outlook card). The next 7 days are cut into slots of 1, 2 or
// 4 whole hours, checked against hard rules and ranked by fixed scoring. It only recommends: nothing is scheduled,
// and the admin saves any policy on Operating Hours as usual. Two answers, because they mean different things:
//  - closed: the earliest slot the Operating Hours keep the kiosk closed to visitors from start to end, worked out
//    by policies.timeline, the same rules the kiosk asks (openState.js). No change is needed for it. The kiosk
//    server keeps running while closed (openState.js), so the admin page and the checks still work then.
//  - quiet: the open slot with the fewest recorded sign offs in its hours of the day (Singapore time, as the
//    outlook). A past hour counts only when the health rounds watched it for 45 minutes or more with nothing down
//    AND the snapshots saved with those rounds say the kiosk was meant to be open (maintenance_snapshots.meant_open,
//    kept 8 days). The kiosk server runs while the kiosk is closed, so a closed hour reads as up with no sign offs:
//    it is never taken as quiet, nor is an hour with no known open state or one where the PC was off. An hour of a
//    slot that the policies will close counts as 0 sign offs with no history needed. Sign offs are not visitors.
// Hard rules for both: no automatic archive run due inside the slot or in the hour before it, and the slot ends
// before the disk forecast's soonest full date. An input that could not be read never passes as "no conflict": it
// is named in checks.
const policies = require('../serverControl/policies');
const reliability = require('../aiops/reliability');
const outlook = require('./outlook');

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const AHEAD_DAYS = 7;
const SIZES = [1, 2, 4];
const EVIDENCE_DAYS = 9;   // the snapshots are kept 8 days (snapshots.js); one more so the oldest full day is read
const TOP = 3;             // quiet slots listed
const MIN_DAYS = outlook.MIN_VISITOR_DAYS;

// rows -> evidence per Singapore hour of the day: for every full past hour with a known open state, watched for
// at least 45 minutes and nothing down, the sign offs in it. Answers 24 lists of counts.
function evidenceByHour({ times, rounds, snaps, now }) {
    const byHour = Array.from({ length: 24 }, () => []);
    if (!Array.isArray(snaps)) return byHour;
    const sorted = (Array.isArray(rounds) ? rounds : []).filter((r) => Number.isFinite(r.t)).sort((a, b) => a.t - b.t);
    const segments = reliability.timeline(reliability.withOpen(sorted, snaps));
    const counts = new Map();
    for (const t of times || []) {
        const ms = t instanceof Date ? t.getTime() : Date.parse(t);
        if (!Number.isFinite(ms)) continue;
        const key = Math.floor(ms / HOUR_MS);
        counts.set(key, (counts.get(key) || 0) + 1);
    }
    const last = Math.floor(now / HOUR_MS) * HOUR_MS; // the hour now is not over yet
    let first = 0;
    for (let from = last - EVIDENCE_DAYS * DAY_MS; from < last; from += HOUR_MS) {
        const to = from + HOUR_MS;
        let open = 0;
        let other = 0;
        let down = 0;
        while (first < segments.length && segments[first].to <= from) first++;
        for (let i = first; i < segments.length && segments[i].from < to; i++) {
            const s = segments[i];
            const part = Math.min(s.to, to) - Math.max(s.from, from);
            if (part <= 0) continue;
            if (s.down) down += part;
            if (s.open === true) open += part;
            else other += part;
        }
        if (down === 0 && other === 0 && open >= outlook.WATCHED_MIN_MS) byHour[outlook.sgHour(from)].push(counts.get(from / HOUR_MS) || 0);
    }
    return byHour;
}

const pad = (n) => String(n).padStart(2, '0');
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;

// the fields of a one date Stop policy over the slot, in this machine's time as the policies read them (an end at
// or before the start means the next day, policies.windowOn)
function stopFields(start, end) {
    return {
        schedule_name: 'Maintenance window',
        action: 'stop',
        schedule_type: 'specific_date',
        specific_date: policies.localYmd(start),
        start_time: hhmm(start),
        end_time: hhmm(end)
    };
}

// the slot as shown: ISO times plus the date and times in this machine's time
function slotOut(start, end) {
    const s = new Date(start);
    const e = new Date(end);
    return { start: s.toISOString(), end: e.toISOString(), date: policies.localYmd(s), from: hhmm(s), to: hhmm(e) };
}

// archiveRuns: Date[] of the next automatic runs, null when they could not be read; archiveOn: automatic archive is
// switched on. disk: the disk forecast (predict.diskOutlook) or null. list: the policies in force, or null when they do not
// set the opening hours (openState.policiesInForce). evidence: evidenceByHour, or null when the open state could not
// be read. tickMs: how late after its time a due run can start (the archive scheduler's tick).
function recommend({ now, hours, list, evidence, archiveRuns, archiveOn = true, disk, tickMs = 0 }) {
    const size = SIZES.includes(Number(hours)) ? Number(hours) : 2;
    const next = new Date(now);
    next.setMinutes(0, 0, 0); // whole hours on this machine's clock, as the policies are written
    const firstStart = next.getTime() + HOUR_MS;
    const lastStart = firstStart + AHEAD_DAYS * DAY_MS - size * HOUR_MS;
    const checks = {
        archive: archiveRuns === null || archiveRuns === undefined ? 'unknown' : archiveOn ? 'checked' : 'off',
        disk: !disk ? 'unknown' : disk.state === 'learning' ? 'learning' : 'checked',
        openState: evidence ? 'checked' : 'unknown',
        policies: list ? 'in-force' : 'not-set'
    };
    let fullAt = null;
    if (disk && Number.isFinite(disk.days)) fullAt = now + (Number.isFinite(disk.daysLow) ? disk.daysLow : disk.days) * DAY_MS;
    const runs = (archiveRuns || []).map((r) => new Date(r).getTime()).filter(Number.isFinite);
    const archiveClash = (from, to) => runs.some((r) => r < to && r + tickMs >= from - HOUR_MS);
    const pieces = list ? policies.timeline(list, new Date(firstStart), new Date(lastStart + size * HOUR_MS)) : [];
    const openIn = (from, to) => (list ? pieces.filter((p) => p.on).reduce((s, p) => s + Math.max(0, Math.min(p.end.getTime(), to) - Math.max(p.start.getTime(), from)), 0) : to - from);
    const closer = (at) => {
        const p = pieces.find((x) => x.start.getTime() <= at && at < x.end.getTime());
        return p && p.policy ? p.policy.schedule_name : null;
    };

    let closed = null;
    const quiet = [];
    const blocked = { archive: 0, disk: 0 };
    let notEnough = 0;
    let fewest = Infinity; // the fewest days of history any needed hour had, over the slots left unranked
    for (let start = firstStart; start <= lastStart; start += HOUR_MS) {
        const end = start + size * HOUR_MS;
        if (fullAt !== null && end > fullAt) { blocked.disk++; continue; }
        if (archiveClash(start, end)) { blocked.archive++; continue; }
        const perHour = [];
        for (let h = start; h < end; h += HOUR_MS) perHour.push({ hour: outlook.sgHour(h), open: openIn(h, h + HOUR_MS) > 0 });
        if (list && perHour.every((p) => !p.open)) {
            if (!closed) closed = { ...slotOut(start, end), closedBy: closer(start) };
            continue;
        }
        if (!evidence) continue;
        let score = 0;
        let short = Infinity;
        const detail = perHour.map((p) => {
            if (!p.open) return { hour: p.hour, closed: true, usual: 0, days: null };
            const days = evidence[p.hour].length;
            short = Math.min(short, days);
            const usual = days ? outlook.median(evidence[p.hour]) : null;
            score += usual || 0;
            return { hour: p.hour, closed: false, usual, days };
        });
        if (short < MIN_DAYS) {
            notEnough++;
            fewest = Math.min(fewest, short);
            continue;
        }
        quiet.push({ ...slotOut(start, end), score, hours: detail, fill: list ? stopFields(new Date(start), new Date(end)) : null });
    }
    quiet.sort((a, b) => a.score - b.score || Date.parse(a.start) - Date.parse(b.start));
    return {
        hours: size,
        sizes: SIZES,
        from: new Date(firstStart).toISOString(),
        to: new Date(lastStart + size * HOUR_MS).toISOString(),
        closed,
        quiet: quiet.slice(0, TOP),
        notEnough: { slots: notEnough, needDays: MIN_DAYS, fewestDays: Number.isFinite(fewest) ? fewest : null },
        blocked,
        fullAt: fullAt === null ? null : new Date(fullAt).toISOString(),
        checks
    };
}

const FEEDBACK_SQL = `SELECT created_at FROM feedback WHERE created_at >= ? - INTERVAL ${EVIDENCE_DAYS} DAY AND created_at <= ?`;
const WATCH_SQL = `SELECT checked_at AS at, check_key, status FROM health_check_results
    WHERE check_key IN ('database', 'kiosk') AND checked_at >= ? - INTERVAL ${EVIDENCE_DAYS} DAY - INTERVAL 1 HOUR AND checked_at <= ?`;
const SNAP_SQL = `SELECT taken_at AS at, meant_open FROM maintenance_snapshots WHERE taken_at >= ? - INTERVAL ${EVIDENCE_DAYS} DAY - INTERVAL 1 HOUR AND taken_at <= ?`;

const query = async (sql, params) => (await require('../../core/db').sidePool('outlook', 1).promise().query(sql, params))[0];

// the three reads from the database. A snapshots table that is not there yet (migration 018) gives snaps null, so
// no hour has a known open state; any other failure fails the whole read
async function loadRows({ run = query, now = Date.now() } = {}) {
    const at = new Date(now);
    const [feedback, watch, snaps] = await Promise.all([
        run(FEEDBACK_SQL, [at, at]),
        run(WATCH_SQL, [at, at]),
        run(SNAP_SQL, [at, at]).catch((error) => {
            if (reliability.notMigrated(error)) return null;
            throw error;
        })
    ]);
    return { at: now, times: feedback.map((r) => r.created_at), rounds: reliability.roundsOf(watch), snaps };
}

// the rows are read again at most every 10 minutes (outlook.outlooker); the answer itself is worked out on every
// request, so a policy saved a moment ago and the time now are always used
const rows = outlook.outlooker({ read: loadRows });

module.exports = { recommend, evidenceByHour, stopFields, loadRows, rows, SIZES, AHEAD_DAYS, EVIDENCE_DAYS, MIN_DAYS };
// <Jun Kai end>
