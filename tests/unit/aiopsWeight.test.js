// Owner: Role 3, Jun Kai.
// When a CPU or memory level needs somebody: a rise has to take a quarter of the room that was left up to 100 %, against the
// day before and against what this hour usually reaches, and an open incident stays while its rise still matters. All
// readings are made up. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const detectors = require('../../backend/features/aiops/detectors');
const { createEngine, memoryStore } = require('../../backend/features/aiops/incidents');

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
// <Jun Kai end>
