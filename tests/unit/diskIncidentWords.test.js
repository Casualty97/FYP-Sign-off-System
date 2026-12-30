// Owner: Role 3, Jun Kai.
// An open incident about the disk says at every check what the pages say: its title, its text and its facts, also after the space
// was freed again. The fullest level, the severity and the words of the first find stay. All readings are made up.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const detectors = require('../../backend/features/aiops/detectors');
const { assembleInput } = require('../../backend/features/aiops/input');
const { memoryStore, createEngine } = require('../../backend/features/aiops/incidents');
const { diskOutlook, atNow, risen } = require('../../backend/features/maintenance/predict');
const { incidentPage } = require('./helpers/incidentPage');

const { factsOf } = vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/incidents.js'), 'utf8') + '\n;({ factsOf: incidentFacts })', { document: { addEventListener() {}, getElementById: () => null }, window: { addEventListener() {} }, localStorage: { getItem: () => null }, sessionStorage: { getItem: () => null }, console });
const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, RISE = 'drift:rising:disk';
const SAT = Date.parse('2026-12-12T00:00:00+08:00');
const off = Object.fromEntries(detectors.DETECTOR_KEYS.map((key) => [key, { enabled: false }]));

// the real engine over a made up disk, a check every 10 minutes. used(t): GB. look(open incidents, the answer of the pages, now) at each. on(t): the PC is on
async function play(used, { total, from, to, look, detect = detectors.runAll, on = () => true }) {
    const store = memoryStore(), conf = { enabled: true, intervalSeconds: 600, cooldownMinutes: 30, clearAfterMinutes: 10, detectors: { ...off, drift: { enabled: true, sensitivity: 3 }, disk: { enabled: true, sensitivity: 3 } } };
    let now = from, input = null;
    const engine = createEngine({ store, now: () => new Date(now), settings: () => conf, load: async () => input, detect });
    const hours = []; // the average of each hour, from 6 readings
    const add = (t) => { const start = Math.floor(t / HOUR) * HOUR, last = hours[hours.length - 1]; if (last && last.t === start) { last.sum += used(t); last.n++; } else hours.push({ t: start, sum: used(t), n: 1 }); };
    for (let t = from - 30 * DAY; t < from; t += 10 * MINUTE) add(t);
    for (; now <= to; now += 10 * MINUTE) {
        if (!on(now)) continue;
        add(now);
        const points = hours.filter((h) => h.t > now - 30 * DAY).map((h) => ({ t: h.t, v: Math.round(h.sum / h.n * 10) / 10 })), percent = Math.round(used(now) / total * 1000) / 10;
        input = assembleInput({ now, intervalSeconds: 60, rows: [], hourRows: [], memoryBuckets: [], diskBuckets: points.filter((p) => p.t > now - 7 * DAY).map((p) => ({ t: p.t, v: Math.round(p.v / total * 1000) / 10 })), diskPoints: points, totalGb: total, percent, readAt: now, runs: [], devices: [] });
        await engine.tick();
        const open = await store.listOpen(), answer = atNow(diskOutlook(points, total, now), now);
        await look(open, open.some((i) => i.fingerprint === RISE) ? risen(answer) : answer, now);
    }
    return { store, all: await store.list({}) };
}
const said = (incident) => (/full in (about \d+ (?:hours?|days?)|less than a day|more than 10 years)/.exec(incident.title) || /full in (about \d+ (?:hours?|days?)|less than a day|more than 10 years)/.exec(incident.explanation) || [])[1];
const dayOf = (now) => Math.floor((now - SAT) / DAY);

test('after a big file that was there for three hours no open incident keeps its hours', async () => {
    // 250 GB, 4 GB a day, 14 days left; 25 GB from Saturday 10:00 to 13:00
    const used = (t) => 193 + 4 * (t - SAT) / DAY + (t >= SAT + 10 * HOUR && t < SAT + 13 * HOUR ? 25 * Math.min(1, (t - SAT - 10 * HOUR) / (HOUR / 2)) : 0);
    const seen = new Set(), bad = [], severities = new Map();
    const { store, all } = await play(used, { total: 250, from: SAT + 9 * HOUR, to: SAT + 5.5 * DAY, look: (open, answer, now) => {
        for (const i of open) {
            const time = said(i);
            seen.add(i.fingerprint + ' day ' + dayOf(now));
            if (!time || time !== answer.left.text) bad.push(`${new Date(now + 8 * HOUR).toISOString().slice(5, 16)} ${i.title} | the pages: ${answer.left.text}`);
            if (i.detector === 'disk') assert.equal(i.evidence.fullIn, answer.left.text);
            severities.set(i.id, (severities.get(i.id) || []).concat(i.severity));
        }
    } });
    assert.ok(seen.has('disk:filling:- day 0') && seen.has('disk:filling:- day 5') && seen.has(RISE + ' day 0'), [...seen].join(', '));
    // one check later at most: the two incidents are looked at one after the other
    assert.ok(bad.length <= 2, `${bad.length} times, first: ${bad.slice(0, 3).join(' || ')}`);
    const filling = all.find((i) => i.fingerprint === 'disk:filling:-');
    assert.ok(filling.evidence.most >= 217, 'the fullest level is kept: ' + filling.evidence.most);
    assert.ok(filling.evidence.value < 217, 'and its number is the one of now: ' + filling.evidence.value);
    assert.equal(factsOf(filling)[0].hint, `86 % of 250 GB, at its fullest ${Math.round(filling.evidence.most)} GB`);
    assert.equal(factsOf({ ...filling, evidence: { ...filling.evidence, most: filling.evidence.value + 0.5 } })[0].hint, '86 % of 250 GB');
    assert.deepEqual([80, undefined].map((most) => factsOf({ detector: 'drift', status: 'open', evidence: { metric: 'disk', unit: '%', value: 75, most } })[0].value), ['80 %', '75 %']);
    // what was known then stays in the event. The playback of a past moment and the story of the incident file read it from there
    const events = await store.events(filling.id), first = events.find((e) => e.type === 'opened');
    assert.notEqual(first.detail.title, filling.title);
    const page = incidentPage(SAT + 6 * DAY);
    page.set({ inc: filling, events: events.map((e) => ({ ...e, at: new Date(e.at).toISOString() })) });
    const story = page.run('miFileSteps(inc, { events }).map((line) => line[2]).join(" | ")');
    assert.ok(story.includes(`Found it: ${first.detail.title}`), story);
});

test('the first moment of every incident has the number of that moment, or none when it was not kept', async () => {
    const store = memoryStore(); let found = [], now = SAT;
    const burst = (n) => ({ detector: 'logs', kind: 'burst', subject: null, fingerprint: 'logs:burst:-', severity: 'warn', title: `Server errors: ${n} in 5 minutes`, explanation: 'x', evidence: { value: n } });
    const engine = createEngine({ store, now: () => new Date(now), settings: () => ({ enabled: true, intervalSeconds: 60, cooldownMinutes: 30, clearAfterMinutes: 10 }), load: async () => ({}), detect: () => ({ anomalies: found }) });
    for (const n of [9, 27, 14]) { found = [burst(n)]; await engine.tick(); now += 60000; }
    const [incident] = await store.list({ status: 'all' }), events = await store.events(incident.id), page = incidentPage(now);
    const story = (inc, more = events) => { page.set({ inc, events: more }); return page.run('miFileSteps(inc, { events }).map((line) => line[2]).join(" | ")').split(' | ')[0]; };
    assert.equal(incident.title, 'Server errors: 27 in 5 minutes'); // the title of the incident is its worst moment
    assert.equal(story(incident), 'Found it: Server errors: 9 in 5 minutes');
    const bare = events.map((e) => ({ ...e, detail: {} })); // no title was kept
    assert.equal(story(incident, bare), 'Found it');
    assert.equal(story({ ...incident, title: 'Kiosk server down' }, bare), 'Found it: Kiosk server down');
    // an outage of the database is written down when it is over, and its title then has the length: nobody knew that at its beginning
    assert.equal(story({ ...incident, title: 'Database down for 3 minutes' }, [{ ...bare[0], detail: { title: 'Database down for 3 minutes', past: true } }]), 'The database stopped answering');
});

test('a disk over 90 % says the speed of the newest 24 hours too while the incident of its rise is open', async () => {
    // 1000 GB at 90 %, 0.5 GB a day. 24 GB come over Saturday, 1 GB each hour, and they go on
    const used = (t) => 900 + 0.5 * (t - SAT) / DAY + Math.max(0, (t - SAT - 10 * HOUR) / HOUR), leads = [], bad = [];
    await play(used, { total: 1000, from: SAT + 9 * HOUR, to: SAT + 30 * HOUR, look: (open, answer, now) => {
        if (answer.left.kind !== 'rise') return;
        const full = open.find((i) => i.fingerprint === 'disk:full:-');
        leads.push(now);
        if (said(full) !== answer.left.text) bad.push(`${full.title}. ${full.explanation} | the pages: ${answer.left.text}`);
    } });
    assert.ok(leads.length > 20, 'checks at which the 24 hours lead: ' + leads.length);
    assert.deepEqual(bad.slice(1, 3), []); // the first check asks before the other incident is open
});

test('a rise that the averages do not show any more is told by the time that is left, and it says when the newest hours brought little', () => {
    const ask = (used, total, totalGb = total) => {
        const points = Array.from({ length: 30 * 24 }, (_, i) => ({ t: SAT - (30 * 24 - i) * HOUR, v: Math.round(used((30 * 24 - i) / 24) * 10) / 10 })), series = points.slice(-7 * 24).map((p) => ({ t: p.t, v: p.v / total * 100 }));
        const now = SAT - 10 * MINUTE;
        return { page: { ...atNow(diskOutlook(points, total, now), now), points }, ...detectors.runAll({ now, disk: { points, totalGb, percent: series.at(-1).v, readAt: now }, driftSeries: { memory: [], disk: series } }, { detectors: { ...off, drift: { enabled: true, sensitivity: 3 } } }) };
    };
    // 4 GB a day, and 20 GB were cleaned up 2 days ago: the forecast still says that it is full within 14 days
    const cleaned = ask((d) => 235 - 4 * d + (d > 2 ? 20 : 0), 250), told = cleaned.says[RISE];
    assert.deepEqual([cleaned.anomalies, cleaned.still], [[], [RISE]]);
    assert.equal(told.title, `Disk may be full in ${cleaned.page.left.text}`);
    assert.match(told.explanation, /^The averages of disk use show no clear rise any more\. The newest one is \d\d(\.\d)? %\. /);
    assert.equal(told.evidence, undefined, 'the numbers of its rise stay');
    const resting = ask((d) => 235 - 4 * Math.max(d, 1) + (d > 2 ? 20 : 0), 250); // the same, and the last day brought nothing
    assert.deepEqual([resting.page.left.kind, resting.page.left.rise, resting.says[RISE].title], ['days', undefined, `Disk may be full in ${resting.page.left.text}`]);
    const little = / The newest 3 hours of these readings brought little more\./;
    assert.doesNotMatch(told.explanation, little);
    const steady = ask((d) => (d < 1 ? 235 - 3 * d : 236 - 4 * d), 250).anomalies[0]; // the last day a bit slower, so the forecast is sooner
    assert.match(steady.explanation, /may be full in about 4 days\.$/);
    assert.doesNotMatch(steady.explanation, little);
    // 5 GB are free and only the first half of the last day brought something: the title says that, not the 100 days of the forecast
    const nearly = ask((d) => 245 - 0.05 * d - 0.37 * Math.max(0, Math.min(1, 2 * d - 1)), 250);
    assert.equal(nearly.says[RISE].title, 'Disk use went up by less than 1 GB in 24 hours', nearly.page.left.text);
    // the same while the size of the disk is not known: in percent
    const bare = ask((d) => 96.5 - 0.01 * d - 0.35 * Math.max(0, Math.min(1, 2 * d - 1)), 100, null);
    assert.equal(bare.says[RISE].title, 'Disk use went up by less than 1 % in 24 hours');
    // a copy is told once: as not counted yet, and once its day is over as the jump that is no part of the growth
    const copied = (hoursAgo) => { const { page } = ask((d) => 460 - 0.2 * d - (d > hoursAgo / 24 ? 30 : 0), 500), full = detectors.detectDisk({ points: page.points, totalGb: 500, percent: 92, now: SAT - 10 * MINUTE }); return [page.lately.told, full.explanation]; };
    const [first, later] = [copied(5), copied(20)];
    assert.deepEqual([first[0], later[0]], [false, true]);
    assert.match(first[1], / 30 GB came in the last 24 hours\. That is not counted yet\.$/);
    assert.doesNotMatch(later[1], /not counted yet/);
    assert.match(later[1], /30 GB/);
});

test('after a long break a copy keeps the incident open with a true title, and its level is the one of the text', async () => {
    // 476 GB, 100 GB free. 40 GB come from 10:00 to 13:00, the PC is off from 20:00 on, and 20 GB come in the second hour after that
    for (const [perDay, days] of [[0, 8], [0.02, 10]]) {
        const back = SAT + days * DAY + 8 * HOUR, part = (t, from, hours) => Math.max(0, Math.min(1, (t - from) / (hours * HOUR)));
        const used = (t) => 376 + perDay * (t - SAT) / DAY + 40 * part(t, SAT + 10 * HOUR, 3) + 20 * part(t, back + HOUR, 1), titles = new Map(), bad = [];
        let fullest = 0;
        await play(used, { total: 476, from: SAT + 9 * HOUR, to: back + 2 * DAY, on: (t) => t < SAT + 20 * HOUR || t >= back, look: (open, answer, now) => {
            const rise = open.find((i) => i.fingerprint === RISE);
            if (!rise || now < back) return;
            titles.set(rise.title, (titles.get(rise.title) || 0) + 1);
            const level = Number((/The newest one is (\d+(?:\.\d)?) %/.exec(rise.explanation) || [])[1]), { value, most } = rise.evidence;
            fullest = Math.max(fullest, value);
            if (level && Math.abs(level - value) > 0.5) bad.push(`the text says ${level} %, the number ${value} %`);
            if (most !== undefined && most < fullest) bad.push(`at its fullest ${most} %, but it was ${fullest} %`);
            const time = /^Disk may be full in (?:about (\d+) days?|(.*))/.exec(rise.title);
            if (time && !(Number(time[1]) <= 30) && !/hour|less than a day/.test(time[2])) bad.push(`${rise.title} | the pages: ${answer.left.text}`);
        } });
        assert.ok(titles.get('Disk use went up by 20 GB in 24 hours') > 60, JSON.stringify([...titles]));
        assert.deepEqual([bad.length, bad.slice(0, 2)], [0, []]);
        assert.ok(fullest >= 91.5, String(fullest));
    }
});

test('new words of a disk incident are no new row under Recent activity', () => {
    const page = incidentPage(SAT + DAY), iso = (t) => new Date(t).toISOString(), row = (more) => ({ id: 7, fingerprint: RISE, detector: 'drift', kind: 'rising', subject: 'disk', severity: 'warn', status: 'open', title: 'Disk creeping up: 91 %, for 11 hours', opened_at: iso(SAT + DAY - HOUR), last_seen_at: iso(SAT + DAY), evidence: {}, ...more });
    const isNew = (...rows) => rows.map((r) => { page.set({ r }); page.run('incidentsList = [r]; incidentsLoadedAt = Date.now(); mi.html = new WeakMap(); mtPaintFeed();'); return page.parts['mt-feed-list'].innerHTML.includes('is-new'); });
    assert.deepEqual(isNew(row(), row({ title: 'Disk creeping up: 91 %, for 12 hours' }), row({ id: 8 })), [false, false, true]);
    assert.ok(page.parts['mt-feed-list'].innerHTML.includes('for 11 hours'));
    const memory = { subject: 'memory', fingerprint: 'drift:rising:memory' };
    assert.deepEqual(isNew(row({ id: 9, ...memory }), row({ id: 9, ...memory, title: 'Memory 95 %' })), [true, true]);
});

test('an incident about memory keeps the words and the numbers of its worst moment', async () => {
    const store = memoryStore(), of = (value) => ({ detector: 'drift', kind: 'rising', subject: 'memory', fingerprint: 'drift:rising:memory', severity: 'warn', title: `Memory ${value} %`, explanation: `It is ${value} %.`, evidence: { value } });
    let value = 90;
    const engine = createEngine({ store, now: () => new Date(SAT), settings: () => ({ enabled: true }), load: async () => ({}), detect: () => ({ anomalies: [of(value)], state: 'ok' }) });
    for (value of [90, 95, 85]) await engine.tick();
    const [open] = await store.listOpen();
    assert.deepEqual([open.title, open.evidence], ['Memory 95 %', { value: 95 }]);
});

test('an incident that only stays open is told by the pages as well, and one that is as before is not written again', async () => {
    // 476 GB, 0.3 GB a day; 60 GB come from Saturday 10:00 to 16:00 and stay
    const used = (t) => 350 + 0.3 * (t - SAT) / DAY + 60 * Math.max(0, Math.min(1, (t - SAT - 10 * HOUR) / (6 * HOUR)));
    const bad = [], stays = [];
    let found = [];
    const detect = (input, conf) => { const out = detectors.runAll(input, conf); found = out.anomalies.map((a) => a.fingerprint); return out; };
    await play(used, { total: 476, from: SAT + 9 * HOUR, to: SAT + 3 * DAY, detect, look: (open, answer, now) => {
        const rise = open.find((i) => i.fingerprint === RISE);
        if (!rise) return;
        if (!found.includes(RISE)) stays.push(now);
        if (said(rise) !== answer.left.text) bad.push(`${new Date(now + 8 * HOUR).toISOString().slice(5, 16)} ${rise.explanation.slice(-150)} | the pages: ${answer.left.text}`);
        assert.ok((rise.evidence.most ?? rise.evidence.value) >= rise.evidence.value);
    } });
    assert.ok(stays.length > 60, 'checks without an alarm: ' + stays.length);
    assert.deepEqual(bad.slice(0, 2), []);

    const store = memoryStore(), row = { state: 'ok', still: [RISE] }, words = { title: 'Disk use is 80 %', explanation: 'As before.', evidence: { value: 80 } };
    let writes = 0, all = 0, now = SAT, anomalies = [{ detector: 'drift', kind: 'rising', subject: 'disk', fingerprint: RISE, severity: 'warn', ...words }], says = { [RISE]: words };
    const engine = createEngine({ store: { ...store, update: (id, fields) => { all++; if (fields.title) writes++; return store.update(id, fields); } }, now: () => new Date(now), settings: () => ({ enabled: true }), load: async () => ({}), detect: () => ({ anomalies, says, ...row }) });
    const checks = async (n) => { for (let i = 0; i < n; i++) await engine.tick(); const [i] = await store.listOpen(); return [writes, i.title, i.evidence.value, i.evidence.most]; };
    assert.deepEqual(await checks(3), [0, 'Disk use is 80 %', 80, undefined]);
    anomalies = [];
    assert.deepEqual(await checks(3), [0, 'Disk use is 80 %', 80, undefined], 'also when it only stays');
    says = { [RISE]: { ...words, title: 'Disk use is 70 %', evidence: { value: 70, shape: 'climb' } } };
    assert.deepEqual(await checks(3), [1, 'Disk use is 70 %', 70, 80]);
    // the first hours after a long break: nothing is found and nothing is seen again, but the words are the ones of now
    const seen = (await store.listOpen())[0].last_seen_at;
    says = { [RISE]: { title: 'Disk may be full in about 9 days', explanation: 'Too few.' } };
    Object.assign(row, { still: [], held: [RISE] });
    now += DAY;
    all = 0;
    assert.deepEqual(await checks(2), [2, 'Disk may be full in about 9 days', 70, 80]);
    assert.deepEqual([(await store.listOpen())[0].last_seen_at, all], [seen, 1]);
    // the words name a level of their own: it is the number of now, and the fullest one when it is. The other facts stay
    says = { [RISE]: { title: 'Disk may be full in about 5 days', explanation: 'Too few. The newest one is 85 %.', value: 85 } };
    assert.deepEqual(await checks(2), [3, 'Disk may be full in about 5 days', 85, 85]);
    assert.equal((await store.listOpen())[0].evidence.shape, 'climb');
    says[RISE].value = 85.4; // the text says 85 % for both
    assert.deepEqual(await checks(2), [4, 'Disk may be full in about 5 days', 85.4, 85.4]);
});
// <Jun Kai end>
