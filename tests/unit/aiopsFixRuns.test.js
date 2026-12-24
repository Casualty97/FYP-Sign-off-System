// Owner: Role 3, Jun Kai.
// Unit tests for what the incident list and an incident's card say about a fix that ran and about how the incident closed
// (backend/features/aiops/fixRuns.js and the two routes that send it): ok stays the answer of the start itself, proof is
// only 'passed' when the check after it passed, and a reason to close is only told when it is recorded.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixRun, fixRuns, closingOf, quietEnd, shownEvents } = require('../../backend/features/aiops/fixRuns');
const { howFixed } = require('../../backend/features/aiops/faultMail');
const { memoryStore, sqlStore } = require('../../backend/features/aiops/incidents');
const { incidentRoutes } = require('./helpers/incidentPage');

const START = Date.parse('2026-12-23T01:00:00Z');
const at = (minute) => new Date(START + minute * 60000).toISOString();
const fix = (id, minute, attempt, more = {}) => ({ id, at: at(minute), type: 'fix', detail: { fix: 'start-kiosk', by: 'jane', automatic: false, test: false, dryRun: false, attempt, ...more } });
const done = (id, minute, attempt, more = {}) => ({ id, at: at(minute), type: 'fix-done', detail: { fix: 'start-kiosk', ok: true, message: 'Server started successfully', attempt, ...more } });
const check = (id, minute, attempt, ok = true) => ({ id, at: at(minute), type: 'fix-verified', detail: { fix: 'start-kiosk', ok, action: true, service: ok, wall: ok, rounds: [], wanted: 3, attempt } });
const reopened = (id, minute) => ({ id, at: at(minute), type: 'reopened', detail: {} });
const proof = (events) => { const run = fixRun(events); return run && [run.ok, run.proof, run.earlier]; };

test('an incident saved before the checks after a fix existed keeps its fields, and its fix is not called proven', () => {
    const old = fixRun({
        fix: { id: 2, at: at(1), type: 'fix', detail: { fix: 'start-kiosk', by: 'jane', automatic: true } },
        done: { id: 3, at: at(2), type: 'fix-done', detail: { fix: 'start-kiosk', ok: true, message: 'Server started successfully' } }
    });
    assert.deepEqual(old, { began: at(1), at: at(2), label: 'Start the kiosk server', ok: true, by: 'jane', automatic: true, test: false, dryRun: false, check: null, proof: 'unknown', earlier: false });
    assert.equal(fixRun(), null);
});

test('a fix that started and has no recorded answer is still a fix that ran, and nothing of an older run is told as its own', () => {
    assert.deepEqual(fixRun({ fix: fix(2, 1, 'a') }), { began: at(1), at: at(1), label: 'Start the kiosk server', ok: null, by: 'jane', automatic: false, test: false, dryRun: false, check: null, proof: 'unknown', earlier: false });
    // the first run passed, the incident came back, and the second start never answered
    const second = { fix: fix(7, 45, 'b', { automatic: true, by: 'automatic' }), done: done(3, 2, 'a'), verified: check(4, 3, 'a'), reopened: reopened(6, 40) };
    assert.deepEqual(fixRun(second), { began: at(45), at: at(45), label: 'Start the kiosk server', ok: null, by: 'automatic', automatic: true, test: false, dryRun: false, check: null, proof: 'unknown', earlier: false });
    // approved just before the incident closed and came back: the answer is written after that, but the run is an earlier one
    assert.equal(fixRun({ fix: fix(2, 1, 'a'), reopened: reopened(3, 1), done: done(4, 2, 'a') }).earlier, true);
    // the answer could not be written down, but the check after it was
    assert.deepEqual(proof({ fix: fix(2, 1, 'a'), verified: check(4, 3, 'a') }), [null, 'passed', false]);
    assert.deepEqual(proof({ fix: fix(2, 1, 'a'), verified: check(4, 3, 'a', false) }), [null, 'failed', false]);
});

test('a test or a dry run is told from its own start: with its answer lost it is no real run, and an older one does not hide a real run', () => {
    for (const kind of ['test', 'dryRun']) {
        const lost = fixRun({ fix: fix(2, 1, 'a', { [kind]: true }) });
        assert.deepEqual([lost[kind], lost.proof], [true, null], kind);
        const real = fixRun({ fix: fix(5, 12, 'b'), done: done(3, 2, 'a', { [kind]: true }) });
        assert.deepEqual([real[kind], real.proof], [false, 'unknown'], `a real run after a ${kind}`);
    }
});

test('why an incident closed is only told when it is recorded for this closing', () => {
    const row = { status: 'resolved', fingerprint: 'services:down:kiosk', detector: 'services', opened_at: at(0), resolved_at: at(20), resolved_by: 'auto', verdict: null, verdict_at: null };
    const end = (detail, minute = 20) => ({ id: 9, at: at(minute), type: 'resolved', detail });
    const jane = { resolved_by: 'jane' };
    for (const [wanted, more, resolved, why] of [
        ['quiet', {}, end({ auto: true }), 'the alarm was off'],
        ['test', { fingerprint: 'test:services:down:kiosk' }, end({ auto: true }), 'a test incident closes after 10 minutes'],
        ['detector-off', {}, end({ auto: true, reason: 'detector-off' }), 'the reason of the event'],
        ['person', jane, end({ by: 'jane', note: null }), 'an admin'],
        ['person', { ...jane, fingerprint: 'test:services:down:kiosk' }, end({ by: 'jane' }), 'an admin closed a test incident'],
        ['false-alarm', { ...jane, verdict: 'correct', verdict_at: at(30) }, end({ by: 'jane', reason: 'false-alarm' }), 'the mark was changed later'],
        [null, {}, null, 'the event was never written'],
        [null, {}, end(null), 'its details cannot be read'],
        [null, {}, end({ auto: true, reason: 'detector-off' }, 10), 'the event is about an earlier closing'],
        // the event is missing, but the row still says who closed it
        ['person', jane, null, 'nobody ever marked it, so it was closed by hand'],
        ['false-alarm', { ...jane, verdict: 'false-alarm', verdict_at: at(20) }, null, 'marked in the moment it closed'],
        [null, { ...jane, verdict: 'false-alarm', verdict_at: at(25) }, null, 'marked later: the first mark or a closing by hand, both can be'],
        [null, { ...jane, resolved_by: null }, null, 'a row that does not say who'],
        ['person', { ...jane, verdict: 'false-alarm', verdict_at: at(25) }, end({ by: 'jane' }), 'the event says jane closed it by hand, also after another admin marked it as a false alarm later']
    ]) assert.equal(closingOf({ ...row, ...more }, { resolved }).reason, wanted, why);
    assert.deepEqual(closingOf(row, { resolved: end({ auto: true }) }), { reason: 'quiet', from: at(0), byFix: false });
    assert.deepEqual(closingOf(row, { resolved: end({ auto: true }), reopened: reopened(6, 12) }), { reason: 'quiet', from: at(12), byFix: false }, 'the opening that ended, not the first one');
    for (const status of ['open', 'acknowledged']) assert.equal(closingOf({ ...row, status }, { resolved: end({ auto: true }) }), null);
    // the newest fix is told as what ended the fault only when it really ran since the incident last opened, its check
    // passed, the times fit and the incident closed because its alarm was off
    const good = { fix: fix(2, 8, 'a'), done: done(3, 8, 'a'), verified: check(4, 9, 'a'), resolved: end({ auto: true }) };
    for (const [wanted, more, events, why] of [
        [true, {}, {}, 'it passed 2 minutes before the alarm was last on'],
        [false, {}, { reopened: reopened(6, 12) }, 'it ran before the incident came back'],
        [false, {}, { verified: check(4, 9, 'a', false) }, 'its checks failed'],
        [false, {}, { done: done(3, 8, 'a', { message: 'Server is already running' }) }, 'nothing was started'],
        [false, {}, { fix: fix(2, 8, 'a', { dryRun: true }) }, 'a dry run'],
        [false, {}, { fix: fix(2, 8, 'a', { test: true }) }, 'a test'],
        [false, { last_seen_at: at(14) }, {}, 'the alarm was still on a health check later'],
        [false, jane, { resolved: end({ by: 'jane' }) }, 'an admin closed it'],
        [false, {}, { resolved: end({ auto: true, reason: 'detector-off' }) }, 'its check was switched off']
    ]) assert.equal(closingOf({ ...row, last_seen_at: at(10), ...more }, { ...good, ...events }).byFix, wanted, why);
});

test('proof is passed only when the check after the run passed, and the last fault email tells the run the same way', () => {
    const says = { passed: /found the kiosk server working/, failed: /failed/, nothing: /nothing was started/, unknown: /not known/ };
    const began = fix(2, 1, 'a');
    for (const [ok, wanted, answer, verified] of [
        [true, 'passed', done(3, 2, 'a'), check(4, 3, 'a')],
        [true, 'failed', done(3, 2, 'a'), check(4, 3, 'a', false)], // the start went through, the check after it failed
        [true, 'unknown', done(3, 2, 'a'), check(4, 3, 'a', 'true')], // a damaged result is not a pass
        [true, 'unknown', done(3, 2, 'a')],
        [false, 'failed', done(3, 2, 'a', { ok: false, message: 'Failed to start server' })],
        [true, 'nothing', done(3, 2, 'a', { message: 'Server is already running' }), check(4, 3, 'a')],
        [false, 'unknown', done(3, 2, 'a', { ok: null })]
    ]) {
        assert.deepEqual(proof({ fix: began, done: answer, verified }), [ok, wanted, false]);
        assert.match(howFixed({ status: 'resolved', resolved_by: 'auto', resolved_at: at(20) }, [{ id: 1, at: at(0), type: 'opened', detail: {} }, began, answer, verified, { id: 9, at: at(20), type: 'resolved', detail: { auto: true } }], at(0)), says[wanted]);
    }
    for (const kind of [{ dryRun: true }, { test: true }]) assert.deepEqual(proof({ fix: fix(2, 1, 'a', kind), done: done(3, 1, 'a', kind) }), [true, null, false]);
});

test('the good result of an older run is never the proof of a newer one that has no answer', () => {
    const older = { done: done(3, 2, 'a'), verified: check(4, 3, 'a') };
    assert.deepEqual(proof({ fix: fix(5, 12, 'b'), ...older }), [null, 'unknown', false]);
    // records from before the attempt ids go by the order they were written
    const plain = { done: done(3, 2), verified: check(4, 3) };
    assert.deepEqual(proof({ fix: fix(5, 12), ...plain }), [null, 'unknown', false]);
    assert.deepEqual(proof({ fix: fix(2, 1), ...plain }), [true, 'passed', false]);
    assert.deepEqual(proof(older), [true, 'unknown', false], 'the fix event itself is missing');
});

test('a fix is only told as what ended the fault when its start is recorded as gone through and nothing was left unwatched', () => {
    const run = { at: at(1), started: true, nothing: false, check: 'passed' };
    // the alarm was last on at minute 4 and the incident closed 10 minutes later, at the default settings
    const byFix = (change = {}, last = 4, closed = 14) => quietEnd({ last_seen_at: at(last) }, at(closed), { ...run, ...change }).byFix;
    assert.equal(byFix(), true);
    assert.equal(byFix({ started: null }), false, 'the answer of the start was lost: it could have found the server running');
    assert.equal(byFix({ started: false }), false, 'the start is recorded as failed');
    assert.equal(byFix({ nothing: true }), false, 'the server was already running');
    assert.equal(byFix({ joined: true }), false, 'something else had begun the start');
    assert.equal(byFix({ check: 'unknown' }), false, 'no check result');
    // 10 minutes quiet, two checks and a minute: the longest a watched alarm can take to close its incident
    assert.deepEqual([byFix({}, 4, 17), byFix({}, 4, 17.1), byFix({}, 4, 3.9)], [true, false, false], 'closed at 13 minutes, later, and before the alarm was last on');
    assert.deepEqual([byFix({}, 5.9), byFix({}, 6), byFix({}, -1, 9), byFix({}, -1.1, 9)], [true, false, true, false], 'the alarm stopped within one health check of the fix');
    assert.equal(quietEnd({ last_seen_at: at(4) }, at(14), null).byFix, false, 'no run');
});

test('a run that started nothing is marked on every one of its events, also when the clock was set back or its own event is lost', () => {
    const RUNNING = { message: 'Server is already running' };
    const marks = (events) => shownEvents(events).map((e) => [e.id, !!e.nothing, !!e.joined, !!e.lost]);
    // the clock went back during the start, so a list in the order of the times has the answer first
    assert.deepEqual(marks([done(3, 2, null, RUNNING), check(4, 3, null), fix(2, 4, null)]), [[3, true, false, false], [4, true, false, false], [2, true, false, false]]);
    assert.deepEqual(marks([fix(1, 1, 'a'), done(2, 2, 'a'), done(3, 12, 'b', RUNNING), check(4, 13, 'b')]), [[1, false, false, false], [2, false, false, false], [3, true, false, true], [4, true, false, false]]);
    assert.deepEqual(marks([fix(1, 1, 'a'), done(2, 2, 'a', { joined: true })]), [[1, true, true, false], [2, true, true, false]]);
    // the emails are only about a run whose own event is there
    assert.deepEqual(fixRuns([done(3, 12, 'b', RUNNING), check(4, 13, 'b')]), []);
    // the newest run is the one that was written last, and the start of a lost one stays unknown
    const newest = (events) => { const run = fixRun(events); return [run.began, run.label, run.by, run.proof]; };
    assert.deepEqual(newest({ fix: fix(1, 1, 'a'), done: done(3, 12, 'b', RUNNING), verified: check(4, 13, 'b') }), [at(12), null, null, 'nothing']);
    assert.deepEqual(newest({ done: done(3, 12, 'b'), verified: check(4, 13, 'b') }), [at(12), null, null, 'unknown']);
    assert.equal(closingOf({ status: 'resolved', resolved_by: 'auto', opened_at: at(0), last_seen_at: at(12), resolved_at: at(22) }, { done: done(3, 12, 'b'), verified: check(4, 13, 'b'), resolved: { id: 5, at: at(22), type: 'resolved', detail: { auto: true } } }).byFix, false);
});

test('what the opening of an outage says about a pause is only passed on for an outage, and only when it can be read', () => {
    const row = { status: 'resolved', resolved_by: 'auto', opened_at: at(0), last_seen_at: at(20), resolved_at: at(20), evidence: { endKnown: false } };
    const told = (stillDown, reason, more = {}) => Object.keys(closingOf({ ...row, ...more }, { resolved: { id: 9, at: at(20), type: 'resolved', detail: { auto: true, reason } }, reopened: { id: 8, at: at(10), type: 'reopened', detail: { stillDown } } })).slice(3);
    const still = { since: at(0), pauses: [[at(5), at(10)]] };
    assert.deepEqual([told(still, 'database-back'), told(still), told(still, 'detector-off')], [['endKnown', 'stillDown'], [], []], 'the event without a reason says that a quiet alarm closed it');
    for (const bad of [{}, { pauses: [] }, { pauses: 2 }, 'x', null]) assert.deepEqual(told(bad, 'database-back'), ['endKnown']);
    assert.deepEqual(told(still, 'database-back', { evidence: null }), ['stillDown']);
    assert.deepEqual(told(null, 'database-back', { resolved_by: 'jane' }), []);
});

test('a run from before the incident opened again is marked as earlier, also when the PC clock was set back', () => {
    const run = { fix: fix(2, 1, 'a'), done: done(3, 2, 'a'), verified: check(4, 3, 'a') };
    assert.deepEqual(proof({ ...run, reopened: reopened(6, 40) }), [true, 'passed', true]);
    assert.deepEqual(proof({ ...run, reopened: reopened(1, 0) }), [true, 'passed', false]);
    assert.deepEqual(proof({ ...run, reopened: reopened(6, -30) }), [true, 'passed', true], 'the ids say what came first');
});

test('the incident list and the card send the same two answers, and only a closed incident is asked how it closed', async () => {
    const routes = incidentRoutes();
    const store = memoryStore();
    const asked = [];
    const watched = { ...store, latestEvents: (ids, type, byId) => { asked.push([type, ids.join()]); return store.latestEvents(ids, type, byId); } };
    const row = { fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, status: 'resolved', opened_at: at(0), last_seen_at: at(1), resolved_at: at(20), resolved_by: 'auto', occurrences: 1 };
    const save = async (more, events) => {
        const id = await store.insert({ ...row, ...more });
        for (const event of events) await store.addEvent(id, event.type, event.detail, event.at);
        return id;
    };
    const end = (minute, reason) => ({ at: at(minute), type: 'resolved', detail: { auto: true, ...(reason ? { reason } : {}) } });
    const run = (attempt, minute, ok) => [fix(0, minute, attempt), done(0, minute + 1, attempt), check(0, minute + 2, attempt, ok)];
    const back = await save({}, [...run('a', 1, false), reopened(0, 10), end(20)]);
    const off = await save({}, [...run('b', 1, true), end(20, 'detector-off')]);
    // the clock was set back between two closings, so the first one has the later time
    const clock = await save({}, [end(50, 'detector-off'), reopened(0, 10), end(20)]);
    const open = await save({ status: 'open', resolved_at: null, resolved_by: null }, run('c', 1, true));
    const sent = async (id) => {
        const { fixRun: ran, closing } = (await routes.list(watched)).find((i) => i.id === id);
        const card = (await routes.card(store, id)).incident;
        assert.deepEqual([card.fixRun, card.closing], [ran, closing], 'the card says the same');
        return [ran && [ran.ok, ran.proof, ran.earlier], closing && [closing.reason, closing.from]];
    };
    assert.deepEqual(await sent(back), [[true, 'failed', true], ['quiet', at(10)]]);
    assert.deepEqual(await sent(off), [[true, 'passed', false], ['detector-off', at(0)]]);
    assert.deepEqual(await sent(clock), [null, ['quiet', at(10)]], 'the closing that was written last');
    const orders = [], database = sqlStore({ all(sql, params, back) { orders.push(sql.split('ORDER BY ')[1]); back(null, []); } });
    for (const given of [[[1], 'fix', true], [[1], 'reopened']]) await database.latestEvents(...given);
    assert.deepEqual(orders, ['id DESC', 'at DESC, id DESC'], 'the database is asked the same way, and the runs by itself still go by time');
    assert.deepEqual(await sent(open), [[true, 'passed', false], null]);
    asked.length = 0;
    await routes.list(watched);
    assert.deepEqual(asked.filter(([type]) => type === 'resolved'), [['resolved', [clock, off, back].join()]], 'one read for all of them, without the open one');
    assert.equal(asked.length, 6);
});
// <Jun Kai end>
