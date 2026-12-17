// Owner: Role 3, Jun Kai.
// What the readings from inside the two kiosk servers (aiops/serverReadings.js) say about one incident. Each possible
// cause that a server's own state can show gets what was seen for it, what was seen against it, and what is not known
// (missing readings, a restart). Only the causes that fit the incident's kind are checked: an offline tablet or the mail
// account says nothing about a server's CPU. Pure, unit-tested in tests/unit/serverDiagnosis.test.js.
// The limits below are chosen sizes, not values worked out from data.
// <Jun Kai start>
const { isTest } = require('../aiops/fixes');
const { latestStart } = require('../aiops/episodes');

const BEFORE_MS = 10 * 60 * 1000;
const AFTER_MS = 2 * 60 * 1000;
const GAP_MS = 75 * 1000;     // a server adds a reading every 30 s, so no reading for this long means some are missing
const PAIR_MS = 15 * 1000;    // half of that step: an admin and a kiosk reading this close are of about the same moment
const BLOCKED_MS = 1000;      // a timer that ran a whole second late: the server could not answer anything for that long
const CORE_FULL = 90;         // a server's JavaScript runs on one core, so 90% of one core means that core was full
const HEAP_NEAR = 0.9;        // 90% of the memory limit Node gave the server: close to running out
const SHARE_FOR = 0.25;       // the two servers together held a quarter or more of the PC's memory or CPU
const SHARE_AGAINST = 0.1;    // the two servers together held less than a tenth of it
const NAMES = { admin: 'admin server', kiosk: 'kiosk server' };
const SERVERS = Object.keys(NAMES);
const HARDWARE = ['spike', 'drift', 'timeOfDay'];

const clock = (ms) => new Date(ms).toLocaleTimeString('en-SG', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: 'Asia/Singapore' });
const num = (v) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
const sum = (list) => list.reduce((a, b) => a + b, 0);
const timeOf = (v) => (v ? new Date(v).getTime() : NaN); // a database row gives a Date, a test gives text
const seconds = (ms) => (ms >= 10000 ? `${Math.round(ms / 1000)} s` : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`);

// which group of causes fits the incident; null when the servers' own state cannot explain this kind
function groupOf(incident) {
    const detector = String(incident && incident.detector || '');
    const subject = String(incident && incident.subject || '');
    if (HARDWARE.includes(detector) && subject === 'memory') return 'memory';
    if (HARDWARE.includes(detector) && subject === 'cpu') return 'cpu';
    if (detector === 'services' && ['database', 'kiosk', 'admin'].includes(subject)) return 'requests';
    if (detector === 'path' || detector === 'logs') return 'requests';
    return null;
}

// where one server's readings are missing inside the window, and where its process changed (a restart)
function coverOf(lines, fromMs, toMs) {
    const missing = [];
    const restarts = [];
    if (!lines.length) return { missing: [[fromMs, toMs]], restarts, whole: true };
    const times = lines.map((l) => Date.parse(l.at));
    const firstStart = Date.parse(lines[0].started);
    const startedInside = firstStart >= fromMs && firstStart <= times[0];
    if (startedInside) restarts.push({ at: firstStart, pid: lines[0].pid });
    // a restart always leaves a hole, however quick: the old process's last moments before it stopped were never read
    if (startedInside || times[0] - fromMs > GAP_MS) missing.push([fromMs, times[0], startedInside]);
    for (let i = 1; i < lines.length; i++) {
        const changed = lines[i].pid !== lines[i - 1].pid || lines[i].started !== lines[i - 1].started;
        if (changed) restarts.push({ at: Date.parse(lines[i].started) || times[i], pid: lines[i].pid });
        if (changed || times[i] - times[i - 1] > GAP_MS) missing.push([times[i - 1], times[i], changed]);
    }
    if (toMs - times[times.length - 1] > GAP_MS) missing.push([times[times.length - 1], toMs]);
    return { missing, restarts, whole: false };
}

function unknownsOf(covers) {
    const out = [];
    for (const server of SERVERS) {
        const c = covers[server];
        if (c === null) out.push(`The ${NAMES[server]}'s readings could not be read.`);
        else if (c.whole) out.push(`No readings from the ${NAMES[server]} were kept for this time.`);
        else for (const [a, b, restart] of c.missing) {
            const span = clock(a) === clock(b) ? `for under a minute at ${clock(a)}` : `from ${clock(a)} to ${clock(b)}`;
            out.push(restart
                ? `No readings from the ${NAMES[server]} ${span}, when it restarted.`
                : `No readings from the ${NAMES[server]} from ${clock(a)} to ${clock(b)}: it was stopped, blocked, or the PC was asleep.`);
        }
    }
    return out;
}

const complete = (covers) => SERVERS.every((s) => covers[s] && !covers[s].whole && covers[s].missing.length === 0);

// a reading on time can still lack one of its numbers, so each cause also checks the fields it reads, per server
const FIELDS = {
    pool: ['queued'], blocked: ['loopMaxMs'], busy: ['cpu'], restart: [],
    memoryShare: ['rssMb', 'pcMemMb'], cpuShare: ['cpu', 'cores'], heap: ['heapMb', 'heapLimitMb']
};
const FIELD_NAMES = {
    queued: 'database pool counts', loopMaxMs: 'how late its timers ran', cpu: 'CPU use', rssMb: 'memory use',
    pcMemMb: "the PC's memory size", cores: "the PC's number of cores", heapMb: 'heap use', heapLimitMb: 'heap limit'
};
const has = (l, field) => (field === 'queued' ? Boolean(l.queued) && typeof l.queued === 'object' : num(l[field]) !== null);
function fieldGaps(cause, kept) {
    const out = [];
    for (const server of SERVERS) {
        const lines = kept[server];
        if (!lines.length) continue;
        for (const field of FIELDS[cause.key] || []) {
            const gone = lines.filter((l) => !has(l, field)).length;
            if (gone === lines.length) out.push(`None of the ${NAMES[server]}'s readings kept has ${FIELD_NAMES[field]}.`);
            else if (gone) out.push(`${gone} of the ${NAMES[server]}'s ${lines.length} readings kept have no ${FIELD_NAMES[field]}.`);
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
        const v = num(l[field]);
        if (v !== null) out.push([server, l, v]);
    }
    return out;
}

function highest(values) {
    return values.reduce((best, v) => (!best || v[2] > best[2] ? v : best), null);
}

function poolCause(readings) {
    const cause = { key: 'pool', title: 'Requests waited for a free database connection', for: [], against: [], unknown: [] };
    for (const server of SERVERS) {
        const waits = {};
        for (const l of readings[server] || []) for (const [pool, n] of Object.entries(l.queued || {})) waits[pool] = (waits[pool] || 0) + (num(n) || 0);
        for (const [pool, n] of Object.entries(waits)) {
            if (n <= 0) continue;
            const sized = (readings[server] || []).filter((l) => l.limits && num(l.limits[pool]) !== null).slice(-1)[0];
            const limit = sized ? num(sized.limits[pool]) : null;
            const busy = limit === null ? 'every connection' : limit === 1 ? 'the only connection' : `all ${limit} connections`;
            const name = pool === 'main' ? 'main' : `"${pool}"`;
            cause.for.push(`${n} request${n === 1 ? '' : 's'} in the ${NAMES[server]} had to wait because ${busy} of its ${name} database pool ${limit === null || limit === 1 ? 'was' : 'were'} in use.`);
        }
    }
    if (!cause.for.length && SERVERS.some((s) => (readings[s] || []).length)) cause.against.push('No request in the readings kept had to wait for a database connection.');
    return cause;
}

// the most CPU time a server can have used between its reading before and this one: cpu is a rounded % of one core
// over that gap. null for a server's first reading in the window or after a restart, where the gap is not known.
function cpuSecondsOf(lines, l) {
    const i = lines.indexOf(l);
    const before = i > 0 ? lines[i - 1] : null;
    const cpu = num(l.cpu);
    if (!before || before.pid !== l.pid || cpu === null) return null;
    const gap = (Date.parse(l.at) - Date.parse(before.at)) / 1000;
    return gap > 0 ? { used: (cpu + 0.5) / 100 * gap, gap } : null;
}

function blockedCause(readings, group) {
    const cause = { key: 'blocked', title: 'A server was blocked and could not answer', for: [], against: [], unknown: [] };
    const values = valuesOf(readings, 'loopMaxMs');
    for (const [server, l, v] of values) {
        if (v < BLOCKED_MS) continue;
        cause.for.push(`The ${NAMES[server]} could not answer anything for ${seconds(v)} (in the 30 s up to ${clock(Date.parse(l.at))}).`);
        // the process's CPU time counts all its threads, so it is the most its JavaScript can have run during the block;
        // the rest of the block it was not running at all. Worked in whole tenths of a second, rounded against the claim.
        const cpu = cpuSecondsOf(readings[server], l);
        const usedT = cpu ? Math.ceil(cpu.used * 10 - 1e-9) : null;
        const idleT = cpu ? Math.floor(v / 100) - usedT : 0;
        if (idleT >= 1) {
            cause.for.push(`Its process used at most ${(usedT / 10).toFixed(1)} s of CPU time in those ${Math.round(cpu.gap)} s (all its threads together), ` +
                `so of the ${seconds(v)} it could not answer, its JavaScript ran for at most ${(usedT / 10).toFixed(1)} s. ` +
                `For at least ${(idleT / 10).toFixed(1)} s${idleT * 200 > v ? ', more than half of it,' : ''} it was waiting, not running: ` +
                'on a file or disk call that holds everything up, or for the PC to give it time (the PC busy, short of memory, saving power or asleep).');
        }
    }
    if (cause.for.length && group === 'requests' && values.some(([s, , v]) => s === 'admin' && v >= BLOCKED_MS)) {
        cause.for.push('The admin server runs the database check itself and times it, so while the admin server is blocked the database looks slow even when MySQL is fine.');
    }
    const top = highest(values);
    if (!cause.for.length && top) cause.against.push(`The longest delay was ${seconds(top[2])} (${NAMES[top[0]]}). A blocked server shows ${seconds(BLOCKED_MS)} or more.`);
    return cause;
}

function busyCause(readings) {
    const cause = { key: 'busy', title: "A server's CPU core was full", for: [], against: [], unknown: [] };
    const values = valuesOf(readings, 'cpu');
    for (const server of SERVERS) {
        const full = values.filter(([s, , v]) => s === server && v >= CORE_FULL);
        if (full.length) cause.for.push(`The ${NAMES[server]} used ${CORE_FULL}% or more of its CPU core in ${full.length} of its 30 s readings.`);
    }
    const top = highest(values);
    if (!cause.for.length && top) cause.against.push(`The highest was ${top[2]}% of one core (${NAMES[top[0]]}). A full core is ${CORE_FULL}% or more.`);
    return cause;
}

function restartCause(covers, readings) {
    const cause = { key: 'restart', title: 'A server started or restarted', for: [], against: [], unknown: [] };
    for (const server of SERVERS) {
        for (const r of (covers[server] && covers[server].restarts) || []) cause.for.push(`The ${NAMES[server]} started again at ${clock(r.at)}.`);
    }
    if (!cause.for.length && SERVERS.some((s) => (readings[s] || []).length)) cause.against.push('The same server processes ran through all the readings kept.');
    return cause;
}

// the share of the PC's memory or CPU that one server's reading, or an admin and a kiosk reading of about the same
// moment, show for certain: { share, line }. CPU is a rounded % over the 30 s before a reading, so it counts from half
// a percent lower, and a pair counts the CPU time both used over all the time their two readings cover.
function seenShare(readings, memory, total, of) {
    const field = memory ? 'rssMb' : 'cpu';
    const pct = (x) => `${Math.round(x * 100)}%`;
    let best = null;
    const keep = (share, line) => { if (!best || share > best.share) best = { share, line }; };
    for (const [server, l, v] of valuesOf(readings, field)) {
        const share = (memory ? v : Math.max(0, v - 0.5)) / total;
        keep(share, memory
            ? `The ${NAMES[server]} alone used ${v} MB at ${clock(Date.parse(l.at))}: ${pct(share)} ${of}.`
            : `The ${NAMES[server]} alone used ${v}% of one core in the 30 s up to ${clock(Date.parse(l.at))}: ${pct(share)} ${of}.`);
    }
    for (const a of readings.admin || []) for (const k of readings.kiosk || []) {
        const va = num(a[field]);
        const vk = num(k[field]);
        const aAt = Date.parse(a.at);
        const kAt = Date.parse(k.at);
        const apart = Math.abs(aAt - kAt);
        if (va === null || vk === null || apart > PAIR_MS) continue;
        const end = Math.max(aAt, kAt);
        if (memory) {
            const share = (va + vk) / total;
            const when = apart < 1000 ? 'at the same moment' : `${Math.round(apart / 1000)} s apart`;
            keep(share, `In readings taken ${when} (up to ${clock(end)}), the two servers used ${va + vk} MB together: ${pct(share)} ${of}.`);
            continue;
        }
        const ca = cpuSecondsOf(readings.admin, a);
        const ck = cpuSecondsOf(readings.kiosk, k);
        if (!ca || !ck) continue;
        const span = (end - Math.min(aAt - ca.gap * 1000, kAt - ck.gap * 1000)) / 1000;
        const used = Math.max(0, va - 0.5) / 100 * ca.gap + Math.max(0, vk - 0.5) / 100 * ck.gap;
        const share = used / span / (total / 100);
        keep(share, `Over the ${Math.round(span)} s up to ${clock(end)}, the two servers together used at least ${pct(share)} ${of} on average.`);
    }
    return best;
}

// the two servers' share of the PC's memory or CPU. Each server's highest reading added up is only the most the two can
// have used together, because those readings may come from different moments: it can rule a share out, never show one.
function shareCause(readings, kind) {
    const memory = kind === 'memory';
    const cause = memory
        ? { key: 'memoryShare', title: 'The kiosk servers used the memory', for: [], against: [], unknown: [] }
        : { key: 'cpuShare', title: 'The kiosk servers used the CPU', for: [], against: [], unknown: [] };
    let total = null;
    for (const server of SERVERS) for (const l of readings[server] || []) {
        const size = num(memory ? l.pcMemMb : l.cores);
        if (size) total = memory ? size : size * 100;
    }
    const tops = SERVERS.map((s) => highest(valuesOf({ [s]: readings[s] }, memory ? 'rssMb' : 'cpu'))).filter(Boolean);
    if (!tops.length || !total) return cause;
    const of = memory ? `of the PC's ${Math.round(total / 1024)} GB` : `of the PC's ${total / 100} cores`;
    const pct = (x) => `${Math.round(x * 100)}%`;
    const amount = (v) => (memory ? `${v} MB` : `${v}% of one core`);
    const seen = seenShare(readings, memory, total, of);
    if (seen.share >= SHARE_FOR) {
        cause.for.push(seen.line);
        return cause;
    }
    if (tops.length < SERVERS.length) {
        const [server, , v] = tops[0];
        cause.unknown.push(`Only the ${NAMES[server]} has readings of this. Its highest was ${amount(v)}: ${pct((memory ? v : v + 0.5) / total)} ${of}.`);
        return cause;
    }
    const upper = sum(tops.map(([, , v]) => (memory ? v : v + 0.5))) / total;
    const line = `Their highest readings were ${tops.map(([s, , v]) => `${NAMES[s]} ${amount(v)}`).join(' and ')}. ` +
        `Even if those came at the same moment, together that is at most ${pct(upper)} ${of}.`;
    if (upper < SHARE_AGAINST) cause.against.push(`${line} Something else on the PC used the rest.`);
    else if (upper >= SHARE_FOR) cause.unknown.push(`${line} That is only the most it can have been: the most the readings show for certain is ${pct(seen.share)}.`);
    else cause.unknown.push(`${line} That is neither most nor a small part of it.`);
    return cause;
}

function heapCause(readings) {
    const cause = { key: 'heap', title: 'A server was close to its own memory limit', for: [], against: [], unknown: [] };
    let best = null;
    for (const server of SERVERS) for (const l of readings[server] || []) {
        const used = num(l.heapMb);
        const limit = num(l.heapLimitMb);
        if (used === null || !limit) continue;
        const share = used / limit;
        if (share >= HEAP_NEAR && !cause.for.some((t) => t.includes(NAMES[server]))) cause.for.push(`The ${NAMES[server]} used ${used} MB of its ${limit} MB limit at ${clock(Date.parse(l.at))}.`);
        if (!best || share > best[1]) best = [server, share];
    }
    if (!cause.for.length && best) cause.against.push(`The most was ${Math.round(best[1] * 100)}% of the limit (${NAMES[best[0]]}). Close to the limit is ${HEAP_NEAR * 100}% or more.`);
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

// incident: { detector, subject, opened_at, resolved_at }; readings: readWindow() of serverReadings.js over
// windowOf(incident, now, episodeAt); now caps the window's end for an incident that started less than 2 minutes ago
function diagnose(incident, readings, now = Date.now(), episodeAt = null) {
    // a test incident is made up, so the real readings of that moment would make it look like a real one
    if (isTest(incident)) return { used: false, test: true };
    const group = groupOf(incident);
    const start = startOf(incident, now, episodeAt);
    if (!group || !start) return { used: false };
    const fromMs = start.at - BEFORE_MS;
    const toMs = Math.min(start.at + AFTER_MS, now);
    const kept = {};
    const covers = {};
    for (const server of SERVERS) {
        const lines = readings && Array.isArray(readings[server]) ? readings[server].filter((l) => {
            const at = Date.parse(l && l.at);
            return Number.isFinite(at) && at >= fromMs && at <= toMs;
        }) : null;
        kept[server] = lines || [];
        covers[server] = lines === null ? null : coverOf(lines, fromMs, toMs);
    }
    let causes;
    if (group === 'memory') causes = [shareCause(kept, 'memory'), heapCause(kept)];
    else if (group === 'cpu') causes = [shareCause(kept, 'cpu'), busyCause(kept)];
    else causes = [poolCause(kept), blockedCause(kept, group), busyCause(kept), restartCause(covers, kept)];
    // readings on time can still lack the numbers a cause reads: that cause cannot be "not seen", and nothing is complete
    const whole = complete(covers);
    let gaps = 0;
    for (const cause of causes) {
        const lines = fieldGaps(cause, kept);
        cause.unknown.push(...lines);
        gaps += lines.length;
        cause.verdict = verdictOf(cause, whole);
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

const eventsOf = (id) => require('../aiops/engine').store.events(id);

// reads both servers' files around the incident's latest start and diagnoses it; null when that fails
async function forIncident(incident, now = Date.now(), dir, events = eventsOf) {
    if (isTest(incident)) return { used: false, test: true };
    if (!groupOf(incident) || !startOf(incident, now, null)) return { used: false };
    try {
        const episodeAt = incident.id ? latestStart(await events(incident.id)) : null;
        const span = windowOf(incident, now, episodeAt);
        return diagnose(incident, await require('../aiops/serverReadings').readWindow(span[0], span[1], dir), now, episodeAt);
    } catch {
        return null;
    }
}

module.exports = { diagnose, forIncident, windowOf, groupOf, coverOf, BEFORE_MS, AFTER_MS, GAP_MS, BLOCKED_MS, CORE_FULL, HEAP_NEAR, SHARE_FOR, SHARE_AGAINST };
// <Jun Kai end>
