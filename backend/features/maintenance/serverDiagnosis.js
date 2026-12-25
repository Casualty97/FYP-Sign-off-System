// Owner: Role 3, Jun Kai.
// What the readings from inside the two kiosk servers (aiops/serverReadings.js) say about one incident. Each possible
// cause that a server's own state can show gets what was seen for it, what was seen against it, and what is not known
// (missing readings, a restart). Only the causes that fit the incident's kind are checked: an offline tablet or the mail
// account says nothing about a server's CPU. Pure, unit-tested in tests/unit/serverDiagnosis.test.js.
// The limits below are chosen sizes, not values worked out from data.
// <Jun Kai start>
const { isTest } = require('../aiops/fixes');
const { latestStart } = require('../aiops/episodes');
const runs = require('../aiops/fixRuns');

// goes up by one whenever a rule or a limit below changes what a verdict means, so a diagnosis saved on disk
// (incidentEvidence.js) says which rules made it. Version 1 is the rules of this file as they are now, with these
// three among them: a reading saved twice with different figures is used by neither copy, a clock change that reaches
// past the range the readings were read over (readRangeOf()) leaves an "unread" hole, and pastEdges() looks again at
// both ends of the window. No diagnosis was saved under the rules before those three.
// Version 2: a block explains a slow database only when it fits the time of a slow check of this incident, and a start
// that the incident's own fix made is told as that
const RULES_VERSION = 2;

const BEFORE_MS = 10 * 60 * 1000;
const AFTER_MS = 2 * 60 * 1000;
const EVERY_MS = 30 * 1000;   // a server adds a reading every 30 s
const GAP_MS = 75 * 1000;     // a reading whose span covers the window's end can be saved this long after it; readRangeOf() reads that far and SLACK_MS more
const SLACK_MS = 5 * 1000;    // how far a reading's own span may miss the one before it before that counts as a hole
const EDGE_MS = 50;           // rounding and the two clocks being read a moment apart: all a first reading may start late by
const ON_TIME_MS = 500;       // a reading that ran this much later than its 30 s step was held up by something
const LATE_MS = 50;           // a timer reads a little later than the block it timed (a 300 ms block read 333 ms)
const PAIR_MS = 15 * 1000;    // half of that step: an admin and a kiosk reading this close are of about the same moment
const BLOCKED_MS = 1000;      // a timer that ran a whole second late: the server could not answer anything for that long
// a block that starts less than one 20 ms delay sample before a reading is due can reach the delay figure only after that
// reading has cleared it, so the reading itself just comes late by nearly the whole block. 100 ms is kept for rounding
const HELD_MS = BLOCKED_MS - 100;
// the delay figure can read a block up to 40 ms short (a 20 ms sample step, 40 ms for the checks run after it is cleared,
// see aiops/serverReadings.js), 50 ms with rounding: a longest delay this close under BLOCKED_MS cannot rule a block out
const READ_SHORT_MS = 50;
const ROUND_MS = 20 * 1000;   // a health round is saved when its slowest check is done (the mail login may take 15 s), so the database check ran up to this long before
const CHECK_LIMIT_MS = 5000;  // the database check gives up after this long (checkDatabase in health/checks.js)
const CORE_FULL = 90;         // CPU time over a reading, all the process's threads together, as a % of one core's worth
const HEAP_NEAR = 0.9;        // 90% of the memory limit Node gave the server: close to running out
const SHARE_FOR = 0.25;       // the two servers together held a quarter or more of the PC's memory or CPU
const SHARE_AGAINST = 0.1;    // the two servers together held less than a tenth of it
const NAMES = { admin: 'admin server', kiosk: 'kiosk server' };
const SERVERS = Object.keys(NAMES);
const HARDWARE = ['spike', 'drift', 'timeOfDay'];

const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Singapore' });
// a number, or text of one; true, false and empty text are not numbers
const num = (v) => ((typeof v === 'number' || (typeof v === 'string' && v.trim() !== '')) && Number.isFinite(Number(v)) ? Number(v) : null);
// a share said as "at least" is rounded down and one said as "at most" rounded up, so neither says more than it shows
const pctDown = (x) => `${Math.floor(x * 100 + 1e-9)}%`;
const pctUp = (x) => `${Math.ceil(x * 100 - 1e-9)}%`;
const pctAbout = (x) => `${Math.round(x * 100)}%`;
const sum = (list) => list.reduce((a, b) => a + b, 0);
const timeOf = (v) => (v ? new Date(v).getTime() : NaN); // a database row gives a Date, a test gives text
const seconds = (ms) => (ms >= 10000 ? `${Math.round(ms / 1000)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);
// how long a reading measured, from a clock that never jumps; null for readings saved before spanMs was kept
// a span longer than the process's own timer reaches back to before the process existed, so it cannot be true (both are
// rounded to the ms from one timer, and a span starts after the process did, so a true span is never longer)
const spanOf = (l) => { const [s, m] = [num(l && l.spanMs), num(l && l.mono)]; return s !== null && s > 0 && (m === null || s <= m) ? s : null; };
// a line with both figures whose span still cannot be used: its other figures cannot be trusted either
const badSpan = (l) => num(l.spanMs) !== null && num(l.mono) !== null && spanOf(l) === null;
// a line saved before readings kept their span and timer, or one whose span cannot be used
const isOld = (l) => spanOf(l) === null || num(l.mono) === null;
// when a process started, on the readings' own clock: a reading's time less its timer. The saved start time was read
// from the PC's clock when the process started, so a change of that clock since then moves the readings and not it
const timerStart = (l) => (num(l.mono) === null ? Date.parse(l.started) : Date.parse(l.at) - num(l.mono));
// the saved start time is rounded to the second; further apart than that, the clock changed and the start is not known
const startAgrees = (l) => Math.abs(Date.parse(l.started) - timerStart(l)) <= 1000;
const upTo = (l) => `in the ${spanOf(l) ? seconds(spanOf(l)) : 'reading'} up to ${clock(Date.parse(l.at))}`;
// whether a figure of reading l lies inside the window { fromMs, toMs } for certain. Memory is read at the moment the
// reading was saved (point); a delay, CPU use or a wait can come from any moment of the time the reading covers
function inside(l, win, point = false) {
    const at = Date.parse(l.at);
    // the PC's clock changed between readings: both servers read that one clock, so every reading's time can be off by
    // up to that change. An older line covers the time since the one before, which may be up to 35 s
    const shift = win.shift || 0;
    if (at > win.toMs - shift) return false;
    return (point ? at : at - (spanOf(l) || EVERY_MS + SLACK_MS)) >= win.fromMs - EDGE_MS + shift;
}
// a process: its pid and the time it started, compared as a time, so the same start written another way is one process
const procOf = (l) => { const t = Date.parse(l.started); return `${l.pid}|${Number.isFinite(t) ? t : l.started}`; };
// a reading's figures in one fixed form, so that a copy holding the same figures written another way compares equal: the
// names in order at every level, an empty figure the same as one left out, and the pools watched in order (only which
// pools they are is ever read). An empty count inside queued or limits stays, because it reads as a count that could not
// be read and not as a pool that is not there. Nothing else is evened out, such as a number saved as text or a figure
// only one copy has: a figure this code does not know may matter, and a dispute can only take a claim away
const inOrder = (v) => (Array.isArray(v) ? v.map(inOrder)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, inOrder(v[k])])) : v);
const figuresOf = (l) => {
    const own = Object.fromEntries(Object.entries(l).filter(([k, v]) => v !== null && v !== undefined && !['at', 'mono', 'started'].includes(k)));
    if (Array.isArray(own.watched)) own.watched = [...own.watched].sort();
    return JSON.stringify(inOrder(own));
};

// which group of causes fits the incident; null when the servers' own state cannot explain this kind
function groupOf(incident) {
    const detector = String(incident && incident.detector || '');
    const subject = String(incident && incident.subject || '');
    if (HARDWARE.includes(detector) && subject === 'memory') return 'memory';
    if (HARDWARE.includes(detector) && subject === 'cpu') return 'cpu';
    if (detector === 'services' && ['database', 'kiosk', 'admin'].includes(subject)) return 'requests';
    if (detector === 'path' && subject === 'wall') return null;
    if (detector === 'path' || detector === 'logs') return 'requests';
    return null;
}

// where one server's readings are missing inside the window, and where its process changed (a restart). A reading covers
// the spanMs before it, so a reading that was taken but never saved leaves a hole between its neighbours' spans. Inside
// one process the never-jumping clock (mono) must agree with the PC's clock, or the readings cannot be placed in time.
// The last line may lie after toMs when its span reaches into the window, so any time after the last reading is a hole.
// nowMs: a window's end whose next reading is not due yet is 'pending', not missing. Older lines (no spanMs or mono) were
// taken every 30 s and each covers the time since the one before, so a step longer than 35 s means one was not saved;
// even then they cannot place their own start exactly, so a window with any of them is never whole ('old').
// Each hole is [from, to, kind]: kind true for a restart, 'clock', 'pending', 'unsaved' (readings taken inside one
// process that are not in the file), 'old' (with how many such lines), 'bad' (lines whose span is not above zero or longer
// than their process had run, with how many), or none when the cause is not known.
// drift: the most the PC's clock moved against the timer through the disagreements under SLACK_MS; shift: the same
// through all of them, so the most any reading's time can be off. ends: whether the readings reach the window's start
// and its end on the clock, for pastEdges().
function coverOf(lines, fromMs, toMs, nowMs = Infinity) {
    const missing = [];
    const restarts = [];
    if (!lines.length) return { missing: [[fromMs, toMs]], restarts, whole: true, drift: 0 };
    let drift = 0;
    let shift = 0;
    // how far the PC's clock moved against the timer, as a running total with signs (so the timers' rounding to the ms
    // does not pile up) and the lowest and highest it reached: their distance is the most two readings' times can be off
    // from each other. Once over every disagreement, once over the small ones alone
    let [off, lo, hi, small, sLo, sHi] = [0, 0, 0, 0, 0, 0];
    const times = lines.map((l) => Date.parse(l.at));
    const firstStart = Date.parse(lines[0].started);
    // a first reading with figures that cannot be true shows nothing about when its process started, so the first usable
    // reading of that process is used instead; with none, whether it started inside the window is not known
    const ref = lines.find((l) => procOf(l) === procOf(lines[0]) && !badSpan(l));
    // the start time is rounded to the nearest second, so it may have been up to 500 ms earlier; a process whose first
    // reading's own time begins before the window ran before it
    const startedInside = Boolean(ref) && firstStart - 500 >= fromMs && startAgrees(ref) && firstStart <= times[0] && (isOld(lines[0]) || times[0] - spanOf(lines[0]) >= fromMs);
    if (startedInside) restarts.push({ at: firstStart, pid: lines[0].pid });
    const firstFrom = times[0] - (isOld(lines[0]) ? EVERY_MS : spanOf(lines[0]));
    // a restart always leaves a hole, however quick: the old process's last moments before it stopped were never read
    const open = startedInside || firstFrom - fromMs > (isOld(lines[0]) ? SLACK_MS : EDGE_MS);
    if (open) missing.push([fromMs, startedInside ? times[0] : firstFrom, startedInside]);
    // a process seen again after another one's readings: two processes saved readings side by side (for example two copies
    // of a server sharing one data folder), so the readings cannot be put in order and no change of process is a restart
    const processes = new Set([procOf(lines[0])]);
    for (let i = 1; i < lines.length; i++) {
        const [prev, l] = [lines[i - 1], lines[i]];
        const changed = procOf(l) !== procOf(prev);
        if (changed && processes.has(procOf(l))) return { missing: [[fromMs, toMs, 'mixed']], restarts: [], whole: false, drift: 0, shift: 0 };
        processes.add(procOf(l));
        // a new process is a restart only when it started after the reading before (its start time is rounded to the
        // second); one already running then, whose own earlier readings were not kept, only shows the readings switched
        const st = Date.parse(l.started);
        const fresh = st >= times[i - 1] - 1000 && st <= times[i] && startAgrees(l);
        if (changed && fresh) restarts.push({ at: st, pid: l.pid });
        const [m0, m1, span] = [num(prev.mono), num(l.mono), spanOf(l)];
        // the timer only links readings of one process in an unbroken run of newer lines, so the totals start again after
        if (changed || isOld(prev) || isOld(l)) [off, lo, hi, small, sLo, sHi] = [0, 0, 0, 0, 0, 0];
        if (changed) missing.push([times[i - 1], times[i], fresh ? true : 'switched', startAgrees(l) ? st : null]);
        else if (isOld(prev) || isOld(l)) {
            if (times[i] - times[i - 1] > EVERY_MS + SLACK_MS) missing.push([times[i - 1], times[i]]);
        } else {
            const d = (times[i] - times[i - 1]) - (m1 - m0);
            [off, lo, hi] = [off + d, Math.min(lo, off + d), Math.max(hi, off + d)];
            shift = Math.max(shift, hi - lo);
            if (Math.abs(d) > SLACK_MS) missing.push([times[i - 1], times[i], 'clock']);
            else {
                // a smaller disagreement is added up too: the PC's clock may have moved that much while this process ran
                [small, sLo, sHi] = [small + d, Math.min(sLo, small + d), Math.max(sHi, small + d)];
                drift = Math.max(drift, sHi - sLo);
                // the same process ran all along and its later reading covers only its own span: the ones between were not saved
                // (the span is the timer's own step, so anything past rounding is time no reading covers)
                if (m1 - span - m0 > EDGE_MS) missing.push([times[i - 1], times[i] - span, 'unsaved']);
            }
        }
    }
    const last = times[times.length - 1];
    const short = toMs - last > (isOld(lines[lines.length - 1]) ? EVERY_MS + SLACK_MS : 0);
    if (short) missing.push(nowMs < last + EVERY_MS + SLACK_MS ? [last, toMs, 'pending'] : [last, toMs]);
    // a line with both figures whose span still cannot be used holds figures that cannot be true ('bad')
    const bad = lines.filter(badSpan).length;
    const old = lines.filter(isOld).length - bad;
    if (old) missing.push([times[0], last, 'old', old]);
    if (bad) missing.push([times[0], last, 'bad', bad]);
    // small changes of the clock, each allowed alone, can add up past SLACK_MS: then that time is not covered either
    if (drift > SLACK_MS) missing.push([times[0], last, 'clock']);
    // a first process whose rounded start time lies just before the window, while its first reading's own time begins
    // inside it, may have started inside: shown as not known, never as a restart. A start time that its timer does not
    // agree with (or that cannot be read) says nothing, so then only the timer can show that the process ran before
    const ranFrom = !ref ? Infinity : startAgrees(ref) ? Math.max(firstStart + 500, timerStart(ref) + EDGE_MS) : timerStart(ref) + EDGE_MS;
    if (!startedInside && !(ranFrom + shift <= fromMs) && (isOld(lines[0]) || firstFrom + shift >= fromMs)) {
        restarts.unshift({ at: firstStart, pid: lines[0].pid, edge: true, moved: Boolean(ref) && !startAgrees(ref), bad: !ref });
    }
    // every reading's time can be off by all the changes seen, the small ones included
    // ends: whether the readings reach the window's start and its end on the clock (pastEdges() looks again at those)
    return { missing, restarts, whole: false, drift, shift, ends: [!open, !short] };
}

// With the PC's clock off by up to `shift`, an edge of the window that the readings reach on the clock is covered for
// certain only when the readings picked that far out reach that far past it. When they do not, a reading that belongs
// to the window may never have been saved, or lies further out than the files were read, so that edge is a hole like
// any other time without a reading. lines: the server's readings picked from fromMs - shift to toMs + shift.
// read: the range the files were read over; an edge they were not read past is told by the 'unread' line instead
function pastEdges(cover, lines, { fromMs, toMs, shift }, nowMs, read) {
    const holes = [];
    if (!cover.ends || !lines.length) return holes;
    const [first, last] = [lines[0], lines[lines.length - 1]];
    const firstFrom = Date.parse(first.at) - (isOld(first) ? EVERY_MS : spanOf(first));
    const beyond = read ? [fromMs - shift < read[0], toMs + shift > read[1]] : [false, false];
    if (cover.ends[0] && !beyond[0] && firstFrom - (fromMs - shift) > (isOld(first) ? SLACK_MS : EDGE_MS)) {
        holes.push([fromMs, Math.min(toMs, firstFrom + shift)]);
    }
    const lastAt = Date.parse(last.at);
    if (cover.ends[1] && !beyond[1] && toMs + shift - lastAt > (isOld(last) ? EVERY_MS + SLACK_MS : 0)) {
        holes.push(nowMs < lastAt + EVERY_MS + SLACK_MS ? [Math.min(lastAt, toMs), toMs, 'pending'] : [Math.max(fromMs, lastAt - shift), toMs]);
    }
    return holes;
}

function unknownsOf(covers) {
    const out = [];
    for (const server of SERVERS) {
        const c = covers[server];
        if (c === null) out.push(`The ${NAMES[server]}'s readings could not be read.`);
        else if (c.whole) out.push(`No readings from the ${NAMES[server]} were kept for this time.`);
        else for (const [a, b, kind, count] of c.missing) {
            const span = clock(a) === clock(b) ? `for under a minute at ${clock(a)}` : `from ${clock(a)} to ${clock(b)}`;
            if (kind === 'pending') out.push(`The ${NAMES[server]}'s next reading, for the time after ${clock(a)}, had not come yet.`);
            else if (kind === 'switched') {
                out.push(`No readings from the ${NAMES[server]} ${span}: its readings switch there to another of its processes` +
                    `${Number.isFinite(count) ? `, one already running since ${clock(count)}` : ', whose saved start time and own timer disagree'}, so whether it restarted then is not known.`);
            }
            else if (kind === 'mixed') out.push(`The ${NAMES[server]}'s readings come from more than one of its processes saved side by side, so they cannot show what happened in order.`);
            else if (kind === 'twice') {
                out.push(`${count} of the ${NAMES[server]}'s readings ${count === 1 ? 'was' : 'were'} saved again with different figures, ` +
                    'so it is not known which copy is right; none of the copies is used, and what happened in the time they cover is not known.');
            }
            else if (kind === 'unread') {
                // names no server, so both servers' holes read the same and it is said once
                out.push(`The PC's clock moved by as much as ${seconds(count)} against the servers' own timers, so a reading saved up to ${seconds(count)} ` +
                    'before or after this time may belong to it. The readings were not read that far out, so what such a reading shows is not known.');
            }
            else if (kind === 'old') {
                out.push(`${count} of the ${NAMES[server]}'s readings kept ${count === 1 ? 'was' : 'were'} saved before readings kept the time each one measured, ` +
                    'so they cannot show for certain that no time between them was missed.');
            }
            else if (kind === 'bad') {
                out.push(`${count} of the ${NAMES[server]}'s readings kept ${count === 1 ? 'covers' : 'cover'} more time than the server had been running, ` +
                    'or none, so those figures cannot be true and the time they stand for is not known.');
            }
            else if (kind === 'clock') {
                out.push(`The PC's clock and the ${NAMES[server]}'s own timer disagree between its readings at ${clock(a)} and ${clock(b)} ` +
                    '(the clock was changed or the PC slept), so that time is not covered.');
            } else if (kind === 'unsaved') out.push(`No readings from the ${NAMES[server]} ${span}: readings were taken then, but were not saved or could not be read.`);
            else out.push(kind
                ? `No readings from the ${NAMES[server]} ${span}, when it restarted.`
                : `No readings from the ${NAMES[server]} ${span}: it was stopped, blocked, the PC was asleep, or a reading could not be saved.`);
        }
    }
    // two holes in the same minute read the same
    return [...new Set(out)];
}

const complete = (covers) => SERVERS.every((s) => covers[s] && !covers[s].whole && covers[s].missing.length === 0);

// a reading on time can still lack one of its numbers, so each cause also checks the fields it reads, per server
const FIELDS = {
    pool: ['queued', 'watched'], blocked: ['loopMaxMs'], busy: ['cpu'], restart: [],
    memoryShare: ['rssMb', 'pcMemMb'], cpuShare: ['cpu', 'cores'], heap: ['heapMb', 'heapLimitMb']
};
const FIELD_NAMES = {
    queued: 'database pool counts', watched: 'which database pools were watched', loopMaxMs: 'how late its timers ran', cpu: 'CPU use',
    rssMb: 'memory use', pcMemMb: "the PC's memory size", cores: "the PC's number of logical processors", heapMb: 'heap use', heapLimitMb: 'heap limit'
};
// memory and heap are read once per reading, so a rise between two readings would not show: never a full "not seen"
const POINT = ['memoryShare', 'heap'];
// a figure that cannot be true is read as missing: below 0, a wait count that is not a whole number, a delay longer than
// the time the reading covers (plus the timer's own lateness), more memory than the PC has, or more CPU than all its
// logical processors give (with 5% of one core for rounding)
function has(l, field) {
    if (badSpan(l)) return false;
    if (field === 'queued') {
        return Boolean(l.queued) && typeof l.queued === 'object' && !Array.isArray(l.queued)
            && Object.values(l.queued).every((n) => Number.isInteger(num(n)) && num(n) >= 0);
    }
    if (field === 'watched') return Array.isArray(l.watched);
    const v = num(l[field]);
    if (v === null || v < 0) return false;
    const cores = num(l.cores) > 0 ? num(l.cores) : null;
    if (field === 'loopMaxMs') return spanOf(l) === null || v <= spanOf(l) + LATE_MS;
    if (field === 'rssMb') return !(num(l.pcMemMb) > 0) || v <= num(l.pcMemMb);
    if (field === 'cpu') return cores === null || v <= cores * 100 + 5;
    if (field === 'cpuMs') return cores === null || spanOf(l) === null || v <= spanOf(l) * (cores + 0.05);
    if (['cores', 'pcMemMb', 'heapLimitMb'].includes(field)) return v > 0;
    return true;
}
function fieldGaps(cause, kept) {
    const out = [];
    for (const server of SERVERS) {
        const lines = kept[server];
        if (!lines.length) continue;
        for (const field of FIELDS[cause.key] || []) {
            const gone = lines.filter((l) => !has(l, field)).length;
            if (gone === lines.length) out.push(`None of the ${NAMES[server]}'s readings kept has a usable figure for ${FIELD_NAMES[field]}.`);
            else if (gone) out.push(`${gone} of the ${NAMES[server]}'s ${lines.length} readings kept have no usable figure for ${FIELD_NAMES[field]}.`);
        }
    }
    return out;
}

// "seen" needs one reading for it; "not seen" needs readings against it and none missing in the window
function verdictOf(cause, whole) {
    if (cause.for.length) return 'seen';
    if (cause.against.length) return whole && !cause.unknown.length ? 'not seen' : 'not seen in the readings kept';
    return 'not known';
}

// the readings with numbers for one field, per server, as [server, line, value]
function valuesOf(readings, field) {
    const out = [];
    for (const server of SERVERS) for (const l of readings[server] || []) {
        if (has(l, field)) out.push([server, l, num(l[field])]);
    }
    return out;
}

function highest(values) {
    return values.reduce((best, v) => (!best || v[2] > best[2] ? v : best), null);
}

function poolCause(readings, win) {
    const cause = { key: 'pool', title: 'Requests waited for a free database connection', for: [], against: [], unknown: [] };
    let edgeWaits = 0;
    let unread = 0;
    for (const server of SERVERS) {
        const waits = {};
        let edge = 0;
        let bad = 0;
        for (const l of readings[server] || []) {
            // a reading whose counts cannot be read is left out here and listed with the readings missing a figure
            if (!has(l, 'queued')) {
                if (l.queued) bad += 1;
                continue;
            }
            for (const [pool, n] of Object.entries(l.queued)) {
                if (inside(l, win)) waits[pool] = (waits[pool] || 0) + num(n);
                else edge += num(n);
            }
        }
        unread += bad;
        if (edge) {
            cause.unknown.push(`${edge} request${edge === 1 ? '' : 's'} in the ${NAMES[server]} had to wait for a database connection in a reading that ` +
                `partly covers time outside this window, so ${edge === 1 ? 'it' : 'they'} may have waited before or after it.`);
        }
        edgeWaits += edge;
        for (const [pool, n] of Object.entries(waits)) {
            if (n <= 0) continue;
            const sized = (readings[server] || []).filter((l) => l.limits && num(l.limits[pool]) !== null).slice(-1)[0];
            const limit = sized ? num(sized.limits[pool]) : null;
            const busy = limit === null ? 'every connection' : limit === 1 ? 'the only connection' : `all ${limit} connections`;
            const name = pool === 'main' ? 'main' : `"${pool}"`;
            cause.for.push(`${n} request${n === 1 ? '' : 's'} in the ${NAMES[server]} had to wait because ${busy} of its ${name} database pool ${limit === null || limit === 1 ? 'was' : 'were'} in use.`);
        }
    }
    if (!cause.for.length && !edgeWaits && !unread && SERVERS.some((s) => (readings[s] || []).length)) cause.against.push('No request in the readings kept had to wait for a database connection.');
    // a pool found only at a reading had its waits counted from then on, so that reading's count for it may be short
    for (const server of SERVERS) {
        // a reading that watched no pool at all may have failed to find them, so it counted no waits either
        const part = (readings[server] || []).filter((l) => Array.isArray(l.watched)
            && (!l.watched.length || Object.keys(l.limits || {}).some((p) => !l.watched.includes(p)))).length;
        if (part) cause.unknown.push(`${part} of the ${NAMES[server]}'s readings kept did not count the waits of every database pool for their whole time.`);
    }
    return cause;
}

// the most CPU time a server can have used during a block that reading l reported: l's own CPU time (cpuMs, rounded
// to the millisecond) when the whole block lies inside l's span. A block that held up the reading before l can be
// counted only in l, after that reading ran, so this needs the reading before l saved, straight before it, and on
// time (its span at most ON_TIME_MS over the 30 s step; a 1 s block makes it about 1 s over). null when that cannot be shown, and for
// readings saved before cpuMs and spanMs were kept.
function cpuSecondsOf(lines, l) {
    const i = lines.indexOf(l);
    const before = i > 0 ? lines[i - 1] : null;
    const [used, span] = [num(l.cpuMs), spanOf(l)];
    if (!has(l, 'cpuMs') || span === null || !before || procOf(before) !== procOf(l)) return null;
    const [m0, m1, spanBefore] = [num(before.mono), num(l.mono), spanOf(before)];
    if (m0 === null || m1 === null || spanBefore === null) return null;
    if (Math.abs(m1 - span - m0) > 2 || spanBefore > EVERY_MS + ON_TIME_MS) return null;
    return { used: (used + 0.5) / 1000, gap: span / 1000 };
}

// The admin server runs and times the database check, so a block during that check makes MySQL look slow, and one of 5 s or
// more can make the check fail. That only holds for a block at the time of one of the incident's checks. { word, since,
// slow, opened }: the time of the first check that opened the incident, of all the slow ones (only used for a slow
// incident: a failed check after the first has no saved time) and of the opening (ms). ownReads: an outage that the anomaly
// detection wrote afterwards (outageAnomaly in aiops/incidents.js) failed its own reads, not this check. null when the
// evidence is not of this opening
function dbChecksOf(incident, startMs) {
    if (String(incident.detector) !== 'services' || String(incident.subject) !== 'database') return null;
    const evidence = incident.evidence || {}, slow = String(incident.kind) === 'slow';
    const since = timeOf(evidence.since);
    if (!(since <= startMs)) return null;
    const later = (Array.isArray(evidence.points) ? evidence.points : []).map((p) => num(p && p.t)).filter((t) => t !== null);
    return { word: slow ? 'slow' : 'failed', since, slow: [since, ...later], opened: startMs, ownReads: evidence.endKnown !== undefined };
}
const fromOf = (l) => Date.parse(l.at) - (spanOf(l) || EVERY_MS + SLACK_MS);
const isEarly = (l, checks, shift) => Date.parse(l.at) + shift < checks.since - ROUND_MS;
// heldMs: how long the admin server was held up in reading l
function dbCheckLine(l, checks, shift, heldMs) {
    const at = Date.parse(l.at), from = fromOf(l);
    if (isEarly(l, checks, shift)) return `That was before the first ${checks.word} database check of this incident (${clock(checks.since)}), so the block does not explain it.`;
    const fits = (t) => t > from - shift && t - ROUND_MS <= at + shift;
    if (checks.word === 'failed') {
        if (checks.ownReads || heldMs < CHECK_LIMIT_MS - READ_SHORT_MS || !(from - shift < checks.opened)) return null;
        if (!fits(checks.since)) return `Only the first failed check of this incident (${clock(checks.since)}) has a saved time, so it is not known whether a later one ran during this block.`;
        return `The failed database check saved at ${clock(checks.since)} ran at about that time. The admin server runs that check itself and gives up on it after ${CHECK_LIMIT_MS / 1000} seconds, ` +
            'so if it was blocked then, the check may have failed even though the database was fine.';
    }
    const saved = checks.slow.find(fits);
    return saved === undefined ? null : `The slow database check saved at ${clock(saved)} ran at about that time. The admin server runs and times that check itself, ` +
        'so if it was blocked then, the check was slow even when MySQL was fine.';
}
// whether the admin server's readings show its delays all the time from the first of these checks to the opening
function checksCovered(lines, cover, checks, shift) {
    const lo = checks.since - ROUND_MS - shift, hi = checks.opened;
    return Boolean(cover) && !cover.missing.some(([a, b]) => a < hi && b > lo) &&
        lines.every((l) => has(l, 'loopMaxMs') || !(Date.parse(l.at) > lo && fromOf(l) < hi));
}

// dbChecks: the checks of an incident about the database, else null; cover: what the admin server's readings miss. early:
// every block seen was over before the first of those checks and the readings leave no room for another one at the checks,
// so staffGuidance.js does not send anyone after it
function blockedCause(readings, dbChecks, win, cover) {
    const cause = { key: 'blocked', title: 'A server was blocked and could not answer', for: [], against: [], unknown: [] };
    const shift = win.shift || 0;
    // a reading from before the first of those checks cannot explain the incident
    const tooEarly = (server, l) => server === 'admin' && dbChecks !== null && isEarly(l, dbChecks, shift);
    const about = (server, l, ms) => (server === 'admin' && dbChecks ? dbCheckLine(l, dbChecks, shift, ms) : null);
    let others = 0;
    const values = valuesOf(readings, 'loopMaxMs');
    for (const [server, l, v] of values) {
        if (v < BLOCKED_MS) continue;
        if (!inside(l, win)) {
            cause.unknown.push(`The ${NAMES[server]} could not answer anything for ${seconds(v)} (${upTo(l)}), ` +
                "but part of that reading's time lies outside this window, so the block may have come before or after it.");
            continue;
        }
        cause.for.push(`The ${NAMES[server]} could not answer anything for ${seconds(v)} (${upTo(l)}).`);
        // the process's CPU time counts all its threads, so it is the most its JavaScript can have run during the block;
        // the rest of the block it was not running at all. Worked in whole tenths of a second, rounded against the claim,
        // from the shortest the block can have been (the timer reads up to LATE_MS longer than the block itself)
        const cpu = cpuSecondsOf(readings[server], l);
        const usedT = cpu ? Math.ceil(cpu.used * 10 - 1e-9) : null;
        const idleT = cpu ? Math.floor(Math.max(0, v - LATE_MS) / 100) - usedT : 0;
        if (idleT >= 1) {
            cause.for.push(`Its process used at most ${(usedT / 10).toFixed(1)} s of CPU time in those ${Math.round(cpu.gap)} s (all its threads together), ` +
                `so of the ${seconds(v)} it could not answer, its JavaScript ran for at most ${(usedT / 10).toFixed(1)} s. ` +
                `For at least ${(idleT / 10).toFixed(1)} s${idleT * 200 > v ? ', more than half of it,' : ''} it was waiting, not running: ` +
                'on a file or disk call that holds everything up, or for the PC to give it time (the PC busy, short of memory, saving power or asleep).');
        }
        const line = about(server, l, v);
        if (line) cause.for.push(line);
        if (!tooEarly(server, l)) others += 1;
    }
    const allEarly = cause.for.length > 0 && !others;
    // with only early blocks, what may hide one at the checks is still told, from the readings that can be of that time
    const top = highest(allEarly ? values.filter(([server, l]) => !tooEarly(server, l)) : values);
    if ((!cause.for.length || allEarly) && top && top[2] < BLOCKED_MS) {
        if (top[2] >= BLOCKED_MS - READ_SHORT_MS) {
            cause.unknown.push(`The longest delay was ${seconds(top[2])} (${NAMES[top[0]]}). The delay figure can read a block up to ${READ_SHORT_MS} ms short, ` +
                `so a block of ${seconds(BLOCKED_MS)} is not ruled out.`);
        } else if (!allEarly) cause.against.push(`The longest delay was ${seconds(top[2])} (${NAMES[top[0]]}). A blocked server shows ${seconds(BLOCKED_MS)} or more.`);
    }
    // a reading taken late: the delay figure misses a block that starts just before a reading, so it cannot rule one out
    if (!cause.for.length || allEarly) {
        for (const server of SERVERS) for (const l of readings[server] || []) {
            const late = spanOf(l) - EVERY_MS;
            if (spanOf(l) !== null && late >= HELD_MS && !(allEarly && tooEarly(server, l))) {
                cause.unknown.push(`The ${NAMES[server]}'s reading up to ${clock(Date.parse(l.at))} came ${seconds(late)} later than its usual ${EVERY_MS / 1000} s, ` +
                    'so something held the server up for about that long around then. A block that starts just before a reading can be missed by the delay figure, so a block is not ruled out.');
                const line = tooEarly(server, l) ? null : about(server, l, late);
                if (line) cause.unknown.push(line);
            }
        }
    }
    if (allEarly && !cause.unknown.length && checksCovered(readings.admin, cover, dbChecks, shift)) cause.early = true;
    return cause;
}

// CPU use is an average over the time a reading covers: over much longer than its usual 30 s, a busy stretch barely shows
function longSpans(readings, cause) {
    for (const server of SERVERS) {
        const long = (readings[server] || []).filter((l) => num(l.cpu) !== null && spanOf(l) > EVERY_MS + SLACK_MS).length;
        if (long) {
            cause.unknown.push(`${long} of the ${NAMES[server]}'s readings kept averaged CPU use over more than ${(EVERY_MS + SLACK_MS) / 1000} s, ` +
                `so a busy stretch inside ${long === 1 ? 'it' : 'them'} would barely show.`);
        }
    }
}

function busyCause(readings, win) {
    const cause = { key: 'busy', title: "A server used a full core's worth of CPU over a reading", for: [], against: [], unknown: [] };
    const values = valuesOf(readings, 'cpu');
    for (const server of SERVERS) {
        const full = values.filter(([s, , v]) => s === server && v >= CORE_FULL);
        const fit = full.filter(([, l]) => inside(l, win)).length;
        if (fit) cause.for.push(`The ${NAMES[server]}'s process used ${CORE_FULL}% or more of one core's worth of CPU time (all its threads together, averaged over each reading) in ${fit} of its readings.`);
        if (full.length > fit) {
            cause.unknown.push(`${full.length - fit} of the ${NAMES[server]}'s readings that used ${CORE_FULL}% or more of one core's worth partly cover time outside this window, ` +
                'so that use may have come before or after it.');
        }
    }
    const top = highest(values);
    if (!cause.for.length && top && top[2] < CORE_FULL) cause.against.push(`The highest was ${top[2]}% of one core's worth (${NAMES[top[0]]}), averaged over a reading. Full is ${CORE_FULL}% or more; a shorter burst inside one reading would not reach it.`);
    longSpans(readings, cause);
    return cause;
}

// When the fixes of this incident started the kiosk server: [from, to] in ms, from the fix's start to its good answer. A
// fix that has no answer, failed or found the server running is not told as a start
const fixStartsOf = (events) => runs.fixRuns(runs.inOrder((Array.isArray(events) ? events : []).filter((e) => runs.detailOf(e).fix === 'start-kiosk')))
    .filter((run) => run.started === true && !run.nothing).map((run) => [timeOf(run.at), timeOf(run.done.at)]);

// byFix: every start seen was made by this incident's own fix, so nobody has to find out why the server started
function restartCause(covers, readings, win, fixStarts) {
    const cause = { key: 'restart', title: 'A server started or restarted', for: [], against: [], unknown: [] };
    const shift = win.shift || 0;
    let others = 0;
    for (const server of SERVERS) {
        for (const r of (covers[server] && covers[server].restarts) || []) {
            // a start time is saved to the nearest second, and read from the PC's clock, which may have been changed
            const room = 500 + shift;
            if (!r.edge && r.at - room >= win.fromMs && r.at + room <= win.toMs) {
                const own = server === 'kiosk' && fixStarts.some(([from, to]) => r.at >= from - room && r.at <= to + room);
                if (!own) others += 1;
                cause.for.push(`The ${NAMES[server]} started again at ${clock(r.at)}.${own ? ' That was the fix of this incident starting it.' : ''}`);
            } else if (r.bad) {
                cause.unknown.push(`Every reading of the ${NAMES[server]}'s first process holds figures that cannot be true, so whether it started inside this window is not known.`);
            } else if (r.moved) {
                cause.unknown.push(Number.isFinite(r.at)
                    ? `The ${NAMES[server]}'s saved start time (${clock(r.at)}) and its own timer disagree, so the PC's clock was changed ` +
                        'after it started, and whether it started inside this window is not known.'
                    : `The ${NAMES[server]}'s first reading has no start time that can be read, so whether it started inside this window is not known.`);
            } else if (shift > EDGE_MS) {
                cause.unknown.push(`The ${NAMES[server]} started again at about ${clock(r.at)}, but the PC's clock and the servers' own timers ` +
                    `disagree by up to ${seconds(shift)}, so that may have been before or after this window.`);
            } else {
                cause.unknown.push(`The ${NAMES[server]} started again at about ${clock(r.at)}, at the edge of this window, and its start time is ` +
                    'saved to the nearest second, so that may have been just before or after it.');
            }
        }
        if (covers[server] && covers[server].missing.some((h) => h[2] === 'mixed')) cause.unknown.push(`Readings from more than one ${NAMES[server]} process are mixed, so a restart cannot be shown or ruled out.`);
        for (const h of ((covers[server] && covers[server].missing) || []).filter((m) => m[2] === 'switched')) {
            const line = Number.isFinite(h[3])
                ? `The ${NAMES[server]}'s readings switch to another of its processes that was already running, so a restart there cannot be shown or ruled out.`
                : `The ${NAMES[server]}'s readings switch to another of its processes whose saved start time and own timer disagree, so a restart there cannot be shown or ruled out.`;
            if (!cause.unknown.includes(line)) cause.unknown.push(line);
        }
    }
    if (!cause.for.length && !cause.unknown.length && SERVERS.some((s) => (readings[s] || []).length)) cause.against.push('The same server processes ran through all the readings kept.');
    if (cause.for.length && !others) cause.byFix = true;
    return cause;
}

// the share of the PC's memory or CPU that the readings show for certain: { seen, near }, each { share, line } or null.
// seen: one server's reading, or for CPU an admin and a kiosk reading of about the same moment. CPU is a rounded % of
// the time a reading covers, so it counts from half a percent lower; a CPU pair counts the CPU time both used (cpuMs)
// over all the time their two spans cover, so it is a lower bound. near (memory only): an admin and a kiosk reading
// up to PAIR_MS apart added up. Memory is read at one moment per reading and the two moments differ, so that sum is
// only close: it never counts as seen. Pairs are matched by the PC's clock, which is only checked inside one process, so
// none are made unless shareCause gives a drift: two readings minutes apart could otherwise look like one moment. Each
// pair's time is made longer by that drift, so a small change of the clock can only make the share lower.
// the PC's size as reading l gives it: memory in MB, or CPU as 100 per logical processor. null when l has no size
const sizeOf = (l, memory) => { const s = num(memory ? l.pcMemMb : l.cores); return s > 0 ? (memory ? s : s * 100) : null; };
const ofSize = (size, memory) => (memory ? `of the PC's ${Math.round(size / 1024)} GB` : `of the PC's ${size / 100} logical processors`);

function seenShare(readings, memory, win, drift = null) {
    const field = memory ? 'rssMb' : 'cpu';
    let seen = null;
    let near = null;
    const keep = (share, line, server) => { if (!seen || share > seen.share) seen = { share, line, server }; };
    // each reading against the PC size it read itself; a reading whose time may lie outside the window shows nothing
    for (const [server, l, v] of valuesOf(readings, field)) {
        const size = sizeOf(l, memory);
        if (!size || !inside(l, win, memory)) continue;
        const share = (memory ? v : Math.max(0, v - 0.5)) / size;
        keep(share, memory
            ? `The ${NAMES[server]} alone used ${v} MB at ${clock(Date.parse(l.at))}: ${pctDown(share)} ${ofSize(size, memory)}.`
            : `The ${NAMES[server]} alone used ${v}% of one core's worth of CPU time ${upTo(l)}: ${pctDown(share)} ${ofSize(size, memory)}.`, server);
    }
    for (const a of drift === null ? [] : readings.admin || []) for (const k of readings.kiosk || []) {
        const va = num(a[field]);
        const vk = num(k[field]);
        const aAt = Date.parse(a.at);
        const kAt = Date.parse(k.at);
        const apart = Math.abs(aAt - kAt);
        const [sa, sk] = [sizeOf(a, memory), sizeOf(k, memory)];
        if (!has(a, field) || !has(k, field) || !sa || !sk || apart > PAIR_MS || !inside(a, win, memory) || !inside(k, win, memory)) continue;
        // the larger of the two sizes, so a size read differently by the two servers never makes the share higher
        const size = Math.max(sa, sk);
        const end = Math.max(aAt, kAt);
        if (memory) {
            const share = (va + vk) / size;
            if (!near || share > near.share) {
                const gap = apart < 1000 ? 'less than a second' : seconds(apart);
                near = { share, line: `In readings saved ${gap} apart (up to ${clock(end)}), the two servers used about ${va + vk} MB together: about ${pctAbout(share)} ${ofSize(size, memory)}. ` +
                    'The two were not read at the same moment, so this is close, not certain.' };
            }
            continue;
        }
        if (!has(a, 'cpuMs') || !has(k, 'cpuMs') || !spanOf(a) || !spanOf(k)) continue;
        // all the time the two spans cover, gaps between them included, so the average is never made higher
        const span = (end - Math.min(aAt - spanOf(a), kAt - spanOf(k)) + drift) / 1000;
        const used = Math.max(0, num(a.cpuMs) - 0.5) / 1000 + Math.max(0, num(k.cpuMs) - 0.5) / 1000;
        const share = used / span / (size / 100);
        keep(share, `Over the ${Math.round(span)} s up to ${clock(end)}, the two servers together used at least ${pctDown(share)} ${ofSize(size, memory)} on average.`);
    }
    return { seen, near };
}

// How one server's memory went over the window. rose: from the first reading to the last. flat: no reading after the first
// third was above the ones in it, and the last third as a whole was not higher either, so a climb with ups and downs in it
// is not called flat, and neither are readings of which one has no figure. The figures are whole MB, so 1 MB is no rise.
// null without a reading
function memoryTrend(readings, server, win) {
    const lines = (readings[server] || []).filter((l) => inside(l, win, true));
    const own = valuesOf({ [server]: lines }, 'rssMb');
    if (!own.length) return null;
    const list = own.map(([, , v]) => v), third = Math.ceil(list.length / 3);
    const middle = (part) => part.slice().sort((a, b) => a - b)[part.length >> 1];
    const [first, last, start] = [own[0], own[own.length - 1], list.slice(0, third)];
    const rose = last[2] - first[2] > 1;
    return {
        server, first, last, rose, n: list.length, low: Math.min(...list), high: Math.max(...list),
        flat: !rose && own.length === lines.length && Math.max(...list) - Math.max(...start) <= 1 && middle(list.slice(-third)) - middle(start) <= 1
    };
}

// the two servers' share of the PC's memory or CPU. Each server's highest reading added up is only the most the two can
// have used together, because those readings may come from different moments: it can rule a share out, never show one.
function shareCause(readings, kind, covers, win, detector) {
    const memory = kind === 'memory';
    const cause = memory
        ? { key: 'memoryShare', title: "The kiosk servers held a quarter or more of the PC's memory", for: [], against: [], unknown: [] }
        : { key: 'cpuShare', title: "The kiosk servers used a quarter or more of the PC's CPU in a reading", for: [], against: [], unknown: [] };
    if (!memory) longSpans(readings, cause);
    const sizes = SERVERS.flatMap((s) => (readings[s] || []).map((l) => sizeOf(l, memory))).filter(Boolean);
    const tops = SERVERS.map((s) => highest(valuesOf({ [s]: readings[s] }, memory ? 'rssMb' : 'cpu'))).filter(Boolean);
    if (!tops.length || !sizes.length) return cause;
    // an upper limit is put against the smallest size any reading gave, so it is never made lower
    const least = Math.min(...sizes);
    const amount = (v) => (memory ? `${v} MB` : `${v}% of one core's worth`);
    // pairs need both servers read all through the window, each by one process: across a restart, a start, a stop or
    // older lines, a change of the PC's clock cannot be seen. Then the clock moved at most the larger server's drift
    const pairable = SERVERS.every((s) => covers[s] && covers[s].missing.every((h) => h[2] === 'pending' || h[2] === 'unsaved'));
    const drift = pairable ? Math.max(...SERVERS.map((s) => covers[s].drift || 0)) : null;
    const { seen, near } = seenShare(readings, memory, win, drift);
    if (seen && seen.share >= SHARE_FOR) {
        cause.for.push(seen.line);
        if (!memory) return cause;
        // a large share that was there all the time is not what changed, so say which server went up, or that neither did.
        // Neither is only said when no reading is missing, and never for a slow climb: 12 minutes cannot show one
        const trends = SERVERS.map((s) => memoryTrend(readings, s, win));
        for (const t of trends.filter((x) => x && x.rose)) {
            // the step only sends staff after a rise of a whole % of the PC: a few MB more is no reason to look at a server
            if ((t.last[2] - t.first[2]) / least >= 0.01) cause.trend = 'rose';
            cause.for.push(`The ${NAMES[t.server]}'s memory went up in these minutes, from ${t.first[2]} MB at ${clock(Date.parse(t.first[1].at))} to ${t.last[2]} MB at ${clock(Date.parse(t.last[1].at))}.`);
        }
        const own = trends.find((t) => t && t.server === seen.server);
        if (detector !== 'drift' && complete(covers) && trends.every((t) => t && t.flat && (t.high - t.low) / least < 0.01)) {
            cause.trend = 'flat';
            cause.for.push(`Its ${own.n} readings in these minutes were ${own.low === own.high ? 'all ' : `${own.low} to `}${own.high} MB, so they do not show it rising.`);
        }
        return cause;
    }
    // a pair that would have been called seen if its two readings had been of one moment
    if (near && near.share >= SHARE_FOR) cause.unknown.push(near.line);
    if (tops.length < SERVERS.length) {
        const [server, l, v] = tops[0];
        const size = sizeOf(l, memory) || least;
        cause.unknown.push(`Only the ${NAMES[server]} has readings of this. Its highest was ${amount(v)}: ${pctAbout((memory ? v : v + 0.5) / size)} ${ofSize(size, memory)}.`);
        return cause;
    }
    const upper = sum(tops.map(([, , v]) => (memory ? v : v + 0.5))) / least;
    const line = `Their highest readings were ${tops.map(([s, , v]) => `${NAMES[s]} ${amount(v)}`).join(' and ')}. ` +
        `Even if those came at the same moment, together that is at most ${pctUp(upper)} ${ofSize(least, memory)}.`;
    if (upper < SHARE_AGAINST) {
        cause.against.push(`${line} ${memory ? 'Memory is read once per reading, so a rise between readings would not show.' : 'CPU use is averaged over each reading.'}`);
    } else if (upper >= SHARE_FOR) {
        cause.unknown.push(`${line} That is only the most these readings can add up to: ` +
            `${seen ? `the most they show for certain is ${pctDown(seen.share)}` : 'none of them shows a share for certain'}.`);
    } else cause.unknown.push(`${line} That is neither most nor a small part of it.`);
    return cause;
}

function heapCause(readings, win) {
    const cause = { key: 'heap', title: 'A server was close to its own memory limit', for: [], against: [], unknown: [] };
    let best = null;
    let edge = 0;
    for (const server of SERVERS) for (const l of readings[server] || []) {
        if (!has(l, 'heapMb') || !has(l, 'heapLimitMb')) continue;
        const [used, limit] = [num(l.heapMb), num(l.heapLimitMb)];
        const share = used / limit;
        // a reading whose time may lie outside the window (the PC's clock was changed) shows nothing about it
        if (!inside(l, win, true)) {
            if (share >= HEAP_NEAR) edge += 1;
            continue;
        }
        if (share >= HEAP_NEAR && !cause.for.some((t) => t.includes(NAMES[server]))) cause.for.push(`The ${NAMES[server]} used ${used} MB of its ${limit} MB limit at ${clock(Date.parse(l.at))}.`);
        if (!best || share > best[1]) best = [server, share];
    }
    if (edge) {
        cause.unknown.push(`${edge} reading${edge === 1 ? '' : 's'} close to the memory limit may lie outside this window, ` +
            "because the PC's clock was changed, so that use may have come before or after it.");
    }
    if (!cause.for.length && !edge && best) {
        cause.against.push(`The most was ${pctDown(best[1])} of the limit (${NAMES[best[0]]}). Close to the limit is ${HEAP_NEAR * 100}% or more. ` +
            'Heap use is read once per reading, so a rise between readings would not show.');
    }
    return cause;
}

// when the incident last started: its opening, or a later reopening (episodeAt, from episodes.latestStart) that lies
// inside the incident's own times. A reopening clears resolved_at, so an open incident's times run up to now.
function startOf(incident, now, episodeAt) {
    const opened = timeOf(incident && incident.opened_at);
    if (!Number.isFinite(opened)) return null;
    const episode = timeOf(episodeAt);
    const resolved = timeOf(incident.resolved_at);
    const end = Number.isFinite(resolved) ? resolved : now;
    return Number.isFinite(episode) && episode > opened && episode <= end ? { at: episode, reopened: true } : { at: opened, reopened: false };
}

// that start from the incident's row and its history, as text: the history route and the incident file route both send it
const startedAt = (incident, events, now = Date.now()) => new Date(startOf(incident, now, latestStart(events)).at).toISOString();

// incident: { detector, subject, opened_at, resolved_at }; readings: readWindow() of serverReadings.js over
// readRangeOf(windowOf(incident, now, episodeAt)); now caps the window's end for an incident that started less than 2 minutes ago
// read: the [from, to] times the readings were read over. A caller that read them from the files must pass it, so that
// a clock change reaching past it is said; null means the readings given are all there are
// events: the incident's history, for the starts its own fix made
function diagnose(incident, readings, now = Date.now(), episodeAt = null, read = null, events = []) {
    // a test incident is made up, so the real readings of that moment would make it look like a real one
    if (isTest(incident)) return { used: false, test: true };
    const group = groupOf(incident);
    const start = startOf(incident, now, episodeAt);
    if (!group || !start || !Number.isFinite(now)) return { used: false };
    const fromMs = start.at - BEFORE_MS;
    const toMs = Math.min(start.at + AFTER_MS, now);
    // no time to look at (the incident's start lies 10 minutes or more after now): nothing can be shown or ruled out
    if (!(toMs > fromMs)) return { used: false };
    const win = { fromMs, toMs, shift: 0 };
    // a reading covers the span before it, so the first one after toMs still counts when its span reaches into the window.
    // A line read twice (a file copied into itself, or saved again with its time written another way) is kept once,
    // so its waits and CPU time are not counted twice: one process cannot take two readings at one moment
    // A second copy with other figures makes the reading disputed: it is not known which copy is right, so none of its
    // copies is used, however many agree. Its time then reads like any other time without a reading
    const pick = (server, lo, hi) => {
        const seen = new Map();
        const disputed = new Set();
        const lines = readings && Array.isArray(readings[server]) ? readings[server].filter((l) => {
            const at = Date.parse(l && l.at);
            if (!Number.isFinite(at)) return false;
            const proc = procOf(l);
            const keys = [`${proc} at ${at}`, ...(num(l.mono) === null ? [] : [`${proc} mono ${num(l.mono)}`])];
            const figures = figuresOf(l);
            const inWindow = at >= lo && (at <= hi || (spanOf(l) !== null && at - spanOf(l) < hi));
            // the same time with timers far apart is two readings around a clock set back, not one saved twice
            const copyOf = keys.find((k) => seen.has(k)
                && !(num(l.mono) !== null && seen.get(k).mono !== null && Math.abs(num(l.mono) - seen.get(k).mono) > SLACK_MS));
            if (copyOf) {
                // judged by the copy kept, not by this copy's own time, which can lie outside the window
                const first = seen.get(copyOf);
                if ((inWindow || first.kept) && first.figures !== figures) disputed.add(first.line);
                return false;
            }
            keys.forEach((k) => seen.set(k, { figures, kept: inWindow, mono: num(l.mono), line: l }));
            return inWindow;
        }).filter((l) => !disputed.has(l)) : null;
        return { lines, twice: disputed.size };
    };
    const kept = {};
    const covers = {};
    const twice = {};
    for (const server of SERVERS) {
        const base = pick(server, fromMs, toMs);
        kept[server] = base.lines || [];
        covers[server] = base.lines === null ? null : coverOf(base.lines, fromMs, toMs, now);
        twice[server] = base.twice;
    }
    // both servers read the same PC clock, so a change one of them saw moves the other's readings too
    win.shift = Math.max(0, ...SERVERS.map((s) => (covers[s] && covers[s].shift) || 0));
    // then a reading written up to that far outside the window may have been taken inside it: the causes read those too,
    // and each one shows such a reading as not known, never as seen
    if (win.shift) for (const server of SERVERS) {
        // the wider pick finds the same disputed readings again, and those written just outside the window as well
        const wider = pick(server, fromMs - win.shift, toMs + win.shift);
        [kept[server], twice[server]] = [wider.lines || [], wider.twice];
        // the window's two edges are only covered when these readings reach that far past them as well
        if (covers[server]) covers[server].missing.push(...pastEdges(covers[server], kept[server], win, now, read));
    }
    for (const server of SERVERS) {
        if (!twice[server]) continue;
        covers[server].missing.push([fromMs, toMs, 'twice', twice[server]]);
        // with its only readings disputed the server has none left, and the reason must still be said
        covers[server].whole = false;
    }
    // the causes now look that far outside the window too: where the files were not read that far, a reading that
    // belongs to this time may not have been given, so nothing is complete
    if (read && (fromMs - win.shift < read[0] || toMs + win.shift > read[1])) {
        for (const server of SERVERS) if (covers[server]) covers[server].missing.push([fromMs, toMs, 'unread', win.shift]);
    }
    // memory is read at the moment of each reading, so one saved after the window says nothing about it
    const points = Object.fromEntries(SERVERS.map((s) => [s, kept[s].filter((l) => Date.parse(l.at) <= toMs + win.shift)]));
    let causes;
    if (group === 'memory') causes = [shareCause(points, 'memory', covers, win, String(incident.detector)), heapCause(points, win)];
    else if (group === 'cpu') causes = [shareCause(kept, 'cpu', covers, win), busyCause(kept, win)];
    else {
        causes = [poolCause(kept, win), blockedCause(kept, dbChecksOf(incident, start.at), win, covers.admin), busyCause(kept, win), restartCause(covers, kept, win, fixStartsOf(events))];
    }
    // readings on time can still lack the numbers a cause reads: that cause cannot be "not seen", and nothing is complete
    const whole = complete(covers);
    let gaps = 0;
    for (const cause of causes) {
        const lines = fieldGaps(cause, group === 'memory' ? points : kept);
        cause.unknown.push(...lines);
        gaps += lines.length;
        cause.verdict = verdictOf(cause, whole && !POINT.includes(cause.key));
    }
    return {
        used: true,
        group,
        reopened: start.reopened,
        started: new Date(start.at).toISOString(),
        from: new Date(fromMs).toISOString(),
        to: new Date(toMs).toISOString(),
        readings: Object.fromEntries(SERVERS.map((s) => [s, kept[s].length])),
        complete: whole && gaps === 0,
        unknown: unknownsOf(covers),
        causes
    };
}

// the time span diagnose() looks at, for reading the files
function windowOf(incident, now = Date.now(), episodeAt = null) {
    const start = startOf(incident, now, episodeAt);
    return start ? [start.at - BEFORE_MS, start.at + AFTER_MS] : null;
}
// the times to read the files over for that span, to pass to diagnose() with the readings: SLACK_MS more on both sides,
// because the PC's clock can move that much with no hole to show for it and readings saved that far outside the window
// then count too, and GAP_MS more at the end, for the reading whose span covers the window's last seconds
const readRangeOf = (span) => [span[0] - SLACK_MS, span[1] + GAP_MS + SLACK_MS];

const eventsOf = (id) => require('../aiops/engine').store.events(id);

// reads both servers' files around the incident's latest start and diagnoses it; null when that fails
async function forIncident(incident, now = Date.now(), dir, events = eventsOf) {
    if (isTest(incident)) return { used: false, test: true };
    if (!groupOf(incident) || !startOf(incident, now, null)) return { used: false };
    try {
        const history = incident.id ? await events(incident.id) : [];
        const episodeAt = latestStart(history);
        const read = readRangeOf(windowOf(incident, now, episodeAt));
        return diagnose(incident, await require('../aiops/serverReadings').readWindow(read[0], read[1], dir), now, episodeAt, read, history);
    } catch {
        return null;
    }
}

module.exports = { diagnose, forIncident, startedAt, windowOf, readRangeOf, groupOf, coverOf, BEFORE_MS, AFTER_MS, EVERY_MS, GAP_MS, SLACK_MS, BLOCKED_MS, CORE_FULL, HEAP_NEAR, SHARE_FOR, SHARE_AGAINST, RULES_VERSION };
// <Jun Kai end>
