// Owner: Role 3, Jun Kai.
// Unit tests for a rise of the disk (diskRise in backend/features/aiops/detectors.js). It is an incident only while it could
// fill the disk soon, the Forecasts card of the Maintenance page never says otherwise beside it, and an incident of a
// healthy rise, also one from before this rule, closes with a true sentence. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const detectors = require('../../backend/features/aiops/detectors');
const playbooks = require('../../backend/features/aiops/playbooks');
const { memoryStore, createEngine } = require('../../backend/features/aiops/incidents');
const { diskOutlook, atNow, risen } = require('../../backend/features/maintenance/predict');
const trend = require('../../backend/features/hardware/diskTrend');
const { incidentRoutes, incidentPage } = require('./helpers/incidentPage');

const HOUR = 3600000, DAY = 24 * HOUR, NOW = Date.parse('2026-12-17T04:00:00Z'); // 12 pm in Singapore
const LEVELS = [1, 2, 3, 4, 5];
const routes = incidentRoutes();
const page = incidentPage(NOW);
const words = (html) => html.split('<').map((piece) => piece.slice(piece.indexOf('>') + 1)).join(' ').replace(/&quot;/g, '"').replace(/ +/g, ' ').replace(/ ([.,])/g, '$1').trim();

// A disk of 250 GB. used(h): % used h hours before now; days: since when there are readings; on(h): the PC is on
function disk(used, { days = 30, on = () => true, total = 250, old = 0 } = {}) {
    const points = [];
    for (let h = days * 24; h >= 0; h--) if (on(h)) points.push({ t: NOW - (h + old) * HOUR, v: Math.round(used(h) * total / 10) / 10 });
    const series = points.filter((p) => p.t > NOW - 7 * DAY).map((p) => ({ t: p.t, v: Math.round(p.v / total * 1000) / 10 }));
    return { series, disk: { points, totalGb: total, percent: series.length ? series[series.length - 1].v : null, readAt: points[points.length - 1].t } };
}
const look = (world, sensitivity = 3) => detectors.detectDrift({ ...world, metric: 'disk', now: NOW, sensitivity });
const alarms = (world) => LEVELS.filter((s) => (look(world, s) || {}).detector === 'drift');
// what the Forecasts card says beside an open incident of the rise, or without one
const answer = (world, open = true) => (open ? risen : (d) => d)(atNow(diskOutlook(world.disk.points, world.disk.totalGb, NOW), NOW));
const card = (world, open = true) => { page.set({ given: answer(world, open), open }); return words(page.run('mtlDisk(given, open)')); };

test('a disk that fills up in months opens no incident at any level, and the card says why', () => {
    for (const gbPerDay of [0.1, 0.25, 0.5]) {
        const slow = disk((h) => 78 - (gbPerDay / 2.5) * (h / 24));
        assert.deepEqual(alarms(slow), [], `${gbPerDay} GB a day`);
        assert.match(card(slow, false), /^55(\.\d)? GB free on the disk Not expected to fill within 14 days\./);
    }
    assert.deepEqual(alarms(disk((h) => 90 - 0.2 * (h / 24))), [], 'also near 90 %');
    // a reading from a time still to come (the clock was ahead) counts for nothing
    const ahead = disk((h) => 78 - 0.2 * (h / 24));
    ahead.disk.points.push({ t: NOW + 5 * HOUR, v: 245 });
    assert.deepEqual(alarms(ahead), []);
    // readings of the percent alone, as an older caller gives them
    assert.equal(look({ series: disk((h) => 78 - 0.2 * (h / 24)).series }), null);
});

test('an open rise gets no new words when there is no average, no answer or no new reading', () => {
    const world = disk((h) => 80 + 0.5 * Math.max(0, 10 - h)), two = world.series.slice(-2);
    // no averages beside a disk that fills up, two days without a reading, and a kiosk that has two readings
    for (const [what, given, now] of [['no averages', { ...world, series: [] }, NOW], ['old', { ...world, series: two }, NOW + 2 * DAY], ['learning', { series: two, disk: { ...world.disk, points: [70, 70].map((v, i) => ({ t: NOW - (1 - i) * HOUR, v })) } }, NOW]]) {
        const { held, says } = detectors.detectDrift({ ...given, metric: 'disk', now, sensitivity: 3 });
        assert.deepEqual([what, held, says && says['drift:rising:disk']], [what, ['drift:rising:disk'], undefined]);
    }
    assert.match(detectors.detectDrift({ ...world, series: two, metric: 'disk', now: NOW, sensitivity: 3 }).says['drift:rising:disk'].title, /^Disk may be full in about \d+ hours$/);
});

test('beside an open incident the card gives its days and the speed of now, and never says that the incident is no part of them', () => {
    const tone = (world, open) => { page.set({ given: answer(world, open), open }); return /data-s="(\w+)"/.exec(page.run('mtlDisk(given, open)'))[1]; };
    const flat = disk((h) => (h < 60 ? 82 : 78)), far = disk((h) => 80 - 0.2 * (h / 24)), last = 'An incident about the rise of disk use is open.';
    for (const [world, plain, open] of [[flat, 'The disk is not growing, apart from one jump.', 'Apart from the rise in the open incident, the disk is not growing.'], [far, 'Not expected to fill within 14 days.', 'The disk may be full in about 100 days.']]) {
        assert.ok(card(world, false).includes(plain) && !card(world, false).includes(last) && !card(world, false).includes('newest 24 hours'), card(world, false));
        // at 0.5 GB in 24 hours the speed says nothing, so only that the incident is open
        assert.ok(card(world).includes(open) && card(world).includes(last) === (world === far) && !card(world).includes(plain) && !card(world).includes('At that speed'), card(world));
        assert.deepEqual([tone(world, false), tone(world, true)], ['ok', 'warn']);
    }
    // the days of the forecast are the rise itself: the incident and the card give the same ones, and the card nothing sooner
    const steady = disk((h) => 77 - 0.9 * (h / 24));
    assert.match(look(steady, 5).explanation, / The disk forecast said then that the disk may be full in about 25 days\.$/);
    assert.match(card(steady), /The disk may be full in about 25 days\. /);
    assert.doesNotMatch(card(steady), /Apart from|sooner|At that speed|Not expected/);
    // the speed is only named while it is sooner than the forecast
    assert.doesNotMatch(card(disk((h) => 90 - 2 * (h / 24))), /At that speed|still open/);
    // and not when both are far away: 1 GB came in 24 hours with 50 GB free
    const slow = disk((h) => 80 - 0.1 * h / 24 - 0.3 * Math.min(h, 24) / 24);
    assert.match(card(slow), /The disk may be full in about \d{3} days\./);
    assert.doesNotMatch(card(slow), /At that speed/);
    const weekly = disk((h) => 80 - 2 * ((h + 24) % 168) / 24);
    assert.match(card(weekly), /The disk may be full in about \d+ days\. \d+\.\d GB came in the newest 24 hours of readings, and this is that speed\. By whole days it is about \d+ days \(not before \d+ days\)\./);
    // the page finds the open incident itself
    page.set({ given: atNow(diskOutlook(far.disk.points, far.disk.totalGb), NOW) });
    const found = (rows) => { page.set({ rows }); return page.run('incidentsList = rows; mtlDisk(given)').includes('may be full in'); };
    const row = { fingerprint: 'drift:rising:disk', status: 'open' };
    assert.deepEqual([[row], [{ ...row, status: 'acknowledged' }], [{ ...row, status: 'resolved' }], [{ ...row, fingerprint: 'drift:rising:memory' }], []].map(found), [true, true, false, false, false]);
});

test('memory is left as it was', () => {
    const series = Array.from({ length: 144 }, (_, i) => ({ t: NOW - (143 - i) * 600000, v: 82 + i / 72 }));
    const found = detectors.detectDrift({ series, metric: 'memory', now: NOW, sensitivity: 3, disk: disk(() => 50).disk });
    assert.equal(found.fingerprint, 'drift:rising:memory');
    assert.doesNotMatch(found.explanation, /disk/i);
});

test('a log that runs away is found before there is a forecast', () => {
    const log = (perHour, since) => (h) => 76 + perHour * Math.max(0, since - h);
    const first = disk(log(0.5, 10), { days: 2 });
    assert.deepEqual(alarms(first), LEVELS);
    assert.match(look(first).explanation, / At the speed of the newest 24 hours of these readings the disk would be full in about 4 days\.$/);
    assert.match(card(first), /The disk forecast needs 4 more days of readings/);
    // at level 1 it is an alarm within 3 days: only the newest 3 hours are as fast as that
    assert.match(look(first, 1).explanation, / At the speed of the newest 3 hours of these readings the disk would be full in about 2 days\.$/);
    assert.deepEqual(alarms(disk(log(0.1, 40), { days: 3 })), [3, 4, 5], '2.4 % a day and 20 % free: 8 days');
    // a few hours of readings: their own speed
    assert.match(look(disk((h) => 86 - 0.5 * h, { days: 13 / 24 })).explanation, / At the speed of the newest 13 hours of these readings the disk would be full in about 28 hours\.$/);
    assert.deepEqual(alarms(disk((h) => 80 - 0.2 * (h / 24), { days: 4 })), [], 'a slow one is none');
    // a jump that is over, and since then a little is freed again: nothing fills the disk
    const done = disk((h) => (h > 40 ? 76 - h / 1000 : 86 + (h - 40) / 1000), { days: 4 });
    done.series.forEach((p, i) => { p.v = 80 + i / 10; }); // the averages still rise
    assert.deepEqual(alarms(done), []);
});

test('with a forecast, a rise that it does not count yet is found by the speed of the newest 24 hours, and the card says the same', () => {
    const run = disk((h) => 78 + 0.2 * Math.max(0, 20 - h));
    assert.deepEqual(alarms(run), [2, 3, 4, 5]);
    assert.match(look(run).explanation, / At the speed of the newest 24 hours of these readings the disk would be full in about 5 days\. The disk forecast goes by whole days, so it can still give a later date\.$/);
    assert.match(card(run), /The disk may be full in about 5 days\. 10\.0 GB came in the newest 24 hours of readings, and this is that speed\. By whole days it is not growing\./);
    assert.match(card(run, false), /The disk is not growing, apart from one jump\./);
    // so fast that the card says "right now"
    const now = disk((h) => 78 + 2 * Math.max(0, 6 - h));
    assert.deepEqual(alarms(now), LEVELS);
    assert.match(look(now, 1).explanation, / At the speed of the newest 3 hours of these readings the disk would be full in about 4 hours\.$/);
    assert.match(card(now), /The disk is filling up right now\. 15\.0 GB came in the newest 3 hours of readings\. At that speed the disk is full in about 4 hours\./);
    // a day later the days show it, and then the forecast is what counts
    const known = disk((h) => 60 + 2.5 * Math.max(0, 10 - h / 24));
    assert.match(look(known).explanation, / The disk forecast said then that the disk may be full in about 6 days\.$/);
    assert.match(card(known), /The disk may be full in about 6 days\./);
    assert.deepEqual(alarms(known), [2, 3, 4, 5], '6 days are not within the 3 days of level 1');
});

test('an install that is over needs nobody a day later, and neither does a disk that moved', () => {
    const slow = (h) => 0.2 * (h / 24);
    const install = (since) => disk((h) => (h < since ? 82 : 78) - slow(h));
    assert.deepEqual([4, 20, 26, 60].map((since) => alarms(install(since)).includes(3)), [true, true, false, false]);
    // once it is over the usual growth counts, with the install named beside it
    assert.match(card(install(20)), /^45\.0 GB free on the disk The disk may be full in about 90 days\. .* About 10 GB came at once on Wed 16 Dec\./);
    assert.match(look(install(20)).explanation, / The newest 3 hours of these readings brought little more\. The disk forecast said then that the disk may be full in about 90 days\.$/);
    // the same files on a disk of half the size: the percent jumps, the GB do not
    const moved = disk((h) => 80 - slow(h));
    moved.series.forEach((p, i) => { if (i < 100) p.v /= 2; });
    assert.deepEqual(alarms(moved), []);
    assert.equal(look({ series: moved.series.map((p, i) => ({ ...p, v: i < 160 ? p.v / 2 : p.v })) }).detector, 'drift', 'the same percent with nothing else to go by');
});

// what the detection finds at the moment of a world, for the engine of the incidents
const off = Object.fromEntries(detectors.DETECTOR_KEYS.map((key) => [key, { enabled: false }]));
const detect = (world, sensitivity = 3) => detectors.runAll({ now: NOW, disk: world.disk, driftSeries: { memory: [], disk: world.series } }, { detectors: { ...off, drift: { enabled: true, sensitivity } } });

const told = (world, sensitivity) => { const { anomalies, still, held, calm } = detect(world, sensitivity); return [anomalies.map((a) => a.fingerprint), still, held, calm]; };
// STAYS: an open one stays and counts as seen, none opens. HELD: nobody looked, so an open one is left as it is
const RISE = 'drift:rising:disk', OPENS = [[RISE], [], [], []], STAYS = [[], [RISE], [], []], HELD = [[], [], [RISE], []], CLOSES = [[], [], [], [RISE]];

// a rise of 6 % within 10 hours that ended since hours ago, up to to %
const ended = (since, to = 84) => disk((h) => to - 6 * Math.max(0, Math.min(1, (h - since) / 10)));

test('the PC is off for a weekend: what goes on is found on Monday, and an open incident waits until it is known', () => {
    // on from 8 am to 6 pm on weekdays. NOW is a Thursday noon, so this Monday 8 am is 76 hours before it
    const office = (h) => { const at = new Date(NOW - h * HOUR + 8 * HOUR); return at.getUTCDay() % 6 > 0 && at.getUTCHours() >= 8 && at.getUTCHours() < 18; };
    // hours of work since the log started, up to h hours before NOW
    const since = (start) => { const sum = {}; for (let h = start, n = 0; h >= 0; h--) sum[h] = office(h) ? ++n : n; return (h) => (h > start ? 0 : sum[h]); };
    const at = (start, ago) => { const w = disk((h) => 76 + 0.8 * since(start)(h), { on: (h) => office(h) && h >= ago }); return { series: w.series, disk: w.disk }; };
    const look2 = (start, ago) => { const world = at(start, ago), was = NOW - ago * HOUR; const r = detectors.runAll({ now: was, disk: world.disk, driftSeries: { memory: [], disk: world.series } }, { detectors: { ...Object.fromEntries(detectors.DETECTOR_KEYS.map((key) => [key, { enabled: false }])), drift: { enabled: true, sensitivity: 3 } } }); return [r.anomalies.map((a) => a.fingerprint), r.still, r.held, r.calm]; };
    // a log from Friday 9 am: open on Friday, still open on Monday at 8 am, and found again as soon as an hour of Monday shows
    // that it goes on
    assert.deepEqual([139, 76, 75, 74, 73].map((ago) => look2(147, ago)), [OPENS, STAYS, OPENS, OPENS, OPENS]);
    // a log from Monday 9 am is found the same day
    assert.deepEqual(look2(75, 71), OPENS);
});

test('an incident only closes as not soon when nothing says that the disk fills up', () => {
    const log = (perHour, start) => (h) => perHour * Math.max(0, start - h);
    // space is freed while the log goes on: 5 % came off 8 hours ago, and 0.24 % an hour still come
    assert.deepEqual(told(disk((h) => 76 + log(0.24, 30)(h) + (h > 8 ? 0 : -5))), STAYS);
    assert.deepEqual(told(disk((h) => 78 + log(0.24, 30)(h) + (h > 2 ? 0 : -5.5))), STAYS, 'right after it nobody knows');
    // 0.8 % in the 8 hours since a clean up is 2.4 % a day
    assert.deepEqual(told(disk((h) => (h > 40 ? 72 : 80) + log(0.1, 20)(h) + (h > 8 ? 0 : -1.2))), STAYS);
    // flat for 50 hours: over, also on a disk that is 92 % full, which the alarm of a full disk tells. A full disk is never "not soon"
    assert.deepEqual([84, 92, 99.5].map((to) => told(ended(50, to))), [CLOSES, CLOSES, STAYS]);
    // the speed looks 24 hours back and has to be slow for a day: 26 and 40 hours after the end nobody knows yet
    assert.deepEqual([26, 40, 50].map((since) => told(ended(since))), [STAYS, STAYS, CLOSES]);
    // 14 days are an alarm at this level, 17 are none, and in between nothing opens and nothing closes
    const steady = (perDay) => told(disk((h) => 80 - perDay * Math.min(h, 60) / 24));
    assert.deepEqual([1.6, 1.3, 0.9].map(steady), [OPENS, STAYS, CLOSES]);
    // it grew for weeks and nothing came today: the forecast still says 16 days
    const weeks = disk((h) => 80 - 1.3 * Math.max(0, h - 24) / 24);
    assert.equal(atNow(diskOutlook(weeks.disk.points, 250), NOW).days, 16);
    assert.deepEqual(told(weeks), STAYS);
    // 24 GB a day for 8 hours with 92 GB free: just not an alarm at level 1 at this moment, and a little later it can be one
    assert.deepEqual([told(disk((h) => 80 + 0.2 * Math.max(0, 8 - h), { total: 500 }), 1)[3], told(disk(() => 80, { total: 500 }), 1)[3]], [[], [RISE]]);
    // nothing in the newest 24 hours but a start of something fast in the last three
    assert.deepEqual(told(disk((h) => 84 - (h > 40 ? 6 : 0) + log(0.24, 3)(h) - h / 1000)), STAYS);
    // 1 % a day for weeks and nearly nothing for two days: only the forecast still says that it is close
    assert.deepEqual(told(disk((h) => 84 - (h > 48 ? 0.6 + (h - 48) / 24 : 0.3 * h / 24))), STAYS);
    // 60 hours after the end 0.5 % came since a small clean up 12 hours ago: 1 % a day, although less is used than a day before
    assert.deepEqual(told(disk((h) => 90 - 6 * Math.max(0, Math.min(1, (h - 62) / 10)) - (h <= 12 ? 1.5 - 0.04 * (12 - h) : 0))), STAYS);
    // level 1 asks for 3 days. 2.2 % came within 2 hours, 5 hours ago: slow over 24 hours, but too fast in those hours to be over
    const burst = (gain) => told(disk((h) => 86 - 6 * Math.max(0, Math.min(1, (h - 60) / 10)) - gain * Math.max(0, Math.min(1, (h - 5) / 2))), 1);
    assert.deepEqual([burst(2.2), burst(0)], [STAYS, CLOSES]);
    // the PC was off for a day and wrote 0.6 % for an hour right after the start: the first hours after a start say nothing about the speed
    assert.deepEqual(told(disk((h) => 84 - 6 * Math.max(0, Math.min(1, (h - 60) / 10)) + (h === 18 ? 0.6 : 0), { on: (h) => h < 20 || h > 50 })), CLOSES);
    // the percent jumped 20 hours ago because the disk got smaller, the GB did not: the GB count, for the closing too
    const smaller = disk((h) => 80 - 0.1 * (h / 24));
    smaller.series.forEach((p, i) => { if (i < 148) p.v /= 1.2; });
    assert.deepEqual(told(smaller), CLOSES);
});

// The average of the running hour as it is minute minutes into it, from what is on the disk (%) at each minute before now
function running(used, minute, total = 250) {
    const world = disk((h) => used(h * 60 + minute - 30)), last = world.disk.points[world.disk.points.length - 1], mean = (from, to) => { let sum = 0; for (let m = from; m < to; m++) sum += used(m); return sum / (to - from); };
    world.disk.points = world.disk.points.map((p, i, all) => { const h = all.length - 1 - i; return { t: p.t, v: Math.round((h ? mean((h - 1) * 60 + minute, h * 60 + minute) : mean(0, minute)) * total / 10) / 10 }; });
    world.series = world.disk.points.filter((p) => p.t > NOW - 7 * DAY).map((p) => ({ t: p.t, v: Math.round(p.v / total * 1000) / 10 }));
    assert.equal(last.t, NOW);
    return world;
}

test('what happens inside an hour each night is no growth, and the days in the text come from what really grew', () => {
    // 6 % more by day, deleted at 12:30 each night (NOW is the full hour before it), and it grows by perDay
    const nightly = (minute, perDay) => running((ago) => { const at = ((minute - ago) % 1440 + 1440) % 1440; return 78 - perDay * ago / 1440 + (at < 30 ? 6 : at < 780 ? 0 : 6 * Math.min(1, (at - 780) / 600)); }, minute);
    for (const minute of [5, 29, 45, 60]) assert.deepEqual(alarms(nightly(minute, 0)), [], minute + ' minutes into the hour');
    const { gb } = trend.newestOf(nightly(29, 0).disk.points);
    assert.ok(Math.abs(gb) < 0.2, gb + ' GB in 24 hours');
    // a backup of 6 % that is there from 10 past to 50 past
    const backup = (minute) => running((ago) => { const at = ((minute - ago) % 1440 + 1440) % 1440; return 70 + (at >= 10 && at < 50 ? 6 : 0) + (ago > 6000 ? -1 : 0); }, minute);
    for (const minute of [20, 45, 60]) assert.ok(!alarms(backup(minute)).some((s) => / newest 24 hours /.test(look(backup(minute), s).explanation)), minute + ' minutes into the hour');
    // 1 % a day is 16 days, too slow for this level. 0.4 % more in the hour that still runs does not open it, a whole hour does
    const file = (from) => told(disk((h) => 84 - h / 24 + (h <= from ? 0.4 : 0)));
    assert.deepEqual([file(-1), file(0), file(1)], [STAYS, STAYS, OPENS]);
    // with a real 1.2 % a day on top the text gives the days of the 1.2 %: 16 % free at 84 %, so 13 days
    const grows = look(nightly(29, 1.2), 3);
    assert.match(grows.explanation, / full in about 1[34] days\./);
});

test('a disk that wobbles around the limit of its level is one incident, not one after the other', async () => {
    // 0.6 % a day (1.5 GB), 16 to 10 % free, and a file of 0.8 GB that comes and goes every 5 to 13 hours
    const start = NOW - 9 * DAY, wave = (t) => (Math.sin((t - start) / HOUR / 1.7) + Math.sin((t - start) / HOUR / 2.9) > 0 ? 0.32 : 0), level = (t) => 84 + 0.6 * (t - start) / DAY + wave(t);
    const points = Array.from({ length: 39 * 24 }, (_, i) => ({ t: start - 30 * DAY + i * HOUR, v: Math.round(level(start - 30 * DAY + i * HOUR) * 25) / 10 }));
    let at = start, opened = 0, soon = 0;
    const store = memoryStore(), engine = createEngine({ store, now: () => new Date(at), settings: () => ({ enabled: true, clearAfterMinutes: 10, cooldownMinutes: 30, detectors: {} }), load: async () => ({}), detect: () => {
        const known = points.filter((p) => p.t <= at && p.t > at - 30 * DAY), found = detectors.runAll({ now: at, disk: { points: known, totalGb: 250, percent: null, readAt: at }, driftSeries: { memory: [], disk: known.filter((p) => p.t > at - 7 * DAY).map((p) => ({ t: p.t, v: p.v / 2.5 })) } }, { detectors: { ...off, drift: { enabled: true, sensitivity: 3 } } });
        soon += found.anomalies.length;
        return found;
    } });
    for (; at < NOW; at += HOUR) opened += (await engine.tick()).opened;
    assert.ok(soon > 10 && soon < 200, soon + ' of 216 checks are an alarm');
    assert.equal(opened, 1);
});

test('an open incident stays while the disk would be full soon, also when the running sum falls under its limit', () => {
    // files come and go for days, so the usual swing is wide. Then 3 % came in a day with 17 % free: too little for the sum, but full in about 6 days
    const swing = (gain) => disk((h) => (h > 112 ? 80 + (Math.floor(h / 12) % 2 ? 4 : -4) : 80 + Math.max(0, gain * (24 - h) / 24)));
    assert.deepEqual([told(swing(3)), look(swing(0))], [STAYS, null]);
    assert.equal(detectors.detectDrift({ series: swing(3).series, metric: 'memory', now: NOW, sensitivity: 3 }), null);
});

test('while the newest reading is too old nothing is known, so an open incident stays open', () => {
    const run = (h) => 78 + 0.2 * Math.max(0, 20 - h);
    assert.deepEqual(told(disk(run, { old: 27 })), HELD);
    assert.deepEqual([27, 25].map((old) => detect(disk(run, { old })).states.drift), ['no-data', 'ok']);
    assert.deepEqual(told(disk(run, { old: 25 })), OPENS);
    // the same after more than a week, until there is no reading left at all
    assert.deepEqual(told(disk(run, { old: 8 * 24 })), HELD);
    const none = detect({ series: [], disk: { points: [], totalGb: null } });
    assert.deepEqual([none.anomalies, none.still, none.held, none.calm, none.states.drift], [[], [], [], [], 'no-data']);
});

test('after 10 days with the PC off an open incident waits for what the first hours show, and closes with its reason', () => {
    // 6 GB a day for the 4 days before the break, up to 400 of 476 GB. After it: over, or going on
    const back = (hours, gbPerDay) => disk((h) => { const off = hours + 240; return (h > off ? 400 - 6 * Math.min(4, (h - off) / 24) : 400 + gbPerDay * (hours - h) / 24) / 4.76; }, { total: 476, on: (h) => h <= hours || h > hours + 240 });
    assert.deepEqual([0, 1, 2].map((hours) => told(back(hours, 0))), [HELD, HELD, HELD], 'less than 3 hours show nothing yet');
    assert.deepEqual(told(back(5, 0)), CLOSES);
    assert.deepEqual([told(back(5, 12)), told(back(13, 12)), told(back(13, 6))], [HELD, STAYS, STAYS], 'it goes on, and the few new averages do not show a rise yet');
    // until then it is told by the time of the pages, and it says why
    for (const [world, soon] of [[back(1, 0), false], [back(5, 12), false], [back(13, 12), true]]) {
        const { title, explanation, evidence } = detect(world).says[RISE], { left } = answer(world);
        assert.match(explanation, /^The averages since the break in the readings are too few to show whether the rise goes on\. The newest one is \d\d(\.\d)? %\. /);
        assert.ok(explanation.includes(left.text), `${explanation} | ${left.text}`);
        assert.equal(title, soon ? `Disk may be full in ${left.text}` : 'Disk use went up before a break in the readings');
        assert.equal(evidence, undefined);
    }
    // the first hours of a new PC come after no break, and there is no forecast yet
    const first = detect(disk((h) => 84 - h, { days: 10 / 24 }));
    assert.deepEqual([first.held, first.says[RISE]], [[RISE], undefined]);
});

test('a disk that is cleaned every week is no alarm on its way up to the next clean up', () => {
    // 5 GB a day and 35 GB freed every 7 days: between 380 and 415 of 476 GB, so the speed of one day alone says 12 days
    const weekly = (h) => 380 + 5 * ((34.9 - h / 24 + 700) % 7), of = (gb, more) => disk((h) => gb(h) / 4.76, { total: 476, days: 30, ...more });
    const top = of(weekly);
    assert.ok(top.disk.points[top.disk.points.length - 1].v > 410 && diskOutlook(top.disk.points, 476).cleanUps === 4);
    assert.deepEqual(told(top), CLOSES, 'and one that is open closes with its reason');
    // 8 GB a day on a smaller disk: the last hours before a clean up are well over the middle of that day
    assert.equal(detect(disk((h) => (150 + 8 * ((34.9 - h / 24 + 700) % 7)) / 2.5)).anomalies.length, 0);
    // after two clean ups nobody knows that it is a habit
    assert.equal(detect(of(weekly, { days: 15 })).anomalies.length, 1);
    // no clean up came this time: fuller than ever before
    assert.equal(detect(of((h) => weekly(h) + (h < 48 ? 5 * (48 - h) / 24 : 0) + 5)).anomalies.length, 1);
    // and what fills it within days is found at any height
    assert.equal(detect(of((h) => weekly(h + 96) + 8 * Math.max(0, 5 - h))).anomalies.length, 1);
});

test('an incident of a healthy rise, also one that an older version opened, closes with a true sentence', async () => {
    const healthy = disk((h) => 78 - 0.2 * (h / 24)), fast = disk((h) => 78 + 0.2 * Math.max(0, 20 - h));
    // as it was saved before this rule
    const saved = {
        fingerprint: 'drift:rising:disk', detector: 'drift', kind: 'rising', subject: 'disk', severity: 'warn', title: 'Disk creeping up: 78 %, about 0.01 % per hour for 110 hours',
        explanation: 'Disk has risen about 0.01 % per hour for 110 hours, from about 77 % to 78 %.', evidence: { metric: 'disk', value: 78, shape: 'climb', hours: 110, slopePerHour: 0.01 }
    };
    assert.equal(detect(fast).anomalies[0].fingerprint, saved.fingerprint);
    async function closed(world) {
        let at = NOW;
        const store = memoryStore();
        const id = await store.insert({ ...saved, status: 'open', opened_at: new Date(NOW - DAY).toISOString(), last_seen_at: new Date(NOW - 5 * 60000).toISOString(), occurrences: 1 });
        // one of memory whose alarm is off closes at the same time, and is told as before
        const other = await store.insert({ ...saved, fingerprint: 'drift:rising:memory', subject: 'memory', status: 'open', opened_at: new Date(NOW - DAY).toISOString(), last_seen_at: new Date(NOW - 5 * 60000).toISOString(), occurrences: 1 });
        const engine = createEngine({ store, now: () => new Date(at), settings: () => ({ enabled: true, clearAfterMinutes: 10, cooldownMinutes: 30, detectors: {} }), load: async () => ({}), detect: () => detect(world) });
        for (let minute = 0; minute <= 12; minute += 4) { at = NOW + minute * 60000; await engine.tick(); }
        assert.deepEqual((await store.events(other)).at(-1).detail, { auto: true });
        return { row: await store.get(id), events: await store.events(id), store, id };
    }
    assert.equal((await closed(fast)).row.status, 'open', 'one that may fill the disk stays');
    const { row, events, store, id } = await closed(healthy);
    assert.deepEqual([row.status, row.resolved_by, events.at(-1).detail], ['resolved', 'auto', { auto: true, reason: 'not-soon' }]);
    const clock = Date.now;
    Date.now = () => NOW + HOUR;
    let said;
    try { said = incidentPage(NOW + HOUR).show((await routes.list(store)).find((i) => i.id === id), await routes.card(store, id)); } finally { Date.now = clock; }
    assert.deepEqual([said.kind, said.title], ['itself', 'Closed by itself after 24 h']);
    assert.match(said.sentence, /^At the speed of the newest readings the disk would not be full soon enough for this alarm, so the incident closed by itself at 12:0\d pm\.$/);
    assert.match(said.file, /12:0\d pm At the speed of the newest readings the disk would not be full soon enough for this alarm, so the incident closed/);
    assert.doesNotMatch(Object.values(said).join('\n'), /not recorded|ended the fault|the fault is gone/);
});

test('an incident that stays without an alarm counts as seen: the page says so, and it takes 10 quiet minutes to close it', async () => {
    const stays = ended(30), over = ended(50);
    assert.deepEqual([told(stays), told(over)], [STAYS, CLOSES]);
    let at = NOW, world = ended(4);
    const store = memoryStore(), engine = createEngine({ store, now: () => new Date(at), settings: () => ({ enabled: true, intervalSeconds: 60, clearAfterMinutes: 10, cooldownMinutes: 30, detectors: {} }), load: async () => ({}), detect: () => detect(world) });
    await engine.tick();
    const [row] = await store.listOpen();
    assert.equal(row.fingerprint, RISE);
    world = stays;
    for (let minute = 1; minute <= 90; minute++) { at = NOW + minute * 60000; await engine.tick(); }
    const open = await store.get(row.id);
    assert.deepEqual([open.status, open.last_seen_at, engine.lookOf(open)], ['open', new Date(at).toISOString(), 'found']);
    const clock = Date.now, was = routes.engine.lookOf;
    Date.now = () => at;
    routes.engine.lookOf = (it) => engine.lookOf(it);
    try {
        const said = Object.values(incidentPage(at).show((await routes.list(store)).find((i) => i.id === row.id), await routes.card(store, row.id))).join('\n');
        assert.match(said, /Still open/);
        assert.doesNotMatch(said, /has not been checked lately|is not known|did not find/);
    } finally { Date.now = clock; routes.engine.lookOf = was; }
    world = over;
    const closes = [];
    for (let minute = 1; minute <= 12; minute++) { at += 60000; closes.push((await engine.tick()).resolved); }
    assert.deepEqual([closes.indexOf(1), (await store.events(row.id)).at(-1).detail.reason], [9, 'not-soon'], 'the tenth quiet minute');
});

test('after a day without a reading the first new one does not close an incident at once, also when much space was freed', async () => {
    // the disk was read until NOW and then not for 40 hours. The first reading after that is 66 %: far less than before
    const world = (at) => { const back = NOW + 40 * HOUR, points = ended(4).disk.points.concat(at < back ? [] : [{ t: back, v: 165 }]); return { disk: { points, totalGb: 250, percent: null, readAt: points[points.length - 1].t }, series: points.map((p) => ({ t: p.t, v: p.v / 2.5 })) }; };
    let at = NOW;
    const store = memoryStore(), engine = createEngine({ store, now: () => new Date(at), settings: () => ({ enabled: true, intervalSeconds: 60, clearAfterMinutes: 10, cooldownMinutes: 30, detectors: {} }), load: async () => ({}), detect: () => {
        const { disk: read, series } = world(at);
        const found = detectors.runAll({ now: at, disk: read, driftSeries: { memory: [], disk: series.filter((p) => p.t > at - 7 * DAY) } }, { detectors: { ...off, drift: { enabled: true, sensitivity: 3 } } });
        // memory is an alarm until 4 minutes before the reading comes, so the wait of the disk must not hold its incident
        return at > NOW + 40 * HOUR - 4 * 60000 ? found : { ...found, anomalies: [...found.anomalies, { detector: 'drift', kind: 'rising', subject: 'memory', fingerprint: 'drift:rising:memory', severity: 'warn', title: 'Memory', explanation: 'x', evidence: {} }] };
    } });
    await engine.tick();
    const open = [];
    for (at = NOW + 40 * HOUR - 5 * 60000; at < NOW + 40 * HOUR + 15 * 60000; at += 60000) { await engine.tick(); open.push((await store.listOpen()).map((i) => i.fingerprint)); }
    assert.deepEqual([RISE, 'drift:rising:memory'].map((id) => open.findIndex((ids) => !ids.includes(id)) - 5), [9, 6], 'the tenth check after the first new reading, and 10 minutes after the last alarm of memory');
});

test('the steps and the settings say when a rise of the disk counts', () => {
    const steps = playbooks.helpFor({ detector: 'drift', kind: 'rising', subject: 'disk', severity: 'warn', evidence: { shape: 'climb' } }, { action: 'free-disk-space' }).steps.map((s) => s.text).join('\n');
    assert.match(steps, /can stay open for about two days after disk use stopped going up, and longer while the disk may be full soon\./);
    const { long, sentence } = detectors.levels().drift;
    assert.equal(sentence.replace('{v}', long[2]), 'Alarms when memory or disk use stays above its usual level after a slow climb or a sudden rise: 5× its usual swing, added up over the averages (memory over 80 %, disk over 70 %). A rise of the memory only counts when it is a quarter of the way to 100 % or at 95 %, and one of the disk while it could fill the disk within 14 days.');
    assert.deepEqual(long.map((text) => Number(/within (\d+) days/.exec(text)[1])), LEVELS.map((s) => detectors.D[s]));
});

test('beside an open incident of a rise the card never says just that the disk is fine', () => {
    let seed = 7, on = 0, quiet = 0;
    const next = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 240; i++) {
        const slow = next() * 0.4, fast = 0.5 + next() * 6, since = Math.floor(next() * 90), stop = next() < 0.4 ? Math.floor(next() * since) : 0, uneven = next() < 0.5 ? next() * 1.2 : 0;
        const bump = Array.from({ length: 31 }, () => (next() - 0.5) * uneven), end = 74 + next() * 20;
        const world = disk((h) => end - slow * (h / 24) - fast * (Math.max(0, Math.min(h, since) - stop) / 24) + bump[Math.floor(h / 24)], { on: next() < 0.3 ? (h) => h % 24 < 12 : undefined });
        const said = card(world), calm = (text) => /Not expected to fill within|(The disk|It) is not growing/.test(text);
        for (const s of alarms(world)) { on++; assert.ok(!calm(said), `level ${s}: ${said}\n${look(world, s).explanation}`); }
        if (alarms(world).length && calm(card(world, false))) quiet++;
    }
    assert.ok(on > 100 && quiet > 40, `${on} alarms, ${quiet} cards that would be calm without it`);
});
// <Jun Kai end>
