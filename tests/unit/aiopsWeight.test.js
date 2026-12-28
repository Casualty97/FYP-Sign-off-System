// Owner: Role 3, Jun Kai.
// When a CPU or memory level needs somebody: a rise has to take a quarter of the room that was left up to 100 %, against the
// day before and against what this hour usually reaches, and an open incident stays while its rise still matters. All
// readings are made up. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const detectors = require('../../backend/features/aiops/detectors');
const { createEngine, memoryStore } = require('../../backend/features/aiops/incidents');
const playbooks = require('../../backend/features/aiops/playbooks'), advisor = require('../../backend/features/aiops/advisor');
const { incidentFacts } = require('node:vm').runInNewContext(require('node:fs').readFileSync(require('node:path').join(__dirname, '../../frontend/admin/js/incidents.js'), 'utf8') + '\n;({ incidentFacts })', { document: { addEventListener() {} }, window: { addEventListener() {} }, localStorage: { getItem: () => null }, console });
const tile = (one) => { const { label, value } = incidentFacts({ status: 'open', ...one })[1]; return `${label}: ${value}`; };

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;
const NOW = Date.parse('2026-12-16T14:50:00+08:00'); // a Wednesday
const ONLY = Object.fromEntries(detectors.DETECTOR_KEYS.map((key) => [key, { enabled: ['spike', 'timeOfDay', 'drift'].includes(key), sensitivity: 3 }]));
const swing = (t) => ((Math.round(t / MINUTE) * 7) % 5 - 2) * 0.05; // a still level: 0.1 to both sides

// what the engine hands to the detectors at one moment. level(t): percent, NaN while the PC is off
function readings(metric, level, now, days = detectors.HOUR_DAYS || 14) {
    const samples = [], hours = [], lead = [], means = new Map();
    for (let t = now - DAY; t <= now; t += MINUTE) { const v = level(t); if (!Number.isNaN(v)) samples.push({ t, v }); }
    for (let d = days; d >= 0; d--) for (let t = now - d * DAY - (now % HOUR); t < now - d * DAY - (now % HOUR) + HOUR && t <= now; t += MINUTE) { const v = level(t); if (!Number.isNaN(v)) hours.push({ t, v }); }
    for (let d = days; d >= 0; d--) for (let t = now - d * DAY - (now % HOUR) - 15 * MINUTE; t < now - d * DAY - (now % HOUR); t += MINUTE) { const v = level(t); if (!Number.isNaN(v)) lead.push({ t, v }); }
    for (const p of samples) { const t = Math.floor(p.t / (10 * MINUTE)) * 10 * MINUTE, one = means.get(t) || { sum: 0, n: 0 }; means.set(t, { sum: one.sum + p.v, n: one.n + 1 }); }
    return { now, intervalSeconds: 60, awakeSeconds: DAY / 1000, samples: { [metric]: samples }, hourSeries: { [metric]: hours }, leadSeries: { [metric]: lead }, driftSeries: metric === 'memory' ? { memory: [...means].map(([t, one]) => ({ t, v: one.sum / one.n })) } : {} };
}
const look = (metric, level, { now = NOW, open } = {}) => detectors.runAll({ ...readings(metric, level, now), open }, { detectors: ONLY });
const found = (metric, level, now) => look(metric, level, { now }).anomalies.map((a) => a.detector).sort();
const since = (from, before, after) => (t) => (t >= from ? after : before) + swing(t);

test('a still memory that moves by half a point is no alarm, and neither is a small rise', () => {
    assert.deepEqual(found('memory', since(NOW - 20 * MINUTE, 81.6, 82.1)), [], '82 % is not far above the usual 82 %');
    // 20 points were left, so 5 of them are the line
    assert.deepEqual(found('memory', since(NOW - 40 * MINUTE, 80, 84.7)), []);
    assert.deepEqual(found('memory', since(NOW - 40 * MINUTE, 80, 85.3)), ['spike', 'timeOfDay']);
    // the same line for a slow climb
    const climb = (to) => found('memory', (t) => 80 + (to - 80) * Math.max(0, (t - NOW + 10 * HOUR) / (10 * HOUR)) + swing(t)).includes('drift');
    assert.deepEqual([climb(84.5), climb(86)], [false, true]);
});

test('close to the limit every rise is an alarm, unless the level is usual there', () => {
    assert.deepEqual(found('memory', since(NOW - 20 * MINUTE, 94.2, 95.2)).slice(-2), ['spike', 'timeOfDay']);
    assert.deepEqual(found('memory', since(NOW - 20 * MINUTE, 95.6, 96.2)), []);
    // short peaks to 100 % at this hour of every day do not make a CPU that is stuck at 97 % usual
    const peaks = (t) => (t >= NOW - 20 * MINUTE ? 97 : t % HOUR >= 5 * MINUTE && t % HOUR < 11 * MINUTE ? 100 : 6) + swing(t);
    assert.ok(found('cpu', peaks).includes('spike'));
});

test('a level that this hour reaches on many days is usual, also when the day before was calm', () => {
    const work = (t, from) => { const d = new Date(t + 8 * HOUR); return d.getUTCDay() % 6 > 0 && d.getUTCHours() * 60 + d.getUTCMinutes() >= from; };
    const monday = Date.parse('2026-12-14T14:50:00+08:00'), day = (t) => (work(t, 14 * 60 + 20) ? 88 : 74) + swing(t);
    assert.deepEqual(found('memory', day, monday), []);
    // calm at this hour, but the day around it is that high: above the hour, and no sudden rise
    const lunch = (t) => (new Date(t + 8 * HOUR).getUTCHours() === 14 ? (t < NOW - HOUR ? 66 : 84) : 81) + swing(t);
    assert.deepEqual(found('memory', lunch), ['timeOfDay']);
    // the same rise on a Sunday is not
    const sunday = Date.parse('2026-12-13T14:50:00+08:00');
    assert.ok(found('memory', (t) => (t >= sunday - 30 * MINUTE ? 88 : day(t)), sunday).includes('timeOfDay'));
    // only on the three Mondays before
    const backup = (t) => (new Date(t + 8 * HOUR).getUTCDay() === 1 && new Date(t + 8 * HOUR).getUTCHours() === 14 ? 78 : 6) + swing(t);
    assert.deepEqual(found('cpu', backup, monday), []);
    assert.deepEqual(found('cpu', (t) => (t < monday - 15 * DAY ? 6 : backup(t)), monday), ['spike'], 'two Mondays are too few');
});

test('a job that ends every day on the hour is no alarm in the minutes after it, but one that goes on is', () => {
    const TEN = Date.parse('2026-12-16T10:00:00+08:00');
    const job = (end, last) => (t) => { const hour = new Date(t + 8 * HOUR).getUTCHours(); return (hour >= end - 1 && hour < end ? 88 : t >= last && t < last + HOUR ? 88 : 6) + swing(t); };
    for (const minutes of [0, 1, 2, 3]) assert.deepEqual(found('cpu', job(10), TEN + minutes * MINUTE), [], `${minutes} minutes after it`);
    // past midnight the minutes before the hour are on the day before
    assert.deepEqual(found('cpu', job(24), Date.parse('2026-12-16T00:01:00+08:00')), []);
    // and those of this night are no earlier day
    const MIDNIGHT = Date.parse('2026-12-16T00:00:00+08:00'), nights = (t) => ([0, 7, 14].some((d) => Math.abs(t - MIDNIGHT + d * DAY) <= 10 * MINUTE) ? 88 : 6) + swing(t);
    assert.deepEqual(found('cpu', nights, MIDNIGHT), ['spike']);
    // the job that does not end is found in the first minutes, and one that goes on a little lower a bit later
    assert.deepEqual(found('cpu', job(10, TEN), TEN + 2 * MINUTE), ['spike', 'timeOfDay']);
    assert.deepEqual(found('cpu', (t) => (t >= TEN ? 75 : job(10)(t)), TEN + 6 * MINUTE), ['spike', 'timeOfDay']);
    // one reading at the full hour is no level of the hour
    const tick = (t) => (t >= NOW - 20 * MINUTE ? 85 : t % HOUR === 0 ? 100 : 6) + swing(t);
    assert.ok(found('cpu', tick).includes('spike'));
});

test('a fault of four days does not make itself usual: the same fault is found again a week later', () => {
    const stuck = (t) => ((t > NOW - 12 * DAY && t < NOW - 8 * DAY) || t >= NOW - 20 * MINUTE ? 85 : 6) + swing(t);
    assert.ok(found('cpu', stuck).includes('spike'));
    // with few days of readings three of them are a third, and today is not one
    const young = (t) => (t < NOW - 4.5 * DAY ? NaN : (t > NOW - 2.5 * DAY && t < NOW - 0.6 * DAY) || t >= NOW - 20 * MINUTE ? 85 : 6) + swing(t);
    assert.ok(found('cpu', young).includes('spike'));
});

test('"usually on Wednesdays" needs three earlier Wednesdays, and today is not one of them', () => {
    const wednesday = (t) => (new Date(t + 8 * HOUR).getUTCDay() === 3 && t < NOW - DAY ? 70 : t >= NOW - 20 * MINUTE ? 96 : 10) + swing(t);
    const said = (days) => detectors.detectTimeOfDay({ series: readings('cpu', wednesday, NOW, days).hourSeries.cpu, metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 60 });
    assert.deepEqual([said(14).evidence.baselineKind, said(20).evidence.baselineKind], ['hour', 'hour']);
    assert.equal(said(22).evidence.baselineKind, 'weekday');
    assert.match(said(22).explanation, /On the 3 earlier Wednesdays with samples/);
    assert.equal(detectors.HOUR_DAYS, 22, 'so many days have to be read');
});

// the real engine over days: what is open at each check, and how many incidents there were
async function days(metric, level, from, to, every = 10) {
    const store = memoryStore(), open = [];
    let now = from;
    const engine = createEngine({ store, detect: detectors.runAll, load: async () => readings(metric, level, now), settings: () => ({ enabled: true, intervalSeconds: 60, clearAfterMinutes: 10, cooldownMinutes: 30, detectors: ONLY }), now: () => new Date(now) });
    for (; now <= to; now += every * MINUTE) { await engine.tick(); open.push((await store.listOpen()).length > 0); }
    return { open, all: await store.list({ status: 'all', limit: 200 }), at: (t) => open[Math.round((t - from) / (every * MINUTE))] };
}

test('a CPU that is stuck for three days is one open incident until it is over', async () => {
    const start = NOW - 3 * DAY, end = NOW - 2 * HOUR, stuck = (t) => (t >= start && t < end ? 82 + (t - start) / DAY : 6) + swing(t);
    const said = await days('cpu', stuck, start - HOUR, NOW);
    const first = said.open.indexOf(true);
    assert.ok(first >= 0 && said.at(start + 30 * MINUTE), 'found in the first half hour');
    assert.ok(said.open.slice(first, Math.floor((end - start + HOUR) / (10 * MINUTE))).every(Boolean), 'open all the time');
    assert.deepEqual([said.at(end + 40 * MINUTE), said.at(NOW)], [false, false], 'and closed after it');
    assert.deepEqual(said.all.map((one) => one.detector).sort(), ['spike', 'timeOfDay']);
    // the title follows the highest reading, but the level it is held against is the one from the start
    assert.deepEqual(said.all.map((one) => Math.round(one.evidence.usual)), [6, 6]);
});

test('a fault that gets worse for a while, or stops for a quarter of an hour, keeps the usual level from its start', async () => {
    const start = NOW - 30 * HOUR, worse = (t) => (t < start ? 6 : t < start + 20 * HOUR ? 82 : t < start + 21 * HOUR ? 98 : 82) + swing(t);
    const stops = (t) => (t >= start + 19.7 * HOUR && t < start + 20 * HOUR ? 6 : worse(t));
    for (const level of [worse, stops]) {
        const spike = (await days('cpu', level, start - HOUR, NOW)).all.filter((one) => one.detector === 'spike');
        assert.deepEqual(spike.map((one) => [one.status, one.severity, Math.round(one.evidence.usual)]), [['open', 'critical', 6]]);
    }
});

test('an incident is over when half of the rise that opens one is gone, or when this hour usually reaches that', () => {
    const open = (usual, more = {}) => [{ fingerprint: 'spike:high:memory', opened_at: new Date(NOW - 2 * DAY).toISOString(), evidence: { usual, baseline: 70, ...more } }];
    const stays = (level, usual) => look('memory', (t) => (t > NOW - 2.1 * DAY ? level : usual) + swing(t), { open: open(usual) }).still.includes('spike:high:memory');
    assert.deepEqual([stays(82.8, 80), stays(82.2, 80)], [true, false]);
    assert.deepEqual([stays(79.5, 60), stays(80.5, 60)], [false, true], 'under 80 % there is no alarm about memory');
    assert.deepEqual([stays(95.4, 94.9), stays(95.4, 95.1)], [true, false]);
    // an incident from before this rule has only the usual level that it shows
    assert.ok(look('memory', (t) => (t > NOW - 2.1 * DAY ? 82 : 70) + swing(t), { open: open(undefined) }).still.includes('spike:high:memory'));
    // the days of the incident itself never count, however many they are
    const old = [{ ...open(60)[0], opened_at: new Date(NOW - 12 * DAY).toISOString() }];
    assert.deepEqual(look('memory', (t) => (t > NOW - 12.1 * DAY ? 88 : 60) + swing(t), { open: old }).still, ['spike:high:memory']);
    // every afternoon before it was like that too
    const night = [{ ...open(60)[0], opened_at: new Date(NOW - 11 * HOUR).toISOString() }];
    const noon = (t) => (new Date(t + 8 * HOUR).getUTCHours() >= 12 || t > NOW - 11 * HOUR ? 88 : 60) + swing(t);
    assert.deepEqual(look('memory', noon, { open: night }).still, []);
    assert.deepEqual(look('memory', (t) => (t > NOW - 11 * HOUR ? 88 : 60) + swing(t), { open: night }).still, ['spike:high:memory']);
});

test('without a reading nobody knows whether it is over, and other incidents are left alone', () => {
    const gone = (t) => (t > NOW - 30 * MINUTE ? NaN : 90 + swing(t)), row = (fingerprint, evidence) => ({ fingerprint, evidence, opened_at: new Date(NOW - 5 * HOUR).toISOString() });
    const said = look('memory', gone, { open: [row('spike:high:memory', { usual: 60 }), row('services:down:database', { usual: 60 }), row('drift:rising:disk', { usual: 60 }), row('spike:high:cpu', null)] });
    assert.deepEqual([said.held.filter((f) => f.split(':').length > 2 && !f.endsWith(':')), said.still], [['spike:high:memory'], []]);
    // readings that are no readings stop nothing else either
    const broken = detectors.runAll({ now: NOW, samples: { memory: 'not a series' }, open: [row('spike:high:memory', { usual: 60 })] }, { detectors: ONLY });
    assert.ok(broken.held.includes('spike:high:memory') && broken.states.timeOfDay);
});

test('a reading that is gone for good while the others come in closes its incident, as before', async () => {
    const said = async (others) => {
        const store = memoryStore(), start = NOW - 3 * HOUR, open = [];
        let now = NOW - 4 * HOUR;
        const card = (t) => (t < start ? 8 : t < start + 40 * MINUTE ? 92 : NaN) + swing(t), engine = createEngine({
            store, detect: detectors.runAll, settings: () => ({ enabled: true, intervalSeconds: 60, clearAfterMinutes: 10, cooldownMinutes: 30, detectors: ONLY }), now: () => new Date(now),
            load: async () => { const gpu = readings('gpu', card, now), cpu = readings('cpu', (t) => 10 + swing(t), now); return others ? { ...gpu, samples: { ...gpu.samples, ...cpu.samples } } : gpu; }
        });
        for (; now <= NOW; now += 5 * MINUTE) { await engine.tick(); open.push((await store.listOpen()).length); }
        return [Math.max(...open), open[Math.round((HOUR + 60 * MINUTE) / (5 * MINUTE))]];
    };
    assert.deepEqual([await said(true), await said(false)], [[2, 0], [2, 2]]);
});

test('a detector that is made less sensitive closes what it would not have opened', () => {
    const row = (fingerprint, evidence) => ({ fingerprint, evidence, opened_at: new Date(NOW - 26 * HOUR).toISOString() }), memory = (t) => (t > NOW - 26 * HOUR ? 88 : 60) + swing(t);
    const kept = (one, sensitivity) => detectors.runAll({ ...readings('memory', memory, NOW), open: [one] }, { detectors: { ...ONLY, [one.fingerprint.split(':')[0]]: { enabled: true, sensitivity } } }).still.length;
    const levels = (one) => [1, 2, 3, 4, 5].map((sensitivity) => kept(one, sensitivity));
    // 28 points, 4 times its usual swing now (it was more): enough for the levels 3 to 5. A climb of 4.5 spreads: for 4 and 5
    assert.deepEqual(levels(row('spike:high:memory', { usual: 60, spread: 7, z: 9, sensitivity: 5 })), [0, 0, 1, 1, 1]);
    assert.deepEqual(levels(row('drift:rising:memory', { usual: 60, sigmas: 4.5, sensitivity: 5 })), [0, 0, 0, 1, 1]);
    // found at level 2, so only level 1 is less; an incident from before the update does not say it
    assert.deepEqual(levels(row('spike:high:memory', { usual: 60, spread: 7, z: 9, sensitivity: 2 })), [0, 1, 1, 1, 1]);
    assert.deepEqual(levels(row('spike:high:memory', { usual: 60, spread: 7, z: 9 })), [1, 1, 1, 1, 1]);
    const climb = look('memory', (t) => 70 + 20 * Math.max(0, (t - NOW + 10 * HOUR) / (10 * HOUR)) + swing(t)).anomalies.find((a) => a.detector === 'drift');
    assert.ok(climb.evidence.sigmas >= detectors.H[3] && climb.evidence.sigmas < 1000 && climb.evidence.sensitivity === 3, String(climb.evidence.sigmas));
});

test('the page names the usual level from the opening, also when a later find is worse or the incident comes back', async () => {
    const start = NOW - 50 * HOUR, stuck = (t) => (t < start ? 6 : t >= NOW - 20 * MINUTE ? 99 : 82) + swing(t);
    for (const back of [false, true]) {
        const level = (t) => (back && t >= NOW - 50 * MINUTE && t < NOW - 20 * MINUTE ? 6 : stuck(t));
        const all = (await days('cpu', level, start - HOUR, NOW, 5)).all;
        assert.deepEqual(all.map((one) => [one.detector, one.status]).sort(), [['spike', 'open'], ['timeOfDay', 'open']]);
        for (const { detector, title, explanation, evidence } of all) {
            assert.match(title, /^CPU at 99 %, .*\b6 %/);
            assert.deepEqual([Math.round(evidence.baseline), Math.round(evidence.usual)], [6, 6]);
            if (detector !== 'spike') continue; // the earlier Wednesdays were calm, so this one names them
            assert.equal(title, 'CPU at 99 %, far above the usual 6 %');
            assert.match(explanation, /^CPU use averaged 99 % over the last (5|15) minutes\. When this incident opened, the usual level was 6 % \((usual swing ± 0\.1 %\), so this is \d+ times its usual swing above normal|it almost never moves\), so this is far above normal)\.$/);
            assert.ok(evidence.sinceOpening && evidence.z > 100);
            assert.deepEqual([tile({ detector, evidence }), tile({ detector: 'timeOfDay', evidence }), tile({ detector: 'timeOfDay', evidence: { ...evidence, sinceOpening: undefined } })], ['Usually: 6 %', 'Usually: 6 %', 'Usually at this hour: 6 %']);
        }
    }
    // a lower usual level in the later find is the better one, with the words of that find
    const later = { title: 'CPU at 90 %, far above the usual 20 %', explanation: 'x', evidence: { metric: 'cpu', value: 90, usual: 20, baseline: 20, z: 50, windowSeconds: 300 } };
    assert.equal(detectors.asOpened({ title: 'CPU at 80 %, far above the usual 40 %', evidence: { usual: 40, z: 30 } }, later), later);
    // a climb still says since when, and it goes on as a climb
    const climbs = (value) => detectors.asOpened({ title: 'x', evidence: { usual: 71, spread: 0.5, z: 30, baselineKind: 'climb', since: '25 Nov' } }, { title: 'x', severity: 'critical', evidence: { metric: 'memory', value, usual: 80, z: 9, windowSeconds: 900, baselineKind: 'weekday' } });
    assert.deepEqual([climbs(90).title, climbs(90).evidence.baselineKind, climbs(90).evidence.baseline, climbs(90).evidence.z], ['Memory at 90 %, up from about 71 % on 25 Nov', 'climb', 71, 38]);
    assert.equal(climbs(90).explanation, 'Memory use averaged 90 % over the last 15 minutes. It was about 71 % on 25 Nov and has climbed since.');
    assert.deepEqual([climbs(90).evidence.since, climbs(94.9).severity, climbs(95).severity], ['25 Nov', 'warn', 'critical']);
    // never fewer times its usual swing than at the opening, because the saved swing is rounded
    assert.equal(detectors.asOpened({ title: 'x', evidence: { usual: 18, spread: 0, z: 400 } }, later).evidence.z, 400);
});

test('an incident from before the update goes on with the usual level in its words, so it does not close while the CPU is stuck', async () => {
    const { usual, ...before } = { metric: 'cpu', value: 82, baseline: 6, spread: 0.1, z: 760, usual: 6 }, store = memoryStore(), now = new Date(NOW);
    await store.insert({ detector: 'spike', kind: 'high', subject: 'cpu', fingerprint: 'spike:high:cpu', severity: 'warn', title: 'CPU at 82 %, far above the usual 6 %', explanation: 'x', evidence: before, status: 'open', opened_at: new Date(NOW - 3 * HOUR).toISOString(), last_seen_at: new Date(NOW - 5 * MINUTE).toISOString(), occurrences: 1 });
    // the fault is most of the last 24 hours, and now it is worse
    const engine = createEngine({ store, detect: detectors.runAll, load: async () => readings('cpu', (t) => (t < NOW - 20 * HOUR ? 6 : t > NOW - 10 * MINUTE ? 99 : 82) + swing(t), NOW), settings: () => ({ enabled: true, intervalSeconds: 60, clearAfterMinutes: 10, cooldownMinutes: 30, detectors: ONLY }), now: () => now });
    await engine.tick();
    const one = (await store.list({ status: 'all', limit: 10 })).find((row) => row.detector === 'spike');
    assert.deepEqual([one.title, one.evidence.usual], ['CPU at 99 %, far above the usual 6 %', usual]);
    const rise = detectors.asOpened({ title: 'x', evidence: { before: 60, after: 88 } }, { title: 'y', evidence: { metric: 'memory', value: 90, usual: 85 } });
    assert.deepEqual([rise.title, rise.evidence.usual], ['y', 60], 'a sudden rise names it as before, and a later rise keeps its own words');
});

test('a memory level that went up stays an incident until it goes down, as its steps say', async () => {
    const start = NOW - 60 * HOUR, end = NOW - 2 * HOUR, said = await days('memory', (t) => (t >= start && t < end ? 90 : 62) + swing(t), start - HOUR, NOW);
    assert.ok(said.all.some((one) => one.detector === 'drift') && said.at(end - 10 * MINUTE));
    assert.equal(said.at(NOW), false);
});

test('a slow leak of weeks is told before 90 % and stays, because weeks that climb are no usual level', async () => {
    for (const [slope, more] of [[0.7, 0], [0.7, 2], [1, 4]]) {
        // the last value of today is 98 %; more: points that a working hour takes
        const leak = (t) => 98 - slope * (NOW - t) / DAY - (new Date(t + 8 * HOUR).getUTCHours() >= 9 && new Date(t + 8 * HOUR).getUTCHours() < 18 ? 0 : more) + swing(t);
        const from = NOW - Math.ceil(12 / slope) * DAY, said = await days('memory', leak, from, NOW, 60), first = said.open.indexOf(true), name = `${slope} a day, ${more} more by day`;
        assert.ok(first >= 0 && leak(from + first * HOUR) < 90, `${name}: ${first < 0 ? 'never' : leak(from + first * HOUR).toFixed(1)}`);
        const over = said.open.slice(Math.round((NOW - 8 / slope * DAY - from) / HOUR));
        assert.ok(over.every(Boolean), `${name}: open at ${over.filter(Boolean).length} of ${over.length} checks from 90 % on`);
    }
    // a level per week, the newest first. A part of the rise in each week, up to now, and from 85 % on
    const weeks = (now, ...levels) => { const one = detectors.detectTimeOfDay({ series: readings('memory', (t) => (t > NOW - 20 * MINUTE ? now : levels[Math.min(2, Math.floor((NOW - t) / (7.1 * DAY)))]) + swing(t), NOW).hourSeries.memory, metric: 'memory', now: NOW, sensitivity: 3, intervalSeconds: 60 }); return one && [one.evidence.baselineKind, Math.round(one.evidence.usual)]; };
    assert.deepEqual([weeks(86, 82, 78, 74), weeks(84.5, 81, 77, 73)], [['climb', 74], null]);
    assert.deepEqual([weeks(86, 74, 74, 74), weeks(86, 84, 74, 73.5), weeks(86, 83.9, 83.8, 74), weeks(86, 74, 78, 82), weeks(86, 88, 80, 74)], [['weekday', 74], ['weekday', 74], ['weekday', 84], null, null]);
    // without three earlier Wednesdays: six earlier days, two for each third
    const young = (days, day = 2) => { const one = detectors.detectTimeOfDay({ series: readings('memory', (t) => 90 - day * Math.floor((NOW + HOUR - t) / DAY) + swing(t), NOW, days).hourSeries.memory, metric: 'memory', now: NOW, sensitivity: 3, intervalSeconds: 60 }); return one && [one.evidence.baselineKind, Math.round(one.evidence.usual)]; };
    assert.deepEqual([young(6), young(5)], [['climb', 79], null]);
    // a slower one is told too, although last week was nearly as high, and it stays when a check does not find it
    const slow = (now) => (t) => now - 0.2 * (NOW - t) / DAY + swing(t), row = (kind) => ({ fingerprint: 'spike:high:memory', evidence: { usual: 81.8, baselineKind: kind }, opened_at: new Date(NOW - 2 * HOUR).toISOString() });
    assert.ok(found('memory', slow(89)).includes('timeOfDay'));
    assert.deepEqual(look('memory', slow(86), { open: [row('climb')] }).still, ['spike:high:memory']);
    assert.deepEqual(look('memory', slow(86), { open: [row('weekday')] }).still, []);
    const hour = look('memory', (t) => 98 - 0.7 * (NOW - t) / DAY + swing(t)).anomalies.find((a) => a.detector === 'timeOfDay');
    assert.equal(hour.title, 'Memory at 98 %, up from about 83 % on 25 Nov');
    assert.equal(tile(hour), `Before the climb: about ${hour.evidence.baseline} %`);
    assert.match(hour.explanation, /At this hour \(2:00 pm to 3:00 pm Singapore time\) it was about 83 % on 25 Nov, 88 % on 2 Dec and 93 % on 9 Dec\.$/);
    // processor time does not climb like that: levels that happen to rise are no leak
    assert.deepEqual([found('cpu', (t) => 98 - 0.7 * (NOW - t) / DAY + swing(t)), found('gpu', (t) => 98 - 0.7 * (NOW - t) / DAY + swing(t))], [[], []]);
});

test('a leak is amber first and red from 95 % on, says since when it climbs, and its help does not say to wait', async () => {
    const leak = (t) => Math.min(97, 97 - 0.7 * (NOW - 2 * DAY - t) / DAY) + swing(t), from = NOW - 20 * DAY, store = memoryStore(), seen = [];
    let now = from;
    const engine = createEngine({ store, detect: detectors.runAll, load: async () => readings('memory', leak, now), settings: () => ({ enabled: true, intervalSeconds: 60, clearAfterMinutes: 10, cooldownMinutes: 30, detectors: ONLY }), now: () => new Date(now) });
    for (; now <= NOW; now += HOUR) { await engine.tick(); const one = (await store.listOpen()).find((row) => row.detector === 'timeOfDay'); if (one) seen.push({ ...one, at: leak(now) }); }
    assert.ok(seen.length > 200 && new Set(seen.map((one) => one.id)).size === 1, `one incident, open at ${seen.length} checks`);
    assert.deepEqual(['warn', 'critical'].map((severity) => { const some = seen.filter((one) => one.severity === severity).map((one) => one.at); return [Math.round(Math.min(...some)), Math.round(Math.max(...some))]; }), [[85, 95], [95, 97]]);
    for (const { title, explanation } of seen) {
        const [, was, since] = title.match(/^Memory at \d\d %, up from about (\d\d %) on (\d+ (?:Nov|Dec))$/);
        assert.ok(explanation.includes(`about ${was} on ${since}`), `${title}: ${explanation}`);
        assert.doesNotMatch(explanation, /usual|for weeks/);
    }
    const last = seen[seen.length - 1], help = playbooks.helpFor(last, null).steps.map((one) => one.text).join('\n');
    assert.match(last.explanation, / and has climbed since\.$/);
    assert.match(help, /Do not wait for this to go away.*When you know the programme that grew, close it and open it again\. Or restart the server PC at a quiet time.*\*\*False alarm\*\*/);
    assert.doesNotMatch(help, /Nothing else to do|closes by itself/);
    // an amber one could say "nothing to do yet": not for a climb
    assert.deepEqual([playbooks.allowedFor(seen[0]), playbooks.allowedFor({ ...seen[0], evidence: {} })], [['close-heavy-apps'], ['close-heavy-apps', 'none']]);
    assert.match(advisor.ruleAdvice(seen[0]).summary, /^Memory use has climbed since \d+ (Nov|Dec)\.$/);
});
// <Jun Kai end>
