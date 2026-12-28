// Owner: Role 3, Jun Kai.
// Unit tests for the anomaly detectors (backend/features/aiops/detectors.js). Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const d = require('../../backend/features/aiops/detectors');

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const NOW = Date.parse('2026-11-11T06:40:00Z'); // Wednesday 2:40 pm in Singapore

// one sample a minute for `minutes` minutes up to now; valueAt(minutesAgo)
const minuteSeries = (minutes, valueAt, now = NOW) => Array.from({ length: minutes + 1 }, (_, i) => {
    const ago = minutes - i;
    return { t: now - ago * MINUTE, v: valueAt(ago) };
});

// deterministic noise in [-0.5, 0.5) so the tests never flake
function noise(seed) {
    let s = seed;
    return () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296 - 0.5; };
}

function checkShape(a) {
    assert.ok(d.DETECTOR_KEYS.includes(a.detector), `detector ${a.detector}`);
    assert.equal(typeof a.kind, 'string');
    assert.ok(a.subject === null || typeof a.subject === 'string');
    assert.equal(a.fingerprint, `${a.detector}:${a.kind}:${a.subject || '-'}`);
    assert.ok(d.SEVERITY_ORDER.includes(a.severity), `severity ${a.severity}`);
    assert.ok(a.title.length > 0 && a.title.length <= 80, `title length ${a.title.length}: ${a.title}`);
    assert.ok(a.explanation.length > 0);
    assert.equal(typeof a.evidence, 'object');
    if (a.evidence.points) {
        assert.ok(a.evidence.points.length <= 60);
        for (const p of a.evidence.points) assert.ok(Number.isFinite(p.t) && Number.isFinite(p.v));
    }
    assert.ok(!/[\u{1F300}-\u{1FAFF}]/u.test(a.title + a.explanation), 'no emoji');
}

test('median and mad handle odd, even and empty lists', () => {
    assert.equal(d.median([3, 1, 2]), 2);
    assert.equal(d.median([4, 1, 3, 2]), 2.5);
    assert.equal(d.median([]), null);
    assert.equal(d.mad([1, 2, 3, 4, 100]), 1);
    assert.equal(d.mad([]), null);
});

test('robustZ uses a spread of 1 when the MAD is 0', () => {
    const flat = d.robustZ(15, [10, 10, 10, 10, 10]);
    assert.deepEqual(flat, { z: 5, median: 10, mad: 0 });
    const noisy = d.robustZ(30, [8, 12, 10, 14, 6]); // median 10, deviations 2 2 0 4 4 -> mad 2
    assert.equal(noisy.median, 10);
    assert.equal(noisy.mad, 2);
    assert.equal(noisy.z, 10);
    assert.deepEqual(d.robustZ(1, []), { z: null, median: null, mad: null });
});

test('windowMean averages the samples inside the window and skips nulls', () => {
    const series = [{ t: 0, v: 10 }, { t: 60, v: null }, { t: 120, v: 20 }, { t: 180, v: 30 }, { t: 240, v: 100 }];
    assert.deepEqual(d.windowMean(series, 0, 180), { mean: 20, count: 3 });
    assert.deepEqual(d.windowMean(series, 181, 239), { mean: null, count: 0 });
    assert.deepEqual(d.windowMean([], 0, 1), { mean: null, count: 0 });
});

test('sgtHour and sgtWeekday are Singapore time, including the day roll-over', () => {
    const t = Date.parse('2026-11-11T02:30:00Z');
    assert.equal(d.sgtHour(t), 10);
    assert.equal(d.sgtWeekday(t), 3); // Wednesday
    const evening = Date.parse('2026-11-11T17:05:00Z'); // 1:05 am on Thursday in Singapore
    assert.equal(d.sgtHour(evening), 1);
    assert.equal(d.sgtWeekday(evening), 4);
    assert.equal(d.sgtDayKey(evening), d.sgtDayKey(t) + 1);
    assert.equal(d.sgtHour(new Date(t)), 10, 'accepts a Date');
});

test('templateOf drops the emoji old console messages start with', () => {
    assert.equal(d.templateOf('❌ Email transporter not initialized'), 'Email transporter not initialized');
    assert.equal(d.templateOf('⚠️  Hardware sampler: GPU read failed 3 times'), 'Hardware sampler: GPU read failed # times');
    assert.equal(d.templateOf('Thank-you email failed ❌ again'), 'Thank-you email failed again');
});

test('templateOf masks numbers, ids, quoted text, paths and dates', () => {
    assert.equal(d.templateOf('Database query failed: code 1234 after 2.5 s'), 'Database query failed: code # after # s');
    assert.equal(d.templateOf('Cannot find module \'C:\\Users\\yoga\\app.js\''), 'Cannot find module "..."');
    assert.equal(d.templateOf('ENOENT: open "/var/lib/kiosk/x.json"'), 'ENOENT: open "..."');
    assert.equal(d.templateOf('Failed to read C:\\Users\\yoga\\FYP\\backend\\server.js:12:5'), 'Failed to read <path>:#:#');
    assert.equal(d.templateOf('Missing file /usr/lib/node/x.js for device'), 'Missing file <path> for device');
    assert.equal(d.templateOf('Session 550e8400-e29b-41d4-a716-446655440000 expired'), 'Session <id> expired');
    assert.equal(d.templateOf('Hash deadbeef1234 at 0x7ffee3 rejected'), 'Hash <id> at <id> rejected');
    assert.equal(d.templateOf('Started at 2026-11-11T02:30:00.000Z, retry at 14:02'), 'Started at #, retry at #');
    assert.equal(d.templateOf('Timestamp 1762828200000 is not an id'), 'Timestamp # is not an id');
    assert.equal(d.templateOf('Fetch http://localhost:3000/api/admin/health failed'), 'Fetch http://localhost:#/api/admin/health failed', 'a URL keeps its route');
    assert.equal(d.templateOf('GET /api/admin/incidents/42 failed'), 'GET <path> failed');
    assert.equal(d.templateOf("can't reach 'host-7' and/or 'host-8'"), 'can\'t reach "..." and/or "..."');
    assert.equal(d.templateOf('Email to jane.tan+rp@example.edu.sg failed'), 'Email to <email> failed', 'an address never reaches an incident');
    assert.equal(d.templateOf('  many    spaces \n here '), 'many spaces here');
    assert.equal(d.templateOf('x'.repeat(200)).length, 160);
    assert.equal(d.templateOf(null), '');
    assert.equal(d.templateOf('same 1'), d.templateOf('same 2'), 'two messages of one kind share a template');
    assert.match(d.templateHash('abc'), /^[0-9a-f]{10}$/);
});

test('templateOf lets no value of a visitor through, also one with a quote in it, and keeps the kinds apart', () => {
    const VALUES = ["Mary O'Brien", "the kids' Mary", "I don't like Mary's trees", 'Mary "Mimi" Lim', "Mary d'Été"], photo = "Mary O'Brien_2026-01-02T10-11-12-123Z.png";
    for (const value of VALUES) for (const text of ["Duplicate entry '*' for key 'users.name'", "Incorrect string value: '*' for column 'comment' at row 1", "Truncated incorrect DOUBLE value: '*'", "Could not save '*' (try 2)"]) assert.equal(d.templateOf(text.replace('*', value)), d.templateOf(text), value);
    for (const text of ["Duplicate entry 'Mary\nLim' for key 'x'", "Duplicate entry 'it's Mary", "Incorrect string value: 'a') Mary, ' for column 'comment' at row 1", `Unexpected token 'x', "the kids', Mary"... is not valid JSON`, `Unexpected token 'O', ..."pledge":O'Mary', "... is not valid JSON`, 'Could not save "Mary "Mimi" Lim"', `Comment '${'Mary likes trees. '.repeat(30)}`, 'Mail to o\'mary@visitor.test failed', `Photo ${photo.replace(" O'", '_O')} is gone`]) assert.doesNotMatch(d.templateOf(d.firstLine(text)), /mary|lim|o'/i);
    for (const folder of ['/home/kiosk/uploads/photos/', 'uploads/photos/', 'C:\\Users\\Jun Kai\\uploads\\processed\\']) assert.doesNotMatch(d.templateOf(`ENOENT: open ${folder}${photo}`) + d.templateOf(`ENOENT: open '${folder}${photo}'`), /Mary|Brien/, folder);
    for (let n = 0; n < 110; n++) for (const value of [...VALUES, 'Mary Ann Lim']) for (const text of [`Could not save '${value}'`, `Duplicate entry '${value}' for key 'x'`, `JSON "${value}" is bad`, 'mail to mary.lim+trees@visitor.test', ...[['C:\\Users\\', '\\x.json'], ['/home/', '/x.json'], ['uploads/photos/', photo.slice(12)], ['C:\\kiosk\\uploads\\photos\\', photo.slice(12)]].map(([folder, end]) => `open ${folder}${value.replaceAll('"', '')}${end}`)]) {
        const [kept, long] = ['', `'${'z '.repeat(95)}' `].map((more) => `Error: '${'z '.repeat(145)}' ${more}${'and so on it goes '.repeat(7).slice(0, n)} ${text}${' more words'.repeat(150)}`); // cut by core/log.js, and by the detectors. The long value in front brings the end among the 160 signs that are shown
        for (const shown of [d.templateOf(long), d.templateOf(d.firstLine(long)), d.templateOf(d.firstLine(require('../../backend/core/log').withoutVisitor(kept).slice(0, 400)))]) assert.doesNotMatch(shown, /mary|lim|brien|kids|trees|mimi|été/i, `${n} ${text}`); assert.equal(d.templateOf(long), d.templateOf(long.slice(0, 601))); }
    assert.equal(d.templateOf("Access denied for user 'kiosk'@'%' (using 'x','y' and/or 'z', it doesn't work)"), 'Access denied for user "..."@"..." (using "...","..." and/or "...", it doesn\'t work)'); });

test('spike fires critical on a 90 % plateau over a quiet 10 % baseline', () => {
    const series = minuteSeries(24 * 60, (ago) => (ago <= 5 ? 90 : 10));
    const a = d.detectSpike({ series, metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 60 });
    checkShape(a);
    assert.equal(a.fingerprint, 'spike:high:cpu');
    assert.equal(a.severity, 'critical');
    assert.equal(a.title, 'CPU at 90 %, far above the usual 10 %');
    assert.match(a.explanation, /CPU use averaged 90 % over the last 5 minutes/);
    assert.match(a.explanation, /past 24 hours the typical level was 10 %/);
    assert.equal(a.evidence.value, 90);
    assert.equal(a.evidence.baseline, 10);
    assert.equal(a.evidence.unit, '%');
    assert.equal(a.evidence.windowSeconds, 300);
    assert.ok(a.evidence.points.length <= 60 && a.evidence.points[a.evidence.points.length - 1].v === 90, 'sparkline ends on the spike');
});

test('spike reports warn when the rise is between K and 2K spreads', () => {
    // baseline cycling 72 / 75 / 78 (median 75, MAD 3), window at 88 -> z 4.3 at K 3.5
    const series = minuteSeries(24 * 60, (ago) => (ago <= 5 ? 88 : 72 + 3 * (ago % 3)));
    const a = d.detectSpike({ series, metric: 'memory', now: NOW, sensitivity: 3, intervalSeconds: 60 });
    checkShape(a);
    assert.equal(a.severity, 'warn');
    assert.match(a.explanation, /\(usual swing ± 3 %\), so this is 4 times its usual swing above normal/);
    assert.equal(d.detectSpike({ series, metric: 'memory', now: NOW, sensitivity: 1, intervalSeconds: 60 }), null, 'very low sensitivity needs 6 spreads');
});

test('spike stays quiet below the floor: 9 % to 15 % is not an incident', () => {
    const series = minuteSeries(24 * 60, (ago) => (ago <= 5 ? 15 : 9));
    assert.equal(d.detectSpike({ series, metric: 'cpu', now: NOW, sensitivity: 5, intervalSeconds: 60 }), null);
});

test('spike is learning with 30 minutes of data and no-data with none', () => {
    const r = d.detectSpike({ series: minuteSeries(30, () => 10), metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 60 });
    assert.equal(r.state, 'learning');
    assert.equal(r.learning, true);
    assert.match(r.note, /Needs 2 hours of samples/);
    assert.equal(d.detectSpike({ series: [], metric: 'gpu', now: NOW, sensitivity: 3, intervalSeconds: 60 }).state, 'no-data');
    assert.equal(d.detectSpike({ series: [{ t: NOW, v: null }], metric: 'gpu', now: NOW, sensitivity: 3, intervalSeconds: 60 }).state, 'no-data');
});

test('spike sustained rule rejects a single 100 % sample at a 60 s interval', () => {
    // memory baseline cycling 75 / 76 / 77 (median 76, MAD 1): the window [100, 79, 79, 79, 79, 79] averages 82.5
    // (over the 80 floor, z 6.5) but only one of six samples is over the line
    const single = minuteSeries(24 * 60, (ago) => (ago === 0 ? 100 : ago <= 5 ? 79 : 75 + (ago % 3)));
    assert.equal(d.detectSpike({ series: single, metric: 'memory', now: NOW, sensitivity: 3, intervalSeconds: 60 }), null);
    const plateau = minuteSeries(24 * 60, (ago) => (ago <= 5 ? 92 : 75 + (ago % 3)));
    assert.equal(d.detectSpike({ series: plateau, metric: 'memory', now: NOW, sensitivity: 3, intervalSeconds: 60 }).severity, 'critical');
});

test('spike window grows with the sampler interval', () => {
    // 10-minute samples: the 30-minute window [now - 30 min, now] holds 4 samples, 3 of them at 95
    const series = Array.from({ length: 145 }, (_, i) => ({ t: NOW - (144 - i) * 10 * MINUTE, v: i >= 142 ? 95 : 10 }));
    const a = d.detectSpike({ series, metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 600 });
    assert.equal(a.evidence.windowSeconds, 1800);
    assert.equal(a.evidence.samples, 4);
    assert.equal(a.evidence.above, 3);
    assert.match(a.explanation, /over the last 30 minutes/);
});

// samples of the Singapore hour of NOW (14:00-14:59) on the `days` earlier days plus today up to now
function hourSeries(days, valueAt) {
    const hourStart = NOW - 40 * MINUTE; // 2:00 pm SGT today
    const points = [];
    for (let day = days; day >= 1; day--) {
        for (let m = 0; m < 60; m++) points.push({ t: hourStart - day * DAY + m * MINUTE, v: valueAt(day, m) });
    }
    for (let m = 0; m <= 40; m++) points.push({ t: hourStart + m * MINUTE, v: valueAt(0, m) });
    return points;
}

test('timeOfDay is learning until 3 earlier days have samples', () => {
    const r = d.detectTimeOfDay({ series: hourSeries(2, () => 10), metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 60 });
    assert.equal(r.state, 'learning');
    assert.equal(r.note, 'Needs 3 days of samples for this hour (has 2)');
    assert.equal(d.detectTimeOfDay({ series: [], metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 60 }).state, 'no-data');
});

test('timeOfDay fires when this hour is far above its usual level', () => {
    const series = hourSeries(5, (day, m) => (day === 0 && m >= 25 ? 72 : 10 + (m % 3)));
    const a = d.detectTimeOfDay({ series, metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 60 });
    checkShape(a);
    assert.equal(a.fingerprint, 'timeOfDay:unusual:cpu');
    assert.equal(a.title, 'CPU at 72 %, usually 11 % at 2:00 pm');
    assert.match(a.explanation, /CPU use averaged 72 % over the last 15 minutes/);
    assert.match(a.explanation, /On the 5 earlier days with samples, this hour \(2:00 pm to 3:00 pm Singapore time\)/);
    assert.equal(a.evidence.baselineKind, 'hour');
    assert.equal(a.evidence.baselineDays, 5);
    assert.equal(a.evidence.points.length, 6, 'one point per earlier day plus today');
    const quiet = hourSeries(5, (day, m) => (day === 0 && m >= 25 ? 14 : 10 + (m % 3)));
    assert.equal(d.detectTimeOfDay({ series: quiet, metric: 'cpu', now: NOW, sensitivity: 5, intervalSeconds: 60 }), null, 'floor');
});

test('timeOfDay switches to the same-weekday baseline with three earlier days of it', () => {
    // Wednesdays (7, 14 and 21 days ago) run at 70 %, other days at 10 %; today is 72 %
    const valueAt = (day, m) => (day === 0 && m >= 25 ? 72 : day === 0 ? 70 : day % 7 === 0 ? 70 : 10);
    const twenty = d.detectTimeOfDay({ series: hourSeries(20, valueAt), metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 60 });
    assert.ok(twenty && twenty.detector === 'timeOfDay', 'with two earlier Wednesdays the hour baseline (10 %) makes 72 % unusual');
    assert.equal(twenty.evidence.baselineKind, 'hour');
    const three = d.detectTimeOfDay({ series: hourSeries(21, valueAt), metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 60 });
    assert.equal(three, null, 'with three of them the Wednesday baseline (70 %) makes 72 % normal');
    const busyWednesday = (day, m) => (day === 0 && m >= 25 ? 95 : day % 7 === 0 ? 70 : 10);
    const a = d.detectTimeOfDay({ series: hourSeries(21, busyWednesday), metric: 'cpu', now: NOW, sensitivity: 3, intervalSeconds: 60 });
    checkShape(a);
    assert.equal(a.evidence.baselineKind, 'weekday');
    assert.equal(a.evidence.baselineDays, 3);
    assert.equal(a.title, 'CPU at 95 %, usually 70 % on Wednesdays at 2:00 pm');
    assert.match(a.explanation, /On the 3 earlier Wednesdays with samples/);
});

const tenMinuteMeans = (valueAt) => Array.from({ length: 144 }, (_, i) => ({ t: NOW - (143 - i) * 10 * MINUTE, v: valueAt(i) }));

test('drift fires on a 24 h linear memory climb from 70 to 92', () => {
    const a = d.detectDrift({ series: tenMinuteMeans((i) => 70 + (22 * i) / 143), metric: 'memory', now: NOW, sensitivity: 3 });
    checkShape(a);
    assert.equal(a.fingerprint, 'drift:rising:memory');
    assert.equal(a.severity, 'warn');
    assert.ok(Math.abs(a.evidence.slopePerHour - 0.92) < 0.05, `slope ${a.evidence.slopePerHour} per hour`);
    assert.ok(a.evidence.hours >= 12 && a.evidence.hours <= 24, `hours ${a.evidence.hours}`);
    assert.equal(a.evidence.value, 92);
    assert.match(a.explanation, /Memory has risen about 0\.9 % per hour for \d+ hours, from about \d+ % to 92 %/);
    assert.match(a.title, /^Memory creeping up: 92 %, about 0\.9 % per hour for \d+ hours$/);
    assert.ok(a.evidence.points.length <= 60);
});

test('drift stays quiet on flat noisy data, below the floor, and while learning', () => {
    const rnd = noise(3);
    assert.equal(d.detectDrift({ series: tenMinuteMeans(() => 85 + rnd() * 2), metric: 'memory', now: NOW, sensitivity: 5 }), null, 'flat at 85 % with noise');
    assert.equal(d.detectDrift({ series: tenMinuteMeans((i) => 50 + (22 * i) / 143), metric: 'memory', now: NOW, sensitivity: 3 }), null, 'climb that ends under 80 %');
    const r = d.detectDrift({ series: tenMinuteMeans(() => 85).slice(0, 10), metric: 'memory', now: NOW, sensitivity: 3 });
    assert.equal(r.state, 'learning');
    assert.match(r.note, /Needs 12 averages/);
    assert.equal(d.detectDrift({ series: [], metric: 'disk', now: NOW, sensitivity: 3 }).state, 'no-data');
});

test('drift on hourly disk percent uses the 70 % floor', () => {
    const hourly = (from) => Array.from({ length: 168 }, (_, i) => ({ t: NOW - (167 - i) * HOUR, v: from + (15 * i) / 167 }));
    const a = d.detectDrift({ series: hourly(60), metric: 'disk', now: NOW, sensitivity: 3 });
    assert.ok(a && a.detector === 'drift');
    assert.match(a.title, /^Disk creeping up: 75 %/);
    assert.equal(d.detectDrift({ series: hourly(50), metric: 'disk', now: NOW, sensitivity: 3 }), null);
});

const diskPoints = (days, startGb, gbPerDay) => Array.from({ length: days * 24 + 1 }, (_, i) => ({ t: NOW - (days * 24 - i) * HOUR, v: startGb + (gbPerDay * i) / 24 }));

test('disk warns on days left according to the sensitivity', () => {
    const points = diskPoints(30, 100, 2); // 160 of 200 GB now, +2 GB a day -> 20 days
    assert.equal(d.detectDisk({ points, totalGb: 200, percent: 80, sensitivity: 3 }), null, '14-day limit');
    const a = d.detectDisk({ points, totalGb: 200, percent: 80, sensitivity: 4 });
    checkShape(a);
    assert.equal(a.fingerprint, 'disk:filling:-');
    assert.equal(a.severity, 'warn');
    assert.equal(a.title, 'Disk full in about 20 days at 2 GB per day');
    assert.match(a.explanation, /grew by about 2 GB per day over the last 30 days\. It is 80 % full now \(160 of 200 GB\)/);
    assert.equal(a.evidence.daysUntilFull, 20);
    assert.equal(a.evidence.unit, 'GB');
    assert.equal(a.evidence.value, 160);
    assert.equal(d.detectDisk({ points, totalGb: 200, sensitivity: 4 }).evidence.percent, 80, 'percent derived from the last point');
});

test('without a disk reading for 26 hours nothing is said about the disk, and an open incident is held, not closed', () => {
    const points = diskPoints(30, 100, 2);
    const disk = { points, totalGb: 200, percent: 96 };
    const run = (input) => { const seen = d.runAll(input, { detectors: { disk: { enabled: true, sensitivity: 4 } } }); return { ...seen, held: seen.held.filter((prefix) => prefix.startsWith('disk')) }; };
    const at = (hours) => run({ now: NOW + hours * HOUR, disk });
    for (const hours of [-2, 0, 25.9]) {
        const seen = at(hours);
        assert.deepEqual([seen.anomalies.map((a) => a.fingerprint), seen.held], [['disk:full:-'], []], `${hours} hours after the last reading`);
    }
    for (const hours of [26, 96]) {
        const seen = at(hours);
        assert.deepEqual([seen.anomalies, seen.held, seen.states.disk], [[], ['disk:'], 'no-data'], `${hours} hours after the last reading`);
        assert.equal(seen.notes.disk, 'Disk: No disk sample for more than a day');
    }
    // the same for a disk that was filling up: four days without a reading are no "full in about 20 days"
    assert.equal(d.detectDisk({ points, totalGb: 200, percent: 80, sensitivity: 4, now: NOW + 96 * HOUR }).state, 'no-data');
    assert.equal(d.detectDisk({ points, totalGb: 200, percent: 80, sensitivity: 4, now: NOW }).fingerprint, 'disk:filling:-');
    // a percent without points counts from its own time: 40 days ago says nothing about now
    const alone = (hours) => run({ now: NOW, disk: { points: [], totalGb: 200, percent: 96, readAt: NOW - hours * HOUR } });
    assert.deepEqual([alone(1).anomalies.length, alone(1).held], [1, []]);
    assert.deepEqual([alone(40 * 24).anomalies, alone(40 * 24).held], [[], ['disk:']]);
    // one reading from a time still to come (the clock was ahead once) does not make old readings new
    const ahead = run({ now: NOW + 96 * HOUR, disk: { ...disk, points: [...points, { t: NOW + 120 * HOUR, v: 192 }] } });
    assert.deepEqual([ahead.anomalies, ahead.held], [[], ['disk:']]);
    // the newest sample has no value for the disk, the hours before it have: held as well
    const gap = run({ now: NOW, disk: { points, totalGb: null, percent: null } });
    assert.deepEqual([gap.anomalies, gap.held, gap.notes.disk], [[], ['disk:'], 'Disk: The newest disk sample has no value']);
    // a new PC without any reading has nothing to hold
    assert.deepEqual([run({ now: NOW, disk: { points: [] } }).held, run({ now: NOW, disk: { points: [] } }).states.disk], [[], 'no-data']);
});

test('disk reports a nearly full drive with or without a forecast', () => {
    const full = d.detectDisk({ points: diskPoints(30, 100, 2), totalGb: 200, percent: 96, sensitivity: 3 });
    assert.equal(full.fingerprint, 'disk:full:-');
    assert.equal(full.severity, 'critical');
    assert.equal(full.title, 'Disk 96 % full');
    assert.match(full.explanation, /full in about 20 days/);
    const warn = d.detectDisk({ points: [], totalGb: 200, percent: 91, sensitivity: 3 });
    assert.equal(warn.severity, 'warn');
    assert.equal(warn.title, 'Disk 91 % full');
    const flat = d.detectDisk({ points: diskPoints(30, 100, 0), totalGb: 200, percent: 92, sensitivity: 3 });
    assert.match(flat.explanation, /has not been growing/);
});

test('disk forecast is learning until the samples span 6 days, the same wait as the pages', () => {
    const r = d.detectDisk({ points: diskPoints(30, 100, 48).slice(-6), totalGb: 200, percent: 80, sensitivity: 5 });
    assert.equal(r.state, 'learning');
    assert.match(r.note, /^Needs 6 days of disk samples to forecast \(has 0\.2 days\)$/);
    // 12 GB a day with 66 GB free: full in under 6 days, but 5.9 days of samples is still too short to say so
    const fast = diskPoints(7, 100, 12);
    const short = d.detectDisk({ points: fast.slice(-(Math.round(5.9 * 24) + 1)), totalGb: 250, sensitivity: 5 });
    assert.equal(short.state, 'learning');
    assert.match(short.note, /has 5\.9 days/);
    const ready = d.detectDisk({ points: fast.slice(-(6 * 24 + 1)), totalGb: 250, sensitivity: 5 });
    assert.equal(ready.kind, 'filling');
    assert.equal(ready.evidence.spanDays, 6);
    assert.equal(d.detectDisk({ points: [], totalGb: 200, sensitivity: 3 }).state, 'no-data');
});

const run = (minutesAgo, results) => ({ at: new Date(NOW - minutesAgo * MINUTE), results });
const ok = (key, latencyMs = 12) => ({ key, status: 'ok', latencyMs, summary: 'fine' });
const down = (key, summary = 'connect ECONNREFUSED') => ({ key, status: 'down', latencyMs: null, summary });

test('services needs two down runs in a row and ignores other keys', () => {
    assert.deepEqual(d.detectServices({ runs: [run(0, [down('database')])], now: NOW, sensitivity: 3, quiet: false }), [], 'one run alone');
    assert.deepEqual(d.detectServices({ runs: [run(5, [down('database')]), run(0, [ok('database')])], now: NOW, sensitivity: 3, quiet: false }), [], 'recovered');
    const runs = [run(15, [ok('database')]), run(10, [down('database')]), run(5, [down('database'), down('ollama')]), run(0, [down('database'), down('ollama'), ok('kiosk')])];
    const found = d.detectServices({ runs, now: NOW, sensitivity: 3, quiet: false });
    assert.equal(found.length, 1);
    checkShape(found[0]);
    assert.equal(found[0].fingerprint, 'services:down:database');
    assert.equal(found[0].severity, 'critical');
    assert.equal(found[0].title, 'Database down (3 checks in a row)');
    assert.match(found[0].explanation, /in the last 3 runs, since 2:30 pm Singapore time\. Last message: connect ECONNREFUSED/);
    assert.equal(found[0].evidence.runs, 3);
});

test('services drops the kiosk in quiet hours and warns about the mail login', () => {
    const runs = [run(10, [ok('database')]), run(5, [down('kiosk'), down('email')]), run(0, [down('kiosk'), down('email')])];
    const loud = d.detectServices({ runs, now: NOW, sensitivity: 3, quiet: false });
    assert.deepEqual(loud.map((a) => [a.fingerprint, a.severity]), [['services:down:kiosk', 'critical'], ['services:down:email', 'warn']]);
    assert.equal(loud[1].title, 'Mail login failing (2 checks in a row)');
    // only the alarms whose rule changed in December 2026 say which rule opened them
    assert.equal(loud[1].evidence.rule, 2);
    assert.equal('rule' in loud[0].evidence, false);
    const quiet = d.detectServices({ runs, now: NOW, sensitivity: 3, quiet: true });
    assert.deepEqual(quiet.map((a) => a.fingerprint), ['services:down:email']);
    const unknown = [run(5, [{ key: 'email', status: 'unknown', summary: 'no sender configured' }]), run(0, [{ key: 'email', status: 'unknown' }])];
    assert.deepEqual(d.detectServices({ runs: unknown, now: NOW, sensitivity: 3, quiet: false }), []);
});

test('services looks at the last two runs that contain the key', () => {
    // a round every 5 minutes, the mail login is only part of one every 30 minutes
    const runs = Array.from({ length: 9 }, (_, i) => {
        const ago = (8 - i) * 5;
        return run(ago, ago === 35 || ago === 5 ? [ok('database'), down('email')] : [ok('database')]);
    });
    const found = d.detectServices({ runs, now: NOW, sensitivity: 3, quiet: false });
    assert.deepEqual(found.map((a) => a.fingerprint), ['services:down:email']);
    assert.equal(found[0].evidence.runs, 2);
});

// database answer times in ms, one round every 5 minutes, the newest one `end` minutes ago
const dbRounds = (latencies, end = 0) => latencies.map((ms, i) => run(end + (latencies.length - 1 - i) * 5, [ok('database', ms)]));
const quietDb = (n) => {
    const rnd = noise(5);
    return Array.from({ length: n }, () => 12 + Math.round(rnd() * 6));
};
// the database reading the recorder takes on its own a minute after a slow answer
const followUp = (minutesAgo, result) => ({ ...run(minutesAgo, [result]), followUp: true });
const services = (runs, sensitivity = 3) => d.detectServices({ runs, now: NOW, sensitivity, quiet: false, everySeconds: 300 });

test('services flags a slow database only after two slow answers in a row', () => {
    const quiet = quietDb(22);
    assert.deepEqual(services(dbRounds([...quiet, 14, 820])), [], 'one slow answer alone');
    const runs = dbRounds([...quiet, 790, 820]);
    const found = services(runs);
    assert.equal(found.length, 1);
    checkShape(found[0]);
    assert.equal(found[0].fingerprint, 'services:slow:database');
    assert.equal(found[0].severity, 'warn');
    assert.match(found[0].title, /^Database slow: 820 ms, usually 1\d ms$/);
    assert.match(found[0].explanation, /^The last 2 database checks in a row were slow, since 2:35 pm Singapore time: the latest took 820 ms and the one before it 790 ms\. Before that the checks usually took 1\d ms /);
    assert.equal(found[0].evidence.unit, 'ms');
    assert.equal(found[0].evidence.rule, 2);
    assert.equal(found[0].evidence.value, 820);
    assert.equal(found[0].evidence.runs, 2);
    assert.equal(found[0].evidence.since, new Date(NOW - 5 * MINUTE).toISOString());
    assert.equal(found[0].evidence.points.length, 24);
    assert.deepEqual(services(dbRounds([...quiet, 790, 400]), 5), [], '400 ms is under the 500 ms floor');
    assert.deepEqual(services(dbRounds([...quiet, 790, 820, 15]), 5), [], 'a normal answer ends it');
    assert.deepEqual(services(runs.slice(-4), 5), [], 'needs a baseline first');
});

test('services: the newest check names what it still finds, also when that is not enough for an alarm', () => {
    const only = { detectors: Object.fromEntries(d.DETECTOR_KEYS.map((key) => [key, { enabled: key === 'services', sensitivity: 3 }])) };
    const look = (runs, more) => d.runAll({ now: NOW, health: { runs, everySeconds: 300, ...more }, quiet: more && more.quiet }, only);
    const bad = look([run(5, [ok('database'), ok('kiosk')]), run(0, [ok('database', 760), down('kiosk')])]);
    assert.deepEqual([bad.anomalies, bad.still], [[], ['services:down:kiosk', 'services:slow:database']], 'one check alone opens nothing');
    assert.deepEqual(look([run(5, [ok('database', 760), down('kiosk')]), run(0, [ok('database'), ok('kiosk')])]).still, [], 'the newest check is fine');
    assert.deepEqual(look([run(5, [ok('kiosk')]), run(0, [ok('database'), down('kiosk')])], { quiet: true }).still, [], 'the kiosk server is meant to be off in quiet hours');
    // rounds from before the PC slept: nothing has looked since, so every incident stays open and none counts as seen
    const slept = look([run(35, [ok('database'), ok('kiosk')]), run(16, [ok('database', 760), down('kiosk')])]);
    assert.deepEqual([slept.still, slept.held.filter((name) => name.startsWith('services:'))], [[], ['services:']]);
    assert.deepEqual([slept.states.services, slept.notes.services], ['no-data', 'The last health check ran at 2:24 pm']);
    // the kiosk server that was down for two rounds before the PC slept is not found again in the morning
    const night = [run(610, [ok('database'), down('kiosk')]), run(600, [ok('database'), down('kiosk')])];
    assert.deepEqual([look(night).anomalies, look(night).still, look(night).held], [[], [], ['services:']]);
    assert.deepEqual(look([...night, run(0, [ok('database'), down('kiosk')])]).anomalies.map((a) => a.fingerprint), ['services:down:kiosk'], 'the first round after it says so');
    assert.deepEqual(look([run(20, [ok('database')]), run(15, [ok('database', 760)])]).still, ['services:slow:database'], '15 minutes are three rounds');
    // a follow-up only times the database, and a slow database that does not answer any more is not fast
    assert.deepEqual(look([run(1, [ok('database', 760), down('email')]), followUp(0, ok('database', 14))]).still, ['services:down:email']);
    assert.deepEqual(look([run(5, [ok('database', 760)]), run(0, [down('database')])]).still, ['services:down:database', 'services:slow:database']);
    assert.deepEqual(look([run(5, [ok('database', 760)]), run(0, [{ key: 'database', status: 'warn', latencyMs: null }])]).still, ['services:slow:database'], 'an answer without a time says nothing');
    assert.deepEqual(look([run(5, [ok('database', 499)]), run(0, [ok('database', 500)])]).still, ['services:slow:database'], 'the alarm line itself counts, as in the alarm');
    assert.deepEqual(look([]).still, []);
});

test('services: what is usual comes from the rounds before the start as well, but never a down alarm', () => {
    const before = dbRounds([...quietDb(20)], 30), slow = [run(10, [ok('database', 700)]), run(5, [ok('database', 760)]), run(0, [ok('database', 770)])];
    const find = (runs, past) => d.detectServices({ runs, before: past, now: NOW, sensitivity: 3, quiet: false, everySeconds: 300 });
    const soon = dbRounds(quietDb(20), 15); // up to 5 minutes before the first round of this start
    assert.deepEqual(find(slow), [], 'nothing to compare with');
    const [found] = find(slow, before);
    assert.match(found.title, /^Database slow: 770 ms, usually 1\d ms$/);
    assert.deepEqual(find(slow.slice(0, 2), before), [], 'the first round after a start is not one of the two');
    assert.deepEqual(find(slow.slice(0, 2), soon), [], 'also when the server was away for a moment only');
    assert.deepEqual(find(slow.slice(0, 2), [...soon, ...slow.slice(0, 2)]), [], 'a round that is in both lists is one round');
    // a weekend with the PC off does not make it forget, but slow answers of last week are no alarm of today
    assert.match(find(slow, dbRounds(quietDb(20), 62 * 60))[0].title, /usually 1\d ms$/);
    assert.deepEqual(find([run(25 * 60 + 10, [ok('database', 700)]), run(25 * 60 + 5, [ok('database', 760)]), run(25 * 60, [ok('database', 770)])], dbRounds(quietDb(20), 26 * 60)), []);
    // slow since yesterday: the text names the day, and the chart shows the last 24 hours
    const [long] = find([26 * 60, 60, 30, 5, 0].flatMap((ago) => [run(ago + 5, [ok('database', 760)]), run(ago, [ok('database', 760)])]), dbRounds(quietDb(20), 27 * 60));
    assert.match(long.explanation, /were slow, since \d\d?:\d\d [ap]m on \d+ [A-Z][a-z]+ Singapore time/);
    assert.ok(long.evidence.points.every((p) => p.t >= NOW - 24 * HOUR) && long.evidence.points.length > 1);
    // only the newest 288 regular rounds count, so what was usual before a change is forgotten in time
    assert.match(find(slow, [...dbRounds(Array(400).fill(900), 289 * 5 + 15), ...dbRounds(Array.from({ length: 288 }, (_, i) => 11 + (i % 3)), 15)])[0].title, /usually 12 ms$/);
    assert.deepEqual(find([run(0, [ok('database'), down('kiosk')])], [run(6, [ok('database'), down('kiosk')])]), [], 'a kiosk server that was down before the start is not the first of two');
});

test('services: a follow-up reading a minute later confirms or clears a slow database answer', () => {
    const rounds = dbRounds([...quietDb(23), 820], 1);
    const confirmed = services([...rounds, followUp(0, ok('database', 790))]);
    assert.deepEqual(confirmed.map((a) => a.fingerprint), ['services:slow:database']);
    assert.equal(confirmed[0].evidence.value, 790);
    assert.equal(confirmed[0].evidence.runs, 2);
    assert.equal(confirmed[0].evidence.points.length, 25, 'the follow-up is on the chart');
    assert.deepEqual(services([...rounds, followUp(0, ok('database', 14))]), [], 'back to normal');
    // the down alarm reads the full rounds only, so a follow-up that finds the database down is not one of its two
    assert.deepEqual(services([...rounds, followUp(0, down('database'))]), [], 'slow, then down on the follow-up');
    const failed = [run(11, [ok('database')]), run(6, [ok('database')]), run(1, [down('database')]), followUp(0, down('database'))];
    assert.deepEqual(services(failed), [], 'one failed round and a failed follow-up');
});

test('services: the first check after a wake-up or a start is not one of the two slow answers', () => {
    // rounds every 5 minutes until an hour ago, then the PC slept
    const before = dbRounds(quietDb(24), 60);
    assert.deepEqual(services([...before, run(0, [ok('database', 1300)])]), [], 'the wake round alone');
    assert.deepEqual(services([...before, run(1, [ok('database', 1300)]), followUp(0, ok('database', 900))]), [], 'the wake round and one follow-up');
    // the follow-ups to a wake round are kept but not counted: the database may still be warming up a minute later
    const woke = (end) => [...dbRounds(quietDb(24), 60 + end), run(end + 2, [ok('database', 1300)]), followUp(end + 1, ok('database', 900)), followUp(end, ok('database', 950))];
    assert.deepEqual(services(woke(0)), [], 'the wake round and two slow follow-ups');
    assert.deepEqual(services([...woke(3), run(0, [ok('database', 880)])]), [], 'the next full round is the first slow answer that counts');
    const still = services([...woke(4), run(1, [ok('database', 880)]), followUp(0, ok('database', 860))]);
    assert.deepEqual(still.map((a) => a.fingerprint), ['services:slow:database'], 'the next full round and its follow-up are both slow');
    assert.equal(still[0].evidence.runs, 5, 'the wake round and its follow-ups are part of the slow stretch that is shown');
    assert.equal(still[0].evidence.since, new Date(NOW - 6 * MINUTE).toISOString());
    assert.deepEqual(services([...woke(3), run(0, [ok('database', 14)])]), [], 'a normal answer on the next full round ends it');
    assert.deepEqual(services([run(0, [ok('database', 1300)])]), [], 'a server that just started has no round before its first one');
    assert.deepEqual(services([run(2, [ok('database', 1300)]), followUp(1, ok('database', 900)), followUp(0, ok('database', 950))]), [], 'nor do the follow-ups to that first round count');
});

test('services: a wake round can end a slow stretch and cannot hide one that was already there', () => {
    const slowBefore = dbRounds([...quietDb(22), 790, 820], 60);
    assert.deepEqual(services(slowBefore).map((a) => a.fingerprint), ['services:slow:database']);
    const stillSlow = services([...slowBefore, run(0, [ok('database', 1300)])]);
    assert.deepEqual(stillSlow.map((a) => a.fingerprint), ['services:slow:database'], 'slow before the sleep and on the wake round');
    assert.equal(stillSlow[0].evidence.runs, 3);
    assert.equal(stillSlow[0].evidence.value, 1300);
    assert.deepEqual(services([...slowBefore, run(0, [ok('database', 14)])]), [], 'a normal answer on the wake round ends it');
});

test('services: a failed mail login on the wake round is not one of the two failed checks', () => {
    const before = [run(70, [ok('database'), ok('email')]), run(65, [ok('database')]), run(60, [ok('database')])];
    const wake = run(10, [ok('database'), down('email')]);
    const failedRound = (minutesAgo) => run(minutesAgo, [ok('database'), down('email')]);
    assert.deepEqual(services([...before, wake]), []);
    assert.deepEqual(services([...before, wake, failedRound(5)]), [], 'the wake round and one more failed login');
    const failing = services([...before, wake, failedRound(5), failedRound(0)]);
    assert.deepEqual(failing.map((a) => a.fingerprint), ['services:down:email']);
    assert.equal(failing[0].title, 'Mail login failing (3 checks in a row)');
    assert.match(failing[0].explanation, /in the last 3 runs, since 2:30 pm Singapore time/);
    // the database and the kiosk server keep the plain rule, where the wake round counts
    const database = services([...before, run(5, [down('database')]), run(0, [down('database')])]);
    assert.deepEqual(database.map((a) => a.title), ['Database down (2 checks in a row)']);
    const recovered = [run(70, [ok('database')]), failedRound(65), run(60, [ok('database')]), run(5, [ok('database'), ok('email')]), failedRound(0)];
    assert.deepEqual(services(recovered), [], 'a login that works on the wake round ends the streak');
    const open = [run(75, [ok('database')]), failedRound(70), failedRound(65), failedRound(0)];
    assert.deepEqual(services(open).map((a) => a.title), ['Mail login failing (3 checks in a row)'], 'an alarm that was already there stays through a failed wake round');
});

test('markRounds: a wake round is the first round, or one after a gap of 15 minutes or 3 missed rounds, whichever is longer', () => {
    const at = (minutesAgo, extra = {}) => ({ at: new Date(NOW - minutesAgo * MINUTE), results: [], ...extra });
    const wake = (runs, every) => d.markRounds(runs, every).map((r) => r.wake);
    const rounds = [at(40), at(35), at(19), at(5), at(0)];
    assert.deepEqual(wake(rounds, 300), [true, false, true, false, false], 'a 16 minute gap at the default interval');
    assert.deepEqual(wake(rounds, 600), [true, false, false, false, false], 'at a 10 minute interval the gap is 30 minutes');
    assert.deepEqual(wake([at(71), at(40), at(0)], 600), [true, true, true]);
    assert.deepEqual(wake([at(16), at(0)]), [true, true], 'no interval given: 15 minutes');
    const mixed = d.markRounds([at(0, { followUp: true }), at(1), { at: 'never', results: [] }], 300);
    assert.deepEqual(mixed.map((r) => [r.followUp, r.wake]), [[false, true], [true, true]], 'oldest first, a round without a time is dropped, a follow-up shares the mark of its round');
    const afterRound = d.markRounds([at(10), at(5), at(4, { followUp: true }), at(3, { followUp: true }), at(0)], 300);
    assert.deepEqual(afterRound.map((r) => r.wake), [true, false, false, false, false], 'a follow-up to a regular round is a regular reading');
    // the gap is measured between full rounds: 16 minutes here, although the last follow-up was only 14 minutes before
    const slept = d.markRounds([at(40), at(35), at(34, { followUp: true }), at(33, { followUp: true }), at(19), at(18, { followUp: true }), at(14)], 300);
    assert.deepEqual(slept.map((r) => r.wake), [true, false, false, false, true, true, false]);
    assert.deepEqual(d.markRounds([at(1, { followUp: true }), at(0)], 300).map((r) => r.wake), [true, true], 'a follow-up whose round is gone is not counted either');
    // a short interval: the full rounds of the first 4.5 minutes after a wake round share its mark
    assert.deepEqual(wake([at(30), at(29), at(28), at(27), at(26), at(25), at(24), at(6), at(5), at(2), at(1)], 60), [true, true, true, true, true, false, false, true, true, true, false]);
    assert.deepEqual(wake([at(20), at(16), at(12), at(8)], 240), [true, true, false, false], 'at a 4 minute interval the round after the wake round');
});

test('services: at a short health interval the rounds of the first 4.5 minutes after a wake-up are not counted either', () => {
    const everyMinute = (runs) => d.detectServices({ runs, now: NOW, sensitivity: 3, quiet: false, everySeconds: 60 });
    // a round every minute until an hour ago, then the PC slept and woke up with a slow database
    const before = (end) => quietDb(14).map((ms, i) => run(end + 73 - i, [ok('database', ms)]));
    const slowFrom = (first, last) => Array.from({ length: first - last + 1 }, (_, i) => run(first - i, [ok('database', 900 + i)]));
    assert.deepEqual(everyMinute([...before(4), ...slowFrom(4, 0)]), [], 'the wake round and the four rounds after it');
    assert.deepEqual(everyMinute([...before(5), ...slowFrom(5, 0)]), [], 'the round 5 minutes after the wake round is the first that counts');
    const still = everyMinute([...before(6), ...slowFrom(6, 0)]);
    assert.deepEqual(still.map((a) => a.fingerprint), ['services:slow:database'], 'the rounds 5 and 6 minutes after the wake round');
    assert.equal(still[0].evidence.runs, 7);
    // the same slow rounds without a wake-up before them: the second one is enough
    const awake = quietDb(14).map((ms, i) => run(15 - i, [ok('database', ms)]));
    assert.deepEqual(everyMinute([...awake, ...slowFrom(1, 0)]).map((a) => a.fingerprint), ['services:slow:database']);
});

test('tablets: unnamed devices are ignored, one named tablet offline is a warning', () => {
    const devices = [
        { device_id: 'a1', name: 'Lobby', seconds_ago: 840 },
        { device_id: 'b2', name: '', seconds_ago: 99999 },
        { device_id: 'c3', name: null, seconds_ago: 99999 },
        { device_id: 'd4', name: 'Lab A', seconds_ago: 30 }
    ];
    const found = d.detectTablets({ devices, now: NOW, sensitivity: 3, quiet: false });
    assert.equal(found.length, 1);
    checkShape(found[0]);
    assert.equal(found[0].fingerprint, 'tablets:offline:a1');
    assert.equal(found[0].severity, 'warn');
    assert.equal(found[0].title, 'Tablet Lobby offline for 14 min');
    assert.match(found[0].explanation, /The tablet Lobby last reported 14 min ago\. .* more than 10 minutes/);
    assert.equal(found[0].evidence.unit, 'min');
    assert.equal(found[0].evidence.value, 14);
    assert.deepEqual(d.detectTablets({ devices, now: NOW, sensitivity: 1, quiet: false }), [], '30-minute limit at very low sensitivity');
    assert.deepEqual(d.detectTablets({ devices, now: NOW, sensitivity: 3, quiet: true }), [], 'quiet hours');
    assert.deepEqual(d.detectTablets({ devices: [], now: NOW, sensitivity: 3, quiet: false }), []);
});

test('tablets: every named tablet offline is one critical incident', () => {
    const devices = [
        { device_id: 'a1', name: 'Lobby', seconds_ago: 840 },
        { device_id: 'd4', name: 'Lab A', seconds_ago: 4000 },
        { device_id: 'z9', name: '', seconds_ago: 10 }
    ];
    const found = d.detectTablets({ devices, now: NOW, sensitivity: 3, quiet: false });
    assert.equal(found.length, 1);
    checkShape(found[0]);
    assert.equal(found[0].fingerprint, 'tablets:all-offline:-');
    assert.equal(found[0].severity, 'critical');
    assert.equal(found[0].title, 'All 2 named tablets offline');
    assert.match(found[0].explanation, /None of the 2 named tablets \(Lobby and Lab A\) has reported for more than 10 minutes\. The most recent report was 14 min ago\./);
    const one = d.detectTablets({ devices: [devices[0]], now: NOW, sensitivity: 3, quiet: false });
    assert.equal(one[0].kind, 'offline', 'a single named tablet offline stays a warning');
});

const event = (minutesAgo, level, message, process = 'server') => ({ at: new Date(NOW - minutesAgo * MINUTE).toISOString(), process, level, message });

test('logs: a burst of errors in 5 minutes is a warning, three times the limit is critical', () => {
    const events = [];
    for (let i = 0; i < 5; i++) events.push(event(1 + i * 0.5, 'error', `Database query failed: code ${100 + i}`));
    for (let i = 0; i < 3; i++) events.push(event(2 + i, 'error', `Cannot find module 'x${i}'`, 'kiosk'));
    events.push(event(3, 'warn', 'Slow request 900 ms'));
    for (let h = 1; h < 24; h += 2) events.push(event(h * 60, 'error', `Old error ${h}`));
    const r = d.detectLogs({ events, now: NOW, sensitivity: 3, known: new Set(), historyHours: 48 });
    const burst = r.anomalies.find((a) => a.kind === 'burst');
    checkShape(burst);
    assert.equal(burst.fingerprint, 'logs:burst:-');
    assert.equal(burst.severity, 'warn');
    assert.equal(burst.title, '8 server errors in 5 minutes');
    assert.match(burst.explanation, /logged 8 errors in the last 5 minutes; a normal 5-minute slice of the last 24 hours has 0\. Most common: "Database query failed: code #" \(5\), "Cannot find module "\.\.\."" \(3\)\./);
    assert.equal(burst.evidence.unit, 'errors');
    assert.equal(burst.evidence.value, 8);
    assert.equal(burst.evidence.points.length, 60);
    assert.equal(burst.evidence.points[59].v, 8);
    assert.ok(r.templates.has('Database query failed: code #') && r.templates.has('Slow request # ms'));
    const many = events.concat(Array.from({ length: 12 }, (_, i) => event(0.5, 'error', `Boom ${i}`)));
    assert.equal(d.detectLogs({ events: many, now: NOW, sensitivity: 3, known: new Set(), historyHours: 48 }).anomalies.find((a) => a.kind === 'burst').severity, 'critical');
    const few = events.slice(0, 4).concat(events.slice(8));
    assert.equal(d.detectLogs({ events: few, now: NOW, sensitivity: 3, known: new Set(), historyHours: 48 }).anomalies.some((a) => a.kind === 'burst'), false, '4 errors is under the limit of 6');
    assert.equal(d.detectLogs({ events: few, now: NOW, sensitivity: 5, known: new Set(), historyHours: 48 }).anomalies.some((a) => a.kind === 'burst'), true, 'limit 3 at very high sensitivity');
});

test('logs: a burst must also be well above the usual error rate', () => {
    // 6 errors in every 5-minute slice all day is the normal level here
    const events = [];
    for (let m = 0; m < 24 * 60; m += 5) for (let i = 0; i < 6; i++) events.push(event(m + i * 0.5, 'error', `Noisy sensor ${i}`));
    const r = d.detectLogs({ events, now: NOW, sensitivity: 3, known: new Set(), historyHours: 48 });
    assert.equal(r.anomalies.some((a) => a.kind === 'burst'), false);
});

test('logs: a template first seen in the last 10 minutes is new; known and earlier ones are not', () => {
    const events = [
        event(2, 'error', 'Old error 5'),
        event(30, 'warn', 'Seen earlier today 1'),
        event(3, 'warn', 'Seen earlier today 2'),
        event(4, 'error', 'Brand new thing 7 at C:\\x\\y.txt'),
        event(1, 'error', 'Brand new thing 8 at C:\\x\\z.txt'),
        event(6, 'warn', 'New warning only', 'kiosk')
    ];
    const r = d.detectLogs({ events, now: NOW, sensitivity: 3, known: new Set(['Old error #']), historyHours: 30 });
    assert.equal(r.learning, false);
    const fresh = r.anomalies.filter((a) => a.kind === 'new');
    assert.equal(fresh.length, 2);
    for (const a of fresh) {
        checkShape(a);
        assert.equal(a.severity, 'info');
        assert.match(a.subject, /^[0-9a-f]{10}$/);
        assert.equal(a.subject, d.templateHash(a.evidence.template));
    }
    const thing = fresh.find((a) => a.evidence.template === 'Brand new thing # at <path>');
    assert.equal(thing.title, 'New error: Brand new thing # at <path>');
    assert.match(thing.explanation, /The admin server logged a kind of error not seen in the last 7 days: "Brand new thing # at <path>"\. It appeared twice in the last 10 minutes\./);
    const warning = fresh.find((a) => a.evidence.template === 'New warning only');
    assert.equal(warning.title, 'New warning: New warning only');
    assert.match(warning.explanation, /^The kiosk server logged a kind of warning/);
    assert.equal(r.templates.size, 4);
});

test('logs: an incident quotes only the first line of an entry, and the rest of it still tells two kinds apart', () => {
    const entry = (place) => `Audit log failed: Error: Wrong column count\n    at ${place} (C:\\kiosk\\backend\\audit.js:12:5) {\n  code: 'ER_WRONG_VALUE_COUNT_ON_ROW'\n}`;
    const events = [1, 2, 3, 4].map((m) => event(m, 'error', entry('saveTheme'))).concat(event(2, 'error', entry('deleteUser')), event(3, 'error', entry('deleteUser')));
    const r = d.detectLogs({ events, now: NOW, sensitivity: 3, known: new Set(), historyHours: 48 });
    assert.deepEqual([...r.templates], ['saveTheme', 'deleteUser'].map((place) => d.templateOf(entry(place))), 'counted by the whole entry');
    const [burst, ...fresh] = r.anomalies;
    assert.match(burst.explanation, / Most common: "Audit log failed: Error: Wrong column count" \(6\)\.$/);
    assert.deepEqual(fresh.map((a) => [a.subject, a.title, a.evidence.value]), [['saveTheme', 4], ['deleteUser', 2]].map(([place, n]) =>
        [d.templateHash(d.templateOf(entry(place))), 'New error: Audit log failed: Error: Wrong column count', n]));
    assert.match(fresh[0].explanation, / not seen in the last 7 days: "Audit log failed: Error: Wrong column count"\. It appeared 4 times /);
    for (const a of r.anomalies) assert.doesNotMatch(JSON.stringify(a), /saveTheme|deleteUser|<path>|code:/);
});

test('logs: novelty is learning below 24 hours of history while bursts still count', () => {
    const events = Array.from({ length: 7 }, (_, i) => event(1, 'error', `Fresh error ${i}`));
    const r = d.detectLogs({ events, now: NOW, sensitivity: 3, known: new Set(), historyHours: 5 });
    assert.equal(r.learning, true);
    assert.match(r.note, /needs 24 hours of log history \(has 5 h\)/);
    assert.deepEqual(r.anomalies.map((a) => a.kind), ['burst']);
    const none = d.detectLogs({ events: [], now: NOW, sensitivity: 3 });
    assert.deepEqual(none.anomalies, []);
    assert.equal(none.learning, true);
    assert.equal(none.templates.size, 0);
});

test('runAll reports off, muted, no-data and a detector that crashed without throwing', () => {
    const settings = { intervalSeconds: 60, detectors: { spike: { enabled: false, sensitivity: 3 }, logs: { enabled: true, sensitivity: 3 } } };
    const input = { now: new Date(NOW), intervalSeconds: 60, hourSeries: { cpu: 'not a series' }, tablets: { devices: [{ device_id: 'a', name: 'Lobby', seconds_ago: 9999 }] }, quiet: true };
    const r = d.runAll(input, settings);
    assert.deepEqual(r.anomalies, []);
    assert.equal(r.states.spike, 'off');
    assert.equal(r.notes.spike, 'Switched off');
    assert.equal(r.states.timeOfDay, 'error');
    assert.match(r.notes.timeOfDay, /^Detector failed: /);
    assert.equal(r.states.tablets, 'muted');
    assert.equal(r.states.services, 'no-data');
    assert.equal(r.states.logs, 'no-data');
    assert.equal(r.states.drift, 'no-data');
    assert.equal(r.states.disk, 'no-data');
    assert.deepEqual(Object.keys(r.states).sort(), [...d.DETECTOR_KEYS].sort());
});

// visitor path check runs as maintenance/runner.js pathInput hands them in: the start screen in the given state
const pathRun = (minutesAgo, start) => ({
    at: new Date(NOW - minutesAgo * MINUTE).toISOString(),
    trigger: 'timer',
    steps: [
        { key: 'start', state: start, summary: start === 'ok' ? 'The start screen loads' : 'No answer: ECONNREFUSED' },
        { key: 'db', state: 'ok', summary: 'The database saves and reads' },
        { key: 'questions', state: start === 'down' ? 'skipped' : 'ok', summary: start === 'down' ? 'Not checked: needs the start screen' : '5 questions load' },
        { key: 'mail', state: 'ok', summary: 'Ready to send' }
    ]
});
const pathOf = (runs) => ({ runs, intervalSeconds: 300, lastRunAt: runs[runs.length - 1].at });

test('runAll hands on what the visitor path check still finds, and what it leaves to the health check', () => {
    const all = Object.fromEntries(d.DETECTOR_KEYS.map((key) => [key, { enabled: true, sensitivity: 3 }]));
    const look = (runs, health) => { const r = d.runAll({ now: NOW, intervalSeconds: 60, path: pathOf(runs), health }, { detectors: all }); return [r.still, r.unread.filter((name) => name.startsWith('path:'))]; };
    assert.deepEqual(look([pathRun(11, 'down'), pathRun(6, 'ok'), pathRun(1, 'down')]), [['path:fault:start'], []], 'the newest check failed again');
    assert.deepEqual(look([pathRun(6, 'down'), pathRun(1, 'ok')]), [[], []]);
    const noDatabase = pathRun(1, 'ok');
    Object.assign(noDatabase.steps[1], { state: 'down', summary: 'No answer' });
    assert.deepEqual(look([pathRun(6, 'ok'), noDatabase], { runs: [run(5, [ok('database')]), run(1, [down('database')])] }), [['services:down:database', 'services:slow:database'], ['path:fault:db']]);
});

test('runAll collects anomalies and states from every detector', () => {
    const settings = { intervalSeconds: 60, detectors: Object.fromEntries(d.DETECTOR_KEYS.map((key) => [key, { enabled: true, sensitivity: 3 }])) };
    const cpu = minuteSeries(24 * 60, (ago) => (ago <= 5 ? 90 : 10));
    const input = {
        now: NOW, intervalSeconds: 60,
        samples: { cpu, memory: minuteSeries(24 * 60, () => 60), gpu: [] },
        hourSeries: { cpu: hourSeries(1, () => 10), memory: [], gpu: [] },
        driftSeries: { memory: tenMinuteMeans((i) => 70 + (22 * i) / 143), disk: [] },
        disk: { points: diskPoints(30, 100, 2), totalGb: 200, percent: 96 },
        health: { runs: [run(5, [down('database')]), run(0, [down('database')])] },
        tablets: { devices: [{ device_id: 'a1', name: 'Lobby', seconds_ago: 840 }] },
        logs: { events: Array.from({ length: 7 }, (_, i) => event(1, 'error', `Fresh error ${i}`)), known: new Set(), historyHours: 48 },
        path: pathOf([pathRun(5, 'down'), pathRun(0, 'down')]),
        quiet: false
    };
    const r = d.runAll(input, settings);
    for (const a of r.anomalies) checkShape(a);
    const fingerprints = r.anomalies.map((a) => a.fingerprint);
    assert.ok(fingerprints.includes('spike:high:cpu'));
    assert.ok(fingerprints.includes('drift:rising:memory'));
    assert.ok(fingerprints.includes('disk:full:-'));
    assert.ok(fingerprints.includes('services:down:database'));
    assert.ok(fingerprints.includes('tablets:offline:a1'));
    assert.ok(fingerprints.includes('logs:burst:-'));
    assert.ok(fingerprints.some((f) => f.startsWith('logs:new:')));
    assert.ok(fingerprints.includes('path:fault:start'));
    assert.deepEqual(r.states, { spike: 'ok', timeOfDay: 'learning', drift: 'ok', disk: 'ok', services: 'ok', tablets: 'ok', logs: 'ok', path: 'ok' });
    assert.equal(r.notes.timeOfDay, 'CPU: Needs 3 days of samples for this hour (has 1)');
    assert.equal(r.notes.spike, undefined, 'nothing to say when a detector is fully working');
});

test('runAll falls back to defaults when settings or input are missing', () => {
    const r = d.runAll({}, {});
    assert.deepEqual(r.anomalies, []);
    for (const key of d.DETECTOR_KEYS) assert.equal(r.states[key], 'no-data', key);
    const bare = d.runAll(undefined, undefined);
    assert.equal(Object.keys(bare.states).length, 8);
    assert.deepEqual(bare.held.filter((p) => p.startsWith('path')), ['path:'], 'no visitor path runs: open path incidents are held');
});
test('runAll says which incidents nothing looked at (held) and which belong to a switched-off detector (closed)', () => {
    const all = Object.fromEntries(d.DETECTOR_KEYS.map((key) => [key, { enabled: true, sensitivity: 3 }]));
    const twoRuns = { runs: [run(5, [ok('database'), ok('kiosk')]), run(0, [ok('database'), ok('kiosk')])] };
    const path = pathOf([pathRun(5, 'ok'), pathRun(0, 'ok')]);

    const normal = d.runAll({ now: NOW, health: twoRuns, path }, { detectors: all });
    assert.deepEqual(normal.held, []);
    assert.deepEqual(normal.closed, []);

    const quiet = d.runAll({ now: NOW, health: twoRuns, path, quiet: true, tablets: { devices: [{ device_id: 'a1', name: 'Lobby', seconds_ago: 9999 }] } }, { detectors: all });
    assert.deepEqual(quiet.held.sort(), ['services:down:kiosk', 'tablets:'], 'quiet hours: the kiosk check and the tablets are not looked at');

    const fresh = d.runAll({ now: NOW, health: { runs: [run(0, [ok('database')])] }, path }, { detectors: all });
    assert.deepEqual(fresh.held, ['services:'], 'one health run is not enough to say a service is back');
    const slowStart = { runs: [run(2, [ok('database', 1300), down('kiosk')]), followUp(1, ok('database', 900)), followUp(0, ok('database', 20))] };
    const freshSlow = d.runAll({ now: NOW, health: slowStart, path }, { detectors: all });
    assert.deepEqual(freshSlow.held, ['services:'], 'a follow-up reading is not a second health run');
    assert.equal(freshSlow.states.services, 'learning');
    assert.equal(freshSlow.notes.services, 'Needs 2 health check runs (has 1)');

    const off = d.runAll({ now: NOW, health: twoRuns, path, hourSeries: { cpu: 'not a series' } }, { detectors: { ...all, spike: { enabled: false, sensitivity: 3 } } });
    assert.deepEqual(off.closed, ['spike:']);
    assert.deepEqual(off.held, ['timeOfDay:'], 'a detector that failed keeps its incidents as they are');

    const pathOff = d.runAll({ now: NOW, health: twoRuns, path: pathOf([pathRun(5, 'down'), pathRun(0, 'down')]) }, { detectors: { ...all, path: { enabled: false, sensitivity: 3 } } });
    assert.deepEqual(pathOff.closed, ['path:'], 'switched off: its incidents close');
    assert.equal(pathOff.states.path, 'off');
    assert.ok(!pathOff.anomalies.some((a) => a.detector === 'path'));
});

test('runAll says which faults it could not judge (unread), so nobody takes a missing reading for a normal one', () => {
    const all = Object.fromEntries(d.DETECTOR_KEYS.map((key) => [key, { enabled: true, sensitivity: 3 }]));
    const day = (end) => minuteSeries(24 * 60, () => 10, end), slope = minuteSeries(40, () => 50);
    const look = (more) => d.runAll({ now: NOW, intervalSeconds: 60, ...more }, { detectors: all });
    const about = (seen, prefix) => seen.unread.filter((name) => name.startsWith(prefix)).sort();
    // the CPU was read a minute ago, the memory 20 minutes ago, the GPU never, and the disk has too few averages
    const seen = look({ samples: { cpu: day(NOW), memory: day(NOW - 20 * MINUTE), gpu: [] }, driftSeries: { memory: slope, disk: slope.slice(0, 2) } });
    assert.deepEqual(about(seen, 'spike:'), ['spike:high:gpu', 'spike:high:memory']);
    assert.equal(seen.states.spike, 'ok', 'one of them was judged');
    assert.deepEqual(about(seen, 'drift:'), ['drift:rising:disk']);
    const stopped = look({ samples: { cpu: day(NOW - 20 * MINUTE), memory: [], gpu: [] } });
    assert.deepEqual([stopped.states.spike, stopped.notes.spike], ['no-data', 'CPU: No CPU samples in the last 5 minutes']);
    assert.deepEqual(stopped.anomalies.filter((a) => a.detector === 'spike'), []);
    // the hour before it holds samples, this one has none yet
    const days = [0, 1, 2, 3, 4].flatMap((n) => minuteSeries(30, () => 10, NOW - n * 24 * 60 * MINUTE - (n ? 0 : 16 * MINUTE)));
    const hour = look({ hourSeries: { cpu: days.sort((a, b) => a.t - b.t), memory: [], gpu: [] } });
    assert.deepEqual([hour.states.timeOfDay, hour.notes.timeOfDay], ['no-data', 'CPU: No new CPU samples for this hour']);
    assert.deepEqual(about(hour, 'timeOfDay:'), ['timeOfDay:unusual:cpu', 'timeOfDay:unusual:gpu', 'timeOfDay:unusual:memory']);
    // tablets without a name, and logs without a history
    const names = (list) => about(look({ tablets: { devices: list } }), 'tablets:');
    assert.deepEqual([names([]), names([{ device_id: 'a1', name: '', seconds_ago: 5 }]), names([{ device_id: 'a1', name: 'Lobby', seconds_ago: 5 }])], [['tablets:'], ['tablets:'], []]);
    const logs = (historyHours, events = []) => about(look({ logs: { events, known: [], historyHours } }), 'logs:');
    assert.deepEqual([logs(0), logs(5), logs(30)], [['logs:'], ['logs:new:'], []]);
    // a detector that keeps its incidents open says so with held, not here
    assert.deepEqual(about(look({ health: { runs: [] } }), 'services:'), []);
});

test('runAll leaves the hardware readings to settle for 15 minutes after a start or a wake-up', () => {
    const all = Object.fromEntries(d.DETECTOR_KEYS.map((key) => [key, { enabled: true, sensitivity: 3 }]));
    const cpu = minuteSeries(24 * 60, (ago) => (ago <= 5 ? 90 : 10));
    const input = (awakeSeconds) => ({ now: NOW, intervalSeconds: 60, samples: { cpu, memory: [], gpu: [] }, awakeSeconds });

    const waking = d.runAll(input(4 * 60), { detectors: all });
    assert.deepEqual(waking.anomalies, [], 'the spike right after a wake-up is not an incident');
    assert.equal(waking.states.spike, 'muted');
    assert.equal(waking.states.timeOfDay, 'muted');
    assert.match(waking.notes.spike, /woke up 4 min ago; hardware readings are left to settle for 15 minutes/);
    assert.deepEqual(waking.held.filter((p) => p === 'spike:' || p === 'timeOfDay:').sort(), ['spike:', 'timeOfDay:']);

    const settled = d.runAll(input(d.SETTLE_SECONDS), { detectors: all });
    assert.deepEqual(settled.anomalies.map((a) => a.fingerprint), ['spike:high:cpu']);
    const unknown = d.runAll(input(null), { detectors: all });
    assert.deepEqual(unknown.anomalies.map((a) => a.fingerprint), ['spike:high:cpu'], 'no settle period when the awake time is unknown');
});

test('tablets: only the time the kiosk has been watched counts, so a night in hibernation is not an outage', () => {
    const devices = [{ device_id: 'a1', name: 'Lobby', seconds_ago: 15 * 3600 }];
    assert.deepEqual(d.detectTablets({ devices, now: NOW, sensitivity: 3, quiet: false, watchSeconds: 5 * 60 }), [], 'watched for 5 minutes only');
    const [late] = d.detectTablets({ devices, now: NOW, sensitivity: 3, quiet: false, watchSeconds: 11 * 60 });
    assert.equal(late.fingerprint, 'tablets:offline:a1');
    assert.match(late.title, /offline for 15 h/, 'the text keeps the real time since the last report');
    assert.equal(d.detectTablets({ devices, now: NOW, sensitivity: 3, quiet: false, watchSeconds: null }).length, 1, 'no cap when the watch time is unknown');

    const all = Object.fromEntries(d.DETECTOR_KEYS.map((key) => [key, { enabled: true, sensitivity: 3 }]));
    const early = d.runAll({ now: NOW, tablets: { devices }, watchSeconds: 5 * 60 }, { detectors: all });
    assert.equal(early.states.tablets, 'ok');
    assert.match(early.notes.tablets, /Watching again for 5 min: a tablet counts as offline after 10 quiet minutes/);
    assert.ok(early.held.includes('tablets:'), 'an open tablet incident is not closed while the watch time is too short to tell');
    const later = d.runAll({ now: NOW, tablets: { devices }, watchSeconds: 11 * 60 }, { detectors: all });
    assert.ok(!later.held.includes('tablets:'));
    assert.equal(later.anomalies.length, 1);
});

test('levels() gives the settings page the real number behind each of the 5 sensitivity steps of all 8 detectors', () => {
    const levels = d.levels();
    assert.deepEqual(Object.keys(levels), d.DETECTOR_KEYS);
    for (const [key, level] of Object.entries(levels)) {
        assert.equal(level.short.length, 5, `${key} has 5 steps`);
        if (level.long) assert.equal(level.long.length, 5);
        assert.match(level.sentence, /\{v\}/, `${key} has a sentence to put the number in`);
    }
    assert.deepEqual(levels.spike.short, [1, 2, 3, 4, 5].map((s) => `${d.K[s]}×`), 'straight from the tables the detectors use');
    assert.equal(levels.drift.short[4], `${d.H[5]}×`);
    assert.equal(levels.disk.long[0], `${d.D[1]} days`);
    assert.equal(levels.tablets.long[2], `${d.M[3]} minutes`);
    assert.equal(levels.logs.long[4], `${d.B[5]} errors`);
    assert.match(levels.spike.sentence, new RegExp(`CPU or GPU over ${d.FLOORS.cpu} %`));
    for (const key of ['spike', 'timeOfDay', 'drift']) assert.match(levels[key].sentence + (levels[key].long || [''])[0], /a quarter of the way to 100 % or at 95 %/, key);
    assert.deepEqual(levels.path.short, ['4 in 3 min', '3 in 2 min', '2 in 1 min', '2 in a row', '1 check']);
    assert.equal(levels.path.long[2], '2 checks in a row over at least 1 minute');
    assert.equal(levels.path.long[3], '2 checks in a row, even when Check again runs the second one at once');
    assert.equal(levels.path.long[4], 'once (the first failed check)');
});
// <Jun Kai end>
