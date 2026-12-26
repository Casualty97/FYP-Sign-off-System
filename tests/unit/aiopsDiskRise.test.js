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
const { diskOutlook, atNow } = require('../../backend/features/maintenance/predict');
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
const card = (world, open = true) => { page.set({ given: atNow(diskOutlook(world.disk.points, world.disk.totalGb), NOW), open }); return words(page.run('mtlDisk(given, open)')); };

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

test('beside an open incident the card leaves the rise out of its words, and says at which speed the disk fills now', () => {
    const tone = (world, open) => { page.set({ given: atNow(diskOutlook(world.disk.points, world.disk.totalGb), NOW), open }); return /data-s="(\w+)"/.exec(page.run('mtlDisk(given, open)'))[1]; };
    const steady = disk((h) => (h < 60 ? 82 : 78)), far = disk((h) => 80 - 0.2 * (h / 24)), last = 'The incident about the rise of disk use is still open, so the disk can be full sooner than this.';
    for (const [world, plain, open] of [[steady, 'The disk is not growing, apart from one jump.', 'Apart from the rise in the open incident, the disk is not growing.'], [far, 'Not expected to fill within 14 days.', 'Apart from the rise in the open incident, it is not expected to fill within 14 days.']]) {
        assert.ok(card(world, false).includes(plain) && !card(world, false).includes(last) && !card(world, false).includes('newest 24 hours'), card(world, false));
        // at 0.5 GB in 24 hours the speed says nothing, so only that the incident is open
        assert.ok(card(world).includes(open) && card(world).includes(last) && !card(world).includes(plain) && !card(world).includes('At that speed'), card(world));
        assert.deepEqual([tone(world, false), tone(world, true)], ['ok', 'warn']);
    }
    // the speed is only named while it is sooner than the forecast
    assert.doesNotMatch(card(disk((h) => 90 - 2 * (h / 24))), /At that speed|still open/);
    const weekly = disk((h) => 80 - 2 * ((h + 24) % 168) / 24);
    assert.match(card(weekly), /At that speed the disk would be full in about \d+ days\./);
    // the page finds the open incident itself
    page.set({ given: atNow(diskOutlook(far.disk.points, far.disk.totalGb), NOW) });
    const found = (rows) => { page.set({ rows }); return page.run('incidentsList = rows; mtlDisk(given)').includes('Apart from'); };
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
    assert.match(look(disk((h) => 86 - 0.5 * h, { days: 13 / 24 })).explanation, / At the speed of the newest 13 hours of these readings the disk would be full in about 1 day\.$/);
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
    assert.match(card(run), /Apart from the rise in the open incident, the disk is not growing\. .* About 10 GB came in the newest 24 hours of readings\. At that speed the disk would be full in about 5 days\..* The incident about the rise of disk use is still open, so the disk can be full sooner than this\./);
    assert.match(card(run, false), /The disk is not growing, apart from one jump\./);
    // so fast that the card says "right now"
    const now = disk((h) => 78 + 2 * Math.max(0, 6 - h));
    assert.deepEqual(alarms(now), LEVELS);
    assert.match(look(now, 1).explanation, / At the speed of the newest 3 hours of these readings the disk would be full in less than a day\.$/);
    assert.match(card(now), /The disk is filling up right now\./);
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
    assert.match(card(install(20)), /^45\.0 GB free on the disk Apart from the rise in the open incident, it is not expected to fill within 14 days\. .* At that speed the disk would be full in about 4 days\./);
    // the same files on a disk of half the size: the percent jumps, the GB do not
    const moved = disk((h) => 80 - slow(h));
    moved.series.forEach((p, i) => { if (i < 100) p.v /= 2; });
    assert.deepEqual(alarms(moved), []);
    assert.equal(look({ series: moved.series.map((p, i) => ({ ...p, v: i < 160 ? p.v / 2 : p.v })) }).detector, 'drift', 'the same percent with nothing else to go by');
});

// what the detection finds at the moment of a world, for the engine of the incidents
const detect = (world, sensitivity = 3) => detectors.runAll({ now: NOW, disk: world.disk, driftSeries: { memory: [], disk: world.series } }, { detectors: { ...Object.fromEntries(detectors.DETECTOR_KEYS.map((key) => [key, { enabled: false }])), drift: { enabled: true, sensitivity } } });

const told = (world, sensitivity) => { const { anomalies, held, calm } = detect(world, sensitivity); return [anomalies.map((a) => a.fingerprint), held, calm]; };
const RISE = 'drift:rising:disk', OPENS = [[RISE], [], []], HELD = [[], [RISE], []], CLOSES = [[], [], [RISE]];

test('the PC is off for a weekend: what goes on is found on Monday, and an open incident waits until it is known', () => {
    // on from 8 am to 6 pm on weekdays. NOW is a Thursday noon, so this Monday 8 am is 76 hours before it
    const office = (h) => { const at = new Date(NOW - h * HOUR + 8 * HOUR); return at.getUTCDay() % 6 > 0 && at.getUTCHours() >= 8 && at.getUTCHours() < 18; };
    // hours of work since the log started, up to h hours before NOW
    const since = (start) => { const sum = {}; for (let h = start, n = 0; h >= 0; h--) sum[h] = office(h) ? ++n : n; return (h) => (h > start ? 0 : sum[h]); };
    const at = (start, ago) => { const w = disk((h) => 76 + 0.8 * since(start)(h), { on: (h) => office(h) && h >= ago }); return { series: w.series, disk: w.disk }; };
    const look2 = (start, ago) => { const world = at(start, ago), was = NOW - ago * HOUR; const r = detectors.runAll({ now: was, disk: world.disk, driftSeries: { memory: [], disk: world.series } }, { detectors: { ...Object.fromEntries(detectors.DETECTOR_KEYS.map((key) => [key, { enabled: false }])), drift: { enabled: true, sensitivity: 3 } } }); return [r.anomalies.map((a) => a.fingerprint), r.held, r.calm]; };
    // a log from Friday 9 am: open on Friday, held on Monday at 8 and 9 am, and from then on Monday's own speed counts
    assert.deepEqual([139, 76, 75, 74, 73].map((ago) => look2(147, ago)), [OPENS, HELD, HELD, OPENS, OPENS]);
    // a log from Monday 9 am is found the same day
    assert.deepEqual(look2(75, 71), OPENS);
});

test('an incident only closes as not soon when nothing says that the disk fills up', () => {
    const log = (perHour, start) => (h) => perHour * Math.max(0, start - h);
    // space is freed while the log goes on: 5 % came off 8 hours ago, and 0.24 % an hour still come
    assert.deepEqual(told(disk((h) => 76 + log(0.24, 30)(h) + (h > 8 ? 0 : -5))), HELD);
    assert.deepEqual(told(disk((h) => 78 + log(0.24, 30)(h) + (h > 2 ? 0 : -5.5))), HELD, 'right after it nobody knows');
    // 0.8 % in the 8 hours since a clean up is 2.4 % a day
    assert.deepEqual(told(disk((h) => (h > 40 ? 72 : 80) + log(0.1, 20)(h) + (h > 8 ? 0 : -1.2))), HELD);
    // nearly full, and flat for 40 hours. The same rise to 84 % is over
    assert.deepEqual([92, 84].map((to) => told(disk((h) => (h > 40 ? 78 : to) - h / 200))), [HELD, CLOSES]);
    // 14 days are an alarm at this level, 17 are none, and in between nothing opens and nothing closes
    const steady = (perDay) => told(disk((h) => 80 - perDay * Math.min(h, 60) / 24));
    assert.deepEqual([1.6, 1.3, 0.9].map(steady), [OPENS, HELD, CLOSES]);
    // it grew for weeks and nothing came today: the forecast still says 16 days
    const weeks = disk((h) => 80 - 1.3 * Math.max(0, h - 24) / 24);
    assert.equal(atNow(diskOutlook(weeks.disk.points, 250), NOW).days, 16);
    assert.deepEqual(told(weeks), HELD);
    // nothing in the newest 24 hours but a start of something fast in the last three
    assert.deepEqual(told(disk((h) => 84 - (h > 40 ? 6 : 0) + log(0.24, 3)(h) - h / 1000)), HELD);
});

test('while the newest reading is too old nothing is known, so an open incident stays open', () => {
    const run = (h) => 78 + 0.2 * Math.max(0, 20 - h);
    assert.deepEqual(told(disk(run, { old: 27 })), HELD);
    assert.deepEqual([27, 25].map((old) => detect(disk(run, { old })).states.drift), ['no-data', 'ok']);
    assert.deepEqual(told(disk(run, { old: 25 })), OPENS);
    // after a week without a reading there is no rise to go by any more. Nothing is said about the speed then
    assert.deepEqual(told(disk(run, { old: 8 * 24 })), [[], [], []]);
    const none = detect({ series: [], disk: { points: [], totalGb: null } });
    assert.deepEqual([none.anomalies, none.held, none.calm, none.states.drift], [[], [], [], 'no-data']);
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

test('the steps and the settings say when a rise of the disk counts', () => {
    const steps = playbooks.helpFor({ detector: 'drift', kind: 'rising', subject: 'disk', severity: 'warn', evidence: { shape: 'climb' } }, { action: 'free-disk-space' }).steps.map((s) => s.text).join('\n');
    assert.match(steps, /can stay open for about a day after disk use stopped going up, and longer while the disk may be full soon or is 90 % full\./);
    const { long, sentence } = detectors.levels().drift;
    assert.equal(sentence.replace('{v}', long[2]), 'Alarms when memory or disk use stays above its usual level after a slow climb or a sudden rise: 5× its usual swing, added up over the averages (memory over 80 %, disk over 70 %). A rise of the disk only counts while it could fill the disk within 14 days.');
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
