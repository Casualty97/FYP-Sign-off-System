// Owner: Role 3, Jun Kai.
// Unit tests for the incident engine behind anomaly detection: the memory store, a fake clock and planted anomalies,
// plus the SQL store against a fake db that records its statements. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const incidents = require('../../backend/features/aiops/incidents');

const START = Date.parse('2026-11-11T02:00:00Z');
const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
const at = (offsetMs) => new Date(START + offsetMs).toISOString();

const anomaly = (over = {}) => {
    const detector = over.detector || 'spike';
    const kind = over.kind || 'cpu';
    const subject = over.subject === undefined ? null : over.subject;
    return {
        detector, kind, subject,
        fingerprint: `${detector}:${kind}:${subject || '-'}`,
        severity: 'warn',
        title: 'CPU far above the last 24 hours',
        explanation: 'CPU at 91 %; the usual for the last 24 hours is 12 %.',
        evidence: { metric: 'cpu', value: 91, baseline: 12, z: 5.1, unit: '%', points: [{ t: START, v: 91 }] },
        ...over
    };
};

// an engine on the memory store with a clock the test moves and anomalies the test plants; more: other createEngine options
function setup(overrides = {}, more = {}) {
    let t = START;
    const settings = { enabled: true, cooldownMinutes: 30, clearAfterMinutes: 10, ...overrides };
    const store = incidents.memoryStore();
    const calls = { load: 0, detect: 0 };
    const audits = [];
    let planted = [];
    let extra = {};
    const engine = incidents.createEngine({
        store,
        now: () => new Date(t),
        settings: () => settings,
        load: async () => { calls.load++; return { fake: true }; },
        detect: (input, current) => {
            calls.detect++;
            assert.equal(input.fake, true, 'detect gets what load returned');
            assert.equal(current, settings, 'detect gets the settings of this tick');
            return { anomalies: planted, states: { spike: 'ok' }, notes: { spike: 'fine' }, ...extra };
        },
        audit: (action, by, id) => audits.push({ action, by, id }),
        ...more
    });
    return {
        engine, store, settings, calls, audits,
        plant: (...list) => { planted = list; },
        also: (more) => { extra = more; },
        advance: (ms) => { t += ms; }
    };
}

// one incident straight into the store, for the list and prune tests
const seed = (store, fields) => store.insert({
    fingerprint: 'spike:cpu:-', detector: 'spike', kind: 'cpu', subject: null, severity: 'warn', status: 'open',
    title: 'CPU high', explanation: null, evidence: null, opened_at: at(0), last_seen_at: at(0), occurrences: 1, ...fields
});

test('tick opens one incident per new fingerprint and writes the opened event', async () => {
    const { engine, store, plant } = setup();
    plant(anomaly(), anomaly({ kind: 'memory', severity: 'critical' }), anomaly({ kind: 'memory', severity: 'warn' }));
    const result = await engine.tick();
    assert.equal(result.skipped, null);
    assert.equal(result.at, at(0));
    assert.deepEqual([result.anomalies, result.opened, result.merged, result.resolved], [3, 2, 0, 0]);
    assert.deepEqual(result.states, { spike: 'ok' });
    assert.deepEqual(result.notes, { spike: 'fine' });

    const open = await store.list({ status: 'open' });
    assert.equal(open.length, 2, 'the two memory anomalies share a fingerprint');
    assert.equal(open.find((i) => i.kind === 'memory').severity, 'critical', 'the highest severity wins inside one tick');
    const cpu = open.find((i) => i.kind === 'cpu');
    assert.equal(cpu.fingerprint, 'spike:cpu:-');
    assert.equal(cpu.status, 'open');
    assert.equal(cpu.occurrences, 1);
    assert.equal(cpu.opened_at, at(0));
    assert.equal(cpu.last_seen_at, at(0));
    assert.equal(cpu.title, 'CPU far above the last 24 hours');
    assert.deepEqual(cpu.evidence, anomaly().evidence);
    assert.deepEqual([cpu.acknowledged_at, cpu.acknowledged_by, cpu.resolved_at, cpu.resolved_by, cpu.resolve_note, cpu.verdict], [null, null, null, null, null, null]);
    assert.deepEqual((await store.events(cpu.id)).map((e) => [e.type, e.detail, e.at]), [['opened', { severity: 'warn', title: 'CPU far above the last 24 hours' }, at(0)]]);
});

test('an unknown severity counts as warn and long titles, subjects and fingerprints are cut', async () => {
    const { engine, store, plant } = setup();
    plant(anomaly({ severity: 'huge', title: 'x'.repeat(250), subject: 'y'.repeat(150), fingerprint: 'spike:cpu:' + 'y'.repeat(150) }));
    await engine.tick();
    const [incident] = await store.list();
    assert.equal(incident.severity, 'warn');
    assert.equal(incident.title.length, 200);
    assert.equal(incident.subject.length, 120);
    assert.equal(incident.fingerprint.length, 120);
});

test('the same fingerprint next tick merges, with a seen event every 10 minutes at most', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    advance(MINUTE);
    const result = await engine.tick();
    assert.deepEqual([result.opened, result.merged, result.resolved], [0, 1, 0]);
    let open = await store.list();
    assert.equal(open.length, 1, 'no second incident');
    assert.equal(open[0].occurrences, 2);
    assert.equal(open[0].opened_at, at(0));
    assert.equal(open[0].last_seen_at, at(MINUTE));
    assert.deepEqual((await store.events(open[0].id)).map((e) => e.type), ['opened'], 'no seen event one minute after opening');

    for (let minute = 2; minute <= 20; minute++) {
        advance(MINUTE);
        await engine.tick();
    }
    open = await store.list();
    assert.equal(open[0].occurrences, 21);
    const seen = (await store.events(open[0].id)).filter((e) => e.type === 'seen');
    assert.deepEqual(seen.map((e) => e.at), [at(10 * MINUTE), at(20 * MINUTE)]);
    assert.deepEqual(seen[0].detail, { occurrences: 11, value: 91 });

    // after the first hour: once an hour
    for (let minute = 21; minute <= 200; minute++) {
        advance(MINUTE);
        await engine.tick();
    }
    const later = (await store.events(open[0].id)).filter((e) => e.type === 'seen').map((e) => e.at);
    assert.deepEqual(later, [at(10 * MINUTE), at(20 * MINUTE), at(30 * MINUTE), at(40 * MINUTE), at(50 * MINUTE), at(110 * MINUTE), at(170 * MINUTE)]);
});

test('an incident that stays open for years gets fewer seen events the older it is, also when the server restarts every day', async () => {
    const HOUR = 60 * MINUTE, DAY = 24 * HOUR;
    let clock = START;
    const store = incidents.memoryStore();
    const server = () => incidents.createEngine({ store, detect: () => ({ anomalies: [anomaly()], detectors: {} }), now: () => new Date(clock), settings: () => ({ enabled: true, clearAfterMinutes: 10 }), load: () => ({}) });
    let engine = server();
    const counts = {};
    for (const [until, step] of [[DAY, 10 * MINUTE], [1000 * DAY, HOUR]]) for (; clock - START < until; clock += step) {
        if ((clock - START) % DAY === 0) { counts[(clock - START) / DAY] = (await store.events(1)).filter((e) => e.type === 'seen').length; engine = server(); }
        await engine.tick();
    }
    const [row] = await store.list();
    assert.deepEqual([row.status, row.last_seen_at], ['open', new Date(clock - HOUR).toISOString()], 'the page takes the last time and the count from the incident itself');
    assert.equal(row.occurrences, 144 + 999 * 24);
    assert.ok(counts[1] >= 26 && counts[1] <= 30, `day 1: ${counts[1]}`);
    assert.ok(counts[30] - counts[1] <= 24 * Math.log(30) + 5, `day 30: ${counts[30]}`);
    assert.ok(counts[365] <= 190 && counts[999] <= 215, `day 365: ${counts[365]}, day 999: ${counts[999]}`);
    // and it is still written, so the timeline does not stop
    assert.ok(counts[999] > counts[365] && counts[365] > counts[30], JSON.stringify([counts[30], counts[365], counts[999]]));
});

test('a restart of the server adds no seen event of its own', async () => {
    const { store, plant } = setup();
    let clock = START;
    const tick = () => incidents.createEngine({ store, detect: () => ({ anomalies: [anomaly()], detectors: {} }), now: () => new Date(clock), settings: () => ({ enabled: true, clearAfterMinutes: 10 }), load: () => ({}) }).tick();
    plant(anomaly());
    for (let i = 0; i < 30; i++) { await tick(); clock += MINUTE; }
    assert.deepEqual((await store.events(1)).map((e) => e.type), ['opened'], 'a restart before every check');
    clock += 3 * 60 * MINUTE;
    await tick();
    assert.deepEqual((await store.events(1)).map((e) => e.type), ['opened', 'seen'], 'nothing was seen for hours, so this one is worth a line');
});

test('severity goes up with a severity event and never comes down', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly({ severity: 'warn' }));
    await engine.tick();
    plant(anomaly({ severity: 'critical' }));
    advance(MINUTE);
    await engine.tick();
    let [incident] = await store.list();
    assert.equal(incident.severity, 'critical');
    assert.deepEqual((await store.events(incident.id)).map((e) => [e.type, e.detail]), [['opened', { severity: 'warn', title: 'CPU far above the last 24 hours' }], ['severity', { from: 'warn', to: 'critical', title: 'CPU far above the last 24 hours' }]]);

    plant(anomaly({ severity: 'info' }));
    advance(MINUTE);
    await engine.tick();
    [incident] = await store.list();
    assert.equal(incident.severity, 'critical');
    assert.equal((await store.events(incident.id)).filter((e) => e.type === 'severity').length, 1);
});

test('the engine tells whether the newest check still found the fault of an open incident, did not find it, or did not look', async () => {
    const { engine, store, plant, also, advance, settings } = setup();
    const next = async (minutes = 1) => { advance(minutes * MINUTE); await engine.tick(); };
    const look = async () => { const open = await store.list(); return open.length ? engine.lookOf(open[0]) : 'closed'; };
    plant(anomaly());
    await engine.tick();
    assert.equal(await look(), 'found', 'opened just now');
    plant();
    await next();
    assert.equal(await look(), 'gone', 'not found, and still open');
    plant(anomaly());
    await next();
    assert.equal(await look(), 'found', 'it is back');
    // the newest check still finds something of it, but not enough for an alarm
    plant();
    also({ still: ['spike:cpu:-'] });
    await next(4);
    await next(4);
    assert.equal(await look(), 'found', 'still there');
    // nothing looks at it, for example in quiet hours: the last look counts for five minutes, then nobody knows
    also({ held: ['spike:'] });
    await next(5);
    assert.equal(await look(), 'found');
    await next(1);
    assert.equal(await look(), 'old', 'held for longer');
    also({});
    await next();
    assert.equal(await look(), 'gone');
    // held right after that: the last look did not find it, which counts for five minutes too
    also({ held: ['spike:'] });
    await next(5);
    assert.equal(await look(), 'gone');
    await next(1);
    assert.equal(await look(), 'old');
    // the detection is switched off
    also({});
    plant(anomaly());
    await next();
    settings.enabled = false;
    await next(5);
    assert.equal(await look(), 'found');
    await next(1);
    assert.equal(await look(), 'old', 'switched off');
    settings.enabled = true;
    plant(anomaly());
    await next();
    assert.equal(await look(), 'found');
    plant();
    await next(9);
    assert.equal(await look(), 'gone');
    await next();
    assert.equal(await look(), 'closed');
});

test('a check that could not judge a fault does not say that it is gone, and the incident closes as before', async () => {
    const { engine, store, plant, also, advance } = setup();
    const next = async (minutes = 1) => { advance(minutes * MINUTE); await engine.tick(); };
    const look = async () => { const open = await store.list(); return open.length ? engine.lookOf(open[0]) : 'closed'; };
    plant(anomaly());
    await engine.tick();
    plant();
    also({ unread: ['spike:cpu'] });
    await next();
    assert.equal(await look(), 'found', 'found a minute ago, and nobody could look since');
    await next(5);
    assert.equal(await look(), 'old');
    also({ unread: ['spike:memory'] });
    await next();
    assert.equal(await look(), 'gone', 'another reading is missing, this one was judged');
    also({ unread: ['spike:'] });
    await next();
    assert.equal(await look(), 'gone', 'the look before it still counts');
    await next(2);
    assert.equal(await look(), 'closed', 'ten minutes after it was last found');
});

test('the last look counts until the next one, also when the checks are ten minutes apart', async () => {
    const { engine, store, plant, also, advance, settings } = setup({ intervalSeconds: 600 });
    plant(anomaly());
    await engine.tick();
    const [row] = await store.list();
    advance(15 * MINUTE);
    assert.equal(engine.lookOf(row), 'found');
    advance(1000);
    assert.equal(engine.lookOf(row), 'old');
    // a shorter time between the checks counts from the next check on, and never less than five minutes
    settings.intervalSeconds = 30;
    also({ held: ['spike:'] });
    await engine.tick();
    assert.equal(engine.lookOf({ ...row, last_seen_at: new Date(START + 15 * MINUTE + 1000 - 5 * MINUTE).toISOString() }), 'found');
    assert.equal(engine.lookOf({ ...row, last_seen_at: new Date(START + 15 * MINUTE - 5 * MINUTE).toISOString() }), 'old');
});

test('of two looks the later one counts, also when the check that found the fault again could not finish', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    plant();
    advance(MINUTE);
    await engine.tick();
    const [row] = await store.list();
    assert.equal(engine.lookOf(row), 'gone');
    // the next check found it and wrote that down, and then failed before its end
    advance(MINUTE);
    assert.equal(engine.lookOf({ ...row, last_seen_at: new Date(START + 2 * MINUTE).toISOString() }), 'found');
    assert.equal(engine.lookOf(row), 'gone');
});

test('a restart of the server keeps the last look at an open incident for five minutes', async () => {
    const { engine, store, plant } = setup();
    plant(anomaly());
    await engine.tick();
    const [row] = await store.list();
    // the new process has not looked yet
    let t = START;
    const again = incidents.createEngine({ store, detect: () => ({ anomalies: [] }), load: async () => ({}), now: () => new Date(t), settings: () => ({ enabled: true }) });
    t += 5 * MINUTE;
    assert.equal(again.lookOf(row), 'found');
    t += 1000;
    assert.equal(again.lookOf(row), 'old', 'a server that was off for longer');
    t = START - 6 * MINUTE;
    assert.equal(again.lookOf(row), 'old', 'the clock was set back');
    assert.equal(again.lookOf({ ...row, last_seen_at: null }), 'old', 'no time');
});

test('a check that fails says nothing about an open incident', async () => {
    let fail = false;
    const { engine, store, plant, advance } = setup({}, { load: async () => { if (fail) throw new Error('no reading'); return { fake: true }; } });
    plant(anomaly());
    await engine.tick();
    plant();
    advance(MINUTE);
    await engine.tick();
    const [row] = await store.list();
    assert.equal(engine.lookOf(row), 'gone');
    fail = true;
    advance(6 * MINUTE);
    await assert.rejects(engine.tick(), /no reading/);
    assert.equal(engine.lookOf(row), 'old', 'not "gone" from the check before');
});

test('nothing looks for the fault of an incident that a person opened as a test', async () => {
    const { engine, store, advance } = setup();
    await engine.openTest('someone', 'cpu');
    advance(MINUTE);
    await engine.tick();
    const open = await store.list();
    assert.equal(open.length, 1);
    assert.equal(engine.lookOf(open[0]), null);
});

test('only a fault of something a sign off needs counts for the sentence at the top of the Maintenance page', () => {
    const says = (detector, kind, subject = null) => incidents.touchesSignOff({ detector, kind, subject });
    const yes = [['path', 'down', 'questions'], ['tablets', 'offline', 'tab-1'], ['tablets', 'all-offline'], ['disk', 'full'], ['disk', 'filling'], ['services', 'down', 'database'], ['services', 'down', 'email'], ['services', 'slow', 'database']];
    const no = [['spike', 'high', 'cpu'], ['timeOfDay', 'unusual', 'memory'], ['drift', 'rising', 'memory'], ['logs', 'unusual', 'error'], ['services', 'restarted', 'admin'], ['services', 'put-back', 'app'], ['test', 'test']];
    for (const one of yes) assert.equal(says(...one), true, one.join(' '));
    for (const one of no) assert.equal(says(...one), false, one.join(' '));
    assert.equal(incidents.touchesSignOff(null), false);
});

test('an anomaly that stops is auto-resolved after clearAfterMinutes', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    plant();
    advance(9 * MINUTE);
    let result = await engine.tick();
    assert.equal(result.resolved, 0);
    assert.equal((await store.list()).length, 1, 'still open before the clear time');

    advance(MINUTE);
    result = await engine.tick();
    assert.equal(result.resolved, 1);
    assert.equal((await store.list()).length, 0);
    const [incident] = await store.list({ status: 'resolved' });
    assert.equal(incident.status, 'resolved');
    assert.equal(incident.resolved_by, 'auto');
    assert.equal(incident.resolved_at, at(10 * MINUTE));
    assert.equal(incident.resolve_note, null);
    const events = await store.events(incident.id);
    assert.deepEqual([events.at(-1).type, events.at(-1).detail], ['resolved', { auto: true }]);
});

test('an anomaly back within the cooldown reopens the same incident and keeps the verdict', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    const [opened] = await store.list();
    await engine.setVerdict(opened.id, 'correct', 'systemadmin');
    plant();
    advance(10 * MINUTE);
    await engine.tick();
    assert.equal((await store.get(opened.id)).status, 'resolved');

    advance(5 * MINUTE);
    plant(anomaly({ severity: 'critical' }));
    const result = await engine.tick();
    assert.deepEqual([result.opened, result.merged], [1, 0]);
    const open = await store.list();
    assert.equal(open.length, 1);
    const incident = open[0];
    assert.equal(incident.id, opened.id, 'the same incident, not a new one');
    assert.equal(incident.status, 'open');
    assert.deepEqual([incident.resolved_at, incident.resolved_by, incident.resolve_note], [null, null, null]);
    assert.equal(incident.verdict, 'correct');
    assert.equal(incident.verdict_by, 'systemadmin');
    assert.equal(incident.occurrences, 2);
    assert.equal(incident.severity, 'critical');
    assert.equal(incident.last_seen_at, at(15 * MINUTE));
    const events = await store.events(incident.id);
    assert.deepEqual([events.at(-1).type, events.at(-1).detail], ['reopened', { severity: 'critical', title: 'CPU far above the last 24 hours' }]);
    assert.equal((await store.list({ status: 'resolved' })).length, 0);
});

test('onOpen runs once for each new or reopened incident, never for a merge, and the check does not wait for it', async () => {
    const calls = [];
    let release;
    const waiting = new Promise((resolve) => { release = resolve; });
    const { engine, store, plant, advance } = setup({}, { onOpen: (id, found, when) => { calls.push([id, found.fingerprint, when]); return waiting; } });
    plant(anomaly());
    const first = await engine.tick();
    assert.equal(first.opened, 1, 'the tick finished while onOpen was still waiting');
    const [incident] = await store.list();
    assert.deepEqual(calls, [[incident.id, 'spike:cpu:-', at(0)]]);

    advance(MINUTE);
    await engine.tick();
    assert.equal(calls.length, 1, 'a merge is not an opening');

    plant();
    advance(10 * MINUTE);
    await engine.tick();
    advance(5 * MINUTE);
    plant(anomaly());
    await engine.tick();
    assert.deepEqual(calls[1], [incident.id, 'spike:cpu:-', at(16 * MINUTE)], 'a reopened incident passes its own id');
    release();
});

test('an onOpen that fails or throws is logged and never stops the check', async () => {
    const warned = [];
    const original = console.warn;
    console.warn = (line) => warned.push(String(line));
    try {
        let n = 0;
        const { engine, store, plant } = setup({}, {
            onOpen: () => {
                n++;
                if (n === 1) throw new Error('reader broke');
                return Promise.reject(new Error('store broke'));
            }
        });
        plant(anomaly(), anomaly({ detector: 'drift', kind: 'rising', subject: 'memory' }));
        const result = await engine.tick();
        assert.equal(result.opened, 2);
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal((await store.list()).length, 2);
        assert.equal(warned.length, 2);
        assert.match(warned[0], /after opening incident \d+: reader broke/);
        assert.match(warned[1], /after opening incident \d+: store broke/);
    } finally {
        console.warn = original;
    }
});

test('a mail incident takes the newest answer of the check, because its steps follow from it', async () => {
    const { engine, store, plant, advance } = setup();
    const mail = (summary, over = {}) => anomaly({ detector: 'services', kind: 'down', subject: 'email', title: 'Mail login failing', explanation: summary, evidence: { summary }, ...over });
    const now = async (one) => { plant(one); await engine.tick(); advance(5 * MINUTE); return (await store.list({}))[0]; };
    assert.deepEqual((await now(mail('Cannot reach the mail server'))).evidence, { summary: 'Cannot reach the mail server' });
    const next = await now(mail('Cannot log in to the mail server'));
    assert.deepEqual([next.evidence.summary, next.explanation, next.occurrences], ['Cannot log in to the mail server', 'Cannot log in to the mail server', 2]);
    assert.equal((await now(mail('x', { evidence: {} }))).evidence.summary, 'Cannot log in to the mail server', 'an answer without words changes nothing');
    // a refused sign in stays known when a later answer is about the network, whatever comes after that
    const net = await now(mail('Cannot reach the mail server'));
    assert.deepEqual(net.evidence, { summary: 'Cannot reach the mail server', refused: true });
    assert.equal((await now(mail('The mail server asks to try again later'))).evidence.refused, true);
    // every other incident keeps the facts of its opening
    const db = setup();
    for (const summary of ['first', 'second']) { db.plant(anomaly({ detector: 'services', kind: 'down', subject: 'database', evidence: { summary } })); await db.engine.tick(); db.advance(5 * MINUTE); }
    assert.equal((await db.store.list({}))[0].evidence.summary, 'first');
});

test('the incident shows the worst state seen: a higher value or severity replaces the text, a lower one does not', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    advance(MINUTE);
    plant(anomaly({ title: 'CPU at 97 %', explanation: 'worse', evidence: { metric: 'cpu', value: 97, unit: '%' } }));
    await engine.tick();
    let [incident] = await store.list();
    assert.deepEqual([incident.title, incident.explanation, incident.evidence.value], ['CPU at 97 %', 'worse', 97]);

    advance(MINUTE);
    plant(anomaly({ title: 'CPU at 70 %', explanation: 'easing', evidence: { metric: 'cpu', value: 70, unit: '%' } }));
    await engine.tick();
    [incident] = await store.list();
    assert.deepEqual([incident.title, incident.evidence.value, incident.occurrences], ['CPU at 97 %', 97, 3], 'a lower reading keeps the worst one on show');

    advance(MINUTE);
    plant(anomaly({ severity: 'critical', title: 'CPU at 65 %, now critical', explanation: 'raised', evidence: { metric: 'cpu', value: 65, unit: '%' } }));
    await engine.tick();
    [incident] = await store.list();
    assert.deepEqual([incident.severity, incident.title], ['critical', 'CPU at 65 %, now critical'], 'a higher severity always brings its own text');
    assert.equal((await store.events(incident.id))[0].detail.title, 'CPU far above the last 24 hours', 'the timeline keeps the first title');
});

test('a reopened incident takes the text and the severity of the new episode', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly({ severity: 'critical', title: 'CPU at 99 %', evidence: { metric: 'cpu', value: 99, unit: '%' } }));
    await engine.tick();
    plant();
    advance(10 * MINUTE);
    await engine.tick();
    advance(5 * MINUTE);
    plant(anomaly({ severity: 'warn', title: 'CPU at 75 %', explanation: 'second episode', evidence: { metric: 'cpu', value: 75, unit: '%' } }));
    await engine.tick();
    const [incident] = await store.list();
    assert.deepEqual([incident.status, incident.severity, incident.title, incident.explanation, incident.evidence.value], ['open', 'warn', 'CPU at 75 %', 'second episode', 75]);
});

test('held incidents stay open while nothing looks at them; incidents of a switched-off detector close at once', async () => {
    const { engine, store, plant, also, advance } = setup();
    plant(anomaly(), anomaly({ detector: 'tablets', kind: 'offline', subject: 'tab-1' }), anomaly({ detector: 'disk', kind: 'full' }));
    await engine.tick();
    assert.equal((await store.list()).length, 3);

    // quiet hours: the tablets detector did not look, the others report nothing
    plant();
    also({ held: ['tablets:'] });
    advance(11 * MINUTE);
    let result = await engine.tick();
    assert.equal(result.resolved, 2, 'spike and disk went back to normal');
    let open = await store.list();
    assert.deepEqual(open.map((i) => i.fingerprint), ['tablets:offline:tab-1'], 'the held incident is neither resolved nor touched');
    assert.equal(open[0].last_seen_at, at(0));

    // still held hours later
    advance(8 * 60 * MINUTE);
    result = await engine.tick();
    assert.equal(result.resolved, 0);

    // the detector looks again and the tablet is back: the normal rule closes it
    also({});
    advance(MINUTE);
    result = await engine.tick();
    assert.equal(result.resolved, 1);
    const tablet = (await store.list({ status: 'resolved' })).find((i) => i.detector === 'tablets');
    assert.deepEqual((await store.events(tablet.id)).at(-1).detail, { auto: true });

    // a detector that is switched off: its open incident closes at once, with the reason
    plant(anomaly());
    advance(60 * MINUTE);
    await engine.tick();
    plant();
    also({ closed: ['spike:'], held: ['spike:'] });
    advance(MINUTE);
    result = await engine.tick();
    assert.equal(result.resolved, 1, 'no wait for clearAfterMinutes');
    const spike = (await store.list({ status: 'resolved' }))[0];
    assert.equal(spike.resolved_by, 'auto');
    assert.deepEqual((await store.events(spike.id)).at(-1).detail, { auto: true, reason: 'detector-off' });
});

test('an incident whose fault the newest check still finds stays open and counts as seen', async () => {
    const { engine, store, plant, also, advance } = setup();
    plant(anomaly({ detector: 'services', kind: 'slow', subject: 'database' }), anomaly());
    await engine.tick();
    plant();
    also({ still: ['services:slow:database'], held: ['services:'] });
    for (let i = 0; i < 3; i++) { advance(11 * MINUTE); await engine.tick(); }
    const [open, ...more] = await store.list();
    assert.deepEqual([open.fingerprint, more.length, open.occurrences], ['services:slow:database', 0, 1]);
    assert.equal(open.last_seen_at, at(33 * MINUTE), 'so its closing tells the last time it was slow');
    also({ still: [], held: [] });
    advance(9 * MINUTE); await engine.tick();
    assert.equal((await store.list()).length, 1, 'quiet for 9 minutes');
    advance(MINUTE); await engine.tick();
    assert.equal((await store.list()).length, 0);
    // a detector that is switched off closes its incidents, whatever its last check found
    plant(anomaly({ detector: 'services', kind: 'slow', subject: 'database' }));
    advance(MINUTE); await engine.tick();
    assert.equal((await store.list()).length, 1);
    plant();
    also({ still: ['services:slow:database'], closed: ['services:'] });
    advance(MINUTE); await engine.tick();
    assert.equal((await store.list()).length, 0);
});

test('a false alarm stays quiet while the newest check still finds its fault', async () => {
    const { engine, store, plant, also, advance } = setup();
    const slow = anomaly({ detector: 'services', kind: 'slow', subject: 'database' });
    plant(slow);
    await engine.tick();
    const [first] = await store.list();
    await engine.setVerdict(first.id, 'false-alarm', 'systemadmin');
    plant();
    also({ still: ['services:slow:database'] });
    for (let i = 0; i < 6; i++) { advance(11 * MINUTE); await engine.tick(); }
    also({});
    plant(slow);
    advance(MINUTE);
    assert.equal((await engine.tick()).quiet, 1, 'after 66 minutes with a slow answer now and then');
    assert.equal((await store.list({ status: 'all' })).length, 1);
});

test('a held test incident still resolves itself after 10 minutes', async () => {
    const { engine, store, also, advance } = setup();
    await engine.openTest('systemadmin');
    also({ held: ['test:'], closed: ['test:'] });
    advance(9 * MINUTE);
    assert.equal((await engine.tick()).resolved, 0);
    advance(MINUTE);
    assert.equal((await engine.tick()).resolved, 1);
    assert.equal((await store.list()).length, 0);
});

test('after the cooldown a returning anomaly is a new incident', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    const [first] = await store.list();
    plant();
    advance(10 * MINUTE);
    await engine.tick();
    advance(31 * MINUTE);
    plant(anomaly());
    const result = await engine.tick();
    assert.equal(result.opened, 1);
    const all = await store.list({ status: 'all' });
    assert.equal(all.length, 2);
    assert.equal(all[0].status, 'open');
    assert.notEqual(all[0].id, first.id);
    assert.equal(all[1].id, first.id);
    assert.equal(all[1].status, 'resolved');
});

test('nothing runs while anomaly detection is off, and the settings are read again on every tick', async () => {
    const { engine, store, settings, calls, plant } = setup({ enabled: false });
    plant(anomaly());
    const result = await engine.tick();
    assert.deepEqual(result, { skipped: 'disabled', at: at(0), anomalies: 0, opened: 0, merged: 0, resolved: 0, quiet: 0, states: {}, notes: {} });
    assert.deepEqual(calls, { load: 0, detect: 0 });
    assert.equal((await store.list({ status: 'all' })).length, 0);

    settings.enabled = true;
    const next = await engine.tick();
    assert.equal(next.skipped, null);
    assert.equal(next.opened, 1);
    assert.deepEqual(calls, { load: 1, detect: 1 });
});

test('a tick that starts while one is running shares that run', async () => {
    const { engine, store, calls, plant } = setup();
    plant(anomaly());
    const first = engine.tick();
    const second = engine.tick();
    assert.equal(first, second);
    await first;
    assert.equal(calls.load, 1);
    assert.equal((await store.list()).length, 1);
});

test('acknowledge, resolve and verdict move the incident along and are audited once each', async () => {
    const { engine, store, audits, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    const [opened] = await store.list();

    advance(MINUTE);
    let incident = await engine.acknowledge(opened.id, 'systemadmin');
    assert.equal(incident.status, 'acknowledged');
    assert.equal(incident.acknowledged_by, 'systemadmin');
    assert.equal(incident.acknowledged_at, at(MINUTE));
    assert.deepEqual(await engine.acknowledge(opened.id, 'other'), incident, 'acknowledging again changes nothing');
    assert.equal(audits.length, 1);

    advance(MINUTE);
    incident = await engine.resolve(opened.id, 'systemadmin', '  Rebooted the PC ' + 'x'.repeat(600));
    assert.equal(incident.status, 'resolved');
    assert.equal(incident.resolved_by, 'systemadmin');
    assert.equal(incident.resolved_at, at(2 * MINUTE));
    assert.equal(incident.resolve_note.length, 500);
    assert.ok(incident.resolve_note.startsWith('Rebooted the PC'));
    assert.deepEqual(await engine.resolve(opened.id, 'other', 'again'), incident, 'resolving again changes nothing');
    assert.deepEqual(await engine.acknowledge(opened.id, 'other'), incident, 'a resolved incident is not acknowledged');
    assert.equal(audits.length, 2);

    advance(MINUTE);
    incident = await engine.setVerdict(opened.id, 'false-alarm', 'systemadmin');
    assert.equal(incident.verdict, 'false-alarm');
    assert.equal(incident.verdict_by, 'systemadmin');
    assert.equal(incident.verdict_at, at(3 * MINUTE));

    assert.deepEqual(audits, [
        { action: 'AIOPS_INCIDENT_ACKNOWLEDGE', by: 'systemadmin', id: opened.id },
        { action: 'AIOPS_INCIDENT_RESOLVE', by: 'systemadmin', id: opened.id },
        { action: 'AIOPS_INCIDENT_VERDICT', by: 'systemadmin', id: opened.id }
    ]);
    assert.deepEqual((await store.events(opened.id)).map((e) => [e.type, e.detail]), [
        ['opened', { severity: 'warn', title: 'CPU far above the last 24 hours' }],
        ['acknowledged', { by: 'systemadmin' }],
        ['resolved', { by: 'systemadmin', note: incident.resolve_note }],
        ['verdict', { by: 'systemadmin', verdict: 'false-alarm' }]
    ]);

    assert.equal(await engine.acknowledge(999, 'systemadmin'), null);
    assert.equal(await engine.resolve(999, 'systemadmin', 'x'), null);
    assert.equal(await engine.setVerdict(999, 'correct', 'systemadmin'), null);
    assert.equal(audits.length, 3, 'nothing is audited for an unknown id');
});

test('a resolve without a note stores null and an open incident can be resolved straight away', async () => {
    const { engine, store, plant } = setup();
    plant(anomaly());
    await engine.tick();
    const [opened] = await store.list();
    const incident = await engine.resolve(opened.id, 'systemadmin', '   ');
    assert.equal(incident.status, 'resolved');
    assert.equal(incident.resolve_note, null);
    assert.equal(incident.acknowledged_at, null);
});

test('a verdict outside the three allowed values is refused with status 400', async () => {
    const { engine, store, audits, plant } = setup();
    plant(anomaly());
    await engine.tick();
    const [opened] = await store.list();
    await assert.rejects(() => engine.setVerdict(opened.id, 'meh', 'systemadmin'), (error) => error.status === 400 && /correct, not-useful or false-alarm/.test(error.message));
    await assert.rejects(() => engine.setVerdict(opened.id, undefined, 'systemadmin'), (error) => error.status === 400);
    assert.equal((await store.get(opened.id)).verdict, null);
    assert.equal((await store.events(opened.id)).length, 1);
    assert.equal(audits.length, 0);
});

test('openTest opens a CPU incident with made up numbers (the default kind) that resolves itself after 10 minutes whatever clearAfterMinutes says', async () => {
    const { engine, store, audits, advance } = setup({ clearAfterMinutes: 120 });
    const incident = await engine.openTest('systemadmin');
    assert.deepEqual([incident.detector, incident.kind, incident.subject, incident.severity, incident.status], ['spike', 'high', 'cpu', 'warn', 'open']);
    assert.equal(incident.title, 'CPU at 82 %, far above the usual 31 %');
    assert.ok(incident.explanation.startsWith('Test opened by systemadmin: the numbers are made up, and it closes by itself after 10 minutes. CPU use averaged 82 %'));
    assert.ok(incident.evidence.value > incident.evidence.baseline, 'it reads above its usual level, like a real spike');
    assert.ok(incident.fingerprint.startsWith('test:cpu:'));
    assert.equal(incident.evidence.test, true);
    assert.equal(incident.evidence.unit, '%');
    assert.equal(incident.evidence.points.length, 60);
    assert.ok(incident.evidence.points.every((p) => Number.isFinite(p.t) && Number.isFinite(p.v)));
    assert.equal(incident.evidence.points.at(-1).t, START);
    assert.equal(incident.opened_at, at(0));
    assert.deepEqual(audits, [{ action: 'AIOPS_TEST_INCIDENT', by: 'systemadmin', id: incident.id }]);
    assert.deepEqual((await store.events(incident.id)).map((e) => [e.type, e.detail]), [['opened', { by: 'systemadmin', test: true, severity: 'warn' }]]);

    const second = await engine.openTest('systemadmin');
    assert.notEqual(second.fingerprint, incident.fingerprint, 'every test incident is its own');

    advance(9 * MINUTE);
    let result = await engine.tick();
    assert.equal(result.resolved, 0);
    advance(MINUTE);
    result = await engine.tick();
    assert.equal(result.resolved, 2);
    const resolved = await store.get(incident.id);
    assert.equal(resolved.status, 'resolved');
    assert.equal(resolved.resolved_by, 'auto');
    assert.equal(resolved.resolved_at, at(10 * MINUTE));
});

test('a short clearAfterMinutes does not close a test incident early', async () => {
    const { engine, store, advance } = setup({ clearAfterMinutes: 1 });
    const incident = await engine.openTest('systemadmin');
    advance(5 * MINUTE);
    await engine.tick();
    assert.equal((await store.get(incident.id)).status, 'open');
    advance(5 * MINUTE);
    await engine.tick();
    assert.equal((await store.get(incident.id)).status, 'resolved');
});

test('list puts open before acknowledged, newest first, then resolved by resolve time, and clamps the limit', async () => {
    const store = incidents.memoryStore();
    const a = await seed(store, { last_seen_at: at(MINUTE) });
    const b = await seed(store, { status: 'acknowledged', acknowledged_at: at(5 * MINUTE), acknowledged_by: 'systemadmin', last_seen_at: at(5 * MINUTE) });
    const c = await seed(store, { last_seen_at: at(3 * MINUTE) });
    const d = await seed(store, { status: 'resolved', resolved_at: at(2 * MINUTE), resolved_by: 'auto' });
    const e = await seed(store, { status: 'resolved', resolved_at: at(4 * MINUTE), resolved_by: 'auto' });
    const ids = (rows) => rows.map((row) => row.id);
    assert.deepEqual(ids(await store.list()), [c, a, b]);
    assert.deepEqual(ids(await store.list({ status: 'open' })), [c, a, b]);
    assert.deepEqual(ids(await store.listOpen()), [c, a, b]);
    assert.deepEqual(ids(await store.list({ status: 'resolved' })), [e, d]);
    assert.deepEqual(ids(await store.list({ status: 'all' })), [c, a, b, e, d]);
    assert.deepEqual(ids(await store.list({ status: 'all', limit: 2 })), [c, a]);
    assert.equal((await store.findResolvedSince('spike:cpu:-', START + 3 * MINUTE)).id, e, 'the most recent resolved one');
    assert.equal(await store.findResolvedSince('spike:cpu:-', START + 5 * MINUTE), null);
    assert.equal((await store.findResolvedSince('spike:cpu:-', START + 3 * MINUTE, at(9 * MINUTE))).id, e, 'none began then, so the one that closed last');
    await store.update(d, { evidence: { value: 91 } });
    await store.update(e, { evidence: { since: at(MINUTE) } });
    assert.equal((await store.findResolvedSince('spike:cpu:-', START)).id, e, 'no start was asked for');

    for (let i = 0; i < 510; i++) await seed(store, { status: 'resolved', resolved_at: at(-i * MINUTE), resolved_by: 'auto' });
    assert.equal((await store.list({ status: 'resolved' })).length, 50, 'default limit');
    assert.equal((await store.list({ status: 'resolved', limit: 'abc' })).length, 50);
    assert.equal((await store.list({ status: 'resolved', limit: 9999 })).length, 500, 'maximum limit');
    assert.equal((await store.list({ status: 'resolved', limit: 3 })).length, 3);
});

test('prune removes old resolved incidents and their events but keeps open and recent ones', async () => {
    const store = incidents.memoryStore();
    const old = await seed(store, { status: 'resolved', resolved_at: at(-100 * DAY), resolved_by: 'auto' });
    const recent = await seed(store, { status: 'resolved', resolved_at: at(-DAY), resolved_by: 'auto' });
    const open = await seed(store, {});
    await store.addEvent(old, 'opened', { severity: 'warn' }, at(-101 * DAY));
    await store.addEvent(old, 'resolved', { auto: true }, at(-100 * DAY));
    await store.addEvent(recent, 'opened', { severity: 'warn' }, at(-DAY));
    await store.addEvent(open, 'opened', { severity: 'warn' }, at(0));
    assert.equal(await store.prune(START - 90 * DAY), 1);
    assert.deepEqual((await store.list({ status: 'all' })).map((row) => row.id), [open, recent]);
    assert.deepEqual(await store.events(old), []);
    assert.equal((await store.events(recent)).length, 1);
    assert.equal((await store.events(open)).length, 1);
    assert.equal(await store.get(old), null);
});

test('the memory store hands out copies and takes Dates or ISO strings', async () => {
    const store = incidents.memoryStore();
    const id = await store.insert({ fingerprint: 'f', detector: 'spike', kind: 'cpu', severity: 'warn', title: 't', evidence: { value: 1 }, opened_at: new Date(START), last_seen_at: at(0) });
    const row = await store.get(id);
    assert.equal(row.opened_at, at(0));
    assert.equal(row.occurrences, 1);
    row.evidence.value = 99;
    row.status = 'resolved';
    const again = await store.get(id);
    assert.equal(again.evidence.value, 1);
    assert.equal(again.status, 'open');
    assert.equal(await store.get('abc'), null);
    assert.equal(await store.update('abc', { status: 'resolved' }), false);
});

test('sqlStore writes Dates and JSON strings and reads ISO strings and objects back', async () => {
    const calls = [];
    const evidence = { metric: 'cpu', value: 91, points: [{ t: START, v: 91 }] };
    const row = {
        id: 7, fingerprint: 'spike:cpu:-', detector: 'spike', kind: 'cpu', subject: null, severity: 'warn', status: 'open', title: 'CPU high',
        explanation: 'x', evidence: JSON.stringify(evidence), opened_at: new Date(START), last_seen_at: new Date(START + MINUTE),
        acknowledged_at: null, acknowledged_by: null, resolved_at: null, resolved_by: null, resolve_note: null,
        verdict: null, verdict_by: null, verdict_at: null, occurrences: 3
    };
    const db = {
        run(sql, params, cb) { calls.push({ fn: 'run', sql, params }); cb.call({ lastID: 7, changes: 1 }, null); },
        get(sql, params, cb) { calls.push({ fn: 'get', sql, params }); cb(null, sql.includes('WHERE id = ?') ? row : null); },
        all(sql, params, cb) {
            calls.push({ fn: 'all', sql, params });
            cb(null, sql.includes('incident_events') ? [{ id: 1, incident_id: 7, at: new Date(START), type: 'opened', detail: '{"severity":"warn"}' }] : [row]);
        }
    };
    const store = incidents.sqlStore(db);

    const id = await store.insert({ fingerprint: 'spike:cpu:-', detector: 'spike', kind: 'cpu', subject: null, severity: 'warn', status: 'open', title: 'CPU high', explanation: 'x', evidence, opened_at: at(0), last_seen_at: at(0), occurrences: 1 });
    assert.equal(id, 7);
    const insert = calls.pop();
    assert.match(insert.sql, /^INSERT INTO incidents \(fingerprint, detector, kind, subject, severity, status, title, explanation, evidence, opened_at, last_seen_at, acknowledged_at, acknowledged_by, resolved_at, resolved_by, resolve_note, verdict, verdict_by, verdict_at, occurrences\) VALUES \((\?, ){19}\?\)$/);
    assert.equal(insert.params.length, 20);
    assert.equal(insert.params[8], JSON.stringify(evidence), 'evidence goes in as a JSON string');
    assert.ok(insert.params[9] instanceof Date, 'opened_at goes in as a Date');
    assert.equal(insert.params[9].getTime(), START);
    assert.equal(insert.params[11], null);
    assert.equal(insert.params[19], 1);

    const got = await store.get('7');
    assert.deepEqual(calls.pop().params, [7], 'a string id from the route becomes a number');
    assert.equal(got.id, 7);
    assert.equal(got.opened_at, at(0));
    assert.equal(got.last_seen_at, at(MINUTE));
    assert.equal(got.acknowledged_at, null);
    assert.deepEqual(got.evidence, evidence, 'a JSON string from the db comes back parsed');
    assert.equal(got.occurrences, 3);
    assert.equal(await store.get('abc'), null);
    assert.equal(calls.length, 0, 'a bad id never reaches the db');

    assert.deepEqual(await store.events(7), [{ id: 1, incident_id: 7, at: at(0), type: 'opened', detail: { severity: 'warn' } }]);
    assert.match(calls.pop().sql, /ORDER BY at ASC, id ASC$/);

    await store.addEvent(7, 'seen', { occurrences: 2 }, at(MINUTE));
    const event = calls.pop();
    assert.match(event.sql, /^INSERT INTO incident_events \(incident_id, at, type, detail\) VALUES \(\?, \?, \?, \?\)$/);
    assert.deepEqual([event.params[0], event.params[1].getTime(), event.params[2], event.params[3]], [7, START + MINUTE, 'seen', '{"occurrences":2}']);

    assert.equal(await store.update(7, { status: 'acknowledged', acknowledged_at: at(MINUTE), acknowledged_by: 'systemadmin', bogus: 1 }), true);
    const update = calls.pop();
    assert.equal(update.sql, 'UPDATE incidents SET status = ?, acknowledged_at = ?, acknowledged_by = ? WHERE id = ?');
    assert.deepEqual([update.params[0], update.params[1].getTime(), update.params[2], update.params[3]], ['acknowledged', START + MINUTE, 'systemadmin', 7]);
    assert.equal(await store.update(7, { bogus: 1 }), false);

    assert.equal((await store.findResolvedSince('spike:cpu:-', START)).id, 7);
    const since = calls.pop();
    assert.match(since.sql, /WHERE fingerprint = \? AND status = 'resolved' AND resolved_at >= \? ORDER BY resolved_at DESC, id DESC LIMIT \?$/);
    assert.equal(since.params[2], 1);
    assert.equal(since.params[0], 'spike:cpu:-');
    assert.equal(since.params[1].getTime(), START);
    // the one that began at the given time comes before the one that closed last
    const closed = [{ ...row, id: 9 }, { ...row, id: 8, evidence: JSON.stringify({ since: at(MINUTE) }) }];
    const past = incidents.sqlStore({ all(sql, params, cb) { cb(null, closed.slice(0, params[2])); } });
    assert.deepEqual([(await past.findResolvedSince('x', START)).id, (await past.findResolvedSince('x', START, at(MINUTE))).id, (await past.findResolvedSince('x', START, at(0))).id], [9, 8, 9]);
    closed.length = 0;
    assert.equal(await past.findResolvedSince('x', START, at(MINUTE)), null);

    assert.equal((await store.listQuiet(START)).length, 1);
    const quietQuery = calls.pop();
    assert.match(quietQuery.sql, /WHERE status = 'resolved' AND last_seen_at >= \? AND verdict = 'false-alarm' ORDER BY last_seen_at DESC, id DESC LIMIT \?$/);
    assert.deepEqual([quietQuery.params[0].getTime(), quietQuery.params[1]], [START, 500]);

    assert.equal((await store.list({ status: 'all', limit: 9999 })).length, 2);
    const resolvedQuery = calls.pop();
    const openQuery = calls.pop();
    assert.match(openQuery.sql, /WHERE status IN \('open', 'acknowledged'\) ORDER BY CASE WHEN status = 'open' THEN 0 ELSE 1 END, last_seen_at DESC, id DESC LIMIT \?$/);
    assert.deepEqual(openQuery.params, [500], 'the limit is clamped to 500');
    assert.match(resolvedQuery.sql, /WHERE status = 'resolved' ORDER BY resolved_at DESC, id DESC LIMIT \?$/);
    assert.deepEqual(resolvedQuery.params, [499]);
    await store.listOpen();
    assert.doesNotMatch(calls.pop().sql, /LIMIT/);
    await store.list();
    assert.deepEqual(calls.pop().params, [50], 'default limit');

    assert.equal(await store.prune(START), 1);
    const deleteIncidents = calls.pop();
    const deleteEvents = calls.pop();
    assert.match(deleteEvents.sql, /^DELETE FROM incident_events WHERE incident_id IN \(SELECT id FROM incidents WHERE status = 'resolved' AND resolved_at < \?\)$/);
    assert.match(deleteIncidents.sql, /^DELETE FROM incidents WHERE status = 'resolved' AND resolved_at < \?$/);
    assert.equal(deleteIncidents.params[0].getTime(), START);
});

test('sqlStore marks a missing table so the routes can answer 503', async () => {
    const missing = () => Object.assign(new Error('Table incidents does not exist'), { code: 'ER_NO_SUCH_TABLE' });
    const db = {
        run(sql, params, cb) { cb.call({ lastID: null, changes: 0 }, missing()); },
        get(sql, params, cb) { cb(missing(), null); },
        all(sql, params, cb) { cb(missing(), null); }
    };
    const store = incidents.sqlStore(db);
    await assert.rejects(() => store.listOpen(), (error) => error.missingTable === true && error.code === 'ER_NO_SUCH_TABLE');
    await assert.rejects(() => store.get(1), (error) => error.missingTable === true);
    await assert.rejects(() => store.insert({ fingerprint: 'f', detector: 'd', kind: 'k', title: 't', opened_at: at(0), last_seen_at: at(0) }), (error) => error.missingTable === true);
    const other = incidents.sqlStore({ all(sql, params, cb) { cb(new Error('lost connection'), null); } });
    await assert.rejects(() => other.listOpen(), (error) => error.missingTable === undefined);
});
test('a database outage is saved as one incident that is already over, with the times it began and ended', async () => {
    const s = setup();
    const id = await s.engine.recordOutage({
        since: START, until: START + 21 * MINUTE, lastFailedAt: START + 20 * MINUTE, failures: 21, code: 'ECONNREFUSED',
        message: 'connect ECONNREFUSED 127.0.0.1:3306', endKnown: true, pathFailures: 4
    });
    const row = await s.store.get(id);
    assert.equal(row.fingerprint, incidents.OUTAGE_FINGERPRINT);
    assert.deepEqual([row.detector, row.kind, row.subject, row.severity, row.status, row.resolved_by, row.occurrences], ['services', 'down', 'database', 'critical', 'resolved', 'auto', 1]);
    assert.deepEqual([row.opened_at, row.last_seen_at, row.resolved_at], [at(0), at(20 * MINUTE), at(21 * MINUTE)]);
    assert.equal(row.title, 'Database down for 21 minutes');
    assert.match(row.explanation, /from 10:00 am to 10:21 am Singapore time \(21 failed checks\)\./);
    assert.match(row.explanation, /could not save its test row 4 times/);
    assert.match(row.explanation, /Last error: connect ECONNREFUSED 127\.0\.0\.1:3306$/);
    const e = row.evidence;
    assert.deepEqual([e.status, e.runs, e.minutes, e.since, e.until, e.endKnown, e.pathFailures], ['down', 21, 21, at(0), at(21 * MINUTE), true, 4]);
    assert.deepEqual((await s.store.events(id)).map((ev) => [ev.type, ev.at, ev.detail.past || ev.detail.reason]), [['opened', at(0), true], ['resolved', at(21 * MINUTE), 'database-back']]);
    assert.equal(s.calls.load, 0, 'no check ran for it');

    // the PC went to sleep during the outage, so the time the database answered again is not known
    const asleep = await s.store.get(await s.engine.recordOutage({ since: START + 2 * DAY, until: START + 2 * DAY + 5 * MINUTE, lastFailedAt: START + 2 * DAY + 5 * MINUTE, failures: 6, endKnown: false }));
    assert.equal(asleep.title, 'Database down (last failed check 10:05 am)');
    assert.match(asleep.explanation, /The last failed check was at 10:05 am, then the server stopped or the PC went to sleep/);
    assert.doesNotMatch(asleep.explanation, /test row|Last error/, 'no path failures and no message, so no sentence for them');
    assert.equal(await s.engine.recordOutage({ since: START, until: START - MINUTE }), null, 'an end before the start is refused');
    assert.equal(await s.engine.recordOutage(null), null);
});

test('two times that are not on the same day in Singapore each get their date, and a long outage is told in hours', async () => {
    const HOUR = 60 * MINUTE, s = setup();
    const outage = async (since, until, more = {}) => s.store.get(await s.engine.recordOutage({ since, until, lastFailedAt: until - MINUTE, failures: 9, endKnown: true, ...more }));
    // START is 10:00 am on 11 Nov 2026 in Singapore, 2:00 am in UTC
    const long = await outage(START, START + 26 * HOUR);
    assert.match(long.explanation, / from 10:00 am on 11 Nov 2026 to 12:00 pm on 12 Nov 2026 Singapore time \(9 failed checks\)\./);
    assert.equal(long.title, 'Database down for 26 hours');
    assert.equal(long.evidence.minutes, 1560);
    // over midnight in Singapore: short, but not on one day
    const night = START + 13.9 * HOUR + 7 * 24 * HOUR;
    const over = await outage(night, night + 12 * MINUTE);
    assert.equal(over.title, 'Database down for 12 minutes');
    assert.match(over.explanation, / from 11:54 pm on 18 Nov 2026 to 12:06 am on 19 Nov 2026 Singapore time /);
    // the same day in Singapore over midnight in UTC, and 24 hours apart to the minute
    const morning = START + 21.5 * HOUR + 9 * 24 * HOUR;
    assert.match((await outage(morning, morning + HOUR)).explanation, / from 7:30 am to 8:30 am Singapore time /);
    const day = await outage(START + 20 * 24 * HOUR, START + 21 * 24 * HOUR);
    assert.match(day.explanation, / from 10:00 am on 1 Dec 2026 to 10:00 am on 2 Dec 2026 Singapore time /);
    // the end is not known: the last failed check is the second time
    const lost = await outage(START + 30 * 24 * HOUR, START + 32 * 24 * HOUR, { endKnown: false });
    assert.equal(lost.title, 'Database down (last failed check 9:59 am on 13 Dec 2026)');
    assert.match(lost.explanation, / from 10:00 am on 11 Dec 2026 Singapore time\. The last failed check was at 9:59 am on 13 Dec 2026, then /);
    for (const [minutes, text] of [[120, '120 minutes'], [121, '2 hours 1 minute'], [185, '3 hours 5 minutes'], [180, '3 hours']]) {
        const since = START + 40 * 24 * HOUR + minutes * 24 * HOUR;
        assert.equal((await outage(since, since + minutes * MINUTE)).title, `Database down for ${text}`);
    }
    // the times are cut to the minute, so the length is the one between the two times that are shown
    for (const [from, seconds, text, shown] of [[0, 3576, '59 minutes', '10:00 am to 10:59 am'], [0, 7236, '120 minutes', '10:00 am to 12:00 pm'], [50, 7230, '2 hours 1 minute', '10:00 am to 12:01 pm'], [50, 70, '2 minutes', '10:00 am to 10:02 am'], [10, 30, 'less than a minute', '10:00 am to 10:00 am'], [40, 59, 'less than a minute', '10:00 am to 10:01 am'], [40, 60, '1 minute', '10:00 am to 10:01 am']]) {
        const since = START + 300 * DAY + seconds * DAY + from * 1000, row = await outage(since, since + seconds * 1000);
        assert.deepEqual([row.title, row.evidence.minutes === Math.max(1, Math.floor((from + seconds) / 60))], [`Database down for ${text}`, true]);
        assert.ok(row.explanation.includes(` from ${shown} Singapore time `), row.explanation);
    }
    const back = await s.store.get(await s.engine.recordPutBack({ since: night, until: night + 12 * MINUTE, from: '7', to: '8', check: 'regression', summary: 'x', tried: true }));
    assert.match(back.explanation, /started at 11:54 pm on 18 Nov 2026 Singapore time\. .* so the installer put build 7 back at 12:06 am on 19 Nov 2026\./);
});

test('an outage soon after another reopens it, an open one is closed, and the same outage is never saved twice', async () => {
    const s = setup();
    const first = { since: START, until: START + 4 * MINUTE, lastFailedAt: START + 3 * MINUTE, failures: 4, endKnown: true };
    const id = await s.engine.recordOutage(first);
    assert.equal(await s.engine.recordOutage(first), id, 'saved already before a restart');
    assert.equal((await s.store.events(id)).length, 2, 'and no new events for it');

    assert.equal(await s.engine.recordOutage({ since: START + 14 * MINUTE, until: START + 20 * MINUTE, lastFailedAt: START + 19 * MINUTE, failures: 6, endKnown: true }), id, 'inside the 30 minute cooldown');
    const row = await s.store.get(id);
    assert.deepEqual([row.status, row.occurrences, row.opened_at, row.resolved_at, row.title], ['resolved', 2, at(0), at(20 * MINUTE), 'Database down for 6 minutes']);
    assert.deepEqual((await s.store.events(id)).slice(2).map((ev) => [ev.type, ev.at, ev.detail.past || ev.detail.reason]), [['reopened', at(14 * MINUTE), true], ['resolved', at(20 * MINUTE), 'database-back']]);
    assert.equal((await s.store.list({ status: 'all' })).length, 1);

    // the services detector opened it while the anomaly detection could still reach the database
    const live = setup();
    live.plant(anomaly({ detector: 'services', kind: 'down', subject: 'database', severity: 'critical', title: 'Database not answering' }));
    await live.engine.tick();
    const [open] = await live.store.listOpen();
    assert.equal(open.fingerprint, incidents.OUTAGE_FINGERPRINT);
    assert.equal(await live.engine.recordOutage({ since: START + MINUTE, until: START + 5 * MINUTE, failures: 4, endKnown: true }), open.id);
    const closed = await live.store.get(open.id);
    assert.deepEqual([closed.status, closed.occurrences, closed.opened_at, closed.resolved_at, closed.title], ['resolved', 2, at(0), at(5 * MINUTE), 'Database down for 4 minutes']);
    assert.equal((await live.store.events(open.id)).at(-1).detail.reason, 'database-back');
});

// with no intervalSeconds in the test settings: 10 minutes of clearAfterMinutes plus two checks of 60 seconds
const QUIET_MS = 12 * MINUTE;

test('a false alarm on an open incident closes it, and its fault stays quiet while it keeps coming back', async () => {
    const { engine, store, plant, advance, audits } = setup();
    plant(anomaly());
    await engine.tick();
    const [opened] = await store.list();
    advance(MINUTE);
    const marked = await engine.setVerdict(opened.id, 'false-alarm', 'systemadmin');
    assert.deepEqual([marked.status, marked.resolved_by, marked.resolved_at, marked.resolve_note, marked.verdict], ['resolved', 'systemadmin', at(MINUTE), null, 'false-alarm']);
    assert.deepEqual((await store.events(opened.id)).slice(1).map((e) => [e.type, e.detail]), [
        ['verdict', { by: 'systemadmin', verdict: 'false-alarm' }],
        ['resolved', { by: 'systemadmin', reason: 'false-alarm' }]
    ]);
    assert.deepEqual(audits.map((a) => a.action), ['AIOPS_INCIDENT_VERDICT', 'AIOPS_INCIDENT_RESOLVE']);
    assert.deepEqual(engine.quiet(), { 'spike:cpu:-': { id: opened.id, by: 'systemadmin', at: at(MINUTE) } });

    // still there an hour later, past the 30 minute cooldown: no incident opens and the timeline stays as it is
    for (let i = 0; i < 60; i++) {
        advance(MINUTE);
        const result = await engine.tick();
        assert.deepEqual([result.opened, result.merged, result.quiet], [0, 0, 1]);
    }
    assert.equal((await store.list({ status: 'all' })).length, 1);
    assert.equal((await store.events(opened.id)).length, 3);
    const row = await store.get(opened.id);
    assert.deepEqual([row.status, row.last_seen_at, row.occurrences], ['resolved', at(61 * MINUTE), 1]);
    assert.deepEqual(Object.keys(engine.quiet()), ['spike:cpu:-']);
});

test('a false alarm fault that gets worse opens a new incident and the marked one is never reopened', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    const [first] = await store.list();
    await engine.setVerdict(first.id, 'false-alarm', 'systemadmin');
    advance(MINUTE);
    plant(anomaly({ severity: 'critical' }));
    const result = await engine.tick();
    assert.deepEqual([result.opened, result.quiet], [1, 0]);
    const open = await store.list({ status: 'open' });
    assert.equal(open.length, 1);
    assert.notEqual(open[0].id, first.id);
    assert.deepEqual([open[0].severity, open[0].verdict], ['critical', null]);
    assert.deepEqual([(await store.get(first.id)).status, (await store.get(first.id)).verdict], ['resolved', 'false-alarm']);
    assert.deepEqual(engine.quiet(), {}, 'the open incident takes over from the false alarm');
    advance(MINUTE);
    assert.deepEqual(await engine.tick().then((r) => [r.merged, r.quiet]), [1, 0]);
});

test('after the quiet ends the fault opens a new incident, even inside the cooldown', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    const [first] = await store.list();
    await engine.setVerdict(first.id, 'false-alarm', 'systemadmin');
    plant();
    advance(11 * MINUTE);
    plant(anomaly());
    assert.equal((await engine.tick()).quiet, 1, 'back after 11 minutes: still quiet');
    plant();
    advance(QUIET_MS + 1000);
    await engine.tick();
    assert.deepEqual(engine.quiet(), {});
    plant(anomaly());
    advance(MINUTE);
    const result = await engine.tick();
    assert.deepEqual([result.opened, result.quiet], [1, 0]);
    const open = await store.list({ status: 'open' });
    assert.notEqual(open[0].id, first.id, 'a new incident, though the false alarm closed 25 minutes ago');
    assert.equal(open[0].verdict, null);
    assert.equal((await store.get(first.id)).verdict, 'false-alarm');
});

test('a false alarm changed to another verdict ends the quiet, and the fault reopens the incident', async () => {
    const { engine, store, plant, advance } = setup();
    plant(anomaly());
    await engine.tick();
    const [first] = await store.list();
    await engine.setVerdict(first.id, 'false-alarm', 'systemadmin');
    advance(MINUTE);
    assert.equal((await engine.tick()).quiet, 1);
    const changed = await engine.setVerdict(first.id, 'correct', 'systemadmin');
    assert.equal(changed.status, 'resolved', 'a verdict other than false alarm never opens or closes anything');
    assert.deepEqual(engine.quiet(), {});
    advance(MINUTE);
    const result = await engine.tick();
    assert.deepEqual([result.opened, result.quiet], [1, 0]);
    const reopened = await store.get(first.id);
    assert.deepEqual([reopened.status, reopened.verdict], ['open', 'correct']);
});

test('a held false alarm stays quiet while nothing looks at it, a lapsed one leaves the quiet list', async () => {
    const { engine, store, plant, also, advance } = setup();
    plant(anomaly());
    await engine.tick();
    const [first] = await store.list();
    await engine.setVerdict(first.id, 'false-alarm', 'systemadmin');
    plant();
    also({ held: ['spike:'] });
    for (let i = 0; i < 30; i++) { advance(MINUTE); await engine.tick(); }
    assert.ok(engine.quiet()['spike:cpu:-'], 'held for half an hour, still quiet');
    also({});
    plant(anomaly());
    advance(MINUTE);
    assert.equal((await engine.tick()).quiet, 1);
    assert.equal((await store.list({ status: 'all' })).length, 1);
    plant();
    advance(QUIET_MS + 1000);
    await engine.tick();
    assert.deepEqual(engine.quiet(), {}, 'not seen and not held: the quiet ends');
});

// a fault marked a false alarm at START that the check keeps seeing every minute for the given minutes
async function stillSeenAfterFalseAlarm(over, minutes) {
    const s = setup();
    s.plant(anomaly(over));
    await s.engine.tick();
    const [first] = await s.store.list();
    await s.engine.setVerdict(first.id, 'false-alarm', 'systemadmin');
    const results = [];
    for (let i = 0; i < minutes; i++) {
        s.advance(MINUTE);
        results.push(await s.engine.tick());
    }
    return { ...s, first, results };
}
const KIOSK_DOWN = { detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down (2 checks in a row)' };

test('a kiosk server marked a false alarm that is still down 59 minutes later stays quiet', async () => {
    const { store, engine, first, results } = await stillSeenAfterFalseAlarm(KIOSK_DOWN, 59);
    assert.ok(results.every((r) => r.quiet === 1 && r.opened === 0));
    assert.equal((await store.list({ status: 'all' })).length, 1);
    assert.deepEqual(engine.quiet(), { 'services:down:kiosk': { id: first.id, by: 'systemadmin', at: at(0) } });
});

test('a server marked a false alarm that is still down 61 minutes later opens a new incident', async () => {
    for (const subject of ['kiosk', 'database']) {
        const { store, engine, first, results } = await stillSeenAfterFalseAlarm({ ...KIOSK_DOWN, subject }, 61);
        assert.ok(results.slice(0, 59).every((r) => r.quiet === 1 && r.opened === 0), `${subject}: quiet for the first 59 minutes`);
        assert.deepEqual(results.slice(59).map((r) => [r.opened, r.merged, r.quiet]), [[1, 0, 0], [0, 1, 0]], `${subject}: a new incident at minute 60, merged after`);
        const open = await store.list({ status: 'open' });
        assert.equal(open.length, 1, subject);
        assert.notEqual(open[0].id, first.id, `${subject}: a new incident, the false alarm is never reopened`);
        assert.deepEqual([open[0].fingerprint, open[0].verdict, open[0].opened_at], [`services:down:${subject}`, null, at(60 * MINUTE)]);
        assert.deepEqual([(await store.get(first.id)).status, (await store.get(first.id)).verdict], ['resolved', 'false-alarm']);
        assert.deepEqual(engine.quiet(), {}, `${subject}: the open incident takes over from the false alarm`);
    }
});

test('other faults marked a false alarm stay quiet after 61 minutes, as before', async () => {
    const others = [
        {},
        { detector: 'services', kind: 'slow', subject: 'database' },
        // a failing mail login does not stop the kiosk, and a mark on it stays until the fault goes away
        { detector: 'services', kind: 'down', subject: 'email' }
    ];
    for (const over of others) {
        const { store, first, results } = await stillSeenAfterFalseAlarm(over, 61);
        assert.ok(results.every((r) => r.quiet === 1 && r.opened === 0), first.fingerprint);
        assert.equal((await store.list({ status: 'all' })).length, 1, first.fingerprint);
    }
});

test('a kiosk down false alarm with no saved mark time stays quiet, as before', async () => {
    const s = setup();
    s.plant(anomaly(KIOSK_DOWN));
    await s.engine.tick();
    const [first] = await s.store.list();
    await s.engine.setVerdict(first.id, 'false-alarm', 'systemadmin');
    await s.store.update(first.id, { verdict_at: null });
    for (let i = 0; i < 61; i++) {
        s.advance(MINUTE);
        assert.equal((await s.engine.tick()).quiet, 1);
    }
    assert.equal((await s.store.list({ status: 'all' })).length, 1);
});

test('a false alarm on a test incident closes it but never keeps a fault quiet', async () => {
    const { engine } = setup();
    const opened = await engine.openTest('systemadmin');
    const marked = await engine.setVerdict(opened.id, 'false-alarm', 'systemadmin');
    assert.deepEqual([marked.status, marked.verdict], ['resolved', 'false-alarm']);
    assert.deepEqual(engine.quiet(), {});
    await engine.tick();
    assert.deepEqual(engine.quiet(), {});
});

test('a database outage after a false alarm on the database incident is a new incident, like a restart', async () => {
    const s = setup();
    const id = await s.engine.recordOutage({ since: START, until: START + 4 * MINUTE, lastFailedAt: START + 3 * MINUTE, failures: 4, endKnown: true });
    s.advance(5 * MINUTE);
    await s.engine.setVerdict(id, 'false-alarm', 'systemadmin');
    assert.deepEqual((await s.store.events(id)).map((e) => e.type), ['opened', 'resolved', 'verdict'], 'closed already: only the verdict is added');
    const next = { since: START + 14 * MINUTE, until: START + 20 * MINUTE, lastFailedAt: START + 19 * MINUTE, failures: 6, endKnown: true };
    const newId = await s.engine.recordOutage(next);
    assert.notEqual(newId, id, 'inside the cooldown, but the false alarm is not reopened');
    const marked = await s.store.get(id);
    assert.deepEqual([marked.status, marked.occurrences, marked.verdict, marked.resolved_at], ['resolved', 1, 'false-alarm', at(4 * MINUTE)]);
    assert.deepEqual((await s.store.events(id)).map((e) => e.type), ['opened', 'resolved', 'verdict'], 'the false alarm is left as it was');
    const row = await s.store.get(newId);
    assert.deepEqual([row.fingerprint, row.status, row.occurrences, row.verdict, row.opened_at, row.resolved_at],
        [incidents.OUTAGE_FINGERPRINT, 'resolved', 1, null, at(14 * MINUTE), at(20 * MINUTE)]);
    assert.deepEqual((await s.store.events(newId)).map((e) => [e.type, e.at, e.detail.past || e.detail.reason]),
        [['opened', at(14 * MINUTE), true], ['resolved', at(20 * MINUTE), 'database-back']]);
    assert.equal(await s.engine.recordOutage(next), newId, 'the same outage is never saved twice');
    assert.equal((await s.store.list({ status: 'all' })).length, 2);
});

// a restart of the admin server by startAll.js, as starterRestarts.js hands it over: it ended at START, the new run was up 3 seconds later
const RESTARTED = { since: START, until: START + 3000, code: 1, signal: null, attempts: 1, stop: 'backend/server.js ended (code 1).', held: true };

test('a restart by startAll.js is saved as one warning that is already over, in plain words, and never twice', async () => {
    const s = setup();
    const id = await s.engine.recordRestart(RESTARTED);
    const row = await s.store.get(id);
    assert.equal(row.fingerprint, incidents.RESTART_FINGERPRINT);
    assert.deepEqual([row.detector, row.kind, row.subject, row.severity, row.status, row.resolved_by, row.occurrences], ['services', 'restarted', 'admin', 'warn', 'resolved', 'auto', 1]);
    assert.deepEqual([row.opened_at, row.last_seen_at, row.resolved_at], [at(0), at(3000), at(3000)]);
    assert.equal(row.title, 'Admin server stopped and was started again by itself');
    assert.equal(row.explanation, 'The admin server stopped by itself at 10:00 am Singapore time (exit code 1). startAll.js started it again 3 seconds later. '
        + 'In that time the tablets could not reach it, so visitors could not give feedback, and the admin pages and the health checks were not available. '
        + 'The admin server was still running a minute after that start, so the restart worked. How it stopped: backend/server.js ended (code 1).');
    assert.deepEqual(row.evidence, {
        metric: 'admin', status: 'restarted', since: at(0), until: at(3000), seconds: 3, value: 3, unit: 'seconds',
        code: 1, signal: null, attempts: 1, held: true, summary: 'backend/server.js ended (code 1).'
    });
    assert.deepEqual((await s.store.events(id)).map((ev) => [ev.type, ev.at, ev.detail.past || ev.detail.reason]), [['opened', at(0), true], ['resolved', at(3000), 'starter-restart']]);
    assert.equal(s.calls.load, 0, 'no check ran for it');

    assert.equal(await s.engine.recordRestart(RESTARTED), id, 'saved already before the server stopped again');
    assert.equal((await s.store.events(id)).length, 2, 'and no new events for it');
});

test('a restart that did not last says so, the signal and the tries are named, and broken records are refused', async () => {
    const s = setup();
    const lost = await s.store.get(await s.engine.recordRestart({ since: START + 2 * DAY, until: START + 2 * DAY + 75 * 1000, code: null, signal: 'SIGKILL', attempts: 3, held: false }));
    assert.equal(lost.title, 'Admin server stopped, and its restart did not last');
    assert.match(lost.explanation, /^The admin server stopped by itself at 10:00 am Singapore time \(signal SIGKILL\)\. startAll\.js started it again 75 seconds later, after 3 tries\. /);
    assert.match(lost.explanation, /It stopped again before a check could see it running for a minute, so this restart is not counted as a fix\.$/);
    assert.deepEqual([lost.evidence.held, lost.evidence.attempts, lost.evidence.signal, lost.evidence.code, lost.evidence.summary], [false, 3, 'SIGKILL', null, '']);

    const quick = await s.store.get(await s.engine.recordRestart({ since: START + 3 * DAY, until: START + 3 * DAY + 1000 }));
    assert.match(quick.explanation, /\(no exit code\)\. startAll\.js started it again 1 second later\. /);
    assert.equal(quick.evidence.held, false, 'held only when it says so');

    for (const broken of [null, 'restart', {}, { since: START }, { since: START, until: START - 1 }, { since: 'x', until: START }, { since: 0, until: START }]) {
        assert.equal(await s.engine.recordRestart(broken), null);
    }
    assert.equal((await s.store.list({ status: 'all' })).length, 2);
});

test('a restart soon after another reopens that incident, never one marked a false alarm, and with no cooldown each restart is saved once', async () => {
    const s = setup();
    const id = await s.engine.recordRestart(RESTARTED);
    const later = { since: START + 10 * MINUTE, until: START + 10 * MINUTE + 10000, code: 1, held: false };
    assert.equal(await s.engine.recordRestart(later), id, 'inside the 30 minute cooldown');
    const row = await s.store.get(id);
    assert.deepEqual([row.status, row.occurrences, row.opened_at, row.resolved_at, row.title], ['resolved', 2, at(0), at(10 * MINUTE + 10000), 'Admin server stopped, and its restart did not last']);
    assert.deepEqual((await s.store.events(id)).slice(2).map((ev) => [ev.type, ev.at, ev.detail.past || ev.detail.reason]), [['reopened', at(10 * MINUTE), true], ['resolved', at(10 * MINUTE + 10000), 'starter-restart']]);
    assert.equal(await s.engine.recordRestart(later), id, 'the newest restart is not counted twice either');
    assert.equal((await s.store.get(id)).occurrences, 2);

    const marked = setup();
    const first = await marked.engine.recordRestart(RESTARTED);
    marked.advance(5 * MINUTE);
    await marked.engine.setVerdict(first, 'false-alarm', 'systemadmin');
    assert.equal(await marked.engine.recordRestart(RESTARTED), first, 'the same restart again is still found');
    const next = await marked.engine.recordRestart(later);
    assert.notEqual(next, first, 'a restart never reopens a false alarm');
    assert.deepEqual([(await marked.store.get(first)).occurrences, (await marked.store.get(next)).occurrences], [1, 1]);

    const none = setup({ cooldownMinutes: 0 });
    const once = await none.engine.recordRestart(RESTARTED);
    assert.equal(await none.engine.recordRestart(RESTARTED), once, 'the same restart is saved once without a cooldown too');
    assert.notEqual(await none.engine.recordRestart(later), once, 'and the next restart is its own incident');
});

// an update the installer put back, as updatePutBacks.js hands it over: it started at START, build 7 was back 4 minutes later
const PUT_BACK = {
    since: START, until: START + 4 * MINUTE, from: '7', to: '8', check: 'regression',
    summary: 'The start screen worked before the update and failed after it (HTTP 500)', reason: 'the new version failed a visitor path step that worked before the update (see above)',
    tried: true, restored: true
};

test('an update the installer put back is saved as one warning that is already over, in plain words, and never twice', async () => {
    const s = setup();
    const id = await s.engine.recordPutBack(PUT_BACK);
    const row = await s.store.get(id);
    assert.equal(row.fingerprint, incidents.PUTBACK_FINGERPRINT);
    assert.deepEqual([row.detector, row.kind, row.subject, row.severity, row.status, row.resolved_by, row.occurrences], ['services', 'put-back', 'update', 'warn', 'resolved', 'auto', 1]);
    assert.deepEqual([row.opened_at, row.last_seen_at, row.resolved_at], [at(0), at(4 * MINUTE), at(4 * MINUTE)]);
    assert.equal(row.title, 'Update to build 8 failed its check and was put back');
    assert.equal(row.explanation, 'An update from build 7 to build 8 started at 10:00 am Singapore time. '
        + 'The new version failed a visitor path step that worked before the update, so the installer put build 7 back at 10:04 am. '
        + 'The start screen worked before the update and failed after it (HTTP 500). '
        + 'The database changes of the update were undone from the backup taken before it. '
        + 'The kiosk was stopped while the update ran, so visitors could not give feedback in that time. '
        + 'The nightly update (when it is on) does not try build 8 again. Run update.cmd on the server PC to try it by hand, or wait for a newer build.');
    assert.deepEqual(row.evidence, { metric: 'update', status: 'put-back', since: at(0), until: at(4 * MINUTE), minutes: 4, from: '7', to: '8', check: 'regression', tried: true, restored: true });
    assert.deepEqual((await s.store.events(id)).map((ev) => [ev.type, ev.at, ev.detail.past || ev.detail.reason]), [['opened', at(0), true], ['resolved', at(4 * MINUTE), 'update-put-back']]);
    assert.equal(s.calls.load, 0, 'no check ran for it');
    assert.equal(await s.engine.recordPutBack(PUT_BACK), id, 'saved already before the server stopped again');
    assert.equal((await s.store.events(id)).length, 2, 'and no new events for it');
});

test('an update that stopped for another reason says why, each put back is its own incident, and broken records are refused', async () => {
    const s = setup();
    const first = await s.engine.recordPutBack(PUT_BACK);
    const early = { since: START + 10 * MINUTE, until: START + 11 * MINUTE, from: '7', to: '9', check: 'not-run', reason: 'the kiosk server did not answer after the update', tried: false, restored: false };
    const second = await s.engine.recordPutBack(early);
    assert.notEqual(second, first, 'inside the cooldown, still its own incident');
    const row = await s.store.get(second);
    assert.equal(row.title, 'Update to build 9 failed and was put back');
    assert.equal(row.explanation, 'An update from build 7 to build 9 started at 10:10 am Singapore time. The update did not finish, so the installer put build 7 back at 10:11 am. '
        + 'What stopped it: the kiosk server did not answer after the update. The kiosk was stopped while the update ran, so visitors could not give feedback in that time. '
        + 'The nightly update (when it is on) tries it again.');
    const kept = await s.store.get(await s.engine.recordPutBack({ ...early, since: START + DAY, until: START + DAY + 1000, check: 'kept-failing', tried: true, reason: null }));
    assert.match(kept.explanation, /put build 7 back at 10:00 am\. The database was not changed\. /);
    assert.deepEqual([kept.evidence.tried, kept.evidence.restored, kept.evidence.minutes], [true, false, 1]);
    for (const broken of [null, 'put back', {}, { since: START }, { since: START, until: START - 1 }, { since: 'x', until: START }, { since: 0, until: START }]) {
        assert.equal(await s.engine.recordPutBack(broken), null);
    }
    assert.equal((await s.store.list({ status: 'all' })).length, 3);
});
// <Jun Kai end>
