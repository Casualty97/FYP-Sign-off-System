// Owner: Role 3, Jun Kai.
// Unit tests for the investigation in an incident file (backend/features/maintenance/evidence.js and the round
// grouping of investigation.js): families, episodes, the conditions at a moment, Fisher's test, the three states,
// the time of day check and the control with random moments. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const ev = require('../../backend/features/maintenance/evidence');
const { roundsOf } = require('../../backend/features/maintenance/investigation');

const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-11-01T00:00:00.000Z');

// Health rounds every 5 minutes for `days` days. Each day the PC sleeps for an hour before wakeHour (UTC) and a
// database slow incident opens a minute after it wakes (the first `episodes` days only).
function wakeHistory({ days = 30, episodes = 24, wakeHour = 5, rule = 2 } = {}) {
    const rounds = [];
    const incidents = [];
    for (let day = 0; day < days; day++) {
        const wake = T0 + day * DAY + wakeHour * HOUR;
        for (let t = T0 + day * DAY; t < T0 + (day + 1) * DAY; t += 5 * MIN) {
            if (t > wake - HOUR && t < wake) continue;
            rounds.push({ at: t, dbMs: 4 });
        }
        if (day < episodes) {
            incidents.push({
                id: day + 1, detector: 'services', kind: 'slow', subject: 'database', evidence: rule ? { rule } : {},
                openedAt: wake + MIN, closedAt: wake + 20 * MIN
            });
        }
    }
    return ev.prepare({ incidents, rounds, minutes: [], audits: [] });
}

test('the three readings of one number are one family, and the two changed alarms keep their old incidents apart', () => {
    assert.equal(ev.familyOf({ detector: 'spike', kind: 'high', subject: 'memory' }), 'reading:memory');
    assert.equal(ev.familyOf({ detector: 'drift', kind: 'rising', subject: 'memory' }), 'reading:memory');
    assert.equal(ev.familyOf({ detector: 'timeOfDay', kind: 'unusual', subject: 'memory' }), 'reading:memory');
    assert.equal(ev.familyOf({ detector: 'services', kind: 'slow', subject: 'database', evidence: {} }), 'services:slow:database@1');
    assert.equal(ev.familyOf({ detector: 'services', kind: 'slow', subject: 'database', evidence: { rule: 2 } }), 'services:slow:database');
    assert.equal(ev.familyOf({ detector: 'services', kind: 'down', subject: 'email', evidence: null }), 'services:down:email@1');
    // an alarm that did not change carries no rule and gets no tag
    assert.equal(ev.familyOf({ detector: 'services', kind: 'down', subject: 'kiosk', evidence: {} }), 'services:down:kiosk');
    assert.equal(ev.familyOf({ detector: 'tablets', kind: 'offline', subject: null }), 'tablets:offline:-');
});

test('test incidents and incidents from before the first health round are left out, and a long pause marks a wake round', () => {
    const data = ev.prepare({
        incidents: [
            { id: 1, detector: 'test', kind: 'x', subject: null, openedAt: T0 + HOUR },
            { id: 2, detector: 'spike', kind: 'high', subject: 'cpu', openedAt: T0 - MIN },
            { id: 3, detector: 'spike', kind: 'high', subject: 'cpu', openedAt: T0 + HOUR }
        ],
        rounds: [{ at: T0 }, { at: T0 + 5 * MIN }, { at: T0 + 25 * MIN }],
        minutes: [],
        audits: [{ at: T0, action: 'LOGIN' }, { at: T0, action: 'HEALTH_SETTINGS_UPDATE' }, { at: T0, action: 'DELETE_FEEDBACK_DENIED' }]
    });
    assert.deepEqual(data.incidents.map((i) => i.id), [3]);
    assert.deepEqual(data.rounds.map((r) => r.wake), [true, false, true]);
    assert.equal(data.rounds[2].gap, 20 * MIN);
    assert.deepEqual(data.audits.map((a) => a.action), ['HEALTH_SETTINGS_UPDATE']);
});

test('incidents within 30 minutes of the one before are one episode, and an open incident blocks what follows', () => {
    const at = (min) => T0 + min * MIN;
    const incidents = [
        { id: 1, detector: 'spike', kind: 'high', subject: 'memory', openedAt: at(0), closedAt: at(5) },
        { id: 2, detector: 'drift', kind: 'rising', subject: 'memory', openedAt: at(25), closedAt: at(40) },
        { id: 3, detector: 'spike', kind: 'high', subject: 'memory', openedAt: at(54), closedAt: null },
        { id: 4, detector: 'spike', kind: 'high', subject: 'memory', openedAt: at(200), closedAt: at(210) },
        { id: 5, detector: 'spike', kind: 'high', subject: 'cpu', openedAt: at(30), closedAt: at(31) }
    ];
    const episodes = ev.episodesOf(incidents, 'reading:memory');
    assert.deepEqual(episodes.map((e) => e.ids), [[1, 2, 3], [4]]);
    assert.equal(episodes[0].at, at(0));
    assert.equal(episodes[0].until, Infinity);
    const rounds = [at(-90), at(-30), at(300), at(400)].map((t) => ({ at: t }));
    // only the round more than an hour before the first episode is normal; the open incident covers the rest
    assert.deepEqual(ev.normalMoments(rounds, episodes).map((r) => r.at), [at(-90)]);
});

test('each condition says yes, no or not recorded at a moment', () => {
    const at = (min) => T0 + 12 * HOUR + min * MIN;
    const data = ev.prepare({
        incidents: [{ id: 9, detector: 'tablets', kind: 'offline', subject: 't1', openedAt: at(-50), closedAt: null }],
        rounds: [{ at: at(-120), dbMs: 3 }, { at: at(-20), dbMs: 50 }, { at: at(-5), dbMs: 3 }],
        minutes: [-10, -9, -8, -7, -6, -5].map((m, i) => ({ at: at(m), cpu: i < 3 ? 90 : 10, memory: null })),
        audits: [{ at: at(-10), action: 'AIOPS_SETTINGS_UPDATE' }]
    });
    const limits = { cpu: 80, memory: 70, database: 20 };
    const is = ev.conditionsAt(at(0), 'reading:gpu', data, limits);
    assert.equal(is.wake, false);
    assert.equal(is.cpu, true, 'half of the recorded minutes above the limit counts');
    assert.equal(is.memory, null, 'no memory minutes recorded');
    assert.equal(is.database, true);
    assert.equal(is.other, true);
    assert.equal(is.admin, true);
    // 12:00 UTC is 8 pm in Singapore
    assert.deepEqual([is.night, is.morning, is.afternoon, is.evening], [false, false, false, true]);
    const later = ev.conditionsAt(at(200), 'reading:gpu', data, limits);
    assert.equal(later.wake, null, 'no health round in the 10 minutes before');
    assert.equal(later.cpu, null, 'fewer than 5 recorded minutes');
    assert.equal(later.database, null, 'no earlier database answer in the half hour before');
    assert.equal(later.admin, false);
    // what was measured behind each answer
    const details = ev.detailsAt(at(0), 'reading:gpu', data, limits);
    assert.deepEqual(details.cpu, { minutes: 6, above: 3, limit: 80, highest: 90 });
    assert.deepEqual(details.memory, { minutes: 0, above: 0, limit: 70, highest: null }, 'the page can say no minutes were recorded');
    assert.deepEqual(details.database, { checks: 2, limit: 20, slowest: { at: at(-20), ms: 50 } });
    assert.deepEqual(details.other, [{ id: 9, title: null, openedAt: at(-50) }]);
    assert.deepEqual(details.admin, [{ at: at(-10), action: 'AIOPS_SETTINGS_UPDATE' }]);
    assert.equal(details.wake, undefined, 'the newest wake round is more than 10 minutes before');
    // a family is never compared with the reading it alarms on
    assert.equal('database' in ev.conditionsAt(at(0), 'services:slow:database', data, limits), false);
    assert.equal('database' in ev.detailsAt(at(0), 'services:slow:database', data, limits), false);
    assert.equal('memory' in ev.conditionsAt(at(0), 'reading:memory', data, limits), false);
});

test("Fisher's exact test gives the known values", () => {
    assert.ok(Math.abs(ev.fisher(3, 1, 1, 3) - 0.4857) < 1e-4);
    assert.ok(Math.abs(ev.fisher(10, 0, 0, 10) - 2 / 184756) < 1e-9);
    assert.equal(ev.fisher(0, 0, 0, 0), 1);
    assert.ok(Math.abs(ev.fisher(5, 5, 5, 5) - 1) < 1e-9);
});

test('fewer than 8 episodes gives "not enough history" and no counts', () => {
    const result = ev.investigate('services:slow:database', wakeHistory({ episodes: 7 }));
    assert.equal(result.state, 'not-enough-history');
    assert.equal(result.episodes, 7);
    assert.deepEqual(result.need, { episodes: 8, normal: 30 });
    assert.deepEqual(result.factors, []);
});

test('a wake-up before every episode is a finding, counted in the older and the newer part, and the time of day is only context', () => {
    const data = wakeHistory();
    const result = ev.investigate('services:slow:database', data);
    assert.equal(result.state, 'findings');
    const episodes = ev.episodesOf(data.incidents, 'services:slow:database');
    assert.equal(result.splitAt, episodes[16].at, 'the split is at two thirds of the episodes');
    const wake = result.factors.find((f) => f.key === 'wake');
    assert.equal(wake.finding, true);
    assert.equal(wake.older.incidents.yes, 16);
    assert.equal(wake.newer.incidents.yes, 8);
    // the first round and the 6 wake-ups with no incident after them, each seen by its own round and the two after it
    assert.equal(wake.older.normal.yes + wake.newer.normal.yes, 21);
    // every episode is at 1 pm Singapore time, so that bin holds 24 episodes and the difference is still there
    assert.equal(wake.guard.result, 'holds');
    const afternoon = result.factors.find((f) => f.key === 'afternoon');
    assert.equal(afternoon.pass, true);
    assert.equal(afternoon.finding, false, 'a time of day never explains anything by itself');
    assert.equal(result.factors[0].key, 'wake', 'findings come first');
    // the old rule's incidents are a separate family with nothing in it here
    assert.equal(ev.investigate('services:slow:database@1', data).state, 'not-enough-history');
});

test('incidents with no recorded condition before them give "no cause found"', () => {
    const rounds = [];
    for (let t = T0; t < T0 + 30 * DAY; t += 5 * MIN) rounds.push({ at: t, dbMs: 4 });
    const incidents = Array.from({ length: 20 }, (_, i) => ({
        id: i + 1, detector: 'spike', kind: 'high', subject: 'gpu', openedAt: T0 + i * 36 * HOUR + 7 * HOUR + 13 * MIN, closedAt: T0 + i * 36 * HOUR + 8 * HOUR
    }));
    const result = ev.investigate('reading:gpu', ev.prepare({ incidents, rounds, minutes: [], audits: [] }));
    assert.equal(result.state, 'no-cause-found');
    assert.equal(result.factors.some((f) => f.finding), false);
});

test('the time of day check holds, follows the time of day, or cannot tell', () => {
    const rows = (n, bin, yes) => Array.from({ length: n }, (_, i) => ({ is: { [bin]: true, wake: i < yes } }));
    // the difference is there in both usable parts of the day
    const holds = ev.timeGuard('wake', true, [...rows(10, 'night', 8), ...rows(10, 'evening', 7)], [...rows(40, 'night', 4), ...rows(40, 'evening', 4)]);
    assert.equal(holds.result, 'holds');
    // inside the evening incidents and normal moments look the same
    const follows = ev.timeGuard('wake', true, [...rows(10, 'night', 8), ...rows(10, 'evening', 3)], [...rows(40, 'night', 4), ...rows(40, 'evening', 12)]);
    assert.equal(follows.result, 'follows-time');
    assert.equal(follows.bins.find((b) => b.key === 'evening').holds, false);
    // fewer than 8 incidents in every part of the day
    const unknown = ev.timeGuard('wake', true, [...rows(5, 'night', 5), ...rows(5, 'evening', 5)], [...rows(40, 'night', 0), ...rows(40, 'evening', 0)]);
    assert.equal(unknown.result, 'not-checked');
});

test('a condition that only follows the time of day is taken off the findings', () => {
    // an admin saves a setting every 20 minutes each afternoon, and two in three incidents open in the afternoon
    const rounds = [];
    const audits = [];
    for (let t = T0; t < T0 + 40 * DAY; t += 5 * MIN) rounds.push({ at: t, dbMs: 4 });
    for (let day = 0; day < 40; day++) {
        // noon to 6 pm Singapore time is 4 am to 10 am UTC
        for (let t = T0 + day * DAY + 4 * HOUR; t < T0 + day * DAY + 10 * HOUR; t += 20 * MIN) audits.push({ at: t, action: 'HEALTH_SETTINGS_UPDATE' });
    }
    const incidents = [];
    for (let day = 0; day < 40; day++) {
        // 2 pm Singapore time on two days in three, 9 pm on the third
        const hourUtc = day % 3 === 2 ? 13 : 6;
        incidents.push({ id: day + 1, detector: 'spike', kind: 'high', subject: 'gpu', openedAt: T0 + day * DAY + hourUtc * HOUR + 7 * MIN, closedAt: T0 + day * DAY + hourUtc * HOUR + 9 * MIN });
    }
    const result = ev.investigate('reading:gpu', ev.prepare({ incidents, rounds, minutes: [], audits }));
    const admin = result.factors.find((f) => f.key === 'admin');
    assert.equal(admin.pass, true, 'over the whole day the incidents come after a settings change more often');
    assert.equal(admin.guard.result, 'follows-time');
    assert.equal(admin.finding, false);
    assert.equal(result.state, 'no-cause-found');
});

test('the report of one incident says whether each finding was there, with what was measured', () => {
    const data = wakeHistory();
    const report = ev.reportFor(data.incidents[20], data);
    assert.equal(report.inHistory, true);
    assert.deepEqual(report.supporting, ['wake']);
    assert.deepEqual(report.against, []);
    assert.equal(report.details.wake.after, false);
    assert.equal(report.details.wake.pause, HOUR);
    assert.equal(report.factors.find((f) => f.key === 'wake').here, true);
});

test('an incident opened seconds before its wake round was stored shows that round, but the count keeps "not recorded"', () => {
    const wake = T0 + 5 * HOUR;
    const rounds = [{ at: T0 }, { at: T0 + 5 * MIN }, { at: wake }, { at: wake + 5 * MIN }].map((r) => ({ ...r, dbMs: 4 }));
    const data = ev.prepare({ incidents: [], rounds, minutes: [], audits: [] });
    const at = wake - 2000;
    assert.equal(ev.conditionsAt(at, 'reading:gpu', data, { cpu: null, memory: null, database: null }).wake, null);
    const details = ev.detailsAt(at, 'reading:gpu', data, { cpu: null, memory: null, database: 4 });
    assert.deepEqual(details.wake, { at: wake, pause: wake - (T0 + 5 * MIN), after: true });
    assert.equal(details.database.checks, 0);
});

test('the control with random moments passes nothing on history where the incidents follow the wake-ups', () => {
    const control = ev.control('services:slow:database', wakeHistory(), { repeats: 20, seed: 7 });
    assert.equal(control.repeats, 20);
    assert.equal(control.trusted, true);
    assert.ok(control.runsWithAPass <= 1, `random moments passed a condition in ${control.runsWithAPass} of 20 runs`);
    // the same seed gives the same answer
    assert.deepEqual(ev.control('services:slow:database', wakeHistory(), { repeats: 20, seed: 7 }), control);
});

test('rows saved at the same second are one health round, a lone follow-up reading is not, and a down database has no answer time', () => {
    const rounds = roundsOf([
        { t: 1000, check_key: 'database', status: 'ok', latency_ms: 5 },
        { t: 1000, check_key: 'kiosk', status: 'ok', latency_ms: 2 },
        { t: 2000, check_key: 'database', status: 'slow', latency_ms: 300 },
        { t: 3000, check_key: 'database', status: 'down', latency_ms: 9 },
        { t: 3000, check_key: 'email', status: 'ok', latency_ms: null }
    ]);
    assert.deepEqual(rounds, [{ at: 1000, dbMs: 5 }, { at: 3000, dbMs: null }]);
});
// <Jun Kai end>
