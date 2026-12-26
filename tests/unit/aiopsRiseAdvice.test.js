// Owner: Role 3, Jun Kai.
// The advice of the built in rules moves on with the words of a rise. A climb reads like a jump in its first averages, so
// its title goes from "went up" to "creeping up" while the incident is open, and the saved advice stays as it was. Runs the
// real detector, incident engine and advisor (local AI off) over a memory store, and asks the two real routes of the page,
// the list and the card. No database and no server. Run: npm run test:unit
// <Jun Kai start>
const test = require('node:test');
const assert = require('node:assert/strict');

const stub = (relative, exports) => {
    const file = require.resolve(relative);
    require.cache[file] = { id: file, filename: file, loaded: true, exports };
};
const { createEngine, memoryStore } = require('../../backend/features/aiops/incidents');
const pass = (req, res, next) => next();
const page = { store: null, advisor: { isBusy: () => false }, fixer: null, lookOf: () => 'found' };
stub('../../backend/core/db', {});
stub('../../backend/core/auth', { requireAuth: pass, requireAdmin: pass });
stub('../../backend/core/audit', { logAudit() {} });
stub('../../backend/features/aiops/engine', page);
const settings = require('../../backend/features/aiops/settings');
settings.read = () => ({ ...settings.DEFAULTS });
const router = require('../../backend/features/aiops/routes');
const detectors = require('../../backend/features/aiops/detectors');
const { createAdvisor, ruleAdvice } = require('../../backend/features/aiops/advisor');

const EVERY = 10 * 60 * 1000;
const T0 = Date.parse('2026-12-17T00:00:00.000Z'); // 8:00 am in Singapore

// calls the handler of a route the way express does, after the sign in check
async function ask(path, request) {
    const { route } = router.stack.find((item) => item.route && item.route.path === path && item.route.methods.get);
    let body = null;
    const res = { status() { return res; }, json(answer) { body = JSON.parse(JSON.stringify(answer)); } };
    await route.stack[route.stack.length - 1].handle({ params: {}, query: {}, ...request }, res);
    assert.equal(body && body.success, true, path);
    return body;
}
// what the list and the card say about the one incident there is
async function shown() {
    const list = (await ask('/incidents', { query: { status: 'all' } })).incidents;
    assert.equal(list.length, 1);
    const card = await ask('/incidents/:id', { params: { id: String(list[0].id) } });
    const saved = (await page.store.events(list[0].id)).filter((e) => e.type === 'advice');
    return { title: list[0].title, list: list[0].advice, card: card.events.filter((e) => e.type === 'advice').pop().detail, help: card.help, saved };
}
// memory at 82 % for a day, then 0.8 % more in every average; tick(n) looks at the first n averages of the climb
function kiosk() {
    let points = [];
    const clock = { now: T0 };
    page.store = memoryStore();
    const engine = createEngine({
        store: page.store, settings: () => ({ ...settings.DEFAULTS }), audit: () => {}, now: () => new Date(clock.now), load: async () => ({}),
        detect: () => {
            const found = detectors.detectDrift({ series: points, metric: 'memory', now: clock.now, sensitivity: 3 });
            return { anomalies: found && found.detector ? [found] : [], states: {}, notes: {} };
        }
    });
    const advisor = createAdvisor({ store: page.store, settings: () => ({ advisor: { enabled: true }, localAi: false }), aiAllOn: () => false, now: () => clock.now, ask: async () => { throw new Error('no model is asked here'); } });
    return async (n) => {
        points = Array.from({ length: 144 }, (_, i) => ({ t: T0 + (n - 143 + i) * EVERY, v: 82 + 0.8 * Math.max(0, n - 143 + i) }));
        clock.now = T0 + n * EVERY;
        await engine.tick();
        await advisor.sweep();
        await advisor.drain();
    };
}

test('the list and the card show the advice that fits the title of now, not the one saved when the incident opened', async () => {
    const tick = kiosk();
    for (let n = 1; n <= 5; n++) await tick(n);
    const first = await shown();
    assert.match(first.title, /^Memory went up from 82 % to 86 % between 8:00 am and 8:50 am on 17 Dec$/);
    for (const advice of [first.list, first.card]) {
        assert.equal(advice.source, 'rules');
        assert.equal(advice.summary, 'Memory use went up from about 82 % to 86 % between 8:00 am and 8:50 am on 17 Dec.');
        assert.equal(advice.action, 'close-heavy-apps');
    }
    for (let n = 6; n <= 12; n++) await tick(n);
    const later = await shown();
    assert.match(later.title, /^Memory creeping up: 92 %, about 4\.8 % per hour for 2 hours$/);
    for (const [where, advice] of Object.entries({ list: later.list, card: later.card })) {
        assert.equal(advice.summary, 'At 10:00 am on 17 Dec, memory use had been rising for 2 hours.', where);
        assert.equal(advice.action, 'restart-kiosk-server', where);
        assert.match(advice.actionText, /^Restart/, where);
        assert.doesNotMatch(JSON.stringify(advice.causes), /has started a large task/, where);
        assert.equal(advice.at, where === 'list' ? new Date(later.saved[0].at).toISOString() : undefined, 'the time stays the one of the saved advice');
    }
    assert.match(later.help.steps.map((s) => s.text).join('\n'), /Node\.js \(the kiosk\)/, 'the steps fit it too');
    // nothing new was written for it: the one event is still the first answer
    assert.equal(later.saved.length, 1);
    assert.match(later.saved[0].detail.summary, /went up from about/);
});

test('advice of the local AI, and rule advice for anything but a rise, is shown as it was saved', async () => {
    const tick = kiosk();
    for (let n = 1; n <= 12; n++) await tick(n);
    const [{ id }] = await page.store.list({ status: 'all' });
    const ai = { source: 'llm', model: 'a model', summary: 'Memory went up at once.', causes: [{ cause: 'A program was opened', likelihood: 'medium' }], action: 'close-heavy-apps', actionText: 'Close heavy apps', why: 'It holds the memory.' };
    await page.store.addEvent(id, 'advice', ai, new Date(T0 + 13 * EVERY));
    const now = await shown();
    const { at, ...list } = now.list;
    assert.ok(at);
    assert.deepEqual(list, ai);
    assert.deepEqual(now.card, ai);

    page.store = memoryStore();
    const spike = { fingerprint: 'spike:high:cpu', detector: 'spike', kind: 'high', subject: 'cpu', severity: 'warn', title: 'CPU at 95 %', explanation: '', evidence: {}, opened_at: new Date(T0), last_seen_at: new Date(T0) };
    const other = { source: 'rules', ...ruleAdvice(spike), summary: 'Words of an older version.', actionText: 'Close heavy apps' };
    await page.store.addEvent(await page.store.insert(spike), 'advice', other, new Date(T0));
    assert.equal((await shown()).card.summary, 'Words of an older version.');
});

test('what the history of the kiosk added to rule advice stays, and the saved event is not changed', async () => {
    const { shownAdvice } = require('../../backend/features/aiops/advisor');
    const incident = { detector: 'drift', kind: 'rising', subject: 'disk', evidence: { shape: 'climb', hours: 9 } };
    const found = { cause: 'Archive run: seen more often before incidents like this (3 episodes, against 1 normal moments). A pattern, not proof', likelihood: 'medium' };
    const old = { cause: 'A large file was copied or downloaded', likelihood: 'medium' };
    const saved = { source: 'rules', seconds: 0, fallbackReason: 'off', summary: 'Disk use went up suddenly.', causes: [found, old], action: 'free-disk-space', actionText: 'x', why: 'y' };
    const before = JSON.stringify(saved);
    const advice = shownAdvice(saved, incident);
    assert.deepEqual(advice.causes, [found, { cause: 'Visitor photos and records piling up', likelihood: 'medium' }]);
    assert.equal(advice.action, 'run-archive-now');
    assert.deepEqual([advice.source, advice.seconds, advice.fallbackReason], ['rules', 0, 'off']);
    assert.equal(JSON.stringify(saved), before);
    const three = shownAdvice({ ...saved, causes: [found, found, found, old] }, incident);
    assert.equal(three.causes.length, 3, 'never more causes than any other advice');
});
// <Jun Kai end>
