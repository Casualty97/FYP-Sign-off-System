// Owner: Role 3, Jun Kai.
// A moment of the live twin's playback shows only what was there up to that moment: the feedback, its email and its leaf,
// the words of a fault, the visitor path check and the load of the server PC. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..', '..');
const read = (name) => fs.readFileSync(path.join(ROOT, 'frontend', 'admin', 'js', `${name}.js`), 'utf8').replace(/\r\n/g, '\n');
const ms = (v) => { const t = Date.parse(v); return Number.isFinite(t) ? t : null; };
const page = vm.createContext({ console, maintenanceDependencies: require('../../backend/features/maintenance/dependencies'), miMs: ms, setInterval() {}, addEventListener() {}, incidentsPageOpen: () => false, incidentText: String,
    document: { addEventListener() {}, getElementById: () => null, querySelector: () => null } });
vm.runInContext(`${['maintenanceVerdict', 'maintenanceTwinPlan', 'maintenancePlayback', 'signOffWords', 'maintenanceSubmissions', 'maintenanceIncidents'].map(read).join('\n;\n')}
    ;globalThis.out = { pb: maintenancePlayback, plan: maintenanceTwinPlan, rfDotItem, verdict: maintenanceVerdict, tones: mtIncidentTones };`, page);
const { pb, plan, rfDotItem, verdict, tones } = page.out;
const plain = (v) => JSON.parse(JSON.stringify(v));

const SEC = 1000, MIN = 60 * SEC;
const T = Date.parse('2026-12-18T02:30:00Z'); // the stop, 10:30 am in Singapore
const iso = (t) => new Date(t).toISOString();

// ---- the feedback of a stop ----

test('a stop has the feedback from after the stop before it up to itself, and the last stop only counts what came later', () => {
    const points = [T, T + 5 * MIN, T + 10 * MIN], from = T - 30 * MIN;
    const data = { from, journeys: [T - 31 * MIN, from, T, T + 1, T + 10 * MIN, T + 10 * MIN + 1, T + 13 * MIN].map((t, id) => ({ id, t })) };
    const at = (i) => { const r = plain(pb.journeysAt(data, points, points[i])); return [r.items.map((j) => j.id), r.from, r.to, r.later]; };
    assert.deepEqual(at(0), [[1, 2], from, T, 0], 'the first stop begins with the stretch that was loaded');
    assert.deepEqual(at(1), [[3], T + 1, T + 5 * MIN, 0], 'one that came at a stop itself belongs to that stop only');
    assert.deepEqual(at(2), [[4], T + 5 * MIN + 1, T + 10 * MIN, 2]);
    // the read stopped at its limit, so nobody knows how many came later
    assert.equal(pb.journeysAt({ ...data, journeysCut: T + 13 * MIN }, points, T + 10 * MIN).later, null);
});

test('the line about the feedback names what came in after the last stop, and never as none what was not counted', () => {
    const say = (more, t = T, points = [T - 5 * MIN, T]) => { const data = { from: T - 60 * MIN, ...more }; return pb.journeysSay(data, pb.journeysAt(data, points, t)); };
    const some = (...times) => ({ journeys: times.map((t, id) => ({ id, t })) });
    assert.equal(say(some(T - 1, T + 1, T + 2)), '1 feedback since the moment before, 2 more came in after this moment');
    assert.equal(say(some(T + 1)), '1 feedback came in after this moment');
    assert.equal(say(some(T - 4, T - 3, T - 2, T - 1)), '4 feedback since the moment before, the last 3 play');
    assert.equal(say(some(T - 6 * MIN), T - 5 * MIN), '1 feedback since the start of this stretch');
    assert.equal(say(some(T - 9 * MIN)), '');
    assert.equal(say({ ...some(T + 1), journeysCut: T + 1 }), 'what feedback came in after this moment was not counted');
    assert.equal(say({ journeys: [] }), 'No feedback was recorded in this stretch');
    assert.equal(say({ journeys: null }), 'Feedback could not be read');
    assert.match(say({ ...some(T - 1), journeysCut: T - 1 }), /^Too much feedback/);
});

// ---- its dots ----

// arrived 20 s before the stop, and answered 75 ms later
const row = (more = {}) => ({ id: 41, feedback_id: 41, server: 'main', outcome: 'saved', received_at: iso(T - 20 * SEC), line_ms: 5, gate_ms: 2, save_ms: 60, reply_ms: 8,
    committed_at: iso(T - 20 * SEC + 67), email_state: 'sent', email_ms: 4000, wall2d_ms: null, wall3d_ms: 6000, ...more });
const chip = (more, until = T) => { const [d] = plan.past([rfDotItem(row(more))], '', until); return [d.end.text, ...d.after.map((a) => a.text)].join(', '); };

test('a dot shows the email and the walls only when they had ended by the stop', () => {
    assert.equal(chip({}), 'Saved · 75 ms, Email sent · 4.0 s, 3D wall loaded it · 6.0 s');
    assert.equal(chip({ email_ms: 40 * SEC, wall3d_ms: 70 * SEC }), 'Saved · 75 ms, Email on its way');
    assert.equal(chip({ email_state: 'failed', email_ms: 40 * SEC, wall3d_ms: null }), 'Saved · 75 ms, Email on its way');
    assert.equal(chip({ email_state: 'failed', wall3d_ms: null }), 'Saved · 75 ms, Email failed · 4.0 s');
    // the email starts after the answer: it ends at the stop itself, and 1 ms after it
    assert.equal(chip({ email_ms: 20 * SEC - 75, wall3d_ms: null }), 'Saved · 75 ms, Email sent · 20 s');
    assert.equal(chip({ email_ms: 20 * SEC - 74, wall3d_ms: null }), 'Saved · 75 ms, Email on its way');
    // the wall can have the leaf before the server knows of the save
    assert.equal(chip({ email_state: null, wall3d_ms: -5 }), 'Saved · 75 ms, 3D wall loaded it');
});

test('a dot at a stop reads the same while the email is still going and a day later, and says less about one without a time', () => {
    const going = { email_state: 'queued', email_ms: null, wall3d_ms: null };
    assert.equal(chip(going), chip({ email_ms: 40 * SEC, wall3d_ms: null }));
    // it began 75 ms after the arrival at T - 20 s, and no try lasts longer than EMAIL_TRY_MS: then its end was never recorded
    const over = T - 20 * SEC + 75 + require('../../backend/features/email/service').EMAIL_TRY_MS;
    assert.deepEqual([chip(going, over - 1), chip(going, over)], ['Saved · 75 ms, Email on its way', 'Saved · 75 ms']);
    // the visitor did not get the answer, and tapped again some minutes later: only then the email went out
    for (const outcome of ['error', 'save_unknown', 'client_gone', 'saved_late']) for (const mail of [{}, { email_state: 'failed' }, going]) for (const until of [T, T + 60 * MIN]) {
        assert.doesNotMatch(chip({ outcome, ...mail }, until), /Email/, 'when it began is not recorded');
    }
    assert.equal(chip({ email_ms: null, wall3d_ms: null }), 'Saved · 75 ms');
    assert.equal(chip({ email_state: 'none', email_ms: null, wall3d_ms: null }), 'Saved · 75 ms');
    assert.equal(chip({ committed_at: null, email_state: null }), 'Saved · 75 ms', 'a wall time without the time of the save');
});

test('a save that was still going on at the stop is not told as saved', () => {
    const slow = { save_ms: 38 * SEC, committed_at: iso(T + 18 * SEC) };
    assert.equal(chip(slow), 'No answer by then');
    const [dot] = plan.past([rfDotItem(row({ ...slow, line_ms: 500 }))], '', T);
    assert.deepEqual(plain([dot.steps.map((s) => s.text), dot.end.tone, dot.end.at]), [['Line of saves · 500 ms'], 'off', 'server'], 'only the steps that had ended');
    assert.equal(chip({ outcome: 'error', feedback_id: null, committed_at: null, save_ms: 38 * SEC, email_state: null, wall3d_ms: null }), 'No answer by then');
    assert.equal(chip({ save_ms: 19 * SEC, reply_ms: 9 * SEC, committed_at: iso(T - SEC) }), 'Saved', 'saved, and the answer had not gone out');
});

test('a visitor whose screen left, and a row without its times, say less and never more', () => {
    const left = { reply_ms: null, email_state: null, wall3d_ms: null };
    const gone = { ...left, outcome: 'client_gone', feedback_id: null, save_ms: null, committed_at: null };
    const late = (at) => ({ ...left, outcome: 'saved_late', save_ms: at - T + 20 * SEC, committed_at: iso(at) });
    // the late save replaces the row of the screen that left, and the stop before it reads as it did
    assert.deepEqual([chip(gone), chip(late(T + 70 * SEC)), chip(late(T - SEC))], ['No answer by then', 'No answer by then', 'Saved late']);
    assert.equal(chip({ ...left, outcome: 'client_gone' }), 'Saved');
    assert.equal(chip({ ...left, outcome: 'error' }), 'Saved', 'and an error at a time that nobody knows');
    assert.equal(chip({ ...left, outcome: 'client_gone', committed_at: iso(T + SEC), save_ms: 21 * SEC }), 'No answer by then');
    assert.equal(chip({ ...left, outcome: 'daily_limit', feedback_id: null, committed_at: null }), 'Daily limit');
    assert.equal(chip({ ...left, outcome: 'error', feedback_id: null, line_ms: null, gate_ms: null, save_ms: null, committed_at: null }), 'When it ended is not recorded');
    assert.equal(chip({ ...left, email_state: 'sent', email_ms: 4000 }), 'Saved, Email sent · 4.0 s', 'without the time of the answer it counts from the save');
});

test('the dots of now keep all they know', () => {
    const live = plan.replay(rfDotItem(row({ email_ms: 40 * SEC, wall3d_ms: 70 * SEC })))[0];
    assert.deepEqual(plain(live.after.map((a) => a.text)), ['Email sent · 40 s', '3D wall loaded it · 1 min 10 s']);
    assert.deepEqual(plain(plan.replay(rfDotItem(row({ email_state: 'queued', wall3d_ms: null })))[0].after), []);
    // the page hands the stop over with the dots
    const code = /function mtPlayDots\([\s\S]*?\n\}/.exec(read('maintenance'))[0], asked = [];
    const my = { t: T, data: {}, stops: [T] };
    const ctx = vm.createContext({ console, MT_PLAY_DOTS: 3, mt: { play: my, twin: { pulse() {} } }, rfDotItem: () => ({ receivedAt: T }), maintenancePlayback: { journeysAt: () => ({ items: [{}] }) }, maintenanceTwinPlan: { past: (items, label, until) => { asked.push(until); return []; } } });
    vm.runInContext(code, ctx);
    ctx.mtPlayDots(my, T);
    assert.deepEqual(asked, [T]);
});

test('a dot of a past moment is not called slower than usual, also after somebody opened its journey', () => {
    const slow = (s) => ({ ...s, slow: true }), item = rfDotItem(row());
    const [d] = plan.past([{ ...item, stages: item.stages.map(slow), email: slow(item.email), walls: item.walls.map(slow) }], '', T);
    const said = [...d.steps, ...d.after].map((s) => [s.text, s.tone]);
    assert.ok(said.length > 3);
    assert.deepEqual(said.filter(([text, tone]) => /slower/.test(text) || tone !== 'go'), []);
});

// ---- the faults ----

const fault = (more) => ({ id: 5, detector: 'services', kind: 'slow', subject: 'database', severity: 'critical', title: 'Database slow: 4200 ms', openedAt: T - 4 * MIN, closedAt: T + 30 * MIN, verdict: null, verdictAt: null, ...more });
const told = (inc, t) => plain(pb.stateAt({ incidents: [inc] }, t).incidents.map((i) => [i.title, i.severity]));

test('a fault has the title of its opening and was as bad as it had become by then', () => {
    const inc = fault({ spans: [[T - 4 * MIN, T + 30 * MIN], [T + 60 * MIN, null]], stretches: [
        { from: T - 4 * MIN, to: T + 30 * MIN, title: 'Database slow: 640 ms', severity: 'info', worse: [{ at: T + 2 * MIN, severity: 'warn' }, { at: T + 8 * MIN, severity: 'critical' }] },
        { from: T + 60 * MIN, to: null, title: 'Database slow: 900 ms', severity: 'warn' }] });
    assert.deepEqual([T, T + 2 * MIN, T + 8 * MIN - 1, T + 8 * MIN, T + 61 * MIN].map((t) => told(inc, t)[0].join()),
        ['Database slow: 640 ms,info', 'Database slow: 640 ms,warn', 'Database slow: 640 ms,warn', 'Database slow: 640 ms,critical', 'Database slow: 900 ms,warn']);
    assert.deepEqual(told(inc, T + 45 * MIN), [], 'closed between the two');
    // an outage that could only be written down after the next opening stands last in the list
    const late = fault({ spans: [[T - 60 * MIN, T - 50 * MIN], [T - 4 * MIN, null]], stretches: [{ from: T - 4 * MIN, to: null, title: 'Now open', severity: 'warn' }, { from: T - 60 * MIN, to: T - 50 * MIN, title: 'Outage', severity: 'critical', past: true, foundAt: null }] });
    assert.deepEqual([told(late, T), told(late, T - 55 * MIN)], [[['Now open', 'warn']], [['Outage', 'critical']]]);
    // the fault of a step of the visitor path as well
    const step = fault({ detector: 'path', kind: 'fault', subject: 'db', stretches: [{ from: T - 4 * MIN, to: null, title: 'Database step slow', severity: 'warn' }] });
    assert.deepEqual(plain(pb.stateAt({ incidents: [step] }, T).o.faults.map((f) => [f.title, f.severity])), [['Database step slow', 'warn']]);
});

test('without the words of then a fault stays on the twin and its entry says that the title is the one of today', () => {
    const name = (inc) => pb.faultName(pb.stateAt({ incidents: [inc] }, T).incidents[0]);
    for (const more of [{}, { stretches: [] }, { stretches: [{ from: T - 4 * MIN, to: null, title: null, severity: 'warn' }] }, { stretches: [{ from: T - 4 * MIN, to: null, title: 'Database slow', severity: null }] }]) {
        assert.deepEqual(told(fault(more), T), [['Database slow: 4200 ms', 'critical']]);
        assert.equal(name(fault(more)), 'Title as it is today: Database slow: 4200 ms');
    }
    assert.equal(name(fault({ stretches: [{ from: T - 4 * MIN, to: null, title: 'Database slow: 640 ms', severity: 'warn' }] })), 'When it opened: Database slow: 640 ms');
    // the parts of the twin get the same words
    let seen = null;
    pb.model({ incidents: [fault()] }, T, { tones: (nodes, open) => { seen = open.map((i) => i.title).join(); } });
    assert.equal(seen, 'Title as it is today: Database slow: 4200 ms');
});

test('a fault that grew says from when its words are', () => {
    const inc = fault({ stretches: [{ from: T - 4 * MIN, to: null, title: 'Tablet offline for 11 min', severity: 'info', worse: [
        { at: T + 2 * MIN, severity: 'warn', title: 'Tablet offline for 17 min' }, { at: T + 8 * MIN, severity: 'high' }, { at: T + 26 * 60 * MIN, severity: 'critical', title: 'Tablet offline for a day' }] }], closedAt: null });
    const name = (t) => pb.faultName(pb.stateAt({ incidents: [inc] }, t).incidents[0]);
    assert.equal(name(T + 2 * MIN - 1), 'When it opened: Tablet offline for 11 min');
    for (const m of [2, 8, 600]) assert.match(name(T + m * MIN), /^At \d+:32 [ap]m: Tablet offline for 17 min$/i, 'an event without a title keeps the words before it');
    assert.match(name(T + 27 * 60 * MIN), /^Sat \d+:30 [ap]m: Tablet offline for a day$/i, 'on another day');
});

test('the row says when its fault was not open at the stop', () => {
    const spans = [[T - 30 * MIN, T - 20 * MIN], [T - 4 * MIN, T + 30 * MIN]];
    const inc = fault({ spans, stretches: spans.map(([from, to], i) => ({ from, to, title: 'Slow ' + i, severity: 'warn' })) }), data = { incidents: [inc] };
    const pin = pb.stateAt(data, T).incidents[0], name = (t, p = pin) => pb.faultName(pb.pinAt(data, p, t));
    assert.deepEqual([T - 4 * MIN - 1, T - 4 * MIN, T + 30 * MIN - 1, T + 30 * MIN].map((t) => name(t)), ['Not open then: Slow 1', 'When it opened: Slow 1', 'When it opened: Slow 1', 'Not open then: Slow 1']);
    assert.equal(name(T - 25 * MIN), 'When it opened: Slow 1', 'open then, as an earlier stretch of the same fault');
    // loaded again without its events, the row alone is one long stretch: the chosen one stays as it was
    const bare = { incidents: [fault({ openedAt: T - 30 * MIN })] };
    assert.equal(pb.pinAt(bare, pin, T).openedAt, pin.openedAt);
});

test('an outage that was written down afterwards stays on the twin and says when it was written down', () => {
    const outage = (foundAt) => fault({ kind: 'down', stretches: [{ from: T - 4 * MIN, to: T + 30 * MIN, title: 'Database down for 34 min', severity: 'critical', past: true, foundAt }] });
    const name = (inc) => pb.faultName(pb.stateAt({ incidents: [inc] }, T).incidents[0]);
    assert.match(name(outage(T + 30 * MIN)), /^Written down at \d+:00 [ap]m: Database down for 34 min$/i);
    assert.match(name(outage(T + 26 * 60 * MIN)), /^Written down \w{3}.* \d+:30 [ap]m: Database/i, 'on another day');
    assert.equal(name(outage(null)), 'Written down later (time not recorded): Database down for 34 min');
    // the row of the three stops shows these words
    const code = /function mtPlayStopsShow\([\s\S]*?\n\}/.exec(read('maintenance'))[0], P = { inc: { querySelector: () => null }, incName: {} };
    const ctx = vm.createContext({ mt: { el: { play: P } }, mtPlayNow: () => T, MT_STOP_WHY: {}, maintenancePlayback: pb });
    vm.runInContext(code, ctx);
    ctx.mtPlayStopsShow({ data: {}, pin: pb.stateAt({ incidents: [outage(null)] }, T).incidents[0] });
    assert.deepEqual([P.incName.textContent, P.incName.title], Array(2).fill('Written down later (time not recorded): Database down for 34 min'));
});

test('a wall that loaded its leaves up to the snapshot is not away at a stop some minutes after it', () => {
    const tree = (loaded, snap) => pb.model({ snaps: [{ t: snap, tablets: null, open: true, display: '3d', walls: { '2d': null, '3d': { watching_since: null, last_load_at: iso(loaded) } } }] }, T).twin.parts.tree.sub;
    assert.equal(tree(T - 250 * SEC, T - 240 * SEC), 'Screen open');
    assert.match(tree(T - 450 * SEC, T - 240 * SEC), /^No screen since /, 'away already when the snapshot was taken');
});

// ---- the visitor path check ----

test('a visitor path check counts from the end of its last step', () => {
    const steps = [{ key: 'db', state: 'down' }], older = { t: T - 5 * MIN, known: T - 5 * MIN + SEC, state: 'ok', steps }, walk = { t: T, known: T + 9 * SEC, state: 'down', steps };
    const data = { from: T - 60 * MIN, to: T + 60 * MIN, walks: [older, walk], health: [], snaps: [{ t: T - 5 * MIN }, { t: T + 12 * SEC }] };
    const state = (t) => pb.stateAt(data, t).o.state;
    assert.deepEqual([state(T), state(T + 9 * SEC - 1), state(T + 9 * SEC)], ['ok', 'ok', 'down']);
    assert.deepEqual(plain(pb.stops({ walks: data.walks }, T - 60 * MIN, T + 60 * MIN)), [T - 5 * MIN + SEC, T + 9 * SEC], 'the slider stops where the answer was there');
    // a block of the timeline holds the checks that began in it, and the slider goes to where the answer was there
    assert.equal(pb.worst(data, T - 3 * MIN, T + 5 * SEC), T + 9 * SEC);
    // an incident that closed before the answer was there did not have this failure in it
    const peak = (closedAt) => pb.incidentStops(data, fault({ openedAt: T - 5 * MIN, closedAt }), T + 60 * MIN).find((s) => s.key === 'worst').want;
    assert.deepEqual([peak(T + 5 * SEC), peak(T + 15 * SEC)], [T - 5 * MIN + SEC, T + 9 * SEC]);
});

// ---- what the server sends ----

const DB = require.resolve('../../backend/core/db'), PLAYBACK = require.resolve('../../backend/features/maintenance/playback');
// the answer of load() with these rows. The events are filtered as the database would, by the types in the statement
async function loaded({ events = [], incidents = [5], walks = [], detail = [], load = [], health = [], row = null }, options) {
    const had = require.cache[DB], asked = [];
    const answer = (sql, params) => {
        if (sql.includes('FROM incidents') && row) return [{ ...row, evidence: undefined, state: /JSON_EXTRACT\(evidence, ["']\$\.state["']\)\) AS state/.test(sql) && row.evidence ? row.evidence.state : null }];
        if (sql.includes('FROM incidents')) return incidents.map((id) => ({ id, detector: 'services', kind: 'slow', subject: 'database', severity: 'critical', title: 'Database slow: 4200 ms', opened: T, closed: null }));
        if (sql.includes('incident_events')) { asked.push([sql, params]); return events.filter((e) => new RegExp(`'${e.type}'`).test(sql)); }
        if (sql.includes('step_detail IS NOT NULL')) return detail;
        if (sql.includes('health_check_results')) return health;
        return sql.includes('FROM maintenance_checks') ? walks : sql.includes('hardware_samples') ? load.map((r) => (/MAX\(sampled_at\)/.test(sql) ? r : { ...r, last: null })) : [];
    };
    require.cache[DB] = { id: DB, filename: DB, loaded: true, exports: { all: (sql, params, done) => done(null, answer(sql, params)) } };
    delete require.cache[PLAYBACK];
    try {
        return { ...await require(PLAYBACK).load(T - 60 * MIN, T + 60 * MIN, { journeys: async () => [], ...options }), asked };
    } finally {
        delete require.cache[PLAYBACK];
        if (had) require.cache[DB] = had; else delete require.cache[DB];
    }
}
let nextId = 1;
const event = (type, m, detail) => ({ id: nextId++, incident_id: 5, t: T + m * MIN, type, detail });

test('the server sends what the events said each time a fault was open, whether the column comes as text or as an object', async () => {
    const events = [event('opened', 0, { title: 'Database slow: 640 ms', severity: 'warn' }), event('severity', 6, null), event('severity', 7, { to: 'high' }), event('severity', 8, { from: 'high', to: 'critical', title: 'Database slow: 4200 ms' }), event('resolved', 10, { auto: true }), event('reopened', 20, { title: 'Database slow: 900 ms', severity: 'warn' })];
    const want = [{ from: T, to: T + 10 * MIN, title: 'Database slow: 640 ms', severity: 'warn', worse: [{ at: T + 7 * MIN, severity: 'high' }, { at: T + 8 * MIN, severity: 'critical', title: 'Database slow: 4200 ms' }] }, { from: T + 20 * MIN, to: null, title: 'Database slow: 900 ms', severity: 'warn' }];
    for (const rows of [events, events.map((e) => ({ ...e, detail: JSON.stringify(e.detail) }))]) {
        const { incidents: [inc], asked } = await loaded({ events: rows });
        assert.deepEqual([inc.stretches, inc.spans], [want, [[T, T + 10 * MIN], [T + 20 * MIN, null]]]);
        assert.match(asked[0][0], /JSON_REMOVE\(detail, '\$\.by', '\$\.note'\)/, 'who closed it and what they wrote is not read');
    }
});

test('an outage that began before the closing written before it has its own words', async () => {
    const [a, b, c, d] = [event('opened', 0, { title: 'Slow', severity: 'warn' }), event('resolved', 5, {}), event('reopened', 3, { title: 'Outage', severity: 'critical', past: true }), event('resolved', 10, { reason: 'database-back' })];
    const { stretches } = (await loaded({ events: [a, c, b, d, event('resolved', 12, {})] })).incidents[0]; // in the order of their times, as the database sends them
    assert.deepEqual(stretches.map((s) => [s.title, s.from - T, s.to - T]), [['Slow', 0, 5 * MIN], ['Outage', 3 * MIN, 10 * MIN]]);
});

test('events that cannot be read, that reach the limit or that hold no title leave a fault its row', async () => {
    const own = ({ incidents }, i = 0) => [incidents.length, incidents[i].title, incidents[i].openedAt, incidents[i].stretches && incidents[i].stretches[0].title];
    assert.deepEqual(own(await loaded({}, { readEpisodes: async () => { throw new Error('no table'); } })), [1, 'Database slow: 4200 ms', T, undefined]);
    assert.deepEqual(own(await loaded({ events: [event('opened', 0, null)] })), [1, 'Database slow: 4200 ms', T, null]);
    const many = Array.from({ length: 10000 }, (_, i) => ({ ...event(i ? 'severity' : 'opened', 0, { title: 'then', severity: 'warn', to: 'critical' }), incident_id: 6 }));
    const full = await loaded({ incidents: [5, 6], events: [event('opened', 0, { title: 'Database slow: 640 ms', severity: 'warn' }), ...many].slice(0, 10000) });
    assert.deepEqual([own(full), own(full, 1), full.capped], [[2, 'Database slow: 4200 ms', T, 'Database slow: 640 ms'], [2, 'Database slow: 4200 ms', T, undefined], true], 'the last one read may miss some of its events');
});

test('an outage was written down when the database answered again, and a restart at a time that no event holds', async () => {
    const found = async (closing) => (await loaded({ events: [event('opened', 0, { title: 'Database down', severity: 'critical', past: true }), event('resolved', 8, closing)] })).incidents[0].stretches[0];
    const outage = await found({ auto: true, reason: 'database-back' });
    assert.deepEqual([outage.past, outage.foundAt], [true, T + 8 * MIN]);
    assert.equal((await found({ auto: true, reason: 'database-back', endKnown: false, answeredBy: iso(T + 40 * MIN) })).foundAt, T + 40 * MIN);
    assert.equal((await found({ auto: true, reason: 'database-back', endKnown: false, answeredBy: null })).foundAt, null);
    for (const reason of ['starter-restart', 'update-put-back', undefined]) assert.equal((await found({ auto: true, reason })).foundAt, null);
});

test('the answer of a visitor path check was there after its steps', async () => {
    const known = async (steps, detail) => (await loaded({ walks: [{ t: T, state: 'ok', run_trigger: 'timer', steps }], detail: detail ? [{ t: T, step_detail: JSON.stringify(detail) }] : [] })).walks[0].known - T;
    assert.equal(await known('db:ok,save:ok', [{ key: 'db', ms: 20 }, { key: 'save', ms: 400 }]), 420);
    // a step without a time gave its answer at once or never ran. One that is down had no answer until its limit
    assert.equal(await known('db:down,questions:skipped,save:skipped,mail:ok', [{ key: 'db', ms: null }, { key: 'questions', ms: null }, { key: 'save', ms: null }, { key: 'mail', ms: null }]), 6 * SEC);
    assert.equal(await known('db:ok,save:down', [{ key: 'db', ms: 20 }, { key: 'save', ms: null }]), 20 + 15 * SEC);
    assert.equal(await known('db:ok,questions:skipped,save:ok'), 21 * SEC, 'no times were kept with this check');
    // the photo folders are tried beside the save for up to 5 s, and only the time of the save is kept
    for (const [ran, all] of [[400, 6 * SEC], [null, 6 * SEC], [7000, 7 * SEC]]) assert.equal(await known('save:warn,mail:warn', [{ key: 'save', ms: ran }, { key: 'mail', ms: null }]), all);
});

// ---- a fault of the photo folders belongs to the server PC, and one of the save to the database ----

const { createEngine, memoryStore } = require('../../backend/features/aiops/incidents');
const checksLog = require('../../backend/features/maintenance/checksLog');
const PHOTO = { state: 'warn', summary: 'A photo could not be saved', detail: { photo: 'the disk is full' } };
const SAVE = { ok: { state: 'ok', summary: 'Saved' }, photo: PHOTO, down: { state: 'down', summary: 'The database refused it' }, off: { state: 'warn', summary: 'Switched off in the settings' }, skipped: { state: 'skipped', summary: 'Not checked' } };
const DETECTORS = Object.fromEntries(['spike', 'timeOfDay', 'drift', 'disk', 'services', 'tablets', 'logs', 'path'].map((key) => [key, { enabled: key === 'path', sensitivity: 3 }]));
const noCount = (title) => title.replace(/ \(\d+ .*\)$/, '');
const boxes = (nodes) => ['pc', 'database'].map((k) => nodes[k].s + (nodes[k].s === 'ok' ? '' : ' ' + nodes[k].line)).join(' | ');

// A path check every 5 minutes with these save steps, looked at 40 s later by the real alarm code, and a health round 20 s
// after that. seen: what the live twin showed when each check had answered and after each health round. late: how many checks
// ran before the alarms were switched on
async function lived(steps, late = 0, sensitivity = 3) {
    let now = T;
    const runs = [], seen = [], health = [{ check_key: 'disk', t: T - MIN, status: 'ok', summary: '' }], store = memoryStore();
    const engine = createEngine({ store, now: () => new Date(now), settings: () => ({ clearAfterMinutes: 10, cooldownMinutes: 30, intervalSeconds: 60, detectors: { ...DETECTORS, path: { ...DETECTORS.path, sensitivity } } }),
        load: async () => ({ now, path: { runs, intervalSeconds: 300, lastRunAt: runs[runs.length - 1].at } }) });
    const look = async (t, looked) => {
        const open = await store.listOpen(), run = runs[runs.length - 1];
        const nodes = verdict.nodes({ lastRun: run, faults: [] }, [{ key: 'disk', status: 'ok', summary: '' }], t);
        // a check that passed since: the box goes by it, on the live page from the next look of the alarms on (miLook)
        for (const inc of open) {
            inc.over = run.steps[1].state === 'ok' && run.at > inc.opened_at;
            if (inc.over && looked) assert.equal(engine.lookOf(inc), 'gone');
        }
        tones(nodes, open);
        seen.push([t, boxes(nodes), ...open.map((inc) => noCount(inc.title) + ', ' + inc.severity)]);
    };
    for (const [i, name] of steps.entries()) {
        const at = T + 5 * i * MIN;
        const list = [{ key: 'db', state: 'ok', ms: 10, summary: 'ok' }, { key: 'save', ms: name === 'skipped' ? null : 90, ...SAVE[name] }];
        runs.push({ at: iso(at), state: SAVE[name].state, trigger: 'timer', steps: list });
        await look(at + (name === 'photo' || name === 'off' ? 6010 : name === 'skipped' ? 10 : 100));
        now = at + 40 * SEC;
        if (i >= late) await engine.tick();
        health.push({ check_key: 'disk', t: at + MIN, status: 'ok', summary: '' });
        await look(at + MIN, i >= late);
    }
    const [inc] = await store.list({ status: 'all' }), saved = runs.map((r) => ({ t: Date.parse(r.at), row: checksLog.rowOf(r), step_detail: checksLog.detailOf(r) }));
    return { seen, rows: {
        row: { ...inc, opened: Date.parse(inc.opened_at), closed: inc.resolved_at && Date.parse(inc.resolved_at) }, health,
        walks: saved.map((r) => ({ t: r.t, state: r.row[1], run_trigger: 'timer', steps: r.row[3] })), detail: saved,
        events: (await store.events(inc.id)).map((e) => ({ ...e, t: Date.parse(e.at) }))
    } };
}
// the same for a moment of the playback
const played = (data, t) => {
    let nodes;
    const words = pb.stateAt(data, t).incidents.map((inc) => pb.faultName(inc) + ', ' + inc.severity);
    pb.model(data, t, { tones: (n, list) => { tones(n, list); nodes = n; } });
    return [t, boxes(nodes), ...words.map((w) => w.replace(/^(When it opened|At [\d:]+ [ap]m): /i, '').replace(/ \(\d+ [a-z ]+\)/, ''))];
};
const cases = {
    'photos only': ['ok', 'photo', 'photo', 'photo', 'ok', 'ok', 'ok', 'ok'],
    'the save only': ['ok', 'down', 'down', 'down', 'ok', 'ok', 'ok', 'ok'],
    'photos, then the save': ['photo', 'photo', 'photo', 'photo', 'down', 'down', 'down', 'ok'],
    'the save, then photos': ['down', 'down', 'down', 'photo', 'photo', 'photo', 'photo', 'photo', 'ok', 'ok'],
    'there and back': ['photo', 'photo', 'photo', 'photo', 'down', 'down', 'photo', 'photo', 'photo', 'down', 'down', 'down', 'down', 'down'],
    'a check in between that says nothing about it': ['down', 'down', 'photo', 'off', 'photo', 'photo', 'skipped', 'photo', 'photo', 'ok'],
    'photos after it, then nothing is known': ['down', 'down', 'photo', 'photo', 'photo', 'photo', 'off', 'off', 'off', 'off', 'off', 'off'],
    'closed, and back for a shorter time': ['down', 'down', 'down', 'down', 'down', 'ok', 'ok', 'ok', 'down', 'down', 'photo', 'photo', 'photo', 'photo'],
    'alarms switched on late': ['photo', 'photo', 'photo', 'photo', 'photo', 'photo', 'down', 'down', 'photo', 'photo', 'photo', 'photo'],
    'closed and back': ['down', 'down', 'down', 'down', 'ok', 'ok', 'ok', 'photo', 'photo', 'photo', 'photo', 'down', 'down', 'photo', 'photo', 'photo']
};

for (const [name, steps] of Object.entries(cases)) test('the playback colours the box that the live twin coloured: ' + name, async () => {
    const { seen, rows } = await lived(steps, name === 'alarms switched on late' ? 5 : 0), data = await loaded(rows);
    const wrong = seen.map((live) => [live, plain(played(data, live[0]))]).filter(([live, then]) => JSON.stringify(live) !== JSON.stringify(then));
    assert.deepEqual(wrong, []);
});

test('the row under the twin names the fault as it was at the stop, and outside of it as it was at its nearer end', async () => {
    const { rows } = await lived([...cases['the save, then photos'], 'ok', 'ok']), data = await loaded(rows), named = [];
    const el = () => ({ setAttribute() {}, style: {} }), P = { range: el(), when: {}, tag: { hidden: false }, say: {}, all: {} };
    const ctx = vm.createContext({ maintenancePlayback: pb, mt: { play: { data, stops: pb.stops(data, data.from, data.to), pin: null }, el: { play: P }, twin: null }, mtPlayClock: String, miStopAfter: () => '',
        MT_STOP_SAY: {}, MT_PLAY_DOTS: 3, MT_PLAY_SETTLE_MS: 0, mtTwinRepaint() {}, setTimeout() {}, clearTimeout() {}, mtPlayStopsShow: (p) => named.push(noCount(pb.faultName(p.pin)).replace(/^At [\d:]+ [ap]m/i, 'At')) });
    vm.runInContext(/function mtPlayGo\([\s\S]*?\n\}/.exec(read('maintenance'))[0], ctx);
    for (const [m, stop] of [[11], [31], [11], [31], [-1, 'before'], [58, 'after']]) ctx.mtPlayGo(T + m * MIN, stop);
    const [save, photos] = ['Sign offs may not be saved', 'Photos cannot be saved'];
    assert.deepEqual(named, ['When it opened: ' + save, 'At: ' + photos, 'When it opened: ' + save, 'At: ' + photos, 'Not open then: ' + save, 'Not open then: ' + photos]);
});

test('a photo fault with nothing recorded of then keeps the box that fits the words of its entry', async () => {
    const { rows } = await lived(cases['the save, then photos']), at = T + 31 * MIN;
    const told = async (more, options) => plain(played(await loaded({ ...rows, ...more }, options), at)).slice(1);
    const today = 'Title as it is today: Photos cannot be saved, critical', none = { walks: [], detail: [] };
    // the events cannot be read: the entry has the words of today, and so does the box
    const noEvents = { readEpisodes: async () => { throw new Error('no table'); } };
    assert.deepEqual(await told(none, noEvents), ['warn Unknown | idle Not recorded then', today]);
    assert.deepEqual(await told({ ...none, events: [{ ...rows.events[0], detail: null }] }), ['warn Unknown | idle Not recorded then', today]);
    // nor a state on the row: the box of the step, as live
    assert.deepEqual(await told({ ...none, row: { ...rows.row, evidence: null } }, noEvents), ['ok | warn Fault open', today]);
    // the checks cannot be read, or hold no reason (before migration 018): nothing shows that the fault changed
    for (const more of [none, { detail: [] }]) assert.match((await told(more)).join(), /warn (Fault open|Needs a look),Sign offs may not be saved, critical$/);
    // the checks from before the first one down are not loaded: one that is down is no alarm yet, as live
    const { seen, rows: photo } = await lived(['photo', 'photo', 'photo', 'down']), t = T + 16 * MIN;
    assert.deepEqual(plain(played(await loaded({ ...photo, walks: photo.walks.slice(3) }), t)), seen.find((live) => live[0] === t));
    // each change is sent once
    const { stretches: [s] } = (await loaded((await lived(cases['there and back'])).rows)).incidents[0];
    assert.deepEqual([s.state, ...s.worse.map((w) => w.state)], ['warn', 'down', 'warn', 'down']);
    assert.match(s.worse[0].title, /^Sign offs may not be saved \(2 checks in a row\)$/, 'with the words of its event');
    // and no other incident is sent a state
    assert.equal((await loaded({ ...rows, row: { ...rows.row, subject: 'db' } })).incidents[0].evidence, undefined);
});

// Path checks once an hour: the first ones that the alarm counted can have run before the rows that are loaded. The title of the
// opening says how many there were
for (const [name, gone, steps, late, first] of [
    ['two at its opening', [0], ['down', 'down', 'photo', 'photo', 'ok']],
    ['a third one right after it', [0], ['down', 'down', 'down', 'photo', 'photo', 'photo', 'ok']],
    ['and more photos than that', [0], ['down', 'down', 'photo', 'photo', 'photo', 'ok']],
    ['two when it became worse', [0, 1, 2, 3], ['photo', 'photo', 'photo', 'down', 'down', 'photo', 'photo', 'ok']],
    ['only one of the photos before it is there', [1, 2], ['photo', 'down', 'down', 'photo', 'photo', 'ok']],
    ['all of them are there', [], ['photo', 'down', 'down', 'photo', 'photo', 'ok']],
    ['ten of them', [0, 1, 2, 3, 4, 5, 6, 7, 8], [...Array(10).fill('down'), ...Array(3).fill('photo'), 'ok'], 9],
    ['one failed check is enough at the highest level', [], ['ok', 'down', 'photo', 'photo', 'ok'], 0, 5],
    ['one failed check, and it is not there', [2], ['ok', 'ok', 'down', 'photo', 'photo', 'photo', 'ok'], 0, 5]
]) test('a save fault keeps its name when the first checks of its alarm are not loaded: ' + name, async () => {
    const { seen, rows } = await lived(steps, late, first), data = await loaded({ ...rows, walks: rows.walks.filter((r, i) => !gone.includes(i)) }), from = rows.walks[gone.length ? gone[gone.length - 1] + 1 : 0].t + MIN;
    const words = (list) => list.slice(2), after = seen.filter(([t]) => t >= from);
    assert.ok(after.length > 4 && (!gone.length || after[0][2]), 'it is open there');
    if (first) assert.match(rows.events[0].detail.title, /^Sign offs may not be saved \(1 failed check\)$/);
    assert.deepEqual(after.map(([t]) => plain(words(played(data, t)))), after.map(words));
});

// the live count begins again when the server starts, so a failed check from before that is no part of it
test('a save fault has the name that the live twin showed when the server started again after the first failed check', async () => {
    const { seen, rows } = await lived(['down', 'down', 'photo', 'photo', 'photo', 'ok']), t = T - 5 * MIN, [first] = rows.walks;
    const data = await loaded({ ...rows, walks: [{ ...first, t }, ...rows.walks], detail: [{ ...rows.detail[0], t }, ...rows.detail] }), [end] = seen.slice(-1);
    assert.match(end[2], /^Photos cannot be saved/);
    assert.deepEqual(plain(played(data, end[0])), end);
});

test('the load of a minute counts from its last sample', async () => {
    const { load } = await loaded({ load: [{ m: T / MIN - 1, last: T - 10 * SEC, cpu: 20 }, { m: T / MIN, last: T + 50 * SEC, cpu: 90 }] });
    assert.deepEqual([pb.loadAt({ load }, T + 10 * SEC).cpu, pb.loadAt({ load }, T + 50 * SEC).cpu], [20, 90]);
});
// <Jun Kai end>
