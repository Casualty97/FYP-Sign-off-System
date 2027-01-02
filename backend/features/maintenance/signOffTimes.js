// Owner: Role 3, Jun Kai.
// <Jun Kai start>
// Where the sign offs spent their time while an incident was open (file.impact.timing in the incident file). A fixed
// table, not a guess: each sign off records how long it waited in the one at a time queue (line_ms), at the save gate
// that an archive delete closes (gate_ms), in the save itself, database and pledge check together (save_ms), and in
// sending the answer back (reply_ms). The middle time of each step in the stretch is compared with the usual time of
// the 30 days before it, with the same rule the journey sheet uses (usualTimes.js, maintenanceTwinPlan.js usual()).
// Each possible cause then gets one verdict: supported, weakened, not widespread (a usual step with one or more very
// long waits), ruled out (only for the sign offs that were timed, and never while others ended in that step), or not checked. Nothing here starts a probe: it reads what was already recorded, and while the database is slow or
// down at its last check it reads nothing new at all.
const usual = require('../trace/usualTimes');
const { tally, each } = require('../trace/visitors');

const MIN_TIMED = 3;                 // fewer timed sign offs than this in the stretch: a step is not judged
const CACHE_MS = 10 * 60 * 1000;     // the usual times before a stretch do not change, so one read is kept this long
const CACHE_MAX = 20;
const CAUSES = ['gate', 'queue', 'save', 'reply', 'hidden'];
const TAIL_CHANCE = 0.05;            // more sign offs over the usual 9 in 10 time than 1 usual stretch in 20 would have
// A chosen size, not one worked out from data: a single wait at least this many times the usual 9 in 10 time (and at
// least the step's floor over the usual middle time) is called very long, even when the count over is within chance.
const LONG_WAIT_TIMES = 3;
// The same trouble earlier in the 30 days puts its own times into the usual 9 in 10 time, and then hides under it. A middle
// time of so many times the usual middle one is slow, whatever 9 in 10 took. Another chosen size: 3 would call a kiosk slow
// too often on which 4 in 10 sign offs always take that long.
const MUCH_SLOWER = 5;

const all = (sql, params) => new Promise((resolve, reject) => require('../../core/db').all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows || []))));
// archive runs that overlap the stretch; a run with no end counts only while its state says it is still going
const ARCHIVES_SQL = `SELECT UNIX_TIMESTAMP(started_at) * 1000 AS s, UNIX_TIMESTAMP(finished_at) * 1000 AS f, status, delete_records FROM visitor_archives
    WHERE started_at <= ? AND started_at >= ? AND (finished_at >= ? OR (finished_at IS NULL AND status IN ('running', 'deleting', 'cleaning')))
    ORDER BY started_at LIMIT 20`;
const readArchives = (from, to) => all(ARCHIVES_SQL, [new Date(to), new Date(from - 24 * 3600 * 1000), new Date(from)]);

const kept = new Map();
async function usualBefore(fromMs, readUsual, now) {
    const key = new Date(fromMs).toISOString();
    const hit = kept.get(key);
    if (hit && now >= hit.at && now - hit.at < CACHE_MS) return hit.answer; // not when the clock was set back
    const answer = await readUsual(key);
    kept.set(key, { at: now, answer });
    while (kept.size > CACHE_MAX) kept.delete(kept.keys().next().value);
    return answer;
}
const forget = () => kept.clear();

// The middle time of one step for the sign offs in the stretch (the same nearest rank median as the usual times)
function middleOf(rows, key) {
    const times = rows.map((r) => usual.wholeMs(usual.STEPS[key].take(r))).filter((ms) => ms !== null).sort((a, b) => a - b);
    return { n: times.length, median: times.length ? usual.percentile(times, 0.5) : null, times };
}

// one step against its usual time: 'none' (too few timed here), 'few' (the usual time is not known yet), 'slow' or
// 'usual'. Slow is the journey sheet's rule: above the usual 9 in 10 time and at least the step's floor over the usual. For
// a whole stretch also MUCH_SLOWER times the usual middle time.
function judge(here, step, min = usual.MIN_TIMES) {
    if (!here || here.n < MIN_TIMED) return { state: 'none', n: here ? here.n : 0 };
    const known = step && step.n >= min && Number.isFinite(step.median) && Number.isFinite(step.p90);
    if (!known) return { state: 'few', n: here.n, usualN: step ? step.n : 0 };
    const floor = Number.isFinite(step.floor) ? step.floor : 0, long = (ms) => ms - step.median >= floor;
    const out = { state: (here.median > step.p90 || here.median >= MUCH_SLOWER * step.median) && long(here.median) ? 'slow' : 'usual', n: here.n, ms: here.median, median: step.median, p90: step.p90 };
    // a usual middle time can hide a slow tail: count the sign offs over the usual 9 in 10 time, and the very long ones. At
    // least one must be the step's floor over the usual: 3 ms in a queue that takes 2 is no slow tail
    if (out.state === 'usual' && Array.isArray(here.times)) {
        out.over = here.times.filter((ms) => ms > step.p90).length;
        out.tail = here.times.some((ms) => ms > step.p90 && long(ms)) && overChance(out.over, here.n) < TAIL_CHANCE;
        out.longest = here.times.length ? Math.max(...here.times) : null;
        out.far = here.times.filter((ms) => ms >= LONG_WAIT_TIMES * step.p90 && long(ms)).length;
    }
    return out;
}

// The chance that at least `over` of n usual sign offs take longer than the usual 9 in 10 time (at most 1 in 10 each,
// so this is the binomial tail with p = 0.1). Worked out in logs so a long stretch does not round to zero.
function overChance(over, n) {
    let log = n * Math.log(0.9);
    let sum = over === 0 ? Math.exp(log) : 0;
    for (let k = 1; k <= n; k += 1) {
        log += Math.log((n - k + 1) / k) + Math.log(1 / 9);
        if (k >= over) sum += Math.exp(log);
    }
    return Math.min(1, sum);
}

// The sign offs that were not seen to finish a step. They are not among its times, so a usual middle time of the others
// says nothing about them. One that was not saved ended in the first step without a time, or else in the save. A saved
// one without a success answer has no answer time. One over the daily limit got its answer, so it ended nowhere
function endedIn(rows) {
    const out = { line: 0, gate: 0, save: 0, reply: 0 };
    for (const r of rows) {
        if (r.outcome === 'saved' || r.outcome === 'daily_limit') continue;
        out[usual.saved(r) ? 'reply' : usual.wholeMs(r.line_ms) === null ? 'line' : usual.wholeMs(r.gate_ms) === null ? 'gate' : 'save'] += 1;
    }
    return out;
}

const signOffs = (n) => (n === 1 ? '1 timed sign off' : n + ' timed sign offs');
const took = (j) => 'took a middle time of ' + j.ms + ' ms, usually ' + j.median + ' ms (9 in 10 took ' + j.p90 + ' ms or less)';
const notJudged = (j) => (j.state === 'none'
    ? 'Only ' + signOffs(j.n) + ' in this stretch, and at least ' + MIN_TIMED + ' are needed to judge this step.'
    : 'The usual time is not known yet: ' + (j.usualN || 0) + ' earlier sign offs were timed in the 30 days before, and ' + usual.MIN_TIMES + ' are needed.');
// A step whose middle time was usual, with three outcomes. More of its sign offs over the usual 9 in 10 time than
// chance would give: only weakened, because some sign offs may still have been held there. A count over that chance
// gives, but one or more very long waits (LONG_WAIT_TIMES): not widespread, because no widespread delay is shown, yet
// those sign offs may still have been held there. Otherwise ruled out for the sign offs that were timed.
function usualStep(add, cause, claim, name, j) {
    const longest = j.over && Number.isFinite(j.longest) ? ' The longest took ' + j.longest + ' ms.' : '';
    if (j.tail) {
        add(cause, claim, 'weakened', name + ' ' + took(j) + ', for the ' + signOffs(j.n) + ' in this stretch, but ' + j.over + ' of them took longer than the usual 9 in 10 time. Fewer than 1 usual stretch in 20 has that many, so some sign offs may still have been held here.' + longest);
    } else if (j.far) {
        const who = j.far === 1 ? 'one sign off took ' + j.longest + ' ms' : j.far + ' sign offs took up to ' + j.longest + ' ms';
        add(cause, claim, 'not-widespread', name + ' ' + took(j) + ', for the ' + signOffs(j.n) + ' in this stretch, so no widespread delay was shown here. But ' + who + ', at least ' + LONG_WAIT_TIMES + ' times the usual 9 in 10 time, so this cause may still explain ' + (j.far === 1 ? 'that sign off' : 'those sign offs') + '.');
    } else {
        const over = j.over ? ' ' + j.over + ' of them took longer than the usual 9 in 10 time, which is within what usual stretches give.' : '';
        add(cause, claim, 'ruled-out', name + ' ' + took(j) + ', for the ' + signOffs(j.n) + ' in this stretch.' + over + longest);
    }
}
// what the archive runs show for a gate whose middle time was usual but whose slow sign offs still need explaining
function archiveNote(archives) {
    if (archives === null) return ' The archive runs could not be read, so it is not known whether one was deleting then.';
    const run = archives.find(deletes);
    if (run) return ' An archive run that deletes records was going from ' + clock(run.s) + (Number.isFinite(run.f) ? ' to ' + clock(run.f) : ' and had not finished') + ', which fits sign offs held at the gate. The run does not record when its delete step started.';
    return archives.length ? ' The archive run going then was set to keep the records, so it had no delete step.' : ' No archive run was recorded in this stretch.';
}
const deletes = (run) => Number(run.delete_records) !== 0;
const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Singapore' });

// The fixed table. steps: the judged steps; archives: the overlapping runs or null when they could not be read;
// health: the database health rows in the stretch; rows: the sign offs in the stretch.
function table({ steps, archives, health, rows }) {
    const out = [];
    const add = (cause, claim, verdict, because) => out.push({ cause, claim, verdict, because });
    const { gate, line, save, reply } = steps;
    const ended = endedIn(rows);

    const archiveClaim = 'An archive delete held the saves at the save gate';
    if (gate.state === 'none' || gate.state === 'few') add('gate', archiveClaim, 'not-checked', notJudged(gate));
    else if (gate.state === 'usual') {
        usualStep(add, 'gate', archiveClaim, 'The save gate', gate);
        if (gate.tail || gate.far) out[out.length - 1].because += archiveNote(archives);
    } else if (archives === null) add('gate', archiveClaim, 'not-checked', 'The save gate ' + took(gate) + ', but the archive runs could not be read, so it is not known whether one was deleting.');
    else if (archives.some(deletes)) {
        // a run keeps no time for the start of its delete step, so only the run itself is known to overlap the stretch
        const run = archives.find(deletes);
        add('gate', archiveClaim, 'supported', 'The save gate ' + took(gate) + ', and an archive run that deletes records was going from ' + clock(run.s) + (Number.isFinite(run.f) ? ' to ' + clock(run.f) : ' and had not finished') + '. The run does not record when its delete step started, so this shows the run overlapped the stretch, not that its delete step did.');
    } else if (archives.length) {
        add('gate', archiveClaim, 'weakened', 'The save gate ' + took(gate) + ', but the archive run going then was set to keep the records, so it had no delete step. The gate also writes its own row, so a slow database makes the gate slow too.');
    } else {
        add('gate', archiveClaim, 'weakened', 'The save gate ' + took(gate) + ', but no archive run was recorded in this stretch. The gate also writes its own row, so a slow database makes the gate slow too.');
    }

    const queueClaim = 'Saves waited in the one at a time queue';
    if (line.state === 'none' || line.state === 'few') add('queue', queueClaim, 'not-checked', notJudged(line));
    else if (line.state === 'usual') usualStep(add, 'queue', queueClaim, 'The queue', line);
    else {
        const behind = rows.filter((r) => Number(r.waited_behind) > 0).length;
        const waited = behind + ' of ' + rows.length + ' sign offs waited behind another save.';
        if (save.state === 'slow') add('queue', queueClaim, 'weakened', 'The queue ' + took(line) + ', but each save was slow too, and the queue grows when the saves are slow. ' + waited);
        else if (save.state === 'usual') add('queue', queueClaim, 'supported', 'The queue ' + took(line) + ' while the saves themselves took their usual middle time. ' + waited);
        else add('queue', queueClaim, 'supported', 'The queue ' + took(line) + '. The save time could not be judged, so it is not known whether slow saves made the queue grow. ' + waited);
    }

    const saveClaim = 'The database or the pledge check made each save slow';
    if (save.state === 'none' || save.state === 'few') add('save', saveClaim, 'not-checked', notJudged(save));
    else if (save.state === 'usual') usualStep(add, 'save', saveClaim, 'The save', save);
    else {
        // health rows in the playback shape (playback.js load: key, t, status)
        const db = health.filter((h) => h.key === 'database');
        const bad = db.filter((h) => h.status === 'warn' || h.status === 'down').length;
        const side = !db.length ? 'No database health check ran in this stretch.'
            : bad ? 'The database health check was slow or down ' + bad + ' of ' + db.length + ' times in this stretch.'
                : 'The database health check answered quickly all ' + db.length + ' times in this stretch.';
        add('save', saveClaim, 'supported', 'The save ' + took(save) + '. The save time holds the database and the pledge check together, so the timing cannot tell them apart. ' + side);
    }

    const replyClaim = 'Sending the answer back to the tablet was slow';
    if (reply.state === 'none' || reply.state === 'few') add('reply', replyClaim, 'not-checked', notJudged(reply));
    else if (reply.state === 'slow') add('reply', replyClaim, 'supported', 'Sending the answer ' + took(reply) + '.');
    else usualStep(add, 'reply', replyClaim, 'Sending the answer', reply);

    // a step is not ruled out, and no widespread delay is denied, while other sign offs ended in it
    for (const [cause, key] of [['gate', 'gate'], ['queue', 'line'], ['save', 'save'], ['reply', 'reply']]) {
        const n = ended[key], row = out.find((c) => c.cause === cause);
        if (!n) continue;
        if (row.verdict === 'ruled-out' || row.verdict === 'not-widespread') row.verdict = 'not-checked';
        row.because += ' ' + n + (n === 1 ? ' more sign off was' : ' more sign offs were') + (key === 'reply'
            ? ' saved without a normal answer (an error, or the visitor\'s screen had left), so this step is not ruled out for '
            : ' not seen to get through this step (an error, or the visitor\'s screen left first), so it is not ruled out for ') + (n === 1 ? 'it.' : 'them.');
    }

    add('hidden', 'Database connections all in use, lock waits or long open transactions', 'not-checked',
        'The kiosk has no reading of these, so they were not checked. Nothing here rules them out.');
    return out;
}

// incident: the incidents row; receipt: its impact receipt (impact.js); data: the playback read it came from; win: the
// stretch. Gives null when the sign offs of the stretch are not known, or when nothing was slow and the incident is
// not a slow database (then there is nothing to explain).
async function forStretch(incident, receipt, data, win, {
    now = Date.now(), dbCheck = () => require('./investigation').databaseNow(now), readUsual = (at) => usual.usualTimes(at), archivesIn = readArchives
} = {}) {
    if (!receipt || receipt.visitors !== 'ok' || !data || !Array.isArray(data.journeys)) return null;
    const dbSlow = Boolean(incident && incident.detector === 'services' && incident.kind === 'slow' && incident.subject === 'database');
    const rows = data.journeys.filter((r) => r.t >= win.from && r.t <= win.to);
    const here = {};
    for (const key of ['line', 'gate', 'save', 'reply']) here[key] = middleOf(rows, key);
    const base = { signOffs: rows.length, each: each(tally(rows)), cut: Boolean(receipt.journeysCut), from: receipt.from, to: receipt.to };
    if (!rows.length || Object.values(here).every((h) => h.n < MIN_TIMED)) {
        if (!dbSlow) return null;
        return { ...base, state: 'too-few', min: MIN_TIMED };
    }
    let check = null;
    try { check = dbCheck(); } catch { check = null; }
    if (check && (check.status === 'warn' || check.status === 'down')) {
        return { ...base, state: 'skipped', reason: check.status === 'down' ? 'database-down' : 'database-slow', at: check.at, ms: check.latencyMs };
    }
    let past;
    try { past = await usualBefore(win.from, readUsual, now); } catch (error) {
        console.error('[maintenance] usual sign off times failed:', error.message);
        return { ...base, state: 'failed' };
    }
    const steps = {};
    for (const key of ['line', 'gate', 'save', 'reply']) steps[key] = judge(here[key], past && past.steps ? past.steps[key] : null);
    const anySlow = Object.values(steps).some((s) => s.state === 'slow');
    // a usual middle time with a slow tail or a very long wait still needs explaining, whatever the incident
    const anyTail = Object.values(steps).some((s) => s.tail || s.far > 0);
    if (!anySlow && !anyTail && !dbSlow) return null;
    let archives = [];
    if (steps.gate.state === 'slow' || steps.gate.tail || steps.gate.far > 0) {
        try { archives = await archivesIn(win.from, win.to); } catch { archives = null; }
    }
    const health = Array.isArray(data.health) ? data.health.filter((h) => h.t >= win.from && h.t <= win.to) : [];
    let causes = table({ steps, archives, health, rows });
    // the read stopped at its row limit, some sign offs are not in the records, or rows that waited for the database can be
    // lost, so not all of them were timed: a usual time of the others rules nothing out
    const untimed = base.cut ? ' The read stopped at its row limit, so the later sign offs were not timed.'
        : receipt.notRecorded || (receipt.both && receipt.both.alone) ? ' Some sign offs are not in the records, so they were not timed.'
            : receipt.both === null || (receipt.both && receipt.both.cut) ? ' Not all saved feedback of this time could be read, so some sign offs may be missing here, and those were not timed.'
            : receipt.databaseDown ? ' The database was down in this time, so some sign offs may be missing here, and those were not timed.' : '';
    const unseen = { 'ruled-out': 'not-checked', 'not-widespread': 'not-widespread' };
    if (untimed) causes = causes.map((c) => (unseen[c.verdict] ? { ...c, verdict: unseen[c.verdict], because: c.because + untimed } : c));
    return { ...base, state: 'judged', anySlow, anyTail, causes };
}

module.exports = { forStretch, table, judge, endedIn, middleOf, overChance, forget, CAUSES, MIN_TIMED, LONG_WAIT_TIMES };
// <Jun Kai end>
