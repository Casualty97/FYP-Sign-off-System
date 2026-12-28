// Owner: Role 3, Jun Kai.
// The sheet of one sign off never mixes what was known then with what was found out later. Made up kiosks run for 14 hours, with
// faults, outages, breaks in the checks, staff and sign offs at any moment, and the page's own words are read twice: with every
// row that came later, and with the rows of that moment only. "Known at ..." must say the same both times. For what was found
// later the made up kiosk knows the truth, so "it was there" and "it was not there" are checked against it.
// Run: npm run test:unit
process.env.TZ = 'Asia/Singapore';
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// nothing here may ask a real database: every read is answered from the rows of a made up kiosk
const DB = require.resolve('../../backend/core/db');
require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: { all: (sql, params, done) => done(new Error('the main pool was asked')) } };
const past = require('../../backend/features/trace/signOffPast');
// a sign off that is still running has no row yet, only the server knows of it
const store = require('../../backend/features/trace/traceStore');
let running = [];
store.unrecorded = (from, to) => running.filter((v) => v.t >= from && v.t <= to).length;
store.unanswered = () => 0;

const read = (name) => fs.readFileSync(path.join(__dirname, '..', '..', 'frontend', 'admin', 'js', `${name}.js`), 'utf8');
const page = vm.createContext({ console, maintenanceTwinPlan: {}, document: { getElementById: () => null, querySelector: () => null }, window: {}, maintenanceDependencies: require('../../backend/features/maintenance/dependencies') });
vm.runInContext(`${['maintenanceVerdict', 'maintenancePlayback', 'maintenanceSubmissions', 'signOffPast'].map(read).join('\n')}\n;globalThis.past = signOffPast;`, page);

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN, DAY = 24 * HOUR;
const START = Date.parse('2026-12-17T22:00:00Z'), LONG = 14 * HOUR;
const KIOSKS = 60, SIGN_OFFS = 10;
const iso = (t) => new Date(t).toISOString(), rounded = (t) => Math.round(t / SEC) * SEC; // a row has whole seconds
const inside = (list, t) => list.find(([from, to]) => t >= from && t < to);

// the same numbers for the same seed, so a red run can be repeated
function numbers(seed) {
    let a = seed >>> 0;
    return () => { a = (a + 0x6D2B79F5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// One made up kiosk: { truth, health, walks, snaps, faults, signOffs }. Each event has the time its check began (look). The
// detection is the simple one: two failed checks in a row open a fault, ten minutes without a failed one close it
function kiosk(seed) {
    const rand = numbers(seed), pick = (a, b) => a + rand() * (b - a), chance = (p) => rand() < p;
    // times that do not touch each other: a fault that ends stays away for longer than the checks can miss
    const spans = (n, min, max) => {
        const out = [];
        for (let i = 0; i < n; i++) { const from = Math.round(pick(START + 30 * MIN, START + LONG - HOUR)), to = Math.round(from + pick(min, chance(0.4) ? min + 6 * MIN : max)); if (!out.some(([a, b]) => from < b + 20 * MIN && to > a - 20 * MIN)) out.push([from, to]); }
        return out.sort((a, b) => a[0] - b[0]);
    };
    const truth = { kiosk: spans(2, 2 * MIN, 2 * HOUR), save: spans(2, 2 * MIN, 2 * HOUR), email: spans(1, 10 * MIN, 3 * HOUR), tablet: spans(1, 5 * MIN, HOUR), database: spans(chance(0.5) ? 1 : 0, 2 * MIN, 30 * MIN) };
    // a time in which no check runs. In half of them a fault that began before it ends in it, and another one begins before the first check
    const unwatched = spans(chance(0.6) ? 1 : 0, 10 * MIN, 4 * HOUR), between = [];
    for (const [from, to] of unwatched.filter(([a, b]) => b - a > HOUR && chance(0.5))) {
        const key = ['kiosk', 'save', 'email', 'tablet'][Math.floor(rand() * 4)], two = [[Math.round(from - pick(1, chance(0.7) ? 6 : 60) * MIN), Math.round(from + pick(1, 20) * MIN)], [Math.round(to - pick(1, 20) * MIN), Math.round(to + pick(12, 60) * MIN)]];
        between.push([two[1][0], -10]);
        truth[key] = truth[key].filter(([a, b]) => !two.some(([x, y]) => a < y + 20 * MIN && b > x - 20 * MIN)).concat(two).sort((a, b) => a[0] - b[0]);
    }
    const events = [], health = [], walks = [], snaps = [], faults = [];
    const bad = (key, t) => !!inside(truth[key], t), KINDS = { kiosk: ['services', 'down'], email: ['services', 'down'], save: ['path', 'fault'], tablet: ['tablets', 'quiet'], database: ['services', 'down'] };
    const tell = (fault, look, t, type, detail) => events.push({ fault, look, t: rounded(t), type, detail });
    const open = {}, fails = {}, seen = {}, last = {};
    // what a look of the detection writes down about one part
    function judge(key, look) {
        const known = open[key], found = fails[key] || [];
        if (!known && found.length >= 2) {
            const old = last[key] && look - last[key].closed < 30 * MIN ? last[key].fault : null, fault = old || { detector: KINDS[key][0], kind: KINDS[key][1], subject: key === 'tablet' ? 'tablet-1' : key, severity: 'high', title: `${key} fault as it is called today`, starts: [] };
            if (!old) faults.push(fault);
            tell(fault, look, look, old ? 'reopened' : 'opened', { title: `${key} fault found at ${iso(look)}`, severity: 'high' });
            fault.starts.push({ look, key, began: found[0] });
            open[key] = { fault, worse: chance(0.4) ? look + pick(MIN, 40 * MIN) : Infinity, marked: chance(0.3) ? look + pick(MIN, 40 * MIN) : Infinity };
        }
        if (!known) return;
        if (look >= known.worse) { known.worse = Infinity; tell(known.fault, look, look, 'severity', { from: 'high', to: 'critical', title: `${key} fault, worse at ${iso(look)}` }); }
        if (look >= known.marked) { known.marked = Infinity; tell(known.fault, look, look, 'verdict', { verdict: chance(0.7) ? 'false-alarm' : 'correct' }); }
        if (look - seen[key] >= 10 * MIN && !found.length) { tell(known.fault, look, look, 'resolved', { auto: true }); last[key] = { closed: look, fault: known.fault }; delete open[key]; }
    }
    const heard = (key, t, failed) => { if (failed) { (fails[key] = fails[key] || []).push(rounded(t)); seen[key] = t; } else fails[key] = []; };
    let mailDue = 0, tested = null, away = null;
    const every = { health: 5 * MIN, walk: pick(0, 1) < 0.7 ? 5 * MIN : 30 * MIN, look: MIN }, due = { health: START + 20 * SEC, walk: START + MIN, look: START + 90 * SEC };
    for (;;) {
        const what = Object.keys(due).sort((a, b) => due[a] - due[b])[0], slept = inside(unwatched, due[what]), t = slept ? slept[1] + due[what] % 7000 : due[what];
        if (t > START + LONG) break;
        due[what] = t + every[what] + Math.round(pick(0, 900));
        const gone = bad('database', t);
        // no row can be saved while the database is away. The outage is written down afterwards, with the times of its failed checks,
        // and a visitor path check waits and gets its row later, with its own time. The steps that need the database are skipped in it
        if (gone) {
            if (what === 'health') away = away ? [away[0], t] : [t, t];
            if (what === 'walk') walks.push({ t: rounded(t), steps: [{ key: 'start', state: 'ok', ms: 20 }, { key: 'db', state: 'down', ms: 900 }, ...['questions', 'save'].map((key) => ({ key, state: 'skipped', ms: null, summary: 'Not checked: needs the database' }))] });
            continue;
        }
        if (what === 'health') {
            const at = rounded(t + pick(100, 4000));
            health.push({ key: 'database', t: at, status: 'ok' }, { key: 'kiosk', t: at, status: bad('kiosk', t) ? 'down' : 'ok' });
            heard('kiosk', at, bad('kiosk', t));
            if (t >= mailDue) { const failed = bad('email', t - pick(0, 4 * MIN)); // its answer can be an older one
                health.push({ key: 'email', t: at, status: failed ? 'down' : 'ok' }); heard('email', at, failed); mailDue = t + (failed ? 5 : 30) * MIN; }
            snaps.push({ t: at, online: bad('tablet', t) ? 1 : 2 });
            heard('tablet', at, bad('tablet', t));
        } else if (what === 'walk') {
            // a save test that passed is used again for an hour
            const again = tested !== null && t - tested < HOUR, failed = !again && bad('save', t), ms = Math.round(pick(40, failed ? 5000 : 400)), start = bad('kiosk', t) ? 'down' : 'ok';
            tested = again ? tested : failed ? null : t;
            walks.push({ t: rounded(t), steps: [{ key: 'start', state: start, ms: 20 }, { key: 'questions', state: start, ms: 12 }, { key: 'save', state: failed ? 'down' : 'ok', ms, summary: failed ? 'The sign off was not saved' : 'A test sign off is saved', ...(tested ? { testedAt: iso(tested) } : {}) }, { key: 'db', state: 'ok', ms: 6 }] });
            heard('save', t, failed);
        } else {
            if (away) {
                const outage = { detector: 'services', kind: 'down', subject: 'database', severity: 'critical', title: 'Database was away', starts: [], lastSeen: away[1] }, endKnown = chance(0.7);
                faults.push(outage);
                tell(outage, t, away[0], 'opened', { title: 'Database was away', severity: 'critical', past: true });
                tell(outage, t, endKnown ? t : away[1], 'resolved', { auto: true, reason: 'database-back', ...(endKnown ? {} : { endKnown, answeredBy: iso(t) }) });
                away = null;
            }
            ['kiosk', 'email', 'save', 'tablet'].forEach((key) => judge(key, t));
        }
    }
    faults.forEach((f, i) => { f.id = i + 1; });
    // where a wrong rule shows: between the two faults of a time without checks, right after the mail login broke, after the database was
    // back, and after another fault was over
    const ends = [truth.kiosk, truth.save].flat().map(([, to]) => to), aimed = [...between, [truth.email[0][0], 3], [(truth.database[0] || truth.email[0])[1], 1], ...ends.slice(0, 2).map((to) => [to, 1])];
    const signOffs = Array.from({ length: SIGN_OFFS }, (_, i) => {
        // half of the others close to something that began or ended
        const edges = Object.values(truth).flat(2).concat(unwatched.flat(), events.map((e) => e.t)), near = aimed[i] ? aimed[i][0] + pick(0, aimed[i][1] * MIN) : chance(0.5) && edges.length ? edges[Math.floor(rand() * edges.length)] + pick(-3 * MIN, 4 * MIN) : pick(START + 2 * HOUR, START + LONG - HOUR), t = Math.round(near);
        const failed = bad('database', t) || bad('save', t);
        return { id: i + 1, feedback_id: failed ? null : 100 + i, received_at: new Date(t), line_ms: 5, gate_ms: 2, save_ms: 60, reply_ms: 8, committed_at: failed ? null : new Date(t + 67), outcome: failed ? 'error' : 'saved', email_state: failed ? null : 'none', server: 'admin' };
    });
    // the other visitors of the day. saved: the truth. lost: it was saved and its journey is not on record. The daily limit is no fault.
    // In every third kiosk only its
    // faults keep a sign off from being saved, and in every third one many fail. They have numbers of their own, and none comes within ten seconds of one of the sign offs above, so who is who is never a question
    const guess = numbers(seed + 5000), visitors = signOffs.map((sign) => ({ t: sign.received_at.getTime(), saved: !!sign.feedback_id, sign })), own = visitors.map((v) => v.t);
    for (let t = START + 10 * MIN, i = 1; t < START + LONG; t += Math.round((guess() < 0.3 ? 0.4 + guess() : 2 + guess() * 14) * MIN), i++) {
        const saved = !bad('database', t) && !bad('save', t) && guess() > [0, 0.1, 0.4][seed % 3], limit = guess() < 0.04, lost = saved && guess() < 0.15;
        if (own.some((o) => Math.abs(o - t) < 10 * SEC)) continue;
        visitors.push({ t, saved, lost, limit, id: 1000 + i });
    }
    // and one that came in while the sign off was running, and was answered after it
    own.forEach((t, i) => { if (guess() < 0.4) visitors.push({ t: t + 30, saved: !bad('database', t + 30) && !bad('save', t + 30) && guess() > 0.5, id: 5000 + i }); });
    visitors.sort((a, b) => a.t - b.t);
    return { truth, health, walks, snaps, faults, events: events.map((e, i) => ({ ...e, id: i + 1 })), signOffs, visitors };
}
const ANSWER_MS = 75; // each sign off here is answered so long after it came in
const rowFor = (v) => v.sign || { id: v.id, server: 'admin', received_at: new Date(v.t), line_ms: 5, gate_ms: 2, save_ms: 60, committed_at: v.saved && !v.limit ? new Date(v.t + 67) : null, outcome: v.limit ? 'daily_limit' : v.saved ? 'saved' : 'error', feedback_id: v.saved && !v.limit ? v.id : null };

// false for half an hour in every n of them, so no column has one value all the time
const turn = (t, n) => Math.floor(t / (30 * MIN)) % n !== 0;

// The rows as MySQL gives them for each statement. until: only what had been begun by then, and a check that began within half a
// second of it can have a row with an earlier time. broken: words of the reads that fail
function database(w, sign, { until = Infinity, broken = null } = {}) {
    const begun = (rows) => rows.filter((r) => r.t <= until + SEC / 2), health = begun(w.health), walks = begun(w.walks), snaps = begun(w.snaps), events = w.events.filter((e) => rounded(e.look) <= until);
    const eventsOf = (f) => events.filter((e) => e.fault === f), faults = w.faults.filter((f) => eventsOf(f).length);
    return async (sql, params = []) => {
        if (broken && sql.includes(broken)) throw new Error(`no answer: ${broken}`);
        const [from, to] = params.filter((p) => p instanceof Date).map(Number), between = (rows) => rows.filter((r) => r.t >= from && r.t <= to), first = (rows) => [{ t: rows.length ? Math.min(...rows.map((r) => r.t)) : null }];
        if (sql.includes('FROM feedback f LEFT JOIN')) return w.visitors.filter((v) => v.lost && !v.limit && v.t + 67 >= from && v.t + 67 <= Math.min(to, until)).reverse().map((v) => ({ id: v.id, created_at: new Date(v.t + 67), meta: 'visitor' }));
        if (sql.includes('FROM submission_traces')) {
            if (!/received_at (<=|>) \?/.test(sql)) return [sign];
            const [a, b] = sql.includes('received_at > ?') ? [from, to ?? Infinity] : [-Infinity, from];
            return w.visitors.filter((v) => !v.lost && !v.limit && v.t > a && v.t <= b && v.t + ANSWER_MS <= until).reverse().map(rowFor);
        }
        if (sql.includes('MIN(')) return first(sql.includes('health_check') ? health.filter((r) => r.key === params[0]) : sql.includes('maintenance_checks') ? walks : snaps);
        if (sql.includes('FROM health_check_results')) return between(health).filter((r) => params[0].includes(r.key)).map((r) => ({ check_key: r.key, t: r.t, status: r.status, summary: `as it was at ${iso(r.t)}` }));
        if (sql.includes('step_detail IS NOT NULL')) return between(walks).map((r) => ({ t: r.t, step_detail: JSON.stringify(r.steps) }));
        if (sql.includes('FROM maintenance_checks')) return between(walks).map((r) => ({ t: r.t, state: r.steps.some((s) => s.state === 'down') ? 'down' : 'ok', steps: r.steps.map((s) => `${s.key}:${s.state}`).join() }));
        if (sql.includes('FROM maintenance_snapshots')) return between(snaps).map((r) => ({ t: r.t, alarms: turn(r.t, 5) ? 'on' : 'detection-off', tablets_online: r.online, tablets_known: turn(r.t, 3) ? 2 : 3, tablets: '[]', meant_open: turn(r.t, 4) ? 1 : 0 }));
        if (sql.includes('FROM reliability_episodes')) return events.filter((e) => params[0].includes(e.id)).map((e) => ({ event_id: e.id, started_at: iso((e.fault.starts.find((s) => s.look === e.look) || {}).began ?? e.t) })).map((r) => ({ event_id: r.event_id, t: Date.parse(r.started_at) }));
        if (sql.includes('FROM incident_events')) return events.filter((e) => params[0].includes(e.fault.id)).map((e) => ({ id: e.id, incident_id: e.fault.id, t: e.t, type: e.type, detail: JSON.stringify(e.detail) }));
        if (!sql.includes('FROM incidents')) throw new Error(`no stand in for: ${sql.slice(0, 80)}`);
        return faults.map((f) => {
            const own = eventsOf(f).filter((e) => e.type !== 'verdict'), end = own[own.length - 1], start = f.starts.filter((s) => s.look <= until).pop();
            // the row has the title and the severity of its newest entry, and the newest answer of staff
            const newest = own.filter((e) => e.detail.title).pop().detail, mark = eventsOf(f).filter((e) => e.type === 'verdict').pop();
            return { id: f.id, detector: f.detector, kind: f.kind, subject: f.subject, severity: newest.to || newest.severity, title: newest.title, state: null, since: start ? iso(start.began) : null, opened: own[0].t, closed: end.type === 'resolved' ? end.t : null, verdict: mark ? mark.detail.verdict : null, verdict_t: mark ? mark.t : null, seen: f.lastSeen ?? end.t };
        });
    };
}

const plain = (v) => JSON.parse(JSON.stringify(v)); // as the page gets it
const rowOf = (sign) => ({ ...plain(sign), wall2d_ms: null, wall3d_ms: null });
async function answer(w, sign, options = {}) {
    running = w.visitors.filter((v) => !v.lost && !v.limit && v.sign !== sign && v.t <= options.until && v.t + ANSWER_MS > options.until);
    return plain(await past.around(`t${sign.id}-${sign.received_at.getTime()}`, { ask: database(w, sign, options), now: () => START + 3 * DAY, keep: () => ({ database: 30, kiosk: 30, walk: 8, snap: 8, faults: 90 }) }));
}
const whole = new Map(), withAll = async (w, sign) => { if (!whole.has(sign)) whole.set(sign, await answer(w, sign)); return whole.get(sign); }; // read once for all three rules
// the first part. Its folded line for a usual day (one) speaks about the hour after too, so it is checked with the numbers below
const partOf = (sign, around) => { const part = plain(page.past.parts(rowOf(sign), around)[0]); delete part.one; return part; }, linesOf = (sign, around) => partOf(sign, around).lines; // the first part

const worlds = Array.from({ length: KIOSKS }, (_, i) => kiosk(i + 1)), all = worlds.flatMap((w, i) => w.signOffs.map((sign) => ({ w, sign, name: `kiosk ${i + 1}, sign off ${sign.id} at ${iso(sign.received_at)}` })));
// "No fault was open then." is told weaker when one was found later that had begun by then. That is all that later rows may change.
// Without the snapshot nobody knows whether fault alarms were on, and then it is only that none is recorded
const NONE_OPEN = 'No fault was open then.', NONE_KNOWN = 'No open fault was known by then.', NONE_RECORDED = 'No fault is recorded as open then.', NONE_SHORT = /^no fault (was open( any more)?|is recorded as (still )?open)/;

test('what the sheet calls known then does not change with anything that came later', async () => {
    let faults = 0, later = 0, weaker = 0;
    for (const { w, sign, name } of all) {
        const T = sign.received_at.getTime() + 75, whole = partOf(sign, await withAll(w, sign)), early = partOf(sign, await answer(w, sign, { until: T })), full = whole.lines, then = early.lines;
        // the weaker sentence has one reason: a fault that was written down later and had begun by then. An outage that was over for 15 minutes is none
        const long = (e) => w.events.some((x) => x.fault === e.fault && x.detail.reason === 'database-back' && x.t <= T - 15 * MIN), found = w.events.filter((e) => ['opened', 'reopened'].includes(e.type) && rounded(e.look) > T && !long(e));
        const begun = found.some((e) => (e.fault.starts.find((s) => s.look === e.look) || { began: e.t }).began <= T);
        assert.ok(!begun || !full.some((l) => [NONE_OPEN, NONE_RECORDED].includes(l.text)), `${name}: a fault had begun and was found later, but the sheet says that none was open`);
        full.forEach((l, i) => { if (begun && l.text === NONE_KNOWN && [NONE_OPEN, NONE_RECORDED].includes((then[i] || {}).text)) { weaker++; l.text = then[i].text; } });
        // its title in one line has the same one change
        if (begun && NONE_SHORT.test(early.short)) early.short = early.short.replace(NONE_SHORT, 'no open fault was known');
        assert.deepEqual(whole, early, name);
        faults += then.filter((l) => l.id).length;
        later += w.events.filter((e) => e.look > T).length;
    }
    assert.ok(faults > 100 && later > 1000 && weaker > 10, `the kiosks show it: ${faults} faults were known, ${later} entries came later, ${weaker} times one was found later`);
});

test('whether a fault that was found later was there at the sign off is never told wrong', async () => {
    const count = { yes: 0, no: 0, open: 0 };
    for (const { w, sign, name } of all) {
        const { moment, data } = await withAll(w, sign), T = moment.at;
        for (const inc of data.incidents) for (const s of inc.stretches.filter((x) => x.past || x.from > T)) {
            const key = inc.detector === 'tablets' ? 'tablet' : inc.subject, own = Number.isFinite(s.began) && w.truth[key].find(([from, to]) => s.began >= from - 5 * SEC && s.began <= to + 5 * SEC);
            if (s.during === null || s.during === undefined) { count.open++; continue; }
            assert.ok(own, `${name}: ${key} has a beginning without a fault`);
            const there = T >= own[0] && T < own[1];
            assert.equal(s.during, there, `${name}: ${key}, found at ${iso(s.from)}, began ${iso(own[0])} and ended ${iso(own[1])}`);
            count[there ? 'yes' : 'no']++;
        }
    }
    assert.ok(count.yes > 5 && count.no > 100, `both answers come: ${JSON.stringify(count)}`);
});

test('the other sign offs that were not saved are the ones of the made up kiosk, and "no fault" for both parts is so', async () => {
    const count = { before: 0, after: 0, amber: 0, usual: 0 };
    for (const { w, sign, name } of all) {
        const around = await withAll(w, sign), { before, after } = around.data.others, T = around.moment.at, end = T + HOUR;
        const real = w.visitors.filter((v) => !v.limit), others = real.filter((v) => v.sign !== sign), then = others.filter((v) => v.t + ANSWER_MS <= T), later = others.filter((v) => v.t + ANSWER_MS > T && v.t <= end);
        const row = then.length - 1 - then.findLastIndex((v) => v.saved), missed = later.filter((v) => !v.saved).length;
        assert.deepEqual([before.n, after.n], [row, missed], name);
        // amber: three in a row, with this sign off among them, and one of the part itself
        const three = (part, list) => { const runs = [[]]; for (const v of list) if (v.saved) runs.push([]); else runs[runs.length - 1].push(v); return runs.some((run) => run.length >= 3 && run.some((v) => part.includes(v))); };
        assert.deepEqual([before.warns, after.warns], [three(row ? then.slice(-row) : [], real.filter((v) => v.t + ANSWER_MS <= T)), three(later, real.filter((v) => v.t <= end))], name);
        const [first, second] = page.past.parts(rowOf(sign), around), { one } = first;
        for (const [part, n] of [[first, row], [second, missed]]) assert.ok(n ? !/no (open |other )?fault/.test(part.short) && /sign offs? (before it )?(was|were) not saved/.test(part.short) && (n === 1 || part.short.includes(`${n} `)) : !/sign offs? .*not saved/.test(part.short.replace('this sign off was not saved', '')), `${name}, ${n}: ${part.short}`);
        if (one) { // the folded line of a usual day speaks about both parts
            count.usual++;
            const known = w.faults.some((f) => { const e = w.events.filter((x) => x.fault === f && x.type !== 'verdict' && x.look <= T).pop(); return e && e.type !== 'resolved'; }), found = w.events.some((e) => ['opened', 'reopened'].includes(e.type) && e.look > T && e.t <= end);
            const failed = w.health.some((r) => r.t > T && r.t <= end && r.status === 'down') || w.walks.some((r) => r.t > T && r.t <= end && r.steps.some((s) => s.state === 'down'));
            assert.deepEqual([known, found, failed, row, missed], [false, false, false, 0, 0], `${name}: ${one}`);
        }
        count.before += row > 0; count.after += missed > 0; count.amber += before.warns + after.warns;
    }
    assert.ok(count.before > 60 && count.after > 200 && count.amber > 60 && count.usual > 5, `all of it comes: ${JSON.stringify(count)}`);
});

test('a read that fails is told, and never becomes a sentence that is not so', async () => {
    const sentences = (l) => l.text.split(/(?<=\.) /), CLOSED = 'The checks had not found it any more.';
    let told = 0, titles = 0;
    for (const { w, sign, name } of all.filter((_, i) => i % 6 === 0)) {
        const usual = linesOf(sign, await withAll(w, sign)), none = usual.some((l) => [NONE_OPEN, NONE_KNOWN, NONE_RECORDED].includes(l.text));
        for (const broken of ['FROM health_check_results WHERE check_key IN', 'state, run_trigger', 'step_detail IS NOT NULL', 'FROM maintenance_snapshots', 'FROM incidents', 'FROM incident_events', 'FROM reliability_episodes', 'received_at <= ?', 'FROM feedback f LEFT JOIN']) {
            const { lines, short } = partOf(sign, await answer(w, sign, { broken }));
            // the title: "no fault" only where all rows show no open one either, and never without a word about the read when a whole line could not be read
            if (/^no (open )?fault/.test(short)) { assert.ok(!usual.some((l) => l.id && l.text.startsWith('Open since')), `${name}, without ${broken}: ${short}`); assert.ok(/be read/.test(short) || !lines.some((l) => l.tone === 'none' && /could not be read/.test(l.text)), `${name}, without ${broken}, nothing about the read: ${short}`); titles++; }
            for (const l of lines) for (const text of sentences(l)) {
                const own = usual.filter((k) => k.label === l.label && k.id === l.id).flatMap(sentences);
                if (/could not be read/.test(text)) { told++; continue; }
                // weaker, and still so: that none was known, and who closed a fault without what its checks had found
                const weaker = (none && (text === NONE_KNOWN || (text === NONE_RECORDED && !own.includes(NONE_KNOWN)))) || (own.includes(CLOSED) && own.includes(text.replace(' by the kiosk itself.', '.')));
                assert.ok(own.includes(text) || weaker, `${name}, without ${broken}: ${l.label}: ${text}`);
            }
            assert.ok(!usual.some((l) => l.label === 'Sign offs') || lines.some((l) => l.label === 'Sign offs'), `${name}, without ${broken}: the sign offs before it are missing without a word`);
            const gone = usual.filter((l) => l.id && !lines.some((k) => k.id === l.id));
            assert.ok(!gone.length || lines.some((l) => l.label === 'Faults' && /could not be read/.test(l.text)), `${name}, without ${broken}: a fault is missing without a word`);
        }
    }
    assert.ok(told > 300 && titles > 100, `${told} sentences say that something could not be read, ${titles} titles say that no fault was known`);
});
// <Jun Kai end>
