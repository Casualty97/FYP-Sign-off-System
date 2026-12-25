// Owner: Role 3, Jun Kai.
// Unit tests for a run of a fix whose 'fix' event the read guard gave up (backend/features/aiops/fixes.js, fixRuns.js
// and core/readGuard.js): nothing is started without the saved event. MySQL had got the event, so it can still land on
// the timeline later. The run is then written down as not started, and it is no try and no start anywhere: not for the
// fixer, not on the Maintenance page (the real routes and the real page) and not in the last fault email. The memory
// store, a fake clock and a fake kiosk start, so nothing is ever started. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('events');
const incidents = require('../../backend/features/aiops/incidents');
const fixes = require('../../backend/features/aiops/fixes');
const fixRuns = require('../../backend/features/aiops/fixRuns');
const { createReadGuard } = require('../../backend/core/readGuard');
const { endingOf } = require('../../backend/features/aiops/faultMail');
const { incidentRoutes, incidentPage } = require('./helpers/incidentPage');

const START = Date.parse('2026-11-12T02:00:00Z');
const MINUTE = 60 * 1000;
const AUTO = 'automatic (approved in Settings)';
const flush = async () => { for (let i = 0; i < 6; i++) await new Promise((resolve) => setImmediate(resolve)); };

const kioskDown = (over = {}) => ({
    fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', status: 'open',
    title: 'Kiosk server down (2 checks in a row)', opened_at: new Date(START).toISOString(), last_seen_at: new Date(START).toISOString(), ...over
});

// what the read guard hands back for a statement it gave up after MySQL had got it, and for one it did not send
const givenUp = () => Object.assign(new Error('The database did not answer within 8 seconds'), { code: 'ETIMEDOUT', waitedMs: 8000, sent: true });
const notSent = () => Object.assign(new Error('The database does not answer'), { code: 'ETIMEDOUT' });

// A fixer over the memory store. w.fail: the error the next 'fix' event ends with, and w.land() then writes that event
// as MySQL would when it ends the statement late. w.failDone: the error the next 'fix-done' event ends with, and with
// w.doneLands that event is saved all the same.
function setup({ conf = {}, automation = 'on' } = {}) {
    let t = START;
    const base = incidents.memoryStore();
    const w = { fail: null, failDone: null, doneLands: false, landings: [], reads: 0 };
    const store = {
        ...base,
        async addEvent(id, type, detail, at) {
            if (type === 'fix' && w.fail) {
                const error = w.fail;
                w.fail = null;
                w.landings.push(() => base.addEvent(id, type, detail, at));
                throw error;
            }
            if (type === 'fix-done' && w.failDone) {
                const error = w.failDone;
                w.failDone = null;
                if (w.doneLands) await base.addEvent(id, type, detail, at); // given up, but MySQL saved it
                throw error;
            }
            return base.addEvent(id, type, detail, at);
        },
        async events(id) { w.reads++; return base.events(id); }
    };
    w.land = async () => { for (const landing of w.landings.splice(0)) await landing(); };
    const calls = { start: 0, noted: [], audits: [] };
    let answer = null;
    const shared = { last: 0 };
    const world = { wanted: true };
    const fixer = fixes.createFixer({
        store,
        settings: () => ({ offerFixes: true, fixes: { 'start-kiosk': 'auto' }, ...conf }),
        actions: { 'start-kiosk': () => { calls.start++; return new Promise((resolve) => { answer = resolve; }); } },
        stillNeeded: { 'start-kiosk': async () => true },
        allowAuto: () => world.wanted,
        lastAttempt: () => shared.last,
        noteAttempt: (at) => { calls.noted.push(at); shared.last = at; },
        gapMs: () => 5 * MINUTE,
        automation: () => automation,
        audit: (action, by, id) => calls.audits.push({ action, by, id }),
        now: () => new Date(t)
    });
    return {
        store, base, fixer, calls, w, world,
        now: () => t,
        advance: (ms) => { t += ms; },
        // the kiosk start that is running answers
        answer: async (result) => { answer(result); await flush(); },
        shape: async (id) => (await base.events(id)).map((e) => e.type + (e.detail.notStarted ? ':not-started' : e.type === 'fix-done' ? (e.detail.ok ? ':ok' : ':failed') : '')),
        limits: async (id) => fixes.fixLimits(await base.get(id), await base.events(id), { mode: 'auto', automation: 'on' })
    };
}

test('a run whose record was given up starts nothing, and once the record has landed the next check writes "not started" and makes the real start', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    s.w.fail = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    assert.deepEqual([s.calls.start, s.calls.noted.length, s.calls.audits.length], [0, 0, 0], 'no start, no start record and no audit line');
    assert.deepEqual(await s.shape(id), []);

    // the record has not landed yet: nothing is written about it, and nothing starts
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 0);
    assert.deepEqual([await s.shape(id), s.calls.start], [[], 0]);

    // it lands, with the time of the run. The next check says what it was, and the kiosk server is started at that check
    await s.w.land();
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    assert.deepEqual(await s.shape(id), ['fix', 'fix-done:not-started', 'fix']);
    assert.equal(s.calls.start, 1, 'exactly one start');
    const [first, off, second] = await s.base.events(id);
    assert.deepEqual(off.detail, { fix: 'start-kiosk', ok: false, notStarted: true, message: fixes.NOT_STARTED, attempt: first.detail.attempt });
    assert.equal(fixes.NOT_STARTED, 'Not started: the database did not save the record of the start in time');
    assert.deepEqual([first.at, off.at], [new Date(START).toISOString(), new Date(START).toISOString()], 'it is dated when it was called off, not when it was found');
    assert.notEqual(second.detail.attempt, first.detail.attempt);
    assert.deepEqual(s.calls.audits, [{ action: 'AIOPS_INCIDENT_FIX_AUTO', by: AUTO, id }], 'one audit line, of the real start');
    assert.deepEqual(s.calls.noted, [START + 2 * MINUTE]);

    // it was no try: the fix still runs by itself 2 times, and the limits on the page say so
    assert.deepEqual([(await s.limits(id)).used, (await s.limits(id)).left], [1, 1]);
    await s.answer({ success: false, error: 'did not come up' });
    s.advance(11 * MINUTE);
    assert.equal(await s.fixer.sweep(), 1, 'the second real try');
    await flush();
    await s.answer({ success: false, error: 'did not come up' });
    assert.equal(s.calls.start, 2);
    s.advance(11 * MINUTE);
    assert.equal(await s.fixer.sweep(), 0);
    assert.deepEqual(await s.shape(id), ['fix', 'fix-done:not-started', 'fix', 'fix-done:failed', 'fix', 'fix-done:failed', 'fix-stopped']);
    assert.deepEqual((await s.base.events(id)).pop().detail, { fix: 'start-kiosk', tries: 2 });
});

test('a real run that failed, then a run that was called off: 1 of 2 tries is used, and the page, the limits and the runs agree', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    await s.answer({ success: false, error: 'did not come up' });
    s.advance(11 * MINUTE);
    s.w.fail = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    await s.w.land();
    // the record is on the timeline and the next check has not run yet: until then it reads as a start with no answer
    assert.equal((await s.limits(id)).used, 2);

    // the next check says what it was. Operating Hours keep the kiosk off, so no new run hides the state
    s.world.wanted = false;
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 0);
    assert.deepEqual(await s.shape(id), ['fix', 'fix-done:failed', 'fix', 'fix-done:not-started']);
    const events = await s.base.events(id);
    const limits = await s.limits(id);
    assert.deepEqual([limits.used, limits.left, limits.stop], [1, 1, undefined]);
    assert.equal(limits.notBefore, new Date(START + 10 * MINUTE).toISOString(), 'the wait counts from the real run');
    assert.deepEqual(fixes.triesOf(events), { newest: events[0], runs: 1 });
    // the runs the fault emails and the diagnosis read: the real one only
    const runs = fixRuns.fixRuns(fixRuns.inOrder(events));
    assert.deepEqual(runs.map((run) => [run.at, run.started, run.message]), [[new Date(START).toISOString(), false, 'did not come up']]);
    // the page: both events of the run that was called off carry the mark, and it is not the newest fix
    assert.deepEqual(fixRuns.shownEvents(events).map((e) => !!e.notStarted), [false, false, true, true]);
    assert.equal(fixRuns.fixRun({ fix: events[2], done: events[3] }), null);
    assert.deepEqual(fixes.fixStatus({ lastFix: events[2], lastDone: events[3], nowMs: s.now() }), { state: 'offer' });
    // a newer run that has no answer yet is told as running, not as the old "not started"
    const newer = { id: 9, type: 'fix', at: new Date(s.now()).toISOString(), detail: { fix: 'start-kiosk', by: AUTO, automatic: true, attempt: 'later-1' } };
    assert.equal(fixes.fixStatus({ lastFix: newer, lastDone: events[3], nowMs: s.now() + 1000 }).state, 'running');
    assert.equal(fixRuns.fixRun({ fix: newer, done: events[3] }).ok, null);

    // the kiosk is wanted again: the second real try comes at once, because the wait counts from the first real run
    s.world.wanted = true;
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    assert.equal(s.calls.start, 2);
    assert.equal(s.calls.audits.filter((a) => a.action === 'AIOPS_INCIDENT_FIX_AUTO').length, 2, 'audit lines of the two real starts only');
});

test('a record that never lands: nothing is written about it, the next run waits 10 minutes as before, and it is forgotten when the incident closes', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    s.w.fail = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    for (let minute = 1; minute < 10; minute++) {
        s.advance(MINUTE);
        assert.equal(await s.fixer.sweep(), 0, `minute ${minute}`);
    }
    assert.deepEqual([await s.shape(id), s.calls.start], [[], 0]);
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    assert.deepEqual([await s.shape(id), s.calls.start], [['fix'], 1]);
    await s.answer({ success: true, message: 'Kiosk server started' });

    // while the incident is open the timeline is looked at for the record at every check, and no longer once it closed
    s.advance(MINUTE);
    let before = s.w.reads;
    await s.fixer.sweep();
    assert.ok(s.w.reads > before, 'the timeline was read for the record');
    await s.store.update(id, { status: 'resolved', resolved_at: new Date(s.now()).toISOString(), resolved_by: 'auto' });
    await s.fixer.sweep();
    before = s.w.reads;
    s.advance(MINUTE);
    await s.fixer.sweep();
    assert.equal(s.w.reads, before, 'nothing is read for it any more');
    assert.deepEqual(await s.shape(id), ['fix', 'fix-done:ok']);
});

test('a record that lands after its incident closed is still answered, once', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    s.w.fail = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    await s.store.update(id, { status: 'resolved', resolved_at: new Date(s.now()).toISOString(), resolved_by: 'auto' });
    await s.w.land();
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 0);
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 0);
    assert.deepEqual([await s.shape(id), s.calls.start, s.calls.audits.length], [['fix', 'fix-done:not-started'], 0, 0]);
});

test('an error of a record that was not sent, or that MySQL refused, leaves nothing to answer later', async () => {
    for (const error of [notSent(), Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:3306'), { code: 'ECONNREFUSED' })]) {
        const s = setup();
        const id = await s.store.insert(kioskDown());
        s.w.fail = error;
        assert.equal(await s.fixer.sweep(), 0);
        // were it written after all, nothing would call it "not started": only a record that MySQL had got is waited for
        await s.w.land();
        const reads = s.w.reads;
        s.advance(MINUTE);
        assert.equal(await s.fixer.sweep(), 0);
        assert.deepEqual([await s.shape(id), s.calls.start], [['fix'], 0], error.message);
        assert.equal(s.w.reads, reads, 'the timeline is not read for it');
    }
});

test('the "not started" line that cannot be written is tried again at the next check, and is written once', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    s.w.fail = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    await s.w.land();
    s.advance(MINUTE);
    s.w.failDone = notSent();
    await assert.rejects(() => s.fixer.sweep(), /The database does not answer/);
    assert.deepEqual([await s.shape(id), s.calls.start], [['fix'], 0], 'nothing starts at a check that could not write it');
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    s.advance(MINUTE);
    await s.fixer.sweep();
    assert.deepEqual([await s.shape(id), s.calls.start], [['fix', 'fix-done:not-started', 'fix'], 1]);
});

test('the "not started" line that was given up but saved is not written a second time', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    s.w.fail = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    await s.w.land();
    s.advance(MINUTE);
    s.w.failDone = givenUp();
    s.w.doneLands = true;
    await assert.rejects(() => s.fixer.sweep(), /did not answer within 8 seconds/);
    assert.deepEqual(await s.shape(id), ['fix', 'fix-done:not-started']);
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    assert.deepEqual([await s.shape(id), s.calls.start], [['fix', 'fix-done:not-started', 'fix'], 1]);
});

test('the result of a start that was given up but saved is not written a second time, as a start that failed', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    // the database freezes while the check that made the start still runs, and saves the result later
    s.w.failDone = givenUp();
    s.w.doneLands = true;
    await s.answer({ success: true, message: 'The kiosk server was started' });
    assert.deepEqual(await s.shape(id), ['fix', 'fix-done:ok']);
    const [run] = fixRuns.fixRuns(fixRuns.inOrder(await s.base.events(id)));
    assert.deepEqual([run.started, run.message], [true, 'The kiosk server was started'], 'the page and the emails say that the start went through');
});

test('a later run whose record could not be sent keeps its wait of 10 minutes when an older record lands after it', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    s.w.fail = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    const older = s.w.landings.splice(0);
    // 10 minutes later the next run by itself is due, and its record is not sent at all
    s.advance(10 * MINUTE);
    s.w.fail = notSent();
    assert.equal(await s.fixer.sweep(), 0);
    s.w.landings.splice(0);
    for (const landing of older) await landing();
    for (let i = 1; i < 10; i++) {
        s.advance(MINUTE);
        assert.equal(await s.fixer.sweep(), 0, `minute ${i} after the second run: its wait still holds`);
    }
    assert.deepEqual([await s.shape(id), s.calls.start], [['fix', 'fix-done:not-started'], 0]);
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    assert.equal(s.calls.start, 1);
});

test('two runs in a row that were called off are two "not started" lines, and the third run is the first try', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    for (let i = 0; i < 2; i++) {
        s.w.fail = givenUp();
        assert.equal(await s.fixer.sweep(), 0, `run ${i + 1} was called off`);
        await s.w.land();
        s.advance(MINUTE);
    }
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    assert.deepEqual(await s.shape(id), ['fix', 'fix-done:not-started', 'fix', 'fix-done:not-started', 'fix']);
    assert.deepEqual([s.calls.start, (await s.limits(id)).used], [1, 1]);
});

test('an approval by an admin that was called off is answered the same way, and the waits of the runs by itself are untouched', async () => {
    const s = setup({ conf: { fixes: { 'start-kiosk': 'ask' } } });
    const id = await s.store.insert(kioskDown());
    s.w.fail = givenUp();
    await assert.rejects(() => s.fixer.run(id, 'start-kiosk', 'Admin'), /did not answer within 8 seconds/);
    assert.equal(s.fixer.isRunning(id), false, 'the lock is let go');
    await s.w.land();
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 0);
    assert.deepEqual([await s.shape(id), s.calls.start, s.calls.audits.length], [['fix', 'fix-done:not-started'], 0, 0]);
    assert.deepEqual(fixes.triesOf(await s.base.events(id)), { newest: null, runs: 0 });
    // the admin approves again and the kiosk server is started
    await s.fixer.run(id, 'start-kiosk', 'Admin');
    await flush();
    assert.equal(s.calls.start, 1);
});

test('a dry run whose record was saved and whose answer was given up is not called off', async () => {
    const s = setup({ automation: 'dry-run' });
    const id = await s.store.insert(kioskDown());
    s.w.failDone = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    assert.deepEqual(await s.shape(id), ['fix']);
    for (let i = 0; i < 12; i++) {
        s.advance(MINUTE);
        assert.equal(await s.fixer.sweep(), 0);
    }
    assert.deepEqual([await s.shape(id), s.calls.start], [['fix'], 0], 'its record was saved, so nothing says "not started"');
});

test('a store that cannot list the events of an incident: nothing is answered, and the runs by itself go on', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    s.w.fail = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    s.store.events = undefined;
    s.advance(10 * MINUTE);
    assert.equal(await s.fixer.sweep(), 1);
    await flush();
    assert.deepEqual([await s.shape(id), s.calls.start], [['fix'], 1]);
});

test('a later run by itself keeps its own wait when an older record lands after it', async () => {
    const s = setup();
    const id = await s.store.insert(kioskDown());
    s.w.fail = givenUp();
    assert.equal(await s.fixer.sweep(), 0);
    const older = s.w.landings.splice(0);
    s.advance(10 * MINUTE);
    assert.equal(await s.fixer.sweep(), 1, 'the real run, 10 minutes after the one that was called off');
    await flush();
    await s.answer({ success: false, error: 'did not come up' });
    for (const landing of older) await landing();
    s.advance(MINUTE);
    assert.equal(await s.fixer.sweep(), 0, 'the older record is answered, and the wait after the real run still holds');
    assert.equal(s.calls.start, 1);
    assert.equal((await s.limits(id)).used, 1);
});

test('the incident store on MySQL hands the error of its write on as it came, with the mark that MySQL had got it', async () => {
    const error = givenUp();
    const db = { run(sql, params, done) { done.call({ lastID: null, changes: 0 }, error); } };
    const store = incidents.sqlStore(db);
    await assert.rejects(() => store.addEvent(1, 'fix', { fix: 'start-kiosk' }, new Date(START).toISOString()), (thrown) => thrown === error && thrown.sent === true);
});

// One kiosk incident of 9:00 am Singapore time with these events ([minute, type, detail]) on the real page at the
// minute now, and for a closed one what the last fault email says about how it ended
const NINE = Date.parse('2026-12-23T01:00:00Z');
const minute = (n) => new Date(NINE + n * MINUTE).toISOString();
const routes = incidentRoutes();
async function shown(events, { now = 30, closed = null } = {}) {
    const store = incidents.memoryStore();
    routes.engine.conf = { fixes: { 'start-kiosk': 'auto' } };
    const id = await store.insert({
        fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, occurrences: 1,
        status: closed === null ? 'open' : 'resolved', opened_at: minute(0), last_seen_at: minute(10), resolved_at: closed === null ? null : minute(closed), resolved_by: closed === null ? null : 'auto', verdict: null
    });
    for (const [n, type, detail] of events) await store.addEvent(id, type, detail, minute(n));
    const clock = Date.now;
    Date.now = () => NINE + now * MINUTE;
    try {
        const row = (await routes.list(store)).find((i) => i.id === id);
        const card = await routes.card(store, id);
        return { ...incidentPage(Date.now()).show(row, card), row, card, mail: closed === null ? null : endingOf(await store.get(id), await store.events(id), minute(0), {}).lines.join(' ') };
    } finally { Date.now = clock; }
}
const BY_ITSELF = { fix: 'start-kiosk', by: AUTO, automatic: true, test: false, dryRun: false };
const REAL = [[1, 'fix', { ...BY_ITSELF, attempt: 'a0' }], [2, 'fix-done', { fix: 'start-kiosk', ok: false, message: 'did not come up', attempt: 'a0' }]];
const CALLED_OFF = [[12, 'fix', { ...BY_ITSELF, attempt: 'a1' }], [12, 'fix-done', { fix: 'start-kiosk', ok: false, notStarted: true, message: fixes.NOT_STARTED, attempt: 'a1' }]];
const QUIET = [[20, 'resolved', { auto: true }]];
const STEPS = '9:12 am Due by itself: start the kiosk server (nothing was started) 9:12 am Not started: the database did not save the record of the start in time';

test('the page and the email about a run that was called off: no fix ran, both tries are left, and the timeline says what happened', async () => {
    const open = await shown(CALLED_OFF, { now: 14 });
    assert.equal(open.row.fixRun, null);
    assert.deepEqual([open.card.fix.status, open.card.fix.limits.used, open.card.fix.limits.left], [{ state: 'offer' }, 0, 2]);
    assert.ok(open.fix.startsWith('Start the kiosk server It runs by itself at the next check, if the kiosk server still does not answer. At most 2 runs by itself on this incident: 2 left.'), open.fix);
    assert.ok(open.file.includes(`No fix was approved The fix &quot;Start the kiosk server&quot; is set to run by itself`), open.file);
    assert.ok(open.file.includes(`3 What the kiosk did ${STEPS} 4 How it ended`), open.file);
    assert.deepEqual([open.ran, open.dot], [false, ''], 'the timeline does not list it under Fixes');
    for (const place of ['fix', 'file', 'tip', 'panel', 'feed']) assert.equal(/fix ran|ran by itself|recorded as failed|No answer was recorded/i.test(open[place]), false, `${place}: ${open[place]}`);

    // closed with nothing else on it: the page and the email say that no fix was run, as for an incident without the run
    const closed = await shown([...CALLED_OFF, ...QUIET], { closed: 20 });
    const plain = await shown(QUIET, { closed: 20 });
    assert.equal(closed.sentence, 'The alarm was last on at 9:10 am. At 9:20 am it was off, so the incident closed by itself. No fix was run from this incident. The app cannot say what ended the fault.');
    assert.deepEqual([closed.sentence, closed.title, closed.tip, closed.mail], [plain.sentence, plain.title, plain.tip, plain.mail]);
    assert.ok(closed.mail.includes('No fix was run from this incident.'), closed.mail);
    assert.ok(closed.file.includes(`${STEPS} 9:20 am The alarm was off, so the incident closed`), closed.file);
});

test('the page and the email after a real run that failed and a run that was called off: the real run stays the last one, with 1 try left', async () => {
    const both = await shown([...REAL, ...CALLED_OFF], { now: 14 });
    const real = await shown(REAL, { now: 14 });
    assert.deepEqual(both.row.fixRun, real.row.fixRun);
    assert.equal(both.row.fixRun.began, minute(1));
    assert.deepEqual([both.card.fix.status, both.card.fix.limits], [real.card.fix.status, real.card.fix.limits]);
    assert.deepEqual([both.card.fix.status.state, both.card.fix.status.message, both.card.fix.limits.used, both.card.fix.limits.left], ['failed', 'did not come up', 1, 1]);
    assert.deepEqual([both.fix, both.tip, both.dot, both.ran, both.feed], [real.fix, real.tip, real.dot, real.ran, real.feed]);
    assert.ok(both.fix.startsWith('Fix ran by itself The start is recorded as failed. The fix &quot;Start the kiosk server&quot; ran at 9:02 am. did not come up.'), both.fix);
    assert.ok(both.file.includes(`9:01 am Ran by itself: start the kiosk server 9:02 am The start is recorded as failed: did not come up ${STEPS} 4 How it ended`), both.file);

    const closed = await shown([...REAL, ...CALLED_OFF, ...QUIET], { closed: 20 });
    const without = await shown([...REAL, ...QUIET], { closed: 20 });
    assert.deepEqual([closed.sentence, closed.title, closed.tip, closed.mail], [without.sentence, without.title, without.tip, without.mail]);
    assert.ok(closed.mail.startsWith('At 9:01 am the app ran the fix "Start the kiosk server" by itself, but the start is recorded as failed: did not come up.'), closed.mail);
    assert.equal(/9:12 am/.test(closed.mail), false, 'the email names no run at 9:12 am');

    // a newer real run with no answer yet, after the run that was called off: it is the one the page tells, as running
    const newer = await shown([...REAL, ...CALLED_OFF, [13, 'fix', { ...BY_ITSELF, attempt: 'a2' }]], { now: 14 });
    assert.deepEqual([newer.row.fixRun.began, newer.row.fixRun.ok, newer.card.fix.status.state, newer.card.fix.limits.used], [minute(13), null, 'running', 2]);
});

test('the page words a run that was called off by who asked for it, and the list still comes when a timeline cannot be read', async () => {
    const off = (attempt) => [12, 'fix-done', { ...CALLED_OFF[1][2], attempt }];
    const jane = await shown([[12, 'fix', { ...BY_ITSELF, by: 'jane', automatic: false, attempt: 'a1' }], off('a1')], { now: 14 });
    assert.ok(jane.file.includes('9:12 am jane approved: start the kiosk server (nothing was started) 9:12 am Not started: the database did not save the record of the start in time'), jane.file);
    assert.ok(jane.file.includes('No fix was approved'), jane.file);
    // a record that does not say who asked
    const nobody = await shown([[12, 'fix', { fix: 'start-kiosk', attempt: 'a1' }], off('a1')], { now: 14 });
    assert.ok(nobody.file.includes('9:12 am A fix was asked for (nothing was started). Who started the fix is not recorded 9:12 am Not started:'), nobody.file);

    // the list: the timeline of this incident cannot be read, so the run before the one that was called off is not known
    const store = incidents.memoryStore();
    routes.engine.conf = { fixes: { 'start-kiosk': 'auto' } };
    const id = await store.insert({
        fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, occurrences: 1,
        status: 'open', opened_at: minute(0), last_seen_at: minute(10), resolved_at: null, resolved_by: null, verdict: null
    });
    for (const [n, type, detail] of [...REAL, ...CALLED_OFF]) await store.addEvent(id, type, detail, minute(n));
    store.events = async () => { throw new Error('the timeline cannot be read'); };
    const clock = Date.now;
    Date.now = () => NINE + 14 * MINUTE;
    try {
        const [row] = await routes.list(store);
        assert.deepEqual([row.id, row.fixRun, row.fix.state, row.fix.limits], [id, null, 'offer', null]);
    } finally { Date.now = clock; }
});

test('the list reads a whole timeline only for an incident whose newest answer is of a run that was called off', async () => {
    const store = incidents.memoryStore();
    routes.engine.conf = { fixes: { 'start-kiosk': 'ask' } }; // Ask first: the list needs no timeline for the next run
    const row = (fingerprint) => ({
        fingerprint, detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, occurrences: 1,
        status: 'open', opened_at: minute(0), last_seen_at: minute(10), resolved_at: null, resolved_by: null, verdict: null
    });
    const plain = await store.insert(row('services:down:kiosk'));
    const off = await store.insert(row('services:down:kiosk:2'));
    for (const [n, type, detail] of REAL) await store.addEvent(plain, type, detail, minute(n));
    for (const [n, type, detail] of [...REAL, ...CALLED_OFF]) await store.addEvent(off, type, detail, minute(n));
    const read = [];
    const events = store.events;
    store.events = (id) => { read.push(id); return events(id); };
    const clock = Date.now;
    Date.now = () => NINE + 14 * MINUTE;
    try {
        const rows = await routes.list(store);
        assert.deepEqual(read, [off]);
        assert.deepEqual(rows.map((r) => r.fixRun && r.fixRun.began).sort(), [minute(1), minute(1)], 'both tell the real run');
    } finally { Date.now = clock; }
});

// The whole way with the real read guard: the 'fix' event is an INSERT on a pool whose MySQL freezes for 45 seconds
function frozenWorld() {
    let at = START;
    let waiting = [];
    const timers = {
        setTimeout(fn, ms) { const timer = { at: at + ms, fn, unref() {} }; waiting.push(timer); return timer; },
        clearTimeout(timer) { waiting = waiting.filter((other) => other !== timer); },
        setImmediate
    };
    const advance = async (ms) => {
        const end = at + ms;
        for (;;) {
            await flush();
            const next = waiting.filter((timer) => timer.at <= end).sort((a, b) => a.at - b.at)[0];
            if (!next) break;
            waiting = waiting.filter((timer) => timer !== next);
            at = Math.max(at, next.at);
            next.fn();
        }
        at = end;
        await flush();
    };
    const w = { frozen: false, freezeAt: null, held: [] };
    const base = incidents.memoryStore();
    // every statement is one query of the pool: it runs when MySQL answers, at once or when the freeze ends.
    // w.freezeAt: MySQL freezes as the first statement that matches it arrives
    const pool = new EventEmitter();
    pool.query = (sql, params, done) => {
        const go = () => params.effect().then((value) => done(null, value), (error) => done(error));
        if (w.freezeAt && w.freezeAt.test(sql)) { w.frozen = true; w.freezeAt = null; }
        if (w.frozen) w.held.push(go); else setImmediate(go);
    };
    pool.execute = pool.query;
    pool.getConnection = () => {};
    const connect = () => {
        const connection = new EventEmitter();
        connection.stream = { unref() {}, destroy() {} };
        connection.query = (sql, callback) => { const go = () => callback(null, [{ 1: 1 }]); if (w.frozen) w.held.push(go); else setImmediate(go); };
        return connection;
    };
    const guard = createReadGuard({ pool, connect, now: () => at, timers, log: () => {} });
    const through = (sql, effect) => new Promise((resolve, reject) => pool.query(sql, Object.assign([], { effect }), (error, value) => (error ? reject(error) : resolve(value))));
    const store = {
        ...base,
        get: (id) => through('SELECT * FROM incidents WHERE id = ?', () => base.get(id)),
        listOpen: () => through('SELECT * FROM incidents WHERE status <> ?', () => base.listOpen()),
        events: (id) => through('SELECT * FROM incident_events WHERE incident_id = ?', () => base.events(id)),
        addEvent: (id, type, detail, when) => through('INSERT INTO incident_events (incident_id, type) VALUES (?, ?)', () => base.addEvent(id, type, detail, when))
    };
    const calls = { start: [], audits: [] };
    const shared = { last: 0 };
    const fixer = fixes.createFixer({
        store,
        settings: () => ({ offerFixes: true, fixes: { 'start-kiosk': 'auto' } }),
        actions: { 'start-kiosk': async () => { calls.start.push(at - START); return { success: false, error: 'did not come up' }; } },
        stillNeeded: { 'start-kiosk': async () => true },
        lastAttempt: () => shared.last,
        noteAttempt: (when) => { shared.last = when; },
        gapMs: () => 5 * MINUTE,
        automation: () => 'on',
        audit: (action) => calls.audits.push(action),
        now: () => new Date(at)
    });
    // one check of the engine: nothing is done while a statement of an earlier check is still out
    const check = async () => {
        const out = { ran: false, started: 0 };
        const work = guard.round(async () => {
            if (await guard.late()) return;
            out.ran = true;
            out.started = await fixer.sweep().catch(() => 0);
        });
        return { work, out };
    };
    return {
        w, base, guard, fixer, calls, advance, check,
        thaw: async () => { w.frozen = false; for (const go of w.held.splice(0)) go(); await flush(); }
    };
}

test('with the real read guard: MySQL freezes for 45 seconds at the record of the start, and the kiosk server is started once, at the first check after it', async () => {
    const k = frozenWorld();
    const id = await k.base.insert(kioskDown());
    // the first check: the sweep reads the incident and its timeline, and MySQL freezes as the 'fix' event arrives
    k.w.freezeAt = /^INSERT INTO incident_events/;
    const first = await k.check();
    await k.advance(8000);
    await first.work;
    assert.deepEqual([first.out.ran, first.out.started, k.w.frozen], [true, 0, true]);
    assert.equal(k.w.held.length > 0, true, 'the record of the start is held by MySQL');
    assert.deepEqual([k.calls.start, k.calls.audits, (await k.base.events(id)).length], [[], [], 0], 'nothing was started and nothing is on the timeline');
    const waiting = await k.guard.late();
    assert.deepEqual([waiting.code, waiting.held], ['ETIMEDOUT', undefined]);

    // the check half a minute after the first: the statement is still out, so the check does nothing
    await k.advance(22000);
    const during = await k.check();
    await k.advance(4000);
    await during.work;
    assert.deepEqual([during.out.ran, k.calls.start.length], [false, 0]);

    // MySQL answers again 45 seconds after the freeze began: the record lands now
    await k.advance(11000);
    await k.thaw();
    assert.deepEqual((await k.base.events(id)).map((e) => e.type), ['fix']);

    // the next check: the record is answered as not started, and the real start comes at this same check
    await k.advance(15000);
    const after = await k.check();
    await after.work;
    await flush();
    assert.deepEqual([after.out.ran, after.out.started], [true, 1]);
    assert.deepEqual(k.calls.start, [60000], 'one start, at the first check after MySQL answered again');
    const events = await k.base.events(id);
    assert.deepEqual(events.map((e) => e.type + (e.detail.notStarted ? ':not-started' : '')), ['fix', 'fix-done:not-started', 'fix', 'fix-done']);
    assert.deepEqual(k.calls.audits, ['AIOPS_INCIDENT_FIX_AUTO']);
    assert.equal(fixes.fixLimits(await k.base.get(id), events, { mode: 'auto', automation: 'on' }).used, 1);
});
// <Jun Kai end>
