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
// falseAlarms: ids of the incidents an admin marked as a false alarm
function wakeHistory({ days = 30, episodes = 24, wakeHour = 5, rule = 2, falseAlarms = [] } = {}) {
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
                openedAt: wake + MIN, closedAt: wake + 20 * MIN, verdict: falseAlarms.includes(day + 1) ? 'false-alarm' : null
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

test('an incident within 30 minutes of the end of the episode before joins it, and an open incident takes in what follows', () => {
    const at = (min) => T0 + min * MIN;
    const incidents = [
        { id: 1, detector: 'spike', kind: 'high', subject: 'memory', openedAt: at(0), closedAt: at(5) },
        { id: 2, detector: 'drift', kind: 'rising', subject: 'memory', openedAt: at(25), closedAt: at(40) },
        { id: 3, detector: 'spike', kind: 'high', subject: 'memory', openedAt: at(54), closedAt: null },
        { id: 4, detector: 'spike', kind: 'high', subject: 'memory', openedAt: at(200), closedAt: at(210) },
        { id: 5, detector: 'spike', kind: 'high', subject: 'cpu', openedAt: at(30), closedAt: at(31) }
    ];
    const episodes = ev.episodesOf(incidents, 'reading:memory');
    // incident 4 opens while incident 3 is still open: the same stretch of trouble, not a second episode
    assert.deepEqual(episodes.map((e) => e.ids), [[1, 2, 3, 4]]);
    assert.equal(episodes[0].at, at(0));
    assert.equal(episodes[0].fromOnset, false);
    assert.equal(episodes[0].until, Infinity);
    const rounds = [at(-90), at(-30), at(300), at(400)].map((t) => ({ at: t }));
    // only the round more than an hour before the first episode is normal; the open incident covers the rest
    assert.deepEqual(ev.normalMoments(rounds, episodes).map((r) => r.at), [at(-90)]);
});

test('the gap to a new episode is measured from the end of the episode before, not from its last opening', () => {
    const at = (min) => T0 + min * MIN;
    const incidents = [
        { id: 1, detector: 'spike', kind: 'high', subject: 'memory', openedAt: at(0), closedAt: at(100) },
        // 120 minutes after the opening before, but 20 after its end: the same episode
        { id: 2, detector: 'drift', kind: 'rising', subject: 'memory', openedAt: at(120), closedAt: at(125) },
        // 35 minutes after the end of the episode: a new one
        { id: 3, detector: 'spike', kind: 'high', subject: 'memory', openedAt: at(160), closedAt: at(165) },
        // exactly 30 minutes after the end: still the same episode
        { id: 4, detector: 'spike', kind: 'high', subject: 'memory', openedAt: at(195), closedAt: at(196) }
    ];
    assert.deepEqual(ev.episodesOf(incidents, 'reading:memory').map((e) => [e.ids, (e.at - T0) / MIN, (e.until - T0) / MIN]),
        [[[1, 2], 0, 125], [[3, 4], 160, 196]]);
});

test('an episode starts at the stored onset when the detector recorded one', () => {
    const at = (min) => T0 + min * MIN;
    const iso = (min) => new Date(at(min)).toISOString();
    const db = (id, opened, since, closed = opened + 5) =>
        ({ id, detector: 'services', kind: 'slow', subject: 'database', evidence: since === undefined ? { rule: 2 } : { rule: 2, since }, openedAt: at(opened), closedAt: at(closed) });
    assert.equal(ev.onsetOf(db(1, 100, iso(92))), at(92), 'the first failing check, 8 minutes before the opening');
    assert.equal(ev.onsetOf(db(1, 100, iso(40))), at(40), 'exactly an hour before is still used');
    assert.equal(ev.onsetOf(db(1, 100, iso(39))), at(100), 'more than an hour before: the opening time');
    assert.equal(ev.onsetOf(db(1, 100, iso(101))), at(100), 'after the opening: the opening time');
    assert.equal(ev.onsetOf(db(1, 100, 'not a time')), at(100));
    assert.equal(ev.onsetOf(db(1, 100)), at(100), 'no onset stored');
    assert.equal(ev.onsetOf({ ...db(1, 100), evidence: null }), at(100));

    const episodes = ev.episodesOf([db(1, 100, iso(92)), db(2, 110, iso(104)), db(3, 300)], 'services:slow:database');
    assert.deepEqual(episodes.map((e) => [e.ids, (e.at - T0) / MIN, e.fromOnset]), [[[1, 2], 92, true], [[3], 300, false]]);
    // an onset within 30 minutes of the end of the episode before joins it, even when the opening is later than that
    const joined = ev.episodesOf([db(1, 0, undefined, 10), db(2, 45, iso(38))], 'services:slow:database');
    assert.deepEqual(joined.map((e) => e.ids), [[1, 2]]);

    // the report looks before the onset, and says whether the incident started its episode
    const rounds = [];
    for (let m = -600; m <= 400; m += 5) rounds.push({ at: at(m), dbMs: 3 });
    const data = ev.prepare({ incidents: [db(1, 100, iso(92)), db(2, 110, iso(104))], rounds, minutes: [], audits: [] });
    const first = ev.reportFor(data.incidents[0], data);
    assert.deepEqual([first.at, first.inRun, first.fromOnset], [at(92), false, true]);
    const second = ev.reportFor(data.incidents[1], data);
    assert.deepEqual([second.at, second.inRun, second.fromOnset], [at(92), true, true]);
    const plain = ev.prepare({ incidents: [db(5, 100)], rounds, minutes: [], audits: [] });
    const r = ev.reportFor(plain.incidents[0], plain);
    assert.deepEqual([r.at, r.inRun, r.fromOnset], [at(100), false, false]);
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
    assert.deepEqual(details.database, { checks: 2, down: 0, limit: 20, slowest: { at: at(-20), ms: 50 } });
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

// incidents every evening at 8 pm, and a clean up job every 10 minutes from 6 pm to midnight (Singapore time)
function eveningJobHistory({ days = 30 } = {}) {
    const rounds = [];
    const incidents = [];
    const audits = [];
    for (let day = 0; day < days; day++) {
        const midnight = T0 + day * DAY - 8 * HOUR;
        for (let t = midnight; t < midnight + DAY; t += 5 * MIN) rounds.push({ at: t, dbMs: 4 });
        for (let t = midnight + 18 * HOUR; t < midnight + DAY; t += 10 * MIN) audits.push({ at: t, action: 'RETENTION_CLEANUP_RUN' });
        if (day < 24) {
            const at = midnight + 20 * HOUR + 2 * MIN;
            incidents.push({ id: day + 1, detector: 'services', kind: 'slow', subject: 'database', evidence: { rule: 2 }, openedAt: at, closedAt: at + 10 * MIN, verdict: null });
        }
    }
    return ev.prepare({ incidents, rounds, minutes: [], audits });
}

test('the control keeps the real times of day, so a condition that only comes with the evening fails it', () => {
    // random moments over the whole day are mostly outside the evening, where the job never runs, so they would not
    // show the job; moments drawn in the evening do, so the control fails and no condition here is trusted
    const control = ev.control('services:slow:database', eveningJobHistory(), { repeats: 20, seed: 7 });
    assert.equal(control.ran, 20);
    assert.ok(control.passes.job >= 18, `the job passed in ${control.passes.job} of 20 evening copies`);
    assert.equal(control.trusted, false);
    // a time of day passes in every copy by design and is never counted
    assert.deepEqual(Object.keys(control.passes), ['job']);
});

test('a copy moves every episode to its own health round in the same part of the day, or is not counted at all', () => {
    const data = wakeHistory();
    const real = ev.episodesOf(data.incidents, 'services:slow:database');
    const byPart = [[], [], [], []];
    for (const round of data.rounds) byPart[ev.partOfDay(round.at)].push(round);
    const random = (() => { let n = 0; return () => ((n++ * 0.618034) % 1); })();
    const copy = ev.drawEpisodes(real, byPart, random);
    assert.equal(copy.length, real.length);
    assert.deepEqual(copy.map((e) => ev.partOfDay(e.at)).sort(), real.map((e) => ev.partOfDay(e.at)).sort());
    for (let i = 1; i < copy.length; i++) assert.ok(copy[i].at - copy[i - 1].at > ev.EPISODE_GAP_MS, 'two picks closer than one episode gap');
    // too few free rounds in that part of the day: no copy, never a pick from another part or a round used twice
    const part = ev.partOfDay(real[0].at);
    assert.ok(real.every((e) => ev.partOfDay(e.at) === part));
    const only = (rounds) => byPart.map((pool, i) => (i === part ? rounds : pool));
    assert.equal(ev.drawEpisodes(real, only(byPart[part].slice(0, 3)), random), null);
    assert.equal(ev.drawEpisodes(real, only([]), random), null);
});

test('the incident file runs the control in steps, shares one run and lets reportFor reuse it', async () => {
    const data = wakeHistory();
    let between = 0;
    const tick = setInterval(() => { between++; }, 0);
    const [a, b] = await Promise.all([ev.controlReady('services:slow:database', data), ev.controlReady('services:slow:database', data)]);
    clearInterval(tick);
    assert.equal(a, b, 'two files opened at once share one run');
    assert.ok(between > 0, 'other work ran while the control counted');
    assert.deepEqual([a.repeats, a.seed, a.trusted], [ev.CONTROL_REPEATS, ev.CONTROL_SEED, true]);
    assert.equal(ev.reportFor(data.incidents[3], data).control, a, 'reportFor finds the kept control and does not count again');
    // a family with too few episodes for a control is not run
    assert.equal(await ev.controlReady('services:slow:database', wakeHistory({ episodes: 3 })), null);
});

test('rows saved at the same second are one health round, a lone follow-up reading is not, and a down database has no answer time', () => {
    const rounds = roundsOf([
        { t: 1000, check_key: 'database', status: 'ok', latency_ms: 5 },
        { t: 1000, check_key: 'kiosk', status: 'ok', latency_ms: 2 },
        { t: 2000, check_key: 'database', status: 'slow', latency_ms: 300 },
        { t: 3000, check_key: 'database', status: 'down', latency_ms: 9 },
        { t: 3000, check_key: 'email', status: 'ok', latency_ms: null }
    ]);
    assert.deepEqual(rounds, [{ at: 1000, dbMs: 5, dbDown: false }, { at: 3000, dbMs: null, dbDown: true }]);
});

test('a down database counts as "slower or down", and a round with no database answer stays unknown', () => {
    const at = (min) => T0 + min * MIN;
    const limits = { cpu: null, memory: null, database: 10 };
    const down = ev.prepare({ incidents: [], rounds: [{ at: at(0), dbMs: 4 }, { at: at(5), dbMs: null, dbDown: true }], minutes: [], audits: [] });
    assert.equal(ev.conditionsAt(at(6), 'reading:gpu', down, limits).database, true);
    assert.equal(ev.conditionsAt(at(6), 'reading:gpu', down, { ...limits, database: null }).database, true, 'down needs no usual answer time');
    const details = ev.detailsAt(at(6), 'reading:gpu', down, { ...limits, database: null });
    assert.deepEqual([details.database.checks, details.database.down], [1, 1]);
    const unknown = ev.prepare({ incidents: [], rounds: [{ at: at(0), dbMs: null }], minutes: [], audits: [] });
    assert.equal(ev.conditionsAt(at(1), 'reading:gpu', unknown, limits).database, null);
    const fast = ev.prepare({ incidents: [], rounds: [{ at: at(0), dbMs: 4 }], minutes: [], audits: [] });
    assert.equal(ev.conditionsAt(at(1), 'reading:gpu', fast, limits).database, false);
    // the down alarm itself is not compared with the database check it alarms on
    assert.equal(ev.conditionsAt(at(6), 'services:down:database', down, limits).database, undefined);
    assert.match(ev.FACTORS.find((f) => f.key === 'database').text, /slower than usual or found the database down/);
});

test('a setting change and an archive or clean up job are two conditions, and other actions count for neither', () => {
    const kinds = ['HEALTH_SETTINGS_UPDATE', 'AIOPS_FIX_MODE_AUTO', 'PARAMETER_LEAF_UPLOADED', 'RETENTION_CLEANUP_RUN', 'VISITOR_ARCHIVE_AUTO', 'DELETE_FEEDBACK', 'LOGIN', 'SOMETHING_NEW'].map(ev.auditKind);
    assert.deepEqual(kinds, ['setting', 'setting', 'setting', 'job', 'job', 'other', 'other', 'unknown']);
    const at = (min) => T0 + min * MIN;
    const data = (action) => ev.prepare({ incidents: [], rounds: [], minutes: [], audits: [{ at: at(0), action }] });
    const both = (action) => { const is = ev.conditionsAt(at(10), 'reading:gpu', data(action), { cpu: null, memory: null, database: null }); return [is.admin, is.job]; };
    assert.deepEqual(both('HEALTH_SETTINGS_UPDATE'), [true, false]);
    assert.deepEqual(both('RETENTION_CLEANUP_RUN'), [false, true], 'a clean up is not a settings change');
    assert.deepEqual(both('DELETE_FEEDBACK'), [false, false]);
    assert.deepEqual(both('SOMETHING_NEW'), [false, false]);
    assert.equal(ev.FACTORS.find((f) => f.key === 'admin').text, 'A setting was changed in the half hour before');
    const details = ev.detailsAt(at(10), 'reading:gpu', data('VISITOR_ARCHIVE_AUTO'), null);
    assert.deepEqual([details.admin, details.job.map((a) => a.action)], [[], ['VISITOR_ARCHIVE_AUTO']]);
});

// the audit action names one source text can write: string names in the lines that write an audit row, a template
// such as `AIOPS_FIX_MODE_${mode}` as AIOPS_FIX_MODE_*
function actionNamesIn(text) {
    const WRITES = /\b(logAudit|audit|record)\(|INSERT INTO audit_logs/;
    const NAME = /['`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)(_?\$\{|['`])/g;
    const SQL = new Set(['INSERT', 'SELECT', 'UPDATE', 'DELETE', 'VALUES', 'FROM', 'WHERE']);
    const names = [];
    const lines = text.split('\n');
    lines.forEach((line, i) => {
        if (!WRITES.test(line)) return;
        for (const m of lines.slice(i, i + 4).join('\n').matchAll(NAME)) {
            if (m[1].length < 4 || SQL.has(m[1])) continue;
            names.push(m[2] === "'" || m[2] === '`' ? m[1] : m[1] + '_*');
        }
    });
    return names;
}

// the same for every file of the backend
function auditActionsInSource() {
    const fs = require('node:fs');
    const path = require('node:path');
    const files = [];
    const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.name === 'node_modules' || entry.name === 'data') continue;
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(full); else if (entry.name.endsWith('.js')) files.push(full);
        }
    };
    walk(path.join(__dirname, '..', '..', 'backend'));
    return new Set(files.flatMap((file) => actionNamesIn(fs.readFileSync(file, 'utf8'))));
}

test('every audit action the backend writes is on one of the lists, so a new one cannot slip into a condition unseen', () => {
    const names = auditActionsInSource();
    // the scan must find names that are known to be there, or an empty result would pass (the last one stands on the line
    // after its logAudit call)
    for (const known of ['HEALTH_SETTINGS_UPDATE', 'VISITOR_ARCHIVE_AUTO', 'RETENTION_CLEANUP_RUN', 'LOGIN', 'AI_SETTING_ON', 'AIOPS_FIX_MODE_*', 'EDIT_LOST_FOUND_REPORT']) {
        assert.ok(names.has(known), `the scan finds ${known}`);
    }
    // a route that writes the row with its own SQL and names the action on the next line; no route does it today
    const ownSql = "db.run(\n    'INSERT INTO audit_logs (action, admin_username) VALUES (?, ?)',\n    ['MADE_UP_ACTION', username]\n);";
    assert.deepEqual(actionNamesIn(ownSql), ['MADE_UP_ACTION']);
    assert.ok(names.size > 90, `the scan found ${names.size} actions`);
    const unknown = [...names].filter((name) => ev.auditKind(name.replace(/\*$/, 'X')) === 'unknown');
    assert.deepEqual(unknown, [], 'put each new audit action on the SETTINGS, JOBS or OTHER list (or their prefix patterns) in backend/features/maintenance/evidence.js');
});

test('an incident marked as a false alarm is no episode, is counted as left out, and its own report says so', () => {
    const data = wakeHistory({ falseAlarms: [3, 4] });
    const result = ev.investigate('services:slow:database', data);
    assert.deepEqual([result.episodes, result.leftOut], [22, 2]);
    assert.deepEqual(data.falseAlarms.map((i) => i.id), [3, 4]);
    const report = ev.reportFor(data.falseAlarms[0], data);
    assert.deepEqual([report.inHistory, report.falseAlarm], [false, true]);
    assert.equal(ev.reportFor(data.incidents[0], data).falseAlarm, false);
});

test('the edges of "half the minutes above", "another incident open" and "clear of every episode" stay where they were', () => {
    const at = (min) => T0 + min * MIN;
    const minutesOf = (cpu) => cpu.map((v, k) => ({ at: at(k), cpu: v, memory: null }));
    const limits = { cpu: 50, memory: null, database: null };
    const cpuAt = (cpu, lim = limits) => ev.conditionsAt(at(30), 'reading:gpu', ev.prepare({ incidents: [], rounds: [], minutes: minutesOf(cpu), audits: [] }), lim).cpu;
    assert.equal(cpuAt([90, 90, 90, 10, 10, 10]), true, 'exactly half of 6 above counts');
    assert.equal(cpuAt([90, 90, 10, 10, 10, 10]), false, '2 of 6 does not');
    assert.equal(cpuAt([90, 90, 90, 10, 10]), true, '3 of 5 counts');
    assert.equal(cpuAt([90, 90, 10, 10, 10]), false, '2 of 5 does not');
    assert.equal(cpuAt([50, 50, 50, 50, 50, 50]), false, 'a reading equal to the limit is not above it');
    assert.equal(cpuAt([90, 90, 90, 90]), null, 'fewer than 5 minutes tell nothing');
    assert.equal(cpuAt([90, 90, 90, 90, null, null]), null, 'a minute with no reading is not counted');
    assert.equal(cpuAt([90, 90, 90, 10, 10, 10], { ...limits, cpu: null }), null);
    // the same history asked again with another limit gives the answer for that limit, not a kept one
    const data = ev.prepare({ incidents: [], rounds: [], minutes: minutesOf([20, 40, 60, 80, 100]), audits: [] });
    assert.deepEqual([30, 50, 70].map((cpu) => ev.conditionsAt(at(30), 'reading:gpu', data, { ...limits, cpu }).cpu), [true, true, false]);
    // and another moment of the same history gives the answer for that moment: 3 minutes before it are too few
    assert.equal(ev.conditionsAt(at(3), 'reading:gpu', data, limits).cpu, null);

    const inc = (id, family, from, to) => ({ id, detector: family === 'cpu' ? 'spike' : 'services', kind: family === 'cpu' ? 'high' : 'slow',
        subject: family === 'cpu' ? 'cpu' : 'database', evidence: { rule: 2 }, openedAt: at(from), closedAt: to === null ? null : at(to) });
    const other = ev.prepare({ incidents: [inc(1, 'db', 10, 20), inc(2, 'db', 15, 40), inc(3, 'db', 50, 50), inc(4, 'cpu', 60, 70), inc(5, 'db', 80, null)], rounds: [{ at: at(0) }], minutes: [], audits: [] });
    assert.equal(other.incidents.length, 5);
    const cpuFamily = ev.familyOf(inc(9, 'cpu', 0, 1));
    const openAt = (min) => ev.conditionsAt(at(min), cpuFamily, other, limits).other;
    assert.deepEqual([10, 11, 20, 39, 40, 50, 65, 80, 81, 100000].map(openAt), [false, true, true, true, false, false, false, false, true, true],
        'open strictly between its opening and closing, overlaps joined, a zero length or same family incident never counts, a never closed one stays open');

    const rounds = [0, 5, 10, 70, 71, 200, 260, 261, 400].map((min) => ({ at: at(min) }));
    const episodes = [{ at: at(130), until: at(140) }, { at: at(135), until: at(200) }];
    assert.equal(ev.CLEAR_MS, HOUR);
    assert.deepEqual(ev.normalMoments(rounds, episodes).map((r) => (r.at - T0) / MIN), [0, 5, 10, 261, 400],
        'a round exactly an hour from an episode is not clear, overlapping episodes block their joined hours');
});

test('the report carries the control: shuffled copies with a fixed seed give the same count every time', (t) => {
    const data = wakeHistory();
    let started = Date.now();
    const report = ev.reportFor(data.incidents[20], data);
    const first = Date.now() - started;
    assert.deepEqual(Object.keys(report.control).sort(), ['ran', 'repeats', 'runsWithAPass', 'seed', 'trusted']);
    assert.deepEqual([report.control.repeats, report.control.seed, report.control.ran], [ev.CONTROL_REPEATS, ev.CONTROL_SEED, ev.CONTROL_REPEATS]);
    assert.equal(report.control.trusted, true);
    // a fresh copy of the same history and the same seed give the same control
    const fresh = wakeHistory();
    assert.deepEqual(ev.reportFor(fresh.incidents[20], fresh).control, report.control);
    // the control of one family runs once for one read of the history
    started = Date.now();
    ev.reportFor(data.incidents[21], data);
    const again = Date.now() - started;
    t.diagnostic(`control of ${ev.CONTROL_REPEATS} shuffles on 30 days of 5 minute rounds: first report ${first} ms, next report of the same family ${again} ms`);
    assert.ok(again < first, 'the control is kept for the same history');
    // too little history: no control, so a run that checked nothing never reads as "0 passed"
    const thin = wakeHistory({ episodes: 5 });
    assert.equal(ev.reportFor(thin.incidents[0], thin).control, null);
});

test('the read asks for the verdict and leaves false alarms out of the episodes', async () => {
    const investigation = require('../../backend/features/maintenance/investigation');
    const asked = [];
    const query = async (sql) => {
        asked.push(sql);
        if (/FROM incidents/.test(sql)) {
            return [
                { id: 1, detector: 'spike', kind: 'high', subject: 'cpu', evidence: '{}', opened: T0 + HOUR, closed: T0 + 2 * HOUR, verdict: null },
                { id: 2, detector: 'spike', kind: 'high', subject: 'cpu', evidence: '{}', opened: T0 + 3 * HOUR, closed: T0 + 4 * HOUR, verdict: 'false-alarm' }
            ];
        }
        if (/health_check_results/.test(sql)) return [{ t: T0, check_key: 'database', status: 'ok', latency_ms: 4 }, { t: T0, check_key: 'kiosk', status: 'ok', latency_ms: 2 }];
        return [];
    };
    const data = await investigation.read(query);
    assert.match(asked.find((sql) => /FROM incidents/.test(sql)), /\bverdict\b/);
    assert.deepEqual(data.incidents.map((i) => i.id), [1]);
    assert.deepEqual(data.falseAlarms.map((i) => i.id), [2]);
    assert.deepEqual([...data.readIds].sort(), [1, 2]);
});

test('an incident that is not in the kept history is read again once, and a kept one is not', async () => {
    const investigation = require('../../backend/features/maintenance/investigation');
    investigation.forget();
    const reads = [];
    const reader = async () => { reads.push(1); return { readIds: new Set(reads.length === 1 ? [1] : [1, 2]) }; };
    await investigation.data(T0, 1, reader);
    await investigation.data(T0 + MIN, 1, reader);
    assert.equal(reads.length, 1, 'a known incident uses the kept history');
    await investigation.data(T0 + 2 * MIN, 2, reader);
    assert.equal(reads.length, 2, 'a new incident is read again');
    await investigation.data(T0 + 3 * MIN, 2, reader);
    assert.equal(reads.length, 2);
    await investigation.data(T0 + 4 * MIN, 99, reader);
    await investigation.data(T0 + 5 * MIN, 99, reader);
    assert.equal(reads.length, 3, 'an id the read does not hold is read again once, not on every open');
    await investigation.data(T0 + 4 * MIN + investigation.KEEP_MS, 1, reader);
    assert.equal(reads.length, 4, 'the kept history runs out after 10 minutes, counted from the time it was read');
    investigation.forget();
});
test('while the database is slow or down, opening an incident starts no new history read and says why', async () => {
    const investigation = require('../../backend/features/maintenance/investigation');
    investigation.forget();
    let reads = 0;
    const query = async () => { reads++; return []; };
    const safe = () => investigation.read(query);
    const incident = { id: 7, detector: 'baseline', kind: 'high', subject: 'cpu', evidence: null, opened_at: new Date(T0).toISOString() };
    const at = new Date(T0 - MIN).toISOString();
    const slow = await investigation.forIncident(incident, { reader: safe, now: T0, dbCheck: () => ({ key: 'database', status: 'warn', latencyMs: 1800, at }) });
    assert.deepEqual(slow, { state: 'skipped', reason: 'database-slow', at, ms: 1800 });
    const down = await investigation.forIncident(incident, { reader: safe, now: T0, dbCheck: () => ({ key: 'database', status: 'down', latencyMs: null, at }) });
    assert.equal(down.reason, 'database-down');

    assert.equal(reads, 0, 'a skip reads nothing');
    // a quick database, no recent result, or a failing look at it: with nothing kept, the history is read as before
    for (const [name, dbCheck] of [['ok', () => ({ status: 'ok', at })], ['none', () => null], ['throws', () => { throw new Error('no recorder'); }]]) {
        investigation.forget();
        const was = reads;
        const r = await investigation.forIncident(incident, { reader: safe, now: T0 + MIN, dbCheck });
        assert.ok(r && r.state !== 'skipped', name + ': not skipped');
        assert.ok(reads > was, name + ': read');
    }
    // a kept read is still used while the database is slow, because it adds no load
    const before = reads;
    const kept = await investigation.forIncident(incident, { reader: safe, now: T0 + 2 * MIN, dbCheck: () => ({ status: 'warn', latencyMs: 1500, at }) });
    assert.notEqual(kept.state, 'skipped');
    assert.equal(reads, before, 'the kept read served the open');
    // once the kept read runs out, a slow database skips again, and the skip itself is never kept
    const later = T0 + MIN + investigation.KEEP_MS + MIN;
    assert.equal((await investigation.forIncident(incident, { reader: safe, now: later, dbCheck: () => ({ status: 'warn', at }) })).state, 'skipped');
    assert.equal(reads, before);
    await investigation.forIncident(incident, { reader: safe, now: later, dbCheck: () => ({ status: 'ok', at }) });
    assert.ok(reads > before, 'quick again: read at once');
    investigation.forget();
});

test('the investigation reads the last 90 days of the four tables, and an incident from before them is not compared', async () => {
    const investigation = require('../../backend/features/maintenance/investigation');
    const now = T0 + 400 * DAY, edge = now - 90 * DAY;
    // a stand in for the tables: a statement without a start gets every row, as a database would give it
    const old = 300 * DAY, asked = [];
    const query = async (sql, params = []) => {
        const from = / >= \?/.test(sql) ? params[0].getTime() : -Infinity;
        asked.push([/FROM (\w+)/.exec(sql)[1], edge - from]);
        const at = [now - old, edge - 80 * MIN, now - DAY].filter((t) => t >= from);
        if (/FROM incidents/.test(sql)) {
            assert.match(sql, / WHERE opened_at >= \? OR resolved_at IS NULL OR resolved_at >= \?$/);
            assert.deepEqual(params, [new Date(from), new Date(from)]);
            const rows = [[now - old, now - old + MIN], [now - old + HOUR, null], [now - old + 2 * HOUR, from - 1], [now - old + 3 * HOUR, now - 2 * DAY], [edge - 80 * MIN, edge - 79 * MIN], [now - DAY, now - DAY + MIN]];
            return rows.filter(([opened, closed]) => opened >= from || closed === null || closed >= from)
                .map(([opened, closed]) => ({ id: Math.round((now - opened) / HOUR), detector: 'spike', kind: 'high', subject: 'cpu', evidence: null, opened, closed, verdict: null }));
        }
        if (/health_check_results/.test(sql)) return at.flatMap((t) => [{ t, check_key: 'database', status: 'ok', latency_ms: 4 }, { t, check_key: 'kiosk', status: 'ok', latency_ms: 2 }]);
        if (/hardware_samples/.test(sql)) return at.map((t) => ({ m: Math.floor(t / MIN), cpu: 5, memory: 50 }));
        return at.map((t) => ({ t, action: 'AIOPS_SETTINGS_UPDATE' }));
    };
    const data = await investigation.read(query, now);
    // the start lies 2 hours before the 90 days, so the half hour before the oldest compared incident is in the read
    assert.deepEqual(asked.sort(), [['audit_logs', 2 * HOUR], ['hardware_samples', 2 * HOUR], ['health_check_results', 2 * HOUR], ['incidents', 2 * HOUR]]);
    assert.deepEqual([data.incidents.length, data.rounds.length, data.minutes.length, data.audits.length], [2, 2, 2, 2]);
    // the two from before that were still open in those days are only there to say that something else was open
    assert.deepEqual([data.incidents.map((i) => i.id), data.open.map((i) => i.id)], [[90 * 24 + 1, 24], [300 * 24 - 1, 300 * 24 - 3, 90 * 24 + 1, 24]]);

    investigation.forget();
    let reads = 0;
    const reader = () => { reads++; return investigation.read(query, now); };
    const at = (t) => ({ id: 5, detector: 'spike', kind: 'high', subject: 'cpu', evidence: null, opened_at: new Date(t).toISOString() });
    assert.deepEqual(await investigation.forIncident(at(edge - 1), { now, reader, dbCheck: () => null }), { state: 'too-old', days: 90 });
    // nothing of it was read, so it must not read as "not recorded" either, also while the database is slow
    assert.equal((await investigation.forIncident(at(now - old), { now, reader, dbCheck: () => ({ status: 'warn', latencyMs: 1500, at: '' }) })).state, 'too-old');
    assert.equal(reads, 0, 'and it starts no read');
    const inside = await investigation.forIncident(at(edge), { now, reader, dbCheck: () => null });
    assert.deepEqual([inside.state, inside.days], ['not-enough-history', 90]);
    assert.equal(reads, 1);
    // the days are the ones that were counted: incidents from before the first stored health round are not in the counts
    for (const [back, days] of [[30 * DAY + HOUR, 30], [12 * HOUR, 1], [null, null]]) {
        investigation.forget();
        const rounds = (sql, params) => query(sql, params).then((rows) => (!/health_check_results/.test(sql) ? rows : back === null ? [] : rows.slice(0, 2).map((row) => ({ ...row, t: now - back }))));
        assert.equal((await investigation.forIncident(at(edge), { now, reader: () => investigation.read(rounds, now), dbCheck: () => null })).days, days, String(back));
    }
    investigation.forget();
});

test('an incident from before the stored history that was still open counts as another open incident, and as nothing else', () => {
    const at = (min) => T0 + min * MIN;
    const rounds = Array.from({ length: 13 }, (_, i) => ({ at: at(-60 + i * 10), dbMs: 4 }));
    const disk = (id, openedAt, closedAt, more = {}) => ({ id, detector: 'forecast', kind: 'full', subject: 'disk', title: `Disk ${id}`, evidence: null, openedAt, closedAt, ...more });
    const look = (...incidents) => {
        const data = ev.prepare({ incidents, rounds, minutes: [], audits: [] }), family = 'reading:cpu', limits = { cpu: 80, memory: 70, database: 20 };
        assert.deepEqual([data.incidents, data.falseAlarms], [[], []]);
        return [ev.conditionsAt(at(0), family, data, limits).other, ev.detailsAt(at(0), family, data, limits).other.map((i) => i.id)];
    };
    assert.deepEqual(look(disk(1, at(-9000), null)), [true, [1]]);
    assert.deepEqual(look(disk(1, at(-9000), at(5)), disk(2, at(-8000), at(-1))), [true, [1]]);
    assert.deepEqual(look(disk(1, at(-9000), at(-60))), [false, []]);
    // a false alarm, a test and one of the same kind say nothing here
    for (const more of [{ verdict: 'false-alarm' }, { detector: 'test' }, { detector: 'spike', kind: 'high', subject: 'cpu' }]) assert.deepEqual(look(disk(1, at(-9000), null, more)), [false, []], JSON.stringify(more));
    assert.deepEqual(ev.prepare({ incidents: [disk(1, at(-9000), at(-60)), disk(2, at(-9000), at(-59))], rounds, minutes: [], audits: [] }).open.map((i) => i.id), [2]);
});

test('the reader of the real tables is asked for the time of the incident file, not for another moment', async () => {
    const investigation = require('../../backend/features/maintenance/investigation');
    investigation.forget();
    const got = [];
    await investigation.data(T0, 1, async (...args) => { got.push(args); return { readIds: new Set([1]) }; });
    assert.deepEqual(got, [[undefined, T0]]);
    investigation.forget();
});

test('only a recent database result counts as the state now', () => {
    const investigation = require('../../backend/features/maintenance/investigation');
    const recorder = (check) => ({ latest: (key) => (key === 'database' ? check : null), maxAgeMs: () => 5 * MIN });
    const fresh = { key: 'database', status: 'warn', at: new Date(T0 - 4 * MIN).toISOString() };
    assert.equal(investigation.databaseNow(T0, recorder(fresh)), fresh);
    assert.equal(investigation.databaseNow(T0, recorder({ ...fresh, at: new Date(T0 - 6 * MIN).toISOString() })), null, 'too old');
    assert.equal(investigation.databaseNow(T0, recorder({ ...fresh, at: 'never' })), null, 'no readable time');
    assert.equal(investigation.databaseNow(T0, recorder(null)), null, 'not checked yet');
    // the real recorder has what databaseNow asks for, so a renamed export cannot quietly switch the skip off
    const real = require('../../backend/features/aiops/healthRecorder');
    assert.equal(typeof real.latest, 'function');
    assert.ok(Number.isFinite(real.maxAgeMs('database')));
});

test('a test incident and a false alarm count as read, so opening them again does not read the history again', async () => {
    const investigation = require('../../backend/features/maintenance/investigation');
    const opened = Math.floor(T0 / 1000);
    const rows = [
        { id: 1, fingerprint: 'cpu', detector: 'baseline', kind: 'high', subject: 'cpu', title: 'CPU', evidence: null, verdict: null, opened, closed: null },
        { id: 2, fingerprint: 'test:drill', detector: 'test', kind: 'down', subject: 'kiosk', title: 'Drill', evidence: null, verdict: null, opened, closed: null },
        { id: 3, fingerprint: 'mem', detector: 'baseline', kind: 'high', subject: 'memory', title: 'Memory', evidence: null, verdict: 'false-alarm', opened, closed: null }
    ];
    const query = async (sql) => (sql.includes('FROM incidents') ? rows : []);
    const data = await investigation.read(query);
    assert.deepEqual([...data.readIds].sort(), [1, 2, 3], 'every incident row the read saw, test and false alarm included');
    investigation.forget();
    let reads = 0;
    const reader = async () => { reads++; return investigation.read(query); };
    for (const id of [3, 3, 3, 2, 2, 2]) await investigation.data(T0 + reads * MIN, id, reader);
    assert.equal(reads, 1, 'a false alarm and a test incident are opened three times each with one read');
    investigation.forget();
});

test('each grade has one reason, and only "sufficient" is a finding', () => {
    const tests = 9;
    const strong = { tested: true, newerEnough: true, split: false, gapOlder: 0.6, p: 1e-9, pass: true, guard: { result: 'holds' } };
    const g = (extra) => ev.gradeOf({ ...strong, ...extra }, tests);
    assert.deepEqual(g({ tested: false }), { grade: 'insufficient', gradeWhy: 'not-tested' });
    assert.deepEqual(g({ newerEnough: false }), { grade: 'preliminary', gradeWhy: 'newer-small' }, 'a strong older part with a thin newer part');
    assert.deepEqual(g({ newerEnough: false, gapOlder: 0.1 }), { grade: 'insufficient', gradeWhy: 'newer-small' }, 'a small difference is not even preliminary');
    assert.deepEqual(g({ newerEnough: false, p: 0.05 / tests }), { grade: 'insufficient', gradeWhy: 'newer-small' }, 'a chance level difference is not even preliminary');
    assert.deepEqual(g({ split: true, pass: false }), { grade: 'conflicting', gradeWhy: 'parts' });
    assert.deepEqual(g({ pass: false, guard: null }), { grade: 'no-relationship', gradeWhy: null });
    assert.deepEqual(g({ guard: { result: 'follows-time' } }), { grade: 'conflicting', gradeWhy: 'time' });
    assert.deepEqual(g({ guard: { result: 'not-checked' } }), { grade: 'preliminary', gradeWhy: 'time-not-checked' });
    assert.deepEqual(g({}), { grade: 'sufficient', gradeWhy: null });
    assert.equal(ev.MIN_NEWER, 4);
});

test('a pattern in 6 older episodes and 2 newer ones stays preliminary until the newer part has 4', () => {
    // 8 episodes: the split at two thirds leaves 2 in the newer part
    const data = wakeHistory({ episodes: 8 });
    const result = ev.investigate('services:slow:database', data);
    const wake = result.factors.find((f) => f.key === 'wake');
    assert.equal(wake.older.incidents.yes, 6);
    assert.equal(wake.newer.incidents.yes + wake.newer.incidents.no, 2);
    assert.equal(wake.newerEnough, false);
    assert.deepEqual([wake.finding, wake.grade, wake.gradeWhy], [false, 'preliminary', 'newer-small']);
    assert.equal(result.state, 'no-cause-found', 'nothing is a finding yet');
    // with 12 episodes the newer part has 4, and the same pattern is a finding
    const more = ev.investigate('services:slow:database', wakeHistory({ episodes: 12 })).factors.find((f) => f.key === 'wake');
    assert.deepEqual([more.newer.incidents.yes, more.finding, more.grade], [4, true, 'sufficient']);
});

test('a control that failed or could not be made demotes every finding, and a trusted one changes nothing', () => {
    const factors = [{ key: 'wake', finding: true, grade: 'sufficient', gradeWhy: null }, { key: 'cpu', finding: false, grade: 'no-relationship', gradeWhy: null }];
    assert.equal(ev.demoted(factors, { trusted: true }), factors);
    const failed = ev.demoted(factors, { trusted: false });
    assert.deepEqual(failed[0], { key: 'wake', finding: false, grade: 'preliminary', gradeWhy: 'control' });
    assert.equal(failed[1], factors[1], 'a condition that was no finding keeps its grade');
    assert.equal(ev.demoted(factors, { trusted: null })[0].gradeWhy, 'control-not-made');
    assert.equal(ev.demoted(factors, null)[0].gradeWhy, 'control-not-made');
    assert.equal(factors[0].finding, true, 'the input is not changed');
    // the report of an incident uses it: a trusted control keeps the finding
    const report = ev.reportFor(wakeHistory().incidents[20], wakeHistory());
    assert.equal(report.control.trusted, true);
    assert.equal(report.state, 'findings');
});
// <Jun Kai end>
