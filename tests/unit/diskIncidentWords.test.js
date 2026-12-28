// Owner: Role 3, Jun Kai.
// An open incident about the disk says at every check what the pages say: its title, its text and its facts, also after the space
// was freed again. The fullest level, the severity and the words of the first find stay. All readings are made up.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const detectors = require('../../backend/features/aiops/detectors');
const { assembleInput } = require('../../backend/features/aiops/input');
const { memoryStore, createEngine } = require('../../backend/features/aiops/incidents');
const { diskOutlook, atNow, risen } = require('../../backend/features/maintenance/predict');
const { incidentPage } = require('./helpers/incidentPage');

const MINUTE = 60000, HOUR = 60 * MINUTE, DAY = 24 * HOUR, RISE = 'drift:rising:disk';
const SAT = Date.parse('2026-12-12T00:00:00+08:00');
const off = Object.fromEntries(detectors.DETECTOR_KEYS.map((key) => [key, { enabled: false }]));

// the real engine over a made up disk, a check every 10 minutes. used(t): GB. look(open incidents, the answer of the pages, now) at each
async function play(used, { total, from, to, look, detect = detectors.runAll }) {
    const store = memoryStore(), conf = { enabled: true, intervalSeconds: 600, cooldownMinutes: 30, clearAfterMinutes: 10, detectors: { ...off, drift: { enabled: true, sensitivity: 3 }, disk: { enabled: true, sensitivity: 3 } } };
    let now = from, input = null;
    const engine = createEngine({ store, now: () => new Date(now), settings: () => conf, load: async () => input, detect });
    const hours = []; // the average of each hour, from 6 readings
    const add = (t) => { const start = Math.floor(t / HOUR) * HOUR, last = hours[hours.length - 1]; if (last && last.t === start) { last.sum += used(t); last.n++; } else hours.push({ t: start, sum: used(t), n: 1 }); };
    for (let t = from - 30 * DAY; t < from; t += 10 * MINUTE) add(t);
    for (; now <= to; now += 10 * MINUTE) {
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
    // what was known then stays in the event. The playback of a past moment and the story of the incident file read it from there
    const events = await store.events(filling.id), first = events.find((e) => e.type === 'opened');
    assert.notEqual(first.detail.title, filling.title);
    const page = incidentPage(SAT + 6 * DAY);
    page.set({ inc: filling, events: events.map((e) => ({ ...e, at: new Date(e.at).toISOString() })) });
    const story = page.run('miFileSteps(inc, { events }).map((line) => line[2]).join(" | ")');
    assert.ok(story.includes(`Found it: ${first.detail.title}`), story);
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
    let writes = 0, anomalies = [{ detector: 'drift', kind: 'rising', subject: 'disk', fingerprint: RISE, severity: 'warn', ...words }], says = { [RISE]: words };
    const engine = createEngine({ store: { ...store, update: (id, fields) => { if (fields.title) writes++; return store.update(id, fields); } }, now: () => new Date(SAT), settings: () => ({ enabled: true }), load: async () => ({}), detect: () => ({ anomalies, says, ...row }) });
    const checks = async (n) => { for (let i = 0; i < n; i++) await engine.tick(); const [i] = await store.listOpen(); return [writes, i.title, i.evidence.value, i.evidence.most]; };
    assert.deepEqual(await checks(3), [0, 'Disk use is 80 %', 80, undefined]);
    anomalies = [];
    assert.deepEqual(await checks(3), [0, 'Disk use is 80 %', 80, undefined], 'also when it only stays');
    says = { [RISE]: { ...words, title: 'Disk use is 70 %', evidence: { value: 70 } } };
    assert.deepEqual(await checks(3), [1, 'Disk use is 70 %', 70, 80]);
});
// <Jun Kai end>
