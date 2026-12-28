// Owner: Role 3, Jun Kai.
// Unit tests for the fixes the incident panel can run with a System Admin's approval (backend/features/aiops/fixes.js):
// the memory store, a fake clock and a fake kiosk start, so nothing is ever started. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const incidents = require('../../backend/features/aiops/incidents');
const fixes = require('../../backend/features/aiops/fixes');

const START = Date.parse('2026-11-12T02:00:00Z');
const MINUTE = 60 * 1000;

const kioskDown = (over = {}) => ({
    fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open',
    title: 'Kiosk server down (2 checks in a row)', opened_at: new Date(START).toISOString(), last_seen_at: new Date(START).toISOString(), ...over
});

// a fixer over the memory store; the kiosk start is a promise the test settles by hand; world.kioskUp and
// world.wanted are what the kiosk probe and the policies answer
function setup({ automation = 'on', conf = {}, lastAttempt = 0, verifiers = {} } = {}) {
    let t = START;
    const store = incidents.memoryStore();
    const calls = { start: 0, noted: [], audits: [], probes: 0 };
    let settle = null;
    const shared = { last: lastAttempt };
    const world = { kioskUp: false, wanted: true };
    const fixer = fixes.createFixer({
        store,
        settings: () => ({ offerFixes: true, fixes: { 'start-kiosk': 'ask' }, ...conf }),
        actions: { 'start-kiosk': () => { calls.start++; return new Promise((resolve) => { settle = resolve; }); } },
        stillNeeded: { 'start-kiosk': async () => { calls.probes++; return !world.kioskUp; } },
        allowAuto: () => world.wanted,
        lastAttempt: () => shared.last,
        noteAttempt: (at) => { calls.noted.push(at); shared.last = at; },
        gapMs: () => 5 * MINUTE,
        automation: () => automation,
        verifiers,
        audit: (action, by, id) => calls.audits.push({ action, by, id }),
        now: () => new Date(t)
    });
    return {
        store, fixer, calls, shared, world,
        advance: (ms) => { t += ms; },
        settle: (result) => settle(result),
        types: async (id) => (await store.events(id)).map((e) => e.type)
    };
}

const flush = () => new Promise((resolve) => setImmediate(resolve));

test('only a kiosk server that is down gets the start fix', () => {
    assert.equal(fixes.fixFor(kioskDown()), 'start-kiosk');
    assert.equal(fixes.fixFor(kioskDown({ subject: 'database' })), null);
    assert.equal(fixes.fixFor(kioskDown({ kind: 'slow' })), null);
    assert.equal(fixes.fixFor({ detector: 'spike', kind: 'high', subject: 'cpu' }), null);
    assert.equal(fixes.fixFor(null), null);
});

test('modes and KIOSK_AUTOMATION fall back to the safe value', () => {
    assert.equal(fixes.modeOf({ fixes: { 'start-kiosk': 'auto' } }, 'start-kiosk'), 'auto');
    assert.equal(fixes.modeOf({ fixes: { 'start-kiosk': 'sometimes' } }, 'start-kiosk'), 'ask');
    assert.equal(fixes.modeOf({}, 'start-kiosk'), 'ask');
    assert.equal(fixes.automationSetting('off'), 'off');
    assert.equal(fixes.automationSetting('DRY-RUN'), 'dry-run');
    assert.equal(fixes.automationSetting('yes please'), 'on');
    assert.equal(fixes.automationSetting(undefined), 'on');
});

test('an automatic run is due at once in Automatic, after 5 minutes in "Ask, then automatic", never on a test incident', () => {
    const open = kioskDown();
    assert.equal(fixes.autoDue(open, 'ask', START, null), false);
    assert.equal(fixes.autoDue(open, 'auto', START, null), true);
    assert.equal(fixes.autoDue(open, 'delayed', START + 4 * MINUTE, null), false);
    assert.equal(fixes.autoDue(open, 'delayed', START + 5 * MINUTE, null), true);
    assert.equal(fixes.autoDue(open, 'auto', START + 20 * MINUTE, START + 15 * MINUTE), false, 'not again within 10 minutes');
    assert.equal(fixes.autoDue(open, 'auto', START + 26 * MINUTE, START + 15 * MINUTE), true);
    assert.equal(fixes.autoDue(kioskDown({ fingerprint: 'test:kiosk:abc' }), 'auto', START, null), false);
    assert.equal(fixes.autoDue(kioskDown({ status: 'resolved' }), 'auto', START, null), false);
    assert.equal(fixes.autoDue(kioskDown({ status: 'acknowledged' }), 'delayed', START + 30 * MINUTE, null), false, 'Acknowledge holds the countdown');
    assert.equal(fixes.autoDue(kioskDown({ status: 'acknowledged' }), 'auto', START, null), false);
});

test('fixStatus: on offer, starting, started (until the incident can close), failed, and a start with no answer', () => {
    const fixAt = (minutes, detail = { by: 'systemadmin', automatic: false }) => ({ at: new Date(START + minutes * MINUTE).toISOString(), detail });
    const doneAt = (minutes, detail) => ({ at: new Date(START + minutes * MINUTE).toISOString(), detail });
    const now = (minutes) => START + minutes * MINUTE;
    assert.deepEqual(fixes.fixStatus({ nowMs: now(0) }), { state: 'offer' });
    assert.equal(fixes.fixStatus({ running: true, lastFix: fixAt(0), nowMs: now(0) }).state, 'running');
    assert.equal(fixes.fixStatus({ lastFix: fixAt(0), nowMs: now(1) }).state, 'running', 'the answer is not in yet');
    const lost = fixes.fixStatus({ lastFix: fixAt(0), nowMs: now(3) });
    assert.equal(lost.state, 'failed');
    assert.match(lost.message, /restarted/);

    const ok = fixes.fixStatus({ lastFix: fixAt(0), lastDone: doneAt(0.5, { ok: true, message: 'Server started successfully' }), nowMs: now(5), confirmMs: 15 * MINUTE });
    assert.deepEqual(ok, { state: 'started', at: new Date(START + 0.5 * MINUTE).toISOString(), by: 'systemadmin', automatic: false, message: 'Server started successfully', test: false, dryRun: false });
    const later = fixes.fixStatus({ lastFix: fixAt(0), lastDone: doneAt(0.5, { ok: true }), nowMs: now(20), confirmMs: 15 * MINUTE });
    assert.equal(later.state, 'offer', 'still open long after a good start: offered again');
    assert.equal(later.last.by, 'systemadmin');
    // the checks after it: the server answered and the wall page did not load. Nothing looks at that page again while the kiosk is
    // closed, so it stays the result
    const checked = (detail, minutes) => fixes.fixStatus({ lastFix: fixAt(0), lastDone: doneAt(0.5, { ok: true }), lastVerified: doneAt(2, { action: true, ...detail }), nowMs: now(minutes), confirmMs: 15 * MINUTE });
    for (const minutes of [5, 20, 600]) {
        const wall = checked({ ok: false, service: true, wall: false }, minutes);
        assert.deepEqual([wall.state, wall.check && wall.check.state, wall.check && wall.check.service, wall.check && wall.check.wall], ['started', 'not-verified', true, false], String(minutes));
    }
    for (const detail of [{ ok: true, service: true, wall: true }, { ok: false, service: false, wall: false }, { ok: false, service: true, wall: true }]) assert.equal(checked(detail, 20).state, 'offer', JSON.stringify(detail));

    const bad = fixes.fixStatus({ lastFix: fixAt(0, { by: 'automatic (approved in Settings)', automatic: true }), lastDone: doneAt(0.5, { ok: false, message: 'did not come up' }), nowMs: now(1) });
    assert.equal(bad.state, 'failed');
    assert.equal(bad.automatic, true);
    assert.equal(bad.message, 'did not come up');
    const tested = fixes.fixStatus({ lastFix: fixAt(0), lastDone: doneAt(0, { ok: true, test: true, message: 'Test incident: nothing was run' }), nowMs: now(0) });
    assert.equal(tested.state, 'started');
    assert.equal(tested.test, true);
    assert.deepEqual(fixes.fixStatus({ lastFix: fixAt(0), lastDone: doneAt(0, { ok: true, test: true }), nowMs: now(20), confirmMs: 15 * MINUTE }), { state: 'offer' }, 'a test started nothing, so it never "did not bring it back"');
    assert.deepEqual(fixes.fixStatus({ lastFix: fixAt(0), lastDone: doneAt(0, { ok: true, dryRun: true }), nowMs: now(20), confirmMs: 15 * MINUTE }), { state: 'offer' });
});

test('an approved fix answers at once, starts the kiosk once and records the result on the timeline', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    const answer = await s.fixer.run(id, 'start-kiosk', 'systemadmin');
    assert.deepEqual(answer, { started: true, done: false });
    await flush();
    assert.equal(s.calls.start, 1);
    assert.deepEqual(s.calls.noted, [START], 'the shared start record is written before the start');
    assert.equal(s.fixer.isRunning(id), true);
    await assert.rejects(s.fixer.run(id, 'start-kiosk', 'systemadmin'), (error) => error.status === 409 && /already running/.test(error.message));

    s.settle({ success: true, message: 'Server started successfully' });
    await flush(); await flush();
    assert.equal(s.fixer.isRunning(id), false);
    assert.deepEqual(await s.types(id), ['fix', 'fix-done']);
    const [fix, done] = await s.store.events(id);
    const { attempt, ...detail } = fix.detail;
    assert.deepEqual(detail, { fix: 'start-kiosk', by: 'systemadmin', automatic: false, test: false, dryRun: false });
    assert.match(attempt, /^[0-9a-z]+-[0-9a-z]+$/);
    assert.equal(done.detail.attempt, attempt, 'the result carries the attempt of its run');
    assert.equal(done.detail.ok, true);
    assert.equal(done.detail.message, 'Server started successfully');
    assert.deepEqual(s.calls.audits, [{ action: 'AIOPS_INCIDENT_FIX', by: 'systemadmin', id }]);
});

test('a failed start is recorded as not ok, with the reason', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    await s.fixer.run(id, 'start-kiosk', 'systemadmin');
    await flush();
    s.settle({ success: false, error: 'Kiosk server did not become reachable within 30 seconds of the start command' });
    await flush(); await flush();
    const done = (await s.store.events(id)).find((e) => e.type === 'fix-done');
    assert.equal(done.detail.ok, false);
    assert.match(done.detail.message, /within 30 seconds/);
});

test('an approval runs whatever KIOSK_AUTOMATION says, like Start kiosk; off and dry-run only hold what runs by itself', async () => {
    for (const automation of ['off', 'dry-run']) {
        const s = setup({ automation });
        const id = await s.store.insert(kioskDown());
        assert.deepEqual(await s.fixer.run(id, 'start-kiosk', 'systemadmin'), { started: true, done: false }, `approved with ${automation}`);
        await flush();
        assert.equal(s.calls.start, 1, `the kiosk is started with ${automation}`);
        s.settle({ success: true, message: 'Server started successfully' });
        await flush(); await flush();
        assert.equal((await s.store.events(id)).find((e) => e.type === 'fix').detail.dryRun, false);
    }

    const off = setup({ automation: 'off' });
    const id = await off.store.insert(kioskDown());
    await assert.rejects(off.fixer.run(id, 'start-kiosk', 'automatic (approved in Settings)', { automatic: true }), (error) => error.status === 409 && /KIOSK_AUTOMATION=off/.test(error.message));
    assert.equal(off.calls.start, 0, 'nothing runs by itself with off');
    assert.deepEqual(await off.types(id), [], 'nothing on the timeline');

    const dry = setup({ automation: 'dry-run', conf: { fixes: { 'start-kiosk': 'auto' } } });
    const id2 = await dry.store.insert(kioskDown());
    assert.equal(await dry.fixer.sweep(), 1, 'a dry run still goes through the motions');
    assert.equal(dry.calls.start, 0);
    assert.deepEqual(dry.calls.noted, [], 'a dry run is not a start attempt');
    const done = (await dry.store.events(id2)).find((e) => e.type === 'fix-done');
    assert.equal(done.detail.dryRun, true);
    assert.match(done.detail.message, /Dry run/);
});

test('a test incident only records the fix, even with KIOSK_AUTOMATION=off, and follows Offer fixes like a real one', async () => {
    const s = setup({ automation: 'off' });
    const id = await s.store.insert(kioskDown({ fingerprint: 'test:kiosk:abc' }));
    assert.deepEqual(await s.fixer.run(id, 'start-kiosk', 'systemadmin'), { started: true, done: true, test: true, dryRun: false });
    assert.equal(s.calls.start, 0, 'nothing is started for a test incident');
    assert.deepEqual(s.calls.noted, []);
    const done = (await s.store.events(id)).find((e) => e.type === 'fix-done');
    assert.equal(done.detail.test, true);
    assert.match(done.detail.message, /nothing was run/);
    const off = setup({ conf: { offerFixes: false } });
    const offId = await off.store.insert(kioskDown({ fingerprint: 'test:kiosk:def' }));
    await assert.rejects(off.fixer.run(offId, 'start-kiosk', 'systemadmin'), (error) => error.status === 409);
});

test('the fix is refused on a resolved incident, on one it does not fit and while fixes are switched off', async () => {
    const s = setup();
    const resolved = await s.store.insert(kioskDown({ status: 'resolved' }));
    await assert.rejects(s.fixer.run(resolved, 'start-kiosk', 'a'), (error) => error.status === 400);
    const database = await s.store.insert(kioskDown({ fingerprint: 'services:down:database', subject: 'database' }));
    await assert.rejects(s.fixer.run(database, 'start-kiosk', 'a'), (error) => error.status === 400 && /does not apply/.test(error.message));
    const kiosk = await s.store.insert(kioskDown());
    await assert.rejects(s.fixer.run(kiosk, 'restart-everything', 'a'), (error) => error.status === 400);
    assert.equal(await s.fixer.run(999, 'start-kiosk', 'a'), null, 'an unknown incident');

    const off = setup({ conf: { offerFixes: false } });
    const id = await off.store.insert(kioskDown());
    await assert.rejects(off.fixer.run(id, 'start-kiosk', 'a'), (error) => error.status === 409 && /switched off/.test(error.message));
    assert.equal(s.calls.start + off.calls.start, 0);
});

test('the sweep runs a fix made Automatic, keeps the shared gap to any other start and does not retry at once', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'auto' } }, lastAttempt: START - 2 * MINUTE });
    const id = await s.store.insert(kioskDown());
    assert.equal(await s.fixer.sweep(), 0, 'the policies started the kiosk 2 minutes ago: wait');
    s.advance(4 * MINUTE);
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    assert.equal(s.calls.start, 1);
    assert.deepEqual(s.calls.audits, [{ action: 'AIOPS_INCIDENT_FIX_AUTO', by: 'automatic (approved in Settings)', id }]);
    s.settle({ success: false, error: 'did not come up' });
    await flush(); await flush();

    s.advance(6 * MINUTE);
    assert.equal(await s.fixer.sweep(), 0, 'not again within 10 minutes of the last automatic run');
    s.advance(5 * MINUTE);
    assert.equal(await s.fixer.sweep(), 1, 'tried again after 10 minutes while it is still down');
});

test('"Ask, then automatic" waits 5 minutes from the opening; Ask first and test incidents never run by themselves', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'delayed' } } });
    await s.store.insert(kioskDown());
    await s.store.insert(kioskDown({ fingerprint: 'test:kiosk:abc' }));
    s.advance(4 * MINUTE);
    assert.equal(await s.fixer.sweep(), 0);
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 1, 'only the real incident');
    await flush();
    assert.equal(s.calls.start, 1);

    const ask = setup();
    await ask.store.insert(kioskDown());
    ask.advance(60 * MINUTE);
    assert.equal(await ask.fixer.sweep(), 0);

    const off = setup({ automation: 'off', conf: { fixes: { 'start-kiosk': 'auto' } } });
    await off.store.insert(kioskDown());
    assert.equal(await off.fixer.sweep(), 0, 'KIOSK_AUTOMATION=off: nothing runs by itself');
    assert.equal(ask.calls.start + off.calls.start, 0);
});

test('an automatic start first checks the kiosk is still down, and waits while the policies keep the kiosk off', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'auto' } } });
    const id = await s.store.insert(kioskDown());
    s.world.kioskUp = true; // started by hand, the incident closes at the next checks
    assert.equal(await s.fixer.sweep(), 0);
    assert.equal(s.calls.probes, 1);
    assert.deepEqual(await s.types(id), [], 'nothing run, nothing recorded');

    s.world.kioskUp = false;
    s.world.wanted = false; // automatic server mode, and no policy keeps the kiosk on now
    assert.equal(await s.fixer.sweep(), 0);
    assert.equal(s.calls.probes, 1, 'not even probed');
    s.world.wanted = true;
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    assert.equal(s.calls.start, 1);
});

test('describeFix tells the page what is on offer', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    const incident = await s.store.get(id);
    const fix = fixes.describeFix(incident, { offerFixes: true, fixes: { 'start-kiosk': 'delayed' } }, s.fixer);
    assert.equal(fix.key, 'start-kiosk');
    assert.equal(fix.mode, 'delayed');
    assert.equal(fix.offered, true);
    assert.equal(fix.running, false);
    assert.equal(fixes.describeFix(incident, { offerFixes: false }, s.fixer).offered, false);
    const tested = fixes.describeFix({ ...incident, fingerprint: 'test:kiosk:x' }, { offerFixes: false }, s.fixer);
    assert.deepEqual([tested.offered, tested.test], [false, true], 'a test incident follows Offer fixes too');
    assert.equal(fixes.describeFix({ ...incident, subject: 'email' }, {}, s.fixer), null);
});

test('the "Ask, then automatic" wait comes from the settings, and its label says it', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'delayed' }, fixDelayMinutes: 15 } });
    await s.store.insert(kioskDown());
    s.advance(14 * MINUTE);
    assert.equal(await s.fixer.sweep(), 0, 'not before the 15 minutes from the settings');
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 1);
    assert.equal(fixes.modeLabel('delayed', { fixDelayMinutes: 15 }), 'Ask, then automatic after 15 min');
    assert.equal(fixes.modeLabel('delayed', {}), 'Ask, then automatic after 5 min', 'no setting: the old 5 minutes');
    assert.equal(fixes.modeLabel('auto', { fixDelayMinutes: 15 }), 'Automatic');
    assert.equal(fixes.describeFix(kioskDown(), { fixDelayMinutes: 15 }, s.fixer).delayMinutes, 15);
    assert.equal(fixes.autoDue(kioskDown(), 'delayed', START + 2 * MINUTE, null, { delayMs: 2 * MINUTE }), true);
});

test('a reopened incident waits again: the wait counts from its newest reopening, not the first opening', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'delayed' } } });
    const id = await s.store.insert(kioskDown());
    s.advance(40 * MINUTE);
    // it was resolved in between and came back now (incidents.js keeps opened_at, adds a 'reopened' event)
    await s.store.addEvent(id, 'reopened', { severity: 'critical' }, new Date(START + 40 * MINUTE).toISOString());
    assert.equal(await s.fixer.sweep(), 0, 'opened 40 minutes ago, but reopened just now');
    s.advance(4 * MINUTE);
    assert.equal(await s.fixer.sweep(), 0);
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 1, '5 minutes after the reopening');
    assert.equal(fixes.autoDue(kioskDown(), 'delayed', START + 41 * MINUTE, null, { sinceMs: START + 40 * MINUTE }), false);
});

test('a fix runs by itself at most 2 times on one incident, then stops once, says a person has to take over, and Approve still works', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'auto' } } });
    const id = await s.store.insert(kioskDown());
    for (let i = 0; i < fixes.MAX_AUTO_TRIES; i++) {
        assert.equal(await s.fixer.sweep(), 1, `try ${i + 1}`);
        await flush();
        s.settle({ success: false, error: 'did not come up' });
        await flush(); await flush();
        s.advance(11 * MINUTE);
    }
    assert.equal(await s.fixer.sweep(), 0, 'no third try');
    assert.equal(s.calls.start, 2);
    const stopped = (await s.store.events(id)).filter((e) => e.type === 'fix-stopped');
    assert.equal(stopped.length, 1);
    assert.deepEqual(stopped[0].detail, { fix: 'start-kiosk', tries: 2 });
    assert.equal(s.calls.audits.filter((a) => a.action === 'AIOPS_INCIDENT_FIX_STOPPED').length, 1);

    s.advance(30 * MINUTE);
    assert.equal(await s.fixer.sweep(), 0, 'still stopped later');
    assert.equal((await s.types(id)).filter((t) => t === 'fix-stopped').length, 1, 'the stop is recorded once, not on every check');

    const runs = s.calls.start;
    s.fixer.run(id, 'start-kiosk', 'Admin');
    await flush();
    assert.equal(s.calls.start, runs + 1, 'an admin can still approve the fix');
});

test('a dry run that is due by itself is written down once for each time the incident opened, also after a restart of the admin server', async () => {
    const s = setup({ automation: 'dry-run', conf: { fixes: { 'start-kiosk': 'auto' } } });
    const id = await s.store.insert(kioskDown());
    const later = async (minutes, fixer = s.fixer) => { let runs = 0; for (let i = 0; i < minutes; i++) { s.advance(MINUTE); runs += await fixer.sweep(); } return runs; };
    assert.equal(await later(45), 1);
    assert.deepEqual(await s.types(id), ['fix', 'fix-done']);
    assert.equal(s.calls.audits.length, 1);
    // another process with the same history, and a clock that was set back, so it came back at a time from before the dry run
    await s.store.addEvent(id, 'reopened', {}, new Date(START + MINUTE / 2).toISOString());
    const next = fixes.createFixer({ store: s.store, settings: () => ({ offerFixes: true, fixes: { 'start-kiosk': 'auto' } }), automation: () => 'dry-run', now: () => new Date(START + 50 * MINUTE), actions: {}, audit: () => {} });
    assert.equal(await next.sweep(), 1, 'it opened again');
    const again = fixes.createFixer({ store: s.store, settings: () => ({ offerFixes: true, fixes: { 'start-kiosk': 'auto' } }), automation: () => 'dry-run', now: () => new Date(START + 90 * MINUTE), actions: {}, audit: () => {} });
    assert.equal(await again.sweep(), 0);
    assert.equal(s.calls.start, 0);
    // an approved run is not a dry run
    const approved = setup({ automation: 'dry-run', conf: { fixes: { 'start-kiosk': 'auto' } } });
    await approved.store.addEvent(await approved.store.insert(kioskDown()), 'fix', { fix: 'start-kiosk', automatic: false, dryRun: false, test: false }, new Date(START - 40 * MINUTE).toISOString());
    assert.equal(await approved.fixer.sweep(), 1);
    // with the 2 real runs used up nothing is due any more
    const spent = setup({ automation: 'dry-run', conf: { fixes: { 'start-kiosk': 'auto' } } }), spentId = await spent.store.insert(kioskDown());
    for (const minutes of [-40, -20]) await spent.store.addEvent(spentId, 'fix', { fix: 'start-kiosk', automatic: true, dryRun: false, test: false }, new Date(START + minutes * MINUTE).toISOString());
    assert.equal(await spent.fixer.sweep(), 0);
    assert.deepEqual(await spent.types(spentId), ['fix', 'fix', 'fix-stopped']);
    // a real run is not held back by it
    const on = setup({ conf: { fixes: { 'start-kiosk': 'auto' } } });
    await on.store.insert(kioskDown());
    await on.store.addEvent(1, 'fix', { fix: 'start-kiosk', automatic: true, dryRun: true }, new Date(START - MINUTE).toISOString());
    assert.equal(await on.fixer.sweep(), 1);
});

test('a start that something else had begun is marked on the timeline', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    for (const [result, detail] of [[{ success: true, message: 'Server started successfully', joined: true }, { ok: true, message: 'Server started successfully', joined: true }], [{ success: true, message: 'Server started successfully' }, { ok: true, message: 'Server started successfully' }]]) {
        await s.fixer.run(id, 'start-kiosk', 'systemadmin');
        await flush();
        s.settle(result);
        await flush();
        const { attempt, fix, ...said } = (await s.store.events(id)).at(-1).detail;
        assert.deepEqual(said, detail);
    }
});

test('the 2 tries count from the newest reopening, survive a restart of the admin server and skip test and dry runs', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'auto' } } });
    const id = await s.store.insert(kioskDown());
    const at = (min) => new Date(START + min * MINUTE).toISOString();
    // two runs by itself on the first opening, as if a server before this one made them
    await s.store.addEvent(id, 'fix', { fix: 'start-kiosk', automatic: true }, at(-30));
    await s.store.addEvent(id, 'fix', { fix: 'start-kiosk', automatic: true }, at(-20));
    // a dry run and an approved run do not use up a try
    await s.store.addEvent(id, 'fix', { fix: 'start-kiosk', automatic: true, dryRun: true }, at(-15));
    await s.store.addEvent(id, 'fix', { fix: 'start-kiosk', by: 'Admin' }, at(-12));
    assert.equal(await s.fixer.sweep(), 0, 'a fresh fixer still sees the 2 tries on the timeline');

    await s.store.addEvent(id, 'reopened', { severity: 'critical' }, at(-1));
    assert.equal(await s.fixer.sweep(), 1, 'it came back after it closed: 2 new tries');
    await flush();
    s.settle({ success: false, error: 'did not come up' });
    await flush(); await flush();
    s.advance(11 * MINUTE);
    assert.equal(await s.fixer.sweep(), 1, 'second try since the reopening');
});

test('a timeline that cannot be read counts as no tries left', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'auto' } } });
    await s.store.insert(kioskDown());
    s.store.events = async () => { throw new Error('database gone'); };
    const warn = console.warn;
    console.warn = () => {};
    try { assert.equal(await s.fixer.sweep(), 0); } finally { console.warn = warn; }
    assert.equal(s.calls.start, 0);
});
// a verifier whose before round and after outcome the test chooses; calls counts the rounds it was asked for
function fakeVerifier(outcome) {
    const calls = { before: 0, after: [] };
    let finish = null;
    return {
        calls,
        finish: () => finish(),
        verifier: {
            before: async () => { calls.before++; return { at: 'before', steps: { status: { state: 'down' } } }; },
            after: (actionOk) => { calls.after.push(actionOk); return new Promise((resolve) => { finish = () => resolve(outcome); }); }
        }
    };
}

test('after a good start the checks run once and their outcome goes on the timeline and the audit log', async () => {
    const outcome = { action: true, service: true, wall: true, ok: true, rounds: [{}, {}, {}], wanted: 3 };
    const v = fakeVerifier(outcome);
    const s = setup({ verifiers: { 'start-kiosk': v.verifier } });
    const id = await s.store.insert(kioskDown());
    await s.fixer.run(id, 'start-kiosk', 'systemadmin');
    await flush();
    assert.equal(v.calls.before, 1, 'the before round runs before the start');
    s.settle({ success: true, message: 'Server started successfully' });
    await flush(); await flush();
    assert.deepEqual(v.calls.after, [true]);
    assert.equal(s.fixer.isVerifying(id), true, 'the checks still run');
    v.finish();
    await flush(); await flush();
    assert.equal(s.fixer.isVerifying(id), false);
    assert.deepEqual(await s.types(id), ['fix', 'fix-done', 'fix-verified']);
    const verified = (await s.store.events(id)).pop();
    assert.equal(verified.detail.ok, true);
    assert.equal(verified.detail.before.at, 'before');
    assert.equal(verified.detail.fix, 'start-kiosk');
    assert.deepEqual(s.calls.audits.map((a) => a.action), ['AIOPS_INCIDENT_FIX', 'AIOPS_INCIDENT_FIX_VERIFIED']);
});

test('a second fix is refused while the checks after the first one still run, and no action is called', async () => {
    const v = fakeVerifier({ action: true, service: true, wall: true, ok: true, rounds: [{}, {}, {}], wanted: 3 });
    const s = setup({ conf: { fixes: { 'start-kiosk': 'auto' } }, verifiers: { 'start-kiosk': v.verifier } });
    const id = await s.store.insert(kioskDown());
    await s.fixer.run(id, 'start-kiosk', 'systemadmin');
    await flush();
    s.settle({ success: true, message: 'Server started successfully' });
    await flush(); await flush();
    assert.equal(s.fixer.isVerifying(id), true);
    assert.equal(s.fixer.isRunning(id), false, 'the start itself has finished, only the checks run');
    await assert.rejects(s.fixer.run(id, 'start-kiosk', 'systemadmin'), (error) => error.status === 409 && error.message === 'A fix is still being checked');
    s.advance(60 * MINUTE);
    assert.equal(await s.fixer.sweep(), 0, 'the automatic sweep does not start it either');
    assert.equal(s.calls.start, 1, 'no second start');
    assert.deepEqual(await s.types(id), ['fix', 'fix-done']);
    v.finish();
    await flush(); await flush();
    assert.equal(s.fixer.isVerifying(id), false);
    await s.fixer.run(id, 'start-kiosk', 'systemadmin');
    await flush(); await flush();
    assert.equal(s.calls.start, 2, 'once the checks are done an approval starts it again');
});

test('failed checks are recorded as not verified', async () => {
    const v = fakeVerifier({ action: true, service: true, wall: false, ok: false, rounds: [{}], wanted: 3 });
    const s = setup({ verifiers: { 'start-kiosk': v.verifier } });
    const id = await s.store.insert(kioskDown());
    await s.fixer.run(id, 'start-kiosk', 'systemadmin');
    await flush();
    s.settle({ success: true, message: 'Server started successfully' });
    await flush(); await flush();
    v.finish();
    await flush(); await flush();
    assert.equal((await s.store.events(id)).pop().detail.ok, false);
    assert.equal(s.calls.audits.pop().action, 'AIOPS_INCIDENT_FIX_NOT_VERIFIED');
});

test('no checks after a failed start, on a test incident or in a dry run', async () => {
    const failed = fakeVerifier({ ok: true });
    const s = setup({ verifiers: { 'start-kiosk': failed.verifier } });
    const id = await s.store.insert(kioskDown());
    await s.fixer.run(id, 'start-kiosk', 'systemadmin');
    await flush();
    s.settle({ success: false, error: 'Kiosk server did not become reachable within 30 seconds of the start command' });
    await flush(); await flush();
    assert.deepEqual(failed.calls.after, []);
    assert.equal(s.fixer.isVerifying(id), false);
    assert.deepEqual(await s.types(id), ['fix', 'fix-done']);

    const quiet = fakeVerifier({ ok: true });
    const t = setup({ verifiers: { 'start-kiosk': quiet.verifier } });
    const testId = await t.store.insert(kioskDown({ fingerprint: 'test:kiosk:abc' }));
    await t.fixer.run(testId, 'start-kiosk', 'systemadmin');
    const dry = setup({ automation: 'dry-run', verifiers: { 'start-kiosk': quiet.verifier } });
    const dryId = await dry.store.insert(kioskDown());
    await dry.fixer.run(dryId, 'start-kiosk', 'automatic (approved in Settings)', { automatic: true });
    await flush(); await flush();
    assert.equal(quiet.calls.before, 0);
    assert.deepEqual(quiet.calls.after, []);
});

test('the check state: checking, verified or not verified, and nothing once the fix ran again', () => {
    const at = (min) => new Date(START + min * MINUTE).toISOString();
    const done = { type: 'fix-done', at: at(1), detail: { ok: true } };
    const good = { type: 'fix-verified', at: at(2), detail: { ok: true, action: true, service: true, wall: true, rounds: [{}, {}, {}], wanted: 3 } };
    const bad = { type: 'fix-verified', at: at(2), detail: { ok: false, action: true, service: false, wall: false, rounds: [{}], wanted: 3 } };
    assert.deepEqual(fixes.fixCheck(done, null, true), { state: 'checking' });
    assert.equal(fixes.fixCheck(done, null), null, 'no checks ran');
    assert.deepEqual(fixes.fixCheck(done, good), { state: 'verified', action: true, service: true, wall: true, level: 3, path: null, rounds: 3, wanted: 3, at: at(2) },
        'a record from before the levels gets the level its outcomes reached');
    assert.equal(fixes.fixCheck(done, bad).state, 'not-verified');
    assert.equal(fixes.fixCheck(done, bad).service, false);
    assert.equal(fixes.fixCheck(done, bad).level, 1);
    const signedOff = { type: 'fix-verified', at: at(2), detail: { ...good.detail, submission: true, level: 4, path: { at: at(2), ok: true, steps: { start: 'ok', db: 'ok', questions: 'ok', save: 'ok' }, reason: null } } };
    assert.deepEqual(fixes.fixCheck(done, signedOff), { state: 'verified', action: true, service: true, wall: true, level: 4, path: { ok: true, reason: null }, rounds: 3, wanted: 3, at: at(2) });
    const noSignOff = { type: 'fix-verified', at: at(2), detail: { ...good.detail, level: 3, path: { at: at(2), ok: false, steps: { save: 'down' }, reason: 'Saving a sign off: A sign off could not be saved: ER_LOCK_WAIT_TIMEOUT' } } };
    assert.deepEqual(fixes.fixCheck(done, noSignOff).path, { ok: false, reason: 'Saving a sign off: A sign off could not be saved: ER_LOCK_WAIT_TIMEOUT' });
    assert.equal(fixes.fixCheck(done, noSignOff).state, 'verified', 'a failed test sign off does not undo the kiosk fix');
    const odd = { type: 'fix-verified', at: at(2), detail: { ...good.detail, level: 9 } };
    assert.equal(fixes.fixCheck(done, odd).level, 3, 'a level the outcomes do not back is not believed');
    assert.equal(fixes.fixCheck({ ...done, at: at(3) }, good), null, 'checks of an earlier run do not count for a new one');
    const status = fixes.fixStatus({ lastFix: { type: 'fix', at: at(0), detail: {} }, lastDone: done, lastVerified: good, nowMs: START + 2 * MINUTE });
    assert.equal(status.state, 'started');
    assert.equal(status.check.state, 'verified');
});

test('two approvals that arrive together start the kiosk once: the second gets "already running"', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    const answers = await Promise.allSettled([s.fixer.run(id, 'start-kiosk', 'tab one'), s.fixer.run(id, 'start-kiosk', 'tab two')]);
    await flush();
    assert.deepEqual(answers.map((a) => a.status).sort(), ['fulfilled', 'rejected']);
    const refused = answers.find((a) => a.status === 'rejected').reason;
    assert.equal(refused.status, 409);
    assert.match(refused.message, /already running/);
    assert.equal(s.calls.start, 1);
    assert.deepEqual(await s.types(id), ['fix'], 'one run on the timeline');
});

test('the lock is let go when the run cannot be recorded, so a later approval still works', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    const addEvent = s.store.addEvent;
    s.store.addEvent = async () => { throw new Error('database gone'); };
    await assert.rejects(s.fixer.run(id, 'start-kiosk', 'systemadmin'), /database gone/);
    assert.equal(s.fixer.isRunning(id), false);
    assert.equal(s.calls.start, 0);
    s.store.addEvent = addEvent;
    assert.deepEqual(await s.fixer.run(id, 'start-kiosk', 'systemadmin'), { started: true, done: false });
});

test('a fresh fixer after a restart in the middle of a fix does not start the kiosk again too soon', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'auto' } } });
    const id = await s.store.insert(kioskDown());
    const at = (min) => new Date(START + min * MINUTE).toISOString();
    // the server before this one recorded a run by itself 2 minutes ago and stopped before its answer
    await s.store.addEvent(id, 'fix', { fix: 'start-kiosk', automatic: true, attempt: 'old-1' }, at(-2));
    assert.equal(await s.fixer.sweep(), 0, 'the run on the timeline counts like one tried here');
    assert.equal(s.calls.start, 0);
    s.advance(7 * MINUTE);
    assert.equal(await s.fixer.sweep(), 0, '9 minutes after it: still within the 10 minutes between runs');
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 1, '10 minutes after it: the second try');

    // an approved start before the restart keeps the shared 5 minute gap
    const t = setup({ conf: { fixes: { 'start-kiosk': 'auto' } } });
    const other = await t.store.insert(kioskDown());
    await t.store.addEvent(other, 'fix', { fix: 'start-kiosk', by: 'Admin', attempt: 'old-2' }, at(-4));
    assert.equal(await t.fixer.sweep(), 0, '4 minutes after an approved start');
    t.advance(MINUTE);
    assert.equal(await t.fixer.sweep(), 1, '5 minutes after it');
});

test('the checks of one attempt never count for another, and a reopened incident is on offer again', () => {
    const at = (min) => new Date(START + min * MINUTE).toISOString();
    const fix = { type: 'fix', at: at(0), detail: { attempt: 'a-2' } };
    const done = { type: 'fix-done', at: at(1), detail: { ok: true, attempt: 'a-2' } };
    const good = (attempt) => ({ type: 'fix-verified', at: at(2), detail: { ok: true, action: true, service: true, wall: true, rounds: [{}], wanted: 1, attempt } });
    assert.equal(fixes.fixCheck(done, good('a-2')).state, 'verified');
    assert.equal(fixes.fixCheck(done, good('a-1')), null, 'checks written later by an earlier attempt');
    assert.equal(fixes.fixCheck(done, good(undefined)).state, 'verified', 'a record from before attempt ids goes by time');

    const runs = { lastFix: fix, lastDone: done, lastVerified: good('a-2'), nowMs: START + 6 * MINUTE };
    assert.equal(fixes.fixStatus(runs).check.state, 'verified', 'same episode: the result shows');
    const reopened = fixes.fixStatus({ ...runs, sinceMs: START + 5 * MINUTE });
    assert.deepEqual(reopened, { state: 'offer' }, 'reopened after the run: the old verified result no longer shows');
    assert.equal(fixes.fixStatus({ lastFix: fix, nowMs: START + 6 * MINUTE, sinceMs: START + 5 * MINUTE }).state, 'offer',
        'a run of the earlier episode with no answer is not "failed" on the new one');
});

test('the audit line of a run by itself is written before anything starts, so the Audit Logs page only says it was due', async () => {
    const dry = setup({ automation: 'dry-run', conf: { fixes: { 'start-kiosk': 'auto' } } });
    const id = await dry.store.insert(kioskDown());
    assert.equal(await dry.fixer.sweep(), 1);
    assert.equal(dry.calls.start, 0, 'nothing was started');
    const page = vm.createContext({});
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../frontend/admin/js/audit.js'), 'utf8'), page);
    assert.deepEqual(dry.calls.audits.map(({ action }) => page.auditSentence({ action, target_type: 'incident', target_id: id }).text), [`was due to run a fix for incident #${id} by itself`]);
    // an approval can find the kiosk server running, so no line of a fix says that something was started
    assert.deepEqual(['AIOPS_INCIDENT_FIX', 'AIOPS_INCIDENT_FIX_VERIFIED', 'AIOPS_INCIDENT_FIX_NOT_VERIFIED'].map((action) => page.auditSentence({ action, target_type: 'incident', target_id: id }).text),
        [`approved a fix for incident #${id}`, `asked for the fix on incident #${id}, and the checks after that passed`, `asked for the fix on incident #${id}, but the checks after that failed`]);
});
// <Jun Kai end>
