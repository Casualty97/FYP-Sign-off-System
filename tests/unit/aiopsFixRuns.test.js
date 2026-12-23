// Owner: Role 3, Jun Kai.
// Unit tests for what the incident list says about a fix that ran (backend/features/aiops/fixRuns.js and the two routes
// that send it): ok stays the answer of the start itself, and proof is only 'passed' when the check after it passed.
// Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');
const { fixRun } = require('../../backend/features/aiops/fixRuns');
const { howFixed } = require('../../backend/features/aiops/faultMail');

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
    assert.deepEqual(old, { at: at(2), ok: true, by: 'jane', automatic: true, test: false, dryRun: false, check: null, proof: 'unknown', earlier: false });
    assert.equal(fixRun({ fix: fix(2, 1, 'a') }), null, 'a fix with no answer yet');
    assert.equal(fixRun(), null);
});

test('proof is passed only when the check after the run passed', () => {
    const run = { fix: fix(2, 1, 'a'), done: done(3, 2, 'a') };
    assert.deepEqual(proof({ ...run, verified: check(4, 3, 'a') }), [true, 'passed', false]);
    assert.deepEqual(proof({ ...run, verified: check(4, 3, 'a', false) }), [true, 'failed', false], 'the start went through, the check after it failed');
    assert.deepEqual(proof({ ...run, verified: check(4, 3, 'a', 'true') }), [true, 'unknown', false], 'a damaged result is not a pass');
    assert.deepEqual(proof(run), [true, 'unknown', false]);
    assert.deepEqual(proof({ ...run, done: done(3, 2, 'a', { ok: false, message: 'Failed to start server' }) }), [false, 'failed', false]);
    assert.deepEqual(proof({ ...run, done: done(3, 2, 'a', { message: 'Server is already running' }), verified: check(4, 3, 'a') }), [true, 'nothing', false], 'nothing was started');
    assert.deepEqual(proof({ ...run, done: done(3, 2, 'a', { ok: null }) }), [false, 'unknown', false]);
    assert.deepEqual(proof({ fix: fix(2, 1, 'a', { dryRun: true }), done: done(3, 1, 'a', { dryRun: true }) }), [true, null, false]);
    assert.deepEqual(proof({ fix: fix(2, 1, 'a', { test: true }), done: done(3, 1, 'a', { test: true }) }), [true, null, false]);
});

test('the good result of an older run is never the proof of a newer one that has no answer', () => {
    const older = { done: done(3, 2, 'a'), verified: check(4, 3, 'a') };
    assert.deepEqual(proof({ fix: fix(5, 12, 'b'), ...older }), [true, 'unknown', false]);
    // records from before the attempt ids go by the order they were written
    const plain = { done: done(3, 2), verified: check(4, 3) };
    assert.deepEqual(proof({ fix: fix(5, 12), ...plain }), [true, 'unknown', false]);
    assert.deepEqual(proof({ fix: fix(2, 1), ...plain }), [true, 'passed', false]);
    assert.deepEqual(proof(older), [true, 'unknown', false], 'the fix event itself is missing');
});

test('a run from before the incident opened again is marked as earlier, also when the PC clock was set back', () => {
    const run = { fix: fix(2, 1, 'a'), done: done(3, 2, 'a'), verified: check(4, 3, 'a') };
    assert.deepEqual(proof({ ...run, reopened: reopened(6, 40) }), [true, 'passed', true]);
    assert.deepEqual(proof({ ...run, reopened: reopened(1, 0) }), [true, 'passed', false]);
    assert.deepEqual(proof({ ...run, reopened: reopened(6, -30) }), [true, 'passed', true], 'the ids say what came first');
    const noId = (event) => ({ ...event, id: undefined });
    const plain = { fix: noId(run.fix), done: noId(run.done), verified: noId(run.verified) };
    assert.deepEqual(proof({ ...plain, reopened: noId(reopened(6, 40)) }), [true, 'passed', true]);
    assert.deepEqual(proof({ ...plain, reopened: noId(reopened(1, 0)) }), [true, 'passed', false]);
});

test('the list and the last fault email tell the same run the same way', () => {
    const says = { passed: /found the kiosk server working/, failed: /failed/, nothing: /nothing was started/, unknown: /not known/ };
    const runs = [
        [done(3, 2, 'a'), check(4, 3, 'a')], [done(3, 2, 'a'), check(4, 3, 'a', false)], [done(3, 2, 'a')],
        [done(3, 2, 'a', { ok: false, message: 'no' })], [done(3, 2, 'a', { message: 'Server is already running' })],
        [done(3, 2, 'a'), check(4, 3, 'a'), { ...fix(2, 1, 'a'), detail: null }] // the details of the fix cannot be read
    ];
    const seen = runs.map(([answer, verified, began = fix(2, 1, 'a')]) => {
        const kind = fixRun({ fix: began, done: answer, verified }).proof;
        const text = howFixed({ resolved_by: 'auto' }, [{ id: 1, at: at(0), type: 'opened', detail: {} }, began, answer, verified, { id: 9, at: at(20), type: 'resolved', detail: { auto: true } }].filter(Boolean), at(0));
        assert.match(text, says[kind]);
        return kind;
    });
    assert.deepEqual(seen, ['passed', 'failed', 'unknown', 'failed', 'nothing', 'unknown']);
});

test('the incident list and the incident card both send it', async () => {
    const files = { auth: '../../backend/core/auth', audit: '../../backend/core/audit', db: '../../backend/core/db', engine: '../../backend/features/aiops/engine', routes: '../../backend/features/aiops/routes' };
    const paths = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, require.resolve(file)]));
    const had = Object.fromEntries(Object.values(paths).map((file) => [file, require.cache[file]]));
    const store = require('../../backend/features/aiops/incidents').memoryStore();
    const id = await store.insert({ fingerprint: 'services:down:kiosk', detector: 'services', kind: 'down', subject: 'kiosk', severity: 'critical', title: 'Kiosk server down', explanation: '', evidence: {}, status: 'resolved', opened_at: at(0), last_seen_at: at(1), resolved_at: at(20), resolved_by: 'auto', occurrences: 1 });
    for (const event of [fix(0, 1, 'a'), done(0, 2, 'a'), check(0, 3, 'a', false), reopened(0, 10)]) await store.addEvent(id, event.type, event.detail, event.at);
    const pass = (req, res, next) => next();
    const stub = (key, exports) => { require.cache[paths[key]] = { id: paths[key], filename: paths[key], loaded: true, exports }; };
    try {
        stub('auth', { requireAuth: pass, requireAdmin: pass });
        stub('audit', { logAudit() {} });
        stub('db', {});
        stub('engine', { store, advisor: { isBusy: () => false }, fixer: null });
        delete require.cache[paths.routes];
        const router = require(paths.routes);
        const get = async (path, req) => {
            const layer = router.stack.find((item) => item.route && item.route.path === path && item.route.methods.get);
            let sent = null;
            const res = { status() { return res; }, json(body) { sent = body; } };
            await layer.route.stack[layer.route.stack.length - 1].handle(req, res);
            return sent;
        };
        const list = await get('/incidents', { query: { status: 'all' } });
        const card = await get('/incidents/:id', { params: { id: String(id) } });
        assert.deepEqual([list.incidents[0].fixRun.ok, list.incidents[0].fixRun.proof, list.incidents[0].fixRun.earlier], [true, 'failed', true]);
        assert.deepEqual(card.fixRun, list.incidents[0].fixRun);
    } finally {
        for (const [file, saved] of Object.entries(had)) { if (saved) require.cache[file] = saved; else delete require.cache[file]; }
    }
});
// <Jun Kai end>
