// Owner: Role 3, Jun Kai.
// The time until the disk is full on a PC that is switched off at night and at the weekend, on one that is on for a few hours, and
// while only the kiosk app is closed: what the pages say (left) and what the alarm about a slow rise does. All readings are made up.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const detectors = require('../../backend/features/aiops/detectors');
const { diskOutlook, atNow, leftWith, predictor, risen } = require('../../backend/features/maintenance/predict');

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, RISE = 'drift:rising:disk';
const sgt = (text) => Date.parse(`2026-12-${text}:00+08:00`); // sgt('14T08:00') is a Monday
const hourOf = (t) => new Date(t + 8 * HOUR).getUTCHours();
const weekday = (t) => new Date(t + 8 * HOUR).getUTCDay() % 6 > 0;
const work = (from, to) => (t) => weekday(t) && hourOf(t) >= from && hourOf(t) < to;

// the average of each hour that had readings until now, as the database gives them. used(t): GB
function hourly(used, on, now, days = 30) {
    const sums = new Map();
    for (let t = now - days * DAY; t <= now; t += 2 * MINUTE) {
        if (!on(t)) continue;
        const start = Math.floor(t / HOUR) * HOUR, sum = sums.get(start) || { gb: 0, n: 0 };
        sums.set(start, { gb: sum.gb + used(t), n: sum.n + 1 });
    }
    return [...sums].map(([t, sum]) => ({ t, v: Math.round((sum.gb / sum.n) * 10) / 10 }));
}
const left = (points, total, now) => atNow(diskOutlook(points, total, now), now).left;
const off = Object.fromEntries(detectors.DETECTOR_KEYS.map((key) => [key, { enabled: false }]));
function alarm(points, total, now) {
    const series = points.filter((p) => p.t > now - 7 * DAY).map((p) => ({ t: p.t, v: Math.round((p.v / total) * 1000) / 10 }));
    const disk = { points, totalGb: total, percent: series.at(-1).v, readAt: now };
    const { anomalies, calm, still, held } = detectors.runAll({ now, disk, driftSeries: { memory: [], disk: series } }, { detectors: { ...off, drift: { enabled: true, sensitivity: 3 } } });
    return anomalies.length ? 'opens' : calm.includes(RISE) ? 'closes' : still.concat(held).includes(RISE) ? 'stays' : '';
}
const at = (from, to, step) => Array.from({ length: Math.floor((to - from) / step) + 1 }, (_, i) => from + i * step);

test('a copy that ended on Friday is no rise of Monday, also when the averages swing', () => {
    const on = work(8, 18), end = sgt('11T18:00');
    const copied = (t) => 415 + 0.2 * (t - end) / DAY + 25 * Math.max(0, Math.min(1, (t - sgt('11T13:00')) / (5 * HOUR)));
    const before = hourly(copied, on, end), monday = [440.9, 441.1, 438.8, 440.1, 439.2, 441.5, 440.2, 441.4];
    monday.forEach((_, i) => {
        const now = sgt('14T08:00') + (i + 1) * HOUR - MINUTE, points = [...before, ...monday.slice(0, i + 1).map((v, h) => ({ t: sgt('14T08:00') + h * HOUR, v }))];
        assert.notEqual(left(points, 500, now).kind, 'now', `at hour ${i + 1}`);
        if (i > 1) assert.notEqual(alarm(points, 500, now), 'opens', `at hour ${i + 1}`);
    });
    // the same Friday, and it goes on at the speed it had
    const goesOn = (t) => copied(t) + 5 * Math.max(0, (t - sgt('14T08:00')) / HOUR), now = sgt('14T12:30');
    assert.deepEqual([left(hourly(goesOn, on, now), 500, now).kind, alarm(hourly(goesOn, on, now), 500, now)], ['now', 'opens']);
});

test('24 hours with the PC on are three working days, so the usual growth of a week is no rise on Monday', () => {
    const on = work(9, 17);
    // GB at 5 GB on every working day, 45 GB free on Friday evening
    const used = (t) => { const d = (t - sgt('14T00:00')) / DAY, week = Math.floor(d / 7), day = Math.floor(d - 7 * week); return 431 + 25 * week + 5 * Math.min(5, day) + (day < 5 ? 5 * Math.max(0, Math.min(1, ((d % 1 + 1) % 1 * 24 - 9) / 8)) : 0); };
    for (const now of at(sgt('14T09:05'), sgt('14T16:55'), 10 * MINUTE)) {
        const disk = diskOutlook(hourly(used, on, now), 476, now), { kind, text } = atNow(disk, now).left;
        assert.equal(kind, 'days', `${new Date(now + 8 * HOUR).toISOString().slice(11, 16)} ${kind} ${text}`);
        assert.ok(disk.newestGb <= 5, `${disk.newestGb} GB in a day`);
    }
    // the same PC with a log that runs since Friday noon: the first reading of Monday still says it
    const log = (t) => used(t) + 6 * Math.max(0, Math.min(5, (t - sgt('11T12:00')) / HOUR)) + 6 * Math.max(0, (t - sgt('14T09:00')) / HOUR), now = sgt('14T09:05');
    assert.equal(left(hourly(log, on, now), 520, now).kind, 'before');
});

test('a copy that was over before an older break was not filling the disk before the newest one', () => {
    const on = (t) => work(8, 20)(t) || (t >= sgt('12T10:00') && t < sgt('12T12:00')), monday = sgt('14T08:05');
    const copy = (t) => 300 + 0.1 * (t - monday) / DAY + 60 * Math.max(0, Math.min(1, (t - sgt('11T14:00')) / (6 * HOUR)));
    for (const now of at(monday, sgt('14T09:25'), 10 * MINUTE)) assert.equal(left(hourly(copy, on, now), 476, now).kind, 'days');
    // a log that also ran on Saturday
    const log = (t) => copy(t) + 10 * Math.max(0, Math.min(2, (t - sgt('12T10:00')) / HOUR));
    assert.equal(left(hourly(log, on, monday), 476, monday).kind, 'before');
});

test('a disk that fills up within days is one incident, also on a disk that is cleaned every week', () => {
    const start = sgt('22T11:00'), always = () => true;
    const used = (t) => { const days = (t - sgt('22T11:00')) / DAY; return t < start ? 380 + 5 * ((days + 700) % 7) : 380 + 18 * days; };
    const said = at(start + 53 * HOUR, start + 57 * HOUR, 6 * MINUTE).map((now) => alarm(hourly(used, always, now), 476, now));
    const first = said.indexOf('opens');
    assert.ok(first >= 0, said.join(','));
    assert.ok(!said.slice(first).includes('closes'), said.join(','));
});

test('on a PC that is on for 3 hours a day an incident of a copy is over a week later', () => {
    const on = work(8, 11), copied = (t) => 440 + (t > sgt('07T08:18') ? 12 : 0);
    const said = [8, 9, 14, 15, 16].map((day) => { const now = sgt(`${String(day).padStart(2, '0')}T08:30`); return alarm(hourly(copied, on, now), 500, now); });
    assert.ok(said[0] === 'opens' && said.slice(2).every((s) => s === '' || s === 'closes'), said.join(','));
});

test('the first reading after a night does not say that something still goes on', () => {
    // 21 GB came yesterday, but its last 3 hours brought nothing any more
    const start = sgt('11T08:00'), now = start + 20 * MINUTE, on = (t) => hourOf(t) >= 8 && hourOf(t) < 18, hours = (t) => (t - sgt('10T08:00')) / HOUR;
    const used = (t) => 380 + 3 * Math.max(0, Math.min(7, hours(t))) - Math.max(0, Math.min(3, hours(t) - 7));
    const { lately } = atNow(diskOutlook(hourly(used, on, now), 500, now), now);
    assert.deepEqual([lately.fresh, lately.days], [false, null]);
});

test('files that were deleted while the PC was off are taken off the speed of the newest hours', () => {
    // 36 GB in the last 3 hours of a day, 12 GB of them gone in the morning, then 4 GB an hour: really 21.5 hours are left
    const start = sgt('11T08:00'), now = start + 2.5 * HOUR, on = (t) => hourOf(t) >= 8 && hourOf(t) < 18;
    const used = (t) => 380 + 12 * Math.max(0, Math.min(3, (t - sgt('10T15:00')) / HOUR)) + (t >= start ? 4 * (t - start) / HOUR - 12 : 0);
    const said = left(hourly(used, on, now), 500, now);
    assert.ok(said.kind === 'now' && said.unit === 'hours' && said.n >= 14 && said.n <= 22, said.text);
});

test('while only the kiosk app was closed, what came meanwhile counts at the first reading', () => {
    const closed = [sgt('11T12:05'), sgt('11T16:05')], on = (t) => t < closed[0] || t >= closed[1], now = closed[1] + 2 * MINUTE;
    const log = (t) => 400 + 8 * Math.max(0, (t - closed[0]) / HOUR), points = hourly(log, on, now), said = left(points, 500, now);
    assert.equal(said.kind, 'now');
    assert.ok(said.unit === 'hours' && said.n >= 6 && said.n <= 9, said.text);
    // when nothing came meanwhile, the log stopped or the PC was off: that is not known yet
    const wait = hourly((t) => log(Math.min(t, closed[0])) - 6 * Math.max(0, Math.min(6, (closed[0] - t) / HOUR)), on, now);
    assert.equal(left(wait, 500, now).kind, 'before');
    // over a night such a step says nothing about this moment
    const night = [sgt('10T18:00'), sgt('11T08:00')], woke = night[1] + 2 * MINUTE;
    assert.equal(left(hourly((t) => 400 + (t >= night[1] ? 32 : 0), (t) => t < night[0] || t >= night[1], woke), 500, woke).kind, 'none');
});

test('hours that lie more than 3 days back say nothing, however many breaks there were', () => {
    // on for 20 minutes every 40 hours after a log stopped
    const stop = sgt('01T12:00'), on = (t) => t < stop || (t - stop) % (40 * HOUR) < 20 * MINUTE;
    const used = (t) => 380 + 0.2 * (t - stop) / DAY + 6 * Math.max(0, Math.min(3, (t - stop) / HOUR + 3));
    const kinds = [1, 2, 3, 6].map((n) => { const now = stop + n * 40 * HOUR + 10 * MINUTE; return left(hourly(used, on, now), 500, now).kind; });
    assert.ok(!kinds.includes('now'), kinds.join(','));
    assert.deepEqual(kinds.slice(1), ['days', 'days', 'days']);
});

test('one hour of readings after an older break does not show yet that a log has stopped', () => {
    // a log until Friday 20:00, the PC on for less than an hour on Saturday
    const on = (t) => t < sgt('11T20:00') || (t >= sgt('12T10:00') && t < sgt('12T10:50')) || t >= sgt('14T08:00');
    const log = (t) => 400 + 5 * Math.max(0, Math.min(t, sgt('11T20:00')) - sgt('11T14:00')) / HOUR, now = sgt('14T08:30');
    assert.equal(left(hourly(log, on, now), 500, now).kind, 'before');
});

test('the speed of the newest 24 hours leads while it goes on, and a copy that is over is named beside the usual growth', () => {
    const told = (used, now, on = () => true) => { const disk = atNow(diskOutlook(hourly(used, on, now), 500, now), now); return { disk, left: disk.left, led: risen(disk).left.kind }; };
    // 8 GB from 0:00 to 4:00, asked at 15:00: the second night in a row is a job that goes on, the first one is not known yet
    const nights = (...days) => (t) => 440 + 0.2 * (t - sgt('17T00:00')) / DAY + 8 * days.reduce((sum, d) => sum + Math.max(0, Math.min(1, (t - sgt(d + 'T00:00')) / (4 * HOUR))), 0);
    const twice = told(nights('15', '16'), sgt('16T15:00')), once = told(nights('16'), sgt('16T15:00'));
    assert.deepEqual([twice.led, twice.left.came, risen(twice.disk).left.came], ['rise', '8 GB came in the last 24 hours', '']);
    assert.deepEqual([once.led, once.left.came], ['days', '8 GB came in the last 24 hours']);
    // a tenth of it on the day before is no job
    const small = told((t) => nights('16')(t) + 0.8 * Math.max(0, Math.min(1, (t - sgt('15T00:00')) / (4 * HOUR))), sgt('16T15:00'));
    assert.equal(small.led, 'days');
    // when the readings are old, the last 24 hours are no news
    const old = atNow(diskOutlook(hourly(nights('16'), () => true, sgt('16T15:00')), 500, sgt('16T15:00')), sgt('18T15:00'));
    assert.deepEqual([old.stale, old.left.came], [true, '']);
    // 10 GB come while only the kiosk app is closed for 12 hours
    const closed = told((t) => 400 + 0.3 * (t - sgt('16T00:00')) / DAY + 10 * Math.max(0, Math.min(1, (t - sgt('15T21:00')) / (4 * HOUR))), sgt('16T09:30'), (t) => t < sgt('15T20:00') || t >= sgt('16T08:00'));
    assert.deepEqual([closed.left.came, closed.led], ['10 GB came in the last 24 hours', 'days']);
    // on a PC with office hours a copy of Friday is among the newest 24 hours of readings on Monday, but not among the last 24 hours
    const office = work(9, 17), friday = (t) => 400 + 0.3 * (t - sgt('14T00:00')) / DAY + 20 * Math.max(0, Math.min(1, (t - sgt('11T10:00')) / (2 * HOUR)));
    const monday = told(friday, sgt('14T10:30'), office);
    assert.match(monday.left.came, /^2[01] GB came in the newest 24 hours of readings$/);
    // and a log that began this morning counts with what it brought today, not less
    const today = told((t) => 400 + 0.3 * (t - sgt('16T00:00')) / DAY + Math.max(0, (t - sgt('16T09:00')) / HOUR), sgt('16T16:30'), office);
    assert.ok(today.disk.newestGb >= 7 && today.led === 'rise', JSON.stringify([today.disk.newestGb, today.led]));
    // the same on a Monday, with 1 GB on every day before it, and when 20 GB were freed on Friday afternoon
    const log = (t) => 400 + (t - sgt('14T00:00')) / DAY + 4 * Math.max(0, (t - sgt('14T09:00')) / HOUR), since = told(log, sgt('14T11:50'), office);
    assert.ok(since.disk.newestGb >= 7, String(since.disk.newestGb));
    const freed = told((t) => log(t) + (t < sgt('11T15:00') ? 20 : 0), sgt('14T11:50'), office);
    assert.deepEqual([freed.left.kind, freed.disk.lately.gb >= 7], ['now', true], JSON.stringify(freed.disk.lately));
});

test('a copy that is over does not lead again one day later, when it lies on the border of the two days', () => {
    // 476 GB with 100 GB free, 0.3 GB a day, the PC is always on. The copy starts on Friday at 10:00
    const bad = [];
    let asked = 0;
    for (const [gb, hours] of [[30, 0.5], [30, 1], [30, 3], [40, 4], [30, 6], [60, 2]]) {
        const used = (t) => 376 + 0.3 * (t - sgt('11T10:00')) / DAY + gb * Math.max(0, Math.min(1, (t - sgt('11T10:00')) / (hours * HOUR)));
        for (const now of at(sgt('11T10:00') + (hours + 4) * HOUR, sgt('13T00:00'), HOUR / 2)) {
            const disk = atNow(diskOutlook(hourly(used, () => true, now), 476, now), now);
            asked++;
            if (risen(disk).left.kind !== 'days') bad.push(`${gb} GB in ${hours} h, ${new Date(now + 8 * HOUR).toISOString().slice(8, 16)}: ${risen(disk).left.text}`);
        }
    }
    assert.deepEqual([asked > 300, bad.length, bad.slice(0, 3)], [true, 0, []]);
});

test('an old speed never hides a date that is over, and its date does not lie in the past', () => {
    const stop = sgt('11T17:30'), log = (t) => 390 + 4 * (t - stop) / DAY + 6 * Math.max(0, (t - (stop - 5 * HOUR)) / HOUR);
    const points = hourly(log, () => true, stop), said = (hours, total) => left(points, total, stop + hours * HOUR);
    assert.deepEqual([said(14, 500).kind, said(14, 500).text], ['before', said(40, 500).text], 'not counted down');
    for (const hours of [3, 14, 40]) assert.ok(Date.parse(said(hours, 500).at) > stop + hours * HOUR, `${hours} hours later`);
    assert.ok(['due', 'over'].includes(said(50, 424).kind), said(50, 424).kind);
    // a full disk that a log still fills: the date is now, not an hour ago
    const now = stop + 50 * MINUTE;
    assert.ok(Date.parse(left(points, 421, now).firstAt) >= now);
    // with more space the same day moves on by what that space takes, also from an old answer
    const old = atNow(diskOutlook(points, 500, stop), stop + 14 * HOUR), more = leftWith(old, 48, stop + 14 * HOUR);
    assert.ok(Math.abs(Date.parse(more.at) - Date.parse(old.left.at) - 48 / old.left.gbPerDay * DAY) < 2 * MINUTE);
    assert.equal(leftWith(old, 0, stop + 14 * HOUR).text, old.left.text);
});

test('a clock that was set back adds no time, and an archive gives no date before the newest reading', () => {
    const stop = sgt('11T17:30'), log = (t) => 390 + 4 * (t - stop) / DAY + 6 * Math.max(0, (t - (stop - 5 * HOUR)) / HOUR);
    const kept = diskOutlook(hourly(log, () => true, stop), 500, stop), now = atNow(kept, stop), back = atNow(kept, stop - 5 * HOUR);
    assert.equal(back.left.text, atNow(kept, Date.parse(kept.measuredAt)).left.text);
    const full = leftWith(now, -400, stop);
    assert.deepEqual([full.text, Date.parse(full.at) >= stop], ['about 1 hour', true]);
    assert.ok(Date.parse(leftWith(back, -400, stop - 5 * HOUR).at) >= Date.parse(kept.measuredAt));
});

test('the speed from before the break is the same until it is known whether the log goes on', () => {
    const stop = sgt('10T18:00'), start = sgt('11T08:00'), on = (t) => t < stop || t >= start;
    const log = (t) => 390 + 6 * Math.max(0, (Math.min(t, stop) - (stop - 5 * HOUR)) / HOUR);
    const said = [2, 16, 30, 44, 58, 66, 80].map((m) => left(hourly(log, on, start + m * MINUTE), 500, start + m * MINUTE));
    assert.deepEqual([...new Set(said.map((l) => `${l.kind} ${l.text} ${l.gbPerDay}`))], [`before ${said[0].text} ${said[0].gbPerDay}`]);
});

// 250 GB at 79 %, 1.6 GB a day, 5 GB that stay, and 43 hours later a file of 6 GB for one day
const stepAt = sgt('10T09:00');
const stepAndFile = (t) => 197.5 + 1.6 * (t - stepAt) / DAY + (t >= stepAt ? 5 : 0) + (t >= stepAt + 43 * HOUR && t < stepAt + 67 * HOUR ? 6 : 0);

test('a big file that was there for a day is never growth, at whatever hour the page is asked', () => {
    const points = hourly(stepAndFile, () => true, stepAt + 200 * HOUR), days = [];
    for (let h = 92; h < 200; h++) { const now = stepAt + h * HOUR; days.push(atNow(diskOutlook(points.filter((p) => p.t < now), 250, now), now).days); }
    assert.ok(Math.min(...days) >= 20 && Math.max(...days) <= 27, days.join(','));
});

test('an incident of a rise closes only when no hour of the last day would open it again', () => {
    const said = at(stepAt + 2 * HOUR, stepAt + 200 * HOUR, 2 * HOUR).map((now) => alarm(hourly(stepAndFile, () => true, now), 250, now));
    const closed = said.indexOf('closes');
    assert.ok(said[0] === 'opens' && closed > 0 && !said.slice(closed).includes('opens'), said.join(','));
    // the days wobble by 1 GB, so at some hours the forecast leaves the jump of 9 GB out and at others it counts it
    const start = sgt('01T00:00'), wobble = (t) => 389.5 + 1.7 * (t - start) / DAY + (t >= start + 18 * DAY ? 9 : 0) + Math.sin((2 * Math.PI * (t - start)) / (53 * HOUR));
    const all = Array.from({ length: 27 * 24 }, (_, h) => ({ t: start + h * HOUR, v: Math.round(wobble(start + h * HOUR) * 10) / 10 }));
    const words = at(start + 18 * DAY + 3 * HOUR, start + 27 * DAY, 3 * HOUR).map((now) => alarm(all.filter((p) => p.t < now), 475, now - MINUTE));
    assert.ok(words.includes('opens') && words.includes('stays'), words.join(','));
    words.forEach((word, i) => assert.ok(word !== 'closes' || !words.slice(i, i + 9).includes('opens'), `closed at ${i}: ${words.join(',')}`));
});

test('when the open incidents cannot be read, the last answer about them counts', async (t) => {
    const now = sgt('11T17:30'), used = (at) => 440 + 0.3 * (at - now) / DAY + 8 * Math.max(-1, Math.min(0, (at - now) / DAY));
    const engine = require('../../backend/features/aiops/engine'), was = engine.store.listOpen;
    t.after(() => { engine.store.listOpen = was; });
    const list = (...open) => async () => open.map((fingerprint) => ({ fingerprint })), down = async () => { throw new Error('down'); };
    const current = predictor({ clock: () => now, load: async () => ({ points: hourly(used, () => true, now), totalGb: 500 }) });
    engine.store.listOpen = down;
    assert.equal((await current()).left.kind, 'days', 'none is known yet');
    engine.store.listOpen = list(RISE);
    assert.equal((await current()).left.kind, 'rise');
    engine.store.listOpen = down;
    assert.equal((await current()).left.kind, 'rise', 'the read failed');
    let late;
    engine.store.listOpen = () => new Promise((resolve) => { late = resolve; });
    assert.equal((await current()).left.kind, 'rise', 'the read takes too long');
    late([]);
    await new Promise((resolve) => { setImmediate(resolve); });
    engine.store.listOpen = list('spike:high:cpu');
    assert.equal((await current()).left.kind, 'days');
});
// <Jun Kai end>
